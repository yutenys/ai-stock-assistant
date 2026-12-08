const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {clock,isTradingDay} = require('../lib/trade-time');
const root = path.resolve(__dirname,'..');
const cwd = path.join(root,'cache/claw-local-20261208');
const archive = path.join(root,'data/claw-forward');
const slots = {1000:600,1305:785,1430:870,1630:990};

function valid(row,date,slot) {
  const at = String(row?.at ?? '').padStart(6,'0');
  const minute = Number(at.slice(0,2))*60 + Number(at.slice(2,4));
  return row?.date === date && row.replay_bias === false && row.vision_n > 0 &&
    Array.isArray(row.audit) && row.audit.length === row.vision_n &&
    (slot === '1000' ? row.mode === 'live' : row.mode === 'live_pm' && row.slot === slot) &&
    minute >= slots[slot] && minute < slots[slot]+3;
}
function run(slot,python) {
  const {date,minute} = clock();
  const dates = fs.existsSync(archive) ? fs.readdirSync(archive).filter(d=>
    /^\d{4}-\d{2}-\d{2}$/.test(d) && fs.existsSync(path.join(archive,d,'1000.json'))) : [];
  if (slot === 'status') { console.log(JSON.stringify({days:dates.length,target:20,dates})); return; }
  if (!Object.hasOwn(slots,slot)) throw Error('Unknown slot');
  if (isTradingDay(date)!==true || dates.length>=20 && !dates.includes(date)) return;
  const dir = path.join(archive,date);
  fs.mkdirSync(dir,{recursive:true});
  const file = path.join(dir,slot+'.json');
  if (fs.existsSync(file)) return;
  if (minute<slots[slot] || minute>=slots[slot]+3) {
    fs.appendFileSync(path.join(dir,'events.log'),new Date().toISOString()+' outside window '+slot+'\n'); return;
  }
  const call = (script,args) => {
    const r=spawnSync(python,['-X','utf8','bin/'+script+'.py',...args],{cwd,encoding:'utf8',windowsHide:true,
      timeout:slot==='1630'?900000:150000,env:{...process.env,PYTHONIOENCODING:'utf-8'}});
    fs.appendFileSync(path.join(dir,slot+'.log'),(r.stdout||'')+(r.stderr||''));
    if(r.error || r.status!==0) throw r.error || Error(script+' exit '+r.status);
    return r.stdout;
  };
  let record;
  if(slot==='1630'){
    call('daily_live',['evening']);
    record={date,slot,type:'reconciliation',missing:['1000','1305','1430'].filter(s=>!fs.existsSync(path.join(dir,s+'.json'))),
      note:'See log for individual data-source status; not a live sample.'};
  } else {
    call('spot_scan',['--log','--audit',...(slot==='1000'?[]:['--slot',slot])]);
    const rows=fs.readFileSync(path.join(cwd,'data/gate_log.jsonl'),'utf8').trim().split(/\r?\n/).map(s=>JSON.parse(s));
    record=rows.findLast(r=>valid(r,date,slot));
    if(!record) throw Error('No verified live sample for this slot');
    record.l5DirectVeto=[...record.A,...record.B].filter(r=>r.note?.includes('L5提示')).map(r=>r.code);
  }
  const tmp=file+'.'+process.pid+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify(record)); fs.renameSync(tmp,file);
}
if(require.main===module) run(process.argv[2],process.argv[3]||'python');
module.exports={valid};
