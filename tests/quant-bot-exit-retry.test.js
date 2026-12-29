// 2026-12-29: a strategy's own exit that Alpaca could not take at once (its stop still held the shares) is finished by the
// minute check, the way a close Tony asks for is (lib/by-hand.js). Before, a daily strategy's exit was worked out only at
// 9:31 ET; at 9:32 the check saw no exit and put the stop back, so AAPL (bb-fade-swing) stayed held past its 10-bar limit
// on Dec 28 and 29 with no exit and no line in the journal. Played Alpaca: quant-bot-world.js.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { world, NOON } = require('./quant-bot-world.js');

const WHY = 'Maximum hold of 10 bars reached';
const due = { exits: [{ id: 'T1', why: WHY }] };

for (const kind of ['oto', 'bracket']) {
  test(`a ${kind} exit whose cancel has not landed is sold the next minute, not put back under a stop`, async (t) => {
    const w = world(t, { kind });
    w.stuckCancel = true;
    await w.tick(NOON, due);   // 9:31: the exit is due, the stop's cancel is still pending
    assert.equal(w.held, 4, 'nothing sold yet');
    assert.equal(JSON.parse(w.row().order_body).exitDue.why, WHY, 'the exit is kept on the trade');
    assert.equal(w.events('close-error-%').length, 0, 'a cancel still settling raises no alert');
    w.stuckCancel = false;
    await w.tick(NOON + 60_000);   // 9:32: no exit in this minute's input
    assert.equal(w.held, 0, 'the exit went through: ' + w.calls.join(' | '));
    assert.ok(!w.calls.some((c) => c.startsWith('submit stop')), 'no stop was put back: ' + w.calls.join(' | '));
    await w.tick(NOON + 120_000);   // the next check records the fill
    assert.equal(w.row().status, 'closed');
    assert.match(w.events('close-%').map((e) => e.why).join(), /Maximum hold of 10 bars reached\. Alpaca accepted the exit\./);
  });
}

test('an exit still not taken after its retries puts the stop back and says so', async (t) => {
  const w = world(t, { kind: 'oto' });
  w.stuckCancel = true;
  await w.tick(NOON, due);
  w.stuckCancel = false;
  w.refuseClose = 'market is halted';
  await w.tick(NOON + 60_000);
  assert.equal(w.held, 4);
  assert.match(w.events('close-error-%').map((e) => e.why).join(), /market is halted/);
  await w.tick(NOON + 120_000);   // the refusal ended the retry: the stop goes back on the minute after
  assert.equal(w.held, 4);
  assert.match(w.exits(), /stop@90/, 'protected again: ' + w.exits());
});

test('an exit kept past its retry window is dropped and the stop goes back on', async (t) => {
  const w = world(t, { kind: 'oto' });
  w.stuckCancel = true;
  await w.tick(NOON, due);
  await w.tick(NOON + 16 * 60_000);   // still stuck, 16 minutes on: no longer retried
  w.stuckCancel = false;
  await w.tick(NOON + 17 * 60_000);
  assert.equal(w.held, 4);
  assert.match(w.exits(), /stop@90/, 'protected again: ' + w.exits());
});

test('an exit due while the stop is in place works as before, in one minute', async (t) => {
  const w = world(t, { kind: 'oto' });
  await w.tick(NOON, due);
  assert.equal(w.held, 0);
  assert.equal(JSON.parse(w.row().order_body).exitDue, undefined);
});
