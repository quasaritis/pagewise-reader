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
  const ask = () => fetch(`https://openlibrary.org/search.json?${p}`, { signal });
  // Open Library drops a connection now and then: one more try before giving up.
  let r = await ask().catch((e) => { if (e.name === 'AbortError') throw e; return null; });
  if (!r || r.status >= 500) r = await ask();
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
    .select('work_id, rating, liked, review, spoiler, reviewed_at, finished_on, user_id, profile:profiles!shelf_user_id_fkey(username, display_name, avatar_url)')
    .eq('work_id', workId).neq('review', '').order('reviewed_at', { ascending: false }).range(offset, offset + limit - 1);
  if (error) throw new Error('Could not load reviews.');
  return data || [];
}

// The newest reviews from everyone, for the Books home.
export async function recentReviews(limit = 12) {
  const sb = await client();
  const { data, error } = await sb.from('shelf')
    .select('work_id, rating, liked, review, spoiler, reviewed_at, user_id, profile:profiles!shelf_user_id_fkey(username, display_name, avatar_url), work:works(*)')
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

/* ================= phase 2: people, follows, likes, comments, lists, messages ================= */
const PCOLS = 'id, username, display_name, avatar_url';
const need = () => { if (!state.user) throw new Error('Sign in first.'); };

export async function searchPeople(q) {
  const sb = await client();
  const t = String(q || '').trim().replace(/[%_,()]/g, ' ').slice(0, 40);
  if (!t) return [];
  const { data } = await sb.from('profiles').select(PCOLS + ', bio').or(`username.ilike.%${t}%,display_name.ilike.%${t}%`).limit(20);
  return data || [];
}

export async function socialCounts(uid) {
  const sb = await client();
  const { data } = await sb.rpc('profile_social', { uid });
  return data?.[0] || { followers: 0, following: 0, lists: 0 };
}

let followingSet = null;
export async function myFollowing(force = false) {
  if (!state.user) return new Set();
  if (followingSet && !force) return followingSet;
  const sb = await client();
  const { data } = await sb.from('follows').select('followee').eq('follower', state.user.id).limit(2000);
  followingSet = new Set((data || []).map((r) => r.followee));
  return followingSet;
}
export async function follow(uid, on = true) {
  need();
  const sb = await client();
  const { error } = on
    ? await sb.from('follows').insert({ follower: state.user.id, followee: uid })
    : await sb.from('follows').delete().eq('follower', state.user.id).eq('followee', uid);
  if (error && !/duplicate/i.test(error.message)) throw new Error(on ? 'Could not follow. Try again.' : 'Could not unfollow. Try again.');
  (await myFollowing()).add(uid);
  if (!on) followingSet.delete(uid);
  emit('follows', { uid, on });
}
export async function followList(uid, which) {
  const sb = await client();
  const col = which === 'followers' ? 'follower' : 'followee';
  const other = which === 'followers' ? 'followee' : 'follower';
  const { data } = await sb.from('follows').select(`created_at, p:profiles!follows_${col}_fkey(${PCOLS}, is_public)`).eq(other, uid).order('created_at', { ascending: false }).limit(300);
  return (data || []).map((r) => r.p).filter(Boolean);
}

export async function blockUser(uid, on = true) {
  need();
  const sb = await client();
  if (on) {
    await sb.from('blocks').insert({ blocker: state.user.id, blocked: uid });
    await sb.from('follows').delete().or(`and(follower.eq.${state.user.id},followee.eq.${uid}),and(follower.eq.${uid},followee.eq.${state.user.id})`);
    followingSet?.delete(uid);
  } else await sb.from('blocks').delete().eq('blocker', state.user.id).eq('blocked', uid);
}
export async function isBlockedByMe(uid) {
  if (!state.user) return false;
  const sb = await client();
  const { data } = await sb.from('blocks').select('blocked').eq('blocker', state.user.id).eq('blocked', uid).maybeSingle();
  return !!data;
}

// What the people I follow have been doing: ratings, reviews, finishes, saves.
export async function followingFeed(limit = 30) {
  const ids = [...(await myFollowing())];
  if (!ids.length) return [];
  const sb = await client();
  const { data } = await sb.from('shelf')
    .select(`work_id, status, rating, liked, review, spoiler, reviewed_at, updated_at, user_id, profile:profiles!shelf_user_id_fkey(username, display_name, avatar_url), work:works(*)`)
    .in('user_id', ids.slice(0, 500)).order('updated_at', { ascending: false }).limit(limit);
  (data || []).forEach((r) => r.work && works.set(r.work.id, r.work));
  return data || [];
}

/* ---- likes and comments on reviews ---- */
export async function reviewStats(rows) {
  if (!rows.length) return new Map();
  const sb = await client();
  const { data } = await sb.rpc('review_stats', { users: rows.map((r) => r.user_id), works: rows.map((r) => r.work_id) });
  return new Map((data || []).map((s) => [`${s.review_user}|${s.work_id}`, s]));
}
export async function likeReview(reviewUser, workId, on) {
  need();
  const sb = await client();
  const { error } = on
    ? await sb.from('review_likes').insert({ user_id: state.user.id, review_user: reviewUser, work_id: workId })
    : await sb.from('review_likes').delete().eq('user_id', state.user.id).eq('review_user', reviewUser).eq('work_id', workId);
  if (error && !/duplicate/i.test(error.message)) throw new Error('Could not save that. Try again.');
}
export async function reviewComments(reviewUser, workId) {
  const sb = await client();
  const { data, error } = await sb.from('comments').select(`id, body, created_at, user_id, profile:profiles!comments_user_id_fkey(${PCOLS})`)
    .eq('review_user', reviewUser).eq('work_id', workId).order('created_at').limit(300);
  if (error) throw new Error('Comments could not load.');
  return data || [];
}
export async function addComment(reviewUser, workId, body) {
  need();
  const sb = await client();
  const { data, error } = await sb.from('comments').insert({ review_user: reviewUser, work_id: workId, user_id: state.user.id, body: body.trim().slice(0, 2000) })
    .select(`id, body, created_at, user_id, profile:profiles!comments_user_id_fkey(${PCOLS})`).single();
  if (error) throw new Error('Could not post your comment. Try again.');
  return data;
}
export async function deleteComment(id) {
  const sb = await client();
  const { error } = await sb.from('comments').delete().eq('id', id);
  if (error) throw new Error('Could not delete it.');
}
export async function oneReview(userId, workId) {
  const sb = await client();
  const { data } = await sb.from('shelf').select(`work_id, rating, liked, review, spoiler, reviewed_at, user_id, profile:profiles!shelf_user_id_fkey(${PCOLS}), work:works(*)`)
    .eq('user_id', userId).eq('work_id', workId).maybeSingle();
  if (data?.work) works.set(data.work.id, data.work);
  return data;
}

/* ---- lists ---- */
export async function userLists(uid) {
  const sb = await client();
  const { data } = await sb.from('lists').select('*, items:list_items(work_id, position)').eq('user_id', uid).order('updated_at', { ascending: false }).limit(100);
  return data || [];
}
export async function recentLists(limit = 8) {
  const sb = await client();
  const { data } = await sb.from('lists').select(`*, items:list_items(work_id, position), profile:profiles!lists_user_id_fkey(${PCOLS})`).eq('is_public', true).order('updated_at', { ascending: false }).limit(limit * 2);
  return (data || []).filter((l) => l.items?.length).slice(0, limit);
}
export async function getList(id) {
  const sb = await client();
  const { data } = await sb.from('lists').select(`*, profile:profiles!lists_user_id_fkey(${PCOLS})`).eq('id', id).maybeSingle();
  if (!data) return null;
  const { data: items } = await sb.from('list_items').select('work_id, position, note, work:works(*)').eq('list_id', id).order('position').order('created_at');
  (items || []).forEach((i) => i.work && works.set(i.work.id, i.work));
  data.items = items || [];
  return data;
}
export async function saveList(fields, id) {
  need();
  const sb = await client();
  const row = { title: fields.title.trim(), description: (fields.description || '').trim(), ranked: !!fields.ranked, is_public: fields.is_public !== false };
  const q = id ? sb.from('lists').update(row).eq('id', id) : sb.from('lists').insert({ ...row, user_id: state.user.id });
  const { data, error } = await q.select().single();
  if (error) throw new Error('Could not save the list. Try again.');
  return data;
}
export async function deleteList(id) {
  const sb = await client();
  const { error } = await sb.from('lists').delete().eq('id', id);
  if (error) throw new Error('Could not delete the list.');
}
export async function addToList(listId, workId) {
  await getWork(workId);
  const sb = await client();
  const { data: last } = await sb.from('list_items').select('position').eq('list_id', listId).order('position', { ascending: false }).limit(1).maybeSingle();
  const { error } = await sb.from('list_items').insert({ list_id: listId, work_id: workId, position: (last?.position ?? -1) + 1 });
  if (error && /duplicate/i.test(error.message)) throw new Error('That book is already on this list.');
  if (error) throw new Error('Could not add it. Try again.');
}
export async function removeFromList(listId, workId) {
  const sb = await client();
  const { error } = await sb.from('list_items').delete().eq('list_id', listId).eq('work_id', workId);
  if (error) throw new Error('Could not remove the book.');
}
export async function reorderList(listId, workIds) {
  const sb = await client();
  const done = await Promise.all(workIds.map((w, i) => sb.from('list_items').update({ position: i }).eq('list_id', listId).eq('work_id', w)));
  if (done.some((r) => r.error)) throw new Error('Could not save the order.');
}

/* ---- messages ---- */
export async function conversations() {
  need();
  const sb = await client();
  const me = state.user.id;
  const { data } = await sb.from('messages').select(`id, sender, recipient, body, room_id, created_at, read_at,
      s:profiles!messages_sender_fkey(${PCOLS}), r:profiles!messages_recipient_fkey(${PCOLS})`)
    .or(`sender.eq.${me},recipient.eq.${me}`).order('created_at', { ascending: false }).limit(500);
  const byOther = new Map();
  for (const m of data || []) {
    const other = m.sender === me ? m.r : m.s;
    if (!other) continue;
    const c = byOther.get(other.id) || { other, last: m, unread: 0 };
    if (m.recipient === me && !m.read_at) c.unread++;
    byOther.set(other.id, c);
  }
  return [...byOther.values()];
}
export async function unreadCount() {
  if (!state.user) return 0;
  const sb = await client();
  const { count } = await sb.from('messages').select('id', { count: 'exact', head: true }).eq('recipient', state.user.id).is('read_at', null);
  return count || 0;
}
export async function thread(otherId, before) {
  const sb = await client();
  const me = state.user.id;
  let q = sb.from('messages').select('*').or(`and(sender.eq.${me},recipient.eq.${otherId}),and(sender.eq.${otherId},recipient.eq.${me})`).order('created_at', { ascending: false }).limit(60);
  if (before) q = q.lt('created_at', before);
  const { data } = await q;
  return (data || []).reverse();
}
export async function sendMessage(to, body, roomId = null) {
  need();
  const sb = await client();
  const { data, error } = await sb.from('messages').insert({ sender: state.user.id, recipient: to, body: body.trim().slice(0, 4000), room_id: roomId }).select().single();
  if (error) throw new Error(/row-level/i.test(error.message) ? 'You cannot message this reader.' : 'Could not send. Check your connection and try again.');
  return data;
}
export async function markRead(otherId) {
  const sb = await client();
  await sb.from('messages').update({ read_at: new Date().toISOString() }).eq('recipient', state.user.id).eq('sender', otherId).is('read_at', null);
  emit('unread');
}
// Live: new messages to me, while the app is open.
let inbox = null;
export async function listenInbox(onMessage) {
  if (inbox || !state.user) return;
  const sb = await client();
  inbox = sb.channel(`inbox:${state.user.id}`)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: `recipient=eq.${state.user.id}` }, (p) => onMessage(p.new))
    .subscribe();
}
export async function stopInbox() { if (inbox) { const sb = await client(); sb.removeChannel(inbox); inbox = null; } }
export const profileById = async (id) => {
  const sb = await client();
  const { data } = await sb.from('profiles').select(PCOLS).eq('id', id).maybeSingle();
  return data;
};

/* ---- reading rooms ---- */
export async function createRoom(guest, book, workId) {
  need();
  const sb = await client();
  const { data, error } = await sb.from('rooms').insert({
    host: state.user.id, guest, title: (book.title || 'A book').slice(0, 300), author: (book.author || '').slice(0, 300),
    work_id: workId || null, source_url: (book.sourceUrl || '').slice(0, 500), fingerprint: bookFingerprint(book),
  }).select().single();
  if (error) throw new Error(/row-level/i.test(error.message) ? 'You can read together with people you follow.' : 'Could not start the room. Try again.');
  return data;
}
export async function getRoom(id) {
  const sb = await client();
  const { data } = await sb.from('rooms').select(`*, h:profiles!rooms_host_fkey(${PCOLS}), g:profiles!rooms_guest_fkey(${PCOLS})`).eq('id', id).maybeSingle();
  return data;
}
export async function endRoom(id) {
  const sb = await client();
  await sb.from('rooms').update({ ended_at: new Date().toISOString() }).eq('id', id);
}
export const bookFingerprint = (b) => `${b.format || ''}:${b.size || 0}:${b.pages || 0}`;

/* ================= phase 4: suggestions and the fresh catalogue ================= */
const olDoc = (d) => ({
  id: `ol:${(d.key || '').split('/').pop()}`, title: d.title, authors: (d.author_name || d.authors?.map((a) => a.name) || []).slice(0, 2),
  year: d.first_publish_year || null,
  cover_url: (d.cover_i || d.cover_id) ? `https://covers.openlibrary.org/b/id/${d.cover_i || d.cover_id}-M.jpg` : '',
});
async function olJSON(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 12000);
  try { const r = await fetch(url, { signal: ctrl.signal }); if (!r.ok) throw new Error(r.status); return await r.json(); } finally { clearTimeout(t); }
}
const SHELVES = {
  today: () => olJSON('https://openlibrary.org/trending/daily.json?limit=24').then((j) => j.works || []),
  week: () => olJSON('https://openlibrary.org/trending/weekly.json?limit=24').then((j) => j.works || []),
  new: () => { const y = new Date().getFullYear(); return olJSON(`https://openlibrary.org/search.json?q=${encodeURIComponent(`first_publish_year:[${y - 1} TO ${y}]`)}&sort=readinglog&limit=24&fields=key,title,author_name,first_publish_year,cover_i`).then((j) => j.docs || []); },
  soon: () => { const y = new Date().getFullYear(); return olJSON(`https://openlibrary.org/search.json?q=${encodeURIComponent(`first_publish_year:[${y + 1} TO ${y + 3}] language:eng`)}&sort=readinglog&limit=24&fields=key,title,author_name,first_publish_year,cover_i`).then((j) => j.docs || []); },
  classics: () => olJSON('https://openlibrary.org/search.json?q=subject%3Aclassics&sort=readinglog&limit=24&fields=key,title,author_name,first_publish_year,cover_i').then((j) => j.docs || []),
};
export const SHELF_NAMES = [['today', 'Trending today'], ['week', 'This week'], ['new', 'New releases'], ['soon', 'Coming soon'], ['classics', 'Classics']];
export const GENRES = ['Fantasy', 'Romance', 'Mystery', 'Thriller', 'Science fiction', 'Horror', 'Historical fiction', 'Biography', 'Self-help', 'Business', 'Psychology', 'Poetry', 'Manga', 'Graphic novels', 'Young adult', 'Philosophy', 'History', 'Science'];
const shelfCache = new Map();
export async function catalogueShelf(key) {
  if (shelfCache.has(key)) return shelfCache.get(key);
  let docs;
  if (SHELVES[key]) docs = await SHELVES[key]();
  else {
    const subj = key.replace(/^g:/, '').toLowerCase().replace(/\s+/g, '_');
    docs = (await olJSON(`https://openlibrary.org/subjects/${encodeURIComponent(subj)}.json?limit=24`)).works || [];
  }
  const list = docs.filter((d) => d.key && d.title).map(olDoc).filter((w) => isWorkId(w.id));
  shelfCache.set(key, list);
  return list;
}

// Suggestions from what you loved: the subjects and authors of books you rated high or liked.
export async function suggestions(limit = 18) {
  if (!state.user) return { reason: '', list: [] };
  const shelf = await loadMyShelf();
  const loved = [...shelf.values()].filter((r) => (r.rating || 0) >= 7 || r.liked).sort((a, b) => (b.rating || 0) - (a.rating || 0));
  if (!loved.length) return { reason: '', list: [] };
  const ws = await getWorks(loved.slice(0, 12).map((r) => r.work_id));
  const tally = new Map();
  const skip = /fiction|general|accessible book|protected daisy|in library|large type|english|reading level|open library|nyt:|new york times|award|translations/i;
  ws.forEach((w, i) => (w.subjects || []).slice(0, 12).forEach((s) => { if (!skip.test(s) && s.length < 40) tally.set(s, (tally.get(s) || 0) + (12 - i)); }));
  const subjects = [...tally.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([s]) => s);
  const authors = [...new Set(ws.flatMap((w) => (w.authors || []).slice(0, 1)))].slice(0, 2);
  const queries = [...subjects.map((s) => `subject:"${s}"`), ...authors.map((a) => `author:"${a}"`)];
  const results = await Promise.all(queries.map((q) => olJSON(`https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&sort=readinglog&limit=16&fields=key,title,author_name,first_publish_year,cover_i`).then((j) => j.docs || []).catch(() => [])));
  const seen = new Set(shelf.keys());
  const out = [];
  // Interleave, so one subject does not fill the row.
  for (let i = 0; i < 16 && out.length < limit; i++) for (const docs of results) {
    const d = docs[i];
    if (!d?.key?.startsWith('/works/')) continue;
    const w = olDoc(d);
    if (seen.has(w.id)) continue;
    seen.add(w.id); out.push(w);
    if (out.length >= limit) break;
  }
  return { reason: ws[0]?.title || '', list: out };
}
