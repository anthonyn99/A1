// Guards the wiring of hoverfx.js — the one hover language every A1 program
// shares (a dim control lifts on hover, a bright one settles).
//
// Two things can silently break it, and neither shows up as an error anywhere:
//
//  1. A page stops loading it. The app still works; its buttons just quietly go
//     dead to the cursor, and nobody notices until they are looking for it.
//     A NEW single-file app belongs in PAGES the day it ships, same rule as
//     tests/syntax-check.js.
//
//  2. A copy drifts. The browser extensions and the Shield desktop UI cannot
//     reference a file outside their own folder, so each carries a copy of
//     hoverfx.js. Copies rot: someone fixes a bug in the root file and the three
//     copies keep the bug forever. This asserts they are byte-identical, so the
//     only way to change the behaviour is to change it everywhere.
//
// Run: node tests/hoverfx-wiring.test.js

'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
// TradeHub, Insight, Vault and Vault/ live in ../A1-Priv now (tests/moved.js).
const M = require('./moved');
const LOADS = new RegExp('<script[^>]+src=["\']' + M.src('Shared/hoverfx.js') + '["\']');

// Pages served from the repo root, which load the shared file directly.
const PAGES = [
  'index.html', 'riftiq.html', 'tradehub.html', 'shield.html', 'lockdown.html', 'mylist.html',
  'vault.html', 'insight.html', 'oneinbox.html', 'V1/wellness.html',
  'everwell.html',
  // A page in its program's own folder loads ../hoverfx.js.
  'shruti.html',
];

// Folders that ship their own copy, and the page in each that loads it.
const COPIES = [
  ['Vault', 'popup.html'],
  [path.join('V1', 'Launcher'), 'popup.html'],
  [path.join('Shield', 'desktop', 'ui'), 'index.html'],
];

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 300) : '')); }
};

const srcPath = path.join(ROOT, 'Shared/hoverfx.js');
ok('hoverfx.js exists at the repo root', fs.existsSync(srcPath));
if (!fs.existsSync(srcPath)) { console.log('\n  1 failed'); process.exit(1); }
const src = fs.readFileSync(srcPath);
// Same text, any line endings: a Windows checkout with core.autocrlf writes CRLF.
const lf = (b) => b.toString('utf8').replace(/\r\n/g, '\n');

// The listener is delegated from `document`, so it must not be deferred behind
// anything: it is loaded last on purpose, but a `defer`/`async` attribute would
// also be fine. What must NOT happen is the tag going missing.
for (const name of PAGES) {
  const file = M.file(name);
  if (M.isMoved(name) && !M.has(name)) { M.skipNote(name); continue; }
  if (!fs.existsSync(file)) { ok(name + ' exists', false); continue; }
  const html = fs.readFileSync(file, 'utf8');
  ok(name + ' loads hoverfx.js', LOADS.test(html));
}

// index.html is the one page that must pass data-roots: it hosts several
// programs plus a shared program nav that already answers the cursor with its
// own outline and lift, written in CSS. Unscoped, the layer would double up on that nav.
const idx = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const rootsAttr = /<script[^>]+src=["']Shared\/hoverfx\.js["'][^>]*\sdata-roots=["']([^"']+)["']/.exec(idx);
ok('index.html scopes hoverfx with data-roots', !!rootsAttr);
if (rootsAttr) {
  const roots = rootsAttr[1].split(',').map((s) => s.trim());
  for (const id of ['#root', '#veda-root', '#tj-root', '#bj-root', '#thset-overlay']) {
    ok('index.html data-roots covers ' + id, roots.includes(id));
  }
  ok('index.html does NOT scope the program nav', !roots.includes('#tony-app-nav'));
}

// The theme overhaul (docs/Theme/theme-overhaul-plan.md) moves programs onto MAGI's
// hover mode one phase at a time. Each phase that ships adds its marker here,
// so a later edit cannot quietly drop a program back to the measured hover.
ok('index.html: Tony\'s TaskHub root is magi', /<div id="root" data-hoverfx="magi"[ >]/.test(idx));
ok('index.html: <body> turns magi only for Tony (goTony → _markProfile)',
   /_markProfile\("tony"\)/.test(idx) && /who==="tony"\)\{ b\.setAttribute\("data-hoverfx","magi"\)/.test(idx));
// Until MyJournal's own phase (2) it must opt back out of the magi <body>.
// Theme phase 2: MyJournal takes MAGI's hover from Tony's <body>, so it must
// not opt itself back out.
// MyJournal's markup is built by Notebook/apps/myjournal.js inside index.html.
const tjApp = fs.readFileSync(path.join(ROOT, 'Notebook', 'apps', 'myjournal.js'), 'utf8');
ok('index.html: MyJournal inherits magi (no classic opt-out)', /<div id="tj-root">/.test(tjApp) && !/id="tj-root"[^>]*data-hoverfx/.test(tjApp + idx));
ok('index.html: Veda\'s roots never declare magi',
   !/id="veda-root"[^>]*data-hoverfx="magi"/.test(idx) && !/id="bj-root"[^>]*data-hoverfx="magi"/.test(idx));

for (const [folder, page] of COPIES) {
  if (M.isMoved(path.join(folder, page)) && !M.has(path.join(folder, page))) { M.skipNote(folder); continue; }
  const copy = M.file(path.join(folder, 'hoverfx.js'));
  const label = path.join(folder, 'hoverfx.js');
  if (!fs.existsSync(copy)) { ok(label + ' exists', false); continue; }
  ok(label + ' is identical to the root file', lf(fs.readFileSync(copy)) === lf(src));

  const file = M.file(path.join(folder, page));
  if (!fs.existsSync(file)) { ok(path.join(folder, page) + ' exists', false); continue; }
  const html = fs.readFileSync(file, 'utf8');
  ok(path.join(folder, page) + ' loads hoverfx.js',
     /<script[^>]+src=["']hoverfx\.js["']/.test(html));
}

console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
