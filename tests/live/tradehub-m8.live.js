// TradeHub Batch 6 M8 (A1-Priv docs/TradeHub/mobile-overhaul.md): Control, News, Analysis and the popups on each device.
//   phone (390):    Control's sub-tabs and list buttons are 40 px, the sub-tabs scroll sideways; Analysis' chips 40 px; a watchlist tile's small x answers a finger 10 px
//                   around it; News' icon refresh is a square; every head button is finger-sized and nothing scrolls
//                   sideways on Control, News or Analysis; a tab's Settings fills the screen; Add card rises from the bottom
//   tablet (820):   Settings and Add card open centred, wholly on screen, over the dimmed backdrop
//   desktop (1280): Settings and Add card centred, as before
// Run: node tests/live/tradehub-m8.live.js   (own CDP_PORT)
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
  const RECT = (sel) => `var b=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return JSON.stringify({ l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom), w: Math.round(b.width), h: Math.round(b.height), iw: innerWidth, ih: innerHeight });`;
  const headButtons = () => js(`${VIS} var a=[...document.querySelectorAll('.tbx-head .tbx-actions')].find(vis); if(!a) return '[]'; return JSON.stringify([...a.children].filter(function(e){ return e.tagName === 'BUTTON' && vis(e); }).map(function(e){ return Math.round(e.getBoundingClientRect().height); }));`).then(JSON.parse);
  const sideways = () => js(`return document.scrollingElement.scrollWidth - innerWidth;`);
  const settings = async () => { await tab('neo'); await until(`!!document.querySelector('.stp-btn')`, 15000); await sleep(400);
    await js(`${VIS} [...document.querySelectorAll('.stp-btn')].find(vis).click(); return 1;`); await until(`!!document.querySelector('.stp-box')`, 6000); await sleep(400);
    const r = JSON.parse(await js(RECT('.stp-box')));
    r.dim = await js(`var s=getComputedStyle(document.querySelector('.stp-scrim')); return s.backgroundColor !== 'rgba(0, 0, 0, 0)' || s.backdropFilter !== 'none';`);
    await js(`document.querySelector('[data-stp-close]').click(); return 1;`); await sleep(300);
    return r; };
  const picker = async () => { await tab('market'); await until(`!!document.querySelector('[data-mk] [data-lay-add-open]')`, 15000); await sleep(400);
    await js(`document.querySelector('[data-mk] [data-lay-add-open]').click(); return 1;`); await until(`!!document.querySelector('.cpk')`, 8000); await sleep(400);
    const r = JSON.parse(await js(RECT('.cpk')));
    await js(`var s=document.querySelector('.cpk-scrim'); s.dispatchEvent(new MouseEvent('click',{bubbles:true})); document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); return 1;`); await sleep(400);
    return r; };
  const centred = (r) => Math.abs((r.l + r.r) / 2 - r.iw / 2) < 4 && r.l >= 0 && r.r <= r.iw && r.t >= 0 && r.b <= r.ih;

  /* ── phone ── */
  console.log('\n1. Phone (390)');
  await set(390, 844, true);
  await boot({ quant: true });
  await tab('prompt'); await until(`!!document.querySelector('.ctl-subs')`, 10000); await sleep(800);
  const subs = JSON.parse(await js(`${VIS} var s=document.querySelector('.ctl-subs'); return JSON.stringify({ h: [...s.querySelectorAll('.tbx-ib')].filter(vis).map(function(b){ return Math.round(b.getBoundingClientRect().height); }), scrolls: getComputedStyle(s).overflowX, more: s.scrollWidth > s.clientWidth });`));
  ok('Control: the sub-tabs are 40 px and scroll sideways', subs.h.length >= 4 && subs.h.every((x) => x >= 40) && subs.scrolls === 'auto', JSON.stringify(subs));
  await until(`!!document.querySelector('[data-wlm-remove]')`, 8000);
  const x = JSON.parse(await js(`var b=document.querySelector('[data-wlm-remove]'), r=b.getBoundingClientRect(); var at=function(dx,dy){ var e=document.elementFromPoint(r.left + r.width / 2 + dx, r.top + r.height / 2 + dy); return !!e && b.contains(e); };
    return JSON.stringify({ size: Math.round(r.width), left: at(-14, 0), below: at(0, 14), right: at(12, 0) });`));
  ok('...a tile\'s small x answers a finger 10 px around it', x.left && x.below, JSON.stringify(x));
  ok('...nothing scrolls sideways', (await sideways()) <= 0);
  const wl = JSON.parse(await js(`${VIS} return JSON.stringify([...document.querySelectorAll('.wlm .tbx-ib')].filter(vis).map(function(b){ var r=b.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }));`));
  ok('...the list manager buttons are 40 px, its refresh a square', wl.length >= 4 && wl.every((d) => d[1] >= 40 && d[0] >= 40), JSON.stringify(wl));
  const row = JSON.parse(await js(`var t=[...document.querySelectorAll('.wlm-tools>.tbx-ib:not(.wlm-pick)')].map(function(b){ return Math.round(b.getBoundingClientRect().top); }); return JSON.stringify(t);`));
  ok('...New list, Rename and Delete share one row', row.length === 3 && row.every((t) => t === row[0]), JSON.stringify(row));
  await tab('news'); await until(`!!document.querySelector('[aria-label="Refresh the news"]')`, 10000); await sleep(500);
  const nr = JSON.parse(await js(RECT('[aria-label="Refresh the news"]')));
  ok('News: the icon refresh is a square, at least 40 px', Math.abs(nr.w - nr.h) <= 2 && nr.h >= 40, JSON.stringify(nr));
  const nb = await headButtons();
  ok('...every head button finger-sized (44 px), no sideways scroll', nb.length >= 2 && nb.every((h) => h >= 44) && (await sideways()) <= 0, JSON.stringify(nb));
  await tab('analysis'); await sleep(1500);
  const ab = await headButtons();
  ok('Analysis: every head button finger-sized, no sideways scroll', ab.length >= 2 && ab.every((h) => h >= 44) && (await sideways()) <= 0, JSON.stringify(ab));
  const chips = JSON.parse(await js(`${VIS} return JSON.stringify([...document.querySelectorAll('.ana-chip')].filter(vis).map(function(b){ return Math.round(b.getBoundingClientRect().height); }));`));
  ok('...its prompt chips are 40 px', chips.length >= 1 && chips.every((h) => h >= 40), JSON.stringify(chips));
  const lh = await js(`var b=document.querySelector('.ana-launch'); return Math.round(b.getBoundingClientRect().height) + ':' + b.textContent.trim();`);
  ok('...Launch fits on one line', /^(4[0-9]|5[0-2]):Launch$/.test(lh), lh);
  await js(`${VIS} [...document.querySelectorAll('button')].find(function(b){ return vis(b) && /Debrief/.test(b.textContent) && b.closest('.tbx-actions'); }).click(); return 1;`);
  await until(`!!document.querySelector('.tb-modal-inner .nhs-head')`, 8000); await sleep(600);
  const db = JSON.parse(await js(`${VIS} var m=document.querySelector('.tb-modal-inner'), r=m.getBoundingClientRect(); var small=[...m.querySelectorAll('button')].filter(vis).filter(function(b){ return b.getBoundingClientRect().height < 32; }).map(function(b){ return (b.textContent||b.getAttribute('aria-label')||'').trim().slice(0,16) + ':' + Math.round(b.getBoundingClientRect().height); });
    return JSON.stringify({ w: Math.round(r.width), h: Math.round(r.height), iw: innerWidth, ih: innerHeight, side: m.scrollWidth - m.clientWidth, small: small });`));
  ok('Debrief fills the screen, nothing runs off its side, no button under 32 px', db.w === db.iw && db.h >= db.ih - 1 && db.side <= 0 && db.small.length === 0, JSON.stringify(db));
  await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); var x=document.querySelector('.tb-modal-inner .tb-x-close'); if (x) x.click(); return 1;`); await sleep(400);
  const ps = await settings();
  ok('a tab\'s Settings fills the screen', ps.l === 0 && ps.w === ps.iw && ps.t === 0 && ps.h >= ps.ih - 1, JSON.stringify(ps));
  const pp = await picker();
  ok('Add card rises from the bottom, full width', pp.l === 0 && pp.w === pp.iw && pp.b === pp.ih, JSON.stringify(pp));

  /* ── tablet ── */
  console.log('\n2. Tablet (820)');
  await set(820, 1180, true); await sleep(900);
  const ts = await settings();
  ok('Settings opens centred, wholly on screen, over the dimmed backdrop', centred(ts) && ts.dim, JSON.stringify(ts));
  const tp = await picker();
  ok('Add card opens centred, wholly on screen', centred(tp), JSON.stringify(tp));

  /* ── desktop ── */
  console.log('\n3. Desktop (1280)');
  await set(1280, 800, false); await sleep(900);
  const ds = await settings();
  ok('Settings centred, as before', centred(ds) && ds.dim, JSON.stringify(ds));
  const dp = await picker();
  ok('Add card centred, as before', centred(dp), JSON.stringify(dp));

  ok('no page errors', !errs.length, errs.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  c.close && c.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
