'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  const { js, until, boot, tab } = driver(c);
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await boot({ quant: true });
  await tab('neo'); await sleep(2500);
  console.log(await js(`var i=[...document.querySelectorAll('.nq-input')].find(function(e){return e.offsetParent;}); i.focus(); return JSON.stringify({ touch: document.documentElement.getAttribute('data-touch'), dev: document.documentElement.getAttribute('data-dev'), kbfn: typeof TBDevice.keyboard, kb: TBDevice.keyboard && TBDevice.keyboard(), act: document.activeElement.tagName, coarse: matchMedia('(pointer: coarse)').matches, src: [...document.scripts].filter(function(s){return /device/.test(s.src);}).map(function(s){return s.src;}) });`));
  await js(`[...document.querySelectorAll('[data-tal-bell]')].find(function(e){return e.offsetParent;}).click(); return 1;`); await sleep(1200);
  console.log(await js(`return JSON.stringify([...document.querySelectorAll('.tal-box.tac button')].filter(function(e){ return e.offsetParent && e.getBoundingClientRect().height < 38; }).map(function(e){ return e.className + '|' + e.textContent.trim().slice(0,30) + '|' + (e.getAttribute('aria-label')||'') + '|' + Math.round(e.getBoundingClientRect().height); }));`));
  c.close && c.close(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
