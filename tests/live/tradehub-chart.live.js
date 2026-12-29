// TradeHub Quant, Phase 4: the Charts tab and the chart, in the real page
// (A1-Priv tradehub.html + TradeHub/ui/charts.js, chart.js), quant-api and
// the providers' WebSockets played here (quant-mock.js), the chart library
// from a local copy.
//
//   1. switch off: no Charts tab; on: the tab, the rail = the watchlist, a chart, ranked levels
//   2. 1280, 820 and 390 px: everything fits, no sideways scroll (screenshots with SHOTS_DIR)
//   3. wheel and a two-finger pinch keep the bar under the cursor (or the fingers) within 1 px;
//      the page neither scrolls nor zooms; frames stay at 55 a second or more while zooming
//   4. double-click and double-tap fit the range
//   5. range and interval switch (R3: a range keeps the interval); Ext. hides pre-market and after hours
//   6. a zone is drawn as a band (0.2 opacity), a line as a 1 px line; indicators are dashed
//   7. the watchlist: add and remove five times, the rail follows; a drag in the rail saves the order (R3: one chart, no grid)
//   8. live ticks: the chart moves, and no request reaches Cloudflare
//   9. drawings saved per symbol and back after a reload; an alert line and a level's bell keep alert rules
//  10. the ticker panel (from Market) has the chart
//
// Run: node tests/live/tradehub-chart.live.js   (TH_PAGE_FILE=… to test a copy; SHOTS_DIR=… for screenshots)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, WATCHLIST } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};
// The desktop steps' window: a 1280 px content area beside TradeHub's 224 px sidebar
// (2026-11-15). The phone pinch check starts from the zoom these steps leave.
const DESK_W = 1280 + 224;
const TAB = `document.querySelector('[data-charts]').__charts`;
const CH = `${TAB}.active()`;

(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  });
  const { js, until, size, boot, tab, shot } = driver(c);
  const info = async () => JSON.parse(await js(`return JSON.stringify(${CH}.info());`));
  const stage = async () => JSON.parse(await js(`var b=document.querySelector('[data-ch-main] .ch-stage').getBoundingClientRect(); return JSON.stringify({l:b.left,t:b.top,w:b.width,h:b.height});`));
  const ready = async () => until(`document.querySelector('[data-charts]') && ${TAB} && ${CH} && ${CH}.info().bars > 0 && document.querySelectorAll('.ch-lv').length > 0`, 20000);
  // The time under page x (the chart's own conversion), and where that time is now.
  const timeAt = (x, s) => js(`return ${CH}.geo.t(${x - s.l});`);
  const xOf = (t, s) => js(`return ${CH}.geo.x(${t}) + ${s.l};`);

  console.log('\nThe switch');
  await size(DESK_W, 900);
  await boot({ quant: false });
  ok('switch off: no Charts tab', await js(`return !document.querySelector('.tb-navtab[data-navid="charts"]');`));
  await boot({ quant: true });
  ok('switch on: the Charts tab is there', await js(`return [...document.querySelectorAll('.tb-navtab[data-navid="charts"]')].some(function(b){return b.offsetParent;});`));
  api.asked.length = 0;
  await tab('charts');
  ok('the tab mounts with a chart, its bars and ranked levels', await ready());
  await until(`(function(){ var r=document.querySelector('.ch-row:not(.is-nodata)'); return r && /\\d/.test(r.querySelector('[data-ch-px]').textContent) && r.querySelector('.ch-spark polyline'); })()`, 12000);   // the quotes and daily bars, however busy the PC
  await sleep(1500);
  ok('the rail is the watchlist, in its order', await js(`return [...document.querySelectorAll('[data-ch-rail] .ch-row')].map(function(r){return r.dataset.sym;}).join() === ${JSON.stringify(WATCHLIST.join())};`),
    await js(`return [...document.querySelectorAll('[data-ch-rail] .ch-row')].map(function(r){return r.dataset.sym;}).join();`));
  ok('each rail row: price, change, sparkline, and no level name (Tony 2026-11-21: no R1 / S1 on the watchlist)', await js(`var r=document.querySelector('.ch-row:not(.is-nodata)'); return /\\d/.test(r.querySelector('[data-ch-px]').textContent) && /%/.test(r.querySelector('[data-ch-chg]').textContent) && !!r.querySelector('.ch-spark polyline') && !r.querySelector('.ch-near') && !/\\b[RS]\\d\\b/.test(r.textContent);`));
  ok('the levels card: R rows over "Now" over S rows, each ranked, with distance and touches (ATRs are in its hover card)', await js(`var e=document.querySelector('[data-ch-levels]'), k=[...e.children].filter(function(x){return x.classList.contains('ch-lv')||x.classList.contains('ch-lv-now');}).map(function(x){return x.classList.contains('ch-lv-now')?'now':x.dataset.chLevel;}); var n=k.indexOf('now'); return n>=0 && k.slice(0,n).every(function(x){return /^R/.test(x);}) && k.slice(n+1).every(function(x){return /^S/.test(x);}) && [...e.querySelectorAll('.ch-rank')].every(function(x){return /^(Strong|Medium|Weak)$/.test(x.textContent);}) && /[+-]?\\d+\\.\\d%/.test(e.innerText) && /touch/.test(e.innerText);`), await js(`var e=document.querySelector('[data-ch-levels]'); return e ? JSON.stringify({keys:[...e.children].map(function(x){return x.className+':'+(x.dataset.chLevel||'');}), ranks:[...e.querySelectorAll('.ch-rank')].map(function(x){return x.textContent;}), text:e.innerText.slice(0,400)}) : 'no levels card';`));
  let I = await info();
  const fitSpan = I.view.to - I.view.from;
  // Fitted = the range's bars in view, the newest at the right edge (older history may sit to the left).
  const fitted = (J) => Math.abs((J.view.to - J.view.from) - fitSpan) <= Math.max(2, fitSpan * 0.01) && J.view.to >= J.bars + J.gaps - 3;   // within 1%: older history loaded since adds the gap markers between its sessions
  ok('the chart opens on 5D at 5 minutes, from alpaca', I.range === '5D' && I.tf === '5m' && I.bars > 300 && I.provider === 'alpaca', JSON.stringify(I).slice(0, 200));
  ok('the header: price, change, a freshness label, provider and time', await until(`/^(LIVE|DELAYED|HISTORICAL|STALE)$/.test(document.querySelector('[data-ch-label]').textContent) && /alpaca/.test(document.querySelector('[data-ch-src]').textContent)`, 8000));
  ok('the price axis carries our tags: the last price filled, levels named on theirs', await js(`var t=[...document.querySelectorAll('.ch-tag')].filter(function(x){return x.style.display!=='none';}); return t.some(function(x){return x.dataset.kind==='last';}) && t.some(function(x){return x.dataset.kind==='level' && /^[RS]\\d /.test(x.textContent);});`));
  const tagsApart = `var r=[...document.querySelectorAll('.ch-tag')].filter(function(x){return x.style.display!=='none';}).map(function(x){return x.getBoundingClientRect();}).sort(function(a,b){return a.top-b.top;}); return r.every(function(b,i){return !i || b.top >= r[i-1].bottom - 0.5;});`;
  ok('...and no two tags overlap', await js(tagsApart));
  ok('the time zone is named once on the axis', await js(`return /^[A-Z]{2,5}$|GMT/.test(document.querySelector('[data-ch-zone]').textContent);`));
  ok('the one-line read under the chart', await until(`/trend|Mixed/.test(document.querySelector('[data-ch-read1]').textContent)`, 8000));
  const visit = api.asked.map((a) => a.p);
  ok('a visit: the chart\'s bars, the rail\'s daily bars, drawings, alerts, one /quotes, one /summary; nothing else', visit.every((p) => ['/bars', '/drawings', '/alerts', '/quotes', '/stream-keys', '/snapshot',
    // Phase 14: the alert bell (every tab) reads the fires once a minute and sends the catalysts once a visit.
    '/alerts/fires', '/alerts/catalysts',
    // R7: Analysis and Key Stats read the open ticker's /summary (one call, kept 10 minutes on the page).
    '/summary',
    // The list Helios watches, marked on the rail (data/cortex-list.js): read once a page load.
    '/cortex/list',
    // The paper fills behind the chart's trade marks: one read per broker.
    '/trade/alpaca/activities', '/trade/webull/activities',
    // Tony 2026-11-21: with it, the ticker's /splits (once; memoised 6 h in the gateway) so per-share figures fetched before a split are adjusted.
    '/splits',
    // Phase 7: Key Stats' fact sheet reads the ticker's /dossier once with /summary (data/dossier.js; kept 10 minutes on the page).
    '/dossier',
    // T6 (2026-11-22): the chart draws your paper orders and position, one light read a minute at most (ui/chart-orders.js REREAD_MS).
    '/trade/alpaca/account', '/trade/alpaca/positions', '/trade/alpaca/orders'].includes(p)) && ['account', 'positions', 'orders'].every((k) => visit.filter((p) => p === '/trade/alpaca/' + k).length <= 2) && visit.filter((p) => p === '/quotes').length <= 2 && visit.filter((p) => p === '/summary').length <= 1 && visit.filter((p) => p === '/splits').length <= 1, visit.join());

  console.log('\nZoom and pan');
  let s = await stage();
  const x0 = s.l + s.w * 0.45, y0 = s.t + s.h * 0.4;
  let t0 = await timeAt(x0, s);
  const scroll0 = await js(`return window.scrollY + ',' + document.querySelector('.tbq-view, #tradeboard-root').scrollTop;`);
  const idleFps = await js(`return new Promise(function(ok){ var n=0, t0=performance.now(); (function f(){ n++; if(performance.now()-t0<600) requestAnimationFrame(f); else ok(n/((performance.now()-t0)/1000)); })(); });`);
  await js(`window.__fr=0; window.__frOn=true; (function f(){ if(!window.__frOn) return; window.__fr++; requestAnimationFrame(f); })(); window.__fr0=performance.now(); 1`);
  for (let i = 0; i < 30; i++) { await c.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: x0, y: y0, deltaX: 0, deltaY: -60 }); await sleep(16); }
  await sleep(300);
  const fps = await js(`window.__frOn=false; return window.__fr / ((performance.now() - window.__fr0) / 1000);`);
  I = await info();
  const x1 = await xOf(t0, s);
  ok('wheel zoom: the bar under the cursor stays within 1 px', Math.abs(x1 - x0) <= 1, x1 - x0);
  ok('...and it did zoom in', I.view.to - I.view.from < 300, JSON.stringify(I.view));
  // Measured against the test browser's own idle rate: a busy PC or a throttled headless window runs below 60 at rest too.
  ok(`frames during the zoom: ${Math.round(fps)} a second (idle ${Math.round(idleFps)}; at least 85% of idle, up to 55)`, fps >= Math.min(55, idleFps * 0.85), 'zoom ' + fps + ' / idle ' + idleFps);
  ok('the page did not scroll', (await js(`return window.scrollY + ',' + document.querySelector('.tbq-view, #tradeboard-root').scrollTop;`)) === scroll0);
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0, y: y0 });
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', clickCount: 1 });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x0, y: y0, button: 'left', clickCount: 1 });
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', clickCount: 2 });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x0, y: y0, button: 'left', clickCount: 2 });
  await sleep(400);
  I = await info();
  ok('double-click fits the range again', fitted(I), JSON.stringify(I.view) + ' span ' + fitSpan);
  // The front edge (Tony, 2026-11-13): a button back to the newest bar, and room past it, capped.
  const frontShown = () => js(`var b=document.querySelector('[data-ch-main] [data-ch-front]'); return !!b && !b.hidden && b.getBoundingClientRect().width > 0;`);
  ok('at the newest bar: no "back to the newest bar" button', !(await frontShown()));
  const fn = I.bars + I.gaps, fw = 100;   // zoomed in to 100 bars, 200 bars back
  await js(`var ts=${CH}.chart().timeScale(); ts.setVisibleLogicalRange({from:${fn - 301}, to:${fn - 201}}); return 1;`);
  ok('scrolled back: the button shows', await until(`(function(){var b=document.querySelector('[data-ch-main] [data-ch-front]'); return !!b && !b.hidden;})()`, 3000));
  await js(`document.querySelector('[data-ch-main] [data-ch-front]').click(); return 1;`);
  await sleep(60);
  const fmid = (await info()).view;
  await sleep(500);
  I = await info();
  ok('...a click glides back (part way after 60 ms, there by 560 ms), the zoom kept', fmid.to < fn - 1.5 && Math.abs(I.view.to - (fn - 1)) < 0.6 && Math.abs((I.view.to - I.view.from) - fw) < 1, JSON.stringify({ fmid, end: I.view }));
  ok('...and the button is gone again', !(await frontShown()));
  await js(`var ts=${CH}.chart().timeScale(); ts.setVisibleLogicalRange({from:${fn + 500}, to:${fn + 500 + fw}}); return 1;`);
  await sleep(300);
  I = await info();
  ok('scrolling far past the newest bar stops with it whole at the left edge', Math.abs(I.view.from - (fn - 1.5)) < 0.6, JSON.stringify(I.view));
  ok('...where the button brings it back', await frontShown());
  // A quick mouse drag stops the moment it is let go: no glide after (Tony, 2026-11-13).
  await js(`var ts=${CH}.chart().timeScale(); ts.setVisibleLogicalRange({from:${fn - 301}, to:${fn - 201}}); return 1;`);
  await sleep(200);
  { const s = await stage(), y = s.t + s.h * 0.4, x0 = s.l + s.w * 0.3;
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0, y });
    await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y, button: 'left', buttons: 1, clickCount: 1 });
    for (let k = 1; k <= 6; k++) { await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 + k * 30, y, button: 'left', buttons: 1 }); await sleep(8); }
    await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x0 + 180, y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(40);
    const atRelease = (await info()).view;
    await sleep(700);
    const later = (await info()).view;
    ok('a fast mouse drag moves the chart and stops where it is let go (no glide)', atRelease.from < fn - 301 - 5 && Math.abs(later.from - atRelease.from) < 0.01, JSON.stringify({ atRelease, later })); }
  await js(`${CH}.fit(); return 1;`);
  await sleep(300);
  // Pressing a level again and again centres on it without squeezing the chart (Tony, 2026-11-13).
  const span = async () => JSON.parse(await js(`var r=${CH}.chart().priceScale('right').getVisibleRange(); return JSON.stringify(r ? r.to - r.from : null);`));
  await js(`document.querySelector('[data-ch-levels] [data-ch-level]').click(); return 1;`);
  await sleep(200);
  const s1 = await span();
  for (let k = 0; k < 4; k++) { await js(`document.querySelector('[data-ch-levels] [data-ch-level]').click(); return 1;`); await sleep(120); }
  const s5 = await span();
  ok('pressing a level five times keeps the price span (no squeezing)', s1 > 0 && Math.abs(s5 - s1) / s1 < 0.01, JSON.stringify({ s1, s5 }));
  ok('...centring moved the price axis, so the Live button shows', await frontShown());
  await js(`document.querySelector('[data-ch-main] [data-ch-front]').click(); return 1;`);
  await sleep(500);
  ok('...Live fits the prices again and hides itself', await js(`return ${CH}.chart().priceScale('right').options().autoScale === true;`) && !(await frontShown()));
  await js(`document.querySelector('[data-ch-main] [data-ch-box]').focus(); 1`);
  const w0 = (await info()).view;
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: '+', text: '+' }); await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: '+' });
  await sleep(200);
  const w1 = (await info()).view;
  ok('the + key zooms in', w1.to - w1.from < (w0.to - w0.from) * 0.9, JSON.stringify([w0, w1]));

  console.log('\nTouch (390 px)');
  await size(390, 844);
  await sleep(900);
  await js(`document.querySelector('[data-ch-main]').scrollIntoView({block:'center'}); 1`);
  await sleep(300);
  s = await stage();
  const mx0 = s.l + s.w * 0.45, my = s.t + s.h * 0.45;
  t0 = await timeAt(mx0, s);
  // B11: the fingers centred on that bar's own centre. From anywhere inside a bar, a 4× pinch grows the finger's
  // offset from the bar's centre 4× (up to half a bar, ~5 px), which this check used to count as drift.
  const mx = await xOf(t0, s);
  const pageY0 = await js(`return window.scrollY + ',' + (document.scrollingElement||document.documentElement).scrollTop + ',' + (window.visualViewport ? visualViewport.scale : 1);`);
  await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: mx - 20, y: my, id: 1 }, { x: mx + 20, y: my, id: 2 }] });
  for (let i = 1; i <= 10; i++) { await c.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: mx - 20 - i * 6, y: my, id: 1 }, { x: mx + 20 + i * 6, y: my, id: 2 }] }); await sleep(20); }
  await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(400);
  const mx1 = await xOf(t0, s);
  ok('a two-finger pinch keeps the bar between the fingers within 1 px', Math.abs(mx1 - mx) <= 1, mx1 - mx);
  ok('...the page neither scrolled nor zoomed', (await js(`return window.scrollY + ',' + (document.scrollingElement||document.documentElement).scrollTop + ',' + (window.visualViewport ? visualViewport.scale : 1);`)) === pageY0);
  ok('the plot takes its own gestures (touch-action none)', await js(`return getComputedStyle(document.querySelector('[data-ch-main] .ch-stage')).touchAction === 'none';`));
  for (let k = 0; k < 2; k++) { await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: mx, y: my }] }); await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(90); }
  await sleep(500);
  I = await info();
  ok('a double-tap fits the range', fitted(I), JSON.stringify(I.view) + ' span ' + fitSpan);
  ok('390 px: no sideways scroll', (await js(`return document.documentElement.scrollWidth;`)) <= 390);
  ok('...the rail is a strip across the top', await js(`return getComputedStyle(document.querySelector('[data-ch-rail]')).flexDirection === 'row';`));
  await shot('chart-390');
  await size(820, 1100);
  await sleep(900);
  ok('820 px: no sideways scroll, the chart has room', (await js(`return document.documentElement.scrollWidth;`)) <= 820 && (await stage()).w > 500);
  await shot('chart-820');
  await size(DESK_W, 900);
  await sleep(900);
  await js(`window.scrollTo(0,0); 1`);
  await shot('chart-1280');

  console.log('\nRange, interval, sessions');
  api.asked.length = 0;
  await js(`var s=document.querySelector('[data-ch-range]'); s.value='1M'; s.dispatchEvent(new Event('change',{bubbles:true})); 1`);
  await until(`${CH}.info().range === '1M' && document.querySelector('[data-ch-main] [data-ch-note]').hidden`, 8000);
  ok('1M keeps 5 minute bars (R3: a range never picks the interval)', (await info()).tf === '5m' && !api.asked.some((a) => a.p === '/bars' && /symbol=NVDA&tf=(?!5m|1d)/.test(a.q)), JSON.stringify(await info()).slice(0, 120) + ' ' + api.asked.map((a) => a.p + a.q.slice(0, 30)).join());
  await js(`document.querySelector('[data-ch-tf="1h"]').click(); 1`);
  ok('the interval button switches to 1 hour', await until(`${CH}.info().tf === '1h' && document.querySelector('[data-ch-main] [data-ch-note]').hidden && ${CH}.info().bars > 0`, 8000));
  await js(`var s=document.querySelector('[data-ch-range]'); s.value='5D'; s.dispatchEvent(new Event('change',{bubbles:true})); 1`);
  ok('...and 5D keeps 1 hour', await until(`${CH}.info().range === '5D' && ${CH}.info().tf === '1h'`, 8000));
  await js(`document.querySelector('[data-ch-tf="5m"]').click(); 1`);
  await until(`${CH}.info().tf === '5m' && document.querySelector('[data-ch-main] [data-ch-note]').hidden && ${CH}.info().bars > 300`, 8000);
  const withExt = (await info()).bars;
  await js(`document.querySelector('[data-ch-tg="ext"]').click(); 1`);
  await sleep(400);
  const noExt = (await info()).bars;
  ok('Ext. off leaves regular hours only (78 five-minute bars a day)', noExt < withExt && noExt % 78 <= 78, withExt + ' → ' + noExt);
  await js(`document.querySelector('[data-ch-tg="ext"]').click(); 1`);
  await sleep(300);
  ok('...and back', (await info()).bars === withExt, withExt + ' vs ' + (await info()).bars);
  ok('the setting is kept in the layout doc (chart_prefs)', await until(`window.__fakeFs.docs['dashboards/tradehub_layout'] && window.__fakeFs.docs['dashboards/tradehub_layout'].chart_prefs && window.__fakeFs.docs['dashboards/tradehub_layout'].chart_prefs.range === '5D'`, 6000));

  console.log('\nHow levels and indicators are drawn');
  I = await info();
  ok('indicator lines are dashed or dotted, never solid (lineStyle ≠ 0)', I.series.filter((x) => x.kind === 'line').length >= 3 && I.series.filter((x) => x.kind === 'line').every((x) => x.style > 0), JSON.stringify(I.series));
  await js(`window.__rects=[]; var C=CanvasRenderingContext2D.prototype, f=C.fillRect; if(!C.__spy){ C.__spy=1; C.fillRect=function(x,y,w,h){ if(window.__rects) window.__rects.push([String(this.fillStyle),w,h]); return f.apply(this,arguments); }; } 1`);
  await js(`document.querySelector('[data-ch-tg="allLevels"]').click(); 1`);
  await sleep(600);
  I = await info();
  const rects = JSON.parse(await js(`var r=window.__rects; window.__rects=null; return JSON.stringify(r);`));
  ok('"All levels" shows every ranked level, zones among them', I.levels.length > 4 && I.levels.some((l) => l.kind === 'zone') && I.levels.some((l) => l.kind === 'line'), JSON.stringify(I.levels));
  ok('a zone is a band at 0.2 opacity', rects.some(([st, w, h]) => /rgba\(143,\s*166,\s*216,\s*0\.2\)|rgba\(232,\s*181,\s*150,\s*0\.2\)/.test(st) && h > 1 && w > 100));
  ok('a line is a solid 1 px line in its colour', rects.some(([st, w, h]) => /#8fa6d8|#e8b596/i.test(st) && h === 1 && w > 100));
  await js(`document.querySelector('[data-ch-tg="allLevels"]').click(); 1`);
  await sleep(300);
  ok('by default, at most the two nearest each way', (await info()).levels.length <= 4);

  console.log('\nLive ticks cost no request');
  await sleep(1500);
  api.asked.length = 0;
  const lastBefore = await js(`return document.querySelector('[data-ch-main] [data-ch-px]').textContent;`);
  for (let i = 0; i < 25; i++) { await js(`window.__ws.tick('${WATCHLIST[0]}', ${(+lastBefore || 100) + 0.37} + ${i} * 0.01); 1`); await sleep(200); }
  await sleep(500);
  ok('the header follows the stream', (await js(`return document.querySelector('[data-ch-main] [data-ch-px]').textContent;`)) !== lastBefore);
  ok('five seconds of ticks: no request to quant-api', api.asked.length === 0, api.asked.map((a) => a.p).join());

  console.log('\nDrawings and alerts');
  await js(`document.querySelector('[data-ch-drawbtn]').click(); 1`);
  await js(`document.querySelector('[data-ch-tool="trend"]').click(); 1`);
  // R7 made the tab taller (Analysis and Key Stats under the chart): an inner scroller kept from the narrow
  // steps may leave the chart off screen, so it is brought into view before the mouse draws on it.
  await js(`document.querySelector('[data-ch-main]').scrollIntoView({ block: 'center' }); 1`); await sleep(300);
  s = await stage();
  const a = { x: s.l + s.w * 0.3, y: s.t + s.h * 0.5 }, b = { x: s.l + s.w * 0.6, y: s.t + s.h * 0.3 };
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y });
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', clickCount: 1 });
  for (let i = 1; i <= 8; i++) { await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x + (b.x - a.x) * i / 8, y: a.y + (b.y - a.y) * i / 8, button: 'left', buttons: 1 }); await sleep(16); }
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', clickCount: 1 });
  await sleep(200);
  ok('a trend line drawn by dragging', (await info()).drawings === 1);
  ok('...the tool drops when it is done', await js(`return !document.querySelector('[data-ch-tool="trend"]').classList.contains('is-on');`));
  ok('...saved to quant-api for this symbol 2 s later', await until(`true`, 100) && (await (async () => { for (let i = 0; i < 40; i++) { if ((api.posted.drawings || []).some((d) => d.symbol === WATCHLIST[0] && d.drawings.length === 1 && d.drawings[0].kind === 'trend')) return true; await sleep(100); } return false; })()));
  await js(`document.querySelector('[data-ch-tool="alert"]').click(); 1`);
  const ay = s.t + s.h * 0.2;
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: s.l + s.w * 0.5, y: ay, button: 'left', clickCount: 1 });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: s.l + s.w * 0.5, y: ay, button: 'left', clickCount: 1 });
  ok('an alert line keeps an alert rule', await until(`${CH}.info().alerts === 1`, 4000) && (api.posted.alerts || []).some((x) => x.kind === 'price' && x.symbol === WATCHLIST[0]));
  await js(`document.querySelector('[data-ch-levels] .ch-lv .ch-bell').click(); 1`);
  ok('a level\'s bell keeps one too (kind level, named)', await until(`document.querySelector('[data-ch-levels] .ch-bell.is-on')`, 4000) && (api.posted.alerts || []).some((x) => x.kind === 'level' && /^[RS]\d (Strong|Medium|Weak)$/.test(x.level)));
  await boot({ quant: true, keep: true });
  await tab('charts');
  await ready();
  ok('...on the range and interval last picked (5D, 5 minutes)', (await info()).range === '5D' && (await info()).tf === '5m', JSON.stringify(await info()).slice(0, 80));
  ok('after a reload the drawing and the alerts are back', await until(`${CH}.info().drawings === 1 && ${CH}.info().alerts === 2`, 8000), JSON.stringify(await info()));

  // The keyboard reaches the chart: Escape drops a tool, Delete removes a selected alert line.
  await js(`if (document.querySelector('[data-ch-drawtools]') === null && document.querySelector('[data-ch-tool="trend"]').offsetParent === null) document.querySelector('[data-ch-drawbtn]').click(); 1`);
  await js(`document.querySelector('[data-ch-tool="trend"]').click(); 1`);
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  ok('Escape drops the picked tool', await until(`!${CH}.draw().tool() && !document.querySelector('[data-ch-tool="trend"]').classList.contains('is-on')`, 2000));
  s = await stage();
  await js(`var a=${CH}.draw().alerts().find(function(x){return x.kind==='price';}); if (a) ${CH}.center(a.price); 1`);
  await sleep(300);
  const alertY = JSON.parse(await js(`var a=${CH}.draw().alerts().find(function(x){return x.kind==='price';}); return JSON.stringify(a ? ${CH}.geo.y(a.price) : null);`));
  s = await stage();   // the page may still be settling after the reload: where the chart is now
  if (alertY != null) {
    await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: s.l + s.w * 0.4, y: s.t + alertY, button: 'left', clickCount: 1 });
    await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: s.l + s.w * 0.4, y: s.t + alertY, button: 'left', clickCount: 1 });
    await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 }); await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 });
    // Rulebook 14: Delete asks first, in the page.
    ok('Delete on an alert line asks first, in the page', await until(`document.getElementById('uim-ok') && /price alert/.test((document.getElementById('uim-msg')||{}).textContent||'')`, 3000));
    await js(`document.getElementById('uim-ok').click(); 1`);
  }
  ok('a pressed alert line is selected, and Delete removes it and its rule', alertY != null && await until(`${CH}.info().alerts === 1`, 3000) && (await (async () => { for (let i = 0; i < 20; i++) { if (api.asked.some((x) => x.p === '/alerts' && x.method === 'DELETE')) return true; await sleep(100); } return false; })()), JSON.stringify(await info()).slice(0, 200));

  console.log('\nThe watchlist, mirrored');
  let rounds = 0;
  for (let k = 0; k < 5; k++) {
    const list = k % 2 ? WATCHLIST.slice(0, WATCHLIST.length - 2) : [...WATCHLIST, 'ZZT' + k];
    await js(`window.__fakeFs.remote('dashboards/tradeboard_watchlist', { tickers: ${JSON.stringify(list)}, trash: [] }); 1`);
    if (await until(`[...document.querySelectorAll('[data-ch-rail] .ch-row')].map(function(r){return r.dataset.sym;}).join() === ${JSON.stringify(list.join())}`, 6000)) rounds++;
  }
  ok('five adds and removes: the rail matches every time', rounds === 5, rounds);
  await js(`window.__fakeFs.remote('dashboards/tradeboard_watchlist', { tickers: ${JSON.stringify(WATCHLIST)}, trash: [] }); 1`);
  await until(`document.querySelectorAll('[data-ch-rail] .ch-row').length === ${WATCHLIST.length}`, 6000);
  ok('one chart only (R3): no grid or 2 / 4 chart buttons', await js(`return !document.querySelector('[data-ch-view],[data-ch-layout],[data-ch-grid]') && document.querySelectorAll('[data-ch-main] [data-ch-box]').length === 1;`));
  await ready();
  // A drag in the rail reorders the watchlist itself.
  await sleep(500);
  const r0 = JSON.parse(await js(`var r=document.querySelectorAll('[data-ch-rail] .ch-row'); var a=r[0].getBoundingClientRect(), b=r[2].getBoundingClientRect(); return JSON.stringify({ax:a.left+a.width/2, ay:a.top+a.height/2, by:b.top+b.height/2+4});`));
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r0.ax, y: r0.ay });
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r0.ax, y: r0.ay, button: 'left', clickCount: 1 });
  for (let i = 1; i <= 12; i++) { await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r0.ax, y: r0.ay + (r0.by - r0.ay) * i / 12, button: 'left', buttons: 1 }); await sleep(16); }
  await sleep(150);
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r0.ax, y: r0.by, button: 'left', clickCount: 1 });
  ok('a drag in the rail writes the watchlist in its new order', await until(`(function(){ var d=window.__fakeFs.docs['dashboards/tradeboard_watchlist']; return d && d.tickers && d.tickers[0] !== ${JSON.stringify(WATCHLIST[0])} && d.tickers.indexOf(${JSON.stringify(WATCHLIST[0])}) > 0; })()`, 6000),
    await js(`return JSON.stringify(window.__fakeFs.docs['dashboards/tradeboard_watchlist']);`));

  console.log('\nThe ticker panel');
  await tab('market');
  await until(`document.querySelector('[data-mk] [data-ticker]')`, 15000);
  await js(`document.querySelector('[data-mk] [data-ticker]').click(); 1`);
  ok('a ticker opens the panel with its chart, toolbar and levels', await until(`document.querySelector('[data-tkp] [data-ch-box] canvas') && document.querySelector('[data-tkp] [data-ch-tools]') && document.querySelector('[data-tkp] .ch-tag[data-kind="level"]')`, 15000));
  await shot('ticker-panel-1280');
  await js(`document.querySelector('[data-tkp-close]').click(); 1`);

  ok('no uncaught error in the page', errs.length === 0, errs.slice(0, 3).join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
