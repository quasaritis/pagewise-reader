// Listen to a book: natural voices that run on the reader's own device, or the device's built-in voice.
// The speech engine lives in /voice and is downloaded once, then works offline.
import { $, esc, clamp } from './util.js';
import { stopAmbient } from './ambient.js';
import { icon } from './icons.js';
import { toast, sheet, confirmBox } from './ui.js';
import { state, setSettings } from './store.js';
import { getWorks } from './social.js';

/* ---------------- the voices ---------------- */
export const VOICES = [
  { id: 'af_heart', name: 'Heart', sex: 'f', from: 'American', about: 'Warm and expressive', for: ['romance', 'fiction', 'self'] },
  { id: 'af_bella', name: 'Bella', sex: 'f', from: 'American', about: 'Lively, full of feeling', for: ['romance', 'fantasy', 'children'] },
  { id: 'af_nicole', name: 'Nicole', sex: 'f', from: 'American', about: 'Close whisper, best on headphones', for: ['mystery', 'horror'] },
  { id: 'af_aoede', name: 'Aoede', sex: 'f', from: 'American', about: 'Smooth storyteller', for: ['fantasy', 'fiction', 'poetry'] },
  { id: 'af_kore', name: 'Kore', sex: 'f', from: 'American', about: 'Clear and steady', for: ['history', 'scifi', 'mystery'] },
  { id: 'af_sarah', name: 'Sarah', sex: 'f', from: 'American', about: 'Calm and measured', for: ['history', 'self', 'fiction'] },
  { id: 'af_nova', name: 'Nova', sex: 'f', from: 'American', about: 'Bright and modern', for: ['scifi', 'self'] },
  { id: 'af_sky', name: 'Sky', sex: 'f', from: 'American', about: 'Light and youthful', for: ['children', 'romance'] },
  { id: 'af_alloy', name: 'Alloy', sex: 'f', from: 'American', about: 'Even and neutral', for: ['scifi', 'history'] },
  { id: 'af_jessica', name: 'Jessica', sex: 'f', from: 'American', about: 'Young and playful', for: ['children', 'romance'] },
  { id: 'af_river', name: 'River', sex: 'f', from: 'American', about: 'Relaxed and low key', for: ['poetry', 'self'] },
  { id: 'bf_emma', name: 'Emma', sex: 'f', from: 'British', about: 'Classic audiobook narrator', for: ['classics', 'mystery', 'history', 'fiction'] },
  { id: 'bf_isabella', name: 'Isabella', sex: 'f', from: 'British', about: 'Composed and elegant', for: ['classics', 'romance', 'poetry'] },
  { id: 'bf_alice', name: 'Alice', sex: 'f', from: 'British', about: 'Crisp and proper', for: ['classics', 'mystery', 'horror'] },
  { id: 'bf_lily', name: 'Lily', sex: 'f', from: 'British', about: 'Gentle, bedtime story', for: ['children', 'fantasy', 'poetry'] },
  { id: 'hf_alpha', name: 'Aarohi', sex: 'f', from: 'Hindi', about: 'हिंदी, साफ़ और अपनापन भरी', for: ['hindi'] },
  { id: 'hf_beta', name: 'Meera', sex: 'f', from: 'Hindi', about: 'हिंदी, कहानी सुनाने वाली', for: ['hindi'] },
  { id: 'am_michael', name: 'Michael', sex: 'm', from: 'American', about: 'Grounded and friendly', for: ['history', 'self', 'fiction'] },
  { id: 'am_fenrir', name: 'Fenrir', sex: 'm', from: 'American', about: 'Deep and dramatic', for: ['fantasy', 'horror', 'scifi'] },
  { id: 'bm_george', name: 'George', sex: 'm', from: 'British', about: 'Traditional and unhurried', for: ['classics', 'mystery'] },
  { id: 'hm_omega', name: 'Kabir', sex: 'm', from: 'Hindi', about: 'हिंदी, ठहरी हुई आवाज़', for: ['hindi'] },
];
const GENRES = { romance: 'Romance', fantasy: 'Fantasy', mystery: 'Mystery', horror: 'Horror', scifi: 'Sci-fi', classics: 'Classics', history: 'History and fact', self: 'Self-help', children: 'Children', poetry: 'Poetry', fiction: 'Fiction', hindi: 'Hindi' };
const HINTS = [
  ['children', /child|juvenile|fairy tale|nursery|picture book/i], ['horror', /horror|ghost|vampire|gothic|occult/i], ['mystery', /myster|detective|crime|thriller|suspense|murder|sherlock/i],
  ['scifi', /science fiction|sci-fi|space|dystop|robot|time travel/i], ['fantasy', /fantas|magic|dragon|wizard|mytholog|adventure/i], ['romance', /romance|love stor|courtship|marriage/i],
  ['poetry', /poe(m|try)|verse|sonnet/i], ['self', /self-help|self help|success|psycholog|habit|business|motivat|productivity|health/i],
  ['history', /histor|biograph|memoir|science|politic|philosoph|econom|travel/i], ['classics', /classic|(18|19)th century|victorian/i],
];
const voiceOf = (id) => VOICES.find((v) => v.id === id);

/* ---------------- the engine and its files ---------------- */
const STORE = 'margin-voices-1';
const MODEL_KEY = '/voice/model.onnx';
const MODEL_URL = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/model_quantized.onnx';
const MODEL_SIZE = 92361116;
const CORE = ['lib/ort.wasm.min.mjs', 'lib/ort-wasm-simd-threaded.mjs', 'lib/ort-wasm-simd-threaded.wasm', 'lib/phonemizer.js', 'engine.html', 'worker.js'].map((f) => '/voice/' + f);
const HINDI = ['lib/espeak-ng.js', 'lib/espeak-ng.wasm'].map((f) => '/voice/' + f);
const filesFor = (id) => [`/voice/voices/${id}.bin`, ...(id[0] === 'h' ? HINDI : [])];

async function missing(paths) {
  const c = await caches.open(STORE);
  const have = await Promise.all(paths.map((p) => c.match(p)));
  return paths.filter((_, i) => !have[i]);
}
export async function installed(id) {
  if (!('caches' in window)) return false;
  return !(await missing([MODEL_KEY, ...CORE, ...(id ? filesFor(id) : [])])).length;
}
let installing = null;
export function install(id, onProgress = () => {}) {
  installing ||= doInstall(id, (p) => install.listeners.forEach((f) => f(p))).finally(() => { installing = null; });
  install.listeners.add(onProgress);
  return installing.finally(() => install.listeners.delete(onProgress));
}
install.listeners = new Set();
async function doInstall(id, onProgress) {
  const c = await caches.open(STORE);
  navigator.storage?.persist?.().catch(() => {});
  const need = await missing([MODEL_KEY, ...CORE, ...filesFor(id)]);
  const total = need.reduce((n, p) => n + sizeOf(p), 0);
  let done = 0;
  for (const path of need) {
    const res = await fetch(path === MODEL_KEY ? MODEL_URL : path, { cache: 'no-cache' }).catch(() => null);
    if (!res?.ok) throw new Error('The download stopped. Check your connection and try again.');
    const parts = [];
    let got = 0;
    const rd = res.body.getReader();
    for (;;) {
      const { value, done: end } = await rd.read().catch(() => { throw new Error('The download stopped. Check your connection and try again.'); });
      if (end) break;
      parts.push(value); got += value.length;
      onProgress(Math.min(0.99, (done + Math.min(got, sizeOf(path))) / total));
    }
    if (path === MODEL_KEY && got < MODEL_SIZE * 0.9) throw new Error('The voice download was incomplete. Try again.');
    const headers = new Headers(res.headers);
    headers.delete('content-encoding'); headers.set('content-length', String(got));
    try { await c.put(path, new Response(new Blob(parts, { type: headers.get('content-type') || '' }), { headers: path === MODEL_KEY ? {} : headers })); }
    catch { throw new Error('There is not enough free space on this device for the voices.'); }
    done += sizeOf(path);
  }
  onProgress(1);
}
const sizeOf = (p) => (p === MODEL_KEY ? MODEL_SIZE : p.endsWith('threaded.wasm') ? 14848852 : p.endsWith('espeak-ng.wasm') ? 18485010 : p.endsWith('phonemizer.js') ? 1300000 : p.endsWith('.bin') ? 522240 : 60000);
const mb = (n) => `${Math.round(n / 1e6)} MB`;

class Engine {
  constructor() { this.calls = new Map(); this.n = 0; }
  open() {
    this.ready ||= new Promise((resolve, reject) => {
      this.fail = reject;
      this.onMsg = async (e) => {
        if (e.source !== this.frame?.contentWindow || !e.data?.voice) return;
        const d = e.data;
        if (d.type === 'boot') {
          const res = await (await caches.open(STORE)).match(MODEL_KEY);
          if (!res) return reject(new Error('The voices need to be downloaded again.'));
          const model = await res.arrayBuffer();
          this.frame?.contentWindow.postMessage({ voice: 1, type: 'load', model }, location.origin, [model]);
        } else if (d.type === 'ready') { this.threads = d.threads; resolve(); }
        else if (d.type === 'fatal') { const err = new Error('The voice could not start on this device.'); reject(err); this.calls.forEach((c) => c.reject(err)); this.calls.clear(); console.error('voice', d.error); }
        else {
          const c = this.calls.get(d.id);
          this.calls.delete(d.id);
          if (d.type === 'audio') c?.resolve(d); else c?.reject(new Error(d.error));
        }
      };
      addEventListener('message', this.onMsg);
      this.frame = document.createElement('iframe');
      this.frame.hidden = true;
      this.frame.title = 'Voice engine';
      this.frame.src = '/voice/engine.html';
      document.body.append(this.frame);
    });
    return this.ready;
  }
  async say(text, voice, pause) {
    await this.open();
    const id = ++this.n;
    return new Promise((resolve, reject) => {
      this.calls.set(id, { resolve, reject });
      this.frame.contentWindow.postMessage({ voice: 1, type: 'say', id, text, voice, pause }, location.origin);
    });
  }
  close() {
    this.calls.forEach((c) => c.reject(new Error('cancelled')));
    this.calls.clear();
    if (this.onMsg) removeEventListener('message', this.onMsg);
    this.frame?.remove();
    this.frame = null;
  }
}

/* ---------------- a book as sentences ---------------- */
const ABBR = /(?:^|[\s("'“‘])(?:Mr|Mrs|Ms|Dr|St|Prof|Capt|Col|Gen|Lt|Sgt|Rev|Hon|Jr|Sr|vs|etc|No|Vol|Fig|cf|[A-Z])\.$/;
const OPEN_END = /[.!?…।॥:;"'”’)\]]\s*$/;
// Splits [from, to) of `raw` into spoken pieces: whole sentences, short ones joined, very long ones split at a pause.
export function sentences(raw, from = 0, to = raw.length) {
  const cuts = [];
  // A sentence may be followed by a footnote number: "had.1 Mr Hale".
  const re = /[.!?…।॥]+["'”’)\]]*(?=\s|$)|(?<=\p{L})[.!?]["'”’)]*(?=\d{1,3}(?:\s|$))/gu;
  const s = raw.slice(from, to);
  let m, at = 0;
  while ((m = re.exec(s))) {
    const end = m.index + m[0].length;
    if (m[0] === '.' && ABBR.test(s.slice(Math.max(0, end - 12), end))) continue;
    if (/^\s*[a-zà-ÿ]/.test(s.slice(end, end + 6)) && m[0] !== '.') continue; // "Oh!" she said
    cuts.push([at, end]); at = end;
  }
  if (s.slice(at).trim()) cuts.push([at, s.length]);
  const out = [];
  for (const [a, b] of cuts) {
    const prev = out[out.length - 1];
    if (prev && prev[1] - prev[0] < 45 && b - prev[0] < 180) prev[1] = b; else out.push([a, b]);
  }
  const last = out[out.length - 1], before = out[out.length - 2];
  if (before && last[1] - last[0] < 25 && last[1] - before[0] < 260) { before[1] = last[1]; out.pop(); }
  const fine = [];
  for (let [a, b] of out) {
    while (b - a > 260) {
      const piece = s.slice(a, a + 220);
      let cut = Math.max(piece.lastIndexOf('; '), piece.lastIndexOf(': '), piece.lastIndexOf('— '), piece.lastIndexOf(', '));
      if (cut < 60) cut = piece.lastIndexOf(' ');
      if (cut < 40) break;
      fine.push([a, a + cut + 1]); a += cut + 1;
    }
    fine.push([a, b]);
  }
  return fine.map(([a, b]) => { while (a < b && /\s/.test(s[a])) a++; while (b > a && /\s/.test(s[b - 1])) b--; return { start: from + a, end: from + b }; }).filter((x) => x.end > x.start);
}

// Cuts the first line of a session at its first comma, so the voice starts sooner.
function quickStart(list, i, raw, clean) {
  const s = list[i];
  if (!s || s.quick || s.end - s.start < 90) return;
  const m = /[,;:—](?=\s)/.exec(raw.slice(s.start + 25, s.start + 110));
  if (!m || s.end - (s.start + 25 + m.index) < 25) return;
  const at = s.start + 25 + m.index + 1;
  list.splice(i, 1, { ...s, end: at, text: clean(s.start, at), pause: 0.08, quick: true }, { ...s, start: at + 1, text: clean(at + 1, s.end), quick: true });
}

const BLOCK = /^(P|DIV|LI|H[1-6]|BLOCKQUOTE|SECTION|ARTICLE|PRE|FIGURE|FIGCAPTION|DT|DD|TR|TD|TH|TABLE|UL|OL|HR|HEADER|FOOTER|ASIDE)$/;
// EPUB, text and web books: one part per chapter, positions counted the way the page engine counts them.
class FlowSource {
  constructor(engine) { this.e = engine; this.cache = new Map(); this.count = engine.doc.chapters.length; }
  get here() { return this.e.chapter; }
  async segs(i) {
    if (this.cache.has(i)) return this.cache.get(i);
    const d = new DOMParser().parseFromString(`<div>${this.e.doc.chapters[i].html}</div>`, 'text/html');
    let raw = '';
    const blocks = [];
    const mute = [];
    let open = null;
    const cut = () => { if (open && raw.length > open.a) blocks.push({ ...open, b: raw.length }); open = null; };
    const walk = (n, silent, head) => {
      for (const c of n.childNodes) {
        if (c.nodeType === 3) {
          open ||= { a: raw.length, head };
          if (silent) mute.push([raw.length, raw.length + c.data.length]);
          raw += c.data;
        } else if (c.nodeType === 1) {
          const block = BLOCK.test(c.tagName);
          if (block) cut();
          walk(c, silent || /^(STYLE|SCRIPT|SUP|RT)$/.test(c.tagName) || c.getAttribute('epub:type') === 'noteref', head || /^H[1-6]$/.test(c.tagName));
          if (block) cut();
        }
      }
    };
    walk(d.body, false, false);
    cut();
    const clean = (a, b) => {
      let text = raw.slice(a, b);
      for (const [x, y] of [...mute].reverse()) if (x < b && y > a) text = text.slice(0, Math.max(0, x - a)) + text.slice(Math.min(text.length, y - a));
      return text.replace(/\s+/g, ' ').trim();
    };
    const list = [];
    list.quick = (i) => quickStart(list, i, raw, clean);
    for (const b of blocks) {
      const ss = sentences(raw, b.a, b.b);
      ss.forEach((s, k) => {
        for (const [x, y] of mute) if (x <= s.start && y > s.start) s.start = y; // a footnote number in front
        while (s.start < s.end && /\s/.test(raw[s.start])) s.start++;
        const text = clean(s.start, s.end);
        if (/[\p{L}\p{N}]/u.test(text)) list.push({ part: i, ...s, text, pause: b.head ? 0.8 : k === ss.length - 1 ? 0.5 : 0.22 });
      });
    }
    this.cache.set(i, list);
    return list;
  }
  async quick(pos) { (await this.segs(pos.part)).quick(pos.i); }
  range(seg, a = seg.start, b = seg.end) { return this.e.chapter === seg.part ? this.e.rangeFor(a, b) : null; }
  async first() {
    const list = await this.segs(this.here);
    const view = this.e.view.getBoundingClientRect();
    let lo = 0, hi = list.length; // positions only grow, so search by halves
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const r = this.range(list[mid], list[mid].end - 1, list[mid].end);
      const seen = !r || (this.e.scrollMode ? r.getBoundingClientRect().bottom > view.top + 4 : this.e.pageOfRange(r) >= this.e.cpage);
      if (seen) hi = mid; else lo = mid + 1;
    }
    // Prefer a sentence that starts on this page over the tail of one from the page before.
    const next = list[lo + 1];
    if (next && !this.e.scrollMode && this.e.cpage > 0) {
      const r = this.range(list[lo], list[lo].start, list[lo].start + 1), q = this.range(next, next.start, next.start + 1);
      if (r && q && this.e.pageOfRange(r) < this.e.cpage && this.e.pageOfRange(q) === this.e.cpage) lo++;
    }
    return { part: this.here, i: lo };
  }
  async show(seg, frac) {
    const e = this.e;
    const turned = e.chapter !== seg.part;
    if (turned) await e.renderChapter(seg.part, 0);
    const at = Math.min(seg.end - 1, seg.start + Math.floor((seg.end - seg.start) * frac));
    const r = this.range(seg, at, at + 1);
    if (!r) return turned;
    if (e.scrollMode) {
      const box = r.getBoundingClientRect(), v = e.view.getBoundingClientRect();
      if (box.top < v.top + 20 || box.bottom > v.bottom - v.height * 0.18) { e.view.scrollTop += box.top - v.top - v.height * 0.25; e.emit(); return true; }
    } else {
      const p = e.pageOfRange(r);
      if (p !== e.cpage) { const dir = p > e.cpage ? 1 : -1; e.cpage = p; e.applyPage(true, dir); e.emit(); return true; }
    }
  }
  marks(seg) { const r = this.range(seg); return r ? [r] : []; }
}

// PDF: one part per page. Page numbers and running heads are skipped, sentences continue over the page break.
class PageSource {
  constructor(engine) { this.e = engine; this.cache = new Map(); this.count = engine.count; }
  get here() { return this.e.visiblePages()[0]; }
  async lines(i) {
    if (i < 0 || i >= this.count) return [];
    const raw = await this.e.pageText(i);
    const out = [];
    let at = 0;
    for (const t of raw.split('\n')) { if (t.trim()) out.push({ a: at, b: at + t.length, t: t.trim() }); at += t.length + 1; }
    return out;
  }
  async raw(i) {
    if (this.cache.has(i)) return this.cache.get(i);
    const [mine, prev, next] = await Promise.all([this.lines(i), this.lines(i - 1), this.lines(i + 1)]);
    const text = await this.e.pageText(i);
    const key = (l) => l && l.t.replace(/[\divxlc\s.|·-]+/gi, '').toLowerCase();
    const same = (l, o) => l && o && l.t.length < 90 && key(l) && key(l) === key(o) && (l.t === o.t || !/^(chapter|part|book|act)\b/i.test(l.t));
    const num = (l) => l && /^[\s\-–—|[(]*(?:page\s*)?(?:\d{1,4}|[ivxlc]{1,6})(?:\s*(?:of|\/)\s*\d+)?[\s\-–—|\])]*$/i.test(l.t);
    const ends = [[0, 0], [mine.length - 1, -1]];
    for (const [k, w] of ends) if (mine.length > 1 && (num(mine[k]) || same(mine[k], prev.at(w)) || same(mine[k], next.at(w)))) mine[k].skip = true;
    const clean = (a, b) => text.slice(a, b).replace(/(\p{L})-\n\s*(\p{Ll})/gu, '$1$2').replace(/\s+/g, ' ').trim();
    let body = mine.filter((l) => !l.skip);
    if (body.length > 2 && num(body.at(-1))) body = body.slice(0, -1);
    const list = [];
    if (body.length) {
      const a = body[0].a, b = body.at(-1).b;
      for (const s of sentences(text, a, b)) {
        const t = clean(s.start, s.end);
        if (/[\p{L}\p{N}]/u.test(t)) list.push({ part: i, ...s, text: t, pause: 0.25 });
      }
    }
    list.quick = (k) => quickStart(list, k, text, clean);
    list.open = list.length > 0 && !OPEN_END.test(list.at(-1).text);
    this.cache.set(i, list);
    return list;
  }
  async segs(i) {
    const list = [...await this.raw(i)];
    if (i > 0 && list.length > 1 && (await this.raw(i - 1)).open) list.shift();
    if (list.length && (await this.raw(i)).open && i + 1 < this.count) {
      const nx = await this.raw(i + 1);
      if (nx.length > 1) {
        const l = list.at(-1);
        const own = l.text.replace(/(\p{L})-$/u, '$1');
        list[list.length - 1] = { ...l, text: own + (own !== l.text ? '' : ' ') + nx[0].text, over: own.length / (own.length + nx[0].text.length), rest: nx[0] };
      }
    }
    return list;
  }
  async quick(pos) {
    const seg = (await this.segs(pos.part))[pos.i];
    const list = await this.raw(pos.part);
    if (seg && !seg.rest) list.quick(list.findIndex((x) => x.start === seg.start));
  }
  async first() {
    const part = this.here;
    const list = await this.segs(part);
    if (this.e.layout !== 'scroll') return { part, i: 0 };
    const top = this.e.stage.getBoundingClientRect().top;
    const i = list.findIndex((s) => { const r = this.marks(s)[0]; return !r || r.getBoundingClientRect().bottom > top; });
    return { part, i: i < 0 ? list.length : i };
  }
  async show(seg, frac) {
    const e = this.e;
    const over = seg.rest && frac >= seg.over;
    const page = seg.part + (over ? 1 : 0);
    const turned = !e.visiblePages().includes(page);
    if (turned) e.goTo({ page }, { animate: true });
    if (e.layout === 'scroll') {
      const r = this.onPage(page, ...(over ? [seg.rest.start, seg.rest.end] : [seg.start, seg.end]));
      if (!r) return turned;
      const box = r.getBoundingClientRect(), v = e.stage.getBoundingClientRect();
      if (box.top < v.top + 10 || box.top > v.bottom - v.height * 0.25) { e.stage.scrollTo({ top: e.stage.scrollTop + box.top - v.top - v.height * 0.25, behavior: 'smooth' }); return true; }
    }
    return turned;
  }
  // The selectable text on the page differs from the page text only in spaces, so match by counting letters.
  onPage(page, a, b) {
    const tl = this.e.stage.querySelector(`.pv-page[data-page="${page}"] .textLayer`);
    const raw = this.e.doc.type === 'pdf' ? this.texts?.get(page) : '';
    if (!tl || !raw) return null;
    const from = raw.slice(0, a).replace(/\s/g, '').length;
    const to = from + raw.slice(a, b).replace(/\s/g, '').length;
    const w = document.createTreeWalker(tl, NodeFilter.SHOW_TEXT);
    const r = document.createRange();
    let n, seen = 0, started = false;
    while ((n = w.nextNode())) {
      for (let k = 0; k < n.data.length; k++) {
        if (/\s/.test(n.data[k])) continue;
        if (seen === from && !started) { r.setStart(n, k); started = true; }
        seen++;
        if (started && seen === to) { r.setEnd(n, k + 1); return r; }
      }
    }
    return null;
  }
  async ready(seg) {
    this.texts ||= new Map();
    for (const p of [seg.part, seg.part + 1]) if (p < this.count) this.texts.set(p, await this.e.pageText(p));
  }
  marks(seg) { return [this.onPage(seg.part, seg.start, seg.end), seg.rest && this.onPage(seg.part + 1, seg.rest.start, seg.rest.end)].filter(Boolean); }
}

/* ---------------- the player ---------------- */
const SILENCE = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAwF0AAIC7AAACABAAZGF0YQAAAAA=';
const SPEEDS = [0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
const AHEAD = 90; // seconds of speech kept ready

export class Listener {
  constructor(reader) {
    this.r = reader;
    this.src = reader.doc.kind === 'paged' ? new PageSource(reader.engine) : new FlowSource(reader.engine);
    this.audio = new Audio();
    this.audio.preservesPitch = true;
    this.clips = new Map();
    this.run = 0;
    this.playing = false;
    this.bar = document.createElement('div');
    this.bar.className = 'ls-bar';
    this.bar.setAttribute('role', 'group');
    this.bar.setAttribute('aria-label', 'Audiobook controls');
    $('.r-bottom', reader.el).prepend(this.bar);
    this.bar.addEventListener('click', (e) => {
      const a = e.target.closest('[data-ls]')?.dataset.ls;
      if (!a) return;
      e.stopPropagation();
      ({ play: () => this.toggle(), back: () => this.step(-1), fwd: () => this.step(1), speed: () => this.cycleSpeed(), voice: () => openVoices(this.r), sleep: () => this.sleepMenu(), stop: () => this.r.stopSpeaking() })[a]();
    });
    this.audio.addEventListener('ended', () => { if (this.playing && this.clipOn) this.advance(); });
    this.audio.addEventListener('timeupdate', () => {
      const d = this.audio.duration;
      if (this.playing && this.clipOn && this.seg && d > 0 && isFinite(d)) this.reveal(this.audio.currentTime / d);
    });
    this.media();
    this.draw();
  }
  get voice() { return voiceOf(state.settings.voice); }
  get rate() { return state.settings.ttsRate || 1; }

  async start(pos) {
    this.playing = true;
    // Start the sound inside the tap, so the browser allows the speech that comes later.
    if (this.voice) { this.clipOn = false; this.audio.src = SILENCE; this.audio.play().catch(() => {}); }
    this.engine ||= this.voice ? new Engine() : null;
    this.draw();
    const from = pos || await this.src.first();
    if (this.voice) await this.src.quick(from);
    return this.playAt(from);
  }
  async settle(pos) {
    // Move over pages or chapters with nothing to read.
    let { part, i } = pos;
    for (;;) {
      const list = await this.src.segs(part);
      if (i < list.length && i >= 0) return { part, i, seg: list[i] };
      part++; i = 0;
      if (part >= this.src.count) return null;
    }
  }
  key(seg) { return `${state.settings.voice}:${seg.part}:${seg.start}`; }
  clip(seg) {
    const k = this.key(seg);
    if (!this.clips.has(k)) {
      const p = this.engine.say(seg.text, state.settings.voice, seg.pause).then((d) => {
        const c = { url: d.seconds ? URL.createObjectURL(new Blob([d.buf], { type: 'audio/wav' })) : '', seconds: d.seconds };
        p.done = c;
        // How long a second of speech takes to make here, as a moving average.
        if (d.seconds > 1) this.cost = (this.cost ?? d.ms / 1000 / d.seconds) * 0.7 + (d.ms / 1000 / d.seconds) * 0.3;
        return c;
      });
      p.catch(() => this.clips.delete(k));
      this.clips.set(k, p);
    }
    return this.clips.get(k);
  }
  async fill(pos, run) {
    // Prepare what comes next while the current sentence plays.
    let sec = 0, at = { ...pos, i: pos.i + 1 };
    while (sec < AHEAD * Math.max(1, this.rate) && run === this.run && !this.dead) {
      const n = await this.settle(at).catch(() => null);
      if (!n || run !== this.run) return;
      try { sec += (await this.clip(n.seg)).seconds; } catch { return; }
      at = { part: n.part, i: n.i + 1 };
    }
  }
  async playAt(pos) {
    const run = ++this.run;
    const at = await this.settle(pos);
    if (run !== this.run || !this.playing) return;
    if (!at) { toast('That is the end of the book.'); this.r.stopSpeaking(); return; }
    if (this.endPart != null && at.part !== this.endPart) { this.endPart = null; this.pos = at; this.pause(); toast('Stopped at the end of the chapter. Good night.'); return; }
    this.pos = at; this.seg = at.seg; this.lastPage = null;
    await this.src.ready?.(at.seg);
    await this.follow(0);
    if (run !== this.run || !this.playing) return;
    this.paint();
    this.r.touch?.();
    if (!this.voice) return this.deviceSay(at, run);
    try {
      const waiting = this.clip(at.seg);
      if (!waiting.done) this.setBusy(true);
      const had = waiting.done;
      const c = await waiting;
      // A device slower than the voice: gather a few lines before going on, so it does not stop after each one.
      if (!had && this.cost * this.rate > 0.95 && this.heard) {
        let n = at;
        for (let k = 0; k < 2 && n; k++) { n = await this.settle({ part: n.part, i: n.i + 1 }); if (n) await this.clip(n.seg).catch(() => {}); if (run !== this.run) return; }
      }
      if (run !== this.run) return;
      this.setBusy(false);
      if (!this.playing) { this.fresh = true; return; }
      this.heard = true;
      if (!c.url) return this.advance();
      this.clipOn = true;
      this.audio.src = c.url;
      this.audio.playbackRate = this.rate;
      this.paint();
      await this.audio.play();
      this.fill(at, run);
      this.tidy(at);
    } catch (err) {
      if (run !== this.run || err?.name === 'AbortError') return;
      this.setBusy(false);
      if (err?.name === 'NotAllowedError') { this.pause(); toast('Tap play to start listening.'); return; }
      console.error(err);
      toast(err.message || 'The voice stopped.');
      this.r.stopSpeaking();
    }
  }
  deviceSay(at, run) {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(at.seg.text);
    u.rate = this.rate;
    const v = speechSynthesis.getVoices().find((x) => x.name === state.settings.ttsVoice);
    if (v) { u.voice = v; u.lang = v.lang; } else if (this.r.doc.lang) u.lang = this.r.doc.lang;
    u.onboundary = (e) => { if (run === this.run) this.reveal(e.charIndex / at.seg.text.length); };
    u.onend = () => { if (run === this.run && this.playing) this.advance(); };
    u.onerror = (e) => { if (run === this.run && !/interrupted|canceled/.test(e.error)) { toast('The device voice stopped.'); this.r.stopSpeaking(); } };
    this.utter = u; // keep a reference: some browsers drop the end event otherwise
    speechSynthesis.speak(u);
  }
  // Turn the page when the voice gets there, not only when the sentence ends.
  async reveal(frac) {
    if (this.revealing || this.moving || this.jumping || !this.seg) return;
    this.revealing = true;
    // A new layout (text size, window) redraws the page and drops the mark: put it back.
    if (await this.follow(clamp(frac, 0, 0.999)) || (this.marked || []).some((m) => m.collapsed || !m.startContainer.isConnected)) this.paint();
    this.revealing = false;
  }
  // Moves the page to the voice. Page changes seen meanwhile are ours, not the reader's.
  async follow(frac) {
    this.moving = true;
    let turned = false;
    try { turned = await this.src.show(this.seg, frac); } catch (e) { console.warn(e); }
    clearTimeout(this.moveT);
    if (turned) this.moveT = setTimeout(() => { this.moving = false; }, 700); else this.moving = false;
    return turned;
  }
  inView() {
    const v = this.r.stage.getBoundingClientRect();
    return this.src.marks(this.seg).some((m) => [...m.getClientRects()].some((b) => b.right > v.left + 4 && b.left < v.right - 4 && b.bottom > v.top + 4 && b.top < v.bottom - 4));
  }
  advance() { if (this.pos) this.playAt({ part: this.pos.part, i: this.pos.i + 1 }); }
  async step(d) {
    if (!this.pos) return;
    let { part, i } = this.pos;
    i += d;
    if (i < 0) { do { part--; } while (part >= 0 && !(await this.src.segs(part)).length); if (part < 0) { part = 0; i = 0; } else i = (await this.src.segs(part)).length - 1; }
    this.halt();
    this.playing = true; this.draw();
    this.playAt({ part, i });
  }
  // The reader turned a page or jumped: read from there.
  moved() {
    if (this.moving || !this.pos) return;
    clearTimeout(this.jumpT);
    this.jumping = true;
    this.jumpT = setTimeout(async () => {
      this.jumping = false;
      if (this.dead || (this.seg && this.inView())) return;
      const at = await this.src.first();
      this.pos = at;
      if (this.playing) { this.halt(); this.playAt(at); } else { this.halt(); this.fresh = true; }
    }, 700);
  }
  // Speech already being made is kept: it is usually the very next line.
  halt() { this.run++; this.audio.pause(); try { speechSynthesis.cancel(); } catch {} this.clipOn = false; }
  pause() { this.playing = false; this.setBusy(false); this.audio.pause(); if (!this.voice) { this.run++; try { speechSynthesis.cancel(); } catch {} } this.draw(); }
  toggle() {
    if (this.playing) return this.pause();
    this.playing = true; this.draw();
    if (this.voice && !this.fresh && this.audio.src && !this.audio.src.startsWith('data:') && this.audio.paused && !this.audio.ended) { this.audio.play().catch(() => {}); this.fill(this.pos, this.run); } else { this.fresh = false; this.start(this.pos); }
  }
  // A new voice or speed takes effect from the current sentence.
  revoice() { const pos = this.pos; this.halt(); this.start(pos); }
  cycleSpeed() {
    const next = SPEEDS[(SPEEDS.findIndex((x) => x >= this.rate - 0.01) + 1) % SPEEDS.length];
    this.setSpeed(next);
  }
  setSpeed(v) {
    setSettings({ ttsRate: v });
    this.audio.playbackRate = v;
    if (!this.voice && this.playing) this.playAt(this.pos);
    this.draw();
  }
  sleepMenu() {
    const opts = [[0, 'Off'], [10, '10 minutes'], [20, '20 minutes'], [30, '30 minutes'], [45, '45 minutes'], [60, '1 hour'], ...(this.src instanceof FlowSource ? [['end', 'End of this chapter']] : [])];
    const cur = this.endPart != null ? 'end' : this.sleepFor || 0;
    const sh = sheet({ title: 'Sleep timer', body: `<div class="ls-sleep">${opts.map(([v, l]) => `<button data-v="${v}" aria-pressed="${v === cur}">${l}${v === cur ? icon('check') : ''}</button>`).join('')}</div>` });
    sh.body.addEventListener('click', (e) => {
      const v = e.target.closest('[data-v]')?.dataset.v;
      if (v == null) return;
      clearTimeout(this.sleepT);
      this.sleepFor = 0; this.endPart = null;
      if (v === 'end') { this.endPart = this.pos?.part ?? this.src.here; toast('Listening stops at the end of this chapter.'); }
      else if (+v) { this.sleepFor = +v; this.sleepT = setTimeout(() => { this.sleepFor = 0; this.pause(); stopAmbient(8); this.r.renderToolbar(); }, v * 60e3); toast(`Listening stops in ${v} minutes.`); }
      this.draw(); sh.close();
    });
  }
  paint() {
    if (!window.Highlight || !CSS.highlights) return;
    const rs = this.marked = this.seg ? this.src.marks(this.seg) : [];
    if (rs.length) CSS.highlights.set('listening', new Highlight(...rs)); else CSS.highlights.delete('listening');
    // A PDF page that has just turned may still be drawing its text.
    clearTimeout(this.paintT);
    if (!rs.length && this.seg && !this.dead) this.paintT = setTimeout(() => this.paint(), 350);
  }
  tidy(at) {
    const keep = [];
    for (const [k, p] of this.clips) {
      const [, part, start] = k.split(':');
      const old = !k.startsWith(state.settings.voice + ':') || +part < at.part || (+part === at.part && +start < at.seg.start);
      if (old && p.done) keep.push([k, p]);
    }
    for (const [k, p] of keep.slice(0, Math.max(0, keep.length - 6))) { if (p.done.url) URL.revokeObjectURL(p.done.url); this.clips.delete(k); }
  }
  setBusy(b) { clearTimeout(this.busyT); if (b) this.busyT = setTimeout(() => { this.busy = true; this.draw(); }, 250); else if (this.busy) { this.busy = false; this.draw(); } }
  draw() {
    if (this.dead) return;
    const v = this.voice;
    const b = this.bar;
    const status = this.busy ? (this.engine?.threads ? 'Getting the next lines ready' : 'Waking the voice up') : this.playing ? 'Reading to you' : 'Paused';
    if (!b.firstChild) {
      b.innerHTML = `<button class="icon-btn" data-ls="back" aria-label="Back one sentence">${icon('skipBack')}</button>
        <button class="ls-play" data-ls="play"></button>
        <button class="icon-btn" data-ls="fwd" aria-label="Forward one sentence">${icon('skipFwd')}</button>
        <button class="ls-who" data-ls="voice"><strong></strong><span aria-live="polite"></span></button>
        <button class="ls-speed" data-ls="speed"></button>
        <button class="icon-btn" data-ls="sleep" aria-label="Sleep timer">${icon('moon')}</button>
        <button class="icon-btn" data-ls="stop" aria-label="Stop listening">${icon('close')}</button>`;
    }
    const play = $('.ls-play', b);
    if (play.dataset.on !== String(this.playing)) { play.dataset.on = this.playing; play.innerHTML = icon(this.playing ? 'pause' : 'play'); play.setAttribute('aria-label', this.playing ? 'Pause' : 'Play'); }
    b.classList.toggle('busy', !!this.busy);
    $('.ls-who strong', b).textContent = v ? v.name : 'Device voice';
    $('.ls-who span', b).textContent = status;
    $('.ls-speed', b).textContent = `${this.rate}×`;
    $('.ls-speed', b).setAttribute('aria-label', `Speed ${this.rate}, tap to change`);
    $('[data-ls="sleep"]', b).classList.toggle('on', !!this.sleepFor || this.endPart != null);
    if (navigator.mediaSession) navigator.mediaSession.playbackState = this.playing ? 'playing' : 'paused';
  }
  media() {
    const ms = navigator.mediaSession;
    if (!ms || !window.MediaMetadata) return;
    ms.metadata = new MediaMetadata({ title: this.r.book.title, artist: this.r.book.author || 'Margin', album: 'Margin' });
    const set = (a, f) => { try { ms.setActionHandler(a, f); } catch {} };
    set('play', () => { if (!this.playing) this.toggle(); }); set('pause', () => this.pause());
    set('previoustrack', () => this.step(-1)); set('nexttrack', () => this.step(1));
  }
  destroy() {
    this.dead = true; this.playing = false;
    this.halt();
    [this.sleepT, this.jumpT, this.paintT, this.busyT, this.moveT].forEach(clearTimeout);
    this.audio.removeAttribute('src');
    this.clips.forEach((p) => p.done?.url && URL.revokeObjectURL(p.done.url));
    this.engine?.close();
    CSS.highlights?.delete('listening');
    this.bar.remove();
    if (navigator.mediaSession) { navigator.mediaSession.metadata = null; navigator.mediaSession.playbackState = 'none'; for (const a of ['play', 'pause', 'previoustrack', 'nexttrack']) try { navigator.mediaSession.setActionHandler(a, null); } catch {} }
  }
}

/* ---------------- choosing a voice ---------------- */
async function genreOf(r) {
  try {
    const src = r.doc.kind === 'paged' ? await r.engine.pageText(r.engine.visiblePages()[0]) : r.engine.plain(r.engine.chapter).slice(0, 3000);
    const hi = (src.match(/[\u0900-\u097F]/g) || []).length;
    if (hi > 40 && hi > src.replace(/\s/g, '').length * 0.3) return 'hindi';
  } catch {}
  let words = `${r.book.title} ${(r.book.tags || []).join(' ')}`;
  if (r.book.workId) try { const w = (await getWorks([r.book.workId])); const one = w.get?.(r.book.workId) || w[0] || w[r.book.workId]; words += ' ' + (one?.subjects || []).join(' '); } catch {}
  return HINTS.find(([, re]) => re.test(words))?.[0] || (r.book.source === 'gutenberg' ? 'classics' : 'fiction');
}

let sample = null;
const stopSample = () => { sample?.audio.pause(); sample?.btn && setPlay(sample.btn, false); sample = null; };
const setPlay = (btn, on) => { btn.innerHTML = icon(on ? 'pause' : 'play'); btn.setAttribute('aria-label', `${on ? 'Stop' : 'Hear'} ${voiceOf(btn.dataset.hear).name}`); };

export async function openVoices(r) {
  const genre = await genreOf(r);
  const ready = await installed();
  let tab = genre;
  const inUse = () => r.listener && state.settings.voice;
  const device = 'speechSynthesis' in window;
  const sh = sheet({ title: 'Choose a voice', className: 'side ls-voices', onClose: stopSample, body: `
    <p class="ls-intro"></p>
    <div class="ls-tabs" role="tablist"></div>
    <div class="ls-list"></div>
    <div class="ls-foot"></div>` });
  const intro = $('.ls-intro', sh.body), tabs = $('.ls-tabs', sh.body), list = $('.ls-list', sh.body), foot = $('.ls-foot', sh.body);
  intro.textContent = ready ? 'These voices are on this device and work without internet.' : `Natural voices that run on this device. One free download of about ${mb(MODEL_SIZE + 17e6)}, then they work without internet. Play a sample first.`;
  const TABS = [[genre, `For this book`], ['women', 'Women'], ['men', 'Men'], ...Object.entries(GENRES).filter(([g]) => g !== genre)];
  const draw = () => {
    tabs.innerHTML = TABS.map(([k, l]) => `<button class="chip${k === tab ? ' on' : ''}" role="tab" aria-selected="${k === tab}" data-tab="${k}">${l}</button>`).join('');
    const rows = VOICES.filter((v) => (tab === 'women' ? v.sex === 'f' : tab === 'men' ? v.sex === 'm' : v.for.includes(tab)));
    list.innerHTML = rows.map((v) => `<div class="ls-voice${inUse() === v.id ? ' on' : ''}">
      <button class="ls-hear" data-hear="${v.id}" aria-label="Hear ${v.name}">${icon('play')}</button>
      <div><strong>${v.name}</strong><span>${v.from === 'Hindi' ? 'Hindi' : v.from} ${v.sex === 'f' ? 'woman' : 'man'}</span><p>${esc(v.about)}</p></div>
      <button class="btn sm ${inUse() === v.id ? 'ghost' : 'solid'}" data-use="${v.id}">${inUse() === v.id ? 'In use' : 'Use'}</button></div>`).join('');
  };
  const drawFoot = async () => {
    const vs = device ? speechSynthesis.getVoices().filter((x) => /^(en|hi)/i.test(x.lang)) : [];
    foot.innerHTML = `${device ? `<h3>Built-in voice</h3><p class="muted small">No download, but it sounds more robotic.</p>
      ${vs.length ? `<label class="field"><span>Voice</span><select data-device><option value="">Device default</option>${vs.map((x) => `<option value="${esc(x.name)}" ${state.settings.ttsVoice === x.name ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>` : ''}
      <button class="btn ghost" data-builtin>Read with the built-in voice</button>` : ''}
      ${await installed() ? `<button class="btn ghost" data-remove>${icon('trash')}Remove downloaded voices</button>` : ''}`;
  };
  draw(); drawFoot();
  let busy = false;
  const begin = () => { sh.close(); r.beginListening(); };
  sh.body.addEventListener('change', (e) => { if (e.target.matches('[data-device]')) setSettings({ ttsVoice: e.target.value }); });
  sh.body.addEventListener('click', async (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.tab) { stopSample(); tab = t.dataset.tab; draw(); t.isConnected || tabs.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'center' }); return; }
    if (t.dataset.hear) {
      const same = sample?.btn === t;
      stopSample();
      if (same) return;
      if (r.listener?.playing) r.listener.pause();
      const audio = new Audio(`/voice/samples/${t.dataset.hear}.mp3`);
      sample = { audio, btn: t };
      setPlay(t, true);
      audio.onended = () => { if (sample?.audio === audio) stopSample(); };
      audio.play().catch(() => { if (sample?.audio === audio) { stopSample(); toast('The sample could not be played.'); } });
      return;
    }
    if (t.dataset.use) {
      if (busy) return;
      const id = t.dataset.use;
      stopSample();
      if (!(await installed(id))) {
        busy = true;
        t.disabled = true;
        const row = t.closest('.ls-voice');
        const bar = document.createElement('div');
        bar.className = 'ls-dl';
        bar.innerHTML = '<i></i><span role="status">Starting the download</span>';
        row.after(bar);
        try {
          await install(id, (p) => { bar.firstChild.style.transform = `scaleX(${p})`; bar.lastChild.textContent = `Downloading ${Math.round(p * 100)}%`; });
        } catch (err) {
          bar.lastChild.textContent = err.message; bar.classList.add('bad'); t.disabled = false; busy = false;
          return;
        }
        busy = false;
        // Closed while it was downloading: the voice is ready, but do not start talking on its own.
        await setSettings({ voice: id });
        if (!sh.root.isConnected || r.closed) { toast(`${voiceOf(id).name} is ready. Open a book and tap Listen.`); return; }
      }
      await setSettings({ voice: id });
      return begin();
    }
    if ('builtin' in t.dataset) { await setSettings({ voice: 'device' }); return begin(); }
    if ('remove' in t.dataset) {
      if (!(await confirmBox({ title: 'Remove the voices?', text: 'This frees the space on this device. You can download them again any time.', confirm: 'Remove', danger: true }))) return;
      r.stopSpeaking();
      await caches.delete(STORE);
      await setSettings({ voice: '' });
      toast('Voices removed.');
      sh.close();
    }
  });
}

// Pressing Listen: straight into the book when a voice is set up, the voice list otherwise.
export async function canStart() {
  const v = state.settings.voice;
  if (v === 'device') return 'speechSynthesis' in window;
  return !!v && !!voiceOf(v) && installed(v);
}
