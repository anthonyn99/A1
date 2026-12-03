/* ============================================================================
 * StudyOS — topic breakdown  (topics → lessons → flashcards)
 * ============================================================================
 * One click on a document:
 *   1. ONE call lists the document's topics, covering all of it, in order.
 *   2. ONE call per topic writes its lesson and its flashcards.
 * Each topic is saved the moment it is written, so a closed tab loses at most
 * the topic in flight, and resume() picks the rest up at the next boot.
 *
 * The lesson format is SOLO-LEVELING's (worker/src/tutor.ts): an ordered list
 * of typed blocks, whose MIX adapts to the topic. SOLO picked the mix from a
 * stat's category; here the topic call labels each topic's `style` itself.
 *
 * ── STORAGE ───────────────────────────────────────────────────────────────
 *   studyos_topics/{fileId}   Firestore, one doc per source document, via
 *                             _fbSaveDoc/_fbLoadDoc. NOT the main StudyOS doc:
 *                             lessons are ~20 KB each, and that doc is one
 *                             whole-document write capped at 1 MB.
 *   IndexedDB sos_topics      the local copy — localStorage on this origin
 *                             is known to be full.
 *   FileEntry.study           a tiny summary on the file itself ({status,
 *                             done, total}) so a module's file list can show
 *                             "12 topics" without loading twelve lessons.
 *                             `study`, not `_study`: underscore keys are
 *                             stripped on save.
 *   Flashcards                the existing FSRS deck (deck.addExternal), under
 *                             noteId 'topic_<fileId>_<topicId>' — so they show
 *                             in Cards Due and every review, like any card.
 * ------------------------------------------------------------------------- */

import * as ai from './ai.js';
import * as deck from './deck.js';
import * as fsrs from './fsrs.js';
import * as pipeline from './pipeline.js';
import { store } from './store.js';
import * as v2 from './lesson-v2.js';
import * as video from './lesson-video.js';
import * as cs from './cheat-sheet.js';

export const STYLES = ['concept', 'procedure', 'applied', 'definitions'];
export const KINDS = ['read', 'example', 'steps', 'check', 'recap', 'figure'];
const MAX_TOPICS = 15;
const MAX_BLOCKS = 16;
const MAX_BLOCKS_FILLED = 18;      // after the gap follow-up adds its blocks
// In every bridge cache key: an answer written under the old prompts (one
// card per fact) is never handed back for the new ones.
export const PROMPT_V = 2;
const MAX_QUESTIONS = 6;
const MAX_DRAWN = 2;                // drawn figures per lesson
const MAX_SVG = 12 * 1024;
const DOC_LIMIT = 900 * 1024;       // Firestore's hard cap is 1 MiB per doc
// v2 lessons (typed steps, diagrams as data) have their own cache keys.
export const PROMPT_V2 = 1;
const MAX_FIX_ASKS = 2;             // lint repair round-trips (spec §6.3)

export const noteIdFor = (fileId, topicId) => `topic_${fileId}_${topicId}`;
export const notePrefixFor = (fileId) => `topic_${fileId}_`;

// ── Schemas (JSON Schema; every provider gets the same one) ──────────────
/* Flat on purpose: a block carries EVERY field, and the unused ones are
 * empty. A oneOf-per-kind schema is what the shape "really" is, but strict
 * JSON-schema modes (OpenAI's, Anthropic's) handle a flat object everywhere,
 * and the validator below ignores the fields a kind does not use. */
const str = { type: 'string' };
const strArr = { type: 'array', items: str };
const obj = (properties) => ({ type: 'object', additionalProperties: false,
  required: Object.keys(properties), properties });

export const TOPICS_SCHEMA = obj({
  topics: { type: 'array', items: obj({
    title: str, summary: str,
    style: { type: 'string', enum: STYLES },
    key_points: strArr, pages: str,
  }) },
});

export const LESSON_SCHEMA = obj({
  blocks: { type: 'array', items: obj({
    kind: { type: 'string', enum: KINDS },
    title: str,
    markdown: str,
    steps: { type: 'array', items: obj({ title: str, body: str }) },
    questions: { type: 'array', items: obj({
      q: str, choices: strArr, answer: str, explanation: str,
    }) },
    points: strArr,
    page: { type: 'integer' },
    svg: str,
  }) },
  flashcards: { type: 'array', items: obj({
    kind: { type: 'string', enum: ['basic', 'cloze'] },
    front: str, back: str, extra: str,
    priority: { type: 'integer' },
  }) },
});

/** The gap follow-up writes lesson blocks only — never cards (§6.5): the
 *  lesson must be complete, the deck must not. */
export const GAPS_SCHEMA = obj({ blocks: LESSON_SCHEMA.properties.blocks });

// ── Prompts ──────────────────────────────────────────────────────────────
const SYSTEM =
  'You are an expert university tutor. You turn course material into study ' +
  'material that is complete — nothing examinable left out — and easy to ' +
  'understand. You write in plain, direct language for a student who is ' +
  'seeing the material for the first time, and you use the document\'s ' +
  'notation, terms and examples. You teach the subject itself: you never ' +
  'talk about the document, its pages or its slides.';

/** How the document reaches the model: its page text in the prompt (always,
 *  for text-only providers), and/or the PDF attached. */
function sourceIntro(sourceName, className, source, attached) {
  const what = `course material${className ? ` for ${className}` : ''}: "${sourceName}"`;
  if (!source) return `The attached PDF is ${what}.`;
  return `The document is ${what}. Its text is below, page by page${attached
    ? ' (the PDF itself is attached too — use it for diagrams and figures)' : ''}.

<document>
${source}
</document>`;
}

/** Her own prompt from a prompts module, ADDED to the built-in one, just
 *  before the reply format — never in place of it. The rules it cannot
 *  override are the ones the checks against the PDF depend on. Empty →
 *  nothing, so a plain breakdown's prompt is unchanged. */
function instructionsBlock(instructions) {
  const text = String(instructions || '').trim();
  if (!text) return '';
  return `
THE STUDENT'S OWN INSTRUCTIONS — follow them for what to emphasise and how to explain. They never override the rules above about covering the whole document, staying faithful to it, or the reply format.
<instructions>
${text}
</instructions>
`;
}

export function topicsPrompt({ className, sourceName, source = '', attached = true, feedback = '', instructions = '' }) {
  return `${sourceIntro(sourceName, className, source, attached)}

Break it into the TOPICS a student must learn, so that studying every topic covers the ENTIRE document.
${feedback ? `
YOUR PREVIOUS LIST WAS REJECTED — it did not match this document:
${feedback}
List the topics of THIS document only, from its text above.
` : ''}
RULES
- Cover the whole document with no gaps, in the order it presents the material. Every section, definition, formula, algorithm and worked example belongs to exactly one topic.
- Only what is IN the document. Never add a topic the document does not teach.${source ? `
- Every page with teaching content belongs to a topic.` : ''}
- NO topic for: title slides, agenda / objectives / outline / learning-goals slides, review-question slides with no answers, references, acknowledgements, copyright or publisher notices, "thank you" / closing slides, or course logistics. Those pages are not material.
- 3 to ${MAX_TOPICS} topics. Each topic is one sitting of study (10-25 minutes): big enough to be worth a lesson, small enough to master in one go. Split a long chapter; merge slides that only make sense together.
- Titles are concrete and specific. "Converting an ER diagram to tables" is a topic; "Databases" is not.
- summary: one or two sentences saying exactly what the topic covers.
- key_points: EVERY fact, definition, formula, rule and procedure this topic must teach. The lesson is written against this checklist, so leave nothing out.
- pages: where it is in the document, e.g. "4-9" or "4-9, 12" (slide or page numbers${source ? ' — the numbers of the "--- page N ---" markers' : ''}).
- style: what kind of learning the topic needs —
    concept      ideas and theory to understand: why and how things work
    procedure    a method, algorithm or calculation to carry out step by step
    applied      using knowledge on realistic problems or scenarios
    definitions  a set of terms and distinctions to get exactly right
- Skip course logistics (syllabus, grading, office hours) unless that is the whole document.
${instructionsBlock(instructions)}
Reply with ONE JSON object and nothing else:
{"topics": [{"title": "...", "summary": "...", "style": "concept", "key_points": ["..."], "pages": "1-4"}]}`;
}

export const STYLE_GUIDE = {
  concept:
    'This topic is CONCEPTUAL. Build real understanding: two or more `read` blocks that build on each ' +
    'other (the intuition first, then the precise version, then the edge cases), an `example` that makes ' +
    'it concrete, a `check` of 3-5 questions on understanding, then a `recap`.',
  procedure:
    'This topic is a PROCEDURE. Teach the method so they can DO it: a short `read` on what it is for and ' +
    'when to use it, a `steps` block that walks through the method one step at a time, a fully worked ' +
    '`example` with real values showing every intermediate result, a second harder `example` if the ' +
    'method has cases, a `check` of application questions, then a `recap`.',
  applied:
    'This topic is APPLIED. Lead with the problem: an `example` scenario first, then a `read` explaining ' +
    'the principle behind it and why it works, another `example` that varies the situation, a `check` of ' +
    'scenario questions, then a `recap`.',
  definitions:
    'This topic is about DEFINITIONS and distinctions. A `read` that defines each term precisely in plain ' +
    'words, a markdown comparison table wherever terms are easily confused, an `example` showing each in ' +
    'use, a `check` that tests the distinctions, then a `recap`.',
};

/** The FIGURES section of a lesson ask: when to show one of the document's
 *  figure pages, when to draw a diagram instead, and how to draw it. */
function figureGuide(figurePages) {
  const list = figurePages.join(', ');
  return `FIGURES — a lesson can show pictures, where a picture genuinely helps.${figurePages.length ? `
- The document has a figure on ${figurePages.length === 1 ? `page ${list}` : `pages ${list}`} of this topic. Show one with
  {"kind": "figure", "page": <that page>, "svg": ""} right next to the block that explains it, when the document's own figure shows the idea well.` : ''}
- Draw a diagram — {"kind": "figure", "svg": "<svg ...>...</svg>"} — when a picture would teach something the
  document has no figure for (a process, a structure, a comparison, a graph)${figurePages.length
    ? ', or when a listed page\'s figure is cluttered, blurry or only half relevant and a cleaner one teaches better: then set "page" to the page you are redrawing' : ''}. Otherwise "page" is 0.
- ${figurePages.length ? 'Each listed page is shown or redrawn exactly once. ' : ''}At most ${MAX_DRAWN} drawn figures. Never a decorative one.
- "title": what the figure shows. "markdown": what to notice in it — its parts, labels, arrows (may be "").
- Drawing rules: one self-contained <svg> with a viewBox, under 10 KB. Only shapes, lines, paths and <text>:
  no scripts, no <image>, no <foreignObject>, no links, no external fonts or styles. Dark strokes and text on a
  white background. Every label uses the document's own terms and values — nothing the source does not say.`;
}

export function lessonPrompt({ className, sourceName, topic, index, all, source = '', attached = true, figures = [], figurePages = [], instructions = '',
  budget = cardBudget(topic), written = [], carded = [], objectives = [] }) {
  const others = all.filter((t) => t.id !== topic.id).map((t) => `  - ${t.title}`).join('\n');
  const checklist = (topic.key_points || []).map((k) => `  - ${k}`).join('\n') || '  - (use the summary)';
  const owned = written.filter((t) => t.id !== topic.id)
    .map((t) => `  - ${t.title}${(t.key_points || []).length ? ': ' + t.key_points.slice(0, 8).join('; ') : ''}`).join('\n');
  const already = carded.slice(0, 60).map((f) => `  - ${String(f).slice(0, 160)}`).join('\n');
  return `Write ONE lesson from ${source ? 'the course material below' : 'the attached course material'}${className ? ` for a student in ${className}` : ''}.
${source ? `
SOURCE — this topic's pages of "${sourceName}", verbatim${attached ? ' (the whole PDF is attached too, for its diagrams)' : ''}:
<source>
${source}
</source>
Teach every idea in the source a student could be examined on: every fact, number, unit, term, rule and worked example.
You may add explanation, intuition and examples. Skip decoration: slide headers, repeated titles, publisher and copyright lines, decorative images.
` : ''}${objectives.length ? `
LEARNING OBJECTIVES the course states — make sure the lesson lets the student do the ones that belong to this topic:
${objectives.slice(0, 20).map((o) => `  - ${o}`).join('\n')}
` : ''}${figures.length ? `
FIGURES — ${figures.length === 1 ? `page ${figures[0]} is` : `pages ${figures.join(', ')} are`} attached as ${figures.length === 1 ? 'an image' : 'images, in that order'}. They are part of the source: teach what each one shows (a diagram's parts, labels and arrows; a table's contents; what a picture illustrates), not only the text around it.
` : ''}
THE TOPIC
  title: ${topic.title}
  what it covers: ${topic.summary || '(use the title)'}
  where: ${topic.pages ? `pages/slides ${topic.pages} of` : 'in'} "${sourceName}"
  it is topic ${index + 1} of ${all.length}. The others are taught in their own lessons — do not teach them here:
${others || '  (none)'}

THE CHECKLIST — the lesson must teach every one of these:
${checklist}

HOW TO SHAPE IT
${STYLE_GUIDE[topic.style] || STYLE_GUIDE.concept}

BLOCK TYPES — the lesson is an ordered list of these, at most ${MAX_BLOCKS}:
  read     "markdown": the explanation itself
  example  "markdown": a worked example or concrete scenario, step by step, with real values
  steps    "steps": [{"title", "body"}] — a procedure walked through one step at a time
  check    "questions": 3-5 multiple-choice checks (shape below)
  recap    "points": the key takeaways, one line each
  figure   ${figurePages.length ? '"page": a figure page of the document, or ' : ''}"svg": a diagram you draw (below)
Every block has a short "title". Fields a block's kind does not use are empty ("", [] or 0).

${figureGuide(figurePages)}

CHECK QUESTIONS — every one is multiple choice:
  {"q": "...", "choices": ["...", "...", "...", "..."], "answer": "<exactly one of the choices>",
   "explanation": "why it is right, and why the most tempting wrong choice is wrong"}
Give 3-5 choices, all plausible — never throwaway options. Test understanding and application, not trivia.
Never test anything the lesson did not teach.

WRITING RULES
- Thorough: teach EVERY checklist item and every detail on those pages a student could be examined on —
  definitions, formulas, conditions, exceptions, edge cases. Do not summarise detail away.
- Clear and simple: plain words, short sentences and paragraphs. Define every term the first time it
  appears. Explain WHY, not only what. Build from what the student already knows.
- Use the document's own notation and terminology so the lesson matches the course.
- Markdown bodies may use ### headings, **bold**, lists, \`code\`, fenced code blocks and tables.
  Put formulas, SQL and code in code formatting.
- Write to the reader as "you". No filler, no "in today's world", no restating the title.
- Teach the subject, not the document. Never mention pages, slides, "the document", "the source",
  "this lesson", the textbook, its publisher or copyright. Never include citation markers like [1].
- Finish with a recap block.

FLASHCARDS — then write the cards worth remembering for the exam, not one per line.
- Budget: between ${budget.min} and ${budget.max} cards for this topic. Fewer is better if the topic is small.
- Each card tests ONE idea a student would be examined on: a definition that matters, a formula and when to
  use it, a key distinction between confusable terms, a step of a procedure people get wrong, a cause→effect, a "why".
- NEVER write cards about: slide or page titles and headings, what a page "says" or "shows", the textbook,
  authors, publisher, copyright, dates of the slides, course logistics, how to read the lesson, or trivia
  nobody is examined on (the exact wording of a list heading).
- Prefer understanding over recall of wording: a "why" or "how" card beats a card that asks for a phrase.
- Group tightly related atomic facts: a set of prefixes or units is ONE card with a small Markdown table,
  or one cloze card with numbered blanks — never one card per item per property.
- Use cloze for a fact embedded in a sentence or formula: kind "cloze", front like
  "A relation is in 3NF if it is in 2NF and has no {{1::transitive dependencies}}.", back "".
- Code, SQL and formulas go in Markdown code formatting.
- front: a specific question or cloze sentence (at most 200 characters). back: the answer in at most two
  sentences. extra: optional one-line "why" or example ("" if none).
- priority: 1 = core (must know), 2 = useful detail. At least half are priority 1.
- No duplicates, no yes/no fronts, no card whose answer is on its front.${owned ? `
- Do not repeat a concept another topic of this document owns:
${owned}` : ''}${already ? `
- These cards already exist in this class. Do not write cards that duplicate them:
${already}` : ''}
${instructionsBlock(instructions)}
Reply with ONE JSON object and nothing else:
{"blocks": [{"kind": "read", "title": "...", "markdown": "...", "steps": [], "questions": [], "points": [], "page": 0, "svg": ""}],
 "flashcards": [{"kind": "basic", "front": "...", "back": "...", "extra": "", "priority": 1}]}`;
}

/** The follow-up for a lesson that left source lines out. */
export function gapsPrompt({ className, sourceName, topic, missing, source = '', instructions = '' }) {
  const lines = missing.map((m) => `  - [page ${m.page}] ${m.text}`).join('\n');
  return `You wrote the lesson "${topic.title}" from "${sourceName}"${className ? ` (${className})` : ''}. Checked line by line against the document, it leaves out the source lines below — material a student could be examined on.

MISSING — teach every one of these exactly as the document states it (its numbers, units and terms):
${lines}
${source ? `
SOURCE — the topic's pages, verbatim, for context:
<source>
${source}
</source>
` : ''}
Write ADDITIONAL lesson blocks that teach the missing lines — "read", "example", "steps" or "check" blocks, the same shapes as before. No flashcards.
Do not repeat what the lesson already teaches. No recap block. Fewer, fuller blocks beat many one-line ones.
Teach the subject, not the document: never mention pages, slides or "the document", and no citation markers like [1].
Every block has a short "title". Fields a block's kind does not use are empty ("" or []).
Check questions: {"q", "choices": 3-5 plausible choices, "answer": exactly one of the choices, "explanation"}.
${instructionsBlock(instructions)}
Reply with ONE JSON object and nothing else:
{"blocks": [{"kind": "read", "title": "...", "markdown": "...", "steps": [], "questions": [], "points": [], "page": 0, "svg": ""}]}`;
}

// ── Validation (the model's output is untrusted) ─────────────────────────
const s = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const arr = (v) => (Array.isArray(v) ? v : []);

export function validateTopics(o) {
  const topics = [];
  for (const t of arr(o && o.topics).slice(0, MAX_TOPICS + 5)) {
    const title = s(t && t.title, 160);
    if (!title) continue;
    const style = STYLES.includes(t.style) ? t.style : 'concept';
    topics.push({
      title, style,
      summary: s(t.summary, 600),
      key_points: arr(t.key_points).map((k) => s(k, 400)).filter(Boolean).slice(0, 40),
      pages: s(t.pages, 40),
    });
  }
  if (!topics.length) return { error: 'no topics were listed' };
  return { value: { topics: topics.slice(0, MAX_TOPICS) } };
}

export function validateQuestions(list) {
  const out = [];
  for (const q of arr(list)) {
    const stem = s(q && (q.q || q.question || q.prompt), 500);
    const choices = [...new Set(arr(q && q.choices).map((c) => s(c, 240)).filter(Boolean))].slice(0, 6);
    if (!stem || choices.length < 2) continue;
    // The answer must BE one of the choices. Matched loosely (case, spacing),
    // then stored as the choice's exact text so grading is a plain ===.
    const want = s(q.answer, 240).toLowerCase().replace(/\s+/g, ' ');
    const answer = choices.find((c) => c.toLowerCase().replace(/\s+/g, ' ') === want);
    if (!answer) continue;
    out.push({ q: stem, choices, answer, explanation: s(q.explanation, 1200) });
    if (out.length >= MAX_QUESTIONS) break;
  }
  return out;
}

/** A drawn figure's SVG, or '' when it is not one we will show. It is
 *  displayed through <img src="data:image/svg+xml,…">, where scripts and
 *  outside loads never run; these checks are a second line, plus a size cap. */
export function cleanSvg(v) {
  const svg = String(v == null ? '' : v).trim();
  if (!svg || svg.length > MAX_SVG) return '';
  if (!/^<svg[\s>]/i.test(svg) || !/<\/svg>$/i.test(svg)) return '';
  if (/<script|<foreignObject|<image|<iframe|<embed|<object|@import|javascript:/i.test(svg)) return '';
  if (/\son[a-z]+\s*=/i.test(svg)) return '';
  if (/href\s*=\s*(?!["']?#)/i.test(svg)) return '';
  if (/url\(\s*(?!["']?#)/i.test(svg)) return '';
  return /^<svg[^>]*\sxmlns\s*=/i.test(svg) ? svg : svg.replace(/^<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
}

/**
 * The model's output, checked. `figurePages`: the topic's figure pages —
 * the only pages a figure may show or redraw. Without `allowFigures` every
 * figure block is dropped (a gap follow-up never adds one).
 */
export function validateLesson(o, { figurePages = [], allowFigures = false, cards = true, max = MAX_BLOCKS } = {}) {
  const blocks = [];
  const figSeen = new Set();
  let drawn = 0;
  for (const b of arr(o && o.blocks)) {
    if (!b || !KINDS.includes(b.kind)) continue;
    const base = { kind: b.kind, title: s(b.title, 140) };
    if (b.kind === 'figure') {
      if (!allowFigures) continue;
      const page = Number.isInteger(b.page) && figurePages.includes(b.page) ? b.page : 0;
      const svg = cleanSvg(b.svg);
      if (svg) {
        if (drawn >= MAX_DRAWN) continue;
      } else if (!page) continue;             // a page figure must be a real figure page
      if (page && figSeen.has(page)) continue;
      if (page) figSeen.add(page);
      if (svg) drawn++;
      blocks.push({ ...base, markdown: s(b.markdown, 6000), page, svg });
      continue;
    }
    if (b.kind === 'read' || b.kind === 'example') {
      const markdown = s(b.markdown, 24000);
      if (markdown) blocks.push({ ...base, markdown });
    } else if (b.kind === 'steps') {
      const steps = arr(b.steps).map((x) => ({ title: s(x && x.title, 200), body: s(x && x.body, 6000) }))
        .filter((x) => x.title || x.body).slice(0, 24);
      if (steps.length) blocks.push({ ...base, steps });
    } else if (b.kind === 'check') {
      const questions = validateQuestions(b.questions);
      if (questions.length) blocks.push({ ...base, questions });
    } else if (b.kind === 'recap') {
      const points = arr(b.points).map((p) => s(p, 500)).filter(Boolean).slice(0, 24);
      if (points.length) blocks.push({ ...base, points });
    }
    if (blocks.length >= max) break;
  }
  const cleaned = cleanLesson(blocks, { max });
  if (!cleaned.blocks.length) return { error: 'the lesson had no usable blocks' };
  // "All quiz and no teaching" — SOLO's rule. A lesson must explain something.
  if (!cleaned.blocks.some((b) => b.kind === 'read' || b.kind === 'example' || b.kind === 'steps')) {
    return { error: 'the lesson had checks but no teaching' };
  }
  if (!cards) return { value: { blocks: cleaned.blocks, flashcards: [], stripped: cleaned.stripped } };
  const seen = new Set();
  const flashcards = [];
  for (const c of arr(o && o.flashcards)) {
    const front = s(c && c.front, 400);
    const cloze = (c && c.kind === 'cloze') || /\{\{[\s\S]+?\}\}/.test(front);
    const back = cloze ? s(c && c.back, 800) : s(c && c.back, 800);
    const key = front.toLowerCase();
    if (!front || seen.has(key)) continue;
    if (cloze ? !/\{\{[\s\S]+?\}\}/.test(front) : (!back || key === back.toLowerCase())) continue;
    seen.add(key);
    flashcards.push({
      kind: cloze ? 'cloze' : 'basic', front: stripCitations(front), back: stripCitations(back),
      extra: stripCitations(s(c && c.extra, 600)),
      priority: c && (c.priority === 1 || c.priority === '1') ? 1 : 2,
    });
  }
  if (!flashcards.length) return { error: 'the lesson came with no flashcards' };
  return { value: { blocks: cleaned.blocks, flashcards, stripped: cleaned.stripped } };
}

// ── Lesson hygiene (§6.2) ────────────────────────────────────────────────
/* What the model writes ABOUT the document instead of teaching the subject:
 * Perplexity's [1] citations, and "the supplied page says…" sentences. Run on
 * every lesson, whatever the prompt asked — ORCA's models ignore instructions
 * the most. */
const META_SENTENCE = /\b(the (supplied|attached|provided|given) (page|pages|document|slide|slides|pdf|material)|these (pages|slides)|this (page|slide) (says|shows|states|does not)|course document|this lesson (preserves|does not|keeps)|the document (does not|doesn't|says|states|shows|explains|preserves)|(the|this) source (does not|doesn't|says|states|shows))\b/i;

/** `[1]`, `[2, 3]`, `[1][4]` citation markers, never `arr[1]` or `A[0]`: a
 *  marker follows a space, punctuation or a whole word (4+ letters), and ends
 *  before a space or punctuation. Code spans and fences are left alone. */
export function stripCitations(text) {
  const MARK = '((?:\\[\\d{1,3}(?:\\s*[,–-]\\s*\\d{1,3})*\\])+)';
  return mapProse(text, (p) => p
    // after a space: "… databases [1]." (the space goes too)
    .replace(new RegExp(`[ \\t]+${MARK}(?=[\\s.,;:!?)]|$)`, 'gm'), '')
    // after punctuation: "… process.[2][3]"
    .replace(new RegExp(`(?<=[.,;:!?)])${MARK}(?=[\\s.,;:!?)]|$)`, 'gm'), '')
    // glued to a word, only right before punctuation or a line end — so
    // "array[1] = 5" written without backticks survives
    .replace(new RegExp(`([A-Za-z]{4})${MARK}(?=[.,;:!?)]|$)`, 'gm'), '$1'));
}

/** Apply `fn` to the prose of a Markdown text, skipping code spans and fences. */
function mapProse(text, fn) {
  const src = String(text || '');
  return src.split(/(```[\s\S]*?```|`[^`\n]*`)/g).map((part, i) => (i % 2 ? part : fn(part))).join('');
}

/** Drop the sentences that talk about the document. Returns [text, count]. */
export function stripMeta(text) {
  let n = 0;
  const out = mapProse(text, (p) => p.split('\n').map((line) => {
    if (!META_SENTENCE.test(line)) return line;
    const kept = line.split(/(?<=[.!?])\s+/).filter((sen) => {
      if (META_SENTENCE.test(sen)) { n++; return false; }
      return true;
    });
    return kept.join(' ');
  }).join('\n'));
  return [out.replace(/\n{3,}/g, '\n\n').trim(), n];
}

/**
 * A lesson, cleaned: citation markers and meta sentences stripped, short
 * consecutive `read` blocks merged, the recap last (several recaps become
 * one), and at most `max` blocks. Pure; returns { blocks, stripped }.
 */
export function cleanLesson(blocks, { max = MAX_BLOCKS_FILLED } = {}) {
  let stripped = 0;
  const clean = (t) => { const [v, n] = stripMeta(stripCitations(t)); stripped += n; return v; };
  const out = [];
  const recaps = [];
  for (const b0 of blocks || []) {
    const b = { ...b0 };
    if (b.markdown) b.markdown = clean(b.markdown);
    if (b.steps) b.steps = b.steps.map((x) => ({ ...x, body: clean(x.body) })).filter((x) => x.title || x.body);
    if (b.points) b.points = b.points.map(clean).filter(Boolean);
    if (b.questions) b.questions = b.questions.map((q) => ({ ...q, explanation: stripCitations(q.explanation) }));
    if ((b.kind === 'read' || b.kind === 'example') && !b.markdown) continue;
    if (b.kind === 'steps' && !(b.steps || []).length) continue;
    if (b.kind === 'recap') { if ((b.points || []).length) recaps.push(b); continue; }
    const prev = out[out.length - 1];
    if (b.kind === 'read' && prev && prev.kind === 'read' && b.markdown.length < 400) {
      prev.markdown = `${prev.markdown}\n\n${b.title && b.title !== prev.title ? `### ${b.title}\n\n` : ''}${b.markdown}`;
      continue;
    }
    out.push(b);
  }
  let recap = null;
  if (recaps.length) {
    recap = { ...recaps[0], points: [...new Set(recaps.flatMap((r) => r.points))].slice(0, 24) };
  }
  const room = max - (recap ? 1 : 0);
  const body = out.slice(0, Math.max(1, room));
  return { blocks: recap ? [...body, recap] : body, stripped };
}

// ── Flashcards: budget, quality, priority (§6.3) ─────────────────────────
/** How many cards a topic is worth. Boilerplate topics get none. */
export function cardBudget(topic) {
  if (!topic || topic.boilerplate) return { min: 0, max: 0 };
  const k = (topic.key_points || []).length;
  let max = Math.min(12, Math.max(4, Math.round(2 + 0.8 * k)));
  if (topic.style === 'definitions') max = Math.min(12, max + 2);
  return { min: Math.min(3, max), max };
}

/* A card ABOUT the document, not the subject: "What is the heading on page 3?",
 * "Which organization is named in the copyright line?". The words that also
 * name real subject matter — a page table, the presentation layer, a document
 * database — are allowed back in. */
const META_CARD = /\b(page|pages|slide|slides|heading|headings|title slide|textbook|author|authors|publisher|copyright|presentation|lesson|supplied|document|chapter objectives?)\b/i;
const META_ALLOW = /\b(page (table|fault|frame|size|replacement|number|offset|walk|hit|miss)s?|pages? (of|in) memory|paging|virtual pages?|presentation layer|document (database|store|model|oriented|object)s?|(web|html) (page|document)s?|slide(s)? (rule|window)|sliding window)\b/i;

export function isMetaCard(front) {
  const f = String(front || '');
  if (!META_CARD.test(f)) return false;
  return !META_ALLOW.test(f) || META_CARD.test(f.replace(new RegExp(META_ALLOW.source, 'gi'), ''));
}

const YESNO_FRONT = /^(is|are|does|do|did|can|could|was|were|has|have|had|will|would|should|must)\b/i;
const plain = (c) => `${String(c.front || '').replace(/\{\{(?:\d+::)?([\s\S]+?)(?:::[\s\S]*?)?\}\}/g, '$1')} ${c.back || ''}`;
const frontWords = (c) => tokensOf(String(c.front || '').replace(/\{\{(?:\d+::)?([\s\S]+?)(?:::[\s\S]*?)?\}\}/g, '$1')).words;
const jaccard = (a, b) => {
  if (!a.size || !b.size) return 0;
  let n = 0;
  a.forEach((w) => { if (b.has(w)) n++; });
  return n / (a.size + b.size - n);
};

/** Two cards that test the same thing: the fronts mostly share words, or
 *  the whole cards do. */
export function nearDuplicate(a, b) {
  if (jaccard(frontWords(a), frontWords(b)) >= 0.7) return true;
  return jaccard(tokensOf(plain(a)).words, tokensOf(plain(b)).words) >= 0.75;
}

/** How good a card looks, for ranking within a priority. */
function cardScore(c) {
  let s = 0;
  if (/\b(is|are|means|refers to|defined as|=|equals)\b|`/.test(c.back || '') || c.kind === 'cloze') s += 1;
  if (/^(why|how)\b/i.test(c.front || '')) s += 1;
  s -= (String(c.front || '').length + String(c.back || '').length) / 400;
  return s;
}

/**
 * The model's cards, filtered — runs whatever the prompt said:
 *   1. meta/trivia cards dropped (about pages, slides, the textbook…)
 *   2. yes/no cards, and cards whose answer is on their front, dropped
 *   3. near-duplicates dropped, within the topic and against `existing`
 *      (the class's other cards: {front, back} or {q, a})
 *   4. ranked by priority then score: the best `budget.max` are active, up
 *      to `budget.max` more are suggestions, the rest are dropped.
 * @returns {{ active, suggested, dropped: {meta, yesno, self, dup, over} }}
 */
export function filterCards(list, { budget = { max: 12 }, existing = [] } = {}) {
  const dropped = { meta: 0, yesno: 0, self: 0, dup: 0, over: 0 };
  const prior = existing.map((c) => ({ front: c.front ?? c.q ?? '', back: c.back ?? c.a ?? '' }));
  const kept = [];
  for (const c of list || []) {
    const front = String(c.front || ''), back = String(c.back || '');
    if (isMetaCard(front)) { dropped.meta++; continue; }
    if (c.kind !== 'cloze' && YESNO_FRONT.test(front) && /^(yes|no)\b/i.test(back)) { dropped.yesno++; continue; }
    if (c.kind !== 'cloze' && back.trim().length >= 3) {
      const nb = back.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
      const nf = front.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ');
      if (nb.length >= 3 && nf.includes(nb)) { dropped.self++; continue; }
    }
    const twin = kept.findIndex((k) => nearDuplicate(k, c));
    if (twin >= 0) {
      dropped.dup++;
      // Keep the higher priority; on a tie, the shorter.
      const k = kept[twin];
      if ((c.priority || 2) < (k.priority || 2)
        || ((c.priority || 2) === (k.priority || 2) && plain(c).length < plain(k).length)) kept[twin] = c;
      continue;
    }
    if (prior.some((p) => nearDuplicate(p, c))) { dropped.dup++; continue; }
    kept.push(c);
  }
  const max = Math.max(0, budget.max || 0);
  const ranked = kept.map((c, i) => ({ c, i, p: c.priority === 1 ? 1 : 2, sc: cardScore(c) }))
    .sort((a, b) => a.p - b.p || b.sc - a.sc || a.i - b.i);
  // Within each tier, the cards stay in the order the lesson taught them.
  const pick = (xs) => xs.sort((a, b) => a.i - b.i).map((x) => x.c);
  const active = pick(ranked.slice(0, max));
  const suggested = pick(ranked.slice(max, max * 2));
  dropped.over = Math.max(0, ranked.length - max * 2);
  return { active, suggested, dropped };
}

// ── The content sanity gate (§6.4) ───────────────────────────────────────
/* The case: a repair ask that received nothing returned schema-valid filler —
 * "No malformed JSON was provided to repair, so this is a placeholder…" — and
 * it was saved as a lesson, with economics topics for a computer-architecture
 * chapter. Shape checks cannot catch that; these can. */
const FILLER = /placeholder|malformed json|no (json|content|document|text) (was|were|has been) (provided|supplied|given)|as an ai\b|\bI (cannot|can't|am unable to) (access|see|read|view|open)|lorem ipsum/i;

/** Why a lesson must not be saved, or ''. */
export function sanityProblem(blocks, { pages = 0, sourceChars = Infinity } = {}) {
  const all = lessonText(blocks, []);
  if (FILLER.test(all)) return 'the answer was filler, not a lesson';
  const teaching = (blocks || []).filter((b) => b.kind === 'read' || b.kind === 'example' || b.kind === 'steps')
    .map((b) => (b.markdown || '') + (b.steps || []).map((x) => x.body || '').join(' ')).join(' ');
  // 600 characters, or half the pages' own text when they are sparser than that.
  const floor = Math.min(600, sourceChars * 0.5);
  if (pages >= 2 && teaching.replace(/\s+/g, ' ').length < floor) return 'the lesson is too short to teach its pages';
  return '';
}

/** Every figure page of the topic is in its lesson: a page no figure block
 *  shows or redraws is added before the recap — never silently lost. */
export function placeFigures(blocks, figurePages) {
  const covered = new Set(blocks.filter((b) => b.kind === 'figure' && b.page).map((b) => b.page));
  const add = (figurePages || []).filter((n) => !covered.has(n))
    .map((n) => ({ kind: 'figure', title: `Figure from page ${n}`, markdown: '', page: n, svg: '' }));
  if (!add.length) return blocks;
  const recap = blocks.findIndex((b) => b.kind === 'recap');
  return recap < 0 ? [...blocks, ...add] : [...blocks.slice(0, recap), ...add, ...blocks.slice(recap)];
}

// ── Checking the output against the document ─────────────────────────────
/* A model's topics and lessons are checked against the PDF's own text, not
 * trusted. The case that made this necessary: a provider delivered only the
 * system prompt, and the model — having never seen the document — invented a
 * plausible economics course for a computer-architecture chapter, which was
 * saved as if it were real. Now:
 *   topics  must share their vocabulary with the document, point at real
 *           pages, and together cover every page that teaches something;
 *   lessons must teach every line of their pages — each number verbatim,
 *           most of each line's words — or a follow-up ask fills the gaps.
 * Matching is lexical and deliberately forgiving (stems, number words,
 * ² vs ^2): a paraphrase passes, an omission or an invention does not. */
const STOP = new Set(('about above after again against also among another because been before being below between both ' +
  'but called cannot come comes could does doing done down during each either else even every from further have having ' +
  'here into itself just like made make makes many more most much must need needs only other others ours over same ' +
  'shall should since some such than that their them then there these they this those through thus under until upon ' +
  'used uses using very want well were what when where whether which while whom whose will with within without would ' +
  'your yours cont slide page chapter the and for are not but can its has all any was you our how why who may use ' +
  'get got let see yes etc per via off out own too now new way she her his him').split(/\s+/));
const NUMWORDS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20 };
const SUPS = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁻': '-' };

function stem(w) {
  if (w.length > 4 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
  return w.slice(0, 6);
}

/** { words: Set<stem>, nums: Set<string> } of a text. 10³, 10^{3}, $10^3$
 *  and <sup>3</sup> all read as "10^3"; 1,048,576 as "1048576"; "seven" as 7. */
export function tokensOf(text) {
  const t = String(text || '').toLowerCase()
    .replace(/<sup>\s*/g, '^').replace(/<\/sup>/g, '')
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻]+/g, (s) => '^' + [...s].map((c) => SUPS[c]).join(''))
    .replace(/[{}$\\]/g, '')
    .replace(/\s*\^\s*/g, '^')
    .replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
    .replace(/\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\b/g, (w) => String(NUMWORDS[w]));
  const nums = new Set();
  const rest = t.replace(/\d+(?:\.\d+)?(?:\^-?\d+(?:\.\d+)?)?/g, (n) => { nums.add(n); return ' '; });
  const words = new Set();
  for (const w of rest.match(/[a-z]{3,}/g) || []) if (!STOP.has(w)) words.add(stem(w));
  return { words, nums };
}

/** "4-9, 12" / "slides 4–9" / "p. 7" → sorted page numbers, and whether any
 *  number was outside 1..max (or nothing parsed). */
export function parsePages(str, max) {
  const out = new Set();
  let bad = false;
  for (const m of String(str || '').matchAll(/(\d+)\s*(?:-|–|—|to)\s*(\d+)|(\d+)/g)) {
    let a = Number(m[1] || m[3]), b = Number(m[2] || m[3]);
    if (a > b) [a, b] = [b, a];
    if (a < 1 || b > max) { bad = true; a = Math.max(1, a); b = Math.min(max, b); }
    for (let n = a; n <= b && n - a < 1000; n++) out.add(n);
  }
  if (!out.size) bad = true;
  return { pages: [...out].sort((x, y) => x - y), bad };
}

/** A page's logical items: bullet lines joined with their wrapped
 *  continuation lines. The slide title (its tallest line, when it stands out)
 *  is flagged: it names the material rather than being material. */
export function pageItems(page) {
  const lines = (page.lines || []).filter((l) => !/^\d{1,4}$/.test(l.text));
  if (!lines.length) return [];
  const maxH = Math.max(...lines.map((l) => l.h || 0));
  const hasBody = lines.some((l) => (l.h || 0) < maxH * 0.9);
  const items = [];
  let cur = null;
  for (const l of lines) {
    const title = hasBody && (l.h || 0) >= maxH * 0.95;
    const cont = cur && !l.bullet && !title && !cur.title && Math.abs((l.h || 0) - cur.h) <= 1;
    if (cont) cur.text += ' ' + l.text;
    else { cur = { page: page.n, text: l.text, h: l.h || 0, title }; items.push(cur); }
  }
  return items.map(({ page: p, text, title }) => ({ page: p, text, title }));
}

/**
 * Everything the checks need from the document's text:
 *   pages     [{ n, lines }] as extracted
 *   items     n → the page's items
 *   content   the pages that teach something: not near-empty, and not a
 *             repeat of an earlier page (an agenda slide shown four times)
 *   dupOf     n → the earlier page it repeats
 *   words     every word stem in the document
 */
export function sourceModel(pages) {
  const m = { pages, items: new Map(), content: [], dupOf: new Map(), words: new Set(), max: pages.length,
    boilerplate: new Set(), objectives: [] };
  const seen = new Map();
  for (const p of pages) {
    const items = pageItems(p);
    m.items.set(p.n, items);
    const tk = tokensOf(items.map((i) => i.text).join('\n'));
    tk.words.forEach((w) => m.words.add(w));
    const key = [...tk.words].sort().join(' ') + '|' + [...tk.nums].sort().join(' ');
    if (seen.has(key)) { m.dupOf.set(p.n, seen.get(key)); continue; }
    seen.set(key, p.n);
    const bp = boilerplateKind(items, tk.words.size);
    if (bp) {
      m.boilerplate.add(p.n);
      // An objectives slide is not material, but it IS a checklist: its
      // bullets go to the lessons as what the course says she should be able to do.
      if (bp === 'objectives') m.objectives.push(...items.filter((i) => !i.title).map((i) => i.text).slice(0, 20));
      continue;
    }
    // A picture teaches too: a slide that is only a title and a diagram is material.
    if (tk.words.size >= 4 || p.figure) m.content.push(p.n);
  }
  // A page shown more than once is an agenda — "Chapter 1 Objectives" before
  // each section — not material of its own; its first showing included.
  const repeated = new Set(m.dupOf.values());
  m.content = m.content.filter((n) => !repeated.has(n));
  m.objectives = [...new Set(m.objectives)].slice(0, 30);
  return m;
}

/* A page that names or frames the material rather than teaching it: a
 * copyright notice, acknowledgements, an objectives / agenda / outline slide,
 * references, "Questions?", "Thank you". A matched slide TITLE is enough when
 * the page is short; anywhere on the page counts only for the legal notices.
 * The copyright slide that became a 34-card topic is why this exists. */
const BOILER_TITLE = /^\s*(chapter\s+\d+\s+)?((learning\s+)?(objectives?|goals|outcomes)|agenda|outline|overview of (the )?(chapter|lecture)|contents|table of contents|references|bibliography|further reading|acknowledge?ments?|credits|questions\s*\??|any questions\s*\??|q\s*&\s*a|thank\s*you\.?|the end|copyright( notice)?)\s*[:.!]?\s*$/i;
const BOILER_ANY = /copyright\s*(©|\(c\)|\d{4})|©\s*\d{4}|all rights reserved|acknowledg(e)?ments?\b/i;

export function boilerplateKind(items, uniqueWords) {
  if (!items.length) return '';
  const title = (items.find((i) => i.title) || items[0]).text;
  const text = items.map((i) => i.text).join(' ');
  if (BOILER_TITLE.test(title) && uniqueWords < 80) {
    return /objective|goal|outcome/i.test(title) ? 'objectives' : 'frame';
  }
  if (BOILER_ANY.test(text) && uniqueWords < 45) return 'legal';
  return '';
}

/** The prompt text of some pages ("--- page N ---" markers); a repeated
 *  page is named, not repeated. */
export function sourceText(model, pageNums) {
  const want = pageNums ? new Set(pageNums) : null;
  return model.pages.filter((p) => !want || want.has(p.n)).map((p) => {
    if (model.dupOf.has(p.n)) return `--- page ${p.n} --- (same as page ${model.dupOf.get(p.n)})`;
    const body = ai.pageText(p);
    return `--- page ${p.n} ---${body ? '\n' + body : ''}`;
  }).join('\n\n');
}

/** How much of a topic's own wording is in the document at all. Measured on
 *  Chapter1-Introduction.pdf: its real topics score 0.92-0.96; the invented
 *  economics topics scored 0.00-0.38 (generic words like "introduction",
 *  "overview" and "model" match anything). */
function topicScore(topic, model) {
  const tk = tokensOf([topic.title, ...(topic.key_points || [])].join('\n'));
  if (tk.words.size < 3) return 1;
  let hit = 0;
  tk.words.forEach((w) => { if (model.words.has(w)) hit++; });
  return hit / tk.words.size;
}
const INVENTED_BELOW = 0.5;

/**
 * Check a topic list against the document.
 * @returns {{ invented: object[], badPages: object[], uncovered: number[], feedback: string }}
 */
export function groundTopics(topics, model) {
  const invented = [], badPages = [], covered = new Set();
  for (const t of topics) {
    if (topicScore(t, model) < INVENTED_BELOW) { invented.push(t); continue; }
    const r = parsePages(t.pages, model.max);
    if (r.bad) badPages.push(t);
    r.pages.forEach((n) => covered.add(n));
  }
  const uncovered = model.content.filter((n) => !covered.has(n));
  const fb = [];
  if (invented.length) fb.push(`- These topics are not in the document at all: ${invented.map((t) => `"${t.title}"`).join(', ')}.`);
  if (badPages.length) fb.push(`- These topics have missing or impossible page numbers (the document has ${model.max} pages): ${badPages.map((t) => `"${t.title}" (pages "${t.pages}")`).join(', ')}.`);
  if (uncovered.length) fb.push(`- No topic covers ${pageList(uncovered)}, which teach material.`);
  return { invented, badPages, uncovered, feedback: fb.join('\n') };
}

/** [3,4,5,9] → "pages 3–5, 9" */
function pageList(nums) {
  const runs = [];
  for (const n of nums) {
    const last = runs[runs.length - 1];
    if (last && n === last[1] + 1) last[1] = n; else runs.push([n, n]);
  }
  return (nums.length === 1 ? 'page ' : 'pages ') + runs.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join(', ');
}

/** Topics for pages no topic covered: one per run of adjacent content pages,
 *  holding those pages' items as its checklist — so the whole document is
 *  always taught, even when the model's list skipped some of it.
 *  With `topics` (the model's list), a run of 1-2 pages that shares
 *  vocabulary with the topic right next to it joins THAT topic instead (its
 *  pages and checklist grow): a one-slide topic is a lesson of one slide. */
export function fallbackTopics(uncovered, model, topics = null) {
  const runs = [];
  const order = model.content;
  for (const n of uncovered) {
    const last = runs[runs.length - 1];
    if (last && order.indexOf(n) === order.indexOf(last[last.length - 1]) + 1) last.push(n); else runs.push([n]);
  }
  const own = [];
  for (const run of runs) {
    const host = topics && run.length <= 2 ? neighbour(run, model, topics) : null;
    if (!host) { own.push(run); continue; }
    const items = run.flatMap((n) => model.items.get(n) || []).filter((i) => !i.title);
    host.pages = [host.pages, run.length === 1 ? String(run[0]) : `${run[0]}-${run[run.length - 1]}`].filter(Boolean).join(', ');
    host.key_points = [...(host.key_points || []), ...items.map((i) => i.text)].slice(0, 40);
    host.absorbed = (host.absorbed || 0) + run.length;
  }
  return own.map((run) => {
    const items = run.flatMap((n) => model.items.get(n) || []);
    const head = items.find((i) => i.title) || items[0];
    const name = String(head ? head.text : 'More material').replace(/\s*\(?['‘’]?\s*cont\.?\)?\s*$/i, '').slice(0, 120);
    const a = run[0], b = run[run.length - 1];
    return {
      title: name, style: 'concept',
      summary: `${a === b ? `Page ${a}` : `Pages ${a}–${b}`} of the document, which the topic list had not covered.`,
      key_points: items.filter((i) => !i.title).map((i) => i.text).slice(0, 40),
      pages: a === b ? String(a) : `${a}-${b}`,
      added: true,
    };
  });
}

/** The topic right before or after a run of pages that the run belongs
 *  with: it shares a fifth of the run's words, or the run is too thin to be
 *  a lesson of its own. Null when neither neighbour fits. */
function neighbour(run, model, topics) {
  const a = run[0], b = run[run.length - 1];
  const words = tokensOf(run.flatMap((n) => model.items.get(n) || []).map((i) => i.text).join('\n')).words;
  const spanOf = (t) => parsePages(t.pages, model.max).pages;
  let best = null, bestScore = -1;
  for (const t of topics) {
    const span = spanOf(t);
    if (!span.length) continue;
    const gap = Math.min(...span.map((n) => (n < a ? a - n : n > b ? n - b : 0)));
    if (gap > 2) continue;                        // not adjacent
    const tw = tokensOf([t.title, ...(t.key_points || [])].join('\n')).words;
    let hit = 0;
    words.forEach((w) => { if (tw.has(w)) hit++; });
    const score = words.size ? hit / words.size : 0;
    if (score > bestScore) { bestScore = score; best = t; }
  }
  if (!best) return null;
  return bestScore >= 0.2 || words.size < 20 ? best : null;
}

/** A lesson as v1-shaped blocks, whatever its version — what the checks read. */
export const blocksOf = (lesson) => (!lesson ? [] : v2.isV2(lesson) ? v2.asBlocks(lesson) : (lesson.blocks || []));

/** Everything a lesson says, as one text: blocks, checks, recap, cards. */
export function lessonText(blocks, flashcards) {
  const out = [];
  for (const b of blocks || []) {
    out.push(b.title || '', b.markdown || '');
    for (const s of b.steps || []) out.push(s.title || '', s.body || '');
    for (const q of b.questions || []) out.push(q.q || '', ...(q.choices || []), q.explanation || '');
    out.push(...(b.points || []));
  }
  for (const c of flashcards || []) out.push(c.front || c.q || '', c.back || c.a || '');
  return out.join('\n');
}

/** A source item the lesson text does not teach: a number of it missing, or
 *  under 60% of its words. Titles are skipped — they name, not teach. */
export function itemMissing(item, lessonTokens) {
  if (item.title) return false;
  const tk = tokensOf(item.text);
  if (!tk.words.size && !tk.nums.size) return false;
  // A heading fragment ("Kilo-", "Examples") is not worth a follow-up ask:
  // only lines with 4+ meaningful words, or any number, can be gaps.
  if (!tk.nums.size && tk.words.size < 4) return false;
  for (const n of tk.nums) if (!lessonTokens.nums.has(n)) return true;
  if (!tk.words.size) return false;
  let hit = 0;
  tk.words.forEach((w) => { if (lessonTokens.words.has(w)) hit++; });
  return tk.words.size === 1 ? hit === 0 : hit / tk.words.size < 0.6;
}

/** The share of a page set's vocabulary a lesson uses. A lesson written
 *  without seeing its pages scores near 0. */
export function lessonRecall(model, pageNums, lessonTokens) {
  const words = new Set();
  for (const n of pageNums) for (const i of model.items.get(n) || []) tokensOf(i.text).words.forEach((w) => words.add(w));
  if (words.size < 8) return 1;
  let hit = 0;
  words.forEach((w) => { if (lessonTokens.words.has(w)) hit++; });
  return hit / words.size;
}
const UNGROUNDED_BELOW = 0.15;

// ── Store ────────────────────────────────────────────────────────────────
const _mem = new Map();          // fileId -> doc
const pathOf = (fileId) => 'studyos_topics/' + fileId;

function emit(fileId) {
  try { window.dispatchEvent(new CustomEvent('sos-breakdown', { detail: { fileId } })); } catch (e) {}
}

/* IndexedDB, its own database: sos_file_store's open() rejects on `blocked`,
 * so adding a store there would mean a version bump that breaks every file
 * read while a second tab is open. */
let _idb = null;
function idb() {
  if (_idb) return _idb;
  _idb = new Promise((resolve) => {
    try {
      const r = indexedDB.open('sos_topics', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('docs', { keyPath: 'fileId' });
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => resolve(null);
    } catch (e) { resolve(null); }
  });
  return _idb;
}
async function idbGet(fileId) {
  const db = await idb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const q = db.transaction('docs').objectStore('docs').get(fileId);
      q.onsuccess = () => resolve(q.result || null);
      q.onerror = () => resolve(null);
    } catch (e) { resolve(null); }
  });
}
async function idbPut(doc) {
  const db = await idb();
  if (!db) return;
  try { db.transaction('docs', 'readwrite').objectStore('docs').put(doc); } catch (e) {}
}

/** Newest wins per TOPIC, not per document: two devices can each finish a
 *  different topic of the same breakdown, and both must survive. */
export function mergeDocs(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  const newer = (b.updatedAt || 0) > (a.updatedAt || 0) ? b : a;
  const byId = new Map();
  for (const t of [...(a.topics || []), ...(b.topics || [])]) {
    const prev = byId.get(t.id);
    if (!prev || (t.updatedAt || 0) > (prev.updatedAt || 0)) byId.set(t.id, t);
  }
  // Topic ORDER is the document's order: take it from the newer doc's list.
  const order = (newer.topics || []).map((t) => t.id);
  const rest = [...byId.keys()].filter((id) => !order.includes(id));
  // A doc whose topic list was REPLACED (a re-run) must not resurrect the old
  // run's topics: keep only the newer doc's ids when it re-listed.
  const ids = newer.listedAt && newer.listedAt >= ((newer === a ? b : a).listedAt || 0) ? order : [...order, ...rest];
  return { ...newer, topics: ids.map((id) => byId.get(id)).filter(Boolean) };
}

export async function load(fileId) {
  if (!fileId) return null;
  // Once loaded, memory IS current: _fbLoadDoc starts a snapshot listener,
  // and every remote change arrives through fb-doc-remote below. Reading
  // Firestore again on each repaint would be a read per save during a run.
  if (_mem.has(fileId)) return _mem.get(fileId);
  let doc = await idbGet(fileId);
  if (typeof window._fbLoadDoc === 'function') {
    const remote = await window._fbLoadDoc(pathOf(fileId)).catch(() => null);
    if (remote && remote.fileId) doc = mergeDocs(doc, remote);
  }
  if (doc) { _mem.set(fileId, doc); idbPut(doc); }
  return doc;
}

export const peek = (fileId) => _mem.get(fileId) || null;

function save(doc) {
  doc.updatedAt = Date.now();
  _mem.set(doc.fileId, doc);
  idbPut(doc);
  const size = JSON.stringify(doc).length;
  if (size > DOC_LIMIT) {
    // Kept locally, but it cannot sync. Say so rather than letting Firestore
    // reject every write with nothing on screen.
    console.warn('[breakdown] too large to sync:', doc.fileId, size);
    doc.syncError = 'This breakdown is too large to sync to your other devices.';
  } else {
    delete doc.syncError;
    if (typeof window._fbSaveDoc === 'function') window._fbSaveDoc(pathOf(doc.fileId), doc);
  }
  summarise(doc);
  emit(doc.fileId);
}

/** The tiny FileEntry.study summary, written only when it CHANGES — every
 *  write of it is a whole-document save of the main StudyOS doc. */
function summarise(doc) {
  const B = window._sosBridge;
  if (!B || typeof B.setFileStudy !== 'function') return;
  const total = (doc.topics || []).length;
  const done = (doc.topics || []).filter((t) => t.status === 'ready').length;
  const next = doc.status === 'removed' ? null : { status: doc.status, done, total };
  const key = JSON.stringify(next);
  if (summarise._last && summarise._last[doc.fileId] === key) return;
  (summarise._last || (summarise._last = {}))[doc.fileId] = key;
  B.setFileStudy(doc.classId, doc.moduleId, doc.fileId, next);
}

window.addEventListener('fb-doc-remote', (e) => {
  const d = (e && e.detail) || {};
  if (!d.path || !String(d.path).startsWith('studyos_topics/') || !d.data || !d.data.fileId) return;
  const merged = mergeDocs(_mem.get(d.data.fileId), d.data);
  _mem.set(merged.fileId, merged);
  idbPut(merged);
  emit(merged.fileId);
});

// ── Running ──────────────────────────────────────────────────────────────
const _running = new Map();       // fileId -> Promise
export const isRunning = (fileId) => _running.has(fileId);

const DEVICE_KEY = 'studyos_device_id';
function deviceId() {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) { id = 'd' + Math.random().toString(36).slice(2, 10); localStorage.setItem(DEVICE_KEY, id); }
    return id;
  } catch (e) { return 'd-unknown'; }
}

/* The document as a PDF. A slide deck or Word document is the PDF PowerPoint
 * or Word exports (via the bridge), so everything below — page text, checks,
 * figures — is unchanged. A conversion failure is a setup problem: it stops
 * the run before any ask. */
async function sourceOf(file) {
  const office = pipeline.isOfficeFile(file);
  let b64;
  try { b64 = await pipeline.pdfOf(file); }
  catch (e) { throw new ai.AIError((e && e.message) || String(e), { kind: office ? 'setup' : 'bad_input' }); }
  if (!b64) throw new ai.AIError('Could not read this file on this device.', { kind: 'bad_input' });
  const name = office ? (file.name || 'document').replace(/\.\w+$/, '') + '.pdf' : (file.name || 'source.pdf');
  return { b64, name, size: Math.floor(b64.length * 3 / 4) };
}

// Providers whose API takes no PDF: the document reaches them as page text.
const TEXT_ONLY = new Set(['orca']);
// ORCA's browser models (ChatGPT, Claude.ai, Gemini) also take the PDF itself
// as an OpenAI file part -- it rides along with the page text, so a site
// that reads the file sees its layout and figures too. Past this size the
// upload is too slow to be worth it (claude.ai's own cap is 30 MB).
const MAX_ATTACHED_PDF = 20 * 1024 * 1024;
// Page text put in a prompt when the PDF rides along too. Past this the PDF
// alone carries the document (the checks still run, locally).
const MAX_PROMPT_SOURCE = 150000;

/* The document's text. pdf.js runs in the page; the Node tests swap it. */
let _readPages = (b64) => ai.pdfPages(b64);
export function setPageReader(fn) { _readPages = fn || ((b64) => ai.pdfPages(b64)); }

/* A scan read by ORCA (page pictures -> text). The tests swap it. */
let _ocrPages = (b64) => ai.ocrPages(b64);
export function setPageOcr(fn) { _ocrPages = fn || ((b64) => ai.ocrPages(b64)); }

/* Pictures of pages, for a text-only provider: its models cannot read the
 * PDF, so a slide's diagram would otherwise never reach them. The tests swap
 * the renderer (it needs a canvas). */
let _renderPages = (b64, nums) => ai.pdfPageImages(b64, nums);
export function setPageRenderer(fn) { _renderPages = fn || ((b64, nums) => ai.pdfPageImages(b64, nums)); }
// Per lesson ask. Enough for a topic's diagrams; the chat sites cap a message
// at 10-20 files, and every image slows the upload.
const MAX_FIGURES = 6;

/** The figure pages of a topic's span: the pictures its lesson shows. */
function figuresIn(span, model) {
  if (!model) return [];
  const byN = new Map(model.pages.map((p) => [p.n, p]));
  return span.filter((n) => byN.get(n) && byN.get(n).figure && !model.dupOf.has(n)).slice(0, MAX_FIGURES);
}

/** The figure pages of a topic's span that a text-only provider should see. */
function figurePages(span, ctx) {
  return ctx.textOnly ? figuresIn(span, ctx.model) : [];
}

/**
 * What every ask of one run shares: the document as text (the source model
 * the checks run against, and the prompt text), and how the PDF travels.
 * No text: a text-only provider cannot run at all; one that reads the PDF
 * itself runs unchecked, and the breakdown says so.
 */
async function contextOf(pdf, active) {
  const textOnly = TEXT_ONLY.has(active.id);
  let pages = null, why = '';
  try { pages = await _readPages(pdf.b64); }
  catch (e) { why = 'its text could not be read'; }
  if (pages && !pages.some((p) => (p.lines || []).length)) { pages = null; why = 'it has no selectable text (a scan?)'; }
  if (!pages && textOnly) {
    // A scan: ORCA reads a picture of every page (its Worker transcribes them).
    try { pages = await _ocrPages(pdf.b64); }
    catch (e) {
      if (e && e.kind) throw e;
      throw new ai.AIError(`This PDF cannot be read as text — ${why} — and ORCA could not read its pages as pictures: ${(e && e.message) || e}`, { kind: 'bad_input' });
    }
    if (!pages.some((p) => (p.lines || []).length)) {
      throw new ai.AIError(`ORCA could not read any text from this PDF (${why}).`, { kind: 'bad_input' });
    }
    why = '';
  }
  const model = pages ? sourceModel(pages) : null;
  const full = model ? sourceText(model) : '';
  return {
    model, why, textOnly,
    // The PDF goes to every provider that reads files; for ORCA as an upload.
    sendsFile: textOnly && pdf.size <= MAX_ATTACHED_PDF,
    attached: !textOnly,
    who: active.id === 'bridge' ? 'Claude Pro' : [active.label, active.model].filter(Boolean).join(' / '),
    // The whole document, as prompt text, for the topic list.
    source: model && (textOnly || full.length <= MAX_PROMPT_SOURCE) ? full : '',
  };
}

/**
 * Ask with the document's attachments (ORCA: the PDF and figure images) when
 * there are any; if that ask fails for any reason but a rejected key -- most
 * often no model that takes files was free (ORCA: 404 no_eligible_backend) --
 * ask once more with the text alone. The lesson is still worth writing.
 * `make(withAttachments)` builds the ask. Resolves `{ data, attached }`.
 */
/* While ORCA's models are busy, the step waits (ai.js) — and says so on the
 * topic row instead of sitting at "writing…". In memory only: a wait is not
 * worth a cloud write, and a stale one must never sync. */
const _waits = new Map();          // `${fileId}:${topicId}` ('' = the topic list) -> {until, why}
const waitOn = (doc, topic) => (w) => {
  const k = `${doc.fileId}:${topic ? topic.id : ''}`;
  if (w) _waits.set(k, { until: w.until, why: String(w.why || '').slice(0, 200) });
  else _waits.delete(k);
  emit(doc.fileId);
};
/** The wait a step of this document is in, or null. */
export const waitingOf = (fileId, topicId = '') => _waits.get(`${fileId}:${topicId}`) || null;

/* A topic that failed for a reason that passes — busy, cut off, a reply
 * that did not parse or validate — is worth one more try at the end of the
 * run; a key or setup problem is not. */
const PASSING = new Set(['rate', 'network', 'bad_json', 'too_long', 'no_backend', 'invalid', 'bridge', 'timeout']);
const passes = (e) => !!(e && (e.retryable || PASSING.has(e.kind)) && e.kind !== 'setup' && e.kind !== 'auth');

async function withFallback(make, hasAttachments, what) {
  if (!hasAttachments) return { ...(await make(false)), attached: false };
  try {
    return { ...(await make(true)), attached: true };
  } catch (e) {
    if (e && e.kind === 'auth') throw e;
    console.warn(`[breakdown] ${what} with the PDF attached failed, asking with the text alone:`, e && e.message);
    return { ...(await make(false)), attached: false };
  }
}

/**
 * Break a document down: list its topics, then write every lesson, then fill
 * whatever the lessons left out.
 * Safe to call again — finished topics are kept, pending/failed ones run.
 * @param {{fresh?:boolean}} opts  fresh: re-list the topics from scratch
 */
export function run(classId, moduleId, file, opts = {}) {
  if (!file || !file.id) return Promise.reject(new Error('file required'));
  if (_running.has(file.id)) return _running.get(file.id);
  if (!pipeline.isBreakable(file)) return Promise.reject(new ai.AIError('Topic breakdown reads PDFs, Word documents and PowerPoint slides — convert this file to PDF first.', { kind: 'bad_input' }));
  const p = (async () => {
    try { return await runInner(classId, moduleId, file, opts); }
    finally { _running.delete(file.id); emit(file.id); }
  })();
  _running.set(file.id, p);
  emit(file.id);
  return p;
}

/** Her prompt for this document, kept on the doc so "Write the rest", Retry
 *  and resume() keep writing under the one she chose. */
const instructionsOf = (doc) => (doc.instructions && doc.instructions.text) || '';
// In the bridge cache key, so an answer written under one prompt is never
// handed back for another.
const instrKey = (doc) => (instructionsOf(doc) ? ':i' + ai.hash(instructionsOf(doc)).slice(1, 7) : '');

/** opts.instructions: {text, promptId, moduleId, name} sets her prompt for
 *  this document, null clears it, undefined (resume, "Write the rest") keeps
 *  the one already saved. */
async function runInner(classId, moduleId, file, { fresh = false, instructions } = {}) {
  const active = ai.active();
  if (active.problem) throw new ai.AIError(active.problem, { kind: 'setup' });

  let doc = await load(file.id);
  if (!doc || fresh || doc.status === 'removed') {
    doc = {
      fileId: file.id, classId, moduleId, sourceName: file.name || '',
      status: 'running', error: '', topics: [], createdAt: Date.now(), listedAt: 0, rev: (doc && doc.rev || 0) + 1,
    };
  }
  doc.rev = doc.rev || 1;
  if (instructions !== undefined) {
    const text = instructions && String(instructions.text || '').trim();
    if (text) {
      doc.instructions = { text, promptId: instructions.promptId || '', moduleId: instructions.moduleId || '',
        name: String(instructions.name || '').slice(0, 120) };
    } else doc.instructions = null;   // null, not delete: a merged remote write must clear it too
  }
  delete doc.upgrade;
  Object.assign(doc, { classId, moduleId, status: 'running', error: '',
    provider: active.id, model: active.model, runningOn: deviceId() });
  save(doc);

  const cls = store.getClass(classId);
  const className = cls ? [cls.code, cls.name].filter(Boolean).join(' — ') : '';
  let pdf, ctx;
  try { pdf = await sourceOf(file); ctx = await contextOf(pdf, active); }
  catch (e) { return fail(doc, e); }

  // 1. Topics — once. A re-run keeps the list it already has.
  if (!doc.topics.length) {
    try {
      const { topics, checks } = await listTopics(doc, pdf, className, ctx);
      const used = new Set();
      doc.topics = topics.map((t, i) => {
        let id = 't' + ai.hash(t.title).slice(1, 7);
        while (used.has(id)) id += i;
        used.add(id);
        return { id, ...t, status: 'pending', updatedAt: Date.now(), rev: 0 };
      });
      doc.checks = checks;
      doc.listedAt = Date.now();
      delete doc.topicsJobId;
      delete doc.topicsJobId2;
      save(doc);
    } catch (e) { return fail(doc, e); }
  }

  // 2. Lessons. The bridge, and ORCA (whose models run in one browser window
  // each), take one ask at a time anyway; an API gets two.
  const width = active.id === 'bridge' || active.id === 'orca' ? 1 : 2;
  let fatal = null;
  const pool = async (items, fn) => {
    const todo = [...items];
    const worker = async () => {
      while (todo.length && !fatal) {
        const item = todo.shift();
        try { await fn(item); }
        catch (e) {
          // A key/model/setup problem fails every topic identically: stop,
          // rather than spending a request per topic to learn the same thing.
          if (e && (e.kind === 'setup' || e.kind === 'auth')) fatal = e;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(width, todo.length || 1) }, worker));
  };
  await pool(doc.topics.filter((t) => t.status !== 'ready'), (topic) => writeTopic(doc, topic, pdf, className, ctx));

  // 2b. One more try for topics that failed for a reason that passes (a busy
  // model, a cut-off or unusable reply), as a new version: a bridge cache
  // would otherwise hand the same failed answer back.
  const again = fatal ? [] : doc.topics.filter((t) => t.status === 'failed' && t.retryable);
  if (again.length) {
    again.forEach((t) => { t.rev = (t.rev || 0) + 1; });
    await pool(again, (topic) => writeTopic(doc, topic, pdf, className, ctx));
  }

  // 3. What the lessons left out of the document — one follow-up per topic.
  if (!fatal) await fillGaps(doc, className, ctx, pool);

  const failed = doc.topics.filter((t) => t.status === 'failed').length;
  doc.status = fatal ? 'failed' : failed ? 'partial' : 'ready';
  doc.error = fatal ? fatal.message : failed ? `${failed} topic${failed === 1 ? '' : 's'} failed — retry them from the list.` : '';
  summariseChecks(doc, ctx);
  delete doc.runningOn;
  save(doc);
  // 4. The cheat sheets of the lessons just written.
  if (!fatal) await writeSheets(doc);
  return doc;
}

/**
 * The topic list, checked against the document. A list that does not match
 * it is asked for ONCE more, with the document and what was wrong — a JSON
 * repair cannot fix content. Invented topics are dropped; if most of the list
 * was invented the run fails and saves nothing. Pages no topic covers get a
 * topic of their own.
 */
async function listTopics(doc, pdf, className, ctx) {
  const ask = (feedback, attempt) => withFallback((withFile) => ai.generateJSON({
    system: SYSTEM,
    prompt: topicsPrompt({ className, sourceName: doc.sourceName, source: ctx.source,
      attached: ctx.attached || withFile, feedback, instructions: instructionsOf(doc) }),
    pdf, docText: ctx.textOnly ? '' : undefined, attachFile: withFile,
    schema: TOPICS_SCHEMA, validate: validateTopics, maxTokens: 32000,
    key: `bd${PROMPT_V}:${doc.fileId}:r${doc.rev}:topics${attempt ? ':g' + attempt : ''}${withFile ? ':file' : ''}${instrKey(doc)}`, fileId: doc.fileId,
    resumeJobId: attempt ? doc.topicsJobId2 : doc.topicsJobId,
    onJob: (id, main) => { if (main) { doc[attempt ? 'topicsJobId2' : 'topicsJobId'] = id; save(doc); } },
    onWait: waitOn(doc, null),
  }), ctx.sendsFile, 'the topic list');
  const listed = await ask('', 0);
  let { data } = listed;
  if (listed.servedBy) doc.listedBy = listed.servedBy;
  const pdfSent = { topics: listed.attached };
  if (!ctx.model) return { topics: data.topics, checks: { skipped: ctx.why || 'no text', pdfSent } };

  const badness = (g) => g.invented.length * 100 + g.badPages.length * 10 + g.uncovered.length;
  let g = groundTopics(data.topics, ctx.model);
  let asked = 1;
  if (g.feedback) {
    asked = 2;
    try {
      const again = (await ask(g.feedback, 1)).data;
      const g2 = groundTopics(again.topics, ctx.model);
      if (badness(g2) < badness(g)) { data = again; g = g2; }
    } catch (e) {
      if (e && (e.kind === 'setup' || e.kind === 'auth')) throw e;
    }
  }
  // Any invented topic is dropped; a list that is more than 30% invention is
  // not trusted at all — the model most likely never saw the document.
  const real = data.topics.filter((t) => !g.invented.includes(t));
  if (!real.length || g.invented.length > data.topics.length * 0.3) {
    throw new ai.AIError(`The topics ${ctx.who} listed don't match this document — the model probably never ` +
      'received its text. Nothing was saved and no cards were added.', { kind: 'ungrounded' });
  }
  const added = fallbackTopics(g.uncovered, ctx.model, real);
  // Document order: each added topic goes before the first topic that starts after it.
  const first = (t) => { const p = parsePages(t.pages, ctx.model.max).pages; return p.length ? p[0] : Infinity; };
  const topics = [...real];
  for (const t of added) {
    const at = topics.findIndex((x) => first(x) > first(t));
    topics.splice(at < 0 ? topics.length : at, 0, t);
  }
  return { topics, checks: {
    pages: ctx.model.max, content: ctx.model.content.length, asked,
    dropped: g.invented.map((t) => t.title), added: added.length, pdfSent,
    boilerplate: ctx.model.boilerplate.size,
  } };
}

function fail(doc, e) {
  doc.status = 'failed';
  doc.error = (e && e.message) || String(e);
  delete doc.runningOn;
  save(doc);
  throw e;
}

const pagesOf = (topic, ctx) => (ctx.model ? parsePages(topic.pages, ctx.model.max).pages : []);

/** Text hygiene for v2 text: citation markers and sentences about the document. */
const cleanV2 = (t) => stripMeta(stripCitations(t));

/** A v2 lesson's every figure page: one the steps do not show is added before the recap. */
function placeFigureSteps(lesson, figurePages) {
  const have = new Set(lesson.steps.filter((s) => s.type === 'figure').map((s) => s.page));
  const add = (figurePages || []).filter((n) => !have.has(n)).map((n) => ({ type: 'figure', heading: 'From the document', page: n }));
  return add.length ? v2.insertSteps(lesson, add) : lesson;
}

/* New lessons are written as v2. The v1 writer stays for the tests that
 * pin its behaviour (and as a way back): setLessonFormat('v1'). */
let _format = 'v2';
export function setLessonFormat(f) { _format = f === 'v1' ? 'v1' : 'v2'; }

/** opts: { v2 (default: the lesson format), note — her note for a rewrite }. */
async function writeTopic(doc, topic, pdf, className, ctx, opts = {}) {
  const useV2 = opts.v2 == null ? _format === 'v2' : !!opts.v2;
  const upgrading = !!topic.lesson && !v2.isV2(topic.lesson) && useV2;
  const before = topic.lesson || null;
  topic.status = 'writing';
  topic.error = '';
  delete topic.retryable;
  topic.startedAt = topic.updatedAt = Date.now();
  save(doc);
  try {
    const span = pagesOf(topic, ctx);
    const src = span.length ? sourceText(ctx.model, span) : '';
    const figs = figurePages(span, ctx);
    const figPages = figuresIn(span, ctx.model);
    let images = [];
    if (figs.length) {
      try { images = await _renderPages(pdf.b64, figs); }
      catch (e) { console.warn('[breakdown] could not render figures:', e && e.message); images = []; }
    }
    const budget = cardBudget(topic);
    const noteId = noteIdFor(doc.fileId, topic.id);
    // What the rest of the class already has cards for — the model is told,
    // and filterCards drops near-copies whatever the model does.
    const existing = deck.forClass(doc.classId).filter((c) => c.sourceNoteId !== noteId);
    const written = doc.topics.filter((t) => t.status === 'ready' && t.id !== topic.id);
    const note = String(opts.note || '').trim().slice(0, 300);
    const v2Key = `bdl2v${PROMPT_V2}:${doc.fileId}:r${doc.rev}:${topic.id}:v${topic.rev || 0}${note ? ':n' + ai.hash(note).slice(1, 7) : ''}${instrKey(doc)}`;
    const ask = useV2 ? (withAtt) => {
      const imgs = withAtt ? images : [];
      const withFile = withAtt && ctx.sendsFile;
      return ai.generateJSON({
        system: SYSTEM,
        prompt: v2.lessonV2Prompt({ className, sourceName: doc.sourceName, topic,
          index: doc.topics.indexOf(topic), all: doc.topics, source: src, attached: ctx.attached || withFile,
          figures: imgs.map((i) => i.n), figurePages: figPages, instructionsBlock: instructionsBlock(instructionsOf(doc)),
          budget, written, carded: existing.filter(deck.isActive).map((c) => c.q).slice(-60),
          objectives: (ctx.model && ctx.model.objectives) || [], note }),
        pdf, docText: ctx.textOnly ? (src ? '' : ctx.source) : undefined,
        attachFile: withFile, images: imgs.map((i) => i.url),
        schema: v2.LESSON_V2_SCHEMA, validate: (o) => v2.validateLessonV2(o, { figurePages: figPages, clean: cleanV2 }), maxTokens: 64000,
        key: v2Key + (withAtt ? ':att' : ''), fileId: doc.fileId,
        resumeJobId: topic.jobId,
        onJob: (id, main) => { if (main) { topic.jobId = id; save(doc); } },
        onWait: waitOn(doc, topic),
      });
    } : (withAtt) => {
      const imgs = withAtt ? images : [];
      const withFile = withAtt && ctx.sendsFile;
      return ai.generateJSON({
        system: SYSTEM,
        prompt: lessonPrompt({ className, sourceName: doc.sourceName, topic,
          index: doc.topics.indexOf(topic), all: doc.topics, source: src, attached: ctx.attached || withFile,
          figures: imgs.map((i) => i.n), figurePages: figPages, instructions: instructionsOf(doc),
          budget, written, carded: existing.filter(deck.isActive).map((c) => c.q).slice(-60),
          objectives: (ctx.model && ctx.model.objectives) || [] }),
        // Text-only: the topic's pages are in the prompt; without them, send the whole text.
        pdf, docText: ctx.textOnly ? (src ? '' : ctx.source) : undefined,
        attachFile: withFile, images: imgs.map((i) => i.url),
        schema: LESSON_SCHEMA, validate: (o) => validateLesson(o, { figurePages: figPages, allowFigures: true }), maxTokens: 64000,
        key: `bd${PROMPT_V}:${doc.fileId}:r${doc.rev}:${topic.id}:v${topic.rev || 0}${withAtt ? ':att' : ''}${instrKey(doc)}`, fileId: doc.fileId,
        resumeJobId: topic.jobId,
        onJob: (id, main) => { if (main) { topic.jobId = id; save(doc); } },
        onWait: waitOn(doc, topic),
      });
    };
    const got = await withFallback(ask, images.length > 0 || ctx.sendsFile, 'the lesson');
    const { attached, servedBy } = got;
    let data = got.data;
    if (useV2) {
      // The lint (§6): word counts, hook/recap, text-only runs, checks. At
      // most MAX_FIX_ASKS targeted fixes, without the source; the best
      // version is kept, and one that still breaks a rule is marked.
      let lesson = data.lesson, cards = data.flashcards;
      let problems = v2.lintLessonV2(lesson);
      for (let n = 1; n <= MAX_FIX_ASKS && v2.needsFix(problems); n++) {
        try {
          const fixed = (await ai.generateJSON({
            system: SYSTEM, prompt: v2.fixV2Prompt({ ...lesson, flashcards: cards }, problems.filter((p) => p.reask)),
            pdf: null, docText: '', schema: v2.LESSON_V2_SCHEMA,
            validate: (o) => v2.validateLessonV2(o, { figurePages: figPages, clean: cleanV2 }), maxTokens: 64000,
            key: `${v2Key}:fix${n}`, fileId: doc.fileId, resumeJobId: topic.fixJobId,
            onJob: (id, main) => { if (main) { topic.fixJobId = id; save(doc); } }, onWait: waitOn(doc, topic),
          })).data;
          delete topic.fixJobId;
          const p2 = v2.lintLessonV2(fixed.lesson);
          if (v2.badness(p2) < v2.badness(problems)) { lesson = fixed.lesson; cards = fixed.flashcards.length ? fixed.flashcards : cards; problems = p2; }
        } catch (e) {
          delete topic.fixJobId;
          if (e && (e.kind === 'setup' || e.kind === 'auth')) throw e;
          console.warn('[breakdown] lesson fix ask failed:', e && e.message);
          break;
        }
      }
      topic.needsReview = v2.needsFix(problems);
      topic.lint = problems.slice(0, 12).map((p) => p.note);
      data = { lesson, flashcards: cards, blocks: v2.asBlocks(lesson), stripped: data.stripped };
    }
    topic.servedBy = servedBy || '';
    topic.pdfSent = attached && ctx.sendsFile;
    topic.figures = attached ? images.map((i) => i.n) : [];
    topic.figuresSkipped = figs.filter((n) => !topic.figures.includes(n));
    const contentPages = span.filter((n) => ctx.model && ctx.model.content.includes(n));
    const sourceChars = ctx.model
      ? contentPages.flatMap((n) => ctx.model.items.get(n) || []).reduce((k, i) => k + i.text.length, 0) : Infinity;
    const insane = sanityProblem(data.blocks, { pages: contentPages.length, sourceChars });
    if (insane) {
      throw new ai.AIError(`The lesson was not saved: ${insane}.`, { kind: 'ungrounded', retryable: true });
    }
    if (span.length) {
      const recall = lessonRecall(ctx.model, span, tokensOf(lessonText(data.blocks, data.flashcards)));
      topic.recall = Math.round(recall * 100) / 100;
      if (recall < UNGROUNDED_BELOW) {
        throw new ai.AIError(`The lesson does not match ${pageList(span)} of the document (it uses ${Math.round(recall * 100)}% ` +
          'of their words), so it was not saved.', { kind: 'ungrounded', retryable: true });
      }
    }
    // The best cards join reviews; the next best wait as suggestions; the
    // rest — meta, duplicates, over budget — are not kept (§6.3).
    const mine = deck.forClass(doc.classId).filter((c) => c.sourceNoteId === noteId);
    const raw = useV2 ? v2.cardItems(data.flashcards, upgrading ? mine.map((c) => c.q) : []) : data.flashcards;
    const picked = filterCards(raw, { budget, existing });
    const items = [
      ...picked.active.map((c) => ({ ...c, status: 'active' })),
      ...picked.suggested.map((c) => ({ ...c, status: 'suggested' })),
    ];
    // Upgrading a v1 lesson keeps its cards (§9): the new ones are appended,
    // minus those whose front the topic already has. Otherwise a rewrite
    // reconciles, as it always has (unreviewed orphans go, reviewed stay).
    const r = upgrading && mine.length
      ? { added: deck.addCards(doc.classId, items, { noteId, title: topic.title, moduleId: doc.moduleId, kind: 'breakdown' }) }
      : deck.addExternal(doc.classId, doc.moduleId, items, { noteId, title: topic.title });
    if (before) keepVersion(doc.fileId, topic.id, before);
    topic.lesson = useV2 ? placeFigureSteps(data.lesson, figPages) : { blocks: placeFigures(data.blocks, figPages) };
    if (!useV2) { delete topic.needsReview; delete topic.lint; }
    // Positions and check results point into the old steps: start fresh
    // (finished stays finished).
    else if (topic.progress) topic.progress = { done: !!topic.progress.done };
    const held = deck.forClass(doc.classId).filter((c) => c.sourceNoteId === noteId);
    topic.cardCount = held.filter(deck.isActive).length;
    topic.suggested = held.filter((c) => deck.statusOf(c) === 'suggested').length;
    topic.cardsDropped = picked.dropped;
    topic.stripped = data.stripped || 0;
    topic.cardsAdded = r.added.length;
    topic.gapChecked = false;
    topic.gaps = [];
    topic.status = 'ready';
    delete topic.jobId;
  } catch (e) {
    topic.status = 'failed';
    topic.error = (e && e.message) || String(e);
    topic.retryable = passes(e);
    delete topic.jobId;
    throw e;
  } finally {
    _waits.delete(`${doc.fileId}:${topic.id}`);
    topic.updatedAt = Date.now();
    save(doc);
  }
}

/** A topic's cards as {front, back}, from the deck (the lesson's own list is
 *  not stored), so a follow-up can add to them without dropping any. */
function cardsOf(doc, topic) {
  const id = noteIdFor(doc.fileId, topic.id);
  return deck.forClass(doc.classId).filter((c) => c.sourceNoteId === id).map((c) => ({ front: c.q, back: c.a }));
}

/**
 * Every line of the document, checked against every written lesson. A line
 * no lesson teaches is owed by the topic whose pages hold it; each topic with
 * such lines gets ONE follow-up ask for extra blocks and cards. Lines still
 * untaught after it are kept on the topic (`gaps`) and shown with the lesson,
 * verbatim from the document — never silently lost.
 */
async function fillGaps(doc, className, ctx, pool, onlyId = null) {
  const m = ctx.model;
  if (!m) return;
  const ready = () => doc.topics.filter((t) => t.status === 'ready' && t.lesson);
  const taught = () => tokensOf(ready().map((t) => lessonText(blocksOf(t.lesson), cardsOf(doc, t))).join('\n'));
  const spans = new Map(doc.topics.map((t) => [t.id, pagesOf(t, ctx)]));
  const wordsOf = new Map(doc.topics.map((t) => [t.id, tokensOf([t.title, ...(t.key_points || [])].join('\n')).words]));
  const owner = (item) => {
    const claim = doc.topics.filter((t) => spans.get(t.id).includes(item.page));
    if (claim.length === 1) return claim[0];
    if (!claim.length) {
      // Nearest topic by page — only when the checks' page parse lost it.
      let best = null, dist = Infinity;
      for (const t of doc.topics) for (const n of spans.get(t.id)) {
        if (Math.abs(n - item.page) < dist) { dist = Math.abs(n - item.page); best = t; }
      }
      return best;
    }
    const w = tokensOf(item.text).words;
    let best = claim[0], score = -1;
    for (const t of claim) {
      let s = 0;
      w.forEach((x) => { if (wordsOf.get(t.id).has(x)) s++; });
      if (s > score) { score = s; best = t; }
    }
    return best;
  };

  let known = taught();
  const owed = new Map();
  for (const n of m.content) {
    for (const item of m.items.get(n) || []) {
      if (!itemMissing(item, known)) continue;
      const t = owner(item);
      if (!t) continue;
      if (!owed.has(t.id)) owed.set(t.id, []);
      owed.get(t.id).push(item);
    }
  }

  const todo = ready().filter((t) => !t.gapChecked && (!onlyId || t.id === onlyId));
  await pool(todo, async (topic) => {
    const items = owed.get(topic.id) || [];
    if (items.length) {
      try { await askGaps(doc, topic, items, className, ctx); }
      catch (e) {
        if (e && (e.kind === 'setup' || e.kind === 'auth')) throw e;
        console.warn('[breakdown] gap fill failed:', topic.title, e && e.message);
      }
    }
    known = taught();
    topic.gaps = items.filter((i) => itemMissing(i, known)).map((i) => ({ page: i.page, text: i.text }));
    topic.gapChecked = true;
    topic.updatedAt = Date.now();
    save(doc);
  });
}

async function askGaps(doc, topic, items, className, ctx) {
  const span = pagesOf(topic, ctx);
  if (v2.isV2(topic.lesson)) {
    // v2: extra steps (same shape, same lint limits), before the recap.
    const running = topic.lesson.runningExample || null;
    const { data } = await ai.generateJSON({
      system: SYSTEM,
      prompt: v2.gapsV2Prompt({ className, sourceName: doc.sourceName, topic, missing: items.slice(0, 80),
        source: span.length ? sourceText(ctx.model, span) : '', instructionsBlock: instructionsBlock(instructionsOf(doc)) }),
      pdf: null, docText: '',
      schema: v2.GAPS_V2_SCHEMA,
      validate: (o) => {
        const r = v2.validateSteps(o && o.steps, { running, clean: cleanV2 });
        return r.steps.length ? { value: { steps: r.steps, stripped: r.stripped } } : { error: 'the follow-up had no usable steps' };
      },
      maxTokens: 64000,
      key: `bdl2v${PROMPT_V2}:${doc.fileId}:r${doc.rev}:${topic.id}:v${topic.rev || 0}:gaps${instrKey(doc)}`, fileId: doc.fileId,
      resumeJobId: topic.gapJobId,
      onJob: (id, main) => { if (main) { topic.gapJobId = id; save(doc); } },
      onWait: waitOn(doc, topic),
    });
    delete topic.gapJobId;
    topic.lesson = v2.insertSteps(topic.lesson, data.steps);
    topic.stripped = (topic.stripped || 0) + (data.stripped || 0);
    return;
  }
  const { data } = await ai.generateJSON({
    system: SYSTEM,
    prompt: gapsPrompt({ className, sourceName: doc.sourceName, topic, missing: items.slice(0, 80),
      source: span.length ? sourceText(ctx.model, span) : '', instructions: instructionsOf(doc) }),
    // The missing lines are in the prompt, verbatim: no need to send the PDF again.
    pdf: null, docText: '',
    schema: GAPS_SCHEMA, validate: (o) => validateLesson(o, { cards: false }), maxTokens: 64000,
    key: `bd${PROMPT_V}:${doc.fileId}:r${doc.rev}:${topic.id}:v${topic.rev || 0}:gaps${instrKey(doc)}`, fileId: doc.fileId,
    resumeJobId: topic.gapJobId,
    onJob: (id, main) => { if (main) { topic.gapJobId = id; save(doc); } },
    onWait: waitOn(doc, topic),
  });
  delete topic.gapJobId;
  // Lesson blocks only: the gap pass completes the LESSON, never the deck.
  // A missing line worth a card is one click away in the reader.
  const blocks = topic.lesson.blocks;
  const add = data.blocks.filter((b) => b.kind !== 'recap');
  const recap = blocks.findIndex((b) => b.kind === 'recap');
  const joined = recap < 0 ? [...blocks, ...add] : [...blocks.slice(0, recap), ...add, ...blocks.slice(recap)];
  const cleaned = cleanLesson(joined, { max: MAX_BLOCKS_FILLED });
  topic.lesson = { blocks: cleaned.blocks };
  topic.stripped = (topic.stripped || 0) + cleaned.stripped;
}

/** doc.checks: what was checked, for the status line. */
function summariseChecks(doc, ctx) {
  const c = doc.checks || {};
  if (!ctx.model) { doc.checks = { ...c, skipped: c.skipped || ctx.why || 'no text' }; return; }
  const gaps = doc.topics.reduce((n, t) => n + ((t.gaps && t.gaps.length) || 0), 0);
  const figuresSkipped = doc.topics.reduce((n, t) => n + ((t.figuresSkipped && t.figuresSkipped.length) || 0), 0);
  const pdfMissed = ctx.sendsFile ? doc.topics.filter((t) => t.status === 'ready' && !t.pdfSent).length : 0;
  const figBlocks = doc.topics.filter((t) => t.status === 'ready' && t.lesson)
    .flatMap((t) => blocksOf(t.lesson).filter((b) => b.kind === 'figure'));
  const figures = figBlocks.filter((b) => !b.svg).length, drawn = figBlocks.length - figures;
  doc.checks = { ...c, pages: ctx.model.max, content: ctx.model.content.length, gaps, figuresSkipped, pdfMissed, figures, drawn };
  delete doc.checks.skipped;
}

/** Rewrite one topic (a new version: never answered from the bridge cache).
 *  opts: { note — her note for the model ("simpler", "more diagrams"),
 *          v2 — write it in the new format (default true) }. */
export async function regenerate(fileId, topicId, file, opts = {}) {
  const doc = await load(fileId);
  const topic = doc && doc.topics.find((t) => t.id === topicId);
  if (!doc || !topic) return null;
  if (_running.has(fileId)) return _running.get(fileId);
  const active = ai.active();
  if (active.problem) throw new ai.AIError(active.problem, { kind: 'setup' });
  topic.rev = (topic.rev || 0) + 1;
  const job = (async () => {
    const pdf = await sourceOf(file);
    const ctx = await contextOf(pdf, active);
    const cls = store.getClass(doc.classId);
    const className = cls ? [cls.code, cls.name].filter(Boolean).join(' — ') : '';
    const pool = async (items, fn) => { for (const x of items) await fn(x); };
    try {
      await writeTopic(doc, topic, pdf, className, ctx, { note: opts.note, v2: opts.v2 });
      await fillGaps(doc, className, ctx, pool, topic.id);
    } finally {
      const failed = doc.topics.filter((t) => t.status === 'failed').length;
      doc.status = failed ? 'partial' : 'ready';
      doc.error = failed ? doc.error : '';
      summariseChecks(doc, ctx);
      save(doc);
    }
    await writeSheets(doc, topic.id);
  })();
  _running.set(fileId, job);
  emit(fileId);
  try { return await job; } finally { _running.delete(fileId); emit(fileId); }
}

/**
 * "Upgrade all lessons in this document" (§9): every v1 topic rewritten as a
 * v2 lesson, through the same queue as a run. Its cards are kept; reviewed
 * ones keep their schedule. doc.upgrade = {done, total} drives the label.
 */
export function upgradeAll(fileId, file) {
  if (_running.has(fileId)) return _running.get(fileId);
  const job = (async () => {
    const doc = await load(fileId);
    if (!doc) return null;
    const todo = doc.topics.filter((t) => t.status === 'ready' && t.lesson && !v2.isV2(t.lesson));
    if (!todo.length) return doc;
    const active = ai.active();
    if (active.problem) throw new ai.AIError(active.problem, { kind: 'setup' });
    const pdf = await sourceOf(file);
    const ctx = await contextOf(pdf, active);
    const cls = store.getClass(doc.classId);
    const className = cls ? [cls.code, cls.name].filter(Boolean).join(' — ') : '';
    doc.upgrade = { done: 0, total: todo.length };
    Object.assign(doc, { status: 'running', error: '', runningOn: deviceId() });
    save(doc);
    let fatal = null;
    const width = active.id === 'bridge' || active.id === 'orca' ? 1 : 2;
    const queue = [...todo];
    const worker = async () => {
      while (queue.length && !fatal) {
        const topic = queue.shift();
        topic.rev = (topic.rev || 0) + 1;
        try {
          await writeTopic(doc, topic, pdf, className, ctx, { v2: true });
          await fillGaps(doc, className, ctx, async (items, fn) => { for (const x of items) await fn(x); }, topic.id);
        } catch (e) {
          if (e && (e.kind === 'setup' || e.kind === 'auth')) fatal = e;
          // A failed upgrade leaves the old lesson readable: put it back.
          if (topic.status === 'failed' && topic.lesson) { topic.status = 'ready'; topic.upgradeError = (e && e.message) || String(e); }
        }
        doc.upgrade.done++;
        save(doc);
      }
    };
    await Promise.all(Array.from({ length: Math.min(width, todo.length) }, worker));
    const failed = doc.topics.filter((t) => t.status === 'failed').length;
    doc.status = fatal ? 'partial' : failed ? 'partial' : 'ready';
    doc.error = fatal ? fatal.message : '';
    delete doc.upgrade;
    delete doc.runningOn;
    summariseChecks(doc, ctx);
    save(doc);
    if (!fatal) await writeSheets(doc);
    return doc;
  })();
  _running.set(fileId, job);
  emit(fileId);
  return job.finally(() => { _running.delete(fileId); emit(fileId); });
}

// ── Previous versions (§5.1: keep the last 2) ────────────────────────────
/* In their own doc, studyos_lessons_prev/{fileId}, so the topics doc keeps
 * its room under Firestore's 1 MiB cap. IndexedDB holds it under the key
 * 'prev:<fileId>' in the same store. */
const _prev = new Map();
const prevPath = (fileId) => 'studyos_lessons_prev/' + fileId;
/* One load per file, shared: two topics saving at once must edit the SAME
 * object, or the second save drops the first one's version. */
function loadPrev(fileId) {
  if (!_prev.has(fileId)) {
    _prev.set(fileId, (async () => {
      let p = await idbGet('prev:' + fileId);
      if (typeof window._fbLoadDoc === 'function') {
        const remote = await window._fbLoadDoc(prevPath(fileId)).catch(() => null);
        if (remote && remote.topics && (!p || (remote.updatedAt || 0) > (p.updatedAt || 0))) p = remote;
      }
      return p && p.topics ? { ...p, fileId: 'prev:' + fileId } : { fileId: 'prev:' + fileId, topics: {} };
    })());
  }
  return _prev.get(fileId);
}
function savePrev(fileId, p) {
  p.updatedAt = Date.now();
  // Too big to sync: keep one version per topic rather than none.
  if (JSON.stringify(p).length > DOC_LIMIT) for (const k of Object.keys(p.topics)) p.topics[k] = p.topics[k].slice(0, 1);
  idbPut(p);
  if (typeof window._fbSaveDoc === 'function' && JSON.stringify(p).length <= DOC_LIMIT) window._fbSaveDoc(prevPath(fileId), p);
}
/** Keep `lesson` as the newest previous version of a topic (at most 2). */
function keepVersion(fileId, topicId, lesson) {
  loadPrev(fileId).then((p) => {
    const list = (p.topics[topicId] || []).filter((v) => JSON.stringify(v.lesson) !== JSON.stringify(lesson));
    p.topics[topicId] = [{ lesson, savedAt: Date.now() }, ...list].slice(0, 2);
    savePrev(fileId, p);
  }).catch((e) => console.warn('[breakdown] could not keep the previous version:', e && e.message));
}
/** A topic's previous versions, newest first: [{lesson, savedAt}]. */
export async function versionsOf(fileId, topicId) {
  return ((await loadPrev(fileId)).topics[topicId] || []).slice();
}
/** Switch a topic back to previous version `k`; the current one becomes a previous one. */
export async function restoreVersion(fileId, topicId, k) {
  const doc = await load(fileId);
  const topic = doc && doc.topics.find((t) => t.id === topicId);
  const p = await loadPrev(fileId);
  const list = p.topics[topicId] || [];
  const pick = list[k];
  if (!topic || !pick) return false;
  const now = topic.lesson;
  p.topics[topicId] = [...(now ? [{ lesson: now, savedAt: Date.now() }] : []), ...list.filter((_, i) => i !== k)].slice(0, 2);
  savePrev(fileId, p);
  topic.lesson = pick.lesson;
  if (!v2.isV2(pick.lesson)) { delete topic.needsReview; delete topic.lint; }
  topic.progress = topic.progress ? { done: !!topic.progress.done } : topic.progress;
  topic.updatedAt = Date.now();
  save(doc);
  return true;
}

// ── Explain it back (§7, optional) ───────────────────────────────────────
const EXPLAIN_SCHEMA = obj({ ok: { type: 'boolean' }, verdict: str, missing: strArr });
/** Her 1-2 sentence explanation, judged against the takeaways: {ok, verdict, missing}. */
export async function explainBack(fileId, topicId, text) {
  const doc = await load(fileId);
  const topic = doc && doc.topics.find((t) => t.id === topicId);
  if (!topic || !topic.lesson) throw new Error('This lesson is not loaded.');
  const L = topic.lesson;
  const points = v2.isV2(L) ? ((L.steps.find((s) => s.type === 'recap') || {}).takeaways || []) : ((blocksOf(L).find((b) => b.kind === 'recap') || {}).points || []);
  const { data } = await ai.generateJSON({
    system: 'You are a kind, exact tutor. You check a student\'s short explanation against the key points of a lesson.',
    prompt: `TOPIC: ${topic.title}
KEY POINTS:
${points.map((p) => `- ${p}`).join('\n') || '- ' + (topic.summary || topic.title)}

THE STUDENT'S EXPLANATION:
<<<
${String(text).slice(0, 1200)}
>>>

Is it correct and does it capture the core idea? Reply with ONE JSON object and nothing else:
{"ok": true|false, "verdict": "one line: right / partly right / wrong, and why (<= 25 words)", "missing": ["a key point it leaves out or gets wrong", ...] (0-3 items)}`,
    pdf: null, docText: '', schema: EXPLAIN_SCHEMA, maxTokens: 2000,
    validate: (o) => (o && typeof o.verdict === 'string' && o.verdict.trim()
      ? { value: { ok: !!o.ok, verdict: String(o.verdict).slice(0, 300), missing: (Array.isArray(o.missing) ? o.missing : []).map((m) => String(m).slice(0, 200)).slice(0, 3) } }
      : { error: 'no verdict' }),
    key: `bdx:${fileId}:${topicId}:${ai.hash(text).slice(1, 9)}`, fileId,
  });
  return data;
}

// ── Explainer videos (Watch: lesson-video.js) ────────────────────────────
/* One AI-written narration script per topic, plus where its voice is. In
 * their own doc, studyos_explainers/{fileId} (IndexedDB 'exp:<fileId>'),
 * like the previous versions: the topics doc keeps its room.
 *   topics[topicId] = { script, lessonHash, voice, lines: [{start, dur, words}],
 *                       audioKey, cloudKey, provider, model, savedAt }
 * `lessonHash` says which lesson it explains: a rewritten lesson makes it stale. */
/* A per-document side doc beside the topics doc (explainers, cheat sheets):
 * Firestore `<path>/{fileId}` + IndexedDB '<prefix>:<fileId>', newest wins. */
function sideDoc(prefix, path) {
  const mem = new Map();
  const load = (fileId) => {
    if (!mem.has(fileId)) {
      mem.set(fileId, (async () => {
        let p = await idbGet(prefix + ':' + fileId);
        if (typeof window._fbLoadDoc === 'function') {
          const remote = await window._fbLoadDoc(path + '/' + fileId).catch(() => null);
          if (remote && remote.topics && (!p || (remote.updatedAt || 0) > (p.updatedAt || 0))) p = remote;
        }
        return p && p.topics ? { ...p, fileId: prefix + ':' + fileId } : { fileId: prefix + ':' + fileId, topics: {} };
      })());
    }
    return mem.get(fileId);
  };
  const save = (fileId, p) => {
    p.updatedAt = Date.now();
    idbPut(p);
    if (typeof window._fbSaveDoc === 'function' && JSON.stringify(p).length <= DOC_LIMIT) window._fbSaveDoc(path + '/' + fileId, p);
  };
  return { load, save };
}
const _explainers = sideDoc('exp', 'studyos_explainers');
const loadExplainers = _explainers.load;
const saveExplainers = _explainers.save;
/** Which lesson an explainer explains. */
export const lessonHashOf = (topic) => ai.hash(JSON.stringify([topic && topic.lesson, (topic && topic.gaps) || []]));

/** A topic's explainer: {..., stale} or null. `raw`: also an entry with no
 *  script yet (the auto-maker's failure notes: failures, failedHash, error). */
export async function explainerOf(fileId, topicId, { raw = false } = {}) {
  const p = await loadExplainers(fileId);
  const e = p.topics[topicId];
  if (!e || (!e.script && !raw)) return null;
  const doc = peek(fileId) || await load(fileId);
  const topic = doc && doc.topics.find((t) => t.id === topicId);
  return { ...e, stale: !!topic && e.lessonHash !== lessonHashOf(topic) };
}
/** Merge `patch` into a topic's explainer and save it. */
export async function setExplainer(fileId, topicId, patch) {
  const p = await loadExplainers(fileId);
  p.topics[topicId] = { ...(p.topics[topicId] || {}), ...patch, savedAt: Date.now() };
  saveExplainers(fileId, p);
  return p.topics[topicId];
}

/**
 * Write a topic's explainer script: ONE ask to her provider (a repair ask if
 * it does not check out against the lesson). Saved with the lesson's hash;
 * the voice is recorded separately (voice.js). Returns the saved entry.
 */
export async function writeExplainer(fileId, topicId, { note = '' } = {}) {
  const doc = await load(fileId);
  const topic = doc && doc.topics.find((t) => t.id === topicId);
  if (!topic || !topic.lesson) throw new Error('This lesson is not loaded.');
  const problem = ai.active().problem;
  if (problem) throw new Error(problem);
  const hash = lessonHashOf(topic);
  const { data, provider, model } = await ai.generateJSON({
    system: video.EXPLAINER_SYSTEM,
    prompt: video.explainerPrompt(topic, note),
    pdf: null, docText: '', schema: video.EXPLAINER_SCHEMA, maxTokens: 12000,
    validate: (o) => video.validateExplainer(o, topic.lesson),
    key: `bdv:${fileId}:${topicId}:${hash.slice(1, 9)}${note ? ':' + ai.hash(note).slice(1, 7) : ''}`, fileId,
  });
  // A new script: its old voice no longer matches it.
  return setExplainer(fileId, topicId, { script: data, lessonHash: hash, provider: provider || '', model: model || '',
    voice: '', lines: null, audioKey: '', cloudKey: '', failures: 0, failedHash: '', error: '' });
}

// ── Cheat sheets (cheat-sheet.js) ────────────────────────────────────────
/* One revision sheet per topic, written by its own ask from the finished
 * lesson, in studyos_sheets/{fileId} (IndexedDB 'sheet:<fileId>'):
 *   topics[topicId] = { sheet, lessonHash, provider, model, savedAt, lint }
 * New v2 lessons get theirs at the end of their run; any other lesson the
 * first time its sheet is opened or printed. */
const _sheets = sideDoc('sheet', 'studyos_sheets');
const _sheetJobs = new Map();

/** A topic's full cheat sheet: {sheet, ..., stale} or null. */
export async function sheetOf(fileId, topicId) {
  const p = await _sheets.load(fileId);
  const e = p.topics[topicId];
  if (!e || !e.sheet) return null;
  const doc = peek(fileId) || await load(fileId);
  const topic = doc && doc.topics.find((t) => t.id === topicId);
  // A sheet written for an older spec (cs.SHEET_V) is rewritten like one for an older lesson.
  return { ...e, stale: (e.v || 1) !== cs.SHEET_V || (!!topic && e.lessonHash !== lessonHashOf(topic)) };
}

/**
 * Write a topic's cheat sheet: ONE ask, plus one fix ask when it leaves out
 * checklist points or breaks the layout rules (the better of the two is kept).
 * A second call while one runs gets the same job. `fresh`: a new answer,
 * not the bridge's cached one (a rewrite she asked for).
 */
export function writeSheet(fileId, topicId, { note = '', fresh = false } = {}) {
  const k = fileId + ':' + topicId;
  if (_sheetJobs.has(k)) return _sheetJobs.get(k);
  const job = (async () => {
    const doc = await load(fileId);
    const topic = doc && doc.topics.find((t) => t.id === topicId);
    if (!topic || !topic.lesson) throw new Error('This lesson is not loaded.');
    const problem = ai.active().problem;
    if (problem) throw new ai.AIError(problem, { kind: 'setup' });
    const hash = lessonHashOf(topic);
    const cls = store.getClass(doc.classId);
    const className = cls ? [cls.code, cls.name].filter(Boolean).join(' — ') : '';
    const running = (v2.isV2(topic.lesson) && topic.lesson.runningExample) || null;
    const validate = (o) => cs.validateSheet(o, { running, clean: cleanV2 });
    // `fresh`: a rewrite she asked for — never the bridge's cached answer.
    const key = `bds${cs.SHEET_V}:${fileId}:${topicId}:${hash.slice(1, 9)}${note ? ':n' + ai.hash(note).slice(1, 7) : ''}${fresh ? ':f' + Date.now().toString(36) : ''}`;
    const got = await ai.generateJSON({ system: cs.SHEET_SYSTEM, prompt: cs.sheetPrompt(topic, { className, note }),
      pdf: null, docText: '', schema: cs.SHEET_SCHEMA, validate, maxTokens: 16000, key, fileId });
    let sheet = got.data;
    const lintOf = (x) => cs.lintSheet(x, topic.key_points, tokensOf, { lesson: topic.lesson });
    let problems = lintOf(sheet);
    if (cs.needsFix(problems)) {
      try {
        const fixed = (await ai.generateJSON({ system: cs.SHEET_SYSTEM, prompt: cs.fixSheetPrompt(sheet, problems.filter((x) => x.reask)),
          pdf: null, docText: '', schema: cs.SHEET_SCHEMA, validate, maxTokens: 16000, key: key + ':fix', fileId })).data;
        const p2 = lintOf(fixed);
        if (cs.badness(p2) < cs.badness(problems)) { sheet = fixed; problems = p2; }
      } catch (e) {
        if (e && (e.kind === 'setup' || e.kind === 'auth')) throw e;
        console.warn('[breakdown] cheat sheet fix ask failed:', e && e.message);
      }
    }
    const p = await _sheets.load(fileId);
    p.topics[topicId] = { sheet, v: cs.SHEET_V, lessonHash: hash, provider: got.provider || '', model: got.model || '', savedAt: Date.now(),
      lint: problems.slice(0, 8).map((x) => x.note.slice(0, 300)) };
    _sheets.save(fileId, p);
    return { ...p.topics[topicId], stale: false };
  })();
  _sheetJobs.set(k, job);
  const clear = () => _sheetJobs.delete(k);
  job.then(clear, clear);
  return job;
}

/** The end of a run: a sheet for every ready v2 lesson that has none, or one
 *  older than its lesson. A sheet never fails its lesson; doc.sheets drives
 *  the row's label. */
async function writeSheets(doc, onlyId = null) {
  const todo = [];
  for (const t of doc.topics) {
    if (t.status !== 'ready' || !v2.isV2(t.lesson) || (onlyId && t.id !== onlyId)) continue;
    const e = await sheetOf(doc.fileId, t.id).catch(() => null);
    if (!e || e.stale) todo.push(t);
  }
  if (!todo.length) return;
  doc.sheets = { done: 0, total: todo.length };
  save(doc);
  emit(doc.fileId);
  try {
    for (const t of todo) {
      try { await writeSheet(doc.fileId, t.id); }
      catch (err) {
        if (err && (err.kind === 'setup' || err.kind === 'auth')) break;
        console.warn('[breakdown] could not write the cheat sheet:', err && err.message);
      }
      doc.sheets.done++;
      emit(doc.fileId);
    }
  } finally {
    delete doc.sheets;
    save(doc);
  }
}

/** Delete a breakdown: its topics everywhere, and its cards that were never
 *  reviewed. Reviewed cards keep their scheduling — weeks of spacing are not
 *  thrown away as a side effect. */
export async function remove(fileId) {
  const doc = await load(fileId);
  if (!doc) return;
  const cards = deck.byNotePrefix(doc.classId, notePrefixFor(fileId));
  const unreviewed = cards.filter((c) => !c.sched || c.sched.state === fsrs.STATE.NEW);
  if (unreviewed.length) deck.remove(doc.classId, unreviewed.map((c) => c.id));
  doc.topics = [];
  doc.status = 'removed';
  doc.error = '';
  doc.listedAt = Date.now();
  save(doc);
}

/** Record where she is in a topic (debounced by the caller). */
export function setProgress(fileId, topicId, progress) {
  const doc = _mem.get(fileId);
  const topic = doc && doc.topics.find((t) => t.id === topicId);
  if (!topic) return;
  topic.progress = { ...(topic.progress || {}), ...progress };
  topic.updatedAt = Date.now();
  save(doc);
}

/** Replace a topic's bookmarks (bookmarks.js). A rewrite leaves them alone. */
export function setBookmarks(fileId, topicId, list) {
  const doc = _mem.get(fileId);
  const topic = doc && doc.topics.find((t) => t.id === topicId);
  if (!topic) return;
  topic.bookmarks = list || [];
  topic.updatedAt = Date.now();
  save(doc);
}

/**
 * Continue breakdowns this device left running (the tab closed mid-run).
 * Only this device's: another device may be running its own right now, and
 * two runners on one document would pay for every lesson twice.
 */
export async function resume() {
  const me = deviceId();
  for (const cls of store.getClasses() || []) {
    for (const mod of cls.modules || []) {
      for (const f of mod.files || []) {
        if (!f || !f.study || f.study.status !== 'running' || _running.has(f.id)) continue;
        const doc = await load(f.id);
        if (!doc) continue;
        if (doc.runningOn === me) {
          run(cls.id, mod.id, f).catch((e) => console.warn('[breakdown] resume failed:', f.name, e && e.message));
        } else if (Date.now() - (doc.updatedAt || 0) > ORPHANED_MS) {
          // The device running it has been silent for hours: it is not coming
          // back for this one. Hand it over — "Continue" on any device finishes it.
          delete doc.runningOn;
          doc.status = 'partial';
          doc.error = 'The breakdown was interrupted. Continue to finish it.';
          save(doc);
        }
      }
    }
  }
}

/** Save a breakdown doc (size-guarded, synced) — for the card migration. */
export function saveDoc(doc) { save(doc); }

const STALE_MS = 20 * 60 * 1000;
const ORPHANED_MS = 2 * 60 * 60 * 1000;

/** A breakdown that says "running" but is not running here, and has not
 *  changed for 20 minutes: show "Interrupted — Continue", not "Writing 13/16"
 *  forever. */
export function isStale(doc, now = Date.now()) {
  return !!doc && doc.status === 'running' && !_running.has(doc.fileId) && now - (doc.updatedAt || 0) > STALE_MS;
}

/** The card count a breakdown will likely produce, for the start sheet. */
export function estimateCards(topicCount) {
  const n = Math.max(1, topicCount || 8);
  return { min: n * 4, max: n * 10 };
}

export default {
  STYLES, KINDS, TOPICS_SCHEMA, LESSON_SCHEMA, GAPS_SCHEMA, PROMPT_V, topicsPrompt, lessonPrompt, gapsPrompt, STYLE_GUIDE,
  validateTopics, validateLesson, validateQuestions, cleanSvg, placeFigures, mergeDocs,
  tokensOf, parsePages, pageItems, sourceModel, boilerplateKind, sourceText, groundTopics, fallbackTopics, lessonText, itemMissing,
  lessonRecall, setPageReader, setPageRenderer,
  cleanLesson, stripCitations, stripMeta, cardBudget, filterCards, isMetaCard, nearDuplicate, sanityProblem,
  load, peek, run, regenerate, remove, setProgress, resume, isRunning, isStale, estimateCards, waitingOf, noteIdFor, notePrefixFor,
  saveDoc, setLessonFormat, upgradeAll, versionsOf, restoreVersion, explainBack, blocksOf, PROMPT_V2,
};
