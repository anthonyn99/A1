// Iris I12 (A1-Priv docs/TradeHub/iris.md): Iris left open a long time (rulebook 22). Live ticks 10 times a second,
// a tab change every few seconds, and every cycle the dock opens, Claude answers a question (in blocks, played by the
// mock relay, quant-mock.js state.iris; every third cycle with the PC off, said plainly), an action runs
// and is undone, a new conversation starts and the dock closes. Every SAMPLE_MIN minutes, on the same tab with the
// dock closed, it forces a garbage collection and records the JS heap, DOM nodes and listeners. Passes when the
// heap after GC ends within 10% of the first sample after warm-up, nodes and listeners stay within 10%, and no
// page error was thrown.
// IRIS_SOAK_MIN (default 20) sets the length, SAMPLE_MIN (default 5) the sampling, WARM_MIN (default 3) the warm-up.
// Run: CDP_PORT=93xx node tests/live/tradehub-iris-soak.live.js
'use strict';
process.env.CDP_PORT = process.env.CDP_PORT || '9455';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 600) : '')); }
};
const TABS = ['portfolio', 'market', 'journal', 'catalysts', 'news', 'charts', 'scanner'];
const MIN = Number(process.env.IRIS_SOAK_MIN) || 20;
const SAMPLE = Number(process.env.SAMPLE_MIN) || 5;
const WARM = Number(process.env.WARM_MIN) || 3;
const QUESTIONS = ['Is NVDA a buy here?', 'What is the market doing?', 'How do semis look?', 'Debrief me'];
const BLOCKS = 'VERDICT: WATCH. Semis lead [F1].\nWHY: Three things:\n- semis led [F1]\n- software lagged [F1]\nMETRIC: Regime | Constructive [F1]\nSTATUS: Breadth | good\n| Group | Read |\n| Semis | Leading [F1] |\n| Software | Lagging [F1] |\nMORE: Detail\nBreadth held [F1].\nRISK: A reversal [F1].\nWATCH: Breadth [F1].';

(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Performance.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP + `;window.__go=function(id){var b=[...document.querySelectorAll('.tb-navtab[data-navid="'+id+'"]')].find(function(x){return x.offsetParent;}); if(b) b.click();};` });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot } = driver(c);
  await size(1400, 950);
  await boot({ quant: true });
  ok('the app is up with Quant on', await until(`document.querySelector('.tbq-on')`, 10000));
  await js(`import('./TradeHub/iris/app.js').then(function(m){ window.__tbNeoApp = m.getNeoApp(); }); 1`);
  await until(`window.__tbNeoApp && window.__tbNeoApp.session`, 8000);
  await js(`window.__ws && window.__ws.auto(100); 1`);

  let i = 0, cycles = 0, answered = 0;
  const cycle = async () => {
    await js(`window.__go('${TABS[i++ % TABS.length]}'); 1`); await sleep(1500);
    await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true})); 1`);
    await until(`document.querySelector('[data-nq-dock]') && !document.querySelector('[data-nq-dock]').hidden`, 5000);
    if (cycles % 3 !== 2) api.state.iris.plan.push([{ type: 'text', text: BLOCKS.slice(0, 40) }, { type: 'done', ok: true, text: BLOCKS }]);
    const before = await js(`return document.querySelectorAll('[data-nq-a]').length;`);
    await js(`var i=document.querySelector('[data-nq-dock] [data-nq-input]'); i.value=${JSON.stringify(QUESTIONS[cycles % QUESTIONS.length])}; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true})); 1`);
    if (await until(`(function(){var all=document.querySelectorAll('[data-nq-a]'), a=all[all.length-1]; return all.length > ${before} && a && /done|failed/.test(a.dataset.state);})()`, 15000)) answered++;
    api.state.iris.plan.length = 0;
    // An action and its undo (a view change: no Yes needed).
    await js(`const s = window.__tbNeoApp.session; await s.actions.run('nav.go', { tab: 'market' }, { who: 'tony' }); await s.actions.undo(); return 1;`).catch(() => 0);
    await js(`var b=document.querySelector('[data-nq-dock] [data-nq-new]'); if (b) b.click(); 1`); await sleep(300);
    // The stored history is data Tony made (capped at 500 conversations, 30 days), not a leak: keep the
    // mock's empty so the page's list and search index measure only what the screens hold.
    api.state.convs.length = 0;
    await js(`var x=document.querySelector('[data-nq-close]'); if (x) x.click(); 1`); await sleep(1200);
    cycles++;
  };
  const run = async (ms) => { const end = Date.now() + ms; while (Date.now() < end) await cycle(); };
  const sample = async () => {
    await js(`window.__go('portfolio'); 1`); await sleep(2000);
    await c.send('HeapProfiler.collectGarbage'); await sleep(500); await c.send('HeapProfiler.collectGarbage');
    const r = await c.send('Performance.getMetrics'), m = Object.fromEntries(((r.result || r).metrics || []).map((x) => [x.name, x.value]));
    return { heapMB: +(m.JSHeapUsedSize / 1048576).toFixed(1), nodes: m.Nodes, listeners: m.JSEventListeners };
  };

  const t0 = Date.now();
  await run(WARM * 60_000);
  const samples = [await sample()];
  console.log(`    after ${WARM} min warm-up (${cycles} cycles): ${JSON.stringify(samples[0])}`);
  for (let k = SAMPLE; k <= MIN; k += SAMPLE) {
    await run(SAMPLE * 60_000);
    const s = await sample(); samples.push(s);
    console.log(`    ${k} min: ${JSON.stringify(s)}  (${cycles} cycles, ${answered} answered, ${Math.round((Date.now() - t0) / 60000)} min wall)`);
  }
  await js(`window.__ws && window.__ws.auto(0); 1`);
  const a = samples[0], z = samples[samples.length - 1];
  ok(`Iris answered every cycle (${answered} of ${cycles})`, answered >= cycles - 1, answered + ' of ' + cycles);
  ok(`the heap after GC ends within 10% of where it started (${MIN} min, ${cycles} cycles)`, z.heapMB <= a.heapMB * 1.1, `${a.heapMB} → ${z.heapMB}`);
  ok('DOM nodes stay flat (within 10%)', z.nodes <= a.nodes * 1.1, `${a.nodes} → ${z.nodes}`);
  ok('listeners stay flat (within 10%)', z.listeners <= a.listeners * 1.1, `${a.listeners} → ${z.listeners}`);
  ok('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  c.ws.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
