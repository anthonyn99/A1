/* Veda's Launcher takes its key from a git-ignored file, so nobody pastes it.

   V1/Launcher/launcher-sync.js reads launcher-key.local.json (written on her
   PC, ignored by git: A1 is public) once per load and stores it in the
   extension's storage when it differs from the stored key.

   Run: node tests/launcher-key-file.test.js */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'V1/Launcher/launcher-sync.js'), 'utf8');
let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (d ? '  -> ' + d : '')); } };

function boot(store, file) {
  let fetches = 0;
  const chrome = {
    runtime: { getURL: (p) => 'chrome-extension://x/' + p },
    storage: { local: {
      get: async (k) => (k in store ? { [k]: store[k] } : {}),
      set: async (o) => { Object.assign(store, o); },
    } },
  };
  const sb = {
    chrome, console, JSON, Object, String, Error, Promise, Date, Math, Array,
    fetch: async (url) => {
      if (String(url).endsWith('launcher-key.local.json')) {
        fetches++;
        return file == null ? { ok: false, status: 404 } : { ok: true, json: async () => file };
      }
      throw new Error('no network in this test: ' + url);
    },
  };
  sb.globalThis = sb; sb.self = sb;
  vm.createContext(sb);
  vm.runInContext(SRC, sb);
  const DB = vm.runInContext('typeof LauncherDB !== "undefined" ? LauncherDB : globalThis.LauncherDB', sb);
  return { DB, fetches: () => fetches };
}

(async () => {
  {
    const store = {};
    const { DB, fetches } = boot(store, { key: ' vh-new ' });
    ok('an empty store takes the key from the file', (await DB.getKey()) === 'vh-new');
    ok('and keeps it in extension storage', store.launcher_sync_key === 'vh-new');
    await DB.getKey();
    ok('the file is read once per load', fetches() === 1, String(fetches()));
  }
  {
    const store = { launcher_sync_key: 'vh-old' };
    const { DB } = boot(store, { key: 'vh-new' });
    ok('a different key in the file replaces the stored one', (await DB.getKey()) === 'vh-new' && store.launcher_sync_key === 'vh-new');
  }
  {
    const store = { launcher_sync_key: 'vh-typed' };
    const { DB } = boot(store, null);
    ok('no file: the stored (typed) key is used', (await DB.getKey()) === 'vh-typed');
  }
  {
    const { DB } = boot({}, null);
    ok('no file and nothing stored: no key (the popup asks)', (await DB.getKey()) === '');
  }
  let ignored = false;
  try { execFileSync('git', ['-C', ROOT, 'check-ignore', '-q', 'V1/Launcher/launcher-key.local.json']); ignored = true; } catch (e) {}
  ok('git ignores V1/Launcher/launcher-key.local.json', ignored);

  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
