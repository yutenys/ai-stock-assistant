const test=require('node:test');
const assert=require('node:assert/strict');
const {features,simulate,flowState,defensiveScore}=require('../scripts/replay-market-horizons.cjs');

test('features use only completed contiguous history and no future prices',()=>{
  const bars=Array.from({length:65},(_,i)=>({close:20+i/10,volume:100,high:21+i/10,low:19+i/10,basis:'none'}));
  const original=features(bars,60);
  assert.ok(Math.abs(original.r60-30)<1e-8);
  bars[61].close=500;
  assert.deepEqual(features(bars,60),original);
  bars[30]=null;
  assert.equal(features(bars,60),null);
});
test('defensive path rejects chasing, excess volume and weak long-term trends',()=>{
  const f={r1:1,r5:-2,r20:4,r60:9,ma5:10,ma20:10,ma60:9.8,ratio:1.6,volatility:1.3};
  const bar={close:10,high:10.1};
  assert.ok(Number.isFinite(defensiveScore(bar,f,1)));
  assert.equal(defensiveScore(bar,{...f,ratio:4.1},1),null);
  assert.equal(defensiveScore(bar,{...f,r1:7},1),null);
  assert.equal(defensiveScore(bar,{...f,ma60:11},60),null);
});

test('market recovery requires prior weakness and both price and flow recovery',()=>{
  const {recovering}=require('../scripts/replay-market-horizons.cjs');
  const prior=[{breadth:.2,ratio:.2},{breadth:.3,ratio:.3}];
  const day={breadth:.6,ratio:.45,accelerating:.55,concentration:.1,boards:461};
  assert.ok(recovering(prior,day));
  assert.equal(recovering(prior,{...day,ratio:.25}),false);
  assert.equal(recovering([prior[1]],day),false);
});

test('flow acceleration does not add overlapping windows',()=>{
  const row=flowState([1,2,3,4,5,100],4);
  assert.equal(row.net,5);
  assert.equal(row.acceleration,2.5);
  assert.equal(flowState([1,2,null,4,5],4),null);
});
test('T+1 delays locked exit and does not count delayed profit as a timely win',()=>{
  const days=['2026-11-02','2026-11-03','2026-11-04','2026-11-05'];
  const bars=[10,10,9,11].map(open=>({open,close:open,volume:100,upper:12,lower:9,basis:'none'}));
  const signals=[[{code:'600001',bars}],[],[],[]];
  const result=simulate(days,signals,1,false);
  assert.equal(result.trades[0].buy,days[1]);
  assert.equal(result.trades[0].sell,days[3]);
  assert.equal(result.timelyWinPct,0);
  assert.equal(result.deferred,1);
  bars[1].open=12;
  assert.equal(simulate(days,signals,1,false).entries,0);
  bars[1].open=11.99;
  assert.equal(simulate(days,signals,1,false).entries,0);
});

test('open holdings without a final mark cannot produce an account return',()=>{
  const bars=[{close:10},{open:10,close:10,upper:11},null];
  const result=simulate(['2026-11-02','2026-11-03','2026-11-04'],[[{code:'600001',bars}],[],[]],20,false);
  assert.equal(result.netPct,null);
  assert.equal(result.open,1);
  assert.equal(result.winPct,null);
});
