'use strict';

/**
 * A 股股票基本盘知识与量化诊断引擎 (Fundamental Analysis Engine — v1)
 *
 * 100% 纯函数、零网络/磁盘 IO，供主进程、早盘推股脚本、统一策略引擎及单元测试共用。
 * 五大支柱：
 *   1. 盈利能力与杜邦拆解 (profitability)
 *   2. 成长性与单季/扣非拐点 (growth)
 *   3. 现金流质量与盈利含金量 (cashflow)
 *   4. 资产负债表安全与财务排雷 (safety)
 *   5. 估值安全边际与市值结构 (valuation)
 *
 * A 股本土化口径修正：
 *   - 季报/中报 ROE/ROA 为年初至今累计值，按报告期年化并与最新完整年报对照；
 *   - 自动识别金融股（银行/保险/证券/信托/多元金融），豁免非金融负债率/流动比率/毛利率硬排雷；
 *   - A 股改良 Piotroski F-Score（9 项）严格采用上年同报告期同比，缺失项不补零；
 *   - 短/中/长三周期差异化权重：短线排雷优先、中线重景气拐点与现金流、长线重 ROE/造血/估值安全边际。
 */

const FUNDAMENTAL_VERSION = 'fundamental-v1';

const FUNDAMENTAL_KNOWLEDGE_CARDS = Object.freeze([
  {
    key: 'dupont',
    title: '杜邦三因子拆解（看清 ROE 成色）',
    formula: 'ROE = 净利率 × 总资产周转率 × 权益乘数',
    tip: '高净利代表品牌/技术壁垒，高周转代表运营效率；非金融股若仅靠高权益乘数（高负债）推高 ROE，周期下行期风险最大。'
  },
  {
    key: 'deduct',
    title: '扣非净利润与单季拐点',
    formula: '扣非占比 = 扣非净利润 / 归母净利润',
    tip: '剔除政府补助与资产处置后更能反映主业；扣非占比 >= 70% 为主业扎实，单季同比与环比同时转强往往领先股价趋势拐点。'
  },
  {
    key: 'cashflow',
    title: '现金流验真（利润含金量）',
    formula: '净现比 = 经营现金流净额 / 净利润；收现比 = 销售收现 / 营收',
    tip: '净利润可调节但现金流难造假；净现比长期低于 0.5 或为负需警惕“纸面富贵”与应收账款坏账风险。'
  },
  {
    key: 'safety',
    title: '资产负债表排雷与金融股分流',
    formula: '非金融重点关注：资产负债率、有息负债率、流动比率、应收周转天数',
    tip: '银行/保险/证券以负债为经营工具（如银行负债率常在 90% 左右），必须豁免非金融偿债率硬排雷，改看盈利稳定性与估值。'
  },
  {
    key: 'valuation',
    title: '估值安全边际（PEG 与 PB-ROE）',
    formula: 'PEG = PE / 净利增速(%)；PB-ROE = PB / (ROE% / 10)',
    tip: '好公司不等于好价格。PEG <= 1.0 通常具成长性价比；PB-ROE <= 1.2 且 ROE 稳健代表相对净资产盈利能力未明显透支。'
  },
  {
    key: 'horizon',
    title: '短 / 中 / 长三周期基本盘法则',
    formula: '短线重排雷 · 中线重拐点 · 长线重壁垒与安全边际',
    tip: '短线 T+1/T+5 硬排雷拦截即可，避免因估值偏高误杀弹性；中线 T+15/20 侧重扣非与现金流；长线 T+60 侧重高 ROE、F-Score 与安全边际。'
  }
]);

const PILLAR_WEIGHTS = Object.freeze({
  overall: { profitability: 0.25, growth: 0.20, cashflow: 0.20, safety: 0.20, valuation: 0.15 },
  short: { profitability: 0.15, growth: 0.20, cashflow: 0.20, safety: 0.35, valuation: 0.10 },
  mid: { profitability: 0.25, growth: 0.35, cashflow: 0.20, safety: 0.15, valuation: 0.05 },
  long: { profitability: 0.30, growth: 0.05, cashflow: 0.25, safety: 0.20, valuation: 0.20 }
});

function finite(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function clamp(v, lo = 0, hi = 100) {
  return Math.max(lo, Math.min(hi, v));
}

function round(v, d = 2) {
  const n = finite(v);
  return n === null ? null : Number(n.toFixed(d));
}

function pickNum(row, keys) {
  if (!row || typeof row !== 'object') return null;
  for (const k of keys) {
    const n = finite(row[k]);
    if (n !== null) return n;
  }
  return null;
}

function detectFinancialInstitution({ orgType = '', industry = '', name = '' } = {}) {
  const ot = String(orgType || '');
  const ind = String(industry || '');
  const nm = String(name || '');
  const combined = `${ot} ${ind} ${nm}`;
  if (/银行|保险|证券|券商|多元金融|信托|期货/.test(ot) || /银行|保险|证券|券商|多元金融|信托|期货/.test(ind)) {
    const kind = /银行/.test(combined) ? '银行'
      : /保险/.test(combined) ? '保险'
        : /证券|券商/.test(combined) ? '证券'
          : '金融';
    return { isFinancial: true, kind };
  }
  if (/银行|保险|证券|人寿|财险|信托|期货/.test(nm) && !/设备|软件|科技|服务/.test(nm)) {
    return { isFinancial: true, kind: '金融' };
  }
  return { isFinancial: false, kind: '' };
}

function inferReportScale(row) {
  if (!row || typeof row !== 'object') {
    return { year: null, periodType: 'unknown', periodKey: '', annualizeFactor: null, label: '' };
  }
  const name = String(row.REPORT_DATE_NAME || row.report || row.REPORT_TYPE || '');
  const rawDate = String(row.REPORT_DATE || '').slice(0, 10);
  const yearMatch = String(row.REPORT_YEAR || '').match(/\d{4}/)
    || rawDate.match(/^(\d{4})/)
    || name.match(/(\d{4})/);
  const year = yearMatch ? Number(yearMatch[0]) : null;
  const md = rawDate.length === 10 ? rawDate.slice(5, 10) : '';

  let periodType = 'unknown';
  let periodKey = md;
  let annualizeFactor = null;
  if (/年报|年度/.test(name) || md === '12-31') {
    periodType = 'FY';
    periodKey = '12-31';
    annualizeFactor = 1;
  } else if (/三季报|前三季/.test(name) || md === '09-30') {
    periodType = 'Q3';
    periodKey = '09-30';
    annualizeFactor = 4 / 3;
  } else if (/中报|半年报/.test(name) || md === '06-30') {
    periodType = 'H1';
    periodKey = '06-30';
    annualizeFactor = 2;
  } else if (/一季报/.test(name) || md === '03-31') {
    periodType = 'Q1';
    periodKey = '03-31';
    annualizeFactor = 4;
  }
  return { year, periodType, periodKey, annualizeFactor, label: name || rawDate };
}

function findPriorSamePeriodRow(latest, quarterRows = [], annualRows = []) {
  if (!latest) return null;
  const cur = inferReportScale(latest);
  if (!cur.year || !cur.periodKey) return null;
  const targetYear = cur.year - 1;
  const pool = [...(Array.isArray(quarterRows) ? quarterRows : []), ...(Array.isArray(annualRows) ? annualRows : [])];
  for (const row of pool) {
    if (!row || row === latest) continue;
    const sc = inferReportScale(row);
    if (sc.year === targetYear && sc.periodKey === cur.periodKey) {
      return row;
    }
  }
  return null;
}

function computePiotroskiFScore(latest, priorSamePeriod, { isFinancial = false } = {}) {
  if (!latest) {
    return { score: null, available: 0, max: 9, normalized100: null, grade: '待核验', priorReport: '', items: [] };
  }
  const prior = priorSamePeriod || null;
  const priorScale = inferReportScale(prior);

  const roa = pickNum(latest, ['ZZCJLL', 'ROA']);
  const priorRoa = pickNum(prior, ['ZZCJLL', 'ROA']);
  const ocfPs = pickNum(latest, ['MGJYXJJE']);
  const eps = pickNum(latest, ['EPSJB']);
  const ncoProfit = pickNum(latest, ['NCO_NETPROFIT']);
  const debtRatio = pickNum(latest, ['ZCFZL']);
  const debtRatioYoY = pickNum(latest, ['ZCFZLTZ']);
  const priorDebtRatio = pickNum(prior, ['ZCFZL']);
  const currentRatio = pickNum(latest, ['LD']);
  const priorCurrentRatio = pickNum(prior, ['LD']);
  const grossMargin = pickNum(latest, ['XSMLL']);
  const grossMarginYoY = pickNum(latest, ['XSMLL_TB']);
  const priorGrossMargin = pickNum(prior, ['XSMLL']);
  const netMargin = pickNum(latest, ['XSJLL']);
  const priorNetMargin = pickNum(prior, ['XSJLL']);
  const assetTurnover = pickNum(latest, ['TOAZZL']);
  const priorAssetTurnover = pickNum(prior, ['TOAZZL']);
  const parentProfit = pickNum(latest, ['PARENTNETPROFIT']);
  const deductProfit = pickNum(latest, ['KCFJCXSYJLR']);
  const deductRatio = parentProfit !== null && parentProfit > 0 && deductProfit !== null
    ? deductProfit / parentProfit : null;

  const items = [
    {
      key: 'roaPos',
      label: '资产回报为正 (ROA>0)',
      status: roa === null ? 'unavailable' : roa > 0 ? 'pass' : 'fail',
      value: roa === null ? '--' : `${roa.toFixed(2)}%`
    },
    {
      key: 'ocfPos',
      label: '经营现金流为正 (OCF>0)',
      status: ocfPs === null ? 'unavailable' : ocfPs > 0 ? 'pass' : 'fail',
      value: ocfPs === null ? '--' : `${ocfPs.toFixed(2)}元/股`
    },
    {
      key: 'dRoa',
      label: '同报告期 ROA 改善',
      status: roa === null || priorRoa === null ? 'unavailable' : roa > priorRoa ? 'pass' : 'fail',
      value: roa !== null && priorRoa !== null ? `${(roa - priorRoa >= 0 ? '+' : '')}${(roa - priorRoa).toFixed(2)}pct` : '待对比'
    },
    {
      key: 'accrual',
      label: '盈利含金量 (OCF≥净利润)',
      status: ncoProfit !== null
        ? (ncoProfit >= 1 ? 'pass' : 'fail')
        : (ocfPs !== null && eps !== null && eps > 0 ? (ocfPs >= eps ? 'pass' : 'fail') : 'unavailable'),
      value: ncoProfit !== null
        ? `净现比${ncoProfit.toFixed(2)}`
        : (ocfPs !== null && eps !== null && eps > 0 ? `${ocfPs.toFixed(2)}/${eps.toFixed(2)}` : '--')
    },
    {
      key: 'dLeverage',
      label: '同报告期杠杆下降',
      status: isFinancial
        ? 'exempt'
        : debtRatioYoY !== null
          ? (debtRatioYoY < 0 ? 'pass' : 'fail')
          : (debtRatio !== null && priorDebtRatio !== null ? (debtRatio < priorDebtRatio ? 'pass' : 'fail') : 'unavailable'),
      value: isFinancial
        ? '金融股豁免'
        : debtRatioYoY !== null
          ? `同比${debtRatioYoY >= 0 ? '+' : ''}${debtRatioYoY.toFixed(1)}%`
          : (debtRatio !== null && priorDebtRatio !== null ? `${(debtRatio - priorDebtRatio >= 0 ? '+' : '')}${(debtRatio - priorDebtRatio).toFixed(1)}pct` : '待对比')
    },
    {
      key: 'dLiquidity',
      label: '同报告期流动比率改善',
      status: isFinancial
        ? 'exempt'
        : (currentRatio !== null && priorCurrentRatio !== null ? (currentRatio > priorCurrentRatio ? 'pass' : 'fail') : 'unavailable'),
      value: isFinancial
        ? '金融股豁免'
        : (currentRatio !== null && priorCurrentRatio !== null ? `${currentRatio.toFixed(2)} vs ${priorCurrentRatio.toFixed(2)}` : '待对比')
    },
    {
      key: 'dMargin',
      label: isFinancial ? '同报告期净利率改善' : '同报告期毛利率改善',
      status: isFinancial
        ? (netMargin !== null && priorNetMargin !== null ? (netMargin > priorNetMargin ? 'pass' : 'fail') : 'unavailable')
        : grossMarginYoY !== null
          ? (grossMarginYoY > 0 ? 'pass' : 'fail')
          : (grossMargin !== null && priorGrossMargin !== null ? (grossMargin > priorGrossMargin ? 'pass' : 'fail') : 'unavailable'),
      value: isFinancial
        ? (netMargin !== null && priorNetMargin !== null ? `${(netMargin - priorNetMargin >= 0 ? '+' : '')}${(netMargin - priorNetMargin).toFixed(2)}pct` : '待对比')
        : grossMarginYoY !== null
          ? `同比${grossMarginYoY >= 0 ? '+' : ''}${grossMarginYoY.toFixed(2)}%`
          : (grossMargin !== null && priorGrossMargin !== null ? `${(grossMargin - priorGrossMargin >= 0 ? '+' : '')}${(grossMargin - priorGrossMargin).toFixed(2)}pct` : '待对比')
    },
    {
      key: 'dTurnover',
      label: '同报告期资产周转改善',
      status: isFinancial
        ? 'exempt'
        : (assetTurnover !== null && priorAssetTurnover !== null ? (assetTurnover > priorAssetTurnover ? 'pass' : 'fail') : 'unavailable'),
      value: isFinancial
        ? '金融股豁免'
        : (assetTurnover !== null && priorAssetTurnover !== null ? `${assetTurnover.toFixed(2)} vs ${priorAssetTurnover.toFixed(2)}` : '待对比')
    },
    {
      key: 'deductQuality',
      label: '扣非盈利真实性 (≥70%)',
      status: deductRatio === null
        ? (parentProfit !== null && parentProfit <= 0 ? 'fail' : 'unavailable')
        : (deductProfit > 0 && deductRatio >= 0.70 ? 'pass' : 'fail'),
      value: deductRatio !== null ? `${(deductRatio * 100).toFixed(0)}%` : (parentProfit !== null && parentProfit <= 0 ? '归母亏损' : '--')
    }
  ];

  const counted = items.filter(it => it.status === 'pass' || it.status === 'fail');
  const passed = counted.filter(it => it.status === 'pass').length;
  const available = counted.length;
  const normalized100 = available >= 3 ? round(passed / available * 100, 0) : null;
  const scaled9 = available >= 3 ? round(passed / available * 9, 1) : null;
  const grade = normalized100 === null ? '待核验'
    : normalized100 >= 78 ? '卓越'
      : normalized100 >= 62 ? '良好'
        : normalized100 >= 44 ? '中性'
          : '偏弱';

  return {
    score: passed,
    available,
    max: 9,
    scaled9,
    normalized100,
    grade,
    priorReport: priorScale.label || '',
    items
  };
}

function weightedMean(entries) {
  let wSum = 0;
  let vSum = 0;
  for (const { score, weight } of entries) {
    if (score === null || !Number.isFinite(score) || !(weight > 0)) continue;
    wSum += weight;
    vSum += score * weight;
  }
  return wSum > 0 ? round(vSum / wSum, 1) : null;
}

function gradeFromScore(score, hasHardLandmine = false) {
  if (score === null || !Number.isFinite(score)) return { code: 'N/A', label: '待核验', tone: 'gray' };
  if (hasHardLandmine || score < 35) return { code: 'D', label: 'D 风险排雷', tone: 'red' };
  if (score >= 80) return { code: 'A+', label: 'A+ 核心优质', tone: 'green' };
  if (score >= 68) return { code: 'A', label: 'A 稳健良好', tone: 'green' };
  if (score >= 52) return { code: 'B', label: 'B 中性合格', tone: 'blue' };
  return { code: 'C', label: 'C 偏弱警惕', tone: 'amber' };
}

function classifyDupont({ isFinancial, netMargin, assetTurnover, equityMultiplier }) {
  if (isFinancial) {
    return {
      driver: '金融高杠杆特性',
      detail: `净利率 ${netMargin != null ? netMargin.toFixed(1) + '%' : '--'} · 权益乘数 ${equityMultiplier != null ? equityMultiplier.toFixed(2) + 'x' : '--'}`
    };
  }
  if (netMargin === null && assetTurnover === null && equityMultiplier === null) {
    return { driver: '杜邦待核验', detail: '缺少净利率/周转率/权益乘数' };
  }
  let driver = '均衡驱动';
  if (equityMultiplier !== null && equityMultiplier >= 3.0 && (netMargin === null || netMargin < 10)) {
    driver = '高杠杆驱动';
  } else if (netMargin !== null && netMargin >= 18) {
    driver = '高净利驱动';
  } else if (assetTurnover !== null && assetTurnover >= 0.9) {
    driver = '高周转驱动';
  } else if (netMargin !== null && netMargin < 5) {
    driver = '低利承压型';
  }
  return {
    driver,
    detail: `净利率 ${netMargin != null ? netMargin.toFixed(1) + '%' : '--'} × 周转 ${assetTurnover != null ? assetTurnover.toFixed(2) : '--'} × 乘数 ${equityMultiplier != null ? equityMultiplier.toFixed(2) + 'x' : '--'}`
  };
}

function normalizeMarketCapYi(rawValue) {
  const n = finite(rawValue);
  if (n === null || n <= 0) return null;
  // main.js quotes store market cap in CNY (yuan), while some snapshots might already be in 亿
  return n > 1e6 ? n / 1e8 : n;
}

function evaluateFundamentals({
  quarterRows = null,
  annualRows = null,
  financialAnalysis = null,
  quote = null,
  companyProfile = null,
  industry = '',
  name = '',
  riskProfile = null
} = {}) {
  const qRows = Array.isArray(quarterRows) && quarterRows.length
    ? quarterRows
    : Array.isArray(financialAnalysis?.quarterRawRows) && financialAnalysis.quarterRawRows.length
      ? financialAnalysis.quarterRawRows
      : [];
  const aRows = Array.isArray(annualRows) && annualRows.length
    ? annualRows
    : Array.isArray(financialAnalysis?.annualRawRows) && financialAnalysis.annualRawRows.length
      ? financialAnalysis.annualRawRows
      : [];

  // Fallback to simplified rows from legacy financialAnalysis if raw rows are unavailable
  const fallbackRow = !qRows.length && !aRows.length && financialAnalysis?.rows?.[0]
    ? {
      REPORT_DATE_NAME: financialAnalysis.rows[0].report || financialAnalysis.latestReport || '',
      EPSJB: financialAnalysis.rows[0].eps,
      EPSJBTZ: financialAnalysis.rows[0].epsGrowth,
      TOTALOPERATEREVETZ: financialAnalysis.rows[0].revenueGrowth,
      PARENTNETPROFITTZ: financialAnalysis.rows[0].profitGrowth,
      KCFJCXSYJLRTZ: financialAnalysis.rows[0].deductProfitGrowth,
      ROEKCJQ: financialAnalysis.rows[0].roe,
      XSMLL: financialAnalysis.rows[0].grossMargin,
      XSJLL: financialAnalysis.rows[0].netMargin,
      MGJYXJJE: financialAnalysis.rows[0].cashPerShare,
      ZCFZL: financialAnalysis.rows[0].debtRatio,
      LD: financialAnalysis.rows[0].currentRatio,
      NCO_NETPROFIT: financialAnalysis.rows[0].ncoNetProfit,
      ORG_TYPE: financialAnalysis.rows[0].orgType
    }
    : null;

  const latest = qRows[0] || aRows[0] || fallbackRow || null;
  const latestAnnual = aRows[0] || (inferReportScale(latest).periodType === 'FY' ? latest : null);
  const priorSamePeriod = findPriorSamePeriodRow(latest, qRows, aRows);

  const finInst = detectFinancialInstitution({
    orgType: latest?.ORG_TYPE || financialAnalysis?.orgType || '',
    industry: industry || companyProfile?.industry || quote?.industry || '',
    name: name || quote?.name || ''
  });
  const isFinancial = finInst.isFinancial;
  const scale = inferReportScale(latest);

  // Extract metrics
  const roeRaw = pickNum(latest, ['ROEKCJQ', 'ROEJQ']);
  const annualizedRoe = roeRaw !== null && scale.annualizeFactor !== null
    ? roeRaw * scale.annualizeFactor : roeRaw;
  const annualRoe = pickNum(latestAnnual, ['ROEKCJQ', 'ROEJQ']);
  const refRoe = annualRoe !== null && scale.periodType !== 'FY' && annualizedRoe !== null
    ? (annualizedRoe * 0.55 + annualRoe * 0.45)
    : (annualizedRoe ?? annualRoe ?? roeRaw);

  const roa = pickNum(latest, ['ZZCJLL', 'ROA']);
  const roic = pickNum(latest, ['ROIC']);
  const grossMargin = pickNum(latest, ['XSMLL']);
  const grossMarginYoY = pickNum(latest, ['XSMLL_TB']);
  const netMargin = pickNum(latest, ['XSJLL']);
  const assetTurnover = pickNum(latest, ['TOAZZL']);
  const equityMultiplier = pickNum(latest, ['QYCS']);

  const revGrowth = pickNum(latest, ['TOTALOPERATEREVETZ']);
  const profitGrowth = pickNum(latest, ['PARENTNETPROFITTZ']);
  const deductGrowth = pickNum(latest, ['KCFJCXSYJLRTZ']);
  const epsGrowth = pickNum(latest, ['EPSJBTZ']);
  const qtrProfitYoY = pickNum(latest, ['DJD_DPNP_YOY']);
  const qtrDeductYoY = pickNum(latest, ['DJD_DEDUCTDPNP_YOY']);
  const qtrProfitQoQ = pickNum(latest, ['DJD_DPNP_QOQ']);
  const parentProfit = pickNum(latest, ['PARENTNETPROFIT']);
  const deductProfit = pickNum(latest, ['KCFJCXSYJLR']);
  const deductRatio = parentProfit !== null && parentProfit > 0 && deductProfit !== null
    ? deductProfit / parentProfit : null;

  const annualEpsList = aRows.slice(0, 3).map(r => pickNum(r, ['EPSJB'])).filter(v => v !== null);
  const eps3yGrowing = annualEpsList.length >= 3 && annualEpsList[0] > annualEpsList[1] && annualEpsList[1] > annualEpsList[2];

  const ocfPs = pickNum(latest, ['MGJYXJJE']);
  const ncoProfit = pickNum(latest, ['NCO_NETPROFIT']);
  const salesCashRatio = pickNum(latest, ['XSJXLYYSR']);
  const ocfRevRatio = pickNum(latest, ['JYXJLYYSR']);
  const annualOcfList = aRows.slice(0, 3).map(r => pickNum(r, ['MGJYXJJE'])).filter(v => v !== null);
  const annualOcfPosCount = annualOcfList.filter(v => v > 0).length;

  const debtRatio = pickNum(latest, ['ZCFZL']);
  const interestDebtRatio = pickNum(latest, ['INTEREST_DEBT_RATIO']);
  const currentRatio = pickNum(latest, ['LD']);
  const quickRatio = pickNum(latest, ['SD']);
  const arDays = pickNum(latest, ['YSZKZZTS']);
  const invDays = pickNum(latest, ['CHZZTS']);
  const bps = pickNum(latest, ['BPS']);
  const retainedPs = pickNum(latest, ['MGWFPLR']);

  const pe = finite(quote?.peRatio);
  const pb = finite(quote?.pbRatio);
  const totalCapYi = normalizeMarketCapYi(quote?.totalMarketCap);
  const floatCapYi = normalizeMarketCapYi(quote?.floatMarketCap);
  const capTier = totalCapYi === null ? '未知'
    : totalCapYi >= 500 ? '大盘'
      : totalCapYi >= 100 ? '中盘'
        : totalCapYi >= 30 ? '小盘'
          : '微盘';
  const growthForPeg = deductGrowth ?? profitGrowth ?? epsGrowth;
  const peg = pe !== null && pe > 0 && growthForPeg !== null && growthForPeg >= 5
    ? round(pe / growthForPeg, 2) : null;
  const pbRoeRatio = pb !== null && pb > 0 && refRoe !== null && refRoe > 0
    ? round(pb / (refRoe / 10), 2) : null;
  const earningsYieldPct = pe !== null && pe > 0 ? round(100 / pe, 2) : null;

  const dupont = classifyDupont({ isFinancial, netMargin, assetTurnover, equityMultiplier });
  const fScore = computePiotroskiFScore(latest, priorSamePeriod, { isFinancial });

  // --- Landmines (排雷) ---
  const hardLandmines = [];
  const softLandmines = [];

  if (bps !== null && bps <= 0) {
    hardLandmines.push('每股净资产为负（资不抵债/退市警示）');
  }
  if (!isFinancial && debtRatio !== null && debtRatio >= 85 && currentRatio !== null && currentRatio < 0.8) {
    hardLandmines.push(`资产负债率${debtRatio.toFixed(1)}%且流动比率仅${currentRatio.toFixed(2)}（短债偿付危机）`);
  }
  if (
    ocfPs !== null && ocfPs < 0 &&
    ((refRoe !== null && refRoe < -10) || (parentProfit !== null && parentProfit < 0 && profitGrowth !== null && profitGrowth < -50))
  ) {
    hardLandmines.push('盈利大幅亏损且经营现金流为负（造血双崩）');
  }
  if (retainedPs !== null && retainedPs < -1 && refRoe !== null && refRoe < 0) {
    hardLandmines.push(`每股未分配利润${retainedPs.toFixed(2)}元且ROE为负（严重累计亏损）`);
  }

  // Soft warnings
  if (parentProfit !== null && parentProfit > 0 && ((ncoProfit !== null && ncoProfit < 0.5) || (ocfPs !== null && ocfPs < 0))) {
    softLandmines.push(`盈利含金量偏低（${ncoProfit !== null ? `净现比${ncoProfit.toFixed(2)}` : `经营现金流${ocfPs.toFixed(2)}元/股`}）`);
  }
  if (parentProfit !== null && parentProfit > 0 && deductProfit !== null && (deductProfit <= 0 || (deductRatio !== null && deductRatio < 0.5))) {
    softLandmines.push(`依赖非经常性损益（扣非占比${deductRatio !== null ? (deductRatio * 100).toFixed(0) + '%' : '为负'}）`);
  }
  if (revGrowth !== null && revGrowth < -15 && (deductGrowth ?? profitGrowth ?? 0) < -25) {
    softLandmines.push(`营收净利双降（营收${revGrowth.toFixed(1)}%/利润${(deductGrowth ?? profitGrowth).toFixed(1)}%）`);
  }
  if (!isFinancial && ((debtRatio !== null && debtRatio >= 70) || (interestDebtRatio !== null && interestDebtRatio >= 45))) {
    softLandmines.push(`杠杆偏高（负债率${debtRatio != null ? debtRatio.toFixed(1) + '%' : '--'}${interestDebtRatio != null ? ` / 有息${interestDebtRatio.toFixed(1)}%` : ''}）`);
  }
  if (!isFinancial && arDays !== null && arDays >= 150 && salesCashRatio !== null && salesCashRatio < 0.80) {
    softLandmines.push(`应收周转偏慢（${arDays.toFixed(0)}天 / 收现比${salesCashRatio.toFixed(2)}）`);
  }
  if (pe !== null && (pe < 0 || pe > 80)) {
    softLandmines.push(pe < 0 ? '动态PE为负（当前处于亏损估值）' : `动态PE偏高（${pe.toFixed(1)}x）`);
  } else if (peg !== null && peg > 2.5) {
    softLandmines.push(`PEG偏贵（${peg.toFixed(2)}）`);
  }
  if (totalCapYi !== null && totalCapYi < 25) {
    softLandmines.push(`微盘股流动性风险（总市值${totalCapYi.toFixed(1)}亿）`);
  }
  if (!isFinancial && grossMarginYoY !== null && grossMarginYoY <= -5) {
    softLandmines.push(`毛利率同比承压（${grossMarginYoY.toFixed(1)}%）`);
  }
  if (riskProfile?.status === 'risk') {
    softLandmines.push(`公告风险（${riskProfile.summary || 'ST/减持/解禁'}）`);
  }

  // --- Five Pillar Scores (0..100, null when unavailable) ---
  // 1. Profitability & Dupont
  let profScore = null;
  if (refRoe !== null || grossMargin !== null || netMargin !== null) {
    let s = 50;
    let pts = 0;
    if (refRoe !== null) {
      pts++;
      s += refRoe >= 20 ? 32 : refRoe >= 15 ? 24 : refRoe >= 10 ? 12 : refRoe >= 5 ? 0 : refRoe >= 0 ? -16 : -32;
    }
    if (roic !== null && !isFinancial) {
      pts++;
      s += roic >= 15 ? 10 : roic >= 8 ? 5 : roic < 3 ? -8 : 0;
    }
    if (!isFinancial && grossMargin !== null) {
      pts++;
      s += grossMargin >= 40 ? 10 : grossMargin >= 25 ? 5 : grossMargin < 12 ? -8 : 0;
    } else if (isFinancial && netMargin !== null) {
      pts++;
      s += netMargin >= 35 ? 10 : netMargin >= 20 ? 5 : netMargin < 10 ? -6 : 0;
    }
    if (dupont.driver === '高杠杆驱动') s -= 10;
    profScore = pts > 0 ? round(clamp(s, 5, 98), 0) : null;
  }

  // 2. Growth & Inflection
  let growthScore = null;
  const primaryGrowth = deductGrowth ?? profitGrowth ?? epsGrowth;
  if (primaryGrowth !== null || revGrowth !== null || qtrDeductYoY !== null || qtrProfitYoY !== null) {
    let s = 50;
    if (primaryGrowth !== null) {
      s += primaryGrowth >= 35 ? 28 : primaryGrowth >= 20 ? 20 : primaryGrowth >= 10 ? 12 : primaryGrowth >= 0 ? 2 : primaryGrowth >= -20 ? -15 : -28;
    }
    if (revGrowth !== null) {
      s += revGrowth >= 20 ? 10 : revGrowth >= 8 ? 5 : revGrowth < -10 ? -10 : 0;
    }
    const qYoy = qtrDeductYoY ?? qtrProfitYoY;
    if (qYoy !== null) {
      s += qYoy >= 25 ? 8 : qYoy >= 10 ? 4 : qYoy < -15 ? -8 : 0;
    }
    if (qtrProfitQoQ !== null && qtrProfitQoQ >= 10) s += 4;
    if (eps3yGrowing) s += 6;
    if (deductRatio !== null && deductRatio < 0.5) s -= 8;
    growthScore = round(clamp(s, 5, 98), 0);
  }

  // 3. Cashflow Quality
  let cashScore = null;
  if (ocfPs !== null || ncoProfit !== null || salesCashRatio !== null || annualOcfList.length >= 2) {
    let s = 50;
    if (ncoProfit !== null) {
      s += ncoProfit >= 1.1 ? 26 : ncoProfit >= 0.8 ? 16 : ncoProfit >= 0.5 ? 2 : ncoProfit >= 0 ? -14 : -28;
    } else if (ocfPs !== null) {
      s += ocfPs > 0 ? 12 : -20;
    }
    if (salesCashRatio !== null && !isFinancial) {
      s += salesCashRatio >= 1.0 ? 12 : salesCashRatio >= 0.85 ? 5 : -10;
    }
    if (annualOcfList.length >= 2) {
      s += annualOcfPosCount === annualOcfList.length ? 10 : annualOcfPosCount === 0 ? -14 : 0;
    }
    cashScore = round(clamp(s, 5, 98), 0);
  }

  // 4. Balance Sheet Safety & Landmine
  let safetyScore = null;
  if (debtRatio !== null || currentRatio !== null || bps !== null || isFinancial) {
    let s = isFinancial ? 72 : 60;
    if (!isFinancial) {
      if (debtRatio !== null) {
        s += debtRatio <= 35 ? 18 : debtRatio <= 55 ? 8 : debtRatio <= 70 ? -6 : -22;
      }
      if (currentRatio !== null) {
        s += currentRatio >= 2.0 ? 12 : currentRatio >= 1.3 ? 5 : currentRatio < 1.0 ? -14 : 0;
      }
      if (interestDebtRatio !== null) {
        s += interestDebtRatio <= 15 ? 6 : interestDebtRatio >= 45 ? -10 : 0;
      }
      if (arDays !== null && arDays >= 150) s -= 8;
    } else {
      // Financial institutions: assess equity buffer via ROE & profit stability instead of debt ratio
      if (refRoe !== null && refRoe >= 10) s += 10;
      if (profitGrowth !== null && profitGrowth < -15) s -= 16;
    }
    if (bps !== null && bps <= 0) s = 5;
    s -= Math.min(45, hardLandmines.length * 35);
    s -= Math.min(18, softLandmines.length * 3);
    safetyScore = round(clamp(s, 5, 98), 0);
  }

  // 5. Valuation Margin of Safety
  let valScore = null;
  if (pe !== null || pb !== null || peg !== null || pbRoeRatio !== null) {
    let s = 50;
    if (pe !== null) {
      if (pe < 0) s -= 28;
      else if (isFinancial) {
        s += pe <= 8 ? 26 : pe <= 14 ? 14 : pe <= 25 ? 2 : -15;
      } else {
        s += pe <= 15 ? 26 : pe <= 25 ? 16 : pe <= 40 ? 4 : pe <= 65 ? -8 : -22;
      }
    }
    if (pb !== null) {
      if (pb <= 0) s -= 28;
      else if (isFinancial) {
        s += pb <= 0.85 ? 18 : pb <= 1.3 ? 8 : -10;
      } else {
        s += pb <= 2.0 ? 12 : pb <= 4.0 ? 4 : pb >= 8.0 ? -12 : 0;
      }
    }
    if (peg !== null) {
      s += peg <= 1.0 ? 12 : peg <= 1.5 ? 5 : peg >= 2.5 ? -10 : 0;
    } else if (pbRoeRatio !== null) {
      s += pbRoeRatio <= 1.0 ? 10 : pbRoeRatio <= 1.6 ? 4 : pbRoeRatio >= 2.8 ? -8 : 0;
    }
    valScore = round(clamp(s, 5, 98), 0);
  }

  const pillars = {
    profitability: {
      key: 'profitability',
      label: '盈利与杜邦',
      score: profScore,
      status: profScore === null ? '待核验' : profScore >= 70 ? '优质' : profScore >= 50 ? '稳健' : '偏弱',
      metrics: `ROE ${refRoe != null ? refRoe.toFixed(1) + '%' : '--'}${scale.annualizeFactor && scale.annualizeFactor !== 1 && roeRaw != null ? `(期${roeRaw.toFixed(1)}%年化)` : ''} · ${isFinancial ? `净利 ${netMargin != null ? netMargin.toFixed(1) + '%' : '--'}` : `毛利 ${grossMargin != null ? grossMargin.toFixed(1) + '%' : '--'}`}`,
      knowledge: dupont.detail
    },
    growth: {
      key: 'growth',
      label: '成长与拐点',
      score: growthScore,
      status: growthScore === null ? '待核验' : growthScore >= 70 ? '高景气' : growthScore >= 50 ? '平稳' : '承压',
      metrics: `扣非/净利 ${(deductGrowth ?? profitGrowth) != null ? (deductGrowth ?? profitGrowth).toFixed(1) + '%' : '--'} · 营收 ${revGrowth != null ? revGrowth.toFixed(1) + '%' : '--'}`,
      knowledge: `单季同比 ${(qtrDeductYoY ?? qtrProfitYoY) != null ? (qtrDeductYoY ?? qtrProfitYoY).toFixed(1) + '%' : '--'} · 扣非占比 ${deductRatio != null ? (deductRatio * 100).toFixed(0) + '%' : '--'}`
    },
    cashflow: {
      key: 'cashflow',
      label: '现金流含金',
      score: cashScore,
      status: cashScore === null ? '待核验' : cashScore >= 70 ? '扎实' : cashScore >= 50 ? '正常' : '偏虚',
      metrics: `净现比 ${ncoProfit != null ? ncoProfit.toFixed(2) : '--'} · OCF/股 ${ocfPs != null ? ocfPs.toFixed(2) : '--'}`,
      knowledge: isFinancial ? '金融业现金流波动大，重看长期分红与ROE' : `收现比 ${salesCashRatio != null ? salesCashRatio.toFixed(2) : '--'} · 近${annualOcfList.length}年为正${annualOcfPosCount}年`
    },
    safety: {
      key: 'safety',
      label: '负债与排雷',
      score: safetyScore,
      status: hardLandmines.length ? '硬排雷' : safetyScore === null ? '待核验' : safetyScore >= 70 ? '安全' : safetyScore >= 50 ? '一般' : '警惕',
      metrics: isFinancial ? `${finInst.kind}口径豁免负债率(${debtRatio != null ? debtRatio.toFixed(1) + '%' : '--'})` : `负债率 ${debtRatio != null ? debtRatio.toFixed(1) + '%' : '--'} · 流动比 ${currentRatio != null ? currentRatio.toFixed(2) : '--'}`,
      knowledge: hardLandmines.length ? hardLandmines[0] : (softLandmines.length ? `提示${softLandmines.length}项软预警` : '未触发财务排雷条件')
    },
    valuation: {
      key: 'valuation',
      label: '估值安全边际',
      score: valScore,
      status: valScore === null ? '待核验' : valScore >= 70 ? '低估/合理' : valScore >= 50 ? '中性' : '偏贵',
      metrics: `PE ${pe != null ? pe.toFixed(1) : '--'} · PB ${pb != null ? pb.toFixed(2) : '--'}`,
      knowledge: `${peg != null ? `PEG ${peg.toFixed(2)}` : (pbRoeRatio != null ? `PB/ROE ${pbRoeRatio.toFixed(2)}` : 'PEG待核验')} · ${capTier}${totalCapYi != null ? `(${totalCapYi.toFixed(0)}亿)` : ''}`
    }
  };

  const pillarList = Object.values(pillars);
  const availablePillars = pillarList.filter(p => p.score !== null).length;
  const available = availablePillars >= 2 || hardLandmines.length > 0;

  let overallScore = availablePillars >= 2
    ? weightedMean([
      { score: profScore, weight: PILLAR_WEIGHTS.overall.profitability },
      { score: growthScore, weight: PILLAR_WEIGHTS.overall.growth },
      { score: cashScore, weight: PILLAR_WEIGHTS.overall.cashflow },
      { score: safetyScore, weight: PILLAR_WEIGHTS.overall.safety },
      { score: valScore, weight: PILLAR_WEIGHTS.overall.valuation }
    ])
    : null;
  if (overallScore !== null && hardLandmines.length > 0) {
    overallScore = Math.min(overallScore, 32);
  } else if (overallScore === null && hardLandmines.length > 0) {
    overallScore = 20;
  }
  const finalScore = overallScore !== null ? round(clamp(overallScore, 5, 98), 0) : null;
  const gradeInfo = gradeFromScore(finalScore, hardLandmines.length > 0);

  // Horizon-specific suitability & score adjustment
  function buildHorizonFit(hk) {
    const w = PILLAR_WEIGHTS[hk];
    let hs = availablePillars >= 2
      ? weightedMean([
        { score: profScore, weight: w.profitability },
        { score: growthScore, weight: w.growth },
        { score: cashScore, weight: w.cashflow },
        { score: safetyScore, weight: w.safety },
        { score: valScore, weight: w.valuation }
      ])
      : null;
    if (hs !== null && hk === 'long' && fScore.normalized100 !== null) {
      hs = round(hs * 0.8 + fScore.normalized100 * 0.2, 0);
    }
    if (hs !== null && hardLandmines.length > 0) hs = Math.min(hs, 28);
    if (hs === null && hardLandmines.length > 0) hs = 20;
    const score = hs !== null ? round(clamp(hs, 5, 98), 0) : null;

    let scoreDelta = 0;
    let exposureMultiplier = 1.0;
    let verdict = '待核验';
    let reason = '财报数据待补全';

    if (hardLandmines.length > 0) {
      exposureMultiplier = 0;
      scoreDelta = hk === 'short' ? -5 : hk === 'mid' ? -10 : -14;
      verdict = '排雷拦截';
      reason = hardLandmines[0];
    } else if (score !== null) {
      if (hk === 'short') {
        scoreDelta = score >= 75 ? 3 : score >= 60 ? 1 : score >= 45 ? 0 : -4;
        verdict = score >= 60 ? '排雷通过' : score >= 45 ? '轻度留意' : '偏弱谨慎';
        reason = score >= 60 ? '无硬雷，可按量价信号执行短线纪律' : '基本面偏弱，短线快进快出严守止损';
      } else if (hk === 'mid') {
        scoreDelta = score >= 78 ? 6 : score >= 65 ? 3 : score >= 52 ? 0 : score >= 42 ? -5 : -10;
        if (score < 48) exposureMultiplier = 0.8;
        verdict = score >= 68 ? '景气适配' : score >= 52 ? '中性适配' : '谨慎降权';
        reason = score >= 68 ? '成长拐点与盈利质量匹配波段持有' : score >= 52 ? '基本盘合格，需技术面确认' : '盈利/成长动能偏弱，建议缩仓或换股';
      } else {
        scoreDelta = score >= 80 ? 10 : score >= 68 ? 5 : score >= 55 ? 0 : score >= 45 ? -7 : -14;
        if (score < 50) exposureMultiplier = 0.75;
        verdict = score >= 72 ? '长线优选' : score >= 55 ? '中性可观' : '不宜长拿';
        reason = score >= 72 ? '高ROE/现金流与估值具备长期安全边际' : score >= 55 ? '基本面达标但安全边际一般' : 'ROE、造血或估值欠佳，不宜长期配置';
      }
    }
    return { horizon: hk, score, verdict, scoreDelta, exposureMultiplier, reason };
  }

  const horizonFit = {
    short: buildHorizonFit('short'),
    mid: buildHorizonFit('mid'),
    long: buildHorizonFit('long')
  };

  const summaryParts = available ? [
    `基本盘 ${gradeInfo.label}${finalScore != null ? `(${finalScore}分)` : ''}`,
    fScore.available >= 3 ? `F-Score ${fScore.score}/${fScore.available}` : '',
    refRoe != null ? `ROE ${refRoe.toFixed(1)}%` : '',
    pe != null ? `PE ${pe.toFixed(1)}` : '',
    hardLandmines.length ? `硬排雷${hardLandmines.length}项` : (softLandmines.length ? `预警${softLandmines.length}项` : '无硬雷')
  ].filter(Boolean) : ['基本盘待核验'];

  return {
    version: FUNDAMENTAL_VERSION,
    available,
    isFinancial,
    institutionKind: finInst.kind,
    latestReport: scale.label || financialAnalysis?.latestReport || '',
    periodType: scale.periodType,
    annualizedFactor: scale.annualizeFactor,
    source: financialAnalysis?.source || (latest ? '东方财富F10主要指标' : ''),
    score: finalScore,
    grade: gradeInfo.label,
    gradeCode: gradeInfo.code,
    gradeTone: gradeInfo.tone,
    availablePillars,
    totalPillars: 5,
    metrics: {
      roeRaw: round(roeRaw, 2),
      annualizedRoe: round(annualizedRoe, 2),
      annualRoe: round(annualRoe, 2),
      refRoe: round(refRoe, 2),
      roa: round(roa, 2),
      roic: round(roic, 2),
      grossMargin: round(grossMargin, 2),
      grossMarginYoY: round(grossMarginYoY, 2),
      netMargin: round(netMargin, 2),
      assetTurnover: round(assetTurnover, 3),
      equityMultiplier: round(equityMultiplier, 2),
      revGrowth: round(revGrowth, 2),
      profitGrowth: round(profitGrowth, 2),
      deductGrowth: round(deductGrowth, 2),
      epsGrowth: round(epsGrowth, 2),
      qtrProfitYoY: round(qtrProfitYoY, 2),
      qtrDeductYoY: round(qtrDeductYoY, 2),
      qtrProfitQoQ: round(qtrProfitQoQ, 2),
      deductRatio: deductRatio !== null ? round(deductRatio * 100, 1) : null,
      ocfPs: round(ocfPs, 2),
      ncoProfit: round(ncoProfit, 2),
      salesCashRatio: round(salesCashRatio, 2),
      ocfRevRatio: round(ocfRevRatio, 2),
      debtRatio: round(debtRatio, 2),
      interestDebtRatio: round(interestDebtRatio, 2),
      currentRatio: round(currentRatio, 2),
      quickRatio: round(quickRatio, 2),
      arDays: round(arDays, 1),
      invDays: round(invDays, 1),
      bps: round(bps, 2),
      retainedPs: round(retainedPs, 2),
      pe: round(pe, 1),
      pb: round(pb, 2),
      peg,
      pbRoeRatio,
      earningsYieldPct,
      totalCapYi: round(totalCapYi, 1),
      floatCapYi: round(floatCapYi, 1),
      capTier,
      eps3yGrowing,
      annualOcfPosCount,
      annualOcfYears: annualOcfList.length
    },
    dupont,
    fScore,
    pillars,
    landmines: {
      hard: hardLandmines,
      soft: softLandmines,
      hasHard: hardLandmines.length > 0
    },
    horizonFit,
    summary: summaryParts.join(' · ')
  };
}

module.exports = {
  FUNDAMENTAL_VERSION,
  FUNDAMENTAL_KNOWLEDGE_CARDS,
  PILLAR_WEIGHTS,
  detectFinancialInstitution,
  inferReportScale,
  findPriorSamePeriodRow,
  computePiotroskiFScore,
  evaluateFundamentals
};
