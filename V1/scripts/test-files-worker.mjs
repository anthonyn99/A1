// studyos-files Worker: DELETE must free every part of a file, with or without
// its manifest. A removed video kept its storage because the old delete found
// parts only through the manifest, which an interrupted or cancelled upload
// never wrote (2026-09-30). Runs the real worker.js against an in-memory KV.
import worker from '../workers/studyos-files/worker.js';

// Listing and DELETE need an App Check token (security pass 2026-12-07). The
// test signs its own with a throwaway RSA key and serves that key as the JWKS,
// so the worker's real verifier runs end to end with no network.
const kp = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', kp.publicKey)), kid: 'test' };
globalThis.fetch = async (u) => { if (String(u).includes('firebaseappcheck.googleapis.com/v1/jwks')) return new Response(JSON.stringify({ keys: [jwk] })); throw new Error('no network in this test: ' + u); };
const b64u = (b) => Buffer.from(b).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const h64 = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'test' }));
const p64 = b64u(JSON.stringify({ iss: 'https://firebaseappcheck.googleapis.com/982539604706', aud: ['projects/982539604706'], iat: now, exp: now + 600 }));
const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', kp.privateKey, new TextEncoder().encode(h64 + '.' + p64));
const AC = { 'X-Firebase-AppCheck': h64 + '.' + p64 + '.' + b64u(new Uint8Array(sig)) };

let pass = 0, fail = 0;
const t = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name, extra == null ? '' : JSON.stringify(extra)); }
};

function memKV() {
  const m = new Map();
  return {
    m,
    async put(k, v, o) { m.set(k, { v, meta: (o && o.metadata) || null }); },
    async get(k) { const e = m.get(k); return e ? e.v : null; },
    async getWithMetadata(k) { const e = m.get(k); return e ? { value: e.v, metadata: e.meta } : { value: null, metadata: null }; },
    async delete(k) { m.delete(k); },
    async list({ prefix = '', cursor, limit = 1000 } = {}) {
      const all = [...m.keys()].filter(k => k.startsWith(prefix)).sort();
      const start = cursor ? Number(cursor) : 0;
      const page = all.slice(start, start + limit);
      const done = start + limit >= all.length;
      return { keys: page.map(name => ({ name, metadata: m.get(name).meta })), list_complete: done, cursor: done ? undefined : String(start + limit) };
    },
  };
}
const raw = (env, method, path, body, headers) =>
  worker.fetch(new Request('https://w.test' + path, { method, body, headers }), env);
const call = (env, method, path, body, headers) => raw(env, method, path, body, { ...AC, ...(headers || {}) });
const bytes = n => new Uint8Array(n).fill(7);

const env = { FILES: memKV() };

console.log('\nstrangers cannot list or delete');
{
  // With the pass key set (as on Veda's account), a DELETE also needs the Guardian pass.
  const penv = { FILES: memKV(), PASS_SECRET: 'test-secret' };
  await penv.FILES.put('sf_keep', 'x');
  const r1 = await raw(penv, 'DELETE', '/f/sf_keep', undefined, { ...AC });
  t('DELETE with App Check but no pass is 401 when the pass key is set', r1.status === 401 && penv.FILES.m.has('sf_keep'), r1.status);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('test-secret'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const pb = b64u(JSON.stringify({ o: 'veda', v: 1, iat: now, exp: now + 600 }));
  const ps = b64u(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode('a1p.' + pb))));
  const r2 = await raw(penv, 'DELETE', '/f/sf_keep', undefined, { ...AC, 'X-A1-Pass': 'a1p.' + pb + '.' + ps });
  t('...and goes through with a valid pass', r2.ok && !penv.FILES.m.has('sf_keep'), r2.status);
}
await call(env, 'PUT', '/f/sf_gate', bytes(2));
t('GET /keys without App Check is 401', (await raw(env, 'GET', '/keys')).status === 401);
t('GET /usage without App Check is 401', (await raw(env, 'GET', '/usage')).status === 401);
t('DELETE without App Check is 401', (await raw(env, 'DELETE', '/f/sf_gate')).status === 401 && env.FILES.m.has('sf_gate'));
t('a forged signature is 401', (await raw(env, 'GET', '/keys', null, { 'X-Firebase-AppCheck': AC['X-Firebase-AppCheck'].slice(0, -6) + 'AAAAAA' })).status === 401);
t('reading one file by key stays open (PC harvester)', (await raw(env, 'GET', '/f/sf_gate')).status === 200);
t('the reel_ thumbnail listing stays open', (await raw(env, 'GET', '/keys?prefix=reel_')).status === 200);
await call(env, 'DELETE', '/f/sf_gate');

console.log('\nparts with NO manifest (upload stopped or was cancelled)');
for (let i = 0; i < 3; i++) await call(env, 'PUT', '/p/sf_vid/' + i, bytes(10));
t('three orphan parts stored', [...env.FILES.m.keys()].filter(k => k.startsWith('sf_vid__p')).length === 3);
let r = await (await call(env, 'DELETE', '/f/sf_vid')).json();
t('DELETE reports the parts it removed', r.ok && r.parts === 3, r);
t('no part is left', ![...env.FILES.m.keys()].some(k => k.startsWith('sf_vid')), [...env.FILES.m.keys()]);

console.log('\na normal chunked file');
for (let i = 0; i < 2; i++) await call(env, 'PUT', '/p/sf_big/' + i, bytes(10));
await call(env, 'PUT', '/m/sf_big', JSON.stringify({ parts: 2, size: 20, type: 'video/mp4', name: 'v.mp4' }));
t('it downloads whole before the delete', (await (await call(env, 'GET', '/f/sf_big')).arrayBuffer()).byteLength === 20);
r = await (await call(env, 'DELETE', '/f/sf_big')).json();
t('manifest and parts all go', r.parts === 2 && ![...env.FILES.m.keys()].some(k => k.startsWith('sf_big')), [...env.FILES.m.keys()]);

console.log('\nneighbours are untouched');
await call(env, 'PUT', '/f/sf_x__p3x', bytes(5), { 'Content-Type': 'application/pdf' });   // a real file whose name looks like a part
await call(env, 'PUT', '/p/sf_other/0', bytes(5));
await call(env, 'PUT', '/f/sf_x', bytes(5));
await call(env, 'PUT', '/p/sf_x/0', bytes(5));
r = await (await call(env, 'DELETE', '/f/sf_x')).json();
t('the deleted file and its part are gone', !env.FILES.m.has('sf_x') && !env.FILES.m.has('sf_x__p0'));
t('a file named like a part survives', env.FILES.m.has('sf_x__p3x'));
t("another file's parts survive", env.FILES.m.has('sf_other__p0'));

console.log('\nGET /keys lists StudyOS files, parts folded in, no bodies');
await call(env, 'PUT', '/p/sf_k/0', bytes(4));
await call(env, 'PUT', '/p/sf_k/1', bytes(6));
await call(env, 'PUT', '/f/reel_abc', bytes(3), { 'Content-Type': 'image/jpeg' });
const keys = await (await call(env, 'GET', '/keys')).json();
const k = (keys.files || []).find(f => f.id === 'sf_k');
t('a manifest-less file shows up with its parts', k && k.parts === 2 && k.bytes === 10 && k.manifest === false, keys);
t('non-StudyOS keys are not listed', !(keys.files || []).some(f => !f.id.startsWith('sf_')), keys);
t('no body is returned', !JSON.stringify(keys).includes('7,7'));
const rk = await (await call(env, 'GET', '/keys?prefix=reel_')).json();
t('?prefix=reel_ lists only reel thumbnails', (rk.files || []).length === 1 && rk.files[0].id === 'reel_abc' && rk.files[0].bytes === 3, rk);
const bad = await (await call(env, 'GET', '/keys?prefix=')).json();
t('any other prefix falls back to StudyOS files (sf_)', !(bad.files || []).some(f => !f.id.startsWith('sf_')), bad);
await call(env, 'DELETE', '/f/sf_k');

console.log('\nusage drops after a delete');
const u = await (await call(env, 'GET', '/usage')).json();
t('usage counts only what is left', u.bytes === 13, u);   // sf_x__p3x 5 + sf_other part 5 + reel_abc 3

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
