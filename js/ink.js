// Drawing on pages: pens, a highlighter and an eraser over PDFs, comics and pictures.
// One annotation holds all strokes of a page: { type: 'ink', page, strokes: [{ c, w, m, p: [x, y, ...] }] }.
// Points are whole numbers with the page's width as 10000, so a drawing keeps its shape at any size.
import { $, uid } from './util.js';
import { icon } from './icons.js';
import { toast } from './ui.js';
import { state, setSettings, saveAnnotation, deleteAnnotation } from './store.js';

const PENS = [['black', '#17181c', 'Black'], ['red', '#d92b2b', 'Red'], ['blue', '#1f5fd6', 'Blue'], ['green', '#1b8a4b', 'Green'], ['marker', '#ffd636', 'Highlighter']];
const WIDTHS = [22, 40, 72];
const hex = (c) => (PENS.find((p) => p[0] === c) || PENS[0])[1];

// Points joined through their midpoints: smooth without extra data.
function path(p) {
  if (p.length < 4) return `M${p[0]} ${p[1]}l0.1 0`;
  let d = `M${p[0]} ${p[1]}`;
  for (let i = 2; i < p.length - 2; i += 2) d += `Q${p[i]} ${p[i + 1]} ${(p[i] + p[i + 2]) >> 1} ${(p[i + 1] + p[i + 3]) >> 1}`;
  return `${d}L${p[p.length - 2]} ${p[p.length - 1]}`;
}
const stroke = (s, i) => `<path data-s="${i}" class="${s.c === 'marker' ? 'mk' : `c-${PENS.some((p) => p[0] === s.c) ? s.c : 'black'}`}" d="${path(s.p)}" stroke="${hex(s.c)}" stroke-width="${Number(s.w) || WIDTHS[1]}"/>`;

export function paintInk(el, annotations) {
  const page = +el.dataset.page;
  const mine = annotations.find((a) => a.type === 'ink' && a.page === page);
  let svg = el.querySelector('.pv-draw');
  if (!mine?.strokes?.length) { if (svg) svg.innerHTML = ''; return svg; }
  svg ||= layer(el);
  svg.innerHTML = mine.strokes.map(stroke).join('');
  return svg;
}
function layer(el) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'pv-draw');
  svg.setAttribute('viewBox', `0 0 10000 ${Math.round((10000 * el.offsetHeight) / Math.max(1, el.offsetWidth))}`);
  el.insertBefore(svg, el.querySelector('.pv-pins'));
  return svg;
}

export function penBar(r) {
  const { penColor: c, penSize: z } = state.settings;
  return `<div class="pen-bar" role="toolbar" aria-label="Drawing tools">
    ${PENS.map(([id, h, name]) => `<button class="pen${!r.erasing && c === id ? ' on' : ''}${id === 'marker' ? ' mk' : ''}" data-pen="${id}" style="--pc:var(--ink-${id}, ${h})" aria-label="${name}" aria-pressed="${!r.erasing && c === id}"><i></i></button>`).join('')}
    <button class="tool pen-size" data-pen-size aria-label="Line thickness, ${['thin', 'medium', 'thick'][z]}"><i style="--ps:${[5, 9, 14][z]}px"></i></button>
    <button class="tool${r.erasing ? ' on' : ''}" data-pen-erase aria-pressed="${!!r.erasing}" aria-label="Eraser">${icon('eraser')}<span>Eraser</span></button>
    <button class="tool" data-pen-undo aria-label="Undo"${r.inkUndo?.length ? '' : ' disabled'}>${icon('undo')}<span>Undo</span></button>
    <button class="tool pen-done" data-pen-done aria-label="Done drawing">${icon('check')}<span>Done</span></button>
  </div>`;
}

export function penClick(r, e) {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.pen) { r.erasing = false; setSettings({ penColor: t.dataset.pen }); }
  else if ('penSize' in t.dataset) setSettings({ penSize: (state.settings.penSize + 1) % 3 });
  else if ('penErase' in t.dataset) r.erasing = !r.erasing;
  else if ('penUndo' in t.dataset) { undo(r); return; }
  else if ('penDone' in t.dataset) { r.erasing = false; r.setTool(null); return; }
  else return;
  r.renderToolbar();
}

function inkOf(r, page) { return r.anns.find((a) => a.type === 'ink' && a.page === page); }

async function put(r, page, strokes) {
  let a = inkOf(r, page);
  if (!strokes.length) {
    if (!a) return;
    r.anns.splice(r.anns.indexOf(a), 1);
    r.paintAnns();
    await deleteAnnotation(a.id);
    return;
  }
  if (!a) r.anns.push(a = { id: uid('a'), bookId: r.id, type: 'ink', page, order: page * 10, createdAt: Date.now() });
  a.strokes = strokes;
  r.paintAnns();
  await saveAnnotation({ ...a });
}
function remember(r, page) {
  (r.inkUndo ||= []).push([page, [...(inkOf(r, page)?.strokes || [])]]);
  if (r.inkUndo.length > 60) r.inkUndo.shift();
}
function undo(r) {
  const last = r.inkUndo?.pop();
  if (!last) return;
  if (!r.engine.visiblePages().includes(last[0])) r.engine.goTo({ page: last[0] });
  put(r, ...last);
  r.renderToolbar();
}

export function bindInk(r) {
  const st = r.stage;
  let live = null; // the stroke or rubbing-out in progress
  let pan = null;
  const fingers = new Map();
  const on = () => r.tool === 'draw';
  const pageAt = (x, y) => document.elementsFromPoint(x, y).find((n) => n.classList?.contains('pv-page'));
  const at = (el, e) => {
    const b = el.getBoundingClientRect(), k = 10000 / b.width;
    return [Math.round((e.clientX - b.left) * k), Math.round((e.clientY - b.top) * k)];
  };
  const drop = () => { live?.node?.remove(); if (live?.erase) r.paintAnns(); live = null; };

  st.addEventListener('pointerdown', (e) => {
    if (!on() || (e.pointerType === 'mouse' && e.button !== 0) || e.target.closest('.pin')) return;
    r.touch();
    // Once a stylus has been used, fingers move the page and a resting palm draws nothing.
    if (e.pointerType === 'pen') r.stylus = true;
    if (e.pointerType === 'touch') {
      fingers.set(e.pointerId, [e.clientX, e.clientY]);
      if (fingers.size > 1 || r.stylus) { if (live?.type === 'touch') drop(); pan = { x: e.clientX, y: e.clientY, id: e.pointerId }; return; }
    }
    const el = pageAt(e.clientX, e.clientY);
    if (!el || live) return;
    e.preventDefault();
    try { st.setPointerCapture(e.pointerId); } catch {}
    const page = +el.dataset.page;
    live = { id: e.pointerId, type: e.pointerType, el, page, erase: r.erasing || e.buttons === 32 };
    if (live.erase) { live.left = [...(inkOf(r, page)?.strokes || [])]; live.gone = 0; rub(e); return; }
    const c = state.settings.penColor;
    live.s = { c, w: WIDTHS[state.settings.penSize] * (c === 'marker' ? 6 : 1), p: at(el, e) };
    const svg = el.querySelector('.pv-draw') || layer(el);
    svg.insertAdjacentHTML('beforeend', stroke(live.s, -1));
    live.node = svg.lastElementChild;
  }, true);

  const rub = (e) => {
    // A quick rub skips over the page between two events, so the way between them is rubbed as well.
    const to = at(live.el, e), from = live.last || to;
    live.last = to;
    const steps = Math.min(60, Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / 100)) || 1;
    for (let k = 1; k <= steps; k++) rubAt(from[0] + ((to[0] - from[0]) * k) / steps, from[1] + ((to[1] - from[1]) * k) / steps);
  };
  const rubAt = (x, y) => {
    const keep = live.left.filter((s) => {
      const m = 130 + s.w / 2;
      for (let i = 0; i < s.p.length; i += 2) {
        const ax = s.p[i], ay = s.p[i + 1], bx = s.p[i + 2] ?? ax, by = s.p[i + 3] ?? ay;
        const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
        if (Math.hypot(ax + t * dx - x, ay + t * dy - y) < m) return false;
      }
      return true;
    });
    if (keep.length === live.left.length) return;
    live.left = keep;
    live.gone++;
    const svg = live.el.querySelector('.pv-draw');
    if (svg) svg.innerHTML = keep.map(stroke).join('');
  };

  st.addEventListener('pointermove', (e) => {
    if (!on()) return;
    if (pan && pan.id === e.pointerId) {
      st.scrollBy(pan.x - e.clientX, pan.y - e.clientY);
      pan.x = e.clientX; pan.y = e.clientY;
    }
    if (!live || live.id !== e.pointerId) return;
    if (live.erase) { rub(e); return; }
    const { p } = live.s;
    for (const ev of e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e]) {
      const [x, y] = at(live.el, ev);
      if (Math.hypot(x - p[p.length - 2], y - p[p.length - 1]) >= 14) p.push(x, y);
    }
    live.node.setAttribute('d', path(p));
  }, true);

  const end = (e) => {
    fingers.delete(e.pointerId);
    if (pan?.id === e.pointerId) pan = null;
    if (!live || live.id !== e.pointerId) return;
    const done = live;
    if (e.type === 'pointercancel') { drop(); return; }
    live = null;
    if (done.erase) { if (done.gone) { remember(r, done.page); put(r, done.page, done.left); r.renderToolbar(); } return; }
    remember(r, done.page);
    put(r, done.page, [...(inkOf(r, done.page)?.strokes || []), done.s]);
    r.renderToolbar();
  };
  st.addEventListener('pointerup', end, true);
  st.addEventListener('pointercancel', end, true);
}

export function startInk(r) {
  r.inkUndo = [];
  if (!localStorage.getItem('margin-ink-tip')) {
    localStorage.setItem('margin-ink-tip', '1');
    return toast('Draw with a finger, mouse or stylus. Two fingers zoom, and a two-finger swipe turns the page.', { duration: 6000 });
  }
  return null;
}
