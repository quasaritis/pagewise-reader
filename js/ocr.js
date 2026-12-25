// Text out of pictures: scans, photographed pages, comics. Runs on this device; no page is sent anywhere.
// Found words are kept per book as { page: [[lineTop, lineHeight, newParagraph, [[word, left, width], ...]], ...] }, places as shares of the page.
import { $, esc, copyText, loadScript } from './util.js';
import { icon } from './icons.js';
import { sheet, toast } from './ui.js';
import { db } from './db.js';
import { state, setSettings } from './store.js';
import { pagePicture } from './pagepic.js';
import { translateSheet } from './translate.js';

const HERE = new URL('../ocr/', import.meta.url).href;
const LANGS = [['eng', 'English'], ['hin', 'Hindi'], ['eng+hin', 'Both']];
const key = (id) => `ocr:${id}`;

const lineText = (l) => l[3].map((w) => w[0]).join(' ');
export const ocrText = (lines) => lines.map((l, i) => (l[2] && i ? '\n' : '') + lineText(l)).join('\n');

// Give an opened book the words found in its pictures earlier.
export async function joinText(doc, id) {
  if (doc.kind !== 'paged') return;
  doc.ocr = (await db.kvGet(key(id))) || {};
  const own = doc.text.bind(doc);
  doc.ownText = own;
  doc.text = async (i) => { const t = await own(i); return t.trim() || !doc.ocr[i] ? t : ocrText(doc.ocr[i]); };
}
export const hasText = (doc) => doc.kind === 'reflow' || doc.type === 'pdf' || Object.keys(doc.ocr || {}).length > 0;

// Invisible words over the picture, so selecting, meanings, highlights and listening work as in any book.
let ruler = null;
export function ocrLayer(lines, width, height) {
  const tl = document.createElement('div');
  tl.className = 'textLayer ocr';
  ruler ||= document.createElement('canvas').getContext('2d');
  for (const [top, high, , words] of lines) {
    const size = Math.max(4, (high * height) / 1.2);
    ruler.font = `${size}px sans-serif`;
    words.forEach(([w, x, wide], n) => {
      const next = words[n + 1], s = document.createElement('span');
      s.textContent = next ? `${w} ` : w;
      const room = (next ? Math.max(wide, next[1] - x) : wide) * width;
      s.style.cssText = `left:${x * width}px;top:${top * height}px;height:${high * height}px;line-height:${high * height}px;font:${size}px/${high * height}px sans-serif;transform:scaleX(${room / Math.max(1, ruler.measureText(s.textContent).width)})`;
      tl.appendChild(s);
    });
  }
  return tl;
}

/* ---------------- the engine ---------------- */
let engine = null, engineLang = '', report = () => {};
async function ready(lang) {
  if (engine && engineLang === lang) return engine;
  await stopEngine();
  await loadScript(`${HERE}tesseract.min.js`);
  const w = await window.Tesseract.createWorker(lang, 1, {
    workerPath: `${HERE}worker.min.js`, corePath: HERE, langPath: HERE.replace(/\/$/, ''), workerBlobURL: false, cacheMethod: 'none', gzip: true,
    logger: (m) => { if (m.status === 'recognizing text') report(m.progress); },
    errorHandler: () => {},
  });
  engine = w;
  engineLang = lang;
  return w;
}
export async function stopEngine() {
  const w = engine;
  engine = null;
  try { await w?.terminate(); } catch {}
}

const round = (v) => Math.round(v * 10000) / 10000;
async function readPage(doc, i, lang) {
  const pic = await pagePicture(doc, i, 1900, { upscale: true });
  const blob = await new Promise((r) => pic.toBlob(r, 'image/png'));
  const w = await ready(lang);
  const { data } = await w.recognize(blob);
  const W = pic.width, H = pic.height, out = [];
  for (const p of data.paragraphs || []) {
    let first = 1;
    for (const l of p.lines) {
      const words = l.words.filter((x) => x.confidence > 35 && /[\p{L}\p{N}]/u.test(x.text));
      if (!words.length) continue;
      // The line's own height, without a tall picture edge read as part of it.
      const tops = words.map((x) => x.bbox.y0).sort((a, b) => a - b), ends = words.map((x) => x.bbox.y1).sort((a, b) => a - b);
      const y0 = tops[tops.length >> 2], y1 = ends[(ends.length * 3) >> 2];
      if (y1 - y0 < 6) continue;
      out.push([round(y0 / H), round((y1 - y0) / H), first, words.map((x) => [x.text, round(x.bbox.x0 / W), round((x.bbox.x1 - x.bbox.x0) / W)])]);
      first = 0;
    }
  }
  return out;
}

/* ---------------- in the reader ---------------- */
export function textSheet(r) {
  const page = r.engine.visiblePages()[0], n = r.engine.count;
  const cost = { eng: 7, hin: 6, 'eng+hin': 9 };
  const s = sheet({ title: 'Text from pictures', className: 'side', body: '<div class="ocr"></div>', onClose: () => { report = () => {}; } });
  const box = s.body.firstElementChild;
  const start = () => {
    const lang = state.settings.ocrLang;
    const all = r.ocrJob;
    box.innerHTML = `<p>Finds the words in a scan, a photo or a comic page. After that you can select them, look up meanings, highlight, search and listen.</p>
      <div class="seg" data-lang>${LANGS.map(([k, l]) => `<button data-v="${k}" aria-pressed="${k === lang}">${l}</button>`).join('')}</div>
      <div class="ocr-go"><button class="btn solid" data-o="page">${icon('textscan')}Read page ${page + 1}</button>${n > 1 ? `<button class="btn ghost" data-o="${all ? 'stop' : 'all'}">${icon(all ? 'stop' : 'pages')}${all ? 'Stop reading the book' : `Read all ${n} pages`}</button>` : ''}</div>
      <p class="muted small">Works on this device, so your pages are not sent anywhere. The first time it downloads about ${cost[lang]} MB. Clear printed text works best; handwriting and fancy comic lettering often come out wrong.</p>`;
  };
  const result = (lines) => {
    const text = ocrText(lines);
    box.innerHTML = text ? `<p class="ocr-text" tabindex="0">${esc(text)}</p>
      <div class="ocr-go"><button class="btn solid" data-o="copy">${icon('copy')}Copy text</button><button class="btn ghost" data-o="translate">${icon('translate')}Translate</button><button class="btn ghost" data-o="again">${icon('refresh')}Read again</button></div>
      <p class="muted small">The words on the page itself can be selected now too.</p>`
      : `<p>No readable words were found on page ${page + 1}. Try the other language, or a sharper picture.</p><div class="ocr-go"><button class="btn ghost" data-o="again">${icon('refresh')}Try again</button></div>`;
    box.dataset.text = text;
  };
  const one = async () => {
    if (r.ocrJob) { toast('The book is being read already. Stop that first to read one page.'); return; }
    box.innerHTML = `<p class="ocr-wait" aria-live="polite">Getting ready</p><div class="bar"><i style="transform:scaleX(0)"></i></div>`;
    const p = box.querySelector('.ocr-wait'), i = box.querySelector('.bar i');
    report = (v) => { p.textContent = `Reading page ${page + 1}`; i.style.transform = `scaleX(${v})`; };
    try {
      const lines = await readPage(r.doc, page, state.settings.ocrLang);
      await keep(r, { [page]: lines });
      if (s.root.isConnected) result(lines);
    } catch (e) {
      console.error(e);
      await stopEngine();
      if (s.root.isConnected) { start(); toast(navigator.onLine ? 'The page could not be read. Try again.' : 'Connect to the internet once, so the text reader can be downloaded.', { tone: 'error' }); }
    }
  };
  box.addEventListener('click', async (e) => {
    const v = e.target.closest('[data-v]')?.dataset.v;
    if (v) { await setSettings({ ocrLang: v }); start(); return; }
    const o = e.target.closest('[data-o]')?.dataset.o;
    if (o === 'page') one();
    if (o === 'all') { s.close(); wholeBook(r); }
    if (o === 'stop') { r.ocrJob?.stop(); start(); }
    if (o === 'again') start();
    if (o === 'copy') { await copyText(box.dataset.text); toast('Text copied'); }
    if (o === 'translate') { s.close(); setTimeout(() => translateSheet(box.dataset.text), 260); }
  });
  if (r.doc.ocr[page]?.length) result(r.doc.ocr[page]); else start();
}

async function keep(r, found) {
  Object.assign(r.doc.ocr, found);
  await db.kvSet(key(r.id), r.doc.ocr);
  if (r.closed) return;
  for (const i of Object.keys(found)) r.engine.refreshText?.(+i);
  r.renderToolbar();
}

async function wholeBook(r) {
  if (r.ocrJob) return;
  const n = r.engine.count, chip = $('.r-job', r.el);
  let stopped = false;
  const job = r.ocrJob = { stop() { stopped = true; stopEngine(); done(); } };
  const done = () => { if (r.ocrJob === job) { r.ocrJob = null; chip.hidden = true; } };
  const say = (t) => { chip.hidden = false; chip.innerHTML = `<span>${t}</span><button data-act="ocr-stop">Stop</button>`; };
  say('Getting the text reader ready');
  const from = r.engine.visiblePages()[0];
  let read = 0, fresh = {}, wrong = 0;
  const save = async () => { const f = fresh; fresh = {}; if (Object.keys(f).length) await keep(r, f); };
  for (let k = 0; k < n && !stopped && !r.closed; k++) {
    const i = (from + k) % n; // from here on, then around to the start
    if (r.doc.ocr[i] || (await r.doc.ownText(i).catch(() => '')).trim()) { read++; continue; }
    say(`Reading the book, page ${read + 1} of ${n}`);
    try { fresh[i] = await readPage(r.doc, i, state.settings.ocrLang); read++; } catch (e) {
      if (stopped || r.closed) break;
      if (++wrong > 2) { await save(); done(); stopEngine(); toast('The text reader stopped. Try again in a moment.', { tone: 'error' }); return; }
      await stopEngine();
    }
    if (i === r.engine.visiblePages()[0] || Object.keys(fresh).length >= 4) await save();
  }
  await save();
  if (r.closed || stopped) { stopEngine(); done(); return; }
  done();
  stopEngine();
  toast('The whole book can be searched, highlighted and listened to now.', { duration: 6000 });
}
