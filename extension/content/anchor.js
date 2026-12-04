// 纯文本锚定算法：W3C TextQuoteSelector + TextPositionSelector，含模糊重定位。
// 本文件不依赖浏览器 DOM，浏览器（内容脚本全局 NotesAnywhere.anchor）与
// Node 单测（CommonJS require）两种环境共用。
(function (root) {
  'use strict';

  const CTX = 32; // 记录选中文字前后各多少字作为上下文

  function getDMP() {
    if (typeof root !== 'undefined' && root.diff_match_patch) return root.diff_match_patch;
    // Node 环境（单元测试）
    if (typeof require === 'function' && typeof module !== 'undefined') {
      return require('../vendor/diff-match-patch.js');
    }
    throw new Error('diff_match_patch 未加载');
  }

  /** 把 text[start,end] 描述为可持久化的选择器 */
  function describe(text, start, end) {
    return {
      exact: text.slice(start, end),
      prefix: text.slice(Math.max(0, start - CTX), start),
      suffix: text.slice(end, end + CTX),
      start,
      end,
    };
  }

  // 前后上下文的相似度（0..1）
  function ctxScore(text, s, e, a, dmp) {
    const sim = (x, y) => {
      if (!x && !y) return 1;
      const d = dmp.diff_main(x, y);
      return 1 - dmp.diff_levenshtein(d) / Math.max(x.length, y.length, 1);
    };
    const p = text.slice(Math.max(0, s - a.prefix.length), s);
    const q = text.slice(e, e + a.suffix.length);
    return (sim(p, a.prefix) + sim(q, a.suffix)) / 2;
  }

  /**
   * 在 text 中重新定位批注 a（{exact,prefix,suffix,start,end}）。
   * 返回 {status:'anchored'|'fuzzy'|'orphaned', start, end, score}
   * 三级策略：原位置精确命中 → 全文找 exact 按上下文择优 → diff-match-patch 模糊匹配首尾。
   */
  function locate(text, a) {
    const len = a.exact.length;
    if (!len) return { status: 'orphaned' };
    const dmp = new (getDMP())();
    const hint = Number.isFinite(a.start) ? a.start : 0;
    // 1. 原位置仍然精确命中
    if (text.slice(hint, hint + len) === a.exact && ctxScore(text, hint, hint + len, a, dmp) > 0.8)
      return { status: 'anchored', start: hint, end: hint + len, score: 1 };
    // 2. exact 在别处出现：上下文相似度择优，离原位置近的加微弱加权
    let best = null;
    for (let i = text.indexOf(a.exact); i !== -1; i = text.indexOf(a.exact, i + 1)) {
      const sc = ctxScore(text, i, i + len, a, dmp) - Math.abs(i - hint) / (text.length * 10 + 1);
      if (!best || sc > best.score) best = { start: i, end: i + len, score: sc };
    }
    if (best) {
      const c = ctxScore(text, best.start, best.end, a, dmp);
      return { status: c >= 0.5 ? 'anchored' : 'fuzzy', ...best, score: c };
    }
    // 3. 模糊：匹配首尾片段（bitap 上限 32 字符），再校验整体相似度与上下文
    dmp.Match_Threshold = 0.35;
    dmp.Match_Distance = Math.max(1000, text.length);
    const head = a.exact.slice(0, 32);
    let s = -1;
    try { s = dmp.match_main(text, head, Math.min(hint, text.length)); } catch { /* 保持 -1 */ }
    if (s < 0 && a.prefix) {
      const pre = a.prefix.slice(-32);
      try {
        const p = dmp.match_main(text, pre, Math.max(0, hint - pre.length));
        if (p >= 0) s = p + pre.length;
      } catch { /* 保持 -1 */ }
    }
    if (s < 0) return { status: 'orphaned' };
    let e = s + len;
    if (len > 32) {
      const tail = a.exact.slice(-32);
      try {
        const t = dmp.match_main(text, tail, Math.min(s + len - 32, text.length));
        if (t >= s) e = t + tail.length;
      } catch { /* 忽略 */ }
    }
    e = Math.min(e, text.length);
    const cand = text.slice(s, e);
    const d = dmp.diff_main(cand, a.exact);
    const sim = 1 - dmp.diff_levenshtein(d) / Math.max(cand.length, len);
    if (sim < 0.6 || cand.length > len * 1.6 || cand.length < len * 0.5) return { status: 'orphaned', score: sim };
    // 上下文也要大致吻合，否则只是别处的相似句子
    const c = ctxScore(text, s, e, a, dmp);
    if (c < 0.4 && !(sim > 0.9 && len >= 20)) return { status: 'orphaned', score: sim, context: c };
    return { status: 'fuzzy', start: s, end: e, score: sim, context: c };
  }

  // ---- URL 归一化：去 hash 与常见跟踪参数（后端使用同样的规则） ----
  const TRACKING = new Set(['fbclid', 'gclid', 'msclkid', 'igshid', 'mc_cid', 'mc_eid', 'yclid', '_gl', 'spm']);
  function normalizeUrl(raw) {
    try {
      const u = new URL(raw, typeof location !== 'undefined' ? location.href : undefined);
      u.hash = '';
      if (u.search) {
        const keep = [];
        for (const [k, v] of u.searchParams) if (!TRACKING.has(k) && !k.startsWith('utm_')) keep.push([k, v]);
        u.search = '';
        for (const [k, v] of keep) u.searchParams.append(k, v);
      }
      return u.toString();
    } catch {
      return null;
    }
  }

  const api = { CTX, describe, locate, normalizeUrl };
  root.NotesAnywhere = root.NotesAnywhere || {};
  root.NotesAnywhere.anchor = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
