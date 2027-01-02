// Wash sale warnings (Batch 31 TH6) in the real page: the order ticket in Live, and Live Trades' open positions.
// Run: CDP_PORT=9494 [W=390] node tests/live/tradehub-wash.live.js   (SHOTS_DIR=... keeps pictures)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, CLOCK } = require('./quant-mock.js');
let fail = 0;
const ok = (name, cond, extra) => { if (!cond) fail++; console.log((cond ? '  ok   ' : '  FAIL ') + name + (cond || extra === undefined ? '' : '  -> ' + JSON.stringify(extra).slice(0, 700))); };
const DAY = 86400000, iso = (n) => new Date(CLOCK - n * DAY).toISOString(); let k = 0;
const row = (ticker, qty, buy, bp, sell, sp) => { const id = 'x' + ++k; return ['t_' + id, { id, source: 'manual', ticker, market: 'STOCK', direction: 'LONG', status: sell == null ? 'OPEN' : 'CLOSED', createdAt: CLOCK - buy * DAY,
  legs: [{ action: 'BUY', datetime: iso(buy), qty: String(qty), price: String(bp), fee: '0' }, ...(sell == null ? [] : [{ action: 'SELL', datetime: iso(sell), qty: String(qty), price: String(sp), fee: '0' }])] }]; };
// NVDA sold at a $212 loss five days ago. AMD held: 10 old shares far above the market, 5 bought last week.
const journal = { savedAt: CLOCK, ...Object.fromEntries([row('NVDA', 10, 20, 200, 5, 178.8), row('AMD', 10, 90, 900), row('AMD', 5, 6, 880)]) };
(async () => {
  const api = quantApi(), c = await connect({ mock: api.mock }), errs = [];
  try {
    await c.send('Page.enable'); await c.send('Runtime.enable');
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
    c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
    const { js, until, size, boot, tab, shot } = driver(c), W = `(document.querySelector('.ot-scrim [data-ot-wash]')||{textContent:'none'}).textContent`;
    const symbol = (s) => js(`var i=document.querySelector('.ot-scrim [data-ot-symbol]'); i.value='${s}'; i.dispatchEvent(new Event('input',{bubbles:true})); 1`);
    for (const w of process.env.W ? [Number(process.env.W)] : [1440, 390]) {
      console.log('\n' + w + ' px');
      await size(w, w < 600 ? 844 : 1000);
      await boot({ docs: { 'dashboards/tradeboard_journal': journal }, ls: { tb_live_modes: '{"trading":"paper","cortex":"paper"}', tradehub_journal_view: 'trades' } });
      await tab('trading'); await until(`!!document.querySelector('[data-trade-new]')`, 15000); await js(`document.querySelector('[data-trade-new]').click(); 1`);
      ok('the ticket is up', await until(`!!document.querySelector('.ot-scrim [data-ot-symbol]')`, 15000));
      await symbol('NVDA'); await sleep(900);
      ok('on Paper: no warning', (await js(`return ${W};`)) === '', await js(`return ${W};`));
      await js(`document.querySelector('[data-trading-tab] [data-trade-mode="live"]').click(); 1`);
      ok('in Live: buying NVDA back says what it undoes', await until(`/^You sold NVDA at a loss of \\$212\\.00 on .* Buying before .* makes that a wash sale\\.$/.test(${W})`, 8000), await js(`return ${W};`));
      const fit = await js(`var e=document.querySelector('.ot-scrim [data-ot-wash]'), r=e.getBoundingClientRect(); e.scrollIntoView({block:'center'}); return {cut:e.scrollWidth-e.clientWidth, h:r.height, page:document.documentElement.scrollWidth<=innerWidth+1};`);
      ok('...whole, on the ticket', fit.cut <= 1 && fit.h > 20 && fit.page, fit);
      await sleep(400); await shot('wash-ticket-' + w);
      await js(`document.querySelector('.ot-scrim [data-ot-side="short"]').click(); 1`);
      ok('shorting it: no warning', await until(`${W}===''`, 3000), await js(`return ${W};`));
      await js(`document.querySelector('.ot-scrim [data-ot-side="buy"]').click(); 1`); await symbol('MSFT');
      ok('another stock: no warning', await until(`${W}===''`, 3000), await js(`return ${W};`));
      await js(`document.querySelector('[data-trading-tab] [data-trade-mode="paper"]').click(); 1`);
      await js(`document.querySelector('.ot-scrim [data-ot-cancel]').click(); 1`); await tab('journal');
      ok('the open AMD position says so', await until(`/^Selling only the older shares before .* would be a wash sale$/.test((document.querySelector('[data-open-pos=AMD] [data-open-wash]:not([hidden])')||{}).textContent||'')`, 12000), await js(`return (document.querySelector('[data-open-positions]')||{}).textContent;`));
      ok('Iris reads it with the position', await js(`return /wash sale/.test(window._tbOps.openPositions.get().positions[0].washSale||'');`));
      await js(`document.querySelector('[data-open-positions]').scrollIntoView({block:'center'}); 1`); await sleep(400); await shot('wash-position-' + w);
    }
    ok('no page errors', errs.length === 0, errs.slice(0, 3));
  } finally { await c.close?.(); }
  console.log(fail ? `\n${fail} failed` : '\nall passed'); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
