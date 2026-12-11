/* ============================================================================
 * StudyOS — notes from a module's PDFs (the run, no UI)
 * ============================================================================
 * Veda used to download each PDF, upload it to a Claude chat and paste the
 * same prompt every time. This does that from the module: the selected files
 * (Word and PowerPoint become PDFs on the bridge, as everywhere) and her
 * prompt go to the AI in ONE ask — through ORCA, Claude in the browser by
 * default (ai.notesPick) — and the answer is ONE note, saved as a PDF in the
 * module the files are in (notes-pdf.js), unless she picks another Documents
 * module. Nothing is downloaded.
 *
 * Every run is a new PDF: an older one is never replaced or deleted without
 * her (the key below is kept on the file as generated.key). A run cut short by a
 * reload is remembered, so the page can offer Retry instead of silently
 * sending again (which would spend another message).
 * ------------------------------------------------------------------------- */

import * as ai from './ai.js';
import * as pipeline from './pipeline.js';
import * as prompts from './prompts.js';
import { makePdf } from './notes-pdf.js';

/** Files the AI can read: PDFs, Word and PowerPoint. */
export const canUse = (f) => !!f && pipeline.isBreakable(f) && !!(f.fileId || f.id || f.storageUrl);

/** The set of files and the prompt text a note was made from (generated.key). */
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
 * Generate one note from `files` with `promptText`, filed as a PDF in Documents
 * module `targetId` (default: `moduleId`, the one the files are in).
 * @param {object} o  { cls, moduleId, files, promptText, promptId, targetId, title, onStatus(text), makePdf? }
 * @returns {Promise<{ moduleId, fileId, markdown, title, servedBy, textOnly }>}
 */
export async function generate(o) {
  const { cls, files, promptText } = o;
  const say = (t) => { try { o.onStatus && o.onStatus(t); } catch (e) {} };
  if (!cls || !cls.id) throw new Error('No class.');
  if (!files || !files.length) throw new Error('Pick at least one file.');
  if (!String(promptText || '').trim()) throw new Error('Write or pick a prompt first.');
  const B = window._sosBridge;
  if (!B || typeof B.addFiles !== 'function') throw new Error('StudyOS is still loading — try again in a moment.');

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

    // The note is a PDF in the module, beside the files it came from.
    say('Making the PDF…');
    const file = await (o.makePdf || makePdf)({ title, markdown: r.text, sources: files.map((f) => f.name || ''), className: cls.name || '' });
    say('Saving the PDF…');
    const runId = 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const targetId = o.targetId || o.moduleId;
    const added = await B.addFiles(cls.id, targetId, [file], {
      quiet: true,
      extra: () => ({ generated: {
        runId, key, sourceFiles: files.map((f) => f.name || ''),
        promptId: o.promptId || '', promptVersion: ai.hash(promptText),
        provider: r.provider || '', model: r.model || '', servedBy: r.servedBy || '',
        textOnly: !!r.textOnly, at: Date.now(),
      } }),
    });
    if (!added) throw new Error('The notes were written but the PDF could not be saved on this device. Try again.');
    const target = (cls.modules || []).find((m) => m.id === targetId);
    const saved = target && (target.files || []).find((f) => f.generated && f.generated.runId === runId);
    forgetRun();
    return { moduleId: targetId, fileId: saved ? saved.id : '', markdown: r.text, title,
      servedBy: r.servedBy ? ai.servedName(r.servedBy) : (r.model || r.provider), textOnly: !!r.textOnly };
  } catch (e) {
    forgetRun();                      // it failed in this tab: nothing left running to retry later
    throw e;
  }
}

export default { canUse, runKey, defaultTitle, generate, lastRun, forgetRun };
