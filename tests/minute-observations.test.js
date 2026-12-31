const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {archive,completed}=require('../lib/minute-observations');
const {execFileSync}=require('node:child_process');

const now=Date.parse('2026-12-25T10:01:30+08:00');
const row='2026-12-25 10:00,100,10,20,30,40';

test('开盘承接只使用09:46及时窗口，后续价格单独核对',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'stock-opening-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const rows=[],data=[];
  for(let m=31;m<=46;m++){
    rows.push('2026-12-25 09:'+m+','+m+',0,0,0,0');
    data.push('09'+m+' 10 '+m+' '+(1000*m));
  }
  const at=Date.parse('2026-12-25T09:47:10+08:00');
  await archive(root,'600001',rows,at,{date:'20261225',data});
  await archive(root,'600002',rows,at+60000,{date:'20261225',data});
  const {opening}=JSON.parse(execFileSync(process.execPath,
    [path.resolve(__dirname,'../scripts/audit-minute-wave.js'),'2026-12-25'],{cwd:root}));
  assert.deepEqual(opening,[{code:'600001',paired:null,aboveCost:true,flowRising:true,
    price:10,avg:10,net:46,change10:null,change30:null}]);
});

test('晚到资金修订只改变回看，不抹掉当时已确认的承接',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'stock-wave-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const rows=[],data=[];
  for(let i=0;i<16;i++){
    const minute=String(i).padStart(2,'0');
    const price=i<5?10:i<10?10.3:i<15?10.2:10.4;
    const volume=i<=5?100+i*100:i<=10?600+(i-5)*40:800+(i-10)*80;
    rows.push('2026-12-25 10:'+minute+','+(i-3)+',0,0,0,0');
    data.push('10'+minute+' '+price+' '+volume+' '+(volume*1020));
  }
  await archive(root,'600001',rows,now+15*60000,{date:'20261225',data});
  await archive(root,'600001',[rows[15].replace(',12,',',-12,')],now+16*60000);
  const positive=rows.map((s,i)=>s.replace(/,.*$/,','+(i+1)+',0,0,0,0'));
  await archive(root,'600002',positive,now+15*60000,{date:'20261225',data});
  await archive(root,'600003',positive,now+16*60000,{date:'20261225',data});
  const output=execFileSync(process.execPath,[path.resolve(__dirname,'../scripts/audit-minute-wave.js'),'2026-12-25'],{cwd:root});
  const {count,continuations,costTests,timelyStages,groups,firstSignals}=JSON.parse(output);
  assert.deepEqual(groups,{unknown:{symbols:2,hits:2}});
  assert.deepEqual(firstSignals.find(s=>s.code==='600002').kinds,['continuations','costTests']);
  assert.deepEqual(timelyStages,{turn:1,pull:1,dry:1,reclaim:1,costReady:2,flowHeld:1,
    tested:1,contracted:1,recovered:1});
  assert.deepEqual(costTests.map(r=>r.code),['600002']);
  assert.equal(costTests[0].laterBarPrice,null);
  assert.equal(costTests[0].priorFlow,null);
  const folder=path.join(root,'cache','cycle-updates','2026-12-24');
  await fs.mkdir(folder,{recursive:true});
  const f124=Date.parse('2026-12-24T15:00:00+08:00')/1000;
  const snapshot=async (name,row)=>{
    const file=path.join(folder,name+'.json');
    await fs.writeFile(file,JSON.stringify({[row.f12]:row}));
    await fs.utimes(file,f124,f124);
  };
  await snapshot('stocks-east',{f12:'600002',f100:'test',f62:12,f124});
  await snapshot('sectors-east',{f12:'BK1',f14:'test',f62:20,f124});
  const read=()=>JSON.parse(execFileSync(process.execPath,
    [path.resolve(__dirname,'../scripts/audit-minute-wave.js'),'2026-12-25'],{cwd:root}));
  const paired=read();
  assert.equal(paired.costTests[0].priorFlow.paired,true);
  assert.deepEqual(paired.groups.paired,{symbols:1,hits:1});
  await snapshot('sectors-east',{f12:'BK1',f14:'test',f62:20,f124:f124+86400});
  assert.equal(read().costTests[0].priorFlow,null);
  assert.deepEqual(continuations.map(r=>r.code),['600002']);
  assert.equal(count.wave,0);
  assert.equal(count.timelyWave,1);
});

test('分钟资金不记录未结束、跨日、重复或无效记录',()=>{
  assert.equal(completed([row,row],now).size,0);
  for(const bad of ['2026-12-25 10:01','2026-12-24 10:00','2026-12-25 09:60','2026-12-25 08:30'])
    assert.equal(completed([row.replace('2026-12-25 10:00',bad)],now).size,0);
  assert.equal(completed([row.replace('100','NaN')],now).size,0);
});

test('并发写入按分钟去重，修订另存，不覆盖首次观测',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'stock-minute-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const write=(line,ms=0)=>archive(root,'600001',[line],now+ms);
  assert.deepEqual(await Promise.all([write(row),write(row)]),[1,0]);
  assert.equal(await write(row.replace('100','120'),60000),1);
  const file=path.join(root,'data/minute-funds/2026-12-25/observations/600001.jsonl');
  const lines=(await fs.readFile(file,'utf8')).trim().split('\n').map(x=>JSON.parse(x));
  assert.equal(lines.length,2);
  assert.equal(lines[0].rows[0],row);
  assert.notEqual(lines[1].receivedAt,lines[0].receivedAt);
  const prices={date:'20261225',data:['1000 10 100','1001 11 200']};
  await archive(root,'600001',[row],now+120000,prices);
  await archive(root,'600001',[row],now+130000,prices);
  const items=(await fs.readFile(file,'utf8')).trim().split('\n').map(x=>JSON.parse(x));
  assert.equal(items.length,3);
  assert.deepEqual(items[2].bars,['1000 10 100']);
});
