// The scanner's ledger (A1-Priv docs/TradeHub/quant/phase-05.md): every
// signal TradeHub Quant made, taken or not, and its grade. All in D1 table
// `signals` (migrations/0005_signals.sql).
//
//   GET  /signals?since=ms&before=ms&status=open|done|all&symbol=X&limit=N
//        → { signals, more }, newest first (default: the last 30 days, all, 500). `before` reads the page older than it
//        (more = the limit was reached). slim=1 (Batch 16 HR7): only what the Scanner learns from, up to SLIM_MAX a call
//   POST /signals { signals: [Signal] }     at most 100 a call; a signal whose id
//        is already stored is left exactly as it is (no write); at most 600 NEW
//        signals stored in any 24 hours
//   POST /grades  { grades: [{ id, status, done, r, taken, triggeredAt, closedAt, mfe, mae, bars, mfe0?, m1?, m3?, m6? }] }
//        (mfe0, Batch 5 D8b: a stopped signal's best excursion before its stop bar; the Scanner's learned levels read it)
//        (horizon 'invest', Phase 7: accumulation tranches, graded at 1, 3 and 6 months)
//        at most 200 a call; a finished grade is never changed again
//
// The page sends at most one batch a minute and only what is new, so a full
// trading day stays far under its budget (phase-05: under 400 rows written).
import { fail, json } from './http.js';
import { symOf, bodyOf } from './charts.js';

export const SIGNALS_PER_CALL = 100, GRADES_PER_CALL = 200, SIGNALS_PER_DAY = 600, LIST_MAX = 1000, SLIM_MAX = 2000;
export const SIGNAL_BYTES = 4000;
const DAY = 86400_000;
const ID_RE = /^s[0-9a-z]{4,16}$/, SETUP_RE = /^[a-z][a-z0-9-]{1,47}$/;   // `hx-…`: one of Helios's strategies (A1-Priv TradeHub/core/helios-setups.js)
const HORIZONS = ['day', 'swing', 'invest'], DIRS = ['long', 'short'], VERDICTS = ['GO', 'WATCH', 'NO-GO'];
const STATUSES = ['open', 'triggered', 'target1', 'target2', 'stopped', 'expired'];
const fin = (x) => (Number.isFinite(x) ? x : null);

/** A row → the signal the page knows: its body, the stored columns and the grade. */
function rowOut(r) {
  let body = {}, grade = {};
  try { body = JSON.parse(r.body) || {}; } catch (e) {}
  try { grade = r.grade ? JSON.parse(r.grade) || {} : {}; } catch (e) {}
  return {
    ...body, ...grade,
    id: r.id, symbol: r.symbol, setup: r.setup, horizon: r.horizon, dir: r.dir, at: r.at, expires: r.expires,
    verdict: r.verdict, score: r.score, regime: r.regime, by: r.by, created: r.created,
    status: r.status, done: !!r.done, r: r.r, taken: r.taken, gradedAt: r.graded_at,
  };
}

/** The learning read (tools/quant-runner.mjs learnStep): 90 days of finished signals without their words. Journal ▸ Edge
 *  matches trades to it too (data/signals.js history: expires, taken). */
const SLIM_COLS = "id, symbol, setup, horizon, dir, at, expires, taken, verdict, status, done, r, by, score, json_extract(body, '$.entry') AS entry, json_extract(body, '$.stop') AS stop, json_extract(body, '$.rr') AS rr, "
  + "json_extract(body, '$.regimeScore') AS regimeScore, json_extract(body, '$.today') AS today, json_extract(body, '$.tape') AS tape, json_extract(body, '$.reviewed') AS reviewed, json_extract(body, '$.helios.hash') AS hx, json_extract(grade, '$.closedAt') AS closedAt, json_extract(grade, '$.mfe') AS mfe, json_extract(grade, '$.mae') AS mae, json_extract(grade, '$.mfe0') AS mfe0";
const parsed = (x) => { try { return x ? JSON.parse(x) : null; } catch (e) { return null; } };
function slimOut(r) {
  const { rr, today, mfe0, tape, reviewed, closedAt, hx, ...rest } = r, t = parsed(today), tp = parsed(tape), rv = parsed(reviewed);
  return { ...rest, done: !!r.done, rr: parsed(rr), ...(mfe0 != null ? { mfe0 } : {}), ...(t ? { today: t } : {}), ...(tp ? { tape: tp } : {}), ...(rv ? { reviewed: rv } : {}), ...(closedAt != null ? { closedAt } : {}), ...(hx ? { hx } : {}) };   // hx: which version of a Helios strategy made it
}

/** GET /signals: one read. */
export async function getSignals(env, url) {
  const q = url.searchParams, now = Date.now();
  const since = Number(q.get('since')) || now - 30 * DAY;
  const status = q.get('status') || 'all';
  if (!['open', 'done', 'all'].includes(status)) throw fail(400, 'status must be open, done or all');
  const slim = q.get('slim') === '1', limit = Math.max(1, Math.min(slim ? SLIM_MAX : LIST_MAX, Number(q.get('limit')) || 500));
  let sql = `SELECT ${slim ? SLIM_COLS : '*'} FROM signals WHERE at >= ?`;
  const args = [since];
  const before = Number(q.get('before'));
  if (before > 0) { sql += ' AND at < ?'; args.push(before); }
  // Written out, not bound: SQLite only uses the small indexes of migration 0020 (signals still open; the invest ones) for a literal.
  if (status !== 'all') sql += status === 'done' ? ' AND done = 1' : ' AND done = 0';
  const horizon = q.get('horizon');
  if (horizon) { if (!HORIZONS.includes(horizon)) throw fail(400, 'horizon must be ' + HORIZONS.join(', ')); sql += ` AND horizon = '${horizon}'`; }
  if (q.get('symbol')) { sql += ' AND symbol = ?'; args.push(symOf(q.get('symbol'))); }
  sql += ' ORDER BY at DESC LIMIT ?';
  args.push(limit);
  const rows = (await env.DB.prepare(sql).bind(...args).all()).results || [];
  return json({ ok: true, signals: rows.map(slim ? slimOut : rowOut), ...(rows.length === limit ? { more: true } : {}) });
}

/** GET /cortex/signals?since&horizons: the open GO and WATCH day, swing and invest signals since `since` (default 5 days), newest first, for
 *  quant-bot's Scanner lanes (it trades them on paper). One read. Never the `hx-` setups: those ARE Helios's strategies, which
 *  it already trades or tests itself, so a lane taking them would double the position. */
export async function cortexSignals(env, url) {
  const now = Date.now(), since = Math.max(Number(url.searchParams.get('since')) || now - 5 * DAY, now - 10 * DAY);
  // `horizons` (comma list; default all three): the bot asks only for the lanes it reads that minute. Before 2026-12-11
  // 'invest' was left out here, so the Invest lane (Batch 7 F4) never saw a tranche.
  const asked = String(url.searchParams.get('horizons') || HORIZONS.join(',')).split(',').map((h) => h.trim()).filter((h) => HORIZONS.includes(h));
  if (!asked.length) return json({ ok: true, signals: [] });
  const rows = (await env.DB.prepare("SELECT * FROM signals WHERE at >= ? AND done = 0 AND verdict IN ('GO','WATCH') AND horizon IN (SELECT value FROM json_each(?)) AND expires > ? AND setup NOT LIKE 'hx-%' ORDER BY at DESC LIMIT 300")
    .bind(since, JSON.stringify([...new Set(asked)]), now).all()).results || [];
  return json({ ok: true, signals: rows.map(rowOut) });
}

/** One signal from the page, checked → the row's values, or a thrown 400. */
export function checkSignal(s) {
  if (!s || typeof s !== 'object') throw fail(400, 'a signal must be an object');
  if (!ID_RE.test(String(s.id || ''))) throw fail(400, 'signal id is not valid');
  const symbol = symOf(s.symbol);
  if (!SETUP_RE.test(String(s.setup || ''))) throw fail(400, 'signal setup is not valid');
  if (!HORIZONS.includes(s.horizon) || !DIRS.includes(s.dir) || !VERDICTS.includes(s.verdict)) throw fail(400, 'signal horizon, dir or verdict is not valid');
  if (!Number.isFinite(s.at) || !Number.isFinite(s.expires) || s.expires <= s.at) throw fail(400, 'signal at and expires must be times, expires after at');
  for (const k of ['entry', 'stop']) if (!(s[k] > 0)) throw fail(400, 'signal ' + k + ' must be a price');
  if (!Array.isArray(s.zone) || s.zone.length !== 2 || !Array.isArray(s.targets) || s.targets.length !== 2) throw fail(400, 'signal needs zone and two targets');
  const { id, symbol: _s, setup, horizon, dir, at, expires, verdict, score, regime, status, done, r, taken, created, ...rest } = s;
  const body = JSON.stringify(rest);
  if (body.length > SIGNAL_BYTES) throw fail(413, 'a signal may be at most ' + SIGNAL_BYTES + ' bytes');
  return { id, symbol, setup, horizon, dir, at, expires, verdict, score: fin(score), regime: regime ? String(regime).slice(0, 40) : null, body };
}

/** POST /signals: one read (today's count) and one batch of inserts. `after`
 *  (Phase 14's alerts) gets the signals that were new, after they are stored. */
export async function postSignals(env, req, after) {
  const b = await bodyOf(req, SIGNALS_PER_CALL * (SIGNAL_BYTES + 400));
  const list = Array.isArray(b && b.signals) ? b.signals : null;
  if (!list || !list.length) throw fail(400, 'signals is empty');
  if (list.length > SIGNALS_PER_CALL) throw fail(400, 'at most ' + SIGNALS_PER_CALL + ' signals a call');
  // One bad or oversized signal is left out and named; the rest of the batch is stored (2027-01-01: it used to refuse all 100).
  const rows = [], skipped = [];
  for (const s of list) { try { rows.push(checkSignal(s)); } catch (e) { if (!rows.length && skipped.length === list.length - 1) throw e; skipped.push({ id: String((s && s.id) || '').slice(0, 20), error: e.message }); } }
  if (skipped.length) console.warn('signals left out:', JSON.stringify(skipped).slice(0, 600));
  const left = skipped.length ? { skipped } : {};
  const by = b.by === 'runner' ? 'runner' : 'page', now = Date.now();
  // Only rows not stored yet count against the cap (a stored id is ignored and writes nothing).
  const have = new Set(((await env.DB.prepare('SELECT id FROM signals WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(rows.map((x) => x.id))).all()).results || []).map((x) => x.id));
  const fresh = rows.filter((x) => !have.has(x.id));
  if (!fresh.length) return json({ ok: true, sent: rows.length, added: 0, ...left });
  // `at >= ?` first, so the count walks the `at` index over the last few days only; `created` has no index, and alone it
  // read the whole table on every post (2026-12-11, D1 rows read). A signal is posted within hours of its bar, so the
  // three-day `at` window holds every row stored in the last 24 hours.
  const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM signals WHERE at >= ? AND created >= ?').bind(now - 3 * DAY, now - DAY).first();
  if (n && n.n + fresh.length > SIGNALS_PER_DAY) throw fail(429, 'at most ' + SIGNALS_PER_DAY + ' signals a day');
  const stmts = fresh.map((x) => env.DB.prepare('INSERT INTO signals (id, symbol, setup, horizon, dir, at, expires, verdict, score, regime, by, created, body) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING')
    .bind(x.id, x.symbol, x.setup, x.horizon, x.dir, x.at, x.expires, x.verdict, x.score, x.regime, by, now, x.body));
  if (env.DB.batch) await env.DB.batch(stmts); else for (const st of stmts) await st.run();
  if (after) {
    const byId = new Map(list.map((x) => [String(x.id), x]));
    await after(fresh.map((x) => { const s = byId.get(x.id) || {}; return { id: x.id, symbol: x.symbol, setup: x.setup, horizon: x.horizon, dir: x.dir, verdict: x.verdict, entry: s.entry, stop: s.stop, ...(s.helios && s.helios.name ? { name: String(s.helios.name).slice(0, 80) } : {}) }; }));
  }
  return json({ ok: true, sent: rows.length, added: fresh.length, ...left });
}

/** POST /grades: one batch of updates; a row already done is not touched.
 *  `after` (Phase 14's alerts) gets the signals Tony TOOK that just hit a
 *  target or their stop (one more read, only when a grade says so). */
export const HIT = ['target1', 'target2', 'stopped'];
export async function postGrades(env, req, after) {
  const b = await bodyOf(req, GRADES_PER_CALL * 600);
  const list = Array.isArray(b && b.grades) ? b.grades : null;
  if (!list || !list.length) throw fail(400, 'grades is empty');
  if (list.length > GRADES_PER_CALL) throw fail(400, 'at most ' + GRADES_PER_CALL + ' grades a call');
  const now = Date.now();
  const stmts = list.map((g) => {
    if (!g || !ID_RE.test(String(g.id || '')) || !STATUSES.includes(g.status)) throw fail(400, 'a grade needs an id and a known status');
    // An invest signal (Phase 7) also carries its return at 1, 3 and 6 months.
    const grade = JSON.stringify({ triggeredAt: fin(g.triggeredAt), closedAt: fin(g.closedAt), mfe: fin(g.mfe), mae: fin(g.mae), bars: fin(g.bars),
      ...(Number.isFinite(g.mfe0) ? { mfe0: g.mfe0 } : {}),
      ...(g.m1 != null || g.m3 != null || g.m6 != null ? { m1: fin(g.m1), m3: fin(g.m3), m6: fin(g.m6) } : {}) });
    const taken = g.taken == null ? null : String(g.taken).slice(0, 64);
    return env.DB.prepare('UPDATE signals SET status = ?, done = ?, r = ?, taken = COALESCE(?, taken), graded_at = ?, grade = ? WHERE id = ? AND done = 0')
      .bind(g.status, g.done ? 1 : 0, fin(g.r), taken, now, grade, g.id);
  });
  // Which hits are news: read before the batch, so a row already at that status is not raised again.
  const hitIds = after ? list.filter((g) => HIT.includes(g.status)).map((g) => String(g.id)) : [];
  const was = hitIds.length ? (await env.DB.prepare('SELECT id, symbol, setup, status, taken, done FROM signals WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(hitIds)).all()).results || [] : [];
  if (env.DB.batch) await env.DB.batch(stmts); else for (const st of stmts) await st.run();
  if (was.length) {
    const g = new Map(list.map((x) => [String(x.id), x]));
    const hits = was.filter((w) => { const x = g.get(w.id); return x && !w.done && w.status !== x.status && (x.taken || w.taken); })
      .map((w) => { const x = g.get(w.id); return { id: w.id, symbol: w.symbol, setup: w.setup, status: x.status, r: fin(x.r) }; });
    if (hits.length) await after(hits);
  }
  return json({ ok: true, graded: list.length });
}
