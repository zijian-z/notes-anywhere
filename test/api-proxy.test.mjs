import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../extension/background/service-worker.js', import.meta.url), 'utf8');
const contentSource = readFileSync(new URL('../extension/content/annotate.js', import.meta.url), 'utf8');

function proxyHarness() {
  let listener;
  const requests = [];
  const chrome = {
    storage: { sync: { get: async () => ({ serverUrl: 'https://example.com', token: 'test-token' }) } },
    runtime: { onMessage: { addListener: fn => { listener = fn; } } },
    commands: { onCommand: { addListener() {} } },
  };
  runInNewContext(source, {
    chrome,
    fetch: async (url, options) => {
      requests.push({ url, ...options });
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });
  const send = msg => new Promise(resolve => listener({ type: 'api', ...msg }, {}, resolve));
  return { send, requests };
}

test('API proxy serializes JSON exactly once for all write operations', async () => {
  const { send, requests } = proxyHarness();
  const writes = [
    { method: 'POST', path: '/api/annotations', body: { exact: '原文', note: '', color: 'yellow' } },
    { method: 'POST', path: '/api/annotations', body: { exact: '原文', note: 'test', color: 'green' } },
    { method: 'PATCH', path: '/api/annotations/id', body: { note: 'edited', color: 'blue' } },
    { method: 'POST', path: '/api/annotations/status', body: { reports: [{ id: 'id', anchor_status: 'anchored' }] } },
    { method: 'POST', path: '/api/annotations/id/discussion', body: { id: 'turn', question: 'why?' } },
  ];
  for (const msg of writes) {
    assert.equal((await send(msg)).ok, true);
    const req = requests.at(-1);
    assert.deepEqual(JSON.parse(req.body), msg.body);
    assert.equal(req.headers['content-type'], 'application/json');
    assert.equal(req.headers.authorization, 'Bearer test-token');
  }
});

test('pre-serialized JSON is not double-encoded and GET has no body', async () => {
  const { send, requests } = proxyHarness();
  const body = JSON.stringify({ exact: '原文', note: 'test' });
  await send({ method: 'POST', path: '/api/annotations', body });
  assert.equal(requests.at(-1).body, body);
  await send({ path: '/api/me' });
  assert.equal(requests.at(-1).body, undefined);
  assert.equal(requests.at(-1).headers['content-type'], undefined);
});

test('content script delegates JSON serialization to the API proxy', () => {
  assert.doesNotMatch(contentSource, /body:\s*JSON\.stringify\(/);
});
