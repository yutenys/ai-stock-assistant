'use strict';
const fs = require('node:fs');
const csrc = process.argv.includes('--csrc');
const dir = 'cache/multiyear/'+(csrc?'sina-csrc':'sina-industries');
const base = 'https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/MoneyFlow.';
async function request(method) {
  const response = await fetch(base+method, {signal:AbortSignal.timeout(20000),
    headers:{Referer:'https://money.finance.sina.com.cn/moneyflow/'}});
  if (!response.ok) throw Error(String(response.status));
  return response.json();
}

async function main() {
  fs.mkdirSync(dir,{recursive:true});
  const type = csrc ? '2' : '0';
  const catalog = await request('ssl_bkzj_bk?page=1&num=300&sort=netamount&asc=0&fenlei='+type);
  const valid = csrc ? /^hangye_Z[A-Z]\d{0,2}$/ : /^new_\w+$/;
  const codes = new Map(catalog.filter(r=>r.cate_type===type && valid.test(r.category))
    .map(r=>[r.category,r.name]));
  if (!codes.size || codes.size!==catalog.length) throw Error('Unexpected Sina industry catalog');
  fs.writeFileSync(dir+'/names.json', JSON.stringify(Object.fromEntries(codes),null,2));
  for (const code of codes.keys()) {
    const file = dir+'/'+code+'.csv';
    if (fs.existsSync(file)) continue;
    let response;
    try {
      response = await request('ssl_bkzj_zjlrqs?page=1&num=3100&sort=opendate&asc=0&bankuai='+code);
    } catch (e) {
      if (['429','403'].includes(e.message)) throw e;
      console.warn(code,e.message);
      continue;
    }
    const rows = response.filter(r=>/^\d{4}-\d\d-\d\d$/.test(r.opendate) &&
      r.opendate>='2015-01-01' && r.opendate<='2026-12-18');
    if (!rows.length || new Set(rows.map(r=>r.opendate)).size!==rows.length) {
      console.warn('Empty or duplicate',code);
      continue;
    }
    const num = x => x!=null && String(x).trim() && Number.isFinite(Number(x)) ? Number(x) : '';
    fs.writeFileSync(file+'.tmp',['industry,day,r0_net,netamount', ...rows.map(r=>
      [code,r.opendate,num(r.r0_net),num(r.netamount)].join(','))].join('\n'));
    fs.renameSync(file+'.tmp',file);
    await new Promise(resolve=>setTimeout(resolve,350));
  }
  console.log(codes.size,'industries');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
