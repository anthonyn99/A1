#!/usr/bin/env node
// Every relative link in this repo's markdown resolves to a tracked file or folder, and every doc
// under docs/ is reachable from docs/README.md (by its name or its folder's row). 45 links in A1
// pointed at old places on 2026-12-23, mostly from folders that moved one level deeper.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 }).split('\n').filter(Boolean);
const tracked = new Set(files);
const dirs = new Set(files.flatMap((f) => f.split('/').slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join('/'))));
let fail = 0;
const ok = (name, cond, extra) => { console.log((cond ? '  ok   ' : '  FAIL ') + name + (cond || !extra ? '' : '\n       ' + extra)); if (!cond) fail++; };

const broken = [];
for (const f of files.filter((x) => /\.md$/i.test(x) && !/(^|\/)node_modules\/|^Skills\//.test(x))) {
  const s = fs.readFileSync(path.join(ROOT, f), 'utf8');
  for (const m of s.matchAll(/\]\(([^)\s#]+)(#[^)]*)?\)/g)) {
    if (/^([a-z]+:|\/)/i.test(m[1])) continue;   // web links, drive paths, site paths
    let to; try { to = path.posix.normalize(path.posix.join(path.posix.dirname(f), decodeURI(m[1]))).replace(/\/$/, ''); } catch (e) { to = m[1]; }
    if (to.startsWith('..')) continue;              // another repo beside this one
    if (!tracked.has(to) && !dirs.has(to)) broken.push(f + ' -> ' + m[1]);
  }
}
ok('every relative markdown link resolves', broken.length === 0, broken.join('\n       '));

const index = fs.readFileSync(path.join(ROOT, 'docs', 'README.md'), 'utf8');
const lost = files.filter((f) => /^docs\/.+\.(md|html)$/.test(f) && f !== 'docs/README.md').filter((f) => {
  const rel = f.slice(5), folder = rel.split('/')[0] + '/';
  return !index.includes(rel) && !index.includes('](' + folder) && !index.includes(path.posix.basename(f));
});
ok('every doc in docs/ is reachable from docs/README.md', lost.length === 0, lost.join(', '));

console.log(fail ? '\n' + fail + ' failed' : '\nall passed');
process.exit(fail ? 1 : 0);
