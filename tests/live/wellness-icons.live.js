// Wellness (V1/wellness.html): every category icon is a clean outline SVG (Tony, 2026-12-24), all one size and
// one color: a stored emoji draws its matching outline (or a dot), and nothing in her saved document changes
// until she saves a category; the editor picks an outline by name. Real page (served by
// cdp.js from this working copy), fake Firestore. The categories here are TEST data, never hers.
//
// Run: node tests/live/wellness-icons.live.js
// Uses its own browser (CDP_PORT 9488 unless set) and closes it at the end (rulebook 27).
'use strict';
process.env.CDP_PORT = process.env.CDP_PORT || '9488';
const { connect, evalJs, sleep, shotPath } = require('./cdp.js');
const { firebaseMock } = require('./fake-firebase.js');
const fs = require('fs');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};
const PAGE = 'https://anthonyn99.github.io/A1/V1/wellness.html';
const MOON = '\u{1F319}', DROP = '\u{1F4A7}', SUN = '\u{1F324}', RUN = '\u{1F3C3}', PLATE = '\u{1F37D}', LOTUS = '\u{1F9D8}', CUP = '\u{1F964}';
const cat = (id, name, icon, order, extra) => Object.assign({ id, name, icon, color: '#8D769A', order, archived: false,
  fields: [{ id: id + 'f', label: 'Hours', type: 'number', required: true }] }, extra || {});
const CATS = [
  cat('c1', 'Sleep', MOON, 0), cat('c2', 'Water', DROP, 1), cat('c3', 'Mood', SUN, 2), cat('c4', 'Exercise', RUN, 3),
  cat('c5', 'Meals', PLATE, 4), cat('c6', 'Meditation', LOTUS, 5),
  cat('c7', 'Night walk', MOON, 6),          // her own category with an emoji she typed: drawn as the moon
  cat('c8', 'Tea', CUP, 7),                  // an emoji with no outline of its own: drawn as a dot
  cat('c9', 'Stretch', '', 8),               // no icon at all
  cat('c10', 'Naps', MOON, 9, { archived: true }),
];
const SEED = {
  'dashboards/wellness': { categories: CATS, settings: { reminderTime: '20:00', remindersEnabled: false } },
  'dashboards/wellness/entries/e1': { categoryId: 'c1', timestamp: Date.now() - 3600e3, values: { c1f: 7 } },
};

(async () => {
  const c = await connect({ mock: firebaseMock({ patterns: ['https://*.workers.dev/*'], handle: (req) => (req.method === 'OPTIONS' ? { status: 204, text: '' } : null) }) });
  await c.send('Page.enable'); await c.send('Runtime.enable');
  const errs = [];
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text || '').slice(0, 300)); });
  const js = (e) => evalJs(c, e);
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 2, mobile: false });
  await c.send('Page.navigate', { url: 'https://anthonyn99.github.io/A1/LifeHub/lifehub.js' }); await sleep(300);
  await js(`localStorage.clear(); sessionStorage.clear(); sessionStorage.setItem('__fakefs_docs', ${JSON.stringify(JSON.stringify(SEED))}); return 1;`);
  await c.send('Page.navigate', { url: PAGE });
  for (let i = 0; i < 30 && !(await js(`return document.querySelectorAll('.wl-cat-card').length;`)); i++) await sleep(500);

  console.log('\nThe dashboard cards');
  const cards = await js(`return Array.from(document.querySelectorAll('.wl-cat-card')).map(b => { const i = b.querySelector('.wl-cat-icon'), s = i.querySelector('svg'), r = s && s.getBoundingClientRect();
    return { name: b.querySelector('.wl-cat-name').textContent, text: i.textContent, svg: !!s, w: r ? r.width : 0, h: r ? r.height : 0, stroke: s ? getComputedStyle(s).stroke : '', fill: s ? getComputedStyle(s).fill : '',
      iw: i.getBoundingClientRect().width, ih: i.getBoundingClientRect().height }; });`);
  const by = (n) => cards.find((x) => x.name === n) || {};
  const starters = ['Sleep', 'Water', 'Mood', 'Exercise', 'Meals', 'Meditation'];
  ok('nine active cards', cards.length === 9, cards.length);
  ok('every starter category draws an outline SVG and no text', starters.every((n) => by(n).svg && by(n).text === ''), JSON.stringify(cards.map((x) => [x.name, x.svg, x.text])));
  ok('the six icons are one size (17px square)', starters.every((n) => Math.abs(by(n).w - 17) < 0.6 && Math.abs(by(n).h - 17) < 0.6), JSON.stringify(starters.map((n) => [by(n).w, by(n).h])));
  ok('...and one color, outline only (no fill)', new Set(starters.map((n) => by(n).stroke)).size === 1 && starters.every((n) => by(n).fill === 'none'), JSON.stringify(starters.map((n) => [by(n).stroke, by(n).fill])));
  ok('an emoji she typed draws its outline, never the emoji', by('Night walk').svg && by('Night walk').text === '' && by('Tea').svg && by('Tea').text === '');
  ok('no emoji anywhere on the dashboard', !/\p{Extended_Pictographic}/u.test(cards.map((x) => x.text).join('')));
  ok('a category with no icon keeps its dot', by('Stretch').text === '\u2022' && !by('Stretch').svg);
  fs.writeFileSync(shotPath('wellness-icons-dash'), Buffer.from((await c.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));

  console.log('\nThe log and history titles');
  await js(`document.querySelector('.wl-cat-card[data-cat="c1"]').click(); return 1;`); await sleep(600);
  const titles = await js(`return ['wl-log-title', 'wl-hist-title'].map(id => { const e = document.getElementById(id); return { shown: !!e.offsetParent, svg: !!e.querySelector('svg.wli'), text: e.textContent, h: e.getBoundingClientRect().height }; });`);
  const shown = titles.filter((t) => t.shown);
  ok('the open category\'s title draws the outline icon beside its name, on one line', shown.length > 0 && shown.every((t) => t.svg && /^\s*Sleep/.test(t.text) && t.h < 24), JSON.stringify(titles));
  await js(`document.querySelector('.wl-hbtn[data-nav="dash"]').click(); return 1;`); await sleep(300);
  await js(`document.querySelector('.wl-cat-card[data-cat="c7"]').click(); return 1;`); await sleep(600);
  ok('her own category\'s title draws the outline too', await js(`return ['wl-log-title', 'wl-hist-title'].map(id => document.getElementById(id)).filter(e => e.offsetParent).every(e => !!e.querySelector('svg.wli') && /^\\s*Night walk/.test(e.textContent));`));

  console.log('\nSettings: the category lists');
  await js(`const b = Array.from(document.querySelectorAll('.wl-hbtn[data-nav]')).find(x => !['dash'].includes(x.dataset.nav) && document.getElementById('view-' + x.dataset.nav) && document.getElementById('view-' + x.dataset.nav).querySelector('#wl-mgr-list')); b.click(); return 1;`); await sleep(600);
  const rows = await js(`return Array.from(document.querySelectorAll('#wl-mgr-list .wl-mgr-row, #wl-arch-list .wl-mgr-row')).map(r => { const n = r.querySelector('.wl-mgr-name'), s = n.querySelector('svg.wli'); return { id: r.dataset.id, svg: !!s, w: s ? s.getBoundingClientRect().width : 0, text: n.textContent.trim() }; });`);
  const row = (id) => rows.find((r) => r.id === id) || {};
  ok('starter rows draw the outline icon, one size', ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'].every((id) => row(id).svg && Math.abs(row(id).w - 12) < 0.6), JSON.stringify(rows));
  ok('her own rows (and an archived one) draw outlines, no emoji', ['c7', 'c8', 'c10'].every((id) => row(id).svg) && row('c7').text === 'Night walk' && row('c10').text === 'Naps', JSON.stringify(rows));
  fs.writeFileSync(shotPath('wellness-icons-settings'), Buffer.from((await c.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));

  console.log('\nThe editor and her saved data');
  await js(`document.querySelector('[data-edit-cat="c1"]').click(); return 1;`); await sleep(500);
  ok('the editor opens the stored emoji as its outline, picked', (await js(`return document.getElementById('wl-cat-icon').value + '|' + (document.querySelector('#wl-cat-icons .wl-chip.on') || {}).dataset.icon;`)) === 'moon|moon');
  ok('the picker offers outline icons only', await js(`const b = Array.from(document.querySelectorAll('#wl-cat-icons [data-icon]')); return b.length >= 10 && b.filter(x => x.dataset.icon).every(x => !!x.querySelector('svg.wli'));`));
  ok('nothing was written, and the saved document is untouched', await js(`return __fakeFs.log.length === 0 && JSON.stringify(__fakeFs.docs['dashboards/wellness']) === ${JSON.stringify(JSON.stringify(SEED['dashboards/wellness']))};`),
    await js(`return JSON.stringify(__fakeFs.log).slice(0, 300);`));
  await js(`document.querySelector('#wl-cat-icons [data-icon="heart"]').click(); document.getElementById('wl-cat-save').click(); return 1;`); await sleep(900);
  ok('picking an outline and saving stores its name', await js(`return ((__fakeFs.docs['dashboards/wellness'] || {}).categories || []).find(c => c.id === 'c1').icon === 'heart';`),
    await js(`return JSON.stringify(((__fakeFs.docs['dashboards/wellness'] || {}).categories || []).map(c => c.icon));`));
  ok('no page errors', errs.length === 0, errs.join(' | '));

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
