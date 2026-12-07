// Harness: load worker.js, expose handleAuth, and assert the auth-flow fixes
// against a fake KV and a fake mailer. No network, no Cloudflare.
import { readFileSync, writeFileSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';

const SP = mkdtempSync(join(tmpdir(), 'authtest-'));
let src = readFileSync(new URL('../workers/taskhub-reminders/worker.js', import.meta.url), 'utf8');
src = src.replace(/^export default \{[\s\S]*?\n\};/m, '');
src += '\nexport { handleAuth };\n';
writeFileSync(SP + '/_w.mjs', src);

// The stub has to understand every provider shape, because which one is used
// is exactly what these tests are about. Brevo nests the recipient and calls
// the body `textContent`; Formspree puts both at the top level.
const MAILS = [];
globalThis.fetch = async (url, opts) => {
  const body = JSON.parse(opts.body);
  const brevo = String(url).includes('brevo');
  MAILS.push({
    url,
    to: brevo ? body.to[0].email : body.email,
    subject: body.subject || body._subject,
    message: brevo ? body.textContent : body.message,
  });
  return { ok: true, status: 201, text: async () => '{"messageId":"stub"}', json: async () => ({ ok: true }) };
};

const { handleAuth } = await import(pathToFileURL(SP + '/_w.mjs').href);

const store = new Map();
const KV = {
  get: async (k, t) => { const v = store.get(k); return v == null ? null : (t === 'json' ? JSON.parse(v) : v); },
  put: async (k, v) => { store.set(k, v); },
  delete: async (k) => { store.delete(k); },
};
// The default env has a REAL server-side sender configured, because that is the
// state worth protecting: the code stays inside the worker and the reply says
// only that it was sent. `envRelay` is the same worker with no provider — the
// state the suite actually ships in until a key is set — where the worker hands
// the page an envelope to post instead, since Formspree files worker-sent mail
// as spam. Both are exercised below; they are different contracts.
const env = { AUTH_SETUP_KEY: 'testkey', BREVO_API_KEY: 'stub', TOKEN_CACHE: KV };
const envRelay = { AUTH_SETUP_KEY: 'testkey', TOKEN_CACHE: KV };

const callWith = (e) => async (path, body) => {
  const res = await handleAuth(path, { method: 'POST', json: async () => body }, e, 'x');
  return { status: res.status, body: JSON.parse(await res.text()) };
};
const call = callWith(env);
const callRelay = callWith(envRelay);

let pass = 0, fail = 0;
const t = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); }
};
const J = { journal: 'applock', entryId: 'veda_links' };
let r;

console.log('\n1. set-lock / takeover');
r = await call('/auth/journal/set-lock', { ...J, password: 'realpw', hint: 'the usual' });
t('first lock succeeds (no record yet)', r.body.ok === true, r.body);
r = await call('/auth/journal/set-lock', { ...J, password: 'attacker' });
t('BLOCKS blind overwrite (the takeover hole)', r.status === 403 && r.body.error === 'needs-current', r.body);
r = await call('/auth/journal/verify', { ...J, password: 'realpw' });
t('original password still works after attempt', r.body.ok === true, r.body);
r = await call('/auth/journal/set-lock', { ...J, password: 'newpw', current: 'realpw' });
t('overwrite WITH current password succeeds', r.body.ok === true, r.body);
r = await call('/auth/journal/verify', { ...J, password: 'newpw' });
t('new password active', r.body.ok === true, r.body);

console.log('\n1b. status carries a password fingerprint that moves with the password');
{
  const VJ = { journal: 'applock', entryId: 'tony_magi_vertest' };
  r = await call('/auth/journal/status', VJ);
  t('no lock -> no ver', r.body.noLock === true && r.body.ver === null, r.body);
  await call('/auth/journal/set-lock', { ...VJ, password: 'one' });
  const v1 = (await call('/auth/journal/status', VJ)).body.ver;
  t('a lock has a ver', typeof v1 === 'string' && v1.length === 16, v1);
  t('ver is stable while the password is', (await call('/auth/journal/status', VJ)).body.ver === v1);
  await call('/auth/journal/verify', { ...VJ, password: 'one' });
  t('a verify does not move it', (await call('/auth/journal/status', VJ)).body.ver === v1);
  await call('/auth/journal/set-lock', { ...VJ, password: 'two', current: 'one' });
  const v2 = (await call('/auth/journal/status', VJ)).body.ver;
  t('a change moves it', typeof v2 === 'string' && v2 !== v1, [v1, v2]);
  await call('/auth/journal/remove-lock', { ...VJ, password: 'two' });
  await call('/auth/journal/set-lock', { ...VJ, password: 'two' });
  t("remove + set (the apps' change flow) moves it too", (await call('/auth/journal/status', VJ)).body.ver !== v2);
}

console.log('\n1c. status-many (Guardian) reports every lock in one call, writes nothing');
{
  const A = { journal: 'applock', entryId: 'gd_many_a' }, B = { journal: 'tj', entryId: 'gd_many_b' };
  await call('/auth/journal/set-lock', { ...A, password: 'x' });
  const single = (await call('/auth/journal/status', A)).body.ver;
  const before = store.size;
  r = await call('/auth/journal/status-many', { locks: [A, B, { journal: 'applock' }] });
  t('ok', r.body.ok === true, r.body);
  t('locked entry carries the same ver as /status', r.body.locks['applock:gd_many_a'].hasLock === true && r.body.locks['applock:gd_many_a'].ver === single, r.body);
  t('missing entry reports no lock', r.body.locks['tj:gd_many_b'].hasLock === false && r.body.locks['tj:gd_many_b'].ver === null, r.body);
  t('malformed entries are skipped', Object.keys(r.body.locks).length === 2, r.body);
  t('zero KV writes', store.size === before, [before, store.size]);
  r = await call('/auth/journal/status-many', {});
  t('no list -> 400', r.status === 400, r);
}

console.log('\n2. legacy change flow (verify -> remove -> set) still works');
r = await call('/auth/journal/remove-lock', { ...J, password: 'newpw' });
t('remove-lock with correct pw', r.body.ok === true, r.body);
r = await call('/auth/journal/set-lock', { ...J, password: 'rotated', hint: 'h' });
t('set-lock after remove (no record) — unchanged for every app', r.body.ok === true, r.body);

console.log('\n3. reset flow, with a server-side sender: the code never leaves the worker');
MAILS.length = 0;
r = await call('/auth/reset/request', { ...J, appName: 'Links', label: 'Links' });
t('response carries NO code', r.body.code === undefined, r.body);
t('response carries NO relay either', r.body.relay === undefined, r.body);
t('response says emailed, and names the provider', r.body.ok === true && r.body.emailed === true && r.body.via === 'brevo', r.body);
t('sent via Brevo, not Formspree', MAILS[0] && String(MAILS[0].url).includes('brevo'), MAILS[0] && MAILS[0].url);
t('mail routed to Veda by entry id, not by caller', MAILS[0] && MAILS[0].to === 'vedaapatel1605@gmail.com', MAILS[0] && MAILS[0].to);
const code = (MAILS[0].message.match(/\n    ([A-Z0-9]{6})\n/) || [])[1];
t('code present in the EMAIL only', !!code, MAILS[0].message.slice(0, 90));
r = await call('/auth/reset/confirm', { ...J, code: 'WRONGX', password: 'x' });
t('wrong code rejected', r.body.ok === false, r.body);
r = await call('/auth/reset/confirm', { ...J, code, password: 'afterreset' });
t('emailed code completes the reset', r.body.ok === true, r.body);
r = await call('/auth/journal/verify', { ...J, password: 'afterreset' });
t('password changed by reset', r.body.ok === true, r.body);

console.log('\n3b. reset flow with NO server-side sender: the page is asked to post it');
// This is the state the suite ships in until BREVO_API_KEY is set. The worker
// cannot deliver (Formspree files anything a Worker posts as spam), so it hands
// the page a ready-made envelope. The code IS in that envelope — a real and
// deliberate weakening, taken because a reset nobody receives is not security,
// it is a lockout. Setting a provider key removes it with no client change.
MAILS.length = 0;
const RJ = { journal: 'applock', entryId: 'veda_links_relay' };
await callRelay('/auth/journal/set-lock', { ...RJ, password: 'p', hint: 'h' });
r = await callRelay('/auth/reset/request', { ...RJ, appName: 'Links', label: 'Links', owner: 'veda' });
t('request still succeeds', r.body.ok === true, r.body);
t('worker sent nothing itself', MAILS.length === 0, MAILS);
t('an envelope is returned for the page to post', !!(r.body.relay && r.body.relay.form), r.body);
t('addressed to Veda, chosen by the worker not the caller',
  r.body.relay && r.body.relay.email === 'vedaapatel1605@gmail.com', r.body.relay);
t('and to Veda\'s form, not Tony\'s',
  r.body.relay && r.body.relay.form.includes('xzdlwaqg'), r.body.relay);
const relayCode = (((r.body.relay || {}).message || '').match(/\n    ([A-Z0-9]{6})\n/) || [])[1];
t('the envelope carries the code (the accepted tradeoff)', !!relayCode, r.body.relay);
r = await callRelay('/auth/reset/confirm', { ...RJ, code: relayCode, password: 'viarelay' });
t('that code completes the reset', r.body.ok === true, r.body);
r = await callRelay('/auth/journal/verify', { ...RJ, password: 'viarelay' });
t('password really changed', r.body.ok === true, r.body);

console.log('\n3c. the hint takes the same two paths');
MAILS.length = 0;
r = await callRelay('/auth/journal/hint', { ...RJ, appName: 'Links', label: 'Links', owner: 'veda' });
t('no sender configured -> envelope, nothing sent', MAILS.length === 0 && !!(r.body.relay), r.body);
MAILS.length = 0;
r = await call('/auth/journal/hint', { ...RJ, appName: 'Links', label: 'Links', owner: 'veda' });
t('sender configured -> worker sends it, no envelope',
  MAILS.length === 1 && r.body.emailed === true && r.body.relay === undefined, r.body);

console.log('\n4. hint no longer readable by a stranger');
MAILS.length = 0;
await call('/auth/journal/set-lock', { journal: 'applock', entryId: 'tony_taskhub', password: 'p', hint: 'SECRET-HINT' });
r = await call('/auth/journal/hint', { journal: 'applock', entryId: 'tony_taskhub', appName: 'TaskHub' });
t('hint text NOT in response', JSON.stringify(r.body).includes('SECRET-HINT') === false, r.body);
t('hint mailed to Tony instead', MAILS[0] && MAILS[0].to === 'anthonypn99@gmail.com' && MAILS[0].message.includes('SECRET-HINT'), MAILS[0] && MAILS[0].to);

console.log('\n5. online guessing is throttled');
const G = { journal: 'applock', entryId: 'throttleme' };
await call('/auth/journal/set-lock', { ...G, password: 'correct' });
let blocked = 0;
for (let i = 0; i < 12; i++) {
  const rr = await call('/auth/journal/verify', { ...G, password: 'guess' + i });
  if (rr.status === 429) blocked++;
}
t('lockout kicks in during 12 wrong guesses', blocked > 0, { blocked });
r = await call('/auth/journal/verify', { ...G, password: 'correct' });
t('correct password also blocked while locked out', r.status === 429, r.body);
r = await call('/auth/reset/request', { ...G, appName: 'X' });
t('reset still reachable while password is locked out', r.body.ok === true, r.body);

console.log('\n6. owner routing — every Veda lock must reach Veda');
const route = async (body) => {
  MAILS.length = 0;
  // setupKey: a profile lock (profile_tony/veda) mints Guardian passes, so
  // creating one takes a pass or the operator's key.
  await call('/auth/journal/set-lock', { ...body, password: 'p', hint: 'h', setupKey: 'testkey' });
  await call('/auth/journal/hint', { ...body, appName: 'X' });
  return MAILS[0] && MAILS[0].to;
};
const VEDA = 'vedaapatel1605@gmail.com', TONY = 'anthonypn99@gmail.com';
t('bj — Veda journal, random entry id', await route({ journal: 'bj', entryId: 'ent_9f3a' }) === VEDA);
t('tj — Tony journal, random entry id', await route({ journal: 'tj', entryId: 'ent_7c2b' }) === TONY);
t('applock veda_links', await route({ journal: 'applock', entryId: 'veda_links' }) === VEDA);
t('applock veda_gita', await route({ journal: 'applock', entryId: 'veda_gita' }) === VEDA);
t('applock veda_taskhub', await route({ journal: 'applock', entryId: 'veda_taskhub' }) === VEDA);
t('applock veda_journal', await route({ journal: 'applock', entryId: 'veda_journal' }) === VEDA);
t('applock veda_shield', await route({ journal: 'applock', entryId: 'veda_shield' }) === VEDA);
t('applock profile_veda', await route({ journal: 'applock', entryId: 'profile_veda' }) === VEDA);
t('applock tony_taskhub', await route({ journal: 'applock', entryId: 'tony_taskhub' }) === TONY);
t('mylist profile_veda', await route({ journal: 'mylist', entryId: 'profile_veda' }) === VEDA);
t('mylist profile_tony', await route({ journal: 'mylist', entryId: 'profile_tony' }) === TONY);
t('explicit owner:veda overrides journal', await route({ journal: 'tj', entryId: 'x1', owner: 'veda' }) === VEDA);

// Warden (warden.html + the Warden Launcher). It passes owner:'veda' explicitly
// on every app-lock call rather than relying on the entryId-contains-"veda"
// fallback, so that renaming the entry later cannot silently redirect her reset
// codes and password hints to Tony's inbox.
t('applock veda_warden_standalone', await route({ journal: 'applock', entryId: 'veda_warden_standalone' }) === VEDA);
t('warden passes owner explicitly', await route({ journal: 'applock', entryId: 'veda_warden_standalone', owner: 'veda' }) === VEDA);
t('warden owner survives an entryId with no "veda" in it',
  await route({ journal: 'applock', entryId: 'warden_standalone', owner: 'veda' }) === VEDA);
t('a warden entryId without owner and without "veda" still falls back to Tony',
  await route({ journal: 'applock', entryId: 'warden_standalone' }) === TONY);

// Profile passwords live under their own key (profilepw:<who>), seeded through
// the setup endpoint rather than set-lock.
MAILS.length = 0;
await call('/auth/profile/setup', { profile: 'veda', password: 'p', key: 'testkey' });
r = await call('/auth/reset/request', { profile: 'veda', appName: 'Profile' });
t('profile:veda reset mails Veda', MAILS[0] && MAILS[0].to === VEDA, [r.body, MAILS[0] && MAILS[0].to]);
MAILS.length = 0;
await call('/auth/profile/setup', { profile: 'tony', password: 'p', key: 'testkey' });
r = await call('/auth/reset/request', { profile: 'tony', appName: 'Profile' });
t('profile:tony reset mails Tony', MAILS[0] && MAILS[0].to === TONY, [r.body, MAILS[0] && MAILS[0].to]);

console.log('\n' + (fail ? 'FAILED ' + fail + ' of ' : 'ALL PASSED — ') + (pass + fail) + ' assertions');
process.exit(fail ? 1 : 0);
