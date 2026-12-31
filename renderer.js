const nowText = () => new Date().toLocaleString('zh-CN', { hour12: false });
const $ = (id) => document.getElementById(id);

let stocks = [];

let selected = new Set();
let view = 'card';
let labels = [];
let removedFavoriteEvents = [];
let activeLabel = '';
let labelSorts = {};
let portfolio = [];
let simulatedTrades = [];
let researchAccount = null;
let activeDetailCode = null;
let isRefreshing = false;
let secondaryRefreshGeneration = 0;
let labelEditMode = false;
let bulkLabels = null;
let labelConfirmTimer;
let labelNameDraft = '';
let stockLabelEditCode = null;
let stockLabelReturnFocus = null;
let contextLabelStockCode = null;
let forceDetailRefreshCode = null;
let onlineSearchResults = [];
let searchStatus = '';
let searchTimer = null;
let searchSeq = 0;
let logs = [];
let currentViewSource = 'empty';
let marketOverviewRefreshing = false;
let marketOverviewPending = null;
let marketOverviewTimer = null;
let latestMarketRecommendations = [];
let latestMarketWatchRecommendations = [];
let latestMarketMomentumRecommendations = [];
let latestMarketShortReboundCandidates = [];
let activeMarketRecommendationTrack = '1';
let cycleSessions = {}, cycleToday = '', cycleRows = [];
let morningSession=null;
let cycleEvidence = {}, cycleModels = {};
let liveCycleDate = '', liveSignalDate = '';
let openingStudy=null, openingBusy=false;
let noticeStudy=null, noticeBusy=false;
const cycleNews = new Map();
let cycleQuotes = new Map(), cycleRefreshPending = false;
let cycleTimer, cycleLoadId = 0, cycleNotice = '', cycleCoverage = {};
const cycleLabels = {'1':'短线 T+1','20':'中线 T+20','60':'长线 T+60'};
let marketLabelRecommendations = [];
let marketSaveSnapshot = null;
let latestMarketOverview = null;
let latestFullMarketResearchStatus = null;
let liveNewsItems = [];
let liveNewsMeta = null;
let liveNewsPage = 0;
let liveNewsRefreshing = false;
let dailyReports = [];
let activeDailyReport = null;
let reportLoading = false;
let reportRecommendationTrack = 'all';
let reportPage = 'review';
let reportEpisodePage = null;
let reportEpisodeLoading = false;
let reportEpisodeRequestId = 0;
let reportRequestId = 0;
let stockPoolRequestId = 0;
const detailProfileCache = new Map();
const detailNewsCache = new Map();
const detailHistoryCache = new Map();
const detailHistoryPending = new Map();
const detailFundFlowCache = new Map();
const detailChartCache = new Map();
const detailRequestPending = new Map();
const activeChartPeriod = new Map();
const STORAGE_KEY = 'ai-stock-assistant-state-v1';
const LIVE_NEWS_PAGE_SIZE = 8;

function setBoundedCache(map, key, value, maxSize = 120){
  if(map.has(key)) map.delete(key);
  map.set(key, value);
  while(map.size > maxSize){
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
  return value;
}

async function settleWithConcurrency(items, limit, task){
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({length:Math.min(limit, items.length)}, async () => {
    while(cursor < items.length){
      const index = cursor++;
      try{
        results[index] = {status:'fulfilled', value:await task(items[index], index)};
      }catch(reason){
        results[index] = {status:'rejected', reason};
      }
    }
  });
  await Promise.all(workers);
  return results;
}

function withDetailPending(key, task){
  if(detailRequestPending.has(key)) return detailRequestPending.get(key);
  const pending = Promise.resolve().then(task).finally(() => detailRequestPending.delete(key));
  detailRequestPending.set(key, pending);
  return pending;
}

function escapeHtml(value){
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHttpUrl(value){
  try{
    const url = new URL(String(value || ''));
    return /^https?:$/.test(url.protocol) ? url.href : '';
  }catch{
    return '';
  }
}

let importedPushDates={};
let pushSyncBusy=false;
async function syncPushFavorites(){
  if(pushSyncBusy) return;
  pushSyncBusy=true;
  try{
    const entries=await window.stockApi?.mergeMorningFavorites?.();
    if(!Array.isArray(entries)) return;
    const merged=PushFavoritesInbox.merge(buildPersistedState(saveState.revision || 0),entries);
    if(!merged.changed) return;
    const previous=importedPushDates;
    labels=merged.state.labels;
    importedPushDates=merged.state.importedPushDates;
    renderLabels();
    const saved=await saveState({immediate:true});
    if(!saved?.ok) importedPushDates=previous;
  }catch(e){addLog('error','推送收藏同步失败：'+e.message);}
  finally{pushSyncBusy=false;}
}
function buildPersistedState(revision){
  return {schemaVersion:3, revision, updatedAt:new Date().toISOString(),
    labels:labels.map(label=>({...label,stocks:(label.stocks || []).map(stock=>labelStockSnapshot(stock,stock))})),
    removedFavoriteEvents,activeLabel,labelSorts,portfolio,simulatedTrades,importedPushDates};
}

function enqueueStateSnapshot(state, successMessage='', browserSaved=true){
  const operation = async() => {
    try{
      if(!window.stockApi?.saveUserState) throw new Error('持久化接口不可用');
      const result = await window.stockApi.saveUserState(state);
      if(result?.ok !== true) throw new Error(result?.error || '请检查磁盘权限');
      if(successMessage){
        addLog('info', `本地数据文件已确认保存（修订 ${state.revision}）`);
        notify(successMessage, 'success');
      }
      return {ok:true, browserSaved, file:result.file || '', revision:state.revision};
    }catch(err){
      const fallback = browserSaved ? '本次运行内存和浏览器缓存' : '本次运行内存';
      notify(`本地数据文件保存失败：${err.message || err}；当前操作仅保留在${fallback}`, 'error');
      return {ok:false, browserSaved, error:err.message || String(err), revision:state.revision};
    }
  };
  saveState.writeChain = (saveState.writeChain || Promise.resolve()).catch(()=>{}).then(operation);
  return saveState.writeChain;
}

function saveState({successMessage = '', immediate = Boolean(successMessage)} = {}){
  const revision = (saveState.revision || 0) + 1;
  saveState.revision = revision;
  const state = buildPersistedState(revision);
  let browserSaved = false;
  try{
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    browserSaved = true;
  }catch(err){
    addLog('error', `保存本地数据失败：${err.message || err}`);
  }
  if(!immediate){
    saveState.deferredState = state;
    saveState.deferredBrowserSaved = browserSaved;
    clearTimeout(saveState.deferredTimer);
    return new Promise(resolve => {
      (saveState.deferredWaiters ||= []).push(resolve);
      saveState.deferredTimer = setTimeout(async() => {
        const pendingState = saveState.deferredState;
        const pendingBrowserSaved = saveState.deferredBrowserSaved;
        const waiters = saveState.deferredWaiters || [];
        saveState.deferredState = null;
        saveState.deferredBrowserSaved = null;
        saveState.deferredWaiters = [];
        saveState.deferredTimer = null;
        const result = await enqueueStateSnapshot(pendingState, '', pendingBrowserSaved);
        waiters.forEach(waiter=>waiter(result));
      },300);
    });
  }
  const waiters = saveState.deferredWaiters || [];
  if(saveState.deferredTimer) clearTimeout(saveState.deferredTimer);
  saveState.deferredTimer = null;
  saveState.deferredState = null;
  saveState.deferredBrowserSaved = null;
  saveState.deferredWaiters = [];
  const pending = enqueueStateSnapshot(state,successMessage,browserSaved);
  pending.then(result=>waiters.forEach(waiter=>waiter(result)));
  return pending;
}

function favoriteOutcomeRows(){
  const marketOverview = typeof latestMarketOverview === 'undefined' ? null : latestMarketOverview;
  const cacheKey = `${saveState.revision || 0}|${marketOverview?.fetchedAt || marketOverview?.tradeDate || ''}`;
  if(favoriteOutcomeRows.cache?.key === cacheKey) return favoriteOutcomeRows.cache.rows;
  const currentIndices = new Map((marketOverview?.indices || []).map(index => [String(index.code || ''), Number(index.price)]));
  const currentSectors = new Map((marketOverview?.sectors || []).map(sector => [String(sector.code || ''), Number(sector.price)]));
  const rows = labels.flatMap(label => (label.stocks || []).map(stock => {
    const benchmarkReturns = (stock.favoriteEntrySnapshot?.benchmarkIndices || []).map(index => {
      const base = Number(index.price);
      const current = currentIndices.get(String(index.code || ''));
      return base > 0 && current > 0 ? current / base - 1 : null;
    }).filter(Number.isFinite);
    const industryBenchmark = stock.favoriteEntrySnapshot?.industryBenchmark;
    const industryBenchmarkPrice = currentSectors.get(String(industryBenchmark?.code || ''));
    return {
      code:stock.code,
      outcomeOrigin:'favorite',
      label:label.name,
      favoriteBasePrice:stock.favoriteBasePrice,
      favoriteAddedAt:stock.favoriteAddedAt,
      price:stock.price,
      signal:stock.favoriteEntrySnapshot?.signal || '',
      signalScore:stock.favoriteEntrySnapshot?.signalScore ?? null,
      technicalScore:stock.favoriteEntrySnapshot?.technicalScore ?? null,
      holdingPeriod:stock.favoriteEntrySnapshot?.holdingPeriod || stock.holdingPeriod || '',
      benchmarkIndices:stock.favoriteEntrySnapshot?.benchmarkIndices || [],
      benchmarkBasePrice:benchmarkReturns.length ? 100 : null,
      benchmarkPrice:benchmarkReturns.length ? Number((100 * (1 + benchmarkReturns.reduce((sum, value) => sum + value, 0) / benchmarkReturns.length)).toFixed(6)) : null,
      industryBenchmark,
      industryBenchmarkBasePrice:Number(industryBenchmark?.price) > 0 ? Number(industryBenchmark.price) : null,
      industryBenchmarkPrice:industryBenchmarkPrice > 0 ? industryBenchmarkPrice : null,
      recommendationModelVersion:stock.favoriteEntrySnapshot?.modelVersion || '',
      recommendationContext:stock.favoriteEntrySnapshot?.context || null
    };
  }));
  favoriteOutcomeRows.cache = {key:cacheKey,rows};
  return rows;
}

function compactFavoriteStock(stock={}){
  const fields = ['code','name','sector','industry','actualIndustry','type','status','focus','reason','news',
    'price','changePct','change','volume','amount','high','low','open','prevClose','amplitude','turnoverRate','peRatio',
    'snapshotVolumeRatio','pbRatio','upperLimit','lowerLimit','totalMarketCap','floatMarketCap','mainNetInflow','mainNetPct',
    'mainInflow','mainOutflow','fundFlowDate','fundFlowObservedAt','fundFlowSource','fundFlowStatus','tradeDate',
    'quoteObservedAt','source','fetchedAt','stale','technicalScore','score','signalScore','relevanceScore','canslim',
    'holdingProfile','holdingPeriod','marketSignal','newsLabel','recommendationModelVersion','signalId','planId','analysisId',
    'shortRebound','shortReboundSelection','recommendationTier','entryPermission','strategyDecision',
    'abnormalMovement','moduleLeaderProfile','dragonCore',
    'cycleDate','cyclePrice','favoriteEntrySnapshotRef'];
  const compact = {};
  for(const field of fields) if(stock[field] !== undefined) compact[field] = stock[field];
  return compact;
}

function labelStockSnapshot(stock, existingStock=null){
  const snapshot = compactFavoriteStock({...existingStock,...stock});
  const existingBase = Number(existingStock?.favoriteBasePrice);
  const currentPrice = Number(stock.price);
  const marketOverview = typeof latestMarketOverview === 'undefined' ? null : latestMarketOverview;
  const industryName = String(stock.industry || stock.sector || '').replace(/^线上板块\s*\/\s*/, '').trim();
  const industryBenchmark = (marketOverview?.sectors || []).find(sector => Number(sector.price) > 0
    && (String(sector.name || '').trim() === industryName || industryName.includes(String(sector.name || '').trim())));
  return {
    ...snapshot,
    favoriteEntrySnapshot: existingStock
      ? existingStock.favoriteEntrySnapshot || null
      : {
        favoriteEventId:globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        signal:stock.marketSignal || stock.signal || stock.type || stock.status,
        signalScore:stock.signalScore ?? null,
        technicalScore:stock.technicalScore ?? null,
        scoreCard:stock.scoreCard ? JSON.parse(JSON.stringify(stock.scoreCard)) : null,
        holdingPeriod:stock.holdingPeriod || stock.holdingProfile?.primary || '',
        benchmarkIndices:(marketOverview?.indices || []).filter(index => Number(index.price) > 0)
          .map(index => ({code:index.code,name:index.name,price:Number(index.price)})),
        industryBenchmark:industryBenchmark
          ? {code:industryBenchmark.code,name:industryBenchmark.name,price:Number(industryBenchmark.price)} : null,
        modelVersion:stock.recommendationModelVersion || '',
        sourceType:stock.shortReboundSelection?.tier === 'selected' ? 'short-rebound-selected'
          : stock.recommendationContext?.sourceType || (stock.recommendationModelVersion ? 'recommendation' : 'manual'),
        firstPublishedAt:stock.shortReboundSelection?.firstPublishedAt || '',
        planVersion:stock.shortRebound?.tradePlan?.planVersion || '',
        signalId:stock.signalId || '',
        planId:stock.planId || stock.planState?.planId || '',
        planRevision:stock.planRevision || stock.planState?.revision || null,
        plan:stock.planState?.tradePlan || stock.tradePlan || null,
        context:stock.recommendationContext ? JSON.parse(JSON.stringify(stock.recommendationContext)) : null,
        adjustment:'none',
        capturedAt:new Date().toISOString()
      },
    pinned:Boolean(existingStock?.pinned),
    favoriteBasePrice:Number.isFinite(existingBase) && existingBase > 0
      ? existingBase
      : Number.isFinite(currentPrice) && currentPrice > 0 ? currentPrice : null,
    favoriteAddedAt:existingStock?.favoriteAddedAt || new Date().toISOString()
  };
}

function recordRemovedFavorite(label, stocks, seen = new Set(removedFavoriteEvents.map(row=>row.favoriteEventId))){
  const removedAt = new Date().toISOString();
  for(const stock of stocks){
    const source = stock.favoriteEntrySnapshot || {};
    const favoriteEventId = source.favoriteEventId || globalThis.crypto?.randomUUID?.()
      || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    if(seen.has(favoriteEventId)) continue;
    seen.add(favoriteEventId);
    removedFavoriteEvents.push({favoriteEventId,code:stock.code,name:stock.name || '',label:label.name || '',labelId:label.id || label.name,
      sourceType:source.sourceType || 'unknown',modelVersion:source.modelVersion || 'unknown',
      signalId:source.signalId || '',planId:source.planId || stock.planId || '',addedAt:stock.favoriteAddedAt || '',
      referencePrice:Number(stock.favoriteBasePrice) || null,referenceAdjustment:source.adjustment || source.quote?.adjustment || '',
      favoriteEntrySnapshotRef:stock.favoriteEntrySnapshotRef || '',removedAt});
  }
}

function applyPersistedState(state){
  if(!state || typeof state !== 'object') return false;
    importedPushDates={...(state.importedPushDates || {})};
    saveState.revision = Math.max(Number(saveState.revision) || 0,Number(state.revision) || 0);
    if(Array.isArray(state.labels)) labels = state.labels;
    if(Array.isArray(state.removedFavoriteEvents)) removedFavoriteEvents = state.removedFavoriteEvents;
    if(state.labelSorts && typeof state.labelSorts === 'object') labelSorts = state.labelSorts;
    if(Array.isArray(state.portfolio)) portfolio = state.portfolio.filter(item => item && /^\d{6}$/.test(String(item.code || '')));
    if(Array.isArray(state.simulatedTrades)) simulatedTrades = state.simulatedTrades.filter(item => item && /^\d{6}$/.test(String(item.code || '')));
    activeLabel = state.activeLabel || labels[0]?.name || '';
    labels = labels.filter(label => label.name !== '本次生成股票池').map(label => ({
      ...label,
      stocks: (label.stocks || []).map(ls => ({
        ...labelStockSnapshot(ls, ls),
        name: cleanDisplayName(ls.name),
        type: ls.marketSignal || ls.type,
        status: ls.marketSignal ? (ls.newsLabel || ls.focus || '消息中性') : (ls.status === '已突破' ? '待分析' : ls.status),
        focus: ls.marketSignal && ls.newsLabel ? ls.newsLabel : ls.focus
      })).filter(ls => /^\d{6}$/.test(String(ls.code || '')) && ls.name)
    }));
    if(typeof favoriteIndexes !== 'undefined') favoriteIndexes.cache = null;
    if(!labels.some(label => label.name === activeLabel)) activeLabel = labels[0]?.name || '';
    return true;
}

function loadState(){
  try{
    const raw = localStorage.getItem(STORAGE_KEY);
    if(!raw) return false;
    return applyPersistedState(JSON.parse(raw));
  }catch(err){
    addLog('error', `读取本地数据失败：${err.message || err}`);
    return false;
  }
}

function addLog(type, message, detail){
  const entry = {type, message, detail, time: nowText()};
  logs.unshift(entry);
  logs = logs.slice(0, 80);
  renderLogs();
  window.stockApi?.appendLog?.(entry).catch(() => {});
}

function renderLogs(){
  const box = $('logList');
  if(!box) return;
  box.innerHTML = logs.length ? logs.map(log => `<div class="log-row ${log.type}">
    <time>${escapeHtml(log.time)}</time><span>${escapeHtml(log.message)}</span>
  </div>`).join('') : '<div class="note">暂无操作记录</div>';
}

function notify(message, type='info'){
  const box = $('statusNotice');
  if(box){
    box.textContent = message;
    box.title = message;
    box.className = `status-notice ${type}`;
    clearTimeout(notify.timer);
    notify.timer = setTimeout(() => box.classList.add('hidden'), 5000);
  }
  addLog(type, message);
}

function marketRow(item, value, detail=''){
  return `<div class="market-row"><b>${escapeHtml(item.name || '--')}</b><span class="${pctClass(item.changePct)}">${escapeHtml(value)}${detail ? ` · ${escapeHtml(detail)}` : ''}</span></div>`;
}

function recommendationIndustry(item){
  const candidates = [item?.industry, item?.factorAnalysis?.sectorProfile?.name, item?.sector];
  return candidates.map(value => String(value || '').trim()).find(value => value && !['行业待确认','未分类','线上搜索','-','--'].includes(value)) || '行业待确认';
}

function recommendationPreview(items, limit=10){
  const groups = new Map();
  const seen = new Set();
  (items || []).forEach(item => {
    if(seen.has(item.code)) return;
    seen.add(item.code);
    const industry = recommendationIndustry(item);
    const key = industry === '行业待确认' ? `${industry}-${item.code}` : industry;
    if(!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  });
  const selected = [];
  for(let index=0; selected.length<limit; index++){
    let added = false;
    for(const group of groups.values()){
      if(group[index] && selected.length<limit){
        selected.push(group[index]);
        added = true;
      }
    }
    if(!added) break;
  }
  return selected;
}

function recommendationConcentrationText(items){
  const unique = [...new Map((items || []).map(item => [item.code,item])).values()];
  if(!unique.length) return '';
  const industries = new Map();
  const themes = new Map();
  unique.forEach(item => {
    const industry = recommendationIndustry(item);
    if(industry !== '行业待确认') industries.set(industry, (industries.get(industry) || 0)+1);
    const names = new Set((item.rotationProfiles || []).map(profile => profile.name).filter(Boolean));
    names.forEach(name => themes.set(name, (themes.get(name) || 0)+1));
  });
  const largestIndustry = [...industries].sort((a,b) => b[1]-a[1])[0];
  const largestTheme = [...themes].sort((a,b) => b[1]-a[1])[0];
  const details = [`名单覆盖 ${industries.size} 个已确认行业`];
  if(largestIndustry) details.push(`最多为${largestIndustry[0]} ${largestIndustry[1]}/${unique.length}`);
  if(largestTheme?.[1] > 1) details.push(`共同轮动主题 ${largestTheme[0]} ${largestTheme[1]}/${unique.length}`);
  if(largestIndustry?.[1] > 1 || largestTheme?.[1] > 1) details.push('同向风险需合并评估，分行业展示不等于持仓分散');
  return details.join('；');
}

function marketRecommendationPools(stable = [], momentum = []){
  const permission = item => item.planState?.currentPermission || item.entryPermission
    || item.strategyDecision?.entryPermission || 'watch';
  return {
    strict:stable.filter(item => permission(item) === 'allowed'),
    watch:stable.filter(item => permission(item) !== 'allowed'),
    momentum:[...momentum]
  };
}

function createMarketSaveSnapshot(track, rows, analysisId){
  return {track, analysisId:String(analysisId || ''), createdAt:new Date().toISOString(), rows:JSON.parse(JSON.stringify(rows || []))};
}

function recommendationFactorText(item){
  const factors = item?.factorAnalysis;
  if(!factors || !Number.isFinite(Number(factors.score))) return '多因子数据不足';
  return `多因子 ${Math.round(Number(factors.score))} · ${Number(factors.available) || 0}/${Number(factors.total) || 0}项`;
}

function recommendationCanslimText(item){
  const model = item?.canslim;
  if(!model || !Number.isFinite(Number(model.score))) return 'CANSLIM待补充';
  return `CANSLIM ${Math.round(Number(model.score))} · ${Number(model.available) || 0}/${Number(model.total) || 7}维`;
}

function compositeHtml(c,detail=false,position=null,analysis={}){
  if(!c?.scores) return '';
  const scores = Object.entries(c.scores).map(([name,row])=>name+' '+(row.score??'待核验')+(detail?'（覆盖 '+row.coverage+'%）':'')).join(' · ');
  if(!detail) return '<small>研究分 · '+escapeHtml(scores)+' · '+escapeHtml(c.stage)+'</small>';
  const amount = v=>Number.isFinite(v)?(v/10000).toFixed(1)+'万':'待核验';
  const m = c.minutes;
  const factors = c.factors.map(f=>f.name+' '+(f.value===null?'缺失':f.value>0?'偏强':f.value<0?'偏弱':'中性'));
  const windows = c.windows || {};
  const gain = position?.costPrice>0 && analysis.latestPrice>0 ? analysis.latestPrice/position.costPrice-1 : null;
  const strong = c.net>0 && m.changes?.[15]>0 && c.vwap>0 && analysis.latestPrice>=c.vwap;
  const protection = gain===null || c.stage==='时点待核验' ? '' :
    position.availableQuantity===0 ? 'T+1 锁定，不能当日卖出；次日重新核验' :
    analysis.latestPrice<analysis.supportPrice ? '支撑已破，优先复核原失效位' :
    gain>=.015 ? strong ? '浮盈达1.5%且资金回流，跟踪均价与前低保护利润' :
      '浮盈达1.5%，资金延续未确认，复核原分批止盈计划' : '浮盈未达1.5%，按原持仓失效条件跟踪';
  const lines = [
    scores, factors.join(' · '),
    '当日主力 '+amount(c.net)+' · 板块主力 '+amount(c.sectorNet)+' · 分时均价 '+(c.vwap?.toFixed(2)??'待核验'),
    m.flowTime ? m.flowTime+' 主力净变化 · '+[1,5,15,30].map(n=>n+'分钟 '+amount(m.changes[n])).join(' · ') : '分钟资金缺失或过期，未判断尾盘资金回流',
    m.orders ? '超大单 '+amount(m.orders.superLarge)+' · 大单 '+amount(m.orders.large)+' · 中单 '+amount(m.orders.medium)+' · 小单 '+amount(m.orders.small) : '',
    c.rolling?.some(Number.isFinite) ? '含当日滚动汇总 · '+c.rolling.map((v,i)=>[3,5,10][i]+'日 '+amount(v)).join(' · ') : '',
    windows.endDate ? '逐日档案截至 '+windows.endDate+' · '+[3,5,10,20,60].map(n=>n+'日 '+amount(windows[n])).join(' · ') : '',
    protection,
    '约束：'+(c.reasons.join('；')||'仍以原入场许可为准'),
    ...c.scenarios
  ];
  return '<div class="entry-assessment neutral"><b>综合研究 · '+escapeHtml(c.stage)+' · '+escapeHtml(c.date || '')+'</b>'+
    lines.filter(Boolean).map(line=>'<span>'+escapeHtml(line)+'</span>').join('')+
    '<small>研究分不是胜率，不改变入场许可。缺失项按中性计，覆盖不足60%不评分。</small></div>';
}

function recommendationCardHtml(item, selectable=false){
  if (!selectable && item.signal==='主升龙观察') return `<button class="market-row" data-market-recommendation="${escapeHtml(item.code)}"><span><b>${escapeHtml(item.name)}</b> ${escapeHtml(item.code)} ${dragonCoreHtml(item)} ${item.dragonCore?.competitionSlot ? '<span class="badge b-amber">同簇竞争</span>' : ''}</span><span>${yuan(item.price)} <b class="${pctClass(item.changePct)}">${formatPct(item.changePct)}</b></span></button>`;
  const industry = recommendationIndustry(item);
  const sectorLabel = item.factorAnalysis?.sectorProfile?.label || '板块待确认';
  const changeClass = Number.isFinite(item.changePct) ? pctClass(item.changePct) : 'neutral';
  const scoreLabel = ['观察候选','环境观察'].includes(item.recommendationTier)
    || String(item.recommendationTier || '').startsWith('短线修复') ? '观察评分' : '推荐评分';
  const verdictLabel = item.signal === '强势追踪' || item.recommendationTier === '环境观察' ? item.entryAssessment?.status : item.verdict;
  const confidence = item.dataConfidence ? `数据可信度 ${item.dataConfidence.label} ${item.dataConfidence.available}/${item.dataConfidence.total}` : '数据可信度待评估';
  const unifiedScore = item.scoreCard?.recommendation ?? item.signalScore ?? item.score;
  const momentumBadge = item.momentumGroup ? `<span class="market-signal ${item.momentumGroup === '回踩待触发' ? 'b-blue' : 'b-yellow'}">${escapeHtml(item.momentumGroup)}</span>` : '';
  const shortState = {'observation':'观察','condition-pending':'待触发','verified-trigger':'影子触发','overheated':'过热禁追','invalid':'失效'}[item.shortRebound?.state];
  const shortBadge = shortState ? `<span class="market-signal ${['invalid','overheated'].includes(item.shortRebound.state) ? 'b-red' : 'b-amber'}">${escapeHtml(shortState)}</span>` : '';
  const intradayBadge = item.intradayStructure?.state === 'retest-confirmed'
    ? `<span class="market-signal ${item.intradayPlanState?.currentPermission === 'allowed' ? 'b-blue' : 'b-yellow'}">${item.intradayPlanState?.currentPermission === 'allowed' ? '60分影子触发' : '60分回踩待确认'}</span>` : '';
  const codeClean = String(item.code || '').slice(-6);
  const boardBadge = typeof stockBoardBadgeHtml === 'function' ? stockBoardBadgeHtml(item.code)
    : /^68[89]/.test(codeClean) ? '<span class="board-badge board-ke" title="科创板（20%涨跌幅限制·200股起）">科</span>'
      : /^30[01]/.test(codeClean) ? '<span class="board-badge board-chuang" title="创业板（20%涨跌幅限制）">创</span>' : '';
  const abnormalObj = typeof resolveStockAbnormalMovement === 'function' ? resolveStockAbnormalMovement(item) : item.abnormalMovement;
  const abnormalBadge = typeof stockAbnormalBadgeHtml === 'function' ? stockAbnormalBadgeHtml(item)
    : (abnormalObj?.active && (abnormalObj?.policyOnly || abnormalObj?.schema === 'policy-risk-v1'))
      ? `<span class="board-badge abnormal-badge ${abnormalObj.policyStatus === 'triggered' || abnormalObj.badgeTone === 'policy-triggered' ? 'abnormal-policy-triggered' : 'abnormal-policy-near'}" title="政策风控异动：${escapeHtml(abnormalObj.summary || '政策监控异动')}">异</span>` : '';
  const leaderBadge = item.moduleLeaderProfile?.isLeader
    ? `<span class="market-signal b-red" title="${escapeHtml(item.moduleLeaderProfile.summary || item.moduleLeaderProfile.role)}">${escapeHtml(item.moduleLeaderProfile.role)}</span>`
    : '';
  const horizonText = item.holdingPeriod || item.holdingProfile?.primary || '周期待确认';
  const horizonTone = typeof horizonBadgeTone === 'function' ? horizonBadgeTone(horizonText)
    : /待确认/.test(horizonText) ? 'b-gray'
      : /^长期|^中长线/.test(horizonText) ? 'b-green'
        : /^中期|^波段/.test(horizonText) ? 'b-purple' : 'b-blue';
  const horizonInline = item.holdingProfile?.profiles?.length === 3
    ? `<small class="horizon-inline-summary">三维周期：${item.holdingProfile.profiles.map(p => `${escapeHtml(p.label)}·${escapeHtml(p.rating || (p.qualified ? '适宜' : '观察'))}(${escapeHtml(p.score)})`).join(' ｜ ')}</small>`
    : '';
  const abnormalInline = abnormalObj?.active && (abnormalObj?.policyOnly || abnormalObj?.schema === 'policy-risk-v1')
    ? `<small class="abnormal-inline-summary">政策异动：${escapeHtml(abnormalObj.summary || abnormalObj.primaryType || '政策风控异动')}</small>`
    : '';
  const themeEvidence = (item.themeRegimes || []).slice(0,2).map(row => `${row.name}：${row.state}`).join('；');
  const content = `<span class="market-stock-content"><b class="market-stock-head"><span class="market-stock-name">${escapeHtml(item.name)}</span><span class="code">${escapeHtml(item.code)}</span>${boardBadge}${abnormalBadge}<span class="market-signal ${badgeClass(item.signal)}">${escapeHtml(item.signal || '待突破')}</span>${leaderBadge}${momentumBadge}${shortBadge}${intradayBadge}<span class="market-signal ${badgeClass(item.newsLabel)}">${escapeHtml(item.newsLabel || '消息中性')}</span><span class="market-signal ${horizonTone}">${escapeHtml(horizonText)}</span><span class="market-current-price">${yuan(item.price)}</span><span class="market-current-change ${changeClass}">${formatPct(item.changePct)}</span></b>
    <span>${escapeHtml(sectorLabel)}${item.moduleLeaderProfile?.role && !item.moduleLeaderProfile.isLeader ? ` · ${escapeHtml(item.moduleLeaderProfile.role)}` : ''} · ${escapeHtml(verdictLabel || '等待确认')} · ${scoreLabel} ${escapeHtml(unifiedScore)} · ${escapeHtml(confidence)} · ${escapeHtml(recommendationCanslimText(item))} · ${escapeHtml(recommendationFactorText(item))} · MA30 ${yuan(item.ma30)} · 突破价 ${yuan(item.breakoutPrice)}</span>
    ${horizonInline}
    ${typeof unifiedStrategyCardBadgeHtml === 'function' ? unifiedStrategyCardBadgeHtml(item) : ''}
    ${typeof multiHorizonCardSummaryHtml === 'function' ? multiHorizonCardSummaryHtml(item) : ''}
    ${compositeHtml(item.composite)}
    ${abnormalInline}
    ${themeEvidence ? `<small>题材双轨影子观察：${escapeHtml(themeEvidence)}；不改变当前入场许可</small>` : ''}
    ${item.executionTiming?.summary ? `<small>${escapeHtml(item.executionTiming.summary)}</small>` : ''}
    <small>${escapeHtml(item.reason || '')}</small></span>`;
  if(selectable) return `<label class="market-recommendation market-stock-choice" data-market-industry="${escapeHtml(industry)}"><input type="checkbox" data-market-stock-choice="${escapeHtml(item.code)}" checked />${content}</label>`;
  return `<button class="market-recommendation" data-market-recommendation="${escapeHtml(item.code)}" data-market-industry="${escapeHtml(industry)}">${content}</button>`;
}

function groupedRecommendationHtml(items, selectable=false, card=recommendationCardHtml){
  const groups = new Map();
  (items || []).forEach(item => {
    const industry = recommendationIndustry(item);
    if(!groups.has(industry)) groups.set(industry, []);
    groups.get(industry).push(item);
  });
  return [...groups.entries()].map(([industry, group]) => {
    const profile = group.find(item => item.factorAnalysis?.sectorProfile)?.factorAnalysis?.sectorProfile;
    const flow = group[0].sectorFlow;
    const meta = profile ? `${profile.label} · 板块评分 ${profile.score} · ${group.length}只` :
      (Number.isFinite(flow) ? '板块净额 '+formatNumber(flow/1e8,2)+' 亿 · ' : '')+group.length+'只';
    return `<section class="market-industry-group" data-market-industry-group="${escapeHtml(industry)}"><div class="market-industry-head"><b>${escapeHtml(industry)}</b><span>${escapeHtml(meta)}</span></div>${group.map(item => card(item, selectable)).join('')}</section>`;
  }).join('');
}

function renderMarketOverview(result){
  latestMarketOverview = result;
  if(result.intradayWatch?.length && !result.stale && window.stockApi?.reviewIntradayWatch){
    window.stockApi.reviewIntradayWatch(result.intradayWatch).then(rows=>{
      if(latestMarketOverview!==result) return;
      result.intradayWatch=rows;
      renderIntradayWatch();
    }).catch(()=>{
      if(latestMarketOverview!==result) return;
      result.intradayWatch=result.intradayWatch.map(q=>({...q,label:'分钟核验失败',confirmed:false}));
      renderIntradayWatch();
    });
  }
  if(marketSaveSnapshot && !marketSaveSnapshot.rows[0]?.cycleDate && result?.snapshotId && marketSaveSnapshot.analysisId !== result.snapshotId){
    $('marketSaveSnapshotMeta').textContent = `已冻结分析版本 ${marketSaveSnapshot.analysisId || '待确认'}；后台已有新分析，可关闭后重新打开载入`;
  }
  $('marketAnalysis').textContent = result.analysis || '市场分析暂不可用。';
  $('marketUpdated').textContent = result.fetchedAt
    ? `${result.sessionPhase?.label || result.observationPhase?.label || '时点待确认'} · ${new Date(result.fetchedAt).toLocaleTimeString('zh-CN', {hour12:false})} · 下次自动刷新约${Math.round(marketRefreshIntervalMs(result.sessionPhase)/60000)}分钟${result.dataRoot ? ' · 数据目录已确认' : ''}`
    : '等待更新';
  $('marketUpdated').title = result.dataRoot ? `当前数据根：${result.dataRoot}` : '';
  $('marketIndices').innerHTML = (result.indices || []).map(index => `<div class="market-index">
    <div><b>${escapeHtml(index.name)}</b><span> ${escapeHtml(index.code)}</span></div>
    <div class="${pctClass(index.changePct)}"><b>${formatNumber(index.price)}</b><span> ${formatPct(index.changePct)}</span></div>
  </div>`).join('') || '<div class="market-row"><span>指数行情暂不可用</span></div>';
  $('marketUp').textContent = result.breadth?.up ?? '--';
  $('marketDown').textContent = result.breadth?.down ?? '--';
  $('marketFlat').textContent = result.breadth?.flat ?? '--';
  $('marketTurnover').textContent = money(result.turnover);
  const macroPulseNode = $('marketMacroPulse');
  if(macroPulseNode){
    const mSent = result.marketSentiment;
    const mCap = result.marketCapitalFlow;
    if(mSent?.available || mCap?.available){
      macroPulseNode.classList.remove('hidden');
      const sentTone = mSent?.tone === 'positive' ? 'b-green' : mSent?.tone === 'negative' ? 'b-red' : 'b-amber';
      const capTone = mCap?.tone === 'positive' ? 'b-green' : mCap?.tone === 'negative' ? 'b-red' : 'b-amber';
      const gate = mSent?.strategyGate || null;
      const gateTone = gate?.tone === 'positive' ? 'b-green' : gate?.tone === 'negative' ? 'b-red' : 'b-amber';
      macroPulseNode.innerHTML = `<div class="macro-pulse-row">
          <span>市场情绪周期</span>
          <b class="badge ${sentTone}">${escapeHtml(mSent?.cycle || '待核验')}${mSent?.consecutiveClimaxDays >= 2 ? ` · 连潮${escapeHtml(mSent.consecutiveClimaxDays)}日` : ''}${mSent?.score != null ? ` · ${escapeHtml(mSent.score)}分` : ''}${mSent?.positionCapPct != null ? ` · 仓位≤${escapeHtml(mSent.positionCapPct)}%` : ''}</b>
        </div>
        ${mSent?.openedLimitRate != null || mSent?.up5 != null ? `<small class="macro-pulse-sub">${mSent.openedLimitRate != null ? `实时炸板率 ${escapeHtml(mSent.openedLimitRate)}%` : ''}${mSent.openedLimitRate != null && mSent.up5 != null ? ' · ' : ''}${mSent.up5 != null ? `大涨≥5% ${escapeHtml(mSent.up5)}家 / 大跌≤-5% ${escapeHtml(mSent.down5 ?? '--')}家` : ''}</small>` : ''}
        <div class="macro-pulse-row">
          <span>大盘主力流向</span>
          <b class="badge ${capTone}">${escapeHtml(mCap?.state || '待核验')}${mCap?.totalMainNetInflow != null ? ` · ${mCap.totalMainNetInflow >= 0 ? '+' : '-'}${money(Math.abs(mCap.totalMainNetInflow))}` : ''}</b>
        </div>
        ${mCap?.available ? `<small class="macro-pulse-sub">${escapeHtml(mCap.inflowSectorCount)}/${escapeHtml(mCap.totalSectorCount)}模块净流入(${escapeHtml(mCap.inflowSectorRatioPct)}%) · ${escapeHtml(mCap.styleBias || '均衡')}</small>` : ''}
        ${gate ? `<div class="macro-pulse-row">
          <span>策略总闸门</span>
          <b class="badge ${gateTone}">${escapeHtml(gate.label)}${gate.allowMomentumNewEntry === false ? ' · 强势暂停' : gate.momentumQuota != null ? ` · 强势≤${escapeHtml(gate.momentumQuota)}只` : ''}</b>
        </div>` : ''}
        ${gate?.reason ? `<small class="macro-pulse-sub">${escapeHtml(gate.reason)}</small>` : ''}
        ${mSent?.routingAdvice ? `<small class="macro-pulse-advice"><b>推股路由：</b>${escapeHtml(mSent.routingAdvice)}</small>` : ''}`;
    }else{
      macroPulseNode.classList.add('hidden');
      macroPulseNode.innerHTML = '';
    }
  }
  const rotationDetail = item => [item.rotationPhase ? `${item.rotationPhase.phase}（可信度${item.rotationPhase.confidence}）` : item.rotationState, item.themeRegime?.state ? `双轨影子：${item.themeRegime.state}（${item.themeRegime.capital?.direction || '资金待核验'}）` : '',item.shadowRotation?.phase ? `影子阶段 ${item.shadowRotation.phase}` : '',item.ma20AboveRatio != null ? `MA20上方${(item.ma20AboveRatio*100).toFixed(0)}% / MA30上方${(item.ma30AboveRatio*100).toFixed(0)}%，结构覆盖${(item.structureCoverage*100).toFixed(0)}%` : '成员均线待核验',item.exTop3UpRatio != null ? `去前三上涨${(item.exTop3UpRatio*100).toFixed(0)}%` : '', item.rotationIntraday?.retreating ? item.rotationIntraday.state : '', item.rotationTransition?.available || !item.capitalTrend?.available ? item.rotationTransition?.state : '', item.capitalStale ? '资金缓存待核验' : '', item.participation?.summary || (item.upRatio != null && Number.isFinite(Number(item.upRatio)) ? `上涨${(Number(item.upRatio) * 100).toFixed(0)}%` : ''), item.capitalEstimated === false && !item.capitalStale && item.mainNetPct != null && Number.isFinite(Number(item.mainNetPct)) ? `净占比${Number(item.mainNetPct) >= 0 ? '+' : ''}${Number(item.mainNetPct).toFixed(2)}%` : '', item.capitalTrend?.available ? `5日净额${money(item.mainNet5)} / 10日净额${money(item.mainNet10)}` : '', item.capitalTradeDate ? `资金截至${item.capitalTradeDate}` : '', item.capitalRank && !item.capitalStale ? `资金第${item.capitalRank}` : '', item.leader ? `领涨 ${item.leader}` : ''].filter(Boolean).join(' · ');
  const strong = (result.sectors || []).slice(0, 4).map(item => marketRow(item, formatPct(item.changePct), rotationDetail(item))).join('');
  const weak = (result.weakSectors || []).slice(0, 2).map(item => marketRow(item, formatPct(item.changePct), rotationDetail(item) || '回落')).join('');
  $('marketSectors').innerHTML = strong + weak || '<div class="market-row"><span>板块轮动暂不可用</span></div>';
  const hasDirectSectorCapital = (result.fundSectors || []).some(item => item.capitalEstimated === false && !item.capitalStale && item.mainNetInflow != null && Number.isFinite(Number(item.mainNetInflow)));
  $('marketFundsTitle').textContent = hasDirectSectorCapital ? '板块主力资金' : (result.fundSectors || []).some(item=>item.capitalStale) ? '板块资金（缓存待核验）' : '板块活跃度（量价估算）';
  const capitalMeta = result.sectorCapital;
  $('marketCapitalMeta').textContent = capitalMeta?.direct
    ? `${capitalMeta.stale ? '缓存回退' : capitalMeta.cached ? '短时缓存' : '实时'} · ${capitalMeta.source || '板块资金接口'}${capitalMeta.fetchedAt ? ` · ${new Date(capitalMeta.fetchedAt).toLocaleTimeString('zh-CN', {hour12:false})}` : ''}`
    : '未取得真实板块资金，本轮使用全市场涨幅、广度和成交活跃度估算';
  $('marketFunds').innerHTML = (result.fundSectors || []).slice(0, 5).map(item => marketRow(item, item.capitalEstimated === false ? money(item.mainNetInflow) : `评分 ${Math.round(Number(item.rotationScore || 0))}`, rotationDetail(item))).join('') || '<div class="market-row"><span>板块资金暂不可用</span></div>';
  const activeStocks = (result.activeStocks || []).slice(0, 6).map(item => `${item.name} ${money(item.amount)}`).join('、');
  $('marketActiveStocks').innerHTML = activeStocks ? `<b>成交活跃个股：</b>${escapeHtml(activeStocks)}` : '';
  const limits = result.limits || {};
  const upStocks = (limits.upStocks || []).slice(0, 6).map(item => `${item.name}${item.industry ? `(${item.industry})` : ''}`).join('、');
  const downStocks = (limits.downStocks || []).slice(0, 4).map(item => item.name).join('、');
  const auctionLimits = limits.auctionUpCount != null || limits.auctionDownCount != null;
  $('marketLimits').innerHTML = `<div class="market-limit-summary"><span class="up">${auctionLimits ? '竞价触及涨停' : '涨停'} ${auctionLimits ? limits.auctionUpCount : limits.upCount ?? '--'}</span><span class="down">${auctionLimits ? '竞价触及跌停' : '跌停'} ${auctionLimits ? limits.auctionDownCount : limits.downCount ?? '--'}</span></div>
    ${upStocks ? `<div class="market-stocks"><b>涨停代表：</b>${escapeHtml(upStocks)}</div>` : ''}
    ${downStocks ? `<div class="market-stocks"><b>跌停代表：</b>${escapeHtml(downStocks)}</div>` : ''}
    ${limits.observationReason ? `<div class="market-stocks"><small>${escapeHtml(limits.observationReason)}</small></div>` : ''}`;
  loadCycleSignals();
  const coverage = result.recommendationCoverage || {};
  const experiment = coverage.strategyExperiment || {};
  const strategyNames = {
    'trend-breakout':'趋势突破','consolidation-breakout':'整理突破','first-pullback':'首次回踩','rebound':'反弹',
    'sector-rotation':'板块轮动','growth-quality':'成长质量','high-tight-flag-shadow':'高旗形影子','legacy-v18':'兼容策略'
  };
  const experimentMatches = Object.entries(experiment.matches || {}).sort((a,b) => b[1] - a[1])
    .map(([id,count]) => `${strategyNames[id] || id} ${count}`).join(' · ');
  const experimentPublished = experiment.published ?? experiment.evaluated;
  $('strategyExperimentSummary').textContent = experimentPublished != null
    ? `${coverage.modelVersion || '当前模型'} · 影子模式 · 已发布 ${experimentPublished} 条${experimentMatches ? ` · ${experimentMatches}` : ' · 暂无策略命中'}；命中数不是收益率。`
    : '本轮尚无可发布的策略实验摘要。';
  const background = result.backgroundCandidates || [];
  $('marketBackgroundCandidates').textContent = background.length
    ? `历史待筛 ${background.length} 只（${coverage.fullMarketHistoryDate || '日期待核验'}）；需完成今日行情、资金、消息及公司风险核验后才可能进入推荐。`
    : '当前没有可复用的历史待筛候选。';
  const marketNews = result.newsContext?.items || [];
  const decisionNews = result.newsContext?.decisionItems || [];
  const newsReason = result.components?.news?.reason;
  $('marketNews').innerHTML = `<div class="market-stocks">${escapeHtml(newsReason || result.newsContext?.summary || '消息面暂不可用')}</div>${decisionNews.length ? `<div class="market-coverage">影响本轮判断：${escapeHtml(decisionNews.map(item => `${item.title}（${item.weightedScore > 0 ? '+' : ''}${item.weightedScore}）`).join('；'))}</div>` : ''}${marketNews.slice(0, 5).map(item => `<a class="market-news-row" href="#" data-market-news-link="${escapeHtml(safeHttpUrl(item.link))}">${escapeHtml(item.title)}<span>${escapeHtml(item.source || '')} · ${escapeHtml(item.publishedAt || '')}</span></a>`).join('')}`;
  document.querySelectorAll('[data-market-news-link]').forEach(link => link.onclick = (event) => {
    event.preventDefault();
    if(link.dataset.marketNewsLink) window.stockApi?.openExternal?.(link.dataset.marketNewsLink);
  });
  const errorBox = $('marketError');
  const errors = result.errors || [];
  const warnings = result.warnings || [];
  errorBox.classList.toggle('hidden', !errors.length && !warnings.length);
  errorBox.textContent = errors.length ? `部分数据异常：${errors.join('；')}` : warnings.length ? `数据提示：${warnings.join('；')}` : '';
  const detailStock = findStockByCode(activeDetailCode);
  const historyResult = detailHistoryCache.get(activeDetailCode);
  if(detailStock && historyResult) renderHistoryAnalysis(detailStock, historyResult);
}

function loadMarketOverview(force=false, silent=false){
  if(marketOverviewPending) return marketOverviewPending;
  marketOverviewPending = performMarketRefresh(force, silent).finally(() => { marketOverviewPending = null; });
  return marketOverviewPending;
}

function marketRefreshNotice(result={}){
  if(result.refreshFailed) return {message:'大盘核心行情更新失败，已保留最近一次可用画面',type:'warn'};
  const components=result.components || {};
  const core=[components.indices,components.breadth,components.turnover].filter(Boolean);
  const coreFailed=core.length ? core.every(item=>['unavailable','empty'].includes(item.status)) : (result.errors || []).some(error=>/指数行情失败|全市场行情失败/.test(error));
  if(coreFailed) return {message:'大盘核心行情更新失败，已保留最近一次可用画面',type:'warn'};
  const corePartial=core.some(item=>['partial','unavailable','empty'].includes(item.status));
  const notices=[corePartial ? '大盘行情部分更新' : core.length && core.every(item=>item.status === 'stale') ? '大盘行情显示上一交易日收盘参考' : '大盘行情已更新'];
  if(components.indices?.status === 'partial') notices.push(`指数${components.indices.sampleCount ?? '?'}/${components.indices.expectedCount ?? 3}项更新`);
  else if(components.indices?.status === 'unavailable') notices.push('指数行情暂不可用');
  if(components.breadth?.status === 'partial') notices.push('全市场行情覆盖不完整');
  else if(components.breadth?.status === 'unavailable') notices.push('全市场行情暂不可用');
  if(components.turnover?.status === 'unavailable') notices.push('成交额暂不可用');
  if(components.news?.status === 'unavailable') notices.push('市场消息暂不可用');
  else if(components.news?.status === 'stale') notices.push('市场消息显示历史参考');
  if(components.sectorCapital?.status === 'stale') notices.push('板块资金显示历史参考');
  else if(components.sectorCapital?.status === 'unavailable') notices.push('板块资金暂不可用');
  const degraded=notices.length > 1 || Object.values(components).some(item=>['partial','stale','unavailable'].includes(item?.status));
  return {message:notices.join('；'),type:corePartial ? 'warn' : degraded ? 'info' : 'success'};
}

function marketRefreshIntervalMs(sessionPhase={}){
  if(['morning','afternoon','opening-auction','closing-auction','opening-wait'].includes(sessionPhase.phase)) return 60_000;
  if(sessionPhase.phase === 'lunch') return 5 * 60_000;
  if(['closed','close-pending'].includes(sessionPhase.phase)) return 15 * 60_000;
  return 30 * 60_000;
}

function scheduleMarketOverviewRefresh(){
  clearTimeout(marketOverviewTimer);
  const interval=marketRefreshIntervalMs(latestMarketOverview?.sessionPhase);
  marketOverviewTimer=setTimeout(()=>{
    scheduleMarketOverviewRefresh();
    if(!marketOverviewPending) void loadMarketOverview();
  },interval);
  return interval;
}

async function performMarketRefresh(force=false, silent=false){
  if(!window.stockApi?.fetchMarketOverview) return latestMarketOverview;
  marketOverviewRefreshing = true;
  $('refreshMarketOverview').disabled = true;
  $('refreshMarketOverview').textContent = '刷新中';
  $('marketUpdated').textContent = '正在连接行情接口';
  const stopProgress = window.stockApi.onMarketProgress?.(progress => {
    $('marketUpdated').textContent = progress.message;
    if(progress.snapshot?.indices?.length){
      const snapshot = progress.snapshot;
      $('marketIndices').innerHTML = snapshot.indices.map(index => `<div class="market-index"><div><b>${escapeHtml(index.name)}</b><span> ${escapeHtml(index.code)}</span></div><div class="${pctClass(index.changePct)}"><b>${formatNumber(index.price)}</b><span> ${formatPct(index.changePct)}</span></div></div>`).join('');
      $('marketUp').textContent = snapshot.breadth?.up ?? '--';
      $('marketDown').textContent = snapshot.breadth?.down ?? '--';
      $('marketFlat').textContent = snapshot.breadth?.flat ?? '--';
      $('marketTurnover').textContent = money(snapshot.turnover);
      $('marketUpdated').textContent = progress.message;
    }
  });
  try{
    const result = await window.stockApi.fetchMarketOverview({force, favoriteOutcomes:favoriteOutcomeRows()});
    renderMarketOverview(result);
    if(force && !silent) {
      const notice=marketRefreshNotice(result);
      notify(notice.message,notice.type);
    }
    return result;
  }catch(err){
    $('marketError').classList.remove('hidden');
    $('marketError').textContent = `大盘数据更新失败：${err.message || err}`;
    $('marketUpdated').textContent = '更新失败，保留当前显示';
    if(force && !silent) notify(`大盘数据更新失败：${err.message || err}`, 'error');
    return null;
  }finally{
    stopProgress?.();
    marketOverviewRefreshing = false;
    $('refreshMarketOverview').disabled = false;
    $('refreshMarketOverview').textContent = '刷新';
  }
}

function describeClickTarget(target){
  const data = {...target.dataset};
  const isSensitive = target.id === 'pushKeyValueInput' || target.type === 'password';
  const rawText = isSensitive ? (target.placeholder || target.id || '') : (target.innerText || target.value || target.placeholder || target.id || target.className || '');
  const text = String(rawText).replace(/\s+/g, ' ').trim().slice(0, 80);
  return {
    id: target.id || '',
    tag: target.tagName,
    className: String(target.className || '').slice(0, 80),
    text,
    data
  };
}

function badgeClass(v){
  const text = String(v || '');
  if(['龙头','已突破','突破确认','重点关注','消息确认','强势追踪'].includes(text)) return 'b-red';
  if(['趋势关注','突破后运行','已反弹','底部吸筹'].includes(text)) return 'b-green';
  if(['待突破','接近突破','突破蓄势','震荡洗盘','横盘观察','盘中突破，等待收盘确认','爆量观察','等待确认','观察关注','中线关注','底部待反弹'].includes(text)) return 'b-amber';
  if(['待观察','待分析','待刷新','核心候选','产业链候选','短期'].includes(text) || /^短线/.test(text)) return 'b-blue';
  if(['待回调','调整中','趋势偏弱','高弹性关注','消息谨慎'].includes(text)) return 'b-purple';
  return 'b-gray';
}

function stockTagValues(stock = {}){
  const values = stock.marketSignal
    ? [stock.marketSignal, stock.newsLabel || stock.focus]
    : [stock.type, stock.status, stock.focus];
  return [...new Set(values.filter(Boolean))];
}

function stockTagsHtml(stock, className='badge'){
  return stockTagValues(stock).map(value => `<span class="${className} ${badgeClass(value)}">${escapeHtml(value)}</span>`).join('');
}

function stockBoardBadgeHtml(code){
  const clean = String(code || '').slice(-6);
  if(/^68[89]/.test(clean)) return '<span class="board-badge board-ke" title="科创板（20%涨跌幅限制·200股起）">科</span>';
  if(/^30[01]/.test(clean)) return '<span class="board-badge board-chuang" title="创业板（20%涨跌幅限制）">创</span>';
  return '';
}

function resolveStockAbnormalMovement(stock, historyResult=null){
  const toFin = v => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v))) ? Number(v) : null;
  const pctStr = v => v === null ? '--' : `${v > 0 ? '+' : ''}${v.toFixed(2)}%`;
  const rnd = (v, d=2) => (v !== null && Number.isFinite(v)) ? Number(v.toFixed(d)) : null;
  const amtStr = v => {
    if(v === null) return '--';
    const abs = Math.abs(v);
    return abs >= 1e8 ? `${(abs / 1e8).toFixed(2)}亿` : abs >= 1e4 ? `${(abs / 1e4).toFixed(0)}万` : `${abs.toFixed(0)}元`;
  };
  const isPolicyValid = obj => Boolean(obj && typeof obj === 'object' && (obj.policyOnly === true || obj.schema === 'policy-risk-v1') && obj.policy && typeof obj.policy === 'object');
  const cleanCode = String(stock?.code || '').slice(-6);
  const cachedHist = !historyResult && cleanCode && typeof detailHistoryCache !== 'undefined'
    ? detailHistoryCache?.get?.(cleanCode) || null
    : null;
  const effectiveHistory = historyResult || cachedHist;
  const fromAnalysis = effectiveHistory?.analysis?.abnormalMovement || effectiveHistory?.investmentAnalysis?.abnormalMovement;
  const analysisFresh = !effectiveHistory?.analysis?.tradeDate || !stock?.tradeDate || effectiveHistory.analysis.tradeDate === stock.tradeDate;
  if(isPolicyValid(fromAnalysis) && analysisFresh && (toFin(stock?.mainNetInflow) === null || fromAnalysis.metrics?.mainNetInflow !== null)){
    return fromAnalysis;
  }
  if(!historyResult && !(cachedHist?.history?.length) && isPolicyValid(stock?.abnormalMovement)
    && (!stock.tradeDate || !stock.abnormalMovement.tradeDate || stock.abnormalMovement.tradeDate === stock.tradeDate)){
    return stock.abnormalMovement;
  }
  const s = stock || {};
  const a = effectiveHistory?.analysis || s.analysis || {};
  const clean = String(s.code || '').slice(-6);
  const stockName = String(s.name || '');
  const isST = /^(?:\*?ST|S\*ST|SST)/i.test(stockName.trim());
  const isKe = /^68[89]/.test(clean);
  const isChuang = /^30[01]/.test(clean);
  const isBj = /^(920|8|4)/.test(clean);
  const isSH = clean.startsWith('60') || isKe;
  const boardName = isKe ? '科创板' : isChuang ? '创业板' : isBj ? '北交所' : (isSH ? '沪主板' : '深主板');
  const limitPct = isBj ? 30 : (isKe || isChuang) ? 20 : (isST ? 5 : 10);
  const chaseCapPct = isBj ? 9 : (isKe || isChuang) ? 7 : 5;
  const threshold3 = isBj ? 40 : (isKe || isChuang) ? 30 : (isST ? 12 : 20);
  const severe10Count = (isKe || isChuang || isBj) ? 3 : 4;
  const benchmarkKey = isKe ? 'star' : isChuang ? 'chinext' : isBj ? 'bse' : (isSH ? 'shMain' : 'szMain');
  const defaultBenchName = isKe ? '科创50' : isChuang ? '创业板综' : isBj ? '北证50' : (isSH ? '上证A指' : '深证A指');
  const defaultProxyName = isKe || isChuang ? '创业板指' : (isSH || isBj) ? '上证指数' : '深证成指';

  const price = toFin(s.price ?? a.latestPrice);
  const changePct = toFin(s.changePct);
  const prevClose = toFin(s.prevClose) ?? (price !== null && changePct !== null && changePct > -99 ? price / (1 + changePct / 100) : null);
  const open = toFin(s.open);
  const high = toFin(s.high);
  const low = toFin(s.low);
  const effChangePct = changePct ?? (price > 0 && prevClose > 0 ? rnd((price / prevClose - 1) * 100, 2) : null);
  const amplitude = toFin(s.amplitude) ?? (high > 0 && low > 0 && prevClose > 0 ? rnd((high - low) / prevClose * 100, 2) : null);
  const volumeRatio = toFin(s.snapshotVolumeRatio ?? s.volumeRatio ?? a.volumeRatio ?? a.intradayCumulativeVolumeRatio);
  const turnoverRate = toFin(s.turnoverRate);
  const upperLimit = toFin(s.upperLimit);
  const lowerLimit = toFin(s.lowerLimit);
  const floatCap = toFin(s.floatMarketCap ?? s.totalMarketCap);
  const curFlow = effectiveHistory?.fundFlowPeriod?.current && !effectiveHistory.fundFlowPeriod.current.estimated ? effectiveHistory.fundFlowPeriod.current : null;
  const mainNetInflow = toFin(curFlow?.mainNetInflow ?? (!s.fundFlowEstimated && s.fundFlowStatus !== 'stale' ? s.mainNetInflow : null));
  const mainNetPct = toFin(curFlow?.mainNetPct ?? (!s.fundFlowEstimated && s.fundFlowStatus !== 'stale' ? s.mainNetPct : null));

  const maxGain = high > 0 && prevClose > 0 ? rnd((high / prevClose - 1) * 100, 2) : null;
  const maxDrop = low > 0 && prevClose > 0 ? rnd((low / prevClose - 1) * 100, 2) : null;
  const pullbackHigh = high > 0 && price > 0 && high >= price ? rnd((price / high - 1) * 100, 2) : null;
  const reboundLow = low > 0 && price > 0 && price >= low ? rnd((price / low - 1) * 100, 2) : null;
  const gapPct = open > 0 && prevClose > 0 ? rnd((open / prevClose - 1) * 100, 2) : null;

  // Build policy daily window
  const rawBars = Array.isArray(effectiveHistory?.history) ? effectiveHistory.history.filter(b => b && toFin(b.close) > 0).map(b => ({date:String(b.date||'').slice(0,10), close:Number(b.close)})) : [];
  const liveTradeDate = String(s.tradeDate || a.tradeDate || '').slice(0,10);
  if(price > 0){
    if(!rawBars.length && prevClose > 0){
      rawBars.push({date:'', close:prevClose}, {date:liveTradeDate, close:price});
    }else if(rawBars.length){
      const last = rawBars[rawBars.length - 1];
      if(!liveTradeDate || !last.date || liveTradeDate === last.date) rawBars[rawBars.length - 1] = {...last, date:liveTradeDate || last.date, close:price};
      else if(liveTradeDate > last.date) rawBars.push({date:liveTradeDate, close:price});
    }
  }
  const benchHist = effectiveHistory?.policyBenchmarkHistories?.[benchmarkKey] || (typeof latestMarketOverview !== 'undefined' ? latestMarketOverview?.policyBenchmarkHistories?.[benchmarkKey] : null);
  const benchMap = benchHist?.dailyChangePctByDate || {};
  const liveIdxs = (typeof latestMarketOverview !== 'undefined' && Array.isArray(latestMarketOverview?.indices)) ? latestMarketOverview.indices : [];
  const resolveLiveIdx = () => {
    if(!liveIdxs.length) return null;
    if(benchmarkKey === 'shMain' || benchmarkKey === 'bse') return toFin(liveIdxs.find(r => /000002|000001|上证/.test(`${r?.code||''}${r?.name||''}`))?.changePct);
    if(benchmarkKey === 'szMain') return toFin(liveIdxs.find(r => /399107|399001|深证/.test(`${r?.code||''}${r?.name||''}`))?.changePct);
    return toFin(liveIdxs.find(r => /399102|000688|399006|创业|科创/.test(`${r?.code||''}${r?.name||''}`))?.changePct);
  };
  const liveIdxPct = resolveLiveIdx();
  let benchMatchCount = 0;
  const daily = [];
  for(let i = Math.max(1, rawBars.length - 32); i < rawBars.length; i++){
    const prev = rawBars[i - 1]?.close, cur = rawBars[i]?.close;
    if(!(prev > 0) || !(cur > 0)) continue;
    const d = rawBars[i]?.date || '';
    const sp = (cur / prev - 1) * 100;
    let ip = d && toFin(benchMap[d]) !== null ? Number(benchMap[d]) : null;
    if(ip === null && i === rawBars.length - 1 && liveIdxPct !== null && (!liveTradeDate || !d || d === liveTradeDate)) ip = liveIdxPct;
    if(ip !== null) benchMatchCount++;
    else ip = 0;
    daily.push({date:d, close:cur, prevClose:prev, stockPct:sp, indexPct:ip, devPct:sp - ip});
  }
  if(!daily.length && effChangePct !== null){
    const ip = liveIdxPct !== null ? liveIdxPct : 0;
    if(liveIdxPct !== null) benchMatchCount++;
    daily.push({date:liveTradeDate, close:price || 0, prevClose:prevClose || 0, stockPct:effChangePct, indexPct:ip, devPct:effChangePct - ip});
  }

  const calcWindow = sl => {
    if(!sl.length) return {sCum:0, iCum:0, dev:0};
    const sCum = (sl.reduce((acc, x) => acc * (1 + x.stockPct / 100), 1) - 1) * 100;
    const iCum = (sl.reduce((acc, x) => acc * (1 + x.indexPct / 100), 1) - 1) * 100;
    return {sCum, iCum, dev:sCum - iCum};
  };
  const calcReq = (sBase, iBase, target) => {
    const denom = 1 + sBase / 100;
    return denom > 0.01 ? rnd((((1 + iBase / 100 + target / 100) / denom) - 1) * 100, 2) : null;
  };
  const calcBoards = req => (req !== null && Number.isFinite(req) && req > 0) ? rnd(Math.log(1 + req / 100) / Math.log(1 + limitPct / 100), 1) : 0;

  const n = daily.length;
  const latestBar = n ? daily[n - 1] : null;
  const latestClose = latestBar?.close || price || null;
  const todayPrevClose = latestBar?.prevClose || prevClose || null;
  const todayStockPct = latestBar ? latestBar.stockPct : (effChangePct ?? 0);
  const todayIndexPct = latestBar ? latestBar.indexPct : (liveIdxPct ?? 0);

  const d3 = calcWindow(daily.slice(-3));
  const d2 = calcWindow(daily.slice(-2));
  const d2Prior = calcWindow(daily.slice(Math.max(0, n - 3), Math.max(0, n - 1)));
  const dev3 = rnd(d3.dev, 2) ?? 0;
  const dev2 = rnd(d2.dev, 2) ?? 0;
  const triggered3Up = n >= 1 && dev3 >= threshold3;
  const triggered3Down = n >= 1 && dev3 <= -threshold3;
  const triggered3 = triggered3Up || triggered3Down;

  const todayTargetUpPct = calcReq(d2Prior.sCum, ((1 + d2Prior.iCum / 100) * (1 + todayIndexPct / 100) - 1) * 100, threshold3);
  const todayRemainUpPct = todayTargetUpPct !== null ? rnd(todayTargetUpPct - todayStockPct, 2) : null;
  const todayTriggerUpPrice = todayPrevClose && todayTargetUpPct !== null ? rnd(todayPrevClose * (1 + todayTargetUpPct / 100), 2) : null;

  const nextDayTriggerUpPct = calcReq(d2.sCum, d2.iCum, threshold3);
  const nextDayTriggerDownPct = calcReq(d2.sCum, d2.iCum, -threshold3);
  const nextDayTriggerUpPrice = latestClose && nextDayTriggerUpPct !== null ? rnd(latestClose * (1 + nextDayTriggerUpPct / 100), 2) : null;
  const nextDayTriggerDownPrice = latestClose && nextDayTriggerDownPct !== null ? rnd(latestClose * (1 + nextDayTriggerDownPct / 100), 2) : null;
  const near3Up = !triggered3 && nextDayTriggerUpPct !== null && nextDayTriggerUpPct > 0 && nextDayTriggerUpPct <= limitPct;
  const near3Down = !triggered3 && nextDayTriggerDownPct !== null && nextDayTriggerDownPct < 0 && Math.abs(nextDayTriggerDownPct) <= limitPct;

  const slice10 = daily.slice(-10);
  let triggers10Up = 0, triggers10Down = 0, upSeg = 0, dnSeg = 0;
  for(let i = 0; i < slice10.length; i++){
    if(calcWindow(slice10.slice(Math.max(upSeg, i - 2), i + 1)).dev >= threshold3){ triggers10Up++; upSeg = i + 1; }
    if(calcWindow(slice10.slice(Math.max(dnSeg, i - 2), i + 1)).dev <= -threshold3){ triggers10Down++; dnSeg = i + 1; }
  }
  const maxTriggers10 = Math.max(triggers10Up, triggers10Down);
  const triggeredSev10Count = maxTriggers10 >= severe10Count;

  const d10 = calcWindow(slice10), d9 = calcWindow(daily.slice(-9));
  const dev10 = rnd(d10.dev, 2) ?? 0;
  const triggeredSev10Up = dev10 >= 100, triggeredSev10Down = dev10 <= -50;
  const nextDaySev10UpPct = calcReq(d9.sCum, d9.iCum, 100);
  const nextDaySev10UpPrice = latestClose && nextDaySev10UpPct !== null ? rnd(latestClose * (1 + nextDaySev10UpPct / 100), 2) : null;
  const sev10UpBoardsLeft = calcBoards(nextDaySev10UpPct);

  const d30 = calcWindow(daily.slice(-30)), d29 = calcWindow(daily.slice(-29));
  const dev30 = rnd(d30.dev, 2) ?? 0;
  const triggeredSev30Up = dev30 >= 200, triggeredSev30Down = dev30 <= -70;
  const nextDaySev30UpPct = calcReq(d29.sCum, d29.iCum, 200);
  const nextDaySev30UpPrice = latestClose && nextDaySev30UpPct !== null ? rnd(latestClose * (1 + nextDaySev30UpPct / 100), 2) : null;
  const sev30UpBoardsLeft = calcBoards(nextDaySev30UpPct);

  const isSevereTriggered = triggeredSev10Up || triggeredSev10Down || triggeredSev10Count || triggeredSev30Up || triggeredSev30Down;
  const isTriggered = isSevereTriggered || triggered3;
  const nearSev10 = !isSevereTriggered && ((nextDaySev10UpPct !== null && nextDaySev10UpPct > 0 && sev10UpBoardsLeft <= 3) || (severe10Count - maxTriggers10 === 1 && near3Up));
  const nearSev30 = !isSevereTriggered && nextDaySev30UpPct !== null && nextDaySev30UpPct > 0 && sev30UpBoardsLeft <= 3;
  const isNear = !isTriggered && (near3Up || near3Down || nearSev10 || nearSev30);

  const policyStatus = isTriggered ? 'triggered' : isNear ? 'near' : 'normal';
  const badgeActive = isTriggered || isNear;
  const badgeTone = isTriggered ? 'policy-triggered' : isNear ? 'policy-near' : 'none';
  const benchmarkName = benchHist?.name || (liveIdxPct !== null ? `${defaultProxyName}(实时代理)` : `${defaultBenchName}(缺日线按0%计)`);
  const primaryType = isSevereTriggered ? '已触发交易所严重异常波动'
    : triggered3Up ? '已触发3日上涨政策异动'
      : triggered3Down ? '已触发3日下跌政策异动'
        : near3Up ? '临近3日上涨政策异动（1板内）'
          : near3Down ? '临近3日下跌政策异动（1板内）'
            : (nearSev10 || nearSev30) ? '临近严重异常波动监管线' : '未触发政策监控异动';
  const nextUpDesc = nextDayTriggerUpPct === null ? '样本不足暂不可测算'
    : nextDayTriggerUpPct <= 0 ? `已越过+3日线（按2日偏离${pctStr(dev2)}测算，次日不跌超${Math.abs(nextDayTriggerUpPct).toFixed(2)}%仍满足触发条件）`
      : `次日再涨 +${nextDayTriggerUpPct.toFixed(2)}%${nextDayTriggerUpPrice ? `（目标价 ¥${nextDayTriggerUpPrice.toFixed(2)}）` : ''}即触发`;
  const todayRemainText = !triggered3 && todayRemainUpPct !== null && todayRemainUpPct > 0 && todayRemainUpPct <= limitPct
    ? `今日收盘若再拉升 +${todayRemainUpPct.toFixed(2)}%${todayTriggerUpPrice ? `（¥${todayTriggerUpPrice.toFixed(2)}）` : ''}即触发；` : '';
  const sev10RemainText = triggeredSev10Up ? '已触发10日+100%严重异动'
    : nextDaySev10UpPct !== null ? `距10日+100%严重异动差 ${nextDaySev10UpPct >= 0 ? '+' : ''}${nextDaySev10UpPct.toFixed(1)}%（约 ${sev10UpBoardsLeft} 个涨停）` : '待补充';
  const sev30RemainText = triggeredSev30Up ? '已触发30日+200%严重异动'
    : nextDaySev30UpPct !== null ? `距30日+200%严重异动差 ${nextDaySev30UpPct >= 0 ? '+' : ''}${nextDaySev30UpPct.toFixed(1)}%（约 ${sev30UpBoardsLeft} 个涨停）` : '待补充';
  const distanceSummary = policyStatus === 'triggered'
    ? `【${primaryType}】${boardName}近3日偏离 ${pctStr(dev3)}（阈值 ±${threshold3}%）；按滚动2日偏离 ${pctStr(dev2)} 测算，${nextUpDesc}；${sev10RemainText}`
    : policyStatus === 'near'
      ? `【政策异动临近预警】${boardName}近3日偏离 ${pctStr(dev3)}（阈值 ±${threshold3}%），${todayRemainText}${near3Down && !near3Up ? `次日再跌 ${nextDayTriggerDownPct.toFixed(2)}%（¥${nextDayTriggerDownPrice?.toFixed(2) ?? '--'}）即触发下跌异动` : nextUpDesc}；${sev10RemainText}`
      : `未触发政策监控异动（${boardName}3日偏离 ${pctStr(dev3)} / 阈值 ±${threshold3}%）；${nextUpDesc}；${sev10RemainText}`;
  const tPlusOneRisk = policyStatus === 'triggered'
    ? `该股已触发${boardName}政策风控异动监控（${primaryType}）！短期易引发重点监控或高位剧烈分歧，A股T+1严格控制追高仓位`
    : policyStatus === 'near'
      ? `距离触发${boardName}政策监控异动不足 1 个涨停板（${nextUpDesc}），谨防触线前兑现回落`
      : `当前距${boardName} 3日/10日/30日政策风控异动红线尚有空间（${nextUpDesc}），无监管异动掣肘`;

  const signals = badgeActive ? [{
    code: policyStatus === 'triggered' ? 'policy-anomaly-triggered' : 'policy-anomaly-near',
    category: '政策风控',
    label: primaryType,
    tone: policyStatus === 'triggered' ? 'negative' : 'warning',
    metric: `3日偏离 ${pctStr(dev3)} · ${nextUpDesc}`,
    threshold: `${boardName} 3日±${threshold3}% / 10日+100%,-50% / 30日+200%,-70%`,
    implication: tPlusOneRisk
  }] : [];
  const rules = [
    { key:'dev3', label:'连续3日异常波动', benchmark:`${benchmarkName}${benchMatchCount ? '' : '(缺日线按绝对涨跌)'}`, measured:`${pctStr(dev3)}（近2日 ${pctStr(dev2)}）`, threshold:`±${threshold3}%`, distanceText:triggered3 ? `已触发（超出 ${rnd(Math.abs(dev3) - threshold3, 2)}%） · ${nextUpDesc}` : `${todayRemainText}${nextUpDesc}`, triggered:triggered3, near:near3Up || near3Down },
    { key:'count10', label:'10日同向异动次数', benchmark:`${boardName}规则（${severe10Count}次封顶）`, measured:`上涨 ${triggers10Up} 次 / 下跌 ${triggers10Down} 次`, threshold:`≥${severe10Count} 次触发严重异动`, distanceText:triggeredSev10Count ? '已触发严重异动' : `还差 ${severe10Count - maxTriggers10} 次同向3日异动`, triggered:triggeredSev10Count, near:severe10Count - maxTriggers10 === 1 },
    { key:'dev10', label:'连续10日严重异动', benchmark:benchmarkName, measured:`${pctStr(dev10)}`, threshold:'+100% / -50%', distanceText:`${sev10RemainText}${nextDaySev10UpPrice ? `（约 ¥${nextDaySev10UpPrice.toFixed(2)}）` : ''}`, triggered:triggeredSev10Up || triggeredSev10Down, near:nearSev10 },
    { key:'dev30', label:'连续30日严重异动', benchmark:benchmarkName, measured:`${pctStr(dev30)}`, threshold:'+200% / -70%', distanceText:`${sev30RemainText}${nextDaySev30UpPrice ? `（约 ¥${nextDaySev30UpPrice.toFixed(2)}）` : ''}`, triggered:triggeredSev30Up || triggeredSev30Down, near:nearSev30 }
  ];

  // 辅助盘口特征（不触发 异 徽标，仅保留风控拦截与详情备注）
  const tapeSignals = [];
  const touchedUpper = upperLimit > 0 && high > 0 && high >= upperLimit - 0.005 && (maxGain ?? 0) > 4.5;
  const baseFloor = open > 0 && prevClose > 0 ? Math.min(open, prevClose) : prevClose;
  const isFadeTrap = !touchedUpper && price > 0 && high > price && prevClose > 0 && maxGain >= 4.5 && baseFloor > 0 && (high - baseFloor) > 0 && (high - price) / (high - baseFloor) >= 0.4;
  if(upperLimit > 0 && price > 0 && Math.abs(price - upperLimit) < 0.005 && (effChangePct ?? 0) > 4.5) tapeSignals.push({code:'limit-up-sealed', label:'封死涨停', tone:'positive', metric:`¥${price.toFixed(2)}`});
  else if(touchedUpper && pullbackHigh !== null && pullbackHigh <= -1.5) tapeSignals.push({code:'broken-limit-up', label:'涨停炸板回落', tone:'negative', metric:`回撤 ${pullbackHigh.toFixed(2)}%`});
  if(isFadeTrap) tapeSignals.push({code:'intraday-fade-trap', label:'冲高回落长上影', tone:'negative', metric:`回撤 ${pullbackHigh !== null ? pullbackHigh.toFixed(2) + '%' : '--'}`});
  if(volumeRatio !== null && volumeRatio >= 2.8) tapeSignals.push({code:volumeRatio >= 4.2 ? 'explosive-volume' : 'volume-expansion-anomaly', label:volumeRatio >= 4.2 ? '爆量天量' : '显著放量', tone:'warning', metric:`量比 ${volumeRatio.toFixed(2)}倍`});
  if(mainNetInflow !== null && mainNetPct !== null){
    if((mainNetInflow >= 8000e4 && mainNetPct >= 10) || (mainNetInflow >= 2e8 && mainNetPct >= 7)) tapeSignals.push({code:'main-capital-grab', label:'主力大单抢筹', tone:'positive', metric:`+${amtStr(mainNetInflow)}(+${mainNetPct.toFixed(2)}%)`});
    else if((effChangePct ?? 0) >= 2 && mainNetInflow <= -4000e4 && mainNetPct <= -6) tapeSignals.push({code:'pump-and-dump-divergence', label:'拉高出货背离', tone:'negative', metric:`-${amtStr(mainNetInflow)}(${mainNetPct.toFixed(2)}%)`});
    else if((mainNetInflow <= -1e8 && mainNetPct <= -10) || (mainNetInflow <= -2.5e8 && mainNetPct <= -7)) tapeSignals.push({code:'main-capital-exodus', label:'主力大额出逃', tone:'negative', metric:`-${amtStr(mainNetInflow)}(${mainNetPct.toFixed(2)}%)`});
  }
  const hardBearishAnomaly = tapeSignals.some(x => ['broken-limit-up','pump-and-dump-divergence','main-capital-exodus','intraday-fade-trap'].includes(x.code));
  const policyObj = {
    available: n >= 1, board: boardName, isST, limitPct, benchmarkKey, benchmarkName, officialBenchmarkName: defaultBenchName,
    benchmarkMatched: benchMatchCount > 0, status: policyStatus, badgeActive, badgeTone, isTriggered, isSevereTriggered, isNear,
    primaryType, distanceSummary, tPlusOneRisk, signals, rules,
    metrics:{ threshold3, severe10Count, severe10Up:100, severe10Down:-50, severe30Up:200, severe30Down:-70, dev3, dev2, dev10, dev30, triggers10Up, triggers10Down, todayRemainUpPct, todayTriggerUpPrice, nextDayTriggerUpPct, nextDayTriggerUpPrice, nextDayTriggerDownPct, nextDayTriggerDownPrice, nextDaySev10UpPct, nextDaySev10UpPrice, sev10UpBoardsLeft, nextDaySev30UpPct, nextDaySev30UpPrice, sev30UpBoardsLeft, triggered3, triggered3Up, triggered3Down, near3Up, near3Down, triggeredSev10Count, triggeredSev10Up, triggeredSev10Down, triggeredSev30Up, triggeredSev30Down }
  };
  return {
    schema: 'policy-risk-v1',
    policyOnly: true,
    active: badgeActive,
    tag: badgeActive ? '异' : '',
    policyStatus,
    badgeTone,
    direction: policyStatus === 'triggered' ? 'policy-triggered' : policyStatus === 'near' ? 'policy-near' : 'neutral',
    severity: isSevereTriggered ? 'severe' : policyStatus === 'triggered' ? 'high' : policyStatus === 'near' ? 'medium' : 'normal',
    primaryType,
    hardBearishAnomaly,
    scoreAdjustment: isSevereTriggered ? -10 : triggered3 ? -4 : isNear ? -2 : 0,
    tPlusOneRisk,
    summary: distanceSummary,
    signals,
    tapeSignals,
    policy: policyObj,
    tradeDate: liveTradeDate,
    metrics:{ board:boardName, limitPct, chaseCapPct, changePct:effChangePct, amplitude, maxIntradayGainPct:maxGain, maxIntradayDropPct:maxDrop, pullbackFromHighPct:pullbackHigh, reboundFromLowPct:reboundLow, gapPct, volumeRatio, turnoverRate, mainNetInflow, mainNetPct, ...policyObj.metrics }
  };
}

function dragonCoreHtml(stock, historyResult, detail=false){
  const marketSignal = typeof latestMarketOverview !== 'undefined' && !latestMarketOverview?.refreshFailed
    ? latestMarketOverview?.dragonWatch?.find(row=>row.code===stock?.code)?.dragonCore : null;
  const signal = [historyResult?.analysis?.dragonCore,marketSignal,stock?.dragonCore].find(row=>row && row.tradeDate===stock?.tradeDate);
  const current = signal?.tradeDate && signal.tradeDate === stock?.tradeDate && !stock.stale
    && (signal.state !== 'matched' || Number(stock.price) === signal.sealPrice);
  const matched = current && signal.state === 'matched';
  const pathName = signal?.pathRank===2 ? 'C-lite 题材唯一高标' : signal?.pathRank===1 ? 'C+ 分歧回封' : 'C2 放量核心';
  if (!detail) return matched ? `<span class="board-badge b-purple" title="主升龙 · ${pathName}观察">升</span>` : '';
  const status = matched ? '符合观察条件' : current && ['miss','excluded'].includes(signal.state) ? '未符合' : '待核验';
  const warning = current && signal.competitionSlot ? `<p class="badge b-amber">R-L5 同簇高位竞争 · ${escapeHtml(signal.competitionSlot)} 快照提示，不作硬否决</p>` : '';
  const pathEvidence = matched && signal.pathRank ? `<p><span class="badge b-blue">${pathName}</span> ${escapeHtml(signal.pathSlot.slice(0,2)+':'+signal.pathSlot.slice(2))} 盘中快照已记录开板后回封${signal.pathRank===2 ? '，同簇至少三只联动，连板高度唯一最高' : ''}；仅代表采样时点。</p>` : '';
  return `<section><b>主升龙 · C2 放量核心</b> <span class="badge ${matched ? 'b-purple' : current && signal.state==='excluded' ? 'b-red' : 'b-gray'}">${status}</span><p>${escapeHtml(current ? signal.reason : '缺少对应交易日的核验结果')}。${matched ? '当前封板，仅观察后续开板承接与板块分歧，不以封板价假设成交。' : '不产生主升龙入场许可。'}</p>${pathEvidence}${warning}</section>`;
}

function stockAbnormalBadgeHtml(stock, historyResult=null){
  const dragon = typeof dragonCoreHtml === 'function' ? dragonCoreHtml(stock,historyResult) : '';
  const anomaly = typeof resolveStockAbnormalMovement === 'function'
    ? resolveStockAbnormalMovement(stock, historyResult)
    : stock?.abnormalMovement;
  if(!anomaly?.active || !(anomaly?.policyOnly === true || anomaly?.schema === 'policy-risk-v1')) return dragon;
  const isTriggered = anomaly.policyStatus === 'triggered' || anomaly.badgeTone === 'policy-triggered';
  const cls = isTriggered ? 'abnormal-policy-triggered' : 'abnormal-policy-near';
  const prefix = isTriggered ? '政策风控异动（已触发）' : '政策风控异动预警（临近触发）';
  const safeTitle = typeof escapeHtml === 'function' ? escapeHtml(anomaly.summary || anomaly.primaryType || prefix) : String(anomaly.summary || prefix);
  return dragon + `<span class="board-badge abnormal-badge ${cls}" title="${prefix}：${safeTitle}">异</span>`;
}

function horizonBadgeTone(horizon){
  const text = String(horizon || '');
  if(!text || /待确认/.test(text)) return 'b-gray';
  if(/^(长期|长线|中长线)/.test(text)) return 'b-green';
  if(/^(中期|中线|波段)/.test(text)) return 'b-purple';
  return 'b-blue';
}

function stockHoldingPeriod(stock, historyResult=null){
  if(stock?.cycleDate && stock.holdingPeriod) return stock.holdingPeriod;
  if(stock?.favoriteAddedAt && (stock?.favoriteEntrySnapshot?.holdingPeriod || stock?.holdingPeriod)){
    return stock.favoriteEntrySnapshot?.holdingPeriod || stock.holdingPeriod;
  }
  return historyResult?.analysis?.holdingPeriod
    || historyResult?.analysis?.holdingProfile?.primary
    || historyResult?.investmentAnalysis?.holdingProfile?.primary
    || stock?.holdingPeriod
    || stock?.favoriteEntrySnapshot?.holdingPeriod
    || stock?.holdingProfile?.primary
    || '';
}

function isShortHorizonOverdue(stock, holdingPeriod, cumulativeChange, historyResult=null, nowMs=Date.now()){
  if(!stock?.favoriteAddedAt || !/^(短期|短线)/.test(String(holdingPeriod || ''))) return {overdue:false, days:0, reason:''};
  const addedMs = Date.parse(stock.favoriteAddedAt);
  if(!Number.isFinite(addedMs) || addedMs >= nowMs) return {overdue:false, days:0, reason:''};
  const tzShift = 8 * 3600 * 1000;
  const startDay = Math.floor((addedMs + tzShift) / 86400000);
  const endDay = Math.floor((nowMs + tzShift) / 86400000);
  let weekdays = 0;
  for(let day = startDay + 1; day <= endDay && weekdays < 60; day++){
    const dow = ((day + 4) % 7 + 7) % 7;
    if(dow >= 1 && dow <= 5) weekdays++;
  }
  if(weekdays < 4) return {overdue:false, days:weekdays, reason:''};
  const ma5 = Number(historyResult?.analysis?.ma5 ?? stock?.ma5);
  const belowMa5 = Number.isFinite(ma5) && ma5 > 0 && Number(stock?.price) > 0 && Number(stock.price) < ma5;
  const losing = typeof cumulativeChange === 'number' && Number.isFinite(cumulativeChange) && cumulativeChange < -1;
  if(!losing && !belowMa5) return {overdue:false, days:weekdays, reason:''};
  return {
    overdue:true,
    days:weekdays,
    reason:losing
      ? `短线已持有约${weekdays}个交易日且累计${formatPct(cumulativeChange)}，触发A股T+3短线止损纪律预警`
      : `短线已持有约${weekdays}个交易日且跌破MA5，警惕短线被动演变为长期套牢`
  };
}

function closeMarketLabelPanel(){
  $('marketLabelPanel')?.classList.add('hidden');
  marketSaveSnapshot = null;
}

function renderFullMarketResearchStatus(status = {}){
  latestFullMarketResearchStatus = status;
  const total = Number(status.total) || 0;
  const completed = Number(status.completed) || 0;
  const progress = $('fullMarketResearchProgress');
  if(progress){ progress.max = Math.max(1, total); progress.value = Math.min(completed, Math.max(1, total)); }
  const labels = {idle:'未启动',starting:'正在启动',running:'运行中',cancelled:'已取消',completed:'已完成',failed:'失败'};
  const error = status.state === 'failed' ? String(status.error || '').split('\n')[0].slice(0,160) : '';
  const detail = `${status.message || labels[status.state] || '状态待确认'}${error ? `：${error}` : ''}`;
  $('fullMarketResearchStatus').textContent = `${detail}${total ? ` · ${completed}/${total}` : ''}${status.historyCovered != null ? ` · 历史有效 ${status.historyCovered}` : ''}${status.failures ? ` · 缺失 ${status.failures}` : ''}`;
  $('cancelFullMarketResearch').disabled = !['starting','running'].includes(status.state);
  $('startFullMarketResearch').textContent = ['cancelled','failed'].includes(status.state) ? '恢复任务'
    : status.state === 'completed' && Number(status.failures) > 0 ? '重试失败项'
      : status.state === 'completed' ? '重新采集' : status.state === 'running' ? '运行中' : '启动任务';
}

function fullMarketResearchPriorityCodes(){
  return [...new Set([
    ...labels.flatMap(label => (label.stocks || []).map(stock => stock.code)),
    ...portfolio.map(position => position.code),
    ...latestMarketRecommendations.map(stock => stock.code),
    ...latestMarketWatchRecommendations.map(stock => stock.code),
    ...latestMarketMomentumRecommendations.map(stock => stock.code),
    ...(typeof latestMarketShortReboundCandidates === 'undefined' ? [] : latestMarketShortReboundCandidates.map(stock => stock.code))
  ].map(String).filter(code => /^\d{6}$/.test(code)))];
}

async function startFullMarketResearch(){
  try{
    const completed = latestFullMarketResearchStatus?.state === 'completed';
    const status = await window.stockApi?.startFullMarketResearch?.({
      force:completed && !(Number(latestFullMarketResearchStatus?.failures) > 0),
      priorityCodes:fullMarketResearchPriorityCodes()
    });
    renderFullMarketResearchStatus(status || {state:'starting'});
    notify('全市场历史任务已在后台启动，大盘刷新可继续使用', 'success');
  }catch(err){
    renderFullMarketResearchStatus({state:'failed', error:err.message, message:`启动失败：${err.message || err}`});
    notify(`全市场历史任务启动失败：${err.message || err}`, 'error');
  }
}

async function cancelFullMarketResearch(){
  try{
    const status = await window.stockApi?.cancelFullMarketResearch?.();
    renderFullMarketResearchStatus(status || {state:'cancelled'});
    notify('全市场历史任务已取消，进度已保存', 'info');
  }catch(err){
    notify(`取消任务失败：${err.message || err}`, 'error');
  }
}

async function loadCycleSignals(){
  const id = ++cycleLoadId;
  clearTimeout(cycleTimer);
  const snapshot = await window.stockApi?.readCycleSignals?.().catch(()=>null);
  if(id!==cycleLoadId) return;
  const minute=TradeTime.clock().minute;
  cycleTimer=setTimeout(loadCycleSignals,snapshot?.updating || (snapshot?.live && minute>=564 && minute<=570)?10000:60000);
  const previous = $('cycleDate').value;
  const oldLatest = $('cycleDate').options[0]?.value;
  if(!snapshot) {
    $('cycleStatus').textContent = '读取收盘信号失败';
    return;
  }
  cycleToday = snapshot.today;
  cycleCoverage = snapshot.coverage || {};
  cycleSessions = snapshot.sessions;
  morningSession=null;
  const brief=$('morningBrief');
  if(brief) brief.hidden=!snapshot.morning;
  if(snapshot.morning){
    const {prior,byHorizon}=snapshot.morning;
    morningSession={};
    for(const [key,h] of [['short',1],['mid',20],['long',60]]){
      morningSession[h]=byHorizon[key].map(r=>{
        const p=r.unified.executionPlan || {};
        return {...r.cycleRow,code:r.code,name:r.name,industry:r.industry,horizon:h,
          price:r.cycleRow?.price ?? r.price,changePct:r.changePct,bid:p.limitBid ?? p.entryHigh,
          morning:r.morning,openingOnly:p.entryMode==='opening-only',model:r.cycleRow?.model || 'morning',sourceTag:r.sourceTag};
      });
    }
    if(brief){
      brief.querySelector('summary').textContent='09:00 盘前研判 · 昨收 '+prior;
      brief.querySelector('div').innerHTML=snapshot.morning.brief.map(s=>'<p>'+escapeHtml(s)+'</p>').join('');
    }
  }
  cycleEvidence = snapshot.diagnostics || {};
  cycleModels = snapshot.models || {};
  cycleNotice = snapshot.updating ? '正在重算 · ' : snapshot.error ? snapshot.error+' · ' : '';
  const dates = Object.keys(cycleSessions).filter(d=>/^\d{4}-\d{2}-\d{2}$/.test(d) && d<=cycleToday).sort().reverse();
  liveCycleDate = snapshot.live && dates[0]!==cycleToday ? cycleToday : '';
  liveSignalDate = liveCycleDate && dates.length && TradeTime.nextTradingDay(dates[0])===cycleToday ? dates[0] : '';
  $('cycleDate').replaceChildren(...dates.map(d=>new Option(d,d)));
  if(liveCycleDate){
    $('cycleDate').prepend(new Option(liveCycleDate+' 实时',liveCycleDate));
    $('cycleDate').value=liveCycleDate;
  }
  if(previous!==oldLatest && dates.includes(previous)) $('cycleDate').value=previous;
  setMarketRecommendationTrack(activeMarketRecommendationTrack);
  if(liveSignalDate && cycleLiveWindow(liveSignalDate)) void refreshCycleReview(liveSignalDate);
  const studyPrior = liveSignalDate || (!liveCycleDate && dates.length
    ? (TradeTime.nextTradingDay(dates[0])===cycleToday ? dates[0]
      : (dates[0]===cycleToday && dates[1] && TradeTime.nextTradingDay(dates[1])===cycleToday ? dates[1] : ''))
    : '');
  if(studyPrior && window.stockApi?.readNoticeStudy && !noticeBusy){
    noticeBusy=true;
    window.stockApi.readNoticeStudy(studyPrior).then(result=>{
      if(result?.date!==cycleToday) return;
      noticeStudy=result;
      renderOpeningStudy();
    }).catch(error=>addLog('warn','公告预警读取失败',{error:error.message})).finally(()=>{noticeBusy=false;});
  }
  if(studyPrior && minute>=565 && window.stockApi?.readOpeningStudy && !openingBusy &&
    (openingStudy?.date!==cycleToday || (minute<900 && (openingStudy.minute<572 ||
      (openingStudy.minute<580 && (!openingStudy.rows.length || openingStudy.rows.some(row=>!row.first))))))){
    openingBusy=true;
    try{
      const result=await window.stockApi.readOpeningStudy(studyPrior);
      if(result?.date===cycleToday){ openingStudy=result; renderOpeningStudy(); }
    }catch(error){
      addLog('warn','开盘联动读取失败',{error:error.message});
    }finally{openingBusy=false;}
  }
}

function cycleLiveWindow(signal, now=Date.now()){
  const {date,minute}=TradeTime.clock(now);
  return date===cycleToday && TradeTime.nextTradingDay(signal)===date && minute>=510 && minute<900;
}

async function refreshCycleReview(signal){
  if(cycleRefreshPending) return;
  cycleRefreshPending=true;
  const rows=[...new Map(Object.values(morningSession || cycleSessions[signal]).flat().map(r=>[r.code,r])).values()];
  const draw=()=>{
    if(liveSignalDate===signal && $('cycleDate').value===liveCycleDate) setMarketRecommendationTrack(activeMarketRecommendationTrack);
  };
  try {
    const minute=TradeTime.clock().minute;
    const quotes=async()=>{
      if(minute<555 || (minute>=690 && minute<780) || !rows.length) return;
      const result=await window.stockApi.fetchQuotes(rows.map(r=>r.code)).catch(()=>null);
      cycleQuotes=new Map(parseQuoteResponse(result).quotes.map(q=>[q.code,q]));
      draw();
    };
    const pending=rows.filter(r=>Date.now()-(cycleNews.get(r.code)?.at || 0)>=300000);
    const news=async()=>{
      while(pending.length){
        const {code,name}=pending.shift();
        const result=await window.stockApi.fetchStockNews({code,name,force:true}).catch(()=>null);
        cycleNews.set(code,{at:Date.now(),result});
      }
    };
    await Promise.all([quotes(),news(),news()]);
    draw();
  } finally {
    cycleRefreshPending=false;
  }
}

function reviewCycleRow(row, signal, quote, news, market, now=Date.now()){
  const {date,minute}=TradeTime.clock(now);
  const fresh=ts=>TradeTime.clock(ts).date===date && now>=Date.parse(ts) && now-Date.parse(ts)<=120000;
  const live=quote && !quote.stale && quote.tradeDate===date && fresh(quote.quoteObservedAt) && quote.price>0;
  const breadth=market?.tradeDate===date && !market.stale && fresh(market.quoteObservedAt) ? market.breadth : null;
  const breadthOK=Number.isFinite(breadth?.up) && Number.isFinite(breadth?.down) && breadth.up+breadth.down>0;
  const weak=breadthOK && breadth.down>2*breadth.up;
  const ready=news && !news.stale && now>=Date.parse(news.fetchedAt) && now-Date.parse(news.fetchedAt)<600000;
  const items=ready ? (news.news || []).filter(item=>{
    const stamp=String(item.publishedAt || '').trim();
    if(item.source?.includes('公告') && /^\d{4}-\d\d-\d\d$/.test(stamp)) return stamp>signal && stamp<=date;
    const at=Date.parse(/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d)?$/.test(stamp)?stamp.replace(' ','T')+'+08:00':stamp);
    return stamp.includes(':') && at>Date.parse(signal+'T15:00:00+08:00') && at<=now &&
      (item.source?.includes('公告') || item.title?.includes(row.name) || item.title?.includes(row.code));
  }) : [];
  const alert=items.find(item=>/立案调查|涉嫌违法|退市风险|拟减持|预亏|业绩下滑|债务逾期/.test(item.title));
  const headline=alert || items[0];
  const gap=live && Number.isFinite(row.bid) && quote.price*1.002>row.bid;
  const wait=!ready || news.errors?.length || !live || !breadthOK || !(row.bid>0);
  const state=alert?'风险消息待核实':row.openingOnly && minute>=570?'开盘已结束，回踩仅观察':weak?'大盘偏弱':gap?'现价超限':wait?'数据待核实':minute<570?'竞价观察':'限价内跟踪';
  const stamp=live?new Date(quote.quoteObservedAt).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'';
  const note=headline?.title || (!ready || news.errors?.length?'消息待核验':'未检出隔夜相关标题');
  return {rank:alert?4:weak?3:gap?2:wait?1:0,live,price:quote?.price,change:quote?.changePct,
    text:state+' · '+(stamp || '行情待更新')+(breadthOK?'':' · 大盘待更新')+' · '+note};
}

function cycleReason(row){
  if(row.morning) return '09:00 '+row.sourceTag+' · '+row.morning.status+(row.bid>0?' · 参考上限 '+yuan(row.bid):'');
  if(row.model==='shallow'){
    const vote=row.flowVote>0?'前日股板同流入':row.flowVote<0?'前日股板同流出':'前日资金不一致或缺失';
    return (row.ranked?'低开可达 '+row.reach+'/20':'流动性排序')+' · '+vote+' · 参考限价 '+yuan(row.bid);
  }
  if(row.model==='lotReserve' || row.model==='reserve'){
    return '高于成本线 '+formatNumber(row.distance)+'% · 参考限价 '+yuan(row.bid)+
      (row.lotProtected?' · 保留整手预算':' · 预留5%')+(row.shock?' · 同跌降权':'');
  }
  return row.horizon===1 ? (row.ranked?'低开可达 '+row.reach+'/20':'流动性排序')+' · 参考限价 '+yuan(row.bid)
    : '高于成本线 '+formatNumber(row.distance)+'% · 同行强度 '+formatNumber(row.relative,2)+(row.shock?' · 同跌降权':'');
}

function cycleCard(row,selectable=false){
  const review=row.review;
  const price=review?.live?review.price:row.price, change=review?.live?review.change:row.changePct;
  const flow = row.stockFlow;
  const amount = !Number.isFinite(flow) ? '' : Math.abs(flow)>=1e8 ? formatNumber(flow/1e8,2)+'亿' : formatNumber(flow/1e4,1)+'万';
  const body = `<span><b>${escapeHtml(row.name)}</b> ${stockBoardBadgeHtml(row.code)}${stockAbnormalBadgeHtml(row)} <small>${escapeHtml(row.code)}</small></span>
    <span>${review&&!review.live?'昨收 ':''}${yuan(price)} <b class="${pctClass(change)}">${formatPct(change)}</b></span>
    <span class="cycle-tags"><span class="market-signal ${horizonBadgeTone(row.holdingPeriod)}">${escapeHtml(row.holdingPeriod)}</span>
    <span class="market-signal b-blue">${row.model==='shallow'?'低开动态止盈':row.model==='lotReserve'?'成本线限价':row.model==='reserve'?'高开限价':row.horizon===1?'低开限价':'缩量回踩'}</span>
    ${Number.isFinite(flow)?`<span class="market-signal ${pctClass(flow)}" title="${escapeHtml(row.flowSource)}">${row.flowSource==='新浪大单'?'大单':'主力'} ${flow>0?'+':''}${amount}</span>`:''}</span>
    <small>${escapeHtml(row.reason)}${Number.isFinite(row.weight)?' · '+formatNumber(row.weight,2)+'%':''}</small>
    ${review?'<small class="'+(review.rank>=3?'down':'')+'">'+escapeHtml(review.text)+'</small>':''}`;
  return selectable ? `<label class="market-stock-choice"><input type="checkbox" data-market-stock-choice="${escapeHtml(row.code)}" checked><span class="cycle-row">${body}</span></label>`
    : `<button class="cycle-row" data-market-recommendation="${escapeHtml(row.code)}">${body}</button>`;
}

function renderOpeningStudy(){
  renderCycleLivePulseBar();
  if(isCycleHubOpen()) renderCycleHubModal();
}

function getFreshIntradayWatchRows(){
  const now=Date.now();
  const isPostClose=TradeTime.clock(now).minute>=900;
  return (latestMarketOverview?.intradayWatch || []).filter(q=>{
    if(!latestMarketOverview || latestMarketOverview.stale || q.tradeDate!==cycleToday) return false;
    if(isPostClose) return true;
    const age=now-Date.parse(q.quoteObservedAt);
    return age>=0 && age<=120000;
  }).sort((a,b)=>Number(!!b.confirmed)-Number(!!a.confirmed));
}

function renderIntradayWatch(){
  renderCycleLivePulseBar();
  if(isCycleHubOpen()) renderCycleHubModal();
}

function renderCycleLivePulseBar(){
  const bar=$('cycleLivePulseBar');
  if(!bar) return;
  const selectedDate=$('cycleDate').value;
  const latestDropdownDate=$('cycleDate').options[0]?.value || '';
  const watchRows=getFreshIntradayWatchRows();
  const hasTodayStudy=noticeStudy?.date===cycleToday || (openingStudy?.date===cycleToday && (openingStudy.rows || []).length>0) || watchRows.length>0;
  const isLiveToday=!!liveCycleDate && selectedDate===liveCycleDate;
  const isPostCloseToday=!liveCycleDate && Boolean(latestDropdownDate) && selectedDate===latestDropdownDate && hasTodayStudy;
  const active=activeMarketRecommendationTrack==='1' && (isLiveToday || isPostCloseToday);
  bar.classList.toggle('hidden',!active);
  if(!active) return;

  const hasNotice=noticeStudy?.date===cycleToday;
  const noticeGroups=hasNotice?(noticeStudy.groups || []):[];
  const overnightList=hasNotice?(noticeStudy.overnight || []):[];
  const noticeBadge=hasNotice?`${noticeGroups.length} 行业`:'待加载';
  const noticeSub=hasNotice
    ? (overnightList.length?`隔夜${overnightList.length}条 · ${noticeGroups[0]?.industry || '点击总览'}`:(noticeGroups[0]?.industry?`首行业：${noticeGroups[0].industry}`:`${noticeStudy.received || 0}/${noticeStudy.total || 0}`))
    : '等待盘前公告';

  const hasOpening=openingStudy?.date===cycleToday && (openingStudy.rows || []).length>0;
  const topOpening=hasOpening?[...openingStudy.rows].sort((a,b)=>(Number(b.gap)||-99)-(Number(a.gap)||-99))[0]:null;
  const openingBadge=hasOpening?`${openingStudy.rows.length} 只`:'暂无';
  const openingSubHtml=topOpening
    ? `${escapeHtml(topOpening.name)} <b class="${pctClass(topOpening.gap)}">${formatPct(topOpening.gap)}</b>`
    : '等待开盘样本';

  const confirmed=watchRows.filter(q=>q.confirmed).length;
  const topWatch=watchRows.length
    ? ([...watchRows].sort((a,b)=>Number(!!b.confirmed)-Number(!!a.confirmed) || (Number(b.changePct)||-99)-(Number(a.changePct)||-99))[0])
    : null;
  const watchBadge=watchRows.length?`${confirmed}确/${watchRows.length-confirmed}观`:'等待';
  const watchSubHtml=topWatch
    ? `${escapeHtml(topWatch.name)} <b class="${pctClass(topWatch.changePct)}">${formatPct(topWatch.changePct)}</b>`
    : '暂无异动候选';

  bar.innerHTML=`
    <button type="button" class="cycle-pulse-tile${hasNotice?' has-data':''}" data-open-hub-tab="notice" title="在大屏工作台查看盘前公告">
      <div class="cp-head"><span>盘前公告</span><b>${escapeHtml(noticeBadge)}</b></div>
      <small>${escapeHtml(noticeSub)}</small>
    </button>
    <button type="button" class="cycle-pulse-tile${hasOpening?' has-data':''}" data-open-hub-tab="opening" title="在大屏工作台查看开盘回看">
      <div class="cp-head"><span>开盘回看</span><b>${escapeHtml(openingBadge)}</b></div>
      <small>${openingSubHtml}</small>
    </button>
    <button type="button" class="cycle-pulse-tile${confirmed>0?' is-hot':watchRows.length?' has-data':''}" data-open-hub-tab="watch" title="在大屏工作台查看全部实时观察">
      <div class="cp-head"><span>今日实时</span><b>${escapeHtml(watchBadge)}</b></div>
      <small>${watchSubHtml}</small>
    </button>`;
}

let activeCycleHubTab='cycles';
let cycleHubNoticeCategory='all';
let cycleHubNoticeIndustry='';
let cycleHubNoticeQuery='';
let cycleHubWatchFilter='all';
let cycleHubWatchSort='default';
let cycleHubWatchQuery='';

function isCycleHubOpen(){
  const modal=$('cycleHubModal');
  return Boolean(modal && !modal.classList.contains('hidden'));
}

function closeCycleHubModal(){
  $('cycleHubModal')?.classList.add('hidden');
}

function openCycleHubModal(tab='cycles'){
  const modal=$('cycleHubModal');
  if(!modal) return;
  activeCycleHubTab=['cycles','notice','opening','watch'].includes(tab)?tab:'cycles';
  modal.classList.remove('hidden');
  renderCycleHubModal();
}

function buildCycleRowsForTrack(track, date, liveReview){
  const session=liveReview && morningSession || cycleSessions[date];
  const path=(track==='1'?'R19':'R24')+(cycleModels[track]?' 融合':'');
  const rows=(session?.[track] || []).map(row=>({...row,tradeDate:date,cycleDate:date,
    signal:path,cyclePrice:row.price,holdingPeriod:cycleLabels[track],reason:cycleReason(row)}));
  if(liveReview){
    for(const row of rows)
      row.review=reviewCycleRow(row,date,cycleQuotes.get(row.code),cycleNews.get(row.code)?.result,latestMarketOverview);
    rows.sort((a,b)=>a.review.rank-b.review.rank);
  }
  return {rows,path};
}

function renderCycleHubCyclesHtml(date, liveReview){
  return `<div class="hub-cycles-grid">${['1','20','60'].map(track=>{
    const {rows,path}=buildCycleRowsForTrack(track,date,liveReview);
    const cards=rows.length
      ? rows.map(row=>{
          const price=row.review?.live?cycleQuotes.get(row.code)?.price:row.price;
          const chg=row.review?.live?cycleQuotes.get(row.code)?.changePct:row.changePct;
          const flow=Number.isFinite(row.stockFlow)?`主力 ${money(row.stockFlow)}`:'资金待核';
          const reviewNote=row.review?.text?`<small class="hub-card-note">${escapeHtml(row.review.text)}</small>`:'';
          return `<button type="button" class="hub-stock-card" data-hub-cycle-stock="${escapeHtml(track)}:${escapeHtml(row.code)}">
            <div class="hub-card-top">
              <div><b>${escapeHtml(row.name || row.code)}</b> <span class="code">${escapeHtml(row.code)}</span></div>
              <div class="hub-card-price">${yuan(price)} <b class="${pctClass(chg)}">${formatPct(chg)}</b></div>
            </div>
            <div class="hub-card-tags">
              <span class="market-signal b-blue">${escapeHtml(row.industry || '行业待核')}</span>
              <span class="market-signal ${row.stockFlow>0?'up':row.stockFlow<0?'down':'b-gray'}">${escapeHtml(flow)}</span>
              ${row.weight!=null?`<span class="market-signal b-gray">权重 ${escapeHtml(formatNumber(row.weight,1))}%</span>`:''}
            </div>
            <small class="hub-card-reason">${escapeHtml(row.reason || '')}</small>
            ${reviewNote}
          </button>`;
        }).join('')
      : '<div class="hub-empty">当前日期该周期无入选标的</div>';
    return `<section class="hub-cycle-col">
      <div class="hub-col-head">
        <div><b>${escapeHtml(cycleLabels[track])}</b> <span class="hub-count">${rows.length}</span><small>${escapeHtml(path)}</small></div>
        <button type="button" class="small" data-hub-save-track="${escapeHtml(track)}"${rows.length?'':' disabled'}>收藏</button>
      </div>
      <div class="hub-col-list">${cards}</div>
    </section>`;
  }).join('')}</div>`;
}

function renderCycleHubNoticeSplitHtml(){
  const groups=noticeStudy?.groups || [];
  const overnight=noticeStudy?.overnight || [];
  const leads=noticeStudy?.leads || [];
  const sectors=noticeStudy?.sectorMedians || [];
  const prior=noticeStudy?.followUp || [];
  const q=cycleHubNoticeQuery.trim().toLowerCase();
  const matchText=txt=>!q || String(txt || '').toLowerCase().includes(q);
  const stage=r=>r.retest?.status || (r.status!=='待承接'?r.status:r.recovery?'触价回流，待复核':r.hit?'初步承接，未成交':r.status);

  const navItems=[`<button type="button" class="hub-nav-item${!cycleHubNoticeIndustry?' active':''}" data-hub-notice-ind=""><span>全部行业</span><b>${groups.length}</b></button>`]
    .concat(groups.map(g=>`<button type="button" class="hub-nav-item${cycleHubNoticeIndustry===g.industry?' active':''}" data-hub-notice-ind="${escapeHtml(g.industry)}"><span>${escapeHtml(g.industry)}</span><b>${(g.events || []).length}</b></button>`))
    .join('');

  const sections=[];
  if(cycleHubNoticeCategory==='all' || cycleHubNoticeCategory==='overnight'){
    const filteredOvernight=overnight.filter(r=>
      (!cycleHubNoticeIndustry || r.industry===cycleHubNoticeIndustry) &&
      (matchText(r.name) || matchText(r.code) || matchText(r.review) || (r.events || []).some(e=>matchText(e.title))));
    if(filteredOvernight.length){
      sections.push(`<section class="hub-sub-section"><h4>隔夜事件 · 仅观察（${filteredOvernight.length}）</h4><div class="hub-cards-grid cols-2">${filteredOvernight.map(r=>`
        <div class="hub-info-card">
          <div class="hub-card-top">
            <button type="button" class="hub-link-btn" data-hub-peer="${escapeHtml(r.code)}"><b>${escapeHtml(r.name)}</b> ${escapeHtml(r.code)}</button>
            <span class="market-signal b-amber">${escapeHtml(stage(r))}</span>
          </div>
          <small>${escapeHtml(r.grade || [...new Set((r.events || []).map(e=>e.kind))].join('、') || '事件观察')} · 资金${r.paired==null?'待核':r.paired?'同向流入':'未共振'}${r.breadth?` · 同行流入 ${r.breadth.positive}/${r.breadth.count}`:''}</small>
          ${(r.events || []).map(e=>`<div class="hub-event-line">${escapeHtml(e.at)} · ${escapeHtml(e.title)}</div>`).join('')}
          ${r.review?`<small class="hub-card-note">${escapeHtml(r.review)}</small>`:''}
        </div>`).join('')}</div></section>`);
    }
  }
  if(cycleHubNoticeCategory==='all' || cycleHubNoticeCategory==='industry'){
    const filteredGroups=groups.filter(g=>
      (!cycleHubNoticeIndustry || g.industry===cycleHubNoticeIndustry) &&
      (matchText(g.industry) || (g.events || []).some(e=>matchText(e.title)) || (g.peers || []).some(p=>matchText(p.name) || matchText(p.code))));
    if(filteredGroups.length){
      sections.push(`<section class="hub-sub-section"><h4>行业公告（${filteredGroups.length} 个行业）</h4><div class="hub-cards-grid cols-2">${filteredGroups.map(g=>`
        <div class="hub-info-card">
          <div class="hub-card-top"><b>${escapeHtml(g.industry)}</b><span class="hub-count">${(g.events || []).length} 条</span></div>
          <div class="hub-event-list">${(g.events || []).filter(e=>matchText(e.title) || matchText(g.industry)).map(e=>`<button type="button" class="hub-notice-link" data-hub-notice="${escapeHtml(e.code)}" data-hub-notice-id="${escapeHtml(e.id)}">${escapeHtml(e.title)}</button>`).join('')}</div>
          ${(g.peers || []).length?`<div class="hub-peer-row"><span>同行：</span>${g.peers.map(p=>`<button type="button" class="hub-peer-chip" data-hub-peer="${escapeHtml(p.code)}">${escapeHtml(p.name)}</button>`).join('')}</div>`:''}
        </div>`).join('')}</div></section>`);
    }
  }
  if((cycleHubNoticeCategory==='all' || cycleHubNoticeCategory==='leads') && leads.length){
    const filteredLeads=leads.filter(e=>matchText(e.title) || matchText(e.source));
    if(filteredLeads.length){
      sections.push(`<section class="hub-sub-section"><h4>产业线索 · 待公司确认（${filteredLeads.length}）</h4><div class="hub-cards-grid cols-2">${filteredLeads.map(e=>`
        <div class="hub-info-card"><b>${escapeHtml(e.title)}</b><small>${escapeHtml(e.source)} · ${escapeHtml(e.at)}</small></div>`).join('')}</div></section>`);
    }
  }
  if((cycleHubNoticeCategory==='all' || cycleHubNoticeCategory==='review') && (sectors.length || prior.length)){
    const secHtml=sectors.length?`<div class="hub-chip-grid">${sectors.map(s=>`<span class="hub-sector-chip">${escapeHtml(s.name)} <b class="${pctClass(s.median)}">${formatPct(s.median)}</b> <small>${s.count}只</small></span>`).join('')}</div>`:'';
    const priorHtml=prior.length?`<div class="hub-cards-grid cols-3">${prior.filter(r=>matchText(r.name)).map(r=>{
      const ret=r.close && r.reference?(r.close/r.reference-1)*100:null;
      return `<div class="hub-info-card"><b>${escapeHtml(r.name)}</b><small>第 ${r.age} 日 · <b class="${pctClass(ret)}">${ret!==null?formatPct(ret):'--'}</b> · ${escapeHtml(r.status)}</small></div>`;
    }).join('')}</div>`:'';
    sections.push(`<section class="hub-sub-section"><h4>昨日行业涨幅中位数与五日核验</h4>${secHtml}${priorHtml}</section>`);
  }
  return `<aside class="hub-notice-nav">${navItems}</aside>
    <div class="hub-notice-main">${sections.join('') || '<div class="hub-empty">当前筛选条件下无匹配公告。</div>'}</div>`;
}

function renderCycleHubNoticeHtml(){
  if(noticeStudy?.date!==cycleToday){
    return '<div class="hub-empty">今日暂无盘前公告数据（仅交易日实时视图加载）。</div>';
  }
  return `<div class="hub-toolbar">
      <div class="hub-pills">
        ${[['all','全部'],['overnight','隔夜事件'],['industry','行业公告'],['leads','产业线索'],['review','涨幅与核验']].map(([k,l])=>`<button type="button" class="hub-pill${cycleHubNoticeCategory===k?' active':''}" data-hub-notice-cat="${k}">${l}</button>`).join('')}
      </div>
      <input id="hubNoticeSearch" class="hub-search" placeholder="筛选行业 / 标题 / 股票" value="${escapeHtml(cycleHubNoticeQuery)}" />
    </div>
    <div class="hub-notice-split" data-hub-notice-results>${renderCycleHubNoticeSplitHtml()}</div>`;
}

function renderCycleHubOpeningHtml(){
  if(openingStudy?.date!==cycleToday || !(openingStudy.rows || []).length){
    return '<div class="hub-empty">今日暂无开盘回看样本。</div>';
  }
  const events=noticeStudy?.date===cycleToday?(noticeStudy.groups || []):[];
  const washout=openingStudy.breadth?.washout;
  return `<div class="hub-cards-grid cols-2">${openingStudy.rows.map(row=>{
    const group=events.find(g=>(g.events || []).some(e=>e.code===row.code) || (g.peers || []).some(p=>p.code===row.code));
    const eventTag=group?((group.events || []).some(e=>e.code===row.code)?'公告主体':'同行 · '+(group.events || []).map(e=>e.name).join('、')):'';
    const first=row.first;
    const ctx=row.context;
    const evidence=first?`09:31 ${first.status} ${yuan(first.price)} · 成交 ${money(first.amount)} · 净额 ${money(first.net)}`:(openingStudy.minute>=572?'首分钟证据不足':'待首分钟数据');
    const volText=ctx?(ctx.ratio===null?'同刻量待核':`同刻量 ${formatNumber(ctx.ratio,2)}倍`):'';
    return `<button type="button" class="hub-stock-card" data-hub-opening="${escapeHtml(row.code)}">
      <div class="hub-card-top">
        <div><b>${escapeHtml(row.name)}</b> <span class="code">${escapeHtml(row.code)}</span> <span class="market-signal b-gray">${escapeHtml(row.industry || '')} · ${(row.peers || 0)+1}只</span></div>
        <div class="hub-card-price">开 ${yuan(row.open)} <b class="${pctClass(row.gap)}">${formatPct(row.gap)}</b></div>
      </div>
      <div class="hub-card-tags">
        ${washout?`<span class="market-signal b-amber">近三日曾普跌</span>`:''}
        ${eventTag?`<span class="market-signal b-blue">${escapeHtml(eventTag)}</span>`:''}
        ${ctx?.signal?`<span class="market-signal b-green">${escapeHtml(ctx.signal)}</span>`:''}
        ${volText?`<span class="market-signal b-gray">${escapeHtml(volText)}</span>`:''}
      </div>
      <small class="hub-card-reason">${escapeHtml(evidence)}</small>
    </button>`;
  }).join('')}</div>`;
}

function renderCycleHubWatchGridHtml(){
  const allRows=getFreshIntradayWatchRows();
  const q=cycleHubWatchQuery.trim().toLowerCase();
  let rows=allRows.filter(item=>{
    if(cycleHubWatchFilter==='confirmed' && !item.confirmed) return false;
    if(cycleHubWatchFilter==='observe' && item.confirmed) return false;
    if(q && !`${item.name || ''} ${item.code || ''} ${item.board || ''} ${item.label || ''}`.toLowerCase().includes(q)) return false;
    return true;
  });
  if(cycleHubWatchSort==='change') rows=[...rows].sort((a,b)=>(Number(b.changePct)||-999)-(Number(a.changePct)||-999));
  else if(cycleHubWatchSort==='volume') rows=[...rows].sort((a,b)=>(Number(b.snapshotVolumeRatio)||-1)-(Number(a.snapshotVolumeRatio)||-1));
  else if(cycleHubWatchSort==='net5') rows=[...rows].sort((a,b)=>(Number(b.net5)||-1e15)-(Number(a.net5)||-1e15));

  return rows.length
    ? `<div class="hub-cards-grid cols-3">${rows.map(item=>{
        const time=new Date(item.quoteObservedAt).toLocaleTimeString('zh-CN',{hour12:false,timeZone:'Asia/Shanghai'});
        const fundHtml=Number.isFinite(item.net5)
          ? `5分净额 <span class="${pctClass(item.net5)}">${money(item.net5)}</span>`
          : '5分资金待核';
        const boardHtml=item.board
          ? `${escapeHtml(item.board)} <span class="${pctClass(item.boardNet)}">${money(item.boardNet)}</span>`
          : '板块资金待核';
        return `<button type="button" class="hub-stock-card${item.confirmed?' is-confirmed':''}" data-hub-watch="${escapeHtml(item.code)}">
          <div class="hub-card-top">
            <div><b>${escapeHtml(item.name)}</b> <span class="code">${escapeHtml(item.code)}</span></div>
            <div class="hub-card-price">${yuan(item.price)} <b class="${pctClass(item.changePct)}">${formatPct(item.changePct)}</b></div>
          </div>
          <div class="hub-card-tags">
            <span class="market-signal ${item.confirmed?'b-green':'b-amber'}">${escapeHtml(item.label || (item.confirmed?'承接确认':'观察中'))}</span>
            <span class="market-signal b-gray">量比 ${formatNumber(item.snapshotVolumeRatio,2)}</span>
          </div>
          <small class="hub-card-reason">${escapeHtml(time)} · ${fundHtml} · ${boardHtml}</small>
        </button>`;
      }).join('')}</div>`
    : '<div class="hub-empty">当前筛选条件下暂无实时异动标的。</div>';
}

function renderCycleHubWatchHtml(){
  const allRows=getFreshIntradayWatchRows();
  const confirmedCount=allRows.filter(q=>q.confirmed).length;
  return `<div class="hub-toolbar">
      <div class="hub-pills">
        <button type="button" class="hub-pill${cycleHubWatchFilter==='all'?' active':''}" data-hub-watch-filter="all">全部 (${allRows.length})</button>
        <button type="button" class="hub-pill${cycleHubWatchFilter==='confirmed'?' active':''}" data-hub-watch-filter="confirmed">承接确认 (${confirmedCount})</button>
        <button type="button" class="hub-pill${cycleHubWatchFilter==='observe'?' active':''}" data-hub-watch-filter="observe">观察中 (${allRows.length-confirmedCount})</button>
      </div>
      <div class="hub-toolbar-right">
        <select id="hubWatchSort" class="hub-select" aria-label="排序方式">
          <option value="default"${cycleHubWatchSort==='default'?' selected':''}>默认优先确认</option>
          <option value="change"${cycleHubWatchSort==='change'?' selected':''}>按涨跌幅降序</option>
          <option value="volume"${cycleHubWatchSort==='volume'?' selected':''}>按量比降序</option>
          <option value="net5"${cycleHubWatchSort==='net5'?' selected':''}>按5分净额降序</option>
        </select>
        <input id="hubWatchSearch" class="hub-search" placeholder="搜索股票 / 代码 / 板块" value="${escapeHtml(cycleHubWatchQuery)}" />
      </div>
    </div><div data-hub-watch-results>${renderCycleHubWatchGridHtml()}</div>`;
}

function renderCycleHubModal(){
  const modal=$('cycleHubModal');
  const body=$('cycleHubBody');
  if(!modal || !body) return;
  const liveReview=!!liveCycleDate && $('cycleDate').value===liveCycleDate;
  const date=liveReview?liveSignalDate:$('cycleDate').value;
  const session=liveReview && morningSession || cycleSessions[date];
  const noticeCount=noticeStudy?.date===cycleToday?(noticeStudy.groups || []).length:0;
  const openingCount=openingStudy?.date===cycleToday?(openingStudy.rows || []).length:0;
  const watchCount=getFreshIntradayWatchRows().length;
  const totalCycleCount=['1','20','60'].reduce((sum,k)=>sum+((session?.[k] || []).length),0);

  if($('cycleHubMeta')){
    $('cycleHubMeta').textContent=(liveReview?`实时视图 · 底稿 ${date || '--'}`:`历史复盘 · 信号日 ${date || '--'}`)+` · 三周期共 ${totalCycleCount} 只`;
  }
  const tabLabels={
    cycles:`三周期并排 (${totalCycleCount})`,
    notice:`盘前公告 (${noticeCount})`,
    opening:`开盘回看 (${openingCount})`,
    watch:`今日实时 (${watchCount})`
  };
  modal.querySelectorAll('[data-hub-tab]').forEach(btn=>{
    const key=btn.dataset.hubTab;
    btn.textContent=tabLabels[key] || btn.textContent;
    btn.classList.toggle('active',key===activeCycleHubTab);
    btn.setAttribute('aria-selected',String(key===activeCycleHubTab));
  });

  const activeId=document.activeElement?.id;
  const selStart=document.activeElement?.selectionStart;
  if(activeCycleHubTab==='cycles') body.innerHTML=renderCycleHubCyclesHtml(date,liveReview);
  else if(activeCycleHubTab==='notice') body.innerHTML=renderCycleHubNoticeHtml();
  else if(activeCycleHubTab==='opening') body.innerHTML=renderCycleHubOpeningHtml();
  else body.innerHTML=renderCycleHubWatchHtml();

  if(activeId && (activeId==='hubNoticeSearch' || activeId==='hubWatchSearch')){
    const input=$(activeId);
    if(input){
      input.focus();
      if(typeof selStart==='number') input.setSelectionRange(selStart,selStart);
    }
  }
}

function setMarketRecommendationTrack(track){
  activeMarketRecommendationTrack = track;
  renderOpeningStudy();
  renderIntradayWatch();
  document.querySelectorAll('[data-cycle]').forEach(tab=>{
    tab.classList.toggle('active',tab.dataset.cycle===track);
    tab.setAttribute('aria-selected',String(tab.dataset.cycle===track));
  });
  const liveReview=!!liveCycleDate && $('cycleDate').value===liveCycleDate;
  const date = liveReview ? liveSignalDate : $('cycleDate').value;
  const session = liveReview && morningSession || cycleSessions[date];
  if($('morningBrief')) $('morningBrief').hidden=!morningSession || (!liveReview && date!==cycleToday);
  const path = (track==='1'?'R19':'R24')+(cycleModels[track]?' 融合':'');
  document.querySelectorAll('[data-cycle]').forEach(tab=>{
    const count = session?.[tab.dataset.cycle]?.length;
    tab.textContent = cycleLabels[tab.dataset.cycle];
    if(count!==undefined){
      const badge = document.createElement('span');
      badge.textContent = count;
      tab.append(badge);
    }
  });
  cycleRows = (session?.[track] || []).map(row=>({...row,tradeDate:date,cycleDate:date,
    signal:path,cyclePrice:row.price,holdingPeriod:cycleLabels[track],reason:cycleReason(row)}));
  latestMarketRecommendations = Object.values(session || {}).flat();
  if(liveReview){
    for(const row of cycleRows)
      row.review=reviewCycleRow(row,date,cycleQuotes.get(row.code),cycleNews.get(row.code)?.result,latestMarketOverview);
    cycleRows.sort((a,b)=>a.review.rank-b.review.rank);
  }
  const coverage = cycleCoverage[date];
  $('cycleStatus').title = coverage?.industries ? coverage.source+' · 沪深成交 '+coverage.active+
    ' 只 · PE/PB '+coverage.valuations+' · 资金 '+coverage.funds+'（公开取整 '+coverage.rounded+
    '） · 换手按当日股数计算 '+(coverage.sameDayTurn || 0)+' · 缺换手 '+coverage.missingTurn+' · 新增披露记录 '+coverage.reports : '';
  $('cycleStatus').textContent = cycleNotice + (liveReview ?
    (session?'实时复核 · '+path+' · 底稿 '+date:'今日实时 · 上一交易日信号待更新') : !session ? '尚无完整收盘快照' :
    (date<cycleToday?'历史复盘 · ':'收盘模拟 · ')+path+' · '+(cycleRows.length?cycleRows.length+' 只 · 信号日价格 / 新仓权重':'无符合条件的标的'));
  if(coverage && !liveReview) $('cycleStatus').textContent += coverage.industries ? ' · '+coverage.industries+' 行业' : ' · 旧版快照';
  if(coverage?.industries && coverage.sectors<coverage.industries)
    $('cycleStatus').textContent += ' · 板块资金覆盖 '+coverage.sectors+'/'+coverage.industries;
  $('cycleRows').innerHTML = groupedRecommendationHtml(cycleRows,false,cycleCard);
  $('addMarketRecommendations').disabled = !cycleRows.length;
  $('cycleRows').querySelectorAll('button').forEach(button=>button.onclick=()=>{
    const stock = normalizedMarketRecommendation(cycleRows.find(row=>row.code===button.dataset.marketRecommendation));
    if(stock.review?.live) Object.assign(stock,cycleQuotes.get(stock.code));
    else if(stock.cycleDate!==cycleToday) Object.assign(stock,{price:null,changePct:null,stale:true});
    openCycleStock(stock);
  });
  renderCycleLivePulseBar();
  if(isCycleHubOpen()) renderCycleHubModal();
}

function openCycleStock(stock){
    cancelPendingSearch();
    $('searchInput').value = '';
    stocks = [stock];
    currentViewSource = 'market';
    activeDetailCode = forceDetailRefreshCode = stock.code;
    onlineSearchResults = [];
    searchStatus = '';
    renderStocks();
    $('detailPanel')?.scrollIntoView({behavior:'smooth',block:'start'});
}

function cycleDiagnostics(history){
  const rows = (history || []).slice(-66);
  if(rows.length<66 || rows.some((r,i)=>!(r.close>0) || (i && r.date<=rows[i-1].date))) return {};
  const prices = rows.map(r=>r.close);
  const r = prices.slice(1).map((v,i)=>v/prices[i]-1);
  const sum = arr=>arr.reduce((a,b)=>a+b,0);
  const last = r.slice(-20), prior = r.slice(-21,-1);
  const avg = sum(last)/20;
  const vol = Math.sqrt(sum(last.map(x=>(x-avg)**2))/19);
  const loss = sum(prior.map(x=>Math.min(x,0)**2));
  const total = sum(prior.map(x=>x*x));
  const fast = prices.at(-1)/prices.at(-4)-1;
  const gaps = rows.slice(-20).map((row,i)=>row.open/prices[45+i]);
  const reach = gaps.every(x=>Number.isFinite(x) && x>0) ? gaps.filter(x=>x*1.002<=.99).length : null;
  const trend = prices.at(-6)>prices[0] && sum(r.slice(0,60).map(Math.sign))>0;
  return {
    1:'低开可达 '+(reach===null?'待核验':reach+'/20')+' · 3日 '+formatPct(fast*100),
    20:'波动率 '+formatPct(vol*100)+' · '+(!trend?'趋势不足':fast>0?'未回调':vol>0 && vol<.04?'回调观察':'波动不符'),
    60:total>0?'下行占比 '+formatPct(loss/total*100)+' · '+(loss/total<.4?'低于40%':'未过门槛'):'下行占比待核验'
  };
}

function cycleDetailHtml(stock,a,history){
  const asOf = stock.cycleDate || a.tradeDate || history?.at(-1)?.date || '';
  const date = !stock.cycleDate && typeof cycleEvidence!=='undefined' ?
    Object.keys(cycleEvidence).filter(d=>d<=asOf).sort().at(-1) || asOf : asOf;
  const session = cycleSessions[date];
  const evidence = typeof cycleEvidence==='undefined'?null:cycleEvidence[date];
  const exit = evidence?.exits?.[stock.code];
  const diagnostics = cycleDiagnostics((history || []).filter(r=>r.date<=date));
  const record = Object.values(session || {}).flat().find(row=>row.code===stock.code);
  const factors = record?.industry ? [record.industry,
    Number.isFinite(record.turn)?'换手 '+formatNumber(record.turn,3)+'%（'+(record.turnSource || '直接披露')+'）':'',
    Number.isFinite(record.pe)?'PE '+formatNumber(record.pe,2):'',
    Number.isFinite(record.pb)?'PB '+formatNumber(record.pb,2):'',
    Number.isFinite(record.stockFlow)?record.flowSource+'净额 '+formatNumber(record.stockFlow/1e4,1)+' 万':'',
    Number.isFinite(record.sectorFlow)?'板块净额 '+formatNumber(record.sectorFlow/1e8,2)+' 亿':''
  ].filter(Boolean).join(' · ') : '';
  const plan=exit ? '<p class="note">'+escapeHtml(date+' 模拟买入 · 信号日 '+exit.signal+' · 下一交易日止盈目标为含费成本上浮 '+exit.targetPct+'%')+'</p>' : '';
  const pulse=typeof latestMarketOverview!=='undefined' && !latestMarketOverview?.stale && !stock.cycleDate &&
    latestMarketOverview?.intradayWatch?.find(q=>q.code===stock.code && q.tradeDate===a.tradeDate &&
      Date.now()-Date.parse(q.quoteObservedAt)<=120000);
  const watch=pulse?'<p class="note">'+escapeHtml('盘中跟踪 · '+(pulse.label || '核验中')+' · 量比 '+formatNumber(pulse.snapshotVolumeRatio,2)+
    ' · 近5分净额 '+money(pulse.net5)+' · '+(pulse.board || '板块资金待核')+' '+money(pulse.boardNet)+' · 非正式推荐')+'</p>':'';
  return watch+plan+(factors?'<p class="note">'+escapeHtml(date+' · '+factors)+'</p>':'')+'<div class="cycle-summary">'+Object.entries(cycleLabels).map(([h,label])=>{
    const pick = session?.[h]?.find(r=>r.code===stock.code);
    const sameDay = a.composite?.date===date && a.composite?.stage!=='时点待核验';
    const score = sameDay ? a.composite?.scores?.[{'1':'短线','20':'波段','60':'中长线'}[h]]?.score : null;
    const review = Number.isFinite(score) ? ' · 综合研究分 '+score : '';
    const current = pick && (!stock.cycleDate || stock.review) && typeof cycleToday!=='undefined' && cycleLiveWindow(date) ?
      ' · 今日复核：'+reviewCycleRow(pick,date,cycleQuotes.get(stock.code),cycleNews.get(stock.code)?.result,latestMarketOverview).text : '';
    const message = pick ? '模拟入选 · '+cycleReason(pick)+review+current : !session ? '全市场信号待更新' :
      !evidence ? '未入选前四' : evidence[h]?.includes(stock.code)?'通过筛选，未进前四':'未通过筛选或证据不足';
    const rule = pick?.model==='shallow' ? '次日仅开盘尝试。买入日收盘轻亏不足1%或持平且收在区间下半部，次日目标1%；强势放量且资金确认时为2%至5%，其余1.5%。未触及则尝试收盘退出。' :
      pick?.model==='lotReserve' ? '次日含滑点开盘价不超过参考成本线的105%。原预算预留5%，不足一手时保留原预算。间隔5日，持有20个交易日。' :
      pick?.model==='reserve' ? '次日含滑点开盘价不超过信号收盘价的102%。原预算预留5%，间隔15日，持有60个交易日。' :
      h==='1' ? '仅次日开盘 · 超限跳过 · 买后次日成本价上浮1.5%，未触及按收盘模拟退出' :
      '次日开盘模拟 · 新仓间隔 '+(h/4)+' 日 · 买后第 '+h+' 日开盘退出';
    const risk = sameDay && pick && a.entryAssessment?.allowed!==true ?
      (a.entryAssessment?.status || '入场未确认')+'，入选不代表可买入。' : '';
    const lot = stock.code.startsWith('688') ? 200 : 100;
    const minimum = pick?.model && Number.isFinite(pick.bid) ?
      '按限价 '+lot+' 股需 '+yuan(lot*pick.bid)+'（未含费用），预算不足跳过。' : '';
    const note = pick ? risk+(pick.model?'模拟新仓 '+pick.weight+'% · ':'')+minimum+rule : diagnostics[h] ? '信号日日线：'+diagnostics[h] : '';
    return '<div><b>'+label+' · '+(h==='1'?'R19':'R24')+'</b><small>'+escapeHtml(date)+' · '+escapeHtml(message)+'</small>'+(note?'<small>'+escapeHtml(note)+'</small>':'')+'</div>';
  }).join('')+'</div>';
}

async function hydrateUserState(){
  try{
    const result = await window.stockApi?.loadUserState?.();
    if(!result?.value){
      if(labels.length || portfolio.length || simulatedTrades.length){
        await window.stockApi?.saveUserState?.({schemaVersion:3, labels, removedFavoriteEvents,
          activeLabel, labelSorts, portfolio, simulatedTrades});
      }
      return false;
    }
    const fileUpdated = Date.parse(result.value.updatedAt || '') || 0;
    let browserUpdated = 0;
    try{ browserUpdated = Date.parse(JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}').updatedAt || '') || 0; }catch{}
    if(fileUpdated >= browserUpdated && applyPersistedState(result.value)){
      try{ localStorage.setItem(STORAGE_KEY, JSON.stringify(result.value)); }catch{}
      renderStocks();
      if(result.missingEvidence) notify(`收藏数据已加载，但有 ${result.missingEvidence} 条历史证据缺失，已保留收藏关系并停止补造旧结论`, 'warn');
      if(Number(result.value.schemaVersion || 0) < 3) void saveState();
      return true;
    }
  }catch(err){
    notify(`用户数据文件读取失败：${err.message || err}`, 'error');
  }
  return false;
}

function updateMarketStockToggleText(){
  const choices = [...document.querySelectorAll('[data-market-stock-choice]')];
  const allSelected = choices.length > 0 && choices.every(choice => choice.checked);
  $('toggleMarketStocks').textContent = allSelected ? '取消全选' : '全选';
}

function normalizedMarketRecommendation(item){
  const hasSignalScore = item.signalScore !== null && item.signalScore !== '' && Number.isFinite(Number(item.signalScore));
  const recommendationScore = hasSignalScore ? Number(item.signalScore) : Number(item.score);
  return {
    ...defaultStockFromSearch(item),
    ...item,
    technicalScore: Number.isFinite(Number(item.technicalScore)) ? Number(item.technicalScore) : Number(item.score),
    score: Number.isFinite(recommendationScore) ? recommendationScore : item.score,
    holdingPeriod:item.holdingPeriod || item.holdingProfile?.primary || '',
    type:item.signal || '市场推荐', status:item.newsLabel || '消息中性', focus:item.newsLabel || '消息中性',
    marketSignal:item.signal, reason:item.reason, news:item.newsContext?.summary || ''
  };
}

function openMarketLabelPanel(track = activeMarketRecommendationTrack){
  const labelsByTrack = cycleLabels;
  marketLabelRecommendations = cycleRows;
  if(!marketLabelRecommendations.length){ notify(`${labelsByTrack[track] || '当前方案'}没有可添加的股票`, 'warn'); return; }
  marketSaveSnapshot = createMarketSaveSnapshot(track,marketLabelRecommendations,$('cycleDate').value+' '+cycleLabels[track]);
  marketLabelRecommendations = marketSaveSnapshot.rows;
  $('marketLabelPanel').classList.remove('hidden');
  $('newMarketLabelName').value = '';
  $('marketRecommendationListTitle').innerHTML = `${labelsByTrack[track] || '推荐'}股票 <em>${marketLabelRecommendations.length} 只</em>`;
  $('marketSaveSnapshotMeta').textContent = `已冻结分析版本 ${marketSaveSnapshot.analysisId || '待确认'}，后台刷新不会改变本次选择`;
  $('marketStockChoices').innerHTML = groupedRecommendationHtml(marketLabelRecommendations,true,cycleCard);
  $('marketLabelChoices').innerHTML = labels.length ? labels.map(label => `<label class="label-choice">
    <input type="checkbox" data-market-target-label="${escapeHtml(label.name)}" />
    <span>${escapeHtml(label.name)}<small class="market-label-count">${label.stocks.length}只</small></span>
  </label>`).join('') : '<div class="note">暂无标签，请在下方创建新标签。</div>';
  document.querySelectorAll('[data-market-stock-choice]').forEach(choice => choice.onchange = updateMarketStockToggleText);
  updateMarketStockToggleText();
  setTimeout(() => document.querySelector('[data-market-stock-choice]')?.focus({preventScroll:true}), 0);
}

async function saveMarketRecommendations(){
  const selectedCodes = new Set([...document.querySelectorAll('[data-market-stock-choice]:checked')].map(item => item.dataset.marketStockChoice));
  const targetLabels = new Set([...document.querySelectorAll('[data-market-target-label]:checked')].map(item => item.dataset.marketTargetLabel));
  const newName = $('newMarketLabelName').value.trim();
  if(newName) targetLabels.add(newName);
  if(!selectedCodes.size){ notify('请至少选择一只推荐股', 'warn'); return; }
  if(!targetLabels.size){ notify('请选择标签或输入新标签名称', 'warn'); return; }
  const snapshot = marketSaveSnapshot;
  const button = $('saveMarketRecommendations');
  if(button.disabled) return;
  button.disabled = true;
  let quotes = [];
  try {
    quotes = parseQuoteResponse(await window.stockApi.fetchQuotes([...selectedCodes])).quotes;
  } catch(err) {
    addLog('warn','收藏基准价待补充',err.message);
  } finally {
    button.disabled = false;
  }
  if(!snapshot || snapshot!==marketSaveSnapshot) return;
  targetLabels.forEach(name => {
    if(!labels.some(label => label.name === name)) labels.push({name, stocks:[]});
  });
  const selectedStocks = snapshot.rows.filter(item=>selectedCodes.has(item.code)).map(item=>{
    const quote = quotes.find(q=>q.code===item.code && !q.stale && q.price>0);
    return {...normalizedMarketRecommendation(item),...(quote || {price:null,changePct:null,tradeDate:'',stale:true})};
  });
  labels = labels.map(label => {
    if(!targetLabels.has(label.name)) return label;
    const byCode = new Map(label.stocks.map(stock => [stock.code, stock]));
    selectedStocks.forEach(stock => {
      if(!byCode.has(stock.code)) byCode.set(stock.code,labelStockSnapshot(stock));
    });
    return {...label, stocks:[...byCode.values()]};
  });
  activeLabel ||= [...targetLabels][0];
  saveState({successMessage:`已将 ${selectedStocks.length} 只推荐股添加到 ${targetLabels.size} 个标签`});
  renderLabels();
  closeMarketLabelPanel();
}
function pctClass(v){
  const number = v === null || v === undefined || v === '' ? NaN : Number(v);
  return !Number.isFinite(number) || Math.abs(number) < .005 ? 'neutral' : number > 0 ? 'up' : 'down';
}
function checked(code){ return selected.has(code) ? 'checked' : ''; }
function formatNumber(v, digits=2){ return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : '--'; }
function formatPct(v){ return typeof v === 'number' && Number.isFinite(v) ? `${v > 0 ? '+' : ''}${v.toFixed(2)}%` : '--'; }
function yuan(v){ return typeof v === 'number' ? `¥${v.toFixed(2)}` : '--'; }
function money(v){
  if(typeof v !== 'number' || !Number.isFinite(v)) return '--';
  const abs = Math.abs(v);
  if(abs >= 1e8) return `${(v/1e8).toFixed(2)}亿`;
  if(abs >= 1e4) return `${(v/1e4).toFixed(2)}万`;
  return v.toFixed(0);
}
function metricValue(v, formatter = (x) => x){
  return typeof v === 'number' && Number.isFinite(v) ? formatter(v) : '接口未提供';
}
function marketCapValue(v){ return metricValue(v, money); }
function volume(v){
  if(typeof v !== 'number' || !Number.isFinite(v)) return '--';
  return `${(v/10000).toFixed(2)}万手`;
}

function portfolioPosition(code){
  return portfolio.find(item => item.code === code);
}

function favoriteIndexes(){
  const key = `${saveState.revision || 0}|${labels.length}`;
  if(favoriteIndexes.cache?.key === key) return favoriteIndexes.cache;
  const byCode = new Map(),namesByCode = new Map();
  for(const label of labels){
    for(const stock of label.stocks || []){
      if(!byCode.has(stock.code)) byCode.set(stock.code,stock);
      const names = namesByCode.get(stock.code) || [];
      if(!names.includes(label.name)) names.push(label.name);
      namesByCode.set(stock.code,names);
    }
  }
  favoriteIndexes.cache = {key,byCode,namesByCode};
  return favoriteIndexes.cache;
}

function portfolioStock(position){
  if(!position) return null;
  const known = stocks.find(stock => stock.code === position.code)
    || favoriteIndexes().byCode.get(position.code)
    || position.stock || {};
  return {
    ...known,
    code: position.code,
    name: position.name || known.name || position.code,
    sector: position.sector || known.sector || '模拟持仓',
    type: known.type || '模拟持仓',
    status: known.status || '待分析',
    focus: known.focus || '持仓跟踪',
    price: Number(position.lastPrice) || Number(known.price) || null,
    changePct: position.changePct ?? known.changePct,
    quoteObservedAt: position.stock?.quoteObservedAt || position.quoteObservedAt || known.quoteObservedAt || '',
    source: position.source || known.source
  };
}

function portfolioMetrics(position){
  const quantity = Math.max(0, Number(position?.quantity) || 0);
  const costPrice = Math.max(0, Number(position?.costPrice) || 0);
  const currentPrice = Number(position?.lastPrice) > 0 ? Number(position.lastPrice) : null;
  const realizedPnl = Number(position?.realizedPnl) || 0;
  const costValue = quantity * costPrice;
  const marketValue = currentPrice === null ? null : quantity * currentPrice;
  const floatingPnl = marketValue === null ? null : marketValue - costValue;
  return {
    quantity, costPrice, currentPrice, realizedPnl, costValue, marketValue, floatingPnl,
    floatingPct: costValue && floatingPnl !== null ? floatingPnl / costValue * 100 : null,
    totalPnl: floatingPnl === null ? null : floatingPnl + realizedPnl
  };
}

function analysisFreshness(stock, historyResult){
  if(!historyResult?.analysis) return {status:'missing',reason:'尚无当前策略分析'};
  const quoteDate = stock?.tradeDate || String(stock?.quoteObservedAt || '').slice(0,10);
  const analysisDate = historyResult.analysis.tradeDate || historyResult.analysis.latestTradeDate || historyResult.latestTradeDate || '';
  if(quoteDate && analysisDate && quoteDate !== analysisDate)
    return {status:'stale',quoteDate,analysisDate,reason:`行情为${quoteDate}，分析仍截至${analysisDate}`};
  return {status:'current',quoteDate,analysisDate,reason:''};
}

function portfolioRiskAssessment(position, stock, historyResult=null){
  const metrics = portfolioMetrics(position);
  const analysis = historyResult?.analysis || stock?.analysis || {};
  if(metrics.currentPrice === null) return {level:'unknown',label:'行情待刷新',summary:'当前价格缺失，不能按成本价推算持仓盈亏或判断策略失效。'};
  const quoteDate = stock?.quoteObservedAt ? String(stock.quoteObservedAt).slice(0,10) : '';
  if(!quoteDate) return {level:'unknown',label:'行情时点待核验',summary:'现价缺少可信交易日，不能与分析失效价比较。'};
  if(quoteDate && analysis.tradeDate && quoteDate !== analysis.tradeDate)
    return {level:'unknown',label:'分析待刷新',summary:`行情为${quoteDate}，分析仍截至${analysis.tradeDate}；不能用旧失效价判断当前风险。`};
  const invalidation = Number(analysis?.tradePlan?.invalidationPrice || stock?.tradePlan?.invalidationPrice);
  const contextRisks = analysis?.entryAssessment?.contextRisks || stock?.entryAssessment?.contextRisks || [];
  if(Number.isFinite(invalidation) && invalidation > 0 && metrics.currentPrice < invalidation){
    return {level:'high',label:'策略失效',summary:`现价低于失效价${yuan(invalidation)}，需独立复核持仓；与今日是否入选推荐无关。`};
  }
  if(contextRisks.length) return {level:'medium',label:'环境风险',summary:`${contextRisks.join('、')}；持仓按成本和原策略管理，不因今日未推荐直接卖出。`};
  if(metrics.floatingPct <= -8) return {level:'medium',label:'亏损预警',summary:'浮亏达到8%，请核对原始失效条件与仓位风险。'};
  if(!analysis?.tradeDate) return {level:'unknown',label:'待分析',summary:'尚无当前策略分析，不能用推荐缺席推导卖出结论。'};
  return {level:'low',label:'跟踪中',summary:'当前未触发已知失效条件，继续按原策略和持仓成本跟踪。'};
}

function simulatedTradePanel(s){
  const position = portfolioPosition(s.code);
  const metrics = portfolioMetrics(position);
  const isStar = /^68[89]\d{3}$/.test(String(s.code || ''));
  const trades = simulatedTrades.filter(trade => trade.code === s.code).slice(0, 5);
  const tradeRows = trades.length ? trades.map(trade => `<tr><td>${escapeHtml(trade.time)}</td><td class="${trade.side === '买入' ? 'up' : 'down'}">${escapeHtml(trade.side)}</td><td>${escapeHtml(trade.quantity)}股</td><td>${yuan(trade.price)}</td><td>${money(trade.amount)}</td><td class="${pctClass(trade.realizedPnl)}">${trade.side === '卖出' ? money(trade.realizedPnl) : '--'}</td></tr>`).join('') : '<tr><td colspan="6">暂无模拟成交</td></tr>';
  return `<section class="simulation-trade">
    <div class="simulation-title"><div><h3>模拟交易</h3><small>${isStar ? '科创板200股起、1股递增模拟成交，不含手续费' : '按100股整数手直接模拟成交，不含手续费'}</small></div><span class="simulation-holding">持仓 ${metrics.quantity} 股</span></div>
    <div class="simulation-position-grid">
      <div><span>成本价</span><b>${yuan(metrics.costPrice || null)}</b></div><div><span>当前市值</span><b>${money(metrics.marketValue)}</b></div>
      <div><span>持仓盈亏</span><b class="${pctClass(metrics.floatingPnl)}">${money(metrics.floatingPnl)} / ${formatPct(metrics.floatingPct)}</b></div>
      <div><span>已实现收益</span><b class="${pctClass(metrics.realizedPnl)}">${money(metrics.realizedPnl)}</b></div>
    </div>
    <div class="simulation-order">
      <label>成交价格<input data-sim-price="${escapeHtml(s.code)}" type="number" min="0.01" step="0.01" value="${Number(s.price || metrics.currentPrice || 0).toFixed(2)}" /></label>
      <label>买入金额<input data-sim-amount="${escapeHtml(s.code)}" type="number" min="0" step="100" value="10000" /></label>
      <label>卖出数量<input data-sim-sell-quantity="${escapeHtml(s.code)}" type="number" min="0" step="${isStar ? 1 : 100}" value="${metrics.quantity}" /></label>
      <button class="sim-buy" data-sim-trade="buy" data-sim-code="${escapeHtml(s.code)}">模拟买入</button>
      <button class="sim-sell" data-sim-trade="sell" data-sim-code="${escapeHtml(s.code)}" ${metrics.quantity ? '' : 'disabled'}>模拟卖出</button>
    </div>
    <div class="simulation-quick-sell"><span>快速卖出</span>${[['1/4',.25],['1/3',1/3],['1/2',.5],['全部',1]].map(([label, ratio]) => `<button class="small" data-sim-sell-ratio="${ratio}" data-sim-code="${escapeHtml(s.code)}" ${metrics.quantity ? '' : 'disabled'}>${label}</button>`).join('')}</div>
    <div class="simulation-history table-wrap"><table><thead><tr><th>时间</th><th>方向</th><th>数量</th><th>价格</th><th>金额</th><th>实现收益</th></tr></thead><tbody>${tradeRows}</tbody></table></div>
  </section>`;
}

function researchAccountPanel(s){
  if(!researchAccount){
    return `<section class="simulation-trade research-account-panel">
      <div class="simulation-title"><div><h3>研究模拟账户</h3><small>独立于原模拟持仓，显式计入费用并执行100股整手与T+1</small></div></div>
      <div class="simulation-order research-account-create"><label>初始资金<input data-research-initial-cash type="number" min="10000" step="10000" value="1000000" /></label><button class="primary" data-create-research-account>创建研究账户</button></div>
    </section>`;
  }
  const position = researchAccount.positions?.find(item => item.code === s.code);
  const currentPrice = Number(s.price || position?.currentPrice || position?.costPrice || 0);
  const marketValue = position ? currentPrice * Number(position.quantity || 0) : 0;
  const floatingPnl = position ? marketValue - Number(position.costValue || 0) : 0;
  const rules = researchAccount.rules || {};
  return `<section class="simulation-trade research-account-panel">
    <div class="simulation-title"><div><h3>研究模拟账户</h3><small>费用假设：佣金${formatPct(Number(rules.commissionRate || 0) * 100)}，最低${yuan(rules.minimumCommission)}；卖出印花税${formatPct(Number(rules.stampDutyRate || 0) * 100)}；T+1</small></div><span class="simulation-holding">持仓 ${Number(position?.quantity || 0)} 股</span></div>
    <div class="simulation-position-grid">
      <div><span>可用现金</span><b>${money(researchAccount.cash)}</b></div><div><span>账户权益</span><b>${money(researchAccount.equity ?? researchAccount.cash)}</b></div>
      <div><span>个股成本</span><b>${yuan(position?.costPrice)}</b></div><div><span>个股浮盈亏</span><b class="${pctClass(floatingPnl)}">${money(floatingPnl)}</b></div>
    </div>
    <div class="simulation-order research-order-actions"><button class="sim-buy" data-research-trade="buy" data-research-code="${s.code}">研究账户买入</button><button class="sim-sell" data-research-trade="sell" data-research-code="${s.code}" ${position?.quantity ? '' : 'disabled'}>研究账户卖出</button></div>
  </section>`;
}

async function createResearchAccountFromPanel(){
  const initialCash = Number(document.querySelector('[data-research-initial-cash]')?.value);
  try{
    const result = await window.stockApi?.createResearchAccount?.({initialCash});
    if(!result?.ok) throw new Error(result?.error || '创建失败');
    researchAccount = result.account;
    notify(`研究模拟账户已创建，初始资金${money(initialCash)}`, 'success');
    renderStocks();
  }catch(error){
    notify(`研究模拟账户创建失败：${error.message || error}`, 'error');
  }
}

async function executeResearchTrade(code, side){
  const stock = findStockByCode(code);
  const price = Number(document.querySelector(`[data-sim-price="${code}"]`)?.value ?? stock?.price);
  const amount = Number(document.querySelector(`[data-sim-amount="${code}"]`)?.value);
  const rawSellInput = Number(document.querySelector(`[data-sim-sell-quantity="${code}"]`)?.value);
  const researchPosition = researchAccount?.positions?.find(item => item.code === code);
  const sellQuantity = Number.isFinite(rawSellInput) && rawSellInput > 0
    ? rawSellInput
    : Number(researchPosition?.availableQuantity ?? researchPosition?.quantity ?? 0);
  const isStarBoard = /^68[89]\d{3}$/.test(String(code || ''));
  const minLot = isStarBoard ? 200 : 100;
  let quantity = 0;
  if(side === 'buy'){
    const rawShares = price > 0 ? amount / price : 0;
    quantity = isStarBoard ? (rawShares >= 200 ? Math.floor(rawShares) : 0) : Math.floor(rawShares / 100) * 100;
  }else{
    const held = Number(researchPosition?.availableQuantity ?? researchPosition?.quantity ?? 0);
    if(held > 0 && (sellQuantity >= held || held < minLot)) quantity = Math.min(Math.floor(sellQuantity), held);
    else quantity = isStarBoard ? (sellQuantity >= 200 ? Math.floor(sellQuantity) : 0) : Math.floor(sellQuantity / 100) * 100;
  }
  if(!stock || !(price > 0) || !(quantity > 0)){
    notify('研究模拟委托失败：请检查价格、金额或数量', 'error');
    return;
  }
  try{
    const result = await window.stockApi?.executeResearchOrder?.({
      side, code, name:stock.name, industry:reliableIndustry(stock.sector) || '行业待确认', price, quantity,
      tradeDate:stock.tradeDate || localTradeDate(), analysisId:stock.analysisId || stock.strategyDecision?.analysisId || ''
    });
    researchAccount = result?.account || researchAccount;
    if(!result?.ok) throw new Error(result?.reason || result?.error || '委托被拒绝');
    await loadResearchAccount(true);
    notify(`研究账户${side === 'buy' ? '买入' : '卖出'}成交：${stock.name} ${quantity}股`, 'success');
    renderStocks();
  }catch(error){
    notify(`研究模拟委托失败：${error.message || error}`, 'error');
  }
}

async function loadResearchAccount(mark=false){
  try{
    const loaded = await window.stockApi?.loadResearchAccount?.();
    researchAccount = loaded?.value || null;
    if(mark && researchAccount?.positions?.length && window.stockApi?.fetchQuotes){
      const codes = researchAccount.positions.map(item => item.code);
      const quoteResult = parseQuoteResponse(await window.stockApi.fetchQuotes(codes));
      const marked = await window.stockApi?.markResearchAccount?.({quotes:quoteResult.quotes, tradeDate:quoteResult.quotes.map(item => item.tradeDate).filter(Boolean).sort().at(-1) || localTradeDate()});
      if(marked?.ok) researchAccount = marked.account;
    }
  }catch(error){
    addLog('error', `研究模拟账户读取失败：${error.message || error}`);
  }
  return researchAccount;
}

function executeSimulatedTrade(code, side, options={}){
  if(!['buy','sell'].includes(side)){
    if(!options.quiet) notify('模拟交易失败：交易方向无效', 'error');
    return false;
  }
  const timing = TradeTime.executionWindow(Date.now());
  if(!timing.tradable){
    if(!options.quiet) notify(`模拟交易失败：${timing.label}，仅支持交易日9:30-11:30、13:00-15:00成交`, 'error');
    return false;
  }
  const stock = findStockByCode(code);
  const price = Number(options.price ?? document.querySelector(`[data-sim-price="${code}"]`)?.value ?? stock?.price);
  const requestedAmount = Number(options.amount ?? document.querySelector(`[data-sim-amount="${code}"]`)?.value);
  const requestedQuantity = Number(options.quantity ?? document.querySelector(`[data-sim-sell-quantity="${code}"]`)?.value);
  if(!stock || !Number.isFinite(price) || price <= 0){
    if(!options.quiet) notify('模拟交易失败：请输入有效成交价格', 'error');
    return false;
  }
  let position = portfolioPosition(code);
  const heldQuantity = Number(position?.quantity ?? 0);
  const heldCost = Number(position?.costPrice ?? 0);
  if(!Number.isSafeInteger(heldQuantity) || heldQuantity < 0 || !Number.isFinite(heldCost) || heldCost < 0){
    if(!options.quiet) notify('模拟交易失败：持仓数据异常，请核对持仓', 'error');
    return false;
  }
  const isStarBoard = /^68[89]\d{3}$/.test(String(code || ''));
  const minBoardLot = isStarBoard ? 200 : 100;
  // Legacy positions without acquisition lots stay locked only on their known update day.
  const buyLocks = Array.isArray(position?.buyLocks)
    ? position.buyLocks
    : (heldQuantity && position?.updatedAt
      ? [{tradeDate:TradeTime.clock(position.updatedAt).date,quantity:heldQuantity}].filter(lot => lot.tradeDate)
      : []);
  const lockedQuantity = buyLocks.filter(lot => !lot.tradeDate || lot.tradeDate >= timing.date)
    .reduce((sum,lot) => sum + Number(lot.quantity || 0),0);
  const sellableQuantity = Math.max(0, heldQuantity - lockedQuantity);
  let quantity = 0;
  if(side === 'sell'){
    const held = Math.max(0, Number(position?.quantity) || 0);
    if(!held){ if(!options.quiet) notify('模拟卖出失败：当前没有持仓', 'error'); return false; }
    if(!Number.isFinite(requestedQuantity) || requestedQuantity <= 0){ if(!options.quiet) notify('模拟卖出失败：请输入有效卖出数量', 'error'); return false; }
    if(requestedQuantity >= held || held < minBoardLot){
      quantity = held;
    }else if(isStarBoard && sellableQuantity > 0 && sellableQuantity < 200 && Math.floor(requestedQuantity) === sellableQuantity){
      quantity = sellableQuantity;
    }else{
      quantity = isStarBoard ? Math.min(Math.floor(requestedQuantity), held) : Math.min(Math.floor(requestedQuantity / 100) * 100, held);
    }
  }else{
    if(!Number.isFinite(requestedAmount) || requestedAmount <= 0){ if(!options.quiet) notify('模拟买入失败：请输入有效买入金额', 'error'); return false; }
    quantity = isStarBoard ? Math.floor(requestedAmount / price) : Math.floor(requestedAmount / price / 100) * 100;
  }
  const allowOddLotSell = side === 'sell' && quantity >= 1 && (quantity === heldQuantity || quantity === sellableQuantity);
  const amount = quantity * price;
  if(!Number.isSafeInteger(quantity) || (!allowOddLotSell && quantity < minBoardLot) || !Number.isFinite(amount)
    || !Number.isSafeInteger(heldQuantity + quantity) || !Number.isFinite(heldQuantity * heldCost + amount)){
    if(!options.quiet) notify(`模拟交易失败：数量不足${minBoardLot}股或金额超出有效范围`, 'error');
    return false;
  }
  if(side === 'sell' && quantity > sellableQuantity){
    if(!options.quiet) notify(`T+1：当前可卖${sellableQuantity}股，当日新买仓位不能卖出`, 'error');
    return false;
  }

  if(!position){
    position = {code, name:stock.name, sector:stock.sector, quantity:0, costPrice:0, realizedPnl:0, lastPrice:Number(stock.price) || price, changePct:stock.changePct, source:stock.source, stock:{...stock}};
    portfolio.push(position);
  }
  position.quantity = heldQuantity;
  position.costPrice = heldCost;
  position.buyLocks = buyLocks.filter(lot=>!lot.tradeDate || lot.tradeDate >= timing.date);
  let realizedPnl = 0;
  if(side === 'buy'){
    const oldCost = position.quantity * position.costPrice;
    position.quantity += quantity;
    position.costPrice = (oldCost + amount) / position.quantity;
    position.buyLocks.push({tradeDate:timing.date,quantity});
  }else{
    realizedPnl = (price - position.costPrice) * quantity;
    position.quantity -= quantity;
    position.realizedPnl = (Number(position.realizedPnl) || 0) + realizedPnl;
    if(!position.quantity) position.costPrice = 0;
  }
  position.name = stock.name;
  position.sector = stock.sector;
  position.lastPrice = Number(stock.price) || position.lastPrice || price;
  position.changePct = stock.changePct;
  position.source = stock.source;
  position.stock = {...position.stock, ...stock};
  position.updatedAt = new Date().toISOString();
  simulatedTrades.unshift({id:`${Date.now()}-${code}`, time:nowText(), tradeDate:timing.date, earliestSellDate:side === 'buy' ? timing.sellDate : null, side:side === 'buy' ? '买入' : '卖出', code, name:stock.name, price, quantity, amount, realizedPnl,
    entrySnapshot:side === 'buy' ? { capturedAt:new Date().toISOString(), signal:stock.marketSignal || stock.signal || stock.type,
      modelVersion:stock.recommendationModelVersion || '', technicalScore:stock.technicalScore ?? null,
      signalScore:stock.signalScore ?? null, scoreCard:stock.scoreCard ? JSON.parse(JSON.stringify(stock.scoreCard)) : null,
      context:stock.recommendationContext ? JSON.parse(JSON.stringify(stock.recommendationContext)) : null,
      labels:typeof labels === 'undefined' ? [] : labels.filter(label => label.stocks?.some(item => item.code === code)).map(label => label.name) } : null });
  saveState({successMessage:options.quiet ? '' : `模拟${side === 'buy' ? '买入' : '卖出'}成功：${stock.name} ${quantity}股，成交金额${money(amount)}`});
  addLog('action', `模拟${side === 'buy' ? '买入' : '卖出'}成交`, {code, name:stock.name, price, quantity, amount, realizedPnl});
  if(options.render !== false) renderStocks();
  return true;
}
function updateStatusByQuote(s){
  if(s.marketSignal) return s.newsLabel || s.focus || '消息中性';
  const historyResult = detailHistoryCache.get(s.code);
  const analysis = historyResult?.analysis;
  if(!analysis) return s.status === '已突破' ? '待分析' : (s.status || '待分析');
  const price = Number(s.price ?? historyResult?.history?.at(-1)?.close);
  const breakout = Number(analysis.breakoutPrice);
  const score = Number(analysis.score);
  if(!Number.isFinite(price) || !Number.isFinite(breakout) || !Number.isFinite(score)) return '待分析';

  const trendUp = price >= Number(analysis.ma20) && Number(analysis.ma5) >= Number(analysis.ma10);
  const breakoutDistance = (price / breakout - 1) * 100;
  const volumeRatio = Number(analysis.volumeRatio);
  if(volumeRatio > 4) return '爆量观察';
  const confirmed = breakoutDistance >= .3 && breakoutDistance <= 12
    && score >= 65 && trendUp && Number(analysis.return5) >= -1 && volumeRatio >= 1.5 && volumeRatio <= 4;
  if(confirmed) return analysis.observationPhase?.phase === 'closed' ? '已突破' : '盘中突破，等待收盘确认';
  if(score < 45 || price < Number(analysis.ma30) && Number(analysis.ma5) < Number(analysis.ma10)) return '趋势偏弱';
  if(breakoutDistance > 12 && score >= 60 && trendUp) return '突破后运行';
  if(breakoutDistance >= -5 && breakoutDistance < .3 && score >= 55 && price >= Number(analysis.ma20)) return '待突破';
  if(Number(analysis.return5) <= -4 || price < Number(analysis.ma20)) return '调整中';
  return '等待确认';
}

function applyAnalysisClassification(code){
  const historyResult = detailHistoryCache.get(code);
  const analysis = historyResult?.analysis;
  if(!analysis) return;
  const update = stock => stock.code === code ? {
    ...stock,
    technicalScore: analysis.score,
    dragonCore: analysis.dragonCore,
    score: Number.isFinite(Number(stock.signalScore)) ? Number(stock.signalScore) : analysis.score,
    canslim: historyResult?.investmentAnalysis?.canslim || stock.canslim,
    holdingProfile: analysis.holdingProfile || historyResult?.investmentAnalysis?.holdingProfile || stock.holdingProfile,
    holdingPeriod: stockHoldingPeriod(stock, historyResult),
    abnormalMovement: analysis.abnormalMovement || historyResult?.investmentAnalysis?.abnormalMovement || (typeof resolveStockAbnormalMovement === 'function' ? resolveStockAbnormalMovement(stock, historyResult) : stock.abnormalMovement),
    moduleLeaderProfile: analysis.moduleLeaderProfile || historyResult?.investmentAnalysis?.moduleLeaderProfile || stock.moduleLeaderProfile,
    status: updateStatusByQuote(stock),
    focus: stock.marketSignal && stock.newsLabel ? stock.newsLabel : analysis.score >= 72 ? '重点关注' : analysis.score >= 55 ? '趋势关注' : '观察关注'
  } : stock;
  stocks = stocks.map(update);
  labels = labels.map(label => ({...label, stocks:label.stocks.map(update)}));
  if(typeof favoriteIndexes !== 'undefined') favoriteIndexes.cache = null;

  if(currentViewSource !== 'generated') return;
  const leaders = new Set();
  Object.values(stocks.reduce((groups, stock) => {
    (groups[stock.sector] ||= []).push(stock);
    return groups;
  }, {})).forEach(group => {
    if(group.length < 3) return;
    const ranked = [...group].filter(stock => Number(stock.totalMarketCap || stock.amount) > 0)
      .sort((a, b) => Number(b.totalMarketCap || b.amount) - Number(a.totalMarketCap || a.amount));
    if(ranked[0]) leaders.add(ranked[0].code);
  });
  stocks = stocks.map(stock => ({
    ...stock,
    type: leaders.has(stock.code) ? '龙头' : Number(stock.relevanceScore) >= 100 ? '核心候选' : '产业链候选'
  }));
  const byCode = new Map(stocks.map(stock => [stock.code, stock]));
  labels = labels.map(label => ({...label, stocks:label.stocks.map(stock => byCode.has(stock.code) ? {...stock, type:byCode.get(stock.code).type} : stock)}));
}

function filteredStocks(){
  const q = $('searchInput').value.trim();
  if(!q) return stocks;
  return stocks.filter(s => [s.name,s.code,s.sector,s.type,s.status,s.focus].some(x => String(x).includes(q)));
}

function defaultStockFromSearch(item){
  const relation = String(item.relationEvidence || item.relation || '').trim();
  return {
    ...item,
    sector: item.sector || '线上搜索',
    name: cleanDisplayName(item.name),
    code: item.code,
    type: relation ? '产业链候选' : '待观察',
    status: '待刷新',
    focus: relation ? '关系待核验' : '搜索添加',
    price: null,
    changePct: null,
    reason: relation
      ? `${relation}。需结合公司公告核验具体项目关系。`
      : '通过线上股票搜索添加，需结合基本面和行情进一步确认。',
    news: '等待刷新实际行情。'
  };
}

function cleanDisplayName(name){
  return String(name || '').replace(/[^\u4e00-\u9fa5A-Za-z0-9*ＳＴST.-]/g, '').trim();
}

function labelNamesForStock(code){
  return favoriteIndexes().namesByCode.get(code) || [];
}

function stockLabelHtml(s){
  const names = labelNamesForStock(s.code);
  const buttonText = names.length ? '编辑标签' : '添加到标签';
  const labelHtml = names.length ? names.map(name => `<span class="label-pill">${escapeHtml(name)}</span>`).join('') : '<span>未加入标签</span>';
  return `<div class="stock-labels">${labelHtml}<button class="small" data-edit-stock-labels="${s.code}">${buttonText}</button></div>`;
}

function stockAnalysisScore(s){
  if(s.signalScore !== null && s.signalScore !== '' && Number.isFinite(Number(s.signalScore))) return Number(s.signalScore);
  return Number.isFinite(Number(s.score)) ? Number(s.score) : (detailHistoryCache.get(s.code)?.analysis?.score ?? null);
}

function stockCanslimScore(s){
  const saved = s?.canslim?.score;
  if(saved !== null && saved !== '' && Number.isFinite(Number(saved))) return Math.round(Number(saved));
  const analyzed = detailHistoryCache.get(s.code)?.investmentAnalysis?.canslim?.score;
  return analyzed !== null && analyzed !== '' && Number.isFinite(Number(analyzed)) ? Math.round(Number(analyzed)) : null;
}

function scoreBadge(s){
  const score = stockAnalysisScore(s);
  return `${s.pinned ? '<span class="badge pinned-badge">置顶</span>' : ''}<span class="badge score-badge">评分 ${score == null ? '待分析' : escapeHtml(score)}</span>`;
}

function favoriteChangePct(s){
  const base = Number(s.favoriteBasePrice);
  const price = Number(s.price);
  return Number.isFinite(base) && base > 0 && Number.isFinite(price) && price > 0 ? (price / base - 1) * 100 : null;
}

function stockCard(s, compact=false, showCheck=true){
  const checkHtml = showCheck ? `<input class="check stock-check" data-code="${s.code}" type="checkbox" ${checked(s.code)} />` : '';
  const labelHtml = compact ? '' : stockLabelHtml(s);
  const boardBadge = typeof stockBoardBadgeHtml === 'function' ? stockBoardBadgeHtml(s.code) : '';
  const cachedHistory = detailHistoryCache.get(s.code);
  const abnormalBadge = typeof stockAbnormalBadgeHtml === 'function' ? stockAbnormalBadgeHtml(s, cachedHistory) : '';
  const holdingPeriod = stockHoldingPeriod(s, cachedHistory);
  if(compact){
    const score = stockAnalysisScore(s);
    const canslimScore = stockCanslimScore(s);
    const cumulativeChange = favoriteChangePct(s);
    const overdue = typeof isShortHorizonOverdue === 'function'
      ? isShortHorizonOverdue(s, holdingPeriod, cumulativeChange, cachedHistory)
      : {overdue:false};
    return `<article class="stock-card compact-card label-stock-card ${s.pinned ? 'pinned-stock-card' : ''}" data-detail-code="${s.code}">
      <div class="stock-top">
        <div class="compact-stock-main">
          <div class="stock-title">${checkHtml}<h3>${escapeHtml(s.name)}</h3><span class="code">${s.code}</span>${boardBadge}${abnormalBadge}</div>
        </div>
        <div class="price">${yuan(s.price)}</div>
      </div>
      <div class="compact-returns"><span class="compact-rating-group"><span class="compact-rating">评分 ${score == null ? '--' : escapeHtml(score)}</span><span class="compact-rating">CAN ${canslimScore == null ? '--' : escapeHtml(canslimScore)}</span></span><span class="compact-change-group"><span class="${cumulativeChange == null ? 'neutral' : pctClass(cumulativeChange)}" title="从加入当前标签时开始计算">累 ${formatPct(cumulativeChange)}</span><span class="${pctClass(s.changePct)}">今 ${formatPct(s.changePct)}</span></span></div>
      <div class="compact-score">${s.pinned ? '<span class="compact-pinned">置顶</span>' : ''}${holdingPeriod ? `<span class="compact-state ${horizonBadgeTone(holdingPeriod)} holding-period-tag">${escapeHtml(holdingPeriod)}</span>` : ''}${overdue.overdue ? `<span class="compact-state b-red short-overdue-tag" title="${escapeHtml(overdue.reason)}">短线超期</span>` : ''}${stockTagsHtml(s, 'compact-state')}</div>
    </article>`;
  }
  return `<article class="stock-card ${compact ? 'compact-card label-stock-card' : ''}" data-detail-code="${s.code}">
    <div class="stock-top">
      <div>
        <div class="stock-title">
          ${checkHtml}
          <h3>${escapeHtml(s.name)}</h3><span class="code">${s.code}</span>${boardBadge}${abnormalBadge}
        </div>
        <div class="sector-line">${escapeHtml(s.sector)}</div>
      </div>
      <div class="price">${yuan(s.price)}<div class="pct ${pctClass(s.changePct)}">${formatPct(s.changePct)}</div></div>
    </div>
    <div class="badges">${holdingPeriod ? `<span class="badge ${horizonBadgeTone(holdingPeriod)}">${escapeHtml(holdingPeriod)}</span>` : ''}${stockTagsHtml(s)}${scoreBadge(s)}</div>
    <p><b>原因：</b>${escapeHtml(s.reason)}</p><p><b>最新情况：</b>${escapeHtml(s.news || '--')}</p>
    ${labelHtml}
  </article>`;
}

function tableRow(s){
  const names = labelNamesForStock(s.code);
  const labelText = names.length ? names.map(escapeHtml).join('、') : '未加入标签';
  const buttonText = names.length ? '编辑' : '添加';
  const score = stockAnalysisScore(s);
  const boardBadge = typeof stockBoardBadgeHtml === 'function' ? stockBoardBadgeHtml(s.code) : '';
  const abnormalBadge = typeof stockAbnormalBadgeHtml === 'function' ? stockAbnormalBadgeHtml(s, detailHistoryCache.get(s.code)) : '';
  return `<tr data-detail-code="${s.code}"><td><input class="stock-check" data-code="${s.code}" type="checkbox" ${checked(s.code)} /></td><td><b>${escapeHtml(s.name)}</b>${boardBadge}${abnormalBadge}</td><td>${s.code}</td><td>${escapeHtml(s.type)}</td><td>${escapeHtml(s.status)}</td><td>${score ?? '待分析'}</td><td>${yuan(s.price)}</td><td class="${pctClass(s.changePct)}"><b>${formatPct(s.changePct)}</b></td><td>${labelText}<br><button class="small" data-edit-stock-labels="${s.code}">${buttonText}</button></td><td class="reason">${escapeHtml(s.reason)}</td></tr>`;
}

function renderLiveNewsView(){
  const totalPages = Math.max(1, Math.ceil(liveNewsItems.length / LIVE_NEWS_PAGE_SIZE));
  liveNewsPage = Math.max(0, Math.min(liveNewsPage, totalPages - 1));
  const start = liveNewsPage * LIVE_NEWS_PAGE_SIZE;
  const rows = liveNewsItems.slice(start, start + LIVE_NEWS_PAGE_SIZE).map((item, index) => {
    const absoluteIndex = start + index;
    return `<button class="live-news-row" data-live-news-index="${absoluteIndex}">
      <span class="live-news-title">${escapeHtml(item.title || item.summary || '--')}</span>
      <span class="live-news-row-meta"><b>${escapeHtml(item.source || '--')}</b><small>${escapeHtml(item.publishedAt || '--')}</small></span>
    </button>`;
  }).join('');
  const fetchedAt = liveNewsMeta?.fetchedAt ? new Date(liveNewsMeta.fetchedAt).toLocaleString('zh-CN', {hour12:false}) : '--';
  const status = liveNewsRefreshing ? '刷新中' : liveNewsMeta?.stale ? '缓存' : liveNewsItems.length ? '实时' : '待刷新';
  return `<section class="portfolio-view live-news-view">
    <div class="portfolio-head"><div><h2>24小时实时新闻</h2><p>展示金十、财经滚动等公开来源的最新市场消息</p></div><div class="portfolio-head-actions"><button class="small" data-live-news-refresh>${liveNewsRefreshing ? '刷新中' : '刷新'}</button><span>${liveNewsItems.length} 条</span></div></div>
    <div class="portfolio-summary live-news-summary">
      <div><span>新闻数量</span><b>${liveNewsItems.length}</b></div><div><span>当前页</span><b>${liveNewsPage + 1}/${totalPages}</b></div>
      <div><span>状态</span><b>${escapeHtml(status)}</b></div><div><span>更新时间</span><b>${escapeHtml(fetchedAt)}</b></div>
    </div>
    <div class="portfolio-batch-toolbar live-news-toolbar"><button class="small" data-live-news-page="prev" ${liveNewsPage <= 0 ? 'disabled' : ''}>上一页</button><button class="small" data-live-news-page="next" ${liveNewsPage >= totalPages - 1 ? 'disabled' : ''}>下一页</button><span>${escapeHtml(liveNewsMeta?.source || '等待获取来源')}</span></div>
    ${rows ? `<div class="live-news-list">${rows}</div>` : `<div class="portfolio-empty">${liveNewsRefreshing ? '正在获取实时新闻...' : '暂无实时新闻，点击刷新重试。'}</div>`}
    ${liveNewsMeta?.errors?.length ? `<div class="note inline-note">部分来源暂不可用，当前数据已由备用来源提供：${escapeHtml(liveNewsMeta.errors.join('；'))}</div>` : ''}
  </section>`;
}

function bindLiveNewsInteractions(root){
  root.querySelector('[data-live-news-refresh]')?.addEventListener('click', () => refreshLiveNews(true));
  root.querySelectorAll('[data-live-news-page]').forEach(button => {
    button.onclick = () => {
      liveNewsPage += button.dataset.liveNewsPage === 'next' ? 1 : -1;
      renderStocks();
    };
  });
  root.querySelectorAll('[data-live-news-index]').forEach(row => {
    row.onclick = () => openLiveNewsModal(Number(row.dataset.liveNewsIndex));
  });
}

function openLiveNewsModal(index){
  const item = liveNewsItems[index];
  if(!item) return;
  $('liveNewsModalTitle').textContent = item.title || '实时新闻详情';
  $('liveNewsModalMeta').textContent = [item.source, item.publishedAt].filter(Boolean).join(' · ');
  $('liveNewsModalContent').textContent = item.summary || item.title || '暂无完整内容';
  const link = safeHttpUrl(item.link);
  const openButton = $('openLiveNewsOriginal');
  openButton.classList.toggle('hidden', !link);
  openButton.dataset.liveNewsLink = link;
  $('liveNewsModal').classList.remove('hidden');
}

function closeLiveNewsModal(){
  $('liveNewsModal')?.classList.add('hidden');
}

async function refreshLiveNews(force=true){
  if(liveNewsRefreshing || !window.stockApi?.fetchLiveNews) return;
  liveNewsRefreshing = true;
  renderStocks();
  try{
    const result = await window.stockApi.fetchLiveNews({force, limit:24});
    liveNewsItems = result.news || [];
    liveNewsMeta = result;
    liveNewsPage = 0;
    const unavailableSources = result.errors?.length || 0;
    notify(unavailableSources
      ? `实时新闻已更新 ${liveNewsItems.length} 条，${unavailableSources} 个来源暂不可用，已自动切换备用来源`
      : `实时新闻已更新 ${liveNewsItems.length} 条`, unavailableSources ? 'info' : 'success');
  }catch(err){
    liveNewsMeta = {news:liveNewsItems, errors:[err.message || String(err)], fetchedAt:new Date().toISOString(), source:liveNewsMeta?.source || '', stale:true};
    notify(`实时新闻刷新失败：${err.message || err}`, 'error');
  }finally{
    liveNewsRefreshing = false;
    renderStocks();
  }
}

async function openLiveNewsView(){
  cancelPendingSearch();
  currentViewSource = 'liveNews';
  activeDetailCode = null;
  stocks = [];
  selected.clear();
  onlineSearchResults = [];
  searchStatus = '';
  $('searchInput').value = '';
  $('addPanel')?.classList.add('hidden');
  closeStockLabelPanel();
  renderStocks();
  await refreshLiveNews(true);
}

function researchPortfolioHtml(){
  if(!researchAccount){
    return `<div class="portfolio-trades research-account-summary"><h3>研究模拟账户</h3><div class="simulation-order research-account-create"><label>初始资金<input data-research-initial-cash type="number" min="10000" step="10000" value="1000000" /></label><button class="primary" data-create-research-account>创建研究账户</button></div></div>`;
  }
  const positions = researchAccount.positions || [];
  const rows = positions.map(position => {
    const giveback=Number(position.peakObservedPrice) > 0 && Number(position.currentPrice) > 0
      ? (Number(position.currentPrice)/Number(position.peakObservedPrice)-1)*100 : null;
    return `<tr data-detail-code="${escapeHtml(position.code)}"><td><b>${escapeHtml(position.name)}</b>${stockBoardBadgeHtml(position.code)}<small>${escapeHtml(position.code)}</small></td><td>${escapeHtml(position.industry || '行业待确认')}</td><td>${escapeHtml(position.quantity)}股 / 可卖${escapeHtml(position.availableQuantity ?? '--')}股</td><td>${yuan(position.currentPrice)} / ${yuan(position.costPrice)}</td><td>${money(position.marketValue)}</td><td class="${pctClass(Number(position.marketValue || 0) - Number(position.costValue || 0))}">${money(Number(position.marketValue || 0) - Number(position.costValue || 0))}</td><td class="${pctClass(giveback)}">${giveback === null ? '待跟踪' : formatPct(giveback)}</td></tr>`;
  }).join('');
  const concentration = researchAccount.concentration?.byIndustry || [];
  return `<div class="portfolio-trades research-account-summary"><div class="simulation-title"><div><h3>研究模拟账户</h3><small>独立费用、T+1和成交拒绝记录；不改写原模拟持仓</small></div><span class="simulation-holding">${positions.length} 只持仓</span></div>
    <div class="portfolio-summary"><div><span>初始资金</span><b>${money(researchAccount.initialCash)}</b></div><div><span>可用现金</span><b>${money(researchAccount.cash)}</b></div><div><span>持仓市值</span><b>${money(researchAccount.marketValue)}</b></div><div><span>账户权益</span><b>${money(researchAccount.equity ?? researchAccount.cash)}</b></div><div><span>已实现收益</span><b class="${pctClass(researchAccount.realizedPnl)}">${money(researchAccount.realizedPnl)}</b></div></div>
    ${concentration.length ? `<div class="portfolio-concentration"><b>研究账户行业集中度</b>${concentration.slice(0,5).map(item => `<span>${escapeHtml(item.industry)} ${(item.weight * 100).toFixed(1)}%</span>`).join('')}</div>` : ''}
    ${rows ? `<div class="table-wrap"><table><thead><tr><th>股票</th><th>行业</th><th>持仓 / 可卖</th><th>现价 / 成本</th><th>市值</th><th>浮盈亏</th><th>跟踪后高点回吐</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<div class="portfolio-empty">研究账户暂无持仓，可从个股详情执行研究买入。</div>'}
  </div>`;
}

function renderPortfolioView(){
  const holdings = portfolio.filter(position => Number(position.quantity) > 0);
  const holdingMetrics = holdings.map(position => ({position, stock:portfolioStock(position), metrics:portfolioMetrics(position)}));
  const missingQuotes = holdingMetrics.filter(item => item.metrics.currentPrice === null).length;
  const costValue = holdingMetrics.reduce((sum, item) => sum + item.metrics.costValue, 0);
  const marketValue = missingQuotes === holdings.length && holdings.length ? null : holdingMetrics.reduce((sum, item) => sum + (item.metrics.marketValue || 0), 0);
  const floatingPnl = marketValue === null ? null : holdingMetrics.reduce((sum, item) => sum + (item.metrics.floatingPnl || 0), 0);
  const realizedPnl = portfolio.reduce((sum, position) => sum + (Number(position.realizedPnl) || 0), 0);
  const totalPnl = floatingPnl === null ? null : floatingPnl + realizedPnl;
  const concentration = portfolioIndustryConcentration(holdings);
  const allSelected = holdings.length > 0 && holdings.every(position => selected.has(position.code));
  const rows = holdingMetrics.map(({position, stock, metrics}) => {
    const risk = portfolioRiskAssessment(position, stock, detailHistoryCache.get(stock.code));
    return `<tr data-detail-code="${escapeHtml(stock.code)}" data-portfolio-code="${escapeHtml(stock.code)}">
    <td><input type="checkbox" data-portfolio-choice="${escapeHtml(stock.code)}" ${selected.has(stock.code) ? 'checked' : ''} /></td><td><b>${escapeHtml(stock.name)}</b>${stockBoardBadgeHtml(stock.code)}<small>${escapeHtml(stock.code)}</small></td>
    <td>${metrics.quantity}股</td><td>${yuan(metrics.currentPrice)} / ${yuan(metrics.costPrice)}</td>
    <td>${money(metrics.marketValue)}</td><td class="${pctClass(metrics.floatingPnl)}"><b>${money(metrics.floatingPnl)}</b><small>${formatPct(metrics.floatingPct)}</small></td>
    <td class="${pctClass(metrics.realizedPnl)}">${money(metrics.realizedPnl)}</td><td class="${pctClass(metrics.totalPnl)}"><b>${money(metrics.totalPnl)}</b></td>
    <td><b>${escapeHtml(risk.label)}</b><small>${escapeHtml(risk.summary)}</small></td>
  </tr>`;
  }).join('');
  const trades = simulatedTrades.slice(0, 20).map(trade => `<tr><td>${escapeHtml(trade.time)}</td><td>${escapeHtml(trade.name)}${stockBoardBadgeHtml(trade.code)}<small>${escapeHtml(trade.code)}</small></td><td class="${trade.side === '买入' ? 'up' : 'down'}">${escapeHtml(trade.side)}</td><td>${escapeHtml(trade.quantity)}股</td><td>${yuan(trade.price)}</td><td>${money(trade.amount)}</td><td class="${pctClass(trade.realizedPnl)}">${trade.side === '卖出' ? money(trade.realizedPnl) : '--'}</td></tr>`).join('');
  return `<section class="portfolio-view">
    <div class="portfolio-head"><div><h2>模拟持仓</h2><p>行情刷新后，持仓市值和浮动盈亏会按最新价格更新</p></div><div class="portfolio-head-actions"><button class="small" data-portfolio-refresh>刷新</button><span>${holdings.length} 只持仓</span></div></div>
    <div class="portfolio-summary">
      <div><span>持仓成本</span><b>${money(costValue)}</b></div><div><span>${missingQuotes ? '已估值市值' : '当前市值'}</span><b>${money(marketValue)}</b></div>
      <div><span>${missingQuotes ? '已估值盈亏' : '持仓盈亏'}</span><b class="${pctClass(floatingPnl)}">${money(floatingPnl)}</b></div><div><span>已实现收益</span><b class="${pctClass(realizedPnl)}">${money(realizedPnl)}</b></div>
      <div><span>${missingQuotes ? '已知累计收益' : '累计收益'}</span><b class="${pctClass(totalPnl)}">${money(totalPnl)}</b></div>
    </div>
    ${missingQuotes ? `<p>缺少 ${missingQuotes} 只持仓的有效现价；合计仅含已估值持仓，不代表完整账户盈亏。</p>` : ''}
    ${concentration.length ? `<div class="portfolio-concentration"><b>模拟持仓行业集中度</b>${concentration.slice(0,5).map(item => `<span>${escapeHtml(item.industry)} ${(item.weight * 100).toFixed(1)}%</span>`).join('')}</div>` : ''}
    ${rows ? `<div class="portfolio-batch-toolbar"><button class="small" data-portfolio-toggle>${allSelected ? '取消全选' : '全选'}</button><span>已选 ${holdings.filter(position => selected.has(position.code)).length} 只</span><label>每只买入金额<input data-portfolio-buy-amount type="number" min="100" step="100" value="10000" /></label><button class="sim-buy" data-portfolio-batch="buy">批量买入</button><label>卖出比例<select data-portfolio-sell-ratio><option value="0.25">1/4</option><option value="0.3333333333">1/3</option><option value="0.5">1/2</option><option value="1" selected>全部</option></select></label><button class="sim-sell" data-portfolio-batch="sell">批量卖出</button></div><div class="table-wrap"><table class="portfolio-table"><thead><tr><th>选</th><th>股票</th><th>持仓数量</th><th>现价 / 成本</th><th>市值</th><th>持仓盈亏</th><th>已实现</th><th>累计收益</th><th>持仓风险</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<div class="portfolio-empty">暂无模拟持仓，可在个股详情中设置价格和金额后模拟买入。</div>'}
    <div class="portfolio-trades"><h3>最近模拟成交</h3>${trades ? `<div class="table-wrap"><table><thead><tr><th>时间</th><th>股票</th><th>方向</th><th>数量</th><th>价格</th><th>金额</th><th>实现收益</th></tr></thead><tbody>${trades}</tbody></table></div>` : '<div class="portfolio-empty">暂无模拟成交记录</div>'}</div>
    ${researchPortfolioHtml()}
  </section>`;
}

function bindPortfolioInteractions(root){
  root.querySelectorAll('[data-portfolio-choice]').forEach(choice => {
    choice.onclick = event => event.stopPropagation();
    choice.onchange = () => {
      choice.checked ? selected.add(choice.dataset.portfolioChoice) : selected.delete(choice.dataset.portfolioChoice);
      renderStocks();
    };
  });
  root.querySelector('[data-portfolio-toggle]')?.addEventListener('click', () => {
    const holdings = portfolio.filter(position => Number(position.quantity) > 0);
    const allSelected = holdings.length > 0 && holdings.every(position => selected.has(position.code));
    holdings.forEach(position => allSelected ? selected.delete(position.code) : selected.add(position.code));
    renderStocks();
  });
  root.querySelector('[data-portfolio-refresh]')?.addEventListener('click', refreshPortfolioHoldings);
  root.querySelector('[data-create-research-account]')?.addEventListener('click', createResearchAccountFromPanel);
  root.querySelectorAll('[data-portfolio-batch]').forEach(button => button.onclick = () => executePortfolioBatch(button.dataset.portfolioBatch));
}

function executePortfolioBatch(side){
  const targets = portfolio.filter(position => Number(position.quantity) > 0 && selected.has(position.code));
  if(!targets.length){ notify(`请先选择需要批量${side === 'buy' ? '买入' : '卖出'}的持仓`, 'warn'); return; }
  const amount = Number(document.querySelector('[data-portfolio-buy-amount]')?.value);
  const ratio = Number(document.querySelector('[data-portfolio-sell-ratio]')?.value || 1);
  let completed = 0;
  targets.forEach(position => {
    const stock = portfolioStock(position);
    const price = Number(stock?.price || position.lastPrice || position.costPrice);
    const quantity = ratio >= 1 ? Number(position.quantity) : Math.floor(Number(position.quantity) * ratio / 100) * 100;
    if(executeSimulatedTrade(position.code, side, {price, amount, quantity, quiet:true, render:false})) completed += 1;
  });
  selected = new Set([...selected].filter(code => Number(portfolioPosition(code)?.quantity) > 0));
  if(completed) saveState({successMessage:`批量${side === 'buy' ? '买入' : '卖出'}完成：${completed}/${targets.length} 只`});
  else notify(`批量${side === 'buy' ? '买入' : '卖出'}未成交`, 'warn');
  renderStocks();
}

async function refreshPortfolioHoldings(){
  const codes = portfolio.filter(position => Number(position.quantity) > 0).map(position => position.code);
  const button = document.querySelector('[data-portfolio-refresh]');
  if(!codes.length || !window.stockApi?.fetchQuotes) return;
  if(button){ button.disabled = true; button.textContent = '刷新中'; }
  try{
    const result = parseQuoteResponse(await window.stockApi.fetchQuotes(codes));
    recordQuoteMessages(result);
    if(result.quotes.length){ applyQuoteData(result.quotes); saveState(); notify(`持仓行情已刷新 ${result.quotes.length} 只`, 'success'); }
    else notify('模拟持仓行情刷新失败，当前显示上次价格', 'error');
  }catch(err){
    addLog('error', `模拟持仓行情刷新失败：${err.message || err}`);
    notify(`模拟持仓行情刷新失败：${err.message || err}`, 'error');
  }finally{
    renderStocks();
  }
}

async function openSimulationPortfolio(){
  cancelPendingSearch();
  currentViewSource = 'portfolio';
  activeDetailCode = null;
  stocks = [];
  selected.clear();
  onlineSearchResults = [];
  searchStatus = '';
  $('searchInput').value = '';
  $('addPanel')?.classList.add('hidden');
  closeStockLabelPanel();
  renderStocks();
  await loadResearchAccount(true);
  renderStocks();
  await refreshPortfolioHoldings();
}

function reportDateToday(){
  return new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
}

function reportMoney(value){
  const number = value === null || value === undefined || value === '' ? NaN : Number(value);
  if(!Number.isFinite(number)) return '--';
  if(Math.abs(number) >= 1e12) return `${(number / 1e12).toFixed(2)}万亿`;
  if(Math.abs(number) >= 1e8) return `${(number / 1e8).toFixed(2)}亿`;
  if(Math.abs(number) >= 1e4) return `${(number / 1e4).toFixed(2)}万`;
  return number.toFixed(0);
}

function reportPct(value){
  return value === null || value === undefined || value === '' ? '--' : formatPct(Number(value));
}

function reportPrice(value){
  const price = value === null || value === undefined || value === '' ? NaN : Number(value);
  return Number.isFinite(price) && price > 0 ? price.toFixed(2) : '--';
}

function reportRecommendationRows(report, overrideRows=null){
  const recommendations = report?.recommendations || {};
  const rows = overrideRows || (reportRecommendationTrack === 'stable' ? recommendations.stable || []
    : reportRecommendationTrack === 'momentum' ? recommendations.momentum || []
      : reportRecommendationTrack === 'best' ? recommendations.best || []
        : reportRecommendationTrack === 'worst' ? recommendations.worst || []
      : recommendations.all || []);
  if(!rows.length) return '<tr><td colspan="15" class="report-empty-cell">当前分组没有可复盘推荐</td></tr>';
  return rows.map(row => `<tr>
    <td>${escapeHtml(row.code || '')}</td><td><b>${escapeHtml(row.name || '')}</b>${typeof stockBoardBadgeHtml === 'function' ? stockBoardBadgeHtml(row.code) : ''}</td>
    <td>${escapeHtml(row.industry || '待确认')}</td><td>${escapeHtml((row.tracks || [row.track]).filter(Boolean).join('/'))}</td>
    <td><span class="report-role">${escapeHtml(row.primaryRole || '趋势观察')}</span></td>
    <td>${escapeHtml(row.holdingPeriod || '待确认')}</td><td>${escapeHtml(row.checkpoint || row.publishedAt || '时点待核验')}</td>
    <td>${escapeHtml(row.earliestBuyDate || '待核验')}</td><td>${escapeHtml(row.earliestSellDate || '待核验')}</td>
    <td>${reportPrice(row.price)}</td>
    <td class="${pctClass(row.changePct)}">${reportPct(row.changePct)}</td>
    <td>${reportPrice(row.closePrice)}</td>
    <td class="${pctClass(row.closeChangePct)}">${reportPct(row.closeChangePct)}</td>
    <td class="${pctClass(row.priceReturnPct)}"><b>${reportPct(row.priceReturnPct)}</b></td>
    <td>${escapeHtml(row.dataStatus || '待核验')}</td>
  </tr>`).join('');
}

function renderDailyReportView(){
  const report = activeDailyReport?.report || activeDailyReport || null;
  const options = dailyReports.map(item => `<option value="${escapeHtml(item.tradeDate)}" ${item.tradeDate === report?.tradeDate ? 'selected' : ''}>${escapeHtml(item.tradeDate)} · r${String(item.latestRevision || 1).padStart(3,'0')} · ${item.status === 'complete' ? '完整' : '部分'}</option>`).join('');
  if(reportLoading && !report) return '<div class="report-view"><div class="portfolio-empty">正在读取收盘报告...</div></div>';
  if(!report) return `<div class="report-view"><div class="report-head"><div><h2>全局收盘报告</h2><p>交易日15:30生成；软件关闭时，下次启动自动补报。</p></div><div class="report-actions"><input id="reportDate" type="date" value="${reportDateToday()}" /><button id="generateReport" class="primary">生成报告</button></div></div><div class="portfolio-empty">尚无报告。生成后可在软件内查看，也可用默认浏览器打开。</div></div>`;
  const breadth = report.market?.breadth || {};
  const warnings = report.dataQuality?.warnings || [];
  const sectors = (report.sectors || []).slice(0, 12);
  const news = report.news || [];
  const review = report.publishedOutcomes || {};
  const hasEpisodeDetails = Boolean(review.episodeChunks?.length);
  const episodeRows = (reportEpisodePage?.rows || []).map(row => `<tr><td>${escapeHtml(row.episodeId || '')}</td><td>${escapeHtml(row.code || '')}${typeof stockBoardBadgeHtml === 'function' ? stockBoardBadgeHtml(row.code) : ''}</td><td>${escapeHtml(row.tradeDate || '')}</td><td>${escapeHtml((row.tracks || []).join('/'))}</td><td>${escapeHtml(row.execution?.status || '待核验')}</td></tr>`).join('');
  const episodePageHtml = hasEpisodeDetails ? `<div class="report-episode-page"><div class="report-section-head"><h4>冻结评价明细 ${review.counts?.episodes || 0} 条</h4><div class="report-tabs"><button data-report-episode-page="${Math.max(0,(reportEpisodePage?.page || 0)-1)}" ${!reportEpisodePage?.page || reportEpisodeLoading ? 'disabled' : ''}>上一页</button><span>${reportEpisodePage ? `第${reportEpisodePage.page + 1}页` : '按需读取'}</span><button data-report-episode-page="${reportEpisodePage ? reportEpisodePage.page + 1 : 0}" ${reportEpisodePage && !reportEpisodePage.hasMore || reportEpisodeLoading ? 'disabled' : ''}>${reportEpisodeLoading ? '读取中' : '查看更多'}</button></div></div>${reportEpisodePage ? `<div class="table-wrap report-table-wrap"><table class="report-table"><thead><tr><th>事件</th><th>代码</th><th>交易日</th><th>轨道</th><th>模型成交状态</th></tr></thead><tbody>${episodeRows}</tbody></table></div>` : ''}</div>` : '';
  const reviewRows = (review.horizons || []).map(horizon => {
    const cells = ['observations','triggerObservations','nextOpenProxyObservations','executionObservations'].map(field=>{
      const saved = review.horizonSummaries?.[horizon]?.[field];
      if(saved) return `<td>${saved.count}</td><td class="${pctClass(saved.meanReturnPct)}">${reportPct(saved.meanReturnPct)}</td>`;
      const values = (review.episodes || []).filter(item=>field !== 'executionObservations' || item.execution?.verified === true)
        .map(item=>field === 'nextOpenProxyObservations' ? item.nextOpenProxy?.observations?.[horizon] : item[field]?.[horizon]).filter(item=>item?.status === 'observed')
        .map(item=>field === 'executionObservations' ? item.netReturnPct : item.returnPct)
        .filter(value=>typeof value === 'number' && Number.isFinite(value));
      const average = values.length ? values.reduce((sum,value)=>sum+value,0)/values.length : null;
      return `<td>${values.length}</td><td class="${pctClass(average)}">${reportPct(average)}</td>`;
    }).join('');
    return `<tr><td>${horizon}日</td>${cells}</tr>`;
  }).join('');
  const detail = value=>escapeHtml(value === null || value === undefined || value === '' ? '待核验'
    : typeof value === 'object' ? JSON.stringify(value) : value);
  const path = report.market?.path;
  const anchors = Array.isArray(path) ? path : [
    ...(path?.peakBreadth ? [{...path.peakBreadth,label:'含竞价全天峰值'}] : []),
    ...(path?.continuousPeakBreadth ? [{...path.continuousPeakBreadth,label:'连续交易峰值'}] : []),
    ...Object.entries(path?.anchors || {}).map(([label,row])=>({...row,label}))];
  const pathRows = anchors.map(row=>`<tr><td>${detail(row.label)}</td><td>${detail(row.quoteObservedAt || row.fetchedAt)}</td><td>${detail(row.marketRegime?.label || row.state)}</td><td>${detail(row.breadth)}</td><td>${reportMoney(row.turnover)}</td><td>${detail(row.limits)}</td></tr>`).join('');
  const favoriteRows = (report.favorites?.rows || []).map(row=>`<tr><td>${detail(row.label)}</td><td>${detail(row.code)}</td><td>${detail(row.name)}${typeof stockBoardBadgeHtml === 'function' ? stockBoardBadgeHtml(row.code) : ''}</td><td>${detail(row.addedAt)}</td><td>${reportPrice(row.referencePrice)}</td><td>${reportPrice(row.currentPrice)}</td><td class="${pctClass(row.returnPct)}">${reportPct(row.returnPct)}</td><td>${detail(row.attribution)}</td><td>${detail(row.originalPlanStatus)}</td></tr>`).join('');
  const legacyAccount = report.portfolio?.legacy || {};
  const researchReport = report.portfolio?.research;
  const accountHtml = `<div class="report-account-grid"><div><h4>历史手工模拟</h4><p>${legacyAccount.positions?.length || 0} 只持仓，${legacyAccount.missingCodes?.length || 0} 只缺最终收盘价；已核验持仓浮盈亏 <b class="${pctClass(legacyAccount.coveredUnrealizedPnl)}">${legacyAccount.coveredUnrealizedPnl == null ? '--' : money(legacyAccount.coveredUnrealizedPnl)}</b>。初始现金/费用未记录，不计算账户净值。</p></div><div><h4>规则模拟</h4><p>${researchReport ? `估值${researchReport.valuationStatus === 'complete' ? '完整' : '部分缺失'}；现金 ${money(researchReport.cash)}，权益 ${researchReport.equity == null ? '--' : money(researchReport.equity)}，已实现 ${money(researchReport.realizedPnl)}，未实现 ${researchReport.unrealizedPnl == null ? '--' : money(researchReport.unrealizedPnl)}，费用 ${money(researchReport.feesPaid)}，当日损益 ${researchReport.dayPnl == null ? '--' : money(researchReport.dayPnl)}，最大回撤 ${researchReport.maxDrawdownPct == null ? '--' : reportPct(researchReport.maxDrawdownPct)}` : '尚未创建规则模拟账户'}</p></div></div>`;
  const conditionRows = (report.nextDayConditions || []).map(row=>`<tr><td>${detail(row.code)}${typeof stockBoardBadgeHtml === 'function' ? stockBoardBadgeHtml(row.code) : ''}</td><td>${detail(row.planId)}</td><td>${detail(row.entryPermission)}</td><td>${detail(row.trigger)}</td><td>${detail(row.invalidation)}</td><td>${detail(row.expiresAt)}</td><td>${reportPrice(row.maxEntryPrice)}</td></tr>`).join('');
  const shadowRows = (review.shadowReplay?.variants || []).map(row=>`<tr><td>${detail(row.id)}</td><td>${row.coverage?.executed || 0}</td><td>${row.coverage?.missing || 0}</td><td>${row.coverage?.unexecuted || 0}</td><td class="${pctClass(row.netReturnPct)}">${reportPct(row.netReturnPct)}</td><td>${detail(row.validation)}</td></tr>`).join('');
  const themeReplayActive = (review.shadowReplay?.variants || []).some(row=>row.id === 'themeBaseline');
  const themeShadowRows = ['H5','H6','H7'].map(id => {
    const decisions = (report.strategyExperiments?.decisions || []).filter(row => row.id === id);
    return `<tr><td>${id}</td><td>${decisions.filter(row => row.status === 'pass').length}</td><td>${decisions.filter(row => row.status === 'fail').length}</td><td>${decisions.filter(row => row.status === 'unknown').length}</td></tr>`;
  }).join('');
  const qualityReplayActive = (review.shadowReplay?.variants || []).some(row=>row.id === 'qualityBaseline');
  const qualityShadowRows = (report.strategyExperiments?.qualityManifest?.experiments || []).map(({id}) => {
    const decisions=(report.strategyExperiments?.decisions || []).filter(row=>row.id === id);
    return `<tr><td>${id}</td><td>${decisions.filter(row=>row.status === 'pass').length}</td><td>${decisions.filter(row=>row.status === 'fail').length}</td><td>${decisions.filter(row=>row.status === 'unknown').length}</td></tr>`;
  }).join('');
  const qualityHtml = report.strategyExperiments?.qualityManifest
    ? `<section class="report-section"><h3>质量影子实验</h3><p>Q1–Q3及S1买点、S2多日资金、S3市场风险、S4支撑距离与冲高回落独立对照；冻结版本 ${escapeHtml(report.strategyExperiments.qualityManifest.version)}，最早观察 ${escapeHtml(report.strategyExperiments.qualityManifest.firstTradeDate)}。${qualityReplayActive ? '独立同资金基线已接入。' : '尚未到前向回放起点。'}未成熟样本和证据未知不计成交，也不自动切换正式策略。</p><div class="table-wrap report-table-wrap"><table class="report-table"><thead><tr><th>实验</th><th>通过</th><th>拒绝</th><th>未知</th></tr></thead><tbody>${qualityShadowRows}</tbody></table></div></section>` : '';
  const funnel = report.market?.planFunnel;
  const publishedFunnel = report.market?.publishedPlanFunnel;
  const funnelHtml = publishedFunnel || funnel ? `<section class="report-section"><h3>推荐计划漏斗</h3>${publishedFunnel ? `<p><b>全天已发布：</b>批次 ${escapeHtml(publishedFunnel.publishedBatches)}，信号 ${escapeHtml(publishedFunnel.publishedSignals)}，生命周期 ${escapeHtml(publishedFunnel.episodes)}，冻结计划 ${escapeHtml(publishedFunnel.frozenPlans)}，价格可行 ${escapeHtml(publishedFunnel.priceFeasible)}，发布许可 ${escapeHtml(publishedFunnel.publishedAllowed)}，核验触发 ${escapeHtml(publishedFunnel.verifiedTriggers)}，核验成交 ${escapeHtml(publishedFunnel.verifiedFills)}。原因：${detail(publishedFunnel.reasons)}。</p>` : '<p>全天已发布决策漏斗缺失。</p>'}${funnel ? `<p><b>最终快照：</b>展示计划 ${escapeHtml(funnel.discovered)}，数据可用 ${escapeHtml(funnel.dataAvailable ?? '--')}，结构成立 ${escapeHtml(funnel.structureEstablished ?? '--')}，价格可行 ${escapeHtml(funnel.priceFeasible)}，风险通过 ${escapeHtml(funnel.riskPassed ?? '--')}，等待触发 ${escapeHtml(funnel.armed)}，当前许可 ${escapeHtml(funnel.currentlyAllowed)}。原因：${detail(funnel.reasons)}。</p>` : '<p>最终快照计划漏斗缺失。</p>'}</section>` : '';
  const forward = review.forwardValidation;
  const forwardHtml = forward ? `<p>前瞻验证：冻结后 ${forward.tradingDays}/${forward.requiredTradingDays} 个交易日；A ${forward.routes?.A?.mature || 0}/30，B ${forward.routes?.B?.mature || 0}/30 个成熟可成交episode。${escapeHtml(forward.reason)}；不会自动调权。</p>` : '';
  const performance = report.recommendations?.performance || {};
  const checkpointHtml = (report.checkpoints || []).map(item => `<li><b>${escapeHtml(item.label)}</b>：${item.status === 'covered' ? '已覆盖' : item.status === 'stale' ? '最近快照过期' : '缺失'}${item.publishedAt ? ` · ${escapeHtml(item.publishedAt)}` : ''}${item.reason ? ` · ${escapeHtml(item.reason)}` : ''}</li>`).join('') || '<li>没有检查点记录</li>';
  const performanceHtml = `<div class="report-performance"><p><b>全天首次发布观察：</b>${performance.published?.count || 0}只，平均 <span class="${pctClass(performance.published?.averageReturnPct)}">${reportPct(performance.published?.averageReturnPct)}</span>，中位数 <span class="${pctClass(performance.published?.medianReturnPct)}">${reportPct(performance.published?.medianReturnPct)}</span>；<b>方案A：</b>${performance.byTrack?.A?.count || 0}只，平均 <span class="${pctClass(performance.byTrack?.A?.averageReturnPct)}">${reportPct(performance.byTrack?.A?.averageReturnPct)}</span>；<b>方案B：</b>${performance.byTrack?.B?.count || 0}只，平均 <span class="${pctClass(performance.byTrack?.B?.averageReturnPct)}">${reportPct(performance.byTrack?.B?.averageReturnPct)}</span>；<b>真实触发：</b>${performance.triggered?.count || 0}只。A/B重叠股票分别进入路线统计，观察表现不等于账户收益。</p><ul>${checkpointHtml}</ul></div>`;
  const termRows = (report.termDefinitions || []).map(row => `<tr><td>${escapeHtml(row.id)}</td><td>${escapeHtml(row.name)}</td><td>${escapeHtml(row.status)}</td><td>${escapeHtml(row.version)}</td><td>${escapeHtml(row.definition)}</td><td>${escapeHtml(row.limit)}</td></tr>`).join('');
  return `<div class="report-view" data-active-page="${reportPage}">
    <div class="report-head"><div><h2>${escapeHtml(report.tradeDate)} 全局收盘报告</h2><p>修订 r${String(report.revision || 0).padStart(3,'0')} · ${report.status === 'complete' ? '数据完整' : report.status === 'preview' ? '盘中预览' : '部分数据缺失'} · ${escapeHtml(report.generatedAt || '')}</p></div>
      <div class="report-actions"><select id="reportDateSelect">${options}</select><input id="reportDate" type="date" value="${escapeHtml(report.tradeDate)}" /><button id="generateReport" class="primary" ${reportLoading ? 'disabled' : ''}>${reportLoading ? '生成中' : '重新生成'}</button><button id="openReportBrowser">浏览器打开</button></div>
    </div>
    <nav class="report-page-tabs" aria-label="报告页面"><button data-report-page="review" class="${reportPage === 'review' ? 'active' : ''}">每日复盘</button><button data-report-page="plan" class="${reportPage === 'plan' ? 'active' : ''}">次日预案</button><button data-report-page="terms" class="${reportPage === 'terms' ? 'active' : ''}">术语与规则</button></nav>
    <div class="report-summary">${escapeHtml(report.summary || '')}</div>
    <div class="report-stat-grid"><div><span>上涨</span><b class="up">${breadth.up ?? '--'}</b></div><div><span>下跌</span><b class="down">${breadth.down ?? '--'}</b></div><div><span>平盘</span><b>${breadth.flat ?? '--'}</b></div><div><span>成交额</span><b>${reportMoney(report.market?.turnover)}</b></div><div><span>方案A</span><b>${report.recommendations?.stable?.length || 0}</b></div><div><span>方案B</span><b>${report.recommendations?.momentum?.length || 0}</b></div><div><span>A/B重叠</span><b>${report.recommendations?.overlapCount || 0}</b></div><div><span>收藏样本</span><b>${report.favorites?.count || 0}</b></div></div>
    <section class="report-section"><div class="report-section-head"><h3>推荐复盘</h3><div class="report-tabs"><button data-report-track="all" class="${reportRecommendationTrack === 'all' ? 'active' : ''}">全部</button><button data-report-track="stable" class="${reportRecommendationTrack === 'stable' ? 'active' : ''}">方案A</button><button data-report-track="momentum" class="${reportRecommendationTrack === 'momentum' ? 'active' : ''}">方案B</button><button data-report-track="best" class="${reportRecommendationTrack === 'best' ? 'active' : ''}">最佳10</button><button data-report-track="worst" class="${reportRecommendationTrack === 'worst' ? 'active' : ''}">最差10</button></div></div>${performanceHtml}<div class="table-wrap report-table-wrap"><table class="report-table"><thead><tr><th>代码</th><th>名称</th><th>板块</th><th>方案</th><th>角色</th><th>周期</th><th>信号时点</th><th>最早可买</th><th>最早可卖</th><th>推荐时价格</th><th>当时涨幅</th><th>当日收盘</th><th>收盘涨幅</th><th>推荐后表现</th><th>数据</th></tr></thead><tbody>${reportRecommendationRows(report)}</tbody></table></div></section>
    <section class="report-section"><h3>已发布推荐评价</h3><p>发布批次 ${review.counts?.publishedBatches || 0}，快照记录 ${review.counts?.publishedSignals || 0} 条，合并后 ${review.counts?.episodes || 0} 个观察episode；可观察 ${review.counts?.observations?.observed || 0}，未到期 ${review.counts?.observations?.immature || 0}，到期缺行情 ${review.counts?.observations?.missing || 0}；核验成交 ${review.counts?.execution?.executable || 0}，未成交 ${review.counts?.execution?.unfilled || 0}，证据不足 ${review.counts?.execution?.unverified || 0}。观察、触发与成交分别起算；开盘代理不是正式策略收益，缺失不填0。</p>${forwardHtml}<div class="table-wrap report-table-wrap"><table class="report-table"><thead><tr><th>窗口</th><th>发布样本</th><th>发布观察</th><th>触发样本</th><th>触发观察</th><th>开盘代理样本</th><th>代理观察</th><th>成交样本</th><th>扣费收益</th></tr></thead><tbody>${reviewRows || '<tr><td colspan="9">尚无成熟样本</td></tr>'}</tbody></table></div>${episodePageHtml}<p class="report-note">${escapeHtml(review.reason || `本地历史及已存报告收盘最新 ${review.historyLatestDate || '待核验'}；复权与公司行为仍需核验`)}</p></section>
    <section class="report-section"><h3>大盘状态路径</h3><div class="table-wrap report-table-wrap"><table class="report-table"><thead><tr><th>锚点</th><th>报价时点</th><th>状态</th><th>广度</th><th>成交额</th><th>涨跌停</th></tr></thead><tbody>${pathRows || '<tr><td colspan="6">盘中路径缺失，不用收盘数据补造。</td></tr>'}</tbody></table></div><p>${detail(report.market?.regime?.shadowPath)}</p></section>
    ${funnelHtml}
    <section class="report-section report-plan-page"><h3>次日条件清单</h3><p>盘后条件不代表次日已触发；冻结价格及期限，T+1限制继续适用。</p><div class="table-wrap report-table-wrap"><table class="report-table"><thead><tr><th>代码</th><th>计划</th><th>许可</th><th>触发</th><th>失效</th><th>期限</th><th>最高入场价</th></tr></thead><tbody>${conditionRows || '<tr><td colspan="7">无冻结计划</td></tr>'}</tbody></table></div></section>
    <section class="report-section"><h3>同资金影子回放</h3><p>H1–H4 对照原基线；${themeReplayActive ? 'H5–H7 对照冻结日后同资金题材基线。' : 'H5–H7 尚未到前瞻回放起点。'}保守次日开盘模拟，不等于实际成交；证据与成熟样本不足时不自动升级策略。</p><div class="table-wrap report-table-wrap"><table class="report-table"><thead><tr><th>方案</th><th>模拟入场</th><th>未知</th><th>未成交</th><th>扣费净值收益</th><th>分路线验证</th></tr></thead><tbody>${shadowRows || '<tr><td colspan="6">尚未积累有效前瞻数据</td></tr>'}</tbody></table></div>${report.strategyExperiments?.themeManifest ? `<h4>H5–H7 前瞻证据采集</h4><p>冻结版本 ${escapeHtml(report.strategyExperiments.themeManifest.version)}，最早观察 ${escapeHtml(report.strategyExperiments.themeManifest.firstTradeDate)}。${themeReplayActive ? '影子回放已接入，未成熟或证据未知不计成交。' : '当前仅记录通过、拒绝与未知，尚未到回放起点。'}</p><div class="table-wrap report-table-wrap"><table class="report-table"><thead><tr><th>实验</th><th>通过</th><th>拒绝</th><th>未知</th></tr></thead><tbody>${themeShadowRows}</tbody></table></div>` : ''}</section>
    ${qualityHtml}
    <section class="report-section"><h3>历史推荐跟踪</h3><p>原推荐日期见信号时点；表现为从原参考价至本日收盘的观察涨幅，不等于成交收益。</p><div class="table-wrap report-table-wrap"><table class="report-table"><thead><tr><th>代码</th><th>名称</th><th>板块</th><th>方案</th><th>角色</th><th>周期</th><th>原信号日期</th><th>最早可买</th><th>最早可卖</th><th>原参考价</th><th>原当时涨幅</th><th>本日收盘</th><th>本日涨幅</th><th>累计观察</th><th>数据</th></tr></thead><tbody>${reportRecommendationRows(report,report.recommendations?.followUp || [])}</tbody></table></div></section>
    <section class="report-section"><h3>板块轮动</h3>${sectors.length ? `<div class="report-sector-list">${sectors.map(item => `<div><b>${escapeHtml(item.name || '')}</b><span class="${pctClass(item.changePct)}">${reportPct(item.changePct)}</span><small>${escapeHtml(item.themeRegime?.state ? `双轨影子：${item.themeRegime.state}（${item.themeRegime.capital?.direction || '资金待核验'}）` : item.rotationPhase?.phase || item.rotationState || item.capitalTrend?.phase || '阶段待确认')} · 主力净额 ${reportMoney(item.mainNetInflow)}</small></div>`).join('')}</div>` : '<div class="report-note">板块历史快照缺失，未使用当前板块数据回填。</div>'}</section>
    <section class="report-section"><h3>收藏与账户</h3><p>全部收藏 ${report.favorites?.count || 0} 条，代码去重 ${report.favorites?.codeCount || 0} 只，有效 ${report.favorites?.validCount || 0} 条，代码等权平均 <b class="${pctClass(report.favorites?.averageReturnPct)}">${reportPct(report.favorites?.averageReturnPct)}</b>。多标签不重复增加敞口；当前收藏存在幸存者偏差，收藏表现不是实际成交收益。原始计划缺失 ${report.favorites?.missingOriginalCount || 0} 条；已移除事件 ${report.favoriteHistory?.removedCount || 0} 条。</p><div class="table-wrap report-table-wrap"><table class="report-table"><thead><tr><th>标签</th><th>代码</th><th>名称</th><th>加入时点</th><th>参考价</th><th>观察价</th><th>观察涨幅</th><th>归因</th><th>原计划</th></tr></thead><tbody>${favoriteRows || '<tr><td colspan="9">无收藏观察</td></tr>'}</tbody></table></div>${accountHtml}<p>${escapeHtml(report.portfolio?.unavailableReason || '')}</p></section>
    <section class="report-section"><h3>消息与异常</h3>${news.length ? `<div class="report-news">${news.map(item => `<button data-report-news-link="${escapeHtml(item.url || '')}"><b>${escapeHtml(item.title || '')}</b><span>${escapeHtml(item.publishedAt || '时间待核验')} · ${escapeHtml(item.source || '来源待核验')}</span></button>`).join('')}</div>` : '<div class="report-note">没有可核验的冻结消息。</div>'}<ul class="report-warnings">${warnings.length ? warnings.map(item => `<li>${escapeHtml(item)}</li>`).join('') : '<li>无异常</li>'}</ul></section>
    <section class="report-section report-terms-page"><h3>术语与规则</h3><div class="table-wrap report-table-wrap"><table class="report-table"><thead><tr><th>命名空间</th><th>术语</th><th>状态</th><th>版本</th><th>定义</th><th>限制</th></tr></thead><tbody>${termRows || '<tr><td colspan="6">旧版报告未保存术语字典</td></tr>'}</tbody></table></div></section>
  </div>`;
}

async function loadDailyReport(date, revision = null){
  if(!window.stockApi?.getDailyReport) return;
  const requestId = ++reportRequestId;
  reportEpisodeRequestId++;
  reportEpisodePage = null;
  reportEpisodeLoading = false;
  reportLoading = true;
  renderStocks();
  try{
    const loaded = await window.stockApi.getDailyReport({date,revision});
    if(requestId !== reportRequestId) return;
    activeDailyReport = loaded;
    if(!activeDailyReport) notify(`${date} 暂无收盘报告`, 'warn');
  }catch(error){
    if(requestId !== reportRequestId) return;
    notify(`读取收盘报告失败：${error.message || error}`, 'error');
  }finally{
    if(requestId === reportRequestId){
      reportLoading = false;
      renderStocks();
    }
  }
}

async function openDailyReports(){
  const requestId = ++reportRequestId;
  reportEpisodeRequestId++;
  reportEpisodePage = null;
  reportEpisodeLoading = false;
  cancelPendingSearch();
  currentViewSource = 'report';
  activeDetailCode = null;
  stocks = [];
  selected.clear();
  onlineSearchResults = [];
  searchStatus = '';
  $('searchInput').value = '';
  $('addPanel')?.classList.add('hidden');
  closeStockLabelPanel();
  reportLoading = true;
  renderStocks();
  try{
    const listed = await window.stockApi?.listDailyReports?.() || [];
    if(requestId !== reportRequestId) return;
    dailyReports = listed;
    if(dailyReports.length){
      const loaded = await window.stockApi.getDailyReport({date:dailyReports[0].tradeDate});
      if(requestId !== reportRequestId) return;
      activeDailyReport = loaded;
    }else activeDailyReport = null;
  }catch(error){
    if(requestId !== reportRequestId) return;
    notify(`读取收盘报告列表失败：${error.message || error}`, 'error');
  }finally{
    if(requestId === reportRequestId){
      reportLoading = false;
      renderStocks();
    }
  }
}

async function generateReportFromView(){
  const date = $('reportDate')?.value || reportDateToday();
  if(!date || !window.stockApi?.generateDailyReport) return;
  const requestId = ++reportRequestId;
  reportEpisodeRequestId++;
  reportEpisodePage = null;
  reportEpisodeLoading = false;
  reportLoading = true;
  renderStocks();
  try{
    const result = await window.stockApi.generateDailyReport({date,force:true});
    const listed = await window.stockApi.listDailyReports() || [];
    if(requestId !== reportRequestId) return;
    activeDailyReport = result?.report ? {manifest:result.manifest || null,report:result.report} : null;
    dailyReports = listed;
    notify(result?.preview ? '盘中预览已生成，15:30后才保存正式收盘报告' : `${date} 收盘报告已生成`, result?.preview ? 'info' : 'success');
  }catch(error){
    if(requestId !== reportRequestId) return;
    notify(`生成收盘报告失败：${error.message || error}`, 'error');
  }finally{
    if(requestId === reportRequestId){
      reportLoading = false;
      renderStocks();
    }
  }
}

function bindDailyReportInteractions(){
  document.querySelectorAll('[data-report-episode-page]').forEach(button => button.onclick = async () => {
    const report = activeDailyReport?.report || activeDailyReport;
    if(!report || reportEpisodeLoading) return;
    const requestId = ++reportEpisodeRequestId;
    reportEpisodeLoading = true;
    renderStocks();
    try{
      const page = await window.stockApi.getDailyReportEpisodePage({date:report.tradeDate,
        revision:report.revision,page:Number(button.dataset.reportEpisodePage)});
      if(requestId === reportEpisodeRequestId) {
        reportEpisodePage = page;
        if(!page) notify('报告明细不可用', 'warn');
      }
    }catch(error){if(requestId === reportEpisodeRequestId) notify(`读取报告明细失败：${error.message || error}`, 'error');}
    finally{if(requestId === reportEpisodeRequestId){reportEpisodeLoading = false;renderStocks();}}
  });
  document.querySelectorAll('[data-report-page]').forEach(button => button.onclick = () => {
    reportPage = button.dataset.reportPage;
    renderStocks();
  });
  $('reportDateSelect')?.addEventListener('change', event => void loadDailyReport(event.target.value));
  $('generateReport')?.addEventListener('click', () => void generateReportFromView());
  $('openReportBrowser')?.addEventListener('click', async () => {
    const report = activeDailyReport?.report || activeDailyReport;
    if(!report?.tradeDate) return;
    const result = await window.stockApi?.openDailyReport?.({date:report.tradeDate,revision:report.revision});
    notify(result?.ok ? '已用默认浏览器打开收盘报告' : `打开报告失败：${result?.error || '未知错误'}`, result?.ok ? 'success' : 'error');
  });
  document.querySelectorAll('[data-report-track]').forEach(button => button.onclick = () => {
    reportRecommendationTrack = button.dataset.reportTrack;
    renderStocks();
  });
  document.querySelectorAll('[data-report-news-link]').forEach(button => button.onclick = () => {
    const url = button.dataset.reportNewsLink;
    if(/^https?:\/\//i.test(url)) window.stockApi?.openExternal?.(url);
  });
}

function renderStocks(){
  $('selectedCount').textContent = selected.size;
  renderDetailPanel();
  const inSpecialView = ['portfolio','liveNews','report'].includes(currentViewSource);
  $('cardView')?.classList.toggle('active', !inSpecialView && view === 'card');
  $('tableView')?.classList.toggle('active', !inSpecialView && view === 'table');
  $('simulationView')?.classList.toggle('active', currentViewSource === 'portfolio');
  $('liveNewsView')?.classList.toggle('active', currentViewSource === 'liveNews');
  $('reportView')?.classList.toggle('active', currentViewSource === 'report');
  if(currentViewSource === 'report'){
    $('stockContainer').innerHTML = renderDailyReportView();
    bindDailyReportInteractions();
    renderAddStockList();
    renderLabels();
    return;
  }
  if(currentViewSource === 'liveNews'){
    $('stockContainer').innerHTML = renderLiveNewsView();
    bindLiveNewsInteractions($('stockContainer'));
    renderAddStockList();
    renderLabels();
    return;
  }
  if(currentViewSource === 'portfolio'){
    $('stockContainer').innerHTML = renderPortfolioView();
    bindStockInteractions($('stockContainer'));
    bindPortfolioInteractions($('stockContainer'));
    renderAddStockList();
    renderLabels();
    return;
  }
  const list = filteredStocks();
  const grouped = list.reduce((a,s)=>{ (a[s.sector] ||= []).push(s); return a; }, {});
  let html = Object.entries(grouped).map(([sector, arr]) => {
    if(view === 'card') return `<section class="sector"><h2 class="sector-title">${escapeHtml(sector)}</h2><div class="grid">${arr.map(s=>stockCard(s)).join('')}</div></section>`;
    return `<section class="sector"><h2 class="sector-title">${escapeHtml(sector)}</h2><div class="table-wrap"><table class="stock-table"><thead><tr><th>选</th><th>名称</th><th>代码</th><th>定位</th><th>状态</th><th>评分</th><th>价格</th><th>涨跌</th><th>标签</th><th>原因</th></tr></thead><tbody>${arr.map(tableRow).join('')}</tbody></table></div></section>`;
  }).join('');
  if(onlineSearchResults.length){
    const localCodes = new Set(stocks.map(s => s.code));
    html += `<section class="sector"><h2 class="sector-title">线上搜索结果</h2><div class="online-results">${onlineSearchResults.map(item => {
      const exists = localCodes.has(item.code);
      return `<div class="online-row">
        <div><b>${escapeHtml(item.name)}</b> <span class="code">${item.code}</span>${stockBoardBadgeHtml(item.code)}<small>${escapeHtml(item.securityType || '')}</small></div>
        <button class="small ${exists ? '' : 'primary'}" data-add-online-stock="${item.code}" ${exists ? 'disabled' : ''}>${exists ? '已在股票池' : '添加到股票池'}</button>
      </div>`;
    }).join('')}</div></section>`;
  }else if(searchStatus){
    html += `<section class="sector"><h2 class="sector-title">线上搜索结果</h2><div class="card search-status">${escapeHtml(searchStatus)}</div></section>`;
  }
  $('stockContainer').innerHTML = html || '';
  bindStockInteractions($('stockContainer'));
  renderAddStockList();
  renderLabels();
}

function renderAddStockList(){
  $('selectedCount').textContent = selected.size;
  $('openAddPanel')?.classList.toggle('hidden', !(stocks.length && currentViewSource === 'generated'));
}

function activeLabelSort(){
  const sort = labelSorts[activeLabel];
  return ['score','changePct','price'].includes(sort?.field) && ['asc','desc'].includes(sort?.direction)
    ? sort : {field:'', direction:'none'};
}

function sortedLabelStocks(label){
  const list = [...(label?.stocks || [])];
  const pinned = list.filter(stock => stock.pinned);
  const regular = list.filter(stock => !stock.pinned);
  const sort = activeLabelSort();
  if(sort.direction === 'none') return [...pinned, ...regular];
  const valueOf = stock => {
    const value = sort.field === 'score' ? stockAnalysisScore(stock) : stock[sort.field];
    return value === null || value === undefined || value === '' ? null : Number(value);
  };
  const sorted = regular.map((stock, index) => ({stock, index})).sort((a, b) => {
    const av = valueOf(a.stock);
    const bv = valueOf(b.stock);
    const aMissing = !Number.isFinite(av);
    const bMissing = !Number.isFinite(bv);
    if(aMissing || bMissing) return aMissing === bMissing ? a.index - b.index : (aMissing ? 1 : -1);
    const compared = sort.direction === 'asc' ? av - bv : bv - av;
    return compared || a.index - b.index;
  }).map(item => item.stock);
  return [...pinned, ...sorted];
}

function renderLabelSortControls(label){
  const sort = activeLabelSort();
  const controls = {
    score:$('labelScoreSort'),
    changePct:$('labelChangeSort'),
    price:$('labelPriceSort')
  };
  Object.entries(controls).forEach(([field, select]) => {
    if(!select) return;
    select.value = sort.field === field ? sort.direction : 'none';
    select.disabled = !label?.stocks?.length;
  });
}

function updateLabelSort(field, direction){
  if(!activeLabel) return;
  if(direction === 'none') delete labelSorts[activeLabel];
  else labelSorts[activeLabel] = {field, direction};
  addLog('action', `标签排序：${activeLabel}`, {field, direction});
  saveState();
  renderLabels();
}

function startLabelEditing(){
  if(!activeLabel) return;
  labelEditMode = true;
  labelNameDraft = activeLabel;
  selected.clear();
  renderStocks();
  setTimeout(() => {
    const input = $('activeLabelNameInput');
    input?.focus({preventScroll:true});
    input?.select();
  }, 0);
}

function finishLabelEditing(){
  const label = labels.find(item => item.name === activeLabel);
  if(!label){
    labelEditMode = false;
    labelNameDraft = '';
    renderStocks();
    return;
  }
  const oldName = label.name;
  const newName = labelNameDraft.trim();
  if(!newName){
    notify('标签名称不能为空', 'warn');
    $('activeLabelNameInput')?.focus({preventScroll:true});
    return;
  }
  if(newName !== oldName && labels.some(item => item.name === newName)){
    notify(`标签「${newName}」已存在`, 'warn');
    $('activeLabelNameInput')?.focus({preventScroll:true});
    return;
  }
  if(newName !== oldName){
    label.name = newName;
    if(Object.prototype.hasOwnProperty.call(labelSorts, oldName)){
      labelSorts[newName] = labelSorts[oldName];
      delete labelSorts[oldName];
    }
    activeLabel = newName;
    saveState({successMessage:`标签已重命名为「${newName}」`});
  }
  labelEditMode = false;
  labelNameDraft = '';
  selected.clear();
  renderStocks();
}

function cancelLabelEditing(){
  labelEditMode = false;
  labelNameDraft = '';
  selected.clear();
  renderStocks();
}

function updateLabelSelection(){
  clearTimeout(labelConfirmTimer);
  const count = bulkLabels?.size || 0;
  const all = $('selectAllLabels');
  all.checked = !!count && count===labels.length;
  all.indeterminate = count>0 && count<labels.length;
  $('deleteLabels').disabled = !count;
  $('deleteLabels').textContent = `删除选中（${count}）`;
  $('deleteLabels').dataset.confirmDelete = '';
}

function deleteFavoriteLabels(names){
  const seen = new Set(removedFavoriteEvents.map(row=>row.favoriteEventId));
  labels = labels.filter(label=>{
    if(!names.has(label.name)) return true;
    recordRemovedFavorite(label,label.stocks || [],seen);
    delete labelSorts[label.name];
    return false;
  });
  if(names.has(activeLabel)) activeLabel = labels[0]?.name || '';
  bulkLabels = null;
  selected.clear();
  labelEditMode = false;
  labelNameDraft = '';
  saveState({successMessage:names.size===1 ? `已删除标签「${[...names][0]}」` : `已删除 ${names.size} 个标签`});
  renderStocks();
  setTimeout(()=>{
    window.focus();
    $('searchInput')?.focus({preventScroll:true});
  },0);
}

function renderLabels(){
  const label = labels.find(l => l.name === activeLabel) || labels[0];
  if(label && activeLabel !== label.name) activeLabel = label.name;
  if(bulkLabels) bulkLabels = new Set(labels.filter(l=>bulkLabels.has(l.name)).map(l=>l.name));
  $('manageLabels').textContent = bulkLabels ? '取消' : '批量删除';
  $('manageLabels').disabled = labelEditMode || !labels.length;
  $('bulkLabelActions').classList.toggle('hidden', !bulkLabels);
  $('editLabelStocks').disabled = !!bulkLabels;
  updateLabelSelection();
  $('labelList').innerHTML = labels.map(l => {
    if(bulkLabels) return `<div class="label-item"><label class="bulk-label"><input type="checkbox" data-bulk-label="${escapeHtml(l.name)}" ${bulkLabels.has(l.name)?'checked':''}>
      ${escapeHtml(l.name)} <small>${l.stocks.length}只</small></label></div>`;
    const active = l.name === activeLabel ? 'active' : '';
    return `<div class="label-item ${active}">
      <button class="label-name" data-active-label="${escapeHtml(l.name)}">${escapeHtml(l.name)} <small>${l.stocks.length}只</small></button>
      <button class="small danger" data-delete-label="${escapeHtml(l.name)}">删除</button>
    </div>`;
  }).join('');
  if(labelEditMode && label){
    let labelNameInput = $('activeLabelNameInput');
    if(!labelNameInput){
      $('activeLabelTitle').innerHTML = `<input id="activeLabelNameInput" class="active-label-name-input" value="${escapeHtml(labelNameDraft)}" maxlength="40" aria-label="标签名称" />`;
      labelNameInput = $('activeLabelNameInput');
    }else if(document.activeElement !== labelNameInput && labelNameInput.value !== labelNameDraft){
      labelNameInput.value = labelNameDraft;
    }
    if(labelNameInput){
      labelNameInput.oninput = event => { labelNameDraft = event.target.value; };
      labelNameInput.onkeydown = event => {
        if(event.key === 'Enter'){ event.preventDefault(); finishLabelEditing(); }
        if(event.key === 'Escape'){ event.preventDefault(); cancelLabelEditing(); }
      };
    }
  }else{
    $('activeLabelTitle').textContent = label ? label.name : '暂无标签';
  }
  renderLabelSortControls(label);
  const activeLabelCodes = new Set(label?.stocks.map(s => s.code) || []);
  const hasSelectedInLabel = [...selected].some(code => activeLabelCodes.has(code));
  const editBtn = $('editLabelStocks');
  const selectBtn = $('selectLabelAll');
  const deleteBtn = $('deleteSelectedFromLabel');
  if(editBtn) editBtn.textContent = labelEditMode ? '完成' : '编辑';
  if(selectBtn) selectBtn.classList.toggle('hidden', !labelEditMode);
  if(deleteBtn){
    deleteBtn.classList.toggle('hidden', !labelEditMode);
    deleteBtn.disabled = !hasSelectedInLabel;
  }
  const displayedStocks = sortedLabelStocks(label);
  $('labelStocks').innerHTML = displayedStocks.length ? displayedStocks.map(s => stockCard(s,true,labelEditMode)).join('') : '<div class="note">暂无股票，先从左侧选择并添加。</div>';

  document.querySelectorAll('[data-active-label]').forEach(b => b.onclick = () => { activeLabel = b.dataset.activeLabel; selected.clear(); labelEditMode = false; labelNameDraft = ''; addLog('info', `切换标签：${activeLabel}`); renderLabels(); });
  document.querySelectorAll('[data-delete-label]').forEach(b => b.onclick = (e) => {
    e.stopPropagation();
    const name = b.dataset.deleteLabel;
    if(b.dataset.confirmDelete !== 'true'){
      b.dataset.confirmDelete = 'true';
      b.textContent = '确认删除';
      const timerButton = b;
      setTimeout(() => {
        if(timerButton.isConnected && timerButton.dataset.confirmDelete === 'true'){
          timerButton.dataset.confirmDelete = '';
          timerButton.textContent = '删除';
        }
      }, 3000);
      return;
    }
    deleteFavoriteLabels(new Set([name]));
  });
  bindStockInteractions($('labelStocks'));
  $('labelStocks').querySelectorAll('[data-detail-code]').forEach(card => card.oncontextmenu = event => {
    event.preventDefault();
    openLabelStockMenu(card.dataset.detailCode, event.clientX, event.clientY);
  });
  if(label?.stocks.length) scheduleLabelScores(label);
}

function closeLabelStockMenu(){
  contextLabelStockCode = null;
  $('labelStockMenu')?.classList.add('hidden');
}

function openLabelStockMenu(code, x, y){
  const label = labels.find(item => item.name === activeLabel);
  const stock = label?.stocks.find(item => item.code === code);
  if(!stock) return;
  contextLabelStockCode = code;
  const menu = $('labelStockMenu');
  $('pinLabelStock').textContent = stock.pinned ? '取消置顶' : '置顶';
  menu.classList.remove('hidden');
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))}px`;
}

function togglePinnedLabelStock(){
  const code = contextLabelStockCode;
  const label = labels.find(item => item.name === activeLabel);
  const stock = label?.stocks.find(item => item.code === code);
  if(!stock) return closeLabelStockMenu();
  stock.pinned = !stock.pinned;
  saveState({successMessage:`${stock.name} 已${stock.pinned ? '置顶' : '取消置顶'}`});
  closeLabelStockMenu();
  renderLabels();
}

function removeContextLabelStock(){
  const code = contextLabelStockCode;
  const label = labels.find(item => item.name === activeLabel);
  const stock = label?.stocks.find(item => item.code === code);
  if(!stock) return closeLabelStockMenu();
  recordRemovedFavorite(label,[stock]);
  label.stocks = label.stocks.filter(item => item.code !== code);
  selected.delete(code);
  saveState({successMessage:`已从标签「${label.name}」删除 ${stock.name}`});
  closeLabelStockMenu();
  renderLabels();
}

function closeStockLabelPanel(){
  stockLabelEditCode = null;
  $('stockLabelPanel')?.classList.add('hidden');
  stockLabelReturnFocus?.focus?.({preventScroll:true});
  stockLabelReturnFocus = null;
}

function openStockLabelPanel(code){
  const stock = findStockByCode(code);
  if(!stock) return;
  stockLabelReturnFocus = document.activeElement;
  stockLabelEditCode = code;
  $('addPanel')?.classList.add('hidden');
  $('stockLabelPanel').classList.remove('hidden');
  $('stockLabelTitle').textContent = `${stock.name} ${stock.code} 的标签`;
  $('newStockLabelName').value = '';
  const current = new Set(labelNamesForStock(code));
  $('stockLabelChoices').innerHTML = labels.length ? labels.map(l => `<label class="label-choice">
    <input type="checkbox" data-stock-label-name="${escapeHtml(l.name)}" ${current.has(l.name) ? 'checked' : ''} />
    <span>${escapeHtml(l.name)} <small>${l.stocks.length}只</small></span>
  </label>`).join('') : '<div class="note">暂无标签，可在下方输入新标签名称。</div>';
  setTimeout(() => (document.querySelector('[data-stock-label-name]') || $('newStockLabelName'))?.focus({preventScroll:true}), 0);
}

function saveStockLabels(){
  const stock = findStockByCode(stockLabelEditCode);
  if(!stock) return;
  const chosen = new Set([...document.querySelectorAll('[data-stock-label-name]:checked')].map(el => el.dataset.stockLabelName));
  const newName = $('newStockLabelName').value.trim();
  if(newName) chosen.add(newName);
  chosen.forEach(name => {
    if(!labels.some(l => l.name === name)) labels.push({name, stocks: []});
  });
  labels = labels.map(label => {
    const existingStock = label.stocks.find(s => s.code === stock.code);
    if(!chosen.has(label.name)){
      if(existingStock && typeof recordRemovedFavorite === 'function') recordRemovedFavorite(label, [existingStock]);
      return {...label, stocks:label.stocks.filter(s => s.code !== stock.code)};
    }
    const withoutStock = label.stocks.filter(s => s.code !== stock.code);
    const savedStock = labelStockSnapshot(stock, existingStock);
    return {...label, stocks: [...withoutStock, savedStock]};
  });
  if(!activeLabel && labels.length) activeLabel = labels[0].name;
  saveState({successMessage:`已保存 ${stock.name} 的标签`});
  closeStockLabelPanel();
  renderStocks();
}

function bindStockInteractions(root){
  root.querySelectorAll('.stock-check').forEach(el => {
    el.onclick = (e) => e.stopPropagation();
    el.onchange = (e) => toggle(e.target.dataset.code);
  });
  root.querySelectorAll('[data-edit-stock-labels]').forEach(el => {
    el.onclick = (e) => {
      e.stopPropagation();
      openStockLabelPanel(el.dataset.editStockLabels);
    };
  });
  root.querySelectorAll('[data-add-online-stock]').forEach(el => {
    el.onclick = (e) => {
      e.stopPropagation();
      addOnlineStock(el.dataset.addOnlineStock);
    };
  });
  root.querySelectorAll('[data-detail-code]').forEach(el => {
    el.onclick = (e) => {
      if(e.target.closest('input,button')) return;
      activeDetailCode = el.dataset.detailCode;
      forceDetailRefreshCode = activeDetailCode;
      if(root.id === 'labelStocks'){
        cancelPendingSearch();
        const stock = findStockByCode(activeDetailCode);
        stocks = stock ? [stock] : [];
        currentViewSource = stock ? 'label' : 'empty';
        selected.clear();
        onlineSearchResults = [];
        searchStatus = '';
        $('searchInput').value = '';
        renderStocks();
      }else{
        renderDetailPanel();
      }
      $('detailPanel')?.scrollIntoView({ behavior:'smooth', block:'start' });
    };
  });
}

function addOnlineStock(code){
  const item = onlineSearchResults.find(x => x.code === code);
  if(!item || stocks.some(s => s.code === code)) return;
  const stock = defaultStockFromSearch(item);
  stocks.push(stock);
  currentViewSource = 'search';
  saveState({successMessage:`已添加 ${stock.name} ${stock.code} 到股票池`});
  selected = new Set([code]);
  activeDetailCode = code;
  renderStocks();
  openStockLabelPanel(code);
  refreshCodes([code]);
}

function findStockByCode(code){
  return stocks.find(x => x.code === code)
    || favoriteIndexes().byCode.get(code)
    || portfolioStock(portfolioPosition(code))
    || (() => {
      const position = researchAccount?.positions?.find(item => item.code === code);
      return position ? {
        ...position,
        code:position.code,
        name:position.name || position.code,
        sector:position.industry || '行业待确认',
        type:'研究持仓', status:'持仓跟踪', focus:'研究账户',
        price:Number(position.currentPrice ?? position.costPrice) || null
      } : null;
    })();
}

function analysisText(s){
  const pct = typeof s.changePct === 'number' ? s.changePct : null;
  if(pct == null || typeof s.price !== 'number') return `${s.name} 行情尚未刷新，暂不能判断当日走势和资金状态。`;
  const trend = pct >= 3 ? '短线表现强势' : pct <= -3 ? '短线明显承压' : pct > 0 ? '当日小幅走强' : pct < 0 ? '当日小幅走弱' : '当日价格持平';
  const range = typeof s.high === 'number' && typeof s.low === 'number' && s.high > s.low
    ? (s.price - s.low) / (s.high - s.low)
    : null;
  const position = range == null ? '' : range >= .7 ? '现价位于日内区间偏高位置' : range <= .3 ? '现价位于日内区间偏低位置' : '现价位于日内区间中部';
  let capital = '主力资金接口暂未返回有效数据';
  if(typeof s.mainNetInflow === 'number'){
    const direction = s.mainNetInflow >= 0 ? '净流入' : '净流出';
    const divergence = pct < 0 && s.mainNetInflow > 0
      ? '，股价收跌但资金净流入，显示有承接但尚未带动价格转强'
      : pct > 0 && s.mainNetInflow < 0
        ? '，股价上涨但资金净流出，需留意上涨持续性'
        : '';
    capital = `主力${direction}${money(Math.abs(s.mainNetInflow))}${typeof s.mainNetPct === 'number' ? `，占成交额${formatPct(Math.abs(s.mainNetPct))}` : ''}${divergence}`;
  }
  return `${s.name} 今日${formatPct(pct)}，${trend}${position ? `，${position}` : ''}。${capital}。成交额${money(s.amount)}，流通市值${marketCapValue(s.floatMarketCap)}。`;
}

function reliableIndustry(value){
  const text = String(value || '').trim();
  return /^(线上搜索|待确认|其他\s*\/\s*待确认|命令指定代码)?$/.test(text) ? '' : text;
}

function labelNameFromCommand(command){
  const input = String(command || '').trim();
  const match = input.match(/(?:查找|寻找|搜索|生成)?\s*A?股?\s*(?:整个)?\s*([\u4e00-\u9fa5A-Za-z0-9]{2,16}?)(?:整个)?(?:行业|板块|概念|产业链)/i);
  const raw = match?.[1] || input;
  const cleaned = raw
    .replace(/A股|股票|整个|全行业|行业|板块|概念|产业链|产业|相关|公司|标的/g, '')
    .replace(/查找|寻找|搜索|生成|更新|按照|类型|分区|列出|龙头|待突破|已突破|重点关注|待回调|当前价格|最新情况|原因/g, '')
    .replace(/[，。、“”‘’：:；;,.!?！？\s]/g, '')
    .trim();
  return cleaned.slice(0, 12) || '自定义关注';
}

function renderCompanyProfile(code, result, fallbackStock){
  const box = document.querySelector(`[data-profile-for="${code}"]`);
  if(!box) return;
  const profile = result?.profile || {};
  const industry = reliableIndustry(profile.industry) || reliableIndustry(fallbackStock.sector) || '暂未获取到可靠行业数据';
  const tags = (profile.tags || []).filter(tag => tag && tag !== industry).slice(0, 8);
  const industryBox = document.querySelector(`[data-industry-for="${code}"]`);
  const sectorBox = document.querySelector(`[data-detail-sector="${code}"]`);
  if(industryBox) industryBox.innerHTML = `<b>行业 / 分类：</b>${escapeHtml(industry)}`;
  if(sectorBox) sectorBox.textContent = industry === '暂未获取到可靠行业数据' ? '' : industry;
  box.innerHTML = `<p><b>所属行业：</b>${escapeHtml(industry)}</p>
    ${tags.length ? `<p><b>产业 / 概念：</b>${tags.map(escapeHtml).join('、')}</p>` : ''}
    ${profile.business ? `<p><b>主营/产业：</b>${escapeHtml(profile.business)}</p>` : ''}
    ${profile.products ? `<p><b>主营构成：</b>${escapeHtml(profile.products)}</p>` : ''}
    ${profile.summary ? `<p><b>公司情况：</b>${escapeHtml(profile.summary)}</p>` : ''}
    ${!profile.business && !profile.products && !profile.summary ? '<div class="note inline-note">已获取实际行业和产业板块；公司主营明细源当前不可用，不展示推测内容。</div>' : ''}
    <p><b>资料来源：</b>${escapeHtml(profile.source || '本地分析/接口补充')}</p>`;
}

function stockMarketContext(s){
  const market = latestMarketOverview;
  if(!market) return '大盘实时数据正在加载，完成后将自动补充联动分析。';
  const indices = market.indices || [];
  const validChanges = indices.map(item => Number(item.changePct)).filter(Number.isFinite);
  const indexAverage = validChanges.length ? validChanges.reduce((sum, value) => sum + value, 0) / validChanges.length : null;
  const stockChange = Number(s.changePct);
  const relative = Number.isFinite(stockChange) && indexAverage != null
    ? stockChange >= indexAverage + 1 ? '明显强于大盘' : stockChange <= indexAverage - 1 ? '明显弱于大盘' : '与大盘表现接近'
    : '相对强弱待行情补充';
  const profileIndustry = reliableIndustry(detailProfileCache.get(s.code)?.profile?.industry);
  const industry = profileIndustry || reliableIndustry(s.sector);
  const relatedSector = [...(market.sectors || []), ...(market.weakSectors || [])].find(item => {
    const name = String(item.name || '');
    return industry && name && (name.includes(industry) || industry.includes(name));
  });
  const signalDate = s.cycleDate || market.tradeDate;
  const sessions = typeof cycleSessions==='undefined' ? null : cycleSessions[signalDate];
  const breadth = market.breadth || {};
  const indexText = indices.slice(0, 3).map(item => `${item.name || item.code || '指数'}${formatPct(item.changePct)}`).join('、') || '指数数据暂缺';
  const sectorText = relatedSector ? `${relatedSector.name}${formatPct(relatedSector.changePct)}${relatedSector.leader ? `，领涨 ${relatedSector.leader}` : ''}` : `${industry || '所属行业'}暂未进入板块轮动前列`;
  const periods = Object.entries(sessions || {}).filter(([,rows])=>rows.some(row=>row.code===s.code)).map(([h])=>'T+'+h);
  const signalText = sessions ? signalDate+' 周期入选：'+(periods.join('、') || '无') : '三周期信号待更新';
  const marketNews = String(market.newsContext?.summary || '市场消息面暂未返回有效摘要').replace(/[。；;]+$/, '');
  const updatedAt = market.fetchedAt ? new Date(market.fetchedAt).toLocaleString('zh-CN', {hour12:false}) : '--';
  return `${indexText}；上涨${breadth.up ?? '--'}家、下跌${breadth.down ?? '--'}家。个股${relative}；板块表现：${sectorText}；${signalText}。市场消息：${marketNews}。大盘更新时间：${updatedAt}。`;
}

function humanStrategyName(id){
  const map = humanStrategyName.map ||= {
    'trend-breakout':'趋势突破',
    'consolidation-breakout':'横盘整理突破',
    'first-pullback':'首次缩量回踩',
    'rebound':'超跌反弹',
    'sector-rotation':'板块轮动共振',
    'growth-quality':'质量成长',
    'high-tight-flag-shadow':'高位窄旗形（影子）',
    'leader-reversal-shadow':'龙头分歧回封（影子）',
    'first-negative-reversal-shadow':'首阴反包（影子）',
    'legacy-v18':'经典趋势模型'
  };
  const raw = String(id || '').trim();
  if(!raw) return '--';
  const [base, variant] = raw.split('/');
  const label = map[base] || base;
  return variant ? `${label}·${variant === 'base' ? '基础版' : variant === 'extended' ? '扩展版' : variant}` : label;
}

function resolveClientHoldingProfile(s, result){
  const a = result?.analysis || {};
  const existing = a.holdingProfile || result?.investmentAnalysis?.holdingProfile || s?.holdingProfile;
  if(existing?.profiles?.length === 3) return existing;
  const codeClean = String(s?.code || '').slice(-6);
  const isKe = /^68[89]/.test(codeClean);
  const isChuang = /^30[01]/.test(codeClean);
  const boardName = isKe ? '科创板' : isChuang ? '创业板' : '主板';
  const chaseCap = isKe || isChuang ? 9 : 6;
  const tech = Number.isFinite(Number(a.score)) ? Number(a.score) : 55;
  const canslim = Number.isFinite(Number(result?.investmentAnalysis?.canslim?.score)) ? Number(result.investmentAnalysis.canslim.score) : null;
  const finQuality = Number.isFinite(Number(result?.financialAnalysis?.quality?.score)) ? Number(result.financialAnalysis.quality.score) : null;
  const flowIn = Number(result?.fundFlowPeriod?.mainNetInflow || s?.mainNetInflow || 0) > 0;
  const blocked = result?.riskProfile?.status === 'risk' || a.entryAssessment?.tone === 'negative';
  const shortScore = Math.max(0, Math.min(100, Math.round(tech * 0.65 + (flowIn ? 22 : 10) + (a.entryAssessment?.allowed ? 10 : 0) - (blocked ? 25 : 0))));
  const medScore = Math.max(0, Math.min(100, Math.round(tech * 0.55 + (flowIn ? 20 : 10) + (Number(a.ma20) >= Number(a.ma30) ? 18 : 8) - (blocked ? 25 : 0))));
  const longScore = finQuality != null || canslim != null
    ? Math.max(0, Math.min(100, Math.round(((finQuality ?? 55) * 0.45) + ((canslim ?? 55) * 0.35) + (Number(a.ma30) >= Number(a.ma60) ? 18 : 8) - (blocked ? 25 : 0))))
    : Math.max(0, Math.min(100, Math.round(tech * 0.45 + 15)));
  const savedPrimary = stockHoldingPeriod(s, result);
  const primary = /^(长期|中长线)/.test(savedPrimary) ? '长期'
    : /^(中期|波段)/.test(savedPrimary) ? '中期'
      : /^(短期|短线)/.test(savedPrimary) ? '短期'
        : medScore >= shortScore && medScore >= longScore ? '中期' : shortScore >= longScore ? '短期' : '长期';
  const earliestSell = a.activePlan?.earliestSellDate || a.tradePlan?.earliestSellDate || '下一交易日';
  return {
    primary,
    displayLabel:savedPrimary || primary,
    sessionGuide:{ windowLabel:a.executionTiming?.label || '' },
    profiles:[
      {
        key:'short', label:'短期', days:'1-3个交易日', score:shortScore, qualified:!blocked && shortScore >= 70,
        rating:blocked ? '暂缓介入' : shortScore >= 70 ? '适宜介入' : shortScore >= 58 ? '蓄势观察' : '谨慎观望',
        basis:`技术评分 ${tech} · ${flowIn ? '主力资金偏流入' : '资金待确认'} · ${boardName}盘中>+${chaseCap}%禁追`,
        tPlusOneWindow:`A股T+1当日买入最早 ${earliestSell} 可卖；优先尾盘14:30后确认承接或突破有效性`,
        takeProfit:'次日冲高+3%~+6%分批兑现，不恋战隔日情绪退潮',
        stopRule:`T+3时间止损：满3个交易日不脱离成本或跌破支撑${a.supportPrice ? '¥' + Number(a.supportPrice).toFixed(2) : 'MA5'}果断离场`
      },
      {
        key:'medium', label:'中期', days:'5-20个交易日', score:medScore, qualified:!blocked && medScore >= 65,
        rating:blocked ? '趋势受阻' : medScore >= 65 ? '适宜波段' : medScore >= 55 ? '回踩观察' : '等待趋势',
        basis:`均线结构（${a.maAlignment || '待确认'}）· 阶段资金与箱体位置综合评估`,
        tPlusOneWindow:'回踩MA10/MA20或箱体下沿缩量企稳分批建仓，当日新仓受T+1锁定不可日内做T清仓',
        takeProfit:'波段目标+10%~+18%或触及上方结构阻力位减半仓推保护',
        stopRule:`连续2日收盘跌破MA20${a.ma20 ? '（¥' + Number(a.ma20).toFixed(2) + '）' : ''}或箱底止损退出`
      },
      {
        key:'long', label:'长期', days:'60-120个交易日', score:longScore, qualified:!blocked && finQuality != null && longScore >= 68,
        rating:finQuality == null ? '财报待完整核验' : longScore >= 68 ? '价值配置观察' : '暂不具备长拿条件',
        basis:finQuality != null ? `财务质量 ${finQuality}/100 · CANSLIM ${canslim ?? '--'}/100 · 最新期 ${result?.financialAnalysis?.latestReport || '--'}` : '缺少完整多季度财报序列，仅作趋势参考',
        tPlusOneWindow:'仅在估值合理且MA60走平上行阶段逢调整分批配置，不在情绪高潮期追涨建长仓',
        takeProfit:'基本面景气延续则沿MA60波段持有，估值进入高估区逐步兑现',
        stopRule:`单季业绩明显恶化、存在减持解禁冲击或有效跌破MA60${a.ma60 ? '（¥' + Number(a.ma60).toFixed(2) + '）' : ''}离场`
      }
    ]
  };
}

function resolveClientDiagnosis(s, result){
  const a = result?.analysis || {};
  if(a.diagnosis?.dimensions?.length === 6) return a.diagnosis;
  const codeClean = String(s?.code || '').slice(-6);
  const isKe = /^68[89]/.test(codeClean);
  const isChuang = /^30[01]/.test(codeClean);
  const boardRule = isKe
    ? '科创板（科）：±20%涨跌幅 · 200股起买、1股递增 · 盘中涨幅>+9%严禁追高'
    : isChuang
      ? '创业板（创）：±20%涨跌幅 · 100股整数倍 · 盘中涨幅>+9%严禁追高'
      : '主板：±10%涨跌幅 · 100股整数倍 · 盘中涨幅>+6%严禁追高';
  const tech = Number.isFinite(Number(a.score)) ? Number(a.score) : 50;
  const breakout = a.breakoutPotential || a.consolidationBreakout || {};
  const flow = result?.fundFlowPeriod;
  const fin = result?.financialAnalysis;
  const canslim = result?.investmentAnalysis?.canslim;
  const val = result?.investmentAnalysis?.value;
  const risk = result?.riskProfile;
  const trendScore = Math.max(0, Math.min(100, Math.round(tech)));
  const structureScore = Math.max(0, Math.min(100, Math.round(
    (breakout?.score ?? breakout?.technicalScore ?? tech) * 0.7 + (a.accumulationSetup?.passed ? 25 : 12)
  )));
  const flowNet = Number(flow?.mainNetInflow ?? s?.mainNetInflow ?? NaN);
  const capScore = Number.isFinite(flowNet) ? (flowNet > 0 ? 78 : 36) : null;
  const marketUp = Number(latestMarketOverview?.breadth?.up || 0);
  const marketDown = Number(latestMarketOverview?.breadth?.down || 0);
  const resScore = marketUp + marketDown ? Math.max(0, Math.min(100, Math.round(35 + marketUp / (marketUp + marketDown) * 52))) : 60;
  const fundParts = [fin?.quality?.score, canslim?.score, val?.valuationScore].map(Number).filter(Number.isFinite);
  const fundScore = fundParts.length ? Math.round(fundParts.reduce((x, y) => x + y, 0) / fundParts.length) : null;
  const riskScore = risk?.status === 'risk' ? 28 : risk?.status === 'clear' ? 84 : 60;
  const bullPoints = [];
  const riskPoints = [];
  if(trendScore >= 70) bullPoints.push(`技术趋势偏强（评分 ${trendScore}/100 · ${a.maAlignment || '均线偏多'}）`);
  else if(trendScore < 50) riskPoints.push(`技术评分偏弱（${trendScore}/100），等待均线走平修复`);
  if(a.accumulationSetup?.passed) bullPoints.push(`底部吸筹结构成立（温和放量 ${a.accumulationSetup.volumeSurgeCount || 3} 次）`);
  if(breakout?.available && breakout?.boxDays) bullPoints.push(`近${breakout.boxDays}日箱体(${yuan(breakout.boxLow)}-${yuan(breakout.boxHigh)}) · ${breakout.status || '蓄势'}`);
  if(Number.isFinite(flowNet) && flowNet > 0) bullPoints.push(`主力资金净流入 ${money(flowNet)}`);
  else if(Number.isFinite(flowNet) && flowNet < 0) riskPoints.push(`主力资金净流出 ${money(Math.abs(flowNet))}`);
  if(risk?.status === 'clear') bullPoints.push('未来半年无ST、减持计划或限售解禁硬风险');
  else if(risk?.status === 'risk') riskPoints.push(`公司风险预警：${risk.summary || '存在减持/解禁/ST风险'}`);
  for(const ctxRisk of a.entryAssessment?.contextRisks || []){
    if(riskPoints.length < 4) riskPoints.push(`外部环境约束：${ctxRisk}`);
  }
  if(!bullPoints.length) bullPoints.push('当前处于条件等待阶段，右侧信号确认前严控试错仓位');
  if(!riskPoints.length) riskPoints.push('暂未触发硬性排除项，须遵守计划最高限价与止损纪律');
  const toneOf = v => v == null ? 'neutral' : v >= 68 ? 'positive' : v >= 45 ? 'warning' : 'negative';
  return {
    boardRule,
    bullPoints:bullPoints.slice(0, 4),
    riskPoints:riskPoints.slice(0, 4),
    dimensions:[
      { key:'trend', label:'趋势与均线', score:trendScore, tone:toneOf(trendScore), status:trendScore >= 70 ? '均线偏多' : trendScore >= 50 ? '震荡修复' : '趋势承压', detail:`${a.maAlignment || '均线待确认'} · 近5/20/60日 ${formatPct(a.return5)} / ${formatPct(a.return20)} / ${formatPct(a.return60)}` },
      { key:'structure', label:'量价与形态', score:structureScore, tone:toneOf(structureScore), status:breakout?.status || (a.accumulationSetup?.passed ? '吸筹成立' : '形态观察'), detail:`量比 ${formatNumber(a.volumeRatio)}${breakout?.boxDays ? ` · ${breakout.boxDays}日箱体` : ''}` },
      { key:'capital', label:'主力资金', score:capScore, tone:toneOf(capScore), status:a.capitalSetupAssessment?.status || (capScore == null ? '资金待核验' : flowNet > 0 ? '主力净流入' : '主力净流出'), detail:flow?.days ? `近${flow.days}日净额 ${money(flow.mainNetInflow)}（流入${flow.positiveDays ?? '--'}日）` : (typeof s?.mainNetInflow === 'number' ? `当日主力净额 ${money(s.mainNetInflow)}` : '主力资金待核验') },
      { key:'resonance', label:'板块与大盘', score:resScore, tone:toneOf(resScore), status:resScore >= 68 ? '环境偏暖' : resScore >= 45 ? '震荡分化' : '环境偏弱', detail:latestMarketOverview?.breadth ? `上涨${latestMarketOverview.breadth.up} / 下跌${latestMarketOverview.breadth.down}` : '等待大盘联动快照' },
      { key:'fundamental', label:'基本面与估值', score:fundScore, tone:toneOf(fundScore), status:fundScore == null ? '财报待核验' : fundScore >= 70 ? '质量优良' : '基本面中性', detail:`质量 ${fin?.quality?.score ?? '--'} · CANSLIM ${canslim?.score ?? '--'} · PE ${s?.peRatio != null ? formatNumber(s.peRatio,1) : '--'}` },
      { key:'risk', label:'风控与T+1纪律', score:riskScore, tone:toneOf(riskScore), status:risk?.status === 'risk' ? '存在公司风险' : risk?.status === 'clear' ? '风控通过' : '待核验', detail:risk?.summary || '遵守A股T+1隔日可卖与止损铁律' }
    ]
  };
}

function investmentAnalysisHtml(result){
  const investment = result?.investmentAnalysis;
  const financial = result?.financialAnalysis;
  if(!investment && !financial) return '<div class="note inline-note">财务与 CANSLIM 数据源不可用，本次仅展示技术分析，不补造财务评分。</div>';
  const canslim = investment?.canslim;
  const dimensions = canslim?.dimensions || [];
  const dimensionRows = dimensions.map(item => `<tr><td><b>${escapeHtml(item.key)} · ${escapeHtml(item.label)}</b></td><td>${item.available ? `<span class="badge ${Number(item.score)/Math.max(1,Number(item.max)) >= 0.7 ? 'b-green' : Number(item.score)/Math.max(1,Number(item.max)) >= 0.45 ? 'b-amber' : 'b-red'}">${escapeHtml(item.score)}/${escapeHtml(item.max)}</span>` : '<span class="badge b-gray">数据不足</span>'}</td><td>${escapeHtml(item.evidence || '--')}</td></tr>`).join('');
  const value = investment?.value || {};
  const confidence = investment?.dataConfidence;
  const confidenceText = confidence
    ? `${confidence.label} ${confidence.available}/${confidence.total}${confidence.missing?.length ? `（缺失：${confidence.missing.join('、')}）` : ''}`
    : '待评估';
  const quality = value.quality || financial?.quality || {};
  const financialRows = (financial?.rows || []).map(row => `<tr><td>${escapeHtml(row.report || '--')}</td><td>${row.eps == null ? '--' : formatNumber(row.eps,2)}</td><td class="${pctClass(row.epsGrowth)}">${row.epsGrowth == null ? '--' : formatPct(row.epsGrowth)}</td><td class="${pctClass(row.revenueGrowth)}">${row.revenueGrowth == null ? '--' : formatPct(row.revenueGrowth)}</td><td class="${pctClass(row.profitGrowth)}">${row.profitGrowth == null ? '--' : formatPct(row.profitGrowth)}</td><td>${row.roe == null ? '--' : formatPct(row.roe)}</td><td>${row.cashPerShare == null ? '--' : formatNumber(row.cashPerShare,2)}</td></tr>`).join('');
  const risks = financial?.hardRisks || [];
  const qualityScore = quality.score !== null && quality.score !== '' && Number.isFinite(Number(quality.score))
    ? `${escapeHtml(quality.score)}/100` : '未评分';
  const financialRiskHtml = !financial
    ? '<p><b>财务红旗：</b>未核验，财务接口暂时不可用。</p>'
    : risks.length
      ? `<p class="financial-risk"><b>财务红旗：</b>${risks.map(escapeHtml).join('；')}。</p>`
      : '<p class="financial-safe"><b>财务红旗：</b>当前已获取指标未触发硬性恶化条件；仍不等于财务无风险。</p>';
  const fp = investment?.fundamentalProfile || result?.analysis?.fundamentalProfile || null;
  const fundamentalDeepHtml = typeof fundamentalDeepSectionHtml === 'function' ? fundamentalDeepSectionHtml(fp) : '';
  return `<section class="investment-framework">
    <div class="detail-section-head">
      <h3>股票基本盘、CANSLIM 与价值质量分析</h3>
      <span>最新财报期：<b>${escapeHtml(financial?.latestReport || fp?.latestReport || '待核验')}</b> · 数据源：${escapeHtml(financial?.source || value.source || fp?.source || '--')}</span>
    </div>
    ${fundamentalDeepHtml}
    <div class="value-kpi-strip">
      <div><span>CANSLIM 归一化</span><b>${escapeHtml(canslim?.score ?? '--')}<small>/100（${escapeHtml(canslim?.available ?? 0)}/${escapeHtml(canslim?.total ?? 7)}维）</small></b></div>
      <div><span>价值综合分</span><b>${escapeHtml(value.score ?? '--')}<small>/100</small></b></div>
      <div><span>财务质量分</span><b>${qualityScore}</b></div>
      <div><span>估值合理度</span><b>${escapeHtml(value.valuationScore ?? '--')}<small>/100</small></b></div>
      <div><span>动态 PE / PB</span><b>${value.pe == null ? '--' : formatNumber(value.pe,1)} / ${value.pb == null ? '--' : formatNumber(value.pb,1)}</b></div>
    </div>
    <div class="value-summary">
      ${financialRiskHtml}
      <p><b>质量依据：</b>${escapeHtml(quality.evidence || '财务接口暂时不可用，本次不生成财务质量评分')}；<b>数据可信度：</b>${escapeHtml(confidenceText)}。</p>
      <p><b>估值与DCF说明：</b>${escapeHtml(value.dcf?.evidence || '数据不可用')}。${escapeHtml(canslim?.note || '缺失项不推测。')}</p>
      <p><b>护城河核验说明：</b>${escapeHtml(value.moat?.evidence || '数据不可用')}（原始得分 ${escapeHtml(canslim?.rawScore ?? '--')}/${escapeHtml(canslim?.availableMax ?? '--')}，口径：${escapeHtml(canslim?.scope || '个股实时分析')}）。</p>
    </div>
    <div class="framework-tables-stack">
      <div>
        <h4 class="subtable-title">CANSLIM 七维成长与供需拆解</h4>
        <div class="framework-table-wrap"><table class="framework-table"><thead><tr><th>维度</th><th>得分</th><th>真实数据依据</th></tr></thead><tbody>${dimensionRows || '<tr><td colspan="3">CANSLIM数据不足</td></tr>'}</tbody></table></div>
      </div>
      <div>
        <h4 class="subtable-title">近期财报核心指标序列</h4>
        <div class="framework-table-wrap"><table class="framework-table financial-table"><thead><tr><th>报告期</th><th>EPS</th><th>EPS同比</th><th>营收同比</th><th>净利同比</th><th>ROE</th><th>经营现金流/股</th></tr></thead><tbody>${financialRows || '<tr><td colspan="7">季度财务序列不可用</td></tr>'}</tbody></table></div>
      </div>
    </div>
  </section>`;
}

function resolveClientModuleLeader(s, result){
  const existing = result?.analysis?.moduleLeaderProfile || result?.investmentAnalysis?.moduleLeaderProfile || s?.moduleLeaderProfile;
  if(existing && existing.available) return existing;
  const market = typeof latestMarketOverview === 'undefined' ? null : latestMarketOverview;
  const industry = (typeof reliableIndustry === 'function' ? reliableIndustry(detailProfileCache?.get?.(s?.code)?.profile?.industry) || reliableIndustry(s?.industry || s?.sector) : '') || s?.industry || '';
  const allSectors = [...(market?.sectors || []), ...(market?.weakSectors || [])];
  const matched = allSectors.find(sec => industry && sec?.name && (sec.name === industry || sec.name.includes(industry) || industry.includes(sec.name)));
  if(!matched){
    return existing || {
      available:false, moduleName:industry || '模块待确认', conceptModules:[], moduleStatus:'模块待匹配', modulePhase:'待核验',
      moduleScore:null, moduleNetInflow:null, moduleChangePct:null, moduleUpRatioPct:null,
      isLeader:s?.type === '龙头', role:s?.type === '龙头' ? '行业核心龙头' : '独立个股观察', tier:s?.type === '龙头' ? 'leader' : 'follower',
      rankByChange:null, rankByAmount:null, memberCount:null, excessVsModulePct:null, benchmarkLeaders:[]
    };
  }
  const sChange = Number(s?.changePct);
  const mChange = Number(matched.changePct ?? matched.averageChangePct);
  const excess = Number.isFinite(sChange) && Number.isFinite(mChange) ? Number((sChange - mChange).toFixed(2)) : null;
  const isLeaderName = matched.leader && s?.name && String(matched.leader).trim() === String(s.name).trim();
  const leaders = matched.moduleLeaders || {};
  const isCodeLeader = s?.code && [leaders.momentumLeader?.code, leaders.capacityLeader?.code, leaders.capitalLeader?.code].includes(String(s.code).slice(-6));
  const isLeader = Boolean(isLeaderName || isCodeLeader || s?.type === '龙头');
  const role = leaders.momentumLeader?.code === String(s?.code || '').slice(-6) || isLeaderName ? '板块领涨龙头'
    : leaders.capacityLeader?.code === String(s?.code || '').slice(-6) ? '板块容量中军'
      : leaders.capitalLeader?.code === String(s?.code || '').slice(-6) ? '板块资金龙头'
        : isLeader ? '行业核心龙头'
          : excess !== null && excess >= 1.2 ? '板块前排强势'
            : excess !== null && excess <= -1.5 ? '板块后排掉队' : '板块中位跟随';
  const modScore = Number.isFinite(Number(matched.rotationScore)) ? Math.round(Number(matched.rotationScore)) : null;
  const modInflow = !matched.capitalEstimated && !matched.capitalStale && Number.isFinite(Number(matched.mainNetInflow)) ? Number(matched.mainNetInflow) : null;
  const modStatus = modInflow !== null && modInflow < 0 && (modScore ?? 50) < 44 ? '资金退潮模块'
    : (modInflow !== null ? modInflow > 0 : (modScore ?? 50) >= 68) && (modScore ?? 50) >= 68 ? '主线领涨模块'
      : modInflow !== null && modInflow > 0 ? '资金回流模块' : '存量轮动模块';
  const benchmarkLeaders = [
    leaders.momentumLeader?.name ? {type:'领涨龙头', ...leaders.momentumLeader} : (matched.leader ? {type:'领涨代表', name:matched.leader, changePct:null} : null),
    leaders.capacityLeader?.name && leaders.capacityLeader.code !== leaders.momentumLeader?.code ? {type:'容量中军', ...leaders.capacityLeader} : null,
    leaders.capitalLeader?.name && ![leaders.momentumLeader?.code, leaders.capacityLeader?.code].includes(leaders.capitalLeader.code) ? {type:'资金龙头', ...leaders.capitalLeader} : null
  ].filter(Boolean);
  return {
    available:true, moduleName:matched.name, conceptModules:(s?.themeRegimes || []).filter(r => r.boardType === 'concept').map(r => r.name).slice(0, 4),
    moduleStatus:modStatus, modulePhase:matched.rotationPhase?.phase || matched.rotationState || '轮动观察',
    moduleScore:modScore, moduleNetInflow:modInflow, moduleChangePct:Number.isFinite(mChange) ? mChange : null,
    moduleUpRatioPct:Number.isFinite(Number(matched.upRatio)) ? Math.round(Number(matched.upRatio) * 100) : null,
    isLeader, role, tier:isLeader ? 'leader' : excess !== null && excess >= 1.2 ? 'core' : excess !== null && excess <= -1.5 ? 'laggard' : 'follower',
    rankByChange:null, rankByAmount:null, memberCount:matched.count || matched.memberCodes?.length || null, excessVsModulePct:excess, benchmarkLeaders
  };
}

function macroModuleLeaderHtml(s, result){
  const a = result?.analysis || {};
  const market = typeof latestMarketOverview === 'undefined' ? null : latestMarketOverview;
  const env = a.marketEnvironmentProfile || result?.investmentAnalysis?.marketEnvironment || {};
  const capFlow = env.marketCapitalFlow?.available ? env.marketCapitalFlow : market?.marketCapitalFlow;
  const sent = env.marketSentiment?.available ? env.marketSentiment : market?.marketSentiment;
  const breadth = market?.breadth || {};
  const up = Number(breadth.up || 0), down = Number(breadth.down || 0);
  const upRatioPct = sent?.upRatioPct ?? (up + down > 0 ? Number((up / (up + down) * 100).toFixed(1)) : null);
  const sentCycle = sent?.cycle || (upRatioPct === null ? '情绪待核验' : upRatioPct < 25 ? '冰点恐慌期' : upRatioPct < 43 ? '分化退潮期' : upRatioPct >= 74 ? '高潮亢奋期' : upRatioPct >= 58 ? '主升活跃期' : '良性轮动期');
  const sentScore = sent?.score ?? (upRatioPct !== null ? Math.round(upRatioPct) : null);
  const posCap = sent?.positionCapPct ?? (sentCycle === '冰点恐慌期' ? 25 : sentCycle === '分化退潮期' ? 40 : sentCycle === '主升活跃期' ? 80 : 60);
  const sentTone = ['主升活跃期','良性轮动期'].includes(sentCycle) ? 'b-green' : sentCycle === '冰点恐慌期' ? 'b-red' : 'b-amber';

  const capState = capFlow?.state || (market?.turnover ? '板块资金汇总中' : '大盘资金待核验');
  const capTone = capFlow?.tone === 'positive' ? 'b-green' : capFlow?.tone === 'negative' ? 'b-red' : 'b-amber';
  const capMainVal = capFlow?.totalMainNetInflow != null ? `${capFlow.totalMainNetInflow >= 0 ? '+' : '-'}${money(Math.abs(capFlow.totalMainNetInflow))}` : (market?.turnover ? `总成交 ${money(market.turnover)}` : '--');
  const capDetail = capFlow?.available
    ? `${capFlow.inflowSectorCount}/${capFlow.totalSectorCount}个模块净流入（${capFlow.inflowSectorRatioPct}%）· ${capFlow.styleBias || '结构均衡'}`
    : (market?.fundSectors?.[0]?.name ? `领入方向：${market.fundSectors.slice(0, 2).map(x => x.name).join('、')}` : '等待全行业主力资金快照');

  const ml = resolveClientModuleLeader(s, result);
  const modTone = ml.moduleStatus === '主线领涨模块' || ml.moduleStatus === '资金回流模块' ? 'b-green'
    : ml.moduleStatus === '资金退潮模块' ? 'b-red' : 'b-amber';
  const roleTone = ml.isLeader ? 'b-red' : ml.tier === 'core' ? 'b-green' : ml.tier === 'laggard' ? 'b-gray' : 'b-blue';
  const rankStr = ml.rankByChange != null && ml.memberCount
    ? `涨幅第 ${ml.rankByChange}/${ml.memberCount} 名${ml.rankByAmount != null ? ` · 成交第 ${ml.rankByAmount} 名` : ''}`
    : ml.excessVsModulePct != null ? `较模块均值超额 ${formatPct(ml.excessVsModulePct)}` : '同业横截面待对齐';
  const benchStr = (ml.benchmarkLeaders || []).length
    ? ml.benchmarkLeaders.map(b => `${b.type}：${b.name}${b.changePct != null ? `(${formatPct(b.changePct)})` : ''}`).join(' ｜ ')
    : '模块标杆龙头待实时快照确认';

  return `<section class="macro-leader-section">
    <div class="detail-section-head">
      <h4>大盘资金流向 · 市场情绪 · 模块与龙头身位联动</h4>
      <span>${sent?.routingAdvice ? escapeHtml(sent.routingAdvice) : '自上而下核验：大盘资金 → 情绪周期 → 主线模块 → 龙头身位'}</span>
    </div>
    <div class="macro-leader-grid">
      <div class="macro-leader-card">
        <div class="macro-leader-top"><span>大盘主力资金</span><em class="badge ${capTone}">${escapeHtml(capState)}</em></div>
        <b class="${capFlow?.totalMainNetInflow != null ? pctClass(capFlow.totalMainNetInflow) : ''}">${escapeHtml(capMainVal)}</b>
        <small>${escapeHtml(capDetail)}</small>
      </div>
      <div class="macro-leader-card">
        <div class="macro-leader-top"><span>市场情绪温度</span><em class="badge ${sentTone}">${escapeHtml(sentCycle)}</em></div>
        <b>${sentScore != null ? `${escapeHtml(sentScore)}/100` : '--'} <small>建议总仓位≤${escapeHtml(posCap)}%</small></b>
        <small>${upRatioPct !== null ? `上涨率 ${escapeHtml(upRatioPct)}%（涨${escapeHtml(up)}/跌${escapeHtml(down)}）` : '宽度待核验'}${sent?.openedLimitRate != null ? ` · 炸板率 ${escapeHtml(sent.openedLimitRate)}%` : ''}</small>
      </div>
      <div class="macro-leader-card">
        <div class="macro-leader-top"><span>所属模块定位</span><em class="badge ${modTone}">${escapeHtml(ml.moduleStatus)}</em></div>
        <b>${escapeHtml(ml.moduleName)}${ml.moduleChangePct != null ? ` <small class="${pctClass(ml.moduleChangePct)}">${formatPct(ml.moduleChangePct)}</small>` : ''}</b>
        <small>${ml.moduleNetInflow != null ? `模块主力${ml.moduleNetInflow >= 0 ? '净流入' : '净流出'} ${money(Math.abs(ml.moduleNetInflow))} · ` : ''}${ml.moduleScore != null ? `轮动分 ${escapeHtml(ml.moduleScore)}` : '阶段观察'}${ml.conceptModules?.length ? ` · 概念：${escapeHtml(ml.conceptModules.slice(0, 2).join('、'))}` : ''}</small>
      </div>
      <div class="macro-leader-card">
        <div class="macro-leader-top"><span>个股龙头身位</span><em class="badge ${roleTone}">${escapeHtml(ml.role)}</em></div>
        <b>${escapeHtml(rankStr)}</b>
        <small>${escapeHtml(benchStr)}</small>
      </div>
    </div>
  </section>`;
}

function abnormalMovementDetailHtml(s, result){
  const anomaly = typeof resolveStockAbnormalMovement === 'function'
    ? resolveStockAbnormalMovement(s, result)
    : (result?.analysis?.abnormalMovement || s?.abnormalMovement || {active:false, policy:{rules:[], metrics:{}}, tapeSignals:[], metrics:{}});
  const m = anomaly.metrics || {};
  const p = anomaly.policy || {};
  const pm = p.metrics || m;
  const isTriggered = anomaly.policyStatus === 'triggered' || anomaly.badgeTone === 'policy-triggered';
  const isNear = !isTriggered && (anomaly.policyStatus === 'near' || anomaly.badgeTone === 'policy-near');
  const statusBadge = isTriggered
    ? '<span class="board-badge abnormal-badge abnormal-policy-triggered">异</span> '
    : isNear ? '<span class="board-badge abnormal-badge abnormal-policy-near">异</span> ' : '';
  const dirLabel = isTriggered ? `红紫异 · ${anomaly.primaryType || p.primaryType || '已触发政策监控异动'}`
    : isNear ? `琥珀异 · ${anomaly.primaryType || p.primaryType || '1板内临近政策监控异动'}`
      : '未触发政策监控异动';
  const dirTone = isTriggered ? 'b-red' : isNear ? 'b-amber' : 'b-gray';
  const panelCls = isTriggered ? 'is-active is-policy-triggered' : isNear ? 'is-active is-policy-near' : '';
  const threshold3 = Number(pm.threshold3 ?? 20);
  const dev3Pct = Math.min(100, Math.round((Math.abs(Number(pm.dev3 || 0)) / Math.max(1, threshold3)) * 100));
  const dev10Pct = Math.min(100, Math.round((Math.max(0, Number(pm.dev10 || 0)) / 100) * 100));
  const dev30Pct = Math.min(100, Math.round((Math.max(0, Number(pm.dev30 || 0)) / 200) * 100));
  const next3UpText = pm.nextDayTriggerUpPct == null ? '待补充'
    : pm.nextDayTriggerUpPct <= 0 ? `已越过3日线(${formatPct(pm.nextDayTriggerUpPct)})`
      : `次日再涨 +${formatNumber(pm.nextDayTriggerUpPct, 2)}%`;
  const next3TargetText = pm.nextDayTriggerUpPrice != null ? `目标价 ¥${formatNumber(pm.nextDayTriggerUpPrice, 2)}` : '按次日偏离测算';
  const todayNearNote = !pm.triggered3 && pm.todayRemainUpPct != null && pm.todayRemainUpPct > 0 && pm.todayRemainUpPct <= Number(p.limitPct ?? m.limitPct ?? 10)
    ? `今日再涨 +${formatNumber(pm.todayRemainUpPct, 2)}% 即触线` : next3TargetText;
  const sev10Text = pm.triggeredSev10Up ? '已触发 +100% 严重异动'
    : pm.nextDaySev10UpPct != null ? `还差 +${formatNumber(pm.nextDaySev10UpPct, 1)}%（约${pm.sev10UpBoardsLeft ?? '--'}板）` : '待补充';
  const sev30Text = pm.triggeredSev30Up ? '已触发 +200% 严重异动'
    : pm.nextDaySev30UpPct != null ? `还差 +${formatNumber(pm.nextDaySev30UpPct, 1)}%（约${pm.sev30UpBoardsLeft ?? '--'}板）` : '待补充';

  const ruleRows = (p.rules || []).map(rule => {
    const badgeCls = rule.triggered ? 'b-red' : rule.near ? 'b-amber' : 'b-gray';
    const stateText = rule.triggered ? '已触发' : rule.near ? '1板内临近' : '安全';
    return `<tr>
      <td><b>${escapeHtml(rule.label || '--')}</b></td>
      <td>${escapeHtml(rule.benchmark || '--')}</td>
      <td>${escapeHtml(rule.measured || '--')}</td>
      <td>${escapeHtml(rule.threshold || '--')}</td>
      <td><b>${escapeHtml(rule.distanceText || '--')}</b></td>
      <td><span class="badge ${badgeCls}">${stateText}</span></td>
    </tr>`;
  }).join('');

  const mainNetText = m.mainNetInflow != null
    ? `${m.mainNetInflow >= 0 ? '+' : '-'}${money(Math.abs(m.mainNetInflow))}${m.mainNetPct != null ? ` (${formatPct(m.mainNetPct)})` : ''}`
    : (typeof s?.mainNetInflow === 'number' ? `${s.mainNetInflow >= 0 ? '+' : '-'}${money(Math.abs(s.mainNetInflow))}${typeof s.mainNetPct === 'number' ? ` (${formatPct(s.mainNetPct)})` : ''}` : '待核验');
  const tapeTags = (anomaly.tapeSignals || []).map(sig => `${sig.label}${sig.metric ? `(${sig.metric})` : ''}`).join(' · ');

  return `<section class="abnormal-detail-panel ${panelCls}" data-abnormal-panel-for="${escapeHtml(s.code)}">
    <div class="detail-section-head">
      <h4>${statusBadge}政策风控异动监测与触发距离测算</h4>
      <span><em class="badge ${dirTone}">${escapeHtml(dirLabel)}</em> · ${escapeHtml(p.board || m.board || 'A股')} 3日±${escapeHtml(threshold3)}% · 基准：${escapeHtml(p.benchmarkName || '待核验')}</span>
    </div>
    <div class="abnormal-t1-banner ${anomaly.hardBearishAnomaly || isTriggered ? 'danger' : isNear ? 'active' : ''}">
      <b>差多少触发政策监控异动：</b>${escapeHtml(anomaly.summary || p.distanceSummary || '')}${anomaly.tPlusOneRisk ? ` —— ${escapeHtml(anomaly.tPlusOneRisk)}` : ''}
    </div>
    <div class="abnormal-metrics-grid">
      <div>
        <span>3日异常波动偏离 (阈值 ±${escapeHtml(threshold3)}%)</span>
        <b class="${pctClass(pm.dev3)}">${pm.dev3 != null ? formatPct(pm.dev3) : '--'} <small>/ ±${escapeHtml(threshold3)}%</small></b>
        <progress class="policy-progress ${pm.triggered3 ? 'is-triggered' : (pm.near3Up || pm.near3Down) ? 'is-near' : ''}" max="100" value="${dev3Pct}"></progress>
      </div>
      <div>
        <span>次日触发3日异动距离</span>
        <b class="${pm.nextDayTriggerUpPct != null && pm.nextDayTriggerUpPct <= (p.limitPct ?? m.limitPct ?? 10) ? 'up' : ''}">${escapeHtml(next3UpText)}</b>
        <small class="muted">${escapeHtml(todayNearNote)}</small>
      </div>
      <div>
        <span>10日严重异动进度 (+100% / ${escapeHtml(pm.severe10Count ?? 4)}次)</span>
        <b class="${pctClass(pm.dev10)}">${pm.dev10 != null ? formatPct(pm.dev10) : '--'} <small>· 3日异动 ${pm.triggers10Up ?? 0}/${pm.severe10Count ?? 4}次</small></b>
        <progress class="policy-progress ${pm.triggeredSev10Up || pm.triggeredSev10Count ? 'is-triggered' : dev10Pct >= 70 ? 'is-near' : ''}" max="100" value="${dev10Pct}"></progress>
        <small class="muted">${escapeHtml(sev10Text)}</small>
      </div>
      <div>
        <span>30日严重异动进度 (+200%)</span>
        <b class="${pctClass(pm.dev30)}">${pm.dev30 != null ? formatPct(pm.dev30) : '--'}</b>
        <progress class="policy-progress ${pm.triggeredSev30Up ? 'is-triggered' : dev30Pct >= 75 ? 'is-near' : ''}" max="100" value="${dev30Pct}"></progress>
        <small class="muted">${escapeHtml(sev30Text)}</small>
      </div>
    </div>
    <div class="abnormal-signals-wrap">
      <table class="abnormal-signals-table">
        <thead><tr><th>规则维度</th><th>对应基准</th><th>当前实测</th><th>监管红线</th><th>差多少触发</th><th>状态</th></tr></thead>
        <tbody>${ruleRows || '<tr><td colspan="6" class="abnormal-calm-cell">暂无足够历史日线，仅依据当日与对应基准指数对比测算政策异动。</td></tr>'}</tbody>
      </table>
    </div>
    <div class="abnormal-tape-note">
      <b>盘口量价特征参考（不触发异标）：</b>涨幅 ${formatPct(m.changePct ?? s.changePct)} · 振幅 ${m.amplitude != null ? `${formatNumber(m.amplitude, 2)}%` : metricValue(s.amplitude, v => `${formatNumber(v, 2)}%`)} · 量比 ${m.volumeRatio != null ? `${formatNumber(m.volumeRatio, 2)}倍` : '--'} · 换手 ${m.turnoverRate != null ? `${formatNumber(m.turnoverRate, 2)}%` : metricValue(s.turnoverRate, v => `${formatNumber(v, 2)}%`)} · 主力净额 ${escapeHtml(mainNetText)}${tapeTags ? ` · 盘口特征：<b>${escapeHtml(tapeTags)}</b>` : ''}
    </div>
  </section>`;
}

function multiHorizonCardSummaryHtml(item){
  const mh = item?.multiHorizon;
  if(!mh || typeof mh !== 'object') return '';
  const bestKey = mh.bestHorizon;
  const best = bestKey ? mh[bestKey] : null;
  const eligibleLabels = ['short','shortHighWin','mid','long']
    .map(k => mh[k]?.eligible ? (k === bestKey ? `最优:${mh[k].label.split('（')[0]}` : mh[k].label.split('（')[0]) : '')
    .filter(Boolean);
  if(!best || !best.eligible || !best.plan){
    const fallbackElig = ['short','shortHighWin','mid','long'].map(k => mh[k]).find(x => x?.eligible && x.plan);
    if(!fallbackElig) return '<small class="mh-inline-summary">多周期量化：当前周期暂未触发准入条件</small>';
    const p = fallbackElig.plan;
    const sz = p.riskSizing;
    const limMap = {risk:'风险上限','slot-cap':'槽位上限',cash:'现金上限',zero:'仓位受限'};
    return `<small class="mh-inline-summary is-active">多周期量化：${escapeHtml(fallbackElig.label)} · 止盈 ${yuan(p.targetPrice)} / 止损 ${yuan(p.invalidationPrice)}${sz?.qty ? ` / 建议${sz.qty}股(${escapeHtml(limMap[sz.limitingConstraint] || '')})` : ''}${p.spaceRR?.rrToNearest != null ? ` · 空间R ${formatNumber(p.spaceRR.rrToNearest, 2)}` : ''}</small>`;
  }
  const p = best.plan;
  const sz = p.riskSizing;
  const limMap = {risk:'风险上限','slot-cap':'槽位上限',cash:'现金上限',zero:'仓位受限'};
  const warnList = [];
  if(p.ictPa?.downwardChannel) warnList.push('下跌通道');
  if(p.ictPa?.supportFatigue) warnList.push('支撑衰减');
  if(p.ictPa?.sweepState === 'no-reaction-stall') warnList.push('无反应停滞');
  if(p.spaceRR?.valid && !p.spaceRR.spaceSufficient) warnList.push('空间R偏紧');
  return `<small class="mh-inline-summary is-active">多周期量化：${escapeHtml(eligibleLabels.join(' · '))} · 止盈 ${yuan(p.targetPrice)} / 止损 ${yuan(p.invalidationPrice)}${sz?.qty ? ` / 建议${sz.qty}股(${escapeHtml(limMap[sz.limitingConstraint] || '')})` : ''}${p.spaceRR?.rrToNearest != null ? ` · 空间R ${formatNumber(p.spaceRR.rrToNearest, 2)}` : ''}${warnList.length ? ` · 提示:${escapeHtml(warnList.join('/'))}` : ''}</small>`;
}

function multiHorizonDetailHtml(s, result){
  const mh = result?.analysis?.multiHorizon || s?.multiHorizon;
  if(!mh || typeof mh !== 'object') return '';
  const reasonMap = {
    'illiquid':'流动性/股价未达标',
    'chase-block':'当日涨幅偏高不追',
    'vol-out-of-range':'波动率超限',
    'over-expanded-volume':'放量过热',
    'extreme-outlier':'阶段涨跌极端',
    'trend-broken':'均线趋势偏弱',
    'cautious-news':'谨慎舆情拦截',
    'limit-board':'涨跌停拦截',
    'history-insufficient':'历史样本不足',
    'missing-features':'特征缺失',
    'regime-halt':'市场环境暂停'
  };
  const limitMap = {risk:'风险上限','slot-cap':'槽位上限',cash:'现金上限',zero:'零仓位'};
  const sweepMap = {
    'swept-reclaim':'扫低收回',
    'follow-through':'二次确认延续',
    'breakout-hold':'强势突破',
    'no-reaction-stall':'无反应停滞',
    'none':'常规震荡'
  };
  const clvMap = {upper:'上三分位(强)',neutral:'中三分位(中性)',lower:'下三分位(弱)',flat:'一字平盘(空值)',invalid:'无效'};
  const keys = ['short','shortHighWin','mid','long'];
  const bestKey = mh.bestHorizon;
  const bestEntry = (bestKey && mh[bestKey]?.plan) ? mh[bestKey] : keys.map(k => mh[k]).find(x => x?.plan) || null;
  const activePlan = bestEntry?.plan || null;

  const cardsHtml = keys.map(key => {
    const item = mh[key];
    if(!item) return '';
    const isBest = key === bestKey && item.eligible;
    const p = item.plan;
    const stateBadge = isBest
      ? '<span class="badge b-blue">最优准入</span>'
      : item.eligible ? '<span class="badge b-green">准入</span>'
        : '<span class="badge b-gray">未准入</span>';
    if(!item.eligible || !p){
      return `<div class="mh-plan-card">
        <div class="mh-card-head"><b>${escapeHtml(item.label || key)}</b>${stateBadge}</div>
        <div class="mh-card-body"><p class="mh-muted">拦截原因：${escapeHtml(reasonMap[item.reason] || item.reason || '未达标')}</p></div>
      </div>`;
    }
    const modeTag = p.entryMode === 'dip-limit' ? '限价低吸(-1.5%)' : '次日开盘执行';
    const partialText = p.partialTargetPrice != null ? ` · 减半 ${yuan(p.partialTargetPrice)}(+${formatNumber(p.partialTakeProfitPct * 100, 0)}%)` : '';
    const sz = p.riskSizing;
    return `<div class="mh-plan-card is-eligible${isBest ? ' is-best' : ''}">
      <div class="mh-card-head"><b>${escapeHtml(item.label || key)}</b>${stateBadge}</div>
      <div class="mh-card-score">评分 <b>${escapeHtml(item.score ?? '--')}</b> <small>${escapeHtml(modeTag)} · T+${escapeHtml(p.holdDays)}</small></div>
      <div class="mh-card-body">
        <div>入场区：<b>${yuan(p.entryLow)} - ${yuan(p.entryHigh)}</b></div>
        <div>止盈目标：<b class="up">${yuan(p.targetPrice)}(+${formatNumber(p.limitTakeProfitPct * 100, 0)}%)</b>${escapeHtml(partialText)}</div>
        <div>硬止损：<b class="down">${yuan(p.invalidationPrice)}(-${formatNumber(p.stopLossPct * 100, 0)}%)</b></div>
        <div>定仓建议：<b>${escapeHtml(sz?.qty ?? 0)}股</b> <small>${escapeHtml(limitMap[sz?.limitingConstraint] || '--')} · 1R ¥${formatNumber(sz?.plannedRiskAmount, 0)}</small></div>
      </div>
    </div>`;
  }).join('');

  let ictBlockHtml = '';
  let reviewBlockHtml = '';
  if(activePlan){
    const ict = activePlan.ictPa || {};
    const rr = activePlan.spaceRR || {};
    const sz = activePlan.riskSizing || {};
    const warnings = [];
    if(ict.downwardChannel) warnings.push('<span class="badge b-red">下跌通道</span>');
    if(ict.supportFatigue) warnings.push(`<span class="badge b-amber">支撑${escapeHtml(ict.supportTouchCount)}次衰减</span>`);
    if(ict.sweepState === 'no-reaction-stall') warnings.push('<span class="badge b-amber">无反应停滞</span>');
    if(rr.valid && !rr.spaceSufficient) warnings.push('<span class="badge b-amber">空间R偏紧</span>');

    ictBlockHtml = `<div class="mh-ict-grid">
      <div>
        <span>ICT/PA 因果结构</span>
        <b>${escapeHtml(sweepMap[ict.sweepState] || ict.sweepState || '--')} · ${escapeHtml(clvMap[ict.clvZone] || '--')}</b>
        <small>模式 ${escapeHtml(ict.entryMode || activePlan.entryMode || '--')} · PDL ${yuan(ict.pdl)} / PDH ${yuan(ict.pdh)}${ict.crtSetup ? ' · CRT-2' : ''}${ict.ifvgReclaimed ? ' · IFVG收回' : ''}</small>
      </div>
      <div>
        <span>成本校正空间 R (A35/S05)</span>
        <b>${rr.rrToNearest != null ? `${formatNumber(rr.rrToNearest, 2)}R` : '--'} <small>平衡胜率 ${rr.breakevenWinRate != null ? `${formatNumber(rr.breakevenWinRate * 100, 1)}%` : '--'}</small></b>
        <small>最近阻力 ${yuan(ict.nearestResistance)}（${escapeHtml(ict.resistanceSource || '--')}）</small>
      </div>
      <div>
        <span>双上限风险定仓 (示范¥10万)</span>
        <b>${escapeHtml(sz.qty ?? 0)}股 <small>${escapeHtml(limitMap[sz.limitingConstraint] || '--')}</small></b>
        <small>风险上限 ${escapeHtml(sz.qtyByRisk ?? 0)} / 槽位上限 ${escapeHtml(sz.qtyBySlotCap ?? 0)} · 名义 ${sz.nominalWeightPct != null ? `${formatNumber(sz.nominalWeightPct * 100, 1)}%` : '--'} · 1R ¥${formatNumber(sz.plannedRiskAmount, 0)}</small>
      </div>
    </div>${warnings.length ? `<div class="mh-warn-row">结构警示（供观察与右侧确认参考，不作为逆势硬拦截）：${warnings.join(' ')}</div>` : ''}`;

    const rv = activePlan.reviewTemplate;
    if(rv){
      const rows = [
        ['1. 场景 scene', `${rv.scene?.date || '--'} · ${rv.scene?.code || '--'} · ${rv.scene?.strategyVersion || '--'} · ${rv.scene?.regime || '--'}`],
        ['2. 假设 thesis', `方向 ${rv.thesis?.bias || '--'} · 形态 ${rv.thesis?.setup || '--'} · 失效 ${rv.thesis?.invalidationCondition || '--'}`],
        ['3. 位置 location', `PDL ${yuan(rv.location?.pdl)} / PDH ${yuan(rv.location?.pdh)} · 失效极值 ${yuan(rv.location?.invalidationExtreme)} · 最近阻力 ${yuan(rv.location?.nearestResistance)}(${rv.location?.resistanceSource || '--'})`],
        ['4. 触发 trigger', `${rv.trigger?.entryMode || '--'} · ${rv.trigger?.sweepState || '--'} · CLV ${rv.trigger?.clv01 ?? '--'}(${rv.trigger?.clvZone || '--'})`],
        ['5. 风险 risk', `预算 ¥${formatNumber(rv.risk?.singleRiskBudget, 0)} · 建议 ${rv.risk?.qty ?? '--'}股(${rv.risk?.limitingConstraint || '--'}) · 计划1R ¥${formatNumber(rv.risk?.plannedRisk, 0)} · 空间 ${rv.risk?.rrToNearest != null ? `${formatNumber(rv.risk.rrToNearest, 2)}R` : '--'}`],
        ['6. 管理 management', `按计划执行：${rv.management?.allowedByPlan ? '是' : '否'} · 分批/移损记录 ${rv.management?.stopMoves?.length || 0} 次`],
        ['7. 退出 exit', `${rv.exit?.exitDate || '待平仓'} · ${rv.exit?.exitReason || activePlan.exitRule || '--'}`],
        ['8. 审计 audit', `漏斗 ${rv.audit?.funnelStatus || '--'} · 象限 ${rv.audit?.complianceBucket || '--'} · 失败桶 ${rv.audit?.failureBucket || 'none'} · 跳空超预算R ${rv.audit?.excessGapLossR ?? '--'}`],
        ['9. 行动 nextAction', `保留：${rv.nextAction?.keep || '待盘后填写'} ｜ 调整：${rv.nextAction?.change || '待盘后填写'}`]
      ].map(([k, v]) => `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(v)}</td></tr>`).join('');
      reviewBlockHtml = `<details class="mh-review-fold"><summary>S14 九行抗偏差复盘计划模板（${escapeHtml(activePlan.label || bestEntry?.label || '')}）</summary><div class="abnormal-signals-wrap"><table class="abnormal-signals-table"><tbody>${rows}</tbody></table></div></details>`;
    }
  }

  return `<section class="multi-horizon-panel" data-multi-horizon-for="${escapeHtml(s?.code || '')}">
    <div class="detail-section-head">
      <h4>三周期 WFO 量化计划与 ICT/PA 风险定仓</h4>
      <span><em class="badge b-blue">${escapeHtml(mh.version || 'multi-horizon-wfo-v1')}</em> · ${escapeHtml(mh.regimeLabel || '--')}${bestEntry ? ` · 最优：<b>${escapeHtml(bestEntry.label)}</b>` : ' · 暂无准入周期'}</span>
    </div>
    <div class="mh-plan-grid">${cardsHtml}</div>
    ${ictBlockHtml}
    ${reviewBlockHtml}
  </section>`;
}

function unifiedStrategyCardBadgeHtml(item){
  const u = item?.unifiedStrategy;
  if(!u || typeof u !== 'object') return '';
  const tier = u.consensusTier || 'observe';
  const tone = tier === 'strong-resonance' ? 'is-resonance'
    : tier === 'risk-blocked' ? 'is-blocked'
      : tier === 'single-qualified' ? 'is-qualified' : 'is-observe';
  const multText = u.exposureMultiplier > 0 && u.exposureMultiplier < 1 ? ` · ${u.exposureMultiplier}x` : '';
  const fp = u.fundamental;
  const fundBadgeText = fp?.available
    ? (fp.landmines?.hasHard ? ' · 基本盘排雷' : ` · 基本盘${fp.gradeCode || '--'}(${fp.score ?? '--'}分)`)
    : '';
  return `<small class="unified-inline-badge ${tone}">统一策略：<b>${escapeHtml(u.consensusLabel || '观察等待')}</b>（${escapeHtml(u.unifiedScore ?? '--')}分 · ${escapeHtml(u.actionVerdict || '仅观察')}${u.recommendedHorizonLabel && u.recommendedHorizonLabel !== '待定' ? ` · 主周期${escapeHtml(u.recommendedHorizonLabel)}` : ''} · 多头${escapeHtml(u.bullishEngineCount ?? 0)}/${escapeHtml(u.availableEngineCount ?? 0)}引擎${escapeHtml(fundBadgeText)}${escapeHtml(multText)}）</small>`;
}

function fundamentalStripHtml(fp){
  if(!fp || typeof fp !== 'object' || !fp.available) return '';
  const pOrder = ['profitability', 'growth', 'cashflow', 'safety', 'valuation'];
  const toneOf = (score, hasHard = false) => hasHard ? 'warn' : score == null ? 'neut' : score >= 68 ? 'pos' : score < 48 ? 'warn' : 'neut';
  const chips = pOrder.map(k => {
    const p = fp.pillars?.[k];
    if(!p) return '';
    const isHard = k === 'safety' && fp.landmines?.hasHard;
    return `<div class="fund-chip is-${toneOf(p.score, isHard)}" title="${escapeHtml(`${p.metrics || ''}｜${p.knowledge || ''}`)}">
      <span>${escapeHtml(p.label || k)}</span>
      <b>${escapeHtml(p.score != null ? `${p.score}分 · ${p.status}` : (p.status || '待核验'))}</b>
      <small>${escapeHtml(p.metrics || '--')}</small>
    </div>`;
  }).filter(Boolean).join('');
  const badgeTone = fp.gradeTone === 'green' ? 'b-green' : fp.gradeTone === 'red' ? 'b-red' : fp.gradeTone === 'amber' ? 'b-amber' : fp.gradeTone === 'blue' ? 'b-blue' : 'b-gray';
  const fText = fp.fScore?.available >= 3 ? ` · F-Score ${fp.fScore.score}/${fp.fScore.available}` : '';
  const finTag = fp.isFinancial ? `<span class="badge b-gray">${escapeHtml(fp.institutionKind || '金融')}口径</span>` : '';
  const landmineNote = fp.landmines?.hasHard
    ? `<div class="fund-alert is-hard"><b>硬排雷：</b>${escapeHtml(fp.landmines.hard.join('；'))}</div>`
    : (fp.landmines?.soft?.length ? `<div class="fund-alert is-soft"><b>提示：</b>${escapeHtml(fp.landmines.soft.slice(0, 3).join('；'))}</div>` : '');
  return `<div class="detail-fundamental-strip" data-fundamental-strip>
    <div class="fund-head">
      <b>股票基本盘 · ${escapeHtml(fp.dupont?.driver || '五大支柱诊断')}</b>
      <span class="fund-head-badges">${finTag}<span class="badge ${badgeTone}">${escapeHtml(fp.grade || '待核验')}${fp.score != null ? ` · ${escapeHtml(fp.score)}分` : ''}${escapeHtml(fText)}</span></span>
    </div>
    ${landmineNote}
    <div class="fund-chips">${chips}</div>
  </div>`;
}

function fundamentalDeepSectionHtml(fp){
  if(!fp || typeof fp !== 'object' || !fp.available) return '';
  const pOrder = ['profitability', 'growth', 'cashflow', 'safety', 'valuation'];
  const pillarCards = pOrder.map(k => {
    const p = fp.pillars?.[k];
    if(!p) return '';
    const isHard = k === 'safety' && fp.landmines?.hasHard;
    const tone = isHard ? 'is-warn' : p.score == null ? 'is-neut' : p.score >= 68 ? 'is-pos' : p.score < 48 ? 'is-warn' : 'is-neut';
    return `<div class="fundamental-pillar-card ${tone}">
      <div class="fp-head"><span>${escapeHtml(p.label || k)}</span><b>${escapeHtml(p.score != null ? `${p.score}分` : '--')}</b></div>
      <div class="fp-status">${escapeHtml(p.status || '待核验')}</div>
      <p class="fp-metrics">${escapeHtml(p.metrics || '--')}</p>
      <small class="fp-tip">${escapeHtml(p.knowledge || '--')}</small>
    </div>`;
  }).filter(Boolean).join('');

  const horizonRows = ['short', 'mid', 'long'].map(hk => {
    const hf = fp.horizonFit?.[hk];
    if(!hf) return '';
    const hName = hk === 'short' ? '短线 T+1/T+5' : hk === 'mid' ? '中线 T+15/T+20' : '长线 T+60';
    const cls = hf.verdict === '排雷拦截' || (hf.score != null && hf.score < 45) ? 'is-warn' : hf.score >= 68 ? 'is-pos' : 'is-neut';
    return `<div class="hf-card ${cls}">
      <div class="hf-top"><span>${escapeHtml(hName)}</span><b>${escapeHtml(hf.score != null ? `${hf.score}分` : '--')} · ${escapeHtml(hf.verdict || '--')}</b></div>
      <small>${escapeHtml(hf.reason || '--')}（调节 ${hf.scoreDelta >= 0 ? '+' : ''}${escapeHtml(hf.scoreDelta ?? 0)}分${hf.exposureMultiplier < 1 ? ` · 建议${escapeHtml(hf.exposureMultiplier)}x仓位` : ''}）</small>
    </div>`;
  }).filter(Boolean).join('');

  const fsItems = (fp.fScore?.items || []).map(it => {
    const icon = it.status === 'pass' ? '✓' : it.status === 'fail' ? '✕' : it.status === 'exempt' ? '○' : '·';
    const cls = it.status === 'pass' ? 'is-pass' : it.status === 'fail' ? 'is-fail' : 'is-na';
    return `<div class="fscore-item ${cls}">
      <span class="fscore-icon">${icon}</span>
      <div><b>${escapeHtml(it.label || it.key)}</b><small>${escapeHtml(it.value || '--')}</small></div>
    </div>`;
  }).join('');

  const fScoreBlock = fsItems ? `<div class="fundamental-subblock">
    <h4 class="subtable-title">A 股改良 Piotroski F-Score 9 项体检（${escapeHtml(fp.fScore.score)}/${escapeHtml(fp.fScore.available)} 项通过 · ${escapeHtml(fp.fScore.grade || '待核验')}${fp.fScore.priorReport ? ` · 同比基准：${escapeHtml(fp.fScore.priorReport)}` : ''}）</h4>
    <div class="fscore-grid">${fsItems}</div>
  </div>` : '';

  const landmineBlock = fp.landmines?.hasHard
    ? `<div class="fund-alert is-hard"><b>基本盘硬排雷拦截：</b>${escapeHtml(fp.landmines.hard.join('；'))}</div>`
    : fp.landmines?.soft?.length
      ? `<div class="fund-alert is-soft"><b>基本盘软预警（${fp.landmines.soft.length}项）：</b>${escapeHtml(fp.landmines.soft.join('；'))}</div>`
      : '<div class="fund-alert is-safe"><b>基本盘排雷检查：</b>当前可核验指标未触发硬排雷或软预警；仍须结合后续公告动态复核。</div>';

  const guideHtml = `<details class="fundamental-guide-fold">
    <summary>A 股股票基本盘知识速查手册（杜邦 ROE / 扣非拐点 / 现金流验真 / 排雷与三周期法则）</summary>
    <div class="fundamental-guide-grid">
      <div><b>杜邦三因子</b><span>ROE = 净利率 × 周转率 × 权益乘数；非金融靠高杠杆撑起的高 ROE 在下行周期最易暴雷。</span></div>
      <div><b>扣非与单季拐点</b><span>扣非占比 ≥70% 反映主业扎实；单季同比与环比同步转强往往领先趋势主升。</span></div>
      <div><b>现金流含金量</b><span>净现比 = 经营现金流/净利润，长期 &lt;0.5 警惕纸面富贵；收现比围绕 1.0 上下更健康。</span></div>
      <div><b>金融股口径分流</b><span>银行/保险/证券以负债为经营工具（负债率常约 90%），豁免非金融偿债率排雷，改看净利率/ROE/PB。</span></div>
      <div><b>估值安全边际</b><span>PEG = PE/净利增速(%) ≤1.0 具成长性价比；PB-ROE = PB/(ROE/10) ≤1.2 具相对安全边际。</span></div>
      <div><b>短中长三周期法则</b><span>短线 T+1/5 重排雷不误杀弹性；中线 T+15/20 重扣非拐点；长线 T+60 重高 ROE、F-Score 与估值安全边际。</span></div>
    </div>
  </details>`;

  return `<div class="fundamental-deep-box">
    ${landmineBlock}
    <div class="fundamental-pillars-grid">${pillarCards}</div>
    <div class="fundamental-subblock">
      <div class="dupont-bar"><b>杜邦驱动：${escapeHtml(fp.dupont?.driver || '--')}</b><span>${escapeHtml(fp.dupont?.detail || '--')}</span>${fp.isFinancial ? `<span class="badge b-blue">${escapeHtml(fp.institutionKind || '金融')}特殊口径</span>` : ''}</div>
      <div class="horizon-fit-strip">${horizonRows}</div>
    </div>
    ${fScoreBlock}
    ${guideHtml}
  </div>`;
}

function microstructureStripHtml(ms){
  if(!ms || typeof ms !== 'object') return '';
  const items = [
    { k: '筹码稳定', v: ms.volCVLabel || '--', sub: ms.volCV20 != null ? `CV ${ms.volCV20}` : '', tone: ms.volCVLabel === '筹码极稳' ? 'pos' : ms.volCVLabel === '量能脉冲' ? 'warn' : 'neut' },
    { k: '理想反转', v: ms.idealRevLabel || '--', sub: ms.idealRevAmt20 != null ? `${ms.idealRevAmt20 > 0 ? '+' : ''}${(ms.idealRevAmt20 * 100).toFixed(1)}%` : '', tone: ms.idealRevLabel === '缩量企稳吸筹' ? 'pos' : ms.idealRevLabel === '放量拉高派发' ? 'warn' : 'neut' },
    { k: '理想振幅', v: ms.idealAmpLabel || '--', sub: ms.idealAmp20 != null ? `${(ms.idealAmp20 * 100).toFixed(1)}%` : '', tone: ms.idealAmpLabel === '低位承接良性' ? 'pos' : ms.idealAmpLabel === '高位分歧偏大' ? 'warn' : 'neut' },
    { k: '隔夜/日内', v: ms.onMinusIntLabel || '--', sub: ms.onMinusInt20 != null ? `${ms.onMinusInt20 > 0 ? '+' : ''}${(ms.onMinusInt20 * 100).toFixed(1)}%` : '', tone: ms.onMinusIntLabel === '隔夜占优' ? 'pos' : ms.onMinusIntLabel === '日内偏弱' ? 'warn' : 'neut' },
    { k: '抛压形态', v: ms.supplyLabel || '--', sub: ms.upperShadow5 != null ? `上影 ${(ms.upperShadow5 * 100).toFixed(1)}%` : '', tone: ms.supplyLabel === '无明显抛压' ? 'pos' : ms.supplyLabel === '上影抛压偏重' ? 'warn' : 'neut' },
    { k: '收益偏度', v: ms.skewLabel || '--', sub: ms.skew20 != null ? `${ms.skew20}` : '', tone: ms.skewLabel === '超跌负偏度' ? 'pos' : ms.skewLabel === '彩票高偏度' ? 'warn' : 'neut' }
  ];
  return `<div class="detail-micro-strip">
    <div class="micro-head"><b>微观结构健康度</b><span class="badge ${ms.healthScore >= 75 ? 'b-green' : ms.healthScore <= 45 ? 'b-red' : 'b-blue'}">${escapeHtml(ms.healthScore ?? '--')}分</span></div>
    <div class="micro-chips">${items.map(it => `<div class="micro-chip is-${it.tone}"><span>${escapeHtml(it.k)}</span><b>${escapeHtml(it.v)}</b>${it.sub ? `<small>${escapeHtml(it.sub)}</small>` : ''}</div>`).join('')}</div>
  </div>`;
}

function unifiedStrategyDetailHtml(s, result){
  const u = result?.analysis?.unifiedStrategy || s?.unifiedStrategy;
  if(!u || typeof u !== 'object') return '';
  const tier = u.consensusTier || 'observe';
  const tone = tier === 'strong-resonance' ? 'is-resonance'
    : tier === 'risk-blocked' ? 'is-blocked'
      : tier === 'single-qualified' ? 'is-qualified' : 'is-observe';
  const w = u.portfolioWeights || { short: 0.20, mid: 0.40, long: 0.40 };
  const wText = u.actionCard?.portfolioWeightsText || `${Math.round((w.short || 0.2) * 100)}/${Math.round((w.mid || 0.4) * 100)}/${Math.round((w.long || 0.4) * 100)}`;
  const voteIcon = { bullish: '▲', bearish: '▼', neutral: '—', unavailable: '·' };
  const voteClass = { bullish: 'is-bull', bearish: 'is-bear', neutral: 'is-neut', unavailable: 'is-na' };
  const blocksHtml = (u.hardBlocks || []).length
    ? `<div class="unified-alert is-block"><b>硬风控拦截：</b>${escapeHtml(u.hardBlocks.join('；'))}</div>` : '';
  const warnsHtml = !(u.hardBlocks || []).length && (u.softWarnings || []).length
    ? `<div class="unified-alert is-warn"><b>风险提示：</b>${escapeHtml(u.softWarnings.join('；'))}</div>` : '';
  const votesHtml = (u.engines || []).map(e => `<div class="unified-vote-chip ${voteClass[e.vote] || 'is-na'}" title="${escapeHtml(e.detail || '')}">
      <div class="uv-head"><b>${escapeHtml(e.label || e.key)}</b><span>${escapeHtml(voteIcon[e.vote] || '·')}</span></div>
      <small>${escapeHtml(e.detail || '--')}</small>
    </div>`).join('');
  return `<div class="unified-inline-section ${tone}" data-unified-for="${escapeHtml(s?.code || '')}">
    <div class="unified-inline-meta">
      <span>七大引擎共识 · 配比 <b>${escapeHtml(wText)}</b> · ${escapeHtml(u.regimeLabel || '--')}</span>
      ${u.recommendedHorizonLabel && u.recommendedHorizonLabel !== '待定' ? `<span class="badge b-blue">主周期 ${escapeHtml(u.recommendedHorizonLabel)}</span>` : ''}
    </div>
    ${blocksHtml}
    ${warnsHtml}
    <div class="unified-votes-grid">${votesHtml}</div>
    ${u.response ? `<div class="morning-analysis"><b>关键位复核</b> · ${escapeHtml(u.response)}</div>` : ''}
    ${u.executionPlan?.riskControl === 'lowProtect' ? `<div class="morning-analysis"><b>中线盈利保护</b> · 收盘盈利达到初始风险距离后，下一交易日起保护位上移至成本附近</div>` : ''}
    ${u.morning ? `<div class="morning-analysis"><b class="${u.morning.priority<0?'down':u.morning.priority>0?'up':''}">盘前研判 · ${escapeHtml(u.morning.status)}</b>
      <small>${escapeHtml((u.morning.picked || []).join(' / ') || '未入选')} · 昨收 ${escapeHtml(u.morning.prior)}</small>
      <div>${escapeHtml((u.morning.facts || []).join(' · '))}</div>
      <div><b>盘中复核</b> · ${escapeHtml(u.morning.review)}</div>
      <div>${escapeHtml(u.morning.check)}</div></div>` : ''}
    ${typeof fundamentalStripHtml === 'function' ? fundamentalStripHtml(u.fundamental || result?.investmentAnalysis?.fundamentalProfile || result?.analysis?.fundamentalProfile || s?.fundamentalProfile) : ''}
    ${microstructureStripHtml(u.microstructure)}
  </div>`;
}

function renderHistoryAnalysis(s, result){
  const box = document.querySelector(`[data-history-for="${s.code}"]`);
  const analysisBox = document.querySelector(`[data-analysis-for="${s.code}"]`);
  if(!box || !analysisBox) return;
  const a = result?.analysis;
  if(!a){
    box.innerHTML = '<div class="note inline-note">近3个月行情不足，暂不能生成趋势分析。</div>';
    return;
  }
  const freshness = analysisFreshness(s,result);
  if(freshness.status === 'stale'){
    analysisBox.innerHTML = `<b>股票分析：</b>${escapeHtml(freshness.reason)}，旧结论不作为当前入场或风控依据。`;
    box.innerHTML = `<div class="note inline-note"><b>分析待刷新：</b>${escapeHtml(freshness.reason)}。已保留历史分析记录，重新分析完成前不展示旧价格、旧目标和旧入场结论。</div>`;
    return;
  }
  const holdingPeriod = stockHoldingPeriod(s, result);
  const detailTags = document.querySelector(`[data-detail-tags-for="${s.code}"]`);
  const holdingPeriodTag = detailTags?.querySelector('.holding-period-tag');
  if(holdingPeriodTag && !holdingPeriod){
    holdingPeriodTag.remove();
  }else if(holdingPeriodTag){
    holdingPeriodTag.className = `badge ${horizonBadgeTone(holdingPeriod)} holding-period-tag`;
    holdingPeriodTag.textContent = holdingPeriod;
  }else if(detailTags && holdingPeriod){
    detailTags.insertAdjacentHTML('afterbegin', `<span class="badge ${horizonBadgeTone(holdingPeriod)} holding-period-tag">${escapeHtml(holdingPeriod)}</span>`);
  }
  const detailAbnormalSlot = document.querySelector(`[data-detail-abnormal-badge="${s.code}"]`);
  if(detailAbnormalSlot && typeof stockAbnormalBadgeHtml === 'function'){
    detailAbnormalSlot.innerHTML = stockAbnormalBadgeHtml(s, result);
  }
  const capital = typeof s.mainNetInflow === 'number'
    ? `当前主力流入${metricValue(s.mainInflow, money)}、流出${metricValue(s.mainOutflow, money)}，${s.mainNetInflow >= 0 ? '净流入' : '净流出'}${money(Math.abs(s.mainNetInflow))}${typeof s.mainNetPct === 'number' ? `，净占比${formatPct(s.mainNetPct)}` : ''}。`
    : '当前主力资金接口未返回有效数据，不沿用历史资金值。';
  const fundCoverage = result?.fundFlowPeriod?.coverage;
  const fundCoverageHtml = fundCoverage ? `<p><b>逐日资金覆盖：</b>${escapeHtml(fundCoverage.status === 'complete' ? '同源窗口完整'
    : fundCoverage.status === 'conflict' ? '存在未解决冲突' : fundCoverage.status === 'partial' ? '窗口部分可用' : '不可用')}（已核验 ${escapeHtml(fundCoverage.coveredDates?.length || 0)}/${escapeHtml(fundCoverage.expectedDates?.length || 0)} 日，缺失 ${escapeHtml(fundCoverage.missingDates?.length || 0)} 日）${fundCoverage.status === 'complete' ? '' : '；缺口未补齐前不用于连续流入确认'}。</p>` : '';
  const hasRecommendationScore = s.signalScore !== null && s.signalScore !== '' && Number.isFinite(Number(s.signalScore));
  const displayedScore = a.score;
  const scoreLabel = '当前技术评分 / 100';
  const scoreCard = a.scoreCard || result?.investmentAnalysis?.scoreCard;
  const strategyDecision = a.strategyDecision || result?.investmentAnalysis?.strategyDecision;
  const conclusion = a.combinedConclusion || a.summary;
  const displayedVerdict = a.verdict || '等待确认';
  const verdictTone = displayedVerdict === '可关注' ? 'b-green'
    : displayedVerdict === '暂不适合介入' ? 'b-red'
      : displayedVerdict === '不宜追高' ? 'b-purple' : 'b-amber';
  const marketContext = stockMarketContext(s);
  const activePlan = a.activePlan || s.planState;
  const permission = activePlan?.currentPermission || s.entryPermission || s.strategyDecision?.entryPermission
    || (a.entryAssessment?.allowed ? 'allowed' : 'watch');
  const permissionLabel = {allowed:'允许评估成交',armed:'等待触发确认',watch:'观察等待',blocked:'硬风险阻止',expired:'计划已过期'}[permission] || '观察等待';
  const permissionTone = permission === 'allowed' ? 'b-green' : permission === 'armed' ? 'b-blue' : permission === 'blocked' ? 'b-red' : 'b-amber';
  const permissionConfidence = permission === 'allowed' ? '高（当前条件已核验）'
    : permission === 'armed' && activePlan?.feasibility?.status === 'feasible' ? '中（等待最后触发）'
      : activePlan?.feasibility?.status === 'unknown' ? '低（关键数据缺失）' : '中低（仅观察）';

  const diagnosis = resolveClientDiagnosis(s, result);
  const scoreStripHtml = `<div class="detail-score-strip">
    <div class="score-pill"><span>技术评分</span><b>${escapeHtml(scoreCard?.technical ?? displayedScore ?? '--')}</b></div>
    <div class="score-pill"><span>推荐评分</span><b>${escapeHtml(scoreCard?.recommendation ?? (hasRecommendationScore ? Math.round(Number(s.signalScore)) : '--'))}</b></div>
    <div class="score-pill"><span>CANSLIM</span><b>${escapeHtml(scoreCard?.canslim ?? result?.investmentAnalysis?.canslim?.score ?? '--')}</b></div>
    <div class="score-pill"><span>多因子</span><b>${escapeHtml(scoreCard?.factor ?? result?.investmentAnalysis?.factorAnalysis?.score ?? '--')}</b></div>
    <div class="score-pill"><span>数据可信度</span><b>${escapeHtml(scoreCard?.confidence ?? result?.investmentAnalysis?.dataConfidence?.score ?? '--')}</b></div>
    ${strategyDecision ? `<div class="score-pill wide"><span>策略裁决</span><b>${escapeHtml(humanStrategyName(strategyDecision.primaryStrategyId))} · ${escapeHtml(strategyDecision.stage || strategyDecision.status || '观察')}（命中${escapeHtml(strategyDecision.matches?.length || 0)}项）</b></div>` : ''}
  </div>`;

  const recommendationSnapshotHtml = hasRecommendationScore
    ? `<div class="recommendation-snapshot-bar"><b>大盘推荐快照：</b>${escapeHtml(s.signal || s.marketSignal || '待确认')} · 推荐评分 ${escapeHtml(Math.round(Number(s.signalScore)))} / 100 · 推荐时判断：${escapeHtml(s.verdict || '等待确认')}（保留用于推荐排序，不替代实时个股技术分）。</div>`
    : '';

  const factorsCompareHtml = `<div class="verdict-factors-grid">
    <div class="factor-box positive">
      <h5>多头支撑依据</h5>
      <ul>${diagnosis.bullPoints.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul>
    </div>
    <div class="factor-box warning">
      <h5>风险与约束条件</h5>
      <ul>${diagnosis.riskPoints.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul>
    </div>
  </div>`;

  const sixDimensionsHtml = `<div class="diagnosis-six-section">
    <div class="detail-section-head">
      <h4>六维量化诊断矩阵</h4>
      <span>${escapeHtml(diagnosis.boardRule)}</span>
    </div>
    <div class="diagnosis-six-grid">${diagnosis.dimensions.map(dim => {
      const pctWidth = dim.score == null ? 0 : Math.max(6, Math.min(100, Number(dim.score)));
      const pillTone = dim.tone === 'positive' ? 'b-green' : dim.tone === 'negative' ? 'b-red' : dim.tone === 'warning' ? 'b-amber' : 'b-gray';
      return `<div class="diagnosis-dim-card ${escapeHtml(dim.tone || 'neutral')}">
        <div class="diagnosis-dim-top">
          <b>${escapeHtml(dim.label)}</b>
          <span class="badge ${pillTone}">${escapeHtml(dim.status)} · ${dim.score == null ? '--' : `${escapeHtml(dim.score)}分`}</span>
        </div>
        <progress class="diagnosis-progress" max="100" value="${pctWidth}"></progress>
        <small>${escapeHtml(dim.detail)}</small>
      </div>`;
    }).join('')}</div>
  </div>`;

  const holdingProfile = resolveClientHoldingProfile(s, result);
  const horizonRatingTone = rating => /适宜/.test(String(rating || '')) ? 'b-green'
    : /不宜|禁追|暂缓|未成|受阻|转弱/.test(String(rating || '')) ? 'b-red' : 'b-amber';
  const holdingProfileHtml = `<div class="holding-horizons-panel">
    <div class="holding-horizons-head">
      <h4>短 / 中 / 长期三维周期评估与 A 股 T+1 实操指南</h4>
      <span>主周期建议：<b>${escapeHtml(holdingProfile.displayLabel || holdingProfile.primary || '待确认')}</b>${holdingProfile.sessionGuide?.windowLabel ? ` · ${escapeHtml(holdingProfile.sessionGuide.windowLabel)}` : ''}</span>
    </div>
    <div class="holding-horizons">${holdingProfile.profiles.map(profile => `<div class="holding-horizon ${profile.label === holdingProfile.primary ? 'primary' : ''}">
      <div class="holding-horizon-top"><b>${escapeHtml(profile.label)} · ${escapeHtml(profile.days)}</b><span class="horizon-rating ${horizonRatingTone(profile.rating || (profile.qualified ? '适宜' : '观察'))}">${escapeHtml(profile.rating || (profile.qualified ? '条件匹配' : '仅观察'))}</span></div>
      <span>周期评分 ${escapeHtml(profile.score)}/100 · ${profile.qualified ? '条件匹配' : '观察参考'}</span>
      <small>${escapeHtml(profile.basis)}</small>
      ${profile.tPlusOneWindow ? `<div class="horizon-plan-list"><small><b>T+1择时：</b>${escapeHtml(profile.tPlusOneWindow)}</small>${profile.takeProfit ? `<small><b>止盈参考：</b>${escapeHtml(profile.takeProfit)}</small>` : ''}${profile.stopRule ? `<small><b>风控铁律：</b>${escapeHtml(profile.stopRule)}</small>` : ''}</div>` : ''}
    </div>`).join('')}</div>
  </div>`;

  const researchPosition = researchAccount?.positions?.find(position => position.code === s.code);
  const manualPosition = portfolioPosition(s.code);
  const researchGiveback = Number(researchPosition?.peakObservedPrice) > 0 && Number(researchPosition?.currentPrice) > 0
    ? (Number(researchPosition.currentPrice)/Number(researchPosition.peakObservedPrice)-1)*100 : null;
  const holdingConclusionHtml = researchPosition ? `<div class="holding-alert-bar"><b>已有持仓（研究账户）：</b>成本 ${yuan(researchPosition.costPrice)} · 持仓 ${escapeHtml(researchPosition.quantity)} 股 / 当前可卖 ${escapeHtml(researchPosition.availableQuantity ?? '待核验')} 股 · 浮盈亏 ${money(Number(researchPosition.marketValue || 0)-Number(researchPosition.costValue || 0))}。${researchGiveback === null ? '高点回吐待跟踪。' : `跟踪后高点 ${yuan(researchPosition.peakObservedPrice)}，回吐 ${formatPct(researchGiveback)}。`}${researchPosition.quoteStatus === 'fresh' ? '' : '当前估值非当日完整报价，处置需重新核验。'}新开仓结论不自动替代旧仓风控。</div>`
    : manualPosition?.quantity > 0 ? `<div class="holding-alert-bar"><b>已有持仓（模拟账户）：</b>成本 ${yuan(manualPosition.costPrice)} · 持仓 ${escapeHtml(manualPosition.quantity)} 股 · 当前浮盈亏 ${money(portfolioMetrics(manualPosition).floatingPnl)}（按原失效价与仓位纪律独立管理）。</div>` : '';

  const entryAssessment = a.entryAssessment;
  const entryAssessmentHtml = entryAssessment
    ? `<div class="entry-assessment ${escapeHtml(entryAssessment.tone || 'neutral')}">
        <div class="entry-assessment-head">
          <b>当前入场结论：${escapeHtml(entryAssessment.status || '等待确认')}</b>
          <span class="badge ${permissionTone}">${escapeHtml(permissionLabel)} · 置信度${escapeHtml(permissionConfidence)}</span>
        </div>
        <span>${escapeHtml(entryAssessment.summary || '')}</span>
        ${entryAssessment.structureSummary ? `<span><strong>吸筹 / 洗盘评估：</strong>${escapeHtml(entryAssessment.structureSummary)}</span>` : ''}
        <div class="entry-action-meta">
          <p><b>是否适合购买：</b>${escapeHtml(a.buyCondition || a.entry)}</p>
          ${a.executionTiming ? `<p><b>交易时间与T+1：</b>${escapeHtml(a.executionTiming.summary)} ${escapeHtml(a.executionTiming.risk)}</p>` : ''}
        </div>
        ${(entryAssessment.evidence || []).length ? `<small>核验依据：${(entryAssessment.evidence || []).map(escapeHtml).join(' · ')}</small>` : ''}
      </div>`
    : '<div class="entry-assessment neutral"><b>当前入场结论：数据待补充</b><span>关键价格、均线或量能数据不足，暂不形成入场结论。</span></div>';

  const plan = activePlan?.tradePlan || a.tradePlan;
  const rrText = plan?.rewardRisk != null && Number.isFinite(Number(plan.rewardRisk)) ? formatNumber(plan.rewardRisk,2) : '待核验';
  const tradePlanHtml = plan ? `<div class="trade-plan">
      <div class="detail-section-head">
        <h4>条件化交易执行预案</h4>
        <span>${activePlan ? `冻结计划 ${escapeHtml(activePlan.planId)} · r${escapeHtml(activePlan.revision)} · ${{watch:'观察',armed:'等待触发',allowed:'已记录触发',blocked:'风险排除',expired:'已过期',completed:'已完成'}[activePlan.state] || '待核验'}` : '动态条件演算（触发前不代表已建仓）'}</span>
      </div>
      ${plan.feasibility?.status && plan.feasibility.status !== 'feasible' ? `<div class="plan-warning-banner"><b>当前价格结构尚无合格买点：</b>${escapeHtml(plan.feasibility.reason || '缺少可核验价格区间')}</div>` : ''}
      <div class="trade-plan-kpis">
        <div><span>主入场路径</span><b>${escapeHtml(plan.setupType || '回踩/突破待确认')}</b></div>
        <div><span>计划入场区间</span><b>${yuan(plan.entryLow)}-${yuan(plan.entryHigh)}</b></div>
        <div><span>突破确认价</span><b>${yuan(plan.confirmationPrice)}</b></div>
        <div><span>结构失效止损</span><b class="down">${yuan(plan.invalidationPrice)}</b></div>
        <div><span>第一目标净盈亏比</span><b>${escapeHtml(rrText)}${Number(plan.rewardRisk) >= 2 ? ' (达标)' : ''}</b></div>
        <div><span>单笔仓位上限</span><b>不超过${formatNumber(plan.maxPositionPct, 1)}%</b></div>
      </div>
      <div class="trade-plan-columns">
        <div class="trade-plan-col">
          <h5>分批建仓条件与时效</h5>
          <p><b>计划入场区间：</b>${yuan(plan.entryLow)}-${yuan(plan.entryHigh)}${plan.maxEntryPrice != null ? `；最高入场限价 ${yuan(plan.maxEntryPrice)}（越价放弃，不追高抬目标）` : ''}。</p>
          <p><b>分批建仓：</b>${(plan.entrySteps || []).map((step, index) => `第${index + 1}笔${step.buyPct}%：${escapeHtml(step.condition)}`).join('；')}</p>
          <p><b>入场观察：</b>${escapeHtml(a.entry)}</p>
          <p><b>观察与T+1期限：</b>最早可买 ${escapeHtml(activePlan?.earliestBuyDate || plan.earliestBuyDate || '待核验')}，成交后最早可卖 ${escapeHtml(activePlan?.earliestSellDate || plan.earliestSellDate || '下一交易日')}${activePlan?.entryExpiryDate || plan.entryExpiryDate ? `，计划有效期至 ${escapeHtml(activePlan?.entryExpiryDate || plan.entryExpiryDate)}` : ''}。预计观察窗口：${escapeHtml(a.entryWindow)}</p>
        </div>
        <div class="trade-plan-col">
          <h5>分批止盈目标与离场风控</h5>
          <p><b>分批止盈：</b>${(plan.targets || []).map((target, index) => `第${index + 1}档 ${yuan(target.price)} 卖出${target.sellPct}%`).join('；')}。</p>
          <p><b>移动保护：</b>${(plan.targetNotes || []).map(escapeHtml).join('；')}。</p>
          <p><b>离场 / 风控：</b>${escapeHtml(a.exit)}${plan.stressExitPrice != null ? ` 隔夜跳空压力退出参考 ${yuan(plan.stressExitPrice)}（双边成本约 ${formatPct(plan.transactionCostPct)}）。` : ''}</p>
          <p><b>仓位与测算依据：</b>按账户单笔最大亏损1%反推，计划总仓位不超过${formatNumber(plan.maxPositionPct, 1)}%。持仓观察：${escapeHtml(a.exitWindow)}（依据：${escapeHtml(plan.rationale || '--')}）</p>
        </div>
      </div>
    </div>` : `<div class="trade-plan"><p><b>入场观察：</b>${escapeHtml(a.entry)}</p><p><b>离场 / 风控：</b>${escapeHtml(a.exit)}（预计观察窗口：${escapeHtml(a.entryWindow)}）</p></div>`;

  const breakout = a.breakoutPotential || a.consolidationBreakout;
  const breakoutHtml = breakout?.available
    ? `<p><b>横盘突破评估：</b>${escapeHtml(breakout.status || '横盘观察')}（评分 ${escapeHtml(breakout.score ?? breakout.technicalScore ?? '--')}/100）；横盘 ${escapeHtml(breakout.boxDays)} 日，箱顶 ${yuan(breakout.boxHigh)}，箱底 ${yuan(breakout.boxLow)}，箱体宽度 ${formatPct(breakout.rangePct)}，放量试压 ${escapeHtml(breakout.pressureTestCount || 0)} 次${breakout.failedPressureCount ? `、冲高回落 ${escapeHtml(breakout.failedPressureCount)} 次` : ''}。<br><b>确认条件：</b>${escapeHtml(breakout.trigger || '--')}；<b>失效条件：</b>${escapeHtml(breakout.invalidation || '--')}。</p>`
    : '<p><b>横盘突破评估：</b>历史行情不足，暂不能形成箱体判断。</p>';

  const concepts = (s.themeRegimes || []).filter(row=>row.boardType === 'concept').map(row=>row.name);
  const catalysts = (s.themeRegimes || []).flatMap(row=>row.catalystEvidence || []);
  const themeRegimeHtml = `<p><b>行业 / 概念 / 催化：</b>${escapeHtml(s.industry || s.companyProfile?.industry || reliableIndustry(s.sector) || '行业待确认')}；概念 ${escapeHtml(concepts.join('、') || '待核验')}；当日催化 ${escapeHtml(catalysts.map(item=>item.title).filter(Boolean).join('、') || '无可核验当日催化')}。</p>${s.themeRegimes?.length ? `<p><b>主题持续性：</b>${s.themeRegimes.map(row => `${escapeHtml(row.name)}（${escapeHtml(row.state)} · 资金${escapeHtml(row.capital?.direction || '待核验')} · 连续核验${row.consecutiveVerifiedDays ?? '未知'}日）`).join('；')}。</p>` : ''}`;

  const corporateRisk = result?.riskProfile;
  const reductionText = corporateRisk?.reduction?.status === 'risk'
    ? corporateRisk.reduction.events.map(event => `${event.startDate}至${event.endDate}${event.estimated ? '（估算）' : ''}`).join('、')
    : corporateRisk?.reduction?.status === 'clear' ? '未发现计划' : '未确认';
  const unlockText = corporateRisk?.unlock?.status === 'risk'
    ? corporateRisk.unlock.events.map(event => `${event.date}${event.type ? `（${event.type}）` : ''}`).join('、')
    : corporateRisk?.unlock?.status === 'clear' ? '未发现安排' : '未确认';
  const corporateRiskHtml = corporateRisk ? `<p class="corporate-risk"><b>未来半年公司风险：</b>${escapeHtml(corporateRisk.summary || '未确认')}；ST标记：${escapeHtml(corporateRisk.st?.status === 'risk' ? '有风险标记' : '无当前标记')}；减持计划：${escapeHtml(reductionText)}；限售解禁：${escapeHtml(unlockText)}。<br><small>核验窗口：${escapeHtml(corporateRisk.windowStart || '--')} 至 ${escapeHtml(corporateRisk.windowEnd || '--')} · 数据源：${escapeHtml(corporateRisk.source || '公开公司公告与限售解禁数据')}</small></p>`
    : '<p class="corporate-risk"><b>未来半年公司风险：</b>未确认。</p>';

  const researchRows = a.researchSetups || [];
  const researchMatched = researchRows.filter(row => row.status === 'matched');
  const researchHtml = researchRows.length ? `<p><b>C/G类影子信号（不授予买入许可）：</b>${researchMatched.length
    ? escapeHtml(researchMatched.map(row => humanStrategyName(`${row.id}${row.ruleVariant ? `/${row.ruleVariant}` : ''}`)).join('、'))
    : '当前无完整命中的游资分歧/反包影子信号'}。</p>` : '';
  const shortRebound = s.shortRebound || result?.shortRebound;
  const shortStateName = {observation:'修复观察','condition-pending':'条件待触发','verified-trigger':'已核验影子触发',overheated:'过热不追',invalid:'结构失效'}[shortRebound?.state] || shortRebound?.state;
  const shortReboundHtml = shortRebound ? `<p><b>短线修复影子观察：</b>${escapeHtml(shortRebound.type || '--')} · ${escapeHtml(shortStateName || '待核验')}（检测分 ${escapeHtml(shortRebound.detectionScore ?? shortRebound.score ?? '--')} / 执行分 ${escapeHtml(shortRebound.executionScore ?? '--')}）；阻力 ${yuan(shortRebound.resistance)} / 失效 ${yuan(shortRebound.invalidation)}；已满足：${escapeHtml((shortRebound.evidence || []).join('；') || '暂无')}；待补：${escapeHtml((shortRebound.missingEvidence || []).join('；') || '无')}。</p>` : '';
  const intradayPlan = a.intradayPlan || s.intradayPlanState;
  const intradayStructure = a.intradayStructure || s.intradayStructure;
  const intradayHtml = intradayStructure || intradayPlan ? `<p><b>60分钟箱体回踩（影子研究）：</b>${escapeHtml({watch:'箱体观察',departed:'离开箱体', 'retest-confirmed':'回踩已确认',invalid:'结构失效',expired:'结构过期',unknown:'数据待核验'}[intradayStructure?.state] || '本轮数据待核验')}；箱体 ${yuan(intradayStructure?.boxLower ?? intradayPlan?.tradePlan?.boxLower)}-${yuan(intradayStructure?.boxUpper ?? intradayPlan?.tradePlan?.boxUpper)}，确认价 ${yuan(intradayPlan?.tradePlan?.confirmationPrice || intradayStructure?.confirmationPrice)}，失效价 ${yuan(intradayPlan?.tradePlan?.invalidationPrice || intradayStructure?.invalidationPrice)}。${intradayPlan?.currentPermission === 'allowed' ? '5分钟触发已记录，仍须核验最新报价与风控。' : `说明：${escapeHtml(intradayPlan?.reason || intradayStructure?.reason || '缺少完整结构或后续5分钟触发证据')}`}</p>` : '';

  const hasShadowContent = Boolean(intradayHtml || shortReboundHtml || researchHtml || scoreCard?.snapshotId);
  const shadowFoldHtml = hasShadowContent ? `<details class="shadow-research-fold">
    <summary>前沿影子研究与分析溯源快照（60分钟结构 / 短线修复影子 / 历史数据源）</summary>
    <div class="shadow-research-body">
      ${intradayHtml}
      ${shortReboundHtml}
      ${researchHtml}
      <p><b>分析数据溯源：</b>历史源 ${escapeHtml(a.source || result.source || '--')} · 最新交易日 ${escapeHtml(a.latestTradeDate || result.latestTradeDate || '--')} · 观察时点 ${escapeHtml(a.observationPhase?.label || result.observationPhase?.label || '待确认')} · 分析时间 ${a.analyzedAt ? escapeHtml(new Date(a.analyzedAt).toLocaleString('zh-CN', {hour12:false})) : '--'}${scoreCard?.snapshotId ? ` · 快照ID ${escapeHtml(scoreCard.snapshotId)}` : ''}</p>
    </div>
  </details>` : '';

  analysisBox.innerHTML = `<b>盘口与联动速览：</b>${escapeHtml(`${a.verdict || '观察'}（技术分${displayedScore ?? '--'}） · ${capital}${marketContext}`)}`;

  const u = result?.analysis?.unifiedStrategy || s?.unifiedStrategy || null;
  const ac = u?.actionCard || null;
  const anomaly = typeof resolveStockAbnormalMovement === 'function'
    ? resolveStockAbnormalMovement(s, result)
    : (result?.analysis?.abnormalMovement || s?.abnormalMovement || {active:false, policy:{metrics:{}}});
  const anomalyTriggeredOrNear = anomaly.policyStatus === 'triggered' || anomaly.badgeTone === 'policy-triggered' ||
    anomaly.policyStatus === 'near' || anomaly.badgeTone === 'policy-near';
  const anomalyDev3 = anomaly.policy?.metrics?.dev3 ?? anomaly.metrics?.dev3;
  const anomalyThr3 = anomaly.policy?.metrics?.threshold3 ?? anomaly.metrics?.threshold3 ?? 20;
  const abnormalSectionHtml = anomalyTriggeredOrNear
    ? abnormalMovementDetailHtml(s, result)
    : `<details class="cycle-fold abnormal-safe-fold"><summary>政策风控监测 · <span class="badge b-gray">未触发</span> · 3日偏离 ${anomalyDev3 != null ? formatPct(anomalyDev3) : '--'} / ±${escapeHtml(anomalyThr3)}% · 查看测算明细</summary>${abnormalMovementDetailHtml(s, result)}</details>`;

  const entryDisplay = ac?.entryText && ac.entryText !== '--'
    ? ac.entryText
    : (plan?.entryLow != null && plan?.entryHigh != null ? `${yuan(plan.entryLow)}-${yuan(plan.entryHigh)}` : `支撑 ${yuan(a.supportPrice)}`);
  const targetDisplay = ac?.targetText && ac.targetText !== '--'
    ? ac.targetText
    : (plan?.targets?.[0]?.price != null ? yuan(plan.targets[0].price) : `压力 ${yuan(a.breakoutPrice)}`);
  const stopDisplay = ac?.stopText && ac.stopText !== '--'
    ? ac.stopText
    : (plan?.invalidationPrice != null ? yuan(plan.invalidationPrice) : yuan(a.supportPrice));
  const rrDisplay = ac?.rrText && ac.rrText !== '--' ? ac.rrText : (plan?.rewardRisk != null ? `${formatNumber(plan.rewardRisk, 2)}R` : '--');
  const sizingDisplay = ac?.sizingText && ac.sizingText !== '--'
    ? `${ac.sizingText}${u?.exposureMultiplier != null && u.exposureMultiplier < 1 ? ` (${u.exposureMultiplier}x)` : ''}`
    : (plan?.maxPositionPct != null ? `≤${formatNumber(plan.maxPositionPct, 1)}%` : '观察');

  const uTone = u?.consensusTier === 'strong-resonance' ? 'is-resonance'
    : u?.consensusTier === 'risk-blocked' ? 'is-blocked'
      : u?.consensusTier === 'single-qualified' ? 'is-qualified' : 'is-observe';
  const heroScoresHtml = u ? `<div class="detail-hero-scores">
      <div class="unified-score-box ${uTone}">
        <b>${escapeHtml(u.unifiedScore ?? '--')}</b>
        <span>${escapeHtml(u.actionVerdict || '仅观察')}</span>
        <small>${escapeHtml(u.consensusLabel || '观察等待')}</small>
      </div>
      <div class="analysis-score is-compact">
        <b>${escapeHtml(displayedScore ?? '--')}</b>
        <span>${scoreLabel}</span>
        <div class="verdict-badges"><em class="badge ${verdictTone}">${escapeHtml(displayedVerdict)}</em></div>
      </div>
    </div>` : `<div class="detail-hero-scores single">
      <div class="analysis-score">
        <b>${escapeHtml(displayedScore ?? '--')}</b>
        <span>${scoreLabel}</span>
        <div class="verdict-badges"><em class="badge ${verdictTone}">${escapeHtml(displayedVerdict)}</em></div>
      </div>
    </div>`;

  const fpSummary = result?.investmentAnalysis?.fundamentalProfile || result?.analysis?.fundamentalProfile || u?.fundamental || null;
  const fpTitleSuffix = fpSummary?.available
    ? ` · ${fpSummary.grade || '待核验'}${fpSummary.score != null ? ` (${fpSummary.score}分)` : ''}`
    : ' · 待核验';
  const financeNavLabel = '基本盘与财报';
  const headlineText = String(a.entryAssessment?.summary || a.trendBrief || conclusion || '');
  const headlineLong = headlineText.length > 90;
  box.innerHTML = `<div class="detail-hero-card ${u ? uTone : ''}">
      <div class="detail-section-head">
        <h3>个股研判</h3>
        <div class="detail-head-meta">
          <span>最新交易日：<b>${escapeHtml(a.latestTradeDate || result.latestTradeDate || '--')}</b> · ${escapeHtml(a.observationPhase?.label || result.observationPhase?.label || '时点待确认')}</span>
          <button type="button" class="small detail-toggle-all" data-detail-toggle-all="${escapeHtml(s.code)}">全部展开</button>
        </div>
      </div>
      <div class="detail-hero-grid">
        ${heroScoresHtml}
        <div class="analysis-verdict-main">
          <div class="verdict-headline-wrap">
            <p class="verdict-headline${headlineLong ? ' is-clamped' : ''}">${escapeHtml(headlineText)}</p>
            ${headlineLong ? `<button type="button" class="verdict-expand-btn" data-verdict-expand="${escapeHtml(s.code)}">展开说明</button>` : ''}
          </div>
          <div class="detail-hero-plan">
            <div><span>入场/限价</span><b>${escapeHtml(entryDisplay)}</b></div>
            <div><span>止盈目标</span><b class="up">${escapeHtml(targetDisplay)}</b></div>
            <div><span>硬止损 · 空间</span><b class="down">${escapeHtml(stopDisplay)}</b><small>${escapeHtml(rrDisplay)}</small></div>
            <div><span>参考仓位</span><b>${escapeHtml(sizingDisplay)}</b><small>支 ${yuan(a.supportPrice)} / 压 ${yuan(a.breakoutPrice)}</small></div>
          </div>
          <small class="detail-sr-line">支撑 ${yuan(a.supportPrice)} · 压力 ${yuan(a.breakoutPrice)} · 净盈亏比 ${formatNumber(a.tradePlan?.rewardRisk)}</small>
        </div>
      </div>
      ${holdingConclusionHtml}
      ${typeof unifiedStrategyDetailHtml === 'function' ? unifiedStrategyDetailHtml(s,result) : ''}
    </div>
    ${abnormalSectionHtml}
    <nav class="detail-quick-nav" aria-label="个股分析模块跳转">
      <button type="button" class="detail-nav-pill" data-detail-jump="intraday-t">实时做T</button>
      <button type="button" class="detail-nav-pill" data-detail-jump="horizons">三周期与结构</button>
      <button type="button" class="detail-nav-pill" data-detail-jump="macro">资金与大盘</button>
      <button type="button" class="detail-nav-pill" data-detail-jump="plan">技术与预案</button>
      <button type="button" class="detail-nav-pill" data-detail-jump="finance">${financeNavLabel}</button>
      <button type="button" class="detail-nav-pill" data-detail-jump="scores">评分与诊断</button>
    </nav>
    <details class="cycle-fold" data-detail-fold="horizons"><summary>三周期策略对比、ICT/PA 结构与龙头路径</summary>
      ${cycleDetailHtml(s,a,result.history)}
      ${multiHorizonDetailHtml(s,result)}
      ${dragonCoreHtml(s,result,true)}
    </details>
    <details class="cycle-fold" data-detail-fold="macro"><summary>大盘情绪、主力资金与公司风险</summary>
      ${macroModuleLeaderHtml(s,result)}
      ${compositeHtml(a.composite,true,researchPosition || manualPosition,a)}
      ${corporateRiskHtml}
    </details>
    <details class="cycle-fold" data-detail-fold="plan"><summary>入场研判、条件化交易预案与技术指标</summary>
      ${entryAssessmentHtml}${tradePlanHtml}${s.cycleDate ? '' : holdingProfileHtml}
      <div class="detail-topic-grid">
        <section class="detail-topic-card">
          <h4>一、趋势、均线与技术指标</h4>
          <p><b>趋势综述：</b>${escapeHtml(a.trendBrief || a.summary)}</p>
          <p><b>阶段涨跌：</b>近5日 <span class="${pctClass(a.return5)}">${formatPct(a.return5)}</span> · 近20日 <span class="${pctClass(a.return20)}">${formatPct(a.return20)}</span> · 近60日 <span class="${pctClass(a.return60)}">${formatPct(a.return60)}</span></p>
          <p><b>均线体系：</b>${escapeHtml(a.maAlignment || '--')}；MA5 ${yuan(a.ma5)} · MA10 ${yuan(a.ma10)} · MA20 ${yuan(a.ma20)} · MA30 ${yuan(a.ma30)} · MA60 ${yuan(a.ma60)} · MA120 ${yuan(a.ma120)} · MA250 ${yuan(a.ma250)}</p>
          <p><b>摆动与通道：</b>RSI14 ${formatNumber(a.rsi14)} · MACD(DIF ${formatNumber(a.macdDif,3)} / DEA ${formatNumber(a.macdDea,3)} / 柱 ${formatNumber(a.macdHistogram,3)}) · 布林上/中/下轨 ${yuan(a.bollUpper)} / ${yuan(a.bollMiddle)} / ${yuan(a.bollLower)}</p>
          <p><b>波动率风险：</b>${escapeHtml(a.risk || '--')}</p>
        </section>
        <section class="detail-topic-card">
          <h4>二、量能、底部吸筹与箱体突破</h4>
          <p><b>当前放量：</b>${escapeHtml(a.volume)}（当前量比 ${formatNumber(a.volumeRatio)}）</p>
          <p><b>底部蓄势结构：</b>${escapeHtml(a.accumulationSetup?.summary || '历史行情不足，暂不能评估五线粘合与三次放量。')}${a.capitalSetupAssessment?.status ? ` · <b>综合状态：</b>${escapeHtml(a.capitalSetupAssessment.status)}` : ''}。</p>
          ${breakoutHtml}
          <p><b>关键价位锚点：</b>突破确认价 ${yuan(a.breakoutPrice)}（距突破位 ${formatPct(a.distanceToBreakout)}） · 下方支撑参考 ${yuan(a.supportPrice)}</p>
        </section>
        <section class="detail-topic-card">
          <h4>三、主力资金与大盘板块共振</h4>
          <p><b>当日盘口资金：</b>${escapeHtml(capital)}</p>
          <p><b>阶段主力资金：</b>${escapeHtml(a.capitalSetupAssessment?.summary || '阶段主力资金数据不可用，本次不据此调整评分。')}</p>
          ${fundCoverageHtml}
          <p class="market-context"><b>大盘与消息联动：</b>${escapeHtml(marketContext)}</p>
          ${themeRegimeHtml}
        </section>
        <section class="detail-topic-card"><h4>消息面</h4>
          <p>${escapeHtml(a.newsImpact || result.newsContext?.summary || '暂无可核验消息')}</p>
          ${a.historicalOutcomeAssessment?.summary ? '<p>'+escapeHtml(a.historicalOutcomeAssessment.summary)+'</p>' : ''}
        </section>
      </div>
    </details>
    <details class="cycle-fold" data-detail-fold="finance"><summary>基本盘深度诊断、F-Score 排雷与 CANSLIM 估值${escapeHtml(fpTitleSuffix)}</summary>${investmentAnalysisHtml(result)}</details>
    <details class="cycle-fold" data-detail-fold="scores"><summary>评分明细、六维量化诊断与影子研究</summary>
      ${scoreStripHtml}${recommendationSnapshotHtml}${factorsCompareHtml}${sixDimensionsHtml}${shadowFoldHtml}
    </details>`;

  const expandBtn = box.querySelector('[data-verdict-expand]');
  if(expandBtn){
    expandBtn.onclick = () => {
      const p = box.querySelector('.verdict-headline');
      if(!p) return;
      const clamped = p.classList.toggle('is-clamped');
      expandBtn.textContent = clamped ? '展开说明' : '收起说明';
    };
  }
  const toggleAllBtn = box.querySelector('[data-detail-toggle-all]');
  if(toggleAllBtn){
    toggleAllBtn.onclick = () => {
      const folds = [...box.querySelectorAll('details.cycle-fold')];
      const allOpen = folds.length > 0 && folds.every(d => d.open);
      folds.forEach(d => { d.open = !allOpen; });
      toggleAllBtn.textContent = allOpen ? '全部展开' : '收起详情';
    };
  }
  box.querySelectorAll('[data-detail-jump]').forEach(btn => {
    btn.onclick = () => {
      const key = btn.dataset.detailJump;
      if(key === 'intraday-t'){
        document.querySelector(`[data-intraday-t-for="${s.code}"]`)?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
        return;
      }
      const target = box.querySelector(`details[data-detail-fold="${key}"]`);
      if(!target) return;
      target.open = true;
      target.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    };
  });
  if(typeof renderIntradayTPanel === 'function') renderIntradayTPanel(s.code);
}

const detailLiveMonitor = {
  code: null,
  enabled: true,
  intervalSec: 15,
  timer: null,
  busy: false,
  lastTickAt: null,
  lastError: ''
};

function stopDetailLiveMonitor(){
  if(detailLiveMonitor.timer){
    clearTimeout(detailLiveMonitor.timer);
    detailLiveMonitor.timer = null;
  }
  detailLiveMonitor.code = null;
  detailLiveMonitor.busy = false;
}

function isLiveTradingSessionNow(){
  if(typeof TradeTime !== 'object' || !TradeTime?.clock) return false;
  const clk = TradeTime.clock();
  const trading = typeof TradeTime.isTradingDay === 'function' ? TradeTime.isTradingDay(clk.date) : null;
  if(trading !== true) return false;
  return clk.minute >= 565 && clk.minute < 900 && !(clk.minute >= 690 && clk.minute < 780);
}

function intradayTPanelHtml(s, plan, monitorState = {}){
  if(!plan || typeof plan !== 'object') return '';
  const code = escapeHtml(s?.code || plan.code || '');
  const toneCls = `tone-${escapeHtml(plan.tone || 'neut')}`;
  const isLive = Boolean(monitorState.live && monitorState.enabled);
  const statusLabel = monitorState.busy ? '刷新中…'
    : !monitorState.enabled ? '盯盘已暂停'
      : monitorState.live ? `实时盯盘 ${escapeHtml(monitorState.intervalSec || 15)}s`
        : '休市预演 · 开盘自动盯盘';
  const lastTimeText = monitorState.lastTickAt
    ? new Date(monitorState.lastTickAt).toLocaleTimeString('zh-CN', { hour12: false })
    : (s?.fetchedAt ? new Date(s.fetchedAt).toLocaleTimeString('zh-CN', { hour12: false }) : '--');
  const buyText = plan.buyZone?.[0] != null && plan.buyZone?.[1] != null
    ? `¥${plan.buyZone[0].toFixed(2)} - ¥${plan.buyZone[1].toFixed(2)}` : '--';
  const sellText = plan.sellZone?.[0] != null && plan.sellZone?.[1] != null
    ? `¥${plan.sellZone[0].toFixed(2)} - ¥${plan.sellZone[1].toFixed(2)}` : '--';
  const netCls = plan.costCovered ? 'up' : '';
  const triggerHtml = (plan.triggers || []).map(t => `<div class="t-trigger-chip is-${escapeHtml(t.tone || 'neut')}">
    <span>${escapeHtml(t.label)}</span>
    <b>${escapeHtml(t.value)}</b>
    <small>${escapeHtml(t.sub || '')}</small>
  </div>`).join('');
  const stepsHtml = (plan.steps || []).map(line => `<p>${escapeHtml(line)}</p>`).join('');
  const guideHtml = `<details class="intraday-t-guide-fold">
    <summary>A 股做T实战知识手册（正T / 反T / VWAP / 量价背离 / 成本与五大铁律）</summary>
    <div class="intraday-t-guide-grid">
      <div><b>正T（先买后卖）</b><span>急跌低于 VWAP ≥1.2% 或底背离企稳时先买，反弹至均价/压力位卖出等量底仓。</span></div>
      <div><b>反T（先卖后买）</b><span>冲高高于 VWAP ≥1.2% 或顶背离/放量滞涨时先卖底仓，回落至支撑/均价接回。</span></div>
      <div><b>分时均价 VWAP</b><span>成交额 ÷ (成交量×100)，代表当日平均成本；强股回踩不破买，弱股反抽受阻卖。</span></div>
      <div><b>量价背离</b><span>缩量新高偏顶背离；探低缩量且低点抬高或放量反包偏底背离，高位巨量滞涨慎追。</span></div>
      <div><b>交易成本线</b><span>印花税0.05%+双边佣金~0.05%+过户费+滑点≈0.25%；目标毛价差建议 ≥0.90%。</span></div>
      <div><b>五大做T铁律</b><span>T仓占可卖底仓30%-50%；单边涨跌停禁逆T；14:25后只平不开；失败不情绪补仓。</span></div>
    </div>
  </details>`;
  const intervalSec = Number(monitorState.intervalSec) || 15;
  return `<div class="intraday-t-panel ${toneCls}">
    <div class="intraday-t-head">
      <div class="intraday-t-title">
        <h3>实时盯盘 · 日内做T建议与计划</h3>
        <span class="live-status-pill${isLive ? ' is-live' : ''}"><i class="live-dot"></i>${statusLabel}</span>
        <span class="badge b-gray">更新 ${escapeHtml(lastTimeText)}</span>
      </div>
      <div class="intraday-t-controls">
        <label>频率 <select data-t-interval="${code}" aria-label="盯盘刷新频率">
          <option value="10"${intervalSec === 10 ? ' selected' : ''}>10秒</option>
          <option value="15"${intervalSec === 15 ? ' selected' : ''}>15秒</option>
          <option value="30"${intervalSec === 30 ? ' selected' : ''}>30秒</option>
        </select></label>
        <button type="button" class="small" data-t-toggle="${code}">${monitorState.enabled ? '暂停盯盘' : '开启盯盘'}</button>
        <button type="button" class="small" data-t-refresh="${code}"${monitorState.busy ? ' disabled' : ''}>立即刷新</button>
      </div>
    </div>
    <div class="intraday-t-verdict ${toneCls}">
      <b>${escapeHtml(plan.actionLabel || '震荡挂单预案')}（适配 ${escapeHtml(plan.suitabilityScore ?? '--')}分）</b>
      <span>${escapeHtml(plan.forbidReason || plan.divergence?.detail || `VWAP ${plan.vwap != null ? '¥' + plan.vwap.toFixed(2) : '--'}${plan.vwapDevPct != null ? `（偏离 ${plan.vwapDevPct >= 0 ? '+' : ''}${plan.vwapDevPct.toFixed(2)}%）` : ''}`)}</span>
    </div>
    <div class="intraday-t-grid">
      <div><span>低吸参考区（正T买/反T回补）</span><b class="down">${escapeHtml(buyText)}</b><small>支撑参考 · 防跌破失守</small></div>
      <div><span>高抛参考区（反T卖/正T止盈）</span><b class="up">${escapeHtml(sellText)}</b><small>压力参考 · 遇滞涨兑现</small></div>
      <div><span>预估净价差（扣费后）</span><b class="${netCls}">${escapeHtml(`${plan.expectedNetSpreadPct >= 0 ? '+' : ''}${Number(plan.expectedNetSpreadPct || 0).toFixed(2)}%`)}</b><small>毛 ${escapeHtml(Number(plan.expectedGrossSpreadPct || 0).toFixed(2))}% · 费率约 ${escapeHtml(Number(plan.estCostPct || 0.25).toFixed(2))}%</small></div>
      <div><span>建议 T 仓股数</span><b>${escapeHtml(`${plan.quota?.tQtyLow ?? '--'}${plan.quota?.tQtyHigh > plan.quota?.tQtyLow ? '-' + plan.quota.tQtyHigh : ''} 股`)}</b><small>${escapeHtml(plan.quota?.hasBasePosition ? `可卖底仓 ${plan.quota.sellableQty} 股` : '需底仓 · 示范最小手数')}</small></div>
    </div>
    <div class="intraday-t-triggers">${triggerHtml}</div>
    <div class="intraday-t-steps">${stepsHtml}</div>
    <div class="intraday-t-quota">${escapeHtml(plan.quota?.note || '')}${monitorState.lastError ? ` · 盯盘提示：${escapeHtml(monitorState.lastError)}` : ''}</div>
    ${guideHtml}
  </div>`;
}

function renderIntradayTPanel(code){
  if(!code || code !== activeDetailCode) return;
  const slot = document.querySelector(`[data-intraday-t-for="${code}"]`);
  if(!slot) return;
  if(typeof IntradayTEngine !== 'object' || !IntradayTEngine?.evaluateIntradayTPlan) return;
  const s = findStockByCode(code);
  if(!s) return;
  const hist = detailHistoryCache.get(code);
  const minuteRows = detailChartCache.get(`${code}-minute`)?.rows || null;
  const pos = typeof portfolioPosition === 'function' ? portfolioPosition(code) : null;
  const clk = typeof TradeTime === 'object' && TradeTime?.clock ? TradeTime.clock() : { date: '', minute: null };
  const isTd = typeof TradeTime === 'object' && TradeTime?.isTradingDay ? TradeTime.isTradingDay(clk.date) : null;
  const plan = IntradayTEngine.evaluateIntradayTPlan({
    code,
    name: s.name,
    quote: s,
    minuteRows,
    analysis: hist?.analysis || null,
    fundFlow: detailFundFlowCache.get(code) || s,
    marketOverview: typeof latestMarketOverview === 'undefined' ? null : latestMarketOverview,
    position: pos,
    clockMinute: clk.minute,
    isTradingDayFlag: isTd !== false
  });
  slot.innerHTML = intradayTPanelHtml(s, plan, {
    enabled: detailLiveMonitor.enabled,
    intervalSec: detailLiveMonitor.intervalSec,
    busy: detailLiveMonitor.busy && detailLiveMonitor.code === code,
    live: isLiveTradingSessionNow(),
    lastTickAt: detailLiveMonitor.code === code ? detailLiveMonitor.lastTickAt : null,
    lastError: detailLiveMonitor.code === code ? detailLiveMonitor.lastError : ''
  });
  slot.querySelector('[data-t-toggle]')?.addEventListener('click', () => {
    detailLiveMonitor.enabled = !detailLiveMonitor.enabled;
    if(detailLiveMonitor.enabled) scheduleDetailLiveMonitor(code);
    else if(detailLiveMonitor.timer){ clearTimeout(detailLiveMonitor.timer); detailLiveMonitor.timer = null; }
    renderIntradayTPanel(code);
  });
  slot.querySelector('[data-t-interval]')?.addEventListener('change', (e) => {
    const val = Number(e.target.value);
    if([10, 15, 30].includes(val)) detailLiveMonitor.intervalSec = val;
    if(detailLiveMonitor.enabled) scheduleDetailLiveMonitor(code);
    renderIntradayTPanel(code);
  });
  slot.querySelector('[data-t-refresh]')?.addEventListener('click', () => {
    void runDetailLiveTick(code, { manual: true });
  });
}

async function runDetailLiveTick(code, { manual = false } = {}){
  if(!code || code !== activeDetailCode || detailLiveMonitor.busy) return;
  if(!manual && (!detailLiveMonitor.enabled || !isLiveTradingSessionNow())) return;
  const s = findStockByCode(code);
  if(!s) return;
  detailLiveMonitor.code = code;
  detailLiveMonitor.busy = true;
  detailLiveMonitor.lastError = '';
  renderIntradayTPanel(code);
  try{
    const jobs = [
      loadLatestDetailQuote(s),
      loadStockFundFlow(s, true)
    ];
    if(window.stockApi?.fetchStockChart){
      jobs.push(
        window.stockApi.fetchStockChart({ code, period: 'minute', force: true }).then(res => {
          if(res?.rows?.length){
            setBoundedCache(detailChartCache, `${code}-minute`, { ...res, fetchedAt: res.fetchedAt || new Date().toISOString() }, 40);
            if(activeDetailCode === code && (activeChartPeriod.get(code) || 'day') === 'minute'){
              const canvas = document.querySelector(`[data-chart-for="${code}"]`);
              const meta = document.querySelector(`[data-chart-meta="${code}"]`);
              const ref = res.previousClose ?? s.prevClose;
              if(canvas) drawStockChart(canvas, res.rows, 'minute', ref, res.structure);
              if(meta) meta.textContent = chartMetaText(res, 'minute', ref);
            }
          }
          return res;
        })
      );
    }
    const settled = await Promise.allSettled(jobs);
    const rejected = settled.find(x => x.status === 'rejected');
    if(rejected) detailLiveMonitor.lastError = String(rejected.reason?.message || rejected.reason || '部分源未响应');
    detailLiveMonitor.lastTickAt = Date.now();
  }catch(err){
    detailLiveMonitor.lastError = String(err?.message || err);
  }finally{
    if(detailLiveMonitor.code === code) detailLiveMonitor.busy = false;
    if(activeDetailCode === code){
      renderIntradayTPanel(code);
      scheduleDetailLiveMonitor(code);
    }
  }
}

function scheduleDetailLiveMonitor(code){
  if(detailLiveMonitor.timer){
    clearTimeout(detailLiveMonitor.timer);
    detailLiveMonitor.timer = null;
  }
  detailLiveMonitor.code = code;
  if(!code || code !== activeDetailCode || !detailLiveMonitor.enabled) return;
  if(!isLiveTradingSessionNow()) return;
  const delay = Math.max(10, Number(detailLiveMonitor.intervalSec) || 15) * 1000;
  detailLiveMonitor.timer = setTimeout(() => {
    detailLiveMonitor.timer = null;
    void runDetailLiveTick(code, { manual: false });
  }, delay);
}

function mergeFundFlow(code, result){
  const merge = stock => {
    if(stock.code !== code) return stock;
    const next = {
      ...stock,
      mainInflow: result.mainInflow,
      mainOutflow: result.mainOutflow,
      mainNetInflow: result.mainNetInflow,
      mainNetPct: result.mainNetPct,
      fundFlowSource: result.source,
      fundFlowDate: result.tradeDate,
      fundFlowObservedAt:result.observedAt || result.fetchedAt || '',
      fundFlowStatus:result.stale || stock.tradeDate && result.tradeDate !== stock.tradeDate ? 'stale' : result.mainNetInflow == null ? 'missing' : 'observed',
      fundFlowEstimated: Boolean(result.estimated)
    };
    if(typeof resolveStockAbnormalMovement === 'function'){
      next.abnormalMovement = resolveStockAbnormalMovement({...next, abnormalMovement:null});
    }
    return next;
  };
  stocks = stocks.map(merge);
  labels = labels.map(label => ({...label, stocks:label.stocks.map(merge)}));
  if(typeof favoriteIndexes !== 'undefined') favoriteIndexes.cache = null;
  portfolio = portfolio.map(pos => pos.code === code ? {...pos, stock:merge({...portfolioStock(pos), ...pos.stock})} : pos);
  const found = findStockByCode(code);
  if(found && typeof document !== 'undefined' && typeof stockAbnormalBadgeHtml === 'function'){
    const slot = document.querySelector?.(`[data-detail-abnormal-badge="${code}"]`);
    if(slot) slot.innerHTML = stockAbnormalBadgeHtml(found, typeof detailHistoryCache !== 'undefined' ? detailHistoryCache.get(code) : null);
  }
  return found;
}

function renderFundFlow(s){
  const values = [
    ['fund-in', s.mainInflow, money],
    ['fund-out', s.mainOutflow, money],
    ['fund-net', s.mainNetInflow, money],
    ['fund-pct', s.mainNetPct, formatPct]
  ];
  values.forEach(([name, value, formatter]) => {
    const node = document.querySelector(`[data-${name}-for="${s.code}"]`);
    if(node) node.textContent = metricValue(value, formatter);
  });
  const source = document.querySelector(`[data-fund-source-for="${s.code}"]`);
  if(source) source.innerHTML = `<b>资金数据：</b>${escapeHtml(s.fundFlowSource || '接口未提供')}${s.fundFlowDate ? `；<b>交易日：</b>${escapeHtml(s.fundFlowDate)}` : ''}${s.fundFlowStatus === 'stale' || s.tradeDate && s.fundFlowDate && s.tradeDate !== s.fundFlowDate ? '；资金时点与当前行情不同，仅作历史参考，不参与当前确认。' : ''}${s.fundFlowEstimated ? '；按公开逐笔成交方向及金额估算，不等同于 Level-2 机构账户数据。' : ''}`;
}

async function loadStockFundFlow(s, force=false){
  const source = document.querySelector(`[data-fund-source-for="${s.code}"]`);
  if(!window.stockApi?.fetchStockFundFlow || !source) return;
  if(!force && detailFundFlowCache.has(s.code)){
    const cached = detailFundFlowCache.get(s.code);
    const updated = mergeFundFlow(s.code, cached) || {...s, ...cached};
    renderFundFlow(updated);
    return cached;
  }
  return withDetailPending(`fund:${s.code}`, async () => {
    source.innerHTML = '<b>资金数据：</b>正在汇总主力流入/流出...';
    try{
      const result = await window.stockApi.fetchStockFundFlow({code:s.code, force});
      setBoundedCache(detailFundFlowCache, s.code, result, 120);
      const updated = mergeFundFlow(s.code, result) || {...s, ...result};
      renderFundFlow(updated);
      if(detailHistoryCache.has(s.code)) renderHistoryAnalysis(updated, detailHistoryCache.get(s.code));
      saveState();
      (result.errors || []).forEach(message => addLog('warn', `资金源切换：${message}`));
      return result;
    }catch(err){
      const liveSource = document.querySelector(`[data-fund-source-for="${s.code}"]`);
      if(liveSource) liveSource.innerHTML = `<b>资金数据：</b>获取失败：${escapeHtml(err.message || err)}`;
      addLog('error', `资金汇总失败：${s.name} ${err.message || err}`);
      return null;
    }
  });
}

async function loadLatestDetailQuote(s){
  if(!window.stockApi?.fetchQuotes) return;
  return withDetailPending(`quote:${s.code}`, async () => {
    try{
      const result = parseQuoteResponse(await window.stockApi.fetchQuotes([s.code]));
      recordQuoteMessages(result);
      if(!result.quotes.length) throw new Error(result.errors.join('；') || '未获取到最新行情');
      applyQuoteData(result.quotes);
      for(const period of ['minute','five-day','hour60','day','week','month']) detailChartCache.delete(`${s.code}-${period}`);
      const updated = findStockByCode(s.code) || {...s, ...result.quotes[0]};
      renderFundFlow(updated);
      const values = {
        price: yuan(updated.price), changePct: formatPct(updated.changePct), change: formatNumber(updated.change),
        open: yuan(updated.open), high: yuan(updated.high), low: yuan(updated.low), prevClose: yuan(updated.prevClose),
        volume: volume(updated.volume), amount: money(updated.amount), totalMarketCap: marketCapValue(updated.totalMarketCap),
        floatMarketCap: metricValue(updated.floatMarketCap, money),
        turnoverRate: metricValue(updated.turnoverRate, value => `${formatNumber(value,2)}%`),
        peRatio: metricValue(updated.peRatio, value => formatNumber(value,2)),
        pbRatio: metricValue(updated.pbRatio, value => formatNumber(value,2)),
        snapshotVolumeRatio: metricValue(updated.snapshotVolumeRatio, value => formatNumber(value,2)),
        amplitude: metricValue(updated.amplitude, value => `${formatNumber(value,2)}%`),
        upperLimit: metricValue(updated.upperLimit, yuan), lowerLimit: metricValue(updated.lowerLimit, yuan)
      };
      Object.entries(values).forEach(([name, value]) => {
        const node = document.querySelector(`[data-quote-${name}-for="${s.code}"]`);
        if(node) node.textContent = value;
      });
      const pctNode = document.querySelector(`[data-quote-changePct-for="${s.code}"]`);
      if(pctNode) pctNode.parentElement.className = pctClass(updated.changePct);
      const priceNode = document.querySelector(`[data-quote-price-for="${s.code}"]`);
      if(priceNode) priceNode.parentElement.className = `metric-primary ${pctClass(updated.changePct)}`;
      const changeNode = document.querySelector(`[data-quote-change-for="${s.code}"]`);
      if(changeNode) changeNode.parentElement.className = pctClass(updated.change);
      const current = document.querySelector(`[data-current-for="${s.code}"]`);
      if(current) current.innerHTML = `<b>当前情况：</b>${escapeHtml(updated.news || '--')}`;
      const source = document.querySelector(`[data-quote-source-for="${s.code}"]`);
      if(source) source.innerHTML = `<b>行情数据源：</b>${escapeHtml(updated.source || '--')}；<b>更新时间：</b>${updated.fetchedAt ? escapeHtml(new Date(updated.fetchedAt).toLocaleString('zh-CN', {hour12:false})) : '--'}`;
      const abSlot = document.querySelector(`[data-detail-abnormal-badge="${s.code}"]`);
      if(abSlot && typeof stockAbnormalBadgeHtml === 'function') abSlot.innerHTML = stockAbnormalBadgeHtml(updated, detailHistoryCache.get(s.code));
      if(detailHistoryCache.has(s.code)) renderHistoryAnalysis(updated, detailHistoryCache.get(s.code));
      saveState();
      renderLabels();
      return updated;
    }catch(err){
      const source = document.querySelector(`[data-quote-source-for="${s.code}"]`);
      if(source) source.innerHTML = `<b>行情更新失败：</b>${escapeHtml(err.message || err)}；当前保留原数据。`;
      notify(`个股最新行情获取失败：${err.message || err}`, 'error');
      return null;
    }
  });
}

function withAnalysisSlot(task, priority=0){
  return new Promise((resolve,reject) => {
    const queue = withAnalysisSlot.queue ||= [];
    queue.push({task,priority:Number(priority) || 0,order:withAnalysisSlot.order = (withAnalysisSlot.order || 0) + 1,resolve,reject});
    queue.sort((a,b)=>b.priority-a.priority || a.order-b.order);
    withAnalysisSlot.pump ||= () => {
      while((withAnalysisSlot.active || 0) < 3 && withAnalysisSlot.queue.length){
        const job = withAnalysisSlot.queue.shift();
        withAnalysisSlot.active = (withAnalysisSlot.active || 0) + 1;
        let result;
        try{ result = job.task(); }catch(error){ result = Promise.reject(error); }
        let timer;
        const timeout = new Promise((_,reject) => {
          timer = setTimeout(()=>reject(new Error('个股分析请求超时，已释放后台队列槽位')),withAnalysisSlot.timeoutMs || 45000);
        });
        Promise.race([Promise.resolve(result),timeout]).then(job.resolve,job.reject).finally(() => {
          clearTimeout(timer);
          withAnalysisSlot.active--;
          withAnalysisSlot.pump();
        });
      }
    };
    withAnalysisSlot.pump();
  });
}

async function fetchStockAnalysis(s, force=false, priority=0){
  const cached = detailHistoryCache.get(s.code);
  const cacheTime = Date.parse(cached?.analyzedAt || '');
  if(!force && cached && analysisFreshness(s,cached).status === 'current'
    && cacheTime <= Date.now() && Date.now() - cacheTime < 2 * 60 * 1000) return cached;
  if(!window.stockApi?.fetchStockHistory) return null;
  const pendingKey = s.code;
  if(detailHistoryPending.has(pendingKey)){
    if(!force) return detailHistoryPending.get(pendingKey);
    await detailHistoryPending.get(pendingKey).catch(()=>{});
    return fetchStockAnalysis(s,true,priority);
  }
  const pending = withAnalysisSlot(() => window.stockApi.fetchStockHistory({
    code:s.code, name:s.name, industry:s.industry || s.actualIndustry || '', sector:s.sector || '',
    force, favoriteOutcomes:favoriteOutcomeRows()
  }),priority)
    .then(result => {
      if(typeof setBoundedCache === 'function') setBoundedCache(detailHistoryCache, s.code, result, 80);
      else detailHistoryCache.set(s.code, result);
      applyAnalysisClassification(s.code);
      return result;
    })
    .finally(() => detailHistoryPending.delete(pendingKey));
  detailHistoryPending.set(pendingKey, pending);
  return pending;
}

async function ensureLabelScores(labelStocks){
  const missing = (labelStocks || []).filter(stock => !detailHistoryCache.has(stock.code)
    && !detailHistoryPending.has(stock.code));
  if(!missing.length) return;
  const results = await settleWithConcurrency(missing, 3, stock => fetchStockAnalysis(stock,false,20));
  const changed = results.some(result => result.status === 'fulfilled' && result.value);
  results.filter(result => result.status === 'rejected').forEach(result => addLog('error', `收藏评分计算失败：${result.reason?.message || result.reason}`));
  if(changed){
    void saveState();
    renderLabels();
  }
}

function scheduleLabelScores(label){
  const missing = (label?.stocks || []).filter(stock => !detailHistoryCache.has(stock.code)
    && !detailHistoryPending.has(stock.code)).map(stock=>stock.code);
  if(!missing.length) return;
  const key = `${label.name}|${missing.join(',')}`;
  if(scheduleLabelScores.key === key) return;
  clearTimeout(scheduleLabelScores.timer);
  scheduleLabelScores.key = key;
  scheduleLabelScores.timer = setTimeout(async() => {
    try{ await ensureLabelScores(label.stocks); }
    finally{
      if(scheduleLabelScores.key === key) scheduleLabelScores.key = '';
      scheduleLabelScores.timer = null;
    }
  },0);
}

async function refreshAnalysisScores(codes){
  const targets = [...new Set(codes || [])].map(findStockByCode).filter(Boolean);
  const results = await settleWithConcurrency(targets, 3, stock => {
    const cached = detailHistoryCache.get(stock.code);
    const analyzedAt = Date.parse(cached?.analyzedAt || cached?.analysis?.analyzedAt || '');
    if(cached && analysisFreshness(stock,cached).status === 'current'
      && Number.isFinite(analyzedAt) && Date.now() - analyzedAt < 5 * 60 * 1000){
      applyAnalysisClassification(stock.code);
      return cached;
    }
    return fetchStockAnalysis(stock, Boolean(cached),10);
  });
  results.forEach((result, index) => {
    const stock = targets[index];
    if(result.status === 'fulfilled' && result.value && stock.code === activeDetailCode) renderHistoryAnalysis(stock, result.value);
    if(result.status === 'rejected') addLog('error', `刷新评分失败：${stock.name} ${result.reason?.message || result.reason}`);
  });
  return results;
}

async function refreshActiveFundFlow(codes){
  if(!activeDetailCode || !(codes || []).includes(activeDetailCode)) return;
  const stock = findStockByCode(activeDetailCode);
  if(stock) await loadStockFundFlow(stock, true);
}

function secondaryRefreshPriorityCodes(codes){
  const allowed = new Set((codes || []).map(code => String(code || '')).filter(Boolean));
  const ordered = [];
  const add = value => {
    const code = String(value?.code || value || '');
    if(allowed.has(code) && !ordered.includes(code)) ordered.push(code);
  };
  add(activeDetailCode);
  (portfolio || []).filter(item => Number(item.quantity) > 0).forEach(add);
  (researchAccount?.positions || []).filter(item => Number(item.quantity) > 0).forEach(add);
  (labels.find(item => item.name === activeLabel)?.stocks || []).forEach(add);
  (labels || []).flatMap(item => item.stocks || []).forEach(add);
  (codes || []).forEach(add);
  return ordered;
}

function refreshSecondaryData(codes){
  const ordered = secondaryRefreshPriorityCodes(codes);
  if(!ordered.length) return;
  const generation = ++secondaryRefreshGeneration;
  Promise.resolve().then(async() => {
    let changed = false;
    for(let offset=0; offset<ordered.length && generation === secondaryRefreshGeneration; offset+=10){
      const batch = ordered.slice(offset,offset+10);
      const results = await Promise.allSettled([
        refreshAnalysisScores(batch),
        offset === 0 ? refreshActiveFundFlow(batch) : Promise.resolve()
      ]);
      changed ||= results[0].status === 'fulfilled';
      if(generation !== secondaryRefreshGeneration){
        if(changed) void saveState();
        return;
      }
      const visibleCodes = new Set(labels.find(label=>label.name===activeLabel)?.stocks.map(stock=>stock.code) || []);
      if(batch.some(code=>visibleCodes.has(code))) renderLabels();
      if(offset + 10 < ordered.length) await new Promise(resolve => setTimeout(resolve,200));
    }
    if(changed) void saveState();
    if(['generated','portfolio'].includes(currentViewSource)) renderStocks();
    else renderLabels();
  }).catch(error => addLog('error',`后台分析刷新失败：${error?.message || error}`));
}

async function loadStockHistory(s, force=false){
  const box = document.querySelector(`[data-history-for="${s.code}"]`);
  if(!box || !window.stockApi?.fetchStockHistory) return;
  if(!force && detailHistoryCache.has(s.code)){
    const cached = detailHistoryCache.get(s.code);
    renderHistoryAnalysis(s, cached);
    return cached;
  }
  box.innerHTML = '<div class="note inline-note">正在分析近3个月行情...</div>';
  try{
    const result = await fetchStockAnalysis(s, force, 100);
    renderHistoryAnalysis(s, result);
    renderLabels();
    (result?.errors || []).forEach(msg => addLog('error', msg));
    return result;
  }catch(err){
    const liveBox = document.querySelector(`[data-history-for="${s.code}"]`);
    if(liveBox) liveBox.innerHTML = `<div class="note inline-note">近3个月行情分析失败：${escapeHtml(err.message || err)}</div>`;
    addLog('error', `近3个月行情分析失败：${s.name} ${err.message || err}`);
    return null;
  }
}

function formatChartDate(row){
  const raw = String(row?.time || row?.date || '');
  if(/^\d{12}/.test(raw)) return `${raw.slice(0,4)}-${raw.slice(4,6)}-${raw.slice(6,8)} ${raw.slice(8,10)}:${raw.slice(10,12)}`;
  if(/^\d{8}/.test(raw)) return `${raw.slice(0,4)}-${raw.slice(4,6)}-${raw.slice(6,8)}`;
  return raw.replace('T', ' ').slice(0, 16) || '--';
}

function formatChartVolume(value){
  const number = Number(value);
  if(!Number.isFinite(number)) return '--';
  if(Math.abs(number) >= 1e8) return `${(number / 1e8).toFixed(2)}亿`;
  if(Math.abs(number) >= 1e4) return `${(number / 1e4).toFixed(2)}万`;
  return number.toFixed(0);
}

function chartLegendHtml(period){
  if(period === 'minute') return `<span><i class="legend-price"></i>价格</span><span><i class="legend-average"></i>成交均价</span><span><i class="legend-zero"></i>昨收 / 0%线</span><span><i class="legend-volume"></i>成交量</span>`;
  if(period === 'five-day') return `<span><i class="legend-price"></i>价格</span><span><i class="legend-volume"></i>成交量</span>`;
  if(period === 'hour60') return `<span><i class="legend-up"></i>上涨60分钟K</span><span><i class="legend-down"></i>下跌60分钟K</span><span><i class="legend-volume"></i>成交量（股）</span><span><i class="legend-ma5"></i>MA5</span><span><i class="legend-ma10"></i>MA10</span><span><i class="legend-ma20"></i>MA20</span><span><i class="legend-box-upper"></i>箱体上沿</span><span><i class="legend-box-lower"></i>箱体下沿</span><span><i class="legend-confirm"></i>确认价</span><span><i class="legend-invalidate"></i>失效价</span><span>灰色K线尚未完成</span>`;
  return `<span><i class="legend-up"></i>上涨K线</span><span><i class="legend-down"></i>下跌K线</span><span><i class="legend-volume"></i>成交量</span><span><i class="legend-ma5"></i>MA5 短线</span><span><i class="legend-ma10"></i>MA10 短中期</span><span><i class="legend-ma20"></i>MA20 月度趋势</span><span><i class="legend-ma30"></i>MA30 中期趋势</span><span><i class="legend-ma60"></i>MA60 中长期趋势</span>`;
}

function chartChangePct(rows, index, period, referencePrice){
  const close = Number(rows[index]?.close);
  if(!Number.isFinite(close)) return null;
  let base = null;
  if(period === 'minute') base = Number(referencePrice);
  else if(period === 'five-day'){
    const date = String(rows[index]?.time || '').slice(0, 8);
    const firstOfDay = rows.findIndex(row => String(row.time || '').startsWith(date));
    base = firstOfDay > 0 ? Number(rows[firstOfDay - 1]?.close) : null;
  }else base = index > 0 ? Number(rows[index - 1]?.close) : null;
  return Number.isFinite(base) && base > 0 ? (close / base - 1) * 100 : null;
}

function renderStockChart(canvas, rows, period, selectedIndex=null, referencePrice=null){
  if(!canvas || !rows.length) return;
  const width = Math.max(520, Math.floor(canvas.getBoundingClientRect().width || 760));
  const height = 360;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.floor(width * dpr);
  canvas.height = Math.floor(height * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const margin = {left:54, right:14, top:18, bottom:26};
  const volumeHeight = 68;
  const priceBottom = height - margin.bottom - volumeHeight - 14;
  const plotWidth = width - margin.left - margin.right;
  const validReference = Number(referencePrice) > 0 ? Number(referencePrice) : null;
  const prices = rows.flatMap(row => [Number(row.low) || Number(row.close), Number(row.high) || Number(row.close)]);
  const structure = period === 'hour60' ? canvas._stockChartState?.structure : null;
  const structureLines = [['boxUpper','#2563eb'],['boxLower','#7c3aed'],['confirmationPrice','#d97706'],['invalidationPrice','#dc2626']]
    .filter(([key]) => Number(structure?.[key]) > 0).map(([key,color]) => ({price:Number(structure[key]),color}));
  prices.push(...structureLines.map(row => row.price));
  if(period === 'minute' && validReference) prices.push(validReference);
  let minPrice = Math.min(...prices);
  let maxPrice = Math.max(...prices);
  const padding = Math.max((maxPrice - minPrice) * .08, maxPrice * .002);
  minPrice -= padding;
  maxPrice += padding;
  const priceSpan = Math.max(maxPrice - minPrice, .01);
  const maxVolume = Math.max(...rows.map(row => Number(row.volume) || 0), 1);
  const xAt = index => margin.left + (rows.length === 1 ? plotWidth / 2 : index * plotWidth / (rows.length - 1));
  const yAt = price => margin.top + (maxPrice - price) / priceSpan * (priceBottom - margin.top);
  const volumeTop = priceBottom + 14;

  ctx.font = '11px "Microsoft YaHei", sans-serif';
  ctx.lineWidth = 1;
  for(let i = 0; i <= 4; i += 1){
    const y = margin.top + (priceBottom - margin.top) * i / 4;
    const value = maxPrice - priceSpan * i / 4;
    ctx.strokeStyle = '#e5e7eb';
    ctx.beginPath(); ctx.moveTo(margin.left, y); ctx.lineTo(width - margin.right, y); ctx.stroke();
    ctx.fillStyle = '#64748b';
    ctx.textAlign = 'right';
    ctx.fillText(value.toFixed(2), margin.left - 7, y + 4);
  }

  const isLine = period === 'minute' || period === 'five-day';
  if(period === 'minute' && validReference){
    const zeroY = yAt(validReference);
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = '#94a3b8';
    ctx.beginPath(); ctx.moveTo(margin.left, zeroY); ctx.lineTo(width - margin.right, zeroY); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#64748b';
    ctx.textAlign = 'right';
    ctx.fillText(`昨收 ${validReference.toFixed(2)} / 0.00%`, width - margin.right - 3, zeroY - 4);
    ctx.restore();
  }
  if(isLine){
    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    rows.forEach((row, index) => {
      const x = xAt(index);
      const y = yAt(Number(row.close));
      index ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    });
    ctx.stroke();
    if(period === 'minute'){
      let weightedPrice = 0;
      let totalVolume = 0;
      const averages = rows.map(row => {
        const rowVolume = Math.max(0, Number(row.volume) || 0);
        if(rowVolume > 0){
          weightedPrice += Number(row.close) * rowVolume;
          totalVolume += rowVolume;
        }
        return totalVolume > 0 ? weightedPrice / totalVolume : Number(row.close);
      });
      ctx.strokeStyle = '#d97706';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      averages.forEach((average, index) => index ? ctx.lineTo(xAt(index), yAt(average)) : ctx.moveTo(xAt(index), yAt(average)));
      ctx.stroke();
      ctx.fillStyle = '#2563eb';
      ctx.textAlign = 'left';
      ctx.fillText('价格', margin.left + 8, margin.top + 12);
      ctx.fillStyle = '#d97706';
      ctx.fillText('均价', margin.left + 40, margin.top + 12);
    }
  }else{
    const step = plotWidth / Math.max(rows.length, 1);
    const bodyWidth = Math.max(2, Math.min(8, step * .62));
    rows.forEach((row, index) => {
      const open = Number(row.open) || Number(row.close);
      const close = Number(row.close);
      const high = Number(row.high) || Math.max(open, close);
      const low = Number(row.low) || Math.min(open, close);
      const x = xAt(index);
      const color = row.isFinal === false && period === 'hour60' ? '#94a3b8' : close >= open ? '#dc2626' : '#16a34a';
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.moveTo(x, yAt(high)); ctx.lineTo(x, yAt(low)); ctx.stroke();
      const top = Math.min(yAt(open), yAt(close));
      const bodyHeight = Math.max(1, Math.abs(yAt(open) - yAt(close)));
      ctx.fillRect(x - bodyWidth / 2, top, bodyWidth, bodyHeight);
    });

    const drawMa = (days, color) => {
      if(rows.length < days) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      let started = false;
      rows.forEach((_, index) => {
        if(index < days - 1) return;
        const average = rows.slice(index - days + 1, index + 1).reduce((sum, row) => sum + Number(row.close), 0) / days;
        const x = xAt(index);
        const y = yAt(average);
        started ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
        started = true;
      });
      ctx.stroke();
    };
    drawMa(5, '#2563eb');
    drawMa(10, '#d97706');
    drawMa(20, '#7c3aed');
    if(period !== 'hour60') {
      drawMa(30, '#0891b2');
      drawMa(60, '#475569');
    }
  }
  if(structureLines.length){
    ctx.save();
    ctx.setLineDash([4,4]);
    structureLines.forEach(line => {
      ctx.strokeStyle = line.color;
      ctx.beginPath(); ctx.moveTo(margin.left,yAt(line.price)); ctx.lineTo(width-margin.right,yAt(line.price)); ctx.stroke();
    });
    ctx.restore();
  }

  const barStep = plotWidth / Math.max(rows.length, 1);
  const barWidth = Math.max(1, Math.min(6, barStep * .65));
  rows.forEach((row, index) => {
    const open = Number(row.open) || Number(row.close);
    const close = Number(row.close);
    const barHeight = (Number(row.volume) || 0) / maxVolume * volumeHeight;
    ctx.fillStyle = close >= open ? 'rgba(220,38,38,.55)' : 'rgba(22,163,74,.55)';
    ctx.fillRect(xAt(index) - barWidth / 2, height - margin.bottom - barHeight, barWidth, barHeight);
  });
  ctx.strokeStyle = '#cbd5e1';
  ctx.beginPath(); ctx.moveTo(margin.left, volumeTop); ctx.lineTo(width - margin.right, volumeTop); ctx.stroke();

  const labelIndexes = [...new Set([0, Math.floor((rows.length - 1) / 2), rows.length - 1])];
  labelIndexes.forEach(index => {
    const raw = String(rows[index]?.time || rows[index]?.date || '');
    const label = raw.length >= 12 ? `${raw.slice(4,6)}-${raw.slice(6,8)} ${raw.slice(8,10)}:${raw.slice(10,12)}` : raw.slice(5);
    ctx.fillStyle = '#64748b';
    ctx.textAlign = index === 0 ? 'left' : index === rows.length - 1 ? 'right' : 'center';
    ctx.fillText(label, xAt(index), height - 7);
  });

  if(Number.isInteger(selectedIndex) && rows[selectedIndex]){
    const row = rows[selectedIndex];
    const open = Number(row.open) || Number(row.close);
    const close = Number(row.close);
    const high = Number(row.high) || Math.max(open, close);
    const low = Number(row.low) || Math.min(open, close);
    const closeChangePct = chartChangePct(rows, selectedIndex, period, validReference);
    const x = xAt(selectedIndex);
    const y = yAt(close);
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x, margin.top); ctx.lineTo(x, height - margin.bottom); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(margin.left, y); ctx.lineTo(width - margin.right, y); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#0f172a';
    ctx.beginPath(); ctx.arc(x, y, 3.5, 0, Math.PI * 2); ctx.fill();

    const infoWidth = Math.min(438, plotWidth - 12);
    const infoLeft = x > width * .58 ? margin.left + 6 : width - margin.right - infoWidth - 6;
    ctx.fillStyle = 'rgba(15,23,42,.94)';
    ctx.fillRect(infoLeft, margin.top + 4, infoWidth, 48);
    ctx.font = '11px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(`${formatChartDate(row)}   开 ${open.toFixed(2)}   高 ${high.toFixed(2)}   低 ${low.toFixed(2)}`, infoLeft + 9, margin.top + 22);
    ctx.fillStyle = close >= open ? '#fca5a5' : '#86efac';
    ctx.fillText(`收 ${close.toFixed(2)}   涨跌幅 ${formatPct(closeChangePct)}   成交量 ${formatChartVolume(row.volume)}`, infoLeft + 9, margin.top + 42);

    const priceLabel = close.toFixed(2);
    ctx.font = '10px "Microsoft YaHei", sans-serif';
    const priceWidth = Math.max(42, ctx.measureText(priceLabel).width + 10);
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(margin.left - priceWidth, y - 9, priceWidth, 18);
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.fillText(priceLabel, margin.left - priceWidth / 2, y + 4);
    ctx.restore();
  }
  canvas.dataset.rendered = 'true';
}

function chartIndexFromPointer(canvas, event){
  const state = canvas._stockChartState;
  if(!state?.rows?.length) return null;
  const rect = canvas.getBoundingClientRect();
  const logicalX = (event.clientX - rect.left) * state.width / Math.max(rect.width, 1);
  const ratio = Math.max(0, Math.min(1, (logicalX - state.marginLeft) / state.plotWidth));
  return Math.round(ratio * (state.rows.length - 1));
}

function selectStockChartPoint(canvas, index){
  const state = canvas._stockChartState;
  if(!state || !Number.isInteger(index) || !state.rows[index]) return;
  state.selectedIndex = index;
  const row = state.rows[index];
  canvas.dataset.selectedIndex = String(index);
  canvas.dataset.selectedDate = formatChartDate(row);
  canvas.dataset.selectedClose = String(row.close);
  const closeChangePct = chartChangePct(state.rows, index, state.period, state.referencePrice);
  canvas.dataset.selectedChangePct = closeChangePct == null ? '' : String(closeChangePct);
  canvas.title = `${formatChartDate(row)} 开 ${formatNumber(Number(row.open))} 高 ${formatNumber(Number(row.high))} 低 ${formatNumber(Number(row.low))} 收 ${formatNumber(Number(row.close))} 涨跌幅 ${formatPct(closeChangePct)} 成交量 ${formatChartVolume(row.volume)}`;
  renderStockChart(canvas, state.rows, state.period, index, state.referencePrice);
}

function clearStockChartPoint(canvas){
  const state = canvas._stockChartState;
  if(!state) return;
  state.selectedIndex = null;
  delete canvas.dataset.selectedIndex;
  delete canvas.dataset.selectedDate;
  delete canvas.dataset.selectedClose;
  delete canvas.dataset.selectedChangePct;
  canvas.title = '';
  renderStockChart(canvas, state.rows, state.period, null, state.referencePrice);
}

function bindStockChartInteraction(canvas){
  if(canvas.dataset.interactive === 'true') return;
  canvas.dataset.interactive = 'true';
  canvas.addEventListener('pointermove', event => {
    const state = canvas._stockChartState;
    if(!state || event.pointerType !== 'mouse' && !state.dragging) return;
    selectStockChartPoint(canvas, chartIndexFromPointer(canvas, event));
  });
  canvas.addEventListener('pointerdown', event => {
    const state = canvas._stockChartState;
    if(!state) return;
    const index = chartIndexFromPointer(canvas, event);
    const unlock = state.locked && state.selectedIndex === index;
    state.locked = !unlock;
    state.dragging = true;
    canvas.dataset.locked = String(state.locked);
    if(unlock) clearStockChartPoint(canvas);
    else selectStockChartPoint(canvas, index);
    if(event.pointerType !== 'mouse'){
      event.preventDefault();
      canvas.setPointerCapture?.(event.pointerId);
    }
  });
  canvas.addEventListener('pointerup', () => {
    if(canvas._stockChartState) canvas._stockChartState.dragging = false;
  });
  canvas.addEventListener('pointercancel', () => {
    if(canvas._stockChartState) canvas._stockChartState.dragging = false;
  });
  canvas.addEventListener('pointerleave', () => {
    const state = canvas._stockChartState;
    if(state && !state.locked) clearStockChartPoint(canvas);
  });
  canvas.addEventListener('keydown', event => {
    const state = canvas._stockChartState;
    if(!state || !['ArrowLeft','ArrowRight','Escape'].includes(event.key)) return;
    event.preventDefault();
    if(event.key === 'Escape'){
      state.locked = false;
      canvas.dataset.locked = 'false';
      clearStockChartPoint(canvas);
      return;
    }
    const direction = event.key === 'ArrowLeft' ? -1 : 1;
    const index = Math.max(0, Math.min(state.rows.length - 1, (state.selectedIndex ?? state.rows.length - 1) + direction));
    state.locked = true;
    canvas.dataset.locked = 'true';
    selectStockChartPoint(canvas, index);
  });
}

function drawStockChart(canvas, inputRows, period, referencePrice=null, structure=null){
  if(!canvas) return;
  const rows = (inputRows || []).filter(row => Number.isFinite(Number(row.close)) && Number(row.close) > 0);
  if(!rows.length) return;
  const width = Math.max(520, Math.floor(canvas.getBoundingClientRect().width || 760));
  const validReference = Number(referencePrice) > 0 ? Number(referencePrice) : null;
  canvas._stockChartState = { rows, period, structure, referencePrice:validReference, selectedIndex:null, locked:false, dragging:false, width, marginLeft:54, plotWidth:width - 68 };
  canvas.dataset.locked = 'false';
  canvas.dataset.hasAverageLine = String(period === 'minute');
  canvas.dataset.hasZeroLine = String(period === 'minute' && validReference != null);
  bindStockChartInteraction(canvas);
  renderStockChart(canvas, rows, period, null, validReference);
}

function chartMetaText(result, period, referencePrice){
  const latestIndex = result.rows.length - 1;
  const priceLabel = result.rows[latestIndex]?.isFinal === false ? '最新' : '收盘';
  const closeSummary = period === 'minute' ? '' : ` · ${priceLabel} ${yuan(Number(result.rows[latestIndex]?.close))} · 涨跌 ${formatPct(chartChangePct(result.rows, latestIndex, period, referencePrice))}`;
  const averages = ['day','week','month'].includes(period) ? ' · 均线 MA5 / MA10 / MA20 / MA30 / MA60' : '';
  const structure = period === 'hour60' ? ` · 结构 ${result.structure?.state || '待核验'}` : '';
  const partial = result.rows[latestIndex]?.isFinal === false ? ' · 当期未完成' : '';
  const stale = result.stale ? ' · 数据非最新，不能确认新买点' : '';
  return `${result.source || '行情接口'} · ${result.rows.length} 个数据点${averages}${closeSummary}${structure}${partial}${stale}`;
}

async function loadStockChart(s, period = 'day', force=false){
  activeChartPeriod.set(s.code, period);
  const canvas = document.querySelector(`[data-chart-for="${s.code}"]`);
  const meta = document.querySelector(`[data-chart-meta="${s.code}"]`);
  const legend = document.querySelector(`[data-chart-legend="${s.code}"]`);
  const refreshButton = document.querySelector(`[data-chart-refresh="${s.code}"]`);
  document.querySelectorAll(`[data-chart-period][data-chart-code="${s.code}"]`).forEach(button => button.classList.toggle('active', button.dataset.chartPeriod === period));
  if(legend) legend.innerHTML = chartLegendHtml(period);
  if(!canvas || !meta || !window.stockApi?.fetchStockChart) return;
  const cacheKey = `${s.code}-${period}`;
  const cachedChart = detailChartCache.get(cacheKey);
  const cachedDate = String(cachedChart?.rows?.at(-1)?.time || cachedChart?.rows?.at(-1)?.date || '').slice(0, 10);
  if(!force && cachedChart && Date.now() - Date.parse(cachedChart.fetchedAt || '') < 60 * 1000
    && (period !== 'day' || !s.tradeDate || cachedDate >= s.tradeDate)){
    const result = cachedChart;
    const referencePrice = result.previousClose ?? s.prevClose;
    drawStockChart(canvas, result.rows, period, referencePrice, result.structure);
    meta.textContent = chartMetaText(result,period,referencePrice);
    return result;
  }
  if(detailRequestPending.has(`chart:${cacheKey}`)) return detailRequestPending.get(`chart:${cacheKey}`);
  delete canvas.dataset.rendered;
  meta.textContent = '正在加载走势数据...';
  if(refreshButton){
    refreshButton.disabled = true;
    refreshButton.textContent = '刷新中';
  }
  return withDetailPending(`chart:${cacheKey}`, async () => {
    try{
      let result = null;
      result = await window.stockApi.fetchStockChart({code:s.code, period, force});
      setBoundedCache(detailChartCache, cacheKey, {...result, fetchedAt:result.fetchedAt || new Date().toISOString()}, 40);
      if(period === 'minute' && typeof renderIntradayTPanel === 'function') renderIntradayTPanel(s.code);
      const liveCanvas = document.querySelector(`[data-chart-for="${s.code}"]`);
      const liveMeta = document.querySelector(`[data-chart-meta="${s.code}"]`);
      if(activeChartPeriod.get(s.code) !== period || !liveCanvas) return result;
      const referencePrice = result.previousClose ?? s.prevClose;
      drawStockChart(liveCanvas, result.rows, period, referencePrice, result.structure);
      if(liveMeta) liveMeta.textContent = chartMetaText(result,period,referencePrice);
      return result;
    }catch(err){
      const liveMeta = document.querySelector(`[data-chart-meta="${s.code}"]`);
      if(activeChartPeriod.get(s.code) === period && liveMeta){
        liveMeta.textContent = `走势加载失败：${err.message || err}`;
      }
      addLog('error', `走势加载失败：${s.name} ${period} ${err.message || err}`);
      return null;
    }finally{
      const liveRefresh = document.querySelector(`[data-chart-refresh="${s.code}"]`);
      if(activeChartPeriod.get(s.code) === period && liveRefresh){
        liveRefresh.disabled = false;
        liveRefresh.textContent = '刷新';
      }
    }
  });
}

async function loadCompanyProfile(s, force=false){
  const box = document.querySelector(`[data-profile-for="${s.code}"]`);
  if(!box || !window.stockApi?.fetchCompanyProfile) return;
  if(!force && detailProfileCache.has(s.code)){
    const cached = detailProfileCache.get(s.code);
    renderCompanyProfile(s.code, cached, s);
    return cached;
  }
  return withDetailPending(`profile:${s.code}`, async () => {
    box.innerHTML = '<p><b>公司产业：</b>正在加载公司资料...</p>';
    try{
      const result = await window.stockApi.fetchCompanyProfile({code:s.code, name:s.name, sector:s.sector, force});
      setBoundedCache(detailProfileCache, s.code, result, 120);
      renderCompanyProfile(s.code, result, s);
      (result?.errors || []).forEach(msg => addLog('error', msg));
      return result;
    }catch(err){
      renderCompanyProfile(s.code, {}, s);
      addLog('error', `公司资料加载失败：${s.name} ${err.message || err}`);
      return null;
    }
  });
}

function renderStockNews(code, result){
  const box = document.querySelector(`[data-news-for="${code}"]`);
  if(!box) return;
  const news = [...(result?.news || [])].sort((a, b) => {
    const timestamp = value => {
      const text = String(value || '').trim().replace(/^(\d{4}-\d{2}-\d{2})\s+/, '$1T');
      const parsed = Date.parse(text);
      return Number.isFinite(parsed) ? parsed : 0;
    };
    return timestamp(b.publishedAt) - timestamp(a.publishedAt);
  });
  if(!news.length){
    box.innerHTML = '<div class="note inline-note">暂未获取到最新资讯，稍后可重新打开详情刷新。</div>';
    return;
  }
  box.innerHTML = news.map(item => {
    const link = safeHttpUrl(item.link);
    const body = `<b>${escapeHtml(item.title)}</b>
      <span>${escapeHtml(item.source || '')}${item.publishedAt ? ` · ${escapeHtml(item.publishedAt)}` : ''}</span>
      ${item.summary ? `<em>${escapeHtml(item.summary)}</em>` : ''}`;
    if(!link) return `<div class="news-row">${body}</div>`;
    return `<a class="news-row" href="${escapeHtml(link)}" data-news-link="${escapeHtml(link)}">${body}</a>`;
  }).join('');
  box.querySelectorAll('[data-news-link]').forEach(a => {
    a.onclick = (e) => {
      e.preventDefault();
      window.stockApi?.openExternal?.(a.dataset.newsLink);
    };
  });
}

async function loadStockNews(s, force=false){
  const box = document.querySelector(`[data-news-for="${s.code}"]`);
  if(!box || !window.stockApi?.fetchStockNews) return;
  if(!force && detailNewsCache.has(s.code)){
    const cached = detailNewsCache.get(s.code);
    renderStockNews(s.code, cached);
    return cached;
  }
  return withDetailPending(`news:${s.code}`, async () => {
    box.innerHTML = '<div class="note inline-note">正在加载最新资讯...</div>';
    try{
      const result = await window.stockApi.fetchStockNews({code:s.code, name:s.name, force});
      setBoundedCache(detailNewsCache, s.code, result, 120);
      renderStockNews(s.code, result);
      (result?.errors || []).forEach(msg => addLog('error', msg));
      return result;
    }catch(err){
      const liveBox = document.querySelector(`[data-news-for="${s.code}"]`);
      if(liveBox) liveBox.innerHTML = `<div class="note inline-note">资讯加载失败：${escapeHtml(err.message || err)}</div>`;
      addLog('error', `资讯加载失败：${s.name} ${err.message || err}`);
      return null;
    }
  });
}

async function refreshStockDetail(s){
  const button = document.querySelector(`[data-detail-refresh="${s.code}"]`);
  if(!button || button.disabled) return;
  button.disabled = true;
  button.textContent = '刷新分析中';
  addLog('info', `开始刷新个股综合分析：${s.name} ${s.code}`);
  const period = activeChartPeriod.get(s.code) || 'day';
  try{
    const results = await Promise.allSettled([
      loadLatestDetailQuote(s),
      loadStockHistory(s, true)
    ]);
    const updated = findStockByCode(s.code) || s;
    const historyResult = detailHistoryCache.get(s.code)
      || (results[1].status === 'fulfilled' ? results[1].value : null);
    if(activeDetailCode === s.code && historyResult) renderHistoryAnalysis(updated, historyResult);
    const failed = results.filter(result => result.status === 'rejected' || !result.value).length;
    const partialErrors = results.flatMap(result => result.status === 'fulfilled' ? result.value?.errors || [] : []).length;
    void Promise.allSettled([
      loadStockFundFlow(updated, false),
      loadCompanyProfile(updated, false),
      loadStockChart(updated, period, true),
      loadStockNews(updated, false),
      latestMarketOverview || loadMarketOverview(false, true)
    ]);
    if(failed) notify(`个股综合分析部分刷新失败（${failed}项），已保留可用数据`, 'warn');
    else notify(partialErrors ? '个股综合分析已更新，部分数据源已自动切换' : '个股最新行情与技术分析已更新', partialErrors ? 'warn' : 'success');
    addLog(failed ? 'warn' : 'success', `个股综合分析刷新完成：${s.name}`, {failed, partialErrors, period});
  }catch(err){
    notify(`个股综合分析刷新失败：${err.message || err}`, 'error');
    addLog('error', `个股综合分析刷新失败：${s.name}`, {message:err.message || String(err)});
  }finally{
    if(button.isConnected){
      button.disabled = false;
      button.textContent = '刷新分析';
    }
  }
}

function portfolioIndustryConcentration(positions){
  const groups = new Map();
  let total = 0;
  for(const position of positions || []){
    const value = portfolioMetrics(position).marketValue;
    if(value === null) continue;
    const industry = position?.sector || position?.stock?.sector || '行业待确认';
    total += value;
    groups.set(industry, (groups.get(industry) || 0) + value);
  }
  return [...groups].map(([industry, value]) => ({industry, value, weight:total ? value / total : 0})).sort((a,b) => b.value - a.value);
}

function localTradeDate(){
  const now = new Date();
  const offset = now.getTimezoneOffset() * 60000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}

function stockAiEvidence(s){
  const result = detailHistoryCache.get(s.code) || {};
  const analysis = result.analysis || {};
  const news = detailNewsCache.get(s.code)?.news || [];
  const evidence = [
    {id:'PRICE',text:`现价${s.price ?? '--'}，当日涨跌${s.changePct ?? '--'}%，成交额${s.amount ?? '--'}`},
    {id:'TREND',text:`近5/20/60日涨跌${analysis.return5 ?? '--'}%/${analysis.return20 ?? '--'}%/${analysis.return60 ?? '--'}%，MA20/MA30为${analysis.ma20 ?? '--'}/${analysis.ma30 ?? '--'}`},
    {id:'VOLUME',text:`量比${analysis.volumeRatio ?? s.snapshotVolumeRatio ?? '--'}，量能状态${analysis.volume || '--'}`},
    {id:'CAPITAL',text:analysis.capitalSetupAssessment?.summary || `主力净额${s.mainNetInflow ?? '--'}，净占比${s.mainNetPct ?? '--'}%`},
    {id:'MARKET',text:stockMarketContext(s) || '大盘环境待确认'},
    {id:'RISK',text:result.riskProfile?.summary || '未来半年公司风险待确认'},
    ...news.slice(0, 5).map((item, index) => ({id:`NEWS${index + 1}`,text:`${item.publishedAt || '时间待确认'} ${item.title}`}))
  ];
  return {code:s.code, analysisId:result.snapshotId || analysis.scoreCard?.snapshotId || '', evidence};
}

async function explainStockWithAi(s){
  const box = document.querySelector(`[data-ai-explanation-for="${s.code}"]`);
  const button = document.querySelector(`[data-ai-explain="${s.code}"]`);
  if(!box || !button || !window.stockApi?.explainStockWithAi) return;
  button.disabled = true;
  button.textContent = '解释中';
  box.classList.remove('hidden');
  box.textContent = '正在按当前快照证据生成解释...';
  try{
    const result = await window.stockApi.explainStockWithAi(stockAiEvidence(s));
    const liveBox = document.querySelector(`[data-ai-explanation-for="${s.code}"]`);
    if(liveBox){
      liveBox.classList.remove('hidden');
      liveBox.textContent = result.ok ? result.text : result.message || 'AI解释暂不可用';
      liveBox.classList.toggle('error', Boolean(result.configured && !result.ok));
    }
  }catch(err){
    const liveBox = document.querySelector(`[data-ai-explanation-for="${s.code}"]`);
    if(liveBox){
      liveBox.classList.remove('hidden');
      liveBox.textContent = `AI解释失败：${err.message || err}`;
      liveBox.classList.add('error');
    }
  }finally{
    const liveButton = document.querySelector(`[data-ai-explain="${s.code}"]`);
    if(liveButton){
      liveButton.disabled = false;
      liveButton.textContent = 'AI证据解释';
    }
  }
}

function renderDetailPanel(){
  const panel = $('detailPanel');
  if(!panel) return;
  const s = findStockByCode(activeDetailCode);
  if(!s){ if(typeof stopDetailLiveMonitor === 'function') stopDetailLiveMonitor(); panel.classList.add('hidden'); panel.innerHTML = ''; return; }
  panel.classList.remove('hidden');
  const initialIndustry = reliableIndustry(s.sector);
  const chartPeriod = activeChartPeriod.get(s.code) || 'day';
  const forceLatest = forceDetailRefreshCode === s.code;
  const holdingPeriod = stockHoldingPeriod(s, detailHistoryCache.get(s.code));
  if(forceLatest) forceDetailRefreshCode = null;
  panel.innerHTML = `<div class="detail-head">
      <div>
        <div class="detail-title-row">
          <h2>${escapeHtml(s.name)} <span>${escapeHtml(s.code)}</span>${stockBoardBadgeHtml(s.code)}<span data-detail-abnormal-badge="${s.code}">${typeof stockAbnormalBadgeHtml === 'function' ? stockAbnormalBadgeHtml(s, detailHistoryCache.get(s.code)) : ''}</span></h2>
          <div class="detail-tags" data-detail-tags-for="${s.code}">${holdingPeriod ? `<span class="badge ${horizonBadgeTone(holdingPeriod)} holding-period-tag">${escapeHtml(holdingPeriod)}</span>` : ''}${stockTagsHtml(s)}</div>
        </div>
        <p data-detail-sector="${s.code}">${escapeHtml(initialIndustry)}</p>
      </div>
      <div class="detail-head-actions"><button class="small detail-refresh" data-detail-refresh="${s.code}">刷新分析</button><button class="small" data-ai-explain="${s.code}">AI证据解释</button><button class="small" data-detail-add-label="${s.code}">添加到标签</button><button id="closeDetail" class="small">关闭</button></div>
    </div>
    <div class="detail-quote-card">
      <div class="detail-price-banner">
        <div class="detail-price-main">
          <div class="metric-primary ${pctClass(s.changePct)}"><b data-quote-price-for="${s.code}">${yuan(s.price)}</b><span>当前价</span></div>
          <div class="${pctClass(s.changePct)}"><b data-quote-changePct-for="${s.code}">${formatPct(s.changePct)}</b><span>涨跌幅</span></div>
          <div class="${pctClass(s.change)}"><b data-quote-change-for="${s.code}">${formatNumber(s.change)}</b><span>涨跌额</span></div>
        </div>
        <div class="detail-price-aside">
          <div class="up"><b data-quote-upperLimit-for="${s.code}">${metricValue(s.upperLimit, yuan)}</b><span>涨停价</span></div>
          <div class="down"><b data-quote-lowerLimit-for="${s.code}">${metricValue(s.lowerLimit, yuan)}</b><span>跌停价</span></div>
          <div class="${pctClass(s.mainNetInflow)}"><b data-fund-net-for="${s.code}">${metricValue(s.mainNetInflow, money)}</b><span>主力净额</span></div>
          <div class="${pctClass(s.mainNetPct)}"><b data-fund-pct-for="${s.code}">${metricValue(s.mainNetPct, formatPct)}</b><span>主力净占比</span></div>
        </div>
      </div>
      <div class="detail-metrics-compact">
        <div><b data-quote-open-for="${s.code}">${yuan(s.open)}</b><span>今开</span></div>
        <div><b data-quote-high-for="${s.code}">${yuan(s.high)}</b><span>最高</span></div>
        <div><b data-quote-low-for="${s.code}">${yuan(s.low)}</b><span>最低</span></div>
        <div><b data-quote-prevClose-for="${s.code}">${yuan(s.prevClose)}</b><span>昨收</span></div>
        <div><b data-quote-amplitude-for="${s.code}">${metricValue(s.amplitude, value => `${formatNumber(value,2)}%`)}</b><span>振幅</span></div>
        <div><b data-quote-amount-for="${s.code}">${money(s.amount)}</b><span>成交额</span></div>
        <div><b data-quote-volume-for="${s.code}">${volume(s.volume)}</b><span>成交量</span></div>
        <div><b data-quote-turnoverRate-for="${s.code}">${metricValue(s.turnoverRate, value => `${formatNumber(value,2)}%`)}</b><span>换手率</span></div>
        <div><b data-quote-snapshotVolumeRatio-for="${s.code}">${metricValue(s.snapshotVolumeRatio, value => formatNumber(value,2))}</b><span>量比</span></div>
        <div><b data-quote-peRatio-for="${s.code}">${metricValue(s.peRatio, value => formatNumber(value,2))}</b><span>动态 PE</span></div>
        <div><b data-quote-pbRatio-for="${s.code}">${metricValue(s.pbRatio, value => formatNumber(value,2))}</b><span>PB</span></div>
        <div><b data-quote-totalMarketCap-for="${s.code}">${marketCapValue(s.totalMarketCap)}</b><span>总市值</span></div>
        <div><b data-quote-floatMarketCap-for="${s.code}">${metricValue(s.floatMarketCap, money)}</b><span>流通市值</span></div>
        <div><b data-fund-in-for="${s.code}">${metricValue(s.mainInflow, money)}</b><span>主力流入</span></div>
        <div><b data-fund-out-for="${s.code}">${metricValue(s.mainOutflow, money)}</b><span>主力流出</span></div>
      </div>
    </div>
    <div class="detail-live-brief">
      <p class="ai-explanation hidden" data-ai-explanation-for="${s.code}"></p>
      <p class="live-brief-line" data-analysis-for="${s.code}"><b>盘口与联动速览：</b>${escapeHtml(analysisText(s))}</p>
    </div>
    <div class="detail-chart">
      <div class="chart-head"><div class="chart-title"><h3>多周期交互走势</h3><button class="small chart-refresh" data-chart-refresh="${s.code}" title="重新加载当前周期走势" aria-label="刷新个股走势">刷新</button></div><div class="chart-tabs">
        ${[['minute','分时'],['five-day','五日'],['hour60','60分钟'],['day','日K'],['week','周K'],['month','月K']].map(([key,label]) => `<button class="small ${chartPeriod === key ? 'active' : ''}" data-chart-period="${key}" data-chart-code="${s.code}">${label}</button>`).join('')}
      </div></div>
      <div class="chart-legend" data-chart-legend="${s.code}">${chartLegendHtml(chartPeriod)}</div>
      <canvas class="stock-chart" data-chart-for="${s.code}" aria-label="${escapeHtml(s.name)}走势图" tabindex="0"></canvas>
      <div class="chart-meta" data-chart-meta="${s.code}">正在加载走势数据...</div>
    </div>
    <section class="intraday-t-slot" data-intraday-t-for="${s.code}"></section>
    <div class="detail-news detail-analysis-hub" data-history-for="${s.code}"><div class="note inline-note">正在分析近3个月行情与多维策略...</div></div>
    <div class="detail-info-grid">
      <div class="detail-text detail-company-card">
        <h3>公司行业与主营概况</h3>
        <p data-industry-for="${s.code}"><b>行业 / 分类：</b>${escapeHtml(initialIndustry || '正在加载行业资料...')}</p>
        <div data-profile-for="${s.code}"><p><b>公司产业：</b>正在加载公司资料...</p></div>
      </div>
      <div class="detail-news detail-news-card">
        <h3>最新个股资讯</h3>
        <div data-news-for="${s.code}"></div>
      </div>
    </div>
    <div class="detail-simulation-hub">
      <div class="detail-section-head">
        <h3>模拟交易</h3>
        <span>与实盘隔离 · 自动校验 A 股 T+1 与科创板 200 股规则</span>
      </div>
      ${simulatedTradePanel(s)}
      ${researchAccountPanel(s)}
    </div>
    <div class="detail-source-footer">
      <p data-current-for="${s.code}"><b>当前情况：</b>${escapeHtml(s.news || '--')}</p>
      <p data-fund-source-for="${s.code}"><b>资金数据：</b>正在汇总主力流入/流出...</p>
      <p data-quote-source-for="${s.code}"><b>行情数据源：</b>${escapeHtml(s.source || '本地初始数据')}；<b>更新时间：</b>${s.fetchedAt ? escapeHtml(new Date(s.fetchedAt).toLocaleString('zh-CN', {hour12:false})) : '--'}</p>
    </div>
    <div class="detail-sticky-actions"><button class="primary" data-detail-add-label="${s.code}">添加到标签</button></div>`;
  $('closeDetail').onclick = () => {
    if(typeof stopDetailLiveMonitor === 'function') stopDetailLiveMonitor();
    activeDetailCode = null;
    if(currentViewSource === 'label'){
      stocks = [];
      currentViewSource = 'empty';
      renderStocks();
      return;
    }
    renderDetailPanel();
  };
  panel.querySelectorAll('[data-detail-refresh]').forEach(button => button.onclick = () => refreshStockDetail(s));
  panel.querySelectorAll('[data-ai-explain]').forEach(button => button.onclick = () => explainStockWithAi(s));
  panel.querySelectorAll('[data-detail-add-label]').forEach(button => button.onclick = () => openStockLabelPanel(s.code));
  panel.querySelectorAll('[data-sim-trade]').forEach(button => button.onclick = () => executeSimulatedTrade(button.dataset.simCode, button.dataset.simTrade));
  panel.querySelectorAll('[data-research-trade]').forEach(button => button.onclick = () => executeResearchTrade(button.dataset.researchCode, button.dataset.researchTrade));
  panel.querySelector('[data-create-research-account]')?.addEventListener('click', createResearchAccountFromPanel);
  panel.querySelectorAll('[data-sim-sell-ratio]').forEach(button => button.onclick = () => {
    const position = portfolioPosition(button.dataset.simCode);
    const held = Math.max(0, Number(position?.quantity) || 0);
    const ratio = Number(button.dataset.simSellRatio);
    const isStar = /^68[89]\d{3}$/.test(String(button.dataset.simCode || ''));
    const minLot = isStar ? 200 : 100;
    const quantity = ratio >= 1 || held <= minLot
      ? held
      : isStar ? Math.min(held, Math.max(200, Math.floor(held * ratio)))
        : Math.min(held, Math.max(100, Math.floor(held * ratio / 100) * 100));
    const input = panel.querySelector(`[data-sim-sell-quantity="${button.dataset.simCode}"]`);
    if(input) input.value = String(quantity);
  });
  panel.querySelectorAll('[data-chart-period]').forEach(button => button.onclick = () => loadStockChart(s, button.dataset.chartPeriod, false));
  panel.querySelectorAll('[data-chart-refresh]').forEach(button => button.onclick = () => loadStockChart(s, activeChartPeriod.get(s.code) || chartPeriod, true));
  loadCompanyProfile(s);
  loadStockHistory(s, false);
  loadStockNews(s, false);
  loadStockChart(s, chartPeriod, false);
  loadStockFundFlow(s, false);
  if(forceLatest) loadLatestDetailQuote(s);
  if(typeof renderIntradayTPanel === 'function') renderIntradayTPanel(s.code);
  if(typeof scheduleDetailLiveMonitor === 'function') scheduleDetailLiveMonitor(s.code);
}

function toggle(code){
  if(!code) return;
  selected.has(code) ? selected.delete(code) : selected.add(code);
  addLog('info', `${selected.has(code) ? '选中' : '取消选中'} ${code}`);
  renderStocks();
}
function refreshTime(extra=''){
  $('lastUpdated').textContent = `最后刷新：${nowText()}${extra ? '；' + extra : ''}`;
}

function parseQuoteResponse(response){
  if(Array.isArray(response)) return {quotes: response, errors: [], warnings: [], requested: response.length, updated: response.length, cached: 0, failed: 0};
  return {
    quotes: response?.quotes || [],
    errors: response?.errors || [],
    warnings: response?.warnings || [],
    requested: response?.requested || 0,
    updated: response?.updated ?? response?.quotes?.filter(q => !q.stale).length ?? 0,
    cached: response?.cached ?? response?.quotes?.filter(q => q.stale).length ?? 0,
    failed: response?.failed ?? 0
  };
}

function recordQuoteMessages(result){
  result.warnings.forEach(msg => addLog('warn', msg));
  result.errors.forEach(msg => addLog('error', msg));
}

function quoteResultMessage(prefix, result){
  const parts = [`实时更新 ${result.updated}/${result.requested} 只`];
  if(result.cached) parts.push(`缓存 ${result.cached} 只`);
  if(result.failed) parts.push(`失败 ${result.failed} 只`);
  return `${prefix}：${parts.join('，')}`;
}

function quoteResultType(result){
  if(!result.updated) return 'error';
  return result.cached || result.failed ? 'warn' : 'success';
}

function quoteSupersedesAnalysis(analysis, quote){
  if(!analysis || !quote) return false;
  if(quote.tradeDate && analysis.tradeDate && quote.tradeDate !== analysis.tradeDate) return true;
  const quoteAt = Date.parse(quote.quoteObservedAt || quote.fetchedAt || '');
  const analyzedAt = Date.parse(analysis.analyzedAt || '');
  return Number.isFinite(quoteAt) && (!Number.isFinite(analyzedAt) || quoteAt > analyzedAt);
}

function applyQuoteData(quotes){
  const map = new Map(quotes.map(q => [q.code, q]));
  const mergeStockQuote = (s) => {
    const q = map.get(s.code);
    if(!q || q.price == null) return s;
    const analysisExpired = quoteSupersedesAnalysis(s.analysis,q);
    const merged = {
      ...s,
      name: q.name || s.name,
      price: q.price,
      changePct: q.changePct ?? s.changePct,
      change: q.change ?? s.change,
      volume: q.volume ?? s.volume,
      amount: q.amount ?? s.amount,
      high: q.high ?? s.high,
      low: q.low ?? s.low,
      open: q.open ?? s.open,
      prevClose: q.prevClose ?? s.prevClose,
      amplitude: q.amplitude ?? s.amplitude,
      turnoverRate: q.turnoverRate ?? s.turnoverRate,
      peRatio: q.peRatio ?? s.peRatio,
      snapshotVolumeRatio: q.snapshotVolumeRatio ?? s.snapshotVolumeRatio,
      pbRatio: q.pbRatio ?? s.pbRatio,
      upperLimit: q.upperLimit ?? s.upperLimit,
      lowerLimit: q.lowerLimit ?? s.lowerLimit,
      totalMarketCap: q.totalMarketCap ?? s.totalMarketCap,
      floatMarketCap: q.floatMarketCap ?? s.floatMarketCap,
      mainNetInflow: q.mainNetInflow ?? null,
      mainNetPct: q.mainNetPct ?? null,
      mainInflow:q.mainInflow ?? null,
      mainOutflow:q.mainOutflow ?? null,
      fundFlowDate:q.fundFlowDate || '',
      fundFlowObservedAt:q.fundFlowObservedAt || '',
      fundFlowSource:q.fundFlowSource || '',
      fundFlowStatus:q.fundFlowStatus || 'missing',
      tradeDate:q.tradeDate || '',
      quoteObservedAt:q.quoteObservedAt || '',
      source: q.source || s.source,
      fetchedAt: q.fetchedAt || s.fetchedAt,
      stale: Boolean(q.stale),
      analysis:analysisExpired ? undefined : s.analysis,
      investmentAnalysis:analysisExpired ? undefined : s.investmentAnalysis,
      analysisStaleReason:analysisExpired ? '行情已更新，旧分析已停用，请打开详情重新分析' : '',
      news: q.stale
        ? `实时接口未返回数据，当前显示缓存行情（${q.fetchedAt ? new Date(q.fetchedAt).toLocaleString('zh-CN', {hour12:false}) : '时间未知'}）。`
        : `实际行情已刷新：${formatPct(q.changePct)}，成交额${money(q.amount)}，主力净流入${metricValue(q.mainNetInflow, money)}。`
    };
    const abnormalMovement = q.abnormalMovement || (typeof resolveStockAbnormalMovement === 'function' ? resolveStockAbnormalMovement({...merged, abnormalMovement:null}) : merged.abnormalMovement);
    return {...merged, abnormalMovement, status: updateStatusByQuote(merged)};
  };
  stocks = stocks.map(mergeStockQuote);
  labels = labels.map(label => ({...label, stocks: label.stocks.map(stock => {
    const updated = mergeStockQuote(stock);
    return updated.favoriteBasePrice == null && Number(updated.price) > 0
      ? {...updated, favoriteBasePrice:Number(updated.price), favoriteAddedAt:updated.favoriteAddedAt || new Date().toISOString()}
      : updated;
  })}));
  if(typeof favoriteIndexes !== 'undefined') favoriteIndexes.cache = null;
  portfolio = portfolio.map(position => {
    const q = map.get(position.code);
    if(!q || q.price == null) return position;
    const snapshot = mergeStockQuote({...portfolioStock(position), ...position.stock});
    return {
      ...position,
      name:q.name || position.name,
      lastPrice:q.price,
      changePct:q.changePct ?? position.changePct,
      source:q.source || position.source,
      fetchedAt:q.fetchedAt || position.fetchedAt,
      stock:snapshot
    };
  });
}

async function refreshMarket(){
  if(isRefreshing) return;
  const codes = [...new Set([...stocks.map(stock=>stock.code),...favoriteIndexes().byCode.keys(),
    ...portfolio.filter(position => Number(position.quantity) > 0).map(position=>position.code)])];
  if(!codes.length){
    notify('当前没有股票可刷新', 'warn');
    return;
  }
  isRefreshing = true;
  $('refreshAll').textContent = '刷新中...';
  $('refreshLabel').textContent = '刷新中';
  notify(`开始刷新主显示区和全部标签，共 ${codes.length} 只`, 'info');
  try{
    if(!window.stockApi?.fetchQuotes){
      throw new Error('行情接口未加载。请通过 npm start 启动 Electron 应用，不要直接用浏览器打开 index.html。');
    }
    const result = parseQuoteResponse(await window.stockApi.fetchQuotes(codes));
    const quotes = result.quotes;
    recordQuoteMessages(result);
    if(!quotes.length){
      refreshTime('本次未获取到新行情，已保留当前数据');
      notify(`刷新失败：未获取到新行情${result.errors.length ? '，请查看日志' : ''}`, 'error');
      saveState();
      return;
    }
    applyQuoteData(quotes);
    saveState();
    refreshSecondaryData(codes);
    refreshTime(`多源行情：实时 ${result.updated} 只，缓存 ${result.cached} 只`);
    notify(quoteResultMessage('全量刷新完成', result), quoteResultType(result));
  }catch(err){
    console.error(err);
    refreshTime('行情刷新失败，请检查网络或稍后重试');
    notify(`刷新失败：${err.message || err}`, 'error');
  }finally{
    isRefreshing = false;
    $('refreshAll').textContent = '刷新实际行情';
    $('refreshLabel').textContent = '刷新';
    renderStocks();
  }
}

async function refreshActiveLabel(){
  if(isRefreshing) return;
  const label = labels.find(x => x.name === activeLabel);
  const codes = [...new Set(label?.stocks.map(s => s.code) || [])];
  if(!codes.length){
    notify('当前标签没有股票可刷新', 'warn');
    return;
  }
  isRefreshing = true;
  $('refreshLabel').textContent = '刷新中';
  notify(`开始刷新标签「${label.name}」，共 ${codes.length} 只`, 'info');
  try{
    if(!window.stockApi?.fetchQuotes){
      throw new Error('行情接口未加载。请通过 npm start 启动 Electron 应用。');
    }
    const result = parseQuoteResponse(await window.stockApi.fetchQuotes(codes));
    recordQuoteMessages(result);
    if(!result.quotes.length){
      refreshTime(`标签「${label.name}」刷新失败`);
      notify(`标签「${label.name}」刷新失败：未获取到新行情`, 'error');
      saveState();
      return;
    }
    applyQuoteData(result.quotes);
    saveState();
    refreshSecondaryData(codes);
    refreshTime(`标签「${label.name}」实时更新 ${result.updated} 只`);
    notify(quoteResultMessage(`标签「${label.name}」刷新完成`, result), quoteResultType(result));
  }catch(err){
    console.error(err);
    refreshTime(`标签「${label.name}」刷新失败`);
    notify(`标签「${label.name}」刷新失败：${err.message || err}`, 'error');
  }finally{
    isRefreshing = false;
    $('refreshLabel').textContent = '刷新';
    renderStocks();
  }
}

async function refreshCodes(codes){
  try{
    if(!window.stockApi?.fetchQuotes) return;
    const result = parseQuoteResponse(await window.stockApi.fetchQuotes(codes));
    const quotes = result.quotes;
    recordQuoteMessages(result);
    if(!quotes.length) return;
    applyQuoteData(quotes);
    saveState();
    refreshSecondaryData(codes);
    notify(quoteResultMessage('新增股票行情刷新完成', result), quoteResultType(result));
    renderStocks();
  }catch(err){
    console.warn('单只股票行情刷新失败，已保留占位数据', err);
    notify(`新增股票行情刷新失败：${err.message || err}`, 'warn');
  }
}

async function generateStockPool(){
  const command = $('commandInput').value.trim();
  if(!command){
    notify('生成/更新股票池失败：命令为空', 'error');
    return;
  }
  const requestId = ++stockPoolRequestId;
  $('searchInput').value = '';
  cancelPendingSearch();
  stocks = [];
  currentViewSource = 'empty';
  selected.clear();
  activeDetailCode = null;
  onlineSearchResults = [];
  searchStatus = '';
  renderStocks();
  addLog('action', '执行生成股票池', { command });
  notify('开始按通用行业脚本查找股票：解析命令 -> 多源搜索 -> 行业兜底 -> 分类生成', 'info');
  try{
    if(!window.stockApi?.runIndustryWorkflow){
      throw new Error('通用行业查找接口未加载。请通过 npm start 启动 Electron 应用。');
    }
    const response = await window.stockApi.runIndustryWorkflow(command);
    if(requestId !== stockPoolRequestId || currentViewSource !== 'empty') return;
    (response?.errors || []).forEach(msg => addLog('error', msg));
    const generatedStocks = (response?.stocks || []).map(s => ({
      ...s,
      name: cleanDisplayName(s.name),
      reason: s.reason || '所属产业链 + 行情表现 + 关注理由待确认。',
      news: s.news || '等待刷新实际行情。'
    })).filter(s => /^\d{6}$/.test(String(s.code || '')) && s.name);
    if(!generatedStocks.length){
      notify('生成/更新股票池失败：本次流程没有找到股票，主显示区已清空', 'error');
      return;
    }
    stocks = generatedStocks;
    currentViewSource = 'generated';
    if($('tagName')) $('tagName').value = response?.subject || labelNameFromCommand(command);
    selected.clear();
    activeDetailCode = null;
    onlineSearchResults = [];
    searchStatus = '';
    renderStocks();
    refreshTime(`命令查找完成，生成 ${generatedStocks.length} 只`);
    notify(`生成/更新股票池完成：已清空旧主列表，显示本次生成的 ${generatedStocks.length} 只股票；未自动保存为标签`, generatedStocks.length ? 'success' : 'warn');
    if(generatedStocks.length) await refreshCodes(generatedStocks.map(s => s.code));
  }catch(err){
    if(requestId !== stockPoolRequestId) return;
    notify(`生成/更新股票池失败：${err.message || err}`, 'error');
  }
}

function cancelPendingSearch(){
  clearTimeout(searchTimer);
  searchSeq++;
}

async function runOnlineSearch(seq, keyword){
  if(!window.stockApi?.searchStocks || keyword.length < 2){
    if(seq === searchSeq){
      onlineSearchResults = [];
      renderStocks();
    }
    return;
  }
  try{
    addLog('action', '执行线上搜索股票', { keyword });
    stocks = [];
    currentViewSource = 'empty';
    selected.clear();
    activeDetailCode = null;
    onlineSearchResults = [];
    searchStatus = `正在搜索「${keyword}」...`;
    renderStocks();
    const response = await window.stockApi.searchStocks(keyword);
    if(seq !== searchSeq) return;
    const results = Array.isArray(response) ? response : (response?.results || []);
    (response?.errors || []).forEach(msg => addLog('error', msg));
    const cleaned = results.map(item => ({...item, name: cleanDisplayName(item.name)})).filter(item => item.name && /^\d{6}$/.test(String(item.code || '')));
    stocks = cleaned.map(defaultStockFromSearch);
    currentViewSource = cleaned.length ? 'search' : 'empty';
    onlineSearchResults = [];
    searchStatus = cleaned.length ? '' : `未找到「${keyword}」的线上结果`;
    if(cleaned.length){
      notify(`线上搜索完成：${keyword}，找到 ${cleaned.length} 个结果${response?.source ? `（${response.source}）` : ''}`, 'success');
      refreshCodes(stocks.map(s => s.code));
    }else{
      notify(`线上搜索无结果：${keyword}${response?.errors?.length ? '，请查看日志；可能是网络接口不可用' : ''}`, 'warn');
    }
  }catch(err){
    if(seq !== searchSeq) return;
    onlineSearchResults = [];
    searchStatus = `线上搜索失败：${err.message || err}`;
    notify(`线上搜索失败：${err.message || err}`, 'error');
  }
  renderStocks();
}

function handleSearchInput(){
  const keyword = $('searchInput').value.trim();
  clearTimeout(searchTimer);
  const seq = ++searchSeq;
  if(keyword.length < 2){
    onlineSearchResults = [];
    searchStatus = '';
    renderStocks();
    return;
  }
  stocks = [];
  currentViewSource = 'empty';
  selected.clear();
  activeDetailCode = null;
  onlineSearchResults = [];
  searchStatus = `准备搜索「${keyword}」...`;
  renderStocks();
  searchTimer = setTimeout(() => runOnlineSearch(seq, keyword), 350);
}

function toggleFilteredSelection(){
  const fs = filteredStocks();
  if(!fs.length) return;
  const allSelected = fs.every(s => selected.has(s.code));
  fs.forEach(s => allSelected ? selected.delete(s.code) : selected.add(s.code));
  renderStocks();
}
function toggleActiveLabelSelection(){
  const l = labels.find(x => x.name === activeLabel);
  const list = l?.stocks || [];
  if(!list.length) return;
  const allSelected = list.every(s => selected.has(s.code));
  list.forEach(s => allSelected ? selected.delete(s.code) : selected.add(s.code));
  renderStocks();
}

$('refreshAll').onclick = refreshMarket;
$('backToTop').onclick = () => {
  window.scrollTo(0, 0);
  document.querySelectorAll('.market,.right').forEach(panel => { panel.scrollTop = 0; });
};
$('refreshLabel').onclick = refreshActiveLabel;
$('refreshMarketOverview').onclick = () => loadMarketOverview(true);
$('startFullMarketResearch').onclick = startFullMarketResearch;
$('cancelFullMarketResearch').onclick = cancelFullMarketResearch;
$('liveNewsView').onclick = openLiveNewsView;
$('generateBtn').onclick = generateStockPool;
$('searchInput').oninput = handleSearchInput;
if($('selectAll')) $('selectAll').onclick = toggleFilteredSelection;
$('openAddPanel').onclick = () => { closeStockLabelPanel(); $('addPanel').classList.remove('hidden'); renderAddStockList(); };
$('closeAddPanel').onclick = () => $('addPanel').classList.add('hidden');
$('closeStockLabelPanel').onclick = closeStockLabelPanel;
$('saveStockLabels').onclick = saveStockLabels;
document.querySelectorAll('[data-cycle]').forEach(tab=>tab.onclick=()=>setMarketRecommendationTrack(tab.dataset.cycle));
$('cycleDate').onchange=()=>setMarketRecommendationTrack(activeMarketRecommendationTrack);
$('addMarketRecommendations').onclick=()=>openMarketLabelPanel();
loadCycleSignals();
$('closeMarketLabelPanel').onclick = closeMarketLabelPanel;
$('toggleMarketStocks').onclick = () => {
  const choices = [...document.querySelectorAll('[data-market-stock-choice]')];
  const selectAll = !choices.length || !choices.every(choice => choice.checked);
  choices.forEach(choice => { choice.checked = selectAll; });
  updateMarketStockToggleText();
};
$('saveMarketRecommendations').onclick = saveMarketRecommendations;
$('pinLabelStock').onclick = togglePinnedLabelStock;
$('removeLabelStock').onclick = removeContextLabelStock;
$('stockLabelPanel').onclick = event => {
  if(event.target === event.currentTarget) closeStockLabelPanel();
};
$('marketLabelPanel').onclick = event => {
  if(event.target === event.currentTarget) closeMarketLabelPanel();
};
$('liveNewsModal').onclick = event => {
  if(event.target === event.currentTarget) closeLiveNewsModal();
};
$('closeLiveNewsModal').onclick = closeLiveNewsModal;
$('openLiveNewsOriginal').onclick = event => {
  const link = event.currentTarget.dataset.liveNewsLink;
  if(link) window.stockApi?.openExternal?.(link);
};
$('modalSelectAll').onclick = toggleFilteredSelection;
$('confirmAdd').onclick = () => {
  const name = $('tagName').value.trim();
  const picked = stocks.filter(s => selected.has(s.code));
  if(!name || picked.length === 0){
    notify('添加到关注失败：请先选择股票并填写标签名称', 'error');
    return;
  }
  const existing = labels.find(l => l.name === name);
  if(existing){
    const map = new Map(existing.stocks.map(s => [s.code, s]));
    picked.forEach(s => {
      const previous = map.get(s.code);
      map.set(s.code, labelStockSnapshot(s, previous));
    });
    existing.stocks = [...map.values()];
  }else{
    labels.push({name, stocks:picked.map(stock => labelStockSnapshot(stock))});
  }
  activeLabel = name; selected.clear(); $('addPanel').classList.add('hidden');
  saveState({successMessage:`已将 ${picked.length} 只股票增量添加到标签「${name}」`}); renderStocks(); $('searchInput').focus();
};
$('cardView').onclick = () => {
  view = 'card';
  if(['portfolio','liveNews','report'].includes(currentViewSource)) currentViewSource = stocks.length ? 'generated' : 'empty';
  renderStocks();
};
$('tableView').onclick = () => {
  view = 'table';
  if(['portfolio','liveNews','report'].includes(currentViewSource)) currentViewSource = stocks.length ? 'generated' : 'empty';
  renderStocks();
};
$('simulationView').onclick = openSimulationPortfolio;
$('reportView').onclick = openDailyReports;
$('manageLabels').onclick = ()=>{
  bulkLabels = bulkLabels ? null : new Set();
  renderLabels();
};
$('labelList').onchange = ({target})=>{
  const name = target.dataset.bulkLabel;
  if(!bulkLabels || !name) return;
  if(target.checked) bulkLabels.add(name);
  else bulkLabels.delete(name);
  updateLabelSelection();
};
$('selectAllLabels').onchange = ({target})=>{
  if(!bulkLabels) return;
  bulkLabels = new Set(target.checked ? labels.map(l=>l.name) : []);
  renderLabels();
};
$('deleteLabels').onclick = ({currentTarget:button})=>{
  if(!bulkLabels?.size) return;
  if(button.dataset.confirmDelete==='true') return deleteFavoriteLabels(bulkLabels);
  button.dataset.confirmDelete = 'true';
  button.textContent = `确认删除 ${bulkLabels.size} 个标签`;
  labelConfirmTimer = setTimeout(updateLabelSelection,5000);
};
$('editLabelStocks').onclick = () => labelEditMode ? finishLabelEditing() : startLabelEditing();
$('labelScoreSort').onchange = event => updateLabelSort('score', event.target.value);
$('labelChangeSort').onchange = event => updateLabelSort('changePct', event.target.value);
$('labelPriceSort').onchange = event => updateLabelSort('price', event.target.value);
$('selectLabelAll').onclick = toggleActiveLabelSelection;
$('deleteSelectedFromLabel').onclick = () => {
  const l = labels.find(x => x.name === activeLabel);
  const hasSelectedInLabel = (l?.stocks || []).some(s => selected.has(s.code));
  if(!labelEditMode || !hasSelectedInLabel) return;
  recordRemovedFavorite(l,l.stocks.filter(s => selected.has(s.code)));
  labels = labels.map(l => l.name === activeLabel ? {...l, stocks:l.stocks.filter(s => !selected.has(s.code))} : l);
  selected.clear();
  saveState({successMessage:`已从标签「${activeLabel}」删除选中股票`});
  renderStocks();
};
if($('clearLogs')){
  $('clearLogs').onclick = () => {
    logs = [];
    renderLogs();
    const box = $('statusNotice');
    if(box){
      box.textContent = '操作日志已清空';
      box.className = 'status-notice info';
      clearTimeout(notify.timer);
      notify.timer = setTimeout(() => box.classList.add('hidden'), 3000);
    }
  };
}

document.addEventListener('click', (event) => {
  if(!event.target.closest('#labelStockMenu')) closeLabelStockMenu();
  const target = event.target.closest('button,input,textarea,.stock-card,.label-item,tr[data-detail-code]');
  if(!target) return;
  addLog('action', '点击界面', describeClickTarget(target));
}, true);
document.addEventListener('keydown', event => {
  if(event.key !== 'Escape') return;
  closeLabelStockMenu();
  if(!$('stockLabelPanel')?.classList.contains('hidden')) closeStockLabelPanel();
  if(!$('marketLabelPanel')?.classList.contains('hidden')) closeMarketLabelPanel();
  if(!$('liveNewsModal')?.classList.contains('hidden')) closeLiveNewsModal();
  if(!$('pushConfigModal')?.classList.contains('hidden')) closePushConfigModal();
  if(!$('pushHistoryModal')?.classList.contains('hidden')) closePushHistoryModal();
  if(!$('cycleHubModal')?.classList.contains('hidden')) closeCycleHubModal();
});
let pushConfigState = null;
let pushTaskStatus = null;
let editingPushKeyId = null;
const maskedPushKeyIds = new Set();

function pushProviderLabel(provider){
  if(provider === 'serverchan-turbo') return 'Server酱·Turbo';
  if(provider === 'serverchan-turbo3') return 'Server酱·Turbo3';
  if(provider === 'serverchan-max') return 'Server酱·Max';
  return '待校验';
}

function maskSendKeyPreview(sendKey){
  const s = String(sendKey || '').trim();
  if(s.length <= 14) return `${s.slice(0, 4)}***`;
  return `${s.slice(0, 10)}...${s.slice(-4)}`;
}

function setPushConfigStatus(text, tone = 'info'){
  const box = $('pushConfigStatus');
  if(!box) return;
  if(!text){
    box.className = 'push-config-status hidden';
    box.textContent = '';
    return;
  }
  box.className = `push-config-status is-${tone}`;
  box.textContent = text;
}

function closePushConfigModal(){
  $('pushConfigModal')?.classList.add('hidden');
  editingPushKeyId = null;
  setPushConfigStatus('');
}

function resetPushKeyForm(){
  editingPushKeyId = null;
  if($('pushKeyFormTitle')) $('pushKeyFormTitle').textContent = '新增 SendKey';
  if($('pushKeyNameInput')) $('pushKeyNameInput').value = '';
  if($('pushKeyValueInput')) $('pushKeyValueInput').value = '';
  if($('submitPushKeyBtn')) $('submitPushKeyBtn').textContent = '新增并生效';
  $('cancelPushKeyEditBtn')?.classList.add('hidden');
}

let pushConfigLoading = false;
let pushConfigSaving = false;

function syncPushConfigDisabled(){
  const busy = pushConfigLoading || pushConfigSaving || !pushConfigState;
  ['pushEnabledToggle','pushScheduleTime','pushWeekdaysOnly','pushAutoFavorites','submitPushKeyBtn'].forEach(id => {
    const el = $(id);
    if(el) el.disabled = busy;
  });
  document.querySelectorAll('#pushSendKeyList input, #pushSendKeyList [data-push-delete], #pushSendKeyList [data-push-edit]').forEach(el => {
    el.disabled = busy;
  });
}

function renderPushTaskStatusBar(){
  const bar = $('pushTaskStatusBar');
  if(!bar) return;
  const t = pushTaskStatus;
  if(!t || !t.exists){
    bar.className = 'push-task-status is-warn';
    const nextHint = pushConfigState?.enabled !== false
      ? (() => {
        const tradingOnly = pushConfigState?.weekdaysOnly !== false;
        const fallback = window.TradeTime?.computeNextPushRun?.({
          scheduleTime: pushConfigState?.scheduleTime || '09:12',
          tradingDaysOnly: tradingOnly
        });
        return fallback?.nextPushTime ? ` · ${tradingOnly ? '下次交易日推送' : '下次推送'} ${fallback.nextPushTime}` : '';
      })()
      : '';
    bar.textContent = `未检测到 Windows 定时任务 StockAssistant-DailyMorningPush（保存配置仍会生效）${nextHint}`;
    return;
  }
  const taskTradingOnly = (t.weekdaysOnly ?? pushConfigState?.weekdaysOnly) !== false;
  const schedTime = t.scheduleTime || pushConfigState?.scheduleTime || '09:12';
  const mode = taskTradingOnly ? '交易日' : '每日';
  const stateLabel = t.enabled ? '已启用' : '已停用';
  const timeSynced = !pushConfigState?.scheduleTime || !t.scheduleTime || t.scheduleTime === pushConfigState.scheduleTime;
  const modeSynced = typeof t.weekdaysOnly !== 'boolean' || typeof pushConfigState?.weekdaysOnly !== 'boolean' || t.weekdaysOnly === pushConfigState.weekdaysOnly;
  const enabledSynced = typeof t.enabled !== 'boolean' || typeof pushConfigState?.enabled !== 'boolean' || t.enabled === pushConfigState.enabled;
  const synced = timeSynced && modeSynced && enabledSynced;
  const computed = (!t.nextPushTime && window.TradeTime?.computeNextPushRun)
    ? window.TradeTime.computeNextPushRun({ scheduleTime: schedTime, tradingDaysOnly: taskTradingOnly })
    : null;
  const nextPushTime = t.nextPushTime || computed?.nextPushTime || '';
  const skippedHolidays = Array.isArray(t.skippedHolidays) ? t.skippedHolidays : (Array.isArray(computed?.skippedHolidays) ? computed.skippedHolidays : []);
  const calendarUnknown = Boolean(t.calendarUnknown ?? computed?.calendarUnknown);
  const seenSkipped = new Set();
  const skippedLabels = [];
  if (taskTradingOnly) {
    for (const item of skippedHolidays) {
      const mmdd = String(item?.date || '').slice(5);
      const name = String(item?.name || '法定节假日').trim();
      const label = mmdd ? `${mmdd} ${name}` : name;
      if (!label || seenSkipped.has(label)) continue;
      seenSkipped.add(label);
      skippedLabels.push(label);
      if (skippedLabels.length >= 2) break;
    }
  }
  const skippedHint = skippedLabels.length ? `（已跳过 ${skippedLabels.join('、')}）` : '';
  const nextLabel = !t.enabled
    ? ''
    : calendarUnknown
      ? '次年法定节假日日历待更新'
      : nextPushTime
        ? `下次推送 ${nextPushTime}${skippedHint}`
        : (!taskTradingOnly && t.nextRunTime ? `下次执行 ${t.nextRunTime}` : '');
  const parts = [
    `${synced ? '系统定时任务已同步' : '系统定时任务待同步'} · ${stateLabel} · ${mode} ${t.scheduleTime || '--'}`,
    nextLabel
  ].filter(Boolean);
  bar.className = `push-task-status ${!synced ? 'is-warn' : (t.enabled ? 'is-ok' : 'is-muted')}`;
  bar.textContent = parts.join(' · ');
}

function renderPushConfigModal(){
  const cfg = pushConfigState || { enabled:true, scheduleTime:'09:12', weekdaysOnly:true, autoSaveFavorites:true, sendKeys:[] };
  if($('pushEnabledToggle')) $('pushEnabledToggle').checked = cfg.enabled !== false;
  if($('pushScheduleTime')) $('pushScheduleTime').value = cfg.scheduleTime || '09:12';
  if($('pushWeekdaysOnly')) $('pushWeekdaysOnly').checked = cfg.weekdaysOnly !== false;
  if($('pushAutoFavorites')) $('pushAutoFavorites').checked = cfg.autoSaveFavorites !== false;
  renderPushTaskStatusBar();

  const keys = Array.isArray(cfg.sendKeys) ? cfg.sendKeys : [];
  if($('pushSendKeyCount')) $('pushSendKeyCount').textContent = String(keys.length);
  const listEl = $('pushSendKeyList');
  if(!listEl) return;
  if(!keys.length){
    listEl.innerHTML = '<div class="push-empty">尚未配置 SendKey，请在下方新增并生效。</div>';
    return;
  }
  listEl.innerHTML = keys.map(item => {
    const id = String(item.id || '');
    const isMasked = maskedPushKeyIds.has(id);
    const displayKey = isMasked ? maskSendKeyPreview(item.sendKey) : item.sendKey;
    return `<div class="push-key-row${item.enabled === false ? ' is-disabled' : ''}" data-push-row="${escapeHtml(id)}">
      <div class="push-key-meta">
        <div class="push-key-title">
          <label class="push-check"><input type="checkbox" data-push-toggle="${escapeHtml(id)}"${item.enabled === false ? '' : ' checked'} /></label>
          <b>${escapeHtml(item.name || '推送通道')}</b>
          <span class="badge ${item.provider === 'serverchan-turbo' ? 'b-green' : item.provider === 'serverchan-max' ? 'b-blue' : 'b-gray'}">${escapeHtml(pushProviderLabel(item.provider))}</span>
        </div>
        <code class="push-key-code">${escapeHtml(displayKey)}</code>
      </div>
      <div class="push-key-actions">
        <button class="small" type="button" data-push-mask="${escapeHtml(id)}">${isMasked ? '显示' : '隐藏'}</button>
        <button class="small" type="button" data-push-test="${escapeHtml(id)}">测试</button>
        <button class="small" type="button" data-push-edit="${escapeHtml(id)}">编辑</button>
        <button class="small danger" type="button" data-push-delete="${escapeHtml(id)}">删除</button>
      </div>
    </div>`;
  }).join('');
}

async function persistPushConfig(nextPayload, successMsg = '推送配置已保存并生效'){
  if(!window.stockApi?.savePushConfig){
    setPushConfigStatus('当前环境不支持保存推送配置', 'error');
    return false;
  }
  if(pushConfigLoading || pushConfigSaving || !pushConfigState){
    setPushConfigStatus('配置正在加载或保存中，请稍候...', 'info');
    return false;
  }
  pushConfigSaving = true;
  syncPushConfigDisabled();
  setPushConfigStatus('正在保存...', 'info');
  try{
    const res = await window.stockApi.savePushConfig(nextPayload).catch(err => ({ ok:false, error:err.message || String(err) }));
    if(!res?.ok){
      const errText = `保存失败：${res?.error || '未知错误'}`;
      setPushConfigStatus(errText, 'error');
      notify(errText, 'error');
      renderPushConfigModal();
      return false;
    }
    pushConfigState = res.config;
    if(res.taskStatus) pushTaskStatus = res.taskStatus;
    renderPushConfigModal();
    const note = res.taskSyncNote ? `${successMsg}（${res.taskSyncNote}）` : successMsg;
    setPushConfigStatus(note, 'success');
    notify(note, 'success');
    return true;
  }finally{
    pushConfigSaving = false;
    syncPushConfigDisabled();
  }
}

async function openPushConfigModal(){
  resetPushKeyForm();
  pushConfigLoading = true;
  syncPushConfigDisabled();
  setPushConfigStatus('正在读取配置...', 'info');
  $('pushConfigModal')?.classList.remove('hidden');
  try{
    const res = await window.stockApi?.getPushConfig?.().catch(err => ({ ok:false, error:err.message || String(err) }));
    if(!res?.ok){
      pushConfigState = { enabled:true, scheduleTime:'09:12', weekdaysOnly:true, autoSaveFavorites:true, sendKeys:[] };
      pushTaskStatus = null;
      renderPushConfigModal();
      setPushConfigStatus(`读取失败：${res?.error || '未知错误'}`, 'error');
      return;
    }
    pushConfigState = res.config;
    pushTaskStatus = res.taskStatus || null;
    renderPushConfigModal();
    setPushConfigStatus(pushConfigState?.sendKeys?.length ? '已加载当前生效配置（修改即刻生效）' : '尚未配置 SendKey，请在下方新增。', 'info');
  }finally{
    pushConfigLoading = false;
    syncPushConfigDisabled();
  }
}

let pushHistoryRecords = [];
let selectedPushHistoryId = '';
let pushHistoryFilter = 'all';
let pushHistoryQuery = '';
let pushHistoryRequestId = 0;

async function copyTextToClipboard(text){
  const value = String(text || '');
  if(!value) return false;
  try{
    if(navigator.clipboard?.writeText){
      await navigator.clipboard.writeText(value);
      return true;
    }
  }catch{}
  try{
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.className = 'sr-copy-buffer';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  }catch{
    return false;
  }
}

function formatPushStatusMeta(status){
  if(status === 'sent') return { label:'已发送', tone:'b-green' };
  if(status === 'partial') return { label:'部分成功', tone:'b-amber' };
  if(status === 'failed') return { label:'失败', tone:'b-red' };
  if(status === 'favorites-only') return { label:'仅收藏', tone:'b-blue' };
  return { label:status || '未知', tone:'b-gray' };
}

function formatPushSourceLabel(source){
  if(source === 'morning-push') return '09:00推股';
  if(source === 'test-push') return '测试推送';
  if(source === 'legacy-log') return '历史日志';
  return source || '推送';
}

function renderPushInlineMd(escaped){
  return escaped
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/`(\d{6})`/g, '<button type="button" class="push-code-chip" data-push-stock-code="$1">$1</button>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}

function renderPushMarkdownHtml(md){
  const lines = String(md || '').split(/\r?\n/);
  const out = [];
  for(const rawLine of lines){
    const esc = escapeHtml(rawLine);
    if(/^###\s+/.test(esc)) out.push(`<h4>${renderPushInlineMd(esc.replace(/^###\s+/, ''))}</h4>`);
    else if(/^##\s+/.test(esc)) out.push(`<h3>${renderPushInlineMd(esc.replace(/^##\s+/, ''))}</h3>`);
    else if(/^&gt;\s?/.test(esc)) out.push(`<blockquote>${renderPushInlineMd(esc.replace(/^&gt;\s?/, ''))}</blockquote>`);
    else if(/^\s{2,}-\s+/.test(esc)) out.push(`<div class="push-md-sub-li">◦ ${renderPushInlineMd(esc.replace(/^\s+-\s+/, ''))}</div>`);
    else if(/^\s*-\s+/.test(esc)) out.push(`<div class="push-md-li">• ${renderPushInlineMd(esc.replace(/^\s*-\s+/, ''))}</div>`);
    else if(!esc.trim()) out.push('<div class="push-md-gap"></div>');
    else out.push(`<p>${renderPushInlineMd(esc)}</p>`);
  }
  return out.join('');
}

function closePushHistoryModal(){
  $('pushHistoryModal')?.classList.add('hidden');
}

function filteredPushHistory(){
  const q = pushHistoryQuery.trim().toLowerCase();
  const activeFilter = pushHistoryFilter === 'favorites-only' ? 'all' : pushHistoryFilter;
  return pushHistoryRecords.filter(r => {
    if(!r || r.status === 'favorites-only') return false;
    if(activeFilter === 'failed' && !['failed', 'partial'].includes(r.status)) return false;
    else if(activeFilter !== 'all' && activeFilter !== 'failed' && r.status !== activeFilter) return false;
    if(q && !`${r.title || ''} ${r.short || ''} ${r.desp || ''} ${r.todayDate || ''} ${r.favoritesSummary || ''}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

function renderPushHistoryViewer(record){
  const viewer = $('pushHistoryViewer');
  if(!viewer) return;
  if(!record){
    viewer.innerHTML = '<div class="hub-empty">选择左侧任意一条推送记录，即可在此直接阅读完整推文内容。</div>';
    return;
  }
  const linkUrl = /^https?:\/\//i.test(record.url || '') ? record.url : '';
  const linkRowHtml = linkUrl
    ? `<div class="push-link-bar"><button type="button" class="hub-notice-link push-link-url" data-open-push-url="${escapeHtml(linkUrl)}">${escapeHtml(linkUrl)}</button></div>`
    : '';
  viewer.innerHTML = `
    <div class="push-viewer-head">
      <h3>${escapeHtml(record.title || '推送记录')}</h3>
      <div class="push-viewer-actions">
        <button type="button" class="small" data-copy-push-link="${escapeHtml(record.id)}"${linkUrl ? '' : ' disabled title="仅已推送至 Server酱 的记录包含在线链接"'}>复制链接</button>
        <button type="button" class="small primary" data-copy-push-body="${escapeHtml(record.id)}">复制全文</button>
      </div>
    </div>
    ${linkRowHtml}
    <div class="push-md-body">${renderPushMarkdownHtml(record.desp || record.short || '无正文内容')}</div>`;
}

function renderPushHistoryModal(){
  const modal = $('pushHistoryModal');
  const listEl = $('pushHistoryList');
  if(!modal || !listEl) return;
  const rows = filteredPushHistory();
  const visibleTotal = pushHistoryRecords.filter(r => r && r.status !== 'favorites-only').length;
  if($('pushHistoryMeta')){
    $('pushHistoryMeta').textContent = `共 ${visibleTotal} 条记录（当前筛选 ${rows.length} 条）· 点击标题查看完整推文，点击股票代码跳转详情。`;
  }
  modal.querySelectorAll('[data-ph-filter]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.phFilter === pushHistoryFilter);
  });
  if(!rows.length){
    listEl.innerHTML = '<div class="hub-empty">暂无匹配的推送记录。</div>';
    renderPushHistoryViewer(null);
    return;
  }
  if(!selectedPushHistoryId || !rows.some(r => r.id === selectedPushHistoryId)){
    selectedPushHistoryId = rows[0].id;
  }
  listEl.innerHTML = rows.map(r => {
    const active = r.id === selectedPushHistoryId;
    const statusCls = r.status === 'sent' ? ' is-sent' : (r.status === 'failed' ? ' is-failed' : (r.status === 'partial' ? ' is-partial' : ''));
    const hasOnlineUrl = /^https?:\/\//i.test(r.url || '');
    return `<div class="push-history-item${statusCls}${active ? ' active' : ''}" data-ph-select="${escapeHtml(r.id)}">
      <b class="phi-title">${escapeHtml(r.title || '每日推股')}</b>
      <button type="button" class="small phi-copy-btn" data-copy-push-link="${escapeHtml(r.id)}"${hasOnlineUrl ? '' : ' disabled title="暂无在线推送链接"'}>复制链接</button>
    </div>`;
  }).join('');
  renderPushHistoryViewer(rows.find(r => r.id === selectedPushHistoryId) || rows[0]);
}

async function openPushHistoryModal(){
  const modal = $('pushHistoryModal');
  if(!modal) return;
  const reqId = ++pushHistoryRequestId;
  modal.classList.remove('hidden');
  if($('pushHistoryList')) $('pushHistoryList').innerHTML = '<div class="hub-empty">正在读取推送记录...</div>';
  const res = await window.stockApi?.listPushHistory?.().catch(err => ({ ok:false, records:[], error:err.message || String(err) }));
  if(reqId !== pushHistoryRequestId) return;
  if(res?.ok === false){
    pushHistoryRecords = [];
    selectedPushHistoryId = '';
    if($('pushHistoryList')) $('pushHistoryList').innerHTML = `<div class="hub-empty">加载失败：${escapeHtml(res.error || '未知错误')}</div>`;
    renderPushHistoryViewer(null);
    return;
  }
  pushHistoryRecords = Array.isArray(res?.records) ? res.records : [];
  selectedPushHistoryId = pushHistoryRecords[0]?.id || '';
  renderPushHistoryModal();
}

if($('pushHistoryBtn')) $('pushHistoryBtn').onclick = () => { void openPushHistoryModal(); };
if($('closePushHistoryModal')) $('closePushHistoryModal').onclick = closePushHistoryModal;
if($('refreshPushHistoryBtn')) $('refreshPushHistoryBtn').onclick = () => { void openPushHistoryModal(); };
if($('pushHistoryModal')){
  $('pushHistoryModal').addEventListener('click', async event => {
    if(event.target === event.currentTarget){ closePushHistoryModal(); return; }
    const filterBtn = event.target.closest('[data-ph-filter]');
    if(filterBtn){
      pushHistoryFilter = filterBtn.dataset.phFilter || 'all';
      renderPushHistoryModal();
      return;
    }
    const copyLinkBtn = event.target.closest('[data-copy-push-link]');
    if(copyLinkBtn){
      event.stopPropagation();
      const rec = pushHistoryRecords.find(r => r.id === copyLinkBtn.dataset.copyPushLink);
      const link = /^https?:\/\//i.test(rec?.url || '') ? rec.url : '';
      if(!link){
        notify('该记录暂无 Server酱 在线链接', 'warn');
        return;
      }
      const ok = await copyTextToClipboard(link);
      notify(ok ? '已复制 Server酱 推送链接' : '复制失败', ok ? 'success' : 'error');
      return;
    }
    const copyBodyBtn = event.target.closest('[data-copy-push-body]');
    if(copyBodyBtn){
      const rec = pushHistoryRecords.find(r => r.id === copyBodyBtn.dataset.copyPushBody);
      const text = rec ? `${rec.title || ''}\n\n${rec.desp || rec.short || ''}`.trim() : '';
      const ok = await copyTextToClipboard(text);
      notify(ok ? '已复制推送全文' : '复制失败', ok ? 'success' : 'error');
      return;
    }
    const openUrlBtn = event.target.closest('[data-open-push-url]');
    if(openUrlBtn){
      const url = openUrlBtn.dataset.openPushUrl || '';
      if(/^https?:\/\//i.test(url)) window.stockApi?.openExternal?.(url);
      return;
    }
    const stockBtn = event.target.closest('[data-push-stock-code]');
    if(stockBtn){
      const code = stockBtn.dataset.pushStockCode;
      closePushHistoryModal();
      openCycleStock(normalizedMarketRecommendation({ code, name:code, signal:'推送记录查看' }));
      return;
    }
    const selectRow = event.target.closest('[data-ph-select],[data-ph-open]');
    if(selectRow){
      selectedPushHistoryId = selectRow.dataset.phOpen || selectRow.dataset.phSelect || '';
      renderPushHistoryModal();
    }
  });
  $('pushHistoryModal').addEventListener('input', event => {
    if(event.target.id === 'pushHistorySearch'){
      pushHistoryQuery = event.target.value;
      renderPushHistoryModal();
    }
  });
}

if($('pushConfigBtn')) $('pushConfigBtn').onclick = () => { void openPushConfigModal(); };
if($('closePushConfigModal')) $('closePushConfigModal').onclick = closePushConfigModal;
if($('pushConfigModal')) $('pushConfigModal').addEventListener('click', event => {
  if(event.target === event.currentTarget) closePushConfigModal();
});
if($('cancelPushKeyEditBtn')) $('cancelPushKeyEditBtn').onclick = () => {
  resetPushKeyForm();
  setPushConfigStatus('已取消编辑', 'info');
};
if($('submitPushKeyBtn')) $('submitPushKeyBtn').onclick = async () => {
  if(pushConfigLoading || pushConfigSaving || !pushConfigState){
    setPushConfigStatus('配置正在加载或保存中，请稍候...', 'info');
    return;
  }
  const name = String($('pushKeyNameInput')?.value || '').trim() || `推送通道 ${((pushConfigState?.sendKeys?.length || 0) + 1)}`;
  const sendKey = String($('pushKeyValueInput')?.value || '').trim();
  if(!sendKey){
    setPushConfigStatus('请输入 SendKey（SCT... / sctp... / scx-...）', 'error');
    return;
  }
  const base = pushConfigState;
  const keys = Array.isArray(base.sendKeys) ? base.sendKeys.map(k => ({ ...k })) : [];
  if(keys.some(k => k.sendKey === sendKey && k.id !== editingPushKeyId)){
    setPushConfigStatus('该 SendKey 已存在，请勿重复添加', 'error');
    return;
  }
  if(editingPushKeyId){
    const idx = keys.findIndex(k => k.id === editingPushKeyId);
    if(idx >= 0) keys[idx] = { ...keys[idx], name, sendKey };
    else keys.push({ id:editingPushKeyId, name, sendKey, enabled:true });
  }else{
    keys.push({ id:`key-${Date.now().toString(36)}`, name, sendKey, enabled:true });
  }
  const ok = await persistPushConfig(
    { ...base, scheduleTime: base.scheduleTime || '09:12', sendKeys:keys },
    editingPushKeyId ? `已更新「${name}」并立即生效` : `已新增「${name}」并立即生效`
  );
  if(ok) resetPushKeyForm();
};

['pushEnabledToggle','pushScheduleTime','pushWeekdaysOnly','pushAutoFavorites'].forEach(elId => {
  const el = $(elId);
  if(!el) return;
  el.addEventListener('change', () => {
    if(!pushConfigState || pushConfigLoading || pushConfigSaving) return;
    const base = pushConfigState;
    const nextTime = String($('pushScheduleTime')?.value || '09:12');
    const msg = elId === 'pushScheduleTime' ? `推送时间已更新为 ${nextTime}` : '推送设置已保存并立即生效';
    void persistPushConfig({
      ...base,
      enabled: Boolean($('pushEnabledToggle')?.checked),
      scheduleTime: nextTime,
      weekdaysOnly: Boolean($('pushWeekdaysOnly')?.checked),
      autoSaveFavorites: Boolean($('pushAutoFavorites')?.checked)
    }, msg);
  });
});

if($('pushSendKeyList')) {
  $('pushSendKeyList').addEventListener('change', event => {
    const toggle = event.target.closest('[data-push-toggle]');
    if(!toggle || !pushConfigState) return;
    const id = toggle.getAttribute('data-push-toggle');
    const keys = (pushConfigState.sendKeys || []).map(k => k.id === id ? { ...k, enabled:Boolean(toggle.checked) } : { ...k });
    void persistPushConfig({ ...pushConfigState, sendKeys:keys }, toggle.checked ? '已启用该 SendKey 并立即生效' : '已停用该 SendKey 并立即生效');
  });
  $('pushSendKeyList').addEventListener('click', async event => {
    const maskBtn = event.target.closest('[data-push-mask]');
    if(maskBtn){
      const id = maskBtn.getAttribute('data-push-mask');
      if(maskedPushKeyIds.has(id)) maskedPushKeyIds.delete(id);
      else maskedPushKeyIds.add(id);
      renderPushConfigModal();
      return;
    }
    const editBtn = event.target.closest('[data-push-edit]');
    if(editBtn && pushConfigState){
      const id = editBtn.getAttribute('data-push-edit');
      const item = (pushConfigState.sendKeys || []).find(k => k.id === id);
      if(!item) return;
      editingPushKeyId = id;
      if($('pushKeyFormTitle')) $('pushKeyFormTitle').textContent = `编辑 SendKey：${item.name || id}`;
      if($('pushKeyNameInput')) $('pushKeyNameInput').value = item.name || '';
      if($('pushKeyValueInput')) {
        $('pushKeyValueInput').value = item.sendKey || '';
        $('pushKeyValueInput').focus();
      }
      if($('submitPushKeyBtn')) $('submitPushKeyBtn').textContent = '保存修改';
      $('cancelPushKeyEditBtn')?.classList.remove('hidden');
      setPushConfigStatus(`正在编辑「${item.name || id}」，修改后点击「保存修改」即刻生效`, 'info');
      return;
    }
    const delBtn = event.target.closest('[data-push-delete]');
    if(delBtn && pushConfigState){
      const id = delBtn.getAttribute('data-push-delete');
      const item = (pushConfigState.sendKeys || []).find(k => k.id === id);
      const keys = (pushConfigState.sendKeys || []).filter(k => k.id !== id);
      if(editingPushKeyId === id) resetPushKeyForm();
      await persistPushConfig({ ...pushConfigState, sendKeys:keys }, `已删除「${item?.name || id}」并立即生效`);
      return;
    }
    const testBtn = event.target.closest('[data-push-test]');
    if(testBtn && pushConfigState){
      const id = testBtn.getAttribute('data-push-test');
      const item = (pushConfigState.sendKeys || []).find(k => k.id === id);
      if(!item) return;
      testBtn.disabled = true;
      setPushConfigStatus(`正在向「${item.name || id}」发送测试消息...`, 'info');
      const res = await window.stockApi?.testPushSendKey?.({ sendKey:item.sendKey, name:item.name }).catch(err => ({ ok:false, error:err.message || String(err) }));
      testBtn.disabled = false;
      if(res?.ok){
        const msg = `测试推送已发送（${item.name || id}，${res.keyMasked || ''}），请在微信查收`;
        setPushConfigStatus(msg, 'success');
        notify(msg, 'success');
      }else{
        const msg = `测试推送失败（${item.name || id}）：${res?.error || '未知错误'}`;
        setPushConfigStatus(msg, 'error');
        notify(msg, 'error');
      }
    }
  });
}

if($('openCycleHubBtn')) $('openCycleHubBtn').onclick=()=>openCycleHubModal('cycles');
if($('closeCycleHubModal')) $('closeCycleHubModal').onclick=closeCycleHubModal;
if($('cycleHubModal')) $('cycleHubModal').addEventListener('click',event=>{
  if(event.target===event.currentTarget){ closeCycleHubModal(); return; }
  const tabBtn=event.target.closest('[data-hub-tab]');
  if(tabBtn){
    activeCycleHubTab=tabBtn.dataset.hubTab || 'cycles';
    renderCycleHubModal();
    return;
  }
  const saveTrackBtn=event.target.closest('[data-hub-save-track]');
  if(saveTrackBtn){
    const track=saveTrackBtn.dataset.hubSaveTrack;
    closeCycleHubModal();
    setMarketRecommendationTrack(track);
    openMarketLabelPanel();
    return;
  }
  const cycleStockBtn=event.target.closest('[data-hub-cycle-stock]');
  if(cycleStockBtn){
    const [track,code]=cycleStockBtn.dataset.hubCycleStock.split(':');
    const liveReview=!!liveCycleDate && $('cycleDate').value===liveCycleDate;
    const date=liveReview?liveSignalDate:$('cycleDate').value;
    const {rows}=buildCycleRowsForTrack(track,date,liveReview);
    const hit=rows.find(r=>r.code===code);
    if(hit){
      const stock=normalizedMarketRecommendation(hit);
      if(stock.review?.live) Object.assign(stock,cycleQuotes.get(stock.code));
      else if(stock.cycleDate!==cycleToday) Object.assign(stock,{price:null,changePct:null,stale:true});
      closeCycleHubModal();
      openCycleStock(stock);
    }
    return;
  }
  const noticeCatBtn=event.target.closest('[data-hub-notice-cat]');
  if(noticeCatBtn){
    cycleHubNoticeCategory=noticeCatBtn.dataset.hubNoticeCat || 'all';
    renderCycleHubModal();
    return;
  }
  const noticeIndBtn=event.target.closest('[data-hub-notice-ind]');
  if(noticeIndBtn){
    cycleHubNoticeIndustry=noticeIndBtn.dataset.hubNoticeInd || '';
    renderCycleHubModal();
    return;
  }
  const noticeLinkBtn=event.target.closest('[data-hub-notice]');
  if(noticeLinkBtn){
    const code=noticeLinkBtn.dataset.hubNotice;
    const id=noticeLinkBtn.dataset.hubNoticeId;
    if(code && /^AN\d+$/.test(id)) window.stockApi?.openExternal?.('https://data.eastmoney.com/notices/detail/'+code+'/'+id+'.html');
    return;
  }
  const peerBtn=event.target.closest('[data-hub-peer]');
  if(peerBtn){
    const code=peerBtn.dataset.hubPeer;
    const all=[...(noticeStudy?.overnight || []),...(noticeStudy?.groups || []).flatMap(g=>g.peers || [])];
    const item=all.find(p=>p.code===code);
    if(item){
      closeCycleHubModal();
      openCycleStock(normalizedMarketRecommendation({...item,signal:'公告同行观察',stale:true}));
    }
    return;
  }
  const openBtn=event.target.closest('[data-hub-opening]');
  if(openBtn){
    const row=(openingStudy?.rows || []).find(q=>q.code===openBtn.dataset.hubOpening);
    if(row){
      closeCycleHubModal();
      openCycleStock(normalizedMarketRecommendation({...row,signal:'开盘联动观察',stale:true}));
    }
    return;
  }
  const watchFilterBtn=event.target.closest('[data-hub-watch-filter]');
  if(watchFilterBtn){
    cycleHubWatchFilter=watchFilterBtn.dataset.hubWatchFilter || 'all';
    renderCycleHubModal();
    return;
  }
  const watchStockBtn=event.target.closest('[data-hub-watch]');
  if(watchStockBtn){
    const item=getFreshIntradayWatchRows().find(q=>q.code===watchStockBtn.dataset.hubWatch);
    if(item){
      closeCycleHubModal();
      openCycleStock(normalizedMarketRecommendation({...item,signal:'盘中跟踪',reason:item.label || '分时待核'}));
    }
  }
});
if($('cycleHubModal')) $('cycleHubModal').addEventListener('input',event=>{
  if(event.target.id==='hubNoticeSearch'){
    cycleHubNoticeQuery=event.target.value;
    const container=$('cycleHubBody')?.querySelector('[data-hub-notice-results]');
    if(container) container.innerHTML=renderCycleHubNoticeSplitHtml();
    else renderCycleHubModal();
  }else if(event.target.id==='hubWatchSearch'){
    cycleHubWatchQuery=event.target.value;
    const container=$('cycleHubBody')?.querySelector('[data-hub-watch-results]');
    if(container) container.innerHTML=renderCycleHubWatchGridHtml();
    else renderCycleHubModal();
  }
});
if($('cycleHubModal')) $('cycleHubModal').addEventListener('change',event=>{
  if(event.target.id==='hubWatchSort'){
    cycleHubWatchSort=event.target.value || 'default';
    renderCycleHubModal();
  }
});
if($('cycleLivePulseBar')) $('cycleLivePulseBar').addEventListener('click',event=>{
  const tile=event.target.closest('[data-open-hub-tab]');
  if(tile) openCycleHubModal(tile.dataset.openHubTab || 'cycles');
});

window.addEventListener('scroll', closeLabelStockMenu, true);

refreshTime('等待刷新实际行情');
const restored = loadState();
addLog('info', restored ? '应用已启动，已加载上次保存的标签；主显示区保持为空' : '应用已启动；主显示区为空');
renderStocks();
hydrateUserState().then(()=>{
  void syncPushFavorites();
  setInterval(()=>void syncPushFavorites(),30000);
});
loadResearchAccount().then(() => { if(activeDetailCode || currentViewSource === 'portfolio') renderStocks(); });
window.stockApi?.onFullMarketResearchProgress?.(status=>{
  const wasFailed = latestFullMarketResearchStatus?.state === 'failed';
  renderFullMarketResearchStatus(status);
  if(status?.state === 'failed' && !wasFailed) notify(`全市场历史任务失败：${String(status.error || status.message || '线程异常').split('\n')[0]}`, 'error');
});
window.stockApi?.onDailyReportProgress?.(progress => {
  if(progress?.state === 'completed'){
    if(currentViewSource === 'report') void openDailyReports();
    else notify(progress.message || '收盘报告已生成', 'success');
  }else if(progress?.state === 'failed') notify(`${progress.message || '收盘报告生成失败'}：${progress.error || ''}`, 'error');
});
window.stockApi?.getFullMarketResearchStatus?.().then(renderFullMarketResearchStatus).catch(() => {});
loadMarketOverview().finally(scheduleMarketOverviewRefresh);
