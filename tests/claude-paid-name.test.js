// Claude's plan is called Paid on every screen and in every message (Tony 2026-12-18): its real name changes, Free keeps
// its name. Ids (claude_pro, claude-pro) stay, and so does text matched on claude.ai's own page.
'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const SKIP = /^docs\/|^magi\/tests\/|^magi\/config\/selectors\.yaml$|\.min\.|^tests\/claude-paid-name\.test\.js$/;
const files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64e6 }).split('\n')
  .filter((f) => /\.(js|mjs|cjs|ts|html|py|json|ya?ml)$/.test(f) && !SKIP.test(f));
const bad = [];
for (const f of files) {
  let t; try { t = fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch { continue; }
  t.split('\n').forEach((l, i) => { if (/Claude \(?(Pro|Max)\b|\b(Pro|Max) plan\b/.test(l)) bad.push(f + ':' + (i + 1) + '  ' + l.trim().slice(0, 120)); });
}
if (bad.length) { console.error('Claude\'s plan is called Paid:\n' + bad.join('\n')); process.exit(1); }
console.log('ok   no screen or message names the Claude plan Pro or Max (' + files.length + ' files)');
