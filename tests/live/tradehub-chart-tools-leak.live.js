#!/usr/bin/env node
// Memory behind the chart's tools (Batch 27, rulebook 22): replay, copy image, the countdown, every indicator and the menus used
// again and again; after garbage collection the heap, elements and listeners must be back where the warm-up left them.
// Run: CDP_PORT=94xx node tests/live/tradehub-chart-tools-leak.live.js
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
const CH = "document.querySelector('[data-charts]').__charts.active()", ROUNDS = Number(process.env.ROUNDS) || 40;
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + '  -> ' + x); } };
(async () => {
  const c = await connect({ mock: quantApi().mock });
  await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Performance.enable'); await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  const { js, until, size, boot, tab } = driver(c);
  await size(1440, 900); await boot({ quant: true }); await tab('charts'); await until(`${CH} && ${CH}.info().ready`, 20000); await sleep(1500);
  const now = async () => { for (let i = 0; i < 3; i++) { await c.send('HeapProfiler.collectGarbage'); await sleep(250); } const m = Object.fromEntries((await c.send('Performance.getMetrics')).result.metrics.map((x) => [x.name, x.value])); return { mb: +(m.JSHeapUsedSize / 1048576).toFixed(1), nodes: m.Nodes, listeners: m.JSEventListeners }; };
  const ALL = ['structure', 'zones', 'sessionProfile', 'prior', 'agree', 'adx', 'squeeze'].map((type) => ({ type }));
  const round = () => js(`const ch = ${CH}, w = (n) => new Promise((r) => setTimeout(r, n)); ch.set({ indicators: ${JSON.stringify(ALL)}, count: true }); await w(80); ch.replay.start(ch.geo.t(ch.geo.width() / 2)); for (let i = 0; i < 5; i++) ch.replay.step(1); ch.replay.play(); await w(60); await ch.image(); ch.replay.stop(); for (const s of ['[data-ch-display]', '[data-ch-ind]']) { document.querySelector(s).click(); await w(30); document.querySelector(s).click(); } ch.set({ indicators: [], count: false }); await w(150); return 1;`);
  for (let i = 0; i < 12; i++) await round(); await sleep(1500);
  const a = await now(); for (let i = 0; i < ROUNDS; i++) await round(); await sleep(1500); const b = await now();
  console.log('  ' + JSON.stringify(a) + ' → ' + JSON.stringify(b));
  ok(ROUNDS + ' rounds leave no memory behind', b.mb - a.mb < 4, b.mb - a.mb); ok('...no elements', b.nodes - a.nodes < 200, b.nodes - a.nodes); ok('...no listeners', b.listeners - a.listeners < 20, b.listeners - a.listeners);
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
