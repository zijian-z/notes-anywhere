const $ = (s) => document.querySelector(s);
let currentTab = null;

async function refresh() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTab = tab || null;
  const got = await chrome.storage.sync.get({ serverUrl: '', disabledSites: [] });
  if (!got.serverUrl) {
    $('#setup').hidden = false;
    $('#main').hidden = true;
    return;
  }
  $('#setup').hidden = true;
  $('#main').hidden = false;
  $('#host').textContent = '后端：' + got.serverUrl.replace(/^https?:\/\//, '').replace(/\/+$/, '');
  let status = null;
  try {
    status = await chrome.tabs.sendMessage(currentTab?.id, { type: 'get-status' });
  } catch { /* 无内容脚本（浏览器内置页等） */ }
  const err = $('#page-error');
  if (!status) {
    err.hidden = false;
    err.textContent = '此页面不支持划线（浏览器内置页面、应用商店或未开启文件访问权限）。';
    $('#toggle-sidebar').disabled = true;
    $('#open-guide').disabled = true;
    $('#toggle-site').disabled = true;
    return;
  }
  err.hidden = true;
  $('#toggle-sidebar').disabled = !status.enabled;
  $('#open-guide').disabled = !status.enabled;
  $('#toggle-site').disabled = false;
  $('#count').textContent = status.count;
  $('#count-line').hidden = false;
  const disabled = status.disabled;
  const btn = $('#toggle-site');
  btn.textContent = disabled ? '本站启用' : '本站停用';
  $('#site-hint').textContent = disabled
    ? '划线功能已在本站停用。'
    : '快捷键 Alt+N 也可开关侧栏。';
}

$('#dashboard').addEventListener('click', async () => {
  await chrome.tabs.create({ url: chrome.runtime.getURL('dashboard/index.html') });
  window.close();
});

$('#go-options').addEventListener('click', () => chrome.runtime.openOptionsPage());

$('#toggle-sidebar').addEventListener('click', async () => {
  try { await chrome.tabs.sendMessage(currentTab.id, { type: 'toggle-sidebar' }); } catch { /* 忽略 */ }
  window.close();
});

$('#open-guide').addEventListener('click', async () => {
  try {
    const response = await chrome.tabs.sendMessage(currentTab.id, { type: 'open-guide' });
    if (response?.ok) window.close();
  } catch { /* 页面不可用 */ }
});

$('#toggle-site').addEventListener('click', async () => {
  const got = await chrome.storage.sync.get({ disabledSites: [] });
  const origin = new URL(currentTab.url).origin;
  const set = new Set(got.disabledSites || []);
  if (set.has(origin)) set.delete(origin); else set.add(origin);
  await chrome.storage.sync.set({ disabledSites: [...set] });
  try { await chrome.tabs.sendMessage(currentTab.id, { type: 'settings-updated' }); } catch { /* 忽略 */ }
  refresh();
});

refresh();
