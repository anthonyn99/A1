// Notebook's markdown renderer (Notebook/core/md.js) feeds innerHTML in every
// journal and every program that mounts Notebook, so no markdown or inline HTML
// may produce live script (security pass 2026-12-07). Runs the real file in jsdom.
'use strict';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' });
dom.window.eval(fs.readFileSync(path.join(__dirname, '..', 'Notebook', 'core', 'md.js'), 'utf8'));
const md = dom.window._mdToHtml;

let pass = 0, fail = 0;
const t = (name, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name, extra || ''); } };
// Parse the output like the page does, then look for anything that could run.
function live(html) {
  const box = dom.window.document.createElement('div');
  box.innerHTML = html;
  for (const el of box.querySelectorAll('*')) {
    for (const a of Array.from(el.attributes)) {
      if (/^on/i.test(a.name)) return 'handler ' + a.name;
      if (/^(href|src)$/i.test(a.name) && /^\s*(javascript|vbscript|data:text)/i.test(a.value)) return 'url ' + a.value;
    }
    if (/^(script|iframe|object|embed)$/i.test(el.tagName)) return 'tag ' + el.tagName;
  }
  return '';
}

const bad = [
  ['javascript: link', '[click](javascript:alert(1))'],
  ['quote breaks out of href', '[x](https://a"onmouseover="alert(1))'],
  ['javascript: image', '![a](javascript:alert(1))'],
  ['reference javascript: link', '[x][r]\n\n[r]: javascript:alert(1)'],
  ['span with unquoted handler', 'hi <span onmouseover=alert(1)>there</span>'],
  ['a with javascript: href', '<a href="javascript:alert(1)">x</a>'],
  ['a with quoted handler', '<a href="https://ok.com" onclick="alert(1)">x</a>'],
  ['raw script tag', '<script>alert(1)</script>'],
  ['img onerror (not whitelisted)', '<img src=x onerror=alert(1)>'],
];
for (const [name, src] of bad) { const out = md(src); const why = live(out); t('blocks ' + name, !why, why + ' in ' + out); }

const good = md('**bold** and [site](https://example.com) and <span class="hl">mark</span> and ![p](https://example.com/a.png)');
t('keeps bold, links, safe spans and images',
  /<strong>bold<\/strong>/.test(good) && /href="https:\/\/example.com"/.test(good) && /<span class="hl">mark<\/span>/.test(good) && /<img src="https:\/\/example.com\/a.png"/.test(good), good);
t('quotes in plain text still read as quotes', /He said &quot;hi&quot;|He said "hi"/.test(md('He said "hi"')));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
