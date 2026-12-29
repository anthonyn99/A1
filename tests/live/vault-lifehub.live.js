// The Vault Launcher's LifeHub tab, in the REAL extension: a copy of A1-Priv's
// Vault/ loaded unpacked into its own headless Chromium, talking to the REAL
// keychain-sync worker code (run here) over a stand-in Firestore document.
// Nothing outside this PC is read or written.
//
// Needs Playwright's Chromium (Chrome itself no longer takes --load-extension).
// Run: node tests/live/vault-lifehub.live.js       SHOTS=<folder> keeps pictures.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');

const A1 = path.join(__dirname, '..', '..');
const EXT = process.env.VAULT_DIR || path.join(A1, '..', 'A1-Priv', 'Vault');
const WORKER = process.env.WORKER_FILE || path.join(A1, 'workers', 'keychain-sync', 'worker.js');
const SHOTS = process.env.SHOTS || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra).slice(0, 400) : '')); }
};

function chromium() {
  const root = path.join(process.env.LOCALAPPDATA || '', 'ms-playwright');
  if (!fs.existsSync(root)) return null;
  const dirs = fs.readdirSync(root).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => +b.split('-')[1] - +a.split('-')[1]);
  for (const d of dirs) for (const w of ['chrome-win64', 'chrome-win']) {
    const p = path.join(root, d, w, 'chrome.exe');
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/* ── A stand-in Firestore holding one document per path ── */
const docs = {};
let tick = 0;
const stamp = () => '2026-01-01T00:00:00.' + String(++tick).padStart(6, '0') + 'Z';
const log = [];
const FS = 'https://firestore.googleapis.com/';
const realFetch = globalThis.fetch;
globalThis.fetch = async (u, o = {}) => {
  u = String(u);
  if (u.startsWith('https://oauth2.googleapis.com/token')) return Response.json({ access_token: 't' });
  if (!u.startsWith(FS)) return realFetch(u, o);
  const url = new URL(u), key = url.pathname.split('/documents/')[1], d = docs[key], q = url.searchParams;
  if ((o.method || 'GET') === 'GET') {
    return d ? Response.json({ fields: d.fields, updateTime: d.updateTime }) : Response.json({ error: { status: 'NOT_FOUND' } }, { status: 404 });
  }
  const at = q.get('currentDocument.updateTime'), ex = q.get('currentDocument.exists');
  if ((at && (!d || d.updateTime !== at)) || (ex === 'false' && d)) return Response.json({ error: { status: 'FAILED_PRECONDITION' } }, { status: 400 });
  const fields = { ...(d ? d.fields : {}) }, sent = JSON.parse(o.body).fields;
  for (const f of q.getAll('updateMask.fieldPaths')) { if (sent[f]) fields[f] = sent[f]; else delete fields[f]; }
  docs[key] = { fields, updateTime: stamp() };
  return Response.json({ fields, updateTime: docs[key].updateTime });
};
const enc = (v) => Array.isArray(v) ? { arrayValue: { values: v.map(enc) } } : v && typeof v === 'object'
  ? { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) } }
  : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? { integerValue: String(v) } : { stringValue: v };
const dec = (v) => v.arrayValue ? (v.arrayValue.values || []).map(dec) : v.mapValue ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)]))
  : 'booleanValue' in v ? v.booleanValue : 'integerValue' in v ? +v.integerValue : v.stringValue;
const LH = 'dashboards/lifehub';
const setDoc = (key, o) => { docs[key] = { fields: enc(o).mapValue.fields, updateTime: stamp() }; };
const apps = () => dec(docs[LH].fields.apps);
const editApps = (fn) => { const f = docs[LH].fields; docs[LH] = { fields: { ...f, apps: enc(fn(apps())) }, updateTime: stamp() }; };

const PRIV = 'https://a1-priv.av1.workers.dev/', PAGES = 'https://anthonyn99.github.io/A1/';
const app = (id, name, url, x) => ({ id, name, url, icon: 'a1:' + id, tab: id, hidden: false, ...x });
const LIST = [app('oneinbox', 'OneInbox', PRIV + 'oneinbox.html'), app('tradehub', 'TradeHub', PRIV + 'tradehub.html'),
  app('mylist', 'MyList', PAGES + 'mylist.html'), app('vault', 'Vault', PRIV + 'vault.html'), app('everwell', 'Everwell', PRIV + 'everwell.html'),
  app('shield', 'Shield', 'C:\\Apps\\Shield\\shield-agent.exe', { icon: 'a1:shield-desktop' }),
  app('riftiq', 'RiftIQ', PRIV + 'riftiq.html', { tab: 'warroom' }), app('magi', 'MAGI', PAGES + 'magi.html', { hidden: true })];

(async () => {
  const exe = chromium();
  if (!exe || !fs.existsSync(EXT)) { console.log('  skipped: needs Playwright\'s Chromium and ../A1-Priv'); return; }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-lh-'));
  let br = null, server = null;
  try {
    // The worker, for real.
    const { privateKey } = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign']);
    const pem = Buffer.from(await crypto.subtle.exportKey('pkcs8', privateKey)).toString('base64');
    fs.copyFileSync(WORKER, path.join(tmp, 'worker.mjs'));
    const worker = (await import(pathToFileURL(path.join(tmp, 'worker.mjs')).href)).default;
    const KEY = 'test-key';
    const env = { FIREBASE_PROJECT_ID: 'p', FIREBASE_CLIENT_EMAIL: 'e', FIREBASE_PRIVATE_KEY: pem, VAULT_KEY: KEY, LINKS_KEY: 'other-key' };
    let down = false;
    server = http.createServer((q, s) => {
      const parts = [];
      q.on('data', (c) => parts.push(c));
      q.on('end', async () => {
        if (q.method !== 'OPTIONS') log.push(q.method + ' ' + q.url);
        if (down) { q.socket.destroy(); return; }
        const r = await worker.fetch(new Request('http://x' + q.url, { method: q.method, headers: q.headers, body: parts.length ? Buffer.concat(parts) : undefined }), env);
        s.writeHead(r.status, Object.fromEntries(r.headers)); s.end(Buffer.from(await r.arrayBuffer()));
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const BASE = 'http://127.0.0.1:' + server.address().port;

    setDoc(LH, { v: 1, rev: 1, by: 'x', apps: LIST, defaults: LIST, extra: 'keep me' });
    setDoc('dashboards/keychain', { connections: [{ name: 'Misc', color: '#f1e19e', items: [{ type: 'link', name: 'YT', url: 'https://example.com/' }] }], savedAt: 1,
      tabOrder: ['apikeys', 'links', 'passwords', 'payments', 'iddocs'] });

    console.log('\nThe worker route');
    const call = (m, p, body, key) => fetch(BASE + p, { method: m, headers: { 'X-Vault-Key': key || KEY }, body: body && JSON.stringify(body) });
    ok('refuses a wrong key, and the Links key', (await call('GET', '/lifehub', null, 'nope')).status === 401 && (await call('GET', '/lifehub', null, 'other-key')).status === 401);
    const g = await (await call('GET', '/lifehub')).json();
    ok('reads the list', g.exists && g.data.apps.length === LIST.length && !!g.updateTime);
    ok('refuses a write that names no version', (await call('PUT', '/lifehub', { data: { apps: LIST } })).status === 400);
    ok('refuses a list that is not one', (await call('PUT', '/lifehub', { data: { apps: [{ nope: 1 }] }, updateTime: g.updateTime })).status === 400);
    ok('refuses a write over a newer save (409)', (await call('PUT', '/lifehub', { data: { apps: LIST }, updateTime: 'old' })).status === 409);
    const w = await call('PUT', '/lifehub', { data: { apps: LIST }, updateTime: g.updateTime });
    ok('writes, and leaves the other fields alone', w.status === 200 && docs[LH].fields.extra.stringValue === 'keep me' && !!docs[LH].fields.defaults);
    ok('/keychain still answers', (await (await call('GET', '/keychain')).json()).connections.length === 1);

    ok('/keychain/tabs refuses anything but an order', (await call('PUT', '/keychain/tabs', { connections: [] })).status === 400 && (await call('PUT', '/keychain/tabs', { tabOrder: ['a', 'a'] })).status === 400);

    // The extension, pointed at that worker.
    const ext = path.join(tmp, 'ext');
    fs.cpSync(EXT, ext, { recursive: true });
    const sync = path.join(ext, 'vault-sync.js');
    fs.writeFileSync(sync, fs.readFileSync(sync, 'utf8').replace(/https:\/\/keychain-sync\.av1\.workers\.dev/, BASE).replace(/(VAULT_KEY\s*=\s*)"[^"]+"/, '$1"' + KEY + '"'));
    // Never start the real Shield from a test.
    const vl = path.join(ext, 'vault-lifehub.js');
    fs.writeFileSync(vl, fs.readFileSync(vl, 'utf8').replace('"shieldopen:lh', '"a1test-none:lh'));

    const port = 9300 + Math.floor(Math.random() * 600);
    br = spawn(exe, ['--headless=new', '--remote-debugging-port=' + port, '--user-data-dir=' + path.join(tmp, 'p'), '--load-extension=' + ext, '--disable-extensions-except=' + ext,
      '--no-first-run', '--no-default-browser-check', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', 'about:blank'], { stdio: 'ignore' });
    let ver = null;
    for (let i = 0; i < 60 && !ver; i++) { await sleep(250); try { ver = await (await realFetch(`http://127.0.0.1:${port}/json/version`)).json(); } catch (e) {} }
    const ws = new WebSocket(ver.webSocketDebuggerUrl);
    await new Promise((r) => { ws.onopen = r; });
    let n = 0; const wait = {}; const errors = [];
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && wait[m.id]) { wait[m.id](m); delete wait[m.id]; }
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    };
    const send = (method, params, sessionId) => new Promise((r, j) => { const id = ++n; wait[id] = (m) => m.error ? j(new Error(method + ': ' + m.error.message)) : r(m.result); ws.send(JSON.stringify({ id, method, params: params || {}, sessionId })); });
    const targets = async () => (await send('Target.getTargets')).targetInfos;
    // The browser has service workers of its own: ours is the one with this name.
    let sw = null; const seen = {};
    for (let i = 0; i < 40 && !sw; i++) {
      for (const t of (await targets()).filter((x) => x.type === 'service_worker' && !seen[x.targetId])) {
        try {
          const { sessionId } = await send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
          const r = await send('Runtime.evaluate', { expression: 'chrome.runtime.getManifest().name', returnByValue: true }, sessionId);
          if (r.result.value) seen[t.targetId] = 1;   // still starting: ask again
          if (r.result.value === 'Vault Launcher') sw = t;
        } catch (e) {}
      }
      if (!sw) await sleep(250);
    }
    ok('the extension loads', !!sw);
    if (!sw) throw new Error('no extension');
    const id = new URL(sw.url).host;

    const openPopup = async (width, height) => {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const p = { targetId, s: (m, a) => send(m, a, sessionId) };
      p.js = async (x) => { const r = await p.s('Runtime.evaluate', { expression: '(async()=>{' + x + '})()', awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval'); return r.result.value; };
      p.shot = async (f) => { if (SHOTS) fs.writeFileSync(path.join(SHOTS, f + '.png'), Buffer.from((await p.s('Page.captureScreenshot')).data, 'base64')); };
      await p.s('Runtime.enable'); await p.s('Page.enable');
      await p.s('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await p.s('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.protocol === 'chrome-extension:') localStorage.setItem('vault_popup_size', JSON.stringify({w:${width},h:${height}})); window.__closed = 0; window.close = () => { window.__closed++; };
        window.R = () => document.querySelector('#a1-lifehub-panel').shadowRoot; window.names = () => [...R().querySelectorAll('.grid .t .nm')].map(e => e.textContent);
        window.tile = (n) => [...R().querySelectorAll('.t')].find(t => t.querySelector('.nm').textContent === n);
        window.nap = (ms) => new Promise(r => setTimeout(r, ms));` });
      await p.s('Page.navigate', { url: `chrome-extension://${id}/popup.html` });
      await sleep(900);
      p.lifehub = async () => { await p.js("document.getElementById('tab-lifehub').click()"); for (let i = 0; i < 40; i++) { await sleep(100); if (await p.js("return !!(document.querySelector('#a1-lifehub-panel') && names().length)")) break; } await sleep(400); };
      return p;
    };

    console.log('\nThe tab');
    const mark0 = log.length;
    let p = await openPopup(577, 580);
    ok('opening the popup reads no LifeHub and loads no module', !log.slice(mark0).some((l) => /lifehub/.test(l)) && !(await p.js('return !!window.LifeHub')), log);
    const before = log.length;
    await p.lifehub();
    ok('no password is asked: the apps are there at once', JSON.stringify(await p.js('return names()')) === JSON.stringify(['OneInbox', 'TradeHub', 'MyList', 'Vault', 'Everwell', 'Shield', 'RiftIQ']), await p.js('return names()'));
    ok('one read, no write', log.slice(before).filter((l) => /lifehub/.test(l)).join() === 'GET /lifehub', log.slice(before));
    const fit = () => p.js(`const s = document.getElementById('scroll'), t = [...document.querySelectorAll('.tab')], rows = new Set(t.map(x => x.offsetTop)); const per = [...rows].map(y => t.filter(x => x.offsetTop === y).length);
      return { over: s.scrollWidth > s.clientWidth, clipped: t.filter(x => x.scrollWidth > x.clientWidth).map(x => x.textContent), per, last: t[t.length-1].dataset.panel, ttl: R().querySelector('.ttl').textContent, fixed: getComputedStyle(document.querySelector('#a1-lifehub-panel')).position }`);
    let f = await fit();
    ok('wide: six tabs in one row, nothing cut off', !f.over && !f.clipped.length && f.per.join() === '6', f);
    ok('it is Tony\'s LifeHub, in the page (not a popup over it), its tab last', f.ttl === 'LifeHub \u2013 Tony' && f.fixed === 'static' && f.last === 'lifehub', f);
    const look = await p.js("const w = R().querySelector('.wrap'), c = getComputedStyle(w); return { font: c.fontFamily, pad: c.paddingTop, border: c.borderTopWidth, bg: c.backgroundColor }");
    ok('it wears LifeHub\'s own look: its font, no box around it', /Inter/.test(look.font) && look.pad === '0px' && look.border === '0px' && look.bg === 'rgba(0, 0, 0, 0)', look);
    await p.shot('wide');

    console.log('\nOpening');
    const tabUrls = async () => (await targets()).filter((t) => t.type === 'page').map((t) => t.url);
    await p.js("tile('MyList').click(); await nap(700);");
    let t1 = (await tabUrls()).filter((u) => /mylist\.html/.test(u));
    ok('a tile opens its app under its tab key, and the popup closes', t1.length === 1 && /a1tab=mylist/.test(t1[0]) && await p.js('return window.__closed') === 1, t1);
    await p.js("tile('MyList').click(); await nap(700);");
    ok('again: the same tab, not a second', (await tabUrls()).filter((u) => /mylist\.html/.test(u)).length === 1);
    const n0 = (await tabUrls()).length;
    await p.js("tile('Shield').click(); await nap(700);");
    ok('a program on the PC opens no stray tab, and the popup closes', (await tabUrls()).length === n0 && await p.js('return window.__closed') === 3, await tabUrls());
    // The active tab here is the popup's own page; it must still be on it.
    ok('...and leaves the current tab on its page', await p.js("return location.pathname") === '/popup.html');
    await p.js("R().querySelector('.openall-btn').click(); await nap(2500);");
    const grp = await p.js("const g = await chrome.tabGroups.query({}); const t = g[0] ? await chrome.tabs.query({ groupId: g[0].id }) : []; return { g: g.map(x => x.title), n: t.length }");
    ok('Open all makes one LifeHub group of the six web apps', grp.g.join() === 'LifeHub' && grp.n === 6, grp);

    console.log('\nEditing');
    await p.js("R().querySelector('.edit-btn').click(); await nap(300);");
    ok('edit mode shows hidden apps and Add', (await p.js('return names()')).slice(-2).join() === 'MAGI,Add');
    await p.shot('edit');
    // A real mouse drag: OneInbox onto MyList.
    const at = (nm) => p.js(`const r = tile('${nm}').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }`);
    const drag = async (from, to) => {
      await p.s('Page.bringToFront');   // Open all put its tabs in front, and a hidden page never answers the mouse
      const a = await at(from), b = await at(to), m = (type, x, y, more) => p.s('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, buttons: 1, ...more });
      await m('mousePressed', a.x, a.y);
      for (let i = 1; i <= 8; i++) { await m('mouseMoved', a.x + (b.x - a.x) * i / 8, a.y + (b.y - a.y) * i / 8); await sleep(30); }
      await m('mouseReleased', b.x, b.y, { buttons: 0 });
    };
    const mark = log.length;
    await drag('OneInbox', 'MyList');
    await sleep(1200);
    ok('a drag reorders and saves', apps().slice(0, 3).map((a) => a.id).join() === 'tradehub,mylist,oneinbox', apps().map((a) => a.id));
    ok('...in one request', log.slice(mark).filter((l) => /lifehub/.test(l)).join() === 'PUT /lifehub', log.slice(mark));
    ok('...and the saved default and other fields stay', dec(docs[LH].fields.defaults).length === LIST.length && !!docs[LH].fields.extra);

    editApps((l) => l.concat([app('news', 'News', 'https://news.example/', { icon: 'a1:link' })]));   // another device
    await p.js("tile('Vault').click(); await nap(200); const i = R().querySelector('.ed .in'); i.value = 'My Vault'; [...R().querySelectorAll('.ed .b')].find(b => b.textContent === 'Save').click(); await nap(1500);");
    ok('a rename made over another device\'s newer save keeps both', apps().some((a) => a.id === 'news') && apps().find((a) => a.id === 'vault').name === 'My Vault', apps().map((a) => a.name));
    ok('...and the tab shows both', (await p.js('return names()')).includes('News') && (await p.js('return names()')).includes('My Vault'));
    await p.js("tile('News').click(); await nap(200);");
    await p.shot('editor');
    await p.js("const d = [...R().querySelectorAll('.ed .b')].find(b => b.textContent === 'Delete'); d.click(); await nap(100); window.__asked = d.textContent; d.click(); await nap(1200);");
    ok('Delete asks first, then saves', await p.js('return window.__asked') === 'Tap to confirm' && !apps().some((a) => a.id === 'news'));

    // The popup vanishing right after a change (it closes when it loses focus).
    await drag('TradeHub', 'OneInbox');
    await p.s('Page.navigate', { url: 'about:blank' });
    await sleep(1000);
    ok('a change made just before the popup closes is still saved', apps()[0].id !== 'tradehub', apps().map((a) => a.id));

    console.log('\nOffline, then back');
    p = await openPopup(344, 580);
    down = true;
    await p.lifehub();
    ok('offline, the last list still shows', (await p.js('return names()')).includes('My Vault') && /Offline|Connecting/.test(await p.js("return R().querySelector('.st').textContent")));
    await p.js("R().querySelector('.edit-btn').click(); await nap(200);");
    await drag('Everwell', 'MyList');
    await sleep(600);
    await p.s('Page.navigate', { url: 'about:blank' });
    await sleep(500);
    down = false;
    editApps((l) => l.map((a) => a.id === 'riftiq' ? { ...a, name: 'Rift' } : a));
    p = await openPopup(344, 580);
    await p.lifehub();
    await sleep(1200);
    ok('an edit made offline is saved the next time, over a newer save, losing neither', apps()[0].id === 'everwell' && apps().find((a) => a.id === 'riftiq').name === 'Rift', apps().map((a) => a.name));
    f = await fit();
    ok('narrow: two even rows of three tabs, nothing cut off', !f.over && !f.clipped.length && f.per.join() === '3,3', f);
    await p.shot('narrow');
    await p.js("R().querySelector('.edit-btn').click(); document.getElementById('scroll').scrollTop = 9999; await nap(300);");
    await p.shot('narrow-edit');
    ok('scrolled down, the header stays in view', await p.js("const h = R().querySelector('.hd').getBoundingClientRect(), s = document.getElementById('scroll').getBoundingClientRect(); return Math.abs(h.top - s.top) < 2"));
    await p.js("document.getElementById('tab-links').click(); await nap(200);");
    ok('the other tabs still work', await p.js("return document.querySelectorAll('.card').length === 1 && document.getElementById('panel-lifehub').classList.contains('hidden')"));

    console.log('\nDragging the tabs');
    const saved = () => dec(docs['dashboards/keychain'].fields.tabOrder).join();
    const bar = (q) => q.js("return [...document.querySelectorAll('.tabs > .tab')].map(t => t.dataset.panel).join()");
    const dragTab = async (q, from, to, finger) => {
      await q.s('Page.bringToFront');
      const c = (k) => q.js(`const r = document.querySelector('.tab[data-panel="${k}"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width }`);
      const a = await c(from), b = await c(to), steps = 12;
      const go = (type, x, y) => finger ? q.s('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
        : q.s('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, buttons: type === 'mouseReleased' ? 0 : 1 });
      await go(finger ? 'touchStart' : 'mousePressed', a.x, a.y);
      if (finger) await sleep(400);
      for (let i = 1; i <= steps; i++) { await go(finger ? 'touchMove' : 'mouseMoved', a.x + (b.x - a.x) * i / steps, a.y + (b.y - a.y) * i / steps); await sleep(25); }
      await sleep(200);
      if (!finger) await q.shot('tab-drag-' + from);
      await go(finger ? 'touchEnd' : 'mouseReleased', b.x, b.y);
      await sleep(900);
    };
    // The app's own tabs (Sensitive Info, Cloud) are in the saved order too.
    setDoc('dashboards/keychain', { ...dec({ mapValue: { fields: docs['dashboards/keychain'].fields } }), tabOrder: ['links', 'cloud', 'passwords', 'payments', 'sensitive', 'iddocs', 'apikeys'] });
    p = await openPopup(577, 580);
    ok('the popup follows the app\'s order, LifeHub last', await bar(p) === 'links,passwords,payments,iddocs,apikeys,lifehub', await bar(p));
    const m1 = log.length;
    await dragTab(p, 'lifehub', 'links');
    ok('LifeHub drags to the front', await bar(p) === 'lifehub,links,passwords,payments,iddocs,apikeys', await bar(p));
    ok('...saved, and the app-only tabs keep their places', saved() === 'lifehub,cloud,links,passwords,sensitive,payments,iddocs,apikeys', saved());
    ok('...in one request that leaves the links alone', log.slice(m1).filter((l) => /PUT/.test(l)).join() === 'PUT /keychain/tabs' && dec(docs['dashboards/keychain'].fields.connections).length === 1, log.slice(m1));
    ok('...and the drag did not switch tabs', await p.js("return document.querySelector('.tab.active').dataset.panel") === 'links');
    await dragTab(p, 'links', 'payments');
    ok('a tab drags the other way too', await bar(p) === 'lifehub,passwords,payments,links,iddocs,apikeys', await bar(p));
    await p.js("document.getElementById('tab-lifehub').click(); await nap(300)");
    ok('a plain click still switches', await p.js("return document.querySelector('.tab.active').dataset.panel") === 'lifehub');
    p = await openPopup(344, 580);
    ok('reopened, the order holds', await bar(p) === 'lifehub,passwords,payments,links,iddocs,apikeys', await bar(p));
    await dragTab(p, 'apikeys', 'passwords');
    ok('narrow: a tab drags between the two rows', await bar(p) === 'lifehub,apikeys,passwords,payments,links,iddocs', await bar(p));
    await p.s('Emulation.setTouchEmulationEnabled', { enabled: true });
    await dragTab(p, 'lifehub', 'apikeys', true);
    ok('a finger, after a hold, too', await bar(p) === 'apikeys,lifehub,passwords,payments,links,iddocs', await bar(p));
    ok('no script errors', !errors.length, errors);
    try { await send('Browser.close'); } catch (e) {}
  } finally {
    if (br && br.exitCode === null) { await sleep(500); try { br.kill(); } catch (e) {} }
    if (server) { server.closeAllConnections(); server.close(); }
    await sleep(700);
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 }); } catch (e) {}
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
