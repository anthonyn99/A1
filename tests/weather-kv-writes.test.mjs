// taskhub-weather-api: the 15-minute freshness lives in the Cache API (free);
// KV (account 2: 1,000 writes a day) is only the last-known-good fallback,
// rewritten at most once an hour per point. No network: Open-Meteo, the reverse
// geocoder, KV and caches.default are all stubs.
// Run: node tests/weather-kv-writes.test.mjs
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const file = process.env.WX_WORKER || path.resolve(import.meta.dirname, '../workers2/taskhub-weather-api/worker.js');
const worker = (await import(pathToFileURL(file).href)).default;

let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); } };

// App Check: a test key set, so TaskHub's calls below carry a token it accepts.
const kp = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', kp.publicKey);
const b64u = (x) => Buffer.from(x).toString('base64url');
const nowS = Math.floor(Date.now() / 1000);
const acHead = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'test' }));
const acBody = b64u(JSON.stringify({ aud: ['projects/982539604706'], iss: 'https://firebaseappcheck.googleapis.com/982539604706', exp: nowS + 2 * 86400, iat: nowS }));
const AC = acHead + '.' + acBody + '.' + Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', kp.privateKey, Buffer.from(acHead + '.' + acBody))).toString('base64url');

let now = Date.now();
Date.now = () => now;

// KV stub that counts writes.
const store = new Map();
let kvWrites = 0, kvReads = 0;
const kv = {
  async get(k) { kvReads++; return store.has(k) ? store.get(k).v : null; },
  async getWithMetadata(k) { kvReads++; const e = store.get(k); return e ? { value: e.v, metadata: e.m } : { value: null, metadata: null }; },
  async put(k, v, o) { kvWrites++; store.set(k, { v, m: o && o.metadata }); },
};
// caches.default stub honoring max-age against the fake clock.
const cstore = new Map();
globalThis.caches = { default: {
  async match(req) { const e = cstore.get(req.url); return e && e.until > now ? new Response(e.body) : undefined; },
  async put(req, res) { const age = +((res.headers.get('Cache-Control') || '').match(/max-age=(\d+)/) || [])[1] || 0; cstore.set(req.url, { body: await res.text(), until: now + age * 1000 }); },
} };
let upstream = 0, upOk = true;
globalThis.fetch = async (u) => {
  if (String(u).startsWith('https://firebaseappcheck.googleapis.com/v1/jwks')) return new Response(JSON.stringify({ keys: [{ kid: 'test', kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256' }] }));
  if (String(u).includes('open-meteo')) { upstream++; return upOk ? new Response(JSON.stringify({ current: { temperature_2m: 40 } })) : new Response('down', { status: 503 }); }
  return new Response(JSON.stringify({ locality: 'Longmont', principalSubdivision: 'Colorado' }));
};

const waits = [];
const ctx = { waitUntil(p) { waits.push(p); } };
const env = { WX_CACHE: kv };
const call = async (lat = '40.17', token = AC) => { const r = await worker.fetch(new Request('https://w/forecast?lat=' + lat + '&lon=-105.10', { headers: token ? { 'X-Firebase-AppCheck': token } : {} }), env, ctx); await Promise.all(waits.splice(0)); return { status: r.status, x: r.headers.get('X-Cache'), j: await r.json() }; };

let r = await call();
ok('first ask: a miss, upstream once, the forecast with its place', r.status === 200 && r.x === 'MISS' && upstream === 1 && r.j.place === 'Longmont, Colorado', r);
const fcWrites0 = [...store.keys()].filter((k) => k.startsWith('fc:')).length;
ok('the first miss writes the KV fallback (and the place label)', fcWrites0 === 1 && kvWrites === 2, kvWrites);

const w1 = kvWrites, r1 = kvReads;
now += 5 * 60 * 1000;
r = await call();
ok('5 min later: a Cache API hit, no upstream, no KV read or write', r.x === 'HIT' && upstream === 1 && kvWrites === w1 && kvReads === r1, { x: r.x, kvReads, r1 });

// Every 15 minutes for 2 hours: upstream each time, KV written at most hourly.
for (let i = 0; i < 8; i++) { now += 15 * 60 * 1000 + 1000; await call(); }
const fcPuts = kvWrites - w1;
ok('2 hours of 15-minute refreshes: 8 upstream calls, KV fallback written only twice', upstream === 9 && fcPuts <= 2, { upstream, fcPuts });

// Upstream down past the freshness window: the KV fallback is served.
cstore.clear();
upOk = false; now += 20 * 60 * 1000;
r = await call();
ok('upstream down: the stale KV copy is served', r.status === 200 && r.x === 'STALE' && r.j.current.temperature_2m === 40, r);

// A cold data center (empty Cache API) with a fresh KV copy reads KV once and fills the cache.
upOk = true; now += 61 * 60 * 1000; await call();         // refresh KV
cstore.clear();
const up2 = upstream, rd2 = kvReads;
now += 60 * 1000;
r = await call();
ok('a cold data center serves a fresh KV copy without upstream', r.x === 'HIT' && upstream === up2 && kvReads === rd2 + 1, { x: r.x, upstream, up2 });
r = await call();
ok('...and the next ask there is a Cache API hit', r.x === 'HIT' && kvReads === rd2 + 1);

// Anyone else (no token) still gets a forecast, but never adds to KV.
const w3 = kvWrites, up3 = upstream;
r = await call('12.34', null);
ok('a call without TaskHub\'s token: a forecast, and no KV write', r.status === 200 && upstream === up3 + 1 && kvWrites === w3, { status: r.status, kvWrites, w3 });
r = await call('12.35', 'junk.token.here');
ok('...nor with a forged one', r.status === 200 && kvWrites === w3, { kvWrites, w3 });

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
