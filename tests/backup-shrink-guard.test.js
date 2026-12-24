/* A1Backup: the shrink guard must remember its baseline across reloads.

   WHY THIS FILE EXISTS (D-103)
   The last accepted summary lived in memory only, so the first capture after
   every page load was accepted however small it was -- exactly the "phone
   reopens, syncs an emptied state, captures it" case the backup exists for.
   The document-count check was also dead (`observed` only gains keys). The
   baseline is now persisted in the vault (meta/lastSummary) and compared per
   document.

   Runs the shipped Backup/backup.js in a vm over a fake IndexedDB. A second
   boot() on the same shared object is a page reload.

   Run: node tests/backup-shrink-guard.test.js */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { webcrypto } = require('crypto');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'Backup/backup.js'), 'utf8');

let pass = 0; const failures = [];
function t(name, cond, detail) {
  if (cond) { pass++; console.log('  PASS  ' + name + (detail ? '  [' + detail + ']' : '')); }
  else { failures.push(name + (detail ? '\n      ' + detail : '')); console.log('  FAIL  ' + name + (detail ? '  [' + detail + ']' : '')); }
}
function section(s) { console.log('\n' + s); }

// Minimal in-memory IndexedDB: open, createObjectStore, get/put/getAllKeys.
function fakeIndexedDB(dbs) {
  return {
    open(name) {
      const r = {};
      setImmediate(() => {
        const fresh = !dbs[name];
        const stores = dbs[name] || (dbs[name] = {});
        const db = {
          objectStoreNames: { contains: (s) => s in stores },
          createObjectStore: (s) => { stores[s] = new Map(); },
          transaction(s) {
            const tx = {};
            tx.objectStore = () => ({
              get(k) {
                const q = {};
                setImmediate(() => { q.result = stores[s].has(k) ? structuredClone(stores[s].get(k)) : undefined; q.onsuccess && q.onsuccess(); });
                return q;
              },
              getAllKeys() {
                const q = {};
                setImmediate(() => { q.result = [...stores[s].keys()]; q.onsuccess && q.onsuccess(); });
                return q;
              },
              put(v, k) {
                stores[s].set(k, structuredClone(v));
                setImmediate(() => tx.oncomplete && tx.oncomplete());
              }
            });
            return tx;
          }
        };
        r.result = db;
        if (fresh) r.onupgradeneeded && r.onupgradeneeded();
        r.onsuccess && r.onsuccess();
      });
      return r;
    }
  };
}

function boot(shared) {
  const ls = shared.ls;
  const sandbox = {
    window: {}, console: { log() {}, warn() {}, error() {} },
    localStorage: {
      getItem: (k) => (k in ls ? ls[k] : null),
      setItem: (k, v) => { ls[k] = String(v); },
      removeItem: (k) => { delete ls[k]; }
    },
    indexedDB: fakeIndexedDB(shared.dbs),
    Blob: global.Blob, Response: global.Response,
    CompressionStream: global.CompressionStream, DecompressionStream: global.DecompressionStream,
    TextEncoder, TextDecoder, crypto: webcrypto, btoa: global.btoa, atob: global.atob,
    setTimeout() { return 0; }, clearTimeout() {},   // observe debounce / schedulePush never fire
    fetch: async () => ({ ok: false, status: 404 }),
    Date, Math, JSON, Object, Error, RegExp, Promise, Array, Uint8Array, String, Number
  };
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: 'Backup/backup.js' });
  return sandbox.window.A1Backup;
}
const newVault = () => ({ ls: { a1b_pass: 'p' }, dbs: {} });
const big = (n) => ({ goals: ['x'.repeat(n - 14)] });   // JSON is exactly n bytes
const tiny = { goals: [] };
const nav = { a: 1 };
const tick = () => new Promise((r) => setTimeout(r, 5));
async function cap(A1, docs, opts) {
  for (const p in docs) A1.observe(p, docs[p]);
  await tick();
  return A1.capture(Object.assign({ force: true }, opts));
}

async function main() {
  section('1. Reload: a gutted first capture is refused');
  {
    const v = newVault();
    const a = await cap(boot(v), { 'dashboards/main': big(80000), 'dashboards/navorder': nav });
    const B = boot(v);
    const b = await cap(B, { 'dashboards/main': tiny, 'dashboards/navorder': nav });
    t('A accepted', !!a.at);
    t('B refused', !!b.refused, JSON.stringify(b));
    t('newest snapshot is still A', (await B.snapshots())[0] === a.at);
  }

  section('2. Same session: one document collapses while the total falls under half');
  {
    const A1 = boot(newVault());
    await cap(A1, { 'dashboards/main': big(80000), 'dashboards/vedasdash': big(200000) });
    const r = await cap(A1, { 'dashboards/main': tiny });
    t('refused', !!r.refused, JSON.stringify(r));
    t('names the document', /main/.test(r.refused || ''), r.refused);
  }

  section('3. Legacy vault with no meta/lastSummary falls back to the manifest');
  {
    const v = newVault();
    await cap(boot(v), { 'dashboards/main': big(80000) });
    v.dbs[Object.keys(v.dbs)[0]].meta.delete('lastSummary');
    const r = await cap(boot(v), { 'dashboards/main': tiny });
    t('refused', !!r.refused, JSON.stringify(r));
  }

  section('4. Normal changes are accepted');
  {
    const v = newVault();
    await cap(boot(v), { 'dashboards/main': big(80000) });
    const r1 = await cap(boot(v), { 'dashboards/main': big(72000) });
    t('10% shrink after reload accepted', !!r1.at, JSON.stringify(r1));
    const r2 = await cap(boot(v), { 'dashboards/main': big(72000), 'dashboards/new': { a: 1 } });
    t('new small document after reload accepted', !!r2.at, JSON.stringify(r2));
  }

  section('5. acceptShrink escape persists the new baseline');
  {
    const v = newVault();
    await cap(boot(v), { 'dashboards/main': big(80000), 'dashboards/navorder': nav });
    const B = boot(v);
    const refused = await cap(B, { 'dashboards/main': tiny });
    t('refused first', !!refused.refused);
    await tick();
    const ok = await B.capture({ force: true, acceptShrink: true });
    t('accepted with acceptShrink', !!ok.at, JSON.stringify(ok));
    await tick();
    const again = await cap(boot(v), { 'dashboards/main': tiny });
    t('same content accepted after reboot', !!again.at, JSON.stringify(again));
  }

  section('6. First run on an empty vault');
  {
    const r = await cap(boot(newVault()), { 'dashboards/main': tiny });
    t('accepted', !!r.at, JSON.stringify(r));
  }

  section('7. A reload that never loads a document (side-only listeners) keeps its last copy');
  {
    // TaskHub on Tony's side no longer listens to dashboards/veda_reels
    // (2026-12-24). That reload must not look like Reels was emptied.
    const v = newVault();
    const reels = big(128049);
    await cap(boot(v), { 'dashboards/main': big(80000), 'dashboards/veda_reels': reels });
    const B = boot(v);
    const r = await cap(B, { 'dashboards/main': big(80000) });
    t('accepted', !!r.at, JSON.stringify(r));
    t('carried the unloaded document', r.carried === 1, JSON.stringify(r));
    const back = await B.restore();
    t('the new snapshot still restores veda_reels',
      back.docs['dashboards/veda_reels'] && back.docs['dashboards/veda_reels'].goals[0].length === reels.goals[0].length);
    const again = await cap(boot(v), { 'dashboards/main': big(80000) });
    t('and the next reload after that too', !!again.at && again.carried === 1, JSON.stringify(again));
    const gutted = await cap(boot(v), { 'dashboards/main': big(80000), 'dashboards/veda_reels': tiny });
    t('an emptied veda_reels that IS loaded is still refused', !!gutted.refused, JSON.stringify(gutted));
  }

  console.log('\n' + '─'.repeat(64));
  if (failures.length) {
    console.log(failures.length + ' FAILED:\n  - ' + failures.join('\n  - '));
    process.exit(1);
  }
  if (!pass) { console.log('NO CHECKS RAN — the harness is broken, not passing.'); process.exit(1); }
  console.log('All ' + pass + ' shrink-guard checks passed.');
}

main().catch((e) => { console.error(e); process.exit(1); });
