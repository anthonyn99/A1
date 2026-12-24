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
  assert.equal(result.next[0].igc.at, undefined, 'the newest saves alone never say "synced"');
  const same = igMorningMerge(result.next, seen, 101);
  assert.equal(same.next[0], result.next[0], 'nothing new in the newest saves: the same item');

  // 2026-12-24 (Tony: "synced 1h ago", then Refresh found one more): each collection is read to its end.
  const { igCollPages, contentCollections } = await import('../workers/personal-ai/worker.js');
  const asked = [], raw = (code) => ({ media: { code, media_type: 2, image_versions2: { candidates: [] }, video_versions: [{ url: 'https://scontent.cdninstagram.com/' + code + '.mp4' }] } });
  const lists = { 179123456789: [['DDDDD', 'AAAAA'], ['OLD01']], 179987654321: [['CCCCC']] };
  const api = async (p) => { asked.push(p); const m = p.match(/collection\/(\d+)\/posts\/(?:\?max_id=(\d+))?/), pg = lists[m[1]], n = +(m[2] || 0);
    return { j: { items: pg[n].map(raw), more_available: n + 1 < pg.length, ...(n + 1 < pg.length ? { next_max_id: String(n + 1) } : {}) } }; };
  const read = await contentCollections(['179123456789', '179987654321'], {}, api);
  assert.deepEqual([asked.length, [...read.whole], read.left, read.shell], [3, ['179123456789', '179987654321'], [], false]);
  const whole = igMorningMerge(list, read.seen, 200, read.whole);
  assert.deepEqual(whole.next[0].posts.map((x) => x.c), ['DDDDD', 'OLD01', 'AAAAA'], 'an old save moved in counts; what left the collection leaves');
  assert.deepEqual([whole.next[0].igc.at, whole.next[0].igc.full, whole.next[1].igc.at], [200, 200, 200], 'synced = read to the end');
  assert.deepEqual(whole.next[1].posts.map((x) => x.c), ['CCCCC']);
  const partial = igMorningMerge([list[0], { ...list[1], posts: [post('AAAAA')] }], read.seen.filter((x) => x.ids[0] === '179123456789'), 200, new Set(['179123456789']));
  assert.deepEqual(partial.next[1].posts.map((x) => x.c), ['AAAAA'], 'one collection\'s list never empties another');
  assert.equal(partial.next[1].igc.at, undefined);
  const html = { why: 'expired', said: { st: 200, ct: 'text/html' } }, js = (why) => ({ why, said: { st: 400, ct: 'application/json' } });
  assert.deepEqual(await igCollPages('1', {}, '', 5, async () => html), { shell: true }, 'the app shell → the saved feed');
  assert.deepEqual(await igCollPages('1', {}, '', 5, async () => js('checkpoint')), { why: 'checkpoint' });
  assert.deepEqual(await igCollPages('1', {}, '', 5, async () => ({ why: 'unreachable' })), { why: 'unreachable' });
  let n = 0;
  const cutShort = await igCollPages('1', {}, '', 5, async () => (n++ ? js('busy') : { j: { items: [raw('AAAAA')], more_available: true, next_max_id: '9' } }));
  assert.deepEqual([cutShort.whole, cutShort.next, cutShort.posts.length], [false, '9', 1], 'a page that fails is not the end');
  assert.equal((await igCollPages('1', {}, '', 5, async () => ({ j: { items: [], more_available: true } }))).whole, false, 'more, with no cursor, is not the end');

  // The 6 AM hour: one part a firing, a miss is tried again, a refusal is final for the day, then a KV read only.
  const { runTradeHubContentCron, ytMorningMerge } = await import('../workers/personal-ai/worker.js');
  const kv = new Map(); let puts = 0;
  const env = { FIREBASE_PROJECT_ID: 'p', FIREBASE_CLIENT_EMAIL: 'e', FIREBASE_PRIVATE_KEY: 'k', TOKEN_CACHE: { get: async (k) => (kv.has(k) ? JSON.parse(kv.get(k)) : null), put: async (k, v) => { puts++; kv.set(k, v); } } };
  const at = Date.parse('2026-12-15T13:00:00Z'), ran = [];
  const answers = { ig: [new Error('unreachable'), '2 new'], yt: ['0 playlists changed'] };
  const run = async (_e, part) => { ran.push(part); const a = answers[part].shift(); if (a instanceof Error) throw a; return a; };
  assert.equal(await runTradeHubContentCron(env, at - 3600000, { run }), null, '5 AM Mountain does nothing');
  for (let i = 0; i < 6; i++) await runTradeHubContentCron(env, at + i * 600000, { run });
  assert.deepEqual(ran, ['ig', 'ig', 'yt']); assert.equal(puts, 3);
  const refused = async (_e, part) => { ran.push(part); if (part === 'ig') { const e = new Error('expired'); e.why = 'expired'; throw e; } return 'ok'; };
  ran.length = 0;
  for (let i = 0; i < 4; i++) await runTradeHubContentCron(env, at + 86400000 + i * 600000, { run: refused });
  assert.deepEqual(ran, ['ig', 'yt'], 'a refusal is not asked again that day');
  const v = (id) => ({ id: id.padEnd(11, '0'), title: id });
  const pl = { url: 'https://www.youtube.com/playlist?list=PLx', expanded: true, order: [v('b').id, v('a').id], videos: [v('b'), v('a')] };
  assert.deepEqual(ytMorningMerge(pl, { videos: [v('a'), v('n'), v('b')] }).videos.map((x) => x.title), ['n', 'b', 'a'], 'new on top, his order kept');
  assert.equal(ytMorningMerge(pl, { videos: [v('a'), v('b')] }), pl, 'unchanged: the same item');
  assert.deepEqual(ytMorningMerge(pl, { partial: true, more: true, videos: [v('n'), v('a')] }).videos.map((x) => x.title), ['n', 'b', 'a'], 'a list cut short takes nothing out');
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
  // 2026-12-16 (Tony: "wire my Trading Collection to Watch For Me as well"): a list of words matches any of them, once each.
  const both = contentPending(content, ['trading', 'strat'], ['AAAAA']);
  assert.deepEqual(both.cols.map((c) => c.title), ['Trading', 'Trading Strats', 'More strategies']);
  assert.deepEqual(both.pending.map((p) => p.c), ['BBBBB', 'SSSS1', 'SSSS2', 'SSSS3', 'SSSS4']);
  assert.equal(contentPending(content, ['.*', '('], []).cols.length, 2, 'a hostile list falls back to the default');
  const { igPostOf } = await import('../workers/personal-ai/worker.js');
  const kid = { image_versions2: { candidates: [{ width: 1080, url: 'https://scontent.cdninstagram.com/x.jpg' }] } };
  const big = { code: 'CAROUSEL1', media_type: 8, carousel_media: Array(14).fill(kid) };
  assert.deepEqual([igPostOf(big).m.length, igPostOf(big, 20).m.length], [10, 14], 'the study reads every slide; the stored post keeps 10');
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
