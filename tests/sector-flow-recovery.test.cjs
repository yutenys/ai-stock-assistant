const test=require('node:test');
const assert=require('node:assert/strict');
const {verifiedSeries,closeSnapshot}=require('../scripts/recover-sector-flows.cjs');

test('sector recovery rejects duplicate dates, blanks, mismatched sectors and intraday snapshots',()=>{
  const date='2026-12-10',code='BK1318',dates=new Set([date]);
  const parse=klines=>verifiedSeries({code,klines},code,dates);
  assert.equal(parse([date+',0']).get(date),0);
  assert.throws(()=>parse([date+',1',date+',1']));
  assert.throws(()=>parse([date+',']));
  assert.throws(()=>verifiedSeries({code:'BK1342',klines:[]},code,dates));
  const row={code,boardType:'industry',capitalTradeDate:date,capitalEstimated:false,capitalStale:false,
    capitalSource:'东方财富行业资金',capitalObservedAt:date+'T07:01Z',mainNetInflow:-1};
  assert.equal(closeSnapshot(row,code,date),true);
  assert.equal(closeSnapshot({...row,capitalObservedAt:date+'T06:59Z'},code,date),false);
  assert.equal(closeSnapshot({...row,capitalEstimated:true},code,date),false);
});
