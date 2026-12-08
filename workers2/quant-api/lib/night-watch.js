// The order watch overnight (Batch 5 D2, the 23-hour market; A1-Priv docs/TradeHub/quant-desk.md).
// The cron watches paper orders 04:00-20:00 New York on trading days. Outside those hours an order can still fill in the
// overnight session (21:00-04:00), so placing one that may work then arms the watch, and the watch disarms itself once
// no order is open: overnight reads happen only while such an order exists (rulebook 22, no idle polling).
import { nyClock } from './time.js';
import { isTradingDay } from './holidays.js';

export const NIGHT_KEY = 'orderwatch:night';
const DAY = 86_400_000;
const OPEN = new Set(['new', 'accepted', 'pending_new', 'partially_filled', 'held', 'pending_replace', 'pending_cancel', 'accepted_for_bidding', 'calculated']);

/** 04:00-20:00 New York on a trading day: the hours the cron already watches. */
export function dayHours(ms) { const c = nyClock(ms); return c.minutes >= 240 && c.minutes < 1200 && isTradingDay(c.date); }
/** 20:00-04:00 on a night that leads into a trading day (the break and the overnight session): the only time the armed
 *  watch is even looked up, so a weekend or holiday minute costs no read at all. */
export function nightWindow(ms) {
  const c = nyClock(ms);
  if (c.minutes >= 1200) return isTradingDay(nyClock(ms + 5 * 3600_000).date);   // after 20:00: is tomorrow a trading day?
  return c.minutes < 240 && isTradingDay(c.date);
}
/** 21:00-04:00 New York on a night that leads into a trading day: the exchanges' overnight session (from 2026-12-06). */
export const OVERNIGHT_START = '2026-12-06';
export function overnightSession(ms) {
  const c = nyClock(ms);
  if (c.minutes >= 1260) return c.date >= OVERNIGHT_START && isTradingDay(nyClock(ms + 5 * 3600_000).date);
  return c.minutes < 240 && c.date > OVERNIGHT_START && isTradingDay(c.date);
}
/** How long an order placed at `ms` may work: a day (an overnight DAY order lives to 8 PM next day), past closed days;
 *  a GTC order for up to 90 days (the watch still disarms itself the first night no order is open). */
export function nightUntil(ms, o = null) {
  if (o && String(o.time_in_force || '').toLowerCase() === 'gtc') return ms + 90 * DAY;
  let u = ms + DAY; while (!isTradingDay(nyClock(u).date)) u += DAY; return u;
}
/** Does this order arm the watch? A Webull Overnight / 24 hours order always; an extended-hours order placed after hours;
 *  an extended-hours GTC order whenever it is placed (it can still be working when the overnight session opens). */
export const armsNight = (o, ms) => !!(o && (o.session === 'night' || o.session === 'all_day'
  || (o.extended_hours && (!dayHours(ms) || String(o.time_in_force || '').toLowerCase() === 'gtc'))));
/** Open orders (and legs) in a broker's list. */
export const openCount = (orders) => (orders || []).filter((o) => OPEN.has(String((o && o.status) || '').toLowerCase())).length;

export async function armNight(env, o, ms) {
  if (!armsNight(o, ms)) return false;
  await env.DB.prepare('INSERT INTO meta (k, v, at) VALUES (?, ?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v, at = excluded.at').bind(NIGHT_KEY, String(Math.max(nightUntil(ms, o), await armedUntil(env))), ms).run().catch(() => {});
  return true;
}
/** The armed watch's end, 0 when none: arming never shortens a longer watch (a GTC order placed before a DAY one). */
async function armedUntil(env) {
  const r = await env.DB.prepare('SELECT v FROM meta WHERE k = ?').bind(NIGHT_KEY).first().catch(() => null);
  return (r && Number(r.v)) || 0;
}
export async function nightArmed(env, ms) {
  const r = await env.DB.prepare('SELECT v FROM meta WHERE k = ?').bind(NIGHT_KEY).first().catch(() => null);
  return !!(r && Number(r.v) > ms);
}
export const disarmNight = (env) => env.DB.prepare('DELETE FROM meta WHERE k = ?').bind(NIGHT_KEY).run().catch(() => {});
