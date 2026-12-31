const {clock,isTradingDay} = require('./trade-time');
const {execFile} = require('node:child_process');
const path = require('node:path');

function dueSessions(last, now=Date.now()) {
  const {date,minute} = clock(now);
  const due = [];
  for(let t=Date.parse(last)+86400000; t<=Date.parse(date); t+=86400000) {
    const day = new Date(t).toISOString().slice(0,10);
    if(day===date && minute<930) break;
    if(isTradingDay(day)===null) throw new Error('交易日历待更新');
    if(isTradingDay(day)) due.push(day);
  }
  return due;
}

function refresh(dates,callback) {
  return execFile('python',['-B','-X','utf8','scripts/update_cycles.py',...dates],
    {cwd:path.resolve(__dirname,'..'), windowsHide:true,timeout:2700000},callback);
}

module.exports = {dueSessions,refresh};

if(require.main===module) {
  const fs = require('node:fs');
  const root = path.resolve(__dirname,'..');
  const file = path.join(root,'cache','cycle-signals.json');
  const last = fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')).date:'2026-12-18';
  const dates = dueSessions(last);
  const now=clock();
  if(now.minute>=930 && isTradingDay(now.date)===true && fs.existsSync(path.join(root,'data','research-qfq-2y','meta.json'))) {
    execFile(process.execPath,['scripts/fetch-research-qfq-2y.cjs','--as-of='+now.date],
      {cwd:root,windowsHide:true,timeout:2700000},(error,out,err)=>{
        fs.mkdirSync(path.join(root,'logs'),{recursive:true});
        fs.appendFileSync(path.join(root,'logs',now.date+'.log'),JSON.stringify({
          time:new Date(),action:'morning_prices',error:error?.message,out,err
        })+'\n');
      });
  }
  if(process.argv.includes('--refresh')) {
    if(!dates.length) dates.push(last);
    dates.push('--refresh');
  }
  if(dates.length) refresh(dates,(error,out,err)=>{
    const dir = path.join(root,'logs');
    fs.mkdirSync(dir,{recursive:true});
    fs.appendFileSync(path.join(dir,clock().date+'.log'),JSON.stringify({
      time:new Date(),action:'cycle_update',dates,error:error?.message,out,err
    })+'\n');
    if(error) process.exitCode=1;
  });
}
