// studyos-api POST /notify: the StudyOS helper on the PC pushes the D2L
// sign-in number to Veda's phone. Runs the real worker.js against an
// in-memory KV and a fake network (Firestore token list + FCM), no secrets.
//
// Run with:  node scripts/test-notify-worker.mjs
import worker from '../workers/studyos-api/worker.js';

let pass = 0, fail = 0;
const t = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name, extra == null ? '' : JSON.stringify(extra)); }
};

const kv = new Map();
const TOKEN_CACHE = {
  async get(k, type) { const v = kv.get(k); return v == null ? null : (type === 'json' ? JSON.parse(v) : v); },
  async put(k, v) { kv.set(k, v); },
};
// A cached Google token, so the worker never signs or calls OAuth here.
kv.set('gat', JSON.stringify({ token: 'tok', expiresAt: Math.floor(Date.now() / 1000) + 3600 }));

const env = {
  REELS_KEY: 'k', TOKEN_CACHE,
  FIREBASE_PROJECT_ID: 'p', FIREBASE_CLIENT_EMAIL: 'e', FIREBASE_PRIVATE_KEY: 'x',
};

let fcm = [];
let tokens = ['phone', 'laptop'];
globalThis.fetch = async (u, o) => {
  u = String(u);
  if (u.includes('/documents/studyos_fcm_tokens')) {
    return new Response(JSON.stringify({ documents: tokens.map(x => ({ fields: { token: { stringValue: x } } })) }));
  }
  if (u.includes('fcm.googleapis.com')) { fcm.push(JSON.parse(o.body).message); return new Response('{}'); }
  throw new Error('no network in this test: ' + u);
};

const call = (body, key = 'k', method = 'POST') => worker.fetch(new Request('https://w/notify', {
  method, headers: { 'Content-Type': 'application/json', ...(key ? { 'X-Reels-Key': key } : {}) },
  body: method === 'POST' ? JSON.stringify(body) : undefined,
}), env);

let r = await call({ title: 'D2L sign-in', body: 'Enter 42 in Microsoft Authenticator' }, null);
t('no key: refused', r.status === 401);
r = await call({ title: 'x' }, 'wrong');
t('wrong key: refused', r.status === 401);
t('nothing sent without the key', fcm.length === 0);

r = await call({ title: 'D2L sign-in', body: 'Enter 42 in Microsoft Authenticator' });
let j = await r.json();
t('sends to every StudyOS device', r.status === 200 && j.sent === 2 && fcm.length === 2, j);
t('the push carries the title and body', fcm[0].data.title === 'D2L sign-in' && fcm[0].data.body === 'Enter 42 in Microsoft Authenticator');

fcm = [];
await call({ title: 'T'.repeat(300), body: 'B'.repeat(900) });
t('title and body are capped', fcm[0].data.title.length === 80 && fcm[0].data.body.length === 200);

r = await call({ body: 'no title' });
t('a title is required', r.status === 400);

for (let i = 0; i < 6; i++) await call({ title: 'flood ' + i });
r = await call({ title: 'one too many' });
t('at most 6 an hour', r.status === 429, r.status);

kv.clear(); kv.set('gat', JSON.stringify({ token: 'tok', expiresAt: Math.floor(Date.now() / 1000) + 3600 }));
tokens = [];
r = await call({ title: 'nobody' });
t('no devices: says so', r.status === 404);

r = await worker.fetch(new Request('https://w/notify', { headers: { 'X-Reels-Key': 'k' } }), env);
t('GET is refused', r.status === 405);

// The reminder cron (sweep 2026-12-23): a token FCM calls unregistered loses its document, once, and the
// next reminder in the same tick skips it. Live devices are untouched.
{
  const deleted = [], sentTo = [];
  const T = 'projects/p/databases/(default)/documents/studyos_fcm_tokens/';
  globalThis.fetch = async (u, o = {}) => {
    u = String(u);
    if (u.endsWith(':runQuery')) {
      const doc = (n) => ({ document: { name: 'projects/p/databases/(default)/documents/studyos_reminders/' + n, fields: { id: { stringValue: n }, title: { stringValue: 'Due ' + n } } } });
      return new Response(JSON.stringify([doc('r1'), doc('r2')]));
    }
    if (u.includes('/documents/studyos_fcm_tokens') && !o.method) {
      return new Response(JSON.stringify({ documents: [{ name: T + 'a', fields: { token: { stringValue: 'live' } } }, { name: T + 'b', fields: { token: { stringValue: 'dead' } } }] }));
    }
    if (u.includes('fcm.googleapis.com')) {
      const m = JSON.parse(o.body).message; sentTo.push(m.token);
      if (m.token === 'dead') return new Response(JSON.stringify({ error: { message: 'Requested entity was not found.', status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }), { status: 404 });
      return new Response('{}');
    }
    if (o.method === 'DELETE') { deleted.push(u); return new Response('{}'); }
    throw new Error('no network in this test: ' + u);
  };
  let waits = [];
  await worker.scheduled({}, env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  t('a dead token is tried once, then skipped', sentTo.filter((x) => x === 'dead').length === 1 && sentTo.filter((x) => x === 'live').length === 2, sentTo);
  t('its document is deleted, the live one kept', deleted.some((u) => u.endsWith('studyos_fcm_tokens/b')) && !deleted.some((u) => u.endsWith('studyos_fcm_tokens/a')), deleted);
  t('both reminders are deleted once handled', deleted.filter((u) => /studyos_reminders\/r[12]$/.test(u)).length === 2, deleted);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
