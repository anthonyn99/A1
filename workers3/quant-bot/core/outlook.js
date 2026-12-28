// COPY of A1-Priv TradeHub/core/outlook.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// Batch 16 HR6 (docs/TradeHub/helios-refine-6.md): Helios's daily outlook. One record before the open, at midday and after
// the close: what points up, what points down, today's releases with their times, and the stocks with fresh news, each item
// with its source and time. Code only, no AI: the news and the Analysis reports are read as they are, never asked again.
// Each input is graded on what SPY did next, so Helios learns which of them help. Until one beats the plain average it has
// no weight, and the outlook is a picture, not a call: nothing here places, sizes or blocks an order.
// Seven years of SPY days (2026-12-17): the opening gap, the day before and the trend did not beat the plain average.
//
//   buildOutlook({ slot, day, now, regime, tape, market, summary, news, catalysts, reports, forecasts }) → the record
//   dueSlot(now, done)                    morning | midday | close | null
//   moveOf(row, bars)                     what SPY did after it (null while open)
//   recordOf(rows)                        each input's record by slot, with its weight
//   leanOf(inputs, record)                where the weighted inputs point, or nothing
//   contextOf(view, symbol, side, now)    what an entry is stamped with (fresh news on it, a release close ahead)
import { nyClock } from './clock.js';
import { isTradingDay } from './holidays.js';
import { closeMinute } from './slots.js';
import { weightOf, dayOf } from './market-forecast.js';
import { nextReleases } from './events.js';
import { REGIME_TEXT } from './desk-regime.js';
import { BACKS, tapeText } from './desk-tape.js';

/** Text cut at a word, with an ellipsis, when it is longer than `max`. */
export function cutWords(text, max) {
  const t = String(text || '').trim();
  return t.length <= max ? t : t.slice(0, max - 1).replace(/\s+\S*$/, '').replace(/[\s,;:.]+$/, '') + '…';
}

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** `from`/`to`: New York minutes it may be written in (the close: minutes after it). `on`: what it is graded on. */
export const SLOTS = Object.freeze({
  morning: { name: 'Before the open', from: 8 * 60 + 32, to: 9 * 60 + 30, on: 'SPY from the open to the close' },
  midday: { name: 'Midday', from: 12 * 60 + 5, to: 14 * 60, on: 'SPY from then to the close' },
  close: { name: 'After the close', after: 35, on: 'SPY from that close to the next' },
});
export const SLOT_IDS = Object.freeze(Object.keys(SLOTS));
/** The inputs, in the order they are shown. */
export const INPUTS = Object.freeze({
  regime: 'The longer regime', session: "Today's session", futures: 'Index futures', vix: 'Volatility (VIX)', rates: '10-year yield', news: 'News, the day\'s tone',
  stocks: 'News on your watchlist', daily: 'Daily Report', movers: "Today's Movers", weekly: 'Next Week', days: 'Days like today',
  debrief: "Orca's macro debrief",   // Batch 22 HE1: graded like the rest, no weight until it has earned one
});
/** News moves a stock's note from this impact on, and stays fresh this long. */
export const BIG_NEWS = 70, NEWS_FRESH = 20 * HOUR, RELEASE_NEAR = 60, DEBRIEF_FRESH = 30 * HOUR;
const fin = Number.isFinite, sign = (x, dead) => (!fin(x) ? null : x > dead ? 1 : x < -dead ? -1 : 0);
const pct = (x) => (x >= 0 ? '+' : '') + x.toFixed(1) + '%';

/** Which outlook is due at `now`? `done` = the day's slots already written. Late ones are left out: a call made after the
 *  move it is graded on has started would be no call. */
export function dueSlot(now, done = []) {
  const { date, minutes } = nyClock(now);
  if (!isTradingDay(date)) return null;
  const end = closeMinute(date), is = (s) => !done.includes(s);
  if (is('morning') && minutes >= SLOTS.morning.from && minutes < SLOTS.morning.to) return 'morning';
  if (is('midday') && minutes >= SLOTS.midday.from && minutes < Math.min(SLOTS.midday.to, end)) return 'midday';
  if (is('close') && minutes >= end + SLOTS.close.after) return 'close';
  return null;
}

/** A report's own market bias, from the line where it states one ("Market bias: Cautiously neutral") → { vote, text } or null.
 *  No such line, or one that says both, is no vote. */
export function biasOf(text) {
  const line = /(?:^|\n)[^\n]{0,40}?\b(?:market |overall |net |daily |trading |today'?s )?(?:bias|stance|regime|risk tone|tone)\b\W{0,8}([^\n]{3,90})/i.exec(String(text || '').replace(/[*_#|>]/g, ' '));
  if (!line) return null;
  const s = line[1].trim().replace(/\s+/g, ' '), up = /\b(bullish|risk[- ]on|constructive|long[- ]bias|positive|upside)\b/i.test(s), down = /\b(bearish|risk[- ]off|defensive|short[- ]bias|negative|downside)\b/i.test(s);
  return { vote: up === down ? 0 : up ? 1 : -1, text: cutWords(s, 90) };
}

/** What a macro debrief says it means for stocks → { vote, text } or null. Orca's debriefs state no bias line: they say
 *  "mildly bullish for equities", "Verdict: Bearish" or put the word alone under the title. A verdict for something else
 *  ("bullish for the labor market") is not one for stocks. */
export function debriefBias(text) {
  const t = String(text || '').replace(/[*_#|>]/g, ' ').replace(/[ \t]+/g, ' '), W = '((?:neutral[- ]to[- ])?(?:slightly |mildly |modestly |moderately |strongly )?(?:bullish|bearish|neutral|mixed))';
  // "not bullish for equities", "no longer bearish", "less bullish than hoped": no clear side, so the next statement is read.
  const plain = (re, s = t) => [...s.matchAll(re)].find((m) => !/\b(?:not|no longer|never|less|nor|neither|hardly|isn['’]t|wasn['’]t|than|if|unless)\s+(?:\w+\s+)?$/i.test(s.slice(Math.max(0, m.index - 30), m.index + (m[0].length - m[0].trimStart().length)))) || null;
  const m = plain(new RegExp(W + ' for (?:us |u\\.s\\. )?(?:equities|stocks|the stock market|s&p)', 'gi')) || plain(new RegExp('(?:^|\\n) ?(?:final |overall |net )?verdict\\W{0,4}' + W + '(?! (?:for|on) )', 'gi'))
    || plain(new RegExp('(?:^|\\n) ?' + W + '[.]? ?(?=\\n|$)', 'gi'), t.slice(0, 600));
  if (!m) return null;
  const w = m[1].toLowerCase(), vote = /neutral|mixed/.test(w) ? 0 : w.includes('bullish') ? 1 : -1;
  return { vote, text: w + ' for stocks' };
}

/** The watchlist's news by stock, the biggest first: [{ symbol, tone, impact, n, text, at, unconfirmed }]. */
export function stockNews(news, now) {
  const by = new Map();
  for (const e of news || []) {
    if (!e || !(Number(e.impact) >= BIG_NEWS) || !(now - Number(e.at) < NEWS_FRESH)) continue;
    // The story's first three stocks: a list of nine names is a theme, not news about the ninth.
    for (const s of (e.tickers || []).slice(0, 3)) {
      const x = by.get(s) || { symbol: s, up: 0, down: 0, impact: 0, n: 0, text: '', at: 0, unconfirmed: true };
      x.n++; if (e.sentiment === 'bull') x.up += e.impact; else if (e.sentiment === 'bear') x.down += e.impact;
      if (!e.unconfirmed) x.unconfirmed = false;
      if (e.impact > x.impact) Object.assign(x, { impact: e.impact, text: cutWords(e.summary, 160), at: Number(e.at) });
      by.set(s, x);
    }
  }
  return [...by.values()].map(({ up, down, ...x }) => ({ ...x, tone: up > 1.5 * down ? 'good' : down > 1.5 * up ? 'bad' : 'mixed' })).sort((a, b) => b.impact - a.impact || b.n - a.n).slice(0, 15);
}

/** Each input is { id, vote: 1 up | 0 neither | -1 down, text, source, at, stale }; one that cannot be read is left out. */
export function buildOutlook({ slot, day, now, price = null, regime = null, tape = null, market = null, summary = null, news = null, catalysts = null, reports = {}, forecasts = null, debriefs = null }) {
  const inputs = [], add = (id, vote, text, source, at, stale = false) => { if (vote != null && text) inputs.push({ id, vote, text, source, at: at || null, ...(stale ? { stale: true } : {}) }); };
  const ctx = Object.fromEntries((((market && market.data) || {}).context || []).map((x) => [x.key, x])), mk = (k) => (ctx[k] && fin(Number(ctx[k].dp)) ? Number(ctx[k].dp) : NaN);
  if (regime && regime.label) add('regime', { 'trend-up': 1, 'trend-down': -1, 'risk-off': -1 }[regime.label] || 0, (REGIME_TEXT[regime.label] || regime.label) + ', as of the last close', 'SPY daily bars', regime.at);
  if (tape && tape.label) add('session', BACKS.long.includes(tape.label) ? 1 : BACKS.short.includes(tape.label) ? -1 : 0, tapeText(tape), 'SPY 5-minute bars', tape.asOf);
  if (slot === 'morning') add('futures', sign(mk('es'), 0.3), `S&P 500 ${pct(mk('es'))}` + (fin(mk('nq')) ? `, Nasdaq 100 ${pct(mk('nq'))}` : ''), 'News, market strip', market && market.at, market && market.stale);
  add('vix', fin(mk('vix')) ? -sign(mk('vix'), 4) || 0 : null, `VIX ${fin(Number((ctx.vix || {}).price)) ? Number(ctx.vix.price).toFixed(1) + ', ' : ''}${pct(mk('vix'))} on the day`, 'News, market strip', market && market.at, market && market.stale);
  add('rates', fin(mk('tnx')) ? -sign(mk('tnx'), 1.5) || 0 : null, `${fin(Number((ctx.tnx || {}).price)) ? Number(ctx.tnx.price).toFixed(2) + '%, ' : ''}${mk('tnx') > 0 ? 'rising' : mk('tnx') < 0 ? 'falling' : 'flat'} (${pct(mk('tnx'))})`, 'News, market strip', market && market.at, market && market.stale);
  const sum = summary && summary.data;
  if (sum && sum.tone) add('news', { bull: 1, bullish: 1, bear: -1, bearish: -1 }[String(sum.tone).toLowerCase()] || 0, sum.headline || sum.tone, 'News, its summary', summary.at, summary.stale);
  const stocks = stockNews(news && news.data, now), good = stocks.filter((s) => s.tone === 'good' && !s.unconfirmed).length, bad = stocks.filter((s) => s.tone === 'bad' && !s.unconfirmed).length;
  if (stocks.length) add('stocks', good >= bad + 2 ? 1 : bad >= good + 2 ? -1 : 0, `good news on ${good} stock${good === 1 ? '' : 's'}, bad on ${bad}`, 'News', news.at, news.stale);
  for (const id of ['daily', 'movers', 'weekly']) { const r = reports[id], b = r && r.data && biasOf(r.data.synthesis); if (b) add(id, b.vote, b.text, 'Analysis, ' + INPUTS[id], r.at, r.stale); }
  const told = ((debriefs && debriefs.data) || []).filter((x) => x.kind === 'macro' && now - Date.parse(x.at) < DEBRIEF_FRESH).sort((x, y) => Date.parse(y.at) - Date.parse(x.at))[0], tb = told && debriefBias(told.verdict);
  if (tb) add('debrief', tb.vote, `${told.of}: ${tb.text}`, 'Catalysts, debriefs', Date.parse(told.at));
  const d = forecasts && (forecasts.newest || []).find((x) => x.kind === 'days' && x.key === 'sp100');
  if (d && fin(d.f1) && fin(d.b1)) add('days', sign(d.f1 - d.b1, 0.0005), `SPY next day ${pct(d.f1 * 100)}, usually ${pct(d.b1 * 100)}`, 'Market', Date.parse(forecasts.day + 'T21:00:00Z'));
  const releases = nextReleases((catalysts && catalysts.data) || [], now - 12 * HOUR, 12).filter((r) => r.date >= nyClock(now).date && r.at < now + 4 * DAY).slice(0, 6).map(({ name, kind, date, at }) => ({ name, kind, date, at }));
  return { slot, day, at: now, price, inputs, releases, stocks };
}

/** What SPY did after it: the open to the close (morning), then to the close (midday), that close to the next (close). */
export function moveOf(row, bars) {
  const i = (bars || []).findIndex((b) => dayOf(b) === row.day), b = bars && bars[i];
  if (i < 0) return null;
  const r = row.slot === 'morning' ? b.c / b.o - 1 : row.slot === 'midday' ? (row.price > 0 ? b.c / row.price - 1 : NaN) : bars[i + 1] ? bars[i + 1].c / b.c - 1 : NaN;
  return fin(r) && Math.abs(r) < 0.5 ? Math.round(r * 1e6) / 1e6 : null;
}

/** Graded rows ([{ slot, votes: { id: vote }, move }]) → { [slot]: { [input]: { days, n, right, plain, edge, t, weight } } }.
 *  `plain` = the days its votes would have been right by always saying the usual direction. */
export function recordOf(rows) {
  const out = {};
  for (const slot of SLOT_IDS) {
    const g = (rows || []).filter((r) => r.slot === slot && fin(r.move));
    if (!g.length) continue;
    const usual = g.reduce((s, r) => s + r.move, 0) / g.length, set = (out[slot] = {});
    for (const id of Object.keys(INPUTS)) {
      const v = g.filter((r) => r.votes && r.votes[id]), n = v.length;
      if (!n) continue;
      const e = v.map((r) => r.votes[id] * (r.move - usual)), edge = e.reduce((a, b) => a + b, 0) / n, sd = n > 1 ? Math.sqrt(e.reduce((a, x) => a + (x - edge) ** 2, 0) / (n - 1)) : 0;
      const rec = { days: n, n, right: v.filter((r) => r.votes[id] * r.move > 0).length, plain: v.filter((r) => (usual >= 0 ? 1 : -1) * r.move > 0).length, edge: Math.round(edge * 1e6) / 1e6, t: sd > 0 ? Math.round(edge / (sd / Math.sqrt(n)) * 100) / 100 : 0 };
      set[id] = { ...rec, weight: weightOf(rec) };
    }
  }
  return out;
}

/** → { up, down, flat, lean: 1 | 0 | -1, weighted }: the count, and where the inputs that earned weight point (0 = nowhere). */
export function leanOf(inputs, set) {
  const by = (v) => (inputs || []).filter((x) => x.vote === v && !x.stale).length;
  const w = (inputs || []).filter((x) => !x.stale && set && set[x.id] && set[x.id].weight > 0), s = w.reduce((a, x) => a + x.vote * set[x.id].weight, 0);
  return { up: by(1), down: by(-1), flat: by(0), lean: Math.abs(s) < 0.1 ? 0 : Math.sign(s), weighted: w.length };
}
/** The outlook in one line. */
export function outlookText(o, set) {
  if (!o) return 'No outlook written yet.';
  const l = leanOf(o.inputs, set);
  return `${l.up} input${l.up === 1 ? ' points' : 's point'} up, ${l.down} down, ${l.flat} neither. ` + (l.weighted ? (l.lean ? `The ones that have earned weight point ${l.lean > 0 ? 'up' : 'down'}.` : 'The ones that have earned weight cancel out.') : 'None has beaten the plain average yet, so it is a picture, not a call.');
}
/** An input's record in words ('' while nothing is graded). */
export const inputText = (rec) => (rec && rec.n ? `right ${rec.right} of ${rec.n}, the usual direction alone ${rec.plain}` + (rec.weight ? '' : ', no weight') : '');

/** What an entry is stamped with, so the record can later say whether it mattered: the fresh news on the stock (with or
 *  against the trade) and a release inside the next hour. Null when there is neither. `view` = { releases, stocks, at }. */
export function contextOf(view, symbol, side, now) {
  if (!view || !(now - view.at < DAY)) return null;
  const s = (view.stocks || []).find((x) => x.symbol === symbol && now - x.at < DAY), long = side !== 'short';
  const r = (view.releases || []).filter((x) => x.at > now && x.at - now <= RELEASE_NEAR * MIN).sort((a, b) => a.at - b.at)[0];
  const out = {};
  if (s) out.news = { tone: s.tone, side: s.tone === 'mixed' ? 'mixed' : (s.tone === 'good') === long ? 'with' : 'against', impact: s.impact };
  if (r) out.release = { name: r.name, inMin: Math.max(1, Math.round((r.at - now) / MIN)) };
  return s || r ? out : null;
}
/** The stamp in words, for the entry's reason ('' without one). */
export const contextText = (c) => (!c ? '' : (c.news ? ` News on it today is ${c.news.tone}${c.news.side === 'mixed' ? '' : `, ${c.news.side} this trade`}.` : '') + (c.release ? ` ${c.release.name} is due in ${c.release.inMin} minutes.` : ''));
