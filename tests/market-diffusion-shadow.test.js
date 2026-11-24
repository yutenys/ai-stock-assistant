const test = require('node:test');
const assert = require('node:assert/strict');
const {evaluateMarketDiffusionShadow} = require('../lib/market-diffusion-shadow');

test('narrow market observes B acceleration but preserves A and first pullback', () => {
  const at = '2026-11-25T07:00:00.000Z';
  const context = {tradeDate:'2026-11-25',cutoffAt:at,observedAt:at,
    breadth:{up:1000,down:4000},sectors:Array.from({length:120},(_,i)=>({
      boardType:'industry',capitalTradeDate:'2026-11-25',capitalObservedAt:at,
      capitalEstimated:false,capitalStale:false,mainNetInflow:i < 25 ? 1 : -1}))};
  const check = item => evaluateMarketDiffusionShadow(item,context).status;
  assert.equal(check({track:'B'}),'fail');
  assert.equal(check({track:'A'}),'pass');
  assert.equal(check({track:'B',momentumDecision:{firstPullback:true,noChase:false}}),'pass');
  assert.equal(evaluateMarketDiffusionShadow({track:'B'},{...context,tradeDate:'2026-11-24'}).status,'unknown');
  assert.equal(evaluateMarketDiffusionShadow({track:'B'},{...context,sectors:context.sectors.slice(0,99)}).status,'unknown');
  assert.equal(evaluateMarketDiffusionShadow({track:'B'},{...context,sectors:context.sectors.map((row,i)=>
    i < 50 ? {...row,capitalStale:true} : row)}).status,'unknown');
  assert.equal(evaluateMarketDiffusionShadow({track:'B'},{...context,observedAt:'2026-11-24T07:00:00.000Z'}).status,'unknown');
  assert.equal(evaluateMarketDiffusionShadow({track:'B'},{...context,observedAt:'2026-11-25T08:00:00.000Z'}).status,'unknown');
});
