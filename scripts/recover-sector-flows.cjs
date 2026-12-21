'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {clock,isTradingDay} = require('../lib/trade-time');

function verifiedSeries(data, code, dates) {
  if (data?.code !== code || !Array.isArray(data.klines)) throw Error('Unexpected sector response');
  const rows = new Map();
  for (const line of data.klines) {
    const [date,net] = line.split(',');
    if (!dates.has(date)) continue;
    if (!net?.trim() || !Number.isFinite(Number(net)) || rows.has(date)) throw Error('Invalid or duplicate sector date');
    rows.set(date,Number(net));
  }
  return rows;
}

function closeSnapshot(row, code, date) {
  const at = clock(row?.capitalObservedAt);
  return row?.code === code && row.boardType === 'industry' && row.capitalTradeDate === date
    && row.capitalEstimated === false && row.capitalStale === false && row.capitalIndependent !== false
    && row.capitalSource?.includes('东方财富') && at.date === date && at.minute >= 900
    && Number.isFinite(row.mainNetInflow);
}

async function recover() {
  const dates = new Set();
  for (let d = new Date('2026-06-26'); d <= new Date('2026-12-18'); d.setUTCDate(d.getUTCDate()+1)) {
    const date = d.toISOString().slice(0,10);
    if (isTradingDay(date)) dates.add(date);
  }
  if (dates.size !== 120) throw Error('Calendar mismatch');
  const output = {};
  for (const code of ['BK1342','BK1318']) {
    const url = 'https://push2his.eastmoney.com/api/qt/stock/fflow/daykline/get?secid=90.'+code+
      '&lmt=180&klt=101&fields1=f1,f2,f3,f7&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61,f62,f63';
    let rows = new Map(), error = null;
    try {
      const response = await fetch(url,{signal:AbortSignal.timeout(8000)});
      const json = await response.json();
      if (json.rc !== 0) throw Error('Business status '+json.rc);
      rows = verifiedSeries(json.data,code,dates);
    } catch (err) { error = err.cause?.code || err.message; }
    const records = [];
    for (const date of dates) {
      const file = path.join('cache','review-1218',date+'.json');
      const report = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : null;
      const archived = report?.tradeDate === date ? report.sectors?.find(row=>closeSnapshot(row,code,date)) : null;
      const net = rows.get(date);
      const status = archived && net !== undefined && net !== archived.mainNetInflow ? 'conflict'
        : net !== undefined ? 'history' : archived ? 'snapshot' : 'missing';
      records.push({date,status,history:net,snapshot:archived?.mainNetInflow,observedAt:archived?.capitalObservedAt});
    }
    const counts = {};
    for (const r of records) counts[r.status]=(counts[r.status]||0)+1;
    output[code]={url,error,counts,records};
    console.log(code,counts,error);
  }
  const file = path.join('cache','sector-flow-review-'+Date.now()+'.json');
  fs.writeFileSync(file,JSON.stringify(output,null,2),{flag:'wx'});
  console.log(file);
}
if (require.main===module) recover().catch(err=>{console.error(err);process.exitCode=1;});
module.exports={verifiedSeries,closeSnapshot};
