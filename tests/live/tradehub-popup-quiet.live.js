// A popup opened for the first time never touches the tab behind it (Tony 2026-12-31: "when i open iris settings, it reloads the
// background"): the tab is not hidden (html.tb-css-wait), its entrance is not replayed (tb-css-in), nothing on it is rebuilt.
// The rule is A1-Priv TradeHub/ui/dom.js addOverlay. Run: node tests/live/tradehub-popup-quiet.live.js   (own CDP_PORT; about 40 s)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
const { BOT, fakeBot } = require('./cortex-mock.js');
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? '  ok   ' : '  FAIL ') + n + (!c && x !== undefined ? '  -> ' + x : '')); };
(async () => {
  const api = quantApi(), bot = fakeBot(), base = api.mock.handle.bind(api.mock);
  const c = await connect({ mock: { ...api.mock, patterns: [...api.mock.patterns, BOT + '/*'], handle: (r) => (r.url.startsWith(BOT) ? bot.handle(r) : base(r)) } });
  await c.send('Network.enable'); await c.send('Network.clearBrowserCache');
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  const { js, until, size, boot, tab, shot } = driver(c);
  await size(1500, 950);
  const watch = () => js(`window.__pq={cls:[],gone:0}; var p=document.querySelector('#tradeboard-root .tbq-pane'); window.__pqEl=p; window.__pqKids=p.querySelectorAll('*').length;
    window.__pqO&&window.__pqO.forEach(function(o){o.disconnect();});
    var a=new MutationObserver(function(){var x=document.documentElement.classList; if(x.contains('tb-css-wait')) window.__pq.cls.push('wait'); if(x.contains('tb-css-in')) window.__pq.cls.push('in');}); a.observe(document.documentElement,{attributes:true,attributeFilter:['class']});
    var cv=p.querySelector('canvas'); var b=new MutationObserver(function(rs){rs.forEach(function(r){r.removedNodes.forEach(function(n){ if(n.nodeType===1&&(n===cv||(n.contains&&cv&&n.contains(cv)))) window.__pq.gone++; });});}); b.observe(p,{childList:true,subtree:true}); window.__pqO=[a,b]; return 1;`);
  const quiet = async (name, at, open, there) => {
    await boot({ quant: true, watchlist: ['NVDA', 'AMD'] }); await tab(at); await sleep(2500); await watch();
    const cold = await js(`return document.getElementById('tbq-memory-css') ? 'already in' : 'cold';`);
    await js(open + '; return 1;');
    const up = await until(there, 9000); await sleep(1200);
    const r = await js(`return JSON.stringify({ cls: window.__pq.cls, gone: window.__pq.gone, same: document.querySelector('#tradeboard-root .tbq-pane')===window.__pqEl, op: getComputedStyle(window.__pqEl).visibility });`), z = JSON.parse(r);
    ok(name + ': it opens, and the tab behind is never hidden, replayed or rebuilt', up && !z.cls.length && !z.gone && z.same && z.op === 'visible', (up ? '' : 'never opened ') + r);
    return cold;
  };
  const iris = `(async function(){ var m=await import('./TradeHub/iris/ui/prefs.js'), a=(await import('./TradeHub/iris/app.js')).getNeoApp(); m.openNeoSettings({ app:a, hooks:{} }); })()`;
  const irisUp = `(function(){var e=document.querySelector('[data-nq-settings-pop]'); return e && getComputedStyle(e.closest('.stp-scrim')).visibility==='visible' && e.querySelector('.nqp-pane') && e.querySelector('.nqp-pane').children.length;})()`;
  for (const at of ['cortex', 'charts', 'scanner']) {
    if (!(await js(`return !!document.querySelector('.tb-navtab[data-navid="${at}"]');`)) && at !== 'cortex') await boot({ quant: true });
    const cold = await quiet('Iris settings over ' + at, at, iris, irisUp);
    ok('...with its stylesheets loading for the first time', cold === 'cold', cold);
    if (at === 'cortex') await shot('iris-settings-quiet');
  }
  await quiet('News settings', 'market', `(async function(){ var m=await import('./TradeHub/ui/news-settings.js'); m.openNewsSettings({ on:function(){return true;}, onSearches:function(){}, load:async function(){return null;}, clock:function(){return '';}, when:function(){return '';}, onClose:function(){} }); })()`, `!!document.querySelector('.stp-box')`);
  await quiet('The ticker panel', 'market', `(async function(){ (await import('./TradeHub/ui/ticker.js')).openTicker('NVDA'); })()`, `!!document.querySelector('.tkp,.tk-scrim,[data-ticker]')`);
  await quiet('The chart window', 'market', `(async function(){ (await import('./TradeHub/ui/chart-window.js')).openChart('NVDA'); })()`, `!!document.querySelector('[data-chart-window],.chw,.chw-scrim,.a1-scrim')`);
  console.log(`\n${pass} passed, ${fail} failed`);
  c.ws.close(); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
