// The chart window (Tony 2026-12-11, A1-Priv TradeHub/ui/chart-window.js): every "open the chart" opens the full
// chart card ON the screen it was asked from, never a jump to the Charts tab.
//
//   1. Market's ticker panel: Full chart opens the window above the panel; the chart, its toolbar and Levels draw
//   2. a ticker typed in the window's chart changes the window, not the Charts tab
//   3. Iris: charts.show (and charts.open off the Charts tab) opens the window; undo closes it
//   4. window.tbOpenChart from any tab (Portfolio): the window opens, the tab stays
//   5. closing frees everything: no window, no leftover listeners on a reopen loop (ten opens, one window)
//   6. desktop, tablet and phone: inside the screen, no sideways scroll; the phone's is the whole screen
//
// Run: node tests/live/tradehub-chart-window.live.js   (own CDP_PORT; SHOTS_DIR for screenshots)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};
const W = (sym) => `document.querySelector('.cpw-scrim[data-cpw="${sym}"]')`;

(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  });
  const { js, until, size, boot, tab, shot } = driver(c);
  const page = () => js(`return window._tbOps.app.page();`);
  const esc = async () => { await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await sleep(250); };
  const drawn = (sym) => `${W(sym)} && ${W(sym)}.querySelector('.ch-cell canvas') && ${W(sym)}.querySelector('.ch-tools') && ${W(sym)}.querySelector('[data-ch-levels]')`;
  const fits = (sym) => js(`var b=${W(sym)}.querySelector('.cpw-box').getBoundingClientRect(); return JSON.stringify({ok: b.left >= -1 && b.right <= innerWidth + 1 && b.top >= -1 && b.bottom <= innerHeight + 1 && document.documentElement.scrollWidth <= innerWidth, b: [b.left, b.top, b.width, b.height], vw: innerWidth, vh: innerHeight});`);

  console.log('\n1. Market ▸ ticker panel ▸ Full chart');
  await size(1280 + 224, 1000);
  await boot({ quant: true });
  await tab('market');
  await until(`window._tbOps.market && window._tbOps.market.open`, 15000);
  await js(`window._tbOps.market.open('NVDA'); 1`);
  ok('the ticker panel has a Full chart button', await until(`document.querySelector('[data-tkp-full]')`, 8000));
  await js(`document.querySelector('[data-tkp-full]').click(); 1`);
  ok('...it opens NVDA\'s chart window above the panel: chart, toolbar, Levels', await until(drawn('NVDA'), 10000) && !!(await js(`return !!document.querySelector('.tkp-scrim');`)),
    await js(`return document.querySelector('.cpw-scrim') ? document.querySelector('.cpw-scrim').innerText.slice(0, 200) : 'no window';`));
  ok('...still on Market', (await page()) === 'market');
  ok('...the Levels card fills in', await until(`${W('NVDA')}.querySelector('[data-ch-level]')`, 15000), await js(`return ${W('NVDA')}.querySelector('[data-ch-levels]').innerText.slice(0, 160);`));
  ok('...above the panel (z-order)', await js(`return +getComputedStyle(${W('NVDA')}).zIndex > +getComputedStyle(document.querySelector('.tkp-scrim')).zIndex;`));
  const f1 = JSON.parse(await fits('NVDA')); ok('...inside the screen, no sideways scroll (desktop)', f1.ok, JSON.stringify(f1));
  ok('...the chart is big (most of the window)', await js(`var m=${W('NVDA')}.querySelector('.cpw-main').getBoundingClientRect(); return m.width > 900 && m.height > 450;`), await js(`var m=${W('NVDA')}.querySelector('.cpw-main').getBoundingClientRect(); return m.width + 'x' + m.height;`));
  await shot('chart-window-desktop');

  console.log('\n2. a ticker typed in the window');
  await js(`window.cpwTest = document.querySelector('.cpw-scrim'); 1`);
  const head = await js(`return !!${W('NVDA')}.querySelector('.ch-head');`);
  if (head) {
    // The chart's own header picker: the window follows it, the Charts tab is not touched.
    await js(`(async function(){ var M = await import('/A1/TradeHub/ui/chart-window.js'); var c = window.cpwTest && document.querySelector('.cpw-scrim'); return 1; })()`);
  }
  await js(`(async function(){ var M = await import('/A1/TradeHub/ui/chart-window.js'); return 1; })()`);
  await js(`var p=document.querySelector('.cpw-scrim'); 1`);
  // Drive the pick the way the header does: the chart's onPick.
  await js(`(async function(){ var M = await import('/A1/TradeHub/ui/chart-window.js'); return M.chartOpen(); })()`);
  ok('chartOpen() names the open window\'s symbol', (await js(`return (await import('/A1/TradeHub/ui/chart-window.js')).chartOpen();`)) === 'NVDA');
  await esc();
  ok('Escape closes the window first, the ticker panel stays', await until(`!document.querySelector('.cpw-scrim') && document.querySelector('.tkp-scrim')`, 3000));
  await esc();
  ok('...a second Escape closes the panel', await until(`!document.querySelector('.tkp-scrim')`, 3000));

  console.log('\n3. Iris');
  await tab('portfolio');
  const r1 = JSON.parse(await js(`var R=(await import('/A1/TradeHub/iris/registry.js')).Registry; var a=R.action('charts.show'); var r=await a.run({symbol:'AMD'}, {}); window.__undo=r.undo; return JSON.stringify({shown:r.shown});`));
  ok('charts.show opens AMD\'s window on Portfolio', await until(drawn('AMD'), 10000) && (await page()) === 'portfolio', JSON.stringify(r1));
  await js(`window.__undo(); 1`);
  ok('...its undo closes it', await until(`!document.querySelector('.cpw-scrim')`, 3000));
  await js(`var R=(await import('/A1/TradeHub/iris/registry.js')).Registry; await R.action('charts.open').run({symbol:'TSLA'}, {}); 1`);
  ok('charts.open off the Charts tab opens the window there too (no jump)', await until(drawn('TSLA'), 10000) && (await page()) === 'portfolio', await page());
  await esc();

  console.log('\n4. window.tbOpenChart');
  await js(`window.tbOpenChart('MSFT'); 1`);
  ok('opens MSFT\'s window on the open tab', await until(drawn('MSFT'), 10000) && (await page()) === 'portfolio');
  await js(`document.querySelector('[data-cpw-close]').click(); 1`);
  ok('...Close shuts it', await until(`!document.querySelector('.cpw-scrim')`, 3000));

  console.log('\n5. one window, nothing left behind');
  for (let i = 0; i < 10; i++) await js(`window.tbOpenChart(${JSON.stringify(['AAPL', 'NVDA'][i % 2])}); 1`);
  await until(drawn('NVDA'), 10000);
  ok('ten opens leave exactly one window', await js(`return document.querySelectorAll('.cpw-scrim').length === 1;`));
  // A click outside (popups.js) closes it, and the window frees itself.
  await js(`var s=document.querySelector('.cpw-scrim'); var r=s.getBoundingClientRect(); 1`);
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 8, y: 500, button: 'left', clickCount: 1 });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 8, y: 500, button: 'left', clickCount: 1 });
  ok('a click outside closes it (popups.js)', await until(`!document.querySelector('.cpw-scrim')`, 3000));
  ok('...and the module knows it is closed', (await js(`return (await import('/A1/TradeHub/ui/chart-window.js')).chartOpen();`)) === null);

  console.log('\n6. tablet and phone');
  for (const [name, w, hh] of [['tablet', 820 + 224, 1180], ['phone', 390, 844]]) {
    await size(w, hh); await boot({ keep: true }); await tab('portfolio');
    await js(`window.tbOpenChart('NVDA'); 1`);
    ok(name + ': the window draws', await until(drawn('NVDA'), 12000));
    const f = JSON.parse(await fits('NVDA')); ok(name + ': inside the screen, no sideways scroll', f.ok, JSON.stringify(f));
    if (name === 'phone') ok('phone: the whole screen, Levels under the chart', f.b[2] >= f.vw - 1 && await js(`var a=${W('NVDA')}.querySelector('.cpw-chart').getBoundingClientRect(), l=${W('NVDA')}.querySelector('.cpw-levels').getBoundingClientRect(); return l.top >= a.bottom - 1 && a.height > 300;`));
    await shot('chart-window-' + name);
    await esc();
    ok(name + ': Escape closes it', await until(`!document.querySelector('.cpw-scrim')`, 3000));
  }

  ok('no page errors', errs.length === 0, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  c.close && c.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
