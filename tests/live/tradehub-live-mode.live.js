// TradeHub Paper | Live (A1-Priv TradeHub/ui/live-mode.js, Tony 2026-12-08): only the pills swap (Tony 2026-12-09: no wave
// at all), nothing moves. Trading in Live refuses every order (New order, the ticket, the chart's order menu); Helios in
// Live changes the pill only. Trading keeps its mode when left and opened again.
//
// Run: node tests/live/tradehub-live-mode.live.js   (own CDP_PORT; SHOTS_DIR=<dir> keeps a frame)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
const { BOT, fakeBot } = require('./cortex-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};

(async () => {
  const api = quantApi(), bot = fakeBot();
  const base = api.mock.handle.bind(api.mock);
  const mock = { ...api.mock, patterns: [...api.mock.patterns, BOT + '/*'], handle: (req) => (req.url.startsWith(BOT) ? bot.handle(req) : base(req)) };
  const c = await connect({ mock });
  const errs = [];
  await c.send('Network.enable'); await c.send('Network.clearBrowserCache');
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const d = driver(c), { until, size, boot, tab, shot } = d;
  // The page's own copy of TradeHub's modules (wherever the page loaded them from), for checks from code.
  const js = (e) => d.js(`var UI=(performance.getEntriesByType('resource').map(function(x){return x.name;}).find(function(n){return n.indexOf('/TradeHub/ui/live-mode.js')>=0;})||'').split('live-mode.js')[0] || new URL('TradeHub/ui/', location.href).href; ` + e);   // the resource list stops at 250 entries on a busy page
  const T = '[data-trading-tab]', N = '[data-cortex-tab]';
  const cardBg = (sel) => js(`var e=document.querySelector('${sel}'); return e ? getComputedStyle(e).backgroundColor : null;`);

  try {
    console.log('\n1. Trading: only the pills swap');
    await size(1440, 900);
    await boot({ quant: true });
    await tab('trading');
    ok('Trading is up with PAPER', await until(`document.querySelector('${T} [data-mode-badge]') && document.querySelector('${T} [data-mode-badge]').textContent === 'PAPER'`, 15000));
    const posV = () => js(`return JSON.stringify([...document.querySelectorAll('${T} .lay-card')].slice(0,4).map(function(e){var r=e.getBoundingClientRect();return [r.left,r.top,r.width,r.height];}));`);
    await sleep(1500);   // the tab's cards finish coming in first
    const pv1 = await posV();
    const bgV = await cardBg(`${T} .lay-card`);
    await js(`document.querySelector('${T} [data-trade-mode="live"]').click(); return 1;`);
    await sleep(60);
    ok('no ring, no wave', await js(`return !document.querySelector('.tbx-ripple');`));
    ok('no ink, no backdrop, no sheets', await js(`return !document.querySelector('.tbx-live-bg:not(.tbv2-bg-host>*),.tbx-live-host,.tbx-sheet');`));
    ok('the pill reads LIVE at once and pops in', await js(`var b=document.querySelector('${T} [data-mode-badge]'); return b.textContent==='LIVE' && [...b.children].some(function(e){return e.getAnimations().length>0;});`));
    ok('Live is pressed and orders are locked', await js(`return document.querySelector('${T}').hasAttribute('data-tb-live') && document.querySelector('${T} [data-trade-mode="live"]').getAttribute('aria-pressed')==='true' && document.querySelector('${T} [data-pp-new]').disabled;`));
    ok('the cards keep their colour', (await cardBg(`${T} .lay-card`)) === bgV, bgV);
    await shot('live-on');
    const pv2 = await posV(); ok('nothing moved by a pixel', pv2 === pv1, pv1 + ' / ' + pv2);
    console.log('\n2. Trading in Live refuses every order');
    ok('New order is greyed and disabled', await js(`var b=document.querySelector('${T} [data-pp-new]'); return !!b && b.disabled && getComputedStyle(b).pointerEvents==='none';`));
    await js(`var b=document.querySelector('${T} [data-pp-new]'); b.disabled=false; b.click(); b.disabled=true; return 1;`);
    await sleep(200);
    ok('even a forced click opens no ticket', await js(`return !document.querySelector('[data-ot-scrim="ticket"]');`));
    ok('a ticket asked for from code opens none either', await js(`return import(UI+'order-ticket.js').then(function(m){ var r=m.openOrderTicket({ paper: { broker:'alpaca' } }); return r===null && !document.querySelector('[data-ot-scrim="ticket"]'); });`));
    ok('the chart order menu: red LIVE · Alpaca tag, order rows greyed, Alert here kept', await js(`return import(UI+'chart-order-menu.js').then(function(m){ var o=m.openOrderMenu({ x:200, y:200, symbol:'AAPL', price:100, last:101, broker:'alpaca', locked:true }); var el=o.el, rows=[...el.querySelectorAll('[data-com]')]; var good = el.querySelector('[data-cho-locked]') && rows.filter(function(r){return r.disabled;}).length===rows.length-1 && !el.querySelector('[data-com="alert"]').disabled && /^LIVE · Alpaca$/.test(el.querySelector('.pt-badge').textContent) && getComputedStyle(el.querySelector('.pt-badge')).color==='rgb(240, 112, 127)'; o.close(); return !!good; });`));
    ok('the chart lines know about the lock (tradeLocked)', await js(`return import(UI+'live-mode.js').then(function(m){ return m.tradeLocked() && m.getMode('trading')==='live' && m.getMode('cortex')==='paper'; });`));

    console.log('\n3. Leaving and coming back keeps Live; then back to Paper');
    await tab('portfolio');
    await tab('trading');
    ok('back on Trading: Live at once', await until(`document.querySelector('${T}[data-tb-live]') && document.querySelector('${T} [data-mode-badge]').textContent==='LIVE'`, 8000));
    await js(`document.querySelector('${T} [data-trade-mode="paper"]').click(); return 1;`);
    await sleep(60);
    ok('back to Paper: PAPER, orders allowed, no ring', await js(`return !document.querySelector('.tbx-ripple') && document.querySelector('${T} [data-mode-badge]').textContent==='PAPER' && !document.querySelector('${T}').hasAttribute('data-tb-live') && !document.querySelector('${T} [data-pp-new]').disabled;`));
    for (let i = 0; i < 6; i++) { await js(`document.querySelector('${T} [data-trade-mode="${i % 2 ? 'paper' : 'live'}"]').click(); return 1;`); await sleep(40); }
    ok('fast presses: nothing drawn, the last press wins', await js(`return !document.querySelector('.tbx-ripple') && document.querySelector('${T} [data-mode-badge]').textContent==='PAPER';`));
    console.log('\n4. Helios: the pill only, and a reload');
    await tab('cortex');
    ok('Helios: Paper, no badge', await until(`document.querySelector('${N} [data-mode-badge]') && document.querySelector('${N} [data-mode-badge]').textContent===''`, 15000));
    await js(`return import(UI+'live-mode.js').then(function(m){ m.setMode('cortex','live'); return 1; });`);
    await sleep(60);
    ok('Helios Live: the LIVE pill only, no ring or backdrop', await js(`return !document.querySelector('.tbx-ripple') && document.querySelector('${N} [data-mode-badge]').textContent==='LIVE' && !document.querySelector('.tbx-live-bg:not(.tbv2-bg-host>*)');`));
    ok('Helios has no Paper | Live switch, and its Live does not lock Trading', await js(`return !document.querySelector('${N} [data-cortex-mode]') && import(UI+'live-mode.js').then(function(m){ return !m.tradeLocked(); });`));
    await tab('portfolio');
    ok('leaving the tab leaves nothing behind', await until(`!document.querySelector('.tbx-ripple,.tbx-live-bg:not(.tbv2-bg-host>*),.tbx-live-host')`, 2500));

    // Tony 2026-12-10: Helios has no Paper | Live switch until Settings gets its Live button, so a reload brings it back to PAPER.
    await c.send('Page.reload', {});
    await until(`document.querySelector('.tb-navtab')`, 20000); await sleep(800);
    await tab('cortex');
    ok('a reload brings Helios back to Paper, no badge', await until(`document.querySelector('${N} [data-mode-badge]') && document.querySelector('${N} [data-mode-badge]').textContent===''`, 15000));

    ok('no page errors', errs.length === 0, errs.join(' | '));
  } catch (e) { ok('the run finished', false, e.stack); }
  console.log(`\n${pass} passed, ${fail} failed`);
  try { c.ws.close(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})();
