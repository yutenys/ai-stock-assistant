#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');

const ROOT = path.resolve(__dirname, '..');
const HISTORY_DIR = path.join(ROOT, 'data', 'market-history');
const OUT_DIR = path.join(ROOT, 'data', 'research-qfq-2y');
const asOf = process.argv.find(s=>s.startsWith('--as-of='))?.slice(8);
const CONCURRENCY = asOf ? 5 : 28;
const BAR_COUNT = 600;
const agent = new https.Agent({ keepAlive: true, maxSockets: 36, keepAliveMsecs: 15000 });

function marketPrefix(code) {
  if (/^(60|68|90|51|56|58)/.test(code)) return 'sh';
  if (/^(92|8|4)/.test(code)) return 'bj';
  return 'sz';
}

function boardOf(code) {
  if (/^68[89]/.test(code)) return 'star';
  if (/^30\d/.test(code)) return 'chinext';
  if (/^(92|8|4)/.test(code)) return 'bse';
  return 'main';
}

function emSecid(code) {
  return `${marketPrefix(code) === 'sh' ? '1' : '0'}.${code}`;
}

function httpGetText(url, headers = {}, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { agent, headers: { 'User-Agent': 'Mozilla/5.0', ...headers } }, res => {
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        const err = new Error(`HTTP ${res.statusCode}`);
        err.statusCode = res.statusCode;
        return reject(err);
      }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      res.on('error', reject);
    });
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error('timeout'));
    });
    req.on('error', reject);
  });
}

function parseRows(rawRows) {
  const byDate = new Map();
  for (const row of (rawRows || [])) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const d = String(row[0] || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    const o = Number(row[1]), c = Number(row[2]), h = Number(row[3]), l = Number(row[4]), v = Number(row[5]);
    if (!(o > 0 && c > 0 && h > 0 && l > 0 && Number.isFinite(v) && v >= 0)) continue;
    byDate.set(d, [d, o, c, h, l, v]);
  }
  return [...byDate.values()].sort((a, b) => a[0].localeCompare(b[0]));
}

async function fetchOneTencent(code) {
  const sym = `${marketPrefix(code)}${code}`;
  const url = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${sym},day,,,${BAR_COUNT},qfq`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const txt = await httpGetText(url, { Referer: 'https://gu.qq.com/' }, 9000);
      const json = JSON.parse(txt);
      const data = json?.data?.[sym] || {};
      const rows = parseRows(data.qfqday || data.day || []);
      const name = String(data?.qt?.[sym]?.[1] || '').trim();
      if (rows.length >= 20) return { code, board: boardOf(code), name, source: data.qfqday ? 'tencent-qfq' : 'tencent-day', bars: rows };
      return null;
    } catch (err) {
      if (attempt < 2) await new Promise(r => setTimeout(r, 250 * (attempt + 1)));
    }
  }
  return null;
}

async function fetchOneEastmoney(code) {
  const url = `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${emSecid(code)}&fields1=f1,f2,f3&fields2=f51,f52,f53,f54,f55,f56&klt=101&fqt=1&lmt=${BAR_COUNT}&end=20500101`;
  try {
    const txt = await httpGetText(url, { Referer: 'https://quote.eastmoney.com/' }, 9000);
    const json = JSON.parse(txt);
    const klines = json?.data?.klines || [];
    const raw = klines.map(line => String(line).split(','));
    const rows = parseRows(raw);
    const name = String(json?.data?.name || '').trim();
    if (rows.length >= 20) return { code, board: boardOf(code), name, source: 'em-qfq', bars: rows };
  } catch {}
  return null;
}

function listAllCodes() {
  const codes = new Set();
  if (!fs.existsSync(HISTORY_DIR)) throw new Error(`Missing ${HISTORY_DIR}`);
  for (const sub of fs.readdirSync(HISTORY_DIR)) {
    const p = path.join(HISTORY_DIR, sub);
    if (!fs.statSync(p).isDirectory()) continue;
    for (const f of fs.readdirSync(p)) {
      const m = /^(\d{6})\.json$/.exec(f);
      if (m) codes.add(m[1]);
    }
  }
  return [...codes].sort();
}

async function main() {
  const t0 = Date.now();
  const force = process.argv.includes('--force');
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const codes = listAllCodes();
  console.log(`Enumerated ${codes.length} codes from data/market-history`);

  // Skip BSE codes if requested? No, include all for full-market breadth & diagnostics!
  const byPrefix = new Map();
  const meta = {};
  let existingCount = 0;
  if (!force) {
    for (const f of fs.readdirSync(OUT_DIR)) {
      if (!/^\d{2}\.json$/.test(f)) continue;
      try {
        const obj = JSON.parse(fs.readFileSync(path.join(OUT_DIR, f), 'utf8'));
        byPrefix.set(f.slice(0, 2), obj);
        existingCount += Object.keys(obj).length;
      } catch {}
    }
    const metaPath = path.join(OUT_DIR, 'meta.json');
    if (fs.existsSync(metaPath)) {
      try { Object.assign(meta, JSON.parse(fs.readFileSync(metaPath, 'utf8'))); } catch {}
    }
  }

  const todo = force ? codes : codes.filter(c => {
    const bucket = byPrefix.get(c.slice(0, 2));
    return !bucket || !bucket[c] || bucket[c].length < 20 || (asOf && bucket[c].at(-1)[0]<asOf);
  });
  console.log(`Existing valid: ${existingCount}, to fetch: ${todo.length}`);

  let done = 0, ok = 0, emFallback = 0, fail = 0;
  let cursor = 0;
  const dirtyPrefixes = new Set();

  async function worker() {
    while (cursor < todo.length) {
      const idx = cursor++;
      const code = todo[idx];
      let res = await fetchOneTencent(code);
      if (!res && !/^(92|8|4)/.test(code)) {
        res = await fetchOneEastmoney(code);
        if (res) emFallback++;
      }
      if (res && (!asOf || res.bars.at(-1)?.[0]===asOf)) {
        const pfx = code.slice(0, 2);
        if (!byPrefix.has(pfx)) byPrefix.set(pfx, {});
        byPrefix.get(pfx)[code] = res.bars;
        meta[code] = { board: res.board, name: res.name, source: res.source };
        dirtyPrefixes.add(pfx);
        ok++;
      } else {
        fail++;
      }
      done++;
      if (done % 500 === 0 || done === todo.length) {
        const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
        console.log(`Progress ${done}/${todo.length} | ok=${ok} (em=${emFallback}) fail=${fail} | ${elapsed}s`);
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

  let totalSaved = 0, totalBars = 0, minDate = '9999-99-99', maxDate = '0000-00-00';
  let full2yCount = 0;
  for (const [pfx, obj] of byPrefix.entries()) {
    const outPath = path.join(OUT_DIR, `${pfx}.json`);
    if (dirtyPrefixes.has(pfx) || !fs.existsSync(outPath)) {
      const tmp=outPath+'.'+process.pid+'.tmp';
      fs.writeFileSync(tmp, JSON.stringify(obj), 'utf8');
      fs.renameSync(tmp,outPath);
    }
    for (const bars of Object.values(obj)) {
      totalSaved++;
      totalBars += bars.length;
      if (bars.length >= 480) full2yCount++;
      if (bars[0]?.[0] && bars[0][0] < minDate) minDate = bars[0][0];
      if (bars.at(-1)?.[0] && bars.at(-1)[0] > maxDate) maxDate = bars.at(-1)[0];
    }
  }
  fs.writeFileSync(path.join(OUT_DIR, 'meta.json'), JSON.stringify(meta), 'utf8');
  const manifest = {
    createdAt: new Date().toISOString(),
    elapsedSec: Number(((Date.now() - t0) / 1000).toFixed(1)),
    totalCodes: codes.length,
    savedStocks: totalSaved,
    full2yStocks: full2yCount,
    totalBars,
    minDate,
    maxDate,
    failedCount: fail,
    emFallbackCount: emFallback,
    barSchema: ['date', 'open', 'close', 'high', 'low', 'volume_lots']
  };
  fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  console.log('DONE:', JSON.stringify(manifest, null, 2));
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
