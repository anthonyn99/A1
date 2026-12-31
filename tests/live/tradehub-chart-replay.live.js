#!/usr/bin/env node
// The chart's tools in the real page (Batch 27 BC4, A1-Priv docs/TradeHub/better-charts.md): bar replay over every interval
// with nothing later ever held, the bar countdown, copy as an image, and linked crosshairs in a workspace.
// SHOTS_DIR=dir keeps pictures. Run: CDP_PORT=94xx node tests/live/tradehub-chart-replay.live.js
'use strict';
const fs = require('fs');
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, WATCHLIST } = require('./quant-mock.js');
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (x !== undefined ? '  -> ' + String(x).slice(0, 500) : '')); } };
const CH = "document.querySelector('[data-charts]').__charts.active()", DIR = process.env.SHOTS_DIR, SYM = WATCHLIST[0], MAIN = '[data-ch-main]';
const SIZES = (process.env.SIZES || '1440x900,884x1104,390x844').split(',').map((s) => s.split('x').map(Number));

(async () => {
  const api = quantApi(), errs = [];
  const c = await connect({ mock: api.mock });
  await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot, tab } = driver(c);
  const shot = async (n) => { if (!DIR) return; fs.mkdirSync(DIR, { recursive: true }); const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(DIR + '/' + n + '.png', Buffer.from(r.result.data, 'base64')); };
  const jj = async (e) => JSON.parse(await js(`1; return JSON.stringify(${e});`));
  const click = (sel) => js(`document.querySelector(${JSON.stringify(sel)}).click(); 1`);
  const ready = () => until(`document.querySelector('[data-charts]') && ${CH} && ${CH}.info().ready && ${CH}.info().bars > 0`, 20000);
  const set = async (o, ms = 900) => { await js(`${CH}.set(${JSON.stringify(o)}); 1`); await sleep(ms); await ready(); };
  // Everything the chart holds, against the replay's moment: the newest bar finished by then, and nothing after it.
  const held = () => jj(`(() => { const ch = ${CH}, b = ch.geo.bars(), r = ch.replay, tf = ch.get().tf, len = { '1m': 1, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '4h': 240 }[tf], i = ch.info();
    return { n: b.length, last: b.at(-1).t, until: r.until(), late: len ? b.filter((x) => x.t + len * 60000 > r.until()).length : b.filter((x) => x.t >= r.until()).length, left: i.replay && i.replay.left, levels: i.levels.length, tags: [...document.querySelectorAll('${MAIN} .ch-tag')].map((t) => t.textContent), px: document.querySelector('${MAIN} .ch-px')?.textContent }; })()`);
  for (const [w, h] of SIZES) {
    console.log(`\n${w} px`);
    await size(w, h); await boot({ quant: true }); await js('localStorage.removeItem("chart_prefs"); 1'); await tab('charts'); await ready(); await sleep(1500);
    await set({ range: '5D', tf: '5m', indicators: [{ type: 'ema', n: 21 }, { type: 'vwap' }, { type: 'structure' }, { type: 'agree' }] }, 1800);
    await js(`document.querySelector('${MAIN}').scrollIntoView({ block: 'start' }); 1`);
    const live = await jj(`(() => { const i = ${CH}.info(); return { bars: i.bars, levels: i.levels.length, px: document.querySelector('${MAIN} .ch-px')?.textContent }; })()`);
    const opener = '[data-ch-display]', shows = await jj(`document.querySelector('${opener}').getClientRects().length > 0`);
    if (!shows) await js(`document.querySelector('[data-ch-more]')?.click(); 1`), await sleep(300);
    await click(opener); await sleep(400); await shot(w + '-menu');
    const menu = await jj(`(() => { const m = document.querySelector('[data-ch-dispmenu]'), r = m.getBoundingClientRect(); return { tools: [...m.querySelectorAll('.ch-menu-head')].slice(0, ${w < 600 ? 2 : 1}).some((x) => x.textContent === 'Tools'), in: r.left >= 0 && r.right <= innerWidth + 1, wide: m.scrollWidth - m.clientWidth, b: ['replaybtn', 'image'].every((k) => m.querySelector('[data-ch-' + k + ']').getClientRects().length) }; })()`);
    ok('the tools are the first group in Display, nothing cut', menu.tools && menu.in && menu.wide <= 1 && menu.b, JSON.stringify(menu));
    await click('[data-ch-replaybtn]'); await sleep(500);
    let x = await held(); const n0 = x.n;
    ok('Replay starts in the past with nothing later held', x.n < live.bars && x.left > 0 && !x.late, JSON.stringify(x));
    ok('...the price is that bar\'s, no level, no strip, the REPLAY chip', (w < 600 || x.px !== live.px) && !x.levels && await jj(`document.querySelector('${MAIN} [data-ch-agree]').hidden && !document.querySelector('[data-ch-read1]').textContent && ${w < 600} || [...document.querySelectorAll('${MAIN} .mk-chip')].some((e) => e.textContent === 'REPLAY')`), JSON.stringify([x.px, live.px, x.levels]));
    const bar = await jj(`(() => { const e = document.querySelector('${MAIN} [data-ch-replay]'), r = e.getBoundingClientRect(), b = [...e.querySelectorAll('button,.a1c-select,select')].filter((y) => y.getClientRects().length).map((y) => y.getBoundingClientRect()); return { in: b.length >= 6 && b.every((y) => y.left >= r.left - 1 && y.right <= r.right + 1), page: document.documentElement.scrollWidth <= innerWidth, when: e.querySelector('[data-ch-replay-t]').textContent }; })()`);
    ok('its bar fits, and says when it is', bar.in && bar.page && /\d/.test(bar.when), JSON.stringify(bar)); await shot(w + '-replay');
    await click('[data-ch-replay-next]'); await sleep(120); const a = await held(); await click('[data-ch-replay-back]'); await sleep(120); const b = await held();
    ok('one on, one back', a.n === n0 + 1 && !a.late && b.n === n0, [n0, a.n, b.n]);
    await js(`window.__ws && window.__ws.tick('${SYM}', 99999); 1`); await sleep(500); x = await held();
    ok('a live trade changes nothing', x.n === n0 && !/99,?999/.test(x.px + x.tags.join()), JSON.stringify(x));
    await js(`(() => { const s = document.querySelector('[data-ch-replay-speed]'); s.value = '10'; s.dispatchEvent(new Event('change', { bubbles: true })); })(); 1`);
    await click('[data-ch-replay-play]'); await sleep(1600); await click('[data-ch-replay-play]'); await sleep(150); const p = await held(); await sleep(700);
    ok('it plays, and stops when paused', p.n >= n0 + 6 && p.n <= n0 + 18 && !p.late && (await held()).n === p.n, [n0, p.n]);
    await js(`${CH}.look({ from: ${CH}.geo.bars().length - 60, to: ${CH}.geo.bars().length + 6 }); 1`); await sleep(300);
    await click('[data-ch-replay-pick]');
    const spot = await jj(`(() => { const ch = ${CH}, bs = ch.geo.bars(), t = bs[bs.length - 12].t, r = document.querySelector('${MAIN} .ch-box').getBoundingClientRect(); return { t, x: r.left + ch.geo.x(t), y: r.top + 60 }; })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await c.send('Input.dispatchMouseEvent', { type, x: spot.x, y: spot.y, button: 'left', clickCount: 1 });
    await sleep(500); x = await held(); ok('a pressed bar becomes the newest', x.last === spot.t && !x.late, JSON.stringify([x.last, spot.t]));
    if (w === SIZES[0][0]) {
      const at = x.until; let bad = [];
      for (const tf of ['1m', '15m', '1h', '4h', '1d', '5m']) { await set({ tf }, 1500); const y = await held(); if (y.late || y.left == null || y.until !== at) bad.push([tf, y.late, y.left, y.until - at]); }
      ok('every interval stays at that moment', !bad.length, JSON.stringify(bad));
      ok('Iris says it is a replay, steps it and ends it', await jj(`(await (async () => { const A = (await import('./TradeHub/iris/actions.js')).createActions(), n = ${CH}.geo.bars().length, r = await A.run('charts.replay', { do: 'forward', bars: 3 }), m = ${CH}.geo.bars().length, e = await A.run('charts.replay', { do: 'stop' }); return r.ok && m === n + 3 && e.ok && !${CH}.replay.on(); })())`));
      await js(`${CH}.replay.start(); 1`);
    }
    await click('[data-ch-replay-end]'); await sleep(1500); await ready();
    const back = await jj(`(() => { const i = ${CH}.info(); return { bars: i.bars, replay: i.replay, levels: i.levels.length, hid: document.querySelector('${MAIN} [data-ch-replay]').hidden, chip: [...document.querySelectorAll('${MAIN} .mk-chip')].some((e) => e.textContent === 'REPLAY') }; })()`);
    ok('ended: every bar and level is back', back.bars >= live.bars && !back.replay && back.levels === live.levels && back.hid && !back.chip, JSON.stringify([back, live]));
    await js(`window.__ws && window.__ws.tick('${SYM}', ${CH}.geo.bars().at(-1).c); 1`); await sleep(400);
    await set({ count: true }, 1300);
    const tag = () => js(`1; return [...document.querySelectorAll('${MAIN} .ch-tag')].map((t) => t.textContent).find((t) => /^(\\d+:)?\\d{1,2}:\\d\\d$/.test(t)) || '';`);
    const t1 = await tag(); await sleep(1500); const t2 = await tag();
    ok('the countdown counts under the price', t1 && t2 && t1 !== t2, [t1, t2]); await shot(w + '-count');
    const pic = await js(`const k = await ${CH}.image(); return JSON.stringify({ w: k.width, h: k.height, url: k.toDataURL('image/png') });`), P = JSON.parse(pic);
    ok('the chart as a picture', P.w > 300 && P.h > 200 && P.url.length > 5000, [P.w, P.h]);
    if (DIR) fs.writeFileSync(DIR + '/' + w + '-image.png', Buffer.from(P.url.split(',')[1], 'base64'));
    await set({ count: false });
  }
  await size(1440, 900); await boot({ quant: true }); await tab('charts'); await ready();
  console.log('\nLinked crosshairs, 1440 px');
  await js(`const A = (await import('./TradeHub/iris/actions.js')).createActions(); await A.run('workspaces.create', { name: 'Four' }); await A.run('workspaces.addCharts', { symbols: 'NVDA,AMD,SPY,QQQ' }); return 1;`);
  await until(`document.querySelectorAll('[data-cw-workspace] .ch-box').length >= 4`, 15000); await sleep(3500);
  const over = async () => { const r = await jj(`(() => { const r = document.querySelector('[data-cw-workspace] .ch-box').getBoundingClientRect(); return { x: r.left + r.width * .45, y: r.top + r.height * .4 }; })()`); for (const d of [0, 6, 12]) { await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x + d, y: r.y }); await sleep(60); } await sleep(250); };
  const reads = () => jj(`[...document.querySelectorAll('[data-ch-read]')].filter((e) => e.getClientRects().length).map((e) => e.textContent)`);
  const r0 = await reads(); await over(); const own = await reads();
  ok('only the chart under the cursor reads out (Tony 2026-12-31)', own[0] !== r0[0] && own.every((t, i) => !i || t === r0[i]), JSON.stringify([r0, own]));
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 }); await sleep(300);
  await js(`(await import('./TradeHub/ui/chart-link.js')).setLinked(true); return 1;`); await over(); const r1 = await reads(); await shot('linked');
  ok('switched on in Display, the moment shows on the other charts in sight', r1.filter((t, i) => i && t !== r0[i]).length >= 1, JSON.stringify([r0, r1]));
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 }); await sleep(300); const r2 = await reads();
  ok('...and leaves with it', r2.every((t, i) => t === r0[i]), JSON.stringify(r2));
  await js(`(await import('./TradeHub/ui/chart-link.js')).setLinked(false); return 1;`); await over(); const r3 = await reads();
  ok('switched off, each keeps to itself', r3.filter((t, i) => i && t !== r0[i]).length === 0 && r3[0] !== r0[0], JSON.stringify(r3));
  const orders = () => jj(`(() => { const e = document.querySelector('[data-cw-workspace] .cho'); return e ? getComputedStyle(e).display !== 'none' && /Long/.test(e.textContent) : null; })()`);
  const o0 = await orders(); await js(`window._tbOps.chartWorkspace.chartAt(window._tbOps.chartWorkspace.current(), document.querySelector('[data-cw-workspace] [data-card]').dataset.card).replay.start(); 1`); await sleep(400); const o1 = await orders(); await shot('workspace-replay');
  ok('...its bar fits a workspace card', await jj(`(() => { const e = [...document.querySelectorAll('[data-cw-workspace] [data-ch-replay]')].find((y) => !y.hidden), r = e.getBoundingClientRect(); return e.querySelector('[data-ch-replay-end]').getBoundingClientRect().right <= r.right + 1; })()`));
  ok('position and order lines are gone during a replay, so none can be dragged', o0 === true && o1 === false, [o0, o1]);
  ok('no page errors', !errs.length, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
