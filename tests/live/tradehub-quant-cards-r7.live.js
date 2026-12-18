// TradeHub Quant refinements R7 (A1-Priv docs/TradeHub/quant/r1-07.md): the
// three new cards in the real page, quant-api played here.
//
//   1. Charts: Analysis and Key Stats follow the open chart; the Heat Map waits in "Add card"
//   2. Market: the Heat Map (sized by cap, coloured by the day), by sector / industry, all / my
//      sectors, synced in market_prefs; a tile click opens its chart window on Market (never a jump to Charts, 2026-12-11)
//   3. Paper: the cards follow the position
//   4. Yahoo down: the heat map says so; the cards fall back or say there is no coverage
//   5. Iris reads them and sets the heat map
//   6. 1280, 820 and 390 px: no sideways scroll, the cards inside the grid
//   8. The Heat Map's refresh (it brings the map back after a failure) and Key Stats' Settings: any number pink, synced
//   7. A split (Tony 2026-11-21): targets read before an 8-for-1 are divided (3,000 → 375), at every width
//
// Run: node tests/live/tradehub-quant-cards-r7.live.js   (own CDP_PORT)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, CLOCK } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};
const DESK_W = 1280 + 224, TAB_W = 820 + 224;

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
  const card = (id) => `document.querySelector('.lay-card[data-card="${id}"]')`;
  const A = card('analysis'), K = card('stats'), H = card('heatmap');
  const addOpts = () => js(`var s=document.querySelector('[data-lay-add]'); return s ? [...s.options].map(function(o){return o.value;}).filter(Boolean).join(',') : '';`);
  const prefs = () => js(`return JSON.stringify((window.__fakeFs.docs['dashboards/tradehub_layout']||{}).market_prefs||null);`);

  // 2026-12-03: the valuation (in Analysis, Tony's call the same day) reads the dossier's 5-year P/E, EPS growth and free cash flow (core/valuation.js).
  const valDossier = (symbol) => ({ symbol, asOf: CLOCK - 3600000, pending: [], failed: {}, calls: 0, parts: {
    metric: { src: 'finnhub', at: CLOCK - 3600000, facts: { pe: 6.17, epsGrowth3y: 0.25, peHist: Array.from({ length: 20 }, (_, i) => ({ d: '2022-' + i, v: 8 + i })) } },
    sec: { src: 'sec', at: CLOCK - 3600000, facts: { freeCashFlow: 9e9 } } } });
  // Whatever ticker the chart opens on (the page's default).
  for (const s of ['SPY', 'QQQ', 'NVDA', 'AAPL', 'SNDK', 'MSFT', 'TSLA', 'AMD']) api.state.dossier[s] = valDossier(s);

  console.log('\n1. Charts');
  await size(DESK_W, 1000);
  await boot({ quant: true });
  await tab('charts');
  ok('Analysis and Key Stats are on the tab', await until(`${A} && ${K}`, 15000));
  ok('Analysis: Strong Buy, 24 analysts, the five buckets', await until(`${A}.querySelector('[data-sk-rec="strong_buy"]') && ${A}.querySelectorAll('[data-sk-bucket]').length === 5 && /24 analysts/.test(${A}.innerText)`, 15000),
    await js(`return ${A} ? ${A}.innerText.slice(0, 300) : 'no card';`));
  ok('...the price target: low 870.00, average 2,047.38, high 3,000.00, and Current (no separate Price line, Tony 2026-11-21)', await js(`return ${A}.querySelector('[data-sk-low]').innerText === '870.00' && ${A}.querySelector('[data-sk-mean]').innerText === '2,047.38' && ${A}.querySelector('[data-sk-high]').innerText === '3,000.00' && /^Current \\d/.test(${A}.querySelector('[data-sk-current]').innerText) && !${A}.querySelector('[data-sk-price]');`));
  ok('...its source and when it was read', await js(`return /Source: Yahoo Finance · updated .+ \\(2h ago\\)/.test(${A}.querySelector('[data-sk-src]').innerText);`), await js(`return ${A}.querySelector('[data-sk-src]').innerText;`));
  // Waits: since 2026-12-03 the card paints once more after its dossier read (the valuation). The date is when.js's
  // short style ("Jan 28", B6), not 01/28/.
  ok('Key Stats: market cap $109.80B, P/E 6.17, float 140.39M, next earnings', await until(`(function(){var g=function(k){var e=${K}.querySelector('[data-sk-stat="'+k+'"]'); return e ? e.innerText : '';}; return /\\$109\\.80B/.test(g('marketCap')) && /6\\.17/.test(g('peTtm')) && /140\\.39M/.test(g('float')) && /(01\\/28\\/|Jan 28)/.test(g('nextEarnings'));})()`, 15000),
    await js(`return ${K} ? ${K}.innerText.slice(0, 400) : 'no card';`));
  ok('Analysis: a valuation section with the overall word and its measures (2026-12-03)', await until(`(function(){var v=${A}.querySelector('[data-sk-val]'); return !!(v && v.querySelector('[data-sk-val-label]') && v.querySelectorAll('[data-sk-lens]').length >= 3);})()`, 15000),
    await js(`var v=${A}.querySelector('[data-sk-val]'); var o=window._tbOps && window._tbOps.charts && window._tbOps.charts.stock && window._tbOps.charts.stock.analysis(); return (v ? v.textContent.slice(0, 300) : 'none') + ' | ' + JSON.stringify(o && o.symbol);`));
  ok('...cheap on every measure here: Undervalued, coloured', await js(`var v=${A}.querySelector('[data-sk-val]'); var l=v.querySelector('[data-sk-val-label]'); return v.getAttribute('data-sk-val') === 'cheap' && /Undervalued/.test(l.innerText) && getComputedStyle(l).color !== getComputedStyle(v.querySelector('.sk-val-lens b')).color;`),
    await js(`var v=${A}.querySelector('[data-sk-val]'); return v ? v.getAttribute('data-sk-val') + ' ' + v.innerText.slice(0, 200) : 'none';`));
  // The new look (L1, 2026-12-09) sets every label in sentence case, so the headers are bold, no longer caps.
  ok('...Analysis has its section headers in order: Analyst rating, Price target, Valuation; bold, a rule under, above body size', await js(`var hs=[...${A}.querySelectorAll('[data-sk-sec]')].map(function(e){return e.dataset.skSec;}); var t=${A}.querySelector('[data-sk-sec] .sk-sec-t'), cs=getComputedStyle(t), hd=getComputedStyle(t.parentNode); return hs.slice(0,3).join(',') === 'Analyst rating,Price target,Valuation' && +cs.fontWeight >= 700 && parseFloat(hd.borderBottomWidth) >= 1 && parseFloat(cs.fontSize) >= 11 && parseFloat(cs.fontSize) <= 13;`),
    await js(`return [...${A}.querySelectorAll('[data-sk-sec]')].map(function(e){var c=getComputedStyle(e.querySelector('.sk-sec-t')); return e.dataset.skSec+' '+c.fontSize+' '+c.fontWeight;}).join(' | ');`));
  ok('...and Key Stats no longer carries it', await js(`return !${K}.querySelector('[data-sk-val]');`));
  ok('...the day from the chart\'s bars (open marked live), turnover worked out', await until(`(function(){var e=${K}.querySelector('[data-sk-stat="open"]'); var t=${K}.querySelector('[data-sk-stat="turnover"]'); return e && e.title === 'From live quote' && t && /\\$/.test(t.innerText);})()`, 15000),
    await js(`var e=${K}.querySelector('[data-sk-stat="open"]'); return e ? e.title + ' ' + e.innerText : 'none';`));
  ok('the Heat Map waits in "Add card"', /heatmap/.test(await addOpts()) && !(await js(`return !!${H};`)), await addOpts());
  const first = await js(`return window._tbOps.charts.get().symbol;`);
  await js(`window._tbOps.charts.open('AMD'); 1`);
  ok('another ticker on the chart: both cards follow it', await until(`/AMD Corporation/.test(${K}.innerText)`, 10000) && JSON.parse(await js(`return JSON.stringify(window._tbOps.charts.stock.analysis().symbol);`)) === 'AMD', first);
  ok('...each card has its "?"', await js(`return ['analysis','stats'].every(function(id){ var b=document.querySelector('.lay-card[data-card="'+id+'"] .lay-help'); return b && (b.title||b.getAttribute('aria-label')||'').length > 30; });`),
    await js(`var b=document.querySelector('.lay-card[data-card="analysis"] .lay-help'); return b ? b.outerHTML.slice(0,200) : 'no help button';`));

  console.log('\n2. Market');
  await tab('market');
  // R7 review (perf): the tiles are drawn on one canvas; the test reads the drawn boxes (el.__hm.tiles()) and the
  // card's state, and hovers / clicks with real mouse events at a tile's centre.
  const T = `${H}.querySelector('[data-hm]').__hm.tiles()`;
  const G = `window._tbOps.market.stock.heatmap().groups`;
  const centre = async (sym) => JSON.parse(await js(`var c=${H}.querySelector('[data-hm-canvas]').getBoundingClientRect(), t=${T}.find(function(x){return x.sym==='${sym}';}); return JSON.stringify(t ? { x: c.left + t.x + t.w / 2, y: c.top + t.y + t.h / 2 } : null);`));
  ok('the Heat Map is on Market, a tile for every stock (S&P 500 + the watchlist), on one canvas', await until(`${H} && ${H}.querySelector('[data-hm-canvas]') && ${T}.length > 480 && !${H}.querySelector('[data-hm-t]')`, 20000), await js(`return ${H} ? ${H}.innerText.slice(0, 200) : 'no card';`));
  ok('...asked in ONE request', JSON.stringify(api.state.heatAsked || []) === '[' + (api.state.heatAsked || [0])[0] + ']' && (api.state.heatAsked || [0])[0] > 500, JSON.stringify(api.state.heatAsked));
  ok('...grouped by sector, Technology first (NVDA and AAPL are the biggest tiles)', await js(`var g=${G}; return g.length === 11 && g[0].name === 'Technology';`), await js(`return ${G}.map(function(g){return g.name;}).join(',');`));
  ok('...sized by cap: NVDA\'s tile is the biggest', await js(`var t=${T}.sort(function(a,b){return b.w*b.h-a.w*a.h;}); return t[0].sym === 'NVDA';`));
  ok('...coloured green and red by the day (and the canvas really painted them)', await js(`var t=${T}; if (!(t.some(function(x){return /108,203,138/.test(x.color);}) && t.some(function(x){return /236,115,101/.test(x.color);}))) return false; var cv=${H}.querySelector('[data-hm-canvas]'), d=window.devicePixelRatio||1, n=t.find(function(x){return x.sym==='NVDA';}); var px=cv.getContext('2d').getImageData(Math.round((n.x+3)*d), Math.round((n.y+n.h-3)*d), 1, 1).data; return px[1] > px[0] && px[3] > 0;`));
  ok('...the tiles stay inside the card', await js(`var b=${H}.querySelector('[data-hm-box]').getBoundingClientRect(); return ${T}.every(function(t){ return t.x >= -1 && t.y >= -1 && t.x + t.w <= b.width + 1 && t.y + t.h <= b.height + 1; });`));
  await js(`${H}.scrollIntoView({ block: 'center' }); 1`); await sleep(300);
  { const p = await centre('NVDA'); await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y }); await sleep(200); }
  ok('hovering a tile shows its numbers', await js(`return /NVDA/.test(${H}.querySelector('[data-hm-info]').innerText) && /market cap .4\.50T/.test(${H}.querySelector('[data-hm-info]').innerText);`), await js(`var i=${H}.querySelector('[data-hm-info]'), sp=i.querySelector('span'); return JSON.stringify([i.innerText, sp && getComputedStyle(sp).display, sp && sp.getBoundingClientRect().width, i.getBoundingClientRect().height, getComputedStyle(i).overflow]);`));
  await js(`${H}.querySelector('[data-hm-group="industry"]').click(); 1`);
  ok('Industries: many more groups, Semiconductors among them', await until(`${G}.length > 50 && ${G}.some(function(g){return g.name==='Semiconductors';})`, 3000));
  ok('...synced in the layout doc (market_prefs.heatGroup)', await until(`((window.__fakeFs.docs['dashboards/tradehub_layout']||{}).market_prefs||{}).heatGroup === 'industry'`, 5000), await prefs());
  await js(`${H}.querySelector('[data-hm-scope="mine"]').click(); 1`);
  ok('My sectors: fewer stocks, only the watchlist\'s sectors, with no new request', await until(`${T}.length > 0 && ${T}.length < 480`, 8000) && (api.state.heatAsked || []).length === 1, await js(`return ${T}.length;`) + ' / ' + JSON.stringify(api.state.heatAsked));
  await sleep(1200);
  await boot({ keep: true }); await tab('market');
  ok('...both picks kept after a reload', await until(`${H} && ${H}.querySelector('[data-hm-group="industry"]').getAttribute('aria-pressed') === 'true' && ${H}.querySelector('[data-hm-scope="mine"]').getAttribute('aria-pressed') === 'true'`, 15000));
  ok('B6 (ask 39): Analysis and Key Stats are not offered in Market\'s "Add card"', !/analysis/.test(await addOpts()) && !/stats/.test(await addOpts()), await addOpts());
  await until(`${T}.length > 0`, 10000);
  await js(`${H}.scrollIntoView({ block: 'center' }); 1`); await sleep(300);
  const someTile = await js(`return ${T}.sort(function(a,b){return b.w*b.h-a.w*a.h;})[0].sym;`);
  { const p = await centre(someTile); await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y }); await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 }); await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 }); }
  // Tony 2026-12-11: the chart opens ON this screen (ui/chart-window.js), the full card: toolbar, chart, Levels.
  const W = `document.querySelector('.cpw-scrim[data-cpw="${someTile}"]')`;
  ok('a click on a tile opens its chart window right here, still on Market', await until(`${W} && ${W}.querySelector('.ch-cell canvas') && ${W}.querySelector('.ch-tools') && ${W}.querySelector('[data-ch-levels]')`, 10000) && await js(`return window._tbOps.app.page();`) === 'market',
    someTile + ' / ' + await js(`return window._tbOps.app.page() + ' ' + !!document.querySelector('.cpw-scrim');`));
  ok('...its Levels card fills in for that ticker', await until(`${W} && ${W}.querySelector('[data-ch-level]')`, 15000), await js(`return ${W} ? ${W}.querySelector('[data-ch-levels]').innerText.slice(0, 120) : 'gone';`));
  ok('...the window sits inside the screen with no sideways scroll', await js(`var b=${W}.querySelector('.cpw-box').getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth + 1 && b.top >= 0 && b.bottom <= innerHeight + 1 && document.documentElement.scrollWidth <= innerWidth;`));
  await shot('r7-chart-window');
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  ok('...Escape closes it and leaves nothing behind', await until(`!document.querySelector('.cpw-scrim')`, 4000));

  console.log('\n3. Paper');
  await tab('trading');
  ok('Analysis and Key Stats follow the open position (NVDA)', await until(`${K} && /NVDA Corporation/.test(${K}.innerText) && ${A}.querySelector('[data-sk-rec]')`, 15000), await js(`return ${K} ? ${K}.innerText.slice(0, 120) : 'no card';`));
  ok('...the position\'s ticker is a bordered button that picks it', await js(`var b=document.querySelector('[data-pp-sym="NVDA"]'); return b && b.tagName === 'BUTTON' && getComputedStyle(b).borderTopStyle === 'solid' && b.classList.contains('is-on');`));

  console.log('\n4. Yahoo down');
  api.state.heatDown = true; api.state.summaryDown = true;
  await boot({ keep: true }); await tab('market');
  ok('the heat map says Yahoo did not answer (nothing made up)', await until(`${H} && /could not be read: .*needs Yahoo/.test(${H}.innerText) && !${H}.querySelector('[data-hm-canvas]')`, 15000), await js(`return ${H} ? ${H}.innerText.slice(0, 200) : 'no card';`));
  await tab('charts');
  ok('Analysis with no Yahoo and no dossier: one plain line', await until(`${A} && /No analyst coverage found for/.test(${A}.innerText)`, 15000), await js(`return ${A} ? ${A}.innerText : 'no card';`));
  api.state.heatDown = false; api.state.summaryDown = false;

  console.log('\n5. Iris');
  await boot({ keep: true }); await tab('charts');
  await until(`${A} && ${A}.querySelector('[data-sk-rec]')`, 15000);
  const rd = JSON.parse(await js(`var R=(await import('/A1/TradeHub/iris/registry.js')).Registry; return JSON.stringify(await R.get('stock').readers.analysis.read({}));`));
  ok('the analysis reader answers what the card shows', rd.rating && rd.rating.label === 'Strong Buy' && rd.target && rd.target.mean === 2047.375, JSON.stringify(rd).slice(0, 200));
  const ks = JSON.parse(await js(`var R=(await import('/A1/TradeHub/iris/registry.js')).Registry; return JSON.stringify(await R.get('stock').readers.keyStats.read({ symbol: 'MSFT' }));`));
  ok('...key stats for another ticker (read, not shown)', ks.symbol === 'MSFT' && ks.stats && ks.stats.peTtm === 6.17, JSON.stringify(ks).slice(0, 200));
  const said = JSON.parse(await js(`var R=(await import('/A1/TradeHub/iris/registry.js')).Registry; return JSON.stringify(await R.get('stock').actions.heatmap.run({ group: 'sector', scope: 'all' }));`));
  ok('"heat map by sector, all sectors" goes to Market and sets both', await until(`${H} && ${H}.querySelector('[data-hm-group="sector"]').getAttribute('aria-pressed') === 'true' && ${H}.querySelector('[data-hm-scope="all"]').getAttribute('aria-pressed') === 'true'`, 10000) && /by sector/.test(said.shown || ''), JSON.stringify(said).slice(0, 200));

  console.log('\n6. Every width');
  for (const [w, hgt, name] of [[DESK_W, 900, 'desktop'], [TAB_W, 1000, 'tablet'], [390, 844, 'phone']]) {
    await size(w, hgt); await sleep(900);
    for (const t of ['market', 'charts']) {
      await tab(t); await sleep(900);
      const ids = t === 'market' ? ['heatmap'] : ['analysis', 'stats'];
      await until(ids.map((id) => card(id)).join(' && '), 10000);
      ok(`${name} ${t}: no sideways scroll, ${ids.join(' + ')} inside the page`, await js(`var W=document.documentElement.clientWidth; return document.documentElement.scrollWidth <= W + 1 && ${JSON.stringify(ids)}.every(function(id){ var e=document.querySelector('.lay-card[data-card="'+id+'"]'); var r=e.getBoundingClientRect(); return r.width > 200 && r.right <= W + 1; });`),
        await js(`return document.documentElement.scrollWidth + ' / ' + document.documentElement.clientWidth;`));
      if (t === 'charts') ok(`${name}: the valuation section and the headers fit the Analysis card`, await js(`var v=${A}.querySelector('[data-sk-val]'); if(!v) return false; var r=v.getBoundingClientRect(), c=${A}.getBoundingClientRect(); if ([...${A}.querySelectorAll('[data-sk-sec]')].some(function(e){var q=e.getBoundingClientRect(); return q.right > c.right + 1 || e.scrollWidth > e.clientWidth + 1;})) return false; return r.width > 150 && r.right <= c.right + 1 && [...v.querySelectorAll('.sk-val-lens b')].every(function(b){ return b.scrollWidth <= b.clientWidth + 1; });`));
      if (t === 'charts') ok(`${name}: Analysis readings sit in shaded sections`, await js(`var p=[...${A}.querySelectorAll('.sk-panel')]; return p.length >= 3 && p.every(function(e){var s=getComputedStyle(e); return s.backgroundColor !== 'rgba(0, 0, 0, 0)' && parseFloat(s.borderTopWidth) >= 1 && parseFloat(s.borderTopLeftRadius) >= 6;}) && !!${A}.querySelector('[data-sk-val] [data-help-note]');`));
      if (t === 'charts' && process.env.SHOTS_DIR) { await js(`${A}.scrollIntoView({block:'start'}); 1`); await sleep(150); await shot('analysis-shaded-' + name); }
      if (t === 'charts') ok(`${name}: the stats' values do not spill out of their cells`, await js(`return [...${K}.querySelectorAll('.sk-stat b')].every(function(b){ return b.scrollWidth <= b.clientWidth + 1 || b.clientWidth > 50; });`));
      if (t === 'market') ok(`${name}: the heat map has tiles and a real size`, await until(`${H}.querySelector('[data-hm]').__hm.tiles().length > 400 && ${H}.querySelector('[data-hm-box]').getBoundingClientRect().height >= 170`, 8000), await js(`return ${H}.querySelector('[data-hm-box]').getBoundingClientRect().height;`));
    }
  }

  console.log('\n7. A split (Tony 2026-11-21: SNDK\'s 8-for-1; targets read before it are divided)');
  // A ticker no step above opened (the page keeps /splits and /summary per symbol), its 8-for-1 ex an hour
  // ago, after the summary was read (2 h ago): every target is on the old basis.
  const SPL = 'NFLX', exT = CLOCK - 3600000;
  api.state.splits = { [SPL]: [{ t: exT, ratio: 8, ex: new Date(exT - 5 * 3600000).toISOString().slice(0, 10) }] };
  for (const [w, hgt, name] of [[DESK_W, 900, 'desktop'], [TAB_W, 1000, 'tablet'], [390, 844, 'phone']]) {
    await size(w, hgt); await tab('charts'); await sleep(600);
    if (name === 'desktop') await js(`window._tbOps.charts.open('${SPL}'); 1`);
    ok(`${name}: Analysis reads High 375.00, Average 255.92, Low 108.75`, await until(`${A} && ${A}.querySelector('[data-sk-high]') && ${A}.querySelector('[data-sk-high]').innerText === '375.00' && ${A}.querySelector('[data-sk-mean]').innerText === '255.92' && ${A}.querySelector('[data-sk-low]').innerText === '108.75'`, 15000),
      await js(`return ${A} ? ${A}.innerText.slice(0, 300) : 'no card';`));
    ok(`${name}: the upside is in the tens of percent, not thousands`, await js(`var t=${A}.querySelector('[data-sk-upside]').innerText; var n=parseFloat(t.replace(/[^0-9.-]/g,'')); return /to the average/.test(t) && Math.abs(n) < 1000;`), await js(`return ${A}.querySelector('[data-sk-upside]').innerText;`));
    ok(`${name}: the card's "?" note says split-adjusted (8-for-1, …)`, await js(`var n=${A}.querySelector('[data-sk-split]'); return !!n && /split-adjusted \\(8-for-1, [A-Z][a-z]{2} \\d+\\)/.test(n.textContent);`), await js(`var n=${A}.querySelector('[data-sk-split]'); return n ? n.textContent : 'none';`));
    ok(`${name}: the split note sits inside Price target`, await js(`return !!${A}.querySelector('[data-sk-target] [data-sk-split]');`));
    ok(`${name}: no sideways scroll, the card inside the page`, await js(`var W=document.documentElement.clientWidth, r=${A}.getBoundingClientRect(); return document.documentElement.scrollWidth <= W + 1 && r.width > 200 && r.right <= W + 1;`));
  }
  // The mock's clock is 2026-11-12, so this split goes ex that day: Rosenblatt's change dated 11/12 is already on
  // the new basis and stays 2,400.00 (the date rule's boundary; quant-split-adjust.test.js has one dated before).
  ok('"Latest changes": a change dated the ex-date itself is left as served (2,400.00)', await js(`var u=${A}.querySelector('[data-sk-ups]').textContent; return /2,400\\.00/.test(u) && !/300\\.00/.test(u);`), await js(`var u=${A}.querySelector('[data-sk-ups]'); return u ? u.textContent : 'none';`));
  ok('Key Stats on the same ticker: 52-week high 2,354.39 → 294.30, EPS 125.12 → 15.64, P/E 6.17 as is', await js(`var g=function(k){var e=${K}.querySelector('[data-sk-stat="'+k+'"] b'); return e ? e.textContent : '';}; return g('high52') === '294.30' && g('epsTtm') === '15.64' && g('peTtm') === '6.17';`),
    await js(`return ${K} ? ${K}.innerText.slice(0, 400) : 'no card';`));
  api.state.splits = {};

  console.log('\n8. The header buttons (Tony 2026-12-18)');
  await size(DESK_W, 1000);
  api.state.heatDown = true;
  await boot({ keep: true }); await tab('market');
  await until(`${H} && /could not be read/.test(${H}.innerText)`, 15000);
  const RB = `${H}.querySelector('.lay-tools [data-lay-refresh]')`;
  ok('the Heat Map has the cards\' refresh button', await js(`var b=${RB}; return !!b && b.title === 'Refresh the heat map';`));
  api.state.heatDown = false; await js(`${RB}.click(); 1`);
  ok('...pressed after a failure: the map comes back, the arrow stops', await until(`${H}.querySelector('[data-hm-canvas]') && ${T}.length > 100 && !${RB}.classList.contains('is-busy')`, 15000), await js(`return ${H}.innerText.slice(0, 200);`));
  await js(`${H}.scrollIntoView({ block: 'center' }); 1`); await sleep(400); await shot('r7-heat-refresh');
  const POP = `document.querySelector('[data-sks-pop]')`, PINK = 'rgb(240, 179, 203)';
  const pinks = () => js(`return [...${K}.querySelectorAll('.sk-stat')].filter(function(e){return getComputedStyle(e.querySelector('b')).color === '${PINK}';}).map(function(e){return e.dataset.skStat;}).join();`);
  for (const [w, hgt, name] of [[DESK_W, 1000, 'desktop'], [TAB_W, 1000, 'tablet'], [390, 844, 'phone']]) {
    await size(w, hgt); await tab('charts'); await until(`${K} && ${K}.querySelector('[data-sk-stat]')`, 15000);
    if (name === 'desktop') ok('by default the 52-week high and low are pink', (await pinks()) === 'high52,low52', await pinks());
    await js(`${K}.scrollIntoView({ block: 'center' }); ${K}.querySelector('[data-sk-settings]').click(); 1`);
    ok(`${name}: the gear opens the popup with a switch for all 26 numbers`, await until(`${POP} && ${POP}.querySelectorAll('input.tb-sw').length === 26`, 5000)); await sleep(500); await shot('r7-key-stats-settings-' + name);
    ok(`${name}: two columns inside the screen, nothing spills sideways`, await js(`var p=${POP}, r=p.getBoundingClientRect(), b=p.querySelector('.stp-body'), c=[...p.querySelectorAll('.sks-stat')]; return r.left >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 && b.scrollWidth <= b.clientWidth + 1 && c[0].getBoundingClientRect().top === c[1].getBoundingClientRect().top;`));
    if (name === 'desktop') {
      ok('...it shows the card\'s own numbers', await js(`return ${POP}.querySelector('[data-sks-stat="marketCap"] b').innerText === ${K}.querySelector('[data-sk-stat="marketCap"] b').innerText;`));
      await js(`${POP}.querySelector('[data-sks="marketCap"]').click(); ${POP}.querySelector('[data-sks="low52"]').click(); 1`); await sleep(400);
      ok('a switch turns its number pink in the popup and on the card behind, another turns it off', (await pinks()) === 'high52,marketCap' && await js(`return getComputedStyle(${POP}.querySelector('[data-sks-stat="marketCap"] b')).color === '${PINK}';`), await pinks());
      ok('...never the labels', await js(`return getComputedStyle(${K}.querySelector('[data-sk-stat="marketCap"] small')).color !== '${PINK}' && getComputedStyle(${POP}.querySelector('[data-sks-stat="marketCap"] small')).color !== '${PINK}';`));
      ok('...saved in the synced layout document', await until(`(((window.__fakeFs.docs['dashboards/tradehub_layout']||{}).stat_highlights||{}).on||[]).join() === 'high52,marketCap'`, 6000));
    }
    await js(`${POP}.querySelector('[data-stp-close]').click(); 1`);
    ok(`${name}: closed, nothing left behind`, await until(`!${POP} && !document.querySelector('.stp-scrim')`, 3000));
  }
  await size(DESK_W, 1000); await boot({ keep: true }); await tab('charts'); await until(`${K} && ${K}.querySelector('[data-sk-stat]')`, 15000);
  ok('after a reload the picks are kept', (await pinks()) === 'high52,marketCap', await pinks());

  ok('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  c.ws.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
