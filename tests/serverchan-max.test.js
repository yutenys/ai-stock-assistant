'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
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
} = require('../lib/serverchan-max');

test('parseServerChanMaxKey and maskSendKey validate scx/sctp formats and mask secrets', () => {
  const fakeKey = 'scx-99999-FakeTestKeyAbCdEf123456';
  const parsed = parseServerChanMaxKey(fakeKey);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.uid, '99999');
  assert.equal(parsed.endpoint, 'https://99999.max.ft07.com/v1/send');
  assert.equal(parsed.useBearer, true);

  const sctp = parseServerChanMaxKey('sctp88888tFakeTurbo3Key123456');
  assert.equal(sctp.ok, true);
  assert.equal(sctp.endpoint, 'https://88888.push.ft07.com/send/sctp88888tFakeTurbo3Key123456.send');
  assert.equal(sctp.useBearer, false);

  const sct = parseServerChanMaxKey('SCT123456FakeTurboKeyAbCd');
  assert.equal(sct.ok, true);
  assert.equal(sct.variant, 'sct');
  assert.equal(sct.endpoint, 'https://sctapi.ftqq.com/SCT123456FakeTurboKeyAbCd.send');
  assert.equal(sct.useBearer, false);

  const masked = maskSendKey(fakeKey);
  assert.equal(masked, 'scx-99999-...3456');
  assert.ok(!masked.includes('FakeTestKey'));

  assert.equal(parseServerChanMaxKey('invalid-key').ok, false);
  assert.equal(parseServerChanMaxKey('').ok, false);
});

test('formatDailyPicksMarkdown includes 3-cycle picks, WFO picks, dates, and empty fallback', () => {
  const msg = formatDailyPicksMarkdown({
    todayDate: '2026-12-30',
    signalDate: '2026-12-29',
    multiHorizonDate: '2026-12-29',
    regimeLabel: '震荡轮动承接',
    cycleSession: {
      '1': [{ code: '605499', name: '东鹏饮料', price: 115.51, bid: 114.35, weight: 20, flowVote: 1 }],
      '20': [],
      '60': [{ code: '603198', name: '迎驾贡酒', price: 46.60, bid: 47.53, weight: 9.5 }]
    },
    multiHorizonPicks: {
      short: [{
        code: '000001', name: '平安银行',
        plan: { entryLow: 11.9, entryHigh: 12.1, targetPrice: 12.6, invalidationPrice: 10.8, riskSizing: { qty: 1300, limitingConstraint: 'slot-cap' }, spaceRR: { rrToNearest: 1.45 } }
      }],
      mid: [],
      long: [{
        code: '601398', name: '工商银行',
        plan: { entryLow: 9.0, entryHigh: 9.1, partialTargetPrice: 9.9, targetPrice: 11.7, invalidationPrice: 7.65, riskSizing: { qty: 1100, limitingConstraint: 'risk' }, spaceRR: { rrToNearest: 1.8 } }
      }]
    }
  });
  assert.match(msg.title, /2026-12-30/);
  assert.match(msg.title, /2026-12-29/);
  assert.match(msg.desp, /东鹏饮料/);
  assert.match(msg.desp, /今日空仓观察/);
  assert.match(msg.desp, /迎驾贡酒/);
  assert.match(msg.desp, /平安银行/);
  assert.match(msg.desp, /减半 ¥9\.90/);
  assert.match(msg.desp, /1300股\(槽位上限\)/);
});

test('sendServerChanMax posts JSON payload and handles success and error responses via local mock', async () => {
  let lastReq = null;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      lastReq = { method: req.method, url: req.url, auth: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
      if (req.url === '/ok') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 0, message: 'success', data: { pushid: '123' } }));
      } else if (req.url === '/max-ok') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ pushid: '627415', message_id: '627415' }));
      } else {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 40001, message: 'bad sendkey' }));
      }
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const okRes = await sendServerChanMax({
      sendKey: 'scx-99999-FakeTestKeyAbCdEf123456',
      title: '测试标题',
      desp: '**测试正文**',
      short: '摘要',
      tags: '测试',
      endpointOverride: `http://127.0.0.1:${port}/ok`
    });
    assert.equal(okRes.ok, true);
    assert.equal(lastReq.method, 'POST');
    assert.equal(lastReq.auth, 'Bearer scx-99999-FakeTestKeyAbCdEf123456');
    assert.equal(lastReq.body.title, '测试标题');
    assert.equal(lastReq.body.desp, '**测试正文**');
    assert.deepEqual(lastReq.body.tags, ['测试']);

    const maxOkRes = await sendServerChanMax({
      sendKey: 'scx-99999-FakeTestKeyAbCdEf123456',
      title: 'Max成功测试',
      desp: '内容',
      endpointOverride: `http://127.0.0.1:${port}/max-ok`
    });
    assert.equal(maxOkRes.ok, true);
    assert.equal(maxOkRes.data.pushid, '627415');

    const failRes = await sendServerChanMax({
      sendKey: 'scx-99999-FakeTestKeyAbCdEf123456',
      title: '失败测试',
      desp: '内容',
      endpointOverride: `http://127.0.0.1:${port}/fail`
    });
    assert.equal(failRes.ok, false);
    assert.equal(failRes.error, 'bad sendkey');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('formatDailyPicksMarkdown renders unified resonance picks and favorite save summary', () => {
  const msg = formatDailyPicksMarkdown({
    todayDate: '2026-12-30',
    scheduleTime: '09:12',
    signalDate: '2026-12-29',
    multiHorizonDate: '2026-12-29',
    regimeLabel: '震荡轮动承接',
    favoriteSaveSummary: '20261230推送(3只)（新增3只）',
    unifiedPicks: {
      portfolioWeights: { short: 0.30, mid: 0.35, long: 0.35 },
      resonancePicks: [{
        code: '605499', name: '东鹏饮料', isResonance: true, sourceTag: '12Y+WFO共振', price: 115.51,
        unified: {
          unifiedScore: 84.5,
          executionPlan: {
            limitBid: 114.35, targetPrice: 120.07, invalidationPrice: 102.92,
            riskSizing: { qty: 200, limitingConstraint: 'slot-cap' },
            spaceRR: { rrToNearest: 1.5 }
          },
          hardBlocks: [],
          softWarnings: []
        }
      }],
      byHorizon: {
        short: [{
          code: '605499', name: '东鹏饮料', isResonance: true, sourceTag: '12Y+WFO共振', price: 115.51,
          unified: { unifiedScore: 84.5, executionPlan: { limitBid: 114.35, targetPrice: 120.07, invalidationPrice: 102.92 } }
        }],
        mid: [],
        long: []
      }
    }
  });
  assert.match(msg.title, /每日统一推股/);
  assert.match(msg.desp, /20261230推送\(3只\)/);
  assert.match(msg.desp, /核心共振标的/);
  assert.match(msg.desp, /12Y\+WFO共振/);
  assert.match(msg.desp, /30\/35\/35/);
  assert.match(msg.desp, /09:12（北京时间）/);
  assert.match(msg.desp, /今日速览/);
});

test('normalizePushConfig and savePushConfig support legacy hydration, add/edit/delete, dedupe, and validation', async () => {
  const legacy = normalizePushConfig({
    enabled: true,
    provider: 'serverchan-turbo',
    sendKey: 'SCT123456LegacyKeyAbCdEf',
    scheduleTime: '09:00',
    weekdaysOnly: true
  });
  assert.equal(legacy.sendKeys.length, 1);
  assert.equal(legacy.sendKeys[0].sendKey, 'SCT123456LegacyKeyAbCdEf');
  assert.equal(legacy.sendKeys[0].provider, 'serverchan-turbo');
  assert.equal(legacy.activeSendKeys.length, 1);
  assert.equal(inferProviderFromKey('scx-99999-FakeMaxKey123456'), 'serverchan-max');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-stock-pushcfg-'));
  const oldEnv = process.env.SERVERCHAN_MAX_KEY;
  delete process.env.SERVERCHAN_MAX_KEY;
  try {
    // Reject invalid key
    const bad = await savePushConfig(tmpDir, {
      sendKeys: [{ id: 'bad', name: '错误通道', sendKey: 'not-a-valid-key', enabled: true }]
    });
    assert.equal(bad.ok, false);
    assert.match(bad.error, /无效/);

    // Reject bad time
    const badTime = await savePushConfig(tmpDir, { scheduleTime: '25:99', sendKeys: [] });
    assert.equal(badTime.ok, false);

    // Add 2 keys (+ duplicate dedupe)
    const r1 = await savePushConfig(tmpDir, {
      enabled: true,
      scheduleTime: '09:15',
      weekdaysOnly: true,
      autoSaveFavorites: true,
      sendKeys: [
        { id: 'k1', name: '主微信', sendKey: 'SCT123456MainKeyAbCdEf12', enabled: true },
        { id: 'k2', name: '备用Max', sendKey: 'scx-12345-BackupMaxKey12', enabled: false },
        { id: 'k3', name: '重复', sendKey: 'SCT123456MainKeyAbCdEf12', enabled: true }
      ]
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.config.sendKeys.length, 2);
    assert.equal(r1.config.activeSendKeys.length, 1);
    assert.equal(r1.config.scheduleTime, '09:15');
    assert.equal(r1.config.sendKey, 'SCT123456MainKeyAbCdEf12');

    // Edit & enable 2nd key
    const r2 = await savePushConfig(tmpDir, {
      ...r1.config,
      sendKeys: [
        { id: 'k1', name: '主微信-改', sendKey: 'SCT123456MainKeyAbCdEf12', enabled: true },
        { id: 'k2', name: '备用Max', sendKey: 'scx-12345-BackupMaxKey12', enabled: true }
      ]
    });
    assert.equal(r2.ok, true);
    const reloaded = loadPushConfig(tmpDir);
    assert.equal(reloaded.sendKeys[0].name, '主微信-改');
    assert.equal(reloaded.activeSendKeys.length, 2);

    // Delete all keys
    const r3 = await savePushConfig(tmpDir, { ...reloaded, sendKeys: [] });
    assert.equal(r3.ok, true);
    assert.equal(r3.config.sendKeys.length, 0);
    assert.equal(r3.config.activeSendKeys.length, 0);
    assert.equal(r3.config.sendKey, '');
  } finally {
    if (oldEnv !== undefined) process.env.SERVERCHAN_MAX_KEY = oldEnv;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('sendPushToAllActive returns error cleanly when no enabled keys exist', async () => {
  const emptyRes = await sendPushToAllActive({ activeSendKeys: [], sendKey: '' }, { title: 't', desp: 'd' });
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.sentCount, 0);

  // When all keys are disabled, activeSendKeys is [] and sendPushToAllActive MUST NOT fall back to sendKey
  const disabledCfg = normalizePushConfig({
    enabled: true,
    scheduleTime: '09:12',
    sendKeys: [{ id: 'k1', name: '禁用通道', sendKey: 'SCT123456DisabledKeyAbCd', enabled: false }]
  });
  assert.equal(disabledCfg.activeSendKeys.length, 0);
  assert.equal(disabledCfg.sendKey, '');
  const disRes = await sendPushToAllActive(disabledCfg, { title: 't', desp: 'd' });
  assert.equal(disRes.ok, false);
  assert.equal(disRes.sentCount, 0);

  // Corrupt push-config.json falls back cleanly to .bak
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-stock-pushcfg-bak-'));
  try {
    const cfgPath = path.join(tmpDir, 'data', 'push-config.json');
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
    fs.writeFileSync(cfgPath, '{bad json', 'utf8');
    fs.writeFileSync(`${cfgPath}.bak`, JSON.stringify({
      enabled: true,
      scheduleTime: '09:18',
      sendKeys: [{ id: 'b1', name: '备份通道', sendKey: 'SCT123456BackupKeyAbCdEf', enabled: true }]
    }), 'utf8');
    const recovered = loadPushConfig(tmpDir);
    assert.equal(recovered.scheduleTime, '09:18');
    assert.equal(recovered.sendKeys[0].name, '备份通道');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // formatDailyPicksMarkdown tolerates item.morning without facts array
  const md = formatDailyPicksMarkdown({
    todayDate: '2026-12-31',
    unifiedPicks: {
      byHorizon: {
        short: [{ code: '000001', name: '测试', morning: { status: '等待盘中确认' }, unified: { unifiedScore: 70, executionPlan: {} } }],
        mid: [],
        long: []
      }
    }
  });
  assert.match(md.desp, /等待盘中确认/);
});

test('extractPushResultMeta, appendPushHistory, and loadPushHistory archive rich records and merge legacy logs', async () => {
  const turboMeta = extractPushResultMeta({ code: 0, data: { pushid: '123456', readkey: 'SCTRK789' } }, 'sct');
  assert.equal(turboMeta.pushid, '123456');
  assert.equal(turboMeta.url, 'https://sct.ftqq.com/readpush?id=123456&readkey=SCTRK789&mtm_campaign=readpush');

  const maxMeta = extractPushResultMeta({ pushid: '627415' }, 'scx');
  assert.equal(maxMeta.pushid, '627415');
  assert.equal(maxMeta.url, 'https://max.ft07.com/');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-stock-pushhist-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'logs'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'logs', 'daily-morning-push.log'),
      [
        JSON.stringify({ at: '2026-12-29T01:00:00.000Z', status: 'sent', provider: 'serverchan-turbo', keyMasked: 'SCT123...CShT', todayDate: '2026-12-29', signalDate: '2026-12-28', statusCode: 200, responseCode: 0 }),
        JSON.stringify({ at: '2026-12-29T02:00:00.000Z', status: 'favorites-only', todayDate: '2026-12-29', favoritesSummary: '20261229推送(3只)' })
      ].join('\n') + '\n',
      'utf8'
    );
    await appendPushHistory(tmpDir, {
      at: '2026-12-30T00:30:00.000Z',
      status: 'favorites-only',
      source: 'morning-push',
      title: '【不应显示】仅收藏记录',
      desp: '应被过滤'
    });
    await appendPushHistory(tmpDir, {
      at: '2026-12-30T01:00:00.000Z',
      status: 'sent',
      source: 'morning-push',
      title: '【每日统一推股】2026-12-30',
      short: '共振:1',
      desp: '### 核心共振\n- `605499` **东鹏饮料**',
      channels: [{ name: '主微信', keyMasked: 'SCT123...CShT', ok: true, pushid: '123456', readkey: 'SCTRK789', url: turboMeta.url }],
      url: turboMeta.url
    });
    const list = loadPushHistory(tmpDir);
    assert.equal(list.length, 2);
    assert.equal(list.some(r => r.status === 'favorites-only'), false);
    assert.equal(list[0].title, '【每日统一推股】2026-12-30');
    assert.equal(list[0].url, turboMeta.url);
    assert.equal(list[0].localUrl, undefined);
    assert.equal(list[1].source, 'legacy-log');
    assert.equal(list[1].todayDate, '2026-12-29');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
