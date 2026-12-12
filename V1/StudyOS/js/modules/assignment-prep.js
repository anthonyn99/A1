/* ============================================================================
 * StudyOS — Assignment prep (the run, no UI)
 * ============================================================================
 * Every graded D2L item due within a week gets ready before Veda starts it:
 *
 *   D2L, once a day on her PC (bridge: tools/sos-browser/d2l_detail.py)
 *     └─ the item's own files, instructions, module, submission state, news
 *   a brief (ONE Claude message through ORCA, cached by the item's
 *   fingerprint): what is asked, what to hand in, a checklist, a plan, what to
 *   ask the professor; for a quiz or exam, the modules it covers
 *     └─ Documents\StudyOS\<Class>\<Item>\ on the PC (workspace.py):
 *        BRIEF.md, CLAUDE.md (tutor mode), the instructor's files
 *   a quiz or exam: Generate notes on the covered modules' PDFs not yet in a note
 *   a submission seen on D2L ticks the task; nothing submitted 24 hours before
 *   the deadline sends a push; a changed item or an announcement about it
 *   rebuilds the brief and sends one push.
 *
 * Her line (2026-12-12): prep and a draft check, never the deliverable. The
 * prompts say so, and the draft check's reply loses any code block over three
 * lines before it is shown (stripCode).
 *
 * WHO WRITES: only the PC with the bridge (it alone can read D2L), into
 * dashboards/studyos_assignment_prep. Other devices read it when a popup opens.
 *
 * USAGE (rulebook 20): one D2L read a day; at most MAX_BUILDS briefs and one
 * notes run per pass; a brief is asked again only when its fingerprint
 * changes; a failed ask waits a day; no polling, no retry loop. Reminders go
 * through push.js, which skips an unchanged one.
 * ------------------------------------------------------------------------- */

import * as ai from './ai.js';
import * as pipeline from './pipeline.js';
import * as prompts from './prompts.js';
import * as notesGen from './notes-gen.js';

export const DAY = 864e5;
const DETAIL_EVERY = DAY;
export const AHEAD = 7 * DAY;
const MAX_BUILDS = 3;
const KEEP_AFTER_DUE = 7 * DAY;
const MAX_ITEMS = 30;
const MD_CAP = 9000;
const CHECK_CAP = 6000;
const DOC_SOFT_BYTES = 650 * 1024;   // under firebase-sync's 900 KB refusal, with room
const INSTR_CAP = 4000;
const MAX_PDFS = 4;
const MAX_PDF_BYTES = 20 * 1024 * 1024;
const MAX_NOTE_FILES = 6;
const LAST_KEY = 'sos_aprep_last';
const LOCK_KEY = 'sos_aprep_lock';
const LOCK_MS = 30 * 60e3;
const PASS_KEY = 'sos_aprep_pass';      // when this PC last ran a pass
const PASS_EVERY = 30 * 60e3;           // coming back into view runs at most one pass per 30 min

const B = () => window._sosBridge || {};
const D = () => window.sosD2LBridge || null;
const say = (icon, title, body) => { try { if (window.showNotif) window.showNotif(icon, title, body); } catch (e) {} };

// ── Small pure helpers (tested in scripts/test-assignment-prep.mjs) ───────
export const keyOf = (it) => `${it.ou}_${it.id}`;
export const isGraded = (it) => !/\b(not graded|ungraded|practice|optional|survey)\b/i.test(String(it.title || ''));
export const isExam = (it) => it.tool === 'quiz' || /\b(exam|midterm|final|test)\b/i.test(String(it.title || ''));
export const dueMs = (it) => { const t = Date.parse(it.due || ''); return Number.isFinite(t) ? t : 0; };
const KIND = { assignment: 'assignment', quiz: 'quiz or exam', discussion: 'discussion' };

/** "Thursday, November 12, 1:48 PM" (rulebook 18). */
export function fmtWhen(ms) {
  const d = new Date(ms);
  if (!Number.isFinite(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }) + ', ' +
    d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}
/** "4h ago", "in 2d". */
export function ago(ms, now = Date.now()) {
  const d = now - ms, a = Math.abs(d), m = Math.round(a / 60e3), h = Math.round(a / 3600e3);
  const txt = m < 60 ? Math.max(1, m) + 'm' : h < 48 ? h + 'h' : Math.round(h / 24) + 'd';
  return d >= 0 ? txt + ' ago' : 'in ' + txt;
}

/** The '## Heading' sections of a brief, in order. */
export function sections(md) {
  const out = [];
  let cur = null;
  String(md || '').replace(/\r\n/g, '\n').split('\n').forEach((line) => {
    const h = /^##\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) { cur = { title: h[1].trim(), body: [] }; out.push(cur); } else if (cur) cur.body.push(line);
  });
  return out.map((s) => ({ title: s.title, body: s.body.join('\n').trim() }));
}
const bodyOf = (secs, re) => (secs.find((s) => re.test(s.title)) || {}).body || '';
const bullets = (text) => String(text || '').split('\n')
  .map((l) => /^\s*(?:[-*]|\d+[.)])\s+(?:\[[ xX]?\]\s*)?(.+)$/.exec(l)).filter(Boolean).map((m) => m[1].trim());

/** What the UI and CLAUDE.md need out of a brief. */
export function parseBrief(md) {
  const secs = sections(md);
  const plan = bodyOf(secs, /^plan/i);
  const est = /estimate[^:\n]*:\s*\**\s*([^\n*]+)/i.exec(plan);
  const qs = bullets(bodyOf(secs, /professor/i)).filter((q) => !/^none\.?$/i.test(q));
  return {
    checklist: bullets(bodyOf(secs, /checklist/i)).slice(0, 40),
    estimate: est ? est[1].trim().slice(0, 60) : '',
    questions: qs.slice(0, 10),
    covered: bullets(bodyOf(secs, /covered/i)).map((s) => s.replace(/^["'`]|["'`.]$/g, '').trim()).slice(0, 20),
    sections: secs.map((s) => s.title).slice(0, 12),
  };
}

/** Draft check replies lose every code block over three lines: the check
 *  points at problems, it never hands back a solution. */
export function stripCode(md) {
  return String(md || '').replace(/(^|\n)(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n\2[ \t]*(?=\n|$)/g, (all, lead, fence, body) =>
    body.split('\n').length > 3 ? `${lead}(Code removed: the check describes what to fix, it never writes your solution.)` : all);
}

/** The StudyOS task an item became (d2l-sync.js): by its D2L id, else by
 *  class and title, the way the deadlines import itself matches. */
export function taskFor(rec, tasks, classId, titleKey) {
  const list = (tasks || []).filter((t) => t && t._d2l);
  let t = list.find((x) => x._d2l.o === rec.id && (!x._d2l.ou || x._d2l.ou === rec.ou));
  if (!t && classId && titleKey) {
    const k = titleKey(rec.title);
    t = list.find((x) => x.classId === classId && titleKey(x.name) === k);
  }
  return t || null;
}

/** A fingerprint of an item's files, by id and modified time (slides left out). */
export const srcKey = (list) => (list || []).filter((s) => s.role !== 'slides')
  .map((s) => s.topicId + ':' + (s.modified || 0)).sort().join(',');
/** What a brief was made from, small enough to keep: the due date and
 *  fingerprints of the instructions and the files. */
export const fromOf = (rec) => ({ due: rec.due, instr: ai.hash(String(rec.instructions || '').slice(0, INSTR_CAP)), src: srcKey(rec.sources) });

/** What changed between the item a brief was made from and the item now. */
export function whatChanged(from, it) {
  const out = [];
  if (from.due !== it.due) out.push('the due date');
  if (from.instr !== ai.hash(String(it.instructions || '').slice(0, INSTR_CAP))) out.push('the instructions');
  if (from.src !== srcKey(it.sources)) out.push('the files');
  return out.length ? out.join(', ') : 'the course pages';
}

/** Should this item have a brief built now? */
export function wantsBuild(rec, task, now = Date.now()) {
  const due = dueMs(rec);
  // Only items that are StudyOS tasks: a D2L type she switched off stays off.
  if (!task || task.done || !isGraded(rec) || !due || due <= now || due - now > AHEAD) return false;
  if (rec.submitted === true) return false;
  const p = rec.prep;
  if (p && p.failedHash === rec.hash && now - (p.failedAt || 0) < DAY) return false;   // a failed ask waits a day
  return !p || !p.md || p.hash !== rec.hash || !!p.stale;
}

// ── The document ──────────────────────────────────────────────────────────
let _doc = null;
let _sig = '';                 // the stored document minus its `at`, to skip unchanged saves
const sigOf = (d) => { const { at, ...rest } = d || {}; return JSON.stringify(rest); };

export async function load(fresh) {
  if (_doc && !fresh) return _doc;
  if (typeof window._fbLoadAssignPrep !== 'function') return null;
  const d = await window._fbLoadAssignPrep();
  if (!d) return _doc;
  _doc = { v: 1, items: {}, seen: {}, ...d };
  _doc.items = _doc.items || {};
  _doc.seen = _doc.seen || {};
  _sig = sigOf(_doc);
  return _doc;
}
async function save(doc) {
  if (typeof window._fbSaveAssignPrep !== 'function') return false;
  const sig = sigOf(doc);
  if (sig === _sig) return true;                 // nothing changed: no write
  doc.at = Date.now();
  const ok = await window._fbSaveAssignPrep(doc);
  if (ok) _sig = sig;
  try { window.dispatchEvent(new CustomEvent('sos-aprep-updated')); } catch (e) {}
  return ok;
}
/** The record for a task, from the last load (the UI calls load() first). */
export function recForTask(task) {
  if (!_doc || !task) return null;
  const tk = (D() && D().titleKey) || null;
  return Object.values(_doc.items).find((r) => r.taskId === task.id) ||
    Object.values(_doc.items).find((r) => taskFor(r, [task], task.classId, tk) === task) || null;
}

function classOf(ou) {
  const map = D() && D().map();
  const cfg = map && map.courses && map.courses['ou' + ou];
  const id = cfg && cfg.enabled && cfg.classId;
  return id ? (B().getClasses ? B().getClasses() : []).find((c) => c.id === id) || null : null;
}

function takeLock() {
  try {
    const l = JSON.parse(localStorage.getItem(LOCK_KEY) || 'null');
    if (l && Date.now() - l.at < LOCK_MS) return false;
    localStorage.setItem(LOCK_KEY, JSON.stringify({ at: Date.now() }));
    return true;
  } catch (e) { return true; }
}
function dropLock() { try { localStorage.removeItem(LOCK_KEY); } catch (e) {} }

// ── Merging a D2L read ────────────────────────────────────────────────────
const lean = (s) => ({ topicId: String(s.topicId), title: String(s.title || '').slice(0, 160), ext: s.ext || '',
  kind: s.kind || '', role: s.role || '', modified: s.modified || 0 });

/** Folds a /api/d2l/detail answer into the document. Returns the pushes to
 *  send (change watch, announcements). Pure apart from `classOfFn`. */
export function merge(doc, r, classOfFn, now = Date.now()) {
  const pushes = [];
  const byOu = {};
  (r.items || []).forEach((it) => {
    const cls = classOfFn(it.ou);
    if (!cls) return;                          // a course not matched to a class
    const key = keyOf(it);
    const prev = doc.items[key];
    const rec = Object.assign(prev || {}, {
      key, ou: String(it.ou), tool: it.tool, id: it.id, title: it.title, due: it.due, end: it.end || '',
      points: it.points == null ? null : it.points, url: it.url || '', classId: cls.id,
      module: it.module ? { id: it.module.id, title: it.module.title, path: it.module.path } : null,
      submitted: it.submitted, graded: !!it.graded, hash: it.hash,
      sources: (it.sources || []).map(lean), attachments: (it.attachments || []).slice(0, 20),
      instructions: String(it.instructions || '').slice(0, INSTR_CAP),
      timeLimit: it.timeLimit || null, attempts: it.attempts || null, seenAt: now,
    });
    if (prev && prev.prep && prev.prep.md && prev.prep.hash && prev.prep.hash !== it.hash &&
        dueMs(it) > now && it.submitted !== true) {
      const what = whatChanged(prev.prep.from || {}, it);
      rec.prep.stale = what;
      if (!rec.changed || rec.changed.hash !== it.hash) {
        rec.changed = { hash: it.hash, at: now, what };
        pushes.push({ id: 'aprep_chg_' + key + '_' + it.hash, title: 'Changed on D2L: ' + it.title,
          body: cls.name + ': ' + what + ' changed. The prep is being updated.' });
      }
    }
    doc.items[key] = rec;
    (byOu[rec.ou] = byOu[rec.ou] || []).push(rec);
  });
  Object.keys(r.news || {}).forEach((ou) => {
    const list = r.news[ou] || [];
    const first = !Array.isArray(doc.seen[ou]);
    const seen = new Set(first ? [] : doc.seen[ou]);
    list.forEach((n) => {
      if (seen.has(n.id)) return;
      seen.add(n.id);
      if (first) return;                       // the first read only learns what is there
      (n.items || []).forEach((id) => {
        const rec = (byOu[ou] || []).find((x) => x.id === id);
        if (!rec || rec.submitted === true || dueMs(rec) <= now) return;
        rec.news = [{ id: n.id, title: n.title, text: String(n.text || '').slice(0, 1500), at: n.at }]
          .concat((rec.news || []).filter((x) => x.id !== n.id)).slice(0, 3);
        if (rec.prep && rec.prep.md) rec.prep.stale = 'an announcement';
        pushes.push({ id: 'aprep_news_' + ou + '_' + n.id, title: 'Announcement: ' + n.title,
          body: 'About ' + rec.title + '. The prep is being updated.' });
      });
    });
    doc.seen[ou] = Array.from(seen).slice(-60);
  });
  return pushes;
}

/** Old items out, the document capped. */
export function prune(doc, now = Date.now()) {
  const keys = Object.keys(doc.items);
  keys.forEach((k) => { const r = doc.items[k]; if (!dueMs(r) || now - dueMs(r) > KEEP_AFTER_DUE) delete doc.items[k]; });
  const left = Object.values(doc.items).sort((a, b) => dueMs(b) - dueMs(a));
  left.slice(MAX_ITEMS).forEach((r) => { delete doc.items[r.key]; });
  // Still too big: the oldest items lose their draft check, then their brief.
  const size = () => { try { return JSON.stringify(doc).length; } catch (e) { return 0; } };
  const oldest = Object.values(doc.items).sort((a, b) => dueMs(a) - dueMs(b));
  for (const r of oldest) { if (size() <= DOC_SOFT_BYTES) break; if (r.check) delete r.check; }
  for (const r of oldest) { if (size() <= DOC_SOFT_BYTES) break; if (r.prep && dueMs(r) < now) delete r.prep; }
}

/** Ticks tasks D2L shows as submitted, and keeps each open item's "due in 24
 *  hours" reminder current. Returns how many tasks it ticked. */
export function applyDone(doc, now = Date.now()) {
  const tasks = B().getTasks ? B().getTasks() : [];
  const tk = D() && D().titleKey;
  let ticked = 0;
  Object.values(doc.items).forEach((rec) => {
    const t = taskFor(rec, tasks, rec.classId, tk);
    rec.taskId = t ? t.id : '';
    if (rec.submitted === true && t && !t.done && B().setTaskDone) {
      if (B().setTaskDone(t.id, true)) { ticked++; rec.doneByD2L = now; }
    }
    const rid = 'aprep_miss_' + rec.key;
    const at = dueMs(rec) - DAY;
    const open = !!t && !t.done && isGraded(rec) && rec.submitted !== true && at > now;
    if (open && window.thScheduleNotif) {
      if (rec.alert === at) return;            // already scheduled for this due date: no write
      const cls = (B().getClasses ? B().getClasses() : []).find((c) => c.id === rec.classId);
      window.thScheduleNotif({ id: rid, title: 'Due in 24 hours: ' + rec.title,
        body: (cls ? cls.name + ': ' : '') + (rec.submitted === false ? 'nothing submitted on D2L yet.' : 'not marked done yet.'),
        notifyAt: new Date(at).toISOString() });
      rec.alert = at;
    } else if (rec.alert && window.thCancelNotif) {
      window.thCancelNotif(rid);
      rec.alert = 0;
    }
  });
  return ticked;
}

function push(p) {
  // Through the reminders cron (every minute), so it reaches her phone too.
  if (window.thScheduleNotif) window.thScheduleNotif({ id: p.id, title: p.title, body: p.body, notifyAt: new Date(Date.now() + 60e3).toISOString() });
}

// ── The brief ─────────────────────────────────────────────────────────────
const tagged = (name, text) => `<source name="${String(name).replace(/"/g, "'")}">\n${text}\n</source>`;

/** The ask. Pure: everything it needs is passed in. */
export function briefPrompt(rec, cls, o = {}) {
  const exam = isExam(rec);
  const lines = [
    `You are getting a university student ready to START one graded ${KIND[rec.tool] || 'item'} for her course ${cls.name}${cls.code ? ` (${cls.code})` : ''}.`,
    'Your job is ONLY preparation: explain what is asked, list what to hand in, and plan the work. Never do the work itself: ' +
    'no solutions, no answers to any question, no code that solves any part, no paragraphs she could hand in. ' +
    'A one- or two-line syntax reminder is fine. If the material does not say what is asked (for example it lives on an ' +
    'outside site), say so plainly and keep the rest short. Never invent requirements.',
    '',
    `ITEM: ${rec.title}`,
    `DUE: ${fmtWhen(dueMs(rec))}`,
  ];
  if (rec.points) lines.push(`POINTS: ${rec.points}`);
  if (rec.timeLimit) lines.push(`TIME LIMIT: ${rec.timeLimit} minutes`);
  if (rec.attempts) lines.push(`ATTEMPTS ALLOWED: ${rec.attempts}`);
  if (rec.module) lines.push(`WHERE IN THE COURSE: ${rec.module.path}`);
  if (rec.instructions) lines.push('', 'INSTRUCTIONS ON D2L:', tagged('D2L instructions', rec.instructions));
  if (o.moduleDesc) lines.push('', 'THE MODULE\'S DESCRIPTION:', tagged('Module description', o.moduleDesc));
  (rec.news || []).forEach((n) => lines.push('', 'AN ANNOUNCEMENT ABOUT IT:', tagged(n.title, n.text)));
  (o.texts || []).forEach((x) => lines.push('', x.guide ? 'COURSE-WIDE GUIDELINES:' : 'A COURSE FILE FOR IT (as text):', tagged(x.title, x.text)));
  if (o.pdfNames && o.pdfNames.length) lines.push('', `ATTACHED: the instructor's files for it: ${o.pdfNames.join('; ')}.`);
  const others = (rec.sources || []).filter((s) => s.role === 'slides' || s.role === 'other').map((s) => s.title);
  if (others.length) lines.push('', `OTHER FILES IN ITS MODULE (not attached; name them under "Read first" when useful): ${others.join('; ')}.`);
  if (rec.attachments && rec.attachments.length) lines.push('', `FILES ATTACHED TO THE ASSIGNMENT ON D2L: ${rec.attachments.map((a) => a.name).join('; ')}.`);
  lines.push('', 'Write exactly these sections, in this order, with these exact headings:');
  if (exam) {
    const mods = (o.modules || []).map((m) => m.title);
    lines.push(
      '## What it covers', '(plain words: the topics, as specifically as the material allows)',
      '## Format', '(time limit, attempts, question types, tools allowed, whatever the material says; "Not stated." if nothing)',
      '## Checklist', '(- [ ] one line per topic or skill to review)',
      '## Read first', '(the course files to review, by their exact names)',
      '## Plan', '(first line "Estimate: N hours", then 2 to 4 review sessions before the date, each with what to cover)',
      '## Covered modules', `(a bullet per module it covers, copied EXACTLY from this list, nothing else: ${mods.length ? mods.join(' | ') : 'none given'})`);
  } else {
    lines.push(
      '## What is asked', '(3 to 6 sentences, plain words)',
      '## Hand in', '(a bullet per deliverable: file names, formats, where it is submitted)',
      '## Checklist', '(- [ ] one line per requirement or grading criterion, with points when known)',
      '## Read first', '(the course files or slides to review first, by their exact names)',
      '## Plan', '(first line "Estimate: N hours", then 2 to 4 work sessions before the due date, each with what to finish)',
      '## Ask the professor', '(only real gaps or contradictions in the instructions; "None." if they are clear)');
  }
  return lines.join('\n');
}

async function blobB64(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** The item's spec files as PDFs: StudyOS's own imported copy first (no
 *  download), else through the bridge's course-files route. */
async function specPdfs(rec, cls, host) {
  const specs = (rec.sources || []).filter((s) => s.role === 'spec' && (s.kind === 'pdf' || s.kind === 'office')).slice(0, MAX_PDFS);
  const files = [];
  (cls.modules || []).forEach((m) => (m.files || []).forEach((f) => files.push(f)));
  const out = [], need = [];
  let bytes = 0;
  for (const s of specs) {
    const mine = files.find((f) => f && f.d2l && String(f.d2l.topicId) === s.topicId && !f.generated);
    if (!mine) { need.push(s); continue; }
    try {
      const b64 = await pipeline.pdfOf(mine);
      const size = Math.floor(b64.length * 3 / 4);
      if (b64 && bytes + size <= MAX_PDF_BYTES) { out.push({ b64, name: s.title + '.pdf', size }); bytes += size; }
    } catch (e) { need.push(s); }
  }
  if (need.length && D() && host) {
    const r = await D().call('/api/d2l/files', { host, ou: rec.ou, files: need.map((s) => ({ topicId: s.topicId, title: s.title, ext: s.ext })) }, 420000);
    for (const f of (r && r.ok && r.files) || []) {
      if (f.error || f.i == null) continue;
      const blob = await D().take(r.token, f.i);
      if (!blob) continue;
      const b64 = await blobB64(blob);
      const size = Math.floor(b64.length * 3 / 4);
      if (bytes + size > MAX_PDF_BYTES) continue;
      out.push({ b64, name: String(f.name || 'file.pdf'), size });
      bytes += size;
    }
  }
  return out;
}

/** Builds (or rebuilds) one brief. `it` is the item as the last D2L read
 *  gave it (texts, module description); `modules` that course's modules. */
export async function build(rec, it, { host, modules, onStatus } = {}) {
  const cls = (B().getClasses ? B().getClasses() : []).find((c) => c.id === rec.classId);
  if (!cls) throw new Error('This item\'s class is not in StudyOS.');
  const status = (t) => { try { onStatus && onStatus(t); } catch (e) {} };
  status('Gathering the instructor\'s files…');
  const pdfs = await specPdfs(rec, cls, host);
  const prompt = briefPrompt(rec, cls, {
    texts: (it && it.texts) || [], moduleDesc: it && it.module && it.module.desc,
    pdfNames: pdfs.map((p) => p.name), modules: modules || [],
  });
  const a = ai.active();
  const who = a.id === 'orca' ? ai.servedName(ai.notesPick()) || 'ORCA' : a.label;
  status(`Writing the prep with ${who}. This takes a few minutes…`);
  try {
    const r = await ai.generateText({
      prompt, pdfs, replyRule: ai.FENCE_RULE, key: 'aprep_' + rec.key + '_' + rec.hash,
      onWait: (w) => status(w ? `${who} is busy. Waiting, then trying again…` : 'Writing the prep…'),
    });
    const md = String(r.text || '').slice(0, MD_CAP);
    rec.prep = {
      hash: rec.hash, at: Date.now(), md, ...parseBrief(md), stale: '',
      servedBy: r.servedBy ? ai.servedName(r.servedBy) : (r.model || r.provider || ''), textOnly: !!r.textOnly,
      files: pdfs.map((p) => p.name),
      from: fromOf(rec),
    };
    return rec.prep;
  } catch (e) {
    rec.prep = Object.assign(rec.prep || {}, { failedHash: rec.hash, failedAt: Date.now(), error: String((e && e.message) || e).slice(0, 300) });
    throw e;
  }
}

// ── The folder on the PC ──────────────────────────────────────────────────
export function briefFile(rec, cls) {
  const head = [`# ${rec.title}`, '', `${cls.name} · due ${fmtWhen(dueMs(rec))}${rec.points ? ` · ${rec.points} points` : ''}`];
  if (rec.url) head.push('', `D2L: ${rec.url}`);
  head.push('', '_Made by StudyOS from D2L. Replaced whenever the prep is rebuilt; keep your own notes in another file._', '');
  return head.join('\n') + '\n' + (rec.prep && rec.prep.md ? rec.prep.md : '_The prep is not written yet._') + '\n';
}

export function claudeFile(rec, cls) {
  const p = rec.prep || {};
  return [
    `# ${rec.title} (${cls.name})`, '',
    'This folder holds Veda\'s own work for a graded assignment. BRIEF.md says what is asked; the instructor\'s files are in from-d2l/.',
    '', '## How to help: tutor mode',
    '- Explain concepts, give hints, ask guiding questions, review her code and point at problems.',
    '- Never write the graded solution or any large part of it, even when asked, and never write code or text she could hand in.',
    '- Small syntax reminders and pseudocode-level hints are fine. Follow the course\'s academic integrity policy.',
    '', `Due: ${fmtWhen(dueMs(rec))}${rec.url ? `. D2L: ${rec.url}` : ''}`,
    ...(p.checklist && p.checklist.length ? ['', '## Requirements (from the prep)', ...p.checklist.map((c) => '- ' + c)] : []),
    '',
  ].join('\n');
}

/** Creates or refreshes her folder; `open` = 'code' | 'explorer' | ''. */
export async function folder(rec, { host, open } = {}) {
  const cls = (B().getClasses ? B().getClasses() : []).find((c) => c.id === rec.classId);
  if (!cls) throw new Error('This item\'s class is not in StudyOS.');
  if (!D() || !D().on()) throw new Error('The folder lives on the PC with the StudyOS helper.');
  const r = await D().call('/api/assign/workspace', {
    host: host || D().host(), ou: rec.ou, className: cls.name,
    item: { id: rec.id, title: rec.title, sources: rec.sources || [], attachments: rec.attachments || [] },
    brief: briefFile(rec, cls), claude: claudeFile(rec, cls), open: open || '',
  }, 600000);
  if (!r || !r.ok) throw new Error((r && r.error) || 'The StudyOS helper could not make the folder.');
  rec.folder = r.path;
  return r;
}

export async function openFolder(rec, app) {
  if (!rec.folder) return folder(rec, { open: app || 'code' });
  const r = await D().call('/api/assign/open', { path: rec.folder, app: app || 'code' }, 30000);
  if (r && r.ok) return r;
  return folder(rec, { open: app || 'code' });          // moved or deleted: make it again
}

// ── Check my draft ────────────────────────────────────────────────────────
export function checkPrompt(rec, cls, files) {
  const p = rec.prep || {};
  return [
    `A university student wants her draft of a graded ${KIND[rec.tool] || 'item'} for ${cls.name} checked against what was asked, before she submits it.`,
    'Compare her work with the requirements. For every checklist item say Met, Partly or Missing, where (file and line, or section) and why, in words.',
    'NEVER write corrected code, a fixed version, finished answers or text she could paste. Describe what is missing or wrong so she can fix it herself; ' +
    'at most one line of code to point at a spot. Also check what is easy to lose points on: file names, formats, required output, anything the guidelines require.',
    '', `ITEM: ${rec.title}`, `DUE: ${fmtWhen(dueMs(rec))}`,
    ...(p.checklist && p.checklist.length ? ['', 'THE CHECKLIST (from the prep):', ...p.checklist.map((c) => '- ' + c)] : []),
    ...(p.md ? ['', 'THE PREP:', tagged('Prep', p.md)] : []),
    '', 'HER WORK:', ...files.map((f) => tagged(f.name, f.text)),
    '', 'Write exactly these sections, with these exact headings:',
    '## Checklist', '(a bullet per checklist item: "**Met**", "**Partly**" or "**Missing**", the item, then where and why)',
    '## Easy points to lose', '(file names, formats, output, submission details she should double-check; "None found." if fine)',
    '## Before you submit', '(the 3 to 5 most important things to fix first, in words)',
  ].join('\n');
}

export async function check(rec, { onStatus } = {}) {
  const cls = (B().getClasses ? B().getClasses() : []).find((c) => c.id === rec.classId);
  if (!cls) throw new Error('This item\'s class is not in StudyOS.');
  if (!rec.folder) throw new Error('Open the folder first and work in it, so the check can read your draft.');
  const status = (t) => { try { onStatus && onStatus(t); } catch (e) {} };
  status('Reading your draft…');
  const r = await D().call('/api/assign/draft', { path: rec.folder }, 60000);
  if (!r || !r.ok) throw new Error((r && r.error) || 'The StudyOS helper could not read the folder.');
  if (!(r.files || []).length) throw new Error('No work found in the folder yet (code, text or Word files outside from-d2l).');
  const pdfs = await specPdfs(rec, cls, D().host());
  const a = ai.active();
  const who = a.id === 'orca' ? ai.servedName(ai.notesPick()) || 'ORCA' : a.label;
  status(`Checking ${r.files.length} file${r.files.length === 1 ? '' : 's'} with ${who}…`);
  const out = await ai.generateText({ prompt: checkPrompt(rec, cls, r.files), pdfs, replyRule: ai.FENCE_RULE,
    onWait: (w) => status(w ? `${who} is busy. Waiting, then trying again…` : 'Checking…') });
  rec.check = { at: Date.now(), md: stripCode(out.text).slice(0, CHECK_CAP), files: r.files.length,
    servedBy: out.servedBy ? ai.servedName(out.servedBy) : (out.model || out.provider || '') };
  await save(_doc);
  return rec.check;
}

// ── Exam notes ────────────────────────────────────────────────────────────
const normTitle = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** The StudyOS Documents modules a quiz's covered D2L modules became. */
export function coveredModules(rec, cls, modules, filesMap) {
  const want = new Set(((rec.prep && rec.prep.covered) || []).map(normTitle));
  const mods = (filesMap && filesMap.mods) || {};
  const ids = (modules || []).filter((m) => want.has(normTitle(m.title))).map((m) => mods[m.id]).filter(Boolean);
  return (cls.modules || []).filter((m) => m.type === 'documents' && ids.includes(m.id));
}

export async function examNotes(rec, { modules } = {}) {
  const cls = (B().getClasses ? B().getClasses() : []).find((c) => c.id === rec.classId);
  const map = D() && D().map();
  if (!cls || !map) return null;
  const mods = coveredModules(rec, cls, modules, map.files && map.files['ou' + rec.ou]);
  const inNotes = new Set();
  (cls.modules || []).forEach((m) => (m.files || []).forEach((f) => (f.generated && f.generated.sourceFiles || []).forEach((n) => inNotes.add(n))));
  const files = [];
  mods.forEach((m) => (m.files || []).forEach((f) => { if (notesGen.canUse(f) && !f.generated && !inNotes.has(f.name || '')) files.push({ f, m }); }));
  if (!files.length) { rec.notes = { at: Date.now(), skipped: mods.length ? 'already in notes' : 'no covered modules found' }; return rec.notes; }
  const first = files[0].m;
  const pid = (first.notesGen && first.notesGen.promptId) || '';
  const pr = (pid && prompts.get(pid)) || prompts.forClass(cls.id)[0];
  if (!pr || !String(pr.text || '').trim()) { rec.notes = { at: Date.now(), skipped: 'no notes prompt in this class' }; return rec.notes; }
  const pick = files.slice(0, MAX_NOTE_FILES).map((x) => x.f);
  const res = await notesGen.generate({ cls, moduleId: first.id, files: pick, promptText: pr.text, promptId: pr.id || '',
    title: 'Exam notes: ' + rec.title });
  rec.notes = { at: Date.now(), fileId: res.fileId, moduleId: res.moduleId, count: pick.length };
  return rec.notes;
}

// ── The pass ──────────────────────────────────────────────────────────────
let _busy = false;
let _detail = null;          // the last D2L read, in memory only (texts are big)
const _building = new Set();
export const busy = () => _busy;
export const building = (key) => _building.has(key);

async function readD2L(host, ous, ids, force) {
  const r = await D().call('/api/d2l/detail', { host, ous, ids: ids || [], force: !!force }, 600000);
  if (r && r.ok) _detail = r;
  return r;
}
const detailItem = (rec) => ((_detail && _detail.items) || []).find((i) => keyOf(i) === rec.key) || null;
const modulesOf = (ou) => (_detail && _detail.modules && _detail.modules[ou]) || [];

/** The daily pass (d2l-sync.js calls it after its own sync; it also starts
 *  itself when StudyOS opens). */
export async function auto(o = {}) {
  const d = D();
  if (!d || !d.on() || _busy || !B().getTasks) return { skipped: 'not ready' };
  const host = o.host || d.host();
  const ous = d.mappedOus();
  if (!host || !ous.length) return { skipped: 'no courses' };
  let lastPass = 0;
  try { lastPass = +localStorage.getItem(PASS_KEY) || 0; } catch (e) {}
  if (!o.force && !o.host && Date.now() - lastPass < PASS_EVERY) return { skipped: 'ran recently' };
  if (!takeLock()) return { skipped: 'another tab' };
  try { localStorage.setItem(PASS_KEY, String(Date.now())); } catch (e) {}
  _busy = true;
  try {
    const doc = await load(true);
    if (!doc) return { skipped: 'offline' };
    const now = Date.now();
    let last = 0;
    try { last = +localStorage.getItem(LAST_KEY) || 0; } catch (e) {}
    const tasks = B().getTasks();
    const pending = Object.values(doc.items).some((rec) => wantsBuild(rec, taskFor(rec, tasks, rec.classId, d.titleKey), now));
    const daily = o.force || now - last > DETAIL_EVERY;
    let pushes = [];
    if (daily || pending) {
      const r = await readD2L(host, ous, o.ids, o.force && daily);
      if (!r || !r.ok) return { error: (r && (r.kind || r.error)) || 'no answer' };
      if (daily) { try { localStorage.setItem(LAST_KEY, String(Date.now())); } catch (e) {} }
      pushes = merge(doc, r, classOf, now);
    }
    const ticked = applyDone(doc, now);
    prune(doc, now);
    await save(doc);
    pushes.slice(0, 5).forEach(push);
    if (ticked) say('check', 'Brightspace', `${ticked} task${ticked === 1 ? '' : 's'} ticked: D2L shows ${ticked === 1 ? 'it' : 'them'} submitted.`);

    // Briefs, a few per pass, nearest first.
    const want = Object.values(doc.items)
      .filter((rec) => wantsBuild(rec, taskFor(rec, B().getTasks(), rec.classId, d.titleKey), Date.now()))
      .sort((a, b) => dueMs(a) - dueMs(b)).slice(0, MAX_BUILDS);
    let built = 0, notes = 0;
    for (const rec of want) {
      _building.add(rec.key);
      try {
        await build(rec, detailItem(rec), { host, modules: modulesOf(rec.ou) });
        built++;
        await save(doc);
        try { await folder(rec, { host }); await save(doc); } catch (e) { console.warn('[StudyOS] prep folder:', e && e.message); }
        say('check', 'Prep ready', `${rec.title}: open its task to see it.`);
      } catch (e) {
        await save(doc);
        console.warn('[StudyOS] prep not written:', e && e.message);
      } finally { _building.delete(rec.key); }
    }
    // One exam's notes per pass.
    const exam = Object.values(doc.items).find((rec) => isExam(rec) && rec.prep && rec.prep.md && !rec.prep.stale && !rec.notes &&
      dueMs(rec) > Date.now() && rec.submitted !== true);
    if (exam) {
      try { const n = await examNotes(exam, { modules: modulesOf(exam.ou) }); if (n && n.fileId) notes++; }
      catch (e) { exam.notes = { at: Date.now(), error: String((e && e.message) || e).slice(0, 200) }; }
      await save(doc);
    }
    return { items: Object.keys(doc.items).length, built, notes, ticked, pushes: pushes.length };
  } finally {
    _busy = false;
    dropLock();
  }
}

/** A task's D2L course and item: from _d2l (d2l-sync.js), else from the D2L
 *  link the import puts first in its notes, else the course its class maps to. */
export function d2lIdOf(task, map) {
  const k = (task && task._d2l) || {};
  let ou = k.ou || '', id = k.o || '';
  const hay = String((task && task.notes) || '');
  if (!id) {
    const m = /[?&]db=(\d+)/.exec(hay) || null;
    const q = /[?&]qi=(\d+)/.exec(hay);
    const tp = /\/discussions\/topics\/(\d+)/.exec(hay);
    id = m ? 'db' + m[1] : q ? 'qi' + q[1] : tp ? 'tp' + tp[1] : '';
  }
  if (!ou) {
    const o = /[?&]ou=(\d+)/.exec(hay) || /\/d2l\/le\/(?:content\/)?(\d+)\//.exec(hay);
    if (o) ou = o[1];
  }
  if (!ou && map && map.courses) {
    const hit = Object.keys(map.courses).find((c) => map.courses[c].classId === task.classId && map.courses[c].enabled);
    if (hit) ou = hit.replace(/^ou/, '');
  }
  return { ou, id };
}

/** "Make the prep now" / "Rebuild" for one task, from its popup. Reads D2L
 *  for that one item (any due date), then builds and makes the folder. */
export async function buildNow(task, { onStatus } = {}) {
  const d = D();
  if (!d || !d.on()) throw new Error('The prep is made on the PC with the StudyOS helper.');
  if (_busy) throw new Error('A prep is being written right now. Try again in a few minutes.');
  const { ou, id } = d2lIdOf(task, d.map());
  const host = d.host();
  if (!host) throw new Error('Open Brightspace in StudyOS once on this PC first.');
  _busy = true;
  try {
    const doc = await load(true);
    if (!doc) throw new Error('StudyOS could not reach the cloud. Try again in a moment.');
    let rec = recForTask(task);
    const status = (t) => { try { onStatus && onStatus(t); } catch (e) {} };
    status('Reading the item in Brightspace…');
    const ous = ou ? [ou] : d.mappedOus();
    const ids = rec ? [rec.ou + ':' + rec.id] : (ou && id ? [ou + ':' + id] : []);
    const r = await readD2L(host, ous, ids, true);
    if (!r || !r.ok) throw new Error((r && r.error) || 'Brightspace did not answer.');
    merge(doc, r, classOf);
    rec = recForTask(task) || Object.values(doc.items).find((x) => taskFor(x, [task], task.classId, d.titleKey) === task);
    if (!rec) throw new Error('This task was not found among the course\'s graded items in Brightspace.');
    rec.taskId = task.id;
    if (rec.prep) rec.prep.stale = rec.prep.stale || 'rebuilt by hand';
    _building.add(rec.key);
    try {
      await build(rec, detailItem(rec), { host, modules: modulesOf(rec.ou), onStatus });
      await save(doc);
      status('Making the folder…');
      try { await folder(rec, { host }); } catch (e) { console.warn('[StudyOS] prep folder:', e && e.message); }
      await save(doc);
    } finally { _building.delete(rec.key); }
    return rec;
  } finally { _busy = false; }
}

export function current() { return _doc; }
export async function saveNow() { return _doc ? save(_doc) : false; }

/* Starts itself too: when StudyOS opens on the PC and when it comes back into
 * view, after d2l-sync.js has had its turn. auto() decides whether anything is due. */
let _kickTimer = 0;
function kick() {
  clearTimeout(_kickTimer);
  _kickTimer = setTimeout(() => { auto().catch((e) => console.warn('[StudyOS] prep pass failed:', e && e.message)); }, 45000);
}
if (typeof window !== 'undefined' && typeof document !== 'undefined' && window.addEventListener) {
  window.addEventListener('fb-sos-server-seen', kick, { once: true });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') kick(); });
  if (window._fbSosServerSeen && window._fbSosServerSeen()) kick();
}

export default { auto, buildNow, build, folder, openFolder, check, examNotes, load, current, saveNow, recForTask,
  parseBrief, stripCode, briefPrompt, checkPrompt, merge, prune, applyDone, wantsBuild, taskFor, fmtWhen, ago,
  isGraded, isExam, busy, building };
