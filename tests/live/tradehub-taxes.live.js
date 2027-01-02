// Journal ▸ Taxes (Batch 31 TH5) in the real page on a desktop, a tablet and a phone.
// Run: CDP_PORT=9491 [W=390] node tests/live/tradehub-taxes.live.js   (SHOTS_DIR=... keeps pictures)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, CLOCK } = require('./quant-mock.js');
const BOT = 'https://quant-bot.anthony-account-3.workers.dev';
let fail = 0;
const ok = (name, cond, extra) => { if (!cond) fail++; console.log((cond ? '  ok   ' : '  FAIL ') + name + (cond || extra === undefined ? '' : '  -> ' + JSON.stringify(extra).slice(0, 700))); };
const DAY = 86400000, at = (n) => CLOCK - n * DAY, iso = (n) => new Date(at(n)).toISOString();
let k = 0;
const row = (ticker, qty, buy, bp, sell, sp, extra = {}) => { const id = 'x' + ++k; return ['t_' + id, { id, source: 'manual', ticker, market: 'STOCK', direction: 'LONG', status: sell == null ? 'OPEN' : 'CLOSED', createdAt: at(buy),
  legs: [{ action: 'BUY', datetime: iso(buy), qty: String(qty), price: String(bp), fee: '0' }, ...(sell == null ? [] : [{ action: 'SELL', datetime: iso(sell), qty: String(qty), price: String(sp), fee: '0' }])], ...extra }]; };
// Short: NVDA +4,000, MSFT -650. TSLA's -200 loss 20 days ago is undone by the buy 12 days ago; AMD long +5,000; SOFI's loss 5 days ago stays open to a wash sale.
const journal = Object.fromEntries([row('NVDA', 40, 120, 100, 100, 200), row('MSFT', 10, 150, 465, 140, 400), row('AMD', 50, 500, 100, 60, 200), row('TSLA', 10, 30, 300, 20, 280), row('TSLA', 10, 12, 285),
  row('SOFI', 100, 40, 20, 5, 17), row('SPY', 1, 20, 5, 18, 9, { market: 'OPTION', netPnL: '400' }),
  // Thirty small wash sales in KO that even out: -10 each, undone by the next day's buy, the last round +300 (long enough to scroll).
  ...Array.from({ length: 30 }, (_, i) => row('KO', 10, 99 - i, 50, 98.5 - i, 49)), row('KO', 10, 69, 50, 68, 80)]);
journal.savedAt = at(0);
const year = new Date(CLOCK).getUTCFullYear();
const activity = [{ id: 'd1', type: 'DIVIDENDS', symbol: 'MSFT', date: `${year}-06-10`, amount: 120.5, currency: 'USD' }, { id: 'i1', type: 'INTERESTS', date: `${year}-07-01`, amount: 30, currency: 'USD' }, { id: 'w1', type: 'DEPOSIT', date: `${year}-07-02`, amount: 5000, currency: 'USD' }];
const botTrade = (id, symbol, pnl) => ({ id, symbol, side: 'long', strategy: 'test', status: 'closed', pnl, fills: [{ id: id + 'b', at: at(3), symbol, side: 'buy', qty: 10, price: 100 }, { id: id + 's', at: at(2), symbol, side: 'sell', qty: 10, price: 100 + pnl / 10 }] });
(async () => {
  const api = quantApi(), base = api.mock.handle.bind(api.mock); let asked = 0, down = false, shadow = 0;
  const mock = { ...api.mock, patterns: [...api.mock.patterns, BOT + '/*'], handle: (req) => {
    const u = new URL(req.url);
    if (u.pathname === '/api/portfolio/activities') { if (req.method !== 'GET') return { status: 204, text: '' }; asked++; return down ? { status: 500, json: { ok: false, error: 'down' } } : { json: { ok: true, items: activity } }; }
    if (req.url.startsWith(BOT)) { if (req.method === 'OPTIONS') return { status: 204, text: '' }; if (/shadow/.test(u.pathname + u.search)) shadow++;
      if (u.pathname === '/trades') return { json: { trades: [botTrade('b1', 'QQQ', 300)] } }; return { json: u.pathname === '/today' ? { events: [] } : {} }; }
    return base(req);
  } };
  const c = await connect({ mock }), errs = [];
  try {
    await c.send('Page.enable'); await c.send('Runtime.enable');
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
    c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
    const { js, until, size, boot, tab, shot } = driver(c);
    const text = (sel) => js(`return (document.querySelector('${sel}')||{}).textContent||'';`), nums = (s) => [...String(s).matchAll(/−?\$[\d,]+(?:\.\d\d)?/g)].map((m) => m[0]);
    const openTaxes = () => js(`[...document.querySelectorAll('[data-journal-view] button')].find(function(b){return b.textContent==='Taxes';}).click(); 1`);
    for (const w of process.env.W ? [Number(process.env.W)] : [1600, 820, 390]) {
      console.log('\n' + w + ' px'); asked = 0; down = false;
      await size(w, w < 600 ? 844 : 1000);
      await boot({ docs: { 'dashboards/tradeboard_journal': journal }, ls: { tradehub_journal_view: 'trades', tradehub_layout: '{}', 'tradehub_layout:dirty': '0' } });
      await tab('journal');
      ok('Taxes is beside Trades and Edge', await until(`[...document.querySelectorAll('[data-journal-view] button')].map(function(b){return b.textContent;}).join()==='Trades,Edge,Taxes'`, 15000), await text('[data-journal-view]'));
      ok('nothing is read from Webull before it opens', asked === 0, asked);
      await openTaxes();
      ok('not set up: gains show, no tax is invented', await until(`!!document.querySelector('[data-tx-est=setup]')&&/120\\.50/.test(document.querySelector('[data-tx-figs]').textContent)`, 15000), await text('[data-taxes]'));
      // Short: 4,000 - 650 - 300 (SOFI) = 3,050; TSLA's 200 is not allowed. Long 5,000.
      const f = nums(await text('[data-tx-figs]'));
      ok('the figures by hand', JSON.stringify(f) === JSON.stringify(['$8,050.00', '$3,050.00', '$5,000.00', '$120.50', '$30.00', '$4,850.00']), f);
      ok('TSLA is the wash sale; SOFI can still become one', /TSLA/.test(await text('[data-tx-wash] .tx-rows')) && /SOFI/.test(await text('[data-tx-open]')) && !/TSLA/.test(await text('[data-tx-open]')), await text('[data-tx-wash]'));
      const list = await js(`var e=document.querySelector('[data-tx-list=wash]'), c=e.closest('.tx-card').getBoundingClientRect(), n=e.children.length, more=e.classList.contains('has-more'); e.scrollTop=1e5; return {n:n, more:more, over:e.scrollHeight-e.clientHeight, side:e.scrollWidth-e.clientWidth, h:c.height, inside:e.getBoundingClientRect().bottom<=c.bottom, btn:/Show all/.test(document.querySelector('[data-taxes]').textContent)};`);
      ok('all 31 wash sales scroll inside their card, no Show all', list.n === 31 && list.more && list.over > 100 && list.side <= 1 && list.inside && list.h < 1000 && !list.btn, list);
      await js(`window._tbOps.taxes.year(${year}); 1`);
      ok('a redraw keeps the place', await js(`return document.querySelector('[data-tx-list=wash]').scrollTop>100;`));
      const bar = await js(`var e=document.querySelector('[data-tx-list=wash]'), r=e.getBoundingClientRect(), t=Math.max.apply(null,[...e.querySelectorAll('.tx-row')].map(function(x){return x.lastElementChild.getBoundingClientRect().right;})); return {text:t, free:r.right-t, card:e.closest('.tx-card').getBoundingClientRect().right-r.right};`);
      ok('the scrollbar runs beside the figures, inside the card', bar.free >= 12 && bar.card >= 0, bar);
      if (w > 1000) { await js(`document.querySelector('[data-tx-wash]')?.scrollIntoView({block:'center'}); 1`); const at = await js(`var r=document.querySelector('[data-tx-list=wash]').getBoundingClientRect(); return {x:r.right-5,y:r.top+r.height/2};`); await c.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x - 60, y: at.y, deltaX: 0, deltaY: -80 }); await sleep(250); await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y }); await sleep(250); await shot('taxes-bar-' + w); }
      await js(`document.querySelector('[data-tx-list=wash]').scrollTop=0; 1`);
      ok('the option is listed and not counted', /SPY/.test(await text('[data-tx-check]')) && /\$400\.00/.test(await text('[data-tx-check]')));
      ok('it checks itself against the Journal', await js(`return !!document.querySelector('[data-tx-self=ok]');`), await text('.tx-foot'));
      ok('five dates, the next one marked', await js(`return document.querySelectorAll('[data-tx-date]').length===5&&document.querySelectorAll('.tx-dates .is-next').length===1;`));
      ok('one read of Webull', asked === 1, asked);
      await sleep(500); await shot('taxes-empty-' + w);
      await js(`document.querySelector('[data-tx-setup]').click(); 1`);
      ok('Set up opens Tax settings', await until(`!!document.querySelector('[data-txs] [data-txs-status]')`, 5000));
      await js(`var s=document.querySelector('[data-txs-status]'); s.value='single'; s.dispatchEvent(new Event('change',{bubbles:true}));
        var put=function(k,v){var e=document.querySelector('[data-txs-'+k+']'); e.value=v; e.dispatchEvent(new Event('change',{bubbles:true}));}; put('other','80,000'); put('paid','$500'); 1`);
      ok('Colorado is filled in, and its rate needs no typing', await js(`return document.querySelector('[data-txs-state]').value==='CO'&&document.querySelector('[data-txs-stateRate]').closest('.txs-field').hidden&&/4\\.4%/.test(document.querySelector('[data-txs]').textContent);`));
      await sleep(500); await shot('taxes-settings-' + w);
      const pop = await js(`var b=document.querySelector('[data-txs]'), r=b.getBoundingClientRect(); return {in:r.left>=0&&r.right<=innerWidth+1, over:b.querySelector('.stp-body').scrollWidth-b.querySelector('.stp-body').clientWidth, sw:b.querySelectorAll('input.tb-sw').length};`);
      ok('the popup fits, with a switch a journal', pop.in && pop.over <= 1 && pop.sw === 4, pop);
      await js(`document.querySelector('[data-stp-close]').click(); 1`);
      // $80,000 single 2026: 3,050 + 150.50 at 22% = 704.11; 5,000 at 15% = 750; Colorado 4.4% of 8,200.50 = 360.82. Total 1,814.93, less 500.
      ok('the tax by hand: $1,315 left to pay', await until(`document.querySelector('[data-tx-left]')&&document.querySelector('[data-tx-left]').textContent==='$1,315'`, 5000), await text('[data-tx-est]'));
      ok('federal, state and total', /\$1,454.*Colorado.*\$361.*\$1,815.*\$500/.test(await text('[data-tx-est]')), await text('[data-tx-est]'));
      ok('Helios and paper on their own card', await until(`/Helios Paper.*\\$300\\.00/.test(document.querySelector('[data-tx-real]').textContent)&&/Tax it would add/.test(document.querySelector('[data-tx-real]').textContent)`, 8000), await text('[data-tx-real]'));
      ok('Shadow is off and never read', shadow === 0 && !/Shadow/.test(await text('[data-tx-real]')), shadow);
      ok('the answers are in the locked layout document', await until(`((__fakeFs.docs['dashboards/tradehub_layout']||{}).taxes||{years:{}}).years[${year}]`, 6000), await js(`return Object.keys(__fakeFs.docs);`));
      const cut = await js(`return [...document.querySelectorAll('.tx b,.tx span,.tx small,.tx p,.tx td')].filter(function(e){return e.scrollWidth>e.clientWidth+1&&getComputedStyle(e).display!=='inline'&&!e.closest('.tx-list');}).map(function(e){return e.textContent.slice(0,40);});`);
      ok('nothing cut, page not sideways', !cut.length && await js(`return document.documentElement.scrollWidth<=innerWidth+1;`), cut);
      await sleep(400); await shot('taxes-' + w);
      if (w < 900) for (const [i, sel] of ['[data-tx-dates]', '[data-tx-wash]', '.tx-foot'].entries()) { await js(`document.querySelector('${sel}').scrollIntoView({block:'start'}); 1`); await sleep(300); await shot(`taxes-${w}-${i + 2}`); }
      await js(`document.querySelector('[data-tx-year="${year - 1}"]').click(); 1`);
      ok('another year: no sales, and no tax table for it', await until(`!!document.querySelector('[data-tx-est=unknown]')`, 4000) && /\$0\.00/.test(await text('[data-tx-figs]')), await text('[data-tx-figs]'));
      await js(`document.querySelector('[data-tx-year="${year}"]').click(); 1`);
      await js(`document.documentElement.classList.add('tb-privacy'); window.dispatchEvent(new Event('tb-display-mode')); 1`);
      ok('Display Mode hides every amount and the Helios rows', await until(`!/\\$\\d/.test(document.querySelector('[data-taxes]').textContent.replace(/under \\$1,000|over \\$150,000/g,''))&&!/Helios Paper/.test(document.querySelector('[data-taxes]').textContent)`, 3000), nums(await text('[data-taxes]')));
      await js(`document.documentElement.classList.remove('tb-privacy'); window.dispatchEvent(new Event('tb-display-mode')); 1`);
      if (w > 1000) {
        const iris = await js(`return Promise.all([import('./TradeHub/iris/registry.js'),import('./TradeHub/iris/reg/journal.js')]).then(async function(m){ var a=m[0].Registry.get?m[0].Registry.get('journal'):null; return {left:window._tbOps.taxes.get().estimate.leftToPay, next:window._tbOps.taxes.get().paymentDates[0], read:a&&a.readers.taxes.read().shortTerm}; });`);
        ok('Iris reads what the page shows', Math.round(iris.left) === 1315 && iris.next && (iris.read === undefined || iris.read === 3050), iris);
        await js(`[...document.querySelectorAll('[data-journal-view] button')].find(function(b){return b.textContent==='Trades';}).click(); 1`);
        ok('leaving takes its hooks away', await until(`!window._tbOps.taxes&&!document.querySelector('[data-taxes]')`, 4000));
        await openTaxes(); ok('coming back asks Webull nothing new', await until(`!!document.querySelector('[data-tx-left]')`, 4000) && asked === 1, asked);
        // Rulebook 22: opened and closed again and again, settings popup included, nothing stays behind.
        const view = (v) => js(`window._tbOps.journal.view('${v}'); 1`);
        const round = async () => { await view('taxes'); await sleep(70); await js(`window._tbOps.taxes&&window._tbOps.taxes.settings(); 1`); await sleep(40); await js(`var x=document.querySelector('[data-stp-close]'); x&&x.click(); 1`); await view('trades'); await sleep(70); };
        const count = async () => { await sleep(400); await c.send('HeapProfiler.collectGarbage'); await c.send('HeapProfiler.collectGarbage'); const r = await c.send('Performance.getMetrics'), m = r.metrics || r.result.metrics, g = (k) => m.find((x) => x.name === k).value; return { nodes: g('Nodes'), listeners: g('JSEventListeners'), mb: g('JSHeapUsedSize') / 1e6 }; };
        await c.send('Performance.enable'); for (let i = 0; i < 6; i++) await round(); const m1 = await count(); for (let i = 0; i < 30; i++) await round(); const m2 = await count();
        ok('30 more openings keep nothing', m2.nodes - m1.nodes < 150 && m2.listeners - m1.listeners < 30 && m2.mb - m1.mb < 3, [m1, m2]); console.log('       ', JSON.stringify([m1, m2]));
        await js(`document.getElementById('tbj-tab-paper').click(); 1`);
        ok('Paper Trading has no Taxes', await until(`[...document.querySelectorAll('[data-journal-view] button')].map(function(b){return b.textContent;}).join()==='Trades,Edge'`, 6000));
        down = true; await boot({ docs: { 'dashboards/tradeboard_journal': journal }, ls: { tradehub_journal_view: 'taxes' } }); await tab('journal');
        ok('Webull down: said, and the gains still show', await until(`/Webull did not answer/.test((document.querySelector('[data-tx-figs]')||{}).textContent||'')&&/3,050/.test(document.querySelector('[data-tx-figs]').textContent)`, 15000), await text('[data-taxes]'));
      }
    }
    ok('no page errors', errs.length === 0, errs.slice(0, 3));
  } finally { await c.close?.(); }
  console.log(fail ? `\n${fail} failed` : '\nall passed'); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
