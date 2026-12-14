// Notes Anywhere 内容脚本：在任意网页提供划线、批注与 AI 讨论。
// 页面正文的高亮（mark.notes-anywhere）直接插入页面 DOM，样式由 content.css 注入；
// 全部交互 UI 放在宿主元素 <notes-anywhere-host> 的 Shadow DOM 内，与站点样式互相隔离。
// 网络请求统一经后台 Service Worker 代理（见 background/service-worker.js）。
(function () {
  'use strict';
  const embedded = document.documentElement.hasAttribute('data-notes-anywhere');
  const web = !!document.currentScript?.hasAttribute('data-notes-anywhere-entry');
  // Chrome content scripts use an isolated JS world but share this DOM marker.
  if (embedded !== web) return;
  if (window.__notesAnywhereLoaded) return;
  window.__notesAnywhereLoaded = true;

  const anchor = window.NotesAnywhere && window.NotesAnywhere.anchor;
  if (!anchor) return;

  const contentRoot = () => web ? document.querySelector('[data-notes-anywhere-content]') : document.body;
  const HOST_TAG = 'notes-anywhere-host';
  // 不参与文本索引、也不做划线的区域
  const SKIP_SELECTOR = 'script,style,noscript,template,iframe,object,embed,svg,canvas,textarea,select';

  // ---------- 全局状态 ----------
  let settings = { serverUrl: '', token: '', disabledSites: [] };
  let engineOn = false;        // 是否已启动完整功能
  let booted = false;          // 引擎已构建 UI/监听
  let bootToken = 0;           // SPA 路由变化时递增，作废在途异步操作
  let urlKey = null;
  let annos = [];
  let pending = null;          // 待保存的选区描述
  let selectedId = null;       // 右侧列表选中的划线；不等同于打开的详情
  let selectionRevision = 0;   // 防止迟到的详情检查打开旧划线
  let discussion = null;       // 当前打开的讨论 { annotation, selection, turns, ... }
  const summaries = new Map(); // 批注 id → 讨论摘要（用于列表徽标与轮询）
  let summaryRevision = 0;
  let pollTimer = null, polling = false;
  let applying = 0;            // 自身改 DOM 期间屏蔽 MutationObserver
  let ui = null;               // { host, shadow, refs }
  let globalInstalled = false;

  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  /** crypto.randomUUID 的兜底（http 页面非安全上下文时不可用） */
  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  // ---------- 设置 ----------
  async function readSettings() {
    const got = await chrome.storage.sync.get({ serverUrl: '', token: '', disabledSites: [] });
    settings = got;
    return settings;
  }
  function siteDisabled() { return (settings.disabledSites || []).includes(location.origin); }
  function configured() { return !!(settings.serverUrl && settings.token); }

  // ---------- API（经后台代理） ----------
  async function api(path, opt = {}) {
    const method = opt.method || 'GET';
    const res = web
      ? await window.NotesAnywhere.web.request(path, { method, body: opt.body })
      : await chrome.runtime.sendMessage({ type: 'api', path, method, body: opt.body });
    if (!res) throw new Error('后台服务不可用，请重新加载插件');
    if (!res.ok) {
      const message = (res.data && res.data.error) || `请求失败（${res.status}）`;
      const e = new Error(message);
      e.status = res.status;
      throw e;
    }
    return res.data;
  }

  // ---------- 文本索引（页面正文全文） ----------
  function buildIndex() {
    const nodes = []; const map = new Map(); let text = '';
    const walker = document.createTreeWalker(contentRoot(), NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        const p = n.parentElement;
        if (!p || p.closest(SKIP_SELECTOR) || p.closest(HOST_TAG)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      map.set(n, text.length);
      nodes.push({ node: n, start: text.length });
      text += n.data;
    }
    return { text, nodes, map };
  }

  /** 把 DOM 边界点换算成正文全文中的字符偏移；无法解析时返回 null。 */
  function offsetOf(idx, container, offset) {
    try {
      if (!container || !contentRoot().contains(container.nodeType === 1 ? container : container.parentElement)) return null;
      const probe = document.createRange();
      probe.setStart(contentRoot(), 0);
      probe.setEnd(container, offset);
      let len = 0;
      const scratch = document.createRange();
      for (const { node } of idx.nodes) {
        if (!probe.intersectsNode(node)) continue;
        if (probe.endContainer === node && probe.endOffset <= node.data.length) {
          scratch.setStart(node, 0);
          scratch.setEnd(node, probe.endOffset);
          len += scratch.toString().length;
        } else {
          len += node.data.length;
        }
      }
      return len;
    } catch {
      return null;
    }
  }

  function headingPositions(idx) {
    const out = [];
    for (const h of contentRoot().querySelectorAll('h1,h2,h3,h4,h5,h6')) {
      if (h.closest(SKIP_SELECTOR) || h.closest(HOST_TAG) || !h.textContent.trim()) continue;
      const off = offsetOf(idx, h, 0);
      if (off != null) out.push({ id: h.id || null, text: h.textContent.trim().slice(0, 300), off });
    }
    return out.sort((a, b) => a.off - b.off);
  }
  function headingAt(headings, pos) {
    let best = { id: null, text: null };
    for (const h of headings) { if (h.off <= pos) best = h; else break; }
    return best;
  }

  // ---------- 高亮 DOM ----------
  function wrap(idx, start, end, a) {
    const marks = [];
    for (const { node, start: ns } of idx.nodes) {
      const ne = ns + node.data.length;
      if (ne <= start || ns >= end || !node.data.length) continue;
      if (!node.parentNode) continue; // 索引建立后节点被站点移除
      // 表格/列表结构里空白文本节点包上 mark 会破坏布局，跳过
      if (!node.data.trim() && node.parentElement.closest('table,tbody,thead,tfoot,tr,ul,ol,dl')) continue;
      let n = node;
      const s = Math.max(start, ns) - ns, e = Math.min(end, ne) - ns;
      if (e < n.data.length) n.splitText(e);
      if (s > 0) n = n.splitText(s);
      if (!n.data.length) continue;
      const m = document.createElement('mark');
      m.className = 'notes-anywhere c-' + a.color + (a.note ? ' has-note' : '');
      m.dataset.naId = a.id;
      n.parentNode.insertBefore(m, n);
      m.appendChild(n);
      marks.push(m);
    }
    return marks;
  }
  function unwrap(id) {
    document.querySelectorAll(`mark.notes-anywhere[data-na-id="${CSS.escape(id)}"]`).forEach((m) => {
      const p = m.parentNode;
      if (!p) return;
      while (m.firstChild) p.insertBefore(m.firstChild, m);
      p.removeChild(m);
      p.normalize();
    });
  }
  function unwrapAll() { for (const a of annos) unwrap(a.id); }
  function restyleMarks(a) {
    document.querySelectorAll(`mark.notes-anywhere[data-na-id="${CSS.escape(a.id)}"]`).forEach((m) => {
      m.className = 'notes-anywhere c-' + a.color + (a.note ? ' has-note' : '');
    });
  }

  function focusAnno(id) {
    const m = document.querySelector(`mark.notes-anywhere[data-na-id="${CSS.escape(id)}"]`);
    if (!m) return;
    m.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'center' });
    document.querySelectorAll(`mark.notes-anywhere[data-na-id="${CSS.escape(id)}"]`).forEach((x) => {
      x.classList.remove('flash');
      void x.offsetWidth; // 重新触发动画
      x.classList.add('flash');
      setTimeout(() => x.classList.remove('flash'), 1500);
    });
  }

  // ---------- Shadow DOM UI ----------
  const STYLES = `
    :host { all: initial; }
    * , *::before, *::after { box-sizing: border-box; }
    /* 面板类的 display:flex 会覆盖 UA 对 [hidden] 的 display:none，必须显式压回去 */
    [hidden] { display: none !important; }
    .nany-root { position: fixed; inset: 0; pointer-events: none; z-index: 2147483646;
      font-family: system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
      font-size: 14px; line-height: 1.6; color: #1f2328; }
    .nany-root * { pointer-events: auto; }
    button { font: inherit; cursor: pointer; }

    /* ---- 浮动按钮 ---- */
    .nany-fab { position: absolute; right: 18px; bottom: 18px; width: 46px; height: 46px; border-radius: 50%;
      border: none; background: #2f6fed; color: #fff; display: flex; align-items: center; justify-content: center;
      box-shadow: 0 4px 14px rgba(31, 35, 40, .35); opacity: .82; transition: opacity .15s, transform .15s; }
    .nany-fab:hover { opacity: 1; transform: translateY(-1px); }
    .nany-fab.active { background: #1a4fc4; }
    .nany-fab-badge { position: absolute; top: -5px; right: -6px; min-width: 19px; height: 19px; padding: 0 5px;
      border-radius: 10px; background: #e5484d; color: #fff; font-size: 12px; line-height: 19px; text-align: center; font-weight: 600; }

    /* ---- 选区工具条 ---- */
    .nany-toolbar { position: absolute; z-index: 3; display: flex; align-items: center; gap: 2px; padding: 5px;
      background: #fff; border-radius: 10px; box-shadow: 0 6px 22px rgba(31,35,40,.25); border: 1px solid rgba(31,35,40,.08); }
    .nany-tb-dot { width: 28px; height: 28px; border-radius: 7px; border: 1px solid rgba(31,35,40,.12); background: #fff;
      display: flex; align-items: center; justify-content: center; }
    .nany-tb-dot i { width: 15px; height: 15px; border-radius: 4px; display: block; }
    .nany-tb-dot:hover { background: #f4f6f8; }
    .c-dot-yellow { background: rgba(255, 213, 79, .95); }
    .c-dot-green { background: rgba(105, 190, 110, .95); }
    .c-dot-blue { background: rgba(90, 160, 240, .95); }
    .c-dot-pink { background: rgba(240, 130, 170, .95); }
    .nany-tb-btn { height: 28px; padding: 0 10px; border-radius: 7px; border: none; background: #fff; color: #1f2328; font-size: 13px; white-space: nowrap; }
    .nany-tb-btn:hover { background: #f4f6f8; }
    .nany-tb-btn.ai { color: #2f6fed; font-weight: 600; }
    .nany-tb-btn.highlight { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; }
    .nany-tb-btn.highlight i { display: inline-block; width: 13px; height: 13px; border-radius: 3px; }
    .nany-tb-btn.note { color: #6b7280; }
    .nany-tb-sep { width: 1px; height: 18px; margin: 0 4px; background: rgba(31,35,40,.15); }
    .nany-tb-x { width: 24px; height: 24px; border: none; background: transparent; color: #6b7280; border-radius: 6px; font-size: 13px; }
    .nany-tb-x:hover { background: #f4f6f8; }

    /* ---- 右侧划线列表 ---- */
    .nany-sidebar { position: absolute; top: 0; right: 0; bottom: 0; width: min(360px, 82vw);
      background: #fff; border-left: 1px solid #dfe3e8; box-shadow: -8px 0 28px rgba(31,35,40,.16);
      display: flex; flex-direction: column; overflow: hidden; }
    /* ---- 居中阅读详情，与右侧列表独立 ---- */
    .nany-detail { position: absolute; z-index: 2; top: 50%; left: 50%; transform: translate(-50%, -50%);
      width: min(900px, calc(100vw - 48px)); height: min(840px, 86vh); height: min(840px, 86dvh);
      background: #fff; border: 1px solid #dfe3e8; border-radius: 16px;
      box-shadow: 0 20px 70px rgba(31,35,40,.28), 0 2px 12px rgba(31,35,40,.10);
      display: flex; flex-direction: column; overflow: hidden; isolation: isolate; }
    .nany-sb-head { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 12px;
      padding: 12px 20px; border-bottom: 1px solid #eceef1; }
    .nany-sb-head-left { display: flex; align-items: center; gap: 12px; min-width: 0; }
    .nany-th-close { flex: none; background: transparent; color: #57606a; border: 1px solid #dfe3e8;
      border-radius: 7px; padding: 5px 9px; font-size: 13px; }
    .nany-th-close:hover { background: #f4f6f8; }
    .nany-sb-title { font-weight: 700; font-size: 15px; }
    .nany-sb-count { color: #2f6fed; }
    .nany-ibtn { width: 28px; height: 28px; border: none; background: transparent; color: #6b7280; border-radius: 6px;
      display: inline-flex; align-items: center; justify-content: center; }
    .nany-ibtn:hover { background: #f4f6f8; color: #1f2328; }
    .nany-sb-body { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 10px 20px; }
    .nany-list { list-style: none; margin: 0; padding: 0; }
    .nany-item { margin: 4px 0; border-radius: 8px; }
    .nany-item.active { background: #edf4ff; }
    .nany-item-actions { display: flex; justify-content: flex-end; gap: 6px; padding: 0 8px 6px; }
    .nany-item-action { border: 0; background: transparent; color: #2f6fed; border-radius: 5px; padding: 3px 6px; font-size: 12px; }
    .nany-item-action:hover { background: #e2e9f5; }
    .nany-item-action.delete { color: #9a6064; }
    .nany-item-title { display: flex; width: 100%; gap: 8px; align-items: baseline; text-align: left; border: none;
      background: transparent; padding: 8px 9px; border-radius: 8px; }
    .nany-item-title:hover { background: #f4f6f8; }
    .nany-item-title.active { background: transparent; }
    .nany-item-text { flex: 1; font-size: 13px; color: #1f2328; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
    .nany-item-badge { flex: none; font-size: 11.5px; color: #8a929c; white-space: nowrap; }
    .nany-item-badge[data-state=pending] { color: #b8860b; }
    .nany-item-badge[data-state=failed] { color: #e5484d; }
    .nany-item-badge .miss { color: #e08700; }
    .nany-empty { margin: 24px 12px; color: #8a929c; font-size: 13px; text-align: center; }

    /* ---- 讨论面板 ---- */
    .nany-thread { flex: 1; min-height: 0; min-width: 0; background: #fff; display: flex; flex-direction: column; }
    .nany-th-title { font-weight: 700; font-size: 15px; }
    .nany-quote { flex: none; margin: 10px 20px 4px; padding: 10px 12px; background: #fff7dd; border-left: 3px solid #f0c33c;
      border-radius: 6px; font-size: 13px; color: #5c5100; max-height: min(96px, 14vh); overflow-y: auto;
      overscroll-behavior: contain; white-space: pre-wrap; overflow-wrap: anywhere; }
    .nany-history { flex: 1; min-height: 0; min-width: 0; overflow-y: auto; overscroll-behavior: contain;
      padding: 14px 24px 24px; display: flex; flex-direction: column; gap: 20px; scrollbar-gutter: stable;
      -webkit-overflow-scrolling: touch; }
    .nany-msg { flex: none; min-width: 0; }
    .nany-msg b { display: block; font-size: 12px; color: #8a929c; margin-bottom: 4px; }
    .nany-msg .body { font-size: 15px; line-height: 1.75; white-space: pre-wrap; overflow-wrap: anywhere; }
    .nany-msg.question { align-self: flex-end; max-width: 90%; padding: 10px 14px; background: #f1f5f9; border-radius: 12px; }
    .nany-msg.answer .body, .nany-msg.legacy-answer .body { white-space: normal; }
    .nany-md { font-size: 15px; }
    .nany-md p { margin: 0 0 .85em; } .nany-md p:last-child { margin-bottom: 0; }
    .nany-md pre { background: #f4f6f8; border: 1px solid #e6e9ed; border-radius: 8px; padding: 9px 10px; overflow-x: auto; }
    .nany-md code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; background: #f4f6f8; border-radius: 4px; padding: .1em .35em; }
    .nany-md pre code { background: transparent; padding: 0; }
    .nany-md ul, .nany-md ol { margin: .3em 0; padding-left: 1.4em; }
    .nany-md h1,.nany-md h2,.nany-md h3,.nany-md h4 { font-size: 17px; margin: 1em 0 .4em; }
    .nany-md a { color: #2f6fed; }
    .nany-md blockquote { margin: .4em 0; padding: .2em .8em; border-left: 3px solid #dfe3e8; color: #57606a; }
    .nany-md table { display: block; max-width: 100%; overflow-x: auto; border-collapse: collapse; } .nany-md td,.nany-md th { border: 1px solid #dfe3e8; padding: 5px 9px; }
    .nany-status { flex: none; margin: 0 20px 6px; font-size: 12.5px; color: #8a929c; }
    .nany-status:empty { display: none; }
    .nany-status.err { color: #e5484d; }
    .nany-composer { flex: none; padding: 10px 20px 16px; border-top: 1px solid #eceef1; }
    .nany-colors { display: flex; gap: 8px; margin-bottom: 6px; }
    .nany-colors label { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; color: #57606a; cursor: pointer; }
    .nany-colors input { accent-color: #2f6fed; }
    .nany-colors .dot { width: 13px; height: 13px; border-radius: 4px; display: inline-block; }
    .nany-composer textarea { display: block; width: 100%; min-height: 58px; max-height: min(160px, 20vh); resize: vertical; border: 1px solid #dfe3e8;
      border-radius: 8px; padding: 8px 10px; font: inherit; background: #fff; color: inherit; }
    .nany-composer textarea:focus-visible { outline: 2px solid #2f6fed33; border-color: #2f6fed; }
    .nany-actions { display: flex; justify-content: space-between; margin-top: 8px; }
    .nany-send { background: #2f6fed; color: #fff; border: none; border-radius: 8px; padding: 7px 16px; font-weight: 600; }
    .nany-send:hover { background: #2661d6; }
    .nany-send:disabled, .nany-del:disabled { opacity: .5; cursor: not-allowed; }
    .nany-del { background: transparent; color: #e5484d; border: 1px solid rgba(229,72,77,.4); border-radius: 8px; padding: 6px 12px; }
    .nany-del:hover { background: #fdeff0; }

    /* ---- 批注对话框 ---- */
    .nany-dialog { position: fixed; inset: 0; margin: auto; width: min(430px, 92vw); border: none; border-radius: 12px;
      padding: 0; box-shadow: 0 18px 50px rgba(31,35,40,.35); color: #1f2328; background: #fff; }
    .nany-dialog::backdrop { background: rgba(31,35,40,.4); }
    .nany-dlg-form { padding: 16px; }
    .nany-dlg-title { font-weight: 700; font-size: 15px; margin: 0 0 8px; }
    .nany-dlg-quote { margin: 0 0 10px; padding: 8px 10px; background: #fff7dd; border-radius: 6px; font-size: 12.5px;
      color: #5c5100; max-height: 72px; overflow-y: auto; white-space: pre-wrap; }
    .nany-dlg-form textarea { width: 100%; min-height: 88px; border: 1px solid #dfe3e8; border-radius: 8px; padding: 8px 10px; font: inherit; }
    .nany-dlg-colors { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 10px 0 14px; }
    .nany-dlg-colors label { position: relative; display: inline-flex; align-items: center; gap: 6px; padding: 5px 8px; border-radius: 6px; cursor: pointer; font-size: 12px; }
    .nany-dlg-colors input { position: absolute; opacity: 0; width: 1px; height: 1px; }
    .nany-dlg-colors .dot { display: inline-block; width: 18px; height: 18px; border-radius: 4px; border: 1px solid rgba(31,35,40,.18); }
    .nany-dlg-colors input:checked + .dot { outline: 2px solid #2f6fed; outline-offset: 2px; }
    .nany-dlg-colors input:focus-visible + .dot { outline: 2px dashed #2f6fed; outline-offset: 3px; }
    .nany-dlg-actions { display: flex; justify-content: flex-end; gap: 8px; }
    .nany-btn-plain { background: transparent; color: #57606a; border: 1px solid #dfe3e8; border-radius: 8px; padding: 7px 14px; }
    .nany-btn-plain:hover { background: #f4f6f8; }
    .nany-btn-primary { background: #2f6fed; color: #fff; border: none; border-radius: 8px; padding: 7px 16px; font-weight: 600; }
    .nany-btn-primary:disabled { opacity: .5; cursor: not-allowed; }

    /* ---- Toast ---- */
    .nany-toast { position: absolute; z-index: 4; left: 50%; bottom: 76px; transform: translateX(-50%); background: rgba(31,35,40,.92);
      color: #fff; padding: 9px 18px; border-radius: 10px; font-size: 13.5px; max-width: 78vw; text-align: center;
      box-shadow: 0 6px 20px rgba(31,35,40,.3); }

    @media (max-width: 600px) {
      .nany-fab { bottom: max(18px, env(safe-area-inset-bottom)); }
      .nany-tb-btn, .nany-tb-dot { min-height: 38px; }
      .nany-dialog textarea { font-size: 16px; }
      .nany-toolbar.touch { position: fixed; top: auto !important; left: 50% !important;
        bottom: calc(70px + env(safe-area-inset-bottom)); transform: translateX(-50%); }
      .nany-detail { width: calc(100vw - 20px); height: 88vh; height: 88dvh; border-radius: 12px; }
      .nany-sb-head { padding: 9px 12px; }
      .nany-sb-body, .nany-history { padding: 10px 14px; }
      .nany-quote { margin: 8px 12px 4px; }
      .nany-composer { padding: 8px 12px 12px; }
      .nany-composer textarea { font-size: 16px; }
      .nany-status { margin-inline: 12px; }
    }
    @media (max-height: 450px) {
      .nany-detail { height: calc(100vh - 16px); height: calc(100dvh - 16px); }
      .nany-quote { max-height: 42px; margin-block: 3px; padding-block: 4px; }
      .nany-sb-head, .nany-composer { padding-block: 6px; }
      .nany-composer textarea { min-height: 38px; max-height: 70px; }
      .nany-actions { margin-top: 4px; }
    }
    @media (prefers-color-scheme: dark) {
      .nany-root { color: #e6e8eb; }
      .nany-toolbar, .nany-sidebar, .nany-detail { background: #1c2127; }
      .nany-item.active { background: #26364d; }
      .nany-item-action { color: #8ab4ff; }
      .nany-item-action.delete { color: #f3a1a4; }
      .nany-item-action:hover { background: #354258; }
      .nany-tb-dot, .nany-tb-btn { background: transparent; color: #e6e8eb; }
      .nany-tb-btn.ai { color: #8ab4ff; }
      .nany-tb-btn.note { color: #b4bdc9; }
      .nany-tb-dot:hover, .nany-tb-btn:hover, .nany-item-title:hover, .nany-ibtn:hover { background: #262c34; }
      .nany-sidebar, .nany-detail, .nany-sb-head, .nany-composer, .nany-th-close { border-color: #2a3038; }
      .nany-th-close { color: #cdd3da; }
      .nany-th-close:hover, .nany-msg.question { background: #262c34; }
      .nany-thread { background: #191e23; }
      .nany-quote { background: #3a3315; color: #ffe9a8; }
      .nany-item-text { color: #e6e8eb; }
      .nany-md pre, .nany-md code { background: #262c34; }
      .nany-md pre { border-color: #2a3038; }
      .nany-composer textarea, .nany-dlg-form textarea { background: #14181c; border-color: #2a3038; color: #e6e8eb; }
      .nany-btn-plain { color: #cdd3da; border-color: #2a3038; }
      .nany-btn-plain:hover { background: #262c34; }
    }
  `;

  const ICON_PEN = '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
  const ICON_CLOSE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';

  function buildUI() {
    const host = document.createElement(HOST_TAG);
    host.style.position = 'fixed';
    host.style.inset = '0';
    host.style.zIndex = '2147483646';
    host.style.pointerEvents = 'none';
    document.documentElement.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    let sheetOk = false;
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(STYLES);
      shadow.adoptedStyleSheets = [sheet];
      sheetOk = true;
    } catch { /* 走 <style> 兜底 */ }
    if (!sheetOk) {
      const st = document.createElement('style');
      st.textContent = STYLES;
      shadow.append(st);
    }
    const root = document.createElement('div');
    root.className = 'nany-root';
    root.innerHTML = `
      <button class="nany-fab" type="button" aria-label="本页划线" title="本页划线">${ICON_PEN}<span class="nany-fab-badge" hidden></span></button>
      <aside class="nany-sidebar" hidden aria-label="本页划线">
        <header class="nany-sb-head">
          <span class="nany-sb-title">本页划线 <b class="nany-sb-count"></b></span>
          <button class="nany-ibtn nany-sb-close" type="button" title="关闭列表" aria-label="关闭列表">${ICON_CLOSE}</button>
        </header>
        <div class="nany-sb-body">
          <ul class="nany-list"></ul>
          <p class="nany-empty">本页暂无划线。选中正文即可直接划线或与 AI 讨论，批注可选。</p>
        </div>
      </aside>
      <section class="nany-detail" hidden aria-label="批注和 AI 讨论详情">
        <header class="nany-sb-head">
          <div class="nany-sb-head-left">
            <span class="nany-th-title">AI 讨论</span>
            <button class="nany-th-edit nany-th-close" type="button" hidden>编辑批注</button>
          </div>
          <button class="nany-ibtn nany-th-dismiss" type="button" title="关闭详情" aria-label="关闭详情">${ICON_CLOSE}</button>
        </header>
        <section class="nany-thread">
          <blockquote class="nany-quote"></blockquote>
          <div class="nany-history" tabindex="-1"></div>
          <p class="nany-status"></p>
          <form class="nany-composer">
            <div class="nany-colors" hidden>
              ${['yellow', 'green', 'blue', 'pink'].map((c) => `
                <label><input type="radio" name="nany-color" value="${c}" ${c === 'yellow' ? 'checked' : ''}>
                <span class="dot c-dot-${c}"></span></label>`).join('')}
            </div>
            <textarea placeholder="向 AI 提问，例如：这段在讲什么？"></textarea>
            <div class="nany-actions">
              <button type="button" class="nany-del">删除</button>
              <button type="submit" class="nany-send">发送给 AI</button>
            </div>
          </form>
        </section>
      </section>
      <div class="nany-toolbar" hidden>
        <button type="button" class="nany-tb-btn highlight" data-color="yellow" title="直接保存黄色划线，不需要填写批注"><i class="c-dot-yellow"></i>划线</button>
        ${[['green', '绿色'], ['blue', '蓝色'], ['pink', '粉色']].map(([c, label]) => `
          <button type="button" class="nany-tb-dot" data-color="${c}" title="${label}划线" aria-label="${label}划线"><i class="c-dot-${c}"></i></button>`).join('')}
        <span class="nany-tb-sep"></span>
        <button type="button" class="nany-tb-btn ai" data-act="discussion" title="保存划线并与 AI 讨论">问 AI</button>
        <button type="button" class="nany-tb-btn note" data-act="note" title="可选：写下自己的想法">批注</button>
        <button type="button" class="nany-tb-x" title="收起">✕</button>
      </div>
      <dialog class="nany-dialog">
        <form class="nany-dlg-form" method="dialog">
          <p class="nany-dlg-title">添加批注</p>
          <blockquote class="nany-dlg-quote"></blockquote>
          <textarea placeholder="写下你的想法（仅保存，不发送给 AI）…"></textarea>
          <div class="nany-dlg-colors">
            ${[['yellow', '黄色'], ['green', '绿色'], ['blue', '蓝色'], ['pink', '粉色']].map(([c, label]) => `
              <label><input type="radio" name="nany-dlg-color" value="${c}" ${c === 'yellow' ? 'checked' : ''}>
                <span class="dot c-dot-${c}" aria-hidden="true"></span><span>${label}</span></label>`).join('')}
          </div>
          <div class="nany-dlg-actions">
            <button type="button" class="nany-btn-plain nany-dlg-cancel">取消</button>
            <button type="submit" class="nany-btn-primary nany-dlg-save">保存批注</button>
          </div>
        </form>
      </dialog>
      <div class="nany-toast" hidden></div>
    `;
    shadow.append(root);
    const $ = (sel) => root.querySelector(sel);
    ui = {
      host, shadow, root,
      fab: $('.nany-fab'), fabBadge: $('.nany-fab-badge'),
      sidebar: $('.nany-sidebar'), sbClose: $('.nany-sb-close'), sbCount: $('.nany-sb-count'),
      list: $('.nany-list'), empty: $('.nany-empty'), listBody: $('.nany-sb-body'), sbTitle: $('.nany-sb-title'),
      detail: $('.nany-detail'), thread: $('.nany-thread'), thTitle: $('.nany-th-title'), thClose: $('.nany-th-dismiss'), thEdit: $('.nany-th-edit'),
      quote: $('.nany-quote'), history: $('.nany-history'), status: $('.nany-status'),
      colors: $('.nany-colors'), input: $('.nany-composer textarea'),
      send: $('.nany-send'), del: $('.nany-del'),
      toolbar: $('.nany-toolbar'),
      dialog: $('.nany-dialog'), dlgTitle: $('.nany-dlg-title'), dlgQuote: $('.nany-dlg-quote'),
      dlgText: $('.nany-dlg-form textarea'), dlgSave: $('.nany-dlg-save'), dlgCancel: $('.nany-dlg-cancel'),
      toast: $('.nany-toast'),
    };
  }

  let toastTimer;
  function toast(msg) {
    if (!ui) return;
    ui.toast.textContent = msg;
    ui.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { ui.toast.hidden = true; }, 2400);
  }

  // ---------- 选区 ----------
  function currentSelection() {
    const sel = getSelection();
    if (!sel.rangeCount || sel.isCollapsed) return null;
    const r = sel.getRangeAt(0);
    const idx = buildIndex();
    const start = offsetOf(idx, r.startContainer, r.startOffset);
    const end = offsetOf(idx, r.endContainer, r.endOffset);
    if (start == null || end == null || end <= start) return null;
    const d = anchor.describe(idx.text, start, end);
    if (!d.exact.trim() || d.exact.length > 20000) return null;
    return { ...d, rect: r.getBoundingClientRect(), idx };
  }

  let selectionTimer;
  let dismissedSelection = '';
  const selectionKey = (s) => (s ? `${s.start}:${s.end}:${s.exact}` : '');
  function hideToolbar(dismiss = false) {
    clearTimeout(selectionTimer);
    if (dismiss && pending) dismissedSelection = selectionKey(pending);
    if (ui) ui.toolbar.hidden = true;
  }
  function showToolbar() {
    if (!ui || ui.dialog.open) return hideToolbar();
    const s = currentSelection();
    if (!s || selectionKey(s) === dismissedSelection) return hideToolbar();
    pending = s;
    ui.toolbar.hidden = false;
    ui.toolbar.classList.toggle('touch', web && matchMedia('(pointer: coarse)').matches);
    const x = Math.min(Math.max(8, s.rect.left + s.rect.width / 2 - ui.toolbar.offsetWidth / 2), innerWidth - ui.toolbar.offsetWidth - 8);
    const above = s.rect.top - ui.toolbar.offsetHeight - 8;
    const y = above > 60 ? above : Math.min(s.rect.bottom + 8, innerHeight - ui.toolbar.offsetHeight - 8);
    ui.toolbar.style.left = Math.max(8, x) + 'px';
    ui.toolbar.style.top = Math.max(8, y) + 'px';
  }
  const scheduleToolbar = () => { clearTimeout(selectionTimer); selectionTimer = setTimeout(showToolbar, 180); };

  function installSelectionWatch() {
    // document/window 级监听只装一次（引擎停用/重启后仍有效，内部判 ui 状态）
    if (!installSelectionWatch.done) {
      installSelectionWatch.done = true;
      document.addEventListener('pointerdown', (e) => {
        if (ui && e.composedPath().includes(ui.host)) return;
        hideToolbar(true);
      });
      document.addEventListener('pointerup', (e) => {
        if (ui && e.composedPath().includes(ui.host)) return;
        scheduleToolbar();
      });
      // 轻量预判，避免拖选过程中反复全页建索引；完整校验放到防抖后的 showToolbar 里
      document.addEventListener('selectionchange', () => {
        const sel = getSelection();
        if (!sel.rangeCount || sel.isCollapsed) { dismissedSelection = ''; hideToolbar(); }
        else scheduleToolbar();
      });
      addEventListener('scroll', () => hideToolbar(true), { passive: true, capture: true });
      addEventListener('resize', () => hideToolbar(true));
      addEventListener('blur', () => hideToolbar(true));
      document.addEventListener('visibilitychange', () => { if (document.hidden) hideToolbar(true); });
      document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || !engineOn || !ui) return;
        if (ui.dialog.open) return; // 对话框交给原生 Esc
        if (detailOpen()) closeDiscussion();
        else if (sidebarOpen()) setSidebar(false);
      });
    }
    ui.toolbar.addEventListener('pointerdown', (e) => e.preventDefault());
    ui.toolbar.addEventListener('click', onToolbarClick);
  }

  async function onToolbarClick(e) {
    if (web && !window.NotesAnywhere.web.connection()) return window.NotesAnywhere.web.openSettings();
    const b = e.target.closest('button');
    if (!b || !pending) return;
    if (b.classList.contains('nany-tb-x')) { hideToolbar(true); getSelection().removeAllRanges(); return; }
    const selected = pending;
    const page = bootToken;
    hideToolbar(true);
    pending = null;
    if (b.dataset.color || b.dataset.act === 'discussion') {
      // 两个主要操作都直接保存空 note；仅点击“问 AI”才打开讨论，不自动发请求。
      try {
        const a = await create(selected, b.dataset.color || 'yellow', undefined, '');
        if (!ui || page !== bootToken) return;
        toast('已保存划线');
        if (b.dataset.act === 'discussion') openDiscussion(a, null, true);
      } catch (err) {
        if (page === bootToken) toast('保存失败：' + err.message);
      }
    } else if (b.dataset.act === 'note') {
      openNoteDialog(null, selected);
    }
  }

  // ---------- 数据 ----------
  async function create(sel, color, clientId, note = '') {
    const page = bootToken;
    const idx = sel.idx || buildIndex();
    const h = headingAt(headingPositions(idx), sel.start);
    const body = {
      url: urlKey, title: document.title.slice(0, 500), heading_id: h.id, heading_text: h.text,
      exact: sel.exact, prefix: sel.prefix, suffix: sel.suffix,
      pos_start: sel.start, pos_end: sel.end, color, note,
      client_id: clientId ?? uuid(),
    };
    const { annotation } = await api('/api/annotations', { method: 'POST', body });
    const a = { ...annotation, loc: { status: 'anchored', start: sel.start, end: sel.end } };
    // 路由变化或停用后不把旧页面的结果插入当前页面。
    if (page !== bootToken || !engineOn) return a;
    annos.push(a);
    applying++;
    try { wrap(idx, sel.start, sel.end, a); } finally { applying--; }
    getSelection().removeAllRanges();
    renderAnnotationList();
    notifyBadge();
    return a;
  }

  async function loadAnnotations() {
    const token = bootToken;
    ensureUI();
    if (web && !window.NotesAnywhere.web.connection()) return;
    let list = [];
    try {
      list = (await api(`/api/annotations?url=${encodeURIComponent(urlKey)}`)).annotations;
    } catch (e) {
      toast(!web && e.status === 401 ? 'Token 无效或未配置，请在插件选项中检查' : '批注加载失败：' + e.message);
      return;
    }
    if (token !== bootToken) return;
    const reports = [];
    const idx = buildIndex();
    annos = list.map((a) => {
      const r = anchor.locate(idx.text, { exact: a.exact, prefix: a.prefix, suffix: a.suffix, start: a.pos_start, end: a.pos_end });
      if (r.status !== a.anchor_status) reports.push({ id: a.id, anchor_status: r.status });
      return { ...a, loc: r };
    });
    applying++;
    try {
      for (const a of annos) if (a.loc.status !== 'orphaned') wrap(idx, a.loc.start, a.loc.end, a);
    } finally { applying--; }
    renderAnnotationList();
    notifyBadge();
    if (reports.length) api('/api/annotations/status', { method: 'POST', body: { reports } }).catch(() => {});
    refreshSummaries();
  }

  function notifyBadge() {
    if (!web) chrome.runtime.sendMessage({ type: 'loaded', count: annos.length }).catch(() => {});
  }

  // ---------- 侧栏 ----------
  function sidebarOpen() { return ui && !ui.sidebar.hidden; }
  function detailOpen() { return ui && !ui.detail.hidden; }
  function hideDetail() {
    if (!detailOpen()) return;
    if (discussion) {
      discussion.savedScrollTop = ui.history.scrollTop;
      discussion.followBottom = ui.history.scrollHeight - ui.history.scrollTop - ui.history.clientHeight < 24;
    }
    ui.detail.hidden = true;
    renderAnnotationList();
  }
  function showDetail() {
    if (!ui || !discussion) return;
    const wasOpen = detailOpen();
    ui.detail.hidden = false;
    if (!wasOpen) ui.history.scrollTop = discussion.followBottom ? ui.history.scrollHeight : (discussion.savedScrollTop ?? 0);
    renderAnnotationList();
  }
  function setSidebar(open) {
    if (!ui) return;
    if (!open) {
      selectionRevision++;
      hideDetail();
    }
    ui.sidebar.hidden = !open;
    ui.fab.classList.toggle('active', open);
    if (open) renderAnnotationList();
  }
  function toggleSidebar() { setSidebar(!sidebarOpen()); }

  // 定位与查看详情分开：纯划线不自动弹窗，明确点击「问 AI」才开始讨论。
  function hasDetails(a) {
    return !!(a.note || summaries.has(a.id) || a.discussion_count ||
      (discussion?.annotation?.id === a.id && discussion.turns.length));
  }
  async function activateAnnotation(a, forceDetail = false) {
    if (!ui) return;
    const revision = ++selectionRevision;
    const page = bootToken;
    selectedId = a.id;
    setSidebar(true);
    if (a.loc.status !== 'orphaned') focusAnno(a.id);
    if (forceDetail || hasDetails(a)) {
      openDiscussion(a, null, forceDetail);
      return;
    }
    hideDetail();
    renderAnnotationList();
    // 列表与摘要并行加载，必要时直接检查历史，避免刚打开网页误判为纯划线。
    try {
      const data = await api(`/api/annotations/${a.id}/discussion`);
      if (!ui || page !== bootToken || revision !== selectionRevision || !sidebarOpen()) return;
      if (data.turns?.length) openDiscussion(a, null, false, data);
    } catch { /* 定位成功不依赖讨论接口；用户可手动打开详情重试。 */ }
  }

  const stateLabels = { pending: 'AI 回复中', failed: '回复失败' };
  function renderAnnotationList() {
    if (!ui) return;
    ui.sbCount.textContent = annos.length ? `· ${annos.length}` : '';
    ui.fabBadge.textContent = String(annos.length);
    ui.fabBadge.hidden = !annos.length;
    ui.empty.hidden = annos.length > 0;
    const oldTop = ui.listBody.scrollTop;
    ui.list.replaceChildren();
    const ordered = [...annos].sort((a, b) => (a.loc.start ?? Infinity) - (b.loc.start ?? Infinity));
    for (const annotation of ordered) {
      const li = document.createElement('li');
      li.className = 'nany-item';
      const active = selectedId === annotation.id;
      li.classList.toggle('active', active);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'nany-item-title';
      const text = document.createElement('span');
      text.className = 'nany-item-text';
      const badge = document.createElement('span');
      badge.className = 'nany-item-badge';
      btn.append(text, badge);
      li.append(btn);
      btn.addEventListener('click', () => activateAnnotation(annotation));
      const summary = summaries.get(annotation.id);
      const state = summary?.state || '';
      text.textContent = annotation.exact.replace(/\s+/g, ' ').trim().slice(0, 140);
      const miss = annotation.loc.status === 'orphaned' ? '未定位' : '';
      badge.textContent = [stateLabels[state] || (summary ? '讨论' : annotation.note ? '批注' : '划线'), miss].filter(Boolean).join(' · ');
      badge.dataset.state = state;
      badge.hidden = !badge.textContent;
      btn.title = annotation.exact;
      btn.setAttribute('aria-expanded', String(detailOpen() && discussion?.annotation?.id === annotation.id));
      btn.classList.toggle('active', active);
      const actions = document.createElement('div');
      actions.className = 'nany-item-actions';
      const action = (label, fn, extra = '') => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'nany-item-action' + extra;
        b.textContent = label;
        b.addEventListener('click', fn);
        actions.append(b);
      };
      action(hasDetails(annotation) ? '查看详情' : '问 AI', () => activateAnnotation(annotation, true));
      action(annotation.note ? '编辑批注' : '写批注', () => openNoteDialog(annotation));
      if (!summary && !annotation.note && !(discussion?.annotation?.id === annotation.id && (discussion.busy || discussion.turns.length))) {
        action('删除', () => deleteAnnotation(annotation), ' delete');
      }
      li.append(actions);
      ui.list.append(li);
    }
    ui.listBody.scrollTop = oldTop;
  }

  async function deleteAnnotation(a) {
    if (!confirm('确定删除这条划线及其讨论？')) return;
    const page = bootToken;
    try {
      await api(`/api/annotations/${a.id}`, { method: 'DELETE' });
      if (page !== bootToken || !ui) return;
      unwrap(a.id);
      annos = annos.filter(x => x.id !== a.id);
      summaryRevision++;
      summaries.delete(a.id);
      if (selectedId === a.id) { selectedId = null; selectionRevision++; }
      if (discussion?.annotation?.id === a.id) { hideDetail(); discussion = null; }
      renderAnnotationList();
      notifyBadge();
      toast('已删除');
    } catch (e) { if (page === bootToken) toast('删除失败：' + e.message); }
  }

  // ---------- 批注（本地笔记）对话框 ----------
  let noteTarget = null, noteSelection = null, noteSaving = false;
  function openNoteDialog(annotation = null, selection = null) {
    if (!annotation && !selection) return;
    hideToolbar(true);
    noteTarget = annotation; noteSelection = selection;
    ui.dlgTitle.textContent = annotation ? '编辑批注' : '添加批注';
    ui.dlgQuote.textContent = annotation ? annotation.exact : selection.exact;
    ui.dlgText.value = annotation?.note ?? '';
    ui.dialog.querySelectorAll('input[name=nany-dlg-color]').forEach((r) => { r.checked = r.value === (annotation?.color ?? 'yellow'); });
    ui.dialog.showModal();
    ui.dlgText.focus({ preventScroll: true });
  }
  function installNoteDialog() {
    ui.dlgCancel.addEventListener('click', () => { if (!noteSaving) ui.dialog.close(); });
    ui.dialog.addEventListener('cancel', (e) => { if (noteSaving) e.preventDefault(); });
    ui.dialog.addEventListener('close', () => { noteTarget = null; noteSelection = null; });
    ui.dialog.querySelector('.nany-dlg-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (noteSaving) return;
      const note = ui.dlgText.value.trim();
      const color = ui.dialog.querySelector('input[name=nany-dlg-color]:checked').value;
      noteSaving = true;
      ui.dlgSave.disabled = true;
      ui.dlgSave.textContent = '保存中…';
      try {
        if (noteTarget) {
          const { annotation } = await api(`/api/annotations/${noteTarget.id}`, { method: 'PATCH', body: { note, color } });
          Object.assign(noteTarget, { note: annotation.note, color: annotation.color });
          restyleMarks(noteTarget);
          if (discussion?.annotation?.id === noteTarget.id) {
            discussion.annotation = noteTarget;
            renderDiscussion(discussion);
          }
          renderAnnotationList();
        } else {
          await create(noteSelection, color, undefined, note);
        }
        ui.dialog.close();
        toast(note ? '批注已保存（未发送给 AI）' : '划线已保存（未发送给 AI）');
      } catch (err) {
        toast('保存失败：' + err.message);
      } finally {
        noteSaving = false;
        ui.dlgSave.disabled = false;
        ui.dlgSave.textContent = '保存批注';
      }
    });
  }

  // ---------- 讨论 ----------
  let md = null;
  function markdownRender(text) {
    if (md) return md.render(text);
    // markdown-it 未加载时的保底：纯文本
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }
  function initMarkdown() {
    if (!window.markdownit) return;
    md = window.markdownit({ html: false, linkify: true, breaks: true }).disable(['image']);
    const orig = md.renderer.rules.link_open || ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options));
    md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
      tokens[idx].attrSet('target', '_blank');
      tokens[idx].attrSet('rel', 'noopener noreferrer');
      return orig(tokens, idx, options, env, self);
    };
  }

  function discussionPath(d) { return `/api/annotations/${d.annotation.id}/discussion`; }

  function addMessage(label, text, kind) {
    const message = document.createElement('div');
    message.className = 'nany-msg ' + kind;
    const heading = document.createElement('b');
    heading.textContent = label;
    const content = document.createElement('div');
    if (kind === 'answer' || kind === 'legacy-answer') {
      content.className = 'body nany-md';
      content.innerHTML = markdownRender(text);
    } else {
      content.className = 'body';
      content.textContent = text;
    }
    message.append(heading, content);
    ui.history.append(message);
  }

  function renderDiscussion(d) {
    if (discussion !== d || !ui) return;
    const previousTop = ui.history.scrollTop;
    const atEnd = ui.history.scrollHeight - previousTop - ui.history.clientHeight < 24;
    ui.history.replaceChildren();
    if (d.annotation?.note) addMessage('批注', d.annotation.note, 'legacy');
    const last = d.turns[d.turns.length - 1];
    for (const turn of d.turns) {
      addMessage('我', turn.question, 'question');
      if (turn.answer) addMessage('AI', turn.answer, 'answer');
      else if (turn !== last) addMessage('AI', '这轮没有收到回复', 'legacy');
    }
    // 读旧回复时不强制跳到最新消息；仅在原本位于底部时自动跟随。
    if (detailOpen()) ui.history.scrollTop = atEnd ? ui.history.scrollHeight : previousTop;
    ui.thTitle.textContent = d.annotation?.note && !d.turns.length ? '批注详情' : 'AI 讨论';
    ui.thEdit.hidden = !d.annotation;
    const pendingReply = last?.state === 'pending';
    ui.input.disabled = d.busy || pendingReply || !d.configured;
    ui.send.disabled = ui.input.disabled;
    ui.send.textContent = last?.state === 'failed' && !ui.input.value.trim() ? '重试回复' : '发送给 AI';
    ui.del.hidden = !d.annotation;
    ui.del.disabled = d.busy || pendingReply;
    ui.colors.hidden = !!d.annotation;
    ui.status.textContent = d.message
      || (pendingReply ? 'AI 正在回复… 可以继续阅读，回复后会自动出现。' : '')
      || (last?.state === 'failed' ? (last.error || '这轮没有收到回复，可以重试。') : '')
      || (!d.configured ? '后端未配置 AI 接口，划线已保存，配置后即可讨论。' : '');
    ui.status.classList.toggle('err', !!(d.message || last?.state === 'failed' || !d.configured));
  }

  function openDiscussion(annotation, selection, focusInput = false, preloaded = null) {
    if (!ui) return;
    hideToolbar(true);
    selectionRevision++;
    selectedId = annotation?.id ?? null;
    setSidebar(true);
    if (annotation && discussion?.annotation?.id === annotation.id) {
      discussion.annotation = annotation;
      showDetail();
      if (focusInput && !ui.input.disabled) ui.input.focus({ preventScroll: true });
      return;
    }
    const d = {
      annotation, selection, turns: preloaded?.turns ?? [],
      configured: preloaded?.configured ?? (!annotation && !!settings.discussionReady),
      busy: false, message: annotation && !preloaded ? '正在读取讨论…' : '', request: null,
    };
    discussion = d;
    ui.thTitle.textContent = 'AI 讨论';
    ui.quote.textContent = annotation ? annotation.exact : selection.exact;
    ui.detail.hidden = false;
    ui.history.replaceChildren();
    ui.history.scrollTop = 0;
    ui.input.value = '';
    ui.thread.querySelectorAll('input[name=nany-color]').forEach((r) => { r.checked = r.value === 'yellow'; });
    renderDiscussion(d);
    renderAnnotationList();
    getSelection().removeAllRanges();
    if (annotation && !preloaded) {
      refreshThread(d).then(() => {
        if (focusInput && discussion === d && ui && !ui.input.disabled) ui.input.focus({ preventScroll: true });
      });
    } else {
      if (preloaded) updateThreadSummary(d);
      if (focusInput && d.configured) ui.input.focus({ preventScroll: true });
    }
  }

  function closeDiscussion() {
    selectionRevision++;
    hideDetail();
  }

  function updateThreadSummary(d) {
    const last = d.turns[d.turns.length - 1];
    if (!last || !d.annotation) return;
    summaryRevision++;
    const prev = summaries.get(d.annotation.id);
    summaries.set(d.annotation.id, {
      id: d.annotation.id, turn_id: last.id, state: last.state,
      title: prev?.title || d.turns[0].question.slice(0, 120),
    });
    renderAnnotationList();
  }

  async function refreshThread(d, preserveMessage = false) {
    try {
      const { turns, configured } = await api(discussionPath(d));
      if (discussion !== d || (d.busy && !preserveMessage)) return;
      d.turns = turns;
      d.configured = configured;
      if (!preserveMessage) d.message = '';
      if (d.request && turns.some((t) => t.id === d.request.id)) {
        ui.input.value = '';
        d.request = null;
        d.message = '';
      }
      updateThreadSummary(d);
    } catch (e) {
      if (!preserveMessage) d.message = e.message;
    }
    renderDiscussion(d);
    if (!polling) schedulePoll();
  }

  function schedulePoll(force = false) {
    clearTimeout(pollTimer);
    const hasPending = [...summaries.values()].some((s) => s.state === 'pending')
      || discussion?.turns[discussion.turns.length - 1]?.state === 'pending';
    if (force || hasPending) pollTimer = setTimeout(refreshSummaries, 1500);
  }

  async function refreshSummaries() {
    if (!engineOn || polling) return;
    polling = true;
    const key = urlKey;
    const revision = summaryRevision;
    let stale = false;
    try {
      const { discussions } = await api(`/api/discussions?url=${encodeURIComponent(key)}`);
      if (key !== urlKey || !engineOn) return;
      stale = revision !== summaryRevision;
      if (stale) return;
      summaries.clear();
      for (const summary of discussions) summaries.set(summary.id, summary);
      renderAnnotationList();
      const d = discussion;
      if (d?.annotation && !d.busy) {
        const last = d.turns[d.turns.length - 1];
        const latest = summaries.get(d.annotation.id);
        if (latest && (latest.turn_id !== last?.id || latest.state !== last.state)) await refreshThread(d);
      }
    } catch { /* 轮询失败静默 */ }
    finally {
      polling = false;
      schedulePoll(stale);
    }
  }

  function installDiscussion() {
    initMarkdown();
    ui.thClose.addEventListener('click', closeDiscussion);
    ui.thEdit.addEventListener('click', () => { if (discussion?.annotation) openNoteDialog(discussion.annotation); });
    ui.sbClose.addEventListener('click', () => setSidebar(false));
    ui.fab.addEventListener('click', () => {
      if (web && !window.NotesAnywhere.web.connection()) window.NotesAnywhere.web.openSettings();
      else toggleSidebar();
    });
    ui.input.addEventListener('input', () => {
      const failed = discussion?.turns[discussion.turns.length - 1]?.state === 'failed';
      ui.send.textContent = failed && !ui.input.value.trim() ? '重试回复' : '发送给 AI';
    });
    ui.thread.querySelector('.nany-composer').addEventListener('submit', async (e) => {
      e.preventDefault();
      const d = discussion;
      if (!d || ui.send.disabled) return;
      const last = d.turns[d.turns.length - 1];
      const question = ui.input.value.trim();
      if (!question && last?.state !== 'failed') { ui.input.focus(); return; }
      if (!question) d.request = { id: last.id, question: last.question };
      else if (d.request?.question !== question) d.request = { id: uuid(), question };
      const request = d.request;
      const color = ui.thread.querySelector('input[name=nany-color]:checked').value;
      d.busy = true;
      d.message = '正在保存问题…';
      renderDiscussion(d);
      try {
        if (!d.annotation) {
          d.annotationId ??= uuid();
          d.annotation = await create(d.selection, color, d.annotationId);
          renderAnnotationList();
        }
        const { turn } = await api(discussionPath(d), { method: 'POST', body: request });
        d.turns = d.turns.filter((t) => t.id !== turn.id).concat(turn);
        d.request = null;
        if (discussion === d && ui) ui.input.value = '';
        d.message = '';
        updateThreadSummary(d);
      } catch (err) {
        d.message = err.message;
        if (d.annotation) await refreshThread(d, true);
      } finally {
        d.busy = false;
        renderDiscussion(d);
        schedulePoll();
      }
    });
    ui.del.addEventListener('click', () => {
      if (discussion?.annotation && !ui.del.disabled) deleteAnnotation(discussion.annotation);
    });
  }

  // ---------- 页面正文点击高亮 ----------
  function installMarkClick() {
    if (installMarkClick.done) return;
    installMarkClick.done = true;
    document.addEventListener('click', (e) => {
      if (!ui || !engineOn) return;
      // 插件内部交互不属于页面外部点击；拖选文字也不应触发关闭。
      if (e.composedPath().includes(ui.host) || ui.dialog.open) return;
      const sel = getSelection();
      if (sel && !sel.isCollapsed) return;
      const m = e.target instanceof Element ? e.target.closest('mark.notes-anywhere') : null;
      const a = m && annos.find((x) => x.id === m.dataset.naId);
      if (!a) {
        if (sidebarOpen()) setSidebar(false);
        return;
      }
      // 再点当前划线收起列表与详情，点击不同划线则定位并按需展开详情。
      if (selectedId === a.id && sidebarOpen()) {
        setSidebar(false);
        return;
      }
      activateAnnotation(a);
    }, true);
  }

  // ---------- SPA / 动态内容 ----------
  function installNavWatch() {
    const scheduleUrlCheck = debounce(urlCheck, 250);
    for (const method of ['pushState', 'replaceState']) {
      const orig = history[method];
      if (orig.__nany) continue;
      const wrapped = function (...args) { const r = orig.apply(this, args); scheduleUrlCheck(); return r; };
      wrapped.__nany = true;
      history[method] = wrapped;
    }
    addEventListener('popstate', scheduleUrlCheck);
    setInterval(urlCheck, 1200);
  }
  function urlCheck() {
    const now = anchor.normalizeUrl(location.href);
    if (now === urlKey) return;
    urlKey = now;
    const token = ++bootToken;
    clearTimeout(pollTimer);
    setSidebar(false);
    discussion = null;
    selectedId = null;
    setTimeout(async () => {
      if (token !== bootToken || !engineOn) return;
      applying++;
      try { unwrapAll(); } finally { applying--; }
      annos = []; summaries.clear(); summaryRevision++;
      if (ui) { ui.detail.hidden = true; renderAnnotationList(); }
      await loadAnnotations();
    }, 500);
  }

  function installReanchor() {
    const schedule = debounce(() => {
      if (applying || !engineOn || !annos.length) return;
      const sel = getSelection();
      if (sel.rangeCount && !sel.isCollapsed) return; // 选区中不重排，避免打断
      if (!annos.some((a) => a.loc.status !== 'anchored')) return;
      applying++;
      try {
        unwrapAll();
        const idx = buildIndex();
        for (const a of annos) {
          a.loc = anchor.locate(idx.text, { exact: a.exact, prefix: a.prefix, suffix: a.suffix, start: a.pos_start, end: a.pos_end });
          if (a.loc.status !== 'orphaned') wrap(idx, a.loc.start, a.loc.end, a);
        }
      } finally { applying--; }
      renderAnnotationList();
    }, 900);
    new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    addEventListener('pageshow', (e) => { if (e.persisted) urlCheck(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshSummaries(); });
  }

  // ---------- 引擎开关 ----------
  /** 宿主元素被站点清掉时重建/重新挂载 UI */
  function ensureUI() {
    if (!ui) {
      buildUI();
      installSelectionWatch();
      installNoteDialog();
      installDiscussion();
      return;
    }
    if (!ui.host.isConnected) document.documentElement.appendChild(ui.host);
  }
  function startEngine() {
    if (booted) return;
    booted = true;
    engineOn = true;
    urlKey = anchor.normalizeUrl(location.href);
    buildUI();
    installSelectionWatch();
    installNoteDialog();
    installDiscussion();
    installMarkClick();
    if (!globalInstalled) {
      globalInstalled = true;
      installNavWatch();
      installReanchor();
    }
    loadAnnotations();
  }
  function stopEngine() {
    if (!booted) return;
    engineOn = false;
    booted = false;
    bootToken++;
    clearTimeout(pollTimer);
    applying++;
    try { unwrapAll(); } finally { applying--; }
    annos = []; summaries.clear(); summaryRevision++;
    discussion = null; pending = null; selectedId = null; selectionRevision++;
    dismissedSelection = '';
    if (ui) { ui.host.remove(); ui = null; }
    chrome.runtime.sendMessage({ type: 'loaded', count: 0 }).catch(() => {});
  }

  let applyInFlight = false;
  async function applySettings() {
    if (applyInFlight) return; // storage 事件与消息可能同时触发，合并为一次
    applyInFlight = true;
    try {
      await readSettings();
      // 启动时问一次 /api/me，确认 Token 有效且 AI 是否已配置（失败按未配置处理，不影响划线）
      if (configured() && !siteDisabled()) {
        try {
          const me = await api('/api/me');
          settings.discussionReady = !!me.ai_configured;
        } catch {
          settings.discussionReady = false;
        }
      }
      if (configured() && !siteDisabled()) startEngine();
      else stopEngine();
    } finally {
      applyInFlight = false;
    }
  }

  if (web) {
    void (async () => {
      if (!contentRoot()) return;
      try {
        if (window.NotesAnywhere.web.connection()) settings.discussionReady = !!(await api('/api/me')).ai_configured;
      } catch { /* The panel reports connectivity errors when it loads annotations. */ }
      startEngine();
    })();
    return;
  }

  // The extension uses the same generic guide API as embedded websites.
  async function openPageGuide() {
    const root = document.querySelector('main article, article, main, [role="main"]') || document.body;
    const text = root.innerText.trim();
    const current = location.href;
    const existing = ui.shadow.querySelector('.nany-guide-dialog');
    if (existing) { existing.focus(); return; }
    const dialog = document.createElement('dialog');
    dialog.className = 'nany-guide-dialog';
    dialog.style.cssText = 'pointer-events:auto;box-sizing:border-box;width:min(680px,92vw);max-height:85vh;overflow:auto;padding:20px;border:1px solid #888;border-radius:12px;background:Canvas;color:CanvasText;color-scheme:light dark;font:15px/1.7 system-ui';
    dialog.innerHTML = '<h2>AI 导读</h2><p>仅在点击生成时将页面正文与提示词发送给配置的模型。</p><p role="status"></p><div class="nany-guide-result"></div><button type="button" data-generate hidden>生成导读</button> <button type="button" data-close>关闭</button>';
    const status = dialog.querySelector('[role="status"]');
    const result = dialog.querySelector('.nany-guide-result');
    const generate = dialog.querySelector('[data-generate]');
    dialog.querySelector('[data-close]').onclick = () => dialog.close();
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    ui.shadow.append(dialog);
    dialog.showModal();
    let key;
    let nextMethod = 'POST';
    async function load(method) {
      generate.hidden = true;
      status.textContent = method === 'POST' ? '正在生成导读…' : '正在读取导读…';
      try {
        if (!key) {
          key = await chrome.runtime.sendMessage({ type: 'guide-key', text });
          if (!key?.hash) { const error = key?.error || '无法计算正文版本'; key = null; throw new Error(error); }
        }
        const path = '/api/page-guide?hash=' + key.hash;
        for (let attempt = 0; attempt < 48; attempt++) {
          if (!dialog.isConnected || !dialog.open) return;
          if (location.href !== current) { dialog.close(); return; }
          const data = await api(path, { method, body: method === 'POST' ? { text, prompt: key.prompt } : undefined });
          method = 'GET';
          if (data.state === 'pending') {
            status.textContent = '正在生成导读…';
            await new Promise(resolve => setTimeout(resolve, 1500));
            continue;
          }
          if (data.state === 'complete') {
            if (window.markdownit) result.innerHTML = window.markdownit({ html: false }).disable(['image', 'link']).render(data.content);
            else result.textContent = data.content;
            status.textContent = '';
            return;
          }
          status.textContent = data.error || (data.configured ? '' : '请先配置 AI 模型');
          nextMethod = 'POST';
          generate.textContent = data.state === 'failed' ? '重试生成' : '生成导读';
          generate.hidden = !data.configured;
          return;
        }
        throw new Error('导读仍在生成，请刷新状态');
      } catch (error) {
        status.textContent = error.message;
        nextMethod = 'GET';
        generate.textContent = '刷新状态';
        generate.hidden = false;
      }
    }
    generate.onclick = () => void load(nextMethod);
    void load('GET');
  }

  // ---------- 消息 ----------
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'toggle-sidebar') {
      if (!engineOn) { sendResponse({ ok: false }); return; }
      toggleSidebar();
      sendResponse({ ok: true });
    } else if (msg?.type === 'open-guide') {
      if (!engineOn || !ui) { sendResponse({ ok: false }); return; }
      void openPageGuide();
      sendResponse({ ok: true });
    } else if (msg?.type === 'get-status') {
      sendResponse({
        enabled: engineOn,
        configured: configured(),
        disabled: siteDisabled(),
        count: annos.length,
        url: location.href,
      });
    } else if (msg?.type === 'settings-updated') {
      applySettings();
    }
    return false; // 均同步应答
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && (changes.serverUrl || changes.token || changes.disabledSites)) applySettings();
  });

  applySettings();
})();
