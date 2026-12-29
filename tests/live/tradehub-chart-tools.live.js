// The chart's drawing tools in the real page (Batch 27 BC2, A1-Priv docs/TradeHub/better-charts.md): More's five tools drawn
// with the mouse, a color, undo and redo by button and keyboard, kept over a reload; the row fits its card at every size.
// SHOTS_DIR=dir keeps pictures. Run: CDP_PORT=94xx node tests/live/tradehub-chart-tools.live.js
'use strict';
const fs = require('fs');
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, WATCHLIST } = require('./quant-mock.js');
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (x !== undefined ? '  -> ' + String(x).slice(0, 500) : '')); } };
const CH = "document.querySelector('[data-charts]').__charts.active()", DIR = process.env.SHOTS_DIR;
const SIZES = (process.env.SIZES || '1440x900,884x1104,390x844').split(',').map((s) => s.split('x').map(Number));

(async () => {
  const api = quantApi(), c = await connect({ mock: api.mock }), errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot, tab } = driver(c);
  const shot = async (n) => { if (!DIR) return; fs.mkdirSync(DIR, { recursive: true }); const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(DIR + '/' + n + '.png', Buffer.from(r.result.data, 'base64')); };
  const jj = async (e) => JSON.parse(await js(`1; return JSON.stringify(${e});`));
  const mouse = (type, x, y, o = {}) => c.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...o });
  const click = (sel) => js(`document.querySelector(${JSON.stringify(sel)}).click(); 1`);
  const ready = () => until(`document.querySelector('[data-charts]') && ${CH} && ${CH}.info().bars > 0 && ${CH}.draw()`, 20000);
  const list = () => jj(`${CH}.draw().get().map((d) => ({ kind: d.kind, pts: d.pts.length, color: d.color || null }))`);
  for (const [w, h] of SIZES) {
    console.log(`\n${w} px`);
    api.state.drawings = {};
    await size(w, h); await boot({ quant: true }); await js(`localStorage.removeItem('tradehub_drawings'); 1`); await tab('charts'); await ready(); await sleep(1200);
    await js(`${CH}.set({ range: '1D', tf: '5m', indicators: [] }); 1`); await sleep(1200);
    await click('[data-ch-drawbtn]'); await sleep(200);
    await js(`document.querySelector('[data-ch-main]').scrollIntoView({ block: 'start' }); 1`); await sleep(400);
    const s = await jj(`(() => { const b = document.querySelector('[data-ch-main] .ch-stage').getBoundingClientRect(); return { l: b.left, t: b.top, w: ${CH}.geo.width(), h: ${CH}.geo.height() }; })()`);
    const X = (f) => s.l + s.w * f, Y = (f) => s.t + s.h * f;
    const drag = async (x0, y0, x1, y1) => { await mouse('mouseMoved', x0, y0); await mouse('mousePressed', x0, y0, { buttons: 1 }); for (let i = 1; i <= 6; i++) { await mouse('mouseMoved', x0 + (x1 - x0) * i / 6, y0 + (y1 - y0) * i / 6, { buttons: 1 }); await sleep(16); } await mouse('mouseReleased', x1, y1); await sleep(80); };
    const fits = await jj(`(() => { const r = document.querySelector('.ch-draw-row'), q = [...r.querySelectorAll('button')].filter((b) => b.getClientRects().length).map((b) => { const r = b.getBoundingClientRect(); return r.top + r.height / 2; }); return { lines: Math.max(...q) - Math.min(...q) < 8 ? 1 : 2, over: r.scrollWidth - r.clientWidth, touch: !!r.closest('[data-touch]') }; })()`);
    ok('the drawing tools sit on one line', fits.lines === 1 && (fits.touch || fits.over <= 1), JSON.stringify(fits));
    await js(`document.querySelector('[data-ch-tools]').scrollIntoView({ block: 'center' }); 1`); await sleep(200); await shot(w + '-row'); await js(`document.querySelector('[data-ch-main]').scrollIntoView({ block: 'start' }); 1`); await sleep(300);
    const pick = async (id) => { await click('[data-ch-more]'); await sleep(260); if (id === 'channel') await shot(w + '-more'); await click(`[data-ch-moremenu] [data-ch-tool="${id}"]`); await sleep(60); };
    await click('[data-ch-more]'); await sleep(260);
    ok('More opens inside the card, each tool named', await jj(`(() => { const m = document.querySelector('[data-ch-moremenu]'), r = m.getBoundingClientRect(); return !m.hidden && r.left >= 0 && r.right <= innerWidth + 1 && [...m.children].every((b) => b.textContent.trim() && b.getBoundingClientRect().height >= 32); })()`));
    await click('[data-ch-more]');
    await pick('vprofile'); await drag(X(0.06), Y(0.5), X(0.34), Y(0.7));
    await pick('avwap'); ok('the More button wears the picked tool', await jj(`document.querySelector('[data-ch-more]').classList.contains('is-on')`)); await mouse('mouseMoved', X(0.4), Y(0.5)); await mouse('mousePressed', X(0.4), Y(0.5), { buttons: 1 }); await mouse('mouseReleased', X(0.4), Y(0.5)); await sleep(80);
    await pick('channel'); await drag(X(0.42), Y(0.62), X(0.68), Y(0.42));
    await pick('long'); await mouse('mouseMoved', X(0.7), Y(0.5)); await mouse('mousePressed', X(0.7), Y(0.5), { buttons: 1 }); await mouse('mouseReleased', X(0.7), Y(0.5)); await sleep(120);
    ok('each tool draws its own drawing', JSON.stringify((await list()).map((d) => d.kind)) === '["vprofile","avwap","channel","long"]', JSON.stringify(await list()));
    await shot(w + '-drawn');
    await click('[data-ch-undo]'); ok('Undo takes the last one back', (await list()).length === 3);
    await click('[data-ch-redo]'); ok('...Redo puts it back', (await list()).length === 4);
    await js(`document.querySelector('[data-ch-main] [data-ch-box]').focus(); 1`);
    await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 2 }); await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 2 }); await sleep(60);
    ok('Ctrl+Z does the same from the chart', (await list()).length === 3);
    await click('[data-ch-redo]'); await sleep(60);
    await js(`const d = ${CH}.draw(); d.select(d.get()[2].id); 1`);
    await click('[data-ch-inkbtn]'); await sleep(260); await shot(w + '-colors');
    await click('[data-ch-ink="pink"]'); await sleep(80);
    ok('a color goes on the selected drawing and shows on its button', (await list())[2].color === 'pink' && await jj(`document.querySelector('[data-ch-inkbtn]').dataset.chInkbtn === 'pink'`));
    ok('saved for every device', await until('true', 50) && await (async () => { for (let i = 0; i < 45; i++) { const l = api.state.drawings[WATCHLIST[0]]; if (l && l.length === 4 && l[2].color === 'pink') return true; await sleep(100); } return false; })(), JSON.stringify(api.state.drawings));
    await boot({ quant: true, keep: true }); await tab('charts'); await ready();
    ok('the same after a reload', await until(`${CH}.draw().get().length === 4 && ${CH}.draw().get()[2].color === 'pink'`, 6000) && await jj(`!${CH}.draw().canUndo()`));
    await js(`${CH}.set({ range: '5D', tf: '1h' }); 1`); await sleep(1500); await shot(w + '-1h');
    ok('and on another interval', (await list()).length === 4 && await jj(`document.querySelector('[data-ch-main] [data-ch-note]').hidden`));
  }
  ok('no page errors', !errs.length, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
