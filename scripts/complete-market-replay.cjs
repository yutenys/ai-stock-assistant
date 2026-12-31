'use strict';
const fs=require('node:fs');
const readline=require('node:readline');
const {setTimeout:wait}=require('node:timers/promises');
const dir='cache/market-replay-bars';
async function collect(code,bars){
  const symbol=(code.startsWith('6')?'sh':/^[489]/.test(code)?'bj':'sz')+code;
  const url='https://quotes.sina.cn/cn/api/jsonp_v2.php/var%20history=/CN_MarketDataService.getKLineData?symbol='+symbol+'&scale=240&ma=no&datalen=160';
  const response=await fetch(url,{headers:{Referer:'https://finance.sina.com.cn/'},signal:AbortSignal.timeout(8000)});
  const text=await response.text();
  const json=text.match(/var history=\((\[.*\])\);/s);
  if(!json)throw Error('no-data');
  const old=new Map(bars.filter(b=>b[8]==='none').map(b=>[b[0],b]));
  let matches=0;
  const extra=[];
  for(const r of JSON.parse(json[1])){
    if(r.day>'2026-12-18'||r.day<'2026-06-26')continue;
    const values=[+r.open,+r.high,+r.low,+r.close,+r.volume/100];
    if(!values.every(x=>Number.isFinite(x)&&x>0)||values[1]<Math.max(values[0],values[3])||values[2]>Math.min(values[0],values[3]))continue;
    const previous=old.get(r.day);
    if(previous){
      if(Math.abs(previous[4]-values[3])>.0001)throw Error('basis-conflict');
      matches++;
    }else extra.push([r.day,...values,0,0,'none',false]);
  }
  if(matches<5)throw Error('insufficient-overlap');
  fs.writeFileSync(dir+'/'+code+'.json',JSON.stringify({code,url,matches,extra}),{flag:'wx'});
}
async function run(){
  fs.mkdirSync(dir,{recursive:true});
  const work=[];
  for await(const line of readline.createInterface({input:fs.createReadStream('cache/market-replay-extended.jsonl')})){
    const row=JSON.parse(line);
    if(!Array.isArray(row))continue;
    const [code,bars]=row;
    if(!/^\d{6}$/.test(code)||fs.existsSync(dir+'/'+code+'.json'))continue;
    const recent=bars.filter(b=>b[0]>='2026-06-26'&&b[8]==='none');
    if(recent.length<120&&recent.length>=5)work.push([code,recent]);
  }
  const errors={};let current=0,done=0;
  async function worker(){
    while(current<work.length){
      const [code,bars]=work[current++];
      try{await collect(code,bars);}
      catch(err){const why=err.cause?.code||err.message;errors[why]=(errors[why]||0)+1;}
      if(++done%400===0)console.log(done,work.length,errors);
      if((errors['no-data']||0)>50&&done<100)throw Error('source unavailable');
      await wait(180);
    }
  }
  await Promise.all([worker(),worker(),worker(),worker()]);
  console.log({done,errors});
}
run().catch(e=>{console.error(e);process.exitCode=1;});
