'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
(async () => {
  const api = quantApi(); const c = await connect({ mock: api.mock });
  const errs = [];
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(JSON.stringify(m.params.exceptionDetails).slice(0, 600)); if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errs.push(m.params.args.map((a) => a.value || a.description).join(' ').slice(0, 600)); });
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  const { js, size, boot, tab } = driver(c);
  await size(1504, 900); await boot({ quant: true }); await tab('cortex'); await sleep(3000);
  console.log(await js(`var t=document.querySelector('[data-cortex-tab]'); return t ? t.outerHTML.slice(0,900) : 'no tab: ' + (document.querySelector('#tradeboard-root')||{}).innerText?.slice(0,300);`));
  console.log('errors', errs.join('\n'));
  process.exit(0);
})();
