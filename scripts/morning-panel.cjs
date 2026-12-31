'use strict';
const fs=require('node:fs');
const {scoreClose}=require('./daily-morning-push.cjs');
const {boardLimitPct}=require('../lib/short-t1-alpha');
const dir=process.argv[2];
const meta=JSON.parse(fs.readFileSync('data/research-qfq-2y/meta.json'));
const factors=new Map(), stocks=new Map(), days={};
const actions=fs.readFileSync(dir+'/actions.csv','utf8').trim().split(/\r?\n/).map(s=>s.split(','));
let k=0;
for (const file of fs.readdirSync(dir).filter(f=>/^bars-\d+.csv$/.test(f)).sort()) {
  let date, active=[];
  function flush() {
    if (date && date>='2024-12-01') {
      const result=scoreClose(active,date,12);
      days[date]={...result,n:active.length};
      if(Object.keys(days).length%50===0) console.log(date,active.length);
    }
    active=[];
  }
  for(const line of fs.readFileSync(dir+'/'+file,'utf8').trim().split(/\r?\n/)){
    const [day,code,o,c,h,l,v,st]=line.split(',');
    if(date!==day){
      flush();
      date=day;
      while(k<actions.length && actions[k][1]<=day){
        const [key,,value]=actions[k++];
        factors.set(key,+value);
      }
    }
    const factor=factors.get(code)||1;
    let s=stocks.get(code);
    if(!s){
      s={code,name:meta[code]?.name || code,lim:boardLimitPct(code),bars:[],factor};
      stocks.set(code,s);
    }
    // Rebase only on the effective day; never use a later adjustment to select a stock.
    if(factor!==s.factor){
      for(const bar of s.bars) for(let j=1;j<=4;j++) bar[j]*=s.factor/factor;
      s.factor=factor;
    }
    s.bars.push([day,+o,+c,+h,+l,+v/100]);
    if(s.bars.length>160) s.bars.shift();
    if(st==='0' && s.bars.length>=80) active.push(s);
  }
  flush();
}
fs.writeFileSync(dir+'/wfo.json',JSON.stringify(days));
