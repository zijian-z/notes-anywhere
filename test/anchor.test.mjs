// 锚定算法与 URL 归一化单元测试：node --test test/anchor.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import anchor from '../extension/content/anchor.js';

const { describe, locate, normalizeUrl } = anchor;

const base =
  '前言。HashMap 在 JDK 8 中使用数组加链表加红黑树。当链表长度超过 8 且容量大于等于 64 时树化。' +
  '后文还有很多内容，比如 ConcurrentHashMap 的分段与 CAS。';

test('原位与偏移后仍精确锚定', () => {
  const s = base.indexOf('当链表长度'), e = base.indexOf('树化。') + 3;
  const a = describe(base, s, e);

  let r = locate(base, a);
  assert.equal(r.status, 'anchored');
  assert.equal(base.slice(r.start, r.end), a.exact);

  const t2 = '新增一段导读文字，用于测试偏移。' + base;
  r = locate(t2, a);
  assert.equal(r.status, 'anchored');
  assert.equal(t2.slice(r.start, r.end), a.exact);
});

test('原文被轻度改写时模糊锚定（fuzzy）', () => {
  const s = base.indexOf('当链表长度'), e = base.indexOf('树化。') + 3;
  const a = describe(base, s, e);
  const t3 = ('新增一段导读文字。' + base).replace('超过 8 且容量大于等于 64', '超过 8 并且数组容量 ≥ 64');
  const r = locate(t3, a);
  assert.equal(r.status, 'fuzzy', JSON.stringify(r));
});

test('原文被删除后判定 orphaned', () => {
  const s = base.indexOf('当链表长度'), e = base.indexOf('树化。') + 3;
  const a = describe(base, s, e);
  const t4 = base.replace(a.exact, '（本段已删除，改写为完全不同的叙述内容。）');
  const r = locate(t4, a);
  assert.equal(r.status, 'orphaned', JSON.stringify(r));
});

test('重复出现的句子靠上下文消歧', () => {
  const dup = 'A段：注意线程安全。xxxxxxxxxxxxxxxx B段：注意线程安全。yyyy';
  const i = dup.lastIndexOf('注意线程安全');
  const a = describe(dup, i, i + 6);
  // 在前面插入文字使原位置失效，应仍定位到 B 段
  const r = locate('插入' + dup, { ...a, start: 0 });
  assert.equal(r.start, i + 2);
});

test('别处的相似短语（上下文不符）判 orphaned', () => {
  const far = '甲说：变量保存的是值。' + 'x'.repeat(400) + '乙说：要区分改引用变量保存的值和改对象。';
  const a = describe(far, 3, 10);
  const r = locate(far.replace('变量保存的是值。', ''), a);
  assert.equal(r.status, 'orphaned', JSON.stringify(r));
});

test('中英混排与空白字符', () => {
  const text = 'The HashMap 底层是 array + linked list，链表过长时 treeify。尾部句子。';
  const a = describe(text, text.indexOf('The HashMap'), text.indexOf('尾部'));
  const r = locate('  \n' + text + '\n', { ...a, start: 2, end: a.end + 2 });
  assert.equal(r.status, 'anchored');
  assert.ok(r.end > r.start);
});

test('URL 归一化：去 hash 与跟踪参数，保留有效参数', () => {
  assert.equal(
    normalizeUrl('https://example.com/a?utm_source=x&id=42#sec'),
    'https://example.com/a?id=42'
  );
  assert.equal(
    normalizeUrl('https://example.com/p?fbclid=abc&q=1'),
    'https://example.com/p?q=1'
  );
  assert.equal(normalizeUrl('https://example.com/plain'), 'https://example.com/plain');
  assert.equal(normalizeUrl('not a url ::'), null);
});
