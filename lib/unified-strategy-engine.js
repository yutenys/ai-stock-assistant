'use strict';

/**
 * 统一全策略融合引擎 (Unified Strategy Engine — v1)
 *
 * 将本项目 6 套独立策略模块收敛为单一来源真理（Single Source of Truth）：
 *   1. `cycle12y`          — 12年三周期融合模型 (`cycle-signals.json`: 1-shallow / 20-lotReserve / 60-reserve)
 *   2. `wfoHorizon`        — 全市场 WFO 三周期量化引擎 (`lib/multi-horizon-alpha.js` + 12Y-R19 openReach20 实证加成)
 *   3. `shortRebound`      — 短线修复影子 R1/R2/R3 (`lib/short-rebound.js`)
 *   4. `strategyRegistry`  — 经典策略平台 7 套策略 (`lib/strategy-platform.js`)
 *   5. `composite10d`      — 10 维综合研究分 + 模块龙头定位 (`lib/composite-analysis.js`)
 *   6. `ictPaRisk`         — ICT/PA 因果结构、空间 R、双上限仓位、回撤降档与 2 次连亏冷静期 (`lib/ict-pa-structure.js`)
 *
 * 2026-12-30 全市场 5,079 股零未来函数消融验证（Conservative Stop-First, Amb=0）：
 *   - 采纳 `short` + 12Y-R19 `openReach20 >= 4` (+0.10 排序加成):
 *       WFO10: +29.2% -> +39.1% (Win 54.3% -> 57.2%)
 *       WFO20: +7.3%  -> +25.8% (Win 53.1% -> 56.6%, DD 29.2% -> 23.3%, Sh 0.35 -> 0.75)
 *       FULL10: +91.6% -> +96.1% (Win 59.4% -> 60.6%, Amb=0)
 *   - 保持 `mid` M0 (T+15 TP8%): WFO10 +61.7% / WFO20 +56.4% / FULL10 +129.3% / Amb=0
 *   - 保持 `long` L0 (T+60 P10%+TP30%): FULL10 +71.1% Win 73.9% / WFO10 Win 71.0% / Amb=0
 *   - 推荐三周期组合权重: 30% 短线 / 35% 中线 / 35% 长线 (配合 20 日滚动回撤降档 FULL DD 14.7%, 2Y DD 13.3%, Sh 1.83/1.61)
 *   - 诚实剔除未通过 WFO 样本外验证的假设: S2 reboundR1R2、M2 R24_cool_R2、L1 R24_downRatio、L2 partial8_25
 */

const {
  HORIZON_PROFILES,
  summarizeMicrostructure,
  extractMultiHorizonFeatures,
  resolveHorizonResistance,
  scoreHorizonCandidate,
  buildHorizonPlan,
  evaluateAllHorizons
} = require('./multi-horizon-alpha');
const { classifyShortT1Regime } = require('./short-t1-alpha');
const {
  computeCostAdjustedSpaceRR,
  computeDualCapPositionSize,
  evaluateRetryCooldown,
  evaluateRollingDrawdownThrottle,
  buildReviewLedgerEntry
} = require('./ict-pa-structure');
const { evaluateFundamentals } = require('./fundamental-analysis');

const UNIFIED_STRATEGY_VERSION = 'unified-strategy-v1';

const UNIFIED_PORTFOLIO_WEIGHTS = Object.freeze({
  short: 0.20,
  mid: 0.40,
  long: 0.40
});

const UNIFIED_HORIZON_PROFILES = Object.freeze({
  short: Object.freeze({
    ...HORIZON_PROFILES.short,
    label: '短线 T+5（R19低开可达增强）',
    modelType: 'unified-short-r19-openreach',
    openReach20Threshold: 4,
    openReach20Bonus: 0.10,
    shallowWeakCloseTpPct: 0.015,
    portfolioWeight: UNIFIED_PORTFOLIO_WEIGHTS.short
  }),
  shortHighWin: Object.freeze({
    ...HORIZON_PROFILES.shortHighWin,
    label: '短线 T+1/T+3（低吸高胜率版）',
    portfolioWeight: 0
  }),
  mid: Object.freeze({
    ...HORIZON_PROFILES.mid,
    label: '中线 T+15（M0+volCV20 筹码稳定核心）',
    modelType: 'unified-mid-m0-volcv20',
    volCVWeight: 0.25,
    portfolioWeight: UNIFIED_PORTFOLIO_WEIGHTS.mid
  }),
  long: Object.freeze({
    ...HORIZON_PROFILES.long,
    label: '长线 T+60（L3b+理想反转分批核心）',
    modelType: 'unified-long-l3b-idealrev',
    minSpaceRR: 0.5,
    idealRevWeight: 0.8,
    portfolioWeight: UNIFIED_PORTFOLIO_WEIGHTS.long
  })
});

const HORIZON_NAMES = Object.freeze({
  short: '短线',
  mid: '中线',
  long: '长线'
});

function finite(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function clamp(v, lo = 0, hi = 100) {
  return Math.max(lo, Math.min(hi, v));
}

function round(v, d = 4) {
  const n = finite(v);
  return n === null ? null : Number(n.toFixed(d));
}

function cleanCode(code) {
  const s = String(code || '').replace(/\D/g, '');
  return s.length >= 6 ? s.slice(-6) : String(code || '').trim();
}

/**
 * 零未来函数计算近 20 日开盘低开可达次数（灵感来自 12Y-R19 openingReachRank）。
 * 统计 bars[max(1, i-19)..i] 中 (open / prevClose) * 1.002 <= 0.99 的天数。
 */
function computeOpenReach20(bars, i = (Array.isArray(bars) ? bars.length - 1 : -1)) {
  if (!Array.isArray(bars) || i < 1 || i >= bars.length) return 0;
  const readOpen = b => Array.isArray(b) ? Number(b[1]) : Number(b?.open);
  const readClose = b => Array.isArray(b) ? Number(b[2]) : Number(b?.close);
  let count = 0;
  const start = Math.max(1, i - 19);
  for (let k = start; k <= i; k++) {
    const pc = readClose(bars[k - 1]);
    const op = readOpen(bars[k]);
    if (pc > 0 && op > 0 && (op / pc) * 1.002 <= 0.99) count++;
  }
  return count;
}

/**
 * 统一三周期候选打分（直接由回测脚本与生产脚本共同调用，零漂移）。
 */
function scoreUnifiedHorizonCandidate(f, horizonKey, regime = null, params = {}) {
  const baseKey = horizonKey === 'shortHighWin' ? 'shortHighWin' : horizonKey;
  const base = scoreHorizonCandidate(f, baseKey, regime, params);
  if (!base.eligible) return { ...base, openReach20BonusApplied: 0, version: UNIFIED_STRATEGY_VERSION };

  let openReachBonus = 0;
  if (horizonKey === 'short') {
    const prof = UNIFIED_HORIZON_PROFILES.short;
    const reach = finite(f.openReach20);
    if (reach !== null && reach >= (params.openReach20Threshold ?? prof.openReach20Threshold)) {
      openReachBonus = params.openReach20Bonus ?? prof.openReach20Bonus;
    }
  }
  return {
    ...base,
    score: base.score + openReachBonus,
    baseScore: base.score,
    openReach20BonusApplied: openReachBonus,
    version: UNIFIED_STRATEGY_VERSION
  };
}

/**
 * 统一三周期可执行交易计划生成（附带空间 R、双上限仓位及 S14 复盘模板）。
 */
function buildUnifiedHorizonPlan(f, horizonKey, regime, scored, opts = {}) {
  const plan = buildHorizonPlan(f, horizonKey, regime, scored, opts);
  if (!plan) return null;
  const prof = UNIFIED_HORIZON_PROFILES[horizonKey] || HORIZON_PROFILES[horizonKey];
  const openReachBonus = finite(scored?.openReach20BonusApplied) ?? 0;
  const exitRule = horizonKey === 'short'
    ? `目标${plan.targetPrice}(+${(plan.limitTakeProfitPct * 100).toFixed(0)}%)或T+${plan.holdDays}收盘退出；若首日收盘轻亏/收在下半部则收紧目标至+1.5%(R19自适应)，硬止损${plan.invalidationPrice}(-${(plan.stopLossPct * 100).toFixed(0)}%)`
    : plan.exitRule;
  return {
    ...plan,
    version: UNIFIED_STRATEGY_VERSION,
    modelType: prof?.modelType || plan.modelType,
    openReach20: finite(f.openReach20),
    openReach20BonusApplied: openReachBonus,
    exitRule
  };
}

/**
 * 将 `abnormalMovement` 规范化为三态政策异动信息：triggered / near / none。
 */
function normalizePolicyAnomaly(abnormalMovement) {
  if (!abnormalMovement || typeof abnormalMovement !== 'object') {
    return { status: 'none', active: false, summary: '' };
  }
  const triggered = abnormalMovement.policyStatus === 'triggered'
    || abnormalMovement.badgeTone === 'policy-triggered'
    || abnormalMovement.severity === 'high'
    || abnormalMovement.policyAnomaly?.triggered === true
    || (abnormalMovement.active === true && abnormalMovement.level === 'severe');
  const near = !triggered && (
    abnormalMovement.policyStatus === 'near'
    || abnormalMovement.badgeTone === 'policy-near'
    || abnormalMovement.severity === 'warn'
    || abnormalMovement.near === true
    || abnormalMovement.active === true && (abnormalMovement.policyOnly || abnormalMovement.schema === 'policy-risk-v1')
  );
  return {
    status: triggered ? 'triggered' : near ? 'near' : 'none',
    active: triggered || near,
    summary: String(abnormalMovement.summary || abnormalMovement.primaryType || '').trim()
  };
}

/**
 * 统一评估单只股票在全部 6 大策略引擎下的共振结论、风险闸门与可执行计划。
 */
function evaluateUnifiedStrategy({
  code = '',
  name = '',
  quote = {},
  bars = null,
  marketStats = null,
  cycleMatch = null,
  multiHorizon = null,
  shortRebound = null,
  strategyEvaluations = null,
  composite = null,
  abnormalMovement = null,
  moduleLeaderProfile = null,
  fundFlow = null,
  news = null,
  riskProfile = null,
  portfolioRisk = null,
  fundamental = null,
  financialAnalysis = null,
  opts = {}
} = {}) {
  const c = cleanCode(code || quote?.code);
  const regime = classifyShortT1Regime(marketStats || {});

  // Ensure multiHorizon is available if bars are supplied
  let mh = multiHorizon;
  if (!mh && Array.isArray(bars) && bars.length >= 61) {
    mh = evaluateAllHorizons({
      bars,
      code: c,
      quote,
      marketStats,
      fundFlow,
      news,
      opts
    });
  }

  // Enrich short openReach20 bonus if bars are available
  const openReach20 = Array.isArray(bars) && bars.length >= 21 ? computeOpenReach20(bars) : null;
  if (mh && mh.short && openReach20 !== null && openReach20 >= 4 && mh.short.eligible && mh.short.plan) {
    const bonus = UNIFIED_HORIZON_PROFILES.short.openReach20Bonus;
    const nextRaw = round((mh.short.rawScore ?? 0) + bonus, 4);
    const nextScore = clamp(Number((50 + Math.max(-45, Math.min(48, nextRaw * 25))).toFixed(1)), 5, 98);
    const nextMh = {
      ...mh,
      short: {
        ...mh.short,
        rawScore: nextRaw,
        score: nextScore,
        plan: {
          ...mh.short.plan,
          rawScore: nextRaw,
          score: nextScore,
          openReach20,
          openReach20BonusApplied: bonus
        }
      }
    };
    let bestH = null;
    let bestS = -Infinity;
    for (const hk of ['short', 'mid', 'long']) {
      if (nextMh[hk]?.eligible && Number.isFinite(nextMh[hk]?.score) && nextMh[hk].score > bestS) {
        bestS = nextMh[hk].score;
        bestH = hk;
      }
    }
    if (bestH) nextMh.bestHorizon = bestH;
    mh = nextMh;
  }

  // --- Engine 1: 12Y 3-Cycle Fusion ---
  const cShort = cycleMatch?.short || cycleMatch?.['1'] || null;
  const cMid = cycleMatch?.mid || cycleMatch?.['20'] || null;
  const cLong = cycleMatch?.long || cycleMatch?.['60'] || null;
  const cycleMatchedHorizons = [
    cShort ? 'short' : null,
    cMid ? 'mid' : null,
    cLong ? 'long' : null
  ].filter(Boolean);
  const cycleAvailable = cycleMatch !== null && cycleMatch !== undefined;
  const cycleVote = cycleMatchedHorizons.length > 0 ? 'bullish' : (cycleAvailable ? 'neutral' : 'unavailable');
  const cyclePickObj = cShort || cMid || cLong || null;

  // --- Engine 2: WFO Multi-Horizon Alpha ---
  const wfoAvailable = Boolean(mh && typeof mh === 'object');
  const wfoEligibleHorizons = wfoAvailable
    ? ['short', 'mid', 'long'].filter(k => mh[k]?.eligible)
    : [];
  const wfoVote = wfoEligibleHorizons.length > 0 ? 'bullish' : (wfoAvailable ? 'neutral' : 'unavailable');

  // --- Engine 3: Short Rebound (R1/R2/R3) ---
  const srAvailable = Boolean(shortRebound && typeof shortRebound === 'object');
  const srBearish = srAvailable && ['invalid', 'overheated'].includes(shortRebound.state);
  const srBullish = srAvailable && shortRebound.matched === true && !srBearish;
  const srVote = srBullish ? 'bullish' : srBearish ? 'bearish' : (srAvailable ? 'neutral' : 'unavailable');

  // --- Engine 4: Classic Strategy Platform (7 strategies) ---
  const stratList = Array.isArray(strategyEvaluations) ? strategyEvaluations : [];
  const stratMatched = stratList.filter(s => s && s.matched && !String(s.id || '').endsWith('-shadow'));
  const stratAvailable = stratList.length > 0;
  const stratVote = stratMatched.length > 0 ? 'bullish' : (stratAvailable ? 'neutral' : 'unavailable');

  // --- Engine 5: 10D Composite Research Score + Module Leader ---
  const compScores = composite?.scores || null;
  const compVals = compScores
    ? ['短线', '波段', '中长线'].map(k => finite(compScores[k]?.score)).filter(v => v !== null)
    : [];
  const compMax = compVals.length > 0 ? Math.max(...compVals) : null;
  const leaderAdj = clamp(finite(moduleLeaderProfile?.scoreAdjustment) ?? 0, -6, 6);
  const compAvailable = compMax !== null;
  const compVote = compAvailable
    ? (compMax >= 62 ? 'bullish' : compMax <= 42 ? 'bearish' : 'neutral')
    : 'unavailable';

  // --- Engine 6: ICT/PA Structure & Space-R Risk ---
  const activeMhPlan = (mh?.bestHorizon && mh[mh.bestHorizon]?.plan)
    || ['short', 'mid', 'long'].map(k => mh?.[k]?.plan).find(Boolean)
    || null;
  const ict = activeMhPlan?.ictPa || shortRebound?.ictPaSummary || null;
  const spaceRR = activeMhPlan?.spaceRR || (shortRebound?.ictPaSummary?.rrToNearest != null
    ? { valid: true, rrToNearest: shortRebound.ictPaSummary.rrToNearest, spaceSufficient: shortRebound.ictPaSummary.rrToNearest >= 1.0 }
    : null);
  const ictWarnings = [];
  if (ict?.downwardChannel) ictWarnings.push('下跌通道压制');
  if (ict?.supportFatigue) ictWarnings.push('支撑4次以上衰减');
  if (ict?.sweepState === 'no-reaction-stall') ictWarnings.push('扫低后无反应停滞');
  if (spaceRR?.valid && spaceRR.spaceSufficient === false) ictWarnings.push(`空间R偏紧(${Number(spaceRR.rrToNearest).toFixed(2)}R)`);
  const ictBullish = Boolean(ict && (ict.sweepState === 'swept-reclaim' || ict.sweepState === 'follow-through' || ict.ifvgReclaimed));
  const ictAvailable = Boolean(ict || spaceRR);
  const ictVote = ictAvailable
    ? (ictWarnings.length >= 2 ? 'bearish' : ictBullish && ictWarnings.length === 0 ? 'bullish' : 'neutral')
    : 'unavailable';

  // --- Engine 7: Stock Fundamentals (5 Pillars + F-Score + Landmines) ---
  const fundamentalProfile = (fundamental && typeof fundamental === 'object')
    ? fundamental
    : (financialAnalysis
      ? evaluateFundamentals({
        financialAnalysis,
        quote,
        industry: moduleLeaderProfile?.moduleName || quote?.industry || '',
        name: name || quote?.name || '',
        riskProfile
      })
      : null);
  const fundAvailable = Boolean(fundamentalProfile && fundamentalProfile.available);
  const fundHasHard = Boolean(fundAvailable && fundamentalProfile.landmines?.hasHard);

  // --- Unified Hard Risk Gates ---
  const hardBlocks = [];
  const softWarnings = [];
  let exposureMultiplier = 1.0;

  if (fundHasHard) {
    hardBlocks.push(`基本盘硬排雷（${(fundamentalProfile.landmines?.hard || [])[0] || '重大财务风险'}）`);
  }

  const anomaly = normalizePolicyAnomaly(abnormalMovement);
  if (anomaly.status === 'triggered') {
    hardBlocks.push(`政策监控异动已触发${anomaly.summary ? `（${anomaly.summary}）` : ''}`);
  } else if (anomaly.status === 'near') {
    softWarnings.push(`临近政策异动${anomaly.summary ? `（${anomaly.summary}）` : ''}`);
    exposureMultiplier *= 0.6;
  }

  const newsSent = String(news?.signal || news?.sentiment || news?.label || '');
  if (newsSent === '偏谨慎' || news?.cautious === true) {
    hardBlocks.push('近期存在谨慎风险舆情');
  }
  if (riskProfile?.status === 'risk') {
    hardBlocks.push(`公司高风险拦截${riskProfile.summary ? `（${riskProfile.summary}）` : ''}`);
  }

  // Soft warnings from ICT/PA
  if (ictWarnings.length > 0) {
    softWarnings.push(...ictWarnings);
    if (ictWarnings.length >= 2) exposureMultiplier *= 0.8;
  }
  const microstructure = Array.isArray(bars) && bars.length >= 21
    ? summarizeMicrostructure(bars, bars.length - 1, { openReach20 })
    : null;
  if (microstructure && Array.isArray(microstructure.riskFlags)) {
    for (const flag of microstructure.riskFlags) {
      if (!softWarnings.includes(flag)) softWarnings.push(flag);
    }
  }
  if (regime.crashWarning) {
    softWarnings.push('大盘系统恐慌警示（严格按低吸限价与止损执行）');
  }
  if (srBearish) {
    softWarnings.push(`短线修复结构${shortRebound.state === 'overheated' ? '过热禁追' : '失效'}`);
  }

  // Portfolio-level DD throttle & 2-strike retry cooldown (optional live state)
  let ddThrottle = null;
  let retryCooldown = null;
  if (portfolioRisk && typeof portfolioRisk === 'object') {
    if (Array.isArray(portfolioRisk.dailyPnlSeries) && portfolioRisk.dailyPnlSeries.length > 0) {
      ddThrottle = evaluateRollingDrawdownThrottle(portfolioRisk.dailyPnlSeries, {
        window: 20,
        losingDayRatioThreshold: 0.5,
        throttleScale: 0.5
      });
      if (ddThrottle.throttled) {
        softWarnings.push('组合近20日回撤降档(0.5x仓位)');
        exposureMultiplier *= ddThrottle.exposureScale;
      }
    }
    if (Array.isArray(portfolioRisk.tradeHistory) && portfolioRisk.tradeHistory.length > 0) {
      retryCooldown = evaluateRetryCooldown(portfolioRisk.tradeHistory, {
        code: c,
        asOfDate: portfolioRisk.asOfDate || quote?.tradeDate || '',
        maxConsecutiveStops: 2,
        cooldownTradingDays: 5
      });
      if (retryCooldown.blocked) {
        hardBlocks.push(`该股连续止损${retryCooldown.consecutiveStops}次，冷静期禁重入`);
      }
    }
  }

  if (hardBlocks.length > 0) exposureMultiplier = 0;
  exposureMultiplier = Number(exposureMultiplier.toFixed(2));

  // --- Unified Recommended Horizon ---
  const resonanceHorizons = cycleMatchedHorizons.filter(k => wfoEligibleHorizons.includes(k));
  const recommendedHorizon = resonanceHorizons[0]
    || (cycleMatchedHorizons[0] || null)
    || (mh?.bestHorizon && ['short', 'mid', 'long'].includes(mh.bestHorizon) ? mh.bestHorizon : wfoEligibleHorizons[0] || null);
  const recommendedHorizonLabel = recommendedHorizon ? HORIZON_NAMES[recommendedHorizon] : '待定';

  // Fundamental vote & horizon-aware adjustment (must come after recommendedHorizon)
  const activeFundFit = fundAvailable
    ? (fundamentalProfile.horizonFit?.[recommendedHorizon || 'mid'] || fundamentalProfile.horizonFit?.mid || null)
    : null;
  const fundVote = !fundAvailable
    ? 'unavailable'
    : (fundHasHard || (activeFundFit?.score != null && activeFundFit.score < 45))
      ? 'bearish'
      : ((activeFundFit?.score != null && activeFundFit.score >= 66) || (recommendedHorizon === 'short' && !fundHasHard && (fundamentalProfile.score ?? 0) >= 62))
        ? 'bullish'
        : 'neutral';
  if (fundAvailable && !fundHasHard) {
    const softList = Array.isArray(fundamentalProfile.landmines?.soft) ? fundamentalProfile.landmines.soft : [];
    for (const w of softList.slice(0, 2)) {
      if (!softWarnings.includes(w)) softWarnings.push(w);
    }
    if ((recommendedHorizon === 'mid' || recommendedHorizon === 'long') && activeFundFit?.exposureMultiplier < 1) {
      exposureMultiplier = Number((exposureMultiplier * activeFundFit.exposureMultiplier).toFixed(2));
    }
  }

  // --- Engine Registry Output ---
  const engines = [
    {
      key: 'cycle12y',
      label: '12Y三周期融合',
      vote: cycleVote,
      core: true,
      detail: cycleMatchedHorizons.length > 0
        ? `入选${cycleMatchedHorizons.map(k => HORIZON_NAMES[k]).join('/')}` + (cyclePickObj?.bid ? ` · 限价¥${Number(cyclePickObj.bid).toFixed(2)}` : '')
        : (cycleAvailable ? '未入选前四' : '待加载')
    },
    {
      key: 'wfoHorizon',
      label: 'WFO三周期',
      vote: wfoVote,
      core: true,
      detail: wfoEligibleHorizons.length > 0
        ? `准入${wfoEligibleHorizons.map(k => HORIZON_NAMES[k]).join('/')}` + (openReach20 !== null && openReach20 >= 4 ? ` · 低开可达${openReach20}/20` : '')
        : (wfoAvailable ? '暂未达标' : '历史不足')
    },
    {
      key: 'shortRebound',
      label: '短线修复R1-3',
      vote: srVote,
      core: false,
      detail: srAvailable
        ? (srBullish ? `${shortRebound.route || ''} ${shortRebound.type || '修复结构'}`.trim() : srBearish ? `状态:${shortRebound.state}` : '未形成')
        : '未评估'
    },
    {
      key: 'strategyRegistry',
      label: '经典策略平台',
      vote: stratVote,
      core: false,
      detail: stratAvailable
        ? (stratMatched.length > 0 ? `命中${stratMatched.length}套(${stratMatched.slice(0, 2).map(s => s.id).join('/')})` : '无命中')
        : '未评估'
    },
    {
      key: 'composite10d',
      label: '10维综合分',
      vote: compVote,
      core: false,
      detail: compAvailable
        ? `最高${compMax}分${moduleLeaderProfile?.role ? ` · ${moduleLeaderProfile.role}` : ''}`
        : '待核验'
    },
    {
      key: 'ictPaRisk',
      label: 'ICT/PA风控',
      vote: ictVote,
      core: false,
      detail: ictAvailable
        ? (ictWarnings.length > 0 ? `提示${ictWarnings.length}项` : ictBullish ? '扫低收回/结构强' : '结构中性')
        : '待计算'
    },
    {
      key: 'fundamental',
      label: '基本盘诊断',
      vote: fundVote,
      core: false,
      detail: fundAvailable
        ? `${fundamentalProfile.gradeCode || '--'}(${fundamentalProfile.score ?? '--'}分)${fundamentalProfile.fScore?.available >= 3 ? ` · F${fundamentalProfile.fScore.score}/${fundamentalProfile.fScore.available}` : ''}${activeFundFit?.verdict ? ` · ${activeFundFit.verdict}` : ''}`
        : '待核验'
    }
  ];

  const availableEngineCount = engines.filter(e => e.vote !== 'unavailable').length;
  const bullishEngineCount = engines.filter(e => e.vote === 'bullish').length;
  const bearishEngineCount = engines.filter(e => e.vote === 'bearish').length;
  const coreBullishCount = engines.filter(e => e.core && e.vote === 'bullish').length;
  const consensusRatio = availableEngineCount > 0 ? Number((bullishEngineCount / availableEngineCount).toFixed(2)) : 0;

  // --- Unified Score (0..100) ---
  let baseScore = 45;
  if (wfoAvailable && activeMhPlan?.score != null) {
    baseScore = activeMhPlan.score * 0.55 + 45 * 0.45;
  } else if (compAvailable) {
    baseScore = compMax * 0.7 + 45 * 0.3;
  }
  if (cycleMatchedHorizons.length > 0) baseScore += 14 + (cyclePickObj?.flowVote === 1 ? 4 : cyclePickObj?.flowVote === -1 ? -3 : 0);
  if (resonanceHorizons.length > 0) baseScore += 10;
  if (srBullish) baseScore += 6;
  if (srBearish) baseScore -= 10;
  if (stratMatched.length > 0) baseScore += Math.min(8, stratMatched.length * 4);
  if (ictBullish) baseScore += 4;
  if (activeFundFit && Number.isFinite(activeFundFit.scoreDelta)) baseScore += activeFundFit.scoreDelta;
  baseScore += leaderAdj * 0.8;
  baseScore -= ictWarnings.length * 3;
  if (anomaly.status === 'near') baseScore -= 10;
  if (hardBlocks.length > 0) baseScore = Math.min(baseScore - 25, 35);
  const unifiedScore = Number(clamp(baseScore, 5, 98).toFixed(1));

  // --- Consensus Tier & Action Verdict ---
  let consensusTier = 'observe';
  let consensusLabel = '观察等待';
  let actionVerdict = '仅观察';
  if (hardBlocks.length > 0) {
    consensusTier = 'risk-blocked';
    consensusLabel = '风控拦截';
    actionVerdict = '风控回避';
  } else if (coreBullishCount >= 2 || (bullishEngineCount >= 3 && (cycleVote === 'bullish' || wfoVote === 'bullish'))) {
    consensusTier = 'strong-resonance';
    consensusLabel = '多策略强共振';
    actionVerdict = '优选低吸';
  } else if (cycleVote === 'bullish' || wfoVote === 'bullish' || srBullish || stratMatched.length >= 2) {
    consensusTier = 'single-qualified';
    consensusLabel = '单引擎精选';
    actionVerdict = '计划跟踪';
  }

  // --- Unified Executable Plan ---
  let executionPlan = null;
  const matchedCycleForRec = recommendedHorizon === 'short' ? cShort
    : recommendedHorizon === 'mid' ? cMid
      : recommendedHorizon === 'long' ? cLong
        : cyclePickObj;
  const matchedWfoForRec = recommendedHorizon && mh?.[recommendedHorizon]?.plan ? mh[recommendedHorizon].plan : activeMhPlan;

  if (matchedWfoForRec || matchedCycleForRec) {
    const refClose = finite(matchedCycleForRec?.price) ?? finite(quote?.price) ?? finite(matchedWfoForRec?.entryReferencePrice);
    const rawBid = finite(matchedCycleForRec?.bid);
    const limitBid = rawBid !== null && rawBid > 0 ? rawBid : null;
    const entryRef = limitBid ?? finite(matchedWfoForRec?.entryReferencePrice) ?? refClose;
    const entryLow = limitBid ? Number((limitBid * 0.99).toFixed(2)) : (matchedWfoForRec?.entryLow ?? (entryRef ? Number((entryRef * 0.99).toFixed(2)) : null));
    const entryHigh = limitBid ?? (matchedWfoForRec?.entryHigh ?? (entryRef ? Number((entryRef * 1.008).toFixed(2)) : null));
    const hKey = recommendedHorizon || matchedWfoForRec?.horizonKey || 'short';
    const prof = UNIFIED_HORIZON_PROFILES[hKey] || HORIZON_PROFILES.short;
    const stopPct = matchedWfoForRec?.stopLossPct ?? prof.stopLossPct;
    const tpPct = matchedWfoForRec?.limitTakeProfitPct ?? prof.limitTakeProfitPct;
    const partialPct = matchedWfoForRec?.partialTakeProfitPct ?? prof.partialTakeProfitPct ?? null;
    const invalidationPrice = entryRef ? Number((entryRef * (1 - stopPct)).toFixed(2)) : null;
    const targetPrice = entryRef ? Number((entryRef * (1 + tpPct)).toFixed(2)) : null;
    const partialTargetPrice = entryRef && partialPct !== null ? Number((entryRef * (1 + partialPct)).toFixed(2)) : null;

    const equity = finite(opts.equity) ?? 100000;
    const riskBudgetPct = (finite(opts.riskBudgetPct) ?? 0.015) * Math.max(0, exposureMultiplier);
    const lotSize = /^68[89]/.test(c) ? 200 : 100;
    const slotW = (prof.portfolioWeight || 0.33) / (prof.maxPositions || 6);
    const riskSizing = entryRef && invalidationPrice && entryRef > invalidationPrice
      ? computeDualCapPositionSize({
        equity,
        cashAvailable: finite(opts.cashAvailable) ?? equity,
        riskBudgetPct,
        entryPrice: entryRef,
        invalidationPrice,
        lotSize,
        buyFeeRate: 0.0003,
        roundTripCostPerShare: entryRef * 0.002,
        maxSlotWeight: exposureMultiplier > 0 ? Math.max(0.05, slotW * 3 * exposureMultiplier) : 0
      })
      : null;

    const effResistance = resolveHorizonResistance(
      { ictPa: matchedWfoForRec?.ictPa || null, swingHigh60: matchedWfoForRec?.swingHigh60 ?? null },
      hKey,
      entryRef,
      targetPrice
    );
    const effSpaceRR = entryRef && invalidationPrice
      ? computeCostAdjustedSpaceRR({
        entryPrice: entryRef,
        invalidationPrice,
        nearestResistance: effResistance,
        roundTripCostPerShare: entryRef * 0.002,
        minRR: 1.0
      })
      : spaceRR;

    executionPlan = {
      horizonKey: hKey,
      horizonLabel: HORIZON_NAMES[hKey] || hKey,
      holdDays: matchedWfoForRec?.holdDays ?? prof.holdDays,
      entryMode: limitBid ? 'cycle-limit' : (matchedWfoForRec?.entryMode || 'open'),
      entryReferencePrice: entryRef,
      entryLow,
      entryHigh,
      limitBid,
      targetPrice,
      partialTargetPrice,
      partialTakeProfitPct: partialPct,
      limitTakeProfitPct: tpPct,
      invalidationPrice,
      stopLossPct: stopPct,
      swingHigh60: finite(matchedWfoForRec?.swingHigh60),
      volCV20: finite(matchedWfoForRec?.volCV20),
      idealRevAmt20: finite(matchedWfoForRec?.idealRevAmt20),
      spaceRR: effSpaceRR,
      riskSizing,
      sourceEngines: [
        cycleMatchedHorizons.length > 0 ? '12Y融合' : null,
        wfoEligibleHorizons.length > 0 ? 'WFO三周期' : null,
        srBullish ? `修复${shortRebound.route || ''}`.trim() : null,
        stratMatched.length > 0 ? '策略平台' : null
      ].filter(Boolean)
    };
    if (hKey === 'mid' && matchedWfoForRec?.riskControl === 'lowProtect') {
      executionPlan.riskControl = 'lowProtect';
      executionPlan.protectionRule = '收盘盈利达到初始风险距离后，下一交易日起将保护位上移至成本附近；当日不追高、不盘中改止损';
    }
    executionPlan.reviewTemplate = buildReviewLedgerEntry({
      ...executionPlan,
      version: UNIFIED_STRATEGY_VERSION,
      regime: regime.key,
      ictPa: matchedWfoForRec?.ictPa || null,
      code: c,
      asOfDate: quote?.tradeDate || matchedWfoForRec?.asOfDate || null
    }, { filled: false }, {});
  }

  const summaryParts = [
    `${consensusLabel}(${unifiedScore}分)`,
    recommendedHorizon ? `主周期:${recommendedHorizonLabel}` : '',
    `多头${bullishEngineCount}/${availableEngineCount}引擎`,
    hardBlocks.length > 0 ? `拦截:${hardBlocks[0]}` : '',
    !hardBlocks.length && softWarnings.length > 0 ? `提示:${softWarnings.slice(0, 2).join('/')}` : '',
    exposureMultiplier < 1 && exposureMultiplier > 0 ? `仓位系数${exposureMultiplier}x` : ''
  ].filter(Boolean);

  const actionCard = {
    verdict: actionVerdict,
    consensusTier,
    consensusLabel,
    unifiedScore,
    recommendedHorizon: recommendedHorizonLabel,
    holdDays: executionPlan?.holdDays ?? null,
    portfolioWeightsText: `${Math.round(UNIFIED_PORTFOLIO_WEIGHTS.short * 100)}/${Math.round(UNIFIED_PORTFOLIO_WEIGHTS.mid * 100)}/${Math.round(UNIFIED_PORTFOLIO_WEIGHTS.long * 100)}`,
    exposureMultiplier,
    entryText: executionPlan
      ? (executionPlan.limitBid != null ? `限价 ¥${executionPlan.limitBid.toFixed(2)}` : (executionPlan.entryLow != null && executionPlan.entryHigh != null ? `¥${executionPlan.entryLow.toFixed(2)} - ¥${executionPlan.entryHigh.toFixed(2)}` : '--'))
      : '--',
    targetText: executionPlan?.targetPrice != null
      ? `${executionPlan.partialTargetPrice != null ? `减半 ¥${executionPlan.partialTargetPrice.toFixed(2)} / ` : ''}¥${executionPlan.targetPrice.toFixed(2)}`
      : '--',
    stopText: executionPlan?.invalidationPrice != null ? `¥${executionPlan.invalidationPrice.toFixed(2)}` : '--',
    rrText: executionPlan?.spaceRR?.rrToNearest != null ? `${executionPlan.spaceRR.rrToNearest.toFixed(2)}R` : '--',
    sizingText: executionPlan?.riskSizing?.qty ? `${executionPlan.riskSizing.qty}股` : '观察/0股',
    microHealthScore: microstructure?.healthScore ?? null,
    fundamentalScore: fundAvailable ? fundamentalProfile.score : null,
    fundamentalGrade: fundAvailable ? fundamentalProfile.grade : '待核验',
    fScoreText: fundAvailable && fundamentalProfile.fScore?.available >= 3
      ? `${fundamentalProfile.fScore.score}/${fundamentalProfile.fScore.available}` : '--'
  };

  return {
    version: UNIFIED_STRATEGY_VERSION,
    code: c,
    name: name || quote?.name || c,
    regime: regime.key,
    regimeLabel: regime.label,
    unifiedScore,
    consensusTier,
    consensusLabel,
    actionVerdict,
    recommendedHorizon,
    recommendedHorizonLabel,
    bullishEngineCount,
    bearishEngineCount,
    availableEngineCount,
    coreBullishCount,
    consensusRatio,
    exposureMultiplier,
    hardBlocks,
    softWarnings,
    engines,
    openReach20,
    microstructure,
    fundamental: fundamentalProfile,
    actionCard,
    anomalyStatus: anomaly.status,
    ddThrottle,
    retryCooldown,
    executionPlan,
    portfolioWeights: UNIFIED_PORTFOLIO_WEIGHTS,
    summary: summaryParts.join(' · ')
  };
}

/**
 * 统一盘前每日推股整合排序（用于 09:00 微信推送 & 按日期自动收藏）。
 * 合并 `cycleSession['1'|'20'|'60']` 与 `multiHorizonPicks.{short,mid,long}`，
 * 按 6 位代码去重，双引擎共振置顶，政策异动触发置底并标记风控回避。
 */
function rankUnifiedDailyPicks({
  todayDate = '',
  signalDate = '',
  cycleSession = {},
  multiHorizonPicks = {},
  multiHorizonDate = '',
  regimeLabel = '',
  marketStats = null,
  abnormalByCode = {},
  fundamentalsByCode = {},
  morningAssessment = null,
  separateEvidence = false,
  maxPerIndustry = null,
  topPerHorizon = 4
} = {}) {
  const mapCycleKey = { short: '1', mid: '20', long: '60' };
  const byHorizon = { short: [], mid: [], long: [] };
  const allResonance = [];

  for (const hKey of ['short', 'mid', 'long']) {
    const cRows = Array.isArray(cycleSession?.[mapCycleKey[hKey]]) ? cycleSession[mapCycleKey[hKey]] : [];
    const wRows = Array.isArray(multiHorizonPicks?.[hKey]) ? multiHorizonPicks[hKey] : [];
    const merged = new Map();

    for (const r of cRows) {
      const c = cleanCode(r.code);
      if (!c) continue;
      merged.set(c, { code: c, name: r.name || c, cycleRow: r, wfoRow: null });
    }
    const openingOnly = separateEvidence && hKey === 'short';
    for (const w of openingOnly ? [] : wRows) {
      const c = cleanCode(w.code);
      if (!c) continue;
      const existing = merged.get(c);
      if (existing) {
        existing.wfoRow = w;
        if (!existing.name || existing.name === c) existing.name = w.name || c;
      } else {
        merged.set(c, { code: c, name: w.name || c, cycleRow: null, wfoRow: w });
      }
    }

    const evaluated = [];
    for (const entry of merged.values()) {
      const morning=morningAssessment?.({...entry,industry:entry.cycleRow?.industry || entry.wfoRow?.industry});
      const cycleMatch = entry.cycleRow ? { [hKey]: entry.cycleRow } : {};
      const mhObj = entry.wfoRow
        ? {
          version: UNIFIED_STRATEGY_VERSION,
          regimeLabel,
          bestHorizon: hKey,
          [hKey]: {
            horizonKey: hKey,
            label: UNIFIED_HORIZON_PROFILES[hKey].label,
            eligible: true,
            score: entry.wfoRow.plan?.score ?? 60,
            rawScore: entry.wfoRow.rawScore ?? null,
            plan: entry.wfoRow.plan || null
          }
        }
        : null;
      const price = morning?.price ?? finite(entry.cycleRow?.price) ?? finite(entry.wfoRow?.plan?.entryReferencePrice);
      const unified = evaluateUnifiedStrategy({
        code: entry.code,
        name: entry.name,
        quote: {
          code: entry.code,
          name: entry.name,
          price,
          changePct: morning?.change ?? finite(entry.cycleRow?.changePct),
          tradeDate: signalDate || multiHorizonDate || todayDate
        },
        marketStats,
        news:!separateEvidence && morning?.cautious ? {cautious:true} : null,
        cycleMatch: entry.cycleRow ? cycleMatch : null,
        multiHorizon: mhObj,
        abnormalMovement: abnormalByCode?.[entry.code] || null,
        fundamental: fundamentalsByCode?.[entry.code] || null
      });
      const sourceTag = entry.cycleRow && entry.wfoRow
        ? '12Y+WFO共振'
        : entry.cycleRow
          ? '12Y融合'
          : 'WFO精选';
      const item = {
        code: entry.code,
        name: entry.name,
        horizonKey: hKey,
        horizonLabel: HORIZON_NAMES[hKey],
        sourceTag,
        isResonance: Boolean(entry.cycleRow && entry.wfoRow),
        cycleRow: entry.cycleRow,
        wfoRow: entry.wfoRow,
        price,
        changePct: morning?.change ?? finite(entry.cycleRow?.changePct),
        industry: morning?.industry || entry.cycleRow?.industry || entry.wfoRow?.industry || '',
        morning,
        unified
      };
      if (morning && unified.consensusTier==='risk-blocked') continue;
      if (openingOnly) {
        const limitBid = finite(entry.cycleRow.bid);
        if (!(limitBid > 0)) continue;
        unified.executionPlan = {entryMode:'opening-only',holdDays:1,limitBid};
      }
      evaluated.push(item);
    }

    if (!openingOnly) evaluated.sort((a, b) => {
      const aBlocked = a.unified.consensusTier === 'risk-blocked' ? 1 : 0;
      const bBlocked = b.unified.consensusTier === 'risk-blocked' ? 1 : 0;
      if (aBlocked !== bBlocked) return aBlocked - bBlocked;
      if (!separateEvidence && morningAssessment) {
        const pa = finite(a.morning?.priority) ?? 0;
        const pb = finite(b.morning?.priority) ?? 0;
        if (pa !== pb) return pb - pa;
      }
      if (a.isResonance !== b.isResonance) return a.isResonance ? -1 : 1;
      return (b.unified.unifiedScore || 0) - (a.unified.unifiedScore || 0);
    });

    if (maxPerIndustry && maxPerIndustry > 0 && !openingOnly) {
      const indCounts = new Map();
      const picked = [];
      const overflow = [];
      for (const item of evaluated) {
        const ind = item.industry || '';
        if (ind && (indCounts.get(ind) || 0) >= maxPerIndustry) {
          overflow.push(item);
          continue;
        }
        if (ind) indCounts.set(ind, (indCounts.get(ind) || 0) + 1);
        picked.push(item);
        if (picked.length >= topPerHorizon) break;
      }
      while (picked.length < topPerHorizon && overflow.length > 0) {
        picked.push(overflow.shift());
      }
      byHorizon[hKey] = picked;
    } else {
      byHorizon[hKey] = evaluated.slice(0, topPerHorizon);
    }
    allResonance.push(...byHorizon[hKey].filter(x=>x.isResonance && x.unified.consensusTier!=='risk-blocked'));
  }

  allResonance.sort((a, b) => (b.unified.unifiedScore || 0) - (a.unified.unifiedScore || 0));

  return {
    version: UNIFIED_STRATEGY_VERSION,
    date: todayDate,
    signalDate,
    multiHorizonDate,
    regimeLabel,
    portfolioWeights: UNIFIED_PORTFOLIO_WEIGHTS,
    resonancePicks: allResonance,
    separateEvidence,
    byHorizon,
    counts: {
      short: byHorizon.short.length,
      mid: byHorizon.mid.length,
      long: byHorizon.long.length,
      resonance: allResonance.length
    }
  };
}

module.exports = {
  UNIFIED_STRATEGY_VERSION,
  UNIFIED_PORTFOLIO_WEIGHTS,
  UNIFIED_HORIZON_PROFILES,
  computeOpenReach20,
  scoreUnifiedHorizonCandidate,
  buildUnifiedHorizonPlan,
  evaluateUnifiedStrategy,
  rankUnifiedDailyPicks
};
