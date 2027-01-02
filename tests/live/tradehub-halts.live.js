// The Halted label (Batch 31, A1-Priv TradeHub/ui/halt-tag.js) in the real page on a desktop, a tablet and a phone: the
// Watchlist, the chart header, Portfolio, the Journal's open positions, Control ▸ Alerts, and gone again once it trades.
// Run: CDP_PORT=9481 [W=390] node tests/live/tradehub-halts.live.js   (SHOTS_DIR=... keeps pictures)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, CLOCK } = require('./quant-mock.js');
let fail = 0;
const ok = (name, cond, extra) => { if (!cond) fail++; console.log((cond ? '  ok   ' : '  FAIL ') + name + (cond || extra === undefined ? '' : '  -> ' + JSON.stringify(extra).slice(0, 600))); };
const D = 86400000, leg = (id, action, at, qty, price) => ({ id, action, datetime: new Date(at).toISOString(), qty, price, fee: 0 });
const journal = { savedAt: CLOCK - 3600000, t_1: { id: '1', source: 'webull', ticker: 'NVDA', createdAt: CLOCK - 3 * D, status: 'OPEN', legs: [leg('a', 'BUY', CLOCK - 3 * D, 2, 100)] } };
const pos = (ticker) => ({ ticker, shares: 40, avgCost: 150, currentPrice: 185.1, marketValue: 7404, unrealizedPnL: 1404, unrealizedPct: 23.4 });
(async () => {
  const api = quantApi(), base = api.mock.handle.bind(api.mock);
  const mock = { ...api.mock, handle: (req) => (new URL(req.url).pathname === '/api/portfolio/summary' && req.method === 'GET'
    ? { json: { ok: true, data: { account: { totalValue: 48213, cashBalance: 9120, buyingPower: 9120, dayPnL: 312, unrealizedPnL: 2808 }, positions: [pos('NVDA'), pos('AMD')], orders: [], history: [], activities: [], errors: {} } } } : base(req)) };
  const c = await connect({ mock }), errs = [];
  try {
    await c.send('Page.enable'); await c.send('Runtime.enable');
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
    c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
    const { js, until, size, boot, tab, shot } = driver(c);
    const shown = (scope, sym) => `[...document.querySelectorAll('${scope} [data-halt="${sym}"]')].some(function(e){ var r=e.getBoundingClientRect(); return !e.hidden && r.width > 20 && r.height > 8 && /^Halted/.test(e.textContent); })`;
    const inside = () => js(`return { page: document.documentElement.scrollWidth <= innerWidth + 1, cut: [...document.querySelectorAll('.tb-halt:not([hidden])')].filter(function(e){ return e.offsetParent && e.scrollWidth > e.clientWidth + 1; }).length };`);
    for (const w of process.env.W ? [Number(process.env.W)] : [1504, 820, 390]) {
      console.log('\n' + w + ' px');
      api.state.halts = { NVDA: { at: CLOCK - 300000, code: 'T1', why: 'news pending', resume: null } };
      await size(w, w < 600 ? 844 : 950);
      await boot({ docs: { 'dashboards/tradeboard_journal': journal }, ls: { tradehub_journal_view: 'trades' } });
      await tab('portfolio');
      ok('Portfolio: NVDA halted, AMD not', await until(shown('main,body', 'NVDA'), 12000) && await js(`return !(${shown('body', 'AMD')});`), await js(`return [...document.querySelectorAll('[data-halt]')].map(function(e){return e.outerHTML;}).slice(0,6);`));
      let f = await inside(); ok('...nothing cut or sideways', f.page && !f.cut, f); await sleep(600); await shot('halt-portfolio-' + w);
      await tab('journal');
      ok('Journal, open positions', await until(shown('[data-open-positions]', 'NVDA'), 10000));
      await js(`document.querySelector('[data-open-positions]').scrollIntoView({block:'center'}); 1`); await sleep(500);
      f = await inside(); ok('...nothing cut or sideways', f.page && !f.cut, f); await shot('halt-journal-' + w);
      await tab('charts');
      ok('the chart header', await until(shown('.ch-head', 'NVDA'), 15000), await js(`return [...document.querySelectorAll('.ch-head')].map(function(e){return e.outerHTML.slice(0,400);});`));
      const row = await js(`var e=document.querySelector('.ch-row [data-halt="NVDA"]'); return e ? [e.hidden, e.textContent, e.title] : null;`);
      ok('the Watchlist row, with the reason', !!row && !row[0] && row[1] === 'Halted · News pending' && /No resume time yet/.test(row[2]), row);
      f = await inside(); ok('...nothing cut or sideways', f.page && !f.cut, f); await sleep(500); await shot('halt-charts-' + w);
      if (w > 1000) {
        const before = await js(`return document.querySelector('.ch-row[data-sym="NVDA"]').getBoundingClientRect().width;`);
        api.state.halts = {};
        await js(`return import('./TradeHub/ui/alerts.js').then(function(m){ return m.startAlerts().tick(); }).then(function(){return 1;});`);
        ok('trading again: every label goes at the next check', await until(`[...document.querySelectorAll('[data-halt]')].every(function(e){return e.hidden;})`, 6000));
        ok('...and the row keeps its width', before === await js(`return document.querySelector('.ch-row[data-sym="NVDA"]').getBoundingClientRect().width;`));
      }
    }
    ok('no page errors', errs.length === 0, errs.slice(0, 3));
  } finally { await c.close?.(); }
  console.log(fail ? `\n${fail} failed` : '\nall passed'); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
