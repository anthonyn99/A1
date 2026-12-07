'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
(async () => {
  const api = quantApi(); const c = await connect({ mock: api.mock });
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  const { js, size, boot, tab } = driver(c);
  await size(1504, 900); await boot({ quant: true }); await tab('cortex'); await sleep(2000);
  console.log(await js(`try { var m = await import('/A1/TradeHub/ui/cortex.js'); var d = document.createElement('div'); document.body.append(d); m.mountCortexTab(d); return 'mounted ok: ' + d.querySelector('.ncx-page').children.length; } catch (e) { return 'ERR ' + e.stack.slice(0, 700); }`));
  process.exit(0);
})();
