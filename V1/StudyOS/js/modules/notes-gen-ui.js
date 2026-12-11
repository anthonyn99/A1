/* ============================================================================
 * StudyOS — "Generate notes" in a Documents module
 * ============================================================================
 * The module's bar: Generate notes → tick files → a popup with her prompt,
 * where the PDF goes and its title → one notes PDF in the module. The run
 * itself is notes-gen.js; this is only what she sees.
 *
 * Hooks, not imports (studyos.js is a classic script): boot.js points
 * window.sosDecorateDocModule and window.sosDecorateDocRow here.
 *
 * The prompt is remembered per Documents module (mod.notesGen, synced) and
 * as the last one used on this device. The note goes in the originating module unless she picks another.
 * ------------------------------------------------------------------------- */

import * as gen from './notes-gen.js';
import * as ai from './ai.js';
import * as prompts from './prompts.js';
import { sheet, toast, esc } from './sheet.js';
import { ensureStyle } from './study-style.js';

const PREFS = 'studyos_notes_prefs_v1';       // { promptId, targetId } last used here
const NEW = '__new__';
const CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

/* Per open module: which files are ticked, and whether ticking is on.
 * Keyed by module id; reset whenever the module is drawn afresh. */
const _sel = new Map();        // modId -> { on: bool, ids: Set }
const _running = new Set();    // modIds with a run in flight

const prefs = () => { try { return JSON.parse(localStorage.getItem(PREFS) || '{}') || {}; } catch (e) { return {}; } };
const savePrefs = (p) => { try { localStorage.setItem(PREFS, JSON.stringify(p)); } catch (e) {} };
const B = () => window._sosBridge || {};
const usable = (mod) => (mod.files || []).filter(gen.canUse);

// ── The bar above the file list ───────────────────────────────────────────
export function decorateModule(body, cls, mod, list) {
  ensureStyle();
  _sel.set(mod.id, { on: false, ids: new Set() });
  if (!usable(mod).length) return;
  const bar = document.createElement('div');
  bar.className = 'sng-bar';
  bar.id = 'sng-bar-' + mod.id;
  body.appendChild(bar);
  paintBar(bar, cls, mod, list);
}

function paintBar(bar, cls, mod, list) {
  const st = _sel.get(mod.id) || { on: false, ids: new Set() };
  list.classList.toggle('sng-selecting', st.on);
  const run = gen.lastRun();
  const cutShort = run && run.moduleId === mod.id && !_running.has(mod.id)
    && Date.now() - (run.startedAt || 0) < 6 * 3600e3;
  bar.innerHTML = '';
  if (cutShort) {
    const note = document.createElement('div');
    note.className = 'sng-cut';
    note.innerHTML = `<span>“${esc(run.title)}” stopped when the page reloaded.</span>`;
    const retry = btn('Retry', 'Run it again with the same files and prompt');
    const dismiss = btn('Dismiss');
    retry.onclick = () => {
      gen.forgetRun();
      const ids = new Set(run.fileIds || []);
      openSheet(cls, mod, (mod.files || []).filter((f) => ids.has(f.id)), { promptId: run.promptId, targetId: run.targetId, title: run.title }, () => paintBar(bar, cls, mod, list));
    };
    dismiss.onclick = () => { gen.forgetRun(); paintBar(bar, cls, mod, list); };
    note.append(retry, dismiss);
    bar.appendChild(note);
  }
  const row = document.createElement('div');
  row.className = 'sng-row';
  if (_running.has(mod.id)) {
    row.innerHTML = '<span class="sng-hint">Writing notes… you can keep working; they open here when ready.</span>';
  } else if (!st.on) {
    const go = btn('Generate notes', 'Pick PDFs in this module and turn them into one note');
    go.onclick = () => { st.on = true; paintBar(bar, cls, mod, list); };
    row.append(go);
    const hint = document.createElement('span');
    hint.className = 'sng-hint';
    hint.textContent = 'Pick files, then get one note from your prompt.';
    row.append(hint);
  } else {
    const n = st.ids.size, all = usable(mod);
    const count = document.createElement('span');
    count.className = 'sng-count';
    count.textContent = n ? `${n} selected` : 'Tick the files to use';
    const pickAll = btn(n === all.length ? 'Clear' : 'Select all');
    pickAll.onclick = () => {
      if (n === all.length) st.ids.clear(); else all.forEach((f) => st.ids.add(f.id));
      repaintChecks(list, st);
      paintBar(bar, cls, mod, list);
    };
    const cancel = btn('Cancel');
    cancel.onclick = () => { st.on = false; st.ids.clear(); repaintChecks(list, st); paintBar(bar, cls, mod, list); };
    const make = btn('Generate notes', 'Send the ticked files and your prompt');
    make.classList.add('sng-go');
    make.disabled = !n;
    make.onclick = () => {
      const files = (mod.files || []).filter((f) => st.ids.has(f.id));
      if (files.length) openSheet(cls, mod, files, {}, () => paintBar(bar, cls, mod, list));
    };
    row.append(count, pickAll, cancel, make);
  }
  bar.appendChild(row);
}

function btn(label, title) {
  const b = typeof window._sosRowActionBtn === 'function' ? window._sosRowActionBtn(label, title) : document.createElement('button');
  if (!b.textContent) b.textContent = label;
  b.type = 'button';
  b.classList.add('sng-btn');
  return b;
}

// ── A checkbox on each readable file row ──────────────────────────────────
export function decorateRow(item, cls, mod, f) {
  if (!gen.canUse(f)) return;
  const st = _sel.get(mod.id);
  if (!st) return;
  const box = document.createElement('button');
  box.type = 'button';
  box.className = 'sng-check';
  box.dataset.fileId = f.id;
  box.setAttribute('role', 'checkbox');
  box.setAttribute('aria-label', 'Use ' + (f.name || 'this file'));
  box.innerHTML = CHECK;
  paintCheck(box, st.ids.has(f.id));
  item.insertBefore(box, item.firstChild);
  // While ticking, a click on the row ticks it instead of opening the file.
  // A generated notes PDF opens in StudyOS, with its videos beside it.
  const open = f.generated && window.sosNoteVideos
    ? () => window.sosNoteVideos.openViewer(cls, mod, f)
    : item.onclick;
  item.onclick = (e) => {
    if (!st.on) return open && open.call(item, e);
    if (e && e.target && e.target.closest && e.target.closest('button:not(.sng-check), a')) return;
    if (st.ids.has(f.id)) st.ids.delete(f.id); else st.ids.add(f.id);
    paintCheck(box, st.ids.has(f.id));
    const bar = document.getElementById('sng-bar-' + mod.id);
    const list = item.parentElement;
    if (bar && list) paintBar(bar, cls, mod, list);
  };
  box.onclick = (e) => { e.stopPropagation(); if (!st.on) { st.on = true; } item.onclick(e); };
}

function paintCheck(box, on) {
  box.classList.toggle('on', on);
  box.setAttribute('aria-checked', on ? 'true' : 'false');
}
function repaintChecks(list, st) {
  list.querySelectorAll('.sng-check').forEach((b) => paintCheck(b, st.ids.has(b.dataset.fileId)));
}

// ── The popup ─────────────────────────────────────────────────────────────
function docModules(cls) { return (cls.modules || []).filter((m) => m.type === 'documents'); }
function promptsModule(cls) { return (cls.modules || []).find((m) => m.type === 'prompts'); }

function openSheet(cls, mod, files, preset, onDone) {
  ensureStyle();
  const p = prefs();
  const saved = mod.notesGen || {};
  const list = prompts.forClass(cls.id);
  const pick = [preset.promptId, saved.promptId, p.promptId].find((id) => id && list.some((x) => x.id === id))
    || (list[0] && list[0].id) || NEW;
  const nmods = docModules(cls);
  // The note goes in the module the request came from, unless she picks
  // another one here. Earlier choices are not carried over as the default;
  // only a Retry keeps the destination of the run it repeats.
  const others = nmods.filter((m) => m.id !== mod.id);
  const target = (preset.targetId && (preset.targetId === mod.id || others.some((m) => m.id === preset.targetId)) && preset.targetId) || mod.id;
  const a = ai.active();
  const who = a.id === 'orca' ? `${ai.servedName(ai.notesPick()) || 'ORCA'} through ORCA` : `${a.label}${a.model ? ' · ' + a.model : ''}`;
  const textOf = (id) => ((list.find((x) => x.id === id) || {}).text || '');

  const s = sheet('Generate notes', `
    <div class="sng">
      <div class="sng-lbl">${files.length === 1 ? 'File' : `${files.length} files, one note`}</div>
      <div class="sng-files">${files.map((f) => `<div class="sng-file">${esc(f.name || 'Document')}</div>`).join('')}</div>
      <label class="sng-lbl" for="sng-prompt">Prompt</label>
      <select id="sng-prompt">
        ${list.map((x) => `<option value="${esc(x.id)}"${x.id === pick ? ' selected' : ''}>${esc(x.name || 'Prompt')}</option>`).join('')}
        <option value="${NEW}"${pick === NEW ? ' selected' : ''}>New prompt…</option>
      </select>
      <textarea id="sng-text" rows="7" placeholder="Paste the prompt you use for notes. It is saved in this class, so next time it is already here.">${esc(pick === NEW ? '' : textOf(pick))}</textarea>
      <button type="button" class="sng-save" data-save role="checkbox"><span class="sng-check">${CHECK}</span><span>Save this prompt in the class’s prompts</span></button>
      <label class="sng-lbl" for="sng-target">Save the notes PDF in</label>
      <select id="sng-target">
        <option value="${esc(mod.id)}"${target === mod.id ? ' selected' : ''}>This module: ${esc(mod.name)}</option>
        ${others.map((m) => `<option value="${esc(m.id)}"${m.id === target ? ' selected' : ''}>${esc(m.name)}</option>`).join('')}
        <option value="${NEW}">New documents module…</option>
      </select>
      <input id="sng-newmod" type="text" placeholder="Name of the new module" value="Notes" hidden>
      <label class="sng-lbl" for="sng-title">Title</label>
      <input id="sng-title" type="text" value="${esc(preset.title || gen.defaultTitle(files))}">
      <div class="sng-who">Written by ${esc(who)}. Change it in AI settings.</div>
      <div class="sng-status" hidden></div>
    </div>`, { wide: true });

  const $ = (sel) => s.body.querySelector(sel);
  const promptSel = $('#sng-prompt'), text = $('#sng-text'), saveBtn = $('[data-save]');
  const targetSel = $('#sng-target'), newMod = $('#sng-newmod'), title = $('#sng-title'), status = $('.sng-status');
  let saveOn = pick === NEW;
  const paintSave = () => {
    const edited = promptSel.value === NEW || text.value.trim() !== textOf(promptSel.value).trim();
    saveBtn.hidden = !edited;
    saveBtn.classList.toggle('on', saveOn);
    saveBtn.setAttribute('aria-checked', saveOn ? 'true' : 'false');
    saveBtn.querySelector('.sng-check').classList.toggle('on', saveOn);
  };
  paintSave();
  promptSel.addEventListener('change', () => {
    text.value = promptSel.value === NEW ? '' : textOf(promptSel.value);
    saveOn = promptSel.value === NEW;
    paintSave();
    if (promptSel.value === NEW) text.focus();
  });
  text.addEventListener('input', paintSave);
  saveBtn.addEventListener('click', () => { saveOn = !saveOn; paintSave(); });
  targetSel.addEventListener('change', () => { newMod.hidden = targetSel.value !== NEW; if (!newMod.hidden) newMod.focus(); });

  s.footer.innerHTML = '<button class="btn" data-cancel type="button">Cancel</button><button class="btn primary" data-go type="button">Generate notes</button>';
  const go = s.footer.querySelector('[data-go]');
  s.footer.querySelector('[data-cancel]').onclick = () => s.close();
  const show = (msg, kind) => { status.hidden = !msg; status.textContent = msg || ''; status.className = 'sng-status' + (kind ? ' ' + kind : ''); };

  go.onclick = async () => {
    const promptText = text.value.trim();
    if (!promptText) { show('Write or paste a prompt first.', 'err'); text.focus(); return; }
    if (_running.has(mod.id)) { show('Notes for this module are already being written.', 'err'); return; }
    const b = B();
    // Her prompt: kept in the class (synced) when she asked, or when it is new.
    let promptId = promptSel.value === NEW ? '' : promptSel.value;
    if (!saveBtn.hidden && saveOn) {
      let pm = promptsModule(cls);
      const pmId = pm ? pm.id : (b.addModule && b.addModule(cls.id, 'Prompts', 'prompts'));
      const id = pmId && b.addPromptTo && b.addPromptTo(cls.id, pmId, promptText);
      if (id) promptId = id;
    } else if (!saveBtn.hidden) promptId = '';        // edited for this run only
    let targetId = targetSel.value;
    if (targetId === NEW) targetId = (b.addModule && b.addModule(cls.id, newMod.value.trim() || 'Notes', 'documents')) || '';
    if (b.setNotesPrefs) b.setNotesPrefs(cls.id, mod.id, { promptId, targetId: '' });
    savePrefs({ promptId });

    s.body.querySelectorAll('select, textarea, input, [data-save]').forEach((el) => { el.disabled = true; });
    go.disabled = true;
    go.textContent = 'Working…';
    _running.add(mod.id);
    if (onDone) onDone();
    try {
      const res = await gen.generate({
        cls, moduleId: mod.id, files, promptText, promptId, targetId, title: title.value,
        onStatus: (t) => show(t),
      });
      _running.delete(mod.id);
      const st = _sel.get(mod.id);
      if (st) { st.on = false; st.ids.clear(); }
      s.close();
      toast('check', 'Notes ready', `“${res.title}.pdf”, written by ${res.servedBy}${res.textOnly ? ' (from the PDFs’ text: no model free could read the files)' : ''}. Finding videos for it…`);
      if (res.moduleId !== mod.id && b.revealModule) b.revealModule(cls.id, res.moduleId);
      // Then the videos for it, in the background; opening the PDF shows them beside it.
      if (res.fileId && window.sosNoteVideos) window.sosNoteVideos.run({ classId: cls.id, modId: res.moduleId, fileId: res.fileId, text: res.markdown, context: cls.name }, false);
    } catch (e) {
      _running.delete(mod.id);
      const msg = (e && e.message) || String(e);
      if (s.overlay.isConnected) {
        show(msg, 'err');
        s.body.querySelectorAll('select, textarea, input, [data-save]').forEach((el) => { el.disabled = false; });
        go.disabled = false;
        go.textContent = 'Try again';
      } else toast('alert', 'Notes not written', msg);
    } finally {
      if (onDone) onDone();
    }
  };
  if (pick === NEW) setTimeout(() => text.focus(), 50);
  return s;
}

export default { decorateModule, decorateRow };
