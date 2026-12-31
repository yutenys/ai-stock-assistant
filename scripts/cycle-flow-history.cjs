// Backfill dated, publicly rounded amounts only when the page close agrees.
const fs=require('node:fs');
const {parseYyqyxFundFlowTable}=require('../lib/fund-flow-history');
const root='cache/cycle-updates';
const days=process.argv.slice(2);
const pending=new Map(), archive={};
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
for(const day of days){
  const folder=root+'/'+day;
  const valuations=read(folder+'/valuation.json');
  const file=folder+'/rounded.json';
  archive[day]=fs.existsSync(file)?read(file):{};
  const sina=read(folder+'/flows.json');
  for(const [code,r] of Object.entries(valuations)){
    const symbol=r.SECUCODE;
    const key=symbol.slice(-2).toLowerCase()+'.'+code;
    if(!r.CLOSE_PRICE || archive[day][code] || Number(sina[key]?.trade)===r.CLOSE_PRICE) continue;
    if(!pending.has(symbol)) pending.set(symbol,{});
    pending.get(symbol)[day]=r.CLOSE_PRICE;
  }
}
function save(){
  for(const day of days){
    const file=root+'/'+day+'/rounded.json';
    fs.writeFileSync(file+'.tmp', JSON.stringify(archive[day]));
    fs.renameSync(file+'.tmp',file);
  }
  console.log(done,pending.size,days.map(d=>Object.keys(archive[d]).length));
}
let done=0, stop=false,errors=0;
const jobs=pending.entries();
async function worker(){
  while(!stop){
    const job=jobs.next();
    if(job.done) return;
    const [symbol,prices]=job.value;
    const code=symbol.slice(0,6);
    try{
      const r=await fetch('https://www.yyqyx.com/s/'+symbol,{signal:AbortSignal.timeout(10000)});
      if([403,429].includes(r.status)) stop=true;
      if(!r.ok) throw Error(String(r.status));
      const html=await r.text();
      const closes=new Map([...html.matchAll(/<th scope="row">(\d{4}-\d\d-\d\d)<\/th><td[^>]*><b>([\d.]+)<\/b>/g)].map(m=>[m[1],Number(m[2])]));
      const single=html.match(/最新收盘价 ([\d.]+) 元（(\d{4}-\d\d-\d\d) 收盘）/);
      if(single && !closes.size) closes.set(single[2],Number(single[1]));
      for(const row of parseYyqyxFundFlowTable(html,code)){
        if(prices[row.date] && prices[row.date]===closes.get(row.date))
          archive[row.date][code]=row.mainNetInflow;
      }
    }catch(e){
      if(++errors<4) console.log(symbol,e.message);
      if(errors>20 && errors>done/2) stop=true;
    }
    if(++done%250===0) save();
    await new Promise(resolve=>setTimeout(resolve,100));
  }
}
Promise.all(Array.from({length:4},worker)).then(save);
