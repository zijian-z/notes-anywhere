// Notes Anywhere 后台 Service Worker：
// 1. 统一代理内容脚本/弹窗发起的 API 请求（携带 Token，绕开各站点 CORS 差异）；
// 2. 维护工具栏角标（当前页批注数）；
// 3. 处理快捷键 Alt+N（打开/关闭批注侧栏）。

const DEFAULTS = { serverUrl: '', token: '', disabledSites: [] };

async function getSettings() {
  return { ...DEFAULTS, ...(await chrome.storage.sync.get(DEFAULTS)) };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    if (msg?.type === 'api') {
      const { serverUrl, token } = await getSettings();
      if (!serverUrl || !token) {
        sendResponse({ ok: false, status: 0, data: { error: '请先在插件选项中配置后端地址和 Token' } });
        return;
      }
      try {
        const base = serverUrl.trim().replace(/\/+$/, '');
        const r = await fetch(base + msg.path, {
          method: msg.method || 'GET',
          headers: {
            authorization: `Bearer ${token}`,
            ...(msg.body != null ? { 'content-type': 'application/json' } : {}),
          },
          // 消息体优先使用对象；已序列化字符串直接转发，避免重复编码。
          body: msg.body == null ? undefined : typeof msg.body === 'string' ? msg.body : JSON.stringify(msg.body),
        });
        const data = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
        sendResponse({ ok: r.ok, status: r.status, data });
      } catch (e) {
        sendResponse({ ok: false, status: 0, data: { error: '无法连接后端：' + (e?.message || '网络错误') } });
      }
      return;
    }
    if (msg?.type === 'loaded') {
      const count = Math.max(0, msg.count | 0);
      try {
        await chrome.action.setBadgeBackgroundColor({ color: '#2f6fed' });
        await chrome.action.setBadgeText({ text: count ? String(count) : '', tabId: sender.tab?.id });
      } catch { /* 页面卸载竞态时忽略 */ }
      return;
    }
  })();
  return true; // 异步 sendResponse
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-sidebar') return;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id != null) await chrome.tabs.sendMessage(tab.id, { type: 'toggle-sidebar' });
  } catch { /* 当前页没有内容脚本时忽略 */ }
});
