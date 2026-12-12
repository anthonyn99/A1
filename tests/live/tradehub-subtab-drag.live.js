// TradeHub's draggable sub-tab bars (Helios, Analysis): after a drag and drop the highlight sits under the open tab,
// and stays there when the mouse then hovers another (Tony 2026-12-12: "the highlight becomes glitched"). dragsort
// calls onDrop while the buttons still carry their drag offsets; a bar measures its pill again on 'dsort-settled'.
//
// Run: node tests/live/tradehub-subtab-drag.live.js   (own CDP_PORT)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
const { BOT, fakeBot } = require('./cortex-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); }
};

const BARS = [
  { tab: 'cortex', name: 'Helios', btn: '[data-ncx-sub]', bar: '[data-ncx-subs]', pill: '.nc-ind' },
  { tab: 'analysis', name: 'Analysis', btn: '[data-ana-sub]', bar: '.tbv2-seg-row:has([data-ana-sub])', pill: '.tbv2-seg-pill' },
];

(async () => {
  const api = quantApi(), bot = fakeBot();
  const base = api.mock.handle.bind(api.mock);
  const mock = { ...api.mock, patterns: [...api.mock.patterns, BOT + '/*'], handle: (req) => (req.url.startsWith(BOT) ? bot.handle(req) : base(req)) };
  const c = await connect({ mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot, tab } = driver(c);
  const mouse = (type, x, y, buttons) => c.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', buttons: buttons ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1 });
  try {
    await size(1504, 900);
    await boot({ quant: true });
    for (const B of BARS) {
      console.log('\n' + B.name);
      await tab(B.tab);
      ok(B.name + ': its sub-tab bar is there', await until(`!!document.querySelector('${B.btn}')`, 10000));
      await sleep(700);
      const gap = () => js(`var bar=document.querySelector('${B.bar}'), ind=bar&&bar.querySelector(':scope > ${B.pill}'), on=bar&&bar.querySelector('[aria-selected="true"]'); if(!ind||!on) return 'missing'; var a=ind.getBoundingClientRect(), b=on.getBoundingClientRect(); return Math.round(Math.abs(a.left-b.left)+Math.abs(a.width-b.width));`);
      ok(B.name + ': the highlight starts under the open tab', (await gap()) <= 2, await gap());
      const at = async (i) => JSON.parse(await js(`var r=document.querySelectorAll('${B.btn}')[${i}].getBoundingClientRect(); return JSON.stringify({x:r.left+r.width/2,y:r.top+r.height/2});`));
      const order = () => js(`var q=[...document.querySelectorAll('${B.btn}')].map(function(b){return b.getAttribute('${B.btn.slice(1, -1)}');}).join(','); return q;`);
      const before = await order();
      const A = await at(2), T = await at(0);   // the third tab to the front, past the open one
      await mouse('mouseMoved', A.x, A.y); await mouse('mousePressed', A.x, A.y, 1);
      for (let i = 1; i <= 12; i++) { await mouse('mouseMoved', A.x + (T.x - A.x - 20) * i / 12, A.y, 1); await sleep(30); }
      await mouse('mouseReleased', T.x - 20, T.y, 0);
      await sleep(700);
      ok(B.name + ': the drop reorders the tabs', (await order()) !== before, await order());
      ok(B.name + ': after the drop the highlight sits under the open tab', (await gap()) <= 2, await gap());
      const H = await at(3); await mouse('mouseMoved', H.x, H.y); await sleep(500);
      ok(B.name + ': hovering another tab leaves it there', (await gap()) <= 2, await gap());
      await js(`localStorage.removeItem('tradehub_cortex_suborder'); return 1;`);
    }
    ok('no page errors', errs.length === 0, errs.join(' | '));
  } catch (e) { fail++; console.log('  FAIL threw: ' + (e && e.stack || e)); }
  console.log(`\n${pass} passed, ${fail} failed`);
  try { c.close(); } catch (e) { /* closed */ }
  process.exit(fail ? 1 : 0);
})();
