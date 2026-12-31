#!/usr/bin/env node
'use strict';

/**
 * Wave 4 Institutional A-Share Microstructure & Behavioral Alpha WFO Backtest
 *
 * Strictly causal (bars[0..i] ONLY, day-i cross-sectional Z-scores ONLY),
 * Stop-First Amb=0 simulator, compact Float32Array per-day storage (<400MB heap).
 *
 * Benchmark (Wave 3 Champion):
 *   NewAlpha_ZvolCV + DDOnly @ 30/35/35
 *   (Short S0 + openReach20>=4, Mid M0 + Z_volCV20(-0.20), Long L3b + minSpaceRR 0.5 + RAW_idealRev(-0.8))
 */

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

const INITIAL_CASH = 100000;
const calcFees = (amt, side) => Math.max(5, amt * 0.00025) + (side === 'sell' ? amt * 0.0005 : 0) + amt * 0.00001;

const W4_KEYS = [
  'idealAmp20',
  'highPriceVolRatio20',
  'onMinusInt5',
  'onMinusInt20',
  'volWIntRet5',
  'highVolIntDiff20',
  'lagVolOnDiff20',
  'retVolCorr20',
  'downVolRatio20',
  'skew20',
  'volCV5'
];

function pearson(xs, ys) {
  const n = xs.length;
  if (n < 5) return 0;
  let sx = 0, sy = 0;
  for (let i = 0; i < n; i++) { sx += xs[i]; sy += ys[i]; }
  const mx = sx / n, my = sy / n;
  let num = 0, dx2 = 0, dy2 = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx, dy = ys[i] - my;
    num += dx * dy; dx2 += dx * dx; dy2 += dy * dy;
  }
  const den = Math.sqrt(dx2 * dy2);
  return den > 1e-12 ? num / den : 0;
}

function spearmanIC(xs, ys) {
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

function calcZInto(arr, out, n) {
  let s = 0, s2 = 0;
  for (let r = 0; r < n; r++) { const v = arr[r]; s += v; s2 += v * v; }
  const mu = n > 0 ? s / n : 0;
  const sd = n > 1 ? Math.sqrt(Math.max(1e-12, (s2 - n * mu * mu) / (n - 1))) : 1;
  for (let r = 0; r < n; r++) out[r] = Math.max(-3, Math.min(3, (arr[r] - mu) / sd));
}

function augmentWave4Factors(panel) {
  const tmpRet = new Float64Array(20);
  const tmpInt = new Float64Array(20);
  const tmpOn = new Float64Array(20);
  const tmpAmt = new Float64Array(20);
  const tmpAmp = new Float64Array(20);
  const tmpClose = new Float64Array(20);
  const tmpVol = new Float64Array(20);
  const tmpLogV = new Float64Array(20);
  const tmpPrevVol = new Float64Array(20);
  const idxs = Array.from({ length: 20 }, (_, k) => k);

  for (const day of panel) {
    const n = day.rows.length;
    const raw = {};
    const z = {};
    for (const k of W4_KEYS) raw[k] = new Float32Array(n);
    const vHighArr = new Float32Array(n);
    const vLowArr = new Float32Array(n);
    const openReach = new Uint8Array(n);
    const volCV = new Float32Array(n);
    const zVolCV = new Float32Array(n);
    const idealRev = new Float32Array(n);
    const zIdealRev = new Float32Array(n);
    const sh20 = new Float32Array(n);
    const sh60 = new Float32Array(n);
    const vol20 = new Float32Array(n);

    for (let r = 0; r < n; r++) {
      const row = day.rows[r];
      const bars = row.st.bars;
      const i = row.i;

      let h60 = 0, h20 = 0;
      for (let k = i - 59; k <= i; k++) if (bars[k][3] > h60) h60 = bars[k][3];

      let sR = 0, sR2 = 0, downR2 = 0, sV = 0, sV2 = 0, or20 = 0;
      let onSum20 = 0, intSum20 = 0, onSum5 = 0, intSum5 = 0;
      let vSum5 = 0, v2Sum5 = 0, wIntNum5 = 0, wIntDen5 = 0;

      for (let m = 0; m < 20; m++) {
        const k = i - 19 + m, bk = bars[k], bp = bars[k - 1];
        const ok = bk[1], ck = bk[2], hk = bk[3], lk = bk[4], vk = bk[5];
        const pc = bp[2], pv = bp[5];
        if (hk > h20) h20 = hk;
        const rk = pc > 0 ? ck / pc - 1 : 0;
        const onk = (pc > 0 && ok > 0) ? ok / pc - 1 : 0;
        const intk = (ok > 0 && ck > 0) ? ck / ok - 1 : 0;
        const ampk = (lk > 0 && hk >= lk) ? hk / lk - 1 : 0;

        tmpRet[m] = rk;
        tmpInt[m] = intk;
        tmpOn[m] = onk;
        tmpAmt[m] = ck * vk * 100;
        tmpAmp[m] = ampk;
        tmpClose[m] = ck;
        tmpVol[m] = vk;
        tmpLogV[m] = Math.log(Math.max(1, vk));
        tmpPrevVol[m] = pv > 0 ? pv : 0;

        sR += rk; sR2 += rk * rk;
        if (rk < 0) downR2 += rk * rk;
        sV += vk; sV2 += vk * vk;
        onSum20 += onk; intSum20 += intk;
        if (pc > 0 && ok > 0 && (ok / pc) * 1.002 <= 0.99) or20++;
        if (m >= 15) {
          onSum5 += onk; intSum5 += intk;
          vSum5 += vk; v2Sum5 += vk * vk;
          wIntNum5 += vk * intk; wIntDen5 += vk;
        }
      }

      const mR = sR / 20, mV = sV / 20;
      const varR = Math.max(0, (sR2 - 20 * mR * mR) / 19);
      const sdR = Math.sqrt(varR);
      vol20[r] = sdR;
      volCV[r] = mV > 0 ? Math.sqrt(Math.max(0, (sV2 - 20 * mV * mV) / 19)) / mV : 0;

      // Skewness over 20d
      let m3 = 0;
      if (sdR > 1e-8) {
        for (let m = 0; m < 20; m++) {
          const d = (tmpRet[m] - mR) / sdR;
          m3 += d * d * d;
        }
        m3 /= 20;
      }
      raw.skew20[r] = Math.max(-5, Math.min(5, m3));
      raw.downVolRatio20[r] = sR2 > 1e-12 ? downR2 / sR2 : 0.5;
      raw.onMinusInt5[r] = onSum5 - intSum5;
      raw.onMinusInt20[r] = onSum20 - intSum20;
      raw.volWIntRet5[r] = wIntDen5 > 0 ? wIntNum5 / wIntDen5 : 0;
      const mV5 = vSum5 / 5;
      raw.volCV5[r] = mV5 > 0 ? Math.sqrt(Math.max(0, (v2Sum5 - 5 * mV5 * mV5) / 4)) / mV5 : 0;

      // Daily return-logVolume correlation (CPV/RPV proxy)
      raw.retVolCorr20[r] = pearson(tmpRet, tmpLogV);

      // Sort by amount for idealRevAmt20
      idxs.sort((a, b) => tmpAmt[a] - tmpAmt[b]);
      let loA = 0, hiA = 0;
      for (let m = 0; m < 10; m++) loA += tmpRet[idxs[m]];
      for (let m = 10; m < 20; m++) hiA += tmpRet[idxs[m]];
      idealRev[r] = hiA - loA;

      // Sort by close for idealAmp20 (top 5 vs bottom 5) and highPriceVolRatio20 (top 10 vs bottom 10)
      idxs.sort((a, b) => tmpClose[a] - tmpClose[b]);
      let loAmp = 0, hiAmp = 0, loPV = 0, hiPV = 0;
      for (let m = 0; m < 5; m++) loAmp += tmpAmp[idxs[m]];
      for (let m = 15; m < 20; m++) hiAmp += tmpAmp[idxs[m]];
      vLowArr[r] = loAmp / 5;
      vHighArr[r] = hiAmp / 5;
      raw.idealAmp20[r] = vHighArr[r] - vLowArr[r];
      for (let m = 0; m < 10; m++) loPV += tmpVol[idxs[m]];
      for (let m = 10; m < 20; m++) hiPV += tmpVol[idxs[m]];
      raw.highPriceVolRatio20[r] = (loPV > 0 && hiPV > 0) ? Math.log(hiPV / loPV) : 0;

      // Sort by today's volume for highVolIntDiff20 (top 8 vs bottom 8)
      idxs.sort((a, b) => tmpVol[a] - tmpVol[b]);
      let loInt = 0, hiInt = 0;
      for (let m = 0; m < 8; m++) loInt += tmpInt[idxs[m]];
      for (let m = 12; m < 20; m++) hiInt += tmpInt[idxs[m]];
      raw.highVolIntDiff20[r] = hiInt - loInt;

      // Sort by prior day's volume for lagVolOnDiff20 (top 8 vs bottom 8)
      idxs.sort((a, b) => tmpPrevVol[a] - tmpPrevVol[b]);
      let loOn = 0, hiOn = 0;
      for (let m = 0; m < 8; m++) loOn += tmpOn[idxs[m]];
      for (let m = 12; m < 20; m++) hiOn += tmpOn[idxs[m]];
      raw.lagVolOnDiff20[r] = hiOn - loOn;

      openReach[r] = or20;
      sh20[r] = h20;
      sh60[r] = h60;
    }

    calcZInto(volCV, zVolCV, n);
    calcZInto(idealRev, zIdealRev, n);
    const zVH = new Float32Array(n), zVL = new Float32Array(n);
    calcZInto(vHighArr, zVH, n);
    calcZInto(vLowArr, zVL, n);
    for (const k of W4_KEYS) {
      const out = new Float32Array(n);
      if (k === 'idealAmp20') {
        for (let r = 0; r < n; r++) out[r] = Math.max(-3, Math.min(3, zVH[r] - zVL[r]));
      } else {
        calcZInto(raw[k], out, n);
      }
      z[k] = out;
    }
    day.ta = { openReach, volCV, zVolCV, idealRev, zIdealRev, sh20, sh60, vol20, raw, z };
  }
}

function printICAndCorrs(panel) {
  const allKeys = [...W4_KEYS, 'ref_volCV20', 'ref_idealRev20'];
  console.log('=== STAGE 1A: WAVE 4 FACTORS CROSS-SECTIONAL RANK IC / ICIR (step=5d) ===');
  for (const fk of allKeys) {
    const getVal = (ta, r) => fk === 'ref_volCV20' ? ta.volCV[r] : fk === 'ref_idealRev20' ? ta.idealRev[r] : ta.raw[fk][r];
    const parts = [fk.padEnd(20)];
    for (const h of [5, 15, 60]) {
      const ics = [];
      for (let pIdx = 0; pIdx + h < panel.length; pIdx += 5) {
        const day = panel[pIdx], nd = panel[pIdx + 1], ed = panel[Math.min(panel.length - 1, pIdx + h)];
        if (!nd || !ed) continue;
        const xs = [], ys = [];
        for (let r = 0; r < day.rows.length; r++) {
          const st = day.rows[r].st;
          const iIn = st.dateIdx.get(nd.date), iOut = st.dateIdx.get(ed.date);
          if (iIn === undefined || iOut === undefined || iOut <= iIn) continue;
          const bIn = st.bars[iIn], bOut = st.bars[iOut];
          if (!(bIn[1] > 0 && bOut[2] > 0 && bIn[5] > 0)) continue;
          xs.push(getVal(day.ta, r));
          ys.push(bOut[2] / bIn[1] - 1);
        }
        const ic = spearmanIC(xs, ys);
        if (ic !== null) ics.push(ic);
      }
      const mu = ics.length ? ics.reduce((a, b) => a + b, 0) / ics.length : 0;
      const sd = ics.length > 1 ? Math.sqrt(ics.reduce((a, b) => a + (b - mu) ** 2, 0) / (ics.length - 1)) : 1;
      const ir = sd > 1e-6 ? mu / sd : 0;
      const pos = ics.length ? ics.filter(x => x > 0).length / ics.length * 100 : 0;
      parts.push(`| ${h}d: IC=${(mu * 100).toFixed(2).padStart(6)}% IR=${ir.toFixed(2).padStart(5)} Pos=${pos.toFixed(0).padStart(2)}%`);
    }
    console.log(parts.join(' '));
  }
  console.log('\n=== STAGE 1B: AVG CROSS-SECTIONAL CORRELATION VS BASELINE FACTORS (step=20d) ===');
  console.log(`${'factor'.padEnd(20)} | volCV20 | idealRev |   ret5 |  ret20 | logAmt`);
  const refNames = ['volCV20', 'idealRev', 'ret5', 'ret20', 'logAmt'];
  for (const fk of W4_KEYS) {
    const sums = [0, 0, 0, 0, 0];
    let cnt = 0;
    for (let pIdx = 0; pIdx < panel.length; pIdx += 20) {
      const day = panel[pIdx], n = day.rows.length;
      if (n < 100) continue;
      const x = day.ta.raw[fk];
      const refs = [
        day.ta.volCV,
        day.ta.idealRev,
        day.rows.map(rw => rw.f.ret5),
        day.rows.map(rw => rw.f.ret20),
        day.rows.map(rw => rw.f.logAmt)
      ];
      for (let j = 0; j < 5; j++) sums[j] += pearson(x, refs[j]);
      cnt++;
    }
    console.log(`${fk.padEnd(20)} | ${sums.map((s, j) => (s / Math.max(1, cnt)).toFixed(2).padStart(refNames[j].length)).join(' | ')}`);
  }
  console.log('');
}

function makeRes(panel, hKey, weights, opts = {}) {
  const prof = HORIZON_PROFILES[hKey];
  const ranked = panel.map(day => {
    const ta = day.ta, out = [];
    for (let r = 0; r < day.rows.length; r++) {
      const row = day.rows[r], f = row.f;
      if (hKey === 'mid') f.volCV20 = ta.volCV[r];
      if (hKey === 'long') {
        f.vol20 = ta.vol20[r];
        f.swingHigh60 = ta.sh60[r];
        f.idealRevAmt20 = ta.idealRev[r];
        if (!f.ictPa) f.ictPa = { swingHigh20: ta.sh20[r], overheadBearFvg: null };
        else f.ictPa.swingHigh20 = ta.sh20[r];
      }
      const params = weights ? { weights } : {};
      if (hKey === 'mid' && opts.useZVolCV) params.useVolCV = false;
      if (hKey === 'long' && opts.useZIdealRev) params.useIdealRev = false;
      const sc = scoreHorizonCandidate(f, hKey, day.regime, params);
      if (!sc.eligible) continue;
      let s = sc.score;
      if (hKey === 'short' && ta.openReach[r] >= 4) s += 0.10;
      if (hKey === 'mid' && opts.useZVolCV) s -= 0.20 * ta.zVolCV[r];
      if (hKey === 'long' && opts.useZIdealRev) s -= 0.25 * ta.zIdealRev[r];
      if (opts.adjFn) s += opts.adjFn(ta, r);
      out.push({
        st: row.st, i: row.i, code: f.code, score: s,
        holdDays: prof.holdDays, tpPct: prof.limitTakeProfitPct,
        partialTpPct: prof.partialTakeProfitPct ?? null, stopPct: prof.stopLossPct
      });
    }
    out.sort((a, b) => b.score - a.score);
    return out.slice(0, 40);
  });
  return (_d, slots, held, cd, idx) => {
    const list = ranked[idx] || [], out = [];
    for (let k = 0; k < list.length && out.length < slots; k++) {
      const p = list[k];
      if (held.has(p.code)) continue;
      if (opts.useCooldown && cd) {
        const st = cd.get(p.code);
        if (st && st.streak >= 2 && idx - st.lastIdx <= 5) continue;
      }
      out.push(p);
    }
    return out;
  };
}

function sim(panel, resOrArr, prof, bps, { useDd = false, startIdx = 0 } = {}) {
  const slip = bps / 10000, maxP = prof.maxPositions;
  let cash = INITIAL_CASH, prevEq = INITIAL_CASH, peak = INITIAL_CASH, maxDD = 0, amb = 0;
  const pos = [], tr = [], cd = new Map(), curve = [], pnlS = [];
  let pending=null;
  for (let pIdx = startIdx; pIdx < panel.length; pIdx++) {
    const day = panel[pIdx], d = day.date;
    if(pending){
      for (const pk of pending.picks) {
        if (pos.length >= maxP) break;
        const iN = pk.st.dateIdx.get(d); if (iN === undefined || iN <= pk.i) continue;
        const bP = pk.st.bars[pk.i], bN = pk.st.bars[iN];
        if (!(bN[5] > 0) || bN[1] >= bP[2] * (1 + pk.st.lim - 0.005)) continue;
        const fb = Math.min(bP[2] * (1 + pk.st.lim), bN[1] * (1 + slip));
        const q = Math.floor(Math.min(cash * 0.995, pending.tSlot) / (fb * 1.0003) / pk.st.lot) * pk.st.lot;
        if (q < pk.st.lot) continue;
        const tot = fb * q + calcFees(fb * q, 'buy');
        if (tot > cash) continue; cash -= tot;
        pos.push({ st: pk.st, ed: d, bp: fb, sp: fb * (1 - pk.stopPct), q, ct: tot, rp: 0, pd: false, be: false, h: 0, mh: pk.holdDays, tp: pk.tpPct, ptp: pk.partialTpPct });
      }
      pending=null;
    }
    for (let k = pos.length - 1; k >= 0; k--) {
      const p = pos[k]; if (p.ed >= d) continue;
      const bi = p.st.dateIdx.get(d); if (bi === undefined) continue;
      const b = p.st.bars[bi], bp = p.st.bars[bi - 1]; if (!(b[5] > 0) || !bp) continue;
      const lowL = bp[2] * (1 - p.st.lim + 0.005);
      if (b[3] === b[4] && b[2] <= lowL) continue;
      p.h++;
      const op = b[1], cl = b[2], hi = b[3], lo = b[4], sp = p.sp, tp = p.bp * (1 + p.tp);
      if (lo <= sp && hi >= tp) amb++;
      let raw = null, rsn = '';
      if (op <= sp) { raw = op; rsn = 'gap-stop'; }
      else if (lo <= sp) { raw = Math.min(op, sp); rsn = p.be ? 'be-stop' : 'stop-loss'; }
      else {
        if (p.ptp !== null && !p.pd) {
          const pt = Math.ceil(p.bp * (1 + p.ptp) * 100) / 100;
          if (hi >= pt + 0.005) {
            const hq = Math.ceil((p.q / 2) / p.st.lot) * p.st.lot;
            if (hq >= p.st.lot && hq < p.q) {
              const fp = Math.max(lowL, Math.max(op, pt) * (1 - slip));
              const net = fp * hq - calcFees(fp * hq, 'sell');
              const cp = p.ct * (hq / p.q);
              cash += net; p.rp += net - cp; p.ct -= cp; p.q -= hq; p.pd = true; p.be = true;
              p.sp = Math.max(p.sp, p.bp * (1 + slip * 2 + 0.001));
            }
          }
        }
        const tt = Math.ceil(tp * 100) / 100;
        if (hi >= tt + 0.005) { raw = Math.max(op, tt); rsn = 'tp'; }
        else if (p.h >= p.mh) { raw = cl; rsn = 'time'; }
      }
      if (raw !== null) {
        const fp = Math.max(lowL, raw * (1 - slip));
        const net = fp * p.q - calcFees(fp * p.q, 'sell');
        const tot = (net - p.ct) + p.rp; cash += net;
        tr.push({ pnl: tot });
        const prev = cd.get(p.st.code);
        const isS = rsn === 'stop-loss' || rsn === 'gap-stop';
        cd.set(p.st.code, { streak: isS ? (prev?.streak || 0) + 1 : 0, lastIdx: pIdx });
        pos.splice(k, 1);
      }
    }
    const sl = maxP - pos.length;
    if (sl > 0 && day.regime.allowNewEntry) {
      const held = new Set(pos.map(x => x.st.code));
      const fn = typeof resOrArr === 'function' ? resOrArr : resOrArr[pIdx];
      const picks = fn ? fn(day, sl, held, cd, pIdx) : [];
      let sc = prof.useExposureScale ? (day.regime.exposureScale ?? 1) : 1;
      if (useDd && evaluateRollingDrawdownThrottle(pnlS, { window: 20, losingDayRatioThreshold: 0.5, throttleScale: 0.5 }).throttled) sc *= 0.5;
      const eqN = cash + pos.reduce((s, p) => { const bi = p.st.dateIdx.get(d); return s + (bi !== undefined ? p.st.bars[bi][2] : p.bp) * p.q; }, 0);
      const tSlot = eqN * sc / maxP;
      pending={picks,tSlot};
    }
    const eq = cash + pos.reduce((s, p) => { const bi = p.st.dateIdx.get(d); return s + (bi !== undefined ? p.st.bars[bi][2] : p.bp) * p.q; }, 0);
    pnlS.push(eq - prevEq); prevEq = eq;
    if (eq > peak) peak = eq; maxDD = Math.max(maxDD, (peak - eq) / peak * 100);
    curve.push({ date: d, eq });
  }
  const rets = []; for (let i = 1; i < curve.length; i++) rets.push(curve[i].eq / curve[i - 1].eq - 1);
  return { rets, tr, amb };
}

function wfo(panel, hKey, pool, selOpts, simOpts, bps, trD, stD) {
  const prof = HORIZON_PROFILES[hKey];
  const fns = pool.map(w => makeRes(panel, hKey, w, selOpts));
  const byIdx = new Array(panel.length).fill(null);
  for (let ts = trD; ts < panel.length; ts += stD) {
    let best = 0, bSh = -Infinity, off = ts - trD;
    const sl = panel.slice(off, ts);
    for (let c = 0; c < pool.length; c++) {
      const m = sim(sl, (_d, s, h, cd, li) => fns[c](_d, s, h, cd, off + li), prof, bps, simOpts);
      const mu = m.rets.reduce((a, b) => a + b, 0) / m.rets.length;
      const sd = Math.sqrt(m.rets.reduce((a, b) => a + (b - mu) ** 2, 0) / Math.max(1, m.rets.length - 1));
      const sh = sd > 0 ? mu / sd : 0;
      if (sh > bSh) { bSh = sh; best = c; }
    }
    for (let i = ts; i < Math.min(panel.length, ts + stD); i++) byIdx[i] = fns[best];
  }
  return sim(panel, byIdx, prof, bps, { ...simOpts, startIdx: trD });
}

function stats(rets, trs) {
  let eq = 1, pk = 1, dd = 0;
  for (const r of rets) { eq *= 1 + r; if (eq > pk) pk = eq; dd = Math.max(dd, (pk - eq) / pk * 100); }
  const mu = rets.reduce((a, b) => a + b, 0) / rets.length;
  const sd = Math.sqrt(rets.reduce((a, b) => a + (b - mu) ** 2, 0) / Math.max(1, rets.length - 1));
  const sh = sd > 0 ? mu / sd * Math.sqrt(242) : 0;
  const top2 = new Set(rets.map((r, i) => ({ r, i })).sort((a, b) => b.r - a.r).slice(0, 2).map(x => x.i));
  let ex2 = 1; for (let i = 0; i < rets.length; i++) if (!top2.has(i)) ex2 *= 1 + rets[i];
  const win = trs.length ? trs.filter(t => t.pnl > 0).length / trs.length * 100 : 0;
  const ex1 = trs.reduce((a, t) => a + t.pnl, 0) - Math.max(0, ...trs.map(t => t.pnl));
  return { ret: (eq - 1) * 100, ex2: (ex2 - 1) * 100, dd, sh, win, n: trs.length, ex1 };
}

function fmtRow(label, f10, y10, y20, w10, w20) {
  return `${label.padEnd(27)} | F10=${f10.ret.toFixed(1).padStart(5)}%(D${f10.dd.toFixed(0)}/S${f10.sh.toFixed(2)}) | 2Y10=${y10.ret.toFixed(1).padStart(5)}%(S${y10.sh.toFixed(2)}) | 2Y20=${y20.ret.toFixed(1).padStart(5)}%(D${y20.dd.toFixed(0)}/S${y20.sh.toFixed(2)}) | W10=${w10.ret.toFixed(1).padStart(5)}%(D${w10.dd.toFixed(0)}/S${w10.sh.toFixed(2)}) | W20=${w20.ret.toFixed(1).padStart(5)}%(D${w20.dd.toFixed(0)}/S${w20.sh.toFixed(2)})`;
}

function main() {
  const t0 = Date.now();
  const { stocks, dates } = loadMarket();
  const full = precomputeDailyPanel(stocks, dates, '2024-10-08', '2026-12-30').filter(d => d.rows.length >= 1000);
  const y2 = full.filter(d => d.date >= '2024-12-30'), off2 = full.length - y2.length;
  augmentWave4Factors(full);
  console.log(`Panels: FULL=${full.length}d, 2Y=${y2.length}d, prep=${((Date.now() - t0) / 1000).toFixed(1)}s\n`);

  printICAndCorrs(full);

  const wp = {
    short: [{ liq: 0.55, ret5: 1.8, ret20: 0.7, intRet: 1.2, coOc3: 0.8 }, { liq: 0.50, ret5: 2.2, ret20: 0.7, intRet: 1.2, coOc3: 0.8 }, { liq: 0.65, ret5: 1.8, ret20: 0.6, intRet: 1.0, coOc3: 0.8 }],
    mid: [{ liq: 0.55, ret5: 1.2, ret20: 0.9, ret60: 0.4 }, { liq: 0.60, ret5: 1.4, ret20: 0.8, ret60: 0.3 }, { liq: 0.50, ret5: 1.0, ret20: 1.1, ret60: 0.5 }],
    long: [{ liq: 0.65, vol20: 10.0, ret20: 0.8, ret60: -0.3 }, { liq: 0.60, vol20: 12.0, ret20: 0.7, ret60: -0.2 }, { liq: 0.70, vol20: 8.0, ret20: 0.9, ret60: -0.4 }]
  };

  const evalSet = (hKey, trD, stD, vars) => {
    const prof = HORIZON_PROFILES[hKey];
    for (const v of vars) {
      const rs = makeRes(full, hKey, wp[hKey][0], v.sel);
      const f = sim(full, rs, prof, 10, v.sim);
      const y1 = sim(y2, (_d, s, h, cd, li) => rs(_d, s, h, cd, off2 + li), prof, 10, v.sim);
      const y2m = sim(y2, (_d, s, h, cd, li) => rs(_d, s, h, cd, off2 + li), prof, 20, v.sim);
      const w1 = wfo(full, hKey, wp[hKey], v.sel, v.sim, 10, trD, stD);
      const w2 = wfo(full, hKey, wp[hKey], v.sel, v.sim, 20, trD, stD);
      v._score = stats(w2.rets, w2.tr).ret + stats(y2m.rets, y2m.tr).ret;
      console.log(fmtRow(v.name, stats(f.rets, f.tr), stats(y1.rets, y1.tr), stats(y2m.rets, y2m.tr), stats(w1.rets, w1.tr), stats(w2.rets, w2.tr)));
    }
    console.log('');
  };

  console.log('=== STAGE 2A: SHORT (T+5, base = S0 + openReach20>=4) ===');
  const sVars = [
    { name: 'BASE_S0', sel: {}, sim: {} },
    { name: 'R_onMinusInt5(+1.0)', sel: { adjFn: (t, r) => 1.0 * t.raw.onMinusInt5[r] }, sim: {} },
    { name: 'Z_onMinusInt5(+0.15)', sel: { adjFn: (t, r) => 0.15 * t.z.onMinusInt5[r] }, sim: {} },
    { name: 'R_volWIntRet5(-1.5)', sel: { adjFn: (t, r) => -1.5 * t.raw.volWIntRet5[r] }, sim: {} },
    { name: 'Z_volWIntRet5(-0.15)', sel: { adjFn: (t, r) => -0.15 * t.z.volWIntRet5[r] }, sim: {} },
    { name: 'R_volCV5(-0.25)', sel: { adjFn: (t, r) => -0.25 * Math.min(2, t.raw.volCV5[r]) }, sim: {} },
    { name: 'Z_volCV5(-0.15)', sel: { adjFn: (t, r) => -0.15 * t.z.volCV5[r] }, sim: {} },
    { name: 'R_highVolIntDiff(-1.0)', sel: { adjFn: (t, r) => -1.0 * t.raw.highVolIntDiff20[r] }, sim: {} },
    { name: 'Z_highVolIntDiff(-0.15)', sel: { adjFn: (t, r) => -0.15 * t.z.highVolIntDiff20[r] }, sim: {} },
    { name: 'R_idealAmp20(-4.0)', sel: { adjFn: (t, r) => -4.0 * t.raw.idealAmp20[r] }, sim: {} },
    { name: 'Z_idealAmp20(-0.15)', sel: { adjFn: (t, r) => -0.15 * t.z.idealAmp20[r] }, sim: {} },
    { name: 'R_hpVolRatio20(-0.4)', sel: { adjFn: (t, r) => -0.4 * t.raw.highPriceVolRatio20[r] }, sim: {} },
    { name: 'Z_hpVolRatio20(-0.15)', sel: { adjFn: (t, r) => -0.15 * t.z.highPriceVolRatio20[r] }, sim: {} },
    { name: 'R_retVolCorr20(-0.25)', sel: { adjFn: (t, r) => -0.25 * t.raw.retVolCorr20[r] }, sim: {} },
    { name: 'Z_retVolCorr20(-0.15)', sel: { adjFn: (t, r) => -0.15 * t.z.retVolCorr20[r] }, sim: {} },
    { name: 'Z_downVolRatio20(+0.15)', sel: { adjFn: (t, r) => 0.15 * t.z.downVolRatio20[r] }, sim: {} },
    { name: 'R_skew20(-0.10)', sel: { adjFn: (t, r) => -0.10 * t.raw.skew20[r] }, sim: {} },
    { name: 'Z_skew20(-0.15)', sel: { adjFn: (t, r) => -0.15 * t.z.skew20[r] }, sim: {} },
    { name: 'R_lagVolOnDiff(+1.0)', sel: { adjFn: (t, r) => 1.0 * t.raw.lagVolOnDiff20[r] }, sim: {} },
    { name: 'Z_lagVolOnDiff(+0.15)', sel: { adjFn: (t, r) => 0.15 * t.z.lagVolOnDiff20[r] }, sim: {} }
  ];
  evalSet('short', 120, 40, sVars);

  console.log('=== STAGE 2B: MID (T+15, base = M0 + Z_volCV20) ===');
  const mVars = [
    { name: 'BASE_RAW_volCV', sel: {}, sim: {} },
    { name: 'BASE_Z_volCV(-0.20)', sel: { useZVolCV: true }, sim: {} },
    { name: 'ZCV+Z_idealAmp(-0.15)', sel: { useZVolCV: true, adjFn: (t, r) => -0.15 * t.z.idealAmp20[r] }, sim: {} },
    { name: 'ZCV+Z_hpVolRatio(-0.15)', sel: { useZVolCV: true, adjFn: (t, r) => -0.15 * t.z.highPriceVolRatio20[r] }, sim: {} },
    { name: 'ZCV+Z_highVolInt(-0.15)', sel: { useZVolCV: true, adjFn: (t, r) => -0.15 * t.z.highVolIntDiff20[r] }, sim: {} },
    { name: 'ZCV+Z_onMinusInt20(+0.15)', sel: { useZVolCV: true, adjFn: (t, r) => 0.15 * t.z.onMinusInt20[r] }, sim: {} },
    { name: 'ZCV+Z_lagVolOn(+0.15)', sel: { useZVolCV: true, adjFn: (t, r) => 0.15 * t.z.lagVolOnDiff20[r] }, sim: {} },
    { name: 'ZCV+Z_retVolCorr(-0.15)', sel: { useZVolCV: true, adjFn: (t, r) => -0.15 * t.z.retVolCorr20[r] }, sim: {} },
    { name: 'ZCV+Z_downVolRatio(+0.15)', sel: { useZVolCV: true, adjFn: (t, r) => 0.15 * t.z.downVolRatio20[r] }, sim: {} },
    { name: 'ZCV+Z_skew20(-0.15)', sel: { useZVolCV: true, adjFn: (t, r) => -0.15 * t.z.skew20[r] }, sim: {} },
    { name: 'ZCV+Z_hpVol+Z_skew(-0.1)', sel: { useZVolCV: true, adjFn: (t, r) => -0.15 * t.z.highPriceVolRatio20[r] - 0.10 * t.z.skew20[r] }, sim: {} },
    { name: 'RAWCV+R_hpVol(-0.4)', sel: { adjFn: (t, r) => -0.4 * t.raw.highPriceVolRatio20[r] }, sim: {} },
    { name: 'RAWCV+R_idealAmp(-4.0)', sel: { adjFn: (t, r) => -4.0 * t.raw.idealAmp20[r] }, sim: {} }
  ];
  evalSet('mid', 120, 60, mVars);

  console.log('=== STAGE 2C: LONG (T+60, base = L3b + RAW_idealRev(-0.8)) ===');
  const lVars = [
    { name: 'BASE_RAW_idealRev', sel: {}, sim: {} },
    { name: 'Z_idealRev(-0.25)', sel: { useZIdealRev: true }, sim: {} },
    { name: 'R_hpVolRatio(-0.5)', sel: { useZIdealRev: true, adjFn: (t, r) => -0.5 * t.raw.highPriceVolRatio20[r] }, sim: {} },
    { name: 'Z_hpVolRatio(-0.25)', sel: { adjFn: (t, r) => -0.25 * t.z.highPriceVolRatio20[r] }, sim: {} },
    { name: 'RAW_IR+R_hpVol(-0.4)', sel: { adjFn: (t, r) => -0.4 * t.raw.highPriceVolRatio20[r] }, sim: {} },
    { name: 'RAW_IR+R_idealAmp(-4.0)', sel: { adjFn: (t, r) => -4.0 * t.raw.idealAmp20[r] }, sim: {} },
    { name: 'RAW_IR+Z_idealAmp(-0.20)', sel: { adjFn: (t, r) => -0.20 * t.z.idealAmp20[r] }, sim: {} },
    { name: 'RAW_IR+Z_onMinusInt(+0.20)', sel: { adjFn: (t, r) => 0.20 * t.z.onMinusInt20[r] }, sim: {} },
    { name: 'RAW_IR+Z_retVolCorr(-0.20)', sel: { adjFn: (t, r) => -0.20 * t.z.retVolCorr20[r] }, sim: {} },
    { name: 'RAW_IR+Z_downVolR(+0.20)', sel: { adjFn: (t, r) => 0.20 * t.z.downVolRatio20[r] }, sim: {} },
    { name: 'RAW_IR+Z_skew20(-0.20)', sel: { adjFn: (t, r) => -0.20 * t.z.skew20[r] }, sim: {} },
    { name: 'Z_IR+Z_hpVol(-0.20)', sel: { useZIdealRev: true, adjFn: (t, r) => -0.20 * t.z.highPriceVolRatio20[r] }, sim: {} },
    { name: 'Z_IR+Z_idealAmp(-0.20)', sel: { useZIdealRev: true, adjFn: (t, r) => -0.20 * t.z.idealAmp20[r] }, sim: {} },
    { name: 'Z_IR+Z_hpVol+Z_skew', sel: { useZIdealRev: true, adjFn: (t, r) => -0.15 * t.z.highPriceVolRatio20[r] - 0.15 * t.z.skew20[r] }, sim: {} }
  ];
  evalSet('long', 120, 60, lVars);

  // Pick top performers dynamically (excluding BASE) for Stage 3 head-to-head
  const bestS = [...sVars.slice(1)].sort((a, b) => b._score - a._score)[0];
  const bestM = [...mVars.slice(2)].sort((a, b) => b._score - a._score)[0];
  const bestL = [...lVars.slice(1)].sort((a, b) => b._score - a._score)[0];
  console.log(`Top Stage 2 candidates: Short=${bestS.name} | Mid=${bestM.name} | Long=${bestL.name}\n`);

  console.log('=== STAGE 3: UNIFIED PORTFOLIO HEAD-TO-HEAD (DDOnly, Stop-First Amb=0) ===');
  const ports = [
    { name: 'W3_Champ(30/35/35)', w: [0.30, 0.35, 0.35], s: {}, m: { useZVolCV: true }, l: {} },
    { name: 'W4_BestM(30/35/35)', w: [0.30, 0.35, 0.35], s: {}, m: bestM.sel, l: {} },
    { name: 'W4_BestL(30/35/35)', w: [0.30, 0.35, 0.35], s: {}, m: { useZVolCV: true }, l: bestL.sel },
    { name: 'W4_BestML(30/35/35)', w: [0.30, 0.35, 0.35], s: {}, m: bestM.sel, l: bestL.sel },
    { name: 'W4_All3(30/35/35)', w: [0.30, 0.35, 0.35], s: bestS.sel, m: bestM.sel, l: bestL.sel },
    { name: 'W3_Champ(25/40/35)', w: [0.25, 0.40, 0.35], s: {}, m: { useZVolCV: true }, l: {} },
    { name: 'W3_Champ(20/40/40)', w: [0.20, 0.40, 0.40], s: {}, m: { useZVolCV: true }, l: {} },
    { name: 'W4_All3(25/40/35)', w: [0.25, 0.40, 0.35], s: bestS.sel, m: bestM.sel, l: bestL.sel },
    { name: 'W4_All3(20/40/40)', w: [0.20, 0.40, 0.40], s: bestS.sel, m: bestM.sel, l: bestL.sel }
  ];

  for (const [lbl, isY2, bps, isWfo] of [['FULL10', false, 10, false], ['2Y10', true, 10, false], ['2Y20', true, 20, false], ['WFO10', false, 10, true], ['WFO20', false, 20, true]]) {
    console.log(`--- ${lbl} ---`);
    for (const p of ports) {
      const sOpt = { ...p.s, useCooldown: true };
      const mOpt = { ...p.m, useCooldown: true };
      const lOpt = { ...p.l, useCooldown: true };
      const simO = { useDd: true };
      let s, m, l;
      if (isWfo) {
        s = wfo(full, 'short', wp.short, sOpt, simO, bps, 120, 40);
        m = wfo(full, 'mid', wp.mid, mOpt, simO, bps, 120, 60);
        l = wfo(full, 'long', wp.long, lOpt, simO, bps, 120, 60);
      } else {
        const pn = isY2 ? y2 : full, o = isY2 ? off2 : 0;
        const rs = makeRes(full, 'short', wp.short[0], sOpt);
        const rm = makeRes(full, 'mid', wp.mid[0], mOpt);
        const rl = makeRes(full, 'long', wp.long[0], lOpt);
        s = sim(pn, (_d, sl, h, cd, li) => rs(_d, sl, h, cd, o + li), HORIZON_PROFILES.short, bps, simO);
        m = sim(pn, (_d, sl, h, cd, li) => rm(_d, sl, h, cd, o + li), HORIZON_PROFILES.mid, bps, simO);
        l = sim(pn, (_d, sl, h, cd, li) => rl(_d, sl, h, cd, o + li), HORIZON_PROFILES.long, bps, simO);
      }
      const rets = s.rets.map((r, i) => p.w[0] * r + p.w[1] * m.rets[i] + p.w[2] * l.rets[i]);
      const st = stats(rets, [...s.tr, ...m.tr, ...l.tr]);
      const amb = s.amb + m.amb + l.amb;
      console.log(`  ${p.name.padEnd(20)} | Ret=${st.ret.toFixed(1).padStart(6)}% | Ex2=${st.ex2.toFixed(1).padStart(5)}% | Win=${st.win.toFixed(1)}% (N=${st.n}) | DD=${st.dd.toFixed(1)}% | Sh=${st.sh.toFixed(2)} | Ex1=¥${Math.round(st.ex1)} | Amb=${amb}`);
    }
  }
  console.log(`\nElapsed: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

if (require.main === module) main();
module.exports={sim};
