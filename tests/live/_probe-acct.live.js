'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
(async () => {
  const api = quantApi(), c = await connect({ mock: api.mock });
  try {
    await c.send('Network.enable'); await c.send('Page.enable'); await c.send('Runtime.enable');
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
    const { js, size, boot, tab } = driver(c);
    await size(+process.argv[2]||1280, +process.argv[3]||900);
    await boot({ quant: true, ls: { tradehub_layout: '{}' } });
    await tab('trading'); await sleep(2500);
    console.log(await js(`var e=document.querySelector('[data-pp-equity]'); var out=[]; for(var n=e;n&&n!==document.body;n=n.parentElement){ var s=getComputedStyle(n); if(s.backdropFilter!=='none'||s.boxShadow!=='none'||s.borderTopWidth!=='0px'||s.animationName!=='none'||s.transitionProperty!=='all'||s.outlineStyle!=='none'||s.contentVisibility!=='visible'||s.overflow!=='visible') out.push(n.tagName+'.'+String(n.className).slice(0,60)+' | bf='+s.backdropFilter+' | bg='+s.backgroundColor+' | bd='+s.borderTopWidth+' '+s.borderTopColor+' / '+s.borderRightColor+' | sh='+s.boxShadow.slice(0,80)+' | an='+s.animationName+' | tr='+s.transitionProperty.slice(0,60)+' '+s.transitionDuration.slice(0,30)+' | cv='+s.contentVisibility+' | ov='+s.overflow+' | ol='+s.outlineStyle+' | will='+s.willChange+' | iso='+s.isolation+' | contain='+s.contain); } return out.join('\\n');`));
    const shot = await c.send('Page.captureScreenshot', { format: 'png' });
    require('fs').writeFileSync('C:/Users/antho/AppData/Local/Temp/claude/s/825871471450/scratchpad/acct.png', Buffer.from(shot.data, 'base64'));
  } catch (e) { console.log(e.stack); }
  try { await c.send('Page.navigate', { url: 'about:blank' }); } finally { c.ws.close(); }
  process.exit(0);
})();
