'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadFiles } = require('../lib/user-state-store');
const {
  formatDateLabelPrefix,
  formatPushLabelName,
  buildDailyFavoriteStocks,
  mergeDailyPicksIntoUserState,
  saveDailyPicksToFavorites
} = require('../lib/daily-push-favorites');

const SAMPLE_PAYLOAD = {
  todayDate: '2026-12-30',
  signalDate: '2026-12-29',
  multiHorizonDate: '2026-12-29',
  regimeLabel: '震荡轮动承接',
  nowIso: '2026-12-30T01:00:00.000Z',
  cycleSession: {
    '1': [{ code: '605499', name: '东鹏饮料', price: 115.51, bid: 114.35, weight: 20, flowVote: -1 }],
    '20': [],
    '60': [{ code: '603198', name: '迎驾贡酒', price: 46.60, bid: 47.53, weight: 9.5 }]
  },
  multiHorizonPicks: {
    short: [
      { code: '605499', name: '东鹏饮料', rawScore: 1.4, plan: { score: 82, entryReferencePrice: 115.51, entryLow: 114.35, entryHigh: 116.4, targetPrice: 121.29, invalidationPrice: 103.96, limitTakeProfitPct: 0.05, stopLossPct: 0.1, holdDays: 5 } },
      { code: '000001', name: '平安银行', rawScore: 1.1, plan: { score: 75, entryReferencePrice: 12.0, entryLow: 11.88, entryHigh: 12.10, targetPrice: 12.60, invalidationPrice: 10.80, limitTakeProfitPct: 0.05, stopLossPct: 0.1, holdDays: 5 } }
    ],
    mid: [
      { code: '603198', name: '迎驾贡酒', rawScore: 1.2, plan: { score: 80, entryReferencePrice: 46.60, entryLow: 46.0, entryHigh: 47.0, targetPrice: 51.0, invalidationPrice: 43.0, holdDays: 15 } }
    ],
    long: []
  }
};

test('formatPushLabelName converts YYYY-MM-DD to YYYYMMDD推送 and buildDailyFavoriteStocks consolidates & dedupes across horizons', () => {
  assert.equal(formatDateLabelPrefix('2026-12-30'), '1230');
  assert.equal(formatPushLabelName('2026-12-30'), '20261230推送');
  const built = buildDailyFavoriteStocks(SAMPLE_PAYLOAD);
  assert.deepEqual(built.groups.map(g => g.name), ['20261230推送']);
  const group = built.groups[0];
  assert.equal(group.stocks.length, 3); // 605499, 000001, 603198 (603198 deduped across mid+long)
  const dp = group.stocks.find(s => s.code === '605499');
  assert.equal(dp.type, '统一共振(12Y+WFO)');
  assert.match(dp.reason, /短线·12Y\+WFO共振/);
  assert.equal(dp.holdingPeriod, '短期');
  assert.equal(dp.favoriteBasePrice, 115.51);
  assert.equal(dp.pinned, false);

  const yj = group.stocks.find(s => s.code === '603198');
  assert.equal(yj.holdingPeriod, '中期/长期');
  assert.deepEqual(yj.favoriteEntrySnapshot.horizonKeys, ['mid', 'long']);
  assert.deepEqual(yj.favoriteEntrySnapshot.horizonLabels, ['中线', '长线']);
  assert.match(yj.reason, /中线\/长线/);

  const emptyBuilt = buildDailyFavoriteStocks({
    todayDate: '2026-12-30',
    cycleSession: { '1': [], '20': [], '60': [] },
    multiHorizonPicks: { short: [], mid: [], long: [] }
  });
  assert.deepEqual(emptyBuilt.groups, []);
});

test('mergeDailyPicksIntoUserState preserves existing labels/stocks and is strictly idempotent', () => {
  const existing = {
    schemaVersion: 3,
    updatedAt: '2026-12-29T08:00:00.000Z',
    revision: 10,
    activeLabel: '1229-短线',
    portfolio: [{ code: '600519' }],
    simulatedTrades: [],
    removedFavoriteEvents: [],
    labelSorts: {},
    labels: [
      {
        name: '1229-短线',
        stocks: [{ code: '600519', name: '贵州茅台', favoriteBasePrice: 1500, favoriteAddedAt: '2026-12-29T01:00:00.000Z', pinned: true }]
      },
      {
        name: '20261230推送',
        stocks: [{ code: '605499', name: '东鹏饮料', favoriteBasePrice: 110.0, favoriteAddedAt: '2026-12-30T00:10:00.000Z', pinned: true }]
      }
    ]
  };

  const first = mergeDailyPicksIntoUserState(existing, SAMPLE_PAYLOAD);
  assert.equal(first.changed, true);
  assert.equal(first.state.revision, 11);
  assert.equal(first.addedCount, 2); // 000001 + 603198 into 20261230推送
  assert.equal(first.skippedCount, 1); // 605499 skipped
  assert.equal(first.state.activeLabel, '1229-短线');
  assert.deepEqual(first.state.portfolio, [{ code: '600519' }]);

  // Existing label untouched
  const l1229 = first.state.labels.find(l => l.name === '1229-短线');
  assert.equal(l1229.stocks[0].code, '600519');
  assert.equal(l1229.stocks[0].pinned, true);

  // Existing stock inside 20261230推送 untouched
  const lToday = first.state.labels.find(l => l.name === '20261230推送');
  const oldDp = lToday.stocks.find(s => s.code === '605499');
  assert.equal(oldDp.favoriteBasePrice, 110.0);
  assert.equal(oldDp.favoriteAddedAt, '2026-12-30T00:10:00.000Z');
  assert.equal(oldDp.pinned, true);

  // Second run must be a pure no-op
  const second = mergeDailyPicksIntoUserState(first.state, SAMPLE_PAYLOAD);
  assert.equal(second.changed, false);
  assert.equal(second.addedCount, 0);
  assert.equal(second.state.revision, 11);
});

test('saveDailyPicksToFavorites round-trips via loadFiles/saveFiles with evidence splitting', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-stock-fav-'));
  try {
    const r1 = await saveDailyPicksToFavorites(tmpDir, SAMPLE_PAYLOAD);
    assert.equal(r1.saved, true);
    assert.deepEqual(r1.addedLabels, ['20261230推送']);
    assert.equal(r1.addedCount, 3);

    const stateFile = path.join(tmpDir, 'data', 'user-state.json');
    const evidenceFile = path.join(tmpDir, 'data', 'user-favorite-evidence.json');
    assert.equal(fs.existsSync(stateFile), true);
    assert.equal(fs.existsSync(evidenceFile), true);

    const loaded = await loadFiles(stateFile, evidenceFile);
    assert.equal(loaded.missingEvidence, 0);
    const todayLabel = loaded.value.labels.find(l => l.name === '20261230推送');
    assert.equal(todayLabel.stocks.length, 3);
    assert.equal(todayLabel.stocks[0].favoriteEntrySnapshot.isResonance, true);
    assert.equal(todayLabel.stocks[0].referenceAdjustment, 'none');
    assert.equal(todayLabel.stocks[0].favoriteEntrySnapshot.adjustment, 'none');
    assert.equal(todayLabel.stocks[0].favoriteEntrySnapshot.sourceType, 'recommendation');
    assert.ok(todayLabel.stocks[0].favoriteEntrySnapshot.modelVersion);
    assert.ok(todayLabel.stocks[0].favoriteEntrySnapshot.favoriteEventId);

    const r2 = await saveDailyPicksToFavorites(tmpDir, SAMPLE_PAYLOAD);
    assert.equal(r2.saved, false);
    assert.equal(r2.addedCount, 0);
    assert.equal(r2.revision, r1.revision);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('queueDailyPicks returns consistent shape and readPushInbox skips corrupt JSON files', async () => {
  const { queueDailyPicks, readPushInbox } = require('../lib/daily-push-favorites');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-stock-inbox-'));
  try {
    const empty = await queueDailyPicks(tmpDir, {
      todayDate: '2026-12-28',
      cycleSession: { '1': [], '20': [], '60': [] },
      multiHorizonPicks: { short: [], mid: [], long: [] }
    });
    assert.equal(empty.saved, true);
    assert.equal(empty.queued, true);
    assert.equal(empty.addedCount, 0);
    assert.deepEqual(empty.labelSummary, []);

    const q1 = await queueDailyPicks(tmpDir, SAMPLE_PAYLOAD);
    assert.equal(q1.saved, true);
    assert.equal(q1.queued, true);
    assert.equal(q1.addedCount, 3);
    assert.equal(q1.skippedCount, 0);

    const q2 = await queueDailyPicks(tmpDir, SAMPLE_PAYLOAD);
    assert.equal(q2.saved, false);
    assert.equal(q2.queued, true);
    assert.equal(q2.addedCount, 0);
    assert.equal(q2.skippedCount, 3);

    fs.writeFileSync(path.join(tmpDir, 'data', 'push-favorites-inbox', '2026-12-29.json'), '{bad json', 'utf8');
    const entries = await readPushInbox(tmpDir);
    assert.equal(entries.length, 2);
    assert.equal(entries[1].date, '2026-12-30');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
