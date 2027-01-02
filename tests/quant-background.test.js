// TradeHub Batch 31 TH2: the Market background figures, worker side (A1-Priv docs/TradeHub/tax-halts.md;
// workers2/quant-api/lib/background.js). Each source read from its real shape, asked only when it can have something new,
// a failure keeping the last good rows, and nothing read or written on the minutes between.
// Run: node tests/quant-background.test.js
'use strict';
const path = require('path'), fs = require('fs');
const { pathToFileURL } = require('url');
const { DatabaseSync } = require('node:sqlite');
let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra).slice(0, 500) : '')); } };
const QA = path.join(__dirname, '..', 'workers2', 'quant-api'), MIG = path.join(QA, 'migrations');
function realD1() {
  const sql = new DatabaseSync(':memory:'), db = { writes: 0, reads: 0 };
  for (const f of fs.readdirSync(MIG).filter((x) => x.endsWith('.sql')).sort()) sql.exec(fs.readFileSync(path.join(MIG, f), 'utf8'));
  const stmt = (q, a = []) => ({ bind: (...b) => stmt(q, b), async all() { db.reads++; return { results: sql.prepare(q).all(...a).map((r) => ({ ...r })) }; }, async run() { db.writes++; sql.prepare(q).run(...a); } });
  db.prepare = (q) => stmt(q); db.batch = async (l) => { for (const s of l) await s.run(); }; return db;
}
const HOUR = 3_600_000, DAY = 24 * HOUR, ny = (d, h, m = 7) => Date.UTC(...d.split('-').map((x, i) => (i === 1 ? x - 1 : +x)), h + 5, m);   // winter time
const utcDay = (d) => Date.parse(d + 'T05:00:00Z') / 1000;
(async () => {
  const B = await import(pathToFileURL(path.join(QA, 'lib', 'background.js')).href);
  console.log('days and contracts');
  ok('the closing files of January 4 are out that evening, not at noon', B.sessionsBack(ny('2027-01-04', 19), 2).join() === '2027-01-04,2026-12-31' && B.sessionsBack(ny('2027-01-04', 12), 1)[0] === '2026-12-31');
  ok('a weekend and New Year\'s Day are skipped', B.sessionsBack(ny('2027-01-02', 12), 2).join() === '2026-12-31,2026-12-30');
  const list = B.contracts(ny('2027-11-10', 12));
  ok('14 contracts, over the year end, with the exchange\'s month letters', list.length === 14 && list[0].s === 'ZQX27.CBT' && list[0].m === '2027-11' && list[1].s === 'ZQZ27.CBT' && list[2].s === 'ZQF28.CBT' && list[2].m === '2028-01' && list[13].m === '2028-12');

  console.log('\nthe shapes');
  const jan = B.contracts(ny('2027-01-04', 12)), spark = {};
  jan.slice(0, 4).forEach((c, i) => { spark[c.s] = { symbol: c.s, timestamp: ['2026-12-29', '2026-12-30', '2026-12-31'].map(utcDay), close: [95 + i, i === 2 ? null : 95.1 + i, 95.2 + i] }; });
  const sp = B.parseSpark(spark, jan);
  ok('futures: closes by month on shared days, a day without a trade is null', sp.days.join() === '2026-12-29,2026-12-30,2026-12-31' && sp.px['2027-01'].join() === '95,95.1,95.2' && sp.px['2027-03'][1] === null, sp);
  ok('futures: an error page or two contracts alone are refused', B.parseSpark({}, jan) === null && B.parseSpark(null, jan) === null && B.parseSpark({ [jan[0].s]: spark[jan[0].s] }, jan) === null);
  ok('the effective rate, oldest first', JSON.stringify(B.parseEffr({ refRates: [{ effectiveDate: '2026-12-30', percentRate: 4.14, targetRateFrom: 4, targetRateTo: 4.25 }, { effectiveDate: '2026-12-29', percentRate: 4.13, targetRateFrom: 4, targetRateTo: 4.25 }] })) === '[["2026-12-29",4.13,4,4.25],["2026-12-30",4.14,4,4.25]]' && B.parseEffr({}) === null);
  const fomc = { years: { fomc: { 2026: { dates: ['2026-12-09', '2026-10-28'] }, 2027: { dates: ['2027-01-27', '2027-03-17', '2027-04-28', '2027-06-09', '2027-07-28', '2027-09-15'] } } } };
  ok('the Fed\'s dates, in order; a short list is refused', B.parseFomc(fomc)[0] === '2026-10-28' && B.parseFomc({ years: { fomc: { 2027: { dates: ['2027-01-27'] } } } }) === null);
  const csv = (rows) => 'DATE,OPEN,HIGH,LOW,CLOSE\r\n' + Array.from({ length: 900 }, () => '01/02/1990,17.240000,17.240000,17.240000,17.240000').join('\r\n') + '\r\n' + rows.map(([d, c]) => `${d},1.0,1.0,1.0,${c}`).join('\r\n') + '\r\n';
  const c9 = B.parseCboe(csv([['12/30/2026', '14.800000'], ['12/31/2026', '15.280000']])), cv = B.parseCboe(csv([['12/30/2026', '16.820000'], ['12/31/2026', '17.690000']])), c3 = B.parseCboe(csv([['12/31/2026', '19.800000']]));
  ok('Cboe: the last lines, and only the days all three have', c9['2026-12-31'] === 15.28 && JSON.stringify(B.joinVol(c9, cv, c3).at(-1)) === '["2026-12-31",15.28,17.69,19.8]' && !B.joinVol(c9, cv, c3).some((r) => r[0] === '2026-12-30') && B.parseCboe('<html>') === null);
  const pcFile = { ratios: [{ name: 'TOTAL PUT/CALL RATIO', value: '0.95' }, { name: 'INDEX PUT/CALL RATIO', value: '1.15' }, { name: 'EQUITY PUT/CALL RATIO', value: '0.55' }, { name: 'MXEA PUT/CALL RATIO', value: '0.00' }] };
  ok('put/call: total, index, equity', B.parsePc(pcFile).join() === '0.95,1.15,0.55' && B.parsePc({ ratios: [] }) === null);
  const cot = [['2026-12-28', 'E-MINI S&P 500'], ['2026-12-28', 'NASDAQ MINI'], ['2026-12-21', 'E-MINI S&P 500'], ['2026-12-21', 'NASDAQ MINI']].map(([d, n]) => ({ d: d + 'T00:00:00.000', n, ll: '122685', ls: '558609', al: '1137376', ash: '198185', oi: '1874501' }));
  ok('CFTC: two markets, oldest first', B.parseCot(cot).sp.map((r) => r[0]).join() === '2026-12-21,2026-12-28' && B.parseCot(cot).nq[1][2] === 558609 && B.parseCot([]) === null && B.parseCot({ error: true }) === null);

  const au = (term, type, d, re = 'N', tips = 'N', frn = 'N') => `<AuctionCalendarDate>\n<SecurityTermWeekYear>${term}</SecurityTermWeekYear>\n<SecurityType>${type}</SecurityType><ReOpeningIndicator>${re}</ReOpeningIndicator><TIPS>${tips}</TIPS><FloatingRate>${frn}</FloatingRate><AnnouncementDate>2027-01-07</AnnouncementDate><AuctionDate>${d}</AuctionDate></AuctionCalendarDate>`;
  // January 2027 as the Treasury lists it, with a TIPS, a floating-rate note, bills and an empty block among them.
  const auc = '<?xml version="1.0"?><AuctionCalendar>' + [au('10-Year', 'NOTE', '2027-01-12', 'Y'), au('3-Year', 'NOTE', '2027-01-11'), au('30-Year', 'BOND', '2027-01-13', 'Y'), au('20-Year', 'BOND', '2027-01-20', 'Y'), au('10-Year', 'NOTE', '2027-01-21', 'N', 'Y'), au('2-Year', 'NOTE', '2027-01-25'), au('5-Year', 'NOTE', '2027-01-26'), au('2-Year', 'NOTE', '2027-01-27', 'N', 'N', 'Y'), au('7-Year', 'NOTE', '2027-01-28'), au('4-Week', 'BILL', '2027-01-07', ''), '<AuctionCalendarDate></AuctionCalendarDate>'].join('') + '</AuctionCalendar>';
  ok('the Treasury: notes and bonds only, in order, reopenings marked', JSON.stringify(B.parseAuctions(auc)) === '[["2027-01-11",3,0],["2027-01-12",10,1],["2027-01-13",30,1],["2027-01-20",20,1],["2027-01-25",2,0],["2027-01-26",5,0],["2027-01-28",7,0]]', B.parseAuctions(auc));
  ok('...an error page or a nearly empty file is refused', B.parseAuctions('<html>') === null && B.parseAuctions(au('3-Year', 'NOTE', '2027-01-11')) === null);

  console.log('\nthe cron');
  const asked = [], bad = new Set();
  const fetchFn = async (url) => {
    asked.push(url);
    const re = (o) => ({ ok: true, status: 200, json: async () => o, text: async () => o });
    if ([...bad].some((b) => url.includes(b))) return { ok: false, status: 503 };
    if (url.includes('finance.yahoo')) return re(spark);
    if (url.includes('newyorkfed')) return re({ refRates: [{ effectiveDate: '2026-12-30', percentRate: 4.14, targetRateFrom: 4, targetRateTo: 4.25 }] });
    if (url.includes('macro-schedule')) return re(fomc);
    if (url.includes('VIX9D')) return re(csv([['12/31/2026', '15.28']])); if (url.includes('VIX3M')) return re(csv([['12/31/2026', '19.8']])); if (url.includes('VIX_')) return re(csv([['12/31/2026', '17.69']]));
    if (url.includes('cftc')) return re(cot);
    if (url.includes('treasury.gov')) return re(auc);
    if (url.includes('2026-12-30_daily')) return { ok: false, status: 403 };
    if (url.includes('_daily_options')) return re(pcFile);
    throw new Error('unexpected ' + url);
  };
  const env = { DB: realD1() }, t0 = ny('2027-01-04', 10);
  ok('between its two minutes an hour it does nothing at all', (await B.tick(env, t0 + 60_000, { fetchFn })) === null && env.DB.reads === 0);
  let r = await B.tick(env, t0, { fetchFn });
  ok('the first pass reads every source, put/call a few days at a time', r.asked.length === 7 && !Object.keys(r.failed).length && asked.length === 1 + 1 + 1 + 3 + 1 + 1 + B.PC_PER_PASS, [r, asked.length]);
  let have = await B.stored(env);
  ok('...a past day Cboe has no file for (December 30) is not asked for ever', have['mkt:pc'].rows.length === B.PC_PER_PASS - 1 && have['mkt:pc'].none.join() === '2026-12-30', have['mkt:pc']);
  asked.length = 0; r = await B.tick(env, t0 + 30 * 60_000, { fetchFn });
  ok('half an hour later: the futures, and the next put/call days; the rest is not asked', r.asked.join() === 'mkt:ff,mkt:pc' && !asked.some((u) => /2026-12-3[01]_/.test(u)), r);
  for (let i = 2; i < 40; i++) await B.tick(env, t0 + i * 30 * 60_000, { fetchFn });
  have = await B.stored(env);
  const night = ny('2027-01-05', 12);
  ok('the put/call history fills to its length, then only a new day is asked', B.missingPc(have['mkt:pc'], t0 + 39 * 30 * 60_000).length === 0 && have['mkt:pc'].rows.length >= B.KEEP_PC - 2, have['mkt:pc'].rows.length);
  bad.add('finance.yahoo'); const before = (await B.stored(env))['mkt:ff'];
  r = await B.tick(env, night, { fetchFn }); have = await B.stored(env);
  ok('a source that fails keeps its rows and the time they are from, and says so', /503/.test(r.failed['mkt:ff']) && have['mkt:ff'].px['2027-01'].length === 3 && have['mkt:ff'].at === before.at && /503/.test(have['mkt:ff'].err), [r, have['mkt:ff'] && have['mkt:ff'].at, before.at]);
  bad.clear(); await B.tick(env, night + 30 * 60_000, { fetchFn });
  ok('...and recovers', !(await B.stored(env))['mkt:ff'].err);
  ok('the CFTC is asked again once the next report can be out, not before', !B.due(have, ny('2027-01-07', 10)).includes('mkt:cot') && B.due(have, ny('2027-01-08', 16)).includes('mkt:cot'));
  ok('a weekend is quiet: no futures every half hour, no Cboe', (() => { const w = { ...have, 'mkt:ff': { ...have['mkt:ff'], try: ny('2027-01-09', 9) }, 'mkt:vol': { rows: [['2027-01-08', 1, 1, 1]], try: 1 } }; const d = B.due(w, ny('2027-01-09', 12)); return !d.includes('mkt:ff') && !d.includes('mkt:vol'); })());
  const told = Object.fromEntries((await env.DB.prepare('SELECT provider, ok FROM provider_health').all()).results.map((r) => [r.provider, r.ok])), n = (await env.DB.prepare("SELECT SUM(n) n FROM usage WHERE service = 'cboe'").all()).results[0].n;
  ok('every source is reported to Control ▸ Data & AI, with its calls', Object.values(B.SOURCE).every((p) => p in told) && B.IDS.every((id) => B.SOURCE[id]) && n >= 4, JSON.stringify([told, n]));
  const gaps = await B.lastReads(env, [{ provider: 'cboe' }]);
  ok('a source without a health row yet shows its last real read; with one, nothing is added', gaps.length === 5 && gaps.every((g) => g.ok === 1 && g.ok_at > 0) && !gaps.some((g) => g.provider === 'cboe') && (await B.lastReads(env, Object.values(B.SOURCE).map((provider) => ({ provider })))).length === 0, JSON.stringify(gaps));
  const j = await (await B.getBackground(env)).json();
  ok('GET /background: every part with when it was read', j.ok && ['ff', 'effr', 'fomc', 'vol', 'pc', 'cot', 'auc'].every((k) => j[k] && j[k].at > 0 && j[k].rows) && !!j.ff.px, Object.keys(j));
  const M = await import(pathToFileURL(path.join(QA, 'lib', 'macro.js')).href);
  ok('GET /macro and the courier\'s list never see these rows', Object.keys((await (await M.getMacro(env)).json()).series).length === 0);
  const w = fs.readFileSync(path.join(QA, 'worker.js'), 'utf8');
  ok('wired: the cron and the route', /background\.tick\(env, t\)/.test(w) && /p === '\/background'/.test(w));
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
