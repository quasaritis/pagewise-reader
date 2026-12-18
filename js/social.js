// The public side of Margin: book pages, ratings, reviews, shelves and profiles, shared through Supabase.
// Reading files, highlights and notes stay private; only what a person writes here is public.
import { client, FUNCTIONS_URL, SUPABASE_KEY } from './cloud.js';
import { state, emit } from './store.js';

export const STATUS = { want: 'Want to read', reading: 'Reading', read: 'Read' };
const WORK_ID = /^(ol|pg|ia):[A-Za-z0-9._-]{1,120}$/;
export const isWorkId = (id) => WORK_ID.test(id || '');

/* ---------------- the shared book catalogue ---------------- */
const works = new Map();
export const cachedWork = (id) => works.get(id);

// Returns the works in the order asked; ones not in the catalogue yet are fetched from their library first.
export async function getWorks(ids) {
  ids = [...new Set(ids.filter(isWorkId))];
  const need = ids.filter((id) => !works.has(id));
  if (need.length) {
    const sb = await client();
    const { data } = await sb.from('works').select('*').in('id', need);
    (data || []).forEach((w) => works.set(w.id, w));
    const still = need.filter((id) => !works.has(id));
    for (let i = 0; i < still.length; i += 20) {
      const r = await fetch(`${FUNCTIONS_URL}/work`, {
        method: 'POST',
        headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: still.slice(i, i + 20) }),
      }).catch(() => null);
      const j = r?.ok ? await r.json().catch(() => null) : null;
      (j?.works || []).forEach((w) => works.set(w.id, w));
    }
  }
  return ids.map((id) => works.get(id)).filter(Boolean);
}
export const getWork = async (id) => (await getWorks([id]))[0] || null;

// The catalogue id for a book from Discover or the library, preferring Open Library so that every
// edition of a book (Gutenberg, Archive, Open Library) shares one page and one set of ratings.
const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim();
const resolved = new Map();
export function sourceWorkId(book) {
  const u = book?.sourceUrl || book?.page || '';
  let m;
  if ((m = u.match(/openlibrary\.org\/works\/(OL\d+W)/))) return `ol:${m[1]}`;
  if ((m = u.match(/gutenberg\.org\/ebooks\/(\d+)/))) return `pg:${m[1]}`;
  if ((m = u.match(/archive\.org\/details\/([A-Za-z0-9._-]+)/))) return `ia:${m[1]}`;
  return '';
}
export async function resolveWork(book) {
  if (book?.workId && isWorkId(book.workId)) return book.workId;
  const direct = sourceWorkId(book);
  if (direct.startsWith('ol:')) return direct;
  const key = `${norm(book.title)}|${norm(book.author)}`;
  if (resolved.has(key)) return resolved.get(key) || direct;
  let found = '';
  try {
    const title = norm(book.title).split(' ').slice(0, 8).join(' ');
    if (title) {
      const p = new URLSearchParams({ title, limit: '5', fields: 'key,title,author_name' });
      const author = norm(book.author).split(' ').slice(-1)[0];
      if (author) p.set('author', author);
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 5000);
      const r = await fetch(`https://openlibrary.org/search.json?${p}`, { signal: ctrl.signal }).finally(() => clearTimeout(t));
      const docs = (await r.json()).docs || [];
      const want = norm(book.title);
      const hit = docs.find((d) => { const t2 = norm(d.title); return t2 === want || want.startsWith(t2 + ' ') || t2.startsWith(want + ' '); });
      if (hit?.key) found = `ol:${hit.key.split('/').pop()}`;
    }
  } catch { /* offline or slow: fall back to the source's own id */ }
  resolved.set(key, found);
  return found || direct;
}

// Every book in print, not only free ones: Open Library's whole catalogue.
export async function searchBooks(q, signal) {
  const p = new URLSearchParams({ q, limit: '24', fields: 'key,title,author_name,first_publish_year,cover_i,ratings_average,edition_count' });
  const r = await fetch(`https://openlibrary.org/search.json?${p}`, { signal });
  if (!r.ok) throw new Error('Open Library did not answer.');
  return ((await r.json()).docs || []).filter((d) => d.key?.startsWith('/works/')).map((d) => ({
    id: `ol:${d.key.split('/').pop()}`,
    title: d.title,
    authors: (d.author_name || []).slice(0, 2),
    year: d.first_publish_year || null,
    cover_url: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : '',
  }));
}

/* ---------------- ratings across everyone ---------------- */
export async function workStats(ids) {
  if (!ids.length) return new Map();
  const sb = await client();
  const { data } = await sb.rpc('work_stats', { ids: ids.slice(0, 100) });
  return new Map((data || []).map((s) => [s.work_id, s]));
}

/* ---------------- my profile and shelf ---------------- */
let me = null;
const myShelf = new Map();
let shelfLoaded = '';

export async function myProfile(force = false) {
  if (!state.user) return null;
  if (me && me.id === state.user.id && !force) return me;
  const sb = await client();
  const { data } = await sb.from('profiles').select('*').eq('id', state.user.id).maybeSingle();
  me = data || null;
  return me;
}

export async function loadMyShelf(force = false) {
  if (!state.user) { myShelf.clear(); shelfLoaded = ''; return myShelf; }
  if (shelfLoaded === state.user.id && !force) return myShelf;
  const sb = await client();
  const { data, error } = await sb.from('shelf').select('*').eq('user_id', state.user.id);
  if (error) throw new Error('Could not load your shelf.');
  myShelf.clear();
  (data || []).forEach((r) => myShelf.set(r.work_id, r));
  shelfLoaded = state.user.id;
  return myShelf;
}
export const myEntry = (workId) => myShelf.get(workId) || null;

// Save part of my entry for a book: { status, rating, liked, review, spoiler, finished_on }.
export async function saveEntry(workId, patch) {
  if (!state.user) throw new Error('Sign in to rate and review books.');
  if (!isWorkId(workId)) throw new Error('Unknown book.');
  await getWork(workId);
  const sb = await client();
  const prev = myShelf.get(workId);
  const row = { status: prev?.status || 'read', ...patch, work_id: workId, user_id: state.user.id };
  const { data, error } = await sb.from('shelf').upsert(row, { onConflict: 'user_id,work_id' }).select().single();
  if (error) throw new Error(error.message.includes('check') ? 'That review is too long.' : 'Could not save. Check your connection and try again.');
  myShelf.set(workId, data);
  emit('shelf', { workId, entry: data });
  return data;
}

export async function removeEntry(workId) {
  const sb = await client();
  const { error } = await sb.from('shelf').delete().eq('user_id', state.user.id).eq('work_id', workId);
  if (error) throw new Error('Could not remove it. Try again.');
  myShelf.delete(workId);
  emit('shelf', { workId, entry: null });
}

export async function updateProfile(patch) {
  const sb = await client();
  const { data, error } = await sb.from('profiles').update(patch).eq('id', state.user.id).select().single();
  if (error) {
    if (/duplicate|unique/i.test(error.message)) throw new Error('That username is taken. Try another.');
    if (/instagram/i.test(error.message)) throw new Error('That Instagram username does not look right.');
    if (/check/i.test(error.message)) throw new Error('Usernames are 3 to 20 letters, numbers or _ (lowercase).');
    throw new Error('Could not save your profile. Try again.');
  }
  me = data;
  emit('profile', data);
  return data;
}

/* ---------------- other people ---------------- */
const PROFILE_COLS = 'id, username, display_name, avatar_url, bio, favourites, is_public, instagram, created_at';

export async function profileByUsername(username) {
  const sb = await client();
  const { data } = await sb.from('profiles').select(PROFILE_COLS).eq('username', String(username).toLowerCase()).maybeSingle();
  return data || null;
}

export async function userShelf(userId, { status, reviewed, limit = 60 } = {}) {
  const sb = await client();
  let q = sb.from('shelf').select('*, work:works(*)').eq('user_id', userId);
  if (status) q = q.eq('status', status);
  if (reviewed) q = q.neq('review', '');
  q = reviewed ? q.order('reviewed_at', { ascending: false }) : status === 'read' ? q.order('finished_on', { ascending: false, nullsFirst: false }).order('updated_at', { ascending: false }) : q.order('updated_at', { ascending: false });
  const { data, error } = await q.limit(limit);
  if (error) throw new Error('Could not load this shelf.');
  (data || []).forEach((r) => r.work && works.set(r.work.id, r.work));
  return data || [];
}

export async function userCounts(userId) {
  const sb = await client();
  const year = new Date().getFullYear();
  const count = (q) => q.then(({ count }) => count || 0);
  const base = () => sb.from('shelf').select('work_id', { count: 'exact', head: true }).eq('user_id', userId);
  const [read, thisYear, reviews, want] = await Promise.all([
    count(base().eq('status', 'read')),
    count(base().eq('status', 'read').gte('finished_on', `${year}-01-01`)),
    count(base().neq('review', '')),
    count(base().eq('status', 'want')),
  ]);
  return { read, thisYear, reviews, want };
}

// Reviews of one book, newest first, with who wrote them.
export async function workReviews(workId, { limit = 20, offset = 0 } = {}) {
  const sb = await client();
  const { data, error } = await sb.from('shelf')
    .select('work_id, rating, liked, review, spoiler, reviewed_at, finished_on, user_id, profile:profiles(username, display_name, avatar_url)')
    .eq('work_id', workId).neq('review', '').order('reviewed_at', { ascending: false }).range(offset, offset + limit - 1);
  if (error) throw new Error('Could not load reviews.');
  return data || [];
}

// The newest reviews from everyone, for the Books home.
export async function recentReviews(limit = 12) {
  const sb = await client();
  const { data, error } = await sb.from('shelf')
    .select('work_id, rating, liked, review, spoiler, reviewed_at, user_id, profile:profiles(username, display_name, avatar_url), work:works(*)')
    .neq('review', '').order('reviewed_at', { ascending: false }).limit(limit);
  if (error) throw new Error('Could not load reviews.');
  (data || []).forEach((r) => r.work && works.set(r.work.id, r.work));
  return data || [];
}

// What people have been logging lately: the most shelved books of the last 30 days.
export async function popularNow(limit = 18) {
  const sb = await client();
  const since = new Date(Date.now() - 30 * 864e5).toISOString();
  const { data } = await sb.from('shelf').select('work_id, work:works(*)').gte('updated_at', since).order('updated_at', { ascending: false }).limit(400);
  const tally = new Map();
  (data || []).forEach((r) => { if (r.work) { works.set(r.work.id, r.work); tally.set(r.work_id, (tally.get(r.work_id) || 0) + 1); } });
  return [...tally.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([id, n]) => ({ ...works.get(id), shelved: n }));
}

export async function report(targetType, targetId, reason = '') {
  if (!state.user) throw new Error('Sign in to report.');
  const sb = await client();
  const { error } = await sb.from('reports').insert({ target_type: targetType, target_id: String(targetId).slice(0, 200), reason: reason.slice(0, 500) });
  if (error && !/duplicate|unique/i.test(error.message)) throw new Error('Could not send the report. Try again.');
}

export function forgetSocial() { me = null; myShelf.clear(); shelfLoaded = ''; }
