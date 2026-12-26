'use strict';
const assert = require('node:assert/strict');
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, CLOCK } = require('./quant-mock.js');
const BOT = 'https://quant-bot.anthony-account-3.workers.dev';
const api = quantApi();
const csv = 'Date,Symbol,Status,Market,Side,Qty,Entry,Exit,Return ($),Open Date,Notes\r\n'
  + '2026-11-12T18:00:00Z,MSFT,WIN,STOCK,LONG,2,100,105,10,2026-11-12T16:00:00Z,"First line\nLine ""two"""';
const fills = (symbol) => [{ id: 'buy', at: CLOCK - 1e6, symbol, side: 'buy', qty: 2, price: 100 },
  { id: 'sell', at: CLOCK - 1e5, symbol, side: 'sell', qty: 2, price: 103 }];
const mock = { ...api.mock, patterns: [...api.mock.patterns, BOT + '/*'], handle(req) {
  const url = new URL(req.url), path = url.pathname;
  if (req.method === 'GET' && /^\/trade\/(alpaca|webull)\/activities$/.test(path)) {
    if (path.includes('alpaca')) {
      const [buy, sell] = fills('NVDA');
      return url.searchParams.get('cursor') === 'page2'
        ? { json: { ok: true, attributed: true, fills: [{ ...sell, origin: 'manual' }] } }
        : { json: { ok: true, attributed: true, fills: [{ ...buy, origin: 'auto' }], next: 'page2' } };
    }
    return { json: { ok: true, attributed: true, fills: fills('TSLA').map((f) => ({ ...f, origin: 'manual' })) } };
  }
  if (!req.url.startsWith(BOT)) return api.mock.handle(req);
  if (req.method === 'OPTIONS') return { status: 204, text: '' };
  if (path === '/trades') return { json: { trades: [{ id: 'bot', symbol: 'QQQ', side: 'long', strategy: 'test', status: 'closed', fills: fills('QQQ'), pnl: 6 }] } };
  if (path === '/today') return { json: { events: [] } };
  if (path === '/state') return { json: { market: 'closed' } };
  return { json: {} };
} };

(async () => {
  const c = await connect({ mock });
  try {
    await c.send('Page.enable'); await c.send('Runtime.enable');
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP + "\n;try{localStorage.setItem('td6_mainDash','tony')}catch(e){}" });   // only the main device syncs by itself
    const { js, until, tab, size, boot, shot } = driver(c);
    const pick = (id) => js("document.getElementById('tbj-tab-" + id + "').click(); 1");
    const body = (text) => "document.getElementById('tbj-panel')?.textContent.includes(" + JSON.stringify(text) + ")";
    const hasOrigin = (symbol, origin) => `[...document.querySelectorAll('#tbj-panel .tbj-tbl tbody tr, #tbj-panel .tbj-m')].some(r => r.querySelector('.sym')?.textContent === '${symbol}' && r.querySelector('[data-origin="${origin}"]'))`;
    const sendCsv = () => js(`const el=document.querySelector('#tbj-panel input[type=file]'); const data=new DataTransfer();
      data.items.add(new File([${JSON.stringify(csv)}],'paper.csv',{type:'text/csv'})); el.files=data.files; el.dispatchEvent(new Event('change',{bubbles:true})); 1`);
    for (const w of [1280, 820, 390]) {
      await size(w, w < 600 ? 844 : 900);
      await boot({ watchlist: ['NVDA', 'AMD'], docs: {
        'dashboards/tradeboard_watchlist': { tickers: ['NVDA', 'AMD'], wl2: { matchedOnce: 'test', follow: ['tradehub'] } },
        'dashboards/tradeboard_paper_journal': { synced: { webull: CLOCK }, fills: {
          'webull:archived-test': { id: 'archived-test', symbol: 'F', at: Date.parse('2026-11-23T16:49:15Z'), side: 'buy', qty: 1, price: 11 },
        } },
      } });
      await tab('journal');
      assert(await until("document.getElementById('tbj-tab-live')?.getAttribute('aria-selected')==='true'"), 'Live Trades opens first');
      await pick('paper');
      assert(await until(body('NVDA') + '&&' + body('TSLA')), 'Paper shows both broker histories');
      assert(await until(hasOrigin('NVDA', 'auto') + '&&' + hasOrigin('TSLA', 'manual')), 'Order origin labels survive a manual exit');
      assert(await until("![...document.querySelectorAll('#tbj-panel .sym')].some(e => e.textContent === 'F') && !__fakeFs.docs['dashboards/tradeboard_paper_journal'].fills['webull:archived-test']"), 'The November 23 test trade is gone, from the stored journal too');
      await sendCsv();
      assert(await until(body('MSFT')), 'CSV shows only in Paper Trading');
      assert(await until(hasOrigin('MSFT', 'manual')), 'CSV trades show as manual');
      assert(await js(`Object.values(__fakeFs.docs['dashboards/tradeboard_paper_journal']?.manual || {}).some(t => t.ticker === 'MSFT' && t.legs[0].datetime === '2026-11-12T16:00:00.000Z' && t.notes.includes('"two"'))`), 'CSV preserves the open timestamp and quoted multiline notes');
      await sendCsv();
      assert(await until("document.body.textContent.includes('1 duplicate')"), 'Reimport deduplicates');
      await shot('journal-paper-' + w);
      // 2026-12-25: the bar has no All | Wins | Losses | Open buttons; the stat cards filter, a second click or Clear lets go.
      const card = (label) => js("[...document.querySelectorAll('#tbj-panel .tbf-j button')].find(b => b.querySelector('.k').textContent === '" + label + "').click(); 1");
      const count = (n) => until("document.querySelector('#tbj-panel .tbj-count')?.textContent.startsWith('" + n + " trade')");
      assert(await js("!document.querySelector('#tbj-panel .tbj-bar .tbx-seg') && !document.querySelector('#tbj-panel .tbj-bar .tbj-clear')"), 'The search bar has no result buttons');
      assert(await count(3), 'All trades show first');
      await card('Losses'); assert(await count(0), 'The Losses card filters');
      await card('Wins'); assert(await count(3), 'The Wins card filters');
      await card('Wins'); assert(await until("!document.querySelector('#tbj-panel .tbf-j button.on')"), 'A second click lets go');
      await card('Open'); assert(await count(0), 'The Open card filters');
      await js("document.querySelector('#tbj-panel .tbj-clear').click(); 1"); assert(await count(3), 'Clear shows every trade again');
      const pickView = (label) => js("Array.from(document.querySelectorAll('[data-journal-view] button')).find(b=>b.textContent===" + JSON.stringify(label) + ").click(); 1");
      await pickView('Edge');
      assert(await until("window._tbOps?.edge?.get().section==='paper' && window._tbOps.edge.get().n===3 && window._tbOps.edge.get().overall.total===22 && document.querySelector('.ed-bar-v')?.textContent==='$7.33'"), 'Paper Edge measures both broker closes and the CSV trade, excluding the open lot');
      await pickView('Trades');
      await pick('live');
      assert(await until(body('Live Trades') + '&&!' + body('MSFT')), 'Live remains separate');
      // D9 (2026-12-06): Helios's journal moved to the Helios tab's Journal sub-tab; the Journal has Live and Paper only.
      assert(await js("!document.getElementById('tbj-tab-cortex') && !document.querySelector('#tbj-panel [data-ncx-journal-events]')"), 'The Journal has no Helios section');
      await js("window._tbOps.app.display(true); 1");
      assert(await until("!document.getElementById('tbj-tab-cortex') && !document.querySelector('[data-ncx-journal-events]') && document.getElementById('tbj-tab-live')?.getAttribute('aria-selected')==='true'"), 'Display Mode hides Cortex and returns to Live');
      await js("window._tbOps.app.display(false); 1");
      await tab('portfolio');
      await js("window.dispatchEvent(new CustomEvent('fb-tb-watchlist-remote',{detail:{tickers:['QQQ','AAPL'],wl2:{matchedOnce:'test',follow:['tradehub']}}})); 1");
      assert(await until("window.tbGetWatchlist().join()==='QQQ,AAPL'"));
      for (let i = 0; i < 40 && api.state.watchlist.join() !== 'QQQ,AAPL'; i++) await sleep(100);
      assert.equal(api.state.watchlist.join(), 'QQQ,AAPL', 'Worker receives edits while Market is closed');
      await js("window.dispatchEvent(new CustomEvent('fb-tb-watchlist-remote',{detail:{tickers:[],wl2:{matchedOnce:'test',follow:['tradehub']}}})); 1");
      assert(await until('window.tbGetWatchlist().length === 0'), 'Clearing the list does not restore default tickers');
      for (let i = 0; i < 40 && api.state.watchlist.length; i++) await sleep(100);
      assert.equal(api.state.watchlist.length, 0, 'The worker also gets the empty list');
      console.log(w + ' px: Journal isolation, Paper Edge, import, Display Mode and watchlist sync passed');
    }
  } finally {
    try { await c.send('Page.navigate', { url: 'about:blank' }); } finally { c.ws.close(); }
  }
})().catch((e) => { console.error(e); process.exit(1); });
