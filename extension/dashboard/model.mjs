export function parseRules(text) {
  const rules = [], names = new Set();
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    const colon = line.search(/[:：]/);
    if (colon < 1) throw new Error(`第 ${index + 1} 行：请使用「分类名: 关键词, 关键词」`);
    const name = line.slice(0, colon).trim();
    const keywords = [...new Set(line.slice(colon + 1).split(/[,，]/).map(k => k.trim().toLowerCase()).filter(Boolean))];
    if (!name || !keywords.length || names.has(name) || name === '未分类') throw new Error(`第 ${index + 1} 行：分类名或关键词无效、重复或为保留名称「未分类」`);
    names.add(name);
    rules.push({ name, keywords });
  }
  return rules;
}

export function searchable(page) {
  let url = page.url || '';
  try { url += ' ' + decodeURIComponent(url); } catch { /* malformed percent encoding */ }
  return `${url} ${page.title || ''}`.toLowerCase();
}

export function groupPages(pages, rules, mode, query = '', sort = 'recent') {
  const groups = new Map(), terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  for (const page of pages) {
    const haystack = searchable(page);
    if (!terms.every(term => haystack.includes(term))) continue;
    const name = mode === 'keyword' ? (rules.find(rule => rule.keywords.some(k => haystack.includes(k)))?.name || '未分类')
      : mode === 'origin' ? (page.origin || '未知站点') : '全部页面';
    if (!groups.has(name)) groups.set(name, { name, pages: [], count: 0, notes: 0, discussions: 0 });
    const group = groups.get(name);
    group.pages.push(page);
    group.count += page.count;
    group.notes += page.notes;
    group.discussions += page.discussions;
  }
  const compare = (a, b) => sort === 'recent' ? (b.last_active || '').localeCompare(a.last_active || '') || b.count - a.count : b.count - a.count || (b.last_active || '').localeCompare(a.last_active || '');
  for (const group of groups.values()) group.pages.sort((a,b) => compare(a,b) || a.url.localeCompare(b.url));
  return [...groups.values()].sort((a,b) => b.count - a.count || a.name.localeCompare(b.name));
}

export function pagesFromExport(annotations) {
  const pages = new Map();
  for (const a of annotations) {
    if (a.deleted_at || !a.url) continue;
    if (!pages.has(a.url)) pages.set(a.url, { url: a.url, origin: a.origin, title: '', count: 0, notes: 0, discussions: 0, last_active: '', title_at: '', title_id: '' });
    const p = pages.get(a.url);
    p.count++;
    if (String(a.note || '').trim()) p.notes++;
    if (a.discussion?.length) p.discussions++;
    if ((a.updated_at || '') > p.last_active) p.last_active = a.updated_at;
    const created = a.created_at || '', id = a.id || '';
    if (a.title && (!p.title || created > p.title_at || (created === p.title_at && id > p.title_id))) {
      p.title = a.title; p.title_at = created; p.title_id = id;
    }
  }
  return [...pages.values()].map(({title_at, title_id, ...page}) => page);
}
