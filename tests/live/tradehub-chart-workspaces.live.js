// Real browser, mocked Firestore and market data. Run on a dedicated CDP_PORT.
'use strict';
const assert = require('node:assert/strict');
const { connect } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, URL } = require('./quant-mock.js');

const q = (value) => JSON.stringify(value);

(async () => {
  const market = quantApi();
  const c = await connect({ mock: market.mock });
  await c.send('Page.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  const { js, until, size, boot, tab, shot } = driver(c);
  const check = async (name, expr, ms = 12000) => {
    assert(await until(expr, ms), name);
    console.log('  ok ' + name);
  };
  const click = (s) => js(`document.querySelector(${q(s)}).click(); return true;`);
  const rename = async (value) => js(`
    const input = document.querySelector('[data-cw-name]');
    document.querySelector('[aria-label="Clear workspace name"]').click();
    if (input.value !== '') throw Error('clear control failed');
    input.value = ${q(value)}; input.dispatchEvent(new Event('input', { bubbles: true }));
    input.form.requestSubmit(); return true;`);
  const quoted = (id) => `[data-card="${id}"]`;
  const palette = async (id, color) => {
    await click(quoted(id) + ' [data-cw-link]');
    await check('group menu opens', 'document.querySelector(".cw-group-menu")');
    await click(color ? '[data-cw-color="' + color + '"]' : '.cw-none');
  };
  const run = (action, data) => js(`return import('./TradeHub/neo/actions.js').then(r => r.createActions().run(${q(action)}, ${q(data)}));`);
  const add = async (workspace, card, symbol) => {
    const result = await run('workspaces.addCard', { workspace, card, ...(symbol ? { symbol } : {}) });
    assert(result.ok, JSON.stringify(result));
    return result.data.id;
  };
  const ticker = async (id, sym) => {
    await click(quoted(id) + ' [data-ch-sym]');
    await js(`const form = document.querySelector(${q(quoted(id) + ' [data-ch-sym-form]')}); form.querySelector('input').value = ${q(sym)}; form.requestSubmit(); return true;`);
  };
  const ws = "document.querySelector('[data-cw-workspace]')";
  const node = (id) => `document.querySelector(${q(quoted(id))})`;
  const hasTicker = (id, symbol) => `${node(id)}?.querySelector('[data-ch-sym]')?.textContent === ${q(symbol)}`;
  try {
    for (const [width, height] of [[1280, 1024], [820, 1050], [390, 844]]) {
      console.log('\n' + width + ' px');
      await size(width, height);
      await boot({ watchlist: ['AMD', 'NVDA', 'AAPL', 'META'], docs: { 'dashboards/tradehub_layout': { marker: 'preserved' } } });
      await tab('market');
      await check('TradeHub watchlist is first', "document.querySelector('[data-mk-universe]')?.options[0]?.value === 'mine'");
      await check('Market snapshot cards have their own matching color', "['regime','breadth','analogs'].every(id => document.querySelector('[data-card=' + id + ']')?.dataset.tickerGroup === 'market')");
      await tab('charts');
      await check('Chart Overview opens without a description', "document.querySelector('[data-cw-tab=overview]') && !document.querySelector('[data-charts] .tbx-head .ctl-meta')");
      await click('[data-cw-new]');
      await check('New workspace opens blank', `${ws} && !${ws}.querySelector('[data-card]') && document.querySelector('[data-cw-name]')`);
      const id = await js(`return ${ws}.dataset.cwWorkspace;`);
      await rename('Morning Grid');
      await js(`document.querySelector('[data-cw-tab="${id}"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); return true;`);
      await check('Double-click starts rename', 'document.querySelector("[data-cw-name]")?.value === "Morning Grid"');
      await rename('Intraday');
      await click('[data-cw-add]');
      await check('Card picker opens to Charts', "document.querySelector('[data-cpk-add=\"charts:chart\"]')");
      await click('[data-cpk-add="charts:chart"]');
      await check('Repeatable Add creates the first chart', `${ws}.querySelectorAll('[data-card]').length === 1`);
      await click('[data-cpk-add="charts:chart"]');
      await check('Repeatable Add creates a second independent chart', `${ws}.querySelectorAll('[data-card]').length === 2`);
      await click('[data-cpk-close]');
      const [a, b] = await js(`return [...${ws}.querySelectorAll('[data-card]')].map(el => el.dataset.card);`);
      await check('The first chart loads', hasTicker(a, 'SPY'));
      await ticker(a, 'AMD');
      await check('Typing changes the first chart', hasTicker(a, 'AMD'));
      const view = await run('workspaces.chartView', { card: a, workspace: 'Intraday', tf: '15m' });
      assert(view.ok, JSON.stringify(view));
      await check('A chart keeps its own interval', `${node(a)}?.querySelector('[data-ch-tf]')?.value === '15m'`);
      await palette(a, 'blue');
      const rail = await add('Intraday', 'Watchlist');
      await palette(rail, 'blue');
      await click(quoted(rail) + ' [data-sym="NVDA"]');
      await check('Choosing a watchlist row updates the chart', hasTicker(a, 'NVDA'));
      if (width > 600) await check('Ungrouped chart still shows its own ticker', hasTicker(b, 'SPY'));
      const level = await add('Intraday', 'Levels');
      const stats = await add('Intraday', 'Key Stats');
      const group = await run('workspaces.group', { cards: [level, stats].join(','), color: 'blue' });
      assert(group.ok, JSON.stringify(group));
      await check('Neo links Levels and Key Stats', `${node(level)}?.dataset.tickerGroup === 'blue' && ${node(stats)}?.dataset.tickerGroup === 'blue'`);
      const changed = await run('workspaces.ticker', { card: 'NVDA', symbol: 'META', workspace: 'Intraday', kind: 'chart' });
      assert(changed.ok, JSON.stringify(changed));
      await check('Neo replaces a chart ticker and linked cards follow', `${hasTicker(a, 'META')} && ${hasTicker(level, 'META')} && ${hasTicker(stats, 'META')}`);
      if (width === 1280) {
        const say = (text, mode) => js(`return import('./TradeHub/neo/app.js').then(m => m.getNeoApp().session.say(${q(text)}, {mode: ${q(mode)}}));`);
        market.state.ai.plan.push({ text: 'DO: workspaces.ticker card=META symbol=MU workspace=Intraday kind=chart' });
        await say('Replace META with MU on the linked chart in Intraday', 'text');
        await check('Neo typed command reaches the right chart and its linked cards', hasTicker(a, 'MU'));
        assert(market.posted.ai.some(({ body }) => body.system.includes('Current interface data') && body.system.includes('Intraday')));
        market.state.ai.plan.push({ text: 'DO: workspaces.recolor from=blue to=mint' });
        await say('Recolor the blue group to mint', 'voice');
        await check('Neo voice transcript recolors the whole group', `[${node(a)}, ${node(level)}, ${node(stats)}].every(c => c.dataset.tickerGroup === 'mint')`);
        assert((await run('workspaces.recolor', { from: 'mint', to: 'blue' })).ok);
        assert((await run('workspaces.ticker', { card: a, symbol: 'META' })).ok);
      }
      await palette(stats, null);
      await check('Ungrouping preserves the ticker', `!${node(stats)}.dataset.tickerGroup && ${hasTicker(stats, 'META')}`);
      await check('Firestore persisted the workspace and group independently', `(() => { const d = __fakeFs.docs['dashboards/tradehub_layout']; return d?.marker === 'preserved' && d.chartWorkspace?.tab_${id}?.name === 'Intraday' && d.chartWorkspace.symbol_blue === 'META' && d.chartWorkspace.prefs_${a}?.tf === '15m'; })()`);
      await js(`__fakeFs.remote('dashboards/tradehub_layout', { chartWorkspace: { symbol_blue: 'AAPL' } }, { merge: true }); return true;`);
      await check('A remote ticker update reaches every linked card', `${hasTicker(a, 'AAPL')} && ${hasTicker(level, 'AAPL')} && ${hasTicker(stats, 'META')}`);
      await click('[data-cw-tab="overview"]');
      await palette('chart', 'blue');
      await check('Overview follows a group from a different subtab', "document.querySelector('[data-charts]').__charts.active().get().symbol === 'AAPL'");
      await click('[data-cw-tab="' + id + '"]');
      await check('Switching away kept the custom layout', `${ws}.querySelectorAll('[data-card]').length === 5`);
      await check('Page does not overflow horizontally', 'document.documentElement.scrollWidth <= innerWidth + 1');
      await shot('workspaces-' + width);

      if (width === 1280) {
        const made = await run('workspaces.create', { name: 'Twelve' });
        assert(made.ok, JSON.stringify(made));
        const twelve = [];
        for (const symbol of ['AMD','NVDA','MU','TSLA','META','PLTR','AAPL','MSFT','QQQ','SPY','AVGO','GOOG']) twelve.push(await add('Twelve','Chart',symbol));
        await check('Twelve chart modules fit in four columns at desktop width', `
          (() => { const grid = [...${ws}.querySelectorAll('[data-card]')]; return grid.length === 12 &&
          new Set(grid.slice(0,4).map(c => Math.round(c.getBoundingClientRect().top))).size === 1 &&
          new Set(grid.slice(0,4).map(c => Math.round(c.getBoundingClientRect().left))).size === 4; })()`);
        await check('Visible charts all subscribe to the shared stream', `
          (() => { const cs = ${ws}.__charts.charts(); return cs.length >= 8 && cs.every(c => __ws.state.subs.has(c.get().symbol)); })()`, 20000);
        await check('The plot and toolbar occupy separate rows', `[...${ws}.querySelectorAll('.cw-chart-body')].every(el => { const plot = el.querySelector('.ch-stage'), bar = el.querySelector('.ch-bottom'); return !plot || bar.hidden || plot.getBoundingClientRect().bottom <= bar.getBoundingClientRect().top + 1; })`);
        await check('Multiple charts have real rendered series', `${ws}.__charts.charts().filter(c => c.info().bars > 0).length >= 8`, 25000);
        await js(`__ws.tick('AMD', 123.45); __ws.tick('NVDA', 456.78); return true;`);
        await check('Live ticks independently update multiple chart cards', `
          ${node(twelve[0])}.querySelector('[data-ch-px]')?.textContent === '123.45' &&
          ${node(twelve[1])}.querySelector('[data-ch-px]')?.textContent === '456.78'`);
        await check('The chart grid shares one Alpaca connection in this window', "__ws.state.sockets.filter(s => s.alpaca && s.readyState === 1).length === 1");
        await shot('workspaces-twelve');
        await click('[data-cw-tab="' + id + '"]');
        await js(`window.open = (url, name, options) => (window.__detach = { url, name, options, focus() {} }); return true;`);
        await click('[data-cw-detach]');
        const request = await js('return window.__detach;');
        assert(request.options.includes('popup') && new global.URL(request.url).searchParams.get('chartWorkspace') === id);
        assert(await js("return !!document.querySelector('.tb-navtab');"));
        await c.send('Page.navigate', { url: URL + '?chartWorkspace=' + id });
        await check('Detached URL opens only its selected workspace', `document.querySelector('[data-detached]') && ${ws}?.dataset.cwWorkspace === '${id}' && !document.querySelector('.tb-navtab')`);
        await check('Detached workspace restores synced chart tickers', hasTicker(a, 'AAPL'));
        await shot('workspaces-detached');
      }
    }
    console.log('\nChart workspace browser checks passed. ' + market.asked.filter((r) => r.p === '/bars').length + ' bar requests during all scenarios.');
  } finally { c.ws.close(); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
