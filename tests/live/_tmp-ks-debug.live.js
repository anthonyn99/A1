// Temporary debug (deleted after use).
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  const { js, until, size, boot, tab } = driver(c);
  await size(1504, 1000); await boot({ quant: true }); await tab('charts');
  await until(`document.querySelector('.lay-card[data-card="stats"] [data-sk-stat="marketCap"]')`, 15000);
  await sleep(1500);
  console.log(await js(`var K=document.querySelector('.lay-card[data-card="stats"]'); var e=K.querySelector('[data-sk-stat="marketCap"]'); var out=[]; for (var n=e; n && n!==document.body; n=n.parentElement){ var cs=getComputedStyle(n); out.push((n.className||n.tagName)+' d='+cs.display+' v='+cs.visibility+' cv='+cs.contentVisibility+' h='+Math.round(n.getBoundingClientRect().height)); } return JSON.stringify({text: e.innerText, tc: e.textContent, rect: e.getBoundingClientRect().top, chain: out.slice(0,8)});`));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
