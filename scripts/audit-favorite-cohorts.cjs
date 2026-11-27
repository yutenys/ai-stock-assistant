'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {hydrateUserState}=require('../lib/user-state-store');
const {evaluateFavoriteBatchPerformance}=require('../lib/favorite-batch-performance');
const {isTradingDay,clock}=require('../lib/trade-time');

async function audit(root,asOfDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOfDate) || isTradingDay(asOfDate) !== true) throw new Error('需要已知交易日');
  const read=async file=>JSON.parse(await fs.readFile(path.join(root,file),'utf8'));
  const optionalRead=async (file,fallback={})=>fs.readFile(path.join(root,file),'utf8').then(JSON.parse,err=>err.code==='ENOENT'?fallback:Promise.reject(err));
  const state=hydrateUserState(await read('data/user-state.json'),await optionalRead('data/user-favorite-evidence.json',{})).state;
  const rows=(state.labels || []).flatMap(label=>(label.stocks || []).map(stock=>{
    const snapshot=stock.favoriteEntrySnapshot || {};
    return {code:stock.code,name:stock.name,label:label.name,addedAt:stock.favoriteAddedAt,
      referencePrice:stock.favoriteBasePrice,referenceAdjustment:snapshot.adjustment || snapshot.quote?.adjustment || '',
      favoriteEntrySnapshot:snapshot,modelVersion:snapshot.modelVersion,attribution:snapshot.sourceType,
      favoriteEventId:snapshot.favoriteEventId,planId:snapshot.planId};
  }));
  const histories=new Map(),missing=[];
  for (const code of new Set(rows.map(row=>row.code))) {
    if (!/^\d{6}$/.test(code)) continue;
    try { histories.set(code,await read(`data/market-history/${code.slice(0,2)}/${code}.json`)); }
    catch(error) { missing.push({code,reason:error.message}); }
  }
  const windows={};
  let date=new Date(`${asOfDate}T00:00:00Z`),count=0;
  while(count<120) {
    const day=date.toISOString().slice(0,10),trading=isTradingDay(day);
    if(trading === null) throw new Error('窗口交易日历不足');
    if(trading) { count++; if(count===60 || count===120) windows[count]=day; }
    date.setUTCDate(date.getUTCDate()-1);
  }
  const result={asOfDate,missingHistories:missing,windows,all:evaluateFavoriteBatchPerformance(rows,histories,{asOfDate}),
    byWindow:Object.fromEntries(Object.entries(windows).map(([days,from])=>[days,
      evaluateFavoriteBatchPerformance(rows.filter(row=>row.addedAt && clock(row.addedAt).date>=from),histories,{asOfDate})]))};
  const output=path.join(root,'cache','favorite-audits',`${asOfDate}-${Date.now()}.json`);
  await fs.mkdir(path.dirname(output),{recursive:true});
  await fs.writeFile(output,JSON.stringify(result),{flag:'wx'});
  return {output,windows,counts:result.all.counts,sources:result.all.sourceSummaries,horizons:result.all.horizons};
}
if(require.main===module) audit(path.resolve(process.argv[2] || '.'),process.argv[3])
  .then(value=>console.log(JSON.stringify(value,null,2)),error=>{console.error(error);process.exitCode=1;});
module.exports={audit};
