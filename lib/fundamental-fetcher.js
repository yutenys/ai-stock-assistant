'use strict';

/**
 * 轻量缓存基本盘数据采集器（供早盘统一推股脚本及离线研究复用）。
 *
 * 特点：
 *   - 使用 `<rootDir>/cache/fundamentals/<code>.json`（atomicWriteJson + .bak 恢复）按日缓存；
 *   - 主源：东方财富 F10 ZYZBAjaxNew（type=0 季报 + type=1 年报），备源：datacenter-web RPT_F10_FINANCE_MAINFINADATA；
 *   - 严格 Point-in-Time：过滤 NOTICE_DATE > cutoffAt 的未来公告；
 *   - 若缺少 PE/PB/市值，批量通过腾讯实时快照 `qt.gtimg.cn` 一次性补齐真实估值；
 *   - 任意网络异常或离线均安全降级返回 null，绝不阻塞早盘推送，也不伪造数据。
 */

const path = require('node:path');
const { atomicWriteJson, readJsonWithBackupSync } = require('./persistence');
const { evaluateFundamentals } = require('./fundamental-analysis');

const FUNDAMENTAL_SLIM_KEYS = [
  'REPORT_DATE', 'REPORT_DATE_NAME', 'REPORT_TYPE', 'REPORT_YEAR', 'NOTICE_DATE', 'ORG_TYPE',
  'EPSJB', 'EPSJBTZ', 'BPS', 'MGWFPLR', 'MGJYXJJE',
  'PARENTNETPROFIT', 'PARENTNETPROFITTZ', 'KCFJCXSYJLR', 'KCFJCXSYJLRTZ', 'TOTALOPERATEREVETZ',
  'DJD_DPNP_YOY', 'DJD_DEDUCTDPNP_YOY', 'DJD_DPNP_QOQ',
  'ROEJQ', 'ROEKCJQ', 'ZZCJLL', 'ROIC', 'XSMLL', 'XSMLL_TB', 'XSJLL',
  'TOAZZL', 'QYCS', 'ZCFZL', 'ZCFZLTZ', 'LD', 'SD',
  'NCO_NETPROFIT', 'XSJXLYYSR', 'JYXJLYYSR', 'YSZKZZTS', 'CHZZTS', 'INTEREST_DEBT_RATIO'
];

function cleanCode(code) {
  const s = String(code || '').replace(/\D/g, '');
  return s.length >= 6 ? s.slice(-6) : '';
}

function marketPrefix(code) {
  if (/^(6|9|5)/.test(code)) return 'sh';
  return 'sz';
}

function emF10Code(code) {
  return `${marketPrefix(code).toUpperCase()}${code}`;
}

function slimRow(row) {
  if (!row || typeof row !== 'object') return null;
  const out = {};
  for (const k of FUNDAMENTAL_SLIM_KEYS) {
    if (row[k] !== undefined && row[k] !== null && row[k] !== '') {
      out[k] = row[k];
    }
  }
  return Object.keys(out).length ? out : null;
}

function filterNoticeDatePit(rows, cutoffMs) {
  if (!Array.isArray(rows)) return [];
  return rows.filter(r => {
    if (!r || typeof r !== 'object') return false;
    const raw = String(r.NOTICE_DATE || r.availableAt || '').trim();
    if (!raw) return true;
    const iso = raw.replace(' ', 'T');
    const ts = Date.parse(/[zZ]|[+-]\d{2}:\d{2}$/.test(iso) ? iso : `${iso}+08:00`);
    return !Number.isFinite(ts) || ts <= cutoffMs;
  });
}

async function fetchJsonWithTimeout(url, timeoutMs = 4500) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      Referer: 'https://emweb.securities.eastmoney.com/'
    }
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function fetchTencentValuations(codes, timeoutMs = 4500) {
  const out = {};
  const list = [...new Set((codes || []).map(cleanCode).filter(Boolean))];
  if (!list.length) return out;
  const query = list.map(c => `${marketPrefix(c)}${c}`).join(',');
  try {
    const res = await fetch(`https://qt.gtimg.cn/q=${query}`, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Referer: 'https://gu.qq.com/' }
    });
    if (!res.ok) return out;
    const buf = Buffer.from(await res.arrayBuffer());
    let text;
    try {
      text = new TextDecoder('gbk').decode(buf);
    } catch {
      text = buf.toString('utf8');
    }
    for (const line of text.split(';')) {
      const m = line.match(/v_(?:sh|sz|bj)(\d{6})="([^"]+)"/);
      if (!m) continue;
      const code = m[1];
      const cols = m[2].split('~');
      const num = idx => {
        const v = Number(cols[idx]);
        return cols[idx] !== '' && cols[idx] !== undefined && Number.isFinite(v) ? v : null;
      };
      const floatCapYi = num(44);
      const totalCapYi = num(45);
      out[code] = {
        name: cols[1] || '',
        price: num(3),
        peRatio: num(39),
        pbRatio: num(46),
        floatMarketCap: floatCapYi !== null ? floatCapYi * 1e8 : null,
        totalMarketCap: totalCapYi !== null ? totalCapYi * 1e8 : null
      };
    }
  } catch {
    return out;
  }
  return out;
}

async function fetchRemoteFinancialRows(code, timeoutMs = 4500) {
  const f10 = emF10Code(code);
  const endpoint = 'https://emweb.securities.eastmoney.com/PC_HSF10/NewFinanceAnalysis/ZYZBAjaxNew';
  const results = await Promise.allSettled([
    fetchJsonWithTimeout(`${endpoint}?type=0&code=${encodeURIComponent(f10)}`, timeoutMs),
    fetchJsonWithTimeout(`${endpoint}?type=1&code=${encodeURIComponent(f10)}`, timeoutMs)
  ]);
  let quarters = results[0].status === 'fulfilled' && Array.isArray(results[0].value?.data) ? results[0].value.data : [];
  let annuals = results[1].status === 'fulfilled' && Array.isArray(results[1].value?.data) ? results[1].value.data : [];
  let source = '东方财富F10主要指标';

  if (!quarters.length) {
    const params = new URLSearchParams({
      reportName: 'RPT_F10_FINANCE_MAINFINADATA',
      columns: 'ALL',
      filter: `(SECUCODE="${code}.${f10.slice(0, 2)}")`,
      pageNumber: '1',
      pageSize: '12',
      sortColumns: 'REPORT_DATE',
      sortTypes: '-1'
    });
    const dc = await fetchJsonWithTimeout(`https://datacenter-web.eastmoney.com/api/data/v1/get?${params}`, timeoutMs);
    const rows = Array.isArray(dc?.result?.data) ? dc.result.data : [];
    if (rows.length) {
      quarters = rows;
      annuals = rows.filter(r => String(r?.REPORT_TYPE || r?.REPORT_DATE_NAME || '').includes('年报'));
      source = '东方财富数据中心主要指标';
    }
  }
  if (!quarters.length && !annuals.length) return null;
  const cutoffMs = Date.now();
  return {
    quarters: filterNoticeDatePit(quarters, cutoffMs).slice(0, 8).map(slimRow).filter(Boolean),
    annuals: filterNoticeDatePit(annuals, cutoffMs).slice(0, 4).map(slimRow).filter(Boolean),
    source
  };
}

async function fetchStockFundamentalsCached(rootDir, code, {
  quote = null,
  industry = '',
  name = '',
  ttlMs = 24 * 60 * 60 * 1000,
  timeoutMs = 4500,
  force = false
} = {}) {
  const c = cleanCode(code);
  if (!c) return null;
  const cacheFile = path.join(rootDir, 'cache', 'fundamentals', `${c}.json`);
  const cached = !force ? readJsonWithBackupSync(cacheFile, null) : null;
  let record = null;
  if (cached && cached.savedAt && Date.now() - cached.savedAt <= ttlMs && Array.isArray(cached.quarters) && cached.quarters.length) {
    record = cached;
  } else {
    try {
      const remote = await fetchRemoteFinancialRows(c, timeoutMs);
      if (remote && (remote.quarters.length || remote.annuals.length)) {
        record = { savedAt: Date.now(), code: c, ...remote };
        await atomicWriteJson(cacheFile, record, { compact: true }).catch(() => {});
      } else if (cached && Array.isArray(cached.quarters) && cached.quarters.length) {
        record = cached;
      }
    } catch {
      if (cached && Array.isArray(cached.quarters) && cached.quarters.length) {
        record = cached;
      }
    }
  }
  if (!record) return null;
  return evaluateFundamentals({
    quarterRows: record.quarters,
    annualRows: record.annuals,
    financialAnalysis: { source: record.source || '东方财富F10主要指标' },
    quote,
    industry,
    name
  });
}

async function fetchFundamentalsBatch(rootDir, items = [], {
  concurrency = 4,
  timeoutMs = 4500,
  maxTotalMs = 25000,
  ttlMs = 24 * 60 * 60 * 1000,
  force = false
} = {}) {
  const list = Array.isArray(items) ? items : [];
  const dedup = new Map();
  for (const item of list) {
    const c = cleanCode(typeof item === 'string' ? item : item?.code);
    if (!c) continue;
    if (!dedup.has(c)) {
      dedup.set(c, typeof item === 'string' ? { code: c } : { ...item, code: c });
    }
  }
  const entries = [...dedup.values()];
  if (!entries.length) return {};

  const deadline = Date.now() + maxTotalMs;
  const valMap = await fetchTencentValuations(entries.map(e => e.code), Math.min(timeoutMs, 4500));
  const out = {};
  let cursor = 0;

  async function worker() {
    while (cursor < entries.length) {
      if (Date.now() >= deadline) break;
      const entry = entries[cursor++];
      const tv = valMap[entry.code] || {};
      const quote = {
        code: entry.code,
        name: entry.name || tv.name || '',
        price: entry.price ?? tv.price ?? null,
        peRatio: entry.peRatio ?? tv.peRatio ?? null,
        pbRatio: entry.pbRatio ?? tv.pbRatio ?? null,
        floatMarketCap: entry.floatMarketCap ?? tv.floatMarketCap ?? null,
        totalMarketCap: entry.totalMarketCap ?? tv.totalMarketCap ?? null
      };
      const remain = Math.max(800, deadline - Date.now());
      const fp = await fetchStockFundamentalsCached(rootDir, entry.code, {
        quote,
        industry: entry.industry || '',
        name: entry.name || tv.name || '',
        ttlMs,
        timeoutMs: Math.min(timeoutMs, remain),
        force
      }).catch(() => null);
      if (fp) out[entry.code] = fp;
    }
  }

  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, entries.length)) }, () => worker());
  await Promise.all(workers);
  return out;
}

module.exports = {
  FUNDAMENTAL_SLIM_KEYS,
  slimRow,
  fetchTencentValuations,
  fetchStockFundamentalsCached,
  fetchFundamentalsBatch
};
