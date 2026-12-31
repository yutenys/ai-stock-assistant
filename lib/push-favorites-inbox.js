(function(root){
  function merge(state,entries){
    const imported={...(state.importedPushDates || {})};
    const labels=(state.labels || []).map(l=>({...l,stocks:[...(l.stocks || [])]}));
    let changed=false;
    for(const entry of entries){
      if(imported[entry.date]) continue;
      for(const group of entry.groups){
        let label=labels.find(l=>l.name===group.name);
        if(!label){label={name:group.name,stocks:[]};labels.push(label);}
        const codes=new Set(label.stocks.map(s=>s.code));
        for(const stock of group.stocks) if(!codes.has(stock.code)){
          label.stocks.push(stock);codes.add(stock.code);
        }
      }
      imported[entry.date]=true;changed=true;
    }
    return {changed,state:{...state,labels,importedPushDates:imported}};
  }
  if(typeof module!=='undefined') module.exports={merge};
  else root.PushFavoritesInbox={merge};
})(globalThis);
