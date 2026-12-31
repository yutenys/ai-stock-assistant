const {test}=require('node:test');
const assert=require('node:assert/strict');
for(const file of ['wave4b-focused','wave4-microstructure','v5-refinement']){
  const {sim}=require('../scripts/backtest-'+file+'-wfo.cjs');
  test(file+': future open never changes an earlier NAV; T+1 retained',()=>{
    function run(open){
      const dates=['2026-12-28','2026-12-29','2026-12-30'];
      const bars=[[dates[0],10,10,10,10,1000],[dates[1],open,open,open*1.2,open*.8,1000],
        [dates[2],open,open,open,open,1000]];
      const st={code:'600001',lot:100,lim:.1,bars,dateIdx:new Map(dates.map((d,i)=>[d,i]))};
      const panel=dates.map(date=>({date,regime:{allowNewEntry:true}}));
      const select=(d,sl,held,cd,i)=>i===0?[{st,i:0,stopPct:.1,tpPct:.1,partialTpPct:null,holdDays:1}]:[];
      return sim(panel,select,{maxPositions:1},10);
    }
    const a=run(10),b=run(9.5);
    assert.equal(a.tr.length,1);
    assert.equal(b.tr.length,1);
    assert.ok(Math.abs(a.rets[0])<.01,'entry-day return reflects fees only');
    assert.ok(Math.abs(b.rets[0])<.01,'gap before entry is not account profit');
    assert.ok(a.tr[0].pnl<0,'entry-day highs cannot be sold');
  });
}

test('dip-limit fill never exceeds its submitted bid',()=>{
  const {simulateHorizon}=require('../scripts/backtest-multi-horizon-wfo.cjs');
  const dates=['2026-12-28','2026-12-29','2026-12-30'];
  const bars=[[dates[0],10,10,10,10,1000],[dates[1],10,9.85,10,9.7,1000],
    [dates[2],9.85,9.85,9.85,9.85,1000]];
  const st={code:'600001',lot:100,lim:.1,bars,dateIdx:new Map(dates.map((d,i)=>[d,i]))};
  const panel=dates.map(date=>({date,regime:{allowNewEntry:true}}));
  const result=simulateHorizon(panel,day=>day.date===dates[0]?[{st,i:0}]:[],
    {entryMode:'dip-limit',limitDiscount:.985,maxPositions:1,holdDays:1,stopLossPct:.1,limitTakeProfitPct:.1},
    {initialCash:100000,returnSeries:true,slippageBps:20});
  assert.equal(result.trades.length,1);
  // Entry close equals the bid: only buy commission, not additional price slippage.
  assert.ok(100000-result.curve[1].equity<40);
});

for (const [file, name] of [['short-t1','simulatePortfolio'],['multi-horizon','simulateHorizon'],
  ['unified-strategy','simulateUnified'],['full-optimization','simulateOpt'],['alpha-factors','simulate']]) {
  const simulate = require('../scripts/backtest-'+file+'-wfo.cjs')[name];
  test(file+': queued next-day entry cannot alter signal-day equity',()=>{
    const dates=['2026-12-28','2026-12-29','2026-12-30'];
    const bars=[[dates[0],10,10,10,10,1000],[dates[1],9.5,9.5,11,8,1000],
      [dates[2],9.5,9.5,9.5,9.5,1000]];
    const st={code:'600001',lot:100,lim:.1,bars,dateIdx:new Map(dates.map((d,i)=>[d,i]))};
    const panel=dates.map(date=>({date,regime:{allowNewEntry:true}}));
    const select=day=>day.date===dates[0]?[{st,i:0,holdDays:1,stopPct:.1,tpPct:.1}]:[];
    const options={initialCash:100000,maxPositions:1,slippageBps:10,returnSeries:true};
    const profile={maxPositions:1,holdDays:1,stopLossPct:.1,limitTakeProfitPct:.1};
    const result=name==='simulatePortfolio'?simulate(panel,select,options):simulate(panel,select,profile,options);
    assert.equal(result.curve[0].equity,100000);
    assert.ok(Math.abs(result.curve[1].equity/100000-1)<.01);
    assert.equal(result.trades.length,1);
    assert.equal(result.trades[0].entryDate,dates[1]);
    assert.equal(result.trades[0].exitDate,dates[2]);
  });
}
