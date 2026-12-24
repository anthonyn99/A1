// personal-ai GET /ig/media: reading Instagram's embed page (igContext + igMedia).
// Synthetic pages in the embed's three shapes (reel/video, carousel, plain
// photo); no network and no real Instagram content.
// Run: node tests/personal-ai-ig.test.mjs
import { withPass } from './pass-worker.mjs';
import rawWorker, { igContext, igMedia, igParseSession, igPostOf, igWhy, igCodeToId, igRefererOk } from '../workers/personal-ai/worker.js';
const worker = withPass(rawWorker);

let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); } };

const CDN = 'https://scontent-xx1-1.cdninstagram.com/v/';
// The embed carries contextJSON as a JSON string inside a JSON blob.
const pageOf = (ctx) => '<html><script>{"isProfileEmbed":false,"contextJSON":' + JSON.stringify(JSON.stringify(ctx)) + ',"x":1}</script></html>';
const reel = { context: { type: 'GraphVideo', shortcode: 'ABCreel01' }, gql_data: { shortcode_media: {
  __typename: 'GraphVideo', shortcode: 'ABCreel01', is_video: true, display_url: CDN + 'cover.jpg?a=1&b=2', video_url: CDN + 'clip.mp4?oe=1',
  dimensions: { width: 640, height: 1136 }, video_duration: 71.47, owner: { username: 'someone' },
  edge_media_to_caption: { edges: [{ node: { text: 'Hello "world"\nline two' } }] } } } };

ok('contextJSON is read out of the page (a string holding JSON)', igContext(pageOf(reel)).context.shortcode === 'ABCreel01');
ok('no contextJSON, or null, gives null', igContext('<html></html>') === null && igContext('"contextJSON":null') === null && igContext('"contextJSON":"{broken"') === null);
const r = igMedia(pageOf(reel), 'ABCreel01');
ok('a reel: one video with poster, size and length', r.items.length === 1 && r.items[0].type === 'video' && r.items[0].src === CDN + 'clip.mp4?oe=1' && r.items[0].poster === CDN + 'cover.jpg?a=1&b=2' && r.items[0].w === 640 && r.items[0].h === 1136 && r.items[0].dur === 71.47, r);
ok('a reel: owner and caption', r.user === 'someone' && r.caption === 'Hello "world"\nline two');

const side = { gql_data: { shortcode_media: { __typename: 'GraphSidecar', owner: { username: 'a' }, edge_sidecar_to_children: { edges: [
  { node: { is_video: false, display_url: CDN + '1.jpg', dimensions: { width: 1080, height: 1350 } } },
  { node: { is_video: true, video_url: CDN + '2.mp4', display_url: CDN + '2.jpg', video_duration: 9 } },
  { node: { is_video: false, display_url: 'https://evil.example/3.jpg' } },
] } } } };
const s = igMedia(pageOf(side), 'CAR');
ok('a carousel: every child in order', s.items.map((i) => i.type).join() === 'image,video' && s.items[1].dur === 9, s);
ok('a link off Instagram\'s CDN is dropped', !JSON.stringify(s).includes('evil.example'));

const photo = '<html><img class="EmbeddedMediaImage" alt="Instagram post shared by &#064;world.rec_egg" src="' + CDN + 'small.jpg?x=1&amp;y=2" srcset="' + CDN + 'a.jpg?x=1&amp;y=2 640w,' + CDN + 'b.jpg?x=1&amp;y=2 1080w,' + CDN + 'c.jpg 750w"></html>';
const p = igMedia(photo + '<script>"contextJSON":null</script>', 'PHOTO');
ok('a photo: the largest srcset entry, entities decoded', p.items.length === 1 && p.items[0].type === 'image' && p.items[0].src === CDN + 'b.jpg?x=1&y=2' && p.items[0].w === 1080, p);
ok('a photo: the owner from the alt text', p.user === 'world.rec_egg', p.user);
const q = igMedia('<img class="EmbeddedMediaImage" src="' + CDN + 'only.jpg?a=1&amp;b=2">', 'PHOTO2');
ok('a photo without srcset: its src', q.items.length === 1 && q.items[0].src === CDN + 'only.jpg?a=1&b=2', q);
ok('a reel and a carousel with their videos are not flagged', !r.noVideo && !s.noVideo);
// Instagram's embed since ~2026-10: a reel without video_url (only its cover).
const bare = JSON.parse(JSON.stringify(reel)); delete bare.gql_data.shortcode_media.video_url;
const b = igMedia(pageOf(bare), 'ABCreel01');
ok('a reel whose embed left the video out: its cover, flagged noVideo', b.noVideo === true && b.items.length === 1 && b.items[0].type === 'image' && b.items[0].src === CDN + 'cover.jpg?a=1&b=2', b);
ok('a plain photo is not flagged', !p.noVideo);
ok('an empty shell (a login wall, a deleted post) has no items', igMedia('<html><title>Instagram</title></html>', 'X').items.length === 0);

// ── Server-side collection sync (/ig/connect, /ig/collection, /ig/disconnect) ──
console.log('\nCollection sync');
const SID = '1234567890:AbCdEfGh123456:12:AYfXyZ-_.abc';
ok('a sessionid is read bare, URL-encoded, quoted or out of a whole Cookie header',
  igParseSession(SID).uid === '1234567890' && igParseSession(encodeURIComponent(SID)).sid === SID &&
  igParseSession('"' + encodeURIComponent(SID) + '"').sid === SID && igParseSession('csrftoken=abc; sessionid=' + encodeURIComponent(SID) + '; ds_user_id=1234567890').sid === SID);
ok('anything else is refused', !igParseSession('') && !igParseSession('hello') && !igParseSession('abc:def') && !igParseSession('123:x y z') && !igParseSession('%E0%A4%A'));
const md = { code: 'CAROUSEL1', media_type: 8, video_duration: 0, caption: { text: '  Hello\n\nworld ' }, user: { username: 'acct' }, carousel_media: [
  { image_versions2: { candidates: [{ width: 320, url: CDN + 's.jpg' }, { width: 640, url: CDN + 'm.jpg' }, { width: 1080, url: CDN + 'l.jpg' }, { width: 2000, url: CDN + 'xl.jpg' }] }, original_width: 1080, original_height: 1350 },
  { video_versions: [{ url: CDN + 'v.mp4' }], image_versions2: { candidates: [{ width: 640, url: CDN + 'vp.jpg' }] }, original_width: 720, original_height: 1280 },
  { image_versions2: { candidates: [{ width: 640, url: 'https://evil.example/x.jpg' }] } }] };
const pp = igPostOf(md);
ok('a post becomes {c, k, d, t, u, i, m}: kind, caption, cover ~640, media up to 1440, CDN links only',
  pp.c === 'CAROUSEL1' && pp.k === 's' && pp.t === 'Hello world' && pp.u === 'acct' && pp.i === CDN + 'm.jpg' &&
  pp.m.length === 2 && pp.m[0].u === CDN + 'l.jpg' && pp.m[1].t === 'v' && pp.m[1].u === CDN + 'v.mp4' && pp.m[1].p === CDN + 'vp.jpg', pp);
ok('a reel is k r, a video v, a photo p; a bad code is skipped', igPostOf({ code: 'REEL00001', media_type: 2, product_type: 'clips', video_duration: 12.6 }).k === 'r' &&
  igPostOf({ code: 'REEL00001', media_type: 2, product_type: 'clips', video_duration: 12.6 }).d === 13 && igPostOf({ code: 'VID000001', media_type: 2 }).k === 'v' &&
  igPostOf({ code: 'PHO000001', media_type: 1 }).k === 'p' && igPostOf({ code: 'bad code' }) === null && igPostOf(null) === null);
ok("Instagram's refusals are named", igWhy(302, '') === 'expired' && igWhy(401, '') === 'expired' && igWhy(400, '{"message":"checkpoint_required"}') === 'checkpoint' &&
  igWhy(400, '{"message":"login_required"}') === 'expired' && igWhy(429, '') === 'busy' && igWhy(404, '') === 'gone' && igWhy(500, '') === 'unavailable');

// The routes, with a fake KV and a fake Instagram.
const kv = new Map();
const env = { TOKEN_CACHE: { get: async (k, t) => (kv.has(k) ? (t === 'json' ? JSON.parse(kv.get(k)) : kv.get(k)) : null), put: async (k, v) => { kv.set(k, v); }, delete: async (k) => { kv.delete(k); } } };
const calls = []; let igMode = 'ok', ownList = false;   // ownList: Instagram gives a collection's own list (else its app shell)
// Even posts are in collection 17912345678901234, odd ones in none.
const item = (n) => ({ media: { code: 'POST' + String(n).padStart(5, '0'), media_type: 1, saved_collection_ids: n % 2 ? [] : ['17912345678901234'], image_versions2: { candidates: [{ width: 640, url: CDN + n + '.jpg' }] } } });
globalThis.fetch = async (u, o) => {
  calls.push({ u: String(u), cookie: o && o.headers && o.headers.Cookie, app: o && o.headers && o.headers['X-IG-App-ID'] });
  if (igMode === 'expired') return new Response('', { status: 302, headers: { Location: 'https://www.instagram.com/accounts/login/' } });
  if (igMode === 'html') return new Response('<html>login</html>', { status: 200 });
  const own = String(u).includes('/feed/collection/');
  if (own && !ownList) return new Response('<html>app shell</html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
  const page = Number((String(u).match(/max_id=(\d+)/) || [])[1] || 0);
  return new Response(JSON.stringify({ items: own ? [item(page * 2)] : [item(page * 2), item(page * 2 + 1)], more_available: page < 2, next_max_id: page < 2 ? String(page + 1) : null }), { status: 200 });
};
const post = (path, body) => worker.fetch(new Request('https://personal-ai.av1.workers.dev' + path, { method: 'POST', body: JSON.stringify(body) }), env, { waitUntil() {} }).then(async (r) => ({ status: r.status, j: await r.json() }));
let res = await post('/ig/collection', { key: 'x', cid: '17912345678901234' });
ok('no session yet: not-connected', res.j.ok === false && res.j.error === 'not-connected', res);
res = await post('/ig/connect', { sessionid: 'nonsense' });
ok('a bad sessionid is refused before Instagram is asked', res.status === 400 && res.j.error === 'bad-session' && calls.length === 0);
igMode = 'expired'; res = await post('/ig/connect', { sessionid: encodeURIComponent(SID) });
ok('a session Instagram refuses is not stored', res.j.ok === false && res.j.error === 'expired' && !kv.has('ig_sess'), res);
igMode = 'ok'; calls.length = 0; res = await post('/ig/connect', { sessionid: encodeURIComponent(SID) });
const key = res.j.key, stored = JSON.parse(kv.get('ig_sess') || '{}');
ok('connect checks the session against Instagram, stores it, and answers a key (never the session)', res.j.ok && /^[A-Za-z0-9_-]{30,}$/.test(key) &&
  stored.sid === SID && stored.uid === '1234567890' && stored.kh && stored.kh !== key && !JSON.stringify(res.j).includes('AbCdEfGh') &&
  calls[0].u === 'https://www.instagram.com/api/v1/feed/saved/posts/' && calls[0].cookie === 'sessionid=' + encodeURIComponent(SID) + '; ds_user_id=1234567890' && calls[0].app === '936619743392459', { res, stored, calls });
res = await post('/ig/collection', { key: 'wrong', cid: '17912345678901234' });
ok('a wrong key is refused (403)', res.status === 403 && res.j.error === 'bad-key');
res = await post('/ig/collection', { key, cid: '../../accounts' });
ok('only a numeric collection id (or all) is read', res.status === 400);
ownList = true; calls.length = 0; res = await post('/ig/collection', { key, cid: '17912345678901234', quick: true });
ok("a collection is read from Instagram's own list of it, to its end, also by a quick check", res.j.ok && res.j.list === true && res.j.more === false && res.j.posts.map((q) => q.c).join() === 'POST00000,POST00002,POST00004' &&
  calls.length === 3 && calls.every((c) => c.u.includes('/feed/collection/17912345678901234/posts/')), { res, calls });
calls.length = 0; res = await post('/ig/collection', { key, cid: '17912345678901234', from: 'c:2' });
ok('...and goes on from its own cursor', res.j.list === true && calls.length === 1 && calls[0].u.endsWith('/posts/?max_id=2') && res.j.posts.length === 1, { res, calls });
ownList = false; calls.length = 0; res = await post('/ig/collection', { key, cid: '17912345678901234' });
ok('no list from Instagram (its app shell): the saved feed instead, asked after the list: its posts, in order; the others in drop', res.j.ok && res.j.posts.map((q) => q.c).join() === 'POST00000,POST00002,POST00004' &&
  res.j.drop.join() === 'POST00001,POST00003,POST00005' && res.j.more === false && res.j.next === '' &&
  res.j.list === false && calls.length === 4 && calls[1].u.endsWith('/feed/saved/posts/') && calls[2].u.endsWith('/feed/saved/posts/?max_id=1') && calls[3].u.endsWith('?max_id=2'), { res, calls });
calls.length = 0; res = await post('/ig/collection', { key, cid: '17912345678901234', from: '1' });
ok('a read goes on from the cursor it is given', res.j.ok && calls.length === 2 && calls[0].u.endsWith('?max_id=1') && res.j.posts.map((q) => q.c).join() === 'POST00002,POST00004', { res, calls });
calls.length = 0; res = await post('/ig/collection', { key, cid: '17912345678901234', from: 'bad cursor;x' });
ok('a malformed cursor is ignored (reads from the top)', res.j.ok && calls[1].u.endsWith('/feed/saved/posts/'), calls);
calls.length = 0; res = await post('/ig/collection', { key, cid: 'all', quick: true });
ok('a quick check reads the newest two pages only (and says where to go on)', res.j.ok && res.j.posts.length === 4 && res.j.more === true && res.j.next === '2' && calls.length === 2 && calls[0].u.endsWith('/feed/saved/posts/'), { res, calls });
// /ig/posts: the posts Everwell holds, looked up one by one (Refresh in seconds).
ok('a shortcode becomes its media id', igCodeToId('DfSAq0VSRjE') === '4022280359604984004' && igCodeToId('DfSAq0VSRjEextra') === '4022280359604984004' && igCodeToId('bad!code') === '');
const realFetch = globalThis.fetch;
globalThis.fetch = async (u, o) => {
  calls.push({ u: String(u) });
  const id = (String(u).match(/media\/(\d+)\/info\//) || [])[1];
  if (id === igCodeToId('GONE00001')) return new Response('{"message":"Media not found or unavailable","status":"fail"}', { status: 400 });
  if (id === igCodeToId('FAIL00001')) return new Response('{"message":"oops"}', { status: 500 });
  const code = id === igCodeToId('OUTC00001') ? 'OUTC00001' : 'POST00001';
  return new Response(JSON.stringify({ items: [{ code, media_type: 1, saved_collection_ids: code === 'OUTC00001' ? [] : ['17912345678901234'], image_versions2: { candidates: [{ width: 640, url: CDN + 'f.jpg' }] } }] }), { status: 200 });
};
calls.length = 0; res = await post('/ig/posts', { key, cid: '17912345678901234', codes: ['POST00001', 'OUTC00001', 'GONE00001', 'FAIL00001'] });
ok('each post is looked up at once: fresh links; out of the collection or deleted → out; a failed lookup → miss (kept)', res.j.ok && res.j.posts.map((q) => q.c).join() === 'POST00001' &&
  res.j.posts[0].i === CDN + 'f.jpg' && res.j.out.sort().join() === 'GONE00001,OUTC00001' && res.j.miss.join() === 'FAIL00001' && calls.length === 4 && calls[0].u.endsWith('/media/' + igCodeToId('POST00001') + '/info/'), { res, calls });
res = await post('/ig/posts', { key, cid: '17912345678901234', codes: Array.from({ length: 41 }, (_, i) => 'POST' + String(i).padStart(5, '0')) });
ok('at most 40 posts a call; a bad code list is refused', res.status === 400 && (await post('/ig/posts', { key, cid: '17912345678901234', codes: [] })).status === 400);
res = await post('/ig/posts', { key: 'wrong', cid: '17912345678901234', codes: ['POST00001'] });
ok('/ig/posts needs the key too', res.status === 403);
globalThis.fetch = async () => new Response('', { status: 302, headers: { Location: 'https://www.instagram.com/accounts/login/' } });
res = await post('/ig/posts', { key, cid: '17912345678901234', codes: ['POST00001', 'POST00002'] });
ok('every lookup refused as signed out → expired', res.j.ok === false && res.j.error === 'expired', res);
globalThis.fetch = realFetch;
igMode = 'html'; res = await post('/ig/collection', { key, cid: 'all' });
ok("Instagram's login page instead of JSON reads as an expired session", res.j.ok === false && res.j.error === 'expired', res);
igMode = 'ok';
res = await post('/ig/connect', { sessionid: '999999:OtherAcct123:1:x' });
ok("another account's session cannot replace Tony's without his key", res.status === 403 && res.j.error === 'other-account' && JSON.parse(kv.get('ig_sess')).uid === '1234567890');
res = await post('/ig/connect', { sessionid: SID });
ok('the same account reconnects without the key (a fresh key)', res.j.ok && res.j.key !== key);
const key2 = res.j.key;
res = await post('/ig/disconnect', { key });
ok('the old key no longer works after a reconnect', res.status === 403);
res = await post('/ig/disconnect', { key: key2 });
ok('disconnect forgets the session', res.j.ok && !kv.has('ig_sess'));

// The open relays (/ig/media, /ig/thumb, /ig/px) refuse other sites' pages.
console.log('\nRelay referers');
ok('our pages and no Referer at all are let through', igRefererOk('https://a1-priv.av1.workers.dev/everwell.html') && igRefererOk('https://anthonyn99.github.io/A1/') && igRefererOk('http://localhost:8080/x') && igRefererOk(null) && igRefererOk(''));
ok('another site, or a look-alike host, is refused', !igRefererOk('https://evil.example/') && !igRefererOk('https://a1-priv.av1.workers.dev.evil.example/') && !igRefererOk('https://anthonyn99.github.io.evil.example/') && !igRefererOk('http://localhost.evil.example/'));
res = await worker.fetch(new Request('https://personal-ai.av1.workers.dev/ig/px?u=' + encodeURIComponent(CDN + 'a.jpg'), { headers: { Referer: 'https://evil.example/page' } }), env, { waitUntil() {} });
ok('a relay call from another site gets 403', res.status === 403);

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
