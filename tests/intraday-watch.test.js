const test=require('node:test');
const assert=require('node:assert/strict');
const {watchlist,assess,openingPairs,noticeGroups,firstMinute,openingContext,priorBreadth}=require('../lib/intraday-watch');

test('opening evidence requires matched funding and four consecutive same-clock bars',()=>{
  const row={code:'600001',industry:'金属',first:{status:'价升净流入',volume:200}};
  const prior='2026-12-24';
  const stock={f12:row.code,f62:-1,f124:Date.parse(prior+'T15:00:00+08:00')/1000};
  const sector={...stock,f14:row.industry};
  const days=[25,24,23,22,21].map(d=>({date:'202612'+d,data:['0931 10 '+(d===25?999:100)+' 100000']}));
  const read=()=>openingContext(row,prior,stock,sector,days);
  assert.equal(read().ratio,2);
  assert.equal(read().signal,'个股资金转正');
  row.first.status='已涨停';
  assert.equal(read().signal,null);
  row.first.status='价升净流入';
  sector.f124+=86400;
  assert.equal(read().signal,null);
  sector.f124=stock.f124;
  days.splice(2,1);
  assert.equal(read().ratio,null);
  assert.equal(read().signal,null);
});

test('breadth skips weekends and missing snapshots are unknown',async()=>{
  const load=date=>Object.fromEntries(Array.from({length:3000},(_,i)=>[String(600000+i),{TRADE_DATE:date,CHANGE_RATE:i<599?1:-1}]));
  const r=await priorBreadth('2026-12-21',load);
  assert.deepEqual(r.days.map(d=>d.date),['2026-12-21','2026-12-18','2026-12-17']);
  assert.equal(r.washout,true);
  assert.equal((await priorBreadth('2026-12-21',()=>load('2026-12-21'))).washout,null);
});
const q={code:'600001',name:'样本',tradeDate:'2026-12-25',quoteObservedAt:'2026-12-25T10:11:30+08:00',
  open:10,price:10.4,low:9.8,high:10.45,amount:204000000,volume:200000,changePct:4,
  snapshotVolumeRatio:2,upperLimit:11,boardNet:100};
const now=Date.parse(q.quoteObservedAt);
test('未结束的首分钟、错日或缺失资金不得确认，封板不视为可成交',()=>{
  const data={prices:{date:'20261225',data:['0931 11 100 110000']},flows:['2026-12-25 09:31,8000,0,0,0,0']};
  assert.equal(firstMinute(q.tradeDate,q,11,data,Date.parse('2026-12-25T09:31:59+08:00')),null);
  assert.equal(firstMinute(q.tradeDate,q,11,data,now).status,'已涨停');
  assert.equal(firstMinute(q.tradeDate,q,12,data,now).status,'价升净流入');
  assert.equal(firstMinute(q.tradeDate,q,12,{...data,flows:[]},now),null);
  assert.equal(firstMinute(q.tradeDate,q,12,{...data,flows:['2026-12-24 09:31,8000']},now),null);
});
test('开盘联动按同业去重，盘前公告排除未来发布时间和进展公告',()=>{
  const prior='2026-12-24';
  const stock={BOARD_NAME:'材料',TRADE_DATE:prior,CHANGE_RATE:-2};
  const valuation={'600001':stock,'600002':stock};
  const bar=[prior,1,2,3,4,5,6,5e8];
  const bars={'sh.600001':bar,'sh.600002':bar};
  const a={...q,prevClose:10,open:10.3}, b={...a,code:'600002'};
  const read=rows=>openingPairs(rows,prior,valuation,bars,now);
  assert.equal(read([a,a]).length,0);
  assert.equal(read([a,{...b,quoteObservedAt:'2026-12-25T09:24:00+08:00'}]).length,0);
  assert.deepEqual(read([a,b]),read([{...a,price:17,amount:0,high:18,low:1},b]));
  assert.equal(read([a,b]).length,2);
  const event={display_time:'2026-12-23 16:00:00:000',title:'股东增持股份计划',codes:[{stock_code:'600001'}],art_code:'AN1'};
  const groups=noticeGroups([event,event,{...event,art_code:'AN2',display_time:'2026-12-25 09:26:00:000'},
    {...event,art_code:'AN3',title:event.title+'进展公告'}],prior,valuation,bars,now);
  assert.equal(groups[0].events.length,1);
  assert.deepEqual(groups[0].peers.map(p=>p.code),['600002']);
});
const prices={date:'20261225',data:Array.from({length:11},(_,i)=>
  '10'+String(i).padStart(2,'0')+' '+(i<=5?10.3-.02*i:10.2+.04*(i-5))+' '+(i*100))};
const flows=['2026-12-25 10:05,500','2026-12-25 10:10,550','2026-12-25 10:11,-500'];

test('分组独立，涨停不挤占回踩，旧报价和未来数据不入池',()=>{
  const locked=Array.from({length:8},(_,i)=>({...q,code:String(600010+i),price:11,high:11,snapshotVolumeRatio:5}));
  const rows=watchlist([...locked,q,{...q,code:'123456',stale:true}],[],now);
  assert.equal(rows.length,5);
  assert.ok(rows.some(r=>r.code===q.code));
  assert.equal(watchlist([q],[],now+120001).length,0);
  assert.equal(watchlist([q],[],now-1).length,0);
  assert.equal(rows[0].boardNet,undefined);
});

test('二次放量必须先转正，再缩量回踩且资金不翻负',()=>{
  const bars=[],net=[];
  for(let i=0;i<=15;i++){
    const t=i<5?'095'+(5+i):String(995+i);
    const price=i<5?10:i<10?10.3:i<15?10.2:10.4;
    const volume=i<=5?100+i*100:i<=10?600+(i-5)*40:800+(i-10)*80;
    bars.push(t+' '+price+' '+volume);
    net.push('2026-12-25 '+t.slice(0,2)+':'+t.slice(2)+','+(i-3)+',0,0,0,0');
  }
  const run=(f=net,b=bars)=>assess(q,{prices:{date:'20261225',data:b},flows:f}).secondWave;
  assert.equal(run().ratio,2);
  assert.ok(!run(net.slice(1)));
  assert.ok(!run(net.concat(net[3])));
  assert.ok(!run(net.map((s,i)=>i===9?s.replace(',6,',',-6,'):s)));
  assert.ok(!run(net,bars.map(s=>s.replace(' 1200',' 1700'))));
  assert.ok(!run(net,bars.slice(1)));
});

test('确认只用已完成分钟，按累计净额差计算，必须有真实板块和量价证据',()=>{
  const valid=assess(q,{prices,flows});
  assert.equal(valid.net5,50);
  assert.equal(valid.flowTime,'10:10');
  assert.equal(valid.recovery.after,500);
  assert.equal(valid.confirmed,true);
  for(const update of [{price:11},{boardNet:0},{boardNet:null},{snapshotVolumeRatio:4.1},{amount:3e8}])
    assert.equal(assess({...q,...update},{prices,flows}).confirmed,false);
  for(const p of [{...prices,date:'20261224'},{...prices,data:prices.data.slice(1)},
      {...prices,data:prices.data.concat(prices.data[1])},{...prices,data:prices.data.map(r=>r.replace(/ [\d.]+ /,' 10.4 '))}])
    assert.equal(assess(q,{prices:p,flows}).confirmed,false);
  assert.equal(assess(q,{prices,flows:[]}).confirmed,false);
  assert.equal(assess({...q,quoteObservedAt:'2026-12-25T13:01:00+08:00'},{prices,flows}).confirmed,false);
});
