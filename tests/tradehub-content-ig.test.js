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

  // /ig/content/new: only the strategy collection(s), studied posts skipped, a post in two of them once, newest first.
  const { contentPending, default: worker } = await import('../workers/personal-ai/worker.js');
  const content = [
    { title: 'Trading', igc: { cid: '179123456789' }, posts: [post('AAAAA'), post('BBBBB')] },
    { title: 'Trading Strats', igc: { cid: '179555555555', at: 7 }, posts: [post('SSSS1'), post('SSSS2'), post('SSSS3'), { c: 'bad!' }] },
    { title: 'More strategies', igc: { cid: '179666666666' }, posts: [post('SSSS2'), post('SSSS4')] },
    { title: 'Strat link, no collection', url: 'https://youtube.com/x' },
  ];
  const got = contentPending(content, undefined, ['SSSS1']);
  assert.deepEqual(got.cols.map((c) => [c.title, c.posts]), [['Trading Strats', 3], ['More strategies', 2]]);
  assert.deepEqual(got.pending.map((p) => p.c), ['SSSS2', 'SSSS3', 'SSSS4']);
  assert.equal(got.pending[0].cid, '179555555555');
  assert.deepEqual(contentPending(content, 'Trading Strats', []).pending.map((p) => p.c), ['SSSS1', 'SSSS2', 'SSSS3']);
  assert.deepEqual(contentPending(content, '.*(', []).cols.length, 2, 'a hostile match is reduced to plain words');
  // The Guardian pass first (no pass: 401), then the content key (403).
  const crypto = await import('node:crypto');
  const pb = Buffer.from(JSON.stringify({ o: 'tony', v: 'pc', iat: 1, exp: 4e9, k: 'pc' })).toString('base64url');
  const pcPass = 'a1p.' + pb + '.' + crypto.createHmac('sha256', 'test-pass').update('a1p.' + pb).digest('base64url');
  const call = (auth, pass) => worker.fetch(new Request('https://w/ig/content/new', { method: 'POST', headers: { ...(auth ? { authorization: auth } : {}), ...(pass ? { 'X-A1-Pass': pass } : {}) }, body: '{"skip":[]}' }), { CONTENT_KEY_HASH: 'x', TONY_ORCA_KEY: 'orca_sk_tonys-real-key', PASS_SECRET: 'test-pass' }, {});
  assert.equal((await call('Bearer orca_sk_tonys-real-key')).status, 401, 'no pass: refused before anything else');
  assert.equal((await call(null, pcPass)).status, 403);
  assert.equal((await call('Bearer orca_sk_not-the-right-key', pcPass)).status, 403);
  // 2026-12-05 evening: YouTube playlists and videos in Content whose title names strategies feed the study too.
  const { contentYouTube } = await import('../workers/personal-ai/worker.js');
  assert.deepEqual(contentYouTube([
    { title: 'Trading Strats YT', url: 'https://www.youtube.com/playlist?list=PLZ6rxvRnkTAQ' },
    { title: 'Strats one video', url: 'https://youtu.be/e-QmGJU1XYc' },
    { title: 'Strat short', url: 'https://www.youtube.com/shorts/AAAAAAAAAAA' },
    { title: 'Cooking', url: 'https://www.youtube.com/playlist?list=PLcookingcooking' },
    { title: 'Strats elsewhere', url: 'https://vimeo.com/123' },
    { title: 'Strats bad', url: 'not a url' },
  ]), [
    { title: 'Trading Strats YT', list: 'PLZ6rxvRnkTAQ', video: null },
    { title: 'Strats one video', list: null, video: 'e-QmGJU1XYc' },
    { title: 'Strat short', list: null, video: 'AAAAAAAAAAA' },
  ]);
  console.log('Content study feed: strategy collections only, studied skipped, repeats once, key required, YouTube playlists: passed.');
})().catch((e) => { console.error(e); process.exitCode = 1; });
