// 后端 API e2e：自动应用本地 D1 迁移、启动 wrangler dev 和一个 mock 模型服务，
// 覆盖鉴权、批注 CRUD、幂等创建、锚定状态回写、AI 讨论（含失败重试）、导出与 CORS。
// 运行：cd backend && npm test（首次运行前先执行 npm ci）
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomUUID, createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

const ROOT = dirname(fileURLToPath(import.meta.url));
const BACKEND = join(ROOT, '..');
const PORT = 8931, AI_PORT = 8932;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'e2e-token';
const STATE_DIR = mkdtempSync(join(tmpdir(), 'notes-anywhere-e2e-'));

const wranglerBin = join(BACKEND, 'node_modules', '.bin', 'wrangler');
const wranglerCmd = existsSync(wranglerBin) ? wranglerBin : 'npx';
const wranglerArgs = (args) => (existsSync(wranglerBin) ? args : ['--yes', 'wrangler@4.171.0', ...args]);

const children = [];
function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd: BACKEND, stdio: ['ignore', 'pipe', 'pipe'], ...opts });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('exit', (code) => (code === 0 ? resolve(out) : reject(new Error(`${cmd} 退出码 ${code}\n${out}\n${err}`))));
  });
}

// ---- mock 模型服务（OpenAI 兼容 /chat/completions） ----
let aiRequests = [];
let failNext = 0;
const mockAI = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (failNext > 0) {
      failNext--;
      res.writeHead(429, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: '1113', message: 'mock quota' } }));
      return;
    }
    const parsed = JSON.parse(body);
    aiRequests.push(parsed);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '模拟回答：这句话讲的是测试要点。' } }] }));
  });
});

async function api(path, { method = 'GET', auth = true, body } = {}) {
  const r = await fetch(BASE + path, {
    method,
    headers: {
      ...(auth ? { authorization: `Bearer ${TOKEN}` } : {}),
      ...(body != null ? { 'content-type': 'application/json' } : {}),
    },
    body: body != null ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => null);
  return { status: r.status, ok: r.ok, data, headers: r.headers };
}

async function waitForReady(timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch { /* 尚未就绪 */ }
    await delay(400);
  }
  throw new Error('wrangler dev 未在超时内就绪');
}

async function waitForTurn(path, predicate, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { data } = await api(path);
    const turns = data.turns;
    if (turns.some(predicate)) return turns;
    await delay(400);
  }
  throw new Error('等待讨论轮次超时: ' + path);
}

let failed = false;
try {
  console.log('▶ 应用本地 D1 迁移…');
  await run(wranglerCmd, wranglerArgs(['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', STATE_DIR]));

  console.log('▶ 启动 mock 模型服务…');
  await new Promise((r) => mockAI.listen(AI_PORT, '127.0.0.1', r));

  console.log('▶ 启动 wrangler dev…');
  const dev = spawn(wranglerCmd, wranglerArgs([
    'dev', '--port', String(PORT), '--config', 'wrangler.jsonc', '--persist-to', STATE_DIR,
    '--var', `API_TOKEN:${TOKEN}`,
    '--var', 'AI_API_KEY:e2e-key',
    '--var', `AI_API_BASE_URL:http://127.0.0.1:${AI_PORT}`,
    '--var', 'AI_MODEL:mock-1',
  ]), { cwd: BACKEND, stdio: ['ignore', 'ignore', 'pipe'] });
  children.push(dev);
  dev.stderr.on('data', (d) => process.stderr.write('[wrangler] ' + d));
  await waitForReady();

  // ---- 健康检查与鉴权 ----
  let r = await api('/api/health', { auth: false });
  assert.equal(r.status, 200);
  assert.ok(r.data.ok);
  console.log('✔ /api/health');

  assert.equal((await api('/api/me', { auth: false })).status, 401, '无 Token 应 401');
  r = await fetch(BASE + '/api/me', { headers: { authorization: 'Bearer wrong' } });
  assert.equal(r.status, 401, '错 Token 应 401');
  r = await api('/api/me');
  assert.equal(r.status, 200);
  assert.equal(r.data.owner, 'owner');
  assert.equal(r.data.ai_configured, true);
  console.log('✔ 鉴权与 /api/me');

  // ---- CORS ----
  const pre = await fetch(BASE + '/api/annotations', {
    method: 'OPTIONS',
    headers: { origin: 'chrome-extension://abc', 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type' },
  });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), '*');
  r = await api('/api/annotations');
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
  console.log('✔ CORS 预检与响应头');

  // ---- 批注创建（幂等） ----
  const url = 'https://example.com/docs?utm_source=x&id=7#top';
  const clientId = randomUUID();
  const exact = '当链表长度超过 8 且数组容量大于等于 64 时，链表会树化。';
  const create = () => api('/api/annotations', {
    method: 'POST',
    body: {
      url, title: '示例页面', heading_text: '原理',
      exact, prefix: '上下文前缀。', suffix: '上下文后缀。',
      pos_start: 120, pos_end: 120 + exact.length, color: 'green',
      client_id: clientId,
    },
  });
  r = await create();
  assert.equal(r.status, 201);
  const anno = r.data.annotation;
  assert.equal(anno.url, 'https://example.com/docs?id=7', 'URL 应归一化（去 utm 与 hash）');
  assert.equal(anno.origin, 'https://example.com');
  assert.equal(anno.color, 'green');
  assert.equal(anno.note, '', '仅划线时无需填写批注');
  r = await create();
  assert.equal(r.status, 200);
  assert.equal(r.data.annotation.id, anno.id, '相同 client_id 重试应幂等');
  r = await api('/api/annotations', {
    method: 'POST',
    body: { url, exact: '另一句', client_id: clientId },
  });
  assert.equal(r.status, 409, '同 id 不同内容应 409');
  console.log('✔ 批注创建与幂等');

  // ---- 列表 / 更新 / 锚定状态回写 ----
  r = await api(`/api/annotations?url=${encodeURIComponent('https://example.com/docs?id=7')}`);
  assert.equal(r.data.annotations.length, 1);
  r = await api(`/api/annotations/${anno.id}`, { method: 'PATCH', body: { note: '我的批注', color: 'blue' } });
  assert.equal(r.data.annotation.note, '我的批注');
  assert.equal(r.data.annotation.color, 'blue');
  r = await api('/api/annotations/status', {
    method: 'POST',
    body: { reports: [{ id: anno.id, anchor_status: 'orphaned' }, { id: 'junk', anchor_status: 'nope' }] },
  });
  assert.ok(r.data.ok);
  console.log('✔ 列表 / PATCH / 锚定状态回写');

  // ---- AI 讨论：成功、失败、重试 ----
  const threadPath = `/api/annotations/${anno.id}/discussion`;
  r = await api(threadPath);
  assert.deepEqual(r.data.turns, []);
  assert.equal(r.data.configured, true);

  const q1 = randomUUID();
  r = await api(threadPath, { method: 'POST', body: { id: q1, question: '这段在讲什么？' } });
  assert.equal(r.status, 202);
  assert.equal(r.data.turn.state, 'pending');
  const done = await waitForTurn(threadPath, (t) => t.id === q1 && t.state === 'complete');
  assert.match(done.find((t) => t.id === q1).answer, /模拟回答/);
  const aiBody = aiRequests.at(-1);
  assert.equal(aiBody.model, 'mock-1');
  assert.equal(aiBody.messages[0].role, 'system');
  const lastUser = aiBody.messages.at(-1);
  assert.ok(lastUser.content.includes('我的问题：这段在讲什么？'), '当前问题应拼在最后一条 user 消息');
  assert.ok(lastUser.content.includes(exact.slice(0, 10)), '引用上下文应包含选中原文');
  console.log('✔ AI 讨论成功路径（含请求体断言）');

  failNext = 1;
  const q2 = randomUUID();
  r = await api(threadPath, { method: 'POST', body: { id: q2, question: '再问一个' } });
  assert.equal(r.status, 202);
  const failedTurn = await waitForTurn(threadPath, (t) => t.id === q2 && t.state === 'failed');
  assert.match(failedTurn.find((t) => t.id === q2).error, /余额不足/);
  // 相同 id + 相同问题重试 → 重新生成
  r = await api(threadPath, { method: 'POST', body: { id: q2, question: '再问一个' } });
  assert.ok([200, 202].includes(r.status), '失败轮次应可重试');
  await waitForTurn(threadPath, (t) => t.id === q2 && t.state === 'complete');
  console.log('✔ AI 失败与重试路径');

  // ---- 通用页面导读：认证、正文哈希、按需发送与缓存 ----
  const article = 'Synthetic page: a garden needs water and sunlight. ' + randomUUID();
  const hash = createHash('sha256').update(article, 'utf8').digest('hex');
  const guidePath = '/api/page-guide?hash=' + hash;
  const beforeGuide = aiRequests.length;
  assert.equal((await api(guidePath, { auth: false })).status, 401);
  assert.equal((await api(guidePath, { method: 'POST', auth: false, body: { text: article } })).status, 401);
  assert.equal((await api('/api/page-guide?hash=invalid')).status, 400);
  r = await api(guidePath);
  assert.equal(r.data.state, 'missing');
  assert.equal(aiRequests.length, beforeGuide, '读取缓存不应调用模型');
  assert.equal((await api(guidePath, { method: 'POST', body: { text: article + ' changed' } })).status, 409);
  assert.equal(aiRequests.length, beforeGuide, '哈希不匹配不应调用模型');
  r = await api(guidePath, { method: 'POST', body: { text: article, url: 'https://example.invalid/private', file: 'private.txt', title: 'private title' } });
  assert.equal(r.status, 202);
  const guideDeadline = Date.now() + 20_000;
  do {
    await delay(400);
    r = await api(guidePath);
  } while (r.data.state === 'pending' && Date.now() < guideDeadline);
  assert.equal(r.data.state, 'complete');
  assert.match(r.data.content, /模拟回答/);
  assert.equal(aiRequests.length, beforeGuide + 1);
  assert.deepEqual(JSON.parse(aiRequests.at(-1).messages.at(-1).content), { article }, '模型请求只包含正文，不包含页面地址、标题或文件名');
  assert.equal((await api(guidePath, { method: 'POST', body: { text: article } })).data.state, 'complete');
  assert.equal(aiRequests.length, beforeGuide + 1, '命中缓存不应重复调用模型');
  const prompt = 'Summarize in three short bullets.';
  const customHash = createHash('sha256').update(JSON.stringify([article, prompt]), 'utf8').digest('hex');
  const customPath = '/api/page-guide?hash=' + customHash;
  assert.equal((await api(customPath)).data.state, 'missing', '不同提示词应隔离缓存');
  assert.equal((await api(customPath, { method: 'POST', body: { text: article, prompt: 'different' } })).status, 409);
  r = await api(customPath, { method: 'POST', body: { text: article, prompt } });
  assert.equal(r.status, 202);
  const customDeadline = Date.now() + 20_000;
  do {
    await delay(400);
    r = await api(customPath);
  } while (r.data.state === 'pending' && Date.now() < customDeadline);
  assert.equal(r.data.state, 'complete');
  assert.ok(aiRequests.at(-1).messages[0].content.includes(prompt));
  assert.deepEqual(JSON.parse(aiRequests.at(-1).messages.at(-1).content), { article });
  assert.equal(aiRequests.length, beforeGuide + 2);
  console.log('✔ 通用页面导读（认证、隐私、哈希、缓存、独立提示词）');

  // ---- 讨论摘要 ----
  r = await api(`/api/discussions?url=${encodeURIComponent(anno.url)}`);
  assert.equal(r.data.discussions.length, 1);
  assert.equal(r.data.discussions[0].state, 'complete');
  console.log('✔ 讨论摘要');

  // ---- 站点聚合与导出 ----
  r = await api('/api/sites');
  assert.equal(r.data.sites[0].origin, 'https://example.com');
  assert.ok(r.data.sites[0].annotations >= 1);
  r = await api('/api/export');
  const exported = r.data.annotations.find((a) => a.id === anno.id);
  assert.ok(exported, '导出应包含该批注');
  assert.equal(exported.discussion.length, 2, '导出应包含两轮讨论');
  console.log('✔ 站点聚合与导出');

  // ---- URL aggregation: multiple annotations and multiple turns count correctly ----
  assert.equal((await api('/api/pages', {auth: false})).status, 401);
  const extra = await api('/api/annotations', {method:'POST', body:{url, exact:'第二条划线', title:'更新标题'}});
  assert.equal(extra.status, 201);
  const another = await api('/api/annotations', {method:'POST', body:{url:'https://example.com/other', exact:'其他页面'}});
  assert.equal(another.status, 201);
  r = await api('/api/pages');
  assert.equal(r.data.pages.length, 2);
  const page = r.data.pages.find(p => p.url === anno.url);
  assert.equal(page.count, 2);
  assert.equal(page.notes, 1);
  assert.equal(page.discussions, 1, '多轮讨论仍只算一条划线');
  assert.equal(page.title, '更新标题');
  await api('/api/annotations/' + extra.data.annotation.id, {method:'DELETE'});
  await api('/api/annotations/' + another.data.annotation.id, {method:'DELETE'});
  r = await api('/api/pages');
  assert.equal(r.data.pages.length, 1);
  assert.equal(r.data.pages[0].count, 1);
  console.log('✔ URL 聚合、鉴权、软删除');

  // ---- 删除 ----
  r = await api(`/api/annotations/${anno.id}`, { method: 'DELETE' });
  assert.ok(r.data.ok);
  r = await api(`/api/annotations?url=${encodeURIComponent(anno.url)}`);
  assert.equal(r.data.annotations.length, 0, '删除后列表应为空');
  r = await api(threadPath);
  assert.equal(r.status, 404, '删除后讨论应 404');
  assert.deepEqual((await api('/api/pages')).data.pages, []);
  console.log('✔ 删除');

  console.log('\n全部通过 ✅');
} catch (e) {
  failed = true;
  console.error('\n失败 ❌\n', e);
  process.exitCode = 1;
} finally {
  for (const c of children) {
    if (c.exitCode === null && c.signalCode === null) {
      const exited = new Promise(resolve => c.once('exit', resolve));
      c.kill('SIGTERM');
      await exited;
    }
  }
  mockAI.close();
  rmSync(STATE_DIR, { recursive: true, force: true });
}
