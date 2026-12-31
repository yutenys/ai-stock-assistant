// Research only. Select one name per signal date without consulting subsequent prices.
const fs=require('node:fs'),path=require('node:path');
const {nextTradingDay}=require('../lib/trade-time');
function simulate(events,history,start,end,pullback) {
  let cash=100000,busy='',last='',missing=0,unfilled=0,unresolved=null;
  const trades=[];
  for(const {date,code} of [...events].sort((a,b)=>a.date.localeCompare(b.date)||a.code.localeCompare(b.code))){
    if(date<start||date>=end||date===last) continue;
    last=date;
    const buy=nextTradingDay(date),due=nextTradingDay(buy);
    if(!due||due>end||buy<=busy) continue;
    const rows=history(code),bar=d=>rows.find(b=>b.date===d && b.isFinal===true);
    const signal=bar(date),a=bar(buy);
    if(!signal||!a||!(signal.close>0&&a.open>0&&a.low>0&&a.volume>0)){missing++;continue;}
    const entry=pullback?Math.min(a.open,Math.floor(signal.close*98+1e-8)/100):a.open;
    if(a.low>=entry){unfilled++;continue;}
    const qty=Math.floor(cash*.2/(entry*1.001)/100)*100;
    if(!qty)continue;
    let exit=due;
    while(exit && exit<=end){
      const b=bar(exit);
      const prior=rows[rows.indexOf(b)-1];
      const pct=/^(30[01]|68[89])/.test(code)?20:/^(920|8|4)/.test(code)?30:10;
      const lower=b?.lowerLimit>0 ? Math.round(b.lowerLimit*100)
        : prior?.isFinal && prior.close>0 ? Math.round(Math.round(prior.close*100)*(100-pct)/100) : null;
      if(b && b.volume>0 && b.open>0 && lower!==null && Math.round(b.open*100)>lower)break;
      exit=nextTradingDay(exit);
    }
    if(!exit||exit>end){unresolved={code,buy,entry,qty};break;}
    const pnl=qty*(bar(exit).open*.999-entry*1.001);
    cash+=pnl;busy=exit;trades.push({code,date,buy,exit,entry,exitPrice:bar(exit).open,qty,pnl,onTime:exit===due});
  }
  const timely=trades.filter(x=>x.onTime);
  const entered=trades.length+Number(Boolean(unresolved));
  const t1Wins=timely.filter(x=>x.pnl>0).length;
  return {closed:trades.length,timely:timely.length,t1Wins:timely.filter(x=>x.pnl>0).length,
    entered,t1WinPct:entered?100*t1Wins/entered:null,
    conditionalTimelyWinPct:timely.length?100*t1Wins/timely.length:null,
    returnPct:unresolved?null:(cash/100000-1)*100,missing,unfilled,unresolved,trades};
}
if(require.main===module){
  const root=path.join(__dirname,'..','data');
  const {events}=JSON.parse(fs.readFileSync(path.join(root,'dragon-history-extended.json')));
  const history=code=>JSON.parse(fs.readFileSync(path.join(root,'market-history',code.slice(0,2),code+'.json'))).bars;
  const results={};
  for(const [window,start] of [['year','2025-12-08'],['secondHalf','2026-06-08']]){
    results[window]={};
    for(const mode of ['open','pullback']) {
      const r=simulate(events,history,start,'2026-12-07',mode==='pullback');
      results[window][mode]=r;const {trades,...stats}=r;console.log(window,mode,stats);
    }
  }
  fs.writeFileSync(path.join(root,'dragon-pullback-comparison.json'),JSON.stringify(results,null,2));
}
module.exports={simulate};
