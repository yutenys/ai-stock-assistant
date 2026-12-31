#!/usr/bin/env node
'use strict';

/**
 * V5-Inspired Quantitative Refinement Zero-Lookahead WFO Backtest
 *
 * Tests 4 concrete hypotheses inspired by the V5 daily research template
 * (peer-relative pricing, supply/selling pressure, market divergence throttle,
 * and cross-sectional Z_volCV batch ranking) against today's champion:
 *   NewAlpha = S0 (+openReach20>=4) + M0 (+RAW_volCV -0.25) + L3b (+minSpaceRR 0.5, +RAW_idealRev -0.8)
 *
 * Uses compact Float32Array per-day storage (< 400 MB heap, fast).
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

const calcFees = (amt, side) => Math.max(5, amt * 0.00025) + (side === 'sell' ? amt * 0.0005 : 0) + amt * 0.00001;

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
    num += dx * dy; dx2 += dx * dx; dy2 += dy * dy;
  }
  const den = Math.sqrt(dx2 * dy2);
  return den > 1e-12 ? num / den : 0;
}

function augmentV5Factors(panel, industryMap) {
  const tmpRet = new Float64Array(20);
  const tmpAmt = new Float64Array(20);
  const idxs = Array.from({ length: 20 }, (_, k) => k);
  const fKeys = ['peerExcess5', 'peerExcess20', 'upperShadow5', 'sellPressure5'];

  for (const day of panel) {
    const n = day.rows.length;
    const raw = {};
    const z = {};
    for (const k of fKeys) raw[k] = new Float32Array(n);
    const openReach = new Uint8Array(n);
    const volCV = new Float32Array(n);
    const zVolCV = new Float32Array(n);
    const idealRev = new Float32Array(n);
    const sh20 = new Float32Array(n);
    const sh60 = new Float32Array(n);
    const vol20 = new Float32Array(n);
    const indArr = new Array(n);

    const indSum20 = new Map(), indSum5 = new Map(), indCnt = new Map();
    let mktRetSum = 0, mktRetSq = 0, upCnt = 0;

    for (let r = 0; r < n; r++) {
      const row = day.rows[r];
      const bars = row.st.bars;
      const i = row.i;
      const f = row.f;
      const ind = industryMap.get(String(f.code || '').slice(-6)) || '';
      indArr[r] = ind;

      let h60 = 0, h20 = 0, sR = 0, sR2 = 0, sV = 0, sV2 = 0, or20 = 0;
      for (let k = i - 59; k <= i; k++) if (bars[k][3] > h60) h60 = bars[k][3];
      for (let m = 0; m < 20; m++) {
        const k = i - 19 + m, bk = bars[k], bp = bars[k - 1];
        const pc = bp[2], ck = bk[2], vk = bk[5];
        if (bk[3] > h20) h20 = bk[3];
        const rk = pc > 0 ? ck / pc - 1 : 0;
        tmpRet[m] = rk; tmpAmt[m] = ck * vk * 100;
        sR += rk; sR2 += rk * rk; sV += vk; sV2 += vk * vk;
        if (pc > 0 && bk[1] > 0 && (bk[1] / pc) * 1.002 <= 0.99) or20++;
      }
      const mR = sR / 20, mV = sV / 20;
      vol20[r] = Math.sqrt(Math.max(0, (sR2 - 20 * mR * mR) / 19));
      volCV[r] = mV > 0 ? Math.sqrt(Math.max(0, (sV2 - 20 * mV * mV) / 19)) / mV : 0;

      idxs.sort((a, b) => tmpAmt[a] - tmpAmt[b]);
      let lo = 0, hi = 0;
      for (let m = 0; m < 10; m++) lo += tmpRet[idxs[m]];
      for (let m = 10; m < 20; m++) hi += tmpRet[idxs[m]];
      idealRev[r] = hi - lo;

      // V5-B: 5-day upper shadow & volume-weighted selling pressure (cross-section-free)
      let upShSum = 0, spSum = 0;
      for (let k = i - 4; k <= i; k++) {
        const bk = bars[k];
        const o = bk[1], c = bk[2], h = bk[3], l = bk[4], v = bk[5];
        const bodyTop = Math.max(o, c);
        const upSh = c > 0 ? Math.max(0, h - bodyTop) / c : 0;
        const rng = h - l;
        const clWeak = rng > 1e-6 ? Math.max(0, h - c) / rng : 0;
        const vRel = mV > 0 ? Math.max(0.2, Math.min(3.0, v / mV)) : 1.0;
        upShSum += upSh;
        spSum += clWeak * vRel;
      }
      raw.upperShadow5[r] = upShSum / 5;
      raw.sellPressure5[r] = spSum / 5;

      openReach[r] = or20;
      sh20[r] = h20;
      sh60[r] = h60;

      mktRetSum += f.ret1;
      mktRetSq += f.ret1 * f.ret1;
      if (f.ret1 > 0) upCnt++;
      if (ind) {
        indSum20.set(ind, (indSum20.get(ind) || 0) + f.ret20);
        indSum5.set(ind, (indSum5.get(ind) || 0) + f.ret5);
        indCnt.set(ind, (indCnt.get(ind) || 0) + 1);
      }
    }

    const mRet = n > 0 ? mktRetSum / n : 0;
    const upRatio = n > 0 ? upCnt / n : 0.5;
    // V5-C: Market divergence (index/equal-weight holding flat/up while breadth collapses)
    day.isDivergent = (upRatio < 0.30 && mRet > -0.005) || (upRatio > 0.32 && upRatio < 0.45 && Math.sqrt(Math.max(0, mktRetSq / Math.max(1, n) - mRet * mRet)) > 0.032);

    // V5-A: Peer-relative excess returns
    for (let r = 0; r < n; r++) {
      const f = day.rows[r].f;
      const ind = indArr[r];
      const cnt = ind ? (indCnt.get(ind) || 0) : 0;
      raw.peerExcess5[r] = cnt >= 5 ? f.ret5 - indSum5.get(ind) / cnt : 0;
      raw.peerExcess20[r] = cnt >= 5 ? f.ret20 - indSum20.get(ind) / cnt : 0;
    }

    // Z-scores (strictly day-i cross section)
    const calcZ = (arr, out) => {
      let s = 0, s2 = 0;
      for (let r = 0; r < n; r++) { const v = arr[r]; s += v; s2 += v * v; }
      const mu = n > 0 ? s / n : 0;
      const sd = n > 1 ? Math.sqrt(Math.max(1e-12, (s2 - n * mu * mu) / (n - 1))) : 1;
      for (let r = 0; r < n; r++) out[r] = Math.max(-3, Math.min(3, (arr[r] - mu) / sd));
    };
    calcZ(volCV, zVolCV);
    for (const k of fKeys) {
      const out = new Float32Array(n);
      calcZ(raw[k], out);
      z[k] = out;
    }

    day.ta = { openReach, volCV, zVolCV, idealRev, sh20, sh60, vol20, raw, z };
  }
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

function printICTable(panel, fKeys) {
  console.log('=== STAGE 1: V5 FACTORS CROSS-SECTIONAL RANK IC / ICIR (step=5d) ===');
  for (const fk of fKeys) {
    const parts = [fk.padEnd(18)];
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
          xs.push(day.ta.raw[fk][r]);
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
  console.log('');
}

function makeRes(panel, hKey, weights, opts = {}) {
  const prof = HORIZON_PROFILES[hKey];
  const ranked = panel.map(day => {
    const ta = day.ta, out = [];
    for (let r = 0; r < day.rows.length; r++) {
      const row = day.rows[r], f = row.f;
      if (hKey === 'mid') {
        f.volCV20 = ta.volCV[r];
      }
      if (hKey === 'long') {
        f.vol20 = ta.vol20[r];
        f.swingHigh60 = ta.sh60[r];
        f.idealRevAmt20 = ta.idealRev[r];
        if (!f.ictPa) f.ictPa = { swingHigh20: ta.sh20[r], overheadBearFvg: null };
        else f.ictPa.swingHigh20 = ta.sh20[r];
      }
      if (opts.capPeerExcess20 !== undefined && ta.raw.peerExcess20[r] > opts.capPeerExcess20) continue;
      // Use production score (for mid override volCV if useZVolCV is set)
      const params = weights ? { weights } : {};
      if (hKey === 'mid' && opts.useZVolCV) params.useVolCV = false;
      const sc = scoreHorizonCandidate(f, hKey, day.regime, params);
      if (!sc.eligible) continue;
      let s = sc.score;
      if (hKey === 'short' && ta.openReach[r] >= 4) s += 0.10;
      if (hKey === 'mid' && opts.useZVolCV) s -= 0.20 * ta.zVolCV[r];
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

function sim(panel, resOrArr, prof, bps, { useDd = false, useDivThrottle = false, startIdx = 0 } = {}) {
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
      if (useDivThrottle && day.isDivergent) sc *= 0.6;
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
  return { rets, dates: curve.map(c => c.date), tr, amb };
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

function fmt(label, f10, y10, y20, w10, w20) {
  return `${label.padEnd(23)} | F10=${f10.ret.toFixed(1).padStart(5)}%(D${f10.dd.toFixed(0)}/S${f10.sh.toFixed(2)}) | 2Y10=${y10.ret.toFixed(1).padStart(5)}%(S${y10.sh.toFixed(2)}) | 2Y20=${y20.ret.toFixed(1).padStart(5)}%(S${y20.sh.toFixed(2)}) | W10=${w10.ret.toFixed(1).padStart(5)}%(D${w10.dd.toFixed(0)}/S${w10.sh.toFixed(2)}) | W20=${w20.ret.toFixed(1).padStart(5)}%(D${w20.dd.toFixed(0)}/S${w20.sh.toFixed(2)})`;
}

function main() {
  const t0 = Date.now();
  const indMap = loadIndustryMap();
  const { stocks, dates } = loadMarket();
  const full = precomputeDailyPanel(stocks, dates, '2024-10-08', '2026-12-30').filter(d => d.rows.length >= 1000);
  const y2 = full.filter(d => d.date >= '2024-12-30'), off2 = full.length - y2.length;
  augmentV5Factors(full, indMap);
  console.log(`Panels: FULL=${full.length}d, 2Y=${y2.length}d, divDays=${full.filter(d => d.isDivergent).length}, prep=${((Date.now() - t0) / 1000).toFixed(1)}s\n`);

  printICTable(full, ['peerExcess5', 'peerExcess20', 'upperShadow5', 'sellPressure5']);

  const wp = {
    short: [{ liq: 0.55, ret5: 1.8, ret20: 0.7, intRet: 1.2, coOc3: 0.8 }, { liq: 0.50, ret5: 2.2, ret20: 0.7, intRet: 1.2, coOc3: 0.8 }, { liq: 0.65, ret5: 1.8, ret20: 0.6, intRet: 1.0, coOc3: 0.8 }],
    mid: [{ liq: 0.55, ret5: 1.2, ret20: 0.9, ret60: 0.4 }, { liq: 0.60, ret5: 1.4, ret20: 0.8, ret60: 0.3 }, { liq: 0.50, ret5: 1.0, ret20: 1.1, ret60: 0.5 }],
    long: [{ liq: 0.65, vol20: 10.0, ret20: 0.8, ret60: -0.3 }, { liq: 0.60, vol20: 12.0, ret20: 0.7, ret60: -0.2 }, { liq: 0.70, vol20: 8.0, ret20: 0.9, ret60: -0.4 }]
  };

  for (const [title, hKey, trD, stD] of [
    ['STAGE 2A: SHORT (T+5, prod S0)', 'short', 120, 40],
    ['STAGE 2B: MID (T+15, prod M0+volCV20)', 'mid', 120, 60],
    ['STAGE 2C: LONG (T+60, prod L3b+idealRev)', 'long', 120, 60]
  ]) {
    console.log(`=== ${title} ===`);
    const prof = HORIZON_PROFILES[hKey];
    const vars = [
      { name: 'BASE_prod', sel: {}, sim: {} },
      { name: '+peerEx5_pen(-0.2)', sel: { adjFn: (t, r) => -0.2 * t.z.peerExcess5[r] }, sim: {} },
      { name: '+peerEx20_cap15%', sel: { capPeerExcess20: 0.15 }, sim: {} },
      { name: '+upperShadow5(-4)', sel: { adjFn: (t, r) => -4.0 * t.raw.upperShadow5[r] }, sim: {} },
      { name: '+sellPressure5(-0.3)', sel: { adjFn: (t, r) => -0.3 * t.raw.sellPressure5[r] }, sim: {} },
      { name: '+divThrottle(0.6x)', sel: {}, sim: { useDivThrottle: true } },
      { name: '+DD_Cool', sel: { useCooldown: true }, sim: { useDd: true } },
      ...(hKey === 'mid' ? [{ name: '+Z_volCV20(batch)', sel: { useZVolCV: true }, sim: {} }, { name: '+Z_volCV20+DD_Cool', sel: { useZVolCV: true, useCooldown: true }, sim: { useDd: true } }] : [])
    ];
    for (const v of vars) {
      const rs = makeRes(full, hKey, wp[hKey][0], v.sel);
      const f = sim(full, rs, prof, 10, v.sim);
      const y1 = sim(y2, (_d, s, h, cd, li) => rs(_d, s, h, cd, off2 + li), prof, 10, v.sim);
      const y2m = sim(y2, (_d, s, h, cd, li) => rs(_d, s, h, cd, off2 + li), prof, 20, v.sim);
      const w1 = wfo(full, hKey, wp[hKey], v.sel, v.sim, 10, trD, stD);
      const w2 = wfo(full, hKey, wp[hKey], v.sel, v.sim, 20, trD, stD);
      console.log(fmt(v.name, stats(f.rets, f.tr), stats(y1.rets, y1.tr), stats(y2m.rets, y2m.tr), stats(w1.rets, w1.tr), stats(w2.rets, w2.tr)));
    }
    console.log('');
  }

  console.log('=== STAGE 3: UNIFIED 30/35/35 PORTFOLIO COMPARISON ===');
  const ports = [
    { name: 'NewAlpha_RAW (no DD)', mSel: {}, dd: false, div: false },
    { name: 'NewAlpha_RAW + DDOnly', mSel: { useCooldown: true }, dd: true, div: false },
    { name: 'NewAlpha_RAW + DD + Div', mSel: { useCooldown: true }, dd: true, div: true },
    { name: 'NewAlpha_ZvolCV (no DD)', mSel: { useZVolCV: true }, dd: false, div: false },
    { name: 'NewAlpha_ZvolCV + DDOnly', mSel: { useZVolCV: true, useCooldown: true }, dd: true, div: false }
  ];
  for (const [lbl, isY2, bps, isWfo] of [['FULL10', false, 10, false], ['2Y10', true, 10, false], ['2Y20', true, 20, false], ['WFO10', false, 10, true], ['WFO20', false, 20, true]]) {
    console.log(`--- ${lbl} ---`);
    for (const p of ports) {
      const sOpt = { useCooldown: p.dd }, lOpt = { useCooldown: p.dd };
      const simO = { useDd: p.dd, useDivThrottle: p.div };
      let s, m, l;
      if (isWfo) {
        s = wfo(full, 'short', wp.short, sOpt, simO, bps, 120, 40);
        m = wfo(full, 'mid', wp.mid, p.mSel, simO, bps, 120, 60);
        l = wfo(full, 'long', wp.long, lOpt, simO, bps, 120, 60);
      } else {
        const pn = isY2 ? y2 : full, o = isY2 ? off2 : 0;
        const rs = makeRes(full, 'short', wp.short[0], sOpt);
        const rm = makeRes(full, 'mid', wp.mid[0], p.mSel);
        const rl = makeRes(full, 'long', wp.long[0], lOpt);
        s = sim(pn, (_d, sl, h, cd, li) => rs(_d, sl, h, cd, o + li), HORIZON_PROFILES.short, bps, simO);
        m = sim(pn, (_d, sl, h, cd, li) => rm(_d, sl, h, cd, o + li), HORIZON_PROFILES.mid, bps, simO);
        l = sim(pn, (_d, sl, h, cd, li) => rl(_d, sl, h, cd, o + li), HORIZON_PROFILES.long, bps, simO);
      }
      const rets = s.rets.map((r, i) => 0.30 * r + 0.35 * m.rets[i] + 0.35 * l.rets[i]);
      const st = stats(rets, [...s.tr, ...m.tr, ...l.tr]);
      console.log(`  ${p.name.padEnd(25)} | Ret=${st.ret.toFixed(1).padStart(6)}% | Ex2=${st.ex2.toFixed(1).padStart(5)}% | Win=${st.win.toFixed(1)}% (N=${st.n}) | DD=${st.dd.toFixed(1)}% | Sh=${st.sh.toFixed(2)} | Ex1=¥${Math.round(st.ex1)}`);
    }
  }
  console.log(`\nElapsed: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

if (require.main === module) main();
module.exports={sim};
