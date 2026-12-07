// TradeHub on every device (Batch 6, Mobile & Tablet; plan: A1-Priv docs/TradeHub/mobile-overhaul.md).
// Every tab, and the first sub-tab bar of each, at ten screens: a folded Fold, three phones, a phone sideways, an
// unfolded Fold, an iPad both ways, and three desktops. Neo Cortex is left out (Batch 5 D9 redesigns it).
//
// Each page, hard checks: no sideways scroll of the page, nothing (button, input, text) running off the screen, no
// uncaught error. Measured and listed (hard with STRICT=1, the end state of M9): touch targets under 40 px on a touch
// screen. DEVICES_OUT=file.json writes every finding for the audit; SHOTS_DIR=dir saves a shot of each page.
//
//   node tests/live/tradehub-devices.live.js                 every screen
//   ONLY=390x844,820x1180 node tests/live/tradehub-devices.live.js
'use strict';
const fs = require('fs');
const path = require('path');
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 700) : '')); }
};

// [width, height, touch, name]. dev = the class the plan gives it (M2's device.js).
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
const STRICT = process.env.STRICT === '1';
const SKIP_TABS = new Set(['cortex']);
const SMALL = 40;

// The page's findings: leaves past the screen edge (a horizontal scroller may hold wider content), and small targets.
const MEASURE = (touch) => `
  const W = document.documentElement.clientWidth, H = innerHeight, over = [], small = [];
  const scrollsX = (n) => { for (let p = n.parentElement; p && p !== document.body; p = p.parentElement) {
    const s = getComputedStyle(p).overflowX; if ((s === 'auto' || s === 'scroll') && p.scrollWidth > p.clientWidth + 1) return true; } return false; };
  const label = (e) => e.tagName.toLowerCase() + (e.className && e.className.baseVal === undefined && String(e.className).trim() ? '.' + String(e.className).trim().split(/\\s+/)[0] : '') +
    ' "' + (e.getAttribute('aria-label') || e.textContent || e.value || '').trim().replace(/\\s+/g, ' ').slice(0, 28) + '"';
  const seen = new Set();
  document.querySelectorAll('#tradeboard-root button, #tradeboard-root input, #tradeboard-root select, #tradeboard-root textarea, #tradeboard-root a, #tradeboard-root [role=button], #tradeboard-root span, #tradeboard-root div').forEach((e) => {
    if (e.closest('[hidden]') || e.closest('[data-ncx-subs]')) return;
    const r = e.getBoundingClientRect();
    if (!r.width || !r.height || r.bottom < 0 || r.top > H * 3) return;
    const cs = getComputedStyle(e);
    if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) return;
    const ctl = /^(BUTTON|INPUT|SELECT|TEXTAREA|A)$/.test(e.tagName) || e.getAttribute('role') === 'button';
    const leaf = ctl || (!e.children.length && (e.textContent || '').trim());
    if (!leaf) return;
    if ((r.right > W + 1 || r.left < -1) && !scrollsX(e)) over.push(label(e) + ' ' + Math.round(r.left) + '..' + Math.round(r.right) + '/' + W);
    if (${touch} && ctl && e.type !== 'hidden' && e.type !== 'range' && (r.width < ${SMALL} || r.height < ${SMALL})) {
      const k = label(e); if (!seen.has(k)) { seen.add(k); small.push(k + ' ' + Math.round(r.width) + 'x' + Math.round(r.height)); }
    }
  });
  return JSON.stringify({ pageW: document.documentElement.scrollWidth, W, over: over.slice(0, 15), small, nSmall: small.length });
`;

// The page's first sub-tab bar (not the nav, not a card's own tabs, not the chart workspaces): its buttons' labels.
const SUBS = `
  const bars = [...document.querySelectorAll('#tradeboard-root [role=tablist], #tradeboard-root .sc-seg')].filter((b) =>
    b.offsetParent && !b.closest('.lay-card') && !b.matches('.cw-tabs,.nc-subs,.tkp-tabs,.cpk-nav,.dbr-tabs') && !b.closest('.tb-sidebar,.tb-drawer,[data-nq-dock]') &&
    [...b.querySelectorAll('button,[role=tab]')].filter((x) => x.offsetParent).length > 1);
  const b = bars[0]; if (!b) return '[]';
  return JSON.stringify([...b.querySelectorAll('button,[role=tab]')].filter((x) => x.offsetParent).map((x) => (x.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 30)));
`;
const CLICK_SUB = (i) => `
  const bars = [...document.querySelectorAll('#tradeboard-root [role=tablist], #tradeboard-root .sc-seg')].filter((b) =>
    b.offsetParent && !b.closest('.lay-card') && !b.matches('.cw-tabs,.nc-subs,.tkp-tabs,.cpk-nav,.dbr-tabs') && !b.closest('.tb-sidebar,.tb-drawer,[data-nq-dock]') &&
    [...b.querySelectorAll('button,[role=tab]')].filter((x) => x.offsetParent).length > 1);
  const x = bars[0] && [...bars[0].querySelectorAll('button,[role=tab]')].filter((x) => x.offsetParent)[${i}]; if (x) x.click(); return !!x;
`;

(async () => {
  const api = quantApi();
  const c = await connect({ mock: api.mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, boot } = driver(c);
  const audit = [];
  const shot = async (name) => {
    if (!process.env.SHOTS_DIR) return;
    const r = await c.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(process.env.SHOTS_DIR, name + '.png'), Buffer.from(r.result.data, 'base64'));
  };

  for (const [w, hgt, touch, name, dev] of SCREENS) {
    const key = w + 'x' + hgt;
    if (ONLY.length && !ONLY.includes(key)) continue;
    console.log(`\n${key} (${name}, ${dev})`);
    await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: hgt, deviceScaleFactor: 1, mobile: touch && w < 1100, screenOrientation: { type: w > hgt ? 'landscapePrimary' : 'portraitPrimary', angle: w > hgt ? 90 : 0 } });
    await c.send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: touch ? 5 : 0 });
    await c.send('Emulation.setEmitTouchEventsForMouse', { enabled: touch, configuration: touch ? 'mobile' : 'desktop' });
    const e0 = errs.length;
    await boot({ quant: true });
    await sleep(1500);
    const ids = JSON.parse(await js(`return JSON.stringify([...new Set([...document.querySelectorAll('.tb-navtab')].map(function(b){return b.dataset.navid;}))]);`)).filter((t) => !SKIP_TABS.has(t));
    ok(`${key}: every tab is in the nav (${ids.length})`, ids.length >= 11, ids.join(','));
    ok(`${key}: html[data-dev="${dev}"] (ui/device.js)`, (await js(`return document.documentElement.dataset.dev;`)) === dev, await js(`return document.documentElement.dataset.dev;`));
    // M3, the shell of each class.
    const shell = JSON.parse(await js(`
      var vis = function (e) { if (!e) return false; var r = e.getBoundingClientRect(), cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
      var bar = document.querySelector('.tb-bbar'), side = document.querySelector('.tb-desktop-header'), top = document.querySelector('.tb-mtop');
      var pl = document.querySelector('.tb-mtop-pl'), tabs = bar ? [...bar.querySelectorAll('.tb-bbar-tab')] : [];
      return JSON.stringify({ bar: vis(bar), tabs: tabs.length, tabMin: Math.min.apply(null, tabs.map(function (t) { var r = t.getBoundingClientRect(); return Math.min(r.width, r.height); }).concat([999])),
        barBottom: bar ? Math.round(bar.getBoundingClientRect().bottom) : 0, top: vis(top), zoneInTop: !!(top && top.querySelector('[data-tb-local-zone]')),
        nameCut: pl ? pl.scrollWidth > pl.clientWidth + 1 : null, side: vis(side), sideW: side ? Math.round(side.getBoundingClientRect().width) : 0,
        sidePos: side ? getComputedStyle(side).position : '', paneLeft: Math.round((document.querySelector('.tb-scroll-visible') || document.body).getBoundingClientRect().left) });`));
    if (dev === 'phone') {
      ok(`${key}: the phone shell: top bar + bottom bar (4 tabs + More, each >= 44 px), no side panel`, shell.top && shell.bar && shell.tabs === 5 && shell.tabMin >= 44 && !shell.side && shell.barBottom === hgt, JSON.stringify(shell));
      ok(`${key}: the top bar has no time zone and the tab's name is whole`, !shell.zoneInTop && shell.nameCut === false, JSON.stringify(shell));
      await js(`document.querySelector('[data-bnav="more"]').click(); return 1;`); await sleep(400);
      const more = JSON.parse(await js(`var s=document.querySelector('.tb-more'), r=s.getBoundingClientRect(), bar=document.querySelector('.tb-bbar').getBoundingClientRect();
        return JSON.stringify({ open: getComputedStyle(s).visibility === 'visible', tiles: s.querySelectorAll('.tb-navtab').length, zone: !!s.querySelector('[data-tb-local-zone]'),
          rows: s.querySelectorAll('.tb-side-row').length, above: r.bottom <= bar.top + 1, fits: r.top >= 0 });`));
      ok(`${key}: More opens above the bar with every tab, the time zone and the controls`, more.open && more.tiles >= 12 && more.zone && more.rows >= 4 && more.above && more.fits, JSON.stringify(more));
      await js(`document.querySelector('.tb-mobile-header .tb-scrim').click(); return 1;`); await sleep(300);
      ok(`${key}: a tap outside shuts it`, await js(`return getComputedStyle(document.querySelector('.tb-more')).visibility === 'hidden';`));
    } else if (dev === 'tablet') {
      ok(`${key}: the tablet shell: the 60 px rail, no bottom bar, no phone top bar`, shell.side && shell.sideW === 60 && !shell.bar && !shell.top, JSON.stringify(shell));
      await js(`document.querySelector('.tb-desktop-header .tb-side-toggle').click(); return 1;`); await sleep(450);
      const open = JSON.parse(await js(`var s=document.querySelector('.tb-desktop-header'); return JSON.stringify({ w: Math.round(s.getBoundingClientRect().width), scrim: !!document.querySelector('.tb-rail-scrim'), paneLeft: Math.round(document.querySelector('.tb-scroll-visible').getBoundingClientRect().left) });`));
      ok(`${key}: opened, the panel lies over the page (the page does not move)`, open.w > 200 && open.scrim && open.paneLeft === shell.paneLeft, JSON.stringify([shell.paneLeft, open]));
      await js(`document.querySelector('.tb-rail-scrim').click(); return 1;`); await sleep(450);
      ok(`${key}: a tap outside shuts it back to the rail`, await js(`return Math.round(document.querySelector('.tb-desktop-header').getBoundingClientRect().width) === 60 && !document.querySelector('.tb-rail-scrim');`));
    } else {
      ok(`${key}: the desktop shell: the side panel, no bottom bar`, shell.side && !shell.bar && !shell.top && shell.sidePos !== 'fixed', JSON.stringify(shell));
    }
    for (const id of ids) {
      await js(`var b=[...document.querySelectorAll('.tb-navtab[data-navid="${id}"]')].find(function(x){return x.offsetParent;}) || document.querySelector('.tb-navtab[data-navid="${id}"]'); if(b) b.click(); return 1;`);
      await sleep(1300);
      const pages = [[id, null]];
      const subs = JSON.parse(await js(SUBS));
      subs.slice(1, 6).forEach((s, i) => pages.push([id + '-' + (s.replace(/[^A-Za-z]+/g, '').toLowerCase() || i + 1), i + 1]));
      for (const [pg, sub] of pages) {
        if (sub != null) { await js(CLICK_SUB(sub)); await sleep(900); }
        const m = JSON.parse(await js(MEASURE(touch)));
        ok(`${key} ${pg}: no sideways scroll, nothing off the screen`, m.pageW <= w + 1 && !m.over.length, JSON.stringify({ pageW: m.pageW, over: m.over }));
        if (STRICT && touch) ok(`${key} ${pg}: no touch target under ${SMALL}px`, !m.nSmall, m.small.slice(0, 10).join(' | '));
        audit.push({ screen: key, name, dev, page: pg, pageW: m.pageW, over: m.over, nSmall: m.nSmall, small: m.small.slice(0, 40) });
        await shot(`${key}-${pg}`);
      }
      if (subs.length > 1) { await js(CLICK_SUB(0)); await sleep(400); }
    }
    ok(`${key}: no uncaught error`, errs.length === e0, errs.slice(e0).join(' | '));
  }
  if (process.env.DEVICES_OUT) fs.writeFileSync(process.env.DEVICES_OUT, JSON.stringify(audit, null, 1));
  const smallTotal = audit.reduce((a, r) => a + r.nSmall, 0);
  console.log(`\n  touch targets under ${SMALL}px (all touch pages): ${smallTotal}`);
  console.log(`\n${pass} passed, ${fail} failed`);
  c.close && c.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
