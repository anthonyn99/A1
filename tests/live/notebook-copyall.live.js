// Notebook's Copy all button and MyJournal without tags, on the fixture host
// (tests/live/fixtures/notebook-host.html: a MyJournal instance, like TradeHub's
// Playbook). Copy all puts the whole page on the clipboard as Markdown (plain
// text) + the document HTML, says "Copied", and leaves the selection alone;
// MyJournal shows no tags row, tag chips or tag in the sidebar.
// On Veda's side a page's images go to the PC's bridge (faked here) and come
// back as file paths in the Markdown; Tony's side never calls it.
//
// Run: node tests/live/notebook-copyall.live.js
'use strict';
const LIVE = './';
const { connect, evalJs, sleep } = require(LIVE + 'cdp.js');
const { firebaseMock } = require(LIVE + 'fake-firebase.js');
const URL = 'https://anthonyn99.github.io/A1/tests/live/fixtures/notebook-host.html';
const ORIGIN = 'https://anthonyn99.github.io';
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (x !== undefined ? '  -> ' + String(x).slice(0, 500) : '')); } };
const T0 = Date.now();
const HTML = '<h2>Rules</h2><p>Cut <strong>losers</strong> fast and <em>let</em> winners run.</p><ul><li>one</li><li>two</li></ul>';
const SEED = { 'dashboards/nb_test': { _order: ['e_1_alpha'], activeId: 'e_1_alpha', savedAt: T0 - 60000,
  e_e_1_alpha: { id: 'e_1_alpha', title: 'Alpha rules', template: 'page', created: T0 - 86400000, updated: T0 - 60000,
    tags: ['old'], data: { html: HTML, attachments: [] }, rev: 1 } } };

const PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk';
const IMG_A = 'data:image/png;base64,' + PX + 'AAAA', IMG_B = 'data:image/png;base64,' + PX + 'BBBB';
const IMG_HTML = `<p>Before</p><p><span class="pg-img-wrap" contenteditable="false"><img src="${IMG_A}" alt="image"></span></p><p>Between</p><p><img src="${IMG_B}" alt="chart"></p><p>After</p><p><img src="${IMG_A}" alt="again"></p>`;
const bridge = { posts: [], mode: 'up' };

(async () => {
  const fb = firebaseMock();
  const c = await connect({ mock: {
    patterns: [...fb.patterns, 'http://127.0.0.1:8781/*'],
    handle(r) {
      if (!r.url.startsWith('http://127.0.0.1:8781')) return fb.handle(r);
      if (r.method === 'OPTIONS') return { status: 204, text: '' };
      const imgs = JSON.parse(r.postData || '{}').images || [];
      bridge.posts.push(imgs);
      if (bridge.mode === 'down') return { status: 502, text: 'down' };
      return { json: { ok: true, paths: imgs.map((s, i) => (bridge.mode === 'partial' && i ? null : `C:/pics/${s === IMG_A ? 'a' : 'b'}.png`)) } };
    },
  } });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  const js = (e) => evalJs(c, e);
  const until = async (expr, ms) => { for (let i = 0; i < (ms || 8000) / 200; i++) { if (await js(`return !!(${expr});`)) return true; await sleep(200); } return false; };
  await c.send('Storage.clearDataForOrigin', { origin: ORIGIN, storageTypes: 'all' });
  await c.send('Page.navigate', { url: ORIGIN + '/A1/Shared/tni.js' }); await sleep(400);
  await js(`localStorage.clear(); sessionStorage.clear(); sessionStorage.setItem('__fakefs_docs', ${JSON.stringify(JSON.stringify(SEED))}); 1`);
  await c.send('Page.navigate', { url: URL });
  if (!(await until('window.__hostReady', 10000))) throw new Error('host did not load');
  await js('window.__mount().then(() => { window.__mounted = true; }, (e) => { window.__mountErr = String(e && e.stack || e); }); 1');
  await until('window.__mounted || window.__mountErr', 15000);
  const err = await js('return window.__mountErr || null;'); if (err) throw new Error(err);
  await until('window.__ready', 8000); await sleep(800);
  await js(`var r=document.querySelector('#nb-entries-list .entry-item[data-entry-id="e_1_alpha"] .entry-item-title'); r && r.click(); 1`); await sleep(1200);

  console.log('\nTags are gone');
  ok('no tags row / add-tag input', await js(`return !document.getElementById('nb-tags-row') && !document.getElementById('nb-add-tag-input');`));
  ok('no tag filter chips', await js(`return !document.querySelector('#nb-root .docx-tagchips');`));
  ok('the sidebar row shows no tag', await js(`return document.querySelector('#nb-entries-list .entry-item[data-entry-id="e_1_alpha"]').innerText.indexOf('old') < 0;`),
    await js(`return document.querySelector('#nb-entries-list .entry-item[data-entry-id="e_1_alpha"]').innerText;`));
  ok('the editor shows the page', await js(`return /losers/.test(document.getElementById('nb-page-editor').innerHTML);`));

  console.log('\nCopy all');
  // The ribbon (Copy all with it) shows in edit mode only, as everywhere.
  await js(`if (document.getElementById('nb-page-editor').getAttribute('contenteditable') !== 'true') document.getElementById('nb-btn-edit').click(); 1`);
  await until(`document.querySelector('#nb-page-toolbar.edit-mode')`, 5000); await sleep(300);
  await js(`window.__cb = {}; var o = DataTransfer.prototype.setData; DataTransfer.prototype.setData = function (t, v) { window.__cb[t] = v; return o.call(this, t, v); }; 1`);
  const btn = JSON.parse(await js(`var b=document.querySelector('#nb-page-toolbar .docx-copyall-btn'); if(!b) return 'null'; var r=b.getBoundingClientRect(); return JSON.stringify({x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,txt:b.innerText});`));
  ok('the page toolbar has a Copy all button', btn && btn.w > 0 && /Copy all/.test(btn.txt), JSON.stringify(btn));
  // A real click (user activation), as a person would press it.
  for (const type of ['mousePressed', 'mouseReleased']) await c.send('Input.dispatchMouseEvent', { type, x: btn.x, y: btn.y, button: 'left', clickCount: 1 });
  await sleep(300);
  const cb = JSON.parse(await js('return JSON.stringify(window.__cb);'));
  ok('plain text is the Markdown', cb['text/plain'] === '## Rules\n\nCut **losers** fast and *let* winners run.\n\n- one\n- two', JSON.stringify(cb['text/plain']));
  ok('rich text is the document HTML', /<h2>Rules<\/h2>/.test(cb['text/html'] || '') && /<strong>losers<\/strong>/.test(cb['text/html'] || ''), cb['text/html']);
  ok('the button says "Copied"', await js(`return document.querySelector('#nb-page-toolbar .docx-copyall-lbl').textContent === 'Copied';`));
  await sleep(1900);
  ok('...then goes back to "Copy all"', await js(`return document.querySelector('#nb-page-toolbar .docx-copyall-lbl').textContent === 'Copy all';`));
  ok('the editor selection was not changed into a select-all', await js(`var s=getSelection(); return !s.rangeCount || s.isCollapsed || !document.getElementById('nb-page-editor').contains(s.anchorNode);`));

  console.log("\nTony's side with an image");
  const press = async (key) => {
    const r = JSON.parse(await js(`window.__cb = {}; var b=document.querySelector('#${key}-page-toolbar .docx-copyall-btn'), q=b.getBoundingClientRect(); return JSON.stringify({x:q.left+q.width/2,y:q.top+q.height/2});`));
    for (const type of ['mousePressed', 'mouseReleased']) await c.send('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', clickCount: 1 });
    await until(`!/^(Copy all|Copying)$/.test(document.querySelector('#${key}-page-toolbar .docx-copyall-lbl').textContent)`, 6000);
    return JSON.parse(await js(`var b=document.querySelector('#${key}-page-toolbar .docx-copyall-btn'); return JSON.stringify({ md: window.__cb['text/plain'], html: window.__cb['text/html'] || '', lbl: b.querySelector('.docx-copyall-lbl').textContent, tip: b.title });`));
  };
  const settle = (key) => until(`document.querySelector('#${key}-page-toolbar .docx-copyall-lbl').textContent === 'Copy all'`, 7000);
  await js(`document.getElementById('nb-page-editor').innerHTML = ${JSON.stringify(IMG_HTML)}; 1`);
  let r = await press('nb');
  ok('copies as before and never calls the bridge', bridge.posts.length === 0 && /!\[image\]\(embedded-image\)/.test(r.md) && r.lbl === 'Copied', JSON.stringify([bridge.posts.length, r.md, r.lbl]));

  await settle('nb');
  console.log('\nPhone width');
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await sleep(800);
  ok('the button is still shown (icon only)', await js(`var b=document.querySelector('#nb-page-toolbar .docx-copyall-btn'); return getComputedStyle(b).display !== 'none' && getComputedStyle(b.querySelector('.docx-copyall-lbl')).display === 'none';`));
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

  console.log("\nVeda's side");
  await c.send('Page.navigate', { url: URL });
  await until('window.__hostReady', 10000);
  await js(`window.__ready = false; window.__mount({ profile: 'veda', key: 'vn', store: 'nb_test', title: 'Veda Notes', pinned: [], templates: null }).then(() => { window.__m2 = true; }, (e) => { window.__m2 = String(e && e.stack || e); }); 1`);
  await until('window.__m2', 15000); await until('window.__ready', 8000); await sleep(800);
  await js(`var x=document.querySelector('#vn-entries-list .entry-item[data-entry-id="e_1_alpha"] .entry-item-title'); x && x.click(); 1`); await sleep(1200);
  await js(`if (document.getElementById('vn-page-editor').getAttribute('contenteditable') !== 'true') document.getElementById('vn-btn-edit').click(); 1`);
  await until(`document.querySelector('#vn-page-toolbar.edit-mode')`, 5000); await sleep(300);
  await js(`window.__cb = {}; var o = DataTransfer.prototype.setData; DataTransfer.prototype.setData = function (t, v) { window.__cb[t] = v; return o.call(this, t, v); }; 1`);
  r = await press('vn');
  ok('a page without images never calls the bridge', bridge.posts.length === 0 && /\*\*losers\*\*/.test(r.md) && r.lbl === 'Copied', JSON.stringify([bridge.posts.length, r.md, r.lbl]));
  await settle('vn');
  const put = () => js(`document.getElementById('vn-page-editor').innerHTML = ${JSON.stringify(IMG_HTML)}; 1`);
  await put();
  bridge.mode = 'down';
  r = await press('vn');
  ok('bridge off: the text is copied and the button says so', /Before/.test(r.md) && /embedded-image/.test(r.md) && r.lbl === 'Copied, text only' && /StudyOS helper/.test(r.tip), JSON.stringify(r).slice(0, 400));
  await settle('vn');
  bridge.mode = 'partial';
  r = await press('vn');
  ok('a refused image is counted, not hidden', r.lbl === 'Copied, 1 image missing', r.lbl);
  await settle('vn');
  bridge.mode = 'up'; bridge.posts.length = 0;
  r = await press('vn');
  ok('each image is its file path, where it sits', r.md === 'Before\n\n![image](C:/pics/a.png)\n\nBetween\n\n![chart](C:/pics/b.png)\n\nAfter\n\n![again](C:/pics/a.png)', JSON.stringify(r.md));
  ok('an image used twice is sent once', bridge.posts.length === 1 && bridge.posts[0].length === 2, JSON.stringify(bridge.posts.map((p) => p.length)));
  ok('the rich text still holds the images', r.html.includes(IMG_A) && r.html.includes(IMG_B) && !r.html.includes('C:/pics'));
  ok('the button says "Copied"', r.lbl === 'Copied', r.lbl);
  await settle('vn');
  r = await press('vn');
  ok('a second click soon after needs no bridge', bridge.posts.length === 1 && /C:\/pics\/b\.png/.test(r.md));

  ok('no page errors', errs.length === 0, errs.join('\n'));
  console.log(`\n${pass} passed, ${fail} failed`);
  c.ws.close(); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
