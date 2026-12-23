// newshub-api's staged News build and account 1's KV write budget (1,000 a day,
// shared by every worker on the account). 2026-11-16: the intraday rebuilds
// (every 45 min of the session, one per watchlist) pushed NEWSHUB_CACHE to
// ~250-660 writes a day. Pinned here: starting a build writes only its meta (no
// empty articles seed), AI prep writes only the events (no empty enriched seed),
// and the stage:winstatus breadcrumb is written on the last window or a window
// that enriched nothing, never on every window. Also: the live-test harness
// always catches newshub-api, so a test watchlist can never start a real build.
//
// Run: node tests/newshub-kv-writes.test.js
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(typeof extra === 'string' ? extra : JSON.stringify(extra)).slice(0, 400) : '')); }
};
const SRC = path.join(__dirname, '..', 'workers', 'newshub-api', 'worker.js');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nhkv-'));
  let src = fs.readFileSync(SRC, 'utf8');
  src += '\nexport { startStagedBuild, handleStage, stageKeys };\n';
  fs.writeFileSync(path.join(dir, 'w.mjs'), src);
  // The AI window is faked: nothing leaves this process. App Check's key set is
  // a test key, so the watchlist posts below carry a token it accepts.
  const kp = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', kp.publicKey);
  globalThis.fetch = async (u) => String(u).startsWith('https://firebaseappcheck.googleapis.com/v1/jwks')
    ? new Response(JSON.stringify({ keys: [{ kid: 'test', kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256' }] }))
    : new Response('{}', { status: 404 });
  const b64u = (x) => Buffer.from(x).toString('base64url');
  const nowS = Math.floor(Date.now() / 1000);
  const acHead = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'test' }));
  const acBody = b64u(JSON.stringify({ aud: ['projects/982539604706'], iss: 'https://firebaseappcheck.googleapis.com/982539604706', exp: nowS + 3600, iat: nowS }));
  const AC = acHead + '.' + acBody + '.' + Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', kp.privateKey, Buffer.from(acHead + '.' + acBody))).toString('base64url');
  const W = await import(pathToFileURL(path.join(dir, 'w.mjs')).href);

  const kv = new Map(), puts = [];
  const NEWSHUB_CACHE = {
    get: async (k) => (kv.has(k) ? kv.get(k) : null),
    put: async (k, v) => { puts.push(k); kv.set(k, v); },
    delete: async (k) => { kv.delete(k); },
  };
  const kicks = [];
  const env = { NEWSHUB_CACHE, SELF: { fetch: async (u) => { kicks.push(u); return new Response('{}'); } } };
  const ctx = { waitUntil() {} };
  const req = new Request('https://newshub-api.test/news');

  await W.startStagedBuild(env, ctx, req, false, ['NVDA', 'AMD'], [], 'events:v1:test', 'build:lock:test');
  const metaKey = puts.find((k) => /:meta$/.test(k));
  ok('starting a build writes ONE key (its meta), no empty articles seed', puts.length === 1 && !!metaKey, puts);
  const buildId = metaKey.replace(/^stage:/, '').replace(/:meta$/, '');
  const k = W.stageKeys(buildId);
  ok('… and kicks the first fetch stage', kicks.length === 1 && /stage=fetch/.test(kicks[0]));

  // The AI prep stage, from a fetched articles list.
  kv.set(k.articles, '[]');
  puts.length = 0;
  await W.handleStage(env, ctx, req, buildId, 'ai', null);
  ok('AI prep writes only the events (no empty enriched seed)', puts.length === 1 && puts[0] === k.events, puts);

  // Windows: 3 windows' worth of events, every model unavailable (nothing enriched) → the breadcrumb
  // on each (that is what it explains); with enrichment it would be the last only (checked in the source).
  const s = fs.readFileSync(SRC, 'utf8');
  ok('the breadcrumb is gated: the last window, or a window that enriched nothing', /if \(next >= totalWindows \|\| \(windowEvents\.length && !winEnriched\)\)\{\s*await env\.NEWSHUB_CACHE\.put\('stage:winstatus'/.test(s));
  ok('no other place seeds an empty articles or enriched key', !/put\(k\.(articles|enriched), '\[\]'/.test(s));

  // /watchlist: every TradeHub load pushes its list once; only a CHANGED list is written.
  const post = (tickers, token = AC) => W.default.fetch(new Request('https://newshub-api.test/watchlist', { method: 'POST', headers: token ? { 'X-Firebase-AppCheck': token } : {}, body: JSON.stringify({ tickers }) }), env, ctx);
  kv.delete('wl:current'); puts.length = 0;
  // Anyone could overwrite the list (and spend the write budget) until 2026-12-23.
  const anon = await post(['SPY'], '');
  ok('/watchlist refuses a post without App Check, and writes nothing', anon.status === 401 && !puts.length, [anon.status, puts]);
  const anonLists = await W.default.fetch(new Request('https://newshub-api.test/watchlist/lists', { method: 'POST', body: JSON.stringify({ lists: [{ id: 'a', name: 'A', tickers: ['SPY'] }] }) }), env, ctx);
  ok('/watchlist/lists refuses one too', anonLists.status === 401 && !puts.length, [anonLists.status, puts]);
  await post(['NVDA', 'MU', 'AMD']);
  ok('/watchlist writes a new list', puts.filter((x) => x === 'wl:current').length === 1, puts);
  puts.length = 0;
  await post(['NVDA', 'MU', 'AMD']);
  ok('/watchlist skips the write when the list is unchanged', !puts.includes('wl:current'), puts);
  await post(['NVDA', 'MU']);
  ok('/watchlist writes again when the list changes', puts.filter((x) => x === 'wl:current').length === 1 && kv.get('wl:current') === '["NVDA","MU"]', puts);

  // Intraday rebuilds (2026-12-10): only for the list TradeHub last pushed. A headless test page left
  // running on the quant fixture's watchlist rebuilt News for it every 45 min, all session.
  const realNow = Date.now;
  Date.now = () => Date.parse('2026-12-10T16:00:00Z');   // a Thursday, 11:00 AM ET: the regular session
  const old = JSON.stringify({ events: [{ id: 'x', title: 't' }], generatedAt: Date.now() - 2 * 3600e3 });
  const stray = ['AAPL', 'AMD', 'COIN', 'HOOD', 'SOFI'];
  kv.set('events:v1:' + stray.join(','), old);
  kv.set('events:v1:MU,NVDA', old);
  const news = (t) => W.default.fetch(new Request('https://newshub-api.test/news?intraday=1&tickers=' + t.join(',')), env, ctx);
  puts.length = 0;
  const r1 = await news(stray);
  ok('a stray watchlist gets its cached build back, no rebuild', r1.headers.get('X-Cache') === 'HIT' && !puts.some((x) => /lock|stage:/.test(x)), [r1.headers.get('X-Cache'), puts]);
  const r2 = await news(['NVDA', 'MU']);
  ok('the pushed watchlist still rebuilds after 45 min', r2.headers.get('X-Cache') !== 'HIT', r2.headers.get('X-Cache'));
  Date.now = realNow;

  const cdp = fs.readFileSync(path.join(__dirname, 'live', 'cdp.js'), 'utf8');
  ok('the live-test harness always catches newshub-api (unless CDP_REAL_NEWSHUB=1)', /CDP_REAL_NEWSHUB \? \[\] : \['https:\/\/newshub-api\.av1\.workers\.dev\/\*'\]/.test(cdp));

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
