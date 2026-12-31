'use strict';
const fs = require('node:fs');
const root = 'cache/multiyear';
const dir = root+'/sina';
fs.mkdirSync(dir, {recursive:true});
const number = x => x != null && String(x).trim() && Number.isFinite(Number(x)) ? Number(x) : '';
const codes = new Set(['1-liquid','20-defensive','60-defensive','1-bid','1-take15','1-broad15','1-broad30','60-pullback'].flatMap(key =>
  fs.readFileSync(root+'/all-'+key+'.csv','utf8').trim().split('\n').slice(1).map(x=>x.slice(0,6))));
if (process.argv.includes('--universe')) {
  for (const code of fs.readFileSync(root+'/universe.txt','utf8').trim().split(/\s+/)) codes.add(code);
}
const pending = [...codes].filter(c=>/^[036]\d{5}$/.test(c) && !fs.existsSync(dir+'/'+c+'.csv'));
let failed = 0, done = 0, stop = false;
async function worker() {
  while (!stop && pending.length) {
    const code = pending.shift();
    const symbol = (code.startsWith('6')?'sh':'sz')+code;
    const host = 'https://money.finance.sina.com.cn';
    try {
      const r = await fetch(host+'/quotes_service/api/json_v2.php/MoneyFlow.ssl_qsfx_zjlrqs?page=1&num=3100&sort=opendate&asc=0&daima='+symbol,
        {headers:{Referer:host+'/corp/go.php/vMS_MarketHistory/stockid/'+code+'.phtml'},signal:AbortSignal.timeout(18000)});
      if (r.status === 429 || r.status === 403) stop = true;
      if (!r.ok) throw Error(String(r.status));
      const data = await r.json();
      const rows = data.filter(x=>/^\d{4}-\d\d-\d\d$/.test(x.opendate) && x.opendate >= '2015-01-01' && x.opendate <= '2026-12-18');
      if (!rows.length || new Set(rows.map(r=>r.opendate)).size !== rows.length) throw Error('empty or duplicate');
      const tmp = dir+'/'+code+'.tmp';
      fs.writeFileSync(tmp,['code,day,trade,r0_net,cate_na', ...rows.map(x=>
        [code,x.opendate,number(x.trade),number(x.r0_net),number(x.cate_na)].join(','))].join('\n'));
      fs.renameSync(tmp,dir+'/'+code+'.csv');
      if (++done % 250 === 0) console.log({done,failed});
    } catch(e) {
      if (++failed <= 5) console.log(code,e.message);
      if (failed > 12 && failed > done/3) stop = true;
    }
    await new Promise(resolve=>setTimeout(resolve,250));
  }
}
Promise.all([worker(),worker(),worker()]).then(()=>console.log({done,failed,remaining:pending.length}));
