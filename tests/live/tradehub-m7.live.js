// TradeHub Batch 6 M7 (A1-Priv docs/TradeHub/mobile-overhaul.md): Portfolio, Journal, Catalysts and the Playbook host.
//   phone (390):    Catalysts' icon-only refresh stays a square (it was stretched as wide as a worded button); the
//                   Journal's trade dialog fills the screen; on the Playbook the Iris launchers are on top of the
//                   Notebook (its list sheet hid them) and clear of its round + button
//   tablet (820):   Journal and Portfolio line up with every other tab; the Playbook's launchers on top
//   desktop (1280): Journal and Portfolio as before (their 28 px inset kept)
// Run: node tests/live/tradehub-m7.live.js   (own CDP_PORT)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};

(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, boot, tab } = driver(c);
  const set = async (w, h, touch) => {
    await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: touch });
    await c.send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: touch ? 5 : 0 });
  };
  const VIS = `function vis(e){ if(!e) return false; var r=e.getBoundingClientRect(), s=getComputedStyle(e); return r.width>0 && r.height>0 && s.display!=='none' && s.visibility!=='hidden'; }`;
  const left = (id) => tab(id).then(() => sleep(1800)).then(() => js(`${VIS} var e=[...document.querySelectorAll('#tradeboard-root .tb-main :is(h1, h2, .tbx-title)')].find(vis); return e ? Math.round(e.getBoundingClientRect().left) : -1;`));
  const launchOnTop = () => js(`${VIS} var l=[...document.querySelectorAll('[data-nq-launch]')].find(vis); if(!vis(l)) return JSON.stringify({ shown: false }); var r=l.getBoundingClientRect(), top=document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    var fab=[...document.querySelectorAll('.nb-fab')].find(vis), f=fab && fab.getBoundingClientRect();
    return JSON.stringify({ shown: true, lr: [Math.round(r.top), Math.round(r.bottom), Math.round(r.left)], fr: f ? [Math.round(f.top), Math.round(f.bottom), Math.round(f.left)] : null, ih: innerHeight, top: !!top && l.contains(top), clear: !f || f.bottom <= r.top || f.top >= r.bottom || f.right <= r.left || f.left >= r.right });`).then(JSON.parse);
  const playbook = async () => { await tab('playbook'); await until(`!!document.querySelector('.tb-pb-host .nb-shell')`, 15000); await sleep(1500); };

  /* ── phone ── */
  console.log('\n1. Phone (390)');
  await set(390, 844, true);
  await boot({ quant: true });
  await tab('catalysts'); await until(`!!document.querySelector('[aria-label="Refresh the catalysts"]')`, 10000); await sleep(600);
  const rf = JSON.parse(await js(`var r=document.querySelector('[aria-label="Refresh the catalysts"]').getBoundingClientRect(); return JSON.stringify({ w: Math.round(r.width), h: Math.round(r.height) });`));
  ok('Catalysts: the icon-only refresh is a square, at least 40 px', Math.abs(rf.w - rf.h) <= 2 && rf.h >= 40, JSON.stringify(rf));
  await tab('journal'); await until(`[...document.querySelectorAll('button')].some(function(b){ return /Manual trade/i.test(b.textContent) && b.offsetParent; })`, 10000); await sleep(500);
  await js(`[...document.querySelectorAll('button')].find(function(b){ return /Manual trade/i.test(b.textContent) && b.offsetParent; }).click(); return 1;`);
  await until(`!!document.querySelector('.tb-modal-inner')`, 6000); await sleep(400);
  const md = JSON.parse(await js(`var r=document.querySelector('.tb-modal-inner').getBoundingClientRect(); return JSON.stringify({ l: Math.round(r.left), t: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), iw: innerWidth, ih: innerHeight });`));
  ok('Journal: the trade dialog fills the screen', md.l === 0 && md.t === 0 && md.w === md.iw && md.h >= md.ih - 1, JSON.stringify(md));
  await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); return 1;`); await sleep(300);
  await js(`var o=document.querySelector('.tb-modal-overlay'); if (o) { var x=o.querySelector('[aria-label="Close"],.tb-modal-x'); if (x) x.click(); } return 1;`); await sleep(300);
  await playbook();
  const pl = await launchOnTop();
  // Tony 2026-12-08: a phone's Playbook shows no launchers at all, so nothing covers Notebook's + button (neo.css).
  const fab = await js(`${VIS} var f=[...document.querySelectorAll('.nb-fab')].find(vis); if (!f) return 'no +'; var r=f.getBoundingClientRect(), t=document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return f.contains(t) ? 'clear' : 'covered by ' + (t && t.className);`);
  ok('Playbook on a phone: no Iris launcher (Tony 2026-12-08), and Notebook\'s + button is clear', !pl.shown && fab === 'clear', JSON.stringify(pl) + ' ' + fab);

  /* ── tablet ── */
  console.log('\n2. Tablet (820)');
  await set(820, 1180, true); await sleep(900);
  const ref = await left('scanner'), jl = await left('journal'), pf = await left('portfolio');
  // The new look (L0, 2026-12-09) sets Journal and Portfolio in one glass panel: their titles share one small inset.
  const v2 = await js(`return document.documentElement.classList.contains('tb-v2');`);
  ok('Journal and Portfolio line up with every other tab (the new look: both at the glass panel\'s inset)', v2 ? jl === pf && jl - ref >= 8 && jl - ref <= 24 : jl === ref && pf === ref, JSON.stringify({ scanner: ref, journal: jl, portfolio: pf, v2 }));
  await playbook();
  const tl = await launchOnTop();
  ok('Playbook: the launcher on top of the Notebook and clear of its + button', tl.shown && tl.top && tl.clear, JSON.stringify(tl));

  /* ── desktop ── */
  console.log('\n3. Desktop (1280)');
  await set(1280, 800, false); await sleep(900);
  const dref = await left('scanner'), dj = await left('journal'), dp = await left('portfolio');
  ok('Journal and Portfolio keep their inset (28 px classic; the new look\'s glass panel inset, the same for both)', v2 ? dj === dp && dj - dref >= 8 && dj - dref <= 28 : dj === dref + 28 && dp === dref + 28, JSON.stringify({ scanner: dref, journal: dj, portfolio: dp, v2 }));

  ok('no page errors', !errs.length, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  c.close && c.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
