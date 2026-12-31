const test = require('node:test');
const assert = require('node:assert/strict');
const {dueSessions} = require('../lib/cycle-update');

test('China close cutoff, weekend and missed sessions',()=>{
  const last='2026-12-18';
  assert.deepEqual(dueSessions(last,'2026-12-21T07:29:59Z'),[]);
  assert.deepEqual(dueSessions(last,'2026-12-21T07:30:00Z'),['2026-12-21']);
  assert.deepEqual(dueSessions(last,'2026-12-24T07:31:00Z'),
    ['2026-12-21','2026-12-22','2026-12-23','2026-12-24']);
  assert.deepEqual(dueSessions('2026-12-24','2026-12-24T08:00:00Z'),[]);
  assert.deepEqual(dueSessions('2026-12-31','2027-01-04T07:31:00Z'),['2027-01-04']);
});
