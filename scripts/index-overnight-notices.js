'use strict';
// Date-only CNINFO metadata is for cross-checking, never an opening signal.
const fs=require('node:fs/promises');
const https=require('node:https');
const {setTimeout:pause}=require('node:timers/promises');
const root='cache/overnight-history/cninfo';
const agent=new https.Agent({keepAlive:true,maxSockets:1});
async function page(searchkey,seDate,pageNum){
  await pause(300);
  const body=new URLSearchParams({pageNum,pageSize:30,column:'szse',tabName:'fulltext',searchkey,seDate,isHLtitle:'false'});
  return new Promise((ok,no)=>{
    const req=https.request('https://www.cninfo.com.cn/new/hisAnnouncement/query',{agent,method:'POST',
      headers:{'Content-Type':'application/x-www-form-urlencoded','User-Agent':'Mozilla/5.0',Referer:'https://www.cninfo.com.cn/'}},res=>{
      let text='';
      res.setEncoding('utf8').on('error',no).on('data',x=>text+=x).on('end',()=>{
        try{ok(JSON.parse(text));}catch{no(Error('invalid response '+res.statusCode));}
      });
    });
    req.on('error',no).setTimeout(8000,()=>req.destroy(Error('timeout')));
    req.end(body.toString());
  });
}
async function run(start,end){
  const iso=d=>d.toISOString().slice(0,10);
  if(![start,end].every(s=>/^\d{4}-\d\d-\d\d$/.test(s)&&iso(new Date(s))===s) || start>end) throw Error('expected start end');
  await fs.mkdir(root,{recursive:true});
  for(let d=new Date(start);iso(d)<=end;){
    const next=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,1));
    const range=iso(d)+'~'+iso(new Date(Math.min(+next-86400000,Date.parse(end))));
    for(const key of ['首次回购','回购方案','增持计划']){
      const file=root+'/'+range+'-'+key+'.json';
      if(await fs.stat(file).catch(()=>null)) continue;
      const rows=[];
      let total;
      for(let i=1;i<=100;i++){
        const data=await page(key,range,i);
        if(i===1) total=data.totalAnnouncement;
        if(!Number.isInteger(total)||total!==data.totalAnnouncement) throw Error('unstable count '+range);
        for(const r of data.announcements||[]) rows.push({id:r.announcementId,code:r.secCode,title:r.announcementTitle,
          date:new Date(r.announcementTime+28800000).toISOString().slice(0,10),link:r.adjunctUrl});
        if(rows.length>=total || !data.announcements?.length) break;
      }
      const unique=new Set(rows.map(r=>r.code+':'+r.id)).size;
      if(rows.length!==total || unique!==total) console.warn('partial',range,key,total,unique);
      await fs.writeFile(file,JSON.stringify({key,range,total,unique,retrievedAt:new Date().toISOString(),rows}));
    }
    console.log(range);
    d=next;
  }
}
run(...process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1;}).finally(()=>agent.destroy());
