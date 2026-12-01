/* ============================================================================
 * StudyOS — Watch: a lesson as an explainer video  (pure, no DOM)
 * ============================================================================
 * The explainer is the SAME lesson taught the way a teacher would say it:
 * one AI ask per topic writes a narration script (explainerPrompt), checked
 * here against the lesson (validateExplainer) — every step taught, every
 * visual cue pointing at the lesson's own data. The bridge turns the lines
 * into one MP3 with word timings (tools/sos-browser/tts.py), and the player
 * (lesson-video-ui.js) plays it over the visuals (explainer-stage.js).
 *
 * A script, as stored:
 *   { title, scenes: [{ kind, step, terms[], items[],
 *                       lines: [{ say, frame?, highlight?[], line?, reveal? }] }] }
 *   kind   title | keyterms | diagram | code | compare | figure | question | bullets
 *   step   the lesson step (v2) or block (v1) it shows; -1 = none
 *          (a diagram scene with -1 shows the lesson's running example)
 *   a line's cues: frame (walkthrough frame shown from this line), highlight
 *          (diagram ids lit while it is said), line (code line lit), reveal
 *          (the question's answer appears as it is said)
 *
 * Visuals are drawn from the lesson's data by StudyOS — never SVG or HTML
 * from the model (the same rule as v2 lessons).
 * ------------------------------------------------------------------------- */

import { idsOf } from './lesson-v2.js';

export const KINDS = ['title', 'keyterms', 'diagram', 'code', 'compare', 'figure', 'question', 'bullets'];
export const THINK_MS = 3500;          // silence before a question's answer
export const SCRIPT_V = 1;
const MIN_WORDS = 350, MAX_WORDS = 1500, MAX_LINE_WORDS = 45;

// ── Wire schema (strict-mode JSON schema: every field present) ────────────
const str = { type: 'string' };
const int = { type: 'integer' };
const strArr = { type: 'array', items: str };
const obj = (properties) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
export const EXPLAINER_SCHEMA = obj({
  title: str,
  scenes: { type: 'array', items: obj({
    kind: { type: 'string', enum: KINDS }, step: int, terms: strArr, items: strArr,
    lines: { type: 'array', items: obj({ say: str, frame: int, highlight: strArr, line: int, reveal: { type: 'boolean' } }) },
  }) },
});

// ── Speech text ───────────────────────────────────────────────────────────
/** Markdown / model text → what a voice should read. Never throws, never
 *  returns markup or "undefined" ("null" is a real word in these lessons). */
export function speakable(text) {
  if (text == null) return '';
  let t = String(text);
  t = t.replace(/```[\s\S]*?(```|$)/g, ' Here’s the code. ');
  t = t.replace(/\{\{(?:c?\d+::)?([^}]*?)(?:::[^}]*)?\}\}/g, '$1');      // a cloze (cards.js CLOZE_RE)
  t = t.replace(/_{3,}|\{\{blank\}\}/g, ' blank ');
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');                          // images
  t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');                        // links
  t = t.replace(/`([^`]*)`/g, '$1');
  t = t.replace(/^\s{0,3}#{1,6}\s+/gm, '');                             // headings
  t = t.replace(/^\s*>\s?/gm, '');                                      // quotes
  t = t.replace(/^\s*(?:[-*+•]|\d+[.)])\s+(.*)$/gm, (_, s) => /[.!?:;]$/.test(s.trim()) ? s : s + '.');   // list items read as sentences
  t = t.replace(/^\s*\|?\s*:?-{2,}.*$/gm, '');                          // table rules
  t = t.replace(/\s*\|\s*/g, ', ');                                     // table cells
  t = t.replace(/(\*\*|__)(.+?)\1/g, '$2').replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?=[^\w*]|$)/g, '$1$2');
  t = t.replace(/[*_~]{2,}/g, '');
  t = t.replace(/\bO\(\s*([^)]+?)\s*\)/g, (_, x) => 'O of ' + x.replace(/\^2/g, ' squared').replace(/\^(\w+)/g, ' to the $1'));
  t = t.replace(/\be\.g\.,?/gi, 'for example,').replace(/\bi\.e\.,?/gi, 'that is,').replace(/\betc\./gi, 'and so on.');
  t = t
    .replace(/\s*(<=|≤)\s*/g, ' less than or equal to ').replace(/\s*(>=|≥)\s*/g, ' greater than or equal to ')
    .replace(/\s*(!==|!=|≠)\s*/g, ' not equal to ').replace(/\s*(===|==)\s*/g, ' equals ')
    .replace(/\s*(=>|⇒)\s*/g, ' gives ').replace(/\s*(->|→|⟶)\s*/g, ' to ').replace(/\s*(<-|←)\s*/g, ' from ')
    .replace(/\s+>\s+/g, ' greater than ').replace(/\s+<\s+/g, ' less than ')
    .replace(/\s*≈\s*/g, ' about ').replace(/\s*&&\s*/g, ' and ').replace(/\s*\|\|\s*/g, ' or ');
  t = t.replace(/[⟪⟫⟦⟧<>{}\\]/g, ' ');
  t = t.replace(/\bundefined\b/g, '');
  return t.replace(/\s+/g, ' ').replace(/\s+([,.;:!?])/g, '$1').replace(/([,;:])\1+/g, '$1').replace(/^[\s,.;:]+/, '').trim();
}

const words = (s) => String(s || '').split(/\s+/).filter(Boolean).length;
const clip = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
const plain = (s, n) => clip(String(s == null ? '' : s).replace(/[*_`#]+/g, ''), n);

// ── What the model is shown: the lesson, compact, with the refs it may use ─
function stepsOf(lesson) {
  return lesson && lesson.version === 2 ? (lesson.steps || []) : (lesson && lesson.blocks) || [];
}
const diagramOf = (s) => (s && (s.diagram || (s.check && s.check.diagram))) || null;
const codeLines = (c) => (c && c.source ? String(c.source).split('\n').length : 0);

/** What each step can be shown as. */
function visualsFor(s, v2) {
  const out = ['title', 'keyterms', 'bullets'];
  if (v2) {
    if (diagramOf(s)) out.push('diagram');
    if (s.code) out.push('code');
    if (s.type === 'compare' && s.compare) out.push('compare');
    if (s.type === 'figure' && s.page) out.push('figure');
    if (s.check && s.check.prompt) out.push('question');
  } else {
    if (s.kind === 'figure' && s.page) out.push('figure');
    if (s.kind === 'check' && (s.questions || []).length) out.push('question');
  }
  return out;
}

function compactStep(s, i, v2) {
  const o = { step: i, type: v2 ? s.type : s.kind, visuals: visualsFor(s, v2) };
  if (v2) {
    if (s.heading) o.heading = s.heading;
    if (s.body) o.body = s.body;
    if ((s.callouts || []).length) o.callouts = s.callouts.map((c) => `${c.kind}: ${c.text}`);
    const d = diagramOf(s);
    if (d) {
      o.diagram = { kind: d.kind, caption: d.caption || '', ids: [...idsOf(d)] };
      if ((d.frames || []).length) o.diagram.frames = d.frames.map((f, k) => `frame ${k}: ${f.note || ''}`);
    }
    if (s.code) o.code = { language: s.code.language || '', lines: codeLines(s.code), source: s.code.source,
      annotations: (s.code.annotations || []).map((a) => `line ${a.line}: ${a.note}`) };
    if (s.check) o.check = { format: s.check.format, prompt: s.check.prompt, options: s.check.options || [], answer: s.check.answer, explanation: s.check.explanation || '' };
    if (s.compare) o.compare = { left: { label: s.compare.left.label, body: s.compare.left.body || '' }, right: { label: s.compare.right.label, body: s.compare.right.body || '' } };
    if ((s.takeaways || []).length) o.takeaways = s.takeaways;
    if (s.page) o.page = s.page;
  } else {
    if (s.title) o.title = s.title;
    if (s.markdown) o.text = s.markdown;
    if ((s.steps || []).length) o.steps = s.steps.map((x) => `${x.title || ''}: ${x.body || ''}`);
    if ((s.points || []).length) o.points = s.points;
    if ((s.questions || []).length) o.question = { q: s.questions[0].q, choices: s.questions[0].choices, answer: s.questions[0].answer, explanation: s.questions[0].explanation || '' };
    if ((s.lines || []).length) o.text = s.lines.map((g) => g.text).join('\n');
    if (s.page) o.page = s.page;
  }
  return o;
}

/** The lesson as the model sees it, plus the document lines no lesson
 *  teaches (topic.gaps) — they are part of "the same content". */
export function lessonForPrompt(topic) {
  const L = topic.lesson || {};
  const v2 = L.version === 2;
  const steps = stepsOf(L).map((s, i) => compactStep(s, i, v2));
  const out = { title: (v2 && L.title) || topic.title, summary: (v2 && L.summary) || topic.summary || '', steps };
  if (v2 && L.whyItMatters) out.whyItMatters = L.whyItMatters;
  if (v2 && L.runningExample) out.runningExample = { kind: L.runningExample.kind, caption: L.runningExample.caption || '', ids: [...idsOf(L.runningExample)] };
  if ((topic.gaps || []).length) out.alsoInTheDocument = topic.gaps.map((g) => g.text);
  return out;
}

export const EXPLAINER_SYSTEM = 'You are a warm, clear, energetic university teacher who records short explainer videos. ' +
  'You teach exactly what a lesson teaches, in your own spoken words, the way a great tutor talks a student through it.';

export function explainerPrompt(topic, note = '') {
  const lesson = lessonForPrompt(topic);
  return `Write the narration script for a 4-7 minute explainer video that teaches THIS lesson (as JSON below).

HOW IT SHOULD SOUND
- Like a real teacher talking to one student: conversational, encouraging, with transitions ("So here's the thing…", "Now watch what happens when…", "Notice that…").
- Teach EVERY step, in the lesson's order, with the lesson's own example and the same numbers, names and facts. Explain the WHY, not just the what. You may add one short analogy and brief intuition; never add facts the lesson does not support, and never contradict it.
- Do NOT read headings, bullets or the lesson text out verbatim — re-explain them.
- Ask the viewer at least one question and let them think (a question scene: ask it, then a line like "Take a second…", then the answer with reveal: true).
- Close with a short recap of the key points.
- Spoken words only: no markdown, no symbols, no code syntax read character by character. Say "O of n", "root dot left", "less than".
- Each line is ONE beat of the video: 1-2 short sentences, at most ${MAX_LINE_WORDS} words. About 700-1000 words in total.

THE VISUALS (StudyOS draws them from the lesson; you only choose and cue them)
Each scene shows one visual while its lines are spoken. "step" is the lesson step it belongs to (use -1 only for a title or a diagram of the runningExample). A step may only use a visual listed in its "visuals".
- title: a big heading. terms: [heading, optional subheading]. Use one to open.
- keyterms: 1-5 short terms (<= 4 words each) that pop up as you say them. Say each term in the narration.
- diagram: the step's diagram. On a line, "frame" = the walkthrough frame to show from that line on (-1 = no change); "highlight" = ids from the diagram's "ids" to light up while you say it ([] = none). Walk through the frames in order.
- code: the step's code. "line" = the 1-based code line to light up while you talk about it (0 = none).
- compare: the step's two panels, side by side.
- figure: the step's page of the document.
- question: the step's check. Ask it, pause, then answer on a line with "reveal": true.
- bullets: 1-6 short points (<= 12 words each) that build up one by one as you speak — for a recap or a list.
Unused fields: terms [], items [], frame -1, highlight [], line 0, reveal false. Every step must be covered by at least one scene with its "step".
${note ? `\nHER NOTE FOR THIS VIDEO: ${clip(note, 300)}\n` : ''}
THE LESSON
${JSON.stringify(lesson)}

Reply with ONE JSON object and nothing else:
{"title": "...", "scenes": [{"kind": "title|keyterms|diagram|code|compare|figure|question|bullets", "step": 0, "terms": [], "items": [], "lines": [{"say": "...", "frame": -1, "highlight": [], "line": 0, "reveal": false}]}]}`;
}

// ── Checking a script against the lesson ─────────────────────────────────
/**
 * {value: script} or {error: reasons for a repair ask}. Bad cues (a frame,
 * id or code line that does not exist) are dropped rather than failed: the
 * narration is still right, only a highlight is lost.
 */
export function validateExplainer(raw, lesson) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.scenes)) return { error: 'no "scenes" array' };
  const v2 = !!lesson && lesson.version === 2;
  const steps = stepsOf(lesson);
  const problems = [];
  const scenes = [];
  for (const [k, s] of raw.scenes.entries()) {
    if (!s || typeof s !== 'object') continue;
    const kind = KINDS.includes(s.kind) ? s.kind : null;
    if (!kind) { problems.push(`scene ${k}: unknown kind ${JSON.stringify(s.kind)}`); continue; }
    let step = Number.isInteger(s.step) ? s.step : -1;
    if (step >= steps.length) step = -1;
    const st = step >= 0 ? steps[step] : null;
    const allowed = st ? visualsFor(st, v2) : ['title', 'keyterms', 'bullets', ...(v2 && lesson.runningExample ? ['diagram'] : [])];
    if (!allowed.includes(kind)) { problems.push(`scene ${k}: step ${step} cannot be shown as "${kind}" (it can be: ${allowed.join(', ')})`); continue; }
    const d = kind === 'diagram' ? (st ? diagramOf(st) : lesson.runningExample) : null;
    const ids = d ? idsOf(d) : new Set();
    const nFrames = d ? (d.frames || []).length : 0;
    const nCode = kind === 'code' && st ? codeLines(st.code) : 0;
    const lines = [];
    for (const l of Array.isArray(s.lines) ? s.lines : []) {
      const say = speakable(l && l.say);
      if (!say) continue;
      if (words(say) > MAX_LINE_WORDS * 1.6) { problems.push(`scene ${k}: a line is ${words(say)} words — split it (max ${MAX_LINE_WORDS})`); }
      const out = { say };
      if (Number.isInteger(l.frame) && l.frame >= 0 && l.frame < nFrames) out.frame = l.frame;
      const hl = (Array.isArray(l.highlight) ? l.highlight : []).map(String).filter((x) => ids.has(x));
      if (hl.length) out.highlight = hl.slice(0, 8);
      if (Number.isInteger(l.line) && l.line >= 1 && l.line <= nCode) out.line = l.line;
      if (l.reveal === true && kind === 'question') out.reveal = true;
      lines.push(out);
    }
    if (!lines.length) { problems.push(`scene ${k}: no lines`); continue; }
    const terms = (Array.isArray(s.terms) ? s.terms : []).map((x) => plain(x, 60)).filter(Boolean).slice(0, kind === 'title' ? 2 : 5);
    const items = (Array.isArray(s.items) ? s.items : []).map((x) => plain(x, 110)).filter(Boolean).slice(0, 6);
    if (kind === 'keyterms' && !terms.length) { problems.push(`scene ${k}: keyterms needs 1-5 terms`); continue; }
    if (kind === 'bullets' && !items.length) { problems.push(`scene ${k}: bullets needs 1-6 items`); continue; }
    if (kind === 'question') {
      let r = lines.findIndex((x) => x.reveal);
      if (r === 0 && lines.length > 1) { delete lines[0].reveal; r = -1; }
      if (r < 0) {
        if (lines.length < 2) { problems.push(`scene ${k}: a question needs the question, then the answer on a line with reveal: true`); continue; }
        lines[lines.length - 1].reveal = true;
      }
      lines.forEach((x, i) => { if (x.reveal && i !== lines.findIndex((y) => y.reveal)) delete x.reveal; });
    }
    scenes.push({ kind, step, terms, items, lines });
  }
  if (scenes.length < 3) problems.push('too few scenes: teach the whole lesson');
  const covered = new Set(scenes.map((s) => s.step).filter((x) => x >= 0));
  const missing = steps.map((_, i) => i).filter((i) => !covered.has(i));
  if (steps.length && missing.length > Math.floor(steps.length * 0.2)) problems.push(`these lesson steps are not taught: ${missing.join(', ')} — every step needs a scene with its "step"`);
  const total = scenes.reduce((n, s) => n + s.lines.reduce((m, l) => m + words(l.say), 0), 0);
  if (total < MIN_WORDS) problems.push(`the narration is ${total} words; it should be about 700-1000`);
  if (total > MAX_WORDS) problems.push(`the narration is ${total} words; keep it under ${MAX_WORDS}`);
  if (problems.length) return { error: problems.slice(0, 8).join('; ') };
  return { value: { v: SCRIPT_V, title: plain(raw.title, 140), scenes } };
}

/** Every line, in order, as the bridge speaks them. */
export const linesOf = (script) => script.scenes.flatMap((s) => s.lines.map((l) => l.say));

/** The voice's timings, compact for the synced doc: words as [t, d, text]. */
export const packLines = (lines) => (lines || []).map((l) => ({ s: l.start, d: l.dur, w: (l.words || []).map((x) => [x.t, x.d, x.text]) }));
export const unpackLines = (packed) => (packed || []).map((l) => ({ start: l.s, dur: l.d, words: (l.w || []).map(([t, d, text]) => ({ t, d, text })) }));

// ── Timeline: speech from the MP3, think gaps between ────────────────────
/**
 * voice: [{start, dur, words}] per line (the bridge's answer, audio ms).
 * Returns { total, segs: [{kind:'speech'|'think', scene, line, at (video ms), dur, aStart?, words?}] }
 * A question's answer line is preceded by a THINK_MS silence: the audio
 * stops, the countdown runs, then it carries on.
 */
export function timelineOf(script, voice) {
  const segs = [];
  let at = 0, k = 0;
  script.scenes.forEach((s, si) => s.lines.forEach((l, li) => {
    const v = voice[k++] || { start: 0, dur: 0, words: [] };
    if (l.reveal) { segs.push({ kind: 'think', scene: si, line: li, at, dur: THINK_MS }); at += THINK_MS; }
    segs.push({ kind: 'speech', scene: si, line: li, at, dur: v.dur, aStart: v.start, words: v.words || [] });
    at += v.dur;
  }));
  return { total: at, segs };
}

/** The segment playing at video time t (ms), and how far into it. */
export function at(tl, t) {
  const segs = tl.segs;
  if (!segs.length) return null;
  const x = Math.max(0, Math.min(t, tl.total));
  let lo = 0, hi = segs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (segs[mid].at <= x) lo = mid; else hi = mid - 1;
  }
  return { i: lo, seg: segs[lo], into: x - segs[lo].at };
}

/** Video time of a scene's start. */
export const sceneStart = (tl, scene) => (tl.segs.find((s) => s.scene === scene) || { at: 0 }).at;

/** When, in video ms, each of a scene's terms/items should appear: when its
 *  first word is spoken in the scene, else spread evenly across it. */
export function revealTimes(tl, scene, texts) {
  const segs = tl.segs.filter((s) => s.scene === scene);
  if (!segs.length) return texts.map(() => 0);
  const start = segs[0].at, end = segs[segs.length - 1].at + segs[segs.length - 1].dur;
  const norm = (w) => String(w || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const spoken = segs.filter((s) => s.kind === 'speech').flatMap((s) => (s.words || []).map((w) => ({ w: norm(w.text), t: s.at + w.t })));
  let after = start;
  return texts.map((text, k) => {
    const first = (String(text).split(/\s+/).map(norm).filter((w) => w.length > 2)[0]) || norm(String(text).split(/\s+/)[0]);
    const hit = first ? spoken.find((x) => x.t >= after && x.w === first) : null;
    const even = start + ((end - start) * k) / Math.max(1, texts.length);
    const t = hit ? hit.t : Math.max(after, even);
    after = t;
    return t;
  });
}

export const fmt = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export default { EXPLAINER_SCHEMA, EXPLAINER_SYSTEM, explainerPrompt, validateExplainer, lessonForPrompt, linesOf, timelineOf, at, sceneStart, revealTimes, speakable, fmt };
