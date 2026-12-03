/* ============================================================================
 * StudyOS — cheat sheets: schema, prompt, validation, lint  (pure)
 * ============================================================================
 * A topic's study guide: everything the lesson teaches (every step, plus the
 * document lines no lesson teaches), explained well enough to learn the topic
 * from the sheet alone, yet organised to scan. Written by its OWN ask from the
 * finished lesson and checked against the topic's checklist (topic.key_points)
 * and the lesson's steps. The lesson's own `cheatSheet` (a by-product of the
 * lesson ask) stays as the fallback.
 *
 * Stored by breakdown.js in studyos_sheets/{fileId}, beside the lesson, so a
 * new sheet never changes the lesson, its cards or its explainer's hash:
 *   topics[topicId] = { sheet, v, lessonHash, provider, model, savedAt, lint }
 *
 *   sheet = { tldr, whyItMatters?, sections: [{title, kind: terms|points|steps, intro, items: [{term, text}]}],
 *             workedExample?: {title, setup, steps, result}, diagram?, table?: {title, headers, rows}, code?,
 *             traps: [], examTips: [] }
 * ------------------------------------------------------------------------- */

import { DIAGRAM, CODE, LESSON_TYPES, normDiagram, normCode, diagramText, wordCount } from './lesson-v2.js';
import { lessonForPrompt } from './lesson-video.js';

export const SECTION_KINDS = ['terms', 'points', 'steps'];
/* In every cache key and every saved entry: a new prompt never gets an old
 * answer, and a sheet written for an older spec reads as stale. */
export const SHEET_V = 2;
const MIN_SECTIONS = 4, MAX_SECTIONS = 8, MAX_ITEMS = 8, ITEM_FLAG = 45, ITEM_REASK = 70, INTRO_FLAG = 60;
/* The lesson steps that teach something (a hook, a quiz or a recap does not). */
const TEACHING_STEPS = ['concept', 'diagram', 'code', 'walkthrough', 'compare', 'trap', 'figure'];

// ── Wire schema (every field present; strict-schema providers need that) ──
const str = { type: 'string' };
const strArr = { type: 'array', items: str };
const arrOf = (items) => ({ type: 'array', items });
const obj = (properties) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });

export const SHEET_SCHEMA = obj({
  tldr: str,
  whyItMatters: str,
  sections: arrOf(obj({ title: str, kind: { type: 'string', enum: SECTION_KINDS }, intro: str, items: arrOf(obj({ term: str, text: str })) })),
  workedExample: obj({ title: str, setup: str, steps: strArr, result: str }),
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
  tldr: string;                              // the whole topic in ONE plain sentence, <= 35 words
  whyItMatters: string;                      // 1-2 sentences: what this is for / the problem it solves
  sections: {                                // 4-8, in the order you would learn it
    title: string;                           // <= 6 words, specific ("Inserting, step by step", not "Details")
    kind: "terms"|"points"|"steps";
    intro: string;                           // 1-3 plain sentences that explain the idea before the list
    items: { term: string; text: string }[]; // 2-8 per section; text <= 40 words
  }[];
  workedExample: { title: string; setup: string; steps: string[]; result: string };
                                             // the lesson's example traced with real values, one action per step;
                                             // all empty only when the topic has no procedure to trace
  diagram: Diagram;                          // the ONE picture worth remembering; kind "none" if the topic has no shape
  table: { title: string; headers: string[]; rows: string[][] };  // one comparison / properties / Big-O table, or all empty
  code: CodeBlock;                           // the one snippet worth knowing, <= 20 lines; source "" if none
  traps: string[];                           // 2-5, each "mistake → what is right"
  examTips: string[];                        // 1-4: what the exam asks you to do with this, and how to get the marks
};
${part('type CodeBlock', 'type Check')}
${part('type Diagram')}`;

export const SHEET_SYSTEM = 'You are an expert university tutor who writes study guides. Your guides teach a topic completely ' +
  'to a student who never attended the class: every idea explained in plain words, every example worked, organised so it ' +
  'is easy to scan and revise from, in the course\'s own terms, with nothing padded and nothing invented.';

/** The word budget, scaled by how much the topic holds. */
export function budgetOf(keyPoints) {
  const k = (keyPoints || []).length;
  return { min: 400, max: Math.min(1800, Math.max(900, 700 + 45 * k)) };
}

/**
 * The ask. `topic` carries lesson, key_points and gaps; `className` names
 * the course; `note` is her note for a rewrite.
 */
export function sheetPrompt(topic, { className = '', note = '' } = {}) {
  const lesson = lessonForPrompt(topic);
  const points = (topic.key_points || []).map((k) => `  - ${k}`).join('\n') || '  - (everything the lesson teaches)';
  const taught = teachingHeadings(topic.lesson).map((h) => `  - ${h}`).join('\n') || '  - (every step of the lesson)';
  const b = budgetOf(topic.key_points);
  return `Write the STUDY GUIDE for this topic. Someone who never saw the lesson must be able to learn the topic from this alone, and someone who did must be able to revise from it the night before the exam.

OUTPUT: one JSON object matching the Sheet type below. No prose outside the JSON.
<schema>
${SHEET_TYPES}
</schema>

WHAT MAKES IT GOOD
- Complete: everything the lesson teaches is on the sheet — every step under "WHAT THE LESSON TEACHES", every point of THE CHECKLIST, and every line under "alsoInTheDocument". Nothing taught is left out.
- Teaches, not just reminds: define every term before you use it; say what each symbol in a formula means and plug in one example value; for a procedure give every step AND why it is done. A reader should never meet a word the sheet has not explained.
- Exact: the lesson's own names, notation, numbers, units, method names and example values. Never add a fact the lesson does not support; never contradict it.
- Clear: short plain sentences. No filler ("this topic covers…", "it is important to…"), no hype, no repetition.
- Organised: 4-8 sections of 2-8 items, in the order you would learn it: what it is → key terms → how it works → rules, formulas and edge cases → how it compares / what it costs. Balanced: no section more than twice as long as another; split a long one, merge a tiny one.
- tldr: the topic in one sentence a student could say out loud. whyItMatters: the problem it solves, in 1-2 sentences.
- Every section opens with an intro: 1-3 sentences that explain the idea in plain words, so the items below it make sense.
- Section kinds:
    terms  — key vocabulary. term = the word or symbol exactly as the course writes it; text = what it means, in plain words, with a tiny example when it helps.
    points — rules, properties, facts, formulas. term = a 1-4 word label, or ""; text = the rule and why it holds. A formula says what each symbol means.
    steps  — a procedure or algorithm, in order, one action per item. term = ""; text = the action and why.
- workedExample: trace the lesson's own example (its runningExample, walkthrough or practice numbers) from start to finish, one action per step, showing the values at each step (e.g. "26 % 11 = 4 → slot 4 is taken, try j = 1"). result = the final answer. Use more than one case in the steps when the lesson works several (e.g. one per method). All fields "" / [] only when there is nothing to trace.
- diagram: the picture that makes the topic click, labelled. To use the lesson's runningExample, give its kind with empty structure ({"kind": "<its kind>", "nodes": [], ...}) and highlight/label it with its ids. kind "none" when a picture would not help.
- table: when the topic compares things (X vs Y), has properties per case, or has costs (Big-O): one table, every row as wide as the headers. Otherwise headers [] and rows []. Do not repeat in the table what a section already says.
- code: only when the course has code for this topic, copied from the lesson. Otherwise source "".
- traps: the mistakes students actually make here (edge cases, off-by-one, confusing two terms), each "mistake → what is right".
- examTips: what a question on this asks you to DO (trace, compute, compare, define, write code), and how to get the marks.
- Markdown in text: **bold** for at most one key word per item; \`code\` for identifiers. Nothing else.
- Teach the subject, not the document: never mention pages, slides, "the lesson" or "the document"; no citation markers.
- About ${b.min}-${b.max} words in total (code and diagram do not count). Complete beats short.

WHAT THE LESSON TEACHES — each of these must be explained on the sheet:
${taught}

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
  return `This study guide breaks some rules. Fix ONLY the problems listed and return the WHOLE corrected guide as ONE JSON object of the same shape (the Sheet type below). Keep everything else; never drop correct content.

PROBLEMS
${problems.map((p) => `- ${p.note}`).join('\n')}

<schema>
${SHEET_TYPES}
</schema>

<sheet>
${JSON.stringify(toWire(sheet)).slice(0, 60000)}
</sheet>`;
}

/** The headings of a v2 lesson's teaching steps (what the sheet must cover). */
export function teachingHeadings(lesson) {
  if (!lesson || lesson.version !== 2) return [];
  return (lesson.steps || []).filter((x) => TEACHING_STEPS.includes(x.type) && x.heading).map((x) => x.heading);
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
    const items = arr(sec && sec.items).map((it) => (typeof it === 'string' ? { term: '', text: c(it, 600) }
      : { term: c(it && it.term, 80), text: c(it && it.text, 600) }))
      .filter((it) => it.text).slice(0, 12);
    const out = { title: c(sec && sec.title, 80), kind, items };
    const intro = c(sec && sec.intro, 600);
    if (intro) out.intro = intro;
    return out;
  }).filter((sec) => sec.items.length).map((sec) => ({ ...sec, title: sec.title || defaultTitle(sec.kind) })).slice(0, 10);
  if (!sections.length) return { error: 'the sheet had no sections' };
  const sheet = { tldr: c(raw.tldr, 400) };
  const why = c(raw.whyItMatters, 500);
  if (why) sheet.whyItMatters = why;
  sheet.sections = sections;
  const we = raw.workedExample || {};
  const weSteps = arr(we.steps).map((x) => c(x, 400)).filter(Boolean).slice(0, 16);
  if (weSteps.length) sheet.workedExample = { title: c(we.title, 120), setup: c(we.setup, 500), steps: weSteps, result: c(we.result, 400) };
  const d = normDiagram(raw.diagram, running, 'cs');
  if (d) { delete d.frames; sheet.diagram = d; }   // a sheet is still: no walkthrough
  const tb = raw.table || {};
  // A blank header is a real column (a table's corner cell); all blank is no table.
  let headers = arr(tb.headers).map((h) => c(h, 60)).slice(0, 6);
  if (!headers.some(Boolean)) headers = [];
  const rows = arr(tb.rows).map((r) => arr(r).map((x) => c(x, 200)))
    .filter((r) => r.length === headers.length && r.some(Boolean)).slice(0, 16);
  if (headers.length >= 2 && rows.length) sheet.table = { title: c(tb.title, 80), headers, rows };
  const code = normCode(raw.code, null);
  if (code && code.source.split('\n').length <= 40) { delete code.annotations; sheet.code = code; }
  sheet.traps = arr(raw.traps).map((x) => c(x, 400)).filter(Boolean).slice(0, 6);
  sheet.examTips = arr(raw.examTips).map((x) => c(x, 400)).filter(Boolean).slice(0, 5);
  return { value: sheet };
}
const defaultTitle = (kind) => ({ terms: 'Key terms', steps: 'Steps', points: 'Key points' }[kind]);

/** The words of a worked example, as a list. */
const exampleWords = (we) => (we ? [we.title, we.setup, ...(we.steps || []), we.result] : []);

/** Every word on the sheet, as one text (code and diagram included). */
export function sheetText(sheet) {
  if (!sheet) return '';
  const t = sheet.table;
  return [sheet.tldr || '', sheet.whyItMatters || '',
    ...(sheet.sections || []).flatMap((x) => [x.title, x.intro || '', ...x.items.flatMap((i) => [i.term, i.text])]),
    ...exampleWords(sheet.workedExample),
    ...(t ? [t.title || '', ...t.headers, ...t.rows.flat()] : []), ...(sheet.code ? [sheet.code.source] : []),
    ...diagramText(sheet.diagram), ...(sheet.traps || []), ...(sheet.examTips || [])].filter(Boolean).join('\n');
}

/** The words she reads (not code, not the diagram): the budget counts these. */
function readingWords(sheet) {
  const t = sheet.table;
  return wordCount([sheet.tldr, sheet.whyItMatters,
    ...sheet.sections.flatMap((x) => [x.intro, ...x.items.map((i) => `${i.term} ${i.text}`)]),
    ...exampleWords(sheet.workedExample),
    ...(t ? t.rows.flat() : []), ...(sheet.traps || []), ...(sheet.examTips || [])].filter(Boolean).join('\n'));
}

/** Whether a text is on the sheet: a number of it missing, or under half its words. */
function covered(have, text, tokensOf) {
  const tk = tokensOf(text);
  for (const n of tk.nums) if (!have.nums.has(n)) return false;
  if (!tk.words.size) return true;
  let hit = 0;
  tk.words.forEach((w) => { if (have.words.has(w)) hit++; });
  return tk.words.size <= 2 ? hit > 0 : hit / tk.words.size >= 0.5;
}

/** Key points the sheet leaves out. `tokensOf` is breakdown.js's (stems, numbers). */
export function missingPoints(sheet, keyPoints, tokensOf) {
  const have = tokensOf(sheetText(sheet));
  return (keyPoints || []).filter((k) => !covered(have, k, tokensOf));
}

/** The lesson's teaching steps the sheet leaves out (judged by their headings). */
export function missingSteps(sheet, lesson, tokensOf) {
  const have = tokensOf(sheetText(sheet));
  return teachingHeadings(lesson).filter((h) => !covered(have, h, tokensOf));
}

/**
 * What breaks the rules: [{ note, reask }]. A sheet that breaks a style rule
 * is still shown; only `reask` problems are worth a fix ask. `lesson`: the
 * topic's lesson, for the step coverage and the worked example.
 */
export function lintSheet(sheet, keyPoints = [], tokensOf = null, { lesson = null } = {}) {
  const out = [];
  const add = (note, reask) => out.push({ note, reask });
  if (!sheet) return [{ note: 'there is no sheet', reask: true }];
  if (!sheet.tldr) add('tldr is empty: give the topic in one sentence (<= 35 words)', true);
  else if (wordCount(sheet.tldr) > 45) add(`tldr has ${wordCount(sheet.tldr)} words; at most 35`, false);
  const n = sheet.sections.length;
  if (n < 3) add(`the sheet has ${n} section${n === 1 ? '' : 's'}; it needs ${MIN_SECTIONS}-${MAX_SECTIONS}`, true);
  else if (n < MIN_SECTIONS || n > MAX_SECTIONS) add(`the sheet has ${n} sections; it needs ${MIN_SECTIONS}-${MAX_SECTIONS}`, n > MAX_SECTIONS + 1);
  const sizes = sheet.sections.map((x) => x.items.length);
  const noIntro = sheet.sections.filter((x) => !x.intro).map((x) => `"${x.title}"`);
  if (noIntro.length) add(`these sections have no intro — open each with 1-3 plain sentences that explain the idea: ${noIntro.join(', ')}`, noIntro.length > n / 2);
  sheet.sections.forEach((sec) => {
    if (sec.items.length > MAX_ITEMS) add(`section "${sec.title}" has ${sec.items.length} items; at most ${MAX_ITEMS} (split it)`, sec.items.length > MAX_ITEMS + 2);
    if (sec.kind === 'terms' && sec.items.some((i) => !i.term)) add(`section "${sec.title}" is "terms" but some items have no term`, false);
    if (sec.intro && wordCount(sec.intro) > INTRO_FLAG) add(`the intro of "${sec.title}" has ${wordCount(sec.intro)} words; at most 50`, false);
    sec.items.forEach((i) => {
      const w = wordCount(i.text);
      if (w > ITEM_REASK) add(`an item of "${sec.title}" has ${w} words; at most 40 — split it`, true);
      else if (w > ITEM_FLAG) add(`an item of "${sec.title}" has ${w} words; at most 40`, false);
    });
  });
  if (sizes.length >= 2 && Math.max(...sizes) >= 5 && Math.max(...sizes) > 2 * Math.min(...sizes) + 1) {
    add('the sections are unbalanced: no section more than twice as long as another — split the long one or merge the short one', false);
  }
  const b = budgetOf(keyPoints);
  const words = readingWords(sheet);
  if (words < 250) add(`the sheet has only ${words} words; it is too thin to learn from (aim for ${b.min}-${b.max}): explain each idea, don't just name it`, true);
  else if (words < b.min) add(`the sheet has ${words} words; aim for ${b.min}-${b.max}`, false);
  else if (words > b.max + 400) add(`the sheet has ${words} words; at most ${b.max} — cut repetition, keep everything taught`, true);
  else if (words > b.max) add(`the sheet has ${words} words; at most ${b.max}`, false);
  if (!(sheet.traps || []).length) add('traps is empty: give 2-5 common mistakes as "mistake → what is right"', false);
  const steps = (lesson && lesson.version === 2 && lesson.steps) || [];
  if (!sheet.workedExample && steps.some((x) => ['walkthrough', 'practice'].includes(x.type))) {
    add('workedExample is empty: trace the lesson\'s own example step by step with its values', false);
  }
  if (tokensOf && (keyPoints || []).length) {
    const miss = missingPoints(sheet, keyPoints, tokensOf);
    if (miss.length) {
      add(`these checklist points are missing from the sheet — add each one (as a term, point, step, table row or trap):\n${miss.map((m) => `    - ${m}`).join('\n')}`,
        miss.length >= Math.max(2, Math.ceil(keyPoints.length * 0.15)));
    }
  }
  if (tokensOf && lesson) {
    const all = teachingHeadings(lesson);
    const miss = missingSteps(sheet, lesson, tokensOf);
    if (miss.length) {
      add(`these parts of what was taught are missing from the sheet — explain each one:\n${miss.map((m) => `    - ${m}`).join('\n')}`,
        miss.length >= Math.max(2, Math.ceil(all.length / 3)));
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
  const we = sheet.workedExample;
  return {
    tldr: sheet.tldr || '',
    whyItMatters: sheet.whyItMatters || '',
    sections: (sheet.sections || []).map((x) => ({ title: x.title, kind: x.kind, intro: x.intro || '', items: x.items.map((i) => ({ term: i.term || '', text: i.text })) })),
    workedExample: we ? { title: we.title || '', setup: we.setup || '', steps: we.steps || [], result: we.result || '' } : { title: '', setup: '', steps: [], result: '' },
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

export default { SHEET_SCHEMA, SHEET_TYPES, SHEET_SYSTEM, SHEET_V, sheetPrompt, fixSheetPrompt, validateSheet, lintSheet, missingPoints, missingSteps, teachingHeadings, sheetText, needsFix, badness, toWire, budgetOf };
