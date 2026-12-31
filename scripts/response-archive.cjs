'use strict';
const fs=require('node:fs');
const {setTimeout:pause}=require('node:timers/promises');
const root=process.argv[2], out=root+'/response-archive';
fs.mkdirSync(out,{recursive:true});
const read=f=>JSON.parse(fs.readFileSync(f,'utf8'));
const sessions=read(root+'/sessions.json'), picks=read(root+'/picks.json');
const dates=Object.keys(sessions).sort();
const stamps=s=>Date.parse(String(s).replace(' ','T').replace(/:(\d{3})$/,'.$1')+'+08:00');
const targets=dates.slice(1).map((day,i)=>({
  day, prior:dates[i], codes:new Set([...sessions[dates[i]][1].map(x=>x.code),
    ...picks[day].expanded.slice(1).flat()])
}));
const byStock=new Map();
for(const t of targets) for(const code of t.codes){
  if(!byStock.has(code)) byStock.set(code,[]);
  byStock.get(code).push(t);
}
function inWindow(t,at){
  return at>stamps(t.prior+' 15:00:00') && at<=stamps(t.day+' 09:00:00');
}
const news=new Map();
for(const [code,days] of byStock){
  for(const suffix of ['','.bak']){
    const file='cache/news-event-lifecycle-stock_'+code+'.json'+suffix;
    if(!fs.existsSync(file)) continue;
    for(const n of read(file).data || []){
      const at=stamps(n.publishedAt),seen=Date.parse(n.firstSeenAt);
      if(!Number.isFinite(at) || !Number.isFinite(seen) || seen<at || !n.title) continue;
      for(const t of days) if(inWindow(t,at) && inWindow(t,seen)){
        news.set([t.day,code,n.title].join('|'),{day:t.day,code,title:n.title,time:at,seen,source:n.source});
      }
    }
  }
}
fs.writeFileSync(out+'/news.json',JSON.stringify([...news.values()]));
console.log('news',news.size);

async function run(){
  let errors=0;
  for(let end=targets.length;end>0;end-=3){
    const group=targets.slice(Math.max(0,end-3),end).filter(t=>!fs.existsSync(out+'/'+t.day+'.json'));
    if(!group.length) continue;
    try{
      const codes=[...new Set(group.flatMap(t=>[...t.codes]))];
      const list=[];
      let total=0;
      for(let i=1;i<=5;i++){
        const q=new URLSearchParams({stock_list:codes.join(','),page_size:100,page_index:i,
          ann_type:'A',client_source:'web',begin_time:group[0].prior,end_time:group.at(-1).day});
        const res=await fetch('https://np-anotice-stock.eastmoney.com/api/security/ann?'+q,
          {signal:AbortSignal.timeout(7000)});
        if(!res.ok) throw Error('HTTP '+res.status);
        const d=(await res.json()).data;
        total=Number(d.total_hits);
        list.push(...d.list);
        if(list.length>=total) break;
      }
      if(new Set(list.map(n=>n.art_code)).size!==total) throw Error('incomplete');
      for(const t of group){
        const items=[],unknown=[];
        for(const n of list) for(const c of n.codes || []){
          if(!t.codes.has(c.stock_code)) continue;
          const time=stamps(n.display_time);
          const event={code:c.stock_code,time,title:n.title,source:'公告',id:n.art_code};
          if(!Number.isFinite(time)) unknown.push(event);
          else if(inWindow(t,time)) items.push(event);
        }
        fs.writeFileSync(out+'/'+t.day+'.json',JSON.stringify({prior:t.prior,day:t.day,codes:[...t.codes],
          fetchedAt:new Date().toISOString(),items,unknown}));
      }
      errors=0;
    }catch(e){
      console.warn(group[0].day,e.message);
      if(++errors>=3 || /HTTP (403|429)/.test(e.message)) break;
    }
    await pause(300);
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
