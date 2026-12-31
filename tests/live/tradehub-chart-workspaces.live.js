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
    await check('The group picker shows eight solid swatches, no text in the palette', `
      document.querySelectorAll('.cw-swatch').length === 8 &&
      !document.querySelector('.cw-group-menu .cw-palette').textContent.trim() &&
      document.querySelector('[data-cw-color=blue]').getAttribute('aria-label') === 'Blue #A8CAFF' &&
      getComputedStyle(document.querySelector('[data-cw-color=blue] .cw-swatch')).backgroundColor === 'rgb(168, 202, 255)' &&
      [...document.querySelectorAll('.cw-group-menu, .cw-color, .cw-swatch')].every(el => getComputedStyle(el).backgroundImage === 'none') &&
      [...document.querySelectorAll('.cw-group-menu svg')].every(svg => svg.closest('.cw-blank')) && getComputedStyle(document.querySelector('.cw-none .cw-blank')).backgroundColor === 'rgb(118, 118, 126)'`);
    if (id !== 'chart' && color === 'blue') await shot('workspace-group');
    await click(color ? '[data-cw-color="' + color + '"]' : '.cw-none');
  };
  const run = (action, data) => js(`return import('./TradeHub/iris/actions.js').then(r => r.createActions().run(${q(action)}, ${q(data)}));`);
  const say = (text, mode = 'text', wait = true) => js(`const session = (await import('./TradeHub/iris/app.js')).getNeoApp().session;
    const result = session.say(${q(text)}, {mode: ${q(mode)}});
    return ${wait ? 'await result' : 'true'};`);
  // Iris on Claude (2026-12-22): Claude's step is played from the mock; the page runs it through the registry.
  let step = 0;
  const claude = (text, action, args = {}, mode = 'text', wait = true) => {
    market.state.iris.plan.push([{ type: 'tool_call', id: 'cw' + (++step), name: 'workspaces', args: { action, args } }, { type: 'wait' }, { type: 'done', ok: true, text: 'Done.' }]);
    return say(text, mode, wait);
  };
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
  async function checkNeoBatch() {
    await tab('charts');
    await check('Overview chart is ready for Iris', "window._tbOps.chartWorkspace.chartAt('overview','charts_chart')?.info().bars > 0");
    await claude('Make all charts 15 minutes', 'viewCharts', { tf: '15m' });
    await check('The Overview takes the same bulk interval command', "window._tbOps.charts.get().tf === '15m'");

    const make = async (name, symbols) => {
      assert((await run('workspaces.create', { name })).ok);
      const id = await js(`return window._tbOps.chartWorkspace.current();`);
      const cards = (await run('workspaces.addCharts', { symbols })).data.ids;
      return { id, cards };
    };
    const trackers = await make('Trackers', 'SPY,QQQ,US10Y');
    const set = await make('Set 2', 'NVDA,AMD,AAPL');
    const card = (n) => `window._tbOps.chartWorkspace.chartAt(${q(set.id)}, ${q(set.cards[n])})`;
    const span = (n) => `(() => {const v = ${card(n)}?.info().view; return v && v.to-v.from})()`;
    const view = (n) => `(await import('./TradeHub/data/chart-workspace.js')).chartWorkspace().get()[${q('prefs_' + set.cards[n])}]`;
    await check('The first chart of Set 2 has loaded', `${card(0)}?.info().ready && ${card(0)}.info().bars > 0`);
    await claude('Change charts 1 and 3 to 15 minutes', 'viewCharts', { charts: '1,3', tf: '15m' });
    await check('Text edits only the numbered charts', `${view(0)}?.tf === '15m' && ${view(2)}?.tf === '15m' && !${view(1)}?.tf`);
    await check('The first chart has loaded its new timeframe', `${card(0)}?.info().ready && ${card(0)}.get().tf === '15m' && ${span(0)} > 12`);
    const before = await js(`await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))); return ${span(0)};`);
    await claude('Zoom in on chart 1', 'moveCharts', { charts: '1', operation: 'in' }, 'voice');
    await check('A voice command zooms the numbered chart', `${span(0)} < ${before * 0.8}`);
    const undone = await say('Undo');
    if (!await until(`Math.abs(${span(0)} - ${before}) < 1`, 5000)) {
      assert.fail(JSON.stringify({ before, after: await js(`return ${span(0)};`), undone: undone?.text }));
    }
    console.log('  ok One undo restores the chart’s previous zoom');
    await claude('Swap NVDA with AMD on charts 1-2', 'tickerCharts', { charts: '1-2', from: 'NVDA', symbol: 'AMD', swap: true });
    await check('Iris exchanges tickers in the chosen chart cards', hasTicker(set.cards[0], 'AMD'));
    await claude('Change all charts in Trackers to 1 hour', 'viewCharts', { workspace: 'Trackers', tf: '1h' });
    await check('A named subtab edit stays on the current subtab', `window._tbOps.chartWorkspace.current() === ${q(set.id)}`);
    const values = await js(`const {chartWorkspace} = await import('./TradeHub/data/chart-workspace.js');
      const state = chartWorkspace().get();
      return ${q(trackers.cards)}.map(id => state['prefs_' + id]?.tf || null);`);
    assert.deepEqual(values, ['1h', '1h', null], 'Trackers should honor the daily-only Treasury chart');
    const visible = await js(`return window._tbOps.chartWorkspace.onScreen();`);
    assert(visible.includes(set.cards[0]));
    await claude('Show volume on all charts on screen', 'viewCharts', { visible: true, volume: true });
    const volumes = await js(`const {chartWorkspace} = await import('./TradeHub/data/chart-workspace.js');
      const state = chartWorkspace().get();
      return ${q(set.cards)}.map(id => state['prefs_' + id]?.volume === true);`);
    assert.deepEqual(volumes, set.cards.map(id => visible.includes(id)));
    console.log('  ok the viewport command leaves off-screen chart settings alone');

    const spoken = 'Change the time frame to five day for all these charts.';
    await claude(spoken, 'viewCharts', { range: '5D' }, 'voice');
    await check('The reported voice wording sets 5D on the whole subtab', `${view(0)}?.range === '5D' && ${view(1)}?.range === '5D' && ${view(2)}?.range === '5D'`);

    if (await js('return innerWidth;') > 1000) {
      await js(`const {getDrawings} = await import('./TradeHub/data/drawings.js');
        const {getQuant} = await import('./TradeHub/data/quant.js');
        for (const [symbol, price] of [['SPY', 545], ['QQQ', 505]]) {
          getDrawings(getQuant().gateway).save(symbol, [{ id: symbol + '-ray', kind: 'ray', extend: false,
            pts: [{ t: 1796390400000, p: price }, { t: 1796400400000, p: price + 5 }] }]);
        }
        return true;`);
      const drawing = await run('workspaces.drawCharts', { workspace: 'Trackers', charts: 'SPY,QQQ', operation: 'extend', kind: 'ray' });
      assert(drawing.ok, JSON.stringify(drawing));
      const waitUntil = Date.now() + 5500;
      while (Date.now() < waitUntil && !['SPY', 'QQQ'].every(s => market.state.drawings[s]?.[0]?.extend)) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert(['SPY', 'QQQ'].every(s => market.state.drawings[s]?.[0]?.extend));
      console.log('  ok a drawing edit saves on both chosen charts in an inactive subtab');
      await click('[data-cw-tab="' + trackers.id + '"]');
      const target = `window._tbOps.chartWorkspace.chartAt(${q(trackers.id)}, ${q(trackers.cards[0])})`;
      await check('The named chart opens with its saved timeframe', `${target}?.info().ready && ${target}.get().tf === '1h'`);
      const width = await js(`const v = ${target}.info().view; return v.to-v.from;`);
      await click('[data-cw-tab="' + set.id + '"]');
      await claude('Zoom in on chart 1 in Trackers', 'moveCharts', { workspace: 'Trackers', charts: '1', operation: 'in' });
      await click('[data-cw-tab="' + trackers.id + '"]');
      await check('A queued viewport edit applies when the named chart becomes active',
        `(() => {const v = ${target}?.info().view; return v && v.to-v.from < ${width * 0.9};})()`);

      const grid = await make('Set 1', 'XOM,CVX,SOXX,DRAM,SNDK,MU,INTC,WDC,AMD,TSM,SKHY,MRVL,CRDO,PLTR,NVDA,ANT');
      assert.equal(grid.cards.length, 16);
      await check('The wide grid starts on 5m candles and a 1D range',
        `window._tbOps.chartWorkspace.chartAt(${q(grid.id)},${q(grid.cards[0])})?.get().tf === '5m' &&
         document.querySelector(${q(quoted(grid.cards[0]) + ' [data-ch-range]')})?.value === '1D'`);
      market.state.iris.plan.push([{ type: 'tool_call', id: 'dock', name: 'workspaces', args: { action: 'viewCharts', args: { range: '5D' } } }, { type: 'wait' }, { type: 'done', ok: true, text: 'Done.' }]);
      await click('[data-nq-launch]');
      await check('Iris opens its actual chat composer', "document.querySelector('[data-nq-input]')");
      await js(`const input = document.querySelector('[data-nq-input]');
        input.value = ${q(spoken)}; input.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('[data-nq-send]').click(); return true;`);
      await check('The exact dock message sets all sixteen charts to 5D, including cards below the fold',
        `(await (async () => {
           const { chartWorkspace, prefsKey } = await import('./TradeHub/data/chart-workspace.js');
           const state = chartWorkspace().get();
           return ${q(grid.cards)}.every(id => {
             const saved = state[prefsKey(id)];
             return saved?.range === '5D' && (saved.tf || '5m') === '5m';
           });
         })())`);
      await check('The chart toolbar shows a 5D range with its original 5m candle interval',
        `document.querySelector(${q(quoted(grid.cards[0]) + ' [data-ch-range]')})?.value === '5D' &&
         window._tbOps.chartWorkspace.chartAt(${q(grid.id)}, ${q(grid.cards[0])})?.get().tf === '5m'`);
    }
  }
  async function checkOverviewReturn() {
    await check('Overview chart has loaded', `document.querySelector('[data-charts]')?.__charts.active()?.info().bars > 0`, 20000);
    await js(`window.__overviewChart = document.querySelector('[data-charts]').__charts.active(); return true;`);
    await tab('market');
    await tab('charts');
    await check('Overview chart stays loaded after visiting Market',
      `document.querySelector('[data-charts]')?.__charts.active() === window.__overviewChart && window.__overviewChart.info().bars > 0`);
  }
  async function checkWarmSets(first = null, waitForCacheExpiry = false) {
    const groups = [
      ['PFE'],
      ['CSCO', 'ORCL', 'NOW', 'IBM', 'CRM'],
      ['XOM', 'CVX', 'OXY', 'COP', 'BP', 'SHEL', 'HAL', 'SLB'],
    ];
    const sets = first ? [first] : [];
    for (const symbols of groups.slice(0, first ? 2 : 3)) {
      const name = 'Warm ' + symbols[0];
      assert((await run('workspaces.create', { name })).ok);
      const id = await js(`return window._tbOps.chartWorkspace.tabs().find(t => t.name === ${q(name)}).id;`);
      const added = await run('workspaces.fillCharts', { workspace: name, symbols: symbols.join(','), add: true });
      assert(added.ok, JSON.stringify(added));
      await click('[data-cw-tab="' + id + '"]');
      sets.push({ id, symbol: symbols[0] });
      await check(name + ' loads ' + symbols.length + ' chart cards and draws its first chart',
        `${ws}?.dataset.cwWorkspace === ${q(id)} && ${ws}.querySelectorAll('[data-home-card=chart]').length === ${symbols.length} &&
        ${ws}.__charts.charts().some(c => c.get().symbol === ${q(symbols[0])} && c.info().bars > 0)`, 20000);
    }
    const loadedSymbols = new Set();
    for (const { id, symbol } of sets) {
      await click('[data-cw-tab="' + id + '"]');
      const ready = await js(`window.__warmCharts ||= {};
        const loaded = ${ws}.__charts.charts().filter(c => c.info().bars > 0);
        if (!loaded.some(c => c.get().symbol === ${q(symbol)})) throw Error('Chart did not stay loaded: ' + ${q(symbol)});
        window.__warmCharts[${q(id)}] = loaded;
        return loaded.map(c => c.get().symbol);`);
      ready.forEach((ticker) => loadedSymbols.add(ticker));
    }
    const historyReads = () => market.asked.filter(({ p, q: query }) => {
      if (p !== '/bars') return false;
      const params = new URLSearchParams(query);
      return params.get('tf') === '5m' && loadedSymbols.has(params.get('symbol'));
    }).length;
    if (waitForCacheExpiry) await new Promise((resolve) => setTimeout(resolve, 13000));
    const before = historyReads();
    const liveExtras = "(await import('./TradeHub/data/quant.js')).getQuant().extra";
    for (const { id, symbol } of sets) {
      await click('[data-cw-tab="' + id + '"]');
      await check(symbol + ' set keeps all previously drawn charts and resumes live updates',
        `${ws}.dataset.cwWorkspace === ${q(id)} && window.__warmCharts[${q(id)}].every(c => ${ws}.__charts.charts().includes(c) && c.info().bars > 0) &&
        ${liveExtras}.has(${q(symbol)})`);
    }
    assert.equal(historyReads(), before, 'Warm set switches made extra history reads');
    const original = sets[0];
    await check('A parked set releases its chart subscription',
      `!${liveExtras}.has(${q(original.symbol)})`);
    const last = sets.at(-1);
    const beforeAway = historyReads();
    await tab('market');
    await check('Leaving Charts releases the active chart subscription',
      `!${liveExtras}.has(${q(last.symbol)})`);
    await tab('charts');
    await check('Returning to Charts keeps every loaded chart instance',
      `${ws}?.dataset.cwWorkspace === ${q(last.id)} && window.__warmCharts[${q(last.id)}].every(c => ${ws}.__charts.charts().includes(c) && c.info().bars > 0) && ${liveExtras}.has(${q(last.symbol)})`);
    assert.equal(historyReads(), beforeAway, 'Returning to Charts made extra history reads');
  }
  /** The workspace in its own window, at every size (Tony 2026-12-31): no strip on the left, nothing cut, nothing under a button. */
  async function checkPopout() {
    await tab('charts');
    assert((await run('workspaces.create', { name: 'Trackers' })).ok);
    const id = await js('return window._tbOps.chartWorkspace.current();');
    assert((await run('workspaces.addCharts', { symbols: 'US10Y,US2Y,CLMAIN,BZMAIN,VIX,DXY,SOXX,NQMAIN,HGMAIN' })).ok);
    await until(`${ws}.querySelectorAll('[data-home-card=chart]').length === 9`);
    await new Promise((r) => setTimeout(r, 1500));
    await c.send('Page.navigate', { url: URL + '?chartWorkspace=' + id });
    await check('The pop-out opens with its nine charts', `document.querySelector('[data-detached]') && ${ws}?.querySelectorAll('[data-home-card=chart]').length === 9`);
    for (const [w, h] of [[1500, 900], [1049, 800], [900, 800], [760, 800], [600, 800], [480, 760], [390, 760]]) {
      await size(w, h); await new Promise((r) => setTimeout(r, 900));
      await js(`document.querySelectorAll('.cw-chart-caption .ch-px').forEach((n, i) => { if (i === 7) n.textContent = '27700.75'; }); return 1;`);
      const r = await js(`const box = (n) => n.getBoundingClientRect(), W = document.querySelector('.cw-window'), wb = box(W), bar = box(document.querySelector('.cw-chrome')), cards = [...${ws}.querySelectorAll('.lay-card')].map(box);
        const under = [...${ws}.querySelectorAll('.lay-card')].filter((el) => { const p = el.querySelector('.cw-chart-caption .ch-px'), b = el.querySelector('.lay-help'); return p && b && b.offsetWidth && box(p).right > box(b).left + .5; }).length;
        const cut = [...${ws}.querySelectorAll('.cw-chart-caption .ch-px')].filter((p) => p.scrollWidth > p.clientWidth + 1).length;
        return { dev: document.documentElement.dataset.dev, cls: ${ws}.querySelector('.lay')?.dataset.cls, win: wb.left, bar: bar.left, left: Math.min(...cards.map((b) => b.left)), right: innerWidth - Math.max(...cards.map((b) => b.right)), side: W.scrollWidth - W.clientWidth, cols: new Set(cards.map((b) => Math.round(b.left))).size, card: Math.round(Math.min(...cards.map((b) => b.width))), under, cut };`);
      await shot('popout-' + w);
      assert(r.win === 0 && r.bar <= 10 && r.left <= 10 && r.right <= 24 && r.side <= 0 && !r.under && !r.cut, w + ' px pop-out: ' + JSON.stringify(r));
      console.log('  ok ' + w + ' px pop-out fills its window ' + JSON.stringify(r));
    }
  }
  try {
    if (process.env.TH_CHART_POPOUT_ONLY) { await size(1280, 1024); await boot({ watchlist: ['AMD'], docs: {} }); await checkPopout(); return; }
    for (const [width, height] of [[1280, 1024], [820, 1050], [390, 844]]) {
      console.log('\n' + width + ' px');
      await size(width, height);
      await boot({ watchlist: ['AMD', 'NVDA', 'AAPL', 'META'], docs: { 'dashboards/tradehub_layout': { marker: 'preserved' } } });
      if (process.env.TH_NEO_CHART_BATCH_ONLY) {
        await checkNeoBatch();
        continue;
      }
      if (process.env.TH_CHART_RETENTION_ONLY) {
        await tab('charts');
        await check('Charts opens', "document.querySelector('[data-cw-tab=overview]')");
        await checkOverviewReturn();
        await checkWarmSets(null, width === 1280);
        continue;
      }
      await tab('market');
      await check('TradeHub watchlist is first', "document.querySelector('[data-mk-universe]')?.options[0]?.value === 'mine'");
      await check('Market snapshot cards have their own matching color', "['regime','breadth','analogs'].every(id => document.querySelector('[data-card=' + id + ']')?.dataset.tickerGroup === 'market')");
      await check('Market cards show solid color dots without labels', `['regime','breadth','analogs'].every(id => {
        const dot = document.querySelector('[data-card=' + id + '] .cw-link[data-cw-link=market] .cw-dot');
        return dot && !dot.parentElement.textContent && getComputedStyle(dot).backgroundColor === 'rgb(180, 222, 208)' && getComputedStyle(dot).backgroundImage === 'none';
      })`);
      if (width === 1280) {
        await js(`const layout = (await import('./TradeHub/ui/layout.js')).liveLayouts.get('market');
          window.__groupDotsLayout = layout.state(); layout.dispatch({type:'group', id:'regime', into:'sectors'});
          layout.dispatch({type:'tab', id:'regime'}); return true;`);
        await check('A Market group dot keeps its color when its card moves into a stack', `(() => {
          const dot = document.querySelector('[data-card=sectors] .cw-link[data-cw-link=market] .cw-dot');
          return dot && getComputedStyle(dot).backgroundColor === 'rgb(180, 222, 208)';
        })()`);
        await js(`(await import('./TradeHub/ui/layout.js')).liveLayouts.get('market').restore(window.__groupDotsLayout); return true;`);
      }
      await tab('charts');
      await check('Chart Overview opens without a description', "document.querySelector('[data-cw-tab=overview]') && !document.querySelector('[data-charts] .tbx-head .ctl-meta')");
      await checkOverviewReturn();
      await click('[data-cw-new]');
      await check('New workspace opens blank', `${ws} && !${ws}.querySelector('[data-card]') && document.querySelector('[data-cw-name]')`);
      const id = await js(`return ${ws}.dataset.cwWorkspace;`);
      await rename('Morning Grid');
      await js(`document.querySelector('[data-cw-tab="${id}"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); return true;`);
      await check('Double-click starts rename', 'document.querySelector("[data-cw-name]")?.value === "Morning Grid"');
      await rename('Intraday');
      await js(`document.querySelector('[data-cw-tab="${id}"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        document.querySelector('[data-cw-name]').value = 'Do not save'; return true;`);
      await click('.cw-pane');
      await check('An outside click cancels the draft and keeps the saved name', `!document.querySelector('[data-cw-name]') && document.querySelector('[data-cw-tab="${id}"]').textContent === 'Intraday'`);
      // With a real mouse (Tony 2026-12-31: "X doesnt work, highlighting and dragging cursor outside of textbox closes it").
      const at = async (sel, fx = .5, fy = .5) => js(`const r = document.querySelector(${q(sel)}).getBoundingClientRect(); return { x: r.left + r.width * ${fx}, y: r.top + r.height * ${fy} };`);
      const mouse = (type, p, more = {}) => c.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1, ...more });
      const nameIs = (v) => `document.querySelector('[data-cw-name]')?.value === ${q(v)}`;
      const openName = () => js(`document.querySelector('[data-cw-tab="${id}"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); return true;`);
      await openName();
      const clearBtn = '[aria-label="Clear workspace name"]', x0 = await at(clearBtn, .5, .15);
      await mouse('mouseMoved', x0, { button: 'none' }); await mouse('mousePressed', x0);
      await new Promise((r) => setTimeout(r, 180));
      const x1 = await at(clearBtn, .5, .15);
      assert(Math.abs(x1.y - x0.y) < 1.5 && Math.abs(x1.x - x0.x) < 1.5, 'the X moved while pressed: ' + JSON.stringify([x0, x1]));
      await mouse('mouseReleased', x0);
      await check('A real press on X empties the name, keeps the box open and the caret in it', nameIs('') + " && document.activeElement === document.querySelector('[data-cw-name]') && document.querySelector('[aria-label=\"Save workspace name\"]').disabled");
      await c.send('Input.insertText', { text: 'Dragged' });
      const from = await at('[data-cw-name]', .08), pane = await at('.cw-pane'), to = { x: pane.x, y: from.y + 170 };
      await mouse('mouseMoved', from, { button: 'none' }); await mouse('mousePressed', from);
      for (let i = 1; i <= 6; i++) await mouse('mouseMoved', { x: from.x + (to.x - from.x) * i / 6, y: from.y + (to.y - from.y) * i / 6 }, { buttons: 1 });
      await mouse('mouseReleased', to); await new Promise((r) => setTimeout(r, 200));
      await check('Selecting the name and letting go outside keeps the box open, the words selected', nameIs('Dragged') + " && (() => { const i = document.querySelector('[data-cw-name]'); return i.selectionEnd > i.selectionStart; })()");
      await shot('workspace-rename');
      const save = await at('[aria-label="Save workspace name"]'); await mouse('mousePressed', save); await mouse('mouseReleased', save);
      await check('Save keeps it', `!document.querySelector('[data-cw-name]') && document.querySelector('[data-cw-tab="${id}"]').textContent === 'Dragged'`);
      await openName(); const cancel = await at('[aria-label="Cancel editing the name"]'); await mouse('mousePressed', cancel); await mouse('mouseReleased', cancel);
      await check('Cancel closes it, the name kept', `!document.querySelector('[data-cw-name]') && document.querySelector('[data-cw-tab="${id}"]').textContent === 'Dragged'`);
      await openName(); await mouse('mousePressed', to); await mouse('mouseReleased', to);
      await check('A real click outside closes it', "!document.querySelector('[data-cw-name]')");
      await openName(); await rename('Intraday');
      // The look since 2026-12-17 (A1-Priv TradeHub/ui/look-v2-refine.css): the selected subtab wears the soft lilac
      // selection fill every selected segment wears (--v2-sel), unselected ones none.
      await check('The selected subtab has the selection fill', `(() => {
        const el = document.querySelector('[data-cw-tab="${id}"]'), style = getComputedStyle(el);
        const other = [...document.querySelectorAll('[data-cw-tab]')].find((b) => b !== el);
        const clear = (c) => !c || c === 'transparent' || /rgba\([^)]*,\s*0\)$/.test(c);
        return !clear(style.backgroundColor) && (!other || getComputedStyle(other).backgroundColor !== style.backgroundColor);
      })()`);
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
      await check('A chart keeps its own interval', `${node(a)}?.querySelector('[data-ch-tf].is-on')?.dataset.chTf === '15m'`);
      await check('An ungrouped chart shows a plain grey ball, no icon', `(() => {
        const el = ${node(a)}.querySelector('[data-cw-link]'), dot = el.querySelector('.cw-dot');
        return !el.textContent && !el.querySelector('svg') && dot.offsetWidth > 0 && getComputedStyle(dot).backgroundColor === 'rgb(118, 118, 126)';
      })()`);
      await palette(a, 'blue');
      await check('The grouped chart shows its solid colour dot', `(() => {
        const el = ${node(a)}.querySelector('[data-cw-link]'), dot = el.querySelector('.cw-dot');
        return !el.textContent && !el.querySelector('svg') && dot.offsetWidth > 0 && getComputedStyle(dot).backgroundColor === 'rgb(168, 202, 255)' &&
          getComputedStyle(dot).backgroundImage === 'none';
      })()`);
      await click(quoted(a) + ' [data-cw-link] .cw-dot');
      await check('Clicking the dot opens the picker on its selected color', "document.querySelector('[data-cw-color=blue][aria-pressed=true]')");
      await click('[data-cw-color=blue]');
      const rail = await add('Intraday', 'Watchlist');
      await palette(rail, 'blue');
      await click(quoted(rail) + ' [data-sym="NVDA"]');
      await check('Choosing a watchlist row updates the chart', hasTicker(a, 'NVDA'));
      if (width > 600) await check('Ungrouped chart still shows its own ticker', hasTicker(b, 'SPY'));
      const level = await add('Intraday', 'Levels');
      const stats = await add('Intraday', 'Key Stats');
      const group = await run('workspaces.group', { cards: [level, stats].join(','), color: 'blue' });
      assert(group.ok, JSON.stringify(group));
      await check('Iris links Levels and Key Stats', `${node(level)}?.dataset.tickerGroup === 'blue' && ${node(stats)}?.dataset.tickerGroup === 'blue'`);
      const changed = await run('workspaces.ticker', { card: 'NVDA', symbol: 'META', workspace: 'Intraday', kind: 'chart' });
      assert(changed.ok, JSON.stringify(changed));
      await check('Iris replaces a chart ticker and linked cards follow', `${hasTicker(a, 'META')} && ${hasTicker(level, 'META')} && ${hasTicker(stats, 'META')}`);
      if (width === 1280) {
        market.state.iris.plan.push([{ type: 'tool_call', id: 'w1', name: 'workspaces', args: { action: 'ticker', args: { card: 'META', symbol: 'MU', workspace: 'Intraday', kind: 'chart' } } }, { type: 'wait' }, { type: 'done', ok: true, text: 'Changed META to MU.' }]);
        await say('Replace META with MU on the linked chart in Intraday', 'text');
        await check('Iris typed command reaches the right chart and its linked cards', hasTicker(a, 'MU'));
        assert(market.posted.iris.some(({ text }) => /open tab: charts/.test(text) && /Replace META with MU/.test(text)), JSON.stringify(market.posted.iris.map((b) => b.text)));
        market.state.iris.plan.push([{ type: 'tool_call', id: 'w2', name: 'workspaces', args: { action: 'recolor', args: { from: 'blue', to: 'mint' } } }, { type: 'wait' }, { type: 'done', ok: true, text: 'Changed the blue group to mint.' }]);
        await say('Recolor the blue group to mint', 'voice');
        await check('Iris voice transcript recolors the whole group', `[${node(a)}, ${node(level)}, ${node(stats)}].every(c => c.dataset.tickerGroup === 'mint')`);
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
      await check('Switching subtabs repaints both at once (no fade, no dark text on the one left)', `(() => {
        const left = getComputedStyle(document.querySelector('[data-cw-tab=overview]')), on = getComputedStyle(document.querySelector('[data-cw-tab="${id}"]'));
        // look-v2: the one left drops the selection fill at once (its text color may match the selected one's ink).
        return left.backgroundColor !== on.backgroundColor && parseFloat(left.transitionDuration) === 0 && parseFloat(on.transitionDuration) === 0;
      })()`, 1);
      await check('"+" stays the last button, so new buttons never slide under the cursor', "document.querySelector('.cw-actions > :last-child')?.matches('[data-cw-new]')");
      await check('Switching away kept the custom layout', `${ws}.querySelectorAll('[data-card]').length === 5`);
      await check('Page does not overflow horizontally', 'document.documentElement.scrollWidth <= innerWidth + 1');
      await shot('workspaces-' + width);
      if (width !== 1280) await checkWarmSets();

      if (width === 1280) {
        const made = await run('workspaces.create', { name: 'Twelve' });
        assert(made.ok, JSON.stringify(made));
        await claude('Add twelve charts to this subtab', 'addCharts', { symbols: 'AMD,NVDA,MU,TSLA,META,PLTR,AAPL,MSFT,QQQ,SPY,AVGO,GOOG' });
        await check('Iris adds a twelve-ticker list to the active subtab', `${ws}.querySelectorAll('[data-home-card=chart]').length === 12`);
        const twelve = await js(`return [...${ws}.querySelectorAll('[data-home-card=chart]')].map(el => el.dataset.card);`);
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
        await check('Compact cards show a single ticker header and separate OHLC row', `
          (() => { const card = ${node(twelve[0])}, stage = card.querySelector('.ch-stage').getBoundingClientRect();
          const metrics = card.querySelector('.cw-chart-metrics .ch-read').getBoundingClientRect(), range = card.querySelector('[data-cw-tf]');
          return card.querySelector('.ch-bottom [data-ch-ind]') && !!card.querySelector('.cw-chart-caption [data-ch-sym]') && metrics.bottom <= stage.top + 1 &&
            stage.height >= card.clientHeight * .60 && range.offsetParent && !card.querySelector('.ch-bottom .ch-seg').offsetParent; })()`);
        await shot('workspaces-twelve');
        await click(quoted(twelve[0]) + ' [data-ch-ind]');
        await check('Compact indicator menu opens above the footer and within the card', `
          (() => { const card = ${node(twelve[0])}, menu = card.querySelector('[data-ch-indmenu]');
          const m = menu.getBoundingClientRect(), c = card.getBoundingClientRect(), footer = card.querySelector('.ch-bottom').getBoundingClientRect();
          return !menu.hidden && m.width <= c.width && m.top >= c.top && m.bottom <= footer.top + 1; })()`);
        await click(quoted(twelve[0]) + ' [data-ch-ind]');
        const twelveId = await js('return window._tbOps.chartWorkspace.current();');
        await checkWarmSets({ id: twelveId, symbol: 'AMD' });
        await click('[data-cw-tab="' + twelveId + '"]');
        const survivor = await add('Twelve', 'Watchlist');
        await claude('Remove chart number 2', 'removeCharts', { charts: '2' }, 'voice', false);
        await js(`const session = (await import('./TradeHub/iris/app.js')).getNeoApp().session; window.__chartSession = session; return true;`);
        await check('The specific-chart confirmation names the exact subtab and ticker', `window.__chartSession.pending()?.q?.includes('Twelve (NVDA)')`);
        await say('yes');
        await check('Iris removes only the selected chart', `!${node(twelve[1])} && ${ws}.querySelectorAll('[data-home-card=chart]').length === 11`);
        await claude('Remove all charts on this subtab', 'removeCharts', { all: true }, 'text', false);
        await check('Bulk removal asks once and states the count', `window.__chartSession.pending()?.q?.includes('Remove 11 charts from Twelve')`);
        await say('no');
        await check('Declining keeps all eleven charts', `!window.__chartSession.pending() && ${ws}.querySelectorAll('[data-home-card=chart]').length === 11`);
        await claude('Remove all charts on this subtab', 'removeCharts', { all: true }, 'text', false);
        await check('Bulk removal confirmation returns', `window.__chartSession.pending()?.q?.includes('Remove 11 charts')`);
        await click('[data-cw-tab="' + id + '"]');
        await say('yes');
        await check('Confirming after a tab switch keeps the other workspace intact', `${ws}.dataset.cwWorkspace === '${id}' && ${ws}.querySelectorAll('[data-home-card=chart]').length === 2`);
        await js(`return window._tbOps.chartWorkspace.tabs().find(t => t.name === 'Twelve').id;`).then((bulkId) => click('[data-cw-tab="' + bulkId + '"]'));
        await check('The original workspace retains its watchlist after removing every chart', `${node(survivor)} && !${ws}.querySelector('[data-home-card=chart]')`);
        await claude('Add two charts', 'addCharts', { count: 2 });
        await check('Iris adds a count of default charts in one operation', `${ws}.querySelectorAll('[data-home-card=chart]').length === 2`);
        await click('[data-cw-tab="' + id + '"]');
        await js(`window.open = (url, name, options) => (window.__detach = { url, name, options, focus() {} }); return true;`);
        await click('[data-cw-detach]');
        const request = await js('return window.__detach;');
        assert(request.options.includes('popup') && new global.URL(request.url).searchParams.get('chartWorkspace') === id);
        assert(await js("return !!document.querySelector('.tb-navtab');"));
        await c.send('Page.navigate', { url: URL + '?chartWorkspace=' + id });
        await check('Detached URL opens only its selected workspace', `document.querySelector('[data-detached]') && ${ws}?.dataset.cwWorkspace === '${id}' && !document.querySelector('.tb-navtab')`);
        await check('Detached workspace restores synced chart tickers', hasTicker(a, 'AAPL'));
        await check('Detached mode has a single workspace toolbar and matching window title', `document.title === 'Intraday · TradeHub' &&
          document.querySelector('.cw-window-brand')?.textContent === 'TradeHub' && document.querySelector('.cw-chrome [data-cw-add]') && !document.querySelector('[data-cw-detach]')`);
        await check('Detached Charts have the Iris dock', "document.querySelector('[data-nq-launch]')");
        await claude('Set all charts to 1 hour', 'viewCharts', { tf: '1h' });
        await check('Iris edits the detached subtab', "window._tbOps.charts.get().tf === '1h'");
        await shot('workspaces-detached');
        // The popped-out window is a copy beside the TradeHub tab: it must never answer or send the
        // one-tab-per-page claim (tradehub.html head), or the tab it came from closes itself.
        assert.deepEqual(await js(`let closed = false; window.close = () => { closed = true; };
          const heard = [], bc = new BroadcastChannel('a1-single-tab');
          bc.onmessage = (e) => heard.push(e.data);
          bc.postMessage({ type: 'claim', page: 'tradehub.html', born: 0 });
          bc.postMessage({ type: 'claim', page: 'tradehub.html', born: Date.now() * 2 });
          await new Promise((r) => setTimeout(r, 400)); bc.close();
          return { heard: heard.length, closed };`), { heard: 0, closed: false }, 'detached window took part in the one-tab claim');
        console.log('  ok Detached window leaves the original TradeHub tab alone');
      }
    }
    await size(1280, 1024); await boot({ watchlist: ['AMD'], docs: {} }); await checkPopout();
    console.log('\nChart workspace browser checks passed. ' + market.asked.filter((r) => r.p === '/bars').length + ' bar requests during all scenarios.');
  } finally { c.ws.close(); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
