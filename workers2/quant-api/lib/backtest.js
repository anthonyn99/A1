// Phase 6's routes (A1-Priv docs/TradeHub/quant/phase-06.md): the setups'
// calibration table and saved strategy backtests. All in D1
// (migrations/0006_backtest.sql). Before that migration is applied, every
// read answers empty and every write 503 with what is missing.
//
//   GET  /calibration             { calibration }  the newest table (or null)
//   PUT  /calibration             { calibration }  the weekly backtest's table; the last 12 are kept
//   GET  /backtests               { backtests }    saved runs, newest first, without their curves
//   GET  /backtests/:id           { backtest }     one run, with its curve
import { fail, json } from './http.js';
import { bodyOf } from './charts.js';

export const CAL_BYTES = 400_000, CAL_KEEP = 12, BACKTESTS_MAX = 200;
const RUN_ID_RE = /^b[0-9a-z]{6,20}$/;

/** A D1 error that means "this table is not there yet" (the migration is not applied). */
const noTable = (e) => /no such table/i.test(String((e && e.message) || e));
const notYet = () => fail(503, 'the backtest tables are not there yet (D1 migration 0006_backtest.sql)');
async function guarded(p, empty) {
  try { return await p; } catch (e) { if (noTable(e)) { if (empty !== undefined) return empty; throw notYet(); } throw e; }
}

/** GET /calibration: one read. */
export async function getCalibration(env) {
  const row = await guarded(env.DB.prepare('SELECT at, body FROM calibration ORDER BY at DESC, id DESC LIMIT 1').first(), null);
  let calibration = null;
  if (row) { try { calibration = JSON.parse(row.body); } catch (e) {} }
  return json({ ok: true, calibration, at: row ? row.at : null });
}
/** PUT /calibration { calibration }: one insert, and anything past the newest 12 removed (one batch). */
export async function putCalibration(env, req) {
  const b = await bodyOf(req, CAL_BYTES + 200);
  const c = b && b.calibration;
  if (!c || typeof c !== 'object' || Array.isArray(c) || c.v !== 1 || !c.setups || typeof c.setups !== 'object') throw fail(400, 'calibration needs v 1 and setups');
  const body = JSON.stringify(c), now = Date.now();
  if (body.length > CAL_BYTES) throw fail(413, 'a calibration may be at most ' + CAL_BYTES + ' bytes');
  const stmts = [
    env.DB.prepare('INSERT INTO calibration (at, by, body) VALUES (?, ?, ?)').bind(now, b.by === 'runner' ? 'runner' : 'page', body),
    env.DB.prepare('DELETE FROM calibration WHERE id NOT IN (SELECT id FROM calibration ORDER BY at DESC, id DESC LIMIT ?)').bind(CAL_KEEP),
  ];
  await guarded(env.DB.batch ? env.DB.batch(stmts) : (async () => { for (const s of stmts) await s.run(); })());
  return json({ ok: true, at: now });
}

const runOut = (r, withCurve) => {
  const out = { id: r.id, name: r.name, created: r.created };
  for (const k of ['spec', 'summary', ...(withCurve ? ['curve'] : [])]) { try { out[k] = JSON.parse(r[k]); } catch (e) { out[k] = null; } }
  return out;
};
/** GET /backtests: one read, no curves. */
export async function listBacktests(env) {
  const rows = await guarded(env.DB.prepare('SELECT id, name, created, spec, summary FROM backtests ORDER BY created DESC LIMIT ?').bind(BACKTESTS_MAX).all(), { results: [] });
  return json({ ok: true, backtests: (rows.results || []).map((r) => runOut(r, false)) });
}
/** GET /backtests/:id: one read. */
export async function getBacktest(env, id) {
  if (!RUN_ID_RE.test(id)) throw fail(400, 'not a run id');
  const r = await guarded(env.DB.prepare('SELECT * FROM backtests WHERE id = ?').bind(id).first(), null);
  if (!r) throw fail(404, 'no such run');
  return json({ ok: true, backtest: runOut(r, true) });
}
