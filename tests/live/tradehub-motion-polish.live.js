// TradeHub motion polish (Tony 2026-12-21), checked in the real page:
//  1. A popup whose stylesheet arrives late never shows its controls in the browser's own white: the first Alerts of a
//     visit (A1-Priv TradeHub/ui/dom.js snapIn) shows its finished look at once, with its opening move.
//  2. Every switch slides: the knob's quick ease-out on both switch kinds, and a switch its screen redraws at once
//     carries the slide on (tradehub.html tbSwitchFlip).
//  (The press bounce's timing is checked in tradehub-popup-motion.live.js.)
//
// Run: CDP_PORT=93xx node tests/live/tradehub-motion-polish.live.js
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 300) : '')); } };

(async () => {
  const api = quantApi(), c = await connect({ mock: api.mock });
  try {
    await c.send('Network.enable'); await c.send('Page.enable'); await c.send('Runtime.enable');
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
    const { js, until, size, boot, tab } = driver(c);
    await size(1280, 900);
    await boot({ quant: true, ls: { tradehub_layout: '{}' } });
    await tab('trading'); await sleep(1500);

    console.log('\n1. The first Alerts of a visit, its stylesheet 700 ms late');
    // The sheet goes into the page at once (so the popup knows to wait for it) but starts loading 700 ms later.
    await js(`var ap=document.head.append.bind(document.head); document.head.append=function(n){ if(n&&n.tagName==='LINK'&&n.id==='tbq-center-css'){ var hr=n.getAttribute('href'); n.removeAttribute('href'); var r=ap(n); setTimeout(function(){ n.setAttribute('href',hr); },700); return r; } return ap(n); }; return 1;`);
    await js(`window.__white=[]; window.__first=null; window.__n=0; (function f(){ var s=document.querySelector('.tal-scrim');
      if(s && getComputedStyle(s).visibility!=='hidden'){
        window.__n++;
        if(window.__first==null){ var bx=s.querySelector('.tal-box'); window.__first=[+getComputedStyle(s).opacity, bx?+getComputedStyle(bx).opacity:1]; }
        s.querySelectorAll('button').forEach(function(b){ var m=getComputedStyle(b).backgroundColor.match(/[\\d.]+/g)||[]; var a=m.length>3?+m[3]:1;
          if(b.getClientRects().length && +m[0]>200 && +m[1]>200 && +m[2]>200 && a>0.3) window.__white.push((b.textContent||b.getAttribute('aria-label')||'').trim().slice(0,20)+' '+m.join(',')); });
      }
      if(window.__n<40) requestAnimationFrame(f); })(); return 1;`);
    await js(`document.querySelector('[data-tal-bell]').click(); return 1;`);
    const shown = await until(`window.__n>=30`, 6000);
    ok('the popup shows once its sheet is in', shown);
    const white = JSON.parse(await js(`return JSON.stringify(window.__white.slice(0,6));`));
    ok('no frame shows a control in the browser\'s white', !white.length, JSON.stringify(white));
    const first = JSON.parse(await js(`return JSON.stringify(window.__first);`));
    ok('its opening move plays as it shows (not finished unseen)', !!first && (first[0] < 0.95 || first[1] < 0.95), JSON.stringify(first));
    ok('nothing left paused or snapped on it', await js(`var s=document.querySelector('.tal-scrim'); return !!s && !s.matches('.tb-ovl-paused,.tb-snap') && !s.querySelector('.tb-snap');`));
    for (let i = 0; i < 3; i++) await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); return 1;`);
    await until(`!document.querySelector('.tal-scrim')`, 2000);

    console.log('\n2. Every switch slides');
    // A pill switch (input.tb-sw) and an order-ticket switch (.ot-switch), each placed in TradeHub's root.
    await js(`var root=document.getElementById('tradeboard-root'), box=document.createElement('div'); box.id='mp-box'; box.style.cssText='position:fixed;left:40%;top:40%;z-index:99999;display:flex;gap:20px;padding:20px;background:#222';
      box.innerHTML='<label class="tal-check"><input type="checkbox" class="tb-sw" role="switch" data-native data-mp-a></label><label class="ot-switch"><input type="checkbox" role="switch" data-mp-o><i></i><span>Stop</span></label><div id="mp-redraw"></div>';
      root.append(box);
      // A screen that redraws at once: its switch's change handler puts a new switch, in the new state, in its place.
      var host=document.getElementById('mp-redraw'); function draw(on){ host.innerHTML='<input type="checkbox" class="tb-sw" role="switch" data-native data-mp-r'+(on?' checked':'')+'>'; host.firstChild.addEventListener('change',function(e){ draw(e.target.checked); }); } draw(false);
      return 1;`);
    const tr = JSON.parse(await js(`var a=document.querySelector('[data-mp-a]'), o=document.querySelector('[data-mp-o]').nextElementSibling;
      var ka=getComputedStyle(a,'::after'), ko=getComputedStyle(o,'::after');
      return JSON.stringify([ka.transitionProperty, ka.transitionDuration, ka.transitionTimingFunction, ko.transitionProperty, ko.transitionDuration, ko.transitionTimingFunction]);`));
    ok('a pill switch\'s knob slides with a quick ease-out (transform, 220 ms)', /transform/.test(tr[0]) && /0\.22s/.test(tr[1]) && /cubic-bezier/.test(tr[2]), JSON.stringify(tr.slice(0, 3)));
    ok('an order-ticket switch\'s knob slides the same way', /transform/.test(tr[3]) && /0\.22s/.test(tr[4]) && /cubic-bezier/.test(tr[5]), JSON.stringify(tr.slice(3)));
    const at = async (sel) => JSON.parse(await js(`var r=document.querySelector('${sel}').getBoundingClientRect(); return JSON.stringify([r.left+r.width/2, r.top+r.height/2]);`));
    const click = async (p) => { await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p[0], y: p[1], button: 'left', clickCount: 1 }); await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p[0], y: p[1], button: 'left', clickCount: 1 }); };
    await click(await at('[data-mp-a]'));
    const mid = JSON.parse(await js(`var a=document.querySelector('[data-mp-a]'); return JSON.stringify([a.checked, a.getAnimations({subtree:true}).filter(function(x){return x.transitionProperty==='transform';}).length]);`));
    ok('flipping a pill switch slides its knob', mid[0] === true && mid[1] >= 1, JSON.stringify(mid));
    await click(await at('[data-mp-o]'));
    const midO = JSON.parse(await js(`var i=document.querySelector('[data-mp-o]'), k=i.nextElementSibling; return JSON.stringify([i.checked, k.getAnimations({subtree:true}).filter(function(x){return x.transitionProperty==='transform';}).length]);`));
    ok('flipping an order-ticket switch slides its knob', midO[0] === true && midO[1] >= 1, JSON.stringify(midO));
    await click(await at('[data-mp-r]'));
    const red = JSON.parse(await js(`var n=document.querySelector('[data-mp-r]'); var all=n.getAnimations({subtree:true}), an=all.filter(function(x){return x.effect&&x.effect.pseudoElement==='::after';}); var k=an[0]&&an[0].effect.getKeyframes(); return JSON.stringify([n.checked, an.length, k&&k[0].transform, k&&k[1].transform, all.map(function(x){return x.constructor.name+':'+(x.effect&&x.effect.pseudoElement)+':'+(x.transitionProperty||'')+':'+x.effect.getComputedTiming().duration;})]);`));
    ok('a switch its screen redraws at once carries the slide on (from off to on)', red[0] === true && red[1] === 1 && red[2] !== red[3], JSON.stringify(red));
    await sleep(450);
    const left = await js(`return JSON.stringify(document.querySelector('[data-mp-r]').getAnimations({subtree:true}).map(function(x){return x.constructor.name+':'+(x.transitionProperty||x.animationName||'')+':'+x.playState+':'+x.effect.getComputedTiming().duration;}));`); ok('the flip leaves nothing running', left === '[]', left);
    await js(`document.getElementById('mp-box').remove(); return 1;`);
  } catch (e) { fail++; console.log('  FAIL crashed: ' + (e && e.stack || e)); }
  console.log(`\n${pass} passed, ${fail} failed`);
  try { await c.send('Page.navigate', { url: 'about:blank' }); } finally { c.ws.close(); }
  process.exit(fail ? 1 : 0);
})();
