// Exploratory hypothesis; these dates have already been inspected, not holdout data.
const fs=require('node:fs'),path=require('node:path');
const {nextTradingDay}=require('../lib/trade-time');
const {simulate}=require('./replay-dragon-pullback.cjs');
function retest(event,bars){
  const origin=bars.findIndex(b=>b.date===event.date);
  if(origin<20)return null;
  let expected=nextTradingDay(event.date);
  for(let i=origin+1;i<=Math.min(origin+5,bars.length-1);i++){
    const b=bars[i],p=bars[i-1];
    if(b.date!==expected||b.isFinal!==true) return null;
    expected=nextTradingDay(b.date);
    const window=bars.slice(i-19,i+1);
    if(!window.every(r=>r.isFinal===true&&r.close>0&&r.volume>0))return null;
    const ma=window.reduce((s,r)=>s+r.close,0)/20;
    if(b.close<ma)return null;
    if(b.volume<bars[origin].volume && b.low<=p.close && b.close>p.high)
      return {code:event.code,date:b.date,originDate:event.date};
  }
  return null;
}
if(require.main===module){
  const root=path.join(__dirname,'..','data'),cache=new Map();
  const history=code=>{
    if(!cache.has(code))cache.set(code,JSON.parse(fs.readFileSync(path.join(root,'market-history',code.slice(0,2),code+'.json'))).bars);
    return cache.get(code);
  };
  const events=JSON.parse(fs.readFileSync(path.join(root,'dragon-history-extended.json'))).events;
  const candidates=[...new Map(events.map(e=>retest(e,history(e.code))).filter(Boolean)
    .map(e=>[e.code+':'+e.date,e])).values()];
  const results={hypothesis:'C2 then first confirmed low-volume retest within five sessions; next-open entry',
    status:'exploratory-not-out-of-sample',candidates,periods:{}};
  for(const [name,start] of [['year','2025-12-08'],['secondHalf','2026-06-08']]){
    const a=simulate(events,history,start,'2026-12-07',false);
    const b=simulate(candidates,history,start,'2026-12-07',false);
    const lowRisk=candidates.filter(e=>{
      const bars=history(e.code),i=bars.findIndex(b=>b.date===e.date);
      if(i<20)return false;
      const span=bars.slice(i-19,i+1);
      if(!span.every(r=>r.isFinal===true&&r.high>0&&r.low>0))return false;
      const atr=span.reduce((s,r,j)=>s+Math.max(r.high-r.low,Math.abs(r.high-bars[i-20+j].close),Math.abs(r.low-bars[i-20+j].close)),0)/20;
      return atr/bars[i].close<=.05;
    });
    const risk=simulate(lowRisk,history,start,'2026-12-07',false);
    results.periods[name]={baseline:a,retest:b,atrCapped:risk};
    const strip=r=>{const {trades,...s}=r;return s;};
    console.log(name,JSON.stringify({baseline:strip(a),retest:strip(b),atrCapped:strip(risk)}));
  }
  fs.writeFileSync(path.join(root,'dragon-retest-comparison.json'),JSON.stringify(results,null,2));
}
module.exports={retest};
