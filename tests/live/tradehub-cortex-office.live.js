// TradeHub Helios ▸ Desk, the office (Batch 10 ND, A1-Priv TradeHub/ui/office/, three.js in
// TradeHub/ui/office/three.js). Seven rooms round the brain, a hovering card per room, a click on a card glides in
// and opens the room's cards (left and right on a desktop, under the office on a phone), All rooms and Escape glide
// back; one card per agent (the desks as Scout → Trader pairs, the shared teams), the idea card with A1's grip, every
// process folded; Iris reads the office and zooms it (iris/reg/cortex.js desk, deskRoom, deskHome). Frames run only on
// screen, none with reduced motion, and leaving leaves no canvas, WebGL context or frame behind (rulebook 22).
//
// Run: node tests/live/tradehub-cortex-office.live.js   (own CDP_PORT; SHOTS_DIR=<dir> keeps pictures)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
const { BOT, fakeBot } = require('./cortex-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};

(async () => {
  const api = quantApi(), bot = fakeBot();
  const base = api.mock.handle.bind(api.mock);
  const mock = { ...api.mock, patterns: [...api.mock.patterns, BOT + '/*'], handle: (req) => (req.url.startsWith(BOT) ? bot.handle(req) : base(req)) };
  const c = await connect({ mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  // Counts WebGL contexts made and lost, so a closed Desk is proven to give its context back.
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: "(function(){ window.__gl={made:0,lost:0}; var g=HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext=function(k){ var x=g.apply(this, arguments); if(x && /webgl/i.test(k) && !this.__glc){ this.__glc=1; window.__gl.made++; var e=x.getExtension('WEBGL_lose_context'); this.addEventListener('webglcontextlost', function(){ window.__gl.lost++; }); } return x; }; })();" });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until: untilIn, size, boot, tab, shot } = driver(c);
  // The test browser draws the HQ without a graphics card, and a glide waits for a slow frame instead of jumping over it
  // (scene.js draw, 2026-12-13), so a 1 s glide can take many. Nothing here counts on a fixed wait for the camera: `settled`
  // waits until it has arrived (the room cards ride it, so a click aimed before that misses), `until` is patient.
  const until = (expr, ms) => untilIn(expr, (ms || 10000) * 5);
  const settled = async (extra = 150) => { await sleep(120); const there = await until(`!globalThis._tbOps.cortexDesk.target().gliding`, 8000); await sleep(extra); return there; };
  const sub = (name) => js(`var b=[...document.querySelectorAll('[data-ncx-sub]')].find(function(x){return x.textContent.trim()===${JSON.stringify(name)};}); b.click(); return 1;`);
  const countFrames = () => js(`if(!window.__rafN){ window.__rafN=0; var o=window.requestAnimationFrame; window.requestAnimationFrame=function(f){ window.__rafN++; return o.call(window,f); }; } window.__rafN=0; return 1;`);
  try {
    console.log('\n1. The office (new look, 1600)');
    await size(1600, 1000);
    await boot({ quant: true });
    await tab('cortex');
    await until(`document.querySelector('[data-ncx-sub]')`, 15000);
    await sub('Desk');
    ok('the Desk opens on the office: a WebGL canvas, three.js loaded', await until(`!!document.querySelector('[data-ncx-office] canvas') && globalThis._tbOps && globalThis._tbOps.cortexDesk && globalThis._tbOps.cortexDesk.three()`, 20000),
      await js(`return JSON.stringify({ office: !!document.querySelector('[data-ncx-office]'), floor: !!document.querySelector('[data-ncx-floor]'), gl: window.__gl });`));
    ok('a hovering card for each of the seven rooms and one for the brain', await until(`document.querySelectorAll('[data-ncx-office-room]').length === 8`, 8000),
      await js(`return [...document.querySelectorAll('[data-ncx-office-room]')].map(function(x){return x.getAttribute('data-ncx-office-room');}).join();`));
    ok('...each room card names its room and its agents, nothing more (Helios refine 4: numbers wait for a click)', await js(`var d=document.querySelector('[data-ncx-office-room="day"]'); return !!d && /Day desk/.test(d.textContent) && /Day Scout/.test(d.textContent) && /Day Trader/.test(d.textContent) && d.querySelectorAll('.nco-label-ag').length === 2 && !d.querySelector('.nco-stat') && !/3 of 4/.test(d.textContent);`));
    ok('the canvas fills its card at a capped pixel ratio', await js(`var cv=document.querySelector('[data-ncx-office] canvas'), r=cv.getBoundingClientRect(), k=document.querySelector('[data-ncx-office-card]').getBoundingClientRect(); return cv.width>0 && cv.width <= Math.ceil(r.width*1.75)+1 && Math.abs(r.width-k.width) < 3 && r.height >= 400;`));
    // Tony 2026-12-13: the first room click loaded the issues stylesheet, and while a tab's sheet loads TradeHub hides the
    // whole tab (dom.js useCss), so the Helios tab blanked for a moment. The Desk loads it when it opens.
    ok('the room cards\' issues stylesheet is loaded with the Desk, before any room is opened', await js(`return !!document.getElementById('tbq-cortex-issues-css');`));
    ok('the room cards sit inside the office', await js(`var k=document.querySelector('[data-ncx-office-card]').getBoundingClientRect(); return [...document.querySelectorAll('[data-ncx-office-room]:not(.is-off)')].every(function(p){ var r=p.getBoundingClientRect(); return r.left>=k.left-2 && r.right<=k.right+2 && r.top>=k.top-2 && r.bottom<=k.bottom+2; });`),
      await js(`var k=document.querySelector('[data-ncx-office-card]').getBoundingClientRect(); return [...document.querySelectorAll('[data-ncx-office-room]:not(.is-off)')].map(function(p){ var r=p.getBoundingClientRect(); return p.dataset.ncxOfficeRoom+':'+Math.round(r.left-k.left)+','+Math.round(r.top-k.top)+','+Math.round(k.right-r.right)+','+Math.round(k.bottom-r.bottom); }).join(' ');`));
    ok('the title chip counts the agents and rooms; zoom in, out and home are outlined buttons with names', await js(`var t=document.querySelector('.nco-top').textContent; var b=[...document.querySelectorAll('.nco-ctl button')]; return /Helios HQ/.test(t) && /7 rooms/.test(t) && b.length===3 && b.every(function(x){ return x.getAttribute('aria-label') && getComputedStyle(x).borderTopStyle==='solid'; });`));
    await sleep(1500); await shot('office-1600');

    console.log('\n2. Going into a room and back');
    await js(`window.__cssWait=0; window.__cssMo=new MutationObserver(function(){ if (document.documentElement.classList.contains('tb-css-wait')) window.__cssWait++; }); window.__cssMo.observe(document.documentElement,{attributes:true,attributeFilter:['class']}); document.querySelector('[data-ncx-office-room="scalp"]').click(); return 1;`);
    await sleep(600);
    ok('the first room click never hides the tab while a stylesheet loads (the blank flash, Tony 2026-12-13)', await js(`window.__cssMo.disconnect(); return window.__cssWait === 0;`), await js(`return window.__cssWait;`));
    ok('a click on the Scalp card glides in: All rooms appears, the room cards fade', await until(`!!document.querySelector('[data-ncx-office-back]') && globalThis._tbOps.cortexDesk.focused()==='scalp' && document.querySelector('[data-ncx-office-room="day"]').classList.contains('is-off')`, 4000));
    ok('...its cards slide in on the left (the room, its agents) and the right (its work, where it runs)', await until(`document.querySelector('.nco-side.is-l.is-on [data-ncx-office-panel="room"]') && document.querySelector('.nco-side.is-r.is-on [data-ncx-office-panel="work"]')`, 3000)
      && await js(`var l=document.querySelector('[data-ncx-office-panel="room"]'), r=document.querySelector('[data-ncx-office-panel="work"]'); return /Scalp desk/.test(l.textContent) && l.querySelectorAll('[data-ncx-agent]').length===2 && /Where it runs/.test(r.textContent) && r.querySelectorAll('[data-ncx-office-task]').length >= 1;`));
    ok('...a name tag over each of its avatars once the glide ends', await until(`document.querySelectorAll('[data-ncx-office-tag="scout-scalp"]:not(.is-off), [data-ncx-office-tag="trader-scalp"]:not(.is-off)').length === 2`, 4000));
    await sleep(800); await shot('office-scalp');
    await js(`document.querySelector('[data-ncx-office-task]').click(); return 1;`);
    ok('a task in the room opens its popup', await until(`!!document.querySelector('[data-ncx-taskfull]')`, 3000));
    await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); return 1;`); await sleep(400);
    await js(`document.querySelector('[data-ncx-office-back]').click(); return 1;`);
    ok('All rooms glides back: the cards return, the side cards go', await until(`globalThis._tbOps.cortexDesk.focused()===null && !document.querySelector('[data-ncx-office-room="day"]').classList.contains('is-off') && !document.querySelector('.nco-side.is-on')`, 4000));
    await js(`document.querySelector('[data-ncx-office-room="brain"]').click(); return 1;`);
    ok('the brain is clickable: its numbers on the left, every room on the right', await until(`document.querySelector('[data-ncx-office-panel="brain"]') && document.querySelectorAll('[data-ncx-office-goto]').length === 7`, 4000)
      && await js(`return /1,989/.test(document.querySelector('[data-ncx-office-panel="brain"]').textContent);`));
    // Batch 11 E9: the brain names every channel ideas come in by, grouped, each its own outlined card with its live count.
    ok('E9: the brain shows where ideas come from: Acquired, Generated, Refined, each channel an outlined card with its count and note', await js(`var s=document.querySelector('[data-ncx-office-panel="brain"] [data-ncx-channels]'); if (!s) return false;
      var g=[...s.querySelectorAll('[data-ncx-chan-group]')].map(function(x){ return x.dataset.ncxChanGroup; }).join(), rows=[...s.querySelectorAll('[data-ncx-chan]')];
      var web=s.querySelector('[data-ncx-chan="internet"]'), cs=web && getComputedStyle(web);
      return g === 'acquired,generated,refined' && rows.length === 11 && /Internet sources/.test(web.textContent) && /26 ideas waiting/.test(web.textContent) && web.querySelector('.nco-chan-n').textContent === '3'
        && cs.borderTopStyle === 'solid' && parseFloat(cs.borderTopWidth) >= 1 && /1,989/.test(s.querySelector('[data-ncx-chan="scouts"]').textContent) && rows.every(function(r){ return r.getBoundingClientRect().width > 0; });`),
      await js(`var s=document.querySelector('[data-ncx-office-panel="brain"]'); return s ? s.innerHTML.slice(0, 600) : 'no brain panel';`));
    await js(`document.querySelector('[data-ncx-office-goto="research"]').click(); return 1;`);
    ok('...a room there goes straight to it', await until(`globalThis._tbOps.cortexDesk.focused()==='research' && /Research lab/.test(document.querySelector('[data-ncx-office-panel="room"]').textContent)`, 4000));
    await js(`document.querySelector('[data-ncx-office]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); return 1;`);
    ok('Escape in the office zooms back out', await until(`globalThis._tbOps.cortexDesk.focused()===null`, 3000));

    console.log('\n2b. Real clicks, previous / next, re-centring (CR6)');
    // Real mouse events, not .click(): TradeHub's press bounce once replaced a card's position transform while it was held,
    // so the release landed on the canvas and nothing happened.
    const press = async (x, y) => { await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }); await sleep(120); await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 }); await sleep(90); await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 }); };
    const centre = async (sel) => JSON.parse(await js(`var b=document.querySelector('${sel}').getBoundingClientRect(); return JSON.stringify([b.x+b.width/2,b.y+b.height/2]);`));
    // The task popup from section 2 is still open: close it the way Tony would (Escape), so its click-outside does not eat the click.
    for (let i = 0; i < 4 && await js(`return !!document.querySelector('.a1-scrim');`); i++) { await js(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); return 1;`); await sleep(300); }
    await settled();
    const pre = await js(`return JSON.stringify({ f: globalThis._tbOps.cortexDesk.focused(), sides: [...document.querySelectorAll('.nco-side')].map(function(e){return e.className;}), back: !!document.querySelector('[data-ncx-office-back]') });`);
    let pt = await centre('[data-ncx-office-room="swing"]'); await press(pt[0], pt[1]);
    ok('a real mouse click on a room card goes into that room', await until(`globalThis._tbOps.cortexDesk.focused()==='swing'`, 3000),
      await js(`var c=document.querySelector('[data-ncx-office-room="swing"]'), e=document.elementFromPoint(${pt[0]}, ${pt[1]}); return JSON.stringify({ at: [${Math.round(pt[0])}, ${Math.round(pt[1])}], card: c && c.className, hit: e && (String(e.className) || e.tagName), focused: globalThis._tbOps.cortexDesk.focused(), scrim: !!document.querySelector('[data-ncx-scrim]') });`) + ' before: ' + pre);
    await settled();
    ok('...zoomed in, an arrow at each side of the view', await js(`return [...document.querySelectorAll('[data-ncx-office-step]')].every(function(b){ return getComputedStyle(b).pointerEvents==='auto' && b.getAttribute('aria-label'); });`));
    pt = await centre('[data-ncx-office-step="next"]'); await press(pt[0], pt[1]);
    ok('...next glides to the next room round the ring, its cards slide in', await until(`globalThis._tbOps.cortexDesk.focused()==='research'`, 3000) && await until(`/Research lab/.test((document.querySelector('[data-ncx-office-panel="room"]')||{}).textContent||'')`, 3000));
    await settled();
    pt = await centre('[data-ncx-office-step="prev"]'); await press(pt[0], pt[1]);
    ok('...previous goes back', await until(`globalThis._tbOps.cortexDesk.focused()==='swing'`, 3000));
    await settled();
    await js(`document.querySelector('[data-ncx-desk]').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true})); return 1;`);
    ok('...and the left arrow key too (ring order: Day before Swing)', await until(`globalThis._tbOps.cortexDesk.focused()==='day'`, 3000));
    await settled();
    await js(`globalThis._tbOps.cortexDesk.focus(null); return 1;`); await sleep(250);
    const cv = await centre('[data-ncx-office] canvas');
    await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cv[0], y: cv[1] + 150, button: 'left', buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 8; i++) { await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cv[0] + i * 15, y: cv[1] + 150, buttons: 1 }); await sleep(16); }
    await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cv[0] + 120, y: cv[1] + 150, button: 'left', buttons: 0, clickCount: 1 });
    await c.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: cv[0], y: cv[1], deltaX: 0, deltaY: 100 });
    await settled();
    const t = JSON.parse(await js(`return JSON.stringify(globalThis._tbOps.cortexDesk.target());`));
    ok('leaving a room, then dragging and zooming mid-glide: the office still turns round the HQ\'s centre', Math.abs(t.x) < 1e-6 && Math.abs(t.z) < 1e-6 && !t.gliding, JSON.stringify(t));
    ok('...and the arrows hide again at home', await js(`return [...document.querySelectorAll('[data-ncx-office-step]')].every(function(b){ return getComputedStyle(b).pointerEvents==='none'; });`));

    console.log('\n2c. Helios refine 4: free spin, every room lights on hover, no blank frame on a resize');
    await js(`globalThis._tbOps.cortexDesk.focus(null); return 1;`); await settled();
    // three sweeps across the canvas, each released on screen (a release off the page never arrives)
    for (let k = 0; k < 3; k++) {
      await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cv[0] - 300, y: cv[1] + 150, button: 'left', buttons: 1, clickCount: 1 });
      for (let i = 1; i <= 20; i++) { await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cv[0] - 300 + i * 30, y: cv[1] + 150, buttons: 1 }); await sleep(16); }
      await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cv[0] + 300, y: cv[1] + 150, button: 'left', buttons: 0, clickCount: 1 }); await sleep(60);
    }
    const spun = await js(`return globalThis._tbOps.cortexDesk.heading();`);
    ok('a long drag turns the HQ all the way round, past where it used to stop', Math.abs(spun.az - spun.home) > 2 * Math.PI * 0.9, JSON.stringify(spun));
    await js(`globalThis._tbOps.cortexDesk.focus(null); return 1;`); await settled();
    const lit = {};
    for (const id of ['day', 'swing', 'research', 'invest', 'risk', 'scalp', 'library']) {
      const p = await js(`var o=globalThis._tbOps.cortexDesk, k=o.centerOf('${id}'); return o.project(k.x, 0.4, k.z);`);
      await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
      await until(`(function(){ var o=globalThis._tbOps.cortexDesk, h=o.halos(), l=o.lifts(); return o.hovered()==='${id}' && Object.keys(h).every(function(k){ return k==='${id}' ? h[k]>0.97 && l[k]>1.7 : h[k]<0.03 && l[k]<0.8; }); })()`, 3000); await sleep(100);
      lit[id] = await js(`var o=globalThis._tbOps.cortexDesk; return { h: o.hovered(), l: o.lifts(), g: o.glows()['${id}'], halo: o.halos() };`);
    }
    ok('pointing at each of the seven rooms lights that room\'s trim and rails, not only the Risk room', Object.entries(lit).every(([id, x]) => x.h === id && x.l[id] > 1.55 && Object.entries(x.l).every(([k, v]) => k === id || v < 1.2)), JSON.stringify(lit));
    // Helios refine 6 (Tony: a softer glow, and the same on every room; far rooms used to glow less): the glow is a halo
    // drawn in the room, full on the room pointed at and on no other, and the trim stays under the bloom's 1.05.
    ok('...and every hovered room shows the same soft halo, near or far, and only that room', Object.entries(lit).every(([id, x]) => x.halo[id] > 0.9 && Object.entries(x.halo).every(([k, v]) => k === id || v < 0.05)), JSON.stringify(Object.fromEntries(Object.entries(lit).map(([k, x]) => [k, x.halo[k]]))));
    ok('...its trim brightens but stays under the bloom (no hard glow), the same brightness on every room', Object.values(lit).every((x) => x.g > 0.85 && x.g < 1.05) && Math.max(...Object.values(lit).map((x) => x.g)) - Math.min(...Object.values(lit).map((x) => x.g)) < 0.06, JSON.stringify(Object.fromEntries(Object.entries(lit).map(([k, x]) => [k, x.g]))));
    const lamps = await js(`return globalThis._tbOps.cortexDesk.lamps();`);
    ok('every room is lit by its own lamp: one warm light a room, at a lamp\'s height beside the wall, not overhead in the middle', Object.keys(lamps).length === 7 && Object.values(lamps).every((l) => l && l.y > 0.9 && l.y < 1.9 && l.off > 1.5), JSON.stringify(lamps));
    const clash = await js(`return globalThis._tbOps.cortexDesk.clashes();`);
    ok('no room\'s furniture clips: no piece overlaps another, pokes through a wall or stands in a doorway', Object.keys(clash).length === 7 && Object.values(clash).every((l) => !l.length), JSON.stringify(clash));
    const card = await centre('[data-ncx-office-room="invest"]');
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: card[0], y: card[1] });
    ok('...and pointing at a room\'s hovering card lights its room too', await until(`globalThis._tbOps.cortexDesk.hovered()==='invest' && globalThis._tbOps.cortexDesk.lifts().invest > 1.55`, 3000));
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 }); await sleep(300);
    // the sidebar animates the card's width: the frame holds (no resize, no redraw per step, never blank), the cards ride
    // it, and the HQ redraws once at the new size when the width settles
    const burst = await js(`return new Promise(function(res){ var card=document.querySelector('[data-ncx-office-card]'), o=globalThis._tbOps.cortexDesk, cv=card.querySelector('canvas'), w0=card.getBoundingClientRect().width, cw0=cv.width, f0=o.frames(), i=0;
      (function step(){ i++; card.style.width=(w0-i*12)+'px'; if (i<14) return setTimeout(step, 16);
        var during=o.frames()-f0, held=cv.width===cw0;
        var till=performance.now()+5000; (function look(){ var after=o.frames()-f0-during, cw1=cv.width; if ((cw1===cw0 || after<1) && performance.now()<till) return setTimeout(look, 50); card.style.width=''; res({ during: during, held: held, after: after, resized: cw1!==cw0 }); })(); })(); });`);
    ok('while the sidebar slides, the HQ holds its frame (no redraw per step, the canvas never cleared)', burst.during <= 1 && burst.held, JSON.stringify(burst));
    ok('...and redraws at the new size once the width settles', burst.after >= 1 && burst.resized, JSON.stringify(burst));
    await sleep(500);
    ok('a refresh with nothing new keeps every room card in place (they never fly in again)', await js(`var n=document.querySelector('[data-ncx-office-room="swing"]'); n.dataset.keep='1'; return Promise.resolve(globalThis._tbOps.cortexDesk.refresh()).then(function(){ return new Promise(function(r){ setTimeout(r, 600); }); }).then(function(){ var m=document.querySelector('[data-ncx-office-room="swing"]'); return m===n && !m.classList.contains('is-off'); });`));

    console.log('\n3. One card per agent, grouped; every process');
    ok('the desks are four Scout → Trader pairs, each Scout first, a line between', await js(`var p=[...document.querySelectorAll('[data-ncx-desk-row]')]; return p.length===4 && p.every(function(x){ var a=x.querySelectorAll('.nco-pair-b > [data-ncx-agent]'); return a.length===2 && /^scout-/.test(a[0].dataset.ncxAgent) && /^trader-/.test(a[1].dataset.ncxAgent) && !!x.querySelector('.nco-link'); });`));
    ok('the shared agents sit by team: the Research lab, the Risk room, the Library', await js(`return ['research','risk','library'].every(function(t){ return !!document.querySelector('[data-ncx-group="shared"] [data-ncx-group="'+t+'"]'); }) && document.querySelectorAll('[data-ncx-group="research"] [data-ncx-agent]').length===3;`));
    ok('every agent shows exactly once among the cards (16)', await js(`var ids=[...document.querySelectorAll('[data-ncx-agents] [data-ncx-agent]')].map(function(x){return x.dataset.ncxAgent;}); return ids.length===16 && new Set(ids).size===16;`));
    ok('each card: its badge, state, where it runs, and a Details fold with its job and schedule', await js(`var a=document.querySelector('[data-ncx-agents] [data-ncx-agent="scout-scalp"]'); var f=a.querySelector('[data-ncx-agent-more]'); f.open=true; return !!a.querySelector('.nc-badge') && !!a.querySelector('.nc-pill') && !!a.querySelector('[data-ncx-host]') && /Hunts scalps/.test(f.textContent) && /Runs on/.test(f.textContent) && /Your PC/.test(f.textContent);`));
    ok('the idea card is gone from the Desk (CR4: a popup from the Idea button)', await js(`return !document.querySelector('[data-ncx-office-body] [data-ncx-ideabox], .nco-foot');`));
    ok('where everything runs (CR5): always open, In the cloud and On your PC, nine processes, the overnight stop check in the cloud, the machines as chips, what still moves to the VM', await js(`var f=document.querySelector('[data-ncx-wherecard]'); return f.tagName!=='DETAILS' && f.querySelectorAll('[data-ncx-proc]').length===9 && /When needed/.test(f.querySelector('[data-ncx-where-sec="cloud"] [data-ncx-proc="night"]').textContent) && !!f.querySelector('[data-ncx-where-sec="cloud"]') && !!f.querySelector('[data-ncx-where-sec="pc"]') && f.querySelectorAll('[data-ncx-machine]').length>=2 && !!f.querySelector('[data-ncx-pcline]');`));
    ok('...the back cards are darker than the light gray cards in front (CR5)', await js(`var lum=function(e){ var m=getComputedStyle(e).backgroundColor.match(/[\\d.]+/g).map(Number); return (m[0]+m[1]+m[2])/3; }; var back=document.querySelector('[data-ncx-desk-row]'), front=back.querySelector('[data-ncx-agent]'); return lum(front) > lum(back) + 15;`));
    await js(`document.querySelector('[data-ncx-agents]').scrollIntoView(); return 1;`); await sleep(400); await shot('office-cards'); await js(`document.querySelector('[data-ncx-wherecard]').scrollIntoView({block:'center'}); return 1;`); await sleep(300); await shot('office-where');

    console.log('\n4. Iris reads and drives the office');
    await js(`import('./TradeHub/iris/app.js').then(function(m){ window.__tbNeoApp = m.getNeoApp(); }); return 1;`);
    ok('Iris is up', await until(`window.__tbNeoApp && window.__tbNeoApp.registry && window.__tbNeoApp.registry.get('cortex')`, 15000));
    await js(`window.__R = window.__tbNeoApp.registry; return 1;`);
    const read = await js(`var e=window.__R.get('cortex'); return e.readers.desk.read({}).then(function(r){ return JSON.stringify({ s: r.summary, n: r.rooms.length, ids: r.roomIds, first: r.rooms[0].room, z: r.zoomed }); }).catch(function(e){ return 'err '+e.message; });`);
    ok('the desk reader: a summary first, the seven rooms, which one is zoomed', /"n":7/.test(read) && /agents in 7 rooms/.test(read) && /"first":"Day desk"/.test(read), read);
    const one = await js(`return window.__R.get('cortex').readers.desk.read({ room: 'the research lab' }).then(function(r){ return JSON.stringify(r); }).catch(function(e){ return 'err '+e.message; });`);
    ok('...or one room by its name, with its agents and work', /"room":"Research lab"/.test(one) && /Critic/.test(one), one);
    await js(`window.__R.get('cortex').actions.deskRoom.run({ room: 'invest desk' }); return 1;`);
    ok('deskRoom zooms the office into the Invest desk', await until(`globalThis._tbOps.cortexDesk.focused()==='invest' && /Invest desk/.test((document.querySelector('[data-ncx-office-panel="room"]')||{}).textContent||'')`, 5000));
    await js(`window.__R.get('cortex').actions.deskHome.run(); return 1;`);
    ok('deskHome zooms back out', await until(`globalThis._tbOps.cortexDesk.focused()===null`, 3000));
    const bad = await js(`return window.__R.get('cortex').actions.deskRoom.run({ room: 'kitchen' }).then(function(){ return 'ran'; }).catch(function(e){ return e.message; });`);
    ok('...an unknown room is refused, naming the rooms', /no room "kitchen"/.test(bad) && /Library/.test(bad), bad);
    ok('sending an idea through Iris asks Yes first (confirm)', await js(`return window.__R.get('cortex').actions.idea.confirm === true;`));

    console.log('\n4b. The night HQ (CR8): merged rooms, a cap on draw calls, nothing grows while rooms change');
    await js(`document.querySelector('[data-ncx-office-card]').scrollIntoView(); return 1;`); await sleep(1500);
    const cost0 = await js(`return globalThis._tbOps.cortexDesk.info();`);
    ok('a resting frame of the whole HQ stays under 300 draw calls (seven furnished rooms, the hub, the links, sixteen robots)', cost0 && cost0.calls > 50 && cost0.calls <= 300, JSON.stringify(cost0));
    for (let i = 0; i < 7; i++) { await js(`globalThis._tbOps.cortexDesk.step(1); return 1;`); await settled(); }
    await js(`globalThis._tbOps.cortexDesk.focus(null); return 1;`); await settled();
    const cost1 = await js(`return globalThis._tbOps.cortexDesk.info();`);
    ok('...a lap of every room changes no geometry or texture count (nothing made per visit)', cost1 && cost1.geometries === cost0.geometries && cost1.textures === cost0.textures, JSON.stringify(cost0) + ' -> ' + JSON.stringify(cost1));

    // 2026-12-12 (Tony: the HQ lagged while turning): a real drag writes no style to the hidden name tags, and the shared
    // scrollbar measures nothing while a button is held; the frame pace is known (an even half rate on a fast screen
    // the device cannot keep up with).
    {
      const cv = await js(`var r=document.querySelector('[data-ncx-office] canvas').getBoundingClientRect(); return [r.left+r.width/2, r.top+r.height/2];`);
      await js(`window.__tagW=0; window.__sbM=0; window.__mo2=new MutationObserver(function(ms){ ms.forEach(function(m){ if(m.target.classList&&m.target.classList.contains('nco-tag')) window.__tagW++; }); }); window.__mo2.observe(document.querySelector('.nco-labels'),{subtree:true,attributes:true});
        var d=Element.prototype, g=Object.getOwnPropertyDescriptor(d,'scrollHeight'); Object.defineProperty(document.documentElement,'scrollHeight',{configurable:true,get:function(){ window.__sbM++; return g.get.call(this); }}); return 1;`);
      await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cv[0], y: cv[1], button: 'left', clickCount: 1 });
      for (let i = 0; i < 40; i++) { await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cv[0] + i * 6, y: cv[1], button: 'left', buttons: 1 }); await sleep(16); }
      await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cv[0] + 240, y: cv[1], button: 'left', clickCount: 1 });
      await sleep(300);
      const w = await js(`window.__mo2.disconnect(); delete document.documentElement.scrollHeight; return { tags: window.__tagW, sb: window.__sbM, pace: globalThis._tbOps.cortexDesk.pacing() };`);
      ok('a drag through the HQ writes nothing to the hidden name tags and the scrollbar measures nothing while the button is held', w.tags === 0 && w.sb === 0, JSON.stringify(w));
      ok('...the HQ knows the screen\'s tick (pacing)', w.pace && w.pace.tick > 3 && w.pace.tick < 40 && typeof w.pace.halve === 'boolean', JSON.stringify(w.pace));
      await js(`globalThis._tbOps.cortexDesk.focus(null); return 1;`); await settled();
    }

    console.log('\n4c. The robots (CR9): working, idle, asleep from the live status, blended as it changes');
    const rs = async () => Object.fromEntries((await js(`return globalThis._tbOps.cortexDesk.robots();`)).map((x) => [x.id, x]));
    let R0 = await rs();
    ok('sixteen robots: the running Critic works, the waiting and OK Scalp pair sit idle, an agent not on the desk yet sleeps', Object.keys(R0).length === 16 && R0.critic.state === 'working' && R0['scout-scalp'].state === 'idle' && R0['trader-scalp'].state === 'idle' && R0['scout-day'].state === 'asleep', JSON.stringify(Object.values(R0).map((x) => x.id + ':' + x.state)));
    bot.agentStatus = { 'scout-scalp': 'running', critic: 'off', 'trader-scalp': 'failed' };
    // Watched on every frame from before the change, so a slow or a fast browser both see the way from one to the other.
    await js(`window.__bl=[]; (function look(){ if (!window.__bl) return; var r=globalThis._tbOps.cortexDesk.robots().find(function(x){ return x.id==='scout-scalp'; }); if (r) window.__bl.push(r.blend.working); requestAnimationFrame(look); })(); globalThis._tbOps.cortexDesk.refresh(); return 1;`);
    await until(`(globalThis._tbOps.cortexDesk.robots().find(function(r){return r.id==='scout-scalp';})||{}).state === 'working'`, 4000);
    await until(`window.__bl[window.__bl.length-1] > 0.95 && (globalThis._tbOps.cortexDesk.robots().find(function(r){return r.id==='critic';})||{blend:{}}).blend.asleep > 0.95`, 4000);
    const way = await js(`var b=window.__bl; window.__bl=null; return b;`);
    ok('...a status change blends in, not a jump (frames part way through on the way)', way[0] < 0.05 && way.some((x) => x > 0.05 && x < 0.95), JSON.stringify(way.slice(-40)));
    R0 = await rs();
    ok('...then settles: the Scout works, the Critic (off) sleeps, a failed Trader is down and sleeps too (Helios refine 4)', R0['scout-scalp'].state === 'working' && R0['scout-scalp'].blend.working > 0.95 && R0.critic.state === 'asleep' && R0.critic.blend.asleep > 0.95 && R0['trader-scalp'].state === 'asleep', JSON.stringify([R0['scout-scalp'], R0.critic, R0['trader-scalp']]));
    bot.agentStatus = null; await js(`globalThis._tbOps.cortexDesk.refresh(); return 1;`); await sleep(400);

    console.log('\n5. Frames only while on screen; nothing left behind');
    await countFrames(); await sleep(700);
    ok('on screen: the office animates (frames run)', (await js(`return window.__rafN;`)) > 5);
    await js(`document.querySelector('[data-ncx-wherecard]').scrollIntoView({block:'end'}); document.querySelectorAll('.tbq-pane,.tb-main,.tb-shell main').forEach(function(e){ e.scrollTop=e.scrollHeight; }); return 1;`);
    await sleep(600);
    const f0 = await js(`return globalThis._tbOps.cortexDesk.frames();`); await sleep(900);
    const off = await js(`var r=document.querySelector('[data-ncx-office]').getBoundingClientRect(); return { n: globalThis._tbOps.cortexDesk.frames() - ${f0}, out: r.bottom < 0 || r.top > innerHeight };`);
    ok('scrolled out of sight: the office draws no frames', off.out && off.n <= 1, JSON.stringify(off));
    await js(`document.querySelector('[data-ncx-office-card]').scrollIntoView(); return 1;`); await sleep(300);
    const gl0 = await js(`return JSON.stringify(window.__gl);`);
    for (let i = 0; i < 4; i++) { await sub('Board'); await sleep(300); await sub('Desk'); await until(`!document.querySelector('[data-cortex-tab] .nc-staged') && !!document.querySelector('[data-ncx-subpage="desk"] [data-ncx-office] canvas')`, 15000); await sleep(400); }   // the new Desk on screen (the old one stays until it swaps in)
    // The next view builds hidden and swaps in when filled (cortex.js stage); the office leaves at that swap.
    await sub('Board'); await until(`!document.querySelector('[data-cortex-tab] .nc-staged')`, 4000); await sleep(200);
    ok('on another sub-tab: no office, no Iris hooks for it', await js(`return !document.querySelector('[data-ncx-office],[data-ncx-office-room]') && !(globalThis._tbOps && globalThis._tbOps.cortexDesk);`),
      await js(`var g=document.querySelector('[data-cortex-tab] > .nc-view'), o=document.querySelector('[data-ncx-office],[data-ncx-office-room]'); return JSON.stringify({ views: [].map.call(g.children, function(n){ return n.className + '|' + (n.dataset.ncxSubpage || ''); }), left: o ? o.outerHTML.slice(0, 120) + (g.contains(o) ? ' (in the view)' : ' (outside it)') : '', hooks: !!(globalThis._tbOps && globalThis._tbOps.cortexDesk) });`));
    const gl = await js(`return window.__gl;`);
    ok('every WebGL context the Desk made (its probe and its office) was given back when it closed', gl.made >= 10 && gl.lost === gl.made, gl0 + ' -> ' + JSON.stringify(gl));
    await countFrames(); await sleep(700);
    ok('no frames left running for the office', (await js(`return window.__rafN;`)) < 50);

    console.log('\n6. Reduced motion; phone; classic');
    await c.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await sub('Desk'); await until(`!!document.querySelector('[data-ncx-office] canvas')`, 15000); await sleep(1500);
    await countFrames(); await sleep(800);
    ok('with reduced motion the office holds still', (await js(`return window.__rafN;`)) <= 3);
    await c.send('Emulation.setEmulatedMedia', { features: [] });
    await size(390, 844); await sleep(1200);
    await js(`document.querySelector('[data-ncx-office-room="day"]').click(); return 1;`);
    // Read at once, in the same task as the click: the cards under the office are never see-through on the way in (the
    // Desk's entrance fade once replayed on them from nothing, a flash over a phone's lower half on every tap, 2026-12-13).
    ok('phone: the room\'s cards under the office show at once, never faded up from nothing', await js(`var d=document.querySelector('.nco-detail'), p=d && d.firstElementChild; return !!p && getComputedStyle(d).opacity === '1' && getComputedStyle(p).opacity === '1';`),
      await js(`var d=document.querySelector('.nco-detail'), p=d && d.firstElementChild; return d ? getComputedStyle(d).opacity + ' / ' + (p ? getComputedStyle(p).opacity : 'no panel') : 'no detail';`));
    ok('phone: a room\'s cards open under the office', await until(`document.querySelector('.nco-detail.is-on [data-ncx-office-panel="room"]') && !document.querySelector('.nco-side.is-on')`, 5000));
    ok('phone: nothing on the page is wider than the screen (the office clips its own cards)', await js(`return [...document.querySelectorAll('[data-ncx-desk] *')].filter(function(e){ if (e.closest('.nco-labels')) return false; var r=e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1; }).length === 0;`),
      await js(`return [...document.querySelectorAll('[data-ncx-desk] *')].filter(function(e){ if (e.closest('.nco-labels')) return false; var r=e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1; }).slice(0,4).map(function(e){return e.className+':'+Math.round(e.getBoundingClientRect().right);}).join(' ');`));
    await sleep(800); await shot('office-390');
    // Tony 2026-12-11: a phone is lit exactly like a computer. A fresh HQ built at phone size has every room's lamp.
    await boot({ quant: true }); await tab('cortex'); await until(`document.querySelector('[data-ncx-sub]')`, 15000);
    await sub('Desk'); await until(`!!document.querySelector('[data-ncx-office] canvas') && globalThis._tbOps.cortexDesk.three()`, 20000); await sleep(1500);
    const phoneLamps = await js(`return { dev: document.documentElement.dataset.dev, lamps: globalThis._tbOps.cortexDesk.lamps() };`);
    ok('phone: built at phone size, every room is lit by its lamp, as on a computer', phoneLamps.dev === 'phone' && Object.keys(phoneLamps.lamps).length === 7 && Object.values(phoneLamps.lamps).every((l) => l && l.y > 0.9), JSON.stringify(phoneLamps));
    await shot('office-390-lit');
    await size(1600, 1000);
    await boot({ quant: true, ls: { tb_look: 'classic' } });
    await tab('cortex'); await until(`document.querySelector('[data-ncx-sub]')`, 15000);
    await sub('Desk'); await until(`document.querySelector('[data-ncx-desk-row]')`, 10000);
    ok('the classic look: the cards, no office', await js(`return !document.querySelector('[data-ncx-office],[data-ncx-floor]') && document.querySelectorAll('[data-ncx-desk-row]').length===4;`));

    ok('no page errors', errs.length === 0, errs.join(' | '));
  } catch (e) { ok('the run finished', false, e.stack); }
  console.log(`\n${pass} passed, ${fail} failed`);
  try { await c.send('Page.navigate', { url: 'about:blank' }); } catch (e) {}
  try { c.ws.close(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})();
