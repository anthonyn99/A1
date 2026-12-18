// Claude Lockdown's plugin (Guardian/claude): Claude Code's own validator, then
// the plugin's tests against the real engine (Guardian/claude/hooks/register.test.ts:
// every row of the rules table, and the worker down). Skipped where the Claude
// Code CLI is not installed (GitHub's runners).
// Run: node tests/lockdown-plugin.test.js
'use strict';
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const DIR = path.join(__dirname, '..', 'Guardian', 'claude');
const claude = (args) => {
  const r = spawnSync('claude ' + args, { shell: true, encoding: 'utf8', input: '', timeout: 120000, windowsHide: true });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
};
let bad = 0;
const ok = (name, cond, extra) => { console.log((cond ? '  ok   ' : '  FAIL ') + name + (cond ? '' : '\n' + String(extra).slice(-3000))); if (!cond) bad++; };

const src = fs.readFileSync(path.join(DIR, 'hooks', 'register.ts'), 'utf8');
ok('the plugin talks to one worker, and no setting changes it', (src.match(/https?:\/\/[^'"`]+/g) || []).every((u) => /^https:\/\/(?:taskhub-reminders\.av1\.workers\.dev\/lockdown\/|anthonyn99\.github\.io\/A1\/lockdown\.html)$/.test(u)) && !/options/.test(src));
ok('it never polls', !/clock\.(?:every|after)/.test(src));
if (claude('--version').code !== 0) { console.log('  skip the engine\'s checks: the Claude Code CLI is not installed here'); process.exit(bad ? 1 : 0); }
const v = claude(`plugin validate "${DIR}"`);
ok('it validates, with no type errors', v.code === 0 && !/error TS\d+/.test(v.out), v.out);
for (const e of ['prompt.submit', 'command.run', 'config.set', 'session.load']) ok(`the ${e} guard has its .catch`, v.out.includes(`gating hook with .catch: ${e}`), v.out);
const t = claude(`plugin test "${DIR}"`);
ok('its own tests pass', t.code === 0 && /\b\d+ pass\b/.test(t.out) && /\b0 fail\b/.test(t.out), t.out);
process.exit(bad ? 1 : 0);
