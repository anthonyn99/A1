// TradeHub Neo Cortex, the leak run (rulebook 22; Batch 11 E10, A1-Priv docs/TradeHub/cortex-evolve.md). A tab left
// open for days must use no more memory than after its first minute: every Neo Cortex sub-tab is visited, the office
// zoomed into the brain and a room and back, the Brain's Content and Sources pills opened, many times over. After
// garbage collection the DOM nodes, event listeners and JS heap must hold level against the first rounds, the office
// keeps at most one WebGL context, and leaving Neo Cortex gives the context back.
//
// Run: node tests/live/tradehub-cortex-leak.live.js   (own CDP_PORT; ROUNDS=<n> for a longer soak, default 12)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
const { BOT, fakeBot } = require('./cortex-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};
const ROUNDS = Math.max(4, Number(process.env.ROUNDS) || 12);

(async () => {
  const api = quantApi(), bot = fakeBot();
  const base = api.mock.handle.bind(api.mock);
  const mock = { ...api.mock, patterns: [...api.mock.patterns, BOT + '/*'], handle: (req) => (req.url.startsWith(BOT) ? bot.handle(req) : base(req)) };
  const c = await connect({ mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Performance.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: "(function(){ window.__gl={made:0,lost:0}; var g=HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext=function(k){ var x=g.apply(this, arguments); if(x && /webgl/i.test(k) && !this.__glc){ this.__glc=1; window.__gl.made++; var e=x.getExtension && x.getExtension('WEBGL_lose_context'); if(e){ var l=e.loseContext.bind(e); e.loseContext=function(){ window.__gl.lost++; return l(); }; } } return x; }; })();" });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot, tab } = driver(c);

  // After a full collection: DOM nodes, JS listeners, heap used, WebGL contexts still held.
  const measure = async () => {
    for (let k = 0; k < 3; k++) { await c.send('HeapProfiler.collectGarbage'); await sleep(150); }
    const r = await c.send('Performance.getMetrics'), m = Object.fromEntries(((r.result || r).metrics || []).map((x) => [x.name, x.value]));
    const gl = await js(`return window.__gl ? window.__gl.made - window.__gl.lost : 0;`);
    return { nodes: m.Nodes, listeners: m.JSEventListeners, docs: m.Documents, heap: Math.round((m.JSHeapUsedSize || 0) / 1024), gl };
  };
  const subs = () => js(`return [...document.querySelectorAll('[data-ncx-sub]')].map(function(x){ return x.dataset.ncxSub; });`);
  const go = async (id) => { await js(`var b=document.querySelector('[data-ncx-sub="${id}"]'); b && b.click(); return 1;`); await until(`!!document.querySelector('[data-ncx-subpage="${id}"]')`, 5000); await sleep(250); };
  const round = async (ids) => {
    for (const id of ids) {
      await go(id);
      if (id === 'desk' && await until(`document.querySelectorAll('[data-ncx-office-room]').length === 8`, 8000)) {
        await js(`document.querySelector('[data-ncx-office-room="brain"]').click(); return 1;`);
        await until(`!!document.querySelector('[data-ncx-office-panel="brain"] [data-ncx-channels]')`, 4000);
        await js(`var g=document.querySelector('[data-ncx-office-goto="research"]'); g && g.click(); return 1;`);
        await until(`globalThis._tbOps && globalThis._tbOps.cortexDesk && globalThis._tbOps.cortexDesk.focused()==='research'`, 4000);
        await js(`var b=document.querySelector('[data-ncx-office-back]'); b && b.click(); return 1;`);
        await until(`globalThis._tbOps.cortexDesk.focused()===null`, 4000);
      }
      if (id === 'brain') {
        for (const pill of ['Content', 'Sources']) {
          await js(`var p=[...document.querySelectorAll('[data-ncx-subpage="brain"] button')].find(function(b){ return b.textContent.trim().indexOf(${JSON.stringify(pill)})===0; }); p && p.click(); return 1;`);
          await sleep(300);
        }
      }
    }
  };

  try {
    console.log('\n1. Warm up (two rounds through every sub-tab), then measure');
    await size(1600, 1000);
    await boot({ quant: true });
    await tab('cortex');
    ok('Neo Cortex opens with its sub-tabs', await until(`document.querySelectorAll('[data-ncx-sub]').length >= 6`, 15000));
    const ids = await subs();
    ok('the round visits every sub-tab, the Desk and the Brain among them', ids.includes('desk') && ids.includes('brain'), ids.join());
    await round(ids); await round(ids);
    const first = await measure();
    console.log('    after 2 rounds: ' + JSON.stringify(first));

    console.log(`\n2. ${ROUNDS} more rounds, then measure again`);
    for (let k = 0; k < ROUNDS; k++) await round(ids);
    const later = await measure();
    console.log(`    after ${ROUNDS + 2} rounds: ` + JSON.stringify(later));
    const grow = (a, b) => (b - a) / Math.max(1, a);
    ok(`DOM nodes hold level (within 5% after ${ROUNDS} more rounds)`, grow(first.nodes, later.nodes) <= 0.05, first.nodes + ' -> ' + later.nodes);
    ok('event listeners hold level (within 5% or 20)', later.listeners - first.listeners <= Math.max(20, first.listeners * 0.05), first.listeners + ' -> ' + later.listeners);
    ok('the JS heap holds level (within 15% or 4 MB)', later.heap - first.heap <= Math.max(4096, first.heap * 0.15), first.heap + ' KB -> ' + later.heap + ' KB');
    ok('no stray documents (frames) pile up', later.docs <= first.docs, first.docs + ' -> ' + later.docs);
    ok('the office holds at most one WebGL context, however often the Desk opens', later.gl <= 1, later.gl);

    console.log('\n3. Leaving Neo Cortex');
    await tab('market'); await sleep(800);
    const gone = await measure();
    console.log('    after leaving: ' + JSON.stringify(gone));
    ok('leaving gives the WebGL context back', gone.gl === 0, gone.gl);
    // Back for two more rounds and out again: the Market tab must come back exactly as heavy, so nothing of Neo Cortex stays.
    await tab('cortex'); await until(`document.querySelectorAll('[data-ncx-sub]').length >= 6`, 15000);
    await round(ids); await round(ids);
    await tab('market'); await sleep(800);
    const again = await measure();
    console.log('    after two more rounds and leaving again: ' + JSON.stringify(again));
    ok('leaving leaves nothing behind: the Market tab\'s nodes and listeners match after more Neo Cortex rounds', Math.abs(again.nodes - gone.nodes) <= Math.max(20, gone.nodes * 0.02) && again.listeners - gone.listeners <= 20, JSON.stringify({ gone, again }));
    ok('no page errors', errs.length === 0, errs.join(' | '));
  } catch (e) { ok('the run finished', false, e.stack); }
  console.log(`\n${pass} passed, ${fail} failed`);
  try { await c.send('Page.navigate', { url: 'about:blank' }); } catch (e) {}
  try { c.ws.close(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})();
