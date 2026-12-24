// Guards the "one tab per destination" wiring — index.html's _tnOpenTab on the
// opening side, tabsync.js on the destination side.
//
// The pairing normally runs on window names, which only work inside one
// browsing-context group. Closing the browser breaks every one of those links,
// so after a restart a click used to open a SECOND MAGI tab beside the restored
// one. tabsync.js is the second channel that survives a restart: a localStorage
// heartbeat plus a BroadcastChannel handshake.
//
// Three ways that can rot without anything erroring:
//
//  1. A page stops loading tabsync.js — its tab silently stops answering, and
//     the duplicate comes back for that destination only. A NEW single-file app
//     belongs in PAGES the day it ships.
//  2. The two sides drift apart. They agree by convention on a storage prefix,
//     a channel name and three message types; rename one end and the handshake
//     stops matching, which looks exactly like "no tab answered".
//  3. _tnOpenTab stops asking. Every external button in TaskHub — both profiles,
//     built-in programs and custom links alike — funnels through it, so the
//     check living there is what makes this apply to links added later.
//
//  4. The Vault extension drifts. Its toolbar popup is a THIRD opener for
//     vault.html, and it cannot name a window, so it hands the key over as
//     ?a1tab=<key> instead. That key is a bare string in a different codebase
//     from the one index.html uses — nothing links them but this check, and a
//     mismatch shows up only as Vault quietly opening twice.
//
// Run: node tests/tabsync-wiring.test.js

'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

// Every same-origin page that can be opened as a named tab from TaskHub.
// StudyOS is deliberately absent: it is served from a Cloudflare Worker on a
// different origin, where neither localStorage nor a BroadcastChannel is shared
// with this one, so it can only ever have the window-name pairing.
const PAGES = [
  'index.html', 'magi.html', 'riftiq.html', 'tradehub.html', 'shield.html',
  'mylist.html', 'vault.html', 'insight.html', 'oneinbox.html',
  'V1/wellness.html', 'everwell.html', 'shruti.html', 'lockdown.html',
];

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 300) : '')); }
};

const syncPath = path.join(ROOT, 'Shared/tabsync.js');
ok('tabsync.js exists at the repo root', fs.existsSync(syncPath));
if (!fs.existsSync(syncPath)) { console.log('\n  1 failed'); process.exit(1); }
const sync = fs.readFileSync(syncPath, 'utf8');
const index = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

console.log('\nEvery A1 page answers for its tab');
// TradeHub, Insight, Vault and Vault/ live in ../A1-Priv and load the shared
// file by absolute URL (tests/moved.js).
const M = require('./moved');
const LOADS = new RegExp('<script[^>]+src=["\']' + M.src('Shared/tabsync.js') + '["\']');
for (const p of PAGES) {
  if (M.isMoved(p) && !M.has(p)) { M.skipNote(p); continue; }
  ok(p + ' loads tabsync.js', LOADS.test(M.read(p)));
}

console.log('\nThe two sides speak the same protocol');
ok('both use the a1tab_ window-name prefix',
  /'a1tab_'/.test(index) && /\/\^a1tab_\(\.\+\)\$\//.test(sync));
ok('both use the a1tab: storage prefix',
  /'a1tab:'\s*\+/.test(index) && /LS_PREFIX\s*=\s*'a1tab:'/.test(sync));
ok('both use the a1tabs channel',
  /new BroadcastChannel\('a1tabs'\)/.test(index) && /CHANNEL\s*=\s*'a1tabs'/.test(sync));
for (const [msg, who] of [['claim', 'the opener asks'], ['claimed', 'the tab answers'], ['retire', 'the tab stands down']]) {
  ok(`"${msg}" is handled on both ends (${who})`,
    index.includes(`'${msg}'`) && sync.includes(`'${msg}'`));
}
// The fourth message has a different opener: a Catalysts debrief, handing MAGI
// a prompt. Focus alone would bring the console forward without the question.
const debrief = fs.readFileSync(path.join(__dirname, '..', 'Shared', 'catdebrief.js'), 'utf8').replace(/\r\n/g, '\n');
ok('"deliver" is handled on both ends (the opener hands over a url)',
  /t: 'deliver'/.test(debrief) && /d\.t === 'deliver'/.test(sync));
ok('a delivered url must be same-origin', /function ownOrigin\(/.test(sync) && /ownOrigin\(d\.url\)/.test(sync));

console.log('\nThe opener actually consults the heartbeat');
ok('_tnOpenTab exists', /window\._tnOpenTab\s*=\s*function/.test(index));
const body = index.slice(index.indexOf('window._tnOpenTab = function'));
const fn = body.slice(0, body.indexOf('\n};'));
ok('a blank tab triggers the handover', /claimedElsewhere\([^)]*\)\s*\)?\s*handOver\(/.test(fn), fn.slice(-400));
ok('the key is sanitised the same way the tab will read it back',
  /storeKey\(key\)/.test(fn) && /function storeKey\(key\)\{ return tabName\(key\)\.slice\(6\); \}/.test(index));
// The name pairing only works while the destination keeps an opener handle back
// to this page; noopener would put it in its own group and every click would
// spawn a fresh tab. This has regressed once already.
ok('the named-tab path never passes noopener', !/window\.open\('',\s*name,/.test(index));

console.log('\nA debrief opens MAGI through the same pairing');
{
// A second opener for a tab TaskHub also opens. Two openers that disagree about
// the key are two tabs.
const magiKey = (/var TAB_KEY = '([^']+)'/.exec(debrief) || [])[1];
// LifeHub is the one other opener of MAGI (TaskHub's own went 2026-12-23).
const lifehubMagi = (/\{ id: 'magi'[^}]*tab: '([^']+)'/.exec(fs.readFileSync(path.join(ROOT, 'LifeHub', 'lifehub.js'), 'utf8')) || [])[1];
ok("its tab key is the one LifeHub uses for MAGI ('" + magiKey + "')",
  !!magiKey && magiKey === lifehubMagi, lifehubMagi);
ok('and it builds the same window name', /TAB_NAME = 'a1tab_' \+ TAB_KEY/.test(debrief));
const opener = debrief.slice(debrief.indexOf('function openMagiTab(url)'));
const openerFn = opener.slice(0, opener.indexOf('\n  }\n'));
ok('it claims the tab by name before opening anything', /root\.open\('', TAB_NAME\)/.test(openerFn), openerFn.slice(0, 300));
ok('a blank tab triggers the handover', /claimed\(\)\) \{ handOver\(/.test(openerFn), openerFn.slice(-400));
ok('it reads the same heartbeat key tabsync writes', /'a1tab:' \+ TAB_KEY/.test(debrief));
ok('the named-tab path never passes noopener', !/root\.open\('', TAB_NAME,/.test(debrief));
}

console.log('\nA tab that was not opened from TaskHub stays out of it');
ok('no key means tabsync does nothing', /if \(!key\) return;/.test(sync));
ok('a tab only ever clears its own claim', /r\.id === ID\) localStorage\.removeItem/.test(sync));
const retire = sync.slice(sync.indexOf('function retire()'));
ok('retiring gives up the key before trying to close',
  retire.indexOf("window.name = ''") > 0 && retire.indexOf("window.name = ''") < retire.indexOf('window.close()'));

console.log('\nThe Vault extension opens the SAME tab, not a second one');
const popup = M.has('Vault/popup.js') ? M.read('Vault/popup.js') : '';
if (!popup) M.skipNote('Vault/popup.js');
if (popup) {
// The gear is the extension's only route into vault.html. A bare
// chrome.tabs.create there is the whole bug: it always makes a new tab.
const gear = popup.slice(popup.indexOf('gearEl.addEventListener("click"')).slice(0, 400);
ok('the gear goes through openVaultApp', /openVaultApp\(/.test(gear), gear);
ok('the gear no longer opens a tab unconditionally', !/chrome\.tabs\.create/.test(gear));
ok('an already-open Vault is focused rather than re-created',
  /chrome\.tabs\.query\(/.test(popup) && /chrome\.tabs\.update\(/.test(popup));
// Focusing the tab alone leaves it behind another window, and the click then
// looks like it did nothing at all.
ok('and its window is raised too', /chrome\.windows\.update\([^)]*focused/.test(popup));

// The one constant shared across the two codebases. index.html opens Vault as
// _tnOpenTab(url, 'vault'); the extension must hand the tab that same key, or
// the two openers pair with two different tabs.
const vaultKey = (/const VAULT_TAB_KEY = "([^"]+)"/.exec(popup) || [])[1];
ok('the extension names a tab key', !!vaultKey, vaultKey);
ok("it is the key index.html uses for Vault ('" + vaultKey + "')",
  index.includes("_tnOpenTab(URL_VAULT, '" + vaultKey + "')"));
ok('it travels as ?a1tab=', /a1tab=/.test(popup));
}
ok('tabsync reads that parameter', /params\.get\('a1tab'\)/.test(sync));
// Left in the url it would survive into every later read of location.search,
// and into anything the user bookmarks or shares.
ok('and strips it back out of the address bar',
  /params\.delete\('a1tab'\)/.test(sync) && /history\.replaceState/.test(sync));
ok('a url key outranks a stale sessionStorage one', /var key = urlKey;/.test(sync));

console.log('\nA url key really does pair the tab (jsdom)');
try {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'https://a1-priv.av1.workers.dev/vault.html?vaulttab=payments&a1tab=vault',
    runScripts: 'outside-only',
  });
  dom.window.eval(sync);
  const w = dom.window;
  ok('the tab takes the name index.html looks for', w.name === 'a1tab_vault', w.name);
  ok('the parameter is gone from the url', w.location.search === '?vaulttab=payments', w.location.search);
  ok('?vaulttab still reaches vault-ui.js',
    new w.URLSearchParams(w.location.search).get('vaulttab') === 'payments');
  const beat = JSON.parse(w.localStorage.getItem('a1tab:vault') || 'null');
  ok('it heartbeats under that key, so a restarted Index finds it', !!(beat && beat.t));
  ok('the key survives a name wipe, via sessionStorage',
    w.sessionStorage.getItem('a1TabKey') === 'vault');
  dom.window.close();
} catch (e) {
  ok('jsdom run', false, e && e.message);
}

console.log('\nA tab opened by hand still answers (its own key)');
// LifeHub's tiles look a program up by its `tab` key. A page that named itself
// something else would be a tab no launcher can find.
const lifehub = fs.readFileSync(path.join(ROOT, 'LifeHub', 'lifehub.js'), 'utf8');
const own = {};
{
  const blk = (/var OWN = \{([\s\S]*?)\};/.exec(sync) || [])[1] || '';
  blk.replace(/'([^']+\.html)':\s*'([^']+)'/g, (_, p, k) => { own[p] = k; });
}
ok('tabsync names programs opened by hand', Object.keys(own).length >= 9, JSON.stringify(own));
const defs = lifehub.slice(lifehub.indexOf('var DEFAULT_APPS'), lifehub.indexOf('var ADDED_LATER'));
defs.replace(/url:\s*(?:BASE|PRIV)\s*\+\s*'([^']+)'[^}]*tab:\s*'([^']+)'/g, (_, u, k) => {
  const file = u.split('/').pop().toLowerCase();
  if (file === 'shield.html') return;   // per-profile key, deliberately not self-named
  ok(`${file} names itself '${k}', the key its LifeHub tile opens`, own[file] === k, own[file]);
});

function page(url, name) {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url, runScripts: 'outside-only', pretendToBeVisual: true });
  if (name) dom.window.name = name;
  return dom.window;
}
try {
  const w = page('https://a1-priv.av1.workers.dev/riftiq.html');
  w.eval(sync);
  ok('RiftIQ opened from a bookmark takes its tile key', w.name === 'a1tab_warroom', w.name);
  ok('and heartbeats under it', !!JSON.parse(w.localStorage.getItem('a1tab:warroom') || 'null'));
  w.close();
  const o = page('https://a1-priv.av1.workers.dev/vault.html', 'vault_oauth');
  o.eval(sync);
  ok('a window named for something else keeps its name', o.name === 'vault_oauth', o.name);
  o.close();
} catch (e) { ok('jsdom run', false, e && e.message); }

// The launcher on github.io cannot see a RiftIQ tab on workers.dev, so the tab
// it opens there (?a1tab=warroom) asks on its own origin. A shared fake channel
// stands in for BroadcastChannel, which jsdom lacks.
function bus() {
  const subs = [];
  return class FakeBC {
    constructor(n) { this.n = n; this.onmessage = null; subs.push(this); }
    postMessage(data) {
      const d = JSON.parse(JSON.stringify(data));
      subs.forEach((s) => { if (s !== this && s.n === this.n && !s.closed) setTimeout(() => s.onmessage && s.onmessage({ data: d }), 1); });
    }
    close() { this.closed = true; }
  };
}
function scenario(oldState) {
  return new Promise((resolve) => {
    const BC = bus();
    const old = page('https://a1-priv.av1.workers.dev/riftiq.html');
    old.BroadcastChannel = BC;
    old.document.hasFocus = () => !!oldState.focused;
    if (oldState.entries > 1) Object.defineProperty(old.history, 'length', { get: () => oldState.entries });
    let oldClosed = false; old.close = () => { oldClosed = true; }; old.focus = () => {};
    old.eval(sync);
    const neu = page('https://a1-priv.av1.workers.dev/riftiq.html?a1tab=warroom');
    neu.BroadcastChannel = BC;
    let neuClosed = false; neu.close = () => { neuClosed = true; }; neu.focus = () => {};
    neu.eval(sync);
    setTimeout(() => resolve({ oldClosed, neuClosed, oldName: old.name, neuName: neu.name }), 500);
  });
}
const runs = (async () => {
  console.log('\nA tab sent over from the other origin settles on one (jsdom)');
  let r = await scenario({ focused: true });
  ok('the old tab came forward → the new one closes', r.neuClosed && !r.oldClosed, JSON.stringify(r));
  r = await scenario({ focused: false });
  ok('the old tab could not come forward → it retires, the new one stays',
    r.oldClosed && !r.neuClosed && r.oldName === '' && r.neuName === 'a1tab_warroom', JSON.stringify(r));
  r = await scenario({ focused: false, entries: 3 });
  ok('the old tab cannot close → it is kept, the new one closes', r.neuClosed && !r.oldClosed, JSON.stringify(r));
  const lone = page('https://a1-priv.av1.workers.dev/riftiq.html?a1tab=warroom');
  lone.BroadcastChannel = bus();
  let closed = false; lone.close = () => { closed = true; };
  lone.eval(sync);
  await new Promise((res) => setTimeout(res, 500));
  ok('nobody else holds the key → the new tab just stays', !closed);
})();

console.log('\nLaunchers hand the other origin its key, and use the extension when it is there');
ok('LifeHub keys cross-origin A1 urls', /url = keyed\(url, key\);/.test(lifehub) && /searchParams\.set\('a1tab'/.test(lifehub));
ok('only A1 pages get the key, never other sites', /var A1_PAGE = /.test(lifehub) && /!A1_PAGE\.test\(u\.href\)/.test(lifehub));
ok('_tnOpenTab keys them too', /ku\.searchParams\.set\('a1tab', storeKey\(key\)\)/.test(index));
ok('LifeHub asks the extension first when it answers the tab ping',
  /if \(tabExtOk\)/.test(lifehub) && /action: 'focusOrOpen'/.test(lifehub) && /action: 'tabPing'/.test(lifehub));
const bg = M.has('Vault/background.js') ? M.read('Vault/background.js') : '';
const relay = M.has('Vault/vault-bio-sync.js') ? M.read('Vault/vault-bio-sync.js') : '';
if (!bg) M.skipNote('Vault/background.js');
if (bg && relay) {
  ok('the bridge relays the ping and the tap',
    /action: 'tabFocusCapability'/.test(relay) && /action: 'focusOrOpen'/.test(relay) && /action: 'tabPong'/.test(relay));
  ok('the background answers both', /"tabFocusCapability"/.test(bg) && /message\.action === "focusOrOpen"/.test(bg));
  ok('it focuses an existing tab and raises its window',
    /async function focusOrOpen/.test(bg) && /chrome\.windows\.update\(t\.windowId, \{ focused: true \}\)/.test(bg));
  const shown = (async () => {
    const code = bg.slice(bg.indexOf('function a1Dest'), bg.indexOf('// ── Everwell\'s Instagram sync'));
    const run = async (tabs, show) => { const log = [];
      const chrome = { tabs: { query: async () => tabs, update: async (id, p) => log.push([id, p]), create: async (p) => { log.push(['new', p]); return { id: 99 }; } }, windows: { update: async () => {} } };
      await new Function('chrome', code + ';return focusOrOpen;')(chrome)('https://a1-priv.av1.workers.dev/tradehub.html#debrief=x', 'tradehub', { id: 1, windowId: 1, index: 0 }, show); return log; };
    const T = 'https://a1-priv.av1.workers.dev/tradehub.html';
    let l = await run([{ id: 7, windowId: 2, url: T + '?v=1' }], true);
    ok('Show debrief: the open TradeHub tab comes forward with only its fragment changed', l.length === 1 && l[0][0] === 7 && l[0][1].active && l[0][1].url === T + '?v=1#debrief=x', l);
    l = await run([{ id: 7, windowId: 2, url: T }], false);
    ok('…a LifeHub tap leaves its address alone', l.length === 1 && !('url' in l[0][1]), l);
    l = await run([{ id: 8, windowId: 1, url: T + '?chartWorkspace=2' }], true);
    ok('…a popped-out chart is not mistaken for it', l.length === 1 && l[0][0] === 'new', l);
  })();
  shown.catch((e) => ok('focusOrOpen runs', false, e.message));
  ok('a new tab it opens carries ?a1tab=', /searchParams\.set\("a1tab", k\)/.test(bg));
}

console.log('\nA debrief lands on the MAGI tab that took it (2026-11-09)');
{
  const deb = fs.readFileSync(path.join(__dirname, '..', 'Shared', 'catdebrief.js'), 'utf8');
  const magiSrc = fs.readFileSync(path.join(__dirname, '..', 'magi.html'), 'utf8');
  ok('a delivered prompt asks the extension to bring the console forward',
    /if \(ok\) bringForward\(abs\)/.test(deb) && /action: 'focusOrOpen', url: u\.origin \+ u\.pathname/.test(deb));
  ok('a handoff tab pings the extension, focuses the old console, then closes',
    /handoffFocusPrior\(closeMe\)/.test(magiSrc) && /action: "tabPing"/.test(magiSrc)
    && /action: "focusOrOpen", url: location\.origin \+ location\.pathname/.test(magiSrc) && /setTimeout\(then, 300\)/.test(magiSrc));
}

// Batch 17: TaskHub's Show debrief opens TradeHub with #debrief=<tag>. With TradeHub already open on its own origin, the
// new tab hands that over and goes; the old one only changes its fragment, so nothing in it reloads.
const arrival = (async () => {
  console.log('\nA second TradeHub tab hands what it was sent to show to the first (2026-12-18)');
  const src = fs.readFileSync(path.join(__dirname, '..', 'Shared', 'tabsync.js'), 'utf8');
  const bus = new Set(), ls = {}, ORIGIN = 'https://a1-priv.av1.workers.dev';
  const tab = (url, focused) => {
    const t = { went: [], closed: false }, u = new URL(url), timers = [];
    const location = { get href() { return u.href; }, get origin() { return u.origin; }, get pathname() { return u.pathname; }, get search() { return u.search; }, get hash() { return u.hash; }, replace(x) { t.went.push(x); } };
    class BroadcastChannel { constructor() { this.me = this; bus.add(this); } postMessage(d) { for (const b of bus) if (b !== this) setTimeout(() => b.onmessage && b.onmessage({ data: d }), 0); } close() { bus.delete(this); } }
    const win = { name: '', addEventListener() {}, focus() {}, close() { t.closed = true; } }; win.window = win; win.top = win;
    const env = { window: win, location, BroadcastChannel, URL, URLSearchParams, setTimeout, clearTimeout, setInterval: (f, ms) => { const i = setInterval(f, ms); timers.push(i); return i; }, clearInterval,
      history: { length: 1, state: null, replaceState(a, b, x) { u.href = new URL(x, u.href).href; } },
      document: { visibilityState: 'visible', hasFocus: () => focused, addEventListener() {} }, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      localStorage: { getItem: (k) => (k in ls ? ls[k] : null), setItem: (k, v) => { ls[k] = v; }, removeItem: (k) => { delete ls[k]; } } };
    new Function(...Object.keys(env), src)(...Object.values(env));
    t.stop = () => timers.forEach(clearInterval);
    return t;
  };
  const old = tab(ORIGIN + '/tradehub.html', true);
  const neu = tab(ORIGIN + '/tradehub.html?a1tab=tradehub#debrief=2026-12-17_kzix8s', false);
  await new Promise((r) => setTimeout(r, 350));
  ok('the open tab is sent the debrief, by its fragment alone', old.went.length === 1 && old.went[0] === '/tradehub.html#debrief=2026-12-17_kzix8s', JSON.stringify(old.went));
  ok('the new one closes, the open one stays', neu.closed && !old.closed);
  const plain = tab(ORIGIN + '/tradehub.html?a1tab=tradehub', false);
  await new Promise((r) => setTimeout(r, 350));
  ok('one sent nothing in particular leaves the open tab as it is', plain.closed && old.went.length === 1);
  [old, neu, plain].forEach((t) => t.stop());
})();

runs.then(() => arrival).then(() => {
  console.log(`\n  ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
});
