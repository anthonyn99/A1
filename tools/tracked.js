// The files git tracks (or has staged) in a checkout, as a Set of absolute
// paths, or null when git can not answer (no git, not a checkout).
//
// Tools and tests that walk the disk use it to skip what only one PC has:
// untracked build output, local copies, a stale folder where another PC has a
// link (A1's Vault/ is a junction into A1-Priv on Tony's PC). Veda's PC failed
// four suites on such files (2026-12-24) that GitHub never had.
'use strict';
const path = require('path');
const { execFileSync } = require('child_process');

const memo = new Map();
function tracked(root) {
  root = path.resolve(root);
  if (memo.has(root)) return memo.get(root);
  let out = null;
  try {
    const raw = execFileSync('git', ['-C', root, 'ls-files', '-z', '--cached'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024, windowsHide: true });
    out = new Set(raw.split('\0').filter(Boolean).map((f) => key(path.join(root, f))));
  } catch (e) { out = null; }
  memo.set(root, out);
  return out;
}

// Windows paths compare case-insensitively.
function key(p) {
  p = path.resolve(p);
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

// True when `file` is tracked in the checkout at `root`, or when git can not
// say (so a PC without git still checks everything).
function isTracked(root, file) {
  const set = tracked(root);
  return !set || set.has(key(file));
}

module.exports = { tracked, isTracked };
