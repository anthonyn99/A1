'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
(async () => {
  const api = quantApi(), c = await connect({ mock: api.mock });
  try {
    await c.send('Network.enable'); await c.send('Page.enable'); await c.send('Runtime.enable');
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
    const { js, size, boot, tab } = driver(c);
    await size(1280, 900);
    await boot({ quant: true, ls: { tradehub_layout: '{}' } });
    for (const t of ['trading','market','charts','news','catalysts','scanner','analysis','journal','portfolio','cortex']) {
      try { await tab(t); } catch (e) { console.log(t, 'no tab'); continue; }
      await sleep(2000);
      console.log(t, await js(`var o={}; document.querySelectorAll('#tradeboard-root *').forEach(function(n){ if(!n.getClientRects().length) return; var s=getComputedStyle(n); if(s.backdropFilter!=='none'){ var r=n.getBoundingClientRect(); if(r.width*r.height<1500) return; var k=n.tagName+'.'+String(n.className).trim().split(/\\s+/).slice(0,2).join('.'); o[k]=(o[k]||0)+1; } }); return JSON.stringify(o);`));
    }
    await tab('trading'); await sleep(1500);
    console.log('acct', await js(`var n=document.querySelector('[data-pp-equity]').closest('.lay-card'), s=getComputedStyle(n); return s.backdropFilter+' '+s.backgroundColor;`));
  } catch (e) { console.log(e.stack); }
  try { await c.send('Page.navigate', { url: 'about:blank' }); } finally { c.ws.close(); }
  process.exit(0);
})();
