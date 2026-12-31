#!/usr/bin/env node
'use strict';

/**
 * Unified Multi-Strategy Zero-Lookahead WFO Optimization & A/B Ablation Harness
 *
 * Tests causal combinations of all 6 local strategy families without overfitting:
 *   - Base: multi-horizon-wfo-v1 (`short`, `mid`, `long`)
 *   - 12Y-R19 (`openingReachRank` / `shallow_exit` weak-close adaptive TP)
 *   - 12Y-R24 (`reserve` down-day ratio & cooling support stability)
 *   - Short-Rebound (`R1` oversold stabilization, `R2` shrinking pullback)
 *   - ICT/PA Risk Controls (`evaluateRollingDrawdownThrottle`, `evaluateRetryCooldown`, partial TP + breakeven)
 *
 * Strict execution realism:
 *   - Zero look-ahead (bars[0..i] only)
 *   - Blind t+1 open execution, T+1 sell lock, sealed limit-up/down blocking
 *   - Conservative intra-bar stop-first (Amb=0)
 *   - Full A-share fees + 5/10/20bp slippage
 *   - Continuous-portfolio rolling WFO-OOS + Ex-Top-1-Trade + Ex-Top-2-Days
 */

const {
  HORIZON_PROFILES,
  scoreHorizonCandidate
} = require('../lib/multi-horizon-alpha');
const {
  evaluateRollingDrawdownThrottle
} = require('../lib/ict-pa-structure');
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

/**
 * Attach lightweight scalar-only causal features (bars[0..i]). No heavy objects cached.
 */
function augmentUnifiedScalars(panel) {
  for (const day of panel) {
    for (const row of day.rows) {
      const bars = row.st.bars;
      const i = row.i;
      const f = row.f;
      if (i < 60) continue;

      let sumR = 0, sumR2 = 0, cntR = 0;
      let downDays60 = 0;
      let openReach20 = 0;
      let h10 = 0, l10 = Infinity;
      let s30 = 0;

      for (let k = i - 59; k <= i; k++) {
        const bk = bars[k];
        const bp = bars[k - 1];
        const pc = bp[2];
        if (pc > 0) {
          const r = bk[2] / pc - 1;
          if (r < 0) downDays60++;
          if (k >= i - 19) {
            sumR += r;
            sumR2 += r * r;
            cntR++;
            if ((bk[1] / pc) * 1.002 <= 0.99) openReach20++;
          }
        }
        if (k >= i - 29) s30 += bk[2];
        if (k >= i - 9) {
          if (bk[3] > h10) h10 = bk[3];
          if (bk[4] < l10) l10 = bk[4];
        }
      }

      const meanR = cntR > 0 ? sumR / cntR : 0;
      const vol20 = cntR > 1 ? Math.sqrt(Math.max(0, (sumR2 - cntR * meanR * meanR) / (cntR - 1))) : 0;
      const ma30 = s30 / 30;
      const c = bars[i][2];
      const h20 = bars[i][3]; // initialized below
      let hi20 = h20, lo20 = bars[i][4];
      for (let k = i - 19; k <= i; k++) {
        if (bars[k][3] > hi20) hi20 = bars[k][3];
        if (bars[k][4] < lo20) lo20 = bars[k][4];
      }
      const dd20 = hi20 > 0 ? c / hi20 - 1 : 0;
      const pb10 = h10 > 0 ? c / h10 - 1 : 0;
      const l3Min = Math.min(bars[i - 1][4], bars[i][4]);
      const lowStab = l3Min >= bars[i - 2][4] * 0.985 && c >= bars[i - 1][2];
      const prior3Hi = Math.max(bars[i - 3][3], bars[i - 2][3], bars[i - 1][3]);
      const reclaim = c >= f.ma5 || c >= prior3Hi;

      f.vol20 = vol20;
      f.ma30 = ma30;
      f.downDayRatio60 = downDays60 / 60;
      f.openReach20 = openReach20;
      f.reboundR1 = dd20 <= -0.08 && lowStab && reclaim && c >= lo20 * 1.025 ? 1 : 0;
      f.reboundR2 = f.ma20 >= ma30 * 0.99 && ma30 >= f.ma60 * 0.99 && pb10 <= -0.02 && pb10 >= -0.15 && f.volRatio5 <= 1.05 && c >= Math.min(f.ma20, ma30) * 0.97 && reclaim ? 1 : 0;
    }
  }
}

function makeUnifiedSelector(horizonKey, opts = {}) {
  const baseProfile = HORIZON_PROFILES[horizonKey];
  const bonusFn = opts.bonusFn || null;
  const filterFn = opts.filterFn || null;
  const weightOverride = opts.weights || null;
  const maxConsec = opts.maxConsecutiveStops ?? 2;
  const coolDays = opts.cooldownTradingDays ?? 5;
  return (day, slots, heldCodes, cooldownMap, dayIdx) => {
    const scored = [];
    for (const row of day.rows) {
      if (heldCodes.has(row.f.code)) continue;
      if (filterFn && !filterFn(row.f, day.regime)) continue;
      if (opts.useCooldown && cooldownMap) {
        const st = cooldownMap.get(row.f.code);
        if (st && st.streak >= maxConsec && dayIdx - st.lastIdx <= coolDays) continue;
      }
      const sc = scoreHorizonCandidate(row.f, horizonKey, day.regime, weightOverride ? { weights: weightOverride } : {});
      if (!sc.eligible) continue;
      const adj = bonusFn ? bonusFn(row.f, day.regime) : 0;
      scored.push({
        st: row.st,
        i: row.i,
        score: sc.score + adj,
        holdDays: opts.holdDays ?? sc.holdDays ?? baseProfile.holdDays,
        tpPct: opts.tpPct !== undefined ? opts.tpPct : (sc.limitTakeProfitPct ?? baseProfile.limitTakeProfitPct),
        partialTpPct: opts.partialTpPct !== undefined ? opts.partialTpPct : (sc.partialTakeProfitPct ?? baseProfile.partialTakeProfitPct ?? null),
        stopPct: opts.stopPct !== undefined ? opts.stopPct : (sc.stopLossPct ?? baseProfile.stopLossPct)
      });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, slots);
  };
}

function simulateUnified(panel, selectFnOrByIdx, profile, {
  slippageBps = 10,
  startIdx = 0,
  initialCash = INITIAL_CASH,
  returnSeries = false,
  useDdThrottle = false,
  ddThrottleWindow = 20,
  ddThrottleScale = 0.5,
  useShallowExit = false,
  shallowTpPct = 0.015,
  breakevenBuf = null
} = {}) {
  const slip = slippageBps / 10000;
  const maxPositions = profile.maxPositions;
  const useExposureScale = Boolean(profile.useExposureScale);

  let cash = initialCash;
  const positions = [];
  const trades = [];
  const cooldownMap = new Map();
  const curve = [];
  const dailyPnlSeries = [];
  let prevEquity = initialCash;
  let peakEquity = initialCash;
  let maxDD = 0;
  let ambCount = 0;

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
        if (bNext[1] >= upperLim) continue;

        const budget = Math.min(cash * 0.995, pending.targetPerSlot);
        const fillBuy = Math.min(bPrev[2] * (1 + st.lim), bNext[1] * (1 + slip));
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
          shallowArmed: false,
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
      const effTpPct = (useShallowExit && pos.shallowArmed) ? shallowTpPct : pos.tpPct;
      const tpPrice = pos.buyPrice * (1 + effTpPct);
      const bothTouched = lowPx <= stopPrice && highPx >= tpPrice;
      if (bothTouched) ambCount++;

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
              const buf = breakevenBuf !== null ? breakevenBuf : (slip * 2 + 0.001);
              pos.activeStopPrice = Math.max(pos.activeStopPrice, pos.buyPrice * (1 + buf));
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
          excessGapLossR: plannedRisk > 0 ? Math.max(0, (-totalPnl - plannedRisk) / plannedRisk) : 0
        });
        const isStop = exitReason === 'stop-loss' || exitReason === 'gap-stop';
        const prevCd = cooldownMap.get(pos.st.code);
        cooldownMap.set(pos.st.code, {
          streak: isStop ? ((prevCd?.streak || 0) + 1) : 0,
          lastIdx: pIdx
        });
        positions.splice(k, 1);
      }
    }

    // Track 12Y-R19 shallow weak-close adaptive exit strictly at close of entry day
    if (useShallowExit) {
      for (const pos of positions) {
        if (pos.entryDate === d && !pos.shallowArmed) {
          const bi = pos.st.dateIdx.get(d);
          if (bi !== undefined) {
            const b = pos.st.bars[bi];
            const rng = b[3] - b[4];
            const loc = rng > 0 ? (b[2] - b[4]) / rng : 0.5;
            const profit = b[2] / pos.buyPrice - 1;
            if (profit > -0.01 && profit <= 0 && loc < 0.5) pos.shallowArmed = true;
          }
        }
      }
    }

    // 2. Signals at day d close -> blind execute at day d+1 open
    const openSlots = maxPositions - positions.length;
    if (openSlots > 0 && day.regime.allowNewEntry) {
      const heldCodes = new Set(positions.map(p => p.st.code));
      const selectFn = typeof selectFnOrByIdx === 'function' ? selectFnOrByIdx : selectFnOrByIdx[pIdx];
      const picks = selectFn ? selectFn(day, openSlots, heldCodes, cooldownMap, pIdx) : [];
      let scale = useExposureScale ? (day.regime.exposureScale ?? 1.0) : 1.0;
      if (useDdThrottle) {
        const th = evaluateRollingDrawdownThrottle(dailyPnlSeries, {
          window: ddThrottleWindow,
          losingDayRatioThreshold: 0.5,
          throttleScale: ddThrottleScale
        });
        if (th.throttled) scale *= th.exposureScale;
      }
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
    dailyPnlSeries.push(equity - prevEquity);
    prevEquity = equity;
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

  return {
    totalReturnPct,
    winRate,
    payoffRatio,
    tradesCount: trades.length,
    maxDD,
    sharpe,
    exTop1PnL,
    exTop2DaysRetPct,
    ambCount,
    ...(returnSeries ? { curve, dailyRets, trades } : {})
  };
}

function statsFromRets(dates, rets) {
  let eq = 1, peak = 1, maxDD = 0;
  for (const r of rets) {
    eq *= (1 + r);
    if (eq > peak) peak = eq;
    const dd = (peak - eq) / peak * 100;
    if (dd > maxDD) maxDD = dd;
  }
  const meanR = rets.reduce((s, x) => s + x, 0) / rets.length;
  const stdR = Math.sqrt(rets.reduce((s, x) => s + (x - meanR) ** 2, 0) / Math.max(1, rets.length - 1));
  const sharpe = stdR > 0 ? (meanR / stdR) * Math.sqrt(242) : 0;
  const monthly = new Map();
  eq = 1;
  let mStart = 1, curM = '';
  for (let i = 0; i < rets.length; i++) {
    const ym = dates[i + 1].slice(0, 7);
    if (ym !== curM) {
      if (curM) monthly.set(curM, (eq / mStart - 1) * 100);
      curM = ym;
      mStart = eq;
    }
    eq *= (1 + rets[i]);
  }
  if (curM) monthly.set(curM, (eq / mStart - 1) * 100);
  const posM = [...monthly.values()].filter(v => v > 0).length;
  return { totalReturnPct: (eq - 1) * 100, maxDD, sharpe, posM, totalM: monthly.size };
}

function precomputeRankedByDay(panel, selectorFn, topK = 30) {
  const emptySet = new Set();
  return panel.map((day, idx) => selectorFn(day, topK, emptySet, null, idx));
}

function makeCachedDaySelector(rankedByDay, { useCooldown = false, maxConsecutiveStops = 2, cooldownTradingDays = 5 } = {}) {
  return (_day, slots, heldCodes, cooldownMap, dayIdx) => {
    const list = rankedByDay[dayIdx] || [];
    const out = [];
    for (let i = 0; i < list.length && out.length < slots; i++) {
      const pick = list[i];
      if (heldCodes.has(pick.st.code)) continue;
      if (useCooldown && cooldownMap) {
        const st = cooldownMap.get(pick.st.code);
        if (st && st.streak >= maxConsecutiveStops && dayIdx - st.lastIdx <= cooldownTradingDays) continue;
      }
      out.push(pick);
    }
    return out;
  };
}

function runWfoVariant(fullPanel, horizonKey, weightPool, selectorOpts, simOpts, trainDays = 120, stepDays = 40, preRankedCache = null) {
  const profile = HORIZON_PROFILES[horizonKey];
  const fns = weightPool.map((w, c) => {
    const ranked = (preRankedCache && preRankedCache[c])
      ? preRankedCache[c]
      : precomputeRankedByDay(fullPanel, makeUnifiedSelector(horizonKey, { ...selectorOpts, useCooldown: false, weights: w }), 30);
    const baseFn = makeCachedDaySelector(ranked, selectorOpts);
    return (_d, slots, held, cd, idx) => baseFn(_d, slots, held, cd, idx).map(p => ({
      ...p,
      holdDays: selectorOpts.holdDays ?? p.holdDays,
      tpPct: selectorOpts.tpPct !== undefined ? selectorOpts.tpPct : p.tpPct,
      partialTpPct: selectorOpts.partialTpPct !== undefined ? selectorOpts.partialTpPct : p.partialTpPct,
      stopPct: selectorOpts.stopPct !== undefined ? selectorOpts.stopPct : p.stopPct
    }));
  });
  const byIdx = new Array(fullPanel.length).fill(null);
  for (let tStart = trainDays; tStart < fullPanel.length; tStart += stepDays) {
    let bestIdx = 0, bestSh = -Infinity;
    for (let c = 0; c < weightPool.length; c++) {
      const sliceFn = (_d, slots, held, cd, localIdx) => fns[c](_d, slots, held, cd, (tStart - trainDays) + localIdx);
      const trainSlice = fullPanel.slice(tStart - trainDays, tStart);
      const tm = simulateUnified(trainSlice, sliceFn, profile, simOpts);
      if (tm.sharpe > bestSh) { bestSh = tm.sharpe; bestIdx = c; }
    }
    const tEnd = Math.min(fullPanel.length, tStart + stepDays);
    for (let i = tStart; i < tEnd; i++) byIdx[i] = fns[bestIdx];
  }
  return simulateUnified(fullPanel, byIdx, profile, { ...simOpts, startIdx: trainDays });
}

function fmt(label, m) {
  return `${label.padEnd(30)} | Ret=${m.totalReturnPct.toFixed(1).padStart(6)}% | Win=${m.winRate.toFixed(1).padStart(4)}% | Pay=${m.payoffRatio.toFixed(2)} | N=${String(m.tradesCount).padStart(3)} | DD=${m.maxDD.toFixed(1).padStart(4)}% | Sh=${m.sharpe.toFixed(2).padStart(4)} | Ex1=¥${Math.round(m.exTop1PnL).toString().padStart(6)} | Amb=${m.ambCount}`;
}

function main() {
  const { stocks, dates } = loadMarket();
  const fullPanel = precomputeDailyPanel(stocks, dates, '2024-10-08', '2026-12-29').filter(d => d.rows.length >= 1000);
  const twoYearPanel = fullPanel.filter(d => d.date >= '2024-12-30');
  augmentUnifiedScalars(fullPanel);
  console.log(`Panels: FULL=${fullPanel.length}d (${fullPanel[0]?.date}..${fullPanel.at(-1)?.date}), 2Y=${twoYearPanel.length}d\n`);

  const wPools = {
    short: [
      { liq: 0.55, ret5: 1.8, ret20: 0.7, intRet: 1.2, coOc3: 0.8 },
      { liq: 0.50, ret5: 2.2, ret20: 0.7, intRet: 1.2, coOc3: 0.8 },
      { liq: 0.65, ret5: 1.8, ret20: 0.6, intRet: 1.0, coOc3: 0.8 },
      { liq: 0.55, ret5: 1.8, ret20: 0.7, intRet: 1.2, coOc3: 1.2 }
    ],
    mid: [
      { liq: 0.55, ret5: 1.2, ret20: 0.9, ret60: 0.4 },
      { liq: 0.60, ret5: 1.4, ret20: 0.8, ret60: 0.3 },
      { liq: 0.50, ret5: 1.0, ret20: 1.1, ret60: 0.5 },
      { liq: 0.55, ret5: 1.2, ret20: 0.9, ret60: 0.2 }
    ],
    long: [
      { liq: 0.65, vol20: 10.0, ret20: 0.8, ret60: -0.3 },
      { liq: 0.60, vol20: 12.0, ret20: 0.7, ret60: -0.2 },
      { liq: 0.70, vol20: 8.0,  ret20: 0.9, ret60: -0.4 },
      { liq: 0.65, vol20: 10.0, ret20: 0.6, ret60: -0.3 }
    ]
  };

  function runSuite(title, horizonKey, variants, trainDays = 120, stepDays = 40) {
    console.log(`=== ${title} (10bp / 20bp, FULL + 2Y + WFO-OOS, Stop-First) ===`);
    const prof = HORIZON_PROFILES[horizonKey];
    const cacheByKey = new Map();
    const getCache = (sel) => {
      const k = sel.bonusKey || 'base';
      if (!cacheByKey.has(k)) {
        cacheByKey.set(k, wPools[horizonKey].map(w => {
          const raw = makeUnifiedSelector(horizonKey, { ...sel, useCooldown: false, weights: w });
          return precomputeRankedByDay(fullPanel, raw, 30);
        }));
      }
      return cacheByKey.get(k);
    };
    const twoYOffset = fullPanel.length - twoYearPanel.length;
    for (const v of variants) {
      const sel = v.sel || {};
      const rankedCache = getCache(sel);
      const overrideFn = (ranked) => {
        const baseFn = makeCachedDaySelector(ranked, sel);
        return (day, slots, held, cd, idx) => baseFn(day, slots, held, cd, idx).map(p => ({
          ...p,
          holdDays: sel.holdDays ?? p.holdDays,
          tpPct: sel.tpPct !== undefined ? sel.tpPct : p.tpPct,
          partialTpPct: sel.partialTpPct !== undefined ? sel.partialTpPct : p.partialTpPct,
          stopPct: sel.stopPct !== undefined ? sel.stopPct : p.stopPct
        }));
      };
      const baseSelFn = overrideFn(rankedCache[0]);
      const ySelFn = (day, slots, held, cd, localIdx) => baseSelFn(day, slots, held, cd, twoYOffset + localIdx);
      const f10 = simulateUnified(fullPanel, baseSelFn, prof, { slippageBps: 10, ...(v.sim || {}) });
      const y10 = simulateUnified(twoYearPanel, ySelFn, prof, { slippageBps: 10, ...(v.sim || {}) });
      const w10 = runWfoVariant(fullPanel, horizonKey, wPools[horizonKey], sel, { slippageBps: 10, ...(v.sim || {}) }, trainDays, stepDays, rankedCache.map(r => r));
      const w20 = runWfoVariant(fullPanel, horizonKey, wPools[horizonKey], sel, { slippageBps: 20, ...(v.sim || {}) }, trainDays, stepDays, rankedCache.map(r => r));
      console.log(fmt(`${v.name} FULL10`, f10));
      console.log(fmt(`${v.name} 2Y10`, y10));
      console.log(fmt(`${v.name} WFO10`, w10));
      console.log(fmt(`${v.name} WFO20`, w20));
      console.log('');
    }
  }

  runSuite('1. SHORT (T+5) ABLATION', 'short', [
    { name: 'S0_base_T5_TP5' },
    { name: 'S1_partial3_BE_TP8', sel: { partialTpPct: 0.03, tpPct: 0.08 } },
    { name: 'S1b_partial3_BE_TP10', sel: { partialTpPct: 0.03, tpPct: 0.10 } },
    { name: 'S2_reboundR1R2_bonus', sel: { bonusKey: 's2', bonusFn: f => (f.reboundR1 ? 0.15 : 0) + (f.reboundR2 ? 0.20 : 0) } },
    { name: 'S3_shallow_exit_1.5%', sim: { useShallowExit: true, shallowTpPct: 0.015 } },
    { name: 'S3b_openReach_bonus', sel: { bonusKey: 's3b', bonusFn: f => (f.openReach20 >= 4 ? 0.10 : 0) } },
    { name: 'S4_DDthrottle_cooldown', sel: { useCooldown: true }, sim: { useDdThrottle: true, ddThrottleScale: 0.5 } }
  ], 120, 40);

  runSuite('2. MID (T+15) ABLATION', 'mid', [
    { name: 'M0_base_T15_TP8' },
    { name: 'M1_partial5_BE_TP12', sel: { partialTpPct: 0.05, tpPct: 0.12 } },
    { name: 'M1b_partial5_BE_TP15', sel: { partialTpPct: 0.05, tpPct: 0.15 } },
    { name: 'M2_R24_cool_R2_bonus', sel: { bonusKey: 'm2', bonusFn: f => (f.ma20 >= f.ma60 * 0.98 && f.downDayRatio60 < 0.52 ? 0.15 : 0) + (f.reboundR2 ? 0.15 : 0) } },
    { name: 'M3_DDthrottle_cooldown', sel: { useCooldown: true }, sim: { useDdThrottle: true, ddThrottleScale: 0.5 } }
  ], 120, 60);

  runSuite('3. LONG (T+60) ABLATION', 'long', [
    { name: 'L0_base_T60_P10_TP30' },
    { name: 'L1_R24_downRatio_bonus', sel: { bonusKey: 'l1', bonusFn: f => (f.downDayRatio60 < 0.45 ? 0.20 : 0) } },
    { name: 'L2_partial8_BE_TP25', sel: { partialTpPct: 0.08, tpPct: 0.25 } },
    { name: 'L2b_partial8_BE_TP30', sel: { partialTpPct: 0.08, tpPct: 0.30 } },
    { name: 'L3_DDthrottle_only', sim: { useDdThrottle: true, ddThrottleScale: 0.5 } }
  ], 120, 60);

  console.log('=== 4. UNIFIED 3-HORIZON PORTFOLIO COMPARISON (10bp, FULL & 2Y) ===');
  for (const [lbl, pnl] of [['FULL 539d', fullPanel], ['2Y 485d', twoYearPanel]]) {
    const sBase = simulateUnified(pnl, makeUnifiedSelector('short'), HORIZON_PROFILES.short, { slippageBps: 10, returnSeries: true });
    const mBase = simulateUnified(pnl, makeUnifiedSelector('mid'), HORIZON_PROFILES.mid, { slippageBps: 10, returnSeries: true });
    const lBase = simulateUnified(pnl, makeUnifiedSelector('long'), HORIZON_PROFILES.long, { slippageBps: 10, returnSeries: true });
    const sDD = simulateUnified(pnl, makeUnifiedSelector('short', { useCooldown: true }), HORIZON_PROFILES.short, { slippageBps: 10, useDdThrottle: true, returnSeries: true });
    const mDD = simulateUnified(pnl, makeUnifiedSelector('mid', { useCooldown: true }), HORIZON_PROFILES.mid, { slippageBps: 10, useDdThrottle: true, returnSeries: true });
    const lDD = simulateUnified(pnl, makeUnifiedSelector('long'), HORIZON_PROFILES.long, { slippageBps: 10, useDdThrottle: true, returnSeries: true });

    const datesArr = sBase.curve.map(c => c.date);
    const combos = [
      ['Base 40/30/30', sBase.dailyRets.map((r, i) => 0.4 * r + 0.3 * mBase.dailyRets[i] + 0.3 * lBase.dailyRets[i]), [...sBase.trades, ...mBase.trades, ...lBase.trades]],
      ['Base 30/35/35', sBase.dailyRets.map((r, i) => 0.3 * r + 0.35 * mBase.dailyRets[i] + 0.35 * lBase.dailyRets[i]), [...sBase.trades, ...mBase.trades, ...lBase.trades]],
      ['DDThrottle 40/30/30', sDD.dailyRets.map((r, i) => 0.4 * r + 0.3 * mDD.dailyRets[i] + 0.3 * lDD.dailyRets[i]), [...sDD.trades, ...mDD.trades, ...lDD.trades]],
      ['DDThrottle 30/35/35', sDD.dailyRets.map((r, i) => 0.3 * r + 0.35 * mDD.dailyRets[i] + 0.35 * lDD.dailyRets[i]), [...sDD.trades, ...mDD.trades, ...lDD.trades]]
    ];
    for (const [name, rets, trs] of combos) {
      const st = statsFromRets(datesArr, rets);
      const win = trs.length ? (trs.filter(t => t.pnl > 0).length / trs.length) * 100 : 0;
      console.log(`${lbl} ${name.padEnd(22)} | Ret=${st.totalReturnPct.toFixed(1).padStart(5)}% | TradeWin=${win.toFixed(1)}% (N=${trs.length}) | DD=${st.maxDD.toFixed(1)}% | Sh=${st.sharpe.toFixed(2)} | PosM=${st.posM}/${st.totalM}`);
    }
    console.log('');
  }
}

if (require.main === module) main();

module.exports = { simulateUnified };
