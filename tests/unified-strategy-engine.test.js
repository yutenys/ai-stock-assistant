'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  UNIFIED_STRATEGY_VERSION,
  UNIFIED_PORTFOLIO_WEIGHTS,
  computeOpenReach20,
  scoreUnifiedHorizonCandidate,
  evaluateUnifiedStrategy,
  rankUnifiedDailyPicks
} = require('../lib/unified-strategy-engine');
const {previousDay,overnight,assess,review}=require('../lib/morning-context');

test('isolated evidence keeps R19 order and never fills empty sessions with WFO',()=>{
  const picks=[{code:'000001',bid:10,price:10.1},{code:'000002',bid:12,price:12.2}];
  const args={separateEvidence:true,multiHorizonPicks:{short:[{code:'000003'}],mid:picks},
    morningAssessment:({code})=>({priority:code==='000002'?2:-2,cautious:true})};
  const empty=rankUnifiedDailyPicks(args).byHorizon;
  assert.deepEqual(empty.short,[]);
  const result=rankUnifiedDailyPicks({...args,cycleSession:{1:picks}}).byHorizon;
  assert.deepEqual(result.short.map(r=>r.code),picks.map(r=>r.code));
  assert.deepEqual(result.short[0].unified.executionPlan,{entryMode:'opening-only',holdDays:1,limitBid:10});
  assert.deepEqual(empty.mid.map(r=>r.code),['000001','000002']);
});

test('price response freezes prior range and does not infer intraday contraction',()=>{
  const {priceResponse}=require('../lib/morning-context');
  const bars=Array.from({length:22},(_,i)=>({date:i+1,low:9,high:11,close:10,volume:100}));
  Object.assign(bars[20],{close:12,high:13});
  Object.assign(bars[21],{low:10.9,high:12,close:11.9,volume:70});
  assert.match(priceResponse(bars,true),/缩量回踩前高 11.00/);
  assert.doesNotMatch(priceResponse(bars,false),/缩量/);
  Object.assign(bars[21],{high:14,close:11});
  assert.match(priceResponse(bars,true),/冲高回落/);
  Object.assign(bars[20],{low:8,high:10,close:9.5});
  Object.assign(bars[21],{low:9,high:11,close:10.9});
  assert.match(priceResponse(bars,true),/前低 9.00/);
});

test('lowProtect is carried into the mid-horizon execution plan',()=>{
  const result=rankUnifiedDailyPicks({
    separateEvidence:true,
    cycleSession:{20:[{code:'000001',name:'测试',price:10,bid:9.9}]},
    multiHorizonPicks:{mid:[{code:'000001',plan:{score:70,riskControl:'lowProtect',entryReferencePrice:10,holdDays:20}}]}
  });
  assert.equal(result.byHorizon.mid[0].unified.executionPlan.riskControl,'lowProtect');
});

test('morning news is bounded by the previous close and 09:00 Shanghai',()=>{
  const today='2026-12-28', prior=previousDay(today);
  assert.equal(prior,'2026-12-25');
  const times=['25T15:00:00','26T18:00:00','28T09:00:00','28T09:00:01'];
  const rows=times.map(title=>({title,time:Date.parse('2026-12-'+title+'+08:00')}));
  assert.deepEqual(overnight([...rows,rows[1]],prior,today,Infinity).map(r=>r.title),[times[2],times[1]]);
  assert.equal(overnight(rows,prior,today,rows[1].time).length,1);
});

test('morning relative strength needs real flows and older direct risks override good news',()=>{
  const item={code:'600001',name:'测试公司',price:10,bid:9.9,weight:20};
  const group={count:20,median:2,width:.7,flow:1e8,phase:'转入'};
  const stock={industry:'电池',change:1,flow:null};
  const ctx={close:{up:30,down:10,byCode:{'600001':stock},groups:{电池:group}},news:[]};
  assert.equal(assess(ctx,item).priority,0);
  stock.flow=1e6;
  const sup=assess(ctx,item);
  assert.equal(sup.status,'补涨观察');
  assert.equal(sup.pricingLabel,'未充分反映');
  Object.assign(group,{median:-2,width:.2,flow:-1e8});
  assert.equal(assess(ctx,item).status,'补跌风险');
  ctx.news=['首次回购','拟减持'].map(title=>({title,time:1,source:'公告',code:item.code}));
  assert.equal(assess(ctx,item).cautious,true);
  const result=rankUnifiedDailyPicks({cycleSession:{1:[item]},morningAssessment:r=>assess(ctx,r)});
  assert.equal(result.counts.short,0);
});

test('morning review rejects stale data and distinguishes net recovery from persistence',()=>{
  const date='2026-12-29', quote={tradeDate:date,amount:10000,volume:10,low:9,high:11,price:10.5};
  const m={changes:{5:10000,15:5000},flowTime:'10:00'};
  assert.match(review(date,quote,m),/持续性待确认.*站上/);
  m.changes[15]=20000;
  assert.match(review(date,quote,m),/均净流入/);
  assert.match(review('2026-12-30',quote,m),/待核验/);
  assert.match(review(date,{...quote,stale:true},m),/待核验/);
});

function makeBars(count = 130, gapEvery = 0) {
  return Array.from({ length: count }, (_, i) => {
    const prev = 10 + Math.max(0, i - 1) * 0.01;
    const isGap = gapEvery > 0 && i > 0 && i % gapEvery === 0;
    const open = Number((isGap ? prev * 0.98 : prev * 1.002).toFixed(2));
    const close = Number((10 + i * 0.01).toFixed(2));
    return [
      new Date(Date.UTC(2026, 4, 1 + i)).toISOString().slice(0, 10),
      open,
      close,
      Number((Math.max(open, close) * 1.01).toFixed(2)),
      Number((Math.min(open, close) * 0.99).toFixed(2)),
      35000
    ];
  });
}

test('computeOpenReach20 and scoreUnifiedHorizonCandidate apply 12Y-R19 openReach20 bonus strictly causally', () => {
  const flatBars = makeBars(80, 0);
  const gapBars = makeBars(80, 4); // ~5 gap-down opens in trailing 20 bars
  assert.equal(computeOpenReach20(flatBars), 0);
  assert.ok(computeOpenReach20(gapBars) >= 4);

  const fBase = {
    code: '000001', close: 10, amount: 8e7, logAmt: Math.log(8e7),
    ret1: -0.01, ret5: -0.03, ret20: -0.05, ret60: 0.02, intRet: -0.01, coOc3: 0.01,
    volRatio5: 0.9, atrPct10: 0.03, isLimitUp: false, isLimitDown: false, newsRejected: false,
    openReach20: 1
  };
  const fReach = { ...fBase, openReach20: 5 };
  const sBase = scoreUnifiedHorizonCandidate(fBase, 'short');
  const sReach = scoreUnifiedHorizonCandidate(fReach, 'short');
  assert.equal(sBase.eligible, true);
  assert.equal(sReach.eligible, true);
  assert.equal(sBase.openReach20BonusApplied, 0);
  assert.equal(sReach.openReach20BonusApplied, 0.10);
  assert.ok(Math.abs((sReach.score - sBase.score) - 0.10) < 1e-9);
});

test('evaluateUnifiedStrategy unifies all 6 engines and promotes 12Y+WFO strong resonance', () => {
  const bars = makeBars(130, 4);
  const res = evaluateUnifiedStrategy({
    code: '603198',
    name: '迎驾贡酒',
    quote: { code: '603198', name: '迎驾贡酒', price: 11.29, changePct: 0.5, tradeDate: '2026-12-29' },
    bars,
    marketStats: { upRatio: 0.52 },
    cycleMatch: { mid: { code: '603198', name: '迎驾贡酒', price: 11.29, bid: 11.10, weight: 9.5, flowVote: 1 } },
    shortRebound: { matched: true, route: 'R2', type: '强趋势回踩修复', state: 'condition-pending' },
    strategyEvaluations: [{ id: 'first-pullback', matched: true }],
    composite: { scores: { 短线: { score: 65 }, 波段: { score: 68 }, 中长线: { score: 60 } } },
    moduleLeaderProfile: { role: '板块核心龙头', scoreAdjustment: 4 }
  });
  assert.equal(res.version, UNIFIED_STRATEGY_VERSION);
  assert.deepEqual(UNIFIED_PORTFOLIO_WEIGHTS, { short: 0.20, mid: 0.40, long: 0.40 });
  assert.equal(res.engines.length, 7);
  assert.equal(res.consensusTier, 'strong-resonance');
  assert.equal(res.consensusLabel, '多策略强共振');
  assert.equal(res.actionVerdict, '优选低吸');
  assert.equal(res.exposureMultiplier, 1);
  assert.ok(res.bullishEngineCount >= 4);
  assert.ok(res.executionPlan);
  assert.equal(res.executionPlan.limitBid, 11.10);
  assert.ok(res.executionPlan.reviewTemplate);
});

test('evaluateUnifiedStrategy enforces policy anomaly hard-block, amber 0.6x throttle, DD throttle, and 2-strike cooldown', () => {
  const triggered = evaluateUnifiedStrategy({
    code: '300001',
    name: '特锐德',
    cycleMatch: { short: { code: '300001', price: 20, bid: 19.8 } },
    abnormalMovement: { active: true, policyStatus: 'triggered', summary: '3日偏离值已触发异动' }
  });
  assert.equal(triggered.consensusTier, 'risk-blocked');
  assert.equal(triggered.actionVerdict, '风控回避');
  assert.equal(triggered.exposureMultiplier, 0);
  assert.ok(triggered.hardBlocks.some(b => b.includes('政策监控异动')));

  const near = evaluateUnifiedStrategy({
    code: '300001',
    name: '特锐德',
    cycleMatch: { short: { code: '300001', price: 20, bid: 19.8 } },
    abnormalMovement: { active: true, policyStatus: 'near', summary: '距3日异动差2.1%' }
  });
  assert.notEqual(near.consensusTier, 'risk-blocked');
  assert.equal(near.exposureMultiplier, 0.6);
  assert.ok(near.softWarnings.some(w => w.includes('临近政策异动')));

  const pnl20 = Array.from({ length: 20 }, (_, i) => (i < 12 ? -100 : 50));
  const throttled = evaluateUnifiedStrategy({
    code: '000001',
    cycleMatch: { short: { code: '000001', price: 10, bid: 9.9 } },
    portfolioRisk: {
      asOfDate: '2026-12-30',
      dailyPnlSeries: pnl20,
      tradeHistory: [
        { code: '000001', exitDate: '2026-12-28', exitReason: 'stop-loss' },
        { code: '000001', exitDate: '2026-12-29', exitReason: 'stop-loss' }
      ]
    }
  });
  assert.equal(throttled.ddThrottle.throttled, true);
  assert.equal(throttled.retryCooldown.blocked, true);
  assert.equal(throttled.consensusTier, 'risk-blocked');
  assert.equal(throttled.exposureMultiplier, 0);
});

test('rankUnifiedDailyPicks deduplicates per horizon, boosts resonance first, and demotes policy-blocked stocks', () => {
  const ranked = rankUnifiedDailyPicks({
    todayDate: '2026-12-30',
    signalDate: '2026-12-29',
    multiHorizonDate: '2026-12-29',
    regimeLabel: '震荡轮动承接',
    cycleSession: {
      '1': [
        { code: '600001', name: '共振股', price: 10, bid: 9.9, weight: 20, flowVote: 1 },
        { code: '600002', name: '拦截股', price: 12, bid: 11.8, weight: 20, flowVote: 1 }
      ],
      '20': [],
      '60': [{ code: '603198', name: '迎驾贡酒', price: 46.6, bid: 47.53, weight: 9.5 }]
    },
    multiHorizonPicks: {
      short: [
        { code: '600001', name: '共振股', rawScore: 1.5, plan: { score: 85, entryReferencePrice: 10, entryLow: 9.9, entryHigh: 10.08, targetPrice: 10.5, invalidationPrice: 9.0, limitTakeProfitPct: 0.05, stopLossPct: 0.1, holdDays: 5 } },
        { code: '600003', name: 'WFO股', rawScore: 1.2, plan: { score: 78, entryReferencePrice: 8, entryLow: 7.92, entryHigh: 8.06, targetPrice: 8.4, invalidationPrice: 7.2, limitTakeProfitPct: 0.05, stopLossPct: 0.1, holdDays: 5 } }
      ],
      mid: [],
      long: []
    },
    abnormalByCode: {
      '600002': { active: true, policyStatus: 'triggered', summary: '已触发严重异动' }
    }
  });
  assert.equal(ranked.counts.short, 3);
  assert.equal(ranked.counts.mid, 0);
  assert.equal(ranked.counts.long, 1);
  assert.equal(ranked.counts.resonance, 1);
  assert.equal(ranked.byHorizon.short[0].code, '600001');
  assert.equal(ranked.byHorizon.short[0].isResonance, true);
  assert.equal(ranked.byHorizon.short.at(-1).code, '600002');
  assert.equal(ranked.byHorizon.short.at(-1).unified.consensusTier, 'risk-blocked');
});

test('rankUnifiedDailyPicks supports opt-in maxPerIndustry diversification with overflow backfill and sorts mid by score', () => {
  const ranked = rankUnifiedDailyPicks({
    todayDate: '2026-12-31',
    separateEvidence: true,
    maxPerIndustry: 1,
    topPerHorizon: 3,
    multiHorizonPicks: {
      mid: [
        { code: '601128', name: '常熟银行', industry: '银行', rawScore: 1.5, plan: { score: 85, entryReferencePrice: 6.2, holdDays: 15, riskControl: 'lowProtect', downsideRisk: 0.005 } },
        { code: '601997', name: '贵阳银行', industry: '银行', rawScore: 1.4, plan: { score: 82, entryReferencePrice: 5.9, holdDays: 15, riskControl: 'lowProtect', downsideRisk: 0.001 } },
        { code: '601900', name: '南方传媒', industry: '出版', rawScore: 1.3, plan: { score: 80, entryReferencePrice: 16.0, holdDays: 15 } }
      ]
    }
  });
  // First picks best bank + 出版, then backfills remaining slot with 2nd bank so count stays 3
  assert.deepEqual(ranked.byHorizon.mid.map(r => r.code), ['601128', '601900', '601997']);
});

test('regression: assess isolates company announcements from industry peers, overnight honors cutoffTime, and rank tolerates null morning', () => {
  const today = '2026-12-31';
  const prior = '2026-12-30';
  const rows = [
    { title: '09:05资讯', time: Date.parse('2026-12-31T09:05:00+08:00') },
    { title: '09:15资讯', time: Date.parse('2026-12-31T09:15:00+08:00') }
  ];
  assert.equal(overnight(rows, prior, today, Infinity, '09:00').length, 0);
  assert.deepEqual(overnight(rows, prior, today, Infinity, '09:12').map(r => r.title), ['09:05资讯']);

  const ctx = {
    close: { up: 30, down: 10, byCode: { '002074': { industry: '电池', change: 1, flow: 1e6 } }, groups: { 电池: { count: 20, median: 1, width: 0.7, flow: 1e8, phase: '转入' } } },
    news: [{ code: '300001', title: '某电池公司拟减持公告', source: '公司公告', time: Date.parse('2026-12-31T08:00:00+08:00') }]
  };
  const peer = assess(ctx, { code: '002074', name: '国轩高科', industry: '电池' });
  assert.notEqual(peer.status, '负面消息待核');
  assert.equal(peer.cautious, false);

  const safeRanked = rankUnifiedDailyPicks({
    todayDate: '2026-12-31',
    multiHorizonPicks: {
      mid: [
        { code: '000001', name: 'A', rawScore: 1.2, plan: { score: 80, entryReferencePrice: 10 } },
        { code: '000002', name: 'B', rawScore: 1.1, plan: { score: 78, entryReferencePrice: 10 } }
      ]
    },
    morningAssessment: () => null
  });
  assert.equal(safeRanked.byHorizon.mid.length, 2);

  // openReach20 bonus propagates to mh.short.plan.score and unifiedScore
  const gapBars = makeBars(80, 4);
  const withBonus = evaluateUnifiedStrategy({ code: '000001', bars: gapBars, marketStats: { upRatio: 0.5 } });
  assert.ok(withBonus.openReach20 >= 4);
  assert.ok(withBonus.microstructure && Number.isFinite(withBonus.microstructure.healthScore));
  assert.equal(withBonus.actionCard?.portfolioWeightsText, '20/40/40');
});

test('evaluateUnifiedStrategy integrates fundamentals as 7th engine with hard-landmine block and ranking support', () => {
  const { evaluateFundamentals } = require('../lib/fundamental-analysis');
  const goodFund = evaluateFundamentals({
    quarterRows: [{
      REPORT_DATE: '2026-09-30', REPORT_DATE_NAME: '2026三季报', REPORT_YEAR: '2026',
      EPSJB: 5, BPS: 30, MGJYXJJE: 6, PARENTNETPROFIT: 1e9, PARENTNETPROFITTZ: 22,
      KCFJCXSYJLR: 9.5e8, KCFJCXSYJLRTZ: 24, TOTALOPERATEREVETZ: 18,
      ROEKCJQ: 18, ZZCJLL: 12, XSMLL: 45, XSJLL: 22, ZCFZL: 28, LD: 2.8, NCO_NETPROFIT: 1.2
    }],
    quote: { peRatio: 16, pbRatio: 2.8, totalMarketCap: 800e8 }
  });
  const badFund = evaluateFundamentals({
    quarterRows: [{ REPORT_DATE_NAME: '2026三季报', BPS: -0.2, ZCFZL: 102, LD: 0.4, ROEJQ: -18, MGJYXJJE: -0.5 }]
  });

  const uGood = evaluateUnifiedStrategy({
    code: '600519',
    cycleMatch: { long: { code: '600519', price: 100, bid: 99 } },
    fundamental: goodFund
  });
  assert.equal(uGood.engines.find(e => e.key === 'fundamental')?.vote, 'bullish');
  assert.equal(uGood.actionCard.fundamentalGrade, goodFund.grade);
  assert.equal(uGood.exposureMultiplier, 1);

  const uBad = evaluateUnifiedStrategy({
    code: '000999',
    cycleMatch: { long: { code: '000999', price: 5, bid: 4.9 } },
    fundamental: badFund
  });
  assert.equal(uBad.consensusTier, 'risk-blocked');
  assert.equal(uBad.exposureMultiplier, 0);
  assert.ok(uBad.hardBlocks.some(b => b.includes('基本盘硬排雷')));

  const ranked = rankUnifiedDailyPicks({
    todayDate: '2026-12-31',
    separateEvidence: true,
    multiHorizonPicks: {
      long: [
        { code: '000999', name: '排雷股', rawScore: 1.5, plan: { score: 86, entryReferencePrice: 5, holdDays: 60 } },
        { code: '600519', name: '优质股', rawScore: 1.2, plan: { score: 78, entryReferencePrice: 100, holdDays: 60 } }
      ]
    },
    fundamentalsByCode: { '600519': goodFund, '000999': badFund }
  });
  assert.equal(ranked.byHorizon.long[0].code, '600519');
  assert.equal(ranked.byHorizon.long[1].unified.consensusTier, 'risk-blocked');
});
