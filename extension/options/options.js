const $ = (s) => document.querySelector(s);
const serverUrl = $('#server-url'), token = $('#token'), statusEl = $('#conn-status');

async function load() {
  const got = await chrome.storage.sync.get({ serverUrl: '', token: '', disabledSites: [] });
  serverUrl.value = got.serverUrl || '';
  token.value = got.token || '';
  renderSites(got.disabledSites || []);
  $('#guide-prompt').value = (await chrome.storage.local.get({ guidePrompt: '' })).guidePrompt;
}

function renderSites(sites) {
  const list = $('#site-list'), empty = $('#site-empty');
  list.replaceChildren();
  empty.hidden = sites.length > 0;
  for (const site of sites) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = site;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'plain';
    btn.textContent = '移除';
    btn.addEventListener('click', async () => {
      const cur = (await chrome.storage.sync.get({ disabledSites: [] })).disabledSites.filter((s) => s !== site);
      await chrome.storage.sync.set({ disabledSites: cur });
      renderSites(cur);
      notifyTabs();
    });
    li.append(name, btn);
    list.append(li);
  }
}

function notifyTabs() {
  chrome.tabs.query({}, (tabs) => {
    for (const tab of tabs) chrome.tabs.sendMessage(tab.id, { type: 'settings-updated' }).catch(() => {});
  });
}

$('#conn-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  await chrome.storage.sync.set({ serverUrl: serverUrl.value.trim(), token: token.value.trim() });
  statusEl.className = 'status ok';
  statusEl.textContent = '已保存';
  notifyTabs();
});

$('#test').addEventListener('click', async () => {
  statusEl.className = 'status';
  statusEl.textContent = '测试中…';
  // 先保存再测试，保证测试的是输入框中的值
  await chrome.storage.sync.set({ serverUrl: serverUrl.value.trim(), token: token.value.trim() });
  const res = await chrome.runtime.sendMessage({ type: 'api', path: '/api/me' });
  if (res?.ok) {
    statusEl.className = 'status ok';
    statusEl.textContent = res.data.ai_configured
      ? `连接成功，AI 讨论可用（owner: ${res.data.owner}）`
      : '连接成功，但后端未配置 AI（讨论功能不可用，划线不受影响）';
  } else {
    statusEl.className = 'status err';
    statusEl.textContent = '失败：' + (res?.data?.error || '未知错误');
  }
});

$('#guide-form').addEventListener('submit', async e => {
  e.preventDefault();
  await chrome.storage.local.set({ guidePrompt: $('#guide-prompt').value.trim() });
  $('#guide-status').textContent = '已保存';
});

load();
