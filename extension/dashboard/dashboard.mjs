import { parseRules, groupPages, pagesFromExport } from './model.mjs';

const $ = id => document.getElementById(id);
const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};
const KEY = 'dashboardKeywordRules';
const web = document.documentElement.hasAttribute('data-notes-anywhere');
const readRules = async () => web
  ? localStorage.getItem(KEY) ?? ''
  : (await chrome.storage.local.get({ [KEY]: '' }))[KEY];
async function storeRules(raw) {
  if (web) localStorage.setItem(KEY, raw);
  else await chrome.storage.local.set({ [KEY]: raw });
}
let pages = [], rules = [], loaded = false;
const fmt = n => n.toLocaleString('zh-CN');
const date = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleDateString('zh-CN') : '—';
function safeLink(page) {
  const title = page.title || page.url;
  try {
    const url = new URL(page.url);
    if (['https:', 'http:', 'file:'].includes(url.protocol)) {
      const a = el('a', title);
      a.href = url.href; a.target = '_blank'; a.rel = 'noopener noreferrer';
      return a;
    }
  } catch { /* keep invalid or unsupported URLs as text */ }
  return el('span', title);
}
function render() {
  if (!loaded) return;
  $('pages').textContent = fmt(pages.length);
  for (const key of ['count', 'notes', 'discussions']) $('' + key).textContent = fmt(pages.reduce((s,p) => s+p[key], 0));
  const groups = groupPages(pages, rules, $('mode').value, $('search').value, $('sort').value);
  const total = groups.reduce((s,g) => s + g.count, 0);
  $('result-count').textContent = fmt(groups.reduce((s,g) => s+g.pages.length,0)) + ' 个网页 · ' + fmt(total) + ' 条划线';
  const container = $('groups');
  const expanded = new Map([...container.querySelectorAll('details')].map(d => [d.dataset.group, d.open]));
  container.replaceChildren();
  if (!groups.length) { container.append(el('div', pages.length ? '没有匹配的网页' : '还没有保存的划线', 'panel empty')); return; }
  for (const group of groups) {
    const detail = el('details', null, 'group');
    detail.dataset.group = $('mode').value + ':' + group.name;
    detail.open = expanded.get(detail.dataset.group) ?? (groups.length <= 5);
    const summary = el('summary'), head = el('span', null, 'group-head');
    const bar = el('span', null, 'bar'), fill = el('span');
    fill.style.width = (total ? group.count / total * 100 : 0) + '%';
    bar.append(fill);
    head.append(el('span', group.name, 'group-name'), el('span', fmt(group.pages.length) + ' 页 · ' + fmt(group.count) + ' 条 · ' + (total ? Math.round(group.count/total*100) : 0) + '%', 'muted'),bar);
    summary.append(head);
    const wrapper = el('div',null,'group-content'), table=el('table'), thead=el('thead'), tr=el('tr');
    ['网页 / URL','划线','文字批注','AI 讨论','最近更新'].forEach((name,i) => { const th=el('th',name,i===0?'':'number'); th.scope='col'; tr.append(th); });
    thead.append(tr); table.append(thead);
    const tbody=el('tbody');
    for (const p of group.pages) {
      const row=el('tr'), cell=el('td',null,'page-cell');
      cell.append(safeLink(p),el('span',p.url,'url'));
      row.append(cell,el('td',fmt(p.count),'number'),el('td',fmt(p.notes),'number'),el('td',fmt(p.discussions),'number'),el('td',date(p.last_active),'number'));
      tbody.append(row);
    }
    table.append(tbody); wrapper.append(table); detail.append(summary,wrapper); container.append(detail);
  }
}
async function api(path) {
  if (!web) return chrome.runtime.sendMessage({ type: 'api', path });
  return window.NotesAnywhere.web.request(path);
}
async function refresh() {
  $('refresh').disabled = true;
  $('status').className = '';
  $('status').textContent = '正在加载…';
  try {
    let result = await api('/api/pages'), fallback = false;
    if (!web && result?.status === 404) {
      result = await api('/api/export');
      if (!result?.ok) throw Error(result?.data?.error || '无法读取笔记');
      if (!Array.isArray(result.data?.annotations)) throw Error('导出数据格式无效');
      pages = pagesFromExport(result.data.annotations);
      fallback = true;
    } else {
      if (!result?.ok) throw Error(result?.data?.error || '无法读取统计');
      if (!Array.isArray(result.data?.pages)) throw Error('统计数据格式无效');
      pages = result.data.pages;
    }
    loaded = true;
    $('status').textContent = (fallback ? '兼容旧版后端（使用全量导出）；建议更新后端以减少数据传输。 · ' : '') + '更新于 ' + new Date().toLocaleTimeString('zh-CN');
    render();
  } catch (error) {
    $('status').className = 'error';
    $('status').textContent = (loaded ? '刷新失败，当前显示上次数据：' : '加载失败：') + error.message;
  } finally { $('refresh').disabled = false; }
}
if (web && window.NotesAnywhere.web.managed) $('settings').hidden = true;
else if (web) {
  $('settings').textContent = '连接设置';
  $('settings').addEventListener('click', () => window.NotesAnywhere.web.openSettings());
}
else $('settings').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('refresh').addEventListener('click', refresh);
for (const id of ['search','mode','sort']) $(id).addEventListener(id==='search'?'input':'change',render);
$('save-rules').addEventListener('click', async () => {
  $('rule-status').textContent = '';
  $('save-rules').disabled = true;
  try {
    const raw = $('rules').value;
    const parsed = parseRules(raw);
    await storeRules(raw);
    rules = parsed;
    $('rule-status').textContent = '已保存';
    $('mode').value = 'keyword';
    render();
  } catch(error) { $('rule-status').textContent = error.message; }
  finally { $('save-rules').disabled = false; }
});
async function init() {
  try {
    $('rules').value = await readRules();
    rules = parseRules($('rules').value);
  } catch(error) { $('rule-status').textContent = error.message; }
  if (!rules.length) $('rules-panel').open = true;
  if (web && !window.NotesAnywhere.web.connection()) {
    $('status').textContent = '请先在连接设置中填写后端地址和 API Token。';
    return;
  }
  await refresh();
}
init();
