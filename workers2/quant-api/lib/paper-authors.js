// Only the original logged order determines who opened a journal position.
// A subsequent replace or cancel must not relabel an already matched order.
export async function attributePaperFills(db, broker, fills) {
  if (!fills.length) return fills;
  const keysOf = (f) => [f.order, f.client, f.combo].filter(Boolean);
  const ids = JSON.stringify([...new Set(fills.flatMap(keysOf))]);
  const { results = [] } = await db.prepare(
    "SELECT id, alpaca_id, who, at FROM paper_orders WHERE broker = ? AND status != 'refused' AND " +
    "(id IN (SELECT value FROM json_each(?)) OR alpaca_id IN (SELECT value FROM json_each(?))) ORDER BY at, id"
  ).bind(broker, ids, ids).all();
  const byId = new Map();
  for (const r of results) {
    for (const id of [r.id, r.alpaca_id]) if (id && !byId.has(id)) byId.set(id, r);
  }
  return fills.map((f) => {
    const { client, combo, ...fill } = f;
    const first = keysOf(f).map((id) => byId.get(id)).filter(Boolean).sort((a, b) => a.at - b.at)[0];
    return { ...fill, origin: first?.who === 'run' || first?.who === 'neo' ? 'auto' : 'manual' };
  });
}
