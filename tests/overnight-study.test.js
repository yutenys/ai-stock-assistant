const test=require('node:test');
const assert=require('node:assert/strict');
const {overnight,eligibility,confirm,restore,eventKind}=require('../lib/overnight-study');
const prior='2026-12-25',date='2026-12-28',code='600001';
const at='2026-12-28T09:26:00+08:00';
test('两源公告以较晚时间为准，拒绝歧义、跨截止时间及仅入库的记录',()=>{
  const {matchNotice}=require('../scripts/audit-release-pairs');
  const title='关于首次回购股份的公告';
  const n={art_code:'AN',title:'测试：'+title,codes:[{stock_code:code}],display_time:prior+' 16:00:00:123'};
  const item={id:'1',title,code,announcementTime:Date.parse(date+'T09:24:59+08:00')};
  const hit=rows=>matchNotice(n,rows,prior,date);
  assert.equal(hit([item]).knownBy,item.announcementTime);
  assert.equal(hit([item,item]),null);
  assert.equal(hit([{...item,announcementTime:null,storageTime:item.announcementTime}]),null);
  assert.equal(hit([{...item,announcementTime:item.announcementTime+1001}]),null);
  assert.equal(hit([{...item,code:'600002'}]),null);
});
test('历史回看只取同日重叠分钟，竞价无成交不抹掉全天',()=>{
  const {align}=require('../scripts/audit-event-history');
  const prices={date:'20261228',data:['0930 10 0 0.00','0931 10 100 1000','0932 10 200 2000']};
  const flow=date+' 09:31,20,0,0,10,10';
  const result=align(date,prices,[flow]);
  assert.equal(result.sessionBars,2);
  assert.equal(align(date,{...prices,data:[...prices.data,'1505 11 250 2700']},[flow]).sessionBars,2);
  assert.deepEqual([result.bars,result.flows,result.matched,result.windows,result.first],[2,1,1,0,null]);
  assert.throws(()=>align(date,prices,[flow,flow]),/bad flow/);
  assert.throws(()=>align(date,prices,[flow.replace(date,prior)]),/bad flow/);
  assert.throws(()=>align(date,{...prices,date:'20261225'},[flow]),/wrong session/);
});
test('公告入库时间不能替代发布时间，名称和代码必须精确匹配',()=>{
  const {verify}=require('../scripts/verify-notice-times');
  const r={id:'1',code,title:'首次回购公司股份',date};
  const d={announcementId:'1',secCode:code,announcementTitle:r.title,
    announcementTime:Date.parse(date+'T00:00:00+08:00'),storageTime:Date.parse(at)};
  assert.equal(verify(r,d).announcementTime,null);
  assert.equal(verify(r,{...d,announcementTime:Date.parse(at)}).announcementTime,Date.parse(at));
  assert.equal(verify(r,{...d,secCode:'600002'}),null);
  assert.equal(verify(r,{...d,announcementTitle:'进展'}),null);
});
const record={date,startedAt:at,observedAt:at,total:10,received:10};
test('二次支撑须低点抬高、资金回流、缩量后放量，确认前不能成交',()=>{
  const {replay}=require('../scripts/audit-touch');
  const prices=[10,9.90,9.99,10.01,9.95,10,10.02,10,9.97];
  const volumes=[500,700,1000,1300,1400,1600,1900,2300,2700];
  const rows=prices.map((p,i)=>({code,tradeDate:date,receivedAt:date+'T09:'+(32+i)+':05+08:00',
    bars:['09'+(31+i)+' '+p+' '+volumes[i]+' '+volumes[i]*998],
    rows:[date+' 09:'+(31+i)+','+[10,8,12,15,10,16,18,19,17][i]+',0,0,0,0']}));
  const run=r=>replay(date,code,10,r,15,false,'swing');
  const frozen=run(rows.slice(0,7));
  assert.equal(frozen.signal.end,577);
  const batch=rs=>({...rs.at(-1),bars:rs.flatMap(r=>r.bars),rows:rs.flatMap(r=>r.rows)});
  assert.deepEqual(run([batch(rows.slice(0,7))]).signal,frozen.signal);
  assert.equal(run([batch(rows)]).signal,null);
  assert.equal(run([batch(rows.slice(0,7)),batch(rows.slice(7))]).limits.length,0);
  assert.equal(run(rows).limits.length,1);
  assert.equal(run([batch(rows.slice(1,7))]).windows,0);
  assert.equal(frozen.normal,null);
  assert.deepEqual(run(rows).signal,frozen.signal);
  assert.equal(replay(date,code,10,rows,15,false,'swing').signal.end,577);
  const duplicate=rows.flatMap(r=>[r,r]);
  assert.deepEqual(replay(date,code,10,duplicate,15,false,'swing'),replay(date,code,10,rows,15,false,'swing'));
  assert.equal(replay(date,code,10,rows.slice(0,6),15,false,'swing').signal,null);
  assert.equal(run(rows).normal.minute,'0939');
  for(const i of [1,4,5]) assert.equal(run(rows.filter((_,j)=>j!==i)).signal,null);
  const change=(from,to)=>run(JSON.parse(JSON.stringify(rows).replace(from,to))).signal;
  assert.equal(change('0935 9.95','0935 9.85'),null);
  assert.equal(change('09:35,10','09:35,7'),null);
  assert.equal(change('0935 9.95 1400','0935 9.95 1600'),null);
});
test('盘前采集保留事件股，各行业只取昨日资金领先者，不重复采样',()=>{
  const {samplePool}=require('../scripts/collect-resonance');
  const pool=[['A','one',2],['B','one',1],['C','two',4],['D','two',8],['E','two',3]]
    .map(([code,industry,stock])=>({code,industry,stock}));
  assert.deepEqual(samplePool(pool,['D','B']).map(r=>r.code),['B','D','A']);
});
test('五日核验排除周末，迟到或缺失价格不填零，单独风险公告优先',()=>{
  const {followUp}=require('../lib/overnight-study');
  const old={date:prior,overnight:[{status:'五日观察',code,prevClose:10,events:[{kind:'回购方案'}]}]};
  const current={date,prior,overnight:[{code,events:[{kind:'首次回购'}]}]};
  const bars={'sh.600001':[prior,0,0,0,11,10,100]};
  const [item]=followUp([old],current,bars);
  assert.equal(item.age,1);
  const [paired]=followUp([{...old,indexClose:100}],{...current,indexClose:105},bars);
  assert.equal(paired.excess.toFixed(2),'5.00');
  assert.equal(item.excess,null);
  assert.equal(item.status,'已见首次回购');
  assert.equal(followUp([old],current,{})[0].close,null);
  assert.equal(followUp([old],{...current,overnight:[],riskCodes:[code]},bars)[0].status,'风险冲突');
});
test('媒体与政策不能当成公司成交，按昨日交易样本统计中位数',()=>{
  const news={source:'财经',title:'自动化设备测试厂商上调报价',publishedAt:date+'T08:50:00+08:00'};
  const [row]=sample([],[{...news,title:'工信部发布自动化设备实施方案'}]);
  assert.equal(eligibility(record,row),'五日观察');
  const bars={},valuation={};
  for(let i=0;i<6;i++){
    const c=String(600000+i);
    valuation[c]={BOARD_NAME:'自动化设备',TRADE_DATE:prior,SECURITY_NAME_ABBR:'测试厂商'};
    bars['sh.'+c]=[prior,0,0,0,100+i,100,i,4e8];
  }
  const {sectorMedians}=require('../lib/overnight-study');
  assert.equal(sectorMedians(prior,valuation,bars)[0].median.toFixed(2),'3.00');
  const media=overnight([],[news],prior,valuation,bars,{},[],at);
  assert.equal(media[0].events[0].kind,'涨价报道');
  assert.equal(eligibility(record,media[0]),'五日观察');
});
test('实施证据不重复升级，行业净流入排除自身和异日资金',()=>{
  const {gradeEvents}=require('../lib/overnight-study');
  const stocks={};
  for(let i=1;i<=6;i++){
    const f12=String(600000+i);
    stocks[f12]={f12,f100:'自动化设备',f62:i===1?100:i<=4?2:-1,f124:Date.parse(prior+'T15:00:00+08:00')/1000};
  }
  const r={...record,prior,overnight:sample([announcement])};
  gradeEvents(r,[],stocks);
  const item=r.overnight[0];
  assert.equal(item.status,'待承接');
  assert.deepEqual(item.breadth,{positive:3,count:5,net:4,wide:true});
  gradeEvents(r,[{date:prior,overnight:sample([announcement])}],stocks);
  assert.equal(item.grade,'重复线索');
  assert.equal(item.status,'五日观察');
  stocks['600002'].f124-=86400;
  gradeEvents(r,[],stocks);
  assert.equal(item.breadth.wide,null);
  assert.equal(item.status,'五日观察');
});
test('承接确认后仍采集穿价证据，失效后退出，观察轮换不占用确认名额',()=>{
  const {eventSweep}=require('../lib/overnight-study');
  const observedAt=date+'T10:00:15+08:00',now=Date.parse(observedAt);
  const watch=Array.from({length:30},(_,i)=>({code:String(i),status:'五日观察'}));
  const active={code:'A',status:'待承接'};
  const follow={code:'B',status:'待承接',retest:{observedAt,status:'二次承接确认，未成交'}};
  const r={date,overnight:[...watch,active,follow,{retest:{observedAt,status:'失效'}}]};
  const at=m=>eventSweep(r,now+m*60000);
  assert.deepEqual(at(3).slice(0,2),[follow,active]);
  assert.equal(at(4).length,14);
  assert.equal(at(5).length,13);
  assert.equal(new Set([...at(0),...at(1),...at(2)]).size,32);
});
test('浅回踩仅供诊断，承接后资金转弱或分钟缺失不成交',()=>{
  const {replayGraded}=require('../scripts/audit-overnight');
  const row={code,status:'待承接',prevClose:10,breadth:{wide:true}};
  const tape=[10.01,9.95,9.96,9.97,10,10.01,10.01].map((p,i)=>{
    const v=[1000,1200,1400,1450,1600,1800,2000][i];
    return {code,tradeDate:date,receivedAt:date+'T09:'+(32+i)+':04+08:00',
      bars:['09'+(31+i)+' '+p+' '+v+' '+v*999],
      rows:[date+' 09:'+(31+i)+','+[20,10,9,11,18,25,22][i]+',0,0,0,0']};
  });
  const stages={};
  assert.match(replayGraded(date,row,tape,stages).status,/资金未延续/);
  assert.equal(stages.flow,true);
  assert.equal(replayGraded(date,row,tape.slice(1),{}).status,'未确认');
  assert.equal(replayGraded(date,row,tape).status,'未确认');
});
test('触价后缩量止跌、资金回流并两次收于均价上方，缺失或未完成不算',()=>{
  const {touchRecovery}=require('../lib/overnight-study');
  const now=Date.parse(date+'T09:40:10+08:00');
  const flows=[],prices={date:'20261228',data:[]};
  const shares=[1000,1100,1200,1300,1340,1380,1420,1500,1580];
  for(let i=0;i<9;i++){
    const p=[9.98,9.95,9.92,9.88,9.89,9.9,9.91,9.97,9.98][i];
    prices.data.push('09'+(31+i)+' '+p+' '+shares[i]+' '+shares[i]*994);
    flows.push(date+' 09:'+(31+i)+','+[20,10,0,-10,-11,-12,-13,-5,10][i]+',0,0,0,0');
  }
  const hit=(f=flows,t=now)=>touchRecovery(code,10,{prices,flows:f},t);
  assert.equal(hit().price,9.98);
  assert.equal(require('../lib/overnight-study').firstRecovery(code,10,{prices,flows},now).delay,5);
  const {replay}=require('../scripts/audit-touch');
  const batch={tradeDate:date,code,receivedAt:new Date(now).toISOString(),bars:prices.data,rows:flows};
  const after=(minute,v)=>({tradeDate:date,code,receivedAt:date+'T09:'+(minute+1)+':10+08:00',
    bars:['09'+minute+' 9.80 '+v+' '+v*994],rows:[date+' 09:'+minute+',10,0,0,0,0']});
  const first=[batch,after(40,1750)];
  const {replayGraded}=require('../scripts/audit-overnight');
  const row={code,status:'待承接',prevClose:10,breadth:{wide:true}};
  const graded=rs=>replayGraded(date,row,[batch,...rs]);
  assert.match(graded([after(40,1750)]).status,/跌破/);
  const strong=(m,v,net)=>({...after(m,v),bars:['09'+m+' 9.99 '+v+' '+v*994],
    rows:[date+' 09:'+m+','+net+',0,0,0,0']});
  const recovery=[strong(40,1750,12),strong(41,2000,13)];
  assert.match(graded([strong(40,1750,9)]).status,/资金未延续/);
  assert.equal(graded(recovery).order,null);
  assert.equal(graded([...recovery,after(43,2300),after(44,2600)]).order.minute,'0944');
  assert.equal(graded([after(46,2500)]).status,'已过期');
  assert.equal(replay(date,code,10,first).normal,null);
  assert.equal(replay(date,code,10,[...first,after(41,1800)]).normal,null);
  assert.equal(replay(date,code,10,[...first,after(41,2000)]).normal.minute,'0941');
  assert.equal(hit(flows.slice(1)),null);
  assert.equal(hit(flows,now-60000),null);
  assert.equal(hit([...flows,flows[0]]),null);
  assert.equal(hit(flows.map(s=>s.replace('09:39,10','09:39,-6'))),null);
  prices.data[7]=prices.data[7].replace('9.97','9.93');
  assert.equal(hit(),null);
});
const announcement={display_time:'2026-12-27 15:00:00:100',art_code:'AN1',
  title:'首次回购公司股份的公告',codes:[{stock_code:code}]};
function sample(notices,news=[],sectorNet=8){
  const f124=Date.parse(prior+'T15:00:00+08:00')/1000;
  return overnight(notices,news,prior,{[code]:{BOARD_NAME:'自动化设备',TRADE_DATE:prior,SECURITY_NAME_ABBR:'测试'}},
    {'sh.600001':[prior,0,0,0,0,0,0,4e8]},
    {[code]:{f124,f12:code,f62:10,f100:'自动化设备'}},[{f124,f14:'自动化设备',f62:sectorNet}],at);
}
test('周末公告去重，负面冲突优先，严格隔夜区间',()=>{
  assert.equal(eventKind('关于回购A股股份的回购方案暨回购报告书'),'回购方案');
  assert.equal(eventKind('持股5%以上股东增持公司股份计划的公告'),'增持计划');
  assert.equal(eventKind('回购注销限制性股票的方案'),null);
  for(const display_time of ['2026-12-25 15:00:00','2026-12-28 09:25:00:001'])
    assert.deepEqual(sample([{...announcement,display_time}]),[]);
  const [row]=sample([announcement,announcement,{...announcement,title:'终止上市风险提示',art_code:'AN2'}]);
  assert.equal(row.events.length,1);
  assert.equal(eligibility(record,row),'风险冲突');
  assert.equal(eligibility(record,sample([announcement],[],-2)[0]),'资金不同向');
});
test('政策需有发布时间、来源和明确行业，缺页或迟到不确认',()=>{
  const n={source:'财经',title:'工信部发布自动化设备实施方案',publishedAt:'2026-12-27T10:00:00Z'};
  assert.deepEqual(sample([],[{...n,source:''}]),[]);
  const [row]=sample([],[n]);
  assert.equal(row.events[0].kind,'政策线索');
  assert.equal(eligibility({...record,received:9},row),'公告不全');
  assert.equal(eligibility({...record,observedAt:date+'T09:31:00+08:00'},row),'非开盘前终版');
});
test('资金转正后缩量回踩再放量，不能用未来分钟或缺失资金',()=>{
  const [row]=sample([announcement]);
  const now=Date.parse(date+'T09:47:12+08:00');
  const data=[],flows=[];
  for(let i=0;i<16;i++){
    const p=i<5?10:i<10?10.3:i<15?10.2:10.4;
    const v=i<=5?100+i*100:i<=10?600+(i-5)*40:800+(i-10)*80;
    data.push('09'+(31+i)+' '+p+' '+v+' '+(v*1020));
    flows.push(date+' 09:'+(31+i)+','+(i-3)+',0,0,0,0');
  }
  const minutes={prices:{date:'20261228',data},flows};
  assert.equal(confirm(record,row,minutes,now).ratio,2);
  const weak=data.slice();
  weak[14]=weak[14].replace('10.2 ','10.1 ');
  assert.equal(confirm(record,row,{...minutes,prices:{date:'20261228',data:weak}},now),null);
  const fading=flows.slice();
  fading[15]=date+' 09:46,10,0,0,0,0';
  assert.equal(confirm(record,row,{...minutes,flows:fading},now),null);
  const {align}=require('../scripts/audit-event-history');
  assert.equal(align(date,minutes.prices,flows,100).firstSustained,'09:46');
  assert.equal(align(date,minutes.prices,fading,100).firstSustained,null);
  assert.equal(require('../scripts/audit-event-history').align(date,minutes.prices,flows).stages.confirmed,1);
  assert.equal(confirm(record,row,minutes,now-60000),null);
  assert.equal(confirm(record,row,{...minutes,flows:flows.slice(1)},now),null);
  assert.equal(confirm(record,{...row,paired:null},minutes,now),null);
  const {entryEvidence}=require('../scripts/audit-overnight');
  row.hit=confirm(record,row,minutes,now);
  const signal={tradeDate:date,code,receivedAt:new Date(now-100).toISOString(),bars:data,rows:flows};
  const future={tradeDate:date,code,receivedAt:date+'T09:50:15+08:00',bars:['0948 10.3 2000','0949 10.2 5500'],rows:[]};
  assert.equal(entryEvidence(record,row,[signal]),null);
  assert.equal(entryEvidence(record,row,[{...signal,receivedAt:future.receivedAt},future]),null);
  const order=entryEvidence(record,row,[future,signal]);
  assert.equal(order.minute,'0949');
  assert.equal(order.price,10.2);
  assert.equal(order.shares,350000);
  const {stageEvidence}=require('../scripts/audit-overnight');
  const touch={...signal,receivedAt:date+'T09:33:05+08:00',bars:data.slice(0,2),rows:flows.slice(0,2)};
  const stage=(rows,qty=100)=>stageEvidence(date,code,rows,10.1,.001,qty);
  assert.equal(stage([touch,signal,future]).minute,'0949');
  assert.equal(stage([signal,future]),null);
  assert.equal(stage([touch,signal]),null);
  assert.equal(stage([touch,{...signal,rows:[]},future]),null);
  assert.equal(stage([touch,signal,future],200),null);
  assert.equal(entryEvidence(record,row,[signal,{...future,receivedAt:date+'T09:53:00+08:00'}]),null);
});
test('重启恢复盘前完整记录，保留首次承接',async t=>{
  const fs=require('node:fs/promises'),path=require('node:path');
  const dir=await fs.mkdtemp(path.join(require('node:os').tmpdir(),'event-test-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const r={...record,overnight:sample([announcement])};
  await fs.writeFile(path.join(dir,date+'-notices.jsonl'),JSON.stringify(r)+'\n'+JSON.stringify({...r,received:1}));
  await fs.writeFile(path.join(dir,date+'-event-hits.jsonl'),[1,2].map(price=>JSON.stringify({code,hit:{price}})).join('\n'));
  assert.equal((await restore(dir,date)).overnight[0].hit.price,1);
});
