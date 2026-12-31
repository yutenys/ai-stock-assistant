'use strict';
const {clock,nextTradingDay}=require('./trade-time');

function eventKind(title){
  if(/终止上市|退市风险|风险提示|减持|立案调查|终止.*(回购|增持)|取消.*(回购|增持)/.test(title)) return '风险';
  if(/逆回购|注销|限制性股票|激励|债券|可转债|股权激励|延期|更正|调整|法律意见|问询|质押|未实施|未增持|未回购/.test(title)) return null;
  if(/首次回购.*股份/.test(title)) return '首次回购';
  if(/进展|结果|完成|届满|实施完毕/.test(title)) return null;
  if(/回购.*(方案|报告书)/.test(title)) return '回购方案';
  if(/增持.*计划/.test(title)) return '增持计划';
  return null;
}

function review(row){
  const has=kind=>row.events.some(e=>e.kind===kind);
  if(row.risk) return '风险冲突，停止跟踪';
  if(has('首次回购')) return '已披露实施，不代表持续买入；核对后续进度';
  if(has('回购方案') || has('增持计划')) return '计划不等于实施，核对首次成交公告';
  if(has('涨价报道')) return '行业报价不等于公司成交价，核对公司确认及订单';
  if(has('预算报道')) return '预算不等于收入，核对招标结果及公司订单';
  return '政策不等于业绩，核对实施细则及订单';
}

function sectorMedians(prior,valuation,bars){
  const groups=new Map();
  for(const [code,v] of Object.entries(valuation)){
    const name=v.BOARD_NAME,b=bars[(code.startsWith('6')?'sh.':'sz.')+code];
    if(!name || v.TRADE_DATE?.slice(0,10)!==prior || b?.[0]!==prior || !(b[6]>0 && b[4]>0 && b[5]>0)) continue;
    if(!groups.has(name)) groups.set(name,[]);
    groups.get(name).push((b[4]/b[5]-1)*100);
  }
  return [...groups].filter(([,a])=>a.length>=5).map(([name,a])=>{
    a.sort((x,y)=>x-y);
    return {name,count:a.length,median:(a[(a.length-1)>>1]+a[a.length>>1])/2};
  }).sort((a,b)=>b.median-a.median).slice(0,3);
}

function overnight(notices,news,prior,valuation,bars,stocks,sectors,observedAt,leads=[],riskCodes=[]){
  const date=nextTradingDay(prior);
  if(!date || clock(observedAt).date!==date) return [];
  const start=Date.parse(prior+'T15:00:00+08:00');
  const cutoff=Date.parse(date+'T09:25:00+08:00');
  const byCode=new Map(),risks=new Set(),policies=new Map();
  function validTime(raw){
    const text=String(raw).replace(' ','T').replace(/(T\d\d:\d\d:\d\d):(\d+)$/,'$1.$2');
    if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.test(text)) return false;
    const t=Date.parse(/Z$|[+-]\d\d:\d\d$/.test(text)?text:text+'+08:00');
    return t>start && t<=Math.min(cutoff,Date.parse(observedAt));
  }
  const validFlow=r=>r && Number.isFinite(r.f62) && Number.isFinite(r.f124) && clock(r.f124*1000).date===prior;
  const boards=Object.values(sectors).filter(validFlow);
  function add(code,kind,title,id,at){
    const v=valuation[code],stock=stocks[code];
    if(!/^(00|30|60|68)\d{4}$/.test(code) || !v?.BOARD_NAME || v.TRADE_DATE?.slice(0,10)!==prior ||
       /ST|退市/i.test(v.SECURITY_NAME_ABBR)) return;
    const bar=bars[(code.startsWith('6')?'sh.':'sz.')+code];
    const amount=bar?.[0]===prior?Number(bar[7]):0;
    const stockNet=validFlow(stock) && stock.f12===code?stock.f62:null;
    const matches=boards.filter(b=>b.f14===stock?.f100);
    const sectorNet=matches.length===1?matches[0].f62:null;
    const row=byCode.get(code) || {code,name:v.SECURITY_NAME_ABBR,industry:v.BOARD_NAME,
      flowIndustry:stock?.f100,amount,stockNet,sectorNet,prevClose:bar?.[0]===prior && +bar[4]>0?+bar[4]:null,events:[]};
    if(!row.events.some(e=>e.id===id)) row.events.push({kind,title,id,at});
    byCode.set(code,row);
  }
  for(const n of notices){
    const code=n.codes?.[0]?.stock_code;
    if(!code || !n.art_code || !validTime(n.display_time)) continue;
    const kind=eventKind(n.title);
    if(kind==='风险') risks.add(code);
    else if(kind) add(code,kind,n.title,n.art_code,n.display_time);
  }
  riskCodes.push(...risks);
  for(const n of news){
    if(!n.source || !validTime(n.publishedAt) || /传闻|否认|终止|取消|限制|征求意见|辟谣|未涨价|不涨价|下调/.test(n.title)) continue;
    const kind=/涨价|上调报价/.test(n.title)?'涨价报道':/预算.{0,12}(上调|提高|增)|增.{0,12}预算/.test(n.title)?'预算报道':null;
    if(kind){
      if(!leads.some(e=>e.title===n.title))
        leads.push({kind,title:n.title,at:n.publishedAt,source:n.source});
      for(const [code,v] of Object.entries(valuation)){
        if(v.SECURITY_NAME_ABBR?.length>=3 && n.title.includes(v.SECURITY_NAME_ABBR))
          add(code,kind,n.title,n.link||n.source+n.title,n.publishedAt);
      }
    }
    if(!/国务院|发改委|工信部|财政部|国家能源局|商务部|国资委/.test(n.title) ||
       !/印发|发布|出台|支持|实施方案/.test(n.title)) continue;
    if(!leads.some(e=>e.title===n.title))
      leads.push({kind:'政策线索',title:n.title,at:n.publishedAt,source:n.source});
    for(const [code,v] of Object.entries(valuation)){
      if(!v.BOARD_NAME || !n.title.includes(v.BOARD_NAME)) continue;
      const row=policies.get(v.BOARD_NAME);
      const bar=bars[(code.startsWith('6')?'sh.':'sz.')+code];
      if(bar?.[0]===prior && +bar[7]>=3e8 && (!row || +bar[7]>row.amount))
        policies.set(v.BOARD_NAME,{code,amount:+bar[7],n});
    }
  }
  for(const {code,n} of policies.values()) add(code,'政策线索',n.title,n.link||n.source+n.title,n.publishedAt);
  return [...byCode.values()].map(r=>({...r,risk:risks.has(r.code),observedAt,
    review:review({...r,risk:risks.has(r.code)}),
    paired:r.stockNet===null || r.sectorNet===null?null:r.stockNet>0 && r.sectorNet>0}))
    .sort((a,b)=>Number(a.risk)-Number(b.risk) || Number(b.paired)-Number(a.paired) ||
      b.amount-a.amount || a.code.localeCompare(b.code));
}

function gradeEvents(record,history,stocks,bars={}){
  const groups=new Map();
  for(const [code,s] of Object.entries(stocks)){
    if(!s.f100 || s.f12!==code || !Number.isFinite(s.f62) || !Number.isFinite(s.f124) ||
       clock(s.f124*1000).date!==record.prior || !/^(00|30|60|68)\d{4}$/.test(code) || /ST|退市/i.test(s.f14)) continue;
    if(!groups.has(s.f100)) groups.set(s.f100,new Map());
    groups.get(s.f100).set(code,s.f62);
  }
  const prior=history.filter(h=>h.date<record.date);
  const key=e=>e.kind+':'+e.title.replace(/[\s，。！：、]/g,'');
  for(const r of record.overnight){
    const bar=bars[(r.code.startsWith('6')?'sh.':'sz.')+r.code];
    if(bar?.[0]===record.prior && +bar[4]>0) r.prevClose=+bar[4];
    r.review=review(r);
    const past=prior.flatMap(h=>h.overnight.filter(x=>x.code===r.code).flatMap(x=>x.events));
    for(const e of r.events){
      e.grade=e.kind==='首次回购'?'已实施':/回购方案|增持计划/.test(e.kind)?'公司计划':'行业线索';
      e.repeat=past.some(p=>(e.id && p.id===e.id) || (e.grade==='行业线索' && key(p)===key(e)));
    }
    const fresh=r.events.filter(e=>!e.repeat);
    r.grade=['已实施','公司计划','行业线索'].find(g=>fresh.some(e=>e.grade===g)) || '重复线索';
    const peers=[...(groups.get(r.flowIndustry)||[])].filter(([code])=>code!==r.code);
    const positive=peers.filter(([,v])=>v>0).length;
    const net=peers.reduce((sum,[,v])=>sum+v,0);
    r.breadth={positive,count:peers.length,net,wide:peers.length>=5?positive*2>peers.length && net>0:null};
    r.status=eligibility(record,r);
  }
}

function eligibility(record,row){
  const t=Date.parse(record.observedAt);
  if(row.risk) return '风险冲突';
  if(!(t>=Date.parse(record.date+'T09:25:00+08:00') && t<Date.parse(record.date+'T09:30:00+08:00')))
    return '非开盘前终版';
  if(!record.total || record.received!==record.total) return '公告不全';
  if(row.grade && (row.grade!=='已实施' || !row.breadth?.wide)) return '五日观察';
  if(row.review && !row.events.some(e=>e.kind==='首次回购')) return '五日观察';
  if(row.paired!==true) return row.paired===false?'资金不同向':'资金待核';
  if(!(row.amount>=3e8)) return '流动性不足';
  return '待承接';
}

// Confirm on a later observation, never on the batch that first reported the recovery.
function retest(row,{prices,flows},now){
  const hit=row.recovery;
  if(!hit || row.retest || row.status!=='待承接' || !row.breadth?.wide) return null;
  const {date,minute}=clock(now),start=clock(Date.parse(hit.observedAt));
  const result=status=>({status,observedAt:new Date(now).toISOString()});
  if(date!==start.date || minute-start.minute>5 || (start.minute<780 && minute>=780) || minute>=897)
    return result('已过期');
  if(minute<=start.minute || prices?.date!==date.replaceAll('-','') || !Array.isArray(prices.data)) return null;
  const funds=require('./minute-observations').completed(flows,now);
  let net=hit.finalNet;
  for(let m=start.minute;m<minute;m++){
    const k=String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
    const bars=prices.data.filter(b=>b.split(' ')[0]===k.replace(':',''));
    if(bars.length!==1 || !funds.has(k)) return null;
    const [,p,v,a]=bars[0].split(' ').map(Number);
    if(![p,v,a].every(x=>Number.isFinite(x)&&x>0)) return null;
    const next=Number(funds.get(k).split(',')[1]);
    if(p<hit.bid || p*v*(row.code.startsWith('688')?1:100)<a) return result('失效：跌破支撑或均价');
    if(!(next>net)) return result('失效：资金未延续');
    net=next;
  }
  return minute-start.minute>=2?result('二次承接确认，未成交'):null;
}

function eventSweep(record,now){
  const {date,minute}=clock(now);
  if(!record || record.date!==date) return [];
  const active=[],follow=[],other=[];
  for(const row of record.overnight){
    if(row.retest){
      const at=clock(Date.parse(row.retest.observedAt));
      // laterFill needs the two minutes after confirmation, plus one polling interval.
      if(row.retest.status.startsWith('二次') && at.date===date && minute>=at.minute && minute-at.minute<=4)
        follow.push(row);
    }else if(row.status==='待承接') active.push(row);
    else if(row.status==='五日观察' && row.grade!=='重复线索') other.push(row);
  }
  const offset=other.length?(minute*12)%other.length:0;
  return [...follow,...active,...other.slice(offset),...other.slice(0,offset)].slice(0,follow.length+active.length+12);
}

function sustained(points,flows,end,unit){
  const last=points.get(end),prior=points.get(end-1),before=points.get(end-2);
  if(!last||!prior||!before) return false;
  const net=flows.slice(-2).map(line=>Number(line.split(',')[1]));
  return net[1]>net[0] && net[0]>0 &&
    prior[1]>before[1] && last[1]>prior[1] && last[2]>prior[2] && prior[2]>before[2] && before[2]>0 &&
    [prior,last].every(([p,v,a])=>p*v*unit>=a && p*v*unit<=1.05*a);
}

function confirm(record,row,{prices,flows},now){
  if(eligibility(record,row)!=='待承接' || clock(now).date!==record.date ||
     prices?.date!==record.date.replaceAll('-','') || !Array.isArray(prices.data)) return null;
  return confirmPullback(row.code,prices,flows,now);
}

// Completed minute closes only. A touch or a reclaim alone is not a fill.
function touchRecovery(code,prevClose,{prices,flows},now,delay=5){
  const {date,minute}=clock(now),end=minute-1;
  const start=end-delay-3;
  if(!Number.isInteger(delay) || delay<5 || delay>15 ||
     !(prevClose>0) || prices?.date!==date.replaceAll('-','') || !Array.isArray(prices.data) ||
     !((start>=571 && end<=690)||(start>=781 && end<897))) return null;
  const funds=require('./minute-observations').completed(flows,now);
  const points=new Map(),unit=code.startsWith('688')?1:100;
  for(const line of prices.data){
    const [s,p,v,a]=line.split(' '),t=60*Number(s.slice(0,2))+Number(s.slice(2));
    if(!/^\d{4}$/.test(s) || +s.slice(2)>59 || t<start || t>end) continue;
    const raw=funds.get(s.slice(0,2)+':'+s.slice(2));
    if(!raw || points.has(t) || ![+p,+v,+a].every(x=>Number.isFinite(x)&&x>0)) return null;
    points.set(t,{p:+p,v:+v,a:+a,avg:+a/(unit*v),net:Number(raw.split(',')[1])});
  }
  if(points.size!==delay+4) return null;
  const bars=Array.from({length:delay+4},(_,i)=>points.get(start+i));
  if(bars.some((b,i)=>i && !(b.v>bars[i-1].v && b.a>bars[i-1].a))) return null;
  const [a,,,touch]=bars,[base,first,last]=bars.slice(-3);
  const duration=delay-2;
  const bid=Math.floor(prevClose*99+1e-6)/100;
  if(!(touch.p<=bid && touch.p<touch.avg && a.p>touch.p && touch.net<a.net &&
       base.p>=touch.p && base.p<base.avg && (base.v-touch.v)*3<(touch.v-a.v)*duration &&
       (base.net-touch.net)*3>(touch.net-a.net)*duration && first.net>base.net && last.net>first.net &&
       last.net>0 && last.net>touch.net && first.p>=first.avg && last.p>=last.avg &&
       last.p>=first.p && last.p<=prevClose && duration*(last.v-base.v)>2*(base.v-touch.v))) return null;
  return {code,price:last.p,avg:last.avg,bid,delay,finalNet:last.net,observedAt:new Date(now).toISOString()};
}

function firstRecovery(code,prevClose,data,now){
  for(let delay=5;delay<=15;delay++){
    const hit=touchRecovery(code,prevClose,data,now,delay);
    if(hit) return hit;
  }
  return null;
}

function confirmPullback(code,prices,flows,now){
  if(prices?.date!==clock(now).date.replaceAll('-','') || !Array.isArray(prices.data)) return null;
  const end=clock(now).minute-1;
  if(!((end>=586 && end<690) || (end>=796 && end<895))) return null;
  const points=new Map();
  for(const bar of prices.data){
    const [time,p,v,amount]=bar.split(' ');
    if(!/^\d{4}$/.test(time) || +time.slice(2)>59) continue;
    const t=60*Number(time.slice(0,2))+Number(time.slice(2));
    if(t<end-15 || t>end) continue;
    if(points.has(t) || ![+p,+v,+amount].every(n=>Number.isFinite(n)&&n>0)) return null;
    points.set(t,[+p,+v,+amount]);
  }
  const {secondWave}=require('./intraday-watch');
  const hit=secondWave(points,flows,now,end) || secondWave(points,flows,now,end,true);
  if(!hit) return null;
  const [price,volume,amount]=points.get(end);
  const avg=amount/(volume*(code.startsWith('688')?1:100));
  const completed=require('./minute-observations').completed(flows,now);
  const pair=[end-1,end].map(t=>completed.get(String(Math.floor(t/60)).padStart(2,'0')+':'+String(t%60).padStart(2,'0')));
  if(!pair.every(Boolean) || !sustained(points,pair,end,code.startsWith('688')?1:100)) return null;
  return {code,price,avg,...hit,observedAt:new Date(now).toISOString()};
}

function followUp(archives,record,bars){
  const out=[];
  for(const old of archives){
    let day=old.date,age=0;
    while(day && day<record.date && age<5){ day=nextTradingDay(day); age++; }
    if(day!==record.date || !age || age>5) continue;
    for(const row of old.overnight){
      if(!['五日观察','待承接'].includes(row.status) || row.grade==='重复线索' || !(row.prevClose>0)) continue;
      const bar=bars[(row.code.startsWith('6')?'sh.':'sz.')+row.code];
      const close=bar?.[0]===record.prior && bar[6]>0 && bar[4]>0?+bar[4]:null;
      const subsequent=[...archives,record].filter(r=>r.date>old.date && r.date<=record.date);
      const updates=subsequent.flatMap(r=>r.overnight.filter(x=>x.code===row.code));
      const buyback=row.events.some(e=>e.kind==='回购方案');
      const implemented=buyback && updates.some(x=>x.events.some(e=>e.kind==='首次回购'));
      const risk=updates.some(x=>x.risk) || subsequent.some(r=>r.riskCodes?.includes(row.code));
      const status=risk?'风险冲突':!close?'收盘待核':close<row.prevClose?'低于事件前收':
        implemented?'已见首次回购':age===5?'窗口结束，待核验':'等待公司证据';
      const excess=close && old.indexClose>0 && record.indexClose>0?
        100*(close/row.prevClose-record.indexClose/old.indexClose):null;
      out.push({date:old.date,code:row.code,name:row.name,age,close,reference:row.prevClose,status,excess});
    }
  }
  return out;
}

async function restore(folder,date){
  const fs=require('node:fs/promises'),path=require('node:path');
  async function rows(suffix){
    const text=await fs.readFile(path.join(folder,date+suffix+'.jsonl'),'utf8')
      .catch(e=>{if(e.code==='ENOENT') return ''; throw e;});
    return text.split('\n').filter(Boolean).map(line=>JSON.parse(line));
  }
  const record=(await rows('-notices')).reverse().find(r=>r.date===date && r.overnight &&
    r.total>0 && r.received===r.total && Date.parse(r.startedAt)>=Date.parse(date+'T09:25:00+08:00') &&
    Date.parse(r.observedAt)<Date.parse(date+'T09:30:00+08:00'));
  if(!record) return null;
  for(const {code,hit} of await rows('-event-hits')){
    const row=record.overnight.find(r=>r.code===code);
    if(row && !row.hit) row.hit=hit;
  }
  for(const {code,recovery} of await rows('-recoveries')){
    const row=record.overnight.find(r=>r.code===code);
    if(row && !row.recovery && recovery?.code===code && clock(Date.parse(recovery.observedAt)).date===date)
      row.recovery=recovery;
  }
  for(const {code,retest} of await rows('-retests')){
    const row=record.overnight.find(r=>r.code===code);
    if(row?.recovery && !row.retest && retest && clock(Date.parse(retest.observedAt)).date===date)
      row.retest=retest;
  }
  return record;
}

module.exports={overnight,eventKind,eligibility,confirm,confirmPullback,restore,sustained,sectorMedians,touchRecovery,firstRecovery,followUp,gradeEvents,retest,eventSweep};
