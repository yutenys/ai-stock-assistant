'use strict';
const fs=require('node:fs');
const readline=require('node:readline');
const {clock,isTradingDay,nextTradingDay}=require('../lib/trade-time');
const {createResearchAccount,executeResearchOrder}=require('../lib/research-account');
const rules={lotSize:100,commissionRate:.00025,minimumCommission:5,stampDutyRate:.0005,transferFeeRate:.00001,tPlusOne:true};
const initialCash=100000;
const pct=(a,b)=>b>0?100*(a/b-1):null;
const round=x=>Number.isFinite(x)?+x.toFixed(3):null;
const mean=a=>a.reduce((s,x)=>s+x,0)/a.length;

function flowState(values,i){
  const a=values.slice(Math.max(0,i-4),i+1);
  if(a.length!==5||!a.every(Number.isFinite))return null;
  return {net:a[4],acceleration:mean(a.slice(3))-mean(a.slice(0,3)),sum:a.reduce((s,x)=>s+x,0)};
}
function features(bars,i){
  if(i<60||!bars[i])return null;
  const b=bars[i];
  let total=0,ma20=0,ma5=0,volume=0,high=0,variation=0;
  for(let k=0;k<=60;k++){
    const r=bars[i-k];
    if(!r||r.basis!==b.basis)return null;
    if(k<60)total+=r.close;
    if(k<20)ma20+=r.close;
    if(k>0&&k<=20)variation+=Math.abs(pct(bars[i-k+1].close,r.close));
    if(k<5)ma5+=r.close;
    if(k>0&&k<=20){volume+=r.volume;high=Math.max(high,r.high);}
  }
  return {ma5:ma5/5,ma20:ma20/20,ma60:total/60,high,ratio:b.volume*20/volume,volatility:variation/20,
    r1:pct(b.close,bars[i-1].close),r5:pct(b.close,bars[i-5].close),
    r20:pct(b.close,bars[i-20].close),r60:pct(b.close,bars[i-60].close)};
}

// Candidate ranking is independent of the portfolio and future execution bars.
function score(b,f,h){
  if(!f||f.ratio>4||b.close<2||f.r1>6||f.r1<=-5)return null;
  if(h===1){
    if(f.ratio<1.5||f.r1<=0||b.close<f.ma5||b.close<f.ma20||b.close<b.high*.97)return null;
    return f.r1+f.ratio-Math.abs(f.r5-3)*.5;
  }
  if(h===20){
    if(f.ma20<=f.ma60||b.close<f.ma20||b.close>f.ma20*1.04||f.ratio>1.2||f.r20<=0)return null;
    return f.r20-Math.abs(f.r5)-f.ratio;
  }
  if(f.r60<=0||b.close<f.ma20||f.ma20<f.ma60||b.close>f.ma60*1.18)return null;
  return f.r60-Math.abs(f.r20-5)-Math.abs(f.r5);
}

function defensiveScore(b,f,h){
  if(f.volatility>3||f.ratio>4||f.r1>4||b.close<3||b.close<f.ma20*.97)return null;
  if(h===1){
    if(f.r1<=0||f.r5>2||f.r5< -8||f.ratio<1.5||b.close<b.high*.98)return null;
    return f.r1-f.r5-2*f.volatility;
  }
  if(f.ma20<f.ma60||b.close<f.ma60||b.close>f.ma20*1.05||f.r60<=0)return null;
  if(h===20 && (f.r5>1||f.ratio>1.2||f.r20<=0))return null;
  return (h===20?f.r20:f.r60)/(1+f.volatility)-Math.abs(f.r5)-4*f.volatility;
}

function recovering(prior,day){
  return prior.slice(-3).some(p=>p.breadth<.25)&&day.boards>=100&&day.concentration<.25
    &&day.breadth>.4&&day.breadth>prior.at(-1).breadth&&day.ratio>prior.at(-1).ratio&&day.accelerating>.5;
}

function repairScore(b,f,h){
  if(b.close<3||f.ratio>4||f.r1<=0||f.r1>5||f.r5>0||f.volatility>4)return null;
  if(h===1&&f.ratio<1.5)return null;
  if(h===20&&b.close<f.ma20*.95)return null;
  if(h===60&&(f.ma20<f.ma60||f.r60<0))return null;
  return f.r1-Math.abs(f.r5+4)-f.volatility+(h===60?f.r60/5:0);
}

function simulate(days,signals,horizon,adaptive,offset=0){
  let account=createResearchAccount({accountId:'market-'+horizon,initialCash,rules});
  const positions=new Map(),trades=[],curve=[],orders=[];
  let deferred=0,blocked=0,missingMarks=0,peak=initialCash,drawdown=0,entries=0;
  function fill(side,code,tradeDate,open,quantity){
    const price=open*(side==='buy'?1.001:.999);
    const result=executeResearchOrder(account,{side,code,tradeDate,price,quantity,orderId:tradeDate+code+side});
    if(!result.ok)throw Error(result.reason);
    account=result.account;
    orders.push({side,code,tradeDate,quantity,price,fees:result.fill.fees.total});
    return result.fill.amount+(side==='buy'?1:-1)*result.fill.fees.total;
  }
  for(let t=0;t<days.length;t++){
    const date=days[t],i=offset+t;
    // Submit at most four orders from yesterday's close. No reuse of same-open sale proceeds.
    const slots=4-positions.size;
    const pending=t?signals[t-1].filter(s=>!positions.has(s.code)).slice(0,slots):[];
    const budget=Math.min((curve.at(-1)?.equity??initialCash)*.2,account.cash/Math.max(1,slots));
    for(const [code,p] of positions){
      const bar=p.bars[i];
      if(!p.exit&&t-p.start<horizon)continue;
      if(!bar||!bar.lower||bar.open*.999<=bar.lower||bar.basis!==p.basis){deferred++;continue;}
      const net=fill('sell',code,date,bar.open,p.qty);
      trades.push({code,buy:days[p.start],sell:date,held:t-p.start,reason:p.exit||'time',netPct:pct(net,p.cost)});
      positions.delete(code);
    }
    for(const s of pending){
      const b=s.bars[i];
      if(!b||!b.upper||b.open*1.001>=b.upper||b.basis!==s.bars[i-1]?.basis){blocked++;continue;}
      const qty=Math.floor((budget-6)/(b.open*1.002*100))*100;
      if(qty<(/^68[89]/.test(s.code)?200:100)){blocked++;continue;}
      const cost=fill('buy',s.code,date,b.open,qty);
      positions.set(s.code,{...s,cost,qty,start:t,mark:b.open,basis:b.basis});
      entries++;
    }
    let equity=account.cash,missing=0;
    for(const p of positions.values()){
      const b=p.bars[i];
      if(!b||b.basis!==p.basis){missing++;missingMarks++;}else{
        p.mark=b.close;
        if(adaptive&&horizon>1&&!p.exit){
          const f=features(p.bars,i);
          if(b.close<p.cost/p.qty*(horizon===20 ? .94 : .9))p.exit='stop';
          else if(f&&b.close<(horizon===20?f.ma20:f.ma60))p.exit='trend';
        }
      }
      equity+=p.qty*p.mark;
    }
    peak=Math.max(peak,equity);
    drawdown=Math.min(drawdown,pct(equity,peak));
    curve.push({date,equity,missing,positions:positions.size});
  }
  const wins=trades.filter(x=>x.netPct>0).length;
  const timely=trades.filter(x=>x.netPct>0&&x.held===1).length;
  const last=curve.at(-1);
  return {entries,closed:trades.length,open:positions.size,blocked,deferred,missingMarks,
    daysInCash:curve.filter(x=>!x.positions).length,winPct:round(100*wins/trades.length),
    timelyWinPct:horizon===1?round(100*timely/entries):null,
    netPct:last.missing?null:round(pct(last.equity,initialCash)),maxDrawdownPct:missingMarks?null:round(drawdown),
    trades,curve,orders};
}

const read=f=>JSON.parse(fs.readFileSync(f,'utf8'));
function rotation(days){
  const names=read('cache/review-flows/names.json');
  const boards=[],members=new Map();
  for(const code of Object.keys(names)){
    const file='cache/review-flows/'+code+'.json';
    if(!fs.existsSync(file))continue;
    const seen=new Map();
    for(const line of read(file)){
      const [date,net]=line.split(',');
      if(seen.has(date))throw Error('duplicate sector date');
      if(net?.trim())seen.set(date,Number(net));
    }
    const values=days.map(d=>seen.get(d));
    const board=days.map((d,i)=>flowState(values,i));
    boards.push(board);
    const revisions=new Map();
    for(const prefix of ['sector-members-v3-','sector-member-list-v1-']){
      for(const suffix of ['.json.bak','.json']){
        const file='cache/'+prefix+code+suffix;
        if(!fs.existsSync(file))continue;
        const {savedAt,data}=read(file);
        if(Number.isFinite(savedAt)&&data?.codes?.length)revisions.set(savedAt,data.codes);
      }
    }
    let until='9999-12-31';
    for(const [at,codes] of [...revisions].sort((a,b)=>b[0]-a[0])){
      const observed=clock(at).date;
      for(const stock of codes){
        if(!members.has(stock))members.set(stock,[]);
        members.get(stock).push({observed,until,board});
      }
      until=observed;
    }
  }
  return days.map((date,i)=>{
    const states=boards.map(b=>b[i]).filter(Boolean);
    const positive=states.filter(f=>f.net>0);
    const total=positive.reduce((sum,f)=>sum+f.net,0);
    const concentration=total?Math.max(...positive.map(f=>f.net))/total:1;
    const ratio=positive.length/states.length;
    const accelerating=states.filter(f=>f.acceleration>0).length/states.length;
    const allowed=states.length>=100&&ratio>=1/3&&accelerating>=.4&&concentration<.25;
    const industry=new Map();
    for(const [code,links] of members){
      const related=links.filter(l=>l.observed<date&&date<=l.until).map(l=>l.board[i]).filter(Boolean);
      if(related.length)industry.set(code,mean(related.map(f=>Number(f.net>0&&f.acceleration>0&&f.sum>0))));
    }
    return {date,allowed,industry,boards:states.length,ratio,accelerating,concentration};
  });
}

async function load(file,dates){
  const ids=new Map(dates.map((d,i)=>[d,i])),stocks=new Map();
  let count;
  for await(const line of readline.createInterface({input:fs.createReadStream(file)})){
    const row=JSON.parse(line);
    if(!Array.isArray(row)){count=row.files;continue;}
    const [code,raw]=row;
    if(stocks.has(code))throw Error('duplicate code '+code);
    const bars=new Array(dates.length);
    const band=/^(30[01]|68[89])/.test(code) ? .20 : /^(92|8|4)/.test(code) ? .30 : .10;
    const supplement='cache/market-replay-bars/'+code+'.json';
    if(fs.existsSync(supplement)){
      const data=read(supplement);
      if(data.code!==code||data.matches<5)throw Error('unverified supplement '+code);
      raw.push(...data.extra);
      raw.sort((a,b)=>a[0].localeCompare(b[0]));
    }
    for(const [date,open,high,low,close,volume,u,l,basis,legacy] of raw){
      const i=ids.get(date);
      if(i===undefined||basis!=='none')continue;
      if(bars[i])throw Error('duplicate date '+code);
      const prev=bars[i-1]?.close;
      const upper=u||(prev?Math.round(prev*(1+band)*100+1e-8)/100:null);
      const lower=l||(prev?Math.round(prev*(1-band)*100+1e-8)/100:null);
      bars[i]={open,high,low,close,volume,basis,legacy,upper,lower};
    }
    stocks.set(code,bars);
  }
  if(!count||count!==stocks.size)throw Error('incomplete freeze');
  return stocks;
}

function scan(stocks,days,offset){
  const market=rotation(days),coverage=[];
  const routes=[1,20,60];
  const picks=Object.fromEntries(routes.map(h=>[h,{base:[],filtered:[],defensive:[],repair:[]}]));
  for(const [t,day] of market.entries()){
    const i=offset+t;
    let n=0,legacy=0,up=0,active=0,eligible=0,mapped=0;
    const choices={1:[],20:[],60:[]};
    const defensive={1:[],20:[],60:[]};
    const repairs={1:[],20:[],60:[]};
    for(const [code,bars] of stocks){
      const b=bars[i];
      if(!b)continue;
      n++;if(b.legacy)legacy++;
      if(bars[i-1]){active++;if(b.close>bars[i-1].close)up++;}
      const f=features(bars,i);
      if(!f)continue;
      eligible++;
      const sector=day.industry.get(code);
      if(sector!=null)mapped++;
      for(const h of routes){
        const rank=score(b,f,h);
        if(rank!==null)choices[h].push({code,bars,rank,sector});
        const rank2=defensiveScore(b,f,h);
        if(rank2!==null && (sector==null||sector>=.5))defensive[h].push({code,bars,rank:rank2,sector});
        const rebound=repairScore(b,f,h);
        if(rebound!==null&&(sector==null||sector>=.5))repairs[h].push({code,bars,rank:rebound});
      }
    }
    const riskOn=day.allowed&&active>=5000&&up/active>=.4;
    const recovery=active>=5000&&recovering(coverage,{...day,breadth:up/active});
    const counts={};
    for(const h of routes){
      const list=choices[h].sort((a,b)=>b.rank-a.rank||a.code.localeCompare(b.code));
      counts[h]=list.length;
      picks[h].base.push(list.slice(0,8));
      picks[h].filtered.push(riskOn?list.filter(x=>x.sector==null||x.sector>=.5).slice(0,8):[]);
      const candidates=defensive[h].sort((a,b)=>b.rank-a.rank||a.code.localeCompare(b.code));
      picks[h].defensive.push(riskOn&&up/active<.8?candidates.slice(0,8):[]);
      picks[h].repair.push(recovery?repairs[h].sort((a,b)=>b.rank-a.rank||a.code.localeCompare(b.code)).slice(0,8):[]);
    }
    const {industry,...summary}=day;
    coverage.push({...summary,n,legacy,eligible,mapped,breadth:up/active,riskOn,recovery,counts});
  }
  return {coverage,picks};
}

async function run(){
  const index=read('cache/review-flows/sh000300.json');
  const days=index.slice(1).map(b=>b[0]);
  if(days.length!==120||days.some((d,i)=>nextTradingDay(index[i][0])!==d))throw Error('index calendar mismatch');
  const dates=[];
  for(let d='2025-12-01';d<=days.at(-1);d=nextTradingDay(d))if(isTradingDay(d))dates.push(d);
  const offset=dates.indexOf(days[0]);
  const stocks=await load('cache/market-replay-extended.jsonl',dates);
  const {coverage,picks}=scan(stocks,days,offset);
  const report={files:stocks.size,coverage,initialCash,rules,slippageBps:10,researchOnly:true,windows:{}};
  for(const [name,start,end] of [['development',0,35],['holdout',35,100],['stress',100,120],['extended',35,120],['whole',0,120]]){
    const dates=days.slice(start,end);
    const summary=report.windows[name]={from:dates[0],to:dates.at(-1),benchmark:round(pct(index[end][2],index[start][2])),
      riskOn:coverage.slice(start,end).filter(x=>x.riskOn).length};
    console.log(name,summary);
    for(const h of [1,20,60]){
      const results=summary[h]={};
      for(const version of h===1?['base','flow','defensive','repair']:['base','flow','exit','defensive','repair']){
        const signals=picks[h][version==='flow'||version==='exit'?'filtered':version].slice(start,end);
        const result=simulate(dates,signals,h,version==='exit'||version==='defensive',offset+start);
        const indexOpen=new Map(index.map(b=>[b[0],b[1]]));
        result.meanExcessPp=round(mean(result.trades.map(x=>x.netPct-pct(indexOpen.get(x.sell),indexOpen.get(x.buy)))));
        results[version]=result;
        console.log(h,version,...['entries','closed','timelyWinPct','winPct','netPct','maxDrawdownPct','missingMarks'].map(k=>result[k]));
      }
    }
  }
  fs.writeFileSync('cache/market-replay-extended-results.json',JSON.stringify(report,null,2));
}
module.exports={features,simulate,flowState,defensiveScore,recovering};
if(require.main===module)run().catch(err=>{console.error(err);process.exitCode=1;});
