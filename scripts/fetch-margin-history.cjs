'use strict';
const fs = require('node:fs');

async function run() {
  const rows = [];
  for (let page = 1; ; page++) {
    const params = new URLSearchParams({
      reportName: 'RPTA_WEB_RZRQ_LSSH', columns: 'ALL', sortColumns: 'DIM_DATE,SCDM',
      sortTypes: '-1,1', pageNumber: page, pageSize: 500, source: 'WEB', client: 'WEB'
    });
    const {result} = await (await fetch('https://datacenter-web.eastmoney.com/api/data/v1/get?' + params,
      {signal: AbortSignal.timeout(30000)})).json();
    for (const r of result.data) {
      if (!['001', '007'].includes(r.SCDM) || !Number.isFinite(r.RZJME)) continue;
      if (Math.abs(r.RZJME - (r.RZMRE - r.RZCHE)) > 1) continue;
      rows.push([r.DIM_DATE.slice(0, 10), r.SCDM, r.RZJME]);
    }
    if (page >= result.pages) break;
  }
  if (new Set(rows.map(r => r.slice(0,2).join())).size !== rows.length) throw Error('Duplicate margin rows');
  fs.mkdirSync('cache/multiyear', {recursive:true});
  fs.writeFileSync('cache/multiyear/margin.csv', ['day,market,net', ...rows].join('\n'));
  console.log(rows.length, rows[0], rows.at(-1));
}
run().catch(e => { console.error(e); process.exitCode = 1; });
