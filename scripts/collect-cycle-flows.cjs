'use strict';
const fs = require('node:fs');
const { parseYyqyxFundFlowTable } = require('../lib/fund-flow-history');
const root = 'cache/multiyear';
const cutoff = '2026-12-18';

async function collect() {
  const rows = new Map();
  const conflicts = new Set();
  function add(source, code, day, net) {
    if (!Number.isFinite(net) || !/^\d{4}-\d\d-\d\d$/.test(day) || day > cutoff) return;
    const key = [source,code,day].join(',');
    if (rows.has(key) && rows.get(key) !== net) conflicts.add(key);
    rows.set(key,net);
  }
  const offline = process.argv.includes('--offline');
  const file = root+(offline?'/confirmed-flow.csv':'/main-flow.csv');
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file,'utf8').split('\n').slice(1)) {
      const [source,code,date,net] = line.split(',');
      if (source === 'rounded' && net) add(source,code,date,Number(net));
    }
  }
  const archives = 'data/fund-flow-history/';
  for (const provider of ['eastmoney-push2his','eastmoney-webguest','yyqyx-public-page']) {
    for (const code of fs.readdirSync(archives+provider)) {
      if (!/^[036]\d{5}$/.test(code)) continue;
      const dir = archives+provider+'/'+code+'/';
      for (const name of fs.readdirSync(dir).filter(n=>/^\d{4}\.json$/.test(n))) {
        const data = JSON.parse(fs.readFileSync(dir+name));
        for (const r of data.records) {
          if (r.phase !== 'historical-final' || r.amountUnit !== 'CNY' || r.code !== code || r.provider !== provider) continue;
          if (r.definitionId === 'eastmoney-main-order-day-v1') add('stock',code,r.tradeDate,r.mainNetAmount);
          if (r.definitionId === 'yyqyx-visible-main-rounded-v1') add('rounded',code,r.tradeDate,r.mainNetAmount);
        }
      }
    }
  }
  const sectors = 'cache/review-flows/';
  for (const name of fs.readdirSync(sectors).filter(n=>/^BK\d+\.json$/.test(n))) {
    for (const line of JSON.parse(fs.readFileSync(sectors+name))) {
      const [day,net] = line.split(',');
      if (net?.trim()) add('sector',name.split('.')[0],day,Number(net));
    }
  }
  const reports = 'cache/review-1218/';
  const codes = new Set();
  for (const f of fs.readdirSync(reports).filter(f=>f.startsWith('2026-12-') && f.endsWith('.json'))) {
    for (const {code} of JSON.parse(fs.readFileSync(reports+f)).all || []) {
      if (/^[036]\d{5}$/.test(code)) codes.add(code);
    }
  }
  let added = 0;
  for (const code of offline ? [] : codes) {
    if (rows.has('rounded,'+code+','+cutoff)) continue;
    try {
      const url = 'https://www.yyqyx.com/s/'+code+(code.startsWith('6')?'.SH':'.SZ');
      const response = await fetch(url,{signal:AbortSignal.timeout(6000)});
      if (!response.ok) throw Error('HTTP '+response.status);
      const list = parseYyqyxFundFlowTable(await response.text(),code,10);
      for (const r of list) {
        const count = rows.size;
        add('rounded',code,r.date,r.mainNetInflow);
        added += rows.size-count;
      }
    } catch (e) { console.warn(code,e.message); }
    await new Promise(resolve=>setTimeout(resolve,400));
  }
  for (const key of conflicts) rows.delete(key);
  fs.writeFileSync(file,['source,code,day,net', ...Array.from(rows,([key,n])=>key+','+n)].join('\n'));
  console.log({codes:codes.size,added,conflicts:conflicts.size,total:rows.size});
}
collect().catch(e=>{ console.error(e); process.exitCode=1; });
