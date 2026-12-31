'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {clock,isTradingDay} = require('./trade-time');

function previousDay(date) {
  for (let t=Date.parse(date)-86400000; Number.isFinite(t); t-=86400000) {
    const d=new Date(t).toISOString().slice(0,10);
    const open=isTradingDay(d);
    if (open===null) break;
    if (open) return d;
  }
  throw new Error('上一交易日无法确认');
}

function read(file) {
  if (!fs.existsSync(file)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file,'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function closeData(root,date) {
  const dir=path.join(root,'cache','cycle-updates',date);
  const rows=read(path.join(dir,'snapshot.json')).bars || {};
  const stocks=read(path.join(dir,'stocks-east.json'));
  const sectors=read(path.join(dir,'sectors-east.json'));
  const groups={}, byCode={};
  let up=0,down=0,total=0;
  for (const [key,b] of Object.entries(rows)) {
    if (!/^(sh\.6|sz\.[03])/.test(key)) continue;
    if (b[0]!==date || !(b[4]>0 && b[5]>0 && b[6]>0)) continue;
    const code=key.slice(-6), change=100*(b[4]/b[5]-1);
    total++;
    if (change>0) up++;
    if (change<0) down++;
    const stock=stocks[code];
    const current=stock && clock(stock.f124*1000).date===date;
    const industry=current ? stock.f100 : '';
    byCode[code]={change,price:+b[4],industry,flow:current && Number.isFinite(stock.f62)?stock.f62:null};
    if (!industry || industry==='-') continue;
    const group=groups[industry] ||= {industry,moves:[],flow:null};
    group.moves.push(change);
  }
  for (const s of Object.values(sectors)) {
    if (groups[s.f14] && clock(s.f124*1000).date===date && Number.isFinite(s.f62)) groups[s.f14].flow=s.f62;
  }
  for (const g of Object.values(groups)) {
    const moves=g.moves.sort((a,b)=>a-b);
    g.width=moves.filter(v=>v>0).length/moves.length;
    g.median=(moves[Math.floor(moves.length/2)]+moves[Math.floor((moves.length-1)/2)])/2;
    g.count=moves.length;
    delete g.moves;
  }
  return {groups,byCode,up,down,total};
}

function overnight(rows,prior,today,now = Date.now(),cutoffTime = '09:00') {
  const safeCutoff = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(cutoffTime || '').trim()) ? String(cutoffTime).trim() : '09:00';
  const start=Date.parse(prior+'T15:00:00+08:00');
  const end=Math.min(now,Date.parse(`${today}T${safeCutoff}:00+08:00`));
  const seen=new Set();
  return (Array.isArray(rows) ? rows : []).filter(r=>r && r.title && r.time>start && r.time<=end)
    .sort((a,b)=>b.time-a.time).filter(r=>{
      const key=(r.code || '')+r.title.trim();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

async function sina(prior) {
  const rows=[], signal=AbortSignal.timeout(9000);
  for (let page=1;page<=12;page++) {
    try {
      const r=await fetch('https://feed.mix.sina.com.cn/api/roll/get?pageid=153&lid=2517&num=50&page='+page,{signal});
      const data=(await r.json()).result.data;
      rows.push(...data.map(n=>({title:n.title,source:'新浪',time:Number(n.ctime)*1000})));
      if (!data.length || rows.at(-1).time<=Date.parse(prior+'T15:00:00+08:00')) break;
    } catch (error) {
      if (!rows.length) throw error;
      break;
    }
  }
  return rows;
}

async function announcements(prior,today,codes) {
  if (!codes.length) return [];
  const params=new URLSearchParams({page_size:100,page_index:1,ann_type:'A',client_source:'web',
    stock_list:codes.join(','),begin_time:prior,end_time:today});
  const r=await fetch('https://np-anotice-stock.eastmoney.com/api/security/ann?'+params,{signal:AbortSignal.timeout(6000)});
  if (!r.ok) throw new Error(`公告接口 HTTP ${r.status}`);
  const json=await r.json();
  const list=Array.isArray(json?.data?.list) ? json.data.list : [];
  return list.flatMap(n=>(n.codes || []).filter(c=>codes.includes(c.stock_code))
    .map(c=>({code:c.stock_code,title:n.title,source:'公司公告',
      time:Date.parse(String(n.display_time || '').replace(' ','T').replace(/:(\d{3})$/,'.$1')+'+08:00')})));
}

async function morningContext(root,today,prior,codes,cutoffTime = '09:00') {
  const safeCutoff = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(cutoffTime || '').trim()) ? String(cutoffTime).trim() : '09:00';
  const close=closeData(root,prior), before=closeData(root,previousDay(prior));
  const sources=await Promise.allSettled([
    sina(prior),
    announcements(prior,today,codes),
    fetch('https://www.jin10.com/flash_newest.js',{signal:AbortSignal.timeout(6000),
      headers:{Referer:'https://www.jin10.com/'}}).then(r=>r.text()).then(text=>{
        const m=text.match(/var\s+newest\s*=\s*(\[[\s\S]*?\])\s*;?\s*$/);
        if (!m) return [];
        return JSON.parse(m[1]).map(r=>({
          title:String(r?.data?.title || r?.data?.content || '').replace(/<[^>]+>/g,'').slice(0,160),
          source:'金十',time:Date.parse(String(r?.time || '').replace(' ','T')+'+08:00')
        }));
      })
  ]);
  const cached=read(path.join(root,'cache','market-news.json'));
  const rows=(cached.data?.news || []).map(r=>({...r,time:Date.parse(String(r.publishedAt || '').replace(' ','T')+'+08:00')}));
  const news=overnight([...sources.flatMap(s=>s.value || []),...rows],prior,today,Date.now(),safeCutoff);
  const groups=Object.values(close.groups).filter(g=>g.count>=5 && g.flow!==null);
  for (const g of groups) {
    const last=before.groups[g.industry]?.flow;
    g.phase=last==null?'单日':g.flow>0?(last>0?'连续流入':'转入'):g.flow<0?(last<0?'连续流出':'转出'):'持平';
  }
  const top=sign=>groups.filter(g=>g.flow*sign>0).sort((a,b)=>sign*(b.flow-a.flow)).slice(0,3)
    .map(g=>g.industry+' '+g.phase+' '+(g.flow/1e8).toFixed(2)+'亿').join('，') || '暂无';
  const summary=[close.total?prior+' 上涨 '+close.up+' / 下跌 '+close.down+' · 行业资金 '+groups.length+' 组':'昨收市场数据缺失',
    '流入：'+top(1),'流出：'+top(-1),
    `隔夜至${safeCutoff}：`+news.length+' 条（含候选公告 '+news.filter(n=>n.code).length+' 条） · '+
      sources.map((s,i)=>['新浪','公告','金十'][i]+(s.reason?'异常':'已查询')).join(' / '),
    ...news.filter(n=>/央行|国务院|财政部|证监会|工信部|降息|关税|美股|纳指/.test(n.title)).slice(0,3).map(headline)];
  return {close,news,summary,errors:sources.filter(s=>s.reason).map(s=>s.reason.message)};
}

function headline(r) {
  return new Date(r.time+28800000).toISOString().slice(5,16).replace('T',' ')+' '+r.source+' '+r.title.slice(0,86);
}

function assess(ctx,item) {
  const {close,news}=ctx;
  const stock=close.byCode[item.code];
  const industry=stock?.industry || item.industry;
  const g=close.groups[industry];
  const facts=[];
  let status='等待盘中确认', priority=0;
  let pricingLabel='', catalystTag='';
  if (g?.count>=5 && stock) {
    const diff=stock.change-g.median;
    pricingLabel = diff >= 3 ? '涨幅偏高' : diff >= -0.5 ? '部分反映' : '未充分反映';
    facts.push(`${industry}中位数 ${g.median.toFixed(2)}%，上涨占比 ${Math.round(g.width*100)}%，相对行业 ${diff>=0?'+':''}${diff.toFixed(2)}个百分点（定价:${pricingLabel}）`);
    if (g.flow!=null) facts.push(g.phase+' '+(g.flow/1e8).toFixed(2)+'亿');
    if (stock.flow!=null) facts.push('个股净额 '+(stock.flow/1e4).toFixed(0)+'万');
    if (g.flow>0 && g.width>=.6 && stock.flow>0 && close.up>=close.down && stock.change>-3) {
      status=diff<0?'补涨观察':'股板资金共振';
      priority=1;
    } else if (g.flow<0 && g.width<=.4) {
      status=diff>0?'补跌风险':'行业退潮';
      priority=-1;
    }
  } else facts.push('行业扩散数据不足');
  const codeStr=String(item?.code || '');
  const pattern=/^\d{6}$/.test(codeStr) ? new RegExp('(?:^|[^0-9])'+codeStr+'(?![0-9])') : null;
  const risk=/拟减持|减持股份计划|立案调查|被证监会立案|预亏|违约|终止上市|行政处罚|退市风险|业绩下调/;
  const matches=news.filter(n=>n.code?n.code===codeStr:(item.name?.length>=3 && n.title.includes(item.name) || (pattern && pattern.test(n.title))));
  const direct=matches.find(n=>risk.test(n.title)) || matches[0];
  const hit=direct || (industry?.length>=2 && news.find(n=>!n.code && n.title.includes(industry)));
  if (hit) {
    if (risk.test(hit.title)) catalystTag='负面风险';
    else if (/订单|中标|采购单|合同/.test(hit.title)) catalystTag='订单/中标';
    else if (/获批|注册批件|上市许可|临床/.test(hit.title)) catalystTag='研发获批';
    else if (/许可|授权|战略合作/.test(hit.title)) catalystTag='授权许可';
    else if (/回购|增持/.test(hit.title)) catalystTag='增持/回购';
    else if (/预增|净利润.*增长|业绩快报/.test(hit.title)) catalystTag='业绩预增';
    facts.push(`${direct?'公司':'行业'}线索${catalystTag?`[${catalystTag}]`:''}：${headline(hit)}`);
  }
  if (hit && risk.test(hit.title)) {
    priority=-2;
    status='负面消息待核';
  } else if (hit && /首次回购|增持完成|业绩预增|中标|政策支持|以旧换新/.test(hit.title) && priority>0) {
    priority=2;
    status+=' · 消息同向待核';
  }
  return {industry,price:stock?.price,change:stock?.change,status,priority,pricingLabel,catalystTag,facts,cautious:!!direct && priority===-2,check:priority<0?'先核验风险，未解除前只观察':
    '开盘后核验资金回流与缩量回踩，未收复分时均价或资金转弱则不确认'};
}

function review(today,quote,minutes) {
  const five=minutes?.changes?.[5], fifteen=minutes?.changes?.[15];
  if (quote?.tradeDate!==today || quote.stale || !minutes?.flowTime || !Number.isFinite(five)) return '当日分钟资金待核验';
  const parts=[minutes.flowTime+' 近5分钟净额 '+(five/1e4).toFixed(1)+'万'];
  if (Number.isFinite(fifteen)) {
    parts.push('近15分钟 '+(fifteen/1e4).toFixed(1)+'万');
    parts.push(five>0 && fifteen>five?'前10分钟和近5分钟均净流入':five<0?'近期资金转弱':five>0?'回流持续性待确认':'资金持平');
  }
  const avg=quote.amount/(100*quote.volume);
  if (avg>0 && avg>=quote.low-.02 && avg<=quote.high+.02 && quote.price>0)
    parts.push((quote.price>=avg?'站上':'低于')+'分时均价 '+avg.toFixed(2));
  return parts.join(' · ');
}

// Freeze the range before both the initial break and the response bar.
function priceResponse(history,closed) {
  if(!Array.isArray(history) || history.length<22) return '';
  const bars=history.slice(-22);
  if(bars.some((b,i)=>!b || !(b.low>0 && b.high>=b.low) || (i && b.date<=bars[i-1].date))) return '';
  const [prev,last]=bars.slice(-2), range=bars.slice(0,-2);
  if(![prev,last].every(b=>b.close>=b.low && b.close<=b.high) || last.high===last.low) return '';
  const floor=Math.min(...range.map(b=>b.low)), ceiling=Math.max(...range.map(b=>b.high));
  const loc=(last.close-last.low)/(last.high-last.low);
  const peak=Math.max(ceiling,prev.high);
  const stamp=last.date+(closed?' 收盘':' 盘中暂态')+' · ';
  if(last.high>peak && last.close<peak && loc<.5)
    return stamp+'冲高回落，未守住前高 '+peak.toFixed(2)+'，暂不确认突破';
  if(prev.low<floor && prev.close>floor && last.low>prev.low && last.close>prev.high && loc>.6)
    return stamp+'前低 '+floor.toFixed(2)+' 收复后越过昨日高点，跌破 '+prev.low.toFixed(2)+' 则结构失效，仅观察';
  if(prev.close>ceiling && last.low<=ceiling && last.close>ceiling && loc>.6)
    return stamp+(closed && last.volume>0 && last.volume<prev.volume?'缩量':'')+'回踩前高 '+ceiling.toFixed(2)+' 后收回，失守则失效，仅观察';
  return '';
}

module.exports={previousDay,closeData,overnight,morningContext,assess,review,priceResponse};
