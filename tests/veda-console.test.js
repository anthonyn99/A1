#!/usr/bin/env node
/**
 * Console, the look of Veda's TaskHub (docs/Theme/veda-console.md).
 *
 * The two TaskHubs share one script scope and several components, so this pins
 * the seams: what Tony's side receives stays exactly what it was, and Console's
 * CSS cannot reach past Veda's TaskHub.
 *
 * Run: node tests/veda-console.test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const s = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8').replace(/\r\n/g, '\n');
let fail = 0;
const ok = (name, cond) => { console.log((cond ? '  ok   ' : '  FAIL ') + name); if (!cond) fail++; };

ok("shared dialogs carry Tony's own values", s.includes('const TH_DLG_TONY={BG:"#17151c",S1:"#232129",BDL:"#4c4857",TX:"#f4f2f7",TXD:"#c6c2cf",RED:"#e59a8c",R:8,R2:8,F1:10,F2:12,LS:1.5,W6:600,W7:700};'));
ok('DatePicker and ConfirmDeleteModal pick by T', (s.match(/const P=T\?TH_DLG_TONY:VD_DLG;/g) || []).length === 2);
ok("Veda's own calls never pass T to them", !/RC\((DatePicker|ConfirmDeleteModal),\{[^}]*[,{]T[,:}]/.test(s));

const css = (s.match(/<style id="veda-console-css">([\s\S]*?)<\/style>/) || [])[1] || '';
const rules = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media[^{]*\{([\s\S]*?\})\s*\}/g, '$1').split('}').map((r) => r.split('{')[0].trim()).filter(Boolean);
const scoped = /^(#veda-root|#vr-root|#uim-overlay\.console|#thset-overlay #thset-box\.veda|html\[data-thv-console\])/;
// Selectors are split at top-level commas only (not inside :is()).
const parts = rules.flatMap((r) => r.split(/,(?![^(]*\))/)).map((x) => x.trim());
ok('there are rules to check', parts.length > 40);
const loose = parts.filter((p) => !scoped.test(p));
ok('every Console rule is scoped to her TaskHub' + (loose.length ? ': ' + loose.join(' | ') : ''), !loose.length);

const block = s.slice(s.indexOf('const VD_TILE='), s.indexOf('ReactDOM.render(RC(App),document.getElementById("vr-root"))'));
ok('no old mauve left in her block', !/#8D769A|141,118,154|#C3B2D0/i.test(block));
ok('no text under 12px in her block', ![...block.matchAll(/fontSize:(\d+(?:\.\d+)?)/g)].some((m) => +m[1] < 12));

console.log(fail ? `\n${fail} failed` : '\nall passed');
process.exit(fail ? 1 : 0);
