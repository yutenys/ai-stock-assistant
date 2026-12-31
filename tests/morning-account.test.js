const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Book}=require('../scripts/morning-account.cjs');
const picks=[{code:'600001',unified:{executionPlan:{limitBid:10,riskSizing:{qty:100},
  targetPrice:10.5,invalidationPrice:9.5,holdDays:5}}}];
const bar=fields=>new Map([['600001',{o:10,h:10.8,l:9.8,c:10,prev:10,st:'0',factor:1,...fields}]]);

test('entry-day high cannot exit; one-price limit down defers exit',()=>{
  const b=new Book('next',.001);
  b.step('2026-12-23',bar({}),picks);
  assert.equal(b.cash,98994.99);
  assert.equal(b.closed.length,0);
  b.step('2026-12-24',bar({o:9,h:9,l:9,c:9}),[]);
  assert.equal(b.closed.length,0);
  b.step('2026-12-25',bar({o:9.1,prev:9,l:9,h:9.5,c:9.3}),[]);
  assert.equal(b.closed[0].age,2);
  assert.equal(b.closed[0].reason,'stop');
  assert.ok(Math.abs(b.nav-100000-b.closed[0].pnl)<1e-8);
});

test('untouched limit not filled, ambiguous exit uses stop first',()=>{
  const b=new Book('short',.002);
  b.step('2026-12-22',bar({l:10}),picks);
  assert.equal(b.nav,100000);
  b.step('2026-12-23',bar({}),picks);
  b.step('2026-12-24',bar({l:9.4}),[]);
  assert.equal(b.closed[0].reason,'stop');
  assert.ok(b.closed[0].pnl<0);
});

test('failure is executable only after the trigger close',()=>{
  const b=new Book('mid',.001,'failure');
  b.step('2026-12-23',bar({}),picks);
  b.step('2026-12-24',bar({h:10,l:9.6,c:9.7}),[]);
  assert.equal(b.closed.length,0);
  b.step('2026-12-25',bar({o:9.8,prev:9.7}),[]);
  assert.equal(b.closed[0].reason,'failed');
  assert.equal(b.closed[0].age,2);
});

test('profit protection cannot trigger on the same bar that raised the stop',()=>{
  const b=new Book('long',.001,'protect');
  const plan={...picks[0].unified.executionPlan,targetPrice:12};
  b.step('2026-12-23',bar({}),[{code:'600001',unified:{executionPlan:plan}}]);
  b.step('2026-12-24',bar({l:9.7,c:10.6}),[]);
  assert.equal(b.closed.length,0);
  b.step('2026-12-25',bar({prev:10.6}),[]);
  assert.equal(b.closed[0].reason,'stop');
});

test('exclude matched fills, then remove best added profit',()=>{
  const b=new Book('next',.001), base=new Book('next',.001);
  b.closed=[1000,100,-10,20].map((pnl,i)=>({pnl,code:String(i),entry:'2026-12-22'}));
  base.closed=b.closed.slice(0,1);
  assert.equal(b.stats(base).exBest,10);
});
