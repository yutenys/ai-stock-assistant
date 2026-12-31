'use strict';
const fs=require('node:fs/promises');
const https=require('node:https');
const {setTimeout:pause}=require('node:timers/promises');
const {eventKind}=require('../lib/overnight-study');
const root='cache/overnight-history/';
const agent=new https.Agent({keepAlive:true,maxSockets:1});

async function detail(row){
  await pause(350);
  return new Promise((ok,no)=>{
    const req=https.request('https://www.cninfo.com.cn/new/announcement/bulletin_detail',
      {method:'POST',agent,headers:{'Content-Type':'application/x-www-form-urlencoded',
        'User-Agent':'Mozilla/5.0',Referer:'https://www.cninfo.com.cn/'}},res=>{
        let text='';
        res.setEncoding('utf8').on('error',no).on('data',s=>text+=s).on('end',()=>{
          try{ok(JSON.parse(text).announcement);}catch{no(Error('invalid response '+res.statusCode));}
        });
      });
    req.on('error',no).setTimeout(8000,()=>req.destroy(Error('timeout')));
    req.end(new URLSearchParams({announceId:row.id,announceTime:row.date}).toString());
  });
}
function verify(row,d){
  if(!d || String(d.announcementId)!==row.id || d.secCode!==row.code ||
      d.announcementTitle!==row.title || !Number.isSafeInteger(d.announcementTime) ||
      d.announcementTime<=0 ||
      new Date(d.announcementTime+28800000).toISOString().slice(0,10)!==row.date) return null;
  const storageTime=Number.isSafeInteger(d.storageTime) && d.storageTime>0?d.storageTime:null;
  const announcementTime=(d.announcementTime+28800000)%86400000===0?null:d.announcementTime;
  if(!announcementTime && !storageTime) return null;
  return {...row,announcementTime,storageTime,retrievedAt:new Date().toISOString()};
}
async function run(start,end){
  if(![start,end].every(d=>/^\d{4}-\d\d-\d\d$/.test(d)) || end<start) throw Error('expected date range');
  const folder=root+'times/';
  await fs.mkdir(folder,{recursive:true});
  const rows=new Map();
  for(const file of await fs.readdir(root+'cninfo')){
    const {rows:batch}=JSON.parse(await fs.readFile(root+'cninfo/'+file,'utf8'));
    for(const r of batch) if(r.date>=start && r.date<=end && eventKind(r.title) && /^\d+$/.test(r.id))
      rows.set(r.code+':'+r.id,r);
  }
  let valid=0;
  for(const r of rows.values()){
    const file=folder+r.code+'-'+r.id+'.json';
    if(await fs.stat(file).catch(()=>null)){valid++;continue;}
    const checked=verify(r,await detail(r));
    if(!checked) continue;
    await fs.writeFile(file,JSON.stringify(checked));
    valid++;
  }
  console.log(start,end,rows.size,valid);
}
if(require.main===module) run(...process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1;}).finally(()=>agent.destroy());
module.exports={verify};
