'use strict';
// Post-close reconstruction only. Never amend receivedAt or write to the trading ledger.
const fs=require('node:fs');
const {setTimeout:pause}=require('node:timers/promises');
const {get}=require('./backfill-overnight');
const {align}=require('./audit-event-history');
const {clock,isTradingDay}=require('../lib/trade-time');

async function recover(date){
  if(!isTradingDay(date)||date>=clock().date) throw Error('expected prior session');
  const root='cache/overnight-history/'+date+'/recovered/';
  const src='data/minute-funds/'+date+'/observations/';
  const stocks=JSON.parse(fs.readFileSync('cache/cycle-updates/'+date+'/stocks-east.json'));
  fs.mkdirSync(root,{recursive:true});
  const stats={files:0,completeFlow:0,downloaded:0,prices:0,paired:0,exact:0,errors:[]};
  const grid=Array.from({length:240},(_,i)=>{
    const m=571+i+(i>=120?90:0);
    return String(Math.floor(m/60)).padStart(2,'0')+String(m%60).padStart(2,'0');
  });
  for(const f of fs.readdirSync(src).filter(f=>/^\d{6}\.jsonl$/.test(f))){
    const code=f.slice(0,6),flow=new Map(),bars=new Map();
    stats.files++;
    const records=fs.readFileSync(src+f,'utf8').trim().split(/\r?\n/).map(JSON.parse)
      .sort((a,b)=>Date.parse(a.receivedAt)-Date.parse(b.receivedAt));
    for(const r of records){
      if(r.code!==code||r.tradeDate!==date) throw Error('wrong tape');
      for(const line of r.rows) flow.set(line.slice(0,16),line);
      for(const bar of r.bars||[]) bars.set(bar.slice(0,4),bar);
    }
    const full=grid.every(t=>flow.has(date+' '+t.slice(0,2)+':'+t.slice(2)));
    if(full) stats.completeFlow++;
    try{
      const file=root+code+'.json';
      const sym=(code.startsWith('6')?'sh':'sz')+code;
      const url='https://web.ifzq.gtimg.cn/appstock/app/day/query?code='+sym;
      let prices={data:[...bars.values()],date:date.replaceAll('-','')};
      if(fs.existsSync(file)) prices=JSON.parse(fs.readFileSync(file)).prices;
      else if(!grid.every(t=>bars.has(t))){
        await pause(300);
        const raw=await get(url);
        prices=raw?.[sym]?.data?.find(x=>x.date===prices.date);
        if(!prices || align(date,prices,flow.values()).sessionBars!==240) throw Error('incomplete price');
        fs.writeFileSync(file,JSON.stringify({date,code,url,prices,retrievedAt:new Date().toISOString()}),{flag:'wx'});
        stats.downloaded++;
      }
      const result=align(date,prices,flow.values());
      if(result.sessionBars!==240) throw Error('grid');
      stats.prices++;
      if(!full) continue;
      if(result.matched!==240) throw Error('grid');
      stats.paired++;
      const r=stocks[code];
      if(r?.f12===code && clock(r.f124*1000).date===date && r.f62===Number(flow.get(date+' 15:00').split(',')[1])) stats.exact++;
    }catch(e){stats.errors.push({code,error:e.message});}
  }
  fs.writeFileSync(root+'audit-'+Date.now()+'.json',JSON.stringify(stats));
  console.log(date,{...stats,errors:stats.errors.length});
}
(async()=>{for(const date of process.argv.slice(2)) await recover(date);})();
