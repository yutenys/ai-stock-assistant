'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MULTI_HORIZON_VERSION,
  HORIZON_PROFILES,
  computeVolCV20,
  computeIdealRevAmt20,
  computeUpperShadowInfo,
  computeIdealAmp20,
  computeOnMinusInt20,
  computeSkew20,
  summarizeMicrostructure,
  extractMultiHorizonFeatures,
  resolveHorizonResistance,
  scoreHorizonCandidate,
  buildHorizonPlan,
  evaluateAllHorizons
} = require('../lib/multi-horizon-alpha');
const { classifyShortT1Regime } = require('../lib/short-t1-alpha');

function makeBars({ len = 140, start = 10, step = 0.01, volumeLots = 40000, tail = [] } = {}) {
  const bars = [];
  for (let i = 0; i < len; i++) {
    const close = Number((start + i * step).toFixed(2));
    const open = Number((close * 1.002).toFixed(2));
    const high = Number((Math.max(open, close) * 1.012).toFixed(2));
    const low = Number((Math.min(open, close) * 0.988).toFixed(2));
    const dt = new Date(Date.UTC(2026, 4, 1 + i));
    bars.push({
      date: dt.toISOString().slice(0, 10),
      open,
      close,
      high,
      low,
      volume: volumeLots
    });
  }
  tail.forEach((patch, idx) => {
    const pos = len - tail.length + idx;
    if (pos >= 0) bars[pos] = { ...bars[pos], ...patch };
  });
  return bars;
}

test('zero look-ahead invariance across short, mid, and long horizons', () => {
  const barsA = makeBars({ len: 140, start: 10, step: 0.01, volumeLots: 35000 });
  const barsB = barsA.map(b => ({ ...b }));
  const i = 125;
  for (let k = i + 1; k < barsB.length; k++) {
    barsB[k].open *= 1.9;
    barsB[k].high *= 2.2;
    barsB[k].low *= 0.4;
    barsB[k].close *= 2.0;
    barsB[k].volume *= 10;
  }
  const fA = extractMultiHorizonFeatures(barsA, i, { code: '000001' });
  const fB = extractMultiHorizonFeatures(barsB, i, { code: '000001' });
  assert.deepEqual(fA, fB);
  const reg = classifyShortT1Regime({ upRatio: 0.5 });
  for (const key of ['short', 'shortHighWin', 'shortCore', 'mid', 'midHighWin', 'long']) {
    assert.deepEqual(scoreHorizonCandidate(fA, key, reg), scoreHorizonCandidate(fB, key, reg));
  }
});

test('multi-horizon guardrails reject penny, illiquid, cautious-news, and limit boards', () => {
  const reg = classifyShortT1Regime({ upRatio: 0.5 });
  const penny = makeBars({ len: 130, start: 2.5, step: 0, volumeLots: 200000 });
  const fPenny = extractMultiHorizonFeatures(penny, 129, { code: '000001' });
  for (const key of ['short', 'mid', 'long']) {
    assert.equal(scoreHorizonCandidate(fPenny, key, reg).reason, 'illiquid');
  }

  const good = makeBars({ len: 130, start: 10, step: 0.01, volumeLots: 40000 });
  const fNews = extractMultiHorizonFeatures(good, 129, { code: '000001', news: { sentiment: '偏谨慎' } });
  for (const key of ['short', 'mid', 'long']) {
    assert.equal(scoreHorizonCandidate(fNews, key, reg).reason, 'cautious-news');
  }

  const limitUp = makeBars({ len: 130, start: 10, step: 0, volumeLots: 40000, tail: [{ open: 10.5, close: 11.0, high: 11.0, low: 10.4 }] });
  const fLim = extractMultiHorizonFeatures(limitUp, 129, { code: '000001' });
  for (const key of ['short', 'mid', 'long']) {
    assert.equal(scoreHorizonCandidate(fLim, key, reg).reason, 'limit-board');
  }
});

test('buildHorizonPlan produces valid prices, dual-cap lot sizing, and S14 review template', () => {
  const bars = makeBars({ len: 130, start: 10, step: 0.005, volumeLots: 35000 });
  const f = extractMultiHorizonFeatures(bars, 129, { code: '000001' });
  const reg = classifyShortT1Regime({ upRatio: 0.5 });

  for (const key of ['short', 'shortHighWin', 'mid', 'midHighWin', 'long']) {
    const sc = scoreHorizonCandidate(f, key, reg);
    assert.equal(sc.eligible, true, `${key} should be eligible on steady low-vol fixture`);
    const plan = buildHorizonPlan(f, key, reg, sc, { equity: 100000 });
    assert.equal(plan.version, MULTI_HORIZON_VERSION);
    assert.equal(plan.holdDays, HORIZON_PROFILES[key].holdDays);
    assert.ok(plan.invalidationPrice < plan.entryReferencePrice);
    assert.ok(plan.targetPrice > plan.entryReferencePrice);
    assert.equal(plan.riskSizing.qty % 100, 0);
    assert.ok(plan.reviewTemplate && plan.reviewTemplate.scene && plan.reviewTemplate.audit);
    if (HORIZON_PROFILES[key].partialTakeProfitPct) {
      assert.ok(plan.partialTargetPrice > plan.entryReferencePrice);
      assert.ok(plan.partialTargetPrice < plan.targetPrice);
    }
  }
});

test('evaluateAllHorizons handles both short history and full history cleanly', () => {
  const bars = makeBars({ len: 130, start: 10, step: 0.005, volumeLots: 35000 });
  const shortRes = evaluateAllHorizons({ bars: bars.slice(-20), code: '000001' });
  assert.equal(shortRes.version, MULTI_HORIZON_VERSION);
  assert.equal(shortRes.bestHorizon, null);
  assert.equal(shortRes.short.reason, 'history-insufficient');
  assert.equal(shortRes.mid.reason, 'history-insufficient');
  assert.equal(shortRes.long.reason, 'history-insufficient');

  const fullRes = evaluateAllHorizons({
    bars,
    code: '000001',
    marketStats: { upRatio: 0.5 }
  });
  assert.equal(fullRes.version, MULTI_HORIZON_VERSION);
  assert.equal(fullRes.short.eligible, true);
  assert.equal(fullRes.mid.eligible, true);
  assert.equal(fullRes.long.eligible, true);
  assert.ok(['short', 'mid', 'long'].includes(fullRes.bestHorizon));
});

test('resolveHorizonResistance ignores 1-day pdh noise for mid/long and long enforces minSpaceRR 0.5', () => {
  const f = {
    close: 10,
    swingHigh60: 13.5,
    ictPa: { pdh: 10.02, pwh: 10.8, swingHigh10: 10.4, swingHigh20: 11.5, overheadBearFvg: null }
  };
  assert.equal(resolveHorizonResistance(f, 'mid', 10, 10.8), 10.8);
  assert.equal(resolveHorizonResistance(f, 'long', 10, 13.0), 11.5);
  assert.equal(resolveHorizonResistance(f, 'short', 10, 10.5), 10.4);

  const reg = classifyShortT1Regime({ upRatio: 0.5 });
  const tightLongF = {
    code: '000001', close: 10, amount: 8e7, logAmt: Math.log(8e7),
    ret1: 0, ret5: 0, ret20: 0.02, ret60: 0.05, volRatio5: 0.9, atrPct10: 0.02,
    ma20: 10, ma60: 9.8, vol20: 0.015, swingHigh60: 10.5,
    isLimitUp: false, isLimitDown: false, newsRejected: false,
    ictPa: { swingHigh20: 10.5, overheadBearFvg: null }
  };
  const blocked = scoreHorizonCandidate(tightLongF, 'long', reg);
  assert.equal(blocked.eligible, false);
  assert.equal(blocked.reason, 'tight-space-rr');
});

test('computeVolCV20 and computeIdealRevAmt20 preserve zero-lookahead invariance and reward stable chips / ideal reversal', () => {
  const calmBars = makeBars({ len: 130, start: 10, step: 0.005, volumeLots: 35000 });
  const spikyBars = calmBars.map((b, idx) => ({ ...b, volume: idx === 120 ? 350000 : 20000 }));
  assert.equal(computeVolCV20(calmBars, 125), 0);
  assert.ok(computeVolCV20(spikyBars, 125) > 1.0);
  assert.equal(computeVolCV20(calmBars, 10), 0);

  // Zero-lookahead check
  const mutated = spikyBars.map(b => ({ ...b }));
  for (let k = 126; k < mutated.length; k++) { mutated[k].close *= 3; mutated[k].volume *= 9; }
  assert.equal(computeVolCV20(spikyBars, 125), computeVolCV20(mutated, 125));
  assert.equal(computeIdealRevAmt20(spikyBars, 125), computeIdealRevAmt20(mutated, 125));

  const reg = classifyShortT1Regime({ upRatio: 0.5 });
  const fMidCalm = {
    code: '000001', close: 10, amount: 8e7, logAmt: Math.log(8e7),
    ret1: 0, ret5: -0.02, ret20: -0.04, ret60: 0.02, volRatio5: 0.9, atrPct10: 0.03,
    isLimitUp: false, isLimitDown: false, newsRejected: false, volCV20: 0.2
  };
  const fMidSpike = { ...fMidCalm, volCV20: 2.2 };
  assert.ok(scoreHorizonCandidate(fMidCalm, 'mid', reg).score > scoreHorizonCandidate(fMidSpike, 'mid', reg).score);

  const fLongGood = {
    code: '000001', close: 10, amount: 8e7, logAmt: Math.log(8e7),
    ret1: 0, ret5: 0, ret20: 0.01, ret60: 0.02, volRatio5: 0.9, atrPct10: 0.02,
    ma20: 10, ma60: 9.8, vol20: 0.015, swingHigh60: 13.5,
    isLimitUp: false, isLimitDown: false, newsRejected: false, idealRevAmt20: -0.15
  };
  const fLongBad = { ...fLongGood, idealRevAmt20: 0.15 };
  assert.ok(scoreHorizonCandidate(fLongGood, 'long', reg).score > scoreHorizonCandidate(fLongBad, 'long', reg).score);

  const tightCleanBars = calmBars.map(b => ({ ...b, high: Number((b.close * 1.005).toFixed(2)) }));
  const cleanUp = computeUpperShadowInfo(tightCleanBars, 125);
  assert.equal(cleanUp.label, '无明显抛压');
  const heavyBars = calmBars.map(b => ({ ...b, high: Number((b.close * 1.05).toFixed(2)) }));
  assert.equal(computeUpperShadowInfo(heavyBars, 125).label, '上影抛压偏重');
});

test('Wave 4 microstructure helpers preserve strict zero-lookahead invariance and detect risk flags', () => {
  const bars = makeBars({ len: 130, start: 10, step: 0.01, volumeLots: 35000 });
  const i = 100;
  const before = {
    idealAmp: computeIdealAmp20(bars, i),
    onMinusInt: computeOnMinusInt20(bars, i),
    skew: computeSkew20(bars, i),
    summary: summarizeMicrostructure(bars, i, { openReach20: 4 })
  };
  const mutated = bars.map(b => ({ ...b }));
  for (let k = i + 1; k < mutated.length; k++) {
    mutated[k].open *= 3; mutated[k].high *= 4; mutated[k].low *= 0.5; mutated[k].close *= 3.5; mutated[k].volume *= 10;
  }
  assert.deepEqual(computeIdealAmp20(mutated, i), before.idealAmp);
  assert.deepEqual(computeOnMinusInt20(mutated, i), before.onMinusInt);
  assert.deepEqual(computeSkew20(mutated, i), before.skew);
  assert.deepEqual(summarizeMicrostructure(mutated, i, { openReach20: 4 }), before.summary);
  assert.ok(before.summary.healthScore >= 15 && before.summary.healthScore <= 95);
  assert.equal(before.summary.openReach20, 4);

  // Lottery spike bar triggers skew & idealAmp warnings
  const spikeBars = makeBars({ len: 40, start: 10, step: 0, volumeLots: 35000 });
  spikeBars[39] = { ...spikeBars[39], open: 10, close: 11.9, high: 12.0, low: 9.9 };
  const spikeMs = summarizeMicrostructure(spikeBars, 39);
  assert.ok(spikeMs.skew20 > 1.5);
  assert.ok(spikeMs.riskFlags.includes('极端彩票脉冲警示'));
});
