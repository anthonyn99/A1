/* Shield's emergency "lock A1 apps" clears this device's unlock markers for a
   fixed list of lock ids (A1_IDS in shield.html). That list must be TaskHub's
   lock list (AL_LABELS in index.html), profile by profile: by 2026-12-23 it had
   drifted, so MAGI and Veda's Reels and Rules stayed open in an emergency while
   two retired ids were cleared for nothing.

   Run: node tests/shield-lock-ids.test.js */
'use strict';
const fs = require('fs');
const path = require('path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const shield = read('shield.html'), index = read('index.html');

function shieldIds() {
  const m = shield.match(/var A1_IDS = \{([\s\S]*?)\n\};/);
  if (!m) throw new Error('A1_IDS not found in shield.html');
  const out = {};
  for (const [, prof, list] of m[1].matchAll(/(tony|veda):\s*\[([^\]]*)\]/g)) {
    out[prof] = [...list.matchAll(/'([a-z_]+)'/g)].map((x) => x[1]).sort();
  }
  return out;
}

function taskhubIds() {
  const start = index.indexOf('var AL_LABELS = {');
  if (start < 0) throw new Error('AL_LABELS not found in index.html');
  const body = index.slice(start, index.indexOf('\n};', start));
  const out = { tony: [], veda: [] };
  for (const [, id, prof] of body.matchAll(/^\s*'?([a-z_]+)'?\s*:\s*\{[^}\n]*profile\s*:\s*'(tony|veda)'/gm)) out[prof].push(id);
  out.tony.sort(); out.veda.sort();
  return out;
}

const a = shieldIds(), b = taskhubIds();
let fail = 0;
for (const prof of ['tony', 'veda']) {
  const same = JSON.stringify(a[prof]) === JSON.stringify(b[prof]) && b[prof].length > 3;
  console.log((same ? '  ok   ' : '  FAIL ') + prof + "'s lock ids match TaskHub's" +
    (same ? '' : '\n       shield: ' + (a[prof] || []).join(', ') + '\n       taskhub: ' + b[prof].join(', ')));
  if (!same) fail++;
}
console.log(fail ? '\n' + fail + ' failed' : '\nall passed');
process.exit(fail ? 1 : 0);
