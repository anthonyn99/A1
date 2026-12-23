// Rulebook 13, 15, 18, 25, 26 in A1's code: no file may break them more often than the baseline in
// tests/fixtures/rule-lint-baseline.json, so the count only goes down (tools/rule-lint.mjs says how).
// After a cleanup, `node tools/rule-lint.mjs --write` lowers the baseline to what is left.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scan, compare, totals, baselinePath } from '../tools/rule-lint.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const base = JSON.parse(fs.readFileSync(baselinePath(ROOT), 'utf8'));
const now = scan(ROOT);
const over = compare(now, base);
for (const o of over) console.log(`FAIL ${o.rule} ${o.file}: ${o.now} (baseline ${o.was})`);
if (over.length) {
  console.log('Fix the new ones (in-page dialogs, outline SVG icons, 12-hour times, US spelling, Helios), never raise the baseline.');
  process.exit(1);
}
console.log('rule-lint ok ' + JSON.stringify(totals(now)));
