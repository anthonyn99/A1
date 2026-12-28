#!/usr/bin/env node
/**
 * Console, the look of StudyOS (docs/Theme/studyos-console.md): one palette,
 * two typefaces, and only one running-timer readout per screen size.
 *
 * Run: node tests/studyos-console.test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'V1', f), 'utf8').replace(/\r\n/g, '\n');
let fail = 0;
const ok = (name, cond) => { console.log((cond ? '  ok   ' : '  FAIL ') + name); if (!cond) fail++; };

const css = read('StudyOS/css/studyos.css');
const html = read('studyos.html');
const token = (name) => (css.match(new RegExp('--' + name + ':\\s*([^;]+);')) || [])[1];

for (const [name, value] of [['ground', '#111015'], ['panel', '#1f1f21'], ['tile', '#506384'], ['ink', '#f3f0e5'], ['link', '#93a8cd']]) {
  ok(`--${name} is ${value}`, (token(name) || '').toLowerCase() === value);
}
ok('type is Chakra Petch and Kode Mono', /Chakra Petch/.test(token('font-sans')) && /Kode Mono/.test(token('font-figure')));
ok('the page loads both fonts', /Chakra\+Petch/.test(html) && /Kode\+Mono/.test(html));
ok("the page still loads the Notebook's fonts", ['Inter', 'Manrope', 'Nunito'].every((f) => html.includes('family=' + f)));

// The lock (Guardian's colors) is the one place the old mauve stays.
const look = css.split('\n').filter((l) => !/--al-glow/.test(l)).join('\n');
ok('no old mauve in the stylesheet', !/#8D769A|#C3B2D0|141, ?118, ?154/i.test(look));
ok('the timer strip is hidden on desktop', /@media \(min-width: 1025px\) \{ #sos-pomo-banner \{ display: none !important; \} \}/.test(css));
ok('the timer pill is hidden below it', /@media \(max-width: 1024px\) \{\n\s*#study-root #topbar-pomo \{ display: none !important; \}/.test(css));

console.log(fail ? `\n${fail} failed` : '\nall passed');
process.exit(fail ? 1 : 0);
