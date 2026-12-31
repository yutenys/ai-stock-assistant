'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  INTRADAY_T_VERSION,
  T_COST_CONFIG,
  INTRADAY_T_KNOWLEDGE_CARDS,
  computeIntradayVwap,
  classifyTradingWindow,
  detectMinuteDivergence,
  computeTQuota,
  evaluateIntradayTPlan
} = require('../lib/intraday-t-engine');

test('intraday-t-engine stays pure UMD with zero require() calls', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'intraday-t-engine.js'), 'utf8');
  assert.equal(/\brequire\s*\(/.test(src), false);
  assert.equal(INTRADAY_T_VERSION, 'intraday-t-v1');
  assert.equal(INTRADAY_T_KNOWLEDGE_CARDS.length, 6);
  assert.equal(T_COST_CONFIG.totalCostPct, 0.25);
});

test('computeIntradayVwap prefers valid quote VWAP and falls back to minute bars', () => {
  const qVwap = computeIntradayVwap({ amount: 11200000, volume: 10000, low: 10.9, high: 11.5 }, null);
  assert.equal(qVwap.source, 'quote-vwap');
  assert.equal(qVwap.value, 11.2);

  const mVwap = computeIntradayVwap(
    { amount: null, volume: null },
    [{ close: 10, volume: 100 }, { close: 12, volume: 300 }]
  );
  assert.equal(mVwap.source, 'minute-vwap');
  assert.equal(mVwap.value, 11.5);

  const none = computeIntradayVwap({}, []);
  assert.equal(none.value, null);
  assert.equal(none.source, 'unavailable');
});

test('top divergence triggers reverse-T and bottom divergence triggers forward-T', () => {
  const topBars = Array.from({ length: 30 }, (_, i) => ({
    close: i < 15 ? 10.0 + i * 0.04 : 10.55 + (i - 15) * 0.015,
    high: 10.8,
    low: 10.0,
    volume: i < 15 ? 2000 : 1000
  }));
  const topDiv = detectMinuteDivergence(topBars, 10.3, 10.0, { price: 10.76, high: 10.8, low: 10.0, upperLimit: 11.0, lowerLimit: 9.0 });
  assert.equal(topDiv.key, 'top-divergence');
  assert.equal(topDiv.bias, 'bear');

  const revPlan = evaluateIntradayTPlan({
    code: '600519',
    name: '测试股',
    quote: { price: 10.76, high: 10.8, low: 10.0, prevClose: 10.0, amount: 10300000, volume: 10000, upperLimit: 11.0, lowerLimit: 9.0, mainNetInflow: -5e6 },
    minuteRows: topBars,
    clockMinute: 600,
    isTradingDayFlag: true
  });
  assert.equal(revPlan.action, 'reverse-t');
  assert.ok(revPlan.expectedGrossSpreadPct > 0);
  assert.equal(revPlan.triggers.length, 6);

  const botBars = Array.from({ length: 30 }, (_, i) => ({
    close: i < 15 ? 10.6 - i * 0.04 : 10.0 + (i - 15) * 0.008,
    high: 10.6,
    low: 9.95,
    volume: i < 15 ? 2200 : 900
  }));
  const fwdPlan = evaluateIntradayTPlan({
    code: '000001',
    quote: { price: 10.08, high: 10.6, low: 9.95, prevClose: 10.4, amount: 10300000, volume: 10000, upperLimit: 11.44, lowerLimit: 9.36, mainNetInflow: 3e6 },
    minuteRows: botBars,
    clockMinute: 600,
    isTradingDayFlag: true
  });
  assert.equal(fwdPlan.action, 'forward-t');
});

test('forbid guards catch limit-up/down, policy anomaly, crash drop, and narrow amplitude', () => {
  const limitUp = evaluateIntradayTPlan({
    code: '600001',
    quote: { price: 11.0, prevClose: 10.0, upperLimit: 11.0, lowerLimit: 9.0, high: 11.0, low: 10.2 },
    clockMinute: 600
  });
  assert.equal(limitUp.action, 'forbid');

  const anomaly = evaluateIntradayTPlan({
    code: '600001',
    quote: { price: 10.5, prevClose: 10.0, upperLimit: 11.0, lowerLimit: 9.0, high: 10.8, low: 10.0 },
    analysis: { abnormalMovement: { policyStatus: 'triggered' } },
    clockMinute: 600
  });
  assert.equal(anomaly.action, 'forbid');

  const crash = evaluateIntradayTPlan({
    code: '600001',
    quote: { price: 9.3, changePct: -7.0, prevClose: 10.0, upperLimit: 11.0, lowerLimit: 9.0, high: 10.0, low: 9.25 },
    clockMinute: 600
  });
  assert.equal(crash.action, 'forbid');

  const narrow = evaluateIntradayTPlan({
    code: '600001',
    quote: { price: 10.02, prevClose: 10.0, upperLimit: 11.0, lowerLimit: 9.0, high: 10.05, low: 9.98, amplitude: 0.7 },
    clockMinute: 600
  });
  assert.equal(narrow.action, 'forbid');

  const unwind = evaluateIntradayTPlan({
    code: '600001',
    quote: { price: 10.2, prevClose: 10.0, upperLimit: 11.0, lowerLimit: 9.0, high: 10.4, low: 9.9 },
    clockMinute: 875 // 14:35
  });
  assert.equal(unwind.action, 'unwind-only');
  assert.equal(classifyTradingWindow(875).unwindOnly, true);
});

test('computeTQuota respects STAR 200-share rule, mainboard 100-share rule, and no-base warning', () => {
  const starPos = computeTQuota('688041', { quantity: 1000, sellableQty: 600 }, 50);
  assert.equal(starPos.hasBasePosition, true);
  assert.equal(starPos.isStar, true);
  assert.ok(starPos.tQtyLow >= 200 && starPos.tQtyHigh <= 300);

  const mainPos = computeTQuota('600519', { quantity: 1000, sellableQty: 1000 }, 100);
  assert.equal(mainPos.hasBasePosition, true);
  assert.equal(mainPos.tQtyLow, 300);
  assert.equal(mainPos.tQtyHigh, 500);
  assert.equal(mainPos.keepBaseQty, 500);

  const noPos = computeTQuota('000001', null, 10);
  assert.equal(noPos.hasBasePosition, false);
  assert.equal(noPos.tQtyLow, 100);
  assert.match(noPos.note, /无模拟底仓/);
});
