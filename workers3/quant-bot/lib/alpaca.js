// The bot uses a dedicated Alpaca account on the paper host. Intraday bars come from IEX (live, free);
// daily bars come from SIP, the whole market's tape, so the bot and the strategist's replay read the same closes.
// The free plan refuses SIP's newest 15 minutes, so a daily request ends 16 minutes ago.
export const SIP_DELAY = 16 * 60_000;
export const ALPACA_PAPER = 'https://paper-api.alpaca.markets';
export const ALPACA_DATA = 'https://data.alpaca.markets';
export const BROKER_TF = { '1m': '1Min', '5m': '5Min', '15m': '15Min', '30m': '30Min', '1h': '1Hour', '1d': '1Day', '1w': '1Week' };
const SYMBOL = /^[A-Z][A-Z0-9.-]{0,9}$/;

export class AlpacaError extends Error {
  constructor(status, detail) {
    super('Alpaca ' + status + (detail ? ': ' + detail : ''));
    this.status = status;
  }
}

export function paperBroker(env, fetchFn = fetch) {
  if (!env.BOT_ALPACA_KEY || !env.BOT_ALPACA_SECRET) throw new Error('The dedicated Alpaca paper account is not configured');
  return alpacaBroker({ key: env.BOT_ALPACA_KEY, secret: env.BOT_ALPACA_SECRET, trade: ALPACA_PAPER }, fetchFn);
}

/** One Alpaca account: its keys and its trading host (orders, positions, the account). Market data always comes from
 *  ALPACA_DATA. Batch 13: Helios Live is a second account on the same paper host (lib/live.js liveBroker). */
export function alpacaBroker({ key, secret, trade }, fetchFn = fetch) {
  if (!key || !secret || !trade) throw new Error('An Alpaca account needs its key, secret and host');
  const headers = {
    'APCA-API-KEY-ID': key,
    'APCA-API-SECRET-KEY': secret,
    'content-type': 'application/json',
  };
  async function send(base, path, { method = 'GET', body: input } = {}) {
    const response = await fetchFn(base + path, { method, headers, redirect: 'manual', signal: AbortSignal.timeout(8000),
      ...(input ? { body: JSON.stringify(input) } : {}) });
    // Workers rejects redirect:'error' (needs a compat flag), so refuse any redirect here instead.
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) throw new AlpacaError(response.status, 'unexpected redirect');
    if (response.status === 204) return [];
    const body = await response.json().catch(() => null);
    if (!response.ok) throw new AlpacaError(response.status, typeof body?.message === 'string' ? body.message.slice(0, 180) : '');
    if (body == null) throw new Error('Alpaca returned no JSON for ' + path.split('?')[0]);
    return body;
  }

  return {
    clock: () => send(trade, '/v2/clock'),
    calendar: (day) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('Invalid market day');
      return send(trade, '/v2/calendar?start=' + day + '&end=' + day);
    },
    account: () => send(trade, '/v2/account'),
    positions: () => send(trade, '/v2/positions'),
    orders: () => send(trade, '/v2/orders?status=open&nested=true&limit=500'),
    submit: (body) => send(trade, '/v2/orders', { method: 'POST', body }),
    /** One symbol's finished orders placed since `after`, newest first (lib/orders.js repairFills: an exit whose answer was lost). */
    ended: (symbol, after) => {
      if (!SYMBOL.test(symbol)) throw new Error('Invalid order symbol');
      return send(trade, '/v2/orders?' + new URLSearchParams({ status: 'closed', symbols: symbol, after: new Date(after).toISOString(), direction: 'desc', limit: '50' }));
    },
    orderWithLegs: (id) => send(trade, '/v2/orders/' + encodeURIComponent(id) + '?nested=true')
      .catch((e) => { if (e.status === 404) return null; throw e; }),
    orderByClient: (id) => send(trade, '/v2/orders:by_client_order_id?client_order_id=' + encodeURIComponent(id)).catch((e) => { if (e.status === 404) return null; throw e; }),
    cancel: (id) => send(trade, '/v2/orders/' + encodeURIComponent(id), { method: 'DELETE' }),
    // D5: move a resting stop (a bracket's stop leg too). Alpaca answers with the replacing order (a new id).
    replace: (id, body) => send(trade, '/v2/orders/' + encodeURIComponent(id), { method: 'PATCH', body }),
    position: (symbol) => {
      if (!SYMBOL.test(symbol)) throw new Error('Invalid position symbol');
      return send(trade, '/v2/positions/' + encodeURIComponent(symbol)).catch((e) => { if (e.status === 404) return null; throw e; });
    },
    close: (symbol) => {
      if (!SYMBOL.test(symbol)) throw new Error('Invalid position symbol');
      return send(trade, '/v2/positions/' + encodeURIComponent(symbol), { method: 'DELETE' });
    },
    cancelAll: () => send(trade, '/v2/orders', { method: 'DELETE' }),
    closeAll: () => send(trade, '/v2/positions?cancel_orders=true', { method: 'DELETE' }),
    fills: (after) => {
      const q = new URLSearchParams({ after: new Date(after).toISOString(), direction: 'asc', page_size: '100' });
      return send(trade, '/v2/account/activities/FILL?' + q);
    },
    /** Every fill since `after`, page by page (HR8 lib/books.js) → { fills, complete: false when `pages` were not enough }. */
    async fillsAll(after, pages = 20) {
      const out = [];
      for (let i = 0, token = null; i < pages; i++) {
        const q = new URLSearchParams({ after: new Date(after).toISOString(), direction: 'asc', page_size: '100', ...(token ? { page_token: token } : {}) });
        const page = await send(trade, '/v2/account/activities/FILL?' + q);
        out.push(...page);
        if (page.length < 100) return { fills: out, complete: true };
        token = page[page.length - 1].id;
      }
      return { fills: out, complete: false };
    },
    /** The stock's splits between two moments, by Alpaca's own list → [{ ex, ratio }] (lib/splits.js). */
    async corporateActions(symbol, from, to) {
      if (!SYMBOL.test(symbol)) throw new Error('Invalid split symbol');
      const day = (ms) => new Date(ms).toISOString().slice(0, 10);
      const { corporate_actions: c = {} } = await send(ALPACA_DATA, '/v1/corporate-actions?' + new URLSearchParams({ symbols: symbol, types: 'forward_split,reverse_split', start: day(from), end: day(to), limit: '100' }));
      return [...(c.forward_splits || []), ...(c.reverse_splits || [])].filter((s) => !s.symbol || s.symbol === symbol).map((s) => ({ ex: String(s.ex_date).slice(0, 10), ratio: s.new_rate / s.old_rate }));
    },
    asset: (symbol) => {
      if (!SYMBOL.test(symbol)) throw new Error('Invalid asset symbol');
      return send(trade, '/v2/assets/' + encodeURIComponent(symbol));
    },
    /** The last IEX trade of each symbol → { SYM: price } (the Scanner lanes check a signal is not already past). */
    async latest(symbols) {
      if (!symbols.length || symbols.length > 40 || symbols.some((symbol) => !SYMBOL.test(symbol))) throw new Error('Invalid latest-trade request');
      const body = await send(ALPACA_DATA, '/v2/stocks/trades/latest?' + new URLSearchParams({ symbols: symbols.join(','), feed: 'iex' }));
      return Object.fromEntries(Object.entries(body.trades || {}).map(([sym, t]) => [sym, Number(t && t.p)]).filter(([, p]) => p > 0));
    },
    /** Batch 12 AQ6: the last IEX trade of each symbol with its time → { SYM: { price, at } } (the pre-order check). */
    async latestTrades(symbols) {
      if (!symbols.length || symbols.length > 40 || symbols.some((symbol) => !SYMBOL.test(symbol))) throw new Error('Invalid latest-trade request');
      const body = await send(ALPACA_DATA, '/v2/stocks/trades/latest?' + new URLSearchParams({ symbols: symbols.join(','), feed: 'iex' }));
      return Object.fromEntries(Object.entries(body.trades || {}).map(([sym, t]) => [sym, { price: Number(t && t.p), at: Date.parse(t && t.t) }]).filter(([, q]) => q.price > 0 && Number.isFinite(q.at)));
    },
    async bars(symbols, tf, start, end, feedOverride = null) {   // feedOverride: 'sip' for the overnight guard (lib/night-guard.js)
      if (!symbols.length || symbols.length > 40 || symbols.some((symbol) => !SYMBOL.test(symbol)) || !Object.hasOwn(BROKER_TF, tf) || start >= end) throw new Error('Invalid bars request');
      const daily = tf === '1d' || tf === '1w';
      if (daily) end = Math.min(end, Date.now() - SIP_DELAY);
      const bars = Object.fromEntries(symbols.map((symbol) => [symbol, []]));
      if (start >= end) return bars;
      const q = new URLSearchParams({
        symbols: symbols.join(','), timeframe: BROKER_TF[tf], start: new Date(start).toISOString(), end: new Date(end).toISOString(),
        feed: feedOverride === 'sip' ? 'sip' : daily ? 'sip' : 'iex', adjustment: tf === '1w' ? 'split,spin-off' : 'split', limit: '10000',   // years of weeks: a spin-off inside them is not a price fall
      });
      for (let page = 0; page < 16; page++) {
        const body = await send(ALPACA_DATA, '/v2/stocks/bars?' + q);
        for (const symbol of symbols) {
          for (const row of body.bars?.[symbol] || []) {
            const t = Date.parse(row.t);
            if ([t, row.o, row.h, row.l, row.c, row.v].every(Number.isFinite)) bars[symbol].push([t, row.o, row.h, row.l, row.c, row.v]);
          }
        }
        if (!body.next_page_token) return bars;
        q.set('page_token', body.next_page_token);
      }
      throw new Error('Alpaca history exceeded the page limit');
    },
  };
}
