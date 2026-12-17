// /health must not publish the Google emails without a working Orca key, and
// must not read KV on every hit (D-184). Offline: Orca and Google are faked.
//
// Run: node Shruti/tests/health-privacy.test.js
'use strict';
const path = require('path');
const { pathToFileURL } = require('url');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 300) : '')); }
};

const GOOD = 'orca_sk_good';
const store = new Map();
let kvGets = 0;
const KV = {
  async get(k, t) { kvGets++; const v = store.get(k); return v == null ? null : t === 'json' ? JSON.parse(v) : v; },
  async put(k, v) { store.set(k, v); },
  async delete(k) { store.delete(k); },
};
const cacheMap = new Map();
global.caches = { default: {
  async match(r) { return cacheMap.get(r.url) || null; },
  async put(r, res) { cacheMap.set(r.url, res); },
} };
global.fetch = async (url, init = {}) => {
  url = String(url);
  const h = new Headers(init.headers || {});
  if (url.startsWith('https://orca.vedapatel05.workers.dev/v1/models')) {
    return new Response('{"data":[]}', { status: h.get('authorization') === 'Bearer ' + GOOD ? 200 : 401 });
  }
  if (url.startsWith('https://oauth2.googleapis.com/revoke')) return new Response('{}', { status: 200 });
  return new Response('unexpected ' + url, { status: 599 });
};

(async () => {
  const W = (await import(pathToFileURL(path.join(__dirname, '..', 'worker', 'worker.js')).href)).default;
  const env = { DRIVE: KV, GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csecret', SIGN_KEY: 'k'.repeat(32) };
  const call = (p, init = {}) => W.fetch(new Request('https://shruti-drive.av1-2.workers.dev' + p, init), env, { waitUntil() {} });
  const auth = (k) => ({ authorization: 'Bearer ' + k });
  store.set('google', JSON.stringify({ refresh_token: 'rt1', email: 'tony@example.com' }));
  store.set('google:veda', JSON.stringify({ refresh_token: 'rtv', email: 'veda@example.com' }));

  console.log('\nHealth without a key');
  let r = await call('/health');
  let text = await r.text();
  let j = JSON.parse(text);
  ok('no key: 200, both Drives connected', r.status === 200 && j.accounts.tony.connected && j.accounts.veda.connected, text);
  ok('no key: no email anywhere in the body', !/@|email/.test(text), text);
  text = await (await call('/health?acct=veda')).text();
  j = JSON.parse(text);
  ok('no key, her account: connected, no email field', j.connected === true && !('email' in j) && !/@/.test(text), text);
  r = await call('/health', { headers: auth('orca_sk_bad') });
  text = await r.text();
  ok('a bad key: still 200, no email', r.status === 200 && !/@/.test(text), text);

  console.log('\nHealth with a working key');
  j = await (await call('/health', { headers: auth(GOOD) })).json();
  ok('the emails come back', j.accounts.tony.email === 'tony@example.com' && j.accounts.veda.email === 'veda@example.com' && j.email === 'tony@example.com', JSON.stringify(j));

  console.log('\nKV budget and cache');
  kvGets = 0;
  for (let i = 0; i < 5; i++) await call('/health');
  ok('5 keyless hits read KV 0 times', kvGets === 0, kvGets);
  r = await call('/disconnect?acct=veda', { method: 'POST', headers: auth(GOOD) });
  j = await (await call('/health')).json();
  ok('after disconnect her Drive shows not connected, his still is', r.status === 200 && j.accounts.veda.connected === false && j.accounts.tony.connected === true, JSON.stringify(j));

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
