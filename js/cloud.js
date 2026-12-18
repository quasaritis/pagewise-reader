// Accounts and sync through Supabase. The app works fully without it (guest mode);
// signing in backs up the library, progress, highlights and reading time, and syncs them across devices.
import { loadScript, debounce } from './util.js';
import { db } from './db.js';
import { state, on, emit, getBook, forgetCover } from './store.js';

export const SUPABASE_URL = 'https://pnwwqganoobxckmkjyvt.supabase.co';
// Public "anon" key: safe to ship in a web page, row-level security protects every row.
export const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBud3dxZ2Fub29ieGNrbWtqeXZ0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc1MzIxNjksImV4cCI6MjExMzEwODE2OX0.JDTv7SSGGcD9gFwCdN6gB6eF72Lq-6MQelaXpnEDj4I';
export const FUNCTIONS_URL = `${SUPABASE_URL}/functions/v1`;
const BUCKET = 'books';
const MAX_UPLOAD = 50 * 1024 * 1024;
const BASE = new URL('../', import.meta.url).href;

let sb = null;
export const sync = { status: 'idle', lastSync: 0, error: '' }; // idle | syncing | offline | error

function setStatus(status, error = '') {
  sync.status = status;
  sync.error = error;
  emit('sync', { ...sync });
}

export async function client() {
  if (sb) return sb;
  await loadScript(BASE + 'lib/supabase.js');
  sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: 'margin-auth' },
  });
  return sb;
}

const toUser = (u) => u && ({
  id: u.id,
  email: u.email,
  name: u.user_metadata?.full_name || u.user_metadata?.name || (u.email || '').split('@')[0],
  avatar: u.user_metadata?.avatar_url || u.user_metadata?.picture || '',
  provider: u.app_metadata?.provider || 'email',
});

/* ---------------- auth ---------------- */
export async function initAuth() {
  let c;
  try { c = await client(); } catch { setStatus('offline'); return null; }
  // Finish a Google sign-in that came back with ?code=
  // The client itself trades a returning ?code= for a session (detectSessionInUrl); wait for it, then tidy the address.
  const url = new URL(location.href);
  if (url.searchParams.get('code')) {
    await c.auth.getSession().catch(() => {});
    url.searchParams.delete('code');
    history.replaceState(null, '', url.pathname + url.hash);
  }
  if (url.searchParams.get('error_description')) {
    emit('auth-error', url.searchParams.get('error_description'));
    url.searchParams.delete('error'); url.searchParams.delete('error_code'); url.searchParams.delete('error_description');
    history.replaceState(null, '', url.pathname + url.hash);
  }
  const { data } = await c.auth.getSession().catch(() => ({ data: {} }));
  state.user = toUser(data?.session?.user) || null;
  c.auth.onAuthStateChange((event, session) => {
    const before = state.user?.id;
    state.user = toUser(session?.user) || null;
    if (state.user?.id !== before) {
      emit('auth', state.user);
      if (state.user) startSync(true);
    }
  });
  if (state.user) startSync(false);
  return state.user;
}

export async function signInEmail(email, password) {
  const c = await client();
  const { error } = await c.auth.signInWithPassword({ email: email.trim(), password });
  if (error) throw new Error(/invalid/i.test(error.message) ? 'That email and password do not match. Check them, or create an account.' : error.message);
}

export async function signUpEmail(name, email, password) {
  const res = await fetch(`${FUNCTIONS_URL}/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` },
    body: JSON.stringify({ name, email, password }),
  }).catch(() => null);
  if (!res) throw new Error('Could not reach the server. Check your internet connection.');
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Could not create the account.');
  await signInEmail(email, password);
}

export async function googleAvailable() {
  try {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/settings`, { headers: { apikey: SUPABASE_KEY } });
    const j = await r.json();
    return !!j?.external?.google;
  } catch { return false; }
}

export async function signInGoogle() {
  const c = await client();
  const redirectTo = location.origin + location.pathname;
  const { error } = await c.auth.signInWithOAuth({ provider: 'google', options: { redirectTo, queryParams: { prompt: 'select_account' } } });
  if (error) throw error;
}

export async function changePassword(password) {
  const c = await client();
  const { error } = await c.auth.updateUser({ password });
  if (error) throw error;
}

export async function updateName(name) {
  const c = await client();
  const { data, error } = await c.auth.updateUser({ data: { full_name: name } });
  if (error) throw error;
  state.user = toUser(data.user);
  emit('auth', state.user);
}

export async function signOut({ clearLocal = false } = {}) {
  const c = await client();
  await pushNow().catch(() => {});
  await c.auth.signOut().catch(() => {});
  state.user = null;
  // Books stay on this device unless asked; they remain tied to this account,
  // so a different account signing in later does not inherit them.
  if (clearLocal) { await wipeLocal(); await db.kvSet('owner', null); }
  emit('auth', null);
}

export async function wipeLocal() {
  for (const s of ['books', 'files', 'covers', 'annotations', 'log']) await db.clear(s);
  for (const b of state.books) forgetCover(b.id);
  state.books = [];
  await db.kvSet('syncQueue', null);
  await db.kvSet('lastPull', 0);
  emit('books');
  emit('log');
}

/* ---------------- sync queue ---------------- */
let queue = null;
async function loadQueue() {
  if (queue) return queue;
  const q = (await db.kvGet('syncQueue')) || {};
  queue = { books: new Set(q.books || []), anns: new Set(q.anns || []), delBooks: new Map(q.delBooks || []), delAnns: new Set(q.delAnns || []), log: new Set(q.log || []), settings: !!q.settings };
  return queue;
}
const saveQueue = debounce(async () => {
  const q = await loadQueue();
  db.kvSet('syncQueue', { books: [...q.books], anns: [...q.anns], delBooks: [...q.delBooks], delAnns: [...q.delAnns], log: [...q.log], settings: q.settings });
}, 300);

let applyingRemote = false;
on('change', async (e) => {
  if (applyingRemote) return;
  const q = await loadQueue();
  const d = e.detail;
  if (d.kind === 'book') q.books.add(d.id);
  if (d.kind === 'book-delete') { q.books.delete(d.id); q.delBooks.set(d.id, d.remoteFile || ''); }
  if (d.kind === 'annotation') q.anns.add(d.id);
  if (d.kind === 'annotation-delete') { q.anns.delete(d.id); q.delAnns.add(d.id); }
  if (d.kind === 'log') q.log.add(d.day);
  if (d.kind === 'settings') q.settings = true;
  saveQueue();
  if (state.user) schedulePush();
});

const schedulePush = debounce(() => pushNow().catch(() => {}), 2500);

const bookRow = (b, uid) => {
  const { hasFile, ...data } = b; // whether the file is on *this* device is local knowledge
  return { user_id: uid, id: b.id, data, file_path: b.remoteFile || null, deleted: false, updated_at: new Date().toISOString() };
};

let pushing = null;
export async function pushNow() {
  if (!state.user) return;
  if (pushing) return pushing;
  pushing = (async () => {
    const c = await client();
    const uid = state.user.id;
    const q = await loadQueue();
    setStatus('syncing');
    try {
      // Book files first, so the rows carry their storage path.
      for (const id of [...q.books]) {
        const b = getBook(id);
        if (!b) { q.books.delete(id); continue; }
        if (state.settings.cloudFiles && b.hasFile && !b.remoteFile && b.size <= MAX_UPLOAD) await uploadFile(c, uid, b);
        if (b.hasCover && !b.coverPath) await uploadCover(c, uid, b);
      }
      const books = [...q.books].map(getBook).filter(Boolean).map((b) => bookRow(b, uid));
      if (books.length) { const { error } = await c.from('books').upsert(books); if (error) throw error; }
      q.books.clear();
      if (q.delBooks.size) {
        const rows = [...q.delBooks.keys()].map((id) => ({ user_id: uid, id, data: {}, deleted: true, file_path: null, updated_at: new Date().toISOString() }));
        const { error } = await c.from('books').upsert(rows);
        if (error) throw error;
        const paths = [...q.delBooks.entries()].flatMap(([id, p]) => [p, `${uid}/${id}.cover.jpg`]).filter(Boolean);
        if (paths.length) await c.storage.from(BUCKET).remove(paths).catch(() => {});
        q.delBooks.clear();
      }
      if (q.anns.size) {
        const rows = [];
        for (const id of q.anns) { const a = await db.get('annotations', id); if (a) rows.push({ user_id: uid, id, book_id: a.bookId, data: a, deleted: false, updated_at: new Date().toISOString() }); }
        if (rows.length) { const { error } = await c.from('annotations').upsert(rows); if (error) throw error; }
        q.anns.clear();
      }
      if (q.delAnns.size) {
        const rows = [...q.delAnns].map((id) => ({ user_id: uid, id, book_id: '', data: {}, deleted: true, updated_at: new Date().toISOString() }));
        const { error } = await c.from('annotations').upsert(rows);
        if (error) throw error;
        q.delAnns.clear();
      }
      if (q.log.size) {
        const rows = [];
        for (const day of q.log) { const r = await db.get('log', day); if (r) rows.push({ user_id: uid, day, seconds: r.seconds, pages: r.pages, updated_at: new Date().toISOString() }); }
        if (rows.length) { const { error } = await c.from('reading_log').upsert(rows); if (error) throw error; }
        q.log.clear();
      }
      if (q.settings) {
        const { error } = await c.from('user_settings').upsert({ user_id: uid, data: state.settings, updated_at: new Date().toISOString() });
        if (error) throw error;
        q.settings = false;
      }
      saveQueue();
      sync.lastSync = Date.now();
      setStatus('idle');
    } catch (err) {
      console.warn('sync push', err);
      saveQueue();
      setStatus(navigator.onLine ? 'error' : 'offline', err.message || String(err));
    }
  })();
  try { await pushing; } finally { pushing = null; }
}

async function uploadFile(c, uid, b) {
  const blob = (await db.get('files', b.id))?.blob;
  if (!blob) return;
  const path = `${uid}/${b.id}.${(b.ext || 'bin').replace(/[^a-z0-9]/gi, '') || 'bin'}`;
  const { error } = await c.storage.from(BUCKET).upload(path, blob, { upsert: true, contentType: blob.type || 'application/octet-stream' });
  if (error) { console.warn('upload', error.message); return; }
  b.remoteFile = path;
  await db.put('books', b);
}

async function uploadCover(c, uid, b) {
  const blob = (await db.get('covers', b.id))?.blob;
  if (!blob) return;
  const path = `${uid}/${b.id}.cover.jpg`;
  const { error } = await c.storage.from(BUCKET).upload(path, blob, { upsert: true, contentType: 'image/jpeg' });
  if (!error) { b.coverPath = path; await db.put('books', b); }
}

/* ---------------- pull ---------------- */
export async function pullNow() {
  if (!state.user) return;
  const c = await client();
  const uid = state.user.id;
  const key = `lastPull:${uid}`;
  const since = (await db.kvGet(key, 0)) || 0;
  const sinceIso = new Date(Math.max(0, since - 120000)).toISOString();
  setStatus('syncing');
  try {
    const [books, anns, log, settings] = await Promise.all([
      c.from('books').select('*').gt('updated_at', sinceIso),
      c.from('annotations').select('*').gt('updated_at', sinceIso),
      c.from('reading_log').select('*').gt('updated_at', sinceIso),
      c.from('user_settings').select('*').maybeSingle(),
    ]);
    for (const r of [books, anns, log]) if (r.error) throw r.error;
    applyingRemote = true;
    let changedBooks = false;
    for (const row of books.data || []) {
      const local = state.books.find((b) => b.id === row.id);
      if (row.deleted) {
        if (local) {
          state.books = state.books.filter((b) => b.id !== row.id);
          await Promise.all([db.del('books', row.id), db.del('files', row.id), db.del('covers', row.id)]);
          forgetCover(row.id);
          changedBooks = true;
        }
        continue;
      }
      const remote = row.data || {};
      if (local && (local.updatedAt || 0) >= (remote.updatedAt || 0)) continue;
      const merged = { ...(local || {}), ...remote, id: row.id, remoteFile: row.file_path || remote.remoteFile || null, hasFile: local?.hasFile || false };
      if (!local) {
        merged.hasCover = false;
        if (remote.coverPath) {
          const { data: blob } = await c.storage.from(BUCKET).download(remote.coverPath).catch(() => ({}));
          if (blob) { await db.put('covers', { id: row.id, blob }); merged.hasCover = true; }
        }
        state.books.push(merged);
      } else Object.assign(local, merged);
      await db.put('books', local || merged);
      changedBooks = true;
    }
    for (const row of anns.data || []) {
      if (row.deleted) { await db.del('annotations', row.id); continue; }
      const local = await db.get('annotations', row.id);
      if (local && (local.updatedAt || 0) >= (row.data?.updatedAt || 0)) continue;
      await db.put('annotations', { ...row.data, id: row.id });
    }
    for (const row of log.data || []) {
      const local = await db.get('log', row.day);
      if (!local || row.seconds > local.seconds) await db.put('log', { day: row.day, seconds: Math.max(row.seconds, local?.seconds || 0), pages: Math.max(row.pages, local?.pages || 0) });
    }
    if (settings.data?.data && since === 0) {
      Object.assign(state.settings, settings.data.data);
      await db.kvSet('settings', state.settings);
      emit('settings', settings.data.data);
    }
    applyingRemote = false;
    await db.kvSet(key, Date.now());
    if (changedBooks) emit('books');
    emit('annotations', {});
    emit('log');
    sync.lastSync = Date.now();
    setStatus('idle');
  } catch (err) {
    applyingRemote = false;
    console.warn('sync pull', err);
    setStatus(navigator.onLine ? 'error' : 'offline', err.message || String(err));
  }
}

let syncTimer;
export async function startSync(fresh) {
  if (!state.user) return;
  const owner = await db.kvGet('owner');
  if (owner && owner !== state.user.id) {
    // Another account's books are on this device: start this account clean.
    emit('owner-switch');
    await wipeLocal();
  }
  await db.kvSet('owner', state.user.id);
  if (fresh || !owner) {
    // First sign-in on this device: offer everything already here to the account.
    const q = await loadQueue();
    state.books.forEach((b) => q.books.add(b.id));
    for (const a of await db.all('annotations')) q.anns.add(a.id);
    for (const l of await db.all('log')) q.log.add(l.day);
    saveQueue();
  }
  await pullNow();
  await pushNow();
  clearInterval(syncTimer);
  syncTimer = setInterval(() => { if (document.visibilityState === 'visible') pullNow().then(pushNow); }, 4 * 60 * 1000);
}

addEventListener('online', () => { if (state.user) pushNow(); });
addEventListener('focus', debounce(() => { if (state.user && Date.now() - sync.lastSync > 60000) pullNow(); }, 1000));

/* ---------------- files for books that live in the cloud ---------------- */
export async function ensureBookFile(book, onProgress = () => {}) {
  const have = (await db.get('files', book.id))?.blob;
  if (have) return have;
  if (!book.remoteFile) throw new Error(book.source && book.source !== 'upload' ? 'This book is not downloaded on this device.' : 'This book was added on another device without a cloud copy. Open it there, or add the file again here.');
  if (!state.user) throw new Error('Sign in to download this book from your cloud library.');
  const c = await client();
  onProgress('Downloading from your cloud library');
  const { data, error } = await c.storage.from(BUCKET).download(book.remoteFile);
  if (error || !data) throw new Error('Could not download this book. Check your connection and try again.');
  await db.put('files', { id: book.id, blob: data });
  book.hasFile = true;
  await db.put('books', book);
  emit('books');
  return data;
}

/* ---------------- fetching free books (with a CORS-safe fallback) ---------------- */
export async function fetchBook(url, onProgress = () => {}) {
  const attempt = async (u, viaProxy) => {
    const res = await fetch(u, viaProxy ? { headers: { apikey: SUPABASE_KEY } } : {});
    if (!res.ok) throw new Error(res.status === 413 ? 'This file is too big to download here (over 120 MB).' : res.status === 404 ? 'The library no longer has this file.' : `The library answered ${res.status}. Try again later.`);
    const total = Number(res.headers.get('content-length') || 0);
    if (!res.body?.getReader) return res.blob();
    const reader = res.body.getReader();
    const chunks = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      got += value.length;
      onProgress(total ? `Downloading ${Math.round((got / total) * 100)}%` : `Downloading ${(got / 1048576).toFixed(1)} MB`);
    }
    return new Blob(chunks, { type: res.headers.get('content-type') || '' });
  };
  try { return await attempt(url, false); } catch {
    return attempt(`${FUNCTIONS_URL}/book-proxy?url=${encodeURIComponent(url)}`, true);
  }
}
