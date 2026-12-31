const fs = require('node:fs/promises');
const path = require('node:path');
const {clock,isTradingDay,nextTradingDay} = require('./trade-time');

// First non-empty published list per day; both arms see exactly the same candidates.
async function freeze(root,date,rows,at=Date.now()) {
  if(clock(at).date!==date || !isTradingDay(date) || !rows?.length) return;
  const pool=rows.filter(r=>/^\d{6}$/.test(r.code) && r.tradeDate===date && r.dragonCore?.state==='matched');
  if(!pool.length) return;
  const old=[...pool].sort((a,b)=>Number(!!a.dragonCore.competitionSlot)-Number(!!b.dragonCore.competitionSlot)
    || (b.amount||0)-(a.amount||0) || a.code.localeCompare(b.code));
  const dir=path.join(root,'data','dragon-paper-v1');
  await fs.mkdir(dir,{recursive:true});
  const file=path.join(dir,date+'.json'), tmp=file+'.'+require('node:crypto').randomUUID();
  await fs.writeFile(tmp,JSON.stringify({date,at,baseline:old[0].code,challenger:pool[0].code,
    candidates:pool.map(r=>({code:r.code,amount:r.amount,signal:r.dragonCore}))}));
  try { await fs.link(tmp,file); } catch(e){ if(e.code!=='EEXIST') throw e; }
  finally { await fs.unlink(tmp); }
}

function settle(date,history,asOf) {
  const buy=nextTradingDay(date),sell=buy && nextTradingDay(buy);
  if(!sell || sell>asOf) return {status:'pending'};
  if(history?.adjustment!=='none') return {status:'missing'};
  const bars=history.bars || [];
  const at=d=>bars.find(b=>b.date===d && b.isFinal===true);
  const a=at(buy),b=at(sell);
  if(!a || !(a.open>0 && a.low>0 && a.volume>0)) return {status:'missing'};
  // Conservative execution model: require trades below the buy open and above the sell open.
  if(a.low>=a.open) return {status:'no-entry'};
  if(!b || !(b.open>0 && b.volume>0)) return {status:'missing'};
  const prior=bars[bars.indexOf(b)-1];
  const limitPct=/^(30[01]|68[89])/.test(history.code)?20:/^(920|8|4)/.test(history.code)?30:10;
  const lower=b.lowerLimit>0 ? Math.round(b.lowerLimit*100)
    : prior?.isFinal && prior.close>0 ? Math.round(Math.round(prior.close*100)*(100-limitPct)/100) : null;
  if(lower===null || Math.round(b.open*100)<=lower) return {status:'exit-unconfirmed'};
  return {status:'simulated',buy,sell,entry:a.open,exit:b.open,netPct:100*(b.open*0.999/(a.open*1.001)-1)};
}
module.exports={freeze,settle};
