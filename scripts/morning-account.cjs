'use strict';
const {boardLimitPct}=require('../lib/short-t1-alpha');
const fees=(amount,sell)=>Math.max(5,amount*.00025)+amount*(sell?.00051:.00001);

class Book {
  constructor(horizon,slip,exitRule='') {
    this.exitRule=exitRule;
    this.horizon=horizon;
    this.slip=slip;
    this.cash=this.peak=this.nav=100000;
    this.dd=0;
    this.positions=new Map();
    this.closed=[];
    this.days=new Set();
    this.skipped={};
    this.year={};
  }
  skip(key) { this.skipped[key]=(this.skipped[key]||0)+1; }
  step(date,bars,signals) {
    const short=['next','short'].includes(this.horizon);
    const slots=short?6:this.horizon==='mid'?8:10;
    // Do not recycle today's sale proceeds or infer a fill from an overnight gap.
    for(const {code,unified} of signals){
      if(this.positions.has(code) || this.positions.size>=slots){this.skip('occupied');continue;}
      const b=bars.get(code), plan=unified.executionPlan;
      if(!b || !b.prev || b.st!=='0' || !plan){this.skip('missingOrBlocked');continue;}
      const cap=boardLimitPct(code), limit=plan.limitBid || plan.entryHigh;
      if(b.o>=b.prev*(1+cap)-.005 || b.o<=b.prev*(1-cap)+.005 || !(limit>0)){
        this.skip('blocked');continue;
      }
      let price=b.o*(1+this.slip);
      if(price>limit){
        if(b.l*(1+this.slip)>=limit-.005){this.skip('notFilled');continue;}
        price=limit;
      }
      const qty=plan.riskSizing?.qty;
      const gross=price*qty, cost=gross+fees(gross,false);
      if(!(qty>0) || cost>this.cash){this.skip('budget');continue;}
      this.cash-=cost;
      this.days.add(date);
      const weak=short && b.c<=price && b.c>price*.99 && b.c<(b.h+b.l)/2;
      this.positions.set(code,{entry:date,qty,cost,mark:b.c,factor:b.factor,received:0,
        price,entryLow:b.l,risk:plan.invalidationPrice>0?price-plan.invalidationPrice:0,
        stop:plan.invalidationPrice,target:weak?Math.min(plan.targetPrice,price*1.015):plan.targetPrice,
        half:plan.partialTargetPrice,max:this.horizon==='next'?1:plan.holdDays,age:0});
    }
    for(const [code,p] of this.positions){
      if(p.entry===date) continue;
      p.age++;
      const b=bars.get(code);
      if(!b){this.skip('missingExit');continue;}
      const scale=b.factor/p.factor;
      const prior=p.mark/scale;
      p.price/=scale;
      p.risk/=scale;
      p.entryLow/=scale;
      p.qty*=scale;
      for(const key of ['stop','target','half']) if(p[key]) p[key]/=scale;
      p.factor=b.factor;
      p.mark=b.c;
      const cap=b.st==='1' && date<'2026-07-06' && boardLimitPct(code)===.1?.05:boardLimitPct(code);
      const floor=b.prev*(1-cap);
      if(b.h<=floor+.005){this.skip('locked');continue;}
      const sell=(raw,qty)=>{
        const gross=Math.max(floor,raw*(1-this.slip))*qty;
        const net=gross-fees(gross,true);
        this.cash+=net;
        p.received+=net;
        p.qty-=qty;
      };
      // With no intraday sequence, take the adverse path first.
      let reason='';
      if(p.failed && b.o>floor+.005){
        sell(b.o,p.qty);
        reason='failed';
      } else if(p.stop>0 && b.l<=p.stop){
        sell(Math.min(b.o,p.stop),p.qty);
        reason='stop';
      } else {
        if(p.half>0 && b.h>=p.half+.005){
          const q=Math.floor(p.qty/200)*100;
          if(q>=(code.startsWith('688')?200:100)) sell(Math.max(b.o,p.half),q);
          p.half=null;
        }
        if(p.target>0 && b.h>=p.target+.005){
          sell(Math.max(b.o,p.target),p.qty);
          reason='target';
        } else if(p.age>=p.max && b.c>floor+.005){
          sell(b.c,p.qty);
          reason='timeout';
        }
      }
      if(reason){
        this.closed.push({code,entry:p.entry,exit:date,age:p.age,reason,pnl:p.received-p.cost,cost:p.cost});
        this.positions.delete(code);
      } else if(p.risk>0){
        // Activate only after this bar has closed; never execute on the trigger bar.
        if(this.exitRule==='failure' && b.c<p.entryLow && b.c<prior && b.c<p.price-.5*p.risk) p.failed=true;
        if(this.exitRule==='protect' && b.c>=p.price+p.risk) p.stop=Math.max(p.stop,p.price);
      }
    }
    this.nav=this.cash+[...this.positions.values()].reduce((v,p)=>v+p.qty*p.mark,0);
    if(!Number.isFinite(this.nav)||this.cash<0) throw Error('invalid account '+date);
    this.peak=Math.max(this.peak,this.nav);
    this.dd=Math.min(this.dd,this.nav/this.peak-1);
    this.year[date.slice(0,4)]=this.nav;
  }
  stats(base) {
    const old=new Set(base.closed.map(t=>t.entry+t.code));
    const add=this.closed.filter(t=>!old.has(t.entry+t.code)).map(t=>t.pnl);
    const wins=this.closed.filter(t=>t.pnl>0 && (this.horizon!=='next'||t.age===1)).length;
    const entries=this.closed.length+this.positions.size;
    const round=n=>+n.toFixed(3);
    let last=100000;
    const annual={};
    for(const [year,nav] of Object.entries(this.year)){annual[year]=round(100*(nav/last-1));last=nav;}
    return {net:round(this.nav/1000-100),win:entries?round(100*wins/entries):null,dd:round(100*this.dd),
      entries,buyDays:this.days.size,pending:this.positions.size,added:add.length,
      exBest:add.length>1?round(add.reduce((a,b)=>a+b,0)-Math.max(0,...add)):null,annual,skipped:this.skipped};
  }
}
module.exports={Book};
