#!/usr/bin/env node
'use strict';

/**
 * 每日 09:00 盘前统一策略推股（整合 12年三周期融合 + 全市场 WFO 统一三周期 + 自动按日期收藏）。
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
const { clock, isTradingDay } = require('../lib/trade-time');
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
const {
  buildDailyFavoriteStocks,
  queueDailyPicks,
  formatFavoriteSaveSummary
} = require('../lib/daily-push-favorites');

const ROOT = path.resolve(__dirname, '..');

function appendPushLog(record) {
  const dir = path.join(ROOT, 'logs');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'daily-morning-push.log');
  fs.appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...record })}\n`, 'utf8');
  return file;
}

function loadMultiHorizonLatestTopPicks(prior, topN = 3) {
  const qfqDir = path.join(ROOT, 'data', 'research-qfq-2y');
  const metaPath = path.join(qfqDir, 'meta.json');
  if (!fs.existsSync(metaPath)) {
    return { date: '', regimeLabel: '', picks: { short: [], mid: [], long: [] } };
  }
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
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
      stocks.push({ code, name: m.name || code, lim: boardLimitPct(code), bars });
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
    if (st.bars[i][0] !== latestDate || i < 61) continue;
    const b = st.bars[i], bp = st.bars[i - 1];
    if (!(b[5] > 0 && bp[5] > 0 && bp[2] > 0)) continue;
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
  const lowRiskMode = ['crash-halt', 'panic-recovery', 'weak-rotation'].includes(regime.key) ||
    (regime.key === 'neutral-reversion' && retSum < 0);

  const buckets = { short: [], mid: [], long: [] };
  for (const { st, i } of active) {
    const f = extractMultiHorizonFeatures(st.bars, i, { code: st.code });
    if (!f) continue;
    f.openReach20 = computeOpenReach20(st.bars, i);
    for (const key of ['short', 'mid', 'long']) {
      const sc = scoreUnifiedHorizonCandidate(f, key, regime);
      if (!sc.eligible) continue;
    const returns = [];
    for (let k = Math.max(1, i - 20); k <= i; k += 1) {
      const prev = st.bars[k - 1]?.[2];
      const close = st.bars[k]?.[2];
      if (prev > 0 && close > 0) returns.push(close / prev - 1);
    }
    const downsideRisk = returns.reduce((sum, value) => sum + Math.min(0, value) ** 2, 0);
      buckets[key].push({ st, f, sc });
    buckets[key].at(-1).downsideRisk = downsideRisk;
    }
  }

  const picks = { short: [], mid: [], long: [] };
  for (const key of ['short', 'mid', 'long']) {
    buckets[key].sort((a, b) => {
      if (key === 'mid' && lowRiskMode && a.downsideRisk !== b.downsideRisk) {
        return a.downsideRisk - b.downsideRisk;
      }
      return b.sc.score - a.sc.score;
    });
    picks[key] = buckets[key].slice(0, topN).map(({ st, f, sc }) => ({
      code: st.code,
      name: st.name,
      rawScore: sc.score,
      plan: {
        ...buildUnifiedHorizonPlan(f, key, regime, sc, { equity: 100000 }),
        riskControl: key === 'mid' && lowRiskMode ? 'lowProtect' : null,
        downsideRisk: buckets[key].find(row => row.st.code === st.code)?.downsideRisk ?? null
      }
    }));
  }

  return { date: latestDate, regimeLabel: regime.label, lowRiskMode, picks,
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
  const trading = isTradingDay(todayDate);
  if (!force && trading !== true) {
    appendPushLog({ status: 'skipped', reason: `非交易日或日历待更新 (${todayDate}, trading=${trading})` });
    console.log(`Skipped morning push: ${todayDate} is not a trading day (trading=${trading}).`);
    return;
  }

  const config = loadPushConfig(ROOT);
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
  const context=await morningContext(ROOT,todayDate,prior,[...new Set(candidates.map(r=>r.code))]);
  if (!signalDate) context.summary.push('昨日三周期信号未更新，不沿用旧名单');
  if (!mh.date) context.summary.push('昨日量价库未更新，不沿用旧候选');
  if (context.errors.length && !dryRun) appendPushLog({status:'warn',stage:'morning-news',errors:context.errors});
  const unifiedPicks = rankUnifiedDailyPicks({
    todayDate,
    signalDate,
    cycleSession,
    multiHorizonPicks: mh.picks,
    multiHorizonDate: mh.date,
    regimeLabel: mh.regimeLabel,
    marketStats:mh.marketStats,
    morningAssessment:item=>assess(context,item),
    separateEvidence:true,
    topPerHorizon: 4
  });
  unifiedPicks.brief=context.summary;
  if (!dryRun) {
    const folder=path.join(ROOT,'cache','morning');
    fs.mkdirSync(folder,{recursive:true});
    const file=path.join(folder,todayDate+'.json');
    const tmp=file+'.'+process.pid+'.tmp';
    fs.writeFileSync(tmp,JSON.stringify({todayDate,prior,context,byHorizon:unifiedPicks.byHorizon}));
    fs.renameSync(tmp,file);
  }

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
      favResult = await queueDailyPicks(ROOT, {
        todayDate,
        signalDate,
        multiHorizonDate: mh.date,
        unifiedDailyPicks: unifiedPicks
      });
      favoriteSaveSummary = formatFavoriteSaveSummary(favResult) + (favResult.saved ? `（已存入同步收件箱，${favResult.addedCount}只；运行中30秒内导入）` : '（已存档，不重复导入）');
      console.log(`Favorites sync: saved=${favResult.saved}, added=${favResult.addedCount}, skipped=${favResult.skippedCount}, labels=${formatFavoriteSaveSummary(favResult)}, revision=${favResult.revision}`);
    } catch (err) {
      favoriteSaveSummary = `自动收藏失败：${err.message}`;
      appendPushLog({ status: 'warn', stage: 'favorites-save', todayDate, error: err.message || String(err) });
      console.warn(`Favorites sync WARNING: ${err.message || err}`);
    }
  }

  const message = formatDailyPicksMarkdown({
    todayDate,
    signalDate,
    cycleSession,
    multiHorizonPicks: mh.picks,
    multiHorizonDate: mh.date,
    regimeLabel: mh.regimeLabel,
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
