'use strict';
// Retrospective coverage only: never insert a closing download into the live tape.
const fs=require('node:fs');
const {get}=require('./backfill-overnight');
const {align}=require('./audit-event-history');
const {replay}=require('./audit-touch');
const {clock,nextTradingDay}=require('../lib/trade-time');

async function audit(date,resonance){
  const root='cache/overnight-history/'+date+'/'+(resonance?'resonance/':'');
  const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
  const {prior,pool,events}=read(root+(resonance?'pool.json':'notices.json'));
  if(nextTradingDay(prior)!==date) throw Error('calendar');
  const {bars}=read('cache/cycle-updates/'+prior+'/snapshot.json');
  const daily='cache/cycle-updates/'+date+'/stocks-east.json';
  const snapshot=fs.existsSync(daily)?read(daily):{};
  const results=[];
  for(const {code,matched} of pool || read(root+'paired-history.json')){
    const item={code,matched};
    results.push(item);
    if(!resonance && matched!==240) continue;
    try{
      const file='data/minute-funds/'+date+'/observations/'+code+'.jsonl';
      const tape=resonance?read(root+code+'.json'):null;
      if(tape && (tape.code!==code || tape.date!==date)) throw Error('wrong tape');
      if(tape) item.event=events?.includes(code)??null;
      const rows=tape?[{code,tradeDate:date,rows:tape.flows}]:fs.readFileSync(file,'utf8').trim().split(/\r?\n/).map(JSON.parse)
        .sort((a,b)=>Date.parse(a.receivedAt)-Date.parse(b.receivedAt));
      const flow=new Map();
      for(const row of rows){
        if(row.tradeDate!==date || row.code!==code) throw Error('invalid observation');
        for(const line of row.rows) flow.set(line.slice(11,16),line);
      }
      const prices=tape?.prices||read(root+code+'-prices.json').prices;
      const paired=align(date,prices,[...flow.values()]);
      if(paired.matched!==240 || flow.size!==240 || !flow.has('15:00')) throw Error('grid');
      item.matched=paired.matched;
      const stock=snapshot[code];
      if(stock?.f12===code && clock(stock.f124*1000).date===date && Number.isFinite(stock.f62)){
        item.daily=stock.f62;
        item.source=daily;
      }else{
        item.source='https://push2.eastmoney.com/webguest/api/qt/stock/fflow/daykline/get?secid='+
          (code.startsWith('6')?'1.':'0.')+code+'&klt=101&lmt=5&fields1=f1,f2,f3&fields2=f51,f52,f53,f54,f55,f56';
        const raw=await get(item.source);
        const field=raw?.klines?.find(x=>x.startsWith(date+','))?.split(',')[1];
        if(raw?.code!==code || !field?.trim() || !Number.isFinite(+field)) throw Error('missing daily');
        item.daily=+field;
      }
      item.last=Number(flow.get('15:00').split(',')[1]);
      if(item.daily!==item.last) throw Error('flow mismatch');
      const priorBar=bars[(code.startsWith('6')?'sh.':'sz.')+code];
      if(priorBar?.[0]!==prior || !(priorBar[4]>0)) throw Error('missing prior');
      const start=Date.parse(date+'T00:00:00+08:00');
      const records=prices.data.filter(s=>{
        const t=Number(s.slice(0,4));
        return (t>=931 && t<=1130) || (t>=1301 && t<=1500);
      }).map(s=>{
        const t=Number(s.slice(0,2))*60+Number(s.slice(2,4));
        const line=flow.get(s.slice(0,2)+':'+s.slice(2,4));
        if(!line) throw Error('unpaired');
        return {tradeDate:date,code,receivedAt:new Date(start+(t+1)*60000).toISOString(),bars:[s],rows:[line]};
      });
      if(records.length!==240) throw Error('grid');
      item.review=replay(date,code,+priorBar[4],records,15,true);
      if(resonance){
        item.doubleDip=replay(date,code,+priorBar[4],records,15,false,true);
        item.swing=replay(date,code,+priorBar[4],records,15,false,'swing');
      }
    }catch(e){item.error=e.message;}
  }
  fs.writeFileSync(root+'closing-pairs.json',JSON.stringify({date,checkedAt:new Date().toISOString(),results},null,2));
  console.log(date,results.length,results.filter(r=>r.review).length,results.filter(r=>r.review?.touched).length,
    results.filter(r=>r.review?.signal).map(r=>r.code),[...new Set(results.map(r=>r.error).filter(Boolean))]);
}
(async()=>{for(const date of process.argv.slice(2).filter(x=>x!=='--resonance'))
  await audit(date,process.argv.includes('--resonance'));})();
