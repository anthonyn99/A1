// TradeHub Portfolio Risk and Journal Edge in the real page, using a played Webull portfolio and Journal.
// Checks exposure, VaR, stops and sizing; the single Edge breakdown at three widths.
// Neo Quant can still open both views, and display mode masks private figures.
//
// Run: node tests/live/tradehub-quant-risk.live.js   (SHOTS_DIR=… for screenshots)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, CLOCK } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 600) : '')); }
};
const MIN = 60000, DAY = 86400000;
// CLOCK is Thursday 2026-11-12, 12:50 PM New York (UTC−5).
const ny = (dayOffset, hh, mm) => new Date(Date.UTC(2026, 10, 12 + dayOffset, hh + 5, mm)).toISOString();

function journal() {
  const doc = { savedAt: CLOCK - 3600000 };
  let n = 0;
  const add = (t) => { doc['t_' + t.id] = t; };
  // Trades with a stop are 'manual': a stop is typed in the trade's edit box, and Webull
  // Sync rebuilds every 'webull' trade from its legs (new id, no stop): see quant-plan §0.
  // 40 closed trades over 8 weeks, with stops: mostly +2 R and −1 R.
  for (let i = 0; i < 40; i++) {
    const d = -(i + 3), win = i % 3 !== 0, sym = ['NVDA', 'AMD', 'TSLA', 'MU'][i % 4];
    add({ id: 'h' + i, source: 'manual', ticker: sym, createdAt: Date.parse(ny(d, 11, 0)), status: 'CLOSED', stopLoss: 99,
      legs: [{ action: 'BUY', qty: 100, price: 100, fee: 0.1, datetime: ny(d, 11, 0) }, { action: 'SELL', qty: 100, price: win ? 102 : 99, fee: 0.1, datetime: ny(d, 13, 0) }] });
    n++;
  }
  // Today: five trades (9:35, 10:00, 10:30, 11:00, 11:30), the last with no stop.
  [[9, 35], [10, 0], [10, 30], [11, 0], [11, 30]].forEach(([h, m], i) => add({ id: 'd' + i, source: 'manual', ticker: 'PLTR', createdAt: Date.parse(ny(0, h, m)), ...(i < 4 ? { stopLoss: 29 } : {}),
    legs: [{ action: 'BUY', qty: 10, price: 30, fee: 0, datetime: ny(0, h, m) }, { action: 'SELL', qty: 10, price: 30.5, fee: 0, datetime: ny(0, h, m + 15) }] }));
  // The open NVDA position's trade, with its stop at 260.
  add({ id: 'open1', source: 'manual', ticker: 'NVDA', createdAt: Date.parse(ny(-1, 10, 0)), stopLoss: 260, legs: [{ action: 'BUY', qty: 100, price: 265, fee: 0, datetime: ny(-1, 10, 0) }] });
  // Reconcile: a synced leg Webull filled at another price, and a typed leg that disagrees.
  add({ id: 'syn1', source: 'webull', ticker: 'AMD', createdAt: Date.parse(ny(-2, 10, 0)), legs: [{ action: 'BUY', qty: 5, price: 150.25, fee: 0, datetime: ny(-2, 10, 0), _wbOrder: 'w1' }, { action: 'SELL', qty: 5, price: 155, fee: 0, datetime: ny(-2, 14, 0), _wbOrder: 'w2' }] });
  add({ id: 'man1', source: 'manual', ticker: 'MU', createdAt: Date.parse(ny(-2, 10, 0)), legs: [{ action: 'BUY', qty: 7, price: 99, fee: 0, datetime: ny(-2, 10, 0), _wbOrder: 'w3' }, { action: 'SELL', qty: 7, price: 101, fee: 0, datetime: ny(-2, 15, 0) }] });
  return doc;
}
const PORTFOLIO = {
  account: { totalValue: 100000, cashBalance: 60000, buyingPower: 60000 },
  positions: [
    { ticker: 'NVDA', shares: 100, avgCost: 265, currentPrice: 270, marketValue: 27000, unrealizedPnL: 500 },
    { ticker: 'AMD', shares: 80, avgCost: 140, currentPrice: 150, marketValue: 12000, unrealizedPnL: 800 },
    { ticker: 'XOM', shares: -50, avgCost: 112, currentPrice: 110, marketValue: 5500, unrealizedPnL: 100 },
  ],
  orders: [],
  history: [
    { orderId: 'w1', symbol: 'AMD', action: 'BUY', filledQty: 5, avgFilledPrice: 150.5, status: 'FILLED', filledAt: ny(-2, 10, 0) },
    { orderId: 'w2', symbol: 'AMD', action: 'SELL', filledQty: 5, avgFilledPrice: 155, status: 'FILLED', filledAt: ny(-2, 14, 0) },
    { orderId: 'w3', symbol: 'MU', action: 'BUY', filledQty: 7, avgFilledPrice: 98.5, status: 'FILLED', filledAt: ny(-2, 10, 0) },
  ],
  activities: [], errors: {},
};

(async () => {
  const api = quantApi();
  api.state.tradeboard = (req) => {
    const p = new URL(req.url).pathname;
    if (p === '/api/portfolio/summary') return { json: { ok: true, data: PORTFOLIO } };
    if (p === '/api/journal/sync') return { json: { ok: true, data: [], feesRemaining: 0 } };
    return null;
  };
  const c = await connect({ mock: api.mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Emulation.setTimezoneOverride', { timezoneId: 'America/Denver' });
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP + `;window.__long=[];try{new PerformanceObserver(function(l){l.getEntries().forEach(function(e){window.__long.push(Math.round(e.duration));});}).observe({type:'longtask',buffered:false});}catch(e){}` });
  c.ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  });
  const { js, until, size, boot, tab, shot } = driver(c);
  const docs = { 'dashboards/tradeboard_journal': journal() };
  const R = `document.querySelector('[data-risk-view]')`, E = `document.querySelector('[data-edge-view]')`;
  const text = (sel) => js(`var e=document.querySelector('${sel}'); return e ? e.innerText : null;`);

  console.log('\nPortfolio ▸ Risk');
  await size(1504, 950);
  await boot({ quant: true, docs });
  await sleep(1500);
  await js(`window.__long=[]; 1`);   // the page's own boot (the in-browser JSX compile) is not this phase's
  await tab('portfolio');
  ok('Portfolio has a Risk tab while Quant is on', await until(`[...document.querySelectorAll('.tbtabs [role=tab]')].some(function(b){return /^Risk/.test(b.textContent);})`, 10000));
  await js(`[...document.querySelectorAll('.tbtabs [role=tab]')].find(function(b){return /^Risk/.test(b.textContent);}).click(); 1`);
  ok('the Risk view draws its eight cards', await until(`${R} && ${R}.querySelectorAll('.lay-card').length === 8`, 10000), await js(`return ${R} ? ${R}.querySelectorAll('.lay-card').length : 'none';`));
  ok('exposure: Semiconductors 39% (NVDA, AMD), Energy, the stacked bar', await until(`/Semiconductors/.test((document.querySelector('[data-rk-exposure]')||{}).innerText||'') && /39\\.0%/.test(document.querySelector('[data-rk-sector="Semiconductors"]').innerText) && document.querySelectorAll('[data-rk-stack] i').length === 2`, 10000), await text('[data-rk-exposure]'));
  ok('concentration: NVDA the largest at 27%', /NVDA\s*27\.0%/.test(await text('[data-rk-concentration]')), await text('[data-rk-concentration]'));
  ok('value at risk, both readings, the larger leading', await until(`/Parametric/.test(document.querySelector('[data-rk-vol]').innerText) && /Historical/.test(document.querySelector('[data-rk-vol]').innerText)`, 8000), await text('[data-rk-vol]'));
  ok('the correlation heat grid, 3 × 3, one hue', await js(`var t=document.querySelector('[data-rk-heat]'); return !!t && t.querySelectorAll('tbody tr').length === 3 && t.querySelectorAll('tbody td').length === 9;`));
  ok('open risk: NVDA to the Journal\'s stop (260, $1,000); the others "no stop set" with a ≈ guide (B8)', await js(`var r=document.querySelector('[data-rk-risk="NVDA"]'), a=document.querySelector('[data-rk-risk="AMD"]'); return !!r && /your stop/.test(r.innerText) && /\\$1,000\\.00/.test(r.innerText) && /no stop set/.test(a.innerText) && a.hasAttribute('data-rk-guide') && /≈/.test(a.innerText);`), await text('[data-rk-openrisk]'));
  // B8 (ask 37): both questions on the card: the risk from here and the loss at the stop measured from the entry.
  ok('...with entry, unrealised P&L and "Loss if stopped, from entry" columns; a guide row has no from-entry figure', await js(`var t=document.querySelector('[data-rk-openrisk]') || document.querySelector('.rk-or'); var hd=[...document.querySelectorAll('.rk-or th')].map(function(e){return e.innerText;}).join('|'); var a=document.querySelector('[data-rk-risk="AMD"] [data-rk-from-entry]'); return /Entry/i.test(hd) && /Unrealised/i.test(hd) && /At risk from here/i.test(hd) && /Loss if stopped, from entry/i.test(hd) && !!a && a.innerText.trim()==='—';`), await js(`return [...document.querySelectorAll('.rk-or th')].map(function(e){return e.innerText;}).join('|');`));
  ok('drawdown from the closed trades', /Worst/.test(await text('[data-rk-drawdown]')) && /Under water/.test(await text('[data-rk-drawdown]')));
  await js(`var set=function(k,v){var i=document.querySelector('[data-rk-size="'+k+'"]'); i.value=v; i.dispatchEvent(new Event('input',{bubbles:true}));}; set('symbol','TSLA'); set('entry','100'); set('stop','95'); 1`);
  ok('the size calculator: half-Kelly on his record, at most 1% ($1,000 on a $5 stop = 200 shares), its sector', await until(`/Shares\\s*200\\b/.test(document.querySelector('[data-rk-size-out]').innerText) && /Half-Kelly on your own record/.test(document.querySelector('[data-rk-size-out]').innerText) && /Consumer Discretionary/.test(document.querySelector('[data-rk-size-out]').innerText)`, 3000), await text('[data-rk-size-out]'));
  await js(`var set=function(k,v){var i=document.querySelector('[data-rk-size="'+k+'"]'); i.value=v; i.dispatchEvent(new Event('input',{bubbles:true}));}; set('entry','400'); set('stop','390'); 1`);
  ok('...a tight stop on a dear stock stops at 20% of the account (50 shares)', await until(`/Shares\\s*50\\b/.test(document.querySelector('[data-rk-size-out]').innerText) && /Capped at 20%/.test(document.querySelector('[data-rk-size-out]').innerText)`, 3000), await text('[data-rk-size-out]'));
  ok('flags: NVDA over 20%, Semiconductors over 35%', await js(`var f=[...document.querySelectorAll('[data-rk-flag]')].map(function(x){return x.dataset.rkFlag;}).sort().join(); return f === 'position,sector';`), await text('[data-rk-flags]'));
  await shot('risk-1504');

  console.log('\nDisplay mode');
  await js(`window._tbOps.app.display(true); 1`);
  await sleep(300);
  // Every text with a $, % or R figure is blurred, except TradeHub's own limits ("the 1% risk cap", "95%").
  const LEAKS = (root) => `var out=[]; var isBlur=function(e){var cs=getComputedStyle(e); return cs.color==='rgba(0, 0, 0, 0)'&&cs.textShadow!=='none';};
    var policy=/^(1-day 95% VaR|A 10% drawdown|A 20% drawdown)$|1% risk cap|Capped at 20%|sector 35%, a cluster 40%|bands hold half and 90%|at most 1% risk|^(no position over|no sector over|open risk to stops under|no trade risking over) \\d/;
    var w=document.createTreeWalker(${root},NodeFilter.SHOW_TEXT), n; while((n=w.nextNode())){ var e=n.parentElement, t=n.textContent; if(!e||!e.offsetParent||e.closest('input,select,option,.lay-head')) continue; if(/\\$\\d|\\d%|\\d R\\b/.test(t) && !policy.test(t) && !isBlur(e)) out.push(t.slice(0,50)); }
    return out;`;
  const leaks = await js(LEAKS(R));
  ok('every personal $, % and R figure on the Risk cards is blurred', leaks.length === 0, JSON.stringify(leaks.slice(0, 8)));
  ok('the sparkline hides too (tb-money-svg)', await js(`var s=document.querySelector('[data-rk-drawdown] .rk-spark'); return !s || getComputedStyle(s).opacity === '0';`));
  await js(`window._tbOps.app.display(false); 1`);

  console.log('\nJournal ▸ Edge');
  await tab('journal');
  ok('the Journal has a Trades | Edge switch', await until(`document.querySelector('[data-journal-view]')`, 6000));
  const pltrTime = "[...document.querySelectorAll('.tbj-tbl tbody tr')].find(row=>row.querySelector('.sym')?.textContent==='PLTR')?.cells[0].textContent";
  ok('Trades renders the close time in Denver', await until(pltrTime + "==='9:45 AM MST'", 3000));
  await c.send('Emulation.setTimezoneOverride', { timezoneId: 'Pacific/Auckland' });
  await js("window.dispatchEvent(new Event('focus')); 1");
  ok('open Trades refreshes its displayed date and time when the device zone changes',
    await until(pltrTime + "?.startsWith('5:45 AM ') && document.querySelector('.tbj-tbl').textContent.includes('Fri, Nov 13')", 3000));
  await c.send('Emulation.setTimezoneOverride', { timezoneId: 'America/Denver' });
  await js("window.dispatchEvent(new Event('focus')); 1");
  // At the very right of the header in both views (Tony, 2026-11-17).
  const swRight = () => js(`var s=document.querySelector('[data-journal-view]'), a=s && s.closest('.tbp-acts'); return s ? JSON.stringify({ last: !!a && a.lastElementChild === s || (a && [...a.children].filter(function(c){ return c.offsetParent && c.tagName !== 'INPUT'; }).pop() === s), right: Math.round(s.getBoundingClientRect().right) }) : 'null';`).then(JSON.parse);
  const swTrades = await swRight();
  await js(`[...document.querySelectorAll('[data-journal-view] button')].find(function(b){return b.textContent==='Edge';}).click(); 1`);
  await until(`document.querySelector('[data-journal-edge]')`, 6000);
  const swEdge = await swRight();
  ok('...on Trades it is the last thing at the right, where it sits on Edge', swTrades && swTrades.last && swEdge && Math.abs(swTrades.right - swEdge.right) <= 1, JSON.stringify({ swTrades, swEdge }));
  ok('Edge shows one full-width breakdown without cards', await until(`${E} && ${E}.querySelector('[data-ed-breakdown]') && !${E}.querySelector('.lay-card')`, 10000));
  ok('the breakdown: overall over his closed trades', await until(`document.querySelector('[data-ed-row="All trades"]')`, 8000), await text('[data-ed-breakdown]'));
  const edgeExpected = { Trades: '47', 'Win rate': '70%', 'Profit factor': '3.75', 'Avg win': '$159.32',
    'Avg loss': '−$100.20', 'Avg win R': '+1.80 R', 'Avg loss R': '−1.00 R', Expectancy: '$82.02',
    'Exp. R': '+0.91 R', 'R trades': '44', 'Largest win': '$199.80', 'Largest loss': '−$100.20',
    'Avg hold': '1.9 h', Fees: '$8.00' };
  const readEdgeMetrics = () => js("return Object.fromEntries([...document.querySelectorAll('[data-ed-row] td')].map(c=>[c.dataset.label,c.textContent.trim()]));");
  const values = await readEdgeMetrics();
  ok('all table metrics agree with the hand-calculated journal fixture',
    Object.entries(edgeExpected).every(([name, value]) => values[name] === value), JSON.stringify(values));
  ok('the summary, graph and Neo reader use the same realized net and expectancy',
    await js("var e=window._tbOps.edge.get().overall; var root=document.querySelector('[data-edge-view]'); return Math.abs(e.total-3854.75)<1e-9 && root.querySelector('[data-ed-figs] .s').textContent.includes('$3,854.75') && root.querySelector('.ed-bar-v').textContent==='$82.02';"));
  await js(`var s=document.querySelector('[data-ed-by]'); s.value='ticker'; s.dispatchEvent(new Event('change',{bubbles:true})); 1`);
  ok('by ticker: every group under 20 trades is marked small', await until(`document.querySelectorAll('[data-ed-row]').length >= 4 && [...document.querySelectorAll('[data-ed-row]')].every(function(r){return r.classList.contains('is-small');})`, 3000), await text('[data-ed-table]'));
  await js(`var s=document.querySelector('[data-ed-by]'); s.value='tod'; s.dispatchEvent(new Event('change',{bubbles:true})); 1`);
  ok('by time of day: Denver half hours', await until(`document.querySelector('[data-ed-row="9:00 AM to 9:30 AM"]')`, 3000), await text('[data-ed-table]'));
  await c.send('Emulation.setTimezoneOverride', { timezoneId: 'Pacific/Auckland' });
  await js("window.dispatchEvent(new Event('focus')); 1");
  ok('the open Edge tab regroups after a device time-zone change',
    await until(`document.querySelector('[data-ed-row="5:00 AM to 5:30 AM"]') && !document.querySelector('[data-ed-row="9:00 AM to 9:30 AM"]')`, 3000), await text('[data-ed-table]'));
  await c.send('Emulation.setTimezoneOverride', { timezoneId: 'America/Denver' });
  await js("window.dispatchEvent(new Event('focus')); 1");
  ok('Edge has no patterns, taken vs skipped, Monte Carlo, or reconciliation UI', await js(`return !${E}.querySelector('[data-ed-patterns], [data-ed-taken], [data-ed-montecarlo], [data-ed-reconcile]');`));
  await js(`window._tbOps.app.display(true); 1`); await sleep(300);
  const eLeaks = await js(LEAKS(E));
  ok('every personal figure in the Edge breakdown is blurred too', eLeaks.length === 0, JSON.stringify(eLeaks.slice(0, 8)));
  ok('display mode hides the lengths of Edge bars and the win/loss split',
    await js("return [...document.querySelectorAll('[data-edge-view] .ed-bar-track, [data-edge-view] .tbf-split')].every(e=>getComputedStyle(e).opacity==='0');"));
  await js(`window._tbOps.app.display(false); 1`);
  await shot('edge-1504');

  ok('opening Edge does not correct Journal trades', await js(`var d=window.__fakeFs.docs['dashboards/tradeboard_journal']; return Object.values(d).filter(function(x){return x&&x.corrections;}).length === 0;`));

  await js("var s=window._tbJournalStore; window.__edgeLoad=window._fbLoadTBJournal; window._fbLoadTBJournal=async()=>({ok:true,trades:s.trades}); s.lastJobAt=0; s.setLoading(true); 1");
  ok('Edge reports a pending Journal read and hides its old metrics',
    await until("document.querySelector('.ed-empty')?.textContent==='Loading Journal…' && document.querySelector('.ed-top').hidden", 3000));
  await js("var s=window._tbJournalStore; s.loadError='Fixture read failed'; s.setLoading(false); 1");
  ok('a failed read has an error and Retry instead of an empty Journal',
    await until("document.querySelector('.ed-empty')?.textContent.includes('Fixture read failed') && document.querySelector('.ed-retry')", 3000));
  await js("document.querySelector('.ed-retry').click(); 1");
  ok('retry clears the error and restores the table from the Journal',
    await until("document.querySelector('[data-ed-table]') && !document.querySelector('.ed-retry')", 3000));
  await js("window._fbLoadTBJournal=window.__edgeLoad; delete window.__edgeLoad; 1");

  console.log('\nNeo Quant');
  await js(`import('./TradeHub/neo/app.js').then(function(m){ window.__tbNeoApp = m.getNeoApp(); }); 1`);
  await until(`window.__tbNeoApp && window.__tbNeoApp.session`, 10000);
  await js(`window.__tbNeoApp.session.say('show risk'); 1`);
  ok('"show risk" → Portfolio ▸ Risk, no AI call', await until(`window._tbOps.app.page()==='portfolio' && document.querySelector('[data-risk-view]')`, 8000));
  await js(`window.__tbNeoApp.session.say('my edge'); 1`);
  ok('"my edge" → Journal ▸ Edge', await until(`window._tbOps.app.page()==='journal' && document.querySelector('[data-edge-view]')`, 8000));
  console.log('\nWidths');
  for (const [w, hgt] of [[1504, 950], [1280, 950], [820, 1100], [390, 844]]) {
    await size(w, hgt);
    await sleep(300);
    const drawer = w < 600;
    const go = async (id) => { if (drawer) await js(`var m=document.querySelector('[data-tb-drawer-btn], .tb-nav-menu, [aria-label="Menu"]'); if(m&&m.offsetParent) m.click(); 1`); await tab(id); await sleep(drawer ? 400 : 200); };
    await go('portfolio');
    await js(`var b=[...document.querySelectorAll('.tbtabs [role=tab]')].find(function(b){return /^Risk/.test(b.textContent);}); if(b) b.click(); 1`);
    await until(`${R} && ${R}.querySelectorAll('.lay-card').length === 8`, 8000);
    const overlap = (root) => `(function(){var r=[...${root}.querySelectorAll('.lay-card')].filter(function(c){return c.offsetParent;}).map(function(c){return c.getBoundingClientRect();}); for(var i=0;i<r.length;i++)for(var j=i+1;j<r.length;j++){var a=r[i],b=r[j]; if(a.left<b.right-1&&b.left<a.right-1&&a.top<b.bottom-1&&b.top<a.bottom-1) return true;} return false;})()`;
    ok(`${w} px: Risk's cards tile (none overlap) and nothing scrolls sideways`, !(await js(`return ${overlap(R)};`)) && (await js(`return document.documentElement.scrollWidth <= window.innerWidth + 1;`)), await js(`return document.documentElement.scrollWidth + ' / ' + window.innerWidth;`));
    await shot('risk-' + w);
    await go('journal');
    await until(`${E} && ${E}.querySelector('[data-ed-table]')`, 8000);
    ok(`${w} px: Edge has no cards and nothing scrolls sideways`, !(await js(`return ${E}.querySelector('.lay-card');`)) && (await js(`return document.documentElement.scrollWidth <= window.innerWidth + 1;`)));
    if (w === 390) ok('390 px: breakdown metrics show their labels', await js(`var c=${E}.querySelector('[data-ed-row] td'); return c && getComputedStyle(c).display==='flex' && getComputedStyle(c,'::before').content!=='none';`));
    await shot('edge-' + w);
  }

  // 2026-11-19: Risk and Edge refresh on every change and a failed read is a change, so with Webull refusing
  // (a leftover headless page: 401, no App Check) they asked /api/portfolio/summary twice a second, forever.
  console.log('\nWebull refusing: no loop');
  let summaries = 0;
  const longBefore = await js(`return window.__long.filter(function(x){return x>200;});`);   // the boot below reloads the page
  api.state.tradeboard = (req) => {
    const p = new URL(req.url).pathname;
    if (p === '/api/portfolio/summary') { summaries++; return { status: 401, json: { ok: false, error: 'unauthorized' } }; }
    return null;
  };
  await size(1504, 950);
  await boot({ quant: true, docs });
  await sleep(1500);
  await js(`window.__long=[]; 1`);   // this boot's own JSX compile is not a Risk task
  await tab('portfolio');
  await js(`var b=[...document.querySelectorAll('.tbtabs [role=tab]')].find(function(b){return /^Risk/.test(b.textContent);}); if(b) b.click(); 1`);
  await until(`${R} && ${R}.querySelectorAll('.lay-card').length === 8`, 8000);
  await sleep(6000);
  await tab('journal');
  await sleep(6000);
  ok('Risk then Edge open 12 s with the portfolio refused: it is asked at most twice (was ~25)', summaries <= 2, summaries);

  console.log('\nSide effects');
  const long = longBefore.concat(await js(`return window.__long.filter(function(x){return x>200;});`));
  ok('no main-thread task over 200 ms', long.length === 0, JSON.stringify(long));
  ok('no page errors', errs.length === 0, errs.join(' | '));

  console.log(`\n${pass} passed, ${fail} failed`);
  c.close && c.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
