/* ============================================================================
 * StudyOS — explainer videos are made automatically  (Watch)
 * ============================================================================
 * Every ready lesson gets its explainer video without her asking: this
 * queue walks her documents, and for each lesson with no video (or one made
 * for an older version of the lesson) it writes the script (one AI request,
 * breakdown.writeExplainer) and records the voice (the bridge, free).
 *
 * WHO MAKES THEM: only a device whose bridge can record (her PC), and only
 * one StudyOS tab there (a Web Lock). A phone never spends a request: it
 * plays what the PC made. That is also what keeps two devices from paying
 * for the same lesson twice.
 *
 * PACE: one lesson at a time, a pause between them, never while a topic
 * breakdown is running (they share her AI). A busy / rate-limited provider
 * waits 10 minutes; a setup problem (no key) waits until it is fixed; a
 * lesson that fails twice is left alone until the lesson changes.
 *
 * Events (window 'sos-explainers', and to her other tabs): {fileId, topicId,
 * state: 'started' | 'script' | 'done' | 'failed'}. Watch listens for them.
 * ------------------------------------------------------------------------- */

import * as ai from './ai.js';
import * as bd from './breakdown.js';
import * as vo from './voice.js';
import * as video from './lesson-video.js';
import { prefs } from './lesson-video-ui.js';
import { store } from './store.js';

const GAP_MS = 15000;                 // between lessons
const BUSY_MS = 10 * 60000;           // provider busy / rate limited
const IDLE_MS = 30 * 60000;           // rescan when there is nothing to do
const CHECK_MS = 5 * 60000;           // no bridge / no AI: look again
const MAX_FAILS = 2;
const LOCK = 'sos-explainer-maker';

const Q = { maker: false, current: null, phase: '', front: [], waiting: '', wake: null, started: false, left: 0 };
const chan = typeof BroadcastChannel === 'function' ? new BroadcastChannel('sos-explainers') : null;

const pace = () => (typeof window !== 'undefined' && window.__sosExplainerPace) || 1;   // tests run it fast
const sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms * pace()); Q.wake = () => { clearTimeout(t); r(); }; });
const kick = () => { if (Q.wake) { const w = Q.wake; Q.wake = null; w(); } };

function emit(detail, { local = true } = {}) {
  if (local) window.dispatchEvent(new CustomEvent('sos-explainers', { detail }));
  if (chan) { try { chan.postMessage({ type: 'event', detail }); } catch (e) {} }
}

/** What the queue is doing, for the Watch screen. */
export function status() {
  return { maker: Q.maker, current: Q.current, phase: Q.phase, waiting: Q.waiting, left: Q.left };
}

/** Make this lesson's video next (Watch: "Make it now"); `remake` writes a new script. */
export function prioritize(fileId, topicId, { remake = false } = {}) {
  if (!Q.maker) {
    if (chan) chan.postMessage({ type: 'prioritize', fileId, topicId, remake });
    return false;
  }
  Q.front = [{ fileId, topicId, remake }, ...Q.front.filter((x) => !(x.fileId === fileId && x.topicId === topicId))];
  kick();
  return true;
}

/** Record (or re-record) a lesson's voice: the MP3 kept here and in the cloud. */
export async function recordVoice(fileId, topicId, entry, voiceId) {
  const r = await vo.record(video.linesOf(entry.script), voiceId || prefs().voice || vo.DEFAULT_VOICE);
  const key = vo.audioKeyFor(fileId, topicId);
  const { cloudKey } = await vo.store(key, r.blob);
  const old = entry.audioKey ? [entry.audioKey, entry.cloudKey] : null;
  const saved = await bd.setExplainer(fileId, topicId, { voice: r.voice, lines: video.packLines(r.lines), audioKey: key, cloudKey });
  if (old) vo.drop(old[0], old[1]);
  return { entry: { ...saved, stale: false }, blob: r.blob, cloudFailed: !cloudKey };
}

/** Does this lesson still need its video made? */
function needs(topic, e) {
  if (!topic || topic.status !== 'ready' || !topic.lesson) return false;
  const hash = bd.lessonHashOf(topic);
  if (e && e.failures >= MAX_FAILS && e.failedHash === hash) return false;     // leave it until the lesson changes
  return !e || !e.script || e.lessonHash !== hash || !e.audioKey || !e.lines;
}

/** Every lesson still without its video, in her classes' order. */
async function pending() {
  const out = [];
  for (const cls of store.getClasses() || []) {
    for (const mod of cls.modules || []) {
      for (const f of mod.files || []) {
        if (!f || !f.study || !f.study.done) continue;
        if (window.__sosExplainersOnly && f.id !== window.__sosExplainersOnly) continue;      // tests: one document
        const doc = bd.peek(f.id) || await bd.load(f.id).catch(() => null);
        if (!doc || !doc.topics) continue;
        for (const t of doc.topics) {
          if (needs(t, await bd.explainerOf(f.id, t.id, { raw: true }).catch(() => null))) out.push({ fileId: f.id, topicId: t.id });
        }
      }
    }
  }
  return out;
}

const anyBreakdownRunning = () => (store.getClasses() || []).some((c) => (c.modules || []).some((m) => (m.files || []).some((f) => f && bd.isRunning(f.id))));

async function makeOne({ fileId, topicId, remake }) {
  const doc = bd.peek(fileId) || await bd.load(fileId);
  const topic = doc && doc.topics.find((t) => t.id === topicId);
  let e = await bd.explainerOf(fileId, topicId);
  if (!remake && !needs(topic, e)) return;
  Q.current = { fileId, topicId };
  if (remake || !e || e.stale) {
    Q.phase = 'script';
    emit({ fileId, topicId, state: 'started', phase: 'script' });
    e = await bd.writeExplainer(fileId, topicId);
    emit({ fileId, topicId, state: 'script' });
  }
  Q.phase = 'voice';
  emit({ fileId, topicId, state: 'started', phase: 'voice' });
  await recordVoice(fileId, topicId, e, e.voice);
  emit({ fileId, topicId, state: 'done' });
}

async function failed(item, err) {
  const raw = await bd.explainerOf(item.fileId, item.topicId, { raw: true }).catch(() => null);
  const doc = bd.peek(item.fileId);
  const topic = doc && doc.topics.find((t) => t.id === item.topicId);
  const hash = topic ? bd.lessonHashOf(topic) : '';
  const failures = (raw && raw.failedHash === hash ? raw.failures || 0 : 0) + 1;
  await bd.setExplainer(item.fileId, item.topicId, { failures, failedHash: hash, error: String((err && err.message) || err).slice(0, 300) });
  emit({ ...item, state: 'failed', error: String((err && err.message) || err) });
}

async function loop() {
  Q.maker = true;
  for (;;) {
    if (!(await vo.canRecord())) { Q.waiting = 'bridge'; await sleep(CHECK_MS); continue; }
    if (ai.active().problem) { Q.waiting = 'ai'; await sleep(CHECK_MS); continue; }
    if (anyBreakdownRunning()) { Q.waiting = 'breakdown'; await sleep(60000); continue; }
    Q.waiting = '';
    let item = Q.front.shift();
    let list = null;
    if (!item) { list = await pending().catch(() => []); item = list[0]; }
    Q.left = list ? list.length : Q.left;
    if (!item) { Q.current = null; Q.phase = ''; Q.left = 0; await sleep(IDLE_MS); continue; }
    try {
      await makeOne(item);
      Q.current = null; Q.phase = '';
      await sleep(GAP_MS);
    } catch (err) {
      Q.current = null; Q.phase = '';
      const kind = (err && err.kind) || '';
      if (kind === 'rate' || kind === 'network' || kind === 'bridge' || kind === 'no_backend' || kind === 'tts_unavailable' || kind === 'no_bridge' || /busy|rate|429|overloaded/i.test(String(err && err.message))) {
        Q.waiting = 'busy';
        if (item.remake || Q.front.length) Q.front.unshift(item);
        await sleep(BUSY_MS);
      } else if (kind === 'auth' || kind === 'setup' || kind === 'tts_missing') {
        Q.waiting = 'ai';
        await sleep(CHECK_MS);
      } else {
        console.warn('[explainers] could not make a video:', err && err.message);
        await failed(item, err);
        await sleep(GAP_MS);
      }
    }
  }
}

/** Start making videos (boot.js): becomes the maker when this tab gets the lock. */
export function start() {
  if (Q.started) return;
  Q.started = true;
  if (chan) chan.onmessage = (m) => {
    const d = m && m.data;
    if (!d) return;
    if (d.type === 'prioritize' && Q.maker) prioritize(d.fileId, d.topicId, { remake: d.remake });
    if (d.type === 'event') window.dispatchEvent(new CustomEvent('sos-explainers', { detail: d.detail }));
  };
  // A lesson just written: look again soon (debounced).
  let t = null;
  window.addEventListener('sos-breakdown', () => { clearTimeout(t); t = setTimeout(() => { if (!Q.current) kick(); }, 5000); });
  const take = () => {
    if (navigator.locks && navigator.locks.request) {
      navigator.locks.request(LOCK, { ifAvailable: true }, (lock) => {
        if (!lock) { setTimeout(take, 2 * 60000); return null; }     // another tab makes them
        return loop();                                                // held for as long as this tab lives
      }).catch(() => {});
    } else loop();
  };
  take();
}

export default { start, status, prioritize, recordVoice };
