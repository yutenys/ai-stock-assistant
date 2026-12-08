const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {performance} = require('node:perf_hooks');
const {detectBreakoutContext} = require('../lib/strategy-platform');
const reference = require('../tests/helpers/breakout-reference.cjs');

const root = path.resolve(__dirname, '..', 'data', 'market-history');
const rounds = 7;
const oldMs = Array(rounds).fill(0), newMs = Array(rounds).fill(0);
let files = 0, bars = 0, ioMs = 0, confirmed = 0;
function time(fn, rows) {
  const start = performance.now();
  for (let repeat = 0; repeat < 10; repeat++) fn(rows);
  return (performance.now() - start) / 10;
}
for (const entry of fs.readdirSync(root, {recursive:true, withFileTypes:true})) {
  if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
  const start = performance.now();
  const data = JSON.parse(fs.readFileSync(path.join(entry.parentPath || entry.path, entry.name), 'utf8'));
  ioMs += performance.now() - start;
  if (!Array.isArray(data.bars)) throw new Error(`Missing bars: ${entry.name}`);
  const expected = reference(data.bars), actual = detectBreakoutContext(data.bars);
  assert.deepEqual(actual, expected, entry.name);
  confirmed += Number(actual.confirmed);
  files++; bars += data.bars.length;
  for (let round = 0; round < rounds; round++) {
    // Alternate ordering to avoid consistently giving either implementation warm CPU/cache.
    if (round % 2) {
      newMs[round] += time(detectBreakoutContext, data.bars);
      oldMs[round] += time(reference, data.bars);
    } else {
      oldMs[round] += time(reference, data.bars);
      newMs[round] += time(detectBreakoutContext, data.bars);
    }
  }
}
if (!files) throw new Error('No local histories; no benchmark result');
const median = values => [...values].sort((a,b)=>a-b)[Math.floor(values.length / 2)];
const baselineMs = median(oldMs), optimizedMs = median(newMs);
console.log(JSON.stringify({scope:'breakout-context-only', files, bars, confirmed,
  equality:'all local histories matched', rounds, baselineMs, optimizedMs,
  speedup:baselineMs / optimizedMs, readParseMs:ioMs,
  endToEnd100xVerified:false}, null, 2));
