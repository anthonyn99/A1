// Guards the hand-off into MAGI: one prompt, two codebases, one link.
//
// A Catalysts debrief (Shared/catdebrief.js, in both TaskHubs and TradeHub) opens
// magi.html with the prompt and the units in the URL FRAGMENT and the council
// convenes on arrival. Nothing connects the two but the shape of that fragment,
// and nothing errors when they drift: a mangled payload is dropped by design, so
// the failure is a console that opens with an empty box and no reason given.
// TradeHub's Analysis sent its prompts this way too until 2026-12-15 (Orca now).
//
// What it pins:
//   1. Encoder and decoder agree, including on a long non-ASCII prompt (the
//      chunked base64 path, and the reason it is chunked).
//   2. Every unit the MAGI engine has survives trade-dashboard's allow-list, which
//      TradeHub's Orca units share.
//   3. The link is consumed ONCE: the reader strips the fragment before acting
//      on it, or a reload re-runs a council against four paid accounts.
//
// Run: node tests/magi-handoff.test.js
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const MAGI = fs.readFileSync(process.env.MAGI_SRC || path.join(ROOT, 'magi.html'), 'utf8');
const WORKER = fs.readFileSync(path.join(ROOT, 'workers2', 'trade-dashboard', 'worker.js'), 'utf8');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 300) : '')); }
};

/** Lift a top-level `function name(...) { ... }` out of a single-file app.
 *  Brace-counting, not a regex: these bodies contain braces of their own. */
function lift(src, name) {
  let at = src.indexOf('function ' + name + '(');
  if (at < 0) throw new Error('not found: ' + name);
  // Keep the `async` that some of them carry, or the body's awaits are orphaned.
  if (src.slice(at - 6, at) === 'async ') at -= 6;
  let i = src.indexOf('{', at), depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}' && --depth === 0) return src.slice(at, j + 1);
  }
  throw new Error('unbalanced: ' + name);
}

// ── the two halves, taken from the shipping files rather than restated ──
const DEBRIEF_SRC = fs.readFileSync(path.join(ROOT, 'Shared/catdebrief.js'), 'utf8').replace(/\r\n/g, '\n');
const CATDEBRIEF = (() => {
  const vm = require('vm');
  const sb = { TextEncoder, TextDecoder, btoa, atob, Intl, Date, JSON, Math, console, CustomEvent: function () {}, dispatchEvent() {} };
  sb.window = sb;
  vm.createContext(sb);
  vm.runInContext(DEBRIEF_SRC, sb);
  return sb.A1Debrief;
})();
const linkFor = (q, units) => CATDEBRIEF.link(q, units, 'tony');
const decode = new Function(
  lift(MAGI, 'b64uDecode') + '\nreturn { b64uDecode };'
)();

/** What magi.html's takeHandoff() pulls out of a url — the same regex, so a
 *  change to it fails here rather than at 6am. */
const TB_PARAM = (/const m = (\/[^;]+\/)\.exec\(location\.hash/.exec(MAGI) || [])[1];
function readLink(url) {
  const re = new RegExp(TB_PARAM.slice(1, TB_PARAM.lastIndexOf('/')));
  const m = re.exec(url.slice(url.indexOf('#')));
  if (!m) return null;
  return JSON.parse(decode.b64uDecode(decodeURIComponent(m[1])));
}

console.log('\nThe link survives the round trip');
{
  ok('the regex magi.html reads with was found', !!TB_PARAM, TB_PARAM);
  const q = 'Give me today’s SPY read — “premarket”, €/¥ flows, トレード 📈 & <tags> ?q=1#x';
  const link = linkFor(q, ['chatgpt', 'claude']);
  const got = readLink(link);
  ok('the prompt comes back byte for byte', got && got.q === q, got && got.q);
  ok('so do the units', got && got.units.join(',') === 'chatgpt,claude', got && got.units);
  ok('it asks for a run', !!(got && got.run));
  ok('it says who sent it', got && got.src === 'catalysts', got && got.src);
  ok('the payload is in the FRAGMENT, never the query',
    link.indexOf('#tb=') > 0 && link.slice(0, link.indexOf('#')).indexOf('tb=') < 0, link.slice(0, 120));
  ok('nothing in it needs escaping in a url', !/[^A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=]/.test(link));
}

console.log('\nA prompt long enough to break the naive encoder');
{
  // String.fromCharCode.apply over one array is what blows the stack, somewhere
  // north of ~100k arguments. Trading prompts are nowhere near it; this is the
  // guard on the chunking, not on the prompt.
  const q = ('é中🚀 ').repeat(40000);
  let link = null, err = null;
  try { link = linkFor(q, ['gemini']); } catch (e) { err = e; }
  ok('a 160k-character prompt encodes at all', !!link, err && err.message);
  ok('and decodes back to itself', link && readLink(link).q === q);
}

console.log('\nThe unit ids are the engine’s own');
{
  const yaml = fs.readFileSync(path.join(ROOT, 'magi', 'config', 'selectors.yaml'), 'utf8');
  // Top-level keys under `sites:` — two-space indent, which is the file's shape.
  const sites = new Set();
  let inSites = false;
  for (const line of yaml.split(/\r?\n/)) {
    if (/^sites:\s*$/.test(line)) { inSites = true; continue; }
    if (inSites && /^\S/.test(line)) break;
    // A site key may carry a YAML anchor (`claude: &claude`, which claude-pro
    // merges from) and may contain a hyphen. Without both allowances Claude
    // read as UNCONFIGURED here, which would have pointed the blame at
    // TradeHub offering a unit that does exist.
    const m = inSites && /^ {2}([a-z0-9_-]+):(?:\s+&\S+)?\s*$/.exec(line);
    if (m) sites.add(m[1]);
  }
  ok('selectors.yaml parsed', sites.size >= 4, [...sites].join(','));
  // The worker's allow-list is a copy of the same list.
  const wl = (/const ok=new Set\(\[([^\]]+)\]\);/.exec(WORKER) || [])[1] || '';
  const allowed = wl.split(',').map((x) => x.trim().replace(/'/g, '')).filter(Boolean);
  for (const id of sites) ok(`  ${id} survives the worker`, allowed.includes(id), allowed.join(','));
}

console.log('\nThe hand-off is consumed exactly once');
{
  const take = lift(MAGI, 'takeHandoff');
  ok('the fragment is stripped before the payload is used',
    take.indexOf('history.replaceState') < take.indexOf('JSON.parse'), 'strip must come first');
  ok('...and stripped even when the payload is junk',
    take.indexOf('history.replaceState') < take.indexOf('b64uDecode'));
  ok('a browser that refuses to strip it does not also eat the prompt',
    /replaceState\([\s\S]*?\);\s*\} catch \{\}/.test(take));
  ok('a run is only started for a link that asked for one',
    /if \(!h\.run\) return;/.test(lift(MAGI, 'applyHandoff')));
  ok('an already-open console still hears a second link',
    /addEventListener\("hashchange"/.test(MAGI));
  ok('a handoff never lands on top of a running council',
    /if \(S\.running \|\| S\.refining\) return;/.test(lift(MAGI, 'handoffTry')));
  ok('...and is retried when that run ends', /handoffTry\(\);/.test(lift(MAGI, 'endRun')));
  ok('a locked console holds it rather than dropping it',
    /handoffTry\(\)/.test(lift(MAGI, 'hideLock')));
  ok('it waits for the unit list before ticking anything',
    /if \(online\(\) && !S\.providers\.length\) return;/.test(lift(MAGI, 'handoffTry')));
}

// ── The state machine, run for real ────────────────────────────────────────
// The four functions lifted out of magi.html and given a fake console, so the
// ORDER they cooperate in is tested rather than asserted about. Every one of
// these was a way to lose a prompt: a locked page drops it, an offline engine
// drops it, a run in flight drops it, a reload runs it twice.
function consoleFor(opts) {
  const o = Object.assign({ hash: '', locked: false, lockDecided: true, online: true, providers: ['chatgpt', 'claude', 'gemini'], running: false, mode: 'deliberation', profile: 'tony' }, opts);
  const calls = { start: 0, err: null, saved: 0, rendered: 0, views: [], mode: o.mode, modeAtStart: null, adopted: [], qchanged: 0, qstart: 0 };
  // MAGI's queue (the council lane), recorded rather than run.
  const QUEUES = { council: { items: [], running: false } };
  const PROFILE = { id: o.profile };
  // The reload a profile switch performs, recorded instead of performed.
  const adoptHandoffProfile = (h) => { calls.adopted.push(h.p); return true; };
  const loc = { hash: o.hash, pathname: '/A1/magi.html', search: '' };
  const hist = {
    state: null,
    replaceState(st, t, url) { loc.hash = ''; hist.last = url; },
  };
  const els = { lockScreen: { hidden: !o.locked }, composer: { value: '' } };
  const S = {
    running: o.running, refining: false, preRefine: 'older text',
    providers: o.providers.map((id) => ({ id, enabled: true })),
    selected: new Set(['deepseek']),
  };
  const LOCK = { booted: o.lockDecided };
  const env = new Function(
    'location', 'history', 'S', 'LOCK', '$', 'online', 'autosize', 'saveUnitPicks',
    'renderUnitChips', 'setView', 'updateEnabled', 'setErr', 'start', 'calls', 'setMode',
    'PROFILE', 'adoptHandoffProfile', 'QUEUES', 'queueChanged', 'queueStart',
    'const MAGI_PROFILES = { tony: {}, veda: {} };\n' +
    'const MAX_QUEUE = 100, DEVICE_NAME = "pc";\n' +
    'const queueNextOrder = (L) => L.items.length + 1;\n' +
    'const HANDOFF_PROFILE = "tony";\n' +
    (/const handoffProfileOf = [^\n]+/.exec(MAGI) || [''])[0] + '\n' +
    lift(MAGI, 'b64uDecode') + '\n' +
    'let HANDOFF = null;\n' +
    'let HANDOFF_QUEUE = [];\n' +
    'let HANDOFF_PASSING = false;\n' +
    lift(MAGI, 'takeHandoff') + '\n' +
    lift(MAGI, 'handoffTry') + '\n' +
    lift(MAGI, 'noteHandoffQueue') + '\n' +
    lift(MAGI, 'onHandoffHash') + '\n' +
    lift(MAGI, 'handoffToQueue') + '\n' +
    lift(MAGI, 'handoffSrcLabel') + '\n' +
    lift(MAGI, 'fillHandoff') + '\n' +
    lift(MAGI, 'applyHandoff') + '\n' +
    'HANDOFF = takeHandoff();\n' +
    'return { handoffTry, onHandoffHash, pending: () => !!HANDOFF, queued: () => HANDOFF_QUEUE.length, passing: (v) => { HANDOFF_PASSING = v; } };'
  )(
    loc, hist, S, LOCK, (id) => els[id], () => o.online, () => {},
    () => { calls.saved++; }, () => { calls.rendered++; },
    (v) => calls.views.push(v), () => {}, (id, msg) => { calls.err = msg; },
    () => { calls.start++; calls.modeAtStart = calls.mode; }, calls,
    (m) => { calls.mode = m; }, PROFILE, adoptHandoffProfile,
    QUEUES, () => { calls.qchanged++; }, (L) => { calls.qstart++; L.running = true; }
  );
  return { env, calls, loc, els, S, LOCK, o, PROFILE, QUEUES };
}

const LINK = linkFor('Morning read on SPY', ['claude', 'gemini']);
const HASH = LINK.slice(LINK.indexOf('#'));

console.log('\nThe ordinary case: the console is up and unlocked');
{
  const c = consoleFor({ hash: HASH });
  c.env.handoffTry();
  ok('the prompt lands in the box', c.els.composer.value === 'Morning read on SPY', c.els.composer.value);
  ok('the units sent are the units ticked', [...c.S.selected].join(',') === 'claude,gemini', [...c.S.selected]);
  ok('the tick is remembered on this device', c.calls.saved === 1);
  ok('the council convenes', c.calls.start === 1);
  ok('an old Refine undo is not left pointing at a different prompt', c.S.preRefine === null);
  ok('the fragment is gone from the url', c.loc.hash === '', c.loc.hash);
  ok('and nothing is left pending', !c.env.pending());
}

console.log('\nSent while a council runs: a row in MAGI\'s queue, in order, none lost (2026-11-09)');
{
  // Was an invisible "1 prompt queued" line (2026-11-03); now each one is a
  // queue row: shown, editable (text and units), removable, and the queue is
  // started so it convenes by itself once the running council ends.
  const L2 = linkFor('Debrief CPI', ['claude', 'grok']), L3 = linkFor('Debrief NVDA', ['gemini']);
  const c = consoleFor({ hash: '', running: true });
  c.loc.hash = L2.slice(L2.indexOf('#')); c.env.onHandoffHash();
  c.loc.hash = L3.slice(L3.indexOf('#')); c.env.onHandoffHash();
  const rows = c.QUEUES.council.items;
  ok('nothing convenes over the running council', c.calls.start === 0);
  ok('both are rows in the queue, in the order sent', rows.length === 2 && rows[0].q === 'Debrief CPI' && rows[1].q === 'Debrief NVDA' && rows.every(r => r.status === 'queued'), JSON.stringify(rows.map(r => r.q)));
  ok('each keeps the units it was sent with (minus any this engine lacks)', rows[0].units.join() === 'claude' && rows[1].units.join() === 'gemini', JSON.stringify(rows.map(r => r.units)));
  ok('the row says where it came from', rows[0].src === 'catalysts');
  ok('nothing waits in the hidden hand-off list', !c.env.pending() && c.env.queued() === 0);
  ok('the queue is started (it waits out the running council itself)', c.calls.qstart === 1, c.calls.qstart);
  ok('the queue is saved and drawn', c.calls.qchanged === 2);
  ok('MAGI says so, and where to edit it', /Queued from a Catalysts debrief/.test(c.calls.err || '') && /queue/.test(c.calls.err || ''), c.calls.err);
}
{
  // No unit sent that this engine has: the units ticked here.
  const L2 = linkFor('Debrief CPI', ['grok']);
  const c = consoleFor({ hash: '', running: true, providers: ['chatgpt', 'deepseek'] });
  c.loc.hash = L2.slice(L2.indexOf('#')); c.env.onHandoffHash();
  ok('a link naming no unit this engine has queues with the units ticked here', c.QUEUES.council.items.length === 1 && c.QUEUES.council.items[0].units.join() === 'deepseek', JSON.stringify(c.QUEUES.council.items));
}
{
  // Not running: convenes at once, as before (nothing queued).
  const c = consoleFor({ hash: '' });
  const L2 = linkFor('Debrief CPI', ['claude']);
  c.loc.hash = L2.slice(L2.indexOf('#')); c.env.onHandoffHash();
  ok('idle: it convenes at once, not via the queue', c.calls.start === 1 && c.QUEUES.council.items.length === 0);
}
{
  // Offline (no engine to run a queue): the old hand-off wait keeps it.
  const L2 = linkFor('Debrief CPI', ['claude']), L3 = linkFor('Debrief NVDA', ['gemini']);
  const c = consoleFor({ hash: '', running: true, online: false });
  c.loc.hash = L2.slice(L2.indexOf('#')); c.env.onHandoffHash();
  c.loc.hash = L3.slice(L3.indexOf('#')); c.env.onHandoffHash();
  ok('no engine: both wait in the hand-off list instead, none lost', c.QUEUES.council.items.length === 0 && c.env.pending() && c.env.queued() === 1);
  ok('…and MAGI says how many are waiting', /2 prompts queued/.test(c.calls.err || ''), c.calls.err);
}
{
  const c = consoleFor({ hash: HASH });
  c.env.passing(true);
  c.env.handoffTry();
  ok('a new tab offering its prompt to the open console does not convene it meanwhile', c.calls.start === 0 && c.env.pending());
  c.env.passing(false); c.env.handoffTry();
  ok('nobody took it: it convenes here', c.calls.start === 1);
}

console.log('\nLocked: held, not dropped');
{
  const c = consoleFor({ hash: HASH, locked: true });
  c.env.handoffTry();
  ok('nothing runs behind the lock screen', c.calls.start === 0 && c.els.composer.value === '');
  ok('but the link is still held', c.env.pending());
  c.els.lockScreen.hidden = true;          // hideLock() does exactly this
  c.env.handoffTry();
  ok('unlocking runs it', c.calls.start === 1 && c.els.composer.value === 'Morning read on SPY');
}

console.log('\nThe lock has not answered yet');
{
  // Whether MAGI is locked is a network round-trip, and it can land AFTER the
  // engine has listed its units. Asking the lock SCREEN is therefore not the
  // same question as asking whether this page is locked — measured in a real
  // browser, where the units arrived first and the lock painted afterwards.
  const c = consoleFor({ hash: HASH, lockDecided: false });
  c.env.handoffTry();
  ok('nothing runs before the lock has decided', c.calls.start === 0 && c.els.composer.value === '');
  ok('the link is held', c.env.pending());
  c.LOCK.booted = true;                    // lockBoot()'s finally does this
  c.env.handoffTry();
  ok('and goes once it has', c.calls.start === 1);
}

console.log('\nA council already in flight');
{
  const c = consoleFor({ hash: HASH, running: true });
  c.env.handoffTry();
  ok('a second question never lands on top of a live run', c.calls.start === 0);
  ok('it waits', c.env.pending());
  c.S.running = false;                     // endRun() does exactly this
  c.env.handoffTry();
  ok('and goes as soon as the run ends', c.calls.start === 1);
}

console.log('\nA Catalysts debrief names its person (catdebrief.js)');
{
  // The debrief button on Veda's TaskHub sends `p: "veda"`. It must land in
  // her console, not whichever one the MAGI tab happened to show.
  const D = CATDEBRIEF;
  const vLink = D.link('Debrief the September CPI Report', ['gemini'], 'veda');
  const vHash = vLink.slice(vLink.indexOf('#'));
  const got = readLink(vLink);
  ok('magi.html reads the debrief link', got && got.q === 'Debrief the September CPI Report' && got.p === 'veda', got && got.p);
  ok('it points at the console', /\/A1\/magi\.html#tb=/.test(vLink), vLink.slice(0, 80));

  const c = consoleFor({ hash: vHash, profile: 'tony' });
  c.env.handoffTry();
  ok('a Veda debrief arriving in Tony’s console switches profile', c.calls.adopted.join() === 'veda', c.calls.adopted);
  ok('and runs nothing in Tony’s', c.calls.start === 0 && c.els.composer.value === '');

  const r = consoleFor({ hash: vHash, profile: 'tony', running: true });
  r.env.handoffTry();
  ok('the switch never cuts off Tony’s live run', r.calls.adopted.length === 0 && r.env.pending());
  r.S.running = false;
  r.env.handoffTry();
  ok('and happens once the run ends', r.calls.adopted.join() === 'veda');

  const v = consoleFor({ hash: vHash, profile: 'veda', providers: ['gemini', 'claude'] });
  v.env.handoffTry();
  ok('already in Veda’s console it simply convenes', v.calls.start === 1 && v.calls.adopted.length === 0);
  ok('with her units', [...v.S.selected].join() === 'gemini', [...v.S.selected]);

  const t = consoleFor({ hash: '#tb=' + D.b64u(JSON.stringify({ v: 1, q: 'x', units: [], run: 1, t: 1 })), profile: 'tony' });
  t.env.handoffTry();
  ok('a link that names nobody is still Tony’s', t.calls.start === 1 && t.calls.adopted.length === 0);
  const forged = '#tb=' + D.b64u(JSON.stringify({ v: 1, q: 'x', units: [], run: 1, t: 1, p: 'mallory' }));
  const f = consoleFor({ hash: forged, profile: 'tony' });
  f.env.handoffTry();
  ok('an unknown profile falls back to Tony', f.calls.start === 1 && f.calls.adopted.length === 0);
}

console.log('\nThe engine is not reachable yet');
{
  // The morning launcher opens MAGI as a background tab, and its first probe
  // can fail with the engine running. The handoff used to be consumed there,
  // leaving "Engine offline" on screen and nothing run after the reconnect.
  const c = consoleFor({ hash: HASH, online: false, providers: [] });
  c.env.handoffTry();
  ok('the prompt is still put in the box', c.els.composer.value === 'Morning read on SPY');
  ok('nothing is run', c.calls.start === 0);
  ok('the wait is on screen', /waiting for the engine/i.test(c.calls.err || ''), c.calls.err);
  ok('and the link is KEPT', c.env.pending());
  c.env.handoffTry();                       // a failed retry
  ok('a failed retry changes nothing', c.calls.start === 0 && c.env.pending());
  c.o.online = true;                        // the reconnect succeeds...
  c.env.handoffTry();
  ok('it does not run before the units are listed', c.calls.start === 0);
  c.S.providers = ['claude', 'gemini'].map((id) => ({ id, enabled: true }));
  c.env.handoffTry();                       // ...and boot() lists the units
  ok('then it convenes by itself', c.calls.start === 1);
  ok('with the units the link named', [...c.S.selected].join(',') === 'claude,gemini', [...c.S.selected]);
  ok('and the stale message is cleared', !c.calls.err, c.calls.err);
  ok('nothing is left pending', !c.env.pending());
}

console.log('\nA console last left in Code Mode');
{
  const c = consoleFor({ hash: HASH, mode: 'code' });
  c.env.handoffTry();
  ok('the handoff is a deliberation, never a coding task', c.calls.modeAtStart === 'deliberation', c.calls.modeAtStart);
  const d = consoleFor({ hash: HASH, mode: 'code', online: false, providers: [] });
  d.env.handoffTry();
  ok('even while it waits for the engine', d.calls.mode === 'deliberation', d.calls.mode);
}

console.log('\nUnits the engine does not have');
{
  const link = linkFor('x', ['perplexity']);
  const c = consoleFor({ hash: link.slice(link.indexOf('#')), providers: ['chatgpt'] });
  c.env.handoffTry();
  ok('an unconfigured unit cannot empty the selection', c.S.selected.size === 1, [...c.S.selected]);
  ok('and the run still happens with what is ticked', c.calls.start === 1);
}

console.log('\nA mangled link');
{
  const c = consoleFor({ hash: '#tb=not%20base64%21%21' });
  ok('nothing is pending', !c.env.pending());
  c.env.handoffTry();
  ok('nothing runs', c.calls.start === 0);
  ok('the console is left usable', c.els.composer.value === '');
  ok('and the junk is still stripped from the url', c.loc.hash === '', c.loc.hash);
}

console.log('\nNo link at all');
{
  const c = consoleFor({ hash: '' });
  c.env.handoffTry();
  ok('an ordinary visit is untouched', c.calls.start === 0 && c.calls.saved === 0);
}


// ── One tab, even after a browser restart ──────────────────────────────────
// catdebrief.js's opener lifted out and run against a fake browser. Every
// branch below was a way to end up with two MAGI tabs, or with one tab that
// never heard the question.
const TABSYNC = fs.readFileSync(path.join(ROOT, 'Shared/tabsync.js'), 'utf8');

/** A window.open() result: a tab, real or blank, with the bits the opener reads. */
function fakeTab(href, opts) {
  const t = Object.assign({ href, name: '', closed: false, focused: 0, navs: [] }, opts || {});
  t.location = {
    get href() { if (t.crossOrigin) throw new Error('cross-origin'); return t.href; },
    set href(v) { t.navs.push(v); t.href = v; },
    replace(v) { t.navs.push(v); t.href = v; },
  };
  t.focus = () => { t.focused++; };
  t.close = () => { t.closed = true; };
  return t;
}

/** The opener, with window.open, localStorage and BroadcastChannel in hand. */
function opener(scenario) {
  const posted = [];
  const chans = [];
  const store = scenario.claim
    ? { 'a1tab:magi': JSON.stringify({ id: 'x', t: Date.now() - (scenario.claimAge || 0) }) }
    : {};
  function Chan() {
    const c = { onmessage: null, closed: false, postMessage: (m) => { posted.push(m); if (c.onmessage) chans.push(c); }, close() { c.closed = true; } };
    chans.push(c);
    return c;
  }
  const env = new Function(
    'window', 'localStorage', 'BroadcastChannel', 'opened',
    "const root=window, TAB_KEY='magi', TAB_NAME='a1tab_'+TAB_KEY;\n" +
    ['claimed', 'go', 'handOver', 'openMagiTab'].map((f) => lift(DEBRIEF_SRC, f)).join('\n') +
    '\nreturn openMagiTab;'
  )(
    { open: (u, n) => { scenario.opened.push({ u, n }); return scenario.tab; } },
    { getItem: (k) => (k in store ? store[k] : null) },
    Chan, scenario.opened
  );
  return { run: (url) => env(url), posted, chans };
}

console.log('\nOne MAGI tab, whatever state the browser is in');
(async () => {
  const URL_ONE = 'https://anthonyn99.github.io/A1/magi.html#tb=AAA';
  const URL_TWO = 'https://anthonyn99.github.io/A1/magi.html#tb=BBB';
  const settle = () => new Promise((r) => setTimeout(r, 420));

  // 1 — nothing open yet.
  {
    const tab = fakeTab('about:blank');
    const o = opener({ tab, opened: [], claim: false });
    const r = o.run(URL_ONE);
    ok('a first launch opens one tab and navigates it', r === true && tab.navs.length === 1 && tab.navs[0] === URL_ONE, tab.navs);
    ok('  it claims the name TaskHub uses', tab.name === 'a1tab_magi', tab.name);
    ok('  and it is brought forward', tab.focused === 1);
  }

  // 2 — the console is already open in this browsing-context group.
  {
    const tab = fakeTab('https://anthonyn99.github.io/A1/magi.html');
    const opened = [];
    const o = opener({ tab, opened, claim: false });
    o.run(URL_TWO);
    ok('an open console is re-used, not duplicated', opened.length === 1 && opened[0].u === '', opened);
    ok('  and it is handed the new prompt', tab.navs.length === 1 && tab.navs[0] === URL_TWO, tab.navs);
    ok('  by fragment only, so it is not reloaded',
      tab.navs[0].split('#')[0] === 'https://anthonyn99.github.io/A1/magi.html');
    ok('  and brought forward', tab.focused === 1);
  }

  // 3 — a console restored by the browser: invisible to the name lookup, but
  //     still claiming the key, and able to focus itself.
  {
    const tab = fakeTab('about:blank');
    const o = opener({ tab, opened: [], claim: true });
    o.run(URL_ONE);
    const claim = o.posted.find((m) => m.t === 'claim');
    ok('a restored console is asked before a second tab is used', !!claim, o.posted);
    o.chans.filter((c) => c.onmessage).forEach((c) => c.onmessage({ data: { t: 'claimed', k: 'magi', rid: claim.rid, ok: true } }));
    await settle();
    const deliver = o.posted.find((m) => m.t === 'deliver');
    ok('it is handed the prompt rather than merely focused', !!deliver && deliver.url === URL_ONE, o.posted);
    ok('  and our spare tab is closed, so there is one', tab.closed === true);
    ok('  the spare is never navigated', tab.navs.length === 0, tab.navs);
  }

  // 4 — the same, but it cannot bring itself forward (the usual outcome: Chrome
  //     only lets a background tab focus itself with recent interaction).
  {
    const tab = fakeTab('about:blank');
    const o = opener({ tab, opened: [], claim: true });
    o.run(URL_ONE);
    const claim = o.posted.find((m) => m.t === 'claim');
    o.chans.filter((c) => c.onmessage).forEach((c) => c.onmessage({ data: { t: 'claimed', k: 'magi', rid: claim.rid, ok: false } }));
    await settle();
    ok('a console that cannot come forward stands down', o.posted.some((m) => m.t === 'retire'));
    ok('  and our tab takes the prompt, so there is still one', tab.navs[0] === URL_ONE && !tab.closed);
  }

  // 4b — it cannot come forward, but a council is running there. Retiring it
  //      would throw the run away, so it keeps the tab and queues the prompt.
  // 4c — it cannot come forward and cannot close (history past one entry), so
  //      a retire would leave it standing beside ours: two consoles.
  for (const [what, extra] of [['mid-council', { busy: true, closable: true }], ['unclosable', { busy: false, closable: false }]]) {
    const tab = fakeTab('about:blank');
    const o = opener({ tab, opened: [], claim: true });
    o.run(URL_ONE);
    const claim = o.posted.find((m) => m.t === 'claim');
    o.chans.filter((c) => c.onmessage).forEach((c) => c.onmessage({ data: Object.assign({ t: 'claimed', k: 'magi', rid: claim.rid, ok: false }, extra) }));
    await settle();
    ok('a ' + what + ' console is never retired', !o.posted.some((m) => m.t === 'retire'), o.posted);
    ok('  it is handed the prompt', o.posted.some((m) => m.t === 'deliver' && m.url === URL_ONE), o.posted);
    ok('  and our spare tab closes, so there is one', tab.closed === true && tab.navs.length === 0, tab.navs);
  }

  // 5 — the heartbeat was stale: nobody is really there.
  {
    const tab = fakeTab('about:blank');
    const o = opener({ tab, opened: [], claim: true });
    o.run(URL_ONE);
    await settle();
    ok('an unanswered claim just opens the tab', tab.navs[0] === URL_ONE && !tab.closed);
    ok('  and nothing is told to retire', !o.posted.some((m) => m.t === 'retire'), o.posted);
  }

  // 6 — an expired heartbeat is not consulted at all.
  {
    const tab = fakeTab('about:blank');
    const o = opener({ tab, opened: [], claim: true, claimAge: 60000 });
    o.run(URL_ONE);
    ok('a stale claim costs no handshake', !o.posted.length && tab.navs[0] === URL_ONE, o.posted);
  }

  // 7 — popup blocked.
  {
    const opened = [];
    const o = opener({ tab: null, opened, claim: false });
    const r = o.run(URL_ONE);
    ok('a blocked popup still aims at the same tab name',
      r === false || (opened.length === 2 && opened[1].n === 'a1tab_magi'), opened);
  }

  // ── and the other end: the console answering ────────────────────────────
  console.log('\nThe console answers for its own tab');
  {
    // tabsync.js in a fake browser, so a real navigation can be observed.
    function tab(url, name) {
      const st = { navs: [], focused: 0, closed: false, name, ls: {}, ss: {}, chans: [] };
      const location = {
        get href() { return url; },
        set href(v) { st.navs.push(v); },
        replace(v) { st.navs.push(v); st.replaced = (st.replaced || 0) + 1; },
        origin: 'https://anthonyn99.github.io', pathname: '/A1/magi.html', search: '', hash: '',
      };
      const win = {
        get name() { return st.name; }, set name(v) { st.name = v; },
        addEventListener() {}, focus() { st.focused++; }, close() { st.closed = true; },
      };
      function Chan() {
        const c = { onmessage: null, postMessage() {}, close() {} };
        st.chans.push(c);
        return c;
      }
      new Function('window', 'location', 'localStorage', 'sessionStorage', 'history',
        'document', 'BroadcastChannel', 'setInterval', 'clearInterval', 'URLSearchParams', 'URL', TABSYNC)(
        win, location,
        { getItem: (k) => (k in st.ls ? st.ls[k] : null), setItem: (k, v) => { st.ls[k] = v; }, removeItem: (k) => { delete st.ls[k]; } },
        { getItem: (k) => (k in st.ss ? st.ss[k] : null), setItem: (k, v) => { st.ss[k] = v; }, removeItem: (k) => { delete st.ss[k]; } },
        { replaceState() {} }, { addEventListener() {}, visibilityState: 'hidden' },
        Chan, () => 0, () => {}, URLSearchParams, URL);
      return st;
    }

    const t = tab('https://anthonyn99.github.io/A1/magi.html', 'a1tab_magi');
    ok('it claims the key on load', !!t.ls['a1tab:magi']);
    const send = (d) => t.chans.forEach((c) => c.onmessage && c.onmessage({ data: d }));

    send({ t: 'deliver', k: 'magi', url: URL_ONE });
    ok('a delivered url navigates it', t.navs[0] === URL_ONE, t.navs);
    ok('  by replace, so its history stays closable', t.replaced === 1);
    ok('  and it tries to come forward', t.focused >= 1);

    send({ t: 'deliver', k: 'vault', url: URL_TWO });
    ok('a delivery for another destination is ignored', t.navs.length === 1, t.navs);

    send({ t: 'deliver', k: 'magi', url: 'https://evil.example/steal' });
    ok('an off-origin url is refused', t.navs.length === 1, t.navs);

    send({ t: 'retire', k: 'magi' });
    ok('retire still stands the tab down', t.closed === true && !t.ls['a1tab:magi']);
  }

// ── The worker actually stores and returns them ────────────────────────────
// Lifted and run against a fake KV, because "the field is in the file" is not
// the same as "the field survives a write and a read".
console.log('\nThe worker round-trips the unit list');
{
  const kv = {};
  const env = { TD_KV: {
    get: async (k) => (k in kv ? JSON.parse(kv[k]) : null),
    put: async (k, v) => { kv[k] = v; },
  } };
  const w = new Function(
    lift(WORKER, 'kvGet') + '\n' + lift(WORKER, 'kvPut') + '\n' +
    lift(WORKER, 'tdAiUrl') + '\n' + lift(WORKER, 'tdUnits') + '\n' + lift(WORKER, 'tdOff') + '\n' + lift(WORKER, 'tdPutChanged') + '\n' + lift(WORKER, 'tdAutoPrompts') + '\n' +
    lift(WORKER, 'getAnalysisConfig') + '\n' + lift(WORKER, 'setAnalysisConfig') + '\n' +
    'return { getAnalysisConfig, setAnalysisConfig };'
  )();
  (async () => {
    await w.setAnalysisConfig(env, {
      name: 'Morning', text: 'read SPY', searches: ['spy premarket'],
      aiUrl: 'https://anthonyn99.github.io/A1/magi.html',
      magiUnits: ['claude', 'CHATGPT', 'claude', 'notamodel', ''],
    });
    const got = await w.getAnalysisConfig(env);
    ok('the units come back', got && got.magiUnits.join(',') === 'claude,chatgpt', got && got.magiUnits);
    ok('  case-folded, de-duplicated, and junk dropped', got.magiUnits.length === 2);
    ok('the destination survives with them', got.aiUrl.endsWith('/magi.html'), got.aiUrl);
    // Switching back to a chat site must clear them, or the launcher would keep
    // convening a council the Analysis tab is no longer set to.
    await w.setAnalysisConfig(env, { name: 'Morning', text: 'read SPY', searches: [], aiUrl: 'https://chatgpt.com/' });
    const back = await w.getAnalysisConfig(env);
    ok('switching back to a chat site clears them', back.magiUnits.length === 0, back.magiUnits);
    // A config written before this field existed reads as "no units", not as junk.
    kv['td_analysis_prompt'] = JSON.stringify({ name: 'Old', text: 'x', searches: [] });
    const old = await w.getAnalysisConfig(env);
    ok('a pre-MAGI config is not mistaken for one', old.magiUnits.length === 0);
    // TradeHub's standing prompts (2026-11-09) ride along for Tony's engine.
    await w.setAnalysisConfig(env, { name: 'Morning', text: 'read SPY', searches: [],
      auto: { movers: { name: 'Movers', text: ' What moved it? ' }, weekly: { name: 'W', text: '' }, junk: { text: 'x' } } });
    const au = await w.getAnalysisConfig(env);
    ok('the standing prompts come back, trimmed; an empty or unknown one is dropped', JSON.stringify(au.auto) === JSON.stringify({ movers: { name: 'Movers', text: 'What moved it?' } }), JSON.stringify(au.auto));
    ok('a config without them reads as none', JSON.stringify(old.auto) === '{}', JSON.stringify(old.auto));

    console.log(`\n  ${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  })();
}
})();
