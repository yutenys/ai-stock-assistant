// Offline close-of-day reconstruction, never a forward ledger or a live-slot replay.
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {settle}=require('../lib/dragon-paper');
const root=path.join(__dirname,'..'), toolkit=path.join(root,'cache/claw-local-20261208');
const data=file=>JSON.parse(fs.readFileSync(file));
const names=new Map(data(path.join(toolkit,'data/_codes.json')).map(s=>[s.code,s.name]));
const pools=data(path.join(toolkit,'data/pool_cache_20261207.json')).pool;
const clusters=JSON.parse(execFileSync('python',['-X','utf8','-c',
  "import sys,json;sys.path.insert(0,'bin');import camp_scan as c;print(json.dumps({d:c.assign_clusters(s,{}) for d,s in c.load_pool_cache().items()}))"],{cwd:toolkit}));
const start='2025-01-01',previousStart='2025-12-08',end='2026-12-07',histRoot=path.join(root,'data/market-history');
const coverage={};
const events=[],pairs=[];let files=0,usable=0;
for(const group of fs.readdirSync(histRoot)){
  for(const file of fs.readdirSync(path.join(histRoot,group)).filter(f=>/^\d{6}\.json$/.test(f))){
    files++;
    const h=data(path.join(histRoot,group,file)),code=h.code,name=names.get(code);
    if(h.adjustment!=='none'||!name||/ST|退|^[NC]/i.test(name))continue;
    usable++;
    const pct=/^(30[01]|68[89])/.test(code)?20:/^(920|8|4)/.test(code)?30:10;
    let streak=0;
    for(let i=1;i<h.bars.length;i++){
      const b=h.bars[i],prev=h.bars[i-1],date=b.date;
      if(date>end)break;
      if(date>=start && b.isFinal===true && i>=6) coverage[date]=(coverage[date]||0)+1;
      const upper=b.upperLimit>0?Math.round(b.upperLimit*100):Math.round(Math.round(prev.close*100)*(100+pct)/100);
      streak=b.isFinal===true && b.volume>0 && Math.round(b.close*100)===upper?streak+1:0;
      if(date<start||streak<4||i<6||!(b.low>0&&b.low<b.close))continue;
      const volumes=h.bars.slice(i-6,i-1).map(x=>x.volume);
      if(!volumes.every(v=>v>0))continue;
      const ratio=5*prev.volume/volumes.reduce((a,v)=>a+v,0);
      if(!(ratio>=1.5&&ratio<=4))continue;
      const p=pools[date]?.[code];
      const members=Object.values(clusters[date]||{}).find(c=>c.includes(code))||[];
      const highest=members.length>=3 && members.every(c=>c===code||pools[date][c].lbc<p?.lbc);
      const rank=p?.lbc>=4 && p.zbc>=1 ? (highest?2:1):0;
      events.push({date,code,name,rank,amount:p?.amount??null,competition:!!(p && members.some(c=>c!==code && pools[date][c].lbc>=p.lbc)),...settle(date,h,end)});
    }
  }
}
for(const date of Object.keys(pools).sort()){
  const rows=events.filter(e=>e.date===date && e.amount>0);
  const cmp=(a,b)=>b.amount-a.amount||a.code.localeCompare(b.code);
  const old=rows.slice().sort((a,b)=>a.competition-b.competition||cmp(a,b))[0];
  const fresh=rows.slice().sort((a,b)=>a.competition-b.competition||b.rank-a.rank||cmp(a,b))[0];
  pairs.push({date,count:rows.length,old,fresh});
}
const filled=events.filter(e=>e.status==='simulated'),returns=filled.map(e=>e.netPct).sort((a,b)=>a-b);
const n=returns.length;
function period(rows){
  const filled=rows.filter(r=>r.status==='simulated'), net=filled.map(r=>r.netPct);
  return {signals:rows.length,filled:net.length,positive:net.filter(v=>v>0).length,
    mean:net.length?net.reduce((a,b)=>a+b,0)/net.length:null};
}
const summary={start,end,files,usable,eventDays:new Set(events.map(e=>e.date)).size,events:events.length,
 coverageStart:Object.keys(coverage).sort()[0],coveredDates:Object.keys(coverage).length,
 earlier:period(events.filter(r=>r.date<previousStart)),previous:period(events.filter(r=>r.date>=previousStart)),
 statuses:events.reduce((m,e)=>(m[e.status]=(m[e.status]||0)+1,m),{}),positive:returns.filter(r=>r>0).length,
 mean:n?returns.reduce((a,b)=>a+b,0)/n:null,median:n?(returns[(n-1)>>1]+returns[n>>1])/2:null,min:returns[0],max:returns.at(-1),pairs};
const dest=path.join(root,'data','dragon-history-extended.json');
fs.writeFileSync(dest,JSON.stringify({summary,coverage,events},null,2));console.log(JSON.stringify({...summary,pairs:pairs.map(p=>[p.date,p.count,p.old?.code,p.fresh?.code])},null,2));
