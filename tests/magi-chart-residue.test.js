// MAGI's Brief view showed a chart's axis labels as one glued line and a
// source chip as bare text (Tony, 2026-12-09: "3.5%3.85%4.2%4.55%4.9%2026202720282029",
// "...catalyst. Federal Reserve+2"). The engine skipped 'SVG' but an SVG
// element's tagName is lowercase, so a chart's <text> labels were read.
//   1. the engine's skip list matches SVG elements whatever their case
//   2. the console drops a saved line of glued axis labels, and only that
//   3. a flattened "Source+N" chip after a sentence is drawn as a source pill
// Run: node tests/magi-chart-residue.test.js
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'magi.html'), 'utf8');
const PY = fs.readFileSync(path.join(ROOT, 'magi', 'browser', 'markdown.py'), 'utf8');
let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (d !== undefined ? '  -> ' + String(d).slice(0, 300) : '')); } };
const lift = (name) => {
  const at = SRC.indexOf('function ' + name + '(');
  if (at < 0) throw new Error('not found: ' + name);
  let i = SRC.indexOf('{', at), depth = 0;
  for (let j = i; j < SRC.length; j++) { if (SRC[j] === '{') depth++; else if (SRC[j] === '}' && --depth === 0) return SRC.slice(at, j + 1); }
  throw new Error('unbalanced ' + name);
};
const constOf = (name) => { const m = new RegExp('\\nconst ' + name + ' = [\\s\\S]*?;\\n').exec(SRC); if (!m) throw new Error('const ' + name); return m[0]; };
const inlineRe = (() => { const at = SRC.indexOf('const INLINE_RE = new RegExp(['); const end = SRC.indexOf('].join("|"), "g");', at); return SRC.slice(at, end + '].join("|"), "g");'.length); })();

class Node { constructor(tag, cls) { this.tag = tag; this.cls = cls; this.kids = []; } append(...xs) { for (const x of xs) this.kids.push(x); } get text() { return this.kids.map((k) => (typeof k === 'string' ? k : k.text)).join(''); } }
const el = (tag, cls, text) => { const n = new Node(tag, cls); if (text !== undefined) n.append(String(text)); return n; };
const code = [lift('chartResidue'), inlineRe, constOf('SAFE_HREF'), lift('inline'),
  'const htmlEntity = (e, raw) => raw; const mathEl = (t) => el("span", "m", t);'].join('\n');
const M = new Function('el', code + '\nreturn { chartResidue, inline };')(el);

console.log('Engine skip list');
ok('SVG is skipped by upper-cased tag or the SVG namespace', /SKIP_TAGS\.has\(String\(tag\)\.toUpperCase\(\)\)/.test(PY) && /namespaceURI === SVG_NS/.test(PY));
ok('both walkers pass the node to SKIP.has', (PY.match(/SKIP\.has\(tag, c\)/g) || []).length === 2);

console.log('\nChart residue');
const R = M.chartResidue;
ok('the reported line is dropped', R('3.5%3.85%4.2%4.55%4.9%2026202720282029'));
ok('glued years alone are dropped', R('2024202520262027'));
ok('glued dollar ticks with years are dropped', R('$100$120$14020262027'));
for (const keep of ['2026: September projection 4.1%', '4.1%', '2026', '$1,234,567,890', '+4.55%', '3.85% to 4.2%', '1,234,567.89']) {
  ok('kept: ' + keep, !R(keep));
}

console.log('\nSource chips');
const nodes = (s) => M.inline(el('p'), s).kids;
const pill = (s) => nodes(s).find((k) => typeof k !== 'string' && k.cls === 'md-cite');
const p1 = pill('**The hawkish 2027 outlook was the catalyst.** Federal Reserve+2');
ok('"Federal Reserve+2" after bold becomes a pill', p1 && p1.text === 'Federal Reserve +2', p1 && p1.text);
ok('"Reuters+1" after a sentence becomes a pill', (pill('Yields fell. Reuters+1') || {}).text === 'Reuters +1');
ok('"Nasdaq +2%" is left as text', !pill('Stocks rose. Nasdaq +2% on the day'));
ok('mid-sentence "C+1" is left as text', !pill('The grade went from C+1 to B'));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
