#!/usr/bin/env node
/**
 * Copy workers/_shared/a1pass.js (the Guardian pass check) into each Worker
 * that accepts a pass. Same scheme as tools/sync-appcheck.js: one canonical
 * copy, written into a marked block, because these single-file workers have
 * no build step.
 *
 * Run: node tools/sync-a1pass.js         (write)
 *      node tools/sync-a1pass.js --check (verify in sync; exit 1 if not)
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'workers', '_shared', 'a1pass.js');
const BEGIN = '// ─── BEGIN GENERATED: a1pass (workers/_shared/a1pass.js) ───';
const END = '// ─── END GENERATED: a1pass ───';

// tests/worker-deploy.test.js asserts each of these exists: a missing one
// would print "skip" and leave that worker's check frozen.
const TARGETS = [
  'workers/taskhub-reminders/worker.js',
  'workers/personal-ai/worker.js',
  'workers/vault-files/worker.js',
  'workers/studyos-files/worker.js',
  'V1/workers/studyos-files/worker.js',
];

const body = fs.readFileSync(SRC, 'utf8').trim();
const block = `${BEGIN}\n// Do not edit here — edit the canonical copy and run tools/sync-a1pass.js\n${body}\n${END}`;
const checkOnly = process.argv.includes('--check');

let changed = 0, stale = [];
for (const rel of TARGETS) {
  const p = path.join(ROOT, rel);
  if (!fs.existsSync(p)) { console.log('  skip (missing) ' + rel); continue; }
  let s = fs.readFileSync(p, 'utf8');
  // Compare on normalised line endings; write in whatever the file uses.
  const eol = /\r\n/.test(s) ? '\r\n' : '\n';
  const asFile = (t) => t.replace(/\r?\n/g, eol);
  const same = (a, b) => a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n');

  const i = s.indexOf(BEGIN), j = s.indexOf(END);
  let next;
  if (i >= 0 && j > i) {
    const cur = s.slice(i, j + END.length);
    // Another tool's generated block inside this one would be deleted by the
    // rewrite below (studyos-files had the a1pass block inside the appcheck
    // one until 2026-12-23: the next appcheck sync would have removed
    // requireA1Pass and broken every upload). Refuse instead.
    if (cur.slice(BEGIN.length).includes('// ─── BEGIN GENERATED:')) {
      console.error('  NESTED        ' + rel + ': another generated block sits inside this one. Move it out first.');
      process.exitCode = 1;
      continue;
    }
    if (same(cur, block)) { console.log('  in sync       ' + rel); continue; }
    next = s.slice(0, i) + asFile(block) + s.slice(j + END.length);
    stale.push(rel);
  } else {
    // First insertion: after the leading comment/import preamble.
    const m = s.match(/^(?:\/\*[\s\S]*?\*\/\s*|\/\/[^\n]*\n|\s*\n|import [^\n]*\n)*/);
    const at = m ? m[0].length : 0;
    next = s.slice(0, at) + eol + asFile(block) + eol + s.slice(at);
    stale.push(rel);
  }
  if (checkOnly) { console.log('  STALE         ' + rel); continue; }
  fs.writeFileSync(p, next);
  console.log('  written       ' + rel);
  changed++;
}

if (checkOnly && stale.length) {
  console.error('\n' + stale.length + ' worker(s) out of sync with ' + path.relative(ROOT, SRC));
  console.error('Run: node tools/sync-a1pass.js');
  process.exit(1);
}
console.log('\n' + (checkOnly ? 'all workers in sync.' : changed + ' worker(s) updated.'));
