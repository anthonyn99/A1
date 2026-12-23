// tesla-api: /vehicle (the car's location, and ?wake=1 wakes it) answers only
// a request carrying TaskHub's App Check token, and its CORS lets that header
// through. No network: a tokenless or junk token is refused before any fetch.
// Run: node tests/tesla-vehicle-gate.test.mjs
import worker from '../workers/tesla-api/worker.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); } };

const realFetch = globalThis.fetch;
let fetched = 0;
globalThis.fetch = async () => { fetched++; return new Response('{}', { status: 500 }); };
const kv = { get: async () => { fetched++; return null; }, put: async () => { fetched++; } };
const env = { ALLOWED_ORIGIN: 'https://anthonyn99.github.io', TESLA_KV: kv, KV: kv };
const call = (path, init) => worker.fetch(new Request('https://taskhub-tesla-api.av1.workers.dev' + path, init), env, { waitUntil() {} });

let r = await call('/vehicle', { headers: { Origin: 'https://anthonyn99.github.io' } });
ok('no token: 401', r.status === 401, r.status);
r = await call('/vehicle?wake=1', { headers: { 'X-Firebase-AppCheck': 'not.a.token' } });
ok('a junk token, even to wake the car: 401', r.status === 401, r.status);
ok('nothing was fetched or read for a refused call', fetched === 0, fetched);
r = await call('/vehicle', { method: 'OPTIONS', headers: { Origin: 'https://anthonyn99.github.io' } });
ok('the preflight lets the App Check header through', /X-Firebase-AppCheck/i.test(r.headers.get('Access-Control-Allow-Headers') || ''));
r = await call('/.well-known/appspecific/com.tesla.3p.public-key.pem');
ok('the public key stays open (Tesla reads it)', r.status === 200 && /BEGIN PUBLIC KEY/.test(await r.text()));

globalThis.fetch = realFetch;
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
