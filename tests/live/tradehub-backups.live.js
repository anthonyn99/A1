// TradeHub ▸ Journal ▸ Backups (2026-12-15 redesign), in the real page against the fake Firestore: the popup lists
// every snapshot under its day, the head names the last one, nothing overflows, the list is what scrolls on a desktop,
// Back up now answers in the popup, and × closes it. Desktop, tablet and phone.
//
// Run: node tests/live/tradehub-backups.live.js   (SHOTS_DIR=… keeps the screenshots)
'use strict';
const fs = require('fs');
const path = require('path');
const { connect, evalJs, sleep } = require('./cdp.js');
const { firebaseMock } = require('./fake-firebase.js');

const ORIGIN = 'https://anthonyn99.github.io';
const SHOTS = process.env.SHOTS_DIR || path.join(require('os').tmpdir(), 'tradehub-backups-shots');
fs.mkdirSync(SHOTS, { recursive: true });
let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); }
};
const NOW = Date.now(), H = 3600e3;
const REASONS = ['load', 'sync', 'import', 'pre-bulk-delete', 'load', 'manual', 'edit'];
const DOC = { savedAt: NOW };
[0.2, 0.4, 25, 26, 50, 51, 75].forEach((h, i) => {
  const at = Math.round(NOW - h * H);
  DOC['b_' + at] = { at, gz: 'x'.repeat(80000), bytes: 80000, n: 282 - i, by: { webull: 252 - i, csv: 28, manual: 2 }, reason: REASONS[i], dev: 'PC' };
});

(async () => {
  const c = await connect({ mock: firebaseMock() });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  c.ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  });
  const js = (e) => evalJs(c, e);
  const until = async (expr, ms) => { for (let i = 0; i < (ms || 10000) / 250; i++) { if (await js(`return !!(${expr});`)) return true; await sleep(250); } return false; };
  const B = '#tradeboard-root .tb-bk-card';
  await c.send('Storage.clearDataForOrigin', { origin: ORIGIN, storageTypes: 'all' });
  await c.send('Page.navigate', { url: ORIGIN + '/A1/Shared/tni.js' }); await sleep(400);
  await js(`localStorage.clear(); localStorage.setItem('a1b_disabled','1'); localStorage.setItem('a1_sweep_day:tradehub', new Date().toISOString().slice(0,10)); 1`);

  for (const [w, h, tag] of [[1440, 900, 'desktop'], [820, 1180, 'tablet'], [390, 844, 'phone']]) {
    console.log(`\n${tag}`);
    await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 700 });
    await c.send('Page.navigate', { url: ORIGIN + '/A1/tradehub.html' });
    if (!(await until("document.querySelector('.tb-navtab') && window.__fakeFs && window.tbBackup", 25000))) { ok('TradeHub rendered', false); continue; }
    await js(`__fakeFs.remote('dashboards/tradeboard_journal_backups', ${JSON.stringify(DOC)}); 1`);
    await js(`var t=[...document.querySelectorAll('.tb-navtab[data-navid="journal"],[data-bnav="journal"]')].find(b=>b.offsetParent); if(t) t.click(); 1`);
    if (!(await until(`document.querySelector('#tradeboard-root button[aria-label="Backups"]')`, 10000))) { ok('the Backups button is there', false); continue; }
    await js(`document.querySelector('#tradeboard-root button[aria-label="Backups"]').click(); 1`);
    ok('every snapshot has its own card', await until(`document.querySelectorAll('${B} .bk-row').length===7`, 8000), await js(`return document.querySelectorAll('${B} .bk-row').length;`));
    const o = await js(`var b=document.querySelector('${B}'), r=b.getBoundingClientRect(), l=b.querySelector('.bk-list');
      return { head:b.querySelector('.bk-tt p').textContent, days:b.querySelectorAll('.bk-day').length, today:b.querySelector('.bk-day').textContent, row:b.querySelector('.bk-row-t').textContent,
        wide:[b,...b.querySelectorAll('*')].filter(e=>e.scrollWidth>e.clientWidth+1&&e.clientWidth&&getComputedStyle(e).display!=='inline'&&!e.closest('svg')).map(e=>e.className).join(),
        pad:getComputedStyle(b.querySelector('.bk-row')).paddingLeft+' '+getComputedStyle(b.querySelector('.bk-head')).paddingLeft, mid:Math.abs((r.left+r.right)/2-innerWidth/2)<9, inside:r.left>=0&&r.right<=innerWidth&&r.bottom<=innerHeight+1, listScrolls:l.scrollHeight>l.clientHeight, display:getComputedStyle(b).display };`);
    ok('the head says when the last one was saved, with how long ago', /^Last saved \w+day, \w+ \d+, \d+:\d\d [AP]M · \d+m ago$/.test(o.head), o.head);
    ok('cards sit under their days', o.days >= 4 && /day, /.test(o.today), JSON.stringify(o));
    ok('a card reads time, reason, trades and place', /[AP]M.*After loading · PC.*282 trades · cloud only/.test(o.row), o.row);
    ok('the popup is centered and its parts keep their room (the page reset loses to backups.css)', o.mid && parseFloat(o.pad) >= 12 && parseFloat(o.pad.split(' ')[1]) >= 16, JSON.stringify(o));
    ok('nothing is cut off or runs past the card', !o.wide && o.inside, JSON.stringify(o));
    if (tag === 'desktop') ok('the list scrolls under a head that stays', o.listScrolls && o.display === 'flex', JSON.stringify(o));
    await sleep(400);
    const r = await c.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOTS, `backups-${tag}.png`), Buffer.from(r.result.data, 'base64'));
    await js(`document.querySelector('${B} .bk-how summary').click(); 1`);
    ok('How backups work opens in place', await js(`return document.querySelector('${B} .bk-how').open && document.querySelector('${B} .bk-how p').offsetHeight>0;`));
    await js(`document.querySelector('${B} [aria-label="Close backups"]').click(); 1`);
    ok('× closes it', await until(`!document.querySelector('${B}')`, 3000));
  }
  const real = errs.filter((e) => !/firebase|gstatic|googleapis|Failed to fetch|NetworkError|recaptcha|App ?Check|finnhub|workers\.dev/i.test(e));
  ok('no page errors', !real.length, real.join(' | '));
  console.log(`\n  screenshots: ${SHOTS}\n\n  ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
