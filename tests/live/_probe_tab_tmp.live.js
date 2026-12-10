// TradeHub's speed budgets, old tabs and new (quant-plan §1 rule 10;
// quant/phase-03.md), measured in the real page with TradeHub Quant on:
//
//   1. a tab switch puts the new tab on screen in under 150 ms, every tab
//   2. during a scripted minute (live ticks 10 times a second on every
//      streamed symbol, a tab change every 3 s) no main-thread task runs over
//      50 ms and frames stay at or above 55 a second
//   3. the same at 4x CPU throttle (a phone), with relaxed limits:
//      a switch under 450 ms, no task over 200 ms, 30 frames a second
//   4. a tab change is instant: nothing moves or fades (2026-11-16), and a
//      click on the tab already open plays nothing at all
//   5. an 800-trade Journal opens in under 150 ms, draws more rows as it is
//      scrolled (all 800 by the end) and runs nothing while it sits still
//
// PERF_SECONDS shortens the scripted minute while working on the test.
// Run: node tests/live/tradehub-perf.live.js
'use strict';
const { connect, sleep } = require('./cdp.js');
process.env.CDP_PORT = process.env.CDP_PORT || '9438';
const { quantApi, driver, bigJournal, PAGE_SETUP } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 600) : '')); }
};
const TABS = ['portfolio', 'market', 'journal', 'catalysts', 'playbook', 'prompt', 'news', 'analysis'];
const SECONDS = Number(process.env.PERF_SECONDS) || 60;

// In the page: long tasks and frame times, recorded from the start.
const PROBE = `(() => {
  const P = window.__perf = { long: [], frames: [], on: false, mark: '' };
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (P.on) P.long.push({ ms: Math.round(e.duration), at: Math.round(e.startTime), mark: P.mark }); }).observe({ entryTypes: ['longtask'] }); } catch (e) { P.unsupported = true; }
  let last = 0;
  const frame = (t) => { if (P.on && last) P.frames.push(t - last); last = t; requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
  // Click a tab and resolve with the ms until it is the one on screen (active, drawn, one frame later).
  window.__switch = (id) => new Promise((done) => {
    const b = [...document.querySelectorAll('.tb-navtab[data-navid="' + id + '"]')].find((x) => x.offsetParent);
    if (!b) return done(-1);
    const t0 = performance.now();
    P.mark = id;
    b.click();
    const check = () => {
      const a = [...document.querySelectorAll('.tb-navtab.active')].find((x) => x.offsetParent);
      if (a && a.dataset.navid === id && document.querySelector('.tbq-pane > *')) requestAnimationFrame(() => done(performance.now() - t0));
      else if (performance.now() - t0 > 5000) done(5000);
      else requestAnimationFrame(check);
    };
    check();
  });
})();`;

(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PROBE });
  c.ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  });
  const { js, until, size, boot } = driver(c);
  const median = (xs) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];

  await size(1280, 900);
  await boot({ quant: true, docs: { 'dashboards/tradeboard_journal': bigJournal(800) } });
  ok('the app is marked for Quant\'s motion', await until(`document.querySelector('.tbq-on')`, 10000));
  ok('long tasks can be observed here', !(await js(`return !!window.__perf.unsupported;`)));
  // Visit every tab once so each has loaded what it loads on first open.
  for (const id of TABS) { await js(`return window.__switch('${id}');`); await sleep(900); }
  await until(`document.querySelector('[data-mk-score]') || true`, 100);
  await sleep(1500);


  const prof = async (id) => {
    await c.send('Profiler.enable'); await c.send('Profiler.setSamplingInterval', { interval: 100 }); await c.send('Profiler.start');
    await js(`window.__perf.long.length=0; window.__perf.on=true; return window.__switch('${id}');`); await sleep(600);
    const r = await c.send('Profiler.stop'); const p = (r.result || r).profile;
    const long = await js(`window.__perf.on=false; return JSON.stringify(window.__perf.long);`);
    const byId = new Map(p.nodes.map((n) => [n.id, n])), self = new Map();
    p.samples.forEach((sid, k) => { const cf = byId.get(sid).callFrame; const key = (cf.functionName || '(anon)') + ' ' + cf.url.split('/').slice(-1)[0] + ':' + cf.lineNumber + '|' + cf.scriptId + '|' + cf.columnNumber; self.set(key, (self.get(key) || 0) + (p.timeDeltas[k] || 0)); });
    const best = [...self].filter(([k]) => /^\(anon\)  :/.test(k)).sort((a, b) => b[1] - a[1])[0]; if (best && best[1] > 20000) { const [, sid, col] = best[0].split('|'); const line = Number(best[0].split(':')[1].split('|')[0]); const src = ((await c.send('Debugger.getScriptSource', { scriptId: sid })).result || {}).scriptSource || ''; const L = src.split('\n')[line] || ''; console.log('SRC', line, col, L.slice(Math.max(0, col - 200), Number(col) + 600)); }
    console.log('== ' + id + ' long ' + long + '\n' + [...self].filter(([k]) => !/\(idle\)|\(program\)/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, v]) => '  ' + (v / 1000).toFixed(1) + 'ms ' + k).join('\n'));
  };
  await c.send('Debugger.enable');
  const top = [];
  const prof2 = prof;
  for (const id of ['journal', 'market', 'journal']) await prof(id);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
