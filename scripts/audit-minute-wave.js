'use strict';
// Retrospective funnel. Timeliness is a separate check, not a fill assumption.
const fs=require('node:fs');
const path=require('node:path');
const {secondWave}=require('../lib/intraday-watch');
const {clock,isTradingDay}=require('../lib/trade-time');
const date=process.argv[2];
if(!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Expected YYYY-MM-DD');
const dir=path.join('data','minute-funds',date,'observations');
if(!fs.existsSync(dir)){
  console.log(JSON.stringify({date,status:'缺少同步分钟归档',count:null}));
  process.exit(0);
}
const start=Date.parse(date+'T00:00:00+08:00');
let prior=clock(start-86400000).date;
while(isTradingDay(prior)===false) prior=clock(Date.parse(prior)-86400000).date;
function priorSnapshot(name){
  const file=path.join('cache','cycle-updates',prior,name+'.json');
  if(isTradingDay(prior)!==true || !fs.existsSync(file) || fs.statSync(file).mtimeMs>=start+565*60000) return {};
  return JSON.parse(fs.readFileSync(file,'utf8'));
}
const stocks=priorSnapshot('stocks-east'),boards=Object.values(priorSnapshot('sectors-east'));
function priorFlow(code){
  const stock=stocks[code];
  const valid=x=>x && Number.isFinite(x.f62) && Number.isFinite(x.f124) && clock(x.f124*1000).date===prior;
  if(!valid(stock) || stock.f12!==code || !stock.f100) return null;
  const matches=boards.filter(b=>valid(b) && b.f14===stock.f100);
  if(matches.length!==1) return null;
  return {date:prior,industry:stock.f100,stockNet:stock.f62,sectorNet:matches[0].f62,
    paired:stock.f62>0 && matches[0].f62>0};
}
const count={symbols:0,bars:0,windows:0,timely:0,turn:0,pull:0,dry:0,reclaim:0,wave:0,timelyWave:0};
const cases=[],liveCases=[],continuations=[],costTests=[];
const timelyCodes=new Set();
const opening=[];
const timelyStages={turn:0,pull:0,dry:0,reclaim:0,costReady:0,flowHeld:0,tested:0,contracted:0,recovered:0};
for(const file of fs.readdirSync(dir).filter(f=>/^\d{6}\.jsonl$/.test(f))){
  const bars=new Map(),flows=new Map();
  const rows=fs.readFileSync(path.join(dir,file),'utf8').trim().split('\n').filter(Boolean)
    .map(line=>JSON.parse(line)).sort((a,b)=>Date.parse(a.receivedAt)-Date.parse(b.receivedAt));
  function apply(row,prices,funds){
    if(row.tradeDate!==date || row.code!==file.slice(0,6)) throw new Error(file);
    if(!Number.isFinite(Date.parse(row.receivedAt))) throw new Error('Invalid receipt time: '+file);
    for(const raw of row.rows){
      const t=60*Number(raw.slice(11,13))+Number(raw.slice(14,16));
      funds.set(t,raw);
    }
    for(const raw of row.bars || []){
      const [time,p,v,amount]=raw.split(' ');
      const t=60*Number(time.slice(0,2))+Number(time.slice(2));
      prices.set(t,[+p,+v,+amount]);
    }
  }
  for(const row of rows) apply(row,bars,flows);
  if(!bars.size) continue;
  count.symbols++;
  count.bars+=bars.size;
  let cursor=0;
  const prices=new Map(),funds=new Map();
  for(const end of [...bars.keys()].sort((a,b)=>a-b)){
    const times=Array.from({length:16},(_,i)=>end-15+i);
    if(!times.every(t=>bars.has(t)&&flows.has(t))) continue;
    count.windows++;
    const cutoff=start+(end+1)*60000;
    // Reconstruct the state just before the next completed bar, excluding later corrections.
    while(cursor<rows.length && Date.parse(rows[cursor].receivedAt)<cutoff+60000)
      apply(rows[cursor++],prices,funds);
    const timely=times.every(t=>prices.has(t)&&funds.has(t));
    if(timely){
      count.timely++;
      timelyCodes.add(file.slice(0,6));
      const observed=times.map(t=>funds.get(t));
      const live=secondWave(prices,observed,cutoff,end);
      const held=secondWave(prices,observed,cutoff,end,true);
      // Only use the cumulative amount and volume known at each leg. Do not infer missing volume units.
      const [a,b,c,d]=[15,10,5,0].map(n=>prices.get(end-n));
      const unit=file.startsWith('688')?1:100;
      const avg=bar=>bar[2]/(unit*bar[1]);
      const pull=c[1]-b[1],ratio=(d[1]-c[1])/pull;
      const net=observed.map(line=>Number(line.split(',')[1]));
      const contracted=pull>0 && pull<b[1]-a[1];
      const turn=net[0]<=0 && net[5]>0 && b[0]>a[0];
      const dip=turn && c[0]<=b[0]*.995;
      if(turn) timelyStages.turn++;
      if(dip) timelyStages.pull++;
      if(dip && contracted) timelyStages.dry++;
      if(dip && contracted && d[0]>=b[0]) timelyStages.reclaim++;
      const ready=[b,c,d].every(bar=>Number.isFinite(avg(bar)) && avg(bar)>0) &&
        times.every((t,i)=>!i || prices.get(t)[1]>=prices.get(t-1)[1]);
      // One fixed opening observation. Later prices are outcomes, never signal inputs.
      if(end===9*60+46 && ready && net.every(Number.isFinite) && d[0]>0){
        const code=file.slice(0,6);
        const later=n=>bars.get(end+n)?.[0]>0?bars.get(end+n)[0]/d[0]-1:null;
        opening.push({code,paired:priorFlow(code)?.paired??null,
          aboveCost:d[0]>=avg(d),flowRising:net[15]>0 && net[15]>net[10],
          price:d[0],avg:avg(d),net:net[15],change10:later(10),change30:later(30)});
      }
      const flowHeld=ready && net.every(n=>n>0) && net[15]>net[10] && net[10]>=.8*net[5];
      const tested=flowHeld && b[0]>avg(b) && c[0]<b[0] && Math.abs(c[0]/avg(c)-1)<=.003;
      const recovered=tested && contracted && d[0]>avg(d) && d[0]>c[0];
      if(ready) timelyStages.costReady++;
      if(flowHeld) timelyStages.flowHeld++;
      if(tested) timelyStages.tested++;
      if(tested && contracted) timelyStages.contracted++;
      if(recovered) timelyStages.recovered++;
      if(recovered && ratio>=1.5 && ratio<=4){
        costTests.push({code:file.slice(0,6),time:funds.get(end).slice(11,16),ratio,
          price:d[0],dipAverage:avg(c),netIncrease:net[15]-net[10],
          laterBarPrice:bars.get(end+2)?.[0]??null});
      }
      if(held) continuations.push({code:file.slice(0,6),time:funds.get(end).slice(11,16),...held});
      if(live){
        count.timelyWave++;
        liveCases.push({code:file.slice(0,6),time:funds.get(end).slice(11,16),...live});
      }
    }
    const [a,b,c,d]=[15,10,5,0].map(n=>bars.get(end-n));
    const net=n=>Number(flows.get(end-n).split(',')[1]);
    if(!(net(15)<=0 && net(10)>0 && b[0]>a[0])) continue;
    count.turn++;
    if(c[0]>b[0]*.995) continue;
    count.pull++;
    const pull=c[1]-b[1];
    if(!(pull>0 && pull<b[1]-a[1])) continue;
    count.dry++;
    if(d[0]<b[0]) continue;
    count.reclaim++;
    const wave=secondWave(bars,times.map(t=>flows.get(t)),cutoff,end);
    if(wave) count.wave++;
    cases.push({code:file.slice(0,6),time:flows.get(end).slice(11,16),ratio:(d[1]-c[1])/pull,timely,wave});
  }
}
const groups={},firstSignals=[];
for(const code of timelyCodes){
  const prior=priorFlow(code);
  const group=!prior?'unknown':prior.paired?'paired':prior.stockNet>0?'stockOnly':
    prior.sectorNet>0?'sectorOnly':'neither';
  const cohort=groups[group]??={symbols:0,hits:0};
  cohort.symbols++;
  const signals=[];
  for(const [kind,hits] of Object.entries({liveCases,continuations,costTests})){
    for(const hit of hits) if(hit.code===code){
      hit.priorFlow=prior;
      signals.push({kind,time:hit.time});
    }
  }
  if(!signals.length) continue;
  cohort.hits++;
  const time=signals.map(s=>s.time).sort()[0];
  firstSignals.push({code,group,time,kinds:signals.filter(s=>s.time===time).map(s=>s.kind)});
}
console.log(JSON.stringify({date,status:count.windows?'已核对':'缺少连续量价资金窗口',count,timelyStages,groups,opening,firstSignals,cases,liveCases,continuations,costTests},null,2));
