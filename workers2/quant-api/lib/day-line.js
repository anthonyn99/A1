// A watchlist row's line, by the rule TradeHub's own Watchlist draws it with: the twin of A1-Priv TradeHub/ui/sparkline.js
// sparkLine (and core/clock.js tradeDate), for the phone widget (lib/widget-rows.js). A1-Priv tests/widget-lines.test.js
// fails when the two answer differently: change both together (rulebook 28).
import { nyClock } from './time.js';
import { addDays, isTradingDay } from './holidays.js';
import { isCrypto } from './crypto.js';

const OPEN = 570, CLOSE = 960, ROLL = 1200, OVERNIGHT_START = '2026-12-06';
/** The trade date of a moment: the 8 PM-to-8 PM day, named for the trading day it leads into. */
export function tradeDate(ms) {
  const c = nyClock(ms);
  if (!(c.minutes >= ROLL && c.date >= OVERNIGHT_START)) return c.date;
  let d = addDays(c.date, 1);
  for (let i = 0; i < 10 && !isTradingDay(d); i++) d = addDays(d, 1);
  return d;
}
const inHours = (b) => { const m = nyClock(b.t).minutes; return m >= OPEN && m < CLOSE; };
function sessionDay(bars) {
  for (let i = bars.length - 1; i >= 0; i--) if (inHours(bars[i])) return nyClock(bars[i].t).date;
  return null;
}
function closeBefore(daily, bars, day) {
  const d = (daily || []).filter((b) => b && b.c > 0 && nyClock(b.t + 43_200_000).date < day).pop()
    || bars.filter((b) => inHours(b) && nyClock(b.t).date < day).pop();
  return d ? d.c : null;
}
/** `r` = { sym, daily, intraday, closes, todays }; `px` the live price, `ref` the close its change is measured from. */
export function sparkLine(r, px, ref = null, now = Date.now()) {
  const bars = r.intraday, end = px != null && Number.isFinite(px) ? [px] : [];
  if (bars && bars.length && ref != null && Number.isFinite(ref)) {
    if (isCrypto(r.sym)) return [ref, ...bars.filter((b) => b.t >= now - 86_400_000).map((b) => b.c), ...end].filter(Number.isFinite);
    const day = sessionDay(bars) || tradeDate(bars[bars.length - 1].t);
    const start = day === tradeDate(now) ? ref : closeBefore(r.daily, bars, day) ?? ref;
    return [start, ...bars.filter((b) => tradeDate(b.t) >= day).map((b) => b.c), ...end].filter(Number.isFinite);
  }
  const c = r.closes || [];
  if (!end.length || !c.length) return c.slice(-30);
  return [...(r.todays ? c.slice(0, -1) : c), px].slice(-30);
}
/** The twin of ui/rail-data.js dailyRow. */
export function dailyRow(daily, today) {
  const prior = daily.filter((b) => nyClock(b.t + 43_200_000).date < today);
  return { daily, closes: daily.map((b) => b.c), prevClose: prior.length ? prior[prior.length - 1].c : null, todays: daily.length > prior.length };
}
