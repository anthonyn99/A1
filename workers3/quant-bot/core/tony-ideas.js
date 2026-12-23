// COPY of A1-Priv TradeHub/core/tony-ideas.js, made by A1-Priv tools/sync-core.mjs. Edit the original, then run it again.
// TradeHub core: Tony's ideas for the Scouts (Batch 16 HR3, docs/TradeHub/helios-refine-6.md). Pure; the page, quant-bot
// (a copy, tools/sync-core.mjs) and the PC's runner (tools/strat/research.mjs) read one set of rules. (core/ideas.js is
// another thing: the Scanner's nightly long-term ideas.)
//   readDesk(text)            which desk an idea is for, from its words → { desk, sure, why }
//   ideaAnswers(list, ids)    the Scout's answer about the ideas it was given, cleaned
//   settleIdea(idea, rec)     what a finished run means for an idea it took → done, or back in the queue with a reason
//   nextLook(role, now)       when that desk's Scout runs next (ms)
//   ideaLine(path)            the result in one plain sentence
// An idea is never lost: only a run that really tested it (or three failed tries) ends it.
import { nyClock } from './clock.js';
import { isTradingDay, nyseHalfDays, addDays, weekFirstTradingDay } from './holidays.js';
import { ROLES, roleName } from './roles.js';

export const IDEA_MIN = 8, IDEA_MAX = 1500, IDEA_TRIES = 3;
/** Ideas one run tests: each needs up to three backtests and its own answer. */
export const IDEAS_PER_RUN = 3;

// A lookback is not a holding time: "3-month high", "20-day average" are taken out before the words are read.
const LOOKBACK = /\b\d+[- ]?(?:day|week|month|year|d|w|m)s?[- ](?:highs?|lows?|moving|average|avg|ma|sma|ema|range|breakouts?|returns?|lookback|old)\b/g;
const CUES = {
  scalp: [[/\bscalp\w*/g, 6], [/\b(?:hold|held|holding|exit|out|close)(?: it| them)?(?: for| in| within| after| about| at most| under)* \d+(?: ?(?:-|to) ?\d+)? ?min(?:ute)?s?\b/g, 4],
    [/\b(?:quick in and out|in and out|a few minutes|within minutes|seconds)\b/g, 4], [/\b[12][- ]?(?:m|min|minute)\b(?: (?:bars?|charts?|candles?))?/g, 3]],
  day: [[/\b(?:day ?-?trad\w*|intraday|same[- ]day)\b/g, 5], [/\b(?:by|before|into|at) the close\b|\bflat by\b|\bend of (?:the )?day\b/g, 3],
    [/\b(?:opening range|opening drive|orb|vwap|gap(?:s|ped|ping)?(?:[- ](?:up|down|and go|fill|fade)s?)?|premarket|pre-market|power hour|first (?:\d+ min(?:ute)?s?|half hour|hour)|morning|afternoon|midday|lunch|(?:at|off|after) the open|today)\b/g, 2],
    [/\b(?:5|10|15|30)[- ]?(?:m|min|minute)\b(?: (?:bars?|charts?|candles?))?/g, 2]],
  swing: [[/\bswing\w*/g, 6], [/\b(?:hold|held|holding|exit|sell|out)(?: it| them)?(?: for| in| within| after| about| at most| up to)* (?:a few|a couple of|several|\d+(?: ?(?:-|to) ?\d+)?) ?(?:trading )?(?:days?|weeks?|sessions?)\b/g, 5],
    [/\bfor (?:a few|a couple of|several|an?|\d+(?: ?(?:-|to) ?\d+)?) ?(?:trading )?(?:days?|weeks?|sessions?)\b/g, 4], [/\b(?:multi[- ]day|multi[- ]week|overnight|next (?:day|week)|days hold|\d+[- ]day hold)\b/g, 4],
    [/\b(?:daily|4h|4-hour|1d) (?:bars?|charts?|candles?|close)\b/g, 2], [/\b(?:earnings drift|after earnings|sector rotation|pullback in an uptrend)\b/g, 2]],
  invest: [[/\binvest\w*/g, 6], [/\b(?:long[- ]term|buy and hold|for (?:a few |several |many |\d+(?: ?(?:-|to) ?\d+)? ?)?(?:months|quarters|years)|(?:hold|held|holding)(?: it| them)?(?: for)? (?:a few |several |\d+(?: ?(?:-|to) ?\d+)? ?)?(?:months|quarters|years))\b/g, 5],
    [/\b(?:dividends?|accumulat\w*|dca|dollar[- ]cost)\b/g, 4], [/\b(?:undervalued|valuation|fundamentals?|p\/e|quality (?:names|stocks|companies))\b/g, 2], [/\bweekly (?:bars?|charts?|candles?|close)\b/g, 2]],
};

/** Which desk an idea is for, from its words. `sure` is false when nothing in them says how long to hold: the next Scout
 *  to run then reads it and picks the desk itself. `why` quotes the words that decided. */
export function readDesk(textIn) {
  const t = ' ' + String(textIn || '').toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').replace(LOOKBACK, ' ') + ' ';
  const hits = Object.fromEntries(ROLES.map((r) => [r, { n: 0, words: [] }]));
  for (const r of ROLES) for (const [re, w] of CUES[r]) for (const m of new Set(t.match(re) || [])) { hits[r].n += w; hits[r].words.push(m.trim()); }
  const short = /\bshort(?:s|ing)?\b(?![- ](?:term|squeeze|interest|cover\w*|float))/.test(t);
  const order = [...ROLES].sort((a, b) => hits[b].n - hits[a].n);   // a tie keeps ROLES order, so Day first
  const top = hits[order[0]], next = hits[order[1]];
  if (top.n < 2) return { desk: 'day', sure: false, why: 'Nothing in the words says how long to hold it, so the next Scout to run reads it and picks the desk.' };
  // Swing and Invest trade long only, so a short that would be held for days goes to Day.
  if (short && (order[0] === 'swing' || order[0] === 'invest')) return { desk: 'day', sure: false, why: 'It reads as a short held for days, and Helios closes every short the same day, so the Day Scout tests it inside one session.' };
  const words = [...new Set(top.words)], quoted = words.filter((w) => !words.some((o) => o !== w && o.includes(w))).slice(0, 3).map((x) => '"' + x + '"').join(', ');
  const sure = top.n - next.n >= 2;
  return { desk: order[0], sure, why: (quoted ? 'From your words: ' + quoted + '.' : 'From your words.') + (sure ? '' : ` It could also be ${roleName(order[1])}, so the Scout that reads it may move it.`) };
}

/** A run that failed for a reason that says nothing about the idea: Claude's limit, the day's budget, a run cut short. */
export const notTheIdea = (rec) => !!(rec && rec.usage && (rec.usage.limited || rec.usage.resume_at))
  || /already ran \d+ times today|did not finish: the run stopped|hit your [\w -]*limit|usage limit|rate limit|limit reached|out of (?:extra |free )?(?:usage|messages)/i.test(String((rec && rec.summary) || ''));

const clip = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ').slice(0, n) : null);
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const pfOf = (x) => (x === Infinity ? 99 : num(x));
const ownOf = (o) => (o && Array.isArray(o.symbols) ? { symbols: o.symbols.slice(0, 5).map(String), trades: num(o.trades) || 0, pf: pfOf(o.pf), winRate: num(o.winRate) } : null);
/** One of the run's result rows, as the idea's path keeps it. */
const resultOf = (r) => {
  const p = r.report || {}, own = ownOf(r.own);
  return { id: r.id, version: r.version ?? null, name: clip(r.name, 80) || r.id, side: r.side === 'short' ? 'short' : 'long', role: ROLES.includes(r.role) ? r.role : p.role || null, pass: r.pass === true,
    reason: r.pass ? null : clip((r.reasons || [])[0], 240), trades: num(p.trades), pf: pfOf(p.profitFactor), winRate: num(p.winRate), stored: r.published === true || r.unchanged === true, ...(own ? { own } : {}) };
};
/** The Scout's answer about ideas it was given (`ids`): only those, only known fields, clipped. */
export function ideaAnswers(list, ids) {
  const out = new Map();
  for (const a of Array.isArray(list) ? list : []) {
    const id = Number(a && a.id);
    if (!ids.includes(id) || out.has(id)) continue;
    out.set(id, { id, read: clip(a.read, 500), desk: ROLES.includes(a.desk) ? a.desk : null, why: clip(a.why, 300), verdict: clip(a.verdict, 600), untestable: clip(a.untestable, 300),
      tickers: [...new Set((Array.isArray(a.tickers) ? a.tickers : []).map((s) => String(s).trim().toUpperCase()).filter((s) => /^[A-Z][A-Z.-]{0,6}$/.test(s)))].slice(0, 5) });
  }
  return [...out.values()];
}

/** "PF 1.31", "no losses", or null. */
export const pfText = (x) => (x == null ? null : x >= 99 ? 'no losses' : 'PF ' + x.toFixed(2));
const nums = (r) => (r.trades == null ? '' : ' (' + [r.trades + ' trade' + (r.trades === 1 ? '' : 's'), r.trades ? pfText(r.pf) : null].filter(Boolean).join(', ') + ')');
/** The result in one sentence, for the Board, the alert and Iris. */
export function ideaLine(path) {
  const rs = (path && path.results) || [], won = rs.filter((r) => r.pass);
  if (won.length) return `Passed the Gate: ${won[0].name}${nums(won[0])}. It starts in shadow and moves to paper when its record earns it.`;
  if (rs.length) return `Did not pass the Gate: ${rs[0].reason || 'no reason given'}${nums(rs[0])}.${rs.some((r) => r.stored) ? ' It still runs in shadow, with no money, to see how it does.' : ''}`;
  if (path && path.untestable) return 'It cannot be tested: ' + path.untestable;
  return (path && path.verdict) || 'Tested.';
}

/**
 * What a run's end means for one idea it took. `idea` = { id, note, role, tries, path }; `rec` = the posted run
 * { id, outcome, summary, usage, results, ideas }. → { done, outcome, role, tries, path, status, result }
 * `status` is the Board task's. Tested (or honestly untestable) ends it; anything else puts it back in the queue, and
 * the third failure that was about the idea ends it as failed.
 */
export function settleIdea(idea, rec) {
  const before = idea.path && typeof idea.path === 'object' ? idea.path : {}, role = ROLES.includes(idea.role) ? idea.role : 'day';
  const back = (note, counts) => {
    const tries = (Number(idea.tries) || 0) + (counts ? 1 : 0), dead = tries >= IDEA_TRIES, path = { ...before, note: clip(note, 300), run: rec.id };
    return { done: dead, outcome: dead ? 'failed' : null, role, tries, path, status: dead ? 'failed' : 'queued', result: dead ? `Not tested after ${IDEA_TRIES} tries: ${path.note}` : 'Back in the queue: ' + path.note };
  };
  if (rec.outcome === 'failed') return back(String(rec.summary || 'the run failed').split('\n')[0], !notTheIdea(rec));
  const ans = (Array.isArray(rec.ideas) ? rec.ideas : []).find((a) => a && Number(a.id) === Number(idea.id)) || null;
  const rows = (Array.isArray(rec.results) ? rec.results : []).filter((r) => r && 'pass' in r && Number(r.idea) === Number(idea.id));
  const ran = rows.filter((r) => r.report);
  const verdict = clip(ans && ans.verdict, 600), untestable = clip(ans && ans.untestable, 300);
  if (!ran.length && !untestable && !(verdict && verdict.length >= 20 && !rows.length)) {
    return back(rows.length ? 'the strategy written for it could not run: ' + ((rows[0].reasons || [])[0] || 'no reason given') : 'the Scout did not test it in that run', true);
  }
  const results = ran.map(resultOf).sort((a, b) => Number(b.pass) - Number(a.pass)).slice(0, 4);
  const desk = (results[0] && ROLES.includes(results[0].role) ? results[0].role : null) || (ans && ROLES.includes(ans.desk) ? ans.desk : null) || role;
  const path = { words: before.words || null, read: clip(ans && ans.read, 500), why: clip(ans && ans.why, 300), verdict, ...(untestable && !results.length ? { untestable } : {}),
    ...(desk !== role ? { from: role } : {}), run: rec.id, results };
  const outcome = results.some((r) => r.pass) ? 'passed' : results.length ? 'refused' : untestable ? 'untestable' : 'no-edge';
  return { done: true, outcome, role: desk, tries: Number(idea.tries) || 0, path, status: 'done', result: clip(ideaLine(path), 600) };
}

const START = { day: 8 * 60 + 40, midday: 12 * 60 + 15, scalpSat: 13 * 60 };
/** When a desk's Scout runs next (ms): Day before the open on the week's first trading day, Swing at midday (not on a Wednesday or a half day) and after
 *  the close, Invest on Wednesday after the close and on Saturday morning, Scalp on Saturday afternoon (research.mjs AT,
 *  2026-12-23). Null when none is found within ten days. */
export function nextLook(role, now = Date.now()) {
  const c = nyClock(now);
  for (let i = 0; i < 10; i++) {
    const date = addDays(c.date, i), dow = new Date(date + 'T12:00:00Z').getUTCDay(), open = isTradingDay(date), half = open && nyseHalfDays(Number(date.slice(0, 4))).has(date);
    const post = half ? 13 * 60 + 25 : 16 * 60 + 25;
    const swingAt = !open ? null : !half && dow !== 3 && !(i === 0 && START.midday <= c.minutes) ? START.midday : post;
    const m = role === 'invest' ? (dow === 6 ? 10 * 60 + 45 : dow === 3 && open ? post : null) : role === 'scalp' ? (dow === 6 ? START.scalpSat : null) : !open ? null : role === 'swing' ? swingAt : weekFirstTradingDay(date) === date ? START.day : null;
    if (m == null || (i === 0 && m <= c.minutes)) continue;
    const at = now + (i * 1440 + m - c.minutes) * 60_000, off = nyClock(at).minutes - m;   // a clock change in between moves it by an hour
    return Math.floor((at - (Math.abs(off) < 120 ? off : 0) * 60_000) / 60_000) * 60_000;
  }
  return null;
}
