// warroom-api proxies Riot on Tony's key, so it answers only RiftIQ's and Everwell's
// pages: an allowed browser Origin, or file:// ('null') while testing. A call with no
// Origin at all (curl, a script) is refused since 2026-12-23.
import worker from '../workers/warroom-api/src/index.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name, extra ?? ''); } };
globalThis.fetch = async () => { throw new Error('no network in this test'); };
const call = (headers) => worker.fetch(new Request('https://w.test/debug', { headers }), { RIOT_API_KEY: 'k' }, { waitUntil() {} });

ok('no Origin is refused', (await call({})).status === 403);
ok('a stranger site is refused', (await call({ Origin: 'https://evil.example' })).status === 403);
ok('RiftIQ on a1-priv is answered', (await call({ Origin: 'https://a1-priv.av1.workers.dev' })).status === 200);
ok('A1 on GitHub Pages is answered', (await call({ Origin: 'https://anthonyn99.github.io' })).status === 200);
ok('a local dev server is answered', (await call({ Origin: 'http://localhost:5173' })).status === 200);
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
