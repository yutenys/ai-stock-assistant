#!/usr/bin/env node
'use strict';

/**
 * Full-Market Rolling Walk-Forward Out-of-Sample (WFO) A-Share T+1 Backtest Engine
 *
 * Uses `lib/short-t1-alpha.js` (v2) directly as the single source of truth!
 *
 * Strictly zero look-ahead:
 *   - Signal computed at day t close using bars[0..t] only.
 *   - Entry executed blindly at day t+1 open (zero auction peek!).
 *   - Rejects suspended/zero-volume opens and sealed/near-limit-up opens.
 *   - Enforces A-share T+1 sell lock (earliest sell = day t+2).
 *   - Sealed limit-down blocks exit and carries to next liquid bar.
 *   - Full A-share fees matching `RESEARCH_ACCOUNT_RULES`:
 *     commission 0.025% (min ¥5), stamp duty 0.05% (sell), transfer 0.001% (both),
 *     lot size 100 (STAR 200), AND 5 bps (1x repo default), 10 bps (2x repo default),
 *     and 20 bps (4x repo ultra-conservative stress test) + VWAP4 check.
 *   - Continuous-portfolio Rolling WFO: 120d train -> 40d strictly OOS, NO liquidation/reset at fold boundaries.
 */

const fs = require('node:fs');
const path = require('node:path');
const {
  SHORT_T1_ALPHA_VERSION,
  DEFAULT_CORE_WEIGHTS,
  DEFAULT_GUARDRAILS,
  classifyShortT1Regime,
  extractShortT1Features,
  scoreShortT1Candidate,
  boardLimitPct
} = require('../lib/short-t1-alpha');

const ROOT = path.resolve(__dirname, '..');
const QFQ_DIR = path.join(ROOT, 'data', 'research-qfq-2y');
const INITIAL_CASH = 100000;

function calcFees(amount, side) {
  const commission = Math.max(5, amount * 0.00025);
  const stampDuty = side === 'sell' ? amount * 0.0005 : 0;
  const transferFee = amount * 0.00001;
  return commission + stampDuty + transferFee;
}

function lotSizeOf(code) {
  return /^68[89]/.test(code) ? 200 : 100;
}

function loadMarket() {
  const t0 = Date.now();
  const meta = JSON.parse(fs.readFileSync(path.join(QFQ_DIR, 'meta.json'), 'utf8'));
  const stocks = [];
  const dateSet = new Set();
  for (const f of fs.readdirSync(QFQ_DIR)) {
    if (!/^\d{2}\.json$/.test(f)) continue;
    const obj = JSON.parse(fs.readFileSync(path.join(QFQ_DIR, f), 'utf8'));
    for (const [code, bars] of Object.entries(obj)) {
      const m = meta[code] || {};
      if (m.board === 'bse' || /^(92|8|4)/.test(code)) continue;
      if (/ST|退/i.test(m.name || '')) continue;
      if (!Array.isArray(bars) || bars.length < 80) continue;
      const dateIdx = new Map();
      for (let i = 0; i < bars.length; i++) {
        dateIdx.set(bars[i][0], i);
        dateSet.add(bars[i][0]);
      }
      stocks.push({ code, board: m.board || 'main', lim: boardLimitPct(code), lot: lotSizeOf(code), bars, dateIdx });
    }
  }
  const dates = [...dateSet].sort();
  console.log(`Loaded ${stocks.length} tradable non-BSE non-ST stocks across ${dates.length} dates in ${((Date.now() - t0) / 1000).toFixed(2)}s`);
  return { stocks, dates };
}

function precomputeDailyPanel(stocks, dates, startDate, endDate) {
  const t0 = Date.now();
  const panelDates = dates.filter(d => d >= startDate && d <= endDate);
  const panel = [];
  let prevUpRatio = null;

  for (const d of panelDates) {
    let tot = 0, up = 0, lu = 0, ld = 0, retSum = 0;
    const raw = [];
    for (let s = 0; s < stocks.length; s++) {
      const st = stocks[s];
      const i = st.dateIdx.get(d);
      if (i === undefined || i < 61) continue;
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
      raw.push([st, i]);
    }
    const upRatio = tot > 0 ? up / tot : 0.5;
    const stats = {
      upRatio,
      limitUpRatio: tot > 0 ? lu / tot : 0,
      limitDownRatio: tot > 0 ? ld / tot : 0,
      avgRet: tot > 0 ? retSum / tot : 0,
      prevUpRatio,
      totalStocks: tot
    };
    prevUpRatio = upRatio;
    const regime = classifyShortT1Regime(stats);

    const rows = [];
    for (let r = 0; r < raw.length; r++) {
      const [st, i] = raw[r];
      const f = extractShortT1Features(st.bars, i, { code: st.code, includeIctPa: false });
      if (!f) continue;
      rows.push({ st, i, f });
    }
    panel.push({ date: d, stats, regime, rows });
  }
  console.log(`Precomputed ${panel.length} daily cross-sections (${panel[0]?.date} .. ${panel.at(-1)?.date}) in ${((Date.now() - t0) / 1000).toFixed(2)}s`);
  return panel;
}

function simulatePortfolio(panel, selectFnOrByIdx, {
  slippageBps = 5,
  maxPositions = DEFAULT_GUARDRAILS.maxPositions,
  holdDays = DEFAULT_GUARDRAILS.holdDays,
  stopLossPct = DEFAULT_GUARDRAILS.stopLossPct,
  takeProfitPct = DEFAULT_GUARDRAILS.takeProfitPct,
  entryMode = 'open', // 'open' | 'vwap4'
  useExposureScale = false,
  enforceCrashHalt = false,
  startIdx = 0,
  initialCash = INITIAL_CASH
} = {}) {
  const slip = slippageBps / 10000;
  let cash = initialCash;
  const positions = [];
  const trades = [];
  const curve = [];
  let peakEquity = initialCash;
  let maxDD = 0;
  let intraBarAmbiguousCount = 0;

  let pending = null;
  for (let pIdx = startIdx; pIdx < panel.length; pIdx++) {
    const day = panel[pIdx];
    const d = day.date;

    // Execute prior-close orders before today's exits; never borrow future sale proceeds.
    if (pending) {
      for (const pick of pending.picks) {
        if (positions.length >= maxPositions) break;
        const st = pick.st;
        const iNext = st.dateIdx.get(d);
        if (iNext === undefined || iNext <= pick.i) continue;
        const bPrev = st.bars[pick.i];
        const bNext = st.bars[iNext];
        if (!(bNext[5] > 0)) continue;
        const upperLim = bPrev[2] * (1 + st.lim - 0.005);
        if (bNext[1] >= upperLim) continue; // unfillable limit-up open

        const rawEntry = entryMode === 'vwap4'
          ? (bNext[1] + bNext[2] + bNext[3] + bNext[4]) / 4
          : bNext[1];
        const fillBuy = Math.min(bPrev[2] * (1 + st.lim), rawEntry * (1 + slip));
        const budget = Math.min(cash * 0.995, pending.targetPerSlot);
        const lot = st.lot;
        const qty = Math.floor(budget / (fillBuy * (1 + 0.0003)) / lot) * lot;
        if (qty < lot) continue;
        const gross = fillBuy * qty;
        const total = gross + calcFees(gross, 'buy');
        if (total > cash) continue;
        cash -= total;
        positions.push({
          st,
          entryDate: d,
          buyPrice: fillBuy,
          qty,
          costTotal: total,
          holdCount: 0,
          maxHold: pick.holdDays ?? holdDays,
          stopPct: pick.stopPct ?? stopLossPct,
          tpPct: pick.tpPct ?? takeProfitPct,
          maxFavPrice: bNext[3],
          maxAdvPrice: bNext[4],
          regime: pending.regimeKey
        });
      }
      pending = null;
    }

    // 1. Exits (T+1 sell lock strictly enforced: entryDate < d)
    for (let k = positions.length - 1; k >= 0; k--) {
      const pos = positions[k];
      if (pos.entryDate >= d) continue;
      const barIdx = pos.st.dateIdx.get(d);
      if (barIdx === undefined) continue;
      const bar = pos.st.bars[barIdx];
      const prevBar = pos.st.bars[barIdx - 1];
      if (!(bar[5] > 0) || !prevBar) continue;
      const lim = pos.st.lim;
      const lowerLim = prevBar[2] * (1 - lim + 0.005);
      if (bar[3] === bar[4] && bar[2] <= lowerLim) continue; // sealed limit-down blocks exit

      pos.holdCount++;
      let sellRaw = null;
      let exitReason = '';
      const stopPrice = pos.buyPrice * (1 - pos.stopPct);
      const tpPrice = pos.buyPrice * (1 + pos.tpPct);
      if (bar[3] > pos.maxFavPrice) pos.maxFavPrice = bar[3];
      if (bar[4] < pos.maxAdvPrice) pos.maxAdvPrice = bar[4];
      const bothTouched = bar[4] <= stopPrice && bar[3] >= tpPrice;
      if (bothTouched) intraBarAmbiguousCount++;
      if (bar[1] <= stopPrice) { sellRaw = bar[1]; exitReason = 'gap-stop'; }
      else if (bar[1] >= tpPrice) { sellRaw = bar[1]; exitReason = 'gap-tp'; }
      else if (pos.holdCount >= pos.maxHold) { sellRaw = bar[2]; exitReason = 'time-close'; }

      if (sellRaw !== null && exitReason) {
        const fillPrice = Math.max(lowerLim, sellRaw * (1 - slip));
        const gross = fillPrice * pos.qty;
        const fee = calcFees(gross, 'sell');
        const net = gross - fee;
        const pnl = net - pos.costTotal;
        const plannedRisk = pos.costTotal * pos.stopPct;
        const realizedR = plannedRisk > 0 ? pnl / plannedRisk : 0;
        const excessGapLossR = plannedRisk > 0 ? Math.max(0, (-pnl - plannedRisk) / plannedRisk) : 0;
        const mfeR = plannedRisk > 0 ? ((pos.maxFavPrice - pos.buyPrice) * pos.qty) / plannedRisk : 0;
        const maeR = plannedRisk > 0 ? ((pos.maxAdvPrice - pos.buyPrice) * pos.qty) / plannedRisk : 0;
        cash += net;
        trades.push({
          code: pos.st.code,
          board: pos.st.board,
          entryDate: pos.entryDate,
          exitDate: d,
          buyPrice: pos.buyPrice,
          sellPrice: fillPrice,
          qty: pos.qty,
          costTotal: pos.costTotal,
          pnl,
          retPct: (pnl / pos.costTotal) * 100,
          holdDays: pos.holdCount,
          exitReason,
          plannedRisk,
          realizedR,
          excessGapLossR,
          mfeR,
          maeR,
          intraBarAmbiguous: bothTouched,
          regime: pos.regime
        });
        positions.splice(k, 1);
      }
    }

    // 2. Signals at day d close -> blind execution at day d+1 open
    const openSlots = maxPositions - positions.length;
    const blocked = enforceCrashHalt && day.regime.crashWarning;
    if (openSlots > 0 && !blocked && day.regime.allowNewEntry) {
      const heldCodes = new Set(positions.map(p => p.st.code));
      const selectFn = typeof selectFnOrByIdx === 'function' ? selectFnOrByIdx : selectFnOrByIdx[pIdx];
      const picks = selectFn ? selectFn(day, openSlots, heldCodes) : [];
      const scale = useExposureScale ? (day.regime.exposureScale ?? 1.0) : 1.0;
      const equityNow = cash + positions.reduce((s, p) => {
        const bi = p.st.dateIdx.get(d);
        return s + (bi !== undefined ? p.st.bars[bi][2] : p.buyPrice) * p.qty;
      }, 0);
      const targetPerSlot = (equityNow * scale) / maxPositions;

      pending = { picks, targetPerSlot, regimeKey: day.regime.key, lowRiskMode: day.lowRiskMode };
    }

    // 3. Mark-to-market
    let mv = 0;
    for (const p of positions) {
      const bi = p.st.dateIdx.get(d);
      mv += (bi !== undefined ? p.st.bars[bi][2] : p.buyPrice) * p.qty;
    }
    const equity = cash + mv;
    if (equity > peakEquity) peakEquity = equity;
    const dd = peakEquity > 0 ? ((peakEquity - equity) / peakEquity) * 100 : 0;
    if (dd > maxDD) maxDD = dd;
    curve.push({ date: d, equity, dd });
  }

  const lastEquity = curve.length ? curve[curve.length - 1].equity : initialCash;
  const totalReturnPct = ((lastEquity / initialCash) - 1) * 100;
  const wins = trades.filter(t => t.pnl > 0);
  const losses = trades.filter(t => t.pnl <= 0);
  const winRate = trades.length ? (wins.length / trades.length) * 100 : 0;
  const avgWin = wins.length ? wins.reduce((s, t) => s + t.pnl, 0) / wins.length : 0;
  const avgLoss = losses.length ? Math.abs(losses.reduce((s, t) => s + t.pnl, 0) / losses.length) : 0;
  const payoffRatio = avgLoss > 0 ? avgWin / avgLoss : 0;
  const totalPnL = trades.reduce((s, t) => s + t.pnl, 0);
  const maxWinPnL = trades.length ? Math.max(...trades.map(t => t.pnl)) : 0;
  const exTop1PnL = totalPnL - Math.max(0, maxWinPnL);
  const dailyRets = [];
  for (let i = 1; i < curve.length; i++) dailyRets.push(curve[i].equity / curve[i - 1].equity - 1);
  const top2IdxSet = new Set(dailyRets.map((r, idx) => ({ r, idx })).sort((a, b) => b.r - a.r).slice(0, 2).map(x => x.idx));
  let eqExTop2 = 1;
  for (let i = 0; i < dailyRets.length; i++) { if (!top2IdxSet.has(i)) eqExTop2 *= (1 + dailyRets[i]); }
  const exTop2DaysRetPct = (eqExTop2 - 1) * 100;
  const avgR = trades.length ? trades.reduce((s, t) => s + (t.realizedR || 0), 0) / trades.length : 0;
  const sumExcessGapLossR = trades.reduce((s, t) => s + (t.excessGapLossR || 0), 0);
  const avgMfeR = trades.length ? trades.reduce((s, t) => s + (t.mfeR || 0), 0) / trades.length : 0;
  const avgMaeR = trades.length ? trades.reduce((s, t) => s + (t.maeR || 0), 0) / trades.length : 0;
  const meanR = dailyRets.length ? dailyRets.reduce((s, x) => s + x, 0) / dailyRets.length : 0;
  const stdR = dailyRets.length > 1
    ? Math.sqrt(dailyRets.reduce((s, x) => s + (x - meanR) ** 2, 0) / (dailyRets.length - 1))
    : 0;
  const sharpe = stdR > 0 ? (meanR / stdR) * Math.sqrt(242) : 0;
  const activeWeeks = (panel.length - startIdx) / 5;
  return {
    totalReturnPct,
    lastEquity,
    tradesCount: trades.length,
    tradesPerWeek: activeWeeks > 0 ? trades.length / activeWeeks : 0,
    winRate,
    payoffRatio,
    maxDD,
    sharpe,
    totalPnL,
    maxWinPnL,
    exTop1PnL,
    exTop2DaysRetPct,
    avgR,
    sumExcessGapLossR,
    avgMfeR,
    avgMaeR,
    intraBarAmbiguousCount,
    y25: trades.filter(t => t.entryDate.startsWith('2025')).reduce((s, t) => s + t.pnl, 0),
    y26: trades.filter(t => t.entryDate.startsWith('2026')).reduce((s, t) => s + t.pnl, 0),
    trades,
    curve
  };
}

function baselineSelector(day, slots, heldCodes) {
  const scored = [];
  for (const row of day.rows) {
    const f = row.f;
    if (heldCodes.has(f.code) || f.isLimitUp || f.isLimitDown) continue;
    const trendBreakout = f.ret1 > 0.01 && f.volRatio1 >= 1.5 && f.volRatio1 <= 4.0 && f.close >= f.ma20 && f.ma20 >= f.ma60 * 0.99 && f.ret20 > 0.05;
    const rebound = f.ret60 < -0.08 && f.ret20 > 0.03 && f.close >= f.ma20;
    const r2 = f.ma20 >= f.ma60 * 0.99 && f.ret10 <= -0.02 && f.ret10 >= -0.15 && f.volRatio5 <= 1.05 && f.close >= f.ma20 * 0.97 && f.close >= f.ma5;
    if (!trendBreakout && !rebound && !r2) continue;
    const sc = (trendBreakout ? 80 + f.ret20 * 40 : 0) + (rebound ? 65 + f.ret20 * 30 : 0) + (r2 ? 70 - f.ret10 * 20 : 0);
    scored.push({ st: row.st, i: row.i, score: sc, holdDays: 2 });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, slots);
}

function makeFourPillarSelector(params = {}) {
  return (day, slots, heldCodes) => {
    const scored = [];
    for (const row of day.rows) {
      if (heldCodes.has(row.f.code)) continue;
      const res = scoreShortT1Candidate(row.f, day.regime, params);
      if (!res.eligible) continue;
      scored.push({
        st: row.st,
        i: row.i,
        score: res.score,
        holdDays: res.holdDays,
        stopPct: params.stopLossPct ?? DEFAULT_GUARDRAILS.stopLossPct,
        tpPct: params.takeProfitPct ?? DEFAULT_GUARDRAILS.takeProfitPct
      });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, slots);
  };
}

function printSummary(label, m) {
  console.log(
    `${label.padEnd(22)} | Ret=${m.totalReturnPct.toFixed(1).padStart(6)}% | Win=${m.winRate.toFixed(1).padStart(4)}% | Pay=${(m.payoffRatio || 0).toFixed(2)} | N=${String(m.tradesCount).padStart(3)} (${m.tradesPerWeek.toFixed(1)}/w) | DD=${m.maxDD.toFixed(1).padStart(4)}% | Sh=${m.sharpe.toFixed(2).padStart(4)} | Ex1=¥${Math.round(m.exTop1PnL).toString().padStart(6)} | Ex2d=${(m.exTop2DaysRetPct ?? 0).toFixed(1).padStart(5)}% | AvgR=${(m.avgR ?? 0).toFixed(3)} | GapR=${(m.sumExcessGapLossR ?? 0).toFixed(2)} | MFE=${(m.avgMfeR ?? 0).toFixed(2)} MAE=${(m.avgMaeR ?? 0).toFixed(2)} | Amb=${m.intraBarAmbiguousCount ?? 0}`
  );
}

function exTop1Inc(newTrades, baseTrades) {
  const baseKeys = new Set(baseTrades.map(t => `${t.code}|${t.entryDate}`));
  const inc = newTrades.filter(t => !baseKeys.has(`${t.code}|${t.entryDate}`));
  const tot = inc.reduce((s, t) => s + t.pnl, 0);
  const maxW = inc.length ? Math.max(...inc.map(t => t.pnl)) : 0;
  return { count: inc.length, total: newTrades.length, tot, maxW, ex1: tot - Math.max(0, maxW) };
}

function main() {
  console.log(`Strategy Engine: ${SHORT_T1_ALPHA_VERSION}`);
  const { stocks, dates } = loadMarket();
  const rawFull = precomputeDailyPanel(stocks, dates, '2024-10-08', '2026-12-29');
  const fullPanel = rawFull.filter(d => d.rows.length >= 1000);
  const twoYearPanel = fullPanel.filter(d => d.date >= '2024-12-30');
  console.log(`Panels: FULL=${fullPanel.length}d (${fullPanel[0]?.date}..${fullPanel.at(-1)?.date}), 2Y=${twoYearPanel.length}d`);

  const coreFn = makeFourPillarSelector({ weights: DEFAULT_CORE_WEIGHTS });

  console.log('\n=== 1. FULL HISTORY & 2Y (SINGLE SOURCE OF TRUTH: lib/short-t1-alpha.js v2) ===');
  for (const [lbl, pnl] of [['FULL', fullPanel], ['2Y', twoYearPanel]]) {
    for (const slip of [5, 10, 20]) {
      const bm = simulatePortfolio(pnl, baselineSelector, { slippageBps: slip, maxPositions: 4, holdDays: 2, stopLossPct: 0.05, takeProfitPct: 0.08, enforceCrashHalt: true });
      const cm = simulatePortfolio(pnl, coreFn, { slippageBps: slip, useExposureScale: true });
      printSummary(`${lbl} Base [${slip}bp]`, bm);
      printSummary(`${lbl} v2   [${slip}bp]`, cm);
      const inc = exTop1Inc(cm.trades, bm.trades);
      console.log(`   -> IncNew: ${inc.count}/${inc.total}, Ex1=¥${Math.round(inc.ex1)}`);
    }
    printSummary(`${lbl} v2 VWAP4 [10bp]`, simulatePortfolio(pnl, coreFn, { slippageBps: 10, entryMode: 'vwap4', useExposureScale: true }));
  }

  console.log('\n=== 2. CONTINUOUS ROLLING WFO (120d train -> 40d strictly OOS) ===');
  const wfoPool = [
    { name: 'C1_core',      weights: { liq: 0.55, ret5: 1.8, ret20: 0.7, intRet: 1.2, coOc3: 0.8 } },
    { name: 'C2_more_rev5', weights: { liq: 0.50, ret5: 2.2, ret20: 0.7, intRet: 1.2, coOc3: 0.8 } },
    { name: 'C3_more_liq',  weights: { liq: 0.65, ret5: 1.8, ret20: 0.6, intRet: 1.0, coOc3: 0.8 } },
    { name: 'C4_more_coOc', weights: { liq: 0.55, ret5: 1.8, ret20: 0.7, intRet: 1.2, coOc3: 1.2 } },
    { name: 'C5_balanced',  weights: { liq: 0.48, ret5: 2.0, ret20: 0.8, intRet: 1.4, coOc3: 0.6 } }
  ];
  const fns = wfoPool.map(c => makeFourPillarSelector({ weights: c.weights }));
  const TRAIN = 120, STEP = 40;
  for (const slip of [5, 10, 20]) {
    const byIdx = new Array(fullPanel.length).fill(null);
    for (let tStart = TRAIN; tStart < fullPanel.length; tStart += STEP) {
      const trainSlice = fullPanel.slice(tStart - TRAIN, tStart);
      let bestIdx = 0, bestSh = -Infinity;
      for (let c = 0; c < wfoPool.length; c++) {
        const tm = simulatePortfolio(trainSlice, fns[c], { slippageBps: slip, useExposureScale: true });
        if (tm.sharpe > bestSh) { bestSh = tm.sharpe; bestIdx = c; }
      }
      const tEnd = Math.min(fullPanel.length, tStart + STEP);
      for (let i = tStart; i < tEnd; i++) byIdx[i] = fns[bestIdx];
    }
    const oos = simulatePortfolio(fullPanel, byIdx, { slippageBps: slip, useExposureScale: true, startIdx: TRAIN });
    const base = simulatePortfolio(fullPanel, baselineSelector, { slippageBps: slip, maxPositions: 4, holdDays: 2, stopLossPct: 0.05, takeProfitPct: 0.08, enforceCrashHalt: true, startIdx: TRAIN });
    printSummary(`WFO-OOS [${slip}bp]`, oos);
    printSummary(`BaseOOS [${slip}bp]`, base);
    const inc = exTop1Inc(oos.trades, base.trades);
    console.log(`   -> WFO IncNew: ${inc.count}/${inc.total}, Ex1=¥${Math.round(inc.ex1)}`);
  }
}

if (require.main === module) main();

module.exports = { loadMarket, precomputeDailyPanel, simulatePortfolio, baselineSelector, makeFourPillarSelector, printSummary };
