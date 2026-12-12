// One entrance per move (Tony 2026-12-11: "when a tab in Analysis is loading or is clicked, the whole UI will bounce a
// few times", Helios's Desk too). Every nav tab and every sub-tab inside it, twice (cold: each stylesheet loads for the
// first time; warm), in the real page: after each move, the rise-in animations that actually PLAY on screen (one the
// guard finished on the spot, or one under the loading ring, does not count) form one burst, never two or more (grouped
// by when each element was drawn, its animation's startTime, so a staggered list is one burst), and the
// loading wait (html.tb-css-wait) and its reveal (tb-css-in) happen at most once. The guard is tbOneEntrance in A1-Priv
// tradehub.html; the reveal's beat is in TradeHub/ui/dom.js. A move here is .click() after tbMotion.arm(), which is what
// a person's trusted click does.
//
// Run: node tests/live/tradehub-one-entrance.live.js   (own CDP_PORT; about 4 minutes)
'use strict';
let pass = 0, fail = 0, total = 0;
const L = './';
const { connect, sleep } = require(L + 'cdp.js');
const { quantApi, driver, PAGE_SETUP } = require(L + 'quant-mock.js');
const { BOT, fakeBot } = require(L + 'cortex-mock.js');
const PROBE = `(() => {
  window.__mv = []; const t0 = () => Math.round(performance.now());
  const RISE = /^(tbv2-in|anaIn|rpIn|ncx-rise|tb-fadeIn|tbl-in|nhs-in|tbv2-pop|ncp-in|cpw-rise|mkRotIn)$/;
  document.addEventListener('animationstart', (e) => { if (RISE.test(e.animationName) && e.target.closest && e.target.closest('#tradeboard-root') && !e.target.closest('.tb-side,.tb-sidebar,nav')) { const rec = { t: t0(), k: 'a', n: e.animationName, c: String(e.target.className || e.target.tagName).slice(0, 40) }; const el = e.target; const an = el.getAnimations().find((a) => a.animationName === rec.n); if (an && an.startTime != null) rec.t = Math.round(an.startTime); setTimeout(() => { if (!document.documentElement.classList.contains('tb-css-wait') && el.getAnimations().some((a) => a.animationName === rec.n && a.playState === 'running')) window.__mv.push(rec); }, 0); } }, true);
  new MutationObserver(() => { const c = document.documentElement.classList; const s = (c.contains('tb-css-wait') ? 'W' : '') + (c.contains('tb-css-in') ? 'I' : ''); if (s !== window.__cls) { window.__cls = s; window.__mv.push({ t: t0(), k: 'c', s }); } }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
})();`;
(async () => {
  const api = quantApi(), bot = fakeBot();
  const base = api.mock.handle.bind(api.mock);
  const mock = { ...api.mock, patterns: [...api.mock.patterns, BOT + '/*'], handle: (req) => (req.url.startsWith(BOT) ? bot.handle(req) : base(req)) };
  const c = await connect({ mock });
  c.ws.addEventListener('close', () => { console.log('  FAIL the test browser closed (renderer gone)'); process.exit(1); });
  await c.send('Network.enable'); await c.send('Network.clearBrowserCache');
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PROBE });
  const { js, size, boot, until } = driver(c);
  const tap = (expr) => js(`var b=(${expr}); if(!b) return ''; window.tbMotion && window.tbMotion.arm(); b.click(); return (b.textContent||'').trim().slice(0,24) || '?';`);
  const report = async (label) => {
    await sleep(2500);
    const mv = JSON.parse(await js(`var m=window.__mv; window.__mv=[]; return JSON.stringify(m);`));
    const ins = mv.filter((m) => m.k === 'c' && /I/.test(m.s)).length, waits = mv.filter((m) => m.k === 'c' && /W/.test(m.s)).length;
    const an = mv.filter((m) => m.k === 'a').sort((x, y) => x.t - y.t); let bursts = 0, last = -1e9; for (const a of an) { if (a.t - last > 80) bursts++; last = a.t; }
    const bad = ins > 1 || waits > 1 || bursts > 1;
    if (bad) fail++; else pass++;
    console.log((bad ? '  FAIL ' : '  ok   ') + label.padEnd(36) + ` waits=${waits} ins=${ins} riseBursts=${bursts}` + (bad ? '  ' + JSON.stringify(mv.map((m) => m.k === 'a' ? m.t + ':' + m.n + '.' + m.c : m.t + ':[' + m.s + ']')).slice(0, 700) : ''));
  };
  await size(1500, 950);
  await boot({ quant: true });
  await until(`[...document.querySelectorAll('.tb-navtab[data-navid]')].some(b=>b.offsetParent && b.dataset.navid==='analysis')`, 30000); await sleep(4000);
  await js(`window.__mv=[]; 1`);
  const navs = JSON.parse(await js(`return JSON.stringify([...document.querySelectorAll('.tb-navtab[data-navid]')].filter(b=>b.offsetParent).map(b=>b.dataset.navid));`));
  console.log('navs', navs.join());
  for (const pass of [1, 2]) {
    console.log('\n=== pass ' + pass + (pass === 1 ? ' (cold: sheets load for the first time)' : ' (warm)'));
    for (const id of navs) {
      await tap(`[...document.querySelectorAll('.tb-navtab[data-navid="${id}"]')].find(b=>b.offsetParent)`); total++;
      await report('tab ' + id);
      const subs = JSON.parse(await js(`var main=document.querySelector('.tbq-pane')||document.querySelector('#tradeboard-root main')||document.body; return JSON.stringify([...main.querySelectorAll('[role="tab"]')].filter(b=>b.offsetParent && !b.closest('[role="dialog"]')).map((b,i)=>i));`));
      for (const i of subs.slice(0, 12)) {
        const name = await tap(`(function(){var main=document.querySelector('.tbq-pane')||document.querySelector('#tradeboard-root main')||document.body; return [...main.querySelectorAll('[role="tab"]')].filter(b=>b.offsetParent && !b.closest('[role="dialog"]'))[${i}];})()`);
        if (name) await report('  ' + id + ' > ' + name);
      }
    }
  }
  if (!total) { fail++; console.log('  FAIL no tab was visited'); }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
