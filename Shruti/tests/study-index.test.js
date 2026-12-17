// tools/study-index.js writes books/<book>/study.json from the book's study/
// sets. Regression for D-180: it imported a parse.js path that does not exist
// and died before writing anything. Runs the script on throwaway books in the
// OS temp dir, so the real books/gita/study.json is never touched.
//
// Run: node Shruti/tests/study-index.test.js
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const DIR = path.join(__dirname, '..');
let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 300) : '')); }
};

const made = [];
const mk = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'shruti-study-index-')); made.push(d); return d; };
const run = (tmp) => {
  const book = path.relative(path.join(DIR, 'books'), tmp); // the script joins it back onto books/
  if (path.isAbsolute(book)) return null;
  return spawnSync(process.execPath, [path.join(DIR, 'tools/study-index.js'), book], { encoding: 'utf8' });
};

try {
  console.log('\nstudy-index.js');
  const real = JSON.parse(fs.readFileSync(path.join(DIR, 'books/gita/study.json'), 'utf8'));
  const tmp = mk();
  fs.mkdirSync(path.join(tmp, 'study'));
  for (const f of ['ch00.json', 'ch01.json']) fs.copyFileSync(path.join(DIR, 'books/gita/study', f), path.join(tmp, 'study', f));
  const r = run(tmp);
  if (!r) ok('temp dir shares a drive with the repo', false, 'temp dir on another drive');
  else {
    ok('exits 0', r.status === 0, r.stderr);
    const out = path.join(tmp, 'study.json');
    ok('writes study.json', fs.existsSync(out));
    let got = null; try { got = JSON.parse(fs.readFileSync(out, 'utf8')); } catch (e) { /* missing */ }
    ok('matches the shipped index for those chapters', JSON.stringify(got) === JSON.stringify({ 0: real['0'], 1: real['1'] }), JSON.stringify(got));
    ok('reports the chapter count', /study\.json: 2 chapters/.test(r.stdout), r.stdout);
  }

  const empty = mk(); // no study/ folder: must fail loudly, not silently
  const e = run(empty);
  ok('a book with no study/ folder exits non-zero with a message', !!e && e.status !== 0 && e.stderr.length > 0, e && e.status);
} finally {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
