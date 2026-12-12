// Tony 2026-12-12: an exit says what closed it (take profit, stop loss, breakeven or trailing stop, the part at T1, or
// the bot's own close with its reason), never "Alpaca confirmed the protective or rule exit".
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

test('exitWhy names the order that filled', async () => {
  const { exitWhy } = await import('../workers3/quant-bot/lib/orders.js');
  const body = { id: 'p', legs: [{ id: 'tp', type: 'limit', limit_price: '810' }, { id: 'sl', type: 'stop', stop_price: '740' }, { id: 'tr', type: 'trailing_stop' }, { id: 'm', type: 'market' }] };
  const row = { side: 'long', entry_price: 758.86, stop: 740, stop0: null, order_body: JSON.stringify(body), close_id: null };
  assert.equal(exitWhy(row, 'tp', 810.2), 'TP hit at $810.20 (target $810.00).');
  assert.equal(exitWhy(row, 'sl', 739.9), 'SL hit at $739.90 (stop $740.00).');
  assert.equal(exitWhy(row, 'tr', 790), 'Trail stop hit at $790.00.');
  assert.equal(exitWhy(row, 'm', 790), 'Closed at market at $790.00.');
  assert.match(exitWhy(row, 'zzz', 790), /did not say which order/);
  // the stop moved to the entry, then trailed above it
  const be = { ...row, stop0: 740, stop: 758.86, order_body: JSON.stringify({ ...body, legs: [{ id: 'sl2', type: 'stop', stop_price: '758.86' }] }) };
  assert.equal(exitWhy(be, 'sl2', 758.8), 'Breakeven stop hit at $758.80 (the stop was moved to the entry, $758.86).');
  const tr = { ...row, stop0: 740, stop: 775, order_body: JSON.stringify({ ...body, legs: [{ id: 'sl3', type: 'stop', stop_price: '775' }] }) };
  assert.equal(exitWhy(tr, 'sl3', 774.9), 'Trail stop hit at $774.90 (the stop was raised from $740.00 to $775.00).');
  const short = { side: 'short', entry_price: 100, stop: 95, stop0: 104, order_body: JSON.stringify({ legs: [{ id: 's', type: 'stop', stop_price: '95' }] }) };
  assert.match(exitWhy(short, 's', 95.1), /^Trail stop hit at \$95\.10 \(the stop was lowered from \$104\.00 to \$95\.00\)/);
  // the bot's own close keeps its reason; the part at T1
  const closed = { ...row, close_id: 'c1', order_body: JSON.stringify({ ...body, closeWhy: 'Flat by the close (day trade)' }) };
  assert.equal(exitWhy(closed, 'c1', 761), 'Flat by the close (day trade) at $761.00.');
  assert.equal(exitWhy({ ...row, close_id: 'c1' }, 'c1', 761), 'Closed by the strategy\'s exit rule at $761.00.');
  const part = { ...row, order_body: JSON.stringify({ ...body, scaled: { id: 'pt', qty: 1, of: 2 } }) };
  assert.equal(exitWhy(part, 'pt', 780), 'Part taken at T1 at $780.00 (the partial exit).');
});
