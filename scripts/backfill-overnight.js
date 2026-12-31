'use strict';
const fs=require('node:fs/promises');
const {isTradingDay}=require('../lib/trade-time');
const {eventKind}=require('../lib/overnight-study');

function get(url){
  return new Promise((ok,no)=>{
    const req=require('node:https').get(url,{headers:{'User-Agent':'Mozilla/5.0',Referer:'https://quote.eastmoney.com/'}},r=>{
      let text='';
      r.setEncoding('utf8').on('error',no).on('data',b=>text+=b).on('end',()=>{
        try{ok(JSON.parse(text).data);}catch{no(Error('invalid response '+r.statusCode));}
      });
    });
    req.on('error',no).setTimeout(8000,()=>req.destroy(Error('timeout')));
  });
}

async function backfill(date){
  if(!isTradingDay(date)) throw Error('unknown session');
  let prior=date;
  do{prior=new Date(Date.parse(prior)-86400000).toISOString().slice(0,10);}while(isTradingDay(prior)===false);
  if(!isTradingDay(prior)) throw Error('unknown prior');
  const folder='cache/overnight-history/'+date+'/';
  await fs.mkdir(folder,{recursive:true});
  const list=[];
  let pages=1,total;
  for(let i=1;i<=pages;i++){
    const q=new URLSearchParams({page_size:100,page_index:i,ann_type:'A',client_source:'web',begin_time:prior,end_time:date});
    const d=await get('https://np-anotice-stock.eastmoney.com/api/security/ann?'+q);
    if(i===1){total=d.total_hits;pages=Math.ceil(total/100);}
    if(total!==d.total_hits || !d.list.length) throw Error('inconsistent page '+i);
    list.push(...d.list);
  }
  if(new Set(list.map(n=>n.art_code).filter(Boolean)).size!==total) throw Error('incomplete announcements');
  const retrievedAt=new Date().toISOString();
  await fs.writeFile(folder+'notices.json',JSON.stringify({date,prior,retrievedAt,total,list}));
  const codes=new Set();
  for(const n of list){
    const time=n.display_time?.slice(0,19),kind=eventKind(n.title),code=n.codes?.[0]?.stock_code;
    if(time>prior+' 15:00:00' && time<=date+' 09:25:00' && kind && kind!=='风险' &&
       /^(00|30|60|68)\d{4}$/.test(code)) codes.add(code);
  }
  const results={};
  for(const code of codes){
    const q=new URLSearchParams({secid:(code.startsWith('6')?'1.':'0.')+code,fields1:'f1,f2,f3',
      fields2:'f51,f52,f53,f54,f55,f56',klt:1,lmt:1000,beg:date.replaceAll('-',''),end:date.replaceAll('-','')});
    try{
      const url='https://push2.eastmoney.com/webguest/api/qt/stock/fflow/kline/get?'+q;
      const local=await fs.readFile('data/minute-funds/'+date+'/'+code+'.json','utf8').catch(e=>{if(e.code!=='ENOENT') throw e;});
      const data=local?JSON.parse(local).raw.data:await get(url);
      if(data?.code!==code || !data.klines?.length) throw Error('missing');
      const times=new Set();
      for(const line of data.klines){
        const [stamp,...values]=line.split(',');
        if(!stamp.startsWith(date+' ')) throw Error('returned '+stamp.slice(0,10));
        if(times.has(stamp) || values.length!==5 || values.some(x=>!x.trim()||!Number.isFinite(+x))) throw Error('invalid');
        times.add(stamp);
      }
      if(!local) await fs.writeFile(folder+code+'.json',JSON.stringify({url,retrievedAt:new Date().toISOString(),data}));
      results[code]={source:local?'local':'remote',rows:times.size};
    }catch(e){results[code]={error:e.message};}
  }
  await fs.writeFile(folder+'flow-check.json',JSON.stringify(results));
  console.log(date,total,codes.size,Object.values(results).filter(r=>r.rows).length);
}
if(require.main===module) (async()=>{for(const d of process.argv.slice(2)) await backfill(d).catch(e=>{console.error(d,e.message);process.exitCode=1;});})();
module.exports={get};
