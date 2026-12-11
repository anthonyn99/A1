/* ============================================================================
 * StudyOS — notes from a module's PDFs (the run, no UI)
 * ============================================================================
 * Veda used to download each PDF, upload it to a Claude chat and paste the
 * same prompt every time. This does that from the module: the selected files
 * (Word and PowerPoint become PDFs on the bridge, as everywhere) and her
 * prompt go to the AI in ONE ask — through ORCA, Claude in the browser by
 * default (ai.notesPick) — and the answer is ONE note, a page in a Notes
 * module. Nothing is downloaded.
 *
 * Re-running the same files with the same prompt replaces that note (the
 * key below); a different set or prompt is a new note. A run cut short by a
 * reload is remembered, so the page can offer Retry instead of silently
 * sending again (which would spend another message).
 * ------------------------------------------------------------------------- */

import * as ai from './ai.js';
import * as pipeline from './pipeline.js';
import * as prompts from './prompts.js';
import { renderMarkdown } from './md.js';

/** Files the AI can read: PDFs, Word and PowerPoint. */
export const canUse = (f) => !!f && pipeline.isBreakable(f) && !!(f.fileId || f.id || f.storageUrl);

/** One note per set of files and prompt text: the dedup key Notebook uses. */
export function runKey(fileIds, promptText) {
  return 'notes_' + ai.hash([...(fileIds || [])].sort().join('|') + '\n' + String(promptText || '')).slice(1);
}

const baseName = (f) => String((f && f.name) || 'Document').replace(/\.[A-Za-z0-9]{2,5}$/, '');

export function defaultTitle(files) {
  const list = files || [];
  if (!list.length) return 'Notes';
  return `Notes: ${baseName(list[0])}${list.length > 1 ? ` (+${list.length - 1})` : ''}`;
}

// ── The last run, so a reload mid-run can offer Retry ─────────────────────
const RUN_KEY = 'studyos_notes_run_v1';
export function lastRun() {
  try { return JSON.parse(localStorage.getItem(RUN_KEY) || 'null'); } catch (e) { return null; }
}
function rememberRun(run) {
  try { if (run) localStorage.setItem(RUN_KEY, JSON.stringify(run)); else localStorage.removeItem(RUN_KEY); }
  catch (e) { /* storage full: Retry is a nicety, the run itself goes on */ }
}
export const forgetRun = () => rememberRun(null);

/**
 * Generate one note from `files` with `promptText`, filed in `targetId`.
 * @param {object} o  { cls, moduleId, files, promptText, promptId, targetId, title, onStatus(text) }
 * @returns {Promise<{ moduleId, pageId, title, servedBy, textOnly }>}
 */
export async function generate(o) {
  const { cls, files, promptText } = o;
  const say = (t) => { try { o.onStatus && o.onStatus(t); } catch (e) {} };
  if (!cls || !cls.id) throw new Error('No class.');
  if (!files || !files.length) throw new Error('Pick at least one file.');
  if (!String(promptText || '').trim()) throw new Error('Write or pick a prompt first.');
  const B = window._sosBridge;
  if (!B || typeof B.addGeneratedNote !== 'function') throw new Error('StudyOS is still loading — try again in a moment.');

  const key = runKey(files.map((f) => f.id), promptText);
  const title = String(o.title || '').trim() || defaultTitle(files);
  rememberRun({ classId: cls.id, moduleId: o.moduleId, fileIds: files.map((f) => f.id),
    promptId: o.promptId || '', targetId: o.targetId || '', title, startedAt: Date.now() });

  try {
    const pdfs = [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      say(files.length > 1 ? `Reading ${f.name} (${i + 1} of ${files.length})…` : `Reading ${f.name}…`);
      const b64 = await pipeline.pdfOf(f);
      if (!b64) throw new Error(`Could not read ${f.name} on this device.`);
      pdfs.push({ b64, name: baseName(f) + '.pdf', size: Math.floor(b64.length * 3 / 4) });
    }

    const a = ai.active();
    const who = a.id === 'orca' ? ai.servedName(ai.notesPick()) || 'ORCA' : a.label;
    say(`Sending ${pdfs.length === 1 ? 'the PDF' : `${pdfs.length} PDFs`} to ${who}. Writing the notes takes a few minutes…`);
    const r = await ai.generateText({
      prompt: prompts.interpolate(promptText, { cls }), pdfs, key,
      onWait: (w) => say(w
        ? `${who} is busy. Waiting until ${new Date(w.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}, then trying again…`
        : `Writing the notes…`),
    });

    say('Saving the note…');
    const res = B.addGeneratedNote({
      classId: cls.id, moduleId: o.targetId || '', title,
      body: r.text, html: renderMarkdown(r.text, { keepHeadings: true }),
      meta: {
        sourceFileId: key,
        sourceFiles: files.map((f) => f.name || ''),
        promptId: o.promptId || '', promptVersion: ai.hash(promptText),
        provider: r.provider, model: r.model, servedBy: r.servedBy || '',
        textOnly: !!r.textOnly, generatedAt: Date.now(),
      },
    });
    if (!res) throw new Error('The note could not be filed in this class.');
    let pageId = '';
    if (res.saved && typeof res.saved.then === 'function') {
      const page = await res.saved;
      if (page === null) throw new Error('The note was written but could not be saved. Try again.');
      pageId = (page && page.id) || '';
    }
    forgetRun();
    return { moduleId: res.moduleId, pageId, title, servedBy: r.servedBy ? ai.servedName(r.servedBy) : (r.model || r.provider), textOnly: !!r.textOnly };
  } catch (e) {
    forgetRun();                      // it failed in this tab: nothing left running to retry later
    throw e;
  }
}

export default { canUse, runKey, defaultTitle, generate, lastRun, forgetRun };
