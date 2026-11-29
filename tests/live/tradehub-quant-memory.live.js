// TradeHub Quant: Control ▸ Memory in the real page (A1-Priv tradehub.html + TradeHub/ui/memory.js), quant-api played
// here (quant-mock.js). ONE card since 2026-11-29 (was Archive, Memory, History and Search).
//
//   1. a Playbook page read through Notebook's API equals what the editor shows
//   2. one card: search, Remembers, Conversations, the archive line; no layout controls
//   3. the archive line: kept nightly, the newest backup, files, Download; the Playbook snapshot on a day a page changed
//   4. Remembers: Neo's suggestion kept (as Tony), a line added with Enter (kind guessed), edited in place, kind
//      changed with a tap, pinned, forgotten with Undo, then for good; set-aside cards fold away with Restore
//   5. Conversations: grouped by day, quick filters, pin, delete (in-row confirm), Continue
//   6. Search: a card, a conversation and a Playbook page found; a card hit jumps to its row; no task over 50 ms
//   7. 1280, 820 and 390 px: no sideways scroll; side by side when wide, a switch when narrow; no uncaught error
//
// Run: node tests/live/tradehub-quant-memory.live.js   (SHOTS_DIR=… for screenshots)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, CLOCK } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};
const DAY = 86400000, MIN = 60000;
// The Playbook as its old document: Notebook moves it into the instance on the first open.
const PLAYBOOK = { savedAt: CLOCK - MIN, pages: [
  { id: 'daily-reminder', title: 'Daily Reminder', body: '<h2>Before I trade</h2><p>Keep <strong>discipline</strong> above all.</p>', createdAt: CLOCK - 9e6, updatedAt: CLOCK - 30 * MIN },
  { id: 'pb_rules', title: 'Rules', body: '<ul><li>Cut losers fast</li><li>Never average down on a gap</li></ul>', createdAt: CLOCK - 7e6, updatedAt: CLOCK - 20 * MIN },
] };

(async () => {
  const api = quantApi();
  api.state.cards = [
    { id: 'mpinned001', kind: 'preference', text: 'Swing entries only after 10 AM', source: 'tony', created: CLOCK - 5 * DAY, lastUsed: CLOCK - DAY, pinned: true, state: 'active' },
    { id: 'mpropose01', kind: 'lesson', text: 'Volume must confirm a breakout before GO', source: 'neo', created: CLOCK - DAY, lastUsed: null, pinned: false, state: 'proposed' },
    { id: 'maside0001', kind: 'pattern', text: 'Fade every gap above 3%', source: 'tony', created: CLOCK - 90 * DAY, lastUsed: CLOCK - 60 * DAY, pinned: false, state: 'archived' },
  ];
  api.state.convs = [
    { id: 'ctoday0001', title: 'Is NVDA a buy here?', created: CLOCK - 2 * 3600000, pinned: false, turns: [
      { id: 'tq1', at: CLOCK - 2 * 3600000, role: 'q', text: 'Is NVDA a buy here?', tickers: ['NVDA'] },
      { id: 'ta1', at: CLOCK - 2 * 3600000 + 5000, role: 'a', text: 'WATCH: the base breakout needs volume to confirm.', verdict: 'WATCH', tickers: ['NVDA'] }] },
    { id: 'cyday00001', title: 'Market open plan', created: CLOCK - DAY - 3600000, pinned: false, turns: [
      { id: 'tq2', at: CLOCK - DAY - 3600000, role: 'q', text: 'What is SPY doing into the open?', tickers: ['SPY'] },
      { id: 'ta2', at: CLOCK - DAY - 3500000, role: 'a', text: 'GO on the opening range breakout.', verdict: 'GO', tickers: ['SPY'] }] },
  ];
  api.state.archive = { configured: true, files: [{ path: 'backup/d1-2026-11-12.json.gz', id: 'fbackup0001xx', size: 52_000, at: CLOCK - 6 * 3600000 }] };
  const c = await connect({ mock: api.mock });
  const errs = [];
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP + `;window.__long=[];try{new PerformanceObserver(function(l){l.getEntries().forEach(function(e){window.__long.push([Math.round(e.startTime), Math.round(e.duration)]);});}).observe({type:'longtask',buffered:false});}catch(e){}
    window.__opened=[]; window.open=function(u){ window.__opened.push(String(u)); return null; };` });
  c.ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  });
  const { js, until, size, boot, tab, shot } = driver(c);
  const asked = (p, method) => api.asked.filter((x) => x.p === p && (!method || x.method === method)).length;
  const text = (sel) => js(`var e=document.querySelector(${JSON.stringify(sel)}); return e ? e.innerText : '';`);

  console.log('\nThe Playbook through Notebook\'s API');
  await size(1280, 900);
  await boot({ quant: true, docs: { 'dashboards/tradeboard_playbook': PLAYBOOK } });
  await tab('playbook');
  ok('the Playbook opens (Notebook instance pb)', await until(`document.querySelectorAll('#pb-entries-list .entry-item').length > 0`, 20000));
  await js(`document.querySelector('#pb-entries-list .entry-item[data-entry-id="pb_rules"] .entry-item-title').click(); 1`);
  await sleep(800);
  const both = await js(`return Notebook.page('pb','pb_rules').then(function(p){ var e=document.getElementById('pb-page-editor'); return JSON.stringify({ api: p && p.text, editor: e ? e.innerText : null, title: p && p.title }); });`).then(JSON.parse);
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  ok('a page read through Notebook.page equals what the editor shows', both.api && norm(both.api) === norm(both.editor) && /Never average down on a gap/.test(both.api) && both.title === 'Rules', JSON.stringify(both));

  console.log('\nOne card');
  await tab('neo');   // Memory is a card of the Neo Quant tab since 2026-11-29 (was Control ▸ Neo Quant)
  const MC = '.lay-card[data-card="memory"]';
  ok('the Neo Quant tab mounts the Memory card', await until(`document.querySelector('.lay-card[data-card="memory"] [data-memory]') && document.querySelector('[data-me-archive-state]')`, 20000));
  ok('ONE card holding search, Remembers, Conversations and the archive', await js(`var r=document.querySelector('.lay-card[data-card="memory"]'); return document.querySelectorAll('.lay-card[data-card="memory"]').length === 1 && !!r.querySelector('[data-me-q]') && !!r.querySelector('[data-me-col="mem"]') && !!r.querySelector('[data-me-col="conv"]') && !!r.querySelector('section.me-arc[data-me-archive]');`));
  ok('...and Control has no Neo Quant or Neo Cortex section any more', await js(`return !document.querySelector('[data-ctl-sub="neo"]') && !document.querySelector('[data-ctl-sub="cortex"]') && !document.querySelector('[data-quant-memory]') && !document.querySelector('[data-quant-voice]');`));
  await shot('memory-1280');

  console.log('\nThe archive line');
  const dv = await text('[data-me-archive]');
  ok('kept nightly, the newest backup, the file count; no Google anywhere', /kept nightly/i.test(dv) && /last backup/i.test(dv) && /51 KB/.test(dv) && /files/i.test(dv) && !/Drive|Google|Connect/i.test(dv) && /d1-2026-11-12\.json\.gz/.test(await js(`return document.querySelector('[data-me-backup]').title;`)), dv);
  ok('the Playbook snapshot goes to the archive on a day a page changed (once)', await until(`true`, 1500) && (api.posted.archive || []).some((x) => /^playbook\/\d{4}-\d{2}-\d{2}\.json$/.test(x.path) && /Never average down/.test(x.body)) && (api.posted.archive || []).length === 1, JSON.stringify((api.posted.archive || []).map((x) => x.path)));
  await js(`window.__dl=[]; var oc=HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click=function(){ if(this.download){ window.__dl.push(this.download); return; } return oc.call(this); }; document.querySelector('[data-me-download]').click(); 1`);
  ok('Download fetches the newest backup as a file', await until(`window.__dl.length === 1`, 5000) && (await js(`return window.__dl[0];`)) === 'd1-2026-11-12.json.gz' && api.posted.downloads === 1);
  ok('every button in the card is outlined', await js(`return [...document.querySelectorAll('.lay-card[data-card="memory"] .lay-body button')].filter(function(b){return b.offsetParent && !b.classList.contains('me-row-main');}).every(function(b){var c=getComputedStyle(b);return parseFloat(c.borderTopWidth)>0 && c.borderTopStyle!=='none';});`));
  ok('no /drive route is ever asked', !api.asked.some((x) => /^\/drive/.test(x.p)));

  console.log('\nRemembers');
  ok('Neo\'s suggestion waits on top, with Keep', !!(await js(`return document.querySelector('[data-me-proposed] [data-me-card="mpropose01"] [data-me-accept]');`)));
  await js(`document.querySelector('[data-me-accept="mpropose01"]').click(); 1`);
  ok('Keep makes it active, as Tony', await until(`document.querySelector('[data-me-active] [data-me-card="mpropose01"]')`, 5000) && (api.posted.patches || []).some((b) => b.state === 'active' && b.by === 'tony'));
  ok('no kind picker, no Remember / Edit / Archive buttons', await js(`return !document.querySelector('select[data-me-kind]') && !document.querySelector('[data-me-addbtn]') && !document.querySelector('button[data-me-archive]');`));
  await js(`var i=document.querySelector('[data-me-text]'); i.value='Lesson: earnings week, half size'; i.closest('form').requestSubmit(); 1`);
  ok('a line and Enter: active at once, its kind guessed (lesson)', await until(`[...document.querySelectorAll('[data-me-active] [data-me-card]')].some(function(e){return /earnings week, half size/.test(e.innerText);})`, 5000) && api.posted.cards.some((x) => x.source === 'tony' && x.kind === 'lesson'));
  const newId = api.state.cards.find((x) => /earnings week/.test(x.text)).id;
  await js(`var w=document.querySelector('[data-me-edit="${newId}"]'); w.click(); w.textContent='Lesson: earnings week, quarter size'; w.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); 1`);
  const t0e = Date.now(); ok('tap the words, type, Enter: edited in place', await until(`/quarter size/.test(document.querySelector('[data-me-card="${newId}"]').innerText)`, 15000) && (api.posted.patches || []).some((b) => /quarter size/.test(b.text || '')), JSON.stringify({ row: await js(`var r=document.querySelector('[data-me-card="${newId}"]'); return r ? r.innerText : 'none';`), patches: api.posted.patches, ms: Date.now() - t0e, ae: await js(`return document.activeElement && document.activeElement.outerHTML.slice(0,120);`) }));
  await js(`document.querySelector('[data-me-kind="${newId}"]').click(); 1`);
  ok('tap the kind: it changes (lesson to fact)', await until(`/Fact/.test(document.querySelector('[data-me-kind="${newId}"]').innerText)`, 5000) && (api.posted.patches || []).some((b) => b.kind === 'fact'));
  await js(`document.querySelector('[data-me-pin="${newId}"]').click(); 1`);
  ok('pin', await until(`document.querySelector('[data-me-card="${newId}"]').classList.contains('is-pinned')`, 5000));
  await js(`document.querySelector('[data-me-delete="mpropose01"]').click(); 1`);
  ok('× asks first, in the row (Cancel keeps it)', await until(`document.querySelector('[data-me-card="mpropose01"] [data-me-yes]')`, 3000) && asked('/memory/mpropose01', 'DELETE') === 0);
  await js(`document.querySelector('[data-me-card="mpropose01"] [data-me-no]').click(); 1`);
  ok('...Cancel puts the row back', await until(`document.querySelector('[data-me-delete="mpropose01"]')`, 3000));
  await js(`document.querySelector('[data-me-delete="mpropose01"]').click(); document.querySelector('[data-me-card="mpropose01"] [data-me-yes]').click(); 1`);
  ok('Delete: gone at once, with Undo (nothing sent yet)', await until(`!document.querySelector('[data-me-active] [data-me-card="mpropose01"]') && document.querySelector('[data-me-undo="mpropose01"]')`, 3000) && asked('/memory/mpropose01', 'DELETE') === 0);
  await js(`document.querySelector('[data-me-undo="mpropose01"] [data-me-undo-btn]').click(); 1`);
  ok('Undo brings it back', await until(`document.querySelector('[data-me-active] [data-me-card="mpropose01"]')`, 3000));
  await js(`document.querySelector('[data-me-delete="mpropose01"]').click(); document.querySelector('[data-me-card="mpropose01"] [data-me-yes]').click(); 1`);
  ok('...forgotten for good once the Undo time passes', await until(`!document.querySelector('[data-me-undo="mpropose01"]')`, 9000) && asked('/memory/mpropose01', 'DELETE') === 1);
  await js(`document.querySelector('[data-me-showarch]').click(); 1`);
  ok('set-aside cards fold away, with Restore', await until(`document.querySelector('[data-me-archived] [data-me-card="maside0001"] [data-me-restore]')`, 3000));

  console.log('\nConversations');
  ok('grouped by day: Today, Yesterday', /TODAY[\s\S]*Is NVDA a buy here\?[\s\S]*YESTERDAY[\s\S]*Market open plan/i.test(await text('[data-me-hlist]')), await text('[data-me-hlist]'));
  ok('tickers and the verdict on the row', /NVDA/.test(await text('[data-me-conv="ctoday0001"]')) && /WATCH/.test(await text('[data-me-conv="ctoday0001"]')));
  await js(`document.querySelector('[data-me-cf="today"]').click(); 1`);
  ok('quick filter: Today', await until(`document.querySelectorAll('[data-me-conv]').length === 1 && document.querySelector('[data-me-conv="ctoday0001"]')`, 3000));
  await js(`document.querySelector('[data-me-cf="all"]').click(); 1`);
  await js(`document.querySelector('[data-me-hpin="cyday00001"]').click(); 1`);
  ok('pin a conversation', await until(`document.querySelector('[data-me-hpin="cyday00001"]') && document.querySelector('[data-me-hpin="cyday00001"]').getAttribute('aria-pressed') === 'true'`, 5000));
  await js(`document.querySelector('[data-me-cf="pinned"]').click(); 1`);
  ok('quick filter: Pinned', await until(`document.querySelectorAll('[data-me-conv]').length === 1 && document.querySelector('[data-me-conv="cyday00001"]')`, 3000));
  await js(`document.querySelector('[data-me-cf="all"]').click(); 1`);
  ok('the row itself continues it in Neo Quant', await js(`var b=document.querySelector('button[data-me-hcont="ctoday0001"]'); return !!b && !b.disabled;`));
  await js(`document.querySelector('[data-me-hdel="ctoday0001"]').click(); 1`);
  ok('× asks in the row', await until(`document.querySelector('[data-me-conv="ctoday0001"] [data-me-yes]')`, 3000));
  await js(`document.querySelector('[data-me-conv="ctoday0001"] [data-me-yes]').click(); 1`);
  ok('delete one (in-row confirm, then Undo)', await until(`!document.querySelector('[data-me-conv="ctoday0001"]')`, 5000) && !!(await js(`return document.querySelector('[data-nq-undo-del="ctoday0001"]');`)));

  console.log('\nSearch');
  const search = async (q) => {
    await js(`window.__long=[]; var i=document.querySelector('[data-me-q]'); i.value=${JSON.stringify(q)}; i.dispatchEvent(new Event('input')); 1`);
    await until(`document.querySelector('[data-me-results] [data-me-hit], [data-me-nohit]')`, 8000); await sleep(250);
    return js(`return JSON.stringify([...document.querySelectorAll('[data-me-hit]')].map(function(e){return [e.dataset.kind, e.innerText];}));`).then(JSON.parse);
  };
  let hits = await search('discipline');
  ok('a Playbook page is found (read through Notebook\'s API)', hits.some(([k, t]) => k === 'playbook' && /discipline/i.test(t)), JSON.stringify(hits));
  ok('...the lists give way to the results', await js(`return document.querySelector('.me-cols').hidden && !document.querySelector('[data-me-results]').hidden;`));
  hits = await search('swing entries');
  ok('an active memory card is found (a set-aside one is not)', hits.some(([k, t]) => k === 'card' && /Swing entries only after 10 AM/.test(t)) && !(await search('fade every gap')).some(([k]) => k === 'card'), JSON.stringify(hits));
  hits = await search('SPY');
  ok('a conversation turn is found by its ticker', hits.some(([k, t]) => k === 'turn' && /Market open plan/.test(t)), JSON.stringify(hits));
  hits = await search('zebra quantum');
  ok('nothing found says so', hits.length === 0 && !!(await js(`return document.querySelector('[data-me-nohit]');`)));
  const long = await js(`return JSON.stringify(window.__long||[]);`).then(JSON.parse);
  ok('no main-thread task over 50 ms while searching', long.every((x) => x[1] <= 50), JSON.stringify(long));
  await search('swing entries');
  await js(`document.querySelector('[data-me-hit="card:mpinned001"] .me-open').click(); 1`);
  ok('a memory hit clears the search and finds its row', await until(`!document.querySelector('.me-cols').hidden && document.querySelector('[data-me-q]').value === '' && document.querySelector('[data-me-card="mpinned001"].is-found')`, 3000));

  console.log('\nLayouts');
  for (const [w, hgt] of [[1280, 900], [820, 1100], [390, 844]]) {
    await size(w, hgt); await sleep(500);
    const lay = await js(`var m=document.querySelector('[data-me-col="mem"]').getBoundingClientRect(), c=document.querySelector('[data-me-col="conv"]'), cr=c.getBoundingClientRect(), seg=document.querySelector('.me-seg'); return JSON.stringify({ side: cr.width > 0 && Math.abs(cr.top - m.top) < 4 && cr.left > m.left, seg: getComputedStyle(seg).display !== 'none', conv: getComputedStyle(c).display !== 'none' });`).then(JSON.parse);
    ok(`${w} px: no sideways scroll, one card`, (await js(`return document.scrollingElement.scrollWidth <= window.innerWidth + 1;`)) && (await js(`return document.querySelectorAll('.lay-card[data-card="memory"]').length;`)) === 1);
    if (w === 1280) ok('wide: Remembers and Conversations side by side, no switch', lay.side && !lay.seg, JSON.stringify(lay));
    if (w === 390) {
      ok('narrow: one list at a time behind the switch', lay.seg && !lay.conv, JSON.stringify(lay));
      await js(`document.querySelector('[data-me-view="conv"]').click(); 1`);
      ok('...the switch shows Conversations', await until(`getComputedStyle(document.querySelector('[data-me-col="conv"]')).display !== 'none' && getComputedStyle(document.querySelector('[data-me-col="mem"]')).display === 'none'`, 2000));
      await js(`document.querySelector('[data-me-view="mem"]').click(); 1`);
    }
    await js(`document.querySelector('.lay-card[data-card="memory"]').scrollIntoView({ block: 'start' }); 1`); await sleep(200);
    await shot('memory-' + w);
  }
  ok('no uncaught errors', errs.length === 0, errs.join(' | '));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
