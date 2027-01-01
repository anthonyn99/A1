// Insight ▸ Recurring: removing a charge by hand and bringing it back from
// Removed (Tony, 2027-01-01). Firebase is a fake that KEEPS what is written, in
// localStorage, with Firestore's real merge rule (maps merge key by key, arrays
// are replaced), so a reload shows what another device would. Nothing leaves
// the machine.
//
// Run:    node tests/live/insight-recurring.live.js
// Shots:  add --shots <label>
'use strict';
process.env.CDP_ALLOW_FONTS = '1';
const fs = require('fs');
const { connect, evalJs, sleep, shotPath } = require('./cdp.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra).slice(0, 400) : '')); }
};
const SHOTS = process.argv[2] === '--shots' ? (process.argv[3] || 'insight-rec') : null;
const ORIGIN = 'https://anthonyn99.github.io';
const EL = 'dashboards/insight/meta/expenselog';

const daysAgo = (n) => { const d = new Date(Date.now() - n * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const PLAID = [];
const bill = (name, amount, days) => days.forEach((n) => PLAID.push({ id: name + n, merchant: name, name, amount, date: daysAgo(n), account_id: 'a1' }));
bill('Spotify', 7.61, [20, 50, 80]);
bill('Paramount Accept Vasafit', 9.99, [11, 41, 71]);
bill('Great Clips', 38, [30, 212]);
bill('Crunchyroll', 9.49, [50, 80, 110]);          // missing: shows the prompt
const SEED = {
  'dashboards/insight': { lastSyncAt: Date.now() - 3600e3, env: 'production' },
  'dashboards/insight/plaid_transactions': PLAID,
  'dashboards/insight/accounts': [],
  [EL]: { recurring: [{ id: 'r1', name: 'Rent', monthly: 1400, annual: null, notes: 'Due on the 1st' }, { id: 'r2', name: 'Phone plan', monthly: 45, annual: null, notes: null }],
    recurringState: {}, recurringOrder: [], cash: 120 },
  'dashboards/insight/meta/prefs': {},
};
const FB = `
const DB = JSON.parse(localStorage.getItem('__fs') || 'null') || ${JSON.stringify(SEED)};
const keep = () => localStorage.setItem('__fs', JSON.stringify(DB));
const isMap = (v) => v && typeof v === 'object' && !Array.isArray(v);
const merge = (a, b) => { for (const k in b) { if (isMap(b[k]) && isMap(a[k])) merge(a[k], b[k]); else a[k] = JSON.parse(JSON.stringify(b[k])); } return a; };
const subs = [];
window.__db = DB;
export const initializeApp = () => ({});
const U = { uid: 'a1-tony', isAnonymous: false };
export const getAuth = () => ({ currentUser: U });
export const signInWithCustomToken = () => Promise.resolve({ user: U });
export const onAuthStateChanged = (a, cb) => { setTimeout(() => cb(U), 0); return () => {}; };
export const initializeAppCheck = () => ({});
export class ReCaptchaV3Provider {}
export const initializeFirestore = () => ({});
export const memoryLocalCache = () => ({});
export const doc = (db, ...p) => ({ path: p.join('/'), kind: 'doc' });
export const collection = (db, ...p) => ({ path: p.join('/'), kind: 'col' });
export const query = (c) => c;
export const orderBy = () => ({});
export const limit = () => ({});
export const where = () => ({});
const snap = (ref) => { const v = JSON.parse(JSON.stringify(DB[ref.path] || null)); return ref.kind === 'col'
  ? { docs: (v || []).map((d) => ({ id: d.id, data: () => d })), docChanges: () => (v || []).map((d) => ({ type: 'added', doc: { id: d.id, data: () => d } })) }
  : { exists: () => !!v, data: () => v }; };
export const getDoc = (ref) => Promise.resolve(snap(ref));
export const getDocs = (ref) => Promise.resolve(snap(ref));
export const getCountFromServer = (ref) => Promise.resolve({ data: () => ({ count: (DB[ref.path] || []).length }) });
const fire = (ref) => subs.filter((s) => s.ref.path === ref.path).forEach((s) => s.cb(snap(ref)));
export const setDoc = async (ref, data, o) => {
  window.__writes = (window.__writes || 0) + 1;
  await new Promise((r) => setTimeout(r, 20));
  if (window.__failWrites) { fire(ref); throw new Error('permission-denied'); }
  DB[ref.path] = o && o.merge ? merge(DB[ref.path] || {}, data) : data; keep(); fire(ref);
};
export const deleteDoc = () => Promise.resolve();
export const writeBatch = () => ({ set() {}, delete() {}, commit: () => Promise.resolve() });
// The Recurring doc can be held back (__slowEl) to act before it has loaded.
export const onSnapshot = (ref, cb) => { const s = { ref, cb }; subs.push(s);
  setTimeout(() => cb(snap(ref)), ref.path === '${EL}' && localStorage.getItem('__slowEl') ? 6000 : 30);
  return () => subs.splice(subs.indexOf(s), 1); };
`;
const mock = {
  patterns: ['https://insight-api.av1.workers.dev/*', 'https://taskhub-reminders.av1.workers.dev/*', 'https://cdn.plaid.com/*'],
  handle(req) {
    if (req.url.startsWith('https://www.gstatic.com/firebasejs/')) return { text: FB, type: 'text/javascript' };
    if (req.url.startsWith('https://cdn.plaid.com/')) return { text: '', type: 'text/javascript' };
    if (!/^https:\/\/(insight-api|taskhub-reminders)\.av1\.workers\.dev/.test(req.url)) return null;
    if (req.method === 'OPTIONS') return { status: 204, json: null };
    return { json: { ok: true, items: [] } };
  },
};

(async () => {
  const c = await connect({ mock });
  const js = (s) => evalJs(c, s);
  const J = async (s) => JSON.parse(await js(`return JSON.stringify(${s});`));
  const size = async (w, h, mobile) => {
    await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile });
    await c.send('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: mobile ? 5 : 0 });
  };
  const open = async () => {
    await c.send('Page.navigate', { url: ORIGIN + '/A1/insight.html' }); await sleep(2200);
    await js("document.querySelector('#nav .tab[data-view=recurring]').click(); 1"); await sleep(300);
  };
  const fresh = async (slow) => {
    await c.send('Page.navigate', { url: ORIGIN + '/A1/insight.html?blank' }); await sleep(800);
    await js(`localStorage.clear(); indexedDB.deleteDatabase('insight_cache'); localStorage.setItem('insight_lock_session', JSON.stringify({token:'test'}));${slow ? "localStorage.setItem('__slowEl','1');" : ''} 1`);
    await open();
  };
  // A real press at the middle of the element, so a covered button fails.
  const press = async (expr) => {
    await js(`(${expr}).scrollIntoView({block:'center'}); 1`); await sleep(200);
    const p = await J(`(()=>{const b=(${expr}).getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2}})()`);
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...p });
    await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...p, button: 'left', clickCount: 1 });
    await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...p, button: 'left', clickCount: 1 });
    await sleep(450);
  };
  const row = (list, name) => `[...document.querySelectorAll('${list} .txrow')].find(r=>r.querySelector('.txname').textContent===${JSON.stringify(name)})`;
  const btn = (list, name, act) => `${row(list, name)}.querySelector('[data-act=${act}]')`;
  const names = (list) => J(`[...document.querySelectorAll('${list} .txname')].map(e=>e.textContent).sort()`);
  const isOpen = (id) => J(`document.getElementById('${id}').classList.contains('open')`);
  const total = () => js("return document.getElementById('recMo').textContent;");
  const trashLabel = () => J("document.getElementById('trashBtn').hidden ? null : document.getElementById('trashBtn').textContent.trim()");
  const saved = () => J(`window.__db['${EL}']`);
  const shot = async (name) => { if (!SHOTS) return; const r = await c.send('Page.captureScreenshot', { format: 'png' }); const f = shotPath(SHOTS + '-' + name); fs.writeFileSync(f, Buffer.from(r.result.data, 'base64')); console.log('shot', f); };
  const yes = "document.getElementById('cYes')", no = "document.getElementById('cNo')", bin = "document.getElementById('trashBtn')";

  await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Network.enable');
  await c.send('Network.setCacheDisabled', { cacheDisabled: true });
  await c.send('Network.setBypassServiceWorker', { bypass: true });
  await c.send('Emulation.setFocusEmulationEnabled', { enabled: true });

  console.log('Great Clips');
  await size(1280, 900, false); await fresh();
  ok('it is out of the list, the others stay', JSON.stringify(await names('#recAuto')) === '["Crunchyroll","Paramount Accept Vasafit","Spotify"]', await names('#recAuto'));
  ok('it is out of the totals', (await total()) === '$1,472.09', await total());
  ok('Removed (1) is there', (await trashLabel()) === 'Removed (1)', await trashLabel());
  await shot('desktop');
  await press(bin);
  ok('Removed opens and lists it', (await isOpen('trashModal')) && (await names('#trashList'))[0] === 'Great Clips');
  await press(btn('#trashList', 'Great Clips', 'restore'));
  ok('Restore brings it back', (await names('#recAuto')).includes('Great Clips') && (await total()) === '$1,478.42', await total());
  ok('an empty Removed closes and its button goes', !(await isOpen('trashModal')) && (await trashLabel()) === null);
  await open();
  ok('restored sticks after a reload', (await names('#recAuto')).includes('Great Clips') && (await trashLabel()) === null);

  console.log('remove by hand');
  await press(btn('#recAuto', 'Spotify', 'trash'));
  ok('it asks first', (await isOpen('confirmModal')) && /Spotify/.test(await js("return document.getElementById('cMsg').textContent;")));
  await press(no);
  ok('Cancel keeps it', (await names('#recAuto')).includes('Spotify'));
  await press(btn('#recAuto', 'Spotify', 'trash')); await press(yes);
  ok('Remove takes it out of list and totals', !(await names('#recAuto')).includes('Spotify') && (await total()) === '$1,470.81', await total());
  // A new charge must not bring a removed bill back.
  await js(`window.__db['dashboards/insight/plaid_transactions'].push({id:'sp-new',merchant:'Spotify',name:'Spotify',amount:7.61,date:'${daysAgo(-1)}',account_id:'a1'}); localStorage.setItem('__fs', JSON.stringify(window.__db)); indexedDB.deleteDatabase('insight_cache'); 1`);
  await open();
  ok('a later charge does not bring it back', !(await names('#recAuto')).includes('Spotify') && (await trashLabel()) === 'Removed (1)', await names('#recAuto'));
  await press(bin); await press(btn('#trashList', 'Spotify', 'restore')); await open();
  ok('restored after a reload', (await names('#recAuto')).includes('Spotify'));
  await press(btn('#recAuto', 'Spotify', 'trash')); await press(yes); await open();
  ok('it can be removed again', !(await names('#recAuto')).includes('Spotify') && (await trashLabel()) === 'Removed (1)');

  console.log('missing bill');
  await press(btn('#recAuto', 'Crunchyroll', 'dismiss'));
  ok('"No, remove" goes to Removed too', !(await names('#recAuto')).includes('Crunchyroll') && (await trashLabel()) === 'Removed (2)', await trashLabel());
  await press(bin);
  ok('and says it returns if charged again', /returns if charged again/.test(await js(`return (${row('#trashList', 'Crunchyroll')}).textContent;`)));
  await press(btn('#trashList', 'Crunchyroll', 'restore'));
  ok('restoring one keeps the popup open for the rest', (await isOpen('trashModal')) && (await names('#trashList')).join() === 'Spotify');
  await press("document.getElementById('trashClose')");
  ok('Close closes it', !(await isOpen('trashModal')));
  await open();
  ok('it is back, tracked', /tracking/.test(await js(`return (${row('#recAuto', 'Crunchyroll')}).textContent;`)));

  console.log('manual entries');
  await press(btn('#recManual', 'Rent', 'del')); await press(yes);
  ok('a manual entry goes to Removed', (await names('#recManual')).join() === 'Phone plan' && (await trashLabel()) === 'Removed (2)');
  await open(); await press(bin); await press(btn('#trashList', 'Rent', 'restore')); await open();
  const rent = (await saved()).recurring.find((r) => r.name === 'Rent');
  ok('restored whole, notes too', !!rent && rent.monthly === 1400 && rent.notes === 'Due on the 1st' && !('removedAt' in rent) && (await names('#recManual')).join() === 'Phone plan,Rent', rent);
  await press(btn('#recManual', 'Rent', 'del')); await press(yes);
  await press(bin); await press(btn('#trashList', 'Rent', 'forever'));
  ok('Delete forever asks, above the popup', await isOpen('confirmModal'));
  await press(no);
  ok('Cancel keeps it in Removed', (await names('#trashList')).includes('Rent'));
  await press(btn('#trashList', 'Rent', 'forever')); await press(yes); await open();
  ok('deleted forever', !JSON.stringify(await saved()).includes('"Rent"'));
  ok('cash was never touched', (await saved()).cash === 120);

  console.log('failures');
  await js('window.__failWrites = true; window.__writes = 0; 1');
  await press(btn('#recAuto', 'Paramount Accept Vasafit', 'trash')); await press(yes);
  ok('a failed save puts the row back and says so', (await names('#recAuto')).includes('Paramount Accept Vasafit') && /Could not save/.test(await js("return document.getElementById('toast').textContent;")));
  ok('and does not retry in a loop', (await J('window.__writes')) === 1, await J('window.__writes'));
  await fresh(true);
  ok('bills can show before the saved doc arrives', (await names('#recAuto')).includes('Spotify'));
  await press(btn('#recAuto', 'Spotify', 'trash')); await press(yes);
  const early = await saved();
  ok('removing that early leaves manual entries and cash alone', early.recurring.length === 2 && early.cash === 120 && early.recurringState.spotify.trashed === true, early);

  console.log('layout');
  for (const [w, h, m] of [[1280, 900, false], [820, 1180, true], [390, 844, true], [320, 640, true]]) {
    await size(w, h, m); await fresh();
    await press(btn('#recManual', 'Phone plan', 'del')); await press(yes);
    await js("document.getElementById('toast').classList.remove('show'); window.scrollTo(0,0); 1"); await sleep(350);
    await shot(w + '-list');
    const fit = (root) => J(`(()=>{const o=[];if(document.documentElement.scrollWidth>innerWidth)o.push('page scrolls sideways');
      document.querySelectorAll('${root} .txrow').forEach(r=>{const R=r.getBoundingClientRect();const n=r.querySelector('.txname').getBoundingClientRect();if(n.width<90)o.push('name squeezed '+n.width);
      r.querySelectorAll('button').forEach(b=>{const B=b.getBoundingClientRect();if(B.right>R.right||B.left<R.left||B.bottom>R.bottom)o.push('button outside row');if(getComputedStyle(b).borderTopWidth!=='1px')o.push('no outline');if(${m && w < 560}&&(B.height<38||(b.classList.contains('iconbtn')&&B.width<38)))o.push('small '+B.width+'x'+B.height);});});return o;})()`);
    const a = await fit('#recList'); ok(w + 'px: the list fits', a.length === 0, a);
    await press(bin);
    const b = await fit('#trashList'); ok(w + 'px: Removed fits', b.length === 0 && (await names('#trashList')).length === 2, b);
    await shot(w + '-removed');
    const p = { x: 6, y: h - 8 };
    await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...p, button: 'left', clickCount: 1 });
    await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...p, button: 'left', clickCount: 1 }); await sleep(300);
    ok(w + 'px: a click outside closes it', !(await isOpen('trashModal')));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  c.ws.close(); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
