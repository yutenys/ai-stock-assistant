'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  FUNDAMENTAL_VERSION,
  FUNDAMENTAL_KNOWLEDGE_CARDS,
  detectFinancialInstitution,
  inferReportScale,
  findPriorSamePeriodRow,
  computePiotroskiFScore,
  evaluateFundamentals
} = require('../lib/fundamental-analysis');

function makeHighQualityQuarters() {
  return [
    {
      REPORT_DATE: '2026-09-30 00:00:00',
      REPORT_DATE_NAME: '2026三季报',
      REPORT_YEAR: '2026',
      ORG_TYPE: '通用',
      EPSJB: 51.53,
      EPSJBTZ: 12.5,
      BPS: 216.95,
      MGWFPLR: 175.70,
      MGJYXJJE: 67.24,
      PARENTNETPROFIT: 64467425981,
      PARENTNETPROFITTZ: 14.2,
      KCFJCXSYJLR: 64324824599,
      KCFJCXSYJLRTZ: 15.1,
      TOTALOPERATEREVETZ: 12.8,
      DJD_DPNP_YOY: 16.5,
      DJD_DEDUCTDPNP_YOY: 17.2,
      DJD_DPNP_QOQ: 15.5,
      ROEJQ: 24.47,
      ROEKCJQ: 24.30,
      ZZCJLL: 21.45,
      ROIC: 23.27,
      XSMLL: 89.58,
      XSMLL_TB: 1.2,
      XSJLL: 50.94,
      ZCFZL: 11.90,
      ZCFZLTZ: -7.1,
      LD: 7.19,
      SD: 5.55,
      QYCS: 1.14,
      TOAZZL: 0.43,
      XSJXLYYSR: 1.05,
      JYXJLYYSR: 0.64,
      NCO_NETPROFIT: 1.26,
      YSZKZZTS: 1.5,
      INTEREST_DEBT_RATIO: 5.5
    },
    {
      REPORT_DATE: '2026-06-30 00:00:00',
      REPORT_DATE_NAME: '2026中报',
      REPORT_YEAR: '2026',
      ZZCJLL: 14.0,
      ZCFZL: 18.0,
      LD: 5.0,
      XSMLL: 88.0,
      TOAZZL: 0.28
    },
    {
      REPORT_DATE: '2025-09-30 00:00:00',
      REPORT_DATE_NAME: '2025三季报',
      REPORT_YEAR: '2025',
      ZZCJLL: 19.50,
      ZCFZL: 13.10,
      LD: 6.10,
      XSMLL: 88.50,
      TOAZZL: 0.40
    }
  ];
}

function makeAnnuals() {
  return [
    { REPORT_DATE: '2025-12-31', REPORT_DATE_NAME: '2025年报', REPORT_YEAR: '2025', EPSJB: 62.0, ROEKCJQ: 32.0, MGJYXJJE: 70.0 },
    { REPORT_DATE: '2024-12-31', REPORT_DATE_NAME: '2024年报', REPORT_YEAR: '2024', EPSJB: 56.0, ROEKCJQ: 30.0, MGJYXJJE: 62.0 },
    { REPORT_DATE: '2023-12-31', REPORT_DATE_NAME: '2023年报', REPORT_YEAR: '2023', EPSJB: 50.0, ROEKCJQ: 29.0, MGJYXJJE: 54.0 }
  ];
}

test('high-quality non-financial stock achieves A/A+ and exact same-period F-Score matching', () => {
  const quarters = makeHighQualityQuarters();
  const annuals = makeAnnuals();
  const prior = findPriorSamePeriodRow(quarters[0], quarters, annuals);
  assert.equal(prior.REPORT_DATE_NAME, '2025三季报'); // Must NOT match 2026中报

  const fScore = computePiotroskiFScore(quarters[0], prior, { isFinancial: false });
  assert.equal(fScore.available, 9);
  assert.equal(fScore.score, 9);
  assert.equal(fScore.grade, '卓越');

  const res = evaluateFundamentals({
    quarterRows: quarters,
    annualRows: annuals,
    quote: { peRatio: 18.5, pbRatio: 5.2, totalMarketCap: 1.8e12, floatMarketCap: 1.8e12 },
    industry: '白酒',
    name: '贵州茅台'
  });
  assert.equal(res.version, FUNDAMENTAL_VERSION);
  assert.equal(res.available, true);
  assert.equal(res.isFinancial, false);
  assert.equal(res.landmines.hasHard, false);
  assert.ok(['A+', 'A'].includes(res.gradeCode));
  assert.ok(res.score >= 78);
  assert.equal(res.dupont.driver, '高净利驱动');
  assert.equal(FUNDAMENTAL_KNOWLEDGE_CARDS.length, 6);
  // Q3 annualizeFactor = 4/3
  assert.ok(Math.abs(res.annualizedFactor - 4 / 3) < 1e-6);
  assert.equal(inferReportScale(quarters[0]).periodType, 'Q3');
  assert.equal(res.horizonFit.long.score >= 75, true);
  assert.match(res.summary, /基本盘/);
});

test('financial institution (bank) exempts non-financial debt/current/grossMargin landmines', () => {
  assert.equal(detectFinancialInstitution({ orgType: '银行', industry: '银行', name: '招商银行' }).isFinancial, true);
  const bankQ = [
    {
      REPORT_DATE: '2026-09-30',
      REPORT_DATE_NAME: '2026三季报',
      REPORT_YEAR: '2026',
      ORG_TYPE: '银行',
      EPSJB: 4.57,
      BPS: 46.87,
      MGJYXJJE: 5.80,
      PARENTNETPROFIT: 1.16e11,
      PARENTNETPROFITTZ: 3.5,
      KCFJCXSYJLR: 1.16e11,
      KCFJCXSYJLRTZ: 3.4,
      TOTALOPERATEREVETZ: 5.3,
      ROEJQ: 10.12,
      ROEKCJQ: 10.10,
      ZZCJLL: 0.87,
      XSJLL: 44.23,
      ZCFZL: 89.90,
      LD: 0.5,
      QYCS: 9.90,
      NCO_NETPROFIT: 1.25
    },
    {
      REPORT_DATE: '2025-09-30',
      REPORT_DATE_NAME: '2025三季报',
      REPORT_YEAR: '2025',
      ORG_TYPE: '银行',
      ZZCJLL: 0.85,
      XSJLL: 43.10
    }
  ];
  const res = evaluateFundamentals({
    quarterRows: bankQ,
    quote: { peRatio: 6.2, pbRatio: 0.82, totalMarketCap: 9.5e11 },
    industry: '银行',
    name: '招商银行'
  });
  assert.equal(res.isFinancial, true);
  assert.equal(res.institutionKind, '银行');
  assert.equal(res.landmines.hasHard, false);
  assert.ok(!res.landmines.soft.some(w => w.includes('杠杆偏高')));
  const exemptCount = res.fScore.items.filter(it => it.status === 'exempt').length;
  assert.equal(exemptCount, 3);
  assert.ok(res.score >= 70);
});

test('all four hard landmines trigger properly and cap score', () => {
  const negBps = evaluateFundamentals({
    quarterRows: [{ REPORT_DATE_NAME: '2026三季报', BPS: -0.5, ZCFZL: 105, LD: 0.4, ROEJQ: -15, MGJYXJJE: -0.2 }]
  });
  assert.equal(negBps.landmines.hasHard, true);
  assert.ok(negBps.score <= 32);
  assert.equal(negBps.gradeCode, 'D');
  assert.equal(negBps.horizonFit.short.exposureMultiplier, 0);
  assert.equal(negBps.horizonFit.mid.exposureMultiplier, 0);
  assert.equal(negBps.horizonFit.long.exposureMultiplier, 0);

  const debtCrisis = evaluateFundamentals({
    quarterRows: [{ REPORT_DATE_NAME: '2026三季报', BPS: 2.0, ZCFZL: 88, LD: 0.65, ROEJQ: 2, MGJYXJJE: 0.1 }]
  });
  assert.equal(debtCrisis.landmines.hasHard, true);
  assert.ok(debtCrisis.landmines.hard.some(h => h.includes('短债偿付危机')));

  const doubleCollapse = evaluateFundamentals({
    quarterRows: [{ REPORT_DATE_NAME: '2026三季报', BPS: 3.0, ROEJQ: -12, PARENTNETPROFIT: -1e8, PARENTNETPROFITTZ: -120, MGJYXJJE: -0.8 }]
  });
  assert.equal(doubleCollapse.landmines.hasHard, true);
  assert.ok(doubleCollapse.landmines.hard.some(h => h.includes('造血双崩')));

  const retainedLoss = evaluateFundamentals({
    quarterRows: [{ REPORT_DATE_NAME: '2026三季报', BPS: 1.5, MGWFPLR: -2.3, ROEJQ: -5 }]
  });
  assert.equal(retainedLoss.landmines.hasHard, true);
  assert.ok(retainedLoss.landmines.hard.some(h => h.includes('严重累计亏损')));
});

test('soft landmines warn without hard-blocking short horizon', () => {
  const res = evaluateFundamentals({
    quarterRows: [{
      REPORT_DATE: '2026-09-30',
      REPORT_DATE_NAME: '2026三季报',
      BPS: 5.0,
      PARENTNETPROFIT: 5e7,
      KCFJCXSYJLR: 1e7,
      TOTALOPERATEREVETZ: -20,
      PARENTNETPROFITTZ: -35,
      KCFJCXSYJLRTZ: -40,
      MGJYXJJE: -0.1,
      NCO_NETPROFIT: 0.2,
      ROEJQ: 4,
      ZCFZL: 74,
      INTEREST_DEBT_RATIO: 50,
      LD: 1.1,
      YSZKZZTS: 180,
      XSJXLYYSR: 0.65,
      XSMLL_TB: -6.5
    }],
    quote: { peRatio: 120, pbRatio: 6.5, totalMarketCap: 18e8 }
  });
  assert.equal(res.landmines.hasHard, false);
  assert.ok(res.landmines.soft.length >= 5);
  assert.equal(res.horizonFit.short.exposureMultiplier, 1.0);
  assert.ok(res.horizonFit.mid.scoreDelta < 0);
  assert.ok(res.horizonFit.long.scoreDelta < res.horizonFit.short.scoreDelta);
});

test('empty or missing data honestly returns unavailable without fabricating scores', () => {
  const res = evaluateFundamentals({});
  assert.equal(res.available, false);
  assert.equal(res.score, null);
  assert.equal(res.grade, '待核验');
  assert.equal(res.fScore.available, 0);
  assert.equal(res.horizonFit.short.score, null);
  assert.equal(res.horizonFit.short.scoreDelta, 0);
});
