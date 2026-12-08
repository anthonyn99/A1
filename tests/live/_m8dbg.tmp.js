'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  const { js, boot, tab } = driver(c);
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await boot({ quant: true });
  console.log(await js(`return JSON.stringify([...document.querySelectorAll('.tb-navtab[data-navid]')].map(function(b){ return b.dataset.navid + (b.offsetParent ? '+' : '-'); }));`));
  await tab('control'); await sleep(2500);
  console.log(await js(`return JSON.stringify({ page: (document.querySelector('[data-tb-mtop-page]')||{}).textContent, subs: document.querySelectorAll('.ctl-subs').length, editing: !!document.querySelector('.ctl-editing'), wl: document.querySelectorAll('[data-wlm-remove]').length });`));
  c.close && c.close(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
