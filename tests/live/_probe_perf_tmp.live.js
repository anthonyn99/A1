'use strict';
process.env.CDP_PORT = process.env.CDP_PORT || '9434';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP + `;window.__long=[];try{new PerformanceObserver(function(l){l.getEntries().forEach(function(e){window.__long.push([Math.round(e.startTime), Math.round(e.duration)]);});}).observe({type:'longtask',buffered:true});}catch(e){}` });
  const { js, until, size, boot, tab } = driver(c);
  await size(1280, 900);
  await boot({ quant: true }); await tab('market'); await sleep(3000);
  await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true})); 1`);
  await until(`document.querySelector('[data-nq-dock]') && !document.querySelector('[data-nq-dock]').hidden`, 8000);
  await sleep(2500);
  await js('window.__long=[]; 1');
  const evs = []; c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Tracing.dataCollected') evs.push(...m.params.value); });
  await c.send('Tracing.start', { categories: 'devtools.timeline,disabled-by-default-devtools.timeline', transferMode: 'ReportEvents' });
  await js(`var i=document.querySelector('[data-nq-dock] [data-nq-input]'); i.value='Is NVDA a buy here?'; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true})); 1`);
  await until(`(function(){var a=[...document.querySelectorAll('[data-nq-a]')].pop(); return a && /done|failed/.test(a.dataset.state);})()`, 15000);
  await sleep(500);
  await c.send('Tracing.end'); await sleep(2500);
  console.log('long:', await js(`return JSON.stringify(window.__long);`));
  const sum = new Map(), big = [];
  for (const e of evs) if (e.ph === 'X' && e.dur) { sum.set(e.name, (sum.get(e.name) || 0) + e.dur); if (e.dur > 40000 && /Layout|UpdateLayoutTree|Paint|Layerize|PrePaint|FunctionCall|RunTask|ParseHTML|Commit/.test(e.name)) big.push([e.name, Math.round(e.dur/1000), JSON.stringify(e.args && (e.args.data || e.args.beginData) || {}).slice(0, 160)]); }
  console.log([...sum].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, v]) => (v / 1000).toFixed(0) + 'ms ' + k).join('\n'));
  console.log(big.slice(0, 25).map((x) => x.join(' | ')).join('\n'));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
