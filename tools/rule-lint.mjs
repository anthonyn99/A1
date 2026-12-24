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
const SKIP = /(^|\/)(docs|tests|Rules|Skills|node_modules|\.venv|vendor|dist|target)\/|\.min\.|\.test\.|(^|\/)V1\/scripts\/(test|verify)-|(^|\/)test_[^/]*\.py$|(^|\/)tools\/rule-lint\.mjs$/;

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
  // A call, not prose ("the prompt (..."): no space before the bracket, not on a comment line. A file that
  // routes window.alert to its in-page dialog, or that has its own confirm/prompt helper, is left out for that name.
  dialog: { only: SCRIPT, re: /(?<![\w$.])(?:alert|confirm|prompt)\(|\bwindow\.(?:alert|confirm|prompt)\(/g, comment: true, own: true },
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
      const mine = rule.own ? ownDialogs(text) : null;
      for (const line of text.split('\n')) {
        if (rule.keep && rule.keep.test(line)) continue;
        if (rule.comment && /^\s*(\/\/|\/?\*|#|<!--)/.test(line)) continue;
        const m = line.match(rule.re);
        if (m) n += mine ? m.filter((x) => !mine.has(x.replace(/^window\./, '').replace('(', ''))).length : m.length;
      }
      if (n) counts[name][file] = n;
    }
  }
  return counts;
}

// The dialog names a file handles itself: window.alert routed to an in-page dialog, or a confirm/prompt of
// its own (a function, a parameter, an injected option such as Iris's confirm or the chart's prompt).
function ownDialogs(text) {
  const out = new Set();
  for (const name of ['alert', 'confirm', 'prompt']) {
    if (new RegExp('window\\.' + name + '\\s*=\\s*function').test(text)) out.add(name);
    else if (new RegExp('function\\s+' + name + '\\s*\\(|\\b(?:const|let|var)\\s+' + name + '\\b|[({,]\\s*' + name + '\\s*[,)}=]|^\\s*' + name + '\\s*\\([^)]*\\)\\s*\\{', 'm').test(text)) out.add(name);
  }
  return out;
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
