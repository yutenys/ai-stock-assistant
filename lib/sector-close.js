const {clock} = require('./trade-time');

// The UI merges same-name boards. The replay archive must keep the original IDs.
function collectSectorClose(rows,day,previous={}) {
  let changed=false;
  const archive={...previous};
  for(const r of rows) {
    if(r.boardType!=='industry' || r.capitalStale || r.capitalEstimated ||
       !/^BK\d{4}$/.test(r.code) || !r.originalName || !Number.isFinite(r.mainNetInflow) ||
       r.windowContract?.provider!=='eastmoney' || r.capitalTradeDate!==day) continue;
    const timestamp=Date.parse(r.capitalObservedAt);
    const observed=clock(timestamp);
    if(observed.date!==day || observed.minute<900 ||
       archive[r.code]?.f124>=timestamp/1000) continue;
    archive[r.code]={f124:timestamp/1000,f14:r.originalName,f62:r.mainNetInflow,code:r.code};
    changed=true;
  }
  return changed ? archive : null;
}

module.exports={collectSectorClose};
