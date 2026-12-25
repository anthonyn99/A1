// StudyOS reminders (V1/StudyOS/js/push.js): a write the server refuses is
// retried with backoff until it lands, and a pending one is never queued twice
// (D-607). Runs the real file in a vm with a fake clock, storage and writer.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(process.env.STUDYOS_PUSH_JS || path.join(__dirname, '..', 'V1', 'StudyOS', 'js', 'push.js'), 'utf8');
const HOUR = 60 * 60 * 1000;
const flush = () => new Promise(setImmediate);

let pass = 0, fail = 0;
const t = (name, ok) => { if (ok) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name); } };

// One page load. `write` is what _fbSaveReminder does; storage survives reloads.
function load(write, store = new Map()) {
  let now = Date.parse('2026-12-01T12:00:00Z'), start = null, interval = null;
  class FakeDate extends Date {
    constructor(...a) { super(...(a.length ? a : [now])); }
    static now() { return now; }
  }
  const ctx = {
    STUDYOS_CONFIG: { push: {} }, STUDYOS_CONFIG_READY: () => true, navigator: {}, console,
    Date: FakeDate,
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
    document: { readyState: 'complete', visibilityState: 'visible', addEventListener() {} },
    setTimeout: (fn) => { start = fn; }, setInterval: (fn) => { interval = fn; },
  };
  const env = { ctx, store, calls: [], write };
  ctx.window = ctx;
  ctx._fbSaveReminder = (rem) => { env.calls.push(rem); return env.write(rem); };
  vm.runInNewContext(SRC, ctx);
  start();
  env.advance = (ms) => { now += ms; };
  env.schedule = async (item) => { ctx.thScheduleNotif(item); await flush(); };
  env.poll = async () => { interval(); await flush(); };
  env.entry = (id) => JSON.parse(store.get('studyos_reminders') || '{}')[id];
  return env;
}

const item = () => ({ id: 'a1', title: 'Essay due', body: 'ENG 101', notifyAt: new Date(Date.parse('2026-12-01T12:00:00Z') + 24 * HOUR).toISOString() });
const refuse = async () => false;
const accept = async () => true;
const throws = async () => { throw new Error('permission-denied'); };
const held = () => { let done; const p = new Promise((r) => { done = r; }); return { write: () => p, done }; };

(async () => {
  for (const [label, bad] of [['refused', refuse], ['thrown', throws]]) {
    const e = load(bad);
    await e.schedule(item());
    t(label + ' write is not marked saved', e.entry('a1').saved === false);
    e.advance(61000); e.write = accept;
    await e.schedule(item());
    t(label + ' write is retried by a render', e.calls.length === 2 && e.entry('a1').saved === true);
    e.advance(HOUR);
    await e.schedule(item()); await e.poll();
    t(label + ' write stops once it lands', e.calls.length === 2);
  }

  {
    const e = load(refuse);
    await e.schedule(item());
    e.advance(61000); e.write = accept;
    await e.poll();
    t('poll alone retries, with the original body', e.calls.length === 2 && e.calls[1].body === 'ENG 101' && e.entry('a1').saved === true);
  }

  {
    const e = load(refuse);
    await e.schedule(item());
    for (let i = 0; i < 50; i++) { e.advance(1000); await e.schedule(item()); await e.poll(); }
    t('no extra write inside the first minute', e.calls.length === 1);
    e.advance(11000); await e.poll();
    t('second try after a minute', e.calls.length === 2);
    e.advance(119000); await e.poll(); await e.schedule(item());
    t('third try waits two minutes', e.calls.length === 2);
    e.advance(2000); await e.poll();
    t('third try after two minutes', e.calls.length === 3);
  }

  {
    const e = load(refuse);
    await e.schedule(item());
    for (let i = 0; i < 40; i++) { e.advance(30 * 60000); await e.poll(); await e.schedule(item()); }
    t('gives up after 8 tries', e.calls.length === 8 && e.entry('a1').saved === false);
    const later = { ...item(), notifyAt: new Date(Date.parse(item().notifyAt) + HOUR).toISOString() };
    e.write = accept;
    await e.schedule(later);
    t('an edited reminder is tried again', e.calls.length === 9 && e.entry('a1').saved === true);
  }

  {
    const first = load(refuse);
    await first.schedule(item());
    const e = load(accept, first.store);
    await e.schedule(item());
    t('a reload after a refusal writes again', e.calls.length === 1 && e.entry('a1').saved === true);
  }

  {
    const e = load(held().write);
    await e.schedule(item());
    for (let i = 0; i < 10; i++) { e.advance(HOUR); await e.schedule(item()); await e.poll(); }
    t('a pending write is queued once', e.calls.length === 1);
  }

  {
    const h = held();
    const e = load(h.write);
    await e.schedule(item());
    const later = { ...item(), notifyAt: new Date(Date.parse(item().notifyAt) + HOUR).toISOString() };
    e.write = accept;
    await e.schedule(later);
    h.done(false); await flush();
    t('a late failure leaves the edited reminder saved', e.entry('a1').saved === true && e.entry('a1').notifyAt === later.notifyAt);
  }

  {
    const h = held();
    const e = load(h.write);
    await e.schedule(item());
    e.ctx.thCancelNotif('a1');
    h.done(false); await flush();
    e.advance(HOUR); await e.poll();
    t('a canceled reminder is not recreated', !e.entry('a1') && e.calls.length === 1);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL', e && e.stack || e); process.exit(1); });
