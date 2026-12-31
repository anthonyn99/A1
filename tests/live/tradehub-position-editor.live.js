// An open Helios position's window (A1-Priv TradeHub/ui/position-editor.js; Tony 2026-12-28) in the real page, on a desktop,
// a tablet and a phone: the chart with its lines, a stop dragged and typed, what is refused, Save, Lock in profit, Close position, and that
// none of it can be reached by Iris. The bot is played here; its own rules are tests/quant-bot-by-hand.test.js and tests/quant-bot-lock.test.js.
// Run: CDP_PORT=9472 [W=390] node tests/live/tradehub-position-editor.live.js   (about a minute; SHOTS_DIR=... keeps pictures)
'use strict';
const { connect, sleep } = require('./cdp.js');
const { quantApi, driver, PAGE_SETUP, CLOCK } = require('./quant-mock.js');
const { BOT, fakeBot } = require('./cortex-mock.js');
let fail = 0;
const ok = (name, cond, extra) => { if (!cond) fail++; console.log((cond ? '  ok   ' : '  FAIL ') + name + (cond || extra === undefined ? '' : '  -> ' + JSON.stringify(extra).slice(0, 700))); };
const D = 86400000;

(async () => {
  const api = quantApi(), bot = fakeBot(), base = api.mock.handle.bind(api.mock);
  const sent = [];
  let book, refuse = null, state = 'closed', lockState = 'locked';
  /** Sold and, for 'locked', bought back a few cents on: what quant-bot answers and what the journal then holds. */
  const lockIn = (t, note) => {
    const long = t.side === 'long', px = last[t.symbol], back = Math.round((px + (long ? 0.02 : -0.02)) * 100) / 100, n = (t.locks?.length || 0) + 1, avg = t.locks?.at(-1)?.bought ?? t.entry, banked = Math.round((px - avg) * 4 * (long ? 1 : -1) * 100) / 100, all = lockState === 'locked', why = all ? undefined : 'Alpaca said: insufficient buying power';
    delete t.locking; t.fills.push({ id: t.id + 's' + n, side: long ? 'sell' : 'buy', at: CLOCK - 60000 + n * 2000, qty: 4, price: px }); if (all) t.fills.push({ id: t.id + 'b' + n, side: long ? 'buy' : 'sell', at: CLOCK - 59000 + n * 2000, qty: 4, price: back });
    t.locks = [...(t.locks || []), { n, at: CLOCK - 60000 + n * 2000, qty: 4, avg, sold: px, bought: all ? back : null, back: all ? 4 : 0, banked, cost: all ? 0.08 : null, note, result: all ? 'locked' : 'sold', ...(why ? { why } : {}) }];
    if (!all) Object.assign(t, { status: 'closed', closed: CLOCK, pnl: Math.round((px - t.entry) * 4 * (long ? 1 : -1) * 100) / 100, r: 1, closedBy: 'tony', closeNote: note, exitWhy: `Profit locked in by Tony at $${px}.` });
    return { ok: true, state: lockState, symbol: t.symbol, sold: px, bought: all ? back : null, banked, qty: 4, ...(why ? { why } : {}) };
  };
  const make = (id, symbol, side, entry, stop, target, extra = {}) => ({ id, strategy: 'rs-momentum-swing', version: 1, symbol, side, opened: CLOCK - 6 * D, closed: CLOCK - 6 * D, pnl: null, r: null, status: 'held', entry, stop, stopNow: stop, target,
    why: 'fixture', stopMoves: [], fills: [{ id: id + 'f', side: side === 'long' ? 'buy' : 'sell', at: CLOCK - 6 * D, qty: 4, price: entry }], hold: { tf: '1d', bars: 15, style: 'swing', side }, ...extra });
  const mock = { ...api.mock, patterns: [...api.mock.patterns, BOT + '/*'], handle: (req) => {
    if (!req.url.startsWith(BOT)) return base(req);
    const u = new URL(req.url);
    if (req.method === 'GET' && u.pathname === '/trades') return { json: { ok: true, trades: Object.values(book) } };
    if (req.method === 'POST' && /^\/trades\//.test(u.pathname)) {
      const b = JSON.parse(req.postData || '{}'), t = book[b.id];
      sent.push([u.pathname, b]);
      if (refuse) return { status: 502, json: { ok: false, error: refuse, stop: t.stopNow, target: t.target } };
      if (u.pathname === '/trades/levels') { if (b.stop) t.stopNow = b.stop; if (b.target) t.target = b.target; t.hand = { stop: b.stop ?? t.hand?.stop ?? null, target: b.target ?? t.hand?.target ?? null }; return { json: { ok: true, stop: t.stopNow, target: t.target } }; }
      if (u.pathname === '/trades/lock') {
        if (b.undo) { delete t.locking; return { json: { ok: true, state: 'open' } }; }
        if (lockState === 'queued' || lockState === 'soon') { t.locking = { step: lockState === 'queued' ? 'asked' : 'buying', at: CLOCK, qty: 4, ...(lockState === 'soon' ? { sold: last[t.symbol] } : {}) }; if (lockState === 'soon') t.fills.push({ id: b.id + 'z', side: 'sell', at: CLOCK, qty: 4, price: last[t.symbol] }); return { json: { ok: true, state: lockState } }; }
        if (lockState === 'part') { const px = last[t.symbol], banked = Math.round(Math.abs(px - t.entry) * 100) / 100, out = { sold: px, bought: null, banked, qty: 1, why: 'Alpaca covered only 1 share of 4' }; t.fills.push({ id: b.id + 'h', side: t.side === 'long' ? 'sell' : 'buy', at: CLOCK, qty: 1, price: px }); t.locks = [{ n: 1, at: CLOCK, avg: t.entry, back: 0, cost: null, note: null, result: 'part', ...out }]; return { json: { ok: true, state: 'part', ...out, held: 3 } }; }
        return { json: lockIn(t, b.note) };
      }
      if (u.pathname === '/trades/note') { t.closeNote = b.note || undefined; return { json: { ok: true, note: b.note || null } }; }
      if (b.undo) { delete t.closeNote; delete t.closeAsked; return { json: { ok: true, state: 'open' } }; }
      if (b.note) t.closeNote = b.note;
      if (state === 'queued') { t.closeAsked = CLOCK; return { json: { ok: true, state } }; }
      const px = last[t.symbol];
      Object.assign(t, { status: 'closed', closed: CLOCK, closedBy: 'tony', exitWhy: `Closed manually by Tony at $${px}.`, pnl: Math.round((px - t.entry) * 4 * (t.side === 'long' ? 1 : -1) * 100) / 100 });
      t.fills.push({ id: b.id + 'x', side: t.side === 'long' ? 'sell' : 'buy', at: CLOCK, qty: 4, price: px });
      return { json: { ok: true, state: 'closed', qty: 4, price: px } };
    }
    return bot.handle(req);
  } };
  const last = {};
  const c = await connect({ mock }), errs = [];
  try {
    await c.send('Page.enable'); await c.send('Runtime.enable');
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP });
    c.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
    const { js, until, size, boot, tab, shot } = driver(c);
    const P = "document.querySelector('[data-position-editor]')", q = (sel) => `${P}.querySelector('${sel}')`, val = (k) => js(`return Number(${q(`[data-level="${k}"]`)}.value);`), note = () => js(`return ${q('[data-position-note]')}.textContent;`);
    const open = async (sym) => { await js(`document.querySelector('[data-open-pos="${sym}"]').click(); 1`); return until(`${P} && ${P}.dataset.positionEditor === '${sym}' && ${q('[data-line="stop"]')} && !${q('[data-line="stop"]')}.hidden`, 12000); };
    const shut = async () => { await js("window._tbOps.journal.closeModal(); 1"); await until(`!${P}`); };
    const type = (k, v) => js(`var i=${q(`[data-level="${k}"]`)}; i.focus(); i.value='${v}'; i.dispatchEvent(new Event('input',{bubbles:true})); i.blur(); 1`);
    const box = (sel) => js(`var r=${q(sel)}.getBoundingClientRect(); return { x:r.left+r.width/2, y:r.top+r.height/2 };`);
    const drag = async (k, dy, touch, steps = 6) => {
      const a = await box(`[data-line="${k}"]`), x = a.x;
      const ev = (type, y) => (touch ? c.send('Input.dispatchTouchEvent', { type: { mousePressed: 'touchStart', mouseMoved: 'touchMove', mouseReleased: 'touchEnd' }[type], touchPoints: type === 'mouseReleased' ? [] : [{ x, y }] })
        : c.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 }));
      await ev('mousePressed', a.y); for (let i = 1; i <= steps; i++) { await ev('mouseMoved', a.y + dy * i / steps); await sleep(20); } await ev('mouseReleased', a.y + dy); await sleep(150);
    };

    for (const w of process.env.W ? [Number(process.env.W)] : [1504, 1024, 390]) {
      const phone = w < 600, touch = phone;
      console.log('\n' + w + ' px');
      book = {}; refuse = null; state = 'closed'; lockState = 'locked'; sent.length = 0;
      await size(w, phone ? 844 : 950);
      if (touch) await c.send('Emulation.setTouchEmulationEnabled', { enabled: true });
      await boot({ quant: true, ls: { tradehub_journal_view: 'trades' } });
      const Q = JSON.parse(await js("var m=await import(new URL('TradeHub/data/quant.js', location.href).href), r=await m.getQuant().gateway.quotes(['NVDA','AMD','AAPL']); return JSON.stringify(r.quotes);"));
      for (const s of ['NVDA', 'AMD', 'AAPL']) last[s] = Math.round(Q[s].price * 100) / 100;
      const at = (s, k) => Math.round(last[s] * k * 100) / 100;
      book.p1 = make('p1', 'NVDA', 'long', at('NVDA', 0.97), at('NVDA', 0.9), at('NVDA', 1.12)); book.p2 = make('p2', 'AMD', 'short', at('AMD', 1.03), at('AMD', 1.1), at('AMD', 0.9)); book.p3 = make('p3', 'AAPL', 'long', at('AAPL', 1.01), at('AAPL', 0.93), null);
      await tab('cortex'); await js("document.querySelector('[data-ncx-sub=\"journal\"]').click(); 1"); await until("document.querySelector('[data-ncx-jkind]')"); await js(`document.querySelector('[data-ncx-jkind="paper"]').click(); 1`);
      ok('three open positions', await until("document.querySelectorAll('[data-open-pos]').length === 3"));

      ok('NVDA opens on its chart with entry, stop and target drawn', await open('NVDA') && await js(`return ['entry','stop','target'].every(function(k){var e=${P}.querySelector('[data-line="'+k+'"]');return !e.hidden && e.getBoundingClientRect().width>100;});`));
      await until(`/\\d/.test(${q('.tbpe-stat b')}.textContent)`); await sleep(700);
      ok('...each line at its price on the chart, top to bottom', await js(`var y=function(k){return ${P}.querySelector('[data-line="'+k+'"]').getBoundingClientRect().top;};return y('target')<y('entry')&&y('entry')<y('stop');`));
      const fit = await js(`var m=document.querySelector('.tbmd').getBoundingClientRect(); return { page: document.documentElement.scrollWidth<=innerWidth, out:[...${P}.querySelectorAll('button,input,.tbpe-stat,.tbpe-level,.tag')].filter(function(e){var r=e.getBoundingClientRect();return r.width&&(r.left<m.left-0.5||r.right>m.right+0.5||e.scrollWidth>e.clientWidth+1&&e.tagName!=='INPUT');}).map(function(e){return e.className+':'+e.textContent.slice(0,30);}), bare:[...${P}.querySelectorAll('.tbpe-bar button,.tbpe-step')].filter(function(b){return b.getClientRects().length&&parseFloat(getComputedStyle(b).borderTopWidth)<1;}).length };`);
      ok('...nothing cut or sideways, every button outlined', fit.page && !fit.out.length && !fit.bare, fit);
      ok('...nothing to save yet', await js(`return ${q('[data-save-levels]')}.disabled && ${q('[data-undo-levels]')}.hidden;`));
      await shot('pos-open-' + w);

      const s0 = await val('stop'), t0 = await val('target');
      if (phone) await js(`${q('.tbpe-chart')}.scrollIntoView({block:'center'}); 1`), await sleep(250);
      await drag('stop', -22, touch);
      const s1 = await val('stop');
      ok('dragging the stop up raises it, and the field follows', s1 > s0 && s1 < last.NVDA, [s0, s1, last.NVDA]);
      await drag('target', -14, touch);
      ok('dragging the target up raises it too', await val('target') > t0, [t0, await val('target')]);
      await drag('stop', -900, touch);
      ok('the stop cannot be dragged past the last price', await val('stop') < last.NVDA && await val('stop') > last.NVDA * 0.98, [await val('stop'), last.NVDA]);
      ok('...and nothing was sent by any of it', sent.length === 0, sent);
      await shot('pos-drag-' + w);
      await js(`${q('[data-undo-levels]')}.click(); 1`);
      ok('Undo puts both back', await val('stop') === s0 && await val('target') === t0);

      await type('stop', at('NVDA', 1.02));
      ok('a stop over the price is refused before it is sent', /has to be below the last price/.test(await note()) && await js(`return ${q('[data-save-levels]')}.disabled;`), await note());
      await type('stop', 'abc'); ok('...and so are words', /Give the stop a price/.test(await note()));
      await type('stop', at('NVDA', 0.85));
      ok('a looser stop says what more it risks', /risks \$[\d,.]+ more than the one in place/.test(await note()), await note());
      const want = at('NVDA', 0.94);
      await type('stop', want);
      const y = await js(`var L=${q('[data-line="stop"]')}; return L.querySelector('b').textContent;`);
      ok('a typed stop moves its line', Number(y) === want, y);
      const S = '[data-save-levels]', yes = async () => { await js(`${q(S)}.click(); 1`); await sleep(450); await js(`${q(S)}.click(); 1`); };
      await js(`var b=${q(S)}; b.click(); b.click(); 1`); await sleep(450);
      const asks = await js(`var p=${P}, m=p.querySelector('[data-level-changes]'), g=p.querySelector('[data-cancel-close]'); return { ask:p.dataset.asking, q:p.querySelector('.tbpe-ask').textContent, row:m.querySelector('[data-move="stop"]').textContent, target:m.querySelector('[data-move="target"]').hidden, yes:${q(S)}.textContent, no:g.textContent, focus:document.activeElement===g, others:['[data-close-position]','[data-lock-profit]','.tbpe-reason','[data-undo-levels]'].filter(function(x){return p.querySelector(x).getClientRects().length;}), locked:${q('[data-level="stop"]')}.disabled, wide:[...p.querySelectorAll('.tbpe-bar *')].filter(function(e){return e.getClientRects().length&&e.scrollWidth>e.clientWidth+1&&e.clientWidth;}).map(function(e){return e.className;}) };`);
      ok('Save asks first, a double click included: only the stop, before and after', !sent.length && asks.ask === 'save' && /Change the stop on NVDA\?/.test(asks.q) && asks.row.includes(s0.toFixed(2)) && asks.row.includes(want.toFixed(2)) && asks.target, asks);
      ok('...Go back and Confirm alone, on Go back, the levels held still, nothing cut', asks.yes === 'Confirm' && asks.no === 'Go back' && asks.focus && !asks.others.length && asks.locked && !asks.wide.length, asks);
      await shot('pos-ask-' + w);
      await js(`${q('[data-cancel-close]')}.click(); 1`);
      ok('...Go back sends nothing and keeps what was typed', !sent.length && await val('stop') === want && await js(`return ${P}.dataset.asking==='false' && ${q(S)}.textContent==='Save changes';`));
      await type('target', at('NVDA', 1.15)); await type('stop', at('NVDA', 0.85)); await js(`${q(S)}.click(); 1`); await sleep(200);
      ok('...both levels: two rows, and a looser stop still warns', await js(`return ${P}.querySelectorAll('[data-move]:not([hidden])').length===2 && /stop and target/.test(${q('.tbpe-ask')}.textContent);`) && /risks \$[\d,.]+ more/.test(await note()), await note());
      await shot('pos-ask2-' + w);
      await js(`${q('[data-cancel-close]')}.click(); 1`); await type('target', t0); await type('stop', want);
      await yes();
      ok('Save sends only what changed, as Tony', await until(`/Stop saved/.test(${q('[data-position-note]')}.textContent)`) && sent.length === 1 && JSON.stringify(sent[0]) === JSON.stringify(['/trades/levels', { id: 'p1', book: 'paper', confirm: true, by: 'tony', stop: want }]), sent);
      ok('...and it reads Set by you', await until(`${q('.is-stop .chip')}.textContent === 'Set by you'`));
      await shot('pos-saved-' + w);
      refuse = 'The stop stays at $1.00. Alpaca said no'; await type('stop', at('NVDA', 0.95)); await yes();
      ok('a refusal shows in words and keeps what was typed', await until(`/Alpaca said no/.test(${q('[data-position-note]')}.textContent)`) && await val('stop') === at('NVDA', 0.95) && await js(`return !${q('[data-save-levels]')}.disabled;`), [await note(), await val('stop')]);
      refuse = null; await js(`${q('[data-undo-levels]')}.click(); 1`);

      // Lock in profit: sold and bought back, one trade (docs/TradeHub/lock-profit.md).
      const L = '[data-lock-profit]', lockHere = async () => { await js(`${q(L)}.click(); 1`); await sleep(250); await js(`${q(L)}.click(); 1`); };
      ok('Lock in profit is there, outlined, with its icon, beside Close position', await js(`var b=${q(L)}, c=${q('[data-close-position]')}; return b.getClientRects().length===1 && !b.disabled && !!b.querySelector('svg') && getComputedStyle(b).borderTopWidth!=='0px' && Math.abs(b.getBoundingClientRect().top-c.getBoundingClientRect().top)<2;`));
      await type('stop', at('NVDA', 0.95)); ok('...not while a level is unsaved', await js(`return ${q(L)}.disabled && /Save or undo/.test(${q(L)}.title);`)); await js(`${q('[data-undo-levels]')}.click(); 1`);
      const k0 = sent.length;
      await js(`${q(L)}.click(); 1`); await sleep(400);
      ok('it asks first: three figures, the risk in one sentence, his reason', await js(`var f=${q('[data-lock-figures]')}; return !f.hidden && f.children.length===3 && /^4$/.test(f.children[0].lastChild.textContent) && /^\\+\\$/.test(f.children[2].lastChild.textContent) && /can still lose the profit if the price falls to the stop, \\$/.test(${q('.tbpe-ask')}.textContent) && /locking it in/.test(${q('.tbpe-reason label')}.textContent) && ${q('[data-close-position]')}.hidden && ${q('[data-save-levels]')}.hidden;`) && sent.length === k0, await js(`return ${q('.tbpe-bar')}.innerText;`));
      const lf = await js(`var m=document.querySelector('.tbmd').getBoundingClientRect(), B=innerHeight; return [...${P}.querySelectorAll('.tbpe-figs,.tbpe-figs b,[data-lock-profit],[data-cancel-close],.tbpe-ask')].filter(function(e){var r=e.getBoundingClientRect();return r.left<m.left||r.right>m.right+0.5||r.top<0||r.bottom>B+1||e.scrollWidth>e.clientWidth+1&&e.clientWidth;}).map(function(e){return e.className+e.textContent.slice(0,30);});`);
      ok('...all of it on screen, nothing cut', !lf.length, lf); await shot('lock-confirm-' + w);
      await js(`${q('[data-cancel-close]')}.click(); 1`); await sleep(200); ok('...Keep it sends nothing', sent.length === k0 && await js(`return ${q('[data-lock-figures]')}.hidden && !${q('[data-close-position]')}.hidden;`));
      await js(`${q(L)}.click(); 1`); await js(`var b=${q('[data-close-reason]')}; b.value='Took the pop before the Fed'; b.dispatchEvent(new Event('input',{bubbles:true})); ${q(L)}.click(); 1`);
      ok('confirmed, it goes as Tony with his reason, and says what it banked', await until(`/locked in: sold at \\$.*bought back at \\$/.test(${q('[data-position-note]')}.textContent)`) && JSON.stringify(sent[k0]) === JSON.stringify(['/trades/lock', { id: 'p1', book: 'paper', confirm: true, by: 'tony', note: 'Took the pop before the Fed' }]), [sent.slice(k0), await note()]);
      ok('the position stays open with the same levels, its banked profit and a card for the lock', await until(`${P}.dataset.banked === 'true' && ${P}.querySelectorAll('[data-lock-row]').length === 1`) && await js(`return ${P}.dataset.state==='open' && /Took the pop/.test(${q('[data-lock-row]')}.textContent) && /4 shares . first \\$/.test(${P}.querySelector('.tbpe-stats').textContent) && !${q('[data-close-position]')}.hidden;`) && await val('stop') === want, await js(`return ${P}.innerText.slice(0,600);`));
      const lg = await js(`var m=document.querySelector('.tbmd').getBoundingClientRect(); return [...${P}.querySelectorAll('.tbpe-stat,.tbpe-stat b,.tbpe-stat span,.tbpe-lk,.tbpe-lk b,.tbpe-bar button')].filter(function(e){var r=e.getBoundingClientRect();return r.width&&(r.left<m.left-0.5||r.right>m.right+0.5||e.scrollWidth>e.clientWidth+1&&e.clientWidth>0);}).map(function(e){return e.className+':'+e.textContent.slice(0,30);});`);
      ok('...nothing cut or sideways', !lg.length, lg); await shot('lock-done-' + w); if (phone) { await js(`${q('[data-locks]')}.scrollIntoView({block:'center'}); 1`); await sleep(200); await shot('lock-row-' + w); }
      ok('...and right after it there is no new profit to lock in', await js(`return ${q(L)}.disabled && /in profit/.test(${q(L)}.title);`));
      await shut(); ok('its card shows what is banked; still one open trade of 4 shares', await until(`(function(){var c=document.querySelector('[data-open-pos="NVDA"]');return c&&/Banked/.test(c.innerText)&&/4 shares/.test(c.innerText)&&document.querySelectorAll('[data-open-pos]').length===3;})()`), await js(`return document.querySelector('[data-open-pos="NVDA"]').innerText;`)); await shot('lock-card-' + w);
      lockState = 'queued'; await open('AMD'); await sleep(500); await lockHere();
      ok('with the market closed it waits, and can be withdrawn', await until(`${P}.dataset.state === 'lockasked' && !${q('[data-keep-open]')}.hidden && /when the market opens/.test(${q('[data-position-note]')}.textContent)`)); await shot('lock-queued-' + w);
      await js(`${q('[data-keep-open]')}.click(); 1`); ok('...withdrawn', await until(`${P}.dataset.state === 'open' && /^Withdrawn/.test(${q('[data-position-note]')}.textContent)`) && sent.at(-1)[0] === '/trades/lock' && sent.at(-1)[1].undo === true);
      const keepAMD = JSON.parse(JSON.stringify(book.p2)); lockState = 'part'; await lockHere();
      ok('only part of it covered: the rest is still held, and it does not say the trade ended', await until(`${P}.dataset.state === 'open' && /Only 1 share covered.*The other 3 shares are still held/.test(${q('[data-position-note]')}.textContent)`) && await until(`/3 shares/.test(${P}.querySelector('.tbpe-stats').textContent) && !${q('[data-close-position]')}.hidden`), await note()); await shot('lock-part-' + w);
      book.p2 = JSON.parse(JSON.stringify(keepAMD)); await shut(); lockState = 'sold'; await open('AMD'); await sleep(500); await lockHere();
      ok('sold and not bought back: the trade ends there, and it says why', await until(`${P}.dataset.state === 'closed' && /not sold short again: Alpaca said/.test(${q('[data-position-note]')}.textContent)`), await note()); await sleep(300); await shot('lock-sold-' + w); await shut();
      book.p2 = keepAMD; book.p4 = make('p4', 'AAPL', 'long', at('AAPL', 0.97), at('AAPL', 0.9), at('AAPL', 1.1)); delete book.p3; lockState = 'soon'; await js("window._tbOps.journal.sync(); 1"); await until(`document.querySelector('[data-open-pos="AMD"]')`); await sleep(400);
      await open('AAPL'); await sleep(500); await lockHere();
      ok('still buying back: it says so, and offers nothing that would get in the way', await until(`${P}.dataset.state === 'locking' && /Buying the same shares back|Selling now/.test(${q('[data-position-note]')}.textContent)`) && await js(`return ['[data-lock-profit]','[data-close-position]','[data-save-levels]'].every(function(s){return ${P}.querySelector(s).hidden;});`), await note()); await shot('lock-soon-' + w); await shut();
      ok('...its card stays, with nothing at risk meanwhile', await js(`var c=document.querySelector('[data-open-pos="AAPL"]'); return !!c && /buying the shares back now/.test(c.innerText);`), await js(`return (document.querySelector('[data-open-pos="AAPL"]')||{}).innerText;`));
      delete book.p4; book.p3 = make('p3', 'AAPL', 'long', at('AAPL', 1.01), at('AAPL', 0.93), null); await js("window._tbOps.journal.sync(); 1"); await sleep(500); await open('NVDA'); await sleep(400);

      const n = sent.length;
      await js(`${q('[data-close-position]')}.click(); 1`); await sleep(400);
      ok('Close asks in the window, with a box for why and A1\'s grip', await js(`var b=${q('[data-close-reason]')}, g=b.parentElement.querySelector('.a1-grip'); return /^Close NVDA\\? Sell 4 shares/.test(${q('.tbpe-ask')}.textContent) && b.getClientRects().length===1 && !!g && ${phone ? 'true' : 'document.activeElement===b'} && ${q('[data-save-levels]')}.hidden;`));
      await js(`var b=${q('[data-close-reason]')}; b.value='Too extended,\\nand earnings are tomorrow'; b.dispatchEvent(new Event('input',{bubbles:true})); 1`); await shot('pos-confirm-' + w);
      const h0 = await js(`return ${q('[data-close-reason]')}.offsetHeight;`), gp = await js(`var r=${q('.tbpe-reason .a1-grip')}.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2,hit:document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===${q('.tbpe-reason .a1-grip')}};`);
      await js(`var g=${q('.tbpe-reason .a1-grip')}, f=function(t,y){g.dispatchEvent(new PointerEvent(t,{bubbles:true,cancelable:true,pointerId:1,button:0,clientX:${gp.x},clientY:y}));}; f('pointerdown',${gp.y}); f('pointermove',${gp.y}+60); f('pointerup',${gp.y}+60); 1`); await sleep(200);
      const h1 = await js(`return ${q('[data-close-reason]')}.offsetHeight;`);
      ok('...the grip can be reached and makes it taller', gp.hit && h1 === h0 + 60, [h0, h1, gp]); await shot('pos-grown-' + w);
      const seen = await js(`var B=innerHeight; return ['[data-close-position]','[data-cancel-close]','.tbpe-reason .a1-grip'].map(function(s){var r=${P}.querySelector(s).getBoundingClientRect();return r.top>=0&&r.bottom<=B+1&&r.right<=innerWidth;});`);
      ok('...and nothing of it leaves the screen', seen.every(Boolean), seen);
      await js(`localStorage.removeItem('a1.h.th.close-reason'); var b=${q('[data-close-reason]')}; b.style.height=b.style.minHeight=b.style.maxHeight=''; ${q('[data-cancel-close]')}.click(); 1`); await sleep(250);
      ok('Close asks first, and Keep it sends nothing', sent.length === n && await js(`return !!${P} && ${q('.tbpe-reason')}.hidden && !${q('[data-close-position]')}.hidden;`));
      await js(`${q('[data-close-position]')}.click(); 1`); await sleep(200); await js(`${q('[data-close-position]')}.click(); 1`);
      ok('confirmed, it closes and says so with the price', await until(`/^Closed by you at \\$/.test(${q('[data-position-note]')}.textContent) && ${P}.dataset.state === 'closed'`) && sent[n][0] === '/trades/close' && sent[n][1].by === 'tony', [sent, await note()]);
      ok('...what he typed went with it', sent[n][1].note === 'Too extended,\nand earnings are tomorrow', sent[n]);
      ok('...and can still be changed', await js(`return ${q('[data-save-reason]')}.disabled && !${q('.tbpe-reason')}.hidden;`));
      await sleep(400); await shot('pos-closed-' + w); await shut();
      ok('the journal has it as closed by him', await until("document.querySelectorAll('[data-open-pos]').length === 2 && [...document.querySelectorAll('.tbj-tag.is-hand')].some(function(e){return e.textContent==='Closed by you' && e.getClientRects().length;})"));
      await js("var t=[...document.querySelectorAll('.tbj-tag.is-hand')].find(function(e){return e.getClientRects().length;}); t.scrollIntoView({block:'center'}); 1"); await sleep(300); await shot('pos-journal-' + w);
      await js("var t=[...document.querySelectorAll('.tbj-tag.is-hand')].find(function(e){return e.getClientRects().length;}); t.click(); 1");
      await until("[...document.querySelectorAll('.tbmd [role=tab]')].some(function(b){return b.textContent==='Journal';})"); await js("[...document.querySelectorAll('.tbmd [role=tab]')].find(function(b){return b.textContent==='Journal';}).click(); 1");
      const M = "document.querySelector('.tbmd [data-close-reason]')";
      ok('its Notes start with his reason, and the box under them holds it', await until(M) && await js(`return /^Your reason: Too extended/.test(document.querySelector('.tbmd .tb-notes-box').value) && /earnings are tomorrow$/.test(${M}.value);`));
      await js(`${M}.value='Trend broke'; ${M}.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('.tbmd [data-save-reason]').click(); 1`);
      ok('a changed reason is saved and the Notes follow', await until("/^Saved/.test(document.querySelector('.tbmd .tbpe-after .tbpe-note').textContent) && /^Your reason: Trend broke/.test(document.querySelector('.tbmd .tb-notes-box').value)") && sent.at(-1)[0] === '/trades/note' && sent.at(-1)[1].note === 'Trend broke', sent.at(-1));
      await js(`${M}.scrollIntoView({block:'center'}); 1`); await sleep(300); await shot('pos-reason-' + w); await js("window._tbOps.journal.closeModal(); 1"); await until(`!${M}`);

      ok('a short opens the other way up', await open('AMD') && await js(`var y=function(k){return ${P}.querySelector('[data-line="'+k+'"]').getBoundingClientRect().top;};return y('stop')<y('entry')&&y('entry')<y('target');`));
      await type('stop', at('AMD', 0.98)); ok('...its stop belongs above the price', /has to be above the last price/.test(await note()), await note());
      await js(`${q('[data-undo-levels]')}.click(); 1`); state = 'queued';
      await js(`${q('[data-close-position]')}.click(); 1`); await sleep(200); await js(`${q('[data-close-position]')}.click(); 1`);
      ok('a close that waits for the open says so and can be withdrawn', await until(`/when the market opens/.test(${q('[data-position-note]')}.textContent) && !${q('[data-keep-open]')}.hidden && ${q('[data-close-position]')}.hidden`));
      await shot('pos-queued-' + w);
      await js(`${q('[data-keep-open]')}.click(); 1`); ok('...withdrawn', await until(`!${q('[data-close-position]')}.hidden`) && sent.at(-1)[1].undo === true);
      await shut();

      ok('a position with no target offers one', await open('AAPL') && await js(`return !${q('[data-add-target]')}.hidden && ${q('[data-line="target"]')}.hidden;`));
      await js(`${q('[data-add-target]')}.click(); 1`); await sleep(300);
      ok('...beyond the price, with its own line', await val('target') > last.AAPL && await js(`return !${q('[data-line="target"]')}.hidden;`), [await val('target'), last.AAPL]);
      await shot('pos-target-' + w);
      ok('Iris cannot reach any of it', await js(`return [...${P}.querySelectorAll('.tbpe-bar button')].every(function(b){return !!b.closest('[data-iris-skip]');});`));
      await js(`[...document.querySelectorAll('.tbmd [role=tab]')].find(function(b){return b.textContent==='Details';}).click(); 1`); await sleep(400);
      ok('Details keeps the fills, and the chart is gone with its tab', await js(`return !${P} && document.querySelectorAll('.tbmd-legs').length === 1;`)); await shot('pos-details-' + w);
      await shut();
      // Rulebook 22: opened and closed again and again, the page keeps nothing of it.
      const count = async () => { await c.send('HeapProfiler.collectGarbage'); await sleep(200); await c.send('HeapProfiler.collectGarbage'); return (await c.send('Memory.getDOMCounters')).result; };
      for (let i = 0; i < 3; i++) { await open('AAPL'); await sleep(250); await shut(); }
      const m0 = await count(); for (let i = 0; i < 8; i++) { await open(i % 2 ? 'AMD' : 'AAPL'); await sleep(250); await shut(); } await sleep(800);
      const m1 = await count();
      ok('eight more openings leave no listeners or elements behind', m1.jsEventListeners - m0.jsEventListeners <= 8 && m1.nodes - m0.nodes < 400, [m0, m1]);
      if (touch) await c.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    }
    ok('no page errors', errs.length === 0, errs);
  } finally { try { await c.send('Page.navigate', { url: 'about:blank' }); } finally { c.ws.close(); } }
  console.log(fail ? '\n' + fail + ' failed' : '\nall passed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
