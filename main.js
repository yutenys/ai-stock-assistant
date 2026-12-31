const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { app, BrowserWindow, ipcMain, shell, powerMonitor } = isMainThread ? require('electron') : {
  app: { isPackaged: workerData.isPackaged, whenReady: () => ({ then() {} }), on() {} },
  ipcMain: { handle() {} }
};
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');
const { TextDecoder } = require('util');
const crypto = require('crypto');
const {version:APPLICATION_VERSION} = require('./package.json');
const {atomicWriteJson, readJsonWithBackup, ResearchJobStore, StockHistoryStore} = require('./lib/persistence');
const {UserStateStore,hydrateUserState} = require('./lib/user-state-store');
const {selectHistorySource} = require('./lib/history-source-selection');
const {evaluateShortRebound, mergeShortReboundLifecycle} = require('./lib/short-rebound');
const {evaluateShortT1Alpha, classifyShortT1Regime} = require('./lib/short-t1-alpha');
const {evaluateAllHorizons} = require('./lib/multi-horizon-alpha');
const {evaluateUnifiedStrategy} = require('./lib/unified-strategy-engine');
const {evaluateFundamentals} = require('./lib/fundamental-analysis');
const {slimRow: slimFundamentalRow} = require('./lib/fundamental-fetcher');

let _unifiedCycleCache = { file: '', mtimeMs: -1, signalDate: '', byCode: new Map() };
function readLatestCycleSignalsForUnified() {
  try {
    const file = path.join(dataRootPath(), 'cache', 'cycle-signals.json');
    if (!fs.existsSync(file)) return _unifiedCycleCache;
    const stat = fs.statSync(file);
    if (_unifiedCycleCache.file === file && _unifiedCycleCache.mtimeMs === stat.mtimeMs) {
      return _unifiedCycleCache;
    }
    const cs = JSON.parse(fs.readFileSync(file, 'utf8'));
    const signalDate = cs?.date || '';
    const session = cs?.sessions?.[signalDate] || {};
    const byCode = new Map();
    const mapKey = { '1': 'short', '20': 'mid', '60': 'long' };
    for (const [ck, hk] of Object.entries(mapKey)) {
      for (const row of (session[ck] || [])) {
        const c = String(row?.code || '').slice(-6);
        if (!c) continue;
        if (!byCode.has(c)) byCode.set(c, {});
        byCode.get(c)[hk] = row;
      }
    }
    _unifiedCycleCache = { file, mtimeMs: stat.mtimeMs, signalDate, byCode };
    return _unifiedCycleCache;
  } catch {
    return { file: '', mtimeMs: -1, signalDate: '', byCode: new Map() };
  }
}
const {selectShortReboundCandidates} = require('./lib/short-rebound-selection');
const {filterPointInTimeRows,analyzePricePath,assessRequestedRange,buildCoverageMatrix,markDuplicateSectorCapital} = require('./lib/market-factor-evidence');
const {
  FundFlowHistoryStore,
  FundFlowRequestCoordinator,
  assessFundFlowCoverage,
  normalizeFundFlowRecord,
  parseKnownJsonp,
  parseYyqyxFundFlowTable
} = require('./lib/fund-flow-history');
const {createResearchAccount, executeResearchOrder, markResearchAccount} = require('./lib/research-account');
const {advanceEntryPlan,planFeasibility,summarizeEntryPlans,summarizeRecommendationPermissions} = require('./lib/entry-plans');
const {normalizeIntradayBars,analyzeRangeRetest60m} = require('./lib/intraday-structure');
const {evaluateThemeEntry} = require('./lib/theme-entry');
const {evaluateThemeFirstBoard} = require('./lib/theme-first-board');
const {buildThemeRegimes} = require('./lib/theme-regime');
const {createThemeShadowManifest,evaluateThemeShadowExperiments} = require('./lib/theme-shadow-experiments');
const {evaluateMarketDiffusionShadow,evaluateFlowShadow} = require('./lib/market-diffusion-shadow');
const {createStrategyExperimentManifest,createWeeklyQualityManifest,evaluateWeeklyQualityShadow,
  evaluateStrategyExperiments,replayStrategyExperiments,buildExperimentReplayInput} = require('./lib/strategy-experiments');
const {evaluatePublishedEpisodes,mergeSavedReportCloses,assessForwardValidation} = require('./lib/recommendation-outcomes');
const {evaluateFavoriteBatchPerformance} = require('./lib/favorite-batch-performance');
const {executionWindow, nextTradingDay, isTradingDay, computeNextPushRun, getSupportedCalendarYears} = require('./lib/trade-time');
const {loadCachedChinaHolidays, refreshChinaHolidays} = require('./lib/china-holidays');
const {buildDailyReport, classifyRecommendationRole, selectPublishedBatchStatus, reconstructLegacyPortfolio} = require('./lib/daily-report');
const {DailyReportStore, readLedgerEntriesForDate, readLedgerEntriesOffThread, readCachedPublishedLedger,
  reportDatesToGenerate, validDate} = require('./lib/report-service');
const {
  buildFactorSnapshot,
  detectBreakoutContext,
  isFirstPullback,
  evaluateStrategyRegistry,
  evaluateResearchSetups,
  arbitrateStrategyResults,
  buildAnalysisViewModel,
  mergeEventLifecycle
} = require('./lib/strategy-platform');

const quoteCache = new Map();
const companyProfileCache = new Map();
const stockNewsCache = new Map();
const stockHistoryCache = new Map();
const stockFinancialCache = new Map();
const stockChartCache = new Map();
const stockFundFlowCache = new Map();
const stockFundFlowHistoryCache = new Map();
const fundFlowRequestCoordinator = new FundFlowRequestCoordinator();
let fundFlowHistoryStore = null;
let userStateStore = null;
const stockRiskCache = new Map();
const marketNewsCache = new Map();
const marketHistoryCache = new Map();
const newsLifecycleCache = new Map();
let newsLifecycleLoaded = false;
const newsLifecycleLoadedKeys = new Set();

const CACHE_MAX_ENTRIES = new WeakMap([
  [quoteCache, 6500],
  [companyProfileCache, 400],
  [stockNewsCache, 150],
  [stockHistoryCache, 80],
  [stockFinancialCache, 300],
  [stockChartCache, 60],
  [stockFundFlowCache, 300],
  [stockFundFlowHistoryCache, 300],
  [stockRiskCache, 400],
  [marketNewsCache, 20],
  [marketHistoryCache, 350],
  [newsLifecycleCache, 200]
]);

function setBoundedCacheEntry(cache, key, value, maxEntries = CACHE_MAX_ENTRIES.get(cache) || 500, onEvict = null) {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  while (cache.size > maxEntries) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
    if (onEvict) onEvict(oldest);
  }
  return value;
}

function setQuoteCache(code, quote) {
  return setBoundedCacheEntry(quoteCache, code, quote, 6500);
}

function setNewsLifecycleCache(key, rows) {
  return setBoundedCacheEntry(newsLifecycleCache, key, rows, 200, evictedKey => {
    newsLifecycleLoadedKeys.delete(evictedKey);
  });
}

let marketOverviewCache = null;
let stockDirectoryCache = null;
let stockDirectoryFetchedAt = 0;
let boardDirectoryCache = null;
let boardDirectoryFetchedAt = 0;
let sectorCapitalCache = null;
let marketDirectorySavedAt = 0;
const CONTROLLED_VOLUME_MIN = 1.5;
const CONTROLLED_VOLUME_MAX = 4;
const SECTOR_CAPITAL_FALLBACK_MAX_AGE_MS = 72 * 60 * 60 * 1000;
const RECOMMENDATION_MODEL_VERSION = '2026-11-10-evidence-repair-v31';
const STRATEGY_DATA_CONTRACT_VERSION = '2026-11-08-evidence-v3';
const IMPLEMENTATION_VERSION = process.env.STOCK_ASSISTANT_BUILD_SHA
  ? `git-${String(process.env.STOCK_ASSISTANT_BUILD_SHA).slice(0,12)}` : `app-${APPLICATION_VERSION}`;
const PLAN_CONTRACT_VERSION = 'entry-plan-v2';
const RESEARCH_ACCOUNT_RULES = Object.freeze({
  commissionRate:.00025,
  minimumCommission:5,
  stampDutyRate:.0005,
  transferFeeRate:.00001,
  lotSize:100,
  tPlusOne:true,
  effectiveFrom:'2023-08-28',
  source:'研究回放默认费用假设，使用前需按实际券商与交易所规则复核'
});

function isControlledVolumeExpansion(value) {
  const ratio = Number(value);
  return Number.isFinite(ratio) && ratio >= CONTROLLED_VOLUME_MIN && ratio <= CONTROLLED_VOLUME_MAX;
}

function isExplosiveVolume(value) {
  const ratio = Number(value);
  return Number.isFinite(ratio) && ratio > CONTROLLED_VOLUME_MAX;
}

function readTimedCache(cache, key, maxAgeMs, deleteExpired = true) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.savedAt >= maxAgeMs) {
    if (deleteExpired) cache.delete(key);
    return null;
  }
  cache.delete(key);
  cache.set(key, entry);
  return entry.value;
}

function writeTimedCache(cache, key, value) {
  const maxEntries = CACHE_MAX_ENTRIES.get(cache) || 500;
  setBoundedCacheEntry(cache, key, { savedAt: Date.now(), value }, maxEntries);
  return value;
}

function sweepExpiredMemoryCaches(now = Date.now()) {
  const timedSpecs = [
    [companyProfileCache, 6 * 3600 * 1000],
    [stockNewsCache, 30 * 60 * 1000],
    [stockHistoryCache, 15 * 60 * 1000],
    [stockFinancialCache, 6 * 3600 * 1000],
    [stockChartCache, 30 * 60 * 1000],
    [stockFundFlowCache, 30 * 60 * 1000],
    [stockFundFlowHistoryCache, 24 * 3600 * 1000],
    [stockRiskCache, 6 * 3600 * 1000],
    [marketNewsCache, 30 * 60 * 1000],
    [marketHistoryCache, 30 * 60 * 1000]
  ];
  for (const [cache, ttlMs] of timedSpecs) {
    for (const [key, entry] of cache.entries()) {
      if (!entry || now - entry.savedAt >= ttlMs) cache.delete(key);
    }
  }
  if (typeof localStockHistoryTailCache !== 'undefined') {
    for (const [key, entry] of localStockHistoryTailCache.entries()) {
      if (!entry || now - entry.loadedAt >= 15 * 60 * 1000) localStockHistoryTailCache.delete(key);
    }
  }
}

if (typeof setInterval === 'function') {
  const cacheSweepTimer = setInterval(() => sweepExpiredMemoryCaches(), 5 * 60 * 1000);
  if (typeof cacheSweepTimer.unref === 'function') cacheSweepTimer.unref();
}

function readDailyFundFlowHistoryCache(cache, key, endDate, force, today = chinaClockParts().date) {
  if (force) return null;
  const recent = readTimedCache(cache, key, 2 * 60 * 1000, false);
  if (recent) return recent;
  if (!endDate || endDate >= today) return null;
  const historical = readTimedCache(cache, key, 24 * 60 * 60 * 1000);
  return historical?.complete && historical.coverageStatus === 'complete' ? historical : null;
}
const fallbackStocks = [
  { code: '603629', name: '利通电子', market: '1', securityType: 'A股' },
  { code: '600519', name: '贵州茅台', market: '1', securityType: 'A股' },
  { code: '000001', name: '平安银行', market: '0', securityType: 'A股' },
  { code: '300750', name: '宁德时代', market: '0', securityType: 'A股' },
  { code: '002594', name: '比亚迪', market: '0', securityType: 'A股' },
  { code: '601138', name: '工业富联', market: '1', securityType: 'A股' },
  { code: '300308', name: '中际旭创', market: '0', securityType: 'A股' },
  { code: '300502', name: '新易盛', market: '0', securityType: 'A股' },
  { code: '002463', name: '沪电股份', market: '0', securityType: 'A股' },
  { code: '300476', name: '胜宏科技', market: '0', securityType: 'A股' },
  { code: '000977', name: '浪潮信息', market: '0', securityType: 'A股' },
  { code: '002837', name: '英维克', market: '0', securityType: 'A股' },
  { code: '688111', name: '金山办公', market: '1', securityType: 'A股' },
  { code: '002230', name: '科大讯飞', market: '0', securityType: 'A股' },
  { code: '688041', name: '海光信息', market: '1', securityType: 'A股' },
  { code: '688256', name: '寒武纪', market: '1', securityType: 'A股' }
];

const industryFallbacks = {
  半导体: [
    { code: '688041', name: '海光信息', sector: '上游 / 国产算力芯片' },
    { code: '688256', name: '寒武纪', sector: '上游 / AI芯片' },
    { code: '688012', name: '中微公司', sector: '上游 / 半导体设备' },
    { code: '002371', name: '北方华创', sector: '上游 / 半导体设备' },
    { code: '688126', name: '沪硅产业', sector: '上游 / 半导体材料' },
    { code: '600584', name: '长电科技', sector: '中游 / 封测' },
    { code: '688981', name: '中芯国际', sector: '中游 / 晶圆制造' }
  ],
  芯片: [
    { code: '688041', name: '海光信息', sector: '上游 / 国产算力芯片' },
    { code: '688256', name: '寒武纪', sector: '上游 / AI芯片' },
    { code: '688981', name: '中芯国际', sector: '中游 / 晶圆制造' },
    { code: '603986', name: '兆易创新', sector: '中游 / 存储与MCU' }
  ],
  白酒: [
    { code: '600519', name: '贵州茅台', sector: '高端白酒' },
    { code: '000858', name: '五粮液', sector: '高端白酒' },
    { code: '000568', name: '泸州老窖', sector: '高端白酒' },
    { code: '600809', name: '山西汾酒', sector: '次高端白酒' },
    { code: '002304', name: '洋河股份', sector: '区域白酒' },
    { code: '603369', name: '今世缘', sector: '区域白酒' }
  ],
  猪肉: [
    { code: '002714', name: '牧原股份', sector: '上游 / 生猪养殖' },
    { code: '300498', name: '温氏股份', sector: '上游 / 生猪养殖' },
    { code: '002124', name: '天邦食品', sector: '上游 / 生猪养殖' },
    { code: '605296', name: '神农集团', sector: '上游 / 生猪养殖' },
    { code: '603477', name: '巨星农牧', sector: '上游 / 生猪养殖' },
    { code: '600975', name: '新五丰', sector: '上游 / 生猪养殖' },
    { code: '000048', name: '京基智农', sector: '中游 / 饲料与养殖' },
    { code: '000876', name: '新希望', sector: '中游 / 饲料与养殖' },
    { code: '002311', name: '海大集团', sector: '中游 / 饲料' },
    { code: '002567', name: '唐人神', sector: '下游 / 肉制品与养殖' }
  ],
  AI: [
    { code: '601138', name: '工业富联', sector: '中游 / AI服务器与整机' },
    { code: '300308', name: '中际旭创', sector: '中游 / CPO与光模块' },
    { code: '300502', name: '新易盛', sector: '中游 / CPO与光模块' },
    { code: '002463', name: '沪电股份', sector: '中游 / AI服务器PCB' },
    { code: '000977', name: '浪潮信息', sector: '中游 / AI服务器' },
    { code: '002837', name: '英维克', sector: '中游 / 液冷与数据中心' },
    { code: '688111', name: '金山办公', sector: '下游 / AI应用' },
    { code: '002230', name: '科大讯飞', sector: '下游 / AI应用' }
  ],
  算力: [
    { code: '601138', name: '工业富联', sector: '中游 / AI服务器与整机' },
    { code: '000977', name: '浪潮信息', sector: '中游 / AI服务器' },
    { code: '300308', name: '中际旭创', sector: '中游 / CPO与光模块' },
    { code: '300502', name: '新易盛', sector: '中游 / CPO与光模块' },
    { code: '002837', name: '英维克', sector: '中游 / 液冷与数据中心' }
  ],
  新能源车: [
    { code: '002594', name: '比亚迪', sector: '整车 / 新能源车' },
    { code: '601633', name: '长城汽车', sector: '整车 / 自主品牌' },
    { code: '601689', name: '拓普集团', sector: '零部件 / 智能底盘' },
    { code: '002050', name: '三花智控', sector: '零部件 / 热管理' },
    { code: '300750', name: '宁德时代', sector: '上游 / 动力电池' },
    { code: '002460', name: '赣锋锂业', sector: '上游 / 锂资源' }
  ],
  锂电池: [
    { code: '300750', name: '宁德时代', sector: '中游 / 动力电池' },
    { code: '002812', name: '恩捷股份', sector: '中游 / 隔膜' },
    { code: '300073', name: '当升科技', sector: '中游 / 正极材料' },
    { code: '002709', name: '天赐材料', sector: '中游 / 电解液' },
    { code: '002460', name: '赣锋锂业', sector: '上游 / 锂资源' }
  ],
  光伏: [
    { code: '601012', name: '隆基绿能', sector: '中游 / 组件与硅片' },
    { code: '688599', name: '天合光能', sector: '中游 / 组件' },
    { code: '300274', name: '阳光电源', sector: '下游 / 逆变器' },
    { code: '600438', name: '通威股份', sector: '上游 / 硅料电池' },
    { code: '603806', name: '福斯特', sector: '中游 / 胶膜' }
  ],
  机器人: [
    { code: '300124', name: '汇川技术', sector: '核心部件 / 工控' },
    { code: '002747', name: '埃斯顿', sector: '本体 / 工业机器人' },
    { code: '002050', name: '三花智控', sector: '执行器 / 热管理' },
    { code: '603728', name: '鸣志电器', sector: '核心部件 / 电机' },
    { code: '688017', name: '绿的谐波', sector: '核心部件 / 减速器' }
  ],
  低空经济: [
    { code: '002085', name: '万丰奥威', sector: '整机 / eVTOL' },
    { code: '300900', name: '广联航空', sector: '制造 / 航空部件' },
    { code: '688297', name: '中无人机', sector: '整机 / 无人机' },
    { code: '600038', name: '中直股份', sector: '整机 / 直升机' },
    { code: '300034', name: '钢研高纳', sector: '材料 / 高温合金' }
  ],
  军工: [
    { code: '600760', name: '中航沈飞', sector: '主机厂 / 航空装备' },
    { code: '000768', name: '中航西飞', sector: '主机厂 / 航空装备' },
    { code: '600893', name: '航发动力', sector: '上游 / 航空发动机' },
    { code: '002179', name: '中航光电', sector: '中游 / 军工电子' },
    { code: '300034', name: '钢研高纳', sector: '上游 / 高温合金' }
  ],
  医药: [
    { code: '600276', name: '恒瑞医药', sector: '创新药' },
    { code: '300760', name: '迈瑞医疗', sector: '医疗器械' },
    { code: '603259', name: '药明康德', sector: 'CXO' },
    { code: '300015', name: '爱尔眼科', sector: '医疗服务' },
    { code: '000538', name: '云南白药', sector: '中药消费' }
  ],
  银行: [
    { code: '600036', name: '招商银行', sector: '股份制银行' },
    { code: '000001', name: '平安银行', sector: '股份制银行' },
    { code: '601398', name: '工商银行', sector: '国有大行' },
    { code: '601288', name: '农业银行', sector: '国有大行' },
    { code: '601166', name: '兴业银行', sector: '股份制银行' }
  ],
  证券: [
    { code: '600030', name: '中信证券', sector: '券商 / 综合龙头' },
    { code: '300059', name: '东方财富', sector: '券商 / 互联网金融' },
    { code: '601688', name: '华泰证券', sector: '券商 / 财富管理' },
    { code: '600837', name: '海通证券', sector: '券商 / 综合券商' },
    { code: '601211', name: '国泰君安', sector: '券商 / 综合券商' }
  ],
  有色: [
    { code: '601899', name: '紫金矿业', sector: '铜金资源' },
    { code: '603993', name: '洛阳钼业', sector: '铜钴钼资源' },
    { code: '600489', name: '中金黄金', sector: '黄金' },
    { code: '000933', name: '神火股份', sector: '铝' },
    { code: '600547', name: '山东黄金', sector: '黄金' }
  ],
  煤炭: [
    { code: '601088', name: '中国神华', sector: '动力煤 / 一体化' },
    { code: '600188', name: '兖矿能源', sector: '煤炭开采' },
    { code: '601225', name: '陕西煤业', sector: '动力煤' },
    { code: '600985', name: '淮北矿业', sector: '焦煤' },
    { code: '000983', name: '山西焦煤', sector: '焦煤' }
  ],
  电力: [
    { code: '600900', name: '长江电力', sector: '水电' },
    { code: '600905', name: '三峡能源', sector: '新能源发电' },
    { code: '600011', name: '华能国际', sector: '火电' },
    { code: '600886', name: '国投电力', sector: '水火风光' },
    { code: '003816', name: '中国广核', sector: '核电' }
  ],
  游戏: [
    { code: '002555', name: '三七互娱', sector: '游戏研发运营' },
    { code: '002624', name: '完美世界', sector: '游戏研发运营' },
    { code: '300418', name: '昆仑万维', sector: '游戏与AI应用' },
    { code: '300002', name: '神州泰岳', sector: '游戏出海' }
  ],
  传媒: [
    { code: '300413', name: '芒果超媒', sector: '长视频与内容' },
    { code: '300418', name: '昆仑万维', sector: 'AI内容应用' },
    { code: '002555', name: '三七互娱', sector: '游戏传媒' },
    { code: '601595', name: '上海电影', sector: '影视院线' }
  ],
  软件: [
    { code: '688111', name: '金山办公', sector: '办公软件 / AI应用' },
    { code: '600570', name: '恒生电子', sector: '金融IT' },
    { code: '300454', name: '深信服', sector: '网络安全与云计算' },
    { code: '002230', name: '科大讯飞', sector: 'AI软件应用' },
    { code: '300496', name: '中科创达', sector: '操作系统与智能终端' },
    { code: '300339', name: '润和软件', sector: '鸿蒙与操作系统' }
  ],
  互联网: [
    { code: '300059', name: '东方财富', sector: '互联网金融' },
    { code: '300418', name: '昆仑万维', sector: 'AI互联网应用' },
    { code: '002555', name: '三七互娱', sector: '互联网游戏' },
    { code: '300113', name: '顺网科技', sector: '云游戏与算力服务' }
  ],
  港口海运: [
    { code: '601919', name: '中远海控', sector: '海运 / 集装箱运输' },
    { code: '601872', name: '招商轮船', sector: '海运 / 油运与干散货' },
    { code: '600026', name: '中远海能', sector: '海运 / 油运' },
    { code: '601298', name: '青岛港', sector: '港口 / 综合港口' },
    { code: '600018', name: '上港集团', sector: '港口 / 集装箱港口' },
    { code: '001872', name: '招商港口', sector: '港口 / 港口运营' }
  ],
  粮食: [
    { code: '600598', name: '北大荒', sector: '上游 / 种植与土地资源' },
    { code: '000998', name: '隆平高科', sector: '上游 / 种业' },
    { code: '600737', name: '中粮糖业', sector: '中游 / 农产品加工' },
    { code: '000930', name: '中粮科技', sector: '中游 / 粮食深加工' },
    { code: '002385', name: '大北农', sector: '上游 / 种业与饲料' },
    { code: '600313', name: '农发种业', sector: '上游 / 种业' }
  ],
  消费电子: [
    { code: '002475', name: '立讯精密', sector: '果链 / 精密制造' },
    { code: '000725', name: '京东方A', sector: '面板' },
    { code: '002241', name: '歌尔股份', sector: '声学与XR' },
    { code: '300433', name: '蓝思科技', sector: '玻璃盖板' },
    { code: '603501', name: '韦尔股份', sector: 'CIS芯片' },
    { code: '300782', name: '卓胜微', sector: '射频前端' },
    { code: '002600', name: '领益智造', sector: '精密功能件' },
    { code: '002938', name: '鹏鼎控股', sector: '消费电子PCB' },
    { code: '300136', name: '信维通信', sector: '天线与射频' },
    { code: '688036', name: '传音控股', sector: '智能手机终端' }
  ]
};

function dataRootPath() {
  if (!isMainThread && workerData?.dataRoot) return workerData.dataRoot;
  const override = String(process.env.STOCK_ASSISTANT_DATA_ROOT || '').trim();
  if (override && path.isAbsolute(override)) return path.resolve(override);
  if (!app.isPackaged) return __dirname;
  try {
    return app.getPath?.('userData') || path.dirname(process.execPath);
  } catch {
    return path.dirname(process.execPath);
  }
}

function getFundFlowHistoryStore() {
  if (!fundFlowHistoryStore) fundFlowHistoryStore = new FundFlowHistoryStore(path.join(dataRootPath(), 'data', 'fund-flow-history'));
  return fundFlowHistoryStore;
}

function getUserStateStore() {
  if (!userStateStore) userStateStore = new UserStateStore(path.join(dataRootPath(),'data'));
  return userStateStore;
}

async function initializeFundFlowRecoveryManifest() {
  if (!isMainThread) return null;
  const store = getFundFlowHistoryStore();
  const savedHealth = await store.readProviderHealth();
  fundFlowRequestCoordinator.restore(savedHealth?.providers || []);
  const current = await store.readManifest();
  if (current) return current;
  const createdAt = new Date().toISOString();
  const manifest = {
    schemaVersion:1,
    createdAt,
    updatedAt:createdAt,
    status:'blocked-data',
    calendarVersion:'unverified',
    ranges:[
      {rangeId:'603980-listing-to-2026-10-13', code:'603980', startDate:'2017-06-15', endDate:'2026-10-13', status:'blocked-data'},
      {rangeId:'002708-listing-to-2026-10-13', code:'002708', startDate:'2014-01-21', endDate:'2026-10-13', status:'blocked-data'}
    ],
    note:'公开免注册来源尚未验证覆盖上市以来全部逐日资金；保留缺口，不以近期记录替代。'
  };
  await store.writeManifest(manifest);
  return manifest;
}

function logFilePath() {
  const date = new Date().toLocaleDateString('en-CA');
  return path.join(dataRootPath(), 'logs', `${date}.log`);
}

function cacheFilePath(name) {
  const clean = String(name || '');
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(clean) || clean === '.' || clean.includes('..')) {
    throw new Error(`缓存键名无效：${clean}`);
  }
  const cacheRoot = path.resolve(dataRootPath(), 'cache');
  const resolved = path.resolve(cacheRoot, `${clean}.json`);
  if (!resolved.startsWith(cacheRoot + path.sep)) throw new Error(`缓存路径越界：${clean}`);
  return resolved;
}

const pendingCacheWrites = new Map();

function readDiskCache(name, maxAgeMs = 7 * 24 * 60 * 60 * 1000) {
  try {
    const file = cacheFilePath(name);
    if (!fs.existsSync(file)) return null;
    if (fs.statSync(file).size > 30_000_000) {
      appendLogLine({type:'warn',action:'oversized_cache_skipped',message:`旧缓存过大，跳过本轮读取并保留原文件：${name}`});
      return null;
    }
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      const backup = `${file}.bak`;
      if (!fs.existsSync(backup) || fs.statSync(backup).size > 30_000_000) return null;
      parsed = JSON.parse(fs.readFileSync(backup, 'utf8'));
    }
    if (!parsed?.savedAt || Date.now() - parsed.savedAt > maxAgeMs) return null;
    return parsed.data || null;
  } catch {
    return null;
  }
}

let lastLogPruneDate = '';

function pruneOldLogs(logDir, keepDays = 30) {
  const today = new Date().toISOString().slice(0, 10);
  if (lastLogPruneDate === today) return;
  lastLogPruneDate = today;
  const cutoff = Date.now() - keepDays * 86400000;
  fs.promises.readdir(logDir).then(names => Promise.all(names.map(async name => {
    if (!/^\d{4}-\d{2}-\d{2}\.log$/.test(name)) return;
    const full = path.join(logDir, name);
    const stat = await fs.promises.stat(full).catch(() => null);
    if (stat && stat.mtimeMs < cutoff) await fs.promises.rm(full, {force:true}).catch(() => {});
  }))).catch(() => {});
}

function writeDiskCache(name, data) {
  const file = cacheFilePath(name);
  const write = (pendingCacheWrites.get(name) || Promise.resolve()).catch(()=>{}).then(async () => {
    let legacyBackup = '';
    if (fs.existsSync(file) && (await fs.promises.stat(file)).size > 30_000_000) {
      legacyBackup = `${file}.legacy.bak`;
      await fs.promises.rm(legacyBackup, {force:true}).catch(() => {});
      await fs.promises.rename(file,legacyBackup);
    }
    try { await atomicWriteJson(file, { savedAt: Date.now(), data }, { compact: true }); }
    catch (error) {
      if (legacyBackup && !fs.existsSync(file)) await fs.promises.rename(legacyBackup,file).catch(() => {});
      throw error;
    }
  });
  pendingCacheWrites.set(name,write);
  write.finally(() => {
    if (pendingCacheWrites.get(name) === write) pendingCacheWrites.delete(name);
  }).catch(error => {
    appendLogLine({type:'error', action:'disk_cache_write_failed', message:`缓存写入失败：${name}`, stack:error.stack || String(error)});
  });
  return write;
}

function appendLogLine(entry) {
  const file = logFilePath();
  const safeText = value => String(value || '').replace(/[\r\n]+/g, ' ').trim();
  const safeType = safeText(entry?.type) || 'info';
  const action = entry?.action ? ` action=${safeText(entry.action)}` : '';
  let detail = entry?.detail ? ` ${JSON.stringify(entry.detail)}` : '';
  if (detail.length > 8192) detail = `${detail.slice(0, 8192)}...(truncated)`;
  const stack = entry?.stack ? ` stack=${String(entry.stack).split(/\r?\n/).slice(0, 3).join(' | ')}` : '';
  const line = `[${new Date().toLocaleString('zh-CN', { hour12: false })}] [${safeType}] ${safeText(entry?.message)}${action}${detail}${stack}\n`;
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  pruneOldLogs(dir);
  fs.promises.appendFile(file, line, 'utf8').catch(() => {});
  return file;
}

const pendingLedgerWrites = new Map();

function appendRecommendationLedger(result) {
  const date = new Date(result?.fetchedAt || Date.now());
  const month = Number.isFinite(date.getTime()) ? date.toLocaleDateString('en-CA').slice(0, 7) : new Date().toLocaleDateString('en-CA').slice(0, 7);
  const entry = buildRecommendationLedgerEntry(result);
  const dailyFile = path.join(dataRootPath(), 'data', 'recommendation-ledger', 'daily', `${entry.tradeDate || month}.jsonl`);
  fs.mkdirSync(path.dirname(dailyFile), { recursive: true });
  const line = `${JSON.stringify(entry)}\n`;
  const write = (pendingLedgerWrites.get(dailyFile) || Promise.resolve()).catch(() => {})
    .then(() => fs.promises.appendFile(dailyFile, line, 'utf8'));
  pendingLedgerWrites.set(dailyFile, write);
  write.finally(() => {
    if (pendingLedgerWrites.get(dailyFile) === write) pendingLedgerWrites.delete(dailyFile);
  }).catch(error => {
    appendLogLine({type:'error', action:'daily_recommendation_ledger_failed', message:'每日推荐账本写入失败', stack:error.stack || String(error)});
  });
  return dailyFile;
}

function isPrivateOrLocalHostname(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host === '::1' || host === '0.0.0.0' || host.endsWith('.local')) return true;
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return true;
  const m172 = host.match(/^172\.(\d{1,3})\./);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  if (/^(fc|fd|fe80):/i.test(host)) return true;
  return false;
}

function safeExternalHttpUrl(raw) {
  try {
    const parsed = new URL(String(raw || '').trim());
    if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

function requestText(url, timeout = 12000, extraHeaders = {}, encoding = 'utf8', redirectsLeft = 3,
  maxBytes = 20_000_000, deadline = Date.now() + timeout) {
  return new Promise((resolve, reject) => {
    let parsedUrl;
    try {
      parsedUrl = new URL(String(url || ''));
      if (!['http:', 'https:'].includes(parsedUrl.protocol) || !parsedUrl.hostname) {
        reject(new Error('请求地址协议无效'));
        return;
      }
    } catch {
      reject(new Error('请求地址无效'));
      return;
    }
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      reject(new Error('请求超时'));
      return;
    }
    const client = parsedUrl.protocol === 'http:' ? http : https;
    let settled = false;
    let req;
    const deadlineTimer = setTimeout(() => req?.destroy(new Error('请求超时')), remainingMs);
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      callback(value);
    };
    try {
      req = client.get(parsedUrl.toString(), {
        autoSelectFamily: true,
        autoSelectFamilyAttemptTimeout: 250,
        headers: {
          'User-Agent': 'Mozilla/5.0',
          'Referer': 'https://quote.eastmoney.com/',
          ...extraHeaders
        }
      }, (res) => {
        const chunks = [];
        let receivedBytes = 0;
        res.on('error', error => finish(reject, error));
        res.on('aborted', () => finish(reject, new Error('行情响应中途断开')));
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirectsLeft > 0) {
          let redirected;
          try {
            redirected = new URL(res.headers.location, parsedUrl);
            if (!['http:', 'https:'].includes(redirected.protocol)
              || (redirected.hostname !== parsedUrl.hostname && isPrivateOrLocalHostname(redirected.hostname))) {
              throw new Error('拒绝不安全的重定向目标');
            }
          } catch (redirectErr) {
            res.resume();
            finish(reject, redirectErr);
            return;
          }
          res.resume();
          requestText(redirected.toString(), remainingMs, extraHeaders, encoding, redirectsLeft - 1, maxBytes, deadline)
            .then(value => finish(resolve, value), error => finish(reject, error));
          return;
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          const error = new Error(`行情接口 HTTP ${res.statusCode}`);
          error.statusCode = res.statusCode;
          const retryAfter = Number(res.headers['retry-after']);
          if (Number.isFinite(retryAfter) && retryAfter > 0) error.retryAfterMs = retryAfter * 1000;
          res.resume();
          finish(reject, error);
          return;
        }
        res.on('data', chunk => {
          receivedBytes += chunk.length;
          if (receivedBytes > maxBytes) {
            req.destroy(new Error(`响应体超过上限 ${maxBytes} 字节`));
            return;
          }
          chunks.push(Buffer.from(chunk));
        });
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          const text = encoding === 'utf8' ? buffer.toString('utf8') : new TextDecoder(encoding).decode(buffer);
          finish(resolve, text);
        });
      });
      req.on('error', error => finish(reject, error));
      req.setTimeout(remainingMs, () => {
        req.destroy(new Error('请求超时'));
      });
    } catch (syncError) {
      finish(reject, syncError);
    }
  });
}

async function getJson(url) {
  try {
    return JSON.parse(await requestText(url, 12000));
  } catch (err) {
    if (err instanceof SyntaxError) throw new Error('接口返回内容无法解析');
    throw err;
  }
}

function getText(url, extraHeaders = {}, encoding = 'utf8') {
  return requestText(url, 8000, extraHeaders, encoding);
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function settleWithConcurrency(items, limit, task) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      try {
        results[index] = { status: 'fulfilled', value: await task(items[index], index) };
      } catch (reason) {
        results[index] = { status: 'rejected', reason };
      }
    }
  });
  await Promise.all(workers);
  return results;
}

async function getJsonWithRetry(url, retries = 2) {
  let lastError;
  for (let i = 0; i <= retries; i++) {
    try {
      return await getJson(url);
    } catch (err) {
      lastError = err;
      if (i < retries) await sleep(500 * (i + 1));
    }
  }
  throw lastError;
}

function dateOnly(value) {
  const match = String(value || '').match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
  if (!match) return '';
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return '';
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function currentChinaDate() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date()).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function chinaClockParts(value = Date.now()) {
  const ms = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(String(value || ''));
  if (!Number.isFinite(ms)) return {date:'', hour:0, minute:0};
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit',
    hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23'
  }).formatToParts(new Date(ms));
  const get = type => parts.find(part => part.type === type)?.value || '';
  return {date:`${get('year')}-${get('month')}-${get('day')}`, hour:Number(get('hour')), minute:Number(get('minute'))};
}

function tencentQuoteObservedAt(value) {
  const text = String(value || '');
  if (!/^\d{14}$/.test(text)) return '';
  const parsed = Date.parse(`${text.slice(0,4)}-${text.slice(4,6)}-${text.slice(6,8)}T${text.slice(8,10)}:${text.slice(10,12)}:${text.slice(12,14)}+08:00`);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : '';
}

function marketQuoteContentSignature(quotes = []) {
  const content = quotes.map(row => [row.code, row.tradeDate, row.quoteObservedAt,
    finiteNumber(row.price), finiteNumber(row.changePct), finiteNumber(row.amount)].join(':')).sort().join('|');
  return crypto.createHash('sha256').update(content).digest('hex');
}

function latestQuoteObservedAt(quotes = []) {
  let latest = -Infinity;
  for (const row of quotes) {
    const ts = Date.parse(row?.quoteObservedAt || '');
    if (Number.isFinite(ts) && ts > latest) latest = ts;
  }
  return Number.isFinite(latest) ? new Date(latest).toISOString() : null;
}

function resolveObservationPhase(tradeDate, observedAt = Date.now(), { sourceObservedAt = null, isFinalBar = null } = {}) {
  const clock = chinaClockParts(observedAt);
  const date = String(tradeDate || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return {phase:'unknown', label:'时点待确认', tradeDate:date, observedAt:new Date(observedAt).toISOString()};
  if (date < clock.date) return {phase:'closed', label:'历史收盘', tradeDate:date, observedAt:new Date(observedAt).toISOString()};
  if (date > clock.date) return {phase:'invalid', label:'交易日异常', tradeDate:date, observedAt:new Date(observedAt).toISOString()};
  const minutes = clock.hour * 60 + clock.minute;
  const sourceTime = typeof sourceObservedAt === 'number' ? sourceObservedAt : Date.parse(sourceObservedAt || '');
  const sourceClock = Number.isFinite(sourceTime) ? chinaClockParts(sourceTime) : null;
  const sourceMinutes = sourceClock?.date === date ? sourceClock.hour * 60 + sourceClock.minute : null;
  const clockClosed = minutes >= 15 * 60;
  const sourceStillIntraday = sourceMinutes !== null && sourceMinutes < 15 * 60;
  const phase = minutes < 9 * 60 + 15 ? 'preopen'
    : !clockClosed || isFinalBar === false || sourceStillIntraday ? 'intraday'
      : isFinalBar === true || sourceMinutes !== null ? 'closed' : 'unknown';
  const label = phase === 'preopen' ? '开盘前'
    : phase === 'intraday' ? '盘中快照'
      : phase === 'closed' ? '当日收盘' : '收盘待确认';
  return {phase, label, tradeDate:date, observedAt:new Date(observedAt).toISOString()};
}

function resolveMarketSessionPhase(tradeDate, observedAt = Date.now(), {sourceObservedAt = null} = {}) {
  const clock = chinaClockParts(observedAt);
  const date = String(tradeDate || '');
  const base = {tradeDate:date,observedAt:new Date(observedAt).toISOString(),sourceObservedAt:sourceObservedAt || null};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return {...base,phase:'unknown',label:'时点待确认',continuous:false,auction:false};
  if (date < clock.date) return {...base,phase:'closed',label:'历史收盘',continuous:false,auction:false,historical:true};
  if (date > clock.date) return {...base,phase:'invalid',label:'交易日异常',continuous:false,auction:false};
  const tradingDay = isTradingDay(date);
  if (tradingDay === false) return {...base,phase:'holiday',label:'休市',continuous:false,auction:false};
  if (tradingDay === null) return {...base,phase:'unknown',label:'交易日历待更新',continuous:false,auction:false};
  const minutes = clock.hour * 60 + clock.minute;
  const sourceTime = typeof sourceObservedAt === 'number' ? sourceObservedAt : Date.parse(sourceObservedAt || '');
  const sourceClock = Number.isFinite(sourceTime) ? chinaClockParts(sourceTime) : null;
  const sourceMinutes = sourceClock?.date === date ? sourceClock.hour * 60 + sourceClock.minute : null;
  const phase = minutes < 555 ? ['preopen','盘前']
    : minutes < 565 ? ['opening-auction','开盘集合竞价']
      : minutes < 570 ? ['opening-wait','开盘待确认']
        : minutes < 690 ? ['morning','上午连续交易']
          : minutes < 780 ? ['lunch','午间休市']
            : minutes < 897 ? ['afternoon','下午连续交易']
              : minutes < 900 ? ['closing-auction','收盘集合竞价']
                : sourceMinutes !== null && sourceMinutes >= 900 ? ['closed','当日收盘'] : ['close-pending','收盘待确认'];
  return {...base,phase:phase[0],label:phase[1],continuous:['morning','afternoon'].includes(phase[0]),
    auction:['opening-auction','closing-auction'].includes(phase[0])};
}

function buildAiEvidencePrompt({code = '', analysisId = '', evidence = []} = {}) {
  const rows = (evidence || []).filter(item => item?.id && item?.text).map(item => `[${item.id}] ${item.text}`);
  return `股票代码：${code}\n分析快照：${analysisId}\n证据：\n${rows.join('\n')}\n\n请只依据以上证据解释趋势、资金、消息冲突和条件化风险。每个判断必须引用证据编号，不给保证性结论或确定目标价。`;
}

function validateAiExplanation(text, evidenceIds = []) {
  const allowed = new Set(evidenceIds.map(String));
  const references = [...String(text || '').matchAll(/\[([^\]]+)\]/g)].map(match => match[1]);
  const unsupported = references.filter(id => !allowed.has(id));
  return {valid:Boolean(String(text || '').trim()) && references.length > 0 && unsupported.length === 0, references, unsupported};
}

function postJson(url, body, headers = {}, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    if (target.protocol !== 'https:') return reject(new Error('AI服务地址必须使用 HTTPS'));
    const payload = Buffer.from(JSON.stringify(body));
    const req = https.request(target, {method:'POST', timeout, headers:{'Content-Type':'application/json','Content-Length':payload.length,...headers}}, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (response.statusCode < 200 || response.statusCode >= 300) return reject(new Error(`AI服务 HTTP ${response.statusCode}：${text.slice(0, 200)}`));
        try { resolve(JSON.parse(text)); } catch { reject(new Error('AI服务返回非 JSON 数据')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('AI解释请求超时')));
    req.on('error', reject);
    req.end(payload);
  });
}

function marketSnapshotId({tradeDate = '', observedAt = Date.now(), universe = 0, source = '', contentSignature = '', configVersion = RECOMMENDATION_MODEL_VERSION} = {}) {
  const timestamp = new Date(observedAt).toISOString().replace(/[-:.TZ]/g, '').slice(0, 17);
  const identity = JSON.stringify({tradeDate, observedAt:new Date(observedAt).toISOString(), universe:Number(universe) || 0,
    source:String(source || 'mixed'), contentSignature:String(contentSignature || ''), configVersion:String(configVersion || '')});
  const digest = crypto.createHash('sha256').update(identity).digest('hex').slice(0, 12);
  return `${tradeDate || 'unknown'}-${timestamp}-${Number(universe) || 0}-${digest}`;
}

function shiftDate(isoDate, { days = 0, months = 0 } = {}) {
  const normalized = dateOnly(isoDate);
  if (!normalized) return '';
  const [year, month, day] = normalized.split('-').map(Number);
  if (months) {
    const targetMonth = month - 1 + months;
    const targetYear = year + Math.floor(targetMonth / 12);
    const normalizedMonth = ((targetMonth % 12) + 12) % 12;
    const lastDay = new Date(Date.UTC(targetYear, normalizedMonth + 1, 0)).getUTCDate();
    const date = new Date(Date.UTC(targetYear, normalizedMonth, Math.min(day, lastDay)));
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  }
  const date = new Date(`${normalized}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function parseReductionPlanWindow(content, noticeDate) {
  const text = String(content || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const markerIndex = Math.max(text.indexOf('减持期间'), text.indexOf('减持期限'));
  const scope = markerIndex >= 0 ? text.slice(markerIndex, markerIndex + 500) : text;
  const range = scope.match(/(\d{4})\s*[年\/-]\s*(\d{1,2})\s*[月\/-]\s*(\d{1,2})\s*日?\s*(?:至|—|–|-|~|～)\s*(?:(\d{4})\s*[年\/-]\s*)?(\d{1,2})\s*[月\/-]\s*(\d{1,2})\s*日?/);
  if (range) {
    const startDate = dateOnly(`${range[1]}-${range[2]}-${range[3]}`);
    let endYear = Number(range[4] || range[1]);
    let endDate = dateOnly(`${endYear}-${range[5]}-${range[6]}`);
    if (startDate && endDate && endDate < startDate && !range[4]) {
      endYear += 1;
      endDate = dateOnly(`${endYear}-${range[5]}-${range[6]}`);
    }
    if (startDate && endDate) return { startDate, endDate, estimated: false };
  }
  const normalizedNoticeDate = dateOnly(noticeDate);
  const duration = scope.match(/(\d+)\s*个?月内/);
  if (!normalizedNoticeDate || !duration) return null;
  const tradingDays = Number((scope.match(/(\d+)\s*个交易日后/) || [])[1]) || 0;
  const startDate = shiftDate(normalizedNoticeDate, { days: Math.ceil(tradingDays * 7 / 5) });
  return { startDate, endDate: shiftDate(startDate, { months: Number(duration[1]) }), estimated: true };
}

function isReductionPlanAnnouncement(title) {
  const text = String(title || '');
  return /减持/.test(text) && /(预披露|计划|进展)/.test(text) && !/(期满|届满|完成|完毕|终止|结束|实施结果)/.test(text);
}

function buildFutureRiskProfile({ name, today = currentChinaDate(), unlockRows, reductionAnnouncements }) {
  const windowStart = dateOnly(today);
  const windowEnd = shiftDate(windowStart, { months: 6 });
  const stRisk = /ST|退/i.test(String(name || ''));
  const st = { status: stRisk ? 'risk' : 'clear', reason: stRisk ? '当前股票名称含ST或退市标记' : '当前无ST或退市标记' };

  const unlockEvents = Array.isArray(unlockRows) ? unlockRows.map(row => ({
    date: dateOnly(row.FREE_DATE || row.date),
    type: row.FREE_SHARES_TYPE || row.type || '限售股份',
    shares: Number(row.ABLE_FREE_SHARES ?? row.FREE_SHARES ?? row.shares) || 0
  })).filter(event => event.date >= windowStart && event.date <= windowEnd) : [];
  const unlock = {
    status: unlockRows == null ? 'unknown' : unlockEvents.length ? 'risk' : 'clear',
    events: unlockEvents
  };

  let unparsedPlans = 0;
  const reductionEvents = Array.isArray(reductionAnnouncements) ? reductionAnnouncements.filter(row => isReductionPlanAnnouncement(row.title)).map(row => {
    const window = parseReductionPlanWindow(row.content, row.noticeDate);
    if (!window) {
      unparsedPlans++;
      return null;
    }
    return { title: row.title, noticeDate: dateOnly(row.noticeDate), ...window };
  }).filter(event => event && event.endDate >= windowStart && event.startDate <= windowEnd) : [];
  const reduction = {
    status: reductionAnnouncements == null || unparsedPlans ? (reductionEvents.length ? 'risk' : 'unknown') : reductionEvents.length ? 'risk' : 'clear',
    events: reductionEvents,
    unparsedPlans
  };

  const statuses = [st.status, unlock.status, reduction.status];
  const status = statuses.includes('risk') ? 'risk' : statuses.includes('unknown') ? 'unknown' : 'clear';
  const risks = [];
  if (st.status === 'risk') risks.push(st.reason);
  if (reductionEvents.length) risks.push(`未来半年存在${reductionEvents.length}项减持计划`);
  if (unlockEvents.length) risks.push(`未来半年存在${unlockEvents.length}次限售解禁`);
  const unknowns = [];
  if (reduction.status === 'unknown') unknowns.push('减持计划');
  if (unlock.status === 'unknown') unknowns.push('限售解禁');
  const summary = status === 'risk' ? risks.join('；')
    : status === 'unknown' ? `${unknowns.join('、')}数据未确认`
      : '当前无ST标记，未来半年未发现减持计划或限售解禁';
  return { status, passed: status === 'clear', windowStart, windowEnd, st, reduction, unlock, summary };
}

async function fetchAnnouncementContent(artCode) {
  const buildUrl = page => `https://np-cnotice-stock.eastmoney.com/api/content/ann?art_code=${encodeURIComponent(artCode)}&client_source=web&page_index=${page}`;
  const first = await getJsonWithRetry(buildUrl(1), 1);
  const pageCount = Math.min(10, Math.max(1, Number(first?.data?.page_size) || 1));
  const contents = [first?.data?.notice_content || ''];
  if (pageCount > 1) {
    const pages = await settleWithConcurrency(Array.from({ length: pageCount - 1 }, (_value, index) => index + 2), 2,
      page => getJsonWithRetry(buildUrl(page), 0));
    pages.forEach(result => {
      if (result.status === 'fulfilled') contents.push(result.value?.data?.notice_content || '');
    });
  }
  return contents.join(' ');
}

async function fetchReductionPlans(code, today) {
  const beginTime = shiftDate(today, { months: -12 });
  const params = new URLSearchParams({
    sr: '-1', page_size: '100', page_index: '1', ann_type: 'A', client_source: 'web',
    stock_list: code, f_node: '7', s_node: '0', begin_time: beginTime, end_time: today
  });
  const json = await getJsonWithRetry(`https://np-anotice-stock.eastmoney.com/api/security/ann?${params}`, 1);
  const candidates = (json?.data?.list || []).filter(row => isReductionPlanAnnouncement(row.title));
  const details = await settleWithConcurrency(candidates, 2, row => fetchAnnouncementContent(row.art_code));
  return candidates.map((row, index) => ({
    title: row.title,
    noticeDate: row.notice_date,
    content: details[index]?.status === 'fulfilled' ? details[index].value : ''
  }));
}

async function fetchUnlocks(code, today) {
  const windowEnd = shiftDate(today, { months: 6 });
  const params = new URLSearchParams({
    reportName: 'RPT_LIFT_STAGE', columns: 'ALL', pageNumber: '1', pageSize: '100',
    sortColumns: 'FREE_DATE', sortTypes: '1',
    filter: `(SECURITY_CODE="${code}")(FREE_DATE>='${today}')(FREE_DATE<='${windowEnd}')`
  });
  const json = await getJsonWithRetry(`https://datacenter-web.eastmoney.com/api/data/v1/get?${params}`, 1);
  return dataCenterRows(json);
}

async function fetchFutureRiskProfile({ code, name, force = false }) {
  const cacheKey = String(code || '');
  const cached = force ? null : readTimedCache(stockRiskCache, cacheKey, 6 * 60 * 60 * 1000);
  if (cached) return { ...cached, cached: true };
  const today = currentChinaDate();
  if (/ST|退/i.test(String(name || ''))) {
    return writeTimedCache(stockRiskCache, cacheKey, {
      ...buildFutureRiskProfile({ name, today, unlockRows: [], reductionAnnouncements: [] }),
      errors: [],
      source: '当前证券名称'
    });
  }
  const [unlockResult, reductionResult] = await Promise.allSettled([
    fetchUnlocks(cacheKey, today),
    fetchReductionPlans(cacheKey, today)
  ]);
  const errors = [];
  if (unlockResult.status === 'rejected') errors.push(`限售解禁查询失败：${unlockResult.reason?.message || unlockResult.reason}`);
  if (reductionResult.status === 'rejected') errors.push(`减持计划查询失败：${reductionResult.reason?.message || reductionResult.reason}`);
  const profile = buildFutureRiskProfile({
    name,
    today,
    unlockRows: unlockResult.status === 'fulfilled' ? unlockResult.value : null,
    reductionAnnouncements: reductionResult.status === 'fulfilled' ? reductionResult.value : null
  });
  return writeTimedCache(stockRiskCache, cacheKey, {
    ...profile,
    errors,
    source: '东方财富公司公告 + 东方财富限售解禁'
  });
}

async function fetchEastmoneyPages(buildUrl, maxPages = 60) {
  const first = await getJsonWithRetry(buildUrl(1), 1);
  const firstRows = first?.data?.diff || [];
  const pageSize = Math.max(firstRows.length, 100);
  const total = Number(first?.data?.total) || firstRows.length;
  const pageCount = Math.min(maxPages, Math.max(1, Math.ceil(total / pageSize)));
  const rows = [...firstRows];
  const errors = [];

  for (let page = 2; page <= pageCount; page += 4) {
    const pages = Array.from({ length: Math.min(4, pageCount - page + 1) }, (_value, index) => page + index);
    const settled = await Promise.allSettled(pages.map(current => getJsonWithRetry(buildUrl(current), 0)));
    settled.forEach((result, index) => {
      if (result.status === 'fulfilled') rows.push(...(result.value?.data?.diff || []));
      else errors.push(`第${pages[index]}页：${result.reason?.message || result.reason}`);
    });
  }
  return { rows, total, pageCount, errors };
}

function marketPrefixOf(code) {
  const value = String(code || '');
  if (/^[56]/.test(value)) return 'sh';
  if (/^[489]/.test(value)) return 'bj';
  return 'sz';
}

function secidOf(code) {
  // 东方财富：1=沪市，0=深市/北交所常见。A股常用规则足够覆盖本工具股票池。
  if (/^[56]/.test(String(code))) return `1.${code}`;
  return `0.${code}`;
}

function finiteNumber(value) {
  if (value == null || !['number','string'].includes(typeof value)
    || typeof value === 'string' && !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizeQuoteRow(r) {
  return {
    code: String(r.f12 || r.f57 || ''),
    name: r.f14 || r.f58 || '',
    price: typeof r.f2 === 'number' ? r.f2 : null,
    changePct: typeof r.f3 === 'number' ? r.f3 : null,
    change: typeof r.f4 === 'number' ? r.f4 : null,
    volume: typeof r.f5 === 'number' ? r.f5 : null,
    amount: typeof r.f6 === 'number' ? r.f6 : null,
    high: typeof r.f15 === 'number' ? r.f15 : null,
    low: typeof r.f16 === 'number' ? r.f16 : null,
    open: typeof r.f17 === 'number' ? r.f17 : null,
    prevClose: typeof r.f18 === 'number' ? r.f18 : null,
    amplitude: typeof r.f7 === 'number' ? r.f7 : null,
    turnoverRate: typeof r.f8 === 'number' ? r.f8 : null,
    peRatio: typeof r.f9 === 'number' ? r.f9 : null,
    snapshotVolumeRatio: typeof r.f10 === 'number' ? r.f10 : null,
    pbRatio: typeof r.f23 === 'number' ? r.f23 : null,
    upperLimit: typeof r.f51 === 'number' ? r.f51 : null,
    lowerLimit: typeof r.f52 === 'number' ? r.f52 : null,
    totalMarketCap: typeof r.f20 === 'number' ? r.f20 : null,
    floatMarketCap: typeof r.f21 === 'number' ? r.f21 : null,
    mainNetInflow: typeof r.f62 === 'number' ? r.f62 : null,
    mainNetPct: typeof r.f184 === 'number' ? r.f184 : null,
    tradeDate:r.f124 > 0 ? chinaClockParts(r.f124 * 1000).date : '',
    quoteObservedAt:r.f124 > 0 ? new Date(r.f124 * 1000).toISOString() : '',
    fundFlowDate:r.f124 > 0 ? chinaClockParts(r.f124 * 1000).date : '',
    fundFlowObservedAt:r.f124 > 0 ? new Date(r.f124 * 1000).toISOString() : '',
    fundFlowSource:'东方财富实时资金',
    fundFlowStatus:r.f124 > 0 ? 'observed' : 'unknown',
    source: '东方财富实时行情',
    fetchedAt: new Date().toISOString()
  };
}

async function fetchQuoteRows(codes) {
  const fields = 'f12,f14,f2,f3,f4,f5,f6,f7,f8,f9,f10,f15,f16,f17,f18,f20,f21,f23,f51,f52,f62,f64,f65,f70,f71,f184,f57,f58,f124,f267,f268,f164,f165,f174,f175';
  const secids = codes.map(secidOf).join(',');
  const pathname = `/api/qt/ulist.np/get?fltt=2&fields=${fields}&secids=${encodeURIComponent(secids)}&_=${Date.now()}`;
  const { json } = await fetchEastmoneyHostPath(pathname, 3500);
  return eastmoneyListRows(json.data);
}

function normalizeEastmoneyFundFlow(data) {
  const sum = (a, b) => finiteNumber(a) !== null && finiteNumber(b) !== null ? Number(a) + Number(b) : null;
  return {
    mainInflow: sum(data.f64, data.f70),
    mainOutflow: sum(data.f65, data.f71),
    mainNetInflow: finiteNumber(data.f62),
    mainNetPct: finiteNumber(data.f184),
    ...capitalWindowFields(data),
    tradeDate: data.f124 > 0 ? chinaClockParts(Number(data.f124) * 1000).date : '',
    estimated: false
  };
}

async function fetchEastmoneySingleFundFlow(code) {
  const data = (await fetchQuoteRows([code])).find(row => row.f12 === code) || {};
  const mainNetInflow = finiteNumber(data.f62);
  const mainNetPct = finiteNumber(data.f184);
  if (mainNetInflow == null || mainNetPct == null) throw new Error('东方财富单股资金字段为空');
  return {
    ...normalizeEastmoneyFundFlow(data),
    source: '东方财富单股资金',
    tradeDate: data.f124 > 0 ? chinaClockParts(Number(data.f124) * 1000).date : '',
    estimated: false
  };
}

async function fetchSinaSingleFundFlow(code) {
  const symbol = `${marketPrefixOf(code)}${code}`;
  const url = `https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/MoneyFlow.ssl_qsfx_zjlrqs?page=1&num=1&sort=opendate&asc=0&daima=${symbol}`;
  const text = await getText(url, { Referer: 'https://finance.sina.com.cn/', Accept: '*/*' });
  const rows = parseKnownJsonp(text);
  if (!Array.isArray(rows)) throw new Error('新浪资金响应不是数组');
  const row = rows?.[0] || {};
  const summary = summarizeFundFlowRows([row], 1);
  if (!summary.available) throw new Error('新浪资金字段为空');
  return {
    mainInflow: summary.mainInflow,
    mainOutflow: summary.mainOutflow,
    mainNetInflow: summary.mainNetInflow,
    mainNetPct: summary.netRatio,
    source: '新浪日资金流向',
    tradeDate: String(row.opendate || ''),
    estimated: false
  };
}

async function archiveClosingFundFlow(code, result) {
  if (!isMainThread || result?.estimated || !result?.tradeDate || finiteNumber(result.mainNetInflow) === null) return;
  const provider = String(result.source || '').includes('新浪') ? 'sina-moneyflow' : 'eastmoney-realtime';
  const definitionId = provider === 'sina-moneyflow' ? 'sina-moneyflow-v1' : 'eastmoney-main-order-realtime-v1';
  const fetchedAt = result.fetchedAt || new Date().toISOString();
  const observation = resolveObservationPhase(result.tradeDate, Date.now(), {sourceObservedAt:fetchedAt});
  if (!['intraday','closed'].includes(observation.phase)) return;
  const record = normalizeFundFlowRecord({
    code,
    tradeDate:result.tradeDate,
    mainNetAmount:result.mainNetInflow,
    mainNetPct:result.mainNetPct,
    provider,
    definitionId,
    phase:observation.phase === 'closed' ? 'close-observed' : 'intraday',
    origin:'closing-snapshot',
    sourceObservedAt:fetchedAt,
    fetchedAt,
    firstObservedAt:fetchedAt,
    evidenceLocator:`${provider}:${code}:${result.tradeDate}:${observation.phase}`
  }, {amountUnit:'CNY', ratioUnit:'percent'});
  await getFundFlowHistoryStore().merge([record]);
}

function parseTencentDetailRows(text) {
  const body = (String(text || '').match(/=\[\d+,"([\s\S]*?)"\];?/) || [])[1] || '';
  return body.split('|').map(item => {
    const cols = item.split('/');
    return { amount: finiteNumber(cols[5]), direction: cols[6] };
  }).filter(item => item.amount != null && /^(B|S|M)$/.test(item.direction));
}

async function fetchTencentEstimatedFundFlow(code) {
  const symbol = `${marketPrefixOf(code)}${code}`;
  const headers = { Referer: 'https://gu.qq.com/' };
  const timeline = await getText(`https://stock.gtimg.cn/data/index.php?appn=detail&action=timeline&c=${symbol}&_=${Date.now()}`, headers);
  const timelineMatch = timeline.match(/=\[(\d{8}),"([\s\S]*?)"\];?/);
  if (!timelineMatch) throw new Error('腾讯逐笔时间轴为空');
  const pageCount = Math.min(120, timelineMatch[2].split('|').filter(Boolean).length);
  if (!pageCount) throw new Error('腾讯逐笔页数为空');
  const rows = [];
  const errors = [];
  for (let index = 0; index < pageCount; index += 10) {
    const group = await Promise.allSettled(Array.from({ length: Math.min(10, pageCount - index) }, (_value, offset) => {
      const page = index + offset;
      return getText(`https://stock.gtimg.cn/data/index.php?appn=detail&action=data&c=${symbol}&p=${page}&_=${Date.now()}`, headers);
    }));
    group.forEach((result, offset) => {
      if (result.status === 'fulfilled') rows.push(...parseTencentDetailRows(result.value));
      else errors.push(`page ${index + offset}: ${result.reason?.message || result.reason}`);
    });
  }
  if (!rows.length || errors.length > pageCount * .25) throw new Error(`腾讯逐笔数据不完整：${rows.length} 条，失败 ${errors.length} 页`);
  const mainThreshold = 200000;
  const mainInflow = rows.filter(row => row.amount >= mainThreshold && row.direction === 'B').reduce((sum, row) => sum + row.amount, 0);
  const mainOutflow = rows.filter(row => row.amount >= mainThreshold && row.direction === 'S').reduce((sum, row) => sum + row.amount, 0);
  const totalAmount = rows.reduce((sum, row) => sum + row.amount, 0);
  const mainNetInflow = mainInflow - mainOutflow;
  return {
    mainInflow,
    mainOutflow,
    mainNetInflow,
    mainNetPct: totalAmount ? mainNetInflow / totalAmount * 100 : 0,
    source: '腾讯逐笔成交汇总估算（主力口径≥20万元）',
    tradeDate: `${timelineMatch[1].slice(0, 4)}-${timelineMatch[1].slice(4, 6)}-${timelineMatch[1].slice(6, 8)}`,
    estimated: true,
    transactionCount: rows.length,
    pageCount
  };
}

async function fetchStockFundFlow({ code, force = false }) {
  const safeCode = String(code || '');
  if (!/^\d{6}$/.test(safeCode)) throw new Error('股票代码无效');
  const cached = force ? null : readTimedCache(stockFundFlowCache, safeCode, 2 * 60 * 1000);
  if (cached) return { ...cached, cached: true };
  const previous = stockFundFlowCache.get(safeCode)?.value;
  const errors = [];
  const primary = await Promise.allSettled([
    fetchEastmoneySingleFundFlow(safeCode),
    fetchSinaSingleFundFlow(safeCode)
  ]);
  for (const result of primary) {
    if (result.status === 'fulfilled' && finiteNumber(result.value.mainNetInflow) !== null) {
      await archiveClosingFundFlow(safeCode, result.value).catch(error => appendLogLine({
        type:'warn', action:'fund_flow_snapshot_write_failed', message:'当日资金快照保存失败',
        detail:{code:safeCode,source:result.value.source}, stack:error.stack || String(error)
      }));
      return writeTimedCache(stockFundFlowCache, safeCode, { ...result.value, errors });
    }
    errors.push(result.status === 'fulfilled' ? `${result.value.source}未提供主力流入/流出分项` : result.reason?.message || String(result.reason));
  }
  try {
    const fallback = await fetchTencentEstimatedFundFlow(safeCode);
    return writeTimedCache(stockFundFlowCache, safeCode, { ...fallback, errors });
  } catch (err) {
    errors.push(`腾讯逐笔资金失败：${err.message || err}`);
    if (previous) return { ...previous, cached: true, stale: true, errors };
    throw new Error(errors.join('；'));
  }
}

async function fetchSinaQuote(code) {
  const prefix = marketPrefixOf(code);
  const text = await getText(`https://hq.sinajs.cn/list=${prefix}${code}`, { Referer: 'https://finance.sina.com.cn/' }, 'gb18030');
  const body = text.split('"')[1] || '';
  const cols = body.split(',');
  const price = Number(cols[3]);
  const prevClose = Number(cols[2]);
  if (!Number.isFinite(price) || price <= 0) return null;
  const change = Number.isFinite(prevClose) ? price - prevClose : null;
  const changePct = Number.isFinite(change) && prevClose ? change / prevClose * 100 : null;
  return {
    code,
    name: '',
    price,
    changePct,
    change,
    volume: Number(cols[8]) || null,
    amount: Number(cols[9]) || null,
    high: Number(cols[4]) || null,
    low: Number(cols[5]) || null,
    open: Number(cols[1]) || null,
    prevClose: Number.isFinite(prevClose) ? prevClose : null,
    totalMarketCap: Number(cols[45]) ? Number(cols[45]) * 1e8 : null,
    floatMarketCap: Number(cols[44]) ? Number(cols[44]) * 1e8 : null,
    mainNetInflow: null,
    mainNetPct: null,
    source: '新浪实时行情',
    fetchedAt: new Date().toISOString()
  };
}

function normalizeTencentQuote(body) {
  const cols = body.split('~');
  const price = Number(cols[3]);
  const prevClose = Number(cols[4]);
  if (!Number.isFinite(price) || price <= 0) return null;
  const code = String(cols[2] || '');
  return {
    code,
    name: cleanStockName(cols[1]),
    price,
    changePct: finiteNumber(cols[32]),
    change: finiteNumber(cols[31]),
    volume: finiteNumber(cols[36]),
    amount: finiteNumber(cols[37]) == null ? null : Number(cols[37]) * 10000,
    high: finiteNumber(cols[33]),
    low: finiteNumber(cols[34]),
    open: finiteNumber(cols[5]),
    prevClose: Number.isFinite(prevClose) ? prevClose : null,
    amplitude: finiteNumber(cols[43]),
    turnoverRate: finiteNumber(cols[38]),
    peRatio: finiteNumber(cols[39]),
    snapshotVolumeRatio: finiteNumber(cols[49]),
    pbRatio: finiteNumber(cols[46]),
    upperLimit: finiteNumber(cols[47]),
    lowerLimit: finiteNumber(cols[48]),
    totalMarketCap: finiteNumber(cols[45]) == null ? null : Number(cols[45]) * 1e8,
    floatMarketCap: finiteNumber(cols[44]) == null ? null : Number(cols[44]) * 1e8,
    mainNetInflow: null,
    mainNetPct: null,
    source: '腾讯实时行情',
    fetchedAt: new Date().toISOString(),
    quoteObservedAt: tencentQuoteObservedAt(cols[30]),
    tradeDate: /^\d{8}/.test(String(cols[30] || '')) ? `${cols[30].slice(0, 4)}-${cols[30].slice(4, 6)}-${cols[30].slice(6, 8)}` : '',
    stale: false
  };
}

async function fetchTencentQuotes(codes) {
  const symbols = codes.map(code => `${marketPrefixOf(code)}${code}`).join(',');
  const text = await getText(`https://qt.gtimg.cn/q=${symbols}`, { Referer: 'https://gu.qq.com/' }, 'gb18030');
  return text.split(/\r?\n/).map(line => normalizeTencentQuote((line.match(/="([\s\S]*?)"/) || [])[1] || '')).filter(Boolean);
}

async function fetchTencentMarketIndices() {
  const text = await getTextWithRetry('https://qt.gtimg.cn/q=sh000001,sz399001,sz399006', { Referer: 'https://gu.qq.com/' }, 'gb18030', 2);
  return text.split(/\r?\n/).map(line => {
    const body = (line.match(/="([\s\S]*?)"/) || [])[1] || '';
    const cols = body.split('~');
    const price = finiteNumber(cols[3]);
    if (!cols[2] || price == null) return null;
    return {
      code: cols[2], name: cleanStockName(cols[1]), price,
      change: finiteNumber(cols[31]), changePct: finiteNumber(cols[32]),
      amount: finiteNumber(cols[37]) == null ? null : Number(cols[37]) * 10000,
      quoteObservedAt:tencentQuoteObservedAt(cols[30]),
      tradeDate:/^\d{8}/.test(String(cols[30] || '')) ? `${cols[30].slice(0,4)}-${cols[30].slice(4,6)}-${cols[30].slice(6,8)}` : ''
    };
  }).filter(Boolean);
}

const POLICY_BENCHMARK_INDICES = {
  shMain: { key: 'shMain', symbol: 'sh000002', secid: '1.000002', code: '000002', name: '上证A指', proxyCode: '000001', proxyName: '上证指数' },
  szMain: { key: 'szMain', symbol: 'sz399107', secid: '0.399107', code: '399107', name: '深证A指', proxyCode: '399001', proxyName: '深证成指' },
  chinext: { key: 'chinext', symbol: 'sz399102', secid: '0.399102', code: '399102', name: '创业板综', proxyCode: '399006', proxyName: '创业板指' },
  star: { key: 'star', symbol: 'sh000688', secid: '1.000688', code: '000688', name: '科创50', proxyCode: '399006', proxyName: '创业板指' },
  bse: { key: 'bse', symbol: 'bj899050', secid: '0.899050', code: '899050', name: '北证50', proxyCode: '000001', proxyName: '上证指数' }
};
const policyBenchmarkCache = { fetchedAt: 0, data: null };
let localReportIndexFallbackCache = { loadedAt: 0, dataRoot: '', data: null };
const localStockHistoryTailCache = new Map();

function readReportHeadIndices(filePath) {
  let fd = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(65536);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    if (!bytesRead) return [];
    const head = buf.toString('utf8', 0, bytesRead);
    const markerIdx = head.indexOf('"indices"');
    if (markerIdx < 0) return [];
    const arrStart = head.indexOf('[', markerIdx + 9);
    if (arrStart < 0) return [];
    let depth = 0;
    let inString = false;
    let escape = false;
    for (let i = arrStart; i < head.length; i++) {
      const ch = head[i];
      if (escape) { escape = false; continue; }
      if (inString) {
        if (ch === '\\') escape = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '[') depth++;
      else if (ch === ']') {
        depth--;
        if (depth === 0) {
          const parsed = JSON.parse(head.slice(arrStart, i + 1));
          return Array.isArray(parsed) ? parsed : [];
        }
      }
    }
    return [];
  } catch {
    return [];
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function loadLocalReportIndexFallback() {
  const root = dataRootPath();
  if (localReportIndexFallbackCache.data && localReportIndexFallbackCache.dataRoot === root && Date.now() - localReportIndexFallbackCache.loadedAt < 10 * 60 * 1000) {
    return localReportIndexFallbackCache.data;
  }
  const byCode = { '000001': {}, '399001': {}, '399006': {} };
  try {
    const repDir = path.join(root, 'data', 'reports');
    if (fs.existsSync(repDir)) {
      const dirs = fs.readdirSync(repDir).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().slice(-45);
      for (const d of dirs) {
        const dayDir = path.join(repDir, d);
        const files = fs.readdirSync(dayDir).filter(f => /^report-r\d+\.json$/.test(f)).sort();
        if (!files.length) continue;
        const indices = readReportHeadIndices(path.join(dayDir, files[files.length - 1]));
        for (const idx of indices) {
          const pct = finiteNumber(idx?.changePct);
          if (pct === null) continue;
          if (/000001|上证/.test(`${idx.code || ''}${idx.name || ''}`)) byCode['000001'][d] = pct;
          else if (/399001|深证/.test(`${idx.code || ''}${idx.name || ''}`)) byCode['399001'][d] = pct;
          else if (/399006|创业/.test(`${idx.code || ''}${idx.name || ''}`)) byCode['399006'][d] = pct;
        }
      }
    }
  } catch {}
  const data = {};
  for (const [key, meta] of Object.entries(POLICY_BENCHMARK_INDICES)) {
    data[key] = {
      key,
      code: meta.proxyCode,
      name: `${meta.proxyName}(代理)`,
      officialName: meta.name,
      isProxy: true,
      dailyChangePctByDate: { ...(byCode[meta.proxyCode] || {}) }
    };
  }
  localReportIndexFallbackCache = { loadedAt: Date.now(), dataRoot: root, data };
  return data;
}

function getCachedPolicyBenchmarkHistories() {
  if (policyBenchmarkCache.data && Date.now() - policyBenchmarkCache.fetchedAt < 6 * 3600 * 1000) {
    return policyBenchmarkCache.data;
  }
  const disk = readDiskCache('policy-benchmark-indices', 6 * 3600 * 1000);
  if (disk && typeof disk === 'object' && disk.shMain) {
    policyBenchmarkCache.data = disk;
    policyBenchmarkCache.fetchedAt = Date.now();
    return disk;
  }
  return loadLocalReportIndexFallback();
}

async function fetchPolicyBenchmarkIndexHistories(force = false) {
  if (!force && policyBenchmarkCache.data && Date.now() - policyBenchmarkCache.fetchedAt < 30 * 60 * 1000) {
    return policyBenchmarkCache.data;
  }
  if (!force) {
    const disk = readDiskCache('policy-benchmark-indices', 4 * 3600 * 1000);
    if (disk && typeof disk === 'object' && disk.shMain?.dailyChangePctByDate && Object.keys(disk.shMain.dailyChangePctByDate).length >= 20) {
      policyBenchmarkCache.data = disk;
      policyBenchmarkCache.fetchedAt = Date.now();
      return disk;
    }
  }
  const entries = Object.values(POLICY_BENCHMARK_INDICES);
  const fetched = await settleWithConcurrency(entries, 5, async meta => {
    const map = {};
    if (meta.secid) {
      try {
        const emJson = await getJsonWithRetry(
          `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${encodeURIComponent(meta.secid)}&fields1=f1,f2,f3&fields2=f51,f52,f53,f54,f55,f59&klt=101&fqt=0&lmt=50&end=20500101`,
          1
        );
        let prevClose = null;
        for (const line of (emJson?.data?.klines || [])) {
          const parts = String(line || '').split(',');
          const d = parts[0];
          const close = finiteNumber(parts[2]);
          const pctField = finiteNumber(parts[5]);
          const pct = pctField !== null ? pctField : (prevClose > 0 && close > 0 ? roundMetric((close / prevClose - 1) * 100, 3) : null);
          if (d && pct !== null) map[d] = pct;
          if (close > 0) prevClose = close;
        }
      } catch {}
    }
    if (Object.keys(map).length < 10) {
      const json = await getJsonWithRetry(`https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${meta.symbol},day,,,50,qfq&_=${Date.now()}`, 1);
      const data = json?.data?.[meta.symbol] || {};
      const rows = normalizeHistoryRows(data.qfqday || data.day || []);
      for (let i = 1; i < rows.length; i++) {
        const prevClose = finiteNumber(rows[i - 1]?.close);
        const close = finiteNumber(rows[i]?.close);
        if (prevClose > 0 && close > 0 && rows[i]?.date) {
          map[rows[i].date] = roundMetric((close / prevClose - 1) * 100, 3);
        }
      }
    }
    if (Object.keys(map).length < 10) throw new Error(`${meta.name}历史序列不足`);
    return {
      key: meta.key,
      code: meta.code,
      name: meta.name,
      officialName: meta.name,
      isProxy: false,
      dailyChangePctByDate: map
    };
  });
  const needsFallback = fetched.some(res => res?.status !== 'fulfilled' || !res.value);
  const fallback = needsFallback ? loadLocalReportIndexFallback() : {};
  const combined = {};
  entries.forEach((meta, idx) => {
    const res = fetched[idx];
    if (res?.status === 'fulfilled' && res.value) combined[meta.key] = res.value;
    else combined[meta.key] = fallback[meta.key];
  });
  policyBenchmarkCache.data = combined;
  policyBenchmarkCache.fetchedAt = Date.now();
  if (Object.values(combined).some(item => item && !item.isProxy)) {
    writeDiskCache('policy-benchmark-indices', combined);
  }
  return combined;
}

function readLocalRecentHistoryBars(code, maxBars = 36) {
  const clean = String(code || '').replace(/\D/g, '').slice(-6);
  if (!/^\d{6}$/.test(clean)) return null;
  const mem = readTimedCache(marketHistoryCache, clean, 10 * 60 * 1000);
  if (Array.isArray(mem) && mem.length >= 2) return mem.slice(-maxBars);
  const cachedTail = localStockHistoryTailCache.get(clean);
  if (cachedTail && Date.now() - cachedTail.loadedAt < 5 * 60 * 1000) {
    localStockHistoryTailCache.delete(clean);
    localStockHistoryTailCache.set(clean, cachedTail);
    return cachedTail.bars;
  }
  try {
    const fp = path.join(dataRootPath(), 'data', 'market-history', clean.slice(0, 2), `${clean}.json`);
    if (!fs.existsSync(fp)) return null;
    const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
    const bars = (Array.isArray(raw?.bars) ? raw.bars : Array.isArray(raw) ? raw : [])
      .filter(b => b && finiteNumber(b.close) > 0)
      .slice(-maxBars)
      .map(b => ({ date: String(b.date || '').slice(0, 10), close: Number(b.close) }));
    setBoundedCacheEntry(localStockHistoryTailCache, clean, { loadedAt: Date.now(), bars }, 6500);
    return bars;
  } catch {
    return null;
  }
}

const marketSectorIndices = [
  { code: '000928', name: '能源', representatives: ['601088', '600938', '601857'] },
  { code: '000929', name: '原材料', representatives: ['601899', '600019', '600111'] },
  { code: '000930', name: '工业', representatives: ['601668', '601766', '600031'] },
  { code: '000931', name: '可选消费', representatives: ['002594', '000333', '600104'] },
  { code: '000932', name: '主要消费', representatives: ['600519', '000858', '000895'] },
  { code: '000933', name: '医药卫生', representatives: ['600276', '300760', '000538'] },
  { code: '000934', name: '金融地产', representatives: ['601318', '600036', '000001'] },
  { code: '000935', name: '信息技术', representatives: ['002371', '688981', '002415'] },
  { code: '000936', name: '通信服务', representatives: ['600050', '300308', '000063'] },
  { code: '000937', name: '公用事业', representatives: ['600900', '600886', '003816'] }
];

let tencentMarketSymbols = null;

function allTencentMarketSymbols() {
  if (tencentMarketSymbols) return tencentMarketSymbols;
  const symbols = [];
  const addRange = (prefix, start, end) => {
    for (let code = start; code <= end; code++) symbols.push(`${prefix}${String(code).padStart(6, '0')}`);
  };
  addRange('sh', 600000, 605999);
  addRange('sh', 688000, 689999);
  addRange('sz', 1, 4999);
  addRange('sz', 300000, 301999);
  addRange('bj', 920000, 920999);
  tencentMarketSymbols = symbols;
  return symbols;
}

function marketDateString(date = new Date()) {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(date);
  const value = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${value.year}${value.month}${value.day}`;
}

function parseTencentMarketQuote(body) {
  const cols = String(body || '').split('~');
  const price = finiteNumber(cols[3]);
  const code = String(cols[2] || '');
  if (!/^\d{6}$/.test(code) || price == null || price <= 0 || !String(cols[61] || '').startsWith('GP')) return null;
  return {
    code,
    name: cleanStockName(cols[1]),
    price,
    changePct: finiteNumber(cols[32]),
    change: finiteNumber(cols[31]),
    open: finiteNumber(cols[5]),
    high: finiteNumber(cols[33]),
    low: finiteNumber(cols[34]),
    prevClose: finiteNumber(cols[4]),
    volume: finiteNumber(cols[36]),
    amount: finiteNumber(cols[37]) == null ? 0 : Number(cols[37]) * 10000,
    turnoverRate: finiteNumber(cols[38]),
    peRatio: finiteNumber(cols[39]),
    amplitude: finiteNumber(cols[43]),
    totalMarketCap: finiteNumber(cols[45]) == null ? null : Number(cols[45]) * 1e8,
    floatMarketCap: finiteNumber(cols[44]) == null ? null : Number(cols[44]) * 1e8,
    pbRatio: finiteNumber(cols[46]),
    snapshotVolumeRatio: finiteNumber(cols[49]),
    upperLimit: finiteNumber(cols[47]),
    lowerLimit: finiteNumber(cols[48]),
    tradeDate: /^\d{8}/.test(String(cols[30] || '')) ? `${cols[30].slice(0, 4)}-${cols[30].slice(4, 6)}-${cols[30].slice(6, 8)}` : '',
    quoteObservedAt: tencentQuoteObservedAt(cols[30])
  };
}

async function fetchTencentMarketBatch(symbols) {
  const url = `https://qt.gtimg.cn/q=${symbols.join(',')}`;
  let text;
  try {
    text = await getText(url, { Referer: 'https://gu.qq.com/' }, 'gb18030');
  } catch (firstError) {
    await sleep(250);
    try {
      text = await getText(url, { Referer: 'https://gu.qq.com/' }, 'gb18030');
    } catch (secondError) {
      throw new Error(`${firstError.message || firstError}; retry: ${secondError.message || secondError}`);
    }
  }
  return text.split(/\r?\n/)
    .map(line => parseTencentMarketQuote((line.match(/="([\s\S]*?)"/) || [])[1] || ''))
    .filter(Boolean);
}

function summarizeMarketSnapshot(quotes, {observedAt = Date.now(), expectedCount = quotes.length} = {}) {
  const dateCounts = new Map();
  for (const quote of quotes) if (quote.tradeDate) dateCounts.set(quote.tradeDate,(dateCounts.get(quote.tradeDate) || 0) + 1);
  const tradeDate = [...dateCounts.entries()].sort((a,b) => b[1] - a[1] || b[0].localeCompare(a[0]))[0]?.[0] || '';
  const validQuotes = quotes.filter(quote => quote.tradeDate === tradeDate);
  const invalidDateCount = quotes.length - validQuotes.length;
  const sourceObservedAt = latestQuoteObservedAt(validQuotes);
  const sessionPhase = resolveMarketSessionPhase(tradeDate, observedAt, {sourceObservedAt});
  const breadth = validQuotes.reduce((sum, quote) => {
    if ((quote.changePct || 0) > 0.005) sum.up++;
    else if ((quote.changePct || 0) < -0.005) sum.down++;
    else sum.flat++;
    if (finiteNumber(quote.amount) > 0) sum.normalTrading++;
    if (quote.changePct >= 5) sum.up5++;
    if (quote.changePct <= -5) sum.down5++;
    if (quote.changePct <= -10) sum.down10++;
    return sum;
  }, {up:0,down:0,flat:0,normalTrading:0,up5:0,down5:0,down10:0,sampleCount:validQuotes.length});
  const atLimit = (quote, limit, direction) => limit > 0 && Math.abs(quote.price - limit) < 0.005 && direction * (quote.changePct || 0) > 4.5;
  const touchedUpper = quote => quote.upperLimit > 0 && finiteNumber(quote.high) !== null && quote.high >= quote.upperLimit - 0.005
    && ((quote.prevClose > 0 ? (quote.high / quote.prevClose - 1) * 100 : (quote.changePct || 0)) > 4.5);
  const byAmount = (a,b) => (b.amount || 0) - (a.amount || 0);
  const upStocks = validQuotes.filter(quote => atLimit(quote,quote.upperLimit,1)).sort(byAmount);
  const downStocks = validQuotes.filter(quote => atLimit(quote,quote.lowerLimit,-1)).sort(byAmount);
  const confirmedSession = sessionPhase.continuous || sessionPhase.phase === 'closed';
  const touchedUpStocks = confirmedSession ? validQuotes.filter(touchedUpper) : [];
  const openedUpCount = confirmedSession ? touchedUpStocks.filter(quote => !atLimit(quote,quote.upperLimit,1)).length : null;
  const openedLimitRate = confirmedSession && touchedUpStocks.length >= 3
    ? roundMetric(openedUpCount / touchedUpStocks.length * 100, 1) : null;
  const byMarket = {};
  const marketOf = code => /^(300|301)/.test(code) ? '创业板' : /^68[89]/.test(code) ? '科创板' : /^(8|9|4)/.test(code) ? '北交所' : '主板';
  for (const quote of validQuotes) {
    const row = byMarket[marketOf(quote.code)] ||= {sampleCount:0,upCount:0,downCount:0,up5:0,down5:0,down10:0};
    row.sampleCount++;
    if (confirmedSession && atLimit(quote,quote.upperLimit,1)) row.upCount++;
    if (confirmedSession && atLimit(quote,quote.lowerLimit,-1)) row.downCount++;
    if (quote.changePct >= 5) row.up5++;
    if (quote.changePct <= -5) row.down5++;
    if (quote.changePct <= -10) row.down10++;
  }
  const amounts = validQuotes.map(quote => finiteNumber(quote.amount)).filter(value => value !== null);
  const coverageRatio = expectedCount > 0 ? validQuotes.length / expectedCount : 0;
  const coverage = {validCount:validQuotes.length,invalidDateCount,expectedCount,
    ratio:Number(coverageRatio.toFixed(4)),status:invalidDateCount || coverageRatio < .9 ? 'partial' : 'fresh'};
  const auction = sessionPhase.auction;
  return {tradeDate,quotes:validQuotes,breadth,sessionPhase,coverage,
    turnover:amounts.length ? amounts.reduce((sum,value) => sum + value,0) : null,
    activeStocks:[...validQuotes].sort(byAmount).slice(0,8),
    limits:{date:tradeDate.replaceAll('-',''),upCount:confirmedSession ? upStocks.length : null,
      downCount:confirmedSession ? downStocks.length : null,
      touchedUpCount:confirmedSession ? touchedUpStocks.length : null,
      openedUpCount,
      openedLimitRate,
      auctionUpCount:auction ? upStocks.length : null,auctionDownCount:auction ? downStocks.length : null,
      byMarket,upCodes:confirmedSession ? upStocks.map(row=>row.code) : [],
      downCodes:confirmedSession ? downStocks.map(row=>row.code) : [],
      ladderStatus:'partial',observedOpeningCountLowerBound:openedUpCount,
      upStocks:(confirmedSession || auction) ? upStocks.slice(0,8) : [],
      downStocks:(confirmedSession || auction) ? downStocks.slice(0,8) : [],observationOnly:true,
      observationReason:auction ? '当前为集合竞价，触及涨跌停仅作竞价观察，不计入连续交易涨跌停和入场许可。'
        : '涨停和跌停仅用于情绪与梯队观察；现有快照不含首封时间和连续板数，不生成买入许可。',
      dataCoverage:{universe:validQuotes.length,scope:'腾讯全市场行情快照',observedAt:new Date(observedAt).toISOString(),...coverage}}
  };
}

async function fetchTencentMarketSnapshot() {
  const symbols = allTencentMarketSymbols();
  const batches = [];
  for (let index = 0; index < symbols.length; index += 800) batches.push(symbols.slice(index, index + 800));
  const quotes = [];
  const errors = [];
  const batchResults = await settleWithConcurrency(batches, 4, fetchTencentMarketBatch);
  batchResults.forEach((result, index) => {
      if (result.status === 'fulfilled') quotes.push(...result.value);
      else errors.push(`batch ${index + 1}: ${result.reason?.message || result.reason}`);
  });
  if (quotes.length < 1000) throw new Error(`腾讯全市场行情仅返回 ${quotes.length} 只股票${errors.length ? `；${errors.join('；')}` : ''}`);
  if (Date.now() - marketDirectorySavedAt > 6 * 60 * 60 * 1000) {
    writeDiskCache('tencent-stock-directory', quotes.map(({ code, name }) => ({ code, name, securityType: 'A股' })));
    marketDirectorySavedAt = Date.now();
  }
  return {...summarizeMarketSnapshot(quotes,{expectedCount:quotes.length + errors.length * 800}),errors};
}

async function fetchTencentMarketSectors(marketQuotes, capitalRows = []) {
  const symbols = marketSectorIndices.map(item => `sh${item.code}`);
  const text = await getText(`https://qt.gtimg.cn/q=${symbols.join(',')}`, { Referer: 'https://gu.qq.com/' }, 'gb18030');
  const quoteByCode = new Map((marketQuotes || []).map(item => [item.code, item]));
  const rowsByCode = new Map(text.split(/\r?\n/).map(line => {
    const cols = ((line.match(/="([\s\S]*?)"/) || [])[1] || '').split('~');
    return [String(cols[2] || ''), cols];
  }));
  const rows = marketSectorIndices.map(sector => {
    const cols = rowsByCode.get(sector.code) || [];
    const representatives = sector.representatives.map(code => quoteByCode.get(code)).filter(Boolean).sort((a, b) => (b.changePct || 0) - (a.changePct || 0));
    return {
      code: sector.code,
      name: sector.name,
      changePct: finiteNumber(cols[32]),
      amount: finiteNumber(cols[37]) == null ? null : Number(cols[37]) * 10000,
      leader: representatives[0]?.name || '',
      representatives: representatives.slice(0, 3).map(item => item.name)
    };
  }).filter(row => row.changePct != null);
  if (rows.length < 8) throw new Error(`腾讯行业指数仅返回 ${rows.length} 个板块`);
  const broadResult = {
    sectors: [...rows].sort((a, b) => b.changePct - a.changePct),
    weakSectors: [...rows].sort((a, b) => a.changePct - b.changePct).slice(0, 4),
    fundSectors: rows.filter(row => row.amount != null).sort((a, b) => b.amount - a.amount)
  };
  const cachedDirectory = readDiskCache('stock-directory') || [];
  let directory = cachedDirectory;
  try {
    const liveDirectory = await fetchStockDirectory();
    if (liveDirectory.length) directory = liveDirectory;
  } catch {}
  const directoryByCode = new Map(directory.map(item => [String(item.code || ''), item]));
  const rotation = buildIndustryRotationFromQuotes(marketQuotes, directoryByCode);
  if (rotation.sectors.length < 8) return broadResult;
  const merged = mergeSectorCapitalRows(rotation, capitalRows, marketQuotes);
  return { ...merged, broadSectors:broadResult.sectors };
}

function extractModuleLeaders(stocks = [], memberCapital = null) {
  const valid = (stocks || []).filter(item => item?.code && finiteNumber(item.price) > 0);
  if (!valid.length) return { momentumLeader: null, capacityLeader: null, capitalLeader: null };
  const isAtUpper = item => Number(item.upperLimit) > 0 && Math.abs(Number(item.price) - Number(item.upperLimit)) < 0.005 && Number(item.changePct || 0) > 4;
  const byMomentum = [...valid].filter(item => finiteNumber(item.changePct) !== null)
    .sort((a, b) => Number(isAtUpper(b)) - Number(isAtUpper(a))
      || Number(b.changePct) - Number(a.changePct)
      || Number(b.amount || 0) - Number(a.amount || 0));
  const byAmount = [...valid].filter(item => finiteNumber(item.amount) !== null)
    .sort((a, b) => Number(b.amount) - Number(a.amount) || Number(b.changePct || 0) - Number(a.changePct || 0));
  const momentumTop = byMomentum[0] && Number(byMomentum[0].changePct) > 0 ? byMomentum[0] : null;
  const capacityTop = byAmount.slice(0, 3).find(item => Number(item.changePct || 0) >= -0.5) || byAmount[0] || null;
  const compact = item => item ? {
    code: String(item.code).slice(-6),
    name: item.name || '',
    changePct: finiteNumber(item.changePct),
    amount: finiteNumber(item.amount),
    atLimit: isAtUpper(item)
  } : null;
  const capitalLeader = memberCapital?.topCode && Number(memberCapital.topPositiveInflow) > 0
    ? { code: String(memberCapital.topCode).slice(-6), name: memberCapital.topName || '', mainNetInflow: finiteNumber(memberCapital.topPositiveInflow) }
    : null;
  return {
    momentumLeader: compact(momentumTop),
    capacityLeader: compact(capacityTop),
    capitalLeader
  };
}

function buildIndustryRotationFromQuotes(marketQuotes, directoryByCode = null) {
  const groups = new Map();
  (marketQuotes || []).forEach(quote => {
    const industry = resolveRecommendationIndustry(quote, directoryByCode);
    if (industry === '行业待确认') return;
    if (!groups.has(industry)) groups.set(industry, []);
    groups.get(industry).push(quote);
  });
  const baseRows = [...groups.entries()].filter(([, stocks]) => stocks.length >= 5).map(([name, stocks]) => {
    const changes = stocks.map(item => finiteNumber(item.changePct)).filter(value => value !== null);
    const amounts = stocks.map(item => finiteNumber(item.amount)).filter(value => value !== null);
    const amount = stocks.reduce((sum, item) => sum + Math.max(0, Number(item.amount) || 0), 0);
    const amountPerStock = stocks.length ? amount / stocks.length : 0;
    const upRatio = changes.length ? changes.filter(value => value > 0).length / changes.length : .5;
    const averageChangePct = changes.length ? average(changes) : 0;
    const leaders = stocks.filter(item => finiteNumber(item.changePct) !== null)
      .sort((a, b) => Number(b.changePct) - Number(a.changePct) || Number(b.amount || 0) - Number(a.amount || 0));
    const moduleLeaders = extractModuleLeaders(stocks);
    return { name, count: stocks.length, changes, amounts, changePct: averageChangePct, averageChangePct, upRatio, amount, amountPerStock, leader: leaders[0]?.name || '', representatives: leaders.slice(0, 3).map(item => item.name), moduleLeaders };
  });
  const liquidityValues = baseRows.map(item => item.amountPerStock);
  const sectors = baseRows.map(item => {
    const liquidityScore = percentileScore(liquidityValues, item.amountPerStock);
    const rotationScore = clampRecommendationScore(35 + item.averageChangePct * 8 + (item.upRatio - .5) * 45 + liquidityScore * .2);
    const rotationState = rotationScore >= 72 ? '资金升温' : rotationScore >= 58 ? '轮动活跃' : rotationScore <= 38 ? '资金退潮' : '轮动中性';
    return { ...item, liquidityScore, rotationScore, rotationState, source: '全市场行业涨幅、上涨广度与成交活跃度' };
  });
  return {
    sectors: [...sectors].sort((a, b) => b.rotationScore - a.rotationScore || b.changePct - a.changePct),
    weakSectors: [...sectors].sort((a, b) => a.rotationScore - b.rotationScore || a.changePct - b.changePct).slice(0, 6),
    fundSectors: [...sectors].sort((a, b) => b.rotationScore - a.rotationScore || b.amountPerStock - a.amountPerStock)
  };
}

function normalizeSectorCapitalName(value) {
  return cleanStockName(value).replace(/[ⅠⅡⅢⅣⅤ]+$/u, '').replace(/[一二三四五]级$/u, '').trim();
}

function capitalWindowFields(row) {
  // Eastmoney's official 3/5/10-day capital table reports amounts in yuan.
  return {mainNet3:finiteNumber(row.f267), mainNetPct3:finiteNumber(row.f268),
    mainNet5:finiteNumber(row.f164), mainNetPct5:finiteNumber(row.f165),
    mainNet10:finiteNumber(row.f174), mainNetPct10:finiteNumber(row.f175)};
}

function isSectorRotationTheme(row) {
  if (row.boardType !== 'concept') return true;
  const name = normalizeSectorCapitalName(row.name);
  return !/^(融资融券|沪股通|深股通|机构重仓|基金重仓|基金增仓|社保重仓|QFII重仓|证金持股|转债标的|行业龙头|科技风格|百元股|ST股|AB股|AH股|B股|沪深300|HS300|中证500|上证50|上证180|上证380|创业成份|创业板综|深成500|深证100R|MSCI中国|富时罗素)$/.test(name)
    && !/^\d{4}(?:[一二三四]季报|中报|年报)/.test(name)
    && !/^(?:昨日|最近|近期|百日|历史)(?:涨停|连板|触板|首板|炸板|高换手|高振幅|多板|打二板|新高)/.test(name)
    && !/^(?:微盘|小盘|中盘|大盘)(?:股|精选|成长|价值)$/.test(name);
}

function assessSectorCapitalTrend(row) {
  const windowComparable = row.windowContract?.comparable !== false;
  const net = finiteNumber(row.mainNetInflow), net3 = windowComparable ? finiteNumber(row.mainNet3) : null;
  const net5 = windowComparable ? finiteNumber(row.mainNet5) : null, net10 = windowComparable ? finiteNumber(row.mainNet10) : null;
  const valid = hasDirectSectorFlow(row);
  const available = valid && (net5 !== null || net10 !== null);
  // Rolling windows overlap; subtraction isolates the earlier days.
  const prior4Net = net5 !== null && net !== null ? net5 - net : null;
  const prior5Net = net10 !== null && net5 !== null ? net10 - net5 : null;
  const prior2Net = net3 !== null && net !== null ? net3 - net : null;
  const recentOutflow = valid && net3 !== null && net3 < 0 && finiteNumber(row.mainNetPct3) !== null && row.mainNetPct3 <= -3;
  const reversed = valid && net < 0 && prior2Net > 0;
  const weakening = (valid && net < 0 && Number(row.mainNetPct) <= -3) || recentOutflow;
  const decelerating = valid && net > 0 && prior2Net > 0 && net * 1.5 < prior2Net / 2;
  const confirmed = available && !weakening && net > 0 && net5 > 0 && prior4Net > 0 && prior5Net > 0 && (prior2Net === null || prior2Net > 0);
  const recovering = available && !weakening && net > 0 && prior4Net > 0 && prior5Net !== null && prior5Net <= 0 && (prior2Net === null || prior2Net > 0);
  const phase = !valid ? '资金时效待核验' : reversed ? '前两日合计流入，当日转出' : !available ? '单日资金待确认'
    : recentOutflow ? '近期资金转出'
    : net <= 0 ? net5 > 0 ? '流入后退潮' : '资金持续偏弱'
      : confirmed ? '持续流入' : recovering ? '阶段回流待确认' : '当日转入待确认';
  const amount = value => value === null ? '未提供' : `${value < 0 ? '-' : '+'}${formatCapitalAmount(value)}`;
  const scoreAdjustment = !valid ? 0 : weakening ? -12 : confirmed ? 6 : available && net > 0 ? -3 : 0;
  return {available, confirmed, recovering, weakening, reversed, decelerating, phase,windowComparable,
    researchPhase:decelerating ? '资金流入放缓' : phase, prior2Net, prior4Net, prior5Net,
    scoreAdjustment,researchScoreAdjustment:decelerating ? -6 : scoreAdjustment,
    summary:`${phase}；真实主力净额当日${amount(net)}、3日${amount(net3)}、5日${amount(net5)}、10日${amount(net10)}；前5日${amount(prior5Net)}、近5日剔除当日${amount(prior4Net)}（滚动窗口不相加，不代表连续每日流入）`};
}

function classifySectorRotationPhase(row) {
  const trend = assessSectorCapitalTrend(row || {});
  const breadth = finiteNumber(row?.participation?.breadthScore);
  const concentration = finiteNumber(row?.participation?.topAmountShare);
  const crowded = Number(row?.changePct) >= 5 || Number(row?.mainNetPct) >= 8;
  const concentrated = Boolean(row?.participation?.divergent || row?.participation?.capitalConcentrated)
    || concentration !== null && concentration >= .45;
  const phase = trend.weakening ? '退潮'
    : trend.confirmed && crowded && breadth !== null && breadth >= 65 ? '拥挤加速'
      : trend.confirmed && concentrated ? '龙头集中'
        : trend.confirmed && breadth !== null && breadth >= 60 ? '扩散确认'
          : trend.recovering ? '试探回流'
              : hasDirectSectorFlow(row) && Number(row.mainNetInflow) > 0 ? '单日试探'
              : '轮动待确认';
  const researchPhase = row?.rotationIntraday?.retreating ? '退潮'
    : trend.decelerating && (crowded || concentrated) ? '拥挤分歧'
      : trend.decelerating ? '观察回流' : phase;
  const sampleSize = Number(row?.count || row?.participation?.memberCount || 0);
  const sampleLimited = sampleSize > 0 && sampleSize < 10;
  const confidence = !row || row.capitalStale || row.capitalEstimated || sampleLimited ? '低'
    : trend.available && breadth !== null ? '高' : '中等';
  return {
    phase,
    researchPhase,
    confidence,
    crowded,
    concentrated,
    sampleSize, sampleLimited,
    summary:`${phase}；资金${trend.phase}${breadth === null ? '，成分广度未取得' : `，广度评分${Math.round(breadth)}`}${concentration === null ? '' : `，最大单股成交占比${(concentration * 100).toFixed(0)}%`}${row?.participation?.capitalConcentrated ? '，板块净流入由少数个股主导' : ''}${sampleLimited ? `，仅${sampleSize}只成分，按小样本降置信度` : ''}`
  };
}

function eastmoneyListRows(data) {
  const rows = data?.diff;
  if (!rows || typeof rows !== 'object') return [];
  return (Array.isArray(rows) ? rows : Object.values(rows)).filter(row => row && typeof row === 'object');
}

function normalizeSectorCapitalRows(rows, boardType, host, fetchedAt = new Date().toISOString()) {
  const typeLabel = boardType === 'concept' ? '概念' : '行业';
  return (rows || []).map(row => {
    const timestamp = finiteNumber(row.f124);
    const observedAt = timestamp > 0 && timestamp < 1e11 ? new Date(timestamp * 1000).toISOString() : '';
    return {
    code:String(row.f12 || ''),
    name:normalizeSectorCapitalName(row.f14),
    originalName:String(row.f14 || '').trim(),
    boardType,
    price:finiteNumber(row.f2),
    changePct:finiteNumber(row.f3),
    totalMarketCap:finiteNumber(row.f20),
    mainNetInflow:finiteNumber(row.f62),
    mainNetPct:finiteNumber(row.f184),
    ...capitalWindowFields(row),
    capitalTradeDate:observedAt ? chinaClockParts(Date.parse(observedAt)).date : '',
    capitalObservedAt:observedAt,
    windowContract:{comparable:Boolean(observedAt),currency:'CNY',unit:'yuan',
      provider:'eastmoney',boardType,observedAt,overlapping:true},
    source:`东方财富${typeLabel}板块主力资金（${new URL(host).hostname}）`,
    fetchedAt
  }; }).filter(item => /^BK\d{4}$/.test(item.code) && item.name && item.mainNetInflow !== null)
    .sort((a, b) => Number(b.mainNetInflow) - Number(a.mainNetInflow))
    .map((item, index) => ({ ...item, capitalRank:index + 1 }));
}

async function fetchEastmoneyHostPath(pathname, timeout = 12000) {
  const errors = [];
  const hosts = ['https://push2.eastmoney.com', 'https://82.push2.eastmoney.com'];
  const routes = [...hosts.map(host => ({host, path:`/webguest${pathname}`})), ...hosts.map(host => ({host, path:pathname}))];
  for (const {host, path} of routes) {
    try {
      const json = JSON.parse(await requestText(`${host}${path}`, timeout));
      if (json?.rc !== 0 || !json.data || !json.data.diff) throw new Error('板块接口业务错误或缺少列表数据');
      return { json, host, errors };
    } catch (err) {
      errors.push(`${new URL(host).hostname}${path.split('?')[0]}: ${err.message || err}`);
    }
  }
  throw new Error(errors.join('；') || '东方财富板块接口不可用');
}

async function fetchEastmoneyListPages(params, timeout, fetchPage = fetchEastmoneyHostPath) {
  const query = new URLSearchParams(params);
  query.set('pn', '1');
  query.set('pz', '100');
  // Quotes move between requests; paginate by immutable code, then rank locally.
  query.set('fid', 'f12');
  const first = await fetchPage(`/api/qt/clist/get?${query}`, timeout);
  const rows = eastmoneyListRows(first.json?.data);
  const total = finiteNumber(first.json?.data?.total);
  if (total === null || total < 0 || total > 10000) throw new Error('板块列表总数无效');
  const pages = Math.ceil(total / 100);
  const results = await settleWithConcurrency(Array.from({length:Math.max(0, pages - 1)}, (_, i) => i + 2), 3, async page => {
    const next = new URLSearchParams(query);
    next.set('pn', String(page));
    return fetchPage(`/api/qt/clist/get?${next}`, timeout);
  });
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason;
    rows.push(...eastmoneyListRows(result.value.json?.data));
    first.errors.push(...result.value.errors);
  }
  const unique = [...new Map(rows.filter(row => row.f12).map(row => [String(row.f12), row])).values()];
  if (unique.length < total) throw new Error(`板块列表不完整：${unique.length}/${total}`);
  return {...first, rows:unique};
}

async function fetchSectorCapitalRank(boardType, sortField) {
  const boardFilter = boardType === 'concept' ? 'm:90+t:3' : 'm:90+t:2';
  const params = new URLSearchParams({
    pn:'1', pz:'100', po:'1', np:'1', fltt:'2', invt:'2', fid:sortField,
    fs:boardFilter, fields:'f12,f14,f2,f3,f20,f62,f184,f267,f268,f164,f165,f174,f175,f124', _:String(Date.now())
  });
  const response = await fetchEastmoneyListPages(params, 3500);
  const rows = normalizeSectorCapitalRows(response.rows, boardType, response.host);
  if (!rows.length) throw new Error(`东方财富${boardType === 'concept' ? '概念' : '行业'}板块资金返回为空`);
  return { rows, host:response.host, warnings:response.errors };
}

async function fetchSectorCapitalFlow(force = false, priorityNames = []) {
  if (!force && sectorCapitalCache && Date.now() - sectorCapitalCache.savedAt < 60 * 1000) {
    return { ...sectorCapitalCache.value, cached:true };
  }
  const previous = readDiskCache('sector-capital', SECTOR_CAPITAL_FALLBACK_MAX_AGE_MS);
  const requests = await Promise.allSettled([
    fetchSectorCapitalRank('industry', 'f62'),
    fetchSectorCapitalRank('concept', 'f62')
  ]);
  const warnings = [];
  const byCode = new Map();
  const hosts = new Set();
  requests.forEach(result => {
    if (result.status === 'rejected') {
      warnings.push(result.reason?.message || String(result.reason));
      return;
    }
    hosts.add(new URL(result.value.host).hostname);
    warnings.push(...result.value.warnings);
    result.value.rows.forEach(row => {
      const current = byCode.get(row.code) || {};
      byCode.set(row.code, { ...current, ...row, capitalRank:Math.min(Number(current.capitalRank || Infinity), Number(row.capitalRank || Infinity)) });
    });
  });
  if (!byCode.size) {
    if (previous?.rows?.length) {
      const fallback = { ...previous, rows:previous.rows.map(row => ({...row, capitalStale:true})), cached:true, stale:true, warnings:[...(previous.warnings || []), ...warnings] };
      sectorCapitalCache = { savedAt:Date.now(), value:fallback };
      return fallback;
    }
    throw new Error(warnings.join('；') || '板块主力资金接口未返回数据');
  }
  const rows = [...byCode.values()];
  const rankByType = type => rows.filter(item => item.boardType === type).sort((a, b) => Number(b.mainNetInflow) - Number(a.mainNetInflow));
  const closeClock=chinaClockParts();
  if(closeClock.hour>=15 && isTradingDay(closeClock.date)===true){
    const key='sector-close-'+closeClock.date;
    const archive=require('./lib/sector-close').collectSectorClose(rows,closeClock.date,readDiskCache(key) || {});
    if(archive) writeDiskCache(key,archive);
  }
  for (const type of ['industry', 'concept']) rankByType(type).forEach((item, index) => { item.capitalRank = index + 1; });
  const memberBoards = selectSectorMemberBoards(rows,20,{priorityNames});
  const memberResults = await settleWithConcurrency(memberBoards, 5, board => fetchSectorBoardMemberCodes(board, force));
  memberResults.forEach((result, index) => {
    const board = memberBoards[index];
    if (result.status === 'fulfilled') {
      board.memberCodes = result.value.codes;
      board.memberCapital = result.value.capital;
    }
    else warnings.push(`${board.name}成分获取失败：${result.reason?.message || result.reason}`);
  });
  const value = {
    rows,
    direct:true,
    source:`东方财富行业/概念板块主力资金（${[...hosts].join(' + ')}）`,
    fetchedAt:new Date().toISOString(),
    warnings:[...new Set(warnings)]
  };
  sectorCapitalCache = { savedAt:Date.now(), value };
  writeDiskCache('sector-capital', value);
  appendLogLine({
    type:warnings.length ? 'warn' : 'info', message:'板块主力资金加载完成', action:'sector_capital_loaded',
    detail:{ rows:rows.length, memberBoards:memberBoards.filter(item => item.memberCodes?.length).map(item=>({code:item.code,name:item.name,type:item.boardType,count:item.memberCodes.length})), hosts:[...hosts], warnings }
  });
  return value;
}

function selectSectorMemberBoards(rows, limit = 20, options = {}) {
  const themes = (rows || []).filter(isSectorRotationTheme);
  const priorityNames = new Set((options.priorityNames || []).map(normalizeSectorCapitalName));
  themes.forEach(row => { row.memberCoverageStatus = 'budget-not-covered'; delete row.memberSelectionQueue; });
  const current = themes.filter(row => !row.capitalStale);
  const amount = current.filter(row => Number(row.mainNetInflow) > 0)
    .sort((a,b)=>Number(b.mainNetInflow)-Number(a.mainNetInflow));
  const quality = current.filter(row => !assessSectorCapitalTrend(row).weakening && Number(row.mainNetPct) > 0)
    .sort((a,b)=>Number(b.mainNetPct)-Number(a.mainNetPct)
      || assessSectorCapitalTrend(b).scoreAdjustment-assessSectorCapitalTrend(a).scoreAdjustment
      || Number(b.mainNetInflow)-Number(a.mainNetInflow));
  const priority = themes.filter(row => row.userExposure || row.catalystEvidence?.evidenceStatus === 'verified'
    || priorityNames.has(normalizeSectorCapitalName(row.name)));
  const budgets = limit === 20 ? [10,6,4] : [Math.ceil(limit*.5),Math.ceil(limit*.3),Math.max(0,limit-Math.ceil(limit*.5)-Math.ceil(limit*.3))];
  const selected = [], identities = new Set(), names = new Set();
  const take = (source,count,queueName) => {
    const byType = ['industry','concept'].map(type => source.filter(row => row.boardType === type));
    let typeIndex = 0;
    while (count > 0 && byType.some(queue => queue.length)) {
      const queue = byType[typeIndex++ % byType.length];
      const row = queue.shift();
      if (!row) continue;
      const identity = `${row.boardType}:${row.code || normalizeSectorCapitalName(row.name)}`;
      if (identities.has(identity) || names.has(row.name)) continue;
      identities.add(identity); names.add(row.name); count--;
      row.memberCoverageStatus = 'selected'; row.memberSelectionQueue = queueName;
      selected.push(row);
    }
  };
  take(amount,budgets[0],'amount');
  take(quality,budgets[1],'quality');
  take(priority,budgets[2],'priority');
  take([...amount,...quality,...priority],limit-selected.length,'fill');
  return selected.slice(0,limit);
}

async function fetchSectorBoardMemberCodes(board, force = false) {
  const listCacheName = `sector-member-list-v1-${board.code}`;
  const capitalCacheName = `sector-member-capital-v1-${board.code}`;
  const legacy = readDiskCache(`sector-members-v3-${board.code}`, 14 * 864e5);
  const cachedList = readDiskCache(listCacheName, 14 * 864e5) || (legacy?.codes?.length ? {codes:legacy.codes} : null);
  const cachedCapital = force ? null : readDiskCache(capitalCacheName, 60 * 1000);
  if (cachedList?.codes?.length && cachedCapital?.capital) return {codes:cachedList.codes,capital:cachedCapital.capital};
  const params = new URLSearchParams({
    pn:'1', pz:'100', po:'1', np:'1', fltt:'2', invt:'2', fid:'f3',
    fs:`b:${board.code}`, fields:'f12,f14,f62,f184,f124', _:String(Date.now())
  });
  let response;
  try {
    response = await fetchEastmoneyListPages(params, 4000);
  } catch (error) {
    if (cachedList?.codes?.length) return {codes:cachedList.codes,capital:{available:false,coverage:0,
      tradeDate:'',dateAligned:false,observed:0,total:cachedList.codes.length,reason:'成员名单缓存可用，但当日成员资金未核验'}};
    throw error;
  }
  const codes = [...new Set(response.rows.map(row => String(row.f12 || '').slice(-6)).filter(code => /^\d{6}$/.test(code)))];
  if (!codes.length) throw new Error(`${board.name}成分返回为空`);
  const rawFlows = response.rows.map(row => ({
    code:String(row.f12 || '').slice(-6), name:String(row.f14 || ''), mainNetInflow:finiteNumber(row.f62),
    tradeDate:Number(row.f124) > 0 ? new Date(Number(row.f124) * 1000).toISOString().slice(0, 10) : ''
  })).filter(row => /^\d{6}$/.test(row.code) && row.mainNetInflow !== null);
  const tradeDate = rawFlows.map(row => row.tradeDate).filter(Boolean).sort().at(-1) || '';
  const flows = rawFlows.filter(row => !tradeDate || row.tradeDate === tradeDate);
  const positive = flows.filter(row => row.mainNetInflow > 0).sort((a, b) => b.mainNetInflow - a.mainNetInflow);
  const positiveTotal = positive.reduce((sum, row) => sum + row.mainNetInflow, 0);
  const top = positive[0] || null;
  const boardNet = finiteNumber(board.mainNetInflow);
  const coverage = flows.length / codes.length;
  const dateAligned = !board.capitalTradeDate || !tradeDate || board.capitalTradeDate === tradeDate;
  const capital = {
    available:codes.length >= 5 && coverage >= .6 && boardNet !== null && dateAligned,
    observedAt:new Date().toISOString(),
    coverage,
    tradeDate,
    dateAligned,
    observed:flows.length,
    total:codes.length,
    topCode:top?.code || '',
    topName:top?.name || '',
    topPositiveInflow:top?.mainNetInflow ?? null,
    topPositiveShare:top && positiveTotal > 0 ? top.mainNetInflow / positiveTotal : null,
    exLeaderNetInflow:top && boardNet !== null ? boardNet - top.mainNetInflow : null
  };
  capital.concentrated = Boolean(capital.available && boardNet > 0 && top
    && (capital.topPositiveShare >= .5 || capital.exLeaderNetInflow <= 0));
  const value = {codes, capital};
  writeDiskCache(listCacheName,{codes,memberRevision:crypto.createHash('sha256').update([...codes].sort().join(',')).digest('hex').slice(0,20),observedAt:new Date().toISOString()});
  writeDiskCache(capitalCacheName,{capital,observedAt:new Date().toISOString()});
  return value;
}

function sectorQuoteStats(memberCodes, marketQuotes) {
  const codeSet = new Set((memberCodes || []).map(code => String(code || '').slice(-6)).filter(Boolean));
  const stocks = codeSet.size ? (marketQuotes || []).filter(item => codeSet.has(String(item.code || '').slice(-6))) : [];
  if (!stocks.length) return null;
  const abnormalListing = item => {
    const daysSinceListing = finiteNumber(item?.daysSinceListing);
    return item?.noPriceLimit === true || daysSinceListing !== null && daysSinceListing <= 5
      || /^[NC](?![A-Z])/i.test(String(item?.name || '').trim());
  };
  const regularStocks = stocks.filter(item => !abnormalListing(item));
  const changes = regularStocks.map(item => finiteNumber(item.changePct)).filter(value => value !== null);
  const rawChanges = stocks.map(item => finiteNumber(item.changePct)).filter(value => value !== null);
  const amountRanked = regularStocks.filter(item=>finiteNumber(item.amount) !== null)
    .sort((a, b) => Number(b.amount) - Number(a.amount) || Number(b.changePct || 0) - Number(a.changePct || 0));
  const leaders = amountRanked;
  const amount = regularStocks.reduce((sum, item) => sum + Math.max(0, Number(item.amount) || 0), 0);
  const amountCoverage=regularStocks.length ? amountRanked.length/regularStocks.length : 0;
  const exTop3 = amountCoverage >= .6 ? leaders.slice(3) : [];
  const sortedChanges = [...changes].sort((a,b)=>a-b);
  const quoteTimes = regularStocks.map(row => Date.parse(row.quoteObservedAt || ''));
  const quoteObservedAt = quoteTimes.length && quoteTimes.every(Number.isFinite)
    && Math.max(...quoteTimes)-Math.min(...quoteTimes) <= 5*60000
    ? new Date(Math.max(...quoteTimes)).toISOString() : '';
  const middle = Math.floor(sortedChanges.length / 2);
  const structure = regularStocks.filter(row=>row.structureTradeDate === row.tradeDate && finiteNumber(row.ma20) > 0 && finiteNumber(row.ma30) > 0);
  return {
    count:regularStocks.length,
    rawCount:stocks.length,
    excludedAbnormalCount:stocks.length - regularStocks.length,
    changes,
    rawAverageChangePct:rawChanges.length ? average(rawChanges) : null,
    quoteObservedAt,
    amounts:regularStocks.map(item => finiteNumber(item.amount)).filter(value => value !== null),
    changePct:changes.length ? average(changes) : 0,
    averageChangePct:changes.length ? average(changes) : 0,
    upRatio:changes.length ? changes.filter(value => value > 0).length / changes.length : .5,
    medianChangePct:sortedChanges.length ? sortedChanges.length % 2 ? sortedChanges[middle] : (sortedChanges[middle-1]+sortedChanges[middle])/2 : null,
    exTop3UpRatio:exTop3.length ? exTop3.filter(row=>row.changePct > 0).length/exTop3.length : null,
    exTop3Count:exTop3.length,
    amountCoverage,
    ma20AboveRatio:structure.length ? structure.filter(row=>row.price >= row.ma20).length/structure.length : null,
    ma30AboveRatio:structure.length ? structure.filter(row=>row.price >= row.ma30).length/structure.length : null,
    structureCoverage:regularStocks.length ? structure.length/regularStocks.length : 0,
    amount,
    amountPerStock:regularStocks.length ? amount / regularStocks.length : 0,
    leader:leaders[0]?.name || '',
    representatives:leaders.slice(0, 3).map(item => item.name),
    moduleLeaders:extractModuleLeaders(regularStocks)
  };
}

function mergeCurrentStructureQuotes(quotes, screening, {cutoffAt = new Date().toISOString()} = {}) {
  const byCode = new Map((screening?.structures || []).map(row=>[row.code,row]));
  return (quotes || []).map(quote=>{
    const row = byCode.get(quote.code);
    if (!row?.source || row.tradeDate !== quote.tradeDate || !(row.close > 0) || !(row.ma20 > 0) || !(row.ma30 > 0)
      || row.observedAt && (!Number.isFinite(Date.parse(row.observedAt))
        || Date.parse(row.observedAt) > Date.parse(cutoffAt))) return quote;
    return {...quote,ma20:(row.ma20*20-row.close+quote.price)/20,ma30:(row.ma30*30-row.close+quote.price)/30,
      structureTradeDate:row.tradeDate,structureSource:row.source};
  });
}

function hasDirectSectorFlow(row, date = '') {
  return Boolean(row && !row.capitalEstimated && !row.capitalStale && row.capitalIndependent !== false
    && (!date || row.capitalTradeDate === date) && finiteNumber(row.mainNetInflow) !== null);
}

function mergeSectorCapitalRows(rotation, capitalRows, marketQuotes = [], tradeDate = '') {
  tradeDate ||= (marketQuotes || []).map(row => row.tradeDate).filter(Boolean).sort().at(-1) || '';
  capitalRows = (capitalRows || []).filter(isSectorRotationTheme);
  const baseRows = rotation?.sectors || [];
  const baseByName = new Map(baseRows.map(item => [normalizeSectorCapitalName(item.name), item]));
  // Resolve duplicate snapshots before ranking: a large old inflow must not hide a reversal.
  const latest = new Map();
  for (const row of capitalRows) {
    const name = normalizeSectorCapitalName(row.name);
    if (!name) continue;
    const prior = latest.get(name);
    if (prior) {
      const quality = Number(hasDirectSectorFlow(row,tradeDate)) - Number(hasDirectSectorFlow(prior,tradeDate));
      const recency = (Date.parse(row.capitalObservedAt) || 0) - (Date.parse(prior.capitalObservedAt) || 0);
      if ((quality || recency || Math.abs(Number(row.mainNetInflow || 0)) - Math.abs(Number(prior.mainNetInflow || 0))) <= 0) continue;
    }
    latest.set(name,row);
  }
  const directValues = [...latest.values()].filter(row=>hasDirectSectorFlow(row,tradeDate)).map(row=>Number(row.mainNetInflow));
  const mergedByName = new Map();
  latest.forEach((row,name) => {
    row = {...row, capitalStale:Boolean(row.capitalStale || tradeDate && row.capitalTradeDate !== tradeDate)};
    const base = baseByName.get(name) || {};
    const memberCodes = [...new Set((row.memberCodes || []).map(code => String(code || '').slice(-6)).filter(Boolean))];
    const memberStats = sectorQuoteStats(memberCodes, marketQuotes);
    const stats = memberStats || base;
    const mainNetInflow = finiteNumber(row.mainNetInflow);
    const mainNetPct = finiteNumber(row.mainNetPct);
    const direct = hasDirectSectorFlow(row);
    const breadthCount = stats.changes?.length ?? Number(stats.count || 0);
    const breadthAvailable = breadthCount > 0 && finiteNumber(stats.upRatio) !== null;
    const coverage = memberCodes.length ? Math.min(1, breadthCount / memberCodes.length) : breadthAvailable ? 1 : 0;
    // Shrink small or incomplete samples toward neutral; retain the observed ratio for display.
    const breadthScore = breadthAvailable ? 50 + (Number(stats.upRatio) * 100 - 50) * breadthCount / (breadthCount + 5) * coverage : 50;
    const peerAmounts = (stats.amounts || []).filter(value => finiteNumber(value) !== null && value >= 0);
    const totalAmount = peerAmounts.reduce((sum, value) => sum + value, 0);
    const topAmountShare = totalAmount > 0 ? Math.max(...peerAmounts) / totalAmount : null;
    const top3AmountShare = totalAmount > 0 ? [...peerAmounts].sort((a,b) => b-a).slice(0,3)
      .reduce((sum,value) => sum+value,0) / totalAmount : null;
    const capitalConcentration = row.memberCapital?.available ? row.memberCapital : null;
    const capitalConcentrated = Boolean(capitalConcentration?.concentrated);
    const divergent = breadthAvailable && breadthCount >= 5 && Number(stats.upRatio) < .5 && topAmountShare >= .5;
    const sampleLimited = breadthCount < 10 || coverage < .6;
    const participation = {available:breadthAvailable, count:breadthCount, regularCount:breadthCount,
      rawCount:Number(stats.rawCount ?? breadthCount), excludedAbnormalCount:Number(stats.excludedAbnormalCount || 0),
      coverage, breadthScore, topAmountShare, top3AmountShare, divergent, sampleLimited,
      confidence:!breadthAvailable || sampleLimited ? '低' : breadthCount < 30 ? '中' : '高',
      capitalConcentrated, capitalConcentration,
      summary:breadthAvailable ? `有效成分${breadthCount}只，上涨${Math.round(Number(stats.upRatio) * breadthCount)}只${sampleLimited ? '，小样本' : ''}${Number(stats.excludedAbnormalCount || 0) ? `，另有${stats.excludedAbnormalCount}只上市初期异常样本已单列` : ''}${coverage < 1 ? `，覆盖${Math.round(coverage * 100)}%` : ''}${topAmountShare !== null ? `，最大单股成交占比${(topAmountShare * 100).toFixed(0)}%` : ''}${divergent ? '，少数个股拉动，多数成分下跌' : ''}${capitalConcentrated ? `，剔除最大资金贡献股${capitalConcentration.topName || capitalConcentration.topCode || ''}后板块净额${formatCapitalAmount(capitalConcentration.exLeaderNetInflow)}，资金扩散不足` : ''}` : '成分广度未取得，不据此确认板块扩散'};
    const changePct = finiteNumber(row.changePct) ?? finiteNumber(stats.changePct) ?? 0;
    const flowRankScore = direct ? percentileScore(directValues, mainNetInflow) : Number(stats.rotationScore || 50);
    const flowRatioScore = direct && mainNetPct !== null ? clampRecommendationScore(50 + mainNetPct * 3) : 50;
    const sweetChangePct = changePct <= 3.5 ? changePct : Math.max(.5, 3.5 - (changePct - 3.5) * .8);
    const changeScore = clampRecommendationScore(50 + sweetChangePct * 7);
    const pseudoInflowPenalty = direct && mainNetInflow > 0 && breadthAvailable && breadthCount >= 8 && Number(stats.upRatio) < .42 ? 8 : 0;
    const capitalTrend = assessSectorCapitalTrend(row);
    const rotationPhase = classifySectorRotationPhase({...row,changePct,participation});
    const rotationScore = direct
      ? clampRecommendationScore(flowRankScore * .4 + flowRatioScore * .25 + breadthScore * .2 + changeScore * .15 + capitalTrend.scoreAdjustment
        - (divergent ? 6 : 0) - (capitalConcentrated ? 10 : 0) - pseudoInflowPenalty)
      : Number(stats.rotationScore || 50);
    mergedByName.set(name, {
      ...stats,
      ...row,
      name,
      changePct,
      averageChangePct:finiteNumber(stats.averageChangePct) ?? changePct,
      memberCodes,
      memberSignature:memberCodes.length
        ? crypto.createHash('sha256').update([...memberCodes].sort().join(',')).digest('hex').slice(0,20) : null,
      mainNetInflow,
      mainNetPct,
      capitalRank:Number(row.capitalRank) || null,
      capitalEstimated:Boolean(row.capitalEstimated || mainNetInflow === null),
      capitalSource:row.source || stats.source || '全市场行业涨幅、上涨广度与成交活跃度',
      capitalFetchedAt:row.fetchedAt || '',
      rotationScore,
      capitalTrend,
      rotationPhase,
      participation,
      moduleLeaders: {
        ...(stats.moduleLeaders || {}),
        ...(capitalConcentration?.topCode && Number(capitalConcentration.topPositiveInflow) > 0 ? {
          capitalLeader: {
            code: String(capitalConcentration.topCode).slice(-6),
            name: capitalConcentration.topName || '',
            mainNetInflow: finiteNumber(capitalConcentration.topPositiveInflow)
          }
        } : {})
      },
      rotationState:row.capitalStale ? '资金缓存待核验' : rotationPhase.phase
    });
  });
  baseRows.forEach(row => {
    const name = normalizeSectorCapitalName(row.name);
    if (mergedByName.has(name)) return;
    mergedByName.set(name, {
      ...row,
      name,
      mainNetInflow:null,
      mainNetPct:null,
      capitalRank:null,
      capitalEstimated:true,
      capitalSource:row.source || '全市场行业涨幅、上涨广度与成交活跃度'
    });
  });
  const sectors = markDuplicateSectorCapital([...mergedByName.values()]).sort((a, b) => Number(b.rotationScore || 0) - Number(a.rotationScore || 0)
    || Number(b.mainNetInflow || 0) - Number(a.mainNetInflow || 0) || Number(b.changePct || 0) - Number(a.changePct || 0));
  const directFunds = sectors.filter(item => item.capitalIndependent !== false && !item.capitalEstimated && !item.capitalStale && finiteNumber(item.mainNetInflow) !== null)
    .sort((a, b) => Number(b.mainNetInflow) - Number(a.mainNetInflow));
  const estimatedFunds = sectors.filter(item => item.capitalEstimated || item.capitalStale)
    .sort((a, b) => Number(b.rotationScore || 0) - Number(a.rotationScore || 0));
  const weakSectors = [...sectors].sort((a, b) => {
    const aFlow = finiteNumber(a.mainNetInflow);
    const bFlow = finiteNumber(b.mainNetInflow);
    if (aFlow !== null || bFlow !== null) return Number(aFlow ?? Infinity) - Number(bFlow ?? Infinity);
    return Number(a.rotationScore || 0) - Number(b.rotationScore || 0);
  }).slice(0, 6);
  return { sectors, weakSectors, fundSectors:[...directFunds, ...estimatedFunds] };
}

function resolveStockRotationProfiles(stock, sectors) {
  const code = String(stock?.code || '').slice(-6);
  const industry = normalizeSectorCapitalName(resolveRecommendationIndustry(stock));
  const profile = stock?.companyProfile?.profile || stock?.companyProfile || stock?.profile || {};
  const fields = ['business','mainBusiness','products'];
  return (sectors || []).filter(sector => {
    if (!isSectorRotationTheme(sector)) return false;
    const members = sector.memberCodes || [];
    if (members.some(member => String(member || '').slice(-6) === code)) return true;
    const sectorName = normalizeSectorCapitalName(sector.name);
    return industry && industry !== '行业待确认' && sectorName === industry;
  }).map(sector => {
    const sectorName = normalizeSectorCapitalName(sector.name);
    const actualIndustry = sectorName === industry && industry && industry !== '行业待确认';
    const escapedName = sectorName.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const negated = new RegExp(`(?:不涉及|未涉及|不属于|非主营|不经营|不从事|尚未开展|计划进入|拟开展|客户涉及|无)${escapedName}`);
    const matchingField = fields.find(field => typeof profile[field] === 'string'
      && profile[field].includes(sectorName) && !negated.test(profile[field])
      && /^https:\/\//.test(profile.fieldEvidence?.[field]?.url || '')
      && Number.isFinite(Date.parse(profile.fieldEvidence[field].observedAt)));
    const evidence = actualIndustry ? profile.fieldEvidence?.industry : profile.fieldEvidence?.[matchingField];
    const businessText = matchingField ? profile[matchingField] : '';
    const mentionAt = businessText.indexOf(sectorName);
    const confirmedBusiness = !actualIndustry && sectorName.length >= 2 && Boolean(matchingField);
    const businessRelation = actualIndustry ? 'confirmed-industry'
      : confirmedBusiness ? 'confirmed-business' : 'member-only';
    return {...sector,businessRelation,businessRelationEvidence:businessRelation === 'member-only' || !evidence ? null : {
      source:evidence.source,url:evidence.url,excerpt:actualIndustry ? industry
        : businessText.slice(Math.max(0,mentionAt-80),mentionAt+sectorName.length+120),
      observedAt:evidence.observedAt}};
  }).sort((a, b) => Number(b.businessRelation === 'confirmed-industry')
    - Number(a.businessRelation === 'confirmed-industry')
    || Number(b.businessRelation === 'confirmed-business') - Number(a.businessRelation === 'confirmed-business')
    || Number(Boolean(a.capitalStale)) - Number(Boolean(b.capitalStale))
    || Number(a.capitalEstimated) - Number(b.capitalEstimated)
    || Number(b.rotationScore || 0) - Number(a.rotationScore || 0)
    || Number(b.mainNetInflow || 0) - Number(a.mainNetInflow || 0));
}

function compactRotationSnapshot(row) {
  if (!row) return null;
  return {tradeDate:row.tradeDate,fetchedAt:row.fetchedAt,quoteObservedAt:row.quoteObservedAt,
    snapshotId:row.snapshotId,turnover:row.turnover,source:row.source,breadth:row.breadth,
    indices:row.indices,limits:row.limits ? {upCount:row.limits.upCount,downCount:row.limits.downCount,
      scope:row.limits.scope,date:row.limits.date} : null,
    observationPhase:row.observationPhase,sessionPhase:row.sessionPhase,components:row.components || null,
    marketRegime:row.marketRegime ? {label:row.marketRegime.label,up:row.marketRegime.up,down:row.marketRegime.down} : null};
}

function compactRotationDay(row) {
  if (!row) return null;
  return {...compactRotationSnapshot(row),limits:row.limits ? {...compactRotationSnapshot(row).limits,
    upCodes:row.limits.upCodes || [],downCodes:row.limits.downCodes || []} : null,
    recommendationCoverage:{modelVersion:row.recommendationCoverage?.modelVersion},
    sectors:compactReportSectors(row.sectors),
    snapshots:(row.snapshots || []).map(compactRotationSnapshot),
    anchors:Object.fromEntries(Object.entries(row.anchors || {}).map(([key,value]) => [key,compactRotationSnapshot(value)])),
    peakBreadth:compactRotationSnapshot(row.peakBreadth),
    continuousPeakBreadth:compactRotationSnapshot(row.continuousPeakBreadth)};
}

function updateMarketRotationHistory(history, overview) {
  const rows = Array.isArray(history) ? history : [];
  if (!overview?.tradeDate || !['intraday','closed','break'].includes(overview.observationPhase?.phase)
    || overview.cachedFallback || !Number.isFinite(Date.parse(overview.fetchedAt))) return rows;
  const existing = rows.find(row => row.tradeDate === overview.tradeDate);
  if (existing && Date.parse(existing.fetchedAt) >= Date.parse(overview.fetchedAt)) return rows.map(compactRotationDay);
  const snapshot = {tradeDate:overview.tradeDate, fetchedAt:overview.fetchedAt, turnover:overview.turnover,
    snapshotId:overview.snapshotId || crypto.createHash('sha256').update(JSON.stringify([
      overview.tradeDate,overview.quoteObservedAt || overview.observationPhase?.observedAt || overview.fetchedAt,
      overview.breadth,overview.indices,overview.turnover])).digest('hex').slice(0,20),
    quoteObservedAt:overview.quoteObservedAt || overview.observationPhase?.observedAt || overview.fetchedAt,
    marketRegime:overview.marketRegime,
    source:overview.source || '', breadth:overview.breadth || null,
    indices:(overview.indices || []).map(row => ({code:row.code,name:row.name,price:row.price,changePct:row.changePct,source:row.source,tradeDate:row.tradeDate})),
    limits:overview.limits ? {upCount:overview.limits.upCount,downCount:overview.limits.downCount,
      scope:overview.limits.scope || '全市场',date:overview.limits.date,
      byMarket:overview.limits.byMarket,ladderStatus:overview.limits.ladderStatus,
      upCodes:overview.limits.upCodes || (overview.limits.upStocks || []).map(row=>row.code),
      downCodes:overview.limits.downCodes || (overview.limits.downStocks || []).map(row=>row.code)} : null,
    observationPhase:overview.observationPhase,sessionPhase:overview.sessionPhase,
    recommendationCoverage:{modelVersion:overview.recommendationCoverage?.modelVersion},
    sectors:(overview.sectors || []).map(row => ({name:row.name, code:row.code, rotationScore:row.rotationScore,
      boardType:row.boardType, capitalSource:row.capitalSource,
      capitalTradeDate:row.capitalTradeDate,capitalFetchedAt:row.capitalFetchedAt,capitalObservedAt:row.capitalObservedAt,
      windowContract:row.windowContract,
      memberCount:row.memberCodes?.length,memberSignature:row.memberSignature,
      upRatio:row.upRatio,medianChangePct:row.medianChangePct,participation:row.participation,
      mainNetPct:row.mainNetPct,mainNet3:row.mainNet3,mainNet5:row.mainNet5,mainNet10:row.mainNet10,
      shadowRotation:row.shadowRotation,
      rotationIntraday:row.rotationIntraday,rotationTransition:row.rotationTransition,
      exTop3UpRatio:row.exTop3UpRatio,exTop3Count:row.exTop3Count,structureCoverage:row.structureCoverage,
      ma20AboveRatio:row.ma20AboveRatio,ma30AboveRatio:row.ma30AboveRatio,
      rotationPhase:row.rotationPhase?.phase,rotationResearchPhase:row.rotationResearch?.researchPhase || row.rotationPhase?.researchPhase,
      rotationTransitionDelta:row.rotationTransition?.delta,
      mainNetInflow:row.mainNetInflow, capitalEstimated:row.capitalEstimated, capitalStale:row.capitalStale,
      themeRegime:row.themeRegime ? {themeId:row.themeRegime.themeId,name:row.themeRegime.name,
        boardType:row.themeRegime.boardType,tradeDate:row.themeRegime.tradeDate,
        memberRevision:row.themeRegime.memberRevision,episodeId:row.themeRegime.episodeId,
        runTradingDays:row.themeRegime.runTradingDays,missingDates:row.themeRegime.missingDates,
        phase:row.themeRegime.phase,capital:row.themeRegime.capital} : null}))};
  const priorSnapshots = (existing?.snapshots || (existing ? [existing] : [])).map(compactRotationSnapshot);
  if (priorSnapshots.some(row => row.snapshotId === snapshot.snapshotId
    || row.quoteObservedAt === snapshot.quoteObservedAt && row.turnover === snapshot.turnover)) return rows.map(compactRotationDay);
  const snapshots = [...priorSnapshots,compactRotationSnapshot(snapshot)].slice(-96);
  const anchors = Object.fromEntries(Object.entries(existing?.anchors || {}).map(([key,row]) => [key,compactRotationSnapshot(row)]));
  const clock = chinaClockParts(Date.parse(snapshot.quoteObservedAt));
  const minute = clock.hour * 60 + clock.minute;
  for (const [label,start] of [['09:45',585],['10:00',600],['11:30',690],['14:30',870]]) {
    if (!anchors[label] && clock.date === overview.tradeDate && minute >= start && minute <= start + 5) anchors[label] = compactRotationSnapshot(snapshot);
  }
  if (overview.observationPhase.phase === 'closed') anchors.close = compactRotationSnapshot(snapshot);
  const ratios = [...snapshots,existing?.peakBreadth].filter(row => row && Number(row.breadth?.up) + Number(row.breadth?.down) > 0);
  const peak = ratios.sort((a,b)=> b.breadth.up/(b.breadth.up+b.breadth.down)-a.breadth.up/(a.breadth.up+a.breadth.down))[0];
  const continuous = [...snapshots,existing?.continuousPeakBreadth].filter(row => {
    if (!row || Number(row.breadth?.up) + Number(row.breadth?.down) <= 0) return false;
    const at = chinaClockParts(Date.parse(row.quoteObservedAt || row.fetchedAt));
    const minute = at.hour * 60 + at.minute;
    return at.date === overview.tradeDate && (minute >= 570 && minute <= 690 || minute >= 780 && minute <= 900);
  }).sort((a,b)=> b.breadth.up/(b.breadth.up+b.breadth.down)-a.breadth.up/(a.breadth.up+a.breadth.down))[0];
  const day = {...snapshot,snapshots,anchors,peakBreadth:compactRotationSnapshot(peak || existing?.peakBreadth),
    continuousPeakBreadth:compactRotationSnapshot(continuous || existing?.continuousPeakBreadth)};
  return [...rows.filter(row => row.tradeDate !== snapshot.tradeDate).map(compactRotationDay), day]
    .sort((a,b) => a.tradeDate.localeCompare(b.tradeDate)).slice(-60);
}

function priorMarketRotationSnapshot(history, tradeDate) {
  return (history || []).find(row => row.observationPhase?.phase === 'closed'
    && nextTradingDay(row.tradeDate) === tradeDate) || null;
}

function stockBoardMeta(code) {
  const clean = String(code || '').slice(-6);
  if (/^68[89]/.test(clean)) return { code:clean, tag:'科', board:'科创板', chaseCapPct:7, limitPct:20 };
  if (/^30[01]/.test(clean)) return { code:clean, tag:'创', board:'创业板', chaseCapPct:7, limitPct:20 };
  if (/^(920|8|4)/.test(clean)) return { code:clean, tag:'', board:'北交所', chaseCapPct:9, limitPct:30 };
  return { code:clean, tag:'', board:'主板', chaseCapPct:5, limitPct:10 };
}

function assessDragonCore(history, quote) {
  const bars = history.slice(-7), last = bars.at(-1);
  const tradeDate = last?.date || '';
  const result = (state, reason) => ({state, reason, tradeDate});
  if (!quote?.code || !quote.name || quote.stale || quote.tradeDate !== tradeDate || bars.length < 7 ||
      bars.some((b,i)=>!(b.close > 0 && b.volume > 0) || !b.date || (i && b.date <= bars[i-1].date)))
    return result('unknown','缺少同日行情或连续量价样本');
  if (/ST|退|^[NC]/i.test(quote.name)) return result('excluded','风险警示或特殊交易阶段不参与');
  const pct = stockBoardMeta(quote.code).limitPct;
  const cents = n => Math.round(n*100);
  if (!(quote.price > 0 && quote.low > 0 && quote.prevClose > 0) || cents(last.close) !== cents(quote.price))
    return result('unknown','现价与日线未对齐');
  const upper = quote.upperLimit > 0 ? cents(quote.upperLimit) : Math.round(cents(quote.prevClose)*(100+pct)/100);
  if (cents(quote.price) !== upper || cents(quote.low) >= upper)
    return result('miss','当前未封板或为一字板');
  for (let i=3;i<=5;i++) {
    if (cents(bars[i].close) !== Math.round(cents(bars[i-1].close)*(100+pct)/100))
      return result('miss','按日线核对，未形成至少四连板');
  }
  const ratio = bars[5].volume * 5 / bars.slice(0,5).reduce((sum,b)=>sum+Number(b.volume),0);
  return {...result(ratio >= 1.5 && ratio <= 4 ? 'matched' : 'miss',
    `四板及以上、当日非一字；昨日量为此前五日均量的 ${ratio.toFixed(2)} 倍（要求 1.5 至 4 倍）`), sealPrice:upper/100};
}

function dragonSealCandidate(q,date) {
  if (!date || q.tradeDate !== date || q.stale || !q.name || /ST|退|^[NC]/i.test(q.name)
      || !(q.price > 0 && q.low > 0 && q.low < q.price && q.prevClose > 0)) return false;
  const limit = q.upperLimit > 0 ? Math.round(q.upperLimit*100)
    : Math.round(Math.round(q.prevClose*100)*(100+stockBoardMeta(q.code).limitPct)/100);
  return Math.round(q.price*100) === limit;
}

function dragonPathRanks(rows) {
  return new Map((Array.isArray(rows) ? rows : []).filter(r=>r && /^\d{6}$/.test(r.code)
    && r.lbc>=4 && r.vol_ratio>=1.5 && r.vol_ratio<=4 && r.release_vol_core===true && r.release_plus===true)
    .map(r=>[r.code,r.release===true ? 2 : 1]));
}

function attachDragonEvidence(signal,code,snapshot) {
  if (!snapshot) return signal;
  if (snapshot.codes.has(code)) signal.competitionSlot=snapshot.slot;
  if (signal.state==='matched' && snapshot.paths.has(code)) {
    signal.pathRank=snapshot.paths.get(code);
    signal.pathSlot=snapshot.slot;
  }
  return signal;
}

function dragonCompetition(date,asOf) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  for(const slot of ['1430','1305','1000']){
    try {
      const row=JSON.parse(fs.readFileSync(path.join(dataRootPath(),'data','claw-forward',date,slot+'.json'),'utf8'));
      const time=Date.parse(date+'T'+String(row.at).padStart(6,'0').replace(/(..)(..)(..)/,'$1:$2:$3')+'+08:00');
      if(row.date===date && row.replay_bias===false && time<=asOf && Array.isArray(row.l5DirectVeto))
        return {slot,codes:new Set(row.l5DirectVeto),paths:dragonPathRanks(row.C)};
    } catch {}
  }
  return null;
}

function hasIntradayFadeTrap(item) {
  const price = finiteNumber(item?.price);
  const high = finiteNumber(item?.high);
  const prevClose = finiteNumber(item?.prevClose) ?? (price !== null && finiteNumber(item?.changePct) !== null && Number(item.changePct) > -99
    ? price / (1 + Number(item.changePct) / 100) : null);
  const open = finiteNumber(item?.open) ?? prevClose;
  if (!(price > 0) || !(high > 0) || !(prevClose > 0) || high <= price) return false;
  const maxIntradayGainPct = (high / prevClose - 1) * 100;
  const baseFloor = Math.min(open > 0 ? open : prevClose, prevClose);
  const span = high - baseFloor;
  if (maxIntradayGainPct < 4.5 || !(span > 0)) return false;
  return (high - price) / span >= .4;
}

function tPlusOneChaseBlocked(item) {
  if (hasIntradayFadeTrap(item)) return { blocked:true, reason:'intraday-upper-shadow-fade' };
  const currentNetPct = finiteNumber(item?.fundFlowPeriod?.current?.mainNetPct ?? (!item?.fundFlowEstimated ? item?.mainNetPct : null));
  if (currentNetPct !== null && !item?.fundFlowPeriod?.current?.estimated && currentNetPct <= -3) {
    return { blocked:true, reason:'intraday-main-outflow-veto' };
  }
  const changePct = finiteNumber(item?.changePct);
  const board = stockBoardMeta(item?.code);
  const closedBreakout = item?.analysis?.observationPhase?.phase === 'closed' && Boolean(item?.analysis?.consolidationBreakout?.breakoutConfirmed);
  if (changePct !== null && changePct > board.chaseCapPct && !closedBreakout) {
    return { blocked:true, reason:'board-chase-cap-exceeded' };
  }
  return { blocked:false, reason:'' };
}

function tPlusOneSessionGuide(at = Date.now()) {
  const clock = chinaClockParts(typeof at === 'number' ? at : (Date.parse(at || '') || Date.now()));
  const minute = clock.hour * 60 + clock.minute;
  if (isTradingDay(clock.date) !== true || minute < 570 || minute >= 900) {
    return { phase:'post-close', windowLabel:'盘后复盘·次日低吸评估', advice:'当日已休市，按完整日线与真实资金复盘，结合次日竞价承接分批挂单，严禁次日高开超+3%盲目追入。' };
  }
  if (minute < 630) {
    return { phase:'morning-volatility', windowLabel:'09:30-10:30 早盘高波动观察窗', advice:'早盘脉冲诱多高发，A股T+1当日买入不可卖出，建议先看分时均价线承接，不追急拉。' };
  }
  if (minute < 870) {
    return { phase:'midday-verify', windowLabel:'10:30-14:30 盘中承接核验窗', advice:'核验股价是否稳守分时均价线且所属板块未出现盘中资金回撤，仅适合缩量回踩低吸。' };
  }
  return { phase:'tail-confirm', windowLabel:'14:30-14:55 T+1尾盘确认黄金窗', advice:'全天抛压与上影线风险已充分暴露，形态与主力资金双确认标的优先在此窗口执行分批建仓。' };
}

function computeLimitUpSentiment(priorDay, quotes = []) {
  const upCodes = [...new Set((priorDay?.limits?.upCodes || []).map(code => String(code || '').slice(-6)).filter(Boolean))];
  if (!priorDay?.tradeDate || !upCodes.length) {
    return { available:false, priorTradeDate:priorDay?.tradeDate || '', prevLimitUpCount:upCodes.length, matchedCount:0,
      avgOpenPremiumPct:null, avgChangePct:null, nukeCount:0, nukeRatePct:null, state:'样本待积累', summary:'缺少前一日涨停样本，暂不生成连板接力情绪修正' };
  }
  const byCode = new Map((quotes || []).map(row => [String(row?.code || '').slice(-6), row]));
  const matched = upCodes.map(code => byCode.get(code)).filter(row => row && Number(row.price) > 0 && Number(row.prevClose) > 0);
  if (matched.length < 5) {
    return { available:false, priorTradeDate:priorDay.tradeDate, prevLimitUpCount:upCodes.length, matchedCount:matched.length,
      avgOpenPremiumPct:null, avgChangePct:null, nukeCount:0, nukeRatePct:null, state:'样本待积累', summary:`前一日涨停匹配样本仅${matched.length}只，暂不判定情绪退潮` };
  }
  const openPremiums = matched.filter(row => Number(row.open) > 0).map(row => (Number(row.open) / Number(row.prevClose) - 1) * 100);
  const changes = matched.map(row => finiteNumber(row.changePct) ?? (Number(row.price) / Number(row.prevClose) - 1) * 100);
  const avgOpenPremiumPct = openPremiums.length ? roundMetric(average(openPremiums), 2) : null;
  const avgChangePct = roundMetric(average(changes), 2);
  const nukeCount = changes.filter(value => value <= -5).length;
  const nukeRatePct = roundMetric(nukeCount / matched.length * 100, 1);
  const state = nukeRatePct >= 20 || avgChangePct <= -.8 ? '退潮核按钮预警'
    : avgChangePct >= 1.8 && nukeRatePct < 12 ? '接力溢价活跃' : '接力情绪分化';
  const summary = `昨涨停${matched.length}只次日均值${signedPercent(avgChangePct)}${avgOpenPremiumPct !== null ? `（竞价${signedPercent(avgOpenPremiumPct)}）` : ''}，大面核按钮率${nukeRatePct}%（${state}）`;
  return { available:true, priorTradeDate:priorDay.tradeDate, prevLimitUpCount:upCodes.length, matchedCount:matched.length,
    avgOpenPremiumPct, avgChangePct, nukeCount, nukeRatePct, state, summary };
}

function computeMarketCapitalFlow(sectors = [], quotes = [], indices = [], turnover = null) {
  const freshDirect = (sectors || []).filter(row => row && row.capitalIndependent !== false
    && !row.capitalEstimated && !row.capitalStale && finiteNumber(row.mainNetInflow) !== null);
  const industryRows = freshDirect.filter(row => row.boardType === 'industry');
  const basisRows = industryRows.length >= 8 ? industryRows : freshDirect;
  const shIndex = (indices || []).find(row => /000001|上证/.test(`${row.code || ''}${row.name || ''}`));
  const cyIndex = (indices || []).find(row => /399006|创业/.test(`${row.code || ''}${row.name || ''}`));
  const shChange = finiteNumber(shIndex?.changePct);
  const cyChange = finiteNumber(cyIndex?.changePct);
  const validQuotes = (quotes || []).filter(q => finiteNumber(q.amount) > 0 && finiteNumber(q.changePct) !== null);
  const growthQuotes = validQuotes.filter(q => /^(68[89]|30[01])/.test(String(q.code || '').slice(-6)));
  const mainQuotes = validQuotes.filter(q => !/^(68[89]|30[01]|920|8|4)/.test(String(q.code || '').slice(-6)));
  const totalAmount = finiteNumber(turnover) ?? (validQuotes.length ? validQuotes.reduce((s, q) => s + Number(q.amount || 0), 0) : null);
  const growthAmountShare = totalAmount > 0 && growthQuotes.length
    ? roundMetric(growthQuotes.reduce((s, q) => s + Number(q.amount || 0), 0) / totalAmount * 100, 1) : null;
  let styleBias = '结构轮动均衡';
  if (cyChange !== null && shChange !== null && cyChange - shChange >= 0.65) styleBias = '双创成长领跑';
  else if (cyChange !== null && shChange !== null && shChange - cyChange >= 0.65) styleBias = '主板权重护盘';
  else if (growthQuotes.length >= 20 && mainQuotes.length >= 20) {
    const gAvg = average(growthQuotes.map(q => q.changePct));
    const mAvg = average(mainQuotes.map(q => q.changePct));
    if (gAvg - mAvg >= 0.65) styleBias = '双创弹性活跃';
    else if (mAvg - gAvg >= 0.65) styleBias = '大盘价值稳健';
  }
  if (!basisRows.length) {
    return {
      available: false,
      basisScope: 'unavailable',
      totalMainNetInflow: null,
      totalMainNet3: null,
      totalMainNet5: null,
      inflowSectorCount: 0,
      outflowSectorCount: 0,
      totalSectorCount: 0,
      inflowSectorRatioPct: null,
      netTurnoverRatioPct: null,
      growthAmountShare,
      styleBias,
      topInflowModules: [],
      topOutflowModules: [],
      state: '大盘真实资金待核验',
      tone: 'neutral',
      score: 50,
      summary: `全市场成交额${totalAmount ? formatCapitalAmount(totalAmount) : '待核验'}，风格${styleBias}；行业级真实主力资金暂未完整返回，不推算全市场净额`
    };
  }
  const isIndustryBasis = industryRows.length >= 8;
  const totalMainNetInflow = basisRows.reduce((sum, row) => sum + Number(row.mainNetInflow || 0), 0);
  const net3Rows = basisRows.filter(row => finiteNumber(row.mainNet3) !== null);
  const net5Rows = basisRows.filter(row => finiteNumber(row.mainNet5) !== null);
  const totalMainNet3 = net3Rows.length >= Math.ceil(basisRows.length * 0.7) ? net3Rows.reduce((s, r) => s + Number(r.mainNet3 || 0), 0) : null;
  const totalMainNet5 = net5Rows.length >= Math.ceil(basisRows.length * 0.7) ? net5Rows.reduce((s, r) => s + Number(r.mainNet5 || 0), 0) : null;
  const inflowSectorCount = basisRows.filter(row => Number(row.mainNetInflow) > 0).length;
  const outflowSectorCount = basisRows.filter(row => Number(row.mainNetInflow) < 0).length;
  const inflowSectorRatioPct = roundMetric(inflowSectorCount / basisRows.length * 100, 1);
  const netTurnoverRatioPct = totalAmount > 0 && isIndustryBasis ? roundMetric(totalMainNetInflow / totalAmount * 100, 2) : null;
  const topInflowModules = [...basisRows].filter(r => Number(r.mainNetInflow) > 0)
    .sort((a, b) => Number(b.mainNetInflow) - Number(a.mainNetInflow)).slice(0, 3)
    .map(r => ({
      name: r.name,
      mainNetInflow: r.mainNetInflow,
      mainNetPct: finiteNumber(r.mainNetPct),
      changePct: finiteNumber(r.changePct),
      leader: r.moduleLeaders?.momentumLeader?.name || r.leader || ''
    }));
  const topOutflowModules = [...basisRows].filter(r => Number(r.mainNetInflow) < 0)
    .sort((a, b) => Number(a.mainNetInflow) - Number(b.mainNetInflow)).slice(0, 3)
    .map(r => ({
      name: r.name,
      mainNetInflow: r.mainNetInflow,
      mainNetPct: finiteNumber(r.mainNetPct),
      changePct: finiteNumber(r.changePct)
    }));
  let state = '存量分歧轮动';
  let tone = 'warning';
  let score = 54;
  if (totalMainNetInflow >= 100e8 || (totalMainNetInflow > 0 && inflowSectorRatioPct >= 58)) {
    state = '主力大幅净流入';
    tone = 'positive';
    score = clampRecommendationScore(78 + Math.min(16, totalMainNetInflow / 20e8));
  } else if (totalMainNetInflow > 0 || inflowSectorRatioPct >= 45) {
    state = '主力温和回流';
    tone = 'positive';
    score = clampRecommendationScore(65 + (inflowSectorRatioPct - 45) * 0.6);
  } else if (totalMainNetInflow >= -180e8 && inflowSectorRatioPct >= 25) {
    state = '存量分歧轮动';
    tone = 'warning';
    score = clampRecommendationScore(48 + (inflowSectorRatioPct - 25) * 0.6);
  } else if (totalMainNetInflow >= -420e8) {
    state = '主力明显净流出';
    tone = 'negative';
    score = clampRecommendationScore(38 - Math.min(12, Math.abs(totalMainNetInflow) / 40e8));
  } else {
    state = '主力恐慌性流出';
    tone = 'negative';
    score = clampRecommendationScore(22);
  }
  if (inflowSectorRatioPct >= 55 && styleBias === '结构轮动均衡') styleBias = '多模块普惠回流';
  else if (inflowSectorRatioPct < 22 && totalMainNetInflow < 0) styleBias = '存量抱团防御';
  const netDir = totalMainNetInflow >= 0 ? '净流入' : '净流出';
  const inflowNames = topInflowModules.map(m => `${m.name}(+${formatCapitalAmount(m.mainNetInflow)})`).join('、');
  const outflowNames = topOutflowModules.map(m => `${m.name}(-${formatCapitalAmount(Math.abs(m.mainNetInflow))})`).join('、');
  const summary = `大盘${isIndustryBasis ? '全行业' : '板块'}主力${netDir}${formatCapitalAmount(Math.abs(totalMainNetInflow))}（${inflowSectorCount}/${basisRows.length}个模块净流入，占比${inflowSectorRatioPct}% · ${state} · ${styleBias}）${inflowNames ? `；主攻：${inflowNames}` : ''}${outflowNames ? `；撤出：${outflowNames}` : ''}`;
  return {
    available: true,
    basisScope: isIndustryBasis ? 'industry-partition' : 'direct-sectors',
    totalMainNetInflow,
    totalMainNet3,
    totalMainNet5,
    inflowSectorCount,
    outflowSectorCount,
    totalSectorCount: basisRows.length,
    inflowSectorRatioPct,
    netTurnoverRatioPct,
    growthAmountShare,
    styleBias,
    topInflowModules,
    topOutflowModules,
    state,
    tone,
    score,
    summary
  };
}

function buildMarketSentiment({ breadth = null, limits = null, limitUpSentiment = null, marketCapitalFlow = null, indices = [], previousDays = [] } = {}) {
  const up = Number(breadth?.up || 0), down = Number(breadth?.down || 0), flat = Number(breadth?.flat || 0);
  const active = up + down;
  const upRatio = active > 0 ? up / active : null;
  const upRatioPct = upRatio !== null ? roundMetric(upRatio * 100, 1) : null;
  const up5 = finiteNumber(breadth?.up5);
  const down5 = finiteNumber(breadth?.down5);
  const upLimit = finiteNumber(limits?.upCount);
  const downLimit = finiteNumber(limits?.downCount);
  const openedLimitRate = finiteNumber(limits?.openedLimitRate);
  const idxChanges = (indices || []).map(row => finiteNumber(row?.changePct)).filter(v => v !== null);
  const idxAvg = idxChanges.length ? average(idxChanges) : null;
  const sortedPrev = Array.isArray(previousDays)
    ? [...previousDays].filter(Boolean).sort((a, b) => String(b.tradeDate || '').localeCompare(String(a.tradeDate || '')))
    : [];
  const resolvePrevUpRatioPct = (day) => {
    const direct = finiteNumber(day?.upRatioPct ?? day?.breadthUpRatioPct);
    if (direct !== null) return direct;
    const pUp = finiteNumber(day?.upCount ?? day?.breadth?.up);
    const pDown = finiteNumber(day?.downCount ?? day?.breadth?.down);
    if (pUp !== null && pDown !== null && pUp + pDown > 0) {
      return roundMetric((pUp / (pUp + pDown)) * 100, 1);
    }
    return null;
  };
  const priorUpRatioPct = resolvePrevUpRatioPct(sortedPrev[0]);
  let consecutiveClimaxDays = upRatioPct !== null && upRatioPct >= 78 ? 1 : 0;
  if (consecutiveClimaxDays > 0) {
    for (const day of sortedPrev) {
      const prevPct = resolvePrevUpRatioPct(day);
      if (prevPct !== null && prevPct >= 78) consecutiveClimaxDays++;
      else break;
    }
  }
  if (upRatio === null && idxAvg === null) {
    return {
      available: false,
      score: 50,
      cycle: '情绪待核验',
      tone: 'neutral',
      positionCapPct: 40,
      upRatioPct: null,
      priorUpRatioPct,
      consecutiveClimaxDays: 0,
      upLimit: null,
      downLimit: null,
      openedLimitRate: null,
      up5: null,
      down5: null,
      relayState: limitUpSentiment?.state || '待核验',
      strategyGate: {
        quadrant: 'Q3',
        key: 'data-pending-observation',
        label: '环境待核验·谨慎观察',
        tone: 'neutral',
        allowMomentumNewEntry: true,
        momentumQuota: 6,
        momentumPerSector: 2,
        requireSectorInflow: true,
        downgradeStrictToWatch: false,
        blockDefensiveStrict: false,
        strictMaxChangePct: 5,
        allowShortRebound: false,
        reason: '大盘宽度与主力流向待核验，维持限额观察纪律'
      },
      routingAdvice: '等待大盘宽度与涨跌停数据返回后再执行新仓决策',
      summary: '大盘宽度与情绪指标暂不可用，维持防守观察'
    };
  }
  const breadthScore = upRatio !== null ? clampRecommendationScore(upRatio * 100) : clampRecommendationScore(50 + (idxAvg || 0) * 14);
  const limitDiffScore = upLimit !== null && downLimit !== null
    ? clampRecommendationScore(50 + Math.min(35, (upLimit - downLimit * 2.2) * 0.6))
    : up5 !== null && down5 !== null
      ? clampRecommendationScore(50 + Math.min(35, (up5 - down5) * 0.15))
      : breadthScore;
  const relayBase = limitUpSentiment?.available
    ? clampRecommendationScore(55 + Number(limitUpSentiment.avgChangePct || 0) * 9 - Number(limitUpSentiment.nukeRatePct || 0) * 0.9)
    : 52;
  const relayScore = openedLimitRate !== null
    ? clampRecommendationScore(relayBase - Math.max(0, openedLimitRate - 25) * 0.55)
    : relayBase;
  const capScore = marketCapitalFlow?.available ? Number(marketCapitalFlow.score || 50) : 50;
  const score = clampRecommendationScore(breadthScore * 0.36 + limitDiffScore * 0.24 + relayScore * 0.2 + capScore * 0.2);

  let cycle = '良性轮动期';
  let tone = 'positive';
  let positionCapPct = 60;
  let routingAdvice = '存量轮动格局，遵循买蓄势不追高潮：优先主线模块前排首次缩量回踩与接近突破标的';

  if ((upRatio !== null && upRatio < 0.25) || (downLimit !== null && downLimit >= 35) || (down5 !== null && down5 >= 240 && (upRatio ?? 0.5) < 0.35)) {
    cycle = '冰点恐慌期';
    tone = 'negative';
    positionCapPct = 25;
    routingAdvice = '情绪冰点防守期：严禁盘中追涨与高位接力，仅轻仓跟踪主线抗跌容量中军或尾盘超跌首修复';
  } else if ((upRatio !== null && upRatio < 0.43) || limitUpSentiment?.state === '退潮核按钮预警'
    || (openedLimitRate !== null && openedLimitRate >= 38 && (upRatio ?? 0.5) < 0.52)
    || marketCapitalFlow?.state === '主力恐慌性流出') {
    cycle = '分化退潮期';
    tone = 'warning';
    positionCapPct = 40;
    routingAdvice = '情绪退潮分化期：坚决回避退潮模块与后排跟风杂毛，聚焦真实资金净流入模块核心龙头的低吸买点';
  } else if (upRatio !== null && upRatio >= 0.74 && ((upLimit ?? 0) >= 80 || (up5 ?? 0) >= 220)) {
    cycle = '高潮亢奋期';
    tone = 'warning';
    positionCapPct = consecutiveClimaxDays >= 2 ? 35 : 60;
    routingAdvice = consecutiveClimaxDays >= 2
      ? '二连高潮一致透支期：历史次日强分歧概率极高，已清空强势追涨新开仓配额，以持仓锁利与次日分歧低吸观察为主'
      : '普涨高潮防兑现期：历史高潮次日T+1延续率偏低，持仓锁利为主，午后严禁追高后排补涨股';
  } else if (upRatio !== null && upRatio >= 0.58 && (marketCapitalFlow?.totalMainNetInflow > 0 || ((upLimit ?? 0) >= 55 && (downLimit ?? 0) <= 10))) {
    cycle = '主升活跃期';
    tone = 'positive';
    positionCapPct = 80;
    routingAdvice = '资金与情绪共振主升期：围绕主线领涨模块的板块龙头、容量中军与放量突破确认股积极布局';
  }

  const totalFlow = marketCapitalFlow?.available ? finiteNumber(marketCapitalFlow.totalMainNetInflow) : null;
  let strategyGate;
  if (upRatio !== null && upRatio < 0.45 && ((totalFlow !== null && totalFlow < 0) || ((openedLimitRate ?? 0) >= 40 && (downLimit ?? 0) >= 15))) {
    strategyGate = {
      quadrant: 'Q1',
      key: 'weak-outflow-halt',
      label: 'Q1 弱市失血熔断',
      tone: 'negative',
      allowMomentumNewEntry: false,
      momentumQuota: 0,
      momentumPerSector: 0,
      requireSectorInflow: true,
      downgradeStrictToWatch: true,
      blockDefensiveStrict: true,
      strictMaxChangePct: 5,
      allowShortRebound: false,
      reason: '弱市下跌扩散且全市场主力净流出（或高炸板跌停放大），熔断强势追涨并降级稳健推荐为观察'
    };
  } else if (consecutiveClimaxDays >= 2 || (upRatio !== null && upRatio >= 0.78 && Number(limitUpSentiment?.avgChangePct || 0) >= 6 && (upLimit ?? 0) >= 180)) {
    strategyGate = {
      quadrant: 'Q4',
      key: 'consecutive-climax-halt',
      label: 'Q4 二连高潮防追高熔断',
      tone: 'warning',
      allowMomentumNewEntry: false,
      momentumQuota: 0,
      momentumPerSector: 0,
      requireSectorInflow: true,
      downgradeStrictToWatch: false,
      blockDefensiveStrict: false,
      strictMaxChangePct: 3.5,
      allowShortRebound: false,
      reason: '连续高潮一致透支，清空强势追踪新开仓配额并收紧追高上限至+3.5%，仅持仓锁利与次日分歧观察'
    };
  } else if (upRatio !== null && upRatio < 0.45 && totalFlow !== null && totalFlow > 0 && (downLimit ?? 0) < 15) {
    strategyGate = {
      quadrant: 'Q2',
      key: 'freeze-reversal-inflow',
      label: 'Q2 冰点主力先行转强',
      tone: 'positive',
      allowMomentumNewEntry: true,
      momentumQuota: 12,
      momentumPerSector: 3,
      requireSectorInflow: true,
      downgradeStrictToWatch: false,
      blockDefensiveStrict: true,
      strictMaxChangePct: 5,
      allowShortRebound: true,
      reason: '盘面虽未普涨但主力率先净流入且跌停骤减，精选主力净流入主线前排（≤12只/单行业≤3只），屏蔽逆势防御板块'
    };
  } else {
    const isClimaxDay1 = upRatio !== null && upRatio >= 0.74;
    strategyGate = {
      quadrant: 'Q3',
      key: isClimaxDay1 ? 'climax-day1-focus' : 'mainline-rotation',
      label: isClimaxDay1 ? 'Q3 高潮首日聚焦主线' : 'Q3 主线轮动精选',
      tone: 'positive',
      allowMomentumNewEntry: true,
      momentumQuota: 12,
      momentumPerSector: 3,
      requireSectorInflow: true,
      downgradeStrictToWatch: false,
      blockDefensiveStrict: upRatio !== null && upRatio < 0.40,
      strictMaxChangePct: 5,
      allowShortRebound: true,
      reason: '情绪与资金良性共振，聚焦当日主力净流入主线龙头与容量中军（单日≤12只/单行业≤3只，已剔除北交所高波动）'
    };
  }

  const parts = [
    `${cycle}（情绪温度${score}/100，建议总仓位≤${positionCapPct}%）`,
    consecutiveClimaxDays >= 2 ? `连续高潮${consecutiveClimaxDays}日` : '',
    upRatioPct !== null ? `上涨率${upRatioPct}%` : '',
    upLimit !== null && downLimit !== null ? `涨跌停${upLimit}:${downLimit}` : '',
    openedLimitRate !== null ? `封板炸板率${openedLimitRate}%` : '',
    limitUpSentiment?.available ? `昨涨停溢价${signedPercent(limitUpSentiment.avgChangePct)}/核按钮${limitUpSentiment.nukeRatePct}%` : ''
  ].filter(Boolean);
  return {
    available: true,
    score,
    cycle,
    tone,
    positionCapPct,
    upRatioPct,
    priorUpRatioPct,
    consecutiveClimaxDays,
    upLimit,
    downLimit,
    openedLimitRate,
    up5,
    down5,
    relayState: limitUpSentiment?.state || '常态',
    strategyGate,
    routingAdvice,
    summary: parts.join(' · ')
  };
}

function evaluateStockModuleAndLeader(stock = {}, sectors = [], themeRegimes = []) {
  const code = String(stock?.code || '').slice(-6);
  const profiles = stock?.rotationProfiles?.length ? stock.rotationProfiles : resolveStockRotationProfiles(stock, sectors);
  const industryName = normalizeSectorCapitalName(resolveRecommendationIndustry(stock));
  const primaryModule = profiles.find(row => row.boardType === 'industry' && normalizeSectorCapitalName(row.name) === industryName)
    || profiles[0]
    || (sectors || []).find(row => industryName && industryName !== '行业待确认' && normalizeSectorCapitalName(row.name) === industryName)
    || null;
  const activeConcepts = [
    ...(stock?.themeRegimes || themeRegimes || []).filter(t => t?.boardType === 'concept' && (!t.memberCodes || t.memberCodes.includes(code))).map(t => t.name),
    ...profiles.filter(p => p.boardType === 'concept').map(p => p.name)
  ].filter(Boolean);
  const conceptModules = [...new Set(activeConcepts)].slice(0, 4);

  if (!primaryModule) {
    return {
      available: false,
      moduleName: industryName && industryName !== '行业待确认' ? industryName : '模块待确认',
      conceptModules,
      moduleStatus: '模块待匹配',
      modulePhase: '待核验',
      moduleScore: null,
      moduleNetInflow: null,
      moduleChangePct: null,
      moduleUpRatioPct: null,
      isLeader: false,
      role: '独立个股观察',
      tier: 'follower',
      rankByChange: null,
      rankByAmount: null,
      memberCount: null,
      excessVsModulePct: null,
      benchmarkLeaders: [],
      scoreAdjustment: 0,
      summary: `${industryName || '所属模块'}暂无完整同业资金与广度横截面，按个股自身量价独立评估`
    };
  }

  const modScore = finiteNumber(primaryModule.rotationScore) ?? finiteNumber(primaryModule.score) ?? 50;
  const modInflow = !primaryModule.capitalEstimated && !primaryModule.capitalStale ? finiteNumber(primaryModule.mainNetInflow) : null;
  const modChange = finiteNumber(primaryModule.changePct) ?? finiteNumber(primaryModule.averageChangePct);
  const modUpRatio = finiteNumber(primaryModule.upRatio);
  const trendWeak = assessSectorCapitalTrend(primaryModule).weakening || Boolean(primaryModule.rotationIntraday?.retreating);
  let moduleStatus = '存量轮动模块';
  if (trendWeak || (modInflow !== null && modInflow < 0 && modScore < 44)) moduleStatus = '资金退潮模块';
  else if ((modInflow !== null ? modInflow > 0 : modScore >= 70) && modScore >= 68
    && !primaryModule.participation?.divergent && (primaryModule.exTop3UpRatio == null || primaryModule.exTop3UpRatio >= 0.48)) {
    moduleStatus = '主线领涨模块';
  } else if (modInflow !== null && modInflow > 0 && modScore >= 56) {
    moduleStatus = '资金回流模块';
  }

  const stockChange = finiteNumber(stock?.changePct);
  const stockAmount = finiteNumber(stock?.amount);
  const peerChanges = Array.isArray(primaryModule.changes) ? primaryModule.changes.filter(v => finiteNumber(v) !== null) : [];
  const peerAmounts = Array.isArray(primaryModule.amounts) ? primaryModule.amounts.filter(v => finiteNumber(v) !== null) : [];
  const memberCount = peerChanges.length || Number(primaryModule.count || primaryModule.memberCodes?.length || 0) || null;
  const rankByChange = stockChange !== null && peerChanges.length >= 3
    ? 1 + peerChanges.filter(v => v > stockChange + 1e-6).length : null;
  const rankByAmount = stockAmount !== null && peerAmounts.length >= 3
    ? 1 + peerAmounts.filter(v => v > stockAmount + 1).length : null;
  const excessVsModulePct = stockChange !== null && modChange !== null ? roundMetric(stockChange - modChange, 2) : null;

  const leaders = primaryModule.moduleLeaders || {};
  const benchmarkLeaders = [
    leaders.momentumLeader?.name ? { type: '领涨龙头', ...leaders.momentumLeader } : (primaryModule.leader ? { type: '领涨代表', code: '', name: primaryModule.leader, changePct: null } : null),
    leaders.capacityLeader?.name && leaders.capacityLeader.code !== leaders.momentumLeader?.code ? { type: '容量中军', ...leaders.capacityLeader } : null,
    leaders.capitalLeader?.name && ![leaders.momentumLeader?.code, leaders.capacityLeader?.code].includes(leaders.capitalLeader.code) ? { type: '资金龙头', ...leaders.capitalLeader } : null
  ].filter(Boolean);

  let role = '板块中位跟随';
  let tier = 'follower';
  let isLeader = false;
  if (code && leaders.momentumLeader?.code === code) {
    role = '板块领涨龙头';
    tier = 'leader';
    isLeader = true;
  } else if (code && leaders.capacityLeader?.code === code && (stockChange === null || stockChange >= -0.8)) {
    role = '板块容量中军';
    tier = 'leader';
    isLeader = true;
  } else if (code && (leaders.capitalLeader?.code === code || primaryModule.memberCapital?.topCode === code) && Number(primaryModule.memberCapital?.topPositiveInflow ?? leaders.capitalLeader?.mainNetInflow ?? 1) > 0) {
    role = '板块资金龙头';
    tier = 'leader';
    isLeader = true;
  } else if (primaryModule.leader && stock?.name && cleanStockName(primaryModule.leader) === cleanStockName(stock.name) && (stockChange === null || stockChange > 0)) {
    role = '板块领涨龙头';
    tier = 'leader';
    isLeader = true;
  } else if (rankByChange !== null && memberCount >= 5 && rankByChange <= Math.max(2, Math.ceil(memberCount * 0.1))
    && (rankByAmount === null || rankByAmount <= Math.max(4, Math.ceil(memberCount * 0.25))) && (stockChange ?? 0) >= 1) {
    role = rankByChange === 1 ? '板块领涨龙头' : '板块前排核心';
    tier = rankByChange === 1 ? 'leader' : 'core';
    isLeader = rankByChange === 1 || (rankByChange <= 2 && (rankByAmount ?? 99) <= 2);
  } else if ((excessVsModulePct !== null && excessVsModulePct >= 1.2)
    || (rankByChange !== null && memberCount >= 5 && rankByChange <= Math.ceil(memberCount * 0.3))) {
    role = moduleStatus === '资金退潮模块' && (stockChange ?? 0) >= 1.5 ? '逆势抗跌前排' : '板块前排强势';
    tier = 'core';
  } else if ((excessVsModulePct !== null && excessVsModulePct <= -1.5)
    || (rankByChange !== null && memberCount >= 5 && rankByChange > Math.ceil(memberCount * 0.75))) {
    role = '板块后排掉队';
    tier = 'laggard';
  }

  let scoreAdjustment = 0;
  if (['主线领涨模块', '资金回流模块'].includes(moduleStatus)) {
    scoreAdjustment = tier === 'leader' ? 6 : tier === 'core' ? 3 : tier === 'laggard' ? -6 : 0;
  } else if (moduleStatus === '资金退潮模块') {
    scoreAdjustment = tier === 'leader' ? -2 : tier === 'core' ? -4 : -8;
  } else {
    scoreAdjustment = tier === 'leader' ? 4 : tier === 'core' ? 2 : tier === 'laggard' ? -4 : 0;
  }

  const rankText = rankByChange !== null && memberCount
    ? `模块内涨幅第${rankByChange}/${memberCount}名${rankByAmount !== null ? `、成交额第${rankByAmount}名` : ''}`
    : excessVsModulePct !== null ? `较模块均值${signedPercent(excessVsModulePct)}` : '';
  const benchmarkText = benchmarkLeaders.length
    ? `模块标杆：${benchmarkLeaders.map(b => `${b.type}${b.name}${b.changePct != null ? `(${signedPercent(b.changePct)})` : ''}`).join('、')}`
    : '';
  return {
    available: true,
    moduleName: primaryModule.name,
    conceptModules,
    moduleStatus,
    modulePhase: primaryModule.rotationPhase?.phase || primaryModule.rotationState || '轮动观察',
    moduleScore: roundMetric(modScore, 0),
    moduleNetInflow: modInflow,
    moduleChangePct: modChange !== null ? roundMetric(modChange, 2) : null,
    moduleUpRatioPct: modUpRatio !== null ? roundMetric(modUpRatio * 100, 0) : null,
    isLeader,
    role,
    tier,
    rankByChange,
    rankByAmount,
    memberCount,
    excessVsModulePct,
    benchmarkLeaders,
    scoreAdjustment,
    summary: `${primaryModule.name}（${moduleStatus} · 评分${Math.round(modScore)}${modInflow !== null ? ` · 主力${modInflow >= 0 ? '净流入' : '净流出'}${formatCapitalAmount(Math.abs(modInflow))}` : ''}）｜个股定位：${role}${rankText ? `（${rankText}）` : ''}${benchmarkText ? `；${benchmarkText}` : ''}`
  };
}

function getPolicyAnomalyRuleSpec(code, name = '') {
  const clean = String(code || '').slice(-6);
  const isST = /^(?:\*?ST|S\*ST|SST)/i.test(String(name || '').trim());
  if (/^68[89]/.test(clean)) {
    return {
      code: clean, board: '科创板', isST, limitPct: 20,
      threshold3: 30, severe10Up: 100, severe10Down: -50, severe10Count: 3,
      severe30Up: 200, severe30Down: -70,
      benchmarkKey: 'star', benchmarkName: '科创50', proxyName: '创业板指'
    };
  }
  if (/^30[01]/.test(clean)) {
    return {
      code: clean, board: '创业板', isST, limitPct: 20,
      threshold3: 30, severe10Up: 100, severe10Down: -50, severe10Count: 3,
      severe30Up: 200, severe30Down: -70,
      benchmarkKey: 'chinext', benchmarkName: '创业板综', proxyName: '创业板指'
    };
  }
  if (/^(920|8|4)/.test(clean)) {
    return {
      code: clean, board: '北交所', isST, limitPct: 30,
      threshold3: 40, severe10Up: 100, severe10Down: -50, severe10Count: 3,
      severe30Up: 200, severe30Down: -70,
      benchmarkKey: 'bse', benchmarkName: '北证50', proxyName: '上证指数'
    };
  }
  const isSH = clean.startsWith('60') || clean.startsWith('68');
  return {
    code: clean,
    board: isSH ? '沪主板' : '深主板',
    isST,
    limitPct: isST ? 5 : 10,
    threshold3: isST ? 12 : 20,
    severe10Up: 100,
    severe10Down: -50,
    severe10Count: 4,
    severe30Up: 200,
    severe30Down: -70,
    benchmarkKey: isSH ? 'shMain' : 'szMain',
    benchmarkName: isSH ? '上证A指' : '深证A指',
    proxyName: isSH ? '上证指数' : '深证成指'
  };
}

function evaluatePolicyRiskAnomaly(subject = {}, { history = null, benchmarkHistories = null, indices = null } = {}) {
  const code = String(subject?.code || '').slice(-6);
  const spec = getPolicyAnomalyRuleSpec(code, subject?.name || '');
  const livePrice = finiteNumber(subject?.price ?? subject?.analysis?.latestPrice);
  const livePrevClose = finiteNumber(subject?.prevClose);
  const liveChangePct = finiteNumber(subject?.changePct);
  const liveTradeDate = String(subject?.tradeDate || subject?.analysis?.tradeDate || '').slice(0, 10);

  let bars = Array.isArray(history)
    ? history.filter(row => row && finiteNumber(row.close) > 0).map(row => ({
        date: String(row.date || '').slice(0, 10),
        close: Number(row.close),
        upperLimit: finiteNumber(row.upperLimit)
      }))
    : [];

  if (livePrice > 0) {
    if (!bars.length && livePrevClose > 0) {
      bars = [
        { date: '', close: livePrevClose, upperLimit: null },
        { date: liveTradeDate, close: livePrice, upperLimit: finiteNumber(subject?.upperLimit) }
      ];
    } else if (bars.length) {
      const last = bars[bars.length - 1];
      if (!liveTradeDate || !last.date || liveTradeDate === last.date) {
        bars[bars.length - 1] = { ...last, date: liveTradeDate || last.date, close: livePrice };
      } else if (liveTradeDate > last.date) {
        bars.push({ date: liveTradeDate, close: livePrice, upperLimit: finiteNumber(subject?.upperLimit) });
      }
    }
  }

  const benchEntry = benchmarkHistories?.[spec.benchmarkKey] || null;
  const benchMap = benchEntry?.dailyChangePctByDate || {};
  let benchMatchCount = 0;
  const resolveLiveIndexPct = () => {
    if (!Array.isArray(indices) || !indices.length) return null;
    if (spec.benchmarkKey === 'shMain' || spec.benchmarkKey === 'bse') {
      return finiteNumber(indices.find(r => /000002|000001|上证/.test(`${r?.code || ''}${r?.name || ''}`))?.changePct);
    }
    if (spec.benchmarkKey === 'szMain') {
      return finiteNumber(indices.find(r => /399107|399001|深证/.test(`${r?.code || ''}${r?.name || ''}`))?.changePct);
    }
    return finiteNumber(indices.find(r => /399102|000688|399006|创业|科创/.test(`${r?.code || ''}${r?.name || ''}`))?.changePct);
  };
  const liveIdxPct = resolveLiveIndexPct();

  const daily = [];
  const startIdx = Math.max(1, bars.length - 32);
  for (let i = startIdx; i < bars.length; i++) {
    const prev = bars[i - 1]?.close;
    const cur = bars[i]?.close;
    if (!(prev > 0) || !(cur > 0)) continue;
    const d = bars[i]?.date || '';
    const sp = (cur / prev - 1) * 100;
    let ip = d && finiteNumber(benchMap[d]) !== null ? Number(benchMap[d]) : null;
    if (ip === null && i === bars.length - 1 && liveIdxPct !== null && (!liveTradeDate || !d || d === liveTradeDate)) {
      ip = liveIdxPct;
    }
    if (ip !== null) benchMatchCount++;
    else ip = 0;
    daily.push({ date: d, close: cur, prevClose: prev, stockPct: sp, indexPct: ip, devPct: sp - ip });
  }

  // Fallback for single-day live quote without history bars
  if (!daily.length && liveChangePct !== null) {
    const ip = liveIdxPct !== null ? liveIdxPct : 0;
    if (liveIdxPct !== null) benchMatchCount++;
    daily.push({
      date: liveTradeDate,
      close: livePrice || 0,
      prevClose: livePrevClose || (livePrice > 0 && liveChangePct > -99 ? livePrice / (1 + liveChangePct / 100) : 0),
      stockPct: liveChangePct,
      indexPct: ip,
      devPct: liveChangePct - ip
    });
  }

  const benchmarkSourceName = benchEntry?.name || (liveIdxPct !== null ? `${spec.proxyName}(实时代理)` : '指数未匹配(按0%计)');
  const benchmarkIsProxy = benchEntry ? Boolean(benchEntry.isProxy) : true;
  const benchmarkMatched = benchMatchCount > 0;

  const calcWindow = (slice) => {
    if (!slice.length) return { sCum: 0, iCum: 0, dev: 0 };
    const sCum = (slice.reduce((acc, x) => acc * (1 + x.stockPct / 100), 1) - 1) * 100;
    const iCum = (slice.reduce((acc, x) => acc * (1 + x.indexPct / 100), 1) - 1) * 100;
    return { sCum, iCum, dev: sCum - iCum };
  };
  const calcRequiredPct = (sCumBase, iCumBase, targetDev) => {
    const denom = 1 + sCumBase / 100;
    if (!(denom > 0.01)) return null;
    return roundMetric((((1 + iCumBase / 100 + targetDev / 100) / denom) - 1) * 100, 2);
  };
  const calcBoards = (reqPct, limitPct = spec.limitPct) => {
    if (reqPct === null || !Number.isFinite(reqPct) || reqPct <= 0) return 0;
    return roundMetric(Math.log(1 + reqPct / 100) / Math.log(1 + limitPct / 100), 1);
  };

  const n = daily.length;
  const latestBar = n ? daily[n - 1] : null;
  const latestClose = latestBar?.close || livePrice || null;
  const todayPrevClose = latestBar?.prevClose || livePrevClose || null;
  const todayStockPct = latestBar ? latestBar.stockPct : (liveChangePct ?? 0);
  const todayIndexPct = latestBar ? latestBar.indexPct : (liveIdxPct ?? 0);

  // Rolling 3-day window (including today) & prior 2-day base (for "how much more today to trigger")
  const d3 = calcWindow(daily.slice(-3));
  const d2Current = calcWindow(daily.slice(-2));
  const prior2Slice = daily.slice(Math.max(0, n - 3), Math.max(0, n - 1));
  const d2Prior = calcWindow(prior2Slice);

  const dev3 = roundMetric(d3.dev, 2);
  const dev2 = roundMetric(d2Current.dev, 2);
  const triggered3Up = n >= 1 && dev3 >= spec.threshold3;
  const triggered3Down = n >= 1 && dev3 <= -spec.threshold3;
  const triggered3 = triggered3Up || triggered3Down;

  // Today intraday remaining distance to hit 3-day trigger at today's close
  const todayTargetUpPct = calcRequiredPct(d2Prior.sCum, ((1 + d2Prior.iCum / 100) * (1 + todayIndexPct / 100) - 1) * 100, spec.threshold3);
  const todayRemainUpPct = todayTargetUpPct !== null ? roundMetric(todayTargetUpPct - todayStockPct, 2) : null;
  const todayTriggerUpPrice = todayPrevClose && todayTargetUpPct !== null ? roundMetric(todayPrevClose * (1 + todayTargetUpPct / 100), 2) : null;

  // Next trading day (T+1) required change to trigger 3-day policy anomaly (assuming index flat = 0%)
  const nextDayTriggerUpPct = calcRequiredPct(d2Current.sCum, d2Current.iCum, spec.threshold3);
  const nextDayTriggerDownPct = calcRequiredPct(d2Current.sCum, d2Current.iCum, -spec.threshold3);
  const nextDayTriggerUpPrice = latestClose && nextDayTriggerUpPct !== null ? roundMetric(latestClose * (1 + nextDayTriggerUpPct / 100), 2) : null;
  const nextDayTriggerDownPrice = latestClose && nextDayTriggerDownPct !== null ? roundMetric(latestClose * (1 + nextDayTriggerDownPct / 100), 2) : null;

  const near3Up = !triggered3 && nextDayTriggerUpPct !== null && nextDayTriggerUpPct > 0 && nextDayTriggerUpPct <= spec.limitPct;
  const near3Down = !triggered3 && nextDayTriggerDownPct !== null && nextDayTriggerDownPct < 0 && Math.abs(nextDayTriggerDownPct) <= spec.limitPct;

  // 10-day same-direction trigger count (non-overlapping reset per exchange rule)
  const slice10 = daily.slice(-10);
  let triggers10Up = 0;
  let triggers10Down = 0;
  let upSegStart = 0;
  let dnSegStart = 0;
  for (let i = 0; i < slice10.length; i++) {
    const upStart = Math.max(upSegStart, i - 2);
    const upWin = calcWindow(slice10.slice(upStart, i + 1));
    if (upWin.dev >= spec.threshold3) {
      triggers10Up++;
      upSegStart = i + 1;
    }
    const dnStart = Math.max(dnSegStart, i - 2);
    const dnWin = calcWindow(slice10.slice(dnStart, i + 1));
    if (dnWin.dev <= -spec.threshold3) {
      triggers10Down++;
      dnSegStart = i + 1;
    }
  }
  const maxTriggers10 = Math.max(triggers10Up, triggers10Down);
  const triggeredSev10Count = maxTriggers10 >= spec.severe10Count;

  // 10-day cumulative deviation (+100% / -50%)
  const d10 = calcWindow(slice10);
  const d9 = calcWindow(daily.slice(-9));
  const dev10 = roundMetric(d10.dev, 2);
  const triggeredSev10Up = dev10 >= spec.severe10Up;
  const triggeredSev10Down = dev10 <= spec.severe10Down;
  const nextDaySev10UpPct = calcRequiredPct(d9.sCum, d9.iCum, spec.severe10Up);
  const nextDaySev10DownPct = calcRequiredPct(d9.sCum, d9.iCum, spec.severe10Down);
  const nextDaySev10UpPrice = latestClose && nextDaySev10UpPct !== null ? roundMetric(latestClose * (1 + nextDaySev10UpPct / 100), 2) : null;
  const sev10UpBoardsLeft = calcBoards(nextDaySev10UpPct);

  // 30-day cumulative deviation (+200% / -70%)
  const d30 = calcWindow(daily.slice(-30));
  const d29 = calcWindow(daily.slice(-29));
  const dev30 = roundMetric(d30.dev, 2);
  const triggeredSev30Up = dev30 >= spec.severe30Up;
  const triggeredSev30Down = dev30 <= spec.severe30Down;
  const nextDaySev30UpPct = calcRequiredPct(d29.sCum, d29.iCum, spec.severe30Up);
  const nextDaySev30DownPct = calcRequiredPct(d29.sCum, d29.iCum, spec.severe30Down);
  const nextDaySev30UpPrice = latestClose && nextDaySev30UpPct !== null ? roundMetric(latestClose * (1 + nextDaySev30UpPct / 100), 2) : null;
  const sev30UpBoardsLeft = calcBoards(nextDaySev30UpPct);

  const isSevereTriggered = triggeredSev10Up || triggeredSev10Down || triggeredSev10Count || triggeredSev30Up || triggeredSev30Down;
  const isTriggered = isSevereTriggered || triggered3;
  const nearSev10 = !isSevereTriggered && ((nextDaySev10UpPct !== null && nextDaySev10UpPct > 0 && sev10UpBoardsLeft <= 3) || (spec.severe10Count - maxTriggers10 === 1 && near3Up));
  const nearSev30 = !isSevereTriggered && nextDaySev30UpPct !== null && nextDaySev30UpPct > 0 && sev30UpBoardsLeft <= 3;
  const isNear = !isTriggered && (near3Up || near3Down || nearSev10 || nearSev30);

  const status = isTriggered ? 'triggered' : isNear ? 'near' : 'normal';
  const badgeActive = isTriggered || isNear;
  const badgeTone = isTriggered ? 'policy-triggered' : isNear ? 'policy-near' : 'none';

  const primaryType = isSevereTriggered
    ? '已触发交易所严重异常波动'
    : triggered3Up
      ? '已触发3日上涨政策异动'
      : triggered3Down
        ? '已触发3日下跌政策异动'
        : near3Up
          ? '临近3日上涨政策异动（1板内）'
          : near3Down
            ? '临近3日下跌政策异动（1板内）'
            : (nearSev10 || nearSev30)
              ? '临近严重异常波动监管线'
              : '未触发政策监控异动';

  const nextUpDesc = nextDayTriggerUpPct === null
    ? '样本不足暂不可测算'
    : nextDayTriggerUpPct <= 0
      ? `已越过+3日线（按2日偏离${signedPercent(dev2)}测算，次日不跌超${Math.abs(nextDayTriggerUpPct).toFixed(2)}%仍满足触发条件）`
      : `次日再涨 +${nextDayTriggerUpPct.toFixed(2)}%${nextDayTriggerUpPrice ? `（目标价 ¥${nextDayTriggerUpPrice.toFixed(2)}）` : ''}即触发`;

  const todayRemainText = !triggered3 && todayRemainUpPct !== null && todayRemainUpPct > 0 && todayRemainUpPct <= spec.limitPct
    ? `今日收盘若再拉升 +${todayRemainUpPct.toFixed(2)}%${todayTriggerUpPrice ? `（¥${todayTriggerUpPrice.toFixed(2)}）` : ''}即触发；`
    : '';

  const sev10RemainText = triggeredSev10Up
    ? '已触发10日+100%严重异动'
    : nextDaySev10UpPct !== null
      ? `距10日+100%严重异动差 ${nextDaySev10UpPct >= 0 ? '+' : ''}${nextDaySev10UpPct.toFixed(1)}%（约 ${sev10UpBoardsLeft} 个涨停）`
      : '待补充';

  const sev30RemainText = triggeredSev30Up
    ? '已触发30日+200%严重异动'
    : nextDaySev30UpPct !== null
      ? `距30日+200%严重异动差 ${nextDaySev30UpPct >= 0 ? '+' : ''}${nextDaySev30UpPct.toFixed(1)}%（约 ${sev30UpBoardsLeft} 个涨停）`
      : '待补充';

  const distanceSummary = status === 'triggered'
    ? `【${primaryType}】${spec.board}近3日偏离 ${signedPercent(dev3)}（阈值 ±${spec.threshold3}%）；按滚动2日偏离 ${signedPercent(dev2)} 测算，${nextUpDesc}；${sev10RemainText}`
    : status === 'near'
      ? `【政策异动临近预警】${spec.board}近3日偏离 ${signedPercent(dev3)}（阈值 ±${spec.threshold3}%），${todayRemainText}${near3Down && !near3Up ? `次日再跌 ${nextDayTriggerDownPct.toFixed(2)}%（¥${nextDayTriggerDownPrice?.toFixed(2) ?? '--'}）即触发下跌异动` : nextUpDesc}；${sev10RemainText}`
      : `未触发政策监控异动（${spec.board}3日偏离 ${signedPercent(dev3)} / 阈值 ±${spec.threshold3}%）；${nextUpDesc}；${sev10RemainText}`;

  const tPlusOneRisk = status === 'triggered'
    ? `该股已触发${spec.board}政策风控异动监控（${primaryType}）！交易所可能重点监控或要求停牌核查，短期极易引发监管降温与剧烈分歧，A股T+1严格控制追高仓位`
    : status === 'near'
      ? `距离触发${spec.board}政策监控异动不足 1 个涨停板（${nextUpDesc}），资金往往在触线前夕兑现或借异动博弈分歧，T+1谨防触线回落`
      : `当前距${spec.board} 3日/10日/30日政策风控异动红线尚有空间（${nextUpDesc}），无交易所监管异动掣肘`;

  const signals = badgeActive ? [{
    code: status === 'triggered' ? 'policy-anomaly-triggered' : 'policy-anomaly-near',
    category: '政策风控',
    label: primaryType,
    tone: status === 'triggered' ? 'negative' : 'warning',
    metric: `3日偏离 ${signedPercent(dev3)} · ${nextUpDesc}`,
    threshold: `${spec.board} 3日±${spec.threshold3}% / 10日+100%,-50% / 30日+200%,-70%`,
    implication: tPlusOneRisk
  }] : [];

  const rules = [
    {
      key: 'dev3',
      label: '连续3日异常波动',
      benchmark: `${benchmarkSourceName}${benchmarkMatched ? '' : '(缺日线按绝对涨跌)'}`,
      measured: `${signedPercent(dev3)}（近2日 ${signedPercent(dev2)}）`,
      threshold: `±${spec.threshold3}%`,
      distanceText: triggered3 ? `已触发（超出 ${roundMetric(Math.abs(dev3) - spec.threshold3, 2)}%） · ${nextUpDesc}` : `${todayRemainText}${nextUpDesc}`,
      triggered: triggered3,
      near: near3Up || near3Down
    },
    {
      key: 'count10',
      label: '10日同向异动次数',
      benchmark: `${spec.board}规则（${spec.severe10Count}次封顶）`,
      measured: `上涨 ${triggers10Up} 次 / 下跌 ${triggers10Down} 次`,
      threshold: `≥${spec.severe10Count} 次触发严重异动`,
      distanceText: triggeredSev10Count ? '已触发严重异动' : `还差 ${spec.severe10Count - maxTriggers10} 次同向3日异动`,
      triggered: triggeredSev10Count,
      near: spec.severe10Count - maxTriggers10 === 1
    },
    {
      key: 'dev10',
      label: '连续10日严重异动',
      benchmark: benchmarkSourceName,
      measured: `${signedPercent(dev10)}`,
      threshold: `+${spec.severe10Up}% / ${spec.severe10Down}%`,
      distanceText: `${sev10RemainText}${nextDaySev10UpPrice ? `（约 ¥${nextDaySev10UpPrice.toFixed(2)}）` : ''}`,
      triggered: triggeredSev10Up || triggeredSev10Down,
      near: nearSev10
    },
    {
      key: 'dev30',
      label: '连续30日严重异动',
      benchmark: benchmarkSourceName,
      measured: `${signedPercent(dev30)}`,
      threshold: `+${spec.severe30Up}% / ${spec.severe30Down}%`,
      distanceText: `${sev30RemainText}${nextDaySev30UpPrice ? `（约 ¥${nextDaySev30UpPrice.toFixed(2)}）` : ''}`,
      triggered: triggeredSev30Up || triggeredSev30Down,
      near: nearSev30
    }
  ];

  return {
    available: n >= 1,
    historyBarsCount: bars.length,
    board: spec.board,
    isST: spec.isST,
    limitPct: spec.limitPct,
    benchmarkKey: spec.benchmarkKey,
    benchmarkName: benchmarkSourceName,
    officialBenchmarkName: spec.benchmarkName,
    benchmarkIsProxy,
    benchmarkMatched,
    status,
    badgeActive,
    badgeTone,
    isTriggered,
    isSevereTriggered,
    isNear,
    primaryType,
    distanceSummary,
    tPlusOneRisk,
    signals,
    rules,
    metrics: {
      threshold3: spec.threshold3,
      severe10Count: spec.severe10Count,
      severe10Up: spec.severe10Up,
      severe10Down: spec.severe10Down,
      severe30Up: spec.severe30Up,
      severe30Down: spec.severe30Down,
      dev3,
      dev2,
      dev10,
      dev30,
      triggers10Up,
      triggers10Down,
      todayRemainUpPct,
      todayTriggerUpPrice,
      nextDayTriggerUpPct,
      nextDayTriggerUpPrice,
      nextDayTriggerDownPct,
      nextDayTriggerDownPrice,
      nextDaySev10UpPct,
      nextDaySev10UpPrice,
      nextDaySev10DownPct,
      sev10UpBoardsLeft,
      nextDaySev30UpPct,
      nextDaySev30UpPrice,
      nextDaySev30DownPct,
      sev30UpBoardsLeft,
      triggered3,
      triggered3Up,
      triggered3Down,
      near3Up,
      near3Down,
      triggeredSev10Count,
      triggeredSev10Up,
      triggeredSev10Down,
      triggeredSev30Up,
      triggeredSev30Down
    }
  };
}

function detectStockAbnormalMovement(subject = {}, { history = null, fundFlowPeriod = null, benchmarkHistories = null, indices = null } = {}) {
  const code = String(subject?.code || '').slice(-6);
  const board = stockBoardMeta(code);
  const price = finiteNumber(subject?.price ?? subject?.analysis?.latestPrice);
  const prevClose = finiteNumber(subject?.prevClose) ?? (price !== null && finiteNumber(subject?.changePct) !== null && Number(subject.changePct) > -99
    ? price / (1 + Number(subject.changePct) / 100) : null);
  const open = finiteNumber(subject?.open);
  const high = finiteNumber(subject?.high);
  const low = finiteNumber(subject?.low);
  const changePct = finiteNumber(subject?.changePct) ?? (price > 0 && prevClose > 0 ? roundMetric((price / prevClose - 1) * 100, 2) : null);
  const amplitude = finiteNumber(subject?.amplitude) ?? (high > 0 && low > 0 && prevClose > 0 ? roundMetric((high - low) / prevClose * 100, 2) : null);
  const volumeRatio = finiteNumber(subject?.snapshotVolumeRatio ?? subject?.volumeRatio ?? subject?.analysis?.volumeRatio ?? subject?.analysis?.intradayCumulativeVolumeRatio);
  const turnoverRate = finiteNumber(subject?.turnoverRate);
  const upperLimit = finiteNumber(subject?.upperLimit);
  const lowerLimit = finiteNumber(subject?.lowerLimit);
  const floatMarketCap = finiteNumber(subject?.floatMarketCap ?? subject?.totalMarketCap);
  const currentFlow = fundFlowPeriod?.current && !fundFlowPeriod.current.estimated ? fundFlowPeriod.current : null;
  const directMainNetInflow = finiteNumber(currentFlow?.mainNetInflow ?? (!subject?.fundFlowEstimated && subject?.fundFlowStatus !== 'stale' ? subject?.mainNetInflow : null));
  const directMainNetPct = finiteNumber(currentFlow?.mainNetPct ?? (!subject?.fundFlowEstimated && subject?.fundFlowStatus !== 'stale' ? subject?.mainNetPct : null));

  const maxIntradayGainPct = high > 0 && prevClose > 0 ? roundMetric((high / prevClose - 1) * 100, 2) : null;
  const maxIntradayDropPct = low > 0 && prevClose > 0 ? roundMetric((low / prevClose - 1) * 100, 2) : null;
  const pullbackFromHighPct = high > 0 && price > 0 && high >= price ? roundMetric((price / high - 1) * 100, 2) : null;
  const reboundFromLowPct = low > 0 && price > 0 && price >= low ? roundMetric((price / low - 1) * 100, 2) : null;
  const gapPct = open > 0 && prevClose > 0 ? roundMetric((open / prevClose - 1) * 100, 2) : null;

  let return3d = null;
  let consecutiveLimitUps = 0;
  const rows = Array.isArray(history) ? history : null;
  if (rows && rows.length >= 4) {
    const last = rows.at(-1)?.close, base3 = rows.at(-4)?.close;
    if (last > 0 && base3 > 0) return3d = roundMetric((last / base3 - 1) * 100, 2);
    for (let idx = rows.length - 1; idx >= 1 && rows.length - idx <= 7; idx--) {
      const prev = rows[idx - 1]?.close, cur = rows[idx]?.close;
      if (!(prev > 0) || !(cur > 0)) break;
      const gain = (cur / prev - 1) * 100;
      if (gain >= (board.limitPct >= 20 ? 19.3 : 9.6)) consecutiveLimitUps++;
      else break;
    }
  }

  // 辅助盘口特征（保留供策略评分与风控拦截及详情页小字备注，不再点亮 异 徽标）
  const tapeSignals = [];
  const pushTape = (sig) => tapeSignals.push(sig);
  const is20Pct = board.limitPct >= 20;
  const surgeThreshold = is20Pct ? 10 : 6.5;
  const ampThreshold = is20Pct ? 13 : 8.5;

  const atUpper = upperLimit > 0 && price > 0 && Math.abs(price - upperLimit) < 0.005 && (changePct ?? 0) > 4.5;
  const touchedUpper = upperLimit > 0 && high > 0 && high >= upperLimit - 0.005 && (maxIntradayGainPct ?? 0) > 4.5;
  const atLower = lowerLimit > 0 && price > 0 && Math.abs(price - lowerLimit) < 0.005 && (changePct ?? 0) < -4.5;
  const touchedLower = lowerLimit > 0 && low > 0 && low <= lowerLimit + 0.005 && (maxIntradayDropPct ?? 0) < -4.5;

  if (atUpper) {
    pushTape({ code: 'limit-up-sealed', category: '盘口涨跌', label: consecutiveLimitUps >= 2 ? `${consecutiveLimitUps}连板涨停` : '封死涨停', tone: 'positive', metric: `¥${price.toFixed(2)}（${signedPercent(changePct)}）` });
  } else if (touchedUpper && pullbackFromHighPct !== null && pullbackFromHighPct <= -1.5) {
    pushTape({ code: 'broken-limit-up', category: '盘口涨跌', label: '涨停炸板回落', tone: 'negative', metric: `触板回落 ${pullbackFromHighPct.toFixed(2)}%` });
  } else if (changePct !== null && changePct >= surgeThreshold) {
    pushTape({ code: 'sharp-surge', category: '盘口涨跌', label: '日内大幅拉升', tone: 'positive', metric: `${signedPercent(changePct)}` });
  }

  if (atLower) {
    pushTape({ code: 'limit-down-sealed', category: '盘口涨跌', label: '封死跌停', tone: 'negative', metric: `¥${price.toFixed(2)}（${signedPercent(changePct)}）` });
  } else if (touchedLower && reboundFromLowPct !== null && reboundFromLowPct >= 2.5) {
    pushTape({ code: 'limit-down-rebound', category: '盘口涨跌', label: '触及跌停翘板', tone: 'warning', metric: `自低点拉升 +${reboundFromLowPct.toFixed(2)}%` });
  } else if (changePct !== null && changePct <= -surgeThreshold) {
    pushTape({ code: 'sharp-plunge', category: '盘口涨跌', label: '日内大幅杀跌', tone: 'negative', metric: `${signedPercent(changePct)}` });
  }

  if (!touchedUpper && hasIntradayFadeTrap({ price, high, open, prevClose, changePct })) {
    pushTape({ code: 'intraday-fade-trap', category: '日内形态', label: '冲高回落长上影', tone: 'negative', metric: `较日高回撤 ${pullbackFromHighPct !== null ? pullbackFromHighPct.toFixed(2) + '%' : '--'}` });
  }
  if (maxIntradayDropPct !== null && maxIntradayDropPct <= -3.5 && reboundFromLowPct !== null && reboundFromLowPct >= 5
    && high > low && (price - low) / (high - low) >= 0.75) {
    pushTape({ code: 'deep-v-reversal', category: '日内形态', label: '探底深V承接', tone: 'positive', metric: `下探${signedPercent(maxIntradayDropPct)}后拉升+${reboundFromLowPct.toFixed(2)}%` });
  }
  if (gapPct !== null && gapPct >= 3.5 && low > 0 && prevClose > 0 && low > prevClose * 1.005) {
    pushTape({ code: 'bullish-gap-unfilled', category: '日内形态', label: '向上跳空不补', tone: 'positive', metric: `跳空 +${gapPct.toFixed(2)}%` });
  } else if (gapPct !== null && gapPct <= -3.5 && high > 0 && prevClose > 0 && high < prevClose * 0.995) {
    pushTape({ code: 'bearish-gap-unfilled', category: '日内形态', label: '向下跳空压制', tone: 'negative', metric: `低开 ${gapPct.toFixed(2)}%` });
  }
  if (amplitude !== null && amplitude >= ampThreshold) {
    pushTape({ code: 'high-amplitude-swing', category: '日内形态', label: '日内高振幅', tone: (changePct ?? 0) >= 2 && (pullbackFromHighPct ?? 0) > -3 ? 'warning' : 'negative', metric: `振幅 ${amplitude.toFixed(2)}%` });
  }
  if (volumeRatio !== null && volumeRatio >= 2.8) {
    const explosive = volumeRatio >= 4.2;
    const bullishVol = !explosive && (changePct ?? 0) >= 0.5 && (changePct ?? 0) <= board.chaseCapPct && !hasIntradayFadeTrap({ price, high, open, prevClose, changePct });
    pushTape({ code: explosive ? 'explosive-volume' : 'volume-expansion-anomaly', category: '量能换手', label: explosive ? '爆量天量' : '显著放量', tone: bullishVol ? 'positive' : 'warning', metric: `量比 ${volumeRatio.toFixed(2)}倍` });
  }
  const turnoverCapThreshold = floatMarketCap !== null && floatMarketCap >= 200e8 ? 8 : 14;
  if (turnoverRate !== null && turnoverRate >= turnoverCapThreshold) {
    pushTape({ code: 'high-turnover-anomaly', category: '量能换手', label: turnoverRate >= 22 ? '超高换手' : '高换手活跃', tone: turnoverRate >= 22 ? 'warning' : (changePct ?? 0) >= 0 ? 'positive' : 'negative', metric: `换手 ${turnoverRate.toFixed(2)}%` });
  }
  if (directMainNetInflow !== null && directMainNetPct !== null) {
    if ((directMainNetInflow >= 8000e4 && directMainNetPct >= 10) || (directMainNetInflow >= 2e8 && directMainNetPct >= 7)) {
      pushTape({ code: 'main-capital-grab', category: '资金流向', label: '主力大单抢筹', tone: 'positive', metric: `+${formatCapitalAmount(directMainNetInflow)}(+${directMainNetPct.toFixed(2)}%)` });
    } else if ((changePct ?? 0) <= -1.8 && directMainNetInflow >= 3000e4 && directMainNetPct >= 6) {
      pushTape({ code: 'contrarian-accumulation', category: '资金流向', label: '下跌逆势吸筹', tone: 'positive', metric: `+${formatCapitalAmount(directMainNetInflow)}(+${directMainNetPct.toFixed(2)}%)` });
    } else if ((changePct ?? 0) >= 2 && directMainNetInflow <= -4000e4 && directMainNetPct <= -6) {
      pushTape({ code: 'pump-and-dump-divergence', category: '资金流向', label: '拉高出货背离', tone: 'negative', metric: `净流出 -${formatCapitalAmount(Math.abs(directMainNetInflow))}(${directMainNetPct.toFixed(2)}%)` });
    } else if ((directMainNetInflow <= -1e8 && directMainNetPct <= -10) || (directMainNetInflow <= -2.5e8 && directMainNetPct <= -7)) {
      pushTape({ code: 'main-capital-exodus', category: '资金流向', label: '主力大额出逃', tone: 'negative', metric: `净流出 -${formatCapitalAmount(Math.abs(directMainNetInflow))}(${directMainNetPct.toFixed(2)}%)` });
    }
  }

  let tapeScoreAdjustment = 0;
  for (const sig of tapeSignals) {
    if (sig.code === 'main-capital-grab') tapeScoreAdjustment += 5;
    else if (sig.code === 'contrarian-accumulation') tapeScoreAdjustment += 4;
    else if (sig.code === 'deep-v-reversal' || sig.code === 'bullish-gap-unfilled') tapeScoreAdjustment += 3;
    else if (sig.code === 'volume-expansion-anomaly' && sig.tone === 'positive') tapeScoreAdjustment += 3;
    else if (sig.code === 'broken-limit-up') tapeScoreAdjustment -= 16;
    else if (sig.code === 'pump-and-dump-divergence' || sig.code === 'main-capital-exodus') tapeScoreAdjustment -= 14;
    else if (sig.code === 'intraday-fade-trap' || sig.code === 'limit-down-sealed' || sig.code === 'bearish-gap-unfilled') tapeScoreAdjustment -= 12;
    else if (sig.code === 'sharp-plunge') tapeScoreAdjustment -= 10;
    else if (sig.code === 'explosive-volume') tapeScoreAdjustment -= 5;
  }

  const hardBearishAnomaly = tapeSignals.some(s => ['broken-limit-up', 'pump-and-dump-divergence', 'main-capital-exodus', 'limit-down-sealed', 'intraday-fade-trap', 'bearish-gap-unfilled'].includes(s.code));

  // 核心重构：异 标记严格仅由 政策风控异动 驱动
  const policyAnomaly = evaluatePolicyRiskAnomaly(subject, { history, benchmarkHistories, indices });
  let policyPenalty = 0;
  if (policyAnomaly.isSevereTriggered) policyPenalty = -10;
  else if (policyAnomaly.metrics.triggered3Down) policyPenalty = -8;
  else if (policyAnomaly.metrics.triggered3Up) policyPenalty = -4;
  else if (policyAnomaly.isNear) policyPenalty = -2;

  const scoreAdjustment = Math.max(-18, Math.min(8, tapeScoreAdjustment + policyPenalty));
  const active = Boolean(policyAnomaly.badgeActive);
  const direction = policyAnomaly.status === 'triggered' ? 'policy-triggered'
    : policyAnomaly.status === 'near' ? 'policy-near' : 'neutral';
  const severity = policyAnomaly.isSevereTriggered ? 'severe'
    : policyAnomaly.status === 'triggered' ? 'high'
      : policyAnomaly.status === 'near' ? 'medium' : 'normal';

  return {
    schema: 'policy-risk-v1',
    policyOnly: true,
    active,
    tag: active ? '异' : '',
    policyStatus: policyAnomaly.status,
    badgeTone: policyAnomaly.badgeTone,
    direction,
    severity,
    primaryType: policyAnomaly.primaryType,
    hardBearishAnomaly,
    scoreAdjustment,
    tPlusOneRisk: hardBearishAnomaly
      ? `盘口存在【${tapeSignals.find(s => s.tone === 'negative')?.label || '高危分歧'}】拦截风险；${policyAnomaly.tPlusOneRisk}`
      : policyAnomaly.tPlusOneRisk,
    summary: policyAnomaly.distanceSummary,
    signals: policyAnomaly.signals,
    tapeSignals,
    policy: policyAnomaly,
    tradeDate: String(subject?.tradeDate || subject?.analysis?.tradeDate || ''),
    metrics: {
      board: policyAnomaly.board || board.board,
      limitPct: policyAnomaly.limitPct || board.limitPct,
      chaseCapPct: board.chaseCapPct,
      changePct,
      amplitude,
      maxIntradayGainPct,
      maxIntradayDropPct,
      pullbackFromHighPct,
      reboundFromLowPct,
      gapPct,
      volumeRatio,
      turnoverRate,
      mainNetInflow: directMainNetInflow,
      mainNetPct: directMainNetPct,
      return3d,
      consecutiveLimitUps,
      ...policyAnomaly.metrics
    }
  };
}

function annotateSectorRotation(sectors, previous, tradeDate, dailyBaseline = null) {
  const priorDay = dailyBaseline || (previous?.tradeDate < tradeDate ? previous : null);
  const scoreCompatible = !priorDay?.recommendationCoverage?.modelVersion
    || priorDay.recommendationCoverage.modelVersion === RECOMMENDATION_MODEL_VERSION;
  const dailyByName = new Map((priorDay?.sectors || []).map(row=>[row.name,row]));
  const priorByName = new Map((previous?.sectors || []).map(row=>[row.name,row]));
  return (sectors || []).map(row=>{
    const prior = priorByName.get(row.name);
    const sameTradeDate = previous?.tradeDate === tradeDate;
    const memberSignature = codes => crypto.createHash('sha256').update([...(codes || [])].sort().join(',')).digest('hex').slice(0,20);
    const membersComparable = row.memberCodes?.length && prior?.memberCodes?.length
      ? memberSignature(row.memberCodes) === memberSignature(prior.memberCodes)
      : row.memberSignature && prior?.memberSignature && Number(row.memberCount ?? row.count) > 0
        && Number(prior.memberCount ?? prior.count) > 0 && row.memberSignature === prior.memberSignature;
    const capitalComparable = sameTradeDate && membersComparable && row.capitalSource
      && row.capitalSource === prior?.capitalSource && row.boardType === prior?.boardType
      && Number.isFinite(Date.parse(row.capitalObservedAt || ''))
      && Date.parse(row.capitalObservedAt) > Date.parse(prior?.capitalObservedAt || '');
    const currentNet = !row.capitalEstimated && !row.capitalStale ? finiteNumber(row.mainNetInflow) : null;
    const priorNet = capitalComparable && prior && !prior.capitalEstimated && !prior.capitalStale ? finiteNumber(prior.mainNetInflow) : null;
    const previousPeak = capitalComparable ? finiteNumber(prior?.rotationIntraday?.peakMainNetInflow) : null;
    const peakMainNetInflow = [currentNet, priorNet, previousPeak].filter(value => value !== null)
      .reduce((peak, value) => Math.max(peak, value), -Infinity);
    const intradayAvailable = currentNet !== null && Number.isFinite(peakMainNetInflow);
    const retreatAmount = intradayAvailable ? Math.max(0, peakMainNetInflow - currentNet) : null;
    const retreatRatio = intradayAvailable && peakMainNetInflow > 0 ? retreatAmount / peakMainNetInflow : null;
    const retreating = Boolean(capitalComparable && peakMainNetInflow >= 1e8 && retreatAmount >= 1e8 && retreatRatio >= .4);
    const flowDelta = capitalComparable && currentNet !== null && priorNet !== null ? currentNet - priorNet : null;
    const flowState = flowDelta === null ? '盘中资金轨迹待积累'
      : currentNet < 0 && priorNet >= 0 ? '由正转负'
        : currentNet < 0 && flowDelta < 0 ? '净流出扩大'
          : currentNet > 0 && flowDelta < 0 ? '净流入回落'
            : currentNet > 0 && flowDelta > 0 ? '净流入扩大' : '资金方向未变';
    const rotationIntraday = {
      available:intradayAvailable,
      peakMainNetInflow:intradayAvailable ? peakMainNetInflow : null,
      currentMainNetInflow:currentNet,
      retreatAmount,
      retreatRatio,
      retreating,
      flowDelta, flowState,
      state:!intradayAvailable ? '盘中资金轨迹待积累' : flowState === '净流出扩大' ? '盘中净流出扩大'
        : retreating ? '盘中资金明显回撤' : flowState,
      summary:flowDelta === null ? `${row.name}缺少同交易日、同成员、同源可比资金快照`
        : retreating ? `${row.name}同日主力净流入从峰值${formatCapitalAmount(peakMainNetInflow)}回落至${formatCapitalAmount(currentNet)}，回撤${(retreatRatio * 100).toFixed(0)}%`
          : `${row.name}${flowState}，主力净额从${formatCapitalAmount(priorNet)}变为${formatCapitalAmount(currentNet)}`
    };
    // Repeated intraday refreshes must not be reported as separate trading days.
    const dailyPrior = dailyByName.get(row.name);
    const baseline = (sameTradeDate ? prior?.rotationTransition?.baseline : null) || (dailyPrior ? {
      date:priorDay.tradeDate, score:finiteNumber(dailyPrior.rotationScore),
      mainNetInflow:finiteNumber(dailyPrior.mainNetInflow), capitalEstimated:dailyPrior.capitalEstimated,
      capitalStale:Boolean(dailyPrior.capitalStale), boardType:dailyPrior.boardType,
      capitalSource:dailyPrior.capitalSource
    } : null);
    const comparable = Boolean(scoreCompatible && baseline && !row.capitalStale && !baseline.capitalStale
      && row.boardType && baseline.boardType === row.boardType
      && row.capitalSource && baseline.capitalSource === row.capitalSource
      && Boolean(row.capitalEstimated) === Boolean(baseline.capitalEstimated)
      && nextTradingDay(baseline.date) === tradeDate
      && baseline.score !== null && finiteNumber(row.rotationScore) !== null);
    const delta = comparable ? roundMetric(row.rotationScore-baseline.score) : null;
    const state = !comparable ? '轮动持续性待验证'
      : delta >= 8 ? '较前次升温' : delta <= -8 ? '较前次降温' : '轮动相对稳定';
    const rotationResearch = classifySectorRotationPhase({...row,rotationIntraday});
    const currentConfirmed = !row.capitalStale && !row.capitalEstimated && row.capitalTradeDate === tradeDate
      && finiteNumber(row.mainNetInflow) !== null;
    const participation = row.participation || {};
    const diffusion = currentConfirmed && !participation.sampleLimited && !participation.divergent
      && !participation.capitalConcentrated && participation.coverage >= .6
      && row.exTop3UpRatio >= .5 && row.exTop3Count >= 5 && row.structureCoverage >= .6
      && row.ma20AboveRatio >= .5 && row.ma30AboveRatio >= .5;
    const independent = Boolean(capitalComparable && Date.parse(row.capitalObservedAt || '') > Date.parse(prior?.capitalObservedAt || '')
      && Date.parse(row.capitalObservedAt) <= Date.parse(row.capitalFetchedAt || ''));
    const shadowPhase = !currentConfirmed ? '资金时效待核验'
      : retreating || flowState === '净流出扩大' || assessSectorCapitalTrend(row).weakening && Number(row.upRatio) < .5 ? '退潮'
        : rotationResearch.crowded || rotationResearch.concentrated ? '拥挤加速'
          : diffusion && independent && Number(prior.mainNetInflow) > 0 ? Number(row.changePct) < 0 ? '分歧仍有承接' : '扩散确认'
            : prior?.shadowRotation?.phase === '退潮' && Number(row.mainNetInflow) > 0 ? '恢复待确认' : '回流试探';
    const shadowRotation = {phase:shadowPhase,tradeDate,observedAt:row.capitalObservedAt || '',source:row.capitalSource,
      status:currentConfirmed ? 'observed' : 'unknown',shadowOnly:true,confirmed:shadowPhase === '扩散确认',
      memberComparable:Boolean(membersComparable),sourceComparable:Boolean(capitalComparable),independentSnapshot:Boolean(independent),
      coverage:participation.coverage ?? null,exTop3UpRatio:row.exTop3UpRatio ?? null,
      missing:[!currentConfirmed && '当前真实资金',!independent && '独立同口径快照',!diffusion && '去前三后扩散',
        !(row.structureCoverage >= .6) && '同日MA20/MA30成员结构'].filter(Boolean)};
    return {...row, rotationIntraday, rotationResearch,
      shadowRotation,
      rotationState:flowState === '净流出扩大' ? '盘中净流出扩大' : retreating ? '盘中资金回撤' : row.rotationState,
      rotationTransition:{available:comparable,baseline,delta,state,
      summary:comparable ? `${row.name}相对${baseline.date}轮动评分变化${delta >= 0 ? '+' : ''}${delta}，${state}（非收益预测）`
        : `${row.name}缺少同口径跨交易日快照，不能仅凭单日涨幅确认持续轮动`}};
  });
}

function selectRotationPriorityCandidates(scored, sectors, options = {}) {
  const limit = Number(options.limit) || 40;
  const perSector = Number(options.perSector) || 4;
  const sectorLimit = Number(options.sectorLimit) || 5;
  const eligibleSectors = (sectors || []).filter(item => item.capitalIndependent !== false && !item.capitalStale && !item.rotationIntraday?.retreating
    && !item.participation?.divergent && !item.participation?.capitalConcentrated
    && !assessSectorCapitalTrend(item).weakening && (item.capitalEstimated
    ? Number(item.rotationScore) >= 72
    : Number(item.mainNetInflow) > 0 && Number(item.mainNetPct || 0) > 0))
    .sort((a, b) => Number(a.capitalEstimated) - Number(b.capitalEstimated)
      || Number(b.rotationScore || 0) - Number(a.rotationScore || 0)
      || Number(b.mainNetPct || 0) - Number(a.mainNetPct || 0)
      || Number(b.mainNetInflow || 0) - Number(a.mainNetInflow || 0));
  const selected = [];
  const codes = new Set();
  let coveredSectors = 0;
  const resolved = (scored || []).map(item => ({...item, rotationProfiles:item.rotationProfiles || resolveStockRotationProfiles(item, sectors)}));
  eligibleSectors.forEach(sector => {
    if (coveredSectors >= sectorLimit || selected.length >= limit) return;
    const rows = resolved
      .filter(item => !codes.has(item.code) && item.rotationProfiles.some(profile => profile.name === sector.name)
        && Number(item.amount || 0) >= 3e7
        && Number(item.changePct || 0) >= -3 && Number(item.changePct || 0) < 8.8
        && Number(item.price || 0) > 0 && Number(item.high || 0) > 0 && Number(item.price) / Number(item.high) >= .9)
      .sort((a, b) => {
        const aLeader = Number(sector.moduleLeaders?.momentumLeader?.code === a.code || sector.moduleLeaders?.capacityLeader?.code === a.code || sector.moduleLeaders?.capitalLeader?.code === a.code);
        const bLeader = Number(sector.moduleLeaders?.momentumLeader?.code === b.code || sector.moduleLeaders?.capacityLeader?.code === b.code || sector.moduleLeaders?.capitalLeader?.code === b.code);
        return bLeader - aLeader || Number(b.preliminaryScore || 0) - Number(a.preliminaryScore || 0) || Number(b.amount || 0) - Number(a.amount || 0);
      });
    if (rows.length) coveredSectors++;
    rows.slice(0, perSector).forEach(item => {
      if (codes.has(item.code) || selected.length >= limit) return;
      codes.add(item.code);
      selected.push(item);
    });
  });
  return selected;
}

function momentumRecommendationDecision(item) {
  const profile = (item?.rotationProfiles || []).find(row => hasDirectSectorFlow(row,item.tradeDate) && !row.rotationIntraday?.retreating
    && !row.participation?.divergent && !row.participation?.capitalConcentrated
    && !assessSectorCapitalTrend(row).weakening && Number(row.mainNetInflow) > 0 && Number(row.mainNetPct) > 0);
  const nearHigh = Number(item?.high) > 0 ? Number(item.price) / Number(item.high) : 0;
  const changePct = Number(item?.changePct || 0);
  const volumeRatio = Number(item?.snapshotVolumeRatio ?? item?.analysis?.volumeRatio);
  const firstPullback = Boolean(item?.analysis?.firstPullback);
  const passed = Boolean(profile && Number(item?.amount || 0) >= 5e7
    && (firstPullback && changePct >= -3 && nearHigh >= .95 || changePct >= 4 && nearHigh >= .97));
  const atLimit = Number(item?.upperLimit) > 0 ? Math.abs(Number(item.price) - Number(item.upperLimit)) < .005 : changePct >= 9.5;
  const explosive = Number.isFinite(volumeRatio) && volumeRatio > 4;
  const board = stockBoardMeta(item?.code);
  const fadeTrap = hasIntradayFadeTrap(item);
  const anomaly = item?.abnormalMovement || detectStockAbnormalMovement(item);
  const leaderInfo = item?.moduleLeaderProfile || (profile ? evaluateStockModuleAndLeader(item, [profile]) : null);
  const extendedSurge = !firstPullback && changePct >= Math.min(6, board.chaseCapPct);
  const noChase = recommendationNoChase(item) || extendedSurge || fadeTrap || anomaly.hardBearishAnomaly;
  const group = firstPullback && !noChase ? '回踩待触发' : '强势观察';
  const triggerState = group === '回踩待触发' ? 'armed' : 'watch';
  const reasons = [atLimit ? '当前已涨停或接近涨停' : '', explosive ? `当前量比${volumeRatio.toFixed(2)}，属于爆量` : '', fadeTrap ? '日内冲高回落留长上影，T+1追高风险大' : '', anomaly.hardBearishAnomaly ? `触发${anomaly.primaryType}风险异动` : '', extendedSurge && !atLimit ? `当日涨幅${changePct.toFixed(2)}%超过${board.board}T+1安全追涨上限（+${board.chaseCapPct}%）` : ''].filter(Boolean);
  const momentumChangeScore = firstPullback ? 82 : changePct <= 5.5 ? 50 + changePct * 5 : Math.max(45, 78 - (changePct - 5.5) * 6);
  const leaderBonus = leaderInfo?.tier === 'leader' ? 6 : leaderInfo?.tier === 'core' ? 3 : leaderInfo?.tier === 'laggard' ? -5 : 0;
  const score = passed ? clampRecommendationScore(Number(profile.rotationScore || 50) * .4
    + clampRecommendationScore(momentumChangeScore) * .25
    + clampRecommendationScore(45 + Math.log10(Math.max(Number(item.amount || 0), 1)) * 5) * .2
    + (nearHigh >= .99 ? 85 : 70) * .15
    + leaderBonus + Math.max(-10, Math.min(5, anomaly.scoreAdjustment || 0))) : 0;
  return {
    passed,
    score,
    observationOnly:true,
    firstPullback,
    group,
    triggerState,
    noChase,
    atLimit,
    profile:profile || null,
    entryAssessment:{
      allowed:false,
      status:noChase ? '强势追踪，不追高' : firstPullback ? '首次缩量回踩，核验承接' : '强势追踪，等待首次回踩',
      tone:noChase ? 'negative' : 'warning',
      summary:passed
        ? `${profile.name}主力资金净流入${formatCapitalAmount(profile.mainNetInflow)}。${firstPullback && !noChase ? '近期放量突破后首次缩量回踩MA20附近，收盘仍守住突破支撑；继续核验个股阶段资金、消息风险和次日承接。' : `个股处于板块强势扩散阶段。${reasons.length ? reasons.join('，') + '，不在加速段追高；等待首次缩量回踩并确认承接。' : '等待首次缩量回踩并确认承接后再评估。'}`}`
        : '所属板块未获得真实资金流入确认，或个股强度与流动性不足，不进入强势追踪。'
    }
  };
}

function newsTimestamp(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  let text = String(value || '').trim().replace(/^(\d{4}-\d{2}-\d{2})\s+/, '$1T');
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(text)) text += '+08:00';
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : 0;
}

function newsAgeLabel(ageHours) {
  if (!Number.isFinite(ageHours)) return '发布时间未知';
  if (ageHours < 1) return '1小时内';
  if (ageHours <= 24) return `${Math.max(1, Math.round(ageHours))}小时内`;
  return `${Math.max(1, Math.round(ageHours / 24))}天内`;
}

function formatNewsTime(value) {
  const timestamp = newsTimestamp(value);
  if (!timestamp) return '';
  const date = new Date(timestamp);
  const pad = number => String(number).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function parseJsonpPayload(value) {
  const text = String(value || '').trim();
  if (text.startsWith('{') || text.startsWith('[')) return JSON.parse(text);
  const start = text.indexOf('(');
  const end = text.lastIndexOf(')');
  if (start < 0 || end <= start) throw new Error('资讯接口返回了无法识别的JSONP');
  return JSON.parse(text.slice(start + 1, end));
}

function isMarketWideNews(item) {
  const title = String(item?.title || '');
  const text = `${title} ${item?.summary || ''}`;
  if (/索赔|受损股民|维权征集|rightscase/i.test(`${text} ${item?.link || ''}`)) return false;
  const centralBankEntity = title.match(/([\u4e00-\u9fa5]{2,12})(?:央行|中央银行)/)?.[1] || '';
  if (centralBankEntity && !/中国|人民/.test(centralBankEntity)
    && !/A股市场|沪深两市|中国股市|沪指|深证成指/.test(title)) return false;
  if (/韩国|印度|日本|欧洲|美国|美股|中概股|纳指|道指|标普|美联储|SpaceX|特斯拉|尼日利亚|英国|英格兰银行|加拿大|澳大利亚|俄罗斯|巴西|土耳其|H股相对A股|相对A股的H股/i.test(title)
    && !/A股市场|沪深两市|中国股市|沪指|深证成指/.test(title)) return false;
  const regulation = /证监会|交易所/.test(title) && /规则|制度|新规|政策|资本市场|再融资|融券|印花税/.test(title);
  if (regulation) return true;
  const companyRisk = /公司|实控人|控股股东|董事长|\*?ST[\u4e00-\u9fff]/i.test(title)
    && /处罚|罚没|立案|退市|造假|减持|诉讼/.test(title);
  if (companyRisk && !/全市场|市场整体|系统性风险|上市公司整体/.test(title)) return false;
  // Background mentions in company reports do not establish a market-wide subject.
  return /A股市场|A股三大指数|沪指|上证指数|上证综指|深证成指|创业板指|科创50|北证50|沪深300|三大指数|大盘|沪深两市|全市场|系统性风险|北向资金|中国人民银行|人民银行|央行|财政部|降准|人民币汇率|人民币兑美元中间价|人民币升值|人民币贬值|社融/i.test(title);
}

function summarizeNews(news, sinceDate = '', options = {}) {
  const now = newsTimestamp(options.cutoffAt || options.now) || Date.now();
  const fetchedAt = options.fetchedAt || new Date(now).toISOString();
  const stale = Boolean(options.stale);
  const subject = cleanStockName(options.subject || options.name || '');
  const code = String(options.code || '').trim();
  const since = newsTimestamp(sinceDate);
  const positiveTerms = [
    ['业绩预增', 2.5], ['扭亏为盈', 2.5], ['中标', 2], ['重大合同', 2], ['回购', 1.8], ['增持', 1.8],
    ['获批', 1.6], ['订单增长', 1.6], ['盈利增长', 1.5], ['创新高', 1.3], ['突破', 1], ['复苏', .8], ['补贴', .6]
  ];
  const negativeTerms = [
    ['退市', 3.5], ['财务造假', 3.5], ['立案调查', 3], ['债务违约', 3], ['业绩预亏', 2.8], ['重大亏损', 2.8],
    ['处罚', 2.2], ['减持', 2], ['诉讼', 1.8], ['质押', 1.5], ['终止', 1.5], ['问询函', 1.3], ['警示', 1.2],
    ['亏损', 1.2], ['下滑', 1], ['风险', .6]
  ];
  const seen = new Set();
  const newsKey = item => String(item?.title || '').normalize('NFKC').toLowerCase()
    .replace(/[\s，。；：、“”‘’（）()\[\]【】!?！？·—_-]+/g,'').slice(0,80);
  const scoreItem = item => {
    const text = `${item.title || ''} ${item.summary || ''}`;
    const timestamp = newsTimestamp(item.publishedAt);
    const ageHours = timestamp ? Math.max(0, (now - timestamp) / 36e5) : null;
    const recencyWeight = ageHours === null ? 0 : ageHours <= 6 ? 1 : ageHours <= 24 ? .9 : ageHours <= 72 ? .7 : ageHours <= 168 ? .4 : ageHours <= 720 ? .18 : 0;
    const relevance = !subject && !code ? 1
      : (subject && text.includes(subject)) || (code && text.includes(code)) ? 1 : .12;
    const clauses = text.split(/[。；;！!？?，,]/);
    const affirmed = term => clauses.some(clause => {
      const index = clause.indexOf(term);
      return index >= 0 && !(term === '回购' && /逆回购/.test(clause))
        && !/(?:否认|不存在|未涉及|未|无|不)[^，。；]{0,6}$/.test(clause.slice(0,index))
        && !/不实|传闻|取消|终止/.test(clause.slice(index + term.length));
    });
    const monetaryOperation = /逆回购|公开市场操作|中期借贷便利|\bMLF\b/i.test(text);
    const positive = positiveTerms.filter(([term]) => item.link && timestamp && !(term === '中标' && monetaryOperation) && affirmed(term));
    const negative = negativeTerms.filter(([term]) => affirmed(term));
    const weightedScore = (positive.reduce((sum, [, weight]) => sum + weight, 0)
      - negative.reduce((sum, [, weight]) => sum + weight, 0)) * recencyWeight * relevance;
    const eventType = monetaryOperation ? '货币政策操作'
      : /降准|降息|LPR/.test(text) ? '货币政策'
      : negative.some(([term]) => /退市|造假|立案|处罚|诉讼|减持/.test(term)) ? '公司风险'
      : positive.some(([term]) => /业绩|扭亏/.test(term)) ? '业绩'
        : positive.some(([term]) => /中标|合同|订单/.test(term)) ? '订单'
          : options.scope === 'market' ? '宏观市场' : '一般事件';
    const eventScope = options.scope === 'market' ? '市场' : subject || code ? '公司' : '待确认';
    const region = /中国人民银行|人民银行|A股|沪深|人民币/.test(text) ? '中国'
      : /尼日利亚/.test(text) ? '尼日利亚' : /美联储|美国/.test(text) ? '美国'
        : /韩国/.test(text) ? '韩国' : /印度/.test(text) ? '印度' : '待确认';
    const entity = subject || code || (/中国人民银行|人民银行/.test(text) ? '中国人民银行'
      : /证监会/.test(text) ? '中国证监会' : '待确认');
    const evidenceStatus = ['verified','verified-reference'].includes(item.evidenceStatus) ? item.evidenceStatus
      : item.link && timestamp ? 'traceable' : item.link || timestamp ? 'partial' : 'unavailable';
    return {
      ...item, ageHours, recencyWeight, relevance, weightedScore,
      eventId:item.eventId || `${timestamp || 0}:${String(item.title || '').replace(/\s+/g,'').slice(0,40)}`,
      entity,region,eventType,eventScope,scope:eventScope,publishedAt:item.publishedAt || '',
      firstSeenAt:item.firstSeenAt || fetchedAt,effectiveAt:item.effectiveAt || item.publishedAt || '',
      dataDate:item.dataDate || (timestamp ? new Date(timestamp).toISOString().slice(0,10) : ''),
      evidenceStatus,affectedSubjects:item.affectedSubjects || (subject || code ? [subject || code] : []),
      evidenceLevel:item.link && timestamp ? '可追溯' : item.link || timestamp ? '部分可追溯' : '待核验',
      transmission:eventScope === '市场' ? '仅用于市场环境修正' : '仅作用于直接相关公司，不向全市场外溢',
      sentiment: weightedScore >= .5 ? '偏积极' : weightedScore <= -.5 ? '偏谨慎' : '中性',
      positiveTerms: positive.map(([term]) => term), negativeTerms: negative.map(([term]) => term)
    };
  };
  let normalized = sortNewsNewestFirst(news || []).filter(item => {
    if (options.scope === 'market' && !isMarketWideNews(item)) return false;
    const timestamp = newsTimestamp(item?.publishedAt);
    if (timestamp > now || since && timestamp < since) return false;
    if (options.cutoffAt && (!timestamp || newsTimestamp(item.firstSeenAt || options.fetchedAt) > now)) return false;
    const titleKey = `title:${newsKey(item)}`;
    const linkKey = item?.link ? `link:${item.link}` : '';
    if (!item?.title || seen.has(titleKey) || linkKey && seen.has(linkKey)) return false;
    seen.add(titleKey);
    if (linkKey) seen.add(linkKey);
    return true;
  }).slice(0, 12).map(scoreItem);
  const lifecycleKey = String(options.lifecycleKey || '');
  if (lifecycleKey) {
    const lifecycleFile = `news-event-lifecycle-${lifecycleKey.replace(/[^a-z0-9-]/gi,'_')}`;
    if (!newsLifecycleLoaded) {
      const saved = readDiskCache('news-event-lifecycle', 365 * 24 * 60 * 60 * 1000) || {};
      Object.entries(saved).forEach(([key, rows]) => setNewsLifecycleCache(key, Array.isArray(rows) ? rows : []));
      newsLifecycleLoaded = true;
    }
    if (!newsLifecycleLoadedKeys.has(lifecycleKey)) {
      const savedRows = readDiskCache(lifecycleFile, 365 * 24 * 60 * 60 * 1000);
      if (Array.isArray(savedRows)) setNewsLifecycleCache(lifecycleKey, savedRows);
      newsLifecycleLoadedKeys.add(lifecycleKey);
    }
    const incoming = normalized.map(({eventId:ignoredId, firstSeenAt:ignoredFirstSeen, ...item}) => item);
    const lifecycleSeen = new Set();
    normalized = mergeEventLifecycle(newsLifecycleCache.get(lifecycleKey) || [], incoming, fetchedAt)
      .filter(item => options.scope !== 'market' || isMarketWideNews(item))
      .filter(item => !options.cutoffAt || newsTimestamp(item.publishedAt) > 0 && newsTimestamp(item.publishedAt) <= now
        && newsTimestamp(item.firstSeenAt) > 0 && newsTimestamp(item.firstSeenAt) <= now)
      .filter(item => {
        const key = newsKey(item);
        if (!key || lifecycleSeen.has(key)) return false;
        lifecycleSeen.add(key);
        return true;
      })
      .slice(0, 50).map(scoreItem);
    if (!options.cutoffAt) {
      setNewsLifecycleCache(lifecycleKey, normalized);
      writeDiskCache(lifecycleFile, normalized);
    }
  }
  const items = normalized.slice(0, 6);
  const relevantItems = normalized.filter(item => item.relevance >= .5);
  const scoredItems = relevantItems;
  const rawScore = scoredItems.reduce((sum, item) => sum + item.weightedScore, 0);
  let signal = rawScore >= 1.2 ? '偏积极' : rawScore <= -1.2 ? '偏谨慎' : '中性';
  const recentPositive = relevantItems.some(item => item.ageHours !== null && item.ageHours <= 72 && item.weightedScore > 0);
  if ((stale || !recentPositive) && signal === '偏积极') signal = '中性';
  const positive = [...new Set(relevantItems.flatMap(item => item.positiveTerms))];
  const negative = [...new Set(relevantItems.flatMap(item => item.negativeTerms))];
  const latestTimestamp = relevantItems.map(item => newsTimestamp(item.publishedAt)).filter(Boolean).sort((a, b) => b - a)[0] || 0;
  const latestPublishedAt = latestTimestamp ? new Date(latestTimestamp).toISOString() : '';
  const latestAgeHours = latestTimestamp ? Math.max(0, (now - latestTimestamp) / 36e5) : null;
  const freshness = stale ? '缓存数据' : latestAgeHours === null ? '发布时间未知' : latestAgeHours <= 24 ? '实时资讯' : latestAgeHours <= 72 ? '近期资讯' : '较早资讯';
  const available = relevantItems.length > 0;
  const factorScore = available ? clampRecommendationScore((stale || !recentPositive) && rawScore > 0 ? 50 : 50 + rawScore * 9) : null;
  const scoreAdjustment = !available || (stale || !recentPositive) && rawScore > 0 ? 0 : Math.max(-16, Math.min(8, Math.round(rawScore * (rawScore < 0 ? 4 : 2))));
  const systemicRisk = options.scope === 'market' && !stale && relevantItems.some(item =>
    item.ageHours !== null && item.ageHours <= 24 && item.evidenceLevel === '可追溯'
    && /A股市场|沪深两市|全市场|系统性风险|上证指数|深证成指/.test(item.title)
    && /暂停交易|流动性危机|系统性风险|全面停牌/.test(item.title));
  const asOf = formatNewsTime(fetchedAt) || formatNewsTime(now);
  const latest = latestPublishedAt ? `${formatNewsTime(latestPublishedAt)}（${newsAgeLabel(latestAgeHours)}）` : '发布时间未知';
  const sourceLabel = options.source ? `，来源${options.source}` : '';
  const rangeLabel = sinceDate ? `${sinceDate}以来` : '近期';
  const staleNotice = stale ? '实时接口本次不可用，沿用缓存；缓存正向消息不作为买入确认。' : '';
  const summary = available
    ? `消息获取截至${asOf}${sourceLabel}，最新相关资讯${latest}；${rangeLabel}核验${relevantItems.length}条，时效加权判断${signal}${positive.length ? `；积极项：${positive.slice(0, 3).join('、')}` : ''}${negative.length ? `；风险项：${negative.slice(0, 3).join('、')}` : ''}。${staleNotice || '消息仅修正技术与资金信号，不单独构成推荐。'}`
    : `消息获取截至${asOf}，${rangeLabel}未取得与${subject || code || '市场'}直接相关的可核验资讯，证据不可用，不参与加减分。${staleNotice}`;
  return {
    signal, summary, positive, negative, items, relevantItems: relevantItems.length, sinceDate,
    rawScore: Math.round(rawScore * 100) / 100, factorScore, scoreAdjustment, available,
    evidenceStatus:available ? stale ? 'stale' : 'observed' : 'unavailable',systemicRisk,
    decisionItems:scoredItems.filter(item => item.weightedScore || item.eventType === '货币政策操作')
      .sort((a,b) => Math.abs(b.weightedScore) - Math.abs(a.weightedScore)).slice(0, 3)
      .map(item => ({title:item.title,link:item.link,publishedAt:item.publishedAt,firstSeenAt:item.firstSeenAt,
        entity:item.entity,region:item.region,eventType:item.eventType,scope:item.scope,evidenceStatus:item.evidenceStatus,
        weightedScore:Number(item.weightedScore.toFixed(2))})),
    fetchedAt, latestPublishedAt, latestAgeHours, freshness, stale, source: options.source || ''
  };
}

async function fetchBingNews(keyword, cacheKey = keyword, maxAgeMs = 10 * 60 * 1000, force = false, deadline = Date.now() + 8000) {
  const cached = force ? null : readTimedCache(marketNewsCache, cacheKey, maxAgeMs);
  if (cached) return cached;
  const rss = await requestText(`https://www.bing.com/news/search?q=${encodeURIComponent(keyword)}&format=rss&setlang=zh-CN`,
    Math.max(1,deadline-Date.now()),{'User-Agent':'Mozilla/5.0'},'utf8',1,2_000_000,deadline);
  return writeTimedCache(marketNewsCache, cacheKey, parseRssItems(rss));
}

function assessRecommendationTimingRisk(item) {
  const reasons = [];
  let penalty = 0;
  const board = stockBoardMeta(item?.code);
  const dayPosition = item.high > item.low ? (item.price - item.low) / (item.high - item.low) : .5;
  if (hasIntradayFadeTrap(item)) {
    penalty += 30;
    reasons.push('冲高回落长上影（T+1套牢高危）');
  } else if (dayPosition < .2 && item.changePct <= 0) {
    penalty += 35;
    reasons.push('收盘接近日内低点');
  } else if (dayPosition < .35) {
    penalty += 15;
    reasons.push('日内冲高回落');
  }
  if (item.analysis.breakoutPrice > 0 && item.high >= item.analysis.breakoutPrice
    && item.price < item.analysis.breakoutPrice && dayPosition < .4) {
    penalty += 25;
    reasons.push('突破后回落');
  }
  if (item.changePct >= 8) {
    penalty += 25;
    reasons.push('当日涨幅过大');
  } else if (item.changePct > board.chaseCapPct) {
    penalty += 15;
    reasons.push(`当日涨幅超${board.board}+${board.chaseCapPct}%T+1追高阈值`);
  }
  if (item.analysis.return5 > 20) {
    penalty += 25;
    reasons.push('近5日涨幅过大');
  } else if (item.analysis.return5 > 12) {
    penalty += 10;
    reasons.push('近5日涨幅偏快');
  }
  if (item.analysis.volatility20 > 120) {
    penalty += 20;
    reasons.push('20日波动率极高');
  } else if (item.analysis.volatility20 > 90) {
    penalty += 10;
    reasons.push('20日波动率偏高');
  }
  if (item.analysis.rsi14 >= 78) {
    penalty += 20;
    reasons.push('RSI接近超买区');
  } else if (item.analysis.rsi14 >= 74) {
    penalty += 8;
    reasons.push('RSI偏热');
  }
  if (item.analysis.ma20 > 0 && item.price > item.analysis.ma20 * 1.2) {
    penalty += 15;
    reasons.push('现价偏离MA20过大');
  }
  if (isExplosiveVolume(item.analysis.volumeRatio)) {
    penalty += 35;
    reasons.push('当日量比超过4倍，属于爆量');
  }
  return { penalty, reasons };
}

function assessReboundQuality(item) {
  const reasons = [];
  let score = 100;
  const timingRisk = assessRecommendationTimingRisk(item);
  score -= timingRisk.penalty;
  reasons.push(...timingRisk.reasons);
  const pe = finiteNumber(item.peRatio);
  const pb = finiteNumber(item.pbRatio);
  if (item.price < 3) { score -= 60; reasons.push('股价低于3元'); }
  else if (item.price < 5) { score -= 12; reasons.push('低价股波动风险'); }
  if ((item.amount || 0) < 8e7) { score -= 18; reasons.push('成交活跃度不足'); }
  if ((item.totalMarketCap || 0) > 0 && item.totalMarketCap < 2e9) { score -= 18; reasons.push('市值偏小'); }
  if (Number.isFinite(pe) && (pe <= 0 || pe > 150)) { score -= 45; reasons.push(pe <= 0 ? '静态估值为负' : '静态估值过高'); }
  else if (Number.isFinite(pe) && pe > 100) { score -= 22; reasons.push('静态估值偏高'); }
  if (Number.isFinite(pb) && pb > 15) { score -= 18; reasons.push('市净率过高'); }
  if ((item.turnoverRate || 0) > 18) { score -= 15; reasons.push('换手率过高'); }
  if (item.analysis.return20 < -12) { score -= 20; reasons.push('20日趋势仍明显下行'); }
  if (item.analysis.volume5Ratio < .6) { score -= 12; reasons.push('近5日量能不足'); }
  if (item.analysis.reboundSignal === '底部待反弹' && item.analysis.bottomDrawdown > -22) {
    score -= 35;
    reasons.push('回撤深度不足以确认底部反弹结构');
  }
  if (item.analysis.reboundScore < 65) { score -= 20; reasons.push('反弹综合评分不足'); }
  return { score: Math.max(0, Math.min(100, Math.round(score))), passed: score >= 65, reasons };
}

function assessBreakoutQuality(item) {
  const reasons = [];
  let score = 100;
  const timingRisk = assessRecommendationTimingRisk(item);
  score -= timingRisk.penalty;
  reasons.push(...timingRisk.reasons);
  const pe = finiteNumber(item.peRatio);
  const pb = finiteNumber(item.pbRatio);
  if (item.price < 3) { score -= 60; reasons.push('股价低于3元'); }
  else if (item.price < 5) { score -= 10; reasons.push('低价股波动风险'); }
  if ((item.amount || 0) < 8e7) { score -= 18; reasons.push('成交活跃度不足'); }
  if ((item.totalMarketCap || 0) > 0 && item.totalMarketCap < 2e9) { score -= 18; reasons.push('市值偏小'); }
  if (Number.isFinite(pe) && (pe <= 0 || pe > 180)) { score -= 35; reasons.push(pe <= 0 ? '静态估值为负' : '静态估值过高'); }
  else if (Number.isFinite(pe) && pe > 120) { score -= 18; reasons.push('静态估值偏高'); }
  if (Number.isFinite(pb) && pb > 18) { score -= 18; reasons.push('市净率过高'); }
  if ((item.turnoverRate || 0) > 18) { score -= 15; reasons.push('换手率过高'); }
  if (item.analysis.return20 < -8) { score -= 20; reasons.push('20日趋势仍偏弱'); }
  if (item.analysis.volume5Ratio < .6) { score -= 12; reasons.push('近5日量能不足'); }
  if (item.analysis.score < 55) { score -= 25; reasons.push('突破技术评分不足'); }
  return { score: Math.max(0, Math.min(100, Math.round(score))), passed: score >= 65, reasons };
}

function clampRecommendationScore(value) {
  return Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
}

function weightedRecommendationScore(rawScore, qualityScore, factorScore) {
  const raw = finiteNumber(rawScore);
  const quality = finiteNumber(qualityScore);
  const factor = finiteNumber(factorScore);
  const parts = [raw === null ? null : [raw, .55], factor === null ? null : [factor, .3]];
  if (quality !== null) parts.push([quality, .15]);
  const available = parts.filter(Boolean);
  if (!available.length) return null;
  const weights = available.reduce((sum, [, weight]) => sum + weight, 0);
  return clampRecommendationScore(available.reduce((sum, [score, weight]) => sum + score * weight, 0) / weights);
}

function percentileScore(values, value) {
  const valid = values.map(finiteNumber).filter(item => item !== null).sort((a, b) => a - b);
  const numericValue = finiteNumber(value);
  if (!valid.length || numericValue === null) return 50;
  const below = valid.filter(item => item <= numericValue).length;
  return clampRecommendationScore((below / valid.length) * 100);
}

function crossSectionPercentile(values, value) {
  const valid = values.map(finiteNumber).filter(item => item !== null).sort((a, b) => a - b);
  const numericValue = finiteNumber(value);
  if (valid.length < 2 || numericValue === null) return null;
  if (valid[0] === valid.at(-1)) return 50;
  const below = valid.filter(item => item < numericValue).length;
  const equal = valid.filter(item => item === numericValue).length;
  const averageRank = below + (Math.max(1, equal) + 1) / 2;
  return clampRecommendationScore(((averageRank - 1) / (valid.length - 1)) * 100);
}

function resolveRecommendationIndustry(item, directoryByCode = null) {
  const code = String(item?.code || '').slice(-6);
  const candidates = [
    item?.industry,
    directoryByCode?.get(code)?.industry,
    item?.factorAnalysis?.sectorProfile?.name,
    item?.sector
  ];
  const value = candidates.map(cleanStockName).find(name => name && !['行业待确认', '未分类', '线上搜索', '-', '--'].includes(name));
  return value || '行业待确认';
}

function recommendationDataConfidence(item) {
  const fundFlow = item?.fundFlowPeriod;
  const financialPointInTime = item?.financialAnalysis?.pointInTime;
  const stageCapitalAvailable = Boolean(fundFlow?.available && !fundFlow.estimated && !fundFlow.stale
    && (fundFlow.aggregateOnly || fundFlow.complete || Number(fundFlow.days) >= 5));
  const checks = [
    ['行业归属', resolveRecommendationIndustry(item) !== '行业待确认'],
    ['财务质量', finiteNumber(item?.qualityScore ?? item?.financialAnalysis?.quality?.score) !== null],
    ['多因子', Number(item?.factorAnalysis?.available) >= 4],
    ['财务序列', Number(item?.financialAnalysis?.available) >= 4 || Boolean(item?.financialAnalysis?.latestReport)],
    ['财务公告时点', !item?.financialAnalysis || Boolean(financialPointInTime && !financialPointInTime.unknownAvailability)],
    ['阶段资金', stageCapitalAvailable],
    ['消息时效', Boolean(item?.newsContext?.available || item?.newsContext?.items?.length)]
  ];
  const available = checks.filter(([, passed]) => passed).length;
  const score = clampRecommendationScore(available / checks.length * 100);
  return {
    score,
    label:score >= 80 ? '高' : score >= 50 ? '中等' : '低',
    available,
    total:checks.length,
    missing:checks.filter(([, passed]) => !passed).map(([name]) => name)
  };
}

const {composite, minuteEvidence} = require('./lib/composite-analysis');

function assessRecommendationHorizons(item) {
  const technical = finiteNumber(item?.technicalScore ?? item?.analysis?.score) ?? 50;
  const profile = item?.rotationProfiles?.find(row => !row.capitalStale) || item?.rotationProfiles?.[0];
  const sector = finiteNumber(profile?.rotationScore) ?? 50;
  const fundFlow = item?.fundFlowPeriod;
  const directCapital = Boolean(fundFlow?.available && !fundFlow.estimated && !fundFlow.stale
    && (fundFlow.aggregateOnly || fundFlow.complete || Number(fundFlow.days) >= 5));
  const capital = !directCapital ? 45
    : Number(fundFlow.mainNetInflow) > 0 && Number(fundFlow.netRatio) > 0 ? 82 : 28;
  const news = item?.newsLabel === '消息确认' ? 78 : item?.newsLabel === '消息谨慎' ? 25 : 50;
  const latest = finiteNumber(item?.price ?? item?.analysis?.latestPrice);
  const ma20 = finiteNumber(item?.analysis?.ma20), ma30 = finiteNumber(item?.analysis?.ma30), ma60 = finiteNumber(item?.analysis?.ma60);
  const support = finiteNumber(item?.supportPrice ?? item?.analysis?.supportPrice);
  const trend = latest !== null && ma20 !== null && ma30 !== null && ma60 !== null
    ? latest >= ma20 && ma20 >= ma30 && ma30 >= ma60 ? 85
      : latest >= ma30 && ma30 >= ma60 ? 68
        : latest < ma30 && ma30 < ma60 ? 25 : 50
    : 45;
  const financial = finiteNumber(item?.financialAnalysis?.score ?? item?.financialAnalysis?.quality?.score ?? item?.qualityScore);
  const canslim = finiteNumber(item?.canslim?.score);
  const financialSeriesComplete = Boolean(item?.financialAnalysis?.current?.available
    && item?.financialAnalysis?.annual?.available && item?.financialAnalysis?.quality?.available
    && Number(item?.financialAnalysis?.quarterCount) >= 8 && Number(item?.financialAnalysis?.annualCount) >= 3
    && item?.financialAnalysis?.pointInTime
    && Number(item.financialAnalysis.pointInTime.unknownAvailability) === 0);
  const pe = finiteNumber(item?.peRatio ?? item?.investmentAnalysis?.value?.pe);
  const pb = finiteNumber(item?.pbRatio ?? item?.investmentAnalysis?.value?.pb);
  const latestRow = item?.financialAnalysis?.rows?.[0] || null;
  const latestRoe = finiteNumber(latestRow?.roe);
  const latestReport = item?.financialAnalysis?.latestReport || latestRow?.report || '';
  const highValuationOrLoss = Boolean((pe !== null && (pe <= 0 || pe > 85))
    || (latestRoe !== null && latestRoe < 2)
    || Number(item?.financialAnalysis?.hardRisks?.length || 0) >= 2);
  const board = stockBoardMeta(item?.code);
  const fadeTrap = hasIntradayFadeTrap(item);
  const chaseGate = tPlusOneChaseBlocked(item);
  const anomaly = item?.abnormalMovement || detectStockAbnormalMovement(item, { fundFlowPeriod: item?.fundFlowPeriod });
  const leaderInfo = item?.moduleLeaderProfile || (item?.rotationProfiles?.length ? evaluateStockModuleAndLeader(item, item.rotationProfiles) : null);
  const leaderShortBonus = leaderInfo?.tier === 'leader' ? 4 : leaderInfo?.tier === 'core' ? 2 : leaderInfo?.tier === 'laggard' ? -4 : 0;
  const anomalyShortAdj = anomaly.active ? Math.max(-14, Math.min(5, anomaly.scoreAdjustment || 0)) : 0;
  const capitalWindow = analyzeCapitalWindows(item?.fundFlowPeriod, item?.analysis?.tradeDate);
  const reboundOverstretched = item?.signal === '已反弹' && Number(item?.analysis?.reboundFromBottom || 0) > 25;
  const volumeRatio = finiteNumber(item?.analysis?.volumeRatio ?? item?.volumeRatio);
  const shortScore = clampRecommendationScore(technical * .5 + sector * .2 + capital * .2 + news * .1
    + leaderShortBonus + anomalyShortAdj
    - (isExplosiveVolume(volumeRatio) ? 20 : 0)
    - (fadeTrap ? 18 : 0)
    - (chaseGate.reason === 'intraday-main-outflow-veto' ? 16 : chaseGate.reason === 'board-chase-cap-exceeded' ? 12 : 0));
  const swingScore = clampRecommendationScore(technical * .4 + sector * .2 + capital * .2 + trend * .2
    + (leaderInfo?.tier === 'leader' ? 3 : leaderInfo?.tier === 'laggard' ? -3 : 0)
    - (capitalWindow.weakening ? 12 : 0)
    - (reboundOverstretched ? 10 : 0));
  // Financial quality can be embedded in CANSLIM; count the fundamental block once.
  const longParts = [financial, canslim, trend].filter(value => value !== null);
  const rawLongScore = longParts.length >= 2 ? clampRecommendationScore(
    (financial ?? 50) * .4 + (canslim ?? 50) * .35 + trend * .25 - (highValuationOrLoss ? 22 : 0)) : 0;
  const longScore = rawLongScore;
  const blocked = Boolean(item?.entryAssessment?.contextRisks?.length)
    || ['破位', '结构偏弱', '公司风险'].includes(item?.entryAssessment?.status);
  const sessionGuide = tPlusOneSessionGuide(item?.recommendationContext?.evaluatedAt || item?.quoteObservedAt || Date.now());
  const timing = item?.executionTiming || executionWindow(item?.recommendationContext?.evaluatedAt || item?.quoteObservedAt || Date.now());
  const earliestSell = timing?.sellDate || '次一交易日';
  const shortQualified = !blocked && !chaseGate.blocked && !anomaly.hardBearishAnomaly && shortScore >= 70
    && Boolean(item?.momentumDecision?.passed
      || ['强势追踪','突破确认','接近突破','突破蓄势','可分批入场','首次缩量回踩，核验承接'].includes(item?.signal)
      || item?.analysis?.firstPullback
      || ['突破确认','接近突破','突破蓄势'].includes(item?.analysis?.breakoutPotential?.status || item?.analysis?.consolidationBreakout?.status));
  const swingQualified = !blocked && !capitalWindow.weakening && !reboundOverstretched && swingScore >= 65 && trend >= 50;
  const longQualified = !blocked && !highValuationOrLoss && financialSeriesComplete && longParts.length >= 3 && longScore >= 65 && trend >= 50;
  const latestFundamentalNote = [
    latestReport ? `最新${latestReport}` : '',
    latestRoe !== null ? `ROE ${latestRoe.toFixed(1)}%` : '',
    pe !== null ? `PE ${pe.toFixed(1)}` : '',
    pb !== null ? `PB ${pb.toFixed(2)}` : ''
  ].filter(Boolean).join('、');
  const profiles = [
    {
      key:'short',
      label:'短期',
      days:'1-3个交易日',
      score:shortScore,
      qualified:shortQualified,
      rating:blocked || fadeTrap || anomaly.hardBearishAnomaly || chaseGate.reason === 'intraday-main-outflow-veto' ? '暂缓介入'
        : chaseGate.reason === 'board-chase-cap-exceeded' ? 'T+1禁追·等回踩'
          : shortQualified ? '适宜介入' : shortScore >= 60 ? '蓄势观察' : '谨慎观望',
      basis:`技术${technical}、板块${sector}、主力资金${capital}、消息${news}${leaderInfo?.available ? ` · ${leaderInfo.role}` : ''}${anomaly.active ? ` · 异动：${anomaly.primaryType}` : ''}${fadeTrap ? '；日内长上影回落扣分' : ''}${chaseGate.reason === 'board-chase-cap-exceeded' ? `；超${board.board}+${board.chaseCapPct}%禁追线` : ''}`,
      tPlusOneWindow:`${sessionGuide.windowLabel}；A股T+1当日买入最早 ${earliestSell} 可卖，${board.board}盘中涨幅超+${board.chaseCapPct}%严禁追高`,
      takeProfit:'次日冲高+3%~+6%分批止盈；若强势封板则顺延观察次日竞价溢价',
      stopRule:`T+3时间止损铁律：买入满3个交易日不脱离成本或收盘跌破${support !== null ? '¥' + support.toFixed(2) : 'MA5/支撑位'}无条件离场`
    },
    {
      key:'medium',
      label:'中期',
      days:'5-20个交易日',
      score:swingScore,
      qualified:swingQualified,
      rating:blocked || trend < 35 ? '趋势未成'
        : capitalWindow.weakening ? '资金转弱·观望'
          : swingQualified ? '适宜波段' : swingScore >= 58 ? '回踩观察' : '谨慎观望',
      basis:`技术${technical}、板块${sector}、阶段资金${capital}、均线趋势${trend}${reboundOverstretched ? '；低点反弹已超25%防追高' : ''}`,
      tPlusOneWindow:'优先在回踩MA10/MA20缩量企稳日尾盘14:30-14:55分批建仓（当日买次日方可卖）',
      takeProfit:'波段参考空间+10%~+18%，触及前高阻力或单日量比>4倍滞涨减半仓',
      stopRule:`以MA20${ma20 !== null ? '（¥' + ma20.toFixed(2) + '）' : ''}及箱底作为波段生命线，连续2日收盘失守清仓`
    },
    {
      key:'long',
      label:'长期',
      days:'60-120个交易日',
      score:longScore,
      qualified:longQualified,
      rating:highValuationOrLoss ? '仅限短博·不宜长拿'
        : longQualified ? '适宜配置'
          : (financial ?? 0) >= 65 && trend >= 50 ? '价值观察（最新期）' : '暂不具备长持条件',
      basis:financialSeriesComplete
        ? `至少8个季度、3个年度的时点可用财务序列已核验${latestFundamentalNote ? `（${latestFundamentalNote}）` : ''}，基本面、CANSLIM与中期趋势共${longParts.length}项可核验${highValuationOrLoss ? '；但估值偏高或盈利承压，不宜长拿' : ''}`
        : `长期财务序列不足8季/3年或公告可知时点未完整核验${latestFundamentalNote ? `（兼容${latestFundamentalNote}）` : ''}；${highValuationOrLoss ? '高估值或业绩承压，仅限短博·不宜长拿' : '仅作最新财报周期观察参考'}`,
      tPlusOneWindow:'仅在估值合理且回踩MA60/半年线走平时分批配置，不在情绪高潮期建长仓',
      takeProfit:'行业景气与ROE延续则沿MA60持有；动态PE进入高估区或逻辑兑现分批止盈',
      stopRule:`单季扣非净利转差、核心逻辑证伪或有效跌破MA60${ma60 !== null ? '（¥' + ma60.toFixed(2) + '）' : ''}止损退出`
    }
  ];
  const qualified = profiles.filter(row => row.qualified);
  const chosen = item?.momentumDecision?.passed && profiles[0].qualified
    ? profiles[0]
    : qualified.length
      ? [...qualified].sort((a, b) => b.score - a.score)[0]
      : [...profiles.filter(row => row.key !== 'long' || (!highValuationOrLoss && row.score >= 68))]
          .sort((a, b) => b.score - a.score)[0] || profiles[0];
  const primaryMode = chosen.qualified ? 'qualified' : 'observe';
  return {
    primary:chosen.label,
    primaryMode,
    displayLabel:chosen.qualified ? chosen.label : `${chosen.label}·观察`,
    days:chosen.days,
    score:chosen.score,
    board,
    sessionGuide,
    profiles
  };
}

function buildStrategyScoreCard(item, snapshot = {}) {
  const technical = finiteNumber(item?.technicalScore ?? item?.analysis?.score);
  const recommendation = finiteNumber(item?.signalScore ?? item?.score);
  const canslim = finiteNumber(item?.canslim?.score);
  const factor = finiteNumber(item?.factorAnalysis?.score);
  const confidence = finiteNumber(item?.dataConfidence?.score);
  return {
    schemaVersion:1,
    snapshotId:snapshot.snapshotId || item?.recommendationContext?.snapshotId || '',
    tradeDate:snapshot.tradeDate || item?.analysis?.tradeDate || '',
    observedAt:snapshot.observedAt || item?.recommendationContext?.evaluatedAt || '',
    observationPhase:snapshot.observationPhase || item?.analysis?.observationPhase || null,
    modelVersion:RECOMMENDATION_MODEL_VERSION,
    technical,
    recommendation,
    canslim,
    factor,
    confidence,
    labels:{technical:'技术评分',recommendation:'推荐评分',canslim:'CANSLIM评分',factor:'多因子评分',confidence:'数据可信度'},
    note:'各分数含义不同；推荐列表、详情和收藏应读取同一快照字段，刷新后不得覆盖收藏时快照。'
  };
}

function filterResolvedRecommendations(items) {
  const result = { items:[], rejected:[] };
  for (const item of items || []) {
    const industry = resolveRecommendationIndustry(item);
    if (industry === '行业待确认') result.rejected.push({code:String(item?.code || ''), reason:'industry-unresolved'});
    else result.items.push({...item, industry});
  }
  return result;
}

function resolveEntryPermission(item = {}) {
  if (['blocked','expired','completed'].includes(item.planState?.state)) return item.planState.state === 'completed' ? 'expired' : item.planState.state;
  const entryStatus = String(item.entryAssessment?.status || '');
  if (/破位|失效|退潮|风险/.test(entryStatus) || item.analysis?.trendBroken) return 'blocked';
  if (/过期/.test(entryStatus)) return 'expired';
  if (item.planState) {
    const permission = item.planState.currentPermission;
    return ['watch','armed','allowed','blocked','expired'].includes(permission) ? permission : 'watch';
  }
  const explicit = item.strategyDecision?.entryPermission || item.entryPermission;
  if (['watch','armed','allowed','blocked','expired'].includes(explicit)) return explicit;
  if (item.entryAssessment?.allowed === true) return 'allowed';
  return item.momentumDecision?.firstPullback ? 'armed' : 'watch';
}

let planStateWrite = Promise.resolve();
function saveEntryPlanStates(updates = []) {
  if (!updates.length || !isMainThread) return Promise.resolve();
  const file = path.join(dataRootPath(),'data','recommendation-plans.json');
  const task = planStateWrite.catch(()=>{}).then(async()=>{
    const loaded = (await readJsonWithBackup(file,{schemaVersion:1,active:{},terminal:[]})).value;
    const value = {...loaded,active:{...loaded.active},terminal:[...(loaded.terminal || [])]};
    let changed = false;
    for (const row of updates) {
      const key = `${row.code}:${row.track}`;
      const prior = value.active[key];
      if (prior?.planId === row.planId && ['blocked','expired','completed'].includes(prior.state)) {
        Object.assign(row,prior);
        continue;
      }
      if (Date.parse(prior?.updatedAt || '') > Date.parse(row.updatedAt || '')) continue;
      if (prior && prior.planId !== row.planId) {
        value.terminal.push(prior);
        changed = true;
      }
      const nextSerialized = JSON.stringify(row);
      const prevSerialized = prior ? JSON.stringify(prior) : '';
      if (nextSerialized !== prevSerialized) {
        value.active[key] = row;
        changed = true;
      }
    }
    if (!changed) return;
    value.terminal = value.terminal.slice(-1000);
    await atomicWriteJson(file,value,{compact:true});
  });
  planStateWrite = task;
  return task;
}

async function attachEntryPlanLifecycle(result) {
  const loaded = (await readJsonWithBackup(path.join(dataRootPath(),'data','recommendation-plans.json'),{active:{}})).value;
  const updates = [];
  result.planTracking = [];
  const cutoffAt = result.inputCutoffAt || new Date().toISOString();
  for (const previous of Object.values(loaded.active || {})) {
    if (['watch','armed','allowed'].includes(previous.state) && previous.entryExpiryDate < result.tradeDate) {
      const expired = advanceEntryPlan(previous,{code:previous.code,track:previous.track,modelVersion:previous.modelVersion,
        tradeDate:result.tradeDate,cutoffAt,analysis:{tradeDate:previous.formationDate}});
      loaded.active[`${previous.code}:${previous.track}`] = expired;
      updates.push(expired);
    }
  }
  result.experimentManifest = (await readJsonWithBackup(experimentManifestFile(),null)).value
    || createStrategyExperimentManifest({freezeDate:chinaClockParts(Date.parse(cutoffAt)).date,frozenAt:cutoffAt,
      modelVersion:RECOMMENDATION_MODEL_VERSION,rules:{...RESEARCH_ACCOUNT_RULES,slippageBps:5}});
  const themeManifestPath = path.join(dataRootPath(),'data','strategy-experiments','theme-20261010-shadow-v1.json');
  result.themeExperimentManifest = (await readJsonWithBackup(themeManifestPath,null)).value;
  if (!result.themeExperimentManifest) {
    result.themeExperimentManifest = createThemeShadowManifest({frozenAt:cutoffAt,modelVersion:RECOMMENDATION_MODEL_VERSION});
    if (isMainThread) await atomicWriteJson(themeManifestPath,result.themeExperimentManifest);
  }
  result.qualityExperimentManifest = (await readJsonWithBackup(qualityExperimentManifestFile(),null)).value;
  if (!result.qualityExperimentManifest) {
    result.qualityExperimentManifest = createWeeklyQualityManifest({frozenAt:cutoffAt,modelVersion:RECOMMENDATION_MODEL_VERSION});
    if (isMainThread) await atomicWriteJson(qualityExperimentManifestFile(),result.qualityExperimentManifest);
  }
  for (const [track,field] of [['A','recommendations'],['B','momentumRecommendations']]) {
    const visible = result[field] || [];
    const tracking = (result.planTrackingCandidates || []).filter(item=>loaded.active?.[`${item.code}:${track}`]
      && !visible.some(row=>row.code === item.code)).map(item=>({...item,lifecycleOnly:true}));
    const inputRows = [...visible,...tracking];
    const settled = await settleWithConcurrency(inputRows,4,async (item,index)=>{
      if (!item.analysis?.tradePlan) return item;
      const previous = loaded.active?.[`${item.code}:${track}`];
      let minuteBars = [];
      if (previous?.setup === 'first-pullback' && ['armed','allowed'].includes(previous.state)
        && result.tradeDate >= previous.earliestBuyDate && result.tradeDate <= previous.entryExpiryDate) {
        try {
          const chart = await fetchStockChart({code:item.code,period:'five-day',force:true});
          if (!chart.stale) minuteBars = completedFiveMinuteBars(chart.rows,cutoffAt);
        } catch (error) { result.warnings.push(`${item.name}回踩确认分时数据不可用：${error.message}`); }
      }
      const previousIntraday = loaded.active?.[`${item.code}:${track}60`];
      let intradayStructure = null;
      if (index < 8 || previousIntraday && !['blocked','expired','completed'].includes(previousIntraday.state)) {
        try {
          const chart = await fetchStockChart({code:item.code,period:'hour60',force:Boolean(previousIntraday)});
          if (!chart.stale) intradayStructure = chart.structure;
          if (intradayStructure?.state === 'retest-confirmed' && !minuteBars.length) {
            const fiveDay = await fetchStockChart({code:item.code,period:'five-day',force:true});
            if (!fiveDay.stale) minuteBars = completedFiveMinuteBars(fiveDay.rows,cutoffAt);
          }
        } catch (error) { result.warnings.push(`${item.name}60分钟结构暂不可用：${error.message}`); }
      }
      const decisionAt = new Date().toISOString();
      const capital = analyzeCapitalWindows(item.fundFlowPeriod,result.tradeDate);
      const planState = advanceEntryPlan(previous,{code:item.code,track,modelVersion:RECOMMENDATION_MODEL_VERSION,
        tradeDate:result.tradeDate,cutoffAt:decisionAt,analysis:item.analysis,quote:{...item,quoteObservedAt:item.quoteObservedAt || item.fetchedAt},
        contextAllowed:!recommendationContextBlocked(item) && !capital.weakening
          && (previous?.setup !== 'first-pullback' && !item.analysis.firstPullback || capital.confirmed && !capital.stale),
        snapshotId:result.snapshotId,signalBar:{high:item.high},marketRegime:result.marketRegime,riskProfile:item.riskProfile,minuteBars});
      updates.push(planState);
      const formalPermission = resolveEntryPermission({...item,planState});
      const planned = {...item,planState,entryPermission:formalPermission,
        strategyDecision:item.strategyDecision ? {...item.strategyDecision,entryPermission:formalPermission} : null};
      if (intradayStructure) planned.intradayStructure = intradayStructure;
      const structureDate = intradayStructure?.structureReadyAt
        ? chinaClockParts(Date.parse(intradayStructure.structureReadyAt)).date : '';
      const structureFresh = structureDate === result.tradeDate || nextTradingDay(structureDate) === result.tradeDate;
      if (previousIntraday || structureFresh && intradayStructure?.state === 'retest-confirmed') {
        const intradayAnalysis = {...item.analysis,firstPullback:false,
          tradePlan:{...item.analysis.tradePlan,setupType:'range-retest-60m-v1'}};
        const intradayPlan = advanceEntryPlan(previousIntraday,{code:item.code,track:`${track}60`,
          modelVersion:'2026-10-09-theme-entry-v1',tradeDate:result.tradeDate,cutoffAt:decisionAt,
          analysis:intradayAnalysis,quote:{...item,quoteObservedAt:item.quoteObservedAt || item.fetchedAt},
          contextAllowed:!recommendationContextBlocked(item) && !capital.weakening,
          marketRegime:result.marketRegime,riskProfile:item.riskProfile,minuteBars,intradayStructure,
          snapshotId:result.snapshotId});
        planned.intradayPlanState = intradayPlan;
        updates.push(intradayPlan);
      }
      const sector = resolveStockRotationProfiles(item,result.sectors)[0];
      const shadowEntry = planState.setup === 'first-pullback' && planState.currentPermission === 'allowed'
        ? {...planned,entryPermission:'allowed',entryAssessment:{allowed:true},
          planState:{...planState,tradePlan:{...planState.tradePlan,enabled:true}},analysis:{...item.analysis,entryAssessment:{allowed:true}}} : null;
      planned.shadowExperiments = evaluateStrategyExperiments(planned,{tradeDate:result.tradeDate,cutoffAt:decisionAt,
        marketRegime:{...result.marketRegime,tradeDate:result.tradeDate,observedAt:result.quoteObservedAt},
        sector:sector ? {...sector,tradeDate:sector.capitalTradeDate,observedAt:sector.capitalObservedAt} : null,shadowEntry});
      planned.shadowExperiments.push(...evaluateThemeShadowExperiments(planned,{manifest:result.themeExperimentManifest,
        tradeDate:result.tradeDate,cutoffAt:decisionAt,theme:sector?.themeRegime}));
      planned.shadowExperiments.push(...evaluateWeeklyQualityShadow({...planned,track,modelVersion:RECOMMENDATION_MODEL_VERSION},{
        manifest:result.qualityExperimentManifest,tradeDate:result.tradeDate,cutoffAt:decisionAt,
        marketRegime:{...result.marketRegime,tradeDate:result.tradeDate,observedAt:result.quoteObservedAt},
        sector:sector ? {...sector,tradeDate:sector.capitalTradeDate,observedAt:sector.capitalObservedAt,
          stale:sector.capitalStale,estimated:sector.capitalEstimated} : null}));
      planned.shadowExperiments.push(evaluateFlowShadow(sector,result.tradeDate,decisionAt));
      planned.shadowExperiments.push(evaluateMarketDiffusionShadow({...planned,track},{
        tradeDate:result.tradeDate,cutoffAt:decisionAt,observedAt:result.quoteObservedAt,
        breadth:result.breadth,sectors:result.sectors}));
      planned.shadowDecisionInput = {code:item.code,track,signalId:`${planState.planId}:${planState.revision}`,
        tradeDate:result.tradeDate,cutoffAt:decisionAt,
        entryPermission:formalPermission,entryAssessment:{allowed:item.entryAssessment?.allowed},planState,
        decisionEvent:planState.decisionEvent,themes:resolveStockRotationProfiles(item,result.sectors).map(row=>row.name),
        shadowExperiments:planned.shadowExperiments.filter(row=>['H5','H6','H7','Q1','Q2','Q3','S1','S2','S3','S4','R1','R2'].includes(row.id)),
        intradayPlanState:planned.intradayPlanState ? {
          planId:planned.intradayPlanState.planId,state:planned.intradayPlanState.state,
          currentPermission:planned.intradayPlanState.currentPermission,
          tradePlan:planned.intradayPlanState.tradePlan,decisionEvent:planned.intradayPlanState.decisionEvent
        } : null,
        marketRegime:{...result.marketRegime,tradeDate:result.tradeDate,observedAt:result.quoteObservedAt},
        sector:sector ? {tradeDate:sector.capitalTradeDate,observedAt:sector.capitalObservedAt,
          participation:sector.participation,count:sector.count,shadowRotation:sector.shadowRotation,
          rotationIntraday:sector.rotationIntraday,
          stale:sector.capitalStale,estimated:sector.capitalEstimated} : null};
      if (shadowEntry) planned.shadowDecisionInput.shadowEntry = {entryPermission:'allowed',entryAssessment:{allowed:true},
        planState:shadowEntry.planState,decisionEvent:planState.decisionEvent};
      return planned;
    });
    const plannedRows = settled.map((row,index)=>row.status === 'fulfilled' ? row.value : {
      ...inputRows[index],entryPermission:'watch',strategyDecision:{...inputRows[index].strategyDecision,entryPermission:'watch'},
      entryAssessment:{...inputRows[index].entryAssessment,allowed:false,status:'计划待核验',summary:row.reason?.message || String(row.reason)}});
    result[field] = plannedRows.filter(row=>!row.lifecycleOnly);
    result.planTracking.push(...plannedRows.filter(row=>row.lifecycleOnly).map(row=>({...row,track})));
  }
  result.planUpdates = updates;
  result.recommendationCoverage ||= {};
  result.recommendationCoverage.planFunnel = summarizeEntryPlans([
    ...(result.recommendations || []),...(result.momentumRecommendations || [])]);
  result.inputCutoffAt = new Date().toISOString();
  return result;
}

function experimentManifestFile() {
  return path.join(dataRootPath(),'data','strategy-experiments','plan10-08v2.json');
}

function qualityExperimentManifestFile() {
  return path.join(dataRootPath(),'data','strategy-experiments','close-quality-20261104-shadow-v6.json');
}

function saveExperimentManifest(manifest) {
  if (!manifest || !isMainThread) return Promise.resolve(manifest);
  const task = planStateWrite.catch(()=>{}).then(async()=>{
    const prior = (await readJsonWithBackup(experimentManifestFile(),null)).value;
    if (prior) return prior;
    await atomicWriteJson(experimentManifestFile(),manifest);
    return manifest;
  });
  planStateWrite = task;
  return task;
}

function synchronizeSavedEntryPermissions(result) {
  for (const row of [...(result.recommendations || []),...(result.momentumRecommendations || []),...(result.planTracking || [])]) {
    row.entryPermission = resolveEntryPermission(row);
    if (row.strategyDecision) row.strategyDecision = {...row.strategyDecision,entryPermission:row.entryPermission};
  }
}

function completedFiveMinuteBars(rows, cutoffAt) {
  const cutoff = Date.parse(cutoffAt);
  return (rows || []).flatMap(row=>{
    const match = String(row.time || '').match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/);
    if (!match) return [];
    const tradeDate = `${match[1]}-${match[2]}-${match[3]}`;
    const time = `${tradeDate}T${match[4]}:${match[5]}:00+08:00`;
    const at = Date.parse(time);
    // Some public sources label candles by their opening minute; wait a full interval.
    const closedAt = new Date(at + 5 * 60000).toISOString();
    return at + 5 * 60000 <= cutoff ? [{...row,time,closedAt,tradeDate,isFinal:true,source:row.source || '腾讯5分钟K线'}] : [];
  });
}

function buildRecommendationLedgerEntry(result) {
  const compact = (item, track) => {
    const tradePlan = item.planState?.tradePlan || item.analysis?.tradePlan || item.tradePlan || null;
    const entryPermission = resolveEntryPermission(item);
    const role = item.roleAssessment?.primaryRole || item.primaryRole ? {
      primaryRole:item.roleAssessment?.primaryRole || item.primaryRole,
      entryPermission,
      reasons:item.roleAssessment?.reasons || item.secondaryRoles || []
    } : classifyRecommendationRole({
      ...item,
      analysis:item.analysis || {},
      capital:item.recommendationContext?.capital || item.capital || {},
      sector:item.recommendationContext?.sector || item.sectorContext || {},
      entryPermission
    });
    const observedAt = item.quoteObservedAt || item.fetchedAt || item.recommendationContext?.evaluatedAt || result?.fetchedAt || '';
    const planState = item.planState;
    const signalId = planState ? `${planState.planId}:${planState.revision}`
      : `${result?.tradeDate || ''}-${item.code || ''}-${track}-${item.analysisId || item.scoreCard?.snapshotId || ''}`;
    const resolvedPermission = role.entryPermission;
    const eventType = resolvedPermission === 'allowed' ? 'entry-allowed' : resolvedPermission === 'armed' ? 'entry-armed'
      : resolvedPermission === 'blocked' ? 'entry-blocked' : resolvedPermission === 'expired' ? 'entry-expired' : 'observation';
    return {
    code:item.code, name:item.name, industry:item.industry, signal:item.signal,
    lifecycleOnly:Boolean(item.lifecycleOnly),
    strategy:item.recommendationTier, score:item.signalScore, technicalScore:item.technicalScore,
    holdingPeriod:item.holdingPeriod, holdingDays:item.holdingProfile?.days,
    dataConfidence:item.dataConfidence, entryStatus:item.entryAssessment?.status,
    price:item.price, changePct:item.changePct, tradeDate:item.analysis?.tradeDate || result?.tradeDate || '',
    analysisId:item.analysisId || item.scoreCard?.snapshotId || '',
    scoreCard:item.scoreCard || null, context:item.recommendationContext || null,
    strategyDecision:item.strategyDecision ? {
      ...item.strategyDecision,
      entryPermission:resolvedPermission,
      actionStatus:resolvedPermission
    } : null,
    strategyId:item.strategyDecision?.primaryStrategyId || '',
    strategyEvaluations:item.strategyEvaluations || [],
    signalId,
    track,
    primaryRole:role.primaryRole,
    secondaryRoles:role.reasons,
    entryPermission:role.entryPermission,
    earliestBuyDate:planState?.earliestBuyDate || tradePlan?.earliestBuyDate || item.executionTiming?.buyDate || '',
    earliestSellDate:planState?.earliestSellDate || tradePlan?.earliestSellDate || item.executionTiming?.sellDate || '',
    entryExpiryDate:planState?.entryExpiryDate || tradePlan?.entryExpiryDate || (item.executionTiming?.buyDate
      ? [0,1].reduce(date => date && nextTradingDay(date), item.executionTiming.buyDate) : null),
    entryPolicy:item.signal || item.entryAssessment?.status || '观察',
    episodeId:planState?.planId || `${item.code || ''}-${track}-${item.strategyDecision?.primaryStrategyId || 'legacy'}-${result?.tradeDate || ''}`,
    planId:planState?.planId || '',planRevision:planState?.revision || null,
    planState:planState?.state || '',planReason:planState?.reason || '',
    formationDate:planState?.formationDate || '',invalidated:['blocked','expired','completed'].includes(planState?.state),
    tradePlan:planState?.tradePlan || tradePlan,
    maxEntryPrice:planState?.tradePlan?.maxEntryPrice ?? tradePlan?.maxEntryPrice ?? null,
    targetEvidence:planState?.tradePlan?.targetEvidence || tradePlan?.targetEvidence || null,
    transactionCostPct:tradePlan?.transactionCostPct ?? null,
    costAssumptions:tradePlan?.transactionCostPct == null ? null : {entryBps:Number(tradePlan.transactionCostPct)*50,exitBps:Number(tradePlan.transactionCostPct)*50,estimated:true},
    shadowExperiments:item.shadowExperiments || [],
    shadowDecisionInput:item.shadowDecisionInput || null,
    businessRelation:item.momentumDecision?.profile?.businessRelation || null,
    businessRelationEvidence:item.momentumDecision?.profile?.businessRelationEvidence || null,
    invalidation:tradePlan?.invalidation || item.entryAssessment?.risk || '',
    setupType:tradePlan?.setupType || '',
    triggerPrice:tradePlan?.confirmationPrice ?? null,
    expectedEntryPrice:tradePlan?.expectedEntryPrice ?? null,
    invalidationPrice:tradePlan?.invalidationPrice ?? null,
    stressExitPrice:tradePlan?.stressExitPrice ?? null,
    rewardRisk:tradePlan?.rewardRisk ?? null,
    researchEntryEligible:Boolean(tradePlan?.researchEntryEligible && resolvedPermission === 'allowed'),
    triggeredAt:resolvedPermission === 'allowed' ? planState?.triggeredAt || observedAt || result?.publishedAt || '' : '',
    triggerReferencePrice:planState?.triggerReferencePrice ?? null,
    decisionEvent:planState?.decisionEvent ? {...planState.decisionEvent,entryPermission:resolvedPermission}
      : {id:`${signalId}:${eventType}`,type:eventType,occurredAt:observedAt || result?.publishedAt || '',entryPermission:resolvedPermission},
    rejectionReasons:item.strategyDecision?.reasons || [],
    quote:{
      price:item.price,
      previousClose:item.prevClose,
      changePct:item.changePct,
      observedAt,
      tradeDate:item.tradeDate || item.analysis?.tradeDate || result?.tradeDate || '',
      source:item.source || '',
      status:item.stale ? 'stale' : observedAt ? 'observed' : 'unknown'
    },
    sectorSnapshotId:item.recommendationContext?.sector?.snapshotId || '',
    marketSnapshotId:item.recommendationContext?.snapshotId || '',
    newsSnapshotIds:(item.newsContext?.items || []).map(news => news.id || news.link).filter(Boolean),
    quality:{
      missingFields:[!observedAt && 'quoteObservedAt', !item.industry && 'industry'].filter(Boolean),
      staleFields:item.stale ? ['quote'] : [],
      coverage:item.dataConfidence || null,
      sourceWarnings:item.errors || []
    }
  };
  };
  const publishedAt = result?.publishedAt || '';
  return {
    schemaVersion:3,
    dataContractVersion:STRATEGY_DATA_CONTRACT_VERSION,
    implementationVersion:IMPLEMENTATION_VERSION,
    planContractVersion:PLAN_CONTRACT_VERSION,
    experimentManifest:result?.experimentManifest || null,
    batchId:result?.snapshotId || result?.recommendationCoverage?.snapshotId || crypto.randomUUID(),
    generatedAt:result?.fetchedAt || new Date().toISOString(),
    inputCutoffAt:result?.inputCutoffAt || result?.fetchedAt || '',
    computedAt:result?.computedAt || '',
    publishedAt,
    quoteObservedAt:result?.quoteObservedAt || result?.observationPhase?.observedAt || '',
    tradeDate:result?.tradeDate || '',
    modelVersion:result?.recommendationCoverage?.modelVersion || RECOMMENDATION_MODEL_VERSION,
    parameterVersion:result?.recommendationCoverage?.parameterVersion || RECOMMENDATION_MODEL_VERSION,
    observationPhase:result?.observationPhase || null,
    coverage:result?.recommendationCoverage || {},
    recommendations:[...(result?.recommendations || []),...(result?.planTracking || []).filter(row=>row.track === 'A')].map(item => compact(item, 'A')),
    momentumRecommendations:[...(result?.momentumRecommendations || []),...(result?.planTracking || []).filter(row=>row.track === 'B')].map(item => compact(item, 'B')),
    shortReboundCandidates:(result?.shortReboundCandidates || []).map(item => ({...compact(item, 'R'),
      shortRebound:item.shortRebound,shortReboundSelection:item.shortReboundSelection,
      shortT1Alpha:item.shortT1Alpha || item.shortRebound?.t1Alpha || null,
      shadowOnly:true,entryPermission:'shadow-only',triggeredAt:'',
      triggerEvent:null,researchEntryEligible:false,strategyDecision:item.strategyDecision
        ? {...item.strategyDecision,entryPermission:'shadow-only',actionStatus:'shadow-only'} : null})),
    rejectedCandidates:result?.recommendationCoverage?.rejectedCandidates || []
  };
}

function extractFactorScore(item, key) {
  const factors = item?.factorAnalysis?.factors ?? item?.factors;
  if (Array.isArray(factors)) return finiteNumber(factors.find(row => row?.key === key)?.score);
  return finiteNumber(factors?.[key]?.score);
}

function attachRecommendationMetadata(item) {
  const abnormalMovement = item.abnormalMovement || detectStockAbnormalMovement(item, { fundFlowPeriod: item.fundFlowPeriod });
  const moduleLeaderProfile = item.moduleLeaderProfile || evaluateStockModuleAndLeader(item, item.rotationProfiles || [], item.themeRegimes || []);
  item = { ...item, abnormalMovement, moduleLeaderProfile };
  const dataConfidence = recommendationDataConfidence(item);
  const holdingProfile = assessRecommendationHorizons(item);
  const analysis = item.analysis || {};
  const breakout = analysis.consolidationBreakout || analysis.breakoutPotential || {};
  const support = finiteNumber(analysis.supportPrice);
  const price = finiteNumber(item.price ?? analysis.latestPrice);
  const relativeSector = (item.rotationProfiles || []).find(row => row.capitalTradeDate === analysis.tradeDate
    && row.memberCodes?.some(code => String(code).slice(-6) === String(item.code))
    && !row.capitalStale && !row.capitalEstimated && finiteNumber(row.averageChangePct) !== null
    && Number.isFinite(Date.parse(row.quoteObservedAt || '')) && Number.isFinite(Date.parse(item.quoteObservedAt || ''))
    && Math.abs(Date.parse(row.quoteObservedAt)-Date.parse(item.quoteObservedAt)) <= 5*60000);
  const roleAssessment = classifyRecommendationRole({
    ...item,
    relativeStrength:extractFactorScore(item, 'leadership') ?? finiteNumber(item.rps20),
    sectorRelative:{comparable:Boolean(relativeSector && finiteNumber(item.changePct) !== null),
      sectorChangePct:relativeSector?.averageChangePct,stockChangePct:item.changePct},
    distanceToResistancePct:finiteNumber(breakout.distanceToBreakoutPct ?? analysis.distanceToBreakout),
    capital:item.recommendationContext?.capital || item.capital || {},
    sector:item.recommendationContext?.sector || item.sectorContext || {},
    entryPermission:item.entryAssessment?.allowed === false && /破位|失效/.test(String(item.entryAssessment?.status || '')) ? 'blocked' : undefined,
    analysis:{
      trendBroken:/破位|结构失效/.test(`${item.entryAssessment?.status || ''} ${analysis.summary || ''}`),
      breakoutConfirmed:Boolean(breakout.breakoutConfirmed),
      firstPullback:Boolean(analysis.breakoutContext?.firstPullback || analysis.firstPullback),
      volumeRatio:finiteNumber(analysis.volumeRatio),
      boxStable:Boolean(breakout.isConsolidating),
      volumeCompressed:finiteNumber(breakout.volumeCompressionRatio) !== null && Number(breakout.volumeCompressionRatio) <= 1,
      supportIntact:support !== null && price !== null && price >= support
    }
  });
  const result = {
    ...item,
    executionTiming:executionWindow(item.recommendationContext?.evaluatedAt || Date.now()),
    dataConfidence,
    holdingProfile,
    holdingPeriod:holdingProfile.primary,
    primaryRole:roleAssessment.primaryRole,
    secondaryRoles:roleAssessment.reasons,
    roleAssessment:{...roleAssessment,mode:'shadow'}
  };
  return {...result, scoreCard:buildStrategyScoreCard(result)};
}

function attachStrategyPlatform(item, context = {}) {
  const analysis = item.analysis || {};
  const leadership = extractFactorScore(item, 'leadership') ?? extractFactorScore(item, 'momentum');
  const factor = {
    code:item.code,
    close:finiteNumber(item.price ?? analysis.latestPrice),
    high20:finiteNumber(analysis.breakoutPrice ?? analysis.consolidationBreakout?.boxHigh ?? item.high),
    previousHigh20:finiteNumber(analysis.breakoutPrice ?? analysis.consolidationBreakout?.boxHigh),
    ma20:finiteNumber(analysis.ma20),
    ma30:finiteNumber(analysis.ma30),
    volumeRatio:finiteNumber(analysis.volumeRatio),
    drawdown20:finiteNumber(analysis.pathMetrics?.drawdowns?.[20] ?? analysis.distanceToBreakout),
    breakoutContext:analysis.breakoutContext || null,
    volatility20:finiteNumber(analysis.consolidationBreakout?.boxAmplitudePct),
    returns:{d20:finiteNumber(analysis.return20), d60:finiteNumber(analysis.return60), d120:finiteNumber(analysis.pathMetrics?.returns?.[120]), d250:finiteNumber(analysis.pathMetrics?.returns?.[250])},
    rps20:leadership,
    rps60:leadership,
    rps120:leadership,
    rps250:leadership,
    rpsScope:'current-candidate-sample',
    dataCoverage:{history:Number(analysis.historyCoverage || 0)}
  };
  const matchedRotation = item.rotationProfiles?.find(profile => !profile.capitalStale
    && (profile.confirmed || profile.qualified || profile.capitalTrend?.confirmed || profile.shadowRotation?.confirmed));
  const evaluations = evaluateStrategyRegistry(factor, {
    sectorRotation:matchedRotation
      ? {...matchedRotation, confirmed:true, score:finiteNumber(matchedRotation.score ?? matchedRotation.rotationScore)}
      : {},
    qualityScore:item.qualityScore ?? item.financialAnalysis?.quality?.score,
    newsRisk:item.newsLabel === '消息谨慎',
    observationPhase:analysis.observationPhase || context.observationPhase || null
  });
  evaluations.push({
    id:'legacy-v18',
    matched:true,
    score:clampRecommendationScore(item.signalScore ?? item.score),
    stage:item.signal || item.entryAssessment?.status || '待确认',
    horizon:item.holdingPeriod || item.holdingProfile?.primary || '周期待确认',
    reasons:[item.reason || item.entryAssessment?.summary || '现有策略通过'],
    evidenceIds:['legacy-analysis']
  });
  const decision = arbitrateStrategyResults(evaluations, {
    hardRisk:item.riskProfile?.status === 'risk',
    hardRiskReason:item.riskProfile?.summary,
    marketRisk:context.marketRegime?.allowNewEntry === false
      || (context.marketRegime?.allowNewEntry == null && context.marketRegime?.riskOff)
      || item.recommendationTier === '环境观察'
  });
  const analysisId = item.scoreCard?.snapshotId || item.recommendationContext?.snapshotId || context.snapshotId || '';
  const actionStatus = resolveEntryPermission(item);
  const result = {...item, analysisId, strategyEvaluations:evaluations,
    strategyDecision:{...decision,entryPermission:actionStatus,actionStatus}};
  return {...result, analysisViewModel:buildAnalysisViewModel(result, {decision, evaluations})};
}

function recommendationIndustryGroupKey(item, directoryByCode = null) {
  const industry = resolveRecommendationIndustry(item, directoryByCode);
  const code = String(item?.code || '').slice(-6) || 'unknown';
  return industry === '行业待确认' ? `未分类-${code}` : industry;
}

function buildRecommendationFactorContext(items) {
  const rows = (items || []).filter(item => item?.price > 0);
  const up = rows.filter(item => Number(item.changePct) > 0).length;
  const down = rows.filter(item => Number(item.changePct) < 0).length;
  const breadthRatio = up + down ? up / (up + down) : .5;
  const marketScore = clampRecommendationScore(35 + breadthRatio * 50);
  const sectors = new Map();
  rows.forEach(item => {
    const key = recommendationIndustryGroupKey(item);
    if (!sectors.has(key)) sectors.set(key, []);
    sectors.get(key).push(item);
  });
  const sectorProfiles = new Map([...sectors.entries()].map(([key, peers]) => {
    const name = resolveRecommendationIndustry(peers[0]);
    const changes = peers.map(item => finiteNumber(item.changePct)).filter(item => item !== null);
    const amounts = peers.map(item => finiteNumber(item.amount)).filter(item => item !== null);
    const averageChangePct = changes.length ? average(changes) : 0;
    const upRatio = changes.length ? changes.filter(value => value > 0).length / changes.length : .5;
    const amountPerStock = amounts.length ? amounts.reduce((sum, value) => sum + value, 0) / amounts.length : 0;
    const liquidityScore = percentileScore(rows.map(item => item.amount), amountPerStock);
    const score = clampRecommendationScore(45 + averageChangePct * 7 + (upRatio - .5) * 40 + (liquidityScore - 50) * .15);
    const label = score >= 72 ? '资金升温板块' : score >= 58 ? '轮动活跃板块' : score < 42 ? '资金退潮板块' : '轮动中性板块';
    return [key, {
      name, count: peers.length, averageChangePct, upRatio,
      amount: amounts.reduce((sum, value) => sum + value, 0), amountPerStock, liquidityScore, score, label,
      rotationState: score >= 72 ? '资金升温' : score >= 58 ? '轮动活跃' : score < 42 ? '资金退潮' : '轮动中性',
      changes, amounts
    }];
  }));
  return { breadth: { up, down, ratio: breadthRatio }, marketScore, sectorProfiles };
}

function buildDetailFactorAnalysis(analysis = {}, fundFlow = null, sector = null) {
  const factors = [];
  const add = (key, score, evidence) => {
    const value = finiteNumber(score);
    if (value !== null) factors.push({key, score:clampRecommendationScore(value), evidence});
  };
  add('technical', analysis.score, `技术评分${analysis.score}`);
  if (finiteNumber(analysis.return20) !== null || finiteNumber(analysis.return60) !== null) {
    add('momentum', 50 + Number(analysis.return20 || 0) * 1.2 + Number(analysis.return60 || 0) * .5,
      `近20日${signedPercent(analysis.return20)}，近60日${signedPercent(analysis.return60)}`);
  }
  if (finiteNumber(analysis.latestPrice) !== null && finiteNumber(analysis.ma20) !== null && finiteNumber(analysis.ma30) !== null) {
    add('trend', analysis.latestPrice >= analysis.ma20 && analysis.ma20 >= analysis.ma30 ? 82 : analysis.latestPrice >= analysis.ma30 ? 58 : 28,
      `现价${analysis.latestPrice}，MA20 ${analysis.ma20}，MA30 ${analysis.ma30}`);
  }
  if (finiteNumber(analysis.volumeRatio) !== null) {
    add('volume', isControlledVolumeExpansion(analysis.volumeRatio) ? 82 : isExplosiveVolume(analysis.volumeRatio) ? 25 : 52,
      `量比${analysis.volumeRatio}`);
  }
  if (fundFlow?.available && (fundFlow.complete || fundFlow.aggregateOnly)
    && !fundFlow.estimated && !fundFlow.stale && finiteNumber(fundFlow.mainNetInflow) !== null) {
    add('capital', Number(fundFlow.mainNetInflow) > 0 ? 72 + Math.min(18, Math.max(0, Number(fundFlow.netRatio || 0) * 3)) : 28,
      `阶段主力净额${fundFlow.mainNetInflow}`);
  }
  if (finiteNumber(sector?.rotationScore) !== null) add('sectorRotation', sector.rotationScore, `板块轮动评分${sector.rotationScore}`);
  return {
    score:factors.length ? clampRecommendationScore(average(factors.map(item => item.score))) : null,
    available:factors.length,
    total:6,
    missing:['technical','momentum','trend','volume','capital','sectorRotation'].filter(key => !factors.some(item => item.key === key)),
    factors,
    scope:'当前个股快照多因子；缺失项不计分'
  };
}

function formatCapitalAmount(value) {
  const number = Number(value) || 0;
  return Math.abs(number) >= 1e8 ? `${(Math.abs(number) / 1e8).toFixed(2)}亿` : `${(Math.abs(number) / 1e4).toFixed(0)}万`;
}

function mergeFundFlowSnapshot(history, current, tradeDate) {
  const merged = {...history, current};
  if (history?.available && history.complete && !history.estimated && !history.stale
    && history.endDate <= tradeDate && history.rows?.length >= 10) return merged;
  const windows = analyzeCapitalWindows(merged, tradeDate);
  if (!windows.aggregateOnly) return merged;
  const days = windows.net10 !== null ? 10 : 5;
  return {...merged, available:true, estimated:false, aggregateOnly:true, days,
    mainNetInflow:days === 10 ? windows.net10 : windows.net5,
    netRatio:finiteNumber(days === 10 ? current.mainNetPct10 : current.mainNetPct5),
    mainInflow:null, mainOutflow:null, positiveDays:null, negativeDays:null,
    grossFlowsAvailable:false, rows:history?.estimated ? [] : history?.rows || [], endDate:tradeDate,
    source:`${current.source || '东方财富资金'}（真实多日累计）`, summary:windows.summary};
}

function fundFlowPeriodEvidence(flow) {
  if (flow?.aggregateOnly) return flow.summary;
  if (!flow?.available) return '阶段主力资金数据不可用';
  if (flow.coverageStatus && flow.coverageStatus !== 'complete') {
    const coverage = flow.coverage;
    return `逐日资金仅核验${coverage?.coveredDates?.length || 0}/${coverage?.expectedDates?.length || flow.requestedDays || 0}日，不用于连续流入判断`;
  }
  if (flow.estimated) {
    const direction = flow.mainNetInflow >= 0 ? '偏流入' : '偏流出';
    return `近${flow.days}日量价资金${direction}${formatCapitalAmount(flow.mainNetInflow)}，资金强度${Number(flow.netRatio || 0) >= 0 ? '+' : ''}${Number(flow.netRatio || 0).toFixed(2)}%，正向${flow.positiveDays}日（非Level-2主力口径）`;
  }
  const direction = flow.mainNetInflow >= 0 ? '净流入' : '净流出';
  const gross = flow.grossFlowsAvailable === false || flow.mainInflow == null || flow.mainOutflow == null
    ? '主力买入/卖出分项暂不可拆分'
    : `主力买入${formatCapitalAmount(flow.mainInflow)}、卖出${formatCapitalAmount(flow.mainOutflow)}`;
  const sourceNote = flow.coverage?.provider === 'yyqyx-public-page' ? '（公开网页取整值，资金口径独立）' : '';
  return `近${flow.days}日${gross}，${direction}${formatCapitalAmount(flow.mainNetInflow)}，净流入${flow.positiveDays}日${sourceNote}`;
}

function analyzeCapitalWindows(flow, tradeDate = '') {
  const current = flow?.current;
  const currentValid = tradeDate && current && !current.estimated && !current.stale
    && current.tradeDate === tradeDate && finiteNumber(current.mainNetInflow) !== null;
  const currentWeakening = Boolean(currentValid && current.mainNetInflow < 0 && finiteNumber(current.mainNetPct) !== null && current.mainNetPct <= -3);
  if (currentValid && (finiteNumber(current.mainNet5) !== null || finiteNumber(current.mainNet10) !== null)) {
    const trend = assessSectorCapitalTrend(current);
    return {available:true, stale:false, endDate:tradeDate, latestNet:current.mainNetInflow, latestRatio:current.mainNetPct,
      net3:finiteNumber(current.mainNet3), net5:finiteNumber(current.mainNet5), net10:finiteNumber(current.mainNet10),
      weakening:trend.weakening, confirmed:trend.confirmed, summary:trend.summary, aggregateOnly:true};
  }
  if (flow?.coverageStatus && flow.coverageStatus !== 'complete') {
    const coverage = flow.coverage;
    return {available:false, stale:Boolean(flow.stale), weakening:currentWeakening, confirmed:false,
      latestNet:currentValid ? current.mainNetInflow : null, latestRatio:currentValid ? current.mainNetPct : null,
      summary:`逐日资金仅核验${coverage?.coveredDates?.length || 0}/${coverage?.expectedDates?.length || flow.requestedDays || 0}日，缺口未补齐，不判断连续流入`};
  }
  const byDate = new Map();
  for (const row of flow?.rows || []) {
    const date = dateOnly(row?.date);
    if (date && finiteNumber(row.mainNetInflow) !== null && (!tradeDate || date <= tradeDate)) byDate.set(date,row);
  }
  const rows = [...byDate].sort(([a],[b])=>a.localeCompare(b)).map(([date,row])=>({...row,date})).slice(-10);
  const endDate = rows.at(-1)?.date || flow?.endDate || '';
  const stale = Boolean(flow?.stale || tradeDate && endDate && endDate !== tradeDate);
  if (!flow?.available || flow.estimated || !rows.length) return {
    available:false, stale, weakening:currentWeakening, confirmed:false,
    latestNet:currentValid ? current.mainNetInflow : null, latestRatio:currentValid ? current.mainNetPct : null,
    summary:currentValid ? `当日真实主力净额${formatCapitalAmount(current.mainNetInflow)}，占比${signedPercent(current.mainNetPct)}；${currentWeakening ? '当日资金显著流出，不建议入场；' : ''}多日资金未确认`
      : flow?.estimated ? '量价估算不作为真实主力资金确认' : '多周期资金数据不足'
  };
  const net = count => rows.length >= count ? rows.slice(-count).reduce((sum,row)=>sum+Number(row.mainNetInflow),0) : null;
  const latestNet = net(1), net3 = net(3), net10 = net(10);
  const latestRatio = finiteNumber(rows.at(-1).mainNetPct);
  const recentOutDays = rows.slice(-3).filter(row=>row.mainNetInflow < 0).length;
  const weakening = currentWeakening || !stale && (latestNet < 0 && latestRatio !== null && latestRatio <= -3
    || net3 !== null && net3 < 0 && recentOutDays >= 2);
  const confirmed = !stale && !weakening && net3 !== null && net3 > 0 && latestNet > 0;
  const signedNet = value => value === null ? '数据不足' : `${value < 0 ? '-' : '+'}${formatCapitalAmount(value)}`;
  return {
    available:true, stale, endDate, latestNet, latestRatio, net3, net10, recentOutDays, weakening, confirmed,
    summary:`资金截至${endDate}，最近1日净额${signedNet(latestNet)}、3日${signedNet(net3)}、10日${signedNet(net10)}；${stale ? '与行情日期不同步，暂停资金确认' : weakening ? '近期资金转弱，累计净流入不能覆盖短期流出风险' : confirmed ? '短期资金方向一致' : '资金方向尚未同步'}`
  };
}

function combineConsolidationBreakout(technical, flow) {
  if (!technical?.available) return {
    ...(technical || {}), available: false, status: technical?.status || '数据不足', score: 0,
    flowAdjustment: 0, summary: technical?.summary || '历史行情不足，暂不能评估横盘突破'
  };
  if (!technical.isConsolidating) return {
    ...technical,
    score: technical.technicalScore || 0,
    flowAdjustment: 0,
    flowAvailable: false
  };
  const windows = analyzeCapitalWindows(flow, technical.tradeDate);
  const flowAvailable = Boolean(windows.confirmed || flow?.available && !flow.estimated && flow.days && !windows.stale);
  const persistentOutflow = windows.weakening || flowAvailable && (flow.mainNetInflow < 0
    && flow.netRatio <= -3 && finiteNumber(flow.positiveDays) !== null && flow.positiveDays <= Math.floor(flow.days * .4));
  const flowAdjustment = persistentOutflow ? -18 : windows.confirmed ? 10 : !flowAvailable ? 0
    : windows.available && !windows.confirmed ? 0
      : flow.mainNetInflow > 0 && flow.positiveDays >= Math.ceil(flow.days * .6) ? 10
      : flow.mainNetInflow > 0 ? 5 : persistentOutflow ? -18 : -8;
  const score = clampRecommendationScore(technical.technicalScore + flowAdjustment);
  const status = technical.status === '结构偏弱' || persistentOutflow ? '结构偏弱'
    : technical.breakoutConfirmed ? '突破确认'
      : flowAvailable && flow.mainNetInflow > 0 && score >= 75 && technical.distanceToBreakoutPct <= 4 ? '接近突破'
        : score >= 58 ? technical.status === '接近突破' ? '接近突破' : '突破蓄势' : '横盘观察';
  const flowEvidence = flowAvailable ? fundFlowPeriodEvidence(flow) : '阶段资金数据不足，不调整横盘技术评分';
  return {
    ...technical, score, status, flowAdjustment, flowAvailable,
    summary: `${technical.summary}；${flowEvidence}；综合状态${status}`
  };
}

function applyIndividualCapitalAssessment(analysis, flow) {
  const setup = analysis?.accumulationSetup || { passed: false, summary: '蓄势结构数据不足' };
  const capitalWindows = analyzeCapitalWindows(flow, analysis.tradeDate);
  const available = Boolean(flow?.available && flow.days && !capitalWindows.stale);
  const directFlow = available && !flow.estimated;
  const strongFlow = capitalWindows.confirmed || directFlow && flow.mainNetInflow > 0
    && !capitalWindows.available && flow.positiveDays >= Math.ceil(flow.days * .6);
  const persistentOutflow = capitalWindows.weakening || available && (flow.mainNetInflow < 0
    && flow.netRatio <= (flow.estimated ? -6 : -3) && finiteNumber(flow.positiveDays) !== null && flow.positiveDays <= Math.floor(flow.days * .4));
  const rawAdjustment = !available ? 0
    : persistentOutflow ? -8 : capitalWindows.available && !capitalWindows.confirmed ? 0
      : flow.mainNetInflow > 0 && flow.positiveDays >= Math.ceil(flow.days * .6) ? 6
      : flow.mainNetInflow > 0 ? 3 : persistentOutflow ? -8 : -4;
  const adjustment = capitalWindows.weakening ? -8 : capitalWindows.confirmed ? 6 : flow?.estimated ? Math.min(0, Math.round(rawAdjustment * .5)) : rawAdjustment;
  const status = capitalWindows.weakening ? '资金偏弱' : capitalWindows.confirmed ? '真实多窗口资金同向' : !available ? '资金数据不足'
    : flow.estimated ? flow.mainNetInflow > 0 ? '量价资金改善' : persistentOutflow ? '量价资金偏弱' : '量价资金待确认'
    : capitalWindows.weakening ? '资金偏弱' : setup.passed && adjustment >= 6 ? '蓄势增强'
      : setup.passed && flow.mainNetInflow <= 0 ? '资金未确认'
        : setup.passed ? '形态成立'
          : persistentOutflow ? '资金偏弱' : flow.mainNetInflow > 0 ? '资金改善' : '等待确认';
  const interpretation = status === '蓄势增强' ? '资金与形态相互确认'
    : status === '资金未确认' ? '形态成立，但阶段资金尚未确认'
      : status === '形态成立' ? '蓄势形态成立，资金强度仍需继续观察'
        : status === '资金偏弱' ? '阶段资金持续净流出，暂不支持低吸计划'
          : status === '资金改善' ? '阶段资金转强，但五线与三次放量结构尚未完整成立'
            : status === '资金数据不足' ? '本次不使用资金数据调整评分' : '资金与形态均需继续确认';
  const breakoutPotential = combineConsolidationBreakout({...analysis.consolidationBreakout, tradeDate:analysis.tradeDate}, flow);
  const breakoutWeak = breakoutPotential.status === '结构偏弱';
  let entryAssessment = analysis.entryAssessment;
  if (entryAssessment && (persistentOutflow || breakoutWeak)) {
    entryAssessment = {
      ...entryAssessment,
      allowed: false,
      status: persistentOutflow ? '资金未确认' : '结构偏弱',
      tone: 'negative',
      summary: persistentOutflow
        ? `${entryAssessment.summary} 但当前真实资金或阶段量价数据偏弱，当前不建议入场。`
        : `${entryAssessment.summary} 但横盘量价结构已转弱，当前不建议入场。`
    };
  } else if (entryAssessment?.lowBuyCandidate && strongFlow
    && ['bottom-accumulation', 'sideways-washout'].includes(entryAssessment.setupType)) {
    const setupLabel = entryAssessment.setupType === 'bottom-accumulation' ? '底部吸筹' : '震荡洗盘';
    const capitalEvidence = flow.aggregateOnly ? fundFlowPeriodEvidence(flow)
      : `近${flow.days}日阶段主力净流入${formatCapitalAmount(flow.mainNetInflow)}，净流入${flow.positiveDays}日`;
    entryAssessment = {
      ...entryAssessment,
      allowed: true,
      status: `${setupLabel}，可分批低吸`,
      tone: 'positive',
      summary: `${entryAssessment.summary} ${capitalEvidence}，资金与量价结构相互确认，可在支撑有效前提下分批低吸。`,
      evidence: [...new Set([...(entryAssessment.evidence || []), capitalEvidence])]
    };
  } else if (entryAssessment?.allowed && available && flow.mainNetInflow <= 0) {
    entryAssessment = { ...entryAssessment, allowed: false, status: '资金未确认', tone: 'warning', summary: `${entryAssessment.summary} 但阶段资金尚未转为净流入，等待资金确认后再入场。` };
  } else if (entryAssessment?.allowed && directFlow && flow.mainNetInflow > 0) {
    entryAssessment = { ...entryAssessment, summary: `${entryAssessment.summary} 阶段主力净流入${formatCapitalAmount(flow.mainNetInflow)}，资金方向同步。` };
  } else if (entryAssessment?.allowed && flow?.estimated && flow.mainNetInflow > 0) {
    entryAssessment = { ...entryAssessment, summary: `${entryAssessment.summary} 日线量价资金偏流入，但该数据不是Level-2主力口径，只作辅助确认。` };
  } else if (entryAssessment?.lowBuyCandidate && available && flow.mainNetInflow <= 0) {
    entryAssessment = { ...entryAssessment, status: '资金未确认', tone: 'warning', summary: `${entryAssessment.summary} 阶段主力资金尚未转为净流入，当前只观察，不执行低吸。` };
  }
  if (entryAssessment && (capitalWindows.available || capitalWindows.stale || flow?.current)) {
    entryAssessment = {...entryAssessment, summary:`${entryAssessment.summary} ${capitalWindows.summary}。`};
    if (capitalWindows.stale) entryAssessment = {...entryAssessment, allowed:false, status:'资金时效待确认', tone:'warning'};
  }
  const entryBlockedByFunds = Boolean(analysis.entryAssessment?.allowed && entryAssessment && !entryAssessment.allowed);
  const entryAllowed = Boolean(entryAssessment?.allowed);
  const verdict = entryAllowed ? '可关注'
    : (persistentOutflow || breakoutWeak || entryBlockedByFunds || capitalWindows.stale) && analysis.verdict === '可关注' ? '等待确认' : analysis.verdict;
  const buyCondition = entryAllowed ? entryAssessment.summary
    : capitalWindows.stale ? capitalWindows.summary : persistentOutflow
      ? `${capitalWindows.available || flow?.current ? capitalWindows.summary : flow?.estimated ? '阶段量价资金偏弱' : '阶段主力资金持续净流出'}；暂不执行低吸，等待资金和原技术条件恢复后再评估。`
      : breakoutWeak
        ? '横盘结构已经转弱，暂不执行低吸；等待重新站回箱底并修复量价结构后再评估。'
        : analysis.buyCondition;
  return {
    ...analysis,
    capitalWindows,
    score: analysis.score,
    capitalAdjustedScore: Math.max(0, Math.min(100, Math.round((analysis.score || 0) + adjustment))),
    verdict,
    buyCondition,
    tradePlan: analysis.tradePlan ? {
      ...analysis.tradePlan,
      enabled: entryAllowed ? true : persistentOutflow || breakoutWeak || entryBlockedByFunds || capitalWindows.stale ? false : analysis.tradePlan.enabled
    } : analysis.tradePlan,
    entryAssessment,
    breakoutPotential,
    capitalSetupAssessment: {
      status, scoreAdjustment: adjustment,
      summary: `阶段主力资金：${fundFlowPeriodEvidence(flow)}；${interpretation}。`
    }
  };
}

async function getTextWithRetry(url, extraHeaders = {}, encoding = 'utf8', retries = 2) {
  let lastError;
  for (let i = 0; i <= retries; i++) {
    try {
      return await getText(url, extraHeaders, encoding);
    } catch (err) {
      lastError = err;
      if (i < retries) await sleep(400 * (i + 1));
    }
  }
  throw lastError;
}

function isUSGrowthSensitive(subject) {
  const text = [subject?.industry, subject?.sector, subject?.name, subject?.company].filter(Boolean).join(' ');
  return /半导体|芯片|电子|通信|软件|计算机|信息技术|人工智能|AI|算力|服务器|光模块|机器人/.test(text);
}

function globalMarketRiskAdjustment(overseas, subject) {
  if (!overseas?.available || overseas.stale || overseas.severity === 'low') return 0;
  const base = Number(overseas.riskAdjustment) || 0;
  if (isUSGrowthSensitive(subject)) return overseas.severity === 'high' ? Math.min(base, -10) : Math.min(base, -5);
  return overseas.severity === 'high' ? Math.min(base, -4) : 0;
}

function assessMarketEnvironment(overview) {
  if (overview?.marketRegime) {
    const regime = overview.marketRegime;
    return {weak:Boolean(regime.riskOff), strong:Boolean(regime.riskOn),
      entryRestricted:regime.allowNewEntry === false, up:regime.up, down:regime.down, label:regime.label, regime};
  }
  const changes = (overview?.indices || []).map(item => finiteNumber(item.changePct)).filter(value => value !== null);
  const indexAverage = changes.length ? average(changes) : null;
  const up = Number(overview?.breadth?.up || 0), down = Number(overview?.breadth?.down || 0);
  const weak = indexAverage !== null && indexAverage <= -1 || down > 0 && down > up * 1.3;
  const strong = !weak && (indexAverage !== null && indexAverage >= .4 || up > 0 && up > down * 1.3);
  return {weak,strong,up,down,label:!changes.length && !up && !down ? '数据不足' : weak ? '偏弱' : strong ? '偏强' : '分化'};
}

function classifyMarketRegime(overview = {}, previous = null, priorClose = null) {
  const up = Number(overview?.breadth?.up || 0), down = Number(overview?.breadth?.down || 0), flat = Number(overview?.breadth?.flat || 0);
  const active = up + down;
  const upRatio = active ? up / active : null;
  const indexChanges = (overview.indices || []).map(row => finiteNumber(row.changePct)).filter(value => value !== null);
  const indexAverage = indexChanges.length ? average(indexChanges) : null;
  const closeBaseline = priorClose || previous;
  const turnover = finiteNumber(overview.turnover), previousTurnover = finiteNumber(closeBaseline?.turnover);
  const comparableSession = overview.observationPhase?.phase === 'closed' && closeBaseline?.observationPhase?.phase === 'closed';
  const turnoverChangePct = comparableSession && turnover !== null && previousTurnover !== null && previousTurnover > 0
    ? (turnover / previousTurnover - 1) * 100 : null;
  const previousUp = Number((previous?.marketRegime?.up ?? previous?.breadth?.up) || 0);
  const previousDown = Number((previous?.marketRegime?.down ?? previous?.breadth?.down) || 0);
  const previousUpRatio = previousUp + previousDown ? previousUp / (previousUp + previousDown) : null;
  const sample = finiteNumber(overview.breadth?.sampleCount), priorSample = finiteNumber(previous?.breadth?.sampleCount);
  const coverageComparable = sample === null || priorSample === null ? null : Math.abs(sample-priorSample)/Math.max(sample,priorSample,1) <= .05;
  const repeatedClose = previous?.tradeDate === overview.tradeDate
    && previous?.observationPhase?.phase === 'closed' && overview.observationPhase?.phase === 'closed';
  const independentPrevious = previous && !repeatedClose && (previous.snapshotId !== overview.snapshotId || !previous.snapshotId)
    && Date.parse(previous.quoteObservedAt || previous.fetchedAt || '') < Date.parse(overview.quoteObservedAt || overview.fetchedAt || '');
  const upRatioDelta = independentPrevious && coverageComparable !== false && upRatio !== null && previousUpRatio !== null ? upRatio - previousUpRatio : null;
  const breadthTrend = upRatioDelta === null ? '待比较' : upRatioDelta <= -.08 ? '明显走弱' : upRatioDelta >= .08 ? '明显走强' : '基本稳定';
  const strongSectors = (overview.sectors || []).filter(row => !row.rotationIntraday?.retreating
    && !row.participation?.divergent && !row.participation?.capitalConcentrated && !assessSectorCapitalTrend(row).weakening
    && !row.participation?.sampleLimited && !row.rotationPhase?.sampleLimited
    && Number(row.changePct) >= 1.5
    && Number(row.upRatio) >= .65 && hasDirectSectorFlow(row,overview.tradeDate) && Number(row.mainNetInflow) > 0);
  const limitUp = Number(overview?.limits?.upCount || 0), limitDown = Number(overview?.limits?.downCount || 0);
  const broadWeak = upRatio !== null && upRatio <= .35 || indexAverage !== null && indexAverage <= -1;
  const broadStrong = upRatio !== null && upRatio >= .65 && (indexAverage === null || indexAverage >= 0);
  const volumeExpanded = turnoverChangePct !== null && turnoverChangePct >= 10;
  const riskRelease = broadWeak && (limitDown >= Math.max(15, limitUp * .45) || upRatio !== null && upRatio <= .2);
  let key = 'rotation', label = '震荡轮动';
  if (!active && indexAverage === null) { key = 'unknown'; label = '数据不足'; }
  else if (riskRelease) { key = 'risk-release'; label = volumeExpanded ? '放量风险释放' : '风险集中释放'; }
  else if (broadWeak && strongSectors.length) { key = 'localized-strength'; label = volumeExpanded ? '放量普跌中的局部强势' : '普跌中的局部强势'; }
  else if (broadWeak) { key = 'broad-weak'; label = '普跌偏弱'; }
  else if (broadStrong) { key = 'broad-advance'; label = volumeExpanded ? '放量普涨扩散' : '普涨扩散'; }
  else if (indexAverage !== null && indexAverage >= .5 && upRatio !== null && upRatio < .5) { key = 'index-divergence'; label = '指数强、个股弱'; }
  return {key,label,up,down,flat,upRatio,previousUpRatio,upRatioDelta,breadthTrend,coverageComparable,indexAverage,turnover,previousTurnover,turnoverChangePct,
    volumeExpanded,strongSectorCount:strongSectors.length,strongSectors:strongSectors.map(row=>row.name),
    riskOff:['risk-release','broad-weak'].includes(key),riskOn:key === 'broad-advance',
    riskLevel:key === 'risk-release' ? 'high' : broadWeak ? 'elevated' : key === 'unknown' ? 'unknown' : 'normal',
    allowNewEntry:!broadWeak && key !== 'unknown',localized:key === 'localized-strength' || riskRelease && strongSectors.length > 0,
    evidence:[active ? `上涨${up}、下跌${down}、平盘${flat}` : '市场宽度不可用',
      upRatioDelta === null ? coverageComparable === false ? '前后样本范围明显变化，广度变化待核验' : '上涨广度缺少可比前次快照' : `上涨广度较前次${upRatioDelta >= 0 ? '+' : ''}${(upRatioDelta * 100).toFixed(1)}个百分点，${breadthTrend}`,
      indexAverage === null ? '指数方向不可用' : `主要指数平均${signedPercent(indexAverage)}`,
      turnoverChangePct === null ? '成交额缺少可比基线' : `成交额较可比快照${signedPercent(turnoverChangePct)}`,
      strongSectors.length ? `局部强势板块${strongSectors.slice(0,3).map(row=>row.name).join('、')}` : '未确认局部扩散板块']};
}

function applyEntryContextAssessment(analysis, { newsContext = null, riskProfile = null, marketOverview = null, marketNewsContext = null, subject = null } = {}) {
  if (!analysis?.entryAssessment) return analysis;
  const entry = analysis.entryAssessment;
  const evidence = [...(entry.evidence || [])];
  const newsSignal = newsContext?.signal || '中性';
  const hasNews = Boolean(newsContext?.items?.length);
  evidence.push(hasNews ? `消息面${newsSignal}（${newsContext?.freshness || '时效未知'}）` : '消息面暂无可核验资讯');
  const marketNewsSignal = marketNewsContext?.signal || '中性';
  if (marketNewsContext?.available) evidence.push(`大盘实时消息${marketNewsSignal}（${marketNewsContext.freshness || '时效未知'}）`);

  const {weak:marketWeak,entryRestricted,label:marketLabel} = assessMarketEnvironment(marketOverview);
  evidence.push(`大盘环境${marketLabel}`);
  const overseas = marketOverview?.overseas;
  const hasOverseas = Boolean(overseas && overseas.available !== false);
  if (hasOverseas) evidence.push(overseas.summary);
  const overseasSummary = hasOverseas ? `，${overseas.summary}` : '';
  const usGrowthRisk = hasOverseas && !overseas.stale && overseas.severity === 'high' && isUSGrowthSensitive(subject);
  const profiles = subject?.rotationProfiles || resolveStockRotationProfiles(subject, marketOverview?.sectors);
  const industry = normalizeSectorCapitalName(resolveRecommendationIndustry(subject));
  const sectorDate = marketOverview?.tradeDate || subject?.tradeDate;
  const weakIndustry = profiles.find(row => row.boardType === 'industry' && row.name === industry
    && hasDirectSectorFlow(row,sectorDate) && assessSectorCapitalTrend(row).weakening);
  const localizedNames = marketOverview?.marketRegime?.strongSectors || [];
  const localizedProfile = profiles.find(row => row.businessRelation !== 'member-only'
    && localizedNames.some(name => normalizeSectorCapitalName(name) === normalizeSectorCapitalName(row.name))
    && hasDirectSectorFlow(row,sectorDate) && Number(row.mainNetInflow) > 0
    && !row.rotationIntraday?.retreating && !assessSectorCapitalTrend(row).weakening
    && !row.participation?.divergent && !row.participation?.capitalConcentrated);
  const relatedSector = weakIndustry || profiles.find(row => row.boardType === 'industry' && row.name === industry)
    || (marketOverview?.marketRegime?.localized ? localizedProfile : null)
    || profiles.find(row => row.businessRelation !== 'member-only');
  const outsideLocalizedMainline = Boolean(marketOverview?.marketRegime?.localized && !localizedProfile);
  const directSectorCapital = hasDirectSectorFlow(relatedSector,sectorDate);
  const sectorTrend = directSectorCapital ? assessSectorCapitalTrend(relatedSector) : null;
  const missingFlow = relatedSector?.capitalStale ? '资金已过期' : relatedSector?.capitalEstimated ? '仅有量价估算'
    : relatedSector?.capitalIndependent === false ? '重复资金口径' : sectorDate && relatedSector?.capitalTradeDate !== sectorDate
      ? '资金日期不匹配' : '资金未核验';
  const sectorRotationSummary = relatedSector
    ? `${relatedSector.name}${directSectorCapital ? relatedSector.rotationState || '轮动中性' : '轮动待确认'}，板块涨跌${signedPercent(relatedSector.changePct)}${Number.isFinite(Number(relatedSector.upRatio)) ? `，上涨占比${(Number(relatedSector.upRatio) * 100).toFixed(0)}%` : ''}${directSectorCapital ? `，主力净${Number(relatedSector.mainNetInflow) >= 0 ? '流入' : '流出'}${formatCapitalAmount(Math.abs(Number(relatedSector.mainNetInflow)))}${finiteNumber(relatedSector.mainNetPct) === null ? '' : `，占比${signedPercent(relatedSector.mainNetPct)}`}${relatedSector.capitalRank ? `，资金排名${relatedSector.capitalRank}` : ''}` : `，${missingFlow}`}`
    : '';
  if (sectorRotationSummary) evidence.push(sectorRotationSummary);
  if (relatedSector?.capitalStale) evidence.push('板块资金为过期缓存，不参与当前资金确认');
  if (relatedSector?.rotationTransition?.summary) evidence.push(relatedSector.rotationTransition.summary);
  const trendSummary = sectorTrend?.reversed ? sectorTrend.phase : sectorTrend?.available ? sectorTrend.summary : '';
  if (trendSummary) evidence.push(trendSummary);
  if (relatedSector?.participation?.summary) evidence.push(relatedSector.participation.summary);
  const sectorRetreating = Boolean(relatedSector?.rotationIntraday?.retreating);
  if (relatedSector?.rotationIntraday?.summary) evidence.push(relatedSector.rotationIntraday.summary);
  const sectorWeak = relatedSector && !relatedSector.capitalStale && (directSectorCapital
    ? sectorTrend.weakening || Number(relatedSector.mainNetInflow) < 0 && Number(relatedSector.mainNetPct || 0) < 0
    : Number(relatedSector.rotationScore) <= 38 && Number(relatedSector.changePct) <= -2 && Number(relatedSector.upRatio) <= .3);

  const contextRisks = [riskProfile?.status === 'risk' ? '公司风险' : '', newsSignal === '偏谨慎' ? '个股消息风险' : '',
    marketNewsContext?.systemicRisk ? '大盘消息风险' : '', marketWeak ? '大盘偏弱' : '',
    !marketWeak && entryRestricted ? '大盘恢复待确认' : '', outsideLocalizedMainline ? '局部主线外' : '', sectorWeak ? '板块退潮' : '',
    sectorRetreating ? '板块盘中资金回撤' : '',
    usGrowthRisk ? '美股科技风险' : '', relatedSector?.participation?.divergent ? '板块少数个股拉动' : '',
    relatedSector?.participation?.capitalConcentrated ? '板块资金集中' : ''].filter(Boolean);
  const technicalRisk = ['破位', '爆量观察', '结构偏弱', '公司风险'].includes(entry.status);
  const noChase = recommendationNoChase({...subject, analysis:subject?.analysis || analysis});
  let entryAssessment = {
    ...entry,
    contextRisks,
    evidence: [...new Set(evidence)],
    summary: `${entry.summary} 消息面${hasNews ? `${newsSignal}（${newsContext?.freshness || '时效未知'}）` : '暂无可核验资讯'}，大盘环境${marketLabel}${sectorRotationSummary ? `，${sectorRotationSummary}` : ''}${overseasSummary}。${trendSummary}${relatedSector?.participation?.summary ? `；${relatedSector.participation.summary}` : ''}`
  };
  if (noChase && !technicalRisk) {
    entryAssessment = {...entryAssessment, allowed:false, status:'不宜追高', tone:'warning',
      summary:`${entryAssessment.summary} 当前涨停、涨幅过大或量价过热，不追入；等待下一交易日回踩与承接，T+1下不能依靠当日止损退出新仓。`};
  }
  if (riskProfile?.status === 'risk') {
    entryAssessment = { ...entryAssessment, allowed: false, status: '公司风险', tone: 'negative', summary: `${entryAssessment.summary} 未来半年存在已核验公司风险，当前不建议入场。` };
  } else if (newsSignal === '偏谨慎' && !technicalRisk) {
    entryAssessment = { ...entryAssessment, allowed: false, status: '消息风险待确认', tone: 'warning', summary: `${entryAssessment.summary} 风险消息尚未消化，等待价格和资金重新确认。` };
  } else if (marketNewsContext?.systemicRisk && !technicalRisk) {
    entryAssessment = { ...entryAssessment, allowed: false, status: '大盘消息风险待确认', tone: 'warning', summary: `${entryAssessment.summary} 大盘近期风险消息偏多，等待市场宽度和资金重新确认。` };
  } else if (marketWeak && !technicalRisk) {
    entryAssessment = { ...entryAssessment, allowed: false, status: '大盘偏弱，等待确认', tone: 'warning', summary: `${entryAssessment.summary} 市场下跌家数或指数跌幅偏大，暂缓入场。` };
  } else if (entryRestricted && !technicalRisk) {
    entryAssessment = { ...entryAssessment, allowed: false, status: '大盘恢复待确认', tone: 'warning', summary: `${entryAssessment.summary} 市场已转强，但恢复确认尚未完成，暂缓入场。` };
  } else if (outsideLocalizedMainline && !technicalRisk) {
    entryAssessment = { ...entryAssessment, allowed:false, status:'普跌环境，非局部主线', tone:'warning', summary:`${entryAssessment.summary} 当前属于${marketOverview.marketRegime.label}，该股未落在已确认局部强势板块，只保留观察。` };
  } else if (sectorWeak && !technicalRisk) {
    const reason = directSectorCapital ? '所属板块当日或最近3日资金转弱，等待资金回流并核验上涨广度。'
      : '板块量价和上涨广度偏弱，资金退潮尚未核实。';
    entryAssessment = { ...entryAssessment, allowed: false, status: '板块退潮，等待确认', tone: 'warning', summary: `${entryAssessment.summary} ${reason}` };
  } else if (sectorRetreating && !technicalRisk) {
    entryAssessment = { ...entryAssessment, allowed:false, status:'板块资金回撤，等待确认', tone:'warning', summary:`${entryAssessment.summary} ${relatedSector.rotationIntraday.summary}，不按盘中峰值确认主线。` };
  } else if (usGrowthRisk && !technicalRisk) {
    entryAssessment = { ...entryAssessment, allowed: false, status: '美股科技风险待确认', tone: 'warning', summary: `${entryAssessment.summary} 海外科技风险偏高，等待A股价格、量能和阶段资金重新确认。` };
  } else if ((relatedSector?.participation?.divergent || relatedSector?.participation?.capitalConcentrated) && !technicalRisk) {
    entryAssessment = { ...entryAssessment, allowed:false, status:'板块分化，等待确认', tone:'warning' };
  }
  const planRisk = Boolean(entryAssessment.allowed && analysis.tradePlan?.researchEntryEligible === false);
  if (planRisk) entryAssessment = {...entryAssessment,allowed:false,status:'风险收益不足',tone:'warning',
    summary:`${entryAssessment.summary} 当前主入场路径第一目标净盈亏比${Number.isFinite(Number(analysis.tradePlan.rewardRisk)) ? Number(analysis.tradePlan.rewardRisk).toFixed(2) : '待核验'}，未达到2.0，不生成入场许可。`};
  if (contextRisks.length) entryAssessment.allowed = false;
  const blocked = contextRisks.length > 0 || noChase || planRisk;
  const verdict = entryAssessment.status === '公司风险' ? '暂不适合介入'
    : blocked && analysis.verdict === '可关注' ? '等待确认' : analysis.verdict;
  return {
    ...analysis,
    verdict,
    buyCondition: blocked ? entryAssessment.summary : analysis.buyCondition,
    tradePlan: blocked && analysis.tradePlan ? { ...analysis.tradePlan, enabled: false } : analysis.tradePlan,
    entryAssessment
  };
}

function buildSupplyDemandScore({ volumeRatio, turnover, amount }) {
  const volume = finiteNumber(volumeRatio);
  const turnoverRate = finiteNumber(turnover);
  const tradedAmount = finiteNumber(amount);
  const parts = [];
  if (volume !== null) parts.push(isExplosiveVolume(volume) ? 20 : isControlledVolumeExpansion(volume) ? 88 : volume >= 1 ? 72 : volume >= .7 ? 55 : 35);
  if (turnoverRate !== null) parts.push(turnoverRate >= 1 && turnoverRate <= 10 ? 78 : turnoverRate > 10 && turnoverRate <= 18 ? 58 : turnoverRate > 18 ? 32 : 52);
  if (tradedAmount !== null && tradedAmount > 0) parts.push(tradedAmount >= 1e9 ? 88 : tradedAmount >= 3e8 ? 74 : tradedAmount >= 8e7 ? 58 : 35);
  return {
    available: parts.length > 0,
    score: parts.length ? clampRecommendationScore(average(parts)) : null,
    evidence: `量比${volume !== null ? volume.toFixed(2) : '未提供'}，换手${turnoverRate !== null ? turnoverRate.toFixed(2) + '%' : '未提供'}，成交额${tradedAmount !== null && tradedAmount > 0 ? (tradedAmount / 1e8).toFixed(2) + '亿' : '未提供'}`
  };
}

function evaluateRecommendationFactors(item, context, newsContext, financialAnalysis = null) {
  const directSector = item?.rotationProfiles?.[0];
  const industryPeers = context?.sectorProfiles?.get(recommendationIndustryGroupKey(item));
  const sector = directSector ? {
    ...directSector,
    score:directSector.capitalStale ? 50 : Number(directSector.rotationScore || 50),
    label:directSector.rotationState || '轮动中性',
    changes:directSector.changes || (directSector.name === industryPeers?.name ? industryPeers.changes : []),
    amounts:directSector.amounts || (directSector.name === industryPeers?.name ? industryPeers.amounts : [])
  } : industryPeers;
  const factors = [];
  const add = (key, label, score, evidence, available = true) => factors.push({
    key, label, available, score: available ? clampRecommendationScore(score) : null, evidence
  });

  const pe = finiteNumber(item.peRatio);
  const pb = finiteNumber(item.pbRatio);
  const valuationParts = [];
  if (pe !== null) valuationParts.push(pe > 0 && pe <= 45 ? 82 : pe > 0 && pe <= 80 ? 65 : pe > 0 && pe <= 120 ? 48 : 20);
  if (pb !== null) valuationParts.push(pb > 0 && pb <= 5 ? 82 : pb > 0 && pb <= 10 ? 62 : pb > 0 && pb <= 18 ? 45 : 22);
  add('valuation', '估值质量', valuationParts.length ? average(valuationParts) : 0,
    valuationParts.length ? `PE ${pe !== null ? pe.toFixed(1) : '未提供'}，PB ${pb !== null ? pb.toFixed(1) : '未提供'}` : '行情接口未提供有效PE/PB', valuationParts.length > 0);

  const volumeRatio = finiteNumber(item.analysis?.volumeRatio ?? item.snapshotVolumeRatio);
  const demand = buildSupplyDemandScore({ volumeRatio, turnover: item.turnoverRate, amount: item.amount });
  add('supplyDemand', '供需量能', demand.score || 0, demand.evidence, demand.available);

  const flow = item.fundFlowPeriod;
  const directFlowScore = flow?.available
    ? clampRecommendationScore(50 + Number(flow.netRatio || 0) * 5
      + (finiteNumber(flow.positiveDays) !== null && flow.days > 0 ? (flow.positiveDays / flow.days - .5) * 45 : 0)) : 0;
  const flowScore = flow?.estimated ? clampRecommendationScore(50 + (directFlowScore - 50) * .5) : directFlowScore;
  add('capitalAccumulation', '阶段主力资金', flowScore, fundFlowPeriodEvidence(flow), Boolean(flow?.available));

  const relativeStrength = percentileScore(context?.relativeReturns || [], item.analysis?.return60);
  const peerComparisonAvailable = sector?.changes?.length > 1 && sector?.amounts?.length > 1;
  const leaderInfo = item.moduleLeaderProfile || (sector ? evaluateStockModuleAndLeader(item, [sector]) : null);
  const leaderRoleBonus = leaderInfo?.tier === 'leader' ? 8 : leaderInfo?.tier === 'core' ? 4 : leaderInfo?.tier === 'laggard' ? -6 : 0;
  const leadershipScore = sector
    ? clampRecommendationScore(average([relativeStrength, peerComparisonAvailable ? percentileScore(sector.changes, item.changePct) : 50,
      peerComparisonAvailable ? percentileScore(sector.amounts, item.amount) : 50, sector.score]) + leaderRoleBonus) : 0;
  add('leadership', '板块与龙头', leadershipScore,
    sector ? `${sector.name}${sector.label}${leaderInfo?.role ? ` · ${leaderInfo.role}` : ''}，${sector.capitalEstimated === false ? `主力净${Number(sector.mainNetInflow) >= 0 ? '流入' : '流出'}${formatCapitalAmount(Math.abs(Number(sector.mainNetInflow || 0)))}、占比${signedPercent(sector.mainNetPct)}` : `上涨占比${(Number(sector.upRatio || 0) * 100).toFixed(0)}%`}，近60日相对强度分位${relativeStrength}，${peerComparisonAvailable ? `与${sector.changes.length}只同行比较涨幅和成交活跃度` : '同行样本未取得，相对领先度按中性处理'}` : '行业分类不可用', Boolean(sector));
  const combinedMarketScore = context?.sentiment?.available && context?.capitalFlow?.available
    ? clampRecommendationScore((context?.marketScore || 50) * 0.4 + context.sentiment.score * 0.35 + context.capitalFlow.score * 0.25)
    : context?.sentiment?.available
      ? clampRecommendationScore((context?.marketScore || 50) * 0.55 + context.sentiment.score * 0.45)
      : context?.marketScore || 0;
  add('market', '市场情绪与大盘资金', combinedMarketScore,
    context?.breadth
      ? `全市场上涨${context.breadth.up}只、下跌${context.breadth.down}只${context?.sentiment?.available ? ` · ${context.sentiment.cycle}` : ''}${context?.capitalFlow?.available ? ` · ${context.capitalFlow.state}` : ''}`
      : '全市场宽度不可用', Boolean(context?.breadth));

  const newsAvailable = Boolean(newsContext?.available ?? newsContext?.items?.length);
  const newsAssessment = assessRecommendationNewsConfirmation(item, newsContext);
  add('catalyst', '成长/创新催化', newsAssessment.factorScore,
    newsAvailable ? newsAssessment.evidence : '未获取到可核验的近期消息', newsAvailable);
  add('currentEarnings', 'C 当季盈利', financialAnalysis?.current?.score || 0,
    financialAnalysis?.current?.evidence || '季度EPS/净利润增长序列不可用', Boolean(financialAnalysis?.current?.available));
  add('annualEarnings', 'A 年度盈利', financialAnalysis?.annual?.score || 0,
    financialAnalysis?.annual?.evidence || '近三年EPS与ROE序列不可用', Boolean(financialAnalysis?.annual?.available));
  add('financialQuality', '价值质量', financialAnalysis?.quality?.score || 0,
    financialAnalysis?.quality?.evidence || '现金流、负债与盈利质量数据不可用', Boolean(financialAnalysis?.quality?.available));
  add('institution', '机构认同', 0, '现有接口未提供可追溯的机构持仓变化', false);

  const available = factors.filter(factor => factor.available);
  return {
    score: available.length ? clampRecommendationScore(average(available.map(factor => factor.score))) : null,
    available: available.length,
    total: factors.length,
    factors,
    scope: '全市场横截面',
    sectorProfile: sector ? {
      name: sector.name, count: sector.count, averageChangePct: sector.averageChangePct,
      upRatio: sector.upRatio, amount: sector.amount, amountPerStock:sector.amountPerStock,
      liquidityScore:sector.liquidityScore, score: sector.score, label: sector.label, rotationState:sector.rotationState
    } : null
  };
}

function groupRecommendationsByIndustry(items) {
  const groups = new Map();
  (items || []).forEach(item => {
    const industry = resolveRecommendationIndustry(item);
    item = { ...item, industry };
    if (!groups.has(industry)) groups.set(industry, []);
    groups.get(industry).push(item);
  });
  return [...groups.values()]
    .map(group => group.sort((a, b) => Number(b.signalScore) - Number(a.signalScore)))
    .sort((a, b) => {
      const sectorDifference = Number(b[0]?.factorAnalysis?.sectorProfile?.score || 0) - Number(a[0]?.factorAnalysis?.sectorProfile?.score || 0);
      return sectorDifference || Number(b[0]?.signalScore || 0) - Number(a[0]?.signalScore || 0);
    })
    .flat();
}

function recommendationSignalFamily(signal) {
  if (signal === '底部待反弹') return 'bottomWaiting';
  if (signal === '已反弹') return 'rebounded';
  if (['底部吸筹', '震荡洗盘'].includes(signal)) return 'structure';
  if (['待突破', '横盘观察', '突破蓄势', '接近突破', '突破确认'].includes(signal)) return 'breakout';
  return 'other';
}

function assessRecommendationNewsConfirmation(item, newsContext = {}) {
  const signal = newsContext?.signal || '中性';
  if (signal === '偏谨慎') return {
    label: '消息谨慎', confirmed: false,
    factorScore: finiteNumber(newsContext.factorScore) ?? 25,
    evidence: newsContext.summary || '近期存在风险消息'
  };
  if (signal !== '偏积极') return {
    label: '消息中性', confirmed: false,
    factorScore: finiteNumber(newsContext.factorScore) ?? 50,
    evidence: newsContext.summary || '消息面中性'
  };
  const flow = item?.fundFlowPeriod;
  const technicalConfirmed = Number(item?.analysis?.score ?? item?.technicalScore) >= 65;
  const capitalWindows = analyzeCapitalWindows(flow, item?.analysis?.tradeDate);
  const capitalConfirmed = Boolean(flow?.available && !flow.estimated && !capitalWindows.stale
    && (!capitalWindows.available || capitalWindows.confirmed) && flow.days > 0 && flow.mainNetInflow > 0
    && Number(flow.netRatio) > 0 && (capitalWindows.aggregateOnly ? capitalWindows.confirmed : flow.positiveDays >= Math.ceil(flow.days * .6)));
  const confirmed = technicalConfirmed && capitalConfirmed;
  return {
    label: confirmed ? '消息确认' : '消息中性',
    confirmed,
    factorScore: confirmed ? finiteNumber(newsContext.factorScore) ?? 70 : Math.min(50, finiteNumber(newsContext.factorScore) ?? 50),
    evidence: confirmed
      ? `${newsContext.summary || '存在正向消息'} 技术与阶段资金同步确认。`
      : `${newsContext.summary || '存在正向消息'} 但阶段资金未确认，不将正向标题作为推荐加分依据。`
  };
}

function parseTencentGlobalIndices(text) {
  const symbolCodes = { usDJI: 'DJI', usIXIC: 'IXIC', usINX: 'INX' };
  return String(text || '').split(/\r?\n/).map(line => {
    const symbol = (line.match(/^v_([A-Za-z0-9]+)=/) || [])[1] || '';
    const body = (line.match(/="([\s\S]*?)"/) || [])[1] || '';
    const cols = body.split('~');
    const price = finiteNumber(cols[3]);
    const changePct = finiteNumber(cols[32]);
    if (!symbolCodes[symbol] || price == null || changePct == null) return null;
    return {
      code: symbolCodes[symbol],
      name: cleanStockName(cols[1]),
      price,
      change: finiteNumber(cols[31]),
      changePct,
      high: finiteNumber(cols[33]),
      low: finiteNumber(cols[34]),
      tradeTime: String(cols[30] || '').trim()
    };
  }).filter(Boolean);
}

function assessGlobalMarketContext(indices, source = '腾讯美股实时行情') {
  const valid = (indices || []).filter(item => finiteNumber(item?.changePct) !== null);
  if (!valid.length) return {
    available: false, indices: [], signal: '数据不足', severity: 'unknown',
    averageChangePct: null, riskAdjustment: 0, summary: '美股市场数据不可用，本次不据此调整评分', source
  };
  const averageChangePct = average(valid.map(item => Number(item.changePct)));
  const nasdaqChangePct = finiteNumber(valid.find(item => item.code === 'IXIC')?.changePct);
  const severity = averageChangePct <= -1.2 || nasdaqChangePct !== null && nasdaqChangePct <= -1.8 ? 'high'
    : averageChangePct <= -.5 || nasdaqChangePct !== null && nasdaqChangePct <= -1 ? 'medium' : 'low';
  const signal = severity !== 'low' ? '偏弱' : averageChangePct >= .7 && (nasdaqChangePct === null || nasdaqChangePct >= .5) ? '偏强' : '中性';
  const riskAdjustment = severity === 'high' ? -8 : severity === 'medium' ? -4 : 0;
  const indexText = valid.map(item => `${item.name}${Number(item.changePct) >= 0 ? '+' : ''}${Number(item.changePct).toFixed(2)}%`).join('、');
  return {
    available: true,
    indices: valid,
    signal,
    severity,
    averageChangePct: Math.round(averageChangePct * 100) / 100,
    nasdaqChangePct,
    riskAdjustment,
    summary: `美股最近交易日${indexText}，三大指数平均${averageChangePct >= 0 ? '上涨' : '下跌'}${Math.abs(averageChangePct).toFixed(2)}%`,
    source,
    fetchedAt: new Date().toISOString()
  };
}

function summarizeOverseasWindow(rows, {fromAt,cutoffAt,code,source}) {
  const start = Date.parse(fromAt), cutoff = Date.parse(cutoffAt);
  const bars = (rows || []).filter(row=>finiteNumber(row.close) > 0 && Date.parse(row.availableAt) <= cutoff)
    .sort((a,b)=>Date.parse(a.availableAt)-Date.parse(b.availableAt));
  const base = bars.filter(row=>Date.parse(row.availableAt) <= start).at(-1);
  const window = bars.filter(row=>Date.parse(row.availableAt) > start);
  const latest = window.at(-1);
  if (!base || !latest) return {code,status:'missing',source,fromAt,cutoffAt,reason:'缺少可比海外前收盘或期间最终日线'};
  let peak = base.close, drawdown = 0;
  for (const bar of window) { peak = Math.max(peak,bar.close); drawdown = Math.min(drawdown,(bar.close/peak-1)*100); }
  return {code,status:'final',source,fromAt,cutoffAt,baseDate:base.date,lastDate:latest.date,
    sessions:window.length,cumulativeChangePct:roundMetric((latest.close/base.close-1)*100),
    maxCloseDrawdownPct:roundMetric(drawdown),bars:window};
}

function marketPathEvidence(overview, day, priorClose, quotes = []) {
  const ratio = row => {
    const up = finiteNumber(row?.breadth?.up), down = finiteNumber(row?.breadth?.down);
    return up !== null && down !== null && up+down > 0 ? up/(up+down) : null;
  };
  const current = ratio(overview);
  const comparable = row => {
    const count = finiteNumber(row?.breadth?.sampleCount), now = finiteNumber(overview.breadth?.sampleCount);
    return row?.tradeDate === overview.tradeDate && Number.isFinite(Date.parse(row.quoteObservedAt || ''))
      && Date.parse(row.quoteObservedAt) <= Date.parse(overview.quoteObservedAt)
      && count > 0 && now > 0 && Math.abs(count-now)/Math.max(count,now) <= .05;
  };
  const delta = row => current !== null && comparable(row) && ratio(row) !== null ? roundMetric((current-ratio(row))*100) : null;
  const anchors = Object.fromEntries(['09:45','10:00','11:30','14:30'].map(label=>[label,delta(day?.anchors?.[label])]));
  const peakDelta = delta(day?.peakBreadth);
  const continuousPeakDelta = delta(day?.continuousPeakBreadth);
  const priorCodes = priorClose?.tradeDate && nextTradingDay(priorClose.tradeDate) === overview.tradeDate ? priorClose?.limits?.upCodes || [] : [];
  const members = quotes.filter(row=>priorCodes.includes(row.code) && row.tradeDate === overview.tradeDate
    && row.source && Number.isFinite(Date.parse(row.quoteObservedAt || ''))
    && Date.parse(row.quoteObservedAt) <= Date.parse(overview.quoteObservedAt) && finiteNumber(row.changePct) !== null);
  return {shadowOnly:true,tradeDate:overview.tradeDate,observedAt:overview.quoteObservedAt,
    source:'同口径市场快照与昨日涨停名单',status:peakDelta === null ? 'unknown' : 'observed',
    peakBreadthDropPp:peakDelta === null ? null : Math.max(0,-peakDelta),anchorChangePp:anchors,
    continuousPeakBreadthDropPp:continuousPeakDelta === null ? null : Math.max(0,-continuousPeakDelta),
    continuousPeakObservedAt:day?.continuousPeakBreadth?.quoteObservedAt || null,
    priorLimitUpPremium:{count:members.length,expectedCount:priorCodes.length,
      coverage:priorCodes.length ? members.length/priorCodes.length : null,
      averageChangePct:members.length ? roundMetric(average(members.map(row=>row.changePct))) : null},
    missing:[peakDelta === null && '同口径日内峰值',...Object.entries(anchors).filter(([,value])=>value === null).map(([label])=>`${label}锚点`),
      (!priorCodes.length || members.length < priorCodes.length) && '昨日涨停名单或今日完整报价'].filter(Boolean)};
}

async function fetchOverseasWindow(cutoffAt = new Date().toISOString()) {
  const cached = readTimedCache(marketNewsCache,'overseas-window',10*60*1000);
  if (cached && cached.aShareDate === chinaClockParts(Date.parse(cutoffAt)).date) return cached;
  const clock = chinaClockParts(Date.parse(cutoffAt));
  let priorDate = clock.date;
  for (let index=0;index<20;index++) {
    priorDate = new Date(Date.parse(`${priorDate}T00:00:00Z`)-86400000).toISOString().slice(0,10);
    if (isTradingDay(priorDate) === true) break;
  }
  const fromAt = `${priorDate}T15:00:00+08:00`;
  const endpoints = [['DJI','^DJI'],['IXIC','^IXIC'],['INX','^GSPC']];
  const results = await settleWithConcurrency(endpoints,3,async([code,symbol])=>{
    const json = await getJsonWithRetry(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=3mo&interval=1d`,0);
    const chart = json?.chart?.result?.[0];
    const quotes = chart?.indicators?.quote?.[0];
    const bars = (chart?.timestamp || []).map((at,index)=>({
      date:new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(at*1000)),
      close:quotes?.close?.[index],availableAt:new Date(at*1000+6.5*3600000).toISOString()
    }));
    return summarizeOverseasWindow(bars,{fromAt,cutoffAt,code,source:'Yahoo公开美股指数日线'});
  });
  const indices = results.map((row,index)=>row.status === 'fulfilled' ? row.value : {
    code:endpoints[index][0],status:'missing',reason:row.reason?.message || String(row.reason)});
  const valid = indices.filter(row=>row.status === 'final');
  const value = {aShareDate:clock.date,fromAt,cutoffAt,indices,status:valid.length === 3 ? 'final' : 'partial',
    cumulativeAverageChangePct:valid.length ? roundMetric(average(valid.map(row=>row.cumulativeChangePct))) : null,
    industryIndicesStatus:'未接入',shadowOnly:true};
  return writeTimedCache(marketNewsCache,'overseas-window',value);
}

async function fetchGlobalMarketContext() {
  const text = await getTextWithRetry('https://qt.gtimg.cn/q=usDJI,usIXIC,usINX', { Referer: 'https://finance.qq.com/' }, 'gb18030', 1);
  const indices = parseTencentGlobalIndices(text);
  if (indices.length < 3) throw new Error(`美股指数返回不完整（${indices.length}/3）`);
  const context = assessGlobalMarketContext(indices);
  context.windowContext = await fetchOverseasWindow(context.fetchedAt);
  return context;
}

function recommendationScoreBand(score) {
  if (score === null || score === undefined || score === '') return '';
  const value = Number(score);
  if (!Number.isFinite(value)) return '';
  if (value < 55) return '<55';
  if (value < 65) return '55-64';
  if (value < 75) return '65-74';
  return '75+';
}

function mergeRecommendationOutcomeQuotes(rows, quotes) {
  const quoteByCode = new Map((Array.isArray(quotes) ? quotes : [])
    .filter(quote => /^\d{6}$/.test(String(quote?.code || '')) && Number(quote?.price) > 0)
    .map(quote => [String(quote.code), quote]));
  return (Array.isArray(rows) ? rows : []).map(row => {
    const quote = quoteByCode.get(String(row?.code || ''));
    return quote
      ? { ...row, price:Number(quote.price), quoteMatched:true, quoteFetchedAt:quote.fetchedAt || '' }
      : { ...row, quoteMatched:false };
  });
}

function selectRecentOutcomeSamples(samples, currentTime, recentDays, minimumCount = 20) {
  const cutoff = currentTime - recentDays * 864e5;
  const selected = new Set(samples.filter(row => row.addedAt >= cutoff));
  let extended = false;
  if (selected.size < minimumCount) {
    const cohorts = [...new Set(samples.map(row => row.label))].map(label => ({
      label,
      rows: samples.filter(row => row.label === label),
      addedAt: Math.max(...samples.filter(row => row.label === label).map(row => row.addedAt))
    })).sort((left, right) => right.addedAt - left.addedAt);
    for (const cohort of cohorts) {
      if ([...selected].some(row => row.label === cohort.label)) continue;
      cohort.rows.forEach(row => selected.add(row));
      extended = true;
      if (selected.size >= minimumCount) break;
    }
  }
  const recentSamples = [...selected];
  return {
    samples: recentSamples,
    extended,
    cohortCount: new Set(recentSamples.map(row => row.label)).size,
    windowDays: recentSamples.length
      ? roundMetric(Math.max(...recentSamples.map(row => currentTime - row.addedAt)) / 864e5, 1)
      : recentDays
  };
}

function recommendationOutcomeStats(rows) {
  if (!rows.length) return null;
  const returns = rows.map(row => row.returnPct).sort((a, b) => a - b);
  const excessReturns = rows.map(row => row.excessReturnPct).sort((a, b) => a - b);
  const marketExcessReturns = rows.map(row => row.marketExcessReturnPct).filter(Number.isFinite).sort((a, b) => a - b);
  const industryExcessReturns = rows.map(row => row.industryExcessReturnPct).filter(Number.isFinite).sort((a, b) => a - b);
  const middle = Math.floor(returns.length / 2);
  const median = returns.length % 2 ? returns[middle] : (returns[middle - 1] + returns[middle]) / 2;
  const excessMedian = excessReturns.length % 2 ? excessReturns[middle] : (excessReturns[middle - 1] + excessReturns[middle]) / 2;
  const benchmarkStats = values => values.length ? {
    average:roundMetric(average(values), 2),
    median:roundMetric(values.length % 2 ? values[Math.floor(values.length / 2)] : (values[values.length / 2 - 1] + values[values.length / 2]) / 2, 2),
    outperformRate:roundMetric(values.filter(value => value > 0).length / values.length * 100, 1)
  } : null;
  const market = benchmarkStats(marketExcessReturns);
  const industry = benchmarkStats(industryExcessReturns);
  return {
    count: rows.length,
    cohortCount: new Set(rows.map(row => row.label).filter(Boolean)).size,
    averageReturn: roundMetric(average(returns), 2),
    medianReturn: roundMetric(median, 2),
    winRate: roundMetric(rows.filter(row => row.returnPct > 0).length / rows.length * 100, 1),
    averageExcessReturn: roundMetric(average(excessReturns), 2),
    medianExcessReturn: roundMetric(excessMedian, 2),
    outperformRate: roundMetric(rows.filter(row => row.excessReturnPct > 0).length / rows.length * 100, 1),
    averagePeerRelativeReturn: roundMetric(average(excessReturns), 2),
    medianPeerRelativeReturn: roundMetric(excessMedian, 2),
    peerOutperformRate: roundMetric(rows.filter(row => row.excessReturnPct > 0).length / rows.length * 100, 1),
    marketBenchmarkCount: marketExcessReturns.length,
    averageMarketExcessReturn: market?.average ?? null,
    medianMarketExcessReturn: market?.median ?? null,
    marketOutperformRate: market?.outperformRate ?? null,
    industryBenchmarkCount: industryExcessReturns.length,
    averageIndustryExcessReturn: industry?.average ?? null,
    medianIndustryExcessReturn: industry?.median ?? null,
    industryOutperformRate: industry?.outperformRate ?? null
  };
}

function mergeRecommendationOutcomeBenchmarks(rows, indices, sectors = []) {
  const current = new Map((indices || []).filter(index => Number(index?.price) > 0)
    .map(index => [String(index.code || ''), Number(index.price)]));
  const currentSectors = new Map((sectors || []).filter(sector => Number(sector?.price) > 0)
    .map(sector => [String(sector.code || ''), Number(sector.price)]));
  return (rows || []).map(row => {
    const returns = (row?.benchmarkIndices || []).map(index => {
      const base = Number(index?.price);
      const price = current.get(String(index?.code || ''));
      return base > 0 && price > 0 ? price / base - 1 : null;
    }).filter(Number.isFinite);
    const industryBase = Number(row?.industryBenchmark?.price);
    const industryPrice = currentSectors.get(String(row?.industryBenchmark?.code || ''));
    const benchmark = returns.length ? {
      ...row,
      benchmarkBasePrice:100,
      benchmarkPrice:100 * (1 + average(returns)),
      benchmarkCount:returns.length
    } : row;
    return industryBase > 0 && industryPrice > 0 ? {
      ...benchmark,
      industryBenchmarkBasePrice:industryBase,
      industryBenchmarkPrice:industryPrice
    } : benchmark;
  });
}

function summarizeRecommendationOutcomes(rows, { now = Date.now(), minimumAgeDays = 1, recentDays = 4, minimumRecentSamples = 20, requireFreshQuote = false, includeFavorites = false } = {}) {
  const parsedNow = typeof now === 'number' ? now : Date.parse(now);
  const currentTime = Number.isFinite(parsedNow) ? parsedNow : Date.now();
  let excludedCount = 0;
  let immatureCount = 0;
  let invalidCount = 0;
  let duplicateCount = 0;
  let staleQuoteCount = 0;
  const seen = new Set();
  const eligible = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row?.outcomeOrigin === 'favorite' && !includeFavorites) {
      excludedCount++;
      continue;
    }
    const label = String(row?.label || '').trim();
    if (label === '重点关注' || label.toLowerCase() === 'personal') {
      excludedCount++;
      continue;
    }
    if (requireFreshQuote && row?.quoteMatched !== true) {
      staleQuoteCount++;
      continue;
    }
    const base = Number(row?.favoriteBasePrice);
    const price = Number(row?.price);
    const addedAt = Date.parse(row?.favoriteAddedAt || '');
    if (!(base > 0) || !(price > 0) || !Number.isFinite(addedAt)) {
      invalidCount++;
      continue;
    }
    const executionTiming = executionWindow(addedAt);
    const firstExitAt = executionTiming.sellDate ? Date.parse(`${executionTiming.sellDate}T09:30:00+08:00`) : NaN;
    if (addedAt > currentTime || minimumAgeDays > 0 && (!Number.isFinite(firstExitAt) || currentTime < firstExitAt)
      || minimumAgeDays > 1 && (currentTime - addedAt) / 864e5 < minimumAgeDays) {
      immatureCount++;
      continue;
    }
    const identity = row.code ? `${row.code}|${addedAt}|${base}` : '';
    if (identity && seen.has(identity)) {
      duplicateCount++;
      continue;
    }
    if (identity) seen.add(identity);
    const signal = String(row?.signal || '').trim();
    const returnPct = (price / base - 1) * 100;
    const benchmarkBase = Number(row?.benchmarkBasePrice);
    const benchmarkPrice = Number(row?.benchmarkPrice);
    const industryBenchmarkBase = Number(row?.industryBenchmarkBasePrice);
    const industryBenchmarkPrice = Number(row?.industryBenchmarkPrice);
    const marketReturnPct = benchmarkBase > 0 && benchmarkPrice > 0 ? (benchmarkPrice / benchmarkBase - 1) * 100 : null;
    const industryReturnPct = industryBenchmarkBase > 0 && industryBenchmarkPrice > 0
      ? (industryBenchmarkPrice / industryBenchmarkBase - 1) * 100 : null;
    eligible.push({
      label,
      addedAt,
      signal,
      family: signal ? recommendationSignalFamily(signal) : '',
      scoreBand: row?.signalScore === null || row?.signalScore === '' ? '' : recommendationScoreBand(row.signalScore),
      technicalScoreBand: row?.technicalScore === null || row?.technicalScore === '' ? '' : recommendationScoreBand(row.technicalScore),
      holdingPeriod:String(row?.holdingPeriod || row?.favoriteEntrySnapshot?.holdingPeriod || '周期未标记'),
      returnPct,
      marketReturnPct,
      industryReturnPct,
      marketExcessReturnPct:marketReturnPct === null ? null : returnPct - marketReturnPct,
      industryExcessReturnPct:industryReturnPct === null ? null : returnPct - industryReturnPct
    });
  }
  const cohortMedians = new Map();
  for (const label of [...new Set(eligible.map(row => row.label))]) {
    const returns = eligible.filter(row => row.label === label).map(row => row.returnPct).sort((a, b) => a - b);
    const middle = Math.floor(returns.length / 2);
    cohortMedians.set(label, returns.length % 2 ? returns[middle] : (returns[middle - 1] + returns[middle]) / 2);
  }
  const samples = eligible.map(row => ({ ...row, excessReturnPct: row.returnPct - cohortMedians.get(row.label) }));
  const recentSelection = selectRecentOutcomeSamples(samples, currentTime, recentDays, minimumRecentSamples);
  const recentSamples = recentSelection.samples;
  const byFamily = {};
  const bySignal = {};
  const byScoreBand = {};
  const byTechnicalScoreBand = {};
  const byRecentFamily = {};
  const byRecentSignal = {};
  const byRecentScoreBand = {};
  const byRecentTechnicalScoreBand = {};
  const byHorizon = {};
  const byRecentHorizon = {};
  for (const family of [...new Set(samples.map(row => row.family).filter(Boolean))]) {
    byFamily[family] = recommendationOutcomeStats(samples.filter(row => row.family === family));
  }
  for (const signal of [...new Set(samples.map(row => row.signal).filter(Boolean))]) {
    bySignal[signal] = recommendationOutcomeStats(samples.filter(row => row.signal === signal));
  }
  for (const band of [...new Set(samples.map(row => row.scoreBand).filter(Boolean))]) {
    byScoreBand[band] = recommendationOutcomeStats(samples.filter(row => row.scoreBand === band));
  }
  for (const band of [...new Set(samples.map(row => row.technicalScoreBand).filter(Boolean))]) {
    byTechnicalScoreBand[band] = recommendationOutcomeStats(samples.filter(row => row.technicalScoreBand === band));
  }
  for (const family of [...new Set(recentSamples.map(row => row.family).filter(Boolean))]) {
    byRecentFamily[family] = recommendationOutcomeStats(recentSamples.filter(row => row.family === family));
  }
  for (const signal of [...new Set(recentSamples.map(row => row.signal).filter(Boolean))]) {
    byRecentSignal[signal] = recommendationOutcomeStats(recentSamples.filter(row => row.signal === signal));
  }
  for (const band of [...new Set(recentSamples.map(row => row.scoreBand).filter(Boolean))]) {
    byRecentScoreBand[band] = recommendationOutcomeStats(recentSamples.filter(row => row.scoreBand === band));
  }
  for (const band of [...new Set(recentSamples.map(row => row.technicalScoreBand).filter(Boolean))]) {
    byRecentTechnicalScoreBand[band] = recommendationOutcomeStats(recentSamples.filter(row => row.technicalScoreBand === band));
  }
  for (const horizon of [...new Set(samples.map(row => row.holdingPeriod).filter(Boolean))]) {
    byHorizon[horizon] = recommendationOutcomeStats(samples.filter(row => row.holdingPeriod === horizon));
  }
  for (const horizon of [...new Set(recentSamples.map(row => row.holdingPeriod).filter(Boolean))]) {
    byRecentHorizon[horizon] = recommendationOutcomeStats(recentSamples.filter(row => row.holdingPeriod === horizon));
  }
  const recentOverall = recommendationOutcomeStats(recentSamples);
  const marketRisk = recentOverall?.count >= minimumRecentSamples && recentOverall.averageReturn <= -2 && recentOverall.winRate < 35
    ? { status: 'drawdown', ...recentOverall }
    : { status: 'normal', ...(recentOverall || {}) };
  const profile = {
    calibrationEligible:false,
    sampleSize: samples.length,
    attributedCount: samples.filter(row => row.signal).length,
    unattributedCount: samples.filter(row => !row.signal).length,
    minimumAgeDays,
    maturityPolicy:'recommendation-earliest-buy-plus-next-trading-day',
    recentDays,
    recentWindowDays: recentSelection.windowDays,
    recentCohortCount: recentSelection.cohortCount,
    recentExtended: recentSelection.extended,
    excludedCount,
    immatureCount,
    invalidCount,
    duplicateCount,
    staleQuoteCount,
    overall: recommendationOutcomeStats(samples),
    recentOverall,
    marketRisk,
    byFamily,
    bySignal,
    byScoreBand,
    byTechnicalScoreBand,
    byRecentFamily,
    byRecentSignal,
    byRecentScoreBand,
    byRecentTechnicalScoreBand,
    byHorizon,
    byRecentHorizon
  };
  profile.signature = JSON.stringify({
    overall:profile.overall,
    recentOverall:profile.recentOverall,
    byFamily, bySignal, byScoreBand, byTechnicalScoreBand, byHorizon,
    sampleSize: profile.sampleSize,
    marketRisk: marketRisk.status,
    recentCohorts: profile.recentCohortCount,
    recentSignals: Object.fromEntries(Object.entries(byRecentSignal).map(([key, stats]) => [key, [stats.count, outcomeStatsAdjustment(stats, 8)]])),
    recentScoreBands: Object.fromEntries(Object.entries(byRecentScoreBand).map(([key, stats]) => [key, [stats.count, outcomeStatsAdjustment(stats, 8)]])),
    recentTechnicalScoreBands: Object.fromEntries(Object.entries(byRecentTechnicalScoreBand).map(([key, stats]) => [key, [stats.count, outcomeStatsAdjustment(stats, 8)]]))
  });
  return profile;
}

function recommendationOutcomeMetadata(profile) {
  if (!profile) return null;
  return {
    sampleSize: profile.sampleSize,
    attributedCount: profile.attributedCount,
    unattributedCount: profile.unattributedCount,
    excludedCount: profile.excludedCount,
    immatureCount: profile.immatureCount,
    maturityPolicy: profile.maturityPolicy,
    recentCohortCount: profile.recentCohortCount,
    recentWindowDays: profile.recentWindowDays,
    recentExtended: profile.recentExtended,
    signature: profile.signature,
    marketRisk: profile.marketRisk,
    byFamily: profile.byFamily,
    bySignal: profile.bySignal,
    byScoreBand: profile.byScoreBand,
    byTechnicalScoreBand: profile.byTechnicalScoreBand,
    byHorizon: profile.byHorizon,
    byRecentSignal: profile.byRecentSignal,
    byRecentTechnicalScoreBand: profile.byRecentTechnicalScoreBand
  };
}

function outcomeComparison(stats, minimumCount = 1) {
  const benchmarkCoverage = prefix => Number(stats[`${prefix}BenchmarkCount`]) >= minimumCount
    && Number(stats[`${prefix}BenchmarkCount`]) >= Number(stats.count) * .6;
  return benchmarkCoverage('industry')
    ? {label:'行业基准', rateLabel:'行业基准', average:Number(stats.averageIndustryExcessReturn), median:Number(stats.medianIndustryExcessReturn), rate:Number(stats.industryOutperformRate)}
    : benchmarkCoverage('market')
      ? {label:'大盘基准', rateLabel:'大盘基准', average:Number(stats.averageMarketExcessReturn), median:Number(stats.medianMarketExcessReturn), rate:Number(stats.marketOutperformRate)}
      : {label:'同批次中位数', rateLabel:'同批次', average:Number(stats.averageExcessReturn), median:Number(stats.medianExcessReturn), rate:Number(stats.outperformRate)};
}

function outcomeStatsAdjustment(stats, minimumCount) {
  if (!stats || Number(stats.count) < minimumCount) return 0;
  if (finiteNumber(stats.cohortCount) !== null && stats.cohortCount < 2) return 0;
  const relative = outcomeComparison(stats, minimumCount);
  if (Number(stats.averageReturn) <= -4 && Number(stats.winRate) < 30) return -6;
  if (Number(stats.averageReturn) <= -2 && Number(stats.winRate) < 35) return -4;
  if (Number(stats.averageReturn) <= -1 && Number(stats.winRate) < 40) return -2;
  if (relative.rate < 35 && relative.median < -.5) return -6;
  if (relative.rate < 45 && relative.median < -.5) return -4;
  if (relative.rate < 50 && relative.average <= -1 && relative.median < -.5) return -4;
  // Outperforming a losing cohort is not evidence of a profitable setup.
  if (Number(stats.averageReturn) <= 0 || Number(stats.winRate) < 50) return 0;
  if (relative.rate >= 65 && relative.median >= .5) return 5;
  if (relative.rate >= 55 && relative.average >= 1) return 2;
  return 0;
}

function signedPercent(value) {
  const number = Number(value) || 0;
  return `${number >= 0 ? '+' : ''}${number.toFixed(2)}%`;
}

function hasRecentOutcomeEvidence(stats) {
  return Number(stats?.count) >= 8
    || Number(stats?.count) >= 6 && Number(stats?.cohortCount) >= 2;
}

function calibrateRecommendationWithOutcomes(item, profile) {
  if (profile?.calibrationEligible === false) profile = null;
  const family = recommendationSignalFamily(item?.signal);
  const recentSignalStats = profile?.byRecentSignal?.[item?.signal];
  const signalStats = profile?.bySignal?.[item?.signal];
  const recentFamilyStats = profile?.byRecentFamily?.[family];
  const allFamilyStats = profile?.byFamily?.[family];
  const familyStats = hasRecentOutcomeEvidence(recentSignalStats) ? recentSignalStats
    : Number(signalStats?.count) >= 12 ? signalStats
      : hasRecentOutcomeEvidence(recentFamilyStats) ? recentFamilyStats
        : Number(allFamilyStats?.count) >= 12 ? allFamilyStats : null;
  const recent = familyStats === recentSignalStats || familyStats === recentFamilyStats;
  const scoreBand = recommendationScoreBand(item?.signalScore ?? item?.score);
  const recentScoreStats = profile?.byRecentScoreBand?.[scoreBand];
  const scoreStats = hasRecentOutcomeEvidence(recentScoreStats) ? recentScoreStats : profile?.byScoreBand?.[scoreBand] || null;
  const technicalScoreBand = recommendationScoreBand(item?.technicalScore);
  const recentTechnicalStats = profile?.byRecentTechnicalScoreBand?.[technicalScoreBand];
  const longTermTechnicalStats = profile?.byTechnicalScoreBand?.[technicalScoreBand] || null;
  const technicalStats = hasRecentOutcomeEvidence(recentTechnicalStats)
    ? recentTechnicalStats : longTermTechnicalStats;
  const technicalRecent = technicalStats === recentTechnicalStats;
  const familyAdjustment = outcomeStatsAdjustment(familyStats, recent ? 6 : 12);
  const scoreAdjustment = outcomeStatsAdjustment(scoreStats, scoreStats === recentScoreStats ? 6 : 8);
  const technicalAdjustment = outcomeStatsAdjustment(technicalStats, technicalStats === recentTechnicalStats ? 6 : 8);
  const adjustment = Math.max(-10, Math.min(8, familyAdjustment + scoreAdjustment + technicalAdjustment));
  const familyLabel = { breakout: '突破类', rebounded: '反弹类', bottomWaiting: '待反弹类', structure: '吸筹/洗盘类', other: '其他类' }[family];
  const label = familyStats === recentSignalStats || familyStats === signalStats
    ? item?.signal || '同类信号' : familyLabel;
  const familyComparison = familyStats ? outcomeComparison(familyStats, recent ? 6 : 12) : null;
  const technicalComparison = technicalStats ? outcomeComparison(technicalStats, technicalStats === recentTechnicalStats ? 6 : 8) : null;
  const longTermTechnicalComparison = longTermTechnicalStats ? outcomeComparison(longTermTechnicalStats, 8) : null;
  const summary = familyStats
    ? `${label}${recent ? '近期' : ''}同类样本${familyStats.count}条，平均累计${signedPercent(familyStats.averageReturn)}，${familyComparison.label}相对${familyComparison.average >= 0 ? '领先' : '落后'}${Math.abs(familyComparison.average).toFixed(2)}%，${familyComparison.rateLabel}领先率${familyComparison.rate.toFixed(1)}%`
    : '本地同类推荐样本不足，暂不调整';
  const technicalSummary = technicalStats
    ? `；${technicalRecent ? '近期' : ''}技术分${technicalScoreBand}样本${technicalStats.count}条，平均累计${signedPercent(technicalStats.averageReturn)}，胜率${Number(technicalStats.winRate).toFixed(1)}%，${technicalComparison.label}相对${technicalComparison.average >= 0 ? '领先' : '落后'}${Math.abs(technicalComparison.average).toFixed(2)}%`
    : '';
  const longTermTechnicalSummary = technicalRecent && Number(longTermTechnicalStats?.count) > Number(technicalStats?.count)
    ? `；长期技术分${technicalScoreBand}样本${longTermTechnicalStats.count}条，平均累计${signedPercent(longTermTechnicalStats.averageReturn)}，胜率${Number(longTermTechnicalStats.winRate).toFixed(1)}%，${longTermTechnicalComparison.label}相对${longTermTechnicalComparison.average >= 0 ? '领先' : '落后'}${Math.abs(longTermTechnicalComparison.average).toFixed(2)}%`
    : '';
  return {
    family,
    scoreBand,
    technicalScoreBand,
    adjustment,
    familyAdjustment,
    scoreAdjustment,
    technicalAdjustment,
    caution: familyAdjustment < 0 || technicalAdjustment < 0,
    familyStats,
    scoreStats,
    technicalStats,
    longTermTechnicalStats,
    technicalRecent,
    recent,
    summary: `${summary}${technicalSummary}${longTermTechnicalSummary}`
  };
}

function recommendationContextBlocked(item) {
  return (item?.entryAssessment?.contextRisks || []).some(risk =>
    ['公司风险','个股消息风险','大盘消息风险','板块退潮','美股科技风险','板块盘中资金回撤','板块资金集中','板块少数个股拉动'].includes(risk));
}

function recommendationNoChase(item) {
  return Boolean(Number(item?.upperLimit) > 0 && Number(item?.price) >= Number(item.upperLimit) - .005
    || Number(item?.changePct) >= 8 || Number(item?.analysis?.rsi14) > 80
    || [item?.snapshotVolumeRatio, item?.analysis?.volumeRatio].some(isExplosiveVolume));
}

function confirmMarketRecovery(regime, previous, snapshotId, quoteObservedAt) {
  if (regime.allowNewEntry === false) return {...regime, recovery:{count:0}};
  const prior = previous?.marketRegime;
  if (!prior || prior.allowNewEntry !== false && !(prior.allowNewEntry === undefined && prior.riskOff)) return regime;
  const priorRecovery = prior.recovery || {};
  const firstAt = priorRecovery.firstAt || quoteObservedAt;
  const firstId = priorRecovery.firstId || snapshotId;
  const elapsed = Date.parse(quoteObservedAt || '') - Date.parse(firstAt || '');
  const confirmed = priorRecovery.count === 1 && snapshotId && snapshotId !== firstId && elapsed >= 15 * 60 * 1000;
  return {...regime, allowNewEntry:Boolean(confirmed), riskLevel:confirmed ? regime.riskLevel : 'recovering',
    recovery:{count:confirmed ? 2 : 1, firstAt, firstId}};
}

function recommendationGateDecision(item) {
  if (recommendationNoChase(item)) return {passed:false, reason:'no-chase'};
  const anomaly = item?.abnormalMovement || detectStockAbnormalMovement(item, { fundFlowPeriod: item?.fundFlowPeriod });
  if (anomaly.hardBearishAnomaly) return {passed:false, reason:'bearish-abnormal-movement'};
  if (item?.entryAssessment?.status === '离开箱体，等待确认') return {passed:false, reason:'structure-not-confirmed'};
  if (recommendationContextBlocked(item)) return {passed:false, reason:'context-risk'};
  if (analyzeCapitalWindows(item?.fundFlowPeriod, item?.analysis?.tradeDate).weakening) return {passed:false, reason:'recent-capital-outflow'};
  const signalScore = finiteNumber(item?.signalScore);
  const technicalScore = finiteNumber(item?.technicalScore);
  if (!['突破确认', '突破蓄势', '接近突破', '底部吸筹', '震荡洗盘'].includes(item?.signal)) {
    return { passed: false, reason: 'signal-not-confirmed' };
  }
  if (technicalScore === null) return { passed: false, reason: 'technical-score-missing' };
  if (signalScore === null) return { passed: false, reason: 'signal-score-missing' };
  if (technicalScore < 65) return { passed: false, reason: 'technical-score' };
  if (signalScore >= 65) return { passed: true, reason: 'standard-confirmation' };
  if (technicalScore >= 75 && signalScore >= 60) return { passed: true, reason: 'high-technical-confirmation' };
  return { passed: false, reason: 'signal-score' };
}

function recommendationPassesOutcomeGate(item) {
  return recommendationGateDecision(item).passed;
}

function recommendationPassesWatchGate(item, postRisk = false) {
  if (recommendationNoChase(item)) return false;
  const anomaly = item?.abnormalMovement || detectStockAbnormalMovement(item, { fundFlowPeriod: item?.fundFlowPeriod });
  if (anomaly.hardBearishAnomaly) return false;
  if (recommendationContextBlocked(item)) return false;
  if (analyzeCapitalWindows(item?.fundFlowPeriod, item?.analysis?.tradeDate).weakening) return false;
  const signalScore = finiteNumber(item?.signalScore);
  const technicalScore = finiteNumber(item?.technicalScore);
  const qualityScore = finiteNumber(item?.qualityScore);
  const distance = finiteNumber(item?.analysis?.distanceToBreakout);
  const persistentRebound = item?.signal === '已反弹' && item?.analysis?.trendContinuation?.passed;
  if (!persistentRebound && !['待突破', '横盘观察'].includes(item?.signal)) return false;
  if ([signalScore, technicalScore, distance].some(value => value === null)) return false;
  if (signalScore < (postRisk ? 50 : 65) || technicalScore < 75) return false;
  if (qualityScore !== null && qualityScore < 70) return false;
  if (qualityScore === null && Number(item?.dataConfidence?.score) < 50) return false;
  if (distance < -1.5 || distance > 4) return false;
  if (isExplosiveVolume(item?.analysis?.volumeRatio)) return false;
  if (item?.newsLabel === '消息谨慎') return false;
  if (['破位', '爆量观察', '结构偏弱', '不宜追高', '公司风险', '消息风险待确认', '大盘消息风险待确认', '美股科技风险待确认', '板块退潮，等待确认'].includes(item?.entryAssessment?.status)) return false;
  if (item?.fundFlowPeriod?.available && item.fundFlowPeriod.netRatio <= (item.fundFlowPeriod.estimated ? -6 : -3) && finiteNumber(item.fundFlowPeriod.positiveDays) !== null && item.fundFlowPeriod.positiveDays <= 4) return false;
  if (item?.financialAnalysis?.hardRisks?.length >= 2 && item.financialAnalysis.score < 45) return false;
  if (item?.canslim?.available >= 5 && item.canslim.score < 50) return false;
  return true;
}

function recommendationPassesDisplayGate(item) {
  if (item?.recommendationTier === '历史待筛' || item?.fullMarketFactor?.scope) return false;
  return item?.recommendationTier === '观察候选'
    ? recommendationPassesWatchGate(item, true)
    : recommendationPassesOutcomeGate(item);
}

const WEAK_MARKET_DEFENSIVE_INDUSTRIES = new Set([
  '银行', '国有大型银行', '股份制银行', '城商行', '农商行',
  '电力', '水力发电', '火力发电', '航运港口', '铁路公路',
  '高速公路', '铁路运输', '白色家电', '保险', '煤炭',
  '动力煤', '石油石化', '油气开采', '电信运营商', '环境治理', '公用事业'
]);

function finalizeRecommendationDisplay(strictItems, watchItems, options = {}) {
  const strategyGate = options?.strategyGate || null;
  const seenCodes = new Set();
  const downgradeReason = (item) => {
    const reasons = [...(item?.entryAssessment?.contextRisks || [])];
    const chg = finiteNumber(item?.changePct);
    const maxChg = finiteNumber(strategyGate?.strictMaxChangePct);
    if (maxChg !== null && chg !== null && chg > maxChg) {
      reasons.push(`高潮追高收紧（当日涨幅+${chg.toFixed(2)}%高于+${maxChg}%限制）`);
    }
    const indName = resolveRecommendationIndustry(item);
    const primaryMod = item?.moduleLeaderProfile || (item?.rotationProfiles || [])[0] || null;
    const modFlowToday = finiteNumber(primaryMod?.mainNetInflow);
    const modFlow5 = finiteNumber(primaryMod?.mainNet5);
    const sustainedMainline = modFlowToday !== null && modFlowToday > 0 && modFlow5 !== null && modFlow5 > 0;
    if (strategyGate?.blockDefensiveStrict && WEAK_MARKET_DEFENSIVE_INDUSTRIES.has(indName) && !sustainedMainline) {
      reasons.push(`弱市防御跷跷板过滤（${indName}归入中线防御观察，不作短线T+1推荐）`);
    }
    if (strategyGate?.downgradeStrictToWatch) {
      reasons.push(`${strategyGate.label || 'Q1弱市失血熔断'}（等待大盘主力资金回流）`);
    }
    return [...new Set(reasons)];
  };
  const strict = (strictItems || []).filter(item => {
    const code = String(item?.code || '');
    if (!code || seenCodes.has(code)) return false;
    seenCodes.add(code);
    return true;
  }).map(item => {
    const reasons = downgradeReason(item);
    if (!reasons.length) return { ...item, recommendationTier: '严格推荐' };
    return {
      ...item,
      recommendationTier: '环境观察',
      entryAssessment: item.entryAssessment ? {
        ...item.entryAssessment,
        allowed: false,
        contextRisks: [...new Set([...(item.entryAssessment.contextRisks || []), ...reasons])]
      } : item.entryAssessment,
      reason: `环境受限，仅作观察：${reasons.join('、')}。${item.reason || ''}`
    };
  });
  const watches = (watchItems || []).filter(item => {
    const code = String(item?.code || '');
    if (!code || seenCodes.has(code) || !recommendationPassesWatchGate(item, true)) return false;
    seenCodes.add(code);
    return true;
  })
    .sort((a, b) => Number(b.signalScore) - Number(a.signalScore) || Number(b.technicalScore) - Number(a.technicalScore))
    .map(item => ({
      ...item,
      signal: item.signal === '已反弹' ? '已反弹' : '横盘观察',
      recommendationTier: '观察候选',
      entryAssessment: {
        ...(item.entryAssessment || {}),
        allowed: false,
        status: item.signal === '已反弹' ? '趋势延续观察，等待确认' : '高分观察，等待形态确认',
        tone: 'warning',
        summary: `${item.entryAssessment?.summary || '当前技术质量较高，但形态尚未确认。'} 本项仅作为观察候选，不构成入场信号。`
      },
      reason: `${item.signal === '已反弹' ? '趋势延续观察' : '横盘观察'}；${item.reason || '技术和质量评分较高，但尚未形成明确突破形态。'} 本项仅作为观察候选，不构成入场信号。`
    }));
  return [...strict, ...watches];
}

function applyOutcomeFeedbackAssessment(analysis, profile, signalOverride = '') {
  if (!analysis || !profile?.sampleSize || profile.calibrationEligible === false) return analysis;
  const signal = signalOverride || (analysis.entryAssessment?.setupType === 'bottom-accumulation' ? '底部吸筹'
    : analysis.entryAssessment?.setupType === 'sideways-washout' ? '震荡洗盘'
      : analysis.reboundSignal === '已反弹' ? '已反弹'
        : analysis.reboundSignal === '底部待反弹' ? '底部待反弹'
          : analysis.consolidationBreakout?.status || '待突破');
  const outcome = calibrateRecommendationWithOutcomes({ signal, technicalScore: analysis.score }, profile);
  const strategyDrawdown = profile.marketRisk?.status === 'drawdown';
  const currentStrong = Number(analysis.score) >= 70
    && Number(analysis.capitalAdjustedScore ?? analysis.score) >= 70
    && Number(analysis.capitalSetupAssessment?.scoreAdjustment || 0) >= 3;
  const severeTechnicalHistory = outcome.technicalScoreBand === '<55'
    && [outcome.technicalStats, outcome.longTermTechnicalStats].some(stats => Number(stats?.count) >= 20
      && Number(stats?.averageReturn) <= -5
      && Number(stats?.winRate) < 20);
  const middleTechnicalHistory = outcome.technicalScoreBand === '55-64'
    && [outcome.technicalStats, outcome.longTermTechnicalStats].some(stats => Number(stats?.count) >= 20
      && (Number(stats?.averageReturn) < .5 || Number(stats?.winRate) < 50));
  const upperTechnicalHistory = !currentStrong && outcome.technicalScoreBand === '65-74'
    && outcome.technicalRecent && Number(outcome.technicalStats?.count) >= 6
    && (Number(outcome.technicalStats?.averageReturn) < 0 || Number(outcome.technicalStats?.winRate) < 40);
  const riskSummary = strategyDrawdown
    ? `最近${profile.recentCohortCount || '--'}个版本成熟推荐${profile.marketRisk.count}条，平均累计${signedPercent(profile.marketRisk.averageReturn)}、胜率${Number(profile.marketRisk.winRate).toFixed(1)}%，处于策略回撤。`
    : '';
  if (!outcome.familyStats && !outcome.technicalStats && !strategyDrawdown) return { ...analysis, historicalOutcomeAssessment: outcome };
  const downgradeBasis = strategyDrawdown ? '历史结果和策略回撤' : '历史结果';
  const summary = `${outcome.summary}。${riskSummary}${outcome.caution || strategyDrawdown || severeTechnicalHistory || middleTechnicalHistory
    ? currentStrong ? '当前技术与资金确认较强，不据此一票否决。' : `当前确认不足，${downgradeBasis}只作为降级依据，不替代实时行情判断。`
    : '历史结果仅用于辅助判断，不替代实时行情、资金和消息。'}`;
  const feedbackGate = (outcome.caution || strategyDrawdown)
    && analysis.entryAssessment?.allowed && !currentStrong;
  if (!severeTechnicalHistory && !middleTechnicalHistory && !upperTechnicalHistory && !feedbackGate) {
    return { ...analysis, historicalOutcomeAssessment: { ...outcome, summary } };
  }
  const preserveCurrentStatus = ['破位', '爆量观察', '结构偏弱', '不宜追高', '公司风险']
    .includes(analysis.entryAssessment?.status);
  const entryAssessment = {
    ...analysis.entryAssessment,
    allowed: false,
    status: severeTechnicalHistory && !preserveCurrentStatus ? '历史同类技术分偏弱，不建议入场'
      : middleTechnicalHistory && !preserveCurrentStatus ? '历史技术分未达到有效区间，等待确认'
      : upperTechnicalHistory && !preserveCurrentStatus ? '近期同技术分胜率偏低，等待确认'
      : feedbackGate ? outcome.caution ? '历史样本偏弱，等待确认' : '策略回撤，等待确认'
        : analysis.entryAssessment.status,
    tone: 'warning',
    summary: `${analysis.entryAssessment.summary} ${summary}`,
    evidence: [...new Set([...(analysis.entryAssessment.evidence || []), outcome.summary])]
  };
  return {
    ...analysis,
    verdict: severeTechnicalHistory ? '暂不适合'
      : (middleTechnicalHistory || upperTechnicalHistory) && analysis.verdict === '可关注' ? '等待确认'
      : analysis.verdict === '可关注' ? '等待确认' : analysis.verdict,
    buyCondition: entryAssessment.summary,
    tradePlan: analysis.tradePlan ? { ...analysis.tradePlan, enabled: false } : analysis.tradePlan,
    entryAssessment,
    historicalOutcomeAssessment: { ...outcome, summary }
  };
}

function canReuseMarketRecommendations(cachedOverview, { feedbackSignature = '', hasDirectSectorCapital = null, marketRegimeSignature = null, now = Date.now(), maxAgeMs = 10 * 60 * 1000 } = {}) {
  const savedAt = Date.parse(cachedOverview?.recommendationsFetchedAt || cachedOverview?.fetchedAt || '');
  const cachedHasDirectSectorCapital = Number(cachedOverview?.recommendationCoverage?.directSectorCapital || 0) > 0;
  return Boolean(cachedOverview?.recommendations?.length
    && !cachedOverview.cachedFallback && !cachedOverview.recommendationFallback?.active
    && Array.isArray(cachedOverview.momentumRecommendations)
    && cachedOverview.recommendationCoverage?.modelVersion === RECOMMENDATION_MODEL_VERSION
    && cachedOverview.recommendationCoverage?.outcomeFeedback?.signature === feedbackSignature
    && (hasDirectSectorCapital === null || cachedHasDirectSectorCapital === hasDirectSectorCapital)
    && (marketRegimeSignature === null || cachedOverview.recommendationCoverage?.marketRegimeSignature === marketRegimeSignature)
    && Number.isFinite(savedAt)
    && now >= savedAt
    && now - savedAt < maxAgeMs);
}

function deactivateCachedRecommendation(item) {
  const entryAssessment = {allowed:false, status:'数据待补充', tone:'neutral',
    summary:'当前为旧缓存推荐，需刷新走势、资金、消息面和大盘数据后重新评估。', evidence:[]};
  return {...item, stale:true, newsLabel:'消息待核验', entryAssessment,
    ...(item.tradePlan ? {tradePlan:{...item.tradePlan,enabled:false}} : {}),
    reason:`缓存仅供回看；综合入场：${entryAssessment.status}，${entryAssessment.summary}`};
}

function restoreCachedMarketRecommendations(result, cachedOverview, marketQuotes = [], { reuse = false } = {}) {
  if (result.recommendationsComputed === true) return false;
  if ((result.recommendations || []).length || !(cachedOverview?.recommendations || []).length) return false;
  const cachedAt = Date.parse(cachedOverview.fetchedAt || '');
  if (!Number.isFinite(cachedAt) || cachedAt > Date.now() || Date.now() - cachedAt > 20 * 60 * 1000) return false;
  const eligibleRecommendations = cachedOverview.recommendations.filter(item => !item.fullMarketFactor?.scope
    && item.recommendationTier !== '历史待筛'
    && cachedOverview.recommendationCoverage?.modelVersion === RECOMMENDATION_MODEL_VERSION
    && cachedOverview.tradeDate === (marketQuotes.map(row => row.tradeDate).filter(Boolean).sort().at(-1) || '')
    &&
    recommendationPassesDisplayGate(item)
    && !['破位', '爆量观察', '结构偏弱', '不宜追高', '公司风险'].includes(item.entryAssessment?.status)
  );
  if (!eligibleRecommendations.length) return false;
  const quoteByCode = new Map((marketQuotes || []).map(item => [item.code, item]));
  result.recommendations = eligibleRecommendations.map(item => {
    const quote = quoteByCode.get(item.code);
    const snapshot = reuse && item.entryAssessment ? item : deactivateCachedRecommendation(item);
    const entryAssessment = snapshot.entryAssessment;
    const reason = reuse && /综合入场/.test(item.reason || '')
      ? item.reason : `${item.reason ? item.reason.replace(/[。；;]+$/, '') + '；' : ''}综合入场：${entryAssessment.status}，${entryAssessment.summary}`;
    return {
      ...snapshot,
      ...(quote ? {
        price: quote.price, change: quote.change, changePct: quote.changePct,
        high: quote.high, low: quote.low, open: quote.open, prevClose: quote.prevClose,
        amount: quote.amount, totalMarketCap: quote.totalMarketCap, floatMarketCap: quote.floatMarketCap,
        fetchedAt: quote.fetchedAt || item.fetchedAt
      } : {}),
      industry: resolveRecommendationIndustry(item),
      entryAssessment,
      reason:reuse ? reason : snapshot.reason
    };
  }).filter(item => item.industry !== '行业待确认').map(attachRecommendationMetadata);
  const cachedModelCurrent = cachedOverview.recommendationCoverage?.modelVersion === RECOMMENDATION_MODEL_VERSION;
  if (reuse && cachedModelCurrent && !result.dragonWatch) result.dragonWatch=(cachedOverview.dragonWatch || [])
    .filter(item=>{const q=quoteByCode.get(item.code); return q && dragonSealCandidate(q,item.tradeDate) && q.price===item.dragonCore?.sealPrice;})
    .map(item=>({...item,...quoteByCode.get(item.code)}));
  if (!(result.momentumRecommendations || []).length) result.momentumRecommendations = (reuse && cachedModelCurrent ? cachedOverview.momentumRecommendations || [] : []).filter(item => item.momentumDecision?.passed)
    .map(item => {
      const quote = quoteByCode.get(item.code);
      return {
        ...item,
        ...(quote ? {
          price:quote.price, change:quote.change, changePct:quote.changePct,
          high:quote.high, low:quote.low, open:quote.open, prevClose:quote.prevClose,
          amount:quote.amount, fetchedAt:quote.fetchedAt || item.fetchedAt
        } : {}),
        industry:resolveRecommendationIndustry(item)
      };
    }).filter(item => item.industry !== '行业待确认').map(attachRecommendationMetadata);
  if (!(result.shortReboundCandidates || []).length && reuse && cachedModelCurrent) {
    result.shortReboundCandidates = mergeShortReboundLifecycle(cachedOverview.shortReboundCandidates || [],
      cachedOverview.shortReboundCandidates || []);
    result.shortReboundWatchCandidates = cachedOverview.shortReboundWatchCandidates || [];
    result.shortReboundHistory = cachedOverview.shortReboundHistory || [];
  }
  if (reuse && cachedModelCurrent) result.themeFirstBoard=cachedOverview.themeFirstBoard || null;
  const signals = result.recommendations.reduce((counts, item) => {
    counts[recommendationSignalFamily(item.signal)] += 1;
    return counts;
  }, { bottomWaiting: 0, rebounded: 0, breakout: 0, structure: 0, other: 0 });
  const permissionCoverage = summarizeRecommendationPermissions(result.recommendations);
  result.recommendationCoverage = {
    ...(cachedOverview.recommendationCoverage || {}),
    scanned: marketQuotes.length || cachedOverview.recommendationCoverage?.scanned || 0,
    qualified: result.recommendations.length,
    ...permissionCoverage,
    signals,
    cachedFallback: true,
    cachedAt: cachedOverview.fetchedAt || ''
  };
  if (!cachedModelCurrent) {
    result.recommendationCoverage.momentumCandidates = null;
    result.recommendationCoverage.momentumQualified = null;
    result.recommendationCoverage.momentumUnavailableReason = '最近成功推荐属于旧模型，方案B需要重新计算';
  }
  result.recommendationFallback = {
    active: true,
    cachedAt: cachedOverview.fetchedAt || '',
    reason: '本轮推荐计算未返回结果，已保留最近一次成功推荐并刷新可用行情'
  };
  return true;
}

function buildCanslimFromFactors(factorAnalysis) {
  const factors = factorAnalysis?.factors || [];
  const mapping = [
    ['C', '当季盈利', 'currentEarnings', 15], ['A', '年度盈利', 'annualEarnings', 15],
    ['N', '创新变化', 'catalyst', 15], ['S', '供需关系', 'supplyDemand', 15],
    ['L', '行业领先', 'leadership', 15], ['I', '机构认可', 'institution', 15],
    ['M', '市场方向', 'market', 10]
  ];
  const dimensions = mapping.map(([key, label, factorKey, max]) => {
    const factor = factors.find(item => item.key === factorKey);
    const available = Boolean(factor?.available);
    return {
      key, label, max, available,
      score: available ? Math.round(Number(factor.score) / 100 * max * 10) / 10 : null,
      evidence: factor?.evidence || '数据不可用'
    };
  });
  const available = dimensions.filter(item => item.available);
  const earned = available.reduce((sum, item) => sum + item.score, 0);
  const availableMax = available.reduce((sum, item) => sum + item.max, 0);
  return {
    score: availableMax ? clampRecommendationScore(earned / availableMax * 100) : null,
    rawScore: Math.round(earned * 10) / 10,
    availableMax, available: available.length, total: dimensions.length, dimensions,
    scope: factorAnalysis?.scope || '可验证数据',
    note: '总分仅按可核验维度归一化；缺失维度不按零分处理，也不视为已通过。'
  };
}

function buildIndividualInvestmentAnalysis({ technical, financial, newsContext, quote, marketOverview, marketNewsContext = null, fundFlowPeriod = null, subject = null, history = null }) {
  const indices = marketOverview?.indices || [];
  const marketChanges = indices.map(item => finiteNumber(item.changePct)).filter(item => item !== null);
  const averageMarketChange = marketChanges.length ? average(marketChanges) : null;
  const marketUp = Number(marketOverview?.breadth?.up || 0);
  const marketDown = Number(marketOverview?.breadth?.down || 0);
  const marketCapitalFlow = marketOverview?.marketCapitalFlow
    || computeMarketCapitalFlow(marketOverview?.sectors || [], [], indices, marketOverview?.turnover);
  const marketSentiment = marketOverview?.marketSentiment
    || buildMarketSentiment({
      breadth: marketOverview?.breadth,
      limits: marketOverview?.limits,
      limitUpSentiment: marketOverview?.marketRegime?.limitUpSentiment,
      marketCapitalFlow,
      indices
    });
  const baseMarketScore = marketUp + marketDown
    ? clampRecommendationScore(35 + marketUp / (marketUp + marketDown) * 50)
    : averageMarketChange === null ? null : clampRecommendationScore(55 + averageMarketChange * 12);
  const marketNewsAdjustment = marketNewsContext?.signal === '偏积极' ? 5 : marketNewsContext?.signal === '偏谨慎' ? -10 : 0;
  const overseas = marketOverview?.overseas;
  const overseasRiskAdjustment = overseas?.available && !overseas.stale ? Number(overseas.riskAdjustment) || 0 : 0;
  const capitalFlowAdjustment = marketCapitalFlow?.available ? Math.round((marketCapitalFlow.score - 50) * 0.2) : 0;
  const marketScore = baseMarketScore === null ? null : clampRecommendationScore(baseMarketScore + marketNewsAdjustment + overseasRiskAdjustment + capitalFlowAdjustment);
  const marketEvidenceBase = marketUp + marketDown
    ? `全市场上涨${marketUp}只、下跌${marketDown}只（${marketSentiment.cycle}）`
    : averageMarketChange === null ? '大盘方向数据不可用' : `主要指数平均涨跌${averageMarketChange.toFixed(2)}%`;
  const marketEvidence = `${marketEvidenceBase}${marketCapitalFlow?.available ? `；${marketCapitalFlow.state}（净额${marketCapitalFlow.totalMainNetInflow >= 0 ? '+' : '-'}${formatCapitalAmount(Math.abs(marketCapitalFlow.totalMainNetInflow))}）` : ''}${marketNewsContext?.available ? `；实时市场消息${marketNewsContext.signal}` : ''}${overseas?.available ? `；${overseas.summary}` : ''}`;
  const supplyDemand = buildSupplyDemandScore({
    volumeRatio: technical?.volumeRatio,
    turnover: quote?.turnoverRate,
    amount: quote?.amount
  });
  const rotationProfiles = resolveStockRotationProfiles(subject || {}, marketOverview?.sectors || []);
  const moduleLeaderProfile = evaluateStockModuleAndLeader(
    { ...(subject || {}), ...quote, rotationProfiles },
    marketOverview?.sectors || [],
    marketOverview?.themeRegimes || []
  );
  const abnormalMovement = detectStockAbnormalMovement(
    { ...(subject || {}), ...quote, analysis: technical },
    {
      history,
      fundFlowPeriod,
      benchmarkHistories: marketOverview?.policyBenchmarkHistories || null,
      indices
    }
  );
  const newsAssessment = assessRecommendationNewsConfirmation({ analysis:technical, fundFlowPeriod }, newsContext);
  const factors = [
    { key:'currentEarnings', available:Boolean(financial?.current?.available), score:financial?.current?.score ?? null, evidence:financial?.current?.evidence || '季度盈利数据不可用' },
    { key:'annualEarnings', available:Boolean(financial?.annual?.available), score:financial?.annual?.score ?? null, evidence:financial?.annual?.evidence || '年度盈利数据不可用' },
    { key:'catalyst', available:Boolean(newsContext?.available ?? newsContext?.items?.length), score:newsAssessment.factorScore, evidence:newsContext?.items?.length ? newsAssessment.evidence : '近期可核验消息不可用' },
    { key:'supplyDemand', available:supplyDemand.available, score:supplyDemand.score, evidence:supplyDemand.available ? supplyDemand.evidence : '供需数据不可用' },
    { key:'leadership', available:Boolean(technical), score:technical ? clampRecommendationScore(50
      + Number(technical.return60 || 0) * 1.15
      + Number(technical.return20 || 0) * 0.55
      + (technical.trendContinuation?.passed ? 8 : 0)
      + (moduleLeaderProfile.tier === 'leader' ? 8 : moduleLeaderProfile.tier === 'core' ? 4 : moduleLeaderProfile.tier === 'laggard' ? -6 : 0)
      + (averageMarketChange !== null && finiteNumber(quote?.changePct) !== null ? Math.max(-8, Math.min(8, (Number(quote.changePct) - averageMarketChange) * 2)) : 0)) : null,
      evidence:technical ? `近20/60日涨跌${Number(technical.return20 || 0).toFixed(1)}%/${Number(technical.return60 || 0).toFixed(1)}%${technical.trendContinuation?.passed ? '，近10日站稳MA20趋势延续' : ''}${moduleLeaderProfile.available ? `；模块定位：${moduleLeaderProfile.moduleName}·${moduleLeaderProfile.role}` : ''}；个股当日${averageMarketChange === null ? '无法比较大盘' : Number(quote?.changePct || 0) >= averageMarketChange ? '强于或不弱于大盘' : '弱于大盘'}` : '相对强弱数据不可用' },
    { key:'institution', available:false, score:null, evidence:'机构持仓与增减持序列未接入，不推测' },
    { key:'market', available:marketScore !== null, score:marketScore, evidence:marketEvidence }
  ];
  const canslim = buildCanslimFromFactors({ factors, scope: '个股实时分析' });
  const pe = finiteNumber(quote?.peRatio);
  const pb = finiteNumber(quote?.pbRatio);
  const valuationParts = [];
  if (pe !== null) valuationParts.push(pe > 0 && pe <= 45 ? 80 : pe > 0 && pe <= 80 ? 62 : 30);
  if (pb !== null) valuationParts.push(pb > 0 && pb <= 5 ? 80 : pb > 0 && pb <= 10 ? 60 : 32);
  const valuationScore = valuationParts.length ? clampRecommendationScore(average(valuationParts)) : null;
  const availableScores = [canslim.score, financial?.quality?.score, valuationScore, technical?.score].filter(Number.isFinite);
  const inferredSignal = subject?.signal
    || technical?.breakoutPotential?.status
    || technical?.consolidationBreakout?.status
    || technical?.reboundSignal
    || (technical?.accumulationSetup?.passed ? '底部吸筹' : '')
    || technical?.entryAssessment?.status
    || '';
  const horizonSubject = {
    ...(subject || {}),
    signal:inferredSignal,
    price:quote?.price ?? technical?.latestPrice,
    open:quote?.open,
    high:quote?.high,
    low:quote?.low,
    prevClose:quote?.prevClose,
    changePct:quote?.changePct,
    amplitude:quote?.amplitude,
    turnoverRate:quote?.turnoverRate,
    upperLimit:quote?.upperLimit,
    lowerLimit:quote?.lowerLimit,
    mainNetInflow:quote?.mainNetInflow,
    mainNetPct:quote?.mainNetPct,
    volumeRatio:technical?.volumeRatio ?? quote?.snapshotVolumeRatio,
    peRatio:pe,
    pbRatio:pb,
    quoteObservedAt:quote?.quoteObservedAt,
    analysis:technical,
    technicalScore:technical?.score,
    qualityScore:financial?.quality?.score ?? null,
    financialAnalysis:financial,
    canslim,
    fundFlowPeriod,
    newsLabel:newsAssessment.label,
    rotationProfiles,
    moduleLeaderProfile,
    abnormalMovement,
    entryAssessment:technical?.entryAssessment
  };
  const holdingProfile = assessRecommendationHorizons(horizonSubject);
  const dataConfidence = recommendationDataConfidence({
    ...horizonSubject,
    factorAnalysis:{available:factors.filter(item => item.available).length,total:factors.length},
    newsContext
  });
  const fundamentalProfile = evaluateFundamentals({
    financialAnalysis: financial,
    quote,
    industry: subject?.industry || '',
    name: subject?.name || quote?.name || '',
    riskProfile: subject?.riskProfile || null
  });
  return {
    canslim,
    holdingProfile,
    dataConfidence,
    moduleLeaderProfile,
    abnormalMovement,
    fundamentalProfile,
    marketEnvironment: { marketCapitalFlow, marketSentiment },
    value: {
      score: availableScores.length ? clampRecommendationScore(average(availableScores)) : null,
      valuationScore,
      quality: financial?.quality || { available:false, score:null, evidence:'财务接口暂时不可用，本次不生成财务质量评分' },
      pe, pb,
      dcf: { available:false, evidence:'缺少可验证的自由现金流预测、净债务与增长假设，暂不计算DCF或目标价' },
      moat: { available:false, evidence:'护城河需要主营结构、竞争优势和多年经营质量人工核验，当前不自动给高分' },
      source: [financial?.source, quote ? '腾讯/东方财富实时估值' : ''].filter(Boolean).join(' + ')
    }
  };
}

function evaluateRecommendationRisk(item, riskProfile) {
  if (!riskProfile) riskProfile = {
    status: 'unknown', summary: '未来半年公司风险数据未确认', errors: ['风险核验未返回结果'],
    st: { status: 'clear' }, reduction: { status: 'unknown' }, unlock: { status: 'unknown' }
  };
  if (riskProfile.status === 'risk') return { status: 'rejected', item: null };
  if (riskProfile.status === 'clear') {
    return {
      status: 'approved',
      item: { ...item, riskProfile, reason: `${item.reason} ${riskProfile.summary}。` }
    };
  }
  const noVerifiedRisk = riskProfile.st?.status !== 'risk'
    && !(riskProfile.reduction?.events || []).length
    && !(riskProfile.unlock?.events || []).length;
  if (!noVerifiedRisk) return { status: 'unknown', item: null };
  const missingSources = [riskProfile.reduction?.status, riskProfile.unlock?.status].filter(status => status === 'unknown').length;
  const penalty = Math.min(14, Math.max(8, missingSources * 7));
  const signalScore = Math.max(0, Number(item.signalScore || item.score || 0) - penalty);
  return {
    status: 'unverified',
    item: {
      ...item,
      score: signalScore,
      signalScore,
      scoreCard: item.scoreCard ? { ...item.scoreCard, recommendation: signalScore } : item.scoreCard,
      riskProfile,
      riskUnverified: true,
      reason: `${item.reason} ${riskProfile.summary}（风险数据未完整返回，已降${penalty}分保留并标记未确认）。`
    }
  };
}

async function fetchEastmoneyNews(keyword, cacheKey = keyword, maxAgeMs = 10 * 60 * 1000, force = false, deadline = Date.now() + 8000) {
  const cached = force ? null : readTimedCache(marketNewsCache, `eastmoney-${cacheKey}`, maxAgeMs);
  if (cached) return cached;
  const param = {
    uid: '', keyword, type: ['cmsArticleWebOld'], client: 'web', clientType: 'web', clientVersion: 'curr',
    param: { cmsArticleWebOld: { searchScope: 'default', sort: 'default', pageIndex: 1, pageSize: 8, preTag: '', postTag: '' } }
  };
  const text = await requestText(`https://search-api-web.eastmoney.com/search/jsonp?cb=cb&param=${encodeURIComponent(JSON.stringify(param))}`,
    Math.max(1,deadline-Date.now()),{Referer:'https://so.eastmoney.com/'},'utf8',1,2_000_000,deadline);
  const json = parseJsonpPayload(text);
  const rows = json?.result?.cmsArticleWebOld || json?.Data?.cmsArticleWebOld || [];
  const news = sortNewsNewestFirst(rows.map(row => ({
    title: cleanStockName(row.title || row.Title), link: row.url || row.Url,
    summary: String(row.content || row.Content || '').replace(/<[^>]+>/g, '').slice(0, 160),
    publishedAt: row.showTime || row.ShowTime || row.date || '', source: '东方财富资讯'
  })).filter(item => item.title && item.link)).slice(0, 8);
  return writeTimedCache(marketNewsCache, `eastmoney-${cacheKey}`, news);
}

function filterSinaMarketNewsPages(pages, {now = Date.now(),limit = 8} = {}) {
  const date = chinaClockParts(now).date;
  const maxAgeMs = isTradingDay(date) === true ? 24 * 60 * 60 * 1000 : 72 * 60 * 60 * 1000;
  const diagnostics = {rawCount:0,parsedCount:0,timeValidCount:0,scopeMatchedCount:0};
  const seen = new Set();
  const news = [];
  for (const row of pages.flat()) {
    diagnostics.rawCount++;
    const item = {title:cleanStockName(row.title),link:row.url || row.wapurl || '',
      summary:String(row.intro || row.summary || row.wapsummary || '').replace(/<[^>]+>/g,'').slice(0,180),
      publishedAt:Number(row.ctime) > 0 ? new Date(Number(row.ctime) * 1000).toISOString() : row.intime || '',
      source:row.media_name ? `新浪财经·${row.media_name}` : '新浪财经滚动'};
    if (!item.title || !item.link) continue;
    diagnostics.parsedCount++;
    const published = Date.parse(item.publishedAt);
    if (!Number.isFinite(published) || published > now + 5 * 60 * 1000 || now - published > maxAgeMs) continue;
    diagnostics.timeValidCount++;
    if (!isMarketWideNews(item)) continue;
    diagnostics.scopeMatchedCount++;
    const key = `${item.title}|${item.link}`;
    if (!seen.has(key)) {
      seen.add(key);
      news.push(item);
    }
  }
  return {news:sortNewsNewestFirst(news).slice(0,limit),diagnostics};
}

async function fetchSinaMarketNews(limit = 8, deadline = Date.now() + 8000) {
  const pages = [];
  let filtered = {news:[],diagnostics:{rawCount:0,parsedCount:0,timeValidCount:0,scopeMatchedCount:0}};
  for (let page = 1; page <= 3; page++) {
    if (deadline - Date.now() < 250) break;
    const url = `https://feed.mix.sina.com.cn/api/roll/get?pageid=153&lid=2517&num=100&page=${page}&_=${Date.now()}`;
    let json;
    try {
      json = JSON.parse(await requestText(url,Math.min(4000,deadline-Date.now()),{},'utf8',1,2_000_000,deadline));
    } catch (error) {
      if (page > 1 || deadline - Date.now() < 750 || error.statusCode === 403 || error.statusCode === 429) throw error;
      json = JSON.parse(await requestText(url,Math.min(3000,deadline-Date.now()),{},'utf8',1,2_000_000,deadline));
    }
    const rows = json?.result?.data || [];
    pages.push(rows);
    filtered = filterSinaMarketNewsPages(pages,{limit});
    if (filtered.news.length >= limit || !rows.length) break;
  }
  filtered.news.diagnostics = filtered.diagnostics;
  return filtered.news;
}

function parseJin10FlashItems(script, limit = 10) {
  const match = String(script || '').match(/var\s+newest\s*=\s*(\[[\s\S]*?\])\s*;?\s*$/);
  if (!match) throw new Error('金十快讯返回格式异常');
  const rows = JSON.parse(match[1]);
  const marketPattern = /A股|沪指|深证|创业板|上证指数|大盘|两市|北向资金|主力资金|涨停|跌停|证监会|央行|财政部|降息|加息|关税|人民币/;
  return sortNewsNewestFirst((Array.isArray(rows) ? rows : []).map(row => {
    const data = row?.data || {};
    const remarks = Array.isArray(row?.remark) ? row.remark : [];
    const content = String(data.content || '').replace(/<[^>]+>/g, '').trim();
    const prefix = data.title && !content.startsWith(data.title) ? `${data.title} ` : '';
    const link = remarks.find(item => /^https?:\/\//i.test(item?.link || ''))?.link || data.source_link || '';
    const symbols = remarks.map(item => `${item.title || ''} ${item.symbol || ''}`).join(' ');
    return {
      title: cleanStockName(`${prefix}${content}`).slice(0, 160),
      link,
      summary: content.slice(0, 180),
      publishedAt: row?.time || '',
      source: '金十数据快讯',
      symbols
    };
  }).filter(item => item.title && marketPattern.test(`${item.title} ${item.summary} ${item.symbols}`))).slice(0, limit)
    .map(({ symbols, ...item }) => item);
}

async function fetchJin10MarketNews(limit = 10, deadline = Date.now() + 8000) {
  const script = await requestText('https://www.jin10.com/flash_newest.js',Math.max(1,deadline-Date.now()),
    {Referer:'https://www.jin10.com/'},'utf8',1,2_000_000,deadline);
  return parseJin10FlashItems(script, limit);
}

function classifyMarketNewsIssues(newsResult) {
  const issues = (newsResult?.errors || []).filter(Boolean);
  return newsResult?.news?.length
    ? { errors: [], warnings: issues.map(issue => `市场消息来源切换：${issue}`) }
    : { errors: issues, warnings: [] };
}

function updateNewsSourceCooldown(previous = {}, error = null, now = Date.now()) {
  if (!error) return {failures:0,statusCode:null,nextRetryAt:0,lastSuccessAt:now};
  const failures = Math.min(3,(Number(previous.failures) || 0) + 1);
  const statusCode = Number(error.statusCode) || null;
  const backoff = [60_000,120_000,300_000][failures - 1];
  return {failures,statusCode,nextRetryAt:now + Math.max(backoff,Number(error.retryAfterMs) || 0),
    lastFailureAt:now,lastError:String(error.message || error).slice(0,240)};
}

function newsSourceCanRun(state = {}, force = false, now = Date.now()) {
  if (!state.nextRetryAt || state.nextRetryAt <= now) return true;
  return Boolean(force && Number(state.statusCode) !== 429);
}

async function fetchMarketNews(force = false) {
  const deadline = Date.now() + 12_000;
  const maxAgeMs = 2 * 60 * 1000;
  const combinedKey = 'market-overview-live-news';
  const cached = force ? null : readTimedCache(marketNewsCache, combinedKey, maxAgeMs);
  if (cached) return { ...cached, cached: true };
  const diskCached = readDiskCache('market-news', 7 * 24 * 60 * 60 * 1000);
  if (!force && diskCached?.news?.length && Date.now() - Date.parse(diskCached.fetchedAt || '') < maxAgeMs) {
    return writeTimedCache(marketNewsCache,combinedKey,{...diskCached,cached:true});
  }
  const previous = marketNewsCache.get(combinedKey)?.value || diskCached;
  const sourceState = readDiskCache('market-news-source-state',7 * 24 * 60 * 60 * 1000) || {};
  const runSource = async (name,task) => {
    if (!newsSourceCanRun(sourceState[name],force)) return {skipped:true,error:new Error(`${name}仍在失败冷却期`)};
    try {
      const value = await task();
      sourceState[name] = updateNewsSourceCooldown(sourceState[name]);
      return {value};
    } catch (error) {
      sourceState[name] = updateNewsSourceCooldown(sourceState[name],error);
      return {error};
    }
  };
  const keyword = 'A股 大盘 板块 资金 今日 最新消息';
  const errors = [];
  const collected = [];
  const sources = [];
  const diagnostics = {};
  const addSource = (news, source) => {
    news = news.filter(isMarketWideNews);
    if (!news.length) return false;
    collected.push(...news);
    sources.push(source);
    return true;
  };
  const [jin10,sina] = await Promise.all([
    runSource('金十数据快讯',()=>fetchJin10MarketNews(12,deadline)),runSource('新浪财经滚动',()=>fetchSinaMarketNews(12,deadline))
  ]);
  if (jin10.value) {
    if (!addSource(jin10.value,'金十数据快讯')) errors.push('金十数据快讯搜索为空');
  } else errors.push(`金十数据快讯失败：${jin10.error?.message || '未知错误'}`);
  if (sina.value) {
    diagnostics.sina = sina.value.diagnostics || null;
    if (!addSource(sina.value,'新浪财经滚动')) errors.push(`新浪财经滚动资讯筛选为空${diagnostics.sina ? `（原始${diagnostics.sina.rawCount}，时间有效${diagnostics.sina.timeValidCount}，大盘匹配${diagnostics.sina.scopeMatchedCount}）` : ''}`);
  } else errors.push(`新浪财经滚动资讯失败：${sina.error?.message || '未知错误'}`);
  await writeDiskCache('market-news-source-state',sourceState);
  if (collected.length) {
    const seen = new Set();
    const news = sortNewsNewestFirst(collected).filter(item => {
      const key = `${item.title}|${item.link || ''}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, 12);
    const value = {news,source:sources.join(' + '),fetchedAt:new Date().toISOString(),stale:false,errors,diagnostics};
    writeTimedCache(marketNewsCache,combinedKey,value);
    await writeDiskCache('market-news',value);
    return value;
  }
  const fallback = await Promise.all([
    runSource('东方财富资讯',()=>fetchEastmoneyNews(keyword,'market-overview-news',maxAgeMs,force,deadline)),
    runSource('Bing新闻',()=>fetchBingNews(keyword,'market-overview-news-bing',maxAgeMs,force,deadline))
  ]);
  const fallbackNames = ['东方财富资讯','Bing新闻'];
  fallback.forEach((result,index) => {
    if (result.value) {
      if (!addSource(result.value,fallbackNames[index])) errors.push(`${fallbackNames[index]}搜索为空`);
    } else errors.push(`${fallbackNames[index]}失败：${result.error?.message || '未知错误'}`);
  });
  await writeDiskCache('market-news-source-state',sourceState);
  if (collected.length) {
    const seen = new Set();
    const news = sortNewsNewestFirst(collected).filter(item => {
      const key = `${item.title}|${item.link || ''}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0,12);
    const value = {news,source:sources.join(' + '),fetchedAt:new Date().toISOString(),stale:false,errors,diagnostics};
    writeTimedCache(marketNewsCache,combinedKey,value);
    await writeDiskCache('market-news',value);
    return value;
  }
  if (previous?.news?.length) return { ...previous, cached: true, stale: true, errors };
  throw new Error(errors.join('；') || '市场资讯接口未返回数据');
}

async function fetchLiveNews({ force = false, limit = 24 } = {}) {
  const safeLimit = Math.max(1, Math.min(48, Number(limit) || 24));
  const result = await fetchMarketNews(force);
  return {...result,news:(result.news || []).slice(0,safeLimit)};
}

function scoreConsolidationCandidate(item) {
  const change = Math.abs(Number(item?.changePct) || 0);
  const volumeRatio = finiteNumber(item?.snapshotVolumeRatio) ?? 1;
  const turnover = finiteNumber(item?.turnoverRate) ?? 4;
  const nearHigh = item?.high > 0 ? item.price / item.high : 0;
  const liquidity = Math.log10(Math.max(Number(item?.amount) || 0, 1)) * 3;
  const stability = Math.max(0, 2.5 - change) * 10;
  const quietVolume = Math.max(0, 1.5 - Math.abs(volumeRatio - .8)) * 8;
  const turnoverFit = turnover >= .5 && turnover <= 12 ? 8 : 0;
  return liquidity + stability + quietVolume + nearHigh * 10 + turnoverFit;
}

function selectFullMarketScreening(scored, screening, tradeDate, now = Date.now()) {
  const savedAt=Date.parse(screening?.generatedAt || '');
  if(!screening?.complete || !Array.isArray(screening.codes)
    || ![RECOMMENDATION_MODEL_VERSION,'2026-09-17-strategy-platform-v23'].includes(screening.modelVersion)
    || screening.tradeDate>tradeDate || !Number.isFinite(savedAt) || savedAt>now || now-savedAt>7*86400000) return [];
  const byCode=new Map((scored || []).map(item=>[item.code,item]));
  return [...new Set(screening.codes || [])].map(code=>byCode.get(code))
    .filter(item=>item && item.tradeDate===tradeDate && item.amount>=3e7 && item.price>0 && item.high>0);
}

function buildBackgroundWatchRecommendations(scored, screening, tradeDate, now = Date.now()) {
  const generatedAt = Date.parse(screening?.generatedAt || '');
  if (!Array.isArray(screening?.candidates)
    || ![RECOMMENDATION_MODEL_VERSION,'2026-09-17-strategy-platform-v23'].includes(screening.modelVersion)
    || screening.tradeDate > tradeDate || !Number.isFinite(generatedAt) || generatedAt > now || now - generatedAt > 7*86400000) return [];
  const byCode = new Map((scored || []).map(item => [item.code, item]));
  return screening.candidates.map(candidate => {
    const quote = byCode.get(candidate.code);
    if (!quote || !['strict','watch'].includes(candidate.status)) return null;
    const breakoutPrice = finiteNumber(candidate.previousHigh20 ?? candidate.high20);
    const ma30 = finiteNumber(candidate.ma30);
    if (!(breakoutPrice > 0) || !(ma30 > 0)) return null;
    const industry = resolveRecommendationIndustry(quote);
    if (industry === '行业待确认') return null;
    const signalScore = clampRecommendationScore(candidate.score);
    const item = {
      ...quote,
      industry,
      signal:candidate.stage || '观察候选',
      signalScore,
      score:signalScore,
      breakoutPrice,
      ma30,
      recommendationTier:'历史待筛',
      newsLabel:'消息中性',
      newsContext:{signal:'中性',available:false,summary:'后台全市场因子阶段尚未补齐个股消息，严格推荐前需重新核验。'},
      holdingPeriod:candidate.horizon || '周期待确认',
      analysisId:screening.analysisId,
      executionTiming:executionWindow(screening.generatedAt),
      fullMarketFactor:{rps20:candidate.rps20,rps60:candidate.rps60,rps120:candidate.rps120,rps250:candidate.rps250,scope:screening.complete ? 'full-market' : 'partial-market'},
      entryAssessment:{allowed:false,status:'等待实时资金、消息和公司风险确认',tone:'neutral',summary:'全市场历史因子已通过；严格推荐前仍需补齐实时资金、消息和未来半年公司风险。',evidence:['后台全市场历史任务']},
      reason:`后台${screening.complete ? '全市场' : '部分市场'}历史因子：${candidate.stage || '策略命中'}，RPS20 ${candidate.rps20 ?? '--'}；仅进入观察池。`,
      strategyDecision:{status:'watch',primaryStrategyId:candidate.primaryStrategyId,stage:candidate.stage,horizon:candidate.horizon,score:signalScore,matches:[]}
    };
    item.scoreCard = buildStrategyScoreCard(item, {snapshotId:screening.analysisId,tradeDate,observedAt:screening.generatedAt});
    item.analysisViewModel = buildAnalysisViewModel(item, {decision:item.strategyDecision,evaluations:[],view:'recommendation'});
    return item;
  }).filter(Boolean);
}

function selectMarketRecommendationCandidates({ rotationScreened = [], momentumScreened = [], breakoutScreened = [], consolidationScreened = [], reboundScreened = [], fullMarketScreened = [], shortReboundScreened = [] }, limit = 120) {
  const selectByIndustry = (source, sourceLimit, perIndustry) => {
    const output = [];
    const industryCounts = new Map();
    for (const item of source) {
      const group = recommendationIndustryGroupKey(item);
      if ((industryCounts.get(group) || 0) >= perIndustry) continue;
      industryCounts.set(group, (industryCounts.get(group) || 0) + 1);
      output.push(item);
      if (output.length >= sourceLimit) break;
    }
    return output;
  };
  const shortReserved = selectByIndustry(shortReboundScreened, Math.min(40, limit), 3);
  const normalLimit = Math.max(0, limit - new Set(shortReserved.map(item => item.code)).size);
  const queues = [
    rotationScreened, momentumScreened,
    selectByIndustry(breakoutScreened, 50, 3),
    selectByIndustry(consolidationScreened, 50, 3),
    selectByIndustry(reboundScreened, 120, 4),
    selectByIndustry(fullMarketScreened, 60, 3)
  ];
  const selected=[];
  for(let index=0;index<Math.max(...queues.map(queue=>queue.length));index++) {
    queues.forEach((queue, source) => { if(queue[index]) selected.push({item:queue[index], source}); });
  }
  const remaining = [];
  const candidatesByCode = new Map();
  const priorityCodes = new Set([...rotationScreened, ...momentumScreened].map(item => item.code));
  const priorityCandidates = [];
  for (const {item, source} of selected) {
    const existing = candidatesByCode.get(item.code);
    if (existing) {
      existing.sources.add(source);
      continue;
    }
    const group = recommendationIndustryGroupKey(item);
    const candidate = {item:{ ...item, recommendationGroup: group }, sources:new Set([source])};
    candidatesByCode.set(item.code, candidate);
    if (priorityCodes.has(item.code)) {
      priorityCandidates.push(candidate.item);
      continue;
    }
    remaining.push(candidate);
  }
  // Preserve priority candidates, then balance industry exposure and screening sources.
  const priorityCounts = new Map();
  const candidates = [];
  for (const item of priorityCandidates) {
    const group = recommendationIndustryGroupKey(item);
    if (candidates.length < Math.ceil(normalLimit*.5) && (priorityCounts.get(group) || 0) < Math.max(1,Math.ceil(normalLimit/12))) {
      candidates.push(item); priorityCounts.set(group,(priorityCounts.get(group) || 0)+1);
    } else remaining.push({item,sources:new Set([0,1])});
  }
  const industryCounts = new Map();
  const sourceCounts = new Map();
  const sourceUse = candidate => Math.min(...[...candidate.sources].map(source => sourceCounts.get(source) || 0));
  candidates.forEach(item => industryCounts.set(item.recommendationGroup, (industryCounts.get(item.recommendationGroup) || 0) + 1));
  while (candidates.length < normalLimit && remaining.length) {
    let bestIndex = 0;
    for (let index = 1; index < remaining.length; index++) {
      const current = remaining[index], best = remaining[bestIndex];
      const industryDifference = (industryCounts.get(current.item.recommendationGroup) || 0) - (industryCounts.get(best.item.recommendationGroup) || 0);
      const sourceDifference = sourceUse(current) - sourceUse(best);
      if (industryDifference < 0 || industryDifference === 0 && sourceDifference < 0) bestIndex = index;
    }
    const {item, sources} = remaining.splice(bestIndex, 1)[0];
    const source = [...sources].sort((a, b) => (sourceCounts.get(a) || 0) - (sourceCounts.get(b) || 0))[0];
    candidates.push(item);
    industryCounts.set(item.recommendationGroup, (industryCounts.get(item.recommendationGroup) || 0) + 1);
    sourceCounts.set(source, (sourceCounts.get(source) || 0) + 1);
  }
  const codes = new Set(candidates.map(item => item.code));
  for (const item of shortReserved) {
    if (codes.has(item.code)) continue;
    candidates.push({...item,recommendationGroup:recommendationIndustryGroupKey(item),shortReboundReserved:true});
    codes.add(item.code);
  }
  for (const candidate of remaining) {
    if (candidates.length >= limit) break;
    if (codes.has(candidate.item.code)) continue;
    candidates.push(candidate.item);
    codes.add(candidate.item.code);
  }
  return candidates.slice(0, limit);
}

function finalizeMomentumRecommendations(items, limit = undefined, perSector = undefined, options = {}) {
  const strategyGate = options?.strategyGate || null;
  const observationPhase = options?.observationPhase || null;
  const includeBse = Boolean(options?.includeBse);
  if (strategyGate && strategyGate.allowMomentumNewEntry === false) {
    return [];
  }
  const effectiveLimit = limit !== undefined && limit !== null ? Number(limit) : (strategyGate ? (strategyGate.momentumQuota ?? 12) : Infinity);
  const effectivePerSector = perSector !== undefined && perSector !== null ? Number(perSector) : (strategyGate ? (strategyGate.momentumPerSector ?? 3) : Infinity);
  if (effectiveLimit <= 0 || effectivePerSector <= 0) return [];

  const isPostClose = observationPhase?.phase === 'closed';
  const tierRank = tier => (tier === 'leader' ? 3 : tier === 'core' ? 2 : tier === 'follower' ? 1 : 0);
  const sectorInflowOf = item => {
    const prof = item?.momentumDecision?.profile || (item?.rotationProfiles || [])[0] || null;
    if (prof && prof.capitalEstimated === false && !prof.capitalStale) {
      return finiteNumber(prof.mainNetInflow);
    }
    return null;
  };

  const sectorCounts = new Map();
  const selectedCodes = new Set();
  const selected = [];
  const candidates = (items || []).filter(item => item.momentumDecision?.passed && !recommendationContextBlocked(item))
    .filter(item => includeBse || !/^(?:92\d{4}|8\d{5}|43\d{4})$/.test(String(item?.code || '').slice(-6)))
    .filter(item => !analyzeCapitalWindows(item.fundFlowPeriod, item.analysis?.tradeDate).weakening
      && !['破位','结构偏弱','资金未确认','资金时效待确认'].includes(item.entryAssessment?.status))
    .filter(item => {
      if (strategyGate?.requireSectorInflow === false) return true;
      const inflow = sectorInflowOf(item);
      return inflow === null || inflow > 0;
    })
    .filter(item => Number.isFinite(Number(item.signalScore)) && Number(item.signalScore) >= 60)
    .sort((a, b) => Number(Boolean(a.entryAssessment?.contextRisks?.length)) - Number(Boolean(b.entryAssessment?.contextRisks?.length))
      || Number(Boolean(a.momentumDecision?.noChase)) - Number(Boolean(b.momentumDecision?.noChase))
      || tierRank(b.moduleLeaderProfile?.tier) - tierRank(a.moduleLeaderProfile?.tier)
      || (sectorInflowOf(b) ?? 0) - (sectorInflowOf(a) ?? 0)
      || Number(Boolean(b.momentumDecision?.firstPullback)) - Number(Boolean(a.momentumDecision?.firstPullback))
      || Number(b.signalScore || 0) - Number(a.signalScore || 0)
      || Number(b.momentumDecision?.score || 0) - Number(a.momentumDecision?.score || 0));
  for (const item of candidates) {
    const code = String(item?.code || '');
    if (!code || selectedCodes.has(code)) continue;
    const sector = item.momentumDecision.profile?.name || '板块待确认';
    if ((sectorCounts.get(sector) || 0) >= effectivePerSector) continue;
    sectorCounts.set(sector, (sectorCounts.get(sector) || 0) + 1);
    const defaultGroup = isPostClose
      ? '盘后分歧低吸观察'
      : (item.momentumDecision.group || (item.momentumDecision.firstPullback && !item.momentumDecision.noChase ? '回踩待触发' : '强势观察'));
    const defaultTriggerState = isPostClose
      ? 'post-close-pullback-watch'
      : (item.momentumDecision.triggerState || 'watch');
    const baseStatus = item.entryAssessment?.contextRisks?.length
      ? '强势追踪，环境受限'
      : isPostClose
        ? '盘后强势·次日分歧低吸观察'
        : item.momentumDecision.entryAssessment.status;
    selected.push({
      ...item,
      signal:'强势追踪',
      momentumGroup: defaultGroup,
      momentumTriggerState: defaultTriggerState,
      recommendationTier:'强势追踪',
      signalScore:Number(item.signalScore || 0),
      score:Number(item.signalScore || 0),
      entryAssessment:{
        ...item.momentumDecision.entryAssessment,
        allowed:false,
        setupType: isPostClose ? '次日分歧回踩观察' : (item.momentumDecision.firstPullback ? '首次回踩' : '强势观察'),
        contextRisks:item.entryAssessment?.contextRisks || [],
        status: baseStatus,
        summary:[
          isPostClose ? '收盘入选强势列表，次日严禁集合竞价或早盘直接追高，仅等待分歧回踩均线承接。' : '',
          item.momentumDecision.entryAssessment.summary,
          item.entryAssessment?.summary
        ].filter(Boolean).join(' '),
        evidence:[...new Set([...(item.momentumDecision.entryAssessment.evidence || []),...(item.entryAssessment?.evidence || [])])]
      },
      reason:`强势追踪：${item.momentumDecision.entryAssessment.summary}${item.reason ? ` 原稳健分析：${item.reason}` : ''}`
    });
    selectedCodes.add(code);
    if (selected.length >= effectiveLimit) break;
  }
  return selected;
}

async function buildMarketRecommendations(marketQuotes, force = false, outcomeProfile = null, marketContext = null, onProgress = () => {}) {
  const observedAt = Date.now();
  const recommendationTradeDate = (marketQuotes || []).map(item=>item.tradeDate).filter(Boolean).sort().at(-1) || '';
  const sourceObservedAt = latestQuoteObservedAt(marketQuotes);
  const observationPhase = marketContext?.observationPhase || resolveObservationPhase(recommendationTradeDate, observedAt, {sourceObservedAt});
  const snapshotId = marketContext?.snapshotId || marketSnapshotId({tradeDate:recommendationTradeDate, observedAt,
    universe:marketQuotes?.length, source:'tencent-market', contentSignature:marketQuoteContentSignature(marketQuotes)});
  let policyBenchmarkHistories = marketContext?.policyBenchmarkHistories || null;
  if (!policyBenchmarkHistories) {
    try { policyBenchmarkHistories = await fetchPolicyBenchmarkIndexHistories(force); } catch { policyBenchmarkHistories = getCachedPolicyBenchmarkHistories(); }
  }
  const marketAssessmentContext = {
    breadth: (marketQuotes || []).reduce((counts, item) => {
      if (item.changePct > 0) counts.up++;
      else if (item.changePct < 0) counts.down++;
      else counts.flat++;
      if (item.changePct >= 5) counts.up5++;
      if (item.changePct <= -5) counts.down5++;
      return counts;
    }, { up: 0, down: 0, flat: 0, up5: 0, down5: 0 }),
    indices: marketContext?.indices || [],
    overseas: marketContext?.overseas || null,
    marketNewsContext: marketContext?.marketNewsContext || null,
    sectors: marketContext?.sectors || [],
    marketRegime:marketContext?.marketRegime || null,
    marketCapitalFlow: marketContext?.marketCapitalFlow || null,
    marketSentiment: marketContext?.marketSentiment || null,
    policyBenchmarkHistories,
    observationPhase,
    snapshotId
  };
  let directory = [];
  try {
    directory = await fetchStockDirectory();
  } catch {}
  const cachedDirectory = readDiskCache('stock-directory') || [];
  const directoryByCode = new Map();
  [...cachedDirectory, ...directory].forEach(item => {
    const current = directoryByCode.get(item.code) || {};
    const industry = cleanStockName(item.industry) || cleanStockName(current.industry);
    directoryByCode.set(item.code, { ...current, ...item, industry });
  });
  const scored = (marketQuotes || []).map(item => {
    const industry = resolveRecommendationIndustry(item, directoryByCode);
    const nearHigh = item.high > 0 ? item.price / item.high : 0;
    const turnoverFit = item.turnoverRate >= .5 && item.turnoverRate <= 12 ? 8 : 0;
    const preliminaryAnomaly = detectStockAbnormalMovement(item, {
      history: readLocalRecentHistoryBars(item.code, 36),
      benchmarkHistories: policyBenchmarkHistories,
      indices: marketAssessmentContext.indices
    });
    const rotationProfiles = resolveStockRotationProfiles({ ...item, industry }, marketAssessmentContext.sectors);
    const moduleLeaderProfile = evaluateStockModuleAndLeader({ ...item, industry, rotationProfiles }, marketAssessmentContext.sectors);
    const leaderBoost = moduleLeaderProfile.tier === 'leader' ? 7 : moduleLeaderProfile.tier === 'core' ? 3 : moduleLeaderProfile.tier === 'laggard' ? -4 : 0;
    const anomalyBoost = !preliminaryAnomaly.hardBearishAnomaly && preliminaryAnomaly.tapeSignals?.some(s => s.code === 'main-capital-grab')
      ? 4 : preliminaryAnomaly.hardBearishAnomaly ? -10 : 0;
    const preliminaryScore = nearHigh * 40 + Math.max(0, Math.min(10, (item.changePct || 0) + 1)) * 4
      + Math.log10(Math.max(item.amount || 0, 1)) * 2 + turnoverFit + leaderBoost + anomalyBoost;
    const dayRange = item.high > item.low ? (item.price - item.low) / (item.high - item.low) : .5;
    const reboundPreliminaryScore = Math.log10(Math.max(item.amount || 0, 1)) * 3 + turnoverFit
      + Math.max(0, Math.min(1, dayRange)) * 12
      + ((item.changePct || 0) >= -.5 && (item.changePct || 0) <= 6 ? 16 : (item.changePct || 0) > 6 ? 10 : 6);
    const scoredItem = { ...item, industry, preliminaryScore, reboundPreliminaryScore, consolidationPreliminaryScore: scoreConsolidationCandidate(item), abnormalMovement: preliminaryAnomaly, moduleLeaderProfile };
    return { ...scoredItem, rotationProfiles, momentumDecision:momentumRecommendationDecision({ ...scoredItem, rotationProfiles }) };
  }).filter(item => !/ST|退/.test(item.name) && item.price > 0 && item.high > 0);
  const factorContext = buildRecommendationFactorContext(scored);
  factorContext.capitalFlow = marketAssessmentContext.marketCapitalFlow
    || computeMarketCapitalFlow(marketAssessmentContext.sectors, marketQuotes, marketAssessmentContext.indices);
  factorContext.sentiment = marketAssessmentContext.marketSentiment
    || buildMarketSentiment({
      breadth: marketAssessmentContext.breadth,
      limits: marketContext?.limits,
      limitUpSentiment: marketAssessmentContext.marketRegime?.limitUpSentiment,
      marketCapitalFlow: factorContext.capitalFlow,
      indices: marketAssessmentContext.indices
    });
  marketAssessmentContext.marketCapitalFlow ||= factorContext.capitalFlow;
  marketAssessmentContext.marketSentiment ||= factorContext.sentiment;
  if (!marketAssessmentContext.sectors.length) {
    marketAssessmentContext.sectors = [...factorContext.sectorProfiles.values()].map(item => ({
      name:item.name,
      changePct:item.averageChangePct,
      upRatio:item.upRatio,
      rotationScore:item.score,
      rotationState:item.rotationState,
      capitalEstimated:true
    }));
  }
  const breakoutScreened = scored.filter(item => item.amount >= 5e7
    && item.changePct >= -1 && item.changePct < 9.5 && item.price / item.high >= .96)
    .sort((a, b) => b.preliminaryScore - a.preliminaryScore);
  const reboundScreened = scored.filter(item => item.amount >= 3e7 && item.changePct >= -5 && item.changePct < 9.5
    && (item.turnoverRate == null || item.turnoverRate <= 20) && item.price / item.high >= .9)
    .sort((a, b) => b.reboundPreliminaryScore - a.reboundPreliminaryScore);
  const consolidationScreened = scored.filter(item => item.amount >= 3e7 && Math.abs(item.changePct || 0) <= 2.5
    && (item.snapshotVolumeRatio == null || item.snapshotVolumeRatio >= .45 && item.snapshotVolumeRatio <= 1.4)
    && (item.turnoverRate == null || item.turnoverRate >= .5 && item.turnoverRate <= 12)
    && item.price / item.high >= .94)
    .sort((a, b) => b.consolidationPreliminaryScore - a.consolidationPreliminaryScore);
  const rotationScreened = selectRotationPriorityCandidates(scored, marketAssessmentContext.sectors, {limit:48, perSector:4, sectorLimit:12});
  const momentumScreened = scored.filter(item => item.momentumDecision?.passed)
    .sort((a, b) => Number(b.momentumDecision.score) - Number(a.momentumDecision.score)).slice(0, 30);
  const t1BreadthUp = Number(marketAssessmentContext.breadth?.up || 0);
  const t1BreadthDown = Number(marketAssessmentContext.breadth?.down || 0);
  const t1BreadthTotal = t1BreadthUp + t1BreadthDown;
  const shortT1MarketStats = t1BreadthTotal > 0 ? {
    upRatio: t1BreadthUp / t1BreadthTotal,
    limitUpRatio: marketQuotes?.length ? Number(marketContext?.limits?.limitUpCount || 0) / marketQuotes.length : 0,
    limitDownRatio: marketQuotes?.length ? Number(marketContext?.limits?.limitDownCount || 0) / marketQuotes.length : 0,
    avgRet: marketQuotes?.length ? marketQuotes.reduce((s, q) => s + (finiteNumber(q.changePct) || 0), 0) / marketQuotes.length / 100 : 0
  } : null;
  const shortT1Regime = classifyShortT1Regime(shortT1MarketStats || {});
  const shortReboundScreened = scored.filter(item => item.amount >= 3e7 && item.changePct >= -6 && item.changePct < 8
    && (item.turnoverRate == null || item.turnoverRate <= 20)
    && (item.snapshotVolumeRatio == null || item.snapshotVolumeRatio <= 4))
    .sort((a,b) => b.reboundPreliminaryScore - a.reboundPreliminaryScore).slice(0, 160);
  const tradeDate=recommendationTradeDate;
  const fullMarketScreening=readDiskCache('full-market-screening',365*86400000);
  const activePlans = (await readJsonWithBackup(path.join(dataRootPath(),'data','recommendation-plans.json'),{active:{}})).value.active || {};
  const plannedCodes = new Set(Object.values(activePlans).filter(row=>row.setup === 'first-pullback'
    && ['armed','allowed'].includes(row.state) && row.entryExpiryDate >= recommendationTradeDate).map(row=>row.code));
  const fullMarketScreened=selectFullMarketScreening(scored,fullMarketScreening,tradeDate);
  const candidates = selectMarketRecommendationCandidates({ rotationScreened, momentumScreened, breakoutScreened, consolidationScreened, reboundScreened, fullMarketScreened, shortReboundScreened }, 160);
  for (const item of scored.filter(row=>plannedCodes.has(row.code))) {
    if (!candidates.some(row=>row.code === item.code)) candidates.unshift(item);
  }
  candidates.splice(160);
  const regularCodes = new Set(candidates.map(q=>q.code));
  const competition = dragonCompetition(recommendationTradeDate,observedAt);
  const dragonWatch = [];
  const extraSealed = marketQuotes.filter(q=>!regularCodes.has(q.code) && dragonSealCandidate(q,recommendationTradeDate))
    .sort((a,b)=>(competition?.paths.get(b.code)||0)-(competition?.paths.get(a.code)||0) || (b.amount || 0)-(a.amount || 0)).slice(0,24);
  const currentFundsPromise = settleWithConcurrency(Array.from({length:Math.ceil(candidates.length / 80)}, (_, index) =>
    candidates.slice(index * 80, (index + 1) * 80).map(item => item.code)), 2, fetchQuoteRows);
  onProgress({ stage:'history', message:`正在分析 ${candidates.length} 只候选的走势与量能` });
  const analyzed = [];
  const historyErrors = [];
  const historyResults = await settleWithConcurrency([...candidates,...extraSealed], 8, async quote => {
      let history = readTimedCache(marketHistoryCache, quote.code, 10 * 60 * 1000);
      if (!history) {
        try {
          history = await fetchTencentHistory(quote.code, 320);
        } catch (tencentError) {
          history = await fetchSinaHistory(quote.code, 320);
        }
        if (history.length >= 60) writeTimedCache(marketHistoryCache, quote.code, history);
      }
      history = mergeQuoteIntoHistory(history, quote);
      const dragonCore = assessDragonCore(history,quote);
      if (dragonCore.state==='matched' && quote.tradeDate===recommendationTradeDate) {
        attachDragonEvidence(dragonCore,quote.code,competition);
        dragonWatch.push({...quote,dragonCore,signal:'主升龙观察',reason:dragonCore.reason,entryPermission:'shadow-only'});
      }
      if (!regularCodes.has(quote.code)) return null;
      if (history.length < 60) return null;
      const analysis = {
        ...analyzeHistory(history, {observationPhase}),
        latestTradeDate: history.at(-1)?.date || '',
        latestPrice: history.at(-1)?.close || null
      };
      const item = { ...quote, analysis, dragonCore };
      item.abnormalMovement = detectStockAbnormalMovement(item, {
        history,
        benchmarkHistories: policyBenchmarkHistories,
        indices: marketAssessmentContext.indices
      });
      item.momentumDecision = momentumRecommendationDecision(item);
      item.shortRebound = evaluateShortRebound({bars:history, quote:item, analysis, observationPhase,
        marketStats:shortT1MarketStats,
        observedAt:item.quoteObservedAt || item.fetchedAt || new Date().toISOString()});
      item.shortT1Alpha = item.shortRebound?.t1Alpha || null;
      const expectedFundDates = history.filter(row => observationPhase.phase !== 'intraday' || row.date < analysis.tradeDate)
        .map(row => row.date).slice(-10);
      return { ...item, recentBars: history.slice(-10), policyHistoryBars: history.slice(-36), expectedFundDates, shortT1HistoryBars: history.slice(-125), estimatedFundFlow: estimateFundFlowFromHistory(history, 10), reboundQuality: assessReboundQuality(item), breakoutQuality: assessBreakoutQuality(item) };
  });
  historyResults.forEach(result => {
    if (result.status === 'fulfilled' && result.value) analyzed.push(result.value);
    else if (result.status === 'rejected') historyErrors.push(result.reason?.message || String(result.reason));
  });
  factorContext.relativeReturns = analyzed.map(item => item.analysis?.return60).filter(value => finiteNumber(value) !== null);
  const breakoutQualifying = analyzed
    .filter(item => (item.analysis.distanceToBreakout >= -2.5 && item.analysis.distanceToBreakout <= 5 && item.analysis.rsi14 < 80
      && item.price >= item.analysis.ma30 * .98) || item.analysis.accumulationSetup?.passed
      || item.analysis.consolidationBreakout?.isConsolidating)
    .sort((a, b) => (b.analysis.consolidationBreakout?.technicalScore || 0) - (a.analysis.consolidationBreakout?.technicalScore || 0)
      || Number(b.analysis.accumulationSetup?.passed) - Number(a.analysis.accumulationSetup?.passed)
      || b.analysis.score - a.analysis.score);
  const bottomWaiting = analyzed.filter(item => item.analysis.reboundSignal === '底部待反弹' && item.reboundQuality.passed)
    .sort((a, b) => b.analysis.reboundScore + b.reboundQuality.score * .35 - (a.analysis.reboundScore + a.reboundQuality.score * .35));
  const rebounded = analyzed.filter(item => item.analysis.reboundSignal === '已反弹' && item.reboundQuality.passed)
    .sort((a, b) => b.analysis.reboundScore + b.reboundQuality.score * .35 - (a.analysis.reboundScore + a.reboundQuality.score * .35));
  const selectedCodes = new Set();
  const ranked = [];
  const appendSignal = (items, signal) => items.forEach(item => {
    if (selectedCodes.has(item.code)) return;
    selectedCodes.add(item.code);
    const breakoutStatus = item.analysis.consolidationBreakout?.isConsolidating
      ? item.analysis.consolidationBreakout.status : signal;
    ranked.push({ ...item, signal: signal === '待突破' ? breakoutStatus : signal,
      shortReboundOnly:signal === '短线修复观察',
      quality: signal === '待突破' ? item.breakoutQuality : item.reboundQuality });
  });
  appendSignal(breakoutQualifying, '待突破');
  appendSignal(rebounded, '已反弹');
  appendSignal(bottomWaiting, '底部待反弹');
  const momentumQualifying = analyzed.filter(item => item.momentumDecision?.passed)
    .sort((a, b) => Number(b.momentumDecision.score) - Number(a.momentumDecision.score));
  appendSignal(momentumQualifying, '强势追踪');
  appendSignal(analyzed.filter(item=>plannedCodes.has(item.code)), '强势追踪');
  appendSignal(analyzed.filter(item => item.shortRebound?.matched)
    .sort((a,b) => Number(b.shortRebound.score) - Number(a.shortRebound.score)), '短线修复观察');
  const currentFundResults = await currentFundsPromise;
  const currentFunds = new Map(currentFundResults.filter(result => result.status === 'fulfilled').flatMap(result => result.value)
    .map(row => [row.f12, { ...normalizeEastmoneyFundFlow(row),
      source:'东方财富批量主力资金', fetchedAt:new Date().toISOString(), estimated:false }]));
  onProgress({ stage:'factors', message:`正在核验 ${ranked.length} 只候选的资金、消息与财务` });
  const recommendationResults = await settleWithConcurrency(ranked, 6, async item => {
    const [fundFlowResult, newsResult, financialResult] = await Promise.allSettled([
      fetchDailyFundFlowHistory(item.code, 10, force, item.expectedFundDates),
      fetchStockNews({ code: item.code, name: item.name, force }),
      fetchStockFinancials({ code: item.code, force: false })
    ]);
    const historicalFlow = fundFlowResult.status === 'fulfilled' ? fundFlowResult.value : {
      ...item.estimatedFundFlow,
      fallbackReason: fundFlowResult.reason?.message || String(fundFlowResult.reason || '阶段资金接口不可用')
    };
    const fundFlowPeriod = mergeFundFlowSnapshot(historicalFlow, currentFunds.get(item.code) || null, item.analysis.tradeDate);
    const capitalAnalysis = applyIndividualCapitalAssessment(item.analysis, fundFlowPeriod);
    const breakoutPotential = capitalAnalysis.breakoutPotential;
    const momentumSignal = item.signal === '强势追踪';
    const shortReboundSignal = Boolean(item.shortReboundOnly && item.shortRebound?.matched);
    const breakoutSignal = !momentumSignal && !shortReboundSignal && !['已反弹', '底部待反弹'].includes(item.signal);
    let signal = shortReboundSignal ? `短线${item.shortRebound.type}`
      : breakoutSignal && breakoutPotential.isConsolidating ? breakoutPotential.status : item.signal;
    item = { ...item, fundFlowPeriod, breakoutPotential, signal };
    const windowStart = breakoutSignal
      ? new Date(Date.now() - 21 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
      : item.analysis.bottomDate;
    const newsContext = newsResult.status === 'fulfilled'
      ? summarizeNews(newsResult.value.news, windowStart, { subject: item.name, code: item.code, lifecycleKey:`stock:${item.code}`, ...newsResult.value })
      : summarizeNews([], windowStart);
    const contextualAnalysis = applyEntryContextAssessment(capitalAnalysis, {
      newsContext, marketNewsContext: marketAssessmentContext.marketNewsContext,
      marketOverview: marketAssessmentContext, subject: item
    });
    const entryAnalysis = applyOutcomeFeedbackAssessment(contextualAnalysis, outcomeProfile, signal);
    const entryAssessment = entryAnalysis.entryAssessment;
    if (!momentumSignal && !shortReboundSignal && entryAssessment?.setupType === 'bottom-accumulation') signal = '底部吸筹';
    else if (!momentumSignal && !shortReboundSignal && entryAssessment?.setupType === 'sideways-washout') signal = '震荡洗盘';
    item = { ...item, signal };
    const financialAnalysis = financialResult.status === 'fulfilled' ? financialResult.value.analysis : null;
    const fundamentalProfile = evaluateFundamentals({
      financialAnalysis,
      quote: item,
      industry: item.industry || item.sector || '',
      name: item.name || '',
      riskProfile: item.riskProfile || null
    });
    let verdict = entryAnalysis.verdict;
    if (newsContext.signal === '偏谨慎' && verdict === '可关注') verdict = '等待确认';
    const distance = item.analysis.distanceToBreakout;
    const ma30Position = item.price >= item.analysis.ma30 ? '站上' : '接近';
    const technicalReason = breakoutSignal
      ? item.analysis.consolidationBreakout?.isConsolidating
        ? item.analysis.consolidationBreakout.summary
        : item.analysis.accumulationSetup?.passed
        ? item.analysis.accumulationSetup.summary
        : `${item.analysis.maAlignment}，现价${ma30Position}MA30（${item.analysis.ma30.toFixed(2)}元）；距20日突破位${distance >= 0 ? '约' + distance.toFixed(2) + '%' : '已突破约' + Math.abs(distance).toFixed(2) + '%'}；近5日量比${item.analysis.volumeRatio == null ? '待核验' : item.analysis.volumeRatio.toFixed(2)}`
      : shortReboundSignal ? item.shortRebound.summary
      : momentumSignal ? item.momentumDecision?.entryAssessment?.summary || '板块强势扩散，等待回踩确认'
        : `${item.analysis.reboundReason}；${item.analysis.trendContinuation?.summary || ''}`;
    const newsAssessment = assessRecommendationNewsConfirmation(item, newsContext);
    const newsLabel = newsAssessment.label;
    const abnormalMovement = detectStockAbnormalMovement(item, {
      history: item.policyHistoryBars || item.recentBars,
      fundFlowPeriod,
      benchmarkHistories: policyBenchmarkHistories,
      indices: marketAssessmentContext.indices
    });
    const moduleLeaderProfile = evaluateStockModuleAndLeader(item, marketAssessmentContext.sectors);
    const shortT1Alpha = item.shortT1HistoryBars?.length >= 61
      ? evaluateShortT1Alpha({
        bars: item.shortT1HistoryBars,
        code: item.code,
        quote: item,
        marketStats: shortT1MarketStats,
        fundFlow: fundFlowPeriod?.current ? { ...fundFlowPeriod.current, estimated: Boolean(fundFlowPeriod.estimated || fundFlowPeriod.current.estimated) } : null,
        news: newsContext?.signal ? { signal: newsContext.signal, sentiment: newsContext.signal } : null
      })
      : (item.shortT1Alpha || item.shortRebound?.t1Alpha || null);
    const multiHorizon = item.shortT1HistoryBars?.length >= 61
      ? evaluateAllHorizons({
        bars: item.shortT1HistoryBars,
        code: item.code,
        quote: item,
        marketStats: shortT1MarketStats,
        fundFlow: fundFlowPeriod?.current ? { ...fundFlowPeriod.current, estimated: Boolean(fundFlowPeriod.estimated || fundFlowPeriod.current.estimated) } : null,
        news: newsContext?.signal ? { signal: newsContext.signal, sentiment: newsContext.signal } : null
      })
      : null;
    const unifiedCycle = readLatestCycleSignalsForUnified();
    const unifiedStrategy = evaluateUnifiedStrategy({
      code: item.code,
      name: item.name,
      quote: item,
      bars: item.shortT1HistoryBars,
      marketStats: shortT1MarketStats,
      cycleMatch: unifiedCycle.signalDate ? (unifiedCycle.byCode.get(String(item.code || '').slice(-6)) || {}) : null,
      multiHorizon,
      shortRebound: item.shortRebound,
      strategyEvaluations: item.strategyEvaluations,
      composite: item.composite,
      abnormalMovement,
      moduleLeaderProfile,
      fundFlow: fundFlowPeriod?.current ? { ...fundFlowPeriod.current, estimated: Boolean(fundFlowPeriod.estimated || fundFlowPeriod.current.estimated) } : null,
      news: newsContext?.signal ? { signal: newsContext.signal, sentiment: newsContext.signal } : null,
      riskProfile: item.riskProfile,
      fundamental: fundamentalProfile,
      financialAnalysis
    });
    item = { ...item, abnormalMovement, moduleLeaderProfile, shortT1Alpha, multiHorizon, fundamentalProfile, unifiedStrategy };
    const factorAnalysis = evaluateRecommendationFactors(item, factorContext, newsContext, financialAnalysis);
    const canslim = buildCanslimFromFactors(factorAnalysis);
    const sectorDescription = factorAnalysis.sectorProfile
      ? `${factorAnalysis.sectorProfile.name}${factorAnalysis.sectorProfile.label}（板块评分${factorAnalysis.sectorProfile.score}${moduleLeaderProfile.available ? ` · ${moduleLeaderProfile.role}` : ''}）` : '板块强度未确认';
    const capitalDescription = `${fundFlowPeriod?.available ? fundFlowPeriodEvidence(fundFlowPeriod) : '阶段主力资金暂未取得，不据此加分'}；${analyzeCapitalWindows(fundFlowPeriod, item.analysis.tradeDate).summary}`;
    const structureReason = entryAssessment?.structureSummary ? `；形态评估：${entryAssessment.structureSummary}` : '';
    const anomalyReason = abnormalMovement.active ? `；政策异动：${abnormalMovement.summary}` : '';
    const fundamentalReason = fundamentalProfile?.available ? `；${fundamentalProfile.summary}` : '';
    const marketMacroNote = marketAssessmentContext.marketSentiment?.available
      ? `；市场情绪${marketAssessmentContext.marketSentiment.cycle}${marketAssessmentContext.marketCapitalFlow?.available ? `·${marketAssessmentContext.marketCapitalFlow.state}` : ''}`
      : '';
    let reason = `${item.signal}；${technicalReason}；${capitalDescription}；${sectorDescription}${anomalyReason}${fundamentalReason}${marketMacroNote}；${newsContext.signal === '偏积极' ? newsAssessment.confirmed ? '正向消息已获技术与阶段资金确认' : '存在正向消息但阶段资金未确认，不据此加分' : newsContext.signal === '偏谨慎' ? '存在近期风险消息，信号降级等待确认' : '消息面时效加权后中性'}（最新${newsContext.latestPublishedAt ? formatNewsTime(newsContext.latestPublishedAt) : '未取得'}，${newsContext.freshness}）；综合入场：${entryAssessment?.status || '数据待补充'}，${entryAssessment?.summary || '关键数据不足'}${structureReason}。`;
    const setupAdjustment = item.analysis.accumulationSetup?.passed ? 10 : 0;
    const technicalBreakout = item.analysis.consolidationBreakout;
    const horizontalAdjustment = !technicalBreakout?.isConsolidating ? 0
      : technicalBreakout.status === '突破确认' ? 12
        : technicalBreakout.status === '接近突破' ? 11
          : technicalBreakout.status === '突破蓄势' ? 10
            : technicalBreakout.status === '结构偏弱' ? -15 : 2;
    const reboundOverstretchAdjustment = !breakoutSignal && !momentumSignal && signal === '已反弹'
      && Number(item.analysis?.reboundFromBottom || 0) > 25 ? -10 : 0;
    const breadthTotal = Number(marketAssessmentContext.breadth?.up || 0) + Number(marketAssessmentContext.breadth?.down || 0);
    const breadthUpRatio = breadthTotal > 0 ? Number(marketAssessmentContext.breadth.up) / breadthTotal : .5;
    const limitNukeWarning = marketAssessmentContext.marketRegime?.limitUpSentiment?.state === '退潮核按钮预警';
    const sentimentCycle = marketAssessmentContext.marketSentiment?.cycle || '';
    const capitalOutflowPress = ['主力明显净流出', '主力恐慌性流出'].includes(marketAssessmentContext.marketCapitalFlow?.state);
    const sentimentAdjustment = (limitNukeWarning || breadthUpRatio < .45 || ['冰点恐慌期', '分化退潮期'].includes(sentimentCycle) || capitalOutflowPress)
      ? (Number(item.changePct || 0) >= 3.5 ? -8 : moduleLeaderProfile.tier === 'laggard' ? -6 : ['底部吸筹','震荡洗盘','突破蓄势'].includes(signal) || moduleLeaderProfile.tier === 'leader' ? 3 : 0)
      : (breadthUpRatio > .72 || sentimentCycle === '高潮亢奋期') && chinaClockParts(observedAt).hour >= 13 && Number(item.changePct || 0) >= 4 && moduleLeaderProfile.tier !== 'leader' ? -6 : 0;
    const leaderScoreAdj = Math.max(-6, Math.min(6, moduleLeaderProfile.scoreAdjustment || 0));
    const anomalyScoreAdj = Math.max(-14, Math.min(5, abnormalMovement.scoreAdjustment || 0));
    const rawSignalScore = Math.max(0, Math.min(100, (breakoutSignal || momentumSignal ? item.analysis.score : item.analysis.reboundScore)
      + setupAdjustment + horizontalAdjustment + reboundOverstretchAdjustment + sentimentAdjustment + leaderScoreAdj + anomalyScoreAdj));
    const qualityScore = finiteNumber(item.quality?.score);
    const factorScore = factorAnalysis.score ?? rawSignalScore;
    const baseSignalScore = weightedRecommendationScore(rawSignalScore, qualityScore, factorScore);
    const outcomeResult = calibrateRecommendationWithOutcomes({ signal, signalScore: baseSignalScore, technicalScore: item.analysis.score }, outcomeProfile);
    const strategyRiskAdjustment = outcomeProfile?.calibrationEligible && outcomeProfile.marketRisk?.status === 'drawdown' ? -3 : 0;
    const overseasRiskAdjustment = globalMarketRiskAdjustment(marketAssessmentContext.overseas, item);
    const marketNewsAdjustment = Math.max(-4, Math.min(2, Math.round((marketAssessmentContext.marketNewsContext?.scoreAdjustment || 0) / 4)));
    const totalOutcomeAdjustment = outcomeResult.adjustment + strategyRiskAdjustment + overseasRiskAdjustment + marketNewsAdjustment;
    const outcomeCalibration = { ...outcomeResult, strategyRiskAdjustment, overseasRiskAdjustment, marketNewsAdjustment, totalAdjustment: totalOutcomeAdjustment };
    const signalScore = clampRecommendationScore(baseSignalScore + totalOutcomeAdjustment);
    if (outcomeCalibration.familyStats || outcomeCalibration.technicalStats) reason += ` 本地推荐复盘：${outcomeCalibration.summary}，本次评分${totalOutcomeAdjustment >= 0 ? '+' : ''}${totalOutcomeAdjustment}分。`;
    if (strategyRiskAdjustment) reason += ` 最近成熟推荐整体处于回撤，额外降低${Math.abs(strategyRiskAdjustment)}分。`;
    if (overseasRiskAdjustment) reason += ` ${marketAssessmentContext.overseas.summary}，海外风险降低${Math.abs(overseasRiskAdjustment)}分。`;
    const { estimatedFundFlow: _estimatedFundFlow, recentBars: _recentBars, shortT1HistoryBars: _shortT1HistoryBars, ...publicItem } = item;
    return attachRecommendationMetadata({
      ...publicItem,
      abnormalMovement,
      moduleLeaderProfile,
      shortT1Alpha,
      shortT1Regime,
      multiHorizon,
      unifiedStrategy,
      analysis:entryAnalysis,
      verdict,
      signal,
      technicalScore: item.analysis.score,
      score: signalScore,
      signalScore,
      qualityScore,
      qualityRisks: item.quality?.reasons || [],
      factorAnalysis,
      financialAnalysis,
      canslim,
      newsLabel,
      breakoutPrice: item.analysis.breakoutPrice,
      supportPrice: item.analysis.supportPrice,
      ma30: item.analysis.ma30,
      maAlignment: item.analysis.maAlignment,
      volumeRatio: item.analysis.volumeRatio,
      accumulationSetup: item.analysis.accumulationSetup,
      consolidationBreakout: item.analysis.consolidationBreakout,
      breakoutPotential,
      fundFlowPeriod,
      entryAssessment,
      outcomeCalibration,
      recommendationModelVersion: RECOMMENDATION_MODEL_VERSION,
      recommendationContext: {
        evaluatedAt: new Date().toISOString(),
        snapshotId,
        observationPhase,
        marketRegime:marketAssessmentContext.marketRegime,
        sector: item.rotationProfiles?.[0] ? {
          name:item.rotationProfiles[0].name, tradeDate:item.rotationProfiles[0].capitalTradeDate,
          phase:item.rotationProfiles[0].capitalTrend?.phase, score:item.rotationProfiles[0].rotationScore,
          mainNetInflow:item.rotationProfiles[0].mainNetInflow, mainNet3:item.rotationProfiles[0].mainNet3,
          mainNet5:item.rotationProfiles[0].mainNet5, mainNet10:item.rotationProfiles[0].mainNet10,
          estimated:Boolean(item.rotationProfiles[0].capitalEstimated), stale:Boolean(item.rotationProfiles[0].capitalStale)
        } : null,
        capital: fundFlowPeriod?.available ? {
          available: true, days: fundFlowPeriod.days, mainNetInflow: fundFlowPeriod.mainNetInflow,
          netRatio: fundFlowPeriod.netRatio, positiveDays: fundFlowPeriod.positiveDays, estimated:Boolean(fundFlowPeriod.estimated), source: fundFlowPeriod.source
        } : { available: false },
        news: {
          signal: newsContext.signal, label: newsLabel, confirmed: newsAssessment.confirmed,
          freshness: newsContext.freshness, latestPublishedAt: newsContext.latestPublishedAt, source: newsContext.source
        },
        overseas: marketAssessmentContext.overseas?.available ? {
          available: true, signal: marketAssessmentContext.overseas.signal,
          severity: marketAssessmentContext.overseas.severity,
          averageChangePct: marketAssessmentContext.overseas.averageChangePct,
          nasdaqChangePct: marketAssessmentContext.overseas.nasdaqChangePct,
          source: marketAssessmentContext.overseas.source
        } : { available: false },
        marketNews: marketAssessmentContext.marketNewsContext?.available ? {
          available:true, signal:marketAssessmentContext.marketNewsContext.signal,
          freshness:marketAssessmentContext.marketNewsContext.freshness,
          latestPublishedAt:marketAssessmentContext.marketNewsContext.latestPublishedAt,
          source:marketAssessmentContext.marketNewsContext.source
        } : { available:false }
      },
      shortRebound:item.shortRebound,
      reason,
      newsContext
    });
  });
  const recommendations = recommendationResults.filter(result => result.status === 'fulfilled').map(result => result.value);
  const outcomeGateFailures = recommendations.reduce((counts, item) => {
    const decision = recommendationGateDecision(item);
    if (!decision.passed) counts[decision.reason] = (counts[decision.reason] || 0) + 1;
    return counts;
  }, {});
  const noChaseBreakdown = recommendations.filter(recommendationNoChase).reduce((counts,item) => {
    if (finiteNumber(item.upperLimit) > 0 && item.price >= item.upperLimit - .005) counts.limitUp++;
    if (finiteNumber(item.changePct) >= 8) counts.change8++;
    if (finiteNumber(item.analysis?.rsi14) > 80) counts.rsi80++;
    if (isExplosiveVolume(item.snapshotVolumeRatio)) counts.quoteVolume++;
    if (isExplosiveVolume(item.analysis?.volumeRatio)) counts.dailyVolume++;
    return counts;
  },{limitUp:0,change8:0,rsi80:0,quoteVolume:0,dailyVolume:0});
  const commonQualityRecommendations = recommendations.filter(item => !item.shortReboundOnly && (item.qualityScore === null
      ? item.dataConfidence?.score >= 50 && item.technicalScore >= 75
      : item.qualityScore >= 65)
    && !tPlusOneChaseBlocked(item).blocked
    && !item.abnormalMovement?.hardBearishAnomaly
    && !(item.moduleLeaderProfile?.moduleStatus === '资金退潮模块' && item.moduleLeaderProfile?.tier === 'laggard')
    && item.breakoutPotential?.status !== '结构偏弱'
    && !isExplosiveVolume(item.analysis?.volumeRatio)
    && !['破位', '爆量观察', '结构偏弱', '不宜追高', '公司风险', '消息风险待确认', '大盘消息风险待确认', '美股科技风险待确认', '板块退潮，等待确认'].includes(item.entryAssessment?.status)
    && !(item.newsLabel === '消息谨慎' && item.signalScore < 65)
    && !(item.rotationProfiles?.[0]?.capitalEstimated === false && !item.rotationProfiles[0].capitalStale && Number(item.rotationProfiles[0].mainNetInflow) < 0 && Number(item.rotationProfiles[0].mainNetPct || 0) < 0)
    && !analyzeCapitalWindows(item.fundFlowPeriod, item.analysis?.tradeDate).weakening
    && !(item.fundFlowPeriod?.available && item.fundFlowPeriod.netRatio <= (item.fundFlowPeriod.estimated ? -6 : -3) && finiteNumber(item.fundFlowPeriod.positiveDays) !== null && item.fundFlowPeriod.positiveDays <= 4)
    && !(item.financialAnalysis?.hardRisks?.length >= 2 && item.financialAnalysis?.score < 45)
    && !(item.canslim?.available >= 5 && item.canslim.score < 50));
  const strictQualityRecommendations = commonQualityRecommendations.filter(recommendationPassesOutcomeGate);
  const watchQualityRecommendations = commonQualityRecommendations
    .filter(item => !recommendationPassesOutcomeGate(item) && recommendationPassesWatchGate(item))
    .sort((a, b) => Number(b.signalScore) - Number(a.signalScore) || Number(b.technicalScore) - Number(a.technicalScore));
  const stableQualityRecommendations = [...strictQualityRecommendations, ...watchQualityRecommendations];
  const limitNukeWarning = marketAssessmentContext.marketRegime?.limitUpSentiment?.state === '退潮核按钮预警'
    || marketAssessmentContext.marketSentiment?.cycle === '冰点恐慌期';
  const momentumQualityRecommendations = recommendations.filter(item => item.momentumDecision?.passed
    && !(limitNukeWarning && !item.momentumDecision?.firstPullback)
    && !hasIntradayFadeTrap(item)
    && !item.abnormalMovement?.hardBearishAnomaly
    && !(finiteNumber(item.fundFlowPeriod?.current?.mainNetPct) !== null && !item.fundFlowPeriod?.current?.estimated && Number(item.fundFlowPeriod.current.mainNetPct) <= -3)
    && !recommendationContextBlocked(item)
    && !analyzeCapitalWindows(item.fundFlowPeriod, item.analysis?.tradeDate).weakening
    && (item.qualityScore === null ? item.dataConfidence?.score >= 50 : item.qualityScore >= 55)
    && item.newsLabel !== '消息谨慎'
    && !['破位', '爆量观察', '结构偏弱', '公司风险', '板块退潮，等待确认', '美股科技风险待确认', '大盘消息风险待确认', '消息风险待确认'].includes(item.entryAssessment?.status));
  const shortReboundQualityRecommendations = recommendations.filter(item => item.shortRebound?.matched
    && !['invalid','overheated'].includes(item.shortRebound.state));
  const qualityRecommendations = [...new Map([...stableQualityRecommendations, ...momentumQualityRecommendations,
    ...shortReboundQualityRecommendations,
    ...recommendations.filter(item=>plannedCodes.has(item.code))]
    .map(item => [item.code, item])).values()];
  onProgress({ stage:'risk', message:`正在核验 ${qualityRecommendations.length} 只候选的公司风险` });
  const riskResults = await settleWithConcurrency(qualityRecommendations, 6, item => fetchFutureRiskProfile({
    code: item.code,
    name: item.name,
    force: false
  }));
  let riskRejected = 0;
  let riskUnknown = 0;
  let riskUnverifiedIncluded = 0;
  const riskApprovedRecommendations = [];
  const trackingRisk = new Map();
  riskResults.forEach((result, index) => {
    const riskProfile=result.status === 'fulfilled' ? result.value : {
      status:'unknown',reasonCode:'request-failed',summary:`公司风险接口失败：${result.reason?.message || result.reason || '未知错误'}`
    };
    trackingRisk.set(qualityRecommendations[index].code,riskProfile);
    if (result.status === 'rejected') {
      riskUnknown++;
      const decision = evaluateRecommendationRisk(qualityRecommendations[index], riskProfile);
      if (decision.item) {
        riskUnverifiedIncluded++;
        riskApprovedRecommendations.push(decision.item);
      }
      return;
    }
    const decision = evaluateRecommendationRisk(qualityRecommendations[index], riskProfile);
    if (decision.status === 'rejected') riskRejected++;
    if (decision.status === 'unknown' || decision.status === 'unverified') riskUnknown++;
    if (decision.status === 'unverified') riskUnverifiedIncluded++;
    if (decision.item) riskApprovedRecommendations.push(decision.item);
  });
  for (const row of riskApprovedRecommendations) {
    const ctx = row.recommendationContext;
    row.composite = composite({analysis:row.analysis, quote:row, sector:row.rotationProfiles?.[0],
      market:assessMarketEnvironment(marketAssessmentContext), risk:row.riskProfile,
      news:ctx?.news?.latestPublishedAt ? ctx.news : null,
      financial:row.financialAnalysis,flow:row.fundFlowPeriod});
  }
  const stableQualityCodes = new Set(stableQualityRecommendations.map(item => item.code));
  const stableRiskApprovedRecommendations = riskApprovedRecommendations.filter(item => stableQualityCodes.has(item.code));
  const strictRiskApprovedRecommendations = stableRiskApprovedRecommendations.filter(recommendationPassesOutcomeGate);
  const watchRiskApprovedRecommendations = stableRiskApprovedRecommendations.filter(item =>
    !recommendationPassesOutcomeGate(item) && recommendationPassesWatchGate(item, true));
  const activeStrategyGate = marketAssessmentContext.marketSentiment?.strategyGate || null;
  const stableResolution = filterResolvedRecommendations(finalizeRecommendationDisplay(
    strictRiskApprovedRecommendations, watchRiskApprovedRecommendations, { strategyGate: activeStrategyGate }));
  const finalRiskApprovedRecommendations = stableResolution.items;
  const momentumRiskApprovedPool = riskApprovedRecommendations.filter(item =>
    item.momentumDecision?.passed && item.newsLabel !== '消息谨慎'
    && item.riskProfile?.status !== 'risk');
  const bseFilteredCount = momentumRiskApprovedPool.filter(item => /^(?:92\d{4}|8\d{5}|43\d{4})$/.test(String(item?.code || '').slice(-6))).length;
  const momentumResolution = filterResolvedRecommendations(finalizeMomentumRecommendations(
    momentumRiskApprovedPool,
    undefined,
    undefined,
    { strategyGate: activeStrategyGate, observationPhase }
  ));
  let momentumRecommendations = momentumResolution.items;
  const approvedShortRebound = new Map(riskApprovedRecommendations.filter(item => item.shortRebound?.matched)
    .map(item => [item.code,item]));
  let shortReboundPool = recommendations.filter(item => item.shortRebound?.matched).map(item => {
    const approved = approvedShortRebound.get(item.code);
    return approved || {...item,riskProfile:trackingRisk.get(item.code) || item.riskProfile || {
      status:['invalid','overheated'].includes(item.shortRebound?.state) ? 'not-attempted' : 'unknown',
      reason:'公司风险未通过完整核验'
    }};
  }).sort((a,b) => Number(b.shortRebound.score) - Number(a.shortRebound.score))
    .map(item => {
      const timing = item.executionTiming || executionWindow(item.shortRebound.observedAt || Date.now());
      const shortPlan = {setupType:item.shortRebound.route,confirmationPrice:item.shortRebound.resistance,
        invalidationPrice:item.shortRebound.invalidation,earliestBuyDate:timing.buyDate,
        earliestSellDate:timing.sellDate,entryExpiryDate:nextTradingDay(item.shortRebound.tradeDate || recommendationTradeDate),
        trigger:`完整收盘站上${item.shortRebound.resistance}元且量比处于1.5-4.0倍`,
        invalidation:`收盘跌破${item.shortRebound.invalidation}元或修复结构不再成立`,
        enabled:false,researchEntryEligible:false,shadowOnly:true};
      return {...item, signal:`短线${item.shortRebound.type}`, recommendationTier:'短线修复影子',
        holdingPeriod:item.holdingPeriod || '短期',
        holdingProfile:item.holdingProfile || assessRecommendationHorizons(item),
        recommendationModelVersion:RECOMMENDATION_MODEL_VERSION,
        shortRebound:{...item.shortRebound,tradePlan:shortPlan},executionTiming:timing,
        signalScore:item.shortRebound.detectionScore ?? item.shortRebound.score,
        score:item.shortRebound.detectionScore ?? item.shortRebound.score,
        entryPermission:'shadow-only', planState:null, verdict:'仅观察，不构成买入许可',
        entryAssessment:{...item.entryAssessment,allowed:false,status:({
          'verified-trigger':'影子触发已核验','condition-pending':'条件待触发',observation:'修复观察',overheated:'过热禁追',invalid:'结构失效'
        })[item.shortRebound.state] || '影子观察',
          summary:item.shortRebound.summary}};
    });
  const previousShortRebound = [
    ...(marketOverviewCache?.value?.shortReboundCandidates || []),
    ...(marketOverviewCache?.value?.shortReboundWatchCandidates || []),
    ...(marketOverviewCache?.value?.shortReboundHistory || [])
  ];
  shortReboundPool = mergeShortReboundLifecycle(shortReboundPool, previousShortRebound);
  const shortReboundMarketRegime = activeStrategyGate?.allowShortRebound === false
    ? { ...(marketAssessmentContext.marketRegime || {}), allowNewEntry: false, gateReason: activeStrategyGate.reason }
    : marketAssessmentContext.marketRegime;
  const shortReboundSelection = selectShortReboundCandidates(shortReboundPool, {
    tradeDate:recommendationTradeDate,
    marketRegime:shortReboundMarketRegime,
    observedAt:new Date(observedAt).toISOString(),
    previousState:readDiskCache('short-rebound-publication', 14 * 86400000)
  });
  const shortReboundCandidates = shortReboundSelection.selected;
  const shortReboundWatchCandidates = shortReboundSelection.watch;
  const shortReboundHistory = shortReboundSelection.history;
  const firstBoardState=readDiskCache('theme-first-board-publication',30*86400000) || {};
  const previousFirstBoard=firstBoardState.episodes || [];
  const themeFirstBoard=evaluateThemeFirstBoard(analyzed.map(item=>{
    const profile=(item.rotationProfiles || []).find(row=>row.name || row.themeId) || {};
    const evidence=item.firstBoardEvidence || {};
    return {code:item.code,name:item.name,themeId:profile.themeId || profile.name || '',tradeDate:item.tradeDate,
      previousLimitUp:evidence.previousLimitUp,limitTouchedAt:evidence.limitTouchedAt,
      firstSealAt:evidence.firstSealAt,evidenceAvailableAt:evidence.availableAt,
      businessRelation:{verified:Boolean(profile.businessRelation && profile.businessRelationEvidence),
        source:profile.businessRelationEvidence?.url || profile.businessRelationEvidence?.source || ''}};
  }),{tradeDate:recommendationTradeDate,cutoffAt:new Date(observedAt).toISOString(),recentEpisodes:previousFirstBoard,
    historyCoverage:firstBoardState.historyCoverage || null,
    maxActive:Math.max(0,3-shortReboundSelection.publicationState.published.filter(item=>item.status === 'active').length),
    maxNewPerDay:Math.max(0,5-shortReboundSelection.summary.publishedToday)});
  if (themeFirstBoard.groups.some(group=>group.status === 'observed')) {
    const episodes=[...previousFirstBoard,...themeFirstBoard.groups.filter(group=>group.status === 'observed')
      .map(group=>({themeId:group.themeId,subtype:group.subtype,tradeDate:recommendationTradeDate,
        status:'observed',eligibleAt:group.eligibleAt}))];
    await writeDiskCache('theme-first-board-publication',{historyCoverage:firstBoardState.historyCoverage || null,
      episodes:[...new Map(episodes.map(item=>[`${item.tradeDate}:${item.themeId}:${item.subtype || ''}`,item])).values()]});
  }
  const sharedPublished=shortReboundSelection.publicationState.published;
  const sharedCodes=new Set(sharedPublished.filter(item=>item.status === 'active').map(item=>String(item.code)));
  for (const item of themeFirstBoard.candidates) {
    const code=String(item.code || '');
    if (sharedCodes.has(code)) continue;
    sharedPublished.push({code,theme:item.themeId || '',route:'F',subtype:item.subtype || '',
      firstPublishedAt:item.eligibleAt || new Date(observedAt).toISOString(),expiresOn:nextTradingDay(recommendationTradeDate),
      status:'active',planVersion:'theme-first-board-shadow-v2'});
    sharedCodes.add(code);
  }
  shortReboundSelection.publicationState.activeCodes=[...sharedCodes];
  shortReboundSelection.publicationState.dailyPublishedCodes=[...new Set(sharedPublished
    .filter(item=>chinaClockParts(item.firstPublishedAt).date === recommendationTradeDate).map(item=>String(item.code)))];
  await writeDiskCache('short-rebound-publication', shortReboundSelection.publicationState);
  const riskScoreRejected = stableRiskApprovedRecommendations.length
    - strictRiskApprovedRecommendations.length - watchRiskApprovedRecommendations.length;
  riskUnverifiedIncluded = finalRiskApprovedRecommendations.filter(item => item.riskUnverified).length;
  const recommendationGroups = ['breakout', 'rebounded', 'bottomWaiting', 'structure', 'other'].reduce((groups, family) => {
    groups[family] = finalRiskApprovedRecommendations.filter(item => recommendationSignalFamily(item.signal) === family)
      .sort((a, b) => b.signalScore - a.signalScore);
    return groups;
  }, {});
  const defaultFamilyOrder = ['breakout', 'rebounded', 'bottomWaiting', 'structure', 'other'];
  const representativeSignal = { breakout: '待突破', rebounded: '已反弹', bottomWaiting: '底部待反弹', structure: '震荡洗盘', other: '' };
  const familyOrder = [...defaultFamilyOrder].sort((left, right) => {
    const difference = calibrateRecommendationWithOutcomes({ signal: representativeSignal[right], signalScore: 75 }, outcomeProfile).adjustment
      - calibrateRecommendationWithOutcomes({ signal: representativeSignal[left], signalScore: 75 }, outcomeProfile).adjustment;
    return difference || defaultFamilyOrder.indexOf(left) - defaultFamilyOrder.indexOf(right);
  });
  const balancedRecommendations = [];
  while (Object.values(recommendationGroups).some(group => group.length)) {
    familyOrder.forEach(family => {
      const item = recommendationGroups[family].shift();
      if (item) balancedRecommendations.push(item);
    });
  }
  let groupedRecommendations = groupRecommendationsByIndustry(balancedRecommendations)
    .map(item => attachStrategyPlatform(item, marketAssessmentContext));
  momentumRecommendations = momentumRecommendations.map(item => attachStrategyPlatform(item, marketAssessmentContext));
  const backgroundWatch = buildBackgroundWatchRecommendations(scored, fullMarketScreening, tradeDate);
  const selectedCodesForLedger = new Set([...groupedRecommendations, ...momentumRecommendations].map(item => item.code));
  const rejectedCandidates = [
    ...stableResolution.rejected,
    ...momentumResolution.rejected,
    ...recommendationResults.map((result, index) => result.status === 'rejected'
      ? {code:ranked[index]?.code || '', reason:'enrichment-failed', detail:result.reason?.message || String(result.reason)}
      : null).filter(Boolean),
    ...recommendations.filter(item => !selectedCodesForLedger.has(item.code)).map(item => {
      const gateDecision = recommendationGateDecision(item);
      return {
        code:item.code,
        reason:resolveRecommendationIndustry(item) === '行业待确认'
          ? 'industry-unresolved' : gateDecision.passed ? 'quality-or-risk-gate' : gateDecision.reason || 'screening-gate',
        allReasons:[...new Set([gateDecision.reason,
          ...(item.entryAssessment?.contextRisks || []), ...(item.qualityRisks || []),
          ...(item.financialAnalysis?.hardRisks || [])].filter(Boolean))]
      };
    })
  ];
  const finalSignals = groupedRecommendations.reduce((counts, item) => {
    counts[recommendationSignalFamily(item.signal)] += 1;
    return counts;
  }, { bottomWaiting: 0, rebounded: 0, breakout: 0, structure: 0, other: 0 });
  const strategyExperimentRows = [...groupedRecommendations, ...momentumRecommendations];
  const strategyMatches = {};
  const strategyStatuses = {};
  strategyExperimentRows.forEach(item => {
    const matchedIds = (item.strategyEvaluations || []).filter(row => row.matched).map(row => row.id);
    if (!matchedIds.length && item.strategyDecision?.primaryStrategyId) matchedIds.push(item.strategyDecision.primaryStrategyId);
    [...new Set(matchedIds)].forEach(id => { strategyMatches[id] = (strategyMatches[id] || 0) + 1; });
    const status = item.strategyDecision?.status || item.recommendationTier || 'unverified';
    strategyStatuses[status] = (strategyStatuses[status] || 0) + 1;
  });
  let ledgerBatches = 0;
  try {
    const ledgerRoot = path.join(dataRootPath(),'data','recommendation-ledger');
    const dailyRoot = path.join(ledgerRoot,'daily');
    ledgerBatches = fs.existsSync(dailyRoot)
      ? fs.readdirSync(dailyRoot).filter(name=>/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).length
      : fs.existsSync(ledgerRoot) ? fs.readdirSync(ledgerRoot).filter(name=>/^\d{4}-\d{2}\.jsonl$/.test(name)).length : 0;
  } catch {}
  const usableFundCount = recommendations.filter(item=>item.fundFlowPeriod?.available && !item.fundFlowPeriod?.estimated).length;
  const financialUsable = recommendations.filter(item=>item.financialAnalysis?.available > 0).length;
  const dataCoverageMatrix = buildCoverageMatrix({
    expectedUniverse:marketQuotes?.length || 0,universeCount:marketQuotes?.length || 0,
    quoteCount:marketQuotes?.length || 0,quoteUsable:(marketQuotes || []).filter(item=>item.tradeDate && item.price>0).length,
    quoteTradeDate:observationPhase?.tradeDate || '',observedAt:observationPhase?.observedAt || '',
    historyCount:analyzed.length,historyUsable:analyzed.filter(item=>item.analysis?.pathMetrics?.available).length,
    historyTradeDate:observationPhase?.tradeDate || '',historyObservedAt:observationPhase?.observedAt || '',
    financialCount:recommendations.length,financialUsable,
    financialObservedAt:new Date().toISOString(),financialReason:financialUsable < recommendations.length ? '部分候选缺少时点可用财务序列' : '',
    fundCount:recommendations.length,fundUsable:usableFundCount,
    fundTradeDate:observationPhase?.tradeDate || '',fundObservedAt:new Date().toISOString(),
    fundReason:usableFundCount < recommendations.length ? '缺失或部分资金历史不用于持续流入判断' : '',
    sectorExpected:marketAssessmentContext.sectors.length,sectorCount:marketAssessmentContext.sectors.length,
    sectorUsable:marketAssessmentContext.sectors.filter(item=>item.capitalTrend?.available && !item.capitalStale).length,
    sectorTradeDate:observationPhase?.tradeDate || '',sectorObservedAt:new Date().toISOString(),
    newsExpected:recommendations.length,newsCount:recommendations.filter(item=>item.newsContext?.available).length,
    newsUsable:recommendations.filter(item=>item.newsContext?.available && !item.newsContext?.stale).length,
    newsObservedAt:new Date().toISOString(),newsReason:'消息覆盖按候选逐股统计，不代表全市场公司公告完整覆盖',
    ledgerAvailable:ledgerBatches>0,ledgerBatches,ledgerReason:'当前数据根未找到可信发布账本，正式推荐表现不可评价'
  });
  return {
    recommendations: groupedRecommendations,
    momentumRecommendations,
    dragonWatch:dragonWatch.sort((a,b)=>Number(Boolean(a.dragonCore.competitionSlot))-Number(Boolean(b.dragonCore.competitionSlot)) || (b.dragonCore.pathRank||0)-(a.dragonCore.pathRank||0) || b.amount-a.amount || a.code.localeCompare(b.code)),
    shortReboundCandidates,
    shortReboundWatchCandidates,
    shortReboundHistory,
    themeFirstBoard,
    planTrackingCandidates:recommendations.filter(item=>plannedCodes.has(item.code))
      .map(item=>({...item,riskProfile:trackingRisk.get(item.code) || {status:'unknown'}})),
    backgroundCandidates:backgroundWatch.map(item => ({code:item.code,name:item.name,industry:item.industry,signal:item.signal,
      screeningDate:fullMarketScreening.tradeDate,status:'待当轮核验'})),
    coverage: {
      scanned: marketQuotes?.length || 0,
      prefiltered: new Set([...rotationScreened, ...momentumScreened, ...breakoutScreened, ...consolidationScreened, ...reboundScreened].map(item => item.code)).size,
      analyzed: analyzed.length,
      enriched: recommendations.length,
      industries: new Set(analyzed.map(item => resolveRecommendationIndustry(item)).filter(industry => industry !== '行业待确认')).size,
      industryUnresolved: analyzed.filter(item => resolveRecommendationIndustry(item) === '行业待确认').length,
      directoryAvailable: directoryByCode.size > 0,
      rejectedCandidates:[...new Map(rejectedCandidates.map(item => [`${item.code}:${item.reason}`, item])).values()],
      historyFailures: historyErrors.length,
      enrichmentFailures: recommendationResults.filter(result => result.status === 'rejected').length,
      fundFlowErrors: [...new Set(recommendations.map(item => item.fundFlowPeriod?.fallbackReason).filter(Boolean))],
      accumulationCandidates: analyzed.filter(item => item.analysis.accumulationSetup?.passed).length,
      consolidationCandidates: analyzed.filter(item => item.analysis.consolidationBreakout?.isConsolidating).length,
      fundFlowAvailable: recommendations.filter(item => item.fundFlowPeriod?.available).length,
      fundFlowDirect: recommendations.filter(item => item.fundFlowPeriod?.available && !item.fundFlowPeriod.estimated).length,
      fundFlowDaily: recommendations.filter(item => item.fundFlowPeriod?.complete && !item.fundFlowPeriod.estimated && !item.fundFlowPeriod.aggregateOnly).length,
      fundFlowPartial: recommendations.filter(item => item.fundFlowPeriod?.available && !item.fundFlowPeriod.complete
        && !item.fundFlowPeriod.estimated && !item.fundFlowPeriod.aggregateOnly).length,
      fundFlowAggregate: recommendations.filter(item => item.fundFlowPeriod?.aggregateOnly).length,
      currentFundFlowDirect: recommendations.filter(item => finiteNumber(item.fundFlowPeriod?.current?.mainNetInflow) !== null).length,
      currentFundFlowErrors:currentFundResults.filter(result => result.status === 'rejected').map(result => result.reason?.message || String(result.reason)),
      fundFlowEstimated: recommendations.filter(item => item.fundFlowPeriod?.estimated).length,
      signals: finalSignals,
      signalCandidates: {
        bottomWaiting: bottomWaiting.length,
        rebounded: rebounded.length,
        breakout: breakoutQualifying.length
      },
      qualityRejected: analyzed.filter(item => item.analysis.reboundSignal && !item.reboundQuality.passed).length,
      outcomeGateRejected: Object.values(outcomeGateFailures).reduce((sum, count) => sum + count, 0),
      outcomeGateFailures,
      noChaseBreakdown,
      riskChecked: qualityRecommendations.length,
      riskNotAttempted: Math.max(0,recommendations.length-qualityRecommendations.length),
      riskRejected,
      riskUnknown,
      riskUnverifiedIncluded,
      riskScoreRejected,
      directSectorCapital:marketAssessmentContext.sectors.filter(item => !item.capitalEstimated && !item.capitalStale && finiteNumber(item.mainNetInflow) !== null).length,
      rotationCandidates:rotationScreened.length,
      rotationBoards:marketAssessmentContext.sectors.filter(item=>item.memberCodes?.length).map(item=>({code:item.code,name:item.name,count:item.memberCodes.length,phase:item.capitalTrend?.phase,tradeDate:item.capitalTradeDate})),
      sectorCapitalWindows:marketAssessmentContext.sectors.filter(item=>item.capitalTrend?.available).length,
      fullMarketCandidates:fullMarketScreening?.candidates?.length || 0,
      fullMarketPending:backgroundWatch.length,
      fullMarketHistoryCovered:Number(fullMarketScreening?.historyCovered) || 0,
      fullMarketHistoryDate:fullMarketScreening?.tradeDate || '',
      momentumCandidates:momentumScreened.length,
      momentumQualified:momentumRecommendations.length,
      bseFilteredCount,
      strategyGate:activeStrategyGate,
      shortReboundReserved:shortReboundScreened.length,
      shortReboundMatched:analyzed.filter(item => item.shortRebound?.matched).length,
      shortReboundQualified:shortReboundCandidates.length,
      shortReboundSelection:shortReboundSelection.summary,
      themeFirstBoard:{status:themeFirstBoard.status,candidates:themeFirstBoard.candidates.length,
        groups:themeFirstBoard.groups.length,reasons:themeFirstBoard.reasons},
      shortReboundFunnel:{
        scanned:scored.length,prefiltered:shortReboundScreened.length,
        queued:new Set(candidates.filter(item => shortReboundScreened.some(row => row.code === item.code)).map(item => item.code)).size,
        analyzed:analyzed.filter(item => shortReboundScreened.some(row => row.code === item.code)).length,
        matched:analyzed.filter(item => item.shortRebound?.matched).length,
        states:shortReboundPool.reduce((counts,item)=>{const state=item.shortRebound?.state || 'unknown';counts[state]=(counts[state]||0)+1;return counts;},{}),
        selection:shortReboundSelection.summary.funnel,
        reasons:{
          notScanned:Math.max(0,scored.length-shortReboundScreened.length),
          queuedBudget:shortReboundScreened.filter(row=>!candidates.some(item=>item.code === row.code)).length,
          earlyNoEntry:analyzed.filter(item=>!item.shortRebound?.matched).length,
          untradable:shortReboundHistory.length
        }
      },
      shortReboundMarketWindow:{
        state:marketAssessmentContext.marketRegime?.recovery?.count >= 2 ? 'repair-confirmed'
          : marketAssessmentContext.marketRegime?.recovery?.count === 1 ? 'repair-observation'
            : marketAssessmentContext.marketRegime?.riskOff ? 'risk-release-pending' : 'neutral',
        independentSnapshots:marketAssessmentContext.marketRegime?.recovery?.count || 0,
        shadowDisplayAllowed:true,
        formalEntryAllowed:marketAssessmentContext.marketRegime?.allowNewEntry === true,
        evidence:marketAssessmentContext.marketRegime?.evidence || []
      },
      ...summarizeRecommendationPermissions(groupedRecommendations),
      outcomeFeedback: recommendationOutcomeMetadata(outcomeProfile),
      dataCoverageMatrix,
      dataRoot:dataRootPath(),
      modelVersion: RECOMMENDATION_MODEL_VERSION,
      baselineModelVersion:'2026-09-30-strategy-platform-v26',
      strategyExperiment:{mode:'shadow',published:strategyExperimentRows.length,matches:strategyMatches,statuses:strategyStatuses},
      snapshotId,
      observationPhase,
      marketRegime:marketAssessmentContext.marketRegime,
      factorModel: '全市场横截面因子 + 独立策略注册表 + 统一风险裁决 + 板块资金轮动 + 实时消息与海外风险修正（三池独立，缺失项不计分）',
      qualified: groupedRecommendations.length
    }
  };
}

function marketAnalysis(result) {
  const {up,down,label:sentiment} = assessMarketEnvironment(result);
  const regimeEvidence = result.marketRegime?.evidence?.length ? `${result.marketRegime.evidence.join('；')}。` : '';
  const leaders = (result.sectors || []).slice(0, 3).map(item => `${item.name}${item.changePct >= 0 ? '+' : ''}${item.changePct.toFixed(2)}%${item.rotationState ? `（${item.rotationState}，上涨占比${(Number(item.upRatio || 0) * 100).toFixed(0)}%）` : ''}`).join('、');
  const funds = (result.fundSectors || []).slice(0, 3).map(item => `${item.name}${item.rotationState ? `（${item.rotationState}` : '（'}${item.capitalEstimated === false ? `，主力净${Number(item.mainNetInflow) >= 0 ? '流入' : '流出'}${formatCapitalAmount(Math.abs(Number(item.mainNetInflow || 0)))}，占比${signedPercent(item.mainNetPct)}` : '，量价活跃度估算'}）`).join('、');
  const news = result.newsContext?.signal ? `消息面经发布时间和相关性加权后${result.newsContext.signal}（${result.newsContext.freshness || '时效未知'}）。` : '';
  const overseas = result.overseas?.available ? `${result.overseas.summary}，对A股成长方向仅作风险修正，不因美股上涨单独推荐。` : '';
  const signalGroups = Object.entries((result.recommendations || []).reduce((groups, item) => {
    (groups[item.signal || '待突破'] ||= []).push(item.name);
    return groups;
  }, {})).map(([signal, names]) => `${signal}：${names.slice(0, 3).join('、')}`).join('；');
  const momentumNames = (result.momentumRecommendations || []).slice(0, 4).map(item => item.name).join('、');
  const shortReboundNames = (result.shortReboundCandidates || []).slice(0, 4).map(item => `${item.name}（${item.shortRebound?.type || '修复观察'}）`).join('、');
  const limitText = result.sessionPhase?.auction
    ? `竞价触及涨停${result.limits?.auctionUpCount ?? 0}只、竞价触及跌停${result.limits?.auctionDownCount ?? 0}只，不计连续交易确认。`
    : result.limits?.upCount == null || result.limits?.downCount == null ? '涨跌停数据待核验。'
      : `涨停${result.limits.upCount}只、跌停${result.limits.downCount}只${result.snapshotCoverage?.status === 'partial' ? '（行情覆盖不完整）' : ''}。`;
  const limitSentimentText = result.marketRegime?.limitUpSentiment?.available
    ? `${result.marketRegime.limitUpSentiment.summary}。` : '';
  const marketCapFlowText = result.marketCapitalFlow?.available
    ? `${result.marketCapitalFlow.summary}。` : '';
  const marketSentimentCycleText = result.marketSentiment?.available
    ? `情绪定级：${result.marketSentiment.summary}（${result.marketSentiment.routingAdvice}）。` : '';
  const sessionGuide = tPlusOneSessionGuide(result.quoteObservedAt || result.fetchedAt || Date.now());
  const sessionText = `T+1时段纪律：${sessionGuide.windowLabel}（${sessionGuide.advice}）`;
  return `市场状态${sentiment}${up || down ? `，上涨${up}家、下跌${down}家` : ''}。${marketSentimentCycleText}${marketCapFlowText}${regimeEvidence}${limitSentimentText}${leaders ? `轮动靠前：${leaders}。` : ''}${funds ? `主力资金靠前：${funds}。` : ''}${limitText}${overseas}${news}${signalGroups ? `稳健轮动候选——${signalGroups}；` : '当前未筛出满足条件的稳健候选。'}${momentumNames ? `强势追踪候选：${momentumNames}，仅等待回踩确认，不追涨停或爆量加速。` : '当前没有通过真实板块资金确认的强势追踪候选。'}${shortReboundNames ? ` 短线修复影子观察：${shortReboundNames}；不改变正式买入许可。` : ''} ${sessionText}`;
}

function buildMarketComponents(result, {expectedMarketCount = null} = {}) {
  const fetchedAt = new Date().toISOString();
  const base = (status, source, extra = {}) => ({status,source:source || '',sourceObservedAt:extra.sourceObservedAt || null,
    fetchedAt:['unavailable','not-applicable'].includes(status) ? null : extra.fetchedAt || fetchedAt,
    tradeDate:result.tradeDate || '',reason:extra.reason || '',sampleCount:extra.sampleCount ?? null,
    expectedCount:extra.expectedCount ?? null});
  const indexCount = result.indices?.length || 0;
  const breadthCount = result.breadth?.sampleCount ?? 0;
  const newsItems = result.newsContext?.items || [];
  const newsFailure = result.newsStatus?.reason || [...(result.errors || []),...(result.warnings || [])]
    .find(error => /消息|资讯|新闻/.test(error)) || '';
  const limitsUnavailable = result.sessionPhase && !result.sessionPhase.continuous && result.sessionPhase.phase !== 'closed';
  const historical = Boolean(result.sessionPhase?.historical);
  const sectorStatus = result.sectorCapital?.stale ? 'stale'
    : result.sectorCapital?.direct ? 'fresh' : result.sectors?.length ? 'partial' : 'unavailable';
  return {
    indices:base(indexCount >= 3 ? historical ? 'stale' : 'fresh' : indexCount ? 'partial' : 'unavailable','腾讯指数',
      {sampleCount:indexCount,expectedCount:3,sourceObservedAt:latestQuoteObservedAt(result.indices || []),fetchedAt:result.indicesFetchedAt,
        reason:historical ? '上一交易日收盘参考' : indexCount < 3 ? `指数${indexCount}/3项可用` : ''}),
    breadth:base(breadthCount ? historical ? 'stale' : result.snapshotCoverage?.status || 'fresh' : 'unavailable','腾讯全市场行情',
      {sampleCount:breadthCount,expectedCount:expectedMarketCount ?? result.snapshotCoverage?.expectedCount,sourceObservedAt:result.quoteObservedAt,fetchedAt:result.snapshotFetchedAt,
        reason:historical ? '上一交易日收盘参考' : result.snapshotCoverage?.status === 'partial' ? '行情批次或交易日期覆盖不完整' : ''}),
    turnover:base(finiteNumber(result.turnover) !== null ? historical ? 'stale' : result.snapshotCoverage?.status || 'fresh' : 'unavailable','腾讯全市场行情',
      {sourceObservedAt:result.quoteObservedAt,fetchedAt:result.snapshotFetchedAt,
        reason:historical ? '上一交易日成交额参考' : finiteNumber(result.turnover) === null ? '全市场成交额缺失' : result.snapshotCoverage?.status === 'partial' ? '成交额对应的行情批次覆盖不完整' : ''}),
    limits:base(limitsUnavailable ? 'not-applicable' : result.limits ? historical ? 'stale' : result.snapshotCoverage?.status || 'fresh' : 'unavailable','腾讯全市场行情',
      {sourceObservedAt:result.quoteObservedAt,fetchedAt:result.snapshotFetchedAt,
        reason:historical ? '上一交易日涨跌停参考' : limitsUnavailable ? result.limits?.observationReason : ''}),
    sectorCapital:base(sectorStatus,result.sectorCapital?.source || (result.sectors?.length ? '量价估算' : ''),
      {sourceObservedAt:result.sectorCapital?.fetchedAt,fetchedAt:result.sectorCapital?.fetchedAt,reason:result.sectorCapital?.stale ? '真实板块资金缓存已过期，仅作历史参考'
        : result.sectorCapital?.direct ? '' : result.sectors?.length ? '未取得真实板块资金，使用量价估算' : '板块资金不可用'}),
    news:base(newsItems.length ? result.newsStatus?.stale ? 'stale' : 'fresh' : newsFailure ? 'unavailable' : 'empty',
      result.newsStatus?.source || result.newsContext?.source || '',{sourceObservedAt:result.newsContext?.latestPublishedAt,fetchedAt:result.newsStatus?.fetchedAt,
        sampleCount:newsItems.length,reason:newsFailure || (!newsItems.length ? '请求成功但没有匹配的大盘消息' : '')}),
    recommendations:base(result.recommendationsComputed ? result.recommendations?.length ? 'fresh' : 'empty'
      : result.recommendationCoverage?.cachedFallback ? 'stale' : result.recommendations?.length ? 'partial' : 'unavailable','本地策略模型',
      {sampleCount:result.recommendations?.length || 0,reason:result.recommendationFallback || ''}),
    overseas:base(result.overseas?.available ? result.overseas?.stale ? 'stale' : 'fresh' : 'unavailable',result.overseas?.source || '',
      {reason:result.overseas?.available ? '' : '海外市场数据不可用'})
  };
}

async function fetchMarketOverview(force = false, favoriteOutcomes = [], onProgress = () => {}) {
  const startedAt = Date.now();
  onProgress({ stage:'snapshot', message:'正在更新大盘、全市场行情与美股数据' });
  const freshCachedQuotes = [...quoteCache.values()].filter(quote => !quote.stale
    && Date.now() - Date.parse(quote.fetchedAt || '') < 10 * 60 * 1000);
  let outcomeProfile = summarizeRecommendationOutcomes(mergeRecommendationOutcomeQuotes(favoriteOutcomes, freshCachedQuotes), {requireFreshQuote:true});
  let feedbackSignature = outcomeProfile.signature;
  const cachedFeedbackSignature = marketOverviewCache?.value?.recommendationCoverage?.outcomeFeedback?.signature || '';
  if (!force && marketOverviewCache && Date.now() - marketOverviewCache.savedAt < 30 * 1000
    && marketOverviewCache.value.dataContractVersion === STRATEGY_DATA_CONTRACT_VERSION
    && canReuseMarketRecommendations(marketOverviewCache.value, { feedbackSignature })) {
    return { ...marketOverviewCache.value, cached: true };
  }
  const previousOverview = readDiskCache('market-overview', 24 * 60 * 60 * 1000);
  const rotationHistory = updateMarketRotationHistory(readDiskCache('market-rotation-history', 45 * 864e5), previousOverview);
  const recommendationCache = marketOverviewCache?.value?.recommendations?.length
    ? marketOverviewCache.value
    : previousOverview;
  const result = { errors: [], warnings: [], fetchedAt: new Date().toISOString(), dataRoot:dataRootPath() };
  const [indicesResult, snapshotResult, overseasResult, policyBenchmarkResult] = await Promise.allSettled([
    fetchTencentMarketIndices(), fetchTencentMarketSnapshot(), fetchGlobalMarketContext(), fetchPolicyBenchmarkIndexHistories(false)
  ]);
  if (policyBenchmarkResult.status === 'fulfilled' && policyBenchmarkResult.value) {
    result.policyBenchmarkHistories = policyBenchmarkResult.value;
  } else {
    result.policyBenchmarkHistories = getCachedPolicyBenchmarkHistories();
  }
  const coreFetchedAt = new Date().toISOString();
  let resolvedIndices = indicesResult.status === 'fulfilled' && indicesResult.value.length ? indicesResult.value : null;
  let indicesRetryError = null;
  if (!resolvedIndices) {
    try {
      const retryIndices = await fetchTencentMarketIndices();
      if (retryIndices.length) resolvedIndices = retryIndices;
    } catch (err) {
      indicesRetryError = err;
    }
  }
  onProgress({ stage:'sectors', message:'正在更新板块轮动、真实资金与市场消息',
    snapshot: { indices:resolvedIndices || [],
      breadth:snapshotResult.value?.breadth, turnover:snapshotResult.value?.turnover,
      fetchedAt:new Date().toISOString() } });
  if (resolvedIndices) {
    result.indices = resolvedIndices;
    result.indicesFetchedAt = new Date().toISOString();
  }
  else result.errors.push(`指数行情失败：${indicesRetryError?.message || indicesResult.reason?.message || '返回为空'}`);
  if (overseasResult.status === 'fulfilled') result.overseas = overseasResult.value;
  else if (previousOverview?.overseas?.available) {
    result.overseas = { ...previousOverview.overseas, stale: true };
    result.warnings.push(`美股行情失败，沿用最近一次成功数据：${overseasResult.reason?.message || overseasResult.reason}`);
  } else {
    result.overseas = assessGlobalMarketContext([]);
    result.warnings.push(`美股行情失败：${overseasResult.reason?.message || overseasResult.reason}`);
  }
  if (snapshotResult.status === 'fulfilled') {
    result.snapshotFetchedAt = coreFetchedAt;
    snapshotResult.value.quotes = mergeCurrentStructureQuotes(snapshotResult.value.quotes,readDiskCache('full-market-screening',7*864e5));
    const quoteFetchedAt = new Date().toISOString();
    const outcomeQuotes = snapshotResult.value.quotes.map(quote => ({
      ...quote, source: '腾讯全市场行情', fetchedAt: quoteFetchedAt, stale: false
    }));
    outcomeQuotes.forEach(quote => setQuoteCache(quote.code, quote));
    outcomeProfile = summarizeRecommendationOutcomes(mergeRecommendationOutcomeBenchmarks(
      mergeRecommendationOutcomeQuotes(favoriteOutcomes, outcomeQuotes), result.indices || []), {requireFreshQuote:true});
    feedbackSignature = outcomeProfile.signature;
    let reuseRecommendations = false;
    result.breadth = snapshotResult.value.breadth;
    result.limits = snapshotResult.value.limits;
    result.activeStocks = snapshotResult.value.activeStocks;
    result.tradeDate = snapshotResult.value.tradeDate || snapshotResult.value.quotes.map(row=>row.tradeDate).filter(Boolean).sort().at(-1) || '';
    result.turnover = snapshotResult.value.turnover;
    result.snapshotCoverage = snapshotResult.value.coverage;
    result.sessionPhase = snapshotResult.value.sessionPhase;
    result.errors.push(...snapshotResult.value.errors.map(error => `全市场行情部分失败：${error}`));
    const newsPromise = fetchMarketNews(force);
    const marketNewsContextPromise = newsPromise.then(value => summarizeNews(value.news, '', { ...value, scope:'market', lifecycleKey:'market' })).catch(() => summarizeNews([]));
    const [capitalResult, sectorsResult] = await Promise.allSettled([
      fetchSectorCapitalFlow(force,favoriteOutcomes.map(item=>item.industry).filter(Boolean)),
      fetchTencentMarketSectors(snapshotResult.value.quotes)
    ]);
    const capitalRows = capitalResult.status === 'fulfilled' ? capitalResult.value.rows : [];
    if (capitalResult.status === 'fulfilled') {
      result.sectorCapital = {
        direct:capitalResult.value.direct,
        source:capitalResult.value.source,
        fetchedAt:capitalResult.value.fetchedAt,
        cached:Boolean(capitalResult.value.cached),
        stale:Boolean(capitalResult.value.stale)
      };
      result.warnings.push(...(capitalResult.value.warnings || []).map(error => `板块资金来源切换：${error}`));
    } else {
      result.warnings.push(`板块真实资金失败，已使用涨幅、广度和成交活跃度估算：${capitalResult.reason?.message || capitalResult.reason}`);
    }
    if (sectorsResult.status === 'fulfilled') {
      const mergedSectors = capitalRows.length
        ? mergeSectorCapitalRows(sectorsResult.value, capitalRows, snapshotResult.value.quotes)
        : sectorsResult.value;
      Object.assign(result, sectorsResult.value, mergedSectors);
    }
    else result.errors.push(`板块轮动失败：${sectorsResult.reason?.message || sectorsResult.reason}`);
    result.sectors ||= [];
    const regimeBaseline = priorMarketRotationSnapshot(rotationHistory, result.tradeDate);
    result.sectors = annotateSectorRotation(result.sectors, marketOverviewCache?.value || previousOverview, result.tradeDate, regimeBaseline);
    const sourceObservedAt = latestQuoteObservedAt(outcomeQuotes);
    result.observationPhase = resolveObservationPhase(result.tradeDate, Date.parse(result.fetchedAt), {sourceObservedAt});
    result.sessionPhase ||= resolveMarketSessionPhase(result.tradeDate,Date.parse(result.fetchedAt),{sourceObservedAt});
    result.snapshotId = marketSnapshotId({tradeDate:result.tradeDate, observedAt:Date.parse(result.fetchedAt),
      universe:outcomeQuotes.length, source:'tencent-market', contentSignature:marketQuoteContentSignature(outcomeQuotes)});
    result.quoteObservedAt = sourceObservedAt;
    const priorIntraday = (marketOverviewCache?.value || previousOverview)?.tradeDate === result.tradeDate
      ? marketOverviewCache?.value || previousOverview : null;
    const priorContinuous = result.observationPhase.phase === 'closed'
      ? (rotationHistory.find(row => row.tradeDate === result.tradeDate)?.snapshots || []).filter(row =>
        row.sessionPhase?.continuous && row.observationPhase?.phase === 'intraday'
        && Date.parse(row.quoteObservedAt || '') < Date.parse(result.quoteObservedAt || '')).at(-1)
      : null;
    result.marketRegime = confirmMarketRecovery(classifyMarketRegime(result, priorContinuous || priorIntraday || regimeBaseline, regimeBaseline),
      marketOverviewCache?.value || previousOverview, result.snapshotId, sourceObservedAt);
    if (!result.sessionPhase.continuous && result.sessionPhase.phase !== 'closed') {
      result.marketRegime = {...result.marketRegime,allowNewEntry:false,riskLevel:'session-observation',
        evidence:[...(result.marketRegime.evidence || []),`${result.sessionPhase.label}仅观察，不产生新的入场许可`]};
    }
    result.marketRegime.shadowPath = marketPathEvidence(result,rotationHistory.find(row=>row.tradeDate === result.tradeDate),
      regimeBaseline,outcomeQuotes);
    result.marketRegime.limitUpSentiment = computeLimitUpSentiment(regimeBaseline, outcomeQuotes);
    if (result.marketRegime.limitUpSentiment.available) {
      result.marketRegime.evidence = [...(result.marketRegime.evidence || []), result.marketRegime.limitUpSentiment.summary];
    }
    const latestThemeDay = rotationHistory.filter(row => row.tradeDate < result.tradeDate
      && row.observationPhase?.phase === 'closed').sort((a,b) => b.tradeDate.localeCompare(a.tradeDate))[0];
    const priorThemes = priorIntraday?.themeRegimes || (latestThemeDay?.sectors || [])
      .map(row => row.themeRegime && {...row.themeRegime,boardType:row.boardType,
        code:row.code,name:row.name,tradeDate:latestThemeDay.tradeDate}).filter(Boolean);
    const themeNewsContext = await marketNewsContextPromise;
    result.themeEvidenceCutoffAt = new Date().toISOString();
    result.themeRegimes = buildThemeRegimes({sectors:result.sectors,quotes:outcomeQuotes,limits:result.limits,
      previous:priorThemes,news:themeNewsContext.items,tradeDate:result.tradeDate,cutoffAt:result.themeEvidenceCutoffAt});
    const themeByKey = new Map(result.themeRegimes.map(row => [`${row.boardType}:${row.themeId}`,row]));
    result.sectors = result.sectors.map(row => ({...row,themeRegime:themeByKey.get(`${row.boardType}:${row.code || row.name}`) || null}));
    result.fundSectors = (result.fundSectors || []).map(row => ({...row,
      themeRegime:themeByKey.get(`${row.boardType}:${row.code || row.name}`) || null}));
    result.weakSectors = (result.weakSectors || []).map(row => ({...row,
      themeRegime:themeByKey.get(`${row.boardType}:${row.code || row.name}`) || null}));
    result.marketCapitalFlow = computeMarketCapitalFlow(result.sectors, outcomeQuotes, result.indices || [], result.turnover);
    result.intradayWatch = require('./lib/intraday-watch').watchlist(outcomeQuotes,
      result.sectors.filter(s=>hasDirectSectorFlow(s,result.tradeDate)));
    const sentimentPreviousDays = rotationHistory
      .filter(row => row?.tradeDate && row.tradeDate < result.tradeDate && row.breadth)
      .sort((a, b) => String(b.tradeDate).localeCompare(String(a.tradeDate)))
      .slice(0, 5)
      .map(row => {
        const up = Number(row.breadth?.up || 0);
        const down = Number(row.breadth?.down || 0);
        const active = up + down;
        return { tradeDate: row.tradeDate, upRatioPct: active > 0 ? roundMetric(up / active * 100, 1) : null };
      });
    result.marketSentiment = buildMarketSentiment({
      breadth: result.breadth,
      limits: result.limits,
      limitUpSentiment: result.marketRegime?.limitUpSentiment,
      marketCapitalFlow: result.marketCapitalFlow,
      indices: result.indices || [],
      previousDays: sentimentPreviousDays
    });
    outcomeProfile = summarizeRecommendationOutcomes(mergeRecommendationOutcomeBenchmarks(
      mergeRecommendationOutcomeQuotes(favoriteOutcomes, outcomeQuotes), result.indices || [], result.sectors), {requireFreshQuote:true});
    feedbackSignature = outcomeProfile.signature;
    const hasDirectSectorCapital = result.sectors.some(item => !item.capitalEstimated && !item.capitalStale && finiteNumber(item.mainNetInflow) !== null);
    const marketRegimeSignature = [result.marketRegime?.key, result.marketRegime?.riskLevel,
      result.marketRegime?.allowNewEntry, result.marketRegime?.recovery?.count,
      result.observationPhase?.phase, result.marketSentiment?.cycle, result.marketSentiment?.strategyGate?.quadrant,
      result.marketCapitalFlow?.state, ...(result.marketRegime?.strongSectors || [])].join('|');
    reuseRecommendations = !force && recommendationCache?.dataContractVersion === STRATEGY_DATA_CONTRACT_VERSION
      && canReuseMarketRecommendations(recommendationCache, { feedbackSignature, hasDirectSectorCapital, marketRegimeSignature });
    const [recommendationsResult, newsResult] = await Promise.allSettled([
      reuseRecommendations ? Promise.resolve(null) : (async () => buildMarketRecommendations(snapshotResult.value.quotes, force, outcomeProfile, {
        indices: result.indices || [], overseas: result.overseas,
        marketNewsContext: await marketNewsContextPromise,
        sectors:result.sectors || [], marketRegime:result.marketRegime,
        limits: result.limits,
        marketCapitalFlow: result.marketCapitalFlow,
        marketSentiment: result.marketSentiment,
        policyBenchmarkHistories: result.policyBenchmarkHistories,
        observationPhase:result.observationPhase, snapshotId:result.snapshotId
      }, onProgress))(),
      newsPromise
    ]);
    if (recommendationsResult.status === 'fulfilled' && recommendationsResult.value) {
      result.recommendations = recommendationsResult.value.recommendations;
      result.backgroundCandidates = recommendationsResult.value.backgroundCandidates;
      result.planTrackingCandidates = recommendationsResult.value.planTrackingCandidates;
      result.recommendationsComputed = true;
      result.momentumRecommendations = recommendationsResult.value.momentumRecommendations;
      result.dragonWatch = recommendationsResult.value.dragonWatch;
      await require('./lib/dragon-paper').freeze(dataRootPath(),result.dragonWatch?.[0]?.tradeDate,result.dragonWatch)
        .catch(e=>appendLogLine({type:'warn',action:'dragon_paper_freeze',message:e.message}));
      result.shortReboundCandidates = recommendationsResult.value.shortReboundCandidates;
      result.shortReboundWatchCandidates = recommendationsResult.value.shortReboundWatchCandidates;
      result.shortReboundHistory = recommendationsResult.value.shortReboundHistory;
      result.themeFirstBoard = recommendationsResult.value.themeFirstBoard;
      result.recommendationCoverage = recommendationsResult.value.coverage;
      result.recommendationCoverage.marketRegimeSignature = marketRegimeSignature;
      if (result.recommendationCoverage.fundFlowErrors?.length) {
        result.warnings.push(`部分候选每日资金明细未取得；真实多日汇总 ${result.recommendationCoverage.fundFlowAggregate || 0} 只，量价代理 ${result.recommendationCoverage.fundFlowEstimated || 0} 只，不推算每日流入天数`);
      }
      result.recommendationsFetchedAt = new Date().toISOString();
    } else if (reuseRecommendations) {
      restoreCachedMarketRecommendations(result, recommendationCache, snapshotResult.value.quotes, {reuse:true});
      result.backgroundCandidates = recommendationCache.backgroundCandidates || [];
      result.recommendationsFetchedAt = recommendationCache.recommendationsFetchedAt || recommendationCache.fetchedAt;
      result.recommendationCoverage.cachedFallback = false;
      delete result.recommendationFallback;
    }
    else result.errors.push(`技术形态候选分析失败：${recommendationsResult.reason?.message || recommendationsResult.reason}`);
    if (newsResult.status === 'fulfilled') {
      result.newsContext = summarizeNews(newsResult.value.news, '', { ...newsResult.value, scope:'market', lifecycleKey:'market' });
      result.newsStatus = {source:newsResult.value.source,fetchedAt:newsResult.value.fetchedAt,
        stale:Boolean(newsResult.value.stale),cached:Boolean(newsResult.value.cached),reason:''};
      const newsIssues = classifyMarketNewsIssues(newsResult.value);
      result.errors.push(...newsIssues.errors);
      result.warnings.push(...newsIssues.warnings);
    }
    else {
      const reason = `大盘消息获取失败：${newsResult.reason?.message || newsResult.reason}`;
      result.newsStatus = {source:'',fetchedAt:null,stale:false,cached:false,reason};
      result.errors.push(reason);
    }
  } else {
    result.errors.push(`全市场行情失败：${snapshotResult.reason?.message || snapshotResult.reason}`);
  }
  result.indices ||= [];
  result.overseas ||= assessGlobalMarketContext([]);
  result.breadth ??= null;
  result.sectors ||= [];
  result.weakSectors ||= [];
  result.fundSectors ||= [];
  result.activeStocks ||= [];
  result.recommendations ||= [];
  result.momentumRecommendations ||= [];
  result.shortReboundCandidates ||= [];
  result.shortReboundWatchCandidates ||= [];
  result.shortReboundHistory ||= [];
  result.themeFirstBoard ||= null;
  const restoredRecommendations = restoreCachedMarketRecommendations(result, previousOverview, snapshotResult.value?.quotes || []);
  const themesByCode = new Map();
  for (const sector of result.sectors) {
    for (const code of sector.memberCodes || []) {
      if (!themesByCode.has(code)) themesByCode.set(code, []);
      if (sector.themeRegime) themesByCode.get(code).push({themeId:sector.themeRegime.themeId,
        name:sector.themeRegime.name,boardType:sector.themeRegime.boardType,
        phase:sector.themeRegime.phase,state:sector.themeRegime.state,
        capital:sector.themeRegime.capital,unknownReasons:sector.themeRegime.unknownReasons,
        episodeId:sector.themeRegime.episodeId,observedDays:sector.themeRegime.observedDays,
        consecutiveVerifiedDays:sector.themeRegime.consecutiveVerifiedDays,
        catalystEvidence:(sector.themeRegime.catalystEvidence || []).map(item=>({...item,code})),shadowOnly:true});
    }
  }
  const withThemeEvidence = item => ({...item,themeRegimes:themesByCode.get(item.code) || []});
  result.recommendations = result.recommendations.map(withThemeEvidence);
  result.momentumRecommendations = result.momentumRecommendations.map(withThemeEvidence);
  result.shortReboundCandidates = result.shortReboundCandidates.map(withThemeEvidence);
  result.shortReboundWatchCandidates = result.shortReboundWatchCandidates.map(withThemeEvidence);
  result.shortReboundHistory = result.shortReboundHistory.map(withThemeEvidence);
  if (restoredRecommendations) result.warnings.push(`技术形态候选本轮未生成，已回退最近一次成功推荐（${result.recommendations.length}只）`);
  result.recommendationCoverage ||= { scanned: snapshotResult.value?.quotes?.length || 0, prefiltered: 0, analyzed: 0, industries: 0, directoryAvailable: false };
  result.newsContext ||= summarizeNews([]);
  result.limits ??= null;
  result.turnover ??= null;
  result.components = buildMarketComponents(result,{expectedMarketCount:result.snapshotCoverage?.expectedCount});
  result.analysis = marketAnalysis(result);
  result.source = ['腾讯指数', result.overseas.available ? result.overseas.source : '', snapshotResult.status === 'fulfilled' ? '腾讯全市场行情' : '', result.sectorCapital?.source || (result.sectors.length ? '全市场细分行业轮动估算' : '')].filter(Boolean).join(' + ');
  result.elapsedMs = Date.now() - startedAt;
  if (!result.indices.length && !result.sectors.length) {
    if (previousOverview?.indices?.length || previousOverview?.sectors?.length) {
      const fallback = {
        ...previousOverview,
        cached: true,
        cachedFallback: true,
        refreshFailed:true,
        refreshComponents:result.components,
        warnings:[...new Set(result.warnings || [])],
        errors:[...new Set([...result.errors,'本轮大盘接口均不可用，已显示最近一次成功数据'])],
        components:Object.fromEntries(Object.entries(previousOverview.components || {}).map(([key,value]) => [key,{
          ...value,status:['empty','unavailable','not-applicable'].includes(value?.status) ? value.status : 'stale',
          reason:`本轮刷新失败，显示${value?.sourceObservedAt || value?.fetchedAt || '最近一次'}历史数据`
        }]))
      };
      fallback.recommendations = (fallback.recommendations || [])
        .map(item => ({ ...deactivateCachedRecommendation(item), industry: resolveRecommendationIndustry(item) }))
        .filter(item => item.industry !== '行业待确认')
        .map(attachRecommendationMetadata);
      fallback.momentumRecommendations = [];
      fallback.dragonWatch = [];
      fallback.shortReboundCandidates = [];
      fallback.shortReboundWatchCandidates = [];
      fallback.shortReboundHistory = [];
      if (fallback.recommendationCoverage?.modelVersion !== RECOMMENDATION_MODEL_VERSION) {
        fallback.momentumRecommendations = [];
        fallback.recommendationCoverage = {
          ...(fallback.recommendationCoverage || {}),
          momentumCandidates:null,
          momentumQualified:null,
          momentumUnavailableReason:'最近成功推荐属于旧模型，方案B需要重新计算'
        };
      }
      marketOverviewCache = { savedAt: Date.now(), value: fallback };
      return fallback;
    }
    throw new Error(result.errors.join('；') || '大盘数据源均未返回数据');
  }
  result.inputCutoffAt = new Date().toISOString();
  result.dataContractVersion = STRATEGY_DATA_CONTRACT_VERSION;
  result.implementationVersion = IMPLEMENTATION_VERSION;
  result.planContractVersion = PLAN_CONTRACT_VERSION;
  result.parameterVersion = result.recommendationCoverage?.parameterVersion || RECOMMENDATION_MODEL_VERSION;
  if (result.recommendationsComputed) await attachEntryPlanLifecycle(result);
  const updatedRotationHistory = updateMarketRotationHistory(rotationHistory, result);
  const dayPath = updatedRotationHistory.find(row=>row.tradeDate === result.tradeDate);
  result.marketPath = dayPath ? {snapshots:dayPath.snapshots || [],anchors:dayPath.anchors || {},
    peakBreadth:dayPath.peakBreadth || null,continuousPeakBreadth:dayPath.continuousPeakBreadth || null} : null;
  const cacheWrites = await Promise.allSettled([
    writeDiskCache('market-rotation-history', updatedRotationHistory),
    writeDiskCache('market-overview', compactMarketOverviewForCache(result))
  ]);
  if (cacheWrites.some(write => write.status === 'rejected'))
    result.warnings.push('本次大盘缓存未完整保存，重启后可能需要重新获取数据');
  marketOverviewCache = { savedAt: Date.now(), value: result };
  return result;
}

function decodeJsEscapes(text) {
  return String(text || '').replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)));
}

async function fetchTencentSmartbox(keyword) {
  const input = String(keyword || '').trim();
  if (!input) return [];
  const text = await getText(`https://smartbox.gtimg.cn/s3/?q=${encodeURIComponent(input)}&t=all`, { Referer: 'https://gu.qq.com/' });
  const body = (text.match(/v_hint="([\s\S]*?)";?/) || [])[1] || '';
  if (!body || body === 'N') return [];
  return uniqueStocks(body.split('^').map(part => {
    const cols = part.split('~');
    return {
      market: cols[0] || '',
      code: String(cols[1] || '').slice(-6),
      name: cleanStockName(decodeJsEscapes(cols[2] || '')),
      securityType: cols[4] || '',
      source: '腾讯股票搜索'
    };
  })).filter(item => /^\d{6}$/.test(item.code) && item.name);
}

function uniqueStocks(items) {
  const seen = new Set();
  return items.map(item => ({
    ...item,
    code: String(item.code || '').slice(-6),
    name: cleanStockName(item.name)
  })).filter(item => {
    if (!/^\d{6}$/.test(item.code) || !item.name || seen.has(item.code)) return false;
    seen.add(item.code);
    return true;
  });
}

function cleanStockName(name) {
  return String(name || '')
    .replace(/[\x00-\x1f]/g, '')
    .replace(/[^\u4e00-\u9fa5A-Za-z0-9*ＳＴST.-]/g, '')
    .trim();
}

async function fetchStockDirectory() {
  if (stockDirectoryCache && Date.now() - stockDirectoryFetchedAt < 6 * 60 * 60 * 1000) return stockDirectoryCache;
  try {
    const fields = 'f12,f14,f13,f100,f102';
    const fs = 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23';
    const buildUrl = page => `https://push2.eastmoney.com/api/qt/clist/get?pn=${page}&pz=100&po=1&np=1&ut=bd1d9ddb04089700cf9c27f6f7426281&fltt=2&invt=2&fid=f12&fs=${encodeURIComponent(fs)}&fields=${fields}&_=${Date.now()}`;
    const result = await fetchEastmoneyPages(buildUrl);
    const fresh = uniqueStocks(result.rows.map(r => ({
      code: String(r.f12 || ''),
      name: r.f14 || '',
      market: String(r.f13 || ''),
      industry: cleanStockName(r.f100 || ''),
      area: cleanStockName(r.f102 || ''),
      securityType: 'A股'
    }))).filter(x => /^\d{6}$/.test(x.code) && x.name);
    const previous = result.errors.length ? readDiskCache('stock-directory') || [] : [];
    const merged = new Map(previous.map(item => [item.code, item]));
    fresh.forEach(item => {
      const cached = merged.get(item.code) || {};
      merged.set(item.code, { ...cached, ...item, industry: cleanStockName(item.industry) || cleanStockName(cached.industry) });
    });
    stockDirectoryCache = uniqueStocks([...merged.values()]);
    stockDirectoryFetchedAt = Date.now();
    writeDiskCache('stock-directory', stockDirectoryCache);
    appendLogLine({ type: result.errors.length ? 'warn' : 'info', message: 'A股完整目录分页加载完成', action: 'stock_directory_pages', detail: { count: stockDirectoryCache.length, expected: result.total, pages: result.pageCount, errors: result.errors } });
    return stockDirectoryCache;
  } catch (err) {
    const cached = stockDirectoryCache?.length ? stockDirectoryCache : readDiskCache('stock-directory');
    if (cached?.length) {
      stockDirectoryCache = cached;
      stockDirectoryFetchedAt = Date.now();
      appendLogLine({ type: 'warn', message: 'A股目录接口失败，已使用本地缓存', action: 'stock_directory_cache_used', detail: { count: cached.length, error: err.message || String(err) } });
      return cached;
    }
    throw err;
  }
}

async function fetchBoardDirectory() {
  if (boardDirectoryCache && Date.now() - boardDirectoryFetchedAt < 6 * 60 * 60 * 1000) return boardDirectoryCache;
  const fields = 'f12,f14,f3,f20,f62';
  const boards = [];
  const errors = [];
  for (const boardFilter of ['m:90+t:2', 'm:90+t:3']) {
    try {
      const buildUrl = page => `https://push2.eastmoney.com/api/qt/clist/get?pn=${page}&pz=100&po=1&np=1&fltt=2&invt=2&fid=f3&fs=${encodeURIComponent(boardFilter)}&fields=${fields}&_=${Date.now()}`;
      const result = await fetchEastmoneyPages(buildUrl, 15);
      result.rows.forEach(row => {
        const code = String(row.f12 || '');
        const name = cleanStockName(row.f14);
        if (/^BK\d{4}$/.test(code) && name) boards.push({ code, name, source: '东方财富板块列表' });
      });
      errors.push(...result.errors.map(error => `${boardFilter} ${error}`));
    } catch (err) {
      errors.push(err.message || String(err));
    }
  }
  if (!boards.length && errors.length) {
    const cached = boardDirectoryCache?.length ? boardDirectoryCache : readDiskCache('board-directory');
    if (cached?.length) {
      boardDirectoryCache = cached;
      boardDirectoryFetchedAt = Date.now();
      appendLogLine({ type: 'warn', message: '板块目录接口失败，已使用本地缓存', action: 'board_directory_cache_used', detail: { count: cached.length, errors } });
      return cached;
    }
    throw new Error(`板块列表获取失败：${errors.join('；')}`);
  }
  const previous = errors.length ? readDiskCache('board-directory') || [] : [];
  boardDirectoryCache = [...new Map([...boards, ...previous].map(board => [board.code, board])).values()];
  boardDirectoryFetchedAt = Date.now();
  writeDiskCache('board-directory', boardDirectoryCache);
  appendLogLine({ type: errors.length ? 'warn' : 'info', message: '完整板块目录分页加载完成', action: 'board_directory_pages', detail: { count: boardDirectoryCache.length, errors } });
  return boardDirectoryCache;
}

async function fetchBoardStocks(board) {
  const cacheName = `board-stocks-${board.code}`;
  try {
    const fields = 'f12,f14,f13,f2,f3,f4,f5,f6,f15,f16,f17,f18,f20,f21,f62,f184';
    const buildUrl = page => `https://82.push2.eastmoney.com/api/qt/clist/get?pn=${page}&pz=100&po=1&np=1&fltt=2&invt=2&fid=f3&fs=${encodeURIComponent(`b:${board.code}`)}&fields=${fields}&_=${Date.now()}`;
    let result;
    try {
      result = await fetchEastmoneyPages(buildUrl, 6);
    } catch (primaryError) {
      result = await fetchEastmoneyPages(page => buildUrl(page).replace('82.push2.eastmoney.com', 'push2.eastmoney.com'), 6);
      result.errors.unshift(`82.push2.eastmoney.com: ${primaryError.message || primaryError}`);
    }
    let rows = uniqueStocks(result.rows.map(row => ({
      code: String(row.f12 || ''),
      name: row.f14 || '',
      market: String(row.f13 || ''),
      securityType: 'A股',
      sector: `线上板块 / ${board.name}`,
      source: `东方财富板块成分：${board.name}`
    }))).filter(isLikelyAStock);
    if (result.errors.length) rows = uniqueStocks([...rows, ...(readDiskCache(cacheName) || [])]);
    writeDiskCache(cacheName, rows);
    if (result.errors.length) appendLogLine({ type: 'warn', message: '板块成分页部分失败', action: 'board_stock_pages_partial', detail: { board: board.name, boardCode: board.code, count: rows.length, errors: result.errors } });
    return rows;
  } catch (err) {
    const cached = readDiskCache(cacheName);
    if (cached?.length) {
      appendLogLine({ type: 'warn', message: '板块成分接口失败，已使用本地缓存', action: 'board_stocks_cache_used', detail: { board: board.name, boardCode: board.code, count: cached.length, error: err.message || String(err) } });
      return cached;
    }
    throw err;
  }
}

async function searchStocksInternal(keyword) {
  const input = String(keyword || '').trim();
  if (!input) return { results: [], errors: [], source: '' };
  const errors = [];
  const entities = extractCommandEntities(input);
  if (['高铁', '铁路'].includes(entities.facility) && entities.locationParts.length >= 2) {
    const results = entityFallbackForCommand(input);
    if (results.length) return { results, errors, source: '线路与铁路产业链关系图谱' };
  }
  try {
    const results = (await fetchTencentSmartbox(input))
      .filter(item => /GP-A|A股/i.test(item.securityType || '') || allowsFundResults(input) && isTradableCandidate(item, true))
      .slice(0, 20);
    if (results.length) return { results, errors, source: '腾讯股票搜索' };
    errors.push('腾讯股票搜索返回空结果');
  } catch (err) {
    errors.push(`腾讯股票搜索失败：${err.message || err}`);
  }

  try {
    const url = `https://searchapi.eastmoney.com/api/suggest/get?input=${encodeURIComponent(input)}&type=14&token=D43BF722C8E33BD240066A6A1B24AE28&count=10`;
    const json = await getJsonWithRetry(url, 1);
    const items = json?.QuotationCodeTable?.Data || json?.data || [];
    const results = uniqueStocks(items.map(item => ({
      code: String(item.Code || item.code || '').slice(-6),
      name: item.Name || item.name || '',
      market: item.MktNum || item.market || '',
      securityType: item.SecurityTypeName || item.securityType || 'A股'
    })));
    if (results.length) return { results, errors, source: '东方财富搜索' };
    errors.push('东方财富搜索返回空结果');
  } catch (err) {
    errors.push(`东方财富搜索失败：${err.message || err}`);
  }

  try {
    const directory = await fetchStockDirectory();
    const results = uniqueStocks([...directory, ...fallbackStocks])
      .filter(item => item.name.includes(input) || item.code.includes(input))
      .slice(0, 20);
    if (results.length) return { results, errors, source: '东方财富A股列表' };
    errors.push('A股列表匹配为空');
  } catch (err) {
    errors.push(`A股列表搜索失败：${err.message || err}`);
  }

  try {
    const url = `http://suggest3.sinajs.cn/suggest/type=11,12,13,14,15&key=${encodeURIComponent(input)}&name=suggestdata`;
    const text = await getText(url, { Referer: 'http://finance.sina.com.cn/' }, 'gb18030');
    const body = text.split('"')[1] || '';
    const results = uniqueStocks(body.split(';').map(part => {
      const cols = part.split(',');
      const code = (part.match(/\b\d{6}\b/) || [''])[0];
      const fallback = fallbackStocks.find(x => x.code === code);
      const name = cols.find(x => /[\u4e00-\u9fa5]/.test(x)) || fallback?.name || code;
      return {code, name, market: cols[0] || '', securityType: 'A股'};
    })).slice(0, 10);
    if (results.length) return { results, errors, source: '新浪搜索' };
    errors.push('新浪搜索返回空结果');
  } catch (fallbackErr) {
    errors.push(`新浪搜索失败：${fallbackErr.message || fallbackErr}`);
  }

  const localResults = uniqueStocks(fallbackStocks.filter(item => item.name.includes(input) || item.code.includes(input)));
  if (localResults.length) return { results: localResults, errors, source: '内置兜底列表' };
  return { results: [], errors, source: '' };
}

const industryAliases = {
  AI: ['人工智能', '大模型', 'AI应用'],
  半导体: ['晶圆', '封测', '半导体设备', '集成电路'],
  芯片: ['国产芯片', 'AI芯片'],
  白酒: ['喝酒', '酒类', '酿酒'],
  猪肉: ['生猪', '生猪养殖', '猪饲料', '屠宰', '肉制品', '畜牧'],
  碳积分: ['碳交易', '碳中和', '碳排放', '环保', '节能', '林业', '绿电'],
  碳交易: ['碳积分', '碳中和', '碳排放', '环保', '节能', '绿电'],
  碳中和: ['碳交易', '碳排放', '环保', '节能', '新能源', '绿电'],
  算力: ['算力租赁', '智算中心', '数据中心', '云计算', '服务器', 'IDC', '液冷', '光模块', 'CPO'],
  新能源车: ['新能源', '汽车', '整车'],
  锂电池: ['锂电', '电池'],
  储能: ['电池', '逆变器', '新能源', '电力设备'],
  光伏: ['组件', '逆变器', '硅料', '太阳能'],
  风电: ['风力发电', '海上风电', '电力设备'],
  低空经济: ['低空', '无人机', 'eVTOL'],
  消费电子: ['手机', '果链', '手机产业链', '面板', '可穿戴', '智能终端'],
  电脑: ['个人电脑', 'PC', '笔记本', '电脑产业链'],
  软件: ['信创', '操作系统', '办公软件', '金融IT'],
  互联网: ['互联网金融', '云游戏'],
  港口海运: ['港口', '海运', '航运', '港口航运'],
  粮食: ['农业', '种业', '粮油', '农产品'],
  农业: ['粮食', '种业', '养殖', '农产品'],
  食品饮料: ['白酒', '啤酒', '乳业', '调味品', '休闲食品'],
  医药: ['医疗', '创新药', '医疗器械', '中药'],
  医疗: ['医药', '医疗器械', '创新药', '医院', '中药'],
  证券: ['券商'],
  银行: ['金融', '城商行', '农商行'],
  保险: ['金融', '非银金融'],
  有色: ['有色金属', '金属', '黄金', '铜'],
  稀土: ['有色金属', '稀土永磁', '小金属'],
  煤炭: ['煤炭开采', '焦煤', '动力煤', '煤化工'],
  钢铁: ['普钢', '特钢', '金属材料'],
  化工: ['基础化工', '化学制品', '煤化工', '氟化工'],
  房地产: ['地产', '物业', '建筑材料'],
  家电: ['白电', '小家电', '厨电'],
  传媒: ['游戏', '影视', '广告营销'],
  游戏: ['传媒', '云游戏', '互联网'],
  纳斯达克: ['纳指', '纳斯达克100', '纳指100'],
  纳指: ['纳斯达克', '纳斯达克100', '纳指100'],
  军工: ['国防军工', '航空', '航天', '船舶'],
  机器人: ['工业机器人', '自动化设备', '减速器'],
  电力: ['电网', '发电', '核电', '水电', '绿电'],
  高铁: ['铁路', '高速铁路', '铁路基建', '轨道交通', '动车组', '列车控制', '铁路信号', '铁路供电', '铁路运维'],
  铁路: ['高铁', '铁路基建', '轨道交通', '铁路装备', '铁路信号', '铁路运维'],
  机场: ['民航机场', '机场运营', '机场建设', '机场设备', '空港', '临空经济', '航空物流', '航站楼', '飞行区']
};

const entityRelationFallbacks = {
  机场: [
    { code: '000089', name: '深圳机场', sector: '机场运营 / 粤港澳大湾区', relation: '机场运营与区域机场群' },
    { code: '600004', name: '白云机场', sector: '机场运营 / 广东机场集团', relation: '机场运营与广东区域机场体系' },
    { code: '600009', name: '上海机场', sector: '机场运营', relation: '机场运营龙头' },
    { code: '600515', name: '海南机场', sector: '机场运营 / 临空产业', relation: '机场设施与临空产业运营' },
    { code: '002542', name: '中化岩土', sector: '机场建设 / 低空通航', relation: '机场场道施工与通用机场全生命周期' }
  ],
  高铁: [
    { code: '601390', name: '中国中铁', sector: '高铁产业链 / 线路土建', relation: '铁路勘察设计、施工和基础设施建设通用产业链' },
    { code: '601186', name: '中国铁建', sector: '高铁产业链 / 线路土建', relation: '铁路工程承包和基础设施建设通用产业链' },
    { code: '601766', name: '中国中车', sector: '高铁产业链 / 动车组', relation: '动车组及轨道交通装备通用产业链' },
    { code: '688187', name: '时代电气', sector: '高铁产业链 / 牵引系统', relation: '轨道交通牵引变流和控制系统通用产业链' },
    { code: '688569', name: '铁科轨道', sector: '高铁产业链 / 轨道部件', relation: '高速铁路扣件等轨道结构产品通用产业链' },
    { code: '603508', name: '思维列控', sector: '高铁产业链 / 列车控制', relation: '铁路列车运行控制及安全监测通用产业链' },
    { code: '002296', name: '辉煌科技', sector: '高铁产业链 / 信号监测', relation: '铁路信号和通信监测通用产业链' },
    { code: '300011', name: '鼎汉技术', sector: '高铁产业链 / 供电设备', relation: '轨道交通电源和车辆电气装备通用产业链' },
    { code: '000008', name: '神州高铁', sector: '高铁产业链 / 运营维护', relation: '轨道交通运营检修和智能运维通用产业链' }
  ],
  铁路: [
    { code: '601390', name: '中国中铁', sector: '铁路产业链 / 线路土建', relation: '铁路勘察设计、施工和基础设施建设通用产业链' },
    { code: '601186', name: '中国铁建', sector: '铁路产业链 / 线路土建', relation: '铁路工程承包和基础设施建设通用产业链' },
    { code: '601766', name: '中国中车', sector: '铁路产业链 / 车辆装备', relation: '铁路车辆及轨道交通装备通用产业链' },
    { code: '000008', name: '神州高铁', sector: '铁路产业链 / 运营维护', relation: '轨道交通运营检修和智能运维通用产业链' }
  ],
  惠州: [
    { code: '000089', name: '深圳机场', sector: '区域关联 / 深圳第二机场', relation: '惠州机场定位服务深圳及大湾区机场群' },
    { code: '002542', name: '中化岩土', sector: '机场建设 / 通航', relation: '机场建设与通航业务关联' },
    { code: '000592', name: '平潭发展', sector: '间接关联 / 名称实体待核验', relation: '名称含平潭但地域并非惠州平潭镇，仅作为用户指定的间接关联并明确提示核验' }
  ],
  大连: [
    { code: '605598', name: '上海港湾', sector: '大连金州湾机场 / 地基处理', relation: '联合体中标大连金州湾国际机场航站区深层地基处理工程' },
    { code: '601800', name: '中国交建', sector: '大连金州湾机场 / 基础设施', relation: '公开年报披露中标大连新机场通道及深层地基处理工程' },
    { code: '601668', name: '中国建筑', sector: '大连金州湾机场 / 航站楼建设', relation: '旗下中建八局等联合体中标航站楼、楼前高架桥及附属设施工程' },
    { code: '601186', name: '中国铁建', sector: '大连金州湾机场 / 进场交通', relation: '旗下单位参与机场进场路高架桥、下穿通道及附属设施工程' }
  ]
};

const specificIndustryRelations = {
  算力租赁: [
    { code:'603629', name:'利通电子', sector:'算力租赁 / 智算中心', relation:'算力租赁和智算中心业务关联' },
    { code:'603881', name:'数据港', sector:'算力租赁 / IDC', relation:'数据中心运营与算力基础设施' },
    { code:'300442', name:'润泽科技', sector:'智算中心 / 数据中心', relation:'智算中心和数据中心运营' },
    { code:'603887', name:'城地香江', sector:'算力租赁 / 数据中心', relation:'数据中心与算力服务关联' }
  ],
  智算中心: [
    { code:'300442', name:'润泽科技', sector:'智算中心 / 数据中心', relation:'智算中心和数据中心运营' },
    { code:'603629', name:'利通电子', sector:'算力租赁 / 智算中心', relation:'算力租赁和智算中心业务关联' }
  ]
};

function specificIndustryFallbackForCommand(command) {
  const input = String(command || '');
  return uniqueStocks(Object.entries(specificIndustryRelations).flatMap(([term, rows]) => input.includes(term) ? rows.map(item => ({
    ...item, securityType:'A股', source:'细分产业关系图谱补充', relevanceScore:110, relationEvidence:item.relation
  })) : []));
}

function extractCommandEntities(command) {
  const input = String(command || '').trim();
  const facility = ['机场', '港口', '医院', '园区', '电站', '水库', '铁路', '高铁', '地铁', '大桥', '矿山']
    .find(type => input.includes(type)) || '';
  const facilityIndex = facility ? input.indexOf(facility) : -1;
  const prefix = (facilityIndex >= 0 ? input.slice(0, facilityIndex) : '')
    .replace(/查找|寻找|搜索|生成|推荐|分析|股票|相关|A股/g, '');
  const locationParts = (prefix.match(/[\u4e00-\u9fa5]{2,8}/g) || []).flatMap(part => {
    if (part.length === 4) return [part.slice(0, 2), part.slice(2)];
    if (part.length <= 3) return [part];
    return [part.slice(0, 2), part.slice(-2)];
  });
  const relationTerms = facility === '机场'
    ? ['机场运营', '机场建设', '飞行区', '航站楼', '空港交通', '航空物流', '临空经济', '低空通航']
    : facility === '高铁' || facility === '铁路'
      ? ['铁路基建', '线路土建', '动车组', '轨道部件', '牵引系统', '列车控制', '铁路信号', '供电设备', '运营维护']
      : [];
  return { facility, locationParts:[...new Set(locationParts)], relationTerms };
}

function entityFallbackForCommand(command) {
  const entities = extractCommandEntities(command);
  if (!entities.facility) return [];
  const locationRows = entities.locationParts.flatMap(location => entityRelationFallbacks[location] || []);
  const rows = locationRows.length ? [...locationRows] : [...(entityRelationFallbacks[entities.facility] || [])];
  const routeLabel = !locationRows.length && ['高铁', '铁路'].includes(entities.facility) && entities.locationParts.length >= 2
    ? `${entities.locationParts[0]}—${entities.locationParts[1]}${entities.facility}` : '';
  return uniqueStocks(rows.map(item => ({
    ...item,
    sector: routeLabel ? `${routeLabel} / ${item.sector.split('/').slice(-1)[0].trim()}` : item.sector,
    securityType:'A股', source:'实体关系图谱补充',
    relevanceScore: item.sector.includes('间接关联') ? 55 : 95,
    relationEvidence: routeLabel
      ? `${routeLabel}按高铁通用产业链关联；${item.relation}，不代表已确认参与或中标该线路项目`
      : item.relation
  })));
}

function cleanCommandSubject(text) {
  return String(text || '')
    .replace(/AI选/ig, 'AI')
    .replace(/A股|股票|整个|全行业|全产业链|行业|板块|概念|产业链|产业|相关|公司|标的/g, '')
    .replace(/从下游到上游|从上游到下游|上下游|上游|中游|下游/g, '')
    .replace(/查找|寻找|搜索|生成|更新|按照|类型|分区|列出|筛选|推荐|分析|描述|龙头|待突破|已突破|重点关注|待回调|当前价格|最新情况|原因/g, '')
    .replace(/[，。、“”‘’：:；;,.!?！？\s]/g, '')
    .replace(/^全|全$/g, '')
    .trim();
}

function extractCommandSubject(command) {
  const input = String(command || '').trim();
  const patterns = [
    /(?:查找|寻找|搜索|生成)?\s*A?股?\s*(?:整个)?\s*([\u4e00-\u9fa5A-Za-z0-9]{2,16}?)(?:整个)?(?:行业|板块|概念|产业链)/i,
    /(?:查找|寻找|搜索|生成)\s*([\u4e00-\u9fa5A-Za-z0-9]{2,16}?)(?:行业|板块|概念|产业链)/i,
    /([\u4e00-\u9fa5A-Za-z0-9]{2,16}?)(?:行业|板块|概念|产业链)/i
  ];
  for (const pattern of patterns) {
    const match = input.match(pattern);
    const subject = cleanCommandSubject(match?.[1]);
    if (subject && subject.length >= 2) return subject;
  }
  const cleaned = cleanCommandSubject(input);
  return cleaned.match(/[\u4e00-\u9fa5A-Za-z0-9]{2,12}/)?.[0] || cleaned.slice(0, 12);
}

function detectIndustryKeys(input) {
  const lower = input.toLowerCase();
  const allKeys = [...new Set([...Object.keys(industryFallbacks), ...Object.keys(industryAliases)])];
  const directKeys = allKeys.filter(key => input.includes(key) || (key === 'AI' && lower.includes('ai')));
  if (directKeys.length) return directKeys;
  return allKeys.filter(key => (industryAliases[key] || []).some(alias => input.includes(alias) || lower.includes(alias.toLowerCase())));
}

function buildIndustryTerms(command) {
  const input = String(command || '').trim();
  const terms = new Set();
  const subject = extractCommandSubject(input);
  const industryKeys = detectIndustryKeys(input);
  const explicitCodes = input.match(/\b\d{6}\b/g) || [];
  const entities = extractCommandEntities(input);

  if (subject) terms.add(subject);
  const expansionKeys = industryKeys.includes('AI') && industryKeys.length > 1
    ? industryKeys.filter(key => key !== 'AI')
    : industryKeys;
  expansionKeys.forEach(key => {
    terms.add(key);
    (industryAliases[key] || []).forEach(alias => terms.add(alias));
  });
  const broadAiTerms = new Set(['AI', ...(industryAliases.AI || [])]);
  subjectVariants(subject)
    .filter(term => !(industryKeys.includes('AI') && expansionKeys.length && !expansionKeys.includes('AI') && broadAiTerms.has(term)))
    .forEach(term => terms.add(term));

  explicitCodes.forEach(code => terms.add(code));
  if(entities.facility) terms.add(entities.facility);
  entities.locationParts.forEach(location => terms.add(location));
  entities.relationTerms.forEach(term => terms.add(term));

  if (!industryKeys.length) {
    const stopWords = /查找|寻找|搜索|生成|更新|股票|A股|整个|行业|产业链|产业|相关|按照|类型|分区|列出|龙头|待突破|已突破|重点关注|待回调|当前价格|最新情况|原因|上游|中游|下游|全部|所有/g;
    const cleaned = cleanCommandSubject(input.replace(stopWords, ' '));
    (cleaned.match(/[\u4e00-\u9fa5A-Za-z0-9]{2,8}/g) || [])
      .filter(term => term.length <= 8 && !/^\d+$/.test(term) && !['行业','产业','类型','分区'].includes(term))
      .slice(0, 3)
      .forEach(term => terms.add(term));
  }

  return { terms: [...terms].slice(0, 20), explicitCodes, industryKeys, subject, entities };
}

function subjectVariants(subject) {
  const s = cleanCommandSubject(subject);
  const variants = new Set();
  if (!s) return [];
  const known = {
    港口海运: ['港口', '海运', '航运', '港口航运'],
    粮食: ['粮食', '农业', '种业', '农产品'],
    医疗: ['医疗', '医药', '医疗器械', '创新药'],
    医药: ['医药', '医疗', '创新药', '医疗器械'],
    半导体: ['半导体', '芯片', '半导体设备', '封测'],
    光伏: ['光伏', '组件', '逆变器', '硅料'],
    软件: ['软件', '信创', '操作系统', '金融IT']
  };
  Object.entries(known).forEach(([key, list]) => {
    if (s.includes(key) || key.includes(s)) list.forEach(x => variants.add(x));
  });
  const aliasEntries = Object.entries(industryAliases);
  const directEntries = aliasEntries.filter(([key]) => s.includes(key) || key.includes(s));
  const matchedEntries = directEntries.length ? directEntries : aliasEntries.filter(([_key, list]) =>
    list.some(alias => s.includes(alias) || alias.includes(s)));
  matchedEntries.forEach(([key, list]) => {
    variants.add(key);
    list.slice(0, 5).forEach(x => variants.add(x));
  });
  if (s.length >= 4) {
    variants.add(s.slice(0, 2));
    variants.add(s.slice(-2));
  }
  return [...variants].filter(x => x && x !== s).slice(0, 5);
}

function isLikelyAStock(item) {
  const code = String(item.code || '');
  const name = cleanStockName(item.name);
  if (!/^\d{6}$/.test(code)) return false;
  if (/^(399|980)/.test(code)) return false;
  if (/指数|产业|ETF|基金|板块|概念|转债|债券/.test(name)) return false;
  return true;
}

function allowsFundResults(input) {
  return /ETF|QDII|LOF|纳指|纳斯达克|标普|恒生|中概|指数基金/.test(String(input || ''));
}

function isTradableCandidate(item, allowFund = false) {
  if (isLikelyAStock(item)) return true;
  if (!allowFund) return false;
  const code = String(item.code || '');
  const name = cleanStockName(item.name);
  const type = String(item.securityType || '');
  return /^\d{6}$/.test(code)
    && !/^(399|980)/.test(code)
    && /ETF|LOF|QDII|基金/.test(`${name} ${type}`)
    && !/指数$|板块|概念/.test(name);
}

function resultMatchesCommand(item, command, industryKeys) {
  const subject = extractCommandSubject(command);
  const name = cleanStockName(item.name);
  const text = `${name} ${item.sector || ''}`;
  const matchedKeys = industryKeys.includes('AI') && industryKeys.length > 1
    ? industryKeys.filter(key => key !== 'AI') : industryKeys;
  const specificSubject = subject.replace(/^AI/i, '');
  const hasIndustryQualifier = specificSubject.length >= 4
    && matchedKeys.some(key => specificSubject.includes(key) && specificSubject !== key);
  const entities = extractCommandEntities(command);
  if (entities.facility) {
    const mapped = entityFallbackForCommand(command);
    if (mapped.some(stock => stock.code === item.code || stock.name === name)) return true;
    const relationText = `${text} ${item.relationEvidence || ''}`;
    const locationMatched = !entities.locationParts.length || entities.locationParts.some(location => relationText.includes(location));
    const hasSpecificEvidence = Boolean(item.relationEvidence)
      || /公开资讯交叉识别|线上板块/.test(item.source || '')
      || /机场|空港/.test(name);
    return locationMatched && hasSpecificEvidence
      && [entities.facility, ...entities.relationTerms].some(term => relationText.includes(term))
      && !/航空公司|航线运营|航空运输|支线航空/.test(relationText);
  }
  if (!industryKeys.length) {
    if (/线上板块|A股目录行业匹配|行业词库/.test(item.source || '')) return true;
    return scoreSubjectText(subject, text, subjectVariants(subject)) >= 16;
  }
  if (hasIndustryQualifier && !`${text} ${item.relationEvidence || ''}`.includes(specificSubject)) {
    return specificIndustryFallbackForCommand(command).some(stock => stock.code === item.code);
  }
  if (matchedKeys.some(key => text.includes(key) || (industryAliases[key] || []).some(alias => text.includes(alias)))) return true;
  return [...fallbackForCommand(command), ...entityFallbackForCommand(command), ...specificIndustryFallbackForCommand(command)].some(stock => stock.code === item.code || stock.name === name);
}

function scoreBoard(board, subject, terms) {
  const name = cleanStockName(board.name);
  const cleanSubject = cleanCommandSubject(subject);
  let score = 0;
  if (cleanSubject && name === cleanSubject) score += 100;
  if (cleanSubject && name.includes(cleanSubject)) score += 80;
  if (cleanSubject && cleanSubject.includes(name)) score += 50;
  (terms || []).forEach(term => {
    const cleanTerm = cleanCommandSubject(term);
    if (cleanTerm && name.includes(cleanTerm)) score += 20;
  });
  return score;
}

function compactSubjectText(text) {
  return cleanCommandSubject(text)
    .replace(/股份|集团|有限|公司|行业|板块|概念/g, '')
    .toLowerCase();
}

function scoreSubjectText(subject, text, terms = []) {
  const s = compactSubjectText(subject);
  const t = compactSubjectText(text);
  if (!s || !t) return 0;
  let score = 0;
  if (t === s) score += 100;
  if (t.includes(s)) score += 70;
  if (s.includes(t) && t.length >= 2) score += 35;
  const chars = [...new Set(s.split(''))].filter(ch => /[\u4e00-\u9fa5A-Za-z0-9]/.test(ch));
  const hits = chars.filter(ch => t.includes(ch)).length;
  if (s.length >= 3 && hits >= Math.min(3, s.length)) score += hits * 8;
  terms.forEach(term => {
    const cleanTerm = compactSubjectText(term);
    if (cleanTerm && t.includes(cleanTerm)) score += 24;
  });
  return score;
}

async function findDirectoryStocksForSubject(subject, terms, errors) {
  try {
    const directory = await fetchStockDirectory();
    return uniqueStocks(directory.map(item => {
      const matchText = `${item.name} ${item.industry || ''} ${item.area || ''}`;
      return {
        ...item,
        sector: item.industry ? `线上A股目录 / ${item.industry}` : '线上A股目录 / 待确认',
        source: '东方财富A股目录行业匹配',
        score: scoreSubjectText(subject, matchText, terms)
      };
    }).filter(item => item.score >= 24)).slice(0, 60);
  } catch (err) {
    errors.push(`A股目录行业匹配失败：${err.message || err}`);
    return [];
  }
}

async function findBoardsForSubject(subject, terms, errors) {
  try {
    const boards = await fetchBoardDirectory();
    return boards
      .map(board => ({...board, score: scoreBoard(board, subject, terms)}))
      .filter(board => board.score >= 20)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8);
  } catch (err) {
    errors.push(`线上板块查找失败：${err.message || err}`);
    return [];
  }
}

function stripHtml(text) {
  return decodeXmlText(String(text || '').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .slice(0, 600000);
}

function parseBingWebResults(html) {
  return [...String(html || '').matchAll(/<li class="b_algo"[\s\S]*?<\/li>/g)].map(match => {
    const block = match[0];
    const anchor = block.match(/<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    return {
      link: decodeXmlText(anchor?.[1] || ''),
      title: stripHtml(anchor?.[2] || ''),
      summary: stripHtml(block),
      source: 'Bing网页搜索'
    };
  }).filter(item => /^https?:\/\//i.test(item.link) && item.title);
}

async function fetchBingWebResults(keyword) {
  const html = await getText(`https://cn.bing.com/search?q=${encodeURIComponent(keyword)}&setlang=zh-CN&count=10`, {
    'User-Agent': 'Mozilla/5.0',
    'Accept-Language': 'zh-CN,zh;q=0.9'
  });
  return parseBingWebResults(html);
}

async function fetchChineseSearchDocuments(keyword) {
  const html = await getText(`https://www.so.com/s?q=${encodeURIComponent(keyword)}`, {
    'User-Agent': 'Mozilla/5.0',
    'Accept-Language': 'zh-CN,zh;q=0.9'
  });
  return [...html.matchAll(/<li class="res-list">([\s\S]*?)<\/li>/g)]
    .map(match => ({ text: stripHtml(match[1]), source: '360网页搜索' }))
    .filter(document => document.text.length >= 40);
}

async function discoverStocksFromIndustryNews(subject, terms, errors) {
  let marketStocks = [];
  try {
    marketStocks = (await fetchTencentMarketSnapshot()).quotes;
  } catch (err) {
    errors.push(`全市场股票名称加载失败：${err.message || err}`);
    marketStocks = readDiskCache('tencent-stock-directory', 30 * 24 * 60 * 60 * 1000) || [];
    if (marketStocks.length) errors.push(`已使用本地全市场名称快照：${marketStocks.length}只`);
    else try {
      marketStocks = await fetchStockDirectory();
    } catch (err) {
      errors.push(`备用股票目录加载失败：${err.message || err}`);
    }
  }
  if (!marketStocks.length) return [];

  const compactSubject = compactSubjectText(subject);
  const allTerms = [...new Set([subject, ...terms.filter(term => term.length >= 2)])];
  const directlyRelated = allTerms.filter(term => {
    const compact = compactSubjectText(term);
    return compactSubject.includes(compact) || compact.includes(compactSubject);
  }).sort((a, b) => b.length - a.length);
  const queryTerms = [...new Set([subject, ...directlyRelated, ...allTerms.filter(term => term.length >= 3)])].slice(0, 5);
  const searchGroups = await Promise.allSettled(queryTerms.map(term => fetchBingWebResults(`A股 "${term}" 产业链 概念股 股票名单`)));
  const searchResults = searchGroups.flatMap(result => result.status === 'fulfilled' ? result.value : []);
  searchGroups.filter(result => result.status === 'rejected').forEach(result => errors.push(`产业资料搜索失败：${result.reason?.message || result.reason}`));
  const chineseSearchGroups = await Promise.allSettled(queryTerms.map(term => fetchChineseSearchDocuments(`${term} 核心股票 概念股 名单`)));
  const documents = [
    ...searchResults.map(item => ({ text: `${item.title} ${item.summary || ''}`, source: item.source })),
    ...chineseSearchGroups.flatMap(result => result.status === 'fulfilled' ? result.value : [])
  ];
  const pages = await Promise.allSettled(searchResults.slice(0, 8).map(item => getText(item.link, { 'User-Agent': 'Mozilla/5.0' })));
  pages.forEach((result, index) => {
    if (result.status === 'fulfilled') documents.push({ text: stripHtml(result.value), source: searchResults[index]?.source || '公开资讯' });
  });

  const longTerms = queryTerms.map(compactSubjectText).filter(term => term.length >= 3);
  const relevanceTerms = longTerms.length ? longTerms : queryTerms.map(compactSubjectText).filter(term => term.length >= 2);
  const compoundSubject = compactSubject.length >= 4;
  const trustedTerms = new Set([
    ...directlyRelated.map(compactSubjectText).filter(term => term.length >= 2),
    ...(compoundSubject ? [] : queryTerms.map(compactSubjectText).filter(term => term.length >= 4))
  ]);
  const platformCodes = /证券|券商|金融|互联网金融/.test(subject) ? new Set() : new Set(['300033', '300059']);
  const taxonomyTerms = new Set([
    ...Object.keys(industryAliases),
    ...Object.values(industryAliases).flat()
  ].map(compactSubjectText));
  const evidence = new Map();
  documents.forEach(document => {
    const compact = compactSubjectText(document.text);
    if (!relevanceTerms.some(term => compact.includes(term))) return;
    marketStocks.forEach(stock => {
      const name = cleanStockName(stock.name).replace(/^[*]?ST/i, '');
      const code = String(stock.code || '');
      if (platformCodes.has(code) || /ST|退/.test(stock.name)) return;
      const compactName = compactSubjectText(name);
      if (taxonomyTerms.has(compactName) && !relevanceTerms.includes(compactName)) return;
      const nameIndex = name.length >= 3 ? document.text.indexOf(name) : -1;
      const codeIndex = document.text.indexOf(code);
      const matchIndex = nameIndex >= 0 ? nameIndex : codeIndex;
      if (matchIndex >= 0) {
        const context = compactSubjectText(document.text.slice(Math.max(0, matchIndex - 240), matchIndex + 240));
        const matchedTerms = relevanceTerms.filter(term => context.includes(term));
        if (!matchedTerms.length) return;
        const current = evidence.get(code) || { ...stock, evidenceCount: 0 };
        current.evidenceCount++;
        current.matchedTerms = [...new Set([...(current.matchedTerms || []), ...matchedTerms])];
        evidence.set(code, current);
      }
    });
  });
  return [...evidence.values()]
    .filter(item => item.evidenceCount >= 2 || (item.matchedTerms || []).some(term => trustedTerms.has(term)))
    .sort((a, b) => b.evidenceCount - a.evidenceCount)
    .slice(0, 80)
    .map(item => ({
      ...item,
      sector: `公开产业资料 / ${[...(item.matchedTerms || [])].sort((a, b) => b.length - a.length)[0] || subject}`,
      source: `公开资讯交叉识别（${item.evidenceCount}处）`,
      relevanceScore: 45 + item.evidenceCount * 8
    }));
}

function balanceIndustryCandidates(items, limit = 80) {
  const groups = new Map();
  items.forEach(item => {
    const key = item.sector || '其他 / 待确认';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  });
  const queues = [...groups.values()]
    .map(group => group.sort((a, b) => (b.relevanceScore || b.score || 0) - (a.relevanceScore || a.score || 0)))
    .sort((a, b) => (b[0]?.relevanceScore || b[0]?.score || 0) - (a[0]?.relevanceScore || a[0]?.score || 0));
  const result = [];
  while (result.length < limit && queues.some(queue => queue.length)) {
    queues.forEach(queue => {
      if (queue.length && result.length < limit) result.push(queue.shift());
    });
  }
  return result;
}

function fallbackForCommand(command) {
  const input = String(command || '');
  const rows = [];
  Object.entries(industryFallbacks).forEach(([key, items]) => {
    const matched = input.includes(key)
      || (key === 'AI' && input.toLowerCase().includes('ai'))
      || (industryAliases[key] || []).some(alias => input.includes(alias));
    if (matched) rows.push(...items);
  });
  return rows;
}

function inferSector(stock, command) {
  if (stock.sector) return stock.sector;
  const text = `${command} ${stock.name}`;
  if (/茅台|五粮液|泸州|汾酒|洋河|今世缘|白酒/.test(text)) return '白酒 / 品牌酒企';
  if (/牧原|温氏|猪|生猪|养殖|饲料|海大|新希望|唐人神/.test(text)) return '猪肉 / 养殖与饲料';
  if (/半导体|芯片|中芯|海光|寒武|兆易|北方华创|中微|封测|长电/.test(text)) return '半导体 / 芯片产业链';
  if (/算力|服务器|工业富联|浪潮/.test(text)) return 'AI算力 / 服务器与整机';
  if (/光模块|CPO|中际|新易盛/.test(text)) return 'AI算力 / CPO与光模块';
  if (/PCB|沪电|胜宏/.test(text)) return 'AI算力 / 高端PCB';
  return '其他 / 待确认';
}

function industryStockFromCandidate(item, command) {
  const sector = inferSector(item, command);
  const relevance = item.relevanceScore || item.score || 0;
  return {
    sector,
    name: cleanStockName(item.name),
    code: item.code,
    type: relevance >= 100 ? '核心候选' : '产业链候选',
    status: '待分析',
    focus: relevance >= 80 ? '重点分析' : '观察候选',
    relevanceScore: relevance,
    price: null,
    changePct: null,
    reason: `${sector}；行情表现待刷新；入选依据：${item.source || '通用行业查找脚本'}${item.relationEvidence ? `；关系证据：${item.relationEvidence}` : ''}，命令相关性 ${Math.round(relevance)}。刷新后再按实时行情、均线、量能和评分分类。`,
    news: '等待刷新实际行情；交易日盘中显示当日行情，非交易时间通常显示上一交易日数据。',
    source: item.source || '通用行业查找脚本'
  };
}

function decodeXmlText(text) {
  return String(text || '')
    .replace(/<!\[CDATA\[(.*?)\]\]>/gs, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function emF10Code(code) {
  const value = String(code || '');
  const market = marketPrefixOf(value).toUpperCase();
  return `${market}${value}`;
}

function financeMetric(row, key) {
  return finiteNumber(row?.[key]);
}

function scoreCurrentEarnings(latest) {
  if (!latest) return { available: false, score: null, evidence: '季度财务数据不可用' };
  const epsGrowth = financeMetric(latest, 'EPSJBTZ');
  const profitGrowth = financeMetric(latest, 'PARENTNETPROFITTZ');
  const revenueGrowth = financeMetric(latest, 'TOTALOPERATEREVETZ');
  const growth = epsGrowth ?? profitGrowth;
  if (growth === null) return { available: false, score: null, evidence: `${latest.REPORT_DATE_NAME || '最近报告期'}未提供EPS/净利润同比` };
  let score = growth >= 35 ? 95 : growth >= 25 ? 88 : growth >= 20 ? 78 : growth >= 10 ? 62 : growth >= 0 ? 48 : 18;
  if (revenueGrowth !== null && revenueGrowth >= 15) score += 5;
  if (revenueGrowth !== null && revenueGrowth < 0) score -= 10;
  return {
    available: true, score: clampRecommendationScore(score),
    evidence: `${latest.REPORT_DATE_NAME || '最近报告期'} EPS/净利同比${growth.toFixed(1)}%${revenueGrowth !== null ? `，营收同比${revenueGrowth.toFixed(1)}%` : ''}`
  };
}

function scoreAnnualEarnings(annualRows) {
  const rows = (annualRows || []).slice(0, 3);
  if (rows.length < 2) return { available: false, score: null, evidence: '近三年年报数据不足' };
  const eps = rows.map(row => financeMetric(row, 'EPSJB'));
  const roe = rows.map(row => financeMetric(row, 'ROEKCJQ') ?? financeMetric(row, 'ROEJQ'));
  const validEps = eps.filter(value => value !== null);
  const validRoe = roe.filter(value => value !== null);
  if (validEps.length < 2 && !validRoe.length) return { available: false, score: null, evidence: '年度EPS与ROE数据不可用' };
  const epsGrowing = validEps.length >= 3 && validEps[0] > validEps[1] && validEps[1] > validEps[2];
  const latestRoe = validRoe[0] ?? null;
  let score = epsGrowing ? 82 : validEps.length >= 2 && validEps[0] >= validEps[1] ? 68 : 38;
  if (latestRoe !== null) score += latestRoe >= 17 ? 13 : latestRoe >= 15 ? 9 : latestRoe >= 10 ? 2 : -16;
  return {
    available: true, score: clampRecommendationScore(score),
    evidence: `${rows.map((row, index) => `${row.REPORT_YEAR || row.REPORT_DATE_NAME || index + 1}:${eps[index] === null ? '--' : eps[index].toFixed(2)}`).join('，')}；最新扣非/加权ROE${latestRoe === null ? '--' : latestRoe.toFixed(1) + '%'}`
  };
}

function scoreFinancialQuality(latest, annualRows) {
  if (!latest) return { available: false, score: null, evidence: '财务质量数据不可用', checks: [] };
  const roe = financeMetric(latest, 'ROEKCJQ') ?? financeMetric(latest, 'ROEJQ');
  const cashPerShare = financeMetric(latest, 'MGJYXJJE');
  const currentRatio = financeMetric(latest, 'LD');
  const debtRatio = financeMetric(latest, 'ZCFZL');
  const grossMargin = financeMetric(latest, 'XSMLL');
  const netMargin = financeMetric(latest, 'XSJLL');
  const annualCash = (annualRows || []).slice(0, 3).map(row => financeMetric(row, 'MGJYXJJE')).filter(value => value !== null);
  const checks = [
    { label: 'ROE', available: roe !== null, passed: roe !== null && roe >= 10, value: roe === null ? '--' : `${roe.toFixed(1)}%` },
    { label: '经营现金流/股', available: cashPerShare !== null, passed: cashPerShare !== null && cashPerShare > 0, value: cashPerShare === null ? '--' : cashPerShare.toFixed(2) },
    { label: '流动比率', available: currentRatio !== null, passed: currentRatio !== null && currentRatio >= 1.5, value: currentRatio === null ? '--' : currentRatio.toFixed(2) },
    { label: '资产负债率', available: debtRatio !== null, passed: debtRatio !== null && debtRatio <= 60, value: debtRatio === null ? '--' : `${debtRatio.toFixed(1)}%` },
    { label: '毛利率', available: grossMargin !== null, passed: grossMargin !== null && grossMargin >= 20, value: grossMargin === null ? '--' : `${grossMargin.toFixed(1)}%` },
    { label: '净利率', available: netMargin !== null, passed: netMargin !== null && netMargin > 0, value: netMargin === null ? '--' : `${netMargin.toFixed(1)}%` },
    { label: '年度现金流持续为正', available: annualCash.length >= 2, passed: annualCash.length >= 2 && annualCash.every(value => value > 0), value: annualCash.length >= 2 ? `${annualCash.filter(value => value > 0).length}/${annualCash.length}年` : '--' }
  ];
  const available = checks.filter(check => check.available);
  return {
    available: available.length >= 3,
    score: available.length >= 3 ? clampRecommendationScore(available.filter(check => check.passed).length / available.length * 100) : null,
    evidence: available.length ? available.map(check => `${check.label}${check.value}`).join('，') : '关键财务质量指标不可用',
    checks
  };
}

function buildFinancialAnalysis(quarterRows, annualRows, source = '东方财富F10主要指标') {
  const quarters = (quarterRows || []).filter(Boolean);
  const annuals = (annualRows || []).filter(Boolean);
  const latest = quarters[0] || annuals[0] || null;
  const current = scoreCurrentEarnings(latest);
  const annual = scoreAnnualEarnings(annuals);
  const quality = scoreFinancialQuality(latest, annuals);
  const availableScores = [current, annual, quality].filter(item => item.available && item.score !== null);
  const hardRisks = [];
  const latestProfitGrowth = financeMetric(latest, 'PARENTNETPROFITTZ');
  const latestRevenueGrowth = financeMetric(latest, 'TOTALOPERATEREVETZ');
  const latestRoe = financeMetric(latest, 'ROEKCJQ') ?? financeMetric(latest, 'ROEJQ');
  const latestCash = financeMetric(latest, 'MGJYXJJE');
  if (latestProfitGrowth !== null && latestProfitGrowth < -30) hardRisks.push('最近报告期净利润同比下降超过30%');
  if (latestRevenueGrowth !== null && latestRevenueGrowth < -20) hardRisks.push('最近报告期营收同比下降超过20%');
  if (latestRoe !== null && latestRoe < 0) hardRisks.push('最近报告期ROE为负');
  if (latestCash !== null && latestCash < 0) hardRisks.push('最近报告期每股经营现金流为负');
  return {
    source, latestReport: latest?.REPORT_DATE_NAME || '', current, annual, quality,
    quarterCount:quarters.length,annualCount:annuals.length,
    score: availableScores.length ? clampRecommendationScore(average(availableScores.map(item => item.score))) : null,
    available: availableScores.length, total: 3, hardRisks,
    orgType: latest?.ORG_TYPE || '',
    quarterRawRows: quarters.slice(0, 8).map(slimFundamentalRow).filter(Boolean),
    annualRawRows: annuals.slice(0, 4).map(slimFundamentalRow).filter(Boolean),
    rows: quarters.slice(0, 5).map(row => ({
      report: row.REPORT_DATE_NAME || '', eps: financeMetric(row, 'EPSJB'), epsGrowth: financeMetric(row, 'EPSJBTZ'),
      revenueGrowth: financeMetric(row, 'TOTALOPERATEREVETZ'), profitGrowth: financeMetric(row, 'PARENTNETPROFITTZ'),
      deductProfitGrowth: financeMetric(row, 'KCFJCXSYJLRTZ'),
      roe: financeMetric(row, 'ROEKCJQ') ?? financeMetric(row, 'ROEJQ'), grossMargin: financeMetric(row, 'XSMLL'),
      netMargin: financeMetric(row, 'XSJLL'), cashPerShare: financeMetric(row, 'MGJYXJJE'),
      debtRatio: financeMetric(row, 'ZCFZL'), currentRatio: financeMetric(row, 'LD'),
      ncoNetProfit: financeMetric(row, 'NCO_NETPROFIT'), orgType: row.ORG_TYPE || ''
    }))
  };
}

function pointInTimeFinancialRows(rows, cutoffAt = new Date().toISOString()) {
  const dated = [], undated = [];
  for (const row of rows || []) (row?.NOTICE_DATE || row?.availableAt ? dated : undated).push(row);
  const filtered = filterPointInTimeRows(dated,cutoffAt);
  return {rows:[...filtered.accepted,...undated],excludedFuture:filtered.future.length,
    unknownAvailability:undated.length,cutoffAt:filtered.cutoffAt};
}

function normalizeSinaFundAmount(value, multiplier = 1) {
  const number = finiteNumber(value);
  if (number === null) return null;
  return number * multiplier;
}

function normalizeSinaFundRatio(value) {
  const number = finiteNumber(value);
  if (number === null) return null;
  return number * 100;
}

function summarizeFundFlowRows(rows, days = 10) {
  const recent = (rows || []).map(row => {
    const rawInflow = finiteNumber(row.r0_in);
    const rawOutflow = finiteNumber(row.r0_out);
    const rawNetInflow = finiteNumber(row.r0_net);
    const hasGrossFields = rawInflow !== null || rawOutflow !== null;
    // Sina's legacy gross-flow shape is denominated in CNY 10K; the newer
    // net-only shape is CNY with a fractional ratio. Do not infer units from magnitude.
    const multiplier = hasGrossFields ? 10000 : 1;
    const mainInflow = normalizeSinaFundAmount(rawInflow, multiplier);
    const mainOutflow = normalizeSinaFundAmount(rawOutflow, multiplier);
    const mainNetInflow = normalizeSinaFundAmount(rawNetInflow, multiplier);
    return {
      date: String(row.opendate || row.date || ''),
      mainInflow: mainInflow == null ? null : Math.abs(mainInflow),
      mainOutflow: mainOutflow == null ? null : Math.abs(mainOutflow),
      mainNetInflow,
      mainNetPct: hasGrossFields ? finiteNumber(row.r0_ratio) : normalizeSinaFundRatio(row.r0_ratio)
    };
  }).filter(row => row.date && row.mainNetInflow != null)
    .sort((a, b) => a.date.localeCompare(b.date)).slice(-days);
  if (!recent.length) return { available: false, days: 0, rows: [] };
  const grossFlowRows = recent.filter(row => row.mainInflow !== null && row.mainOutflow !== null);
  const grossFlowsAvailable = grossFlowRows.length === recent.length;
  const mainInflow = grossFlowsAvailable ? grossFlowRows.reduce((sum, row) => sum + row.mainInflow, 0) : null;
  const mainOutflow = grossFlowsAvailable ? grossFlowRows.reduce((sum, row) => sum + row.mainOutflow, 0) : null;
  const mainNetInflow = recent.reduce((sum, row) => sum + row.mainNetInflow, 0);
  const ratios = recent.map(row => row.mainNetPct).filter(value => value !== null);
  const netRatio = grossFlowsAvailable && mainInflow + mainOutflow
    ? mainNetInflow / (mainInflow + mainOutflow) * 100
    : ratios.length ? average(ratios) : null;
  return {
    available: true,
    days: recent.length,
    startDate: recent[0].date,
    endDate: recent.at(-1).date,
    mainInflow,
    mainOutflow,
    mainNetInflow,
    netRatio,
    grossFlowsAvailable,
    positiveDays: recent.filter(row => row.mainNetInflow > 0).length,
    rows: recent
  };
}

function estimateFundFlowFromHistory(history, days = 10) {
  const recent = (history || []).filter(row => Number(row?.close) > 0 && Number(row?.high) > 0 && Number(row?.low) > 0)
    .slice(-Math.max(1, days)).map(row => {
      const high = Number(row.high);
      const low = Number(row.low);
      const close = Number(row.close);
      const open = Number(row.open) || close;
      const range = high - low;
      const pressure = range > 0 ? ((close - low) - (high - close)) / range : close >= open ? .2 : -.2;
      const amount = Number(row.amount) > 0 ? Number(row.amount) : close * Math.max(0, Number(row.volume) || 0) * 100;
      return { date:String(row.date || ''), amount, pressure, mainNetInflow:amount * Math.max(-1, Math.min(1, pressure)) };
    }).filter(row => row.date && row.amount > 0);
  if (!recent.length) return { available:false, estimated:true, days:0, rows:[], source:'日线量价资金强度估算（非Level-2主力口径）' };
  const mainNetInflow = recent.reduce((sum, row) => sum + row.mainNetInflow, 0);
  const totalAmount = recent.reduce((sum, row) => sum + row.amount, 0);
  return {
    available:true,
    estimated:true,
    days:recent.length,
    startDate:recent[0].date,
    endDate:recent.at(-1).date,
    mainInflow:null,
    mainOutflow:null,
    mainNetInflow,
    netRatio:totalAmount ? mainNetInflow / totalAmount * 100 : 0,
    grossFlowsAvailable:false,
    positiveDays:recent.filter(row => row.mainNetInflow > 0).length,
    rows:recent,
    source:'日线量价资金强度估算（非Level-2主力口径）'
  };
}

async function fetchSinaFundFlowHistory(code, days = 10, force = false, timeout = 4500) {
  const cacheKey = `${code}:${days}`;
  const cached = force ? null : readTimedCache(stockFundFlowHistoryCache, cacheKey, 10 * 60 * 1000);
  if (cached) return cached;
  const symbol = `${marketPrefixOf(code)}${code}`;
  const url = `https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/MoneyFlow.ssl_qsfx_zjlrqs?page=1&num=${days}&sort=opendate&asc=0&daima=${symbol}`;
  const text = await requestText(url, timeout, { Referer: 'https://finance.sina.com.cn/', Accept: 'application/json,text/plain,*/*' }, 'utf8', 1, 2_000_000);
  const rows = parseKnownJsonp(text);
  if (!Array.isArray(rows)) throw new Error('新浪历史资金响应不是数组');
  const summary = summarizeFundFlowRows(rows, days);
  if (!summary.available) return {available:false,rows:[],endpointError:'新浪阶段资金流向为空'};
  const legacyGrossShape = rows.some(row => finiteNumber(row.r0_in) !== null || finiteNumber(row.r0_out) !== null);
  return writeTimedCache(stockFundFlowHistoryCache, cacheKey, { ...summary, source: '新浪历史资金流向',
    definitionId:legacyGrossShape ? 'sina-moneyflow-gross-10k-v1' : 'sina-moneyflow-net-cny-v1' });
}

function splitDataCenterFinancialRows(rows) {
  const quarters = (rows || []).filter(Boolean);
  const annuals = quarters.filter(row => String(row.REPORT_TYPE || row.REPORT_DATE_NAME || '').includes('年报'));
  return { quarters, annuals };
}

function mapSinaFinancialData(data) {
  const reports = data?.report_date || [];
  const reportList = data?.report_list || {};
  const rows = reports.map(report => {
    const items = reportList[report.date_value]?.data || [];
    const byField = new Map(items.filter(item => item?.item_field).map(item => [item.item_field, item]));
    const value = field => finiteNumber(byField.get(field)?.item_value);
    const growth = field => {
      const ratio = finiteNumber(byField.get(field)?.item_tongbi);
      return ratio === null ? null : ratio * 100;
    };
    return {
      REPORT_DATE_NAME: report.date_description || String(report.date_value || ''),
      REPORT_TYPE: report.date_description || '',
      REPORT_YEAR: String(report.date_value || '').slice(0, 4),
      EPSJB: value('EPSBASIC'), EPSJBTZ: growth('EPSBASIC'),
      PARENTNETPROFITTZ: growth('PARENETP'), TOTALOPERATEREVETZ: growth('BIZTOTINCO'),
      ROEKCJQ: value('ROEWEIGHTED'), MGJYXJJE: value('OPNCFPS'), LD: value('CURRENTRT'),
      ZCFZL: value('ASSLIABRT'), XSMLL: value('SGPMARGIN'), XSJLL: value('SNPMARGINCONMS')
    };
  });
  return {
    quarters: rows,
    annuals: rows.filter((_row, index) => Number(reports[index]?.date_type) === 4)
  };
}

async function fetchSinaFinancialRows(code) {
  const symbol = `${marketPrefixOf(code)}${code}`;
  const params = new URLSearchParams({ paperCode:symbol, source:'gjzb', type:'0', page:'1', num:'20' });
  const json = await getJsonWithRetry(`https://quotes.sina.cn/cn/api/openapi.php/CompanyFinanceService.getFinanceReport2022?${params}`, 1);
  const data = json?.result?.data;
  const rows = mapSinaFinancialData(data);
  if (!rows.quarters.length) throw new Error('新浪财务接口返回空数据');
  return rows;
}

async function fetchDataCenterFinancialRows(code) {
  const cacheKey = String(code || '');
  const market = emF10Code(cacheKey).slice(0, 2);
  const params = new URLSearchParams({
    reportName: 'RPT_F10_FINANCE_MAINFINADATA',
    columns: 'ALL',
    filter: `(SECUCODE="${cacheKey}.${market}")`,
    pageNumber: '1',
    pageSize: '20',
    sortColumns: 'REPORT_DATE',
    sortTypes: '-1'
  });
  const json = await getJsonWithRetry(`https://datacenter-web.eastmoney.com/api/data/v1/get?${params}`, 1);
  const rows = dataCenterRows(json);
  if (!rows.length) throw new Error('备用财务接口返回空数据');
  return splitDataCenterFinancialRows(rows);
}

async function fetchStockFinancials({ code, force = false }) {
  const cacheKey = String(code || '').trim();
  if (!/^\d{6}$/.test(cacheKey)) throw new Error(`股票代码无效：${cacheKey}`);
  const cached = force ? null : readTimedCache(stockFinancialCache, cacheKey, 6 * 60 * 60 * 1000);
  if (cached) return { ...cached, cached: true };
  const previous = stockFinancialCache.get(cacheKey)?.value
    || readDiskCache(`stock-financial-${cacheKey}`, 180 * 24 * 60 * 60 * 1000);
  const endpoint = 'https://emweb.securities.eastmoney.com/PC_HSF10/NewFinanceAnalysis/ZYZBAjaxNew';
  const requests = await Promise.allSettled([0, 1].map(type => getJsonWithRetry(`${endpoint}?type=${type}&code=${encodeURIComponent(emF10Code(cacheKey))}`, 1)));
  const warnings = [];
  let quarters = requests[0].status === 'fulfilled' ? requests[0].value?.data || [] : [];
  let annuals = requests[1].status === 'fulfilled' ? requests[1].value?.data || [] : [];
  requests.forEach((result, index) => {
    if (result.status === 'rejected') warnings.push(`${index ? '年度' : '季度'}财务指标失败：${result.reason?.message || result.reason}`);
  });
  let source = '东方财富F10主要指标';
  if (!quarters.length || !annuals.length) {
    const hasPrimaryRows = Boolean(quarters.length || annuals.length);
    try {
      const fallback = await fetchDataCenterFinancialRows(cacheKey);
      if (!quarters.length) quarters = fallback.quarters;
      if (!annuals.length) annuals = fallback.annuals;
      source = hasPrimaryRows ? '东方财富F10与数据中心主要指标' : '东方财富数据中心主要指标';
    } catch (err) {
      warnings.push(`备用财务指标失败：${err.message || err}`);
    }
  }
  if (!quarters.length || !annuals.length) {
    const hasRows = Boolean(quarters.length || annuals.length);
    try {
      const fallback = await fetchSinaFinancialRows(cacheKey);
      if (!quarters.length) quarters = fallback.quarters;
      if (!annuals.length) annuals = fallback.annuals;
      source = hasRows ? `${source}与新浪财务主要指标` : '新浪财务主要指标';
    } catch (err) {
      warnings.push(`新浪财务指标失败：${err.message || err}`);
    }
  }
  const cutoffAt = new Date().toISOString();
  const quarterPointInTime = pointInTimeFinancialRows(quarters,cutoffAt);
  const annualPointInTime = pointInTimeFinancialRows(annuals,cutoffAt);
  quarters = quarterPointInTime.rows;
  annuals = annualPointInTime.rows;
  const excludedFuture = quarterPointInTime.excludedFuture + annualPointInTime.excludedFuture;
  if (excludedFuture) warnings.push(`已排除公告时间晚于本次分析时点的财务记录${excludedFuture}条`);
  const analysis = buildFinancialAnalysis(quarters, annuals, source);
  if (analysis) analysis.pointInTime = {cutoffAt,excludedFuture,
    unknownAvailability:quarterPointInTime.unknownAvailability + annualPointInTime.unknownAvailability};
  if (analysis.latestReport && analysis.available > 0) {
    const value = { analysis, errors: [], warnings };
    writeDiskCache(`stock-financial-${cacheKey}`, value);
    return writeTimedCache(stockFinancialCache, cacheKey, value);
  }
  if (previous?.analysis?.latestReport) {
    return {
      ...previous,
      analysis: {
        ...previous.analysis,
        source: `${previous.analysis.source || '财务指标'}（最近成功缓存）`
      },
      cached: true,
      stale: true,
      errors: [],
      warnings: [...warnings, '财务接口暂时异常，已沿用最近一次成功数据']
    };
  }
  return {
    analysis: null,
    errors: [...warnings, '财务指标暂时无法取得，本次不生成财务质量评分'],
    warnings
  };
}

function plainText(value) {
  return String(value || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

function findTextByKeys(root, keys) {
  const wanted = keys.map(key => String(key).toUpperCase());
  const seen = new Set();
  function walk(value) {
    if (!value || typeof value !== 'object' || seen.has(value)) return '';
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) {
        const hit = walk(item);
        if (hit) return hit;
      }
      return '';
    }
    for (const [key, val] of Object.entries(value)) {
      const upper = key.toUpperCase();
      if (wanted.some(item => upper.includes(item)) && typeof val !== 'object') {
        const text = plainText(val);
        if (text && text !== '--') return text;
      }
    }
    for (const val of Object.values(value)) {
      const hit = walk(val);
      if (hit) return hit;
    }
    return '';
  }
  return walk(root);
}

function findPointText(root, labels) {
  const wanted = labels.map(label => String(label).toLowerCase());
  const rows = [];
  const seen = new Set();
  function walk(value) {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    const title = plainText(value.POINT_NAME || value.TITLE || value.KEY_NAME || value.name || value.title);
    const content = plainText(value.POINT_CONTENT || value.CONTENT || value.VALUE || value.DESCRIPTION || value.content || value.value);
    if (title && content && wanted.some(label => title.toLowerCase().includes(label))) rows.push(`${title}：${content}`);
    Object.values(value).forEach(walk);
  }
  walk(root);
  return rows[0] || '';
}

function isGenericSector(value) {
  return /^(线上搜索|待确认|其他\s*\/\s*待确认|命令指定代码)?$/.test(String(value || '').trim());
}

async function fetchStockBoards(code) {
  const url = `https://push2.eastmoney.com/api/qt/slist/get?fltt=2&invt=2&secid=${encodeURIComponent(secidOf(code))}&spt=3&pi=0&pz=200&po=1&fields=f12,f14,f3,f128&_=${Date.now()}`;
  const json = await getJsonWithRetry(url, 1);
  const diff = json?.data?.diff || [];
  const rows = Array.isArray(diff) ? diff : Object.values(diff);
  return [...new Set(rows.map(row => cleanStockName(row.f14)).filter(Boolean))];
}

function mapDataCenterCompanyProfile(data = {}) {
  return {industry:cleanStockName(data.EM2016 || data.BOARD_NAME_LEVEL || data.INDUSTRYCSRC1 || ''),
    business:plainText(data.MAIN_BUSINESS || data.BUSINESS_SCOPE || ''), summary:plainText(data.ORG_PROFILE || '')};
}

function formatBusinessProducts(rows) {
  const dated = (rows || []).filter(row=>row?.ITEM_NAME || row?.PRODUCTNAME || row?.name);
  const latest = dated.map(row=>String(row.REPORT_DATE || '')).sort().at(-1);
  const current = dated.filter(row=>String(row.REPORT_DATE || '') === latest);
  const products = current.filter(row=>String(row.MAINOP_TYPE) === '2');
  const industries = current.filter(row=>String(row.MAINOP_TYPE) === '1');
  const selected = products.length ? products : industries.length ? industries : current;
  const details = selected.sort((a,b)=>Number(b.MAIN_BUSINESS_INCOME || b.INCOME || b.YYSR || 0)-Number(a.MAIN_BUSINESS_INCOME || a.INCOME || a.YYSR || 0))
    .slice(0,8).map(row=>{
      const income = finiteNumber(row.MAIN_BUSINESS_INCOME ?? row.INCOME ?? row.YYSR);
      const ratio = finiteNumber(row.MBI_RATIO);
      return [plainText(row.ITEM_NAME || row.PRODUCTNAME || row.name), income !== null ? `收入${formatCapitalAmount(income)}` : '',
        ratio !== null ? `占比${(ratio*100).toFixed(2)}%` : ''].filter(Boolean).join('，');
    }).join('；');
  return details ? `${selected[0]?.REPORT_NAME || latest?.slice(0,10) || ''} ${details}`.trim() : '';
}

function dataCenterRows(json) {
  if (json?.code === 9201 && json.message === '返回数据为空') return [];
  if (!json?.success || !Array.isArray(json.result?.data)) throw new Error(json?.message || '数据中心响应无效');
  return json.result.data;
}

async function fetchDataCenterCompanyRows(reportName, code) {
  const params = new URLSearchParams({reportName,columns:'ALL',filter:`(SECUCODE="${emF10Code(code).slice(2)}.${emF10Code(code).slice(0,2)}")`,
    pageSize:'100',pageNumber:'1',...(reportName === 'RPT_F10_FN_MAINOP' ? {sortColumns:'REPORT_DATE',sortTypes:'-1'} : {})});
  const url = `https://datacenter-web.eastmoney.com/api/data/v1/get?${params}`;
  const json = await getJsonWithRetry(url,1);
  const rows = dataCenterRows(json);
  if (!rows.length) throw new Error('公司资料为空');
  return {rows,url};
}

async function fetchCompanyProfile({ code, name, sector, force = false }) {
  const cacheKey = String(code || '').trim();
  if (!/^\d{6}$/.test(cacheKey)) throw new Error(`股票代码无效：${cacheKey}`);
  const cached = force ? null : readTimedCache(companyProfileCache, cacheKey, 30 * 60 * 1000);
  if (cached) return { ...cached, cached: true };
  const previous = readDiskCache(`company-profile-${cacheKey}`,180 * 24 * 60 * 60 * 1000);
  const errors = [];
  const checkedAt = new Date().toISOString();
  const fieldEvidence = {};
  const stamp = (field,url,source,knownFromSource) => {
    if (knownFromSource && profile[field] && !fieldEvidence[field]) fieldEvidence[field] = {url,source,observedAt:checkedAt};
  };
  const profile = {
    code,
    name: cleanStockName(name),
    industry: isGenericSector(sector) ? '' : sector,
    business: '',
    products: '',
    summary: '',
    source: '',
    tags: []
  };
  const dataCenter = await Promise.allSettled([
    fetchDataCenterCompanyRows('RPT_F10_BASIC_ORGINFO',code), fetchDataCenterCompanyRows('RPT_F10_FN_MAINOP',code)
  ]);
  if (dataCenter[0].status === 'fulfilled') {
    const mapped = mapDataCenterCompanyProfile(dataCenter[0].value.rows[0]);
    Object.assign(profile,mapped);
    profile.source = '东方财富数据中心公司资料';
    for (const field of ['industry','business','summary']) stamp(field,dataCenter[0].value.url,profile.source,Boolean(mapped[field]));
  } else errors.push(`数据中心公司资料：${dataCenter[0].reason?.message || dataCenter[0].reason}`);
  if (dataCenter[1].status === 'fulfilled') {
    profile.products = formatBusinessProducts(dataCenter[1].value.rows);
    profile.source = [profile.source,'东方财富数据中心主营构成'].filter(Boolean).join(' + ');
    stamp('products',dataCenter[1].value.url,'东方财富数据中心主营构成',Boolean(profile.products));
  } else errors.push(`数据中心主营构成：${dataCenter[1].reason?.message || dataCenter[1].reason}`);
  const requests = await settleWithConcurrency([
    () => fetchStockBoards(code),
    () => profile.business && profile.summary && profile.industry ? null : getJsonWithRetry(`https://emweb.securities.eastmoney.com/PC_HSF10/CompanySurvey/PageAjax?code=${encodeURIComponent(emF10Code(code))}`, 1),
    () => profile.business && profile.summary ? null : getJsonWithRetry(`https://emweb.securities.eastmoney.com/PC_HSF10/OperationsRequired/PageAjax?code=${encodeURIComponent(emF10Code(code))}`, 1),
    () => profile.products ? null : getJsonWithRetry(`https://emweb.securities.eastmoney.com/PC_HSF10/BusinessAnalysis/PageAjax?code=${encodeURIComponent(emF10Code(code))}`, 1)
  ], 2, request => request());
  try {
    if (requests[0].status === 'rejected') throw requests[0].reason;
    profile.tags = requests[0].value;
    profile.industry ||= profile.tags[0] || '';
    if (profile.tags.length) profile.source = [profile.source,'东方财富板块归属'].filter(Boolean).join(' + ');
  } catch (err) {
    errors.push(`板块归属失败：${err.message || err}`);
  }
  try {
    if (requests[1].status === 'rejected') throw requests[1].reason;
    const survey = requests[1].value;
    const data = survey?.jbzl || survey?.data?.jbzl || survey?.CompanySurvey || {};
    const before = {...profile};
    profile.industry ||= cleanStockName(data.SSHY || data.INDUSTRY || data.HY || data.BK || '');
    profile.business ||= plainText(data.JYFW || data.MAINBUSIN || data.ZYFW || '');
    profile.summary ||= plainText(data.GSJJ || data.COMPANY_PROFILE || data.INTRODUCTION || '');
    for (const field of ['industry','business','summary']) stamp(field,
      `https://emweb.securities.eastmoney.com/PC_HSF10/CompanySurvey/PageAjax?code=${encodeURIComponent(emF10Code(code))}`,
      '东方财富F10公司概况',!before[field]);
    if (survey) profile.source = [profile.source, '东方财富F10'].filter(Boolean).join(' + ');
  } catch (err) {
    errors.push(`公司概况失败：${err.message || err}`);
  }
  try {
    if (requests[2].status === 'rejected') throw requests[2].reason;
    const required = requests[2].value;
    const before = {...profile};
    profile.industry ||= findPointText(required, ['所属板块']) || findTextByKeys(required, ['SSBK', 'INDUSTRY', 'BK']);
    profile.business ||= findPointText(required, ['经营范围']) || findTextByKeys(required, ['JYFW', 'BUSINESS_SCOPE']);
    profile.summary ||= findPointText(required, ['主营业务']) || findPointText(required, ['核心题材']) || findTextByKeys(required, ['GSJJ', 'MAIN_BUSINESS', 'INTRODUCTION']);
    for (const field of ['industry','business','summary']) stamp(field,
      `https://emweb.securities.eastmoney.com/PC_HSF10/OperationsRequired/PageAjax?code=${encodeURIComponent(emF10Code(code))}`,
      '东方财富F10操盘必读',!before[field]);
    if (required && (profile.business || profile.summary)) profile.source = [profile.source, '东方财富F10操盘必读'].filter(Boolean).join(' + ');
  } catch (err) {
    errors.push(`操盘必读失败：${err.message || err}`);
  }
  try {
    if (requests[3].status === 'rejected') throw requests[3].reason;
    const business = requests[3].value;
    const rows = business?.zygcfx || business?.data?.zygcfx || business?.zygcfxList || [];
    const productRows = Array.isArray(rows) ? rows : [];
    const hadProducts = Boolean(profile.products);
    profile.products ||= formatBusinessProducts(productRows);
    stamp('products',`https://emweb.securities.eastmoney.com/PC_HSF10/BusinessAnalysis/PageAjax?code=${encodeURIComponent(emF10Code(code))}`,
      '东方财富F10经营分析',!hadProducts);
    if (profile.products && !profile.source) profile.source = '东方财富F10';
  } catch (err) {
    errors.push(`经营分析失败：${err.message || err}`);
  }
  const cachedFields = [];
  for (const field of ['industry','business','summary','products']) {
    if (!profile[field] && previous?.profile?.[field]) {
      profile[field] = previous.profile[field];
      if (previous.profile.fieldEvidence?.[field]) fieldEvidence[field] = previous.profile.fieldEvidence[field];
      cachedFields.push(field);
    }
  }
  if (cachedFields.length) profile.source += ` + 公司资料缓存（${previous.fetchedAt}）`;
  profile.fieldEvidence = fieldEvidence;
  const missingFields = ['industry','business','summary','products'].filter(field=>!profile[field]);
  appendLogLine({type:missingFields.length || cachedFields.length ? 'warn' : 'success',action:'company_data_coverage',message:'公司资料完整性核验',detail:{code,source:profile.source,missingFields,cachedFields,sourceErrors:errors}});
  const result = { profile, errors:missingFields.length || cachedFields.length ? errors : [],
    warnings:missingFields.length || cachedFields.length ? [] : errors, missingFields, cachedFields, stale:cachedFields.length > 0,
    fetchedAt:cachedFields.length ? previous.fetchedAt : checkedAt, checkedAt };
  if (!missingFields.length && !cachedFields.length) writeDiskCache(`company-profile-${cacheKey}`,result);
  return writeTimedCache(companyProfileCache, cacheKey, result);
}

function normalizeHistoryRows(rows) {
  return (rows || []).map(row => Array.isArray(row) ? {
    date: row[0], open: finiteNumber(row[1]), close: finiteNumber(row[2]),
    high: finiteNumber(row[3]), low: finiteNumber(row[4]), volume: finiteNumber(row[5])
  } : {
    date: row.day || row.date, open: finiteNumber(row.open), close: finiteNumber(row.close),
    high: finiteNumber(row.high), low: finiteNumber(row.low), volume: finiteNumber(row.volume)
  }).filter(row => row.date && row.close != null && row.high != null && row.low != null);
}

function summarizeEastmoneyFundHistory(klines, days = 10) {
  const byDate = new Map();
  for (const line of klines || []) {
    const cols = String(line).split(',');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cols[0]) || finiteNumber(cols[1]) === null) continue;
    byDate.set(cols[0], {date:cols[0], mainNetInflow:finiteNumber(cols[1]), mainNetPct:finiteNumber(cols[6]), mainInflow:null, mainOutflow:null});
  }
  const rows = [...byDate.values()].sort((a,b)=>a.date.localeCompare(b.date)).slice(-days);
  const ratios = rows.map(row=>row.mainNetPct).filter(value=>value !== null);
  const requestCoverage = assessRequestedRange({requestedCount:days,rows});
  return {available:rows.length > 0, estimated:false, days:rows.length, requestedDays:days,
    complete:requestCoverage.status === 'complete',requestCoverage,
    startDate:rows[0]?.date || '', endDate:rows.at(-1)?.date || '', rows,
    mainNetInflow:rows.length ? rows.reduce((sum,row)=>sum+row.mainNetInflow,0) : null,
    netRatio:ratios.length ? average(ratios) : null, mainInflow:null, mainOutflow:null, grossFlowsAvailable:false,
    positiveDays:rows.filter(row=>row.mainNetInflow > 0).length};
}

function fundFlowArchiveRecords(code, summary, provider, definitionId, origin = 'historical-api') {
  const fetchedAt = summary.fetchedAt || new Date().toISOString();
  const today = currentChinaDate();
  return (summary.rows || []).filter(row => row.date <= today).map(row => normalizeFundFlowRecord({
    code,
    tradeDate:row.date,
    mainNetAmount:row.mainNetInflow,
    mainNetPct:row.mainNetPct,
    provider,
    definitionId,
    phase:row.date < today ? 'historical-final' : 'final-unverified',
    origin,
    fetchedAt,
    firstObservedAt:fetchedAt,
    evidenceLocator:summary.evidenceUrl || `${provider}:${code}:${row.date}`,
    qualityFlags:['provider-history-record', ...(summary.qualityFlags || [])]
  }, {amountUnit:'CNY', ratioUnit:'percent'})).filter(row => row.mainNetAmount !== null);
}

function summarizeFundFlowCoverage(coverage, source = '', requestedDays = coverage.expectedDates?.length || 0) {
  const insufficientHistory = requestedDays > 0 && (coverage.expectedDates?.length || 0) < requestedDays;
  const normalizedCoverage = insufficientHistory && coverage.status === 'complete' ? {
    ...coverage,
    status:'partial',
    comparableSeriesComplete:false,
    insufficientHistory:true,
    errors:[...(coverage.errors || []), `有效交易日样本${coverage.expectedDates.length}/${requestedDays}`]
  } : coverage;
  const rows = (normalizedCoverage.finalDailyRows || []).map(row => ({
    date:row.tradeDate,
    mainNetInflow:row.mainNetAmount,
    mainNetPct:row.mainNetPct,
    mainInflow:null,
    mainOutflow:null,
    provider:row.provider,
    definitionId:row.definitionId
  }));
  const ratios = rows.map(row => row.mainNetPct).filter(value => finiteNumber(value) !== null);
  return {
    available:rows.length > 0,
    estimated:false,
    days:rows.length,
    requestedDays:requestedDays || normalizedCoverage.expectedDates?.length || rows.length,
    complete:normalizedCoverage.status === 'complete',
    coverageStatus:normalizedCoverage.status,
    coverage:normalizedCoverage,
    startDate:rows[0]?.date || '',
    endDate:rows.at(-1)?.date || '',
    rows,
    archiveRecords:normalizedCoverage.finalDailyRows || [],
    mainNetInflow:rows.length ? rows.reduce((sum,row)=>sum+Number(row.mainNetInflow),0) : null,
    netRatio:ratios.length ? average(ratios) : null,
    mainInflow:null,
    mainOutflow:null,
    grossFlowsAvailable:false,
    positiveDays:rows.filter(row=>row.mainNetInflow > 0).length,
    source:source || [normalizedCoverage.provider,normalizedCoverage.definitionId].filter(Boolean).join(' / '),
    fallbackReason:normalizedCoverage.status === 'complete' ? ''
      : insufficientHistory ? `有效交易日样本仅${normalizedCoverage.expectedDates.length}/${requestedDays}日`
      : `逐日资金${normalizedCoverage.coveredDates.length}/${normalizedCoverage.expectedDates.length}日，缺${normalizedCoverage.missingDates.length}日${normalizedCoverage.status === 'conflict' ? `，冲突${normalizedCoverage.conflicts.length}日` : ''}`
  };
}

function applyExpectedFundFlowCoverage(code, summary, expectedDates, endDate = expectedDates.at(-1) || '') {
  if (!summary?.available || !expectedDates.length) return {...summary, complete:false, coverageStatus:'unverified-window'};
  const records = summary.archiveRecords?.length ? summary.archiveRecords
    : fundFlowArchiveRecords(code, summary, summary.provider || 'legacy-online', summary.definitionId || 'legacy-unverified-v1');
  const coverage = assessFundFlowCoverage({code, records, expectedDates, endDate});
  return {...summary, ...summarizeFundFlowCoverage(coverage, summary.source, summary.requestedDays || expectedDates.length), archiveRecords:records,
    sourceErrors:summary.sourceErrors || [], fetchedAt:summary.fetchedAt};
}

async function fetchDailyFundFlowHistory(code, days = 10, force = false, expectedDates = []) {
  const normalizedExpectedDates = [...new Set((expectedDates || []).filter(date => /^\d{4}-\d{2}-\d{2}$/.test(date)))].sort().slice(-days);
  const endDate = normalizedExpectedDates.at(-1) || '';
  const cacheKey = `daily:${code}:${days}:${normalizedExpectedDates.join(',') || 'unverified'}`;
  const cached = readDailyFundFlowHistoryCache(stockFundFlowHistoryCache, cacheKey, endDate, force);
  if (cached) return {...cached, cached:true};
  let localCoverage = null;
  if (normalizedExpectedDates.length) {
    localCoverage = await getFundFlowHistoryStore().query({code, startDate:normalizedExpectedDates[0], endDate,
      expectedDates:normalizedExpectedDates});
    if (localCoverage.status === 'complete' && normalizedExpectedDates.length >= days) {
      return writeTimedCache(stockFundFlowHistoryCache, cacheKey,
        {...summarizeFundFlowCoverage(localCoverage, '本地逐日资金档案', days), cached:true});
    }
  }
  const params = new URLSearchParams({secid:secidOf(code), lmt:String(days), klt:'101', fields1:'f1,f2,f3,f7',
    fields2:'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61,f62,f63,f64,f65', ut:'b2884a393a59ad64002292a3e90d46a5'});
  const sources = [
    {name:'大波浪公开逐日资金页', provider:'yyqyx-public-page', definitionId:'yyqyx-visible-main-rounded-v1', origin:'historical-page', load:async timeout=>{
      const url = `https://www.yyqyx.com/s/${code}.${marketPrefixOf(code).toUpperCase()}`;
      const rows = parseYyqyxFundFlowTable(await requestText(url, timeout,
        {Referer:'https://www.yyqyx.com/', Accept:'text/html'}, 'utf8', 1, 500_000), code, days);
      return {available:rows.length > 0, estimated:false, days:rows.length, requestedDays:days,
        startDate:rows[0]?.date || '', endDate:rows.at(-1)?.date || '', rows,
        mainNetInflow:rows.reduce((sum,row)=>sum+row.mainNetInflow,0), netRatio:null,
        mainInflow:null, mainOutflow:null, grossFlowsAvailable:false,
        positiveDays:rows.filter(row=>row.mainNetInflow > 0).length,
        source:'大波浪公开逐日资金页（取整）', evidenceUrl:url, qualityFlags:['rounded-public-page']};
    }},
    {name:'东方财富历史资金', provider:'eastmoney-push2his', definitionId:'eastmoney-main-order-day-v1', load:async timeout=>{
      const json = JSON.parse(await requestText(`https://push2his.eastmoney.com/api/qt/stock/fflow/daykline/get?${params}`, timeout, {}, 'utf8', 1, 2_000_000));
      if (json.rc !== 0 || json.data?.code !== code) return {available:false,rows:[],endpointError:`业务码${json.rc ?? 'unknown'}`};
      return summarizeEastmoneyFundHistory(json.data.klines, days);
    }},
    {name:'新浪历史资金流向', provider:'sina-moneyflow', definitionId:'sina-moneyflow-v1', load:timeout=>fetchSinaFundFlowHistory(code,days,force,timeout)},
    {name:'东方财富访客逐日资金', provider:'eastmoney-webguest', definitionId:'eastmoney-main-order-day-v1', load:async timeout=>{
      const json = JSON.parse(await requestText(`https://push2.eastmoney.com/webguest/api/qt/stock/fflow/daykline/get?${params}`, timeout, {}, 'utf8', 1, 2_000_000));
      if (json.rc !== 0 || json.data?.code !== code) return {available:false,rows:[],endpointError:`业务码${json.rc ?? 'unknown'}`};
      return summarizeEastmoneyFundHistory(json.data.klines,days);
    }}
  ];
  const sourceErrors = [];
  let best = localCoverage?.finalDailyRows?.length ? summarizeFundFlowCoverage(localCoverage, '本地逐日资金档案', days) : null;
  const interactionDeadline = Date.now() + 10000;
  for (const source of sources) {
    try {
      const remaining = interactionDeadline - Date.now();
      if (remaining < 500) {
        sourceErrors.push(`${source.name}：超过本轮10秒总预算，未继续请求`);
        break;
      }
      const value = await fundFlowRequestCoordinator.run({provider:source.provider,key:`${code}:${days}`,force},
        () => source.load(Math.min(5000, remaining)));
      if (!value?.available) throw new Error(value?.endpointError || (value?.negativeCached ? '空业务响应处于负缓存期' : '未返回有效逐日明细'));
      const definitionId = value.definitionId || source.definitionId;
      const archiveRecords = fundFlowArchiveRecords(code, value, source.provider, definitionId, source.origin || 'historical-api');
      let candidate;
      if (isMainThread && archiveRecords.length) {
        const store = getFundFlowHistoryStore();
        await store.merge(archiveRecords);
        if (normalizedExpectedDates.length) {
          const mergedCoverage = await store.query({code, startDate:normalizedExpectedDates[0], endDate,
            expectedDates:normalizedExpectedDates});
          candidate = {...value,
            ...summarizeFundFlowCoverage(mergedCoverage, `本地逐日资金档案 (${mergedCoverage.provider})`, days),
            archiveRecords:mergedCoverage.finalDailyRows || [], sourceErrors:value.sourceErrors || [], fetchedAt:value.fetchedAt};
        }
      }
      if (!candidate) candidate = applyExpectedFundFlowCoverage(code,
        {...value, source:source.name, provider:source.provider, definitionId, archiveRecords},
        normalizedExpectedDates, endDate);
      const sameCompleteness = Boolean(candidate.complete) === Boolean(best?.complete);
      if (!best || candidate.complete && !best.complete || sameCompleteness && (candidate.endDate > best.endDate
        || candidate.endDate === best.endDate && candidate.days > best.days)) best = candidate;
      if (candidate.complete) break;
      sourceErrors.push(`${source.name}仅返回${value.days}/${days}日`);
    } catch (error) { sourceErrors.push(`${source.name}：${error.message || error}`); }
  }
  appendLogLine({type:best?.complete ? 'info' : 'warn', action:'daily_fund_flow', message:'逐日资金来源核验',
    detail:{code, requestedDays:days, expectedDates:normalizedExpectedDates.length, actualDays:best?.days || 0,
      coverageStatus:best?.coverageStatus || 'unavailable',
      missingDates:best?.coverage?.missingDates || (best ? [] : normalizedExpectedDates),
      endDate:best?.endDate || '', source:best?.source || '', sourceErrors}});
  if (isMainThread) await getFundFlowHistoryStore().writeProviderHealth(fundFlowRequestCoordinator.snapshot()).catch(error => {
    appendLogLine({type:'warn',action:'fund_flow_health_write_failed',message:'资金来源健康状态保存失败',stack:error.stack || String(error)});
  });
  if (!best) throw new Error(sourceErrors.join('；'));
  const complete = normalizedExpectedDates.length ? best.coverageStatus === 'complete' : false;
  return writeTimedCache(stockFundFlowHistoryCache,cacheKey,{...best, requestedDays:days, complete,
    sourceErrors, fallbackReason:complete ? '' : [best.fallbackReason || `逐日资金仅取得${best.days}/${days}日`,...sourceErrors].filter(Boolean).join('；'),
    fetchedAt:new Date().toISOString()});
}

function normalizeSinaHistoryRows(rows) {
  // Sina reports shares; all internal candles and quote volumes use lots of 100 shares.
  return normalizeHistoryRows(rows).map(row => ({ ...row, volume: row.volume === null ? null : row.volume / 100 }));
}

function aggregateHistoryPeriod(rows, period) {
  const groups = new Map();
  normalizeHistoryRows(rows).forEach(row => {
    const date = new Date(`${row.date}T00:00:00Z`);
    if (!Number.isFinite(date.getTime())) return;
    if (period === 'week') date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
    const key = period === 'month' ? row.date.slice(0, 7) : date.toISOString().slice(0, 10);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  });
  return [...groups.values()].map(group => {
    const first = group[0];
    const last = group.at(-1);
    const candle = {
      date: last.date,
      open: first.open,
      high: Math.max(...group.map(row => row.high)),
      low: Math.min(...group.map(row => row.low)),
      close: last.close,
      volume: group.reduce((sum, row) => sum + (row.volume || 0), 0)
    };
    if (group.some(row => Number.isFinite(row.amount))) {
      candle.amount = group.reduce((sum, row) => sum + (row.amount || 0), 0);
    }
    return candle;
  });
}

function mergeQuoteIntoHistory(history, quote) {
  const merged = [...(history || [])];
  if (!quote?.tradeDate || !(quote.price > 0)) return merged;
  const isFinal = Date.parse(quote.quoteObservedAt || '') >= Date.parse(`${quote.tradeDate}T15:00:00+08:00`);
  const liveRow = {
    date: quote.tradeDate,
    open: quote.open || quote.price,
    close: quote.price,
    high: quote.high || quote.price,
    low: quote.low || quote.price,
    volume: quote.volume || 0,
    amount: quote.amount || 0,
    isFinal,
    observedAt:quote.quoteObservedAt || '',
    source:quote.source || ''
  };
  const existingIndex = merged.findIndex(row => row.date === quote.tradeDate);
  if (existingIndex >= 0) merged[existingIndex] = { ...merged[existingIndex], ...liveRow };
  else merged.push(liveRow);
  return merged.sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

async function fetchTencentHistory(code, count = 120) {
  const symbol = `${marketPrefixOf(code)}${code}`;
  const json = await getJsonWithRetry(`https://ifzq.gtimg.cn/appstock/app/fqkline/get?param=${symbol},day,,,${count},qfq&_=${Date.now()}`, 1);
  const data = json?.data?.[symbol] || {};
  return normalizeHistoryRows(data.qfqday || data.day || []);
}

async function fetchSinaHistory(code, count = 66) {
  const symbol = `${marketPrefixOf(code)}${code}`;
  const safeCount = Math.max(20, Math.min(1000, Number(count) || 66));
  const text = await getText(`https://quotes.sina.cn/cn/api/jsonp_v2.php/var%20history=/CN_MarketDataService.getKLineData?symbol=${symbol}&scale=240&ma=no&datalen=${safeCount}`, { Referer: 'https://finance.sina.com.cn/' });
  const jsonText = (text.match(/=\s*\(([\s\S]*?)\);?\s*$/) || [])[1];
  if (!jsonText) throw new Error('新浪日线返回格式异常');
  return normalizeSinaHistoryRows(JSON.parse(jsonText));
}

function average(values) {
  const valid = values.filter(Number.isFinite);
  return valid.length ? valid.reduce((sum, value) => sum + value, 0) / valid.length : null;
}

function roundMetric(value, digits = 2) {
  return Number.isFinite(value) ? Number(value.toFixed(digits)) : null;
}

function emaSeries(values, span) {
  if (!values.length) return [];
  const multiplier = 2 / (span + 1);
  const output = [values[0]];
  for (let index = 1; index < values.length; index++) output.push(values[index] * multiplier + output[index - 1] * (1 - multiplier));
  return output;
}

function standardDeviation(values) {
  const mean = average(values);
  if (mean == null || !values.length) return null;
  return Math.sqrt(average(values.map(value => (value - mean) ** 2)) || 0);
}

function percentageReturn(rows, days) {
  const start = rows.at(-(days + 1));
  const latest = rows.at(-1);
  return start?.close ? (latest.close / start.close - 1) * 100 : null;
}

function analyzeConsolidationBreakout(history) {
  const rows = (history || []).filter(row => Number.isFinite(row?.close) && Number.isFinite(row?.volume))
    .map(row => ({
      ...row,
      open: Number.isFinite(row.open) ? row.open : row.close,
      high: Number.isFinite(row.high) ? row.high : row.close,
      low: Number.isFinite(row.low) ? row.low : row.close
    })).slice(-120);
  const empty = {
    available: false, isConsolidating: false, status: '数据不足', technicalScore: 0,
    boxDays: 0, boxLow: null, boxHigh: null, rangePct: null, distanceToBreakoutPct: null,
    volumeCompressionRatio: null, pressureTestCount: 0, failedPressureCount: 0,
    breakoutConfirmed: false, overheated: false, explosiveVolume: false, explosiveVolumeCount: 0,
    summary: '历史行情不足，暂不能评估横盘突破', trigger: '', invalidation: ''
  };
  if (rows.length < 35) return empty;
  const latest = rows.at(-1);
  const candidates = [12, 11, 10, 9, 8, 7].map(days => {
    const startIndex = rows.length - days - 1;
    const boxRows = rows.slice(startIndex, -1);
    const boxHigh = Math.max(...boxRows.map(row => row.high));
    const boxLow = Math.min(...boxRows.map(row => row.low));
    const center = (boxHigh + boxLow) / 2;
    const rangePct = center ? (boxHigh - boxLow) / center * 100 : Infinity;
    const averageAbsChangePct = average(boxRows.slice(1).map((row, index) => {
      const previous = boxRows[index].close;
      return previous ? Math.abs(row.close / previous - 1) * 100 : 0;
    }));
    return { days, startIndex, boxRows, boxHigh, boxLow, rangePct, averageAbsChangePct };
  });
  const box = candidates.find(item => item.rangePct <= 10 && item.averageAbsChangePct <= 2.5);
  if (!box) return { ...empty, available: true, status: '非横盘', summary: '最近7至12日未形成稳定横盘箱体' };

  const prior20Volume = average(rows.slice(-21, -1).map(row => row.volume)) || latest.volume;
  const recent5Volume = average(rows.slice(-5).map(row => row.volume)) || latest.volume;
  const volumeCompressionRatio = prior20Volume ? recent5Volume / prior20Volume : 1;
  let pressureTestCount = 0;
  let failedPressureCount = 0;
  let explosiveVolumeCount = 0;
  box.boxRows.forEach((row, offset) => {
    const index = box.startIndex + offset;
    const priorVolume = average(rows.slice(Math.max(0, index - 20), index).map(item => item.volume));
    const nearTop = row.high >= box.boxHigh * .985;
    const volumeRatio = priorVolume ? row.volume / priorVolume : 0;
    if (!nearTop) return;
    if (isExplosiveVolume(volumeRatio)) {
      explosiveVolumeCount++;
      return;
    }
    if (!isControlledVolumeExpansion(volumeRatio)) return;
    pressureTestCount++;
    const dayRange = Math.max(row.high - row.low, row.close * .001);
    const upperShadowRatio = (row.high - Math.max(row.open, row.close)) / dayRange;
    const closePosition = (row.close - row.low) / dayRange;
    if (upperShadowRatio > .45 || closePosition < .45) failedPressureCount++;
  });

  const closes = rows.map(row => row.close);
  const ma5 = average(closes.slice(-5));
  const ma10 = average(closes.slice(-10));
  const ma20 = average(closes.slice(-20));
  const ma20FiveDaysAgo = average(closes.slice(-25, -5));
  const shortAverageHealthy = ma5 >= ma10 * .995;
  const mediumAverageHealthy = ma20 >= ma20FiveDaysAgo * .99;
  const distanceToBreakoutPct = (box.boxHigh - latest.close) / box.boxHigh * 100;
  const currentVolumeRatio = prior20Volume ? latest.volume / prior20Volume : 0;
  const explosiveVolume = isExplosiveVolume(currentVolumeRatio);
  const breakoutConfirmed = latest.close > box.boxHigh && isControlledVolumeExpansion(currentVolumeRatio);
  const breakdown = latest.close < box.boxLow * .99;
  const return20 = percentageReturn(rows, 20) || 0;
  const overheated = return20 > 30 || latest.close > box.boxHigh * 1.08 || explosiveVolume;
  const isConsolidating = !breakdown && !overheated && (latest.close <= box.boxHigh * 1.02 || breakoutConfirmed);

  let technicalScore = 30;
  technicalScore += box.rangePct <= 7 ? 10 : 6;
  if (distanceToBreakoutPct >= 0 && distanceToBreakoutPct <= 4) technicalScore += 15;
  if (shortAverageHealthy) technicalScore += 10;
  if (mediumAverageHealthy) technicalScore += 10;
  if (volumeCompressionRatio <= .95) technicalScore += 8;
  if (pressureTestCount) technicalScore += 10;
  if (failedPressureCount) technicalScore -= 8;
  if (explosiveVolumeCount) technicalScore -= 8;
  if (breakoutConfirmed) technicalScore += 20;
  if (overheated) technicalScore -= explosiveVolume ? 25 : 15;
  if (breakdown) technicalScore -= 25;
  technicalScore = clampRecommendationScore(technicalScore);

  const status = breakdown || overheated ? '结构偏弱'
    : breakoutConfirmed ? '突破确认'
      : technicalScore >= 70 && distanceToBreakoutPct <= 2 ? '接近突破'
        : technicalScore >= 58 ? '突破蓄势' : '横盘观察';
  const summary = `近${box.days}日横盘箱体${box.boxLow.toFixed(2)}-${box.boxHigh.toFixed(2)}元，箱体宽度${box.rangePct.toFixed(1)}%，现价距箱顶${distanceToBreakoutPct >= 0 ? distanceToBreakoutPct.toFixed(1) + '%' : '已越过' + Math.abs(distanceToBreakoutPct).toFixed(1) + '%'}；量能压缩比${volumeCompressionRatio.toFixed(2)}，有效放量试压${pressureTestCount}次${failedPressureCount ? `，其中${failedPressureCount}次冲高回落` : ''}${explosiveVolumeCount ? `，另有${explosiveVolumeCount}次爆量不计入有效试压` : ''}${explosiveVolume ? `；当前量比${currentVolumeRatio.toFixed(2)}超过4.0倍，属于爆量` : ''}`;
  return {
    available: true, isConsolidating, status, technicalScore,
    boxDays: box.days, boxLow: roundMetric(box.boxLow), boxHigh: roundMetric(box.boxHigh),
    rangePct: roundMetric(box.rangePct, 1), distanceToBreakoutPct: roundMetric(distanceToBreakoutPct, 1),
    volumeCompressionRatio: roundMetric(volumeCompressionRatio), pressureTestCount, failedPressureCount, explosiveVolumeCount,
    breakoutConfirmed, overheated, explosiveVolume, currentVolumeRatio: roundMetric(currentVolumeRatio),
    shortAverageHealthy, mediumAverageHealthy, summary,
    trigger: `放量收盘突破${box.boxHigh.toFixed(2)}元，成交量达到20日均量1.5-4.0倍`,
    invalidation: `收盘跌破${box.boxLow.toFixed(2)}元，或放量冲高回落后连续两日未收复箱顶`
  };
}

function analyzeAccumulationSetup(history) {
  const rows = (history || []).filter(row => Number.isFinite(row?.close) && Number.isFinite(row?.volume)).slice(-120);
  const empty = {
    passed: false, bullishAlignment: false, diverging: false, notMainWave: false,
    volumeSurgeCount: 0, surgePriceRisePct: null, summary: '蓄势结构数据不足'
  };
  if (rows.length < 65) return empty;
  const closes = rows.map(row => row.close);
  const periods = [5, 10, 20, 30, 60];
  const averagesAt = index => periods.map(period => index >= period - 1
    ? average(closes.slice(index - period + 1, index + 1)) : null);
  const spreadOf = values => {
    if (values.some(value => !Number.isFinite(value))) return null;
    const center = average(values);
    return center ? (Math.max(...values) - Math.min(...values)) / center * 100 : null;
  };

  const adhesionCandidates = [];
  for (let index = Math.max(59, rows.length - 45); index <= rows.length - 8; index++) {
    const values = averagesAt(index);
    const spreadPct = spreadOf(values);
    const baseRows = rows.slice(Math.max(0, index - 59), index + 1);
    const low = Math.min(...baseRows.map(row => row.low ?? row.close));
    const high = Math.max(...baseRows.map(row => row.high ?? row.close));
    const bottomPositionPct = high > low ? (rows[index].close - low) / (high - low) * 100 : 50;
    if (spreadPct !== null && spreadPct <= 4 && bottomPositionPct <= 55) {
      adhesionCandidates.push({ index, date: rows[index].date || '', close: rows[index].close, spreadPct, bottomPositionPct });
    }
  }
  if (!adhesionCandidates.length) return { ...empty, summary: '近阶段未识别到底部五线粘合' };
  const adhesion = adhesionCandidates.sort((a, b) => (a.spreadPct + a.bottomPositionPct * .02) - (b.spreadPct + b.bottomPositionPct * .02))[0];
  const currentAverages = averagesAt(rows.length - 1);
  const earlierAverages = averagesAt(rows.length - 4);
  const currentSpreadPct = spreadOf(currentAverages);
  const bullishAlignment = currentAverages.every((value, index) => index === currentAverages.length - 1 || value > currentAverages[index + 1]);
  const averagesRising = currentAverages.slice(0, 4).every((value, index) => value >= earlierAverages[index]);
  const diverging = averagesRising && currentSpreadPct !== null && currentSpreadPct >= Math.max(1.2, adhesion.spreadPct + .5);

  const surgeCandidates = [];
  for (let index = Math.max(20, adhesion.index + 1); index < rows.length; index++) {
    const priorVolume = average(rows.slice(index - 20, index).map(row => row.volume));
    const ratio = priorVolume ? rows[index].volume / priorVolume : 0;
    const previousClose = rows[index - 1].close;
    const dayChangePct = previousClose ? (rows[index].close / previousClose - 1) * 100 : 0;
    if (!isControlledVolumeExpansion(ratio) || dayChangePct < -1 || dayChangePct > 5.5) continue;
    const candidate = { index, date: rows[index].date || '', close: rows[index].close, ratio, dayChangePct };
    const previous = surgeCandidates.at(-1);
    if (previous && candidate.index - previous.index < 3) {
      if (candidate.ratio > previous.ratio) surgeCandidates[surgeCandidates.length - 1] = candidate;
    } else surgeCandidates.push(candidate);
  }
  let surgeTriple = null;
  for (let first = 0; first < surgeCandidates.length - 2; first++) {
    for (let second = first + 1; second < surgeCandidates.length - 1; second++) {
      for (let third = second + 1; third < surgeCandidates.length; third++) {
        const triple = [surgeCandidates[first], surgeCandidates[second], surgeCandidates[third]];
        const risePct = (triple[2].close / triple[0].close - 1) * 100;
        const pricesRising = triple[1].close >= triple[0].close * .99 && triple[2].close >= triple[1].close * .99;
        if (pricesRising && risePct >= 1.5 && risePct <= 18) surgeTriple = { rows: triple, risePct };
      }
    }
  }
  const baseRisePct = (rows.at(-1).close / adhesion.close - 1) * 100;
  const return20 = percentageReturn(rows, 20) || 0;
  const notMainWave = baseRisePct >= 2 && baseRisePct <= 30 && return20 <= 25;
  const passed = bullishAlignment && diverging && Boolean(surgeTriple) && notMainWave;
  const summary = passed
    ? `${adhesion.date || '阶段底部'}五线粘合后开始多头发散；识别${surgeCandidates.length}次温和放量，最近三次价格重心抬高${surgeTriple.risePct.toFixed(1)}%，区间上涨${baseRisePct.toFixed(1)}%，尚未进入快速主升`
    : `五线粘合${adhesion.spreadPct.toFixed(2)}%；多头排列${bullishAlignment ? '成立' : '未成立'}，发散${diverging ? '成立' : '未成立'}，温和放量${surgeCandidates.length}次，区间涨幅${baseRisePct.toFixed(1)}%`;
  return {
    passed, bullishAlignment, diverging, notMainWave, summary,
    adhesionDate: adhesion.date, adhesionSpreadPct: roundMetric(adhesion.spreadPct),
    currentSpreadPct: roundMetric(currentSpreadPct), baseRisePct: roundMetric(baseRisePct),
    volumeSurgeCount: surgeCandidates.length,
    surgePriceRisePct: surgeTriple ? roundMetric(surgeTriple.risePct) : null,
    surgeDates: surgeTriple ? surgeTriple.rows.map(row => row.date) : []
  };
}

function assessCurrentEntry({
  latestPrice, ma5, ma10, ma20, ma30, supportPrice, resistance, volumeRatio, intradayCumulativeVolumeRatio = null, rsi14,
  breakoutStatus, accumulationSetup = null, consolidationBreakout = null,
  macdHistogram = null, return20 = null, observationPhase = null, firstPullback = false
}) {
  const price = Number(latestPrice);
  const support = Number(supportPrice);
  const breakout = Number(resistance);
  const effectiveVolume = finiteNumber(volumeRatio) !== null ? finiteNumber(volumeRatio)
    : observationPhase?.phase === 'intraday' ? finiteNumber(intradayCumulativeVolumeRatio) : null;
  const ratio = effectiveVolume === null ? NaN : Number(effectiveVolume);
  const evidence = [
    `现价${Number.isFinite(price) ? price.toFixed(2) : '--'}元`,
    `突破位${Number.isFinite(breakout) ? breakout.toFixed(2) : '--'}元`,
    `MA30 ${Number.isFinite(Number(ma30)) ? Number(ma30).toFixed(2) : '--'}元`,
    `量比${Number.isFinite(ratio) ? ratio.toFixed(2) : '--'}`
  ];
  const accumulationSignalCount = [
    accumulationSetup?.bullishAlignment,
    accumulationSetup?.diverging,
    accumulationSetup?.notMainWave
  ].filter(Boolean).length;
  const suspectedAccumulation = Boolean(!accumulationSetup?.passed
    && accumulationSetup?.adhesionDate
    && Number(accumulationSetup?.volumeSurgeCount || 0) >= 2
    && accumulationSignalCount >= 2);
  const accumulationSummary = !accumulationSetup
    ? '吸筹评估数据不足'
    : accumulationSetup.passed
      ? `吸筹特征成立：${accumulationSetup.summary}`
      : suspectedAccumulation
        ? `疑似吸筹：${accumulationSetup.summary}`
        : `吸筹证据不足：${accumulationSetup.summary || '未识别到底部均线粘合和温和放量组合'}`;
  const compression = finiteNumber(consolidationBreakout?.volumeCompressionRatio);
  const outsideBox = Boolean(consolidationBreakout?.isConsolidating
    && finiteNumber(consolidationBreakout.boxLow) > 0 && finiteNumber(consolidationBreakout.boxHigh) > 0
    && (price > consolidationBreakout.boxHigh || price < consolidationBreakout.boxLow));
  const washoutSummary = !consolidationBreakout || !consolidationBreakout.available
    ? '洗盘评估数据不足'
    : outsideBox ? '现价已离开原箱体，不再按箱内洗盘判断；需重新核验突破或破位条件'
    : consolidationBreakout.isConsolidating && Number.isFinite(compression) && compression <= 1
      ? `洗盘特征成立：${consolidationBreakout.summary}`
      : consolidationBreakout.isConsolidating
        ? `洗盘待确认：已形成${consolidationBreakout.boxDays || '--'}日箱体，但量能压缩比${Number.isFinite(compression) ? compression.toFixed(2) : '--'}尚未体现缩量`
        : `洗盘证据不足：${consolidationBreakout.summary || '最近7至12日未形成稳定横盘箱体'}`;
  const structureSummary = `${accumulationSummary}；${washoutSummary}`;
  const hasStructureSignal = Boolean(accumulationSetup?.passed || suspectedAccumulation
    || consolidationBreakout?.available && consolidationBreakout.isConsolidating);
  const withStructure = result => hasStructureSignal ? { ...result, structureSummary } : result;
  if (![latestPrice, supportPrice, resistance, ma5, ma10, ma20, ma30].every(value => finiteNumber(value) > 0)
    || effectiveVolume === null || ratio < 0) {
    return withStructure({ allowed: false, status: '数据待补充', tone: 'neutral', summary: '关键价格、均线或量能数据不足，暂不形成入场结论。', evidence });
  }
  const trendBroken = price < support * .99 || (price < Number(ma30) && Number(ma5) < Number(ma10) && Number(ma20) < Number(ma30));
  if (trendBroken) {
    return withStructure({ allowed: false, status: '破位', tone: 'negative', summary: `现价${price.toFixed(2)}元已跌破支撑${support.toFixed(2)}元或处于MA30 ${Number(ma30).toFixed(2)}元下方，短期均线转弱，当前走势已经破位，不建议入场。`, evidence });
  }
  if (isExplosiveVolume(ratio)) {
    return withStructure({ allowed: false, status: '爆量观察', tone: 'negative', summary: `当前量比${ratio.toFixed(2)}已超过4.0倍，属于爆量，波动和冲高回落风险偏高，不建议追入。`, evidence });
  }
  if (breakoutStatus === '结构偏弱') {
    return withStructure({ allowed: false, status: '结构偏弱', tone: 'negative', summary: '横盘或量价结构已经转弱，当前不建议入场，等待重新站回关键均线和支撑位。', evidence });
  }
  if (firstPullback && observationPhase?.phase === 'closed') {
    return withStructure({allowed:false, status:'首次缩量回踩，核验承接', tone:'warning', setupType:'first-pullback',
      summary:`近期1.5-4.0倍放量突破后首次缩量回踩，现价${price.toFixed(2)}元回到MA20 ${Number(ma20).toFixed(2)}元附近，量比${ratio.toFixed(2)}，收盘未失守突破支撑。继续核验阶段主力资金和次日承接；若跌破突破支撑或MA20，回踩条件失效。`, evidence});
  }
  const priceConfirmed = price > breakout;
  const breakoutAdvancePct = breakout ? (price / breakout - 1) * 100 : 0;
  const trendConfirmed = price >= Number(ma30) && Number(ma5) >= Number(ma10) && Number(ma20) >= Number(ma30) * .98;
  const momentumHealthy = !Number.isFinite(Number(rsi14)) || Number(rsi14) <= 75;
  if (priceConfirmed && breakoutAdvancePct > 5) {
    return withStructure({ allowed: false, status: '不宜追高', tone: 'warning', summary: `现价${price.toFixed(2)}元已高于突破位${breakout.toFixed(2)}元${breakoutAdvancePct.toFixed(1)}%，偏离突破位较远，当前不建议追入，等待回踩确认。`, evidence });
  }
  if (priceConfirmed && trendConfirmed && momentumHealthy && isControlledVolumeExpansion(ratio) && observationPhase?.phase === 'intraday') {
    return withStructure({ allowed: false, status: '盘中突破，等待收盘确认', tone: 'warning',
      summary: `盘中价格${price.toFixed(2)}元已越过突破位${breakout.toFixed(2)}元，当前累计量比${ratio.toFixed(2)}。盘中累计成交量不能直接替代完整交易日量能，等待收盘仍站稳突破位后再评估。`,
      evidence:[...evidence, observationPhase.label] });
  }
  if (priceConfirmed && trendConfirmed && momentumHealthy && isControlledVolumeExpansion(ratio)
    && observationPhase?.phase === 'closed') {
    return withStructure({ allowed: true, status: '可分批入场', tone: 'positive', summary: `现价${price.toFixed(2)}元已收盘突破${breakout.toFixed(2)}元，站上MA30 ${Number(ma30).toFixed(2)}元，MA5不低于MA10，量比${ratio.toFixed(2)}处于1.5-4.0倍有效放量区间，可考虑分批入场。`, evidence });
  }
  if (priceConfirmed && observationPhase?.phase !== 'closed') {
    return withStructure({allowed:false,status:'收盘状态待核验',tone:'warning',
      summary:`现价${price.toFixed(2)}元越过突破位${breakout.toFixed(2)}元，但完整收盘和日量能尚未核验，不按已确认突破入场。`,evidence});
  }
  if (priceConfirmed && ratio < CONTROLLED_VOLUME_MIN) {
    return withStructure({ allowed: false, status: '等待确认', tone: 'warning', summary: `现价${price.toFixed(2)}元虽已越过突破位${breakout.toFixed(2)}元，但量比${ratio.toFixed(2)}未达到1.5倍，有效放量尚未确认，暂不入场。`, evidence });
  }
  if (outsideBox) {
    return withStructure({allowed:false,status:'离开箱体，等待确认',tone:'warning',
      summary:`现价${price.toFixed(2)}元已离开${Number(consolidationBreakout.boxLow).toFixed(2)}-${Number(consolidationBreakout.boxHigh).toFixed(2)}元原箱体，不能继续按箱内洗盘或低吸判断；当前均线、量能尚未共同确认有效突破，等待承接或支撑重新形成。`, evidence});
  }
  if (accumulationSetup?.passed) {
    const lowBuyCandidate = price >= support * .99
      && price <= Math.min(breakout * .98, Math.max(Number(ma20), Number(ma30)) * 1.06);
    const volumeDescription = ratio < 1 ? '当前缩量，抛压未明显放大' : `当前量比${ratio.toFixed(2)}，量能仍属温和`;
    const macdDescription = Number.isFinite(Number(macdHistogram))
      ? Number(macdHistogram) >= 0 ? 'MACD动能未转弱' : 'MACD仍待修复'
      : 'MACD数据待补充';
    return withStructure({
      allowed: false,
      status: lowBuyCandidate ? '底部吸筹观察' : '吸筹后等待回踩',
      tone: 'warning',
      setupType: 'bottom-accumulation',
      lowBuyCandidate,
      summary: `底部吸筹结构：${accumulationSetup.summary || '均线收敛后出现温和放量'}；${volumeDescription}，${macdDescription}${Number.isFinite(Number(return20)) ? `，近20日涨跌${Number(return20).toFixed(1)}%` : ''}。${lowBuyCandidate ? '价格仍处于支撑与箱顶之间，可等待阶段资金进一步确认后考虑分批低吸。' : '价格已离开低吸区，等待回踩关键均线后再评估。'}`,
      evidence: [...evidence, `温和放量${accumulationSetup.volumeSurgeCount || 0}次`, macdDescription]
    });
  }
  if (suspectedAccumulation) {
    const lowBuyCandidate = price >= support * .99
      && price <= Math.min(breakout * .98, Math.max(Number(ma20), Number(ma30)) * 1.06);
    return withStructure({
      allowed: false,
      status: '疑似吸筹，等待确认',
      tone: 'warning',
      setupType: 'bottom-accumulation',
      lowBuyCandidate,
      summary: `均线粘合、多头发散和温和放量已有部分吸筹特征，但尚未全部满足严格吸筹条件。当前量比${ratio.toFixed(2)}，${lowBuyCandidate ? '价格仍在支撑与阻力之间，可继续观察阶段资金是否连续净流入。' : '价格不在低吸区，等待回踩后再评估。'}`,
      evidence: [...evidence, `温和放量${accumulationSetup.volumeSurgeCount || 0}次`, '吸筹证据部分成立']
    });
  }
  if (consolidationBreakout?.available && consolidationBreakout.isConsolidating) {
    const boxLow = Number(consolidationBreakout.boxLow);
    const boxHigh = Number(consolidationBreakout.boxHigh);
    const compression = finiteNumber(consolidationBreakout.volumeCompressionRatio);
    const boxPosition = Number.isFinite(boxLow) && Number.isFinite(boxHigh) && boxHigh > boxLow
      ? (price - boxLow) / (boxHigh - boxLow) : null;
    const looksLikeWashout = Number.isFinite(compression) && compression <= 1
      && Number(consolidationBreakout.failedPressureCount || 0) <= 1;
    const lowBuyCandidate = looksLikeWashout && trendConfirmed && momentumHealthy && Number.isFinite(boxPosition)
      && boxPosition >= .1 && boxPosition <= .65 && price >= support * .99;
    const nearBoxTop = Number.isFinite(boxPosition) && boxPosition > .7;
    if (looksLikeWashout) {
      return withStructure({
        allowed: false,
        status: lowBuyCandidate ? '震荡洗盘观察' : nearBoxTop ? '震荡洗盘，等待回踩' : '震荡洗盘观察',
        tone: 'warning',
        setupType: 'sideways-washout',
        lowBuyCandidate,
        summary: `近${consolidationBreakout.boxDays || '--'}日维持${Number.isFinite(boxLow) ? boxLow.toFixed(2) : '--'}-${Number.isFinite(boxHigh) ? boxHigh.toFixed(2) : '--'}元箱体，近5日量能压缩至20日均量的${compression.toFixed(2)}倍，价格反复震荡但未破箱底，偏向缩量洗盘。${lowBuyCandidate ? '现价位于箱体中低位，可等待主力资金连续净流入后分批低吸。' : nearBoxTop ? '现价靠近箱顶，暂不追入，等待回踩或有效突破。' : '仍需资金和均线方向确认。'}`,
        evidence: [...evidence, `箱体位置${Number.isFinite(boxPosition) ? (boxPosition * 100).toFixed(0) + '%' : '--'}`, `量能压缩比${compression.toFixed(2)}`]
      });
    }
    return withStructure({
      allowed: false,
      status: '箱体震荡，洗盘待确认',
      tone: 'warning',
      setupType: 'sideways-consolidation',
      lowBuyCandidate: false,
      summary: `近${consolidationBreakout.boxDays || '--'}日仍在${Number.isFinite(boxLow) ? boxLow.toFixed(2) : '--'}-${Number.isFinite(boxHigh) ? boxHigh.toFixed(2) : '--'}元箱体内震荡，但近5日量能压缩比${Number.isFinite(compression) ? compression.toFixed(2) : '--'}尚未体现缩量，暂不能确认洗盘或吸筹。继续观察箱底是否守住、成交量是否收缩及阶段资金是否转为连续净流入。`,
      evidence: [...evidence, `箱体位置${Number.isFinite(boxPosition) ? (boxPosition * 100).toFixed(0) + '%' : '--'}`, `量能压缩比${Number.isFinite(compression) ? compression.toFixed(2) : '--'}`]
    });
  }
  const distancePct = breakout ? (breakout - price) / breakout * 100 : null;
  const position = price > breakout ? '已越过突破位' : Number.isFinite(distancePct) && distancePct >= 0 && distancePct <= 4 ? '已经接近突破位' : '尚未突破关键阻力';
  return withStructure({ allowed: false, status: '等待确认', tone: 'warning', summary: `现价${price.toFixed(2)}元${position}${breakout.toFixed(2)}元，当前量比${ratio.toFixed(2)}。尚未形成明确突破信号，结合下方吸筹与洗盘评估继续观察量价、资金和均线变化。`, evidence });
}

function buildTradePlan({ latestPrice, supportPrice, resistance, rangeHigh, recent10Low, ma5, ma10, ma20, ma30, atr14, volumeRatio, verdict, targetCandidates = [] }) {
  const atr = Math.max(Number(atr14) || 0, latestPrice * 0.015);
  const entryAnchor = Math.min(latestPrice, supportPrice);
  const entryLow = Math.max(0.01, entryAnchor - atr * 0.35);
  const entryHigh = Math.max(entryLow, Math.min(latestPrice, entryAnchor + atr * 0.2));
  const entryMid = (entryLow + entryHigh) / 2;
  const volatilityStop = entryAnchor - Math.max(atr * 0.8, entryAnchor * 0.025);
  const eightPercentStop = entryMid * .92;
  const tenDayStop = Number.isFinite(recent10Low) ? recent10Low * .98 : 0;
  const invalidationPrice = Math.max(0.01, Math.min(entryLow * .99,
    Math.max(volatilityStop, eightPercentStop, tenDayStop)));
  const riskPerShare = Math.max(entryMid - invalidationPrice, atr * 0.5);
  const legacyRangeRewardRisk = Number.isFinite(rangeHigh) && rangeHigh > Math.max(resistance,entryMid)
    ? (rangeHigh-entryMid) / riskPerShare : null;
  const stopPct = (entryMid - invalidationPrice) / entryMid * 100;
  const maxPositionPct = Math.min(30, 100 / Math.max(stopPct, 0.1));
  const enabled = !['不宜追高', '暂不适合介入'].includes(verdict) && latestPrice >= ma30 * 0.97;
  const usePullback = latestPrice >= entryLow && latestPrice <= entryHigh * 1.01;
  const setupType = usePullback ? '回踩低吸' : '突破确认';
  const confirmationPrice = usePullback
    ? Math.min(entryHigh,Math.max(entryLow,latestPrice,finiteNumber(ma5) ?? entryLow))
    : Math.max(resistance,ma20,ma10);
  const expectedEntryPrice = Math.max(latestPrice, usePullback ? latestPrice : confirmationPrice);
  const levels = [resistance,rangeHigh,...targetCandidates].map(finiteNumber)
    .filter(value => value !== null && value > expectedEntryPrice && value > confirmationPrice).sort((a,b)=>a-b);
  const target1 = levels[0] ?? null;
  const target2 = target1 === null ? latestPrice + atr * 2 : target1 + atr;
  const target3 = target2 + atr;
  const transactionCost = expectedEntryPrice * .002;
  const stressExitPrice = Math.max(.01, invalidationPrice - atr * .25);
  const netReward = target1 === null ? null : target1 - expectedEntryPrice - transactionCost;
  const stressedRisk = expectedEntryPrice - stressExitPrice + transactionCost;
  const rewardRisk = netReward !== null && stressedRisk > 0 ? Math.max(0, netReward / stressedRisk) : null;
  const plan = {
    enabled,
    researchEntryEligible:enabled && rewardRisk !== null && rewardRisk >= 2,
    rewardRisk:rewardRisk === null ? null : roundMetric(rewardRisk),
    legacyRangeRewardRisk:legacyRangeRewardRisk === null ? null : roundMetric(legacyRangeRewardRisk),
    setupType,
    targetEvidence:{status:target1 === null ? 'missing' : 'verified',source:'历史价格结构',
      nearestResistance:target1,reason:target1 === null ? '创新高或缺少上方结构阻力，ATR延伸仅作情景' : '现价上方最近的历史结构阻力'},
    expectedEntryPrice:roundMetric(expectedEntryPrice),
    maxEntryPrice:roundMetric(target1 === null ? expectedEntryPrice :
      (target1 + 2 * Math.max(.01,invalidationPrice - atr * .25)) / (3 + .006)),
    transactionCostPct:.2,
    stressExitPrice:roundMetric(stressExitPrice),
    entryLow: roundMetric(entryLow),
    entryHigh: roundMetric(entryHigh),
    entryAnchor: roundMetric(entryAnchor),
    confirmationPrice: roundMetric(confirmationPrice),
    invalidationPrice: roundMetric(invalidationPrice),
    stopPct: roundMetric(stopPct, 1),
    maxPositionPct: roundMetric(maxPositionPct, 1),
    targets: [
      { price: target1 === null ? null : roundMetric(target1), sellPct: 30, basis:'结构阻力' },
      { price: roundMetric(target2), sellPct: 30, basis:'ATR情景' },
      { price: roundMetric(target3), sellPct: 40, basis:'ATR情景' }
    ],
    entrySteps: usePullback ? [
      {buyPct:40,condition:`回踩${entryLow.toFixed(2)}-${entryHigh.toFixed(2)}元后确认承接，量能缩减且保持${invalidationPrice.toFixed(2)}元支撑`},
      {buyPct:30,condition:'同一回踩计划再次确认支撑，核验实际成本与剩余风险预算后分批'},
      {buyPct:30,condition:'回踩计划仍有效且未越过最高入场价，按剩余预算完成分批'}
    ] : [
      {buyPct:40,condition:`收盘突破${confirmationPrice.toFixed(2)}元且同口径量比1.5-4.0倍，下一交易日重新核验可成交价`},
      {buyPct:30,condition:'突破位仍有效且成交价未越过最高入场价，按剩余风险预算分批'},
      {buyPct:30,condition:'同一突破计划继续确认且未过期，不转换为另一低吸路径'}
    ],
    targetNotes: [
      '到达有依据的第一目标后，对可卖数量减仓30%（科创板单笔不低于200股，不足200股零股须一次性卖出），剩余保护线按实际加权成本及波动更新',
      `到达第二目标后再卖出30%，剩余仓位以MA10（${Number.isFinite(Number(ma10)) ? Number(ma10).toFixed(2) : '--'}元）、10日低点或第一目标下方0.5倍ATR中较高者保护`,
      `第三目标卖出剩余40%；若未到目标但放量冲高回落、收盘跌破MA5，也执行减仓`
    ],
    rationale: `区间依据最近支撑${Number.isFinite(Number(supportPrice)) ? Number(supportPrice).toFixed(2) : '--'}元、MA20 ${Number.isFinite(Number(ma20)) ? Number(ma20).toFixed(2) : '--'}元、MA30 ${Number.isFinite(Number(ma30)) ? Number(ma30).toFixed(2) : '--'}元、10日低点${Number.isFinite(recent10Low) ? recent10Low.toFixed(2) : '--'}元及ATR14 ${(finiteNumber(atr14) ?? atr).toFixed(2)}元计算；初始止损距离不放宽至超过8%；当前同口径日量比${volumeRatio == null ? '待核验' : Number(volumeRatio).toFixed(2)}`
  };
  plan.feasibility = planFeasibility(plan,setupType);
  if (plan.feasibility.status !== 'feasible') {
    plan.enabled = false;
    plan.researchEntryEligible = false;
  }
  return plan;
}

function analyzePathMetrics(history) {
  const result = analyzePricePath(history);
  if (!result.available) return {...result,summary:'长周期涨跌数据不足'};
  const rows=(history || []).filter(row=>Number.isFinite(row?.close) && row.close>0);
  const closes=rows.map(row=>row.close), changes=rows.slice(1).map((row,index)=>(row.close/rows[index].close-1)*100);
  const low=Math.min(...closes), high=Math.max(...closes);
  return {...result,
    returns:Object.fromEntries(Object.entries(result.returns).map(([key,value])=>[key,value?.returnPct ?? null])),
    returnWindows:result.returns,
    maxDrawdown:result.maximumOrderedDrawdown.returnPct,
    maxRunup:result.maximumOrderedGain.returnPct,
    rangePct:roundMetric((high/low-1)*100),bestDay:roundMetric(Math.max(...changes)),worstDay:roundMetric(Math.min(...changes)),
    longestUp:result.longestUp.days,longestDown:result.longestDown.days,
    summary:`可用${result.observations}根日线（${result.startDate || '起点未知'}至${result.endDate || '终点未知'}），有序最大上涨${result.maximumOrderedGain.returnPct ?? '--'}%、最大收盘回撤${result.maximumOrderedDrawdown.returnPct ?? '--'}%，最长连涨${result.longestUp.days}日、连跌${result.longestDown.days}日，ATR/价格${result.atrPct ?? '--'}%；不代表上市以来全部历史`};
}

function analyzeTrendContinuation(history) {
  const rows = history.slice(-60);
  if (rows.length < 40 || rows.some(row => !(row.close > 0) || !Number.isFinite(row.close))) {
    return { available:false, passed:false, summary:'趋势延续数据不足' };
  }
  const recent = rows.slice(-10);
  const ma20 = average(rows.slice(-20).map(row=>row.close));
  const priorMa20 = average(rows.slice(-25,-5).map(row=>row.close));
  const aboveDays = recent.filter((row,index)=> {
    const end = rows.length - 10 + index + 1;
    return row.close >= average(rows.slice(end-20,end).map(value=>value.close));
  }).length;
  let peak = recent[0].close, drawdown = 0;
  recent.forEach(row=>{ peak=Math.max(peak,row.close); drawdown=Math.min(drawdown,(row.close/peak-1)*100); });
  const distance = (rows.at(-1).close / ma20 - 1) * 100;
  const slope = (ma20 / priorMa20 - 1) * 100;
  const passed = aboveDays >= 8 && slope > 0 && drawdown >= -10 && distance >= 0 && distance <= 12
    && percentageReturn(rows,5) <= 12;
  return {
    available:true, passed, aboveDays, window:10, drawdown:roundMetric(drawdown),
    ma20Slope:roundMetric(slope), distanceToMA20:roundMetric(distance),
    summary:`近10日有${aboveDays}日站在当日MA20上方，MA20较5日前${slope >= 0 ? '抬升' : '下降'}${Math.abs(slope).toFixed(1)}%，窗口内收盘最大回撤${Math.abs(drawdown).toFixed(1)}%，现价偏离MA20 ${distance.toFixed(1)}%；${passed ? '趋势延续条件成立，仍需资金、消息和入场位置确认' : '趋势持续性或价格位置尚未满足条件'}`
  };
}

function analyzeHistory(history, options = {}) {
  if (Array.isArray(history) && history.length < 20) {
    const error = new Error(`历史样本不足：当前${history.length}根日线，策略至少需要20根；暂不生成技术推荐`);
    error.code = 'INSUFFICIENT_HISTORY';
    throw error;
  }
  if (!Array.isArray(history) || history.some(row =>
    !row || ![row.close,row.open,row.high,row.low,row.volume].every(Number.isFinite)
      || row.close <= 0 || row.low <= 0 || row.high < row.low || row.volume < 0)) {
    throw new Error('历史行情不足或包含无效价格、成交量');
  }
  const rows = history.slice(-120);
  const closes = rows.map(row => row.close);
  const latest = rows.at(-1);
  const observationPhase = options.observationPhase || {phase:'closed', label:'历史收盘', tradeDate:latest.date};
  const ma = days => average(closes.slice(-days));
  const ma5 = ma(5), ma10 = ma(10), ma20 = ma(20), ma30 = ma(30), ma60 = ma(60);
  const first = rows[0];
  const periodReturn = first?.close ? (latest.close / first.close - 1) * 100 : null;
  const rangeLow = Math.min(...rows.map(row => row.low));
  const rangeHigh = Math.max(...rows.map(row => row.high));
  const recent20 = rows.slice(-20);
  const prior20 = rows.slice(-21, -1);
  const support = Math.min(...recent20.map(row => row.low));
  const resistance = Math.max(...(prior20.length ? prior20 : recent20).map(row => row.high));
  const recentGains = closes.slice(-15).map((value, index, values) => index ? value - values[index - 1] : 0).slice(1);
  const avgGain = average(recentGains.map(value => Math.max(value, 0))) || 0;
  const avgLoss = average(recentGains.map(value => Math.max(-value, 0))) || 0;
  const rsi14 = avgLoss === 0 ? avgGain === 0 ? 50 : 100 : 100 - 100 / (1 + avgGain / avgLoss);
  const volume5 = average(rows.slice(-5).map(row => row.volume));
  const volume20 = average(rows.slice(-21, -1).map(row => row.volume)) || average(rows.slice(-20).map(row => row.volume));
  const cumulativeVolumeRatio = volume20 ? latest.volume / volume20 : 0;
  const volumeRatio = observationPhase.phase === 'intraday' ? null : cumulativeVolumeRatio;
  const volume5Ratio = volume20 ? volume5 / volume20 : 0;
  const ema12 = emaSeries(closes, 12);
  const ema26 = emaSeries(closes, 26);
  const difSeries = closes.map((_value, index) => ema12[index] - ema26[index]);
  const deaSeries = emaSeries(difSeries, 9);
  const macdDif = difSeries.at(-1);
  const macdDea = deaSeries.at(-1);
  const macdHistogram = (macdDif - macdDea) * 2;
  const macdHistogramThreeDaysAgo = (difSeries.at(-4) - deaSeries.at(-4)) * 2;
  const std20 = standardDeviation(closes.slice(-20)) || 0;
  const bollUpper = ma20 + std20 * 2;
  const bollLower = ma20 - std20 * 2;
  const trueRanges = rows.slice(1).map((row, index) => Math.max(
    row.high - row.low,
    Math.abs(row.high - rows[index].close),
    Math.abs(row.low - rows[index].close)
  ));
  const atr14 = average(trueRanges.slice(-14)) || 0;
  const dailyReturns = closes.slice(-21).map((value, index, values) => index ? (value / values[index - 1] - 1) : 0).slice(1);
  const volatility20 = (standardDeviation(dailyReturns) || 0) * Math.sqrt(252) * 100;
  let peak = closes[0], maxDrawdown = 0;
  closes.forEach(close => {
    peak = Math.max(peak, close);
    maxDrawdown = Math.min(maxDrawdown, (close / peak - 1) * 100);
  });
  const distanceToBreakout = resistance ? (resistance / latest.close - 1) * 100 : 0;
  const recent60 = rows.slice(-60);
  const recent60High = Math.max(...recent60.map(row => row.high));
  const bottomSearchStart = Math.max(0, recent60.length - 20);
  const bottomIndex = recent60.slice(bottomSearchStart)
    .reduce((lowestIndex, row, index, values) => row.low < values[lowestIndex].low ? index : lowestIndex, 0) + bottomSearchStart;
  const bottomRow = recent60[bottomIndex];
  const peakBeforeBottom = Math.max(...recent60.slice(0, bottomIndex + 1).map(row => row.high));
  const bottomDrawdown = peakBeforeBottom ? (bottomRow.low / peakBeforeBottom - 1) * 100 : 0;
  const reboundFromBottom = bottomRow.low ? (latest.close / bottomRow.low - 1) * 100 : 0;
  const bottomRangePosition = recent60High > bottomRow.low ? (latest.close - bottomRow.low) / (recent60High - bottomRow.low) * 100 : 50;
  const daysSinceBottom = recent60.length - 1 - bottomIndex;
  const ma5ThreeDaysAgo = average(closes.slice(-8, -3));
  const ma10ThreeDaysAgo = average(closes.slice(-13, -3));
  const shortAverageImproving = ma5 >= ma5ThreeDaysAgo && ma10 >= ma10ThreeDaysAgo;
  const macdImproving = macdHistogram > macdHistogramThreeDaysAgo;
  const return5 = percentageReturn(rows, 5);
  const return20 = percentageReturn(rows, 20);
  let reboundScore = 0;
  if (bottomDrawdown <= -18) reboundScore += 18;
  if (bottomDrawdown <= -30) reboundScore += 8;
  if (daysSinceBottom <= 20) reboundScore += 8;
  if (bottomRangePosition <= 35) reboundScore += 12;
  else if (bottomRangePosition <= 55) reboundScore += 7;
  if (shortAverageImproving) reboundScore += 12;
  if (macdImproving) reboundScore += 10;
  if (macdHistogram > 0) reboundScore += 8;
  if (latest.close >= ma20) reboundScore += 10;
  if (ma5 > ma10) reboundScore += 8;
  if (volume5Ratio >= .8 && volume5Ratio <= 2.5) reboundScore += 6;
  if (rsi14 >= 35 && rsi14 <= 72) reboundScore += 6;
  if (rsi14 > 80 || reboundFromBottom > 80 || bottomDrawdown > -12) reboundScore -= 18;
  reboundScore = Math.max(0, Math.min(100, Math.round(reboundScore)));
  const waitingForRebound = bottomDrawdown <= -18 && daysSinceBottom <= 20 && reboundFromBottom <= 12
    && bottomRangePosition <= 40 && latest.close <= ma20 * 1.04 && return5 >= -4
    && (shortAverageImproving || macdImproving) && rsi14 >= 30 && rsi14 <= 62;
  const reboundConfirmed = bottomDrawdown <= -18 && daysSinceBottom <= 35 && reboundFromBottom >= 6 && reboundFromBottom <= 80
    && latest.close >= ma20 && ma5 > ma10 && return5 >= -3 && rsi14 < 80
    && (macdHistogram > 0 || macdImproving && return5 >= 3);
  const reboundSignal = reboundConfirmed ? '已反弹' : waitingForRebound ? '底部待反弹' : '';
  const reboundReason = reboundSignal === '已反弹'
    ? `近60日从前高回撤${Math.abs(bottomDrawdown).toFixed(1)}%，${bottomRow.date}见阶段低点后反弹${reboundFromBottom.toFixed(1)}%；现价站上MA20，MA5高于MA10，MACD${macdHistogram > 0 ? '柱值为正' : '持续改善'}`
    : reboundSignal === '底部待反弹'
      ? `近60日从前高回撤${Math.abs(bottomDrawdown).toFixed(1)}%，距${bottomRow.date}阶段低点仅${reboundFromBottom.toFixed(1)}%；短均线或MACD开始改善，尚待站稳MA20和放量确认`
      : '';
  const supportCandidates = [ma5, ma10, ma20, ma30, ma60, support].filter(value => Number.isFinite(value) && value <= latest.close);
  const supportPrice = supportCandidates.length ? Math.max(...supportCandidates) : support;
  const bullishAlignment = ma5 > ma10 && ma10 > ma20 && ma20 > ma30 && ma30 > ma60;
  const bearishAlignment = ma5 < ma10 && ma10 < ma20 && ma20 < ma30 && ma30 < ma60;
  const maAlignment = bullishAlignment ? 'MA5/10/20/30/60多头排列'
    : bearishAlignment ? 'MA5/10/20/30/60空头排列'
      : ma20 >= ma30 && ma30 >= ma60 ? '中长期均线偏多，短期仍有分化'
        : ma20 < ma30 && ma30 < ma60 ? '中长期均线偏弱，等待趋势修复' : '均线交错，趋势尚未统一';
  const rising = latest.close > ma20 && ma20 >= ma30 && ma30 >= ma60;
  const falling = latest.close < ma20 && ma20 < ma30 && ma30 < ma60;
  const phase = rising ? '震荡上行' : falling ? '下行整理' : latest.close >= ma20 ? '反弹修复' : '区间震荡';
  const direction = periodReturn >= 0 ? '上涨' : '下跌';
  const completedRows = observationPhase.phase === 'intraday' ? rows.slice(0,-1) : rows;
  const accumulationSetup = analyzeAccumulationSetup(completedRows);
  const breakoutContext = detectBreakoutContext(rows);
  const firstPullback = isFirstPullback({close:latest.close, ma20, ma30, volumeRatio,
    high20:Math.max(...closes.slice(-20)), breakoutContext}, {observationPhase});
  const consolidationBreakout = analyzeConsolidationBreakout(completedRows);
  const trendContinuation = analyzeTrendContinuation(rows);
  const pathMetrics = analyzePathMetrics(history);
  let score = 0;
  if (latest.close > ma20) score += 12;
  if (latest.close > ma30) score += 8;
  if (latest.close > ma60) score += 6;
  if (ma5 > ma10) score += 8;
  if (ma10 > ma20) score += 8;
  if (ma20 > ma30) score += 6;
  if (ma30 > ma60) score += 6;
  if (distanceToBreakout >= -1.5 && distanceToBreakout <= 4) score += 18;
  else if (distanceToBreakout > 4 && distanceToBreakout <= 8 && consolidationBreakout?.isConsolidating) score += 8;
  if (isControlledVolumeExpansion(volumeRatio)) score += 14;
  else if (volumeRatio !== null && volumeRatio >= .85 && volumeRatio < CONTROLLED_VOLUME_MIN) score += 7;
  else if (observationPhase.phase === 'intraday' && volume5Ratio >= .9 && volume5Ratio <= 2.6) score += 6;
  if (rsi14 >= 50 && rsi14 <= 72) score += 8;
  if (macdHistogram > 0) score += 6;
  if (trendContinuation.passed) score += 5;
  if (accumulationSetup.passed) score += 16;
  if (rsi14 > 80 || distanceToBreakout < -5 || isExplosiveVolume(volumeRatio)) score -= 18;
  score = Math.max(0, Math.min(100, Math.round(score)));
  const verdict = rsi14 > 80 || distanceToBreakout < -5 || isExplosiveVolume(volumeRatio)
    ? '不宜追高'
    : score >= 72 ? '可关注' : score >= 50 ? '等待确认' : latest.close < ma20 ? '暂不适合介入' : '等待确认';
  const summary = `近${Math.min(rows.length, 120)}个交易日累计${direction}${Math.abs(periodReturn).toFixed(2)}%，当前处于${phase}阶段，${maAlignment}。现价${latest.close.toFixed(2)}元，MA5 ${ma5.toFixed(2)}元、MA10 ${ma10.toFixed(2)}元、MA20 ${ma20.toFixed(2)}元、MA30 ${ma30.toFixed(2)}元、MA60 ${ma60.toFixed(2)}元；近5/20/60日涨跌分别为${roundMetric(percentageReturn(rows, 5))}%/${roundMetric(percentageReturn(rows, 20))}%/${roundMetric(percentageReturn(rows, 60))}%。`;
  const volumePrefix = observationPhase.phase === 'intraday' ? '盘中累计量' : '当日完整成交量';
  const volumeCaveat = observationPhase.phase === 'intraday' ? '，仅作盘中观察，不替代收盘量能确认' : '';
  const volume = observationPhase.phase === 'intraday'
    ? `盘中累计量为前20个完整交易日均量的${cumulativeVolumeRatio.toFixed(2)}倍；缺少同时间分钟量基线，不能据此判定缩量、爆量或突破确认。`
    : isExplosiveVolume(volumeRatio) ? `${volumePrefix}为20日均量的${volumeRatio.toFixed(2)}倍，超过4.0倍，属于爆量，不作为健康突破确认${volumeCaveat}；近5日均量比为${volume5Ratio.toFixed(2)}。` : isControlledVolumeExpansion(volumeRatio) ? `${volumePrefix}为20日均量的${volumeRatio.toFixed(2)}倍，处于1.5-4.0倍放量区间${volumeCaveat}；近5日均量比为${volume5Ratio.toFixed(2)}。` : volumeRatio <= .75 ? `${volumePrefix}为20日均量的${volumeRatio.toFixed(2)}倍，当前缩量${volumeCaveat}；近5日均量比为${volume5Ratio.toFixed(2)}。` : `${volumePrefix}为20日均量的${volumeRatio.toFixed(2)}倍，未达到1.5倍放量标准${volumeCaveat}；近5日均量比为${volume5Ratio.toFixed(2)}。`;
  const entry = rising
    ? `未来3-5个交易日观察回踩MA10（${ma10.toFixed(2)}元）、MA20（${ma20.toFixed(2)}元）或MA30（${ma30.toFixed(2)}元）后企稳；若以1.5-4.0倍量比收盘突破${resistance.toFixed(2)}元，可作为趋势确认。`
    : falling
      ? `当前不宜追价，等待收盘重新站上MA20（${ma20.toFixed(2)}元）和MA30（${ma30.toFixed(2)}元），再观察MA5上穿MA10。`
      : `未来3-10个交易日观察${support.toFixed(2)}元附近缩量企稳，或以1.5-4.0倍量比收盘突破${resistance.toFixed(2)}元后确认。`;
  const nearbySupportStop = Math.max(
    supportPrice < latest.close ? supportPrice * .97 : 0,
    ma30 < latest.close ? ma30 * .97 : 0
  );
  const stop = Math.min(latest.close * .995, Math.max(latest.close * .92,
    latest.close >= ma20 ? ma20 * .97 : nearbySupportStop || latest.close * .95));
  const exit = `收盘连续2日跌破MA20（${ma20.toFixed(2)}元）应降低仓位；继续跌破MA30（${ma30.toFixed(2)}元）或有效跌破${stop.toFixed(2)}元时加强风控；接近${resistance.toFixed(2)}元但放量滞涨时分批止盈。`;
  const buyCondition = verdict === '可关注'
    ? `不追涨，等待收盘站上${resistance.toFixed(2)}元且成交量处于20日均量1.5-4.0倍，或回踩${supportPrice.toFixed(2)}元附近缩量企稳后再评估。`
    : verdict === '不宜追高'
      ? `当前价格或指标偏热，等待回踩${supportPrice.toFixed(2)}元附近并让RSI回落至70以下，不满足前不介入。`
      : `等待收盘突破${resistance.toFixed(2)}元、站稳MA30（${ma30.toFixed(2)}元）、MA5保持高于MA10且量比处于1.5-4.0倍，再从“等待”转为“可关注”。`;
  const risk = `ATR14为${atr14.toFixed(2)}元，20日年化波动约${volatility20.toFixed(1)}%，区间最大回撤${maxDrawdown.toFixed(1)}%；波动越高，观察仓位应越小。`;
  const minTargetGap = Math.max(atr14 * 0.8, latest.close * 0.02);
  const tradePlan = buildTradePlan({
    latestPrice: latest.close, supportPrice, resistance, rangeHigh, recent10Low: Math.min(...rows.slice(-10).map(row => row.low)),
    ma5, ma10, ma20, ma30, atr14, volumeRatio, verdict,
    targetCandidates:rows.filter((row,index)=>index >= 2 && index < rows.length-2
      && row.high >= rows[index-2].high && row.high > rows[index-1].high
      && row.high >= rows[index+1].high && row.high >= rows[index+2].high
      && row.high >= latest.close + minTargetGap).map(row=>row.high)
  });
  tradePlan.earliestBuyDate = nextTradingDay(latest.date);
  tradePlan.earliestSellDate = tradePlan.earliestBuyDate ? nextTradingDay(tradePlan.earliestBuyDate) : null;
  tradePlan.entryExpiryDate = tradePlan.earliestSellDate ? nextTradingDay(tradePlan.earliestSellDate) : null;
  const entryAssessment = assessCurrentEntry({
    latestPrice: latest.close, ma5, ma10, ma20, ma30, supportPrice, resistance,
    volumeRatio, intradayCumulativeVolumeRatio: observationPhase.phase === 'intraday' ? cumulativeVolumeRatio : null,
    rsi14, breakoutStatus: consolidationBreakout.status,
    accumulationSetup, consolidationBreakout, macdHistogram, return20, observationPhase, firstPullback
  });
  if (observationPhase.phase === 'intraday' || firstPullback || ['破位', '爆量观察', '结构偏弱'].includes(entryAssessment.status)) {
    tradePlan.enabled = false;
    tradePlan.researchEntryEligible = false;
  }
  const trendBrief = `近${Math.min(rows.length, 120)}个交易日累计${direction}${Math.abs(periodReturn).toFixed(2)}%，当前处于${phase}阶段（${maAlignment}）；${trendContinuation.passed ? `近10日${trendContinuation.aboveDays}日站稳MA20，中期趋势延续` : `近10日${trendContinuation.aboveDays ?? '--'}日站上MA20，趋势稳定性待巩固`}。`;
  return {
    tradeDate:latest.date, latestPrice:roundMetric(latest.close), trendPhase:phase, periodReturn:periodReturn === null ? null : roundMetric(periodReturn), trendBrief, observationPhase,
    summary: `${summary} 趋势持续性：${trendContinuation.summary}。 长周期：${pathMetrics.summary}。`, trendContinuation, pathMetrics,
    ma5: roundMetric(ma5), ma10: roundMetric(ma10), ma20: roundMetric(ma20), ma30: roundMetric(ma30), ma60: roundMetric(ma60), maAlignment,
    ma120:closes.length>=120 ? roundMetric(ma(120)) : null,
    ma250:history.length>=250 ? roundMetric(average(history.slice(-250).map(r=>r.close))) : null,
    rsi14: roundMetric(rsi14, 1), rangeLow: roundMetric(rangeLow), rangeHigh: roundMetric(rangeHigh),
    return5: roundMetric(return5), return20: roundMetric(return20), return60: roundMetric(percentageReturn(rows, 60)),
    volume, volumeRatio: volumeRatio === null ? null : roundMetric(volumeRatio),
    intradayCumulativeVolumeRatio:observationPhase.phase === 'intraday' ? roundMetric(cumulativeVolumeRatio) : null,
    volume5Ratio: roundMetric(volume5Ratio),
    macdDif: roundMetric(macdDif, 3), macdDea: roundMetric(macdDea, 3), macdHistogram: roundMetric(macdHistogram, 3),
    bollUpper: roundMetric(bollUpper), bollMiddle: roundMetric(ma20), bollLower: roundMetric(bollLower),
    atr14: roundMetric(atr14), volatility20: roundMetric(volatility20, 1), maxDrawdown: roundMetric(maxDrawdown, 1),
    breakoutPrice: roundMetric(resistance), supportPrice: roundMetric(supportPrice), distanceToBreakout: roundMetric(distanceToBreakout),
    score, verdict, buyCondition:firstPullback ? entryAssessment.summary : buyCondition, risk, entry, exit, tradePlan, entryAssessment,
    reboundSignal, reboundScore, reboundReason, bottomDate: bottomRow.date,
    bottomPrice: roundMetric(bottomRow.low), bottomDrawdown: roundMetric(bottomDrawdown, 1),
    reboundFromBottom: roundMetric(reboundFromBottom, 1), bottomRangePosition: roundMetric(bottomRangePosition, 1),
    daysSinceBottom, macdImproving, shortAverageImproving, accumulationSetup, consolidationBreakout, breakoutContext, firstPullback,
    entryWindow: falling ? '等待趋势条件触发，通常至少观察5-15个交易日。' : '未来3-10个交易日，条件未触发则继续等待。',
    exitWindow: '入场后1-4周持续观察，价格与成交量条件优先于固定日期。'
  };
}

function buildStockDiagnosis({
  code = '', analysis = {}, quote = null, fundFlowPeriod = null, financialAnalysis = null,
  investmentAnalysis = null, riskProfile = null, newsContext = null, marketOverview = null,
  marketNewsContext = null, sectorProfile = null
} = {}) {
  const board = stockBoardMeta(code);
  const price = finiteNumber(quote?.price ?? analysis?.latestPrice);
  const ma5 = finiteNumber(analysis?.ma5), ma10 = finiteNumber(analysis?.ma10),
    ma20 = finiteNumber(analysis?.ma20), ma30 = finiteNumber(analysis?.ma30), ma60 = finiteNumber(analysis?.ma60);
  const volRatio = finiteNumber(analysis?.volumeRatio ?? analysis?.intradayCumulativeVolumeRatio ?? quote?.snapshotVolumeRatio);
  const breakout = analysis?.breakoutPotential || analysis?.consolidationBreakout || {};
  const acc = analysis?.accumulationSetup || {};
  const entry = analysis?.entryAssessment || {};
  const plan = analysis?.activePlan?.tradePlan || analysis?.tradePlan || {};

  // 1. 趋势与均线维度
  const maBullScore = [
    price !== null && ma20 !== null && price >= ma20 ? 22 : 0,
    price !== null && ma30 !== null && price >= ma30 ? 18 : 0,
    ma5 !== null && ma10 !== null && ma5 >= ma10 ? 16 : 0,
    ma10 !== null && ma20 !== null && ma10 >= ma20 ? 16 : 0,
    ma20 !== null && ma30 !== null && ma20 >= ma30 ? 14 : 0,
    ma30 !== null && ma60 !== null && ma30 >= ma60 ? 14 : 0
  ].reduce((s, v) => s + v, 0);
  const trendScore = clampRecommendationScore(maBullScore + (analysis?.trendContinuation?.passed ? 8 : 0)
    - (entry.status === '破位' ? 25 : 0));
  const trendDim = {
    key:'trend',
    label:'趋势与均线',
    score:trendScore,
    tone:trendScore >= 70 ? 'positive' : trendScore >= 45 ? 'warning' : 'negative',
    status:trendScore >= 75 ? '多头强势' : trendScore >= 55 ? '温和偏多' : trendScore >= 40 ? '震荡分化' : '均线承压',
    detail:`${analysis?.maAlignment || '均线待确认'}；近5/20/60日 ${finiteNumber(analysis?.return5) !== null ? Number(analysis.return5).toFixed(1) + '%' : '--'} / ${finiteNumber(analysis?.return20) !== null ? Number(analysis.return20).toFixed(1) + '%' : '--'} / ${finiteNumber(analysis?.return60) !== null ? Number(analysis.return60).toFixed(1) + '%' : '--'}`
  };

  // 2. 量价与形态维度
  let structureScore = 50;
  if (acc.passed) structureScore += 22;
  if (breakout.available && breakout.isConsolidating) {
    structureScore += Number(breakout.volumeCompressionRatio) <= 1 ? 16 : 8;
  }
  if (volRatio !== null) {
    if (isControlledVolumeExpansion(volRatio)) structureScore += 14;
    else if (isExplosiveVolume(volRatio)) structureScore -= 24;
    else if (volRatio >= 0.75 && volRatio < 1.5) structureScore += 6;
  }
  if (analysis?.firstPullback) structureScore += 10;
  structureScore = clampRecommendationScore(structureScore);
  const structureStatus = isExplosiveVolume(volRatio) ? '爆量过热'
    : breakout.status && breakout.status !== '非横盘' ? breakout.status
      : acc.passed ? '底部吸筹成立'
        : analysis?.reboundSignal || (structureScore >= 70 ? '量价配合' : '形态待确认');
  const structureDim = {
    key:'structure',
    label:'量价与形态',
    score:structureScore,
    tone:structureScore >= 70 ? 'positive' : structureScore >= 45 ? 'warning' : 'negative',
    status:structureStatus,
    detail:`${volRatio !== null ? `${analysis?.observationPhase?.phase === 'intraday' ? '盘中累计量比' : '日量比'} ${volRatio.toFixed(2)}` : '量比待核验'}${breakout.available && breakout.boxDays ? ` · ${breakout.boxDays}日箱体(${Number(breakout.boxLow).toFixed(2)}-${Number(breakout.boxHigh).toFixed(2)})` : ''}${acc.passed ? ` · 五线粘合+${acc.volumeSurgeCount || 3}次温和放量` : ''}`
  };

  // 3. 主力资金维度
  const flow = fundFlowPeriod;
  const flowAvailable = Boolean(flow?.available && !flow.stale);
  const directFlow = flowAvailable && !flow.estimated;
  let capitalScore = null;
  if (flowAvailable) {
    const netIn = Number(flow.mainNetInflow || 0);
    const posRatio = Number(flow.days) > 0 && finiteNumber(flow.positiveDays) !== null
      ? Number(flow.positiveDays) / Number(flow.days) : (netIn > 0 ? 0.6 : 0.3);
    capitalScore = clampRecommendationScore((netIn > 0 ? 62 : 34)
      + Math.round((posRatio - 0.5) * 40)
      + Math.max(-16, Math.min(18, Number(flow.netRatio || 0) * 1.2))
      - (flow.estimated ? 10 : 0));
  }
  const capitalDim = {
    key:'capital',
    label:'主力资金',
    score:capitalScore,
    tone:capitalScore === null ? 'neutral' : capitalScore >= 68 ? 'positive' : capitalScore >= 45 ? 'warning' : 'negative',
    status:!flowAvailable ? '资金待核验'
      : analysis?.capitalSetupAssessment?.status || (Number(flow.mainNetInflow) > 0 ? (directFlow ? '主力净流入' : '量价偏流入') : '主力净流出'),
    detail:!flowAvailable ? '阶段主力资金暂缺，不推测加减分'
      : `${directFlow ? '真实主力' : '日线量价代理'}近${flow.days || '--'}日${Number(flow.mainNetInflow) >= 0 ? '净流入' : '净流出'}${formatCapitalAmount(Math.abs(Number(flow.mainNetInflow || 0)))}${finiteNumber(flow.positiveDays) !== null ? `（流入${flow.positiveDays}/${flow.days}日）` : ''}`
  };

  // 4. 板块与大盘共振维度（融合大盘资金流向、市场情绪周期、模块与龙头地位）
  const marketEnv = assessMarketEnvironment(marketOverview);
  const marketCapFlow = marketOverview?.marketCapitalFlow || investmentAnalysis?.marketEnvironment?.marketCapitalFlow || null;
  const marketSent = marketOverview?.marketSentiment || investmentAnalysis?.marketEnvironment?.marketSentiment || null;
  const leaderProfile = analysis?.moduleLeaderProfile || investmentAnalysis?.moduleLeaderProfile
    || (sectorProfile ? evaluateStockModuleAndLeader({ code, name: quote?.name, changePct: quote?.changePct, amount: quote?.amount, rotationProfiles: [sectorProfile] }, [sectorProfile]) : null);
  const anomaly = analysis?.abnormalMovement || investmentAnalysis?.abnormalMovement
    || detectStockAbnormalMovement({ code, ...quote, analysis }, { fundFlowPeriod });
  const sectorScore = sectorProfile && !sectorProfile.capitalStale ? finiteNumber(sectorProfile.rotationScore) : null;
  const marketBase = marketSent?.available ? marketSent.score
    : marketEnv.label === '数据不足' ? null : marketEnv.strong ? 78 : marketEnv.weak ? 32 : 58;
  const capFlowBase = marketCapFlow?.available ? marketCapFlow.score : null;
  const leaderBonus = leaderProfile?.tier === 'leader' ? 8 : leaderProfile?.tier === 'core' ? 4 : leaderProfile?.tier === 'laggard' ? -6 : 0;
  const resonanceParts = [marketBase, sectorScore, capFlowBase].filter(v => v !== null);
  const resonanceScore = resonanceParts.length ? clampRecommendationScore(average(resonanceParts) + leaderBonus) : null;
  const resonanceDim = {
    key:'resonance',
    label:'板块与大盘',
    score:resonanceScore,
    tone:resonanceScore === null ? 'neutral' : resonanceScore >= 68 ? 'positive' : resonanceScore >= 45 ? 'warning' : 'negative',
    status:resonanceScore === null ? '环境待补充'
      : marketEnv.weak || marketSent?.cycle === '冰点恐慌期' ? '大盘偏弱压制'
        : leaderProfile?.isLeader ? `${leaderProfile.role}`
          : sectorProfile?.rotationState || (resonanceScore >= 68 ? '板块大盘同向' : '分化轮动'),
    detail:`${marketSent?.available ? marketSent.cycle : `大盘${marketEnv.label}`}${marketCapFlow?.available ? ` · ${marketCapFlow.state}` : ''}${sectorProfile ? ` · ${sectorProfile.name}${signedPercent(sectorProfile.changePct)}（${leaderProfile?.role || sectorProfile.rotationState || '轮动中性'}）` : ' · 模块待匹配'} · 消息${newsContext?.signal || '中性'}`
  };

  // 5. 基本面与估值维度
  const finQuality = finiteNumber(financialAnalysis?.quality?.score ?? investmentAnalysis?.value?.quality?.score);
  const canslimScore = finiteNumber(investmentAnalysis?.canslim?.score);
  const valScore = finiteNumber(investmentAnalysis?.value?.valuationScore);
  const fundParts = [finQuality, canslimScore, valScore].filter(v => v !== null);
  const fundamentalScore = fundParts.length ? clampRecommendationScore(average(fundParts)
    - (financialAnalysis?.hardRisks?.length ? financialAnalysis.hardRisks.length * 10 : 0)) : null;
  const pe = finiteNumber(quote?.peRatio ?? investmentAnalysis?.value?.pe);
  const pb = finiteNumber(quote?.pbRatio ?? investmentAnalysis?.value?.pb);
  const fundamentalDim = {
    key:'fundamental',
    label:'基本面与估值',
    score:fundamentalScore,
    tone:fundamentalScore === null ? 'neutral' : fundamentalScore >= 68 ? 'positive' : fundamentalScore >= 45 ? 'warning' : 'negative',
    status:fundamentalScore === null ? '财报待核验'
      : financialAnalysis?.hardRisks?.length ? '存在财务预警'
        : fundamentalScore >= 70 ? '盈利质量优良' : fundamentalScore >= 50 ? '基本面平稳' : '估值或盈利承压',
    detail:`${financialAnalysis?.latestReport ? `${financialAnalysis.latestReport} · ` : ''}质量 ${finQuality ?? '--'} · CANSLIM ${canslimScore ?? '--'} · PE ${pe !== null ? pe.toFixed(1) : '--'} / PB ${pb !== null ? pb.toFixed(2) : '--'}`
  };

  // 6. 风控与 T+1 纪律维度
  const stockSubject = { code, price, open:quote?.open, high:quote?.high, low:quote?.low, prevClose:quote?.prevClose,
    changePct:quote?.changePct, mainNetPct:quote?.mainNetPct, analysis };
  const fadeTrap = hasIntradayFadeTrap(stockSubject);
  const chaseGate = tPlusOneChaseBlocked(stockSubject);
  const rr = finiteNumber(plan?.rewardRisk);
  let riskScore = 76;
  if (riskProfile?.status === 'risk') riskScore -= 45;
  else if (riskProfile?.status === 'unknown') riskScore -= 12;
  if (chaseGate.blocked) riskScore -= 24;
  if (fadeTrap) riskScore -= 18;
  if (Number(analysis?.volatility20) > 55) riskScore -= 10;
  if (rr !== null && rr >= 2) riskScore += 10;
  else if (rr !== null && rr < 1.3) riskScore -= 10;
  riskScore = clampRecommendationScore(riskScore);
  const riskDim = {
    key:'risk',
    label:'风控与T+1纪律',
    score:riskScore,
    tone:riskScore >= 68 ? 'positive' : riskScore >= 45 ? 'warning' : 'negative',
    status:riskProfile?.status === 'risk' ? '半年公司硬风险'
      : chaseGate.blocked ? '触发T+1禁追门禁'
        : fadeTrap ? '日内冲高回落风险'
          : riskProfile?.status === 'clear' ? '风控核验通过' : '风险部分待核验',
    detail:`${board.board}(±${board.limitPct}% · 盘中>+${board.chaseCapPct}%禁追) · ${riskProfile?.status === 'clear' ? '半年无ST/减持/解禁' : riskProfile?.summary || '公司风险待确认'}${rr !== null ? ` · 净盈亏比 ${rr.toFixed(2)}` : ''}`
  };

  const bullPoints = [];
  const riskPoints = [];
  if (trendScore >= 70) bullPoints.push(`均线趋势健康（${analysis?.maAlignment || '均线偏多'}）`);
  else if (trendScore < 45) riskPoints.push(`均线结构偏弱（现价承压关键均线）`);
  if (acc.passed) bullPoints.push(`底部五线粘合+${acc.volumeSurgeCount || 3}次温和放量吸筹结构成立`);
  if (breakout.available && ['接近突破','突破蓄势','突破确认'].includes(breakout.status)) {
    bullPoints.push(`${breakout.boxDays || '--'}日横盘箱体(${Number(breakout.boxLow).toFixed(2)}-${Number(breakout.boxHigh).toFixed(2)}元)${breakout.status}`);
  }
  if (directFlow && Number(flow.mainNetInflow) > 0) {
    bullPoints.push(`阶段真实主力净流入${formatCapitalAmount(Number(flow.mainNetInflow))}`);
  } else if (flowAvailable && Number(flow.mainNetInflow) < 0) {
    riskPoints.push(`阶段主力资金净流出${formatCapitalAmount(Math.abs(Number(flow.mainNetInflow)))}`);
  }
  if (leaderProfile?.isLeader) {
    bullPoints.push(`处于【${leaderProfile.moduleName}】${leaderProfile.role}身位（${leaderProfile.moduleStatus}）`);
  } else if (leaderProfile?.tier === 'laggard' && leaderProfile.moduleStatus === '资金退潮模块') {
    riskPoints.push(`所属【${leaderProfile.moduleName}】处于资金退潮且个股居后排掉队位置`);
  }
  if (anomaly?.active && anomaly.direction === 'bullish' && !anomaly.hardBearishAnomaly) {
    bullPoints.push(`触发【${anomaly.primaryType}】偏多异动（${anomaly.signals[0]?.metric || ''}）`);
  } else if (anomaly?.hardBearishAnomaly) {
    riskPoints.push(`触发【${anomaly.primaryType}】风险异动（${anomaly.signals[0]?.metric || ''}）`);
  }
  if (finQuality !== null && finQuality >= 72 && !(financialAnalysis?.hardRisks?.length)) {
    bullPoints.push(`财务质量达标（${finQuality}/100${financialAnalysis?.latestReport ? ` · ${financialAnalysis.latestReport}` : ''}）`);
  }
  if (financialAnalysis?.hardRisks?.length) riskPoints.push(`财务红旗：${financialAnalysis.hardRisks.slice(0, 2).join('、')}`);
  if (riskProfile?.status === 'clear') bullPoints.push('未来半年无ST、减持计划或限售解禁硬风险');
  else if (riskProfile?.status === 'risk') riskPoints.push(`未来半年公司风险：${riskProfile.summary}`);
  if (chaseGate.blocked) riskPoints.push(`触发A股T+1禁追：盘中过热或主力大幅净流出，当日买无法当日止损`);
  if (fadeTrap) riskPoints.push('出现日内冲高长上影回落，警惕T+1次日低开核按钮');
  for (const ctxRisk of entry.contextRisks || []) {
    if (riskPoints.length < 4 && !riskPoints.some(item => item.includes(ctxRisk))) riskPoints.push(`外部环境约束：${ctxRisk}`);
  }
  if (rr !== null && rr < 2 && plan?.enabled === false && riskPoints.length < 4) {
    riskPoints.push(`第一目标净盈亏比 ${rr.toFixed(2)} 未达 2.0 门槛，不追高硬做`);
  }
  if (!bullPoints.length) bullPoints.push('暂未出现高置信度共振多头信号，保持右侧条件观察');
  if (!riskPoints.length) riskPoints.push('当前未触发硬性排除项，仍须严格执行仓位上限与止损纪律');

  const boardRule = board.tag === '科'
    ? '科创板（科）：±20%涨跌幅 · 200股起买、1股递增 · 盘中涨幅>+9%严禁追高'
    : board.tag === '创'
      ? '创业板（创）：±20%涨跌幅 · 100股整数倍 · 盘中涨幅>+9%严禁追高'
      : '主板：±10%涨跌幅 · 100股整数倍 · 盘中涨幅>+6%严禁追高';

  return {
    schemaVersion:1,
    boardRule,
    bullPoints:bullPoints.slice(0, 4),
    riskPoints:riskPoints.slice(0, 4),
    dimensions:[trendDim, structureDim, capitalDim, resonanceDim, fundamentalDim, riskDim]
  };
}

async function detailMinutes(code) {
  const symbol = marketPrefixOf(code)+code;
  const secid = (symbol.startsWith('sh')?'1.':'0.')+code;
  const minutePath = '/api/qt/stock/fflow/kline/get?secid='+secid+'&fields1=f1,f2,f3&fields2=f51,f52,f53,f54,f55,f56&klt=1&lmt=0';
  async function loadFlow(prefix) {
    const {data} = JSON.parse(await requestText('https://push2.eastmoney.com'+prefix+minutePath,1500));
    if (data?.code!==code || !Array.isArray(data.klines) || !data.klines.length) throw new Error('分钟资金缺失');
    return data.klines;
  }
  async function loadPrices(){
    const today=currentChinaDate().replaceAll('-','');
    for(const period of ['minute','day']){
      const response=await requestText('https://web.ifzq.gtimg.cn/appstock/app/'+period+'/query?code='+symbol,2500)
        .then(JSON.parse).catch(()=>null);
      const data=response?.data?.[symbol]?.data;
      const row=Array.isArray(data)?data.find(item=>item.date===today):data;
      if(row?.date===today && Array.isArray(row.data) && row.data.length) return row;
    }
    return null;
  }
  const [price,flow] = await Promise.allSettled([
    loadPrices(),
    loadFlow('/webguest').catch(()=>loadFlow(''))
  ]);
  const p = price.value;
  if(isMainThread && flow.value?.length){
    require('./lib/minute-observations').archive(dataRootPath(),code,flow.value,Date.now(),p)
      .catch(err=>appendLogLine({type:'error',action:'minute_archive_failed',message:err.message,detail:{code}}));
  }
  return {prices:p,flows:flow.value};
}

async function detailCapitalWindows(code, dates) {
  if (!dates.length) return {};
  const endDate = dates.at(-1);
  const coverage = await getFundFlowHistoryStore().query({code,startDate:dates[0],endDate,expectedDates:dates});
  const rows = new Map(coverage.finalDailyRows.map(r=>[r.tradeDate,r]));
  const result = {endDate};
  for (const n of [3,5,10,20,60]) {
    const block = dates.slice(-n).map(d=>rows.get(d));
    if (block.length===n && block.every(r=>r?.definitionId && r.definitionId===block[0].definitionId
      && Number.isFinite(r.mainNetAmount))) result[n] = block.reduce((s,r)=>s+r.mainNetAmount,0);
  }
  return result;
}

async function fetchStockHistory({ code, name, industry = '', sector = '', force = false, favoriteOutcomes = [] }) {
  const cacheKey = String(code || '').trim();
  if (!/^\d{6}$/.test(cacheKey)) throw new Error(`股票代码无效：${cacheKey}`);
  const freshCachedQuotes = [...quoteCache.values()].filter(quote => !quote.stale
    && Date.now() - Date.parse(quote.fetchedAt || '') < 10 * 60 * 1000);
  let outcomeProfile = summarizeRecommendationOutcomes(mergeRecommendationOutcomeQuotes(favoriteOutcomes, freshCachedQuotes), {requireFreshQuote:true});
  let feedbackSignature = outcomeProfile.signature;
  const cached = force ? null : readTimedCache(stockHistoryCache, cacheKey, 2 * 60 * 1000);
  if (cached && (cached.feedbackSignature || '') === feedbackSignature) return { ...cached, cached: true };
  const historyErrors = [];
  const historyTask = (async () => {
    try {
      const history = await fetchTencentHistory(cacheKey, 320);
      if (history.length >= 60) return { history, source: '腾讯前复权日线' };
    } catch (err) {
      historyErrors.push(`腾讯历史行情失败：${err.message || err}`);
    }
    try {
      return { history: await fetchSinaHistory(cacheKey, 320), source: '新浪日线' };
    } catch (err) {
      historyErrors.push(`新浪历史行情失败：${err.message || err}`);
      return { history: [], source: '' };
    }
  })();
  const minuteTask = detailMinutes(cacheKey);
  const quoteTask = fetchTencentQuotes([cacheKey]);
  const fundFlowTask = Promise.allSettled([historyTask, quoteTask]).then(([historyState, quoteState]) => {
    let rows = historyState.status === 'fulfilled' ? historyState.value.history : [];
    const liveQuote = quoteState.status === 'fulfilled' ? quoteState.value[0] : null;
    if (liveQuote?.price > 0 && liveQuote.tradeDate) rows = mergeQuoteIntoHistory(rows, liveQuote);
    const tradeDate = rows.at(-1)?.date || '';
    const phase = resolveObservationPhase(tradeDate, Date.now(), {sourceObservedAt:liveQuote?.quoteObservedAt});
    const expectedDates = rows.filter(row => phase.phase !== 'intraday' || row.date < tradeDate)
      .map(row => row.date).slice(-10);
    return fetchDailyFundFlowHistory(cacheKey, 10, force, expectedDates);
  });
  const [historyResult, quoteResult, newsResult, riskResult, financialResult, fundFlowResult, marketNewsResult, marketIndicesResult, overseasResult, sectorCapitalResult, currentFundResult, policyBenchmarkResult] = await Promise.allSettled([
    historyTask,
    quoteTask,
    fetchStockNews({ code: cacheKey, name, force }),
    fetchFutureRiskProfile({ code: cacheKey, name, force: false }),
    fetchStockFinancials({ code: cacheKey, force: false }),
    fundFlowTask,
    fetchMarketNews(force),
    force ? fetchTencentMarketIndices() : Promise.resolve(marketOverviewCache?.value?.indices || []),
    force ? fetchGlobalMarketContext() : Promise.resolve(marketOverviewCache?.value?.overseas || assessGlobalMarketContext([])),
    fetchSectorCapitalFlow(force,[industry,sector].filter(Boolean)),
    fetchEastmoneySingleFundFlow(cacheKey),
    fetchPolicyBenchmarkIndexHistories(force)
  ]);
  const errors = [...historyErrors];
  let history = historyResult.status === 'fulfilled' ? historyResult.value.history : [];
  let source = historyResult.status === 'fulfilled' ? historyResult.value.source : '';
  if (historyResult.status === 'rejected') errors.push(`历史行情失败：${historyResult.reason?.message || historyResult.reason}`);
  try {
    if (quoteResult.status === 'rejected') throw quoteResult.reason;
    const liveQuote = quoteResult.value[0];
    if (liveQuote?.price > 0 && liveQuote.tradeDate) {
      setQuoteCache(cacheKey, liveQuote);
      history = mergeQuoteIntoHistory(history, liveQuote);
      source = `${source || '历史日线'} + 腾讯最新行情`;
    }
  } catch (err) {
    errors.push(`最新行情合并失败：${err.message || err}`);
  }
  outcomeProfile = summarizeRecommendationOutcomes(mergeRecommendationOutcomeBenchmarks(
    mergeRecommendationOutcomeQuotes(favoriteOutcomes, [...quoteCache.values()]),
    marketIndicesResult.status === 'fulfilled' ? marketIndicesResult.value : [],
    sectorCapitalResult.status === 'fulfilled' ? sectorCapitalResult.value.rows : []), {requireFreshQuote:true});
  feedbackSignature = outcomeProfile.signature;
  if (!history.length && errors.length) throw new Error(errors.join('；'));
  const stockObservedAt = Date.now();
  const stockTradeDate = history.at(-1)?.date || '';
  const liveQuoteForTiming = quoteResult.status === 'fulfilled' ? quoteResult.value[0] : null;
  const observationPhase = resolveObservationPhase(stockTradeDate, stockObservedAt, {sourceObservedAt:liveQuoteForTiming?.quoteObservedAt});
  let analysis = analyzeHistory(history, {observationPhase});
  analysis.dragonCore = assessDragonCore(history,liveQuoteForTiming);
  const dragonSnapshot=dragonCompetition(stockTradeDate,stockObservedAt);
  attachDragonEvidence(analysis.dragonCore,cacheKey,dragonSnapshot);
  analysis.executionTiming = executionWindow(stockObservedAt);
  const expectedFundDates = history.filter(row => observationPhase.phase !== 'intraday' || row.date < analysis.tradeDate)
    .map(row => row.date).slice(-10);
  const historicalFlow = fundFlowResult.status === 'fulfilled'
    ? applyExpectedFundFlowCoverage(cacheKey, fundFlowResult.value, expectedFundDates, expectedFundDates.at(-1) || '')
    : { ...estimateFundFlowFromHistory(history, 10), fallbackReason:fundFlowResult.reason?.message || String(fundFlowResult.reason || '') };
  const fundFlowPeriod = mergeFundFlowSnapshot(historicalFlow, currentFundResult.status === 'fulfilled' ? currentFundResult.value : null, analysis.tradeDate);
  if (currentFundResult.status === 'rejected') errors.push(`当日资金失败：${currentFundResult.reason?.message || currentFundResult.reason}`);
  if (fundFlowResult.status === 'rejected') errors.push(`每日资金明细失败，${fundFlowPeriod.aggregateOnly ? '已取得真实3/5/10日汇总，未提供每日流入天数' : '已使用日线量价资金代理'}：${fundFlowResult.reason?.message || fundFlowResult.reason}`);
  else if (!historicalFlow.complete) errors.push(historicalFlow.fallbackReason);
  analysis = applyIndividualCapitalAssessment(analysis, fundFlowPeriod);
  let newsContext = summarizeNews([]);
  try {
    if (newsResult.status === 'rejected') throw newsResult.reason;
    newsContext = summarizeNews(newsResult.value.news, '', { subject: name, code: cacheKey, lifecycleKey:`stock:${cacheKey}`, ...newsResult.value });
    errors.push(...(newsResult.value.errors || []));
  } catch (err) {
    errors.push(`消息面分析失败：${err.message || err}`);
  }
  let marketNewsContext = summarizeNews([]);
  if (marketNewsResult.status === 'fulfilled') {
    marketNewsContext = summarizeNews(marketNewsResult.value.news, '', { ...marketNewsResult.value, scope:'market', lifecycleKey:'market' });
    errors.push(...(marketNewsResult.value.errors || []));
  } else {
    errors.push(`大盘实时消息分析失败：${marketNewsResult.reason?.message || marketNewsResult.reason}`);
  }
  if (marketIndicesResult.status === 'rejected') errors.push(`最新大盘指数分析失败：${marketIndicesResult.reason?.message || marketIndicesResult.reason}`);
  if (overseasResult.status === 'rejected') errors.push(`最新美股环境分析失败：${overseasResult.reason?.message || overseasResult.reason}`);
  const analysisMarketOverview = {
    ...(marketOverviewCache?.value || {}),
    indices: marketIndicesResult.status === 'fulfilled' && marketIndicesResult.value.length
      ? marketIndicesResult.value : marketOverviewCache?.value?.indices || [],
    overseas: overseasResult.status === 'fulfilled'
      ? overseasResult.value : marketOverviewCache?.value?.overseas || assessGlobalMarketContext([]),
    policyBenchmarkHistories: policyBenchmarkResult?.status === 'fulfilled' && policyBenchmarkResult.value
      ? policyBenchmarkResult.value : getCachedPolicyBenchmarkHistories()
  };
  const breadthAt = Date.parse(analysisMarketOverview.quoteObservedAt || '');
  if (analysisMarketOverview.tradeDate !== analysis.tradeDate || !Number.isFinite(breadthAt)
    || breadthAt > stockObservedAt || stockObservedAt - breadthAt > 10*60000) {
    analysisMarketOverview.marketRegime = {...analysisMarketOverview.marketRegime,allowNewEntry:false,status:'unknown',
      label:'大盘广度时点待核验',riskOff:false};
  }
  if (sectorCapitalResult.status === 'fulfilled') {
    analysisMarketOverview.sectors = mergeSectorCapitalRows({sectors:analysisMarketOverview.sectors || []},sectorCapitalResult.value.rows,[],analysis.tradeDate).sectors;
    errors.push(...(sectorCapitalResult.value.warnings || []).map(message=>`板块资金来源提示：${message}`));
  } else {
    analysisMarketOverview.sectors = (analysisMarketOverview.sectors || []).map(row=>({...row,capitalStale:true}));
    errors.push(`最新板块资金未确认：${sectorCapitalResult.reason?.message || sectorCapitalResult.reason}`);
  }
  const directory = stockDirectoryCache || readDiskCache('stock-directory') || [];
  const resolvedIndustry = resolveRecommendationIndustry({code:cacheKey,industry,sector},new Map(directory.map(row=>[row.code,row])));
  if (newsContext.signal === '偏谨慎' && analysis.verdict === '可关注') analysis.verdict = '等待确认';
  const riskProfile = riskResult.status === 'fulfilled'
    ? riskResult.value
    : buildFutureRiskProfile({ name, unlockRows: null, reductionAnnouncements: null });
  if (riskResult.status === 'rejected') errors.push(`未来半年公司风险查询失败：${riskResult.reason?.message || riskResult.reason}`);
  errors.push(...(riskProfile.errors || []));
  if (riskProfile.status === 'risk') {
    analysis.verdict = '暂不适合介入';
    if (analysis.tradePlan) analysis.tradePlan.enabled = false;
  } else if (riskProfile.status === 'unknown' && analysis.verdict === '可关注') {
    analysis.verdict = '等待确认';
  }
  const fallbackChangePct = history.length >= 2 && history.at(-2)?.close > 0
    ? (history.at(-1).close / history.at(-2).close - 1) * 100 : undefined;
  analysis = applyEntryContextAssessment(analysis, {
    newsContext, riskProfile, marketOverview: analysisMarketOverview, marketNewsContext,
    subject: { changePct: fallbackChangePct, ...liveQuoteForTiming, code: cacheKey, name, industry:resolvedIndustry, sector }
  });
  analysis = applyOutcomeFeedbackAssessment(analysis, outcomeProfile);
  if (!analysis.entryAssessment?.allowed && analysis.verdict === '可关注'
    && ['消息风险待确认', '大盘消息风险待确认', '大盘偏弱，等待确认'].includes(analysis.entryAssessment.status)) {
    analysis.verdict = '等待确认';
  }
  analysis.newsImpact = `个股消息：${newsContext.summary} 大盘消息：${marketNewsContext.summary}`;
  const financialAnalysis = financialResult.status === 'fulfilled' ? financialResult.value.analysis : null;
  if (financialResult.status === 'fulfilled') errors.push(...(financialResult.value.errors || []));
  else errors.push(`财务指标失败：${financialResult.reason?.message || financialResult.reason}`);
  const liveQuote = quoteResult.status === 'fulfilled' ? quoteResult.value[0] : null;
  const currentDirectFlow = currentFundResult.status === 'fulfilled' ? currentFundResult.value : null;
  const enrichedLiveQuote = liveQuote ? {
    ...liveQuote,
    mainNetInflow: currentDirectFlow?.tradeDate === liveQuote.tradeDate ? currentDirectFlow.mainNetInflow : liveQuote.mainNetInflow,
    mainNetPct: currentDirectFlow?.tradeDate === liveQuote.tradeDate ? currentDirectFlow.mainNetPct : liveQuote.mainNetPct,
    fundFlowStatus: currentDirectFlow?.tradeDate === liveQuote.tradeDate ? 'observed' : liveQuote.fundFlowStatus
  } : null;
  analysisMarketOverview.marketCapitalFlow ||= computeMarketCapitalFlow(
    analysisMarketOverview.sectors || [], [], analysisMarketOverview.indices || [], analysisMarketOverview.turnover
  );
  analysisMarketOverview.marketSentiment ||= buildMarketSentiment({
    breadth: analysisMarketOverview.breadth,
    limits: analysisMarketOverview.limits,
    limitUpSentiment: analysisMarketOverview.marketRegime?.limitUpSentiment,
    marketCapitalFlow: analysisMarketOverview.marketCapitalFlow,
    indices: analysisMarketOverview.indices || []
  });
  const investmentAnalysis = buildIndividualInvestmentAnalysis({
    technical: analysis, financial: financialAnalysis, newsContext, quote: enrichedLiveQuote,
    marketOverview: analysisMarketOverview,
    marketNewsContext,
    fundFlowPeriod,
    history,
    subject:{code:cacheKey,name,industry:resolvedIndustry,sector,
      recommendationContext:{evaluatedAt:new Date(stockObservedAt).toISOString()}}
  });
  analysis.holdingProfile = investmentAnalysis.holdingProfile;
  analysis.holdingPeriod = investmentAnalysis.holdingProfile.primary;
  analysis.abnormalMovement = investmentAnalysis.abnormalMovement;
  analysis.moduleLeaderProfile = investmentAnalysis.moduleLeaderProfile;
  analysis.fundamentalProfile = investmentAnalysis.fundamentalProfile;
  analysis.marketEnvironmentProfile = investmentAnalysis.marketEnvironment;
  const detailBreadthTotal = Number(analysisMarketOverview.breadth?.up || 0) + Number(analysisMarketOverview.breadth?.down || 0);
  const detailMarketStats = detailBreadthTotal > 0 ? {
    upRatio: Number(analysisMarketOverview.breadth.up) / detailBreadthTotal,
    limitUpRatio: Number(analysisMarketOverview.limits?.limitUp || 0) / detailBreadthTotal,
    limitDownRatio: Number(analysisMarketOverview.limits?.limitDown || 0) / detailBreadthTotal
  } : null;
  const detailMultiHorizon = Array.isArray(history) && history.length >= 61
    ? evaluateAllHorizons({
      bars: history,
      code: cacheKey,
      quote: enrichedLiveQuote || liveQuote || { code: cacheKey },
      marketStats: detailMarketStats,
      fundFlow: fundFlowPeriod?.current ? { ...fundFlowPeriod.current, estimated: Boolean(fundFlowPeriod.estimated || fundFlowPeriod.current.estimated) } : null,
      news: newsContext?.signal ? { signal: newsContext.signal, sentiment: newsContext.signal } : null
    })
    : null;
  analysis.multiHorizon = detailMultiHorizon;
  investmentAnalysis.multiHorizon = detailMultiHorizon;
  const detailSectorProfile = resolveStockRotationProfiles({code:cacheKey,name,industry:resolvedIndustry,sector}, analysisMarketOverview.sectors)[0] || null;
  const detailFactorAnalysis = buildDetailFactorAnalysis(analysis, fundFlowPeriod, detailSectorProfile);
  const snapshotId = marketSnapshotId({tradeDate:analysis.tradeDate, observedAt:stockObservedAt, universe:1,
    source:'stock-detail', contentSignature:marketQuoteContentSignature(liveQuote ? [liveQuote] : [])});
  analysis.scoreCard = buildStrategyScoreCard({
    analysis, technicalScore:analysis.score, canslim:investmentAnalysis.canslim,
    factorAnalysis:detailFactorAnalysis, dataConfidence:investmentAnalysis.dataConfidence
  }, {snapshotId, tradeDate:analysis.tradeDate, observedAt:new Date(stockObservedAt).toISOString(), observationPhase});
  investmentAnalysis.scoreCard = analysis.scoreCard;
  investmentAnalysis.factorAnalysis = detailFactorAnalysis;
  const platformDetail = attachStrategyPlatform({
    code:cacheKey,
    name,
    price:liveQuote?.price ?? analysis.latestPrice,
    analysis,
    score:analysis.score,
    signalScore:analysis.scoreCard.recommendation,
    scoreCard:analysis.scoreCard,
    factorAnalysis:detailFactorAnalysis,
    qualityScore:financialAnalysis?.quality?.score,
    riskProfile,
    holdingPeriod:analysis.holdingPeriod,
    signal:analysis.entryAssessment?.status,
    reason:analysis.entryAssessment?.summary
  }, {snapshotId, marketRegime:analysisMarketOverview.marketRegime});
  analysis.strategyDecision = platformDetail.strategyDecision;
  analysis.strategyEvaluations = platformDetail.strategyEvaluations;
  analysis.researchSetups = evaluateResearchSetups(cacheKey, {
    tradeDate:analysis.tradeDate,
    history,
    signalBar:history.at(-1),
    observationPhase
  });
  analysis.analysisViewModel = buildAnalysisViewModel(platformDetail, {
    decision:platformDetail.strategyDecision,
    evaluations:platformDetail.strategyEvaluations,
    view:'detail'
  });
  investmentAnalysis.strategyDecision = analysis.strategyDecision;
  const savedPlans = (await readJsonWithBackup(path.join(dataRootPath(),'data','recommendation-plans.json'),{active:{}})).value.active || {};
  const detailPlans = ['A','B'].filter(track=>savedPlans[`${cacheKey}:${track}`]);
  if (detailPlans.length) {
    const detailItem = {...platformDetail,...liveQuote,industry:resolvedIndustry,analysis,riskProfile,fundFlowPeriod};
    const planResult = await attachEntryPlanLifecycle({...analysisMarketOverview,warnings:[],tradeDate:analysis.tradeDate,
      quoteObservedAt:liveQuote?.quoteObservedAt,snapshotId,
      recommendations:detailPlans.includes('A') ? [detailItem] : [],momentumRecommendations:detailPlans.includes('B') ? [detailItem] : []});
    try {
      await saveEntryPlanStates(planResult.planUpdates);
    } catch (err) {
      appendLogLine({type:'warn',action:'entry_plan_save_failed',message:'计划状态保存失败，已保留本次个股分析结果',detail:{code:cacheKey,error:err.message || String(err)}});
    }
    await saveExperimentManifest(planResult.experimentManifest);
    synchronizeSavedEntryPermissions(planResult);
    analysis.planStates = planResult.planUpdates.filter(row=>row.code === cacheKey);
    analysis.activePlan = analysis.planStates.find(row=>row.track === 'B') || analysis.planStates.find(row=>row.track === 'A') || null;
    analysis.intradayPlan = analysis.planStates.find(row=>row.track === 'B60') || analysis.planStates.find(row=>row.track === 'A60') || null;
    analysis.intradayStructure = [...planResult.recommendations,...planResult.momentumRecommendations]
      .find(row=>row.intradayStructure)?.intradayStructure || null;
    analysis.shadowExperiments = [...planResult.recommendations,...planResult.momentumRecommendations].flatMap(row=>row.shadowExperiments || []);
  }
  if (!analysis.intradayStructure) {
    try {
      const intradayChart = await fetchStockChart({code:cacheKey,period:'hour60'});
      if (!intradayChart.stale) analysis.intradayStructure = intradayChart.structure;
    } catch (error) {
      analysis.intradayStructure = {state:'unknown',reason:'60分钟行情接口暂不可用'};
      appendLogLine({type:'warn',action:'stock_intraday_structure_unavailable',message:'个股60分钟结构暂不可用',
        detail:{code:cacheKey,error:error.message || String(error)}});
    }
  }
  const {prices,flows} = await minuteTask;
  const minuteCutoff = observationPhase.phase==='closed' && enrichedLiveQuote?.tradeDate===analysis.tradeDate
    && Date.parse(enrichedLiveQuote.quoteObservedAt)>=Date.parse(analysis.tradeDate+'T15:00:00+08:00')
    ? analysis.tradeDate+'T15:00:00+08:00' : enrichedLiveQuote?.quoteObservedAt;
  const minutes = minuteEvidence(prices?.date===analysis.tradeDate?.replaceAll('-','') ? prices?.data : null,
    flows,analysis.tradeDate,minuteCutoff);
  if (minutes.flowTime) {
    const row = flows.find(line=>String(line).startsWith(analysis.tradeDate+' '+minutes.flowTime+','));
    const [net,small,medium,large,superLarge] = String(row).split(',').slice(1).map(finiteNumber);
    if ([net,small,medium,large,superLarge].every(Number.isFinite) && Math.abs(net-large-superLarge)<2) {
      minutes.orders = {net,small,medium,large,superLarge};
    }
  }
  analysis.composite = composite({analysis, quote:enrichedLiveQuote || {}, sector:detailSectorProfile,
    market:assessMarketEnvironment(analysisMarketOverview),news:newsContext,financial:financialAnalysis,
    flow:fundFlowPeriod,risk:riskProfile,minutes});
  const completedDates = history.map(r=>r.date).filter(d=>d<=expectedFundDates.at(-1)).slice(-60);
  analysis.composite.windows = await detailCapitalWindows(cacheKey,completedDates).catch(err=>{
    errors.push('阶段资金档案：'+err.message);
    return {};
  });
  if (analysis.composite.net!==null) {
    analysis.composite.rolling = [3,5,10].map(n=>finiteNumber(currentDirectFlow?.['mainNet'+n]));
  }
  const detailCycle = readLatestCycleSignalsForUnified();
  const detailUnifiedStrategy = evaluateUnifiedStrategy({
    code: cacheKey,
    name,
    quote: enrichedLiveQuote || liveQuote || { code: cacheKey },
    bars: history,
    marketStats: detailMarketStats,
    cycleMatch: detailCycle.signalDate ? (detailCycle.byCode.get(String(cacheKey || '').slice(-6)) || {}) : null,
    multiHorizon: detailMultiHorizon,
    shortRebound: analysis.shortRebound,
    strategyEvaluations: analysis.strategyEvaluations,
    composite: analysis.composite,
    abnormalMovement: analysis.abnormalMovement,
    moduleLeaderProfile: analysis.moduleLeaderProfile,
    fundFlow: fundFlowPeriod?.current ? { ...fundFlowPeriod.current, estimated: Boolean(fundFlowPeriod.estimated || fundFlowPeriod.current.estimated) } : null,
    news: newsContext?.signal ? { signal: newsContext.signal, sentiment: newsContext.signal } : null,
    riskProfile,
    fundamental: investmentAnalysis.fundamentalProfile,
    financialAnalysis
  });
  detailUnifiedStrategy.response=require('./lib/morning-context').priceResponse(history,observationPhase.phase==='closed');
  const morning=await readMorningSnapshot(currentChinaDate());
  if(morning?.context){
    detailUnifiedStrategy.morning={
      ...require('./lib/morning-context').assess(morning.context,{code:cacheKey,name}),
      review:require('./lib/morning-context').review(morning.todayDate,enrichedLiveQuote,minutes),
      date:morning.todayDate,prior:morning.prior,
      picked:Object.values(morning.byHorizon).flat().filter(r=>r.code===cacheKey).map(r=>r.horizonLabel)
    };
    const short=morning.byHorizon.short?.find(r=>r.code===cacheKey);
    if(short?.unified?.executionPlan?.entryMode==='opening-only'){
      const recovery=observationPhase.phase==='intraday' && !enrichedLiveQuote?.stale &&
        enrichedLiveQuote?.tradeDate===morning.todayDate && Array.isArray(flows) &&
        require('./lib/overnight-study').firstRecovery(cacheKey,short.cycleRow.price,{prices,flows},Date.now());
      detailUnifiedStrategy.morning.review+=recovery?' · 回踩后资金回流并站稳均价，仅观察':' · R19 仅开盘，盘中不补单';
    }
  }
  analysis.unifiedStrategy = detailUnifiedStrategy;
  investmentAnalysis.unifiedStrategy = detailUnifiedStrategy;
  analysis.diagnosis = buildStockDiagnosis({
    code:cacheKey,
    analysis,
    quote:liveQuote,
    fundFlowPeriod,
    financialAnalysis,
    investmentAnalysis,
    riskProfile,
    newsContext,
    marketOverview:analysisMarketOverview,
    marketNewsContext,
    sectorProfile:detailSectorProfile
  });
  const breakoutConclusion = analysis.breakoutPotential?.available
    ? ` 横盘突破评估：${analysis.breakoutPotential.status}${analysis.breakoutPotential.trigger ? `，${analysis.breakoutPotential.trigger}` : ''}。` : '';
  const leaderBrief = analysis.moduleLeaderProfile?.available
    ? ` 模块与龙头：${analysis.moduleLeaderProfile.moduleName}（${analysis.moduleLeaderProfile.moduleStatus}）· ${analysis.moduleLeaderProfile.role}。` : '';
  const anomalyBrief = analysis.abnormalMovement?.active
    ? ` 政策异动：${analysis.abnormalMovement.summary}` : '';
  analysis.combinedConclusion = `${analysis.verdict}（技术评分${analysis.score}/100，CANSLIM可验证得分${investmentAnalysis.canslim.score ?? '--'}/100）。${analysis.entryAssessment?.summary || analysis.buyCondition} ${analysis.capitalSetupAssessment.summary}${leaderBrief}${anomalyBrief}${breakoutConclusion} 个股消息经发布时间与相关性加权后${newsContext.signal}，大盘实时消息${marketNewsContext.signal}；${newsContext.signal === '偏谨慎' || marketNewsContext.signal === '偏谨慎' ? '近期风险信息未充分消化，需降低优先级。' : '暂未发现与技术条件明显冲突的近期风险信息。'} 未来半年公司风险：${riskProfile.summary}。`;
  const analyzedAt = new Date().toISOString();
  const latestTradeDate = history.at(-1)?.date || '';
  return writeTimedCache(stockHistoryCache, cacheKey, { history, analysis: { ...analysis, source, latestTradeDate, analyzedAt }, fundFlowPeriod, financialAnalysis, investmentAnalysis, riskProfile, newsContext, marketNewsContext, policyBenchmarkHistories: analysisMarketOverview.policyBenchmarkHistories, feedbackSignature, errors, source, latestTradeDate, analyzedAt, snapshotId, observationPhase });
}

async function fetchStockChart({ code, period, force = false }) {
  const safePeriod = ['minute', 'five-day', 'hour60', 'day', 'week', 'month'].includes(period) ? period : 'day';
  const cacheKey = `${code}-${safePeriod}`;
  const clock = chinaClockParts();
  const sessionActive = isTradingDay(clock.date) === true && clock.hour >= 9 && clock.hour < 16;
  const cached = force ? null : readTimedCache(stockChartCache, cacheKey,
    sessionActive || ['minute','five-day','hour60'].includes(safePeriod) ? 60 * 1000 : 10 * 60 * 1000);
  if (cached) return { ...cached, cached: true };
  const previous = stockChartCache.get(cacheKey)?.value;
  try {
  const symbol = `${marketPrefixOf(code)}${code}`;
  let rows = [];
  let source = '';
  let previousClose = null;
  let issues = [];
  let stale = false;
  if (safePeriod === 'minute' || safePeriod === 'five-day' || safePeriod === 'hour60') {
    const frequency = safePeriod === 'minute' ? 'm1' : safePeriod === 'hour60' ? 'm60' : 'm5';
    const json = await getJsonWithRetry(`https://ifzq.gtimg.cn/appstock/app/kline/mkline?param=${symbol},${frequency},,320&_=${Date.now()}`, 1);
    const sourceRows = json?.data?.[symbol]?.[frequency] || [];
    rows = sourceRows.map(row => ({
      time: String(row[0] || ''), open: finiteNumber(row[1]), close: finiteNumber(row[2]),
      high: finiteNumber(row[3]), low: finiteNumber(row[4]), volume: finiteNumber(row[5])
    })).filter(row => row.time && row.close > 0);
    if (safePeriod === 'hour60') {
      const normalized = normalizeIntradayBars(sourceRows,{period:'hour60',
        sourceContract:{timestampLabel:'end',volumeUnit:'hand',adjustment:'raw',source:'腾讯60分钟K线'},
        cutoffAt:new Date().toISOString()});
      rows = normalized.bars;
      issues = normalized.issues;
    }
    if (safePeriod === 'minute' && rows.length) {
      const latestDate = rows.at(-1).time.slice(0, 8);
      rows = rows.filter(row => row.time.startsWith(latestDate));
      try {
        previousClose = (await fetchTencentQuotes([code]))[0]?.prevClose || null;
      } catch {}
    }
    if (safePeriod === 'five-day' && rows.length) {
      const dates = [...new Set(rows.map(row => row.time.slice(0, 8)))].slice(-5);
      rows = rows.filter(row => dates.includes(row.time.slice(0, 8)));
    }
    source = `腾讯${safePeriod === 'minute' ? '分时' : safePeriod === 'hour60' ? '60分钟' : '五日5分钟'}行情`;
  } else {
    const frequency = safePeriod;
    const count = safePeriod === 'day' ? 160 : 120;
    const liveQuote = await fetchTencentQuotes([code]).then(quotes => quotes[0] || null).catch(() => null);
    const quoteDate = liveQuote?.tradeDate && liveQuote.tradeDate <= clock.date ? liveQuote.tradeDate : '';
    const targetDate = sessionActive && (clock.hour > 9 || clock.minute >= 30) ? clock.date : quoteDate;
    try {
      const json = await getJsonWithRetry(`https://ifzq.gtimg.cn/appstock/app/fqkline/get?param=${symbol},${frequency},,,${count},qfq&_=${Date.now()}`, 1);
      const data = json?.data?.[symbol] || {};
      const adjusted = data[`qfq${frequency}`];
      rows = normalizeHistoryRows(adjusted || data[frequency] || []);
      source = `腾讯${adjusted ? '前复权' : '不复权'}${safePeriod === 'day' ? '日K' : safePeriod === 'week' ? '周K' : '月K'}`;
    } catch {}
    if (rows.length < 10 || targetDate && rows.at(-1)?.date < targetDate) {
      try {
        const json = await getJsonWithRetry(`https://ifzq.gtimg.cn/appstock/app/kline/kline?param=${symbol},${frequency},,,${count}&_=${Date.now()}`, 1);
        const rawRows = normalizeHistoryRows(json?.data?.[symbol]?.[frequency] || []);
        if (rawRows.length >= 10 && (!rows.length || rawRows.at(-1).date >= rows.at(-1).date)) {
          rows = rawRows;
          source = `腾讯不复权${safePeriod === 'day' ? '日K' : safePeriod === 'week' ? '周K' : '月K'}`;
        }
      } catch {}
    }
    if (rows.length < 10 || targetDate && rows.at(-1)?.date < targetDate) {
      try {
        let dailyRows = await fetchSinaHistory(code, safePeriod === 'day' ? 160 : 800);
        if (liveQuote?.tradeDate === targetDate) dailyRows = mergeQuoteIntoHistory(dailyRows, liveQuote);
        rows = safePeriod === 'day' ? dailyRows : aggregateHistoryPeriod(dailyRows, safePeriod);
        source = `新浪不复权${safePeriod === 'day' ? '日K' : safePeriod === 'week' ? '日线聚合周K' : '日线聚合月K'}${liveQuote?.tradeDate === targetDate ? '（含最新报价）' : ''}`;
      } catch (error) {
        if (rows.length < 10) throw error;
        issues.push(`当天K线补齐失败：${error.message || error}`);
      }
    }
    if (safePeriod === 'day' && !source.includes('前复权') && targetDate && liveQuote?.tradeDate === targetDate && rows.at(-1)?.date < targetDate)
      rows = mergeQuoteIntoHistory(rows, liveQuote);
    stale = Boolean(targetDate && rows.at(-1)?.date < targetDate);
    if (rows.at(-1)?.date === clock.date) {
      const phase = resolveObservationPhase(clock.date, Date.now(), {sourceObservedAt:liveQuote?.quoteObservedAt});
      rows[rows.length - 1] = {...rows.at(-1), isFinal:safePeriod === 'day' && phase.phase === 'closed'};
    }
    rows = rows.map(row => ({...row, time:row.date}));
  }
  const minimumRows = safePeriod === 'minute' ? 1 : 10;
  if (rows.length < minimumRows) throw new Error(`${source || safePeriod}返回数据不足`);
  const fetchedAt = new Date().toISOString();
  const structure = safePeriod === 'hour60' ? analyzeRangeRetest60m(rows,{cutoffAt:fetchedAt}) : null;
  return writeTimedCache(stockChartCache, cacheKey, { period: safePeriod, rows, previousClose, source, issues, structure, stale, fetchedAt });
  } catch (err) {
    if (previous?.rows?.length) {
      return { ...previous, stale: true, errors: [`走势接口暂时不可用，已显示最近一次成功数据：${err.message || err}`] };
    }
    throw err;
  }
}

function parseRssItems(xml) {
  return sortNewsNewestFirst([...String(xml || '').matchAll(/<item>([\s\S]*?)<\/item>/g)].map(match => {
    const block = match[1];
    const pick = (tag) => decodeXmlText((block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`)) || [])[1]);
    return {
      title: pick('title'),
      link: pick('link'),
      summary: pick('description').replace(/<[^>]+>/g, '').slice(0, 160),
      publishedAt: pick('pubDate'),
      source: 'Bing新闻'
    };
  }).filter(item => item.title && item.link)).slice(0, 6);
}

function sortNewsNewestFirst(news) {
  const timestamp = value => {
    const text = String(value || '').trim().replace(/^(\d{4}-\d{2}-\d{2})\s+/, '$1T');
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  return [...news].sort((a, b) => timestamp(b.publishedAt) - timestamp(a.publishedAt));
}

async function fetchRecentStockAnnouncements(code) {
  if (!/^\d{6}$/.test(String(code || ''))) return [];
  const today = currentChinaDate();
  const params = new URLSearchParams({
    sr: '-1', page_size: '20', page_index: '1', ann_type: 'A', client_source: 'web',
    stock_list: code, f_node: '0', s_node: '0', begin_time: shiftDate(today, { days: -30 }), end_time: today
  });
  const json = await getJsonWithRetry(`https://np-anotice-stock.eastmoney.com/api/security/ann?${params}`, 1);
  return (json?.data?.list || []).map(row => ({
    title: cleanStockName(row.title),
    link: row.art_code ? `https://data.eastmoney.com/notices/detail/${code}/${row.art_code}.html` : '',
    summary: '上市公司公告，具体影响需结合公告正文核验。',
    publishedAt: row.notice_date || '',
    source: '东方财富公司公告'
  })).filter(item => item.title && item.link);
}

async function fetchStockNews({ code, name, force = false }) {
  const cacheKey = String(code || name || '');
  const cached = force ? null : readTimedCache(stockNewsCache, cacheKey, 2 * 60 * 1000);
  if (cached) return { ...cached, cached: true };
  const previous = stockNewsCache.get(cacheKey)?.value;
  const keyword = `${cleanStockName(name) || code} 股票 最新消息`;
  const errors = [];
  const [articleResult, announcementResult] = await Promise.allSettled([(async () => {
    const param = {
      uid: '',
      keyword,
      type: ['cmsArticleWebOld'],
      client: 'web',
      clientType: 'web',
      clientVersion: 'curr',
      param: { cmsArticleWebOld: { searchScope: 'default', sort: 'default', pageIndex: 1, pageSize: 12, preTag: '', postTag: '' } }
    };
    const text = await getText(`https://search-api-web.eastmoney.com/search/jsonp?cb=cb&param=${encodeURIComponent(JSON.stringify(param))}`, { Referer: 'https://so.eastmoney.com/' });
    const json = parseJsonpPayload(text);
    const rows = json?.result?.cmsArticleWebOld || json?.Data?.cmsArticleWebOld || [];
    return rows.map(row => ({
      title: cleanStockName(row.title || row.Title),
      link: row.url || row.Url,
      summary: String(row.content || row.Content || '').replace(/<[^>]+>/g, '').slice(0, 160),
      publishedAt: row.showTime || row.ShowTime || row.date || '',
      source: '东方财富资讯'
    })).filter(item => item.title && item.link);
  })(), fetchRecentStockAnnouncements(code)]);
  if (articleResult.status === 'rejected') errors.push(`东方财富资讯失败：${articleResult.reason?.message || articleResult.reason}`);
  if (announcementResult.status === 'rejected') errors.push(`公司公告失败：${announcementResult.reason?.message || announcementResult.reason}`);
  const eastmoneyNews = sortNewsNewestFirst([
    ...(articleResult.status === 'fulfilled' ? articleResult.value : []),
    ...(announcementResult.status === 'fulfilled' ? announcementResult.value : [])
  ]).filter((item, index, rows) => rows.findIndex(candidate => candidate.title === item.title) === index).slice(0, 8);
  if (eastmoneyNews.length) {
    const source = [...new Set(eastmoneyNews.map(item => item.source).filter(Boolean))].join(' + ');
    return writeTimedCache(stockNewsCache, cacheKey, { news: eastmoneyNews, errors, source, fetchedAt: new Date().toISOString(), stale: false });
  }
  errors.push('东方财富资讯与公司公告均为空');

  try {
    const rss = await getText(`https://www.bing.com/news/search?q=${encodeURIComponent(keyword)}&format=rss&setlang=zh-CN`, { 'User-Agent': 'Mozilla/5.0' });
    const news = parseRssItems(rss);
    if (news.length) return writeTimedCache(stockNewsCache, cacheKey, { news, errors, source: 'Bing新闻', fetchedAt: new Date().toISOString(), stale: false });
    errors.push('Bing新闻搜索为空');
  } catch (err) {
    errors.push(`Bing新闻失败：${err.message || err}`);
  }
  if (previous?.news?.length) return { ...previous, cached: true, stale: true, errors };
  return { news: [], errors, source: '', fetchedAt: new Date().toISOString(), stale: false };
}

async function runIndustryWorkflow(command) {
  const input = String(command || '').trim();
  if (!input) throw new Error('命令为空');
  const { terms, explicitCodes, industryKeys, subject, entities } = buildIndustryTerms(input);
  const allowFund = allowsFundResults(input);
  const errors = [];
  const candidates = new Map();
  const addCandidate = item => {
    if (!item?.code) return;
    const current = candidates.get(item.code);
    if (!current || (item.relevanceScore || item.score || 0) > (current.relevanceScore || current.score || 0)) {
      candidates.set(item.code, { ...current, ...item });
    }
  };

  explicitCodes.forEach(code => addCandidate({ code, name: code, sector: '命令指定代码', securityType: 'A股', source: '命令指定代码', relevanceScore: 200 }));
  entityFallbackForCommand(input).filter(item => item.relevanceScore >= 40).forEach(addCandidate);
  specificIndustryFallbackForCommand(input).forEach(addCandidate);

  const matchedBoards = await findBoardsForSubject(subject, terms, errors);
  for (const board of matchedBoards) {
    try {
      const boardStocks = await fetchBoardStocks(board);
      boardStocks.forEach(item => addCandidate({ ...item, relevanceScore: 80 + board.score }));
      appendLogLine({ type: 'info', message: '线上板块成分股完成', action: 'workflow_board_stocks', detail: { command: input, subject, board: board.name, boardCode: board.code, count: boardStocks.length } });
    } catch (err) {
      errors.push(`板块 ${board.name} 成分股获取失败：${err.message || err}`);
      appendLogLine({ type: 'error', message: '线上板块成分股失败', action: 'workflow_board_stocks_failed', detail: { command: input, subject, board: board.name, boardCode: board.code }, stack: err.stack || String(err) });
    }
  }

  const directoryMatches = await findDirectoryStocksForSubject(subject, terms, errors);
  directoryMatches.forEach(item => addCandidate({ ...item, relevanceScore: item.score }));
  appendLogLine({ type: 'info', message: 'A股目录行业匹配完成', action: 'workflow_directory_match', detail: { command: input, subject, count: directoryMatches.length } });

  const searchTerms = candidates.size >= 12 ? [subject] : terms;
  for (const term of searchTerms) {
    try {
      const response = await searchStocksInternal(term);
      errors.push(...response.errors.map(msg => `关键词 ${term}：${msg}`));
      response.results.forEach(item => {
        if (!isTradableCandidate(item, allowFund)) return;
        if (scoreSubjectText(subject, `${item.name} ${item.sector || ''}`, terms) < 16 && !fallbackForCommand(input).some(stock => stock.code === item.code)) return;
        addCandidate({ ...item, source: response.source, relevanceScore: scoreSubjectText(subject, `${item.name} ${item.sector || ''}`, terms) });
      });
      appendLogLine({ type: 'info', message: '行业查找关键词完成', action: 'workflow_keyword_done', detail: { command: input, keyword: term, source: response.source, count: response.results.length } });
    } catch (err) {
      errors.push(`关键词 ${term} 查找失败：${err.message || err}`);
      appendLogLine({ type: 'error', message: '行业查找关键词失败', action: 'workflow_keyword_failed', detail: { command: input, keyword: term }, stack: err.stack || String(err) });
    }
    await sleep(120);
  }

  const hasStrongBoardMatch = matchedBoards.some(board => board.score >= 50);
  if (candidates.size < 25 || !hasStrongBoardMatch) {
    const discovered = await discoverStocksFromIndustryNews(subject, terms, errors);
    discovered.forEach(addCandidate);
    appendLogLine({ type: discovered.length ? 'info' : 'warn', message: '公开产业资料股票交叉识别完成', action: 'workflow_news_discovery', detail: { command: input, subject, count: discovered.length } });
  }

  if (candidates.size < 12) {
    [...fallbackForCommand(input), ...entityFallbackForCommand(input).filter(item => item.relevanceScore >= 40), ...specificIndustryFallbackForCommand(input)].forEach(item => {
      addCandidate({ ...item, securityType: 'A股', source: '内置行业词库补充', relevanceScore: 25 });
    });
  }

  const specificRelations = new Map(specificIndustryFallbackForCommand(input).map(item => [item.code, item]));
  const eligible = uniqueStocks([...candidates.values()])
    .filter(item => isTradableCandidate(item, allowFund))
    .filter(item => allowFund || !/ST|退/.test(item.name))
    .filter(item => resultMatchesCommand(item, input, industryKeys))
    .map(item => specificRelations.has(item.code) ? {
      ...item,
      sector:specificRelations.get(item.code).sector,
      relationEvidence:specificRelations.get(item.code).relationEvidence
    } : item);
  const stocks = balanceIndustryCandidates(eligible, 80)
    .map(item => industryStockFromCandidate(item, input));
  appendLogLine({ type: stocks.length ? 'success' : 'error', message: '行业查找流程完成', action: 'workflow_complete', detail: { command: input, subject, boards: matchedBoards.map(b => b.name), keywords: terms, candidates: candidates.size, eligible: eligible.length, count: stocks.length, sectors: [...new Set(stocks.map(stock => stock.sector))].length, errors } });
  return { stocks, errors, terms, subject, entities, boards: matchedBoards, source: '通用行业查找脚本' };
}

ipcMain.handle('fetch-a-share-quotes', async (_event, codes) => {
  const uniqueCodes = [...new Set((codes || []).map(String).filter(code => /^\d{6}$/.test(code)))];
  if (!uniqueCodes.length) return { quotes: [], errors: [], warnings: [], requested: 0, updated: 0, cached: 0, failed: 0 };
  const quotes = [];
  const errors = [];
  const warnings = [];
  let liveCount = 0;
  let cachedCount = 0;
  const batches = [];
  for (let index = 0; index < uniqueCodes.length; index += 20) batches.push(uniqueCodes.slice(index, index + 20));
  const sourceResults = await settleWithConcurrency(batches, 3, async batch => {
    const eastmoneyTask = Promise.race([
      fetchQuoteRows(batch)
        .then(rows => ({ rows: rows.map(normalizeQuoteRow), error: '' }))
        .catch(err => ({ rows: [], error: err.message || String(err) })),
      sleep(1200).then(() => ({ rows: [], error: '请求超过 1.2 秒，已跳过资金数据补充' }))
    ]);
    const [tencentResult, eastmoneyResult] = await Promise.allSettled([fetchTencentQuotes(batch), eastmoneyTask]);
    return { batch, tencentResult, eastmoneyResult };
  });
  const liveQuotes = new Map();
  sourceResults.forEach((result, index) => {
    const batch = batches[index];
    if (result.status === 'rejected') {
      warnings.push(`批量行情失败 ${batch.join(',')}：${result.reason?.message || result.reason}`);
      return;
    }
    const { tencentResult, eastmoneyResult } = result.value;
    const tencentRows = tencentResult.status === 'fulfilled' ? tencentResult.value : [];
    const eastmoneyValue = eastmoneyResult.status === 'fulfilled' ? eastmoneyResult.value : { rows: [], error: eastmoneyResult.reason?.message || String(eastmoneyResult.reason) };
    if (tencentResult.status === 'rejected') warnings.push(`腾讯批量行情失败 ${batch.join(',')}：${tencentResult.reason?.message || tencentResult.reason}`);
    if (eastmoneyValue.error) warnings.push(`东方财富补充行情失败 ${batch.join(',')}：${eastmoneyValue.error}`);
    const tencentMap = new Map(tencentRows.map(row => [row.code, row]));
    const eastmoneyMap = new Map(eastmoneyValue.rows.map(row => [row.code, row]));
    batch.forEach(code => {
      const tencentQuote = tencentMap.get(code);
      const eastmoneyQuote = eastmoneyMap.get(code);
      if (tencentQuote) {
        liveQuotes.set(code, {
          ...tencentQuote,
          mainNetInflow: eastmoneyQuote?.tradeDate === tencentQuote.tradeDate ? eastmoneyQuote.mainNetInflow : null,
          mainNetPct: eastmoneyQuote?.tradeDate === tencentQuote.tradeDate ? eastmoneyQuote.mainNetPct : null,
          fundFlowDate:eastmoneyQuote?.fundFlowDate || '',
          fundFlowObservedAt:eastmoneyQuote?.fundFlowObservedAt || '',
          fundFlowSource:eastmoneyQuote?.fundFlowSource || '',
          fundFlowStatus:!eastmoneyQuote ? 'missing' : eastmoneyQuote.tradeDate !== tencentQuote.tradeDate ? 'stale' : 'observed',
          amplitude: tencentQuote.amplitude ?? eastmoneyQuote?.amplitude ?? null,
          turnoverRate: tencentQuote.turnoverRate ?? eastmoneyQuote?.turnoverRate ?? null,
          peRatio: tencentQuote.peRatio ?? eastmoneyQuote?.peRatio ?? null,
          snapshotVolumeRatio: tencentQuote.snapshotVolumeRatio ?? eastmoneyQuote?.snapshotVolumeRatio ?? null,
          pbRatio: tencentQuote.pbRatio ?? eastmoneyQuote?.pbRatio ?? null,
          upperLimit: tencentQuote.upperLimit ?? eastmoneyQuote?.upperLimit ?? null,
          lowerLimit: tencentQuote.lowerLimit ?? eastmoneyQuote?.lowerLimit ?? null,
          totalMarketCap: tencentQuote.totalMarketCap ?? eastmoneyQuote?.totalMarketCap ?? null,
          floatMarketCap: tencentQuote.floatMarketCap ?? eastmoneyQuote?.floatMarketCap ?? null,
          source: eastmoneyQuote ? '腾讯实时行情 + 东方财富资金' : '腾讯实时行情'
        });
      } else if (eastmoneyQuote?.price != null) {
        liveQuotes.set(code, { ...eastmoneyQuote, stale: false });
      }
    });
  });

  const missingCodes = uniqueCodes.filter(code => !liveQuotes.has(code));
  const fallbackResults = await settleWithConcurrency(missingCodes, 3, fetchSinaQuote);
  fallbackResults.forEach((result, index) => {
    const code = missingCodes[index];
    if (result.status === 'fulfilled' && result.value) {
      liveQuotes.set(code, result.value);
      warnings.push(`${code} 已改用新浪实时行情`);
    } else if (result.status === 'rejected') {
      warnings.push(`${code} 新浪行情失败：${result.reason?.message || result.reason}`);
    }
  });

  const policyBenchmarkHistories = getCachedPolicyBenchmarkHistories();
  const cachedIndices = marketOverviewCache?.value?.indices || [];
  uniqueCodes.forEach(code => {
    const quote = liveQuotes.get(code);
    const localBars = readLocalRecentHistoryBars(code, 36);
    if (quote?.price != null) {
      const enrichedQuote = {
        ...quote,
        abnormalMovement: detectStockAbnormalMovement(quote, {
          history: localBars,
          benchmarkHistories: policyBenchmarkHistories,
          indices: cachedIndices
        })
      };
      setQuoteCache(code, enrichedQuote);
      quotes.push(enrichedQuote);
      liveCount++;
      return;
    }
    const cached = quoteCache.get(code);
    if (cached) {
      const hasPolicy = cached.abnormalMovement?.policyOnly === true || cached.abnormalMovement?.schema === 'policy-risk-v1';
      const cachedWithAnomaly = hasPolicy ? cached : {
        ...cached,
        abnormalMovement: detectStockAbnormalMovement(cached, {
          history: localBars,
          benchmarkHistories: policyBenchmarkHistories,
          indices: cachedIndices
        })
      };
      quotes.push({ ...cachedWithAnomaly, stale: true, source: `${cached.source || '行情'}（缓存）` });
      cachedCount++;
    } else {
      errors.push(`${code} 所有实时行情源均未返回数据`);
    }
  });

  const result = {
    quotes,
    errors,
    warnings,
    requested: uniqueCodes.length,
    updated: liveCount,
    cached: cachedCount,
    failed: uniqueCodes.length - liveCount - cachedCount
  };
  appendLogLine({
    type: errors.length ? 'warn' : 'success',
    message: '行情刷新完成',
    action: 'quotes_refresh_complete',
    detail: { requested: result.requested, updated: result.updated, cached: result.cached, failed: result.failed, warnings, errors }
  });
  return result;
});

ipcMain.handle('search-a-share-stocks', async (_event, keyword) => {
  const response = await searchStocksInternal(keyword);
  appendLogLine({ type: response.results.length ? 'success' : 'warn', message: '单股搜索完成', detail: { keyword, source: response.source, count: response.results.length, errors: response.errors } });
  return response;
});

ipcMain.handle('run-industry-workflow', async (_event, command) => runIndustryWorkflow(command));

ipcMain.handle('review-intraday-watch', async (_event, rows) => {
  const {assess}=require('./lib/intraday-watch');
  const date=currentChinaDate();
  const candidates=rows.slice(0,12).filter(q=>{
    const age=Date.now()-Date.parse(q?.quoteObservedAt);
    return /^\d{6}$/.test(q?.code) && q.tradeDate===date && !q.stale && age>=0 && age<=120000;
  });
  if(!candidates.length) return [];
  const results=await settleWithConcurrency(candidates,3,async q=>assess(q,await detailMinutes(q.code)));
  const reviewed=results.map((r,i)=>r.status==='fulfilled'?r.value:assess(candidates[i]));
  const dir=path.join(dataRootPath(),'data','intraday-watch');
  const line=JSON.stringify({version:1,reviewedAt:new Date().toISOString(),rows:reviewed})+'\n';
  fs.promises.mkdir(dir,{recursive:true})
    .then(()=>fs.promises.appendFile(path.join(dir,date+'.jsonl'),line,'utf8'))
    .catch(err=>appendLogLine({type:'error',action:'watch_ledger_failed',message:err.message}));
  return reviewed;
});

ipcMain.handle('fetch-stock-news', async (_event, stock) => {
  const result = await fetchStockNews(stock || {});
  appendLogLine({ type: result.news.length ? 'success' : 'warn', message: '股票资讯查询完成', detail: { code: stock?.code, name: stock?.name, source: result.source, count: result.news.length, errors: result.errors } });
  return result;
});

ipcMain.handle('fetch-live-news', async (_event, request) => {
  const result = await fetchLiveNews(request || {});
  appendLogLine({ type: result.news.length ? 'success' : 'warn', message: '24小时实时新闻查询完成', detail: { source: result.source, count: result.news.length, errors: result.errors } });
  return result;
});

ipcMain.handle('fetch-stock-history', async (_event, stock) => {
  try {
    const result = await fetchStockHistory(stock || {});
    appendLogLine({ type: 'success', message: '近3个月历史行情分析完成', action: 'stock_history_analysis', detail: { code: stock?.code, name: stock?.name, source: result.source, count: result.history.length, summary: { tradeDate: result.analysis?.tradeDate, score: result.analysis?.score, verdict: result.analysis?.verdict, setupType: result.analysis?.tradePlan?.setupType }, errors: result.errors } });
    return result;
  } catch (err) {
    appendLogLine({ type: 'error', message: '近3个月历史行情分析失败', action: 'stock_history_analysis_failed', detail: { code: stock?.code, name: stock?.name }, stack: err.stack || String(err) });
    throw err;
  }
});

ipcMain.handle('fetch-stock-chart', async (_event, request) => {
  try {
    const result = await fetchStockChart(request || {});
    appendLogLine({ type: 'success', message: '个股走势数据获取完成', action: 'stock_chart_fetch', detail: { code: request?.code, period: result.period, count: result.rows.length, source: result.source } });
    return result;
  } catch (err) {
    appendLogLine({ type: 'error', message: '个股走势数据获取失败', action: 'stock_chart_fetch_failed', detail: { code: request?.code, period: request?.period }, stack: err.stack || String(err) });
    throw err;
  }
});

ipcMain.handle('fetch-stock-fund-flow', async (_event, request) => {
  try {
    const result = await fetchStockFundFlow(request || {});
    appendLogLine({ type: result.errors.length ? 'warn' : 'success', message: '个股资金汇总完成', action: 'stock_fund_flow', detail: { code: request?.code, source: result.source, tradeDate: result.tradeDate, mainInflow: result.mainInflow, mainOutflow: result.mainOutflow, mainNetInflow: result.mainNetInflow, mainNetPct: result.mainNetPct, estimated: result.estimated, errors: result.errors } });
    return result;
  } catch (err) {
    appendLogLine({ type: 'error', message: '个股资金汇总失败', action: 'stock_fund_flow_failed', detail: { code: request?.code }, stack: err.stack || String(err) });
    throw err;
  }
});

async function runFullMarketResearchJob(input = {}, onProgress = () => {}) {
  const root = path.join(dataRootPath(), 'data', 'full-market-jobs');
  const store = new ResearchJobStore(root);
  const historyStore = new StockHistoryStore(path.join(dataRootPath(), 'data', 'market-history'));
  const snapshot = await fetchTencentMarketSnapshot();
  const tradeDate = snapshot.quotes.map(row => row.tradeDate).filter(Boolean).sort().at(-1);
  if (!tradeDate) throw new Error('全市场行情没有可用交易日');
  const sourceObservedAt = latestQuoteObservedAt(snapshot.quotes);
  const observationPhase = resolveObservationPhase(tradeDate, Date.now(), {sourceObservedAt});
  const modelKey = crypto.createHash('sha256').update(RECOMMENDATION_MODEL_VERSION).digest('hex').slice(0, 8);
  const rawJobId = input.jobId || `full-${tradeDate}-${modelKey}`;
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(String(rawJobId))) throw new Error('研究任务ID格式无效');
  const jobId = String(rawJobId);
  let manifest = await store.status(jobId);
  if (!manifest || input.force) {
    manifest = await store.start({
      jobId,
      analysisId:input.analysisId || marketSnapshotId({tradeDate, observedAt:Date.now(), universe:snapshot.quotes.length,
        source:'full-market-research', contentSignature:marketQuoteContentSignature(snapshot.quotes)}),
      tradeDate,
      total:snapshot.quotes.length,
      modelVersion:RECOMMENDATION_MODEL_VERSION
    });
  } else if (manifest.state !== 'completed') {
    manifest = await store.resume(jobId);
  }
  const existing = await store.readResults(jobId);
  const completedCodes = new Set(existing.filter(item => item.factor).map(item => item.code));
  const priorityCodes = new Map((input.priorityCodes || []).filter(code => /^\d{6}$/.test(String(code)))
    .map((code, index) => [String(code), index]));
  const remaining = snapshot.quotes.filter(item => !completedCodes.has(item.code)).sort((left, right) => {
    const leftPriority = priorityCodes.has(left.code) ? priorityCodes.get(left.code) : Number.MAX_SAFE_INTEGER;
    const rightPriority = priorityCodes.has(right.code) ? priorityCodes.get(right.code) : Number.MAX_SAFE_INTEGER;
    return leftPriority - rightPriority || left.code.localeCompare(right.code);
  });
  onProgress({...manifest, stage:'history', message:`全市场历史任务：已完成 ${existing.length}/${snapshot.quotes.length}`});
  for (let offset = 0; offset < remaining.length; offset += 100) {
    const current = await store.status(jobId);
    if (current?.state === 'cancelled') return current;
    const batch = remaining.slice(offset, offset + 100);
    const settled = await settleWithConcurrency(batch, 6, async quote => {
      try {
        const stored = await historyStore.read(quote.code);
        const fullRefreshAge = Date.now() - Date.parse(stored?.fullFetchedAt || '');
        const fullRefresh = !stored?.bars?.length || !stored?.fullFetchedAt
          || !Number.isFinite(fullRefreshAge) || fullRefreshAge > 30 * 24 * 60 * 60 * 1000;
        let fetched = [];
        let historySource = stored?.source || '';
        let adjustment = stored?.adjustment || 'unknown';
        if (fullRefresh || stored?.lastDate !== tradeDate) {
          const days = fullRefresh ? 320 : 30;
          try {
            const selected = await selectHistorySource({count:days,tradeDate,
              primary:async()=>({rows:await fetchTencentHistory(quote.code,days),source:'腾讯前复权日线',adjustment:'qfq'}),
              secondary:async()=>({rows:await fetchSinaHistory(quote.code,days),source:'新浪不复权日线',adjustment:'none'})});
            fetched = selected.rows;
            historySource = selected.source; adjustment = selected.adjustment;
          } catch (error) {
            if (!stored?.bars?.length) throw error;
          }
        }
        let completedFullRefresh = fullRefresh && fetched.length > 0;
        if (!completedFullRefresh && fetched.length && stored?.bars?.length) {
          const old = new Map(stored.bars.map(row=>[row.date,row]));
          const basisChanged = stored.adjustment !== adjustment || fetched.some(row=>old.has(row.date)
            && Math.abs(row.close/old.get(row.date).close-1) > .001);
          if (basisChanged) {
            fetched = adjustment === 'none' ? await fetchSinaHistory(quote.code,320) : await fetchTencentHistory(quote.code,320);
            completedFullRefresh = true;
          }
        }
        const history = mergeQuoteIntoHistory(fetched.length ? fetched : stored?.bars || [], quote);
        const saved = await historyStore.merge(quote.code, history, {
          source:historySource || '本地增量历史',adjustment,volumeUnit:'手',
          tradeDate,
          fullRefresh:completedFullRefresh
        });
        const factor = buildFactorSnapshot([{code:quote.code, history:saved.bars}], {universeSize:1}).factors[0];
        if (!factor || factor.dataCoverage.bars < 60) throw new Error(`历史样本不足：${factor?.dataCoverage?.bars || 0}`);
        delete factor.history;
        factor.source = saved.source;
        return {code:quote.code, name:quote.name, tradeDate, factor,
          historyMode:completedFullRefresh ? 'full' : fetched.length ? 'incremental' : 'cached'};
      } catch (error) {
        return {code:quote.code, name:quote.name, tradeDate, error:error.message || String(error)};
      }
    });
    const rows = settled.map((result, index) => result.status === 'fulfilled' ? result.value
      : {code:batch[index].code, name:batch[index].name, tradeDate, error:result.reason?.message || String(result.reason)});
    manifest = await store.recordBatch(jobId, rows);
    onProgress({...manifest, stage:'history', message:`全市场历史任务：已完成 ${manifest.completed}/${manifest.total}`});
  }
  const records = await store.readResults(jobId);
  const successful = records.filter(item => item.factor);
  const factors = buildFactorSnapshot(successful, {
    analysisId:manifest.analysisId,
    tradeDate,
    universeSize:snapshot.quotes.length,
    complete:successful.length === snapshot.quotes.length
  });
  const candidates = factors.factors.map(factor => {
    const evaluations = evaluateStrategyRegistry(factor, {observationPhase});
    const decision = arbitrateStrategyResults(evaluations);
    return {code:factor.code, score:decision.score, status:decision.status, stage:decision.stage, horizon:decision.horizon,
      primaryStrategyId:decision.primaryStrategyId, rps20:factor.rps20, rps60:factor.rps60, rps120:factor.rps120, rps250:factor.rps250,
      ma30:factor.ma30, high20:factor.high20, previousHigh20:factor.previousHigh20, close:factor.close, volumeRatio:factor.volumeRatio};
  }).filter(item => ['strict', 'watch'].includes(item.status));
    const screening = {
    complete:factors.complete,
    partial:!factors.complete,
    tradeDate,
    generatedAt:new Date().toISOString(),
    modelVersion:RECOMMENDATION_MODEL_VERSION,
    analysisId:manifest.analysisId,
    universe:snapshot.quotes.length,
    historyCovered:successful.length,
    failures:records.length - successful.length,
    codes:candidates.map(item => item.code),
    candidates,
    structures:factors.factors.map(factor=>({code:factor.code,tradeDate,close:factor.close,ma20:factor.ma20,ma30:factor.ma30,
      source:factor.source,observedAt:new Date().toISOString()}))
  };
  await atomicWriteJson(cacheFilePath('full-market-screening'), {savedAt:Date.now(), data:screening});
  manifest = await store.complete(jobId);
  onProgress({...manifest, stage:'complete', message:`全市场任务完成：历史覆盖 ${successful.length}/${snapshot.quotes.length}`});
  return {...manifest, historyCovered:successful.length, failures:screening.failures};
}

let marketWorker = null;
let marketWorkerPending = null;
const marketProgressListeners = new Set();

function fetchMarketOverviewInWorker(request, onProgress = () => {}) {
  marketProgressListeners.add(onProgress);
  if (!marketWorkerPending) {
    marketWorkerPending = new Promise((resolve, reject) => {
      if (!marketWorker) {
        marketWorker = new Worker(__filename, { workerData: { isPackaged:app.isPackaged, dataRoot:dataRootPath(), marketAnalysis:true } });
        marketWorker.unref();
        const current = marketWorker;
        current.on('error', error => {
          if (marketWorker === current) marketWorker = null;
          appendLogLine({type:'error', action:'market_worker_error', message:'大盘分析线程异常', stack:error.stack || String(error)});
        });
        current.on('exit', code => {
          const unexpected = marketWorker === current;
          if (unexpected) marketWorker = null;
          if (unexpected && code !== 0) {
            const mem = process.memoryUsage();
            appendLogLine({type:'error', action:'market_worker_exit', message:'大盘分析线程退出', detail:{code, rssMB:Math.round(mem.rss/1048576), heapUsedMB:Math.round(mem.heapUsed/1048576)}});
          }
        });
      }
      const worker = marketWorker;
      let settled = false;
      const finish = (error, result, fatal = false) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        worker.off('message', onMessage);
        worker.off('error', onError);
        worker.off('exit', onExit);
        if (fatal) {
          if (marketWorker === worker) marketWorker = null;
          worker.terminate();
        }
        if (error) reject(error);
        else resolve(result);
      };
      const onError = error => finish(error, null, true);
      const onExit = code => finish(new Error(`大盘分析线程退出：${code}`), null, true);
      const timer = setTimeout(() => finish(new Error('大盘分析超时，请稍后重试'), null, true), 180000);
      const onMessage = message => {
        if (message.progress) {
          for (const listener of marketProgressListeners) listener(message.progress);
        } else if (message.error) finish(new Error(message.error));
        else if (message.result) {
          for (const quote of message.quotes || []) {
            const previous = quoteCache.get(quote.code);
            if (!previous || Date.parse(quote.fetchedAt) >= (Date.parse(previous.fetchedAt) || 0)) setQuoteCache(quote.code, quote);
          }
          marketOverviewCache = { savedAt:Date.now(), value:message.result };
          finish(null, message.result);
        }
      };
      worker.on('message', onMessage);
      worker.on('error', onError);
      worker.on('exit', onExit);
      worker.postMessage(request);
    }).finally(() => {
      marketWorkerPending = null;
      marketProgressListeners.clear();
    });
  }
  return marketWorkerPending;
}

if (!isMainThread && workerData?.marketAnalysis) {
  try { loadCachedChinaHolidays(dataRootPath()); } catch {}
  parentPort.on('message', async request => {
    const startedAt = Date.now() - 1000;
    try {
      try { loadCachedChinaHolidays(dataRootPath()); } catch {}
      const result = await fetchMarketOverview(Boolean(request.force), request.favoriteOutcomes,
        progress => parentPort.postMessage({ progress }));
      const freshQuotes = [...quoteCache.values()].filter(quote => (Date.parse(quote?.fetchedAt) || 0) >= startedAt);
      parentPort.postMessage({ result, quotes:freshQuotes });
    } catch (error) {
      parentPort.postMessage({ error:error.stack || error.message });
    }
  });
}

if (!isMainThread && workerData?.fullMarketResearch) {
  try { loadCachedChinaHolidays(dataRootPath()); } catch {}
  runFullMarketResearchJob(workerData.request || {}, progress => parentPort.postMessage({progress}))
    .then(result => parentPort.postMessage({result}))
    .catch(error => parentPort.postMessage({error:error.stack || error.message}));
}

if (!isMainThread && workerData?.publishedOutcomes) {
  try { loadCachedChinaHolidays(dataRootPath()); } catch {}
  localPublishedOutcomes(workerData.asOfDate)
    .then(result => parentPort.postMessage({result}))
    .catch(error => parentPort.postMessage({error:error.stack || error.message}));
}

let fullMarketWorker = null;
let fullMarketJobId = '';
let fullMarketStatus = null;

function startFullMarketResearch(request = {}, sender = null) {
  if (fullMarketWorker) return fullMarketStatus || {state:'running', jobId:fullMarketJobId};
  fullMarketStatus = {state:'starting', completed:0, total:0, message:'正在启动全市场历史任务'};
  const worker = new Worker(__filename, {workerData:{
    isPackaged:app.isPackaged,
    dataRoot:dataRootPath(),
    fullMarketResearch:true,
    request
  }});
  fullMarketWorker = worker;
  worker.on('message', message => {
    if (fullMarketWorker !== worker) return;
    if (message.progress) {
      fullMarketStatus = message.progress;
      fullMarketJobId = message.progress.jobId || fullMarketJobId;
      if (sender && !sender.isDestroyed()) sender.send('full-market-research-progress', fullMarketStatus);
    } else if (message.result) {
      fullMarketStatus = message.result;
      fullMarketJobId = message.result.jobId || fullMarketJobId;
      if (sender && !sender.isDestroyed()) sender.send('full-market-research-progress', fullMarketStatus);
      fullMarketWorker = null;
      worker.terminate();
    } else if (message.error) {
      fullMarketStatus = {...fullMarketStatus, state:'failed', error:message.error, message:'全市场历史任务失败'};
      appendLogLine({type:'error', action:'full_market_research_failed', message:'全市场历史任务失败', stack:message.error});
      if (sender && !sender.isDestroyed()) sender.send('full-market-research-progress', fullMarketStatus);
      fullMarketWorker = null;
      worker.terminate();
    }
  });
  worker.on('error', error => {
    if (fullMarketWorker !== worker) return;
    fullMarketStatus = {...fullMarketStatus, state:'failed', error:error.message, message:'全市场历史任务线程异常'};
    appendLogLine({type:'error', action:'full_market_worker_failed', message:'全市场历史任务线程异常', stack:error.stack || String(error)});
    if (sender && !sender.isDestroyed()) sender.send('full-market-research-progress', fullMarketStatus);
    fullMarketWorker = null;
  });
  worker.on('exit', code => {
    if (fullMarketWorker !== worker) return;
    fullMarketWorker = null;
    if (code !== 0 && !['completed','cancelled','failed'].includes(fullMarketStatus?.state)) {
      fullMarketStatus = {...fullMarketStatus, state:'failed', message:`全市场历史任务线程退出：${code}`};
      appendLogLine({type:'error', action:'full_market_worker_exit', message:'全市场历史任务线程异常退出', detail:{code}});
      if (sender && !sender.isDestroyed()) sender.send('full-market-research-progress', fullMarketStatus);
    }
  });
  return fullMarketStatus;
}

app.on('before-quit', () => {
  cyclePublisher?.kill();
  stopDailyReportScheduler();
  const mWorker = marketWorker;
  marketWorker = null;
  mWorker?.terminate();
  const worker = fullMarketWorker;
  fullMarketWorker = null;
  worker?.terminate();
});

async function commitMarketOverviewResult(result) {
  if (!result) return result;
  const completedAt = new Date().toISOString();
  result.requestId ||= crypto.randomUUID();
  result.inputCutoffAt ||= result.fetchedAt || completedAt;
  result.computedAt ||= completedAt;
  result.publishedAt ||= completedAt;
  result.quoteObservedAt ||= latestQuoteObservedAt([...quoteCache.values()].filter(quote => quote?.tradeDate === result.tradeDate)) || result.observationPhase?.observedAt || '';
  const quoteAgeMs = Number.isFinite(Date.parse(result.quoteObservedAt))
    ? Date.parse(completedAt) - Date.parse(result.quoteObservedAt) : null;
  if (['morning','afternoon'].includes(result.sessionPhase?.phase) && quoteAgeMs !== null && quoteAgeMs > 120000) {
    appendLogLine({type:'warn',action:'market_quote_stale',message:'盘中大盘行情超过120秒检查点时效',
      detail:{requestId:result.requestId,quoteObservedAt:result.quoteObservedAt,quoteAgeMs,elapsedMs:result.elapsedMs}});
  }
  if (!result._committedOnMain) {
    result._committedOnMain = true;
    try {
      await saveEntryPlanStates(result.planUpdates);
    } catch (err) {
      appendLogLine({type:'warn',action:'entry_plan_save_failed',message:'计划状态保存失败，已保留本次大盘分析结果',detail:{error:err.message || String(err)}});
    }
    result.experimentManifest = await saveExperimentManifest(result.experimentManifest);
    synchronizeSavedEntryPermissions(result);
    if (result.recommendationsComputed) appendRecommendationLedger(result);
  }
  return result;
}

let cyclePublisher = null;
let cycleAttempt = 0;
let cycleError = '';
let lastMinuteSweep = '';
let openingStudy=null;
let noticeStudy=null;
ipcMain.handle('read-notice-study',async (_event,prior)=>{
  const date=currentChinaDate();
  if(!/^\d{4}-\d{2}-\d{2}$/.test(prior) || nextTradingDay(prior)!==date) return null;
  const cutoff=Date.parse(date+'T09:25:00+08:00');
  const folder=path.join(dataRootPath(),'data','opening-study');
  const dir=path.join(dataRootPath(),'cache','cycle-updates',prior);
  const studyApi=require('./lib/overnight-study');
  async function enrich(record,stocks,snapshot){
    const bars=snapshot.bars || {};
    if(snapshot.index?.[0]===record.prior && +snapshot.index[4]>0)
      record.indexClose=+snapshot.index[4];
    const previous=(await fs.promises.readdir(folder)).filter(f=>/^\d{4}-\d\d-\d\d-notices\.jsonl$/.test(f) &&
      f.slice(0,10)<date).sort().slice(-5);
    const history=await Promise.all(previous.map(f=>studyApi.restore(folder,f.slice(0,10))));
    const archives=history.filter(Boolean);
    studyApi.gradeEvents(record,archives,stocks,bars);
    record.followUp=studyApi.followUp(archives,record,bars);
  }
  if(noticeStudy?.date!==date && Date.now()>=cutoff){
    const restored=await studyApi.restore(folder,date);
    if(restored?.prior===prior && restored.overnight.some(r=>!r.grade)){
      const [stocks,snapshot]=await Promise.all(['stocks-east','snapshot'].map(name=>
        fs.promises.readFile(path.join(dir,name+'.json'),'utf8').then(JSON.parse).catch(()=>({}))));
      await enrich(restored,stocks,snapshot);
    }
    noticeStudy=restored;
  }
  if(noticeStudy?.date===date && (Date.now()<cutoff ?
      Date.now()-Date.parse(noticeStudy.startedAt)<15*60000 :
      Date.parse(noticeStudy.startedAt)>=cutoff && (noticeStudy.received===noticeStudy.total ||
        Date.now()-Date.parse(noticeStudy.startedAt)<60000))) return noticeStudy;
  const [valuation,snapshot]=await Promise.all(['valuation','snapshot'].map(async name=>
    JSON.parse(await fs.promises.readFile(path.join(dir,name+'.json'),'utf8'))));
  const startedAt=new Date().toISOString();
  const page=async index=>{
    const params=new URLSearchParams({page_size:100,page_index:index,ann_type:'A',client_source:'web',
      begin_time:prior,end_time:date});
    const response=await getJsonWithRetry('https://np-anotice-stock.eastmoney.com/api/security/ann?'+params,0);
    if(!Array.isArray(response?.data?.list)) throw new Error('公告列表不可用');
    return response.data;
  };
  const first=await page(1);
  const pages=Math.ceil(first.total_hits/100);
  const rest=await settleWithConcurrency(Array.from({length:Math.max(0,Math.min(60,pages)-1)},(_,i)=>i+2),2,page);
  const notices=first.list.concat(rest.flatMap(r=>r.value?.list || []));
  const groups=require('./lib/intraday-watch').noticeGroups(notices,prior,valuation,snapshot.bars);
  const [stocks,sectors]=await Promise.all(['stocks-east','sectors-east'].map(name=>
    fs.promises.readFile(path.join(dir,name+'.json'),'utf8').then(JSON.parse).catch(()=>({}))));
  const news=readDiskCache('market-news')?.news || [];
  const leads=[],riskCodes=[];
  const overnight=require('./lib/overnight-study').overnight(notices,news,prior,valuation,snapshot.bars,
    stocks,sectors,new Date().toISOString(),leads,riskCodes);
  const record={date,prior,startedAt,observedAt:new Date().toISOString(),groups,
    overnight,leads,riskCodes,sectorMedians:require('./lib/overnight-study').sectorMedians(prior,valuation,snapshot.bars),
    received:new Set(notices.map(n=>n.art_code)).size,total:first.total_hits};
  await fs.promises.mkdir(folder,{recursive:true});
  await enrich(record,stocks,snapshot);
  await fs.promises.appendFile(path.join(folder,date+'-notices.jsonl'),JSON.stringify(record)+'\n','utf8');
  noticeStudy=record;
  return record;
});
ipcMain.handle('read-opening-study',async (_event,prior)=>{
  const today=currentChinaDate(), now=chinaClockParts(), t=now.hour*60+now.minute;
  if(!/^\d{4}-\d{2}-\d{2}$/.test(prior) || nextTradingDay(prior)!==today || t<565) return null;
  if(t>=900){
    if(openingStudy?.date===today) return openingStudy;
    const savedFile=path.join(dataRootPath(),'data','opening-study',today+'.jsonl');
    try{
      const raw=await fs.promises.readFile(savedFile,'utf8');
      const lines=raw.trim().split(/\r?\n/).filter(Boolean);
      for(let i=lines.length-1;i>=0;i--){
        try{
          const parsed=JSON.parse(lines[i]);
          if(parsed?.date===today){ openingStudy=parsed; return parsed; }
        }catch{}
      }
    }catch{}
    return null;
  }
  if(openingStudy?.date===today && (openingStudy.minute===t || openingStudy.minute>=580 ||
    (openingStudy.minute>=572 && openingStudy.rows.length && openingStudy.rows.every(row=>row.first)))) return openingStudy;
  const root=dataRootPath();
  const dir=path.join(root,'cache','cycle-updates',prior);
  const [valuation,snapshot]=await Promise.all(['valuation','snapshot'].map(async name=>
    JSON.parse(await fs.promises.readFile(path.join(dir,name+'.json'),'utf8'))));
  const {quotes}=await fetchTencentMarketSnapshot();
  const {openingPairs,firstMinute,openingContext,priorBreadth}=require('./lib/intraday-watch');
  const rows=openingPairs(quotes,prior,valuation,snapshot.bars);
  const observedAt=new Date().toISOString();
  const minute=chinaClockParts(observedAt).minute+60*chinaClockParts(observedAt).hour;
  if(minute>=572){
    const limits=new Map(quotes.map(q=>[q.code,q.upperLimit]));
    const [stocks,sectors]=await Promise.all(['stocks-east','sectors-east'].map(name=>
      fs.promises.readFile(path.join(dir,name+'.json'),'utf8').then(JSON.parse).catch(()=>({}))));
    await settleWithConcurrency(rows,2,async row=>{
      const symbol=marketPrefixOf(row.code)+row.code;
      const [minutes,days]=await Promise.all([detailMinutes(row.code),
        requestText('https://web.ifzq.gtimg.cn/appstock/app/day/query?code='+symbol,2500).then(JSON.parse).catch(()=>null)]);
      const history=days?.data?.[symbol]?.data;
      row.first=firstMinute(today,row,limits.get(row.code),minutes);
      row.context=openingContext(row,prior,stocks[row.code],Object.values(sectors).find(s=>s.f14===row.industry),
        Array.isArray(history)?history:[]);
    });
  }
  const last=openingStudy?.date===today?openingStudy:null;
  const breadth=last?.breadth ?? await priorBreadth(prior,date=>date===prior?valuation:
    fs.promises.readFile(path.join(path.dirname(dir),date,'valuation.json'),'utf8').then(JSON.parse).catch(()=>({})));
  const auctionCodes=minute<570?rows.map(r=>r.code):last?.auctionCodes || [];
  const record={date:today,prior,observedAt,reviewedAt:new Date().toISOString(),minute,rows,universe:quotes.length,breadth,auctionCodes};
  const folder=path.join(root,'data','opening-study');
  await fs.promises.mkdir(folder,{recursive:true});
  await fs.promises.appendFile(path.join(folder,today+'.jsonl'),JSON.stringify(record)+'\n','utf8');
  openingStudy=record;
  return record;
});
async function readMorningSnapshot(today){
  const shared=require('./lib/push-data-root').pushDataRoot();
  for(const root of new Set([shared,dataRootPath()])){
    const file=path.join(root,'cache','morning',today+'.json');
    const data=(await readJsonWithBackup(file)).value;
    if(data?.todayDate===today && nextTradingDay(data.prior)===today) return data;
  }
  return null;
}

ipcMain.handle('read-cycle-signals', async () => {
  const file = path.join(dataRootPath(),'cache','cycle-signals.json');
  const snapshot = await readJsonWithBackup(file);
  if (!snapshot.value && app.isPackaged) {
    snapshot.value = (await readJsonWithBackup(path.join(process.resourcesPath,'cycle-signals.json'))).value;
  }
  if (!app.isPackaged && dataRootPath()===__dirname && !cyclePublisher && Date.now()>=cycleAttempt) {
    const {dueSessions,refresh} = require('./lib/cycle-update');
    try {
      const dates = dueSessions(snapshot.value?.date || '2026-12-18');
      if (dates.length) {
        cycleError = '';
        cyclePublisher = refresh(dates,(err,out)=>{
          cyclePublisher = null;
          cycleAttempt = Date.now()+(err ? 15*60000 : 60000);
          cycleError = err ? '补库失败，保留原信号，15 分钟后重试' : '';
          appendLogLine({type:err?'error':'info',action:'cycle_publish',dates,message:err?.message || out});
        });
      }
    } catch(err) {
      cycleError = err.message;
      cycleAttempt = Date.now()+15*60000;
    }
  }
  const {date:today,hour,minute}=chinaClockParts();
  const live=isTradingDay(today)===true && hour*60+minute>=510 && hour<15;
  const t=hour*60+minute;
  const last=snapshot.value?.date;
  const tick=today+':'+t;
  if(last && nextTradingDay(last)===today && tick!==lastMinuteSweep &&
     ((t>=571 && t<=691) || (t>=781 && t<=901))){
    lastMinuteSweep=tick;
    const short=snapshot.value.sessions?.[last]?.['1'] || [];
    const opening=openingStudy?.date===today ? openingStudy.rows : [];
    const study=noticeStudy?.date===today?noticeStudy:null;
    const events=require('./lib/overnight-study').eventSweep(study,Date.now());
    const urgent=events.filter(r=>r.status==='待承接');
    const codes=[...new Set([...urgent,...short.slice(0,4),...opening,...events].map(row=>row.code))];
    void settleWithConcurrency(codes,2,async code=>{
      const data=await detailMinutes(code);
      const row=events.find(r=>r.code===code);
      if(!row || row.retest) return;
      if(!row.recovery && row.paired && row.amount>=3e8){
        const recovery=require('./lib/overnight-study').firstRecovery(code,row.prevClose,data,Date.now());
        if(recovery){
          await fs.promises.appendFile(path.join(dataRootPath(),'data','opening-study',today+'-recoveries.jsonl'),
            JSON.stringify({code,recovery})+'\n','utf8');
          row.recovery=recovery;
        }
      }
      const retest=require('./lib/overnight-study').retest(row,data,Date.now());
      if(retest){
        await fs.promises.appendFile(path.join(dataRootPath(),'data','opening-study',today+'-retests.jsonl'),
          JSON.stringify({code,retest})+'\n','utf8');
        row.retest=retest;
      }
      if(row.recovery || row.hit || row.status!=='待承接') return;
      const hit=require('./lib/overnight-study').confirm(study,row,data,Date.now());
      if(!hit) return;
      const file=path.join(dataRootPath(),'data','opening-study',today+'-event-hits.jsonl');
      await fs.promises.appendFile(file,JSON.stringify({...row,hit})+'\n','utf8');
      row.hit=hit;
    });
  }
  const morning=await readMorningSnapshot(today);
  return {morning:morning && {prior:morning.prior,byHorizon:morning.byHorizon,brief:morning.context.summary},
    sessions:snapshot.value?.sessions || {},coverage:snapshot.value?.coverage || {},
    diagnostics:snapshot.value?.diagnostics || {},models:snapshot.value?.models || {},
    today,live,updating:!!cyclePublisher,error:cycleError};
});

ipcMain.handle('fetch-market-overview', async (_event, input) => {
  const request = input && typeof input === 'object' ? input : { force: Boolean(input) };
  try {
    const result = await fetchMarketOverviewInWorker(request, progress => {
      if (_event?.sender && !_event.sender.isDestroyed()) _event.sender.send('market-overview-progress', progress);
    });
    await commitMarketOverviewResult(result);
    const {rejectedCandidates: _rejected, ...compactCoverage} = result.recommendationCoverage || {};
    appendLogLine({ type:'info', message:'大盘筛选诊断', action:'market_screening_diagnostics', detail:{ elapsedMs:result.elapsedMs, rejectedCount:_rejected?.length || 0, coverage:compactCoverage } });
    appendLogLine({ type: result.errors.length ? 'warn' : 'success', message: '大盘实时分析完成', action: 'market_overview', detail: { requestId:result.requestId,elapsedMs:result.elapsedMs,sessionPhase:result.sessionPhase,components:result.components,indices:result.indices.length,sectors:result.sectors.length,stableRecommendations:result.recommendations?.length || 0,momentumRecommendations:result.momentumRecommendations?.length || 0,rotationCandidates:result.recommendationCoverage?.rotationCandidates || 0,recommendationOutcomeSamples:result.recommendationCoverage?.outcomeFeedback?.sampleSize || 0,stockFundFlowDirect:result.recommendationCoverage?.fundFlowDirect || 0,stockFundFlowEstimated:result.recommendationCoverage?.fundFlowEstimated || 0,directSectorCapital:result.recommendationCoverage?.directSectorCapital || 0,news:result.newsContext?.items?.length || 0,turnover:result.turnover,limits:{date:result.limits?.date,upCount:result.limits?.upCount,downCount:result.limits?.downCount,auctionUpCount:result.limits?.auctionUpCount,auctionDownCount:result.limits?.auctionDownCount,coverage:result.limits?.dataCoverage},source:result.source,warnings:result.warnings || [],errors:result.errors } });
    return result;
  } catch (err) {
    appendLogLine({ type: 'error', message: '大盘实时分析失败', action: 'market_overview_failed', stack: err.stack || String(err) });
    throw err;
  }
});

ipcMain.handle('start-full-market-research', async (_event, request) => {
  appendLogLine({type:'info', action:'full_market_research_start', message:'启动或恢复全市场历史任务', detail:request || {}});
  return startFullMarketResearch(request || {}, _event?.sender);
});

ipcMain.handle('get-full-market-research-status', async () => fullMarketStatus || {state:'idle', completed:0, total:0});

ipcMain.handle('cancel-full-market-research', async () => {
  const worker = fullMarketWorker;
  fullMarketWorker = null;
  if (worker) await worker.terminate();
  if (fullMarketJobId) {
    const store = new ResearchJobStore(path.join(dataRootPath(), 'data', 'full-market-jobs'));
    try { fullMarketStatus = await store.cancel(fullMarketJobId); } catch {}
  }
  fullMarketStatus = {...(fullMarketStatus || {}), state:'cancelled', message:'全市场历史任务已取消，可稍后恢复'};
  appendLogLine({type:'warn', action:'full_market_research_cancel', message:'取消全市场历史任务', detail:{jobId:fullMarketJobId}});
  return fullMarketStatus;
});

let reportStoreInstance = null;
let dailyReportTimer = null;
let dailyReportRetryTimers = [];
let dailyReportRunning = null;
let dailyReportStopping = false;

function dailyReportRoot() {
  return path.join(dataRootPath(), 'data', 'reports');
}

function dailyReportStore() {
  if (!reportStoreInstance) reportStoreInstance = new DailyReportStore(dailyReportRoot());
  return reportStoreInstance;
}

function reportJobsFile() {
  return path.join(dailyReportRoot(), 'jobs.json');
}

function reportCutoffIso(tradeDate) {
  const time = Date.parse(`${tradeDate}T15:30:00+08:00`);
  return Number.isFinite(time) ? new Date(time).toISOString() : '';
}

function reportNewsBeforeCutoff(items, tradeDate) {
  const cutoff = Date.parse(reportCutoffIso(tradeDate));
  return (items || []).filter(item => {
    const published = Date.parse(item.publishedAt || '');
    const firstSeen = Date.parse(item.firstSeenAt || item.fetchedAt || '');
    return Number.isFinite(published) && published <= cutoff
      && Number.isFinite(firstSeen) && firstSeen <= cutoff;
  });
}

function broadcastDailyReportProgress(progress) {
  if (!isMainThread || !BrowserWindow?.getAllWindows) return;
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('daily-report-progress', progress);
  }
}

async function readUserStateValue() {
  return (await getUserStateStore().load()).value
    || {labels:[], removedFavoriteEvents:[], portfolio:[], simulatedTrades:[]};
}

function favoriteRowsFromState(state, closeByCode = new Map(), tradeDate = currentChinaDate(), marketOverview = null, {includeRemoved=false}={}) {
  const rows = [];
  const currentIndices = new Map((marketOverview?.indices || []).map(item => [String(item.code || ''),finiteNumber(item.price)]));
  const currentSectors = new Map((marketOverview?.sectors || []).map(item => [String(item.code || ''),finiteNumber(item.price)]));
  for (const label of state?.labels || []) {
    for (const stock of label?.stocks || []) {
      const addedAt = stock.favoriteAddedAt || '';
      if (tradeDate < currentChinaDate() && (!addedAt || chinaClockParts(addedAt).date > tradeDate)) continue;
      const close = closeByCode.get(String(stock.code));
      const snapshot = stock.favoriteEntrySnapshot || null;
      const benchmarkReturns = (snapshot?.benchmarkIndices || []).map(item => {
        const base = finiteNumber(item.price), current = currentIndices.get(String(item.code || ''));
        return base > 0 && current > 0 ? (current / base - 1) * 100 : null;
      }).filter(Number.isFinite);
      const marketReturnPct = benchmarkReturns.length ? roundMetric(average(benchmarkReturns)) : null;
      const industryBenchmark = snapshot?.industryBenchmark;
      const industryBase = finiteNumber(industryBenchmark?.price);
      const industryCurrent = currentSectors.get(String(industryBenchmark?.code || ''));
      const industryReturnPct = industryBase > 0 && industryCurrent > 0 ? roundMetric((industryCurrent / industryBase - 1) * 100) : null;
      rows.push({
        code:String(stock.code || ''),
        name:stock.name || close?.name || '',
        label:label.name || '',
        labelId:label.id || '',
        addedAt,
        referencePrice:finiteNumber(stock.favoriteBasePrice),
        currentPrice:finiteNumber(close?.price),
        currentChangePct:finiteNumber(close?.changePct ?? stock.changePct),
        favoriteEntrySnapshot:snapshot,
        originalPlan:snapshot?.plan || snapshot?.tradePlan || null,
        modelVersion:snapshot?.modelVersion || '',
        attribution:snapshot?.sourceType || '',
        favoriteEventId:snapshot?.favoriteEventId || '',
        planId:stock.planId || snapshot?.planId || snapshot?.plan?.planId || '',
        referenceAdjustment:snapshot?.adjustment || snapshot?.quote?.adjustment || '',
        marketReturnPct,
        industryReturnPct,
        entryPermission:stock.entryPermission || stock.planState?.entryPermission || 'unknown'
      });
    }
  }
  for (const removed of includeRemoved ? state?.removedFavoriteEvents || [] : []) {
    if (!removed.addedAt || chinaClockParts(removed.addedAt).date > tradeDate) continue;
    rows.push({code:String(removed.code || ''),name:removed.name || '',label:removed.label || '已删除收藏',labelId:removed.labelId || '',
      addedAt:removed.addedAt,referencePrice:finiteNumber(removed.referencePrice),currentPrice:null,currentChangePct:null,
      favoriteEntrySnapshot:null,originalPlan:null,modelVersion:removed.modelVersion || '',
      attribution:removed.sourceType || '',favoriteEventId:removed.favoriteEventId || '',planId:removed.planId || '',
      referenceAdjustment:removed.referenceAdjustment || '',marketReturnPct:null,industryReturnPct:null,
      entryPermission:'unknown',removedAt:removed.removedAt || ''});
  }
  return rows;
}

function reportLedgerFile(tradeDate, daily = true) {
  return daily
    ? path.join(dataRootPath(), 'data', 'recommendation-ledger', 'daily', `${tradeDate}.jsonl`)
    : path.join(dataRootPath(), 'data', 'recommendation-ledger', `${tradeDate.slice(0, 7)}.jsonl`);
}

async function reportLedgerEntries(tradeDate, {allowLegacyScan = false} = {}) {
  const dailyFile = reportLedgerFile(tradeDate);
  await (pendingLedgerWrites.get(dailyFile) || Promise.resolve()).catch(() => {});
  const daily = await readLedgerEntriesForDate(dailyFile, tradeDate);
  if (daily.entries.length || !allowLegacyScan) return {...daily, source:'每日推荐账本'};
  const legacy = await readLedgerEntriesOffThread(reportLedgerFile(tradeDate, false), tradeDate);
  if (legacy.entries.length && !fs.existsSync(dailyFile)) {
    await fs.promises.mkdir(path.dirname(dailyFile), {recursive:true});
    const temp = `${dailyFile}.${process.pid}.${crypto.randomUUID()}.tmp`;
    try {
      await fs.promises.writeFile(temp, `${legacy.entries.map(entry => JSON.stringify(entry)).join('\n')}\n`, 'utf8');
      if (!fs.existsSync(dailyFile)) await fs.promises.rename(temp, dailyFile).catch(() => {});
    } finally {
      await fs.promises.rm(temp, {force:true}).catch(() => {});
    }
  }
  return {...legacy, source:'历史月度推荐账本'};
}

async function storeReportEpisodeChunks(tradeDate, episodes) {
  const root = path.join(dataRootPath(), 'data', 'reports', tradeDate, 'outcome-details');
  const chunks = [];
  let lines = [], bytes = 0;
  const flush = async () => {
    if (!lines.length) return;
    const content = `${lines.join('\n')}\n`;
    const hash = crypto.createHash('sha256').update(content).digest('hex');
    const file = path.join(root, `${hash}.jsonl`);
    await fs.promises.mkdir(root,{recursive:true});
    if (!fs.existsSync(file)) {
      const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
      try {
        await fs.promises.writeFile(temporary,content,'utf8');
        await fs.promises.rename(temporary,file).catch(err => {
          if (!fs.existsSync(file)) throw err;
        });
      } finally {
        await fs.promises.rm(temporary, {force:true}).catch(() => {});
      }
    }
    chunks.push({file:`outcome-details/${hash}.jsonl`,sha256:hash,count:lines.length,bytes:Buffer.byteLength(content)});
    lines = []; bytes = 0;
  };
  for (const episode of episodes) {
    const line = JSON.stringify(episode);
    const size = Buffer.byteLength(line)+1;
    if (size > 2_000_000) throw new Error(`推荐评价明细单条超过2MB：${episode.episodeId || 'unknown'}`);
    if (bytes + size > 1_900_000) await flush();
    lines.push(line); bytes += size;
  }
  await flush();
  return chunks;
}

async function localPublishedOutcomes(asOfDate) {
  const startedAt = Date.now();
  const stageMs = {};
  const stage = name => {
    stageMs[name] = Date.now() - startedAt;
    if (!isMainThread && parentPort) parentPort.postMessage({phase:'progress',stage:name,elapsedMs:stageMs[name]});
  };
  const directory = path.join(dataRootPath(), 'data', 'recommendation-ledger', 'daily');
  const names = await fs.promises.readdir(directory).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error));
  const dates = names.filter(name => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name) && name.slice(0, 10) <= asOfDate)
    .sort().slice(-140).map(name => name.slice(0, 10));
  const entries = [], seenBatchIds = new Set(), ledgerFailedDates = [];
  let ledgerCacheHits = 0, duplicateBatches = 0;
  for (const date of dates) {
    try {
      const ledger = await readCachedPublishedLedger(reportLedgerFile(date),date,
        path.join(dataRootPath(),'data','recommendation-ledger','evaluation-cache'));
      if (ledger.cacheHit) ledgerCacheHits++;
      for (const batch of ledger.entries) {
        if (batch.batchId && seenBatchIds.has(batch.batchId)) { duplicateBatches++; continue; }
        if (batch.batchId) seenBatchIds.add(batch.batchId);
        entries.push(batch);
      }
    } catch (error) {
      ledgerFailedDates.push(date);
      appendLogLine({type:'warn',action:'published_ledger_date_failed',message:'推荐评价账本读取失败',
        detail:{date,asOfDate},stack:error.stack || String(error)});
    }
  }
  stage('ledgerRead');
  if (!isMainThread && parentPort) {
    const decisions = evaluatePublishedEpisodes(entries,new Map(),{asOfDate,horizons:[]});
    decisions.decisionFunnel.scope = '最近140个账本日期';
    parentPort.postMessage({phase:'ledger',decisionFunnel:decisions.decisionFunnel,
      ledgerDates:dates.length,ledgerCacheHits,ledgerFailedDates,duplicateBatches,
      ledgerErrors:ledgerFailedDates.length});
  }
  const stateLoaded=await readJsonWithBackup(path.join(dataRootPath(),'data','user-state.json'),null);
  const evidenceLoaded=await readJsonWithBackup(path.join(dataRootPath(),'data','user-favorite-evidence.json'),{});
  const favoriteState=stateLoaded.value ? hydrateUserState(stateLoaded.value,evidenceLoaded.value || {}).state : {labels:[]};
  const favoriteRows=favoriteRowsFromState(favoriteState,new Map(),asOfDate,null,{includeRemoved:true});
  stage('favoriteState');
  const codes = [...new Set([...entries.flatMap(batch => [...(batch.recommendations || []), ...(batch.momentumRecommendations || []),
    ...(batch.shortReboundCandidates || [])]
    .map(item => String(item.code || '')).filter(code => /^\d{6}$/.test(code))),
    ...favoriteRows.map(item=>String(item.code || '')).filter(code=>/^\d{6}$/.test(code))])];
  const store = new StockHistoryStore(path.join(dataRootPath(), 'data', 'market-history'));
  const histories = await settleWithConcurrency(codes, 12, code => store.read(code));
  const byCode = new Map(codes.map((code, index) => [code, histories[index].status === 'fulfilled' ? histories[index].value : null]));
  if (!isMainThread && parentPort) parentPort.postMessage({phase:'favorites',
    favoriteBatchPerformance:evaluateFavoriteBatchPerformance(favoriteRows,byCode,{asOfDate})});
  const historyRefresh = await refreshPublishedHistories(codes,byCode,store,asOfDate);
  stage('historyRefresh');
  const reportStore = dailyReportStore();
  const reportDates = (await reportStore.list()).filter(row => row.tradeDate <= asOfDate).slice(0, 140);
  const savedReports = await settleWithConcurrency(reportDates, 6, row => reportStore.loadCloseObservations(row.tradeDate));
  const {histories:observedHistories,added:savedCloseCount} = mergeSavedReportCloses(byCode,
    savedReports.filter(row => row.status === 'fulfilled').map(row => row.value?.report).filter(Boolean),{asOfDate});
  stage('savedReports');
  const favoriteBatchPerformance=evaluateFavoriteBatchPerformance(favoriteRows,observedHistories,{asOfDate});
  if (!isMainThread && parentPort) parentPort.postMessage({phase:'favorites',favoriteBatchPerformance});
  const evaluation = evaluatePublishedEpisodes(entries, observedHistories, {asOfDate});
  evaluation.duplicateBatches += duplicateBatches;
  evaluation.decisionFunnel.scope = '最近140个账本日期';
  stage('episodeEvaluation');
  const forwardValidation = assessForwardValidation(evaluation, {
    freezeDate:RECOMMENDATION_MODEL_VERSION.slice(0,10),modelVersion:RECOMMENDATION_MODEL_VERSION,asOfDate
  });
  const historyLatestDate = [...observedHistories.values()].map(value => value?.lastDate || '').sort().at(-1) || '';
  const manifest = (await readJsonWithBackup(experimentManifestFile(),null)).value;
  const themeManifest = (await readJsonWithBackup(path.join(dataRootPath(),
    'data','strategy-experiments','theme-20261010-shadow-v1.json'),null)).value;
  const qualityManifest = (await readJsonWithBackup(qualityExperimentManifestFile(),null)).value;
  let shadowReplay = null;
  if (manifest && manifest.freezeDate <= asOfDate) {
    try { shadowReplay = replayStrategyExperiments({...buildExperimentReplayInput(entries,observedHistories,{manifest,asOfDate}),themeManifest,qualityManifest}); }
    catch (error) { shadowReplay = {status:'failed',reason:error.message,shadowOnly:true,promotionAllowed:false}; }
  }
  const episodeChunks = await storeReportEpisodeChunks(asOfDate,evaluation.episodes);
  stage('detailStorage');
  const verifiedExecutionCount = evaluation.episodes.filter(row => row.execution?.verified === true).length;
  const shortReboundShadow = evaluation.shortReboundShadow
    ? {...evaluation.shortReboundShadow,episodes:undefined} : null;
  return {...evaluation,episodes:undefined,shortReboundShadow,episodeChunks,verifiedExecutionCount,forwardValidation,
    favoriteBatchPerformance,ledgerDates:dates.length,
    ledgerCacheHits,ledgerFailedDates,historyCovered:[...byCode.values()].filter(row=>row?.bars?.length).length,
    historyLatestDate,historyRefresh,savedCloseCount,shadowReplay,stageMs,ledgerErrors:ledgerFailedDates.length,
    dataStatus:ledgerFailedDates.length || historyRefresh.pending || historyRefresh.failed || historyRefresh.partial
      ? 'partial-history+saved-close-reports' : 'retrospective-updated-history+saved-close-reports'};
}

async function refreshPublishedHistories(codes,byCode,store,asOfDate) {
  const today = currentChinaDate();
  const needed = codes.filter(code=>{
    const history = byCode.get(code);
    return history?.adjustment !== 'none' || !history?.bars?.some(row=>row.date === asOfDate && row.isFinal === true
      && (asOfDate !== today || row.tradeRules?.verified === true));
  });
  const deadline = Date.now()+90000;
  const results = await settleWithConcurrency(needed,8,async code=>{
    if (Date.now() > deadline) return {code,status:'pending',reason:'本轮更新预算到期，下一次从缺失项续取'};
    try {
      const bars = (await fetchSinaHistory(code,320)).filter(row=>row.date <= asOfDate);
      if (!bars.length) throw new Error('公开源没有返回截至日期前的日线');
      const latest = bars.at(-1);
      let quote = null;
      if (latest.date === today && latest.date === asOfDate) quote = (await fetchTencentQuotes([code]))[0];
      const old = byCode.get(code);
      const previousBars = new Map((old?.adjustment === 'none' ? old.bars || [] : []).map(row=>[row.date,row]));
      const rows = bars.map(row=>{
        const prior = previousBars.get(row.date);
        const compatible = prior?.tradeRules?.verified && ['open','high','low','close'].every(key=>Math.abs(prior[key]-row[key]) <= .011);
        const evidence = finalQuoteTradingEvidence(row,quote,asOfDate);
        return {...row,...(compatible ? {tradeRules:prior.tradeRules,upperLimit:prior.upperLimit,lowerLimit:prior.lowerLimit,
          suspended:prior.suspended,observedAt:prior.observedAt} : {}),...evidence,
        source:'新浪不复权日线',adjustment:'none',volumeUnit:'手',
        isFinal:row.date < today || row.date === asOfDate && quote?.tradeDate === row.date
          && Date.parse(quote.quoteObservedAt) >= Date.parse(`${row.date}T15:00:00+08:00`)
          && Math.abs(row.close-quote.price) <= .011};
      });
      const saved = await store.merge(code,rows,{source:'新浪不复权日线',adjustment:'none',tradeDate:asOfDate,fullRefresh:true});
      byCode.set(code,saved);
      return {code,status:rows.some(row=>row.date === asOfDate && row.isFinal) ? 'updated' : 'partial',lastDate:saved.lastDate};
    } catch (error) {
      appendLogLine({type:'warn',action:'published_history_update_failed',message:'推荐评价日线补取失败',detail:{code,asOfDate},stack:error.stack || String(error)});
      return {code,status:'failed',reason:error.message || String(error)};
    }
  });
  const rows = results.map((row,index)=>row.status === 'fulfilled' ? row.value : {code:needed[index],status:'failed',reason:String(row.reason)});
  return {requested:needed.length,updated:rows.filter(row=>row.status === 'updated').length,
    partial:rows.filter(row=>row.status === 'partial').length,failed:rows.filter(row=>row.status === 'failed').length,
    pending:rows.filter(row=>row.status === 'pending').length,details:rows.filter(row=>row.status !== 'updated')};
}

function finalQuoteTradingEvidence(bar,quote,tradeDate) {
  if (!quote?.source || quote.stale || quote.tradeDate !== tradeDate || bar.date !== tradeDate
    || !(finiteNumber(quote.price) > 0) || !['open','high','low','close'].every(key=>finiteNumber(bar[key]) > 0)
    || !(quote.upperLimit > quote.lowerLimit && quote.lowerLimit > 0) || !(bar.volume > 0)
    || Date.parse(quote.quoteObservedAt || '') < Date.parse(`${tradeDate}T15:00:00+08:00`)
    || !Number.isFinite(Date.parse(quote.quoteObservedAt || '')) || Date.parse(quote.quoteObservedAt) > Date.now()
    || Math.abs(bar.close-quote.price) > .011 || bar.low < quote.lowerLimit || bar.high > quote.upperLimit) return {};
  return {upperLimit:quote.upperLimit,lowerLimit:quote.lowerLimit,suspended:false,observedAt:quote.quoteObservedAt,
    tradeRules:{verified:true,tradeDate,source:quote.source,tPlusOne:true,observedAt:quote.quoteObservedAt}};
}

function publishedOutcomesOffThread(asOfDate, fallbackFunnel = null) {
  if (!isMainThread) return localPublishedOutcomes(asOfDate);
  return new Promise((resolve,reject) => {
    const worker = new Worker(__filename,{workerData:{isPackaged:app.isPackaged,dataRoot:dataRootPath(),publishedOutcomes:true,asOfDate}});
    worker.unref();
    let settled = false;
    let partial = fallbackFunnel ? {decisionFunnel:fallbackFunnel,scope:'report-date-only',ledgerDates:1} : null;
    const stageMs = {};
    const finish = (error,result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate();
      if (error) reject(error);
      else resolve(result);
    };
    const partialFailure = error => partial ? {
      ...partial,sourceType:'published-ledger',dataStatus:'partial',performanceStatus:'unknown',
      reason:error.message || String(error)
    } : null;
    const timer = setTimeout(() => {
      const error = new Error('推荐评价超时；决策漏斗已保留');
      finish(partial ? null : error,partialFailure(error));
    },180000);
    worker.on('message',message => {
      if (message.phase === 'favorites') {
        partial={...(partial || {}),favoriteBatchPerformance:message.favoriteBatchPerformance};
        return;
      }
      if (message.phase === 'progress') {
        stageMs[message.stage] = message.elapsedMs;
        return;
      }
      if (message.phase === 'ledger') { partial = {decisionFunnel:message.decisionFunnel,
        scope:'last-100-ledger-dates',ledgerDates:message.ledgerDates,
        ledgerCacheHits:message.ledgerCacheHits,ledgerFailedDates:message.ledgerFailedDates,
        ledgerErrors:message.ledgerErrors,duplicateBatches:message.duplicateBatches,stageMs}; return; }
      const error = message.error ? new Error(message.error) : null;
      finish(error && !partial ? error : null,error ? partialFailure(error) : message.result);
    });
    worker.once('error',error => finish(partial ? null : error,partialFailure(error)));
    worker.once('exit',code => { if (!settled && code !== 0) {
      const error = new Error(`推荐评价线程退出：${code}`);
      finish(partial ? null : error,partialFailure(error));
    }});
  });
}

function latestLedgerEntry(entries = []) {
  return [...entries].sort((a, b) => Date.parse(b.publishedAt || b.computedAt || b.generatedAt || 0)
    - Date.parse(a.publishedAt || a.computedAt || a.generatedAt || 0))[0] || null;
}

function reportBatches(entries, tradeDate) {
  const targets = [['10:00','10:00'], ['11:30','11:30'], ['14:30','14:30']];
  return targets.map(([label, time]) => ({label,
    ...selectPublishedBatchStatus(entries, `${tradeDate}T${time}:00+08:00`)}));
}

function reportPublishedStocks(entries = [], include = () => true) {
  const stable = new Map(), momentum = new Map(), triggered = new Map();
  const batches = [...entries].filter(batch => Number.isFinite(Date.parse(batch?.publishedAt)))
    .sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt));
  const add = (target, item, batch) => {
    if (!include(item, batch)) return;
    const code = String(item?.code || '').slice(-6);
    if (code && !target.has(code)) target.set(code,{item,batch});
  };
  for (const batch of batches) {
    for (const item of batch.recommendations || []) {
      add(stable,item,batch);
      if (item.entryPermission === 'allowed' && item.triggeredAt) add(triggered,item,batch);
    }
    for (const item of batch.momentumRecommendations || []) {
      add(momentum,item,batch);
      if (item.entryPermission === 'allowed' && item.triggeredAt) add(triggered,item,batch);
    }
  }
  return {stable:[...stable.values()],momentum:[...momentum.values()],triggered:[...triggered.values()]};
}

function normalizeLedgerStock(item, batch, checkpoint = '') {
  const keys = ['code','name','industry','track','holdingPeriod','price','changePct','primaryRole',
    'entryPermission','planId','planRevision','signalId','planState','plan','tradePlan','triggeredAt',
    'triggerEvent','invalidated','terminal','expiresAt','entryExpiryDate','maxEntryPrice',
    'earliestBuyDate','earliestSellDate','buyCondition','invalidation','dataPrerequisites',
    'recommendationTier','shadowExperiments','themeRegimes','businessRelation','businessRelationEvidence'];
  return {
    ...Object.fromEntries(keys.filter(key => item[key] !== undefined).map(key => [key,item[key]])),
    triggerEvent:item.triggerEvent || item.decisionEvent,
    changePct:item.changePct ?? item.quote?.changePct,
    quoteObservedAt:item.quote?.observedAt || batch.quoteObservedAt || '',
    publishedAt:batch.publishedAt || '',
    checkpoint,
    primaryRole:item.primaryRole,
    entryPermission:item.entryPermission
  };
}

function compactReportMarketPath(pathValue) {
  if (!pathValue) return null;
  const compact = row => row ? ({snapshotId:row.snapshotId,tradeDate:row.tradeDate,
    quoteObservedAt:row.quoteObservedAt,fetchedAt:row.fetchedAt,source:row.source,
    breadth:row.breadth,turnover:row.turnover,
    marketRegime:row.marketRegime?.label || row.marketRegime?.state || (typeof row.marketRegime === 'string' ? row.marketRegime : ''),
    indices:(row.indices || []).map(index => ({code:index.code,changePct:index.changePct})),
    limits:row.limits ? {upCount:row.limits.upCount,downCount:row.limits.downCount,scope:row.limits.scope} : null}) : null;
  return {snapshots:(pathValue.snapshots || []).map(compact),
    anchors:Object.fromEntries(Object.entries(pathValue.anchors || {}).map(([key,row]) => [key,compact(row)])),
    peakBreadth:compact(pathValue.peakBreadth),
    continuousPeakBreadth:compact(pathValue.continuousPeakBreadth)};
}

function compactReportSectors(rows) {
  return (rows || []).map(row => ({name:row.name,code:row.code,boardType:row.boardType,
    changePct:row.changePct,rotationScore:row.rotationScore,upRatio:row.upRatio,
    capitalEstimated:row.capitalEstimated,rotationState:row.rotationState,rotationPhase:row.rotationPhase?.phase || (typeof row.rotationPhase === 'string' ? row.rotationPhase : ''),
    mainNetInflow:row.mainNetInflow,mainNet3:row.mainNet3,mainNet5:row.mainNet5,
    capitalSource:row.capitalSource,capitalTradeDate:row.capitalTradeDate,
    capitalObservedAt:row.capitalObservedAt,capitalStale:row.capitalStale,
    memberSignature:row.memberSignature,memberCount:row.memberCount || row.memberCodes?.length || null,
    participation:row.participation ? {coverage:row.participation.coverage,divergent:row.participation.divergent} : null,
    shadowRotation:row.shadowRotation,rotationIntraday:row.rotationIntraday,
    themeRegime:row.themeRegime ? {themeId:row.themeRegime.themeId,name:row.themeRegime.name,
      boardType:row.themeRegime.boardType,tradeDate:row.themeRegime.tradeDate,
      phase:row.themeRegime.phase,state:row.themeRegime.state,
      capital:row.themeRegime.capital,capacityTrack:row.themeRegime.capacityTrack,
      ladderTrack:row.themeRegime.ladderTrack,unknownReasons:row.themeRegime.unknownReasons,
      episodeId:row.themeRegime.episodeId,memberRevision:row.themeRegime.memberRevision,
      runTradingDays:row.themeRegime.runTradingDays,observedDays:row.themeRegime.observedDays,
      consecutiveVerifiedDays:row.themeRegime.consecutiveVerifiedDays,
      memberRevisionChanged:row.themeRegime.memberRevisionChanged,
      catalystEvidence:row.themeRegime.catalystEvidence,catalystStatus:row.themeRegime.catalystStatus,
      missingDates:row.themeRegime.missingDates,
      transition:row.themeRegime.transition} : null}));
}

function compactMarketOverviewForCache(result) {
  const compactSector = row => ({...compactReportSectors([row])[0],
    memberCodes:row.memberCodes || [],count:row.count,leader:row.leader,
    moduleLeaders:row.moduleLeaders || null,
    memberCapital:row.memberCapital || null,
    mainNetPct:row.mainNetPct,mainNetPct3:row.mainNetPct3,mainNetPct5:row.mainNetPct5,
    mainNetPct10:row.mainNetPct10,mainNet10:row.mainNet10,
    capitalFetchedAt:row.capitalFetchedAt,windowContract:row.windowContract,
    participation:row.participation,exTop3UpRatio:row.exTop3UpRatio,
    exTop3Count:row.exTop3Count,structureCoverage:row.structureCoverage,
    ma20AboveRatio:row.ma20AboveRatio,ma30AboveRatio:row.ma30AboveRatio,
    rotationTransition:row.rotationTransition,rotationResearch:row.rotationResearch});
  const {sectors,weakSectors,fundSectors,planTrackingCandidates,marketPath,...rest} = result;
  return {...rest,marketPath:compactReportMarketPath(marketPath),sectors:(sectors || []).map(compactSector),
    weakSectors:(weakSectors || []).map(compactSector),
    fundSectors:(fundSectors || []).map(compactSector)};
}

async function reportClosingQuotes(codes, tradeDate) {
  const unique = [...new Set(codes.filter(code => /^\d{6}$/.test(String(code))))];
  const current = currentChinaDate();
  const closeTime = Date.parse(`${tradeDate}T15:00:00+08:00`);
  if (tradeDate === current) {
    const finalized = quote => quote?.tradeDate === tradeDate && Date.parse(quote.quoteObservedAt || '') >= closeTime
      && finiteNumber(quote.price) > 0 && finiteNumber(quote.prevClose) > 0;
    const byCode = new Map(unique.map(code => quoteCache.get(code)).filter(finalized).map(quote => [quote.code, {
      ...quote, changePct:Number(((quote.price / quote.prevClose - 1) * 100).toFixed(2)),
      isFinal:true, finalizationEvidence:'腾讯行情源时间不早于收盘时间'
    }]));
    const missing = unique.filter(code => !byCode.has(code));
    for (let index = 0; index < missing.length; index += 60) {
      try {
        const quotes = await fetchTencentQuotes(missing.slice(index, index + 60));
        for (const quote of quotes) if (finalized(quote)) byCode.set(quote.code, {
          ...quote, changePct:Number(((quote.price / quote.prevClose - 1) * 100).toFixed(2)),
          isFinal:true, finalizationEvidence:'腾讯行情源时间不早于收盘时间'
        });
      } catch (error) {
        appendLogLine({type:'warn', action:'daily_report_quote_failed', message:'收盘报告部分行情获取失败', detail:{tradeDate, batch:index / 60 + 1}, stack:error.stack || String(error)});
      }
    }
    return [...byCode.values()];
  }
  const store = new StockHistoryStore(path.join(dataRootPath(), 'data', 'market-history'));
  const results = await settleWithConcurrency(unique, 6, async code => {
    const history = await store.read(code);
    const bar = history?.bars?.find(item => item.date === tradeDate);
    if (bar?.isFinal === true && finiteNumber(bar.close) > 0 && finiteNumber(bar.changePct) !== null) {
      return {code, name:history.name || '', price:bar.close, changePct:bar.changePct, tradeDate,
        isFinal:true, source:history.source || '本地已确认历史日线', finalizationEvidence:'本地日线已核验'};
    }
    try {
      const bars = (await fetchSinaHistory(code, 80)).sort((a, b) => a.date.localeCompare(b.date));
      const index = bars.findIndex(item => item.date === tradeDate);
      const previous = bars[index - 1], close = bars[index];
      if (index < 1 || !(finiteNumber(previous?.close) > 0) || !(finiteNumber(close?.close) > 0)) return null;
      return {code, name:history?.name || '', price:close.close,
        changePct:Number(((close.close / previous.close - 1) * 100).toFixed(2)),
        tradeDate, isFinal:true, source:'新浪已结束交易日日线', finalizationEvidence:'交易日后的日线与同源前收盘价'};
    } catch (error) {
      appendLogLine({type:'warn', action:'daily_report_historical_quote_failed', message:'历史收盘行情待核验',
        detail:{code,tradeDate}, stack:error.stack || String(error)});
      return null;
    }
  });
  return results.filter(result => result.status === 'fulfilled' && result.value).map(result => result.value);
}

async function buildDailyReportInput(tradeDate, {force = false, manual = false} = {}) {
  if (!validDate(tradeDate) || isTradingDay(tradeDate) !== true) throw new Error('请选择已确认的A股交易日');
  const today = currentChinaDate();
  if (tradeDate > today) throw new Error('未来交易日不能生成收盘报告');
  const state = await readUserStateValue();
  let overview = null;
  if (tradeDate === today) {
    try {
      const reportFavoriteOutcomes = (state.labels || []).flatMap(label => (label.stocks || []).map(stock => ({
        code:stock.code, label:label.name, favoriteBasePrice:stock.favoriteBasePrice, favoriteAddedAt:stock.favoriteAddedAt,
        signal:stock.marketSignal || stock.type, signalScore:stock.signalScore, technicalScore:stock.technicalScore,
        holdingPeriod:stock.holdingPeriod, industry:stock.industry || stock.sector, outcomeOrigin:'favorite'
      })));
      overview = await fetchMarketOverviewInWorker({force, favoriteOutcomes:reportFavoriteOutcomes});
      await commitMarketOverviewResult(overview);
    } catch (error) {
      overview = readDiskCache('market-overview', 7 * 86400000);
      if (overview?.tradeDate !== tradeDate) overview = null;
    }
  }
  const ledger = await reportLedgerEntries(tradeDate, {allowLegacyScan:manual});
  const checkpoints = reportBatches(ledger.entries, tradeDate);
  const publishedCandidate = item => !item.lifecycleOnly && !item.fullMarketFactor?.scope && item.recommendationTier !== '历史待筛';
  const published = reportPublishedStocks(ledger.entries, publishedCandidate);
  const latest = latestLedgerEntry(ledger.entries);
  const savedMarket = readDiskCache('market-rotation-history',90*864e5)?.find(row=>row.tradeDate === tradeDate);
  const fallback = !published.stable.length && !published.momentum.length && latest?.publishedAt && latest.tradeDate === tradeDate
    ? reportPublishedStocks([latest], publishedCandidate) : published;
  const stable = fallback.stable.filter(({item}) => publishedCandidate(item))
    .map(({item,batch}) => normalizeLedgerStock(item,batch,''));
  const momentum = fallback.momentum.filter(({item}) => publishedCandidate(item))
    .map(({item,batch}) => normalizeLedgerStock(item,batch,''));
  const triggered = fallback.triggered.filter(({item}) => publishedCandidate(item))
    .map(({item,batch}) => normalizeLedgerStock(item,batch,'入场许可触发'));
  const priorReports = (await dailyReportStore().list()).filter(item => item.tradeDate < tradeDate).slice(0, 5);
  const followUpByCode = new Map();
  for (const prior of priorReports) {
    const saved = (await dailyReportStore().load(prior.tradeDate))?.report;
    for (const item of saved?.recommendations?.all || []) {
      if (!publishedCandidate(item) || !item.publishedAt || followUpByCode.has(item.code)) continue;
      followUpByCode.set(item.code,{...item,originalTradeDate:prior.tradeDate});
      if (followUpByCode.size >= 50) break;
    }
    if (followUpByCode.size >= 50) break;
  }
  const followUp = [...followUpByCode.values()];
  const recommendationCodes = [...stable, ...momentum, ...triggered, ...followUp].map(item => String(item.code || ''));
  const favoriteCodes = (state.labels || []).flatMap(label => (label.stocks || []).map(item => String(item.code || '')));
  const researchAccount = (await loadResearchAccount()).value;
  const holdingCodes = [...(state.portfolio || []), ...(researchAccount?.positions || [])].map(item => String(item.code || ''));
  const closingQuotes = await reportClosingQuotes([...recommendationCodes, ...favoriteCodes, ...holdingCodes], tradeDate);
  const closeByCode = new Map(closingQuotes.map(row => [String(row.code), row]));
  const warnings = [];
  for (const checkpoint of checkpoints) if (checkpoint.status !== 'covered')
    warnings.push(`${checkpoint.label}检查点${checkpoint.status === 'stale' ? '行情过期' : '缺失'}：${checkpoint.reason}`);
  if (!stable.length && !momentum.length) warnings.push('当日没有可核验的已发布推荐；未把请求开始时间当作发布时间');
  if (ledger.invalidLines) warnings.push(`推荐账本有 ${ledger.invalidLines} 行损坏，已跳过`);
  if (ledger.incompleteTail) warnings.push('推荐账本尾行未写完，等待下次恢复');
  if (!overview && tradeDate === today) warnings.push('当日大盘快照不可用，报告按已保存记录生成');
  if (tradeDate < today) warnings.push('历史补报只使用已保存推荐、历史日线和当前仍可核验的收藏事件，不重建盘中消息或资金');
  const marketObservedAt = overview?.quoteObservedAt || savedMarket?.quoteObservedAt || '';
  const marketTimingNote = Number.isFinite(Date.parse(marketObservedAt))
    && Date.parse(marketObservedAt) > Date.parse(reportCutoffIso(tradeDate))
    ? `大盘快照行情时点 ${marketObservedAt} 晚于15:30报告决策截止，仅用于盘后复盘，不回填此前发布决策。` : '';
  const overviewComputedAt = Date.parse(overview?.computedAt || overview?.fetchedAt || '');
  const decisionSummaryAllowed = Number.isFinite(overviewComputedAt)
    && overviewComputedAt <= Date.parse(reportCutoffIso(tradeDate));
  const market = overview ? {
    breadth:overview.breadth || {}, turnover:overview.turnover, indices:overview.indices || [], limits:overview.limits || {},
    snapshotObservedAt:overview.quoteObservedAt || overview.fetchedAt || '',
    snapshotFetchedAt:overview.fetchedAt || '',
    regime:overview.marketRegime || null, overseas:overview.overseas || null,sessionPhase:overview.sessionPhase || null,
    themeFirstBoard:overview.themeFirstBoard || null,
    components:overview.components || {},
    path:compactReportMarketPath(overview.marketPath),
    planFunnel:overview.recommendationCoverage?.planFunnel || null,
    warnings:[...(overview.warnings || []), ...(overview.errors || []), ...warnings]
  } : {
    breadth:savedMarket?.breadth || (latest?.coverage?.marketRegime ? {
      up:latest.coverage.marketRegime.up, down:latest.coverage.marketRegime.down, flat:latest.coverage.marketRegime.flat
    } : {}),
    turnover:savedMarket?.turnover ?? latest?.coverage?.marketRegime?.turnover ?? null,
    snapshotObservedAt:savedMarket?.quoteObservedAt || latest?.quoteObservedAt || '',
    snapshotFetchedAt:savedMarket?.fetchedAt || '',
    indices:savedMarket?.indices || [],limits:savedMarket?.limits || {},sessionPhase:savedMarket?.sessionPhase || null,
    components:savedMarket?.components || {},
    path:savedMarket ? compactReportMarketPath(savedMarket) : null,
    regime:latest?.coverage?.marketRegime || null,
    themeFirstBoard:savedMarket?.themeFirstBoard || null,
    warnings
  };
  const reportDateFunnel = evaluatePublishedEpisodes(ledger.entries,new Map(),
    {asOfDate:tradeDate,horizons:[]}).decisionFunnel;
  const publishedOutcomes = await publishedOutcomesOffThread(tradeDate,reportDateFunnel).catch(error => {
    appendLogLine({type:'warn',action:'published_outcomes_failed',message:'推荐评价失败，保留当日决策漏斗',
      detail:{tradeDate,batches:ledger.entries.length},stack:error.stack || String(error)});
    try {
      const decisions = evaluatePublishedEpisodes(ledger.entries,new Map(),{asOfDate:tradeDate,horizons:[]});
      return {sourceType:'published-ledger',dataStatus:'partial',scope:'report-date-only',reason:error.message || String(error),
        decisionFunnel:decisions.decisionFunnel,performanceStatus:'unknown'};
    } catch (fallbackError) {
      return {sourceType:'published-ledger',dataStatus:'failed',reason:`${error.message}; 决策漏斗回退失败：${fallbackError.message}`};
    }
  });
  appendLogLine({type:['failed','partial'].includes(publishedOutcomes.dataStatus) ? 'warn' : 'info',
    action:'published_outcomes_diagnostics',message:'已发布推荐评价阶段统计',detail:{tradeDate,
      dataStatus:publishedOutcomes.dataStatus,scope:publishedOutcomes.scope,
      ledgerDates:publishedOutcomes.ledgerDates,ledgerCacheHits:publishedOutcomes.ledgerCacheHits,
      ledgerFailedDates:publishedOutcomes.ledgerFailedDates,duplicateBatches:publishedOutcomes.duplicateBatches,
      historyRefresh:publishedOutcomes.historyRefresh,stageMs:publishedOutcomes.stageMs,
      verifiedExecutionCount:publishedOutcomes.verifiedExecutionCount,reason:publishedOutcomes.reason}});
  market.publishedPlanFunnel = reportDateFunnel;
  if (['failed','partial'].includes(publishedOutcomes.dataStatus)) warnings.push(`已发布推荐收益与成交评价未完成：${publishedOutcomes.reason}${publishedOutcomes.scope === 'report-date-only' ? '；当前决策漏斗仅含报告当日账本' : ''}`);
  if (publishedOutcomes.ledgerFailedDates?.length) warnings.push(`历史评价账本未读完：${publishedOutcomes.ledgerFailedDates.join('、')}；已读取日期的统计仅供部分核验`);
  if (publishedOutcomes.historyRefresh?.pending || publishedOutcomes.historyRefresh?.failed || publishedOutcomes.historyRefresh?.partial)
    warnings.push(`评价日线已更新${publishedOutcomes.historyRefresh.updated}只，旧日线/未最终核验${publishedOutcomes.historyRefresh.partial}只，失败${publishedOutcomes.historyRefresh.failed}只，待续取${publishedOutcomes.historyRefresh.pending}只；未核验项不计成交收益`);
  else if (publishedOutcomes.counts?.observations?.missing)
    warnings.push(`推荐后固定窗可观察 ${publishedOutcomes.counts.observations.observed} 个、到期但缺行情 ${publishedOutcomes.counts.observations.missing} 个；本地及已存报告收盘最新 ${publishedOutcomes.historyLatestDate || '未知'}，缺失不计收益`);
  const favoriteMatrix=publishedOutcomes.favoriteBatchPerformance;
  const favoriteMissing=Object.values(favoriteMatrix?.horizons || {}).reduce((sum,item)=>sum+(item.missing || 0),0);
  const favoriteIncomparable=Object.values(favoriteMatrix?.horizons || {}).reduce((sum,item)=>sum+(item.incomparable || 0),0);
  if (favoriteMissing || favoriteIncomparable) warnings.push(`收藏推荐批次固定窗缺收盘${favoriteMissing}项、复权口径不可比${favoriteIncomparable}项；均未按0计入收益`);
  if (market.themeFirstBoard?.status === 'data-pending') warnings.push('F题材首板研究缺真实首封/触板或业务关系证据，本轮不生成候选');
  const qualityManifest = overview?.qualityExperimentManifest
    || (await readJsonWithBackup(qualityExperimentManifestFile(),null)).value;
  const historicalLegacy = tradeDate === today ? null : reconstructLegacyPortfolio(state.simulatedTrades || [],tradeDate);
  const historicalTrades = tradeDate === today ? [] : (state.simulatedTrades || []).filter(row => {
    const match=String(row.time || '').match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})/);
    return match && `${match[1]}-${match[2].padStart(2,'0')}-${match[3].padStart(2,'0')}` <= tradeDate;
  });
  return {
    tradeDate,
    generatedAt:new Date().toISOString(),
    cutoffAt:reportCutoffIso(tradeDate),
    modelVersion:overview?.recommendationCoverage?.modelVersion || latest?.modelVersion || RECOMMENDATION_MODEL_VERSION,
    implementationVersion:overview?.implementationVersion || latest?.implementationVersion || '',
    parameterVersion:overview?.parameterVersion || latest?.parameterVersion || '',
    dataContractVersion:overview?.dataContractVersion || latest?.dataContractVersion || '',
    planContractVersion:overview?.planContractVersion || latest?.planContractVersion || '',
    summary:[decisionSummaryAllowed && overview?.analysis ? overview.analysis
      : `盘后复盘：读取 ${ledger.entries.length} 个发布批次；晚于决策截止的分析不回填盘中判断，缺失数据已单列。`,
      marketTimingNote].filter(Boolean).join(' '),
    market,
    publishedOutcomes,
    favoriteBatchPerformance:publishedOutcomes.favoriteBatchPerformance || null,
    strategyExperiments:{manifest:overview?.experimentManifest || (await readJsonWithBackup(experimentManifestFile(),null)).value,
      themeManifest:overview?.themeExperimentManifest || (await readJsonWithBackup(path.join(dataRootPath(),
        'data','strategy-experiments','theme-20261010-shadow-v1.json'),null)).value,
      qualityManifest:qualityManifest?.firstTradeDate <= tradeDate ? qualityManifest : null,
      decisions:[...stable,...momentum].flatMap(row=>(row.shadowExperiments || []).map(experiment=>({...experiment,code:row.code,track:row.track}))),
      shadowOnly:true,promotionAllowed:false},
    shortReboundCandidates:(overview?.shortReboundCandidates || []).map(item => ({code:item.code,name:item.name,
      industry:item.industry,price:item.price,changePct:item.changePct,shortRebound:item.shortRebound,
      shortReboundSelection:item.shortReboundSelection,
      entryPermission:'shadow-only',recommendationTier:'短线修复精选影子'})),
    shortReboundWatchCandidates:(overview?.shortReboundWatchCandidates || []).map(item => ({code:item.code,name:item.name,
      industry:item.industry,price:item.price,changePct:item.changePct,shortRebound:item.shortRebound,
      shortReboundSelection:item.shortReboundSelection,entryPermission:'shadow-only',recommendationTier:'短线修复观察'})),
    shortReboundHistory:(overview?.shortReboundHistory || []).map(item => ({code:item.code,name:item.name,
      industry:item.industry,price:item.price,changePct:item.changePct,shortRebound:item.shortRebound,
      shortReboundSelection:item.shortReboundSelection,entryPermission:'shadow-only',recommendationTier:'短线修复历史'})),
    sectors:compactReportSectors(overview?.sectors || savedMarket?.sectors || []),
    stable,
    momentum,
    triggered,
    followUp,
    closingQuotes,
    favorites:favoriteRowsFromState(state, closeByCode, tradeDate, overview),
    removedFavoriteEvents:(state.removedFavoriteEvents || []).filter(row => row.removedAt
      && chinaClockParts(row.removedAt).date <= tradeDate),
    portfolio:tradeDate === today ? {
      legacy:{positions:state.portfolio || [],simulatedTrades:state.simulatedTrades || []},
      research:researchAccount ? markResearchAccount(researchAccount,closingQuotes,tradeDate) : null,
      positions:[...(state.portfolio || []), ...(researchAccount?.positions || [])],
      simulatedTrades:state.simulatedTrades || [],
      researchAccount:researchAccount || null
    } : historicalLegacy.eventCount ? {
      legacy:{positions:historicalLegacy.positions,simulatedTrades:historicalTrades},
      positions:historicalLegacy.positions,simulatedTrades:historicalTrades,
      unavailableReason:historicalLegacy.status === 'partial' ? `历史模拟账户仅部分重建：${historicalLegacy.reason}` : ''
    } : {positions:[], unavailableReason:'报告日前没有可核验模拟成交事件，未使用当前持仓倒填历史账户'},
    news:tradeDate === today ? reportNewsBeforeCutoff(overview?.newsContext?.items,tradeDate).map(item => ({
      title:item.title, url:item.link || item.url, publishedAt:item.publishedAt, source:item.source
    })) : [],
    warnings,
    dataQuality:{
      components:market.components || {},
      fieldCoverage:overview?.recommendationCoverage?.dataCoverageMatrix || null,
      dataRoot:dataRootPath(),
      missing:ledger.entries.length ? [] : ['可信发布推荐账本'],
      sourceSwitches:[],
      warnings
    },
    checkpoints:checkpoints.map(({label,batch,nearestPrior,status,quoteAgeMs,reason}) => ({
      label,status,reason,quoteAgeSeconds:Number.isFinite(quoteAgeMs) ? Math.round(quoteAgeMs / 1000) : null,
      batchId:batch?.batchId || nearestPrior?.batchId || '', publishedAt:batch?.publishedAt || nearestPrior?.publishedAt || '',
      quoteObservedAt:batch?.quoteObservedAt || nearestPrior?.quoteObservedAt || '', legacy:Boolean((batch || nearestPrior) && !(batch || nearestPrior).publishedAt)
    }))
  };
}

async function generateDailyReport(tradeDate = currentChinaDate(), options = {}) {
  if (dailyReportStopping) throw new Error('应用正在退出，报告任务已停止');
  if (dailyReportRunning) {
    if (dailyReportRunning.tradeDate === tradeDate && (!options.force || dailyReportRunning.force)) return dailyReportRunning.promise;
    return dailyReportRunning.promise.catch(() => {}).then(() => generateDailyReport(tradeDate, options));
  }
  const promise = (async () => {
    broadcastDailyReportProgress({state:'running',tradeDate,message:`正在生成 ${tradeDate} 收盘报告`});
    const input = await buildDailyReportInput(tradeDate, options);
    const report = buildDailyReport(input);
    report.checkpoints = input.checkpoints;
    const clock = chinaClockParts();
    if (tradeDate === clock.date && clock.hour * 60 + clock.minute < 15 * 60 + 30) {
      const preview = {...report,status:'preview',revision:0,summary:`盘中预览：${report.summary}`};
      await dailyReportStore().savePreview(tradeDate, preview);
      broadcastDailyReportProgress({state:'preview',tradeDate,report:preview,message:'盘中预览未保存为正式收盘报告'});
      return {preview:true, report:preview};
    }
    const manifest = await dailyReportStore().save(tradeDate, report, {
      source:'本地冻结行情、推荐账本、收藏与模拟账户',
      modelVersion:input.modelVersion,
      checkpoints:input.checkpoints,
      warnings:input.warnings,
      reason:options.reason || ''
    });
    const loaded = await dailyReportStore().load(tradeDate, manifest.latestRevision);
    appendLogLine({type:report.status === 'complete' ? 'success' : 'warn', action:'daily_report_generated', message:`${tradeDate}全局收盘报告已生成`, detail:{revision:manifest.latestRevision,status:report.status,warnings:report.dataQuality.warnings}});
    broadcastDailyReportProgress({state:'completed',tradeDate,manifest,report:loaded?.report,message:`${tradeDate} 收盘报告已生成`});
    return {preview:false,manifest,report:loaded?.report};
  })().catch(error => {
    appendLogLine({type:'error',action:'daily_report_failed',message:`${tradeDate}全局收盘报告生成失败`,stack:error.stack || String(error)});
    broadcastDailyReportProgress({state:'failed',tradeDate,error:error.message || String(error),message:`${tradeDate} 报告生成失败`});
    throw error;
  }).finally(() => {
    if (dailyReportRunning?.promise === promise) dailyReportRunning = null;
  });
  dailyReportRunning = {tradeDate,force:Boolean(options.force),promise};
  return promise;
}

function researchAccountFile() {
  return path.join(dataRootPath(), 'data', 'research-account.json');
}

async function loadResearchAccount() {
  return readJsonWithBackup(researchAccountFile(), null);
}

let researchAccountQueue = Promise.resolve();

function withResearchAccountLock(work) {
  const next = researchAccountQueue.then(work, work);
  researchAccountQueue = next.catch(() => {});
  return next;
}

ipcMain.handle('load-research-account', async () => loadResearchAccount());

ipcMain.handle('create-research-account', async (_event, request = {}) => withResearchAccountLock(async () => {
  try {
    const account = createResearchAccount({
      accountId:`research-${Date.now()}`,
      initialCash:Number(request.initialCash),
      rules:RESEARCH_ACCOUNT_RULES
    });
    await atomicWriteJson(researchAccountFile(), account);
    appendLogLine({type:'success', action:'research_account_created', message:'研究模拟账户已创建', detail:{accountId:account.accountId, initialCash:account.initialCash, rules:account.rules}});
    return {ok:true, account};
  } catch (error) {
    appendLogLine({type:'error', action:'research_account_create_failed', message:'研究模拟账户创建失败', stack:error.stack || String(error)});
    return {ok:false, error:error.message || String(error)};
  }
}));

ipcMain.handle('execute-research-order', async (_event, order = {}) => withResearchAccountLock(async () => {
  const loaded = await loadResearchAccount();
  if (!loaded.value) return {ok:false, error:'请先创建研究模拟账户'};
  try {
    const submittedAt = new Date().toISOString();
    order = {...order,submittedAt,tradeDate:executionWindow(submittedAt).date};
    const result = executeResearchOrder(loaded.value, order);
    await atomicWriteJson(researchAccountFile(), result.account);
    appendLogLine({type:result.ok ? 'success' : 'warn', action:result.ok ? 'research_order_filled' : 'research_order_rejected', message:result.ok ? '研究模拟委托成交' : '研究模拟委托被拒绝', detail:{order, reason:result.reason || '', fill:result.fill || null}});
    return {...result, recoveredFromBackup:loaded.recoveredFromBackup};
  } catch (error) {
    appendLogLine({type:'error', action:'research_order_failed', message:'研究模拟委托处理失败', detail:{order}, stack:error.stack || String(error)});
    return {ok:false, error:error.message || String(error)};
  }
}));

ipcMain.handle('mark-research-account', async (_event, request = {}) => withResearchAccountLock(async () => {
  const loaded = await loadResearchAccount();
  if (!loaded.value) return {ok:false, account:null};
  try {
    const account = markResearchAccount(loaded.value, Array.isArray(request.quotes) ? request.quotes : [], request.tradeDate || '');
    await atomicWriteJson(researchAccountFile(), account);
    return {ok:true, account, recoveredFromBackup:loaded.recoveredFromBackup};
  } catch (error) {
    appendLogLine({type:'error', action:'research_account_mark_failed', message:'研究模拟账户估值失败', stack:error.stack || String(error)});
    return {ok:false, error:error.message || String(error)};
  }
}));

ipcMain.handle('load-user-state', async () => {
  return getUserStateStore().load();
});

ipcMain.handle('merge-morning-favorites', async () => {
  const {readPushInbox}=require('./lib/daily-push-favorites');
  const shared=require('./lib/push-data-root').pushDataRoot();
  const legacy=shared===dataRootPath()?[]:await readPushInbox(dataRootPath());
  return [...legacy,...await readPushInbox(shared)];
});

ipcMain.handle('save-user-state', async (_event, state) => {
  try {
    const value = {schemaVersion:3, updatedAt:new Date().toISOString(), labels:[], portfolio:[], simulatedTrades:[], ...(state || {})};
    return await getUserStateStore().save(value);
  } catch (error) {
    appendLogLine({type:'error', action:'user_state_save_failed', message:'用户数据保存失败', stack:error.stack || String(error)});
    return {ok:false, error:error.message || String(error)};
  }
});

ipcMain.handle('explain-stock-with-ai', async (_event, request = {}) => {
  const apiKey = process.env.STOCK_AI_API_KEY || '';
  const endpoint = process.env.STOCK_AI_BASE_URL || '';
  const model = process.env.STOCK_AI_MODEL || '';
  if (!apiKey || !endpoint || !model) return {configured:false, message:'未配置 STOCK_AI_API_KEY、STOCK_AI_BASE_URL 和 STOCK_AI_MODEL'};
  const evidence = (request.evidence || []).filter(item => item?.id && item?.text).slice(0, 30);
  if (!request.analysisId || !evidence.length) return {configured:true, ok:false, message:'当前快照没有可引用证据'};
  const prompt = buildAiEvidencePrompt({...request, evidence});
  try {
    const response = await postJson(endpoint, {model, temperature:0.1, messages:[
      {role:'system', content:'你是A股研究解释器。只能重述输入证据并标注证据编号，不新增事实，不承诺收益，不给确定目标价。'},
      {role:'user', content:prompt}
    ]}, {Authorization:`Bearer ${apiKey}`});
    const text = response?.choices?.[0]?.message?.content || '';
    const validation = validateAiExplanation(text, evidence.map(item => item.id));
    if (!validation.valid) return {configured:true, ok:false, message:`AI输出证据校验失败${validation.unsupported.length ? `：${validation.unsupported.join('、')}` : ''}`};
    appendLogLine({type:'success', action:'ai_explanation', message:'AI证据解释完成', detail:{code:request.code,analysisId:request.analysisId,model}});
    return {configured:true, ok:true, text, model, analysisId:request.analysisId};
  } catch (error) {
    appendLogLine({type:'error', action:'ai_explanation_failed', message:'AI证据解释失败', detail:{code:request.code,analysisId:request.analysisId,model}, stack:error.stack || String(error)});
    return {configured:true, ok:false, message:error.message || String(error)};
  }
});

ipcMain.handle('fetch-company-profile', async (_event, stock) => {
  const result = await fetchCompanyProfile(stock || {});
  appendLogLine({ type: result.profile?.business || result.profile?.summary ? 'success' : 'warn', message: 'company_profile_fetch', detail: { code: stock?.code, name: stock?.name, errors: result.errors } });
  return result;
});

ipcMain.handle('open-external-url', async (_event, url) => {
  const safe = safeExternalHttpUrl(url);
  if (!safe) return false;
  await shell.openExternal(safe);
  return true;
});

ipcMain.handle('append-operation-log', async (_event, entry) => appendLogLine(entry || {}));

function readWindowsPushTaskState() {
  if (process.platform !== 'win32') return { exists: false };
  try {
    const { spawnSync } = require('node:child_process');
    const ps = "$t=Get-ScheduledTask -TaskName 'StockAssistant-DailyMorningPush' -ErrorAction SilentlyContinue; if(-not $t){ '{}' } else { $i=Get-ScheduledTaskInfo -TaskName 'StockAssistant-DailyMorningPush' -ErrorAction SilentlyContinue; $tr=$t.Triggers | Select-Object -First 1; $st=if($tr.StartBoundary){ $tr.StartBoundary } else { '' }; $tt=if($tr){ $tr.CimClass.CimClassName } else { '' }; $d=if($null -ne $tr.DaysOfWeek){ $tr.DaysOfWeek } else { '' }; @{ exists=$true; enabled=($t.State -ne 'Disabled'); triggerType=$tt; startBoundary=$st; daysOfWeek=$d; nextRunTime=if($i.NextRunTime){$i.NextRunTime.ToString('yyyy-MM-dd HH:mm')}else{''}; lastRunTime=if($i.LastRunTime){$i.LastRunTime.ToString('yyyy-MM-dd HH:mm')}else{''}; lastResult=$i.LastTaskResult } | ConvertTo-Json -Compress }";
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true
    });
    if (r.status !== 0 || !r.stdout?.trim()) return { exists: false };
    const raw = JSON.parse(r.stdout.trim());
    if (!raw?.exists) return { exists: false };
    const m = String(raw.startBoundary || '').match(/T(\d{2}:\d{2})/);
    const scheduleTime = m ? m[1] : '';
    const triggerType = String(raw.triggerType || '');
    const daysMask = raw.daysOfWeek !== null && raw.daysOfWeek !== undefined && raw.daysOfWeek !== '' ? Number(raw.daysOfWeek) : NaN;
    const weekdaysOnly = triggerType === 'MSFT_TaskDailyTrigger'
      ? false
      : (Number.isFinite(daysMask) && daysMask > 0
        ? (daysMask & 65) === 0
        : (String(raw.daysOfWeek || '') ? !/Saturday|Sunday/i.test(String(raw.daysOfWeek)) : true));
    return {
      exists: true,
      enabled: Boolean(raw.enabled),
      scheduleTime,
      weekdaysOnly,
      nextRunTime: String(raw.nextRunTime || ''),
      lastRunTime: String(raw.lastRunTime || ''),
      lastResult: raw.lastResult ?? null
    };
  } catch {
    return { exists: false };
  }
}

function enrichPushTaskStatus(taskStatus, config) {
  const nextPush = computeNextPushRun({
    scheduleTime: config?.scheduleTime || taskStatus?.scheduleTime || '09:12',
    tradingDaysOnly: (config?.weekdaysOnly ?? taskStatus?.weekdaysOnly) !== false
  });
  return {
    ...(taskStatus || { exists: false }),
    nextPushTime: nextPush.nextPushTime,
    nextPushDate: nextPush.nextPushDate,
    skippedHolidays: nextPush.skippedHolidays,
    calendarUnknown: nextPush.calendarUnknown,
    calendarYears: nextPush.calendarYears || getSupportedCalendarYears(),
    rawNextRunTime: taskStatus?.nextRunTime || ''
  };
}

ipcMain.handle('get-push-config', async () => {
  try {
    const { loadPushConfig, savePushConfig } = require('./lib/serverchan-max');
    const root = dataRootPath();
    loadCachedChinaHolidays(root);
    refreshChinaHolidays(root).catch(() => {});
    let config = loadPushConfig(root);
    const taskStatus = readWindowsPushTaskState();
    if (taskStatus.exists && taskStatus.scheduleTime && taskStatus.scheduleTime !== config.scheduleTime) {
      const synced = await savePushConfig(root, {
        enabled: config.enabled,
        scheduleTime: taskStatus.scheduleTime,
        weekdaysOnly: config.weekdaysOnly,
        autoSaveFavorites: config.autoSaveFavorites,
        sendKeys: config.sendKeys
      });
      if (synced.ok) config = synced.config;
    }
    return { ok: true, config, taskStatus: enrichPushTaskStatus(taskStatus, config) };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle('save-push-config', async (_event, payload = {}) => {
  try {
    const { loadPushConfig, savePushConfig, maskSendKey } = require('./lib/serverchan-max');
    const root = dataRootPath();
    loadCachedChinaHolidays(root);
    const prev = loadPushConfig(root);
    const saved = await savePushConfig(root, payload || {});
    if (!saved.ok) return saved;
    appendLogLine({
      type: 'info',
      action: 'push_config_saved',
      message: '推送配置已保存并生效',
      detail: {
        enabled: saved.config.enabled,
        scheduleTime: saved.config.scheduleTime,
        weekdaysOnly: saved.config.weekdaysOnly,
        autoSaveFavorites: saved.config.autoSaveFavorites,
        keyCount: saved.config.sendKeys.length,
        keysMasked: saved.config.sendKeys.map(k => ({ name: k.name, key: maskSendKey(k.sendKey), enabled: k.enabled, provider: k.provider }))
      }
    });

    let taskSyncNote = '';
    let taskStatus = readWindowsPushTaskState();
    const needsSync = process.platform === 'win32' && (
      !taskStatus.exists ||
      prev.scheduleTime !== saved.config.scheduleTime ||
      taskStatus.scheduleTime !== saved.config.scheduleTime ||
      taskStatus.weekdaysOnly !== saved.config.weekdaysOnly ||
      taskStatus.enabled !== saved.config.enabled
    );
    if (needsSync && taskStatus.exists) {
      try {
        const { spawnSync } = require('node:child_process');
        const triggerCmd = saved.config.weekdaysOnly
          ? `New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday,Tuesday,Wednesday,Thursday,Friday -At '${saved.config.scheduleTime}'`
          : `New-ScheduledTaskTrigger -Daily -At '${saved.config.scheduleTime}'`;
        const enableCmd = saved.config.enabled
          ? "Enable-ScheduledTask -TaskName 'StockAssistant-DailyMorningPush' | Out-Null"
          : "Disable-ScheduledTask -TaskName 'StockAssistant-DailyMorningPush' | Out-Null";
        const psCmd = `$ErrorActionPreference='Stop'; $t = ${triggerCmd}; Set-ScheduledTask -TaskName 'StockAssistant-DailyMorningPush' -Trigger $t | Out-Null; ${enableCmd}`;
        const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], {
          encoding: 'utf8',
          timeout: 8000,
          windowsHide: true
        });
        if (r.status === 0) {
          taskStatus = readWindowsPushTaskState();
          taskSyncNote = `系统定时任务已同步为${saved.config.weekdaysOnly ? '交易日（自动排除周末及法定节假日）' : '每日'} ${saved.config.scheduleTime}`;
        } else {
          taskSyncNote = '配置已生效（系统定时任务同步跳过，可手动运行 register-morning-push.ps1 更新）';
        }
      } catch {
        taskSyncNote = '配置已生效（系统定时任务同步跳过）';
      }
    } else if (process.platform === 'win32' && !taskStatus.exists) {
      taskSyncNote = '配置已生效（尚未注册系统定时任务，请运行 scripts/register-morning-push.ps1）';
    }
    return { ok: true, config: saved.config, taskSyncNote, taskStatus: enrichPushTaskStatus(taskStatus, saved.config) };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle('list-push-history', async () => {
  try {
    const { loadPushHistory } = require('./lib/serverchan-max');
    return { ok: true, records: loadPushHistory(dataRootPath()) };
  } catch (err) {
    return { ok: false, records: [], error: err.message || String(err) };
  }
});

ipcMain.handle('test-push-sendkey', async (_event, request = {}) => {
  try {
    const { sendServerChanMax, parseServerChanMaxKey, maskSendKey, inferProviderFromKey, appendPushHistory } = require('./lib/serverchan-max');
    const sendKey = String(request?.sendKey || '').trim();
    const parsed = parseServerChanMaxKey(sendKey);
    if (!parsed.ok) return { ok: false, statusCode: 0, error: parsed.error, keyMasked: maskSendKey(sendKey) };
    const title = '【测试推送】股票观察助手推送配置验证';
    const desp = '这是一条来自「股票观察助手」的测试消息，说明当前 SendKey 配置有效并已生效。';
    const short = '推送配置测试成功';
    const res = await sendServerChanMax({
      sendKey,
      title,
      desp,
      short,
      tags: '测试'
    });
    const keyMasked = maskSendKey(sendKey);
    await appendPushHistory(dataRootPath(), {
      source: 'test-push',
      status: res.ok ? 'sent' : 'failed',
      title,
      short,
      desp,
      sentCount: res.ok ? 1 : 0,
      failedCount: res.ok ? 0 : 1,
      channels: [{
        name: request?.name || '测试通道',
        keyMasked,
        provider: inferProviderFromKey(sendKey),
        ok: res.ok,
        statusCode: res.statusCode,
        code: res.data?.code ?? res.data?.errno ?? null,
        pushid: res.pushid || null,
        readkey: res.readkey || null,
        url: res.url || null,
        error: res.error || null
      }],
      url: res.url || null,
      error: res.error || null
    }).catch(() => {});
    appendLogLine({
      type: res.ok ? 'success' : 'warn',
      action: 'push_config_test',
      message: res.ok ? 'SendKey 测试推送成功' : 'SendKey 测试推送失败',
      detail: { name: request?.name || '', keyMasked, statusCode: res.statusCode, url: res.url || null, error: res.error }
    });
    return { ok: res.ok, statusCode: res.statusCode, error: res.error, keyMasked, url: res.url || null };
  } catch (err) {
    return { ok: false, statusCode: 0, error: err.message || String(err) };
  }
});

ipcMain.handle('list-daily-reports', async () => dailyReportStore().list());

ipcMain.handle('get-daily-report', async (_event, request = {}) => {
  const date = String(request.date || '');
  const revision = request.revision == null ? null : Number(request.revision);
  return dailyReportStore().load(date, revision);
});

ipcMain.handle('get-daily-report-episode-page', async (_event, request = {}) => {
  const date = String(request.date || '');
  const revision = request.revision == null ? null : Number(request.revision);
  return dailyReportStore().episodePage(date,revision,Number(request.page || 0),20);
});

ipcMain.handle('generate-daily-report', async (_event, request = {}) => {
  const date = String(request.date || currentChinaDate());
  return generateDailyReport(date, {force:Boolean(request.force), manual:true, reason:request.reason || '用户手动生成'});
});

ipcMain.handle('open-daily-report', async (_event, request = {}) => {
  const date = String(request.date || '');
  const revision = request.revision == null ? null : Number(request.revision);
  const file = await dailyReportStore().htmlPath(date, revision);
  if (!file || !fs.existsSync(file)) return {ok:false,error:'报告HTML不存在，请先生成报告'};
  const root = path.resolve(dailyReportRoot()) + path.sep;
  const resolved = path.resolve(file);
  if (!resolved.startsWith(root)) return {ok:false,error:'报告路径无效'};
  if (typeof shell.openPath !== 'function') return {ok:false,error:'系统浏览器打开功能不可用'};
  const error = await shell.openPath(resolved);
  return error ? {ok:false,error} : {ok:true,file:resolved};
});

function reportCandidateDates(firstDate, today, limit = 20) {
  let time = Date.parse(`${firstDate}T00:00:00Z`);
  const end = Date.parse(`${today}T00:00:00Z`);
  if (!Number.isFinite(time) || !Number.isFinite(end) || time > end) return [];
  const dates = [];
  for (; time <= end; time += 86400000) {
    const date = new Date(time).toISOString().slice(0, 10);
    if (isTradingDay(date) === true) dates.push(date);
  }
  return dates.slice(-limit);
}

let dailyReportSchedulerRunning = false;
const onPowerResume = () => { void runScheduledDailyReports(); };

async function runScheduledDailyReports() {
  if (dailyReportStopping || dailyReportRunning || dailyReportSchedulerRunning) return;
  dailyReportSchedulerRunning = true;
  try {
    const clock = chinaClockParts();
    const loaded = await readJsonWithBackup(reportJobsFile(), null);
    const jobs = loaded.value || {schemaVersion:1,featureEnabledAt:clock.date,attempts:{}};
    const firstDate = jobs.featureEnabledAt || clock.date;
    const reports = await dailyReportStore().list();
    const candidates = reportCandidateDates(firstDate, clock.date);
    const missing = reportDatesToGenerate({
      evidenceDates:candidates,
      existingDates:reports.map(item => item.tradeDate),
      now:Date.now(),
      isTradingDay,
      maxDates:20
    });
    const correction = reports.filter(item => item.tradeDate < clock.date && candidates.includes(item.tradeDate)
      && Number(item.schemaVersion || 1) < 2 && !jobs.correctionAttempts?.[item.tradeDate]).slice(0, 2);
    for (const item of correction) if (!missing.includes(item.tradeDate)) missing.push(item.tradeDate);
    const todayReport = reports.find(item => item.tradeDate === clock.date);
    const minute = clock.hour * 60 + clock.minute;
    const retryThresholds = [15 * 60 + 30, 15 * 60 + 40, 16 * 60];
    const attempts = Number(jobs.attempts?.[clock.date] || 0);
    if (todayReport?.status === 'partial' && attempts < retryThresholds.length && minute >= retryThresholds[attempts] && !missing.includes(clock.date)) {
      missing.push(clock.date);
    }
    for (const date of missing.sort()) {
      if (dailyReportStopping) break;
      try {
        await generateDailyReport(date, {force:false,manual:false,reason:date === clock.date ? '收盘定时生成' : '启动自动补报'});
      } catch {}
      jobs.attempts ||= {};
      jobs.attempts[date] = Number(jobs.attempts[date] || 0) + 1;
      if (correction.some(item => item.tradeDate === date)) {
        jobs.correctionAttempts ||= {};
        jobs.correctionAttempts[date] = Number(jobs.correctionAttempts[date] || 0) + 1;
      }
      jobs.lastCheckedAt = new Date().toISOString();
      await atomicWriteJson(reportJobsFile(), jobs);
    }
    if (!loaded.value) await atomicWriteJson(reportJobsFile(), jobs);
  } catch (err) {
    appendLogLine({ type: 'warn', action: 'daily_report_scheduler_failed', message: err.message || String(err), stack: err.stack || String(err) });
  } finally {
    dailyReportSchedulerRunning = false;
  }
}

function startDailyReportScheduler() {
  dailyReportStopping = false;
  clearInterval(dailyReportTimer);
  dailyReportTimer = setInterval(() => void runScheduledDailyReports(), 60 * 1000);
  dailyReportRetryTimers.push(setTimeout(() => void runScheduledDailyReports(), 6000));
  powerMonitor?.removeListener?.('resume', onPowerResume);
  powerMonitor?.on?.('resume', onPowerResume);
}

function stopDailyReportScheduler() {
  dailyReportStopping = true;
  clearInterval(dailyReportTimer);
  dailyReportTimer = null;
  dailyReportRetryTimers.forEach(clearTimeout);
  dailyReportRetryTimers = [];
  powerMonitor?.removeListener?.('resume', onPowerResume);
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1100,
    minHeight: 720,
    show: false,
    backgroundColor: '#f4f6fb',
    title: '股票观察助手',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  const appIndexHref = require('node:url').pathToFileURL(path.join(__dirname, 'index.html')).href.toLowerCase();
  win.removeMenu();
  win.webContents.on('will-navigate', (event, targetUrl) => {
    const cleanTarget = String(targetUrl || '').split('#')[0].split('?')[0].toLowerCase();
    if (cleanTarget !== appIndexHref) {
      event.preventDefault();
      const safe = safeExternalHttpUrl(targetUrl);
      if (safe) shell.openExternal(safe).catch(() => {});
    }
  });
  win.webContents.setWindowOpenHandler(({ url: popupUrl }) => {
    const safe = safeExternalHttpUrl(popupUrl);
    if (safe) shell.openExternal(safe).catch(() => {});
    return { action: 'deny' };
  });
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, 'index.html'));
}

app.whenReady().then(() => {
  appendLogLine({ type: 'info', message: '应用启动' });
  try {
    const root = dataRootPath();
    loadCachedChinaHolidays(root);
    refreshChinaHolidays(root).catch(() => {});
  } catch {}
  initializeFundFlowRecoveryManifest().then(manifest => {
    if (manifest?.status !== 'complete') appendLogLine({type:'warn', action:'fund_flow_recovery_pending',
      message:'上市以来逐日资金恢复仍有公开数据缺口', detail:{status:manifest?.status,ranges:manifest?.ranges?.length || 0}});
  }).catch(error => appendLogLine({type:'error', action:'fund_flow_recovery_manifest_failed',
    message:'资金恢复任务状态初始化失败', stack:error.stack || String(error)}));
  createWindow();
  startDailyReportScheduler();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

module.exports = {
  readMorningSnapshot,
  dragonPathRanks,
  assessDragonCore,
  reportNewsBeforeCutoff,
  cacheFilePath,
  extractFactorScore,
  dataRootPath,
  dataCenterRows,
  emF10Code,
  normalizeEastmoneyFundFlow,
  summarizeEastmoneyFundHistory,
  fundFlowArchiveRecords,
  fetchDailyFundFlowHistory,
  readDailyFundFlowHistoryCache,
  applyExpectedFundFlowCoverage,
  summarizeFundFlowCoverage,
  formatBusinessProducts,
  mapDataCenterCompanyProfile,
  selectSectorMemberBoards,
  mergeFundFlowSnapshot,
  normalizeSinaHistoryRows,
  fetchMarketOverviewInWorker,
  eastmoneyListRows,
  fetchEastmoneyListPages,
  chinaClockParts,
  tencentQuoteObservedAt,
  marketQuoteContentSignature,
  resolveObservationPhase,
  resolveMarketSessionPhase,
  summarizeMarketSnapshot,
  fetchTencentMarketSnapshot,
  buildMarketComponents,
  marketAnalysis,
  crossSectionPercentile,
  buildAiEvidencePrompt,
  validateAiExplanation,
  marketSnapshotId,
  classifyMarketRegime,
  marketPathEvidence,
  finalQuoteTradingEvidence,
  saveEntryPlanStates,
  confirmMarketRecovery,
  buildStrategyScoreCard,
  RECOMMENDATION_MODEL_VERSION,
  SECTOR_CAPITAL_FALLBACK_MAX_AGE_MS,
  normalizeQuoteRow,
  finiteNumber,
  requestText,
  normalizeTencentQuote,
  mapSinaFinancialData,
  buildFinancialAnalysis,
  splitDataCenterFinancialRows,
  buildCanslimFromFactors,
  buildIndividualInvestmentAnalysis,
  buildStockDiagnosis,
  attachStrategyPlatform,
  buildRecommendationFactorContext,
  buildDetailFactorAnalysis,
  buildIndustryRotationFromQuotes,
  normalizeSectorCapitalRows,
  classifySectorRotationPhase,
  assessSectorCapitalTrend,
  mergeSectorCapitalRows,
  resolveStockRotationProfiles,
  selectRotationPriorityCandidates,
  momentumRecommendationDecision,
  evaluateRecommendationFactors,
  assessRecommendationNewsConfirmation,
  parseTencentGlobalIndices,
  assessGlobalMarketContext,
  resolveRecommendationIndustry,
  recommendationIndustryGroupKey,
  groupRecommendationsByIndustry,
  recommendationSignalFamily,
  mergeRecommendationOutcomeQuotes,
  mergeRecommendationOutcomeBenchmarks,
  summarizeRecommendationOutcomes,
  recommendationOutcomeMetadata,
  assessRecommendationHorizons,
  recommendationDataConfidence,
  weightedRecommendationScore,
  filterResolvedRecommendations,
  buildRecommendationLedgerEntry,
  reportBatches,
  reportPublishedStocks,
  favoriteRowsFromState,
  compactReportMarketPath,
  compactRotationDay,
  compactMarketOverviewForCache,
  attachRecommendationMetadata,
  stockBoardMeta,
  hasIntradayFadeTrap,
  tPlusOneChaseBlocked,
  tPlusOneSessionGuide,
  computeLimitUpSentiment,
  computeMarketCapitalFlow,
  buildMarketSentiment,
  evaluateStockModuleAndLeader,
  getPolicyAnomalyRuleSpec,
  evaluatePolicyRiskAnomaly,
  detectStockAbnormalMovement,
  WEAK_MARKET_DEFENSIVE_INDUSTRIES,
  safeExternalHttpUrl,
  outcomeStatsAdjustment,
  calibrateRecommendationWithOutcomes,
  applyOutcomeFeedbackAssessment,
  recommendationGateDecision,
  recommendationPassesOutcomeGate,
  recommendationPassesWatchGate,
  recommendationPassesDisplayGate,
  finalizeRecommendationDisplay,
  finalizeMomentumRecommendations,
  selectMarketRecommendationCandidates,
  canReuseMarketRecommendations,
  restoreCachedMarketRecommendations,
  evaluateRecommendationRisk,
  summarizeNews,
  isMarketWideNews,
  assessRecommendationTimingRisk,
  buildFutureRiskProfile,
  summarizeFundFlowRows,
  estimateFundFlowFromHistory,
  fundFlowPeriodEvidence,
  analyzeAccumulationSetup,
  analyzeConsolidationBreakout,
  combineConsolidationBreakout,
  assessCurrentEntry,
  scoreConsolidationCandidate,
  applyIndividualCapitalAssessment,
  applyEntryContextAssessment,
  assessMarketEnvironment,
  analyzeHistory,
  summarizeOverseasWindow,
  completedFiveMinuteBars,
  sectorQuoteStats,
  mergeCurrentStructureQuotes,
  analyzeTrendContinuation,
  analyzeCapitalWindows,
  analyzePathMetrics,
  selectFullMarketScreening,
  buildBackgroundWatchRecommendations,
  assessReboundQuality,
  assessBreakoutQuality,
  annotateSectorRotation,
  updateMarketRotationHistory,
  priorMarketRotationSnapshot,
  buildTradePlan,
  mergeQuoteIntoHistory,
  aggregateHistoryPeriod,
  parseReductionPlanWindow,
  parseJin10FlashItems,
  filterSinaMarketNewsPages,
  updateNewsSourceCooldown,
  newsSourceCanRun,
  classifyMarketNewsIssues,
  readReportHeadIndices,
  loadLocalReportIndexFallback,
  saveEntryPlanStates,
  readTimedCache,
  writeTimedCache,
  setBoundedCacheEntry,
  CACHE_MAX_ENTRIES,
  sweepExpiredMemoryCaches,
  fetchLiveNews,
  settleWithConcurrency
};
