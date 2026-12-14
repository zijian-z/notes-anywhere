import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseRules,groupPages,pagesFromExport} from '../extension/dashboard/model.mjs';

const rows = [
  {id:'1',url:'https://example.org/java',origin:'https://example.org',title:'Java',note:'note',discussion:[{},{}],created_at:'2026-01-01',updated_at:'2026-02-01'},
  {id:'2',url:'https://example.org/java',origin:'https://example.org',title:'JVM',note:'  ',created_at:'2026-03-01',updated_at:'2026-03-01'},
  {url:'https://example.org/%E5%A4%A7%E6%95%B0%E6%8D%AE',origin:'https://example.org',title:'Spark'},
  {url:'https://other.org/other',origin:'https://other.org'},
  {url:'https://example.org/java',deleted_at:'2026-04-01',note:'deleted'},
];
test('export aggregates live URLs, latest title and discussions per annotation',()=>{
  const pages=pagesFromExport(rows);
  assert.equal(pages.length,3);
  assert.deepEqual(pages[0],{url:rows[0].url,origin:rows[0].origin,title:'JVM',count:2,notes:1,discussions:1,last_active:'2026-03-01'});
});
test('keyword rules support case, decoded URLs, precedence and uncategorized',()=>{
  const rules=parseRules('Java：JAVA，jvm\nData: 大数据, spark, java');
  const groups=groupPages(pagesFromExport(rows),rules,'keyword');
  assert.equal(groups.find(g=>g.name==='Java').count,2);
  assert.equal(groups.find(g=>g.name==='Data').count,1);
  assert.equal(groups.find(g=>g.name==='未分类').count,1);
  assert.equal(groups.reduce((sum,g)=>sum+g.count,0),4);
});
test('search and sorting compose with site aggregation',()=>{
  const pages=pagesFromExport(rows);
  assert.equal(groupPages(pages,[],'origin','spark')[0].count,1);
  assert.equal(groupPages(pages,[],'all','','recent')[0].pages[0].title,'JVM');
  assert.equal(groupPages(pages,[],'all','jvm example')[0].count,2);
  assert.deepEqual(groupPages([],[],'all'),[]);
});
test('invalid rules fail rather than silently discarding categories',()=>{
  for(const raw of ['Java','Java:','Java: x\nJava: y','未分类: x']) assert.throws(()=>parseRules(raw));
});

test('dashboard defaults to newest activity first, with count sorting still available',()=>{
  const pages=[
    {url:'https://example.org/older',origin:'https://example.org',count:5,notes:0,discussions:0,last_active:'2026-01-01T12:00:00Z'},
    {url:'https://example.org/newer',origin:'https://example.org',count:1,notes:0,discussions:0,last_active:'2026-01-01T13:00:00Z'},
    {url:'https://example.org/unknown',origin:'https://example.org',count:9,notes:0,discussions:0,last_active:''},
  ];
  for(const mode of ['all','origin','keyword']) {
    assert.deepEqual(groupPages(pages,[],mode)[0].pages.map(p=>p.url),[pages[1].url,pages[0].url,pages[2].url]);
    assert.equal(groupPages(pages,[],mode,'','count')[0].pages[0].url,pages[2].url);
  }
});
