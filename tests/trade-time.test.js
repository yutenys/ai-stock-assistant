const test = require('node:test');
const assert = require('node:assert/strict');
const {executionWindow,isTradingDay,nextTradingDay,getHolidayInfo,computeNextPushRun,mergeHolidayClosures,resetDynamicHolidayClosures,getSupportedCalendarYears} = require('../lib/trade-time');

test('盘中当日买次交易日卖，盘后下一交易日买再下一日卖', () => {
  const day=executionWindow('2026-09-15T10:00:00+08:00');
  assert.equal(day.tradable,true);
  assert.equal(day.buyDate,'2026-09-15');
  assert.equal(day.sellDate,'2026-09-16');
  const after=executionWindow('2026-09-15T15:00:00+08:00');
  assert.equal(after.tradable,false);
  assert.equal(after.buyDate,'2026-09-16');
  assert.equal(after.sellDate,'2026-09-17');
});

test('北京时间交易时段严格处理开盘午休和收盘边界', () => {
  for (const [time,tradable] of [['09:29:59',false],['09:30:00',true],['11:29:59',true],
    ['11:30:00',false],['12:59:59',false],['13:00:00',true],['14:59:59',true],['15:00:00',false]]) {
    assert.equal(executionWindow(`2026-09-15T${time}+08:00`).tradable,tradable,time);
  }
  const lunch=executionWindow('2026-09-15T12:00:00+08:00');
  assert.equal(lunch.buyDate,'2026-09-15');
  assert.equal(lunch.sellDate,'2026-09-16');
  assert.match(lunch.summary,/13:00/);
  assert.equal(executionWindow('2026-09-15T01:30:00Z').tradable,true);
});

test('T+1跳过周末、节假日和调休周末，未知日历不编造日期', () => {
  assert.equal(executionWindow('2026-09-18T10:00:00+08:00').sellDate,'2026-09-21');
  assert.equal(executionWindow('2026-09-18T16:00:00+08:00').sellDate,'2026-09-22');
  assert.equal(isTradingDay('2026-09-20'),false);
  assert.equal(nextTradingDay('2026-09-24'),'2026-09-28');
  assert.equal(nextTradingDay('2026-09-30'),'2026-10-08');
  assert.equal(isTradingDay('2026-10-10'),false);
  assert.equal(nextTradingDay('2026-12-31'),'2027-01-04');
  assert.equal(isTradingDay('2027-02-05'),false);
  assert.equal(nextTradingDay('2027-02-04'),'2027-02-15');
  assert.equal(nextTradingDay('2027-12-31'),null);
  assert.equal(isTradingDay('2026-02-30'),null);
  assert.equal(executionWindow('2027-01-04T10:00:00+08:00').tradable,true);
  assert.equal(executionWindow('2028-01-04T10:00:00+08:00').tradable,false);
});

test('一年研究跨2025至2026年使用已公告交易日', () => {
  assert.equal(nextTradingDay('2025-09-30'),'2025-10-09');
  assert.equal(nextTradingDay('2025-12-31'),'2026-01-05');
  assert.equal(isTradingDay('2025-02-03'),false);
  assert.equal(isTradingDay('2025-09-29'),true);
  assert.equal(isTradingDay('2024-12-31'),null);
});

test('getHolidayInfo 识别法定节假日名称并保留周末休市规则', () => {
  const newYear = getHolidayInfo('2027-01-01');
  assert.equal(newYear.isHoliday, true);
  assert.equal(newYear.holidayName, '元旦');
  assert.equal(newYear.isWeekend, false);
  assert.equal(newYear.isTradingDay, false);

  const openDay = getHolidayInfo('2027-01-04');
  assert.equal(openDay.isHoliday, false);
  assert.equal(openDay.isWeekend, false);
  assert.equal(openDay.isTradingDay, true);

  const makeupWeekend = getHolidayInfo('2026-10-10');
  assert.equal(makeupWeekend.isWeekend, true);
  assert.equal(makeupWeekend.isTradingDay, false);
});

test('computeNextPushRun 严格跳过周末及中国法定节假日', () => {
  const afterNewYearEve = computeNextPushRun({
    scheduleTime: '09:12',
    tradingDaysOnly: true,
    nowMs: Date.parse('2026-12-31T11:27:00+08:00')
  });
  assert.equal(afterNewYearEve.nextPushTime, '2027-01-04 09:12');
  assert.equal(afterNewYearEve.calendarUnknown, false);
  assert.deepEqual(afterNewYearEve.skippedHolidays, [{ date: '2027-01-01', name: '元旦' }]);

  const beforeNewYearEve = computeNextPushRun({
    scheduleTime: '09:12',
    tradingDaysOnly: true,
    nowMs: Date.parse('2026-12-31T08:30:00+08:00')
  });
  assert.equal(beforeNewYearEve.nextPushTime, '2026-12-31 09:12');
  assert.deepEqual(beforeNewYearEve.skippedHolidays, []);

  const beforeSpringFestival = computeNextPushRun({
    scheduleTime: '09:12',
    tradingDaysOnly: true,
    nowMs: Date.parse('2027-02-04T10:00:00+08:00')
  });
  assert.equal(beforeSpringFestival.nextPushTime, '2027-02-15 09:12');
  assert.ok(beforeSpringFestival.skippedHolidays.some(h => h.date === '2027-02-05' && h.name === '春节'));

  const dailyMode = computeNextPushRun({
    scheduleTime: '09:12',
    tradingDaysOnly: false,
    nowMs: Date.parse('2026-12-31T11:27:00+08:00')
  });
  assert.equal(dailyMode.nextPushTime, '2027-01-01 09:12');
  assert.deepEqual(dailyMode.skippedHolidays, []);
});

test('mergeHolidayClosures 可动态扩展未来年份且不覆盖内置年份', () => {
  try {
    mergeHolidayClosures({
      2026: [['01-05', '01-05', '错误覆盖']],
      2028: [['01-01', '01-03', '元旦'], ['01-26', '02-01', '春节']]
    });
    assert.equal(isTradingDay('2026-01-05'), true);
    assert.equal(isTradingDay('2028-01-03'), false);
    assert.equal(getHolidayInfo('2028-01-03').holidayName, '元旦');
    assert.equal(isTradingDay('2028-01-04'), true);
    assert.ok(getSupportedCalendarYears().includes(2028));
  } finally {
    resetDynamicHolidayClosures();
  }
  assert.equal(isTradingDay('2028-01-04'), null);
});

test('nextTradingDay 拒绝非法日期且 computeNextPushRun 覆盖节假日/未知日历当日早间', () => {
  assert.equal(nextTradingDay('2026-02-30'), null);
  const holidayMorning = computeNextPushRun({
    scheduleTime: '09:12',
    tradingDaysOnly: true,
    nowMs: Date.parse('2027-01-01T08:30:00+08:00')
  });
  assert.equal(holidayMorning.nextPushTime, '2027-01-04 09:12');
  assert.deepEqual(holidayMorning.skippedHolidays, [{ date: '2027-01-01', name: '元旦' }]);

  const unknownMorning = computeNextPushRun({
    scheduleTime: '09:12',
    tradingDaysOnly: true,
    nowMs: Date.parse('2024-12-31T08:30:00+08:00')
  });
  assert.equal(unknownMorning.calendarUnknown, true);
  assert.equal(unknownMorning.nextPushTime, '');
});
