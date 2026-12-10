// Iris I7 (A1-Priv docs/TradeHub/iris.md §4): Wiring A in the real page, through Iris's own action runner.
//   Portfolio: Account details hook, Activity's sub-tabs, range and refresh (the hook is there even before Webull answers).
//   Journal: combined filters, clear all, Trades/Edge, the Manual Trade panel, CSV download (captured, never saved),
//            CSV upload (only the picker; captured, never opened), Select mode, the Equity Curve's range and table.
//   Catalysts: Earnings/Macro view, the Debrief popup, the period reader.
//   News: the Filters panel, combined filters and clear.
// Run: node tests/live/tradehub-iris-wiring.live.js
'use strict';
process.env.CDP_PORT = process.env.CDP_PORT || '9357';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, bigJournal, PAGE_SETUP } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};

(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  const { js, until, size, boot, tab } = driver(c);
  await size(1500, 1000);
  await boot({ quant: true, docs: { 'dashboards/tradeboard_journal': bigJournal(40) } }); await sleep(1500);
  await js(`import('./TradeHub/iris/app.js').then(function(m){ window.__tbNeoApp = m.getNeoApp(); }); 1`);
  await until(`window.__tbNeoApp && window.__tbNeoApp.session`, 8000);
  const run = (id, args, yes) => js(`const r = await window.__tbNeoApp.session.actions.run(${JSON.stringify(id)}, ${JSON.stringify(args)}, { who: 'tony'${yes ? ', yes: true' : ''} }); return JSON.stringify(r);`).then(JSON.parse);
  const undo = () => js(`return JSON.stringify(await window.__tbNeoApp.session.actions.undo());`).then(JSON.parse);
  const read = (id, args) => js(`const R = (await import(new URL('TradeHub/iris/registry.js', location.href).href)).Registry; return JSON.stringify(await R.reader(${JSON.stringify(id)}).def.read(${JSON.stringify(args || {})}));`).then(JSON.parse);
  const Q = (sel) => `document.querySelector('#tradeboard-root ${sel}')`;

  console.log('\nPortfolio');
  await tab('portfolio'); await sleep(1200);
  let r = await run('portfolio.view', { view: 'orders' });
  ok('portfolio.view: Open Orders; Undo goes back to Positions', r.ok && await until(`window._tbOps.portfolio.get().view==='orders'`, 2000) && (await undo()).ok && await until(`window._tbOps.portfolio.get().view==='positions'`, 2000), JSON.stringify(r));
  r = await run('portfolio.view', { view: 'history' });
  ok('portfolio.view: History', r.ok && await until(`window._tbOps.portfolio.get().view==='history'`, 2000), JSON.stringify(r));
  r = await run('portfolio.refresh', {});
  ok('portfolio.refresh runs', r.ok, JSON.stringify(r));
  r = await run('portfolio.details', {});
  ok('portfolio.details runs (Account details opens when Webull has figures)', r.ok, JSON.stringify(r));
  ok('...the hook reads it back open; Undo shuts it', await js(`return !!window._tbOps.portfolio.get().details;`) && (await undo()).ok && !(await js(`return !!window._tbOps.portfolio.get().details;`)));
  r = await run('portfolio.activityTab', { tab: 'dividends', range: '90D' });
  ok('portfolio.activityTab opens Activity on Dividends, 90D', r.ok && await until(`window._tbOps.activity && window._tbOps.activity.groupNow()==='div' && window._tbOps.activity.rangeNow()==='90'`, 3000), JSON.stringify(r));
  ok('...Undo puts All and YTD back', (await undo()).ok && await js(`return window._tbOps.activity.groupNow()==='all' && window._tbOps.activity.rangeNow()==='ytd';`));
  r = await run('portfolio.activityRefresh', {});
  ok('portfolio.activityRefresh runs', r.ok, JSON.stringify(r));
  const act = await read('portfolio.activity');
  ok('portfolio.activity reads its range and sub-tab (rows when Webull answers)', act.range === 'ytd' && act.group === 'all', JSON.stringify(act));

  console.log('\nJournal');
  await tab('journal'); await sleep(1500);
  await until(`${Q('.tbj-count')} && /\\d+ trade/.test(${Q('.tbj-count')}.textContent)`, 6000);
  r = await run('journal.filter', { status: 'WIN', side: 'long', text: 'NVDA' });
  ok('journal.filter combines "winning long NVDA"', r.ok && await until(`${Q('.tbj-search input')}.value==='NVDA' && ${Q('.tbx-seg button.on')}.textContent==='Wins'`, 2000), JSON.stringify(r));
  r = await run('journal.clear', {});
  ok('journal.clear puts every filter back', r.ok && await until(`${Q('.tbj-search input')}.value==='' && ${Q('.tbx-seg button.on')}.textContent==='All'`, 2000), JSON.stringify(r));
  r = await run('journal.manual', {});
  ok('journal.manual opens the Manual Trade panel', r.ok && await until(`window._tbOps.journal.modalNow()==='add'`, 2000), JSON.stringify(r));
  ok('...Undo closes it', (await undo()).ok && await until(`window._tbOps.journal.modalNow()===null`, 2000));
  await js(`window.__dl=null; window.__pick=0; const ac=HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click=function(){ if(this.download){ window.__dl=this.download; return; } return ac.call(this); };
    const ic=HTMLInputElement.prototype.click; HTMLInputElement.prototype.click=function(){ if(this.type==='file'){ window.__pick++; return; } return ic.call(this); }; 1`);
  r = await run('journal.download', {});
  ok('journal.download downloads the trades as CSV', r.ok && await until(`/\\.csv$/.test(window.__dl||'')`, 2000), JSON.stringify(r) + ' ' + await js(`return window.__dl;`));
  r = await run('journal.upload', {});
  ok('journal.upload only opens the file picker', r.ok && await js(`return window.__pick===1;`), JSON.stringify(r));
  r = await run('journal.select', { mode: 'all' });
  ok('journal.select all: Select mode with every shown trade picked (no delete)', r.ok && await until(`/selected/.test(${Q('.tbp-acts')}.textContent) && /Select none/.test(${Q('.tbp-acts')}.textContent)`, 2000), JSON.stringify(r));
  ok('...Undo leaves Select mode', (await undo()).ok && await until(`/Manual Trade/.test(${Q('.tbp-acts')}.textContent)`, 2000));
  r = await run('journal.curve', { range: '3M', table: true });
  ok('journal.curve: 3M and the table open', r.ok && await until(`${Q('.tb-eq-rng.on')} && ${Q('.tb-eq-rng.on')}.textContent==='3M' && ${Q('.tb-eq-tog')}.getAttribute('aria-expanded')==='true'`, 2000), JSON.stringify(r));
  ok('...Undo: All and the table collapsed', (await undo()).ok && await until(`${Q('.tb-eq-rng.on')}.textContent==='All' && ${Q('.tb-eq-tog')}.getAttribute('aria-expanded')==='false'`, 2000));
  r = await run('journal.section', { section: 'paper' });
  ok('journal.section: Paper Trading, then Live Trades', r.ok && await until(`window._tbOps.journal && window._tbOps.journal.section()==='paper'`, 3000) && (await run('journal.section', { section: 'live' })).ok && await until(`window._tbOps.journal.section()==='live'`, 3000), JSON.stringify(r));
  r = await run('journal.refresh', {});
  ok('journal.refresh runs', r.ok, JSON.stringify(r));
  r = await run('journal.view', { view: 'edge' });
  ok('journal.view: Edge', r.ok && await until(`window._tbOps.journal.viewNow()==='edge'`, 2000), JSON.stringify(r));
  r = await run('edge.edgeBy', { by: 'ticker' });
  ok('edge.edgeBy: View by ticker', r.ok && await until(`window._tbOps.edge && window._tbOps.edge.get().by==='ticker'`, 3000), JSON.stringify(r));
  await undo();
  r = await run('journal.curve', { range: '1M' });
  ok('...journal.curve from Edge goes back to Trades first', r.ok && await until(`window._tbOps.journal.viewNow()==='trades' && ${Q('.tb-eq-rng.on')} && ${Q('.tb-eq-rng.on')}.textContent==='1M'`, 4000), JSON.stringify(r));

  console.log('\nCatalysts');
  await tab('catalysts'); await sleep(1500);
  r = await run('catalysts.kind', { view: 'macro' });
  ok('catalysts.kind: Macro only', r.ok && await until(`window._tbOps.catalysts.kindNow()==='macro'`, 2000), JSON.stringify(r));
  ok('...Undo: All', (await undo()).ok && await until(`window._tbOps.catalysts.kindNow()==='all'`, 2000));
  r = await run('catalysts.debriefPanel', {});
  ok('catalysts.debriefPanel opens Debrief', r.ok && await until(`window._tbOps.catalysts.debriefOpenNow()===true`, 2000), JSON.stringify(r));
  ok('...Undo closes it', (await undo()).ok && await until(`window._tbOps.catalysts.debriefOpenNow()===false`, 2000));
  r = await run('catalysts.refresh', {});
  ok('catalysts.refresh runs', r.ok, JSON.stringify(r));
  const per = await read('catalysts.period', { period: 'month' });
  ok('catalysts.period reads a month (items, or "none" said plainly)', Array.isArray(per.items) || per.none, JSON.stringify(per).slice(0, 300));

  console.log('\nNews');
  await tab('news'); await sleep(1500);
  r = await run('news.panel', {});
  ok('news.panel opens the Filters panel; Undo shuts it', r.ok && await js(`return window._tbOps.news.panelOpen()===true;`) && (await undo()).ok && await js(`return window._tbOps.news.panelOpen()===false;`), JSON.stringify(r));
  r = await run('news.summary', {});
  ok('news.summary opens the Summary; Undo closes it', r.ok && (await undo()).ok, JSON.stringify(r));
  r = await run('news.filter', { sentiment: 'bullish', impact: 'critical', hours: '24' });
  ok('news.filter: bullish, critical, last 24 h (combined)', r.ok && await js(`const g=window._tbOps.news.get(); return g.sentiment==='bull' && g.impact==='critical' && g.hours===24;`), JSON.stringify(r));
  r = await run('news.filter', { held: true, sort: 'latest' });
  ok('news.filter: held only, latest first', r.ok && await js(`const g=window._tbOps.news.get(); return g.held===true && g.sort==='time';`), JSON.stringify(r));
  r = await run('news.clear', {});
  ok('news.clear: every filter back', r.ok && await js(`return window._tbOps.news.get().held===false;`), JSON.stringify(r));

  console.log(`\n${pass} passed, ${fail} failed`);
  await c.close?.();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
