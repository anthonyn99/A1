// Only the original logged order determines who opened a journal position.
// A subsequent replace or cancel must not relabel an already matched order.
export async function attributePaperFills(db, broker, fills) {
  if (!fills.length) return fills;
  const keysOf = (f) => [f.order, f.client, f.combo].filter(Boolean);
  const ids = JSON.stringify([...new Set(fills.flatMap(keysOf))]);
  const { results = [] } = await db.prepare(
    "SELECT id, alpaca_id, who, reason FROM paper_orders WHERE broker = ? AND status != 'refused' AND " +
    "(id IN (SELECT value FROM json_each(?)) OR alpaca_id IN (SELECT value FROM json_each(?))) ORDER BY at"
  ).bind(broker, ids, ids).all();
  const byId = new Map();
  for (const r of results) {
    const origin = r.who === 'run' || r.who === 'neo' ? 'auto' : 'manual';
    for (const id of [r.id, r.alpaca_id]) if (id && !byId.has(id)) byId.set(id, origin);
  }
  return fills.map((f) => {
    const { client, combo, ...fill } = f;
    return { ...fill, origin: keysOf(f).map((id) => byId.get(id)).find(Boolean) || 'manual' };
  });
}
