const {clock} = require('./trade-time');
const VERSION = 'market-diffusion-20261124-v1';
const FIRST_DATE = '2026-11-25';

function evaluateMarketDiffusionShadow(item, {tradeDate, cutoffAt, breadth, sectors, observedAt} = {}) {
  const decision = (status, reason) => ({id:'R1',version:VERSION,status,reasons:[reason],shadowOnly:true});
  if (tradeDate < FIRST_DATE || !Number.isFinite(Date.parse(cutoffAt))
    || !Number.isFinite(Date.parse(observedAt)) || Date.parse(observedAt) > Date.parse(cutoffAt)
    || clock(cutoffAt).date !== tradeDate || clock(observedAt).date !== tradeDate)
    return decision('unknown','prospective-market-snapshot-missing');
  if (!Number.isFinite(breadth?.up) || !Number.isFinite(breadth?.down) || !Array.isArray(sectors))
    return decision('unknown','market-breadth-or-sector-missing');
  const industries = sectors.filter(row => row.boardType === 'industry');
  const valid = industries.filter(row => row.capitalTradeDate === tradeDate
    && row.capitalEstimated === false && row.capitalStale === false
    && Number.isFinite(row.mainNetInflow) && Number.isFinite(Date.parse(row.capitalObservedAt))
    && clock(row.capitalObservedAt).date === tradeDate
    && Date.parse(row.capitalObservedAt) <= Date.parse(cutoffAt));
  if (industries.length < 100 || valid.length / industries.length < .6)
    return decision('unknown','sector-capital-coverage-insufficient');
  const narrow = breadth.down > breadth.up && valid.filter(row => row.mainNetInflow > 0).length * 3 < valid.length;
  if (!narrow) return decision('pass','market-not-narrow');
  if (item.track !== 'B') return decision('pass','A-route-unchanged');
  return item.momentumDecision?.firstPullback === true && item.momentumDecision?.noChase === false
    ? decision('pass','B-confirmed-first-pullback')
    : decision('fail','B-observe-first-acceleration');
}

const FLOW_VERSION = 'sector-dispersion-20261221-v1';
const FLOW_START = '2026-12-22';
function evaluateFlowShadow(sector, tradeDate, cutoffAt) {
  const decision = (status, reason) => ({id:'R2',version:FLOW_VERSION,tradeDate,cutoffAt,status,reasons:[reason],shadowOnly:true});
  const members = sector?.memberCapital;
  const timely = at => clock(at).date === tradeDate && Date.parse(at) <= Date.parse(cutoffAt);
  if (tradeDate < FLOW_START || clock(cutoffAt).date !== tradeDate || !timely(sector?.capitalObservedAt)
    || sector.capitalTradeDate !== tradeDate || sector.capitalEstimated !== false || sector.capitalStale !== false
    || sector.capitalIndependent === false || !Number.isFinite(sector.mainNetInflow)
    || !members?.available || members.tradeDate !== tradeDate || !timely(members.observedAt)
    || !(members.coverage >= .6) || !(members.topPositiveInflow > 0) || !Number.isFinite(members.topPositiveInflow)
    || sector.rotationIntraday?.available !== true || typeof sector.rotationIntraday.retreating !== 'boolean')
    return decision('unknown','sector-flow-evidence-missing');
  return sector.mainNetInflow > members.topPositiveInflow && !sector.rotationIntraday.retreating
    ? decision('pass','sector-flow-dispersed') : decision('fail','sector-flow-not-dispersed');
}

module.exports = {evaluateMarketDiffusionShadow, VERSION, evaluateFlowShadow, FLOW_VERSION, FLOW_START};
