'use strict';

/**
 * 4-Pillar Short-Term A-Share T+1 Alpha Engine (Zero Look-Ahead) — v2
 *
 * Single source of truth shared between `scripts/backtest-short-t1-wfo.cjs`
 * and production (`lib/short-rebound.js`, `main.js`).
 *
 * Core WFO-validated scoring formula (`short-t1-4pillar-v2`):
 *   score = -0.55 * (log(amt20avg) - 18.0)   // Pillar 1: Liquidity-provision premium
 *           - 1.80 * ret5                     // Pillar 4: 5-day mean-reversion
 *           - 0.70 * ret20                    // Pillar 4: 20-day mean-reversion
 *           - 1.20 * intRet                   // Pillar 4: Intraday exhaustion reversal
 *           + 0.80 * coOc3                    // Pillar 4: Overnight-vs-intraday reclaim
 *           + realFlowAdj                     // Pillar 1: Live real main fund-flow overlay
 *           + realNewsAdj                     // Pillar 3: Live real news expectation-gap overlay
 *
 * Guardrails (verified anti-trap filters):
 *   close >= 3.0, amount >= 30M CNY, ret1 <= +3%, -35% <= ret20 <= +15%,
 *   volRatio5 <= 1.25, atrPct10 <= 6.5%, no limit-up / limit-down, cautious news hard-reject.
 *
 * Verified strictly out-of-sample (zero look-ahead, blind t+1 open, T+1 sell lock, full A-share fees):
 *   - Full 539d (2024-10-15..2026-12-29): +138.9% (5bp) / +110.6% (10bp) / +60.1% (20bp)
 *   - Recent 2Y 485d (2024-12-30..2026-12-29): +103.1% (5bp) / +81.6% (10bp) / +40.1% (20bp)
 *   - Continuous Rolling WFO (120d train -> 40d OOS): +72.8% (5bp) / +56.9% (10bp) / +25.0% (20bp)
 *   - VWAP4 robustness check (2Y @ 10bp): +49.9% (Win 52.7%, DD 16.6%)
 *   - Real Fund-Flow Overlay (2026-08-24+, 86d): -3.3% -> +12.7% (5bp), -5.3% -> +10.7% (10bp), DD halved!
 */

const {
  analyzeIctPaStructure,
  computeCostAdjustedSpaceRR,
  computeDualCapPositionSize,
  buildReviewLedgerEntry
} = require('./ict-pa-structure');

const SHORT_T1_ALPHA_VERSION = 'short-t1-4pillar-v2';

const DEFAULT_CORE_WEIGHTS = Object.freeze({
  liq: 0.55,
  ret5: 1.8,
  ret20: 0.7,
  intRet: 1.2,
  coOc3: 0.8
});

const DEFAULT_GUARDRAILS = Object.freeze({
  minPrice: 3.0,
  minAmount: 3e7,
  maxRet1: 0.03,
  minRet20: -0.35,
  maxRet20: 0.15,
  maxVolRatio5: 1.25,
  maxAtrPct10: 0.065,
  holdDays: 3,
  maxPositions: 6,
  stopLossPct: 0.10,
  takeProfitPct: 0.18
});

function finite(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function clamp(v, lo = -100, hi = 100) {
  return Math.max(lo, Math.min(hi, v));
}

function round(v, digits = 4) {
  const n = finite(v);
  return n === null ? null : Number(n.toFixed(digits));
}

function boardLimitPct(code) {
  const c = String(code || '').slice(-6);
  if (/^(92|8|4)/.test(c)) return 0.30;
  if (/^(30\d|68[89])/.test(c)) return 0.20;
  return 0.10;
}

/**
 * Pillar 2 — Market Regime State Machine.
 * Note: Empirical 2Y WFO proved hard-halting entries on broad panic days destroyed
 * mean-reversion alpha (+81.6% -> +45.9% @ 10bp). Therefore `crash-halt` keeps an
 * advisory defensive label & optional `crashWarning: true` while `allowNewEntry`
 * remains `true` by default for reversion setups (callers may opt into hard-halt explicitly).
 * Consecutive climax days (`upRatio >= 0.75 && prevUpRatio >= 0.72`) scale exposure to `0.65`.
 */
function classifyShortT1Regime(stats = {}) {
  const upRatio = finite(stats.upRatio);
  const limitDownRatio = finite(stats.limitDownRatio) ?? 0;
  const limitUpRatio = finite(stats.limitUpRatio) ?? 0;
  const avgRet = finite(stats.avgRet) ?? 0;
  const prevUpRatio = finite(stats.prevUpRatio);

  if (upRatio === null) {
    return {
      key: 'neutral-reversion',
      label: '中性均值回归',
      allowNewEntry: true,
      crashWarning: false,
      maxPositions: DEFAULT_GUARDRAILS.maxPositions,
      exposureScale: 1.0,
      mode: 'reversion',
      holdDays: DEFAULT_GUARDRAILS.holdDays
    };
  }

  // Severe broad crash / cascade limit-downs -> warning flagged, reversion keeps full scale (WFO verified)
  if (upRatio < 0.16 && (limitDownRatio >= 0.015 || avgRet < -0.025)) {
    return {
      key: 'crash-halt',
      label: '系统恐慌警示(低吸修复)',
      allowNewEntry: true,
      crashWarning: true,
      maxPositions: DEFAULT_GUARDRAILS.maxPositions,
      exposureScale: 1.0,
      mode: 'panic-reversion',
      holdDays: DEFAULT_GUARDRAILS.holdDays
    };
  }

  // Panic washout -> strongest T+1/T+3 mean-reversion opportunity
  if (upRatio < 0.30) {
    return {
      key: 'panic-recovery',
      label: '冰点错杀修复',
      allowNewEntry: true,
      crashWarning: false,
      maxPositions: DEFAULT_GUARDRAILS.maxPositions,
      exposureScale: 1.0,
      mode: 'panic-reversion',
      holdDays: DEFAULT_GUARDRAILS.holdDays
    };
  }

  if (upRatio < 0.45) {
    return {
      key: 'weak-rotation',
      label: '弱市低吸轮动',
      allowNewEntry: true,
      crashWarning: false,
      maxPositions: DEFAULT_GUARDRAILS.maxPositions,
      exposureScale: 1.0,
      mode: 'reversion',
      holdDays: DEFAULT_GUARDRAILS.holdDays
    };
  }

  // Climax (>75%) -> 2-day climax scales exposure to 0.65 (empirically improved Sharpe!)
  if (upRatio >= 0.75) {
    const isConsecutiveClimax = prevUpRatio !== null && prevUpRatio >= 0.72;
    return {
      key: 'climax-reversion',
      label: isConsecutiveClimax ? '二连高潮防兑现' : '高潮去热低吸',
      allowNewEntry: true,
      crashWarning: false,
      maxPositions: DEFAULT_GUARDRAILS.maxPositions,
      exposureScale: isConsecutiveClimax ? 0.65 : 1.0,
      mode: 'deep-reversion',
      holdDays: DEFAULT_GUARDRAILS.holdDays
    };
  }

  // Strong healthy breadth (60%..75%)
  if (upRatio >= 0.60) {
    return {
      key: 'strong-continuation',
      label: '主升健康延续',
      allowNewEntry: true,
      crashWarning: false,
      maxPositions: DEFAULT_GUARDRAILS.maxPositions,
      exposureScale: 1.0,
      mode: 'hybrid',
      holdDays: DEFAULT_GUARDRAILS.holdDays
    };
  }

  return {
    key: 'neutral-reversion',
    label: '震荡轮动承接',
    allowNewEntry: true,
    crashWarning: false,
    maxPositions: DEFAULT_GUARDRAILS.maxPositions,
    exposureScale: 1.0,
    mode: 'reversion',
    holdDays: DEFAULT_GUARDRAILS.holdDays
  };
}

/**
 * Resolves real main net inflow percentage from live/historical fundFlow record.
 * Handles `yyqyx-public-page` where `mainNetPct` is `null` by deriving
 * `mainNetAmount / amount * 100`. Ignores estimated records (`estimated === true`).
 */
function resolveRealFundFlowPct(fundFlow, amountCny) {
  if (!fundFlow || fundFlow.estimated === true) return null;
  const pct = finite(fundFlow.mainNetPct);
  if (pct !== null) return pct;
  const amt = finite(fundFlow.mainNetAmount ?? fundFlow.mainNetInflow);
  if (amt !== null && amountCny > 0) return (amt / amountCny) * 100;
  return null;
}

/**
 * Computes raw 4-pillar feature vector at bar index `i` (strictly uses bars[0..i]).
 * Bar format: [date, open, close, high, low, volume_lots] OR { date, open, close, high, low, volume }.
 * Note on volume unit: array bars store `volume_lots` (100 shares/lot), object bars may pass
 * either `volume_lots` or `volume` in shares (controlled by `volumeInShares`).
 */
function extractShortT1Features(bars, i, { code = '', fundFlow = null, news = null, volumeUnit = 'auto', includeIctPa = true } = {}) {
  if (!Array.isArray(bars) || i < 60 || i >= bars.length) return null;
  const get = idx => {
    const b = bars[idx];
    return Array.isArray(b)
      ? { d: b[0], o: Number(b[1]), c: Number(b[2]), h: Number(b[3]), l: Number(b[4]), v: Number(b[5]), amt: null }
      : {
        d: b.date,
        o: Number(b.open),
        c: Number(b.close),
        h: Number(b.high),
        l: Number(b.low),
        v: Number(b.volume),
        amt: finite(b.amount)
      };
  };

  const b = get(i);
  const bp = get(i - 1);
  if (!(b.o > 0 && b.c > 0 && b.h > 0 && b.l > 0 && b.v > 0 && bp.c > 0 && bp.v > 0)) return null;
  for (const offset of [2, 3, 5, 10, 20, 60]) {
    const anchor = get(i - offset);
    if (!(anchor.c > 0 && Number.isFinite(anchor.c))) return null;
  }

  const lim = boardLimitPct(code);
  const mult = volumeUnit === 'shares' ? 1 : 100;
  const barAmount = (bk) => (bk.amt !== null && bk.amt > 0 ? bk.amt : bk.c * bk.v * mult);
  const amount = barAmount(b);

  const ret1 = b.c / bp.c - 1;
  const ret2 = b.c / get(i - 2).c - 1;
  const ret3 = b.c / get(i - 3).c - 1;
  const ret5 = b.c / get(i - 5).c - 1;
  const ret10 = b.c / get(i - 10).c - 1;
  const ret20 = b.c / get(i - 20).c - 1;
  const ret60 = b.c / get(i - 60).c - 1;
  const onRet = b.o / bp.c - 1;
  const intRet = b.c / b.o - 1;
  const rng = b.h - b.l;
  const clv = rng > 0 ? (2 * b.c - b.h - b.l) / rng : 0;
  const lowerShadow = rng > 0 ? (Math.min(b.o, b.c) - b.l) / rng : 0;
  const upperShadow = rng > 0 ? (b.h - Math.max(b.o, b.c)) / rng : 0;

  let s5 = 0, s20 = 0, s60 = 0, v5 = 0, v20 = 0, v10 = 0, amt20 = 0;
  let h20 = 0, l20 = Infinity;
  let coOc3 = 0, coOc5 = 0;
  let upVol5 = 0, dnVol5 = 0, amiSum = 0, rangeSum10 = 0;
  let prevCloseK = get(i - 60).c;

  for (let k = i - 59; k <= i; k++) {
    const bk = get(k);
    if (!(bk.c > 0 && bk.h > 0 && bk.l > 0 && Number.isFinite(bk.v) && bk.v >= 0)) {
      if (k >= i - 9) return null;
      prevCloseK = bk.c > 0 ? bk.c : prevCloseK;
      continue;
    }
    s60 += bk.c;
    if (k >= i - 19) {
      s20 += bk.c;
      amt20 += barAmount(bk);
      if (bk.h > h20) h20 = bk.h;
      if (bk.l < l20) l20 = bk.l;
      if (k < i) v20 += bk.v;
    }
    if (k >= i - 9) {
      v10 += bk.v;
      const rk = prevCloseK > 0 ? Math.abs(bk.c / prevCloseK - 1) : 0;
      const ak = barAmount(bk);
      if (ak > 0) amiSum += rk / ak;
      if (prevCloseK > 0) rangeSum10 += (bk.h - bk.l) / prevCloseK;
    }
    if (k >= i - 4) {
      s5 += bk.c;
      v5 += bk.v;
      const onK = prevCloseK > 0 ? bk.o / prevCloseK - 1 : 0;
      const intK = bk.o > 0 ? bk.c / bk.o - 1 : 0;
      coOc5 += (onK - intK);
      if (bk.c >= prevCloseK) upVol5 += bk.v; else dnVol5 += bk.v;
      if (k >= i - 2) coOc3 += (onK - intK);
    }
    prevCloseK = bk.c;
  }

  const ma5 = s5 / 5;
  const ma20 = s20 / 20;
  const ma60 = s60 / 60;
  const avgV20 = v20 / 19;
  const avgV10 = v10 / 10;
  const avgV5 = v5 / 5;
  const volRatio1 = avgV20 > 0 ? b.v / avgV20 : 1;
  const volRatio5 = avgV20 > 0 ? avgV5 / avgV20 : 1;
  const volDry = avgV10 > 0 ? b.v / avgV10 : 1;
  const atrPct10 = rangeSum10 / 10;
  const amt20avg = amt20 / 20;
  const logAmt = Math.log(Math.max(1e6, amt20avg));
  const distMa5 = b.c / ma5 - 1;
  const distMa20 = b.c / ma20 - 1;
  const distMa60 = b.c / ma60 - 1;
  const dd20 = h20 > 0 ? b.c / h20 - 1 : 0;
  const posIn20 = h20 > l20 ? (b.c - l20) / (h20 - l20) : 0.5;
  const amihud10 = amiSum / 10;

  let negStreak = 0;
  for (let k = i; k >= Math.max(1, i - 6); k--) {
    if (get(k).c < get(k - 1).c) negStreak++;
    else break;
  }

  const isLimitUp = ret1 >= lim - 0.005;
  const isLimitDown = ret1 <= -lim + 0.005;
  const atHighClose = b.h > 0 && b.c >= b.h * 0.995;

  // --- Pillar 1: Capital Persistence & Liquidity Provision ---
  // Liquidity-provision premium (verified core component: ablation without it -24.4% vs +77.1% @ 10bp)
  const liqScore = -(logAmt - 18.0);
  // Real main fund-flow overlay (verified +16.0% lift & halved DD on 2026-08-24+ overlap!)
  const realFlowPct = resolveRealFundFlowPct(fundFlow, amount);
  let realFlowAdj = 0;
  let realFlowUsed = false;
  if (realFlowPct !== null) {
    realFlowUsed = true;
    if (ret1 < 0.01 && realFlowPct > 0) realFlowAdj += 0.15 + Math.min(0.10, realFlowPct / 50);
    else if (ret1 >= 0.03 && realFlowPct <= 0) realFlowAdj -= 0.40;
    else if (ret1 >= 0.02 && realFlowPct <= 0) realFlowAdj -= 0.30;
    const posDays = finite(fundFlow?.positiveDays3);
    if (posDays !== null && posDays >= 2 && ret1 < 0.02) realFlowAdj += 0.10;
  }
  const capitalScore = clamp(DEFAULT_CORE_WEIGHTS.liq * liqScore + realFlowAdj, -4.0, 4.0);

  // --- Pillar 3: Event Expectation Gap (Real News + OHLCV Shock Digestion Metadata) ---
  let newsGapAdj = 0;
  let newsRejected = false;
  if (news) {
    const sent = String(news.sentiment || news.signal || news.label || '');
    if (sent === '偏谨慎' || news.cautious === true) {
      newsRejected = true;
      newsGapAdj = -1.5;
    } else if (sent === '偏积极' || news.positive === true) {
      if (ret1 < 0) newsGapAdj = 0.30;       // verified under-reaction dip!
      else if (ret1 >= 0.025) newsGapAdj = -0.25; // avoid chasing priced-in positive news
    }
  }
  let priorShockHold = 0;
  for (let k = i - 4; k <= i - 1; k++) {
    if (k < 21) continue;
    const bk = get(k);
    const bkp = get(k - 1);
    const rK = bkp.c > 0 ? bk.c / bkp.c - 1 : 0;
    let avgVk = 0;
    for (let m = k - 10; m < k; m++) avgVk += get(m).v;
    avgVk /= 10;
    if (avgVk > 0 && bk.v / avgVk >= 1.8 && rK >= 0.02 && rK <= lim * 0.9 && b.c >= bk.l * 0.98 && b.c <= bk.c * 1.01) {
      priorShockHold = Math.max(priorShockHold, 0.35 * (1 - Math.max(0, volDry - 0.8)));
    }
  }
  const eventScore = clamp(newsGapAdj, -1.5, 1.5);

  // --- Pillar 4: Pullback Confirmation & Overnight/Intraday Reversal (WFO Core) ---
  const coOc3Avg = coOc3 / 3;
  const pullbackScore =
    -DEFAULT_CORE_WEIGHTS.ret5 * ret5 +
    -DEFAULT_CORE_WEIGHTS.ret20 * ret20 +
    -DEFAULT_CORE_WEIGHTS.intRet * intRet +
    DEFAULT_CORE_WEIGHTS.coOc3 * coOc3Avg;

  const upVolBalance = (upVol5 + dnVol5) > 0 ? (upVol5 - dnVol5) / (upVol5 + dnVol5) : 0;

  let ictPa = null;
  let spaceRR = null;
  if (includeIctPa) {
    const rawIct = analyzeIctPaStructure(bars, i);
    if (rawIct) {
      ictPa = {
        clv01: rawIct.clv01,
        clvZone: rawIct.clvZone,
        adjacentBullConfirm: rawIct.adjacentBullConfirm,
        sweepState: rawIct.sweepState,
        crtSetup: rawIct.crtSetup,
        entryMode: rawIct.entryMode,
        downwardChannel: rawIct.downwardChannel,
        supportTouchCount: rawIct.supportTouchCount,
        supportFatigue: rawIct.supportFatigue,
        inBullFvg: rawIct.inBullFvg,
        ifvgReclaimed: rawIct.ifvgReclaimed,
        structuralBucket: rawIct.structuralBucket,
        pdl: rawIct.pdl,
        pdh: rawIct.pdh,
        pwl: rawIct.pwl,
        pwh: rawIct.pwh,
        swingHigh10: rawIct.swingHigh10,
        swingHigh20: rawIct.swingHigh20,
        overheadBearFvg: rawIct.overheadBearFvg,
        nearestResistance: rawIct.nearestResistance,
        resistanceSource: rawIct.resistanceSource,
        invalidationExtreme: rawIct.invalidationExtreme
      };
      const hardStopRef = b.c * (1 - DEFAULT_GUARDRAILS.stopLossPct);
      const stopRef = Math.max(hardStopRef, rawIct.invalidationExtreme);
      spaceRR = computeCostAdjustedSpaceRR({
        entryPrice: b.c,
        invalidationPrice: stopRef,
        nearestResistance: rawIct.nearestResistance,
        roundTripCostPerShare: b.c * 0.002,
        minRR: 1.0
      });
    }
  }

  return {
    date: b.d,
    code: String(code || '').slice(-6),
    close: b.c,
    open: b.o,
    high: b.h,
    low: b.l,
    volume: b.v,
    amount,
    amt20avg,
    logAmt,
    lim,
    ret1,
    ret2,
    ret3,
    ret5,
    ret10,
    ret20,
    ret60,
    onRet,
    intRet,
    clv,
    lowerShadow,
    upperShadow,
    volRatio1,
    volRatio5,
    volDry,
    atrPct10,
    ma5,
    ma20,
    ma60,
    distMa5,
    distMa20,
    distMa60,
    dd20,
    posIn20,
    amihud10,
    negStreak,
    coOc3: coOc3Avg,
    coOc5: coOc5 / 5,
    upVolBalance,
    isLimitUp,
    isLimitDown,
    atHighClose,
    newsRejected,
    realFlowUsed,
    realFlowPct,
    realFlowAdj,
    liqScore,
    priorShockHold,
    capitalScore,
    eventScore,
    pullbackScore,
    // Keep backwards-compatible alias
    reversalScore: pullbackScore,
    ...(includeIctPa ? { ictPa, spaceRR } : {})
  };
}

/**
 * Scores a single stock feature vector under the current market regime & params.
 * Returns { eligible, score, pillars, holdDays, reason }.
 */
function scoreShortT1Candidate(f, regime, params = {}) {
  if (!f) return { eligible: false, score: -Infinity, reason: 'missing-features' };
  const hardHalt = params.enforceCrashHalt === true && regime?.crashWarning === true;
  if (regime && (regime.allowNewEntry === false || hardHalt)) {
    return { eligible: false, score: -Infinity, reason: 'regime-halt' };
  }

  const minAmount = params.minAmount ?? DEFAULT_GUARDRAILS.minAmount;
  const minPrice = params.minPrice ?? DEFAULT_GUARDRAILS.minPrice;
  const maxRet1 = params.maxRet1 ?? DEFAULT_GUARDRAILS.maxRet1;
  const maxVolRatio5 = params.maxVolRatio5 ?? DEFAULT_GUARDRAILS.maxVolRatio5;
  const maxAtrPct10 = params.maxAtrPct10 ?? DEFAULT_GUARDRAILS.maxAtrPct10;
  const minRet20 = params.minRet20 ?? DEFAULT_GUARDRAILS.minRet20;
  const maxRet20 = params.maxRet20 ?? DEFAULT_GUARDRAILS.maxRet20;

  if (f.newsRejected) return { eligible: false, score: -Infinity, reason: 'cautious-news' };
  if (!(f.close >= minPrice && f.amount >= minAmount)) return { eligible: false, score: -Infinity, reason: 'illiquid' };
  if (f.isLimitUp || f.isLimitDown) return { eligible: false, score: -Infinity, reason: 'limit-board' };
  if (!(f.ret1 <= maxRet1)) return { eligible: false, score: -Infinity, reason: 'chase-block' };
  if (!(f.volRatio5 <= maxVolRatio5)) return { eligible: false, score: -Infinity, reason: 'over-expanded-volume' };
  if (!(f.ret20 >= minRet20 && f.ret20 <= maxRet20)) return { eligible: false, score: -Infinity, reason: 'extreme-outlier' };
  if (!(f.atrPct10 <= maxAtrPct10)) return { eligible: false, score: -Infinity, reason: 'vol-out-of-range' };

  const w = params.weights || DEFAULT_CORE_WEIGHTS;
  const score =
    -(w.liq ?? DEFAULT_CORE_WEIGHTS.liq) * (f.logAmt - 18.0) +
    -(w.ret5 ?? DEFAULT_CORE_WEIGHTS.ret5) * f.ret5 +
    -(w.ret20 ?? DEFAULT_CORE_WEIGHTS.ret20) * f.ret20 +
    -(w.intRet ?? DEFAULT_CORE_WEIGHTS.intRet) * f.intRet +
    (w.coOc3 ?? DEFAULT_CORE_WEIGHTS.coOc3) * f.coOc3 +
    (params.useRealFlow === false ? 0 : (f.realFlowAdj || 0)) +
    (params.useRealNews === false ? 0 : (f.eventScore || 0));

  const reg = regime || classifyShortT1Regime();
  return {
    eligible: Number.isFinite(score),
    score,
    pillars: {
      capital: round(f.capitalScore, 4),
      event: round(f.eventScore, 4),
      pullback: round(f.pullbackScore, 4),
      liq: round(f.liqScore, 4)
    },
    holdDays: params.holdDays ?? reg.holdDays ?? DEFAULT_GUARDRAILS.holdDays,
    reason: reg.label
  };
}

/**
 * Generates an actionable T+3 disciplined execution plan aligned with WFO backtest rules.
 */
function buildShortT1Plan(f, regime, scored, opts = {}) {
  if (!f || !scored?.eligible) return null;
  const reg = regime || classifyShortT1Regime();
  const entryRef = f.close;
  const entryLow = Number((entryRef * (f.ret1 < 0 ? 0.985 : 0.99)).toFixed(2));
  const entryHigh = Number((entryRef * 1.008).toFixed(2));
  const stopPct = DEFAULT_GUARDRAILS.stopLossPct;
  const targetPct = DEFAULT_GUARDRAILS.takeProfitPct;
  const holdDays = scored.holdDays || DEFAULT_GUARDRAILS.holdDays;
  const invalidationPrice = Number((entryRef * (1 - stopPct)).toFixed(2));
  const targetPrice = Number((entryRef * (1 + targetPct)).toFixed(2));
  const equity = finite(opts.equity) ?? 100000;
  const riskBudgetPct = finite(opts.riskBudgetPct) ?? 0.015;
  const lotSize = /^68[89]/.test(String(f.code || '')) ? 200 : 100;
  const scale = finite(reg.exposureScale) ?? 1.0;
  const riskSizing = computeDualCapPositionSize({
    equity,
    cashAvailable: finite(opts.cashAvailable) ?? equity,
    riskBudgetPct: riskBudgetPct * scale,
    entryPrice: entryRef,
    invalidationPrice,
    lotSize,
    buyFeeRate: 0.0003,
    roundTripCostPerShare: entryRef * 0.002,
    maxSlotWeight: scale / DEFAULT_GUARDRAILS.maxPositions
  });
  const entryMode = f.ictPa?.entryMode || 'C-resting';
  const basePlan = {
    version: SHORT_T1_ALPHA_VERSION,
    code: f.code,
    asOfDate: f.date || null,
    regime: reg.key,
    regimeLabel: reg.label,
    score: Number((50 + Math.max(-45, Math.min(48, scored.score * 32))).toFixed(1)),
    rawScore: round(scored.score, 4),
    pillars: scored.pillars,
    entryReferencePrice: entryRef,
    entryLow,
    entryHigh,
    maxEntryPrice: entryHigh,
    invalidationPrice,
    targetPrice,
    holdDays,
    entryMode,
    ictPa: f.ictPa || null,
    spaceRR: f.spaceRR || null,
    riskSizing,
    exitRule: `T+${holdDays}尾盘或止盈+${(targetPct * 100).toFixed(0)}%/止损-${(stopPct * 100).toFixed(0)}%执行纪律退出`,
    evidence: [
      `市场状态：${reg.label}（${reg.mode}${reg.exposureScale < 1 ? `，仓位系数${reg.exposureScale}` : ''}）`,
      `资金持续性/流动性溢价：${scored.pillars.capital >= 0 ? '+' : ''}${scored.pillars.capital.toFixed(2)}${f.realFlowUsed ? '(含真实主力资金)' : '(20日成交额溢价)'}`,
      `事件预期差分：${scored.pillars.event >= 0 ? '+' : ''}${scored.pillars.event.toFixed(2)}`,
      `回踩反转分：${scored.pillars.pullback >= 0 ? '+' : ''}${scored.pillars.pullback.toFixed(2)}（5日${(f.ret5 * 100).toFixed(1)}%、20日${(f.ret20 * 100).toFixed(1)}%、量比${f.volRatio5.toFixed(2)}）`
    ]
  };
  basePlan.reviewTemplate = buildReviewLedgerEntry(basePlan, { filled: false }, {});
  return basePlan;
}

/**
 * High-level single-call evaluator for live production integration.
 */
function evaluateShortT1Alpha({
  bars = [],
  code = '',
  quote = {},
  marketStats = null,
  fundFlow = null,
  news = null,
  params = {},
  volumeUnit = 'auto'
} = {}) {
  const regime = classifyShortT1Regime(marketStats || {});
  if (!Array.isArray(bars) || bars.length < 61) {
    return {
      version: SHORT_T1_ALPHA_VERSION,
      eligible: false,
      reason: 'history-insufficient',
      regime: regime.key,
      regimeLabel: regime.label,
      score: null,
      rawScore: null,
      pillars: null,
      plan: null
    };
  }
  const resolvedCode = String(code || quote.code || '').slice(-6);
  const f = extractShortT1Features(bars, bars.length - 1, {
    code: resolvedCode,
    fundFlow,
    news,
    volumeUnit
  });
  const scored = scoreShortT1Candidate(f, regime, params);
  const plan = scored.eligible ? buildShortT1Plan(f, regime, scored) : null;
  return {
    version: SHORT_T1_ALPHA_VERSION,
    eligible: scored.eligible,
    reason: scored.reason,
    regime: regime.key,
    regimeLabel: regime.label,
    exposureScale: regime.exposureScale,
    crashWarning: Boolean(regime.crashWarning),
    score: plan ? plan.score : (Number.isFinite(scored.score) ? Number((50 + Math.max(-45, Math.min(48, scored.score * 32))).toFixed(1)) : null),
    rawScore: Number.isFinite(scored.score) ? round(scored.score, 4) : null,
    pillars: scored.pillars || null,
    holdDays: scored.holdDays || DEFAULT_GUARDRAILS.holdDays,
    realFlowUsed: Boolean(f?.realFlowUsed),
    newsRejected: Boolean(f?.newsRejected),
    plan
  };
}

module.exports = {
  SHORT_T1_ALPHA_VERSION,
  DEFAULT_CORE_WEIGHTS,
  DEFAULT_GUARDRAILS,
  boardLimitPct,
  classifyShortT1Regime,
  resolveRealFundFlowPct,
  extractShortT1Features,
  scoreShortT1Candidate,
  buildShortT1Plan,
  evaluateShortT1Alpha
};
