'use strict';
process.env.CDP_PORT = process.env.CDP_PORT || '9439';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  const { js, until, size, boot, tab } = driver(c);
  await size(1280, 900);
  await boot({ quant: true }); await tab('market'); await sleep(3000);
  await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true})); 1`);
  await until(`document.querySelector('[data-nq-dock]') && !document.querySelector('[data-nq-dock]').hidden`, 8000);
  await sleep(1500);
  console.log('AB:', await js(`var L=document.querySelector('[data-nq-list]'); var t0, A=0, B=0;
    var host=document.createElement('div'); L.appendChild(host); getComputedStyle(host).color;
    for (var k=0;k<20;k++){ t0=performance.now(); var d=document.createElement('div'); d.textContent='chunk '+k; host.replaceChildren(d); getComputedStyle(d).color; A+=performance.now()-t0; }
    host.remove(); return JSON.stringify({ replaceEl20: Math.round(A) });`));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
