#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const QFQ_DIR = path.join(ROOT, 'data', 'research-qfq-2y');
const FF_DIR = path.join(ROOT, 'data', 'fund-flow-history');
const NEWS_DIR = path.join(ROOT, 'cache');

function loadQfq() {
  const meta = JSON.parse(fs.readFileSync(path.join(QFQ_DIR, 'meta.json'), 'utf8'));
  const stocks = new Map();
  const dateSet = new Set();
  for (const f of fs.readdirSync(QFQ_DIR)) {
    if (!/^\d{2}\.json$/.test(f)) continue;
    const obj = JSON.parse(fs.readFileSync(path.join(QFQ_DIR, f), 'utf8'));
    for (const [code, bars] of Object.entries(obj)) {
      const m = meta[code] || {};
      if (m.board === 'bse' || /^(92|8|4)/.test(code)) continue;
      if (/ST|退/i.test(m.name || '')) continue;
      if (!Array.isArray(bars) || bars.length < 60) continue;
      const dateIdx = new Map();
      for (let i = 0; i < bars.length; i++) {
        dateIdx.set(bars[i][0], i);
        dateSet.add(bars[i][0]);
      }
      stocks.set(code, { code, board: m.board || 'main', name: m.name || '', bars, dateIdx });
    }
  }
  const dates = [...dateSet].sort();
  return { stocks, dates };
}

function spearman(xs, ys) {
  const n = xs.length;
  if (n < 15) return null;
  const rank = arr => {
    const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => arr[a] - arr[b]);
    const r = new Float64Array(n);
    for (let i = 0; i < n;) {
      let j = i + 1;
      while (j < n && arr[idx[j]] === arr[idx[i]]) j++;
      const avg = (i + j - 1) / 2;
      for (let k = i; k < j; k++) r[idx[k]] = avg;
      i = j;
    }
    return r;
  };
  const rx = rank(xs), ry = rank(ys);
  let mx = 0, my = 0;
  for (let i = 0; i < n; i++) { mx += rx[i]; my += ry[i]; }
  mx /= n; my /= n;
  let num = 0, dx2 = 0, dy2 = 0;
  for (let i = 0; i < n; i++) {
    const dx = rx[i] - mx, dy = ry[i] - my;
    num += dx * dy; dx2 += dx * dx; dy2 += dy * dy;
  }
  const den = Math.sqrt(dx2 * dy2);
  return den > 0 ? num / den : null;
}

function mean(a) { return a.length ? a.reduce((s, x) => s + x, 0) / a.length : null; }
function std(a) {
  if (a.length < 2) return null;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
}
function fmt(v, d = 4) { return v === null || !Number.isFinite(v) ? '--' : v.toFixed(d); }

function limitPctOf(board) {
  return board === 'star' || board === 'chinext' ? 0.20 : 0.10;
}

function analyzeFundFlow(stocks) {
  console.log('\n=== 1. REAL FUND FLOW ALIGNMENT (data/fund-flow-history) ===');
  const byDate = new Map(); // date -> [{code, pct, pct3, pct5, pos3, amt, clv, clv3, vr, intRet, onRet, ret1, fwdO1C2, fwdO1O2, fwdO1C3, fwdO1C5}]
  const providers = ['yyqyx-public-page', 'eastmoney-push2his', 'eastmoney-webguest'];
  const loaded = new Map(); // code -> Map(date -> pct)
  const loadedAmt = new Map();
  let totalRecs = 0;
  for (const prov of providers) {
    const pDir = path.join(FF_DIR, prov);
    if (!fs.existsSync(pDir)) continue;
    for (const code of fs.readdirSync(pDir)) {
      if (!stocks.has(code)) continue;
      if (loaded.has(code)) continue;
      const fp = path.join(pDir, code, '2026.json');
      if (!fs.existsSync(fp)) continue;
      try {
        const j = JSON.parse(fs.readFileSync(fp, 'utf8'));
        const recs = (j.records || []).filter(r => r && r.tradeDate && Number.isFinite(Number(r.mainNetPct)));
        if (recs.length < 3) continue;
        const m = new Map(), ma = new Map();
        for (const r of recs) {
          m.set(r.tradeDate, Number(r.mainNetPct));
          if (Number.isFinite(Number(r.mainNetAmount))) ma.set(r.tradeDate, Number(r.mainNetAmount));
        }
        loaded.set(code, m);
        loadedAmt.set(code, ma);
        totalRecs += m.size;
      } catch {}
    }
  }
  console.log(`Loaded real fund-flow for ${loaded.size} stocks, ${totalRecs} stock-days`);

  for (const [code, ffMap] of loaded.entries()) {
    const st = stocks.get(code);
    const bars = st.bars;
    const lim = limitPctOf(st.board);
    for (const [d, pct] of ffMap.entries()) {
      const i = st.dateIdx.get(d);
      if (i === undefined || i < 21 || i + 2 >= bars.length) continue;
      const b = bars[i], bp = bars[i - 1], b1 = bars[i + 1], b2 = bars[i + 2];
      if (!(b[5] > 0 && b1[5] > 0)) continue;
      // Reject one-word limit up open
      if (b1[1] >= b[2] * (1 + lim - 0.005)) continue;
      const rng = b[3] - b[4];
      const clv = rng > 0 ? (2 * b[2] - b[3] - b[4]) / rng : 0;
      const intRet = (b[2] / b[1] - 1) * 100;
      const onRet = (b[1] / bp[2] - 1) * 100;
      const ret1 = (b[2] / bp[2] - 1) * 100;
      let v20 = 0;
      for (let k = i - 20; k < i; k++) v20 += bars[k][5];
      v20 /= 20;
      const vr = v20 > 0 ? b[5] / v20 : 1;
      const ff1 = ffMap.get(bars[i - 1][0]);
      const ff2 = ffMap.get(bars[i - 2][0]);
      const pct3 = ff1 !== undefined && ff2 !== undefined ? (pct + ff1 + ff2) / 3 : null;
      const pos3 = ff1 !== undefined && ff2 !== undefined ? (pct > 0 ? 1 : 0) + (ff1 > 0 ? 1 : 0) + (ff2 > 0 ? 1 : 0) : null;
      const rng1 = bp[3] - bp[4], rng2 = bars[i - 2][3] - bars[i - 2][4];
      const clv1 = rng1 > 0 ? (2 * bp[2] - bp[3] - bp[4]) / rng1 : 0;
      const clv2 = rng2 > 0 ? (2 * bars[i - 2][2] - bars[i - 2][3] - bars[i - 2][4]) / rng2 : 0;
      const clv3 = (clv + clv1 + clv2) / 3;
      const fwdO1C2 = (b2[2] / b1[1] - 1) * 100;
      const fwdO1O2 = (b2[1] / b1[1] - 1) * 100;
      const fwdO1C3 = i + 3 < bars.length ? (bars[i + 3][2] / b1[1] - 1) * 100 : null;
      const fwdO1C5 = i + 5 < bars.length ? (bars[i + 5][2] / b1[1] - 1) * 100 : null;
      if (!byDate.has(d)) byDate.set(d, []);
      byDate.get(d).push({ pct, pct3, pos3, clv, clv3, vr, intRet, onRet, ret1, fwdO1C2, fwdO1O2, fwdO1C3, fwdO1C5 });
    }
  }

  const dates = [...byDate.keys()].sort();
  console.log(`Aligned dates: ${dates.length} (${dates[0]} .. ${dates.at(-1)})`);
  const metrics = [
    ['pct vs clv (proxy)', r => r.pct, r => r.clv],
    ['pct vs intRet (proxy)', r => r.pct, r => r.intRet],
    ['pct vs ret1 (proxy)', r => r.pct, r => r.ret1],
    ['pct vs onRet (proxy)', r => r.pct, r => r.onRet],
    ['pct3 vs clv3 (proxy)', r => r.pct3, r => r.clv3],
    ['pct vs fwd O1->C2', r => r.pct, r => r.fwdO1C2],
    ['pct vs fwd O1->O2', r => r.pct, r => r.fwdO1O2],
    ['pct vs fwd O1->C3', r => r.pct, r => r.fwdO1C3],
    ['pct vs fwd O1->C5', r => r.pct, r => r.fwdO1C5],
    ['pct3 vs fwd O1->C2', r => r.pct3, r => r.fwdO1C2],
    ['pct3 vs fwd O1->C3', r => r.pct3, r => r.fwdO1C3],
    ['pct3 vs fwd O1->C5', r => r.pct3, r => r.fwdO1C5],
    ['pos3 vs fwd O1->C2', r => r.pos3, r => r.fwdO1C2],
    ['clv vs fwd O1->C2', r => r.clv, r => r.fwdO1C2],
    ['clv3 vs fwd O1->C2', r => r.clv3, r => r.fwdO1C2]
  ];
  for (const [label, fx, fy] of metrics) {
    const ics = [];
    for (const d of dates) {
      const rows = byDate.get(d).filter(r => fx(r) !== null && fy(r) !== null);
      const ic = spearman(rows.map(fx), rows.map(fy));
      if (ic !== null) ics.push(ic);
    }
    const m = mean(ics), s = std(ics);
    console.log(`  ${label.padEnd(26)} | n=${String(ics.length).padStart(2)} | IC=${fmt(m)} | ICIR=${fmt(s ? m / s : null, 2)} | win=${ics.length ? ((ics.filter(x => x > 0).length / ics.length) * 100).toFixed(0) : '--'}%`);
  }
}

function analyzeNews(stocks) {
  console.log('\n=== 2. REAL NEWS / EVENT EXPECTATION GAP (cache/news-event-lifecycle) ===');
  const files = fs.readdirSync(NEWS_DIR).filter(f => f.startsWith('news-event-lifecycle-stock_') && f.endsWith('.json') && !f.endsWith('.bak'));
  const buckets = { '<-2%': [], '-2..0%': [], '0..+3%': [], '+3..+6%': [], '>+6%': [] };
  const negBuckets = { '<-2%': [], '-2..0%': [], '0..+3%': [], '>+3%': [] };
  let matched = 0, posCnt = 0, negCnt = 0;
  for (const f of files) {
    const code = f.slice('news-event-lifecycle-stock_'.length, -5);
    const st = stocks.get(code);
    if (!st) continue;
    let rows;
    try { rows = JSON.parse(fs.readFileSync(path.join(NEWS_DIR, f), 'utf8')).data || []; } catch { continue; }
    for (const ev of rows) {
      const d = String(ev.dataDate || ev.publishedAt || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
      // Map to exact or next trading day
      let i = st.dateIdx.get(d);
      if (i === undefined) continue;
      if (i < 5 || i + 2 >= st.bars.length) continue;
      const b = st.bars[i], bp = st.bars[i - 1], b1 = st.bars[i + 1], b2 = st.bars[i + 2];
      if (!(b[5] > 0 && b1[5] > 0)) continue;
      const lim = limitPctOf(st.board);
      if (b1[1] >= b[2] * (1 + lim - 0.005)) continue;
      const dayRet = (b[2] / bp[2] - 1) * 100;
      const fwd = (b2[2] / b1[1] - 1) * 100;
      const sent = ev.sentiment || '';
      matched++;
      if (sent === '偏积极') {
        posCnt++;
        const k = dayRet < -2 ? '<-2%' : dayRet < 0 ? '-2..0%' : dayRet < 3 ? '0..+3%' : dayRet < 6 ? '+3..+6%' : '>+6%';
        buckets[k].push(fwd);
      } else if (sent === '偏谨慎') {
        negCnt++;
        const k = dayRet < -2 ? '<-2%' : dayRet < 0 ? '-2..0%' : dayRet < 3 ? '0..+3%' : '>+3%';
        negBuckets[k].push(fwd);
      }
    }
  }
  console.log(`Matched events: ${matched} (positive=${posCnt}, cautious=${negCnt})`);
  console.log('  Positive news by day-t gain -> fwd O1->C2 (gross %):');
  for (const [k, arr] of Object.entries(buckets)) {
    console.log(`    ${k.padEnd(8)} | n=${String(arr.length).padStart(4)} | mean=${fmt(mean(arr), 3)}% | win=${arr.length ? ((arr.filter(x => x > 0).length / arr.length) * 100).toFixed(1) : '--'}%`);
  }
  console.log('  Cautious news by day-t gain -> fwd O1->C2 (gross %):');
  for (const [k, arr] of Object.entries(negBuckets)) {
    console.log(`    ${k.padEnd(8)} | n=${String(arr.length).padStart(4)} | mean=${fmt(mean(arr), 3)}% | win=${arr.length ? ((arr.filter(x => x > 0).length / arr.length) * 100).toFixed(1) : '--'}%`);
  }
}

function analyze2YFactors(stocks, dates) {
  console.log('\n=== 3. FULL 2-YEAR CROSS-SECTIONAL FACTOR IC SCAN (open[t+1] -> close[t+2] gross) ===');
  const testDates = dates.filter(d => d >= '2024-12-30' && d <= '2026-12-25');
  // Sample every 2nd trading day for speed (~240 cross-sections across 2 full years)
  const sampleDates = testDates.filter((_, idx) => idx % 2 === 0);
  console.log(`Cross-sections: ${sampleDates.length} (${sampleDates[0]} .. ${sampleDates.at(-1)})`);

  const factorNames = [
    'ret1', 'ret3', 'ret5', 'ret10', 'ret20', 'ret60',
    'onRet', 'intRet', 'clv', 'clv3', 'clv5', 'lowerShadow', 'upperShadow',
    'volRatio1_20', 'volRatio5_20', 'distMa5', 'distMa20', 'drawdown20',
    'vwAccum5', 'amihud10', 'eventUnderReact', 'pullbackAbsorb', 'coMinusOc3', 'negRetStreak'
  ];
  const dailyIC = Object.fromEntries(factorNames.map(n => [n, []]));
  const dailyIC_C1 = Object.fromEntries(factorNames.map(n => [n, []]));
  const dailyIC_O2 = Object.fromEntries(factorNames.map(n => [n, []]));
  const regimeIC = {}; // regime -> factor -> []

  // Precompute cross-sectional breadth for regime bucketing
  for (const d of sampleDates) {
    let up = 0, tot = 0, lu = 0, ld = 0;
    const cols = Object.fromEntries(factorNames.map(n => [n, []]));
    const fwdO1C2 = [], fwdO1C3 = [], fwdO1O2 = [];

    for (const st of stocks.values()) {
      const i = st.dateIdx.get(d);
      if (i === undefined || i < 61 || i + 2 >= st.bars.length) continue;
      const b = st.bars[i], bp = st.bars[i - 1], b1 = st.bars[i + 1], b2 = st.bars[i + 2];
      if (!(b[5] > 0 && bp[5] > 0 && b1[5] > 0)) continue;
      const amt = b[2] * b[5] * 100;
      if (b[2] < 2.0 || amt < 3e7) continue; // liquid universe >= 30M CNY, >= 2 CNY
      const lim = limitPctOf(st.board);
      const r1 = b[2] / bp[2] - 1;
      tot++;
      if (r1 > 0) up++;
      if (r1 >= lim - 0.005) lu++;
      if (r1 <= -lim + 0.005) ld++;
      // Tradability on t+1 open (not one-word limit up, not sealed)
      if (b1[1] >= b[2] * (1 + lim - 0.005)) continue;
      if (b1[3] === b1[4] && b1[1] <= b[2] * (1 - lim + 0.005)) continue;

      const bars = st.bars;
      const r3 = b[2] / bars[i - 3][2] - 1;
      const r5 = b[2] / bars[i - 5][2] - 1;
      const r10 = b[2] / bars[i - 10][2] - 1;
      const r20 = b[2] / bars[i - 20][2] - 1;
      const r60 = b[2] / bars[i - 60][2] - 1;
      const onRet = b[1] / bp[2] - 1;
      const intRet = b[2] / b[1] - 1;
      const rng = b[3] - b[4];
      const clv = rng > 0 ? (2 * b[2] - b[3] - b[4]) / rng : 0;
      const lowerShadow = rng > 0 ? (Math.min(b[1], b[2]) - b[4]) / rng : 0;
      const upperShadow = rng > 0 ? (b[3] - Math.max(b[1], b[2])) / rng : 0;
      let s5 = 0, s20 = 0, v20 = 0, v5 = 0, h20 = 0, clvSum3 = 0, clvSum5 = 0, vwSum5 = 0, vwDen5 = 0, amiSum = 0, coOc3 = 0;
      for (let k = i - 19; k <= i; k++) {
        const bk = bars[k];
        s20 += bk[2];
        if (bk[3] > h20) h20 = bk[3];
        if (k < i) v20 += bk[5];
        if (k >= i - 4) { s5 += bk[2]; v5 += bk[5]; }
        if (k >= i - 9) {
          const rk = Math.abs(bk[2] / bars[k - 1][2] - 1);
          const am = bk[2] * bk[5] * 100;
          if (am > 0) amiSum += rk / am;
        }
        if (k >= i - 4) {
          const rk = bk[3] - bk[4];
          const ck = rk > 0 ? (2 * bk[2] - bk[3] - bk[4]) / rk : 0;
          clvSum5 += ck;
          vwSum5 += ck * bk[5];
          vwDen5 += bk[5];
          if (k >= i - 2) {
            clvSum3 += ck;
            coOc3 += (bk[1] / bars[k - 1][2] - 1) - (bk[2] / bk[1] - 1);
          }
        }
      }
      const ma5 = s5 / 5, ma20 = s20 / 20, avgV20 = v20 / 19, avgV5 = v5 / 5;
      const vr1 = avgV20 > 0 ? b[5] / avgV20 : 1;
      const vr5 = avgV20 > 0 ? avgV5 / avgV20 : 1;
      const distMa5 = b[2] / ma5 - 1;
      const distMa20 = b[2] / ma20 - 1;
      const dd20 = h20 > 0 ? b[2] / h20 - 1 : 0;
      const vwAccum5 = vwDen5 > 0 ? vwSum5 / vwDen5 : 0;
      const amihud10 = amiSum / 10;
      // Event under-reaction: abnormal volume surge from controlled move with upper close
      const eventUnderReact = Math.min(4, vr1) * Math.max(0, 1 - Math.abs(r1 - 0.025) / 0.06) * (0.5 + 0.5 * clv);
      // Pullback absorption: mild negative ret5, shrinking vol, lower shadow / close strength
      const pullbackAbsorb = (r5 < 0 ? Math.min(0.12, -r5) : 0) * Math.max(0, 1.3 - vr5) * (lowerShadow + 0.5 * (clv + 1));
      let negStreak = 0;
      for (let k = i; k >= i - 5; k--) {
        if (bars[k][2] < bars[k - 1][2]) negStreak++;
        else break;
      }

      cols.ret1.push(r1); cols.ret3.push(r3); cols.ret5.push(r5); cols.ret10.push(r10); cols.ret20.push(r20); cols.ret60.push(r60);
      cols.onRet.push(onRet); cols.intRet.push(intRet); cols.clv.push(clv); cols.clv3.push(clvSum3 / 3); cols.clv5.push(clvSum5 / 5);
      cols.lowerShadow.push(lowerShadow); cols.upperShadow.push(upperShadow);
      cols.volRatio1_20.push(vr1); cols.volRatio5_20.push(vr5);
      cols.distMa5.push(distMa5); cols.distMa20.push(distMa20); cols.drawdown20.push(dd20);
      cols.vwAccum5.push(vwAccum5); cols.amihud10.push(amihud10);
      cols.eventUnderReact.push(eventUnderReact); cols.pullbackAbsorb.push(pullbackAbsorb);
      cols.coMinusOc3.push(coOc3 / 3); cols.negRetStreak.push(negStreak);

      fwdO1C2.push(b2[2] / b1[1] - 1);
      fwdO1O2.push(b2[1] / b1[1] - 1);
      fwdO1C3.push(i + 3 < bars.length ? bars[i + 3][2] / b1[1] - 1 : b2[2] / b1[1] - 1);
    }

    const upRatio = tot > 0 ? up / tot : 0.5;
    const reg = upRatio < 0.30 ? 'panic(<30%)' : upRatio < 0.45 ? 'weak(30-45%)' : upRatio < 0.60 ? 'neutral(45-60%)' : upRatio < 0.75 ? 'strong(60-75%)' : 'climax(>75%)';
    if (!regimeIC[reg]) regimeIC[reg] = Object.fromEntries(factorNames.map(n => [n, []]));

    for (const fn of factorNames) {
      const ic2 = spearman(cols[fn], fwdO1C2);
      const icO2 = spearman(cols[fn], fwdO1O2);
      const ic3 = spearman(cols[fn], fwdO1C3);
      if (ic2 !== null) { dailyIC[fn].push(ic2); regimeIC[reg][fn].push(ic2); }
      if (icO2 !== null) dailyIC_O2[fn].push(icO2);
      if (ic3 !== null) dailyIC_C1[fn].push(ic3);
    }
  }

  console.log('Factor             | IC(O1->O2) | IC(O1->C2) | ICIR(C2) | Win%(C2) | IC(O1->C3)');
  const ranked = factorNames.map(fn => {
    const a = dailyIC[fn], m = mean(a), s = std(a);
    return { fn, m, s, icir: s ? m / s : 0, o2: mean(dailyIC_O2[fn]), c3: mean(dailyIC_C1[fn]), win: (a.filter(x => x > 0).length / a.length) * 100 };
  }).sort((a, b) => Math.abs(b.icir) - Math.abs(a.icir));
  for (const r of ranked) {
    console.log(`${r.fn.padEnd(18)} | ${fmt(r.o2).padStart(10)} | ${fmt(r.m).padStart(10)} | ${fmt(r.icir, 2).padStart(8)} | ${r.win.toFixed(1).padStart(7)}% | ${fmt(r.c3).padStart(10)}`);
  }

  console.log('\nTop 8 factors by Regime (IC O1->C2):');
  const topF = ['ret1', 'ret5', 'ret20', 'onRet', 'intRet', 'clv', 'volRatio1_20', 'vwAccum5', 'amihud10', 'pullbackAbsorb'];
  for (const [reg, mp] of Object.entries(regimeIC)) {
    const nDays = mp.ret1.length;
    const row = topF.map(fn => `${fn}:${fmt(mean(mp[fn]), 3)}`).join(' ');
    console.log(`  ${reg.padEnd(16)} (n=${String(nDays).padStart(3)}): ${row}`);
  }
}

const t0 = Date.now();
const { stocks, dates } = loadQfq();
console.log(`Loaded ${stocks.size} non-BSE non-ST stocks across ${dates.length} dates (${dates[0]} .. ${dates.at(-1)}) in ${((Date.now() - t0) / 1000).toFixed(2)}s`);
analyzeFundFlow(stocks);
analyzeNews(stocks);
analyze2YFactors(stocks, dates);
