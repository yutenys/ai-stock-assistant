'use strict';
// Retrospective attribution only. No headline is allowed to change an order.
const fs=require('node:fs');
const [dir,shortDir]=process.argv.slice(2);
const read=f=>JSON.parse(fs.readFileSync(f,'utf8'));
const picks=read(dir+'/response-picks.json'), trades=read(dir+'/response-trades.json');
const archive=dir+'/response-archive/';
const news=read(archive+'news.json'), notices=new Map(), missing=new Set(), observed=new Set();
for(const [day,p] of Object.entries(picks)){
  const a=read(archive+day+'.json');
  if(a.day!==day || p.separate.flat().some(code=>!a.codes.includes(code))) throw Error('coverage '+day);
  for(const row of a.unknown) missing.add(row.id);
  for(const row of a.items) notices.set(day+row.code+row.id,{...row,day});
}
for(const row of [...news,...notices.values()]) observed.add(row.day+row.code);
function compare(rows){
  const events=[],other=[];
  for(const [date,code,r] of rows){
    (observed.has(date+code)?events:other).push(r);
  }
  const mean=a=>a.length?+(100*a.reduce((s,r)=>s+r,0)/a.length).toFixed(3):null;
  return {tagged:events.length,taggedMeanPct:mean(events),unmatched:other.length,unmatchedMeanPct:mean(other)};
}
const report={sessions:Object.keys(picks).length,localNews:news.length,notices:notices.size,missingDisplayIds:missing.size};
for(const window of ['trailing','trailingstress']){
  report[window]=compare(read(shortDir+'/'+window+'-r19.json').map(t=>[t[2],t[0],t.at(-1)]));
}
for(const [key,value] of Object.entries(trades))
  report[key]=compare(value.separate.map(t=>[t.entry,t.code,t.pnl/t.cost]));
fs.writeFileSync(dir+'/response-evidence.json',JSON.stringify(report,null,2));
console.log(JSON.stringify(report));
