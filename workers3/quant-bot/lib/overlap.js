// Batch 22 HE5 (A1-Priv docs/TradeHub/helios-evidence.md): how alike the watchlist's stocks move, one table a session, built by
// the PC (A1-Priv tools/strat/evidence.mjs sendOverlap). The page and Iris read it; no order does.
//   GET /overlap           { ok, table: core/overlap.js table | null }
//   PUT /overlap { table } replaces it; an older day never replaces a newer one
import { json } from './lab.js';
import { tableFault } from '../core/overlap.js';

export async function getOverlap({ DB }) {
  const row = await DB.prepare('SELECT body FROM bot_overlap WHERE id = 1').first();
  return json({ ok: true, table: row ? JSON.parse(row.body) : null });
}

export async function putOverlap({ DB }, b, now = Date.now()) {
  const t = b && b.table, why = tableFault(t);
  if (why || Date.parse(t.day) > now + 86_400_000) return json({ ok: false, error: 'not an overlap table: ' + (why || 'a day ahead') }, 400);
  const { day, days, syms, beta, sd, corr } = t;
  await DB.prepare('INSERT INTO bot_overlap (id, day, body) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET day = excluded.day, body = excluded.body WHERE excluded.day >= bot_overlap.day')
    .bind(day, JSON.stringify({ day, days: Number(days) || null, syms, beta, sd, corr })).run();
  return json({ ok: true, day, n: syms.length });
}
