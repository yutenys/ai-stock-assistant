'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  computeClv3Zone,
  analyzeIctPaStructure,
  computeCostAdjustedSpaceRR,
  computeDualCapPositionSize,
  evaluateRetryCooldown,
  evaluateRollingDrawdownThrottle,
  buildReviewLedgerEntry
} = require('../lib/ict-pa-structure');

function makeBars(len = 40, base = 10, step = 0) {
  const bars = [];
  for (let i = 0; i < len; i++) {
    const close = Number((base + i * step).toFixed(2));
    const open = Number((close * 1.0).toFixed(2));
    const high = Number((close + 0.3).toFixed(2));
    const low = Number((close - 0.3).toFixed(2));
    const d = new Date(Date.UTC(2026, 8, 1 + i));
    const date = d.toISOString().slice(0, 10);
    bars.push({ date, open, close, high, low, volume: 10000 });
  }
  return bars;
}

test('zero look-ahead invariance: mutating future bars never alters analyzeIctPaStructure(bars, i)', () => {
  const barsA = makeBars(45, 12, -0.05);
  const barsB = barsA.map(b => ({ ...b }));
  const i = 30;
  for (let k = i + 1; k < barsB.length; k++) {
    barsB[k].open *= 2.1;
    barsB[k].high *= 2.5;
    barsB[k].low *= 0.4;
    barsB[k].close *= 1.9;
    barsB[k].volume *= 12;
  }
  assert.deepEqual(analyzeIctPaStructure(barsA, i), analyzeIctPaStructure(barsB, i));

  // Array bar format matches object bar format identically
  const arrBars = barsA.map(b => [b.date, b.open, b.close, b.high, b.low, b.volume]);
  assert.deepEqual(analyzeIctPaStructure(arrBars, i), analyzeIctPaStructure(barsA, i));
});

test('A11/A12 CLV 3-zone: high === low returns explicit null (never 0) and preserves neutral zone', () => {
  const flat = computeClv3Zone({ high: 10, low: 10, close: 10 }, 9.5);
  assert.equal(flat.clv01, null);
  assert.equal(flat.clvZone, 'flat');
  assert.equal(flat.adjacentBullConfirm, false);

  const upper = computeClv3Zone({ high: 11, low: 10, close: 10.8 }, 10.5);
  assert.equal(upper.clvZone, 'upper');
  assert.equal(upper.adjacentBullConfirm, true);

  const upperNoCloseConfirm = computeClv3Zone({ high: 11, low: 10, close: 10.8 }, 10.9);
  assert.equal(upperNoCloseConfirm.clvZone, 'upper');
  assert.equal(upperNoCloseConfirm.adjacentBullConfirm, false);

  const neutral = computeClv3Zone({ high: 11, low: 10, close: 10.5 }, 10.4);
  assert.equal(neutral.clvZone, 'neutral');

  const lower = computeClv3Zone({ high: 11, low: 10, close: 10.2 }, 10.6);
  assert.equal(lower.clvZone, 'lower');
  assert.equal(lower.adjacentBearConfirm, true);
});

test('K-da ICT/PA: Sweep & Reclaim (even bearish candle), CRT-2, Follow-through, and No-Reaction Stall', () => {
  // 1) Sweep & Reclaim with bearish candle (open > close, yet closes >= outerLow in upper half, 10·00:47)
  const barsSweep = makeBars(30, 10, 0);
  barsSweep[29] = { ...barsSweep[29], open: 9.85, high: 9.95, low: 9.40, close: 9.75, volume: 12000 };
  // outerLow = min(pdl=9.7, swingLow10=9.7) = 9.7; low 9.4 < 9.7, close 9.75 >= 9.7, clv01=(9.75-9.4)/0.55=0.636 >= 0.5
  const sSweep = analyzeIctPaStructure(barsSweep, 29);
  assert.equal(sSweep.sweptOuterLow, true);
  assert.equal(sSweep.crtSetup, true);
  assert.equal(sSweep.sweepState, 'swept-reclaim');
  assert.equal(sSweep.entryMode, 'A-sweep-close');

  // 2) No-reaction stall near outerLow with small body, low CLV, low volume (29·00:24)
  const barsStall = makeBars(30, 10, 0);
  barsStall[29] = { ...barsStall[29], open: 9.78, high: 10.10, low: 9.72, close: 9.76, volume: 5000 };
  const sStall = analyzeIctPaStructure(barsStall, 29);
  assert.equal(sStall.sweepState, 'no-reaction-stall');

  // 3) 2-bar follow-through: weak test on bar 28, strong adjacent bull close on bar 29
  const barsFt = makeBars(30, 10, 0);
  barsFt[28] = { ...barsFt[28], open: 9.9, high: 10.1, low: 9.65, close: 9.75, volume: 10000 };
  barsFt[29] = { ...barsFt[29], open: 9.8, high: 10.25, low: 9.78, close: 10.20, volume: 13000 };
  const sFt = analyzeIctPaStructure(barsFt, 29);
  assert.equal(sFt.sweepState, 'follow-through');
  assert.equal(sFt.entryMode, 'B-follow-through');
});

test('K-da ICT/PA: causal FVG, IFVG reclaim, downward channel, and 4th-test support fatigue', () => {
  // Bearish FVG then IFVG reclaim
  const barsFvg = makeBars(30, 10, 0);
  barsFvg[25] = { ...barsFvg[25], open: 10.5, high: 10.8, low: 10.3, close: 10.4 };
  barsFvg[26] = { ...barsFvg[26], open: 10.2, high: 10.25, low: 9.6, close: 9.7 };
  barsFvg[27] = { ...barsFvg[27], open: 9.7, high: 9.95, low: 9.5, close: 9.8 }; // bear FVG [9.95, 10.30]
  barsFvg[28] = { ...barsFvg[28], open: 9.8, high: 10.1, low: 9.7, close: 10.0 };
  barsFvg[29] = { ...barsFvg[29], open: 10.0, high: 10.5, low: 9.95, close: 10.45 }; // closes > 10.30 -> IFVG reclaim!
  const sFvg = analyzeIctPaStructure(barsFvg, 29);
  assert.equal(sFvg.ifvgReclaimed, true);

  // Downward channel (falling knife 02·08:52)
  const barsDown = makeBars(30, 15, -0.15);
  const sDown = analyzeIctPaStructure(barsDown, 29);
  assert.equal(sDown.downwardChannel, true);
  assert.equal(sDown.structuralBucket, 'bear-channel');

  // 4th-test support fatigue with bounce compression (A23/A27/E29)
  const barsFat = makeBars(30, 11, 0);
  const pattern = [
    // Touch 1 at idx 11 (bounces to 11.8 -> +18%)
    { idx: 11, l: 10.0, h: 10.3, c: 10.2 }, { idx: 12, l: 10.4, h: 11.8, c: 11.6 },
    { idx: 13, l: 10.8, h: 11.4, c: 11.0 },
    // Touch 2 at idx 15 (bounces to 11.2 -> +12%)
    { idx: 15, l: 10.02, h: 10.3, c: 10.2 }, { idx: 16, l: 10.4, h: 11.2, c: 11.0 },
    { idx: 17, l: 10.5, h: 10.9, c: 10.7 },
    // Touch 3 at idx 20 (bounces to 10.8 -> +8%)
    { idx: 20, l: 10.01, h: 10.25, c: 10.15 }, { idx: 21, l: 10.4, h: 10.8, c: 10.6 },
    { idx: 22, l: 10.45, h: 10.7, c: 10.5 },
    // Touch 4 at idx 25 (bounces to 10.45 -> +4.5%)
    { idx: 25, l: 10.02, h: 10.2, c: 10.15 }, { idx: 26, l: 10.25, h: 10.45, c: 10.3 },
    { idx: 27, l: 10.2, h: 10.4, c: 10.25 }, { idx: 28, l: 10.15, h: 10.35, c: 10.2 },
    { idx: 29, l: 10.05, h: 10.3, c: 10.15 }
  ];
  for (const p of pattern) {
    barsFat[p.idx] = { ...barsFat[p.idx], open: p.c, close: p.c, high: p.h, low: p.l };
  }
  const sFat = analyzeIctPaStructure(barsFat, 29);
  assert.ok(sFat.supportTouchCount >= 4, `expected >=4 touches, got ${sFat.supportTouchCount}`);
  assert.equal(sFat.bounceCompression, true);
  assert.equal(sFat.supportFatigue, true);
});

test('A35/S05 cost-adjusted space R/R replicates NIO textbook examples exactly', () => {
  // NIO 0.5R raw -> 66.7% breakeven; with $0.01 round-trip cost on risk=0.06, reward=0.03 -> 0.02/0.07 -> 77.8%
  // Exact textbook: raw risk=0.06, raw reward=0.03 => 0.5R => 1/(1+0.5)=66.67%
  // Wait: if raw risk=0.03, reward=0.015? Check exact $0.01 cost producing 75.0%: reward=0.02, risk=0.04 => raw 0.5R; minus $0.01 => 0.01/0.05=0.2? No, cost=0.01 total -> risk+0.01, reward-0.01:
  // If raw risk=0.06, reward=0.03: (0.03-0.01)/(0.06+0.01)=2/7 -> BE = 7/9 = 77.8%; textbook used cost=0.01/2 per side on reward=0.04,risk=0.08 -> (0.03)/(0.09)=1/3 -> 75.0%!
  const nioLow = computeCostAdjustedSpaceRR({
    entryPrice: 5.08,
    invalidationPrice: 5.00,
    nearestResistance: 5.12,
    roundTripCostPerShare: 0.01,
    minRR: 1.2
  });
  assert.equal(nioLow.rrRaw, 0.5);
  assert.ok(Math.abs(nioLow.breakevenWinRateRaw - 2 / 3) < 0.001);
  assert.ok(Math.abs(nioLow.breakevenWinRate - 0.75) < 0.001);
  assert.equal(nioLow.spaceSufficient, false);

  // Textbook 3.4R example: risk=0.05, reward=0.17 => 3.4R => BE raw = 1/4.4 = 22.73%
  // With cost=0.01: reward=0.16, risk=0.06 => 2.6667R => BE = 6/22 = 27.27%!
  const nioHigh = computeCostAdjustedSpaceRR({
    entryPrice: 5.05,
    invalidationPrice: 5.00,
    nearestResistance: 5.22,
    roundTripCostPerShare: 0.01,
    minRR: 1.2
  });
  assert.equal(nioHigh.rrRaw, 3.4);
  assert.ok(Math.abs(nioHigh.breakevenWinRateRaw - 0.2273) < 0.001);
  assert.ok(Math.abs(nioHigh.breakevenWinRate - 0.2727) < 0.001);
  assert.equal(nioHigh.spaceSufficient, true);
});

test('A34/S05 dual-cap position sizing replicates 50 vs 250 and 1000 vs 250 examples + A-share lot rounding', () => {
  // Risk cap = $100 / $2 = 50 shares; Cash cap = $5000 / $20 = 250 shares -> min = 50 (risk-limited)
  const riskLimited = computeDualCapPositionSize({
    equity: 10000,
    cashAvailable: 5000,
    riskBudgetPct: 0.01,
    entryPrice: 20,
    invalidationPrice: 18,
    lotSize: 1,
    buyFeeRate: 0,
    roundTripCostPerShare: 0,
    maxSlotWeight: 1
  });
  assert.equal(riskLimited.qtyByRisk, 50);
  assert.equal(riskLimited.qtyByCash, 250);
  assert.equal(riskLimited.qty, 50);
  assert.equal(riskLimited.limitingConstraint, 'risk');

  // Risk cap = $100 / $0.10 = 1000 shares; Cash cap = $5000 / $20 = 250 shares -> min = 250 (cash-limited)
  const cashLimited = computeDualCapPositionSize({
    equity: 10000,
    cashAvailable: 5000,
    riskBudgetPct: 0.01,
    entryPrice: 20,
    invalidationPrice: 19.9,
    lotSize: 1,
    buyFeeRate: 0,
    roundTripCostPerShare: 0,
    maxSlotWeight: 1
  });
  assert.equal(cashLimited.qtyByRisk, 1000);
  assert.equal(cashLimited.qtyByCash, 250);
  assert.equal(cashLimited.qty, 250);
  assert.equal(cashLimited.limitingConstraint, 'cash');

  // A-share 100-share lot rounding + slot cap
  const aShare = computeDualCapPositionSize({
    equity: 100000,
    cashAvailable: 100000,
    riskBudgetPct: 0.01,
    entryPrice: 10,
    invalidationPrice: 9.5,
    lotSize: 100,
    buyFeeRate: 0.0003,
    roundTripCostPerShare: 0.02,
    maxSlotWeight: 1 / 6
  });
  assert.equal(aShare.qty % 100, 0);
  assert.equal(aShare.qtyBySlotCap, 1600);
  assert.equal(aShare.qty, 1600);
  assert.equal(aShare.limitingConstraint, 'slot-cap');
});

test('2-strike retry cooldown (02·16:08) and A06 20-day rolling drawdown throttle', () => {
  const history = [
    { code: '000001', exitDate: '2026-10-08', exitIndex: 10, exitReason: 'stop-loss' },
    { code: '000001', exitDate: '2026-10-12', exitIndex: 12, exitReason: 'stop-loss' }
  ];
  const blocked = evaluateRetryCooldown(history, { code: '000001', asOfDate: '2026-10-14', asOfIndex: 14 });
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.consecutiveStops, 2);

  const expired = evaluateRetryCooldown(history, { code: '000001', asOfDate: '2026-10-22', asOfIndex: 20 });
  assert.equal(expired.blocked, false);

  const brokenStreak = [
    { code: '000001', exitDate: '2026-10-08', exitIndex: 10, exitReason: 'stop-loss' },
    { code: '000001', exitDate: '2026-10-10', exitIndex: 11, exitReason: 'time-close' },
    { code: '000001', exitDate: '2026-10-12', exitIndex: 12, exitReason: 'stop-loss' }
  ];
  assert.equal(evaluateRetryCooldown(brokenStreak, { code: '000001', asOfDate: '2026-10-13', asOfIndex: 13 }).blocked, false);

  // A06: 12 losing days (-100) + 8 winning days (+50) -> losingRatio=0.6, meanAllDays=-40 < 0, meanWinningDays=+50 > 0
  const pnl = [...Array(12).fill(-100), ...Array(8).fill(50)];
  const th = evaluateRollingDrawdownThrottle(pnl, { window: 20, losingDayRatioThreshold: 0.5, throttleScale: 0.5 });
  assert.equal(th.throttled, true);
  assert.equal(th.exposureScale, 0.5);
  assert.equal(th.meanAllDays, -40);
  assert.equal(th.meanWinningDays, 50);

  // Positive mean all days -> NOT throttled even with 50% losing days
  const pnlPos = [...Array(10).fill(-50), ...Array(10).fill(150)];
  const thPos = evaluateRollingDrawdownThrottle(pnlPos, { window: 20 });
  assert.equal(thPos.throttled, false);
  assert.equal(thPos.exposureScale, 1.0);
});

test('S14 9-row review ledger: 4-quadrant compliance, gap-over-stop excess R, and counterfactual delta', () => {
  const plan = {
    code: '000001',
    asOfDate: '2026-10-10',
    version: 'short-t1-4pillar-v2',
    entryMode: 'A-sweep-close',
    invalidationPrice: 9.0,
    targetPrice: 11.8,
    ictPa: { pdl: 9.5, pdh: 10.4, sweepState: 'swept-reclaim', clv01: 0.72, clvZone: 'upper', crtSetup: true },
    spaceRR: { rawRisk: 1.0, rrToNearest: 1.8, breakevenWinRate: 0.357, roundTripCostPerShare: 0.02 },
    riskSizing: { riskBudget: 1000, qty: 1000, limitingConstraint: 'risk', plannedRiskAmount: 1000 }
  };

  // Compliant loss with gap-over-stop: plannedRisk = 1000, netPnL = -1600 -> realizedR=-1.6, excessGapLossR=0.6
  const gapLoss = buildReviewLedgerEntry(
    plan,
    { filled: true, entryPrice: 10.0, qty: 1000 },
    { ruleCompliant: true, netPnL: -1600, earlyExitNetPnL: -900, plannedExitNetPnL: -1600, mfeR: 0.4, maeR: -1.6 }
  );
  assert.equal(gapLoss.audit.complianceBucket, 'compliant-loss');
  assert.equal(gapLoss.audit.failureBucket, 'execution-limit');
  assert.equal(gapLoss.audit.realizedR, -1.6);
  assert.equal(gapLoss.audit.excessGapLossR, 0.6);
  assert.equal(gapLoss.audit.earlyExitCounterfactualDelta, 700);
  // All 9 S14 sections present
  for (const key of ['scene', 'thesis', 'location', 'trigger', 'risk', 'management', 'exit', 'audit', 'nextAction']) {
    assert.ok(key in gapLoss, `missing S14 section ${key}`);
  }

  // Violation win (dangerous after win streaks, D02!)
  const violWin = buildReviewLedgerEntry(
    plan,
    { filled: true, entryPrice: 10.0, qty: 1000 },
    { ruleCompliant: false, netPnL: 800 }
  );
  assert.equal(violWin.audit.complianceBucket, 'violation-win');

  // Disciplined skip (unfilled funnel)
  const skipped = buildReviewLedgerEntry(plan, { filled: false, disciplinedSkip: true }, {});
  assert.equal(skipped.audit.complianceBucket, 'unfilled');
  assert.equal(skipped.audit.funnelStatus, 'skipped-disciplined');
});
