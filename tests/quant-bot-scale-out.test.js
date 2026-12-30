// Batch 12 AQ7 (A1-Priv docs/TradeHub/helios-alle-quant.md): the bot's partial exit. lib/evaluate.js scaleFor (due once a
// closed bar since the entry reached atR R; once a trade) and lib/orders.js scaleOutIntent (cancel the bracket legs, sell
// the part at market, breakeven on the rest, a stop on the rest at once), on a REAL SQLite D1 with a fake Alpaca.
//
// Run: node tests/quant-bot-scale-out.test.js
'use strict';
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { DatabaseSync } = require('node:sqlite');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + String(extra).slice(0, 400) : '')); }
};
const WDIR = path.join(__dirname, '..', 'workers3', 'quant-bot');
function realD1() {
  const sql = new DatabaseSync(':memory:');
  for (const f of fs.readdirSync(path.join(WDIR, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) sql.exec(fs.readFileSync(path.join(WDIR, 'migrations', f), 'utf8'));
  const norm = (v) => (typeof v === 'boolean' ? (v ? 1 : 0) : v === undefined ? null : v);
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a.map(norm)),
    async first() { const r = sql.prepare(q).get(...args); return r ? { ...r } : null; },
    async all() { return { results: sql.prepare(q).all(...args).map((r) => ({ ...r })) }; },
    async run() { const r = sql.prepare(q).run(...args); return { meta: { changes: r.changes } }; },
  });
  return { sql, prepare: (q) => stmt(q), batch: async (list) => { for (const s of list) await s.run(); } };
}

(async () => {
  const E = await import(pathToFileURL(path.join(WDIR, 'lib', 'evaluate.js')).href);
  const O = await import(pathToFileURL(path.join(WDIR, 'lib', 'orders.js')).href);

  const t0 = Date.parse('2026-12-08T14:30:00Z'), M5 = 5 * 60_000;
  const bars = Array.from({ length: 30 }, (_, i) => { const c = 99 + (i % 2) * 0.2; return { t: t0 + i * M5, o: c, h: c + 0.3, l: c - 0.3, c, v: 1e5 }; });
  for (const c of [100.5, 101, 101.6, 102.4, 102.8]) { const i = bars.length; bars.push({ t: t0 + i * M5, o: c - 0.2, h: c + 0.3, l: c - 0.4, c, v: 1e5 }); }
  const opened = t0 + 30 * M5 + 60_000, last = bars.at(-1), now = last.t + M5 + 30_000, session = { date: '2026-12-08' };
  const spec = { timeframe: '5m', exit: { any: [{ stop: 'atr', value: 1.5 }], scaleOut: { atR: 1, part: 0.5 } } };
  const pos = { side: 'long', entry: 100, stop: 98, stop0: 98, opened };
  const s = E.scaleFor(pos, spec, bars, { now, session });
  ok('1 R reached ($102): the part is due', s && s.level === 102 && s.part === 0.5 && s.then === 'breakeven', JSON.stringify(s));
  ok('once a trade: a scaled position is not asked again', E.scaleFor({ ...pos, scaled: true }, spec, bars, { now, session }) === null);
  ok('not reached at 2 R', E.scaleFor(pos, { ...spec, exit: { ...spec.exit, scaleOut: { atR: 2, part: 0.5 } } }, bars, { now, session }) === null);
  ok('no scaleOut in the spec: nothing', E.scaleFor(pos, { ...spec, exit: { any: spec.exit.any } }, bars, { now, session }) === null);
  ok('a stale last bar: nothing', E.scaleFor(pos, spec, bars, { now: now + 3600_000, session }) === null);
  ok('R from the first stop, not a moved one', E.scaleFor({ ...pos, stop: 100 }, spec, bars, { now, session }).level === 102);
  const sh = E.scaleFor({ side: 'short', entry: 100, stop: 101, stop0: 101, opened }, spec, bars.map((b) => ({ ...b, l: b.t >= opened ? 98.9 : b.l })), { now, session });
  ok('a short mirrors it', sh && sh.level === 99);
  // The rest's target is the bot's once scaled (its take-profit order went with the cancel).
  const tgtSpec = { ...spec, exit: { any: [{ stop: 'atr', value: 1.5 }, { target: 'r', value: 1.4 }] } };
  ok('scaled: the rest exits at its target', /^TP hit on the rest at \$102\.80/.test(E.exitReason({ ...pos, scaled: true, target: 102.8, style: 'swing' }, tgtSpec, bars, { now, session: { ...session, minutes: 600 } }) || ''));
  ok('not scaled: the broker\'s take-profit handles the target', E.exitReason({ ...pos, target: 102.8, style: 'swing' }, tgtSpec, bars, { now, session: { ...session, minutes: 600 } }) === null);

  // scaleOutIntent on a real D1 with a fake Alpaca
  const db = realD1();
  const ins = (cid, qty) => db.sql.prepare("INSERT INTO bot_order_intents (client_id,symbol,strategy,version,side,style,qty,entry_price,stop,target,bar_time,requested,status,why,spec,stop0,broker_id,order_body) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(cid, 'AMD', 's', 1, 'long', 'day', qty, 100, 98, 104, 1, 1, 'held', 'fixture', '{}', null, 'b1', JSON.stringify({ id: 'b1', legs: [{ id: 'leg-stop' }, { id: 'leg-tp' }] }));
  ins('nc-s-1-AMD-1', 10);
  const read = (cid = 'nc-s-1-AMD-1') => db.sql.prepare('SELECT * FROM bot_order_intents WHERE client_id = ?').get(cid);
  const legsOpen = [{ id: 'b1', symbol: 'AMD', side: 'buy', status: 'filled', legs: [
    { id: 'leg-tp', symbol: 'AMD', side: 'sell', type: 'limit', status: 'new', qty: '10', filled_qty: '0', group_id: 'g' },
    { id: 'leg-stop', symbol: 'AMD', side: 'sell', type: 'stop', status: 'held', qty: '10', filled_qty: '0', group_id: 'g', stop_price: '98' }] }];
  const calls = [];
  let left = { symbol: 'AMD', side: 'long', qty: '5', qty_available: '5', avg_entry_price: '100.10' };
  const broker = {
    async cancel(id) { calls.push(['cancel', id]); if (id === 'leg-stop') { const e = new Error('gone'); e.status = 422; throw e; } },
    // The part's market order fills (audit 2026-12-22 finding 3: only Alpaca's filled_qty counts as sold).
    async orderWithLegs(id) { calls.push(['get', id]); return id === 'part-1' ? { id, status: 'filled', qty: '5', filled_qty: '5', filled_avg_price: '102' } : { id, status: id === 'b1' ? 'filled' : 'canceled', legs: [] }; },
    async submit(body) { calls.push(['submit', body]); return body.type === 'market' ? { id: 'part-1', symbol: 'AMD', side: 'sell', type: 'market', status: 'new', qty: body.qty } : { id: 'stop-new', ...body, status: 'new' }; },
    async position() { return left; },
    async orders() { return []; },
  };
  const position = { symbol: 'AMD', side: 'long', qty: '10', avg_entry_price: '100.10' };
  ok('the part goes', await O.scaleOutIntent(db, broker, read(), s, now, legsOpen, position) === true);
  const sub = calls.filter((c) => c[0] === 'submit').map((c) => c[1]);
  ok('the bracket legs are canceled first', calls.findIndex((c) => c[0] === 'cancel') < calls.findIndex((c) => c[0] === 'submit') && calls.some((c) => c[0] === 'cancel' && c[1] === 'leg-tp'));
  ok('half sells at market, to close, under its own client id', sub[0] && sub[0].type === 'market' && sub[0].qty === '5' && sub[0].side === 'sell' && sub[0].position_intent === 'sell_to_close' && sub[0].client_order_id === 'part-nc-s-1-AMD-1', JSON.stringify(sub[0]));
  ok('then a stop on the rest, at breakeven (the average fill)', sub[1] && sub[1].type === 'stop' && sub[1].qty === '5' && sub[1].stop_price === '100.10', JSON.stringify(sub[1]));
  const r1 = read(), body = JSON.parse(r1.order_body);
  ok('the intent keeps breakeven, its first stop, the part order and the mark', r1.stop === 100.1 && r1.stop0 === 98 && body.scaled.id === 'part-1' && body.scaled.qty === 5 && body.legs.some((l) => l.id === 'part-1') && body.legs.some((l) => l.id === 'stop-new'));
  ok('scaledOf reads the mark', O.scaledOf(r1) === true && O.scaledOf({ order_body: '{}' }) === false);
  const ev = db.sql.prepare("SELECT why FROM bot_events WHERE event_key = 'part-nc-s-1-AMD-1'").get();
  ok('journaled in plain words', ev && /^Part taken at T1: 5 of 10 shares sold at market at 1 R; the rest's stop moves to breakeven at \$100\.10, from \$98\.00/.test(ev.why), ev && ev.why);
  const n = calls.length;
  ok('once a trade: a second call does nothing', await O.scaleOutIntent(db, broker, read(), s, now + M5, legsOpen, position) === false && calls.length === n);

  // Audit finding 3: Alpaca accepts the part and fills none. Nothing is recorded as sold, the stop stays at the plan, the
  // journal says so, and the order stays in the leg history so its later fill still counts to the trade.
  db.sql.exec("DELETE FROM bot_order_intents; DELETE FROM bot_events"); ins('nc-s-1-AMD-4', 10); calls.length = 0;
  left = { symbol: 'AMD', side: 'long', qty: '10', qty_available: '5' };   // half the shares held by the working sell
  const slow = { ...broker, async orderWithLegs(id) { calls.push(['get', id]); return id === 'part-1' ? { id, status: 'accepted', qty: '5', filled_qty: '0' } : { id, status: 'canceled', legs: [] }; } };
  const out = {};
  await O.scaleOutIntent(db, slow, read('nc-s-1-AMD-4'), s, now, legsOpen, position, out);
  const r4 = read('nc-s-1-AMD-4'), b4 = JSON.parse(r4.order_body);
  ok('zero filled: nothing recorded as sold, the stop stays at the plan', b4.scaled.qty === 0 && b4.scaled.asked === 5 && b4.scaled.pending === true && r4.stop === 98, JSON.stringify(b4.scaled) + ' stop ' + r4.stop);
  ok('zero filled: the journal describes no sale', /^Part sent at T1: 5 of 10 shares at market at 1 R; Alpaca has filled none yet; the rest keeps its stop/.test(db.sql.prepare("SELECT why FROM bot_events WHERE event_key = 'part-nc-s-1-AMD-4'").get().why));
  ok('zero filled: the part order is kept, so its later fill counts to this trade', b4.legs.some((l) => l.id === 'part-1'));
  ok('zero filled: the shares left are unverified, so the caller holds new entries', out.protected === false);

  // One share never splits: marked, no orders.
  db.sql.exec("DELETE FROM bot_order_intents"); ins('nc-s-1-AMD-2', 1); calls.length = 0;
  ok('one share: no split, no orders', await O.scaleOutIntent(db, broker, read('nc-s-1-AMD-2'), s, now, legsOpen, { ...position, qty: '1' }) === false && calls.filter((c) => c[0] !== 'get').length === 0 && O.scaledOf(read('nc-s-1-AMD-2')));

  // A refused sell: counted, the stop put back, and after two tries it gives up.
  db.sql.exec("DELETE FROM bot_order_intents"); ins('nc-s-1-AMD-3', 10); calls.length = 0;
  left = { symbol: 'AMD', side: 'long', qty: '10', qty_available: '10' };
  const refusing = { ...broker, async submit(body) { calls.push(['submit', body]); if (body.type === 'market') throw new Error('market closed'); return { id: 'stop-back', ...body, status: 'new' }; } };
  ok('a refused sell returns false', await O.scaleOutIntent(db, refusing, read('nc-s-1-AMD-3'), s, now, legsOpen, position) === false);
  ok('and puts the stop back on the whole position at once', calls.some((c) => c[0] === 'submit' && c[1].type === 'stop' && c[1].qty === '10' && c[1].stop_price === '98.00'));
  ok('the try is counted, not marked done', JSON.parse(read('nc-s-1-AMD-3').order_body).scaleTries === 1 && !O.scaledOf(read('nc-s-1-AMD-3')));
  await O.scaleOutIntent(db, refusing, read('nc-s-1-AMD-3'), s, now + M5, legsOpen, position);
  const before = calls.length;
  ok('after two tries it gives up for good, journaled', await O.scaleOutIntent(db, refusing, read('nc-s-1-AMD-3'), s, now + 2 * M5, legsOpen, position) === false && calls.length === before
    && O.scaledOf(read('nc-s-1-AMD-3')) && /after two tries/.test(db.sql.prepare("SELECT why FROM bot_events WHERE event_key = 'part-skip-nc-s-1-AMD-3'").get().why));

  // The wiring
  const shard = fs.readFileSync(path.join(WDIR, 'lib', 'shard.js'), 'utf8'), cycle = fs.readFileSync(path.join(WDIR, 'lib', 'paper-cycle.js'), 'utf8'), tick = fs.readFileSync(path.join(WDIR, 'lib', 'paper-tick.js'), 'utf8');
  ok('the shard asks for the part once a bar, beside the trail', /outcomes\.push\(\{ scale: true, id: row\.id, book: row\.book, \.\.\.s \}\)/.test(shard));
  ok('parts never become entries; they reach the cycle on their own', /!result\.scale\)/.test(tick) && /scales: failed \? \[\] : outcomes\.filter\(\(result\) => result\.scale\)/.test(tick) && /scaled: scaledOf\(row\)/.test(tick));
  ok('the cycle takes the part on a held row, after any exit, and holds entries when the rest is not verified', cycle.includes("else if (raw.has(row.symbol) && scaleTo.has(row.client_id) && row.status === 'held') {") && cycle.includes('scheduledAt, orders, raw.get(row.symbol), part);') && cycle.includes('if (part.protected === false) {'));
  const orders = fs.readFileSync(path.join(WDIR, 'lib', 'orders.js'), 'utf8');
  ok('a rewrite of the order history keeps the mark', /\.\.\.keptOf\(prev\)/.test(orders) && /KEPT = \['scaled', 'scaleTries'/.test(orders));

  console.log(`\nquant-bot-scale-out: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
