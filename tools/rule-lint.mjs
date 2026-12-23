#!/usr/bin/env node
// Counts the places a repo's code still breaks one of the rulebook's look-and-wording rules:
//   dialog   rule 15: a native alert / confirm / prompt call
//   emoji    rule 13: an emoji or pictograph character
//   clock24  rule 18: a 24-hour time format
//   british  rule 26: a British spelling (colour, centre, cancelled, ...)
//   neo      rule 25: "Neo Cortex" outside the Oracle VM's own paths
// Code only: docs, tests, Rules, vendored libraries and installed packages are left out.
//
// The counts per file are kept in a baseline (tests/fixtures/rule-lint-baseline.json in each repo),
// and that repo's rule-lint test fails when any file's count goes above its baseline, so the number
// can only go down. The sweep's Phase 11 brings them to zero where the rule applies.
//
//   node tools/rule-lint.mjs [root]            print the counts per rule
//   node tools/rule-lint.mjs [root] --write    rewrite root/tests/fixtures/rule-lint-baseline.json
// A1-Priv's test imports scan() from here by path (the repos are cloned side by side, rulebook 21).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CODE = /\.(html?|js|mjs|cjs|jsx|ts|tsx|py|css|rs|ps1)$/i;
const SCRIPT = /\.(html?|js|mjs|cjs|jsx|ts|tsx)$/i;
// Skills/ (A1-Priv) is the backup of installed third-party skills, not code written here; this file
// names the words it looks for.
const SKIP = /(^|\/)(docs|tests|Rules|Skills|node_modules|\.venv|vendor|dist|target)\/|\.min\.|\.test\.|(^|\/)test_[^/]*\.py$|(^|\/)tools\/rule-lint\.mjs$/;

const BRITISH = new RegExp('\\b(' + [
  'colour', 'colours', 'coloured', 'colouring', 'centre', 'centres', 'centred', 'centring',
  'favour', 'favours', 'favourite', 'favourites', 'cancelled', 'cancelling', 'labelled', 'labelling',
  'behaviour', 'behaviours', 'licence', 'organise', 'organised', 'organising', 'realise', 'realised',
  'recognise', 'recognised', 'analyse', 'analysed', 'analysing', 'initialise', 'initialised',
  'normalise', 'normalised', 'optimise', 'optimised', 'travelled', 'modelled', 'catalogue',
  'programme', 'whilst', 'summarise', 'summarised', 'prioritise', 'prioritised', 'customise',
  'customised', 'utilise', 'apologise', 'finalise', 'finalised', 'serialise', 'serialised',
  'synchronise', 'synchronised', 'minimise', 'minimised', 'maximise', 'maximised',
].join('|') + ')\\b', 'gi');

export const RULES = {
  dialog: { only: SCRIPT, re: /(?<![\w$.])(?:alert|confirm|prompt)\s*\(|\bwindow\.(?:alert|confirm|prompt)\s*\(/g },
  // Extended_Pictographic, less the three that are ordinary text marks (copyright, registered, trademark).
  emoji: { re: /(?![\u00A9\u00AE\u2122])\p{Extended_Pictographic}/gu },
  clock24: { re: /hour12\s*:\s*false|hourCycle\s*:\s*['"]h2[34]['"]|['"`]HH:mm/g },
  british: { re: BRITISH },
  neo: { re: /neo[\s_-]?cortex/gi, keep: /\/etc\/neo-cortex|\.neo-cortex/ },
};

function tracked(root) {
  const out = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 });
  return out.split('\0').filter((f) => f && CODE.test(f) && !SKIP.test(f));
}

// { rule: { file: count } }, files with no hits left out.
export function scan(root) {
  const counts = Object.fromEntries(Object.keys(RULES).map((r) => [r, {}]));
  for (const file of tracked(root)) {
    let text;
    try { text = fs.readFileSync(path.join(root, file), 'utf8'); } catch { continue; }
    if (text.length > 8 << 20) continue;  // a generated blob, not hand-written code
    for (const [name, rule] of Object.entries(RULES)) {
      if (rule.only && !rule.only.test(file)) continue;
      let n = 0;
      for (const line of text.split('\n')) {
        if (rule.keep && rule.keep.test(line)) continue;
        const m = line.match(rule.re);
        if (m) n += m.length;
      }
      if (n) counts[name][file] = n;
    }
  }
  return counts;
}

export function baselinePath(root) { return path.join(root, 'tests', 'fixtures', 'rule-lint-baseline.json'); }

// Files whose count rose above the baseline: [{ rule, file, was, now }].
export function compare(now, base) {
  const over = [];
  for (const [rule, files] of Object.entries(now)) {
    for (const [file, n] of Object.entries(files)) {
      const was = (base[rule] || {})[file] || 0;
      if (n > was) over.push({ rule, file, was, now: n });
    }
  }
  return over;
}

export function totals(counts) {
  return Object.fromEntries(Object.entries(counts).map(([r, f]) => [r, Object.values(f).reduce((a, b) => a + b, 0)]));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const root = path.resolve(args.find((a) => !a.startsWith('--')) || process.cwd());
  const counts = scan(root);
  if (args.includes('--write')) {
    const sorted = Object.fromEntries(Object.entries(counts).map(([r, f]) => [r, Object.fromEntries(Object.entries(f).sort())]));
    fs.mkdirSync(path.dirname(baselinePath(root)), { recursive: true });
    fs.writeFileSync(baselinePath(root), JSON.stringify(sorted, null, 1) + '\n');
    console.log('wrote', path.relative(root, baselinePath(root)));
  }
  console.log(JSON.stringify(totals(counts)));
}
