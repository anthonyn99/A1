/* ═══════════════════════════════════════════════════════════════════════════
 * items.js — turn Brightspace VEVENTs into one deadline per D2L item.
 * ---------------------------------------------------------------------------
 * PURE (no fetch/crypto/env), so scripts/test-d2l-ics.mjs runs it under node.
 *
 * What a Brightspace feed really looks like (KSU, checked against the live
 * feed 2026-12-10):
 *
 *   SUMMARY:     "<item name> - Due" | " - Available" | " - Availability Ends"
 *   LOCATION:    "Data Structures Section W03 Fall Semester 2026 CO"  <- the course
 *   DESCRIPTION: "...\nQuizzes:\n<item> - https://…/quizzing/…?ou=4034316&qi=…"
 *                 ^ the D2L tool                          ^ course id  ^ item id
 *
 * So the course is never guessed from the title (the old rule turned "Final
 * Exam" and "Quiz 1 (Chapter 1 & 2)" into courses). One D2L item produces up
 * to three events; only one of them is the deadline:
 *
 *   Due beats Availability Ends; Available never is a deadline.
 *
 * Feeds without LOCATION (other tenants) fall back to extractCourses().
 * ═══════════════════════════════════════════════════════════════════════════ */

import { classifyType, extractCourses, normalizeKey } from './classify.js';

/* The tools StudyOS can import. The client's filter keys on these. */
export const TOOLS = ['assignment', 'quiz', 'discussion', 'checklist', 'module', 'material', 'note', 'survey', 'event'];

const HEADER_TOOL = {
  assignments: 'assignment', quizzes: 'quiz', discussions: 'discussion',
  checklists: 'checklist', modules: 'module', materials: 'material',
  note: 'note', notes: 'note', surveys: 'survey', 'self assessments': 'quiz',
};
const HEADER_RE = /(?:^|\n)\s*(Assignments|Quizzes|Discussions|Checklists|Modules|Materials|Notes?|Surveys|Self Assessments)\s*:\s*(?:\r?\n|$)/i;

const SEASONS = { spring: 1, summer: 2, fall: 3, winter: 4 };
const cap = s => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

/* "Data Structures Section W03 Fall Semester 2026 CO"
 *   -> { label: "Data Structures", section: "W03", term: "Fall 2026", season: "fall", year: 2026 } */
export function parseLocation(loc) {
  const s = String(loc || '').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const t = /\b(Fall|Spring|Summer|Winter)\s+(?:Semester\s+|Term\s+)?(\d{4})\b/i.exec(s);
  const sec = /\s+Section\s+(\S+)/i.exec(s);
  let label = s;
  if (sec) label = s.slice(0, sec.index);
  else if (t) label = s.slice(0, t.index);
  label = label.replace(/[\s,–—-]+$/, '').trim() || s;
  return {
    label,
    section: sec ? sec[1] : '',
    term: t ? cap(t[1]) + ' ' + t[2] : '',
    season: t ? t[1].toLowerCase() : '',
    year: t ? +t[2] : 0,
  };
}

/* The org unit (course) id, from any D2L link in the event. */
export function orgUnitOf(e) {
  const hay = String(e.description || '') + ' ' + String(e.url || '');
  const m = /[?&]ou=(\d+)/.exec(hay) ||
    /\/d2l\/le\/(?:calendar|content|lessons)\/(\d+)\//.exec(hay) ||
    /\/d2l\/le\/(\d+)\/discussions\//.exec(hay);
  return m ? m[1] : '';
}

/* Which D2L tool made the event. The description header is authoritative;
 * the link path is the fallback (instructor HTML can push the header out). */
export function toolOf(e) {
  const d = String(e.description || '');
  const h = HEADER_RE.exec(d);
  if (h) return HEADER_TOOL[h[1].toLowerCase()] || 'event';
  const hay = d + ' ' + String(e.url || '');
  if (/\/dropbox\//i.test(hay)) return 'assignment';
  if (/\/quizzing\//i.test(hay)) return 'quiz';
  if (/\/discussions\//i.test(hay)) return 'discussion';
  if (/\/checklist\//i.test(hay)) return 'checklist';
  return 'event';
}

/* The item's own id inside its course, when the link carries one. Two items
 * with the same name (13 "Complete the reading assignment" checklists) must
 * never collapse into one, and a renamed item must keep its key. */
export function objectIdOf(e) {
  const hay = String(e.description || '') + ' ' + String(e.url || '');
  let m;
  if ((m = /[?&]db=(\d+)/.exec(hay))) return 'db' + m[1];
  if ((m = /[?&]qi=(\d+)/.exec(hay))) return 'qi' + m[1];
  if ((m = /\/discussions\/topics\/(\d+)/.exec(hay))) return 'tp' + m[1];
  return '';
}

const PHASE_RE = /\s+[-–—]\s+(Due|Available|Availability Ends|Availability Starts|Available Until|Starts|Ends|Start Date|End Date|Opens|Closes)\s*$/i;

/* "Quiz 1 - Availability Ends" -> { phase: 'end', base: 'Quiz 1' } */
export function phaseOf(summary) {
  const s = String(summary || '').trim();
  const m = PHASE_RE.exec(s);
  if (!m) return { phase: 'event', base: s };
  const w = m[1].toLowerCase();
  const phase = w === 'due' ? 'due'
    : /end|until|closes/.test(w) ? 'end'
    : 'start';
  return { phase, base: s.slice(0, m.index).trim() };
}

/* Proctoring boilerplate instructors append to quiz names; not part of the name. */
export function cleanTitle(base) {
  return String(base || '').replace(/\s*[-–—]\s*Requires Respondus.*$/i, '').trim();
}

/* The item's own page (dropbox, quiz, topic), not the calendar entry. */
export function itemUrlOf(e) {
  const urls = String(e.description || '').match(/https:\/\/[^\s"'<>]+/g) || [];
  const own = urls.find(u => !/\/d2l\/le\/calendar\//.test(u));
  return own || urls[0] || String(e.url || '');
}

/* "CS3410_MidtermExam" -> "CS3410 Midterm Exam", so \b keyword rules fire. */
function wordy(s) {
  return String(s || '').replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2');
}

export function typeOf(tool, base) {
  const t = classifyType(wordy(base));
  if (tool === 'quiz') return t === 'exam' || /\btest\b/i.test(wordy(base)) ? 'exam' : 'quiz';
  if (tool === 'assignment' || tool === 'discussion') return t === 'exam' ? 'exam' : 'hw';
  if (tool === 'event') return t;
  return 'hw';
}

/* A course code that repeats in its own item titles ("CS3305 - Project 2"). */
function codeFromTitles(titles) {
  const n = new Map();
  titles.forEach((t) => {
    const m = /\b([A-Z]{2,4})[\s_-]?(\d{4})\b/.exec(String(t || ''));
    if (m) { const k = m[1] + ' ' + m[2]; n.set(k, (n.get(k) || 0) + 1); }
  });
  let best = '', c = 0;
  n.forEach((v, k) => { if (v > c) { best = k; c = v; } });
  return best;
}

const pad = n => String(n).padStart(2, '0');
const isoOf = d => d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());

/* The calendar window a term's deadlines can fall in, generously wide. */
export function termRange(season, year) {
  const r = {
    spring: [year + '-01-01', year + '-06-15'],
    summer: [year + '-05-01', year + '-08-31'],
    fall: [year + '-08-01', (year + 1) + '-01-15'],
    winter: [year + '-12-01', (year + 1) + '-02-15'],
  }[season];
  return r || null;
}

/* The term whose courses have the most events near today. */
function currentTerm(rows, nowISO) {
  const now = Date.parse(nowISO + 'T00:00:00Z');
  const near = 120 * 86400000;
  const n = new Map();
  rows.forEach((r) => {
    if (!r.loc || !r.loc.term) return;
    const t = Date.parse(r.e.start.date + 'T00:00:00Z');
    if (Math.abs(t - now) > near) return;
    n.set(r.loc.term, (n.get(r.loc.term) || 0) + 1);
  });
  let best = '', c = 0;
  n.forEach((v, k) => {
    // A tie goes to the later term: at a term boundary the new one is current.
    if (v > c || (v === c && termOrder(k) > termOrder(best))) { best = k; c = v; }
  });
  return best;
}
function termOrder(term) {
  const m = /^(\w+) (\d{4})$/.exec(term || '');
  return m ? +m[2] * 10 + (SEASONS[m[1].toLowerCase()] || 0) : 0;
}

const normTitle = s => wordy(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/* events: parseICS().events. Returns
 *   { located, term, courses: [{key,label,code,term,section,ou,count,confidence,rule}],
 *     items: [{keySrc, courseKey, ou, tool, phase, objectId, title, type, url, event}] }
 * keySrc is hashed by the caller (crypto lives in index.js). */
export function buildItems(events, opts) {
  const nowISO = (opts && opts.now) || isoOf(new Date());
  const list = (Array.isArray(events) ? events : []).filter(e => e && e.start && e.start.date);
  const located = list.filter(e => e.location).length >= Math.max(1, list.length / 2);
  if (!located) return legacyItems(list);

  const rows = list.map((e) => ({
    e,
    loc: parseLocation(e.location),
    ou: orgUnitOf(e),
    tool: toolOf(e),
    ph: phaseOf(e.summary),
    oid: objectIdOf(e),
  }));

  // One course id per LOCATION: the most common ou seen on it.
  const ouByLoc = new Map();
  rows.forEach((r) => {
    if (!r.loc || !r.ou) return;
    const m = ouByLoc.get(r.loc.label + '|' + r.loc.section) || new Map();
    m.set(r.ou, (m.get(r.ou) || 0) + 1);
    ouByLoc.set(r.loc.label + '|' + r.loc.section, m);
  });
  const courseKeyOf = (r) => {
    if (!r.loc) return '(unassigned)';
    const m = ouByLoc.get(r.loc.label + '|' + r.loc.section);
    if (m) { let best = '', c = 0; m.forEach((v, k) => { if (v > c) { best = k; c = v; } }); return 'ou' + best; }
    return normalizeKey(r.loc.label + r.loc.section) || '(unassigned)';
  };

  // This term only, and only dates inside it (old course copies leave 2020 items).
  const term = currentTerm(rows, nowISO);
  const termLoc = term ? /^(\w+) (\d{4})$/.exec(term) : null;
  const range = termLoc ? termRange(termLoc[1].toLowerCase(), +termLoc[2]) : null;
  const floor = isoOf(new Date(Date.parse(nowISO + 'T00:00:00Z') - 180 * 86400000));
  const inTerm = rows.filter((r) => {
    const d = r.e.start.date;
    if (term && r.loc && r.loc.term && r.loc.term !== term) return false;
    if (range) return d >= range[0] && d <= range[1];
    return d >= floor;
  });

  // Group the Due / Ends / Available events of one item; keep its deadline.
  const groups = new Map();
  inTerm.forEach((r) => {
    r.courseKey = courseKeyOf(r);
    const id = r.oid || normTitle(r.ph.base);
    const g = r.courseKey + '|' + r.tool + '|' + id;
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(r);
  });

  const RANK = { due: 3, end: 2, event: 1 };
  const items = [];
  const emit = (r, keySrc) => items.push({
    keySrc,
    courseKey: r.courseKey,
    ou: r.ou,
    tool: r.tool === 'event' && /^(exam|quiz)$/.test(classifyType(wordy(r.ph.base))) ? 'quiz' : r.tool,
    phase: r.ph.phase,
    objectId: r.oid,
    title: cleanTitle(r.ph.base) || '(untitled)',
    type: typeOf(r.tool, r.ph.base),
    url: itemUrlOf(r.e),
    event: r.e,
  });
  groups.forEach((rs, g) => {
    // The deadline: Due, else Availability Ends standing in for one.
    const best = rs.filter(r => RANK[r.ph.phase]).sort((a, b) => RANK[b.ph.phase] - RANK[a.ph.phase]);
    if (best.length) {
      const top = RANK[best[0].ph.phase];
      const picks = best.filter(r => RANK[r.ph.phase] === top);
      // Several same-named items without an id: fall back to each event's UID.
      picks.forEach(r => emit(r, picks.length > 1 ? 'uid|' + r.e.uid : g));
    }
    // The start ("Available"): StudyOS shows it as an event, "<item> opens".
    const starts = rs.filter(r => r.ph.phase === 'start');
    starts.forEach(r => emit(r, starts.length > 1 ? 'uid|' + r.e.uid + '|start' : g + '|start'));
  });

  // Courses: one per LOCATION, with a code if the titles repeat one.
  const cmap = new Map();
  inTerm.forEach((r) => {
    if (!cmap.has(r.courseKey)) {
      cmap.set(r.courseKey, {
        key: r.courseKey,
        label: r.loc ? r.loc.label : '(unassigned)',
        term: r.loc ? r.loc.term : '',
        section: r.loc ? r.loc.section : '',
        ou: /^ou\d+$/.test(r.courseKey) ? r.courseKey.slice(2) : '',
        titles: [],
        count: 0,
        confidence: 'high',
        rule: 'location',
      });
    }
    cmap.get(r.courseKey).titles.push(r.ph.base);
  });
  // count = deadlines; starts ride along.
  items.forEach((i) => { const c = cmap.get(i.courseKey); if (c && i.phase !== 'start') c.count++; });
  const courses = Array.from(cmap.values()).map((c) => {
    const code = codeFromTitles(c.titles);
    delete c.titles;
    return Object.assign(c, { code });
  }).filter(c => c.count > 0).sort((a, b) => b.count - a.count);

  return { located: true, term, courses, items };
}

/* Feeds without LOCATION: the original title-prefix heuristics, one item per event. */
function legacyItems(list) {
  const { courses, assign } = extractCourses(list);
  const labelByKey = new Map(courses.map(c => [c.key, c.label]));
  const items = list.map((e) => {
    const courseKey = assign.get(e.uid) || '(unassigned)';
    return {
      keySrc: e.uid,
      courseKey,
      ou: '',
      tool: 'event',
      phase: 'event',
      objectId: '',
      title: e.summary || '(untitled)',
      type: classifyType(e.summary || '', labelByKey.get(courseKey) || courseKey),
      url: itemUrlOf(e),
      event: e,
    };
  });
  return { located: false, term: '', courses: courses.map(c => Object.assign({}, c, { code: '' })), items };
}
