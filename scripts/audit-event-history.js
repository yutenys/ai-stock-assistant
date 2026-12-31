'use strict';
// Historical observations only: never write retrospective evidence to the live ledger.
const fs=require('node:fs/promises');
const {get}=require('./backfill-overnight');
const {secondWave}=require('../lib/intraday-watch');
const {isTradingDay,clock}=require('../lib/trade-time');
const {archive}=require('../lib/minute-observations');
const root='cache/overnight-history/';
const read=async file=>JSON.parse(await fs.readFile(file,'utf8'));
const optional=e=>{if(e.code!=='ENOENT') throw e;};

function align(date,prices,flows,unit){
  if(prices?.date!==date.replaceAll('-','')) throw Error('wrong session');
  const bars=new Map();
  for(const line of prices.data){
    const [hhmm,...fields]=line.split(' '),values=fields.map(Number);
    const t=60*Number(hhmm.slice(0,2))+Number(hhmm.slice(2));
    if(hhmm==='0930' && values[1]===0 && values[2]===0) continue;
    if(!/^\d{4}$/.test(hhmm) || +hhmm.slice(2)>59 || bars.has(t) ||
       values.length<3 || !values.slice(0,3).every(v=>Number.isFinite(v)&&v>0)) throw Error('bad price');
    bars.set(t,values);
  }
  return evaluate(date,bars,flows,unit);
}

function evaluate(date,bars,flows,unit){
  const net=new Map();
  for(const line of flows){
    const [stamp,...fields]=line.split(',');
    const t=60*Number(stamp.slice(11,13))+Number(stamp.slice(14));
    if(!stamp.startsWith(date+' ') || !/^\d{2}:[0-5]\d$/.test(stamp.slice(11)) || net.has(t) || fields.length!==5 ||
        fields.some(v=>!v.trim()||!Number.isFinite(+v))) throw Error('bad flow');
    net.set(t,line);
  }
  const start=Date.parse(date+'T00:00:00+08:00');
  const stages={rise:0,flow:0,dip:0,contract:0,recover:0,volume:0,confirmed:0};
  let matched=0,windows=0,first=null,firstSustained=null;
  if(unit) stages.sustained=0;
  for(const t of [...bars.keys()].sort((a,b)=>a-b)){
    if(!net.has(t)) continue;
    matched++;
    if(!((t>=586 && t<690)||(t>=796 && t<895))) continue;
    const times=Array.from({length:16},(_,i)=>t-15+i);
    if(!times.every(x=>net.has(x)&&bars.has(x))) continue;
    windows++;
    const observed=times.map(x=>net.get(x)),at=start+(t+1)*60000;
    const [a,b,c,d]=[15,10,5,0].map(n=>bars.get(t-n));
    const amounts=observed.map(line=>Number(line.split(',')[1]));
    if(!(b[0]>a[0])) continue;
    stages.rise++;
    const held=amounts.slice(0,5).every(x=>x>0) && amounts[5]>amounts[0] && amounts[10]>=amounts[5];
    if(!(amounts[0]<=0||held) || !amounts.slice(5).every(x=>x>0) || amounts[15]<=amounts[10]) continue;
    stages.flow++;
    if(c[0]>b[0]*.995) continue;
    stages.dip++;
    const pull=c[1]-b[1];
    if(!(pull>0 && pull<b[1]-a[1])) continue;
    stages.contract++;
    if(d[0]<b[0]) continue;
    stages.recover++;
    const ratio=(d[1]-c[1])/pull;
    if(ratio<1.5||ratio>4) continue;
    stages.volume++;
    if(secondWave(bars,observed,at,t)||secondWave(bars,observed,at,t,true)){
      stages.confirmed++;
      first??=net.get(t).slice(11,16);
      if(unit && require('../lib/overnight-study').sustained(bars,observed,t,unit)){
        stages.sustained++;
        firstSustained??=net.get(t).slice(11,16);
      }
    }
  }
  const sessionBars=[...bars.keys()].filter(t=>(t>=571&&t<=690)||(t>=781&&t<=900)).length;
  return {bars:bars.size,sessionBars,flows:net.size,matched,windows,first,firstSustained,stages};
}

async function collect(date,code){
  const sym=(code.startsWith('6')?'sh':'sz')+code;
  const q=new URLSearchParams({secid:(sym.startsWith('sh')?'1.':'0.')+code,
    fields1:'f1,f2,f3',fields2:'f51,f52,f53,f54,f55,f56',klt:1,lmt:0});
  const [stock,quotes]=await Promise.all([
    get('https://push2.eastmoney.com/webguest/api/qt/stock/fflow/kline/get?'+q),
    get('https://web.ifzq.gtimg.cn/appstock/app/day/query?code='+sym)
  ]);
  const prices=quotes?.[sym]?.data?.find(r=>r.date===date.replaceAll('-',''));
  if(stock?.code!==code || !stock.klines?.length || !prices) throw Error('unmatched response');
  align(date,prices,stock.klines);
  await archive(process.cwd(),code,stock.klines,Date.now(),prices);
  return prices;
}

async function audit(date,refresh){
  if(!isTradingDay(date)) throw Error('unknown date');
  if(refresh && clock().date!==date) throw Error('live collection requires today');
  const dir=root+date+'/';
  const codes=Object.keys(await read(dir+'flow-check.json'));
  const verified=await read(dir+'verified-minute.json').catch(optional);
  const {list,prior}=await read(dir+'notices.json');
  const details=await Promise.all((await fs.readdir(root+'times')).filter(f=>f.endsWith('.json')).map(f=>read(root+'times/'+f)));
  const result=[];
  for(const code of codes){
    const notices=list.filter(n=>n.codes?.[0]?.stock_code===code && n.display_time>prior+' 15:00:00' && n.display_time<=date+' 09:25:00');
    const cross=details.filter(d=>d.code===code && d.announcementTime>Date.parse(prior+'T15:00:00+08:00') &&
      d.announcementTime<=Date.parse(date+'T09:25:00+08:00') &&
      notices.some(n=>n.title.replace(/^[^:]+:/,'')===d.title));
    const item={code,publicationIds:cross.map(x=>x.id)};
    result.push(item);
    try{
      const collected=refresh?await collect(date,code).catch(e=>{item.collectionError=e.message;}):null;
      const file=dir+code+'-prices.json',sym=(code.startsWith('6')?'sh':'sz')+code;
      const saved=await read(file).catch(optional);
      const local=await read('data/minute-funds/'+date+'/'+code+'.json').catch(optional);
      const raw=local?.raw || await read(dir+code+'.json').catch(optional);
      const samples=await fs.readFile('data/minute-funds/'+date+'/observations/'+code+'.jsonl','utf8').catch(optional);
      if(raw && raw.data.code!==code) throw Error('wrong code');
      const flows=new Map();
      for(const line of raw?.data.klines||[]) flows.set(line.slice(0,16),line);
      for(const line of samples?.trim().split('\n')||[]){
        const r=JSON.parse(line);
        if(r.tradeDate!==date||r.code!==code) throw Error('wrong observation');
        for(const f of r.rows) flows.set(f.slice(0,16),f);
      }
      item.flows=flows.size;
      if(verified?.date===date && verified.stocks[code]){
        const data=verified.stocks[code];
        if(!data.bars) throw Error(data.error);
        item.source='dwjoeikr/cn-ashare-1min@'+verified.revision;
        item.missingTurnover=data.missing;
        const bars=new Map(data.bars.map(([t,...values])=>[t,values]));
        Object.assign(item,evaluate(date,bars,flows.values(),1));
        if(item.first){
          const [h,m]=item.first.split(':').map(Number);
          item.turnoverAvailable=bars.get(h*60+m)[2]>0;
        }
        continue;
      }
      const url='https://web.ifzq.gtimg.cn/appstock/app/day/query?code='+sym;
      const complete=saved?.prices?.data.some(line=>line.startsWith('1500 '));
      const fresh=collected || (complete?null:(await get(url).catch(()=>null))?.[sym]?.data?.find(r=>r.date===date.replaceAll('-','')));
      const prices=fresh && fresh.data.length>=(saved?.prices.data.length||0)?fresh:saved?.prices;
      Object.assign(item,align(date,prices,flows.values(),code.startsWith('688')?1:100));
      if(prices===fresh){
        if(saved) await fs.writeFile(file+'.'+Date.parse(saved.retrievedAt)+'.bak',JSON.stringify(saved));
        await fs.writeFile(file,JSON.stringify({url,prices,retrievedAt:new Date().toISOString()}));
      }
    }catch(e){item.error=e.message;}
  }
  await fs.writeFile(dir+'paired-history.json',JSON.stringify(result,null,2));
  console.log(date,result.length,result.filter(r=>r.publicationIds.length).length,result.filter(r=>r.bars).length,
    result.reduce((n,r)=>n+(r.matched||0),0),result.filter(r=>r.first).map(r=>r.code));
}
if(require.main===module) (async()=>{
  const args=process.argv.slice(2);
  for(const date of args.filter(x=>x!=='--collect')) await audit(date,args.includes('--collect'));
})();
module.exports={align};
