(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TradeTime = api;
})(typeof globalThis === 'object' ? globalThis : this, function() {
  // SSE annual closure notices: https://www.sse.com.cn/disclosure/dealinstruc/closed/
  const closures = {
    2025:[['01-01','01-01','元旦'],['01-28','02-04','春节'],['04-04','04-06','清明节'],['05-01','05-05','劳动节'],
      ['05-31','06-02','端午节'],['10-01','10-08','国庆节']],
    2026:[['01-01','01-03','元旦'],['02-15','02-23','春节'],['04-04','04-06','清明节'],
      ['05-01','05-05','劳动节'],['06-19','06-21','端午节'],['09-25','09-27','中秋节'],['10-01','10-07','国庆节']],
    2027:[['01-01','01-03','元旦'],['02-05','02-13','春节'],['04-03','04-05','清明节'],
      ['05-01','05-05','劳动节'],['06-09','06-09','端午节'],['09-15','09-15','中秋节'],['10-01','10-07','国庆节']]
  };
  const dynamicClosures = Object.create(null);
  function getYearRanges(year) {
    const key = String(year || '');
    return dynamicClosures[key] || closures[key] || null;
  }
  function getSupportedCalendarYears() {
    const set = new Set([...Object.keys(closures), ...Object.keys(dynamicClosures)]);
    return [...set].map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  }
  function mergeHolidayClosures(yearMap, options = {}) {
    if (!yearMap || typeof yearMap !== 'object') return getSupportedCalendarYears();
    const overrideExisting = Boolean(options && options.overrideExisting);
    for (const [year, ranges] of Object.entries(yearMap)) {
      if (!/^\d{4}$/.test(year)) continue;
      if (!overrideExisting && closures[year]) continue;
      if (!Array.isArray(ranges)) continue;
      const normalized = [];
      for (const item of ranges) {
        if (!Array.isArray(item) || item.length < 2) continue;
        const start = String(item[0] || '');
        const end = String(item[1] || '');
        if (!/^\d{2}-\d{2}$/.test(start) || !/^\d{2}-\d{2}$/.test(end) || start > end) continue;
        normalized.push([start, end, String(item[2] || '法定节假日').trim() || '法定节假日']);
      }
      if (normalized.length > 0) dynamicClosures[year] = normalized;
    }
    return getSupportedCalendarYears();
  }
  function resetDynamicHolidayClosures() {
    for (const key of Object.keys(dynamicClosures)) {
      delete dynamicClosures[key];
    }
  }
  function clock(at = Date.now()) {
    const time = typeof at === 'number' ? at : Date.parse(at);
    if (!Number.isFinite(time)) return {date:'', minute:null};
    const date = new Date(time + 8 * 3600000);
    return {date:date.toISOString().slice(0,10), minute:date.getUTCHours()*60+date.getUTCMinutes()};
  }
  function parseValidDate(date) {
    const str = String(date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return null;
    const parsed = new Date(`${str}T00:00:00Z`);
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,10) !== str) return null;
    return { str, parsed };
  }
  function isTradingDay(date) {
    const valid = parseValidDate(date);
    if (!valid) return null;
    if ([0,6].includes(valid.parsed.getUTCDay())) return false;
    const ranges = getYearRanges(valid.str.slice(0,4));
    if (!ranges) return null;
    const mmdd = valid.str.slice(5);
    return !ranges.some(([start,end]) => mmdd >= start && mmdd <= end);
  }
  function getHolidayInfo(date) {
    const valid = parseValidDate(date);
    if (!valid) {
      return { date: String(date || ''), valid: false, isWeekend: false, isHoliday: false, holidayName: '', isTradingDay: null, calendarKnown: false };
    }
    const dow = valid.parsed.getUTCDay();
    const isWeekend = dow === 0 || dow === 6;
    const ranges = getYearRanges(valid.str.slice(0,4));
    const mmdd = valid.str.slice(5);
    const matched = ranges ? ranges.find(([start,end]) => mmdd >= start && mmdd <= end) : null;
    const isHoliday = Boolean(matched);
    const holidayName = matched ? (matched[2] || '法定节假日') : '';
    const open = isWeekend ? false : (!ranges ? null : !isHoliday);
    return { date: valid.str, valid: true, isWeekend, isHoliday, holidayName, isTradingDay: open, calendarKnown: Boolean(ranges) };
  }
  function addDays(dateStr, delta) {
    const time = Date.parse(`${dateStr}T00:00:00Z`);
    if (!Number.isFinite(time)) return null;
    return new Date(time + delta * 86400000).toISOString().slice(0, 10);
  }
  function nextTradingDay(date) {
    const valid = parseValidDate(date);
    if (!valid) return null;
    let time = valid.parsed.getTime();
    for (let i=0;i<370;i++) {
      time += 86400000;
      const next = new Date(time).toISOString().slice(0,10), open = isTradingDay(next);
      if (open === null) return null;
      if (open) return next;
    }
    return null;
  }
  function computeNextPushRun({ scheduleTime = '09:12', tradingDaysOnly = true, nowMs = Date.now() } = {}) {
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(scheduleTime || '').trim());
    const normTime = match ? `${match[1]}:${match[2]}` : '09:12';
    const [hh, mm] = normTime.split(':').map(Number);
    const schedMinute = hh * 60 + mm;
    const calendarYears = getSupportedCalendarYears();
    const { date: today, minute: nowMinute } = clock(nowMs);
    if (!today) {
      return { nextPushDate: null, nextPushTime: '', tradingDaysOnly: Boolean(tradingDaysOnly), skippedHolidays: [], calendarUnknown: true, calendarYears };
    }
    if (!tradingDaysOnly) {
      const nextPushDate = (nowMinute !== null && nowMinute < schedMinute) ? today : addDays(today, 1);
      return {
        nextPushDate,
        nextPushTime: nextPushDate ? `${nextPushDate} ${normTime}` : '',
        tradingDaysOnly: false,
        skippedHolidays: [],
        calendarUnknown: !nextPushDate,
        calendarYears
      };
    }
    const startStep = (nowMinute !== null && nowMinute < schedMinute) ? 0 : 1;
    const skippedHolidays = [];
    for (let step = startStep; step <= 370; step++) {
      const cand = step === 0 ? today : addDays(today, step);
      if (!cand) break;
      const info = getHolidayInfo(cand);
      if (info.isTradingDay === null) {
        return { nextPushDate: null, nextPushTime: '', tradingDaysOnly: true, skippedHolidays, calendarUnknown: true, calendarYears };
      }
      if (info.isTradingDay === true) {
        return { nextPushDate: cand, nextPushTime: `${cand} ${normTime}`, tradingDaysOnly: true, skippedHolidays, calendarUnknown: false, calendarYears };
      }
      if (!info.isWeekend && info.isHoliday) {
        skippedHolidays.push({ date: cand, name: info.holidayName || '法定节假日' });
      }
    }
    return { nextPushDate: null, nextPushTime: '', tradingDaysOnly: true, skippedHolidays, calendarUnknown: true, calendarYears };
  }
  function executionWindow(at = Date.now()) {
    const {date, minute} = clock(at), day = isTradingDay(date);
    const session = day === null ? 'unknown' : !day ? 'holiday' : minute < 570 ? 'preopen'
      : minute < 690 ? 'morning' : minute < 780 ? 'lunch' : minute < 900 ? 'afternoon' : 'closed';
    const tradable = ['morning','afternoon'].includes(session);
    const buyDate = day === null ? null : day && minute < 900 ? date : nextTradingDay(date);
    const sellDate = buyDate ? nextTradingDay(buyDate) : null;
    const labels = {unknown:'交易日历待更新',holiday:'休市',preopen:'开盘前',morning:'上午交易时段',lunch:'午间休市',afternoon:'下午交易时段',closed:'盘后'};
    return {date,session,tradable,buyDate,sellDate,label:labels[session],
      summary:buyDate && sellDate ? `最早买入 ${buyDate}${session === 'lunch' ? ' 13:00后' : ''}；若当日成交，最早卖出 ${sellDate}（T+1）。实际买入顺延，卖出日同步顺延。`
        : '交易日历待更新，最早买卖日期暂无法确认。',
      risk:'当日新买仓位不能当日卖出；止损触发也须等待可卖交易日，存在隔夜跳空风险。'};
  }
  function orderTimeError(order) {
    if (isTradingDay(order.tradeDate) !== true) return '休市或交易日历未确认，不能模拟成交';
    if (order.submittedAt) {
      const timing = executionWindow(order.submittedAt);
      if (!timing.tradable || timing.date !== order.tradeDate) return '仅支持交易日9:30-11:30、13:00-15:00模拟成交';
    }
    return '';
  }
  return {
    clock,
    isTradingDay,
    nextTradingDay,
    executionWindow,
    orderTimeError,
    getHolidayInfo,
    mergeHolidayClosures,
    resetDynamicHolidayClosures,
    getSupportedCalendarYears,
    computeNextPushRun
  };
});
