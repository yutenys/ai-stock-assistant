'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {once} = require('node:events');
const {isTradingDay} = require('../lib/trade-time');

// Compact one file at a time; never load every provider payload into the report worker.
async function freeze(output) {
  const root = 'data/market-history';
  const out = fs.createWriteStream(output,{flags:'wx'});
  await once(out,'open');
  let files=0;
  for(const file of fs.readdirSync(root,{recursive:true}).sort()){
    if(!/^\d{6}\.json$/.test(path.basename(file)))continue;
    const h=JSON.parse(fs.readFileSync(path.join(root,file)));
    if(path.basename(file)!==h.code+'.json')throw Error(file);
    const bars=[];
    for(const b of h.bars){
      if(b.date<'2025-12-01'||b.date>'2026-12-18'||!isTradingDay(b.date))continue;
      const legacy=b.isFinal==null && b.date<h.bars.at(-1).date && Boolean(h.source);
      if(!(b.isFinal===true||legacy) || ![b.open,b.high,b.low,b.close,b.volume].every(v=>Number.isFinite(v)&&v>0)
        || b.high<Math.max(b.open,b.close)||b.low>Math.min(b.open,b.close))continue;
      bars.push([b.date,b.open,b.high,b.low,b.close,b.volume,b.upperLimit||0,b.lowerLimit||0,b.adjustment||h.adjustment,legacy]);
    }
    if(!out.write(JSON.stringify([h.code,bars])+'\n'))await once(out,'drain');
    files++;
  }
  out.end(JSON.stringify({files})+'\n');
  await once(out,'finish');
  console.log({files,output});
}
freeze(process.argv[2]||'cache/market-replay-extended.jsonl').catch(err=>{console.error(err);process.exitCode=1;});
