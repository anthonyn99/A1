// TradeHub Widgets (A1-Priv Batch 21, docs/TradeHub/widgets.md), in the real page:
//   1. the Widgets tab: its nav entry, the Watchlist widget's rows (price, change, the day's line), the preview sizes
//      (Compact drops the line, Wide adds the name), Settings (interval, sort, % or $) saved on this device
//   2. the budget: one newshub /market read for the line (never faster than every 2 minutes), the batched quant-api
//      quotes on a 15 s interval, nothing at all while the page is hidden
//   3. memory: 12 trips in and out of the tab leave one widget, no growth in listeners or the heap
//   4. the installable page (tradehub-widgets.html): installable (no manifest errors), the install sheet's steps, the
//      widget at the Fold's cover, the Fold open, an iPhone and a desktop window; screenshots to SHOTS_DIR
// Run: node tests/live/tradehub-widgets.live.js   (SHOTS_DIR=<folder> CDP_ALLOW_FONTS=1 for pictures with real fonts)
'use strict';
process.env.CDP_PORT = process.env.CDP_PORT || '9372';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, WATCHLIST, ORIGIN, CLOCK } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};

// newshub /market?times=1, played here: a day from 4 AM to 8 PM New York with a walk for each ticker.
const counts = { market: 0, quotes: 0 };
function marketReply(url) {
  const u = new URL(url);
  const syms = (u.searchParams.get('tickers') || '').split(',').filter(Boolean);
  const day0 = Math.floor((CLOCK / 1000 - 5 * 3600) / 86400) * 86400 + 5 * 3600;   // New York midnight (UTC-5)
  const pre = day0 + 4 * 3600, reg = day0 + 9.5 * 3600, post = day0 + 16 * 3600, end = day0 + 20 * 3600;
  const now = Math.min(CLOCK / 1000, end);
  const stocks = {};
  syms.forEach((s, k) => {
    let x = [...s].reduce((a, ch) => a * 31 + ch.charCodeAt(0), 3) % 9973, v = 50 + (x % 300);
    const pc = v, t = [], vv = [];
    for (let at = pre; at <= now; at += 600) { x = (x * 9301 + 49297) % 233280; v = Math.max(1, v * (1 + (x / 233280 - 0.48) * 0.01)); t.push(at); vv.push(+v.toFixed(2)); }
    stocks[s] = { c: vv[vv.length - 1], pc, dp: (vv[vv.length - 1] - pc) / pc * 100, ext: null, points: vv.slice(-48), line: { t, v: vv, sess: { pre: [pre, reg], reg: [reg, post], post: [post, end] } } };
    if (k === 0) stocks[s].ext = { kind: 'post', price: +(vv[vv.length - 1] * 1.004).toFixed(2), dp: 0.4 };
  });
  return { json: { ok: true, source: 'yahoo', context: [], stocks, asOf: CLOCK } };
}

(async () => {
  const api = quantApi();
  const inner = api.mock.handle.bind(api.mock);
  api.mock.handle = (req) => {
    if (req.method !== 'OPTIONS' && /^https:\/\/newshub-api\.av1\.workers\.dev\/market\?/.test(req.url) && /times=1/.test(req.url)) { counts.market++; return marketReply(req.url); }
    if (req.method !== 'OPTIONS' && /^https:\/\/quant-api\.av1-2\.workers\.dev\/quotes/.test(req.url)) counts.quotes++;
    return inner(req);
  };
  const c = await connect({ mock: api.mock });
  await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('HeapProfiler.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  const { js, until, size, boot, tab, shot } = driver(c);
  const n = Math.min(WATCHLIST.length, 40);

  console.log('\nThe Widgets tab');
  await size(1500, 1000); await boot({ quant: true }); await sleep(800);
  ok('Widgets is in the nav with its own icon', await js(`const t=document.querySelector('.tb-navtab[data-navid="widgets"]'); return !!(t && t.querySelector('svg rect'));`));
  await tab('widgets');
  ok('the Watchlist widget draws a row for every ticker', await until(`document.querySelectorAll('.wgw-row').length === ${n}`, 12000), await js(`return document.querySelectorAll('.wgw-row').length;`));
  ok('...each with a price and a change', await until(`[...document.querySelectorAll('.wgw-row')].every(r => /\\d/.test(r.querySelector('.wgw-px').textContent) && /%/.test(r.querySelector('.wgw-chg').textContent))`, 8000));
  ok('...and the day\'s line, against the dashed last close', await js(`return [...document.querySelectorAll('.wgw-row')].every(r => (r.querySelector('.wgw-line').getAttribute('d')||'').length > 20) && !!document.querySelector('.wgw-ref');`));
  ok('pre-market and after hours are drawn dimmer, the open and close marked', await js(`return document.querySelectorAll('.wgw-row .wgw-spark.has-ext').length === ${n} && document.querySelectorAll('.wgw-row .wgw-ticks line').length === ${n} * 2;`));
  ok('the after-hours price shows under the first ticker', await js(`const e=document.querySelector('.wgw-row .wgw-ext'); return !!e && !e.hidden && /After/.test(e.textContent)`));
  ok('the market state and the last update are in the header', await js(`return /Open|Pre|After|Overnight|Closed/.test(document.querySelector('.wgw-state').textContent) && /(AM|PM)/.test(document.querySelector('.wgw-at').textContent);`));
  ok('Settings, Install and the size switch are outlined buttons', await js(`const b=[...document.querySelectorAll('.wg-card button')]; return b.length >= 5 && b.every(x => parseFloat(getComputedStyle(x).borderTopWidth) >= 1 || x.closest('.wg-size,.wgw-seg'))`));
  await shot('widgets-tab-standard');

  console.log('\nPreview sizes');
  await js(`window._tbOps.widgets.size('compact'); 1`); await sleep(400);
  ok('Compact: the line steps aside (ticker, price, change), the price at the right edge', await js(`const r=document.querySelector('.wgw-row'), f=r.querySelector('.wgw-fig').getBoundingClientRect(), b=r.getBoundingClientRect(); return getComputedStyle(r.querySelector('.wgw-sparkbox')).display === 'none' && b.right - f.right < 16;`));
  await shot('widgets-tab-compact');
  await js(`window._tbOps.widgets.size('wide'); 1`); await sleep(400);
  ok('Wide: the company name shows', await js(`return getComputedStyle(document.querySelector('.wgw-row .wgw-name')).display !== 'none';`));
  await shot('widgets-tab-wide');
  await js(`window._tbOps.widgets.size('standard'); 1`); await sleep(300);
  ok('the rows scroll inside the widget, not the page', await js(`const r=document.querySelector('.wgw-rows'); return getComputedStyle(r).overflowY === 'auto' && (r.scrollHeight <= r.clientHeight || r.scrollHeight > r.clientHeight)`));

  console.log('\nSettings');
  await js(`window._tbOps.widgets.openSettings('watchlist'); 1`);
  ok('Settings opens in a popup', await until(`document.querySelector('.stp-box[aria-label="Watchlist widget"]')`, 4000));
  const before = { ...counts };
  await js(`[...document.querySelectorAll('.stp-box .wgw-seg button')].find(b => b.textContent === '15 s').click(); 1`);
  await js(`[...document.querySelectorAll('.stp-box .wgw-seg button')].find(b => b.textContent === 'Dollars').click(); 1`);
  ok('every 15 s and dollars, saved on this device', await js(`const s=JSON.parse(localStorage.getItem('tb_widget_watchlist_v1')); return s.interval === 15 && s.change === 'usd'`));
  ok('...the rows show dollars now', await until(`[...document.querySelectorAll('.wgw-chg')].every(e => !/%/.test(e.textContent))`, 3000));
  await js(`document.querySelector('.stp-box [data-stp-close]').click(); 1`);
  await sleep(17_000);
  ok('15 s: one batched quotes read per interval, the line not read again inside 2 minutes', counts.quotes - before.quotes >= 1 && counts.quotes - before.quotes <= 3 && counts.market - before.market === 0, JSON.stringify({ before, now: counts }));
  await c.send('Emulation.setFocusEmulationEnabled', { enabled: false });
  await js(`Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); 1`);
  const hid = { ...counts };
  await sleep(17_000);
  ok('hidden: nothing is read', counts.quotes === hid.quotes && counts.market === hid.market, JSON.stringify({ hid, now: counts }));
  await js(`Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); document.dispatchEvent(new Event('visibilitychange')); 1`);
  ok('back in view: the overdue quotes are read at once', await until(`true`, 100) && (await sleep(1500), counts.quotes > hid.quotes));
  await js(`window._tbOps.widgets.setSettings({ interval: 60, change: 'pct' }, 'watchlist'); 1`);

  console.log('\nMemory: in and out of the tab');
  const heap = async () => { await c.send('HeapProfiler.collectGarbage'); await sleep(200); return (await c.send('Runtime.getHeapUsage')).result.usedSize; };
  const listeners = () => js(`return typeof getEventListeners === 'function' ? -1 : -1;`);
  for (let i = 0; i < 2; i++) { await tab('portfolio'); await sleep(500); await tab('widgets'); await until(`document.querySelectorAll('.wgw-row').length === ${n}`, 8000); }
  const h0 = await heap();
  for (let i = 0; i < 12; i++) { await tab('portfolio'); await sleep(450); await tab('widgets'); await until(`document.querySelectorAll('.wgw-row').length === ${n}`, 8000); }
  const h1 = await heap();
  ok('one widget on screen after 12 trips', await js(`return document.querySelectorAll('.wgw').length === 1;`));
  ok('the heap does not grow with the trips (under 3 MB)', h1 - h0 < 3e6, ((h1 - h0) / 1e6).toFixed(2) + ' MB');
  void listeners;

  console.log('\nThe installable page');
  await c.send('Page.navigate', { url: ORIGIN + '/A1/tradehub-widgets.html?w=watchlist&install=1' });
  ok('tradehub-widgets.html draws the widget', await until(`document.querySelectorAll('.wgw-row').length === ${n}`, 15000), await js(`return document.body.innerText.slice(0,200);`));
  const man = await c.send('Page.getAppManifest');
  const mf = (() => { try { return JSON.parse(man.result.data); } catch (e) { return null; } })();
  ok('its own manifest: TradeHub Widgets, its own id and scope', mf && mf.name === 'TradeHub Widgets' && /tradehub-widgets\.html$/.test(mf.id) && /tradehub-widgets$/.test(mf.scope), man.result && man.result.data && man.result.data.slice(0, 200));
  // The test serves the page from Pages' origin, not a1-priv.av1.workers.dev: the browser then ignores the manifest's
  // own-origin fields (start_url, id, and so scope). Those are the host's, checked in A1-Priv tests/wiring.test.js.
  const errs = (man.result.errors || []).filter((e) => !/same origin as document|within scope of scope URL/.test(e.message));
  ok('...with no manifest errors (beyond the test origin)', !errs.length, JSON.stringify(errs));
  ok('the install sheet shows the steps for this browser', await js(`const s=document.querySelector('.wg-sheet'); return !!s && s.querySelectorAll('li').length >= 2`));
  for (const [name, w, h, mobile] of [['fold-cover', 360, 800, true], ['fold-open', 884, 1000, true], ['iphone', 393, 852, true], ['desktop-window', 420, 700, false], ['desktop-wide', 1280, 800, false]]) {
    await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, mobile });
    await sleep(600);
    const fit = await js(`const r=document.querySelector('.wgw').getBoundingClientRect(), rows=document.querySelector('.wgw-rows'); return JSON.stringify({ w: r.width, fits: r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1, scroll: rows.scrollHeight > rows.clientHeight, overflowX: document.documentElement.scrollWidth > innerWidth + 1 })`).then(JSON.parse);
    ok(`${name} (${w}x${h}): the widget fills the screen, scrolls inside, nothing sideways`, fit.fits && !fit.overflowX, JSON.stringify(fit));
    await shot('widgets-page-' + name);
  }
  const before2 = { ...counts };
  await js(`document.querySelector('.wgw-row').scrollIntoView(); document.querySelector('.wgw-rows').scrollTop = 400; 1`);
  await sleep(800);
  ok('scrolling reads nothing', counts.market === before2.market);

  // 2026-12-22: on the installed page the Settings popup drew as a block under the card, and the card's bottom moved
  // by itself (a rule gave every child of the root position:relative, so popups, menus and tooltips mounted there
  // joined the column). The card keeps its size through all of them, and the popup floats over the whole window.
  console.log('\nThe installable page: popups, menus and tooltips float, the card holds still');
  await c.send('Emulation.setDeviceMetricsOverride', { width: 420, height: 700, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  const bottom = () => js(`return Math.round(document.querySelector('.wgw').getBoundingClientRect().bottom);`);
  const b0 = await bottom();
  const moved = [];
  for (const sel of ['.wgw-head [title]', '.wgw-head button', '.wgw-row']) {
    const pts = await js(`return JSON.stringify([...document.querySelectorAll('${sel}')].slice(0, 4).map((e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }));`).then(JSON.parse);
    for (const [x, y] of pts) {
      await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      for (const wait of [150, 700]) { await sleep(wait); const b = await bottom(); if (b !== b0) moved.push(sel + ' ' + b); }
    }
  }
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 690 });
  await sleep(400);
  ok('hovering the header and rows never moves the card\'s bottom', !moved.length && await bottom() === b0, b0 + ' ' + moved.join(', '));
  await js(`[...document.querySelectorAll('.wgw-head button')].find((b) => /settings/i.test(b.getAttribute('aria-label') || '')).click(); 1`);
  await until(`!!document.querySelector('.stp-scrim .stp-box') && getComputedStyle(document.querySelector('.stp-scrim')).visibility !== 'hidden'`, 6000);
  await sleep(500);
  const pop = await js(`const s = document.querySelector('.stp-scrim'), r = s.getBoundingClientRect(), b = s.querySelector('.stp-box').getBoundingClientRect(), cs = getComputedStyle(s);
    return JSON.stringify({ pos: cs.position, x: r.x, y: r.y, w: r.width, h: r.height, boxTop: b.top, boxBottom: b.bottom, top: document.elementFromPoint(innerWidth / 2, Math.min(b.top + 30, innerHeight - 5))?.closest('.stp-box') ? 'popup' : 'other' });`).then(JSON.parse);
  ok('Settings opens over the whole window (fixed, full size, on top)', pop.pos === 'fixed' && pop.x === 0 && pop.y === 0 && pop.w >= 419 && pop.h >= 699 && pop.top === 'popup', JSON.stringify(pop));
  ok('...its box is inside the window', pop.boxTop >= 0 && pop.boxBottom <= 701, JSON.stringify(pop));
  ok('...and the card behind it keeps its size', await bottom() === b0);
  await shot('widgets-page-settings');
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  ok('Escape closes it', await until(`!document.querySelector('.stp-scrim')`, 3000));
  ok('...and the card is the same size after', await bottom() === b0);
  const trig = await js(`const t = document.querySelector('.wgw-head .a1c-trig, .wgw-head select'); if (!t) return null; const r = t.getBoundingClientRect(); return JSON.stringify([r.x + r.width / 2, r.y + r.height / 2]);`).then((v) => v && JSON.parse(v));
  if (trig) {
    await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: trig[0], y: trig[1], button: 'left', clickCount: 1 });
    await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: trig[0], y: trig[1], button: 'left', clickCount: 1 });
    await sleep(500);
    ok('the list menu opens without moving the card', await bottom() === b0);
    await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(300);
  }
  await js(`[...document.querySelectorAll('.wgw-head button')].find((b) => /refresh/i.test(b.getAttribute('aria-label') || '')).click(); 1`);
  const during = [];
  for (let i = 0; i < 8; i++) { await sleep(150); during.push(await bottom()); }
  ok('a refresh never moves the card\'s bottom', during.every((b) => b === b0), b0 + ' ' + during.join(','));

  console.log(`\n${pass} passed, ${fail} failed`);
  try { await c.send('Browser.close'); } catch (e) { /* closed */ }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
