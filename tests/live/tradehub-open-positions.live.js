// The Journal's Open positions (A1-Priv TradeHub/ui/open-positions.js; Tony 2026-12-28) in the real page, on a desktop, a
// tablet and a phone: open P&L in Live Trades and in Helios's journals, when each Helios position expires, and Iris.
// Run: CDP_PORT=9471 [W=390] node tests/live/tradehub-open-positions.live.js   (about a minute; SHOTS_DIR=... keeps pictures)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, CLOCK } = require('./quant-mock.js');
const { BOT, fakeBot } = require('./cortex-mock.js');
let fail = 0;
const ok = (name, cond, extra) => { if (!cond) fail++; console.log((cond ? '  ok   ' : '  FAIL ') + name + (cond || extra === undefined ? '' : '  -> ' + JSON.stringify(extra).slice(0, 700))); };

const D = 86400000, buy = (id, at, qty, price) => ({ id, side: 'buy', at, qty, price });
const swing = (bars) => ({ tf: '1d', bars, style: 'swing', side: 'long' });
const held = (id, symbol, days, qty, entry, hold, strategy) => ({ id, strategy, version: 1, symbol, side: 'long', opened: CLOCK - days * D, closed: CLOCK - days * D, pnl: null, r: null, status: 'held', entry, stop: entry * 0.9, stopNow: entry * 0.9, target: entry * 1.2,
  why: 'fixture', stopMoves: [], fills: [buy(id + 'f', CLOCK - days * D, qty, entry)], hold });
const paper = [held('p1', 'NVDA', 13, 2, 150, swing(10), 'rs-momentum-swing'), held('p2', 'AMD', 1, 3, 100, swing(15), 'trend-ma-pullback'),
  held('p3', 'SPY', 0.05, 1, 500, { tf: '5m', bars: null, style: 'day', side: 'long' }, 'gap-fade'), held('p4', 'QQQ', 5, 1, 400, { tf: '1d', bars: null, style: 'invest', side: 'long' }, 'trend-hold')];
const shadow = Array.from({ length: 40 }, (_, i) => ({ symbol: 'S' + i, side: 'long', shares: 2, entry: 100, entryT: CLOCK - (i % 6 + 1) * D, mark: 101, markT: CLOCK - 60000, pnl: 2, ret: 0.01, stop: 90, target: null, strategy: 'gap-fade', version: 2, name: 'Gap Fade', asOf: CLOCK, hold: swing(8) }));
const leg = (id, action, at, qty, price) => ({ id, action, datetime: new Date(at).toISOString(), qty, price, fee: 0 });
const journal = { savedAt: CLOCK - 3600000,
  t_1: { id: '1', source: 'webull', ticker: 'NVDA', createdAt: CLOCK - 3 * D, status: 'OPEN', legs: [leg('a', 'BUY', CLOCK - 3 * D, 2, 100)] },
  t_2: { id: '2', source: 'webull', ticker: 'NVDA', createdAt: CLOCK - 2 * D, status: 'OPEN', legs: [leg('b', 'BUY', CLOCK - 2 * D, 2, 120)] },
  t_3: { id: '3', source: 'webull', ticker: 'AMD', createdAt: CLOCK - 2 * D, status: 'CLOSED', legs: [leg('c', 'BUY', CLOCK - 2 * D, 1, 100), leg('d', 'SELL', CLOCK - D, 1, 110)] } };

(async () => {
  const api = quantApi(), bot = fakeBot(), base = api.mock.handle.bind(api.mock);
  const mock = { ...api.mock, patterns: [...api.mock.patterns, BOT + '/*'], handle: (req) => {
    if (!req.url.startsWith(BOT)) return base(req);
    const u = new URL(req.url);
    if (req.method === 'GET' && u.pathname === '/trades') return { json: { ok: true, trades: paper } };
    if (req.method === 'GET' && u.pathname === '/shadow/trades') return { json: { ok: true, trades: [], open: shadow, next: null } };
    return bot.handle(req);
  } };
  const c = await connect({ mock }), errs = [];
  try {
    await c.send('Page.enable'); await c.send('Runtime.enable');
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
    c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
    const { js, until, size, boot, tab, shot } = driver(c);
    const S = "document.querySelector('[data-open-positions]')", ops = 'window._tbOps.openPositions.get()';
    const show = async (name) => { await js(`${S}.scrollIntoView({block:'center'}); 1`); await sleep(500); await shot(name); };
    const fits = () => js(`var s=${S}, r=s.getBoundingClientRect(); return { page: document.documentElement.scrollWidth <= innerWidth, cut: [...s.querySelectorAll('.tbop-c, .tbop-c .at, .tbop-c .pnl, .tbop-sum')].filter(function(e){ var b=e.getBoundingClientRect(); return b.width && (b.right > r.right + 0.5 || b.left < r.left - 0.5); }).length, tight: [...s.querySelectorAll('.tbop-c')].filter(function(e){ return e.querySelector('.sym').getBoundingClientRect().left - e.getBoundingClientRect().left < 10; }).length + (s.querySelector('h3').getBoundingClientRect().left - r.left < 10 ? 1 : 0), blank: [...s.querySelectorAll('.tbop-c .pnl, .tbop-sum b')].filter(function(e){ return !/\\d/.test(e.textContent); }).length };`);
    const book = async (kind, n) => { await tab('cortex'); await js("document.querySelector('[data-ncx-sub=\"journal\"]').click(); 1"); await until("document.querySelector('[data-ncx-jkind]')"); await js(`document.querySelector('[data-ncx-jkind="${kind}"]').click(); 1`); return until(`${S} && ${S}.dataset.openPositions === '${kind === 'paper' ? 'cortex' : 'cortex-' + kind}' && ${ops}.open === ${n}`); };

    for (const w of process.env.W ? [Number(process.env.W)] : [1504, 1024, 390]) {
      console.log('\n' + w + ' px');
      await size(w, w < 600 ? 844 : 950);
      await boot({ quant: true, docs: { 'dashboards/tradeboard_journal': journal }, ls: { tradehub_journal_view: 'trades' } });
      await tab('journal');
      ok('Live Trades: one card for the two NVDA lots, priced', await until(`${S} && ${ops}.open === 1 && ${ops}.withoutPrice === 0`));
      let g = await js(`return ${ops};`);
      const p = g && g.positions[0];
      ok('...4 shares at the average $110, P&L = the move times the shares', p && p.shares === 4 && p.entry === 110 && Math.abs(p.openPnL - (p.price - 110) * 4) < 0.01 && Math.abs(g.openPnL - p.openPnL) < 0.01, g);
      ok('...and no expiry on Tony\'s own trades', await js(`return !${S}.querySelector('[data-open-expires]');`));
      let f = await fits(); ok('...nothing cut, sideways, against an edge or without its P&L on screen', f.page && f.cut === 0 && f.tight === 0 && f.blank === 0, f);
      await show('open-live-' + w);
      await js(`${S}.querySelector('[data-open-pos="NVDA"]').click(); 1`);
      ok('...a click on two lots lists them', await until("/^2 trades/.test(document.querySelector('.tbj-count').textContent)"));

      ok('Helios Paper: four open', await book('paper', 4));
      await until(`${ops}.withoutPrice === 0`, 5000);
      const cards = await js(`return [...${S}.querySelectorAll('.tbop-c')].map(function(e){ var q=function(s){ var x=e.querySelector(s); return x ? x.textContent : null; }; return [q('.sym'), q('.at'), q('.note'), q('.left')]; });`);
      ok('...soonest first: SPY today, NVDA, AMD, then QQQ with no limit', cards.map((x) => x[0]).join() === 'SPY,NVDA,AMD,QQQ', cards);
      ok('...the exact moment, in the viewer\'s zone, spelled out', await js(`var w=window.tbWhen, at=Date.parse('2026-11-12T15:55:00-05:00'); return ${S}.querySelector('.at').textContent === w.longDay(at) + ', ' + w.time(at, { zoneName: false });`), cards);
      ok('...days held, and no limit said plainly', /^\d+ of 10 trading days held$/.test(cards[1][2]) && cards[3][1] === 'No time limit', cards);
      f = await fits(); ok('...nothing cut, sideways, against an edge or without its P&L on screen', f.page && f.cut === 0 && f.tight === 0 && f.blank === 0, f);
      await show('open-paper-' + w);
      await js(`${S}.querySelector('[data-open-pos="NVDA"]').click(); 1`);
      ok('...a click opens the trade, which says when it expires too', await until("/Expires\\w+day, /.test((document.querySelector('[data-position-editor=\"NVDA\"] .tbpe-stat.is-exp')||{}).textContent || '')"));
      await sleep(400); await shot('open-trade-' + w);
      await js("window._tbOps.journal.closeModal(); 1");

      const quotes = api.state.calls ? api.state.calls.length : 0;
      ok('Helios Shadow: 40 open, a few shown', await book('shadow', 40) && await js(`return ${S}.querySelectorAll('.tbop-c').length === ${w < 600 ? 4 : 6} && Math.abs(${ops}.openPnL - 80) < 0.01;`), quotes);
      await js(`${S}.querySelector('[data-open-more]').click(); 1`);
      ok('...more on a press, then fewer', await js(`return ${S}.querySelectorAll('.tbop-c').length === ${w < 600 ? 28 : 30};`));
      await js("window._tbOps.openPositions.showFewer(); 1");
      // Iris (rulebook 23): reads the section on screen, answers when Helios's positions expire, and opens the whole list.
      await js("import('./TradeHub/iris/app.js').then(function(m){ window.__tbNeoApp = m.getNeoApp(); }); 1"); await until('window.__tbNeoApp && window.__tbNeoApp.session', 8000);
      const read = (id) => js(`const R = (await import(new URL('TradeHub/iris/registry.js', location.href).href)).Registry; return JSON.stringify(await R.reader('${id}').def.read({}));`).then(JSON.parse);
      const seen = await read('journal.open'), ends = await read('cortex.expiries');
      ok('Iris reads the open section and each expiry', seen.open === 40 && ends.open === 4 && ends.positions[0].symbol === 'SPY' && /^Thursday, November 12, /.test(ends.positions[0].expires) && ends.positions[1].held === cards[1][2].replace(' held', ''), { seen: seen.open, ends });
      const all = JSON.parse(await js("return JSON.stringify(await window.__tbNeoApp.session.actions.run('journal.openPositions', { show: 'all' }, { who: 'tony' }));"));
      ok('...and shows all of them, undoable', all.ok && await js(`return ${S}.querySelectorAll('.tbop-c').length === 40;`) && await js(`await window.__tbNeoApp.session.actions.undo(); return ${S}.querySelectorAll('.tbop-c').length < 10;`), all);
      ok('Helios Live (mock): its one open trade', await book('live', 1));
      await js(`document.querySelector('[data-journal-view] [data-seg="edge"]').click(); 1`);
      ok('leaving Trades takes the section and its hooks away', await until(`!${S} && !window._tbOps.openPositions`));
    }
    // A split between the buy and today (Tony 2026-12-28, SNDK): core/trade-splits.js. The buy is 8 times today's price on
    // the old basis; the split went ex two days ago. The page learns it after its first draw, and from the device on the next.
    console.log('\nsplit');
    const W = process.env.W ? Number(process.env.W) : 1504;
    api.state.splits = { AMD: [{ t: CLOCK - 2 * D, ratio: 8, ex: '2026-11-10' }] };
    const old = { savedAt: CLOCK - 3600000, t_9: { id: '9', source: 'webull', ticker: 'AMD', createdAt: CLOCK - 9 * D, status: 'OPEN', legs: [leg('z', 'BUY', CLOCK - 9 * D, 1, 4800)] } };
    await size(W, W < 600 ? 844 : 950);
    await boot({ quant: true, docs: { 'dashboards/tradeboard_journal': old }, ls: { tradehub_journal_view: 'trades' } });
    await tab('journal');
    ok('1 share at $4,800 before an 8-for-1 is 8 at $600', await until(`${S} && ${ops}.open === 1 && ${ops}.positions[0].shares === 8 && ${ops}.positions[0].entry === 600 && ${ops}.withoutPrice === 0`), await js(`return ${S} && ${ops};`));
    const one = await js(`return ${ops}.positions[0];`);
    ok('...its P&L is the move on 8 shares', one && Math.abs(one.openPnL - (one.price - 600) * 8) < 0.01, one);
    ok('...the journal row says the same', await js("return [...document.querySelectorAll('.tb-money')].some(function(e){return e.textContent.trim()==='$600.00';}) && ![...document.querySelectorAll('.tbj-page td, .tbj-m-sub')].some(function(e){return /In \\$4,800|^\\$4,800\\.00$/.test(e.textContent) && !e.classList.contains('mut');});"));
    ok('...the split is kept on this device for the next page', await js("return /AMD/.test(localStorage.getItem('tb_splits_v1')||'');"));
    await show('split-' + W);
    await js(`${S}.querySelector('[data-open-pos="AMD"]').click(); 1`);
    ok('...its trade says so and keeps the fill as reported', await until("/AMD split 8-for-1 on .*today that is 8 shares at \\$600\\.00/.test((document.querySelector('[data-trade-split]')||{}).textContent||'') && [...document.querySelectorAll('.tbmd input')].some(function(i){return i.value==='4800';})"), await js("return (document.querySelector('[data-trade-split]')||{}).textContent;"));
    await sleep(400); await shot('split-trade-' + W);
    ok('no page errors', errs.length === 0, errs);
  } finally { try { await c.send('Page.navigate', { url: 'about:blank' }); } finally { c.ws.close(); } }
  console.log(fail ? '\n' + fail + ' failed' : '\nall passed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
