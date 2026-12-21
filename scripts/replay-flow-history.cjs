'use strict';
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const crypto = require('node:crypto');
const {clock,nextTradingDay,isTradingDay} = require('../lib/trade-time');

// Historical ledger snapshots lack a separate member observation timestamp.
// Never use these retrospective labels for prospective validation.
function classify(input,episode) {
  const s=input?.sector, m=s?.participation?.capitalConcentration, r=s?.rotationIntraday;
  const day=episode.tradeDate, cutoff=Date.parse(input?.cutoffAt);
  if (!s || input.tradeDate!==day || clock(input.cutoffAt).date!==day ||
      !(cutoff<=Date.parse(episode.publishedAt)) || s.tradeDate!==day || clock(s.observedAt).date!==day ||
      !(Date.parse(s.observedAt)<=cutoff) || s.stale!==false || s.estimated!==false ||
      s.capitalIndependent===false || !m?.available || m.tradeDate!==day || !(m.coverage>=.6) ||
      !Number.isFinite(m.topPositiveInflow) || m.topPositiveInflow<=0 ||
      !Number.isFinite(r?.currentMainNetInflow) || !r.available || typeof r.retreating!=='boolean') return null;
  return {pass:r.currentMainNetInflow>m.topPositiveInflow&&!r.retreating,
    comparable:Number.isFinite(r.flowDelta),retreat:r.retreating,
    exLeader:r.currentMainNetInflow-m.topPositiveInflow};
}

const mean=a=>a.length?a.reduce((s,n)=>s+n,0)/a.length:null;
const round=x=>Number.isFinite(x)?+x.toFixed(3):null;
function stats(values) {
  const sorted=[...values].sort((a,b)=>a-b);
  return {n:values.length,winPct:round(mean(values.map(x=>x>0?100:0))),meanPct:round(mean(values)),
    worstPct:round(sorted[0]),withoutBest:round(mean(sorted.slice(0,-1)))};
}
function compare(rows,horizon) {
  const groups=new Map(), baseline=[],kept=[],rejected=[];
  for(const row of rows){
    const value=row.returns[horizon];
    if(!Number.isFinite(value))continue;
    baseline.push(value);
    (row.pass?kept:rejected).push(value);
    if(!groups.has(row.date))groups.set(row.date,[]);
    groups.get(row.date).push(row);
  }
  const base=[],filtered=[],cash=[],mixed=[];
  for(const group of groups.values()){
    const day=mean(group.map(x=>x.returns[horizon]));
    const pass=group.filter(x=>x.pass).map(x=>x.returns[horizon]);
    base.push(day);
    filtered.push(mean(pass)??0);
    cash.push(pass.reduce((s,n)=>s+n,0)/group.length);
    if(pass.length&&pass.length<group.length)mixed.push(mean(pass)-day);
  }
  return {baseline:stats(baseline),kept:stats(kept),rejected:stats(rejected),days:groups.size,
    dailyBase:round(mean(base)),dailyFiltered:round(mean(filtered)),dailyFixedSlots:round(mean(cash)),mixedDayDelta:stats(mixed)};
}
async function run(date){
  if(isTradingDay(date)!==true)throw Error('Supply report date YYYY-MM-DD');
  const root=path.join('data','reports',date);
  const index=JSON.parse(fs.readFileSync('data/reports/index.json')).reports.find(x=>x.tradeDate===date);
  const review=JSON.parse(fs.readFileSync(path.join(root,index.jsonFile))).publishedOutcomes;
  const batches=new Map(),rows=[];
  let total=0,eligible=0,matched=0,verified=0;
  for(const chunk of review.episodeChunks){
    const buf=fs.readFileSync(path.join(root,chunk.file));
    if(crypto.createHash('sha256').update(buf).digest('hex')!==chunk.sha256)throw Error('Report chunk mismatch');
    for(const line of buf.toString().trim().split('\n')){
      const e=JSON.parse(line);total++;
      if(e.execution?.verified)verified++;
      if(e.nextOpenProxy?.status!=='executable'||e.nextOpenProxy.entryDate!==nextTradingDay(e.tradeDate))continue;
      eligible++;
      if(!batches.has(e.tradeDate))batches.set(e.tradeDate,new Map());
      const daily=batches.get(e.tradeDate);
      if(!daily.has(e.batchId))daily.set(e.batchId,[]);
      daily.get(e.batchId).push({code:e.code,tradeDate:e.tradeDate,publishedAt:e.publishedAt,track:e.track,signalId:e.signalId,proxy:e.nextOpenProxy});
    }
  }
  if(total!==review.counts.episodes)throw Error('Incomplete episode set');
  for(const [day,daily] of batches){
    const input=fs.createReadStream(path.join('data','recommendation-ledger','daily',day+'.jsonl'));
    for await(const line of readline.createInterface({input,crlfDelay:Infinity})){
      if(!line.trim())continue;
      const batch=JSON.parse(line);
      if(batch.tradeDate!==day||!daily.has(batch.batchId))continue;
      for(const e of daily.get(batch.batchId)){
        const list=e.track==='A'?batch.recommendations:batch.momentumRecommendations;
        const item=list?.find(x=>x.code===e.code&&x.signalId===e.signalId);
        if(!item||batch.publishedAt!==e.publishedAt)continue;
        matched++;
        const signal=classify(item.shadowDecisionInput,e);
        if(!signal)continue;
        const returns={};
        for(const [h,o] of Object.entries(e.proxy.observations)){
          if(o.status==='observed'&&o.date>=e.proxy.earliestSellDate&&o.date<=date&&Number.isFinite(o.returnPct))
            returns[h]=100*((1+o.returnPct/100)*.999/1.001-1);
        }
        rows.push({code:e.code,date:day,track:e.track,...signal,returns});
      }
      daily.delete(batch.batchId);
      if(!daily.size)break;
    }
  }
  const results={};
  for(const [name,set] of Object.entries({all:rows,A:rows.filter(r=>r.track==='A'),B:rows.filter(r=>r.track==='B'),
    comparable:rows.filter(r=>r.comparable)})){
    results[name]=Object.fromEntries([1,3,5,10,20,60].map(h=>[h,compare(set,h)]));
  }
  const summary={date,total,verified,eligible,matched,classified:rows.length,unknown:eligible-rows.length,
    retrospectiveOnly:true,entryAndExitBpsEach:10};
  fs.writeFileSync('cache/r2-replay-'+date+'.json',JSON.stringify({summary,results,rows},null,2));
  console.log(summary,results.all[1]);
}
if(require.main===module)run(process.argv[2]).catch(e=>{console.error(e);process.exitCode=1;});
module.exports={classify,compare};
