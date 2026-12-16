// Text files check out LF whatever core.autocrlf says (D-11, 2026-12-15). Tests match source with a literal \n,
// and `#!/bin/sh\r` breaks hooks. Reads git attributes only, so it passes on any checkout.
'use strict';
const path = require('path');
const { spawnSync } = require('child_process');
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (x !== undefined ? '  -> ' + x : '')); } };
const ROOT = path.join(__dirname, '..');
function attr(p) {
  const r = spawnSync('git', ['check-attr', 'text', 'eol', '--', p], { cwd: ROOT, encoding: 'utf8' });
  const out = {};
  (r.stdout || '').split(/\r?\n/).forEach(l => {
    const m = /^.+: (text|eol): (.+)$/.exec(l);
    if (m) out[m[1]] = m[2];
  });
  return out;
}
const hint = 'checks out CRLF under core.autocrlf; tests match \\n. Add `* text=auto eol=lf`';
['index.html', 'Shared/scrollbar.js', 'Shared/sweep.js', 'tests/taskprep-page.test.js', 'x.md', 'x.json'].forEach(p => {
  const a = attr(p);
  ok(p + ' is text=auto eol=lf', a.eol === 'lf' && a.text === 'auto', JSON.stringify(a) + ' ' + hint);
});
const sh = attr('x.sh');
ok('x.sh stays text eol=lf', sh.text === 'set' && sh.eol === 'lf', JSON.stringify(sh));
ok('x.bat stays eol=crlf', attr('x.bat').eol === 'crlf', JSON.stringify(attr('x.bat')));
ok('x.png stays binary (text unset)', attr('x.png').text === 'unset', JSON.stringify(attr('x.png')));
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
