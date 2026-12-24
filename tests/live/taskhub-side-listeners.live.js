// TaskHub's side-only listeners (Tony, 2026-12-24): each side's own documents
// attach for the side on screen, and the other side's only on the first switch
// to it. Tony's: Everwell (3 docs), Helios alert cards, his Neo settings,
// OneInbox cards. Veda's: her saved reels (2 docs). Both main documents and the
// shared ones attach at once, as before.
//
// Real index.html (this working copy), fake Firestore (every listener recorded).
// Run: node tests/live/taskhub-side-listeners.live.js   (own browser, closed at the end)
'use strict';
process.env.CDP_PORT = process.env.CDP_PORT || '9489';
const { connect, evalJs, sleep } = require('./cdp.js');
const { firebaseMock } = require('./fake-firebase.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 600) : '')); }
};
const ORIGIN = 'https://anthonyn99.github.io';
const TONY = ['dashboards/everwell_tony', 'dashboards/everwell_prayer', 'dashboards/everwell_workout', 'dashboards/quant_alerts_tony', 'dashboards/neo_tony', 'dashboards/oneinbox/cards'];
const VEDA = ['dashboards/veda_reels', 'dashboards/veda_reels_cfg'];
const BOTH = ['dashboards/main', 'dashboards/vedasdash', 'dashboards/catalyst_debrief'];

async function boot(c, who) {
  await c.send('Storage.clearDataForOrigin', { origin: ORIGIN, storageTypes: 'all' });
  await c.send('Page.navigate', { url: ORIGIN + '/A1/Shared/tni.js' }); await sleep(400);
  await evalJs(c, `localStorage.clear(); sessionStorage.clear(); localStorage.setItem('td6_mainDash','${who}'); localStorage.setItem('td6_lastDash','${who}');
    localStorage.setItem('th_device_id','dev_side1'); localStorage.setItem('a1b_disabled','1'); 1`);
  await c.send('Page.navigate', { url: ORIGIN + '/A1/index.html' });
  let up = false;
  for (let i = 0; i < 120 && !up; i++) { await sleep(500); up = await evalJs(c, "return !!window._fbReady && typeof window._profileGoTony === 'function';"); }
  ok('TaskHub boots (' + who + ' first)', up);
  await evalJs(c, "var l=document.getElementById('th-boot-loader'); if(l) l.remove(); 1");
}
const live = (c) => evalJs(c, 'return JSON.stringify(Array.from(new Set(__fakeFs.listeners.filter(l => !l.dead).map(l => l.path))));').then(JSON.parse);
const has = (paths, list) => list.every((p) => paths.includes(p));
const none = (paths, list) => list.every((p) => !paths.includes(p));

(async () => {
  const c = await connect({ mock: firebaseMock() });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Network.setCacheDisabled', { cacheDisabled: true });
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text || '').slice(0, 300)); });

  console.log('\nStarting on Tony\'s side');
  await boot(c, 'tony');
  await evalJs(c, 'window._profileGoTony(); 1'); await sleep(2500);
  let p = await live(c);
  ok('Tony\'s own documents attach', has(p, TONY), JSON.stringify(p));
  ok('Veda\'s reels do not', none(p, VEDA), JSON.stringify(p));
  ok('both main documents and the shared ones attach', has(p, BOTH), JSON.stringify(p));
  await evalJs(c, 'window._profileGoVeda(); 1'); await sleep(2500);
  p = await live(c);
  ok('switching to Veda attaches her reels', has(p, VEDA), JSON.stringify(p));
  ok('Tony\'s stay attached (a switch back is instant)', has(p, TONY));
  const before = await evalJs(c, 'return __fakeFs.listeners.length;');
  await evalJs(c, 'window._profileGoTony(); 1'); await sleep(1500);
  await evalJs(c, 'window._profileGoVeda(); 1'); await sleep(1500);
  ok('switching back and forth attaches nothing twice', (await evalJs(c, 'return __fakeFs.listeners.length;')) === before,
    String(await evalJs(c, 'return __fakeFs.listeners.length;')) + ' vs ' + before);

  console.log('\nStarting on Veda\'s side');
  await boot(c, 'veda');
  await evalJs(c, 'window._profileGoVeda(); 1'); await sleep(2500);
  p = await live(c);
  ok('Veda\'s reels attach', has(p, VEDA), JSON.stringify(p));
  ok('Tony\'s own documents do not', none(p, TONY), JSON.stringify(p));
  ok('both main documents and the shared ones attach', has(p, BOTH), JSON.stringify(p));
  await evalJs(c, 'window._profileGoTony(); 1'); await sleep(2500);
  p = await live(c);
  ok('switching to Tony attaches his', has(p, TONY), JSON.stringify(p));

  const mine = errs.filter((e) => /side listener|onSnapshot|_thSideOpen|_onSide/.test(e));
  ok('no page errors from the side listeners', !mine.length, mine.join(' | '));
  await c.send('Page.navigate', { url: 'about:blank' });
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
