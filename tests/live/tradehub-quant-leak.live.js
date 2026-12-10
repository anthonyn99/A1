// TradeHub Quant: no memory left behind by the screens redrawn on 2026-11-29 (Tony: "my TradeHub tab went up to 700+ MB").
// After a warm-up round, the same work is repeated many times; then, after garbage collection, the JS heap, the DOM
// node count and the event listener count must be back near where the warm-up left them:
//   the ticker panel opened from a Scanner signal (Overview, Dossier, back) and closed; the Scanner's four views;
//   Iris's Settings popup (Voice) opened and closed; Neo Cortex's Settings popup opened and closed;
//   the Memory card's tab visited; a bottom-middle notice shown.
// Run: node tests/live/tradehub-quant-leak.live.js   (own CDP_PORT)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, CLOCK } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};
const MIN = 60000;

(async () => {
  const api = quantApi();
  const sig = (id, symbol, verdict) => ({ id, symbol, setup: 'orb', horizon: 'day', dir: 'long', at: CLOCK - 2 * MIN, expires: CLOCK + 60 * MIN, verdict, score: 70, zone: [100, 101], entry: 100.5, stop: 99, targets: [102, 104], rr: [1.5, 3], why: ['strong trend'], notes: [], status: 'open', backtested: false });
  api.state.signals = [sig('sleak0001', 'NVDA', 'GO'), sig('sleak0002', 'AAPL', 'WATCH'), sig('sleak0003', 'MSFT', 'NO-GO')];
  const c = await connect({ mock: api.mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Performance.enable'); await c.send('HeapProfiler.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot, tab } = driver(c);
  const metrics = async () => {
    for (let i = 0; i < 3; i++) { await c.send('HeapProfiler.collectGarbage'); await sleep(250); }
    const m = (await c.send('Performance.getMetrics')).result.metrics, g = (k) => (m.find((x) => x.name === k) || {}).value || 0;
    return { heapMB: +(g('JSHeapUsedSize') / 1048576).toFixed(1), nodes: g('Nodes'), listeners: g('JSEventListeners') };
  };

  await size(1280, 900);
  await boot({ quant: true });

  async function round() {
    await tab('scanner');
    await until(`document.querySelector('[data-sc-sig="sleak0001"]')`, 15000);
    await js(`document.querySelector('[data-sc-sig="sleak0001"]').click(); 1`);
    await until(`document.querySelector('[data-tkp]')`, 5000);
    await js(`document.querySelector('[data-tkp-dossier]').click(); 1`); await sleep(400);
    await js(`document.querySelector('[data-tkp-tab="overview"]').click(); 1`); await sleep(200);
    await js(`document.querySelector('[data-tkp-close]').click(); 1`);
    await until(`!document.querySelector('[data-tkp]')`, 3000);
    for (const v of ['ledger', 'score', 'paper', 'board']) { await js(`document.querySelector('[data-sc-view="${v}"]').click(); 1`); await sleep(120); }
    // Iris is the dock only (2026-12-08): open it, its sidebar, Settings, then close it all again.
    await js(`var d=document.querySelector('[data-nq-dock]'); if(d.hidden) document.querySelector('[data-nq-launch]').click(); 1`);
    await until(`!document.querySelector('[data-nq-dock]').hidden && document.querySelector('[data-nq-dock] [data-nq-side-btn]')`, 15000);
    await js(`var s=document.querySelector('[data-nq-dock] [data-nq-side-btn]'); if(s.getAttribute('aria-expanded')!=='true') s.click(); 1`); await sleep(350);
    await js(`var b=document.querySelector('[data-nq-dock] [data-nq-settings-btn]'); if(b) b.click(); 1`);
    await until(`document.querySelector('[data-nq-settings-pop] [data-nq-voices]')`, 8000);
    await js(`var x=document.querySelector('[data-stp-close]'); if(x) x.click(); 1`); await sleep(200);
    await js(`var d=document.querySelector('[data-nq-dock]'); if(!d.hidden) document.querySelector('[data-nq-close]').click(); 1`);
    await tab('cortex');
    await until(`document.querySelector('[data-ncx-settings-btn]')`, 15000);
    await js(`document.querySelector('[data-ncx-settings-btn]').click(); 1`); await sleep(500);
    await js(`var b=document.querySelector('[data-stp-close]'); if(b) b.click(); 1`);
    await js(`window.tbNotice && window.tbNotice('leak check'); 1`);
  }

  console.log('\nWarm-up');
  await round(); await round();
  await tab('market'); await sleep(800);
  const base = await metrics();
  console.log('  after warm-up: ' + JSON.stringify(base));

  console.log('\nTwelve more rounds');
  for (let i = 0; i < 12; i++) await round();
  await tab('market'); await sleep(800);
  const after = await metrics();
  console.log('  after 12 rounds: ' + JSON.stringify(after));

  ok('the JS heap is back within 6 MB of the warm-up (12 popups, view switches and Settings opened and closed)', after.heapMB - base.heapMB < 6, JSON.stringify({ base, after }));
  ok('no DOM nodes pile up (within 1,500)', after.nodes - base.nodes < 1500, JSON.stringify({ base, after }));
  ok('no event listeners pile up (within 150)', after.listeners - base.listeners < 150, JSON.stringify({ base, after }));
  ok('no popup, notice or settings box left on the page', await js(`return !document.querySelector('[data-tkp], .stp-scrim') && document.querySelectorAll('[data-tb-notice]').length <= 1;`));
  ok('no uncaught errors', errs.length === 0, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
