/* ============================================================================
 * StudyOS — a self-contained popup sheet, and the toast
 * ============================================================================
 * Shared by the module scripts (the notes generator, the flashcard cleanup).
 * studyos.js closes its own popups by id (`_sosDismiss`); these are built on
 * demand and have none, so each sheet wires its own Escape and outside click.
 * The backdrop's look and "a drag that ends outside never closes" come from
 * A1's Shared/popups.js, loaded by studyos.html.
 * ------------------------------------------------------------------------- */

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/**
 * Open a sheet. Returns { overlay, body, footer, close }. `onClose` runs once,
 * however it closes (button, Escape, outside click), so a caller can stop
 * whatever it started.
 */
export function sheet(title, bodyHtml, { wide, onClose } = {}) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay sos-modal sos-ai-sheet';
  overlay.innerHTML = `
    <div class="modal"${wide ? ' style="max-width:680px;width:680px"' : ''} role="dialog" aria-label="${esc(title)}">
      <div class="modal-title">${esc(title)}</div>
      <div class="modal-scroll-body" data-body></div>
      <div class="modal-footer" data-footer></div>
    </div>`;
  overlay.querySelector('[data-body]').innerHTML = bodyHtml;

  let closed = false;
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const onBackdrop = (e) => { if (e.target === overlay) close(); };
  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey);
    overlay.removeEventListener('click', onBackdrop);
    overlay.classList.remove('open');
    setTimeout(() => overlay.remove(), 200);
    if (onClose) { try { onClose(); } catch (e) { console.warn('[sheet] onClose threw:', e); } }
  }
  overlay.addEventListener('click', onBackdrop);
  document.addEventListener('keydown', onKey);

  (document.getElementById('study-root') || document.body).appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('open'));
  return { overlay, close, body: overlay.querySelector('[data-body]'), footer: overlay.querySelector('[data-footer]') };
}

/** The app's notification, or the console when it is not up. */
export function toast(icon, title, body) {
  try { if (window.showNotif) return window.showNotif(icon, title, body); } catch (e) {}
  console.log(`[StudyOS] ${title}: ${body || ''}`);
  return null;
}

export { esc };
export default { sheet, toast, esc };
