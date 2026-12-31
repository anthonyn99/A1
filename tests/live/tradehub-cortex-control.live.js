// Helios N6 (A1-Priv docs/TradeHub/quant/n4-06.md): Control ▸ Helios in the real page, quant-api, quant-bot
// and ORCA played here. Groups, saving a limit, the ceiling, the strategist models, Research now, the kill switch's
// confirmation, Paper behind its confirmation (no shadow stage since 2026-12-03), History with Undo, at 1280, 820 and 390.
//
// Run: node tests/live/tradehub-cortex-control.live.js   (own CDP_PORT)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, KEY } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 500) : '')); }
};
const BOT = 'https://quant-bot.anthony-account-3.workers.dev';
const LIMITS = { book: 5000, maxDeployed: 3000, riskMinPct: 0.25, riskMaxPct: 1.25, maxPosition: 1500, maxPositions: 6, dailyLossPct: 3, drawdownPct: 10, shortsAllowed: true, maxShortExposure: 1500, stopRequired: true, styleShare: { day: 0.5, swing: 0.35, invest: 0.15 } };
const LIFE = { maxLive: 10, bumpAfter: 3, trialMaxSessions: 10, keep: { minTrades: 15, minSessions: 5, minWinRate: 50, minPF: 1.1 }, kill: { wilsonUpper: 40, minTrades: 10, sleeveDD: 8, driftBand: 25, driftMinSignals: 10 } };

function fakeBot() {
  const s = { versions: [], posted: [], kills: 0, research: 0 };
  const current = () => s.versions.length ? s.versions[s.versions.length - 1] : { version: 0, at: null, author: null, reason: null, settings: { mode: 'off', paused: false, limits: LIMITS, strategist: { premarket: 'claude_code/opus', postclose: 'claude_code/sonnet', instructions: '' }, lifecycle: LIFE } };
  const merge = (a, b) => { const o = { ...a }; for (const [k, v] of Object.entries(b)) o[k] = v && typeof v === 'object' && !Array.isArray(v) && a[k] && typeof a[k] === 'object' ? merge(a[k], v) : v; return o; };
  s.handle = (req) => {
    const u = new URL(req.url), p = u.pathname, m = req.method, auth = req.headers.Authorization || req.headers.authorization || '';
    if (m === 'OPTIONS') return { status: 204, text: '' };
    if (auth !== 'Bearer ' + KEY) return { status: 401, json: { error: 'unauthorized' } };
    const body = req.postData ? JSON.parse(req.postData) : null;
    if (body) s.posted.push({ p, m, body });
    if (p === '/settings' && m === 'GET') { const c = current(); return { json: { ok: true, ...c, ...(u.searchParams.get('history') === '1' ? { history: [...s.versions].reverse().slice(0, 20) } : {}) } }; }
    if (p === '/settings' && m === 'PUT') {
      const c = current();
      if (body.version !== c.version) return { status: 409, json: { ok: false, error: 'the settings changed, reload and retry' } };
      const next = merge(c.settings, body.settings);
      if (next.limits.maxDeployed > next.limits.book || next.limits.maxPosition > next.limits.maxDeployed) return { status: 400, json: { ok: false, error: 'invalid risk limits: no leverage past the book' } };
      if (next.mode === 'paper' && c.settings.mode !== 'paper' && body.confirmPaper !== true) return { status: 409, json: { ok: false, error: 'paper needs Tony’s confirmation' } };
      s.versions.push({ version: c.version + 1, at: Date.parse('2026-11-27T15:00:00Z') + s.versions.length * 60000, author: body.author, reason: body.reason, settings: next });
      return { json: { ok: true, version: c.version + 1, settings: next } };
    }
    if (p === '/state') return { json: { ok: true, mode: current().settings.mode, paused: current().settings.paused, halted: s.kills ? 'Tony pressed the kill switch' : null, killPending: !!s.pending, lastCheck: Date.parse('2026-11-27T14:45:00Z') } };
    if (p === '/lab/runs') return { json: { ok: true, runs: [{ id: 'run-1', session: 'premarket', day: '2026-11-27', started: Date.parse('2026-11-27T12:50:00Z'), outcome: 'ok', count: 2 }] } };
    if (p === '/research/request') { s.research++; return { json: { ok: true, id: 1 } }; }
    if (p === '/refresh' && m === 'POST') return { json: { ok: true, state: body.source === 'news' ? 'queued' : 'refused', why: 'today\'s 2 refreshes are used' } };
    if (p === '/refresh') return { json: FRESH() };
    if (p === '/bot/kill') { if (body.confirm !== true) return { status: 400, json: { ok: false } }; s.kills++;
      // Audit 2026-12-22 (finding 4): paper flat, Live left with AMD and its orders unread: a 502 that still halted.
      s.pending = true;
      return { status: 502, json: { ok: true, halted: true, canceled: 0, closing: [], positions: [], orders: [], problems: [], checkedAt: Date.parse('2026-11-27T15:10:00Z'),
        live: { ok: false, halted: true, positions: [{ symbol: 'AMD', qty: '3', side: 'long' }], orders: null, problems: ['Read remaining orders: 500'] } } }; }
    if (p === '/bot/recheck') { if (body.confirm !== true) return { status: 400, json: { ok: false } }; s.rechecks = (s.rechecks || 0) + 1; s.pending = false; return { json: { ok: true, halted: true, pending: false, positions: [], orders: [], problems: [] } }; }
    return { status: 404, json: { ok: false, error: 'no route ' + p } };
  };
  return s;
}

// Batch 16 HR4: the refresh broker's day (workers3/quant-bot/lib/fresh.js getRefresh).
const FRESH = () => { const now = Date.now(), x = (id, name, cap, used, o = {}) => ({ id, name, what: name, cap, used, at: now - 3600000, old: false, open: null, last: null, ...o });
  return { ok: true, on: true, day: '2026-11-27', sources: [x('market', 'Market', 4, 1, { last: { who: 'Day Scout', why: 'x', state: 'done', asked: now - 1800000, note: null } }), x('scanner', 'Scanner', 6, 0), x('news', 'News', 2, 0, { old: true }),
    x('calendar', 'Catalysts', 2, 2), x('daily', 'Daily Report', 1, 0, { last: { who: 'Helios', why: 'x', state: 'failed', asked: now - 7200000, note: 'ChatGPT needs Tony' } }), x('movers', "Today's Movers", 1, 0, { at: null, old: null }), x('weekly', 'Next Week', 1, 0)] }; };

(async () => {
  const api = quantApi(), bot = fakeBot();
  api.state.orca.models = [...api.state.orca.models,
    { id: 'claude_code/opus', backend_type: 'cli', resolved_label: 'Opus 5.5', needs_credits: false, routable: true },
    { id: 'claude_code/sonnet', backend_type: 'cli', resolved_label: 'Sonnet 5.5', needs_credits: false, routable: true },
    { id: 'claude_code/haiku', backend_type: 'cli', resolved_label: 'Haiku 5.5', needs_credits: false, routable: true },
    { id: 'claude_code/fable', backend_type: 'cli', resolved_label: 'Fable 5.2', needs_credits: true, routable: true }];
  // The Claude Free account's own claude.ai menu, as ORCA read it on the PC (2026-12-05).
  api.state.orca.free = { fetched_at: Date.now() / 1000, models: [{ label: 'Fable 5.2', family: 'fable', available: false },
    { label: 'Opus 5.5', family: 'opus', available: false }, { label: 'Sonnet 5.5', family: 'sonnet', available: true }, { label: 'Haiku 5.5', family: 'haiku', available: true }] };
  const base = api.mock.handle.bind(api.mock);
  const mock = Object.assign(Object.create(Object.getPrototypeOf(api.mock)), api.mock, { patterns: [...api.mock.patterns, BOT + '/*'], handle: (req) => (req.url.startsWith(BOT) ? bot.handle(req) : base(req)) });
  const c = await connect({ mock });
  const errs = [];
  // The shared test profile's disk cache has been seen corrupt (ERR_CACHE_READ_FAILURE on cdnjs): start clean.
  await c.send('Network.enable'); await c.send('Network.clearBrowserCache');
  await c.send('Page.enable'); await c.send('Runtime.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot, tab, shot } = driver(c);
  const q = (sel) => `document.querySelector('[data-ncx-settings-pop] ${sel}')`;
  const tabTo = async (id) => { await js(`${q(`[data-ncx-tab="${id}"]`)}.click(); 1`); await sleep(120); };   // 2026-12-22: the popup's tabs
  const setField = (key, v) => js(`var i=${q(`[data-ncx-field="${key}"]`)}; i.value='${v}'; i.dispatchEvent(new Event('change',{bubbles:true})); 1`);

  try {
    console.log('\n1. Helios ▸ Settings (a popup on its tab since 2026-11-29, was Control ▸ Helios) and its groups (1280)');
    await size(1280 + 224, 900);
    await boot({ quant: true });
    await tab('prompt');
    ok('Control has no Helios section any more', await until(`!!document.querySelector('[data-ctl-sub="alerts"]') && !document.querySelector('[data-ctl-sub="cortex"]')`, 10000));
    await tab('cortex');
    ok('the Helios tab has a Settings button', await until(`!!document.querySelector('[data-ncx-settings-btn]')`, 10000));
    await js(`try { localStorage.removeItem('th.cortex-settings-tab'); } catch (e) {} document.querySelector('[data-ncx-settings-btn]').click(); 1`);
    ok('...it opens a popup with its header and ×', await until(`document.querySelector('[data-ncx-settings-pop]') && /Helios settings/.test(document.querySelector('[data-ncx-settings-pop] .stp-head').innerText) && document.querySelector('[data-ncx-settings-pop] [data-stp-close]')`, 8000));
    const ORDER = 'status,watchlist,display,alerts,money,styles,shorts,strategist,fresh,lifecycle,claude,history';
    ok('...it draws its groups, one tab each (Tony 2026-12-22): Overview, Money, Traders, Research, Lifecycle, Claude usage, History; no folds', await until(`[...document.querySelectorAll('[data-ncx-settings-pop] [data-ncx-group]')].map(function(g){return g.dataset.ncxGroup;}).join(',') === '${ORDER}'`, 10000)
      && await js(`var p=document.querySelector('[data-ncx-settings-pop]'); return !p.querySelector('details') && [...p.querySelectorAll('.stp-head [role=tab]')].map(function(b){return b.dataset.ncxTab;}).join() === 'overview,money,traders,research,lifecycle,claude,history' && p.querySelectorAll('[data-ncx-trader]').length === 4;`),
      await js(`return [...document.querySelectorAll('[data-ncx-settings-pop] [data-ncx-group]')].map(function(g){return g.dataset.ncxGroup;}).join(',') + ' | ' + (document.querySelector('[data-ncx-settings-pop]')||{}).innerText;`));
    ok('...it opens on Overview: one panel shown, its tab pressed, the tabs in the head beside the title', await js(`var p=document.querySelector('[data-ncx-settings-pop]'), shown=[...p.querySelectorAll('[data-ncx-panel]')].filter(function(x){return !x.hidden;}), on=p.querySelector('[role=tab][aria-selected=true]'), t=p.querySelector('.stp-tt').getBoundingClientRect(), b=p.querySelector('.ncx-tabs').getBoundingClientRect();
      return shown.length === 1 && shown[0].dataset.ncxPanel === 'overview' && on.dataset.ncxTab === 'overview' && on.classList.contains('is-on') && Math.abs((t.top+t.bottom)/2 - (b.top+b.bottom)/2) < 6 && b.left > t.right;`));
    ok('...wide, no empty space (Tony 2026-12-31): Status one line, eight tiles in two even rows, Alerts beside Helios Display', await js(`var a=${q('[data-ncx-group="status"]')}.getBoundingClientRect(), g=${q('[data-ncx-glance-card]')}.getBoundingClientRect(), box=document.querySelector('[data-ncx-settings-pop]').getBoundingClientRect(); var t=[...document.querySelectorAll('[data-ncx-glance]')].map(function(e){return Math.round(e.getBoundingClientRect().top);}), x=${q('[data-ncx-group="alerts"]')}.getBoundingClientRect(), y=${q('[data-ncx-group="display"]')}.getBoundingClientRect(); return a.height < 125 && Math.abs(a.width-g.width) < 2 && t.length === 8 && new Set(t).size === 2 && Math.abs(x.top-y.top) < 2 && x.left > y.right && x.height < 70 && box.width > 1100;`));
    await shot('cortex-control-overview-1280');
    await js(`${q('[data-ncx-glance="risk"]')}.click(); 1`); await sleep(120);
    ok('a glance tile opens the tab where it is set (Risk per trade: Money)', await js(`return !${q('[data-ncx-panel="money"]')}.hidden && ${q('[data-ncx-panel="overview"]')}.hidden && ${q('[data-ncx-tab="money"]')}.getAttribute('aria-selected') === 'true';`));
    await js(`${q('[data-ncx-tab="money"]')}.focus(); ${q('[data-ncx-tab="money"]')}.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true})); 1`); await sleep(100);
    ok('...the arrow keys move along the tabs', await js(`return !${q('[data-ncx-panel="traders"]')}.hidden && document.activeElement === ${q('[data-ncx-tab="traders"]')};`));
    ok('...and the tab picked is kept on this device', await js(`return localStorage.getItem('th.cortex-settings-tab') === 'traders';`));
    const boxH = await js(`return Math.round(document.querySelector('[data-ncx-settings-pop]').getBoundingClientRect().height);`);
    for (const t of ['money', 'research', 'lifecycle', 'claude', 'history', 'traders']) { await tabTo(t); await sleep(250); await shot('cortex-control-' + t + '-1280'); }
    ok('...the popup keeps one height whichever tab shows', await js(`return Math.round(document.querySelector('[data-ncx-settings-pop]').getBoundingClientRect().height);`) === boxH);
    await tabTo('money');
    ok('Money: the eight fields four across, the three daily-loss choices side by side', await js(`var f=[...${q('[data-ncx-group="money"] .ncx-grid')}.children].map(function(e){return Math.round(e.getBoundingClientRect().top);}), b=[...${q('[data-ncx-field="limits.dailyLossAction"]')}.querySelectorAll('button')].map(function(e){return Math.round(e.getBoundingClientRect().top);});
      return f.length === 8 && f.slice(0,4).every(function(x){return x===f[0];}) && f[4] > f[0] && b.length === 3 && b.every(function(x){return x===b[0];});`));
    await tabTo('lifecycle');
    ok('Lifecycle: its boxes in two columns that stack on their own, no gap under a short one (Tony 2026-12-22)', await js(`var b=[...${q('[data-ncx-group="lifecycle"]')}.querySelectorAll(':scope > .ncx-box')].map(function(e){return e.getBoundingClientRect();}), l=b.filter(function(r){return r.left < b[0].left + 5;});
      return b.length >= 3 && b.some(function(r){return r.left > b[0].right;}) && l.slice(1).every(function(r,i){ var g=r.top-l[i].bottom; return g > 10 && g < 18; });`),
      await js(`return JSON.stringify([...${q('[data-ncx-group="lifecycle"]')}.querySelectorAll(':scope > .ncx-box')].map(function(e){var r=e.getBoundingClientRect(); return [Math.round(r.left),Math.round(r.top),Math.round(r.bottom)];}));`));
    await tabTo('overview');
    // Tony 2026-12-22: TradeHub's outline buttons fill on hover (body data-hoverfx-fill), never an accent ring; a red one fills red.
    const kb = JSON.parse(await js(`var r=${q('[data-ncx="kill"]')}.getBoundingClientRect(); return JSON.stringify({x:r.left+r.width/2,y:r.top+r.height/2});`));
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: kb.x, y: kb.y }); await sleep(300);
    // The fill eases in (.18 s): wait for it. A color reads as rgb() or color(srgb 0-1), so red is compared with blue.
    ok('hover: the Kill switch fills in its own red, no accent ring, and keeps its red words', await until(`(function(){ var b=${q('[data-ncx="kill"]')}, cs=getComputedStyle(b), m=function(c){return (c.match(/[\\d.]+/g)||[]).map(Number);}, bg=m(cs.backgroundColor), tx=m(cs.color);
      return b.classList.contains('hoverfx-fill') && !b.style.outline && cs.outlineStyle !== 'solid' && bg.length >= 4 && bg[3] > 0.08 && bg[0] > bg[2] * 1.3 && tx[0] > tx[2] * 1.3; })()`, 2500),
      await js(`var b=${q('[data-ncx="kill"]')}, cs=getComputedStyle(b), rules=[]; [...document.styleSheets].forEach(function(x){ try { [...x.cssRules].forEach(function(r){ if (/hoverfx-fill/.test(r.cssText)) rules.push(r.cssText.slice(0,160)); }); } catch (e) {} }); return b.className + ' | ' + cs.backgroundColor + ' | ' + cs.color + ' | ' + cs.transition.slice(0,120) + ' | ' + b.style.cssText + ' | ' + rules.join(' ;; ');`));
    await shot('cortex-control-hover-kill');
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 }); await sleep(200);
    ok('...and the fill goes when the pointer leaves', await js(`return !${q('[data-ncx="kill"]')}.classList.contains('hoverfx-fill');`));
    ok('...no Off/Paper switch (Tony 2026-12-07); a stored mode of off offers Turn back on (NC11: and says Off)', await js(`return !document.querySelector('[data-ncx-settings-pop] [data-ncx-mode]') && !!${q('[data-ncx="turn-on"]')} && !${q('[data-ncx-status="on"]')} && !!${q('[data-ncx-status="off"]')};`));
    ok('NC11: no subtitle; every section heads with its title and a "?" (the old paragraphs gone), status buttons side by side at one height',
      await js(`var p=document.querySelector('[data-ncx-settings-pop]'), gs=[...p.querySelectorAll('[data-ncx-group]:not([data-ncx-group="display"])')], b=[...p.querySelectorAll('[data-ncx-group="status"] .ncx-par > button')];
        return !/saved to quant-bot with history and Undo/.test(p.innerText) && gs.length >= 8 && gs.every(function(g){ return !!g.querySelector('.ncx-h [data-ncx-about] button'); })
          && !/Every agent works off this list/.test(p.innerText) && b.length >= 2 && b.every(function(x){ return Math.abs(x.offsetHeight - b[0].offsetHeight) < 1 && Math.abs(x.getBoundingClientRect().top - b[0].getBoundingClientRect().top) < 1; });`),
      await js(`var p=document.querySelector('[data-ncx-settings-pop]'); return p ? p.innerText.slice(0, 300) : 'none';`));
    ok('...the lifecycle shows the new rules (live at once, room after) and no shadow fields', await js(`var g=${q('[data-ncx-group="lifecycle"]')}; return !!g.querySelector('[data-ncx-field="lifecycle.maxLive"]') && !!g.querySelector('[data-ncx-field="lifecycle.bumpAfter"]') && !g.querySelector('[data-ncx-field="lifecycle.shadowSessions"]') && !g.querySelector('[data-ncx-field="lifecycle.matchMin"]');`),
      await js(`return [...${q('[data-ncx-group="lifecycle"]')}.querySelectorAll('[data-ncx-field]')].map(function(e){return e.dataset.ncxField;}).join(',');`));
    ok('...the money fields show the plan\'s values as defaults (no ceiling)', await js(`return ${q('[data-ncx-field="limits.book"]')}.value === '5000' && /Default \\$5,000/.test(${q('[data-ncx-group="money"]')}.innerText) && /\\$12\\.50 to \\$62\\.50/.test(${q('[data-ncx-group="money"]')}.innerText);`));

    console.log('\n2. Saving');
    await tabTo('money');
    await setField('limits.book', 4000);
    ok('a changed limit is saved as Tony with its reason, and the page shows the new version', await until(`/Version 1\\b/.test(${q('[data-ncx-glance="version"]')}.innerText)`, 6000) && bot.posted.some((x) => x.p === '/settings' && x.body.author === 'tony' && x.body.settings.limits && x.body.settings.limits.book === 4000 && x.body.settings.limits.maxDeployed === 2400 && x.body.settings.limits.maxPosition === 1200 && /book .*scaled/.test(x.body.reason)),
      JSON.stringify(bot.posted.slice(-1)));
    ok('...the risk line follows the new book ($10 to $50)', await until(`/\\$10 to \\$50 at risk/.test(${q('[data-ncx-group="money"]')}.innerText)`, 4000));
    const before = bot.posted.length;
    await setField('limits.maxDeployed', 9000);
    await sleep(500);
    ok('deploying more than the book is refused on the page (no leverage), nothing sent, the field restored', bot.posted.length === before && await js(`return ${q('[data-ncx-field="limits.maxDeployed"]')}.value === '2400';`));
    await setField('limits.book', 250000);
    ok('any book can be set: $250,000 scales the caps to $150,000 deployed and $75,000 a position', await until(`/Version 2\\b/.test(${q('[data-ncx-glance="version"]')}.innerText)`, 6000) && bot.posted.some((x) => x.body.settings && x.body.settings.limits && x.body.settings.limits.book === 250000 && x.body.settings.limits.maxDeployed === 150000 && x.body.settings.limits.maxPosition === 75000));
    await setField('limits.book', 4000);
    await until(`/Version 3\\b/.test(${q('[data-ncx-glance="version"]')}.innerText)`, 6000);
    await setField('limits.styleShare.invest', 0);
    ok('a style at 0% is saved as a share of 0 (long-term off)', await until(`/Version 4\\b/.test(${q('[data-ncx-glance="version"]')}.innerText)`, 6000) && bot.posted.some((x) => x.body.settings && x.body.settings.limits && x.body.settings.limits.styleShare && x.body.settings.limits.styleShare.invest === 0));
    ok('Batch 7 F4: the Traders table has all four desks, Scalp\'s share included, each with its slots', await js(`var g=${q('[data-ncx-group="styles"]')}; return /Traders/.test(g.textContent) && ['day','swing','invest','scalp'].every(function(k){return g.querySelector('[data-ncx-field="limits.styleShare.'+k+'"]') && g.querySelector('[data-ncx-field="lifecycle.slots.'+k+'"]');});`));
    await setField('lifecycle.kill.sleeveDD', 6);
    ok('a lifecycle rule saves as a nested patch', await until(`/Version 5\\b/.test(${q('[data-ncx-glance="version"]')}.innerText)`, 6000) && bot.posted.some((x) => x.body.settings && x.body.settings.lifecycle && x.body.settings.lifecycle.kill && x.body.settings.lifecycle.kill.sleeveDD === 6));

    // Batch 12 AQ8: what a daily-loss hit does, three outlined buttons, the chosen one pressed; a click saves it as Tony.
    ok('AQ8: the daily-loss choice shows three buttons, Pause pressed', await js(`var b=[...${q('[data-ncx-field="limits.dailyLossAction"]')}.querySelectorAll('button')]; return b.length === 3 && b[0].getAttribute('aria-pressed') === 'true' && /Pause entries/.test(b[0].textContent) && /Close everything/.test(b[2].textContent) && b.every(function(x){ return getComputedStyle(x).borderStyle !== 'none'; });`));
    await js(`${q('[data-ncx="loss-close-day"]')}.click(); return true;`);
    ok('...a click saves it as Tony, as a limit', await until(`/Version 6\\b/.test(${q('[data-ncx-glance="version"]')}.innerText)`, 6000) && bot.posted.some((x) => x.body.settings && x.body.settings.limits && x.body.settings.limits.dailyLossAction === 'close-day' && x.body.author === 'tony'));
    ok('...and the chosen one is pressed after the redraw', await until(`${q('[data-ncx="loss-close-day"]')}.getAttribute('aria-pressed') === 'true'`, 4000));

    console.log('\n2b. Staying current (Batch 16 HR4)');
    const fr = q('[data-ncx-group="fresh"]');
    await tabTo('research');   // showing its tab is what reads the sources
    ok('opening it reads each source: its newest copy, the day\'s count, who asked last', await until(`${fr}.querySelectorAll('[data-ncx-fresh]').length === 7 && /1 of 4 today/.test(${fr}.innerText) && /Day Scout/.test(${fr}.innerText) && /ChatGPT needs Tony/.test(${fr}.innerText)`, 5000), await js(`return ${fr}.innerText;`));
    ok('...a used-up source cannot be pressed, another can', await js(`return ${q('[data-ncx="fresh-calendar"]')}.disabled && !${q('[data-ncx="fresh-news"]')}.disabled;`));
    await js(`${q('[data-ncx="fresh-news"]')}.click(); 1`);
    ok('Refresh asks the broker as Tony and waits for the PC', await until(`1`, 300) && await (async () => { for (let i = 0; i < 20; i++) { const b = bot.posted.find((y) => y.p === '/refresh'); if (b) return b.body.source === 'news' && b.body.who === 'Tony' && b.body.queue === true; await sleep(100); } return false; })());
    await js(`${fr}.scrollIntoView({block:'start'}); 1`); await sleep(300); await shot('cortex-control-fresh-1280');

    console.log('\n3. The strategist');
    ok('the model lists show today\'s model per unit, Fable marked', await until(`/Latest Opus · Opus 5\\.5/.test(${q('[data-ncx-field="strategist.premarket"]')}.innerText) && /Latest Fable · Fable 5\\.2 · needs credits/.test(${q('[data-ncx-field="strategist.premarket"]')}.innerText)`, 6000),
      await js(`return ${q('[data-ncx-field="strategist.premarket"]')}.innerText;`));
    ok('...the last run is shown', await js(`return /Last run: Before the open, .* · ok · 2 proposals/.test(${q('[data-ncx-lastrun]')}.innerText);`), await js(`return ${q('[data-ncx-lastrun]')}.innerText;`));
    await setField('strategist.postclose', 'claude_code/opus');
    ok('...picking a model saves it', await until(`/Version 7\\b/.test(${q('[data-ncx-glance="version"]')}.innerText)`, 6000) && bot.posted.some((x) => x.body.settings && x.body.settings.strategist && x.body.settings.strategist.postclose === 'claude_code/opus'));
    // Tony 2026-12-05: the Claude Free fallback has its own two pickers, from the Free account's menu.
    ok('the Claude Free fallback has its pickers: the Free menu, models it can\'t use shown but not offered', await until(`(function(){
      var a = ${q('[data-ncx-field="strategist.free_premarket"]')}, b = ${q('[data-ncx-field="strategist.free_postclose"]')};
      if (!a || !b || !${q('[data-ncx-free]')}) return false;
      var o = [...a.options].map(function(x){ return x.value + (x.disabled ? '-' : '+'); }).join(',');
      return o === 'fable-,opus-,sonnet+,haiku+' && a.value === 'sonnet' && /Opus 5\.5 · needs a paid plan/.test(a.innerText);
    })()`, 6000), await js(`var a=${q('[data-ncx-field="strategist.free_premarket"]')}; return a ? [...a.options].map(function(x){return x.value+':'+x.disabled}).join(',') : 'none';`));
    ok('...and says when the Free menu was read', await js(`return /Claude Free read /.test(${q('[data-ncx-group="strategist"]')}.innerText);`), await js(`return ${q('[data-ncx-group="strategist"]')}.innerText;`));
    ok('...its parts keep an even 12 px between them (Tony 2026-12-15: the boxes touched)', await js(`var k=[...${q('[data-ncx-group="strategist"]')}.children].filter(e=>!e.matches('.ncx-h')&&e.offsetParent).map(e=>e.getBoundingClientRect()); return k.length>3 && k.slice(1).every((r,i)=>{ var g=r.top-k[i].bottom; return g>=11.5&&g<=18.5; });`));
    await until(`!document.querySelector('[data-ncx-settings-pop] .ncx-busy')`, 8000); await sleep(300);
    await setField('strategist.free_postclose', 'haiku');
    ok('...picking a Free model saves it', await until(`true`, 100) && await (async () => { for (let i = 0; i < 60 && !bot.posted.some((x) => x.body.settings && x.body.settings.strategist && x.body.settings.strategist.free_postclose === 'haiku'); i++) await sleep(100); return bot.posted.some((x) => x.body.settings && x.body.settings.strategist && x.body.settings.strategist.free_postclose === 'haiku'); })());
    await until(`!document.querySelector('[data-ncx-settings-pop] .ncx-busy')`, 8000); await sleep(300);
    const orcaBefore = (api.posted.orca || []).length;
    await js(`${q('[data-ncx="refresh"]')}.click(); 1`);
    ok('Refresh models re-reads both lists on the PC (Claude Paid and Claude Free)', await (async () => { for (let i = 0; i < 60; i++) { const ps = (api.posted.orca || []).slice(orcaBefore).map((x) => x.method + ' ' + x.p); if (ps.includes('POST /v1/models/refresh') && ps.includes('POST /v1/models/refresh-free') && ps.includes('GET /v1/models')) return true; await sleep(100); } return false; })(),
      JSON.stringify((api.posted.orca || []).slice(orcaBefore).map((x) => x.method + ' ' + x.p)));
    await until(`!document.querySelector('[data-ncx-settings-pop] .ncx-busy')`, 8000); await sleep(300);
    await js(`${q('[data-ncx="research"]')}.click(); 1`);
    ok('Research now asks quant-bot for a run', await until(`true`, 100) && await (async () => { for (let i = 0; i < 30 && !bot.research; i++) await sleep(100); return bot.research === 1; })());

    console.log('\n3b. Turn back on, with its confirmation');
    await until(`!document.querySelector('[data-ncx-settings-pop] .ncx-busy') && !!${q('[data-ncx="turn-on"]')}`, 8000); await sleep(300);
    await js(`${q('[data-ncx="turn-on"]')}.click(); 1`);
    ok('Turn back on asks first', await until(`!!${q('[data-ncx-confirm="paper"]')}`, 3000));
    await js(`${q('[data-ncx-confirm="paper"] [data-ncx="yes"]')}.click(); 1`);
    ok('...it saves mode paper with the confirmation, and the status reads Shadow + Paper with no switch', await until(`!!${q('[data-ncx-status="on"]')} && /Shadow \\+ Paper/.test(${q('[data-ncx-status="on"]')}.textContent) && !${q('[data-ncx="turn-on"]')}`, 6000) && bot.posted.some((x) => x.p === '/settings' && x.body.settings && x.body.settings.mode === 'paper' && x.body.confirmPaper === true));

    console.log('\n4. The kill switch and History');
    await until(`!document.querySelector('[data-ncx-settings-pop] .ncx-busy') && !!document.querySelector('[data-ncx-settings-pop] [data-ncx="kill"]') && !document.querySelector('[data-ncx-settings-pop] [data-ncx="kill"]').disabled`, 8000);
    await js(`${q('[data-ncx="kill"]')}.click(); 1`);
    ok('Kill asks first, in the pane', await until(`!!${q('[data-ncx-confirm="kill"]')}`, 3000) && bot.kills === 0);
    await js(`${q('[data-ncx-confirm="kill"] [data-ncx="cancel"]')}.click(); 1`);
    ok('...Cancel sends nothing', await until(`!${q('[data-ncx-confirm="kill"]')}`, 3000) && bot.kills === 0);
    await js(`${q('[data-ncx="kill"]')}.click(); 1`); await until(`!!${q('[data-ncx-confirm="kill"] [data-ncx="yes"]')}`, 3000);
    await js(`${q('[data-ncx-confirm="kill"] [data-ncx="yes"]')}.click(); 1`);
    ok('...Kill now sends the confirmed kill and shows the halt and the report', await until(`/Halted: Tony pressed the kill switch/.test(${q('[data-ncx-group="status"]')}.innerText) && !!${q('[data-ncx-killreport]')}`, 6000) && bot.kills === 1);
    ok('...the report names both books: paper flat, Live still holding AMD, its orders unread',
      await js(`var t=${q('[data-ncx-killreport]')}.innerText; return /Paper: flat/.test(t) && /Live: not flat yet, still open: AMD 3; its orders could not be read/.test(t);`), await js(`return ${q('[data-ncx-killreport]')}.innerText;`));
    ok('...while the kill is unfinished: Recheck, never Resume after halt', !!(await js(`return !!${q('[data-ncx="kill-recheck"]')} && !${q('[data-ncx="unhalt"]')};`)));
    await js(`${q('[data-ncx="kill-recheck"]')}.click(); 1`);
    ok('...Recheck reads again; once flat Resume after halt shows, and nothing resumed', await until(`!!${q('[data-ncx="unhalt"]')} && !${q('[data-ncx="kill-recheck"]')}`, 6000)
      && bot.rechecks === 1 && /Halted: Tony pressed the kill switch/.test(await js(`return ${q('[data-ncx-group="status"]')}.innerText;`)));
    ok('History lists the changes, newest first, by you', await js(`var t=${q('[data-ncx-group="history"]')}.innerText; return /v8/.test(t) && t.indexOf('v8') < t.indexOf('v2') && /You ·/.test(t);`), await js(`return ${q('[data-ncx-group="history"]')}.innerText;`));
    await js(`${q('[data-ncx="undo"]')}.click(); 1`);
    ok('Undo saves the previous version\'s settings as a new version (undoing Turn back on restores the stored off; Turn back on returns)', await until(`/Version 10\\b/.test(${q('[data-ncx-glance="version"]')}.innerText) && !!${q('[data-ncx="turn-on"]')}`, 6000) && (() => { const x = bot.posted.filter((y) => y.p === '/settings').pop(); return /undo v9/.test(x.body.reason) && x.body.settings.mode === 'off'; })(),
      JSON.stringify(bot.posted.filter((y) => y.p === '/settings').pop()));

    console.log('\n5. Tablet and phone');
    for (const [w, label] of [[820, 'tablet'], [390, 'phone']]) {
      await size(w, 900); await sleep(500);
      const bad = [];
      for (const t of ['overview', 'money', 'traders', 'research', 'lifecycle', 'claude', 'history']) {
        await tabTo(t); await sleep(150);
        const r = JSON.parse(await js(`var p=document.querySelector('[data-ncx-settings-pop]'), cards=[...p.querySelectorAll('[data-ncx-panel="${t}"] > *')].filter(function(e){return e.offsetParent;}).map(function(e){return e.getBoundingClientRect();}),
          wide=[...p.querySelectorAll('[data-ncx-panel="${t}"] *')].filter(function(e){ var r=e.getBoundingClientRect(); return r.width && (r.right > innerWidth + 1 || r.left < -1); }).slice(0,3).map(function(e){return e.className+':'+Math.round(e.getBoundingClientRect().right);}),
          tab=p.querySelector('[data-ncx-tab="${t}"]').getBoundingClientRect(), bar=p.querySelector('.ncx-tabs').getBoundingClientRect();
          return JSON.stringify({ one: cards.every(function(c){ return Math.abs(c.left - cards[0].left) < 1; }), wide: wide, tabIn: tab.left >= bar.left - 1 && tab.right <= bar.right + 1 });`));
        if (!r.one || r.wide.length || !r.tabIn) bad.push(t + ':' + JSON.stringify(r));
        if (label === 'phone') await shot('cortex-control-' + t + '-390');
      }
      ok(`${label}: every tab one column, nothing wider than the screen, the chosen tab scrolled into view`, bad.length === 0, bad.join(' '));
      ok(`${label}: the tabs sit on their own row under the title`, await js(`var p=document.querySelector('[data-ncx-settings-pop]'); return p.querySelector('.ncx-tabs').getBoundingClientRect().top > p.querySelector('.stp-tt').getBoundingClientRect().bottom - 1;`));
    }
    console.log('\n6. A changed field keeps its value and shows its own save mark (Tony 2026-12-15)');
    await size(1280 + 224, 900); await sleep(500);
    await js(`window.__slow = 700; var f = window.fetch; window.fetch = function(u, o){ var p = String(u && u.url || u); return o && o.method === 'PUT' && /\\/settings$/.test(p) ? new Promise(function(r){ setTimeout(r, window.__slow); }).then(function(){ return f(u, o); }) : f(u, o); };
      window.__seen = {}; window.__watch = function(k){ var s = window.__seen[k] = { v: [], m: [], off: false, w: [] }; var t = performance.now(); (function go(){ var i = document.querySelector('[data-ncx-settings-pop] [data-ncx-field="'+k+'"]'), m = document.querySelector('[data-ncx-settings-pop] [data-ncx-mark="'+k+'"]');
        if (i) { if (s.v[s.v.length-1] !== i.value) s.v.push(i.value); var d = m ? m.dataset.s || '-' : 'none'; if (s.m[s.m.length-1] !== d) s.m.push(d); if (i.disabled) s.off = true; var w = Math.round(i.getBoundingClientRect().width); if (s.w[s.w.length-1] !== w) s.w.push(w); }
        if (performance.now() - t < 5000) requestAnimationFrame(go); })(); }; 1`);
    const type = async (key, text) => {   // by hand: click the field, replace its text
      await js(`var i=${q(`[data-ncx-field="${key}"]`)}; i.scrollIntoView({block:'center'}); i.focus(); i.select(); 1`);
      await c.send('Input.insertText', { text });
    };
    const val = (key) => js(`return ${q(`[data-ncx-field="${key}"]`)}.value;`);
    const stored = () => bot.versions[bot.versions.length - 1].settings;
    const n0 = bot.versions.length;
    await tabTo('money');
    await js(`__watch('limits.maxPositions'); 1`);
    await type('limits.maxPositions', '9'); await type('limits.dailyLossPct', '4');   // straight on to the next field, still typing there
    await sleep(250);
    ok('while it saves: the new number stays, a ring in the field, nothing disabled, the next field still focused', await js(`var i=${q('[data-ncx-field="limits.maxPositions"]')}, m=${q('[data-ncx-mark="limits.maxPositions"]')}; return i.value === '9' && m.dataset.s === 'saving' && !i.disabled && document.activeElement.dataset.ncxField === 'limits.dailyLossPct';`) && bot.versions.length === n0);
    await shot('cortex-control-saving');
    ok('...then a check once it is stored', await until(`${q('[data-ncx-mark="limits.maxPositions"]')}.dataset.s === 'saved'`, 4000) && stored().limits.maxPositions === 9);
    ok('...the redraw kept what was being typed in the next field', await val('limits.dailyLossPct') === '4' && await js(`return document.activeElement.dataset.ncxField === 'limits.dailyLossPct';`));
    await shot('cortex-control-saved');
    await js(`document.activeElement.blur(); 1`);
    ok('...and leaving that one saves it too', await until(`${q('[data-ncx-mark="limits.dailyLossPct"]')}.dataset.s === 'saved'`, 4000) && stored().limits.dailyLossPct === 4);
    await sleep(2300);
    const seen = await js(`return JSON.stringify(__seen['limits.maxPositions']);`), sv = JSON.parse(seen);
    ok('watched every frame: the old number never came back, the field never moved or greyed out, and the mark went ring, check, gone', sv.v.indexOf('9') > -1 && sv.v.slice(sv.v.indexOf('9')).join() === '9' && !sv.off && sv.w.length === 1 && sv.m.join() === '-,saving,saved,-', seen);

    const n1 = bot.versions.length;
    await setField('limits.maxPositions', 7); await setField('lifecycle.keep.minTrades', 40); await setField('limits.maxPositions', 8);
    ok('three quick changes all save, in order, the last one standing', await (async () => { for (let i = 0; i < 60 && bot.versions.length < n1 + 3; i++) await sleep(100); return bot.versions.length === n1 + 3 && stored().limits.maxPositions === 8 && stored().lifecycle.keep.minTrades === 40; })() && await val('limits.maxPositions') === '8');
    await until(`${q('[data-ncx-mark="limits.maxPositions"]')}.dataset.s === 'saved'`, 4000);
    await setField('lifecycle.keep.minTrades', '');
    ok('an emptied field goes back to its number, never saved as 0', await val('lifecycle.keep.minTrades') === '40');

    bot.versions.push({ ...bot.versions[bot.versions.length - 1], version: bot.versions.length + 1, reason: 'elsewhere' });   // changed on another device: this save is refused
    await setField('limits.maxPositions', 3);
    ok('a refused save says Not saved in the field and puts the stored number back', await until(`${q('[data-ncx-mark="limits.maxPositions"]')}.dataset.s === 'failed'`, 5000) && await val('limits.maxPositions') === '8' && stored().limits.maxPositions === 8);
    await shot('cortex-control-failed');
    await setField('limits.maxPositions', 5);
    await js(`${q('[data-ncx="loss-pause"]')}.click(); 1`); await sleep(150);
    ok('a button choice shows at once, with its ring beside the title', await js(`return ${q('[data-ncx="loss-pause"]')}.getAttribute('aria-pressed') === 'true' && ${q('[data-ncx-mark="limits.dailyLossAction"]')}.dataset.s === 'saving' && ${q('[data-ncx-field="limits.maxPositions"]')}.value === '5';`));
    await setField('limits.styleShare.day', 45);
    await setField('strategist.postclose', 'claude_code/sonnet');
    await js(`var x=${q('[data-ncx-field="limits.shortsAllowed"]')}; x.click(); 1`); await sleep(200);
    await shot('cortex-control-marks');
    await tabTo('traders'); await shot('cortex-control-marks-b'); await tabTo('money');
    ok('...the Traders table, a model and a checkbox save the same way', await until(`${q('[data-ncx-mark="limits.shortsAllowed"]')}.dataset.s === 'saved'`, 8000) && stored().limits.styleShare.day === 0.45 && stored().limits.maxPositions === 5 && stored().limits.dailyLossAction === 'pause' && stored().strategist.postclose === 'claude_code/sonnet');
    await size(390, 900); await sleep(600);
    await setField('limits.book', 250000); await setField('limits.styleShare.swing', 30); await setField('strategist.premarket', 'claude_code/sonnet');
    await js(`${q('[data-ncx-field="limits.book"]')}.scrollIntoView({block:'center'}); 1`); await sleep(200);
    ok('phone: the marks stay inside the screen', await js(`return [...document.querySelectorAll('[data-ncx-settings-pop] .ncx-mark')].filter(function(m){ return m.dataset.s; }).every(function(m){ var r=m.getBoundingClientRect(); return r.right <= innerWidth && r.left >= 0; });`));
    await shot('cortex-control-marks-390');
    const n2 = bot.versions.length;
    await js(`window.__slow = 400; 1`); await setField('limits.maxPositions', 6);
    await js(`document.querySelector('[data-ncx-settings-pop] .stp-x').click(); 1`);
    ok('closing the popup mid-save still saves', await (async () => { for (let i = 0; i < 80 && !(stored().limits.maxPositions === 6); i++) await sleep(100); return stored().limits.maxPositions === 6 && bot.versions.length > n2; })());
    ok('no page errors', errs.length === 0, errs.join(' | '));
  } catch (e) { fail++; console.log('  FAIL crashed: ' + (e && e.stack || e) + '\n  page errors: ' + errs.slice(0, 5).join(' | ')); }
  console.log(`\n${pass} passed, ${fail} failed`);
  try { await c.close(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})();
