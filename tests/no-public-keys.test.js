#!/usr/bin/env node
/**
 * A1 is a public repo: a key written in any tracked file is a key for everyone.
 *
 * Until 2026-12-23 the Launcher (V1/Launcher/launcher-sync.js) carried the
 * keychain-sync key in plain text, and that key was also Tony's Vault key, so
 * the public repo could read and overwrite his Keychain and password-vault
 * documents. The Launcher now keeps its key in extension storage, typed in once.
 *
 * This fails if a tracked file holds a shared-key or private-token literal again.
 * Keys that are public by design (App Check / reCAPTCHA site keys, Firebase web
 * API keys, the VAPID public key) are not matched. Test fixtures use the
 * obviously fake tokens listed in FAKE.
 *
 * Run: node tests/no-public-keys.test.js
 */
'use strict';
const { execFileSync } = require('child_process');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PATTERNS = [
  ['a keychain-sync / Vault key', /\bvh-[A-Za-z0-9_-]{20,}/],
  ['an Anthropic API key', /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ['a GitHub token', /\b(ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{60,})/],
  ['a Slack token', /\bxox[bap]-[A-Za-z0-9-]{20,}/],
  ['an AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['a Groq key', /\bgsk_[A-Za-z0-9]{40,}/],
  ['a Brevo key', /\bxkeysib-[A-Za-z0-9-]{40,}/],
  ['a private key', /-----BEGIN (RSA |EC )?PRIVATE KEY-----(\\n[A-Za-z0-9+/]{20}|\s*$)/],
];
// Fixture tokens the MAGI tests build on purpose (never real).
const FAKE = /SENTINEL|PUSHTEST|WRONG0123|OTHER0123|rnd\(/;

// git grep exits 1 when nothing matches: that is the passing case.
let listed = '';
try { listed = execFileSync('git', ['grep', '-lIE', PATTERNS.map(([, re]) => re.source).join('|')], { cwd: ROOT, encoding: 'utf8' }); }
catch (e) { if (e.status !== 1) throw e; }
const files = listed.split('\n').filter(Boolean).filter((f) => f !== 'tests/no-public-keys.test.js');

let fails = 0;
for (const f of files) {
  const text = require('fs').readFileSync(path.join(ROOT, f), 'utf8');
  text.split('\n').forEach((line, i) => {
    if (FAKE.test(line)) return;
    for (const [what, re] of PATTERNS) {
      if (re.test(line)) { fails++; console.log(`  FAIL  ${f}:${i + 1} holds ${what} (value not shown)`); }
    }
  });
}
if (fails) { console.log(`\n${fails} secret-shaped literal(s) in tracked files. Move each to a Worker secret or a git-ignored local file, and rotate it: it is already public.`); process.exit(1); }
console.log('  ok    no shared keys or private tokens in tracked files');
