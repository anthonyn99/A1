// TradeHub's backdrop (A1-Priv TradeHub/ui/live-bg.js) in the real page: it draws behind the shell on a desktop and a
// phone, fades between its three scenes, pauses while hidden, and leaves one canvas.
// Run: CDP_PORT=93xx node tests/live/tradehub-backdrop.live.js   (SHOTS=<folder> also saves a picture of each scene)
'use strict';
const fs = require('fs');
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 300) : '')); } };

(async () => {
  const api = quantApi(), c = await connect({ mock: api.mock });
  try {
    await c.send('Network.enable'); await c.send('Page.enable'); await c.send('Runtime.enable');
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP + `;(() => { const P = WebGL2RenderingContext.prototype, o = P.drawArrays; window.__bg = 0;
      P.drawArrays = function (...a) { if (this.canvas.closest && this.canvas.closest('.tbx-live-bg')) window.__bg++; return o.apply(this, a); };
      // The test browser has no GPU, where the page keeps the still gradient: let it draw in software here.
      const H = HTMLCanvasElement.prototype, g = H.getContext; H.getContext = function (k, o) { return g.call(this, k, o && { ...o, failIfMajorPerformanceCaveat: false }); }; })();` });
    const { js, until, size, boot } = driver(c);
    for (const [name, w, h] of [['desktop', 1600, 900], ['phone', 390, 844]]) {
      console.log('\n' + name);
      await size(w, h);
      await boot({ quant: true, ls: { tradehub_layout: '{}' } });
      ok('the backdrop is up on one of its scenes', await until(`/^(horizon|aurora|current)$/.test((document.querySelector('.tbx-live-bg')||{dataset:{}}).dataset.scene||'')`, 15000));
      ok('its canvas shows and covers the shell', await js(`var v=document.querySelector('.tbx-live-bg>canvas'), r=v&&v.getBoundingClientRect(), s=document.querySelector('.tb-shell').getBoundingClientRect(); return !!v && getComputedStyle(v).visibility==='visible' && Math.abs(r.width-s.width)<2 && Math.abs(r.height-s.height)<2;`));
      await js(`window.__bg=0; return 1;`); await sleep(1000);
      ok('it moves', (await js(`return window.__bg;`)) > 3);
      await js(`Object.defineProperty(document,'hidden',{value:true,configurable:true}); document.dispatchEvent(new Event('visibilitychange')); return 1;`);
      await sleep(150); await js(`window.__bg=0; return 1;`); await sleep(700);
      ok('it stops while the page is hidden', (await js(`return window.__bg;`)) === 0);
      await js(`delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); return 1;`);
      // The same module with short waits, in the page's own place: every scene comes round.
      await js(`var old=document.querySelector('.tbx-live-bg'), sh=document.querySelector('.tb-shell'); old.style.display='none'; window.__seen={}; window.tbLiveBg().then(function(m){ window.__b=m.attachLiveBg(sh,sh,{waitMs:function(){return 500;},fadeMs:700}); window.__iv=setInterval(function(){ var d=window.__b.el.dataset; window.__seen[d.scene]=1; if(d.next) window.__fade=1; },50); }); return 1;`);
      ok('it fades through all three scenes', await until(`Object.keys(window.__seen).length===3 && window.__fade`, 25000), await js(`return JSON.stringify(window.__seen);`));
      await js(`clearInterval(window.__iv); window.__b.destroy(); return 1;`);
      if (process.env.SHOTS) for (const [i, id] of ['horizon', 'aurora', 'current'].entries()) {
        await js(`var sh=document.querySelector('.tb-shell'), n=0; window.tbLiveBg().then(function(m){ window.__b=m.attachLiveBg(sh,sh,{rnd:function(){ return n++?Math.random():${(i + 0.5) / 3}; }}); }); return 1;`);
        await sleep(900);
        fs.writeFileSync(`${process.env.SHOTS}/real-${name}-${id}.jpg`, Buffer.from(((r) => (r.result || r).data)(await c.send('Page.captureScreenshot', { format: 'jpeg', quality: 88 })), 'base64'));
        await js(`window.__b.destroy(); return 1;`);
      }
      ok('taken down, it leaves only the page\'s own canvas', (await js(`document.querySelector('.tbx-live-bg').style.display=''; return document.querySelectorAll('.tbx-live-bg').length;`)) === 1);
    }
  } catch (e) { fail++; console.log('  FAIL ' + (e && e.stack || e)); }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
