// index-backups: KV LIST operations (1,000 a day per account on the free plan)
// and lease rewrites. A snapshot push lists the whole object store only when
// objects could have gone (a device's first snapshot, or a collection that
// deleted something since its previous one); the lease holder renewing early
// does not rewrite it. No network: App Check's key set is a test key.
// Run: node tests/index-backups-lists.test.mjs
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const file = process.env.IB_WORKER || path.resolve(import.meta.dirname, '../workers2/index-backups/worker.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); } };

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

const worker = (await import(pathToFileURL(file).href)).default;

let now = Date.parse('2026-12-23T12:00:00Z');
Date.now = () => now;
const store = new Map();
const count = { list: 0, listO: 0, put: 0, del: 0 };
const A1_BACKUPS = {
  async get(k, o) { const e = store.get(k); if (!e) return null; return o && o.type === 'json' ? JSON.parse(e.v) : e.v; },
  async put(k, v, o) { count.put++; store.set(k, { v, metadata: o && o.metadata }); },
  async delete(k) { count.del++; store.delete(k); },
  async list({ prefix }) {
    count.list++; if (prefix === 'o/') count.listO++;
    const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name, metadata: store.get(name).metadata }));
    return { keys, list_complete: true };
  },
};
const env = { A1_BACKUPS };
const ctx = { waitUntil() {} };
const req = (method, p, body) => worker.fetch(new Request('https://ib' + p, { method, headers: { 'X-Firebase-AppCheck': AC, Origin: 'https://anthonyn99.github.io', 'Content-Type': 'application/json' }, body: body == null ? undefined : JSON.stringify(body) }), env, ctx).then((r) => r.json());
const snap = (objects) => ({ alg: 'AES-256-GCM', ct: 'x', iv: 'y', objects });

store.set('o/aaa', { v: '1', metadata: { bytes: 1, at: now } });
let r = await req('PUT', '/s/dev1', snap(['aaa', 'bbb']));
ok("a device's first snapshot lists the objects and reports what is missing", r.ok && count.listO === 1 && JSON.stringify(r.missing) === '["bbb"]', { r, count });

now += 10 * 60 * 1000;
r = await req('PUT', '/s/dev1', snap(['aaa', 'bbb']));
ok('its next snapshot, with no collection since: no object listing', r.ok && count.listO === 1 && r.missing.length === 0, { r, count });

// A collection that deleted objects after that snapshot: the next push lists again.
store.set('gc/objects', { v: JSON.stringify({ at: now + 1000, deleted: 3 }) });
now += 10 * 60 * 1000;
r = await req('PUT', '/s/dev1', snap(['aaa', 'bbb']));
ok('after a collection deleted something: the listing runs and finds the gap', count.listO === 2 && JSON.stringify(r.missing) === '["bbb"]', { r, count });
now += 10 * 60 * 1000;
r = await req('PUT', '/s/dev1', snap(['aaa', 'bbb']));
ok('...and the push after that skips it again', count.listO === 2, count);

// A collection that deleted nothing never costs a listing.
store.set('gc/objects', { v: JSON.stringify({ at: now + 1000, deleted: 0 }) });
now += 10 * 60 * 1000;
await req('PUT', '/s/dev1', snap(['aaa']));
ok('a collection that deleted nothing does not trigger one', count.listO === 2, count);

// Lease: granted, then renewed early without a write, then taken over after expiry.
const p0 = count.put;
r = await req('POST', '/lease/daily', { device: 'dev1' });
ok('a lease is granted and written once', r.granted === true && count.put === p0 + 1);
now += 60 * 60 * 1000;
r = await req('POST', '/lease/daily', { device: 'dev1' });
ok('the holder asking again an hour later: granted, no rewrite', r.granted === true && count.put === p0 + 1, count);
r = await req('POST', '/lease/daily', { device: 'dev2' });
ok('another device is refused while it is held', r.granted === false && r.holder === 'dev1');
now += 15 * 60 * 60 * 1000;
r = await req('POST', '/lease/daily', { device: 'dev1' });
ok('the holder renews once less than half is left', r.granted === true && count.put === p0 + 2, count);

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
