'use strict';
const fs=require('node:fs');
const {Book}=require('./morning-account.cjs');
const {rankUnifiedDailyPicks}=require('../lib/unified-strategy-engine');
const {assess,overnight,closeData}=require('../lib/morning-context');
const dir=process.argv[2];
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const sessions=read(dir+'/sessions.json'), late=read(dir+'/late.json'), wfo=read(dir+'/wfo.json');
const dates=Object.keys(sessions).sort(), scenarios=['original','pool','expanded','risk','flow','morning'];
const books={}, coverage=[], picks={};
const regime=process.argv.includes('--regime');
const response=regime || process.argv.includes('--response');
const closes=new Map(), breadth=[];
if(regime) scenarios.push('pauseWeak','recoverWeak','failure','protect','downside','alwaysLow','lowProtect');
if(response) scenarios.push('separate','rejectFailedHigh');
const highs=new Map();
for(const h of response?['mid','long']:['next','short','mid','long']) for(const cost of [10,20]){
  books[h+cost]=Object.fromEntries(scenarios.map(n=>[n,new Book(h,cost/10000,n==='lowProtect'?'protect':n)]));
}
function* csv(name){
  for(const file of fs.readdirSync(dir).filter(f=>name.test(f)).sort()){
    for(const line of fs.readFileSync(dir+'/'+file,'utf8').trim().split(/\r?\n/)) if(line) yield line.split(',');
  }
}
function stream(gen){
  let row=gen.next().value;
  return (date,col,visit)=>{
    while(row && row[col]<=date){visit(row);row=gen.next().value;}
  };
}
const days=stream(csv(/^bars-\d+.csv$/)), actions=stream(csv(/^actions.csv$/)), flows=stream(csv(/^\d+.csv$/));
const factors=new Map(), lasts=new Map();
function prices(date){
  actions(date,1,([code,,value])=>factors.set(code,+value));
  const bars=new Map();
  days(date,0,([d,code,o,c,h,l,,st])=>{
    const factor=factors.get(code)||1;
    if(d===date) bars.set(code,{o:+o,c:+c,h:+h,l:+l,st,factor,prev:lasts.get(code)/factor});
    lasts.set(code,c*factor);
  });
  return bars;
}
function market(date,bars) {
  const direct=closeData('.',date);
  const data=late[date] || {};
  flows(date,0,([d,code,industry,net,sector])=>{
    if(d===date) data[code]=[industry,net===''?null:+net,sector===''?null:+sector];
  });
  if(direct.total) return direct;
  const byCode={},groups={};
  let up=0,down=0;
  for(const [code,b] of bars){
    if(!b.prev) continue;
    const change=100*(b.c/b.prev-1);
    if(change>0) up++;
    if(change<0) down++;
    const [industry,flow,sector]=data[code] || [];
    byCode[code]={change,price:b.c,industry,flow};
    if(!industry) continue;
    const g=groups[industry] ||= {moves:[],flow:sector,phase:'历史行业'};
    g.moves.push(change);
  }
  for(const g of Object.values(groups)){
    const a=g.moves.sort((a,b)=>a-b);
    g.count=a.length;
    g.width=a.filter(x=>x>0).length/g.count;
    g.median=(a[(g.count-1)>>1]+a[g.count>>1])/2;
    delete g.moves;
  }
  return {byCode,groups,up,down};
}
function notices(date,prior){
  const file='cache/overnight-history/'+date+'/notices.json';
  if(!fs.existsSync(file)) return null;
  const rows=read(file).list.flatMap(n=>(n.codes || []).map(c=>({code:c.stock_code,title:n.title,source:'公司公告',
    time:Date.parse(String(n.display_time).replace(' ','T').replace(/:(\d{3})$/,'.$1')+'+08:00')})));
  return overnight(rows,prior,date,Infinity);
}
prices('2024-12-30');
let bars=prices(dates[0]);
for(let i=1;i<dates.length;i++){
  const prior=dates[i-1], today=dates[i], panel=wfo[prior], close=market(prior,bars);
  const news=notices(today,prior);
  const input={todayDate:today,signalDate:prior,cycleSession:sessions[prior],multiHorizonDate:prior,
    multiHorizonPicks:panel.picks,regimeLabel:panel.regimeLabel,marketStats:panel.marketStats};
  const shortlist=Object.fromEntries(Object.entries(panel.picks).map(([h,rows])=>[h,rows.slice(0,3)]));
  const all={original:rankUnifiedDailyPicks({...input,multiHorizonPicks:shortlist,marketStats:null}),
    pool:rankUnifiedDailyPicks({...input,marketStats:null}),
    expanded:rankUnifiedDailyPicks(input),
    risk:rankUnifiedDailyPicks({...input,morningAssessment:()=>({priority:0})})};
  const ids=new Set([...Object.values(panel.picks),...Object.values(sessions[prior])].flat().map(x=>x.code));
  const related=(news||[]).filter(n=>ids.has(n.code));
  if(response){
    const blocked=new Set();
    for(const [code,b] of bars){
      const tail=highs.get(code) || [];
      const peak=tail.length===20?Math.max(...tail):Infinity;
      if(b.h*b.factor>peak && b.c*b.factor<peak && b.c<(b.h+b.l)/2) blocked.add(code);
      tail.push(b.h*b.factor);
      if(tail.length>20) tail.shift();
      highs.set(code,tail);
    }
    const exclude=groups=>Object.fromEntries(Object.entries(groups).map(([key,rows])=>
      [key,['short','1'].includes(key)?rows:rows.filter(r=>!blocked.has(r.code))]));
    all.rejectFailedHigh=rankUnifiedDailyPicks({...input,separateEvidence:true,
      multiHorizonPicks:exclude(panel.picks),cycleSession:exclude(sessions[prior]),
      morningAssessment:t=>assess({close,news:related},t)});
  }
  for(const key of ['flow','morning']){
    const ctx={close,news:key==='flow'?[]:related};
    all[key]=rankUnifiedDailyPicks({...input,morningAssessment:t=>assess(ctx,t)});
    if(response && key==='morning') all.separate=rankUnifiedDailyPicks({...input,separateEvidence:true,morningAssessment:t=>assess(ctx,t)});
  }
  const codes=key=>Object.values(all[key].byHorizon).map(list=>list.map(t=>t.code));
  if(regime){
    all.failure=all.protect=all.separate;
    const returns=[];
    for(const [code,b] of bars){
      const series=closes.get(code)||[];
      series.push(b.c*b.factor);
      if(series.length>21) series.shift();
      closes.set(code,series);
      if(series.length===21) returns.push(series.at(-1)/series[0]);
    }
    returns.sort((a,b)=>a-b);
    const median=returns[Math.floor(returns.length/2)];
    breadth.push(panel.marketStats.upRatio);
    if(breadth.length>5) breadth.shift();
    const weak=median<1 && breadth.reduce((s,x)=>s+x,0)<2.5;
    all.alwaysLow=all.separate;
    if(median>0){
      const risk=({code})=>{
        const s=closes.get(code);
        if(s?.length!==21 || !bars.has(code)) return Infinity;
        return s.slice(1).reduce((sum,p,i)=>sum+Math.min(0,p/s[i]-1)**2,0);
      };
      const ranked=rankUnifiedDailyPicks({...input,separateEvidence:true,topPerHorizon:16,
        morningAssessment:t=>assess({close,news:related},t)});
      for(const h of ['mid','long']){
        ranked.byHorizon[h]=ranked.byHorizon[h].sort((a,b)=>risk(a)-risk(b)).slice(0,4);
      }
      all.alwaysLow=ranked;
    }
    all.lowProtect=all.downside=weak?all.alwaysLow:all.separate;
    const recovered=r=>{
      const s=closes.get(r.code);
      return bars.has(r.code) && s?.length===21 && s.at(-1)/s[0]>median &&
        s.at(-1)>s.slice(-5).reduce((a,b)=>a+b,0)/5;
    };
    for(const key of ['pauseWeak','recoverWeak']){
      const filter=groups=>Object.fromEntries(Object.entries(groups).map(([h,list])=>
        [h,['1','short'].includes(h)?list:key==='pauseWeak'?[]:list.filter(recovered)]));
      all[key]=weak?rankUnifiedDailyPicks({...input,separateEvidence:true,
        multiHorizonPicks:filter(panel.picks),cycleSession:filter(sessions[prior]),
        morningAssessment:t=>assess({close,news:related},t)}):all.separate;
    }
  }
  picks[today]=Object.fromEntries(scenarios.map(n=>[n,codes(n)]));
  coverage.push({today,prior,stocks:panel.n,industries:Object.keys(close.groups).length,
    archive:!!news,related:related.length,changed:JSON.stringify(codes('morning'))!==JSON.stringify(codes('flow'))});
  bars=prices(today);
  for(const byScenario of Object.values(books)) for(const [key,book] of Object.entries(byScenario)){
    const h=book.horizon==='next'?'short':book.horizon;
    book.step(today,bars,all[key].byHorizon[h]);
  }
}
const stats={},trades={};
for(const [window,set] of Object.entries(books)){
  stats[window]={};trades[window]={};
  for(const [key,book] of Object.entries(set)){
    stats[window][key]=book.stats(regime?set.separate:set.original);
    trades[window][key]=book.closed;
  }
}
for(const [key,value] of Object.entries({stats,trades,coverage,picks}))
  fs.writeFileSync(dir+'/'+(regime?'regime-':response?'response-':'')+key+'.json',JSON.stringify(value,null,key==='stats'?2:0));
console.table(Object.fromEntries(Object.entries(stats).map(([k,v])=>[k,{old:v.original.net,...v.morning}])));
