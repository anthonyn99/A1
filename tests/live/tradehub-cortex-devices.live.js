// Helios on every device (Batch 5 D9 box 9, amendment A22: Batch 6's standard; plan A1-Priv
// docs/TradeHub/quant-desk.md). Every sub-tab, the Journal's Paper and Shadow, a move's drawer and the Settings popup,
// at Batch 6's ten screens: a folded Fold, three phones, a phone sideways, an unfolded Fold, an iPad both ways and three
// desktops (tradehub-devices.live.js, which leaves Helios to this file).
//
// Hard checks on each page: no sideways scroll, nothing running off the screen (a sideways scroller may hold more), no
// Helios control under 40 px on a touch screen, the open pill in view, no uncaught error. The journal table inside
// the Journal sub-tab is TradeHub's own (Batch 6 redesigns it for every journal): its small targets are listed, not
// failed. SHOTS_DIR=dir saves a shot of each page.
//
//   node tests/live/tradehub-cortex-devices.live.js               (own CDP_PORT; about 3 minutes)
//   ONLY=390x844,820x1180 node tests/live/tradehub-cortex-devices.live.js
'use strict';
const fs = require('fs');
const path = require('path');
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');
const { BOT, fakeBot } = require('./cortex-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 700) : '')); }
};
// [width, height, touch, name, the class device.js gives it] (tradehub-devices.live.js's list)
const SCREENS = [
  [344, 882, true, 'fold-folded', 'phone'],
  [390, 844, true, 'phone', 'phone'],
  [412, 915, true, 'phone-tall', 'phone'],
  [844, 390, true, 'phone-sideways', 'phone'],
  [690, 829, true, 'fold-open', 'tablet'],
  [820, 1180, true, 'ipad', 'tablet'],
  [1180, 820, true, 'ipad-sideways', 'desktop'],
  [1024, 768, false, 'laptop-small', 'tablet'],
  [1280, 800, false, 'laptop', 'desktop'],
  [1440, 900, false, 'desktop', 'desktop'],
];
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);
const SMALL = 40;
// [page name, sub-tab, journal kind]
const PAGES = [['overview', 'overview'], ['desk', 'desk'], ['board', 'board'], ['funnel', 'funnel'], ['shadow', 'shadow'], ['live', 'live'],
  ['strategies', 'strategies'], ['journal-paper', 'journal', 'paper'], ['journal-shadow', 'journal', 'shadow'], ['journal-activity', 'journal', 'paper', 'activity'], ['brain', 'brain'], ['brief', 'brief']];

// Leaves past the screen edge (not inside a sideways scroller), and touch targets under SMALL: Helios's own, and
// the journal table's (TradeHub's, listed only).
const MEASURE = (touch, scope) => `
  const W = document.documentElement.clientWidth, H = innerHeight, over = [], small = [], table = [];
  const THIN = '.tbx-head, .nc-subs, .nc-filters, .nc-journal-h, .tr-mode';   // header rows a little thinner on touch: 30 px (Tony 2026-12-10, look-v2-refine.css 7)
  const scrollsX = (n) => { for (let p = n.parentElement; p && p !== document.body; p = p.parentElement) {
    const s = getComputedStyle(p).overflowX; if ((s === 'auto' || s === 'scroll') && p.scrollWidth > p.clientWidth + 1) return true; } return false; };
  const label = (e) => e.tagName.toLowerCase() + (e.className && e.className.baseVal === undefined && String(e.className).trim() ? '.' + String(e.className).trim().split(/\\s+/)[0] : '') +
    ' "' + (e.getAttribute('aria-label') || e.textContent || e.value || '').trim().replace(/\\s+/g, ' ').slice(0, 28) + '"';
  const seen = new Set(), root = document.querySelector(${JSON.stringify(scope)});
  if (!root) return JSON.stringify({ missing: true });
  root.querySelectorAll('button, input, select, textarea, a, [role=button], [role=tab], span, div, b, small, p, time').forEach((e) => {
    if (e.closest('[hidden]')) return;
    const r = e.getBoundingClientRect();
    if (!r.width || !r.height || r.bottom < 0 || r.top > H * 4) return;
    const cs = getComputedStyle(e);
    if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) return;
    const ctl = /^(BUTTON|INPUT|SELECT|TEXTAREA|A)$/.test(e.tagName) || /^(button|tab)$/.test(e.getAttribute('role') || '');
    const leaf = ctl || (!e.children.length && (e.textContent || '').trim());
    if (!leaf) return;
    // A piece inside a box that clips it (the Desk's 3D card, overflow hidden: its robot tags slide past its edges)
    // shows only where the box is: measure that part.
    let cl = null; for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o === 'hidden' || o === 'clip') { cl = p.getBoundingClientRect(); break; } }
    if (cl && (r.right <= cl.left || r.left >= cl.right)) return;
    const vl = cl ? Math.max(r.left, cl.left) : r.left, vr = cl ? Math.min(r.right, cl.right) : r.right;
    if ((vr > W + 1 || vl < -1) && !scrollsX(e)) over.push(label(e) + ' ' + Math.round(r.left) + '..' + Math.round(r.right) + '/' + W);
    // a checkbox is hit through its label; A1's resize grip (Shared/resizegrip.js) is 38 px everywhere, a corner handle
    // TradeHub's "?" (tbHelpTip, .tbv2-help) is a 20-24 px circle hit through its ::after, 10 px out on every side
    // and so are TradeHub's switch (input.tb-sw, its ::before) and the Helios logo beside the title (.nc-logo, its ::after): the box the finger hits
    const side = (v) => -Math.min(0, parseFloat(v) || 0), reach = (ps) => { const c = getComputedStyle(e, ps); return c.content === 'none' || c.position !== 'absolute' ? [0, 0] : [side(c.left) + side(c.right), side(c.top) + side(c.bottom)]; };
    const pad = e.classList.contains('tbv2-help') ? [20, 20] : e.classList.contains('tb-sw') ? reach('::before') : e.classList.contains('nc-logo') ? reach('::after') : [0, 0];
    const hit0 = /^(checkbox|radio)$/.test(e.type) && e.closest('label') ? e.closest('label').getBoundingClientRect() : r;
    const hit = { width: hit0.width + pad[0], height: hit0.height + pad[1] };
    if (${touch} && ctl && !e.classList.contains('a1-grip') && e.type !== 'hidden' && e.type !== 'range' && (hit.width < (e.closest(THIN) ? 30 : ${SMALL}) || hit.height < (e.closest(THIN) ? 30 : ${SMALL}))) {
      const k = label(e) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height);
      if (seen.has(k)) return; seen.add(k);
      (e.closest('[data-ncx-journal] .tbp') && !e.closest('[data-ncx-journal-events]') ? table : small).push(k);
    }
  });
  return JSON.stringify({ pageW: document.documentElement.scrollWidth, W, over: over.slice(0, 12), small, table });
`;

(async () => {
  const api = quantApi(), bot = fakeBot();
  const base = api.mock.handle.bind(api.mock);
  const mock = { ...api.mock, patterns: [...api.mock.patterns, BOT + '/*'], handle: (req) => (req.url.startsWith(BOT) ? bot.handle(req) : base(req)) };
  const c = await connect({ mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, boot, tab } = driver(c);
  const shot = async (name) => {
    if (!process.env.SHOTS_DIR) return;
    const m = await c.send('Page.getLayoutMetrics'), hgt = Math.min(5000, Math.ceil(m.result.cssContentSize.height));
    const r = await c.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: m.result.cssLayoutViewport.clientWidth, height: hgt, scale: 1 } });
    fs.writeFileSync(path.join(process.env.SHOTS_DIR, name + '.png'), Buffer.from(r.result.data, 'base64'));
  };
  let tableSmall = 0;
  try {
    for (const [w, hgt, touch, name, dev] of SCREENS) {
      const key = w + 'x' + hgt;
      if (ONLY.length && !ONLY.includes(key)) continue;
      console.log(`\n${key} (${name}, ${dev})`);
      await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: hgt, deviceScaleFactor: 1, mobile: touch && w < 1100, screenOrientation: { type: w > hgt ? 'landscapePrimary' : 'portraitPrimary', angle: w > hgt ? 90 : 0 } });
      await c.send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: touch ? 5 : 0 });
      await c.send('Emulation.setEmitTouchEventsForMouse', { enabled: touch, configuration: touch ? 'mobile' : 'desktop' });
      const e0 = errs.length;
      await boot({ quant: true });
      await js(`try { localStorage.removeItem('tradehub_cortex_sub'); localStorage.removeItem('tradehub_cortex_jkind'); } catch (e) {} return 1;`);
      ok(`${key}: html[data-dev="${dev}"]`, (await js(`return document.documentElement.dataset.dev;`)) === dev);
      await tab('cortex');
      ok(`${key}: Helios opens on Overview`, await until(`!!document.querySelector('[data-cortex-tab] [data-ncx-subpage="overview"] [data-ncx-card="equity"]')`, 10000));
      for (const [pg, sub, kind, view = 'trades'] of PAGES) {
        const side = sub === 'shadow' || sub === 'live';   // sides of Overview (2026-12-14)
        await js(`var b=document.querySelector('[data-ncx-sub="${side ? 'overview' : sub}"]'); if (!b.classList.contains('is-on')) b.click(); return 1;`);
        if (side) await js(`document.querySelector('[data-ncx-okind="${sub}"]').click(); return 1;`);
        let ready = await until(`!!document.querySelector('[data-ncx-subpage="${sub}"]:not([data-ncx-loading])')`, 6000);
        if (kind) {
          await js(`document.querySelector('[data-ncx-jkind="${kind}"]').click(); return 1;`);
          await until(`!!document.querySelector('[data-ncx-journal] [data-journal-view] [data-seg="${view}"]')`, 6000);
          await js(`document.querySelector('[data-ncx-journal] [data-journal-view] [data-seg="${view}"]').click(); return 1;`);
          ready = ready && await until(`document.querySelector('[data-ncx-jkind="${kind}"]').classList.contains('is-on') && document.querySelectorAll('${view === 'activity' ? '[data-ncx-journal] [data-ncx-event]' : '[data-ncx-journal] tbody tr, [data-ncx-journal] .tbj-m'}').length > 0`, 8000);
        }
        await sleep(900);   // charts draw at their measured width, the desk views read once
        const m = JSON.parse(await js(MEASURE(touch, '[data-cortex-tab]')));
        const pill = JSON.parse(await js(`var bar=document.querySelector('[data-ncx-subs]'), on=bar.querySelector('.is-on'), a=bar.getBoundingClientRect(), b=on.getBoundingClientRect(); return JSON.stringify({ inView: b.left >= a.left - 1 && b.right <= a.right + 1, h: Math.round(b.height) });`));
        ok(`${key} ${pg}: drawn, no sideways scroll, nothing off the screen`, ready && !m.missing && m.pageW <= w + 1 && !m.over.length, JSON.stringify({ ready, pageW: m.pageW, over: m.over }));
        ok(`${key} ${pg}: the open pill in view${touch ? ', every Helios control at least ' + SMALL + ' px' : ''}`, pill.inView && (!touch || (!m.small.length && pill.h >= 30)), JSON.stringify({ pill, small: m.small.slice(0, 8) }));
        tableSmall += (m.table || []).length;
        await shot(`${key}-${pg}`);
      }
      // A move's drawer and the Settings popup, on the screen.
      await js(`var o=document.querySelector('[data-ncx-sub="overview"]'); if (!o.classList.contains('is-on')) o.click(); document.querySelector('[data-ncx-okind="overview"]').click(); return 1;`);
      await until(`!!document.querySelector('[data-ncx-card="moves"] [data-ncx-event]')`, 6000);
      await js(`document.querySelector('[data-ncx-card="moves"] [data-ncx-event]').click(); return 1;`);
      const dr = await until(`!!document.querySelector('[data-ncx-drawer]')`, 6000) && JSON.parse(await js(MEASURE(touch, '[data-ncx-drawer]')));
      const box = dr && JSON.parse(await js(`var r=document.querySelector('[data-ncx-drawer]').getBoundingClientRect(); return JSON.stringify({ l: r.left, r: r.right, t: r.top, b: r.bottom });`));
      ok(`${key}: a move's drawer fits the screen${touch ? ', its controls at least ' + SMALL + ' px' : ''}`, !!dr && box.l >= -1 && box.r <= w + 1 && box.t >= -1 && box.b <= hgt + 1 && !dr.over.length && (!touch || !dr.small.length), JSON.stringify({ box, over: dr && dr.over, small: dr && dr.small }));
      await shot(`${key}-drawer`);
      await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); return 1;`);
      await until(`!document.querySelector('[data-ncx-drawer]')`, 3000);
      await js(`document.querySelector('[data-ncx-settings-btn]').click(); return 1;`);
      // Measured once it has eased open: mid-way a 40 px button is drawn a little smaller.
      const st = await until(`(function(){ var p=document.querySelector('[data-ncx-settings-pop]'); return !!p && !!p.querySelector('[data-ncx-group="money"]') && !p.closest('body > *').getAnimations({subtree:true}).some(function(a){ var t=a.effect && a.effect.getComputedTiming(); return a.playState==='running' && t && isFinite(t.endTime); }); })()`, 8000) && JSON.parse(await js(MEASURE(touch, '[data-ncx-settings-pop]')));
      const sb = st && JSON.parse(await js(`var r=document.querySelector('[data-ncx-settings-pop]').getBoundingClientRect(); return JSON.stringify({ l: r.left, r: r.right });`));
      ok(`${key}: the Settings popup fits the screen${touch ? ', its controls at least ' + SMALL + ' px' : ''}`, !!st && sb.l >= -1 && sb.r <= w + 1 && !st.over.length && (!touch || !st.small.length), JSON.stringify({ sb, over: st && st.over, small: st && st.small.slice(0, 10) }));
      await shot(`${key}-settings`);
      await js(`var x=document.querySelector('[data-ncx-settings-pop] [data-stp-close]'); if (x) x.click(); return 1;`);
      await until(`!document.querySelector('[data-ncx-settings-pop]')`, 3000);
      ok(`${key}: no uncaught error`, errs.length === e0, errs.slice(e0).join(' | '));
    }
    console.log(`\n  journal table targets under ${SMALL}px on touch screens (TradeHub's journal, Batch 6): ${tableSmall}`);
  } catch (e) { fail++; console.log('  FAIL threw: ' + (e && e.stack || e)); }
  console.log(`\n${pass} passed, ${fail} failed`);
  c.close && c.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
