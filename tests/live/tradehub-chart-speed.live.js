// TradeHub's charts: speed and memory (Batch 27 "Better charts"; the record is A1-Priv docs/TradeHub/better-charts.md).
// One heavy chart (1 minute, seven indicators, volume), measured in the real page:
//   1. the Charts tab opens; how long a full redraw takes; how long adding one indicator takes
//   2. thirty drags and sixty wheel turns with live ticks: the worst frame, frames a second. `held` = the worst while the
//      button was down; older bars wait for it to come up and then join in one frame (ui/chart-older.js), counted apart
//   3. eight seconds of fifty ticks a second with nobody touching it
//   4. idle, no ticks: how many times anything is painted
//   5. the chart window opened and closed SPEED_OPENS times: heap, nodes and listeners come back
//   6. a four-chart workspace under live ticks
// The browser here draws without a graphics card, so frames a second are far below a real screen's: compare two runs
// (a frame can wait 150 ms for that drawing with the page itself free, so live ticks are judged by the page's own tasks)
// with each other, by the script time (`scriptPct`) and the redraw times first.
// SPEED_OUT=file.json keeps the numbers. Run it ALONE (nothing else using the PC), on its own CDP_PORT.
// Run: CDP_PORT=94xx node tests/live/tradehub-chart-speed.live.js
'use strict';
const fs = require('fs');
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); } };
const OPENS = Number(process.env.SPEED_OPENS) || 50;
const CH = "document.querySelector('[data-charts]').__charts.active()";
const HEAVY = [{ type: 'vwap' }, { type: 'ema', n: 9 }, { type: 'ema', n: 21 }, { type: 'boll' }, { type: 'rsi' }, { type: 'macd' }, { type: 'atr' }];
const PROBE = `(() => {
  const P = window.__sp = { frames: [], long: [], paints: 0, on: false };
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (P.on) P.long.push(Math.round(e.duration)); }).observe({ entryTypes: ['longtask'] }); } catch (e) {}
  P.count = () => { for (const k of ['clearRect', 'fillRect', 'stroke', 'fill', 'drawImage']) { const f = CanvasRenderingContext2D.prototype[k]; CanvasRenderingContext2D.prototype[k] = function () { P.paints++; return f.apply(this, arguments); }; } };
  let last = 0, down = false, was = false; addEventListener('pointerdown', () => { down = true; }, true); addEventListener('pointerup', () => { down = false; was = false; }, true);
  const f = (t) => { if (P.on && last) { P.frames.push(t - last); if (was && down) P.held = Math.max(P.held, Math.round(t - last)); } was = down; last = t; requestAnimationFrame(f); }; requestAnimationFrame(f);
  P.start = () => { P.frames.length = P.long.length = P.held = 0; P.on = true; };
  P.stop = () => { P.on = false; const x = P.frames.slice().sort((a, b) => a - b), n = x.length, sum = x.reduce((a, b) => a + b, 0); return { fps: +(1000 * n / sum).toFixed(1), p95: Math.round(x[Math.floor(n * 0.95)] || 0), worst: Math.round(x[n - 1] || 0), held: P.held, over34: x.filter((v) => v > 34).length, long: P.long.length, worstTask: Math.max(0, ...P.long), paints: P.paints }; };

})();`;

(async () => {
  const api = quantApi(), c = await connect({ mock: api.mock }), errs = [], out = {};
  await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Performance.enable'); await c.send('HeapProfiler.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP }); await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PROBE });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot, tab } = driver(c);
  const jj = async (e) => JSON.parse(await js(e));
  const mouse = (type, x, y, o = {}) => c.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', ...o });
  const busy = async () => { const m = (await c.send('Performance.getMetrics')).result.metrics; return ['ScriptDuration', 'TaskDuration', 'Timestamp'].map((k) => m.find((x) => x.name === k).value); };
  const share = (a, b) => ({ scriptPct: Math.round(100 * (b[0] - a[0]) / (b[2] - a[2])), busyPct: Math.round(100 * (b[1] - a[1]) / (b[2] - a[2])) });
  const metrics = async () => {
    for (let i = 0; i < 3; i++) { await c.send('HeapProfiler.collectGarbage'); await sleep(200); }
    const m = (await c.send('Performance.getMetrics')).result.metrics, g = (k) => (m.find((x) => x.name === k) || {}).value || 0;
    return { heapMB: +(g('JSHeapUsedSize') / 1048576).toFixed(1), nodes: g('Nodes'), listeners: g('JSEventListeners') };
  };

  await size(1440, 900); await boot({ quant: true });
  const t0 = Date.now(); await tab('charts');
  await until(`document.querySelector('[data-charts]') && ${CH} && ${CH}.info().bars > 0`, 20000);
  out.openMs = Date.now() - t0; await sleep(1500);

  console.log('\n1. Redraws');
  await js(`${CH}.set({ range: '5D', tf: '1m', indicators: ${JSON.stringify(HEAVY)} }); 1`);
  await until(`${CH}.info().ready && ${CH}.info().tf === '1m' && ${CH}.info().bars > 1000`, 20000); await sleep(1500);
  out.bars = await js(`return ${CH}.info().bars;`);
  const timed = (a, b) => jj(`const c = ${CH}, ms = [], two = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    for (let i = 0; i < 16; i++) { const t = performance.now(); c.set(i % 2 ? ${b} : ${a}); ms.push(performance.now() - t); await two(); }
    ms.splice(0, 2); ms.sort((x, y) => x - y); return JSON.stringify({ median: +ms[7].toFixed(1), worst: +ms[13].toFixed(1) });`);
  out.redraw = await timed(`{ volume: false }`, `{ volume: true }`);
  out.addOne = await timed(`{ indicators: ${JSON.stringify([...HEAVY, { type: 'sma', n: 50 }])} }`, `{ indicators: ${JSON.stringify(HEAVY)} }`);
  console.log('    ' + JSON.stringify({ openMs: out.openMs, bars: out.bars, redraw: out.redraw, addOne: out.addOne }));

  console.log('\n2. Pan and zoom under live ticks');
  const b = await jj(`const b = document.querySelector('[data-ch-main] .ch-stage').getBoundingClientRect(); return JSON.stringify({ l: b.left, t: b.top, w: b.width, h: b.height });`);
  const y = b.t + b.h * 0.3;
  await js(`window.__ws.auto(100); window.__sp.start(); 1`); let was = await busy();
  for (let k = 0; k < 30; k++) {
    const back = k % 3 !== 2, x0 = b.l + b.w * (back ? 0.2 : 0.7), dx = b.w * (back ? 0.5 : -0.5);
    await mouse('mouseMoved', x0, y); await mouse('mousePressed', x0, y, { buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 10; i++) { await mouse('mouseMoved', x0 + dx * i / 10, y, { buttons: 1 }); await sleep(12); }
    await mouse('mouseReleased', x0 + dx, y, { buttons: 0, clickCount: 1 }); await sleep(120);
  }
  for (let k = 0; k < 60; k++) { await mouse('mouseWheel', b.l + b.w * 0.5, y, { deltaX: 0, deltaY: k % 20 < 10 ? -120 : 120 }); await sleep(30); }
  out.pan = await jj(`return JSON.stringify(window.__sp.stop());`); Object.assign(out.pan, share(was, await busy())); out.barsAfter = await js(`return ${CH}.info().bars;`);
  console.log('    ' + JSON.stringify(out.pan));
  ok('no drag stalls a frame past 100 ms', out.pan.held > 0 && out.pan.held <= 100, out.pan.held);
  ok('older bars join within half a second, after the button is up', out.pan.worst <= 500, out.pan.worst);

  console.log('\n3. Live ticks, nobody touching it');
  await js(`${CH}.fit(); window.__ws.auto(20); window.__sp.start(); 1`); was = await busy(); await sleep(8000);
  out.ticks = await jj(`return JSON.stringify(window.__sp.stop());`); Object.assign(out.ticks, share(was, await busy())); console.log('    ' + JSON.stringify(out.ticks));
  ok('live ticks never hold the page past 100 ms', out.ticks.worstTask <= 100, out.ticks.worstTask);

  console.log('\n4. Idle');
  await js(`window.__ws.auto(0); 1`); await sleep(6500); await js(`window.__sp.count(); window.__sp.start(); 1`); await sleep(4000);
  out.idle = await jj(`return JSON.stringify(window.__sp.stop());`); console.log('    paints: ' + out.idle.paints);
  ok('an idle chart draws nothing', out.idle.paints === 0, out.idle.paints);

  console.log('\n5. The chart window, opened and closed ' + OPENS + ' times');
  await tab('market'); await sleep(800);
  const W = `document.querySelector('.cpw-scrim[data-cpw="NVDA"]')`;
  const once = async () => {
    await js(`window.tbOpenChart('NVDA'); 1`); await until(`${W} && ${W}.querySelector('.ch-cell canvas')`, 8000); await sleep(60);
    await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await until(`!${W}`, 4000);
  };
  for (let i = 0; i < 4; i++) await once(); await sleep(1500);
  out.memBefore = await metrics(); for (let i = 0; i < OPENS; i++) await once(); await sleep(1500); out.memAfter = await metrics();
  console.log('    ' + JSON.stringify(out.memBefore) + ' -> ' + JSON.stringify(out.memAfter));
  ok('the heap comes back (within 5 MB)', out.memAfter.heapMB - out.memBefore.heapMB < 5, JSON.stringify([out.memBefore, out.memAfter]));
  ok('nodes and listeners come back', out.memAfter.nodes - out.memBefore.nodes < 400 && out.memAfter.listeners - out.memBefore.listeners < 40, JSON.stringify([out.memBefore, out.memAfter]));

  console.log('\n6. Four charts in a workspace');
  await tab('charts'); await sleep(500);
  await js(`const r = (await import('./TradeHub/iris/actions.js')).createActions(); await r.run('workspaces.create', { name: 'Speed' }); await r.run('workspaces.addCharts', { symbols: 'NVDA,AMD,AAPL,MSFT' }); 1`);
  await until(`document.querySelectorAll('[data-cw-workspace] .ch-cell canvas, [data-cw-workspace] .ch canvas').length >= 8`, 15000); await sleep(2500);
  await js(`window.__ws.auto(100); window.__sp.start(); 1`); await sleep(8000);
  out.four = await jj(`const r = window.__sp.stop(); window.__ws.auto(0); return JSON.stringify(r);`); console.log('    ' + JSON.stringify(out.four));
  out.fourMem = await metrics(); console.log('    ' + JSON.stringify(out.fourMem));
  ok('four live charts never hold a frame past 100 ms', out.four.worst <= 100, out.four.worst);
  ok('no page errors', errs.length === 0, errs.join(' | '));

  if (process.env.SPEED_OUT) fs.writeFileSync(process.env.SPEED_OUT, JSON.stringify(out, null, 1));
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
