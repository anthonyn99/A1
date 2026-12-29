// The Scanner's record day by day (A1-Priv docs/TradeHub/scanner-debrief.md), D1 only (migrations/0019_signal_days.sql).
//
//   GET /signal-days?since=YYYY-MM-DD   { days: [{ day, horizon, verdict, n, entered, won, net, gross, missed, open, bad }],
//                                         notes: { day: { movers, caught, missed, changes } } }   oldest first (default 400 days)
//   PUT /signal-days { days, notes }    the close job's; a row that did not change is not written
import { fail, json } from './http.js';
import { bodyOf } from './charts.js';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/, HORIZONS = ['day', 'swing', 'invest'], VERDICTS = ['GO', 'WATCH', 'NO-GO'];
const COUNTS = ['n', 'entered', 'won', 'missed', 'open', 'bad'], SUMS = ['net', 'gross'], COLS = ['n', 'entered', 'won', 'net', 'gross', 'missed', 'open', 'bad'];
export const ROWS_MAX = 1500, NOTES_MAX = 120, NOTE_BYTES = 6000;

export async function getSignalDays(env, url) {
  const since = url.searchParams.get('since') || new Date(Date.now() - 400 * 86400_000).toISOString().slice(0, 10);
  if (!DAY_RE.test(since)) throw fail(400, 'since must be a day');
  const [a, b] = await env.DB.batch([
    env.DB.prepare(`SELECT day, horizon, verdict, ${COLS.join(', ')} FROM signal_days WHERE day >= ? ORDER BY day`).bind(since),
    env.DB.prepare('SELECT day, body FROM signal_day_notes WHERE day >= ? ORDER BY day').bind(since)]);
  const notes = {};
  for (const x of b.results || []) { try { notes[x.day] = JSON.parse(x.body); } catch (e) {} }
  return json({ ok: true, days: a.results || [], notes });
}

export async function putSignalDays(env, req) {
  const b = await bodyOf(req, 900_000), days = (b && b.days) || [], notes = Object.entries((b && b.notes) || {}), now = Date.now();
  if (!Array.isArray(days) || days.length > ROWS_MAX || notes.length > NOTES_MAX) throw fail(400, 'too many rows');
  for (const x of days) {
    if (!x || !DAY_RE.test(String(x.day)) || !HORIZONS.includes(x.horizon) || !VERDICTS.includes(x.verdict)) throw fail(400, 'a row needs its day, horizon and verdict');
    if (!COUNTS.every((k) => Number.isInteger(x[k]) && x[k] >= 0) || !SUMS.every((k) => Number.isFinite(x[k]))) throw fail(400, 'a row needs its counts and results');
  }
  for (const [d, n] of notes) if (!DAY_RE.test(d) || !n || typeof n !== 'object' || JSON.stringify(n).length > NOTE_BYTES) throw fail(400, 'a note is not valid');
  const list = [];
  if (days.length) list.push(env.DB.prepare(`INSERT INTO signal_days (day, horizon, verdict, ${COLS.join(', ')}, at) `
    + `SELECT ${['day', 'horizon', 'verdict', ...COLS].map((k) => `json_extract(value, '$.${k}')`).join(', ')}, ? FROM json_each(?) WHERE true `
    + `ON CONFLICT (day, horizon, verdict) DO UPDATE SET ${COLS.map((k) => `${k} = excluded.${k}`).join(', ')}, at = excluded.at `
    + `WHERE ${COLS.map((k) => `signal_days.${k} <> excluded.${k}`).join(' OR ')}`).bind(now, JSON.stringify(days)));
  if (notes.length) list.push(env.DB.prepare("INSERT INTO signal_day_notes (day, body, at) SELECT json_extract(value, '$.day'), json_extract(value, '$.body'), ? FROM json_each(?) WHERE true "
    + 'ON CONFLICT (day) DO UPDATE SET body = excluded.body, at = excluded.at WHERE signal_day_notes.body <> excluded.body').bind(now, JSON.stringify(notes.map(([day, n]) => ({ day, body: JSON.stringify(n) })))));
  const done = list.length ? await env.DB.batch(list) : [];
  return json({ ok: true, sent: days.length, changed: done.reduce((n, x) => n + ((x.meta && x.meta.changes) || 0), 0) });
}
