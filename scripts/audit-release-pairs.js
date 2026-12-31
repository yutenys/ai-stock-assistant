'use strict';
// Two matching public timestamps establish an upper bound, not a first-release time.
const fs=require('node:fs');
const {eventKind}=require('../lib/overnight-study');
const {nextTradingDay}=require('../lib/trade-time');
const root='cache/overnight-history/';
const read=f=>JSON.parse(fs.readFileSync(f,'utf8'));

function matchNotice(n,details,prior,date){
  const code=n.codes?.[0]?.stock_code;
  const title=n.title.replace(/^[^:：]+[:：]/,'');
  const kind=eventKind(title);
  if(!code || !kind || kind==='风险' || !n.art_code ||
     !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(:\d{3})?$/.test(n.display_time)) return null;
  const start=Date.parse(prior+'T15:00:00+08:00'),cutoff=Date.parse(date+'T09:25:00+08:00');
  const east=Date.parse(n.display_time.replace(' ','T').replace(/:(\d{3})$/,'.$1')+'+08:00');
  if(!(east>start && east<=cutoff)) return null;
  const matches=details.filter(x=>x.code===code && x.title===title &&
    x.announcementTime>start && x.announcementTime<=cutoff);
  if(matches.length!==1) return null;
  const {announcementTime:cninfo,id}=matches[0];
  return {date,code,kind,id,article:n.art_code,east,cninfo,knownBy:Math.max(east,cninfo)};
}

function audit(){
  const details=fs.readdirSync(root+'times').filter(f=>f.endsWith('.json')).map(f=>read(root+'times/'+f));
  const out=[];
  let days=0;
  for(const date of fs.readdirSync(root).filter(d=>/^\d{4}-\d\d-\d\d$/.test(d))){
    const dir=root+date+'/';
    if(!fs.existsSync(dir+'notices.json')) continue;
    const {prior,list,total}=read(dir+'notices.json');
    if(nextTradingDay(prior)!==date || new Set(list.map(n=>n.art_code).filter(Boolean)).size!==total) continue;
    days++;
    const pairs=fs.existsSync(dir+'paired-history.json')?read(dir+'paired-history.json'):[];
    const close=fs.existsSync(dir+'closing-pairs.json')?read(dir+'closing-pairs.json').results:[];
    const ledger='data/minute-funds/'+date+'/audit.json';
    const checked=fs.existsSync(ledger)?read(ledger).funds:[];
    for(const n of list){
      const hit=matchNotice(n,details,prior,date);
      if(!hit) continue;
      const pair=pairs.find(x=>x.code===hit.code);
      hit.complete=pair?.matched===240 && !pair.missingTurnover;
      hit.reconciled=hit.complete && (checked.some(x=>x.code===hit.code && x.lastMatches && x.semantics==='cumulative-supported') ||
        close.some(x=>x.code===hit.code && x.review && x.daily===x.last));
      out.push(hit);
    }
  }
  const summary={days,matched:out.length,complete:out.filter(x=>x.complete).length,
    reconciled:out.filter(x=>x.reconciled).length,implemented:out.filter(x=>x.reconciled && x.kind==='首次回购').length};
  const file=root+'release-pairs-'+Date.now()+'.json';
  fs.writeFileSync(file,JSON.stringify({summary,rows:out},null,2),{flag:'wx'});
  console.log(file,summary);
}
if(require.main===module) audit();
module.exports={matchNotice};
