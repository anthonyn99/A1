'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  const { js, boot, tab } = driver(c);
  for (const [w, h, t] of [[820, 1180, true], [390, 844, true], [1280, 800, false]]) {
    await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: t });
    await c.send('Emulation.setTouchEmulationEnabled', { enabled: t, maxTouchPoints: t ? 5 : 0 });
    await boot({ quant: true });
    await tab('playbook'); await sleep(3500);
    console.log(w, await js(`var l=document.querySelector('[data-nq-launch]'); if(!l) return 'no launcher'; var r=l.getBoundingClientRect(), s=getComputedStyle(l); var top=document.elementFromPoint(r.left+r.width/2, r.top+r.height/2); var chain=[]; var n=top; while(n && chain.length<6){ var cs=getComputedStyle(n); chain.push((n.className&&n.className.baseVal===undefined?n.className:n.tagName).toString().slice(0,50)+' z'+cs.zIndex+' '+cs.position); n=n.parentElement; } return JSON.stringify({ r:[Math.round(r.left),Math.round(r.top),Math.round(r.right),Math.round(r.bottom)], hidden:l.hidden, disp:s.display, vis:s.visibility, op:s.opacity, top: chain });`));
  }
  c.close && c.close(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
