#!/usr/bin/env node
/**
 * The self-cleanup system: cleanup-rules.json, sweep.js and their callers.
 *
 * WHY THIS FILE EXISTS
 * A cleanup that deletes the wrong thing destroys data, and one that runs too
 * often spends quota. Both look fine until they don't. These are the hard rules
 * from docs/Notebook/myjournal-strip-plan.md Phase 4, checked where the code allows:
 *
 *   - no Firestore reads, at most 25 deletes per sweep, once a day, never
 *     before the boot write guard clears
 *   - KV deletes only on a request that already happens (no list, no cron)
 *   - fail closed on bad rules or unusable storage
 *   - "delete": false really is a dry run
 *   - a key or doc on the dead list is not used by any live code
 *
 * The behavioural half runs the SHIPPED sweep.js in jsdom.
 * magi/tests/test_sweep.py covers the MAGI disk half.
 *
 * Run: node tests/cleanup-rules.test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const RULES = JSON.parse(read('Rules/cleanup-rules.json'));
const SWEEP = read('Shared/sweep.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 300) : '')); }
};

// ── The registry ──────────────────────────────────────────────────────────
console.log('\nThe registry');
const L = RULES.limits;
ok('at most 25 Firestore deletes per sweep', L.firestoreDeletesPerSweep > 0 && L.firestoreDeletesPerSweep <= 25);
ok('zero Firestore reads per sweep', L.firestoreReadsPerSweep === 0);
ok('KV deletes capped at 20/day/account (2% of 1000)', L.kvDeletesPerDayPerAccount <= 20);
ok('one sweep per program per day', L.sweepsPerProgramPerDay === 1);
ok('age caps: screenshots/dumps 7, error logs 14, failed jobs/dead queues 30',
  JSON.stringify(RULES.ageDays) === JSON.stringify({ screenshot: 7, debugDump: 7, errorLog: 14, failedJob: 30, deadQueue: 30 }));

const ids = new Set();
for (const it of RULES.items) {
  const tag = it.id || '(no id)';
  ok(`${tag}: has an owner, a reason, a category, a cap and a delete flag`,
    it.id && it.owner && it.reason && ['failed', 'unused', 'outdated', 'corrupt'].includes(it.category) &&
    typeof it.capDays === 'number' && typeof it.delete === 'boolean' && it.program);
  ok(`${tag}: unique id`, !ids.has(it.id)); ids.add(it.id);
  if (it.kind) ok(`${tag}: its cap matches ageDays.${it.kind}`, RULES.ageDays[it.kind] === it.capDays);
  if (it.delete) ok(`${tag}: deletion on only with a recorded approval`, typeof it.approved === 'string' && it.approved.length > 10);
}

// ── Dead keys and docs are dead ───────────────────────────────────────────
// A key on the list must not be read or written by anything live. Same origin
// means every page shares localStorage, so the whole repo is checked (V1 too).
console.log('\nNothing live uses what the registry calls trash');
// A gitignored file is never published, so it is not "live": V1/TradeBoard/
// index.html is a local, ignored copy that still mentions fcm_pv_purge_v1, and
// scanning it failed this check on every PC that happened to have it.
let _ignored = null;
function ignored(p) {
  if (_ignored === null) {
    try {
      const out = require('child_process').execSync('git ls-files --others --ignored --exclude-standard', { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      _ignored = new Set(out.split(/\r?\n/).filter(Boolean).map((f) => path.join(ROOT, f)));
    } catch (e) { _ignored = new Set(); }
  }
  return _ignored.has(p);
}
function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', '.venv', 'profiles', 'data', 'artifacts', 'tests', 'docs', 'Index Backups'].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(html|js|mjs|py)$/.test(e.name) && e.name !== 'Shared/sweep.js' && !ignored(p)) out.push(p);
  }
  return out;
}
// The programs that moved to A1-Priv (tests/moved.js) still use these stores
// and still load sweep.js from here, so their code counts as live too. Without
// that checkout a rule could be "proven" dead while TradeHub still reads it.
// A1\Vault is a junction into it, so skip that and read the real folder.
const M = require('./moved');
const priv = fs.existsSync(M.PRIV)
  ? fs.readdirSync(M.PRIV).filter((f) => f.endsWith('.html')).map((f) => path.join(M.PRIV, f))
      .concat(fs.readdirSync(path.join(M.PRIV, 'Vault')).filter((f) => /\.js$/.test(f) && !/\.test\.js$/.test(f)).map((f) => path.join(M.PRIV, 'Vault', f)))
  : [];
if (!priv.length) M.skipNote('the A1-Priv programs (their keys cannot be checked)');
const a1Live = walk(ROOT, []).filter((p) => !M.isMoved(path.relative(ROOT, p)))
  .map((p) => [path.relative(ROOT, p), fs.readFileSync(p, 'utf8')]);
const privLive = priv.map((p) => [path.relative(ROOT, p), fs.readFileSync(p, 'utf8')]);
// An item with an "origin" runs on that host only, so only code served there
// counts. A1-Priv's pages also run A1's shared scripts (LifeHub, Notebook,
// tabsync, Guardian...), so every A1 file stays in its set; the A1 set leaves
// out A1-Priv, whose pages never run on github.io.
const ORIGINS = { a1: a1Live, 'a1-priv': a1Live.concat(privLive) };
const live = a1Live.concat(privLive);
const usedBy = (needle, origin) => (origin ? ORIGINS[origin] : live)
  .filter(([, src]) => src.includes(needle)).map(([p]) => p);
for (const it of RULES.items) {
  if (it.origin !== undefined) ok(`${it.id}: origin '${it.origin}' is a known host`, !!ORIGINS[it.origin]);
}
// Every A1-Priv page loads the sweep, so an item for any of them just works.
// A forwarding stub (A1-Priv's solace.html → Everwell) is not a program and runs nothing.
// Every A1-Priv page sits at its root (docs/layout.md). A forwarding stub is
// not a program and runs nothing.
const isStub = (page) => { const s = fs.readFileSync(path.join(M.PRIV, page), 'utf8'); return s.length < 4000 && /location\.replace\('https:/.test(s); };
for (const page of fs.existsSync(M.PRIV) ? fs.readdirSync(M.PRIV).filter((f) => f.endsWith('.html') && !isStub(f)) : []) {
  const prog = page.replace(/\.html$/, '');
  ok(`A1-Priv ${page} loads sweep.js as data-program="${prog}"`,
    new RegExp(`<script src="https://anthonyn99\\.github\\.io/A1/Shared/sweep\\.js" data-program="${prog}" defer></script>`).test(M.read(page)));
}
if (fs.existsSync(M.PRIV)) ok('A1-Priv has its program pages at its root', fs.readdirSync(M.PRIV).filter((f) => f.endsWith('.html')).length >= 6);
for (const it of RULES.items.filter((i) => i.store === 'localStorage')) {
  for (const k of [...(it.exact || []), ...(it.prefix || [])]) {
    const hits = usedBy(k, it.origin);
    ok(`${it.id}: '${k}' is not used by live code`, hits.length === 0, hits.join(', '));
  }
}
for (const it of RULES.items.filter((i) => i.store === 'firestore')) {
  const id = it.doc.split('/').pop();
  const hits = usedBy(id);
  ok(`${it.id}: '${it.doc}' is not used by live code`, hits.length === 0, hits.join(', '));
}

// ── Wiring ────────────────────────────────────────────────────────────────
console.log('\nWiring');
const browserPrograms = new Set(RULES.items.filter((i) => ['localStorage', 'firestore', 'indexeddb'].includes(i.store)).map((i) => i.program));
for (const prog of browserPrograms) {
  // Each program's page, in its own folder (docs/layout.md); A1-Priv's by name.
  const PAGE_OF = { index: 'index.html', magi: 'magi.html', mylist: 'mylist.html', shield: 'shield.html',
    studyos: 'V1/studyos.html', wellness: 'V1/wellness.html', shruti: 'shruti.html' };
  const page = PAGE_OF[prog] || prog + '.html';
  if (M.isMoved(page) && !M.has(page)) { M.skipNote(page); continue; }
  // RiftLab has its own repository since 2026-12-28, beside this one; its old page here only forwards.
  const own = prog === 'riftlab' ? path.join(ROOT, '..', 'RiftLab', 'index.html') : null;
  if (own && !fs.existsSync(own)) { M.skipNote(page); continue; }
  const html = own ? fs.readFileSync(own, 'utf8') : M.isMoved(page) ? M.read(page) : fs.existsSync(path.join(ROOT, page)) ? read(page) : '';
  // A moved page loads it from A1's host by absolute URL.
  ok(`${page} loads sweep.js as data-program="${prog}"`,
    new RegExp(`<script src="((?:\\.\\./)*|https://anthonyn99\\.github\\.io/A1/)Shared/sweep\\.js" data-program="${prog}" defer></script>`).test(html));
}
const sos = read('V1/StudyOS/js/studyos.js');
ok('studyos.js: the orphan-file adapter waits for applied server state',
  /ready: \(\) => !!\(window\._fbSosServerSeen && window\._fbSosServerSeen\(\)\)/.test(sos));
ok('studyos.js: the adapter never lists a file stamped within a day', /now - Number\(m\[1\]\) < 864e5\) continue;/.test(sos));
ok('studyos.js: the adapter re-checks the reference before deleting', /if \(_sosReferencedFileIds\(\)\.has\(id\)\) throw/.test(sos));
ok('studyos.js: removing a class or module drops its files', (sos.match(/_sosDropFilesOf\(/g) || []).length >= 5);
const fbs = read('V1/StudyOS/js/firebase-sync.js');
const snapAt = fbs.indexOf('_sosUnsubscribe = onSnapshot(');
const snapSrc = fbs.slice(snapAt, fbs.indexOf('}, (err) =>', snapAt));
ok('firebase-sync.js: StudyOS unlocks writes only AFTER emitting the server data',
  snapSrc.indexOf('_sosEmitRemote(') > 0 && snapSrc.indexOf('_sosEmitRemote(') < snapSrc.indexOf('_sosMarkServerSeen()'));
const index = read('index.html');
ok('index.html: the Firestore adapter waits for the MyJournal write guard (Notebook.fb)',
  /window\._a1SweepFirestore = \{\s*ready: \(\) => window\.Notebook\.fb\.serverSeen\('tj'\),\s*del: \(path\) => deleteDoc\(doc\(db, path\)\),\s*\};/.test(index));
ok('index.html: the old per-load mjd purge is gone (the registry owns it)', !/purgeLeftovers/.test(index));

ok('sweep.js makes no Firestore read of any kind',
  !/\b(getDoc|getDocs|getDocFromServer|getDocFromCache|onSnapshot|collection|query)\s*\(/.test(SWEEP));
ok('sweep.js only accepts fixed dashboards/<id> paths', /DOC_RE = \/\^dashboards\\\/\[A-Za-z0-9_-\]\+\$\//.test(SWEEP));
ok('sweep.js first-run delay matches the registry', SWEEP.includes('setTimeout(later, ' + L.firstRunDelayMs + ')'));
ok('sweep.js stamps the day BEFORE fetching the rules',
  SWEEP.indexOf('set(STAMP, today())') > 0 && SWEEP.indexOf('set(STAMP, today())') < SWEEP.indexOf('fetch(RULES_URL'));

for (const it of RULES.items.filter((i) => i.store === 'kv')) {
  const src = read(it.program + '/worker.js');
  const flag = /const SWEEP_STALE_TOKENS = (true|false);/.exec(src);
  ok(`${it.id}: the worker's switch matches "delete": ${it.delete}`, flag && flag[1] === String(it.delete));
  ok(`${it.id}: deletes only a token whose lock version is stale`,
    /if \(cur && rec\.v !== cur\) await dropStaleToken\(env, token\);/.test(src));
  ok(`${it.id}: no KV list (no discovery pass)`, !/\.list\(/.test(src.slice(src.indexOf('async function dropStaleToken'), src.indexOf('async function dropStaleToken') + 400)));
}

const launch = read('tools/trading-auto-launch/launch.py');
for (const it of RULES.items.filter((i) => i.program === 'trading-auto-launch')) {
  ok(`${it.id}: launch.py keeps the same ${it.capDays} days`, new RegExp(`^LOG_KEEP_DAYS = ${it.capDays}$`, 'm').test(launch));
  ok(`${it.id}: launch.py trims on every run`, /args = parser\.parse_args\(\)\r?\n\s+trim_logs\(\)/.test(launch));
}

// A1-Priv's watcher trims its own log at start and again each new day it runs.
// (A1's twin lives outside any repo, in C:\Users\antho\Scripts, so only this one
// can be pinned here.)
const autosync = path.join(M.PRIV, 'tools', 'autosync.ps1');
for (const it of RULES.items.filter((i) => i.program === 'A1-Priv/tools/autosync.ps1')) {
  if (!fs.existsSync(autosync)) { M.skipNote('tools/autosync.ps1'); continue; }
  const ps = fs.readFileSync(autosync, 'utf8');
  ok(`${it.id}: autosync.ps1 keeps the same ${it.capDays} days`, new RegExp(`^\\$logKeepDays = ${it.capDays}\\r?$`, 'm').test(ps));
  ok(`${it.id}: autosync.ps1 trims before it starts logging`,
    /^Trim-Log\r?$/m.test(ps) && ps.search(/^Trim-Log\r?$/m) < ps.indexOf('Write-Log "Auto-sync started'));
  ok(`${it.id}: autosync.ps1 trims again each new day while it runs (weeks of uptime)`,
    /while \(\$true\) \{\s*try \{\s*if \(\(Get-Date\)\.Date -gt \$lastTrimDay\) \{ Trim-Log; \$lastTrimDay = \(Get-Date\)\.Date \}/.test(ps));
}

// ── Behaviour: the shipped sweep.js ───────────────────────────────────────
function boot({ rules = RULES, storage = true, adapter, seed = {}, program = 'index', idb, cloud, full = false,
  url = 'https://example.test/A1/index.html' } = {}) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url,
    runScripts: 'outside-only',
    beforeParse(w) {
      if (!storage) Object.defineProperty(w, 'localStorage', { get() { throw new Error('SecurityError'); } });
      else for (const [k, v] of Object.entries(seed)) w.localStorage.setItem(k, v);
      if (full) {
        // A full store: every write throws QuotaExceededError until something is removed.
        const P = w.Storage.prototype, set0 = P.setItem, rm0 = P.removeItem;
        let isFull = true;
        P.setItem = function (k, v) { if (isFull) throw new w.DOMException('quota', 'QuotaExceededError'); return set0.call(this, k, v); };
        P.removeItem = function (k) { const had = this.getItem(k) !== null; rm0.call(this, k); if (had) isFull = false; };
      }
      if (idb) w._a1SweepIdb = idb;
      if (cloud) w._a1SweepCloud = cloud;
      w.fetch = async () => ({ ok: true, json: async () => JSON.parse(JSON.stringify(rules)) });
      if (adapter) w._a1SweepFirestore = adapter;
    },
  });
  const w = dom.window;
  const s = w.document.createElement('script');
  s.setAttribute('data-program', program);
  Object.defineProperty(w.document, 'currentScript', { configurable: true, get: () => s });
  w.eval(SWEEP);
  // The shipped sweep waits up to 30 min for a page adapter to be ready; the
  // cases here say how long, or get no wait at all.
  const run0 = w.A1Sweep.run;
  w.A1Sweep.run = (o = {}) => run0(Object.assign({ readyWaitMs: 0 }, o));
  return w;
}
const clone = () => JSON.parse(JSON.stringify(RULES));

(async () => {
  console.log('\nBehaviour');

  // The shipped rules: every listed key goes, nothing else does.
  {
    const w = boot({ seed: { mjd_cache: '1', mjd_tok_x: '1', warden_kc_colmap: '1', fcm_pv_purge_v1: '1',
      pv_cfg_v1: '1', pv_sched_v1: '1', keep_me: '1' } });
    const rep = await w.A1Sweep.run();
    ok('every listed key is deleted', ['mjd_cache', 'mjd_tok_x', 'warden_kc_colmap', 'fcm_pv_purge_v1']
      .every((k) => w.localStorage.getItem(k) === null), rep.deleted);
    ok('an unlisted key is untouched', w.localStorage.getItem('keep_me') === '1');
    ok("RiftIQ's live ProView keys are untouched", w.localStorage.getItem('pv_cfg_v1') === '1' && w.localStorage.getItem('pv_sched_v1') === '1');
    const again = await w.A1Sweep.run();
    ok('once a day: a second run the same day does nothing', again.skipped.includes('already swept today'));
  }

  // "delete": false is a dry run: listed, left alone, and no Firestore call.
  {
    const r = clone();
    r.items.forEach((i) => { if (i.id === 'warden-leftovers' || i.store === 'firestore') i.delete = false; });
    const calls = [];
    const w = boot({ rules: r, seed: { mjd_cache: '1', warden_kc_colmap: '1' },
      adapter: { ready: () => true, del: async (p) => { calls.push(p); } } });
    const rep = await w.A1Sweep.run();
    ok('an approved item is deleted', w.localStorage.getItem('mjd_cache') === null);
    ok('a dry-run item is only listed', w.localStorage.getItem('warden_kc_colmap') === '1' &&
      rep.wouldDelete.some((x) => x.includes('warden_kc_colmap')));
    ok('a dry-run Firestore item is listed, not run', calls.length === 0 && rep.wouldDelete.some((x) => x.includes('myjournal_docs')));
  }

  // Storage that throws (Veda's Brave): nothing happens, no crash.
  {
    const w = boot({ storage: false });
    const rep = await w.A1Sweep.run();
    ok('unusable storage stops the sweep', rep.error && /unavailable/.test(rep.error));
  }

  // Bad rules: nothing deleted.
  {
    const r = clone(); r.items.push({ id: 'x', store: 'localStorage', program: 'index', category: 'unused', capDays: 3,
      exact: ['keep_me'], owner: 'o', reason: 'r', delete: true });
    const w = boot({ rules: r, seed: { mjd_cache: '1', keep_me: '1' } });
    const rep = await w.A1Sweep.run();
    ok('a bad rule fails the whole run closed', rep.error && w.localStorage.getItem('mjd_cache') === '1' && w.localStorage.getItem('keep_me') === '1');
  }
  {
    const r = clone(); r.limits.firestoreDeletesPerSweep = 500;
    const w = boot({ rules: r, seed: { mjd_cache: '1' } });
    const rep = await w.A1Sweep.run();
    ok('a delete cap over 25 in the rules fails closed', rep.error && w.localStorage.getItem('mjd_cache') === '1');
  }
  {
    const r = clone(); r.items.push({ id: 'y', store: 'firestore', program: 'index', category: 'unused', capDays: 0,
      doc: 'dashboards/main/../x', owner: 'o', reason: 'r', delete: true });
    const w = boot({ rules: r });
    ok('a doc path that is not a fixed dashboards id fails closed', (await w.A1Sweep.run()).error);
  }

  // Firestore: the cap, the write guard, no repeats.
  {
    const r = clone();
    r.items = r.items.filter((i) => i.store !== 'firestore');
    for (let i = 0; i < 30; i++) r.items.push({ id: 'd' + i, store: 'firestore', program: 'index', category: 'unused',
      capDays: 0, doc: 'dashboards/dead_' + i, owner: 'o', reason: 'r', delete: true, approved: 'test fixture only' });
    const calls = [];
    const adapter = { ready: () => true, del: async (p) => { calls.push(p); } };
    const w = boot({ rules: r, adapter });
    await w.A1Sweep.run();
    ok('at most 25 Firestore deletes in one sweep', calls.length === 25, calls.length);
    await w.A1Sweep.run({ force: true });
    ok('a doc already deleted is never deleted again', calls.length === 30 && new Set(calls).size === 30, calls.length);

    const blocked = [];
    const w2 = boot({ rules: r, adapter: { ready: () => false, del: async (p) => { blocked.push(p); } } });
    const rep = await w2.A1Sweep.run();
    ok('nothing is deleted while the write guard is up', blocked.length === 0 && rep.skipped.some((x) => /write guard/.test(x)));
  }

  // A FULL store (Veda's Brave): the localStorage items still go, which frees
  // room, and the day is stamped after them.
  {
    const w = boot({ full: true, seed: { mjd_cache: '1', keep_me: '1' } });
    const rep = await w.A1Sweep.run();
    ok('a full store still sweeps its localStorage items', w.localStorage.getItem('mjd_cache') === null && !rep.error, rep.error);
    ok('a full store is stamped once the sweep freed room', w.localStorage.getItem('a1_sweep_day:index') !== null);
    ok('a full store leaves unlisted keys alone', w.localStorage.getItem('keep_me') === '1');
  }
  {
    const w = boot({ full: true, seed: { keep_me: '1' } });
    const calls = [];
    const r = clone();
    r.items = r.items.filter((i) => i.store !== 'localStorage');
    const w2 = boot({ full: true, rules: r, seed: { keep_me: '1' }, adapter: { ready: () => true, del: async (p) => { calls.push(p); } } });
    const rep = await w2.A1Sweep.run();
    ok('a store still full after the removals stops before Firestore', rep.error && /still full/.test(rep.error) && calls.length === 0, rep.error);
    void w;
  }

  // IndexedDB: the page adapter lists, the sweep enforces ready, dry run and the cap.
  {
    const mk = (ready) => {
      const gone = [];
      const keys = Array.from({ length: 30 }, (_, i) => ({ key: 'sf_' + i, label: 'file ' + i }));
      return { gone, a: { 'studyos-orphan-files': { ready: () => ready, list: async () => keys.filter((k) => !gone.includes(k.key)), del: async (k) => { gone.push(k); } } } };
    };
    const t1 = mk(true);
    const w = boot({ program: 'studyos', idb: t1.a });
    const rep = await w.A1Sweep.run();
    ok('studyos: at most 25 IndexedDB deletes in one sweep', t1.gone.length === 25, t1.gone.length);
    ok('studyos: deletions are reported', rep.deleted.filter((x) => /IndexedDB/.test(x)).length === 25);

    const t2 = mk(false);
    const w2 = boot({ program: 'studyos', idb: t2.a });
    const rep2 = await w2.A1Sweep.run();
    ok('studyos: nothing goes before the adapter is ready', t2.gone.length === 0 && rep2.skipped.some((x) => /not ready/.test(x)));

    const r = clone(); r.items.find((i) => i.id === 'studyos-orphan-files').delete = false;
    const t3 = mk(true);
    const w3 = boot({ program: 'studyos', rules: r, idb: t3.a });
    const rep3 = await w3.A1Sweep.run();
    ok('studyos: "delete": false only lists', t3.gone.length === 0 && rep3.wouldDelete.length === 30);

    const r4 = clone(); r4.items.find((i) => i.id === 'studyos-orphan-files').capDays = 0;
    const w4 = boot({ program: 'studyos', rules: r4, idb: mk(true).a });
    ok('an IndexedDB item with capDays < 1 fails closed', (await w4.A1Sweep.run()).error);

    const r5 = clone(); r5.limits.idbDeletesPerSweep = 100;
    const w5 = boot({ program: 'studyos', rules: r5, idb: mk(true).a });
    ok('an IndexedDB delete cap over 25 fails closed', (await w5.A1Sweep.run()).error);

    // Cloud files: same adapter contract, but the KV budget (20) caps them.
    const cloudGone = [];
    const cloudKeys = Array.from({ length: 30 }, (_, i) => ({ key: 'sf_c' + i }));
    const cloud = { 'studyos-orphan-cloud-files': { ready: () => true, list: async () => cloudKeys.filter((k) => !cloudGone.includes(k.key)), del: async (k) => { cloudGone.push(k); } } };
    const wc = boot({ program: 'studyos', idb: mk(true).a, cloud });
    await wc.A1Sweep.run();
    ok('studyos: at most 20 cloud deletes in one sweep (the KV budget)', cloudGone.length === 20, cloudGone.length);
    const rk = clone(); rk.limits.kvDeletesPerDayPerAccount = 50;
    const wk = boot({ program: 'studyos', rules: rk, cloud });
    ok('a KV budget over 20 fails closed', (await wk.A1Sweep.run()).error);

    const w6 = boot({ program: 'index', idb: mk(true).a });
    const rep6 = await w6.A1Sweep.run();
    ok("another program's page never runs StudyOS's item", !rep6.deleted.some((x) => /IndexedDB/.test(x)));
  }

  // Origins: A1 and A1-Priv keep separate localStorage, so an item with an
  // "origin" runs on that host only.
  {
    const ro = clone();
    ro.items.push({ id: 'only-a1', store: 'localStorage', program: 'index', origin: 'a1', category: 'unused',
      capDays: 0, exact: ['dead_here'], owner: 't', reason: 't', delete: true, approved: 'test fixture only' });
    const wa = boot({ rules: ro, seed: { dead_here: '1' }, url: 'https://anthonyn99.github.io/A1/index.html' });
    await wa.A1Sweep.run();
    ok('an origin:"a1" item runs on anthonyn99.github.io', wa.localStorage.getItem('dead_here') === null);
    const wp = boot({ rules: ro, seed: { dead_here: '1' }, url: 'https://a1-priv.av1.workers.dev/index.html' });
    const repP = await wp.A1Sweep.run();
    ok('and never on a1-priv, where the key may be live', wp.localStorage.getItem('dead_here') === '1' && !repP.error, repP.error);
    const ru = clone(); ru.items[0].origin = 'elsewhere';
    ok('an unknown origin fails closed', (await boot({ rules: ru }).A1Sweep.run()).error);
    // moved-programs-old-origin is approved but held until its notBefore day:
    // a dry run before it, deleted from it on, with nobody switching it on.
    const mp = RULES.items.find((i) => i.id === 'moved-programs-old-origin');
    ok('moved-programs-old-origin waits for 2026-11-10', mp.delete === true && mp.notBefore === '2026-11-10');
    const asOf = (iso) => { const r = clone(); r.items.find((i) => i.id === mp.id).notBefore = iso; return r; };
    const wd = boot({ rules: asOf('2999-01-01'), seed: { tb_quick_prompt: '1' }, url: 'https://anthonyn99.github.io/A1/index.html' });
    const repD = await wd.A1Sweep.run();
    ok('…before that day it only lists the old keys', wd.localStorage.getItem('tb_quick_prompt') === '1' &&
      repD.wouldDelete.some((x) => x === 'moved-programs-old-origin: localStorage tb_quick_prompt'), repD.wouldDelete);
    const we = boot({ rules: asOf('2000-01-01'), seed: { tb_quick_prompt: '1' }, url: 'https://anthonyn99.github.io/A1/index.html' });
    await we.A1Sweep.run();
    ok('…and from it they go on their own', we.localStorage.getItem('tb_quick_prompt') === null);
  }

  // "notBefore": an approved item stays a dry run until that local day, then goes on its own.
  {
    const ymd = (off) => { const d = new Date(); d.setDate(d.getDate() + off); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
    const withNb = (nb) => { const r = clone(); r.items.push({ id: 'graced', store: 'localStorage', program: 'index', category: 'unused',
      capDays: 0, exact: ['graced_key'], owner: 't', reason: 't', delete: true, approved: 'test fixture only', notBefore: nb }); return r; };
    const wf = boot({ rules: withNb(ymd(1)), seed: { graced_key: '1' } });
    const repF = await wf.A1Sweep.run();
    ok('notBefore tomorrow: listed, not deleted', wf.localStorage.getItem('graced_key') === '1' && repF.wouldDelete.includes('graced: localStorage graced_key'), repF.wouldDelete);
    const wt = boot({ rules: withNb(ymd(0)), seed: { graced_key: '1' } });
    await wt.A1Sweep.run();
    ok('notBefore today: deleted on its own', wt.localStorage.getItem('graced_key') === null);
    const wb = boot({ rules: withNb('11/10/2026'), seed: { graced_key: '1' } });
    const repB = await wb.A1Sweep.run();
    ok('a malformed notBefore fails closed', !!repB.error && wb.localStorage.getItem('graced_key') === '1', repB.error);
  }

  // A Firestore guard that clears after the first minute is waited for, not skipped for the day.
  {
    const r = clone(); r.items.forEach((i) => { if (i.store !== 'firestore') i.delete = false; });
    let isReady = false; const calls = [];
    const w = boot({ rules: r, adapter: { ready: () => isReady, del: async (p) => { calls.push(p); } } });
    setTimeout(() => { isReady = true; }, 300);
    const rep = await w.A1Sweep.run({ readyWaitMs: 5000 });
    ok('a late-clearing Firestore guard is waited for, then the doc goes', calls.includes('dashboards/myjournal_docs') && !rep.skipped.length, JSON.stringify(rep.skipped));
    const w2 = boot({ rules: r, adapter: { ready: () => false, del: async (p) => { calls.push(p); } } });
    const t0 = Date.now();
    const rep2 = await w2.A1Sweep.run({ readyWaitMs: 400 });
    ok('…and a guard that never clears is given up on after the wait', Date.now() - t0 >= 350 && rep2.skipped.some((x) => /not ready/.test(x)));
    ok('the shipped wait is 30 minutes, polled every 15 s', /READY_WAIT_MS = 30 \* 60000, READY_POLL_MS = 15000/.test(SWEEP));
  }

  // The first run is counted from the script, not from window "load", which a
  // page holding a frame open may never fire (A1-Priv's sweeps never ran).
  ok('the first run does not wait for the load event', !/addEventListener\('load'/.test(SWEEP) && /\n  setTimeout\(later, \d+\);\n/.test(SWEEP));

  console.log(`\n  ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
