// The bot's Desk regime (Batch 5 D4; A1-Priv docs/TradeHub/quant-desk.md): workers3/quant-bot/lib/regime.js and its use
// in lib/paper-tick.js, on a REAL SQLite D1 with every migration. Worked out once a trade date (one SPY read), kept in
// bot_meta and this isolate's memory, posted to the Desk once; a failed read blocks nothing and is not stored; a strategy
// whose `regimes` leave today out opens nothing, while every other strategy and every exit go on.
//
// Run: node tests/quant-bot-regime.test.js
'use strict';
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { DatabaseSync } = require('node:sqlite');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); }
};
const WDIR = path.join(__dirname, '..', 'workers3', 'quant-bot');
function realD1() {
  const sql = new DatabaseSync(':memory:');
  for (const f of fs.readdirSync(path.join(WDIR, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) sql.exec(fs.readFileSync(path.join(WDIR, 'migrations', f), 'utf8'));
  const norm = (v) => (typeof v === 'boolean' ? (v ? 1 : 0) : v === undefined ? null : v);
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a.map(norm)),
    async first() { const r = sql.prepare(q).get(...args); return r ? { ...r } : null; },
    async all() { return { results: sql.prepare(q).all(...args).map((r) => ({ ...r })) }; },
    async run() { const r = sql.prepare(q).run(...args); return { meta: { changes: r.changes } }; },
  });
  return { sql, prepare: (q) => stmt(q), batch: async (list) => { for (const s of list) await s.run(); } };
}

// 260 calm rising days of SPY as Alpaca arrays [t, o, h, l, c, v], ending the day before `now`.
const now = Date.parse('2026-12-08T15:00:00Z'), DAY = 86_400_000;
const spy = [];
let px = 400;
for (let i = 260; i >= 1; i--) { px *= 1.001 + (i % 2 ? 0.002 : -0.002); spy.push([now - i * DAY - 6 * 3_600_000, px, px * 1.002, px * 0.998, px, 1e6]); }

(async () => {
  const R = await import(pathToFileURL(path.join(WDIR, 'lib', 'regime.js')).href);
  const env = { DB: realD1() };
  let reads = 0;
  const broker = { async bars(syms, tf) { reads++; return { SPY: tf === '1d' ? spy : [] }; } };

  const a = await R.todayRegime(env, '2026-12-08', now, { broker });
  ok('today is labelled from SPY\'s daily bars', a.label === 'trend-up' && a.date === '2026-12-08', JSON.stringify(a));
  const meta = env.DB.sql.prepare("SELECT v FROM bot_meta WHERE k = 'desk:regime'").get();
  ok('stored in bot_meta for the date', meta && JSON.parse(meta.v).label === 'trend-up');
  const brain = env.DB.sql.prepare("SELECT * FROM brain WHERE kind = 'regime'").all();
  const agent = env.DB.sql.prepare("SELECT * FROM desk_agents WHERE id = 'regime'").get();
  ok('the Desk hears it once: Regime\'s line and a brain entry for the date', brain.length === 1 && brain[0].id === 'regime:2026-12-08' && agent && /a rising market/.test(agent.last_msg), agent && agent.last_msg);
  await R.todayRegime(env, '2026-12-08', now + 60_000, { broker });
  ok('later ticks read memory, not SPY', reads === 1);
  R.resetRegimeMemo();
  await R.todayRegime(env, '2026-12-08', now + 120_000, { broker });
  ok('a new isolate reads bot_meta, not SPY', reads === 1);
  await R.todayRegime(env, '2026-12-09', now + DAY, { broker });
  ok('a new date reads SPY again', reads === 2);

  const env2 = { DB: realD1() };
  R.resetRegimeMemo();
  const bad = await R.todayRegime(env2, '2026-12-08', now, { broker: { async bars() { throw new Error('alpaca down'); } } });
  ok('a failed read blocks nothing and stores nothing', bad.label === null && !env2.DB.sql.prepare("SELECT v FROM bot_meta WHERE k = 'desk:regime'").get());
  let tries = 0;
  const flaky = { async bars() { tries++; return { SPY: spy }; } };
  await R.todayRegime(env2, '2026-12-08', now + 60_000, { broker: flaky });
  ok('the same isolate does not retry within 15 minutes of a failure', tries === 0);
  const back = await R.todayRegime(env2, '2026-12-08', now + 16 * 60_000, { broker: flaky });
  ok('it retries after 15 minutes and recovers', tries === 1 && back.label === 'trend-up');

  // paper-tick: a strategy outside today's regime is not inspected for entries; the rest are, and held positions keep exits.
  const T = await import(pathToFileURL(path.join(WDIR, 'lib', 'paper-tick.js')).href);
  const D = await import(pathToFileURL(path.join(WDIR, 'core', 'desk-regime.js')).href);
  ok('regimeAllows in the bot is the core rule', D.regimeAllows({ regimes: ['chop'] }, 'trend-up') === false && D.regimeAllows({}, 'trend-up'));
  const src = fs.readFileSync(path.join(WDIR, 'lib', 'paper-tick.js'), 'utf8');
  // 2026-12-09: a Day or Scalp strategy outside the regime stays in; candidate() opens it only when the session backs it.
  ok('paper-tick inspects entries for strategies today\'s regime allows, plus Day/Scalp the session may open', /entryRows = active\.filter\(\(row\) => \(regimeAllows\(row\.spec, regime\.label\) \|\| tapeCanLift\(row\.spec\)\)( && [^\n]*)?\);/.test(src)
    && src.includes('const entrySession = { ...session, regime: regime.label || null, tape: read ? read.tape : null, fundTapes: read ? read.fundTapes : {} };')
    && /todayTape\(env, now, session, \{ broker, cache, regime: regime\.label, symbols: /.test(src)
    && /packsOf\(groups, entryRows, held, entrySession\)\.map\(\(\[group, pack, own\]\) => inspect\(group, pack, now, entrySession, own\)\)/.test(src) && typeof T.runPaper === 'function');
  ok('held positions still reach the shards for exits (held is passed whole)', /shardsFor\(active, held\)/.test(src));

  console.log(`\nquant-bot-regime: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
