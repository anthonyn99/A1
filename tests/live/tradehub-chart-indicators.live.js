#!/usr/bin/env node
// The chart's newer indicators in the real page (Batch 27 BC3, A1-Priv docs/TradeHub/better-charts.md): each ticked from the
// menu, drawn, read by Iris, kept over a reload and gone when unticked; nothing asked for or drawn while they are off.
// SHOTS_DIR=dir keeps pictures. Run: CDP_PORT=94xx node tests/live/tradehub-chart-indicators.live.js
'use strict';
const fs = require('fs');
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, WATCHLIST, CLOCK } = require('./quant-mock.js');
const { fakeBot, BOT } = require('./cortex-mock.js');
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (x !== undefined ? '  -> ' + String(x).slice(0, 500) : '')); } };
const CH = "document.querySelector('[data-charts]').__charts.active()", DIR = process.env.SHOTS_DIR, SYM = WATCHLIST[0];
const SIZES = (process.env.SIZES || '1440x900,884x1104,390x844').split(',').map((s) => s.split('x').map(Number));
const NEW = ['structure', 'zones', 'sessionProfile', 'prior', 'helios', 'agree', 'adx', 'squeeze'];

(async () => {
  const api = quantApi(), bot = fakeBot(), base = api.mock.handle.bind(api.mock), errs = [];
  let trades = [], asked = 0, bars = 0;
  const mock = { ...api.mock, patterns: [...api.mock.patterns, BOT + '/*'], handle: (req) => {
    if (/\/bars\?/.test(req.url)) bars++;
    if (!req.url.startsWith(BOT)) return base(req);
    const u = new URL(req.url);
    if (req.method === 'GET' && u.pathname === '/trades' && u.searchParams.get('days') === '365') { asked++; return { json: { ok: true, trades } }; }
    if (u.pathname === '/live/trades') return { json: { ok: true, trades: [], status: null } };
    return bot.handle(req);
  } };
  const c = await connect({ mock });
  await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot, tab } = driver(c);
  const shot = async (n) => { if (!DIR) return; fs.mkdirSync(DIR, { recursive: true }); const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(DIR + '/' + n + '.png', Buffer.from(r.result.data, 'base64')); };
  const jj = async (e) => JSON.parse(await js(`1; return JSON.stringify(${e});`));
  const click = (sel) => js(`document.querySelector(${JSON.stringify(sel)}).click(); 1`);
  const ready = () => until(`document.querySelector('[data-charts]') && ${CH} && ${CH}.info().ready && ${CH}.info().bars > 0`, 20000);
  const set = (o) => js(`${CH}.set(${JSON.stringify(o)}); 1`);
  for (const [w, h] of SIZES) {
    console.log(`\n${w} px`);
    await size(w, h); trades = []; asked = 0;
    await boot({ quant: true }); await js('localStorage.removeItem("chart_prefs"); 1'); await tab('charts'); await ready(); await sleep(1500);
    await set({ range: '5D', tf: '5m', indicators: [] }); await sleep(1800); await ready();
    ok('off: nothing drawn, no strip, Helios\'s trades never asked for', asked === 0 && await jj(`(() => { const i = ${CH}.info(); return i.series.length === 0 && i.structure === undefined && i.agreement === undefined && document.querySelector('[data-ch-main] [data-ch-agree]').hidden; })()`), asked);
    const B = await jj(`(() => { const b = ${CH}.geo.bars(), n = b.length; return [b[n - 150], b[n - 90], b[n - 40]]; })()`);
    const mk = (id, side, a, z, pnl) => ({ id, strategy: 'gap-fade', version: 1, symbol: SYM, side, status: z ? 'closed' : 'held', opened: a.t, closed: z ? z.t : null, entry: a.c, stop: a.c * .98, stopNow: a.c * .98, target: a.c * 1.04, pnl, r: null, why: 'fixture', stopMoves: [],
      fills: [{ id: id + 1, side: side === 'long' ? 'buy' : 'sell', at: a.t + 60000, qty: 2, price: a.c }, ...(z ? [{ id: id + 2, side: side === 'long' ? 'sell' : 'buy', at: z.t + 60000, qty: 2, price: z.c }] : [])] });
    trades = [mk('h1', 'long', B[0], B[1], Math.round((B[1].c - B[0].c) * 200) / 100), mk('h2', 'short', B[2], null, null)];

    const opener = await jj(`document.querySelector('[data-ch-ind]').getClientRects().length > 0`) ? '[data-ch-ind]' : '[data-ch-indline]';
    await click(opener); await sleep(350); await shot(w + '-menu');
    const menu = await jj(`(() => { const m = document.querySelector('[data-ch-indmenu]'), r = m.getBoundingClientRect(); return { heads: [...m.querySelectorAll('.ch-menu-head')].map((x) => x.textContent), in: r.left >= 0 && r.right <= innerWidth + 1, wide: m.scrollWidth - m.clientWidth, rows: ${JSON.stringify(NEW)}.every((k) => m.querySelector('[data-ch-kind="' + k + '"]') && m.querySelector('[data-ch-kind="' + k + '"]').closest('.ch-menu-row').title) }; })()`);
    ok('the menu is grouped under headings, every new one explained, nothing cut', menu.heads.length === 5 && menu.in && menu.wide <= 1 && menu.rows, JSON.stringify(menu));
    const tick = async (k) => { await click(`[data-ch-indmenu] [data-ch-kind="${k}"]`); await sleep(250); };
    for (const k of ['structure', 'zones']) await tick(k);
    // Tony 2026-12-29: the divider over the volume lit up and dragged through the open menu.
    const through = await js(`const m = document.querySelector('[data-ch-indmenu]'), r = m.getBoundingClientRect(), st = document.querySelector('[data-ch-main] .ch-stage').getBoundingClientRect(); let over = 0, bad = ''; for (let y = Math.max(r.top + 2, st.top, 0); y < Math.min(r.bottom - 2, st.bottom, innerHeight); y += 2) { over++; const e = document.elementFromPoint((r.left + r.right) / 2, y); if (e && !m.contains(e) && e.closest('.ch-stage')) bad = y + ' ' + e.tagName + ' ' + (e.className || e.style.cssText); } return JSON.stringify({ over, bad });`);
    ok('nothing of the chart reaches through the open menu', JSON.parse(through).over > 20 && !JSON.parse(through).bad, through);
    await click(opener); await sleep(700); await js(`document.querySelector('[data-ch-main]').scrollIntoView({ block: 'start' }); 1`); await sleep(300);
    let i = await jj(`${CH}.info()`);
    ok('structure and zones are drawn', i.structure && i.structure.breaks > 3 && /BOS|CHoCH/.test(i.structure.last.kind) && Array.isArray(i.zones), JSON.stringify([i.structure, i.zones]));
    await js(`${CH}.look({ from: ${CH}.geo.bars().length - ${w < 600 ? 110 : 240}, to: ${CH}.geo.bars().length + 4 }); 1`); await sleep(500); await shot(w + '-structure');
    await set({ indicators: [{ type: 'sessionProfile' }, { type: 'prior' }] }); await js(`${CH}.fit(); 1`); await sleep(1200);
    i = await jj(`${CH}.info()`);
    ok('each day has its own profile, and the prior lines are named on the axis', i.sessionProfiles >= 4 && i.sessionProfile.val < i.sessionProfile.vah && await jj(`['PDH', 'PDL', 'PWH', 'PWL'].filter((n) => ${CH}.info().series.length && [...document.querySelectorAll('[data-ch-main] .ch-tag')].some((t) => t.textContent.startsWith(n + ' '))).length >= 1`), JSON.stringify(i.series.map((s) => s.id)) + (await js(`1; return [...document.querySelectorAll('[data-ch-main] .ch-tag')].map((t) => t.textContent).join('|')`)));
    await shot(w + '-profile');
    const b0 = bars;
    await set({ range: '1D', indicators: [{ type: 'helios' }, { type: 'agree' }, { type: 'adx' }, { type: 'squeeze' }] });
    ok('Helios\'s trades arrive with one read', await until(`${CH}.info().heliosTrades === 2`, 6000) && asked === 1, asked);
    ok('the strip fills on all five timeframes', await until(`Object.keys(${CH}.info().agreement || {}).length === 5`, 9000), JSON.stringify(await jj(`${CH}.info().agreement || null`)));
    const strip = await jj(`(() => { const e = document.querySelector('[data-ch-main] [data-ch-agree]'), r = e.getBoundingClientRect(); return { n: [...e.querySelectorAll('.ch-agree-c')].filter((x) => /^\\d+% up$/.test(x.querySelector('b').textContent) && x.dataset.lean && /of \\d+ indicators/.test(x.title)).length, in: [...e.children].every((x) => x.getBoundingClientRect().right <= r.right + 1), page: document.documentElement.scrollWidth <= innerWidth }; })()`);
    ok('...each chip has its share, its color and its words, none cut', strip.n === 5 && strip.in && strip.page, JSON.stringify(strip));
    ok('ADX and the Squeeze each have a pane', await jj(`${CH}.info().series.map((s) => s.id).join() === 'adx,adx:p,adx:m,squeeze,squeeze:on' && document.querySelectorAll('[data-ch-main] .ch-panelbl').length >= 2`), JSON.stringify((await jj(`${CH}.info()`)).series));
    await js(`${CH}.look({ from: ${CH}.geo.bars().length - 170, to: ${CH}.geo.bars().length + 4 }); 1`); await sleep(700); await shot(w + '-panes');
    const b1 = bars; await sleep(3000); ok('nothing is read again while it sits there', bars === b1 && asked === 1, bars - b1 + ' reads; ' + (b1 - b0) + ' for the strip and the range');
    if (w === SIZES[0][0]) {
      const r = await js(`const a = (await import('./TradeHub/iris/actions.js')).createActions(); await a.run('charts.indicator', { name: 'structure', on: true }); await new Promise((r) => setTimeout(r, 300)); return JSON.stringify({ t: ${CH}.get().indicators.map((x) => x.type), i: ${CH}.info().structure ? 1 : 0 });`);
      ok('Iris adds one by name', /"structure"/.test(r) && /"i":1/.test(r), r);
      await set({ range: '1Y', tf: '1d', indicators: NEW.map((type) => ({ type })) }); await sleep(1500); await ready();
      i = await jj(`${CH}.info()`); ok('daily bars: the week and month before, no day profiles, no error', i.sessionProfiles === 0 && i.series.some((s) => s.id === 'prior:wh') && i.series.some((s) => s.id === 'prior:mh'), JSON.stringify(i.series)); await shot(w + '-daily');
      for (const tf of ['1m', '15m', '1h', '4h', '1w', '1mo']) { await set({ tf }); await sleep(900); await ready(); }
      ok('every interval takes all eight', await jj(`!${CH}.info().series.some((s) => /^prior/.test(s.id)) && document.querySelector('[data-ch-main] [data-ch-note]').hidden && !(globalThis.__tbChartErrors || []).length`));
      await set({ symbol: 'BTC/USD', range: '1D', tf: '5m' }); await sleep(2500);
      ok('crypto too, with no premarket lines', await jj(`!${CH}.info().series.some((s) => /prior:m[hl]/.test(s.id)) && ${CH}.info().sessionProfiles > 0 && !(globalThis.__tbChartErrors || []).length`), JSON.stringify(await jj(`${CH}.info().series`)));
      await set({ symbol: SYM });
    }
    await set({ indicators: [] }); await sleep(500);
    ok('unticked: all of it goes', await jj(`(() => { const i = ${CH}.info(); return !i.series.length && i.structure === undefined && document.querySelector('[data-ch-main] [data-ch-agree]').hidden; })()`));
  }
  ok('no page errors', !errs.length, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
