'use strict';
const fs=require('node:fs');
const {execFileSync}=require('node:child_process');
const {touchRecovery}=require('../lib/overnight-study');
const {completed}=require('../lib/minute-observations');
const {clock}=require('../lib/trade-time');

function doubleDip(rows,prev){
  const [a,b,c,d,e,f]=rows;
  if(rows.length!==6 || rows.some((r,i)=>!(r.net>0 && r.avg>0 && r.price>0) ||
     (i && (r.end!==rows[i-1].end+1 || r.volume<=rows[i-1].volume)))) return false;
  return a.price>=a.avg && b.price<b.avg && c.price>=c.avg && c.net>b.net &&
    d.price<c.price && d.price>b.price && d.volume-c.volume<b.volume-a.volume &&
    d.net>=b.net && e.net>d.net && f.net>e.net && f.net>c.net &&
    e.price>=e.avg && f.price>=f.avg && f.price>=c.price && f.price>=e.price &&
    f.price<=prev*1.02 && f.volume-d.volume>2*(d.volume-c.volume);
}

function swingDip(rows,prev){
  const n=rows.length;
  if(n<7) return false;
  const e=rows[n-2],f=rows[n-1];
  if(!(f.price<=prev*1.02 && f.price>=e.price && e.price>=e.avg && f.price>=f.avg && f.net>e.net)) return false;
  // Two local troughs separated by a recovery. Both pivots are already in the past.
  const lows=[];
  for(let i=n-2;i>=1 && lows.length<2;i--)
    if(rows[i-1].price>rows[i].price && rows[i].price<=rows[i+1].price) lows.push(i);
  if(lows.length!==2) return false;
  const [j,i]=lows,b=rows[i],d=rows[j];
  if(j>=n-2 || b.price>=b.avg || d.price<=b.price || d.net<=b.net || e.net<=d.net) return false;
  const top=Math.max(...rows.slice(i+1,j).map(r=>r.price));
  const peak=rows.findIndex((r,k)=>k>i && r.price===top);
  return top>d.price && f.price>=top && f.net>rows[peak].net &&
    (d.volume-rows[peak].volume)/(j-peak)<(rows[peak].volume-b.volume)/(peak-i) &&
    (f.volume-d.volume)/(n-1-j)>(d.volume-rows[peak].volume)/(j-peak);
}

function replay(date,code,prev,records,maxDelay=5,extended=false,useDip=false){
  let processed=-1;
  const bars=new Map(),funds=new Map(),unit=code.startsWith('688')?1:100;
  const tick=t=>String(Math.floor(t/60)).padStart(2,'0')+String(t%60).padStart(2,'0');
  const out={code,prev,touched:false,windows:0,signal:null,normal:null,stress:null,limits:[]};
  for(const r of records){
    const now=Date.parse(r.receivedAt),end=clock(now).minute-1;
    if(r.tradeDate!==date || r.code!==code || clock(now).date!==date) throw Error('session mismatch');
    const before=tick(end-1),prior=tick(end-2);
    const known=out.signal && processed===end-1 && bars.has(before) && funds.has(before) && funds.has(prior)
      ? {bar:bars.get(before),net:funds.get(before),prior:funds.get(prior)} : null;
    for(const s of r.bars||[]) bars.set(s.slice(0,4),s);
    for(const [k,v] of completed(r.rows,now)) funds.set(k.replace(':',''),v);
    const keys=Array.from({length:maxDelay+4},(_,i)=>tick(end-maxDelay-3+i));
    const bar=bars.get(tick(end));
    if(!bar || !funds.has(tick(end))) continue;
    if(end<=processed) continue;
    processed=end;
    const [,p,v]=bar.split(' ').map(Number);
    if(p>0 && p<=Math.floor(prev*99+1e-6)/100) out.touched=true;
    if(out.signal){
      const lag=end-out.signal.end;
      if(lag>(extended?20:5)) break;
      const qty=Math.round((v-Number(bars.get(before)?.split(' ')[2]))*unit);
      if(extended){
        const amount=Number(bar.split(' ')[3]);
        if(lag!==out.path.length+1 || end>=897 || !(qty>0 && p>0 && v>0 && amount>0)) break;
        out.path.push({end,price:p,shares:qty,net:Number(funds.get(tick(end)).split(',')[1]),avg:amount/(v*unit)});
      }
      if(lag>5) continue;
      if(known && lag>=2 && end<897 && qty>=0 && p>0){
        const net=Number(known.net.split(',')[1]);
        const [,price,volume,amount]=known.bar.split(' ').map(Number);
        out.limits.push({end,price:p,shares:qty,net,prior:Number(known.prior.split(',')[1]),
          above:amount>0 && volume>0 && price*volume*unit>=amount});
      }
      if(lag>=2 && end<897 && qty>=100*(unit===1?200:100)){
        for(const [key,slip] of [['normal',.001],['stress',.002]])
          if(!out[key] && p>0 && p*(1+slip)<out.signal.price-.005)
            out[key]={minute:tick(end),price:p,shares:qty};
      }
      continue;
    }
    if(useDip){
      const flexible=useDip==='swing';
      // A batch supplies context, never retroactive signal or fill times.
      const recent=[];
      for(let t=end;t>end-(flexible?20:6);t--){
        const key=tick(t);
        if(!bars.has(key)||!funds.has(key)) break;
        const [,price,volume,amount]=bars.get(key).split(' ').map(Number);
        const net=Number(funds.get(key).split(',')[1]);
        if(!(price>0 && volume>0 && amount>0 && net>0) ||
           (recent.length && volume>=recent[0].volume)) break;
        recent.unshift({price,volume,avg:amount/(volume*unit),net,end:t});
      }
      if(recent.length>=(flexible?7:6) && end<895){
        out.windows++;
        if((flexible?swingDip:doubleDip)(recent,prev)) out.signal={end,code,price:p,finalNet:recent.at(-1).net};
      }
      continue;
    }
    if(!keys.slice(-9).every(k=>bars.has(k)&&funds.has(k))) continue;
    out.windows++;
    for(let delay=5;delay<=maxDelay;delay++){
      const k=keys.at(-delay-1);
      if(!(Number(bars.get(k)?.split(' ')[1])<=prev*.99)) continue;
      const span=keys.slice(-delay-4);
      if(!span.every(s=>bars.has(s)&&funds.has(s))) break;
      const hit=touchRecovery(code,prev,{prices:{date:date.replaceAll('-',''),data:span.map(s=>bars.get(s))},
        flows:span.map(s=>funds.get(s))},now,delay);
      if(hit){
        out.signal={end,...hit};
        if(extended) out.path=[];
        break;
      }
    }
  }
  return out;
}

function frozenReview(date){
  const root='cache/overnight-history/'+date+'/resonance/';
  const {pool,events,freeze,createdAt,noticeAt}=JSON.parse(fs.readFileSync(root+'pool.json','utf8'));
  if(!freeze || !Array.isArray(events) || Date.parse(noticeAt)>Date.parse(createdAt) ||
     ![noticeAt,createdAt].every(at=>clock(at).date===date && clock(at).minute>=565 && clock(at).minute<570))
    throw Error('missing pre-open freeze');
  const rows=pool.map(({code,prev})=>{
    const file='data/minute-funds/'+date+'/observations/'+code+'.jsonl';
    const files=[file,root+'forward/'+file].filter(f=>fs.existsSync(f));
    const event=events.includes(code);
    if(!files.length) return {code,event,error:'no tape'};
    const records=files.flatMap(f=>fs.readFileSync(f,'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse))
      .sort((a,b)=>Date.parse(a.receivedAt)-Date.parse(b.receivedAt));
    return {event,...replay(date,code,prev,records,15,false,'swing')};
  });
  const summary={date,createdAt,checkedAt:new Date().toISOString(),pool:pool.length,missing:rows.filter(r=>r.error).length,
    usable:rows.filter(r=>r.windows>0).length,
    events:rows.filter(r=>r.event).length,signals:rows.filter(r=>r.signal).length,
    joint:rows.filter(r=>r.signal && r.event).length};
  fs.writeFileSync(root+'forward-'+Date.now()+'.json',JSON.stringify({summary,rows},null,2),{flag:'wx'});
  console.log(summary);
}

function run(date,prior,codes){
  if(prior==='--frozen') return frozenReview(date);
  const extended=prior==='--persistence';
  const dip=prior==='--swing'?'swing':prior==='--double-dip';
  const root='data/minute-funds/'+date,rows=[];
  if(codes.length){
    const bars=JSON.parse(fs.readFileSync('cache/cycle-updates/'+prior+'/snapshot.json')).bars;
    for(const code of codes){
      const b=bars[(code.startsWith('6')?'sh.':'sz.')+code];
      if(b?.[0]!==prior || !(+b[4]>0)) throw Error('invalid prior');
      const file=root+'/observations/'+code+'.jsonl';
      if(!fs.existsSync(file)){rows.push({code,error:'no tape'});continue;}
      const records=fs.readFileSync(file,'utf8').trim().split(/\r?\n/).map(JSON.parse)
        .sort((a,b)=>Date.parse(a.receivedAt)-Date.parse(b.receivedAt));
      rows.push(replay(date,code,+b[4],records,15));
    }
  }else{
    const text=execFileSync('python',['scripts/touch_tape.py',date],{encoding:'utf8',maxBuffer:96*1024*1024});
    for(const line of text.trim().split(/\r?\n/).filter(Boolean)){
      const {code,prev,prices,flows}=JSON.parse(line);
      const start=Date.parse(date+'T00:00:00+08:00');
      const records=flows.map((s,i)=>{
        const t=i+571+(i>=120?90:0);
        return {code,tradeDate:date,receivedAt:new Date(start+(t+1)*60000).toISOString(),
          bars:prices[i+1]?[prices[i+1]]:[],rows:[s]};
      });
      for(const maxDelay of dip?[15]:[5,15]) rows.push({maxDelay,...replay(date,code,prev,records,maxDelay,extended,dip)});
    }
  }
  const summary={date,mode:codes.length?'received':'retrospective',rows:rows.length,
    ...Object.fromEntries(['windows','touched','signal','normal','stress'].map(k=>[k,rows.filter(r=>r[k]).length]))};
  if(!codes.length && !dip){
    summary.byDelay=[5,15].map(maxDelay=>{
      const group=rows.filter(r=>r.maxDelay===maxDelay);
      return {maxDelay,symbols:group.length,...Object.fromEntries(['windows','touched','signal','normal','stress']
        .map(k=>[k,group.filter(r=>r[k]).length]))};
    });
  }
  console.log(summary,codes.length?rows:rows.filter(r=>r.signal).slice(0,3));
  const prefix=dip==='swing'?'swing-':dip?'double-dip-':extended?'persistence-':'slices-';
  fs.writeFileSync('cache/overnight-history/'+date+'/'+prefix+summary.mode+'.json',JSON.stringify({summary,rows},null,2));
}
if(require.main===module) run(process.argv[2],process.argv[3],process.argv.slice(4));
module.exports={replay,doubleDip,swingDip};
