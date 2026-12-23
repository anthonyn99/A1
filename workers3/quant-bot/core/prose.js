// COPY of A1-Priv TradeHub/core/prose.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// The prose fields of a strategy spec (thesis, invalidation, edge): their limits, and a trim for over-long text.
//   PROSE_MAX            → { thesis: 600, invalidation: 300, edge: 200 } characters
//   clipProse(spec)      → a copy with each over-long field cut at a word, ending in "..."
/** The longest each prose field of a spec may be (characters). */
export const PROSE_MAX = Object.freeze({ thesis: 600, invalidation: 300, edge: 200 });

/** A copy of `spec` with each over-long prose field cut to its limit at a word, ending in "...": a long thesis is
 *  trimmed, never a reason to refuse the strategy (2026-12-23, three Swing ideas died on Dec 21 for their length alone). */
export function clipProse(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return spec;
  let out = spec;
  for (const [k, n] of Object.entries(PROSE_MAX)) {
    const v = spec[k];
    if (typeof v !== 'string' || v.length <= n) continue;
    const cut = v.slice(0, n - 3), at = cut.lastIndexOf(' ');
    out = out === spec ? { ...spec } : out;
    out[k] = (at > n * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:.-]+$/, '') + '...';
  }
  return out;
}
