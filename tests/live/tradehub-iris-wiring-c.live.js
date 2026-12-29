// Iris I9 (A1-Priv docs/TradeHub/iris.md §4): Wiring C in the real page, through Iris's own action runner.
//   Market: refresh, collapse/expand (undo), group several cards into one and ungroup all (one undo), Heat Map's and
//           Sectors' switches by name, every Regime universe, a "?" popup opened and closed, the Layout menu (save as my
//           default, reset to my default, reset to original, undo), Add card from another tab, the Add card popup,
//           the Rotation tail, a ticker's panel opened from Market and closed.
//   Charts: a named subtab, fill it from symbols, the timeframe on every chart at once, refresh every chart, read them,
//           rearrange them (sort A to Z, swap two, undo), drawn in that order.
// Run: node tests/live/tradehub-iris-wiring-c.live.js
'use strict';
process.env.CDP_PORT = process.env.CDP_PORT || '9359';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');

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
  await boot({ quant: true }); await sleep(1500);
  await js(`import('./TradeHub/iris/app.js').then(function(m){ window.__tbNeoApp = m.getNeoApp(); }); 1`);
  await until(`window.__tbNeoApp && window.__tbNeoApp.session`, 8000);
  const run = (id, args, yes) => js(`const r = await window.__tbNeoApp.session.actions.run(${JSON.stringify(id)}, ${JSON.stringify(args)}, { who: 'tony'${yes ? ', yes: true' : ''} }); return JSON.stringify(r);`).then(JSON.parse);
  const undo = () => js(`return JSON.stringify(await window.__tbNeoApp.session.actions.undo());`).then(JSON.parse);
  const L = (expr) => js(`const LY = await import(new URL('TradeHub/ui/layout.js', location.href).href); const L = LY.liveLayouts.get('market'); return JSON.stringify(${expr});`).then(JSON.parse);

  console.log('\nMarket');
  await tab('market'); await sleep(4000);
  let r = await run('market.refresh', {});
  ok('market.refresh', r.ok, JSON.stringify(r));
  r = await run('layout.collapse', { card: 'breadth' });
  ok('layout.collapse Breadth; Undo expands it', r.ok && (await L('L.state().collapsed')).includes('breadth') && (await undo()).ok && !(await L('L.state().collapsed')).includes('breadth'), JSON.stringify(r));
  r = await run('layout.group', { card: 'streaks and unusual volume', into: 'breadth' });
  const tabs = await L('L.state().tabs || []');
  ok('layout.group puts two cards into Breadth as tabs at once', r.ok && tabs.some((g) => g.ids.includes('streaks') && g.ids.includes('volume') && g.ids.includes('breadth')), JSON.stringify(r) + ' ' + JSON.stringify(tabs));
  r = await run('layout.ungroup', { card: 'all' });
  ok('layout.ungroup all takes every tab out', r.ok && !(await L('(L.state().tabs || []).length')), JSON.stringify(r));
  ok('...Undo groups them again in one step', (await undo()).ok && (await L('(L.state().tabs || []).length')) > 0);
  ok('...and Undo again: no groups', (await undo()).ok && !(await L('(L.state().tabs || []).length')));
  r = await run('screen.toggle', { name: 'Industries', card: 'Heat Map', on: true });
  ok('Heat Map: Industries by name', r.ok, JSON.stringify(r));
  r = await run('screen.toggle', { name: 'My sectors', card: 'Heat Map', on: true });
  ok('Heat Map: My sectors by name', r.ok, JSON.stringify(r));
  r = await run('market.sectors', { mode: 'mine' });
  ok('Sectors: Mine', r.ok, JSON.stringify(r));
  await run('market.sectors', { mode: 'all' });
  for (const u of ['Nasdaq 100', 'Semis', 'TradeHub', 'my watchlist', 'S&P 100']) {
    r = await run('market.universe', { name: u });
    ok('Regime universe: ' + u, r.ok && /measures/.test(r.shown), JSON.stringify(r));
  }
  r = await run('screen.press', { name: 'About Regime' });
  ok('the "?" on Regime opens its More info popup', r.ok, JSON.stringify(r));
  await sleep(400);
  r = await run('screen.close', {});
  ok('...and it closes', r.ok && !(await js(`return !!document.querySelector('.lay-helptip');`)), JSON.stringify(r));
  r = await run('market.rotationTail', { days: 10 });
  ok('Rotation: a 10-day tail', r.ok, JSON.stringify(r));
  await run('market.rotationTail', { days: 5 });
  r = await run('market.ticker', { symbol: 'NVDA' });
  await sleep(600);
  const panel = await js(`return !!document.querySelector('.a1-scrim, [role="dialog"]');`);
  ok('a ticker opened from Market shows its panel', r.ok && panel, JSON.stringify(r) + ' panel=' + panel);
  if (panel) { r = await run('screen.close', {}); ok('...and it closes', r.ok, JSON.stringify(r)); await sleep(300); }
  r = await run('layout.mine', { action: 'save' });
  ok('Layout: Save as my default', r.ok, JSON.stringify(r));
  await run('layout.hide', { card: 'macro' });
  r = await run('layout.mine', { action: 'restore' });
  ok('Layout: Reset to my default brings Macro back', r.ok && !(await L('L.state().hidden')).includes('macro'), JSON.stringify(r));
  await run('layout.hide', { card: 'filings' });
  r = await run('layout.mine', { action: 'original' });
  ok('Layout: Reset to original', r.ok && !(await L('L.state().hidden')).includes('filings'), JSON.stringify(r));
  ok('...Undo puts the layout back (Filings hidden again)', (await undo()).ok && (await L('L.state().hidden')).includes('filings'));
  r = await run('layout.addCard', { name: 'positions', from: 'trading' });
  ok('Add card: Trading\'s Positions joins Market', r.ok && await until(`document.querySelector('[data-lay="market"] [data-card="x-trading-positions"]')`, 4000), JSON.stringify(r));
  r = await run('layout.picker', {});
  ok('the Add card popup opens', r.ok && await until(`[...document.querySelectorAll('[role="dialog"]')].some(d=>d.offsetParent&&/card/i.test(d.textContent))`, 4000), JSON.stringify(r));
  r = await run('screen.close', {});
  ok('...and closes', r.ok, JSON.stringify(r));

  console.log('\nCharts');
  await tab('charts'); await sleep(2500);
  r = await run('workspaces.create', { name: 'Iris nine' });
  ok('a named subtab', r.ok, JSON.stringify(r));
  r = await run('workspaces.fillCharts', { workspace: 'Iris nine', symbols: 'NVDA,AMD,TSLA,MU', add: true });
  ok('fill it with four tickers at once', r.ok, JSON.stringify(r));
  await sleep(1500);
  r = await run('workspaces.viewCharts', { workspace: 'Iris nine', tf: '1h' });
  ok('the timeframe on every chart at once', r.ok && /1h|Set/.test(r.shown), JSON.stringify(r));
  r = await run('workspaces.refreshCharts', { workspace: 'Iris nine' });
  ok('refresh every chart', r.ok, JSON.stringify(r));
  const rd = await js(`const R = (await import(new URL('TradeHub/iris/registry.js', location.href).href)).Registry; return JSON.stringify(await R.reader('workspaces.cards').def.read());`).then(JSON.parse);
  const mine = (rd.cards || []).filter((x) => x.workspace === 'Iris nine' && x.kind === 'chart');
  ok('read every chart: four on the new subtab, with their tickers', mine.length === 4 && mine.map((x) => x.ticker).sort().join() === 'AMD,MU,NVDA,TSLA', JSON.stringify(mine).slice(0, 400));

  const order = async () => { const x = await js(`const R = (await import(new URL('TradeHub/iris/registry.js', location.href).href)).Registry; return JSON.stringify(await R.reader('workspaces.cards').def.read());`).then(JSON.parse); return (x.cards || []).filter((c) => c.workspace === 'Iris nine' && c.kind === 'chart').sort((p, q) => p.chart - q.chart).map((c) => c.ticker).join(); };
  const start = await order();
  r = await run('workspaces.arrangeCharts', { workspace: 'Iris nine', sort: 'ticker' });
  ok('rearrange every chart A to Z in one step', r.ok && (await order()) === 'AMD,MU,NVDA,TSLA', JSON.stringify(r) + ' ' + (await order()));
  const nine = await js(`const R = (await import(new URL('TradeHub/iris/registry.js', location.href).href)).Registry; return JSON.stringify(await R.reader('workspaces.cards').def.read());`).then(JSON.parse).then((x) => Object.fromEntries((x.cards || []).filter((c) => c.workspace === 'Iris nine' && c.kind === 'chart').map((c) => [c.id, c.ticker])));
  await sleep(800);
  const boxes = await js(`return JSON.stringify([...document.querySelectorAll('[data-card]')].filter((e) => e.offsetParent).map((e) => { const b = e.getBoundingClientRect(); return [Math.round(b.top), Math.round(b.left), e.getAttribute('data-card')]; }));`).then(JSON.parse);
  const drawn = boxes.filter((x) => nine[x[2]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => nine[x[2]]);
  ok('...and the page draws them in that order', drawn.join() === 'AMD,MU,NVDA,TSLA', drawn.join());
  r = await run('workspaces.arrangeCharts', { workspace: 'Iris nine', order: '4,1', swap: true });
  ok('swap two charts', r.ok && (await order()) === 'TSLA,MU,NVDA,AMD', JSON.stringify(r) + ' ' + (await order()));
  await undo(); await undo();
  ok('two undos put the original order back', (await order()) === start, await order());

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
