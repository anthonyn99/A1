/* Catalysts calendar: it builds on its own at 6:30 AM and 12 PM Mountain (Tony, 2026-12-18).
   Whatever a build gives, degraded included, is what plain requests get until the next;
   only Force builds again. (2026-12-18 KV 50% alert: degraded builds went uncached and
   TradeHub's 5-minute morning check rebuilt them all day.) */
'use strict';
const fs = require('fs');
const path = require('path');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'workers', 'newshub-api', 'worker.js'), 'utf8');
const W = new Function(SRC.replace(/export default \{/, 'const WORKER = {') +
  '\nreturn { WORKER, CAL_DEGRADED_TTL };')();

let failed = 0, n = 0;
const check = (name, ok, d) => { n++; if (!ok) failed++; console.log('  ' + (ok ? 'PASS  ' : 'FAIL  ') + name + (d !== undefined ? '  [' + d + ']' : '')); };
function kv(start){
  const m = new Map(Object.entries(start || {})), puts = [], dels = [];
  return { m, puts, dels, get: async (k, t) => { const v = m.get(k) ?? null; return t === 'json' && v ? JSON.parse(v) : v; },
    put: async (k, v, o) => { puts.push([k, o]); m.set(k, v); }, delete: async k => { dels.push(k); m.delete(k); }, list: async () => ({ keys: [] }) };
}
const realFetch = globalThis.fetch;
(async () => {
  try {
    // Every provider fails: the build comes back with no earnings, i.e. degraded.
    let builds = 0;
    globalThis.fetch = async () => { builds++; return new Response('nope', { status: 503 }); };
    const env = { NEWSHUB_CACHE: kv() };
    const pending = [];
    const ctx = { waitUntil(p){ pending.push(p); } };
    const ask = async q => { const r = await W.WORKER.fetch(new Request('https://newshub.test/calendar?tickers=AAPL,MSFT&days=30' + (q || '')), env, ctx); await Promise.all(pending.splice(0)); return r; };

    let r = await ask();
    let j = await r.json();
    check('a failed build is degraded', j.degraded === true, r.headers.get('X-Cache'));
    const degPut = env.NEWSHUB_CACHE.puts.find(([k]) => k.startsWith('cal:deg:'));
    check('and kept for the day under its own key', !!degPut && degPut[1].expirationTtl === W.CAL_DEGRADED_TTL && W.CAL_DEGRADED_TTL >= 24 * 3600);
    check('never under the healthy day key', !env.NEWSHUB_CACHE.puts.some(([k]) => k.startsWith('cal:v2:')));

    const writes = env.NEWSHUB_CACHE.puts.length, dels = env.NEWSHUB_CACHE.dels.length, fetches = builds;
    for (let i = 0; i < 5; i++) r = await ask();
    check('every later plain request that day gets it back', r.headers.get('X-Cache') === 'HIT-DEGRADED' && (await r.json()).degraded === true);
    check('with no rebuild, no write and no delete', builds === fetches && env.NEWSHUB_CACHE.puts.length === writes && env.NEWSHUB_CACHE.dels.length === dels,
      `${env.NEWSHUB_CACHE.puts.length - writes} writes`);

    env.NEWSHUB_CACHE.m.set([...env.NEWSHUB_CACHE.m.keys()].find(k => k.startsWith('cal:deg:')).replace('cal:deg:', 'cal:v2:'), JSON.stringify({ events: [{ kind: 'earnings' }], degraded: false }));
    r = await ask();
    check('a healthy build for the day still wins', r.headers.get('X-Cache') === 'HIT');

    env.NEWSHUB_CACHE.m.clear();
    await ask();
    const before = builds;
    r = await ask('&fresh=1');
    check('Force still rebuilds', builds > before && r.headers.get('X-Cache') !== 'HIT-DEGRADED');
  } catch (e) {
    failed++; console.log('  FAIL  threw: ' + (e && e.stack || e));
  } finally {
    globalThis.fetch = realFetch;
  }
  console.log(`\n${n - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
