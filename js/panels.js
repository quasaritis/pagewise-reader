// Comics one panel at a time: finds the panels on a page by the gaps between them and moves a camera from one to the next.
import { h, clamp, reducedMotion } from './util.js';
import { icon } from './icons.js';
import { toast, trackOverlay } from './ui.js';
import { pagePicture } from './pagepic.js';

// Returns panels as shares of the page, in reading order: [{ x, y, w, h }].
export function findPanels(src, rtl = false) {
  const W = 480, H = clamp(Math.round((W * src.height) / src.width), 60, 1600);
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, W, H);
  const d = g.getImageData(0, 0, W, H).data;
  const whole = [{ x: 0, y: 0, w: 1, h: 1 }];

  // The gap colour is whatever most of the page's edge is; a page printed to its edges has none.
  const edge = [];
  const px = (x, y) => (y * W + x) * 4;
  for (let x = 0; x < W; x += 2) edge.push(px(x, 1), px(x, H - 2));
  for (let y = 0; y < H; y += 2) edge.push(px(1, y), px(W - 2, y));
  const mid = (k) => edge.map((e) => d[e + k]).sort((a, b) => a - b)[edge.length >> 1];
  const bg = [mid(0), mid(1), mid(2)];
  const far = (k) => Math.abs(d[k] - bg[0]) + Math.abs(d[k + 1] - bg[1]) + Math.abs(d[k + 2] - bg[2]);
  if (edge.filter((e) => far(e) < 70).length < edge.length * 0.55) return whole;
  const ink = new Uint8Array(W * H);
  for (let i = 0; i < ink.length; i++) ink[i] = far(i * 4) >= 70 ? 1 : 0;

  // Straight gaps first: split into rows, rows into columns, and again inside each piece.
  const bands = (r, across) => {
    const [from, to] = across ? [r.y, r.y + r.h] : [r.x, r.x + r.w];
    const out = [];
    let start = -1, gap = 0;
    for (let i = from; i <= to; i++) {
      let n = 0;
      if (i < to) {
        if (across) for (let x = r.x; x < r.x + r.w && n < 2; x++) n += ink[i * W + x];
        else for (let y = r.y; y < r.y + r.h && n < 2; y++) n += ink[y * W + i];
      }
      if (n >= 2) { if (start < 0) start = i; gap = 0; continue; }
      gap++;
      if (start >= 0 && (gap >= 3 || i === to)) { out.push([start, i - gap + 1]); start = -1; }
    }
    return out.filter(([a, b]) => b - a > 2);
  };
  const cut = (r, depth) => {
    const rows = bands(r, true);
    if (!rows.length) return [];
    if (rows.length > 1 && depth < 7) return rows.flatMap(([a, b]) => cut({ x: r.x, y: a, w: r.w, h: b - a }, depth + 1));
    r = { ...r, y: rows[0][0], h: rows[rows.length - 1][1] - rows[0][0] };
    const cols = bands(r, false);
    if (!cols.length) return [];
    if (cols.length > 1 && depth < 7) return (rtl ? cols.reverse() : cols).flatMap(([a, b]) => cut({ x: a, y: r.y, w: b - a, h: r.h }, depth + 1));
    return [{ ...r, x: cols[0][0], w: cols[cols.length - 1][1] - cols[0][0] }];
  };
  const big = (r) => r.w * r.h > W * H * 0.018 && r.w > W * 0.08 && r.h > H * 0.035;
  let list = cut({ x: 0, y: 0, w: W, h: H }, 0).filter(big);
  if (list.length < 2) { const more = islands(ink, W, H, rtl).filter(big); if (more.length > list.length) list = more; }
  // Many scraps mean the art has no frames; the whole page reads better than crumbs.
  const covered = list.reduce((s, r) => s + r.w * r.h, 0) / (W * H);
  if (!list.length || list.length > 16 || covered < 0.3) return whole;
  const pad = 3;
  return list.map((r) => {
    const x = Math.max(0, r.x - pad), y = Math.max(0, r.y - pad);
    return { x: x / W, y: y / H, w: Math.min(W, r.x + r.w + pad) / W - x / W, h: Math.min(H, r.y + r.h + pad) / H - y / H };
  });
}

// Slanted gaps: pour the gap colour in from the page's edge; what stays dry are the panels.
function islands(ink, W, H, rtl) {
  const seen = new Uint8Array(W * H), stack = [];
  const push = (i) => { if (!seen[i] && !ink[i]) { seen[i] = 1; stack.push(i); } };
  const around = (i, f) => { const x = i % W; if (x) f(i - 1); if (x < W - 1) f(i + 1); if (i >= W) f(i - W); if (i < W * (H - 1)) f(i + W); };
  for (let x = 0; x < W; x++) { push(x); push(W * (H - 1) + x); }
  for (let y = 0; y < H; y++) { push(y * W); push(y * W + W - 1); }
  while (stack.length) around(stack.pop(), push);
  const out = [];
  for (let s = 0; s < seen.length; s++) {
    if (seen[s]) continue;
    let l = W, r = 0, t = H, b = 0;
    seen[s] = 1; stack.push(s);
    while (stack.length) {
      const i = stack.pop(), x = i % W, y = (i / W) | 0;
      if (x < l) l = x; if (x > r) r = x; if (y < t) t = y; if (y > b) b = y;
      around(i, (j) => { if (!seen[j]) { seen[j] = 1; stack.push(j); } });
    }
    if ((r - l) * (b - t) > W * H * 0.01) out.push({ x: l, y: t, w: r - l + 1, h: b - t + 1 });
  }
  // Rows from top to bottom; inside a row, in reading direction.
  out.sort((a, b) => a.y - b.y);
  const rows = [];
  for (const p of out) {
    const row = rows.find((q) => Math.min(q[0].y + q[0].h, p.y + p.h) - Math.max(q[0].y, p.y) > Math.min(q[0].h, p.h) * 0.5);
    if (row) row.push(p); else rows.push([p]);
  }
  return rows.flatMap((q) => q.sort((a, b) => (rtl ? b.x + b.w - a.x - a.w : a.x - b.x)));
}

export async function panelView(r) {
  const e = r.engine, doc = r.doc, rtl = !!e.rtl;
  const el = h(`<section class="panels" role="dialog" aria-label="Panel by panel" tabindex="-1">
    <div class="pn-stage"><div class="pn-cam"></div></div>
    <footer><button class="icon-btn" data-pn="prev" aria-label="Previous panel">${icon('back')}</button><button class="pn-label" data-pn="whole" aria-label="Show the whole page"></button><button class="icon-btn pn-next" data-pn="next" aria-label="Next panel">${icon('back')}</button><button class="icon-btn" data-pn="close" aria-label="Back to the page">${icon('close')}</button></footer>
  </section>`);
  r.el.appendChild(el);
  const stage = el.querySelector('.pn-stage'), cam = el.querySelector('.pn-cam'), label = el.querySelector('.pn-label');
  const cache = new Map();
  let page = e.visiblePages()[0], at = 0, whole = false, closed = false, busy = false, cur = null;

  const load = (i) => {
    if (i < 0 || i >= e.count) return null;
    if (!cache.has(i)) {
      cache.set(i, pagePicture(doc, i, 2200).then((pic) => ({ pic, panels: findPanels(pic, rtl) })));
      for (const k of cache.keys()) if (Math.abs(k - i) > 2) cache.delete(k);
    }
    return cache.get(i);
  };
  const place = (glide) => {
    if (!cur) return;
    const { pic, panels } = cur;
    const p = whole ? { x: 0, y: 0, w: 1, h: 1 } : panels[at];
    const W = stage.clientWidth, H = stage.clientHeight, pad = Math.min(W, H) < 500 ? 10 : 26;
    const k = Math.min((W - pad * 2) / (p.w * pic.width), (H - pad * 2) / (p.h * pic.height), 3);
    cam.classList.toggle('still', !glide || reducedMotion());
    cam.style.width = `${pic.width}px`; cam.style.height = `${pic.height}px`;
    cam.style.transform = `translate(${W / 2 - (p.x + p.w / 2) * pic.width * k}px, ${H / 2 - (p.y + p.h / 2) * pic.height * k}px) scale(${k})`;
    cam.lastElementChild.style.clipPath = `inset(${p.y * 100}% ${(1 - p.x - p.w) * 100}% ${(1 - p.y - p.h) * 100}% ${p.x * 100}%)`;
    label.innerHTML = `<strong>${whole ? 'Whole page' : panels.length > 1 ? `Panel ${at + 1} of ${panels.length}` : 'Full-page panel'}</strong><span>Page ${page + 1} of ${e.count}</span>`;
  };
  const open = async (i, last) => {
    busy = true;
    try {
      const got = await load(i);
      if (closed) return;
      page = i;
      cur = got;
      at = last ? got.panels.length - 1 : 0;
      whole = false;
      const dim = document.createElement('canvas');
      dim.width = got.pic.width; dim.height = got.pic.height;
      dim.getContext('2d').drawImage(got.pic, 0, 0);
      dim.className = 'pn-dim';
      cam.replaceChildren(dim, got.pic);
      place(false);
      setTimeout(() => { if (!closed) load(page + 1); }, 60);
    } catch { if (!closed) toast('That page could not be opened.', { tone: 'error' }); } finally { busy = false; }
  };
  const go = async (d) => {
    if (busy || !cur) return;
    r.touch();
    if (whole) { whole = false; place(true); return; }
    if (cur.panels[at + d]) { at += d; place(true); return; }
    if (page + d < 0) return;
    if (page + d >= e.count) { toast('That was the last panel.'); close(); return; }
    r.session.pages += d > 0 ? 1 : 0;
    await open(page + d, d < 0);
  };
  const flip = () => { if (cur) { whole = !whole; place(true); } };
  const close = () => {
    if (closed) return;
    closed = true;
    release();
    ro.disconnect();
    el.remove();
    r.speed = null;
    if (!r.closed && !e.visiblePages().includes(page)) e.goTo({ page });
  };
  const release = trackOverlay(close);
  const ro = new ResizeObserver(() => place(false));
  ro.observe(stage);

  let down = null;
  stage.addEventListener('pointerdown', (ev) => { down = { x: ev.clientX, y: ev.clientY }; });
  stage.addEventListener('pointerup', (ev) => {
    if (!down) return;
    const dx = ev.clientX - down.x, dy = ev.clientY - down.y;
    down = null;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) { go((dx < 0) !== rtl ? 1 : -1); return; }
    if (Math.hypot(dx, dy) > 14) return;
    const f = ev.clientX / stage.clientWidth;
    if (f > 0.36 && f < 0.64) flip(); else go((f >= 0.64) !== rtl ? 1 : -1);
  });
  el.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const a = ev.target.closest('[data-pn]')?.dataset.pn;
    if (a) ({ prev: () => go(rtl ? 1 : -1), next: () => go(rtl ? -1 : 1), whole: flip, close })[a]();
  });
  let lastWheel = 0;
  stage.addEventListener('wheel', (ev) => {
    ev.preventDefault(); ev.stopPropagation();
    const now = performance.now();
    if (now - lastWheel < 380 || Math.abs(ev.deltaY) < 12) return;
    lastWheel = now;
    go(ev.deltaY > 0 ? 1 : -1);
  }, { passive: false });
  r.speed = {
    close,
    key: (ev) => {
      const k = { ArrowRight: () => go(rtl ? -1 : 1), ArrowLeft: () => go(rtl ? 1 : -1), ' ': () => go(ev.shiftKey ? -1 : 1), ArrowDown: () => go(1), ArrowUp: () => go(-1), PageDown: () => go(1), PageUp: () => go(-1), Enter: flip, Escape: close }[ev.key];
      if (k) { ev.preventDefault(); k(); }
    },
  };
  el.focus({ preventScroll: true });
  await open(page, false);
}
