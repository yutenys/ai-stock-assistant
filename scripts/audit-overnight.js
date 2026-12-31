'use strict';
// Evidence coverage only. A confirmed observation is not a trade.
const fs=require('node:fs');
const path=require('node:path');
const {restore,eligibility,confirm,confirmPullback,gradeEvents,firstRecovery,retest}=require('../lib/overnight-study');
const {clock}=require('../lib/trade-time');

function entryEvidence(record,row,observations){
  const at=Date.parse(row.hit.observedAt);
  const {date}=clock(at);
  if(date!==record.date) return null;
  const bars=new Map(),flows=new Map();
  const sorted=observations.filter(r=>r.tradeDate===date && r.code===row.code)
    .sort((a,b)=>Date.parse(a.receivedAt)-Date.parse(b.receivedAt));
  function apply(r){
    for(const bar of r.bars||[]) bars.set(bar.slice(0,4),bar);
    for(const f of r.rows) flows.set(f.slice(0,16),f);
  }
  for(const r of sorted) if(Date.parse(r.receivedAt)<=at) apply(r);
  const data=()=>({prices:{date:date.replaceAll('-',''),data:[...bars.values()]},flows:[...flows.values()]});
  const hit=confirm(record,row,data(),at);
  if(!hit || hit.price!==row.hit.price || hit.finalNet!==row.hit.finalNet) return null;
  return laterFill(sorted,at,bars,hit);
}

function laterFill(sorted,at,bars,hit){
  const {date,minute}=clock(at),next=minute+2;
  if((minute<780 && next>690)||next>=897) return null;
  const cutoff=Date.parse(date+'T00:00:00+08:00')+(next+2)*60000;
  const time=t=>String(Math.floor(t/60)).padStart(2,'0')+String(t%60).padStart(2,'0');
  for(const r of sorted){
    const received=Date.parse(r.receivedAt);
    if(!(received>at && received<cutoff)) continue;
    for(const bar of r.bars||[]) bars.set(bar.slice(0,4),bar);
    const before=bars.get(time(next-1)),after=bars.get(time(next));
    if(!before || !after || clock(received).minute<=next) continue;
    const price=Number(after.split(' ')[1]);
    const shares=(Number(after.split(' ')[2])-Number(before.split(' ')[2]))*(hit.code.startsWith('688')?1:100);
    if(!(price>0 && shares>0 && Number.isFinite(price+shares))) return null;
    return {code:hit.code,date,signalAt:hit.observedAt,limit:hit.price,minute:time(next),price,shares};
  }
  return null;
}

function stageEvidence(date,code,observations,bid,slip,qty){
  const rows=observations.filter(r=>r.tradeDate===date && r.code===code && clock(Date.parse(r.receivedAt)).date===date)
    .sort((a,b)=>Date.parse(a.receivedAt)-Date.parse(b.receivedAt));
  const bars=new Map(),flows=new Map();
  const unit=code.startsWith('688')?1:100;
  let firstTouch=Infinity;
  for(const r of rows){
    const at=Date.parse(r.receivedAt),end=clock(at).minute-1;
    for(const line of r.bars||[]){
      const [t,p,v]=line.split(' '),m=60*Number(t.slice(0,2))+Number(t.slice(2));
      if(m>end) continue;
      const prev=bars.get(String(Math.floor((m-1)/60)).padStart(2,'0')+String((m-1)%60).padStart(2,'0'));
      if(prev && ((m>571&&m<=690)||(m>781&&m<897)) && +p>0 && +p*(1+slip)<bid-.005 &&
         (+v-Number(prev.split(' ')[2]))*unit>=100*qty && end===m) firstTouch=Math.min(firstTouch,m);
      bars.set(t,line);
    }
    for(const f of r.rows) flows.set(f.slice(0,16),f);
    if(firstTouch>end-2) continue;
    const hit=confirmPullback(code,{date:date.replaceAll('-',''),data:[...bars.values()]},[...flows.values()],at);
    if(hit) return laterFill(rows,at,bars,hit);
  }
  return null;
}

// Shadow only: six completed minutes, with the last two reclaiming VWAP.
function shallowStudy(row,bars,flows,at,stages){
  const {date,minute}=clock(at);
  if(!((minute>=577 && minute<=686)||(minute>=787 && minute<892)) || !(row.prevClose>0)) return null;
  const unit=row.code.startsWith('688')?1:100;
  const points=[];
  for(let m=minute-6;m<minute;m++){
    const time=String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
    const bar=bars.get(time.replace(':','')),flow=flows.get(date+' '+time);
    if(!bar || !flow || !flow.split(',')[1]?.trim()) return null;
    const [,p,v,a]=bar.split(' ').map(Number),net=Number(flow.split(',')[1]);
    if(![p,v,a].every(x=>Number.isFinite(x)&&x>0) || !Number.isFinite(net)) return null;
    if(points.length && (v<=points.at(-1).v || a<=points.at(-1).a)) return null;
    points.push({p,v,a,avg:a/(v*unit),net});
  }
  stages.window=true;
  const [a,b,c,d,e,f]=points;
  if(!(a.p>=a.avg && Math.min(b.p,c.p)<Math.min(b.avg,c.avg) &&
       Math.min(b.p,c.p)>row.prevClose*.99 && d.p>=Math.min(b.p,c.p))) return null;
  stages.shallow=true;
  if(!(e.p>=e.avg && f.p>=f.avg && f.p>=e.p && f.p<=row.prevClose*1.02)) return null;
  stages.reclaim=true;
  if(!(d.v-c.v<(c.v-a.v)/2 && (f.v-d.v)/2>d.v-c.v)) return null;
  stages.volume=true;
  if(!(f.net>0 && f.net>e.net && e.net>d.net && f.net>a.net)) return null;
  stages.flow=true;
  return {code:row.code,bid:Math.min(b.p,c.p),price:f.p,finalNet:f.net,observedAt:new Date(at).toISOString()};
}

function replayGraded(date,row,observations,stages=null){
  const bars=new Map(),flows=new Map();
  const state={...row,recovery:null,retest:null};
  const sorted=observations.filter(r=>r.tradeDate===date && r.code===row.code && clock(Date.parse(r.receivedAt)).date===date)
    .sort((a,b)=>Date.parse(a.receivedAt)-Date.parse(b.receivedAt));
  for(const r of sorted){
    const at=Date.parse(r.receivedAt);
    for(const line of r.bars||[]) bars.set(line.slice(0,4),line);
    for(const line of r.rows) flows.set(line.slice(0,16),line);
    const data={prices:{date:date.replaceAll('-',''),data:[...bars.values()]},flows:[...flows.values()]};
    if(!state.recovery) state.recovery=stages?shallowStudy(row,bars,flows,at,stages):firstRecovery(row.code,row.prevClose,data,at);
    const check=retest(state,data,at);
    if(!check) continue;
    if(!check.status.startsWith('二次')) return {status:check.status};
    return {status:check.status,at,code:row.code,order:laterFill(sorted,at,bars,state.recovery)};
  }
  return {status:state.recovery?'待复核':sorted.length?'未确认':'缺分钟'};
}

async function audit(folder){
  const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
  const tapeOnly=/^\d{4}-\d\d-\d\d$/.test(folder);
  const asof=tapeOnly?folder:read(path.join(folder,'lock.json')).asof;
  const stats=tapeOnly?null:read(path.join(folder,'stats.json'));
  const days=new Set(fs.readFileSync('cache/multiyear/all-1-absorb-nav.csv','utf8')
    .trim().split(/\r?\n/).slice(1).map(line=>line.split(',')[0]));
  for(const d of fs.readdirSync('cache/cycle-updates')){
    const file=path.join('cache/cycle-updates',d,'snapshot.json');
    if(/^\d{4}-\d\d-\d\d$/.test(d) && d<=asof && fs.existsSync(file) && read(file).index[0]===d) days.add(d);
  }
  const dates=[...days].filter(d=>d<=asof).sort();
  const live=process.argv.includes('--graded') && asof===clock().date && !days.has(asof);
  if(!live && dates.at(-1)!==asof) throw Error('calendar mismatch');
  const root='data/opening-study';
  const notices=new Set(fs.readdirSync(root).filter(f=>f.endsWith('-notices.jsonl')).map(f=>f.slice(0,10)));
  const minutes=new Set(fs.readdirSync('data/minute-funds').filter(d=>
    fs.existsSync(path.join('data/minute-funds',d,'observations'))));
  const frozen=new Map();
  for(const date of notices){
    const r=await restore(root,date);
    if(r) frozen.set(date,r);
  }
  const results=[];
  const orders={};
  if(process.argv.includes('--graded')){
    const history=[];
    for(const [date,r] of [...frozen].sort(([a],[b])=>a.localeCompare(b))){
      if(date>asof) continue;
      const dir=path.join('cache/cycle-updates',r.prior);
      const cached=name=>fs.existsSync(path.join(dir,name))?read(path.join(dir,name)):{};
      gradeEvents(r,history.slice(-5),cached('stocks-east.json'),cached('snapshot.json').bars);
      history.push(r);
      const hits=[],diagnostics=[];
      for(const row of r.overnight){
        const file=path.join('data/minute-funds',date,'observations',row.code+'.jsonl');
        const records=[file,path.join('cache/overnight-history',date,'resonance/forward',file)]
          .filter(f=>fs.existsSync(f)).flatMap(f=>fs.readFileSync(f,'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse));
        const eligible=row.status==='待承接';
        const reasons=[];
        if(row.risk) reasons.push('风险');
        if(row.grade!=='已实施') reasons.push(row.grade);
        if(!row.breadth.wide) reasons.push(row.breadth.wide===null?'同行不足':'未扩散');
        if(!row.paired) reasons.push('资金未确认');
        if(!(row.amount>=3e8)) reasons.push('成交额不足');
        // Counterfactuals explain attrition only. Never pass their orders to the account.
        const hit=replayGraded(date,eligible?row:{...row,status:'待承接',breadth:{wide:true}},records);
        const stages={};
        const study=replayGraded(date,{...row,status:'待承接',breadth:{wide:true}},records,stages);
        if(eligible) hits.push(hit);
        diagnostics.push({code:row.code,eligible,reasons,records:records.length,status:hit.status,stages,shadow:study,
          cross:!!hit.order && hit.order.price*1.002<Math.floor(hit.order.limit*100+.0001)/100-.005});
      }
      const first=hits.filter(h=>h.at).sort((a,b)=>a.at-b.at||a.code.localeCompare(b.code))[0];
      if(first?.order && days.has(date)) orders[date]=first.order;
      results.push({date,total:r.overnight.length,implemented:r.overnight.filter(x=>x.grade==='已实施').length,
        eligible:hits.length,hits,diagnostics});
    }
    console.log(JSON.stringify({asof,orders,results}));
    return;
  }
  for(const [date,r] of frozen){
    if(!days.has(date)||date>asof) continue;
    const row=r.overnight.filter(x=>eligibility(r,x)==='待承接' && x.hit?.code===x.code)
      .sort((a,b)=>Date.parse(a.hit.observedAt)-Date.parse(b.hit.observedAt)||a.code.localeCompare(b.code))[0];
    if(!row) continue;
    const file=path.join('data/minute-funds',date,'observations',row.code+'.jsonl');
    if(!fs.existsSync(file)) continue;
    const fill=entryEvidence(r,row,fs.readFileSync(file,'utf8').trim().split('\n').map(line=>JSON.parse(line)));
    if(fill) orders[date]={...fill,kinds:row.events.map(e=>e.kind)};
  }
  if(tapeOnly){
    const eligible=Object.fromEntries([...frozen].filter(([date])=>days.has(date)&&date<=asof)
      .map(([date,r])=>[date,r.overnight.filter(row=>eligibility(r,row)==='待承接').map(row=>row.code)]));
    console.log(JSON.stringify({asof,orders,eligible,days:dates.length,finalDays:dates.filter(d=>frozen.has(d)),
      pairedDays:dates.filter(d=>minutes.has(d)&&frozen.has(d))}));
    return;
  }
  for(const window of Object.keys(stats.shallow)){
    const subset=dates.filter(d=>window.startsWith('test')?d>='2025-01-01':
      window.startsWith('trailing')?d>String(+asof.slice(0,4)-2)+asof.slice(4):true);
    const overlap=subset.filter(d=>minutes.has(d)&&frozen.has(d));
    const hits=overlap.flatMap(d=>{
      const r=frozen.get(d);
      return r.overnight.filter(row=>eligibility(r,row)==='待承接' && row.hit?.code===row.code &&
        clock(row.hit.observedAt).date===d &&
        fs.existsSync(path.join('data/minute-funds',d,'observations',row.code+'.jsonl')));
    });
    for(const model of stats.holdQueue?['washHold','holdQueue']:['relCost','gapRepair']){
      const ledger=read(path.join(folder,window+'-fills.json')).filter(r=>r.model===model);
      const {netPct,winPct,entryDays,entries,drawdownPct,closed}=stats[model][window];
      if(ledger.length!==closed || ledger.some(r=>!days.has(r.entry))) throw Error('ledger mismatch');
      results.push({model,window,days:subset.length,noticeDays:subset.filter(d=>notices.has(d)).length,
        minuteDays:subset.filter(d=>minutes.has(d)).length,finalAndMinuteDays:overlap.length,
        hits:hits.length,baseline:{netPct,winPct,entryDays,entries,drawdownPct},eventReturn:null});
    }
  }
  console.log(JSON.stringify({asof,orders,results},null,2));
}
if(require.main===module){
  if(process.argv[2]==='--stage'){
    const [date,code,bid,slip,qty]=process.argv.slice(3);
    const rows=fs.readFileSync(path.join('data/minute-funds',date,'observations',code+'.jsonl'),'utf8')
      .trim().split('\n').map(line=>JSON.parse(line));
    console.log(JSON.stringify(stageEvidence(date,code,rows,+bid,+slip,+qty)));
  }else audit(process.argv[2]);
}
module.exports={entryEvidence,stageEvidence,replayGraded};
