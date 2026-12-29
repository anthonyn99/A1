// Every short in TradeHub is one orange, the order ticket's (Tony 2026-12-29): the colors the real page computes.
// Run: CDP_PORT=9473 node tests/live/tradehub-short-orange.live.js   (SHOTS_DIR=... keeps pictures)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, CLOCK } = require('./quant-mock.js');
const { BOT, fakeBot } = require('./cortex-mock.js');
let fail = 0;
const ok = (name, cond, extra) => { if (!cond) fail++; console.log((cond ? '  ok   ' : '  FAIL ') + name + (cond || extra === undefined ? '' : '  -> ' + JSON.stringify(extra).slice(0, 500))); };
const D = 86400000, ORANGE = 'rgb(237, 160, 124)';
const leg = (id, action, at, qty, price) => ({ id, action, datetime: new Date(at).toISOString(), qty, price, fee: 0 });
const journal = { savedAt: CLOCK - 3600000, t_1: { id: '1', source: 'webull', ticker: 'NVDA', direction: 'SHORT', createdAt: CLOCK - 2 * D, status: 'OPEN', legs: [leg('a', 'SHORT', CLOCK - 2 * D, 1, 200)] } };
const held = [{ id: 'p1', strategy: 'gap-fade', version: 1, symbol: 'AMD', side: 'short', opened: CLOCK - 3600000, closed: CLOCK - 3600000, pnl: null, r: null, status: 'held', entry: 170, stop: 180, stopNow: 180, target: 150, why: 'fixture', stopMoves: [],
  fills: [{ id: 'f', side: 'sell', at: CLOCK - 3600000, qty: 1, price: 170 }], hold: { tf: '5m', bars: null, style: 'day', side: 'short' } }];

(async () => {
  const api = quantApi(), bot = fakeBot(), base = api.mock.handle.bind(api.mock);
  const mock = { ...api.mock, patterns: [...api.mock.patterns, BOT + '/*'], handle: (req) => {
    if (!req.url.startsWith(BOT)) return base(req);
    if (req.method === 'GET' && new URL(req.url).pathname === '/trades') return { json: { ok: true, trades: held } };
    return bot.handle(req);
  } };
  const c = await connect({ mock });
  try {
    await c.send('Page.enable'); await c.send('Runtime.enable');
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
    const { js, until, size, boot, tab, shot } = driver(c);
    const css = (sel, prop) => js(`var e=document.querySelector(${JSON.stringify(sel)}); return e ? getComputedStyle(e)[${JSON.stringify(prop)}] : null;`);
    const is = async (name, sel, prop) => { const v = await css(sel, prop); ok(name, v === ORANGE, v); };
    await size(1504, 950);
    await boot({ quant: true, docs: { 'dashboards/tradeboard_journal': journal }, ls: { tradehub_journal_view: 'trades' } });
    await tab('journal');
    await until("document.querySelector('.tbop-c .side')");
    await is('the open position\'s Short', '.tbop-c .side', 'color');
    await is('the trades table\'s Short', '.tbj-tbl td.side', 'color');
    await js("document.querySelector('.tbj-tbl td.side').click(); 1");
    ok('the trade popup opens', await until("document.querySelector('.tbmd-dir button.short.on')"));
    await sleep(500); await shot('short-journal');
    await is('its Short button is the ticket\'s solid orange', '.tbmd-dir button.short.on', 'backgroundColor');
    await is('its SHORT label', '.tbmd-pill', 'color');
    await is('...and that label\'s outline', '.tbmd-pill', 'borderTopColor');
    await js("window._tbOps.journal.closeModal(); 1");
    await tab('cortex'); await js("document.querySelector('[data-ncx-sub=\"journal\"]').click(); 1"); await until("document.querySelector('[data-ncx-jkind]')");
    await js("document.querySelector('[data-ncx-jkind=\"paper\"]').click(); 1"); await until("document.querySelector('[data-open-pos=\"AMD\"]')");
    await is('a Helios short in its journal', '[data-open-pos="AMD"] .side', 'color');
    await js("document.querySelector('[data-open-pos=\"AMD\"]').click(); 1"); await until("document.querySelector('[data-position-editor=\"AMD\"]')");
    await sleep(1200); await shot('short-helios');
    await is('its window\'s SHORT label', '.tbmd-pill', 'color');
    await js("window._tbOps.journal.closeModal(); 1");
    await tab('scanner'); await until("document.getElementById('tradeboard-root') && [...document.styleSheets].some(function(x){ return /scanner\\.css/.test(x.href||''); })");   // its sheet loads with the tab
    const probe = await js(`var r=document.getElementById('tradeboard-root'), out={}, put=function(cls,attrs){ var e=document.createElement('span'); e.className=cls; for(var k in attrs||{}) e.setAttribute(k,attrs[k]); r.append(e); var s=getComputedStyle(e), v=[s.color,s.backgroundColor]; e.remove(); return v; };
      return { pill: put('nc-pill is-short')[0], word: put('nc-short')[0], scan: put('sc-short')[0], paper: put('pp-chip',{'data-tone':'short'})[0], ticket: put('ot-side is-on',{'data-ot-side':'short'})[1], send: put('ot-go',{'data-tone':'short'})[1], confirm: put('oc-go',{'data-tone':'short'})[1] };`);
    ok('Helios\'s moves and shadow table, the Scanner, Paper, the ticket and its confirmation', Object.values(probe).every((v) => v === ORANGE), probe);
  } finally { try { await c.send('Page.navigate', { url: 'about:blank' }); } finally { c.ws.close(); } }
  console.log(fail ? '\n' + fail + ' failed' : '\nall ok'); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
