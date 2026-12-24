// Guards the Guardian pass (docs/Guardian/README.md, "The pass"): the database
// and the personal-ai / file workers let in only a device that proved a
// profile password, or a script holding the PC pass.
//
// Ways this rots without anything erroring:
//  1. A page goes back to signInAnonymously on the main Firebase project. Once
//     the rules require the pass that page silently loses all its data.
//  2. firestore.rules drift back to "any signed-in user".
//  3. A worker's copy of the pass check drifts from workers/_shared/a1pass.js,
//     or the check itself accepts a forged, expired or foreign pass.
//  4. personal-ai serves an AI route before it checks the pass; a file store
//     takes an upload without it.
//  5. A call to personal-ai skips Guardian.pass (it would answer 401).
//
// Run: node tests/guardian-pass.test.js
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const M = require('./moved');

const ROOT = M.ROOT, PRIV = M.PRIV;
let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 300) : '')); }
};
const read = (p) => fs.readFileSync(p, 'utf8');

// ── 1. no anonymous sign-in on the main project ─────────────────────────────
// Other Firebase projects keep their own rules (Veda's TradeBoard and Finance,
// tradeboard-6b2ea, per-user documents): those calls are listed here.
const OTHER_PROJECT = {
  'index.html': 1,                 // neo-tradeboard app (tradeboard-6b2ea)
  'V1/tradeboard.html': 1,         // TBAuth (tradeboard-6b2ea)
  'V1/finance.html': 1,            // tradeboard-6b2ea
  'V1/StudyOS/js/taskmirror.js': 1, // only for a SEPARATE mirror project (config taskMirror.firebase, null today)
};
// Only files git tracks (tools/tracked.js): local copies and builds on one PC are not shipped code.
const { isTracked } = require('../tools/tracked');
const SKIP = /(^|[\\/])(node_modules|\.git|\.deploy|tests|dist|docs|_archive)([\\/]|$)/;
function walk(dir, base, out) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name), rel = path.relative(base, full).replace(/\\/g, '/');
    if (SKIP.test(rel)) continue;
    if (e.isDirectory()) walk(full, base, out);
    else if (/\.(html|js|mjs|jsx)$/.test(e.name) && isTracked(base, full)) out.push({ full, rel });
  }
  return out;
}
const files = walk(ROOT, ROOT, []).map((f) => ({ ...f, repo: 'A1' }))
  .concat(walk(PRIV, PRIV, []).map((f) => ({ ...f, repo: 'A1-Priv' })));
const offenders = [];
for (const f of files) {
  const s = read(f.full);
  const n = (s.match(/signInAnonymously\s*\(/g) || []).length;
  const allowed = f.repo === 'A1' ? (OTHER_PROJECT[f.rel] || 0) : 0;
  if (n > allowed) offenders.push(f.repo + '/' + f.rel + ' (' + n + ')');
}
ok('no page signs in anonymously on the main project', offenders.length === 0, offenders.join(', '));

// Every page that signs in to the main project goes through Guardian.pass and
// loads Guardian first.
const SIGNERS = ['index.html', 'mylist.html', 'shield.html', 'magi.html', 'backup-restore.html',
  'V1/wellness.html', 'V1/tradeboard.html', 'V1/StudyOS/js/firebase-sync.js', 'LifeHub/lifehub.js',
  'Beacon/beacon.js', 'Shruti/app/core.js'];
for (const rel of SIGNERS) ok(rel + ' signs in with Guardian.pass', /(?:Guardian|\bG)\.pass\.signIn\(/.test(read(path.join(ROOT, rel))));
// A host with no Guardian of its own (ORCA, 2026-12-24: "LifeHub says
// Connecting… then Offline"): LifeHub and Beacon bring Guardian in themselves,
// sign in silently from a stored pass, and ask only from their open panel.
for (const rel of ['LifeHub/lifehub.js', 'Beacon/beacon.js']) {
  const src = read(path.join(ROOT, rel));
  ok(rel + ' loads Guardian unpinned when the host has none',
    /https:\/\/anthonyn99\.github\.io\/A1\/Guardian\/guardian\.js'/.test(src) && /setAttribute\('data-a1-borrowed'/.test(src));
  ok(rel + ' never asks for the password unprompted on a borrowed Guardian',
    /signIn\(auth, authM, \{[^}]*prompt: ask, reload: false \}\)/.test(src) && /throw new Error\('no-pass'\)/.test(src));
}
ok('LifeHub asks only with its panel open', /var ask = ui\.open && !passDeclined;/.test(read(path.join(ROOT, 'LifeHub/lifehub.js'))));
ok('Beacon asks only after its panel was opened', /PASS_ASK_OK = true;/.test(read(path.join(ROOT, 'Beacon/beacon.js'))));
for (const rel of ['everwell.html', 'insight.html', 'oneinbox.html', 'riftiq.html', 'tradehub.html', 'vault.html']) {
  const p = path.join(PRIV, rel);
  if (fs.existsSync(p)) ok('A1-Priv/' + rel + ' signs in with Guardian.pass', /Guardian\.pass\.signIn\(/.test(read(p)));
}
for (const rel of ['backup-restore.html', 'V1/wellness.html', 'V1/tradeboard.html', 'V1/studyos.html']) {
  ok(rel + ' loads Guardian', /Guardian\/guardian\.js"><\/script>/.test(read(path.join(ROOT, rel))));
}

// ── 2. the rules require the pass ───────────────────────────────────────────
const rules = read(path.join(ROOT, 'Rules', 'firestore.rules'));
ok('firestore.rules require the a1 claim', /request\.auth\.token\.a1 in \['tony', 'veda'\]/.test(rules));
const allows = rules.match(/allow [^;]+;/g) || [];
ok('every allow in firestore.rules goes through member()', allows.length > 0 && allows.every((a) => /if member\(\)/.test(a)), allows.join(' | '));

// ── 3. one pass check, and it holds ─────────────────────────────────────────
let synced = true;
try { execFileSync(process.execPath, [path.join(ROOT, 'tools', 'sync-a1pass.js'), '--check'], { stdio: 'pipe' }); } catch (e) { synced = false; }
ok('every worker carries the current workers/_shared/a1pass.js', synced);

(async () => {
  const src = read(path.join(ROOT, 'workers', '_shared', 'a1pass.js'));
  const mod = new Function('crypto', 'TextEncoder', 'TextDecoder', 'atob', src + '\nreturn { readA1Pass, requireA1Pass };');
  const { readA1Pass, requireA1Pass } = mod(crypto.webcrypto, TextEncoder, TextDecoder, (s) => Buffer.from(s, 'base64').toString('binary'));
  const env = { PASS_SECRET: 'test-secret' };
  const mint = (p, secret = env.PASS_SECRET) => {
    const body = Buffer.from(JSON.stringify(p)).toString('base64url');
    return 'a1p.' + body + '.' + crypto.createHmac('sha256', secret).update('a1p.' + body).digest('base64url');
  };
  const now = Math.floor(Date.now() / 1000);
  const good = mint({ o: 'tony', v: 'x', iat: now, exp: now + 60 });
  ok('a genuine pass is accepted', (await readA1Pass(good, env) || {}).o === 'tony');
  ok('a PC pass is accepted', (await readA1Pass(mint({ o: 'tony', v: 'pc', iat: now, exp: now + 60, k: 'pc' }), env) || {}).k === 'pc');
  ok('a pass signed with another key is refused', (await readA1Pass(mint({ o: 'tony', v: 'x', iat: now, exp: now + 60 }, 'other'), env)) === null);
  ok('an expired pass is refused', (await readA1Pass(mint({ o: 'tony', v: 'x', iat: now - 99, exp: now - 1 }), env)) === null);
  ok('a pass for anyone but Tony or Veda is refused', (await readA1Pass(mint({ o: 'eve', v: 'x', iat: now, exp: now + 60 }), env)) === null);
  const parts = good.split('.');
  const forged = 'a1p.' + Buffer.from(JSON.stringify({ o: 'veda', v: 'x', iat: now, exp: now + 60 })).toString('base64url') + '.' + parts[2];
  ok('a payload swapped under a real signature is refused', (await readA1Pass(forged, env)) === null);
  ok('no key configured refuses everything', (await readA1Pass(good, {})) === null);
  const fakeReq = (h) => ({ headers: { get: (k) => (k === 'X-A1-Pass' ? h : null) } });
  ok('requireA1Pass lets a pass through', (await requireA1Pass(fakeReq(good), env, {})) === null);
  const denied = await requireA1Pass(fakeReq(''), env, {});
  ok('requireA1Pass answers 401 without one', denied && denied.status === 401);

  // ── 4. the workers check it where it matters ──────────────────────────────
  const pai = read(path.join(ROOT, 'workers', 'personal-ai', 'worker.js'));
  const gate = pai.indexOf('const deny = await requireA1Pass(req, env, cors());');
  const firstAi = Math.min(...['/quote/daily', '/list/parse', '/journal/format', '/prompt/refine', '/fuel/plan', '/ig/connect']
    .map((r) => pai.indexOf("path === '" + r + "'")));
  ok('personal-ai checks the pass before any AI route', gate > 0 && gate < firstAi);
  ok('personal-ai allows the X-A1-Pass header', /Allow-Headers': 'Content-Type, X-A1-Pass'/.test(pai));
  const vf = read(path.join(ROOT, 'workers', 'vault-files', 'worker.js'));
  ok('vault-files needs the pass to upload or delete', /if \(req\.method === 'PUT' \|\| req\.method === 'DELETE'\) \{\s*const deny = await requireA1Pass/.test(vf));
  for (const rel of ['V1/workers/studyos-files/worker.js']) {
    ok(rel + ' needs the pass to upload', /if \(\(?req\.method === 'PUT'[^{]*\) \{\s*const deny = await requireA1Pass/.test(read(path.join(ROOT, rel))));
  }
  const rem = read(path.join(ROOT, 'workers', 'taskhub-reminders', 'worker.js'));
  ok('the profile locks cannot be removed', /if \(isGuardedLock\(journal, entryId\)\) return json\(\{ ok: false, error: 'pass-lock' \}/.test(rem));
  ok('a profile lock cannot be created without a pass', /if \(!existing && isGuardedLock\(journal, entryId\)\)/.test(rem));
  ok('the guarded locks include the profile locks', /const isGuardedLock = [^\n]*=> isPassLock\(journal, entryId\) \|\|/.test(rem));

  // ── 5. callers of personal-ai go through Guardian.pass ────────────────────
  const callers = [
    [ROOT, 'index.html', /[^.]fetch\(WORKER(\+'\/taskhub\/parse'|, \{ method: 'POST')/g],
    [ROOT, 'mylist.html', /[^.]fetch\(API\+'\/(link|list|recipe)/g],
    [ROOT, 'magi.html', /[^.]fetch\(REFINE_API/g],
    [ROOT, 'Notebook/core/docx.js', /[^.]fetch\(AI_FORMAT_ENDPOINT/g],
    [PRIV, 'everwell.html', /[^.]fetch\((API|QUOTE_API|PLAYLIST_API)\b|[^.]fetch\(IG_API \+ path/g],
  ];
  for (const [base, rel, bare] of callers) {
    const p = path.join(base, rel);
    if (!fs.existsSync(p)) continue;
    const hits = (read(p).match(bare) || []).filter((m) => !/pass\.fetch/.test(m));
    ok(rel + ': every personal-ai call carries the pass', hits.length === 0, hits.join(' | '));
  }

  console.log('\n' + (fail ? 'FAILED ' + fail + ' of ' : 'ALL PASSED — ') + (pass + fail) + ' assertions');
  process.exit(fail ? 1 : 0);
})();
