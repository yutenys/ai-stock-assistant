(function (globalScope, factory) {
  'use strict';
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (globalScope) {
    globalScope.IntradayTEngine = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  const INTRADAY_T_VERSION = 'intraday-t-v1';

  const T_COST_CONFIG = Object.freeze({
    stampDutySell: 0.0005,
    commissionRoundTrip: 0.0005,
    transferFeeRoundTrip: 0.00002,
    slippageRoundTrip: 0.0015,
    totalCostPct: 0.25,
    minNetSpreadPct: 0.65,
    minAmplitudePct: 1.2
  });

  const INTRADAY_T_KNOWLEDGE_CARDS = Object.freeze([
    {
      key: 'forward-t',
      title: '正T（先买后卖）',
      rule: '急跌低于 VWAP ≥1.2% 或出现底背离企稳',
      tip: '低吸同等数量 T 仓，反弹至均价/压力位卖出等量底仓，降低成本。'
    },
    {
      key: 'reverse-t',
      title: '反T（先卖后买）',
      rule: '冲高高于 VWAP ≥1.2% 或顶背离/放量滞涨',
      tip: '高位先卖部分底仓，回落至均价/支撑位接回，规避日内回撤。'
    },
    {
      key: 'vwap',
      title: '分时均价线（VWAP）',
      rule: 'VWAP = 成交额 / (成交量 × 100)',
      tip: '代表当日全市场平均成本。强股回踩不破买，弱股反抽受阻卖。'
    },
    {
      key: 'divergence',
      title: '分时量价背离',
      rule: '缩量新高=顶背离；缩量止跌放量反包=底背离',
      tip: '高位巨量滞涨多为派发，急跌缩量且低点抬高往往是短线反抽起点。'
    },
    {
      key: 'cost',
      title: '交易成本与价差门槛',
      rule: '印花税0.05%+佣金~0.05%+过户费+滑点 ≈ 0.25%',
      tip: '目标毛价差至少 ≥0.90%（净价差 ≥0.65%）才值得动手，避免给券商打工。'
    },
    {
      key: 'discipline',
      title: '五大做T铁律',
      rule: 'T仓占可卖底仓 30%-50% · 14:25 后只平不开',
      tip: '单边涨跌停禁逆势做T；正T失败不盲目加仓，反T卖飞不追高强买。'
    }
  ]);

  function finite(v) {
    if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function round2(v) {
    const n = finite(v);
    return n === null ? null : Number(n.toFixed(2));
  }

  function computeIntradayVwap(quote, minuteRows) {
    const q = quote || {};
    const amount = finite(q.amount);
    const vol = finite(q.volume);
    const high = finite(q.high);
    const low = finite(q.low);
    if (amount !== null && amount > 0 && vol !== null && vol > 0) {
      const avg = amount / (vol * 100);
      const lowBound = low !== null && low > 0 ? low - 0.02 : 0;
      const highBound = high !== null && high > 0 ? high + 0.02 : Infinity;
      if (Number.isFinite(avg) && avg > 0 && avg >= lowBound && avg <= highBound) {
        return { value: round2(avg), source: 'quote-vwap' };
      }
    }
    if (Array.isArray(minuteRows) && minuteRows.length > 0) {
      let pv = 0;
      let vs = 0;
      for (const r of minuteRows) {
        const c = finite(r && (r.close !== undefined ? r.close : r.price));
        const v = finite(r && r.volume);
        if (c !== null && c > 0 && v !== null && v > 0) {
          pv += c * v;
          vs += v;
        }
      }
      if (vs > 0) {
        return { value: round2(pv / vs), source: 'minute-vwap' };
      }
    }
    return { value: null, source: 'unavailable' };
  }

  function classifyTradingWindow(clockMinute) {
    const m = finite(clockMinute);
    if (m === null) {
      return { key: 'post-close', label: '盘后复盘', canOpenT: false, unwindOnly: false, live: false };
    }
    if (m < 565) {
      return { key: 'pre-open', label: '盘前预演', canOpenT: false, unwindOnly: false, live: false };
    }
    if (m < 570) {
      return { key: 'pre-open', label: '集合竞价', canOpenT: false, unwindOnly: false, live: true };
    }
    if (m < 615) {
      return { key: 'open-golden', label: '早盘黄金窗', canOpenT: true, unwindOnly: false, live: true };
    }
    if (m < 690) {
      return { key: 'morning-mid', label: '上午震荡窗', canOpenT: true, unwindOnly: false, live: true };
    }
    if (m < 780) {
      return { key: 'lunch-break', label: '午间休市', canOpenT: false, unwindOnly: false, live: false };
    }
    if (m < 865) {
      return { key: 'afternoon-main', label: '午盘主战窗', canOpenT: true, unwindOnly: false, live: true };
    }
    if (m < 900) {
      return { key: 'close-unwind', label: '尾盘只平不开', canOpenT: false, unwindOnly: true, live: true };
    }
    return { key: 'post-close', label: '盘后复盘', canOpenT: false, unwindOnly: false, live: false };
  }

  function detectMinuteDivergence(minuteRows, vwap, prevClose, quote) {
    const rows = Array.isArray(minuteRows)
      ? minuteRows.filter(r => r && finite(r.close) > 0 && finite(r.volume) >= 0)
      : [];
    const q = quote || {};
    const price = finite(q.price) ?? (rows.length ? finite(rows[rows.length - 1].close) : null);
    const high = finite(q.high) ?? (rows.length ? Math.max(...rows.map(r => finite(r.high) ?? finite(r.close))) : null);
    const low = finite(q.low) ?? (rows.length ? Math.min(...rows.map(r => finite(r.low) ?? finite(r.close))) : null);
    const upper = finite(q.upperLimit);
    const lower = finite(q.lowerLimit);

    if (price !== null && upper !== null && upper > 0 && price >= upper - 0.01) {
      return { key: 'one-way-up', label: '封涨停单边', bias: 'forbid', detail: '逼近或已封涨停，禁止反T卖飞' };
    }
    if (price !== null && lower !== null && lower > 0 && price <= lower + 0.01) {
      return { key: 'one-way-down', label: '封跌停单边', bias: 'forbid', detail: '逼近或已封跌停，禁止正T接刀' };
    }

    if (rows.length < 12) {
      if (price !== null && vwap !== null && vwap > 0) {
        const dev = (price / vwap - 1) * 100;
        if (dev >= 1.5) return { key: 'vwap-reject', label: '高于均价偏离', bias: 'bear', detail: `现价高于VWAP ${dev.toFixed(2)}%（分时样本不足）` };
        if (dev <= -1.5) return { key: 'vwap-support', label: '低于均价偏离', bias: 'bull', detail: `现价低于VWAP ${Math.abs(dev).toFixed(2)}%（分时样本不足）` };
      }
      return { key: 'insufficient', label: '分时样本待补', bias: 'neutral', detail: '等待更多1分钟分时数据识别背离' };
    }

    const slice = rows.slice(-Math.min(40, rows.length));
    const half = Math.floor(slice.length / 2);
    const first = slice.slice(0, half);
    const second = slice.slice(half);
    const avg = arr => arr.length ? arr.reduce((s, x) => s + x, 0) / arr.length : 0;
    const fCloseMax = Math.max(...first.map(r => finite(r.close)));
    const sCloseMax = Math.max(...second.map(r => finite(r.close)));
    const fCloseMin = Math.min(...first.map(r => finite(r.close)));
    const sCloseMin = Math.min(...second.map(r => finite(r.close)));
    const fVolAvg = avg(first.map(r => finite(r.volume) || 0));
    const sVolAvg = avg(second.map(r => finite(r.volume) || 0));
    const volRatio = fVolAvg > 0 ? sVolAvg / fVolAvg : 1;
    const lastClose = finite(second[second.length - 1].close);
    const range = high !== null && low !== null && high > low ? high - low : 0;
    const posInRange = range > 0 && lastClose !== null ? (lastClose - low) / range : 0.5;
    const pFirst = finite(first[0].close) || lastClose;
    const pctMove = pFirst > 0 ? (lastClose / pFirst - 1) * 100 : 0;

    // Strong one-way move detection
    let upSteps = 0;
    let downSteps = 0;
    for (let i = 1; i < second.length; i++) {
      const c1 = finite(second[i].close);
      const c0 = finite(second[i - 1].close);
      if (c1 > c0) upSteps++;
      else if (c1 < c0) downSteps++;
    }
    const stepTotal = Math.max(1, second.length - 1);
    if (pctMove <= -2.8 && downSteps / stepTotal >= 0.65 && volRatio >= 1.1) {
      return { key: 'one-way-down', label: '单边放量下行', bias: 'forbid', detail: `近段跌幅${pctMove.toFixed(2)}%且放量下跌，慎做正T接刀` };
    }
    if (pctMove >= 3.2 && upSteps / stepTotal >= 0.65 && volRatio >= 1.15) {
      return { key: 'one-way-up', label: '单边放量上攻', bias: 'forbid', detail: `近段涨幅+${pctMove.toFixed(2)}%且持续放量，慎做反T卖飞` };
    }

    // Top divergence: higher high or near high on weaker volume, or heavy-volume stall near high
    if (posInRange >= 0.72 && sCloseMax >= fCloseMax * 0.998 && volRatio <= 0.78) {
      return { key: 'top-divergence', label: '分时顶背离', bias: 'bear', detail: `高位运行但量能缩至前段 ${(volRatio * 100).toFixed(0)}%，谨防冲高回落` };
    }
    if (posInRange >= 0.75 && volRatio >= 1.45 && Math.abs(sCloseMax / Math.max(0.01, fCloseMax) - 1) <= 0.004) {
      return { key: 'top-divergence', label: '高位放量滞涨', bias: 'bear', detail: `量能放大至 ${(volRatio * 100).toFixed(0)}% 但价格滞涨，关注反T高抛` };
    }

    // Bottom divergence: retest low with shrinking sell volume & higher close / volume rebound
    if (posInRange <= 0.35 && sCloseMin <= fCloseMin * 1.003 && volRatio <= 0.78 && lastClose >= sCloseMin * 1.002) {
      return { key: 'bottom-divergence', label: '分时底背离', bias: 'bull', detail: `探低回稳且抛压缩至前段 ${(volRatio * 100).toFixed(0)}%，具备正T观察条件` };
    }
    if (posInRange <= 0.38 && lastClose > sCloseMin * 1.005 && sVolAvg > fVolAvg * 1.2 && upSteps > downSteps) {
      return { key: 'bottom-divergence', label: '低位放量承接', bias: 'bull', detail: '低点抬高并伴随主动买盘放大，短线反抽动能增强' };
    }

    if (vwap !== null && vwap > 0 && lastClose !== null) {
      const distPct = (lastClose / vwap - 1) * 100;
      if (Math.abs(distPct) <= 0.35) {
        if (sCloseMin <= vwap * 1.001 && lastClose >= vwap && upSteps >= downSteps) {
          return { key: 'vwap-support', label: '回踩均价企稳', bias: 'bull', detail: `价格在VWAP ¥${vwap.toFixed(2)} 附近获得承接` };
        }
        if (sCloseMax >= vwap * 0.999 && lastClose < vwap && downSteps >= upSteps) {
          return { key: 'vwap-reject', label: '反抽均价受阻', bias: 'bear', detail: `价格反抽VWAP ¥${vwap.toFixed(2)} 后遇阻回落` };
        }
      }
    }

    return {
      key: 'neutral',
      label: '分时震荡换手',
      bias: 'neutral',
      detail: `近段量比 ${volRatio.toFixed(2)}，分时位置 ${(posInRange * 100).toFixed(0)}%`
    };
  }

  function computeTQuota(code, position, price) {
    const clean = String(code || '').replace(/\D/g, '').slice(-6);
    const isStar = /^68[89]\d{3}$/.test(clean);
    const minLot = isStar ? 200 : 100;
    const step = isStar ? 1 : 100;
    const p = finite(price) || 0;

    const totalQty = Math.max(0, Math.floor(finite(position && position.quantity) || 0));
    const sellableRaw = position && position.sellableQty !== undefined ? finite(position.sellableQty) : totalQty;
    const sellableQty = Math.max(0, Math.min(totalQty, Math.floor(sellableRaw === null ? totalQty : sellableRaw)));

    if (sellableQty >= minLot) {
      const roundLot = q => isStar ? Math.floor(q) : Math.floor(q / step) * step;
      let tLow = roundLot(sellableQty * 0.30);
      let tHigh = roundLot(sellableQty * 0.50);
      if (tLow < minLot) tLow = minLot;
      if (tHigh < tLow) tHigh = Math.min(sellableQty, tLow);
      const keepBase = Math.max(0, totalQty - tHigh);
      return {
        hasBasePosition: true,
        isStar,
        minLot,
        totalQty,
        sellableQty,
        tQtyLow: tLow,
        tQtyHigh: tHigh,
        keepBaseQty: keepBase,
        estCapitalLow: p > 0 ? round2(tLow * p) : null,
        estCapitalHigh: p > 0 ? round2(tHigh * p) : null,
        note: `可卖底仓 ${sellableQty} 股，建议T仓 ${tLow}-${tHigh} 股（30%-50%），保留底仓 ${keepBase} 股`
      };
    }

    return {
      hasBasePosition: false,
      isStar,
      minLot,
      totalQty,
      sellableQty,
      tQtyLow: minLot,
      tQtyHigh: minLot,
      keepBaseQty: 0,
      estCapitalLow: p > 0 ? round2(minLot * p) : null,
      estCapitalHigh: p > 0 ? round2(minLot * p) : null,
      note: totalQty > 0
        ? `当前持仓 ${totalQty} 股但今日可卖为 0（T+1 锁仓），明日解锁后方可反T`
        : `无模拟底仓；A 股 T+1 须先持有底仓方可当日做T（示范 1 笔最小 ${minLot} 股${p > 0 ? `约 ¥${(minLot * p).toFixed(0)}` : ''}）`
    };
  }

  function evaluateIntradayTPlan({
    code = '',
    name = '',
    quote = null,
    minuteRows = null,
    analysis = null,
    fundFlow = null,
    marketOverview = null,
    position = null,
    clockMinute = null,
    isTradingDayFlag = true
  } = {}) {
    const q = quote || {};
    const a = analysis || {};
    const rows = Array.isArray(minuteRows) ? minuteRows : [];
    const price = finite(q.price) ?? finite(a.latestPrice) ?? (rows.length ? finite(rows[rows.length - 1].close) : null);
    const prevClose = finite(q.prevClose) ?? (rows.length ? finite(rows[0].open) : null);
    const high = finite(q.high) ?? (rows.length ? Math.max(...rows.map(r => finite(r.high) ?? finite(r.close) ?? 0)) : null);
    const low = finite(q.low) ?? (rows.length ? Math.min(...rows.map(r => finite(r.low) ?? finite(r.close) ?? Infinity)) : null);
    const upperLimit = finite(q.upperLimit);
    const lowerLimit = finite(q.lowerLimit);
    const changePct = finite(q.changePct) ?? (price !== null && prevClose > 0 ? (price / prevClose - 1) * 100 : null);
    const ampPct = finite(q.amplitude) ?? (high !== null && low !== null && low < Infinity && prevClose > 0 ? (high - low) / prevClose * 100 : null);

    const vwapRes = computeIntradayVwap(q, rows);
    const vwap = vwapRes.value;
    const vwapDevPct = price !== null && vwap !== null && vwap > 0 ? (price / vwap - 1) * 100 : null;
    const posInRange = price !== null && high !== null && low !== null && high > low
      ? clamp((price - low) / (high - low), 0, 1)
      : null;

    const win = isTradingDayFlag === false
      ? { key: 'post-close', label: '非交易日复盘', canOpenT: false, unwindOnly: false, live: false }
      : classifyTradingWindow(clockMinute);

    const div = detectMinuteDivergence(rows, vwap, prevClose, q);
    const quota = computeTQuota(code, position, price);

    const mainNet = finite(fundFlow && fundFlow.mainNetInflow !== undefined ? fundFlow.mainNetInflow : q.mainNetInflow);
    const mainNetPct = finite(fundFlow && fundFlow.mainNetPct !== undefined ? fundFlow.mainNetPct : q.mainNetPct);
    const breadthUp = finite(marketOverview && marketOverview.breadth && marketOverview.breadth.up);
    const breadthDown = finite(marketOverview && marketOverview.breadth && marketOverview.breadth.down);
    const upRatio = breadthUp !== null && breadthDown !== null && breadthUp + breadthDown > 0
      ? breadthUp / (breadthUp + breadthDown)
      : null;

    const anomaly = a.abnormalMovement || q.abnormalMovement || null;
    const anomalyBlocked = Boolean(
      anomaly && (anomaly.policyStatus === 'triggered' || anomaly.badgeTone === 'policy-triggered' || anomaly.severity === 'high')
    );

    const atUpperLimit = price !== null && upperLimit !== null && upperLimit > 0 && price >= upperLimit - 0.01;
    const atLowerLimit = price !== null && lowerLimit !== null && lowerLimit > 0 && price <= lowerLimit + 0.01;
    const crashDrop = changePct !== null && changePct <= -6.0;
    const marketPanic = upRatio !== null && upRatio < 0.22;

    // Anchor buy/sell zones around VWAP, intraday extremes, and daily support/resistance
    const clampLimit = p => {
      if (p === null || !Number.isFinite(p)) return null;
      let v = p;
      if (lowerLimit !== null && lowerLimit > 0) v = Math.max(lowerLimit, v);
      if (upperLimit !== null && upperLimit > 0) v = Math.min(upperLimit, v);
      return round2(v);
    };

    const anchorBase = vwap || price || prevClose || 0;
    const atrAbs = finite(a.atr14) || (anchorBase > 0 ? anchorBase * 0.025 : 0);
    const halfBand = clamp(atrAbs * 0.45, anchorBase * 0.008, anchorBase * 0.032);
    const dailySup = finite(a.supportPrice);
    const dailyRes = finite(a.breakoutPrice);

    let buyCenter = anchorBase > 0 ? anchorBase - halfBand : null;
    if (low !== null && low > 0 && low < Infinity && anchorBase > 0 && low < anchorBase) {
      buyCenter = Math.max(low, anchorBase - halfBand);
    }
    if (dailySup !== null && dailySup > 0 && anchorBase > 0 && dailySup >= anchorBase * 0.94 && dailySup < anchorBase) {
      buyCenter = (buyCenter + dailySup) / 2;
    }

    let sellCenter = anchorBase > 0 ? anchorBase + halfBand : null;
    if (high !== null && high > 0 && anchorBase > 0 && high > anchorBase) {
      sellCenter = Math.min(high, anchorBase + halfBand);
    }
    if (dailyRes !== null && dailyRes > 0 && anchorBase > 0 && dailyRes <= anchorBase * 1.06 && dailyRes > anchorBase) {
      sellCenter = (sellCenter + dailyRes) / 2;
    }

    // Ensure minimum meaningful spread if anchors are too tight
    if (buyCenter !== null && sellCenter !== null && anchorBase > 0 && sellCenter - buyCenter < anchorBase * 0.011) {
      buyCenter = anchorBase * 0.992;
      sellCenter = anchorBase * 1.008;
    }

    const pad = anchorBase > 0 ? Math.max(0.01, anchorBase * 0.002) : 0.01;
    const buyLow = clampLimit(buyCenter !== null ? buyCenter - pad : null);
    const buyHigh = clampLimit(buyCenter !== null ? buyCenter + pad : null);
    const sellLow = clampLimit(sellCenter !== null ? sellCenter - pad : null);
    const sellHigh = clampLimit(sellCenter !== null ? sellCenter + pad : null);

    const buyMid = buyLow !== null && buyHigh !== null ? (buyLow + buyHigh) / 2 : null;
    const sellMid = sellLow !== null && sellHigh !== null ? (sellLow + sellHigh) / 2 : null;
    const expectedGrossSpreadPct = buyMid !== null && buyMid > 0 && sellMid !== null && sellMid > buyMid
      ? Number(((sellMid / buyMid - 1) * 100).toFixed(2))
      : 0;
    const estCostPct = T_COST_CONFIG.totalCostPct;
    const expectedNetSpreadPct = Number((expectedGrossSpreadPct - estCostPct).toFixed(2));
    const costCovered = expectedNetSpreadPct >= T_COST_CONFIG.minNetSpreadPct;

    // Decision engine
    let action = 'range-plan';
    let actionLabel = '震荡挂单预案';
    let tone = 'neut';
    let forbidReason = '';

    if (price === null || price <= 0) {
      action = 'forbid';
      actionLabel = '数据待核验';
      tone = 'gray';
      forbidReason = '缺少实时有效现价，暂不生成做T指令';
    } else if (atUpperLimit) {
      action = 'forbid';
      actionLabel = '封板暂不做T';
      tone = 'warn';
      forbidReason = '已封/逼近涨停，禁止反T卖飞';
    } else if (atLowerLimit) {
      action = 'forbid';
      actionLabel = '跌停暂不做T';
      tone = 'warn';
      forbidReason = '已封/逼近跌停，严禁正T接飞刀';
    } else if (anomalyBlocked) {
      action = 'forbid';
      actionLabel = '异动回避做T';
      tone = 'danger';
      forbidReason = '政策监控异动已触发，盘中剧烈分歧回避做T';
    } else if (crashDrop || (marketPanic && div.key === 'one-way-down')) {
      action = 'forbid';
      actionLabel = '单边杀跌禁T';
      tone = 'danger';
      forbidReason = crashDrop
        ? `个股日内跌幅 ${changePct.toFixed(2)}%，严禁逆势正T接刀`
        : '大盘普跌且分时单边放量下行，暂停正T';
    } else if (win.unwindOnly) {
      action = 'unwind-only';
      actionLabel = '尾盘只平不开';
      tone = 'warn';
      forbidReason = '14:25 后进入尾盘还仓窗口，只平已有T仓不再新开';
    } else if (ampPct !== null && ampPct < T_COST_CONFIG.minAmplitudePct) {
      action = 'forbid';
      actionLabel = '振幅过窄观望';
      tone = 'gray';
      forbidReason = `当前振幅 ${ampPct.toFixed(2)}% 低于 1.2%，有效价差不足覆盖手续费`;
    } else if (div.bias === 'forbid') {
      action = 'forbid';
      actionLabel = '单边行情禁逆T';
      tone = 'warn';
      forbidReason = div.detail;
    } else {
      const overboughtVwap = vwapDevPct !== null && vwapDevPct >= 1.2;
      const oversoldVwap = vwapDevPct !== null && vwapDevPct <= -1.2;
      const nearHigh = posInRange !== null && posInRange >= 0.78;
      const nearLow = posInRange !== null && posInRange <= 0.22;
      const flowOut = mainNet !== null && mainNet < 0;
      const flowIn = mainNet !== null && mainNet > 0;

      if (div.bias === 'bear' || overboughtVwap || (nearHigh && flowOut)) {
        action = 'reverse-t';
        actionLabel = '建议反T · 先卖后买';
        tone = 'reverse';
      } else if ((div.bias === 'bull' || oversoldVwap || (nearLow && !flowOut)) && !marketPanic) {
        action = 'forward-t';
        actionLabel = '建议正T · 先买后卖';
        tone = 'forward';
      } else if (flowIn && vwapDevPct !== null && vwapDevPct <= 0.3 && vwapDevPct >= -0.6 && div.key === 'vwap-support') {
        action = 'forward-t';
        actionLabel = '轻仓正T · 均价承接';
        tone = 'forward';
      } else {
        action = 'range-plan';
        actionLabel = '震荡挂单预案';
        tone = 'neut';
      }
    }

    // Suitability score (0..100)
    let suit = 52;
    if (ampPct !== null) suit += ampPct >= 3.0 ? 18 : ampPct >= 2.0 ? 12 : ampPct >= 1.2 ? 4 : -18;
    if (costCovered) suit += 12; else suit -= 12;
    if (div.bias === 'bull' || div.bias === 'bear') suit += 12;
    if (win.canOpenT) suit += 8;
    if (vwapDevPct !== null && Math.abs(vwapDevPct) >= 1.2) suit += 8;
    if (action === 'forbid') suit = Math.min(suit, 32);
    const suitabilityScore = Math.round(clamp(suit, 8, 96));

    const fmt = v => v === null ? '--' : `¥${v.toFixed(2)}`;
    const fmtZone = (lo, hi) => lo !== null && hi !== null ? `${fmt(lo)} - ${fmt(hi)}` : '--';

    // 4-step actionable playbook
    let steps = [];
    if (action === 'forward-t') {
      steps = [
        `1. 低吸开T：回落至 ${fmtZone(buyLow, buyHigh)} 且不再放量创新低时，分批买入 ${quota.tQtyLow}${quota.tQtyHigh > quota.tQtyLow ? '-' + quota.tQtyHigh : ''} 股`,
        `2. 高抛闭环：反抽至 ${fmtZone(sellLow, sellHigh)} 或遇均价/分时滞涨时，卖出等量底仓锁定差价（毛 ${expectedGrossSpreadPct.toFixed(2)}% / 净 ${expectedNetSpreadPct.toFixed(2)}%）`,
        `3. 失效保护：若跌破 ${fmt(clampLimit(buyLow !== null ? buyLow * 0.985 : null))} 且持续放量流出，取消加买并按底仓纪律风控`,
        `4. 时间底线：14:25 前未达目标，反弹至成本上方即考虑平 T 还仓，严禁尾盘情绪加仓`
      ];
    } else if (action === 'reverse-t') {
      steps = [
        `1. 高抛开T：冲高至 ${fmtZone(sellLow, sellHigh)} 或出现缩量滞涨时，先卖出可卖底仓 ${quota.tQtyLow}${quota.tQtyHigh > quota.tQtyLow ? '-' + quota.tQtyHigh : ''} 股`,
        `2. 低吸接回：回踩至 ${fmtZone(buyLow, buyHigh)} 或分时企稳站回均价线时，买回等量股票完成降本（净价差预估 ${expectedNetSpreadPct.toFixed(2)}%）`,
        `3. 卖飞应对：若突破 ${fmt(clampLimit(sellHigh !== null ? sellHigh * 1.015 : null))} 且放量单边走强，严禁情绪追高，保留剩余底仓吃主升`,
        `4. 时间底线：14:25 后不再新开反T，若盘中未回到目标价位，尾盘视趋势决定是否接回`
      ];
    } else if (action === 'unwind-only') {
      steps = [
        `1. 停止新开：已进入 14:25–15:00 尾盘窗口，严禁新开任何正T/反T`,
        `2. 核对当日T仓：若早盘/午盘有已成交 T 仓，利用收盘前波动完成反向平仓闭环`,
        `3. 记录复盘：对比今日 VWAP ${fmt(vwap)} 与实际成交价差，更新明日参考支撑/压力`
      ];
    } else if (action === 'forbid') {
      steps = [
        `1. 暂停操作：${forbidReason || '当前不满足做T安全条件'}`,
        `2. 保持观察：继续监控分时均价 ${fmt(vwap)} 与振幅变化，等待单边动能衰竭`,
        `3. 严守底线：遵守 A 股 T+1 锁仓与硬止损纪律，不逆势扛单`
      ];
    } else {
      steps = [
        `1. 耐心等待：现价 ${fmt(price)} 位于均价 ${fmt(vwap)} 附近，暂不急于出手磨损手续费`,
        `2. 下沿正T预案：若回落至 ${fmtZone(buyLow, buyHigh)} 且缩量企稳，触发先买后卖`,
        `3. 上沿反T预案：若冲高至 ${fmtZone(sellLow, sellHigh)} 且量价背离，触发先卖后买`,
        `4. 成本核算：预估毛价差 ${expectedGrossSpreadPct.toFixed(2)}%，扣除约 ${estCostPct.toFixed(2)}% 成本后净空间 ${expectedNetSpreadPct.toFixed(2)}%`
      ];
    }

    const triggers = [
      {
        label: '分时均价 VWAP',
        value: fmt(vwap),
        sub: vwapDevPct !== null ? `偏离 ${vwapDevPct >= 0 ? '+' : ''}${vwapDevPct.toFixed(2)}%` : '待补',
        tone: vwapDevPct === null ? 'neut' : vwapDevPct >= 1.2 ? 'warn' : vwapDevPct <= -1.2 ? 'pos' : 'neut'
      },
      {
        label: '分时量价形态',
        value: div.label,
        sub: div.key === 'top-divergence' ? '偏反T高抛' : div.key === 'bottom-divergence' ? '偏正T低吸' : '持续盯盘',
        tone: div.bias === 'bull' ? 'pos' : (div.bias === 'bear' || div.bias === 'forbid') ? 'warn' : 'neut'
      },
      {
        label: '日内振幅',
        value: ampPct !== null ? `${ampPct.toFixed(2)}%` : '--',
        sub: ampPct !== null ? (ampPct >= 2.0 ? '做T空间充足' : ampPct >= 1.2 ? '适中' : '过窄观望') : '--',
        tone: ampPct !== null && ampPct >= 2.0 ? 'pos' : ampPct !== null && ampPct < 1.2 ? 'warn' : 'neut'
      },
      {
        label: '预估净价差',
        value: `${expectedNetSpreadPct >= 0 ? '+' : ''}${expectedNetSpreadPct.toFixed(2)}%`,
        sub: `毛 ${expectedGrossSpreadPct.toFixed(2)}% - 费 ${estCostPct.toFixed(2)}%`,
        tone: costCovered ? 'pos' : 'warn'
      },
      {
        label: '盘口主力资金',
        value: mainNet !== null ? `${mainNet >= 0 ? '+' : '-'}${Math.abs(mainNet) >= 1e8 ? (Math.abs(mainNet) / 1e8).toFixed(2) + '亿' : (Math.abs(mainNet) / 1e4).toFixed(0) + '万'}` : '--',
        sub: mainNetPct !== null ? `净占比 ${mainNetPct >= 0 ? '+' : ''}${mainNetPct.toFixed(2)}%` : '待核验',
        tone: mainNet === null ? 'neut' : mainNet > 0 ? 'pos' : 'warn'
      },
      {
        label: '大盘与时段',
        value: win.label,
        sub: upRatio !== null ? `涨跌比 ${(upRatio * 100).toFixed(0)}%` : '大盘待同步',
        tone: marketPanic ? 'warn' : (win.canOpenT ? 'pos' : 'neut')
      }
    ];

    const summary = `${actionLabel}（适配${suitabilityScore}分） · VWAP ${fmt(vwap)}${vwapDevPct !== null ? `(${vwapDevPct >= 0 ? '+' : ''}${vwapDevPct.toFixed(2)}%)` : ''} · 买${fmt(buyLow)}-${fmt(buyHigh)} / 卖${fmt(sellLow)}-${fmt(sellHigh)} · 净差${expectedNetSpreadPct.toFixed(2)}%`;

    return {
      version: INTRADAY_T_VERSION,
      code: String(code || ''),
      name: String(name || q.name || ''),
      action,
      actionLabel,
      tone,
      forbidReason,
      suitabilityScore,
      window: win,
      price: round2(price),
      changePct: changePct !== null ? Number(changePct.toFixed(2)) : null,
      ampPct: ampPct !== null ? Number(ampPct.toFixed(2)) : null,
      vwap,
      vwapSource: vwapRes.source,
      vwapDevPct: vwapDevPct !== null ? Number(vwapDevPct.toFixed(2)) : null,
      posInRange: posInRange !== null ? Number((posInRange * 100).toFixed(0)) : null,
      divergence: div,
      buyZone: [buyLow, buyHigh],
      sellZone: [sellLow, sellHigh],
      expectedGrossSpreadPct,
      estCostPct,
      expectedNetSpreadPct,
      costCovered,
      quota,
      triggers,
      steps,
      riskRules: [
        '做T以优化底仓成本为目的，单笔T仓绝不超过可卖底仓 50%',
        '正T低吸后跌破防守位不情绪化补仓；反T卖飞后不盲目追高硬买回',
        '14:25 后只平不开，确保 A 股 T+1 制度下仓位节奏清晰'
      ],
      summary
    };
  }

  return {
    INTRADAY_T_VERSION,
    T_COST_CONFIG,
    INTRADAY_T_KNOWLEDGE_CARDS,
    computeIntradayVwap,
    classifyTradingWindow,
    detectMinuteDivergence,
    computeTQuota,
    evaluateIntradayTPlan
  };
});
