'use strict';
// Probe missing dates for confirmed signals. Never assign a current session to a past date.
const fs=require('node:fs');
const dir=process.argv[2];
const signals=JSON.parse(fs.readFileSync(dir+'/received-minutes.json')).filter(r=>r.signal);
async function run(){
  const audit=[];
  for(const {code,date} of signals){
    const args=new URLSearchParams({secid:(code.startsWith('6')?'1.':'0.')+code,
      klt:'1',lmt:'0',beg:date.replaceAll('-',''),end:date.replaceAll('-',''),
      fields1:'f1,f2,f3,f7',fields2:'f51,f52,f53,f54,f55,f56'});
    const url='https://push2.eastmoney.com/webguest/api/qt/stock/fflow/kline/get?'+args;
    const row={code,date,url,at:new Date().toISOString()};
    audit.push(row);
    try{
      const res=await fetch(url,{headers:{Referer:'https://quote.eastmoney.com/'},signal:AbortSignal.timeout(6000)});
      if(!res.ok) throw Error('HTTP '+res.status);
      const {data}=await res.json();
      row.first=data?.klines?.[0]?.split(',')[0];
      if(data?.code!==code || data.klines?.length!==240 || !data.klines.every((line,i)=>{
        const [stamp,...values]=line.split(','),m=i+571+(i>=120?90:0);
        return stamp===date+' '+String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0') &&
          values.length===5 && values.every(x=>x.trim() && Number.isFinite(+x));
      })) throw Error('date or coverage mismatch');
      row.raw=data.klines;
    }catch(e){row.error=e.message;}
    console.log(code,date,row.first,row.error||'raw only');
    await new Promise(resolve=>setTimeout(resolve,400));
  }
  fs.writeFileSync(dir+'/backfill-'+Date.now()+'.json',JSON.stringify(audit));
}
run().catch(e=>{console.error(e.message);process.exitCode=1;});
