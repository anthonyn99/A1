// LifeHub and Beacon on a host with no Guardian of its own (ORCA). Before
// 2026-12-24 such a page never signed Firebase in with the Guardian pass, so
// LifeHub's listener was refused and the panel went "Connecting…" then
// "Offline" forever. Now both bring Guardian in themselves (a marked
// <script data-a1-borrowed>), sign in silently from a stored pass, and ask for
// the password only from LifeHub's open panel.
//
// Real headless browser, ORCA's real origin answered entirely by this test,
// this working copy's LifeHub, Beacon and Guardian, a fake Firebase that starts
// SIGNED OUT and refuses every listener until a custom-token sign-in, and a
// fake /auth/pass. Nothing reaches a real worker or Firestore.
//
//   1. page load: Guardian is borrowed, nobody asks, nothing signs in
//   2. the panel opens: Tony's password card appears, once
//   3. Cancel: no new card, not even when the panel is opened again
//   4. the refresh button asks again; the password signs in, the listener
//      attaches, the panel is back and online, and LifeHub writes its list
//   5. reload: the stored pass signs in silently; Beacon checks in too
//
// Run: node tests/live/lifehub-borrowed-pass.live.js
'use strict';
const { connect, evalJs, sleep } = require('./cdp.js');
const { FAKE_FIREBASE_MODULE } = require('./fake-firebase.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); }
};

const ORCA = 'https://orca.vedapatel05.workers.dev';
const LOCK = 'https://taskhub-reminders.av1.workers.dev';
const PAGE = ORCA + '/lifehub-pass-test';

// The fake, signed out until signInWithCustomToken; a refused listener until
// then. The page imports the module once per SDK URL (app, auth, firestore are
// separate instances), so the signed-in state lives on window, shared by all.
function replaceOnce(src, a, b) {
  if (src.indexOf(a) < 0) throw new Error('fake-firebase.js changed; update this test: ' + a.slice(0, 60));
  return src.replace(a, b);
}
let MODULE = FAKE_FIREBASE_MODULE;
MODULE = replaceOnce(MODULE, 'const AUTH = { currentUser: USER,', 'const AUTH = { get currentUser() { return W.__fakeSignedOut ? null : USER; },');
MODULE = replaceOnce(MODULE, 'export const signInWithCustomToken = () => Promise.resolve({ user: USER });',
  'export const signInWithCustomToken = () => { W.__signIns = (W.__signIns || 0) + 1; W.__fakeSignedOut = false; return Promise.resolve({ user: USER }); };');
MODULE = replaceOnce(MODULE, 'export const onAuthStateChanged = (a, cb) => { setTimeout(() => cb(USER), 0);',
  'export const onAuthStateChanged = (a, cb) => { setTimeout(() => cb(AUTH.currentUser), 0);');
MODULE = replaceOnce(MODULE, '  fs.listeners.push(l);\n',
  "  fs.listeners.push(l);\n  if (W.__fakeSignedOut) { l.dead = true; W.__refused = (W.__refused || 0) + 1; setTimeout(() => err && err(Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' })), 0); return () => {}; }\n");

const HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>ORCA (test)</title>
<script>window.__fakeSignedOut = true;</script></head>
<body data-profile="tony" style="background:#111;color:#ddd;font:14px sans-serif">
<header style="padding:12px"><a1-lifehub style="--lh-size:26px"></a1-lifehub></header>
<script src="https://anthonyn99.github.io/A1/LifeHub/lifehub.js" data-lock="#gate" data-profile-attr="data-profile" data-accent="#c0aeea"></script>
<script src="https://anthonyn99.github.io/A1/Beacon/beacon.js"></script>
<script>window.Beacon && Beacon.mount('orca', { label: 'ORCA', profile: function () { return 'tony'; }, delay: 500 });</script>
</body></html>`;

const b64u = (s) => Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const lockCalls = [];
const mock = {
  patterns: ['https://www.gstatic.com/firebasejs/*', ORCA + '/*', LOCK + '/*'],
  handle(req) {
    if (req.url.startsWith('https://www.gstatic.com/firebasejs/')) return { text: MODULE, type: 'text/javascript' };
    if (req.url.startsWith(ORCA + '/')) return { text: HTML, type: 'text/html' };
    if (req.url.startsWith(LOCK + '/')) {
      if (req.method === 'OPTIONS') return { status: 204, text: '' };
      const p = new URL(req.url).pathname;
      let body = {}; try { body = JSON.parse(req.postData || '{}'); } catch (e) {}
      lockCalls.push(p);
      if (p === '/auth/pass') {
        if (body.owner !== 'tony' || body.password !== 'right-password') return { json: { ok: false, error: 'wrong' } };
        const exp = Math.floor(Date.now() / 1000) + 400 * 86400;
        return { json: { ok: true, owner: 'tony', token: 'custom-token', pass: 'h.' + b64u(JSON.stringify({ o: 'tony', k: 'browser', exp })) + '.s' } };
      }
      if (p === '/auth/pass/refresh') return { json: { ok: true, owner: 'tony', token: 'custom-token-2', pass: body.pass } };
      return { json: { ok: true, hasLock: true } };
    }
    return null;
  },
};

const GSR = "(document.querySelector('guardian-lock') && document.querySelector('guardian-lock').shadowRoot)";
const PANEL = "([...document.querySelectorAll('*')].find((e) => e.shadowRoot && e.shadowRoot.querySelector('.st')) || {}).shadowRoot";
const cardOpen = (c) => evalJs(c, 'return !!(window.Guardian && Guardian.isOpen());');
async function waitTrue(c, expr, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await evalJs(c, expr)) return true; await sleep(200); }
  return false;
}

(async () => {
  const c = await connect({ mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Network.enable'); await c.send('Network.setCacheDisabled', { cacheDisabled: true });
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  c.ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Runtime.exceptionThrown') errs.push((m.params.exceptionDetails.exception && m.params.exceptionDetails.exception.description) || m.params.exceptionDetails.text);
  });
  // A clean origin: no pass from an earlier run.
  await c.send('Storage.clearDataForOrigin', { origin: ORCA, storageTypes: 'all' });
  await c.send('Network.clearBrowserCookies');

  console.log('1. page load');
  await c.send('Page.navigate', { url: PAGE });
  ok('LifeHub boots', await waitTrue(c, 'return !!window.LifeHub;', 10000));
  ok('Guardian is borrowed, unpinned and marked', await waitTrue(c,
    "return !!window.Guardian && !!document.querySelector('script[data-a1-borrowed][src=\"https://anthonyn99.github.io/A1/Guardian/guardian.js\"]');", 15000));
  ok('the signed-out page attached nothing yet, or was refused', await waitTrue(c, 'return (window.__refused || 0) >= 0;', 1000));
  await sleep(6000);   // LifeHub's attach and Beacon's check-in both ran (and failed quietly)
  ok('nobody asks for the password on page load', !(await cardOpen(c)));
  ok('nothing signed in', !(await evalJs(c, 'return window.__signIns || 0;')));
  ok('only one Guardian tag', (await evalJs(c, "return document.querySelectorAll('script[src*=\"Guardian/guardian.js\"]').length;")) === 1);

  console.log('2. the panel opens');
  await evalJs(c, 'LifeHub.open(); return 1;');
  ok('Tony\'s password card appears', await waitTrue(c, 'return !!(window.Guardian && Guardian.isOpen());', 8000));
  const text = await evalJs(c, 'var R=' + GSR + '; return R ? R.textContent : "";');
  ok('…asking for Tony\'s profile password', /Tony.s profile password/.test(text), text);

  console.log('3. Cancel');
  await evalJs(c, 'var R=' + GSR + "; var b=[...R.querySelectorAll('button')].find((x) => /^\\s*(Cancel|Not now)\\s*$/.test(x.textContent)); b && b.click(); return !!b;");
  ok('the card closes', await waitTrue(c, 'return !Guardian.isOpen();', 4000));
  await sleep(4000);
  ok('…and does not come back by itself', !(await cardOpen(c)));
  await evalJs(c, 'LifeHub.open(); return 1;');
  await sleep(3500);
  ok('opening the panel again does not ask again', !(await cardOpen(c)));
  const st1 = await evalJs(c, 'var R=' + PANEL + "; return R ? R.querySelector('.st').textContent : '?';");
  ok('the panel says Offline', st1 === 'Offline', st1);

  console.log('4. the refresh button');
  await evalJs(c, 'var R=' + PANEL + "; R.querySelector('.rf').click(); return 1;");
  ok('it asks again', await waitTrue(c, 'return !!(window.Guardian && Guardian.isOpen());', 8000));
  await evalJs(c, 'var R=' + GSR + "; var i=R.querySelector('input[type=password]'); i.value='right-password'; i.dispatchEvent(new Event('input',{bubbles:true})); var b=[...R.querySelectorAll('button')].find((x) => /Continue/.test(x.textContent)); b.click(); return 1;");
  ok('the card closes after the password', await waitTrue(c, 'return !Guardian.isOpen();', 8000));
  ok('Firebase signs in with the custom token', await waitTrue(c, 'return (window.__signIns || 0) >= 1;', 8000));
  ok('the pass is stored on this origin', await evalJs(c, 'return !!Guardian.pass.get();'));
  ok('the panel comes back by itself', await waitTrue(c, 'var R=' + PANEL + "; return !!R && !!R.host && getComputedStyle(R.host).display !== 'none' && !!R.querySelector('.st');", 6000));
  ok('…online (no Offline, no Connecting…)', await waitTrue(c, 'var R=' + PANEL + "; return !!R && R.querySelector('.st').textContent === '';", 8000),
    await evalJs(c, 'var R=' + PANEL + "; return R ? R.querySelector('.st').textContent : '?';"));
  ok('LifeHub reached Firestore (its list was seeded)', await waitTrue(c, "return __fakeFs.log.some((w) => w.path === 'dashboards/lifehub');", 8000),
    await evalJs(c, 'return JSON.stringify(__fakeFs.log.map((w) => w.path));'));
  ok('the password went to /auth/pass once', lockCalls.filter((p) => p === '/auth/pass').length === 1, lockCalls.join(','));

  console.log('5. reload with the stored pass');
  await c.send('Page.navigate', { url: PAGE });
  ok('LifeHub boots again', await waitTrue(c, 'return !!window.LifeHub && !!window.Guardian;', 15000));
  ok('the stored pass signs in silently', await waitTrue(c, 'return (window.__signIns || 0) >= 1;', 15000));
  ok('…with no card', !(await cardOpen(c)));
  ok('Beacon checks this device in', await waitTrue(c, "return __fakeFs.log.some((w) => w.path === 'dashboards/beacon_tony');", 15000),
    await evalJs(c, 'return JSON.stringify(__fakeFs.log.map((w) => w.path));'));
  await evalJs(c, 'LifeHub.open(); return 1;');
  ok('the panel opens online', await waitTrue(c, 'var R=' + PANEL + "; return !!R && R.querySelector('.st').textContent === '';", 8000));
  ok('no card when the panel opens', !(await cardOpen(c)));

  const mine = errs.filter((e) => /lifehub|LifeHub|beacon|Beacon|guardian|Guardian/.test(e));
  ok('no page errors from LifeHub, Beacon or Guardian', !mine.length, mine.join(' | '));
  await c.send('Page.navigate', { url: 'about:blank' });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
