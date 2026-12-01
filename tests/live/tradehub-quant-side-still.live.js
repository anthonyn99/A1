// Neo Quant's conversation sidebar slides without shaking anything (Tony 2026-12-01): while it slides in and out, in the
// desktop dock AND on the Neo Quant tab, the chat's buttons and text keep the exact same place every animation frame.
// It used to animate widths (the dock's, the frame's), which re-laid the chat out at a sub-pixel offset every frame.
//
// Run: CDP_PORT=93xx node tests/live/tradehub-quant-side-still.live.js
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); }
};
// Click the sidebar button inside `scope`, then record every frame for 320 ms where the chat's composer, its input,
// the side button and the dock title sit. Returns the distinct positions each one took.
const sample = (scope) => `return new Promise(function(res){
  var S=${scope}; var pick=function(){ return {
    input: S.querySelector('.nq-compose .nq-input'), mic: S.querySelector('.nq-compose .nq-mic'),
    btn: S.querySelector('[data-nq-side-btn]'), title: (S.closest('.nq-dock')||S).querySelector('.nq-dock-title') }; };
  var els=pick(), seen={}; Object.keys(els).forEach(function(k){ seen[k]={}; });
  var t0=performance.now();
  S.querySelector('[data-nq-side-btn]').click();
  (function f(){
    Object.keys(els).forEach(function(k){ var e=els[k]; if(!e||!e.isConnected) return; var r=e.getBoundingClientRect(); seen[k][r.left.toFixed(2)+','+r.top.toFixed(2)+','+r.width.toFixed(2)]=1; });
    if(performance.now()-t0<320) requestAnimationFrame(f); else res(JSON.stringify(Object.fromEntries(Object.keys(seen).map(function(k){ return [k,Object.keys(seen[k])]; }))));
  })();
});`;
// The slide may move each thing at most ONCE (the layout's single change at start or end), never frame by frame.
const still = (r) => Object.entries(r).every(([, v]) => v.length <= 2);

(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot, tab } = driver(c);
  const D = `document.querySelector('[data-nq-dock]')`;
  await size(1504, 900);
  await boot({ quant: true }); await tab('market');
  await js(`if(${D}.hidden) document.querySelector('[data-nq-launch]').click(); 1`);
  await until(`!${D}.hidden && ${D}.querySelector('[data-nq-side-btn]')`, 8000); await sleep(800);
  const isOpen = (scope) => js(`return ${scope}.querySelector('[data-nq-side-btn]').getAttribute('aria-expanded')==='true';`);
  if (!(await isOpen(D))) { await js(`${D}.querySelector('[data-nq-side-btn]').click(); 1`); await sleep(400); }

  const shutD = JSON.parse(await js(sample(D))); await sleep(200);
  ok('dock: closing the sidebar moves no button or text in the chat or header', still(shutD) && shutD.input.length === 1 && shutD.title.length === 1, JSON.stringify(shutD));
  const openD = JSON.parse(await js(sample(D))); await sleep(200);
  ok('dock: opening it moves nothing either', still(openD) && openD.input.length === 1 && openD.title.length === 1, JSON.stringify(openD));
  const w = JSON.parse(await js(`return JSON.stringify({open:${D}.getBoundingClientRect().width, clip:getComputedStyle(${D}).clipPath});`));
  ok('dock: it ends wide and unclipped', w.open > 550 && (w.clip === 'none' || !w.clip), JSON.stringify(w));

  await tab('neo'); await sleep(800);
  const T = `document.querySelector('#tradeboard-root [data-nq-shell]:not(.nq-dock [data-nq-shell])')`;
  const has = await until(`${T} && ${T}.querySelector('[data-nq-side-btn]')`, 8000);
  ok('the Neo Quant tab has the sidebar button', has);
  if (has) {
    if (!(await isOpen(T))) { await js(`${T}.querySelector('[data-nq-side-btn]').click(); 1`); await sleep(400); }
    const shutT = JSON.parse(await js(sample(T))); await sleep(200);
    ok('tab: closing it re-lays the chat out at most once, never frame by frame', still(shutT), JSON.stringify(shutT));
    const openT = JSON.parse(await js(sample(T))); await sleep(200);
    ok('tab: opening it the same', still(openT), JSON.stringify(openT));
  }
  ok('no page errors', !errs.length, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  c.ws.close(); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
