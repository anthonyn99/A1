// Regression for cached Market cards, Iris on Claude answering about offscreen tabs, its navigation, and chart studies.
'use strict';
const assert = require('node:assert/strict');
const { connect } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, CLOCK, FIXTURE } = require('./quant-mock.js');

(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  await c.send('Page.enable');
  await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  const errors = [];
  c.ws.addEventListener('message', (ev) => {
    const event = JSON.parse(ev.data);
    if (event.method === 'Runtime.exceptionThrown') errors.push(event.params.exceptionDetails.text + ': ' + (event.params.exceptionDetails.exception?.description || ''));
  });
  const { boot, size, tab, js, until } = driver(c);
  const dock = "document.querySelector('[data-nq-dock]')";
  const answer = "Array.from(document.querySelectorAll('[data-nq-dock] [data-nq-a]')).at(-1)";
  const send = (q) => js("var i=" + dock + ".querySelector('[data-nq-input]'); i.value=" + JSON.stringify(q) + "; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true})); 1");
  try {
    for (const width of [1504, 1044, 390]) {
      const day = new Date(CLOCK + 86400000).toISOString().slice(0, 10);
      api.state.snapshot = FIXTURE;
      await size(width, 900);
      await boot({ quant: true });
      await tab('portfolio');
      await js("window.dispatchEvent(new CustomEvent('fb-tb-marketcal-remote',{detail:{generatedAt:Date.now(),events:[{name:'Test CPI release',date:" + JSON.stringify(day) + ",kind:'macro',time:'08:30'}]}})); 1");
      await until("document.querySelector('[data-nq-launch]')", 10000);
      await js("if(" + dock + ".hidden) document.querySelector('[data-nq-launch]').click(); 1");
      assert.ok(await until(dock + ".querySelector('[data-nq-input]')", 10000), 'Iris opens');
      // Claude answers (the old fact sheet went 2026-12-23): it reads the Market and the Catalysts through its tools.
      api.state.iris.plan.push([{ type: 'done', ok: true, text: 'The regime is Constructive. Test CPI release is out this morning.' }]);
      await send('What is the market regime and upcoming macros?');
      assert.ok(await until(answer + "?.dataset.state === 'done'", 13000), 'Iris answers');
      assert.ok((api.posted.iris || []).at(-1)?.text?.includes('market regime') || JSON.stringify((api.posted.iris || []).at(-1) || {}).includes('market regime'), 'the question went to Claude');
      assert.ok(['read', 'market', 'catalysts'].every((n) => (api.state.iris.tools || []).includes(n)), 'Claude can read the Market and the Catalysts: ' + JSON.stringify(api.state.iris.tools));
      // Not an instant command: Claude opens the subtab through the nav tool (played here, the way the relay sends it).
      api.state.iris.plan.push([{ type: 'tool_call', id: 'n1', name: 'nav', args: { action: 'section', args: { tab: 'control', name: 'Alerts' } } }, { type: 'wait' }, { type: 'done', ok: true, text: 'Opened Control, Alerts.' }]);
      await send('go to Control -> Alerts');
      assert.ok(await until("document.querySelector('[data-ctl-sub-on=alerts]')", 10000), 'qualified subtab opens: ' + JSON.stringify(api.posted.irisResults || []).slice(-600));
      await js(dock + ".querySelector('[data-nq-close]')?.click(); 1");
      await tab('market');
      assert.ok(await until("document.querySelector('[data-mk-score]')", 9000), 'Market renders');
      await tab('charts');
      const chart = "document.querySelector('[data-charts]')?.__charts?.active()";
      assert.ok(await until(chart + '?.info().bars > 0', 12000), 'chart bars load');
      const active = JSON.parse(await js('return JSON.stringify(' + chart + '.get());'));
      const countBars = () => api.asked.filter((a) => {
        if (a.p !== '/bars') return false;
        const params = new URLSearchParams(a.q);
        return params.get('symbol') === active.symbol && params.get('tf') === active.tf;
      }).length;
      const bars = countBars();
      await js(chart + ".set({indicators:[{type:'fvg'},{type:'candle'}]}); 1");
      assert.ok(await until("document.querySelector('[data-ch-candle]:not([hidden])')?.textContent.includes('% body')", 4000), 'candle readout renders');
      assert.equal(countBars(), bars, 'the indicators use loaded bars');
      if (width === 1044) assert.ok(await js("var a=document.querySelector('[data-ch-rail]'); return a.classList.contains('tb-scroll-thin') && getComputedStyle(a).overflowX === 'auto' && a.scrollWidth > a.clientWidth;"), 'desktop pointer can reach the horizontal scrollbar');
      await tab('market');
      assert.ok(await until("document.querySelector('[data-mk-score]') && !document.querySelector('[data-mk] .mk-empty')?.textContent.includes('Reading the market')", 4000), 'Market returns with cached figures');
      console.log('Market, Iris and Charts passed at ' + width + ' px');
    }
    assert.deepEqual(errors, []);
  } finally { c.ws.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
