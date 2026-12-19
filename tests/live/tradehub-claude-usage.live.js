// Batch 18 OC3 (A1-Priv docs/TradeHub/orca-cloud.md): Claude's usage meters and the cloud settings in the real page, at PC,
// tablet and phone size, with Orca, quant-api and quant-bot played here.
//   Analysis' gear: the meters, the stop points, reports without the PC; each change reaches Orca as it is made;
//   Helios ▸ Settings ▸ Claude usage: three jobs split out, their stops and the fixes a day;
//   a cloud run says Cloud; Iris reads and changes both; 50 openings and 70 runs leave nothing behind.
//
// Run: CDP_PORT=9362 node tests/live/tradehub-claude-usage.live.js   (SHOTS_DIR for screenshots)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, KEY, CLOCK } = require('./quant-mock.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(typeof extra === 'string' ? extra : JSON.stringify(extra)).slice(0, 500) : '')); }
};
const BOT = 'https://quant-bot.anthony-account-3.workers.dev', H = 3_600_000;
const LIMITS = { book: 5000, maxDeployed: 3000, riskMinPct: 0.25, riskMaxPct: 1.25, maxPosition: 1500, maxPositions: 6, dailyLossPct: 3, drawdownPct: 10, shortsAllowed: true, maxShortExposure: 1500, stopRequired: true, styleShare: { day: 0.5, swing: 0.35, invest: 0.15, scalp: 0 } };
const LIFE = { maxLive: 10, bumpAfter: 3, trialMaxSessions: 10, keep: { minTrades: 15, minSessions: 5, minWinRate: 50, minPF: 1.1 }, kill: { wilsonUpper: 40, minTrades: 10, sleeveDD: 8, driftBand: 25, driftMinSignals: 10 } };

function fakeOrca() {
  const none = { session: null, week: null, perDay: null };
  const lane = (runs, share, tokens) => ({ runs, tokens, cost_usd: runs * 0.8, share });
  const S = { calls: [], runs: [], n: 0,
    limits: { scout: { ...none }, study: { ...none }, healer: { session: 0.75, week: 0.9, perDay: 6 }, analysis: { session: 0.75, week: 0.9, perDay: null }, other: { ...none } },
    windows: { five_hour: { total: 0.34, resets_at: CLOCK + 2 * H, from: CLOCK - 3 * H, lanes: { analysis: lane(1, 0.06, 660712), scout: lane(2, 0.09, 900000) } },
      seven_day: { total: 0.62, resets_at: CLOCK + 60 * H, from: CLOCK - 108 * H, lanes: { analysis: lane(5, 0.05, 3.2e6), scout: lane(9, 0.11, 5e6), study: lane(3, 0.02, 1e6), healer: lane(2, 0.01, 4e5) } } },
    cloud: { settings: { mode: 'off', claude: { daily: true, movers: false, weekly: false, own: false }, rerun: true, helios: { scout: true, study: true, healer: true }, tz: 'America/Denver' }, keys: { gemini: false, openrouter: true, exa: true, tavily: true, claude: true, quant: true }, use: { runs: 2 }, caps: { runs: 10 } } };
  S.add = (over = {}) => { const id = 'dl_' + String(++S.n).padStart(16, '0'), at = new Date(CLOCK - 9e6 + S.n * 60_000).toISOString();
    S.runs.unshift({ id, kind: 'daily', title: 'Daily Macro Report', tag: '', status: 'complete', phase: 'done', client: 'tradehub', where: 'cloud', note: 'Gemini wrote the verdict', created_at: at, updated_at: at, ended_at: at, question: 'Q',
      units: [], run: { id, question: 'Q', created_at: at, ended_at: at, total_ms: 55000 }, answers: [{ provider_id: 'gemini-cloud', display_name: 'Gemini', ok: 1, answer_text: 'Stocks rose.', char_count: 12 }, { provider_id: 'gpt-oss', display_name: 'GPT-OSS', ok: 1, answer_text: 'Stocks rose a bit.', char_count: 18 }],
      synthesis: { chairman_provider: 'gemini-cloud', verdict_text: 'ANSWER\n# Daily Report ' + S.n + '\nStocks rose on lower yields.\n\nNOTES\nAgreed.\n\nCONFIDENCE: 80%' }, ...over }); return id; };
  S.handle = (req) => {
    const u = new URL(req.url), p = u.pathname.replace('/v1', ''), m = req.method, b = req.postData ? JSON.parse(req.postData) : null;
    if (!/^\/(claude|cloud|deliberations)/.test(p)) return null;
    S.calls.push({ p: p + u.search, m, b });
    if (p === '/claude/settings') { for (const [l, x] of Object.entries(b)) S.limits[l] = { ...S.limits[l], ...x }; return { json: { ok: true, limits: S.limits } }; }
    if (p === '/claude') return { json: { now: CLOCK, reading: { at: CLOCK - 60_000, plan: 'max' }, limits: S.limits, windows: S.windows, runs: [] } };
    if (p === '/cloud') { if (m === 'PUT') S.cloud.settings = { ...S.cloud.settings, ...b, claude: { ...S.cloud.settings.claude, ...(b.claude || {}) }, helios: { ...S.cloud.settings.helios, ...(b.helios || {}) } }; return { json: S.cloud }; }
    if (p === '/deliberations/units') return { json: { units: [] } };
    if (p === '/deliberations') return { json: { deliberations: S.runs.filter((r) => !u.searchParams.get('kind') || r.kind === u.searchParams.get('kind')).slice(0, 100).map(({ answers, synthesis, run, ...r }) => r) } };
    const r = S.runs.find((x) => p === '/deliberations/' + x.id);
    return r ? { json: r } : { status: 404, json: { error: { kind: 'not_found', message: 'gone' } } };
  };
  return S;
}
const bot = (req) => {
  const p = new URL(req.url).pathname;
  if (req.method === 'OPTIONS') return { status: 204, text: '' };
  if (p === '/settings') return { json: { ok: true, version: 0, at: null, author: null, reason: null, settings: { mode: 'paper', paused: false, limits: LIMITS, strategist: { premarket: 'claude_code/opus', postclose: 'claude_code/sonnet', instructions: '' }, lifecycle: LIFE }, history: [] } };
  if (p === '/state') return { json: { ok: true, mode: 'paper', paused: false, halted: null, killPending: false, lastCheck: CLOCK - 6e5 } };
  if (p === '/lab/runs') return { json: { ok: true, runs: [] } };
  return { status: 404, json: { ok: false, error: 'no route ' + p } };
};

(async () => {
  const api = quantApi(), orca = fakeOrca(), base = api.mock.handle.bind(api.mock);
  orca.add();
  const mock = Object.assign(Object.create(Object.getPrototypeOf(api.mock)), api.mock, { patterns: [...api.mock.patterns, BOT + '/*'],
    handle: (req) => (req.url.startsWith(BOT) ? bot(req) : (req.method !== 'OPTIONS' && req.url.includes('orca.vedapatel05') && orca.handle(req)) || base(req)) });
  const c = await connect({ mock }), errs = [];
  await c.send('Network.enable'); await c.send('Network.clearBrowserCache');
  await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Performance.enable');
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
  c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const { js, until, size, boot, tab, shot } = driver(c);
  const type = (sel, v) => js(`var i=document.querySelector('${sel}'); i.focus(); i.value='${v}'; i.dispatchEvent(new Event('change',{bubbles:true})); 1`);
  const puts = () => orca.calls.filter((x) => x.m === 'PUT');
  const A = '[data-ans] ', C = '[data-ncx-settings-pop] [data-ncx-group="claude"] ';
  const toAnalysis = async () => { await js(`var t=[...document.querySelectorAll('.tb-navtab[data-navid="analysis"]')].find(b=>b.offsetParent); if(t)t.click(); else {var b=document.querySelector('[data-bnav="analysis"]'); if(b)b.click(); else dispatchEvent(new CustomEvent('tb-nav',{detail:{page:'analysis'}}));} 1`); return until(`document.querySelector('[data-ana-settings]') && document.querySelector('[data-ana-settings]').offsetParent`, 12000); };
  const open = async () => { await js(`document.querySelector('[data-ana-settings]').click(); 1`); return until(`document.querySelectorAll('${A}.cu-m').length===2 && document.querySelector('${A}[data-ans-mode]')`, 10000); };
  const close = async () => { await js(`var x=document.querySelector('[data-stp-close]'); if(x)x.click(); 1`); return until(`!document.querySelector('.stp-scrim')`, 3000); };
  const fits = () => js(`var b=document.querySelector('.stp-box').getBoundingClientRect(), d=document.querySelector('.stp-body'); return b.left>=0 && b.right<=innerWidth+1 && (innerWidth<700 || b.bottom<=innerHeight+1) && d.scrollWidth<=d.clientWidth+1;`);

  try {
    for (const [w, h, tag] of [[1504, 900, 'pc'], [880, 1180, 'tablet'], [390, 844, 'phone']]) {
      console.log('\n' + tag);
      await size(w, h); await boot({ quant: true });
      ok('Analysis shows its settings button', await toAnalysis());
      ok('...which opens the meters and the cloud settings', await open(), await js(`return (document.querySelector('.stp-box')||{}).innerText;`));
      await sleep(350); await shot('ana-' + tag);
      ok('...inside the screen, nothing cut', await fits());
      ok('...each meter: the share, the account total, the rest, the reset', await js(`var m=document.querySelector('${A}[data-cu-window="session"]').innerText; return /34% used/.test(m) && /about 6% · 1 run/.test(m) && /Everything else\\s*28%/.test(m) && /Resets /.test(m);`), await js(`return document.querySelector('${A}[data-cu-window="session"]').innerText;`));
      ok('...own part 6% wide, the stop mark at 75%', await js(`var b=document.querySelector('${A}[data-cu-window="session"] .cu-bar'), W=b.clientWidth, o=b.querySelector('.is-own').getBoundingClientRect().width/W, s=(b.querySelector('.is-stop').getBoundingClientRect().left-b.getBoundingClientRect().left)/W; return Math.abs(o-.06)<.012 && Math.abs(s-.75)<.01;`));
      if (tag !== 'phone') { await close(); continue; }
      await js(`document.querySelector('${A}[data-ans-cloud]').scrollIntoView(); 1`); await sleep(150); await shot('ana-phone-cloud'); await close();
    }

    console.log('\nAnalysis: each change is saved');
    await size(1504, 900); await boot({ quant: true }); await toAnalysis();
    orca.calls.length = 0; await open();
    ok('opening reads each once', orca.calls.filter((x) => x.p.startsWith('/claude')).length === 1 && orca.calls.filter((x) => x.p === '/cloud').length === 1, orca.calls.map((x) => x.m + x.p));
    await type(A + '[data-cu-field="claude.analysis.session"]', 30);
    ok('a stop point reaches Orca as a fraction', await until(`/Stopped now: 5-hour session is at 34%/.test((document.querySelector('${A}[data-cu-past]')||{}).textContent)`, 5000) && JSON.stringify(puts()) === JSON.stringify([{ p: '/claude/settings', m: 'PUT', b: { analysis: { session: 0.3 } } }]), puts());
    ok('...and it says what happens instead, until when', await js(`return /Gemini writes the reports until \\w+/.test(document.querySelector('${A}[data-cu-past]').textContent);`));
    await shot('ana-stopped');
    await type(A + '[data-cu-field="claude.analysis.session"]', 140);
    ok('a number that cannot be is not sent, and goes back', await js(`return document.querySelector('${A}[data-cu-field="claude.analysis.session"]').value;`) === '30' && puts().length === 1);
    await sleep(200); await type(A + '[data-cu-field="claude.analysis.session"]', '');
    ok('emptied: no stop point', await until(`!document.querySelector('${A}[data-cu-past]')`, 4000) && orca.limits.analysis.session === null);
    await js(`document.querySelector('${A}[data-ans-mode="always"]').click(); 1`);
    ok('the cloud choice is saved and shown', await until(`document.querySelector('${A}[data-ans-mode="always"]').getAttribute('aria-pressed')==='true' && /even with the PC on/.test(document.querySelector('${A}[data-ans-cloud]').textContent)`, 4000) && orca.cloud.settings.mode === 'always');
    await js(`document.querySelector('${A}[data-ans-flag="movers"]').click(); 1`); await sleep(300);
    await js(`document.querySelector('${A}[data-ans-flag="rerun"]').click(); 1`); await sleep(300);
    ok('Claude for Movers, and no rerun', orca.cloud.settings.claude.movers === true && orca.cloud.settings.claude.daily === true && orca.cloud.settings.rerun === false, orca.cloud.settings);
    await close();

    console.log('\nA run made in the cloud');
    await js(`window.tbAnalysis.show('magi'); 1`);
    ok('the Daily Report says Cloud and who wrote it', await until(`document.querySelector('[data-run-cloud]') && /Gemini wrote the verdict/.test(document.querySelector('[data-ana-pane="magi"], .ana-panes').textContent)`, 10000), await js(`return document.querySelector('.ana-panes').innerText.slice(0,400);`));
    await shot('ana-daily-cloud');
    await js(`window.tbAnalysis.show('launch'); 1`); await sleep(300);
    ok('nothing says the PC has to be awake', await js(`return !/has to be awake/.test(document.querySelector('.ana-page').textContent);`));

    console.log('\nHelios settings');
    for (const [w, h, tag] of [[390, 844, 'phone'], [1504, 900, 'pc']]) {
      await size(w, h); await boot({ quant: true });
      await js(`dispatchEvent(new CustomEvent('tb-nav',{detail:{page:'cortex'}})); 1`); await tab('cortex');
      await until(`document.querySelector('[data-ncx-settings-btn]')`, 12000);
      await js(`document.querySelector('[data-ncx-settings-btn]').click(); 1`);
      ok(tag + ': the meters split Helios into its three jobs', await until(`document.querySelectorAll('${C}.cu-m').length===2 && document.querySelectorAll('${C}[data-cu-window="week"] [data-cu-lane]').length===3`, 12000), await js(`return (document.querySelector('[data-ncx-settings-pop]')||{}).innerText;`));
      await js(`document.querySelector('${C}').scrollIntoView({block:'start'}); 1`); await sleep(700); await shot('helios-' + tag);
      ok('...inside the screen', await fits());
    }
    ok('...with their shares, and the rest of the account', await js(`var t=document.querySelector('${C}[data-cu-window="week"]').innerText; return /Scouts\\s*about 11% · 9 runs/.test(t) && /Study\\s*about 2%/.test(t) && /Auto-healer\\s*about 1%/.test(t) && /Everything else\\s*48%/.test(t);`), await js(`return document.querySelector('${C}[data-cu-window="week"]').innerText;`));
    orca.calls.length = 0;
    await type(C + '[data-ncx-field="claude.scout.week"]', 60);
    ok('Scouts and Study share one stop', await until(`/Stopped now: week is at 62%/.test((document.querySelector('${C}[data-cu-past="scout"]')||{}).textContent)`, 5000) && orca.limits.scout.week === 0.6 && orca.limits.study.week === 0.6 && orca.limits.healer.week === 0.9, orca.limits);
    await type(C + '[data-ncx-field="claude.healer.perDay"]', 3); await sleep(400);
    ok('the fixes a day are saved', orca.limits.healer.perDay === 3, orca.limits.healer);
    await js(`document.querySelector('${C}[data-cu-away]').scrollIntoView({block:'center'}); 1`); await sleep(200); await shot('helios-away');
    await js(`document.querySelector('${C}[data-ncx-field="claude.cloud.study"]').click(); 1`);
    ok('Study can be kept on the PC, Scouts stay as they were', await until(`(function(){var b=document.querySelector('${C}[data-ncx-field="claude.cloud.study"]');return b&&!b.checked&&!b.disabled;})()`, 5000) && orca.cloud.settings.helios.study === false && orca.cloud.settings.helios.scout === true, orca.cloud.settings);
    await js(`var i=document.querySelector('${C}[data-ncx-field="claude.healer.session"]'); i.focus(); i.value='5'; var s=document.querySelector('[data-ncx-settings-pop] [data-ncx="pause"]'); s.click(); 1`); await sleep(900);
    ok('a redraw of the settings keeps a number being typed', await js(`return document.querySelector('${C}[data-ncx-field="claude.healer.session"]').value;`) === '5');
    await close();

    console.log('\nNothing is left behind');
    await toAnalysis(); await open(); await close();
    const metrics = async () => { await sleep(900); for (let i = 0; i < 3; i++) { await c.send('HeapProfiler.collectGarbage'); await sleep(120); }
      const m = Object.fromEntries((await c.send('Performance.getMetrics')).result.metrics.map((x) => [x.name, x.value])); return { nodes: m.Nodes, listeners: m.JSEventListeners, mb: Math.round(m.JSHeapUsedSize / 1e5) / 10 }; };
    for (let i = 0; i < 10; i++) { await open(); await close(); }
    const look = () => js(`return window.tbAnalysis.feed.orca.look({force:true}).then(()=>1);`);
    for (let i = 0; i < 8; i++) { orca.add(); await look(); }
    const before = await metrics();
    orca.calls.length = 0;
    for (let i = 0; i < 50; i++) { await open(); await close(); }
    ok('50 openings ask 100 times, never more', orca.calls.filter((x) => /^\/(claude|cloud)/.test(x.p)).length === 100, orca.calls.length);
    for (let i = 0; i < 70; i++) { orca.add(i % 2 ? { kind: 'launch' } : {}); await look(); if (orca.runs.length > 120) orca.runs.length = 120; }
    const after = await metrics();
    ok('50 openings and 70 runs: nodes, listeners and memory are back', after.nodes - before.nodes < 400 && after.listeners - before.listeners < 40 && after.mb - before.mb < 4, { before, after });
    console.log('       ', JSON.stringify({ before, after }));
    ok('closed, it asks nothing', await (async () => { orca.calls.length = 0; await sleep(3000); return !orca.calls.some((x) => /^\/(claude|cloud)/.test(x.p)); })());
    ok('no page errors', !errs.length, errs.slice(0, 3).join(' | '));
  } catch (e) { fail++; console.log('  FAIL stopped: ' + (e.stack || e)); await shot('stopped').catch(() => {}); }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
