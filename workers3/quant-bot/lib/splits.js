// A stock split on a position Helios holds (2026-12-28; A1-Priv docs/TradeHub/splits.md). Alpaca changes the shares and the
// average price itself. It moves a resting sell stop on a forward split, never a take profit, and cancels every order on a
// reverse one. This puts the rest on the new shares: the trade's entry, stop, target and fills (the same money), then its orders.
//
//   settleSplits(db, broker, rows, positions, at, { refit }) → { applied, waiting, unfit } sets of order ids
//     applied  put on the new shares now
//     waiting  a split is in effect and Alpaca still counts the old shares: the price has dropped and the position has not
//              grown, so no level and no loss limit can be read; the caller leaves the trade and the book's risk alone
//     unfit    its orders do not match the new shares yet (tried again at the next check)
//   settleClosed(db, broker, at)   a trade the adjusted stop closed before Helios saw the split: its fills on one basis
//   preopen(db, broker, at)        the same, minutes before the open, so the right stop is there at the first trade
//
// How it is known: the position's average price against the trade's own fills, and its shares against theirs, both by the
// same simple ratio. That needs no calendar. The calendar (Alpaca and Yahoo) is asked only when a position looks wrong and
// that does not explain it, at most every 15 minutes a stock.
import { nyClock } from '../core/clock.js';
import { cancelsSettled, exitsOf, liveIntents, protectionState, restoreProtection, splitsOf } from './orders.js';
import { logEvent } from './state.js';

const HOUR = 3_600_000, DAY = 24 * HOUR, EPS = 1e-6, ROLL = 20 * 60, LATE_DAYS = 4;
const clean = (x) => Number(x.toPrecision(12));
const tick = (p) => (p < 1 ? Math.round(p * 1e4) / 1e4 : Math.round(p * 100) / 100);
const usd = (p) => '$' + Number(p).toFixed(p < 1 ? 4 : 2), shares = (n) => `${+Number(n).toFixed(4)} share${n === 1 ? '' : 's'}`;
/** The trading day of a moment: from 8 PM New York on it is the next one, when a split's new prices start. */
const dayOf = (ms) => nyClock(ms + 4 * HOUR).date;
/** The last 8 PM New York at or before `at`: fills before it are in the old shares. */
const evening = (at) => at - at % 60_000 - ((nyClock(at).minutes - ROLL + 1440) % 1440) * 60_000;
/** "8-for-1", "1-for-10", "3-for-2" */
export function ratioWords(r) {
  for (let m = 1; m <= 10; m++) if (Math.abs(r * m - Math.round(r * m)) < 1e-6) return `${Math.round(r * m)}-for-${m}`;
  return `1-for-${clean(1 / r)}`;
}

const gcd = (a, b) => (b ? gcd(b, a % b) : a), RATIOS = [];
for (let n = 1; n <= 10; n++) for (let m = 1; m <= 10; m++) if (n !== m && gcd(n, m) === 1) RATIOS.push(n / m);
for (let n = 11; n <= 100; n++) RATIOS.push(n, 1 / n);
/** The simple ratio `x` is within `tol` of, or null. */
function simple(x, tol) {
  const best = RATIOS.reduce((a, r) => (Math.abs(x / r - 1) < Math.abs(x / a - 1) ? r : a), RATIOS[0]);
  return Math.abs(x / best - 1) <= tol ? best : null;
}

/** The stock's splits of the last weeks → [{ ex, ratio }]: Alpaca's list can miss one for days after it happens, so Yahoo is
 *  asked too; the same day is one split. Throws only when neither answers. */
export async function listSplits(broker, sym, at) {
  const from = at - 45 * DAY;
  const yahoo = async () => {
    const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym.replace('.', '-'))}?period1=${Math.floor(from / 1000)}&period2=${Math.ceil(at / 1000)}&interval=1d&events=split`,
      { headers: { 'user-agent': 'Mozilla/5.0', accept: 'application/json' }, signal: AbortSignal.timeout(6000) });
    if (!r.ok) throw new Error('Yahoo ' + r.status);
    return Object.values((await r.json())?.chart?.result?.[0]?.events?.splits || {}).map((s) => ({ ex: nyClock(s.date * 1000).date, ratio: s.numerator / s.denominator }));
  };
  const got = await Promise.allSettled([yahoo(), broker.corporateActions(sym, from, at + DAY)]);
  if (got.every((g) => g.status === 'rejected')) throw got[1].reason;
  return [...new Map(got.flatMap((g) => g.value || []).filter((s) => s.ratio > 0 && Number.isFinite(s.ratio) && /^\d{4}-\d\d-\d\d$/.test(s.ex)).map((s) => [s.ex, s])).values()];
}
const asked = new Map(), ASK_MS = 15 * 60_000;   // 'SYM' → { at, list }, capped
/** Ask the calendar afresh (tests). */
export const forgetSplits = () => asked.clear();
async function calendar(broker, sym, at) {
  const kept = asked.get(sym);
  if (kept && at - kept.at >= 0 && at - kept.at < ASK_MS) return kept.list;
  const list = broker.corporateActions ? await listSplits(broker, sym, at).catch((e) => { console.warn('Helios splits ' + sym + ':', e.message); return []; }) : [];
  if (asked.size > 100) asked.clear();
  asked.set(sym, { at, list });
  return list;
}
/** The listed splits this trade has gone through by `by` and does not carry yet → { ratio, ex } or null. */
async function listed(broker, row, at, by = at) {
  const done = splitsOf(row).at(-1)?.day || '', from = dayOf(row.opened || row.requested), today = dayOf(by);
  const due = (await calendar(broker, row.symbol, at)).filter((s) => s.ratio > 0 && s.ex > from && s.ex > done && s.ex <= today);
  return due.length ? { ratio: due.reduce((r, s) => r * s.ratio, 1), ex: due.map((s) => s.ex).sort().at(-1) } : null;
}

/** The trade's own shares: bought before `from` (net, and at what average) and sold since. */
async function ownShares(db, row, from) {
  const { results } = await db.prepare('SELECT ts, qty, price, side FROM bot_fills WHERE client_id = ?').bind(row.client_id).all();
  const open = row.side === 'short' ? 'sell' : 'buy', old = results.filter((f) => f.ts < from);
  const net = (list) => list.reduce((a, f) => a + (f.side === open ? f.qty : -f.qty), 0), ins = old.filter((f) => f.side === open);
  const bought = ins.reduce((a, f) => a + f.qty, 0);
  return { net: net(old), since: net(results.filter((f) => f.ts >= from)), entry: bought > 0 ? ins.reduce((a, f) => a + f.qty * f.price, 0) / bought : null };
}
const heldAs = (own, r, qty) => { const short = own.net * r + own.since - qty; return short > -EPS * Math.max(1, qty) && short < 1; };   // under one share: paid in cash

/** What a split did to this position → { ratio } | { waiting, ratio } | null. */
async function readSplit(db, broker, row, position, at) {
  const avg = Math.abs(Number(position.avg_entry_price)), qty = Math.abs(Number(position.qty)), px = Number(position.current_price), last = Number(position.lastday_price);
  if (!(avg > 0) || !(qty > 0) || position.side !== row.side) return null;
  const off = Math.abs(avg / row.entry_price - 1) > 0.04, long = row.side !== 'short';
  const odd = px > 0 && ((long ? px <= row.stop : px >= row.stop) || (row.target > 0 && (long ? px >= row.target : px <= row.target)) || (last > 0 && Math.abs(px / last - 1) > 0.15));
  if (!off && !odd) return null;
  const own = await ownShares(db, row, evening(at));
  if (!(own.net > 0) || !(own.entry > 0)) return null;
  const as = simple(own.entry / avg, 0.01), same = Math.abs(own.net + own.since - qty) <= EPS * Math.max(1, qty);
  if (as && !same && heldAs(own, as, qty)) return { ratio: as, own };
  const s = await listed(broker, row, at);
  if (!s) return null;
  const moved = Math.abs(own.entry / avg / s.ratio - 1) <= 0.02;
  if (heldAs(own, s.ratio, qty) && (moved || !same)) return { ratio: s.ratio, own };
  return same && !moved && Date.parse(dayOf(at)) - Date.parse(s.ex) < LATE_DAYS * DAY ? { waiting: true, ratio: s.ratio } : null;
}

const atRatio = (o, r, keys) => { const out = { ...o }; for (const k of keys) if (Number(out[k]) > 0) out[k] = typeof out[k] === 'string' ? String(tick(out[k] / r)) : tick(out[k] / r); return out; };

/** The trade on the new shares, in one batch, once: its row, its fills and a line in Activity. `row` follows. */
async function apply(db, row, { ratio: r, own }, at, { qty = null, price = null, from = evening(at) } = {}) {
  const h = JSON.parse(row.order_body || '{}'), prices = ['stop_price', 'limit_price'];
  const body = { ...atRatio(h, r, prices), ...(h.legs ? { legs: h.legs.map((o) => atRatio(o, r, prices)) } : {}),
    ...(h.hand ? { hand: atRatio(h.hand, r, ['stop', 'target']) } : {}),
    ...(Number(h.bench?.price) > 0 ? { bench: { ...h.bench, price: h.bench.price / r } } : {}),
    ...(h.scaled ? { scaled: { ...h.scaled, ...Object.fromEntries(['qty', 'asked', 'of'].filter((k) => h.scaled[k] > 0).map((k) => [k, clean(h.scaled[k] * r)])) } } : {}),
    splits: [...(h.splits || []), { at, from, day: dayOf(at), ratio: r, ...(qty == null ? { fit: true } : {}) }] };
  const e = row.expect ? JSON.parse(row.expect) : null;
  if (e) for (const k of ['entry', 'invalid', 'target']) if (Number.isFinite(e[k])) e[k] /= r;
  const paid = qty == null ? 0 : own.net * r + own.since - qty, cash = paid > EPS * Math.max(1, qty) ? paid : 0;   // a part of a share a reverse split leaves is paid out
  const next = { qty: qty != null && Math.abs(own.net - row.qty) < EPS ? qty : clean(row.qty * r), entry_price: clean(row.entry_price / r), stop: tick(row.stop / r),
    stop0: row.stop0 == null ? null : tick(row.stop0 / r), target: row.target == null ? null : tick(row.target / r), expect: e ? JSON.stringify(e) : row.expect, order_body: JSON.stringify(body) };
  const was = 'SELECT 1 FROM bot_order_intents WHERE client_id = ? AND entry_price = ?', id = 'split-' + row.client_id + '-' + dayOf(at), word = ratioWords(r);
  const exit = row.side === 'short' ? 'buy' : 'sell', lines = [
    db.prepare(`UPDATE bot_fills SET qty = qty * ?, price = price / ? WHERE client_id = ? AND ts < ? AND EXISTS (${was})`).bind(r, r, row.client_id, from, row.client_id, row.entry_price)];
  if (cash) {
    const why = `Alpaca paid out ${shares(cash)} the ${word} split left over, at ${usd(price)}.`;
    lines.push(db.prepare(`INSERT OR IGNORE INTO bot_fills (id,client_id,ts,qty,price,side) SELECT ?,?,?,?,?,? WHERE EXISTS (${was})`).bind(id, row.client_id, at, cash, price, exit, row.client_id, row.entry_price),
      db.prepare('INSERT OR IGNORE INTO bot_events (event_key,ts,day,kind,symbol,side,qty,price,strategy,version,why,thesis) SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE changes() = 1')
        .bind('fill-' + id, at, nyClock(at).date, 'exit', row.symbol, row.side, cash, price, row.strategy, row.version, why, row.thesis));
  }
  lines.push(db.prepare('UPDATE bot_order_intents SET qty = ?, entry_price = ?, stop = ?, stop0 = ?, target = ?, expect = ?, order_body = ? WHERE client_id = ? AND entry_price = ?')
    .bind(next.qty, next.entry_price, next.stop, next.stop0, next.target, next.expect, next.order_body, row.client_id, row.entry_price),
    db.prepare("UPDATE bot_state SET snapshot = json_set(COALESCE(snapshot, '{}'), '$.recount', 1) WHERE id = 1"));
  await db.batch(lines);
  await logEvent(db, { key: id, ts: at, kind: 'stop-move', symbol: row.symbol, side: row.side, qty: qty ?? next.qty, price: next.stop, strategy: row.strategy, version: row.version,
    why: `Split ${word}: ${shares(own.net)} at ${usd(own.entry)} became ${shares(clean(own.net * r))} at ${usd(own.entry / r)}. Stop ${usd(next.stop)}, was ${usd(row.stop)}${next.target ? `; target ${usd(next.target)}, was ${usd(row.target)}` : ''}. The money at stake is the same.` });
  Object.assign(row, next);
}

/** Its orders on the new shares: what Alpaca moved right stays; anything else is canceled, one stop goes under every share
 *  and the target is watched each minute (lib/by-hand.js handTarget). → true once they match. */
async function refit(db, broker, row, position, at) {
  const qty = Math.abs(Number(position.qty)), near = (a, b) => Number(b) > 0 && Math.abs(Number(a) / b - 1) < 0.02;
  const mark = async (extra) => {
    const h = JSON.parse(row.order_body || '{}');
    h.splits = [...h.splits.slice(0, -1), { ...h.splits.at(-1), ...extra }];
    row.order_body = JSON.stringify(h);
    await db.prepare('UPDATE bot_order_intents SET order_body = ? WHERE client_id = ?').bind(row.order_body, row.client_id).run();
  };
  const exits = (await exitsOf(broker, row)).filter((o) => o.type !== 'market');
  const right = (o) => Math.abs(Number(o.qty) - Number(o.filled_qty || 0) - qty) < EPS && (o.type === 'limit' ? near(o.limit_price, row.target) : near(o.stop_price, row.stop));
  if (exits.length && exits.every(right) && protectionState(row, exits, position) === 'stop') {
    await mark({ fit: true, ...(row.target > 0 && !exits.some((o) => o.type === 'limit') ? { watch: true } : {}) });
    return true;
  }
  for (const o of exits) {
    if (o.status === 'pending_cancel') continue;
    try { await broker.cancel(o.id); } catch (e) { if (![404, 422].includes(e.status)) throw e; }   // a bracket's sibling goes with the first
  }
  if (exits.length && !await cancelsSettled(broker, exits)) return false;
  await mark({ watch: row.target > 0 });
  const left = await broker.position(row.symbol);
  if (!left) return true;
  if (!await restoreProtection(db, broker, row, at, left, [], `The stop went back on after the split, at ${usd(row.stop)} for ${shares(Math.abs(Number(left.qty)))}.`)) return false;
  await mark({ fit: true });
  return true;
}

const slot = (at) => Math.floor(at / (15 * 60_000));
export async function settleSplits(db, broker, rows, positions, at, { refit: orders = true, quiet = false } = {}) {
  const out = { applied: new Set(), waiting: new Set(), unfit: new Set() }, by = new Map(positions.map((p) => [p.symbol, p]));
  for (const row of rows) {
    const position = by.get(row.symbol);
    if (!position || !['held', 'closing'].includes(row.status)) continue;
    const say = (key, why, n = slot(at)) => logEvent(db, { key: `split-${key}-${row.client_id}-${n}`, ts: at, kind: 'guard', symbol: row.symbol, side: row.side, strategy: row.strategy, version: row.version, why });
    try {
      const s = await readSplit(db, broker, row, position, at);
      if (s?.waiting) {
        out.waiting.add(row.client_id);
        if (!quiet) await say('wait', `${row.symbol} split ${ratioWords(s.ratio)} and Alpaca still counts the old shares. Helios leaves this position alone, opens nothing new and does not measure the book's loss until it does.`, dayOf(at));
        continue;
      }
      if (s) {
        const qty = Math.abs(Number(position.qty)), px = Number(position.current_price);
        await apply(db, row, s, at, { qty, price: px > 0 ? px : s.own.entry / s.ratio });
        out.applied.add(row.client_id);
      }
      if (orders && row.status === 'held' && splitsOf(row).at(-1)?.fit === undefined && splitsOf(row).length && !await refit(db, broker, row, position, at)) out.unfit.add(row.client_id);
    } catch (e) {
      out.unfit.add(row.client_id);
      await say('error', `${row.symbol}'s orders could not be put on its new shares yet: ${e.message}. It is tried again at the next check.`);
    }
  }
  return out;
}

export async function settleClosed(db, broker, at) {
  const { results } = await db.prepare("SELECT o.*, SUM(CASE f.side WHEN 'buy' THEN f.qty ELSE 0 END) AS buys, SUM(CASE f.side WHEN 'sell' THEN f.qty ELSE 0 END) AS sells FROM bot_order_intents o JOIN bot_fills f ON f.client_id = o.client_id " +
    "WHERE o.status = 'closed' AND o.requested >= ? GROUP BY o.client_id HAVING buys > 0 AND sells > 0 AND ABS(buys - sells) > 0.000001").bind(at - 60 * DAY).all();
  let done = 0;
  for (const { buys, sells, ...row } of results) {
    const long = row.side !== 'short', r = simple(long ? sells / buys : buys / sells, EPS);
    if (!r || splitsOf(row).length) continue;
    const { ts } = await db.prepare('SELECT MIN(ts) AS ts FROM bot_fills WHERE client_id = ? AND side = ?').bind(row.client_id, long ? 'sell' : 'buy').first();
    if (at - ts > LATE_DAYS * DAY || !(row.opened < evening(ts))) continue;
    const s = await listed(broker, row, at, ts);
    if (!s || Math.abs(s.ratio / r - 1) > EPS) continue;
    await apply(db, row, { ratio: r, own: await ownShares(db, row, evening(ts)) }, at, { from: evening(ts) });
    done++;
  }
  return done;
}

export async function preopen(db, broker, at) {
  const rows = (await liveIntents(db)).filter((r) => r.status === 'held');
  if (!rows.length) return null;
  return settleSplits(db, broker, rows, await broker.positions(), at, { quiet: true });
}
