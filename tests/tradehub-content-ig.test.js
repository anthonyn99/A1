'use strict';
const assert = require('node:assert/strict');

(async () => {
  const { igMorningMerge, igMorningDue } = await import('../workers/personal-ai/worker.js');
  assert.equal(igMorningDue(Date.parse('2026-01-15T13:00:00Z')), true);
  assert.equal(igMorningDue(Date.parse('2026-01-15T12:00:00Z')), false);
  assert.equal(igMorningDue(Date.parse('2026-07-15T12:00:00Z')), true);
  assert.equal(igMorningDue(Date.parse('2026-07-15T13:00:00Z')), false);
  const post = (c) => ({ c, k: 'r', m: [{ t: 'v', u: 'https://example.test/' + c }] });
  const list = [
    { id: 'playbook', title: 'Trading', igc: { cid: '179123456789', full: 42 }, posts: [post('AAAAA'), post('BBBBB')] },
    { id: 'other', title: 'Other', igc: { cid: '179987654321', full: 42 }, posts: [post('CCCCC')] },
  ];
  const seen = [
    { q: post('DDDDD'), ids: ['179123456789'] },
    { q: post('AAAAA'), ids: ['179123456789'] },
    { q: post('BBBBB'), ids: ['179987654321'] },
  ];
  const result = igMorningMerge(list, seen, 100);
  assert.equal(result.changed, true);
  assert.deepEqual(result.next[0].posts.map((x) => x.c), ['DDDDD', 'AAAAA']);
  assert.deepEqual(result.next[1].posts.map((x) => x.c), ['BBBBB', 'CCCCC']);
  assert.equal(result.next[0].igc.full, 42);
  assert.deepEqual(list[0].posts.map((x) => x.c), ['AAAAA', 'BBBBB']);
  assert.equal(igMorningMerge(result.next, seen, 101).changed, false);
  console.log('Playbook 6 AM Instagram merge: added, moved, unchanged and source isolation passed.');
})().catch((e) => { console.error(e); process.exitCode = 1; });
