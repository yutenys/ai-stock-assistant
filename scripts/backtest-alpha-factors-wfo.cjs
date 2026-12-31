#!/usr/bin/env node
'use strict';

/**
 * Institutional A-Share OHLCV Alpha Factor Research & Zero-Lookahead WFO Backtest
 *
 * Tests 6 peer-reviewed / institutional A-share factors + Moreira-Muir real-time
 * volatility-managed exposure scaling against today's champion baselines:
 *   - Short champion: S0_prod (T+5, TP5%, SL10%, +openReach20 >= 4 bonus 0.10)
 *   - Mid champion:   M0_wfo_alpha (T+15, TP8%, SL12%)
 *   - Long champion:  L3b_spaceMin05 (T+60, P10%+BE, TP30%, SL15%, minSpaceRR >= 0.5)
 *
 * Factors (strictly causal bars[0..i] only):
 *   1. max2Ret20          — MAX lottery effect (Bali-Cakici-Whitelaw / Liu-Stambaugh-Yuan, expected -)
 *   2. idealRevAmt20      — 开源证券《理想反转》成交额高低切割 (expected -)
 *   3. highPriceVolRatio20— 开源证券 价格高低位成交量切割 log(V_hi / V_lo) (expected -)
 *   4. pvCorr20           — 20d Pearson corr(close, log(volume)) (expected -)
 *   5. volCV20            — 20d volume coefficient of variation std(V)/mean(V) (expected -)
 *   6. indMom20 / indRelRet5 — industry 20d momentum (+) & 5d residual reversal (-)
 *
 * Note: To keep single-stock evaluation in `main.js` and full-market ranking in
 * `daily-morning-push.cjs` 100% consistent (cross-section-free), Stage 2 also
 * tests fixed-scale raw factor weights alongside cross-sectional z-scores!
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

function pearson(xs, ys) {
  const n = xs.length;
  if (n < 5) return 0;
  let sx = 0, sy = 0;
  for (let i = 0; i < n; i++) { sx += xs[i]; sy += ys[i]; }
  const mx = sx / n, my = sy / n;
  let num = 0, dx2 = 0, dy2 = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx, dy = ys[i] - my;
    num += dx * dy;
    dx2 += dx * dx;
    dy2 += dy * dy;
  }
  const den = Math.sqrt(dx2 * dy2);
  return den > 1e-12 ? num / den : 0;
}

function augmentAlphaFactors(panel, industryMap) {
  const mktRets = [];
  const rvHist = [];
  const tmpRet = new Float64Array(20);
  const tmpAmt = new Float64Array(20);
  const tmpCls = new Float64Array(20);
  const tmpVol = new Float64Array(20);
  const tmpLogV = new Float64Array(20);
  const idxs = Array.from({ length: 20 }, (_, k) => k);
  const factorKeys = ['max2Ret20', 'idealRevAmt20', 'highPriceVolRatio20', 'pvCorr20', 'volCV20', 'indMom20', 'indRelRet5'];

  for (let dIdx = 0; dIdx < panel.length; dIdx++) {
    const day = panel[dIdx];
    const nRows = day.rows.length;
    const rawMap = {};
    const zMap = {};
    for (const fk of factorKeys) rawMap[fk] = new Float32Array(nRows);
    const openReachArr = new Uint8Array(nRows);
    const swingHigh20Arr = new Float32Array(nRows);
    const swingHigh60Arr = new Float32Array(nRows);
    const vol20Arr = new Float32Array(nRows);
    const indArr = new Array(nRows);

    const indSum20 = new Map();
    const indSum5 = new Map();
    const indCnt = new Map();
    let mktRetSum = 0, mktRetN = 0;

    for (let rIdx = 0; rIdx < nRows; rIdx++) {
      const row = day.rows[rIdx];
      const bars = row.st.bars;
      const i = row.i;
      const f = row.f;
      if (i < 60) continue;

      const ind = industryMap.get(String(f.code || '').slice(-6)) || '';
      indArr[rIdx] = ind;

      let rMax1 = -Infinity, rMax2 = -Infinity;
      let sumR = 0, sumR2 = 0, sumV = 0, sumV2 = 0;
      let openReach20 = 0;
      let swingHigh60 = 0;
      let swingHigh20 = 0;

      for (let k = i - 59; k <= i; k++) {
        if (bars[k][3] > swingHigh60) swingHigh60 = bars[k][3];
      }

      let valid20 = 0;
      for (let m = 0; m < 20; m++) {
        const k = i - 19 + m;
        const bk = bars[k];
        const bp = bars[k - 1];
        const pc = bp[2];
        const ck = bk[2];
        const vk = bk[5];
        const hk = bk[3];
        if (hk > swingHigh20) swingHigh20 = hk;
        const rk = pc > 0 ? (ck / pc - 1) : 0;
        const amt = ck * vk * 100;
        tmpRet[m] = rk;
        tmpAmt[m] = amt;
        tmpCls[m] = ck;
        tmpVol[m] = vk;
        tmpLogV[m] = Math.log(Math.max(1, vk));
        if (rk > rMax1) { rMax2 = rMax1; rMax1 = rk; }
        else if (rk > rMax2) { rMax2 = rk; }
        sumR += rk; sumR2 += rk * rk;
        sumV += vk; sumV2 += vk * vk;
        if (pc > 0 && bk[1] > 0 && (bk[1] / pc) * 1.002 <= 0.99) openReach20++;
        if (vk > 0 && pc > 0) valid20++;
      }

      const meanR = sumR / 20;
      const vol20 = Math.sqrt(Math.max(0, (sumR2 - 20 * meanR * meanR) / 19));
      const meanV = sumV / 20;
      const stdV = Math.sqrt(Math.max(0, (sumV2 - 20 * meanV * meanV) / 19));
      const volCV20 = meanV > 0 ? stdV / meanV : 0;
      const max2Ret20 = (rMax1 > -Infinity && rMax2 > -Infinity) ? (rMax1 + rMax2) / 2 : 0;

      // 1) 开源证券《理想反转》成交额高低切割
      idxs.sort((a, b) => tmpAmt[a] - tmpAmt[b]);
      let retAmtLo = 0, retAmtHi = 0;
      for (let m = 0; m < 10; m++) retAmtLo += tmpRet[idxs[m]];
      for (let m = 10; m < 20; m++) retAmtHi += tmpRet[idxs[m]];
      const idealRevAmt20 = retAmtHi - retAmtLo;

      // 2) 开源证券 价格高低位成交量切割 log(meanVol_hi / meanVol_lo)
      idxs.sort((a, b) => tmpCls[a] - tmpCls[b]);
      let vLo = 0, vHi = 0;
      for (let m = 0; m < 10; m++) vLo += tmpVol[idxs[m]];
      for (let m = 10; m < 20; m++) vHi += tmpVol[idxs[m]];
      const highPriceVolRatio20 = (vLo > 0 && vHi > 0) ? Math.log(vHi / vLo) : 0;

      // 3) 20d 量价相关性 corr(close, log(volume))
      const pvCorr20 = valid20 >= 10 ? pearson(tmpCls, tmpLogV) : 0;

      vol20Arr[rIdx] = vol20;
      openReachArr[rIdx] = openReach20;
      swingHigh20Arr[rIdx] = swingHigh20;
      swingHigh60Arr[rIdx] = swingHigh60;
      rawMap.max2Ret20[rIdx] = max2Ret20;
      rawMap.idealRevAmt20[rIdx] = idealRevAmt20;
      rawMap.highPriceVolRatio20[rIdx] = highPriceVolRatio20;
      rawMap.pvCorr20[rIdx] = pvCorr20;
      rawMap.volCV20[rIdx] = volCV20;

      mktRetSum += f.ret1;
      mktRetN++;
      if (ind) {
        indSum20.set(ind, (indSum20.get(ind) || 0) + f.ret20);
        indSum5.set(ind, (indSum5.get(ind) || 0) + f.ret5);
        indCnt.set(ind, (indCnt.get(ind) || 0) + 1);
      }
    }

    const mRet = mktRetN > 0 ? mktRetSum / mktRetN : 0;
    mktRets.push(mRet);
    let volScale = 1.0;
    if (mktRets.length >= 20) {
      const slice = mktRets.slice(-20);
      const mu = slice.reduce((a, b) => a + b, 0) / 20;
      const rv20 = Math.sqrt(slice.reduce((a, b) => a + (b - mu) ** 2, 0) / 19);
      rvHist.push(rv20);
      if (rvHist.length >= 20 && rv20 > 1e-6) {
        const sorted = rvHist.slice().sort((a, b) => a - b);
        const rvMed = sorted[Math.floor(sorted.length / 2)];
        volScale = Math.max(0.50, Math.min(1.0, (rvMed * rvMed) / (rv20 * rv20)));
      }
    }
    day.mktRet = mRet;
    day.volScale = volScale;

    for (let rIdx = 0; rIdx < nRows; rIdx++) {
      const f = day.rows[rIdx].f;
      const ind = indArr[rIdx];
      const cnt = ind ? (indCnt.get(ind) || 0) : 0;
      rawMap.indMom20[rIdx] = cnt >= 5 ? indSum20.get(ind) / cnt : 0;
      rawMap.indRelRet5[rIdx] = cnt >= 5 ? f.ret5 - (indSum5.get(ind) / cnt) : f.ret5;
    }

    for (const fk of factorKeys) {
      const arr = rawMap[fk];
      let s = 0, s2 = 0, n = 0;
      for (let rIdx = 0; rIdx < nRows; rIdx++) {
        const v = arr[rIdx];
        if (!Number.isFinite(v)) continue;
        s += v; s2 += v * v; n++;
      }
      const mu = n > 0 ? s / n : 0;
      const sd = n > 1 ? Math.sqrt(Math.max(1e-12, (s2 - n * mu * mu) / (n - 1))) : 1;
      const zArr = new Float32Array(nRows);
      for (let rIdx = 0; rIdx < nRows; rIdx++) {
        const v = arr[rIdx];
        zArr[rIdx] = Number.isFinite(v) ? Math.max(-3, Math.min(3, (v - mu) / sd)) : 0;
      }
      zMap[fk] = zArr;
    }

    day.ta = { raw: rawMap, z: zMap, openReach20: openReachArr, swingHigh20: swingHigh20Arr, swingHigh60: swingHigh60Arr, vol20: vol20Arr };
  }
}

function spearmanRankIC(xs, ys) {
  const n = xs.length;
  if (n < 50) return null;
  const rank = arr => {
    const idx = arr.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
    const r = new Float64Array(n);
    for (let k = 0; k < n; k++) r[idx[k].i] = k;
    return r;
  };
  return pearson(rank(xs), rank(ys));
}

function computeFactorICTable(panel, factorKeys, horizons = [5, 15, 60]) {
  console.log('=== STAGE 1: CROSS-SECTIONAL SPEARMAN RANK IC / ICIR (non-overlapping step=5d, tradable universe) ===');
  const results = {};
  for (const fk of factorKeys) {
    results[fk] = {};
    const parts = [fk.padEnd(20)];
    for (const h of horizons) {
      const ics = [];
      for (let pIdx = 0; pIdx + h < panel.length; pIdx += 5) {
        const day = panel[pIdx];
        const nextOpenDay = panel[pIdx + 1];
        const exitDay = panel[Math.min(panel.length - 1, pIdx + h)];
        if (!nextOpenDay || !exitDay) continue;
        const xs = [];
        const ys = [];
        for (let rIdx = 0; rIdx < day.rows.length; rIdx++) {
          const row = day.rows[rIdx];
          const st = row.st;
          const iIn = st.dateIdx.get(nextOpenDay.date);
          const iOut = st.dateIdx.get(exitDay.date);
          if (iIn === undefined || iOut === undefined || iOut <= iIn) continue;
          const bIn = st.bars[iIn], bOut = st.bars[iOut];
          if (!(bIn[1] > 0 && bOut[2] > 0 && bIn[5] > 0)) continue;
          xs.push(day.ta.raw[fk][rIdx]);
          ys.push(bOut[2] / bIn[1] - 1);
        }
        const ic = spearmanRankIC(xs, ys);
        if (ic !== null) ics.push(ic);
      }
      const mean = ics.length ? ics.reduce((a, b) => a + b, 0) / ics.length : 0;
      const sd = ics.length > 1 ? Math.sqrt(ics.reduce((a, b) => a + (b - mean) ** 2, 0) / (ics.length - 1)) : 1;
      const icir = sd > 1e-6 ? mean / sd : 0;
      const posPct = ics.length ? (ics.filter(x => x > 0).length / ics.length) * 100 : 0;
      results[fk][h] = { mean, icir, posPct, n: ics.length };
      parts.push(`| ${h}d: IC=${(mean * 100).toFixed(2).padStart(6)}% IR=${icir.toFixed(2).padStart(5)} Pos=${posPct.toFixed(0).padStart(2)}%`);
    }
    console.log(parts.join(' '));
  }
  console.log('');
  return results;
}

function makeSelector(horizonKey, opts = {}) {
  const baseProfile = HORIZON_PROFILES[horizonKey];
  const weightOverride = opts.weights || null;
  const stopPct = opts.stopPct ?? baseProfile.stopLossPct;
  const tpPct = opts.tpPct ?? baseProfile.limitTakeProfitPct;
  const partialTpPct = opts.partialTpPct !== undefined ? opts.partialTpPct : (baseProfile.partialTakeProfitPct ?? null);
  const holdDays = opts.holdDays ?? baseProfile.holdDays;
  const scoreAdjFn = opts.scoreAdjFn || null;

  return (day, maxKeep = 40) => {
    const ta = day.ta;
    const scored = [];
    for (let rIdx = 0; rIdx < day.rows.length; rIdx++) {
      const row = day.rows[rIdx];
      const f = row.f;
      // Inject only the 3 scalar fields needed by scoreHorizonCandidate (long) without creating new hidden classes
      if (horizonKey === 'long') {
        f.vol20 = ta.vol20[rIdx];
        f.swingHigh60 = ta.swingHigh60[rIdx];
        if (!f.ictPa) f.ictPa = { swingHigh20: ta.swingHigh20[rIdx], overheadBearFvg: null };
        else f.ictPa.swingHigh20 = ta.swingHigh20[rIdx];
      }
      const sc = scoreHorizonCandidate(f, horizonKey, day.regime, weightOverride ? { weights: weightOverride } : {});
      if (!sc.eligible) continue;
      let s = sc.score;
      if (horizonKey === 'short' && ta.openReach20[rIdx] >= 4) s += 0.10;
      if (scoreAdjFn) s += scoreAdjFn(ta, rIdx);
      scored.push({
        st: row.st,
        i: row.i,
        code: f.code,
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

function makeResolver(rankedByDay, { useCooldown = false, maxConsecutiveStops = 2, cooldownTradingDays = 5 } = {}) {
  return (_day, slots, heldCodes, cooldownMap, dayIdx) => {
    const list = rankedByDay[dayIdx] || [];
    const out = [];
    for (let k = 0; k < list.length && out.length < slots; k++) {
      const pick = list[k];
      if (heldCodes.has(pick.code)) continue;
      if (useCooldown && cooldownMap) {
        const st = cooldownMap.get(pick.code);
        if (st && st.streak >= maxConsecutiveStops && dayIdx - st.lastIdx <= cooldownTradingDays) continue;
      }
      out.push(pick);
    }
    return out;
  };
}

function simulate(panel, resolverOrByIdx, profile, {
  slippageBps = 10,
  startIdx = 0,
  initialCash = INITIAL_CASH,
  returnSeries = false,
  useDdThrottle = false,
  ddThrottleScale = 0.5,
  useVolManaged = false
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
        const bPrev = st.bars[pick.i], bNext = st.bars[iNext];
        if (!(bNext[5] > 0)) continue;
        if (bNext[1] >= bPrev[2] * (1 + st.lim - 0.005)) continue;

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
          st, entryDate: d, buyPrice: fillBuy, activeStopPrice: fillBuy * (1 - stopPct),
          qty, costTotal: total, initialCostTotal: total, realizedPartialPnl: 0,
          partialDone: false, beArmed: false, holdCount: 0,
          maxHold: pick.holdDays ?? profile.holdDays, stopPct,
          tpPct: pick.tpPct ?? profile.limitTakeProfitPct,
          partialTpPct: pick.partialTpPct ?? profile.partialTakeProfitPct ?? null
        });
      }
      pending = null;
    }

    for (let k = positions.length - 1; k >= 0; k--) {
      const pos = positions[k];
      if (pos.entryDate >= d) continue;
      const barIdx = pos.st.dateIdx.get(d);
      if (barIdx === undefined) continue;
      const bar = pos.st.bars[barIdx];
      const prevBar = pos.st.bars[barIdx - 1];
      if (!(bar[5] > 0) || !prevBar) continue;
      const lowerLim = prevBar[2] * (1 - pos.st.lim + 0.005);
      if (bar[3] === bar[4] && bar[2] <= lowerLim) continue;

      pos.holdCount++;
      const openPx = bar[1], closePx = bar[2], highPx = bar[3], lowPx = bar[4];
      const stopPrice = pos.activeStopPrice;
      const tpPrice = pos.buyPrice * (1 + pos.tpPct);
      if (lowPx <= stopPrice && highPx >= tpPrice) ambCount++;

      let sellRaw = null, exitReason = '';
      if (openPx <= stopPrice) { sellRaw = openPx; exitReason = 'gap-stop'; }
      else if (lowPx <= stopPrice) { sellRaw = Math.min(openPx, stopPrice); exitReason = pos.beArmed ? 'be-stop' : 'stop-loss'; }
      else {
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
        if (highPx >= tpTarget + 0.005) { sellRaw = Math.max(openPx, tpTarget); exitReason = openPx >= tpTarget ? 'gap-tp' : 'limit-tp'; }
        else if (pos.holdCount >= pos.maxHold) { sellRaw = closePx; exitReason = 'time-close'; }
      }

      if (sellRaw !== null && exitReason) {
        const fillPrice = Math.max(lowerLim, sellRaw * (1 - slip));
        const gross = fillPrice * pos.qty;
        const net = gross - calcFees(gross, 'sell');
        const totalPnl = (net - pos.costTotal) + pos.realizedPartialPnl;
        cash += net;
        trades.push({ code: pos.st.code, entryDate: pos.entryDate, exitDate: d, pnl: totalPnl, retPct: (totalPnl / pos.initialCostTotal) * 100 });
        const isStop = exitReason === 'stop-loss' || exitReason === 'gap-stop';
        const prevCd = cooldownMap.get(pos.st.code);
        cooldownMap.set(pos.st.code, { streak: isStop ? ((prevCd?.streak || 0) + 1) : 0, lastIdx: pIdx });
        positions.splice(k, 1);
      }
    }

    const openSlots = maxPositions - positions.length;
    if (openSlots > 0 && day.regime.allowNewEntry) {
      const heldCodes = new Set(positions.map(p => p.st.code));
      const resolver = typeof resolverOrByIdx === 'function' ? resolverOrByIdx : resolverOrByIdx[pIdx];
      const picks = resolver ? resolver(day, openSlots, heldCodes, cooldownMap, pIdx) : [];

      let scale = useExposureScale ? (day.regime.exposureScale ?? 1.0) : 1.0;
      if (useVolManaged) scale *= (day.volScale ?? 1.0);
      if (useDdThrottle) {
        const th = evaluateRollingDrawdownThrottle(dailyPnlSeries, { window: 20, losingDayRatioThreshold: 0.5, throttleScale: ddThrottleScale });
        if (th.throttled) scale *= th.exposureScale;
      }
      const equityNow = cash + positions.reduce((s, p) => {
        const bi = p.st.dateIdx.get(d);
        return s + (bi !== undefined ? p.st.bars[bi][2] : p.buyPrice) * p.qty;
      }, 0);
      const targetPerSlot = (equityNow * scale) / maxPositions;

      pending = { picks, targetPerSlot, regimeKey: day.regime.key, lowRiskMode: day.lowRiskMode };
    }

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
  const top2Set = new Set(dailyRets.map((r, idx) => ({ r, idx })).sort((a, b) => b.r - a.r).slice(0, 2).map(x => x.idx));
  let ex2 = 1;
  for (let i = 0; i < dailyRets.length; i++) if (!top2Set.has(i)) ex2 *= (1 + dailyRets[i]);
  const meanR = dailyRets.length ? dailyRets.reduce((s, x) => s + x, 0) / dailyRets.length : 0;
  const stdR = dailyRets.length > 1 ? Math.sqrt(dailyRets.reduce((s, x) => s + (x - meanR) ** 2, 0) / (dailyRets.length - 1)) : 0;
  const sharpe = stdR > 0 ? (meanR / stdR) * Math.sqrt(242) : 0;

  return {
    totalReturnPct, winRate, payoffRatio, tradesCount: trades.length,
    maxDD, sharpe, exTop1PnL, exTop2DaysRetPct: (ex2 - 1) * 100, ambCount,
    ...(returnSeries ? { curve, dailyRets, trades } : {})
  };
}

function runFastWfo(fullPanel, horizonKey, weightPool, selOpts, simOpts, trainDays = 120, stepDays = 40, returnSeries = false) {
  const profile = HORIZON_PROFILES[horizonKey];
  const resolvers = weightPool.map(w => {
    const ranked = fullPanel.map(d => makeSelector(horizonKey, { ...selOpts, weights: w })(d, 40));
    return makeResolver(ranked, selOpts);
  });
  const byIdx = new Array(fullPanel.length).fill(null);
  for (let tStart = trainDays; tStart < fullPanel.length; tStart += stepDays) {
    let bestIdx = 0, bestSh = -Infinity;
    const sliceOffset = tStart - trainDays;
    const trainSlice = fullPanel.slice(sliceOffset, tStart);
    for (let c = 0; c < weightPool.length; c++) {
      const localRes = (_d, sl, h, cd, li) => resolvers[c](_d, sl, h, cd, sliceOffset + li);
      const tm = simulate(trainSlice, localRes, profile, simOpts);
      if (tm.sharpe > bestSh) { bestSh = tm.sharpe; bestIdx = c; }
    }
    const tEnd = Math.min(fullPanel.length, tStart + stepDays);
    for (let i = tStart; i < tEnd; i++) byIdx[i] = resolvers[bestIdx];
  }
  return simulate(fullPanel, byIdx, profile, { ...simOpts, startIdx: trainDays, returnSeries });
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
    if (ym !== curM) { if (curM) monthly.set(curM, (eqM / mStart - 1) * 100); curM = ym; mStart = eqM; }
    eqM *= (1 + rets[i]);
  }
  if (curM) monthly.set(curM, (eqM / mStart - 1) * 100);
  const posM = [...monthly.values()].filter(v => v > 0).length;
  return { totalReturnPct: (eq - 1) * 100, exTop2DaysRetPct: (ex2 - 1) * 100, maxDD, sharpe, posM, totalM: monthly.size };
}

function fmtCompact(label, f10, y10, y20, w10, w20) {
  return `${label.padEnd(24)} | FULL10=${f10.totalReturnPct.toFixed(1).padStart(5)}%(D${f10.maxDD.toFixed(0)}/S${f10.sharpe.toFixed(2)}) | 2Y10=${y10.totalReturnPct.toFixed(1).padStart(5)}%(S${y10.sharpe.toFixed(2)}) | 2Y20=${y20.totalReturnPct.toFixed(1).padStart(5)}%(S${y20.sharpe.toFixed(2)}) | WFO10=${w10.totalReturnPct.toFixed(1).padStart(5)}%(D${w10.maxDD.toFixed(0)}/S${w10.sharpe.toFixed(2)}) | WFO20=${w20.totalReturnPct.toFixed(1).padStart(5)}%(D${w20.maxDD.toFixed(0)}/S${w20.sharpe.toFixed(2)})`;
}

function main() {
  const t0 = Date.now();
  const industryMap = loadIndustryMap();
  const { stocks, dates } = loadMarket();
  const fullPanel = precomputeDailyPanel(stocks, dates, '2024-10-08', '2026-12-30').filter(d => d.rows.length >= 1000);
  const twoYearPanel = fullPanel.filter(d => d.date >= '2024-12-30');
  const twoYOffset = fullPanel.length - twoYearPanel.length;
  augmentAlphaFactors(fullPanel, industryMap);
  console.log(`Panels: FULL=${fullPanel.length}d (${fullPanel[0]?.date}..${fullPanel.at(-1)?.date}), 2Y=${twoYearPanel.length}d, prep=${((Date.now() - t0) / 1000).toFixed(1)}s\n`);

  // STAGE 1: Cross-Sectional Rank IC / ICIR
  const factorKeys = ['max2Ret20', 'idealRevAmt20', 'highPriceVolRatio20', 'pvCorr20', 'volCV20', 'indMom20', 'indRelRet5'];
  computeFactorICTable(fullPanel, factorKeys, [5, 15, 60]);

  const wPools = {
    short: [
      { liq: 0.55, ret5: 1.8, ret20: 0.7, intRet: 1.2, coOc3: 0.8 },
      { liq: 0.50, ret5: 2.2, ret20: 0.7, intRet: 1.2, coOc3: 0.8 },
      { liq: 0.65, ret5: 1.8, ret20: 0.6, intRet: 1.0, coOc3: 0.8 }
    ],
    mid: [
      { liq: 0.55, ret5: 1.2, ret20: 0.9, ret60: 0.4 },
      { liq: 0.60, ret5: 1.4, ret20: 0.8, ret60: 0.3 },
      { liq: 0.50, ret5: 1.0, ret20: 1.1, ret60: 0.5 }
    ],
    long: [
      { liq: 0.65, vol20: 10.0, ret20: 0.8, ret60: -0.3 },
      { liq: 0.60, vol20: 12.0, ret20: 0.7, ret60: -0.2 },
      { liq: 0.70, vol20: 8.0,  ret20: 0.9, ret60: -0.4 }
    ]
  };

  // Single-factor fixed-scale (cross-section-free) AND z-score variants (zero tuning!)
  const factorVariants = [
    { name: 'BASE', sel: {} },
    { name: '+Z_max2Ret20(-0.2)', sel: { scoreAdjFn: (t, r) => -0.20 * t.z.max2Ret20[r] } },
    { name: '+Z_idealRev(-0.2)', sel: { scoreAdjFn: (t, r) => -0.20 * t.z.idealRevAmt20[r] } },
    { name: '+Z_hiPxVol(-0.2)', sel: { scoreAdjFn: (t, r) => -0.20 * t.z.highPriceVolRatio20[r] } },
    { name: '+Z_pvCorr(-0.2)', sel: { scoreAdjFn: (t, r) => -0.20 * t.z.pvCorr20[r] } },
    { name: '+Z_volCV(-0.2)', sel: { scoreAdjFn: (t, r) => -0.20 * t.z.volCV20[r] } },
    { name: '+Z_indMom(+0.2)', sel: { scoreAdjFn: (t, r) => +0.20 * t.z.indMom20[r] } },
    { name: '+Z_indRel5(-0.2)', sel: { scoreAdjFn: (t, r) => -0.20 * t.z.indRelRet5[r] } },
    // Cross-section-free raw formulas (portable to single-stock live evaluation!)
    { name: '+RAW_max2(-4)', sel: { scoreAdjFn: (t, r) => -4.0 * Math.max(0, t.raw.max2Ret20[r]) } },
    { name: '+RAW_idealRev(-0.8)', sel: { scoreAdjFn: (t, r) => -0.8 * t.raw.idealRevAmt20[r] } },
    { name: '+RAW_hiPxVol(-0.3)', sel: { scoreAdjFn: (t, r) => -0.3 * Math.max(-1.5, Math.min(1.5, t.raw.highPriceVolRatio20[r])) } },
    { name: '+RAW_pvCorr(-0.25)', sel: { scoreAdjFn: (t, r) => -0.25 * t.raw.pvCorr20[r] } },
    { name: '+RAW_volCV(-0.25)', sel: { scoreAdjFn: (t, r) => -0.25 * Math.min(3.0, t.raw.volCV20[r]) } },
    // Risk sizing tests
    { name: 'MM_VolManaged', sel: {}, sim: { useVolManaged: true } },
    { name: 'DD+Cooldown', sel: { useCooldown: true }, sim: { useDdThrottle: true } },
    { name: 'MM+DD+Cooldown', sel: { useCooldown: true }, sim: { useVolManaged: true, useDdThrottle: true } }
  ];

  // Also test raw-formula combos (theory-driven orthogonal pairs)
  const comboVariants = [
    { name: 'RAW_lot+pvCorr', sel: { scoreAdjFn: (t, r) => -4.0 * Math.max(0, t.raw.max2Ret20[r]) - 0.25 * t.raw.pvCorr20[r] } },
    { name: 'RAW_lot+volCV', sel: { scoreAdjFn: (t, r) => -4.0 * Math.max(0, t.raw.max2Ret20[r]) - 0.25 * Math.min(3.0, t.raw.volCV20[r]) } },
    { name: 'RAW_ideal+pvCorr', sel: { scoreAdjFn: (t, r) => -0.8 * t.raw.idealRevAmt20[r] - 0.25 * t.raw.pvCorr20[r] } },
    { name: 'RAW_pv+volCV+hiPx', sel: { scoreAdjFn: (t, r) => -0.20 * t.raw.pvCorr20[r] - 0.20 * Math.min(3.0, t.raw.volCV20[r]) - 0.20 * Math.max(-1.5, Math.min(1.5, t.raw.highPriceVolRatio20[r])) } },
    { name: 'RAW_lot+ideal+pv+cv', sel: { scoreAdjFn: (t, r) => -3.0 * Math.max(0, t.raw.max2Ret20[r]) - 0.6 * t.raw.idealRevAmt20[r] - 0.20 * t.raw.pvCorr20[r] - 0.20 * Math.min(3.0, t.raw.volCV20[r]) } },
    { name: 'RAW_all4+MM+DD', sel: { useCooldown: true, scoreAdjFn: (t, r) => -3.0 * Math.max(0, t.raw.max2Ret20[r]) - 0.6 * t.raw.idealRevAmt20[r] - 0.20 * t.raw.pvCorr20[r] - 0.20 * Math.min(3.0, t.raw.volCV20[r]) }, sim: { useVolManaged: true, useDdThrottle: true } }
  ];

  for (const [title, hKey, trainD, stepD] of [
    ['STAGE 2A: SHORT (T+5, TP5%, SL10%)', 'short', 120, 40],
    ['STAGE 2B: MID (T+15, TP8%, SL12%)', 'mid', 120, 60],
    ['STAGE 2C: LONG (T+60, P10%, TP30%, SL15%, space>=0.5R)', 'long', 120, 60]
  ]) {
    console.log(`=== ${title} ===`);
    const prof = HORIZON_PROFILES[hKey];
    for (const v of [...factorVariants, ...comboVariants]) {
      const sel = v.sel || {};
      const sim = v.sim || {};
      const ranked = fullPanel.map(d => makeSelector(hKey, sel)(d, 40));
      const resFn = makeResolver(ranked, sel);
      const yResFn = (_d, sl, h, cd, li) => resFn(_d, sl, h, cd, twoYOffset + li);

      const f10 = simulate(fullPanel, resFn, prof, { slippageBps: 10, ...sim });
      const y10 = simulate(twoYearPanel, yResFn, prof, { slippageBps: 10, ...sim });
      const y20 = simulate(twoYearPanel, yResFn, prof, { slippageBps: 20, ...sim });
      const w10 = runFastWfo(fullPanel, hKey, wPools[hKey], sel, { slippageBps: 10, ...sim }, trainD, stepD);
      const w20 = runFastWfo(fullPanel, hKey, wPools[hKey], sel, { slippageBps: 20, ...sim }, trainD, stepD);
      console.log(fmtCompact(v.name, f10, y10, y20, w10, w20));
    }
    console.log('');
  }

  console.log('=== STAGE 3: UNIFIED 30/35/35 PORTFOLIO HEAD-TO-HEAD ===');
  const buildPort = (pnl, sCfg, mCfg, lCfg, bps, useWfo = false) => {
    const off = pnl === twoYearPanel ? twoYOffset : 0;
    const evalOne = (key, cfg, tr, st) => {
      if (useWfo) return runFastWfo(fullPanel, key, wPools[key], cfg.sel || {}, { slippageBps: bps, ...(cfg.sim || {}) }, tr, st, true);
      const rk = fullPanel.map(d => makeSelector(key, cfg.sel || {})(d, 40));
      const fn = makeResolver(rk, cfg.sel || {});
      return simulate(pnl, (_d, sl, h, cd, li) => fn(_d, sl, h, cd, off + li), HORIZON_PROFILES[key], { slippageBps: bps, returnSeries: true, ...(cfg.sim || {}) });
    };
    const s = evalOne('short', sCfg, 120, 40);
    const m = evalOne('mid', mCfg, 120, 60);
    const l = evalOne('long', lCfg, 120, 60);
    const dArr = s.curve.map(c => c.date);
    const rets = s.dailyRets.map((r, i) => 0.30 * r + 0.35 * m.dailyRets[i] + 0.35 * l.dailyRets[i]);
    const trs = [...s.trades, ...m.trades, ...l.trades];
    const st = statsFromRets(dArr, rets);
    const win = trs.length ? trs.filter(t => t.pnl > 0).length / trs.length * 100 : 0;
    return { ...st, win, n: trs.length };
  };

  const comboRawAll = { scoreAdjFn: (t, r) => -3.0 * Math.max(0, t.raw.max2Ret20[r]) - 0.6 * t.raw.idealRevAmt20[r] - 0.20 * t.raw.pvCorr20[r] - 0.20 * Math.min(3.0, t.raw.volCV20[r]) };
  const ports = [
    { name: 'ChampionBase (S0+M0+L3b)', s: {}, m: {}, l: {} },
    { name: 'Champ + DDOnly', s: { sel: { useCooldown: true }, sim: { useDdThrottle: true } }, m: { sel: { useCooldown: true }, sim: { useDdThrottle: true } }, l: { sel: { useCooldown: true }, sim: { useDdThrottle: true } } },
    { name: 'Champ + MM_VolManaged', s: { sim: { useVolManaged: true } }, m: { sim: { useVolManaged: true } }, l: { sim: { useVolManaged: true } } },
    { name: 'RAW_all4 (no throttle)', s: { sel: comboRawAll }, m: { sel: comboRawAll }, l: { sel: comboRawAll } },
    { name: 'RAW_all4 + DDOnly', s: { sel: { ...comboRawAll, useCooldown: true }, sim: { useDdThrottle: true } }, m: { sel: { ...comboRawAll, useCooldown: true }, sim: { useDdThrottle: true } }, l: { sel: { ...comboRawAll, useCooldown: true }, sim: { useDdThrottle: true } } },
    { name: 'RAW_all4 + MM + DD', s: { sel: { ...comboRawAll, useCooldown: true }, sim: { useVolManaged: true, useDdThrottle: true } }, m: { sel: { ...comboRawAll, useCooldown: true }, sim: { useVolManaged: true, useDdThrottle: true } }, l: { sel: { ...comboRawAll, useCooldown: true }, sim: { useVolManaged: true, useDdThrottle: true } } }
  ];

  for (const [label, pnl, bps, isWfo] of [
    ['FULL10', fullPanel, 10, false],
    ['2Y10', twoYearPanel, 10, false],
    ['2Y20', twoYearPanel, 20, false],
    ['WFO10', fullPanel, 10, true],
    ['WFO20', fullPanel, 20, true]
  ]) {
    console.log(`--- ${label} ---`);
    for (const p of ports) {
      const r = buildPort(pnl, p.s, p.m, p.l, bps, isWfo);
      console.log(`  ${p.name.padEnd(25)} | Ret=${r.totalReturnPct.toFixed(1).padStart(6)}% | Ex2=${r.exTop2DaysRetPct.toFixed(1).padStart(5)}% | Win=${r.win.toFixed(1)}% (N=${r.n}) | DD=${r.maxDD.toFixed(1)}% | Sh=${r.sharpe.toFixed(2)} | PosM=${r.posM}/${r.totalM}`);
    }
  }
  console.log(`\nElapsed: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

if (require.main === module) main();

module.exports = { simulate };
