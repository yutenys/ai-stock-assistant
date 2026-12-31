'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MULTI_HORIZON_VERSION,
  HORIZON_PROFILES,
  extractMultiHorizonFeatures,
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
