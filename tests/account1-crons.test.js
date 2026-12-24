/* Account 1's cron triggers (workers/, Tony's first Cloudflare account).

   The free plan allows 5 cron triggers per account. Since 2026-12-23 account 1
   uses all 5: taskhub-reminders, newshub-api, personal-ai, oneinbox-api and
   insight-api. OneInbox and Insight used to ride taskhub-reminders' cron by
   POSTing their own routes; both routes began asking for a token on 2026-12-07,
   so from then on their jobs never ran and nothing said so. They have their
   own triggers now, and this test keeps it that way:
     - oneinbox-api fires every 5 minutes, insight-api daily at 11:00 UTC, and
       each has a scheduled() handler that does the work;
     - taskhub-reminders POSTs to neither worker any more;
     - account 1 stays within its 5 cron expressions.
   V1/workers/ deploy to Veda's account and do not count here.

   Run: node tests/account1-crons.test.js */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const W = path.join(ROOT, 'workers');
let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (detail ? '  (' + detail + ')' : '')); }
}

// Cron expressions in a wrangler.toml, ignoring comments.
function crons(toml) {
  const out = [];
  for (const line of toml.split(/\r?\n/)) {
    const m = /^\s*crons\s*=\s*\[(.*)\]\s*$/.exec(line);
    if (!m) continue;
    for (const s of m[1].matchAll(/"([^"]+)"/g)) out.push(s[1]);
  }
  return out;
}
const read = (p) => fs.readFileSync(p, 'utf8');

const oiToml = read(path.join(W, 'oneinbox-api', 'wrangler.toml'));
const inToml = read(path.join(W, 'insight-api', 'wrangler.toml'));
ok('oneinbox-api has its own cron, every 5 minutes', JSON.stringify(crons(oiToml)) === '["*/5 * * * *"]', JSON.stringify(crons(oiToml)));
ok('insight-api has its own cron, daily at 11:00 UTC', JSON.stringify(crons(inToml)) === '["0 11 * * *"]', JSON.stringify(crons(inToml)));
ok('both crons sit under [triggers]', /^\[triggers\]\s*\r?\ncrons/m.test(oiToml) && /^\[triggers\]\s*\r?\ncrons/m.test(inToml));

const oiJs = read(path.join(W, 'oneinbox-api', 'worker.js'));
const inJs = read(path.join(W, 'insight-api', 'worker.js'));
ok('oneinbox-api scheduled() runs runCron', /async scheduled\([^)]*\)\s*\{[^}]*runCron\(env\)/.test(oiJs));
ok('insight-api scheduled() runs runFullSync', /async scheduled\([^)]*\)\s*\{[\s\S]{0,200}runFullSync\(env, 'cron'\)/.test(inJs));

const thJs = read(path.join(W, 'taskhub-reminders', 'worker.js'));
ok('taskhub-reminders no longer POSTs to oneinbox-api', !/oneinbox-api\.[a-z0-9]+\.workers\.dev\/cron/.test(thJs));
ok('taskhub-reminders no longer POSTs to insight-api', !/insight-api\.[a-z0-9]+\.workers\.dev\/sync/.test(thJs));

let total = 0;
const per = [];
for (const d of fs.readdirSync(W)) {
  const p = path.join(W, d, 'wrangler.toml');
  if (!fs.existsSync(p)) continue;
  const n = crons(read(p)).length;
  if (n) per.push(d + ':' + n);
  total += n;
}
ok('account 1 uses at most 5 cron triggers', total <= 5, total + ' (' + per.join(', ') + ')');

console.log((fail ? fail + ' FAILED, ' : '') + pass + ' account-1 cron checks passed.');
process.exit(fail ? 1 : 0);
