const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const tradeTime=require('../lib/trade-time');
const source=fs.readFileSync(path.join(__dirname,'../renderer.js'),'utf8');

function harness(names, values={}) {
  const declarations=[...source.matchAll(/^(?:async )?function (\w+)\(/gm)];
  const code=names.map(name=>{
    const index=declarations.findIndex(match=>match[1]===name);
    assert.ok(index>=0,`Missing renderer function ${name}`);
    return source.slice(declarations[index].index,declarations[index+1]?.index ?? source.length);
  }).join('\n');
  const context=vm.createContext({notify(){},saveState(){},renderStocks(){},addLog(){},setTimeout,clearTimeout,
    TradeTime:{...tradeTime,executionWindow:()=>tradeTime.executionWindow('2026-09-15T10:00:00+08:00')},...values});
  vm.runInContext(code,context);
  return context;
}

test('早盘只复核上一交易日，报价过期、消息不全或大盘失效时不能放行',()=>{
  const c=harness(['cycleLiveWindow','reviewCycleRow'],{cycleToday:'2026-12-21'});
  const t=Date.parse('2026-12-21T10:00:00+08:00'),signal='2026-12-18';
  assert.ok(c.cycleLiveWindow(signal,t));
  assert.equal(c.cycleLiveWindow('2026-12-17',t),false);
  assert.equal(c.cycleLiveWindow(signal,t+5*3600000),false);
  const quote={price:9,tradeDate:c.cycleToday,quoteObservedAt:new Date(t).toISOString()};
  const market={...quote,breadth:{up:2000,down:2100}};
  const news={fetchedAt:quote.quoteObservedAt,news:[{title:'测试股份拟减持',publishedAt:'2026-12-21 10:01:00'}]};
  const row={bid:10,name:'测试股份',code:'600000'};
  const check=(q=quote,n=news,m=market)=>c.reviewCycleRow(row,signal,q,n,m,t);
  assert.equal(check().rank,0);
  assert.equal(check({...quote,price:10}).rank,2);
  assert.equal(check({...quote,stale:true}).rank,1);
  assert.equal(check({...quote,quoteObservedAt:new Date(t-121000).toISOString()}).rank,1);
  assert.equal(check(quote,{...news,errors:['timeout']}).rank,1);
  assert.equal(check(quote,news,null).rank,1);
  assert.equal(check(quote,news,{...market,breadth:{up:800,down:4200}}).rank,3);
  news.news.push({title:'测试股份拟减持',publishedAt:'2026-12-18 18:00:00'});
  assert.equal(check().rank,4);
  assert.equal(row.review,undefined);
});

test('融合策略区分筛选、入选与买入后计划，不泄漏未来目标',()=>{
  const c=harness(['cycleDiagnostics','cycleDetailHtml','cycleReason'],{
    cycleLabels:{1:'短线',20:'中线',60:'长线'},escapeHtml:String,yuan:String,
    cycleSessions:{'2026-12-23':{1:[{model:'shallow',code:'000001',bid:10,flowVote:1,weight:20}]},
      '2026-12-24':{1:[],20:[],60:[]}},
    cycleEvidence:{'2026-12-23':{20:['000001']},'2026-12-24':{exits:{'000001':{signal:'2026-12-23',targetPct:2}}}}
  });
  const past=c.cycleDetailHtml({code:'000001',cycleDate:'2026-12-23'},{tradeDate:'2026-12-24'},[]);
  assert.match(past,/前日股板同流入/);
  assert.match(past,/按限价 100 股需 1000/);
  assert.match(past,/通过筛选，未进前四/);
  assert.doesNotMatch(past,/模拟买入 · 信号日/);
  assert.match(c.cycleDetailHtml({code:'000001'},{tradeDate:'2026-12-25'},[]),/2026-12-24 模拟买入 · 信号日 2026-12-23/);
});

test('周期诊断只看过去20次开盘，历史信号与最新日线分列',()=>{
  const c=harness(['cycleDiagnostics','cycleDetailHtml','formatPct'],{
    cycleLabels:{1:'短线',20:'中线',60:'长线'},cycleSessions:{'2026-12-18':{1:[{code:'000001'}]}},
    escapeHtml:String,cycleReason:()=> '低开可达 3/20'
  });
  const rows=Array.from({length:66},(_,i)=>({date:String(100+i),open:100,close:100}));
  rows[45].open=95;
  rows[46].open=99;
  rows[65].open=98;
  assert.match(c.cycleDiagnostics(rows)[1],/可达 1\/20/);
  const historical=c.cycleDetailHtml({code:'000001',cycleDate:'2026-12-18'},{tradeDate:'2026-12-24'},rows);
  assert.match(historical,/2026-12-18 · 模拟入选/);
  assert.doesNotMatch(c.cycleDetailHtml({code:'000001'},{tradeDate:'2026-12-24'},rows),/模拟入选/);
});

test('综合分析保留三个周期的权重，数据不足不显示虚假分数',()=>{
  const {weights,composite}=require('../lib/composite-analysis');
  for(const row of Object.values(weights)) assert.equal(row.reduce((a,b)=>a+b,0),100);
  const context=harness(['compositeHtml'],{escapeHtml:String});
  const date='2026-12-22';
  const quote={tradeDate:date,price:22,open:23,low:21,high:24,amount:225000,volume:100,peRatio:25};
  const analysis={tradeDate:date,observationPhase:{phase:'closed'},ma20:21,volumeRatio:1,
    entryAssessment:{allowed:true},tradePlan:{rewardRisk:2}};
  const flow={current:{tradeDate:date,mainNetInflow:-100}};
  const input={analysis,quote,flow,market:{strong:true},risk:{status:'clear'}};
  const model=composite(input);
  assert.equal(model.stage,'兑现压力');
  assert.equal(model.vwap,22.5);
  assert.ok(model.scores.短线.score>0);
  assert.match(context.compositeHtml(model,true),/震荡：21.00/);
  assert.match(context.compositeHtml(model),/研究分/);
  for(const invalid of [{...quote,stale:true},{...quote,tradeDate:'2026-12-21'},{}]){
    const missing=composite({...input,quote:invalid});
    assert.equal(missing.scores.短线.score,null);
    assert.equal(missing.net,null);
    assert.equal(missing.scenarios.length,0);
  }
  flow.current.estimated=true;
  assert.equal(composite(input).net,null);
  analysis.observationPhase={phase:'intraday',observedAt:'2026-12-22T14:00:00+08:00'};
  quote.quoteObservedAt='2026-12-22T13:50:00+08:00';
  assert.equal(composite(input).scores.短线.score,null);
});

test('分钟净变化按时点做差，不跨午休、不取未来或陈旧资金',()=>{
  const {minuteEvidence}=require('../lib/composite-analysis');
  const date='2026-12-22';
  const flows=['2026-12-21 13:00,1000',date+' 11:30,20',date+' 13:10,-50',date+' 13:15,80',date+' 13:16,900'];
  const at=t=>minuteEvidence([],flows,date,date+'T'+t+':00+08:00');
  assert.deepEqual(at('13:15').changes,{5:130});
  assert.deepEqual(at('13:25').changes,{});
  assert.deepEqual(at('13:10').changes,{});
});

test('保存成功提示等待磁盘回执，失败时不误报成功',async()=>{
  const notices=[];
  let complete;
  const context=harness(['buildPersistedState','enqueueStateSnapshot','saveState'],{
    STORAGE_KEY:'test-state',labels:[],removedFavoriteEvents:[],activeLabel:'',labelSorts:{},portfolio:[],simulatedTrades:[],importedPushDates:[],
    labelStockSnapshot:value=>value,localStorage:{setItem(){}},addLog(){},notify:(message,type)=>notices.push({message,type}),
    window:{stockApi:{saveUserState:()=>new Promise(resolve=>{complete=resolve;})}}
  });
  const pending=context.saveState({successMessage:'标签保存成功'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(notices.length,0);
  complete({ok:true,file:'state.json'});
  assert.equal((await pending).ok,true);
  assert.deepEqual(notices,[{message:'标签保存成功',type:'success'}]);
  context.window.stockApi.saveUserState=async()=>({ok:false,error:'disk full'});
  const failed=await context.saveState({successMessage:'不应出现'});
  assert.equal(failed.ok,false);
  assert.equal(notices.some(item=>item.message==='不应出现'),false);
  assert.match(notices.at(-1).message,/disk full/);
});

test('浏览器缓存超限时仍继续保存磁盘文件',async()=>{
  let savedState=null;
  const context=harness(['buildPersistedState','enqueueStateSnapshot','saveState'],{
    STORAGE_KEY:'test-state',labels:[],removedFavoriteEvents:[],activeLabel:'',labelSorts:{},portfolio:[],simulatedTrades:[],importedPushDates:[],
    labelStockSnapshot:value=>value,localStorage:{setItem(){throw new Error('quota exceeded');}},addLog(){},notify(){},
    window:{stockApi:{saveUserState:async state=>{savedState=state;return {ok:true,file:'state.json'};}}}
  });
  const result=await context.saveState({successMessage:'保存成功'});
  assert.equal(result.ok,true);
  assert.equal(result.browserSaved,false);
  assert.equal(savedState.schemaVersion,3);
});

test('收藏持久化去除大型瞬时分析字段但保留跨标签独立基准',()=>{
  const context=harness(['compactFavoriteStock','labelStockSnapshot'],{latestMarketOverview:null});
  const original={code:'600001',name:'甲',price:12,changePct:2,analysis:{huge:'x'.repeat(1000)},
    rotationProfiles:[{members:Array(100).fill('x')}],favoriteBasePrice:10,favoriteAddedAt:'2026-11-01',
    favoriteEntrySnapshot:{signal:'待突破'},pinned:true};
  const saved=context.labelStockSnapshot({...original,price:13},original);
  assert.equal(saved.analysis,undefined);
  assert.equal(saved.rotationProfiles,undefined);
  assert.equal(saved.favoriteBasePrice,10);
  assert.equal(saved.favoriteAddedAt,'2026-11-01');
  assert.deepEqual(saved.favoriteEntrySnapshot,{signal:'待突破'});
  assert.equal(saved.pinned,true);
});

test('新行情到达后旧分析不能继续作为实时结论',()=>{
  const context=harness(['quoteSupersedesAnalysis']);
  assert.equal(context.quoteSupersedesAnalysis({tradeDate:'2026-11-09',analyzedAt:'2026-11-09T07:00:00Z',latestPrice:10},
    {tradeDate:'2026-11-10',quoteObservedAt:'2026-11-10T07:00:00Z',price:11}),true);
  assert.equal(context.quoteSupersedesAnalysis({tradeDate:'2026-11-10',analyzedAt:'2026-11-10T07:05:00Z',latestPrice:11},
    {tradeDate:'2026-11-10',quoteObservedAt:'2026-11-10T07:00:00Z',price:11}),false);
  assert.equal(context.quoteSupersedesAnalysis({tradeDate:'2026-11-10',analyzedAt:'2026-11-10T07:00:00Z',latestPrice:11},
    {tradeDate:'2026-11-10',quoteObservedAt:'2026-11-10T07:05:00Z',price:11,mainNetInflow:2e7}),true);
  assert.equal(context.quoteSupersedesAnalysis({tradeDate:'2026-11-10',analyzedAt:'2026-11-10T07:00:00Z'},
    {tradeDate:'2026-11-10',quoteObservedAt:'2026-11-10T07:05:00Z',price:11}),true);
});

test('环境观察卡片使用观察评分并展示当前环境限制',()=>{
  const context=harness(['recommendationCardHtml','compositeHtml'],{recommendationIndustry:()=>'',pctClass:()=>'',badgeClass:()=>'',
    yuan:String,formatPct:String,escapeHtml:String,recommendationCanslimText:()=>'',recommendationFactorText:()=>''});
  const html=context.recommendationCardHtml({code:'600001',name:'测试',signalScore:80,recommendationTier:'环境观察',
    executionTiming:{summary:'最早买入 2026-09-16；最早卖出 2026-09-17（T+1）'},
    holdingPeriod:'波段',dataConfidence:{label:'中等',available:4,total:6},
    entryAssessment:{allowed:false,status:'大盘偏弱，等待确认'}});
  assert.match(html,/观察评分 80/);
  assert.match(html,/大盘偏弱，等待确认/);
  assert.match(html,/波段/);
  assert.match(html,/数据可信度 中等 4\/6/);
  assert.match(html,/最早买入 2026-09-16.*最早卖出 2026-09-17/);
});

test('推荐首屏按行业选代表股，不让行业分组截断遮蔽其他方向',()=>{
  const context=harness(['recommendationIndustry','recommendationPreview']);
  const items=[...Array.from({length:6},(_,i)=>({code:`A${i}`,industry:'证券'})),
    ...Array.from({length:3},(_,i)=>({code:`B${i}`,industry:'多元金融'})),
    ...Array.from({length:3},(_,i)=>({code:`C${i}`,industry:'银行'})),{code:'D0',industry:'电力'}];
  const result=context.recommendationPreview(items,10);
  assert.equal(result.length,10);
  assert.equal(new Set(result.map(item=>item.industry)).size,4);
  assert.ok(result.some(item=>item.code==='D0'));
  assert.equal(items.length,13);
  assert.equal(context.recommendationPreview([...items,items[0]],20).length,13);
  assert.equal(context.recommendationPreview([],10).length,0);
});

test('全市场后台任务优先处理收藏、持仓和当前推荐且去重',()=>{
  const context=harness(['fullMarketResearchPriorityCodes'],{
    labels:[{stocks:[{code:'600001'},{code:'600002'}]}],
    portfolio:[{code:'600002'},{code:'600003'}],
    latestMarketRecommendations:[{code:'600004'}],
    latestMarketWatchRecommendations:[{code:'bad'}],
    latestMarketMomentumRecommendations:[{code:'600001'},{code:'600005'}]
  });
  assert.deepEqual([...context.fullMarketResearchPriorityCodes()],['600001','600002','600003','600004','600005']);
});

test('行情刷新后的后台分析按当前详情、持仓、当前标签和其余股票排序',()=>{
  const context=harness(['secondaryRefreshPriorityCodes'],{
    activeDetailCode:'600004',activeLabel:'行业A',
    portfolio:[{code:'600003',quantity:100},{code:'600005',quantity:0}],
    researchAccount:{positions:[{code:'600002',quantity:100}]},
    labels:[{name:'行业A',stocks:[{code:'600001'},{code:'600002'}]},
      {name:'行业B',stocks:[{code:'600006'}]}]
  });
  assert.deepEqual([...context.secondaryRefreshPriorityCodes(
    ['600001','600002','600003','600004','600005','600006','600007']
  )],['600004','600003','600002','600001','600006','600005','600007']);
});

test('推荐集中度按完整名单和共同轮动主题统计，不把首屏分散当作风险分散',()=>{
  const context=harness(['recommendationIndustry','recommendationConcentrationText']);
  const items=[{code:'1',industry:'证券',rotationProfiles:[{name:'券商概念'},{name:'券商概念'}]},
    {code:'2',industry:'多元金融',rotationProfiles:[{name:'券商概念'}]},
    {code:'3',industry:'电力'},{code:'4',industry:'行业待确认'}];
  const text=context.recommendationConcentrationText(items);
  assert.match(text,/3 个已确认行业/);
  assert.match(text,/券商概念 2\/4/);
  assert.match(text,/同向风险/);
  assert.equal(context.recommendationConcentrationText([]),'');
});

test('收藏复盘只使用入选快照，旧收藏不能用刷新后的信号补写归因',()=>{
  const stock={code:'600001',price:10,signal:'接近突破',holdingPeriod:'波段',recommendationModelVersion:'v11',recommendationContext:{news:{signal:'中性'}}};
  stock.industry='半导体';
  const context=harness(['favoriteOutcomeRows','compactFavoriteStock','labelStockSnapshot'],{labels:[],latestMarketOverview:{
    indices:[{code:'000001',name:'上证指数',price:100}], sectors:[{code:'BK0475',name:'半导体',price:200}]
  }});
  const saved=context.labelStockSnapshot(stock);
  stock.recommendationContext.news.signal='偏谨慎';
  context.latestMarketOverview={indices:[{code:'000001',name:'上证指数',price:110}],sectors:[{code:'BK0475',name:'半导体',price:220}]};
  context.labels=[{name:'版本批次',stocks:[{...saved,signal:'已反弹',recommendationModelVersion:'v12'},
    {code:'600002',signal:'已反弹',recommendationModelVersion:'v12'}]}];
  const rows=context.favoriteOutcomeRows();
  assert.equal(rows[0].signal,'接近突破');
  assert.equal(rows[0].recommendationModelVersion,'v11');
  assert.equal(rows[0].holdingPeriod,'波段');
  assert.equal(rows[0].benchmarkBasePrice,100);
  assert.equal(rows[0].benchmarkPrice,110);
  assert.equal(rows[0].industryBenchmarkBasePrice,200);
  assert.equal(rows[0].industryBenchmarkPrice,220);
  assert.equal(rows[0].recommendationContext.news.signal,'中性');
  assert.equal(rows[1].signal,'');
  assert.equal(rows[1].recommendationModelVersion,'');
  assert.equal(rows[1].recommendationContext,null);
});

test('持仓周期标签使用最新分析，并保留收藏时的周期快照',()=>{
  const stock={code:'600001',holdingPeriod:'波段',favoriteEntrySnapshot:{holdingPeriod:'中长线'}};
  const historyResult={analysis:{holdingPeriod:'短线',holdingProfile:{primary:'短线'}}};
  const context=harness(['stockHoldingPeriod','applyAnalysisClassification'],{
    stocks:[stock],labels:[{name:'关注',stocks:[{...stock}]}],detailHistoryCache:new Map([['600001',historyResult]]),
    currentViewSource:'label',updateStatusByQuote:()=> '等待确认'
  });
  assert.equal(context.stockHoldingPeriod(stock),'波段');
  assert.equal(context.stockHoldingPeriod(stock,historyResult),'短线');
  context.applyAnalysisClassification('600001');
  assert.equal(context.stocks[0].holdingPeriod,'短线');
  assert.equal(context.labels[0].stocks[0].holdingPeriod,'短线');
  assert.equal(context.labels[0].stocks[0].favoriteEntrySnapshot.holdingPeriod,'中长线');
});

test('大盘并发刷新共享正在执行的请求，完成后可重新刷新', async () => {
  const pending=[];
  const context=harness(['loadMarketOverview'],{marketOverviewPending:null,
    performMarketRefresh:()=>new Promise(resolve=>pending.push(resolve))});
  const first=context.loadMarketOverview(true);
  assert.equal(context.loadMarketOverview(true),first);
  assert.equal(pending.length,1);
  pending[0]({fresh:true});
  assert.equal((await first).fresh,true);
  assert.equal(context.marketOverviewPending,null);
  const next=context.loadMarketOverview(true);
  assert.equal(pending.length,2);
  pending[1]({fresh:true});
  await next;
});

test('大盘刷新通知区分核心行情与市场消息状态',()=>{
  const context=harness(['marketRefreshNotice']);
  const newsOnly=context.marketRefreshNotice({components:{
    indices:{status:'fresh'},breadth:{status:'fresh'},turnover:{status:'fresh'},news:{status:'unavailable'}
  }});
  assert.equal(newsOnly.type,'info');
  assert.match(newsOnly.message,/大盘行情已更新/);
  assert.match(newsOnly.message,/市场消息暂不可用/);

  const coreFailure=context.marketRefreshNotice({components:{
    indices:{status:'unavailable'},breadth:{status:'unavailable'},turnover:{status:'unavailable'},news:{status:'fresh'}
  }});
  assert.equal(coreFailure.type,'warn');
  assert.match(coreFailure.message,/核心行情更新失败/);

  const partial=context.marketRefreshNotice({components:{
    indices:{status:'partial',sampleCount:2,expectedCount:3},
    breadth:{status:'unavailable'},turnover:{status:'unavailable'},news:{status:'fresh'}
  }});
  assert.equal(partial.type,'warn');
  assert.match(partial.message,/部分更新/);
  assert.match(partial.message,/指数2\/3/);
  assert.match(partial.message,/全市场行情暂不可用/);
  assert.doesNotMatch(partial.message,/行情已更新/);
});

test('大盘自动刷新按交易阶段降频',()=>{
  const context=harness(['marketRefreshIntervalMs']);
  assert.equal(context.marketRefreshIntervalMs({phase:'morning'}),60_000);
  assert.equal(context.marketRefreshIntervalMs({phase:'opening-auction'}),60_000);
  assert.equal(context.marketRefreshIntervalMs({phase:'lunch'}),5*60_000);
  assert.equal(context.marketRefreshIntervalMs({phase:'closed'}),15*60_000);
  assert.equal(context.marketRefreshIntervalMs({phase:'holiday'}),30*60_000);
});

test('模拟交易拒绝未知方向和超范围数量，失败不修改持仓',()=>{
  const context=harness(['executeSimulatedTrade'],{
    portfolio:[],simulatedTrades:[],findStockByCode:()=>({code:'600001',name:'测试',price:10}),
    portfolioPosition:()=>null,document:{querySelector:()=>null}
  });
  assert.equal(context.executeSimulatedTrade('600001','hold',{quiet:true}),false);
  assert.equal(context.executeSimulatedTrade('600001','buy',{price:1e-300,amount:1e300,quiet:true}),false);
  assert.equal(context.portfolio.length,0);
  assert.equal(context.simulatedTrades.length,0);
});

test('旧持仓数值字符串不能使加仓数量发生字符串拼接',()=>{
  const position={code:'600001',quantity:'100',costPrice:'10',realizedPnl:0};
  const stock={code:'600001',name:'测试',price:10,recommendationModelVersion:'test-v1',recommendationContext:{news:{signal:'neutral'}}};
  const context=harness(['executeSimulatedTrade'],{
    portfolio:[position],simulatedTrades:[],findStockByCode:()=>stock,labels:[{name:'测试版本',stocks:[stock]}],
    portfolioPosition:()=>position,document:{querySelector:()=>null},nowText:()=>'',money:String
  });
  assert.equal(context.executeSimulatedTrade('600001','buy',{price:10,amount:1000,quiet:true,render:false}),true);
  assert.equal(position.quantity,200);
  assert.equal(position.costPrice,10);
  const snapshot=context.simulatedTrades[0].entrySnapshot;
  assert.equal(snapshot.modelVersion,'test-v1');
  assert.equal(snapshot.labels[0],'测试版本');
  stock.recommendationContext.news.signal='negative';
  assert.equal(snapshot.context.news.signal,'neutral');
});

test('普通模拟交易逐日锁定新买仓位，次交易日解锁，非交易时间拒绝',()=>{
  let at='2026-09-15T10:00:00+08:00';
  const context=harness(['executeSimulatedTrade'],{portfolio:[],simulatedTrades:[],
    TradeTime:{...tradeTime,executionWindow:()=>tradeTime.executionWindow(at)},
    findStockByCode:()=>({code:'600001',name:'测试',price:10}),
    portfolioPosition:()=>context.portfolio[0],document:{querySelector:()=>null},nowText:()=>at,money:String});
  const buy=()=>context.executeSimulatedTrade('600001','buy',{price:10,amount:1000,quiet:true,render:false});
  const sell=quantity=>context.executeSimulatedTrade('600001','sell',{price:10,quantity,quiet:true,render:false});
  assert.equal(buy(),true);
  assert.equal(sell(100),false);
  assert.equal(context.portfolio[0].quantity,100);
  at='2026-09-16T10:00:00+08:00';
  assert.equal(buy(),true);
  assert.equal(sell(200),false);
  assert.equal(sell(100),true);
  assert.equal(sell(100),false);
  at='2026-09-16T12:00:00+08:00';
  assert.equal(buy(),false);
  at='2026-09-17T15:10:00+08:00';
  assert.equal(sell(100),false);
  at='2026-09-18T10:00:00+08:00';
  assert.equal(sell(100),true);
});

test('旧持仓部分卖出不把剩余老仓重新锁定为当日买入',()=>{
  const position={code:'600001',quantity:300,costPrice:10,updatedAt:'2026-09-14T02:00:00Z'};
  const context=harness(['executeSimulatedTrade'],{portfolio:[position],simulatedTrades:[],
    findStockByCode:()=>({code:'600001',name:'测试',price:10}),portfolioPosition:()=>position,
    document:{querySelector:()=>null},nowText:()=>'',money:String});
  const sell=()=>context.executeSimulatedTrade('600001','sell',{quantity:100,price:10,quiet:true,render:false});
  assert.equal(sell(),true);
  assert.equal(sell(),true);
  assert.equal(position.quantity,100);
});

test('取消个股标签勾选后保存移除成员，其他股票不受影响',()=>{
  const stock={code:'600001',name:'测试',price:10};
  const context=harness(['compactFavoriteStock','labelStockSnapshot','saveStockLabels'],{
    labels:[{name:'甲',stocks:[stock,{code:'600002'}]},{name:'乙',stocks:[]}],activeLabel:'甲',stockLabelEditCode:stock.code,
    findStockByCode:()=>stock,document:{querySelectorAll:()=>[{dataset:{stockLabelName:'乙'}}]},
    $:()=>({value:''}),closeStockLabelPanel(){}
  });
  context.saveStockLabels();
  assert.equal(context.labels[0].stocks.length,1);
  assert.equal(context.labels[0].stocks[0].code,'600002');
  assert.equal(context.labels[1].stocks[0].code,stock.code);
});

test('个股分析过期缓存重新获取，强制刷新等待旧请求后发起新请求',async()=>{
  const pending=[];
  const context=harness(['analysisFreshness','withAnalysisSlot','fetchStockAnalysis'],{
    detailHistoryCache:new Map([['600001',{analyzedAt:'2020-01-01',old:true}]]),detailHistoryPending:new Map(),
    favoriteOutcomeRows:()=>[],applyAnalysisClassification(){},
    window:{stockApi:{fetchStockHistory:request=>new Promise(resolve=>pending.push({request,resolve}))}}
  });
  const stock={code:'600001',name:'测试'};
  const initial=context.fetchStockAnalysis(stock);
  assert.equal(pending.length,1);
  const forced=context.fetchStockAnalysis(stock,true);
  pending[0].resolve({analyzedAt:new Date().toISOString(),value:1});
  await initial;
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(pending.length,2);
  assert.equal(pending[1].request.force,true);
  pending[1].resolve({analyzedAt:new Date().toISOString(),value:2});
  assert.equal((await forced).value,2);
  assert.equal(context.detailHistoryPending.size,0);
});

test('个股分析共享三并发槽位并优先处理高优先级详情任务',async()=>{
  const context=harness(['withAnalysisSlot']);
  const started=[];
  const resolvers=new Map();
  const task=(name,priority)=>context.withAnalysisSlot(()=>new Promise(resolve=>{
    started.push(name);
    resolvers.set(name,resolve);
  }),priority);
  const promises=[task('a',0),task('b',0),task('c',0),task('low',1),task('detail',100)];
  assert.deepEqual(started,['a','b','c']);
  resolvers.get('a')();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(started,['a','b','c','detail']);
  resolvers.get('b')();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(started,['a','b','c','detail','low']);
  ['c','detail','low'].forEach(name=>resolvers.get(name)());
  await Promise.all(promises);
  assert.equal(context.withAnalysisSlot.active,0);
});

test('个股分析超时会释放并发槽位并继续后续任务',async()=>{
  const context=harness(['withAnalysisSlot'],{setTimeout,clearTimeout});
  context.withAnalysisSlot.timeoutMs=10;
  await assert.rejects(context.withAnalysisSlot(()=>new Promise(()=>{})),/超时/);
  const value=await context.withAnalysisSlot(()=>Promise.resolve('next'));
  assert.equal(value,'next');
  assert.equal(context.withAnalysisSlot.active,0);
});

test('当天未完成K线在图表说明中显示最新价格，不称收盘价',()=>{
  const context=harness(['chartChangePct','chartMetaText'],{yuan:value=>`¥${value}`,formatPct:value=>`${value?.toFixed(2)}%`});
  const meta=context.chartMetaText({source:'腾讯不复权日K',rows:[
    {time:'2026-10-21',close:10},{time:'2026-10-22',close:10.2,isFinal:false}
  ]},'day',null);
  assert.match(meta,/最新 ¥10\.2 · 涨跌 2\.00%/);
  assert.match(meta,/当期未完成/);
  assert.doesNotMatch(meta,/收盘/);
});

test('持仓风险按原失效条件判断，不用今日推荐缺席推导卖出',()=>{
  const context=harness(['portfolioMetrics','portfolioRiskAssessment'],{yuan:value=>`¥${value}`});
  const position={quantity:100,costPrice:10,lastPrice:8.5,realizedPnl:0};
  const breached=context.portfolioRiskAssessment(position,{quoteObservedAt:'2026-09-11T07:00:00.000Z'}, {analysis:{tradeDate:'2026-09-11',tradePlan:{invalidationPrice:9}}});
  assert.equal(breached.label,'策略失效');
  position.lastPrice=9.5;
  const unknown=context.portfolioRiskAssessment(position,{quoteObservedAt:'2026-09-11T07:00:00.000Z'},null);
  assert.equal(unknown.label,'待分析');
  assert.match(unknown.summary,/不能用推荐缺席/);
});

test('缺少现价不按成本伪造平盘，旧分析不能判断最新持仓',()=>{
  const context=harness(['favoriteIndexes','portfolioStock','portfolioMetrics','portfolioRiskAssessment'],{yuan:value=>`¥${value}`,stocks:[],labels:[]});
  const missing={quantity:100,costPrice:10,lastPrice:0};
  assert.equal(context.portfolioMetrics(missing).floatingPnl,null);
  assert.equal(context.portfolioRiskAssessment(missing,{},null).label,'行情待刷新');
  assert.equal(context.portfolioStock({code:'600001',name:'测试',...missing}).price,null);
  assert.equal(context.portfolioRiskAssessment({quantity:100,costPrice:10,lastPrice:8.5},{},
    {analysis:{tradeDate:'2026-10-28',tradePlan:{invalidationPrice:9}}}).label,'行情时点待核验');
  const stale={quantity:100,costPrice:10,lastPrice:8.5};
  const risk=context.portfolioRiskAssessment(stale,{quoteObservedAt:'2026-10-28T07:00:00.000Z'},
    {analysis:{tradeDate:'2026-10-27',tradePlan:{invalidationPrice:9}}});
  assert.equal(risk.label,'分析待刷新');
});

test('行情交易日新于分析时，当前结论立即标记过期',()=>{
  const context=harness(['analysisFreshness']);
  const stale=context.analysisFreshness(
    {tradeDate:'2026-11-04',quoteObservedAt:'2026-11-04T15:00:00+08:00'},
    {analysis:{tradeDate:'2026-11-03',latestTradeDate:'2026-11-03'},analyzedAt:'2026-11-03T15:10:00+08:00'}
  );
  assert.equal(stale.status,'stale');
  assert.match(stale.reason,/分析仍截至2026-11-03/);
  assert.equal(context.analysisFreshness({tradeDate:'2026-11-04'},
    {analysis:{tradeDate:'2026-11-04'}}).status,'current');
  assert.equal(context.analysisFreshness({tradeDate:'2026-11-04'},null).status,'missing');
});

test('行业集中度跳过缺价持仓',()=>{
  const context=harness(['portfolioMetrics','portfolioIndustryConcentration']);
  const groups=context.portfolioIndustryConcentration([
    {sector:'半导体',quantity:100,costPrice:10,lastPrice:0},
    {sector:'通信',quantity:100,costPrice:10,lastPrice:12}
  ]);
  assert.deepEqual(Array.from(groups,row=>row.industry),['通信']);
  assert.equal(groups[0].weight,1);
});

test('推荐卡片优先使用统一评分快照并明确周期待确认',()=>{
  const context=harness(['recommendationCardHtml','compositeHtml'],{recommendationIndustry:()=>'',pctClass:()=>'',badgeClass:()=>'',
    yuan:String,formatPct:String,escapeHtml:String,recommendationCanslimText:()=>'',recommendationFactorText:()=>''});
  const html=context.recommendationCardHtml({code:'600001',name:'测试',signalScore:70,scoreCard:{recommendation:82},price:10});
  assert.match(html,/推荐评分 82/);
  assert.match(html,/周期待确认/);
  const pending=context.recommendationCardHtml({code:'600001',name:'测试',price:10,
    intradayStructure:{state:'retest-confirmed'},intradayPlanState:{currentPermission:'watch'}});
  assert.match(pending,/60分回踩待确认/);
  assert.doesNotMatch(pending,/60分影子触发/);
  const triggered=context.recommendationCardHtml({code:'600001',name:'测试',price:10,
    intradayStructure:{state:'retest-confirmed'},intradayPlanState:{currentPermission:'allowed'}});
  assert.match(triggered,/60分影子触发/);
  const keHtml=context.recommendationCardHtml({code:'688981',name:'中芯国际',price:90,holdingPeriod:'中期',
    holdingProfile:{primary:'中期',profiles:[
      {label:'短期',score:68,rating:'蓄势观察'},
      {label:'中期',score:79,rating:'适宜波段'},
      {label:'长期',score:72,rating:'价值观察（最新期）'}
    ]}});
  assert.match(keHtml,/board-ke[^>]*>科</);
  assert.match(keHtml,/三维周期：短期·蓄势观察\(68\) ｜ 中期·适宜波段\(79\) ｜ 长期·价值观察（最新期）\(72\)/);
  const chuangHtml=context.recommendationCardHtml({code:'300750',name:'宁德时代',price:220,holdingPeriod:'长期'});
  assert.match(chuangHtml,/board-chuang[^>]*>创</);
  assert.doesNotMatch(html,/board-badge/);
});

test('科创板与创业板标记、收藏周期冻结与短线超期预警准确生效',()=>{
  const context=harness(['stockBoardBadgeHtml','stockHoldingPeriod','isShortHorizonOverdue'],{formatPct:v=>`${v.toFixed(2)}%`});
  assert.match(context.stockBoardBadgeHtml('688041'),/board-ke[^>]*>科</);
  assert.match(context.stockBoardBadgeHtml('689009'),/board-ke[^>]*>科</);
  assert.match(context.stockBoardBadgeHtml('300059'),/board-chuang[^>]*>创</);
  assert.match(context.stockBoardBadgeHtml('301269'),/board-chuang[^>]*>创</);
  assert.equal(context.stockBoardBadgeHtml('600519'),'');
  assert.equal(context.stockBoardBadgeHtml('000001'),'');
  // 已收藏股票保留入池冻结周期，不被后续动态分析静默篡改
  const frozenPeriod=context.stockHoldingPeriod(
    {code:'300059',favoriteAddedAt:'2026-11-18T06:30:00.000Z',holdingPeriod:'短期'},
    {analysis:{holdingPeriod:'中期'}}
  );
  assert.equal(frozenPeriod,'短期');
  // 短线收藏满4个工作日且亏损超1%触发短线超期预警
  const overdue=context.isShortHorizonOverdue(
    {code:'300059',favoriteAddedAt:'2026-11-18T06:30:00.000Z',price:9.5},
    '短期', -4.5, null, Date.parse('2026-11-26T07:00:00.000Z')
  );
  assert.equal(overdue.overdue,true);
  assert.match(overdue.reason,/T\+3/);
  // 中期收藏不触发短线超期
  const swingNotOverdue=context.isShortHorizonOverdue(
    {code:'300059',favoriteAddedAt:'2026-11-18T06:30:00.000Z',price:9.5},
    '中期', -4.5, null, Date.parse('2026-11-26T07:00:00.000Z')
  );
  assert.equal(swingNotOverdue.overdue,false);
});

test('新版模拟交易不再静默截断500条历史记录',()=>{
  const position={code:'600001',quantity:100,costPrice:10,realizedPnl:0};
  const history=Array.from({length:500},(_,index)=>({id:String(index)}));
  const context=harness(['executeSimulatedTrade'],{
    portfolio:[position],simulatedTrades:history,findStockByCode:()=>({code:'600001',name:'测试',price:10}),labels:[],
    portfolioPosition:()=>position,document:{querySelector:()=>null},nowText:()=>'',money:String
  });
  assert.equal(context.executeSimulatedTrade('600001','buy',{price:10,amount:1000,quiet:true,render:false}),true);
  assert.equal(context.simulatedTrades.length,501);
});

test('推荐结果严格、观察、强势三池互斥且不截断',()=>{
  const context=harness(['marketRecommendationPools']);
  const stable=[
    {code:'1',recommendationTier:'严格推荐',planState:{currentPermission:'allowed'}},
    {code:'2',recommendationTier:'观察候选',planState:{currentPermission:'watch'}},
    {code:'3',recommendationTier:'环境观察',planState:{currentPermission:'blocked'}},
    {code:'5',recommendationTier:'严格推荐',planState:{currentPermission:'armed'}}
  ];
  const momentum=[{code:'4',recommendationTier:'强势追踪'}];
  const pools=context.marketRecommendationPools(stable,momentum);
  assert.deepEqual(pools.strict.map(item=>item.code),['1']);
  assert.deepEqual(pools.watch.map(item=>item.code),['2','3','5']);
  assert.equal(pools.momentum.map(item=>item.code).join(','),'4');
});

test('打开一键保存后冻结分析版本和股票内容',()=>{
  const context=harness(['createMarketSaveSnapshot']);
  const rows=[{code:'600001',price:10,analysisId:'a-1',scoreCard:{recommendation:80}}];
  const frozen=context.createMarketSaveSnapshot('strict',rows,'a-1');
  rows[0].price=11;
  rows[0].scoreCard.recommendation=60;
  assert.equal(frozen.track,'strict');
  assert.equal(frozen.analysisId,'a-1');
  assert.equal(frozen.rows[0].price,10);
  assert.equal(frozen.rows[0].scoreCard.recommendation,80);
});

test('标签状态在盘中越过突破位时不能显示已突破',()=>{
  const context=harness(['updateStatusByQuote'],{detailHistoryCache:new Map([['600001',{analysis:{
    breakoutPrice:10,score:80,ma5:10.8,ma10:10.5,ma20:10.2,ma30:10,return5:2,volumeRatio:2,
    observationPhase:{phase:'intraday',label:'盘中快照'}
  }}]])});
  assert.equal(context.updateStatusByQuote({code:'600001',price:10.5}),'盘中突破，等待收盘确认');
});


test('模拟交易支持科创板200股起1股递增、零股全卖与旧持仓解锁',()=>{
  const portfolio=[{code:'600001',name:'旧仓测试',quantity:100,costPrice:10,realizedPnl:0}];
  const simulatedTrades=[];
  const stocks=[
    {code:'600001',name:'旧仓测试',price:11},
    {code:'688981',name:'中芯国际',price:90},
    {code:'689009',name:'九号公司',price:45}
  ];
  const context=harness(['executeSimulatedTrade','portfolioPosition'],{
    portfolio,simulatedTrades,labels:[],
    findStockByCode:code=>stocks.find(s=>s.code===code)||null,
    document:{querySelector:()=>null},nowText:()=>'',money:String
  });
  assert.equal(context.executeSimulatedTrade('600001','sell',{price:11,quantity:100,quiet:true,render:false}),true);
  assert.equal(context.portfolioPosition('600001').quantity,0);
  assert.equal(context.executeSimulatedTrade('688981','buy',{price:90,amount:15000,quiet:true,render:false}),false);
  assert.equal(context.executeSimulatedTrade('688981','buy',{price:90,amount:20000,quiet:true,render:false}),true);
  assert.equal(context.portfolioPosition('688981').quantity,222);
  portfolio.push({code:'689009',name:'九号公司',quantity:150,costPrice:40,realizedPnl:0,buyLocks:[]});
  assert.equal(context.executeSimulatedTrade('689009','sell',{price:45,quantity:150,quiet:true,render:false}),true);
  assert.equal(context.portfolioPosition('689009').quantity,0);
});

test('资金合并刷新收藏索引与持仓快照，取消勾选标签记录移除审计',()=>{
  const stock={code:'300750',name:'宁德时代',price:220,tradeDate:'2026-11-26',favoriteAddedAt:'2026-11-20T02:00:00.000Z',
    favoriteBasePrice:200,favoriteEntrySnapshot:{favoriteEventId:'fav-300750-1',sourceType:'market',modelVersion:'v1'}};
  const context=harness([
    'favoriteIndexes','portfolioStock','mergeFundFlow','findStockByCode','recordRemovedFavorite','saveStockLabels'
  ],{
    stocks:[],
    labels:[{name:'成长池',stocks:[{...stock}]}],
    portfolio:[{code:'300750',name:'宁德时代',quantity:200,costPrice:205,lastPrice:220,stock:{...stock}}],
    removedFavoriteEvents:[],
    stockLabelEditCode:'300750',
    activeLabel:'成长池',
    saveState:Object.assign(()=>{},{revision:1}),
    closeStockLabelPanel:()=>{},
    renderStocks:()=>{},
    labelStockSnapshot:(a,b)=>({...b,...a}),
    document:{
      querySelectorAll:()=>[],
      getElementById:id=>id==='newStockLabelName'?{value:''}:null
    },
    $:id=>id==='newStockLabelName'?{value:''}:null
  });
  assert.equal(context.favoriteIndexes().byCode.get('300750').mainNetInflow,undefined);
  const merged=context.mergeFundFlow('300750',{
    mainInflow:5e8,mainOutflow:3e8,mainNetInflow:2e8,mainNetPct:6.5,source:'eastmoney',tradeDate:'2026-11-26'
  });
  assert.equal(merged.mainNetInflow,2e8);
  assert.equal(context.favoriteIndexes().byCode.get('300750').mainNetInflow,2e8);
  assert.equal(context.portfolio[0].stock.mainNetInflow,2e8);
  context.saveStockLabels();
  assert.equal(context.labels[0].stocks.length,0);
  assert.equal(context.removedFavoriteEvents.length,1);
  assert.equal(context.removedFavoriteEvents[0].favoriteEventId,'fav-300750-1');
});

test('信号徽章与周期徽章覆盖全量状态口径',()=>{
  const context=harness(['badgeClass','horizonBadgeTone']);
  assert.equal(context.badgeClass('突破确认'),'b-red');
  assert.equal(context.badgeClass('底部吸筹'),'b-green');
  assert.equal(context.badgeClass('盘中突破，等待收盘确认'),'b-amber');
  assert.equal(context.badgeClass('短期'),'b-blue');
  assert.equal(context.badgeClass('调整中'),'b-purple');
  assert.equal(context.horizonBadgeTone('周期待确认'),'b-gray');
  assert.equal(context.horizonBadgeTone('短期'),'b-blue');
  assert.equal(context.horizonBadgeTone('中期'),'b-purple');
  assert.equal(context.horizonBadgeTone('长期'),'b-green');
});


test('个股详情策略名称汉化、前端六维诊断兜底与三维周期兜底完整可用',()=>{
  const context=harness([
    'humanStrategyName','stockHoldingPeriod','resolveClientHoldingProfile','resolveClientDiagnosis','investmentAnalysisHtml'
  ],{
    latestMarketOverview:{breadth:{up:3200,down:1700}},
    escapeHtml:String,formatNumber:(v,d=2)=>typeof v==='number'?v.toFixed(d):'--',
    formatPct:v=>typeof v==='number'?`${v>0?'+':''}${v.toFixed(2)}%`:'--',
    yuan:v=>typeof v==='number'?`¥${v.toFixed(2)}`:'--',
    money:v=>typeof v==='number'?`${(v/1e8).toFixed(2)}亿`:'--',
    pctClass:v=>Number(v)>0?'up':Number(v)<0?'down':'neutral'
  });
  assert.equal(context.humanStrategyName('consolidation-breakout'),'横盘整理突破');
  assert.equal(context.humanStrategyName('leader-reversal-shadow/base'),'龙头分歧回封（影子）·基础版');
  const mockStock={code:'300750',name:'宁德时代',price:220,peRatio:22.5,mainNetInflow:3.2e8};
  const mockResult={
    analysis:{score:80,ma20:210,ma30:202,ma60:190,maAlignment:'多头排列',return5:3.2,return20:9.5,return60:18.4,volumeRatio:1.6,supportPrice:208},
    financialAnalysis:{latestReport:'2026三季报',source:'测试财报',quality:{available:true,score:88,evidence:'ROE 21%'},hardRisks:[],
      rows:[{report:'2026三季报',eps:2.1,epsGrowth:18,revenueGrowth:12,profitGrowth:20,roe:21,cashPerShare:3.4}]},
    investmentAnalysis:{
      canslim:{score:82,available:6,total:7,rawScore:70,availableMax:85,scope:'个股实时分析',dimensions:[
        {key:'C',label:'当季盈利',available:true,score:13,max:15,evidence:'EPS稳增'}
      ]},
      value:{score:83,valuationScore:79,pe:22.5,pb:3.8,dcf:{evidence:'暂不计算DCF或目标价'},moat:{evidence:'人工核验'}}
    },
    riskProfile:{status:'clear',summary:'半年无减持解禁'}
  };
  const profile=context.resolveClientHoldingProfile(mockStock,mockResult);
  assert.equal(profile.profiles.length,3);
  const diag=context.resolveClientDiagnosis(mockStock,mockResult);
  assert.equal(diag.dimensions.length,6);
  assert.match(diag.boardRule,/创业板（创）/);
  const html=context.investmentAnalysisHtml(mockResult);
  assert.match(html,/CANSLIM 与价值质量分析/);
  assert.match(html,/价值综合分/);
});

test('异动个股严格按政策风控规则展示红紫(已触发)+琥珀(临近)异标记并渲染触发距离详情',()=>{
  const detailHistoryCache = new Map([
    ['688041', {
      history:[
        {date:'2026-08-10',close:90},
        {date:'2026-08-11',close:98},
        {date:'2026-08-12',close:106},
        {date:'2026-08-13',close:120}
      ],
      analysis:{}
    }],
    ['600519', {
      history:[
        {date:'2026-08-11',close:100},
        {date:'2026-08-12',close:104},
        {date:'2026-08-13',close:114}
      ],
      analysis:{}
    }]
  ]);
  const context=harness([
    'escapeHtml','formatNumber','formatPct','yuan','money','metricValue','pctClass',
    'stockBoardBadgeHtml','resolveStockAbnormalMovement','stockAbnormalBadgeHtml',
    'recommendationIndustry','recommendationFactorText','recommendationCanslimText',
    'badgeClass','horizonBadgeTone','recommendationCardHtml','compositeHtml',
    'stockHoldingPeriod','stockAnalysisScore','stockCanslimScore','scoreBadge','favoriteChangePct',
    'stockTagValues','stockTagsHtml','favoriteIndexes','labelNamesForStock','stockLabelHtml','checked','isShortHorizonOverdue','stockCard',
    'resolveClientModuleLeader','macroModuleLeaderHtml','abnormalMovementDetailHtml'
  ],{
    selected:new Set(),
    labels:[],
    detailHistoryCache,
    detailProfileCache:new Map(),
    reliableIndustry:v=>v||'',
    latestMarketOverview:{
      breadth:{up:3600,down:1400},
      turnover:1.45e12,
      marketCapitalFlow:{available:true,state:'主力大幅净流入',tone:'positive',totalMainNetInflow:128e8,inflowSectorCount:54,totalSectorCount:86,inflowSectorRatioPct:62.8,styleBias:'双创成长领跑'},
      marketSentiment:{available:true,cycle:'主升活跃期',score:79,positionCapPct:80,upRatioPct:72,openedLimitRate:14.2,routingAdvice:'围绕主线龙头做多',
        strategyGate:{quadrant:'Q3',label:'Q3 主线轮动精选',reason:'正常主线轮动'}},
      sectors:[{name:'半导体',changePct:3.4,rotationScore:86,mainNetInflow:18e8,capitalEstimated:false,capitalStale:false,upRatio:0.82,leader:'海光信息',
        moduleLeaders:{momentumLeader:{code:'688041',name:'海光信息',changePct:13.2}}}]
    }
  });

  const triggeredStock={
    code:'688041',
    name:'海光信息',
    industry:'半导体',
    sector:'半导体',
    price:120.0,
    prevClose:106.0,
    open:108.5,
    high:121.0,
    low:108.0,
    changePct:13.21,
    amplitude:12.26,
    snapshotVolumeRatio:3.4,
    turnoverRate:9.6,
    floatMarketCap:2500e8,
    mainNetInflow:4.2e8,
    mainNetPct:12.6,
    signal:'突破确认',
    signalScore:88,
    score:88,
    technicalScore:85,
    holdingPeriod:'短期',
    newsLabel:'消息确认',
    moduleLeaderProfile:{available:true,isLeader:true,role:'板块领涨龙头',moduleName:'半导体',moduleStatus:'主线领涨模块'}
  };

  // 1. 推荐列表、收藏列表、主列表均显示红紫 异（已触发政策风控异动）
  const recHtml=context.recommendationCardHtml(triggeredStock,false);
  assert.match(recHtml,/class="board-badge board-ke"[^>]*>科<\/span>/);
  assert.match(recHtml,/class="board-badge abnormal-badge abnormal-policy-triggered"[^>]*>异<\/span>/);
  assert.match(recHtml,/板块领涨龙头/);
  assert.match(recHtml,/政策异动：/);

  const favCompactHtml=context.stockCard(triggeredStock,true,false);
  assert.match(favCompactHtml,/class="board-badge abnormal-badge abnormal-policy-triggered"[^>]*>异<\/span>/);
  const mainCardHtml=context.stockCard(triggeredStock,false,false);
  assert.match(mainCardHtml,/class="board-badge abnormal-badge abnormal-policy-triggered"[^>]*>异<\/span>/);

  // 2. 1板内临近政策风控异动的个股显示琥珀 异
  const nearStock={
    code:'600519',
    name:'主板临近股',
    industry:'白酒',
    price:114,
    prevClose:104,
    open:105,
    high:114.4,
    low:104.5,
    changePct:9.62
  };
  assert.match(context.stockAbnormalBadgeHtml(nearStock),/class="board-badge abnormal-badge abnormal-policy-near"[^>]*>异<\/span>/);

  // 3. 仅有盘口抢筹/放量但未近政策线、且携带旧版非政策缓存的股票不误标 异
  const legacyTapeOnlyStock={
    code:'000858',
    name:'五粮液',
    price:142.0,
    prevClose:137.7,
    open:138.2,
    high:142.5,
    low:138.0,
    changePct:3.12,
    mainNetInflow:4.8e8,
    mainNetPct:11.4,
    abnormalMovement:{active:true,tag:'异',direction:'bullish',primaryType:'主力大单抢筹异动',signals:[{code:'main-capital-grab'}]}
  };
  assert.equal(context.stockAbnormalBadgeHtml(legacyTapeOnlyStock),'');

  // 4. 个股详情展示触发距离测算与盘口特征备注（不触发异标）
  const macroHtml=context.macroModuleLeaderHtml(triggeredStock,{analysis:{}});
  assert.match(macroHtml,/主力大幅净流入/);
  assert.match(macroHtml,/主升活跃期/);
  assert.match(macroHtml,/板块领涨龙头/);
  const detailAbnormalHtml=context.abnormalMovementDetailHtml(triggeredStock,detailHistoryCache.get('688041'));
  assert.match(detailAbnormalHtml,/政策风控异动监测与触发距离测算/);
  assert.match(detailAbnormalHtml,/差多少触发政策监控异动/);
  assert.match(detailAbnormalHtml,/连续3日异常波动/);
  assert.match(detailAbnormalHtml,/盘口量价特征参考（不触发异标）/);
  assert.match(detailAbnormalHtml,/主力大单抢筹/);
});

test('multiHorizonCardSummaryHtml 与 multiHorizonDetailHtml 渲染三周期计划、ICT/PA 空间R、定仓及 S14 复盘模板',()=>{
  const {evaluateAllHorizons}=require('../lib/multi-horizon-alpha');
  const c=harness(['escapeHtml','yuan','formatNumber','multiHorizonCardSummaryHtml','multiHorizonDetailHtml']);
  // 缺失时返回空字符串，确保零回归
  assert.equal(c.multiHorizonCardSummaryHtml({code:'000001'}),'');
  assert.equal(c.multiHorizonDetailHtml({code:'000001'},{analysis:{}}),'');

  const bars=Array.from({length:130},(_,i)=>{
    const close=Number((10+i*0.005).toFixed(2));
    return {
      date:new Date(Date.UTC(2026,4,1+i)).toISOString().slice(0,10),
      open:Number((close*1.002).toFixed(2)),
      close,
      high:Number((close*1.012).toFixed(2)),
      low:Number((close*0.988).toFixed(2)),
      volume:35000
    };
  });
  const mh=evaluateAllHorizons({bars,code:'000001',marketStats:{upRatio:0.5}});
  const cardHtml=c.multiHorizonCardSummaryHtml({code:'000001',multiHorizon:mh});
  assert.match(cardHtml,/多周期量化/);
  assert.match(cardHtml,/止盈/);
  assert.match(cardHtml,/止损/);
  assert.match(cardHtml,/空间R/);

  const detailHtml=c.multiHorizonDetailHtml({code:'000001'},{analysis:{multiHorizon:mh}});
  assert.match(detailHtml,/三周期 WFO 量化计划与 ICT\/PA 风险定仓/);
  assert.match(detailHtml,/短线 T\+5/);
  assert.match(detailHtml,/中线 T\+15/);
  assert.match(detailHtml,/长线 T\+60/);
  assert.match(detailHtml,/成本校正空间 R/);
  assert.match(detailHtml,/双上限风险定仓/);
  assert.match(detailHtml,/S14 九行抗偏差复盘计划模板/);
  assert.match(detailHtml,/1\. 场景 scene/);
  assert.match(detailHtml,/9\. 行动 nextAction/);
  assert.match(detailHtml,/减半/);

  // 转义安全检查
  const xssMh={...mh,regimeLabel:'<script>alert(1)</script>'};
  const xssHtml=c.multiHorizonDetailHtml({code:'000001'},{analysis:{multiHorizon:xssMh}});
  assert.ok(!xssHtml.includes('<script>alert(1)</script>'));
  assert.match(xssHtml,/&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test('unifiedStrategyCardBadgeHtml 与 unifiedStrategyDetailHtml 渲染全策略共识与防XSS',()=>{
  const {evaluateUnifiedStrategy}=require('../lib/unified-strategy-engine');
  const {evaluateFundamentals}=require('../lib/fundamental-analysis');
  const c=harness(['escapeHtml','yuan','formatNumber','microstructureStripHtml','fundamentalStripHtml','fundamentalDeepSectionHtml','unifiedStrategyCardBadgeHtml','unifiedStrategyDetailHtml']);
  assert.equal(c.unifiedStrategyCardBadgeHtml({code:'000001'}),'');
  assert.equal(c.unifiedStrategyDetailHtml({code:'000001'},{analysis:{}}),'');

  const fp=evaluateFundamentals({
    quarterRows:[{
      REPORT_DATE:'2026-09-30',REPORT_DATE_NAME:'2026三季报',REPORT_YEAR:'2026',
      EPSJB:5,BPS:30,MGJYXJJE:6,PARENTNETPROFIT:1e9,PARENTNETPROFITTZ:20,
      KCFJCXSYJLR:9.5e8,KCFJCXSYJLRTZ:22,TOTALOPERATEREVETZ:16,
      ROEKCJQ:18,ZZCJLL:12,XSMLL:45,XSJLL:22,ZCFZL:28,LD:2.8,NCO_NETPROFIT:1.2
    }],
    quote:{peRatio:16,pbRatio:2.8,totalMarketCap:800e8}
  });
  const u=evaluateUnifiedStrategy({
    code:'603198',
    name:'迎驾贡酒',
    cycleMatch:{mid:{code:'603198',name:'迎驾贡酒',price:46.6,bid:47.53,weight:9.5,flowVote:1}},
    shortRebound:{matched:true,route:'R2',type:'强趋势回踩修复',state:'condition-pending'},
    composite:{scores:{波段:{score:70}}},
    fundamental:fp
  });
  const badge=c.unifiedStrategyCardBadgeHtml({code:'603198',unifiedStrategy:u});
  assert.match(badge,/统一策略：/);
  assert.match(badge,/12Y|引擎/);
  assert.match(badge,/基本盘/);

  const detail=c.unifiedStrategyDetailHtml({code:'603198'},{analysis:{unifiedStrategy:u}});
  assert.match(detail,/七大引擎共识/);
  assert.match(detail,/12Y三周期融合/);
  assert.match(detail,/ICT\/PA风控/);
  assert.match(detail,/基本盘诊断/);
  assert.match(detail,/20\/40\/40/);
  assert.match(detail,/detail-fundamental-strip/);

  const deep=c.fundamentalDeepSectionHtml(fp);
  assert.match(deep,/fundamental-pillars-grid/);
  assert.match(deep,/Piotroski F-Score/);
  assert.match(deep,/知识速查手册/);

  const xssDetail=c.unifiedStrategyDetailHtml({code:'603198'},{analysis:{unifiedStrategy:{...u,hardBlocks:['<img src=x onerror=alert(1)>']}}});
  assert.ok(!xssDetail.includes('<img src=x'));
  assert.match(xssDetail,/&lt;img src=x onerror=alert\(1\)&gt;/);

  const xssFund=c.fundamentalStripHtml({...fp,landmines:{hard:['<script>xss()</script>'],soft:[],hasHard:true}});
  assert.ok(!xssFund.includes('<script>xss()</script>'));
  assert.match(xssFund,/&lt;script&gt;xss\(\)&lt;\/script&gt;/);
});

test('intradayTPanelHtml 渲染实时盯盘做T建议、四格价位卡与防XSS',()=>{
  const {evaluateIntradayTPlan}=require('../lib/intraday-t-engine');
  const c=harness(['escapeHtml','intradayTPanelHtml']);
  assert.equal(c.intradayTPanelHtml({code:'600519'},null,{}),'');
  const plan=evaluateIntradayTPlan({
    code:'600519',
    name:'贵州茅台',
    quote:{price:100,prevClose:100,high:103,low:98,amount:100000000,volume:10000,upperLimit:110,lowerLimit:90},
    clockMinute:600
  });
  const html=c.intradayTPanelHtml({code:'600519',name:'贵州茅台'},plan,{enabled:true,intervalSec:15,live:true});
  assert.match(html,/实时盯盘 · 日内做T建议与计划/);
  assert.match(html,/intraday-t-grid/);
  assert.match(html,/A 股做T实战知识手册/);
  assert.match(html,/实时盯盘 15s/);

  const xss=c.intradayTPanelHtml({code:'600519'},{...plan,forbidReason:'<img src=x onerror=alert(1)>'},{enabled:false});
  assert.ok(!xss.includes('<img src=x'));
  assert.match(xss,/&lt;img src=x onerror=alert\(1\)&gt;/);
});
