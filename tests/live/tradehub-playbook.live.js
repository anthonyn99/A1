// Notebook Phase 6: TradeHub's Playbook tab is a Notebook instance (MyJournal as
// key pb, store dashboards/tradehub_playbook). Real tradehub.html, fake Firestore,
// a fake trade-dashboard worker that records /daily-reminder.
//
//   1. the first open migrates the old pages[] doc once (ids kept, trashed kept
//      trashed, Daily Reminder first) and leaves the old doc as it was
//   2. the Daily Reminder is pinned (first, no trash button); only pages offered
//   3. its text reaches the launcher: pushed once on open, again after an edit,
//      as Markdown; another page's edit pushes nothing
//   4. leaving the tab and coming back keeps the editor and its content
//   5. a reload migrates nothing again; the edit is there; phone width fits
//
// Run: node tests/live/tradehub-playbook.live.js
'use strict';
const fs = require('fs');
const { connect, evalJs, sleep, shotPath } = require('./cdp.js');
const { firebaseMock } = require('./fake-firebase.js');

const ORIGIN = 'https://anthonyn99.github.io';
const URL = ORIGIN + '/A1/tradehub.html';
let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); }
};
const T0 = Date.now();
const OLD = { savedAt: T0 - 60000, pages: [
  { id: 'daily-reminder', title: 'Daily Reminder', body: '<h2>Before I trade</h2><p>Keep <strong>discipline</strong>.</p>', createdAt: T0 - 9e6, updatedAt: T0 - 8e6 },
  { id: 'pb_rules', title: 'Rules', body: '<ul><li>Cut losers fast</li></ul>', createdAt: T0 - 7e6, updatedAt: T0 - 6e6 },
  { id: 'pb_old', title: 'Old idea', body: '<p>gone</p>', createdAt: T0 - 5e6, updatedAt: T0 - 5e6, trashed: T0 - 86400000 },
] };

const posts = [];
const worker = {
  patterns: ['https://trade-dashboard.av1-2.workers.dev/*', 'https://tradeboard-api.av1.workers.dev/*', 'https://newshub-api.av1.workers.dev/*'],
  handle(req) {
    if (req.method === 'OPTIONS') return { status: 204, text: '' };
    if (/\/daily-reminder$/.test(req.url) && req.method === 'POST') {
      let b = null; try { b = JSON.parse(req.postData || 'null'); } catch (e) {}
      posts.push({ body: b, appcheck: !!(req.headers && (req.headers['X-Firebase-AppCheck'] || req.headers['x-firebase-appcheck'])) });
      return { json: { ok: true } };
    }
    return { json: { ok: true } };
  },
};

(async () => {
  const c = await connect({ mock: firebaseMock(worker) });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  c.ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  });
  const js = (e) => evalJs(c, e);
  const until = async (expr, ms) => { for (let i = 0; i < (ms || 10000) / 250; i++) { if (await js(`return !!(${expr});`)) return true; await sleep(250); } return false; };
  const size = (w, h) => c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 700 });
  const boot = async (seed) => {
    if (seed) {
      await c.send('Storage.clearDataForOrigin', { origin: ORIGIN, storageTypes: 'all' });
      await c.send('Page.navigate', { url: ORIGIN + '/A1/Shared/tni.js' }); await sleep(400);
      await js(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem('a1_sweep_day:tradehub', new Date().toISOString().slice(0,10));
        sessionStorage.setItem('__fakefs_docs', JSON.stringify({ 'dashboards/tradeboard_playbook': ${JSON.stringify(OLD)} })); 1`);
    }
    await c.send('Page.navigate', { url: URL });
    if (!(await until("document.querySelector('.tb-navtab')", 15000))) throw new Error('TradeHub did not render');
    await sleep(2500);
  };
  const openPlaybook = async () => {
    await js(`var t=[...document.querySelectorAll('.tb-navtab[data-navid="playbook"]')].find(b=>b.offsetParent); if(t) t.click(); 1`);
    return until(`(function(){ var r=document.getElementById('pb-root'), h=document.querySelector('#tradeboard-root .tb-pb-host'); return r && h && h.contains(r) && document.querySelectorAll('#pb-entries-list .entry-item').length > 0; })()`, 20000);
  };
  const rows = () => js(`return JSON.stringify([...document.querySelectorAll('#pb-entries-list .entry-item')].map(r=>({ id: r.dataset.entryId, t: r.querySelector('.entry-item-title').innerText, del: getComputedStyle(r.querySelector('.entry-delete')).display !== 'none' })));`).then(JSON.parse);
  const docs = () => js(`return JSON.stringify({ n: __fakeFs.docs['dashboards/tradehub_playbook'] || null, o: __fakeFs.docs['dashboards/tradeboard_playbook'] || null });`).then(JSON.parse);
  const typeInto = async (id) => {
    await js(`document.querySelector('#pb-entries-list .entry-item[data-entry-id="${id}"] .entry-item-title').click(); 1`); await sleep(600);
    if (!(await js(`return document.getElementById('pb-page-editor').getAttribute('contenteditable')==='true';`))) await js(`document.getElementById('pb-btn-edit').click(); 1`);
    await sleep(300);
    await js(`var e=document.getElementById('pb-page-editor'); e.focus(); var r=document.createRange(); r.selectNodeContents(e); r.collapse(false); var s=getSelection(); s.removeAllRanges(); s.addRange(r); 1`);
  };

  await size(1440, 900);
  await boot(true);
  console.log('\nFirst open: the old Playbook moves to Notebook, once');
  ok('the Playbook tab opens a Notebook instance inside its box', await openPlaybook());
  ok('Playbook date and time commands use TradeHub formatting', await js(`var at=new Date(2026,10,24,9).getTime(); return Notebook.displayDate('pb','day',at)==='Tue, Nov 24, 2026' && Notebook.displayDate('pb','time',at)==='9:00 AM '+window.tbWhen.zoneShort(window.tbWhen.viewerZone(),at) && Notebook.displayDate('other','day',at)==='';`));
  let D = await docs();
  ok('the pages are in dashboards/tradehub_playbook, ids kept',
    D.n && D.n['e_daily-reminder'] && D.n.e_pb_rules && D.n.e_pb_old && JSON.stringify(D.n._order) === JSON.stringify(['daily-reminder', 'pb_rules', 'pb_old']), JSON.stringify(D.n && D.n._order));
  ok('...marked as migrated from the old document', D.n && D.n._migratedFrom === 'dashboards/tradeboard_playbook');
  ok('...as pages with their HTML', D.n && D.n.e_pb_rules.template === 'page' && /Cut losers fast/.test(D.n.e_pb_rules.data.html));
  ok('a trashed page stays in the trash', D.n && D.n.e_pb_old.trashed === OLD.pages[2].trashed);
  ok('the old document is untouched (the backup)', JSON.stringify(D.o) === JSON.stringify(OLD));
  let R = await rows();
  ok('the list: Daily Reminder first, then Rules; the trashed page is not listed',
    R.length === 2 && R[0].id === 'daily-reminder' && R[0].t === 'Daily Reminder' && R[1].id === 'pb_rules', JSON.stringify(R));
  ok('the Daily Reminder has no trash button; Rules does', R[0].del === false && R[1].del === true);
  await js(`document.querySelector('#pb-entries-list .entry-item[data-entry-id="daily-reminder"] .entry-item-title').click(); 1`); await sleep(600);
  ok('its content is the old page', /discipline/.test(await js(`return (document.getElementById('pb-page-editor')||{}).innerHTML || '';`)));
  // The page fits a narrowed box and grows back when the box does (the Iris dock opening and closing
  // beside it: the shrunk fit was never undone, 2026-11-15).
  const zoomNow = () => js(`var w=[...document.querySelectorAll('#pb-root [style*="--docx-zoom"]')].find(e=>e.getClientRects().length); return w ? parseFloat(w.style.getPropertyValue('--docx-zoom')) : null;`);
  await js(`localStorage.removeItem('docx_zoom_pb'); window.dispatchEvent(new Event('resize')); 1`); await sleep(300);
  const z0 = await zoomNow();
  await js(`document.getElementById('pb-root').style.maxWidth='620px'; 1`); await sleep(400);
  const z1 = await zoomNow();
  await js(`document.getElementById('pb-root').style.maxWidth=''; 1`); await sleep(400);
  const z2 = await zoomNow();
  ok('the page fits a narrowed box, and returns to its size when the box widens again', z0 != null && z1 < z0 && z2 === z0, JSON.stringify({ z0, z1, z2 }));
  await js(`document.getElementById('pb-new-entry-btn').click(); 1`); await sleep(400);
  // Page is the one template (2026-11-17): New Entry makes a page at once, no picker.
  ok('New Entry makes a page straight away (only a page is offered)', await js(`return !document.getElementById('pb-template-modal').classList.contains('open') && document.querySelectorAll('#pb-entries-list .entry-item').length === 3;`));

  console.log('\nThe launcher gets the Daily Reminder');
  await until('true', 2500); await sleep(2000);
  ok('it was pushed on open, as Markdown', posts.length >= 1 && /## Before I trade/.test(posts[0].body.markdown) && /\*\*discipline\*\*/.test(posts[0].body.markdown) && posts[0].body.title === 'Daily Reminder',
    JSON.stringify(posts));
  await typeInto('daily-reminder');
  await js(`var ed=document.getElementById('pb-page-editor'); ed.innerHTML='<ul><li>Parent</li><li style="margin-left:40px">Child</li><li style="margin-left:80px">Grandchild</li><li>Next parent</li></ul>'; ed.dispatchEvent(new Event('input',{bubbles:true})); 1`);
  await sleep(6000);
  const nestedMd = posts.at(-1)?.body?.markdown;
  ok('Notebook list indents survive the Markdown sent to the launcher',
    nestedMd === '- Parent\n  - Child\n    - Grandchild\n- Next parent', JSON.stringify(nestedMd));
  const n0 = posts.length;
  await typeInto('daily-reminder');
  await c.send('Input.insertText', { text: ' Size small.' });
  await sleep(6000);
  ok('an edit is pushed again, after the cloud confirmed it', posts.length === n0 + 1 && /Size small\./.test(posts[n0].body.markdown), JSON.stringify(posts.slice(n0)));
  D = await docs();
  ok('...and saved in the store', /Size small\./.test(D.n['e_daily-reminder'].data.html));
  const n1 = posts.length;
  await typeInto('pb_rules');
  await c.send('Input.insertText', { text: ' Always.' });
  await sleep(5000);
  ok('editing another page pushes nothing', posts.length === n1, JSON.stringify(posts.slice(n1)));

  console.log('\nLeaving the tab and coming back');
  await js(`var t=[...document.querySelectorAll('.tb-navtab[data-navid="journal"]')].find(b=>b.offsetParent); if(t) t.click(); 1`); await sleep(1200);
  ok('away: the editor is set aside by Notebook.detach, not destroyed', await js(`var r=document.getElementById('pb-root'); return !!r && !!document.getElementById('nb-park') && document.getElementById('nb-park').contains(r);`));
  ok('back: the same editor returns with its pages', await openPlaybook() && (await rows()).length === 3);

  console.log('\nA reload');
  const writesBefore = (await docs()).n;
  await boot(false);
  ok('the Playbook opens again', await openPlaybook());
  await sleep(1500);
  D = await docs();
  ok('no second migration (the marker and pages are as they were)', D.n._migratedFrom === writesBefore._migratedFrom && JSON.stringify(D.n._order) === JSON.stringify(writesBefore._order));
  ok('the edits are there', /Size small\./.test(D.n['e_daily-reminder'].data.html) && /Always\./.test(D.n.e_pb_rules.data.html));
  ok('the old document is still untouched', JSON.stringify(D.o) === JSON.stringify(OLD));

  console.log('\nPhone width');
  await size(390, 844); await sleep(1200);
  ok('nothing scrolls sideways', await js(`return document.documentElement.scrollWidth <= window.innerWidth + 1;`), await js(`return document.documentElement.scrollWidth;`));
  ok('the Playbook is on screen', await js(`var r=document.getElementById('pb-root').getBoundingClientRect(); return r.width > 300 && r.height > 300;`));
  ok('the closed page drawer does not peek in at the edge', await js(`var e=document.elementFromPoint(5, 300); return !(e && e.closest && e.closest('#pb-sidebar'));`),
    await js(`var e=document.elementFromPoint(5, 300); return e ? e.tagName + '#' + e.id : 'none';`));
  ok('no lock button (locks are off for the Playbook)', await js(`var b=document.getElementById('pb-mobile-lock-btn'); return !b || getComputedStyle(b).display === 'none';`));
  await js(`document.querySelector('#pb-entries-list .entry-item[data-entry-id="pb_rules"] .entry-item-title').click(); 1`); await sleep(800);
  ok('the phone header names the open page', await js(`var a=document.querySelector('#pb-entries-list .entry-item.active .entry-item-title'); return !!a && a.textContent.trim() === 'Rules' && document.getElementById('pb-mobile-title').value === 'Rules';`),
    await js(`return JSON.stringify([document.getElementById('pb-mobile-title').value, (document.querySelector('#pb-entries-list .entry-item.active .entry-item-title')||{}).innerText]);`));
  ok('the bottom bar sits inside the Playbook, not on the page', await js(`var b=document.getElementById('pb-bottom-bar'), r=document.getElementById('pb-root').getBoundingClientRect(), q=b.getBoundingClientRect(); return getComputedStyle(b).display === 'none' || (q.bottom <= r.bottom + 1 && q.top >= r.top);`));
  // One drawer at a time (Tony, 2026-11-16): TradeHub's menu (the More sheet since Batch 6 M3) and the Playbook's page list.
  const drawers = `return JSON.stringify({ tb: !!document.querySelector('.tb-mobile-header.is-open'), pb: !!document.querySelector('#pb-sidebar.pb-open') });`;
  await js(`window._pbSetDrawer(true); 1`); await sleep(400);
  const openPage0 = await js(`var a=document.querySelector('#pb-entries-list .entry-item.active'); return a ? a.dataset.entryId : '';`);
  await js(`document.querySelector('[data-bnav="more"]').click(); 1`); await sleep(500);
  // Since 2026-11-18 a phone's page list is a SCREEN (Notebook's nb-shell), not a drawer: Notebook.closeDrawer
  // leaves it alone (closing it opened a page behind TradeHub's menu). TradeHub's menu opens on top of it instead.
  if (await js(`return document.getElementById('pb-root').classList.contains('nb-shell');`)) {
    ok('opening TradeHub\'s menu puts it on top of the Playbook\'s page list (a phone screen, not closed)', JSON.parse(await js(drawers)).tb &&
      await js(`var d=document.querySelector('.tb-mobile-header.is-open .tb-more').getBoundingClientRect(); var e=document.elementFromPoint(d.left+d.width/2, d.top+d.height/2); return !!(e && e.closest('.tb-more'));`), await js(drawers));
    ok('...and no page was opened behind it', (await js(`var a=document.querySelector('#pb-entries-list .entry-item.active'); return a ? a.dataset.entryId : '';`)) === openPage0);
  } else {
    ok('opening TradeHub\'s menu closes the Playbook\'s page list', await js(drawers) === '{"tb":true,"pb":false}', await js(drawers));
  }
  await js(`window._pbSetDrawer(true); 1`); await sleep(500);
  ok('...and opening the page list closes TradeHub\'s menu', await js(drawers) === '{"tb":false,"pb":true}', await js(drawers));
  await js(`window._pbSetDrawer(false); 1`); await sleep(400);
  const s1 = await c.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(shotPath('tradehub-playbook-phone'), Buffer.from(s1.result.data, 'base64'));
  await size(1440, 900); await sleep(800);
  const s2 = await c.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(shotPath('tradehub-playbook'), Buffer.from(s2.result.data, 'base64'));
  console.log('  shots ' + shotPath('tradehub-playbook') + ', ' + shotPath('tradehub-playbook-phone'));
  console.log('\nPlaybook Content');
  for (const w of [1280, 820, 390]) {
    await size(w, w === 390 ? 844 : 900);
    await js(`document.querySelector('.tb-pb-subtabs [data-seg="content"]').click(); 1`);
    await until(`(function(){var f=document.querySelector('.tb-pb-content iframe'); return f&&f.contentDocument&&f.contentDocument.getElementById('mind-media')&&f.contentDocument.querySelector('[data-iglink]');})()`, 20000);
    ok('Content uses its own Everwell media board at ' + w + ' px', await js(`var f=document.querySelector('.tb-pb-content iframe'),d=f&&f.contentDocument; return !!(d&&d.documentElement.classList.contains('ew-content-embed')&&d.querySelector('[data-iglink]')&&!d.querySelector('#mind-quote').getBoundingClientRect().height&&!d.querySelector('#ew-pane-mindset .ew-hero').getBoundingClientRect().height);`));
    if (w === 1280) {
      await js(`var f=document.querySelector('.tb-pb-content iframe'),v=f.contentWindow; v.EWSettings.set('tradehubContent',[{id:'trade-only',title:'TradeHub only',url:'https://www.instagram.com/tony/saved/trades/179987654321/'}]); v.dispatchEvent(new v.CustomEvent('ew-settings-remote',{detail:{mindsetMedia:[{id:'mind-only',title:'Mindset only',url:'https://www.instagram.com/tony/saved/mind/179123456789/'}]}})); 1`);
      ok('a different Playbook collection stays separate from Mindset', await js(`var t=document.querySelector('.tb-pb-content iframe').contentDocument.getElementById('mind-media').innerText; return t.includes('TradeHub only')&&!t.includes('Mindset only');`));
      await sleep(900);
      ok('Playbook collections save in their own document', await js(`var f=document.querySelector('.tb-pb-content iframe'),d=f.contentWindow.__fakeFs&&f.contentWindow.__fakeFs.docs['dashboards/tradehub_content']; return !!(d&&d.items&&d.items[0]&&d.items[0].title==='TradeHub only');`));
    }
    ok('Content fits the Playbook pane at ' + w + ' px', await js(`var f=document.querySelector('.tb-pb-content iframe'),r=f.getBoundingClientRect(); return r.width>200&&r.right<=innerWidth+1&&document.documentElement.scrollWidth<=innerWidth+1;`));
    if (w === 1280 || w === 390) {
      const capture = await c.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(shotPath('tradehub-content-' + w), Buffer.from(capture.result.data, 'base64'));
    }
    if (w === 1280) await js(`document.querySelector('.tb-pb-content iframe').contentWindow.EWMedia.claim(function(){},{title:'Test post',tab:'mindset'}); 1`);
    await js(`document.querySelector('.tb-pb-subtabs [data-seg="notebook"]').click(); 1`);
    ok('Notebook returns with its pages at ' + w + ' px', await js(`return !!document.querySelector('.tb-pb-host #pb-root') && !document.querySelector('.tb-pb-host').hidden;`));
    if (w === 1280) {
      ok('a playing Content post has accessible controls beside Notebook', await js(`return !!document.querySelector('.tb-pb-playing') && document.querySelector('.tb-pb-playing').innerText.includes('Test post');`));
      await js(`document.querySelector('.tb-pb-playing button:last-child').click(); 1`);
      ok('Stop in Notebook ends Content playback', await js(`return !document.querySelector('.tb-pb-playing') && !document.querySelector('.tb-pb-content iframe').contentWindow.EWMedia.now();`));
    }
  }
  // See-through (2026-12-29): the surface option, its layers, and the ways it changes.
  await size(1280, 900); await sleep(600);
  const fills = () => js(`return JSON.stringify(['#pb-root','#pb-main','#pb-sidebar','#pb-toolbar','#pb-content-area','#pb-root .docx-wrap','#pb-root .docx-sheet'].map(function(s){ var m=getComputedStyle(document.querySelector(s)).backgroundColor.match(/[\\d.]+/g).map(Number); return m.length>3?m[3]:1; }))`).then(JSON.parse);
  const see = await fills();
  ok('the Playbook is see-through, layer by layer', see.every((a) => a < 0.8) && see[0] > 0.5 && see[6] > 0.4 && see[1] === 0 && see[5] === 0, see);
  await js(`window.__sf = window.Notebook.mounts.pb.surface; return 1;`);
  ok('Notebook.surface refuses a wrong key, layer or color', await js(`return !Notebook.surface('nope','clear') && !Notebook.surface('pb',{roof:'red'}) && !Notebook.surface('pb',{page:'nonsense'}) && !Notebook.surface('pb','glass');`));
  await js(`return Notebook.surface('pb','solid');`);
  const solid = await fills();
  // The list keeps the lumen skin's own tint, and the content box has no fill of its own.
  ok("'solid' is Notebook's own look again", solid.every((a, i) => i === 2 || i === 4 || a === 1), solid);
  await js(`return Notebook.surface('pb',{page:'rgba(10,20,30,.25)'});`);
  ok('a host sets one layer and the rest keep the clear tints', (await fills())[6] === 0.25 && (await fills())[0] < 1);
  await js(`return Notebook.surface('pb',window.__sf);`);
  ok('no page errors', errs.length === 0, errs.join(' | '));

  c.ws.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
