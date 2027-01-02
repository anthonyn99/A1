// TradeHub Batch 31 TH1: trading halts, worker side (A1-Priv docs/TradeHub/tax-halts.md; workers2/quant-api/lib/halts.js).
// Nasdaq's feed and NYSE's file read into the same rows; a held or watched stock halted → one alert, its resume time →
// one more; the first run only learns; a quiet minute writes nothing; a broken, old or unreachable feed changes nothing.
//
// Run: node tests/quant-halts.test.js
'use strict';
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { DatabaseSync } = require('node:sqlite');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra).slice(0, 500) : '')); }
};
const QA = path.join(__dirname, '..', 'workers2', 'quant-api'), MIG = path.join(QA, 'migrations');
function realD1() {
  const sql = new DatabaseSync(':memory:');
  for (const f of fs.readdirSync(MIG).filter((x) => x.endsWith('.sql')).sort()) sql.exec(fs.readFileSync(path.join(MIG, f), 'utf8'));
  const norm = (v) => (typeof v === 'boolean' ? (v ? 1 : 0) : v === undefined ? null : v);
  const db = { sql, writes: 0 };
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a.map(norm)),
    async first() { const r = sql.prepare(q).get(...args); return r ? { ...r } : null; },
    async all() { return { results: sql.prepare(q).all(...args).map((r) => ({ ...r })) }; },
    async run() { db.writes++; const r = sql.prepare(q).run(...args); return { meta: { changes: r.changes } }; },
  });
  db.prepare = (q) => stmt(q);
  db.batch = async (list) => { for (const s of list) await s.run(); return []; };
  return db;
}
const MIN = 60_000, T0 = Date.UTC(2027, 0, 4, 15, 12);   // Monday, January 4, 2027, 10:12 AM New York, 8:12 AM Denver

// The feed as Nasdaq writes it (tags, empty elements, and the description that repeats it all), saved January 1, 2027.
const item = ({ s, n = s + ' Cmn', d = '01/04/2027', t, code = 'T1', rd = '', rt = '' }) => `<item>
      <title>${s}</title>
      <pubDate>Mon, 04 Jan 2027 05:00:00 GMT</pubDate>
      <ndaq:HaltDate>${d}</ndaq:HaltDate>
      <ndaq:HaltTime>${t}</ndaq:HaltTime>
      <ndaq:IssueSymbol>${s}</ndaq:IssueSymbol>
      <ndaq:IssueName>${n}</ndaq:IssueName>
      <ndaq:Market>NASDAQ</ndaq:Market>
      <ndaq:ReasonCode>${code}</ndaq:ReasonCode>
      <ndaq:PauseThresholdPrice />
      ${rd ? `<ndaq:ResumptionDate>${rd}</ndaq:ResumptionDate>` : '<ndaq:ResumptionDate />'}
      <ndaq:ResumptionQuoteTime />
      ${rt ? `<ndaq:ResumptionTradeTime>${rt}</ndaq:ResumptionTradeTime>` : '<ndaq:ResumptionTradeTime />'}
      <description><![CDATA[<table><tr><td>${s}</td><td>23:59:59</td></tr></table>]]></description>
    </item>`;
const rss = (now, ...items) => `\uFEFF<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:ndaq="http://www.nasdaqtrader.com/"><channel><title>NASDAQTrader.com</title><pubDate>${new Date(now).toUTCString()}</pubDate><ttl>1</ttl><ndaq:numItems>${items.length}</ndaq:numItems>${items.map(item).join('')}</channel></rss>`;
const CSV = 'Halt Date,Halt Time,Symbol,Name,Exchange,Reason,Resume Date,NYSE Resume Time\r\n2027-01-04,10:12:04,NVDA,NVIDIA Corp,Nasdaq,News Pending,,\r\n2027-01-04,09:40:11,BRK B,"Berkshire, Inc ""B""",NYSE,LULD pause,2027-01-04,09:45:11\r\n';

(async () => {
  const H = await import(pathToFileURL(path.join(QA, 'lib', 'halts.js')).href);
  const A = await import(pathToFileURL(path.join(QA, 'lib', 'alerts.js')).href);

  console.log('\nTimes and words');
  ok('New York winter time: 10:12:04 on January 4 = 15:12:04 UTC', H.nyMs('01/04/2027', '10:12:04.560') === Date.UTC(2027, 0, 4, 15, 12, 4));
  ok('New York summer time: 10:12 on July 6 = 14:12 UTC', H.nyMs('2027-07-06', '10:12') === Date.UTC(2027, 6, 6, 14, 12));
  ok('the days the clocks change: March 14 and November 7, 2027, at 10:00', H.nyMs('03/14/2027', '10:00:00') === Date.UTC(2027, 2, 14, 14) && H.nyMs('11/07/2027', '10:00:00') === Date.UTC(2027, 10, 7, 15));
  ok('nothing, half a time or nonsense is no time', [['', ''], ['01/04/2027', ''], ['', '10:00'], ['13/40/2027', '10:00'], ['01/04/2027', '25:00']].every(([d, t]) => H.nyMs(d, t) === null));
  ok('every code has plain words; an unknown one still says something', Object.values(H.REASONS).every((w) => /^[A-Za-z]/.test(w) && w.length < 45) && H.reasonOf('LUDP') === 'volatility pause' && H.reasonOf('zz9') === 'halted by the exchange' && H.reasonOf('') === 'halted by the exchange' && H.reasonOf('News Pending') === 'news pending');

  console.log('\nThe two feeds');
  const two = H.parseNasdaq(rss(T0, { s: 'NVDA', t: '10:12:04.560', n: 'NVIDIA &amp; Co' }, { s: 'AMD', t: '09:40:11.000', code: 'LUDP', rd: '01/04/2027', rt: '09:45:11' }), T0);
  ok('Nasdaq: ticker, name, time, reason; no resume time is null; the description is never read', two.length === 2 && two[0].s === 'NVDA' && two[0].n === 'NVIDIA & Co' && two[0].at === H.nyMs('01/04/2027', '10:12:04') && two[0].resume === null && two[1].resume === H.nyMs('01/04/2027', '09:45:11'), two);
  ok('an empty feed is a real answer (no halts), not a failure', Array.isArray(H.parseNasdaq(rss(T0), T0)) && H.parseNasdaq(rss(T0), T0).length === 0);
  ok('an error page, a cut-off feed, or one made over 30 minutes ago is refused', [`<html>busy</html>`, rss(T0).slice(0, 200), '', rss(T0 - 31 * MIN)].every((x) => H.parseNasdaq(x, T0) === null));
  ok('a bad row is skipped, the rest kept', H.parseNasdaq(rss(T0, { s: '<b>', t: '10:00' }, { s: 'MU', t: 'soon' }, { s: 'TSLA', t: '10:00:00' }), T0).map((r) => r.s).join() === 'TSLA');
  const ny = H.parseNyse(CSV);
  ok('NYSE: the same rows, a quoted name with a comma, a space in the ticker', ny.length === 2 && ny[0].s === 'NVDA' && H.keyOf(ny[0]) === H.keyOf(two[0]) && ny[1].s === 'BRK.B' && ny[1].n === 'Berkshire, Inc "B"' && ny[1].resume === H.nyMs('01/04/2027', '09:45:11'), ny);
  ok('NYSE: anything else is refused', H.parseNyse('<html>') === null && H.parseNyse('') === null);

  console.log('\nWhat is halted now');
  {
    const FRI = H.nyMs('01/08/2027', '15:50:00'), MON = H.nyMs('01/11/2027', '09:45:00'), h = { s: 'NVDA', at: FRI, code: 'T1', resume: MON };
    const a = H.wordsOf(h, 'resume', FRI + MIN, 'America/Denver'), b = H.wordsOf(h, 'resume', MON + MIN, 'America/Denver');
    ok('a halt over a weekend names the day (2027-01-02)', a.title === 'NVDA resumes Monday at 7:45 AM' && /halted at 1:50 PM$/.test(a.body) && /halted Friday at 1:50 PM, resumed at 7:45 AM$/.test(b.body), [a, b]);
  }
  const act = H.activeOf([...two, { s: 'MU', at: T0 - 9 * MIN, code: 'LUDP', resume: T0 + 2 * MIN }, { s: 'AMD', at: T0 - 90 * MIN, code: 'T1', resume: null }], T0 + MIN);
  ok('no resume time = on; a future one = on until then; one that passed = over, even with an older open row', Object.keys(act).sort().join() === 'MU,NVDA' && act.NVDA.why === 'news pending', act);
  ok('...and it ends by the clock, with no new read', !H.activeOf([{ s: 'MU', at: T0, code: 'LUDP', resume: T0 + 2 * MIN }], T0 + 2 * MIN).MU);

  console.log('\nThe watch');
  const mk = (seed = {}) => { const DB = realD1(); for (const [k, v] of Object.entries({ watchlist: ['NVDA', 'AMD', 'BRK-B'], alert_held: ['MU'], ...seed })) DB.sql.prepare('INSERT OR REPLACE INTO meta (k, v, at) VALUES (?, ?, 1)').run(k, JSON.stringify(v)); return { DB }; };
  const world = { feed: null, csv: null, calls: [] }, sent = [];
  const fetchFn = async (u) => { world.calls.push(u); const b = u === H.NASDAQ_URL ? world.feed : world.csv; if (b === 'throw') throw new Error('network'); return b == null ? { ok: false, status: 503, text: async () => '' } : { ok: true, status: 200, text: async () => b }; };
  const send = async (env, m) => { sent.push(m); return { ok: true, devices: ['PC'] }; };
  const run = (env, at) => { world.calls = []; return H.watch(env, at, { send, fetchFn }); };
  const stored = (env) => { const r = env.DB.sql.prepare("SELECT v FROM meta WHERE k = 'halts'").get(); return r ? JSON.parse(r.v) : null; };

  let env = mk();
  world.feed = rss(T0, { s: 'AMD', t: '09:40:11', code: 'T1' });
  let r = await run(env, T0);
  ok('the first run learns what is there and alerts nothing', r.learned && !r.fired.length && !sent.length && stored(env).list.length === 1, r);
  env.DB.writes = 0; world.feed = rss(T0 + MIN, { s: 'AMD', t: '09:40:11', code: 'T1' });
  r = await run(env, T0 + MIN);
  ok('a quiet minute: one request, no write', !r.changed && env.DB.writes === 0 && world.calls.length === 1, { r, w: env.DB.writes });
  const day = [{ s: 'NVDA', t: '10:12:04.560' }, { s: 'ZZZZ', t: '10:12:30', code: 'LUDP' }, { s: 'AMD', t: '09:40:11', code: 'T1' }];
  world.feed = rss(T0 + 2 * MIN, ...day);
  r = await run(env, T0 + 2 * MIN);
  ok('NVDA halted → one alert in his own time (8:12 AM Denver); a stock that is not his: none', sent.length === 1 && sent[0].title === 'NVDA halted: news pending' && /Halted at 8:12 AM · no resume time yet/.test(sent[0].body) && /#alert=chart:NVDA$/.test(sent[0].url), sent);
  await run(env, T0 + 3 * MIN);
  ok('the same halt again: nothing', sent.length === 1);
  day[0] = { s: 'NVDA', t: '10:12:04.560', code: 'T3', rd: '01/04/2027', rt: '10:45:00' }; world.feed = rss(T0 + 9 * MIN, ...day);
  await run(env, T0 + 9 * MIN);
  ok('a resume time posted (the code changed too) → "NVDA resumes at 8:45 AM", once', sent.length === 2 && sent[1].title === 'NVDA resumes at 8:45 AM' && sent[1].tag !== sent[0].tag, sent.slice(1));
  ok('...and the learned AMD halt tells its resume as well', (day[2] = { s: 'AMD', t: '09:40:11', code: 'T3', rd: '01/04/2027', rt: '10:20:00' }, world.feed = rss(T0 + 10 * MIN, ...day), await run(env, T0 + 10 * MIN), sent.length === 3 && sent[2].title === 'AMD is trading again'), sent[2]);
  world.feed = rss(T0 + 60 * MIN, { s: 'NVDA', t: '11:05:00', code: 'LUDP', rd: '01/04/2027', rt: '11:10:00' }, ...day);
  await run(env, T0 + 54 * MIN);
  ok('a second halt the same day is a new alert; seen with its resume time it is one alert, not two', sent.length === 4 && sent[3].title === 'NVDA halted: volatility pause' && sent[3].body === 'Halted at 9:05 AM · resumes at 9:10 AM', sent.slice(3));
  const before = env.DB.sql.prepare("SELECT v FROM meta WHERE k = 'halts'").get().v;
  for (const [what, feed, csv] of [['both down', null, null], ['the network failing', 'throw', 'throw'], ['an error page', '<html>', '<html>']]) {
    world.feed = feed; world.csv = csv; r = await run(env, T0 + 55 * MIN);
    ok(what + ': an error in words, the last list kept, no alert', !!r.error && env.DB.sql.prepare("SELECT v FROM meta WHERE k = 'halts'").get().v === before && sent.length === 4, r);
  }
  world.feed = null; world.csv = CSV; r = await run(env, T0 + 56 * MIN);
  ok('Nasdaq down: NYSE\'s file answers, and a halt already told is not told again', r.from === 'nyse' && !sent.slice(4).some((m) => /NVDA/.test(m.title)), { r, sent: sent.slice(4) });
  const health = Object.fromEntries(env.DB.sql.prepare("SELECT provider, ok FROM provider_health WHERE provider LIKE '%-halts'").all().map((h) => [h.provider, h.ok]));
  ok('...and Control ▸ Data & AI is told which of the two answered', health['nasdaq-halts'] === 0 && health['nyse-halts'] === 1, health);

  sent.length = 0; env = mk({ alert_cfg: { kinds: { halt: false } } });
  world.feed = rss(T0, { s: 'NVDA', t: '10:12:04' }); await run(env, T0); await run(env, T0 + MIN);
  ok('switched off: no alert, but the halt is still known for the labels', !sent.length && (await H.currentHalts(env, T0 + MIN)).NVDA.why === 'news pending');
  env.DB.sql.prepare("UPDATE meta SET v = '{}' WHERE k = 'alert_cfg'").run();
  await run(env, T0 + 2 * MIN); ok('switched on again: the old halt is learned, not sent late', !sent.length);
  world.feed = rss(T0 + 3 * MIN, { s: 'MU', t: '10:14:30' }, { s: 'NVDA', t: '10:12:04' }, { s: 'BRK.B', t: '10:14:40' }); await run(env, T0 + 3 * MIN);
  ok('...a new one is sent: a ticker he holds, and BRK-B watched as BRK.B', sent.map((m) => m.title.split(' ')[0]).sort().join() === 'BRK.B,MU', sent.map((m) => m.title));
  ok('the bell has them as kind `halt`', env.DB.sql.prepare("SELECT COUNT(*) n FROM alert_fires WHERE kind = 'halt'").get().n === 2);

  sent.length = 0; env = mk({ alert_cfg: { mute: { NVDA: 0 } } });
  world.feed = rss(T0); await run(env, T0); world.feed = rss(T0 + MIN, { s: 'NVDA', t: '10:12:04' }); await run(env, T0 + MIN);
  ok('a muted ticker is listed in the bell, never pushed', !sent.length && env.DB.sql.prepare('SELECT why FROM alert_fires').get().why === 'muted');
  env = mk(); world.feed = rss(T0); await run(env, T0);
  const bad = H.watch(env, T0 + MIN, { send: async () => { throw new Error('push broke'); }, fetchFn: async (u) => ({ ok: true, text: async () => rss(T0 + MIN, { s: 'NVDA', t: '10:12:04' }) }) });
  ok('a run that breaks while sending does not mark the halt as told', await bad.then(() => false, () => true) && !stored(env).keys.length, stored(env));

  console.log('\nRoutes and the page\'s half');
  const src = fs.readFileSync(path.join(QA, 'worker.js'), 'utf8');
  ok('the cron runs it only inside a session, beside the order watch', src.indexOf('halts.watch(env, t)') > src.indexOf('if (!alerts.inSession(t))') && /'\/alerts\/halts-check'/.test(src));
  ok('`halt` is a kind: on, pushed before and after hours too, no TaskHub card, one in "every kind once"', A.KINDS.includes('halt') && A.DEFAULT_CFG.kinds.halt && !A.DEFAULT_CFG.marketOnly.halt && !A.DEFAULT_CFG.cards.halt && A.TEST_KINDS.filter((t) => t.kind === 'halt').length === 1 && A.standingRules(A.configOf({}), [], ['halt']).length === 1);
  env = mk(); env.DB.sql.prepare("INSERT OR REPLACE INTO meta (k, v, at) VALUES ('halts', ?, 1)").run(JSON.stringify({ list: [{ s: 'NVDA', n: '', at: Date.now() - MIN, code: 'T1', resume: null }], keys: [] }));
  const f = await (await A.getFires(env, new URL('https://x/alerts/fires?limit=5'))).json();
  ok('the bell\'s check carries the halts on now', f.ok && f.halts.NVDA.why === 'news pending', f);
  const put = (body) => A.putCatalysts(env, new Request('https://x/', { method: 'PUT', body: JSON.stringify(body) }));
  await put({ items: [], held: ['mu', 'MU', 'bad ticker!', 'AAPL'] });
  ok('the page\'s held tickers are kept, cleaned', env.DB.sql.prepare("SELECT v FROM meta WHERE k = 'alert_held'").get().v === '["MU","AAPL"]');
  await put({ items: [] });
  ok('an older page that sends no held list leaves it alone', env.DB.sql.prepare("SELECT v FROM meta WHERE k = 'alert_held'").get().v === '["MU","AAPL"]');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
