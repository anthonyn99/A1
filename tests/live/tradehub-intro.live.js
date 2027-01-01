// TradeHub's title screen (A1-Priv TradeHub/ui/intro.js, Tony 2026-12-04):
//   1. a launch and a refresh never show it, and nothing of it is built
//   2. the wordmark opens it; a click goes back to the tab that was open
//   3. Enter/Escape leave it too; it opens again from the phone bar
//   4. a closed title screen costs nothing: display:none, no running animation
//   5. the cursor never changes the words' colours (never white, Tony 2026-12-05): a soft glow only, never the screen
//   6. the 2026-12-05 backdrop: one canvas that draws (the wave), the caption and the call in the Horizon style, no frames while closed
//   7. the logo (2026-12-18) opens its meaning on the same backdrop; each part lights with its words; the back button,
//      Escape and the title's own click do what they say; closed, nothing of it runs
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
  // Horizon (2026-12-13): the caption in capitals (Geist, no period); the call in Geist Mono between two hairlines.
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


  /* ── the logo's meaning ── */
  const meaning = async (label, w, h, mobile, dpr) => {
    console.log('\nThe meaning: ' + label);
    await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dpr || 1, mobile: !!mobile });
    await sleep(500);
    await js(`window.tbIntro.show(); 1`); await sleep(1700);
    await shot('meaning-' + label + '-title');
    const pt = JSON.parse(await js(`var r=document.querySelector('.tbi-mark').getBoundingClientRect(); return JSON.stringify({x:r.left+r.width/2,y:r.top+r.height/2,ratio:r.width/r.height,top:r.top});`));
    ok('the logo is on screen at its own shape', pt.top >= 0 && Math.abs(pt.ratio - 379.5 / 573.5) < .01, JSON.stringify(pt));
    for (const type of ['mousePressed', 'mouseReleased']) await c.send('Input.dispatchMouseEvent', { type, x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    await sleep(320); await shot('meaning-' + label + '-flight');
    await sleep(1100);
    ok('a click on the logo opens its meaning, over the same backdrop', await js(`return window.tbIntro.isOpen() && window.tbIntro.isMeaning() && window.tbIntro._animating() && document.querySelectorAll('#tb-intro canvas').length===1;`));
    const lit = `[...document.querySelectorAll('.tbm-stage .lit')].map(e=>e.dataset.k).sort().join()`;
    const want = { intro: 'all', bow: 'bow', arrow: 'head,shaft', string: 'string', flame: 'flame', feather: 'curves', head: 'head', colors: 'all', held: 'bow,head,shaft,string', close: 'curves,flame' };
    for (const id of Object.keys(want)) {
      // Each closing step lasts 1.1 s and a screenshot can outlast it, so the page itself notes what was lit.
      if (id === 'close') await js(`window.__lit=[]; window.__litT=setInterval(function(){ var v=(function(){ return ${lit}; })(); if(window.__lit.indexOf(v)<0) window.__lit.push(v); }, 50); 1`);
      await js(`var s=document.querySelector('.tbm-scroll'), c=document.querySelector('.tbm-ch[data-id="${id}"]'), t=document.documentElement.matches('[data-dev="desktop"],[data-orient="landscape"]')?0:parseFloat(getComputedStyle(c.parentNode).paddingTop); s.scrollTop = c.offsetTop - t - (s.clientHeight - t - c.offsetHeight)/2; 1`);
      await sleep(id === 'close' ? 250 : 750);
      const got = await js(`return ${lit};`);
      ok(id + ' lights ' + want[id], got === want[id] && await js(`return document.querySelector('.tbm-ch.now').dataset.id==='${id}';`), got);
      ok('  its words fit on screen, clear of the logo and the button', await js(`var c=document.querySelector('.tbm-ch[data-id="${id}"]'), a=c.firstElementChild.getBoundingClientRect(), z=c.lastElementChild.getBoundingClientRect(), p=document.querySelector('.tbm-stage').getBoundingClientRect(); return z.bottom<=innerHeight-8 && a.top>=0 && a.right<=innerWidth && (a.left>=p.right-1 || a.top>=p.bottom-1);`),
        await js(`var c=document.querySelector('.tbm-ch[data-id="${id}"]'), a=c.firstElementChild.getBoundingClientRect(), z=c.lastElementChild.getBoundingClientRect(), p=document.querySelector('.tbm-stage').getBoundingClientRect(); return [a.left,a.top,z.bottom,innerHeight,p.right,p.bottom].map(Math.round).join();`));
      if (id === 'close') {
        await shot('meaning-' + label + '-close-flame');
        ok('then the bow and its string', await until(`window.__lit.indexOf('bow,curves,flame,string')>=0`, 4000), await js(`return JSON.stringify(window.__lit);`));
        await js(`clearInterval(window.__litT); 1`);
        await sleep(600); await shot('meaning-' + label + '-close-bow');
        await sleep(2400);
      }
      await shot('meaning-' + label + '-' + id);
      if (id === 'colors') {
        const edges = [];
        for (let i = 0; i < 3; i++) {
          const p = JSON.parse(await js(`var r=document.querySelectorAll('.tbm-color')[${i}].getBoundingClientRect(); return JSON.stringify({x:r.left+30,y:r.top+30});`));
          await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y }); await sleep(450);
          edges.push(await js(`var e=document.querySelectorAll('.tbm-color')[${i}]; return getComputedStyle(e).borderTopColor + (e.style.filter||'');`));
          if (i < 2) await shot('meaning-' + label + '-color' + i);
        }
        if (!mobile) ok('each card is outlined in its own color under the cursor', edges.join() === 'rgb(192, 174, 234),rgb(240, 179, 203),rgb(110, 110, 120)', edges.join());
        await js(`document.querySelectorAll('.tbm-color')[2].click(); 1`); await sleep(800);
        ok('a color card lights what it paints', (await js(`return ${lit};`)) === 'all,tile', await js(`return ${lit};`));
        await shot('meaning-' + label + '-charcoal');
      }
    }
    ok('with the arrow, every part is lit', (await js(`return ${lit};`)) === 'bow,curves,flame,head,shaft,string', await js(`return ${lit};`));
    await js(`var r=document.querySelector('.tbm-stage').getBoundingClientRect(), s=r.height/573.5; document.querySelector('.tbm-scroll').dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:r.left+(316-128)*s,clientY:r.top+(262-25.5)*s})); 1`);
    ok('a tap on the arrowhead goes to its words', await until(`document.querySelector('.tbm-ch.now').dataset.id==='head'`, 3000));
    ok('nothing scrolls sideways', await js(`var s=document.querySelector('.tbm-scroll'); return s.scrollWidth<=s.clientWidth;`));
    await js(`document.querySelector('.tbm-back').click(); 1`);
    ok('the back button returns to the title screen, not the app', await until(`window.tbIntro.isOpen() && !window.tbIntro.isMeaning() && document.querySelector('.tbm').hidden && !document.querySelector('.tbi-front').inert`, 2000));
    await sleep(500); await shot('meaning-' + label + '-back');
    await js(`window.tbIntro.meaning(); 1`); await sleep(200);
    await js(`document.querySelector('.tbm-scroll').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); 1`);
    ok('Escape goes back to the title too', await until(`window.tbIntro.isOpen() && document.querySelector('.tbm').hidden`, 2000));
    await js(`window.tbIntro.meaning(); window.tbIntro.hide(); 1`); await sleep(700);
    ok('leaving from the meaning closes it all: nothing runs', await js(`var o=document.getElementById('tb-intro'); return o.hidden && document.querySelector('.tbm').hidden && !window.tbIntro._animating() && document.getAnimations().every(a=>!o.contains(a.effect&&a.effect.target));`));
  };
  await meaning('desktop', 1440, 900);
  await meaning('wide', 2560, 1300);
  await meaning('tablet', 820, 1180, true);
  await meaning('phone', 390, 844, true, 2);
  await meaning('small', 360, 640, true, 2);
  await meaning('landscape', 844, 390, true, 2);

  console.log('\nThe logo in the sidebar');
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
  await sleep(600);
  ok('the wordmark wears the drawn logo', await until(`[...document.querySelectorAll('.tb-intro-btn .a1-app-ic img')].some(i=>i.offsetParent && i.complete && i.naturalWidth>0)`, 3000));
  await shot('tradehub-logo-sidebar');

  ok('no page errors', errs.length === 0, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  c.close && c.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
