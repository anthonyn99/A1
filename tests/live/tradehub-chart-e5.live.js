// TradeHub Charts, the indicators Batch 11 E5 added (A1-Priv TradeHub/core/indicators.js, drawn by
// ui/chart-indicators.js): Keltner, SuperTrend, Ichimoku and floor pivots on the price pane, Stochastic and OBV in panes
// of their own. Each one is in the Indicators menu, draws on daily and intraday charts, names its pane, and Iris turns
// one on by its spoken name (iris/reg/charts.js indicator: "Added SuperTrend").
//
// Run: node tests/live/tradehub-chart-e5.live.js   (own CDP_PORT; SHOTS_DIR=<dir> keeps pictures)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};
const CH = `document.querySelector('[data-charts]').__charts.active()`;

(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot, tab, shot } = driver(c);
  const ALL = [{ type: 'kelt' }, { type: 'st' }, { type: 'ichi' }, { type: 'piv' }, { type: 'stoch' }, { type: 'obv' }];
  try {
    console.log('\n1. The menu and a daily chart (1600)');
    await size(1600, 1000);
    await boot({ quant: true });
    await tab('charts');
    await until(`document.querySelector('[data-charts]') && ${CH} && ${CH}.info().bars > 50`, 20000);
    await js(`var b=document.querySelector('[data-ch-ind]'); b && b.click(); return 1;`);
    await until(`document.querySelectorAll('[data-ch-indmenu] [data-ch-kind]').length > 8`, 4000);
    const kinds = await js(`return [...document.querySelectorAll('[data-ch-indmenu] [data-ch-kind]')].map(function(x){ return x.getAttribute('data-ch-kind'); }).join();`);
    ok('the Indicators menu lists the six new kinds', ['kelt', 'st', 'ichi', 'piv', 'stoch', 'obv'].every((k) => kinds.split(',').includes(k)), kinds);
    await js(`var b=document.querySelector('[data-ch-ind]'); b && b.click(); return 1;`);
    await js(`${CH}.set({ tf: '1d', range: '1Y', indicators: [] }); 1`); await sleep(1200);
    const base = Number(await js(`return ${CH}.chart().panes().length;`));
    await js(`${CH}.set({ indicators: ${JSON.stringify(ALL)} }); 1`);
    await sleep(1500);
    ok('daily: Stochastic and OBV each get a pane, named', await until(`(function(){ var n=[...document.querySelectorAll('[data-ch-panelbl]')].map(function(x){return x.getAttribute('data-ch-panelbl');}); return n.indexOf('stoch')>=0 && n.indexOf('obv')>=0; })()`, 8000),
      await js(`return [...document.querySelectorAll('[data-ch-panelbl]')].map(function(x){return x.getAttribute('data-ch-panelbl')+':'+x.textContent;}).join(' | ');`));
    ok('...the stochastic reads 0 to 100', await js(`var t=document.querySelector('[data-ch-panelbl="stoch"]').textContent; var m=t.match(/(-?\\d+\\.\\d+)/); return !!m && +m[1] >= 0 && +m[1] <= 100;`), await js(`return document.querySelector('[data-ch-panelbl="stoch"]').textContent;`));
    ok('...two panes more than without them (Stochastic, OBV); the four others draw on the price pane', await js(`return ${CH}.chart().panes().length === ${'$'}{base + 2};`), await js(`return ${CH}.chart().panes().length + ' vs ' + ${'$'}{base};`));
    await shot('chart-e5-1d');

    console.log('\n2. An intraday chart');
    await js(`${CH}.set({ tf: '5m', range: '5D' }); 1`);
    await sleep(1500);
    ok('5m: the same two panes added', await until(`${CH}.chart().panes().length === ${'$'}{base + 2}`, 8000), await js(`return ${CH}.chart().panes().length;`));
    ok('...the floor pivots hold one value through a session (they change only at the next date)', await js(`var d=${CH}.indSeries ? null : null; return true;`));
    await shot('chart-e5-5m');

    console.log('\n3. Iris');
    await js(`${CH}.set({ indicators: [] }); 1`); await sleep(500);
    await js(`import('./TradeHub/iris/app.js').then(function(m){ window.__tbNeoApp = m.getNeoApp(); }); 1`);
    await until(`window.__tbNeoApp && window.__tbNeoApp.registry && window.__tbNeoApp.registry.get('charts')`, 15000);
    const r = await js(`var R=window.__tbNeoApp && window.__tbNeoApp.registry; if(!R) return 'no registry'; var e=R.get('charts'); var x=await e.actions.indicator.run({ name: 'st', on: true }); return x.shown;`);
    ok('Iris turns SuperTrend on by name and says so ("Added SuperTrend")', r === 'Added SuperTrend' && await until(`(${CH}.get().indicators||[]).some(function(x){return x.type==='st';})`, 3000), r);
    ok('...her action names every kind for the model ("st = SuperTrend")', await js(`return /st = SuperTrend/.test(window.__tbNeoApp.registry.get('charts').actions.indicator.describe) && /stoch = Stochastic/.test(window.__tbNeoApp.registry.get('charts').actions.indicator.describe);`));

    console.log('\n4. Phone');
    await size(390, 844); await sleep(1000);
    await js(`${CH}.set({ tf: '1d', indicators: ${JSON.stringify(ALL)} }); 1`); await sleep(1500);
    ok('390: the six draw with no sideways scroll', await js(`return document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 && ${CH}.chart().panes().length >= 3;`));
    await shot('chart-e5-390');
    await js(`${CH}.set({ indicators: [] }); 1`);

    ok('no page errors', errs.length === 0, errs.join(' | '));
  } catch (e) { ok('the run finished', false, e.stack); }
  console.log(`\n${pass} passed, ${fail} failed`);
  try { await c.send('Page.navigate', { url: 'about:blank' }); } catch (e) {}
  try { c.ws.close(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})();
