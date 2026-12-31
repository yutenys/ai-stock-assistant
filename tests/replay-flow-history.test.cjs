const test=require('node:test');
const assert=require('node:assert/strict');
const {classify,compare}=require('../scripts/replay-flow-history.cjs');

test('historical R2 only uses contemporaneous sector evidence',()=>{
  const tradeDate='2026-12-01',publishedAt=tradeDate+'T03:00:00Z';
  const episode={tradeDate,publishedAt};
  const sector={tradeDate,observedAt:publishedAt,estimated:false,stale:false,
    participation:{capitalConcentration:{available:true,tradeDate,coverage:.8,topPositiveInflow:90}},
    rotationIntraday:{available:true,retreating:false,currentMainNetInflow:100,flowDelta:null}};
  const assess=extra=>classify({tradeDate,cutoffAt:publishedAt,sector:{...sector,...extra}},episode);
  assert.equal(assess({}).pass,true);
  assert.equal(assess({}).comparable,false);
  assert.equal(assess({observedAt:tradeDate+'T03:01:00Z'}),null);
  assert.equal(assess({participation:null}),null);
  assert.equal(assess({rotationIntraday:{...sector.rotationIntraday,retreating:true}}).pass,false);
});
test('empty days hold cash, unavailable observations excluded, same-day signals equal weighted',()=>{
  const rows=[[1,true,2],[1,false,-4],[2,false,-1],[3,true,null]].map(([date,pass,value])=>({date,pass,returns:{1:value}}));
  const r=compare(rows,1);
  assert.equal(r.days,2);
  assert.equal(r.dailyBase,-1);
  assert.equal(r.dailyFiltered,1);
  assert.equal(r.dailyFixedSlots,.5);
  assert.equal(r.mixedDayDelta.meanPct,3);
  assert.equal(compare([],1).kept.meanPct,null);
});
