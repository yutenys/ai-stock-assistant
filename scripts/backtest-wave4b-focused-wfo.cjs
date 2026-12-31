#!/usr/bin/env node
'use strict';

/**
 * Wave 4B Focused Verification (Fast Leg-Cached Zero-Lookahead WFO)
 *
 * Precomputes each distinct leg ONCE per window (FULL10, 2Y10, 2Y20, WFO10, WFO20)
 * with DDOnly (20d rolling drawdown throttle + 2-strike 5d cooldown), then combines
 * daily return series across all 9 portfolio recipes for deterministic head-to-head.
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
const calcFees = (amt, side) => Math.max(5, amt * 0.00025) + (side === 'sell' ? amt * 0.0005 : 0) + amt * 0.00001;

function calcZInto(arr, out, n) {
  let s = 0, s2 = 0;
  for (let r = 0; r < n; r++) { const v = arr[r]; s += v; s2 += v * v; }
  const mu = n > 0 ? s / n : 0;
  const sd = n > 1 ? Math.sqrt(Math.max(1e-12, (s2 - n * mu * mu) / (n - 1))) : 1;
  for (let r = 0; r < n; r++) out[r] = Math.max(-3, Math.min(3, (arr[r] - mu) / sd));
}

function augmentFocusedFactors(panel) {
  const tmpRet = new Float64Array(20);
  const tmpAmt = new Float64Array(20);
  const tmpAmp = new Float64Array(20);
  const tmpClose = new Float64Array(20);
  const tmpVol = new Float64Array(20);
  const idxs = Array.from({ length: 20 }, (_, k) => k);

  for (const day of panel) {
    const n = day.rows.length;
    const openReach = new Uint8Array(n);
    const volCV = new Float32Array(n);
    const zVolCV = new Float32Array(n);
    const idealRev = new Float32Array(n);
    const zIdealRev = new Float32Array(n);
    const skew20 = new Float32Array(n);
    const idealAmp20 = new Float32Array(n);
    const hpVolRatio20 = new Float32Array(n);
    const onMinusInt20 = new Float32Array(n);
    const sh20 = new Float32Array(n);
    const sh60 = new Float32Array(n);
    const vol20 = new Float32Array(n);

    for (let r = 0; r < n; r++) {
      const row = day.rows[r], bars = row.st.bars, i = row.i;
      let h60 = 0, h20 = 0;
      for (let k = i - 59; k <= i; k++) if (bars[k][3] > h60) h60 = bars[k][3];

      let sR = 0, sR2 = 0, sV = 0, sV2 = 0, or20 = 0, onSum = 0, intSum = 0;
      for (let m = 0; m < 20; m++) {
        const k = i - 19 + m, bk = bars[k], bp = bars[k - 1];
        const ok = bk[1], ck = bk[2], hk = bk[3], lk = bk[4], vk = bk[5], pc = bp[2];
        if (hk > h20) h20 = hk;
        const rk = pc > 0 ? ck / pc - 1 : 0;
        const onk = (pc > 0 && ok > 0) ? ok / pc - 1 : 0;
        const intk = (ok > 0 && ck > 0) ? ck / ok - 1 : 0;
        const ampk = (lk > 0 && hk >= lk) ? hk / lk - 1 : 0;
        tmpRet[m] = rk; tmpAmt[m] = ck * vk * 100; tmpAmp[m] = ampk; tmpClose[m] = ck; tmpVol[m] = vk;
        sR += rk; sR2 += rk * rk; sV += vk; sV2 += vk * vk;
        onSum += onk; intSum += intk;
        if (pc > 0 && ok > 0 && (ok / pc) * 1.002 <= 0.99) or20++;
      }
      const mR = sR / 20, mV = sV / 20;
      const sdR = Math.sqrt(Math.max(0, (sR2 - 20 * mR * mR) / 19));
      vol20[r] = sdR;
      volCV[r] = mV > 0 ? Math.sqrt(Math.max(0, (sV2 - 20 * mV * mV) / 19)) / mV : 0;
      let m3 = 0;
      if (sdR > 1e-8) {
        for (let m = 0; m < 20; m++) { const d = (tmpRet[m] - mR) / sdR; m3 += d * d * d; }
        m3 /= 20;
      }
      skew20[r] = Math.max(-5, Math.min(5, m3));
      onMinusInt20[r] = onSum - intSum;

      idxs.sort((a, b) => tmpAmt[a] - tmpAmt[b]);
      let loA = 0, hiA = 0;
      for (let m = 0; m < 10; m++) loA += tmpRet[idxs[m]];
      for (let m = 10; m < 20; m++) hiA += tmpRet[idxs[m]];
      idealRev[r] = hiA - loA;

      idxs.sort((a, b) => tmpClose[a] - tmpClose[b]);
      let loAmp = 0, hiAmp = 0, loPV = 0, hiPV = 0;
      for (let m = 0; m < 5; m++) loAmp += tmpAmp[idxs[m]];
      for (let m = 15; m < 20; m++) hiAmp += tmpAmp[idxs[m]];
      idealAmp20[r] = (hiAmp - loAmp) / 5;
      for (let m = 0; m < 10; m++) loPV += tmpVol[idxs[m]];
      for (let m = 10; m < 20; m++) hiPV += tmpVol[idxs[m]];
      hpVolRatio20[r] = (loPV > 0 && hiPV > 0) ? Math.log(hiPV / loPV) : 0;

      openReach[r] = or20;
      sh20[r] = h20;
      sh60[r] = h60;
    }
    calcZInto(volCV, zVolCV, n);
    calcZInto(idealRev, zIdealRev, n);
    day.ta = { openReach, volCV, zVolCV, idealRev, zIdealRev, skew20, idealAmp20, hpVolRatio20, onMinusInt20, sh20, sh60, vol20 };
  }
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
      if (hKey === 'long' && (opts.useZIdealRev || opts.noIdealRev)) params.useIdealRev = false;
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
      if (cd) {
        const st = cd.get(p.code);
        if (st && st.streak >= 2 && idx - st.lastIdx <= 5) continue;
      }
      out.push(p);
    }
    return out;
  };
}

function sim(panel, resOrArr, prof, bps, { startIdx = 0 } = {}) {
  const slip = bps / 10000, maxP = prof.maxPositions;
  let cash = INITIAL_CASH, prevEq = INITIAL_CASH, amb = 0;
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
      if (evaluateRollingDrawdownThrottle(pnlS, { window: 20, losingDayRatioThreshold: 0.5, throttleScale: 0.5 }).throttled) sc *= 0.5;
      const eqN = cash + pos.reduce((s, p) => { const bi = p.st.dateIdx.get(d); return s + (bi !== undefined ? p.st.bars[bi][2] : p.bp) * p.q; }, 0);
      const tSlot = eqN * sc / maxP;
      pending={picks,tSlot};
    }
    const eq = cash + pos.reduce((s, p) => { const bi = p.st.dateIdx.get(d); return s + (bi !== undefined ? p.st.bars[bi][2] : p.bp) * p.q; }, 0);
    pnlS.push(eq - prevEq); prevEq = eq;
    curve.push(eq);
  }
  const rets = []; for (let i = 1; i < curve.length; i++) rets.push(curve[i] / curve[i - 1] - 1);
  return { rets, tr, amb };
}

function wfo(panel, hKey, pool, selOpts, bps, trD, stD) {
  const prof = HORIZON_PROFILES[hKey];
  const fns = pool.map(w => makeRes(panel, hKey, w, selOpts));
  const byIdx = new Array(panel.length).fill(null);
  for (let ts = trD; ts < panel.length; ts += stD) {
    let best = 0, bSh = -Infinity, off = ts - trD;
    const sl = panel.slice(off, ts);
    for (let c = 0; c < pool.length; c++) {
      const m = sim(sl, (_d, s, h, cd, li) => fns[c](_d, s, h, cd, off + li), prof, bps);
      const mu = m.rets.reduce((a, b) => a + b, 0) / m.rets.length;
      const sd = Math.sqrt(m.rets.reduce((a, b) => a + (b - mu) ** 2, 0) / Math.max(1, m.rets.length - 1));
      const sh = sd > 0 ? mu / sd : 0;
      if (sh > bSh) { bSh = sh; best = c; }
    }
    for (let i = ts; i < Math.min(panel.length, ts + stD); i++) byIdx[i] = fns[best];
  }
  return sim(panel, byIdx, prof, bps, { startIdx: trD });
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

function main() {
  const t0 = Date.now();
  const { stocks, dates } = loadMarket();
  const full = precomputeDailyPanel(stocks, dates, '2024-10-08', '2026-12-30').filter(d => d.rows.length >= 1000);
  const y2 = full.filter(d => d.date >= '2024-12-30'), off2 = full.length - y2.length;
  augmentFocusedFactors(full);
  console.log(`Panels: FULL=${full.length}d, 2Y=${y2.length}d, prep=${((Date.now() - t0) / 1000).toFixed(1)}s\n`);

  const wp = {
    short: [{ liq: 0.55, ret5: 1.8, ret20: 0.7, intRet: 1.2, coOc3: 0.8 }, { liq: 0.50, ret5: 2.2, ret20: 0.7, intRet: 1.2, coOc3: 0.8 }, { liq: 0.65, ret5: 1.8, ret20: 0.6, intRet: 1.0, coOc3: 0.8 }],
    mid: [{ liq: 0.55, ret5: 1.2, ret20: 0.9, ret60: 0.4 }, { liq: 0.60, ret5: 1.4, ret20: 0.8, ret60: 0.3 }, { liq: 0.50, ret5: 1.0, ret20: 1.1, ret60: 0.5 }],
    long: [{ liq: 0.65, vol20: 10.0, ret20: 0.8, ret60: -0.3 }, { liq: 0.60, vol20: 12.0, ret20: 0.7, ret60: -0.2 }, { liq: 0.70, vol20: 8.0, ret20: 0.9, ret60: -0.4 }]
  };

  const legs = {
    S_base: { h: 'short', opts: {}, trD: 120, stD: 40 },
    S_skew: { h: 'short', opts: { adjFn: (t, r) => -0.10 * t.skew20[r] }, trD: 120, stD: 40 },
    M_zcv: { h: 'mid', opts: { useZVolCV: true }, trD: 120, stD: 60 },
    L_base: { h: 'long', opts: {}, trD: 120, stD: 60 },
    L_idealAmp: { h: 'long', opts: { adjFn: (t, r) => -3.0 * t.idealAmp20[r] }, trD: 120, stD: 60 },
    L_pureHpVol: { h: 'long', opts: { noIdealRev: true, adjFn: (t, r) => -0.5 * t.hpVolRatio20[r] }, trD: 120, stD: 60 },
    L_zirHpVol: { h: 'long', opts: { useZIdealRev: true, adjFn: (t, r) => -0.5 * t.hpVolRatio20[r] }, trD: 120, stD: 60 },
    L_onMinusInt: { h: 'long', opts: { adjFn: (t, r) => 0.5 * t.onMinusInt20[r] }, trD: 120, stD: 60 }
  };

  const windows = [
    ['FULL10', false, 10, false],
    ['2Y10', true, 10, false],
    ['2Y20', true, 20, false],
    ['WFO10', false, 10, true],
    ['WFO20', false, 20, true]
  ];

  // Run each leg once per window
  const cache = {};
  for (const [lk, cfg] of Object.entries(legs)) {
    cache[lk] = {};
    const prof = HORIZON_PROFILES[cfg.h];
    const rsBase = makeRes(full, cfg.h, wp[cfg.h][0], cfg.opts);
    for (const [wName, isY2, bps, isWfo] of windows) {
      if (isWfo) {
        cache[lk][wName] = wfo(full, cfg.h, wp[cfg.h], cfg.opts, bps, cfg.trD, cfg.stD);
      } else {
        const pn = isY2 ? y2 : full, o = isY2 ? off2 : 0;
        cache[lk][wName] = sim(pn, (_d, sl, h, cd, li) => rsBase(_d, sl, h, cd, o + li), prof, bps);
      }
    }
  }

  console.log('=== STANDALONE LEG SUMMARY (DDOnly, Stop-First Amb=0) ===');
  for (const lk of Object.keys(legs)) {
    const row = windows.map(([w]) => {
      const s = stats(cache[lk][w].rets, cache[lk][w].tr);
      return `${w}=${s.ret.toFixed(1).padStart(5)}%(D${s.dd.toFixed(0)}/S${s.sh.toFixed(2)})`;
    }).join(' | ');
    console.log(`${lk.padEnd(13)} | ${row}`);
  }
  console.log('');

  const recipes = [
    { name: 'W3_Champ(30/35/35)', w: [0.30, 0.35, 0.35], s: 'S_base', m: 'M_zcv', l: 'L_base' },
    { name: 'W3_Champ(20/40/40)', w: [0.20, 0.40, 0.40], s: 'S_base', m: 'M_zcv', l: 'L_base' },
    { name: 'W4B_S_Skew(20/40/40)', w: [0.20, 0.40, 0.40], s: 'S_skew', m: 'M_zcv', l: 'L_base' },
    { name: 'W4B_L_IdealAmp(20/40/40)', w: [0.20, 0.40, 0.40], s: 'S_base', m: 'M_zcv', l: 'L_idealAmp' },
    { name: 'W4B_L_PureHpVol(20/40/40)', w: [0.20, 0.40, 0.40], s: 'S_base', m: 'M_zcv', l: 'L_pureHpVol' },
    { name: 'W4B_L_ZirHpVol(20/40/40)', w: [0.20, 0.40, 0.40], s: 'S_base', m: 'M_zcv', l: 'L_zirHpVol' },
    { name: 'W4B_L_OnMinusInt(20/40/40)', w: [0.20, 0.40, 0.40], s: 'S_base', m: 'M_zcv', l: 'L_onMinusInt' },
    { name: 'W4B_Skew_IdealAmp(20/40/40)', w: [0.20, 0.40, 0.40], s: 'S_skew', m: 'M_zcv', l: 'L_idealAmp' },
    { name: 'W4B_Skew_ZirHpVol(20/40/40)', w: [0.20, 0.40, 0.40], s: 'S_skew', m: 'M_zcv', l: 'L_zirHpVol' }
  ];

  console.log('=== WAVE 4B PORTFOLIO HEAD-TO-HEAD (DDOnly, Stop-First Amb=0) ===');
  for (const [wName] of windows) {
    console.log(`--- ${wName} ---`);
    for (const rp of recipes) {
      const s = cache[rp.s][wName], m = cache[rp.m][wName], l = cache[rp.l][wName];
      const rets = s.rets.map((r, i) => rp.w[0] * r + rp.w[1] * m.rets[i] + rp.w[2] * l.rets[i]);
      const st = stats(rets, [...s.tr, ...m.tr, ...l.tr]);
      const amb = s.amb + m.amb + l.amb;
      console.log(`  ${rp.name.padEnd(28)} | Ret=${st.ret.toFixed(1).padStart(6)}% | Ex2=${st.ex2.toFixed(1).padStart(5)}% | Win=${st.win.toFixed(1)}% (N=${st.n}) | DD=${st.dd.toFixed(1)}% | Sh=${st.sh.toFixed(2)} | Ex1=¥${Math.round(st.ex1)} | Amb=${amb}`);
    }
  }
  console.log(`\nElapsed: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

if (require.main === module) main();
module.exports={sim};
