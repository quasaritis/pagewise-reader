// Paper to book: photograph pages, straighten and clean them, and read them like any other book.
import { h, clamp, isTouch } from './util.js';
import { icon } from './icons.js';
import { toast, trackOverlay, promptBox, confirmBox } from './ui.js';

const MAX = 2000;

export function scanPages(onDone) {
  const el = h(`<section class="scan" role="dialog" aria-label="Scan pages" tabindex="-1">
    <header><button class="icon-btn" data-s="close" aria-label="Close the scanner">${icon('close')}</button><strong></strong><button class="btn sm scan-done" data-s="done" hidden></button></header>
    <div class="scan-stage"><video playsinline muted autoplay></video><p class="scan-msg" hidden></p><div class="scan-crop" hidden><canvas></canvas><svg><path/></svg>${[0, 1, 2, 3].map((i) => `<i data-c="${i}" role="slider" tabindex="0" aria-label="${['Top left', 'Top right', 'Bottom right', 'Bottom left'][i]} corner"></i>`).join('')}</div></div>
    <footer class="scan-cam"><label class="btn ghost sm">${icon('upload')}Photos<input type="file" accept="image/*" multiple hidden></label><button class="scan-shot" data-s="shot" aria-label="Take the picture"></button><span class="scan-last"></span></footer>
    <footer class="scan-edit" hidden><button class="btn ghost sm" data-s="again">Discard</button><button class="icon-btn" data-s="turn" aria-label="Turn a quarter">${icon('refresh')}</button><button class="btn ghost sm" data-s="look"></button><button class="btn marker" data-s="keep">${icon('check')}Keep page</button></footer>
  </section>`);
  document.body.appendChild(el);
  const $ = (q) => el.querySelector(q);
  const video = $('video'), msg = $('.scan-msg'), crop = $('.scan-crop'), view = $('.scan-crop canvas');
  const pages = [], queue = [];
  let stream = null, closed = false, src = null, corners = null, clean = true, busy = false;

  const title = () => { $('strong').textContent = src ? 'Drag the corners to the page' : pages.length ? `${pages.length} ${pages.length === 1 ? 'page' : 'pages'} ready` : 'Lay the page flat, in good light'; };
  const chrome = () => {
    crop.hidden = !src;
    $('.scan-cam').hidden = !!src;
    $('.scan-edit').hidden = !src;
    video.hidden = !!src || !stream;
    msg.hidden = !!src || !!stream || !msg.textContent;
    const done = $('.scan-done');
    done.hidden = !!src || !pages.length;
    done.textContent = 'Make the book';
    $('[data-s="look"]').textContent = clean ? 'Look: clean' : 'Look: colour';
    $('.scan-shot').disabled = !stream;
    title();
  };

  const camera = async () => {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } }, audio: false });
      if (closed) { s.getTracks().forEach((t) => t.stop()); return; }
      stream = s;
      video.srcObject = s;
      await video.play().catch(() => {});
    } catch (e) {
      msg.textContent = e?.name === 'NotAllowedError' ? 'The camera is blocked for Margin. Allow it in your browser’s site settings, or pick photos you have already taken.' : 'No camera was found here. Pick photos of the pages instead.';
    }
    if (!closed) chrome();
  };

  const edit = (canvas) => { src = canvas; corners = findPage(canvas); clean = true; chrome(); lay(); };
  // Fit the photo on screen and put the corners over it.
  const lay = () => {
    if (!src) return;
    const box = $('.scan-stage').getBoundingClientRect(), k = Math.min((box.width - 44) / src.width, (box.height - 44) / src.height);
    crop.style.width = `${src.width * k}px`; crop.style.height = `${src.height * k}px`;
    view.width = Math.round(src.width * k * Math.min(2, devicePixelRatio)); view.height = Math.round(src.height * k * Math.min(2, devicePixelRatio));
    view.getContext('2d').drawImage(src, 0, 0, view.width, view.height);
    marks();
  };
  const marks = () => {
    const w = crop.clientWidth, t = crop.clientHeight;
    $('.scan-crop svg').setAttribute('viewBox', `0 0 ${w} ${t}`);
    const pts = corners.map(([x, y]) => `${x * w} ${y * t}`);
    $('.scan-crop path').setAttribute('d', `M0 0H${w}V${t}H0ZM${pts.join('L')}Z`);
    corners.forEach(([x, y], i) => { $(`[data-c="${i}"]`).style.transform = `translate(${x * w}px, ${y * t}px)`; });
  };
  const next = async () => {
    src = null;
    const f = queue.shift();
    if (f) { try { edit(await photo(f)); return; } catch { toast(`${f.name} could not be opened.`, { tone: 'error' }); return next(); } }
    chrome();
  };
  const keep = async () => {
    if (busy) return;
    busy = true;
    el.classList.add('working');
    await new Promise((r) => setTimeout(r, 30));
    try {
      const out = straighten(src, corners);
      if (clean) whiten(out);
      const blob = await new Promise((r) => out.toBlob(r, 'image/jpeg', 0.86));
      pages.push(blob);
      const img = new Image();
      img.src = URL.createObjectURL(blob);
      img.alt = `Page ${pages.length}`;
      img.onload = () => URL.revokeObjectURL(img.src);
      $('.scan-last').replaceChildren(img);
    } catch { toast('That page could not be straightened. Move the corners and try again.', { tone: 'error' }); busy = false; el.classList.remove('working'); return; }
    busy = false;
    el.classList.remove('working');
    next();
  };
  const finish = async () => {
    const day = new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    const name = await promptBox({ title: 'Name this book', label: 'Title', value: `Scan ${day}`, confirm: 'Add to library' });
    if (name == null) return;
    const files = pages.map((b, i) => new File([b], `${String(i + 1).padStart(4, '0')}.jpg`, { type: 'image/jpeg' }));
    close(true);
    onDone(files, name.trim() || `Scan ${day}`);
  };
  const close = async (sure = false) => {
    if (closed) return;
    if (sure !== true && pages.length && el.isConnected && !el.dataset.gone) {
      const ok = await confirmBox({ title: 'Leave the scanner?', text: `${pages.length === 1 ? 'The page' : `All ${pages.length} pages`} you scanned will be lost.`, confirm: 'Leave', cancel: 'Stay', danger: true });
      if (!ok) return;
    }
    closed = true;
    release();
    stream?.getTracks().forEach((t) => t.stop());
    removeEventListener('resize', lay);
    document.removeEventListener('keydown', key, true);
    el.remove();
  };
  const key = (e) => { if (e.key === 'Escape' && !document.querySelector('.sheet-wrap')) { e.preventDefault(); e.stopPropagation(); if (src) next(); else close(); } };
  // Back on a phone: with pages waiting, ask first and stay in place meanwhile.
  let release;
  const track = () => { release = trackOverlay(() => { if (closed) return; if (!pages.length) close(true); else { track(); close(); } }); };
  track();

  el.addEventListener('click', (e) => {
    const a = e.target.closest('[data-s]')?.dataset.s;
    if (!a || busy) return;
    if (a === 'close') close();
    if (a === 'shot') {
      const k = Math.min(1, 2600 / Math.max(video.videoWidth, video.videoHeight)), c = document.createElement('canvas');
      c.width = video.videoWidth * k; c.height = video.videoHeight * k;
      if (!c.width) return;
      c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
      edit(c);
    }
    if (a === 'again') next();
    if (a === 'turn') {
      const c = document.createElement('canvas');
      c.width = src.height; c.height = src.width;
      const g = c.getContext('2d');
      g.translate(c.width, 0); g.rotate(Math.PI / 2); g.drawImage(src, 0, 0);
      const t = corners.map(([x, y]) => [1 - y, x]);
      src = c; corners = [t[3], t[0], t[1], t[2]];
      lay();
    }
    if (a === 'look') { clean = !clean; chrome(); }
    if (a === 'keep') keep();
    if (a === 'done') finish();
  });
  $('input').addEventListener('change', (e) => { queue.push(...e.target.files); e.target.value = ''; if (!src) next(); });
  let held = null;
  crop.addEventListener('pointerdown', (e) => {
    const b = crop.getBoundingClientRect(), x = (e.clientX - b.left) / b.width, y = (e.clientY - b.top) / b.height;
    // Whichever corner is nearest, so a finger does not have to cover it.
    const d = corners.map((c) => Math.hypot((c[0] - x) * b.width, (c[1] - y) * b.height)), i = d.indexOf(Math.min(...d));
    if (d[i] > (isTouch() ? 90 : 60)) return;
    held = { i, dx: corners[i][0] - x, dy: corners[i][1] - y };
    crop.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  crop.addEventListener('pointermove', (e) => {
    if (!held) return;
    const b = crop.getBoundingClientRect();
    corners[held.i] = [clamp((e.clientX - b.left) / b.width + held.dx, 0, 1), clamp((e.clientY - b.top) / b.height + held.dy, 0, 1)];
    marks();
  });
  crop.addEventListener('keydown', (e) => {
    const i = e.target.dataset?.c, m = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (i == null || !m) return;
    e.preventDefault();
    corners[i] = [clamp(corners[i][0] + m[0] * 0.005, 0, 1), clamp(corners[i][1] + m[1] * 0.005, 0, 1)];
    marks();
  });
  for (const t of ['pointerup', 'pointercancel']) crop.addEventListener(t, () => { held = null; });
  addEventListener('resize', lay);
  document.addEventListener('keydown', key, true);
  chrome();
  el.focus({ preventScroll: true });
  camera();
}

async function photo(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = Math.min(1, 2600 / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  return c;
}

// The sheet of paper: the biggest bright area in the photo, and its four corners (from top left, clockwise).
export function findPage(src) {
  const frame = [[0.06, 0.05], [0.94, 0.05], [0.94, 0.95], [0.06, 0.95]];
  const k = 240 / Math.max(src.width, src.height), W = Math.max(8, Math.round(src.width * k)), H = Math.max(8, Math.round(src.height * k));
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.filter = 'blur(1.5px)';
  g.drawImage(src, 0, 0, W, H);
  const d = g.getImageData(0, 0, W, H).data, lum = new Uint8Array(W * H), hist = new Array(256).fill(0);
  for (let i = 0; i < lum.length; i++) { lum[i] = d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11; hist[lum[i]]++; }
  // Otsu: the brightness that best parts paper from table.
  let sum = 0, best = 0, cut = 128, wB = 0, sB = 0;
  hist.forEach((n, v) => { sum += n * v; });
  for (let v = 0; v < 256; v++) {
    wB += hist[v];
    const wF = lum.length - wB;
    if (!wB || !wF) continue;
    sB += v * hist[v];
    const m = wB * wF * (sB / wB - (sum - sB) / wF) ** 2;
    if (m > best) { best = m; cut = v; }
  }
  const seen = new Uint8Array(W * H);
  let top = null;
  for (let s = 0; s < lum.length; s++) {
    if (seen[s] || lum[s] <= cut) continue;
    const stack = [s], q = [[1e9, 0], [-1e9, 0], [-1e9, 0], [1e9, 0]];
    let n = 0;
    seen[s] = 1;
    while (stack.length) {
      const i = stack.pop(), x = i % W, y = (i / W) | 0;
      n++;
      if (x + y < q[0][0]) q[0] = [x + y, i];
      if (x - y > q[1][0]) q[1] = [x - y, i];
      if (x + y > q[2][0]) q[2] = [x + y, i];
      if (x - y < q[3][0]) q[3] = [x - y, i];
      for (const j of [x && i - 1, x < W - 1 && i + 1, i >= W && i - W, i < W * (H - 1) && i + W]) if (j !== false && j >= 0 && !seen[j] && lum[j] > cut) { seen[j] = 1; stack.push(j); }
    }
    if (!top || n > top.n) top = { n, q };
  }
  if (!top) return frame;
  const pts = top.q.map(([, i]) => [((i % W) + 0.5) / W, (((i / W) | 0) + 0.5) / H]);
  let area = 0;
  pts.forEach(([x, y], i) => { const [a, b] = pts[(i + 1) % 4]; area += x * b - a * y; });
  area = Math.abs(area) / 2;
  // Too small, nearly the whole photo, or not a filled four-sided shape: let the person set the corners.
  if (area < 0.18 || area > 0.985 || top.n / (W * H) < area * 0.72) return frame;
  return pts;
}

// Pull the four corners out to a flat rectangle.
export function straighten(src, corners) {
  const P = corners.map(([x, y]) => [x * src.width, y * src.height]);
  const len = (a, b) => Math.hypot(P[a][0] - P[b][0], P[a][1] - P[b][1]);
  let w = Math.max(len(0, 1), len(3, 2)), t = Math.max(len(0, 3), len(1, 2));
  if (w < 40 || t < 40) throw new Error('too small');
  const k = Math.min(1, MAX / Math.max(w, t));
  w = Math.round(w * k); t = Math.round(t * k);
  // Unit square to the four corners: x = (a u + b v + c) / (g u + h v + 1).
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = P;
  const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2, sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3;
  const den = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(den) < 1) throw new Error('flat');
  const g = (sx * dy2 - dx2 * sy) / den, hh = (dx1 * sy - sx * dy1) / den;
  const a = x1 - x0 + g * x1, b = x3 - x0 + hh * x3, d = y1 - y0 + g * y1, e = y3 - y0 + hh * y3;
  const W = src.width, H = src.height, from = src.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
  const out = document.createElement('canvas');
  out.width = w; out.height = t;
  const ctx = out.getContext('2d', { willReadFrequently: true }), img = ctx.createImageData(w, t), to = img.data;
  for (let y = 0, o = 0; y < t; y++) for (let x = 0; x < w; x++, o += 4) {
    const u = (x + 0.5) / w, v = (y + 0.5) / t, z = g * u + hh * v + 1;
    const fx = clamp((a * u + b * v + x0) / z - 0.5, 0, W - 1.001), fy = clamp((d * u + e * v + y0) / z - 0.5, 0, H - 1.001);
    const ix = fx | 0, iy = fy | 0, px = fx - ix, py = fy - iy, i = (iy * W + ix) * 4;
    for (let n = 0; n < 3; n++) to[o + n] = (from[i + n] * (1 - px) + from[i + 4 + n] * px) * (1 - py) + (from[i + W * 4 + n] * (1 - px) + from[i + W * 4 + 4 + n] * px) * py;
    to[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

// Paper back to white: divide each spot by the brightness of the paper around it, so shadows go and print stays dark.
export function whiten(c) {
  const w = 48, t = Math.max(8, Math.round((48 * c.height) / c.width)), s = document.createElement('canvas');
  const ctx = c.getContext('2d', { willReadFrequently: true }), img = ctx.getImageData(0, 0, c.width, c.height), d = img.data;
  // Paper brightness per cell: a high value among its pixels, so print does not count.
  const cell = new Float32Array(w * t * 3);
  for (let y = 0; y < t; y++) for (let x = 0; x < w; x++) {
    const x0 = Math.floor((x * c.width) / w), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * c.width) / w)), y0 = Math.floor((y * c.height) / t), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * c.height) / t));
    const v = [[], [], []];
    for (let j = y0; j < y1; j += 3) for (let i = x0; i < x1; i += 3) { const o = (j * c.width + i) * 4; for (let n = 0; n < 3; n++) v[n].push(d[o + n]); }
    for (let n = 0; n < 3; n++) { v[n].sort((a, b) => a - b); cell[(y * w + x) * 3 + n] = v[n][Math.floor(v[n].length * 0.85)]; }
  }
  s.width = w; s.height = t;
  const small = s.getContext('2d', { willReadFrequently: true }), si = small.createImageData(w, t);
  for (let y = 0; y < t; y++) for (let x = 0; x < w; x++) for (let n = 0; n < 4; n++) {
    let m = 255;
    // The brightest neighbour bridges cells that are all print or picture.
    if (n < 3) { m = 0; for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) m = Math.max(m, cell[(clamp(y + j, 0, t - 1) * w + clamp(x + i, 0, w - 1)) * 3 + n]); }
    si.data[(y * w + x) * 4 + n] = Math.max(40, m);
  }
  small.putImageData(si, 0, 0);
  const l = document.createElement('canvas');
  l.width = c.width; l.height = c.height;
  const lc = l.getContext('2d', { willReadFrequently: true });
  lc.imageSmoothingQuality = 'high';
  lc.drawImage(s, 0, 0, c.width, c.height);
  const p = lc.getImageData(0, 0, c.width, c.height).data;
  for (let i = 0; i < d.length; i += 4) for (let n = 0; n < 3; n++) d[i + n] = clamp(((d[i + n] / p[i + n]) - 0.18) * 330, 0, 255);
  ctx.putImageData(img, 0, 0);
}
