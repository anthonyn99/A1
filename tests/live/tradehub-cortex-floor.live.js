// TradeHub Neo Cortex ▸ Desk, the 2D floor (L12D, A1-Priv TradeHub/ui/office/floor.js, new look only). Since Batch 10 ND
// the Desk is a three.js office (tests/live/tradehub-cortex-office.live.js); this floor is what it falls back to without
// WebGL, so this test turns WebGL off in the page. One platform and name plate per desk and shared agent, a click opens
// that desk's details, frames stop when the floor is off screen, and leaving the sub-tab leaves no canvas, plate or frame
// behind (rulebook 22). The classic look keeps the cards only.
//
// Run: node tests/live/tradehub-cortex-floor.live.js   (own CDP_PORT; SHOTS_DIR=<dir> keeps a picture)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
const { BOT, fakeBot } = require('./cortex-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); }
};

(async () => {
  const api = quantApi(), bot = fakeBot();
  const base = api.mock.handle.bind(api.mock);
  const mock = { ...api.mock, patterns: [...api.mock.patterns, BOT + '/*'], handle: (req) => (req.url.startsWith(BOT) ? bot.handle(req) : base(req)) };
  const c = await connect({ mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  // No WebGL here: the Desk falls back to the 2D floor (what a browser without WebGL gets).
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: "(function(){ var g=HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext=function(k){ return /webgl/i.test(k) ? null : g.apply(this, arguments); }; })();" });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot, tab, shot } = driver(c);
  const sub = (name) => js(`var b=[...document.querySelectorAll('[data-ncx-sub]')].find(function(x){return x.textContent.trim()===${JSON.stringify(name)};}); b.click(); return 1;`);
  // Counts the floor's own requestAnimationFrame calls from now on (the page's smooth scroll and background have their own).
  const countFrames = () => js(`if(!window.__rafN){ window.__rafN=0; var o=window.requestAnimationFrame; window.requestAnimationFrame=function(f){ if(/office\/floor/.test(new Error().stack||'')) window.__rafN++; return o.call(window,f); }; } window.__rafN=0; return 1;`);
  try {
    console.log('\n1. The floor (new look, 1440)');
    await size(1440, 900);
    await boot({ quant: true });
    await tab('cortex');
    await until(`document.querySelector('[data-ncx-sub]')`, 15000);
    await sub('Desk');
    ok('the Desk shows the floor above its rows', await until(`document.querySelector('[data-ncx-floor] canvas') && document.querySelector('[data-ncx-desk-row]')`, 10000)
      && await js(`var f=document.querySelector('[data-ncx-floor]'), r=document.querySelector('[data-ncx-desk-row]'); return !!(f.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING);`));
    const counts = await js(`return { plates: document.querySelectorAll('[data-ncx-floor-node]').length, rows: document.querySelectorAll('[data-ncx-desk-row]').length, shared: document.querySelectorAll('[data-ncx-group="shared"] [data-ncx-agent]:not(.is-missing)').length, office: !!document.querySelector('[data-ncx-office]') };`);
    ok('one name plate per desk and per shared agent, and no 3D office without WebGL', counts.plates === counts.rows + counts.shared && counts.plates > 0 && !counts.office, JSON.stringify(counts));
    ok('the canvas is drawn at a capped pixel ratio, the size of its card', await js(`var cv=document.querySelector('[data-ncx-floor] canvas'), r=cv.getBoundingClientRect(); return cv.width>0 && cv.width <= Math.ceil(r.width*1.75)+1 && r.height>=300;`));
    ok('something is drawn (a pixel near the centre is not empty)', await until(`(function(){ var cv=document.querySelector('[data-ncx-floor] canvas'); var d=cv.getContext('2d').getImageData(cv.width>>1, (cv.height*0.45)|0, 40, 40).data; var n=0; for (var i=3;i<d.length;i+=4) if (d[i]>0) n++; return n>50; })()`, 4000));
    ok('each plate sits over the floor, inside its card', await js(`var f=document.querySelector('[data-ncx-floor]').getBoundingClientRect(); return [...document.querySelectorAll('[data-ncx-floor-node]')].every(function(p){ var r=p.getBoundingClientRect(); return r.left>=f.left-40 && r.right<=f.right+40 && r.top>=f.top-10 && r.bottom<=f.bottom; });`));
    await shot('floor');
    console.log('\n2. Picking a desk');
    await js(`document.querySelector('[data-ncx-floor-node^="desk-"]').click(); return 1;`);
    ok('a click on a plate opens that desk\'s details', await until(`document.querySelector('[data-ncx-floor-detail^="desk-"]')`, 3000));
    ok('the plate is marked as chosen', await until(`document.querySelector('[data-ncx-floor-node^="desk-"]').classList.contains('is-on')`, 2000));
    await js(`var x=[...document.querySelectorAll('button')].find(function(b){return /close/i.test(b.getAttribute('aria-label')||'') && b.offsetParent;}); if(x) x.click(); else document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); return 1;`);
    await sleep(400);

    console.log('\n3. Frames only while on screen and visible');
    await countFrames(); await sleep(600);
    ok('on screen: the brain turns (frames run)', (await js(`return window.__rafN;`)) > 5);
    await js(`document.querySelector('[data-ncx-desk-row]:last-of-type').scrollIntoView({block:'end'}); window.scrollTo(0, document.body.scrollHeight); document.querySelectorAll('.tbq-pane,.tb-main,.tb-shell main').forEach(function(e){ e.scrollTop=e.scrollHeight; }); return 1;`);
    await sleep(500); await countFrames(); await sleep(700);
    const off = await js(`var r=document.querySelector('[data-ncx-floor]').getBoundingClientRect(); return { n: window.__rafN, out: r.bottom < 0 || r.top > innerHeight };`);
    ok('scrolled out of sight: the frames stop', !off.out || off.n <= 2, JSON.stringify(off));
    await js(`document.querySelectorAll('.tbq-pane,.tb-main,.tb-shell main').forEach(function(e){ e.scrollTop=0; }); window.scrollTo(0,0); return 1;`);
    await sleep(300);

    console.log('\n4. Leaving leaves nothing behind');
    const cv0 = await js(`return document.querySelectorAll('canvas').length;`);
    for (let i = 0; i < 6; i++) { await sub('Board'); await sleep(250); await sub('Desk'); await until(`document.querySelector('[data-ncx-floor] canvas')`, 5000); }
    await sub('Board'); await sleep(300);
    ok('on another sub-tab: no floor, no plates', await js(`return !document.querySelector('[data-ncx-floor],[data-ncx-floor-node]');`));
    ok('six visits leave no canvas behind', (await js(`return document.querySelectorAll('canvas').length;`)) <= cv0 - 1, cv0);
    await countFrames(); await sleep(600);
    const n0 = await js(`return window.__rafN;`);
    ok('no frames left running for the floor (only the page\'s own)', n0 < 50, n0);

    console.log('\n5. Reduced motion: one still frame');
    await c.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await sub('Desk'); await until(`document.querySelector('[data-ncx-floor] canvas')`, 5000); await sleep(800);
    await countFrames(); await sleep(700);
    ok('the floor holds still', (await js(`return window.__rafN;`)) <= 2);
    await c.send('Emulation.setEmulatedMedia', { features: [] });

    console.log('\n6. The classic look keeps the cards only');
    await boot({ quant: true, ls: { tb_look: 'classic' } });
    await tab('cortex'); await until(`document.querySelector('[data-ncx-sub]')`, 15000);
    await sub('Desk'); await until(`document.querySelector('[data-ncx-desk-row]')`, 10000);
    ok('no floor in the classic look', await js(`return !document.querySelector('[data-ncx-floor]');`));

    ok('no page errors', errs.length === 0, errs.join(' | '));
  } catch (e) { ok('the run finished', false, e.stack); }
  console.log(`\n${pass} passed, ${fail} failed`);
  try { c.ws.close(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})();
