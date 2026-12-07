// StudyOS's lock worker (V1/workers/studyos-api): nobody may take the lock over,
// guess the password without limit, or read a reset code (security pass
// 2026-12-07). Runs the real worker against an in-memory KV; Formspree stubbed.
'use strict';
const path = require('path');
const { pathToFileURL } = require('url');

(async () => {
  const worker = (await import(pathToFileURL(path.join(__dirname, '..', 'V1', 'workers', 'studyos-api', 'worker.js')).href)).default;
  const kv = new Map();
  const env = { TOKEN_CACHE: {
    async get(k, t) { const v = kv.get(k); return v == null ? null : (t === 'json' ? JSON.parse(v) : v); },
    async put(k, v) { kv.set(k, v); },
    async delete(k) { kv.delete(k); },
  } };
  const mails = [];
  globalThis.fetch = async (u, o) => { if (String(u).includes('formspree.io')) { mails.push(JSON.parse(o.body)); return new Response('{}', { status: 200 }); } throw new Error('no network: ' + u); };
  const call = async (p, body) => { const r = await worker.fetch(new Request('https://w.test' + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ journal: 'studyos_applock', entryId: 'studyos', ...body }) }), env, {}); return { status: r.status, j: await r.json() }; };

  let pass = 0, fail = 0;
  const t = (name, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name, extra ? JSON.stringify(extra) : ''); } };

  t('first password can be set', (await call('/auth/journal/set-lock', { password: 'veda-real-1' })).j.ok === true);
  const takeover = await call('/auth/journal/set-lock', { password: 'attacker' });
  t('a second set-lock without the current password is refused', takeover.status === 409 && !takeover.j.ok, takeover);
  t('the real password still works', (await call('/auth/journal/verify', { password: 'veda-real-1' })).j.ok === true);

  // The page's own change flow: remove with the current password, then set.
  t('change: remove-lock with the current password', (await call('/auth/journal/remove-lock', { password: 'veda-real-1' })).j.ok === true);
  t('change: then set-lock succeeds', (await call('/auth/journal/set-lock', { password: 'veda-real-2' })).j.ok === true);

  for (let i = 0; i < 8; i++) await call('/auth/journal/verify', { password: 'guess' + i });
  const blocked = await call('/auth/journal/verify', { password: 'veda-real-2' });
  t('after 8 wrong guesses even the right password waits (429)', blocked.status === 429 && blocked.j.error === 'throttled', blocked);
  kv.delete('fail:jlock:studyos_applock:studyos');
  for (const k of [...kv.keys()]) if (k.startsWith('fail:')) kv.delete(k);

  const rr = await call('/auth/reset/request', {});
  t('reset request emails the code from the worker', rr.j.ok === true && rr.j.emailed === true && mails.length === 1, rr);
  t('reset request never returns the code', !('code' in rr.j) && !/[A-Z0-9]{6,}/.test(JSON.stringify(rr.j).replace(/"(ok|emailed|error)"/g, '')), rr.j);
  const again = await call('/auth/reset/request', {});
  t('a second reset request within a minute is refused', again.status === 429, again);
  const code = (mails[0].message.match(/is:\s+(\S+)/) || [])[1];
  t('the emailed code resets the password', (await call('/auth/reset/confirm', { code, password: 'veda-new' })).j.ok === true);
  t('the new password works', (await call('/auth/journal/verify', { password: 'veda-new' })).j.ok === true);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL', e && e.stack || e); process.exit(1); });
