'use strict';

const weights = {
  '短线': [10,10,12,3,2,18,12,10,15,8],
  '波段': [10,12,12,12,6,15,15,8,3,7],
  '中长线': [5,10,15,25,15,10,10,5,0,5]
};
const dimensions = ['大盘','板块','消息','盈利增长','估值','资金','趋势','量能','分时','净盈亏比'];
const num = v => (typeof v === 'number' || typeof v === 'string' && v.trim()) && Number.isFinite(+v) ? +v : null;
const sign = v => num(v) === null ? null : Math.sign(+v);
const mean = values => {
  const known = values.filter(Number.isFinite);
  return known.length ? known.reduce((a,b)=>a+b,0)/known.length : null;
};

// Eastmoney minute rows are cumulative. Never sum them or cross trading days.
function minuteEvidence(prices, flows, date, cutoff) {
  const times = new Map();
  const limit = Date.parse(cutoff);
  if (!Number.isFinite(limit)) return {};
  const valid = time => {
    const stamp = Date.parse(date+'T'+time+':00+08:00');
    return stamp <= limit && ((time >= '09:30' && time <= '11:30') || (time >= '13:00' && time <= '15:00'));
  };
  for (const line of Array.isArray(flows) ? flows : []) {
    const [stamp,net] = String(line).split(',');
    if (stamp.startsWith(date+' ') && valid(stamp.slice(11)) && num(net)!==null) times.set(stamp.slice(11),+net);
  }
  const points = (Array.isArray(prices) ? prices : []).map(line=>String(line).split(' ')).map(([t,p])=>[t.slice(0,2)+':'+t.slice(2),num(p)])
    .filter(([t,p])=>valid(t) && p>0);
  const time = [...times.keys()].sort().at(-1);
  const recent = t => t && limit-Date.parse(date+'T'+t+':00+08:00') <= 180000;
  const changes = {};
  if (recent(time)) {
    const [hh,mm] = time.split(':').map(Number);
    for (const n of [1,5,15,30]) {
      const start = hh*60+mm-n;
      const key = String(Math.floor(start/60)).padStart(2,'0')+':'+String(start%60).padStart(2,'0');
      if (times.has(key)) changes[n] = times.get(time)-times.get(key);
    }
  }
  const afternoon = points.filter(([t])=>t>='13:00');
  const morning = points.filter(([t])=>t<='11:30');
  const low = rows => Math.min(...rows.map(r=>r[1]));
  const higherLow = recent(points.at(-1)?.[0]) && morning.length>=110 && afternoon.length>=20
    ? low(afternoon)>low(morning) : null;
  return {changes,higherLow,flowTime:recent(time)?time:null};
}

function composite({analysis:a,quote:q={},sector,market={},news,financial,flow,risk,minutes={}}) {
  const date = a.tradeDate;
  const phase = a.observationPhase;
  const age = Date.parse(phase?.observedAt)-Date.parse(q.quoteObservedAt);
  const timely = phase?.phase==='closed' || (phase?.phase==='intraday' && age>=-60000 && age<=180000);
  const fresh = !!date && date===q.tradeDate && !q.stale && !phase?.stale && q.price>0 && timely;
  const price = fresh ? num(q.price) : num(a.latestPrice);
  const current = flow?.current;
  const net = fresh && current?.tradeDate===date && !current.stale && !current.estimated ? num(current.mainNetInflow) : null;
  const sectorNet = date && sector?.capitalTradeDate===date && !sector.capitalStale && !sector.capitalEstimated
    ? num(sector.mainNetInflow) : null;
  const pe = num(q.peRatio), growth = num(financial?.rows?.[0]?.profitGrowth);
  const ratio = num(a.observationPhase?.phase==='intraday' ? q.snapshotVolumeRatio : a.volumeRatio);
  const rr = num(a.tradePlan?.rewardRisk);
  const average = fresh && q.amount>0 && q.volume>0 ? q.amount/(100*q.volume) : null;
  const vwap = average>0 && average>=q.low-.02 && average<=q.high+.02 ? average : null;
  const trend = [a.ma5,a.ma10,a.ma20,a.ma30,a.ma60,a.ma120,a.ma250].filter(x=>x>0).map(x=>sign(price-x));
  const signal = (news?.items?.length || news?.latestPublishedAt) && !news.stale ? news.signal : null;
  const values = [
    market.weak ? -1 : market.strong ? 1 : market.label && market.label!=='数据不足' ? 0 : null,
    sign(sectorNet), signal ? signal==='偏谨慎' ? -1 : signal==='偏积极' ? 1 : 0 : null,
    sign(growth), pe===null ? null : pe>0 && pe<35 ? 1 : -1,
    sign(net), price>0 ? mean(trend) : null,
    ratio===null ? null : ratio>4 ? -1 : ratio>=1.5 ? sign(q.changePct) : ratio>=.5 ? 0 : -1,
    vwap===null ? null : mean([sign(price-vwap),sign(minutes.changes?.[15])]),
    rr===null ? null : rr>=2 ? 1 : rr<1 ? -1 : 0
  ];
  const scores = {};
  for (const [label,w] of Object.entries(weights)) {
    const coverage = w.reduce((sum,x,i)=>sum+(values[i]===null?0:x),0);
    const score = Math.round(50+w.reduce((sum,x,i)=>sum+x*(values[i]??0),0)/2);
    scores[label] = {score:fresh && coverage>=60 ? score : null,coverage};
  }
  const reasons = [];
  if (!fresh) reasons.push('行情未对齐');
  if (risk?.status==='risk') reasons.push('公司风险');
  if (market.entryRestricted) reasons.push('市场限制');
  if (a.trendBroken || a.entryAssessment?.status==='破位') reasons.push('趋势破位');
  if (ratio>4) reasons.push('异常放量');
  if (rr!==null && rr<2) reasons.push('净盈亏比不足2');
  if (q.upperLimit>0 && price>=q.upperLimit-.005) reasons.push('封板成交不确定');
  const selling = fresh && net<0 && price<q.open && price<vwap;
  if (selling) reasons.push('低于开盘和均价，主力净流出');
  if (net===null) reasons.push('当日资金待核验');
  if (risk?.status!=='clear' && risk?.status!=='risk') reasons.push('公司风险待核验');
  if (rr===null) reasons.push('盈亏比待核验');
  if (a.entryAssessment?.allowed!==true) reasons.push(a.entryAssessment?.status || '入场未确认');
  const stage = !fresh ? '时点待核验' : selling ? '兑现压力' : minutes.higherLow && minutes.changes?.[15]>0 && vwap && price>=vwap
    ? '午后低点抬高，资金回流修复' : a.entryAssessment?.setupType==='sideways-washout' ? '洗盘迹象'
    : a.accumulationSetup?.passed ? '吸筹迹象' : a.trendPhase || '结构未确认';
  const floor = Math.max(0,...[q.low,a.supportPrice,a.ma20,a.ma30].filter(x=>x>0 && x<price));
  const ceiling = Math.min(...[q.high,a.breakoutPrice,a.ma30,a.ma60,a.rangeHigh].filter(x=>x>price));
  const scenarios = fresh && floor && Number.isFinite(ceiling) ? [
    '转强：放量站稳 '+ceiling.toFixed(2)+' 元且资金回流',
    '震荡：'+floor.toFixed(2)+' 至 '+ceiling.toFixed(2)+' 元，观察缩量承接',
    '转弱：跌破 '+floor.toFixed(2)+' 元且持续流出，原支撑失效'
  ] : [];
  return {date,scores,reasons,stage,scenarios,net,sectorNet,vwap,minutes,rr,
    factors:dimensions.map((name,i)=>({name,value:values[i]}))};
}
module.exports = {composite,minuteEvidence,weights};
