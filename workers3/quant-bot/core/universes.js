// COPY of A1-Priv TradeHub/core/universes.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// The Market tab's universes (Quant refinements R5, docs/TradeHub/quant/r1-05.md):
// what Regime, Breadth and Days like today can be measured on, and the Streaks
// card's sections. Pure data and lookups; the members come from
// universe-members.js (generated) and universe.js (the S&P 100, the sector funds).
//
// A universe = { id, name, bench, members, about }:
//   bench    the fund whose trend the regime reads and whose moves "Days like
//            today" reports (SPY for the S&P 100, QQQ for the Nasdaq 100, ...)
//   members  the stocks breadth counts
// The VIX and the credit spread are market-wide: every universe's regime uses
// the same two, and the card says so.
import { BREADTH, SECTORS, SECTOR_OF, universe, snapshotLists } from './universe.js';
import { SP500_BY_SECTOR, NDX, SEMIS } from './universe-members.js';

export const DEFAULT_UNIVERSE = 'sp100', MINE = 'mine', MINE_NAME = 'TradeHub';   // the id stays 'mine' (saved picks and snapshots hold it); Tony 2026-12-29: the watchlist is called TradeHub, never "Mine"
export const MINE_MAX = 40;   // the followed list is capped at 40 (R2), so is this universe

const split = (s) => s.split(' ').filter(Boolean);

export const INDEX_GROUP = 'Indexes', SECTOR_GROUP = 'S&P 500 sectors';

/** Every universe the picker offers, in its order (the TradeHub watchlist is added per page: universeById).
 *  `group` = the picker's heading; `rot: 'members'` = Rotation draws its own stocks against its fund
 *  (R6), else the sector funds against SPY. */
export const UNIVERSES = [
  { id: 'sp100', name: 'S&P 100', bench: 'SPY', members: BREADTH, about: 'the 100 largest US companies', group: INDEX_GROUP },
  { id: 'ndx', name: 'Nasdaq 100', bench: 'QQQ', members: NDX, about: 'the 100 largest Nasdaq companies', group: INDEX_GROUP },
  { id: 'semis', name: 'Semis', bench: 'SOXX', members: SEMIS, about: 'chip makers and chip equipment (SOXX-style)', group: INDEX_GROUP, rot: 'members' },
  ...SECTORS.filter((s) => SP500_BY_SECTOR[s.sym]).map((s) => ({
    id: s.sym, name: s.name, bench: s.sym, members: split(SP500_BY_SECTOR[s.sym]), about: `the S&P 500's ${s.name} stocks`, group: SECTOR_GROUP, rot: 'members',
  })),
];
const BY_ID = new Map(UNIVERSES.map((u) => [u.id, u]));
/** The universes the compact regime row always shows (the picked one is added). */
export const ROW_IDS = ['sp100', 'ndx', 'semis', 'mine'];

/** A plain stock symbol (no index '^', no future '=F', no crypto pair): what breadth can count. */
export const isStock = (s) => /^[A-Z][A-Z0-9.\-]{0,9}$/.test(String(s || '')) && !/USD$|USDT$/.test(String(s));

/** True when `sym` is the fund of an index or sector the picker offers: what the TradeHub watchlist's trend may follow. */
export const benchOk = (sym) => UNIVERSES.some((u) => u.bench === sym);
/** The followed watchlist as a universe: its tickers, measured against `bench`, the fund of the index or sector picked
 *  last (Tony 2026-12-11: it followed SPY only; now the S&P 100's SPY until another is picked). */
export function mineOf(watchlist = [], bench = 'SPY') {
  const members = [...new Set((watchlist || []).map((s) => String(s).toUpperCase()).filter(isStock))].slice(0, MINE_MAX);
  return { id: MINE, name: MINE_NAME, bench: benchOk(bench) ? bench : 'SPY', members, about: '' };
}

/** The universe `id` (the TradeHub watchlist from `watchlist`, its trend `mineBench`'s), or the default one for an unknown id. */
export function universeById(id, watchlist = [], mineBench) {
  if (id === MINE) return mineOf(watchlist, mineBench);
  return BY_ID.get(id) || BY_ID.get(DEFAULT_UNIVERSE);
}
/** True when `id` is a universe the picker offers. */
export const knownUniverse = (id) => id === MINE || BY_ID.has(id);

/** The picker's choices → [{ id, name, group }]. */
export function pickerChoices() {
  return [
    ...[INDEX_GROUP, SECTOR_GROUP].flatMap((g) => UNIVERSES.filter((u) => u.group === g).map((u) => ({ id: u.id, name: u.name, group: g }))),
    { id: MINE, name: MINE_NAME, group: 'Watchlist' },
  ];
}

/** One line saying what a universe is: "Semis: 25 tickers (…), trend of SOXX"; TradeHub has no "(…)". */
export function describe(u, have) {
  const n = Number.isFinite(have) && have !== u.members.length ? `${have} of ${u.members.length}` : String(u.members.length);
  return `${u.name}: ${n} tickers${u.about ? ` (${u.about})` : ''}, trend of ${u.bench}`;
}

/** Each S&P 500 stock's sector fund, for stocks universe.js does not list. */
const SECTOR_500 = (() => {
  const out = {};
  for (const [etf, list] of Object.entries(SP500_BY_SECTOR)) for (const s of split(list)) out[s] = etf;
  return out;
})();
/** A stock's sector fund (universe.js first, so chip stocks are SOXX), or null. */
export const sectorOf = (sym) => SECTOR_OF[sym] || SECTOR_500[sym] || null;

/** "My sectors": the sector funds the watchlist's stocks fall in → [{ sym, name, count }] in SECTORS order. */
export function mySectors(watchlist = []) {
  const n = {};
  for (const s of mineOf(watchlist).members) { const e = sectorOf(s); if (e) n[e] = (n[e] || 0) + 1; }
  return SECTORS.filter((s) => n[s.sym]).map((s) => ({ sym: s.sym, name: s.name, count: n[s.sym] }));
}

/** The Streaks card's fixed sections (TradeHub and Sectors come from the page). `fred` = a FRED
 *  series (quant-api /macro), a day behind; the rest are Yahoo daily bars. Yields are percent. */
export const STREAK_SECTIONS = [
  { id: 'indexes', name: 'Indexes', items: [{ sym: 'SPY', name: 'S&P 500' }, { sym: 'QQQ', name: 'Nasdaq 100' }, { sym: 'SOXX', name: 'Semis' }] },
  { id: 'oil', name: 'Oil', items: [{ sym: 'CL=F', name: 'WTI', note: 'front-month future' }, { sym: 'BZ=F', name: 'Brent', note: 'front-month future' }] },
  { id: 'yields', name: 'Treasury yields', yield: true, items: [{ sym: 'DGS2', name: '2-year', fred: true, note: 'FRED, a day behind' }, { sym: '^TNX', name: '10-year' }, { sym: '^TYX', name: '30-year' }] },
];
/** The streak symbols a snapshot needs bars for (FRED ones excluded). */
export const STREAK_SYMS = [...new Set(STREAK_SECTIONS.flatMap((s) => s.items.filter((i) => !i.fred).map((i) => i.sym)))];
/** The FRED series the Streaks card reads (from quant-api /macro). */
export const STREAK_FRED = STREAK_SECTIONS.flatMap((s) => s.items.filter((i) => i.fred).map((i) => i.sym));

/** The universes the runner measures: all but the S&P 100 (the core snapshot is it), plus the TradeHub watchlist. */
const measuredUniverses = (watchlist) => [...UNIVERSES.filter((u) => u.id !== DEFAULT_UNIVERSE), mineOf(watchlist)];

/** Every member and benchmark the runner measures (all universes but the S&P 100, which the core snapshot is). */
export function memberSymbols(watchlist = []) {
  const out = new Set();
  for (const u of measuredUniverses(watchlist)) { out.add(u.bench); for (const m of u.members) out.add(m); }
  return [...out];
}

/** Every symbol a snapshot build fetches: the core (universe.js), the streak symbols, and with
 *  `members` every universe's members and benchmark (the runner; a page build leaves them out). */
export function buildSymbols(watchlist = [], { members = false } = {}) {
  return [...new Set([...universe(watchlist), ...STREAK_SYMS, ...(members ? memberSymbols(watchlist) : [])])];
}
/** buildSnapshot's lists: snapshotLists plus the streak symbols and, with `members`, the universes. */
export function buildLists(watchlist = [], { members = false } = {}) {
  return { ...snapshotLists(watchlist), streaks: STREAK_SYMS, universes: members ? measuredUniverses(watchlist) : null };
}
/** The FRED series of quant-api /macro's `series` the Streaks card needs → buildSnapshot's `fred`. */
export const fredOf = (series) => Object.fromEntries(STREAK_FRED.filter((id) => series && Array.isArray(series[id])).map((id) => [id, series[id]]));
