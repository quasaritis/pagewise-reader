// Shared interface pieces: toasts with undo, sheets, small confirm dialogs.
import { esc, h, reducedMotion } from './util.js';
import { icon } from './icons.js';

/* ---------- toasts ---------- */
let toastHost;
export function toast(message, { action, onAction, duration = 3800, tone = '' } = {}) {
  toastHost ||= document.body.appendChild(h('<div class="toasts" role="status" aria-live="polite"></div>'));
  const el = h(`<div class="toast ${tone}"><span>${esc(message)}</span>${action ? `<button class="toast-act">${esc(action)}</button>` : ''}</div>`);
  toastHost.appendChild(el);
  let timer;
  const close = () => {
    clearTimeout(timer);
    el.classList.add('out');
    setTimeout(() => el.remove(), reducedMotion() ? 0 : 200);
  };
  const arm = () => { timer = setTimeout(close, duration); };
  el.addEventListener('pointerenter', () => clearTimeout(timer));
  el.addEventListener('pointerleave', arm);
  el.querySelector('.toast-act')?.addEventListener('click', () => { onAction?.(); close(); });
  arm();
  // Keep only the newest few.
  while (toastHost.children.length > 2) toastHost.firstElementChild.remove();
  return close;
}

/* ---------- the Back button (Android, browser) closes the top overlay first ---------- */
// Each open overlay (sheet, word card) owns one history entry, so Back closes it instead of leaving the page.
const overlays = [];
let backPending = null;
const popOnce = () => new Promise((resolve) => addEventListener('popstate', () => resolve(), { once: true }));
export function trackOverlay(close) {
  const o = { close, depth: null, closed: false };
  overlays.push(o);
  // If an earlier overlay is still taking its entry off history, wait for that first:
  // otherwise its Back would land on this new overlay and close it.
  const push = () => {
    if (o.closed) return;
    o.depth = (history.state?.ovDepth || 0) + 1;
    history.pushState({ ...(history.state || {}), ovDepth: o.depth }, '');
  };
  if (backPending) backPending.then(push); else push();
  // Call when the overlay closes by itself: drops its history entry.
  return () => {
    o.closed = true;
    const i = overlays.indexOf(o);
    if (i < 0) return;
    overlays.splice(i, 1);
    if (o.depth != null && history.state?.ovDepth === o.depth) {
      backPending = popOnce().finally(() => { backPending = null; });
      history.back();
    }
  };
}
addEventListener('popstate', () => {
  const d = history.state?.ovDepth || 0;
  for (const o of [...overlays].reverse()) {
    if (o.depth != null && o.depth > d) { overlays.splice(overlays.indexOf(o), 1); o.closed = true; o.close(); }
  }
});
// The page changed under the overlays (Back past them, or a link): close them, leave history alone.
export function forgetOverlays() {
  const list = overlays.splice(0);
  list.reverse().forEach((o) => o.close());
}
// Close every overlay and drop their history entries, then resolve. Run before navigating.
export async function dropOverlays() {
  if (backPending) await backPending;
  const list = overlays.splice(0);
  list.reverse().forEach((o) => o.close());
  const depth = history.state?.ovDepth || 0;
  if (depth) { const done = popOnce(); history.go(-depth); await done; }
}

/* ---------- sheets: bottom sheet on phones, centred card on wide screens ---------- */
const openSheets = [];
export function sheet({ title = '', body = '', className = '', onClose, wide = false } = {}) {
  const root = h(`<div class="sheet-wrap ${className}">
    <div class="sheet-scrim"></div>
    <section class="sheet${wide ? ' wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}" tabindex="-1">
      <div class="sheet-grip" aria-hidden="true"></div>
      <header class="sheet-head"><h2>${esc(title)}</h2><button class="icon-btn sheet-x" aria-label="Close">${icon('close')}</button></header>
      <div class="sheet-body"></div>
    </section>
  </div>`);
  const bodyEl = root.querySelector('.sheet-body');
  if (typeof body === 'string') bodyEl.innerHTML = body; else if (body) bodyEl.appendChild(body);
  document.body.appendChild(root);
  const panel = root.querySelector('.sheet');
  const prevFocus = document.activeElement;
  requestAnimationFrame(() => { root.classList.add('open'); panel.focus({ preventScroll: true }); });
  let closed = false;
  let release = null;
  const close = () => {
    if (closed) return;
    closed = true;
    release?.();
    root.classList.remove('open');
    root.classList.add('closing');
    const i = openSheets.indexOf(api);
    if (i >= 0) openSheets.splice(i, 1);
    setTimeout(() => root.remove(), reducedMotion() ? 0 : 220);
    onClose?.();
    prevFocus?.focus?.({ preventScroll: true });
  };
  root.querySelector('.sheet-scrim').addEventListener('click', close);
  root.querySelector('.sheet-x').addEventListener('click', close);
  dragToDismiss(panel, close);
  const api = { root, body: bodyEl, panel, close };
  openSheets.push(api);
  release = trackOverlay(close);
  return api;
}
export const closeTopSheet = () => { const s = openSheets[openSheets.length - 1]; if (s) { s.close(); return true; } return false; };

// Flick a bottom sheet down to close it.
function dragToDismiss(panel, close) {
  const grip = panel.querySelector('.sheet-grip');
  const head = panel.querySelector('.sheet-head');
  let y0 = null, t0 = 0, dy = 0, id = null, dragging = false;
  const down = (e) => {
    if (matchMedia('(min-width: 760px)').matches || id !== null) return;
    if (e.target.closest('button, a, input, select, textarea')) return; // a tap on the close button stays a tap
    id = e.pointerId; y0 = e.clientY; t0 = performance.now(); dy = 0; dragging = false;
  };
  const move = (e) => {
    if (e.pointerId !== id) return;
    dy = e.clientY - y0;
    if (!dragging) {
      if (Math.abs(dy) < 6) return;
      dragging = true;
      panel.setPointerCapture(e.pointerId);
      panel.style.transition = 'none';
    }
    const d = dy < 0 ? dy * 0.2 : dy;
    panel.style.transform = `translateY(${d}px)`;
  };
  const up = (e) => {
    if (e.pointerId !== id) return;
    id = null;
    if (!dragging) return;
    dragging = false;
    panel.style.transition = '';
    const v = dy / Math.max(1, performance.now() - t0);
    if (dy > 120 || v > 0.5) { panel.style.transform = 'translateY(100%)'; close(); } else panel.style.transform = '';
  };
  for (const el of [grip, head]) el.addEventListener('pointerdown', down);
  panel.addEventListener('pointermove', move);
  panel.addEventListener('pointerup', up);
  panel.addEventListener('pointercancel', up);
}

/* ---------- confirm and prompt, built into the page ---------- */
export function confirmBox({ title, text = '', confirm = 'Confirm', cancel = 'Cancel', danger = false }) {
  return new Promise((resolve) => {
    const s = sheet({ title, className: 'confirm', onClose: () => resolve(false), body: `<p class="muted">${esc(text)}</p><div class="row-end"><button class="btn ghost" data-a="no">${esc(cancel)}</button><button class="btn ${danger ? 'danger' : 'solid'}" data-a="yes">${esc(confirm)}</button></div>` });
    s.body.addEventListener('click', (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (!a) return;
      resolve(a === 'yes');
      s.close();
    });
    setTimeout(() => s.body.querySelector('[data-a="yes"]')?.focus(), 60);
  });
}

export function promptBox({ title, label = '', value = '', placeholder = '', multiline = false, confirm = 'Save', extra = '' }) {
  return new Promise((resolve) => {
    let done = false;
    const field = multiline
      ? `<textarea id="prompt-field" rows="6" placeholder="${esc(placeholder)}">${esc(value)}</textarea>`
      : `<input id="prompt-field" value="${esc(value)}" placeholder="${esc(placeholder)}" autocomplete="off">`;
    const s = sheet({ title, className: 'prompt', onClose: () => { if (!done) resolve(null); }, body: `${extra}<label class="field"><span>${esc(label)}</span>${field}</label><div class="row-end"><button class="btn ghost" data-a="no">Cancel</button><button class="btn solid" data-a="yes">${esc(confirm)}</button></div>` });
    const f = s.body.querySelector('#prompt-field');
    setTimeout(() => { f.focus(); if (!multiline) f.select(); }, 80);
    const finish = (ok) => { done = true; resolve(ok ? f.value : null); s.close(); };
    s.body.addEventListener('click', (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a) finish(a === 'yes');
    });
    f.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (!multiline || e.metaKey || e.ctrlKey)) { e.preventDefault(); finish(true); }
    });
  });
}

/* ---------- position a floating card next to a rectangle ---------- */
export function placeNear(el, box, { gap = 10, prefer = 'above' } = {}) {
  el.style.visibility = 'hidden';
  el.style.left = '0px';
  el.style.top = '0px';
  const w = el.offsetWidth, hgt = el.offsetHeight;
  const vw = innerWidth, vh = innerHeight;
  const cx = (box.left + box.right) / 2;
  let left = Math.min(Math.max(8, cx - w / 2), vw - w - 8);
  let top = prefer === 'above' ? box.top - hgt - gap : box.bottom + gap;
  let below = prefer !== 'above';
  if (top < 8 + (window.visualViewport?.offsetTop || 0)) { top = box.bottom + gap; below = true; }
  if (top + hgt > vh - 8) { top = Math.max(8, box.top - hgt - gap); below = false; }
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  el.style.setProperty('--origin-x', `${Math.min(w - 12, Math.max(12, cx - left))}px`);
  el.dataset.side = below ? 'below' : 'above';
  el.style.visibility = '';
}
