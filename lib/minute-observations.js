'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {clock,isTradingDay}=require('./trade-time');

function completed(rows,now){
  const {date,minute}=clock(now);
  const valid=new Map();
  if(!Array.isArray(rows) || !isTradingDay(date)) return valid;
  for(const line of rows){
    const cells=String(line).split(',');
    if(cells.length!==6 || !cells[0].startsWith(date+' ') ||
       !/^\d\d:\d\d$/.test(cells[0].slice(11)) ||
       cells.slice(1).some(v=>!v.trim() || !Number.isFinite(Number(v)))) continue;
    const time=cells[0].slice(11);
    const [h,m]=time.split(':').map(Number), t=h*60+m;
    if(m>59 || t>=minute || !((t>=570 && t<=690)||(t>=780 && t<=900))) continue;
    if(valid.has(time)) return new Map();
    valid.set(time,line);
  }
  return valid;
}

// Keep corrections as later observations; never rewrite the first available evidence.
const pending=new Map();
function archive(root,code,rows,now=Date.now(),prices){
  const current=completed(rows,now);
  if(!/^\d{6}$/.test(code) || !current.size) return Promise.resolve(0);
  const {date}=clock(now);
  const bars=new Map();
  if(prices?.date===date.replaceAll('-','') && Array.isArray(prices.data)){
    for(const line of prices.data){
      const [hhmm,p,v]=String(line).split(' ');
      const time=hhmm.slice(0,2)+':'+hhmm.slice(2);
      if(!current.has(time)) continue;
      if(bars.has(time)){ bars.set(time,null); continue; }
      if(+p>0 && Number.isFinite(+p) && +v>0 && Number.isFinite(+v)) bars.set(time,line);
    }
  }
  const dir=path.join(root,'data','minute-funds',date,'observations');
  const file=path.join(dir,code+'.jsonl');
  const job=(pending.get(file)||Promise.resolve()).catch(()=>{}).then(async()=>{
    const prior=new Map(), priorBars=new Map();
    try{
      for(const text of (await fs.readFile(file,'utf8')).split('\n').filter(Boolean)){
        const record=JSON.parse(text);
        for(const line of record.rows) prior.set(line.slice(11,16),line);
        for(const line of record.bars || []) priorBars.set(line.slice(0,4),line);
      }
    } catch(err){ if(err.code!=='ENOENT') throw err; }
    const added=[...current].filter(([time,line])=>prior.get(time)!==line).map(([,line])=>line);
    const changed=[...bars.values()].filter(line=>line && priorBars.get(line.slice(0,4))!==line);
    if(!added.length && !changed.length) return 0;
    await fs.mkdir(dir,{recursive:true});
    const item={code,tradeDate:date,receivedAt:new Date(now).toISOString(),source:'eastmoney/stock/fflow/kline/klt=1',rows:added};
    if(changed.length) Object.assign(item,{priceSource:'tencent/appstock',bars:changed});
    await fs.appendFile(file,JSON.stringify(item)+'\n','utf8');
    return added.length;
  }).finally(()=>{if(pending.get(file)===job) pending.delete(file);});
  pending.set(file,job);
  return job;
}

module.exports={completed,archive};
