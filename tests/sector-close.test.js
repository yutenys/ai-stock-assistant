const test=require('node:test');
const assert=require('node:assert/strict');
const {collectSectorClose}=require('../lib/sector-close');

test('keep separate original board IDs and never downgrade a confirmed close',()=>{
  const day='2026-12-24';
  const item={code:'BK0475',name:'银行',originalName:'银行Ⅱ',boardType:'industry',
    capitalTradeDate:day,capitalObservedAt:day+'T07:30:00Z',mainNetInflow:-123,
    windowContract:{provider:'eastmoney'}};
  const first=collectSectorClose([item,{...item,code:'BK1283',originalName:'银行',mainNetInflow:0}],day);
  assert.equal(first.BK0475.f14,'银行Ⅱ');
  assert.equal(first.BK1283.f62,0);
  assert.equal(collectSectorClose([{...item,capitalObservedAt:day+'T07:05:00Z'}],day,first),null);
  for(const bad of [{capitalStale:true},{capitalEstimated:true},{mainNetInflow:null},
      {capitalObservedAt:day+'T06:59:59Z'},{capitalTradeDate:'2026-12-23'},
      {capitalObservedAt:'2026-12-23T08:00:00Z'}]){
    assert.equal(collectSectorClose([{...item,...bad}],day),null);
  }
});
