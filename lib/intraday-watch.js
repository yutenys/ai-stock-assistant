'use strict';
const {clock,isTradingDay,nextTradingDay}=require('./trade-time');
const {minuteEvidence}=require('./composite-analysis');
const {completed}=require('./minute-observations');

function watchlist(quotes, sectors, now=Date.now()){
  const {date,minute}=clock(now);
  if(isTradingDay(date)!==true || minute<570 || minute>=900 || (minute>=691 && minute<780)) return [];
  const active=quotes.filter(q=>{
    const age=now-Date.parse(q.quoteObservedAt);
    return q.tradeDate===date && !q.stale && age>=0 && age<=120000 && q.amount>=1e8 &&
      q.price>0 && q.open>0 && q.low>0 && !/ST|退市/i.test(q.name);
  });
  const locked=q=>q.upperLimit>0 && q.price>=q.upperLimit-.005;
  const sealed=active.filter(q=>locked(q) && q.snapshotVolumeRatio>=1.5).sort((a,b)=>b.amount-a.amount);
  const surge=active.filter(q=>!locked(q) && q.changePct>=3 && q.snapshotVolumeRatio>=1.5)
    .sort((a,b)=>b.amount*b.snapshotVolumeRatio-a.amount*a.snapshotVolumeRatio);
  const pullback=active.filter(q=>!locked(q) && q.changePct>0 && q.low<=q.open*.99 && q.price>q.open &&
    q.price>=q.low+(q.high-q.low)*.7 && q.snapshotVolumeRatio>=1 && q.snapshotVolumeRatio<=4)
    .sort((a,b)=>b.amount-a.amount);
  const rows=new Map();
  for(let i=0;i<4;i++){
    for(const q of [pullback[i],surge[i],sealed[i]]){
      if(!q || rows.has(q.code)) continue;
      const board=sectors.find(s=>s.capitalTradeDate===date && !s.capitalStale && !s.capitalEstimated &&
        now>=Date.parse(s.capitalObservedAt) && now-Date.parse(s.capitalObservedAt)<=300000 &&
        Number.isFinite(s.mainNetInflow) && s.memberCodes?.includes(q.code));
      rows.set(q.code,{...q,board:board?.name,boardNet:board?.mainNetInflow,boardAt:board?.capitalObservedAt});
    }
  }
  return [...rows.values()];
}

function secondWave(path,flows,at,end,continuation=false){
  const net=new Map();
  for(const [time,line] of completed(flows,at)){
    const [h,m]=time.split(':').map(Number);
    net.set(h*60+m,+line.split(',')[1]);
  }
  // Three consecutive five-minute legs: turn positive, contract, reclaim.
  const p=Array.from({length:16},(_,i)=>path.get(end-15+i));
  if(p.some((bar,i)=>!bar || !net.has(end-15+i) || (i && bar[1]<p[i-1][1]))) return null;
  const [start,peak,dip,last]=[p[0],p[5],p[10],p[15]];
  const pull=dip[1]-peak[1], ratio=(last[1]-dip[1])/pull;
  if(continuation){
    if(!(net.get(end-10)>net.get(end-15) && net.get(end-5)>=net.get(end-10))) return null;
    for(let i=0;i<5;i++) if(!(net.get(end-15+i)>0)) return null;
  }else if(!(net.get(end-15)<=0)) return null;
  if(!(net.get(end-10)>0 && net.get(end)>net.get(end-5) &&
       peak[0]>start[0] && dip[0]<=peak[0]*.995 && last[0]>=peak[0] &&
       pull>0 && pull<peak[1]-start[1] && ratio>=1.5 && ratio<=4)) return null;
  for(let i=5;i<=15;i++) if(net.get(end-15+i)<=0 || p[i][0]<start[0]) return null;
  return {ratio,turnNet:net.get(end-10),finalNet:net.get(end)};
}

function assess(q,{prices,flows}={}){
  // The current minute can still change after the snapshot.
  const cutoff=new Date(Math.floor(Date.parse(q.quoteObservedAt)/60000)*60000-1).toISOString();
  const date=q.tradeDate;
  const locked=q.upperLimit>0 && q.price>=q.upperLimit-.005;
  const label=locked?'涨停跟踪':q.snapshotVolumeRatio>4?'爆量跟踪':'异动观察';
  const result={...q,label,confirmed:false};
  const {changes,flowTime}=minuteEvidence([],flows,date,cutoff);
  if(!flowTime || !Number.isFinite(changes?.[5]) ||
     Date.parse(q.quoteObservedAt)-Date.parse(date+'T'+flowTime+':00+08:00')>180000) return result;
  result.net5=changes[5];
  result.flowTime=flowTime;
  if(prices?.date!==date.replaceAll('-','') || !Array.isArray(prices.data)) return result;
  const end=clock(date+'T'+flowTime+':00+08:00').minute;
  const points=new Map();
  for(const line of prices.data){
    const [t,p,v]=String(line).split(' ');
    if(!/^\d{4}$/.test(t) || !v || !Number.isFinite(+p) || !Number.isFinite(+v) || !(+p>0) || !(+v>=0)) continue;
    const minute=Number(t.slice(0,2))*60+Number(t.slice(2));
    if(minute>=end-15 && minute<=end){
      if(points.has(minute)) return result;
      points.set(minute,[+p,+v]);
    }
  }
  if(end<580 || (end>690 && end<790)) return result;
  const path=Array.from({length:11},(_,i)=>points.get(end-10+i));
  if(path.some((p,i)=>!p || (i && p[1]<path[i-1][1]))) return result;
  const before=path[5][1]-path[0][1], after=path[10][1]-path[5][1];
  const vwap=q.amount/(100*q.volume);
  result.recovery={start:path[0][0],dip:path[5][0],end:path[10][0],before,after,vwap:Number.isFinite(vwap)?vwap:null};
  if(!locked && before>0 && after>=before && after<=4*before &&
     path[5][0]<=path[0][0]*.995 && path[10][0]>=path[0][0] && q.price>=path[0][0] &&
     vwap>=q.low-.02 && q.price>=vwap && q.snapshotVolumeRatio>=1.5 && q.snapshotVolumeRatio<=4 &&
     changes[5]>0 && q.boardNet>0){
    result.label='回踩收复 · 资金共振';
    result.confirmed=true;
    result.secondWave=secondWave(points,flows,q.quoteObservedAt,end);
    if(result.secondWave) result.label='资金转正 · 缩量承接 · 二次放量 '+result.secondWave.ratio.toFixed(2)+'倍';
  }
  return result;
}

function openingPairs(quotes,prior,valuation,bars,now=Date.now()){
  const {date,minute}=clock(now);
  if(nextTradingDay(prior)!==date || minute<565 || minute>=900) return [];
  const groups=new Map();
  for(const q of quotes){
    const stamp=clock(q.quoteObservedAt);
    const v=valuation[q.code];
    if(!v?.BOARD_NAME || v.TRADE_DATE?.slice(0,10)!==prior || q.tradeDate!==date ||
       stamp.date!==date || stamp.minute<565 || Date.parse(q.quoteObservedAt)>now || q.stale ||
       !/^(00|30|60|68)\d{4}$/.test(q.code) || /ST|退市/i.test(q.name) || !(q.prevClose>0)) continue;
    const gap=100*(q.open-q.prevClose)/q.prevClose;
    if(!(gap>=2-1e-8 && gap<=6+1e-8)) continue;
    const industry=v.BOARD_NAME;
    if(!groups.has(industry)) groups.set(industry,new Map());
    groups.get(industry).set(q.code,{code:q.code,name:q.name,open:q.open,gap,industry});
  }
  const rows=[];
  for(const group of groups.values()){
    if(group.size<2) continue;
    for(const q of group.values()){
      const bar=bars[(q.code.startsWith('6')?'sh.':'sz.')+q.code];
      const change=valuation[q.code].CHANGE_RATE;
      if(bar?.[0]===prior && +bar[7]>=3e8 && change<0 && change>-6)
        rows.push({...q,peers:group.size-1,priorAmount:+bar[7]});
    }
  }
  return rows.sort((a,b)=>b.priorAmount-a.priorAmount || a.code.localeCompare(b.code)).slice(0,8);
}

function noticeGroups(notices,prior,valuation,bars,now=Date.now()){
  const date=nextTradingDay(prior);
  if(!date || date!==clock(now).date) return [];
  let prev=Date.parse(prior+'T00:00:00Z')-86400000;
  while(isTradingDay(new Date(prev).toISOString().slice(0,10))===false) prev-=86400000;
  const start=Date.parse(new Date(prev).toISOString().slice(0,10)+'T15:00:00+08:00');
  const limit=Math.min(now,Date.parse(date+'T09:25:00+08:00'));
  const groups=new Map();
  for(const n of notices){
    const at=Date.parse(String(n.display_time).slice(0,19).replace(' ','T')+'+08:00');
    if(!(at>start && at<=limit) || !/增持.{0,10}计划|回购股份方案|重大合同|中标通知书|重大资产重组预案/.test(n.title)
       || /进展|完成|终止|届满|实施结果|减持|延期|不确定|问询|风险提示/.test(n.title)) continue;
    const code=n.codes?.[0]?.stock_code, v=valuation[code];
    if(!v?.BOARD_NAME || v.TRADE_DATE?.slice(0,10)!==prior || /ST|退市/i.test(v.SECURITY_NAME_ABBR)) continue;
    const industry=v.BOARD_NAME;
    if(!groups.has(industry)) groups.set(industry,{industry,events:[],peers:[]});
    const group=groups.get(industry);
    if(!group.events.some(e=>e.id===n.art_code))
      group.events.push({code,name:v.SECURITY_NAME_ABBR,id:n.art_code,title:n.title,at:new Date(at).toISOString()});
  }
  for(const [code,v] of Object.entries(valuation)){
    const group=groups.get(v.BOARD_NAME);
    if(!group || v.TRADE_DATE?.slice(0,10)!==prior || /ST|退市/i.test(v.SECURITY_NAME_ABBR) ||
       group.events.some(e=>e.code===code)) continue;
    const bar=bars[(code.startsWith('6')?'sh.':'sz.')+code];
    if(bar?.[0]===prior && +bar[7]>=3e8 && v.CHANGE_RATE<0 && v.CHANGE_RATE>-6)
      group.peers.push({code,name:v.SECURITY_NAME_ABBR,priorAmount:+bar[7]});
  }
  for(const group of groups.values()) group.peers.sort((a,b)=>b.priorAmount-a.priorAmount);
  return [...groups.values()].sort((a,b)=>(b.peers[0]?.priorAmount||0)-(a.peers[0]?.priorAmount||0));
}

function firstMinute(day,stock,upperLimit,{prices,flows},now=Date.now()){
  const {date,minute}=clock(now);
  if(date!==day || minute<572 || prices?.date!==day.replaceAll('-','') ||
     !Array.isArray(prices.data) || !Array.isArray(flows)) return null;
  const p=prices.data.filter(x=>x.startsWith('0931 '));
  const f=flows.filter(x=>x.startsWith(day+' 09:31,'));
  if(p.length!==1 || f.length!==1) return null;
  const [,price,volume,amount]=p[0].split(' ').map(Number);
  const raw=f[0].split(',')[1];
  if(!raw?.trim() || ![price,volume,amount,+raw].every(Number.isFinite) || !(price>0 && volume>0 && amount>0)) return null;
  const status=upperLimit>0 && price>=upperLimit-.005?'已涨停':
    price>stock.open && +raw>0?'价升净流入':'未共振';
  return {price,volume,amount,net:+raw,status,receivedAt:new Date(now).toISOString()};
}

function openingContext(row,prior,stock,sector,history){
  const valid = x=>x && Number.isFinite(x.f62) && Number.isFinite(x.f124) && clock(x.f124*1000).date===prior;
  const stockNet=valid(stock) && stock.f12===row.code ? stock.f62 : null;
  const boardNet=valid(sector) && sector.f14===row.industry ? sector.f62 : null;
  const direction=stockNet===null || boardNet===null?'前日资金待核':
    stockNet>0 && boardNet>0?'前日双流入':stockNet<0 && boardNet<0?'前日双流出':'前日不同向';
  const volumes=[];
  let expected=prior;
  for(const day of [...(history || [])].sort((a,b)=>String(b.date).localeCompare(String(a.date)))){
    if(day.date>prior.replaceAll('-','')) continue;
    if(day.date!==expected.replaceAll('-','') || !Array.isArray(day.data)) break;
    const bars=day.data.filter(line=>line.startsWith('0931 '));
    if(bars.length!==1) break;
    const v=Number(bars[0].split(' ')[2]);
    if(!Number.isFinite(v) || v<=0) break;
    volumes.push(v);
    if(volumes.length===4) break;
    do {
      expected=new Date(Date.parse(expected)-86400000).toISOString().slice(0,10);
    } while(isTradingDay(expected)===false);
    if(isTradingDay(expected)!==true) break;
  }
  volumes.sort((a,b)=>a-b);
  const ratio=row.first && volumes.length===4 ? 2*row.first.volume/(volumes[1]+volumes[2]) : null;
  const confirmed=row.first?.status==='价升净流入' && ratio>=1.5 && ratio<=4 && stockNet!==null && boardNet!==null;
  const signal=confirmed && stockNet<0 && boardNet<0?'个股资金转正':
    confirmed && stockNet>0 && boardNet>0?'个股流入延续':null;
  return {stockNet,boardNet,direction,ratio,signal};
}

async function priorBreadth(prior,load){
  const days=[];
  for(let date=prior;days.length<3 && isTradingDay(date)===true;){
    let total=0,up=0;
    for(const [code,v] of Object.entries(await load(date))){
      if(!/^(00|30|60|68)\d{4}$/.test(code) || v.TRADE_DATE?.slice(0,10)!==date || !Number.isFinite(v.CHANGE_RATE)) continue;
      total++;
      if(v.CHANGE_RATE>0) up++;
    }
    days.push({date,total,up});
    do {
      date=new Date(Date.parse(date)-86400000).toISOString().slice(0,10);
    } while(isTradingDay(date)===false);
  }
  const complete=days.length===3 && days.every(d=>d.total>=3000);
  return {days,washout:complete?days.some(d=>d.up/d.total<.2):null};
}

module.exports={watchlist,assess,openingPairs,noticeGroups,firstMinute,openingContext,priorBreadth,secondWave};
