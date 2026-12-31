const fs=require('node:fs'), path=require('node:path');
const {clock}=require('../lib/trade-time');
const {settle}=require('../lib/dragon-paper');
const root=process.env.STOCK_ASSISTANT_DATA_ROOT || path.resolve(__dirname,'..');
const dir=path.join(root,'data','dragon-paper-v1');
const results=[];
for(const file of (fs.existsSync(dir)?fs.readdirSync(dir):[]).filter(s=>/^\d{4}-\d{2}-\d{2}\.json$/.test(s)).sort()){
  const day=JSON.parse(fs.readFileSync(path.join(dir,file)));
  const arm=code=>{
    let history;
    try { history=JSON.parse(fs.readFileSync(path.join(root,'data','market-history',code.slice(0,2),code+'.json'))); }
    catch(e){if(e.code!=='ENOENT')throw e;}
    return {code,...settle(day.date,history,clock().date)};
  };
  results.push({date:day.date,baseline:arm(day.baseline),challenger:arm(day.challenger)});
}
const pairs=results.filter(r=>r.baseline.status==='simulated' && r.challenger.status==='simulated');
console.log(JSON.stringify({sampleDays:results.length,changedSelections:results.filter(r=>r.baseline.code!==r.challenger.code).length,
  pairedFills:pairs.length,conditionalMeanDeltaPctPoints:pairs.length?pairs.reduce((n,r)=>n+r.challenger.netPct-r.baseline.netPct,0)/pairs.length:null,
  results},null,2));
