const test = require('node:test');
const assert = require('node:assert/strict');
const {detectBreakoutContext} = require('../lib/strategy-platform');
const reference = require('./helpers/breakout-reference.cjs');

test('breakout screening equals frozen algorithm across seeded histories and missing values', () => {
  let seed = 821;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  for (let run = 0; run < 400; run++) {
    const rows = Array.from({length:run % 121}, (_, index) => ({date:String(index),
      close:run % 3 ? 10 + random() : [null, '', undefined, '10', Infinity, 11][Math.floor(random() * 6)],
      volume:[null, 100, 150, 400, 401, '200'][Math.floor(random() * 6)]}));
    if (rows.length > 30) rows[rows.length - 10] = {date:'breakout', close:15, volume:400};
    const before = structuredClone(rows);
    assert.deepEqual(detectBreakoutContext(rows), reference(rows), `case ${run}`);
    assert.deepEqual(rows, before);
  }
});

test('breakout lookback does not copy the entire history for each pullback bar', () => {
  const rows = Array.from({length:10000}, (_, index) => ({date:String(index), close:10, volume:100}));
  rows[9990] = {date:'9990', close:11, volume:150};
  const original = Array.prototype.slice;
  let copied = 0;
  Array.prototype.slice = function (...args) {
    const result = original.apply(this, args);
    copied += result.length;
    return result;
  };
  let actual;
  try { actual = detectBreakoutContext(rows); }
  finally { Array.prototype.slice = original; }
  assert.deepEqual(actual, reference(rows));
  assert.ok(copied < 1000, `copied ${copied} array entries`);
});
