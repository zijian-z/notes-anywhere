(() => {
  'use strict';

  const key = 'notes-anywhere.connection';
  function connection() {
    try { return JSON.parse(localStorage.getItem(key)) || null; }
    catch { return null; }
  }

  function serverOrigin(value) {
    const url = new URL(value);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
        url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
      throw new Error('请输入后端根地址，例如 https://notes.example.com');
    }
    return url.origin;
  }

  async function request(path, { method = 'GET', body } = {}, config = connection()) {
    if (!config?.server || !config.token) return { ok: false, status: 401, data: { error: '请先连接 Notes Anywhere' } };
    if (!path.startsWith('/api/')) throw new Error('无效的接口路径');
    const response = await fetch(serverOrigin(config.server) + path, {
      method,
      credentials: 'omit',
      redirect: 'error',
      headers: {
        Authorization: 'Bearer ' + config.token,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { ok: response.ok, status: response.status, data: await response.json().catch(() => null) };
  }

  function openSettings() {
    const existing = document.querySelector('#notes-anywhere-settings');
    if (existing) return;
    const dialog = document.createElement('dialog');
    dialog.id = 'notes-anywhere-settings';
    dialog.style.cssText = 'width:min(440px,calc(100% - 32px));padding:20px;box-sizing:border-box;border:1px solid #888;border-radius:12px;color-scheme:light dark;';
    dialog.innerHTML = `<form>
      <h2>连接 Notes Anywhere</h2>
      <label>后端地址<input name="server" type="url" required style="display:block;width:100%;box-sizing:border-box;font-size:16px;margin:4px 0 12px" placeholder="https://notes.example.com"></label>
      <label>API Token<input name="token" type="password" required autocomplete="off" style="display:block;width:100%;box-sizing:border-box;font-size:16px;margin:4px 0 12px"></label>
      <p>连接信息仅保存在当前站点的浏览器中。</p>
      <p role="status"></p>
      <button type="submit">连接</button>
      <button type="button" data-close>取消</button>
      <button type="button" data-forget>清除连接</button>
    </form>`;
    const form = dialog.querySelector('form');
    const fields = form.elements;
    const status = dialog.querySelector('[role=status]');
    const saved = connection();
    fields.server.value = saved?.server || '';
    fields.token.value = saved?.token || '';
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.querySelector('[data-close]').onclick = () => dialog.close();
    dialog.querySelector('[data-forget]').onclick = () => {
      localStorage.removeItem(key);
      location.reload();
    };
    form.onsubmit = async event => {
      event.preventDefault();
      const submit = dialog.querySelector('[type=submit]');
      submit.disabled = true;
      status.textContent = '正在验证连接…';
      try {
        const config = { server: serverOrigin(fields.server.value.trim()), token: fields.token.value.trim() };
        const response = await request('/api/me', {}, config);
        if (!response.ok || !response.data?.owner) throw new Error(response.data?.error || '无法验证后端连接');
        localStorage.setItem(key, JSON.stringify(config));
        location.reload();
      } catch (error) {
        status.textContent = error.message;
        submit.disabled = false;
      }
    };
    document.body.append(dialog);
    dialog.showModal();
  }

  window.NotesAnywhere ??= {};
  window.NotesAnywhere.web = { connection, request, openSettings };
})();
