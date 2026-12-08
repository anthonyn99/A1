'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  const { js, boot, tab } = driver(c);
  for (const [w, h, t] of [[820, 1180, true], [1280, 800, false]]) {
    await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: t });
    await boot({ quant: true });
    for (const id of ['journal', 'portfolio', 'scanner', 'catalysts']) {
      await tab(id); await sleep(1800);
      console.log(w, id, await js(`var e=[...document.querySelectorAll('h2, .tbx-title')].find(function(x){ return x.offsetParent; }); var out=[]; var n=e; while(n && n.id!=='tradeboard-root'){ var s=getComputedStyle(n); if (parseFloat(s.paddingLeft)||parseFloat(s.marginLeft)) out.push((n.className||n.tagName).toString().slice(0,40)+' p'+s.paddingLeft+' m'+s.marginLeft); n=n.parentElement; } return Math.round(e.getBoundingClientRect().left) + ' | ' + out.join(' < ');`));
    }
  }
  c.close && c.close(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
