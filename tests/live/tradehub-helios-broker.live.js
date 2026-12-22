// TradeHub Helios's broker label (Tony 2026-12-22: "no indicator my broker is Alpaca ... no dropdown cause only 1
// broker", then "make the alpaca indicator cleaner and also fit it around the text better"). A1-Priv TradeHub/ui/cortex.js
// puts "Alpaca" in the header as a quiet label: the header buttons' height, sized to its word, a thin outline and no fill,
// a small pink dot, no list, no chevron and nothing to press. Desktop, tablet and phone.
//
// Run: node tests/live/tradehub-helios-broker.live.js   (own CDP_PORT; SHOTS_DIR=<dir> keeps pictures)
'use strict';
const { connect } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
const { BOT, fakeBot } = require('./cortex-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};
// The box's look, read the same way on both: what the two must share.
const LOOK = `function(e){ var s=getComputedStyle(e), r=e.getBoundingClientRect(); return { h: Math.round(r.height), bw: s.borderTopWidth, bs: s.borderTopStyle, bc: s.borderTopColor, rad: s.borderTopLeftRadius, fs: s.fontSize, fw: s.fontWeight, ff: s.fontFamily, bg: s.backgroundColor, col: s.color, visible: r.width > 0 && r.height > 0 }; }`;

(async () => {
  const api = quantApi(), bot = fakeBot();
  const base = api.mock.handle.bind(api.mock);
  const mock = { ...api.mock, patterns: [...api.mock.patterns, BOT + '/*'], handle: (req) => (req.url.startsWith(BOT) ? bot.handle(req) : base(req)) };
  const c = await connect({ mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot, tab, shot } = driver(c);
  try {
    await size(1600, 1000);
    await boot({ quant: true });
    for (const [W, H, label] of [[1600, 1000, 'desktop'], [820, 1100, 'tablet'], [390, 844, 'phone']]) {
      console.log('\n' + label + ' (' + W + ')');
      await size(W, H);
      await tab('cortex');
      ok(label + ': Helios says Alpaca in its header', await until(`(function(){ var b=document.querySelector('[data-ncx-broker]'); return b && b.offsetWidth > 0 && /^\\s*Alpaca\\s*$/.test(b.textContent) && !!b.closest('.tbx-head'); })()`, 15000));
      const fit = JSON.parse(await js(`var b=document.querySelector('[data-ncx-broker]'), s=b.querySelector('*') , r=document.createRange(); r.selectNodeContents(b); var t=r.getBoundingClientRect(), o=b.getBoundingClientRect(), btn=document.querySelector('[data-ncx-settings-btn]').getBoundingClientRect(), cs=getComputedStyle(b);
        return JSON.stringify({ spare: Math.round(o.width - t.width), h: Math.round(o.height), bh: Math.round(btn.height), bg: cs.backgroundColor });`));
      ok(label + ': sized to its word (no wide box) and as tall as the header buttons', fit.spare <= 40 && Math.abs(fit.h - fit.bh) <= 1, JSON.stringify(fit));
      ok(label + ': clean: no fill, a thin outline, a small pink dot', fit.bg === 'rgba(0, 0, 0, 0)' && await js(`var d=getComputedStyle(document.querySelector('[data-ncx-broker]'),'::before'); return d.width === '5px' && /240, 179, 203/.test(d.backgroundColor);`));
      ok(label + ': a label, not a list: no select, no chevron, nothing to press', await js(`var b=document.querySelector('[data-ncx-broker]'), s=getComputedStyle(b); return b.tagName === 'SPAN' && !b.querySelector('select,svg') && s.pointerEvents === 'none' && s.backgroundImage === 'none';`),
        await js(`var b=document.querySelector('[data-ncx-broker]'); return b.tagName + ' ' + getComputedStyle(b).backgroundImage;`));
      ok(label + ': it fits the header (nothing past the screen)', await js(`var r=document.querySelector('[data-ncx-broker]').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1;`));
      await shot('helios-broker-' + W);
    }
    ok('no page errors', errs.length === 0, errs.join(' | '));
  } catch (e) { fail++; console.log('  FAIL crashed: ' + (e && e.stack || e)); }
  console.log(`\n${pass} passed, ${fail} failed`);
  try { await c.close(); } catch (e) { /* closed */ }
  process.exit(fail ? 1 : 0);
})();
