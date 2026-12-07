'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
(async () => {
  const api = quantApi(); const c = await connect({ mock: api.mock });
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  const { js, size, boot, tab } = driver(c);
  await size(1504, 900); await boot({ quant: true }); await tab('cortex'); await sleep(3000);
  console.log(await js(`var t=document.querySelector('[data-cortex-tab]'); var p=t.querySelector('[data-ncx-subs]'); var g=t.querySelector('.ncx-page'); return 'pills: ' + (p? p.outerHTML.slice(0,500):'none') + ' ||| GRID: ' + (g? g.outerHTML.slice(0,700):'none');`));
  process.exit(0);
})();
