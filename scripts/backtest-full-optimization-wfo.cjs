#!/usr/bin/env node
'use strict';

/**
 * Full-System Zero-Lookahead WFO Optimization & A/B Ablation Backtest (2024-10-08 .. 2026-12-30)
 *
 * Strictly zero look-ahead (bars[0..i] only), blind t+1 open execution, T+1 sell lock,
 * sealed limit-up/down blocking, conservative intra-bar stop-first (Amb=0),
 * full A-share fees + 10bp / 20bp slippage, continuous rolling WFO-OOS,
 * Ex-Top-1-Trade & Ex-Top-2-Days.
 */

const fs = require('node:fs');
const path = require('node:path');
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

const ROOT = path.resolve(__dirname, '..');
const INITIAL_CASH = 100000;

function calcFees(amount, side) {
  const commission = Math.max(5, amount * 0.00025);
  const stampDuty = side === 'sell' ? amount * 0.0005 : 0;
  const transferFee = amount * 0.00001;
  return commission + stampDuty + transferFee;
}

function loadIndustryMap() {
  const map = new Map();
  const dirFile = path.join(ROOT, 'cache', 'stock-directory.json');
  if (fs.existsSync(dirFile)) {
    try {
      const sd = JSON.parse(fs.readFileSync(dirFile, 'utf8'));
      const list = Array.isArray(sd) ? sd : (sd.data?.stocks || sd.stocks || sd.data || []);
      for (const row of list) {
        const code = String(row?.code || '').slice(-6);
        const ind = String(row?.industry || '').trim();
        if (code && ind && ind !== '-') map.set(code, ind);
      }
    } catch {}
  }
  const eastFile = path.join(ROOT, 'cache', 'cycle-updates', '2026-12-30', 'stocks-east.json');
  if (fs.existsSync(eastFile)) {
    try {
      const sc = JSON.parse(fs.readFileSync(eastFile, 'utf8'));
      for (const [k, v] of Object.entries(sc)) {
        const code = String(k).slice(-6);
        const ind = String(v?.f100 || '').trim();
        if (code && ind && ind !== '-' && !map.has(code)) map.set(code, ind);
      }
    } catch {}
  }
  return map;
}

function augmentScalars(panel, industryMap) {
  for (const day of panel) {
    // Match exact daily-morning-push.cjs lowRiskMode trigger
    const r = day.regime || {};
    day.lowRiskMode = ['crash-halt', 'panic-recovery', 'weak-rotation'].includes(r.key)
      || (r.key === 'neutral-reversion' && (r.avgRet ?? 0) < 0);

    for (const row of day.rows) {
      const bars = row.st.bars;
      const i = row.i;
      const f = row.f;
      if (i < 60) continue;

      let sumR = 0, sumR2 = 0, cntR = 0;
      let openReach20 = 0;
      let downsideRisk20 = 0;
      let swingHigh10 = 0, swingHigh20 = 0, swingHigh60 = 0;
      let s10 = 0, s30 = 0;
      let hi5 = 0, lo5 = Infinity, hi5p = 0, lo5p = Infinity;

      const start60 = i - 59;
      for (let k = start60; k <= i; k++) {
        const bk = bars[k];
        const bp = bars[k - 1];
        const pc = bp[2];
        const hk = bk[3], lk = bk[4], ck = bk[2];
        if (hk > swingHigh60) swingHigh60 = hk;
        if (k >= i - 29) s30 += ck;
        if (k >= i - 19) {
          if (hk > swingHigh20) swingHigh20 = hk;
          if (pc > 0) {
            const ret = ck / pc - 1;
            sumR += ret;
            sumR2 += ret * ret;
            cntR++;
            if ((bk[1] / pc) * 1.002 <= 0.99) openReach20++;
            if (ret < 0) downsideRisk20 += ret * ret;
          }
        }
        if (k >= i - 9) {
          if (hk > swingHigh10) swingHigh10 = hk;
          s10 += ck;
        }
        if (k >= i - 4) {
          if (hk > hi5) hi5 = hk;
          if (lk < lo5) lo5 = lk;
        } else if (k >= i - 9) {
          if (hk > hi5p) hi5p = hk;
          if (lk < lo5p) lo5p = lk;
        }
      }
      // Match exact daily-morning-push.cjs 21-bar downsideRisk loop (k = i-20 .. i)
      if (i >= 21) {
        const p20 = bars[i - 21][2], c20 = bars[i - 20][2];
        if (p20 > 0 && c20 > 0) {
          const r20 = c20 / p20 - 1;
          if (r20 < 0) downsideRisk20 += r20 * r20;
        }
      }

      const meanR = cntR > 0 ? sumR / cntR : 0;
      const vol20 = cntR > 1 ? Math.sqrt(Math.max(0, (sumR2 - cntR * meanR * meanR) / (cntR - 1))) : 0;
      const ma10 = s10 / 10;
      const ma30 = s30 / 30;
      const close = bars[i][2];

      f.vol20 = vol20;
      f.ma10 = ma10;
      f.ma30 = ma30;
      f.openReach20 = openReach20;
      f.downsideRisk20 = downsideRisk20;
      f.swingHigh10 = swingHigh10;
      f.swingHigh20 = swingHigh20;
      f.swingHigh60 = swingHigh60;
      f.downwardChannel = (f.ma5 < ma10 && ma10 < f.ma20 && hi5 < hi5p && lo5 < lo5p && close < f.ma5) ? 1 : 0;
      f.industry = industryMap.get(String(f.code || '').slice(-6)) || '';
      row.industry = f.industry;
    }
  }
}

function horizonSpaceRR(f, horizonKey, stopLossPct, tpPct) {
  const entry = f.close;
  if (!(entry > 0)) return 1.0;
  const stop = entry * (1 - stopLossPct);
  const target = entry * (1 + tpPct);
  const candidates = horizonKey === 'long'
    ? [f.swingHigh60, f.swingHigh20].filter(x => x > entry * 1.02)
    : horizonKey === 'mid'
      ? [f.swingHigh20].filter(x => x > entry * 1.01)
      : [f.swingHigh10, f.swingHigh20].filter(x => x > entry * 1.005);
  const res = candidates.length ? Math.min(...candidates) : target;
  const cost = entry * 0.002;
  const risk = (entry - stop) + cost;
  const reward = (res - entry) - cost;
  return risk > 0 ? reward / risk : 0;
}

function makeSelector(horizonKey, opts = {}) {
  const baseProfile = HORIZON_PROFILES[horizonKey];
  const weightOverride = opts.weights || null;
  const stopPct = opts.stopPct ?? baseProfile.stopLossPct;
  const tpPct = opts.tpPct ?? baseProfile.limitTakeProfitPct;
  const partialTpPct = opts.partialTpPct !== undefined ? opts.partialTpPct : (baseProfile.partialTakeProfitPct ?? null);
  const holdDays = opts.holdDays ?? baseProfile.holdDays;

  return (day, maxKeep = 50) => {
    const scored = [];
    for (const row of day.rows) {
      const f = row.f;
      if (opts.noDownChan && f.downwardChannel) continue;
      const sc = scoreHorizonCandidate(f, horizonKey, day.regime, weightOverride ? { weights: weightOverride } : {});
      if (!sc.eligible) continue;

      let s = sc.score;
      // Production short openReach20 bonus (adopted 2026-12-30)
      if (horizonKey === 'short' && opts.useOpenReach !== false && f.openReach20 >= 4) {
        s += 0.10;
      }
      if (opts.downChanPenalty && f.downwardChannel) {
        s -= opts.downChanPenalty;
      }
      if (opts.minSpaceRR !== undefined) {
        const rr = horizonSpaceRR(f, horizonKey, stopPct, tpPct);
        if (rr < opts.minSpaceRR) continue;
      }
      if (opts.spaceRRPenalty && horizonSpaceRR(f, horizonKey, stopPct, tpPct) < 0.5) {
        s -= opts.spaceRRPenalty;
      }
      if (opts.mode === 'liveLowRiskOnly' && day.lowRiskMode) {
        // Exact current live daily-morning-push.cjs: sort purely by downsideRisk20 ascending
        s = -f.downsideRisk20 * 10000;
      } else if (opts.mode === 'blendLowRisk' && day.lowRiskMode) {
        s -= (opts.blendWeight ?? 1.5) * Math.sqrt(Math.max(0, f.downsideRisk20));
      } else if (opts.mode === 'blendLowRiskAlways') {
        s -= (opts.blendWeight ?? 1.5) * Math.sqrt(Math.max(0, f.downsideRisk20));
      }

      scored.push({
        st: row.st,
        i: row.i,
        code: f.code,
        industry: f.industry || '',
        score: s,
        holdDays,
        tpPct,
        partialTpPct,
        stopPct
      });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, maxKeep);
  };
}

function makePickResolver(rankedByDay, {
  maxPerIndustry = null,
  useCooldown = false,
  maxConsecutiveStops = 2,
  cooldownTradingDays = 5
} = {}) {
  return (_day, slots, heldCodes, heldIndCounts, cooldownMap, dayIdx) => {
    const list = rankedByDay[dayIdx] || [];
    const out = [];
    const indCounts = maxPerIndustry ? new Map(heldIndCounts) : null;
    for (let k = 0; k < list.length && out.length < slots; k++) {
      const pick = list[k];
      if (heldCodes.has(pick.code)) continue;
      if (useCooldown && cooldownMap) {
        const st = cooldownMap.get(pick.code);
        if (st && st.streak >= maxConsecutiveStops && dayIdx - st.lastIdx <= cooldownTradingDays) continue;
      }
      if (maxPerIndustry && pick.industry) {
        const cnt = indCounts.get(pick.industry) || 0;
        if (cnt >= maxPerIndustry) continue;
        indCounts.set(pick.industry, cnt + 1);
      }
      out.push(pick);
    }
    return out;
  };
}

function simulateOpt(panel, resolverOrByIdx, profile, {
  slippageBps = 10,
  startIdx = 0,
  initialCash = INITIAL_CASH,
  returnSeries = false,
  useDdThrottle = false,
  ddThrottleWindow = 20,
  ddThrottleScale = 0.5,
  lowProtectTriggerPct = null,
  lowProtectInLowRiskOnly = false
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
          industry: pick.industry || '',
          entryDate: d,
          buyPrice: fillBuy,
          activeStopPrice: fillBuy * (1 - stopPct),
          qty,
          costTotal: total,
          initialCostTotal: total,
          realizedPartialPnl: 0,
          partialDone: false,
          beArmed: false,
          lowProtectActive: Boolean(pending.lowRiskMode),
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
      if (lowPx <= stopPrice && highPx >= tpPrice) ambCount++;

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
        cash += net;
        trades.push({
          code: pos.st.code,
          entryDate: pos.entryDate,
          exitDate: d,
          pnl: totalPnl,
          retPct: (totalPnl / pos.initialCostTotal) * 100,
          holdDays: pos.holdCount,
          exitReason
        });
        const isStop = exitReason === 'stop-loss' || exitReason === 'gap-stop';
        const prevCd = cooldownMap.get(pos.st.code);
        cooldownMap.set(pos.st.code, {
          streak: isStop ? ((prevCd?.streak || 0) + 1) : 0,
          lastIdx: pIdx
        });
        positions.splice(k, 1);
      } else if (lowProtectTriggerPct !== null && !pos.beArmed) {
        const allow = !lowProtectInLowRiskOnly || pos.lowProtectActive;
        if (allow && closePx >= pos.buyPrice * (1 + lowProtectTriggerPct)) {
          // Arm breakeven stop for NEXT trading day strictly after today's close
          pos.beArmed = true;
          pos.activeStopPrice = Math.max(pos.activeStopPrice, pos.buyPrice * (1 + slip * 2 + 0.001));
        }
      }
    }

    // 2. Signals at day d close -> blind execute at day d+1 open
    const openSlots = maxPositions - positions.length;
    if (openSlots > 0 && day.regime.allowNewEntry) {
      const heldCodes = new Set(positions.map(p => p.st.code));
      const heldIndCounts = new Map();
      for (const p of positions) {
        if (p.industry) heldIndCounts.set(p.industry, (heldIndCounts.get(p.industry) || 0) + 1);
      }
      const resolver = typeof resolverOrByIdx === 'function' ? resolverOrByIdx : resolverOrByIdx[pIdx];
      const picks = resolver ? resolver(day, openSlots, heldCodes, heldIndCounts, cooldownMap, pIdx) : [];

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
  for (let i = 0; i < dailyRets.length; i++) if (!top2IdxSet.has(i)) eqExTop2 *= (1 + dailyRets[i]);
  const exTop2DaysRetPct = (eqExTop2 - 1) * 100;
  const meanR = dailyRets.length ? dailyRets.reduce((s, x) => s + x, 0) / dailyRets.length : 0;
  const stdR = dailyRets.length > 1
    ? Math.sqrt(dailyRets.reduce((s, x) => s + (x - meanR) ** 2, 0) / (dailyRets.length - 1))
    : 0;
  const sharpe = stdR > 0 ? (meanR / stdR) * Math.sqrt(242) : 0;

  return {
    totalReturnPct, winRate, payoffRatio, tradesCount: trades.length,
    maxDD, sharpe, exTop1PnL, exTop2DaysRetPct, ambCount,
    ...(returnSeries ? { curve, dailyRets, trades } : {})
  };
}

function runWfo(fullPanel, horizonKey, weightPool, selOpts, simOpts, trainDays = 120, stepDays = 40, returnSeries = false) {
  const profile = HORIZON_PROFILES[horizonKey];
  const rankedList = weightPool.map(w => {
    const fn = makeSelector(horizonKey, { ...selOpts, weights: w });
    return fullPanel.map(day => fn(day, 50));
  });
  const resolvers = rankedList.map(ranked => makePickResolver(ranked, selOpts));
  const byIdx = new Array(fullPanel.length).fill(null);

  for (let tStart = trainDays; tStart < fullPanel.length; tStart += stepDays) {
    let bestIdx = 0, bestSh = -Infinity;
    for (let c = 0; c < weightPool.length; c++) {
      const sliceOffset = tStart - trainDays;
      const trainSlice = fullPanel.slice(sliceOffset, tStart);
      const localResolver = (_d, slots, held, inds, cd, localIdx) => resolvers[c](_d, slots, held, inds, cd, sliceOffset + localIdx);
      const tm = simulateOpt(trainSlice, localResolver, profile, simOpts);
      if (tm.sharpe > bestSh) { bestSh = tm.sharpe; bestIdx = c; }
    }
    const tEnd = Math.min(fullPanel.length, tStart + stepDays);
    for (let i = tStart; i < tEnd; i++) byIdx[i] = resolvers[bestIdx];
  }
  return simulateOpt(fullPanel, byIdx, profile, { ...simOpts, startIdx: trainDays, returnSeries });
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
  const top2Set = new Set(rets.map((r, i) => ({ r, i })).sort((a, b) => b.r - a.r).slice(0, 2).map(x => x.i));
  let ex2 = 1;
  for (let i = 0; i < rets.length; i++) if (!top2Set.has(i)) ex2 *= (1 + rets[i]);
  const monthly = new Map();
  let eqM = 1, mStart = 1, curM = '';
  for (let i = 0; i < rets.length; i++) {
    const ym = dates[i + 1].slice(0, 7);
    if (ym !== curM) {
      if (curM) monthly.set(curM, (eqM / mStart - 1) * 100);
      curM = ym; mStart = eqM;
    }
    eqM *= (1 + rets[i]);
  }
  if (curM) monthly.set(curM, (eqM / mStart - 1) * 100);
  const posM = [...monthly.values()].filter(v => v > 0).length;
  return { totalReturnPct: (eq - 1) * 100, exTop2DaysRetPct: (ex2 - 1) * 100, maxDD, sharpe, posM, totalM: monthly.size };
}

function fmt(label, m) {
  return `${label.padEnd(28)} | Ret=${m.totalReturnPct.toFixed(1).padStart(6)}% | Win=${m.winRate.toFixed(1).padStart(4)}% | Pay=${m.payoffRatio.toFixed(2)} | N=${String(m.tradesCount).padStart(3)} | DD=${m.maxDD.toFixed(1).padStart(4)}% | Sh=${m.sharpe.toFixed(2).padStart(4)} | Ex1=¥${Math.round(m.exTop1PnL).toString().padStart(6)} | Ex2=${m.exTop2DaysRetPct.toFixed(1).padStart(5)}% | Amb=${m.ambCount}`;
}

function main() {
  const t0 = Date.now();
  const industryMap = loadIndustryMap();
  console.log(`Loaded industry map: ${industryMap.size} codes`);
  const { stocks, dates } = loadMarket();
  const fullPanel = precomputeDailyPanel(stocks, dates, '2024-10-08', '2026-12-30').filter(d => d.rows.length >= 1000);
  const twoYearPanel = fullPanel.filter(d => d.date >= '2024-12-30');
  const twoYOffset = fullPanel.length - twoYearPanel.length;
  augmentScalars(fullPanel, industryMap);
  console.log(`Panels: FULL=${fullPanel.length}d (${fullPanel[0]?.date}..${fullPanel.at(-1)?.date}), 2Y=${twoYearPanel.length}d (${twoYearPanel[0]?.date}..${twoYearPanel.at(-1)?.date})\n`);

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
    console.log(`=== ${title} (Stop-First, Amb=0) ===`);
    const prof = HORIZON_PROFILES[horizonKey];
    for (const v of variants) {
      const sel = v.sel || {};
      const sim = v.sim || {};
      const ranked = fullPanel.map(day => makeSelector(horizonKey, sel)(day, 50));
      const resFn = makePickResolver(ranked, sel);
      const yResFn = (_d, slots, held, inds, cd, li) => resFn(_d, slots, held, inds, cd, twoYOffset + li);

      const f10 = simulateOpt(fullPanel, resFn, prof, { slippageBps: 10, ...sim });
      const y10 = simulateOpt(twoYearPanel, yResFn, prof, { slippageBps: 10, ...sim });
      const y20 = simulateOpt(twoYearPanel, yResFn, prof, { slippageBps: 20, ...sim });
      const w10 = runWfo(fullPanel, horizonKey, wPools[horizonKey], sel, { slippageBps: 10, ...sim }, trainDays, stepDays);
      const w20 = runWfo(fullPanel, horizonKey, wPools[horizonKey], sel, { slippageBps: 20, ...sim }, trainDays, stepDays);

      console.log(fmt(`${v.name} FULL10`, f10));
      console.log(fmt(`${v.name} 2Y10`, y10));
      console.log(fmt(`${v.name} 2Y20`, y20));
      console.log(fmt(`${v.name} WFO10`, w10));
      console.log(fmt(`${v.name} WFO20`, w20));
      console.log('');
    }
  }

  runSuite('1. SHORT (T+5, TP5%, SL10%)', 'short', [
    { name: 'S0_prod', sel: {} },
    { name: 'S1_indCap1', sel: { maxPerIndustry: 1 } },
    { name: 'S2_noDownChan', sel: { noDownChan: true } },
    { name: 'S2b_downChanPen025', sel: { downChanPenalty: 0.25 } },
    { name: 'S3_spaceMin05', sel: { minSpaceRR: 0.5 } },
    { name: 'S3b_spacePen020', sel: { spaceRRPenalty: 0.20 } },
    { name: 'S4_ddCool', sel: { useCooldown: true }, sim: { useDdThrottle: true, ddThrottleScale: 0.5 } },
    { name: 'S5_indCap1_ddCool', sel: { maxPerIndustry: 1, useCooldown: true }, sim: { useDdThrottle: true, ddThrottleScale: 0.5 } },
    { name: 'S6_ind1_noDC_ddCool', sel: { maxPerIndustry: 1, noDownChan: true, useCooldown: true }, sim: { useDdThrottle: true, ddThrottleScale: 0.5 } }
  ], 120, 40);

  runSuite('2. MID (T+15, TP8%, SL12%)', 'mid', [
    { name: 'M0_wfo_alpha', sel: {} },
    { name: 'M_live_lowRiskOnly', sel: { mode: 'liveLowRiskOnly' }, sim: { lowProtectTriggerPct: 0.12, lowProtectInLowRiskOnly: true } },
    { name: 'M1_blend_1.5', sel: { mode: 'blendLowRisk', blendWeight: 1.5 } },
    { name: 'M1b_blend_always_1.5', sel: { mode: 'blendLowRiskAlways', blendWeight: 1.5 } },
    { name: 'M2_indCap1', sel: { maxPerIndustry: 1 } },
    { name: 'M3_lowProtect4', sel: {}, sim: { lowProtectTriggerPct: 0.04 } },
    { name: 'M4_noDownChan', sel: { noDownChan: true } },
    { name: 'M4b_spaceMin05', sel: { minSpaceRR: 0.5 } },
    { name: 'M5_ddCool', sel: { useCooldown: true }, sim: { useDdThrottle: true, ddThrottleScale: 0.5 } },
    { name: 'M6_indCap1_ddCool', sel: { maxPerIndustry: 1, useCooldown: true }, sim: { useDdThrottle: true, ddThrottleScale: 0.5 } },
    { name: 'M7_ind1_lp4_ddCool', sel: { maxPerIndustry: 1, useCooldown: true }, sim: { lowProtectTriggerPct: 0.04, useDdThrottle: true, ddThrottleScale: 0.5 } }
  ], 120, 60);

  runSuite('3. LONG (T+60, P10%, TP30%, SL15%)', 'long', [
    { name: 'L0_prod', sel: {} },
    { name: 'L1_indCap1', sel: { maxPerIndustry: 1 } },
    { name: 'L2_indCap2', sel: { maxPerIndustry: 2 } },
    { name: 'L3_noDownChan', sel: { noDownChan: true } },
    { name: 'L3b_spaceMin05', sel: { minSpaceRR: 0.5 } },
    { name: 'L4_ddCool', sel: { useCooldown: true }, sim: { useDdThrottle: true, ddThrottleScale: 0.5 } },
    { name: 'L5_indCap1_ddCool', sel: { maxPerIndustry: 1, useCooldown: true }, sim: { useDdThrottle: true, ddThrottleScale: 0.5 } },
    { name: 'L6_indCap2_ddCool', sel: { maxPerIndustry: 2, useCooldown: true }, sim: { useDdThrottle: true, ddThrottleScale: 0.5 } }
  ], 120, 60);

  console.log('=== 4. UNIFIED 30/35/35 PORTFOLIO COMPARISON ===');
  const buildSeries = (pnl, sCfg, mCfg, lCfg, bps, useWfo = false) => {
    const off = pnl === twoYearPanel ? twoYOffset : 0;
    const evalOne = (key, cfg, tr, st) => {
      if (useWfo) return runWfo(fullPanel, key, wPools[key], cfg.sel || {}, { slippageBps: bps, ...(cfg.sim || {}) }, tr, st, true);
      const rk = fullPanel.map(d => makeSelector(key, cfg.sel || {})(d, 50));
      const fn = makePickResolver(rk, cfg.sel || {});
      const wrapped = (_d, sl, h, ind, cd, li) => fn(_d, sl, h, ind, cd, off + li);
      return simulateOpt(pnl, wrapped, HORIZON_PROFILES[key], { slippageBps: bps, returnSeries: true, ...(cfg.sim || {}) });
    };
    const s = evalOne('short', sCfg, 120, 40);
    const m = evalOne('mid', mCfg, 120, 60);
    const l = evalOne('long', lCfg, 120, 60);
    const datesArr = s.curve.map(c => c.date);
    const rets = s.dailyRets.map((r, i) => 0.30 * r + 0.35 * m.dailyRets[i] + 0.35 * l.dailyRets[i]);
    const trs = [...s.trades, ...m.trades, ...l.trades];
    const st = statsFromRets(datesArr, rets);
    const win = trs.length ? trs.filter(t => t.pnl > 0).length / trs.length * 100 : 0;
    return { ...st, win, n: trs.length };
  };

  const portfolios = [
    { name: 'LiveCur (S0+M_live+L0)', s: {}, m: { sel: { mode: 'liveLowRiskOnly' }, sim: { lowProtectTriggerPct: 0.12, lowProtectInLowRiskOnly: true } }, l: {} },
    { name: 'AlphaBase (S0+M0+L0)', s: {}, m: {}, l: {} },
    { name: 'IndCap1 (S1+M2+L1)', s: { sel: { maxPerIndustry: 1 } }, m: { sel: { maxPerIndustry: 1 } }, l: { sel: { maxPerIndustry: 1 } } },
    { name: 'DD+Ind1 (S5+M6+L5)', s: { sel: { maxPerIndustry: 1, useCooldown: true }, sim: { useDdThrottle: true } }, m: { sel: { maxPerIndustry: 1, useCooldown: true }, sim: { useDdThrottle: true } }, l: { sel: { maxPerIndustry: 1, useCooldown: true }, sim: { useDdThrottle: true } } },
    { name: 'DDOnly (S4+M5+L4)', s: { sel: { useCooldown: true }, sim: { useDdThrottle: true } }, m: { sel: { useCooldown: true }, sim: { useDdThrottle: true } }, l: { sel: { useCooldown: true }, sim: { useDdThrottle: true } } }
  ];

  for (const [label, pnl, bps, isWfo] of [
    ['FULL10', fullPanel, 10, false],
    ['2Y10', twoYearPanel, 10, false],
    ['2Y20', twoYearPanel, 20, false],
    ['WFO10', fullPanel, 10, true],
    ['WFO20', fullPanel, 20, true]
  ]) {
    console.log(`--- ${label} ---`);
    for (const p of portfolios) {
      const r = buildSeries(pnl, p.s, p.m, p.l, bps, isWfo);
      console.log(`  ${p.name.padEnd(24)} | Ret=${r.totalReturnPct.toFixed(1).padStart(6)}% | Ex2=${r.exTop2DaysRetPct.toFixed(1).padStart(5)}% | Win=${r.win.toFixed(1)}% (N=${r.n}) | DD=${r.maxDD.toFixed(1)}% | Sh=${r.sharpe.toFixed(2)} | PosM=${r.posM}/${r.totalM}`);
    }
  }
  console.log(`\nElapsed: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

if (require.main === module) main();

module.exports = { simulateOpt };
