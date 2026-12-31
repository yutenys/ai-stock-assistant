'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { atomicWriteJson, readJsonWithBackupSync } = require('./persistence');
const { clock } = require('./trade-time');

function inferProviderFromKey(sendKey) {
  const parsed = parseServerChanMaxKey(sendKey);
  if (!parsed.ok) return 'serverchan-unknown';
  if (parsed.variant === 'scx') return 'serverchan-max';
  if (parsed.variant === 'sctp') return 'serverchan-turbo3';
  if (parsed.variant === 'sct') return 'serverchan-turbo';
  return 'serverchan-unknown';
}

function makeKeyId(index = 0) {
  return `key-${Date.now().toString(36)}-${index}-${Math.random().toString(36).slice(2, 6)}`;
}

function normalizePushConfig(raw = {}, { configPath = '', envKey = '' } = {}) {
  const safeRaw = raw && typeof raw === 'object' ? raw : {};
  const list = [];
  const seenKeys = new Set();

  if (Array.isArray(safeRaw.sendKeys)) {
    safeRaw.sendKeys.forEach((item, idx) => {
      const sendKey = String(item?.sendKey || '').trim();
      if (!sendKey || seenKeys.has(sendKey)) return;
      seenKeys.add(sendKey);
      list.push({
        id: String(item?.id || `key-${idx + 1}`).trim() || `key-${idx + 1}`,
        name: String(item?.name || `推送通道 ${idx + 1}`).trim() || `推送通道 ${idx + 1}`,
        sendKey,
        enabled: item?.enabled !== false,
        provider: inferProviderFromKey(sendKey)
      });
    });
  } else {
    const legacyKey = String(safeRaw.sendKey || '').trim();
    if (legacyKey) {
      seenKeys.add(legacyKey);
      list.push({
        id: 'default',
        name: '默认微信推送',
        sendKey: legacyKey,
        enabled: true,
        provider: inferProviderFromKey(legacyKey)
      });
    }
  }

  const activeSendKeys = list.filter(item => item.enabled && item.sendKey);
  const cleanEnv = String(envKey || '').trim();
  if (cleanEnv && !activeSendKeys.some(item => item.sendKey === cleanEnv)) {
    activeSendKeys.unshift({
      id: 'env',
      name: '环境变量',
      sendKey: cleanEnv,
      enabled: true,
      provider: inferProviderFromKey(cleanEnv),
      fromEnv: true
    });
  }

  const primaryKey = cleanEnv || activeSendKeys[0]?.sendKey || '';
  const primaryProvider = activeSendKeys[0]?.provider || (primaryKey ? inferProviderFromKey(primaryKey) : (safeRaw.provider || 'serverchan-turbo'));
  const rawTime = String(safeRaw.scheduleTime || '09:12').trim();
  const scheduleTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(rawTime) ? rawTime : '09:12';

  return {
    configPath,
    enabled: safeRaw.enabled !== false,
    provider: primaryProvider,
    sendKey: primaryKey,
    sendKeys: list,
    activeSendKeys,
    scheduleTime,
    weekdaysOnly: safeRaw.weekdaysOnly !== false,
    autoSaveFavorites: safeRaw.autoSaveFavorites !== false,
    updatedAt: safeRaw.updatedAt || null
  };
}

function maskSendKey(sendKey) {
  const s = String(sendKey || '').trim();
  if (!s) return '';
  if (s.length <= 14) return `${s.slice(0, 4)}***`;
  return `${s.slice(0, 10)}...${s.slice(-4)}`;
}

function parseServerChanMaxKey(sendKey) {
  const key = String(sendKey || '').trim();
  if (!key) return { ok: false, error: 'SendKey 为空' };
  const mMax = key.match(/^scx-(\d+)-([A-Za-z0-9_-]{8,})$/);
  if (mMax) {
    const uid = mMax[1];
    return {
      ok: true,
      uid,
      sendKey: key,
      variant: 'scx',
      endpoint: `https://${uid}.max.ft07.com/v1/send`,
      useBearer: true
    };
  }
  const mTurbo3 = key.match(/^sctp(\d+)t([A-Za-z0-9_-]{8,})$/);
  if (mTurbo3) {
    const uid = mTurbo3[1];
    return {
      ok: true,
      uid,
      sendKey: key,
      variant: 'sctp',
      endpoint: `https://${uid}.push.ft07.com/send/${key}.send`,
      useBearer: false
    };
  }
  const mTurbo = key.match(/^SCT[A-Za-z0-9_-]{8,}$/);
  if (mTurbo) {
    return {
      ok: true,
      uid: null,
      sendKey: key,
      variant: 'sct',
      endpoint: `https://sctapi.ftqq.com/${key}.send`,
      useBearer: false
    };
  }
  return { ok: false, error: `不支持的 Server酱 Key 格式：${maskSendKey(key)}` };
}

function loadPushConfig(rootDir = path.resolve(__dirname, '..')) {
  const configPath = path.join(rootDir, 'data', 'push-config.json');
  const raw = readJsonWithBackupSync(configPath, {});
  const envKey = String(process.env.SERVERCHAN_MAX_KEY || '').trim();
  return normalizePushConfig(raw && typeof raw === 'object' ? raw : {}, { configPath, envKey });
}

async function savePushConfig(rootDir = path.resolve(__dirname, '..'), input = {}) {
  const configPath = path.join(rootDir, 'data', 'push-config.json');
  const loaded = readJsonWithBackupSync(configPath, {});
  const existing = loaded && typeof loaded === 'object' ? loaded : {};

  const rawTime = input.scheduleTime !== undefined ? String(input.scheduleTime).trim() : String(existing.scheduleTime || '09:12').trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(rawTime)) {
    return { ok: false, error: `推送时间格式无效（需 HH:MM）：${rawTime}` };
  }

  const incomingKeys = Array.isArray(input.sendKeys)
    ? input.sendKeys
    : (input.sendKey !== undefined
      ? (String(input.sendKey || '').trim() ? [{ id: 'default', name: '默认微信推送', sendKey: String(input.sendKey).trim(), enabled: true }] : [])
      : (Array.isArray(existing.sendKeys) ? existing.sendKeys : (existing.sendKey ? [{ id: 'default', name: '默认微信推送', sendKey: String(existing.sendKey).trim(), enabled: true }] : [])));

  const normalizedKeys = [];
  const seen = new Set();
  for (let i = 0; i < incomingKeys.length; i++) {
    const item = incomingKeys[i] || {};
    const key = String(item.sendKey || '').trim();
    if (!key) {
      return { ok: false, error: `第 ${i + 1} 条 SendKey 不能为空` };
    }
    const parsed = parseServerChanMaxKey(key);
    if (!parsed.ok) {
      return { ok: false, error: `第 ${i + 1} 条 SendKey 无效：${parsed.error}` };
    }
    if (seen.has(key)) continue;
    seen.add(key);
    normalizedKeys.push({
      id: String(item.id || makeKeyId(i)).trim() || makeKeyId(i),
      name: String(item.name || `推送通道 ${normalizedKeys.length + 1}`).trim().slice(0, 40) || `推送通道 ${normalizedKeys.length + 1}`,
      sendKey: key,
      enabled: item.enabled !== false,
      provider: inferProviderFromKey(key)
    });
  }

  const firstActive = normalizedKeys.find(k => k.enabled) || null;
  const persisted = {
    enabled: input.enabled !== undefined ? Boolean(input.enabled) : existing.enabled !== false,
    provider: firstActive ? firstActive.provider : (existing.provider || 'serverchan-turbo'),
    sendKey: firstActive ? firstActive.sendKey : '',
    sendKeys: normalizedKeys,
    scheduleTime: rawTime,
    weekdaysOnly: input.weekdaysOnly !== undefined ? Boolean(input.weekdaysOnly) : existing.weekdaysOnly !== false,
    autoSaveFavorites: input.autoSaveFavorites !== undefined ? Boolean(input.autoSaveFavorites) : existing.autoSaveFavorites !== false,
    updatedAt: new Date().toISOString()
  };

  await atomicWriteJson(configPath, persisted);
  return { ok: true, config: loadPushConfig(rootDir) };
}

async function sendPushToAllActive(config, payload = {}) {
  const targets = Array.isArray(config?.activeSendKeys)
    ? config.activeSendKeys
    : (config?.sendKey ? [{ id: 'default', name: '默认微信推送', sendKey: config.sendKey, provider: config.provider || inferProviderFromKey(config.sendKey) }] : []);

  if (targets.length === 0) {
    return { ok: false, sentCount: 0, failedCount: 0, results: [], error: '没有启用的 SendKey' };
  }

  const results = [];
  let sentCount = 0;
  let failedCount = 0;
  for (const target of targets) {
    const res = await sendServerChanMax({
      ...payload,
      sendKey: target.sendKey
    });
    if (res.ok) sentCount++;
    else failedCount++;
    results.push({
      id: target.id || 'default',
      name: target.name || '推送通道',
      keyMasked: maskSendKey(target.sendKey),
      provider: target.provider || inferProviderFromKey(target.sendKey),
      ok: res.ok,
      statusCode: res.statusCode,
      code: res.data?.code ?? res.data?.errno ?? null,
      pushid: res.pushid || null,
      readkey: res.readkey || null,
      url: res.url || null,
      error: res.error || null,
      text: res.text || ''
    });
  }

  return {
    ok: sentCount > 0 && failedCount === 0,
    sentCount,
    failedCount,
    results,
    error: sentCount > 0 && failedCount === 0 ? null : (results.find(r => !r.ok)?.error || '推送失败')
  };
}

function postJson(targetUrl, payload, { timeoutMs = 15000, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    let urlObj;
    try {
      urlObj = new URL(targetUrl);
    } catch (err) {
      reject(new Error(`无效推送地址: ${err.message}`));
      return;
    }
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const client = urlObj.protocol === 'http:' ? http : https;
    const req = client.request({
      protocol: urlObj.protocol,
      hostname: urlObj.hostname,
      port: urlObj.port || (urlObj.protocol === 'http:' ? 80 : 443),
      path: `${urlObj.pathname}${urlObj.search}`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': body.length,
        ...headers
      },
      timeout: timeoutMs
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed = null;
        try {
          parsed = text ? JSON.parse(text) : null;
        } catch {
          parsed = null;
        }
        resolve({
          statusCode: res.statusCode || 0,
          text,
          data: parsed
        });
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error(`推送请求超时 (${timeoutMs}ms)`));
    });
    req.on('error', err => reject(err));
    req.write(body);
    req.end();
  });
}

function extractPushResultMeta(resData, variant = '') {
  const pushid = resData?.data?.pushid || resData?.pushid || resData?.message_id || null;
  const readkey = resData?.data?.readkey || resData?.readkey || null;
  let url = null;
  if (pushid && readkey) {
    url = `https://sct.ftqq.com/readpush?id=${encodeURIComponent(String(pushid))}&readkey=${encodeURIComponent(String(readkey))}&mtm_campaign=readpush`;
  } else if (variant === 'scx' && pushid) {
    url = 'https://max.ft07.com/';
  }
  return {
    pushid: pushid ? String(pushid) : null,
    readkey: readkey ? String(readkey) : null,
    url
  };
}

async function appendPushHistory(rootDir = path.resolve(__dirname, '..'), entry = {}) {
  const file = path.join(rootDir, 'data', 'push-history.json');
  const parsed = readJsonWithBackupSync(file, []);
  const list = Array.isArray(parsed) ? parsed : [];
  const at = entry.at || new Date().toISOString();
  const safeChannels = Array.isArray(entry.channels)
    ? entry.channels.map(ch => ({
      name: String(ch?.name || '推送通道'),
      keyMasked: String(ch?.keyMasked || ''),
      provider: String(ch?.provider || ''),
      ok: Boolean(ch?.ok),
      statusCode: Number(ch?.statusCode ?? ch?.http ?? 0) || 0,
      code: ch?.code ?? null,
      pushid: ch?.pushid ? String(ch.pushid) : null,
      readkey: ch?.readkey ? String(ch.readkey) : null,
      url: /^https?:\/\//i.test(String(ch?.url || '')) ? String(ch.url) : null,
      error: ch?.error ? String(ch.error) : null
    }))
    : [];
  const rawFirstUrl = entry.url || safeChannels.find(c => c.url)?.url || '';
  const firstUrl = /^https?:\/\//i.test(String(rawFirstUrl)) ? String(rawFirstUrl) : null;
  const id = String(entry.id || `push-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`);
  const title = String(entry.title || '每日推股');
  const desp = String(entry.desp || '');
  const record = {
    id,
    at,
    status: String(entry.status || 'sent'),
    source: String(entry.source || 'morning-push'),
    title,
    short: String(entry.short || ''),
    desp,
    todayDate: String(entry.todayDate || ''),
    signalDate: String(entry.signalDate || ''),
    multiHorizonDate: String(entry.multiHorizonDate || ''),
    favoritesSummary: String(entry.favoritesSummary || ''),
    sentCount: Number(entry.sentCount) || 0,
    failedCount: Number(entry.failedCount) || 0,
    channels: safeChannels,
    url: firstUrl,
    error: entry.error ? String(entry.error) : null
  };
  const next = [record, ...list].slice(0, 300);
  await atomicWriteJson(file, next);
  return record;
}

function loadPushHistory(rootDir = path.resolve(__dirname, '..'), { limit = 200 } = {}) {
  const file = path.join(rootDir, 'data', 'push-history.json');
  const records = [];
  const seenAt = new Set();
  const parsed = readJsonWithBackupSync(file, []);
  if (Array.isArray(parsed)) {
    for (const r of parsed) {
      if (!r || !r.at) continue;
      if (r.status === 'favorites-only') continue;
      seenAt.add(r.at);
      const { localUrl: _drop, ...clean } = r;
      clean.url = /^https?:\/\//i.test(String(clean.url || '')) ? String(clean.url) : null;
      records.push(clean);
    }
  }

  const logFile = path.join(rootDir, 'logs', 'daily-morning-push.log');
  if (fs.existsSync(logFile)) {
    try {
      const lines = fs.readFileSync(logFile, 'utf8').split(/\r?\n/).filter(Boolean);
      for (const line of lines) {
        try {
          const row = JSON.parse(line);
          if (!row?.at || seenAt.has(row.at)) continue;
          if (!['sent', 'failed', 'partial'].includes(row.status)) continue;
          const rowMs = Date.parse(row.at);
          if (records.some(r => r.source !== 'legacy-log' && r.status === row.status && r.todayDate === (row.todayDate || '') && Math.abs(Date.parse(r.at) - rowMs) < 10000)) continue;
          seenAt.add(row.at);
          const dateStr = row.todayDate || String(row.at).slice(0, 10);
          const title = `【每日推股】${dateStr} 盘前策略${row.signalDate ? `（基准 ${row.signalDate}）` : ''}`;
          const linesOut = [
            `> 记录来源：历史日志恢复｜ 状态：**${row.status}**`,
            row.provider ? `- 推送通道：\`${row.provider}\`${row.keyMasked ? `（${row.keyMasked}）` : ''}` : '',
            row.signalDate ? `- 12Y基准日：\`${row.signalDate}\`` : '',
            row.multiHorizonDate ? `- WFO基准日：\`${row.multiHorizonDate}\`` : '',
            row.favoritesSummary ? `- 自动收藏：${row.favoritesSummary}` : '',
            row.error ? `- 错误说明：${row.error}` : '',
            '',
            '> 提示：本次为升级前日志记录，完整 Markdown 正文未归档；升级后的每次推送与测试推送都会保存完整正文与跳转链接。'
          ].filter(Boolean);
          records.push({
            id: `log-${row.at}`,
            at: row.at,
            status: row.status,
            source: 'legacy-log',
            title,
            short: row.favoritesSummary || row.error || '',
            desp: linesOut.join('\n'),
            todayDate: row.todayDate || '',
            signalDate: row.signalDate || '',
            multiHorizonDate: row.multiHorizonDate || '',
            favoritesSummary: row.favoritesSummary || '',
            sentCount: row.sentCount ?? (row.status === 'sent' ? 1 : 0),
            failedCount: row.failedCount ?? (row.status === 'failed' ? 1 : 0),
            channels: Array.isArray(row.channels) ? row.channels : (row.keyMasked ? [{
              name: row.provider || '历史推送',
              keyMasked: row.keyMasked,
              provider: row.provider || '',
              ok: row.status === 'sent',
              statusCode: row.statusCode || 0,
              code: row.responseCode ?? null,
              error: row.error || null
            }] : []),
            url: null,
            error: row.error || null
          });
        } catch {}
      }
    } catch {}
  }

  records.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  return records.slice(0, limit);
}

async function sendServerChanMax({
  sendKey,
  title,
  desp,
  short = '',
  tags = '',
  endpointOverride = null,
  timeoutMs = 15000
} = {}) {
  const parsedKey = parseServerChanMaxKey(sendKey);
  if (!endpointOverride && !parsedKey.ok) {
    return { ok: false, statusCode: 0, data: null, error: parsedKey.error };
  }
  const endpoint = endpointOverride || parsedKey.endpoint;
  const useBearer = parsedKey.ok ? Boolean(parsedKey.useBearer) : false;
  if (!title && !desp) {
    return { ok: false, statusCode: 0, data: null, error: '推送标题和正文不能同时为空' };
  }
  const tagsArr = Array.isArray(tags)
    ? tags.map(t => String(t).trim()).filter(Boolean)
    : String(tags || '').split('|').map(t => t.trim()).filter(Boolean);
  const payload = {
    title: String(title || '').slice(0, 100),
    desp: String(desp || ''),
    ...(short ? { short: String(short).slice(0, 64) } : {}),
    ...(tagsArr.length > 0 && parsedKey.variant !== 'sct' ? { tags: useBearer ? tagsArr : tagsArr.join('|') } : {})
  };
  const headers = useBearer ? { Authorization: `Bearer ${parsedKey.sendKey}` } : {};
  try {
    const res = await postJson(endpoint, payload, { timeoutMs, headers });
    const bizOk = res.data !== null
      ? (res.data.code === 0 || res.data.errno === 0 || res.data.data?.errno === 0 || res.data.ok === true || Boolean(res.data.pushid || res.data.message_id))
      : (res.statusCode >= 200 && res.statusCode < 300);
    const ok = res.statusCode >= 200 && res.statusCode < 300 && bizOk;
    const meta = extractPushResultMeta(res.data, parsedKey.ok ? parsedKey.variant : '');
    return {
      ok,
      statusCode: res.statusCode,
      data: res.data,
      pushid: meta.pushid,
      readkey: meta.readkey,
      url: meta.url,
      text: res.text.slice(0, 500),
      error: ok ? null : (res.data?.message || res.data?.errmsg || res.data?.error || `HTTP ${res.statusCode}`)
    };
  } catch (err) {
    return { ok: false, statusCode: 0, data: null, text: '', error: err.message || String(err) };
  }
}

function fmtNum(v, digits = 2) {
  const n = Number(v);
  return Number.isFinite(n) ? n.toFixed(digits) : '--';
}

function formatCycleSection(label, rows = []) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return `- **${label}**：今日空仓观察`;
  }
  const lines = rows.map(r => {
    const parts = [
      `\`${r.code}\` **${r.name || r.code}**`,
      `昨收 ¥${fmtNum(r.price)}`,
      r.bid != null ? `限价 **¥${fmtNum(r.bid)}**` : '',
      r.weight != null ? `权重 ${fmtNum(r.weight, 1)}%` : '',
      r.flowVote === 1 ? '股板同流入' : r.flowVote === -1 ? '资金偏弱' : ''
    ].filter(Boolean);
    return `  - ${parts.join(' ｜ ')}`;
  });
  return `- **${label}**（${rows.length} 只）\n${lines.join('\n')}`;
}

function formatHorizonSection(label, rows = []) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return `- **${label}**：无满足护栏标的`;
  }
  const limMap = { risk: '风险上限', 'slot-cap': '槽位上限', cash: '现金上限', zero: '受限' };
  const lines = rows.map(item => {
    const p = item.plan || {};
    const sz = p.riskSizing || {};
    const tp = p.partialTargetPrice != null
      ? `减半 ¥${fmtNum(p.partialTargetPrice)} / 目标 ¥${fmtNum(p.targetPrice)}`
      : `止盈 ¥${fmtNum(p.targetPrice)}`;
    const rrText = p.spaceRR?.rrToNearest != null ? ` · 空间 ${fmtNum(p.spaceRR.rrToNearest, 2)}R` : '';
    const qtyText = sz.qty ? ` · 建议 ${sz.qty}股(${limMap[sz.limitingConstraint] || '--'})` : '';
    return `  - \`${item.code}\` **${item.name || item.code}** ｜ 入场 ¥${fmtNum(p.entryLow)}-¥${fmtNum(p.entryHigh)} ｜ ${tp} ｜ 止损 ¥${fmtNum(p.invalidationPrice)}${qtyText}${rrText}`;
  });
  return `- **${label}**（Top ${rows.length}）\n${lines.join('\n')}`;
}

function formatUnifiedPickLine(item) {
  const u = item.unified || {};
  const p = u.executionPlan || {};
  const sz = p.riskSizing || {};
  const limMap = { risk: '风险上限', 'slot-cap': '槽位上限', cash: '现金上限', zero: '受限' };
  const badge = item.isResonance ? '🔥[12Y+WFO共振]' : `[${item.sourceTag || '精选'}]`;
  const entry = p.limitBid != null
    ? `${p.entryMode==='opening-only'?'开盘限价':'限价'} **¥${fmtNum(p.limitBid)}**`
    : (p.entryLow != null && p.entryHigh != null ? `入场 ¥${fmtNum(p.entryLow)}-¥${fmtNum(p.entryHigh)}` : `昨收 ¥${fmtNum(item.price)}`);
  const tp = p.partialTargetPrice != null
    ? `减半 ¥${fmtNum(p.partialTargetPrice)} / 止盈 ¥${fmtNum(p.targetPrice)}`
    : (p.targetPrice != null ? `止盈 ¥${fmtNum(p.targetPrice)}` : '');
  const sl = p.invalidationPrice != null ? `止损 ¥${fmtNum(p.invalidationPrice)}` : '';
  const qty = sz.qty ? `建议 ${sz.qty}股(${limMap[sz.limitingConstraint] || '--'})` : '';
  const rr = p.spaceRR?.rrToNearest != null ? `空间 ${fmtNum(p.spaceRR.rrToNearest, 2)}R` : '';
  const warn = u.hardBlocks?.length
    ? `⚠拦截:${u.hardBlocks[0]}`
    : (u.softWarnings?.length ? `提示:${u.softWarnings[0]}` : '');
  const protection = p.riskControl === 'lowProtect' ? '盈利保护' : '';
  const supply = item.wfoRow?.plan?.supplyLabel || p.supplyLabel || '';
  const fp = u.fundamental;
  const fundTag = fp?.available
    ? `基本盘 ${fp.gradeCode || '--'}(${fp.score ?? '--'}分${fp.fScore?.available >= 3 ? `·F${fp.fScore.score}/${fp.fScore.available}` : ''}${fp.metrics?.refRoe != null ? `·ROE ${fmtNum(fp.metrics.refRoe, 1)}%` : ''}${fp.metrics?.pe != null ? `·PE ${fmtNum(fp.metrics.pe, 1)}` : ''})`
    : '';
  const parts = [
    `${badge} \`${item.code}\` **${item.name || item.code}**`,
    `评分 ${fmtNum(u.unifiedScore, 1)}`,
    fundTag,
    entry,
    tp,
    sl,
    qty,
    rr,
    supply,
    protection,
    warn
  ].filter(Boolean);
  if (item.morning) parts.push(...[item.morning.status, ...(Array.isArray(item.morning.facts) ? item.morning.facts : [])].filter(Boolean));
  return `  - ${parts.join(' ｜ ')}`;
}

function formatUnifiedHorizonSection(label, rows = []) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return `- **${label}**：今日空仓观察`;
  }
  return `- **${label}**（${rows.length} 只）\n${rows.map(formatUnifiedPickLine).join('\n')}`;
}

function formatDailyPicksMarkdown({
  todayDate,
  scheduleTime = '09:12',
  signalDate = '',
  cycleSession = {},
  multiHorizonPicks = {},
  multiHorizonDate = '',
  regimeLabel = '',
  unifiedPicks = null,
  favoriteSaveSummary = ''
} = {}) {
  const dateTag = todayDate || clock().date;
  const timeTag = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(scheduleTime || '').trim()) ? String(scheduleTime).trim() : '09:12';
  const sigTag = signalDate || '未知';

  if (unifiedPicks && typeof unifiedPicks === 'object' && unifiedPicks.byHorizon) {
    const uShort = unifiedPicks.byHorizon.short || [];
    const uMid = unifiedPicks.byHorizon.mid || [];
    const uLong = unifiedPicks.byHorizon.long || [];
    const resonance = unifiedPicks.resonancePicks || [];
    const w = unifiedPicks.portfolioWeights || { short: 0.30, mid: 0.35, long: 0.35 };
    const title = `【每日统一推股】${dateTag} 盘前策略（基准 ${sigTag}）`;
    const shortSummary = `共振:${resonance.length} | 短:${uShort.length} 中:${uMid.length} 长:${uLong.length}`;
    const lines = [
      `> 推送时间：${dateTag} ${timeTag}（北京时间）｜ 12Y基准：\`${sigTag}\`${multiHorizonDate ? ` ｜ WFO基准：\`${multiHorizonDate}\`` : ''}${regimeLabel ? ` ｜ 环境：**${regimeLabel}**` : ''} ｜ 组合配比：${Math.round(w.short * 100)}/${Math.round(w.mid * 100)}/${Math.round(w.long * 100)}`
    ];
    if (favoriteSaveSummary) {
      lines.push(`> 自动收藏：${favoriteSaveSummary}`);
    }
    lines.push('', `> **今日速览**：共精选 **${uShort.length + uMid.length + uLong.length}** 只（短 ${uShort.length} / 中 ${uMid.length} / 长 ${uLong.length}${resonance.length ? `，含共振 ${resonance.length} 只` : ''}）｜ 严守限价与失效底线，无成交不追高。`);
    if (unifiedPicks.brief) lines.push('', '### 盘前环境', ...unifiedPicks.brief.map(t=>'- '+t),
      '- 消息仅作线索；补涨需开盘后资金回流、缩量回踩并收复分时均价，行业退潮或资金转弱只观察。');
    lines.push('');
    if (resonance.length > 0) {
      lines.push('### 核心共振标的（12Y融合 × WFO三周期）');
      lines.push(...resonance.map(formatUnifiedPickLine));
      lines.push('');
    }
    lines.push('### 一、统一三周期盘前精选（`unified-strategy-v1`）');
    lines.push('> 示范按 ¥10 万账户、单笔最大风险 1.5%、槽位上限与风险倍率计算整手股数。');
    lines.push(formatUnifiedHorizonSection(unifiedPicks.separateEvidence?'短线（R19 · T+1 · 仅开盘）':'短线（R19低开可达增强 · T+1/T+5）', uShort));
    lines.push(formatUnifiedHorizonSection('中线（M0+Z_volCV20 筹码稳定 · T+15）', uMid));
    lines.push(formatUnifiedHorizonSection('长线（L3b+理想反转分批 · T+60）', uLong));
    lines.push('');
    lines.push('### 二、盘前执行纪律');
    lines.push('- 严守参考限价上限，**9:15–9:25 集合竞价大幅高开或越价放弃**，绝不追高；若早盘强修复普涨（上涨 > 3000 家）致 `-1%` 限价差 `0.3%-0.5%` 未成交，优先观察分时均价回踩承接。');
    lines.push('- **红紫政策异动已触发**标的自动标记拦截；**琥珀临近异动**自动缩仓至 0.6x；近 20 日回撤超半数亏损日自动降档至 0.5x。');
    lines.push('- **基本盘护栏**：财务硬排雷（负净资产/极端短债危机/造血双崩/严重累计亏损）自动拦截；短线以排雷为主，中长线综合扣非景气、净现比、F-Score 与估值安全边际调权（金融股豁免非金融负债/流动比率排雷）。');
    lines.push(unifiedPicks.separateEvidence
      ? '- 短线开盘未成交不补单，次日目标按首日收盘表现调整。盘中回踩、消息及资金仅作独立观察。'
      : '- 短线首日收盘轻亏且收在下半部时，次日止盈目标收紧至 +1.5%（R19 自适应）。');
    lines.push('- A 股 **T+1 锁仓**，买入前确认硬止损与计划 1R 风险金额；仅作量化研究参考，不构成投资建议。');
    return {
      title,
      short: shortSummary,
      tags: '每日推股|统一策略|盘前',
      desp: lines.join('\n')
    };
  }

  const title = `【每日推股】${dateTag} 盘前策略（基准 ${sigTag}）`;
  const c1 = cycleSession['1'] || [];
  const c20 = cycleSession['20'] || [];
  const c60 = cycleSession['60'] || [];
  const shortSummary = `短T+1:${c1.length}只 | 中T+20:${c20.length}只 | 长T+60:${c60.length}只`;

  const lines = [
    `> 推送时间：${dateTag} ${timeTag}（北京时间）｜ 12年融合基准日：\`${sigTag}\`${multiHorizonDate ? ` ｜ 全市场WFO基准日：\`${multiHorizonDate}\`` : ''}${regimeLabel ? ` ｜ 环境：**${regimeLabel}**` : ''}`,
    ...(favoriteSaveSummary ? [`> 自动收藏：${favoriteSaveSummary}`] : []),
    '',
    '### 一、12年三周期融合模型（`cycle-signals.json`）',
    formatCycleSection('短线 T+1（低吸限价 shallow）', c1),
    formatCycleSection('中线 T+20（lotReserve）', c20),
    formatCycleSection('长线 T+60（reserve）', c60),
    '',
    '### 二、全市场 WFO 量化精选（`multi-horizon-wfo-v1`）',
    '> 示范按 ¥10 万账户、单笔最大风险 1.5%、槽位上限计算整手股数。',
    formatHorizonSection('短线 T+5（预挂+5%止盈）', multiHorizonPicks.short || []),
    formatHorizonSection('中线 T+15（M1 止盈+8%）', multiHorizonPicks.mid || []),
    formatHorizonSection('长线 T+60（L2 分批10%/30%）', multiHorizonPicks.long || []),
    '',
    '### 三、盘前执行纪律',
    '- 严守参考限价上限，**9:15–9:25 集合竞价大幅高开或越价放弃**，绝不追高。',
    '- A 股 **T+1 锁仓**，买入前先确认硬止损与计划 1R 风险金额，盘中不随意扩大亏损。',
    '- 仅作量化研究参考，不构成投资建议。'
  ];

  return {
    title,
    short: shortSummary,
    tags: '每日推股|A股|盘前',
    desp: lines.join('\n')
  };
}

module.exports = {
  maskSendKey,
  inferProviderFromKey,
  parseServerChanMaxKey,
  normalizePushConfig,
  loadPushConfig,
  savePushConfig,
  extractPushResultMeta,
  appendPushHistory,
  loadPushHistory,
  sendServerChanMax,
  sendPushToAllActive,
  formatDailyPicksMarkdown
};
