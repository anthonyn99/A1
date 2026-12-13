// TradeHub's title screen (A1-Priv TradeHub/ui/intro.js, Tony 2026-12-04):
//   1. a launch and a refresh never show it, and nothing of it is built
//   2. the wordmark opens it; a click goes back to the tab that was open
//   3. Enter/Escape leave it too; it opens again from the phone bar
//   4. a closed title screen costs nothing: display:none, no running animation
//   5. the cursor never changes the words' colours (never white, Tony 2026-12-05): a soft glow only, never the screen
//   6. the 2026-12-05 backdrop: one canvas that draws (the wave), the caption and the call in the Horizon style, no frames while closed
//
// Run: node tests/live/tradehub-intro.live.js
'use strict';
const { connect, evalJs, sleep, SHOTS } = require('./cdp.js');
const { firebaseMock } = require('./fake-firebase.js');

const ORIGIN = 'https://anthonyn99.github.io';
const URL = ORIGIN + '/A1/tradehub.html';
let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); }
};
const worker = {
  patterns: ['https://trade-dashboard.av1-2.workers.dev/*', 'https://tradeboard-api.av1.workers.dev/*', 'https://newshub-api.av1.workers.dev/*'],
  handle(req) { return req.method === 'OPTIONS' ? { status: 204, text: '' } : { json: { ok: true } }; },
};

(async () => {
  const c = await connect({ mock: firebaseMock(worker) });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  c.ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  });
  const js = (e) => evalJs(c, e);
  const until = async (expr, ms) => { for (let i = 0; i < (ms || 10000) / 200; i++) { if (await js(`return !!(${expr});`)) return true; await sleep(200); } return false; };
  const shot = async (name) => { const r = await c.send('Page.captureScreenshot', { format: 'png' }); require('fs').writeFileSync(require('path').join(SHOTS, name + '.png'), Buffer.from(r.result.data, 'base64')); };
  const TAB = (id) => `[...document.querySelectorAll('.tb-navtab[data-navid="${id}"]')].find(b=>b.offsetParent)`;
  const mark = `[...document.querySelectorAll('.tb-intro-btn')].find(b=>b.offsetParent)`;
  const shown = `(function(){ var o=document.getElementById('tb-intro'); return !!(o && !o.hidden && getComputedStyle(o).display!=='none'); })()`;
  const activeTab = `(document.querySelector('.tb-navtab.active')||{}).dataset?.navid`;

  await c.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await c.send('Storage.clearDataForOrigin', { origin: ORIGIN, storageTypes: 'all' });
  await c.send('Page.navigate', { url: ORIGIN + '/A1/Shared/tni.js' }); await sleep(400);
  await js(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem('a1_sweep_day:tradehub', new Date().toISOString().slice(0,10)); 1`);
  await c.send('Page.navigate', { url: URL });
  if (!(await until("document.querySelector('.tb-navtab')", 15000))) throw new Error('TradeHub did not render');
  await sleep(1500);

  console.log('\nA launch');
  ok('the title screen is loaded but not shown', await js(`return !!window.tbIntro && !window.tbIntro.isOpen();`));
  ok('nothing of it is built until it is opened', await js(`return !document.getElementById('tb-intro') && !document.getElementById('tb-intro-styles');`));

  console.log('\nThe wordmark opens it; a click returns to the open tab');
  await js(`var t=${TAB('journal')}; t&&t.click(); 1`);
  await sleep(500);
  const before = await js(`return ${activeTab};`);
  await js(`${mark}.click(); 1`);
  ok('the wordmark opens the title screen', await until(shown, 2000));
  await sleep(2200);
  await shot('tradehub-intro');
  ok('it covers the app', await js(`var r=document.getElementById('tb-intro').getBoundingClientRect(); return r.width===innerWidth && r.height===innerHeight;`));
  // Horizon (2026-12-13): the new look's caption in capitals (Geist, no period); the call in Geist Mono between two hairlines.
  ok('the caption reads in capitals, in Geist, with no period', await js(`var s=document.querySelector('#tb-intro .tbi-sub'), c=getComputedStyle(s); return s.innerText === 'YOUR TRADING, CENTRALIZED' && /^Geist/.test(c.fontFamily) && getComputedStyle(s, '::after').content === 'none';`),
    await js(`var s=document.querySelector('#tb-intro .tbi-sub'); return s.innerText + ' | ' + getComputedStyle(s).fontFamily + ' | ' + getComputedStyle(s, '::after').content;`));
  ok('the call to continue is in Geist Mono between two hairlines', await js(`var c=document.querySelector('#tb-intro .tbi-cta'), cs=getComputedStyle(c); return /Geist Mono/.test(cs.fontFamily) && /CONTINUE/.test(c.innerText) && getComputedStyle(c, '::before').width === '48px' && getComputedStyle(c, '::after').width === '48px';`));
  ok('the backdrop is one canvas, animating while open', await js(`return document.querySelectorAll('#tb-intro canvas').length===1 && window.tbIntro._animating();`));
  ok('the canvas has drawn the wave (lit pixels in the lower band)', await js(`var cv=document.querySelector('#tb-intro canvas'), x=cv.getContext('2d'), d=x.getImageData(0, Math.round(cv.height*.58), cv.width, Math.round(cv.height*.34)).data, lit=0; for (var i=0;i<d.length;i+=4*7) if (d[i]+d[i+1]+d[i+2] > 200) lit++; return lit > 40;`));
  const before0 = await js(`return getComputedStyle(document.querySelector('#tb-intro .tbi-word')).backgroundImage;`);
  const sub0 = await js(`return getComputedStyle(document.querySelector('#tb-intro .tbi-sub')).color;`);
  ok('TradeHub stays mounted underneath', await js(`return !!document.querySelector('.tb-navtab');`));
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 300, y: 200 });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 320, y: 210 });
  await sleep(400);
  ok('the cursor never changes the words colours: a soft glow only',
    await js(`var f=document.querySelector('#tb-intro .tbi-front'), w=getComputedStyle(f.querySelector('.tbi-word')); return f.matches(':hover') && w.backgroundImage===${JSON.stringify(before0)} && /drop-shadow/.test(w.filter) && getComputedStyle(f.querySelector('.tbi-sub')).color===${JSON.stringify(sub0)};`),
    await js(`var w=getComputedStyle(document.querySelector('#tb-intro .tbi-word')); return w.backgroundImage+' | '+w.filter;`));
  ok('...by colour alone: no brightness filter on the words or the screen', await js(`var o=document.getElementById('tb-intro'); return !o.style.filter && !o.querySelector('.tbi-front').style.filter && !o.querySelector('.tbi-bg').style.filter;`));
  await shot('tradehub-intro-hover');
  // Tony 2026-12-13: the line and the call to continue never light up under the cursor (hoverfx stopped at them).
  for (const q of ['.tbi-sub', '.tbi-cta']) {
    const pt = JSON.parse(await js(`var r=document.querySelector('#tb-intro ${q}').getBoundingClientRect(); return JSON.stringify({x:r.left+r.width/2,y:r.top+r.height/2});`));
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x - 3, y: pt.y });
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
    await sleep(300);
    ok('the cursor over ' + q + ' lights nothing up', await js(`var e=document.querySelector('#tb-intro ${q}'); return !e.classList.contains('hoverfx') && !e.style.filter && !document.querySelector('#tb-intro .hoverfx');`),
      await js(`var h=document.querySelector('#tb-intro .hoverfx'); return h ? h.className : 'none';`));
  }
  await js(`document.getElementById('tb-intro').click(); 1`);
  ok('a click leaves it', await until(`!(${shown})`, 1500));
  ok('back on the same tab (' + before + ')', (await js(`return ${activeTab};`)) === before);

  console.log('\nKeys, and a refresh');
  await js(`${mark}.click(); 1`); await until(shown, 1500);
  await js(`document.getElementById('tb-intro').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); 1`);
  ok('Escape leaves it', await until(`!(${shown})`, 1500));
  await js(`${mark}.click(); 1`); await until(shown, 1500);
  await js(`document.getElementById('tb-intro').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); 1`);
  ok('Enter leaves it', await until(`!(${shown})`, 1500));
  ok('closed, it is display:none (no animation runs)', await js(`var o=document.getElementById('tb-intro'); return o.hidden && getComputedStyle(o).display==='none' && document.getAnimations().every(a=>!o.contains(a.effect&&a.effect.target));`));
  ok('closed, the canvas schedules no frames', await js(`return !window.tbIntro._animating();`));
  await c.send('Page.reload'); await until("document.querySelector('.tb-navtab')", 15000); await sleep(1200);
  ok('a refresh does not show it', !(await js(`return ${shown};`)));

  console.log('\nThe phone bar');
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(800);
  await js(`${mark}.click(); 1`);
  ok('the phone bar\'s wordmark opens it', await until(shown, 2000));
  await sleep(2200); await shot('tradehub-intro-phone');
  await js(`document.getElementById('tb-intro').click(); 1`);
  ok('a tap leaves it', await until(`!(${shown})`, 1500));

  ok('no page errors', errs.length === 0, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  c.close && c.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
