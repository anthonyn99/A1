// TradeHub Paper | Live, the look (A1-Priv TradeHub/ui/live-mode.js, Tony 2026-12-08): on Trading and Neo Cortex the Live
// button spills the Live backdrop out from the switch like ink (the ink paint worklet masking the backdrop alone, so the
// page never freezes), the
// main pane gets an Everwell-style moving backdrop, the PAPER pill turns into LIVE (under construction), the cards keep
// Paper's colours; Trading in Live refuses every order (New order, the ticket, the chart's order menu); Neo Cortex in Live
// changes the pill only. Paper spills the Paper look back. Kept on the device: a reload keeps Live. The new look (html.tb-v2) has none of
// the ink, glass or backdrop: only the pills swap (section 8; Tony 2026-12-09: no wave at all).
//
// Run: node tests/live/tradehub-live-mode.live.js   (own CDP_PORT; SHOTS_DIR=<dir> keeps frames of the ink)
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
  await c.send('Network.enable'); await c.send('Network.clearBrowserCache');
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const d = driver(c), { until, size, boot, tab, shot } = d;
  // The page's own copy of TradeHub's modules (wherever the page loaded them from), for checks from code.
  const js = (e) => d.js(`var UI=(performance.getEntriesByType('resource').map(function(x){return x.name;}).find(function(n){return n.indexOf('/TradeHub/ui/live-mode.js')>=0;})||'').split('live-mode.js')[0] || new URL('TradeHub/ui/', location.href).href; ` + e);   // the resource list stops at 250 entries on a busy page
  const T = '[data-trading-tab]', N = '[data-cortex-tab]';
  const cardBg = (sel) => js(`var e=document.querySelector('${sel}'); return e ? getComputedStyle(e).backgroundColor : null;`);
  // Frames drawn by the page while the ink runs (requestAnimationFrame keeps running under a view transition).
  const startFps = () => js(`window.__fr=[]; (function f(t){ window.__fr.push(t); if (window.__fr.length < 400) requestAnimationFrame(f); })(performance.now()); return 1;`);
  const fps = () => js(`var a=window.__fr||[]; if (a.length<3) return {n:a.length}; var gaps=[]; for (var i=1;i<a.length;i++) gaps.push(a[i]-a[i-1]); gaps.sort(function(x,y){return x-y;}); return {n:a.length, ms:Math.round(a[a.length-1]-a[0]), p50:+gaps[gaps.length>>1].toFixed(1), worst:+gaps[gaps.length-1].toFixed(1)};`);

  try {
    console.log('\n1. Trading: Paper to Live (1440)');
    await size(1440, 900);
    // Sections 1-7 are the classic look (the ink, glass and backdrop); the new look swaps only the pills (section 8).
    await boot({ quant: true, ls: { tb_look: 'classic' } });
    await tab('trading');
    ok('the Trading tab is up with PAPER', await until(`document.querySelector('${T} [data-mode-badge]') && document.querySelector('${T} [data-mode-badge]').textContent === 'PAPER'`, 15000));
    ok('the Live button can be pressed now', await js(`var l=document.querySelector('${T} [data-trade-mode="live"]'); return !!l && !l.disabled && l.getAttribute('aria-pressed')==='false';`));
    ok('the browser has what the ink needs (paint worklet + view transitions)', await js(`return !!(CSS.paintWorklet && document.startViewTransition);`));
    const bgPaper = await cardBg(`${T} .lay-card`);
    await startFps();
    await js(`document.querySelector('${T} [data-trade-mode="live"]').click(); return 1;`);
    ok('nothing changes before the ink reaches it: every card and the sidebar wear their Paper sheet, the far pill is still PAPER', await js(`if (!document.querySelector('.tb-sidebar.tbx-sheet')) return false; var cs=[...document.querySelectorAll('${T} .tb-card')]; return cs.length>0 && cs.every(function(c){ return c.classList.contains('tbx-sheet') && getComputedStyle(c,'::before').backgroundColor==='rgb(35, 35, 39)' && c.getAnimations({subtree:true}).length>=1; }) && document.querySelector('${T} [data-mode-badge]').textContent==='PAPER';`));
    ok('the ink starts on the backdrop and the cards (no snapshot of the page)', await until(`document.querySelector('.tbx-live-bg.tbx-ink') && document.querySelector('.tbx-live-bg').getAnimations().length === 1`, 1500) && await js(`return !document.querySelector('[style*="view-transition"]');`));
    ok('the page answers at once while the ink spreads (a card is under the pointer, not a frozen snapshot)', await js(`var c=document.querySelector('${T} .lay-card'); var r=c.getBoundingClientRect(); var e=document.elementFromPoint(r.left+r.width/2, r.top+20); return !!e && c.contains(e);`));
    let at = 0;
    for (const ms of [150, 350, 600, 900, 1300, 1800]) { await sleep(ms - at); at = ms; await shot('live-ink-' + ms); }
    ok('the ink is done within 2.6 s and leaves nothing behind', await until(`!(!!document.querySelector('.tbx-live-bg.tbx-ink')) && document.querySelector('.tbx-live-bg') && !document.querySelector('.tbx-live-bg').style.getPropertyValue('--ink-x1') && document.querySelector('.tbx-live-bg').getAnimations().length === 0`, 2600));
    const f1 = await fps();
    ok('the page kept drawing smoothly during the ink (median frame under 60 ms headless)', f1.p50 && f1.p50 < 60, JSON.stringify(f1));
    console.log('       frames during the ink: ' + JSON.stringify(f1));
    ok('Live is pressed, the tab carries the Live look', await js(`return document.querySelector('${T}').hasAttribute('data-tb-live') && document.querySelector('${T} [data-trade-mode="live"]').getAttribute('aria-pressed')==='true' && document.querySelector('${T} [data-trade-mode="paper"]').getAttribute('aria-pressed')==='false';`));
    ok('the pill reads LIVE (under construction)', await js(`var b=document.querySelector('${T} [data-mode-badge]'); return !!b.querySelector('[data-live-pill]') && b.textContent === 'LIVE(under construction)';`));
    ok('the cards are glass: the same grey, see-through, the backdrop blurred behind', await js(`var c=getComputedStyle(document.querySelector('${T} .lay-card')); return c.backgroundColor==='rgba(47, 47, 53, 0.74)' && c.backdropFilter.indexOf('blur(18px)')>=0;`), bgPaper);
    ok('the sidebar is glass too, less see-through than the cards, same grey', await js(`var c=getComputedStyle(document.querySelector('.tb-sidebar')); return c.backgroundColor==='rgba(35, 35, 39, 0.88)' && c.backdropFilter.indexOf('blur(18px)')>=0;`));
    ok('the header buttons keep the page grey behind them (not see-through)', await js(`var b=[...document.querySelectorAll('${T} .tbx-head .tbx-actions .tbx-ib')].filter(function(e){return !e.closest('.tbx-seg');}); return b.length>0 && b.every(function(e){return getComputedStyle(e).backgroundColor==='rgb(26, 26, 29)';}) && getComputedStyle(document.querySelector('${T} [data-pp-new]')).opacity==='1';`));
    ok('only the card surface: what sits on it stays solid (its boxes, the switch)', await js(`var b=document.querySelector('${T} .pp-box'), s=document.querySelector('${T} .tr-mode'); return (!b || getComputedStyle(b).backgroundColor==='rgb(44, 44, 49)') && getComputedStyle(s).backgroundColor==='rgb(35, 35, 39)' && getComputedStyle(s).backdropFilter==='none';`));
    ok('the moving backdrop covers exactly the shell (sidebar and pane), under the cards, never in the way', await js(`var w=document.querySelector('.tbx-live-bg[data-live-bg="trading"]'), p=document.querySelector('.tb-shell'); if(!w||!p) return false; var a=w.getBoundingClientRect(), b=p.getBoundingClientRect(); var cs=getComputedStyle(w); return Math.abs(a.left-b.left)<1 && Math.abs(a.top-b.top)<1 && Math.abs(a.width-b.width)<1 && Math.abs(a.height-b.height)<1 && cs.pointerEvents==='none' && cs.zIndex==='-1' && w.querySelectorAll('canvas').length===2;`));
    ok('the backdrop is visible between the cards (a pixel of the pane is not the plain ground)', await js(`var cv=document.querySelector('.tbx-live-bg canvas'); var x=cv.getContext('2d').getImageData(cv.width>>1, cv.height>>1, 1, 1).data; return x[0]!==26 || x[1]!==26 || x[2]!==29;`));
    const pos1 = await js(`return JSON.stringify([...document.querySelectorAll('${T} .lay-card')].slice(0,4).map(function(e){var r=e.getBoundingClientRect();return [r.left,r.top,r.width,r.height];}));`);
    await shot('live-on');
    await js(`document.querySelector('${T} [data-trade-mode="live"]').click(); return 1;`);
    await sleep(120);
    ok('pressing Live again does nothing (rulebook 18)', await js(`return !(!!document.querySelector('.tbx-live-bg.tbx-ink')) && document.querySelectorAll('.tbx-live-bg').length===1;`));

    console.log('\n2. Trading in Live refuses every order');
    ok('New order is greyed and disabled', await js(`var b=document.querySelector('${T} [data-pp-new]'); return !!b && b.disabled && getComputedStyle(b).pointerEvents==='none';`));
    await js(`var b=document.querySelector('${T} [data-pp-new]'); b.disabled=false; b.click(); b.disabled=true; return 1;`);
    await sleep(200);
    ok('even a forced click opens no ticket', await js(`return !document.querySelector('[data-ot-scrim="ticket"]');`));
    ok('a ticket asked for from code opens none either', await js(`return import(UI+'order-ticket.js').then(function(m){ var r=m.openOrderTicket({ paper: { broker:'alpaca' } }); return r===null && !document.querySelector('[data-ot-scrim="ticket"]'); });`));
    ok('the chart order menu: red LIVE · Alpaca tag, order rows greyed, Alert here kept', await js(`return import(UI+'chart-order-menu.js').then(function(m){ var o=m.openOrderMenu({ x:200, y:200, symbol:'AAPL', price:100, last:101, broker:'alpaca', locked:true }); var el=o.el, rows=[...el.querySelectorAll('[data-com]')]; var good = el.querySelector('[data-cho-locked]') && rows.filter(function(r){return r.disabled;}).length===rows.length-1 && !el.querySelector('[data-com="alert"]').disabled && /^LIVE · Alpaca$/.test(el.querySelector('.pt-badge').textContent) && getComputedStyle(el.querySelector('.pt-badge')).color==='rgb(240, 112, 127)'; o.close(); return !!good; });`));
    ok('the chart lines know about the lock (tradeLocked)', await js(`return import(UI+'live-mode.js').then(function(m){ return m.tradeLocked() && m.getMode('trading')==='live' && m.getMode('cortex')==='paper'; });`));

    console.log('\n3. Leaving and coming back: instant, no ink');
    await tab('portfolio');
    ok('another tab has no backdrop and no isolation layer', await until(`!document.querySelector('.tbx-live-bg') && !document.querySelector('.tbx-live-host')`, 3000));
    await tab('trading');
    ok('back on Trading: Live at once, with its backdrop and no ink', await until(`document.querySelector('${T}[data-tb-live]') && document.querySelector('.tbx-live-bg')`, 8000) && await js(`return !(!!document.querySelector('.tbx-live-bg.tbx-ink'));`));

    console.log('\n4. Live to Paper');
    await startFps();
    await js(`document.querySelector('${T} [data-trade-mode="paper"]').click(); return 1;`);
    ok('the ink runs back', await until(`!!document.querySelector('.tbx-live-bg.tbx-ink')`, 1500));
    await sleep(500); await shot('paper-ink-500');
    ok('done: Paper look, no backdrop, PAPER pill, orders allowed', await until(`!(!!document.querySelector('.tbx-live-bg.tbx-ink'))`, 2600)
      && await js(`return !document.querySelector('${T}').hasAttribute('data-tb-live') && !document.querySelector('.tbx-live-bg') && !document.querySelector('.tbx-live-host') && document.querySelector('${T} [data-mode-badge]').textContent==='PAPER' && !document.querySelector('${T} [data-pp-new]').disabled;`));
    const pos2 = await js(`return JSON.stringify([...document.querySelectorAll('${T} .lay-card')].slice(0,4).map(function(e){var r=e.getBoundingClientRect();return [r.left,r.top,r.width,r.height];}));`);
    ok('nothing moved by a pixel across the switch (rulebook 18)', pos1 === pos2, pos1 + ' / ' + pos2);
    console.log('       frames during the ink back: ' + JSON.stringify(await fps()));

    console.log('\n4b. Pressed again mid-way: a new wave goes out, never back');
    await js(`document.querySelector('${T} [data-trade-mode="live"]').click(); return 1;`);
    await sleep(500);
    await js(`document.querySelector('${T} [data-trade-mode="paper"]').click(); return 1;`);
    await sleep(80);
    ok('two waves spread at once, both outward (one backdrop)', await js(`var b=document.querySelectorAll('.tbx-live-bg'); if (b.length!==1) return false; var a=b[0].getAnimations(), st=b[0].style; return a.length===2 && a.every(function(x){return x.playbackRate>0;}) && st.getPropertyValue('--ink-on1')==='1' && st.getPropertyValue('--ink-on2')==='0' && (function(c){ return c.getAnimations({subtree:true}).filter(function(x){return x.effect.target===c && x.effect.pseudoElement==='::before';}).length===2; })(document.querySelector('${T} .tb-card'));`));
    await shot('waves-2');
    ok('the first wave finishes on its own, the second keeps going', await until(`document.querySelector('.tbx-live-bg') && document.querySelector('.tbx-live-bg').getAnimations().length===1 && !document.querySelector('.tbx-live-bg').style.getPropertyValue('--ink-seed1') && document.querySelector('.tbx-live-bg').style.getPropertyValue('--ink-base')==='1'`, 1700));
    ok('and when the second is done the backdrop is gone, Paper', await until(`!document.querySelector('.tbx-live-bg') && !document.querySelector('${T}').hasAttribute('data-tb-live') && !document.querySelector('.tb-sidebar.tbx-sheet')`, 2500));
    for (const m of ['live', 'paper', 'live']) { await js(`document.querySelector('${T} [data-trade-mode="${m}"]').click(); return 1;`); await sleep(150); }
    ok('three fast presses: three waves out', await js(`var b=document.querySelector('.tbx-live-bg'); return !!b && b.getAnimations().length===3;`));
    ok('they end Live: backdrop kept, LIVE pill, orders locked', await until(`document.querySelector('.tbx-live-bg') && !document.querySelector('.tbx-live-bg.tbx-ink')`, 2800)
      && await js(`return document.querySelector('${T}').hasAttribute('data-tb-live') && document.querySelector('${T} [data-mode-badge]').textContent==='LIVE(under construction)' && document.querySelector('${T} [data-pp-new]').disabled && document.querySelectorAll('.tbx-live-bg').length===1;`));
    await js(`document.querySelector('${T} [data-trade-mode="paper"]').click(); return 1;`);
    await until(`!document.querySelector('.tbx-live-bg')`, 2800);

    console.log('\n5. Neo Cortex: the pill and the backdrop only');
    await tab('cortex');
    ok('Neo Cortex is up on Paper with no badge (Tony 2026-12-11: no PAPER tag beside its title)', await until(`document.querySelector('${N} [data-mode-badge]') && document.querySelector('${N} [data-mode-badge]').textContent==='' && !document.querySelector('${N} [data-mode-badge]').offsetWidth`, 15000));
    await until(`(function(){ var m=document.querySelector('${N} [data-ncx-meta]'); return !!m && /\\d/.test(m.textContent); })()`, 10000); await sleep(400);   // the header has read the state
    const before = await js(`return document.querySelector('${N} [data-ncx-meta]') ? document.querySelector('${N} [data-ncx-meta]').textContent : '';`);
    await js(`return import(UI+'live-mode.js').then(function(m){ m.setMode('cortex','live'); return 1; });`);
    await sleep(300);
    await js(`[...document.querySelectorAll('${N} [data-ncx-sub]')][1].click(); return 1;`);
    // Tony 2026-12-10: Neo Cortex has no Paper | Live switch; its badge follows setMode (a Live switch in its settings later), at once, no ink.
    ok('Neo Cortex has no Paper | Live switch; a sub-tab pressed right after the change opens at once', await js(`return !document.querySelector('${N} [data-cortex-mode]') && [...document.querySelectorAll('${N} [data-ncx-sub]')][1].classList.contains('is-on');`));
    await js(`[...document.querySelectorAll('${N} [data-ncx-sub]')][0].click(); return 1;`);
    await sleep(600); await shot('cortex-ink-900');
    ok('Neo Cortex goes Live: its own network backdrop, LIVE (under construction)', await until(`!(!!document.querySelector('.tbx-live-bg.tbx-ink')) && document.querySelector('.tbx-live-bg[data-live-bg="cortex"]')`, 2600)
      && await js(`return document.querySelector('${N} [data-mode-badge]').textContent==='LIVE(under construction)';`));
    ok('everything else on Neo Cortex is untouched (still paper and shadow)', await js(`return (document.querySelector('${N} [data-ncx-meta]') ? document.querySelector('${N} [data-ncx-meta]').textContent : '') === ${JSON.stringify(before)};`));
    ok('Neo Cortex Live does not lock Trading', await js(`return import(UI+'live-mode.js').then(function(m){ return !m.tradeLocked(); });`));
    await shot('cortex-live');

    console.log('\n6. No leaks: ten switches back and forth, then the backdrop left running');
    const heap = async () => { await c.send('HeapProfiler.collectGarbage'); await sleep(300); await c.send('HeapProfiler.collectGarbage'); const r = await c.send('Runtime.getHeapUsage'); return r.result.usedSize; };
    const canvases = () => js(`return document.querySelectorAll('canvas').length;`);
    const sw = async (m) => { await js(`return import(UI+'live-mode.js').then(function(x){ x.setMode('cortex','${m}'); return 1; });`); await until(`document.querySelector('${N}') && document.querySelector('${N}').hasAttribute('data-tb-live') === ${m === 'live'} && !(!!document.querySelector('.tbx-live-bg.tbx-ink'))`, 4000); };
    await sw('paper');
    const cv0 = await canvases(), h0 = await heap();
    for (let i = 0; i < 10; i++) { await sw('live'); await sw('paper'); }
    const cv1 = await canvases(), h1 = await heap();
    console.log('       heap before ' + (h0 / 1048576).toFixed(1) + ' MB, after 10 round trips ' + (h1 / 1048576).toFixed(1) + ' MB');
    ok('ten round trips leave no canvas behind', cv1 === cv0, cv0 + ' -> ' + cv1);
    ok('ten round trips leave no backdrop or layer behind', await js(`return !document.querySelector('.tbx-live-bg,.tbx-live-host');`));
    ok('the heap does not grow with switching (under 3 MB after ten round trips)', h1 - h0 < 3 * 1048576, ((h1 - h0) / 1048576).toFixed(2) + ' MB');
    await sw('live');
    await sleep(3000);
    const h2 = await heap();
    await sleep(30000);
    const h3 = await heap();
    console.log('       backdrop running: ' + (h2 / 1048576).toFixed(1) + ' MB, 30 s later ' + (h3 / 1048576).toFixed(1) + ' MB');
    ok('the running backdrop does not grow the heap (under 1 MB in 30 s)', h3 - h2 < 1048576, ((h3 - h2) / 1048576).toFixed(2) + ' MB');
    await c.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await sleep(300);
    const f0 = await js(`window.__n=0; var o=CanvasRenderingContext2D.prototype.clearRect; window.__o=o; CanvasRenderingContext2D.prototype.clearRect=function(){ window.__n++; return o.apply(this, arguments); }; return 1;`);
    await sleep(1000);
    ok('with reduced motion the backdrop stands still (draws nothing)', f0 && await js(`var n=window.__n; CanvasRenderingContext2D.prototype.clearRect=window.__o; return n === 0;`));
    await c.send('Emulation.setEmulatedMedia', { features: [] });

    console.log('\n7. Phone width and a reload');
    await size(390, 844);
    await sleep(400);
    ok('on a phone the backdrop follows the shell', await js(`var w=document.querySelector('.tbx-live-bg'), p=document.querySelector('.tb-shell'); if(!w||!p) return false; var a=w.getBoundingClientRect(), b=p.getBoundingClientRect(); return Math.abs(a.width-b.width)<1 && Math.abs(a.height-b.height)<1 && Math.abs(a.top-b.top)<1;`));
    await shot('cortex-live-phone');
    await size(1440, 900);
    await c.send('Page.reload', {});
    await until(`document.querySelector('.tb-navtab')`, 20000); await sleep(800);
    await tab('cortex');
    // Tony 2026-12-10: Neo Cortex has no Paper | Live switch until Settings gets its Live button, so a reload brings it back
    // to PAPER (a Live left over could not be undone on the page); Trading keeps its own saved mode (tb_live_modes).
    ok('a reload brings Neo Cortex back to Paper, no badge (no switch until Settings has Live)', await until(`document.querySelector('${N} [data-mode-badge]') && document.querySelector('${N} [data-mode-badge]').textContent===''`, 15000));

    console.log('\n8. The new look: only the pills swap, no wave or ring');
    await boot({ quant: true });
    ok('the new look is on', await js(`return document.documentElement.classList.contains('tb-v2');`));
    await tab('trading');
    ok('Trading is up with PAPER', await until(`document.querySelector('${T} [data-mode-badge]') && document.querySelector('${T} [data-mode-badge]').textContent === 'PAPER'`, 15000));
    const posV = () => js(`return JSON.stringify([...document.querySelectorAll('${T} .lay-card')].slice(0,4).map(function(e){var r=e.getBoundingClientRect();return [r.left,r.top,r.width,r.height];}));`);
    await sleep(1500);   // the tab's cards finish coming in first
    const pv1 = await posV();
    const bgV = await cardBg(`${T} .lay-card`);
    await js(`document.querySelector('${T} [data-trade-mode="live"]').click(); return 1;`);
    await sleep(60);
    ok('no ring, no wave', await js(`return !document.querySelector('.tbx-ripple');`));
    ok('no ink, no backdrop, no sheets', await js(`return !document.querySelector('.tbx-live-bg:not(.tbv2-bg-host>*),.tbx-live-host,.tbx-sheet');`));
    ok('the pill reads LIVE at once and pops in', await js(`var b=document.querySelector('${T} [data-mode-badge]'); return b.textContent==='LIVE(under construction)' && [...b.children].some(function(e){return e.getAnimations().length>0;});`));
    ok('Live is pressed and orders are locked', await js(`return document.querySelector('${T}').hasAttribute('data-tb-live') && document.querySelector('${T} [data-trade-mode="live"]').getAttribute('aria-pressed')==='true' && document.querySelector('${T} [data-pp-new]').disabled;`));
    ok('the cards keep their colour', (await cardBg(`${T} .lay-card`)) === bgV, bgV);
    await shot('v2-live');
    const pv2 = await posV(); ok('nothing moved by a pixel', pv2 === pv1, pv1 + ' / ' + pv2);
    await js(`document.querySelector('${T} [data-trade-mode="paper"]').click(); return 1;`);
    await sleep(60);
    ok('back to Paper: PAPER, orders allowed, no ring', await js(`return !document.querySelector('.tbx-ripple') && document.querySelector('${T} [data-mode-badge]').textContent==='PAPER' && !document.querySelector('${T}').hasAttribute('data-tb-live') && !document.querySelector('${T} [data-pp-new]').disabled;`));
    for (let i = 0; i < 6; i++) { await js(`document.querySelector('${T} [data-trade-mode="${i % 2 ? 'paper' : 'live'}"]').click(); return 1;`); await sleep(40); }
    ok('fast presses: nothing drawn, the last press wins', await js(`return !document.querySelector('.tbx-ripple') && document.querySelector('${T} [data-mode-badge]').textContent==='PAPER';`));
    await tab('cortex');
    ok('Neo Cortex: Paper, no badge', await until(`document.querySelector('${N} [data-mode-badge]') && document.querySelector('${N} [data-mode-badge]').textContent===''`, 15000));
    await js(`return import(UI+'live-mode.js').then(function(m){ m.setMode('cortex','live'); return 1; });`);
    await sleep(60);
    ok('Neo Cortex Live: the LIVE pill only, no ring or backdrop', await js(`return !document.querySelector('.tbx-ripple') && document.querySelector('${N} [data-mode-badge]').textContent==='LIVE(under construction)' && !document.querySelector('.tbx-live-bg:not(.tbv2-bg-host>*)');`));
    await tab('portfolio');
    ok('leaving the tab leaves nothing behind', await until(`!document.querySelector('.tbx-ripple,.tbx-live-bg:not(.tbv2-bg-host>*),.tbx-live-host')`, 2500));

    ok('no page errors', errs.length === 0, errs.join(' | '));
  } catch (e) { ok('the run finished', false, e.stack); }
  console.log(`\n${pass} passed, ${fail} failed`);
  try { c.ws.close(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})();
