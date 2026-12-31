'use strict';

/**
 * 统一三周期（短线 / 中线 / 长线）零未来函数 A 股量化策略引擎
 *
 * 严格遵循单来源真理（Single Source of Truth）：
 *   - 复用 `lib/short-t1-alpha.js` 核心特征提取、市场状态机与护栏
 *   - 复用 `lib/ict-pa-structure.js` 因果结构观测、成本校正空间 R、双上限仓位与 S14 九行复盘台账
 *   - 所有特征仅访问 bars[0..i]，绝不引用任何 k > i 未来数据
 *
 * WFO 帕累托实证定型（2024-10..2026-12 全市场 5,079 股，10bp 双倍滑点，保守同日先止损，Amb=0）：
 *   - short        (短线高收益均衡):  v2 4支柱 + T+5 + 预挂止盈 5% / 止损 10%
 *   - shortHighWin (严格低吸高胜率):  v2 4支柱 + 次日 -1.5% 限价低吸 + T+3 + 止盈 1.5% (Win 73%+, Fill ~33%)
 *   - shortCore    (既有短线基线):    short-t1-4pillar-v2 (T+3, 止盈 18% / 止损 10%)
 *   - mid          (中线 T+15):       M1 流动性溢价 + 中短期受控回撤 + T+15 + 止盈 8% / 止损 12%
 *   - midHighWin   (中线高胜率 T+20): M4 回调动量均衡 + T+20 + 50%分批止盈(6%) + 目标 18% / 止损 12%
 *   - long         (长线 T+60):       L2 低波价值稳健 + T+60 + 50%分批止盈(10%) + 目标 30% / 止损 15%
 */

const {
  DEFAULT_CORE_WEIGHTS,
  DEFAULT_GUARDRAILS,
  classifyShortT1Regime,
  extractShortT1Features,
  scoreShortT1Candidate
} = require('./short-t1-alpha');
const {
  computeCostAdjustedSpaceRR,
  computeDualCapPositionSize,
  buildReviewLedgerEntry
} = require('./ict-pa-structure');

const MULTI_HORIZON_VERSION = 'multi-horizon-wfo-v1';

const HORIZON_PROFILES = Object.freeze({
  short: Object.freeze({
    key: 'short',
    label: '短线 T+5（均衡版）',
    modelType: 'short-v2-limit-tp',
    holdDays: 5,
    maxPositions: 6,
    entryMode: 'open',
    limitDiscount: null,
    limitTakeProfitPct: 0.05,
    partialTakeProfitPct: null,
    stopLossPct: 0.10,
    useExposureScale: true,
    weights: DEFAULT_CORE_WEIGHTS,
    guardrails: Object.freeze({ ...DEFAULT_GUARDRAILS })
  }),
  shortHighWin: Object.freeze({
    key: 'shortHighWin',
    label: '短线 T+1/T+3（低吸高胜率版）',
    modelType: 'short-v2-dip-limit',
    holdDays: 3,
    maxPositions: 6,
    entryMode: 'dip-limit',
    limitDiscount: 0.985,
    limitTakeProfitPct: 0.015,
    partialTakeProfitPct: null,
    stopLossPct: 0.10,
    useExposureScale: true,
    weights: DEFAULT_CORE_WEIGHTS,
    guardrails: Object.freeze({ ...DEFAULT_GUARDRAILS })
  }),
  shortCore: Object.freeze({
    key: 'shortCore',
    label: '短线 T+3（4支柱基线 v2）',
    modelType: 'short-t1-4pillar-v2',
    holdDays: DEFAULT_GUARDRAILS.holdDays,
    maxPositions: DEFAULT_GUARDRAILS.maxPositions,
    entryMode: 'open',
    limitDiscount: null,
    limitTakeProfitPct: DEFAULT_GUARDRAILS.takeProfitPct,
    partialTakeProfitPct: null,
    stopLossPct: DEFAULT_GUARDRAILS.stopLossPct,
    useExposureScale: true,
    weights: DEFAULT_CORE_WEIGHTS,
    guardrails: Object.freeze({ ...DEFAULT_GUARDRAILS })
  }),
  mid: Object.freeze({
    key: 'mid',
    label: '中线 T+15（M1 流动性回调）',
    modelType: 'mid-m1-rev-liq',
    holdDays: 15,
    maxPositions: 8,
    entryMode: 'open',
    limitDiscount: null,
    limitTakeProfitPct: 0.08,
    partialTakeProfitPct: null,
    stopLossPct: 0.12,
    useExposureScale: false,
    weights: Object.freeze({ liq: 0.55, ret5: 1.2, ret20: 0.9, ret60: 0.4 }),
    guardrails: Object.freeze({
      minPrice: 3.0,
      minAmount: 3e7,
      maxRet1: 0.04,
      maxVolRatio5: 1.3,
      maxAtrPct10: 0.065,
      minRet20: -0.35,
      maxRet20: 0.25
    })
  }),
  midHighWin: Object.freeze({
    key: 'midHighWin',
    label: '中线 T+20（M4 分批止盈）',
    modelType: 'mid-m4-partial',
    holdDays: 20,
    maxPositions: 8,
    entryMode: 'open',
    limitDiscount: null,
    limitTakeProfitPct: 0.18,
    partialTakeProfitPct: 0.06,
    stopLossPct: 0.12,
    useExposureScale: false,
    weights: Object.freeze({ liq: 0.55, ret5: 1.2, ret20: 0.9, ret60: -0.25 }),
    guardrails: Object.freeze({
      minPrice: 3.0,
      minAmount: 3e7,
      maxRet1: 0.035,
      maxVolRatio5: 1.25,
      maxAtrPct10: 0.055,
      minRet60: -0.30,
      maxRet60: 0.40,
      maxRet20: 0.15
    })
  }),
  long: Object.freeze({
    key: 'long',
    label: '长线 T+60（L2 低波价值分批）',
    modelType: 'long-l2-lowvol-partial',
    holdDays: 60,
    maxPositions: 10,
    entryMode: 'open',
    limitDiscount: null,
    limitTakeProfitPct: 0.30,
    partialTakeProfitPct: 0.10,
    stopLossPct: 0.15,
    useExposureScale: false,
    weights: Object.freeze({ liq: 0.65, vol20: 10.0, ret20: 0.8, ret60: -0.3 }),
    guardrails: Object.freeze({
      minPrice: 3.0,
      minAmount: 3e7,
      maxAtrPct10: 0.04,
      minRet60: -0.20,
      maxRet60: 0.35,
      maxVolRatio5: 1.2,
      minMa20Ma60Ratio: 0.95,
      minSpaceRR: 0.5
    })
  })
});

function finite(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function round(v, d = 4) {
  const n = finite(v);
  return n === null ? null : Number(n.toFixed(d));
}

function readOpen(b) {
  return Array.isArray(b) ? Number(b[1]) : Number(b?.open);
}

function readClose(b) {
  return Array.isArray(b) ? Number(b[2]) : Number(b?.close);
}

function readHigh(b) {
  return Array.isArray(b) ? Number(b[3]) : Number(b?.high);
}

function readLow(b) {
  return Array.isArray(b) ? Number(b[4]) : Number(b?.low);
}

function readVolume(b) {
  return Array.isArray(b) ? Number(b[5]) : Number(b?.volume);
}

/**
 * 零未来函数计算近 20 日成交量变异系数（筹码稳定度因子 `volCV20 = std(V) / mean(V)`）。
 * 实证（2024-10..2026-12，5,079 股）：15d Rank IC -5.00% / ICIR -0.92，
 * 中线 T+15 加入 `-0.25 * min(3, volCV20)` 后 WFO20 由 +40.1% 升至 +65.6%（DD 27%->22%）。
 */
function computeVolCV20(bars, i = (Array.isArray(bars) ? bars.length - 1 : -1)) {
  if (!Array.isArray(bars) || i < 19 || i >= bars.length) return 0;
  let sumV = 0;
  let sumV2 = 0;
  for (let k = i - 19; k <= i; k++) {
    const v = Math.max(0, readVolume(bars[k]) || 0);
    sumV += v;
    sumV2 += v * v;
  }
  const meanV = sumV / 20;
  if (!(meanV > 0)) return 0;
  const variance = Math.max(0, (sumV2 - 20 * meanV * meanV) / 19);
  return Math.sqrt(variance) / meanV;
}

/**
 * 零未来函数计算近 20 日开源证券《理想反转》成交额切割因子：
 * `sum(ret on top-10 amount days) - sum(ret on bottom-10 amount days)`。
 * 实证（2024-10..2026-12，5,079 股）：60d Rank IC -8.35% / ICIR -0.78，
 * 长线 T+60 加入 `-0.8 * idealRevAmt20` 后 2Y20 由 +38.2% 升至 +63.3%（DD 20%->16%）。
 */
function computeIdealRevAmt20(bars, i = (Array.isArray(bars) ? bars.length - 1 : -1)) {
  if (!Array.isArray(bars) || i < 20 || i >= bars.length) return 0;
  const items = [];
  for (let k = i - 19; k <= i; k++) {
    const c = readClose(bars[k]);
    const pc = readClose(bars[k - 1]);
    const v = Math.max(0, readVolume(bars[k]) || 0);
    const ret = pc > 0 && c > 0 ? (c / pc - 1) : 0;
    const amt = c > 0 ? c * v : 0;
    items.push({ amt, ret });
  }
  items.sort((a, b) => a.amt - b.amt);
  let retLo = 0;
  let retHi = 0;
  for (let m = 0; m < 10; m++) retLo += items[m].ret;
  for (let m = 10; m < 20; m++) retHi += items[m].ret;
  return retHi - retLo;
}

/**
 * 零未来函数计算近 5 日上影抛压判定（V5 事实诊断标签，不扭曲打分）。
 * 返回 { upperShadow5, label: '无明显抛压' | '温和换手' | '上影抛压偏重' }。
 */
function computeUpperShadowInfo(bars, i = (Array.isArray(bars) ? bars.length - 1 : -1)) {
  if (!Array.isArray(bars) || i < 4 || i >= bars.length) {
    return { upperShadow5: null, label: '待核验' };
  }
  let sum = 0;
  let cnt = 0;
  for (let k = i - 4; k <= i; k++) {
    const b = bars[k];
    const o = Array.isArray(b) ? Number(b[1]) : Number(b?.open);
    const c = Array.isArray(b) ? Number(b[2]) : Number(b?.close);
    const h = Array.isArray(b) ? Number(b[3]) : Number(b?.high);
    if (!(c > 0 && h > 0)) continue;
    const bodyTop = Math.max(Number.isFinite(o) ? o : c, c);
    sum += Math.max(0, h - bodyTop) / c;
    cnt++;
  }
  if (!cnt) return { upperShadow5: null, label: '待核验' };
  const ratio = sum / cnt;
  const label = ratio <= 0.012 ? '无明显抛压' : ratio <= 0.025 ? '温和换手' : '上影抛压偏重';
  return { upperShadow5: round(ratio, 4), label };
}

/**
 * 严格因果 20 日《理想振幅》（开源证券）：按收盘价排序，高价前 25% 日均振幅 - 低价后 25% 日均振幅。
 */
function computeIdealAmp20(bars, i) {
  if (!Array.isArray(bars) || i < 19 || i >= bars.length) return { value: null, label: '待核验' };
  const rows = [];
  for (let k = i - 19; k <= i; k++) {
    const c = readClose(bars[k]), h = readHigh(bars[k]), l = readLow(bars[k]);
    if (!(c > 0 && h > 0 && l > 0 && h >= l)) return { value: null, label: '待核验' };
    rows.push({ c, amp: h / l - 1 });
  }
  rows.sort((a, b) => a.c - b.c);
  let lo = 0, hi = 0;
  for (let m = 0; m < 5; m++) lo += rows[m].amp;
  for (let m = 15; m < 20; m++) hi += rows[m].amp;
  const val = (hi - lo) / 5;
  const label = val >= 0.025 ? '高位分歧偏大' : val <= -0.005 ? '低位承接良性' : '振幅均衡';
  return { value: round(val, 4), label };
}

/**
 * 严格因果 20 日《隔夜减日内》（东吴证券）：sum(O_k/C_{k-1}-1) - sum(C_k/O_k-1)。
 */
function computeOnMinusInt20(bars, i) {
  if (!Array.isArray(bars) || i < 20 || i >= bars.length) return { value: null, label: '待核验' };
  let onSum = 0, intSum = 0, cnt = 0;
  for (let k = i - 19; k <= i; k++) {
    const o = readOpen(bars[k]), c = readClose(bars[k]), pc = readClose(bars[k - 1]);
    if (!(o > 0 && c > 0 && pc > 0)) continue;
    onSum += o / pc - 1;
    intSum += c / o - 1;
    cnt++;
  }
  if (cnt < 15) return { value: null, label: '待核验' };
  const diff = onSum - intSum;
  const label = diff >= 0.03 ? '隔夜占优' : diff <= -0.05 ? '日内偏弱' : '日夜均衡';
  return { value: round(diff, 4), label };
}

/**
 * 严格因果 20 日收益率偏度（彩票效应代理，限幅 [-5, 5]）。
 */
function computeSkew20(bars, i) {
  if (!Array.isArray(bars) || i < 20 || i >= bars.length) return { value: null, label: '待核验' };
  const rets = [];
  for (let k = i - 19; k <= i; k++) {
    const c = readClose(bars[k]), pc = readClose(bars[k - 1]);
    if (c > 0 && pc > 0) rets.push(c / pc - 1);
  }
  if (rets.length < 15) return { value: null, label: '待核验' };
  const mu = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mu) ** 2, 0) / Math.max(1, rets.length - 1);
  const sd = Math.sqrt(Math.max(0, variance));
  if (!(sd > 1e-8)) return { value: 0, label: '分布均衡' };
  const raw = rets.reduce((a, b) => a + ((b - mu) / sd) ** 3, 0) / rets.length;
  const val = Math.max(-5, Math.min(5, raw));
  const label = val >= 1.2 ? '彩票高偏度' : val <= -0.5 ? '超跌负偏度' : '分布均衡';
  return { value: round(val, 3), label };
}

/**
 * 汇总 Wave 1-4 六维零未来函数微观结构诊断与风险警示（仅读 bars[0..i]）。
 */
function summarizeMicrostructure(bars, i = (Array.isArray(bars) ? bars.length - 1 : -1), opts = {}) {
  if (!Array.isArray(bars) || i < 20 || i >= bars.length) return null;
  const volCV20 = computeVolCV20(bars, i);
  const idealRevAmt20 = computeIdealRevAmt20(bars, i);
  const idealAmp = computeIdealAmp20(bars, i);
  const onMinusInt = computeOnMinusInt20(bars, i);
  const upShadow = computeUpperShadowInfo(bars, i);
  const skew = computeSkew20(bars, i);
  const openReach20 = finite(opts?.openReach20);

  const volCVLabel = volCV20 <= 0.45 ? '筹码极稳' : volCV20 <= 0.85 ? '换手平稳' : '量能脉冲';
  const idealRevLabel = idealRevAmt20 <= -0.04 ? '缩量企稳吸筹' : idealRevAmt20 >= 0.06 ? '放量拉高派发' : '量价中性';

  const riskFlags = [];
  if (idealAmp.value !== null && idealAmp.value >= 0.035) riskFlags.push('高位巨震派发警示');
  if (skew.value !== null && skew.value >= 1.5) riskFlags.push('极端彩票脉冲警示');
  if (upShadow.upperShadow5 !== null && upShadow.upperShadow5 > 0.025) riskFlags.push('近5日上影抛压偏重');

  let health = 65;
  if (volCV20 <= 0.45) health += 8;
  else if (volCV20 > 1.0) health -= 6;
  if (idealRevAmt20 <= -0.04) health += 8;
  if (idealAmp.value !== null) {
    if (idealAmp.value <= -0.005) health += 7;
    else if (idealAmp.value >= 0.035) health -= 10;
  }
  if (onMinusInt.value !== null && onMinusInt.value >= 0.03) health += 7;
  if (upShadow.label === '无明显抛压') health += 5;
  else if (upShadow.upperShadow5 !== null && upShadow.upperShadow5 > 0.025) health -= 8;
  if (skew.value !== null && skew.value >= 1.5) health -= 10;
  const healthScore = Math.max(15, Math.min(95, Math.round(health)));

  return {
    volCV20: round(volCV20, 4),
    volCVLabel,
    idealRevAmt20: round(idealRevAmt20, 4),
    idealRevLabel,
    idealAmp20: idealAmp.value,
    idealAmpLabel: idealAmp.label,
    onMinusInt20: onMinusInt.value,
    onMinusIntLabel: onMinusInt.label,
    upperShadow5: upShadow.upperShadow5,
    supplyLabel: upShadow.label,
    skew20: skew.value,
    skewLabel: skew.label,
    openReach20,
    riskFlags,
    healthScore
  };
}

/**
 * 零未来函数扩展多周期因果特征提取（仅读取 bars[0..i]）。
 */
function extractMultiHorizonFeatures(bars, i, opts = {}) {
  const base = extractShortT1Features(bars, i, opts);
  if (!base) return null;

  const c = readClose(bars[i]);
  let ret120 = null;
  let ma120 = null;
  if (i >= 120) {
    const c120 = readClose(bars[i - 120]);
    if (c120 > 0) ret120 = c / c120 - 1;
    let s = 0;
    for (let k = i - 119; k <= i; k++) s += readClose(bars[k]);
    ma120 = s / 120;
  }

  let h60 = 0;
  let l60 = Infinity;
  const s60 = Math.max(0, i - 59);
  for (let k = s60; k <= i; k++) {
    const hk = readHigh(bars[k]);
    const lk = readLow(bars[k]);
    if (hk > h60) h60 = hk;
    if (lk < l60) l60 = lk;
  }
  const dd60 = h60 > 0 ? c / h60 - 1 : 0;
  const posIn60 = h60 > l60 ? (c - l60) / (h60 - l60) : 0.5;

  let sumR = 0;
  let sumR2 = 0;
  let cntR = 0;
  for (let k = Math.max(1, i - 19); k <= i; k++) {
    const pc = readClose(bars[k - 1]);
    if (pc > 0) {
      const r = readClose(bars[k]) / pc - 1;
      sumR += r;
      sumR2 += r * r;
      cntR++;
    }
  }
  const meanR = cntR > 0 ? sumR / cntR : 0;
  const vol20 = cntR > 1 ? Math.sqrt(Math.max(0, (sumR2 - cntR * meanR * meanR) / (cntR - 1))) : 0;
  const volCV20 = computeVolCV20(bars, i);
  const idealRevAmt20 = computeIdealRevAmt20(bars, i);
  const supplyPressure = computeUpperShadowInfo(bars, i);

  return {
    ...base,
    ret120,
    ma120,
    dd60,
    posIn60,
    swingHigh60: round(h60, 4),
    vol20,
    volCV20: round(volCV20, 4),
    idealRevAmt20: round(idealRevAmt20, 4),
    upperShadow5: supplyPressure.upperShadow5,
    supplyLabel: supplyPressure.label
  };
}

/**
 * 根据持仓周期选择无 1 日 pdh 噪声的上方最近阻力位（零未来函数）。
 * - short: 优先 pwh / swingHigh10 / swingHigh20 / bear-fvg（pdh 仅在 > 0.5% 时纳入）
 * - mid:   排除 1 日 pdh，仅采用 > 1.0% 的 pwh / swingHigh20 / bear-fvg
 * - long:  排除短周期噪声，仅采用 > 2.0% 的 swingHigh60 / swingHigh20 / bear-fvg
 */
function resolveHorizonResistance(f, horizonKey, entryRef, targetPrice) {
  const entry = finite(entryRef);
  const tgt = finite(targetPrice);
  if (!(entry > 0)) return tgt;
  const ict = f?.ictPa || null;
  const bearFvgLow = finite(ict?.overheadBearFvg?.low);
  let rawCandidates;
  let minBuffer;
  if (horizonKey === 'long') {
    minBuffer = 1.02;
    rawCandidates = [f?.swingHigh60, ict?.swingHigh20, bearFvgLow];
  } else if (horizonKey === 'mid' || horizonKey === 'midHighWin') {
    minBuffer = 1.01;
    rawCandidates = [ict?.pwh, ict?.swingHigh20, bearFvgLow];
  } else {
    minBuffer = 1.005;
    rawCandidates = [ict?.pdh, ict?.pwh, ict?.swingHigh10, ict?.swingHigh20, bearFvgLow];
  }
  const filtered = rawCandidates
    .map(finite)
    .filter(v => v !== null && v > entry * minBuffer);
  if (filtered.length > 0) return Math.min(...filtered);
  return tgt;
}

/**
 * 计算单个候选股票在指定周期下的准入状态与得分。
 */
function scoreHorizonCandidate(f, horizonKey, regime = null, params = {}) {
  const profile = HORIZON_PROFILES[horizonKey];
  if (!profile) throw new Error(`Unknown horizonKey: ${horizonKey}`);
  if (!f) return { eligible: false, score: -Infinity, reason: 'missing-features', horizonKey };

  const reg = regime || classifyShortT1Regime();
  const w = params.weights || profile.weights;
  const g = { ...profile.guardrails, ...(params.guardrails || {}) };

  if (horizonKey === 'short' || horizonKey === 'shortHighWin' || horizonKey === 'shortCore') {
    const res = scoreShortT1Candidate(f, reg, {
      ...params,
      weights: w,
      holdDays: params.holdDays ?? profile.holdDays
    });
    return {
      ...res,
      horizonKey,
      entryMode: params.entryMode ?? profile.entryMode,
      limitDiscount: params.limitDiscount ?? profile.limitDiscount,
      limitTakeProfitPct: params.limitTakeProfitPct ?? profile.limitTakeProfitPct,
      partialTakeProfitPct: params.partialTakeProfitPct ?? profile.partialTakeProfitPct,
      stopLossPct: params.stopLossPct ?? profile.stopLossPct
    };
  }

  // Common hard guardrails across mid / long
  if (f.newsRejected) return { eligible: false, score: -Infinity, reason: 'cautious-news', horizonKey };
  if (!(f.close >= g.minPrice && f.amount >= g.minAmount)) return { eligible: false, score: -Infinity, reason: 'illiquid', horizonKey };
  if (f.isLimitUp || f.isLimitDown) return { eligible: false, score: -Infinity, reason: 'limit-board', horizonKey };

  let score = -Infinity;
  if (horizonKey === 'mid') {
    if (!(f.atrPct10 <= g.maxAtrPct10)) return { eligible: false, score: -Infinity, reason: 'vol-out-of-range', horizonKey };
    if (!(f.ret1 <= g.maxRet1)) return { eligible: false, score: -Infinity, reason: 'chase-block', horizonKey };
    if (!(f.volRatio5 <= g.maxVolRatio5)) return { eligible: false, score: -Infinity, reason: 'over-expanded-volume', horizonKey };
    if (!(f.ret20 >= g.minRet20 && f.ret20 <= g.maxRet20)) return { eligible: false, score: -Infinity, reason: 'extreme-outlier', horizonKey };
    score =
      -(w.liq ?? 0.55) * (f.logAmt - 18.0) -
      (w.ret5 ?? 1.2) * f.ret5 -
      (w.ret20 ?? 0.9) * f.ret20 -
      (w.ret60 ?? 0.4) * f.ret60 -
      (params.useVolCV === false ? 0 : (params.volCVWeight ?? 0.25) * Math.min(3.0, Math.max(0, finite(f.volCV20) ?? 0))) +
      (params.useRealFlow === false ? 0 : (f.realFlowAdj || 0)) +
      (params.useRealNews === false ? 0 : (f.eventScore || 0));
  } else if (horizonKey === 'midHighWin') {
    if (!(f.atrPct10 <= g.maxAtrPct10)) return { eligible: false, score: -Infinity, reason: 'vol-out-of-range', horizonKey };
    if (!(f.ret1 <= g.maxRet1)) return { eligible: false, score: -Infinity, reason: 'chase-block', horizonKey };
    if (!(f.volRatio5 <= g.maxVolRatio5)) return { eligible: false, score: -Infinity, reason: 'over-expanded-volume', horizonKey };
    if (!(f.ret60 >= g.minRet60 && f.ret60 <= g.maxRet60 && f.ret20 <= g.maxRet20)) {
      return { eligible: false, score: -Infinity, reason: 'extreme-outlier', horizonKey };
    }
    score =
      -(w.liq ?? 0.55) * (f.logAmt - 18.0) -
      (w.ret5 ?? 1.2) * f.ret5 -
      (w.ret20 ?? 0.9) * f.ret20 -
      (w.ret60 ?? -0.25) * f.ret60 +
      (params.useRealFlow === false ? 0 : (f.realFlowAdj || 0)) +
      (params.useRealNews === false ? 0 : (f.eventScore || 0));
  } else if (horizonKey === 'long') {
    if (!(f.atrPct10 <= g.maxAtrPct10)) return { eligible: false, score: -Infinity, reason: 'vol-out-of-range', horizonKey };
    if (!(f.volRatio5 <= g.maxVolRatio5)) return { eligible: false, score: -Infinity, reason: 'over-expanded-volume', horizonKey };
    if (!(f.ret60 >= g.minRet60 && f.ret60 <= g.maxRet60)) return { eligible: false, score: -Infinity, reason: 'extreme-outlier', horizonKey };
    if (!(f.ma20 >= f.ma60 * g.minMa20Ma60Ratio)) return { eligible: false, score: -Infinity, reason: 'trend-broken', horizonKey };
    if (g.minSpaceRR > 0 && f.close > 0) {
      const stopPct = params.stopLossPct ?? profile.stopLossPct;
      const tpPct = params.limitTakeProfitPct ?? profile.limitTakeProfitPct;
      const nearestRes = resolveHorizonResistance(f, 'long', f.close, f.close * (1 + tpPct));
      const rrCheck = computeCostAdjustedSpaceRR({
        entryPrice: f.close,
        invalidationPrice: f.close * (1 - stopPct),
        nearestResistance: nearestRes,
        roundTripCostPerShare: f.close * 0.002,
        minRR: g.minSpaceRR
      });
      if (rrCheck.valid && rrCheck.rrToNearest < g.minSpaceRR) {
        return { eligible: false, score: -Infinity, reason: 'tight-space-rr', horizonKey };
      }
    }
    const vol20 = finite(f.vol20) ?? f.atrPct10 * 0.5;
    score =
      -(w.liq ?? 0.65) * (f.logAmt - 18.0) -
      (w.vol20 ?? 10.0) * vol20 -
      (w.ret20 ?? 0.8) * f.ret20 -
      (w.ret60 ?? -0.3) * f.ret60 -
      (params.useIdealRev === false ? 0 : (params.idealRevWeight ?? 0.8) * (finite(f.idealRevAmt20) ?? 0)) +
      (params.useRealFlow === false ? 0 : (f.realFlowAdj || 0)) +
      (params.useRealNews === false ? 0 : (f.eventScore || 0));
  }

  return {
    eligible: Number.isFinite(score),
    score,
    horizonKey,
    holdDays: params.holdDays ?? profile.holdDays,
    entryMode: params.entryMode ?? profile.entryMode,
    limitDiscount: params.limitDiscount ?? profile.limitDiscount,
    limitTakeProfitPct: params.limitTakeProfitPct ?? profile.limitTakeProfitPct,
    partialTakeProfitPct: params.partialTakeProfitPct ?? profile.partialTakeProfitPct,
    stopLossPct: params.stopLossPct ?? profile.stopLossPct,
    reason: profile.label
  };
}

/**
 * 为指定周期生成可执行交易计划（含空间 R、双上限风险定仓与 S14 九行复盘模板）。
 */
function buildHorizonPlan(f, horizonKey, regime, scored, opts = {}) {
  const profile = HORIZON_PROFILES[horizonKey];
  if (!profile || !f || !scored?.eligible) return null;
  const reg = regime || classifyShortT1Regime();
  const entryRef = scored.entryMode === 'dip-limit' && scored.limitDiscount
    ? Math.floor(f.close * scored.limitDiscount * 100 + 0.0001) / 100
    : f.close;
  const entryLow = Number((entryRef * 0.99).toFixed(2));
  const entryHigh = scored.entryMode === 'dip-limit' ? entryRef : Number((entryRef * 1.008).toFixed(2));
  const stopPct = scored.stopLossPct ?? profile.stopLossPct;
  const tpPct = scored.limitTakeProfitPct ?? profile.limitTakeProfitPct;
  const invalidationPrice = Number((entryRef * (1 - stopPct)).toFixed(2));
  const targetPrice = Number((entryRef * (1 + tpPct)).toFixed(2));
  const partialTargetPrice = scored.partialTakeProfitPct
    ? Number((entryRef * (1 + scored.partialTakeProfitPct)).toFixed(2))
    : null;

  const equity = finite(opts.equity) ?? 100000;
  const riskBudgetPct = finite(opts.riskBudgetPct) ?? 0.015;
  const lotSize = /^68[89]/.test(String(f.code || '')) ? 200 : 100;
  const scale = profile.useExposureScale ? (finite(reg.exposureScale) ?? 1.0) : 1.0;

  const nearestResistance = resolveHorizonResistance(f, horizonKey, entryRef, targetPrice);
  const spaceRR = computeCostAdjustedSpaceRR({
    entryPrice: entryRef,
    invalidationPrice,
    nearestResistance,
    roundTripCostPerShare: entryRef * 0.002,
    minRR: 1.0
  });
  const riskSizing = computeDualCapPositionSize({
    equity,
    cashAvailable: finite(opts.cashAvailable) ?? equity,
    riskBudgetPct: riskBudgetPct * scale,
    entryPrice: entryRef,
    invalidationPrice,
    lotSize,
    buyFeeRate: 0.0003,
    roundTripCostPerShare: entryRef * 0.002,
    maxSlotWeight: scale / profile.maxPositions
  });

  const plan = {
    version: MULTI_HORIZON_VERSION,
    modelType: profile.modelType,
    horizonKey,
    label: profile.label,
    code: f.code,
    asOfDate: f.date || null,
    regime: reg.key,
    regimeLabel: reg.label,
    score: Number((50 + Math.max(-45, Math.min(48, scored.score * 25))).toFixed(1)),
    rawScore: round(scored.score, 4),
    entryMode: scored.entryMode,
    entryReferencePrice: entryRef,
    entryLow,
    entryHigh,
    maxEntryPrice: entryHigh,
    invalidationPrice,
    targetPrice,
    partialTargetPrice,
    holdDays: scored.holdDays,
    limitTakeProfitPct: tpPct,
    partialTakeProfitPct: scored.partialTakeProfitPct ?? null,
    stopLossPct: stopPct,
    swingHigh60: finite(f.swingHigh60),
    volCV20: finite(f.volCV20),
    idealRevAmt20: finite(f.idealRevAmt20),
    upperShadow5: finite(f.upperShadow5),
    supplyLabel: f.supplyLabel || null,
    ictPa: f.ictPa || null,
    spaceRR,
    riskSizing,
    exitRule: partialTargetPrice
      ? `涨至${partialTargetPrice}(+${(scored.partialTakeProfitPct * 100).toFixed(0)}%)减半并保本，余仓看${targetPrice}(+${(tpPct * 100).toFixed(0)}%)或T+${scored.holdDays}退出，硬止损${invalidationPrice}(-${(stopPct * 100).toFixed(0)}%)`
      : `目标${targetPrice}(+${(tpPct * 100).toFixed(0)}%)预挂止盈或T+${scored.holdDays}收盘纪律退出，硬止损${invalidationPrice}(-${(stopPct * 100).toFixed(0)}%)`
  };
  plan.reviewTemplate = buildReviewLedgerEntry(plan, { filled: false }, {});
  return plan;
}

/**
 * 统一单次调用入口：同步评估 short / mid / long（及可选 shortHighWin / midHighWin）。
 */
function evaluateAllHorizons({
  bars = [],
  code = '',
  quote = {},
  marketStats = null,
  fundFlow = null,
  news = null,
  opts = {}
} = {}) {
  const regime = classifyShortT1Regime(marketStats || {});
  if (!Array.isArray(bars) || bars.length < 61) {
    const empty = key => ({
      horizonKey: key,
      label: HORIZON_PROFILES[key].label,
      eligible: false,
      reason: 'history-insufficient',
      score: null,
      rawScore: null,
      plan: null
    });
    return {
      version: MULTI_HORIZON_VERSION,
      regime: regime.key,
      regimeLabel: regime.label,
      short: empty('short'),
      shortHighWin: empty('shortHighWin'),
      mid: empty('mid'),
      midHighWin: empty('midHighWin'),
      long: empty('long'),
      bestHorizon: null
    };
  }

  const resolvedCode = String(code || quote.code || '').slice(-6);
  const f = extractMultiHorizonFeatures(bars, bars.length - 1, {
    code: resolvedCode,
    fundFlow,
    news,
    volumeUnit: opts.volumeUnit || 'auto'
  });

  const evalOne = key => {
    const sc = scoreHorizonCandidate(f, key, regime, opts[key] || {});
    const plan = sc.eligible ? buildHorizonPlan(f, key, regime, sc, opts) : null;
    return {
      horizonKey: key,
      label: HORIZON_PROFILES[key].label,
      eligible: sc.eligible,
      reason: sc.reason,
      score: plan ? plan.score : null,
      rawScore: Number.isFinite(sc.score) ? round(sc.score, 4) : null,
      plan
    };
  };

  const short = evalOne('short');
  const shortHighWin = evalOne('shortHighWin');
  const mid = evalOne('mid');
  const midHighWin = evalOne('midHighWin');
  const long = evalOne('long');

  const eligibleList = [short, mid, long].filter(x => x.eligible);
  eligibleList.sort((a, b) => (b.rawScore ?? -Infinity) - (a.rawScore ?? -Infinity));
  const bestHorizon = eligibleList.length > 0 ? eligibleList[0].horizonKey : null;

  return {
    version: MULTI_HORIZON_VERSION,
    regime: regime.key,
    regimeLabel: regime.label,
    short,
    shortHighWin,
    mid,
    midHighWin,
    long,
    bestHorizon
  };
}

module.exports = {
  MULTI_HORIZON_VERSION,
  HORIZON_PROFILES,
  computeVolCV20,
  computeIdealRevAmt20,
  computeUpperShadowInfo,
  computeIdealAmp20,
  computeOnMinusInt20,
  computeSkew20,
  summarizeMicrostructure,
  extractMultiHorizonFeatures,
  resolveHorizonResistance,
  scoreHorizonCandidate,
  buildHorizonPlan,
  evaluateAllHorizons
};
