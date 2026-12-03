// Temporary debug (deleted after use).
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, CLOCK } = require('./quant-mock.js');
(async () => {
  const api = quantApi();
  const raw = (symbol) => ({ symbol, asOf: CLOCK - 3600000, pending: [], failed: {}, calls: 0, parts: {
    metric: { src: 'finnhub', at: CLOCK - 3600000, facts: { pe: 6.17, epsGrowth3y: 0.25, peHist: Array.from({ length: 20 }, (_, i) => ({ d: '2022-' + i, v: 8 + i })) } },
    sec: { src: 'sec', at: CLOCK - 3600000, facts: { freeCashFlow: 9e9 } } } });
  for (const s of ['NVDA', 'SPY', 'SNDK']) api.state.dossier[s] = raw(s);
  const asked = [];
  const mock0 = api.mock;
  const c = await connect({ mock: (req, u) => { if (/dossier|summary/.test(u.pathname || u)) asked.push(String(u.pathname || u) + (u.search || '')); return mock0(req, u); } });
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  const { js, until, size, boot, tab } = driver(c);
  await size(1504, 1000); await boot({ quant: true }); await tab('charts');
  await until(`document.querySelector('.lay-card[data-card="stats"] [data-sk-val]')`, 15000);
  await sleep(4000);
  console.log('asked', JSON.stringify(asked));
  console.log(await js(`var o=window._tbOps&&window._tbOps.charts&&window._tbOps.charts.stock&&window._tbOps.charts.stock.stats(); return JSON.stringify(o && o.model && o.model.valuation).slice(0,600);`));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
