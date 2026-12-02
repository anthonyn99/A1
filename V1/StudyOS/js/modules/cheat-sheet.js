/* ============================================================================
 * StudyOS — cheat sheets: schema, prompt, validation, lint  (pure)
 * ============================================================================
 * A topic's one-page revision sheet, written by its OWN ask from the finished
 * lesson (every step, plus the document lines no lesson teaches) and checked
 * against the topic's checklist (topic.key_points). The lesson's own
 * `cheatSheet` (a by-product of the lesson ask) stays as the fallback.
 *
 * Stored by breakdown.js in studyos_sheets/{fileId}, beside the lesson, so a
 * new sheet never changes the lesson, its cards or its explainer's hash:
 *   topics[topicId] = { sheet, lessonHash, provider, model, savedAt, lint }
 *
 *   sheet = { tldr, sections: [{title, kind: terms|points|steps, items: [{term, text}]}],
 *             diagram?, table?: {title, headers, rows}, code?, traps: [], examTips: [] }
 * ------------------------------------------------------------------------- */

import { DIAGRAM, CODE, LESSON_TYPES, normDiagram, normCode, diagramText, wordCount } from './lesson-v2.js';
import { lessonForPrompt } from './lesson-video.js';

export const SECTION_KINDS = ['terms', 'points', 'steps'];
export const SHEET_V = 1;                 // in every cache key: a new prompt never gets an old answer
const MAX_SECTIONS = 6, MAX_ITEMS = 6, ITEM_FLAG = 30, ITEM_REASK = 45;

// ── Wire schema (every field present; strict-schema providers need that) ──
const str = { type: 'string' };
const strArr = { type: 'array', items: str };
const arrOf = (items) => ({ type: 'array', items });
const obj = (properties) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });

export const SHEET_SCHEMA = obj({
  tldr: str,
  sections: arrOf(obj({ title: str, kind: { type: 'string', enum: SECTION_KINDS }, items: arrOf(obj({ term: str, text: str })) })),
  diagram: DIAGRAM,
  table: obj({ title: str, headers: strArr, rows: arrOf(strArr) }),
  code: CODE,
  traps: strArr,
  examTips: strArr,
});

/* The Diagram and CodeBlock types, as the lesson prompt states them. */
const part = (from, to) => {
  const a = LESSON_TYPES.indexOf(from);
  const b = to ? LESSON_TYPES.indexOf(to, a) : -1;
  return a < 0 ? '' : LESSON_TYPES.slice(a, b < 0 ? undefined : b).trim();
};
export const SHEET_TYPES = `type Sheet = {
  tldr: string;                              // the whole topic in ONE plain sentence, <= 30 words
  sections: {                                // 3-6, in the order you would revise
    title: string;                           // <= 5 words, specific ("Insert, step by step", not "Details")
    kind: "terms"|"points"|"steps";
    items: { term: string; text: string }[]; // 2-6 per section; text <= 25 words
  }[];
  diagram: Diagram;                          // the ONE picture worth remembering; kind "none" if the topic has no shape
  table: { title: string; headers: string[]; rows: string[][] };  // one comparison / properties / Big-O table, or all empty
  code: CodeBlock;                           // the one snippet worth knowing by heart, <= 15 lines; source "" if none
  traps: string[];                           // 2-4, each "mistake → what is right"
  examTips: string[];                        // 1-3: what the exam asks you to do with this
};
${part('type CodeBlock', 'type Check')}
${part('type Diagram')}`;

export const SHEET_SYSTEM = 'You are an expert university tutor who writes exam revision sheets. Your sheets are complete, exact and ' +
  'easy to scan: everything examinable on one page, in the course\'s own terms, with nothing padded and nothing invented.';

/** The word budget, scaled by how much the topic holds. */
export function budgetOf(keyPoints) {
  const k = (keyPoints || []).length;
  return { min: 150, max: Math.min(700, Math.max(380, 220 + 22 * k)) };
}

/**
 * The ask. `topic` carries lesson, key_points and gaps; `className` names
 * the course; `note` is her note for a rewrite.
 */
export function sheetPrompt(topic, { className = '', note = '' } = {}) {
  const lesson = lessonForPrompt(topic);
  const points = (topic.key_points || []).map((k) => `  - ${k}`).join('\n') || '  - (everything the lesson teaches)';
  const b = budgetOf(topic.key_points);
  return `Write the ONE-PAGE REVISION SHEET for this topic: what a top student would pin above their desk the night before the exam. It must replace re-reading the lesson.

OUTPUT: one JSON object matching the Sheet type below. No prose outside the JSON.
<schema>
${SHEET_TYPES}
</schema>

WHAT MAKES IT GOOD
- Complete: every point of THE CHECKLIST appears somewhere (a term, a rule, a step, a table row or a trap), and so does every line under "alsoInTheDocument".
- Exact: the lesson's own names, notation, numbers, units, method names and example values. Never add a fact the lesson does not support; never contradict it.
- Dense, not wordy: phrases, not paragraphs. No filler ("this topic covers…", "it is important to…"), no hype.
- Easy to scan: 3-6 sections of 2-6 items, ordered the way you would revise (what it is → how it works → how to use it → edge cases). Balanced: no section more than twice as long as another; split a long one.
- tldr: the topic in one sentence a student could say out loud.
- Section kinds:
    terms  — key vocabulary. term = the word or symbol exactly as the course writes it; text = what it means, in plain words.
    points — rules, properties, facts, formulas. term = a 1-4 word label, or ""; text = the rule. A formula says what each symbol means.
    steps  — a procedure or algorithm, in order, one action per item. term = ""; text = the action.
- diagram: the picture that makes the topic click, labelled. To use the lesson's runningExample, give its kind with empty structure ({"kind": "<its kind>", "nodes": [], ...}) and highlight/label it with its ids. kind "none" when a picture would not help.
- table: when the topic compares things (X vs Y), has properties per case, or has costs (Big-O): one table, every row as wide as the headers. Otherwise headers [] and rows []. Do not repeat in the table what a section already says.
- code: only when the course has code for this topic, copied from the lesson. Otherwise source "".
- traps: the mistakes students actually make here (edge cases, off-by-one, confusing two terms), each "mistake → what is right".
- examTips: what a question on this asks you to DO (trace, compute, compare, define, write code), and how to get the marks.
- Markdown in text: **bold** for at most one key word per item; \`code\` for identifiers. Nothing else.
- Teach the subject, not the document: never mention pages, slides, "the lesson" or "the document"; no citation markers.
- About ${b.min}-${b.max} words in total (code and diagram do not count).

THE CHECKLIST — every point must be on the sheet:
${points}
${note ? `\nTHE STUDENT ASKED FOR THIS: ${String(note).slice(0, 300)}\n` : ''}
COURSE: ${className || '(not given)'}
TOPIC: ${topic.title}${topic.summary ? ` — ${topic.summary}` : ''}
THE LESSON (JSON):
${JSON.stringify(lesson).slice(0, 60000)}`;
}

/** The follow-up for a sheet that failed the lint: the sheet and its problems. */
export function fixSheetPrompt(sheet, problems) {
  return `This revision sheet breaks some rules. Fix ONLY the problems listed and return the WHOLE corrected sheet as ONE JSON object of the same shape (the Sheet type below). Keep everything else; never drop correct content.

PROBLEMS
${problems.map((p) => `- ${p.note}`).join('\n')}

<schema>
${SHEET_TYPES}
</schema>

<sheet>
${JSON.stringify(toWire(sheet)).slice(0, 60000)}
</sheet>`;
}

// ── Validation ───────────────────────────────────────────────────────────
const s = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const arr = (v) => (Array.isArray(v) ? v : []);

/**
 * The model's sheet, checked: { value } or { error }. `running`: the lesson's
 * running example (an empty diagram of its kind is filled from it).
 * `clean`: text hygiene (citations, sentences about the document).
 */
export function validateSheet(raw, { running = null, clean = (t) => [t, 0] } = {}) {
  if (!raw || typeof raw !== 'object') return { error: 'the answer was not a sheet object' };
  const c = (t, max) => clean(s(t, max))[0];
  const sections = arr(raw.sections).map((sec) => {
    const kind = SECTION_KINDS.includes(sec && sec.kind) ? sec.kind : 'points';
    const items = arr(sec && sec.items).map((it) => (typeof it === 'string' ? { term: '', text: c(it, 400) }
      : { term: c(it && it.term, 80), text: c(it && it.text, 400) }))
      .filter((it) => it.text).slice(0, 10);
    return { title: c(sec && sec.title, 80), kind, items };
  }).filter((sec) => sec.items.length).map((sec) => ({ ...sec, title: sec.title || defaultTitle(sec.kind) })).slice(0, 8);
  if (!sections.length) return { error: 'the sheet had no sections' };
  const sheet = { tldr: c(raw.tldr, 400), sections };
  const d = normDiagram(raw.diagram, running, 'cs');
  if (d) { delete d.frames; sheet.diagram = d; }   // a sheet is still: no walkthrough
  const tb = raw.table || {};
  // A blank header is a real column (a table's corner cell); all blank is no table.
  let headers = arr(tb.headers).map((h) => c(h, 60)).slice(0, 6);
  if (!headers.some(Boolean)) headers = [];
  const rows = arr(tb.rows).map((r) => arr(r).map((x) => c(x, 160)))
    .filter((r) => r.length === headers.length && r.some(Boolean)).slice(0, 14);
  if (headers.length >= 2 && rows.length) sheet.table = { title: c(tb.title, 80), headers, rows };
  const code = normCode(raw.code, null);
  if (code && code.source.split('\n').length <= 30) { delete code.annotations; sheet.code = code; }
  sheet.traps = arr(raw.traps).map((x) => c(x, 300)).filter(Boolean).slice(0, 5);
  sheet.examTips = arr(raw.examTips).map((x) => c(x, 300)).filter(Boolean).slice(0, 4);
  return { value: sheet };
}
const defaultTitle = (kind) => ({ terms: 'Key terms', steps: 'Steps', points: 'Key points' }[kind]);

/** Every word on the sheet, as one text (code and diagram included). */
export function sheetText(sheet) {
  if (!sheet) return '';
  const t = sheet.table;
  return [sheet.tldr || '', ...(sheet.sections || []).flatMap((x) => [x.title, ...x.items.flatMap((i) => [i.term, i.text])]),
    ...(t ? [t.title || '', ...t.headers, ...t.rows.flat()] : []), ...(sheet.code ? [sheet.code.source] : []),
    ...diagramText(sheet.diagram), ...(sheet.traps || []), ...(sheet.examTips || [])].filter(Boolean).join('\n');
}

/** The words she reads (not code, not the diagram): the budget counts these. */
function readingWords(sheet) {
  const t = sheet.table;
  return wordCount([sheet.tldr, ...sheet.sections.flatMap((x) => x.items.map((i) => `${i.term} ${i.text}`)),
    ...(t ? t.rows.flat() : []), ...(sheet.traps || []), ...(sheet.examTips || [])].join('\n'));
}

/** Key points the sheet leaves out: a number of it missing, or under half its words.
 *  `tokensOf` is breakdown.js's (stems, numbers). */
export function missingPoints(sheet, keyPoints, tokensOf) {
  const have = tokensOf(sheetText(sheet));
  return (keyPoints || []).filter((k) => {
    const tk = tokensOf(k);
    for (const n of tk.nums) if (!have.nums.has(n)) return true;
    if (!tk.words.size) return false;
    let hit = 0;
    tk.words.forEach((w) => { if (have.words.has(w)) hit++; });
    return tk.words.size <= 2 ? hit === 0 : hit / tk.words.size < 0.5;
  });
}

/**
 * What breaks the rules: [{ note, reask }]. A sheet that breaks a style rule
 * is still shown; only `reask` problems are worth a fix ask.
 */
export function lintSheet(sheet, keyPoints = [], tokensOf = null) {
  const out = [];
  const add = (note, reask) => out.push({ note, reask });
  if (!sheet) return [{ note: 'there is no sheet', reask: true }];
  if (!sheet.tldr) add('tldr is empty: give the topic in one sentence (<= 30 words)', true);
  else if (wordCount(sheet.tldr) > 40) add(`tldr has ${wordCount(sheet.tldr)} words; at most 30`, false);
  const n = sheet.sections.length;
  if (n < 2) add(`the sheet has ${n} section; it needs 3-6`, true);
  else if (n < 3 || n > MAX_SECTIONS) add(`the sheet has ${n} sections; it needs 3-6`, n > MAX_SECTIONS + 1);
  const sizes = sheet.sections.map((x) => x.items.length);
  sheet.sections.forEach((sec) => {
    if (sec.items.length > MAX_ITEMS) add(`section "${sec.title}" has ${sec.items.length} items; at most ${MAX_ITEMS} (split it)`, sec.items.length > MAX_ITEMS + 2);
    if (sec.kind === 'terms' && sec.items.some((i) => !i.term)) add(`section "${sec.title}" is "terms" but some items have no term`, false);
    sec.items.forEach((i) => {
      const w = wordCount(i.text);
      if (w > ITEM_REASK) add(`an item of "${sec.title}" has ${w} words; at most 25 — split it or cut it`, true);
      else if (w > ITEM_FLAG) add(`an item of "${sec.title}" has ${w} words; at most 25`, false);
    });
  });
  if (sizes.length >= 2 && Math.max(...sizes) >= 5 && Math.max(...sizes) > 2 * Math.min(...sizes) + 1) {
    add('the sections are unbalanced: no section more than twice as long as another — split the long one or merge the short one', false);
  }
  const b = budgetOf(keyPoints);
  const words = readingWords(sheet);
  if (words < 90) add(`the sheet has only ${words} words; it is too thin to revise from (aim for ${b.min}-${b.max})`, true);
  else if (words > b.max + 200) add(`the sheet has ${words} words; at most ${b.max} — cut repetition, keep every checklist point`, true);
  else if (words > b.max) add(`the sheet has ${words} words; at most ${b.max}`, false);
  if (!(sheet.traps || []).length) add('traps is empty: give 2-4 common mistakes as "mistake → what is right"', false);
  if (tokensOf && (keyPoints || []).length) {
    const miss = missingPoints(sheet, keyPoints, tokensOf);
    if (miss.length) {
      add(`these checklist points are missing from the sheet — add each one (as a term, point, step, table row or trap):\n${miss.map((m) => `    - ${m}`).join('\n')}`,
        miss.length >= Math.max(2, Math.ceil(keyPoints.length * 0.15)));
    }
  }
  return out;
}

export const needsFix = (problems) => problems.some((p) => p.reask);
export const badness = (problems) => problems.reduce((k, p) => k + (p.reask ? 10 : 1), 0);

/** Back to the wire shape, for a fix ask (every field present). */
export function toWire(sheet) {
  const D = { id: '', kind: 'none', caption: '', highlight: [], dim: [], labels: [], frames: [], root: '', nodes: [], edges: [], showNulls: false,
    links: [], pointers: [], circular: false, doubly: false, cells: [], capacity: 0, indices: false, className: '', fields: [], items: [],
    headers: [], rows: [], boxes: [], arrows: [], direction: 'TB', events: [] };
  const d = sheet.diagram;
  return {
    tldr: sheet.tldr || '',
    sections: (sheet.sections || []).map((x) => ({ title: x.title, kind: x.kind, items: x.items.map((i) => ({ term: i.term || '', text: i.text })) })),
    diagram: d ? { ...D, ...d, cells: (d.cells || []).map((c) => c || ''),
      links: (d.links || []).map((l) => ({ ...l, to: l.to || '' })),
      fields: (d.fields || []).map((f) => ({ ...f, pointsTo: f.pointsTo || '' })),
      pointers: (d.pointers || []).map((p) => ({ name: p.name, target: p.target || '', index: p.index == null ? 0 : p.index })),
      frames: [] } : D,
    table: sheet.table ? { title: sheet.table.title || '', headers: sheet.table.headers, rows: sheet.table.rows } : { title: '', headers: [], rows: [] },
    code: sheet.code ? { language: sheet.code.language, source: sheet.code.source, annotations: [] } : { language: '', source: '', annotations: [] },
    traps: sheet.traps || [], examTips: sheet.examTips || [],
  };
}

export default { SHEET_SCHEMA, SHEET_TYPES, SHEET_SYSTEM, SHEET_V, sheetPrompt, fixSheetPrompt, validateSheet, lintSheet, missingPoints, sheetText, needsFix, badness, toWire, budgetOf };
