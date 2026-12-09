// TradeHub Batch 6 M9 (A1-Priv docs/TradeHub/mobile-overhaul.md): folding, unfolding and rotating on every tab.
//   Each tab (Neo Cortex excepted) is opened on a folded Fold, its second sub-tab picked when it has one and the page
//   scrolled; then the screen goes unfolded (690x829), phone sideways (844x390), iPad (820x1180), desktop (1280x800)
//   and back to a phone (390x844), live, with no reload. After every step: html[data-dev] is the step's class, the
//   same tab and sub-tab are open, the page never scrolls sideways, the bottom bar is there only on a phone, and
//   nothing threw. Neo Quant's half-typed question survives every step too.
// Run: node tests/live/tradehub-m9.live.js   (own CDP_PORT)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 600) : '')); }
};

const STEPS = [[690, 829, true, 'tablet'], [844, 390, true, 'phone'], [820, 1180, true, 'tablet'], [1280, 800, false, 'desktop'], [390, 844, true, 'phone']];
const TABS = ['portfolio', 'market', 'charts', 'scanner', 'trading', 'journal', 'catalysts', 'playbook', 'news', 'analysis', 'prompt'];

// The page's first sub-tab bar (as tradehub-devices finds it) and the picked one in it.
const BAR = `var bars=[...document.querySelectorAll('#tradeboard-root [role=tablist], #tradeboard-root .sc-seg')].filter(function(b){
    return b.offsetParent && !b.closest('.lay-card') && !b.matches('.cw-tabs,.nc-subs,.tkp-tabs,.cpk-nav,.dbr-tabs') && !b.closest('.tb-sidebar,.tb-drawer,[data-nq-dock],.tb-more') &&
      [...b.querySelectorAll('button,[role=tab]')].filter(function(x){ return x.offsetParent; }).length > 1; });
  var btns = bars[0] ? [...bars[0].querySelectorAll('button,[role=tab]')].filter(function(x){ return x.offsetParent; }) : [];
  var label = function(x){ return x ? (x.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 30) : ''; };
  var picked = btns.find(function(x){ return x.getAttribute('aria-selected') === 'true' || x.getAttribute('aria-pressed') === 'true' || x.classList.contains('on') || x.classList.contains('active') || x.classList.contains('is-on'); });`;

(async () => {
  const api = quantApi();
  // Catalysts' macro-schedule check answers (unreachable: its note shows) after a real network's 250 ms, so a note that waits on it shows up late
  // (the dead-still check below catches a tab that asks again on every visit).
  const mock = { ...api.mock, handle: (req) => (/\/macro-schedule/.test(req.url)
    ? new Promise((r) => setTimeout(() => r({ status: 503, json: { ok: false } }), 250)) : api.mock.handle(req)) };
  const c = await connect({ mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, boot, tab } = driver(c);
  const set = async (w, h, touch) => {
    await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: touch && w < 1100, screenOrientation: { type: w > h ? 'landscapePrimary' : 'portraitPrimary', angle: w > h ? 90 : 0 } });
    await c.send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: touch ? 5 : 0 });
    await c.send('Emulation.setEmitTouchEventsForMouse', { enabled: touch, configuration: touch ? 'mobile' : 'desktop' });
  };
  const state = async () => JSON.parse(await js(`${BAR}
    var cur = document.querySelector('[data-navid][aria-current="page"]'), bar = document.querySelector('.tb-bbar');
    var barOn = !!bar && bar.getBoundingClientRect().height > 0 && getComputedStyle(bar).display !== 'none';
    return JSON.stringify({ dev: document.documentElement.dataset.dev, tab: cur ? cur.dataset.navid : '', sub: picked ? btns.indexOf(picked) + ":" + label(picked) : "", side: document.scrollingElement.scrollWidth - innerWidth, bar: barOn });`));

  await set(344, 882, true);
  await boot({ quant: true }); await sleep(1500);
  ok('folded Fold boots as a phone', (await js(`return document.documentElement.dataset.dev;`)) === 'phone');

  for (const id of TABS) {
    await set(344, 882, true); await sleep(500);
    await tab(id); await sleep(1800);
    await js(`${BAR} if (btns[1]) btns[1].click(); return 1;`); await sleep(900);
    await js(`var s=document.querySelector('.tb-scroll-visible') || document.scrollingElement; s.scrollTop = 240; return 1;`);
    const e0 = errs.length, s0 = await state(), bad = [];
    if (s0.tab !== id) bad.push('start: tab ' + s0.tab);
    for (const [w, h, touch, dev] of STEPS) {
      await set(w, h, touch); await sleep(900);
      const s = await state();
      const want = dev === 'phone';
      if (s.dev !== dev) bad.push(`${w}x${h}: dev ${s.dev}`);
      if (s.tab !== id) bad.push(`${w}x${h}: tab ${s.tab}`);
      if (s0.sub && s.sub && s.sub.split(':')[0] !== s0.sub.split(':')[0]) bad.push(`${w}x${h}: sub ${s0.sub} -> ${s.sub}`);
      if (s.side > 0) bad.push(`${w}x${h}: sideways ${s.side}`);
      if (s.bar !== want) bad.push(`${w}x${h}: bottom bar ${s.bar}`);
    }
    const e = errs.slice(e0);
    ok(`${id}${s0.sub ? ' (' + s0.sub + ')' : ''}: unfold, sideways, iPad, desktop, phone again: same tab and sub-tab, right shell, no sideways scroll, no error`, !bad.length && !e.length, JSON.stringify({ bad, e: e.slice(0, 3) }));
  }

  // Neo Quant (its dock since the tab went, 2026-12-08): a half-typed question survives folding, unfolding and rotating.
  await set(390, 844, true); await sleep(500);
  await tab('portfolio'); await sleep(800);
  await js(`var b=document.querySelector('[data-nq-launch]'); if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); return 1;`);
  await until(`!!document.querySelector('[data-nq-input], .nq-input textarea, textarea')`, 15000); await sleep(800);
  const typed = await js(`var t=document.querySelector('[data-nq-input]') || document.querySelector('.nq-compose textarea') || document.querySelector('#tradeboard-root textarea');
    if (!t) return ''; var set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set; set.call(t,'What is NVDA doing today'); t.dispatchEvent(new Event('input',{bubbles:true})); return t.value;`);
  const keep = [];
  for (const [w, h, touch] of STEPS) {
    await set(w, h, touch); await sleep(900);
    keep.push(await js(`var t=document.querySelector('[data-nq-input]') || document.querySelector('.nq-compose textarea') || document.querySelector('#tradeboard-root textarea'); return t ? t.value : '(none)';`));
  }
  await set(390, 844, true); await sleep(900);
  await js(`var s=document.querySelector('.tb-scroll-visible'); if (s) s.scrollTop = 0; return 1;`); await sleep(300);
  const fit = JSON.parse(await js(`var a=document.querySelector('.nq-compose-acts').getBoundingClientRect(), b=document.querySelector('.tb-bbar').getBoundingClientRect(); return JSON.stringify({ acts: Math.round(a.bottom), bar: Math.round(b.height ? b.top : innerHeight) });`));
  ok('Neo Quant on a phone: the question box and its buttons end above the bottom bar (or the screen edge while the bar steps aside), unscrolled', fit.acts <= fit.bar, JSON.stringify(fit));
  ok('Neo Quant: a half-typed question is still there after every fold and turn', typed === 'What is NVDA doing today' && keep.every((v) => v === typed), JSON.stringify({ typed, keep }));

  // A return to a tab is dead still (rulebook 18): nothing in the page moves once it is drawn (its nodes are new, so
  // any shift of them is a jump); only the fixed bars (Neo launchers, top bar name) change with the tab. Charts is left out: the chart library sizes itself from its own ResizeObserver one frame late (known, M9 log).
  await js(`window.__ls = []; new PerformanceObserver(function(l){ l.getEntries().forEach(function(e){ var src=(e.sources||[]).map(function(s){ var n=s.node; return n && n.nodeType===1 ? n : n && n.parentElement; }); window.__ls.push({ v: e.value, at: e.startTime, bar: src.length > 0 && src.every(function(x){ return x && x.closest('.nq-dock-root,.tb-mtop,.tb-bbar'); }), n: src.map(function(x){ return x ? x.tagName + '.' + String(x.className).split(' ')[0] : '?'; }).join(',') }); }); }).observe({ type: 'layout-shift' }); return 1;`);
  const late = [];
  for (const id of TABS.filter((t) => t !== 'charts')) {
    await tab(id); await sleep(1500);   // the visit before (the fold steps above were each tab's first)
    await tab(id === 'portfolio' ? 'market' : 'portfolio'); await sleep(1200);
    await js(`window.__ls.length = 0; window.__t0 = performance.now(); window.__fr = []; var t=[...document.querySelectorAll('.tb-navtab[data-navid="${id}"]')].find(function(b){return b.offsetParent;}); if (t) t.click();
      var k=0; (function f(){ window.__fr.push(performance.now()); if (++k < 6) requestAnimationFrame(f); })(); return 1;`);
    await sleep(1500);
    const r = JSON.parse(await js(`return JSON.stringify(window.__ls.filter(function(e){ return !e.bar && e.v > 0.0005; }).map(function(e){ return e.n + ':' + e.v.toFixed(3) + '@' + Math.round(e.at - window.__t0); }));`));
    if (r.length) late.push(id + ' ' + r.join(' '));
  }
  ok('a return to any tab is dead still: nothing but the fixed bars moves (Charts excepted)', !late.length, late.join(' | '));

  ok('no page errors', errs.length === 0, errs.slice(0, 4).join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
