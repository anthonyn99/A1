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
  await c.send('Profiler.enable'); await c.send('Profiler.setSamplingInterval', { interval: 200 }); await c.send('Profiler.start');
  await js(`var i=document.querySelector('[data-nq-dock] [data-nq-input]'); i.value='Is NVDA a buy here?'; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true})); 1`);
  await until(`(function(){var a=[...document.querySelectorAll('[data-nq-a]')].pop(); return a && /done|failed/.test(a.dataset.state);})()`, 15000);
  await sleep(500);
  const r = await c.send('Profiler.stop'); const prof = (r.result || r).profile;
  console.log('long:', await js(`return JSON.stringify(window.__long);`));
  const self = new Map(), byId = new Map(prof.nodes.map((n) => [n.id, n]));
  const dt = prof.timeDeltas; const counts = new Map();
  prof.samples.forEach((id, k) => counts.set(id, (counts.get(id) || 0) + (dt[k] || 0)));
  for (const [id, us] of counts) { const n = byId.get(id); const cf = n.callFrame; const key = (cf.functionName || '(anon)') + ' ' + cf.url.split('/').slice(-2).join('/') + ':' + cf.lineNumber; self.set(key, (self.get(key) || 0) + us); }
  console.log([...self].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => (v / 1000).toFixed(1) + 'ms ' + k).join('\n'));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
