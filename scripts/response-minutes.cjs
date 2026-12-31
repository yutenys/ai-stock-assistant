'use strict';
const fs=require('node:fs');
const {replay}=require('./audit-touch');
const dir=process.argv[2];
const sessions=Object.keys(JSON.parse(fs.readFileSync(dir+'/sessions.json'))).sort();
const rows=[];
for(const date of fs.readdirSync('data/minute-funds')){
  const prior=sessions[sessions.indexOf(date)-1];
  const snapshot='cache/cycle-updates/'+prior+'/snapshot.json';
  if(!prior || !fs.existsSync(snapshot)) continue;
  const local='data/minute-funds/'+date+'/observations/';
  const roots=[local,'cache/overnight-history/'+date+'/resonance/forward/'+local].filter(p=>fs.existsSync(p));
  const files=new Set(roots.flatMap(p=>fs.readdirSync(p).filter(f=>/^\d{6}\.jsonl$/.test(f))));
  const {bars}=JSON.parse(fs.readFileSync(snapshot));
  for(const file of files){
    const code=file.slice(0,6);
    const b=bars[(code.startsWith('6')?'sh.':'sz.')+code];
    if(b?.[0]!==prior || !(+b[4]>0)){rows.push({date,code,error:'prior'});continue;}
    const records=roots.filter(p=>fs.existsSync(p+file)).flatMap(p=>
      fs.readFileSync(p+file,'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse))
      .sort((a,b)=>Date.parse(a.receivedAt)-Date.parse(b.receivedAt));
    for(const mode of ['touch','swing']){
      const result=replay(date,code,+b[4],records,15,false,mode==='swing'?'swing':false);
      rows.push({date,mode,...result});
    }
  }
  console.log(date,files.size);
}
for(const mode of ['touch','swing']){
  const group=rows.filter(r=>r.mode===mode);
  console.log(mode,group.length,...['windows','signal','normal','stress'].map(k=>group.filter(r=>r[k]).length));
}
fs.writeFileSync(dir+'/received-minutes.json',JSON.stringify(rows));
