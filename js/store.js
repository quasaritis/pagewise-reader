// App state on top of IndexedDB, with change events that cloud sync listens to.
import { db } from './db.js';
import { uid, dayKey } from './util.js';

const bus = new EventTarget();
export const on = (type, fn) => { bus.addEventListener(type, fn); return () => bus.removeEventListener(type, fn); };
export const emit = (type, detail) => bus.dispatchEvent(new CustomEvent(type, { detail }));

export const DEFAULT_SETTINGS = {
  theme: 'system',          // system | light | dark
  readerTheme: 'match',     // match | paper | sepia | night | black
  fontSize: 19,
  lineHeight: 1.6,
  font: 'literata',         // literata | grotesk | atkinson | system
  margins: 'normal',        // narrow | normal | wide
  pdfMode: 'paged',         // paged | scroll
  spread: 'auto',           // auto | single | double
  flip: true,               // page-turn animation
  goalMinutes: 20,
  yearGoal: 0,              // books to finish this year; 0 is no goal
  ambientVolume: 45,        // background sounds, 5..100
  highlightColor: 'yellow',
  penColor: 'blue',         // black | red | blue | green | marker
  penSize: 1,               // 0 thin, 1 medium, 2 thick
  speedWpm: 300,
  ocrLang: 'eng', // text from pictures: eng, hin or eng+hin
  recap: true, // after a day away, show the lines just before the page,            // speed reading, 100..800
  meaningLang: 'hi',
  tapZones: true,
  warmth: 0,                // 0..60 warm night filter
  dim: 0,                   // 0..60 extra dimming
  cloudFiles: true,         // back up book files to the cloud when signed in
};

export const state = {
  books: [],
  settings: { ...DEFAULT_SETTINGS },
  user: null,               // { id, email, name, avatar } when signed in
  guest: false,
  ready: false,
};

export async function loadState() {
  const [books, settings, guest] = await Promise.all([db.all('books'), db.kvGet('settings', {}), db.kvGet('guest', false)]);
  state.books = books.filter((b) => !b.deleted);
  state.settings = { ...DEFAULT_SETTINGS, ...settings };
  state.guest = guest;
  state.ready = true;
}

/* ---------- books ---------- */
export const getBook = (id) => state.books.find((b) => b.id === id);

export async function addBook(meta, file, cover) {
  const now = Date.now();
  const book = {
    id: meta.id || uid('b'),
    title: meta.title || 'Untitled',
    author: meta.author || '',
    format: meta.format,
    kind: meta.kind,
    ext: meta.ext || '',
    size: file ? file.size : meta.size || 0,
    pages: meta.pages || 0,
    location: null,
    progress: 0,
    status: 'new',
    pinned: false,
    favorite: false,
    addedAt: now,
    lastOpened: 0,
    finishedAt: 0,
    readSeconds: 0,
    hasFile: !!file,
    hasCover: !!cover,
    remoteFile: meta.remoteFile || null,
    source: meta.source || 'upload',
    sourceUrl: meta.sourceUrl || '',
    rtl: !!meta.rtl,
    view: meta.view || null,
    updatedAt: now,
  };
  if (file) await db.put('files', { id: book.id, blob: file, name: meta.fileName || '' });
  if (cover) await db.put('covers', { id: book.id, blob: cover });
  await db.put('books', book);
  state.books.push(book);
  emit('books');
  emit('change', { kind: 'book', id: book.id, file: !!file });
  return book;
}

export async function updateBook(id, patch, { silent = false, sync = true } = {}) {
  const b = getBook(id);
  if (!b) return null;
  Object.assign(b, patch, { updatedAt: Date.now() });
  await db.put('books', b);
  if (!silent) emit('books');
  if (sync) emit('change', { kind: 'book', id });
  return b;
}

export async function removeBook(id) {
  const b = getBook(id);
  if (!b) return;
  state.books = state.books.filter((x) => x.id !== id);
  await Promise.all([db.del('books', id), db.del('files', id), db.del('covers', id), db.del('kv', `ocr:${id}`)]);
  const anns = await db.byIndex('annotations', 'bookId', id);
  for (const a of anns) await db.del('annotations', a.id);
  emit('books');
  emit('change', { kind: 'book-delete', id, remoteFile: b.remoteFile });
  return b;
}

export async function restoreBook(book, file, cover, anns = []) {
  await db.put('books', book);
  if (file) await db.put('files', { id: book.id, blob: file });
  if (cover) await db.put('covers', { id: book.id, blob: cover });
  if (anns.length) await db.putMany('annotations', anns);
  state.books.push(book);
  emit('books');
  emit('change', { kind: 'book', id: book.id, file: !!file });
  for (const a of anns) emit('change', { kind: 'annotation', id: a.id });
}

export const getFile = async (id) => (await db.get('files', id))?.blob || null;
export const getCover = async (id) => (await db.get('covers', id))?.blob || null;

const coverUrls = new Map();
export async function coverURL(id) {
  if (coverUrls.has(id)) return coverUrls.get(id);
  const blob = await getCover(id);
  const url = blob ? URL.createObjectURL(blob) : '';
  coverUrls.set(id, url);
  return url;
}
export function forgetCover(id) {
  const u = coverUrls.get(id);
  if (u) URL.revokeObjectURL(u);
  coverUrls.delete(id);
}
export async function setCover(id, blob) {
  forgetCover(id);
  await db.put('covers', { id, blob });
  await updateBook(id, { hasCover: true });
}

/* ---------- annotations: highlights, notes, pins, bookmarks ---------- */
export const annotationsFor = async (bookId) => (await db.byIndex('annotations', 'bookId', bookId)).filter((a) => !a.deleted).sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.createdAt - b.createdAt);
export const allAnnotations = async () => (await db.all('annotations')).filter((a) => !a.deleted);

export async function saveAnnotation(a) {
  const now = Date.now();
  const item = { id: a.id || uid('a'), createdAt: a.createdAt || now, ...a, updatedAt: now };
  await db.put('annotations', item);
  emit('annotations', { bookId: item.bookId });
  emit('change', { kind: 'annotation', id: item.id });
  return item;
}

export async function deleteAnnotation(id) {
  const a = await db.get('annotations', id);
  if (!a) return null;
  await db.del('annotations', id);
  emit('annotations', { bookId: a.bookId });
  emit('change', { kind: 'annotation-delete', id });
  return a;
}

/* ---------- reading log ---------- */
export async function logReading(seconds, pages = 0) {
  if (seconds <= 0 && pages <= 0) return;
  const day = dayKey();
  const row = (await db.get('log', day)) || { day, seconds: 0, pages: 0 };
  row.seconds += Math.round(seconds);
  row.pages += pages;
  row.updatedAt = Date.now();
  await db.put('log', row);
  emit('log');
  emit('change', { kind: 'log', day });
}
export const readingLog = () => db.all('log');

/* ---------- settings ---------- */
export async function setSettings(patch) {
  Object.assign(state.settings, patch);
  await db.kvSet('settings', state.settings);
  emit('settings', patch);
  emit('change', { kind: 'settings' });
}

export async function setGuest(v) {
  state.guest = v;
  await db.kvSet('guest', v);
}
