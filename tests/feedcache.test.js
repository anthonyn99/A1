// Shared/feedcache.js: a collection kept on the device, only changes read
// (Insight's engine, shared 2026-12-24 with Finance and Wellness). The engine's
// core behavior is proven against a fake Firestore by A1-Priv's
// tests/insight-feed.test.js; this covers what sharing added (a numeric sort
// key, a larger window, local() for the page's own writes) and that Finance and
// Wellness drive it correctly, with their old live query as the fallback.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
let passed = 0; const fails = [];
const ok = (name, cond, extra) => { if (cond) { passed++; console.log('  ✓ ' + name); } else { fails.push(name); console.log('  ✗ FAIL: ' + name + (extra ? '  -> ' + extra : '')); } };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

const win = {};
vm.runInNewContext(read('Shared/feedcache.js'), { window: win, setTimeout, clearTimeout, indexedDB: undefined, Map, Object, Number, String, Math, Promise, Error });
const FC = win.A1FeedCache;

function harness(docs, opts) {
  const H = { reads: 0, renders: [], legacy: null, saved: null, listeners: [] };
  const all = () => Object.keys(docs).map((id) => ({ id, doc: docs[id] }));
  H.io = Object.assign({
    load: async () => null,
    save: (r) => { H.saved = r; },
    clear: () => {},
    now: () => 2e12,
    render: (l) => H.renders.push(l),
    ok: () => {},
    legacy: (why) => { H.legacy = why; },
    fullFetch: async () => { H.reads += Object.keys(docs).length; return all(); },
    listenSince: (ms, on) => { const ch = all().filter((d) => (d.doc.updatedAt || 0) >= ms); H.reads += ch.length || 1; setTimeout(() => on(ch.map((d) => ({ type: 'added', id: d.id, doc: d.doc }))), 0); return () => {}; },
    count: async () => { H.reads += 1; return Object.keys(docs).length; },
  }, opts || {});
  H.feed = FC.engine(H.io);
  H.last = () => H.renders[H.renders.length - 1] || [];
  return H;
}

(async () => {
  console.log('The shared engine');
  ok('A1FeedCache exposes engine and idbStore', FC && typeof FC.engine === 'function' && typeof FC.idbStore === 'function');

  {
    const docs = {}; for (let i = 0; i < 5; i++) docs['e' + i] = { id: 'e' + i, timestamp: 1000 + i * 7, updatedAt: 10 };
    docs.e9 = { id: 'e9', timestamp: 999, updatedAt: 10 };
    const H = harness(docs, { sortKey: 'timestamp' }); await H.feed.start(); await tick(10);
    ok('a numeric sort key sorts newest first', H.last().map((d) => d.id).join() === 'e4,e3,e2,e1,e0,e9', H.last().map((d) => d.id).join());
    ok('it goes live (no fallback)', H.legacy === null);
    H.feed.local([{ type: 'removed', id: 'e2' }, { type: 'added', id: 'n1', doc: { id: 'n1', timestamp: 5000, updatedAt: 20 } }]);
    ok('local() applies the page\'s own writes at once', H.last().map((d) => d.id).join() === 'n1,e4,e3,e1,e0,e9', H.last().map((d) => d.id).join());
  }
  {
    const docs = {}; for (let i = 0; i < 2500; i++) docs['e' + i] = { id: 'e' + i, timestamp: i, updatedAt: 1 };
    const small = harness(docs); await small.feed.start(); await tick(10);
    ok('the default window still stops at 2,000 (old live query instead)', small.legacy === 'over window');
    const big = harness(docs, { max: 50000, sortKey: 'timestamp' }); await big.feed.start(); await tick(10);
    ok('a larger window (Wellness) holds 2,500', big.legacy === null && big.last().length === 2500);
  }
  {
    const docs = {}; for (let i = 0; i < 300; i++) docs['e' + i] = { id: 'e' + i, date: '2026-12-01', updatedAt: 1e12 + i * 3600e3 };   // an hour apart
    const first = harness(docs); await first.feed.start(); await tick(500);
    const rec = first.saved;
    const again = harness(docs, { load: async () => JSON.parse(JSON.stringify(rec)) });
    await again.feed.start(); await tick(10);
    ok('a second open reads only what changed (not the 300 again)', !!rec && again.reads < 20, String(again.reads));
    ok('a second open paints from the device first', again.renders.length >= 1 && again.renders[0].length === 300);
  }

  console.log('\nFinance and Wellness drive it');
  const fin = read('V1/finance.html'), wl = read('V1/wellness.html');
  for (const [name, src, store] of [['Finance', fin, "idbStore('finance_cache', 'plaid')"], ['Wellness', wl, "idbStore('wellness_cache', 'entries')"]]) {
    ok(name + ' loads the shared file', src.includes('<script src="https://anthonyn99.github.io/A1/Shared/feedcache.js"></script>'));
    ok(name + ' keeps its cache in its own store', src.includes(store));
    ok(name + ' listens for changes only (where updatedAt >=) and recounts with count()', /where\('updatedAt', '>=', ms\)/.test(src) && /getCountFromServer\(/.test(src));
    ok(name + ' falls back to its old live query without the shared file', /: null;\n\s*if \(/.test(src) || /\) : null;/.test(src));
  }
  ok('Finance recounts on each worker sync (its meta stamp)', /if \(plaidFeed\) \{ try \{ plaidFeed\.onMeta\(\); \} catch \(e\) \{\} \}/.test(fin));
  ok('Wellness no longer reads every entry twice on open', !/const es = await guard\('Load entries'[^\n]*\n[^\n]*\n\s*state\.loaded = true/.test(wl) && /await Promise\.race\(\[entryFeed\.start\(\), entryFirstPaint\]\)/.test(wl));
  ok('Wellness stamps updatedAt on every entry write', /createdAt: Date\.now\(\), updatedAt: Date\.now\(\), values/.test(wl) && /updateDoc\(doc\(db, ENTRIES_PATH, id\), \{ timestamp: ts, values, updatedAt: at \}\)/.test(wl));
  ok('Wellness tells other devices about a delete (entriesAt) and recounts on it', /entriesAt: Date\.now\(\)/.test(wl) && /entryFeed\.onMeta\(\)/.test(wl));
  ok('finance-api stamps updatedAt on every transaction it writes', /updatedAt: Date\.now\(\),\n  \};\n\}\n\/\/ PLAID's/.test(read('V1/workers/finance-api/src/index.js')));

  console.log('\n' + passed + ' passed, ' + fails.length + ' failed');
  if (fails.length) process.exit(1);
})().catch((e) => { console.log(e); process.exit(1); });
