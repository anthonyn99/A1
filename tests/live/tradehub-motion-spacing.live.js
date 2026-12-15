// TradeHub (Tony 2026-12-15), in the real page with the quant mock: the chart's top row keeps ONE gap between every
// button, Compare to the last icon included; Playbook rises in when opened and slides between Notebook and Content, then
// rests exactly where it was fitted, holding no animation.
//
// Run: node tests/live/tradehub-motion-spacing.live.js
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};
// Records every Web Animation started on Playbook's parts.
const SPY = `(() => { const real = Element.prototype.animate; window.__moves = [];
  Element.prototype.animate = function (k, o) { const c = String(this.className || ''); if (/tb-pb-(host|content)|tbx-head/.test(c)) window.__moves.push({ c: c.split(' ')[0], from: k[0] && k[0].transform, ms: o && o.duration }); return real.apply(this, arguments); }; })();`;

(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: SPY });
  const { js, until, size, boot, tab, shot } = driver(c);
  await size(2200, 950);
  await boot({ quant: true });

  console.log('\nThe chart toolbar');
  await tab('charts');
  ok('Charts opens', await until(`document.querySelector('[data-ch-main] .ch-main-row, .ch-main-row')`, 20000));
  await sleep(1500);
  const g = JSON.parse(await js(`
    var row=[...document.querySelectorAll('.ch-main-row')].find(r=>r.offsetParent);
    var parts=[]; [...row.children].forEach(grp=>[...grp.children].forEach(e=>{ var s=getComputedStyle(e), b=e.getBoundingClientRect(); if(b.width>2&&s.position!=='absolute'&&s.visibility!=='hidden') parts.push({n:e.getAttribute('aria-label')||e.className||e.tagName,l:b.left,r:b.right,t:b.top}); }));
    parts.forEach(p=>p.line=Math.round(p.t/24)); parts.sort((a,b)=>a.line-b.line||a.l-b.l);
    return JSON.stringify(parts.slice(1).map((p,i)=>({after:parts[i].n,before:p.n,wrapped:p.line!==parts[i].line,gap:Math.round((p.l-parts[i].r)*10)/10})).filter(x=>!x.wrapped));`));
  ok('every button is the same distance from the next', g.length >= 5 && g.every((x) => Math.abs(x.gap - 6) <= 0.6), JSON.stringify(g));
  console.log('  shot: ' + await shot('toolbar-spacing'));

  console.log('\nPlaybook');
  await js('window.__moves.length=0; 1');
  await tab('playbook');
  ok('it opens', await until(`document.querySelector('.tb-pb-page .tb-pb-host')`, 8000));
  let m = JSON.parse(await js('return JSON.stringify(window.__moves);'));
  ok('opening it: the title and the pane rise in', m.some((x) => x.c === 'tbx-head') && m.some((x) => x.c === 'tb-pb-host' && /0px, ?14px/.test(x.from)), JSON.stringify(m));
  await sleep(2500);
  const rest = () => js(`var h=[...document.querySelectorAll('.tb-pb-host,.tb-pb-content')].find(e=>e.offsetParent), p=h.closest('.tb-scroll-visible'), a=h.getBoundingClientRect(), b=p.getBoundingClientRect(); return JSON.stringify({gap:Math.round(b.top+p.clientHeight-a.bottom), still:h.getAnimations().length===0, wide:p.scrollWidth>p.clientWidth+1});`).then(JSON.parse);
  const r0 = await rest();
  ok('...and it rests fitted to the pane', r0.still && Math.abs(r0.gap - 16) <= 1, JSON.stringify(r0));
  for (const [id, sel, sign] of [['content', 'tb-pb-content', ''], ['notebook', 'tb-pb-host', '-'], ['content', 'tb-pb-content', '']]) {
    await js(`window.__moves.length=0; document.querySelector('.tb-pb-subtabs [data-seg="${id}"]').click(); 1`);
    await sleep(700);
    m = JSON.parse(await js('return JSON.stringify(window.__moves);'));
    const r = await rest();
    ok(`${id}: slides in once from its side, then rests fitted`, m.length === 1 && m[0].c === sel && m[0].from.startsWith(`translate3d(${sign}18px`) && r.still && !r.wide && Math.abs(r.gap - 16) <= 1, JSON.stringify({ m, r }));
  }
  console.log(`\n  ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
