'use strict';
// Retrospective evidence only. Never backdate these responses into live observations.
const fs=require('node:fs');
const {setTimeout:pause}=require('node:timers/promises');
const {get}=require('./backfill-overnight');
const {align}=require('./audit-event-history');
const {clock,nextTradingDay}=require('../lib/trade-time');
const {restore,eligibility}=require('../lib/overnight-study');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));

function universe(prior){
  const base='cache/cycle-updates/'+prior+'/';
  const stocks=read(base+'stocks-east.json'),boards=Object.values(read(base+'sectors-east.json'));
  const {bars}=read(base+'snapshot.json');
  const valid=x=>Number.isFinite(x.f62)&&clock(x.f124*1000).date===prior;
  const result=[];
  for(const [code,r] of Object.entries(stocks)){
    if(!/^(00|30|60|68)\d{4}$/.test(code)||code!==r.f12||!r.f100||!valid(r)||r.f62<=0||/ST|退市/i.test(r.f14)) continue;
    const matches=boards.filter(b=>b.f14===r.f100&&valid(b));
    if(matches.length!==1||matches[0].f62<=0) continue;
    const bar=bars[(code.startsWith('6')?'sh.':'sz.')+code];
    if(bar?.[0]===prior&&+bar[7]>=3e8&&+bar[4]>0)
      result.push({code,prev:+bar[4],industry:r.f100,stock:r.f62,sector:matches[0].f62});
  }
  return result;
}

function samplePool(pool,events){
  const leaders=new Map();
  for(const r of pool){
    if(!leaders.has(r.industry)||leaders.get(r.industry).stock<r.stock) leaders.set(r.industry,r);
  }
  return [...new Set([...pool.filter(r=>events.includes(r.code)),...leaders.values()])];
}

async function collect(prior,freeze=false,sample=false,all=false,follow=false,eventsOnly=false){
  const date=nextTradingDay(prior);
  const now=clock();
  const session=t=>(t>=572 && t<=691)||(t>=782 && t<=900);
  if(!date || date!==now.date || (sample?!session(now.minute):freeze?now.minute<565||now.minute>=570:now.minute<900))
    throw Error('outside collection window');
  const root='cache/overnight-history/'+date+'/resonance/';
  fs.mkdirSync(root,{recursive:true});
  const frozen=await restore('data/opening-study',date);
  const file=root+'pool.json';
  if(eventsOnly && (!sample || follow || freeze || !frozen || frozen.prior!==prior))
    throw Error('requires --sample and frozen notices');
  if(sample && !eventsOnly && (!fs.existsSync(file)||!read(file).freeze)) throw Error('missing frozen pool');
  if(!eventsOnly && !fs.existsSync(file)){
    const pool=universe(prior);
    const events=frozen?.overnight.filter(r=>eligibility(frozen,r)==='待承接').map(r=>r.code)??null;
    const createdAt=new Date().toISOString();
    if(freeze && (!frozen || clock(createdAt).minute>=570)) throw Error('missing timely evidence');
    fs.writeFileSync(file,JSON.stringify({prior,date,createdAt,freeze,noticeAt:frozen?.observedAt,events,pool},null,2),{flag:'wx'});
  }
  const {pool,events}=eventsOnly?{pool:frozen.overnight,events:[]}:read(file);
  const failures=[];
  console.log(date,pool.length,new Set(pool.map(x=>x.industry)).size,events?.length);
  if(freeze) return;
  let selected=sample&&!all&&!eventsOnly?samplePool(pool,events):pool;
  if(follow){
    const file=fs.readdirSync(root).filter(f=>/^forward-\d+\.json$/.test(f)).sort().pop();
    if(!sample||!file) throw Error('requires --sample and frozen review');
    const signals=new Set(read(root+file).rows.filter(r=>r.signal).map(r=>r.code));
    selected=pool.filter(r=>signals.has(r.code));
  }
  for(const {code} of selected){
    const target=root+code+'.json';
    if(fs.existsSync(target)) continue;
    const sym=(code.startsWith('6')?'sh':'sz')+code;
    const url='https://push2.eastmoney.com/webguest/api/qt/stock/fflow/kline/get?secid='+
      (sym.startsWith('sh')?'1.':'0.')+code+'&fields1=f1,f2,f3&fields2=f51,f52,f53,f54,f55,f56&klt=1&lmt=0';
    const quote='https://web.ifzq.gtimg.cn/appstock/app/day/query?code='+sym;
    await pause(250);
    try{
      const [stock,q]=await Promise.all([get(url),get(quote)]);
      const prices=q?.[sym]?.data?.find(x=>x.date===date.replaceAll('-',''));
      if(sample){
        const at=Date.now();
        if(!session(clock(at).minute)||stock?.code!==code||!prices||!align(date,prices,stock.klines).matched)
          throw Error('no intraday pair');
        await require('../lib/minute-observations').archive(root+'forward',code,stock.klines,at,prices);
        continue;
      }
      if(stock?.code!==code||!prices||align(date,prices,stock.klines).matched!==240) throw Error('incomplete');
      fs.writeFileSync(target,JSON.stringify({code,date,url,quote,prices,flows:stock.klines,receivedAt:new Date().toISOString()}),{flag:'wx'});
    }catch(e){failures.push({code,error:e.message});}
  }
  fs.writeFileSync(root+(sample?'sample-'+Date.now()+'-':'')+'failures.json',JSON.stringify(failures));
  console.log('paired',selected.length-failures.length,'failed',failures.length);
}
if(require.main===module) collect(process.argv[2],process.argv.includes('--freeze'),process.argv.includes('--sample'),
  process.argv.includes('--all'),process.argv.includes('--follow'),process.argv.includes('--events')).catch(e=>{console.error(e);process.exitCode=1;});
module.exports={universe,samplePool};
