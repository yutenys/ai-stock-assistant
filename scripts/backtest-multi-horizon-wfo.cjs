#!/usr/bin/env node
'use strict';

/**
 * Unified Multi-Horizon (Short / Mid / Long + Combined Portfolio) WFO Backtest Engine
 *
 * Uses `lib/multi-horizon-alpha.js` directly as single source of truth!
 * Strictly zero look-ahead, conservative intra-bar stop-first (S04 ambiguity audited),
 * reserved slot cash on dip-limit orders, T+1 sell lock, sealed limit-up/down blocking,
 * full A-share fees + 5/10/20bp slippage, continuous-portfolio rolling WFO.
 */

const {
  MULTI_HORIZON_VERSION,
  HORIZON_PROFILES,
  scoreHorizonCandidate
} = require('../lib/multi-horizon-alpha');
const {
  loadMarket,
  precomputeDailyPanel
} = require('./backtest-short-t1-wfo.cjs');

const INITIAL_CASH = 100000;

function calcFees(amount, side) {
  const commission = Math.max(5, amount * 0.00025);
  const stampDuty = side === 'sell' ? amount * 0.0005 : 0;
  const transferFee = amount * 0.00001;
  return commission + stampDuty + transferFee;
}

function augmentVol20(panel) {
  for (const day of panel) {
    for (const row of day.rows) {
      const bars = row.st.bars;
      const i = row.i;
      let sumR = 0, sumR2 = 0, cntR = 0;
      for (let k = Math.max(1, i - 19); k <= i; k++) {
        const pc = bars[k - 1][2];
        if (pc > 0) {
          const r = bars[k][2] / pc - 1;
          sumR += r;
          sumR2 += r * r;
          cntR++;
        }
      }
      const meanR = cntR > 0 ? sumR / cntR : 0;
      row.f.vol20 = cntR > 1 ? Math.sqrt(Math.max(0, (sumR2 - cntR * meanR * meanR) / (cntR - 1))) : 0;
    }
  }
}

function makeProfileSelector(horizonKey, params = {}) {
  return (day, slots, heldCodes) => {
    const scored = [];
    for (const row of day.rows) {
      if (heldCodes.has(row.f.code)) continue;
      const sc = scoreHorizonCandidate(row.f, horizonKey, day.regime, params);
      if (!sc.eligible) continue;
      scored.push({
        st: row.st,
        i: row.i,
        score: sc.score,
        holdDays: sc.holdDays,
        entryMode: sc.entryMode,
        limitDiscount: sc.limitDiscount,
        tpPct: sc.limitTakeProfitPct,
        partialTpPct: sc.partialTakeProfitPct,
        stopPct: sc.stopLossPct
      });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, slots);
  };
}

function simulateHorizon(panel, selectFnOrByIdx, profile, {
  slippageBps = 10,
  startIdx = 0,
  initialCash = INITIAL_CASH,
  returnSeries = false
} = {}) {
  const slip = slippageBps / 10000;
  const maxPositions = profile.maxPositions;
  const entryMode = profile.entryMode || 'open';
  const useExposureScale = Boolean(profile.useExposureScale);
  let cash = initialCash;
  const positions = [];
  const trades = [];
  const curve = [];
  let peakEquity = initialCash;
  let maxDD = 0;
  let intraBarAmbiguousCount = 0;
  let limitSubmitted = 0;
  let limitFilled = 0;

  let pending = null;
  for (let pIdx = startIdx; pIdx < panel.length; pIdx++) {
    const day = panel[pIdx];
    const d = day.date;

    // Execute prior-close orders before today's exits; never borrow future sale proceeds.
    if (pending) {
      let reservedCash = cash;
      for (const pick of pending.picks) {
        if (positions.length >= maxPositions) break;
        const st = pick.st;
        const iNext = st.dateIdx.get(d);
        if (iNext === undefined || iNext <= pick.i) continue;
        const bPrev = st.bars[pick.i];
        const bNext = st.bars[iNext];
        if (!(bNext[5] > 0)) continue;
        const upperLim = bPrev[2] * (1 + st.lim - 0.005);
        const lowerLim = bPrev[2] * (1 - st.lim + 0.005);
        if (bNext[1] >= upperLim) continue;
        if (entryMode === 'dip-limit' && bNext[1] <= lowerLim) continue;

        const budgetBase = entryMode === 'dip-limit' ? reservedCash : cash;
        const budget = Math.min(budgetBase * 0.995, pending.targetPerSlot);
        if (entryMode === 'dip-limit') {
          limitSubmitted++;
          reservedCash -= Math.min(reservedCash, pending.targetPerSlot);
        }

        let fillBuy = null;
        if (entryMode === 'dip-limit') {
          const disc = pick.limitDiscount ?? profile.limitDiscount ?? 0.985;
          const bid = Math.floor(bPrev[2] * disc * 100 + 0.0001) / 100;
          const openWithSlip = bNext[1] * (1 + slip);
          if (openWithSlip <= bid) fillBuy = Math.min(bPrev[2] * (1 + st.lim), openWithSlip);
          else if (bNext[4] * (1 + slip) < bid - 0.005) fillBuy = bid;
          else continue;
          limitFilled++;
        } else {
          fillBuy = Math.min(bPrev[2] * (1 + st.lim), bNext[1] * (1 + slip));
        }

        const lot = st.lot;
        const qty = Math.floor(budget / (fillBuy * (1 + 0.0003)) / lot) * lot;
        if (qty < lot) continue;
        const gross = fillBuy * qty;
        const total = gross + calcFees(gross, 'buy');
        if (total > cash) continue;
        cash -= total;
        const stopPct = pick.stopPct ?? profile.stopLossPct;
        positions.push({
          st,
          entryDate: d,
          buyPrice: fillBuy,
          activeStopPrice: fillBuy * (1 - stopPct),
          qty,
          costTotal: total,
          initialCostTotal: total,
          realizedPartialPnl: 0,
          partialDone: false,
          beArmed: false,
          holdCount: 0,
          maxHold: pick.holdDays ?? profile.holdDays,
          stopPct,
          tpPct: pick.tpPct ?? profile.limitTakeProfitPct,
          partialTpPct: pick.partialTpPct ?? profile.partialTakeProfitPct ?? null
        });
      }
      pending = null;
    }

    // 1. Exits (T+1 sell lock, conservative stop-first)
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
      if (bar[3] === bar[4] && bar[2] <= lowerLim) continue;

      pos.holdCount++;
      const openPx = bar[1], closePx = bar[2], highPx = bar[3], lowPx = bar[4];
      const stopPrice = pos.activeStopPrice;
      const tpPrice = pos.buyPrice * (1 + pos.tpPct);
      const bothTouched = lowPx <= stopPrice && highPx >= tpPrice;
      if (bothTouched) intraBarAmbiguousCount++;

      let sellRaw = null;
      let exitReason = '';
      if (openPx <= stopPrice) {
        sellRaw = openPx;
        exitReason = 'gap-stop';
      } else if (lowPx <= stopPrice) {
        sellRaw = Math.min(openPx, stopPrice);
        exitReason = pos.beArmed ? 'be-stop' : 'stop-loss';
      } else {
        if (pos.partialTpPct !== null && !pos.partialDone) {
          const pTarget = Math.ceil(pos.buyPrice * (1 + pos.partialTpPct) * 100) / 100;
          if (highPx >= pTarget + 0.005) {
            const halfQty = Math.ceil((pos.qty / 2) / pos.st.lot) * pos.st.lot;
            if (halfQty >= pos.st.lot && halfQty < pos.qty) {
              const fillP = Math.max(lowerLim, Math.max(openPx, pTarget) * (1 - slip));
              const grossP = fillP * halfQty;
              const netP = grossP - calcFees(grossP, 'sell');
              const costPortion = pos.costTotal * (halfQty / pos.qty);
              cash += netP;
              pos.realizedPartialPnl += (netP - costPortion);
              pos.costTotal -= costPortion;
              pos.qty -= halfQty;
              pos.partialDone = true;
              pos.beArmed = true;
              pos.activeStopPrice = Math.max(pos.activeStopPrice, pos.buyPrice * (1 + slip * 2 + 0.001));
            }
          }
        }
        const tpTarget = Math.ceil(tpPrice * 100) / 100;
        if (highPx >= tpTarget + 0.005) {
          sellRaw = Math.max(openPx, tpTarget);
          exitReason = openPx >= tpTarget ? 'gap-tp' : 'limit-tp';
        } else if (pos.holdCount >= pos.maxHold) {
          sellRaw = closePx;
          exitReason = 'time-close';
        }
      }

      if (sellRaw !== null && exitReason) {
        const fillPrice = Math.max(lowerLim, sellRaw * (1 - slip));
        const gross = fillPrice * pos.qty;
        const net = gross - calcFees(gross, 'sell');
        const totalPnl = (net - pos.costTotal) + pos.realizedPartialPnl;
        const plannedRisk = pos.initialCostTotal * pos.stopPct;
        cash += net;
        trades.push({
          code: pos.st.code,
          entryDate: pos.entryDate,
          exitDate: d,
          pnl: totalPnl,
          retPct: (totalPnl / pos.initialCostTotal) * 100,
          holdDays: pos.holdCount,
          exitReason,
          realizedR: plannedRisk > 0 ? totalPnl / plannedRisk : 0,
          excessGapLossR: plannedRisk > 0 ? Math.max(0, (-totalPnl - plannedRisk) / plannedRisk) : 0,
          intraBarAmbiguous: bothTouched
        });
        positions.splice(k, 1);
      }
    }

    // 2. Signals at day d close -> execute at day d+1
    const openSlots = maxPositions - positions.length;
    if (openSlots > 0 && day.regime.allowNewEntry) {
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
    curve.push({ date: d, equity });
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
  const meanR = dailyRets.length ? dailyRets.reduce((s, x) => s + x, 0) / dailyRets.length : 0;
  const stdR = dailyRets.length > 1
    ? Math.sqrt(dailyRets.reduce((s, x) => s + (x - meanR) ** 2, 0) / (dailyRets.length - 1))
    : 0;
  const sharpe = stdR > 0 ? (meanR / stdR) * Math.sqrt(242) : 0;
  const avgR = trades.length ? trades.reduce((s, t) => s + t.realizedR, 0) / trades.length : 0;
  const sumExcessGapLossR = trades.reduce((s, t) => s + t.excessGapLossR, 0);

  return {
    totalReturnPct,
    winRate,
    payoffRatio,
    tradesCount: trades.length,
    fillRate: limitSubmitted > 0 ? (limitFilled / limitSubmitted) * 100 : 100,
    maxDD,
    sharpe,
    exTop1PnL,
    exTop2DaysRetPct,
    avgR,
    sumExcessGapLossR,
    intraBarAmbiguousCount,
    ...(returnSeries ? { curve, dailyRets, trades } : {})
  };
}

function runWfo(fullPanel, horizonKey, weightPool, { trainDays = 120, stepDays = 40, slippageBps = 10 } = {}) {
  const profile = HORIZON_PROFILES[horizonKey];
  const fns = weightPool.map(w => makeProfileSelector(horizonKey, { weights: w }));
  const byIdx = new Array(fullPanel.length).fill(null);
  for (let tStart = trainDays; tStart < fullPanel.length; tStart += stepDays) {
    const trainSlice = fullPanel.slice(tStart - trainDays, tStart);
    let bestIdx = 0, bestSh = -Infinity;
    for (let c = 0; c < weightPool.length; c++) {
      const tm = simulateHorizon(trainSlice, fns[c], profile, { slippageBps });
      if (tm.sharpe > bestSh) { bestSh = tm.sharpe; bestIdx = c; }
    }
    const tEnd = Math.min(fullPanel.length, tStart + stepDays);
    for (let i = tStart; i < tEnd; i++) byIdx[i] = fns[bestIdx];
  }
  return simulateHorizon(fullPanel, byIdx, profile, { slippageBps, startIdx: trainDays });
}

function corr(a, b) {
  const n = Math.min(a.length, b.length);
  if (n < 2) return 0;
  let sa = 0, sb = 0;
  for (let i = 0; i < n; i++) { sa += a[i]; sb += b[i]; }
  const ma = sa / n, mb = sb / n;
  let cov = 0, va = 0, vb = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - ma, db = b[i] - mb;
    cov += da * db; va += da * da; vb += db * db;
  }
  return va > 0 && vb > 0 ? cov / Math.sqrt(va * vb) : 0;
}

function statsFromCurve(dates, rets) {
  let eq = 1, peak = 1, maxDD = 0;
  const byM = new Map();
  let prevEq = 1;
  for (let i = 0; i < rets.length; i++) {
    eq *= (1 + rets[i]);
    if (eq > peak) peak = eq;
    const dd = (peak - eq) / peak * 100;
    if (dd > maxDD) maxDD = dd;
    const ym = dates[i + 1].slice(0, 7);
    if (!byM.has(ym)) byM.set(ym, prevEq);
    prevEq = eq;
  }
  const meanR = rets.reduce((s, x) => s + x, 0) / rets.length;
  const stdR = Math.sqrt(rets.reduce((s, x) => s + (x - meanR) ** 2, 0) / Math.max(1, rets.length - 1));
  const sharpe = stdR > 0 ? (meanR / stdR) * Math.sqrt(242) : 0;
  const monthly = new Map();
  eq = 1;
  let mStartEq = 1, curM = '';
  for (let i = 0; i < rets.length; i++) {
    const ym = dates[i + 1].slice(0, 7);
    if (ym !== curM) {
      if (curM) monthly.set(curM, (eq / mStartEq - 1) * 100);
      curM = ym;
      mStartEq = eq;
    }
    eq *= (1 + rets[i]);
  }
  if (curM) monthly.set(curM, (eq / mStartEq - 1) * 100);
  const posM = [...monthly.values()].filter(v => v > 0).length;
  return { totalReturnPct: (eq - 1) * 100, maxDD, sharpe, posM, totalM: monthly.size, monthly };
}

function fmt(label, m) {
  return `${label.padEnd(28)} | Ret=${m.totalReturnPct.toFixed(1).padStart(6)}% | Win=${m.winRate.toFixed(1).padStart(4)}% | Pay=${m.payoffRatio.toFixed(2)} | N=${String(m.tradesCount).padStart(3)} | Fill=${m.fillRate.toFixed(0).padStart(3)}% | DD=${m.maxDD.toFixed(1).padStart(4)}% | Sh=${m.sharpe.toFixed(2).padStart(4)} | Ex1=¥${Math.round(m.exTop1PnL).toString().padStart(6)} | Ex2d=${m.exTop2DaysRetPct.toFixed(1).padStart(5)}% | AvgR=${m.avgR.toFixed(3)} | GapR=${m.sumExcessGapLossR.toFixed(2)} | Amb=${m.intraBarAmbiguousCount}`;
}

function main() {
  console.log(`Multi-Horizon Strategy Engine: ${MULTI_HORIZON_VERSION}`);
  const { stocks, dates } = loadMarket();
  const rawFull = precomputeDailyPanel(stocks, dates, '2024-10-08', '2026-12-29');
  const fullPanel = rawFull.filter(d => d.rows.length >= 1000);
  const twoYearPanel = fullPanel.filter(d => d.date >= '2024-12-30');
  augmentVol20(fullPanel);
  console.log(`Panels: FULL=${fullPanel.length}d (${fullPanel[0]?.date}..${fullPanel.at(-1)?.date}), 2Y=${twoYearPanel.length}d\n`);

  const trackKeys = ['short', 'shortHighWin', 'mid', 'midHighWin', 'long'];
  console.log('=== 1. INDIVIDUAL HORIZON ACCOUNTS (FULL 539d & 2Y 485d, Conservative Stop-First) ===');
  for (const key of trackKeys) {
    const prof = HORIZON_PROFILES[key];
    const fn = makeProfileSelector(key);
    for (const [lbl, pnl] of [['FULL', fullPanel], ['2Y', twoYearPanel]]) {
      for (const slip of [5, 10, 20]) {
        const m = simulateHorizon(pnl, fn, prof, { slippageBps: slip });
        console.log(fmt(`${key} ${lbl} [${slip}bp]`, m));
      }
    }
    console.log('');
  }

  console.log('=== 2. CONTINUOUS ROLLING WFO OOS ===');
  const pools = {
    short: {
      trainDays: 120, stepDays: 40,
      weights: [
        { liq: 0.55, ret5: 1.8, ret20: 0.7, intRet: 1.2, coOc3: 0.8 },
        { liq: 0.50, ret5: 2.2, ret20: 0.7, intRet: 1.2, coOc3: 0.8 },
        { liq: 0.65, ret5: 1.8, ret20: 0.6, intRet: 1.0, coOc3: 0.8 },
        { liq: 0.55, ret5: 1.8, ret20: 0.7, intRet: 1.2, coOc3: 1.2 }
      ]
    },
    mid: {
      trainDays: 120, stepDays: 60,
      weights: [
        { liq: 0.55, ret5: 1.2, ret20: 0.9, ret60: 0.4 },
        { liq: 0.60, ret5: 1.4, ret20: 0.8, ret60: 0.3 },
        { liq: 0.50, ret5: 1.0, ret20: 1.1, ret60: 0.5 },
        { liq: 0.55, ret5: 1.2, ret20: 0.9, ret60: 0.2 }
      ]
    },
    long: {
      trainDays: 120, stepDays: 60,
      weights: [
        { liq: 0.65, vol20: 10.0, ret20: 0.8, ret60: -0.3 },
        { liq: 0.60, vol20: 12.0, ret20: 0.7, ret60: -0.2 },
        { liq: 0.70, vol20: 8.0,  ret20: 0.9, ret60: -0.4 },
        { liq: 0.65, vol20: 10.0, ret20: 0.6, ret60: -0.3 }
      ]
    }
  };
  for (const key of ['short', 'mid', 'long']) {
    for (const slip of [10, 20]) {
      const m = runWfo(fullPanel, key, pools[key].weights, {
        trainDays: pools[key].trainDays, stepDays: pools[key].stepDays, slippageBps: slip
      });
      console.log(fmt(`WFO-OOS ${key} [${slip}bp]`, m));
    }
  }

  console.log('\n=== 3. UNIFIED 3-HORIZON PORTFOLIO (40% Short + 30% Mid + 30% Long @ 10bp) ===');
  for (const [lbl, pnl] of [['FULL 539d', fullPanel], ['2Y 485d', twoYearPanel]]) {
    const sM = simulateHorizon(pnl, makeProfileSelector('short'), HORIZON_PROFILES.short, { slippageBps: 10, returnSeries: true });
    const mM = simulateHorizon(pnl, makeProfileSelector('mid'), HORIZON_PROFILES.mid, { slippageBps: 10, returnSeries: true });
    const lM = simulateHorizon(pnl, makeProfileSelector('long'), HORIZON_PROFILES.long, { slippageBps: 10, returnSeries: true });
    const datesArr = sM.curve.map(c => c.date);
    const combRets = sM.dailyRets.map((r, i) => 0.4 * r + 0.3 * mM.dailyRets[i] + 0.3 * lM.dailyRets[i]);
    const comb = statsFromCurve(datesArr, combRets);
    const allT = [...sM.trades, ...mM.trades, ...lM.trades];
    const combWin = allT.length ? (allT.filter(t => t.pnl > 0).length / allT.length) * 100 : 0;
    console.log(`${lbl} Combo 40/30/30 | Ret=${comb.totalReturnPct.toFixed(1)}% | TradeWin=${combWin.toFixed(1)}% (N=${allT.length}) | DD=${comb.maxDD.toFixed(1)}% | Sh=${comb.sharpe.toFixed(2)} | PosM=${comb.posM}/${comb.totalM}`);
    console.log(`   Correlations: corr(S,M)=${corr(sM.dailyRets, mM.dailyRets).toFixed(2)}, corr(S,L)=${corr(sM.dailyRets, lM.dailyRets).toFixed(2)}, corr(M,L)=${corr(mM.dailyRets, lM.dailyRets).toFixed(2)}`);

    if (lbl === 'FULL 539d') {
      const sSt = statsFromCurve(datesArr, sM.dailyRets);
      const mSt = statsFromCurve(datesArr, mM.dailyRets);
      const lSt = statsFromCurve(datesArr, lM.dailyRets);
      console.log('\n=== 4. MONTHLY RETURNS BREAKDOWN (FULL 539d @ 10bp 2x slip) ===');
      console.log('Month   |  Short  |   Mid   |   Long  | Combo40/30/30');
      for (const ym of sSt.monthly.keys()) {
        const sv = sSt.monthly.get(ym) ?? 0;
        const mv = mSt.monthly.get(ym) ?? 0;
        const lv = lSt.monthly.get(ym) ?? 0;
        const cv = comb.monthly.get(ym) ?? 0;
        console.log(`${ym} | ${sv.toFixed(1).padStart(6)}% | ${mv.toFixed(1).padStart(6)}% | ${lv.toFixed(1).padStart(6)}% | ${cv.toFixed(1).padStart(7)}%`);
      }
      console.log(`PosMonths: S=${sSt.posM}/${sSt.totalM}, M=${mSt.posM}/${mSt.totalM}, L=${lSt.posM}/${lSt.totalM}, Combo=${comb.posM}/${comb.totalM}`);
    }
  }
}

if (require.main === module) main();

module.exports = { makeProfileSelector, simulateHorizon, runWfo };
