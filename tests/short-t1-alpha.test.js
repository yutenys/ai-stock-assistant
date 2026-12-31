'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  SHORT_T1_ALPHA_VERSION,
  classifyShortT1Regime,
  resolveRealFundFlowPct,
  extractShortT1Features,
  scoreShortT1Candidate,
  buildShortT1Plan,
  evaluateShortT1Alpha
} = require('../lib/short-t1-alpha');
const { evaluateShortRebound } = require('../lib/short-rebound');

function makeBars({ len = 80, start = 10, step = -0.02, volumeLots = 40000, tail = [] } = {}) {
  const bars = [];
  for (let i = 0; i < len; i++) {
    const close = Number((start + i * step).toFixed(2));
    const open = Number((close * 1.005).toFixed(2));
    const high = Number((Math.max(open, close) * 1.012).toFixed(2));
    const low = Number((Math.min(open, close) * 0.988).toFixed(2));
    bars.push({
      date: `2026-${String(Math.floor(i / 28) + 8).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}`,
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

test('zero look-ahead invariance: mutating future bars never alters index i features or score', () => {
  const barsA = makeBars({ len: 80, start: 12, step: -0.03, volumeLots: 35000 });
  const barsB = barsA.map(b => ({ ...b }));
  const i = 65;
  for (let k = i + 1; k < barsB.length; k++) {
    barsB[k].open *= 1.8;
    barsB[k].high *= 2.0;
    barsB[k].low *= 0.5;
    barsB[k].close *= 1.9;
    barsB[k].volume *= 10;
  }
  const fA = extractShortT1Features(barsA, i, { code: '000001' });
  const fB = extractShortT1Features(barsB, i, { code: '000001' });
  assert.deepEqual(fA, fB);
  const reg = classifyShortT1Regime({ upRatio: 0.5 });
  assert.deepEqual(scoreShortT1Candidate(fA, reg), scoreShortT1Candidate(fB, reg));
});

test('classifyShortT1Regime covers all 6 states and missing stats fallback', () => {
  assert.equal(classifyShortT1Regime().key, 'neutral-reversion');
  const crash = classifyShortT1Regime({ upRatio: 0.10, limitDownRatio: 0.03, avgRet: -0.04 });
  assert.equal(crash.key, 'crash-halt');
  assert.equal(crash.crashWarning, true);
  assert.equal(crash.allowNewEntry, true);
  assert.equal(crash.exposureScale, 1.0);

  assert.equal(classifyShortT1Regime({ upRatio: 0.25 }).key, 'panic-recovery');
  assert.equal(classifyShortT1Regime({ upRatio: 0.38 }).key, 'weak-rotation');
  assert.equal(classifyShortT1Regime({ upRatio: 0.52 }).key, 'neutral-reversion');
  assert.equal(classifyShortT1Regime({ upRatio: 0.68 }).key, 'strong-continuation');

  const climax1 = classifyShortT1Regime({ upRatio: 0.80, prevUpRatio: 0.55 });
  const climax2 = classifyShortT1Regime({ upRatio: 0.80, prevUpRatio: 0.78 });
  assert.equal(climax1.key, 'climax-reversion');
  assert.equal(climax1.exposureScale, 1.0);
  assert.equal(climax2.exposureScale, 0.65);
});

test('Pillar 1 real fund flow: dip+inflow beats dip+outflow, yyqyx null pct derived, estimated ignored', () => {
  // yyqyx-public-page sets mainNetPct: null and provides mainNetAmount in CNY
  assert.equal(resolveRealFundFlowPct({ mainNetPct: null, mainNetAmount: 5e6, estimated: false }, 1e8), 5);
  assert.equal(resolveRealFundFlowPct({ mainNetPct: 6, estimated: true }, 1e8), null);
  assert.equal(resolveRealFundFlowPct(null, 1e8), null);

  const bars = makeBars({ len: 70, start: 12, step: -0.03, volumeLots: 35000 });
  const last = bars.length - 1;
  const fIn = extractShortT1Features(bars, last, {
    code: '000001',
    fundFlow: { mainNetPct: null, mainNetAmount: 2e6, positiveDays3: 2, estimated: false }
  });
  const fOut = extractShortT1Features(bars, last, {
    code: '000001',
    fundFlow: { mainNetPct: -4, positiveDays3: 0, estimated: false }
  });
  const fEst = extractShortT1Features(bars, last, {
    code: '000001',
    fundFlow: { mainNetPct: 8, estimated: true }
  });
  assert.equal(fIn.realFlowUsed, true);
  assert.equal(fEst.realFlowUsed, false);
  assert.ok(fIn.realFlowAdj > fOut.realFlowAdj);
  assert.equal(fEst.realFlowAdj, 0);
});

test('Pillar 3 real news expectation gap: cautious hard-reject, positive dip boost, chased trap penalty', () => {
  const dipBars = makeBars({ len: 70, start: 12, step: -0.02, volumeLots: 35000 });
  const last = dipBars.length - 1;
  const fCautious = extractShortT1Features(dipBars, last, { code: '000001', news: { sentiment: '偏谨慎' } });
  const reg = classifyShortT1Regime({ upRatio: 0.5 });
  assert.equal(fCautious.newsRejected, true);
  assert.equal(scoreShortT1Candidate(fCautious, reg).reason, 'cautious-news');

  const fPosDip = extractShortT1Features(dipBars, last, { code: '000001', news: { sentiment: '偏积极' } });
  assert.ok(fPosDip.eventScore > 0);

  const upBars = makeBars({ len: 70, start: 12, step: 0.0, volumeLots: 35000, tail: [{ open: 12.1, close: 12.34, high: 12.4, low: 12.05 }] });
  const fPosUp = extractShortT1Features(upBars, upBars.length - 1, { code: '000001', news: { sentiment: '偏积极' } });
  assert.ok(fPosUp.eventScore < 0);
});

test('Pillar 4 guardrails reject illiquid, penny, chase, expanded volume, high ATR, and limit boards', () => {
  const reg = classifyShortT1Regime({ upRatio: 0.5 });

  const penny = makeBars({ len: 70, start: 2.5, step: 0, volumeLots: 200000 });
  assert.equal(scoreShortT1Candidate(extractShortT1Features(penny, 69, { code: '000001' }), reg).reason, 'illiquid');

  const illiq = makeBars({ len: 70, start: 10, step: 0, volumeLots: 10000 }); // 10M CNY < 30M
  assert.equal(scoreShortT1Candidate(extractShortT1Features(illiq, 69, { code: '000001' }), reg).reason, 'illiquid');

  const chase = makeBars({ len: 70, start: 10, step: 0, volumeLots: 40000, tail: [{ open: 10.1, close: 10.45, high: 10.5, low: 10.05 }] });
  assert.equal(scoreShortT1Candidate(extractShortT1Features(chase, 69, { code: '000001' }), reg).reason, 'chase-block');

  const limitUp = makeBars({ len: 70, start: 10, step: 0, volumeLots: 40000, tail: [{ open: 10.5, close: 11.0, high: 11.0, low: 10.4 }] });
  assert.equal(scoreShortT1Candidate(extractShortT1Features(limitUp, 69, { code: '000001' }), reg).reason, 'limit-board');

  const expVol = makeBars({ len: 70, start: 10, step: 0, volumeLots: 40000, tail: Array.from({ length: 5 }, () => ({ volume: 80000 })) });
  assert.equal(scoreShortT1Candidate(extractShortT1Features(expVol, 69, { code: '000001' }), reg).reason, 'over-expanded-volume');

  const hiAtr = makeBars({ len: 70, start: 10, step: 0, volumeLots: 40000, tail: Array.from({ length: 10 }, () => ({ open: 10, close: 10, high: 10.5, low: 9.5 })) });
  assert.equal(scoreShortT1Candidate(extractShortT1Features(hiAtr, 69, { code: '000001' }), reg).reason, 'vol-out-of-range');
});

test('Pillar 4 monotonicity: smaller liquidity and deeper controlled dip score higher', () => {
  const reg = classifyShortT1Regime({ upRatio: 0.5 });
  const smallBars = makeBars({ len: 70, start: 10, step: -0.02, volumeLots: 40000 });
  const largeBars = makeBars({ len: 70, start: 10, step: -0.02, volumeLots: 400000 });
  const sSmall = scoreShortT1Candidate(extractShortT1Features(smallBars, 69, { code: '000001' }), reg);
  const sLarge = scoreShortT1Candidate(extractShortT1Features(largeBars, 69, { code: '000001' }), reg);
  assert.equal(sSmall.eligible, true);
  assert.equal(sLarge.eligible, true);
  assert.ok(sSmall.score > sLarge.score);

  const flatBars = makeBars({ len: 70, start: 10, step: 0, volumeLots: 40000 });
  const sFlat = scoreShortT1Candidate(extractShortT1Features(flatBars, 69, { code: '000001' }), reg);
  assert.ok(sSmall.score > sFlat.score);
});

test('buildShortT1Plan, evaluateShortT1Alpha, and evaluateShortRebound preserve contracts', () => {
  const bars = makeBars({ len: 70, start: 12, step: -0.025, volumeLots: 35000 });
  const res = evaluateShortT1Alpha({
    bars,
    code: '000001',
    marketStats: { upRatio: 0.48 },
    fundFlow: { mainNetPct: 3.5, positiveDays3: 2, estimated: false }
  });
  assert.equal(res.version, SHORT_T1_ALPHA_VERSION);
  assert.equal(res.eligible, true);
  assert.equal(res.realFlowUsed, true);
  assert.equal(res.holdDays, 3);
  assert.ok(res.plan);
  assert.equal(res.plan.holdDays, 3);
  assert.ok(res.plan.invalidationPrice < bars.at(-1).close);
  assert.ok(res.plan.targetPrice > bars.at(-1).close);
  assert.ok(Array.isArray(res.plan.evidence) && res.plan.evidence.length === 4);
  assert.ok(res.plan.ictPa && typeof res.plan.ictPa.sweepState === 'string');
  assert.ok(res.plan.spaceRR && typeof res.plan.spaceRR.valid === 'boolean');
  assert.ok(res.plan.riskSizing && res.plan.riskSizing.qty % 100 === 0);
  assert.ok(res.plan.entryMode);
  assert.ok(res.plan.reviewTemplate && res.plan.reviewTemplate.audit && res.plan.reviewTemplate.scene);

  const f = extractShortT1Features(bars, 69, { code: '000001' });
  assert.ok(f.ictPa && f.spaceRR);
  const reg = classifyShortT1Regime({ upRatio: 0.48 });
  const sc = scoreShortT1Candidate(f, reg);
  assert.equal(buildShortT1Plan(f, reg, sc).version, SHORT_T1_ALPHA_VERSION);

  // Backwards compatibility with evaluateShortRebound
  const sr = evaluateShortRebound({ bars, quote: { code: '000001', changePct: -0.5 }, marketStats: { upRatio: 0.48 } });
  assert.ok(sr.t1Alpha);
  assert.equal(sr.t1Alpha.version, SHORT_T1_ALPHA_VERSION);
  assert.ok(Array.isArray(sr.ictPaWarnings));
  assert.ok(sr.ictPaSummary && typeof sr.ictPaSummary.sweepState === 'string');
  // Short history still returns exact legacy shape without t1Alpha
  assert.deepEqual(evaluateShortRebound({ bars: bars.slice(-20) }), {
    matched: false, state: 'invalid', reasonCode: 'history-insufficient', missingEvidence: ['至少60根有效日线']
  });
});

test('regression: ictPa keeps swingHigh10/swingHigh20/overheadBearFvg, ret1>=3% outflow penalty applies, NaN fails closed', () => {
  const bars = makeBars({ len: 70, start: 10, step: 0, volumeLots: 40000, tail: [{ open: 10, close: 10.35, high: 10.4, low: 9.95 }] });
  const f = extractShortT1Features(bars, 69, {
    code: '000001',
    fundFlow: { mainNetPct: -3, positiveDays3: 0, estimated: false }
  });
  assert.ok(f.ictPa);
  assert.ok('swingHigh10' in f.ictPa);
  assert.ok('swingHigh20' in f.ictPa);
  assert.ok('overheadBearFvg' in f.ictPa);
  assert.equal(f.realFlowAdj, -0.40);

  const corruptBars = makeBars({ len: 70, start: 10, step: 0, volumeLots: 40000 });
  corruptBars[65].high = NaN;
  assert.equal(extractShortT1Features(corruptBars, 69, { code: '000001' }), null);

  const reg = classifyShortT1Regime({ upRatio: 0.5 });
  assert.equal(scoreShortT1Candidate({ ...f, atrPct10: NaN }, reg).eligible, false);
});
