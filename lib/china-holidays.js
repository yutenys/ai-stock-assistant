'use strict';

const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const { atomicWriteJson, readJsonWithBackupSync } = require('./persistence');
const { clock, mergeHolidayClosures, getSupportedCalendarYears } = require('./trade-time');

const CACHE_REL_PATH = path.join('cache', 'china-holidays.json');
const CACHE_TTL_MS = 30 * 24 * 3600 * 1000;
const BUILTIN_MAX_YEAR = 2027;

function isValidYmd(year, mmdd) {
  if (!/^\d{4}$/.test(String(year || '')) || !/^\d{2}-\d{2}$/.test(String(mmdd || ''))) return false;
  const iso = `${year}-${mmdd}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === iso;
}

function coalesceOffDaysToRanges(offDays, year) {
  const y = String(year || '');
  const byMmdd = new Map();
  for (const item of offDays) {
    const mmdd = String(item?.mmdd || '');
    if (!isValidYmd(y, mmdd)) continue;
    if (!byMmdd.has(mmdd)) {
      byMmdd.set(mmdd, String(item?.name || '法定节假日').trim() || '法定节假日');
    }
  }
  const sorted = [...byMmdd.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const ranges = [];
  for (const [mmdd, name] of sorted) {
    const prev = ranges[ranges.length - 1];
    if (prev && prev[2] === name) {
      const prevTime = Date.parse(`${y}-${prev[1]}T00:00:00Z`);
      const curTime = Date.parse(`${y}-${mmdd}T00:00:00Z`);
      if (Number.isFinite(prevTime) && Number.isFinite(curTime) && curTime - prevTime === 86400000) {
        prev[1] = mmdd;
        continue;
      }
    }
    ranges.push([mmdd, mmdd, name]);
  }
  return { ranges, distinctCount: sorted.length };
}

function parseNateScarletHolidayJson(year, json) {
  const y = String(year || '');
  if (!/^\d{4}$/.test(y) || !json || !Array.isArray(json.days)) return null;
  const prefix = `${y}-`;
  const offDays = [];
  for (const d of json.days) {
    if (!d || d.isOffDay !== true) continue;
    const dateStr = String(d.date || '');
    if (!dateStr.startsWith(prefix)) continue;
    const mmdd = dateStr.slice(5, 10);
    if (!isValidYmd(y, mmdd)) continue;
    offDays.push({ mmdd, name: String(d.name || '法定节假日').trim() || '法定节假日' });
  }
  const { ranges, distinctCount } = coalesceOffDaysToRanges(offDays, y);
  if (distinctCount < 5 || ranges.length === 0) return null;
  return { year: Number(y), source: 'holiday-cn', ranges };
}

function parseTimorHolidayJson(year, json) {
  const y = String(year || '');
  if (!/^\d{4}$/.test(y) || !json || json.code !== 0 || !json.holiday || typeof json.holiday !== 'object') {
    return null;
  }
  const prefix = `${y}-`;
  const offDays = [];
  for (const entry of Object.values(json.holiday)) {
    if (!entry || entry.holiday !== true) continue;
    const dateStr = String(entry.date || '');
    if (!dateStr.startsWith(prefix)) continue;
    const mmdd = dateStr.slice(5, 10);
    if (!isValidYmd(y, mmdd)) continue;
    offDays.push({ mmdd, name: String(entry.name || '法定节假日').trim() || '法定节假日' });
  }
  const { ranges, distinctCount } = coalesceOffDaysToRanges(offDays, y);
  if (distinctCount < 5 || ranges.length === 0) return null;
  return { year: Number(y), source: 'timor', ranges };
}

function readHolidayCache(rootDir) {
  const file = path.join(rootDir, CACHE_REL_PATH);
  const raw = readJsonWithBackupSync(file, null);
  if (!raw || typeof raw !== 'object') return { years: {}, meta: {}, updatedAt: '' };
  return {
    years: raw.years && typeof raw.years === 'object' ? raw.years : {},
    meta: raw.meta && typeof raw.meta === 'object' ? raw.meta : {},
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : ''
  };
}

function loadCachedChinaHolidays(rootDir) {
  const cache = readHolidayCache(rootDir);
  mergeHolidayClosures(cache.years, { overrideExisting: false });
  return {
    loadedYears: Object.keys(cache.years || {}).map(Number).filter(Number.isFinite).sort((a, b) => a - b),
    supportedYears: getSupportedCalendarYears(),
    updatedAt: cache.updatedAt || ''
  };
}

function defaultFetchJson(url, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      timeout: timeoutMs,
      headers: { 'User-Agent': 'ai-stock-assistant/1.0' }
    }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(new Error(`Invalid JSON: ${err.message}`));
        }
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error(`Timeout after ${timeoutMs}ms`));
    });
    req.on('error', reject);
  });
}

async function refreshChinaHolidays(rootDir, { years, timeoutMs = 5000, force = false, fetchJson = defaultFetchJson } = {}) {
  const today = clock().date || '';
  const curYear = /^\d{4}/.test(today) ? Number(today.slice(0, 4)) : new Date().getUTCFullYear();
  const explicitYears = Array.isArray(years) && years.length > 0;
  const targetYears = explicitYears
    ? [...new Set(years.map(Number).filter(y => Number.isInteger(y) && y >= 2000 && y <= 2100))]
    : [curYear, curYear + 1];

  const cache = readHolidayCache(rootDir);
  const nowMs = Date.now();
  const refreshedYears = [];
  const errors = [];

  for (const year of targetYears) {
    const key = String(year);
    if (!force && year <= BUILTIN_MAX_YEAR && !explicitYears) continue;
    const fetchedAt = cache.meta[key]?.fetchedAt ? Date.parse(cache.meta[key].fetchedAt) : NaN;
    if (!force && Array.isArray(cache.years[key]) && cache.years[key].length > 0 && Number.isFinite(fetchedAt) && (nowMs - fetchedAt) < CACHE_TTL_MS) {
      continue;
    }

    const sources = [
      {
        name: 'holiday-cn',
        url: `https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/${year}.json`,
        parse: (payload) => parseNateScarletHolidayJson(year, payload)
      },
      {
        name: 'timor',
        url: `https://timor.tech/api/holiday/year/${year}`,
        parse: (payload) => parseTimorHolidayJson(year, payload)
      }
    ];

    let parsed = null;
    let lastErr = '';
    for (const src of sources) {
      try {
        const payload = await fetchJson(src.url, timeoutMs);
        parsed = src.parse(payload);
        if (parsed) break;
        lastErr = `${src.name}: invalid or incomplete holiday payload`;
      } catch (err) {
        lastErr = `${src.name}: ${err?.message || String(err)}`;
      }
    }

    if (parsed) {
      cache.years[key] = parsed.ranges;
      cache.meta[key] = { source: parsed.source, fetchedAt: new Date().toISOString() };
      refreshedYears.push(year);
    } else if (lastErr) {
      errors.push({ year, error: lastErr });
    }
  }

  if (refreshedYears.length > 0) {
    cache.updatedAt = new Date().toISOString();
    const cacheFile = path.join(rootDir, CACHE_REL_PATH);
    try {
      await atomicWriteJson(cacheFile, cache);
    } catch {
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      fs.writeFileSync(cacheFile, `${JSON.stringify(cache, null, 2)}\n`, 'utf8');
    }
    mergeHolidayClosures(cache.years, { overrideExisting: false });
  }

  return {
    ok: errors.length === 0 || refreshedYears.length > 0,
    refreshedYears,
    supportedYears: getSupportedCalendarYears(),
    errors
  };
}

module.exports = {
  CACHE_REL_PATH,
  parseNateScarletHolidayJson,
  parseTimorHolidayJson,
  loadCachedChinaHolidays,
  refreshChinaHolidays
};
