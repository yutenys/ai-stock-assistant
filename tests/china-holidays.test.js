const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  CACHE_REL_PATH,
  parseNateScarletHolidayJson,
  parseTimorHolidayJson,
  loadCachedChinaHolidays,
  refreshChinaHolidays
} = require('../lib/china-holidays');
const {
  isTradingDay,
  getHolidayInfo,
  resetDynamicHolidayClosures
} = require('../lib/trade-time');

const NATE_2028_FIXTURE = {
  year: 2028,
  days: [
    { name: '元旦', date: '2028-01-01', isOffDay: true },
    { name: '元旦', date: '2028-01-02', isOffDay: true },
    { name: '元旦', date: '2028-01-03', isOffDay: true },
    { name: '春节', date: '2028-01-26', isOffDay: true },
    { name: '春节', date: '2028-01-27', isOffDay: true },
    { name: '春节', date: '2028-01-28', isOffDay: true },
    // 调休周末工作日：必须忽略，A股周六周日依然休市
    { name: '春节', date: '2028-01-29', isOffDay: false },
    { name: '劳动节', date: '2028-05-01', isOffDay: true }
  ]
};

const TIMOR_2028_FIXTURE = {
  code: 0,
  holiday: {
    '01-01': { holiday: true, name: '元旦', date: '2028-01-01' },
    '01-02': { holiday: true, name: '元旦', date: '2028-01-02' },
    '01-03': { holiday: true, name: '元旦', date: '2028-01-03' },
    '01-26': { holiday: true, name: '春节', date: '2028-01-26' },
    '01-27': { holiday: true, name: '春节', date: '2028-01-27' },
    '01-29': { holiday: false, name: '春节后补班', date: '2028-01-29' }
  }
};

test('parseNateScarletHolidayJson 合并连续假期并忽略调休补班和残缺数据', () => {
  const parsed = parseNateScarletHolidayJson(2028, NATE_2028_FIXTURE);
  assert.ok(parsed);
  assert.equal(parsed.source, 'holiday-cn');
  assert.deepEqual(parsed.ranges, [
    ['01-01', '01-03', '元旦'],
    ['01-26', '01-28', '春节'],
    ['05-01', '05-01', '劳动节']
  ]);
  assert.equal(parseNateScarletHolidayJson(2028, { days: [{ name: '元旦', date: '2028-01-01', isOffDay: true }] }), null);
});

test('parseTimorHolidayJson 合并连续假期并拒绝非零 code', () => {
  const parsed = parseTimorHolidayJson(2028, TIMOR_2028_FIXTURE);
  assert.ok(parsed);
  assert.equal(parsed.source, 'timor');
  assert.deepEqual(parsed.ranges, [
    ['01-01', '01-03', '元旦'],
    ['01-26', '01-27', '春节']
  ]);
  assert.equal(parseTimorHolidayJson(2028, { code: 1, holiday: TIMOR_2028_FIXTURE.holiday }), null);
});

test('refreshChinaHolidays 支持主源写入缓存、备源回退且调休周末仍休市', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'china-holidays-test-'));
  try {
    resetDynamicHolidayClosures();
    const res1 = await refreshChinaHolidays(tmpRoot, {
      years: [2028],
      force: true,
      fetchJson: async (url) => {
        if (url.includes('holiday-cn')) return NATE_2028_FIXTURE;
        throw new Error('should not hit fallback');
      }
    });
    assert.equal(res1.ok, true);
    assert.deepEqual(res1.refreshedYears, [2028]);
    assert.ok(fs.existsSync(path.join(tmpRoot, CACHE_REL_PATH)));
    assert.equal(isTradingDay('2028-01-03'), false);
    assert.equal(getHolidayInfo('2028-01-03').holidayName, '元旦');
    // 2028-01-29 为周六（调休补班），A股必须休市
    assert.equal(isTradingDay('2028-01-29'), false);
    assert.equal(isTradingDay('2028-01-04'), true);

    // 清空内存后从本地缓存恢复
    resetDynamicHolidayClosures();
    assert.equal(isTradingDay('2028-01-04'), null);
    const loaded = loadCachedChinaHolidays(tmpRoot);
    assert.deepEqual(loaded.loadedYears, [2028]);
    assert.equal(isTradingDay('2028-01-04'), true);

    // 主源失败时自动回退到 Timor 备源
    resetDynamicHolidayClosures();
    const res2 = await refreshChinaHolidays(tmpRoot, {
      years: [2028],
      force: true,
      fetchJson: async (url) => {
        if (url.includes('holiday-cn')) throw new Error('primary down');
        return TIMOR_2028_FIXTURE;
      }
    });
    assert.equal(res2.ok, true);
    assert.deepEqual(res2.refreshedYears, [2028]);
    assert.equal(isTradingDay('2028-01-26'), false);
    assert.equal(isTradingDay('2028-01-29'), false);
    assert.equal(isTradingDay('2028-01-04'), true);
  } finally {
    resetDynamicHolidayClosures();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('非闰年 02-28 与 03-01 连续合并且拒绝 2029-02-29，支持 .bak 备份恢复', () => {
  const nonLeap = parseNateScarletHolidayJson(2029, {
    year: 2029,
    days: [
      { name: '春节', date: '2029-02-27', isOffDay: true },
      { name: '春节', date: '2029-02-28', isOffDay: true },
      { name: '春节', date: '2029-02-29', isOffDay: true },
      { name: '春节', date: '2029-03-01', isOffDay: true },
      { name: '春节', date: '2029-03-02', isOffDay: true },
      { name: '劳动节', date: '2029-05-01', isOffDay: true }
    ]
  });
  assert.ok(nonLeap);
  assert.deepEqual(nonLeap.ranges, [
    ['02-27', '03-02', '春节'],
    ['05-01', '05-01', '劳动节']
  ]);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'china-holidays-bak-'));
  try {
    const cacheFile = path.join(tmpRoot, CACHE_REL_PATH);
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, '{corrupt json', 'utf8');
    fs.writeFileSync(`${cacheFile}.bak`, JSON.stringify({ years: { 2029: nonLeap.ranges }, meta: {}, updatedAt: '2029-01-01T00:00:00.000Z' }), 'utf8');
    const loaded = loadCachedChinaHolidays(tmpRoot);
    assert.deepEqual(loaded.loadedYears, [2029]);
    assert.equal(isTradingDay('2029-03-01'), false);
  } finally {
    resetDynamicHolidayClosures();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
