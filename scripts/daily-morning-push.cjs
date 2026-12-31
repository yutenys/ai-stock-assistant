#!/usr/bin/env node
'use strict';

/**
 * 每日 09:12 盘前统一策略推股（整合 12年三周期融合 + 全市场 WFO 统一三周期 + 自动按日期收藏）。
 *
 * 参数：
 *   --force            忽略非交易日拦截，强制执行一次
 *   --dry-run          仅输出推送 Markdown 与计划收藏分组，不落盘、不推送
 *   --skip-refresh     跳过 cycle-update 刷新，直接使用现有最新收盘快照
 *   --skip-favorites   跳过自动保存到收藏 (`data/user-state.json`)
 *   --no-push          仅执行生成与收藏保存，不调用 Server酱 微信推送接口
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { clock, isTradingDay, getHolidayInfo } = require('../lib/trade-time');
const { loadCachedChinaHolidays, refreshChinaHolidays } = require('../lib/china-holidays');
const { atomicWriteJson } = require('../lib/persistence');
const { dueSessions } = require('../lib/cycle-update');
const { previousDay, morningContext, assess } = require('../lib/morning-context');
const {
  maskSendKey,
  loadPushConfig,
  appendPushHistory,
  sendPushToAllActive,
  formatDailyPicksMarkdown
} = require('../lib/serverchan-max');
const {
  classifyShortT1Regime,
  boardLimitPct,
  DEFAULT_GUARDRAILS
} = require('../lib/short-t1-alpha');
const {
  extractMultiHorizonFeatures
} = require('../lib/multi-horizon-alpha');
const {
  computeOpenReach20,
  scoreUnifiedHorizonCandidate,
  buildUnifiedHorizonPlan,
  rankUnifiedDailyPicks
} = require('../lib/unified-strategy-engine');
const { fetchFundamentalsBatch } = require('../lib/fundamental-fetcher');
const {
  buildDailyFavoriteStocks,
  queueDailyPicks,
  formatFavoriteSaveSummary
} = require('../lib/daily-push-favorites');

const ROOT = path.resolve(__dirname, '..');
const PUSH_ROOT=require('../lib/push-data-root').pushDataRoot();

function appendPushLog(record) {
  const dir = path.join(ROOT, 'logs');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'daily-morning-push.log');
  fs.appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...record })}\n`, 'utf8');
  return file;
}

function loadStaticIndustryMap() {
  const map = new Map();
  const dirFile = path.join(ROOT, 'cache', 'stock-directory.json');
  if (!fs.existsSync(dirFile)) return map;
  try {
    const sd = JSON.parse(fs.readFileSync(dirFile, 'utf8'));
    const list = Array.isArray(sd) ? sd : (sd.data?.stocks || sd.stocks || sd.data || []);
    for (const row of list) {
      const code = String(row?.code || '').slice(-6);
      const ind = String(row?.industry || '').trim();
      if (code && ind && ind !== '-') map.set(code, ind);
    }
  } catch {}
  return map;
}

function loadMultiHorizonLatestTopPicks(prior, topN = 3) {
  const qfqDir = path.join(ROOT, 'data', 'research-qfq-2y');
  const metaPath = path.join(qfqDir, 'meta.json');
  if (!fs.existsSync(metaPath)) {
    return { date: '', regimeLabel: '', picks: { short: [], mid: [], long: [] } };
  }
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const industryMap = loadStaticIndustryMap();
  const files = fs.readdirSync(qfqDir).filter(f => /^\d{2}\.json$/.test(f));

  // First pass: find latest trading date in research-qfq-2y
  let latestDate = '';
  const stocks = [];
  for (const f of files) {
    const obj = JSON.parse(fs.readFileSync(path.join(qfqDir, f), 'utf8'));
    for (const [code, bars] of Object.entries(obj)) {
      const m = meta[code] || {};
      if (m.board === 'bse' || /^(92|8|4)/.test(code)) continue;
      if (/ST|退/i.test(m.name || '')) continue;
      if (!Array.isArray(bars) || bars.length < 80) continue;
      while (bars.length && bars.at(-1)[0]>prior) bars.pop();
      if (bars.length<80) continue;
      const d = bars[bars.length - 1][0];
      if (d > latestDate) latestDate = d;
      stocks.push({ code, name: m.name || code, industry: industryMap.get(String(code).slice(-6)) || '', lim: boardLimitPct(code), bars });
    }
  }
  if (!latestDate) {
    return { date: '', regimeLabel: '', picks: { short: [], mid: [], long: [] } };
  }

  return scoreClose(stocks,latestDate,topN);
}

function scoreClose(stocks,latestDate,topN) {
  let tot = 0, up = 0, lu = 0, ld = 0, retSum = 0;
  const active = [];
  for (const st of stocks) {
    const i = st.i ?? st.bars.length - 1;
    if (i < 61 || i >= st.bars.length || st.bars[i][0] !== latestDate) continue;
    const b = st.bars[i], bp = st.bars[i - 1];
    if (!(b[2] > 0 && b[5] > 0 && bp[5] > 0 && bp[2] > 0)) continue;
    const r1 = b[2] / bp[2] - 1;
    tot++;
    if (r1 > 0) up++;
    if (r1 >= st.lim - 0.005) lu++;
    if (r1 <= -st.lim + 0.005) ld++;
    retSum += r1;
    const amt = b[2] * b[5] * 100;
    if (b[2] < DEFAULT_GUARDRAILS.minPrice || amt < DEFAULT_GUARDRAILS.minAmount) continue;
    active.push({ st, i });
  }

  const regime = classifyShortT1Regime({
    upRatio: tot > 0 ? up / tot : 0.5,
    limitUpRatio: tot > 0 ? lu / tot : 0,
    limitDownRatio: tot > 0 ? ld / tot : 0,
    avgRet: tot > 0 ? retSum / tot : 0
  });

  const buckets = { short: [], mid: [], long: [] };
  const allMidVolCV = [];
  for (const { st, i } of active) {
    const f = extractMultiHorizonFeatures(st.bars, i, { code: st.code });
    if (!f) continue;
    allMidVolCV.push(Number.isFinite(f.volCV20) ? f.volCV20 : 0);
    f.openReach20 = computeOpenReach20(st.bars, i);
    for (const key of ['short', 'mid', 'long']) {
      // For mid batch ranking, defer volCV20 scoring to cross-sectional Z_volCV20 (-0.20 * clip(z, -3, 3))
      // Proven WFO10 +56.9% (DD 13.2%, Sh 1.78) & WFO20 +50.3% (DD 14.4%, Sh 1.61) on 5,079 A-shares
      const sc = scoreUnifiedHorizonCandidate(f, key, regime, key === 'mid' ? { useVolCV: false } : {});
      if (!sc.eligible) continue;
      buckets[key].push({ st, f, sc });
    }
  }

  // Apply strictly causal day-i cross-sectional Z_volCV20 standardization to mid batch (fallback raw volCV20 on small sample)
  if (allMidVolCV.length >= 20 && buckets.mid.length > 0) {
    const mu = allMidVolCV.reduce((s, v) => s + v, 0) / allMidVolCV.length;
    const varSum = allMidVolCV.reduce((s, v) => s + (v - mu) ** 2, 0);
    const sd = Math.sqrt(Math.max(1e-12, varSum / Math.max(1, allMidVolCV.length - 1)));
    for (const entry of buckets.mid) {
      const val = Number.isFinite(entry.f.volCV20) ? entry.f.volCV20 : mu;
      const z = Math.max(-3, Math.min(3, (val - mu) / sd));
      entry.zVolCV20 = Number(z.toFixed(4));
      entry.sc = { ...entry.sc, score: entry.sc.score - 0.20 * z };
    }
  } else if (buckets.mid.length > 0) {
    for (const entry of buckets.mid) {
      const val = Number.isFinite(entry.f.volCV20) ? Math.min(3, Math.max(0, entry.f.volCV20)) : 0;
      entry.sc = { ...entry.sc, score: entry.sc.score - 0.25 * val };
    }
  }

  // 2026-12-31 Wave4B WFO实证: 统一三周期组合 (20/40/40 + DDOnly) FULL10 +96.9% / 2Y20 +69.1% / WFO10 +60.6% / WFO20 +54.2%
  const picks = { short: [], mid: [], long: [] };
  for (const key of ['short', 'mid', 'long']) {
    buckets[key].sort((a, b) => b.sc.score - a.sc.score);
    picks[key] = buckets[key].slice(0, topN).map(({ st, f, sc, zVolCV20 }) => ({
      code: st.code,
      name: st.name,
      industry: st.industry || '',
      rawScore: sc.score,
      plan: {
        ...buildUnifiedHorizonPlan(f, key, regime, sc, { equity: 100000 }),
        swingHigh60: f.swingHigh60 ?? null,
        zVolCV20: zVolCV20 ?? null
      }
    }));
  }

  return { date: latestDate, regimeLabel: regime.label, picks,
    marketStats:tot ? {upRatio:up/tot,limitUpRatio:lu/tot,limitDownRatio:ld/tot,avgRet:retSum/tot} : null };
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const force = args.has('--force');
  const dryRun = args.has('--dry-run');
  const skipRefresh = args.has('--skip-refresh');
  const skipFavorites = args.has('--skip-favorites');
  const noPush = args.has('--no-push');

  const now = clock();
  const todayDate = now.date;
  const config = loadPushConfig(ROOT);
  loadCachedChinaHolidays(ROOT);
  let trading = isTradingDay(todayDate);
  if (trading === null) {
    await refreshChinaHolidays(ROOT, { years: [Number(todayDate.slice(0, 4))], timeoutMs: 5000 }).catch(() => {});
    trading = isTradingDay(todayDate);
  }
  if (!force && config.weekdaysOnly !== false && trading !== true) {
    const info = getHolidayInfo(todayDate);
    const reason = info.isHoliday
      ? `法定节假日休市（${todayDate} ${info.holidayName}）`
      : info.isWeekend
        ? `周末休市（${todayDate}）`
        : `非交易日或交易日历待更新（${todayDate}, trading=${trading}）`;
    appendPushLog({ status: 'skipped', reason, holidayName: info.holidayName || '' });
    console.log(`Skipped morning push: ${reason}.`);
    return;
  }

  if (!dryRun && !noPush && !config.enabled) {
    appendPushLog({ status: 'skipped', reason: 'push-config enabled=false' });
    console.log('Skipped morning push: disabled in data/push-config.json');
    return;
  }

  const cycleFile = path.join(ROOT, 'cache', 'cycle-signals.json');
  const prior=previousDay(todayDate);
  if (!dryRun && !skipRefresh && fs.existsSync(cycleFile)) {
    try {
      const existing = JSON.parse(fs.readFileSync(cycleFile, 'utf8'));
      const due = dueSessions(existing.date).filter(d=>d<=prior);
      if (due.length > 0) {
        console.log(`Refreshing cycle signals for due sessions: ${due.join(', ')}`);
        const r = spawnSync(process.execPath, [path.join(ROOT, 'lib', 'cycle-update.js')], {
          cwd: ROOT,
          encoding: 'utf8',
          timeout: 240000,
          windowsHide: true
        });
        if (r.status !== 0) {
          appendPushLog({ status: 'warn', stage: 'cycle-update', code: r.status, stderr: String(r.stderr || '').slice(0, 400) });
          console.warn(`cycle-update exited with ${r.status}; falling back to latest cached snapshot.`);
        }
      }
    } catch (err) {
      appendPushLog({ status: 'warn', stage: 'cycle-update', error: err.message });
      console.warn(`cycle-update check warning: ${err.message}`);
    }
  }

  let signalDate = '';
  let cycleSession = {};
  if (fs.existsSync(cycleFile)) {
    const cs = JSON.parse(fs.readFileSync(cycleFile, 'utf8'));
    signalDate = cs.sessions?.[prior] ? prior : '';
    cycleSession = cs.sessions?.[signalDate] || {};
  }

  const mh = loadMultiHorizonLatestTopPicks(prior, 12);
  if (mh.date!==prior) {
    mh.date='';
    mh.regimeLabel='';
    mh.marketStats=null;
    mh.picks={};
  }
  const candidates=[...Object.values(cycleSession),...Object.values(mh.picks)].flat();
  const uniqueCodes = [...new Set(candidates.map(r=>String(r.code || '').slice(-6)).filter(c=>/^\d{6}$/.test(c)))];
  const context=await morningContext(ROOT,todayDate,prior,uniqueCodes,config.scheduleTime);
  if (!signalDate) context.summary.push('昨日三周期信号未更新，不沿用旧名单');
  if (!mh.date) context.summary.push('昨日量价库未更新，不沿用旧候选');
  if (context.errors.length && !dryRun) appendPushLog({status:'warn',stage:'morning-news',errors:context.errors});
  const candidateMetaMap = new Map();
  for (const r of candidates) {
    const c = String(r?.code || '').slice(-6);
    if (!/^\d{6}$/.test(c)) continue;
    const prev = candidateMetaMap.get(c) || { code: c, name: '', industry: '', price: null };
    if (!prev.name && r.name) prev.name = r.name;
    if (!prev.industry && r.industry) prev.industry = r.industry;
    if (prev.price === null && Number.isFinite(Number(r.price))) prev.price = Number(r.price);
    candidateMetaMap.set(c, prev);
  }
  let fundamentalsByCode = {};
  try {
    fundamentalsByCode = await fetchFundamentalsBatch(ROOT, [...candidateMetaMap.values()], {
      concurrency: 4,
      timeoutMs: 4500,
      maxTotalMs: 25000
    });
    const okCount = Object.values(fundamentalsByCode).filter(v => v?.available).length;
    context.summary.push(`基本盘核验：${okCount}/${uniqueCodes.length} 只已加载最新财报与估值`);
  } catch (err) {
    if (!dryRun) appendPushLog({ status: 'warn', stage: 'fundamentals', error: err.message || String(err) });
    context.summary.push('基本盘核验：接口暂不可用，按技术/资金口径降级运行');
  }
  let unifiedPicks = rankUnifiedDailyPicks({
    todayDate,
    signalDate,
    cycleSession,
    multiHorizonPicks: mh.picks,
    multiHorizonDate: mh.date,
    regimeLabel: mh.regimeLabel,
    marketStats:mh.marketStats,
    fundamentalsByCode,
    morningAssessment:item=>assess(context,item),
    separateEvidence:true,
    topPerHorizon: 4
  });
  unifiedPicks.brief=context.summary;

  let favResult = null;
  let favoriteSaveSummary = '';
  if (dryRun) {
    const preview = buildDailyFavoriteStocks({
      todayDate,
      signalDate,
      multiHorizonDate: mh.date,
      unifiedDailyPicks: unifiedPicks
    });
    favoriteSaveSummary = `【预览不落盘】${preview.groups.map(g => `${g.name}(${g.stocks.length}只)`).join(' / ') || '无'}`;
  } else if (!skipFavorites && config.autoSaveFavorites !== false) {
    try {
      favResult = await queueDailyPicks(PUSH_ROOT, {
        todayDate,
        signalDate,
        multiHorizonDate: mh.date,
        scheduleTime: config.scheduleTime,
        regimeLabel:mh.regimeLabel,context,
        unifiedDailyPicks: unifiedPicks
      });
      if(!favResult.payload) throw Error('Frozen favorites lack original push payload; refusing a different message');
      unifiedPicks=favResult.payload.unifiedDailyPicks;
      signalDate=favResult.payload.signalDate;
      mh.date=favResult.payload.multiHorizonDate;
      const dupNote = favResult.saved
        ? `（已存入同步收件箱，${favResult.addedCount}只；运行中30秒内导入）`
        : (favResult.queued ? '（已存档，不重复导入）' : '');
      favoriteSaveSummary = formatFavoriteSaveSummary(favResult) + dupNote;
      console.log(`Favorites sync: saved=${favResult.saved}, queued=${favResult.queued}, added=${favResult.addedCount}, skipped=${favResult.skippedCount}, labels=${formatFavoriteSaveSummary(favResult)}`);
    } catch (err) {
      favoriteSaveSummary = `自动收藏失败：${err.message}`;
      appendPushLog({ status: 'warn', stage: 'favorites-save', todayDate, error: err.message || String(err) });
      console.warn(`Favorites sync WARNING: ${err.message || err}`);
      throw err;
    }
  }

  if(!dryRun) await atomicWriteJson(path.join(PUSH_ROOT,'cache','morning',todayDate+'.json'),
    {todayDate,prior,context:favResult?.payload?.context || context,byHorizon:unifiedPicks.byHorizon},{compact:true});
  const message = formatDailyPicksMarkdown({
    todayDate,
    scheduleTime: favResult?.payload?.scheduleTime || config.scheduleTime,
    signalDate,
    cycleSession,
    multiHorizonPicks: mh.picks,
    multiHorizonDate: mh.date,
    regimeLabel: favResult?.payload?.regimeLabel ?? mh.regimeLabel,
    unifiedPicks,
    favoriteSaveSummary
  });

  if (dryRun) {
    console.log(`TITLE: ${message.title}`);
    console.log(`SHORT: ${message.short}`);
    console.log(`TAGS:  ${message.tags}`);
    console.log(`FAVS:  ${favoriteSaveSummary}`);
    console.log('\n--- MARKDOWN BODY ---\n');
    console.log(message.desp);
    return;
  }

  if (noPush) {
    const favSum = favResult ? formatFavoriteSaveSummary(favResult) : '';
    appendPushLog({
      status: 'favorites-only',
      todayDate,
      signalDate,
      multiHorizonDate: mh.date,
      favoritesSaved: Boolean(favResult?.saved),
      favoritesAdded: favResult?.addedCount || 0,
      favoritesSkipped: favResult?.skippedCount || 0,
      favoritesSummary: favSum
    });
    console.log('No-push mode: skipped WeChat delivery.');
    return;
  }

  const pushRes = await sendPushToAllActive(config, {
    title: message.title,
    desp: message.desp,
    short: message.short,
    tags: message.tags
  });

  const favSum = favResult ? formatFavoriteSaveSummary(favResult) : '';
  await appendPushHistory(ROOT, {
    status: pushRes.ok ? 'sent' : (pushRes.sentCount > 0 ? 'partial' : 'failed'),
    source: 'morning-push',
    title: message.title,
    short: message.short,
    desp: message.desp,
    todayDate,
    signalDate,
    multiHorizonDate: mh.date,
    favoritesSummary: favSum,
    sentCount: pushRes.sentCount,
    failedCount: pushRes.failedCount,
    channels: pushRes.results.map(r => ({
      name: r.name,
      keyMasked: r.keyMasked,
      provider: r.provider,
      ok: r.ok,
      statusCode: r.statusCode,
      code: r.code,
      pushid: r.pushid || null,
      readkey: r.readkey || null,
      url: r.url || null,
      error: r.error
    })),
    url: pushRes.results.find(r => r.url)?.url || null,
    error: pushRes.error
  }).catch(() => {});

  const logFile = appendPushLog({
    status: pushRes.ok ? 'sent' : (pushRes.sentCount > 0 ? 'partial' : 'failed'),
    provider: config.provider,
    keyMasked: maskSendKey(config.sendKey),
    sentCount: pushRes.sentCount,
    failedCount: pushRes.failedCount,
    channels: pushRes.results.map(r => ({ name: r.name, keyMasked: r.keyMasked, ok: r.ok, http: r.statusCode, code: r.code, error: r.error })),
    todayDate,
    signalDate,
    multiHorizonDate: mh.date,
    favoritesSaved: Boolean(favResult?.saved),
    favoritesAdded: favResult?.addedCount || 0,
    favoritesSkipped: favResult?.skippedCount || 0,
    favoritesSummary: favResult ? formatFavoriteSaveSummary(favResult) : '',
    error: pushRes.error
  });

  if (!pushRes.ok) {
    console.error(`Push FAILED/PARTIAL (sent=${pushRes.sentCount}, failed=${pushRes.failedCount}): ${pushRes.error}`);
    for (const r of pushRes.results) {
      if (!r.ok) console.error(`  [${r.name}] key=${r.keyMasked} http=${r.statusCode} err=${r.error}`);
    }
    console.error(`Log: ${logFile}`);
    process.exitCode = pushRes.sentCount === 0 ? 1 : 0;
    return;
  }

  console.log(`Push SENT OK (${pushRes.sentCount} channel(s), keys=${pushRes.results.map(r => r.keyMasked).join(',')})`);
  console.log(`Title: ${message.title}`);
  console.log(`Log: ${logFile}`);
}

module.exports={scoreClose};
if (require.main===module) main().catch(err => {
  appendPushLog({ status: 'error', error: err.message || String(err) });
  console.error(err);
  process.exitCode = 1;
});
