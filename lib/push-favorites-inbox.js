(function(root){
  function merge(state,entries){
    const safeState=state && typeof state==='object' ? state : {};
    const safeEntries=Array.isArray(entries) ? entries : [];
    const imported={...(safeState.importedPushDates || {})};
    const removed=new Set((Array.isArray(safeState.removedFavoriteEvents)?safeState.removedFavoriteEvents:[])
      .map(row=>row?.favoriteEventId).filter(Boolean));
    const labels=(Array.isArray(safeState.labels) ? safeState.labels : []).filter(l=>l && typeof l==='object').map(l=>({...l,stocks:Array.isArray(l.stocks)?[...l.stocks]:[]}));
    let changed=false;
    for(const entry of safeEntries){
      if(!entry || !entry.date || imported[entry.date]) continue;
      for(const group of (Array.isArray(entry.groups)?entry.groups:[])){
        if(!group || !group.name) continue;
        const stocks=(Array.isArray(group.stocks)?group.stocks:[])
          .filter(stock=>stock?.code && !removed.has(stock.favoriteEntrySnapshot?.favoriteEventId));
        if(!stocks.length) continue;
        let label=labels.find(l=>l.name===group.name);
        if(!label){label={name:group.name,stocks:[]};labels.push(label);}
        const codes=new Set(label.stocks.map(s=>s?.code).filter(Boolean));
        for(const stock of stocks) if(!codes.has(stock.code)){
          label.stocks.push(stock);codes.add(stock.code);
        }
      }
      imported[entry.date]=true;changed=true;
    }
    return {changed,state:{...safeState,labels,importedPushDates:imported}};
  }
  if(typeof module!=='undefined') module.exports={merge};
  else root.PushFavoritesInbox={merge};
})(globalThis);
