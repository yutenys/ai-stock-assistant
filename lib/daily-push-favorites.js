'use strict';

/**
 * 每日推股自动按日期汇总保存至单一关注标签 (`data/user-state.json`)
 *
 * 标签命名规范：`YYYYMMDD推送`（如 `2026-12-30` -> `20261230推送`），
 * 自动合并短线/中线/长线全部推送标的，按 6 位代码严格去重，并保留命中周期标记。
 *
 * 安全与幂等约束：
 *   - 复用 `lib/user-state-store.js` 的 `loadFiles` / `saveFiles`（自动原子写、`.bak` 备份、证据拆分）
 *   - 绝不修改或删除已有历史收藏标签（如 `1224-*`..`1229-*`）及任何顶层字段
 *   - 同日期同周期同 6 位代码严格去重，绝不覆盖已有标的的 `favoriteBasePrice`、`favoriteAddedAt`、`pinned`
 *   - 仅在实际新增标签或标的时才递增 `revision` 并更新 `updatedAt`
 */

const path = require('node:path');
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const { clock } = require('./trade-time');
const { loadFiles, saveFiles } = require('./user-state-store');
const { UNIFIED_STRATEGY_VERSION, rankUnifiedDailyPicks } = require('./unified-strategy-engine');

const HORIZON_META = Object.freeze([
  { key: 'short', suffix: '短线', holdingPeriod: '短期' },
  { key: 'mid', suffix: '中线', holdingPeriod: '中期' },
  { key: 'long', suffix: '长线', holdingPeriod: '长期' }
]);

function finite(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function fmtPx(v) {
  const n = finite(v);
  return n !== null ? `¥${n.toFixed(2)}` : '--';
}

function cleanCode(code) {
  const s = String(code || '').replace(/\D/g, '');
  return s.length >= 6 ? s.slice(-6) : String(code || '').trim();
}

/**
 * 将 `YYYY-MM-DD` 转为 `MMDD` 标签前缀（例如 `2026-12-30` -> `1230`）。
 */
function formatDateLabelPrefix(dateStr) {
  const m = String(dateStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[2]}${m[3]}`;
  const today = clock().date || '';
  const tm = today.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return tm ? `${tm[2]}${tm[3]}` : '';
}

/**
 * 将 `YYYY-MM-DD` 转为 `YYYYMMDD推送` 标签名（例如 `2026-12-30` -> `20261230推送`）。
 */
function formatPushLabelName(dateStr) {
  const m = String(dateStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}${m[2]}${m[3]}推送`;
  const today = clock().date || '';
  const tm = today.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return tm ? `${tm[1]}${tm[2]}${tm[3]}推送` : '每日推送';
}

function buildStockReason(item, horizonSuffixes = []) {
  const u = item.unified || {};
  const p = u.executionPlan || {};
  const parts = [];
  const hTag = horizonSuffixes.length ? horizonSuffixes.join('/') : '';
  if (hTag && item.sourceTag) parts.push(`[${hTag}·${item.sourceTag}]`);
  else if (hTag) parts.push(`[${hTag}]`);
  else if (item.sourceTag === '12Y+WFO共振') parts.push('[12Y+WFO共振]');
  else if (item.sourceTag) parts.push(`[${item.sourceTag}]`);

  if (p.limitBid != null) parts.push(`参考限价 ${fmtPx(p.limitBid)}`);
  else if (p.entryLow != null && p.entryHigh != null) parts.push(`入场 ${fmtPx(p.entryLow)}-${fmtPx(p.entryHigh)}`);

  if (p.partialTargetPrice != null) parts.push(`减半 ${fmtPx(p.partialTargetPrice)} / 止盈 ${fmtPx(p.targetPrice)}`);
  else if (p.targetPrice != null) parts.push(`止盈 ${fmtPx(p.targetPrice)}`);

  if (p.invalidationPrice != null) parts.push(`止损 ${fmtPx(p.invalidationPrice)}`);
  if (p.riskSizing?.qty) parts.push(`建议${p.riskSizing.qty}股`);
  if (p.spaceRR?.rrToNearest != null) parts.push(`空间${Number(p.spaceRR.rrToNearest).toFixed(2)}R`);
  if (u.hardBlocks?.length) parts.push(`风控拦截:${u.hardBlocks[0]}`);
  else if (u.softWarnings?.length) parts.push(`提示:${u.softWarnings[0]}`);
  return parts.join(' · ') || '统一策略盘前精选';
}

function buildFavoriteStockRecord(item, matchedMetas, { todayDate, signalDate, multiHorizonDate, nowIso, scheduleTime = '09:12' }) {
  const metas = Array.isArray(matchedMetas) ? matchedMetas : [matchedMetas];
  const primaryMeta = metas[0];
  const horizonKeys = metas.map(m => m.key);
  const horizonLabels = metas.map(m => m.suffix);
  const holdingPeriod = metas.map(m => m.holdingPeriod).join('/');
  const u = item.unified || {};
  const p = u.executionPlan || {};
  const code = cleanCode(item.code);
  const price = finite(item.price) ?? finite(p.entryReferencePrice);
  const typeLabel = item.sourceTag === '12Y+WFO共振'
    ? '统一共振(12Y+WFO)'
    : item.sourceTag === '12Y融合'
      ? '12Y三周期融合'
      : 'WFO三周期精选';
  const tradeDate = signalDate || multiHorizonDate || todayDate;

  return {
    code,
    name: item.name || code,
    sector: '每日推股',
    industry: item.industry || '',
    type: typeLabel,
    status: u.actionVerdict || '计划跟踪',
    focus: u.consensusLabel || '单引擎精选',
    reason: [item.morning?.status,...(item.morning?.facts || []),buildStockReason(item,horizonLabels)].filter(Boolean).join(' · '),
    news: '',
    price,
    changePct: finite(item.changePct),
    tradeDate,
    source: `每日${/^([01]\d|2[0-3]):[0-5]\d$/.test(String(scheduleTime || '').trim()) ? String(scheduleTime).trim() : '09:12'}统一策略推股`,
    fetchedAt: nowIso,
    stale: false,
    score: finite(u.unifiedScore),
    signalScore: finite(u.unifiedScore),
    holdingPeriod,
    recommendationModelVersion: UNIFIED_STRATEGY_VERSION,
    recommendationTier: u.consensusLabel || '单引擎精选',
    entryPermission: u.consensusTier === 'risk-blocked' ? 'blocked' : 'observe',
    favoriteBasePrice: price,
    favoriteAddedAt: nowIso,
    referenceAdjustment: 'none',
    pinned: false,
    favoriteEntrySnapshot: {
      favoriteEventId: crypto.randomUUID(),
      version: UNIFIED_STRATEGY_VERSION,
      modelVersion: UNIFIED_STRATEGY_VERSION,
      sourceType: 'recommendation',
      adjustment: 'none',
      savedForDate: todayDate,
      signalDate,
      multiHorizonDate,
      horizonKey: primaryMeta.key,
      horizonKeys,
      horizonLabels,
      holdingPeriod,
      sourceTag: item.sourceTag,
      isResonance: Boolean(item.isResonance),
      unifiedScore: u.unifiedScore ?? null,
      consensusTier: u.consensusTier || 'single-qualified',
      consensusLabel: u.consensusLabel || '单引擎精选',
      actionVerdict: u.actionVerdict || '计划跟踪',
      exposureMultiplier: u.exposureMultiplier ?? 1,
      hardBlocks: u.hardBlocks || [],
      softWarnings: u.softWarnings || [],
      plan: p || null,
      executionPlan: p || null,
      cycleRow: item.cycleRow || null,
      wfoRawScore: finite(item.wfoRow?.rawScore)
    }
  };
}

/**
 * 将当日短/中/长三周期推股汇总为单一关注标签 `YYYYMMDD推送`（跨周期按 6 位代码去重，无标的时返回空数组）。
 */
function buildDailyFavoriteStocks({
  todayDate,
  signalDate = '',
  cycleSession = {},
  multiHorizonPicks = {},
  multiHorizonDate = '',
  regimeLabel = '',
  unifiedDailyPicks = null,
  abnormalByCode = {},
  scheduleTime = '09:12',
  nowIso = new Date().toISOString()
} = {}) {
  const dateTag = todayDate || clock().date;
  const prefix = formatDateLabelPrefix(dateTag);
  const labelName = formatPushLabelName(dateTag);
  const unified = unifiedDailyPicks || rankUnifiedDailyPicks({
    todayDate: dateTag,
    signalDate,
    cycleSession,
    multiHorizonPicks,
    multiHorizonDate,
    regimeLabel,
    abnormalByCode,
    topPerHorizon: 4
  });

  const byCode = new Map();
  for (const meta of HORIZON_META) {
    const rawItems = Array.isArray(unified.byHorizon?.[meta.key]) ? unified.byHorizon[meta.key] : [];
    for (const item of rawItems) {
      const c = cleanCode(item.code);
      if (!c) continue;
      const score = finite(item.unified?.unifiedScore) ?? -Infinity;
      const existing = byCode.get(c);
      if (!existing) {
        byCode.set(c, {
          item,
          score,
          metas: [meta]
        });
      } else {
        if (!existing.metas.some(m => m.key === meta.key)) {
          existing.metas.push(meta);
        }
        if (score > existing.score) {
          existing.item = item;
          existing.score = score;
        }
      }
    }
  }

  const stocks = [];
  for (const entry of byCode.values()) {
    stocks.push(buildFavoriteStockRecord(entry.item, entry.metas, {
      todayDate: dateTag,
      signalDate: unified.signalDate || signalDate,
      multiHorizonDate: unified.multiHorizonDate || multiHorizonDate,
      scheduleTime,
      nowIso
    }));
  }

  const groups = stocks.length > 0
    ? [{ horizonKey: 'all', name: labelName, stocks }]
    : [];

  return { prefix, labelName, dateTag, groups, unified };
}

/**
 * 将当日推股非破坏、幂等地合并进 `user-state` 对象。
 * 绝不修改已有历史标签、已有股票的基准价/置顶/加入时间。
 */
function mergeDailyPicksIntoUserState(existingState, payload = {}) {
  const nowIso = payload.nowIso || new Date().toISOString();
  const { groups, prefix, dateTag } = buildDailyFavoriteStocks({ ...payload, nowIso });
  const baseState = existingState && typeof existingState === 'object'
    ? existingState
    : {
      schemaVersion: 3,
      updatedAt: nowIso,
      labels: [],
      portfolio: [],
      simulatedTrades: [],
      revision: 0,
      removedFavoriteEvents: [],
      activeLabel: '',
      labelSorts: {}
    };

  const nextLabels = Array.isArray(baseState.labels)
    ? baseState.labels.map(l => ({ ...l, stocks: Array.isArray(l.stocks) ? [...l.stocks] : [] }))
    : [];
  const labelIndexByName = new Map(nextLabels.map((l, idx) => [l.name, idx]));

  const addedLabels = [];
  let addedCount = 0;
  let skippedCount = 0;
  const labelSummary = [];

  for (const group of groups) {
    if (!labelIndexByName.has(group.name)) {
      nextLabels.push({ name: group.name, stocks: [...group.stocks] });
      labelIndexByName.set(group.name, nextLabels.length - 1);
      addedLabels.push(group.name);
      addedCount += group.stocks.length;
      labelSummary.push({ name: group.name, total: group.stocks.length, added: group.stocks.length });
    } else {
      const idx = labelIndexByName.get(group.name);
      const target = nextLabels[idx];
      const existingCodes = new Set(target.stocks.map(s => cleanCode(s?.code)));
      let groupAdded = 0;
      for (const stock of group.stocks) {
        const c = cleanCode(stock.code);
        if (existingCodes.has(c)) {
          skippedCount++;
          continue;
        }
        existingCodes.add(c);
        target.stocks.push(stock);
        groupAdded++;
        addedCount++;
      }
      labelSummary.push({ name: group.name, total: target.stocks.length, added: groupAdded });
    }
  }

  const changed = addedLabels.length > 0 || addedCount > 0;
  if (!changed) {
    return {
      changed: false,
      state: baseState,
      prefix,
      dateTag,
      addedLabels,
      addedCount: 0,
      skippedCount,
      labelSummary
    };
  }

  return {
    changed: true,
    state: {
      ...baseState,
      schemaVersion: 3,
      labels: nextLabels,
      revision: (Number(baseState.revision) || 0) + 1,
      updatedAt: nowIso
    },
    prefix,
    dateTag,
    addedLabels,
    addedCount,
    skippedCount,
    labelSummary
  };
}

/**
 * 读取并按日期保存每日推股至 `<rootDir>/data/user-state.json`（自动拆分证据到 `user-favorite-evidence.json`）。
 */
async function saveDailyPicksToFavorites(rootDir, payload = {}) {
  const dataDir = path.join(rootDir, 'data');
  const stateFile = path.join(dataDir, 'user-state.json');
  const evidenceFile = path.join(dataDir, 'user-favorite-evidence.json');
  const loaded = await loadFiles(stateFile, evidenceFile);
  const merged = mergeDailyPicksIntoUserState(loaded.value, payload);
  if (!merged.changed) {
    return {
      saved: false,
      stateFile,
      addedLabels: merged.addedLabels,
      addedCount: 0,
      skippedCount: merged.skippedCount,
      labelSummary: merged.labelSummary,
      revision: merged.state.revision || 0
    };
  }
  const writeRes = await saveFiles(stateFile, evidenceFile, merged.state);
  return {
    saved: true,
    stateFile,
    addedLabels: merged.addedLabels,
    addedCount: merged.addedCount,
    skippedCount: merged.skippedCount,
    labelSummary: merged.labelSummary,
    revision: writeRes.revision,
    evidenceCount: writeRes.evidenceCount
  };
}

async function queueDailyPicks(rootDir,payload){
  const date = String(payload?.todayDate || '').trim();
  if(!/^\d{4}-\d\d-\d\d$/.test(date)) throw new Error('Invalid push date');
  const {groups}=buildDailyFavoriteStocks(payload);
  const dir=path.join(rootDir,'data','push-favorites-inbox');
  await fs.mkdir(dir,{recursive:true});
  const file=path.join(dir,date+'.json');
  const temp=file+'.'+crypto.randomUUID()+'.tmp';
  await fs.writeFile(temp,JSON.stringify({date,groups,payload}));
  let saved=true;
  try{await fs.link(temp,file);}catch(e){if(e.code!=='EEXIST') throw e;saved=false;}
  finally{await fs.unlink(temp).catch(()=>{});}
  const entry=JSON.parse(await fs.readFile(file,'utf8'));
  if(entry.date!==date || !Array.isArray(entry.groups)) throw Error('Invalid frozen push record');
  const safeGroups=Array.isArray(entry?.groups)?entry.groups:groups;
  const total=safeGroups.reduce((n,g)=>n+(Array.isArray(g?.stocks)?g.stocks.length:0),0);
  return {saved,queued:true,payload:entry.payload,addedCount:saved?total:0,skippedCount:saved?0:total,
    labelSummary:safeGroups.map(g=>({name:g.name,total:Array.isArray(g?.stocks)?g.stocks.length:0}))};
}

async function readPushInbox(rootDir){
  const dir=path.join(rootDir,'data','push-favorites-inbox');
  const files=await fs.readdir(dir).catch(e=>{if(e.code==='ENOENT') return [];throw e;});
  const entries=[];
  for(const file of files.filter(f=>/^\d{4}-\d\d-\d\d\.json$/.test(f)).sort()){
    try{
      const parsed=JSON.parse(await fs.readFile(path.join(dir,file),'utf8'));
      if(parsed && typeof parsed==='object' && parsed.date && Array.isArray(parsed.groups)) entries.push(parsed);
    }catch{}
  }
  return entries;
}

function formatFavoriteSaveSummary(resOrSummary) {
  const list = Array.isArray(resOrSummary) ? resOrSummary : (resOrSummary?.labelSummary || []);
  if (!list.length) return '今日无新增收藏标的';
  return list.map(x => `${x.name}(${x.total}只)`).join(' / ');
}

module.exports = {
  queueDailyPicks,readPushInbox,
  formatDateLabelPrefix,
  formatPushLabelName,
  buildDailyFavoriteStocks,
  mergeDailyPicksIntoUserState,
  saveDailyPicksToFavorites,
  formatFavoriteSaveSummary
};
