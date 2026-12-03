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
  const c = await connect({ mock: api.mock });
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  const { js, until, size, boot, tab } = driver(c);
  await size(1504, 1000); await boot({ quant: true }); await tab('charts');
  await until(`document.querySelector('.lay-card[data-card="stats"] [data-sk-val]')`, 15000);
  await sleep(4000);
  console.log('asked', JSON.stringify(api.asked.filter(function(x){return /dossier|summary/.test(JSON.stringify(x));}).slice(0,10)));
  console.log(await js(`var o=window._tbOps&&window._tbOps.charts&&window._tbOps.charts.stock&&window._tbOps.charts.stock.stats(); return JSON.stringify(o && o.model && o.model.valuation).slice(0,600);`));
  console.log(await js("return fetch('TradeHub/ui/stock-cards.js',{cache:'no-store'}).then(function(r){return r.text();}).then(function(t){return 'cards has dossier flag: ' + /dossier: kind/.test(t);});"));
  console.log(await js("return JSON.stringify(performance.getEntriesByType('resource').filter(function(e){return /stock(-cards)?\.js|valuation/.test(e.name);}).map(function(e){return e.name.split('/').slice(-3).join('/') + ' ' + e.transferSize;}));"));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
