// Claude's F / SOFI order tests of November 23, 2026, on Alpaca paper and Webull's sandbox. Neither broker can delete a
// fill or an order, so TradeHub leaves them out of every list it reads (Tony, 2026-12-18).
const TEST_FROM = Date.parse('2026-11-23T16:28:54Z'), TEST_TO = Date.parse('2026-11-23T16:50:00Z');
export function isTestTrade(symbol, at) {
  const t = typeof at === 'number' ? at : Date.parse(at);
  return (symbol === 'F' || symbol === 'SOFI') && t >= TEST_FROM && t < TEST_TO;
}
/** Alpaca calls a short sale `sell_short`; everywhere else in TradeHub it is a sell with nothing held. */
export const sideOf = (s) => (s === 'sell_short' ? 'sell' : s);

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
