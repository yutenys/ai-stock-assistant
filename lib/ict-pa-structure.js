'use strict';

/**
 * 零未来函数 ICT + Price Action 结构分析、成本校正空间/盈亏比、
 * 双上限风险定仓、连亏冷静期、滚动回撤降档与 S14 九行复盘台账模块。
 *
 * 严格约束：所有时间序列分析函数仅访问 bars[0..i]，绝不引用任何 k > i 数据。
 */

const finite = v => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const positive = v => {
  const n = finite(v);
  return n !== null && n > 0 ? n : null;
};

const round4 = v => (Number.isFinite(v) ? Math.round(v * 10000) / 10000 : null);
const round2 = v => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);

function normBar(b) {
  if (!b) return null;
  if (Array.isArray(b)) {
    return { date: b[0], open: b[1], close: b[2], high: b[3], low: b[4], volume: b[5] };
  }
  return b;
}

function computeMedian(values) {
  if (!values || values.length === 0) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function meanOf(bars, endIdx, count, field) {
  const start = Math.max(0, endIdx - count + 1);
  if (endIdx < start) return null;
  let sum = 0;
  let n = 0;
  for (let k = start; k <= endIdx; k++) {
    const b = normBar(bars[k]);
    const val = finite(b?.[field]);
    if (val !== null) {
      sum += val;
      n++;
    }
  }
  return n > 0 ? sum / n : null;
}

function computeAtr(bars, i, period = 10) {
  const start = Math.max(0, i - period + 1);
  let sum = 0;
  let n = 0;
  for (let k = start; k <= i; k++) {
    const cur = normBar(bars[k]);
    if (!cur) continue;
    const h = positive(cur.high);
    const l = positive(cur.low);
    const prevC = k > 0 ? positive(normBar(bars[k - 1])?.close) : null;
    if (!h || !l || h < l) continue;
    const tr = prevC
      ? Math.max(h - l, Math.abs(h - prevC), Math.abs(l - prevC))
      : h - l;
    sum += tr;
    n++;
  }
  return n > 0 ? sum / n : null;
}

function computeClv3Zone(bar, prevClose = null) {
  const b = normBar(bar);
  const h = finite(b?.high);
  const l = finite(b?.low);
  const c = finite(b?.close);
  if (h === null || l === null || c === null || h < l) {
    return { clv01: null, clvZone: 'invalid', adjacentBullConfirm: false, adjacentBearConfirm: false };
  }
  const range = h - l;
  if (range <= 0) {
    // A11/A12: 一字板或平盘高等于低时显式返回 null，绝不强转为 0
    return { clv01: null, clvZone: 'flat', adjacentBullConfirm: false, adjacentBearConfirm: false };
  }
  const clv01 = (c - l) / range;
  const clvZone = clv01 >= 2 / 3 ? 'upper' : clv01 <= 1 / 3 ? 'lower' : 'neutral';
  const pc = positive(prevClose);
  const adjacentBullConfirm = pc !== null && c > pc && clv01 >= 2 / 3;
  const adjacentBearConfirm = pc !== null && c < pc && clv01 <= 1 / 3;
  return {
    clv01: round4(clv01),
    clvZone,
    adjacentBullConfirm,
    adjacentBearConfirm
  };
}

function getIsoWeekKey(dateStr) {
  if (!dateStr || typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((dt - yearStart) / 86400000) + 1) / 7);
  return `${dt.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function computePriorWeekLevels(bars, i) {
  // 严格仅使用 bars[0..i-1]：优先取上一个已完成自然周，否则回退前 5 个交易日窗口
  const curWeek = getIsoWeekKey(normBar(bars[i])?.date);
  if (curWeek) {
    let prevWeek = null;
    let pwh = -Infinity;
    let pwl = Infinity;
    let count = 0;
    for (let k = i - 1; k >= 0; k--) {
      const bk = normBar(bars[k]);
      const wk = getIsoWeekKey(bk?.date);
      if (!wk || wk === curWeek) continue;
      if (prevWeek === null) prevWeek = wk;
      if (wk !== prevWeek) break;
      const h = positive(bk?.high);
      const l = positive(bk?.low);
      if (h !== null && h > pwh) pwh = h;
      if (l !== null && l < pwl) pwl = l;
      count++;
    }
    if (count > 0 && Number.isFinite(pwh) && Number.isFinite(pwl)) {
      return { pwh: round4(pwh), pwl: round4(pwl), source: 'prior-calendar-week' };
    }
  }
  const start = Math.max(0, i - 5);
  let pwh = -Infinity;
  let pwl = Infinity;
  let count = 0;
  for (let k = start; k < i; k++) {
    const bk = normBar(bars[k]);
    const h = positive(bk?.high);
    const l = positive(bk?.low);
    if (h !== null && h > pwh) pwh = h;
    if (l !== null && l < pwl) pwl = l;
    count++;
  }
  if (count > 0 && Number.isFinite(pwh) && Number.isFinite(pwl)) {
    return { pwh: round4(pwh), pwl: round4(pwl), source: 'prior-5-bars' };
  }
  return { pwh: null, pwl: null, source: 'none' };
}

function detectSupportFatigue(bars, i, swingLow20, zoneTol) {
  if (!positive(swingLow20) || !positive(zoneTol) || i < 5) {
    return { supportTouchCount: 0, bounceCompression: false, supportFatigue: false, touchBounces: [] };
  }
  const start = Math.max(0, i - 20);
  const threshold = swingLow20 + zoneTol;
  const touches = [];
  let inTouch = false;
  let lastTouchIdx = -1;
  for (let k = start; k < i; k++) {
    const l = positive(normBar(bars[k])?.low);
    if (l === null) continue;
    const near = l <= threshold;
    if (near && !inTouch) {
      touches.push(k);
      inTouch = true;
      lastTouchIdx = k;
    } else if (near && inTouch) {
      // 同一波触底只计一次；若连续贴底超过 2 日，更新最低触点
      if (l < (positive(normBar(bars[lastTouchIdx])?.low) || Infinity)) {
        touches[touches.length - 1] = k;
        lastTouchIdx = k;
      }
    } else if (!near) {
      inTouch = false;
    }
  }
  // 计算每次触底至下一次触底前（或当前 i 前）的最大反弹幅度
  const touchBounces = [];
  for (let t = 0; t < touches.length; t++) {
    const idx = touches[t];
    const nextIdx = t + 1 < touches.length ? touches[t + 1] : i;
    const touchLow = positive(normBar(bars[idx])?.low) || swingLow20;
    let peak = touchLow;
    for (let k = idx + 1; k <= nextIdx; k++) {
      const h = positive(normBar(bars[k])?.high);
      if (h !== null && h > peak) peak = h;
    }
    touchBounces.push(touchLow > 0 ? (peak - touchLow) / touchLow : 0);
  }
  let bounceCompression = false;
  if (touchBounces.length >= 3) {
    const first = touchBounces[0];
    const last = touchBounces[touchBounces.length - 1];
    // 后段反弹明显弱于首轮，或连续衰减（至少后两次均低于前一次最大值）
    const mid = touchBounces[touchBounces.length - 2];
    bounceCompression = (first > 0 && last < first * 0.72) && (last <= mid * 1.05);
  }
  const supportTouchCount = touches.length;
  const supportFatigue = supportTouchCount >= 4 && bounceCompression;
  return {
    supportTouchCount,
    bounceCompression,
    supportFatigue,
    touchBounces: touchBounces.map(v => round4(v))
  };
}

function detectCausalFvgs(bars, i, lookback = 15) {
  const curBar = normBar(bars[i]);
  const curClose = positive(curBar?.close);
  const curLow = positive(curBar?.low);
  const curHigh = positive(curBar?.high);
  const start = Math.max(2, i - lookback);

  let activeBullFvg = null;
  let inBullFvg = false;
  let nearestOverheadBearFvg = null;
  let ifvgReclaimed = false;

  for (let k = start; k <= i; k++) {
    const b0 = normBar(bars[k - 2]);
    const b2 = normBar(bars[k]);
    const h0 = positive(b0?.high);
    const l0 = positive(b0?.low);
    const h2 = positive(b2?.high);
    const l2 = positive(b2?.low);
    if (!h0 || !l0 || !h2 || !l2) continue;

    // 看涨 FVG: bars[k].low > bars[k-2].high
    if (l2 > h0) {
      const fvgLow = h0;
      const fvgHigh = l2;
      let filled = false;
      for (let m = k + 1; m <= i; m++) {
        const mc = positive(normBar(bars[m])?.close);
        if (mc !== null && mc < fvgLow) {
          filled = true;
          break;
        }
      }
      if (!filled) {
        activeBullFvg = {
          low: round4(fvgLow),
          high: round4(fvgHigh),
          mid: round4((fvgLow + fvgHigh) / 2),
          formedAtIndex: k,
          date: b2.date || null
        };
      }
    }

    // 看跌 FVG: bars[k].high < bars[k-2].low
    if (h2 < l0) {
      const fvgLow = h2;
      const fvgHigh = l0;
      let mitigated = false;
      for (let m = k + 1; m <= i; m++) {
        const mc = positive(normBar(bars[m])?.close);
        if (mc !== null && mc > fvgHigh) {
          mitigated = true;
          // IFVG: 近 5 日内形成/或今日收盘收回该看跌 FVG 上沿之上
          if (m === i && k >= i - 5 && curClose !== null && curClose > fvgHigh) {
            ifvgReclaimed = true;
          }
          break;
        }
      }
      if (!mitigated && curClose !== null && fvgLow > curClose) {
        if (!nearestOverheadBearFvg || fvgLow < nearestOverheadBearFvg.low) {
          nearestOverheadBearFvg = {
            low: round4(fvgLow),
            high: round4(fvgHigh),
            mid: round4((fvgLow + fvgHigh) / 2),
            formedAtIndex: k,
            date: b2.date || null
          };
        }
      }
    }
  }

  if (activeBullFvg && curLow !== null && curClose !== null) {
    // 低点回踩进看涨 FVG 区间且收盘守住下沿
    if (curLow <= activeBullFvg.high && curClose >= activeBullFvg.low && curHigh >= activeBullFvg.low) {
      inBullFvg = true;
    }
  }

  return {
    activeBullFvg,
    inBullFvg,
    overheadBearFvg: nearestOverheadBearFvg,
    ifvgReclaimed
  };
}

/**
 * 零未来函数单根 K 线 ICT+PA 结构分析。
 * @param {Array<Object>} bars 按时间升序排列的 K 线数组
 * @param {number} i 当前决策下标（仅允许读取 bars[0..i]）
 * @param {Object} [opts]
 * @returns {Object|null}
 */
function analyzeIctPaStructure(bars, i, opts = {}) {
  if (!Array.isArray(bars) || i < 1 || i >= bars.length) return null;
  const cur = normBar(bars[i]);
  const prev = normBar(bars[i - 1]);
  const open = positive(cur?.open);
  const high = positive(cur?.high);
  const low = positive(cur?.low);
  const close = positive(cur?.close);
  const prevClose = positive(prev?.close);
  const pdh = positive(prev?.high);
  const pdl = positive(prev?.low);
  if (!open || !high || !low || !close || !pdh || !pdl) return null;

  const { clv01, clvZone, adjacentBullConfirm, adjacentBearConfirm } = computeClv3Zone(cur, prevClose);
  const atr10 = computeAtr(bars, i, opts.atrPeriod || 10) || Math.max(high - low, close * 0.02);
  const zoneTol = Math.max(close * 0.004, atr10 * 0.35);

  // 严格用 bars[0..i-1] 计算因果外侧关键位
  let swingLow10 = Infinity;
  let swingHigh10 = -Infinity;
  const s10 = Math.max(0, i - 10);
  for (let k = s10; k < i; k++) {
    const bk = normBar(bars[k]);
    const h = positive(bk?.high);
    const l = positive(bk?.low);
    if (h !== null && h > swingHigh10) swingHigh10 = h;
    if (l !== null && l < swingLow10) swingLow10 = l;
  }
  let swingLow20 = Infinity;
  let swingHigh20 = -Infinity;
  const s20 = Math.max(0, i - 20);
  for (let k = s20; k < i; k++) {
    const bk = normBar(bars[k]);
    const h = positive(bk?.high);
    const l = positive(bk?.low);
    if (h !== null && h > swingHigh20) swingHigh20 = h;
    if (l !== null && l < swingLow20) swingLow20 = l;
  }
  swingLow10 = Number.isFinite(swingLow10) ? swingLow10 : pdl;
  swingHigh10 = Number.isFinite(swingHigh10) ? swingHigh10 : pdh;
  swingLow20 = Number.isFinite(swingLow20) ? swingLow20 : swingLow10;
  swingHigh20 = Number.isFinite(swingHigh20) ? swingHigh20 : swingHigh10;

  const { pwh, pwl, source: priorWeekSource } = computePriorWeekLevels(bars, i);
  const supportInfo = detectSupportFatigue(bars, i, swingLow20, zoneTol);
  const fvgInfo = detectCausalFvgs(bars, i, opts.fvgLookback || 15);

  // 10 日中位数成交量用于相对量能基准（A14/A29）
  const volSamples = [];
  for (let k = Math.max(0, i - 10); k < i; k++) {
    const v = finite(normBar(bars[k])?.volume);
    if (v !== null && v > 0) volSamples.push(v);
  }
  const volMedian10 = computeMedian(volSamples);
  const curVol = finite(cur?.volume);
  const relVol10 = volMedian10 && curVol !== null && curVol > 0 ? curVol / volMedian10 : null;

  // 三态流动性清扫与 CRT 状态机
  const outerLow = Math.min(pdl, swingLow10);
  const sweptOuterLow = low < outerLow && close >= outerLow;
  const sweptPdl = low < pdl && close >= pdl;
  const crtSetup = sweptPdl; // Bar i-1 形成 [H1, L1]，今日刺破 L1 并收回 >= L1，次日 CRT-3

  // 判断前一日是否刚触及/刺破外侧低点但收盘偏弱（用于二次确认 follow-through）
  let prevNearOrSweptLowWeak = false;
  if (i >= 2) {
    let prevSwingLow10 = Infinity;
    for (let k = Math.max(0, i - 11); k < i - 1; k++) {
      const l = positive(normBar(bars[k])?.low);
      if (l !== null && l < prevSwingLow10) prevSwingLow10 = l;
    }
    const prevPdl = positive(normBar(bars[i - 2])?.low);
    const prevOuterLow = Number.isFinite(prevSwingLow10)
      ? (prevPdl ? Math.min(prevPdl, prevSwingLow10) : prevSwingLow10)
      : prevPdl;
    const prevLow = positive(prev?.low);
    const prevClv = computeClv3Zone(prev, positive(normBar(bars[i - 2])?.close));
    if (prevOuterLow && prevLow !== null && prevLow <= prevOuterLow + zoneTol && prevClv.clv01 !== null && prevClv.clv01 < 0.6) {
      prevNearOrSweptLowWeak = true;
    }
  }

  const range = high - low;
  const bodyRatio = range > 0 ? Math.abs(close - open) / range : 0;
  const nearOuterLow = low <= outerLow + zoneTol;
  const lowVolStall = relVol10 !== null ? relVol10 < 1.0 : true;

  let sweepState = 'none';
  let entryMode = 'C-resting';
  if (sweptOuterLow && clv01 !== null && clv01 >= 0.5) {
    sweepState = 'swept-reclaim';
    entryMode = 'A-sweep-close';
  } else if ((prevNearOrSweptLowWeak && adjacentBullConfirm) || fvgInfo.ifvgReclaimed) {
    sweepState = 'follow-through';
    entryMode = 'B-follow-through';
  } else if (close > pdh && clv01 !== null && clv01 >= 2 / 3) {
    sweepState = 'breakout-hold';
    entryMode = 'B-follow-through';
  } else if (nearOuterLow && bodyRatio < 0.45 && clv01 !== null && clv01 < 0.45 && lowVolStall && !sweptOuterLow) {
    sweepState = 'no-reaction-stall';
    entryMode = 'C-resting';
  }

  // 非共线单一结构状态桶：顺趋势下跌通道（防接飞刀 02·08:52 / A19 / E29）
  const ma5 = meanOf(bars, i, 5, 'close');
  const ma10 = meanOf(bars, i, 10, 'close');
  const ma20 = meanOf(bars, i, 20, 'close');
  let high5 = -Infinity;
  let low5 = Infinity;
  let high5Prev = -Infinity;
  let low5Prev = Infinity;
  for (let k = Math.max(0, i - 4); k <= i; k++) {
    const bk = normBar(bars[k]);
    const h = positive(bk?.high);
    const l = positive(bk?.low);
    if (h !== null && h > high5) high5 = h;
    if (l !== null && l < low5) low5 = l;
  }
  for (let k = Math.max(0, i - 9); k <= Math.max(0, i - 5); k++) {
    const bk = normBar(bars[k]);
    const h = positive(bk?.high);
    const l = positive(bk?.low);
    if (h !== null && h > high5Prev) high5Prev = h;
    if (l !== null && l < low5Prev) low5Prev = l;
  }
  const hasMaFan = i >= 19 && ma5 !== null && ma10 !== null && ma20 !== null;
  const downwardChannel = Boolean(
    hasMaFan &&
    ma5 < ma10 && ma10 < ma20 &&
    high5 < high5Prev &&
    low5 < low5Prev &&
    close < ma5
  );

  // 最近结构失效价与上方最近阻力障碍
  const rawInvalidation = Math.min(low, outerLow) - atr10 * 0.25;
  const invalidationExtreme = rawInvalidation > 0 && rawInvalidation < close
    ? rawInvalidation
    : Math.max(0.01, close - atr10);

  const resistanceCandidates = [
    { price: pdh, source: 'pdh' },
    { price: pwh, source: 'pwh' },
    { price: swingHigh10, source: 'swingHigh10' },
    { price: swingHigh20, source: 'swingHigh20' },
    { price: fvgInfo.overheadBearFvg?.low || null, source: 'bear-fvg' }
  ].filter(c => positive(c.price) !== null && c.price > close * 1.0001);

  let nearestResistance;
  let resistanceSource;
  if (resistanceCandidates.length > 0) {
    resistanceCandidates.sort((a, b) => a.price - b.price);
    nearestResistance = resistanceCandidates[0].price;
    resistanceSource = resistanceCandidates[0].source;
  } else {
    nearestResistance = close + Math.max(2 * atr10, close * 0.08);
    resistanceSource = 'atr-projection';
  }

  // 非共线结构桶汇总标签（仅作一个维度，避免均线/斜率/突破重复计分）
  const structuralBucket = downwardChannel
    ? 'bear-channel'
    : (sweepState === 'swept-reclaim' || sweepState === 'follow-through' || sweepState === 'breakout-hold')
      ? 'constructive-reaction'
      : supportInfo.supportFatigue
        ? 'support-fatigue'
        : sweepState === 'no-reaction-stall'
          ? 'stall'
          : 'neutral';

  return {
    asOfDate: cur.date || null,
    asOfIndex: i,
    clv01,
    clvZone,
    adjacentBullConfirm,
    adjacentBearConfirm,
    bodyRatio: round4(bodyRatio),
    atr10: round4(atr10),
    zoneTol: round4(zoneTol),
    relVol10: round4(relVol10),
    pdh: round4(pdh),
    pdl: round4(pdl),
    pwh,
    pwl,
    priorWeekSource,
    swingHigh10: round4(swingHigh10),
    swingLow10: round4(swingLow10),
    swingHigh20: round4(swingHigh20),
    swingLow20: round4(swingLow20),
    outerLow: round4(outerLow),
    sweptOuterLow,
    sweptPdl,
    crtSetup,
    sweepState,
    entryMode,
    inBullFvg: fvgInfo.inBullFvg,
    activeBullFvg: fvgInfo.activeBullFvg,
    overheadBearFvg: fvgInfo.overheadBearFvg,
    ifvgReclaimed: fvgInfo.ifvgReclaimed,
    downwardChannel,
    supportTouchCount: supportInfo.supportTouchCount,
    bounceCompression: supportInfo.bounceCompression,
    supportFatigue: supportInfo.supportFatigue,
    structuralBucket,
    invalidationExtreme: round4(invalidationExtreme),
    nearestResistance: round4(nearestResistance),
    resistanceSource
  };
}

/**
 * 成本校正最近障碍空间与盈亏比（A35 / S05）。
 * 复现教材算例：NIO 0.5R -> 盈亏平衡胜率 66.7%（扣 $0.01 成本后 75.0%）。
 */
function computeCostAdjustedSpaceRR({
  entryPrice,
  invalidationPrice,
  nearestResistance,
  roundTripCostPerShare = 0,
  minRR = 1.2
} = {}) {
  const entry = positive(entryPrice);
  const stop = positive(invalidationPrice);
  const target = positive(nearestResistance);
  const cost = Math.max(0, finite(roundTripCostPerShare) || 0);

  if (!entry || !stop || !target || entry <= stop) {
    return {
      valid: false,
      rawRisk: null,
      rawReward: null,
      riskPerShare: null,
      rewardPerShare: null,
      rrRaw: null,
      rrToNearest: null,
      breakevenWinRateRaw: null,
      breakevenWinRate: null,
      roundTripCostPerShare: round4(cost),
      minRR,
      spaceSufficient: false
    };
  }

  const rawRisk = entry - stop;
  const rawReward = target - entry;
  const riskPerShare = rawRisk + cost;
  const rewardPerShare = rawReward - cost;
  const rrRaw = rawReward / rawRisk;
  const rrToNearest = rewardPerShare / riskPerShare;
  const breakevenWinRateRaw = rrRaw > 0 ? 1 / (1 + rrRaw) : null;
  const breakevenWinRate = rrToNearest > 0 ? 1 / (1 + rrToNearest) : null;
  const spaceSufficient = rrToNearest >= minRR;

  return {
    valid: true,
    rawRisk: round4(rawRisk),
    rawReward: round4(rawReward),
    riskPerShare: round4(riskPerShare),
    rewardPerShare: round4(rewardPerShare),
    rrRaw: round4(rrRaw),
    rrToNearest: round4(rrToNearest),
    breakevenWinRateRaw: round4(breakevenWinRateRaw),
    breakevenWinRate: round4(breakevenWinRate),
    roundTripCostPerShare: round4(cost),
    minRR,
    spaceSufficient
  };
}

/**
 * 风险与现金双上限仓位计算（A34 / S05）。
 * 显式分离“名义仓位”与“计划 1R 亏损”，避免宽止损下“半仓即安全”的错觉。
 */
function computeDualCapPositionSize({
  equity,
  cashAvailable,
  riskBudgetPct = 0.01,
  entryPrice,
  invalidationPrice,
  lotSize = 100,
  buyFeeRate = 0.0003,
  roundTripCostPerShare = 0,
  maxSlotWeight = 1 / 6
} = {}) {
  const eq = positive(equity);
  const entry = positive(entryPrice);
  const stop = positive(invalidationPrice);
  const lot = Math.max(1, Math.floor(Number(lotSize) || 1));
  const riskPct = Math.max(0, finite(riskBudgetPct) ?? 0.01);
  const feeRate = Math.max(0, finite(buyFeeRate) ?? 0.0003);
  const cost = Math.max(0, finite(roundTripCostPerShare) || 0);
  const slotWeight = Math.max(0, Math.min(1, finite(maxSlotWeight) ?? 1));

  if (!eq || !entry || !stop || entry <= stop) {
    return {
      valid: false,
      qtyByRisk: 0,
      qtyByCash: 0,
      qtyBySlotCap: 0,
      qty: 0,
      limitingConstraint: 'zero',
      riskBudget: eq ? round2(eq * riskPct) : 0,
      riskPerShare: null,
      nominalValue: 0,
      nominalWeightPct: 0,
      plannedRiskAmount: 0,
      plannedRiskPct: 0
    };
  }

  const riskBudget = eq * riskPct;
  const riskPerShare = Math.max(0.01, (entry - stop) + cost);
  const qtyByRisk = Math.floor((riskBudget / riskPerShare) / lot + 1e-9) * lot;

  const avail = cashAvailable !== undefined && cashAvailable !== null ? Math.max(0, finite(cashAvailable) || 0) : eq;
  const slotCapCash = eq * slotWeight;
  const unitBuyCost = entry * (1 + feeRate);
  const qtyByCashRaw = Math.floor((avail / unitBuyCost) / lot + 1e-9) * lot;
  const qtyBySlotCap = Math.floor((slotCapCash / unitBuyCost) / lot + 1e-9) * lot;
  const qtyByCash = Math.min(qtyByCashRaw, qtyBySlotCap);

  const qty = Math.max(0, Math.min(qtyByRisk, qtyByCash));
  let limitingConstraint = 'zero';
  if (qty === 0) {
    limitingConstraint = 'zero';
  } else if (qtyByRisk <= qtyByCash) {
    limitingConstraint = 'risk';
  } else if (qtyBySlotCap <= qtyByCashRaw) {
    limitingConstraint = 'slot-cap';
  } else {
    limitingConstraint = 'cash';
  }

  const nominalValue = qty * entry;
  const plannedRiskAmount = qty * riskPerShare;
  return {
    valid: true,
    qtyByRisk,
    qtyByCash: qtyByCashRaw,
    qtyBySlotCap,
    qty,
    limitingConstraint,
    riskBudget: round2(riskBudget),
    riskPerShare: round4(riskPerShare),
    nominalValue: round2(nominalValue),
    nominalWeightPct: round4(nominalValue / eq),
    plannedRiskAmount: round2(plannedRiskAmount),
    plannedRiskPct: round4(plannedRiskAmount / eq)
  };
}

/**
 * 2 次连亏冷静期（K大 02·16:08 / E26）。
 * 按日期倒序检索同股票最近平仓记录；连续 >= maxConsecutiveStops 笔均止损退出且仍在冷却窗口内则阻断重入。
 */
function evaluateRetryCooldown(tradeHistory = [], {
  code,
  asOfDate,
  asOfIndex = null,
  maxConsecutiveStops = 2,
  cooldownTradingDays = 5,
  tradingDates = null
} = {}) {
  if (!code || !Array.isArray(tradeHistory) || tradeHistory.length === 0) {
    return { blocked: false, consecutiveStops: 0, lastStopDate: null, daysSinceLastStop: null, reason: null };
  }
  const relevant = tradeHistory
    .filter(t => t && t.code === code && (!asOfDate || !t.exitDate || t.exitDate <= asOfDate))
    .sort((a, b) => String(b.exitDate || '').localeCompare(String(a.exitDate || '')));

  if (relevant.length === 0) {
    return { blocked: false, consecutiveStops: 0, lastStopDate: null, daysSinceLastStop: null, reason: null };
  }

  let consecutiveStops = 0;
  for (const t of relevant) {
    const isStop = t.exitReason === 'stop-loss' || t.exitReason === 'stop' || t.isStopLoss === true;
    if (isStop) consecutiveStops++;
    else break;
  }

  if (consecutiveStops < maxConsecutiveStops) {
    return { blocked: false, consecutiveStops, lastStopDate: relevant[0].exitDate || null, daysSinceLastStop: null, reason: null };
  }

  const lastStop = relevant[0];
  let daysSinceLastStop = null;
  if (asOfIndex !== null && Number.isFinite(lastStop.exitIndex)) {
    daysSinceLastStop = asOfIndex - lastStop.exitIndex;
  } else if (Array.isArray(tradingDates) && lastStop.exitDate && asOfDate) {
    const i1 = tradingDates.indexOf(lastStop.exitDate);
    const i2 = tradingDates.indexOf(asOfDate);
    if (i1 >= 0 && i2 >= 0) daysSinceLastStop = i2 - i1;
  } else if (lastStop.exitDate && asOfDate) {
    const d1 = Date.parse(`${lastStop.exitDate}T00:00:00Z`);
    const d2 = Date.parse(`${asOfDate}T00:00:00Z`);
    if (Number.isFinite(d1) && Number.isFinite(d2)) {
      daysSinceLastStop = Math.round((d2 - d1) / 86400000);
    }
  }

  const inCooldown = daysSinceLastStop !== null && daysSinceLastStop >= 0 && daysSinceLastStop <= cooldownTradingDays;
  return {
    blocked: inCooldown,
    consecutiveStops,
    lastStopDate: lastStop.exitDate || null,
    daysSinceLastStop,
    reason: inCooldown ? 'retry-cooldown' : null
  };
}

/**
 * 20 日滚动回撤降档（A06）。
 * 严格区分“全交易日均值（meanAllDays）”与“仅盈利日均值（meanWinningDays）”。
 */
function evaluateRollingDrawdownThrottle(dailyPnlSeries = [], {
  window = 20,
  losingDayRatioThreshold = 0.5,
  throttleScale = 0.5
} = {}) {
  const valid = (Array.isArray(dailyPnlSeries) ? dailyPnlSeries : [])
    .map(v => (typeof v === 'number' ? v : finite(v?.pnl ?? v?.ret)))
    .filter(v => v !== null);
  const slice = valid.slice(-window);
  const sampleCount = slice.length;
  if (sampleCount === 0) {
    return {
      sampleCount: 0,
      window,
      losingDays: 0,
      winningDays: 0,
      losingDayRatio: 0,
      meanAllDays: 0,
      meanWinningDays: null,
      throttled: false,
      exposureScale: 1.0
    };
  }
  const losingDays = slice.filter(v => v < 0).length;
  const wins = slice.filter(v => v > 0);
  const losingDayRatio = losingDays / sampleCount;
  const meanAllDays = slice.reduce((a, b) => a + b, 0) / sampleCount;
  const meanWinningDays = wins.length > 0 ? wins.reduce((a, b) => a + b, 0) / wins.length : null;
  const throttled = sampleCount >= window && losingDayRatio >= losingDayRatioThreshold && meanAllDays < 0;
  return {
    sampleCount,
    window,
    losingDays,
    winningDays: wins.length,
    losingDayRatio: round4(losingDayRatio),
    meanAllDays: round4(meanAllDays),
    meanWinningDays: meanWinningDays !== null ? round4(meanWinningDays) : null,
    throttled,
    exposureScale: throttled ? throttleScale : 1.0
  };
}

/**
 * S14 九行复盘台账 + A38–A40 / D02 四象限合规分桶 + 跳空超预算 R + S08/C01 反事实评估。
 */
function buildReviewLedgerEntry(plan = {}, execution = {}, outcome = {}) {
  const ict = plan.ictPa || {};
  const rr = plan.spaceRR || {};
  const sizing = plan.riskSizing || {};

  const filled = execution.filled === true || (positive(execution.qty) !== null && positive(execution.entryPrice) !== null);
  const ruleCompliant = outcome.ruleCompliant !== false; // 未显式标记违规则默认合规
  const plannedRisk = positive(outcome.plannedRisk) ?? positive(execution.plannedRisk) ?? positive(sizing.plannedRiskAmount);
  const netPnL = finite(outcome.netPnL);
  const hasOutcome = netPnL !== null;

  let realizedR = null;
  let excessGapLossR = null;
  if (hasOutcome && plannedRisk) {
    realizedR = netPnL / plannedRisk;
    excessGapLossR = Math.max(0, (-netPnL - plannedRisk) / plannedRisk);
  }

  let funnelStatus = execution.funnelStatus || null;
  if (!funnelStatus) {
    if (filled) funnelStatus = 'filled';
    else if (execution.riskCapped) funnelStatus = 'risk-capped';
    else if (execution.disciplinedSkip) funnelStatus = 'skipped-disciplined';
    else if (execution.hesitatedMiss) funnelStatus = 'missed-hesitation';
    else funnelStatus = 'unfilled';
  }

  let complianceBucket = 'unfilled';
  if (filled && hasOutcome) {
    if (netPnL >= 0) complianceBucket = ruleCompliant ? 'compliant-win' : 'violation-win';
    else complianceBucket = ruleCompliant ? 'compliant-loss' : 'violation-loss';
  }

  let failureBucket = 'none';
  if (filled && hasOutcome && netPnL < 0) {
    if (!ruleCompliant) failureBucket = 'rule-deviation';
    else if (excessGapLossR !== null && excessGapLossR > 0.05) failureBucket = 'execution-limit';
    else failureBucket = 'model-loss';
  } else if (!filled && execution.unfilledLimit) {
    failureBucket = 'execution-limit';
  }

  const entrySlip = (positive(execution.entryPrice) && positive(execution.plannedEntryPrice ?? plan.entryReferencePrice))
    ? execution.entryPrice - (execution.plannedEntryPrice ?? plan.entryReferencePrice)
    : null;
  const earlyExitNetPnL = finite(outcome.earlyExitNetPnL);
  const plannedExitNetPnL = finite(outcome.plannedExitNetPnL);
  const earlyExitCounterfactualDelta = (earlyExitNetPnL !== null && plannedExitNetPnL !== null)
    ? round2(earlyExitNetPnL - plannedExitNetPnL)
    : finite(outcome.earlyExitCounterfactualDelta);

  return {
    scene: {
      date: plan.asOfDate || execution.entryDate || null,
      code: plan.code || execution.code || null,
      timeframe: plan.timeframe || '1d',
      strategyVersion: plan.version || null,
      regime: plan.regime?.key || plan.regime || null
    },
    thesis: {
      bias: plan.bias || 'long',
      setup: plan.setup || ict.sweepState || 't1-alpha',
      invalidationCondition: plan.invalidationCondition || (plan.invalidationPrice ? `收盘或止损跌破 ${plan.invalidationPrice}` : null),
      downwardChannel: Boolean(ict.downwardChannel),
      supportFatigue: Boolean(ict.supportFatigue)
    },
    location: {
      pdl: ict.pdl ?? null,
      pdh: ict.pdh ?? null,
      pwl: ict.pwl ?? null,
      pwh: ict.pwh ?? null,
      invalidationExtreme: ict.invalidationExtreme ?? plan.invalidationPrice ?? null,
      nearestResistance: ict.nearestResistance ?? plan.targetPrice ?? null,
      resistanceSource: ict.resistanceSource ?? null,
      supportTouchCount: ict.supportTouchCount ?? null
    },
    trigger: {
      entryMode: plan.entryMode || ict.entryMode || 'C-resting',
      sweepState: ict.sweepState || 'none',
      crtSetup: Boolean(ict.crtSetup),
      clv01: ict.clv01 ?? null,
      clvZone: ict.clvZone || null,
      timeframe: execution.triggerTimeframe || 'daily-close->next-open'
    },
    risk: {
      singleRiskBudget: sizing.riskBudget ?? null,
      remainingDayBudget: execution.remainingDayBudget ?? null,
      stopDist: rr.rawRisk ?? null,
      qty: execution.qty ?? sizing.qty ?? null,
      limitingConstraint: sizing.limitingConstraint ?? null,
      plannedRisk: plannedRisk !== null ? round2(plannedRisk) : null,
      rrToNearest: rr.rrToNearest ?? null,
      breakevenWinRate: rr.breakevenWinRate ?? null,
      estRoundTripCostPerShare: rr.roundTripCostPerShare ?? null
    },
    management: {
      stopMoves: Array.isArray(execution.stopMoves) ? execution.stopMoves : [],
      scaled: Boolean(execution.scaled),
      allowedByPlan: execution.managementAllowedByPlan !== false
    },
    exit: {
      exitDate: outcome.exitDate || null,
      exitPrice: positive(outcome.exitPrice),
      exitReason: outcome.exitReason || null,
      plannedVsActualSlip: entrySlip !== null ? round4(entrySlip) : null,
      holdDays: finite(outcome.holdDays)
    },
    audit: {
      funnelStatus,
      complianceBucket,
      failureBucket,
      ruleCompliant,
      netPnL: hasOutcome ? round2(netPnL) : null,
      realizedR: realizedR !== null ? round4(realizedR) : null,
      excessGapLossR: excessGapLossR !== null ? round4(excessGapLossR) : null,
      mfeR: finite(outcome.mfeR) !== null ? round4(finite(outcome.mfeR)) : null,
      maeR: finite(outcome.maeR) !== null ? round4(finite(outcome.maeR)) : null,
      earlyExitCounterfactualDelta,
      intraBarAmbiguous: Boolean(outcome.intraBarAmbiguous)
    },
    nextAction: {
      keep: outcome.keep || '',
      change: outcome.change || ''
    }
  };
}

module.exports = {
  computeAtr,
  computeClv3Zone,
  computePriorWeekLevels,
  detectSupportFatigue,
  detectCausalFvgs,
  analyzeIctPaStructure,
  computeCostAdjustedSpaceRR,
  computeDualCapPositionSize,
  evaluateRetryCooldown,
  evaluateRollingDrawdownThrottle,
  buildReviewLedgerEntry
};
