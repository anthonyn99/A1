/** How long an open position may last, from its own spec: what the page needs to say when it expires (A1-Priv
 *  TradeHub/core/expiry.js does the calendar). `style` and `side` are the order's; a shadow position has only its spec's. */
export function holdOf(raw, { style = null, side = null } = {}) {
  let spec = raw;
  if (typeof raw === 'string') { try { spec = JSON.parse(raw); } catch (e) { return null; } }
  if (!spec || !spec.timeframe) return null;
  const time = ((spec.exit && Array.isArray(spec.exit.any) ? spec.exit.any : [])).find((x) => x && Number.isFinite(x.bars));
  return { tf: spec.timeframe, bars: time ? time.bars : null, style: style || (spec.style === 'scalp' ? 'scalp' : spec.horizon) || null, side: side || spec.side || null,
    ...(time && time.at ? { at: time.at } : {}), ...(spec.flattenBy ? { by: spec.flattenBy } : {}), ...(spec.entryAt ? { entryAt: spec.entryAt } : {}) };
}
