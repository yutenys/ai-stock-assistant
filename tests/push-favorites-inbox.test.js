const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {merge}=require('../lib/push-favorites-inbox');
const {queueDailyPicks,readPushInbox}=require('../lib/daily-push-favorites');
const entry={date:'2026-12-31',groups:[{name:'20261231推送',stocks:[{code:'600001',price:10}]}]};
test('incremental import preserves edits, original basis and unrelated state',()=>{
  const state={portfolio:[1],labels:[{name:'personal',stocks:[{code:'600001',pinned:true}]},
    {name:'20261231推送',stocks:[{code:'600001',price:9}]}]};
  const r=merge(state,[entry]);
  assert.equal(r.state.labels[1].stocks[0].price,9);
  assert.equal(r.state.labels[0].stocks[0].pinned,true);
  assert.deepEqual(r.state.portfolio,[1]);
  assert.equal(state.importedPushDates,undefined);
});
test('ack survives reload; deleted stock or label is never reimported',()=>{
  const state=JSON.parse(JSON.stringify(merge({labels:[]},[entry]).state));
  state.labels[0].stocks=[];
  assert.equal(merge(state,[entry]).changed,false);
  state.labels=[];
  assert.equal(merge(state,[entry]).state.labels.length,0);
  const next={...entry,date:'2027-01-04',groups:[{name:'20270104推送',stocks:[{code:'600002'}]}]};
  assert.equal(merge(state,[entry,next]).state.labels.length,1);
});
test('durable inbox survives stale app writes and repeated publishers never overwrite it',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'push-inbox-'));
  try{
    await fs.mkdir(path.join(root,'data'));
    const payload={todayDate:'2026-12-31',unifiedDailyPicks:{byHorizon:{short:[{code:'600001',name:'测试',price:10,unified:{}}]}}};
    await Promise.all([queueDailyPicks(root,payload),queueDailyPicks(root,payload)]);
    await fs.writeFile(path.join(root,'data','user-state.json'),JSON.stringify({labels:[]}));
    const entries=await readPushInbox(root);
    assert.equal(entries.length,1);
    assert.equal(merge({labels:[]},entries).state.labels[0].stocks.length,1);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(root,'data','user-state.json'))),{labels:[]});
  }finally{await fs.rm(root,{recursive:true,force:true});}
});
