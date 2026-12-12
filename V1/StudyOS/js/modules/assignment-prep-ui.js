/* ============================================================================
 * StudyOS — Assignment prep, what she sees
 * ============================================================================
 * One line at the top of a D2L task's edit popup ("Prep ready, Thursday,
 * December 10, 1:48 PM, 2d ago" + Open prep), and the Prep popup: the brief,
 * the draft check, and outlined buttons for Open folder, Check my draft,
 * Rebuild and Open in D2L. Nothing new in the sidebar or the nav.
 *
 * The run itself is assignment-prep.js. Hooks, not imports (studyos.js is a
 * classic script): boot.js points window.sosDecorateTaskModal here.
 * ------------------------------------------------------------------------- */

import * as ap from './assignment-prep.js';
import { renderMarkdown } from './md.js';
import { sheet, toast, esc } from './sheet.js';

const B = () => window._sosBridge || {};
const D = () => window.sosD2LBridge || null;
const pc = () => !!(D() && D().on());
const classById = (id) => (B().getClasses ? B().getClasses() : []).find((c) => c.id === id) || null;
const taskById = (id) => (B().getTasks ? B().getTasks() : []).find((t) => t.id === id) || null;
const when = (ms) => `${ap.fmtWhen(ms)}, ${ap.ago(ms)}`;

const CSS = `
.aprep-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; border: 1px solid var(--border2);
  border-radius: 10px; padding: 10px 12px; margin: 0 0 14px; font-size: 13px; color: var(--text2); }
.aprep-row span { flex: 1; min-width: 180px; line-height: 1.45; }
.aprep-row b { color: var(--text); font-weight: 600; }
.aprep { display: flex; flex-direction: column; gap: 12px; }
.aprep-meta { font-size: 12.5px; color: var(--text3); line-height: 1.5; }
.aprep-meta b { color: var(--text2); font-weight: 600; }
.aprep-note { font-size: 12.5px; line-height: 1.5; color: var(--text2); border: 1px solid var(--border); border-radius: 8px; padding: 8px 11px; }
.aprep-note.warn { border-color: #F0B3CB; }
.aprep-card { border: 1px solid var(--border2); border-radius: 10px; padding: 12px 14px; font-size: 13.5px; line-height: 1.6; color: var(--text);
  overflow-wrap: anywhere; }
.aprep-card h3, .aprep-card h4 { font-size: 11px; font-weight: 800; letter-spacing: 1.2px; text-transform: uppercase; color: var(--text2);
  margin: 14px 0 6px; }
.aprep-card h3:first-child, .aprep-card h4:first-child { margin-top: 0; }
.aprep-card ul, .aprep-card ol { margin: 4px 0 8px; padding-left: 20px; }
.aprep-card p { margin: 4px 0 8px; }
.aprep-card pre { background: var(--bg3); border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; overflow-x: auto; font-size: 12.5px; }
.aprep-lbl { font-size: 10.5px; font-weight: 800; color: var(--text2); letter-spacing: 1.2px; text-transform: uppercase; }
.aprep-status { font-size: 13px; line-height: 1.5; color: var(--text2); border: 1px solid var(--border); border-radius: 8px; padding: 9px 11px; }
.aprep-status.err { color: var(--rose, #F2AFAF); border-color: rgba(242, 175, 175, .4); }
/* The brief scrolls; the title and the buttons stay in view. */
.sos-ai-sheet.aprep-sheet .modal { display: flex; flex-direction: column; overflow: hidden; }
.sos-ai-sheet.aprep-sheet .modal-scroll-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; }
.sos-ai-sheet.aprep-sheet .modal-footer { flex: none; margin-top: 16px; }
.aprep-foot { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; }
.aprep-foot .btn:disabled { opacity: .45; cursor: default; }
`;
function ensureStyle() {
  if (document.getElementById('aprep-style')) return;
  const st = document.createElement('style');
  st.id = 'aprep-style';
  st.textContent = CSS;
  document.head.appendChild(st);
}

function button(label, title) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn';
  b.textContent = label;
  if (title) b.title = title;
  return b;
}

// ── The line in the task's edit popup ─────────────────────────────────────
let _rowFor = '';

/** studyos.js calls this whenever the task popup opens (null = a new task). */
export async function decorateTaskModal(task) {
  ensureStyle();
  const modal = document.getElementById('modal-add-task');
  const body = modal && modal.querySelector('.modal-scroll-body');
  const old = document.getElementById('aprep-row');
  if (old) old.remove();
  _rowFor = task ? task.id : '';
  if (!body || !task || !task._d2l || !ap.isGraded({ title: task.name })) return;
  const row = document.createElement('div');
  row.id = 'aprep-row';
  row.className = 'aprep-row';
  row.innerHTML = '<span>Checking for a prep…</span>';
  body.insertBefore(row, body.firstChild);
  await ap.load(false).catch(() => null);
  if (!ap.current()) await ap.load(true).catch(() => null);
  if (_rowFor !== task.id || !row.isConnected) return;     // another task opened meanwhile
  paintRow(row, task);
}

function paintRow(row, task) {
  const rec = ap.recForTask(task);
  const text = row.querySelector('span') || row.appendChild(document.createElement('span'));
  row.querySelectorAll('button').forEach((b) => b.remove());
  if (rec && ap.building(rec.key)) {
    text.textContent = 'Writing the prep for this item…';
    return;
  }
  if (rec && rec.prep && rec.prep.md) {
    text.innerHTML = `<b>Prep ready</b>, ${esc(when(rec.prep.at))}` +
      (rec.prep.stale ? `. Changed on D2L since: ${esc(rec.prep.stale)}.` : '');
    const open = button('Open prep', 'The brief, your folder and the draft check');
    open.onclick = () => openPrep(task.id);
    row.appendChild(open);
    return;
  }
  if (rec && rec.prep && rec.prep.error && rec.prep.failedAt) {
    text.textContent = `The prep could not be written (${rec.prep.error}). It tries again tomorrow.`;
  } else {
    text.textContent = pc()
      ? 'Prep: it is made by itself when this is due within a week.'
      : 'Prep: it is made by itself on your PC when this is due within a week.';
  }
  if (pc()) {
    const make = button('Make prep now', 'Reads this item in Brightspace and writes its brief (uses one Claude message)');
    make.onclick = () => openPrep(task.id, { make: true });
    row.appendChild(make);
  }
}

// ── The Prep popup ────────────────────────────────────────────────────────
function cleanBrief(md) {
  // A checklist's "[ ]" boxes read as clutter in the popup: plain bullets.
  return String(md || '').replace(/^(\s*[-*]\s+)\[[ xX]?\]\s*/gm, '$1');
}

function metaLine(rec, cls) {
  const bits = [];
  if (cls) bits.push(esc(cls.name));
  bits.push('Due <b>' + esc(when(ap.dueMs(rec))) + '</b>');
  if (rec.points) bits.push(esc(rec.points) + ' points');
  if (rec.submitted === true) bits.push('<b>Submitted</b> on D2L');
  else if (rec.submitted === false) bits.push('Not submitted on D2L yet');
  return bits.join(' · ');
}

export async function openPrep(taskId, { make } = {}) {
  ensureStyle();
  const task = taskById(taskId);
  if (!task) return;
  const cls = classById(task.classId);
  const s = sheet(task.name, '<div class="aprep"><div class="aprep-status">Loading…</div></div>', {
    wide: true, onClose: () => { window.removeEventListener('sos-aprep-updated', onUpdate); },
  });
  s.overlay.classList.add('aprep-sheet');
  const root = s.body.querySelector('.aprep');
  let working = false;
  const onUpdate = () => { if (!working) paint(); };
  window.addEventListener('sos-aprep-updated', onUpdate);

  const status = (msg, kind) => {
    let el = root.querySelector('[data-status]');
    if (!el) { el = document.createElement('div'); el.dataset.status = '1'; root.appendChild(el); }
    el.className = 'aprep-status' + (kind ? ' ' + kind : '');
    el.hidden = !msg;
    el.textContent = msg || '';
  };

  async function run(fn, label) {
    if (working) return;
    working = true;
    s.footer.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    status(label);
    try { await fn((t) => status(t)); working = false; paint(); }
    catch (e) { working = false; paint(); status((e && e.message) || String(e), 'err'); }
  }

  function paint() {
    const rec = ap.recForTask(task);
    root.innerHTML = '';
    s.footer.innerHTML = '';
    if (!rec || !rec.prep || !rec.prep.md) {
      root.innerHTML = `<div class="aprep-note">${pc()
        ? 'No prep for this item yet. Make prep now reads it in Brightspace, writes its brief (one Claude message) and makes its folder in Documents\\StudyOS.'
        : 'No prep for this item yet. It is made on your PC, by itself, when the item is due within a week.'}</div>`;
      footer(rec);
      return;
    }
    const p = rec.prep;
    root.insertAdjacentHTML('beforeend', `<div class="aprep-meta">${metaLine(rec, cls)}</div>`);
    if (p.stale) root.insertAdjacentHTML('beforeend', `<div class="aprep-note warn">Changed on D2L since this was written: ${esc(p.stale)}. Rebuild to update it${pc() ? '' : ' (on your PC)'}.</div>`);
    if (!p.files || !p.files.length) {
      root.insertAdjacentHTML('beforeend', '<div class="aprep-note">No instructor file was found for this item in Brightspace, so the prep works from its title, module and announcements.</div>');
    }
    root.insertAdjacentHTML('beforeend', `<div class="aprep-card">${renderMarkdown(cleanBrief(p.md), { keepHeadings: false })}</div>`);
    root.insertAdjacentHTML('beforeend', `<div class="aprep-meta">Written ${esc(when(p.at))}${p.servedBy ? ' by ' + esc(p.servedBy) : ''}${p.files && p.files.length ? ', from ' + esc(p.files.join(', ')) : ''}.${rec.folder ? ' Folder: ' + esc(rec.folder) : ''}</div>`);
    if (rec.notes) {
      const n = rec.notes;
      const mod = cls && (cls.modules || []).find((m) => m.id === n.moduleId);
      root.insertAdjacentHTML('beforeend', `<div class="aprep-note">${n.fileId
        ? `Exam notes from ${esc(n.count)} file${n.count === 1 ? '' : 's'} are in ${esc(mod ? mod.name : 'the class')}.`
        : n.error ? 'Exam notes could not be written: ' + esc(n.error) : 'Exam notes: ' + esc(n.skipped || 'not needed') + '.'}</div>`);
    }
    if (rec.check && rec.check.md) {
      root.insertAdjacentHTML('beforeend', `<div class="aprep-lbl">Draft check, ${esc(when(rec.check.at))}</div>`);
      root.insertAdjacentHTML('beforeend', `<div class="aprep-card">${renderMarkdown(rec.check.md, { keepHeadings: false })}</div>`);
    }
    footer(rec);
  }

  function footer(rec) {
    const btns = [];
    if (pc()) {
      if (rec && rec.prep && rec.prep.md) {
        const open = button('Open folder', 'Your folder for this item, in VS Code');
        // The record is looked up again on click: a load since the paint replaces it.
        open.onclick = () => run(async () => { await ap.openFolder(ap.recForTask(task) || rec, 'code'); await ap.saveNow(); }, 'Opening the folder…');
        const chk = button('Check my draft', 'Reads your work in the folder and checks it against the checklist (uses one Claude message)');
        chk.onclick = () => run((say) => ap.check(ap.recForTask(task) || rec, { onStatus: say }), 'Reading your draft…');
        chk.disabled = !rec.folder;
        if (!rec.folder) chk.title = 'Open the folder and work in it first';
        btns.push(open, chk);
      }
      const make = button(rec && rec.prep && rec.prep.md ? 'Rebuild' : 'Make prep now',
        'Reads this item in Brightspace again and rewrites its brief (uses one Claude message)');
      make.onclick = () => run((say) => ap.buildNow(task, { onStatus: say }), 'Reading the item in Brightspace…');
      btns.push(make);
    }
    if (rec && rec.url) {
      const d2l = button('Open in D2L');
      d2l.onclick = () => { window.open(rec.url, '_blank', 'noopener'); };
      btns.push(d2l);
    }
    const close = button('Close');
    close.onclick = () => s.close();
    btns.push(close);
    const wrap = document.createElement('div');
    wrap.className = 'aprep-foot';
    wrap.append(...btns);
    s.footer.appendChild(wrap);
  }

  await ap.load(true).catch(() => null);
  if (!s.overlay.isConnected) return;
  paint();
  if (make) {
    const rec = ap.recForTask(task);
    if (!(rec && rec.prep && rec.prep.md && !rec.prep.stale)) {
      run(async (say) => {
        await ap.buildNow(task, { onStatus: say });
        toast('check', 'Prep ready', task.name);
      }, 'Reading the item in Brightspace…');
    }
  }
}

export default { decorateTaskModal, openPrep };
