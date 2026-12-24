// Pictures to share: a highlight as it looked on the page, and a year of reading as spines on a shelf.
import { h, esc, download, loadImage, coverTone, parseDay, dayKey } from './util.js';
import { icon } from './icons.js';
import { sheet, toast } from './ui.js';
import { state, readingLog, allAnnotations, getCover } from './store.js';

const INK = '#141519', PAPER = '#ffffff';
const MARK = { yellow: '#ffd84a', green: '#86e3a5', blue: '#96ccff', pink: '#ff9cc8', orange: '#ffb766' };
const READ = "'Literata', 'Noto Serif Devanagari', Georgia, serif", UI = "'Schibsted Grotesk', system-ui, sans-serif";
const SITE = 'read.byditorsstudio.shop';
const SIZES = { story: [1080, 1920], square: [1080, 1080] };

const fonts = (text) => Promise.all([`500 60px 'Literata'`, `600 40px 'Schibsted Grotesk'`, `800 90px 'Schibsted Grotesk'`].map((f) => document.fonts.load(f, text).catch(() => null)));

function wrap(g, text, max) {
  const lines = [];
  let line = '';
  const push = (w) => {
    // A single word wider than the line is broken by letter.
    while (g.measureText(w).width > max) { let n = w.length - 1; while (n > 1 && g.measureText(w.slice(0, n)).width > max) n--; lines.push(w.slice(0, n)); w = w.slice(n); }
    return w;
  };
  for (const w of text.split(/\s+/)) {
    const t = line ? `${line} ${w}` : w;
    if (g.measureText(t).width <= max) line = t;
    else { if (line) lines.push(line); line = push(w); }
  }
  if (line) lines.push(line);
  return lines;
}
function clip(g, text, max) {
  if (g.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 1 && g.measureText(t + '…').width > max) t = t.slice(0, -1);
  return t.trimEnd() + '…';
}
// One pass of a highlighter: flat ends, a hand's slight slope.
function stroke(g, x, y, w, ht, color, i) {
  const a = ((i * 37) % 7) - 3, b = ((i * 53) % 9) - 4;
  g.fillStyle = color;
  g.beginPath();
  g.moveTo(x - 14, y + a); g.lineTo(x + w + 14, y + b * 0.6);
  g.lineTo(x + w + 10, y + ht + a * 0.5); g.lineTo(x - 18, y + ht + b * 0.5);
  g.closePath(); g.fill();
}

async function coverImage(book) {
  const blob = book?.id ? await getCover(book.id).catch(() => null) : null;
  if (!blob) return null;
  const url = URL.createObjectURL(blob);
  try { return await loadImage(url); } catch { return null; } finally { setTimeout(() => URL.revokeObjectURL(url), 2000); }
}

async function drawQuote(c, { text, color, book, size, ground, cover }) {
  const [W, H] = SIZES[size];
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const mark = MARK[color] || MARK.yellow;
  const bg = ground === 'ink' ? INK : ground === 'colour' ? mark : PAPER;
  const fg = ground === 'ink' ? '#f4f3ee' : INK;
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  g.textBaseline = 'alphabetic';
  const m = 96, foot = 170, top = size === 'story' ? 220 : 96;
  const room = H - top - foot - (size === 'story' ? 260 : 120);
  let fs = size === 'story' ? 92 : 80, lines;
  for (; fs >= 30; fs -= 2) {
    g.font = `500 ${fs}px ${READ}`;
    lines = wrap(g, text, W - m * 2 - 14);
    if (lines.length * fs * 1.52 <= room) break;
  }
  const lh = fs * 1.52;
  const fit = Math.max(1, Math.floor(room / lh));
  if (lines.length > fit) { lines = lines.slice(0, fit); lines[fit - 1] = clip(g, lines[fit - 1] + '…', W - m * 2 - 30); }
  let y = top + (room - lines.length * lh) / 2;
  lines.forEach((l, i) => {
    const w = g.measureText(l).width;
    if (ground !== 'colour') stroke(g, m, y + lh * 0.09, w, lh * 0.8, mark, i);
    g.fillStyle = INK;
    g.fillText(l, m, y + lh * 0.7);
    y += lh;
  });
  // The book it came from.
  const by = H - foot - (size === 'story' ? 130 : 40);
  let x = m;
  if (cover) {
    const ch = 170, cw = Math.min(150, ch * (cover.width / cover.height));
    g.drawImage(cover, x, by, cw, ch);
    x += cw + 32;
  }
  const mid = by + 85, author = book?.author || '';
  g.fillStyle = fg;
  g.font = `800 40px ${UI}`;
  g.fillText(clip(g, book?.title || '', W - x - m), x, author ? mid - 22 : mid + 4);
  if (author) { g.font = `600 32px ${UI}`; g.fillText(clip(g, author, W - x - m), x, mid + 24); }
  g.font = `600 26px ${UI}`;
  g.globalAlpha = 0.72;
  g.fillText(SITE, x, author ? mid + 72 : mid + 54);
  g.globalAlpha = 1;
}

async function send(canvas, name) {
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
  const file = new File([blob], name, { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  download(blob, name);
  toast('Picture saved');
}
const save = async (canvas, name) => { download(await new Promise((r) => canvas.toBlob(r, 'image/png')), name); toast('Picture saved'); };
const canSend = () => { try { return !!navigator.canShare?.({ files: [new File(['x'], 'x.png', { type: 'image/png' })] }); } catch { return false; } };
const actions = () => `<div class="row-end"><button class="btn ${canSend() ? 'ghost' : 'solid'}" data-s="save">${icon('download')}Save picture</button>${canSend() ? `<button class="btn solid" data-s="send">${icon('share')}Share</button>` : ''}</div>`;
const fileName = (s) => `${s.replace(/[\\/:*?"<>|]+/g, '').trim().slice(0, 60) || 'Margin'}.png`;
const group = (key, cur, opts) => `<div class="seg" data-g="${key}">${opts.map(([v, l]) => `<button data-v="${v}" aria-pressed="${v === cur}">${l}</button>`).join('')}</div>`;

export async function quoteSheet({ text, color = 'yellow', book }) {
  text = String(text || '').replace(/\s+/g, ' ').trim();
  if (!text) return;
  const o = { text, color: MARK[color] ? color : 'yellow', book, size: 'story', ground: 'paper' };
  const canvas = document.createElement('canvas');
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'Preview of the picture');
  const s = sheet({ title: 'Share this passage', className: 'share', wide: true, body: `<div class="share-grid"><div class="share-view"></div><div class="share-set">
    ${group('size', o.size, [['story', 'Story'], ['square', 'Square post']])}
    ${group('ground', o.ground, [['paper', 'Paper'], ['ink', 'Night'], ['colour', 'Colour']])}
    <div class="share-dots" role="group" aria-label="Colour">${Object.keys(MARK).map((c) => `<button class="dot c-${c}${c === o.color ? ' on' : ''}" data-c="${c}" aria-label="${c}"></button>`).join('')}</div>
    ${actions()}</div></div>` });
  s.body.querySelector('.share-view').append(canvas);
  const [cover] = await Promise.all([coverImage(book), fonts(text)]);
  const draw = () => drawQuote(canvas, { ...o, cover });
  draw();
  s.body.addEventListener('click', (e) => {
    const v = e.target.closest('[data-v]'), c = e.target.closest('[data-c]')?.dataset.c, a = e.target.closest('[data-s]')?.dataset.s;
    if (v) { const g = v.closest('[data-g]'); o[g.dataset.g] = v.dataset.v; g.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b === v)); draw(); }
    if (c) { o.color = c; s.body.querySelectorAll('[data-c]').forEach((b) => b.classList.toggle('on', b.dataset.c === c)); draw(); }
    if (a) (a === 'send' ? send : save)(canvas, fileName(`${book?.title || 'Quote'} quote`));
  });
}

/* ---------- a year of reading ---------- */
export async function yearInfo(year) {
  const log = (await readingLog()).filter((l) => l.day.startsWith(`${year}-`) && l.seconds > 0);
  const inYear = (t) => t && new Date(t).getFullYear() === year;
  const months = Array(12).fill(0);
  let seconds = 0, pages = 0, best = 0, run = 0, prev = null, top = null;
  for (const l of log.sort((a, b) => a.day.localeCompare(b.day))) {
    months[+l.day.slice(5, 7) - 1] += l.seconds;
    seconds += l.seconds; pages += l.pages || 0;
    const t = parseDay(l.day).getTime();
    run = prev != null && Math.round((t - prev) / 864e5) === 1 ? run + 1 : 1;
    best = Math.max(best, run); prev = t;
    if (!top || l.seconds > top.seconds) top = l;
  }
  const finished = state.books.filter((b) => b.status === 'finished' && inYear(b.finishedAt)).sort((a, b) => a.finishedAt - b.finishedAt);
  const marks = (await allAnnotations()).filter((a) => inYear(a.createdAt));
  return { year, months, seconds, pages, best, top, days: log.length, finished, highlights: marks.filter((a) => a.type === 'highlight').length, words: new Set(marks.filter((a) => a.type === 'word').map((a) => (a.text || '').toLowerCase())).size };
}

const hours = (s) => (s >= 36000 ? [Math.round(s / 3600), 'hours read'] : s >= 3600 ? [(s / 3600).toFixed(1).replace('.0', ''), 'hours read'] : [Math.max(1, Math.round(s / 60)), 'minutes read']);

function drawYear(c, y, name) {
  const [W, H] = SIZES.story;
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = MARK.yellow; g.fillRect(0, 0, W, H);
  const m = 84;
  g.fillStyle = INK;
  g.letterSpacing = '-20px';
  g.font = `800 400px ${UI}`;
  g.font = `800 ${Math.floor(400 * Math.min(1.15, (W - m * 2 + 20) / g.measureText(String(y.year)).width))}px ${UI}`;
  g.fillText(String(y.year), m - 18, 430);
  g.letterSpacing = '0px';
  g.font = `800 62px ${UI}`;
  g.fillText(clip(g, name ? `${name}’s year in books` : 'My year in books', W - m * 2), m, 545);
  // Twelve months as spines on a shelf: the taller the spine, the more was read.
  const titles = y.finished.slice(-3).map((b) => b.title);
  const low = titles.length ? 0 : 120; // no titles to list: the shelf and numbers take the room
  const shelf = 1110 + low, tall = 430 + low, max = Math.max(...y.months, 1), gap = 10, w = (W - m * 2 - gap * 11) / 12;
  y.months.forEach((sec, i) => {
    const x = m + i * (w + gap);
    if (sec) {
      const [a, b] = coverTone(`${i * 7 + 3}`);
      const ht = Math.max(46, (sec / max) * tall);
      g.fillStyle = a; g.fillRect(x, shelf - ht, w, ht);
      g.fillStyle = b; g.fillRect(x, shelf - ht + Math.min(28, ht * 0.25), w, Math.min(16, ht * 0.12));
    }
    g.fillStyle = INK; g.font = `600 28px ${UI}`; g.textAlign = 'center';
    g.fillText(new Date(2024, i, 1).toLocaleDateString(undefined, { month: 'narrow' }), x + w / 2, shelf + 62);
  });
  g.fillStyle = INK; g.fillRect(m - 24, shelf, W - m * 2 + 48, 16);
  g.textAlign = 'left';
  // The numbers, only the ones that say something.
  const facts = [hours(y.seconds), [y.finished.length, y.finished.length === 1 ? 'book finished' : 'books finished'], [y.best, y.best === 1 ? 'day in a row' : 'days in a row'], [y.highlights, y.highlights === 1 ? 'passage marked' : 'passages marked'], [y.words, y.words === 1 ? 'word learned' : 'words looked up'], [y.pages, 'pages turned']].filter(([n]) => +n > 0).slice(0, 4);
  facts.forEach(([n, l], i) => {
    const x = m + (i % 2) * ((W - m * 2) / 2 + 10), yy = 1330 + low + Math.floor(i / 2) * 190;
    g.font = `800 112px ${UI}`; g.letterSpacing = '-5px'; g.fillText(Number(n).toLocaleString(), x, yy); g.letterSpacing = '0px';
    g.font = `600 36px ${UI}`; g.fillText(l, x, yy + 52);
  });
  g.font = `500 42px ${READ}`;
  titles.forEach((t, i) => g.fillText(clip(g, t, W - m * 2), m, 1680 + i * 56));
  g.font = `600 28px ${UI}`;
  g.globalAlpha = 0.75; g.fillText(SITE, m, H - 70); g.globalAlpha = 1;
}

export async function yearSheet(year) {
  const y = await yearInfo(year);
  const name = state.user?.name?.split(' ')[0] || '';
  const canvas = document.createElement('canvas');
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', `Your ${year} in books`);
  const big = y.top ? `Your biggest day was ${parseDay(y.top.day).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })}, with ${Math.max(1, Math.round(y.top.seconds / 60))} minutes. ` : '';
  const s = sheet({ title: `Your ${year} in books`, className: 'share', wide: true, body: `<div class="share-grid"><div class="share-view"></div><div class="share-set"><p>${big}You read on ${y.days} ${y.days === 1 ? 'day' : 'days'}.</p>
    ${name ? `<label class="switch"><input type="checkbox" data-name checked><span>Show my name on the picture</span></label>` : ''}${actions()}</div></div>` });
  s.body.querySelector('.share-view').append(canvas);
  await fonts('My year in books 0123456789');
  let shown = name;
  drawYear(canvas, y, shown);
  s.body.addEventListener('change', (e) => { if (e.target.matches('[data-name]')) { shown = e.target.checked ? name : ''; drawYear(canvas, y, shown); } });
  s.body.addEventListener('click', (e) => { const a = e.target.closest('[data-s]')?.dataset.s; if (a) (a === 'send' ? send : save)(canvas, fileName(`My ${year} in books`)); });
}
export const thisYear = () => +dayKey().slice(0, 4);
