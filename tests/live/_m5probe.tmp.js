'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  const { js, until, boot, tab, shot } = driver(c);
  const set = async (w, h, touch) => { await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: touch }); await c.send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: touch ? 5 : 0 }); };
  await set(390, 844, true);
  await boot({ quant: true }); await tab('market'); await until(`document.querySelectorAll('[data-mk] .lay-card').length > 3`, 10000); await sleep(1500);
  console.log(await js(`return [...document.querySelectorAll('[data-mk] .lay-card')].map(function(e){ return e.dataset.card + ':' + Math.round(e.getBoundingClientRect().height) + ':' + (function(b){ return b ? b.scrollHeight - b.clientHeight : '-'; })(e.querySelector('.lay-body')); }).join(' ');`));
  const ids = ['filings', 'movers', 'news', 'sectors', 'rotation'];
  for (const id of ids) {
    const has = await js(`var e=document.querySelector('[data-mk] .lay-card[data-card="${id}"]'); if(!e) return false; e.scrollIntoView({block:'start'}); var s=document.querySelector('.tb-scroll, .tb-main'); return true;`);
    if (has) { await sleep(500); await shot('p-market-' + id); }
  }
  await tab('charts'); await sleep(2500);
  await shot('p-charts');
  await js(`var r=document.querySelector('.ch-rail [data-sym], .ch-rail button'); return 1;`);
  await set(820, 1180, true); await sleep(1200);
  await tab('scanner'); await until(`document.querySelectorAll('[data-scanner] .sc-sig').length > 0`, 15000); await sleep(500);
  await js(`var s=[...document.querySelectorAll('[data-scanner] .sc-sig')].find(function(e){return e.offsetParent;}); s.click(); return 1;`); await sleep(1500);
  await shot('t-ticker');
  c.close && c.close(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
