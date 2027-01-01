// Every on/off in TradeHub is the sliding switch (Tony 2027-01-01), in the real page: Iris settings ▸ Voice and Limits,
// Control ▸ Alerts, and a chart's indicators. Each: drawn as the pill, really slides (the knob is caught between its two
// ends, a redraw included), its On/Off word follows, and the choice is still there after a reload.
// Run: CDP_PORT=9516 node tests/live/tradehub-toggles.live.js   (SHOTS_DIR for screenshots)
'use strict';
process.env.CDP_PORT = process.env.CDP_PORT || '9516';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); } };
(async () => {
  const api = quantApi(), c = await connect({ mock: api.mock }), errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || 'exception'); });
  const { js, until, size, boot, tab, shot } = driver(c);
  // Press a switch and follow its knob frame by frame: how far along it was each time (0 off, 16 on).
  const flip = async (sel) => JSON.parse(await js(`
    var q=function(){return document.querySelector(${JSON.stringify(sel)});}, i=q(); if(!i) return '{}';
    i.scrollIntoView({block:'center'});
    var x=function(){var n=q(); if(!n) return null; var t=getComputedStyle(n,'::after').transform; return t==='none'?0:new DOMMatrix(t).e;};
    var was=i.checked, seen=[], t0=performance.now(); i.click();
    return new Promise(function(r){ (function f(){ seen.push(x()); if(performance.now()-t0<450) requestAnimationFrame(f); else { var n=q(); r(JSON.stringify({was:was,now:n&&n.checked,role:n&&n.getAttribute('role'),sw:n&&n.classList.contains('tb-sw'),w:n&&n.offsetWidth,moving:seen.filter(function(v){return v>0.5&&v<15.5;}).length,end:x(),word:(n&&n.parentElement.querySelector('.nqx-sw-t')||{}).textContent})); } })(); });`));
  const slides = (name, r) => ok(name + ': a switch that slides', r.sw && r.role === 'switch' && r.w === 36 && r.now === !r.was && r.moving > 0 && Math.abs(r.end - (r.now ? 16 : 0)) < 0.5, JSON.stringify(r));
  try {
    await size(1600, 1000); await boot({ quant: true }); await tab('market'); await sleep(800);
    await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true})); 1`);
    await until(`document.querySelector('[data-nq-dock]') && !document.querySelector('[data-nq-dock]').hidden`, 8000);
    const P = `document.querySelector('[data-nq-settings-pop]')`;
    const view = async (v, sel) => { if (!(await js(`return !!${P};`))) { await js(`document.querySelector('[data-nq-dock] [data-nq-settings-btn]').click(); 1`); await until(P, 5000); } await js(`${P}.querySelector('[data-nqp-view="${v}"]').click(); 1`); return until(`document.querySelector('${sel}')`, 8000); };
    ok('Iris settings ▸ Voice opens', await view('voice', '[data-nq-chimes]'));
    const a = await flip('[data-nq-chimes]'); slides('Chimes', a); ok('its word follows: Off', a.word === (a.now ? 'On' : 'Off'), a.word);
    await shot('toggles-voice');
    const k = await flip('[data-nq-wake]'); ok('Wake phrase: a switch', k.sw && k.role === 'switch' && k.word === (k.now ? 'On' : 'Off'), JSON.stringify(k));
    if (k.now) await flip('[data-nq-wake]');
    if (await view('limits', '[data-nql-off]')) slides('Limits ▸ No stop', await flip('[data-nql-off]')); else ok('Limits opens', false);
    ok('no plain checkbox is left in Iris settings', await js(`return ![...${P}.querySelectorAll('input[type=checkbox]')].some(function(i){return !i.classList.contains('tb-sw');});`));
    await boot({ keep: true }); await tab('market'); await sleep(600);
    await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true})); 1`); await until(`document.querySelector('[data-nq-dock]') && !document.querySelector('[data-nq-dock]').hidden`, 8000);
    await view('voice', '[data-nq-chimes]');
    ok('Chimes is still as set after a reload', await js(`return document.querySelector('[data-nq-chimes]').checked === ${a.now};`));
    await js(`var x=${P} && ${P}.querySelector('[data-stp-close]'); if (x) x.click(); window.tbControlShow('alerts'); 1`); await tab('prompt');
    if (await until(`document.querySelector('[data-tal-card="price"]')`, 15000)) { slides('Alerts ▸ TaskHub card', await flip('[data-tal-card="price"]')); slides('Alerts ▸ Helios ▸ Trades', await flip('[data-al-cortex-on]')); } else ok('Alerts opens', false);
    ok('no plain checkbox is left in Alerts', await js(`return ![...document.querySelectorAll('[data-tal-control] input[type=checkbox]')].some(function(i){return !i.classList.contains('tb-sw');});`));
    await tab('charts'); await until(`document.querySelector('[data-ch-ind]')`, 15000); await sleep(600);
    await js(`document.querySelector('[data-ch-ind]').click(); 1`);
    if (await until(`document.querySelector('[data-ch-indmenu] [data-ch-kind="ema"]')`, 5000)) { slides('a chart indicator', await flip('[data-ch-indmenu] [data-ch-kind="ema"]')); await shot('toggles-indicators'); } else ok('the indicator menu opens', false, await js(`return (document.querySelector('[data-ch-indmenu]')||{}).outerHTML||'none';`));
    ok('no page errors', errs.length === 0, errs.join(' | '));
  } catch (e) { ok('the run finished', false, e.stack); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  c.close && c.close(); process.exit(fail ? 1 : 0);
})();
