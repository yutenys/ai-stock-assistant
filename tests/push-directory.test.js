const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const Module=require('node:module');

test('packaged app reads scheduler shared inbox and snapshot without moving favorites',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'stock-shared-'));
  const oldAppData=process.env.APPDATA,oldRoot=process.env.STOCK_ASSISTANT_DATA_ROOT;
  const originalLoad=Module._load;
  const handlers=new Map();
  const userData=path.join(root,'installed-app');
  try{
    process.env.APPDATA=root;
    delete process.env.STOCK_ASSISTANT_DATA_ROOT;
    Module._load=function(request,parent,isMain){
      if(request==='electron') return {
        app:{isPackaged:true,getPath:()=>userData,whenReady:()=>({then:()=>{}}),on:()=>{},quit:()=>{}},
        BrowserWindow:function(){},ipcMain:{handle:(key,value)=>handlers.set(key,value)},shell:{}};
      return originalLoad.call(this,request,parent,isMain);
    };
    const main=require('../main');
    Module._load=originalLoad;
    const shared=require('../lib/push-data-root').pushDataRoot();
    const {queueDailyPicks}=require('../lib/daily-push-favorites');
    await fs.mkdir(path.join(userData,'data'),{recursive:true});
    const favorites=path.join(userData,'data','user-state.json');
    await fs.writeFile(favorites,'{"labels":[{"name":"personal","stocks":[]}]}');
    const before=await fs.readFile(favorites,'utf8');
    await queueDailyPicks(shared,{todayDate:'2026-12-30',unifiedDailyPicks:{byHorizon:{short:[{code:'600001',price:10}]}}});
    assert.equal((await handlers.get('merge-morning-favorites')())[0].groups[0].stocks[0].code,'600001');
    const dir=path.join(shared,'cache','morning');
    await fs.mkdir(dir,{recursive:true});
    const snapshot={todayDate:'2026-12-30',prior:'2026-12-29',byHorizon:{short:[{code:'600001'}]}};
    await fs.writeFile(path.join(dir,'2026-12-30.json'),JSON.stringify(snapshot));
    assert.deepEqual(await main.readMorningSnapshot('2026-12-30'),snapshot);
    assert.equal(await fs.readFile(favorites,'utf8'),before);
  }finally{
    Module._load=originalLoad;
    if(oldAppData===undefined) delete process.env.APPDATA; else process.env.APPDATA=oldAppData;
    if(oldRoot===undefined) delete process.env.STOCK_ASSISTANT_DATA_ROOT; else process.env.STOCK_ASSISTANT_DATA_ROOT=oldRoot;
    await fs.rm(root,{recursive:true,force:true});
  }
});
