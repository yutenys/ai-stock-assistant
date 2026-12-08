const test=require('node:test'),assert=require('node:assert/strict');
const {retest}=require('../scripts/replay-dragon-retest.cjs');
const {nextTradingDay}=require('../lib/trade-time');
const {simulate}=require('../scripts/replay-dragon-pullback.cjs');
test('delayed exit stays in T+1 denominator even when eventually profitable',()=>{
  const bars=[
    {date:'2026-12-02',close:10},
    {date:'2026-12-03',open:10,low:9.9,close:10,volume:100},
    {date:'2026-12-04',open:9,close:9,lowerLimit:9,volume:100},
    {date:'2026-12-07',open:11,close:11,lowerLimit:8.1,volume:100}
  ].map(r=>({...r,isFinal:true}));
  const result=simulate([{date:'2026-12-02',code:'600001'}],()=>bars,'2026-12-02','2026-12-07',false);
  assert.equal(result.entered,1);
  assert.equal(result.t1WinPct,0);
  assert.equal(result.conditionalTimelyWinPct,null);
  assert.ok(result.returnPct>0);
});
test('retest uses first confirmation only; later candles cannot alter that signal',()=>{
  let d='2026-10-12';
  const bars=Array.from({length:22},()=>{const b={date:d,close:10,high:10.1,low:9.9,volume:100,isFinal:true};d=nextTradingDay(d);return b;});
  bars[20].volume=200;
  bars[21].close=10.2;
  const event={code:'600001',date:bars[20].date};
  const first=retest(event,bars);
  assert.equal(first.date,bars[21].date);
  assert.deepEqual(retest(event,[...bars,{date:d,close:1,volume:100,isFinal:true}]),first);
  bars[21].isFinal=false;assert.equal(retest(event,bars),null);
  bars[21].isFinal=true;bars[21].volume=300;assert.equal(retest(event,bars),null);
});
