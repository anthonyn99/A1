// Guards the Catalysts debrief ▶ (catdebrief.js): when it appears, what it
// asks MAGI, which profile and units it convenes, and that both TaskHubs and
// TradeHub's settings are wired to the same file and the same doc.
//
// Run: node tests/catdebrief.test.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'Shared/catdebrief.js'), 'utf8');
const INDEX = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const MAGI = fs.readFileSync(path.join(ROOT, 'magi.html'), 'utf8');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 300) : '')); }
};

/** A fresh copy of the module with a fake window: `opened` records every
 *  window.open, `tabs` decides what the named-tab lookup hands back. */
function load(opts) {
  opts = opts || {};
  const opened = [], events = [];
  const sb = {
    TextEncoder, TextDecoder, btoa, atob, Intl, Date, JSON, Math, console, setTimeout, clearTimeout,
    CustomEvent: function (t, o) { this.type = t; this.detail = o && o.detail; },
    dispatchEvent(e) { events.push(e.type); },
    localStorage: { getItem: () => opts.claimed ? JSON.stringify({ t: Date.now() }) : null },
    open(url, name) {
      opened.push({ url, name });
      if (opts.blocked) return null;
      return opts.tab || { location: { href: 'about:blank', replace(u) { this.href = u; opened.push({ nav: u }); } }, focus() {}, name: '' };
    },
  };
  sb.window = sb;
  vm.createContext(sb);
  vm.runInContext(SRC, sb);
  return { D: sb.A1Debrief, opened, events, sb };
}
const { D } = load();
const b64uDecode = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
const payloadOf = (url) => JSON.parse(b64uDecode(/#tb=([^&]+)/.exec(url)[1]));
const iso = (ms) => new Date(ms).toISOString().slice(0, 16) + 'Z';

console.log('\nSettings: any stored shape becomes a whole config');
{
  const d = D.normalize(null);
  ok('both profiles get the four verified units by default', d.tony.units.join() === 'chatgpt,claude,gemini,deepseek' && d.veda.units.join() === d.tony.units.join());
  ok('and the default templates', d.templates.earnings === D.TEMPLATES.earnings && d.templates.macro === D.TEMPLATES.macro);
  const e = D.normalize({ veda: { units: [] }, tony: { units: ['gemini', 'GEMINI', 'gemini', '<x>', '', 'claude-pro'] }, templates: { earnings: '   ', macro: 'Go {event}' } });
  ok('an EMPTY unit list is a choice and is kept', Array.isArray(e.veda.units) && e.veda.units.length === 0);
  ok('junk and duplicate unit ids are dropped', e.tony.units.join() === 'gemini,claude-pro', e.tony.units);
  ok('a blank template falls back to the default', e.templates.earnings === D.TEMPLATES.earnings);
  ok('a custom one is kept', e.templates.macro === 'Go {event}');
  ok('no stored default means the built-in one', e.defaults.earnings === D.TEMPLATES.earnings && d.defaults.macro === D.TEMPLATES.macro);
  const f = D.normalize({ templates: { earnings: '', macro: 'Now {event}' }, defaults: { earnings: 'Mine {ticker}', macro: '  ' } });
  ok('a default set in TradeHub is kept', f.defaults.earnings === 'Mine {ticker}');
  ok('a blank template falls back to THAT default', f.templates.earnings === 'Mine {ticker}');
  ok('a blank default falls back to the built-in one', f.defaults.macro === D.TEMPLATES.macro && f.templates.macro === 'Now {event}');
  const L = load();
  L.D.setConfig({ tony: { units: ['grok'] } });
  ok('setConfig announces itself', L.events.includes('a1debrief:config'));
  ok('and is what config() returns', L.D.config().tony.units.join() === 'grok');
}

console.log('\nTiming: ten minutes after the release, in New York time');
{
  const cpi = { kind: 'macro', category: 'inflation', title: 'September CPI Report', date: '2026-10-14' };
  ok('an 8:30 ET release is due at 8:40 ET (EDT)', iso(D.dueAt(cpi, { hh: 8, mm: 30 })) === '2026-10-14T12:40Z', iso(D.dueAt(cpi, { hh: 8, mm: 30 })));
  ok('and across the DST change (EST)', iso(D.dueAt({ ...cpi, date: '2026-12-10' }, { hh: 8, mm: 30 })) === '2026-12-10T13:40Z');
  ok('an FOMC decision at 2:00 ET is due at 2:10', iso(D.dueAt({ ...cpi, category: 'fed' }, { hh: 14, mm: 0 })) === '2026-10-14T18:10Z');
  const earn = (when) => ({ kind: 'earnings', title: 'TSM Earnings', ticker: 'TSM', date: '2026-10-15', when });
  ok('before-the-open earnings: 8:00 ET', iso(D.dueAt(earn('bmo'))) === '2026-10-15T12:00Z', iso(D.dueAt(earn('bmo'))));
  ok('after-the-close earnings: 4:05 ET, no extra wait', iso(D.dueAt(earn('amc'))) === '2026-10-15T20:05Z', iso(D.dueAt(earn('amc'))));
  ok('untagged earnings wait for the later session', iso(D.dueAt(earn(null))) === '2026-10-15T20:05Z');
  ok('a release with no clock waits for the close', iso(D.dueAt({ kind: 'macro', title: 'Waller speaks', date: '2026-10-15' }, null)) === '2026-10-15T20:40Z');
  ok('a market holiday never gets a button', D.dueAt({ kind: 'holiday', title: 'Thanksgiving', date: '2026-11-26' }) === null);
  ok('nor does an event with a bad date', D.dueAt({ kind: 'macro', date: 'soon' }, { hh: 8, mm: 30 }) === null);
  const at = D.dueAt(cpi, { hh: 8, mm: 30 });
  ok('not due a minute before', !D.isDue(cpi, { hh: 8, mm: 30 }, at - 60000));
  ok('due from the minute itself', D.isDue(cpi, { hh: 8, mm: 30 }, at) && D.isDue(cpi, { hh: 8, mm: 30 }, at + 86400000));
  const list = [earn('amc'), cpi, { ...cpi, date: '2026-10-01' }];
  const nd = D.nextDue(list, (e) => e.kind === 'earnings' ? null : { hh: 8, mm: 30 }, at - 1000);
  ok('nextDue finds the soonest one still ahead', nd === at, iso(nd));
  ok('and nothing once all are past', D.nextDue(list, () => ({ hh: 8, mm: 30 }), Date.parse('2027-01-01')) === null);
}

console.log('\nThe prompt: fill in the blank, per event');
{
  const tsm = { kind: 'earnings', title: 'TSM Earnings', ticker: 'TSM', date: '2026-10-15', when: 'bmo', epsEst: 2.6 };
  const q = D.fill(D.TEMPLATES.earnings, tsm);
  ok('names the ticker', /^TSM just reported earnings/.test(q), q.slice(0, 60));
  ok('says when it reported', /\(before the open, Thu, Oct 15, 2026\)/.test(q), q.slice(0, 90));
  ok('carries the consensus', /consensus was \$2\.60/.test(q));
  ok('asks for results, consensus and the expected market move', /consensus/i.test(q) && /Expected market movement/.test(q) && /Guidance/.test(q));
  ok('leaves no placeholder behind', !/\{[a-zA-Z]+\}/.test(q));
  const bare = D.fill(D.TEMPLATES.earnings, { ...tsm, when: null, epsEst: null, ticker: null });
  ok('an untagged report tidies the empty blank away', /\(Thu, Oct 15, 2026\)/.test(bare) && !/\(\s*,/.test(bare), bare.slice(0, 80));
  ok('the ticker still comes from the title', /^TSM /.test(bare));
  ok('a missing consensus says so', /consensus was not available/.test(bare));
  const cpi = D.fill(D.TEMPLATES.macro, { kind: 'macro', category: 'inflation', title: 'September CPI Report', date: '2026-10-14' }, { hh: 8, mm: 30 });
  ok('a macro prompt names the release and its time', /^The September CPI Report just came out \(8:30 AM ET, Wed, Oct 14, 2026\)/.test(cpi), cpi.slice(0, 90));
  ok('and asks for actual vs. consensus and the market reaction', /vs\. consensus/.test(cpi) && /market reaction/.test(cpi));
  const speech = D.fill(D.TEMPLATES.macro, { kind: 'macro', title: 'Waller speaks', date: '2026-10-15' }, null);
  ok('no clock, no dangling comma', /came out \(Thu, Oct 15, 2026\)/.test(speech), speech.slice(0, 60));
  ok('{category} reads as a label', D.fill('{category}', { category: 'ecb' }) === 'ECB' && D.fill('{category}', { category: 'jobs' }) === 'Jobs');
  ok('unknown braces are left alone', D.fill('Use {json} here', tsm) === 'Use {json} here');
  const two = D.prompt([tsm, { kind: 'earnings', title: 'NFLX Earnings', date: '2026-10-15', when: 'amc' }], D.normalize(null));
  ok('a grouped card debriefs each report separately', /^Debrief each of these 2 reports separately \(TSM, NFLX\)/.test(two) && /### 1\. TSM/.test(two) && /### 2\. NFLX/.test(two), two.slice(0, 80));
  const cust = D.prompt(tsm, D.normalize({ templates: { earnings: '{ticker} earnings just came out. Give me the results, consensus, expected market movement' } }));
  ok('a custom template is used as written', cust === 'TSM earnings just came out. Give me the results, consensus, expected market movement', cust);
}

console.log('\nReleases that come out together share one card and one debrief');
{
  const day = '2026-10-29';
  const ET = { ecb: { hh: 8, mm: 15 }, inflation: { hh: 8, mm: 30 }, growth: { hh: 8, mm: 30 }, jobs: { hh: 8, mm: 30 }, sentiment: { hh: 10, mm: 0 }, oil: { hh: 10, mm: 30 } };
  const met = (e) => ET[e.category] || null;
  const mk = (category, title, importance) => ({ kind: 'macro', category, title, importance, date: day, id: title });
  const pce = mk('inflation', 'September PCE Report', 'high'), gdp = mk('growth', 'Q3 2026 GDP', 'high');
  const ecb = mk('ecb', 'ECB Rate Decision', 'high'), claims = mk('jobs', 'Initial Jobless Claims', 'medium');
  const umich = mk('sentiment', 'UMich Sentiment', 'low'), eia = mk('oil', 'EIA Crude Inventories', 'low');
  const speech = mk('fed', 'Waller speaks', 'low');
  const earn = { kind: 'earnings', title: 'SNDK Earnings', date: day, when: 'amc', id: 'e1' };
  const g = D.groups([earn, pce, gdp, ecb, claims, umich, eia, speech], met);
  const names = g.map((x) => x.map((e) => e.title).join('+'));
  ok('earnings keep their one card, first', names[0] === 'SNDK Earnings', names);
  const bmo = (t, id) => ({ kind: 'earnings', title: t + ' Earnings', date: day, when: 'bmo', id });
  const ses = D.groups([earn, bmo('INTC', 'e3'), { ...earn, title: 'AMZN Earnings', id: 'e4' }, bmo('MMM', 'e5'), { ...earn, title: 'TSM Earnings', when: null, id: 'e6' }], met).map((x) => x.map((e) => e.title).join('+'));
  ok('a day’s earnings get a card per session: before open, after close, untagged', ses.join('|') === 'INTC Earnings+MMM Earnings|SNDK Earnings+AMZN Earnings|TSM Earnings', ses);
  ok('8:15 and three 8:30s share one card, in release order', names[1] === 'ECB Rate Decision+September PCE Report+Q3 2026 GDP+Initial Jobless Claims', names[1]);
  ok('a run is measured from its FIRST release, so 10:00 and 10:30 do not chain', names[2] === 'UMich Sentiment' && names[3] === 'EIA Crude Inventories', names);
  ok('a release with no clock stands alone, last', names[4] === 'Waller speaks' && g.length === 5, names);
  // Untimed Fed events of one day share ONE card (Tony, 2026-11-19).
  const cook = mk('fed', 'Fed Governor Cook Speech', 'medium'), jeff = mk('fed', 'Fed Vice Chair Jefferson Discussion', 'medium'), ham = mk('fed', 'Fed Cleveland President Hammack Remarks', 'medium');
  const fg = D.groups([earn, claims, cook, jeff, ham, eia], met);
  const fn = fg.map((x) => x.map((e) => e.title).join('+'));
  ok('untimed Fed events on one day share one card, last, in their order', fn[fn.length - 1] === 'Fed Governor Cook Speech+Fed Vice Chair Jefferson Discussion+Fed Cleveland President Hammack Remarks' && fg.length === 4, fn);
  ok('...isFedGroup knows that card; a timed group and a lone event are not one', D.isFedGroup(fg[3], met) && !D.isFedGroup(g[1], met) && !D.isFedGroup([cook], met));
  ok('...a timed Fed event (FOMC at 2:00) stays out of it', D.groups([cook, jeff, { ...mk('fed', 'FOMC Rate Decision', 'high') }], (e) => (e.title.startsWith('FOMC') ? { hh: 14, mm: 0 } : null)).map((x) => x.length).join() === '1,2');
  ok('...other untimed releases still stand alone; another day is another card', D.groups([cook, { ...jeff, date: '2026-10-30' }, mk('trade', 'Untimed trade item', 'low')], met).length === 3);
  ok('...0 turns that grouping off too', D.groups([cook, jeff], met, 0).length === 2);
  ok('sharedImportance: one tag when all agree, null when they differ or one has none', D.sharedImportance([cook, jeff, ham]) === 'medium'
    && D.sharedImportance([cook, { ...jeff, importance: 'high' }]) === null && D.sharedImportance([cook, { ...jeff, importance: undefined }]) === null && D.sharedImportance([]) === null);
  ok('a 30-minute window takes 10:00 and 10:30 together', D.groups([umich, eia], met, 30).length === 1);
  // Kind 'event' (TradeHub Batch 30: CES, a keynote): a card of its own in time order, never a ▶, never a planned debrief.
  {
    const e = (title, hh) => ({ id: title, kind: 'event', category: 'keynote', title, name: title, date: gdp.date, _h: hh });
    const at = (x) => (x.kind === 'event' ? x._h || null : met(x));
    const g = D.groups([e('Keynote', { hh: 8, mm: 30 }), pce, gdp, e('CES')], at).map((x) => x.map((v) => v.title).join('+'));
    ok('an event from a report is never grouped with releases at its time, and an untimed one goes last', g.length === 3 && g.includes('Keynote') && g[2] === 'CES', g.join(' | '));
    ok('...it has no debrief, ever', D.releaseAt(e('x'), { hh: 8, mm: 30 }) === null && D.debriefable([e('x')], () => ({ hh: 8, mm: 30 }), Date.now() + 9e11) === null);
  }
  // Both TaskHubs read an event's own clock or show none; Veda's cards for everything else are as they were.
  {
    const fns = INDEX.split('function mcMacroET(e){').slice(1).map((s) => vm.runInNewContext('(function(e){' + s.slice(0, s.indexOf('\n}')) + '\n})'));
    const ev = (x) => ({ kind: 'event', category: 'conference', title: 'AMD CES keynote', ...x });
    ok('both TaskHubs: 13:00 is 1:00 PM ET, a day without a time has none', fns.length === 2 && fns.every((f) => { const t = f(ev({ time: '13:00', dateOnly: false })); return t.hh === 13 && t.mm === 0 && f(ev({ time: null, dateOnly: true })) === null && f(ev({ category: 'energy' })) === null; }));
    ok('Veda\'s calendar passes an event\'s clock on, and only an event\'s', /ev\.kind==="event"\?\{time:ev\.time\|\|null,dateOnly:!!ev\.dateOnly\}:null/.test(INDEX));
  }
  ok('0 turns grouping off', D.groups([pce, gdp], met, 0).length === 2);
  ok('different days never share a card', D.groups([pce, { ...gdp, date: '2026-10-30' }], met).length === 2);
  ok('the window comes from TradeHub’s settings', D.normalize({ groupMin: 30 }).groupMin === 30 && D.normalize(null).groupMin === 15
    && D.normalize({ groupMin: -5 }).groupMin === 0 && D.normalize({ groupMin: 999 }).groupMin === D.GROUP_MAX && D.normalize({ groupMin: 'x' }).groupMin === 15);
  const G = load(); G.D.setConfig({ groupMin: 0 });
  ok('and groups() follows it', G.D.groups([pce, gdp], met).length === 2);

  const run = g[1];
  const last = D.dueAt(pce, met(pce)); // 8:40 ET
  ok('no ▶ until the LAST release in the group is due', D.debriefable(run, met, D.dueAt(ecb, met(ecb))) === null && D.debriefable(run, met, last - 1000) === null);
  ok('then one ▶ covers every release', (D.debriefable(run, met, last) || []).length === 4);
  ok('an earnings card still debriefs the reports already out', D.debriefable([earn, { ...earn, when: 'bmo', id: 'e2' }], () => null, Date.parse('2026-10-29T13:00Z')).length === 1);
  ok('a single release still gets its own ▶', (D.debriefable([pce], met, last) || []).length === 1);

  const q = D.prompt(run, D.normalize(null), met);
  ok('the group prompt names all of them in one go', /^These 4 releases just came out together \(8:15–8:30 AM ET, Thu, Oct 29, 2026\)/.test(q), q.slice(0, 90));
  ok('one line per release with its category and time', /\n- ECB Rate Decision \(ECB, 8:15 AM ET\)\n- September PCE Report \(Inflation, 8:30 AM ET\)\n- Q3 2026 GDP \(Growth, 8:30 AM ET\)\n- Initial Jobless Claims \(Jobs, 8:30 AM ET\)\n/.test(q), q.slice(0, 260));
  ok('and keeps the macro debrief’s asks', /vs\. consensus and the prior reading/.test(q) && /market reaction/.test(q) && /Expected market movement/.test(q) && !/\{[a-z]+\}/i.test(q));
  ok('a shared clock reads as one time', /together \(8:30 AM ET,/.test(D.prompt([pce, gdp], null, met)));
  ok('a span across noon keeps both halves', /\(11:45 AM–12:00 PM ET/.test(D.prompt([pce, gdp], null, (e) => e === pce ? { hh: 11, mm: 45 } : { hh: 12, mm: 0 })));
  ok('a custom group template is used', D.prompt([pce, gdp], D.normalize({ templates: { group: 'Brief {count}: {events}' } }), met) === 'Brief 2: - September PCE Report (Inflation, 8:30 AM ET)\n- Q3 2026 GDP (Growth, 8:30 AM ET)');
  const L = load(); L.D.setConfig({ tony: { units: ['claude'] } });
  L.D.launch(run, 'tony', { macroET: met });
  const p = payloadOf(L.opened.find((o) => o.nav).nav);
  ok('one press sends ONE prompt covering the group', /^These 4 releases/.test(p.q) && p.units.join() === 'claude');
}

console.log('\nThe link MAGI reads');
{
  const u = D.link('hello', ['gemini'], 'veda');
  const p = payloadOf(u);
  ok('goes to the console', u.split('#')[0] === 'https://anthonyn99.github.io/A1/magi.html');
  ok('carries prompt, units, a run and the profile', p.q === 'hello' && p.units.join() === 'gemini' && p.run === 1 && p.p === 'veda' && p.src === 'catalysts', JSON.stringify(p));
  ok('an unknown profile is sent as Tony', payloadOf(D.link('x', [], 'mallory')).p === 'tony');
  ok('a base url that already has a fragment is not doubled', D.link('x', [], 'tony', 'https://h/magi.html#old').split('#').length === 2);
  ok('magi.html decodes the same regex the link uses', /\/\[#&\]tb=\(\[\^&\]\+\)\//.test(MAGI));
}

console.log('\nThe button press');
{
  const L = load();
  L.D.setConfig({ tony: { units: ['chatgpt'] }, veda: { units: ['gemini', 'claude'] } });
  const cpi = { kind: 'macro', title: 'September CPI Report', date: '2026-10-14', category: 'inflation' };
  ok('opens the one MAGI tab', L.D.launch([cpi], 'veda', { macroET: () => ({ hh: 8, mm: 30 }) }) === true && L.opened[0].name === 'a1tab_magi');
  const nav = L.opened.find((o) => o.nav);
  const p = nav && payloadOf(nav.nav);
  ok('in Veda’s profile, with Veda’s units', p && p.p === 'veda' && p.units.join() === 'gemini,claude', p && JSON.stringify(p.units));
  ok('debriefing that event', p && /September CPI Report just came out \(8:30 AM ET/.test(p.q));
  L.opened.length = 0;
  L.D.launch([cpi], 'tony', {});
  const p2 = payloadOf(L.opened.find((o) => o.nav).nav);
  ok('Tony’s press uses Tony’s profile and units', p2.p === 'tony' && p2.units.join() === 'chatgpt');

  // A console already open: only the fragment changes, so MAGI hears it on
  // hashchange instead of reloading.
  const tab = { location: { href: 'https://anthonyn99.github.io/A1/magi.html', replace(u) { this.href = u; } }, focus() { this.focused = true; } };
  const O = load({ tab });
  O.D.launch([cpi], 'tony', {});
  ok('an open console is handed the prompt, not just focused', /magi\.html#tb=/.test(tab.location.href) && tab.focused, tab.location.href.slice(0, 60));
  // window.name survives navigation: a tab that once held MAGI and now holds
  // TaskHub is itself 'a1tab_magi'. The lookup must not hand TaskHub back to
  // be navigated away, and its own tabsync must not be asked to take it.
  const S = load({ claimed: true });
  S.sb.name = 'a1tab_magi';
  S.sb.sessionStorage = { getItem: (k) => (k === 'a1TabKey' ? 'magi' : null) };
  const realOpen = S.sb.open;
  S.sb.open = function (u, n) { if (n === S.sb.name) { S.opened.push({ self: true }); return S.sb; } return realOpen.call(this, u, n); };
  S.sb.location = { href: 'https://anthonyn99.github.io/A1/index.html' };
  S.D.launch([cpi], 'tony', {});
  ok('a TaskHub tab carrying MAGI’s name gives it up', S.sb.name === '' && !S.opened.some((o) => o.self), JSON.stringify(S.opened).slice(0, 120));
  ok('…and the debrief goes to a real MAGI tab, not to TaskHub', S.opened.some((o) => o.nav && /magi\.html#tb=/.test(o.nav)) && S.sb.location.href.endsWith('index.html'));
  const B = load({ blocked: true });
  ok('a blocked popup is reported, not swallowed', B.D.launch([cpi], 'tony', {}) === false);
}

console.log('\nDebriefs in Orca: tags, cards and the automatic plan (Batch 17)');
{
  const T = (h, m) => () => ({ hh: h, mm: m });
  const cpiA = { kind: 'macro', name: 'November CPI Report', date: '2026-12-18', importance: 'high', category: 'inflation' };
  const claims = { kind: 'macro', name: 'Initial Jobless Claims', date: '2026-12-18', importance: 'low', category: 'jobs' };
  const nvda = { kind: 'earnings', name: 'NVDA Earnings', ticker: 'NVDA', date: '2026-12-18', when: 'amc' };
  const mu = { kind: 'earnings', title: 'MU Earnings', date: '2026-12-18', when: 'amc' };
  const tag = D.tag([cpiA, claims]);
  ok('a tag is the day and one key per event', /^2026-12-18_[a-z0-9]{6}\.[a-z0-9]{6}$/.test(tag), tag);
  ok('…the same in any order, from either page’s copy, and once its date is official', tag === D.tag([claims, { ...cpiA, id: 'x9', name: undefined, title: 'November CPI Report (approx)' }]));
  ok('…an earnings report by its ticker', D.tag(nvda) === D.tag({ kind: 'earnings', title: 'NVDA Earnings', date: '2026-12-18' }));
  ok('…short enough for Orca whatever the day holds', D.tag(Array.from({ length: 60 }, (_, i) => ({ ...cpiA, name: 'Release ' + i }))).length <= 200);
  ok('…and read back', D.tagKeys(tag).length === 2 && D.tagDay(tag) === '2026-12-18' && D.tagKeys('daily').length === 0 && D.tagKeys('').length === 0);
  ok('a debrief is called by what it covers', D.title([nvda, mu]) === 'NVDA, MU earnings' && D.title({ ...cpiA, name: 'PPI (approx)' }) === 'PPI');
  const at = (h) => new Date(Date.UTC(2026, 11, 18, h)).toISOString();
  const run = (id, h, list, status = 'complete') => ({ id, tag: D.tag(list), status, created_at: at(h) });
  const now = Date.UTC(2026, 11, 18, 23);
  ok('a card finds its run, running, done or failed', (() => { const r = D.cardRuns([cpiA, claims], [run('a', 14, [cpiA, claims]), run('b', 15, [cpiA, claims], 'running'), run('n', 16, [nvda])]); return r.done.id === 'a' && r.live.id === 'b' && !r.failed; })());
  ok('…by its tag too', D.cardRuns(tag, [run('a', 14, [cpiA, claims])]).done.id === 'a');
  ok('…a failure counts only while nothing newer worked', D.cardRuns(cpiA, [run('f', 15, [cpiA], 'failed'), run('a', 14, [cpiA])]).failed.id === 'f' && D.cardRuns(cpiA, [run('f', 13, [cpiA], 'failed'), run('a', 14, [cpiA])]).failed === null);
  ok('debriefed again: one entry, the newest', D.current([run('a', 14, [cpiA]), run('b', 15, [cpiA])], now).map((r) => r.id).join() === 'b');
  ok('a card regrouped: the old one leaves once every event has a newer one', D.current([run('old', 14, [cpiA, claims]), run('c', 15, [cpiA])], now).length === 2 && D.current([run('old', 14, [cpiA, claims]), run('c', 15, [cpiA]), run('d', 16, [claims])], now).map((r) => r.id).join() === 'd,c');
  ok('nothing older than a week, nothing unfinished', D.current([{ ...run('w', 14, [cpiA]), created_at: '2026-12-10T14:00:00Z' }, run('l', 15, [claims], 'running')], now).length === 0);
  const ny = (h, m) => D.releaseAt(cpiA, { hh: h, mm: m });
  ok('automatic: 30 minutes after a Med or High release', D.autoAt(cpiA, T(8, 30)) === ny(9, 0));
  ok('…a card with one Low and one High is debriefed whole, after its last', D.autoAt([cpiA, claims], (e) => (e === claims ? { hh: 8, mm: 40 } : { hh: 8, mm: 30 })) === ny(9, 10));
  ok('…a Low one alone is left to ▶, a holiday never', D.autoAt(claims, T(8, 30)) === null && D.autoAt({ kind: 'holiday', date: '2026-12-25', importance: 'high' }, () => null) === null);
  ok('…earnings always, from when the session’s reports are out', D.autoAt([nvda, mu], () => null) === ny(16, 35));
  const cfg = D.normalize(null), P = (list, t, c = cfg) => D.plan(list, T(8, 30), t, c);
  const all = P([nvda, claims, cpiA, mu, { kind: 'holiday', date: '2026-12-18', name: 'x' }], ny(6, 0));
  ok('the plan is the cards, in order, each with its tag, prompt and units', all.length === 2 && all[0].tag === tag && all[0].dueAt === ny(9, 0) && /These 2 releases/.test(all[0].prompt) && all[1].title === 'NVDA, MU earnings' && all[1].units.join() === D.DEFAULT_UNITS.join(), JSON.stringify(all).slice(0, 200));
  ok('…kept three days for a PC that was off, then dropped', P([cpiA], ny(9, 0) + 2 * 864e5).length === 1 && P([cpiA], ny(9, 0) + 4 * 864e5).length === 0);
  ok('…a month ahead at most, and steady through the day', P([cpiA], ny(9, 0) - 40 * 864e5).length === 0 && P([cpiA], ny(9, 0) - 25 * 864e5).length === 1 && JSON.stringify(P([cpiA, nvda], ny(1, 0))) === JSON.stringify(P([cpiA, nvda], ny(18, 0))));
  ok('…the same calendar gives the same plan, whatever its order', JSON.stringify(P([cpiA, claims, nvda], ny(6, 0))) === JSON.stringify(P([nvda, cpiA, claims], ny(6, 0))));
  ok('…empty when switched off, or while the profile is on MAGI', P([cpiA], ny(6, 0), D.normalize({ tony: { auto: false } })).length === 0 && P([cpiA], ny(6, 0), D.normalize({ tony: { engine: 'magi' } })).length === 0);
  ok('Tony is on Orca, Veda on MAGI, until a setting moves one', cfg.tony.engine === 'orca' && cfg.veda.engine === 'magi' && D.normalize({ veda: { engine: 'orca' } }).veda.engine === 'orca');
}

console.log('\nBoth TaskHubs are wired to it');
{
  ok('index.html loads catdebrief.js', /<script src="Shared\/catdebrief\.js"><\/script>/.test(INDEX));
  ok('it listens to the settings doc the module names', INDEX.includes('doc(db, "' + D.DOC + '")') && /A1Debrief\.setConfig\(snap\.exists\(\)/.test(INDEX));
  ok('Tony’s card runs in Orca, never MAGI', /mcRuns\.current\.start\(l,"tony",mcMacroET\)/.test(INDEX) && !/_mcDebrief\(l,"tony"/.test(INDEX));
  ok('…its Show debrief opens TradeHub on that debrief', /'#debrief=' \+ encodeURIComponent\(tag\)/.test(INDEX) && /window\._mcShowDebrief\(d\.tag\)/.test(INDEX));
  ok('Tony’s cards read the calendar’s own clock, as TradeHub’s do', /date:ev\.date,time:ev\.time\|\|null,dateOnly:!!ev\.dateOnly/.test(INDEX));
  ok('Veda’s card launches in Veda’s profile', /window\._mcDebrief\(l,"veda",/.test(INDEX));
  ok('both cards draw the button', /mcDebriefBtn\(e\)/.test(INDEX) && /vdDebriefBtn\(e,false\)/.test(INDEX));
  ok('both keep the fields the prompt needs', (INDEX.match(/ticker:ev\.ticker\|\|null,when:ev\.when\|\|null,epsEst:/g) || []).length === 2);
  ok('a grouped earnings card carries its events', (INDEX.match(/_past:g\.every\(e=>e\._past\),_group:g\}/g) || []).length === 2);
  ok('both TaskHubs draw cards in A1Debrief.groups order', (INDEX.match(/return mcGroupsOf\(mcDay\)\.map\(/g) || []).length === 2
    && (INDEX.match(/function mcGroupsOf\(day\)\{const D=window\.A1Debrief;if\(D&&D\.groups\)return D\.groups\(day,mcMacroET\)/g) || []).length === 2);
  ok('both draw a group of releases as one card with one ▶', /mcDebriefBtn\(\{_group:g\}/.test(INDEX) && /vdDebriefBtn\(\{_group:g\}/.test(INDEX));
  ok('both ask debriefable() which events the ▶ covers', (INDEX.match(/D\.debriefable\(g,mcMacroET\)/g) || []).length === 2);
  ok('both redraw when the grouping window changes', (INDEX.match(/addEventListener\("a1debrief:config",f\)/g) || []).length === 2);
  ok('both re-render when the next one comes due', (INDEX.match(/D\.nextDue\(marketCal,e=>mcMacroET\(e\)\)/g) || []).length === 2);
  ok('the launcher passes the profile through to the module', /D\.launch\(events, profile, \{ macroET: macroET, magiUrl: base \}\)/.test(INDEX));
}

console.log('\nTradeHub edits the same settings');
{
  const M = require('./moved');
  if (!M.has('tradehub.html')) { M.skipNote('tradehub.html'); }
  else {
    const TB = M.read('tradehub.html');
    ok('TradeHub loads catdebrief.js unpinned', /<script src="https:\/\/anthonyn99\.github\.io\/A1\/Shared\/catdebrief\.js"><\/script>/.test(TB));
    ok('a rebuilt calendar keeps the last days for Orca’s schedule, not only what is ahead', /this\.catalysts\(\(_tbCalLastPub&&_tbCalLastPub\.events\)\|\|evt\.future\)/.test(TB));
    ok('and writes the doc index.html reads', TB.includes("'" + D.DOC + "'") || TB.includes('"' + D.DOC + '"'));
    const units = [...TB.matchAll(/\{id:'([a-z-]+)',\s*label:/g)].map((m) => m[1]);
    ok('every default unit is one TradeHub offers', D.DEFAULT_UNITS.every((u) => units.includes(u)), units);
  }
}

console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
