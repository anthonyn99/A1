// TradeHub's chart: a redraw keeps its series and gives them new data (Batch 27, A1-Priv TradeHub/ui/chart-panes.js).
// After every kind of change the chart must hold exactly what one built from nothing holds: the same series in the
// same panes and order, the same colors, the same points, the same picture. Also here: a chart that cannot be seen
// draws nothing and catches up when it is seen; a pane height set by hand stays; the toolbar follows a change made
// elsewhere; the view helpers Iris uses.
// PART=1 the changes of indicators, sessions and style; PART=2 intervals, tickers and the rest (no PART: both).
// Run: CDP_PORT=94xx node tests/live/tradehub-chart-inplace.live.js
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); } };
const CH = "document.querySelector('[data-charts]').__charts.active()";
const E = (n) => ({ type: 'ema', n });
const ALL = [{ type: 'vwap' }, E(9), E(21), { type: 'boll' }, { type: 'rsi' }, { type: 'macd' }, { type: 'rvol' }];

const P1 = process.env.PART !== '2', P2 = process.env.PART !== '1';

(async () => {
  const api = quantApi(), c = await connect({ mock: api.mock }), errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data);
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'warning') { const t = m.params.args.map((a) => a.value || a.description).join(' '); if (/chart/i.test(t)) errs.push(t); } });
  const { js, until, size, boot, tab } = driver(c);
  await size(1440, 900); await boot({ quant: true }); await tab('charts');
  await until(`document.querySelector('[data-charts]') && ${CH} && ${CH}.info().bars > 0`, 20000); await sleep(1200);
  await js(`window.__dump = () => { const ch = ${CH}.chart(); return ch.panes().map((p) => p.getSeries().map((s) => { const o = s.options(); return { k: s.seriesType(), col: o.color || '', st: o.lineStyle, lv: o.lastValueVisible, f: o.priceFormat && o.priceFormat.type, guides: s.priceLines().map((l) => l.options().price), d: s.data() }; })); };
    window.__shape = () => ${CH}.chart().panes().map((p) => { const q = p.getSeries()[0], v = q.priceScale().getVisibleRange(); return [p.getHeight(), v && v.from, v && v.to]; });
    window.__pic = () => { const x = ${CH}.chart().takeScreenshot(); return x.toDataURL(); };
    window.__diff = async () => { const two = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); const c = ${CH}; await two();
      const last = (a) => a.map((p) => p.map((s) => ({ ...s, guides: s.guides.length === 1 ? 0 : s.guides })));   // the main's one line is the last price: it follows the quote
      const a = last(window.__dump()), pa = window.__pic(), va = c.view(), sa = window.__shape(), t = c.get().type; c.set({ type: t === 'bars' ? 'candles' : 'bars' }); c.set({ type: t }); await two(); const b = last(window.__dump()), pb = window.__pic();
      if (a.length !== b.length) return 'panes ' + a.length + ' vs ' + b.length;
      for (let i = 0; i < a.length; i++) { if (a[i].length !== b[i].length) return 'pane ' + i + ': ' + a[i].length + ' vs ' + b[i].length;
        for (let j = 0; j < a[i].length; j++) { const x = a[i][j], y = b[i][j]; for (const k of ['k', 'col', 'st', 'lv', 'f']) if (x[k] !== y[k]) return [i, j, k, x[k], y[k]].join(' '); if (JSON.stringify(x.guides) !== JSON.stringify(y.guides)) return 'guides ' + i + ' ' + j;
          if (x.d.length !== y.d.length) return 'points ' + i + ' ' + j + ' ' + x.d.length + ' ' + y.d.length; for (let q = 0; q < x.d.length; q++) if (JSON.stringify(x.d[q]) !== JSON.stringify(y.d[q])) return 'point ' + [i, j, q, JSON.stringify(x.d[q]), JSON.stringify(y.d[q])].join(' '); } }
      if (pa === pb) return ''; const px = async (u) => { const i = new Image(); i.src = u; await i.decode(); const k = document.createElement('canvas'); k.width = i.width; k.height = i.height; const g = k.getContext('2d'); g.drawImage(i, 0, 0); return [g.getImageData(0, 0, i.width, i.height).data, i.width]; };
      window.__two = [pa, pb]; const [x, w] = await px(pa), [y] = await px(pb); let n = 0, x0 = 1e9, x1 = -1, y0 = 1e9, y1 = -1; for (let i = 0; i < x.length; i += 4) if (Math.abs(x[i] - y[i]) + Math.abs(x[i + 1] - y[i + 1]) + Math.abs(x[i + 2] - y[i + 2]) + Math.abs(x[i + 3] - y[i + 3]) > 6) { n++; const q = i / 4, X = q % w, Y = (q - X) / w; x0 = Math.min(x0, X); x1 = Math.max(x1, X); y0 = Math.min(y0, Y); y1 = Math.max(y1, Y); }
      const blank = (p, i) => !(b[i][0].d.some((q, j) => j >= va.from && j <= va.to && (q.value ?? q.close) != null)), sb = window.__shape();
      // Exact: every pane's height and price range (a pane with nothing in view keeps its last one). The picture may only
      // differ by where a dashed line's first dash falls (the library starts it at the first point it draws).
      for (let i = 0; i < sa.length; i++) if (sa[i][0] !== sb[i][0] || (!blank(sa[i], i) && (Math.abs(sa[i][1] - sb[i][1]) > 1e-6 || Math.abs(sa[i][2] - sb[i][2]) > 1e-6))) return 'pane ' + i + ' ' + JSON.stringify([sa[i], sb[i]]);
      return n > x.length / 4 * 0.03 ? 'the picture differs: ' + JSON.stringify({ n, x0, x1, y0, y1, w, views: [va, c.view()], shapes: [sa, window.__shape()] }) : ''; }; 1`);
  const same = async (name) => { const d = await js(`return await window.__diff();`); ok(name + ': the same as built from nothing', d === '', d); if (d && process.env.SHOTS_DIR) { const two = JSON.parse(await js(`return JSON.stringify(window.__two || []);`)); two.forEach((u, i) => require('fs').writeFileSync(require('path').join(process.env.SHOTS_DIR, name.replace(/\W+/g, '-') + '-' + i + '.png'), Buffer.from(u.split(',')[1], 'base64'))); } };
  const set = async (patch, wait = 250) => { await js(`${CH}.set(${JSON.stringify(patch)}); 1`); await until(`${CH}.info().ready`, 12000); await sleep(wait); };
  const mark = () => js(`window.__held = ${CH}.chart().panes().flatMap((p) => p.getSeries()); return window.__held.length;`);
  const held = () => js(`const now = new Set(${CH}.chart().panes().flatMap((p) => p.getSeries())); return window.__held.filter((s) => now.has(s)).length;`);

  console.log('\n1. Every change, against a chart built from nothing');
  await set({ range: '5D', tf: '5m', indicators: ALL }, 1500);
  if (P1) {
  await same('seven indicators at 5 minutes');
  const n = await mark();
  await set({ indicators: [...ALL, { type: 'atr' }, { type: 'sma', n: 50 }] }); ok('adding two indicators keeps every series', (await held()) === n, (await held()) + ' of ' + n); await same('two indicators added');
  await set({ indicators: ALL.filter((x) => x.type !== 'rsi') }); await same('a middle pane removed');
  await set({ indicators: ALL.filter((x) => x.type !== 'rsi').filter((x) => x.n !== 9) }); await same('the fast EMA removed (the other takes its shade)');
  await set({ indicators: [{ type: 'macd' }, E(50), { type: 'rsi' }] }); await same('a new order');
  await set({ volume: false }); await same('volume off'); await set({ volume: true }); await same('volume back on');
  await set({ indicators: ALL, ext: false }); await same('regular hours only'); await set({ ext: true }); await same('all hours');
  await set({ type: 'ha' }); await same('Heikin Ashi'); await set({ type: 'line' }); await same('a line'); await set({ type: 'candles' });
  await set({ tz: 'utc' }); await same('another time zone'); await set({ tz: 'local' });
  }
  if (P2) {
  for (const tf of ['1m', '15m', '1h', '4h', '1d', '1w', '1mo']) { await set({ tf, range: tf === '1m' ? '1D' : tf === '1w' || tf === '1mo' ? '5Y' : '1M' }, 700); await same(tf); }
  await set({ tf: '5m', range: '5D' }, 700); await set({ symbol: 'NVDA' }, 900); await same('another ticker');
  await set({ symbol: 'BTCUSD' }, 1200); await same('a coin'); await set({ symbol: 'NVDA' }, 900);
  await set({ compare: 'SPY' }, 900); ok('a comparison draws', await js(`return ${CH}.info().compare === true;`)); await set({ compare: null });

  console.log('\n2. Live ticks and a new bar');
  const px = await js(`const d = ${CH}.chart().panes()[0].getSeries()[0].data(); return d[d.length - 1].close;`);
  await mark(); const bars0 = await js(`return ${CH}.info().bars;`);
  for (let i = 0; i < 6; i++) { await js(`window.__ws.tick('NVDA', ${px} * (1 + ${i} / 2000)); 1`); await sleep(60); }
  await js(`window.__now0 = Date.now; const t = Date.now; Date.now = () => t() + 300000; for (let i = 0; i < 3; i++) window.__ws.tick('NVDA', ${px} * 1.004); 1`); await sleep(700);
  ok('a new bar opened', (await js(`return ${CH}.info().bars;`)) > bars0); ok('...and kept every series', (await held()) === (await js(`return window.__held.length;`)));
  await sleep(5600); await same('ticks, then a new bar');

  console.log('\n3. Out of sight');
  await js(`window.__n = 0; for (const k of ['clearRect', 'fillRect']) { const f = CanvasRenderingContext2D.prototype[k]; CanvasRenderingContext2D.prototype[k] = function () { window.__n++; return f.apply(this, arguments); }; } 1`);
  await js(`document.querySelector('[data-ch]').style.transform = 'translateY(9000px)'; 1`); await sleep(500);
  await js(`window.__n = 0; 1`); for (let i = 0; i < 5; i++) { await js(`window.__ws.tick('NVDA', ${px} * 1.0${i + 1}); 1`); await sleep(80); }
  ok('a chart nobody can see draws nothing', (await js(`return window.__n;`)) === 0, await js(`return window.__n;`));
  await js(`document.querySelector('[data-ch]').style.transform = ''; 1`); await sleep(500);
  const seen = await js(`const d = ${CH}.chart().panes()[0].getSeries()[0].data(); return d[d.length - 1].close;`);
  ok('...and is right the moment it is seen', Math.abs(seen - px * 1.05) < 0.02 * px / 100, seen + ' vs ' + px * 1.05);

  console.log('\n4. Panes, the toolbar, the view');
  await js(`${CH}.chart().panes()[2].setHeight(190); 1`); await sleep(300);
  await set({ indicators: [...ALL, E(55)] }); const h1 = await js(`return ${CH}.chart().panes()[2].getHeight();`);
  ok('a pane height set by hand stays through a redraw', Math.abs(h1 - 190) < 3, h1);
  await js(`${CH}.set({ tf: '15m' }); 1`); await sleep(800);
  ok('the toolbar follows a change made elsewhere', await js(`return document.querySelector('[data-ch-tf="15m"]').classList.contains('is-on');`));
  const v = JSON.parse(await js(`const c = ${CH}; c.fit(); await new Promise((r) => setTimeout(r, 100)); const a = c.view(); c.zoom('in'); await new Promise((r) => setTimeout(r, 100)); const b = c.view(); c.look(a); await new Promise((r) => setTimeout(r, 100)); return JSON.stringify([a, b, c.view()]);`));
  ok('zoom halves the view, look puts it back', Math.abs((v[1].to - v[1].from) - (v[0].to - v[0].from) / 2) < 1 && Math.abs(v[2].from - v[0].from) < 0.6 && Math.abs(v[2].to - v[0].to) < 0.6, JSON.stringify(v));
  }
  ok('no page errors', errs.length === 0, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
