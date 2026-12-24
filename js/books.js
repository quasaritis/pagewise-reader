// Books: every book in print gets a page with everyone's ratings and reviews, and your own entry:
// want to read, reading, read, a half-star rating, a like and a review.
import { esc, debounce, fmtAgo } from './util.js';
import { icon } from './icons.js';
import { toast, sheet, confirmBox } from './ui.js';
import { state, updateBook } from './store.js';
import { genCover } from './library.js';
import { avatar } from './account.js';
import {
  STATUS, isWorkId, getWork, getWorks, cachedWork, resolveWork, sourceWorkId, searchBooks, workStats,
  loadMyShelf, myEntry, saveEntry, removeEntry, workReviews, recentReviews, popularNow, report,
  reviewStats, likeReview, reviewComments, addComment, deleteComment, oneReview, searchPeople, followingFeed,
  recentLists, userLists, addToList, saveList, catalogueShelf, SHELF_NAMES, GENRES, suggestions,
} from './social.js';

/* ---------------- small pieces ---------------- */
const authorLine = (w) => (w?.authors || []).slice(0, 3).join(', ');
const yearOf = (w) => (w?.year ? String(w.year) : '');

// Stars drawn as two layers, the filled one clipped to the rating, so halves come out exact.
export function stars(value10, { size = 16, label = true } = {}) {
  const v = Math.max(0, Math.min(10, Number(value10) || 0));
  const row = Array.from({ length: 5 }, () => icon('starFill')).join('');
  return `<span class="stars" style="--s:${size}px;--v:${v * 10}%" ${label ? `role="img" aria-label="${v / 2} out of 5 stars"` : 'aria-hidden="true"'}><span class="stars-bg">${row}</span><span class="stars-fg">${row}</span></span>`;
}
export const avgText = (a) => (a ? Number(a).toFixed(1) : '–');

export function workCover(w, { small = true } = {}) {
  const fake = { title: w?.title || 'Untitled', author: authorLine(w) };
  return `<div class="cover">${genCover(fake, small)}${w?.cover_url ? `<img src="${esc(w.cover_url)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}</div>`;
}

function personLink(p) {
  const name = p?.display_name || p?.username || 'A reader';
  return `<a class="who" href="#u/${esc(p?.username || '')}">${avatar({ name, avatar: p?.avatar_url }, 28)}<span>${esc(name)}</span></a>`;
}

function reviewText(r) {
  const paras = esc(r.review).split(/\n{2,}/).map((t) => `<p>${t.replace(/\n/g, '<br>')}</p>`).join('');
  return r.spoiler
    ? `<div class="rv-text spoiler" data-spoiler><button type="button" class="spoiler-cover" data-reveal>This review has spoilers. Tap to read it.</button>${paras}</div>`
    : `<div class="rv-text">${paras}</div>`;
}

function reviewCard(r, { showBook = false } = {}) {
  const w = r.work || cachedWork(r.work_id);
  const mine = state.user && r.user_id === state.user.id;
  const key = `${r.user_id}|${r.work_id}`;
  return `<article class="rv${showBook ? ' with-book' : ''}" data-rv="${esc(key)}">
    ${showBook && w ? `<a class="rv-book" href="#book/${esc(w.id)}" aria-label="${esc(w.title)}">${workCover(w)}</a>` : ''}
    <div class="rv-main">
      ${showBook && w ? `<a class="rv-title" href="#book/${esc(w.id)}">${esc(w.title)}${yearOf(w) ? ` <span>${yearOf(w)}</span>` : ''}</a>` : ''}
      <div class="rv-head">${personLink(r.profile)}${r.rating ? stars(r.rating, { size: 14 }) : ''}${r.liked ? `<span class="liked" title="Liked the book">${icon('heartFill')}</span>` : ''}<time class="small muted">${esc(fmtAgo(new Date(r.reviewed_at).getTime()))}</time></div>
      ${reviewText(r)}
      <div class="rv-acts">
        <button type="button" class="rv-btn" data-rlike="${esc(key)}" aria-pressed="false" ${mine ? 'disabled' : ''}>${icon('heart')}<span data-n>Like</span></button>
        <button type="button" class="rv-btn" data-rcomments="${esc(key)}">${icon('review')}<span data-c>Comment</span></button>
        ${!mine && state.user ? `<button type="button" class="rv-btn quiet" data-report="${esc(r.user_id)}:${esc(r.work_id)}" aria-label="Report this review">${icon('flag')}</button>` : ''}
      </div>
    </div>
  </article>`;
}

// Fill in like and comment counts for the reviews on screen.
export async function fillReviewStats(root, rows) {
  const st = await reviewStats(rows).catch(() => new Map());
  root.querySelectorAll('[data-rv]').forEach((el) => {
    const s = st.get(el.dataset.rv);
    if (!s) return;
    const like = el.querySelector('[data-rlike]');
    like.setAttribute('aria-pressed', s.liked);
    like.classList.toggle('on', s.liked);
    like.querySelector('.ic').outerHTML = icon(s.liked ? 'heartFill' : 'heart');
    like.querySelector('[data-n]').textContent = s.likes ? `${s.likes} like${s.likes === 1 ? '' : 's'}` : 'Like';
    el.querySelector('[data-c]').textContent = s.comments ? `${s.comments} comment${s.comments === 1 ? '' : 's'}` : 'Comment';
  });
}

export function bindReviewActions(root) {
  root.addEventListener('click', async (e) => {
    const rev = e.target.closest('[data-reveal]');
    if (rev) { rev.closest('[data-spoiler]').classList.add('shown'); rev.remove(); return; }
    const lk = e.target.closest('[data-rlike]');
    if (lk) {
      if (!state.user) { toast('Sign in to like reviews.', { action: 'Sign in', onAction: () => { location.hash = '#welcome'; } }); return; }
      const [u, w] = lk.dataset.rlike.split('|');
      const on = lk.getAttribute('aria-pressed') !== 'true';
      const n = lk.querySelector('[data-n]');
      const cur = parseInt(n.textContent, 10) || 0;
      const next = Math.max(0, cur + (on ? 1 : -1));
      lk.setAttribute('aria-pressed', on); lk.classList.toggle('on', on);
      lk.querySelector('.ic').outerHTML = icon(on ? 'heartFill' : 'heart');
      n.textContent = next ? `${next} like${next === 1 ? '' : 's'}` : 'Like';
      try { await likeReview(u, w, on); } catch (x) { toast(x.message, { tone: 'error' }); }
      return;
    }
    const cm = e.target.closest('[data-rcomments]');
    if (cm) { const [u, w] = cm.dataset.rcomments.split('|'); openReviewSheet(u, w, (count) => { const c = cm.querySelector('[data-c]'); if (c) c.textContent = count ? `${count} comment${count === 1 ? '' : 's'}` : 'Comment'; }); return; }
    const rep = e.target.closest('[data-report]');
    if (rep) {
      const ok = await confirmBox({ title: 'Report this review?', text: 'Report reviews that are abusive, hateful, spam, or that give away a plot without a spoiler warning. It is hidden for everyone if it breaks the rules.', confirm: 'Report review' });
      if (!ok) return;
      try { await report('review', rep.dataset.report); toast('Thanks. The review has been reported.'); rep.remove(); } catch (x) { toast(x.message, { tone: 'error' }); }
    }
  });
}

// One review with its conversation.
export async function openReviewSheet(userId, workId, onCount) {
  const s = sheet({ title: 'Review', wide: true, body: '<p class="muted">Loading…</p>' });
  let r, comments;
  try { [r, comments] = await Promise.all([oneReview(userId, workId), reviewComments(userId, workId)]); } catch { r = null; }
  if (!r) { s.body.innerHTML = '<p class="muted">This review could not load.</p>'; return; }
  const w = r.work || cachedWork(workId);
  const draw = () => {
    s.body.innerHTML = `${w ? `<a class="log-book" href="#book/${esc(w.id)}">${workCover(w)}<div><h3>${esc(w.title)}</h3><p class="muted small">${esc(authorLine(w))}</p></div></a>` : ''}
      <div class="rv-head">${personLink(r.profile)}${r.rating ? stars(r.rating, { size: 14 }) : ''}<time class="small muted">${esc(fmtAgo(new Date(r.reviewed_at).getTime()))}</time></div>
      ${reviewText(r)}
      <h3 class="sec-h cm-h">${comments.length ? `${comments.length} comment${comments.length === 1 ? '' : 's'}` : 'No comments yet'}</h3>
      <ol class="cm-list">${comments.map((c) => `<li class="cm">${personLink(c.profile)}<p>${esc(c.body).replace(/\n/g, '<br>')}</p><span class="small muted">${esc(fmtAgo(new Date(c.created_at).getTime()))}${state.user && (c.user_id === state.user.id || userId === state.user.id) ? ` · <button class="link-btn" data-del="${c.id}">Delete</button>` : ''}${state.user && c.user_id !== state.user.id ? ` · <button class="link-btn" data-rep="${c.id}">Report</button>` : ''}</span></li>`).join('')}</ol>
      ${state.user ? `<form class="cm-form"><label class="field"><span>Add a comment</span><textarea name="body" rows="3" maxlength="2000" required placeholder="Be kind. Say what you think."></textarea></label><div class="row-end"><button class="btn solid" type="submit">Post comment</button></div></form>` : signedOutNote('join the conversation')}`;
  };
  draw();
  s.body.addEventListener('click', async (e) => {
    const rev = e.target.closest('[data-reveal]');
    if (rev) { rev.closest('[data-spoiler]').classList.add('shown'); rev.remove(); return; }
    const del = e.target.closest('[data-del]');
    if (del) { try { await deleteComment(del.dataset.del); comments = comments.filter((c) => String(c.id) !== del.dataset.del); draw(); onCount?.(comments.length); } catch (x) { toast(x.message, { tone: 'error' }); } return; }
    const rp = e.target.closest('[data-rep]');
    if (rp) { try { await report('comment', rp.dataset.rep); toast('Thanks. The comment has been reported.'); rp.remove(); } catch (x) { toast(x.message, { tone: 'error' }); } }
  });
  s.body.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const body = f.body.value.trim();
    if (!body) return;
    const btn = f.querySelector('[type=submit]');
    btn.disabled = true;
    try { comments.push(await addComment(userId, workId, body)); draw(); onCount?.(comments.length); } catch (x) { btn.disabled = false; toast(x.message, { tone: 'error' }); }
  });
}

function shelfGrid(list, statsMap) {
  return `<div class="shelf-grid">${list.map((w) => {
    const st = statsMap?.get(w.id);
    return `<a class="sb" href="#book/${esc(w.id)}">${workCover(w)}<span class="sb-title">${esc(w.title)}</span>${st?.ratings ? `<span class="sb-meta">${stars(st.average * 2, { size: 12 })}<span>${avgText(st.average)}</span></span>` : w.authors?.length ? `<span class="sb-meta">${esc(w.authors[0])}</span>` : ''}</a>`;
  }).join('')}</div>`;
}
// One scrolling row of covers, for the home page.
function shelfRow(list) {
  return `<div class="shelf-row">${list.map((w) => `<a class="sb" href="#book/${esc(w.id)}">${workCover(w)}<span class="sb-title">${esc(w.title)}</span>${w.authors?.length ? `<span class="sb-meta">${esc(w.authors[0])}</span>` : ''}</a>`).join('')}</div>`;
}

const signedOutNote = (what) => `<div class="signin-note">${icon('user')}<p>Sign in to ${what}. Reading stays free without an account.</p><a class="btn solid sm" href="#welcome">Sign in</a></div>`;

const ACT = { read: 'read', reading: 'is reading', want: 'wants to read' };
function feedItem(r) {
  const w = r.work || cachedWork(r.work_id);
  if (!w) return '';
  const name = r.profile?.display_name || r.profile?.username || 'Someone';
  const verb = r.review ? 'reviewed' : r.rating ? 'rated' : ACT[r.status] || 'logged';
  return `<li class="fd"><a href="#book/${esc(w.id)}">${workCover(w)}</a><div>
    <p><a class="fd-who" href="#u/${esc(r.profile?.username || '')}">${esc(name)}</a> ${verb} <a class="fd-book" href="#book/${esc(w.id)}">${esc(w.title)}</a></p>
    <p class="fd-meta">${r.rating ? stars(r.rating, { size: 13 }) : ''}${r.liked ? `<span class="liked">${icon('heartFill')}</span>` : ''}<span class="small muted">${esc(fmtAgo(new Date(r.updated_at).getTime()))}</span></p>
    ${r.review && !r.spoiler ? `<p class="fd-quote">${esc(r.review.length > 180 ? r.review.slice(0, 178) + '…' : r.review)}</p>` : ''}
  </div></li>`;
}

function listCard(l) {
  const covers = (l.items || []).sort((a, b) => a.position - b.position).slice(0, 4).map((i) => cachedWork(i.work_id)).filter(Boolean);
  const n = l.items?.length || 0;
  return `<a class="lc" href="#list/${esc(l.id)}">
    <div class="lc-stack">${covers.map((w) => workCover(w)).join('') || workCover({ title: l.title })}</div>
    <strong>${esc(l.title)}</strong>
    <span class="small muted">${l.profile ? `${esc(l.profile.display_name || l.profile.username)} · ` : ''}${n} book${n === 1 ? '' : 's'}${l.is_public ? '' : ' · Private'}</span>
  </a>`;
}
export async function listCards(lists) {
  await getWorks(lists.flatMap((l) => (l.items || []).sort((a, b) => a.position - b.position).slice(0, 4).map((i) => i.work_id))).catch(() => {});
  return `<div class="lc-grid">${lists.map(listCard).join('')}</div>`;
}

/* ---------------- the Books home ---------------- */
const home = { q: '', mode: 'books', shelf: 'today' };

export async function renderBooksHome(root, nav) {
  root.innerHTML = `<div class="screen books-home">
    <div class="screen-head"><div><h1>What are you <span class="stroke">reading</span>?</h1><p>Rate the books you have read, review them, and see what everyone else thinks.</p></div></div>
    <form class="disc-top" role="search">
      <label class="disc-search">${icon('search')}<input type="search" name="q" placeholder="${home.mode === 'people' ? 'A name or @username' : 'Any book, any author'}" aria-label="Search" autocomplete="off" enterkeyhint="search"></label>
      <button class="btn solid" type="submit">Search</button>
    </form>
    <div class="seg bh-mode" role="group" aria-label="Search for"><button type="button" data-mode="books" aria-pressed="${home.mode === 'books'}">Books</button><button type="button" data-mode="people" aria-pressed="${home.mode === 'people'}">Readers</button></div>
    <section class="bh-results" hidden><h2 class="sec-h"></h2><div class="bh-res-list"></div></section>
    <section class="bh-foryou" hidden><h2 class="sec-h">For you</h2><p class="sec-sub"></p><div class="bh-fy"></div></section>
    <section class="bh-feed" hidden><h2 class="sec-h">From people you follow</h2><ol class="feed"></ol></section>
    <section class="bh-cat"><h2 class="sec-h">Find your next book</h2>
      <div class="seg bh-shelves" role="tablist" aria-label="Catalogue">${SHELF_NAMES.map(([k, l]) => `<button type="button" role="tab" data-shelf="${k}" aria-selected="${home.shelf === k}">${l}</button>`).join('')}</div>
      <div class="chips bh-genres">${GENRES.map((g) => `<button type="button" class="chip${home.shelf === 'g:' + g ? ' on' : ''}" data-genre="${esc(g)}">${esc(g)}</button>`).join('')}</div>
      <div class="bh-shelf"></div>
    </section>
    <section class="bh-popular"><h2 class="sec-h">Popular on Margin this month</h2><div class="bh-pop"></div></section>
    <section class="bh-reviews"><h2 class="sec-h">Latest reviews</h2><div class="rv-list"></div></section>
    <section class="bh-lists" hidden><h2 class="sec-h">New lists</h2><div class="bh-ls"></div></section>
  </div>`;
  const s = root.firstElementChild;
  const input = s.querySelector('input');
  input.value = home.q;
  bindReviewActions(s);
  let ctrl;

  const runSearch = async () => {
    const box = s.querySelector('.bh-results');
    const list = s.querySelector('.bh-res-list');
    ctrl?.abort();
    if (!home.q) { box.hidden = true; return; }
    ctrl = new AbortController();
    const my = ctrl;
    box.hidden = false;
    if (home.mode === 'people') {
      box.querySelector('.sec-h').textContent = `Readers matching “${home.q}”`;
      list.innerHTML = '<p class="muted small">Searching…</p>';
      const ppl = await searchPeople(home.q).catch(() => []);
      if (my.signal.aborted) return;
      list.innerHTML = ppl.length ? `<ul class="people">${ppl.map(personRow).join('')}</ul>` : `<div class="empty-mini">${icon('people')}<p>No readers found with that name.</p></div>`;
      return;
    }
    box.querySelector('.sec-h').textContent = `Books matching “${home.q}”`;
    list.innerHTML = '<div class="shelf-grid">' + Array.from({ length: 6 }, () => '<div class="sb skeleton"><div class="cover"></div><span class="sb-title">Loading</span></div>').join('') + '</div>';
    try {
      const res = await searchBooks(home.q, my.signal);
      if (!res.length) { list.innerHTML = `<div class="empty-mini">${icon('search')}<p>No books found. Check the spelling, or try the author’s name.</p></div>`; return; }
      list.innerHTML = shelfGrid(res);
      const st = await workStats(res.map((r) => r.id)).catch(() => new Map());
      if (st.size && !my.signal.aborted) list.innerHTML = shelfGrid(res, st);
    } catch (e) {
      if (my.signal.aborted) return;
      list.innerHTML = `<div class="empty-mini">${icon('wifiOff')}<p>${navigator.onLine ? 'The book search did not answer. Try again in a moment.' : 'You are offline. Search needs a connection.'}</p></div>`;
    }
  };

  s.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); home.q = input.value.trim(); input.blur(); runSearch(); });
  input.addEventListener('input', debounce(() => {
    const v = input.value.trim();
    if (v !== home.q && (v.length > 1 || !v)) { home.q = v; runSearch(); }
  }, 550));
  if (home.q) runSearch();

  const drawShelf = async () => {
    const box = s.querySelector('.bh-shelf');
    s.querySelectorAll('[data-shelf]').forEach((b) => b.setAttribute('aria-selected', b.dataset.shelf === home.shelf));
    s.querySelectorAll('[data-genre]').forEach((b) => b.classList.toggle('on', home.shelf === 'g:' + b.dataset.genre));
    box.innerHTML = '<p class="muted small">Loading…</p>';
    const key = home.shelf;
    try {
      const list = await catalogueShelf(key);
      if (home.shelf !== key) return;
      box.innerHTML = list.length ? shelfGrid(list) : `<div class="empty-mini"><p>Nothing here right now.</p></div>`;
    } catch { box.innerHTML = `<div class="empty-mini">${icon('wifiOff')}<p>The catalogue did not answer. Try again in a moment.</p></div>`; }
  };

  s.addEventListener('click', (e) => {
    const m = e.target.closest('[data-mode]')?.dataset.mode;
    if (m && m !== home.mode) {
      home.mode = m;
      s.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.mode === m));
      input.placeholder = m === 'people' ? 'A name or @username' : 'Any book, any author';
      input.focus();
      runSearch();
      return;
    }
    const sh = e.target.closest('[data-shelf]')?.dataset.shelf;
    if (sh) { home.shelf = sh; drawShelf(); return; }
    const g = e.target.closest('[data-genre]')?.dataset.genre;
    if (g) { home.shelf = home.shelf === 'g:' + g ? 'today' : 'g:' + g; drawShelf(); }
  });
  drawShelf();

  // For you, and what the people you follow are doing.
  if (state.user) {
    suggestions().then(({ reason, list }) => {
      if (!list.length || !s.isConnected) return;
      const sec = s.querySelector('.bh-foryou');
      sec.querySelector('.sec-sub').textContent = reason ? `Because you loved ${reason}, and books like it.` : 'From the books you rated highest.';
      sec.querySelector('.bh-fy').innerHTML = shelfRow(list);
      sec.hidden = false;
    }).catch(() => {});
    followingFeed(20).then((rows) => {
      if (!rows.length || !s.isConnected) return;
      const sec = s.querySelector('.bh-feed');
      sec.querySelector('.feed').innerHTML = rows.map(feedItem).join('');
      sec.hidden = false;
    }).catch(() => {});
  }

  // Popular on Margin, the latest reviews and lists, from everyone.
  const pop = s.querySelector('.bh-pop');
  const rv = s.querySelector('.rv-list');
  pop.innerHTML = rv.innerHTML = '<p class="muted small">Loading…</p>';
  Promise.all([popularNow(12), recentReviews(10)]).then(async ([popular, reviews]) => {
    if (popular.length) {
      const st = await workStats(popular.map((w) => w.id)).catch(() => new Map());
      pop.innerHTML = shelfGrid(popular, st);
    } else s.querySelector('.bh-popular').hidden = true;
    rv.innerHTML = reviews.length ? reviews.map((r) => reviewCard(r, { showBook: true })).join('')
      : `<div class="empty-mini">${icon('review')}<p>No reviews yet. Search a book you have read and be the first to say what you thought.</p></div>`;
    if (reviews.length) fillReviewStats(rv, reviews);
  }).catch(() => {
    s.querySelector('.bh-popular').hidden = true;
    rv.innerHTML = `<div class="empty-mini">${icon('wifiOff')}<p>Reviews could not load. Check your connection.</p></div>`;
  });
  recentLists(6).then(async (ls) => {
    if (!ls.length || !s.isConnected) return;
    const sec = s.querySelector('.bh-lists');
    sec.querySelector('.bh-ls').innerHTML = await listCards(ls);
    sec.hidden = false;
  }).catch(() => {});
}

export function personRow(p) {
  const name = p.display_name || p.username;
  return `<li><a class="person" href="#u/${esc(p.username)}">${avatar({ name, avatar: p.avatar_url }, 44)}<span><strong>${esc(name)}</strong><span class="small muted">@${esc(p.username)}${p.bio ? ` · ${esc(p.bio.slice(0, 80))}` : ''}</span></span></a></li>`;
}

/* ---------------- one book's page ---------------- */
export async function renderBook(root, nav, id) {
  if (!isWorkId(id)) { root.innerHTML = `<div class="screen"><div class="empty-mini"><p>That book link is not right.</p><a class="btn ghost sm" href="#books">Find books</a></div></div>`; return; }
  const known = cachedWork(id);
  root.innerHTML = `<div class="screen book-page">${known ? '' : '<p class="muted">Loading the book…</p>'}</div>`;
  let w;
  try {
    [w] = await Promise.all([getWork(id), state.user ? loadMyShelf().catch(() => null) : null]);
  } catch { w = null; }
  if (!root.isConnected) return;
  if (!w) { root.innerHTML = `<div class="screen"><div class="empty-mini">${icon('wifiOff')}<p>${navigator.onLine ? 'This book could not be found in the catalogue.' : 'You are offline. Book pages need a connection.'}</p><a class="btn ghost sm" href="#books">Back to books</a></div></div>`; return; }
  document.title = `${w.title} · Margin`;
  const inLib = state.books.find((b) => b.workId === id || sourceWorkId(b) === id);
  const free = /^(pg|ia):/.test(id);

  root.innerHTML = `<div class="screen book-page">
    <div class="bp-top">
      <div class="bp-cover">${workCover(w, { small: false })}</div>
      <div class="bp-head">
        <h1>${esc(w.title)}</h1>
        <p class="bp-by">${authorLine(w) ? `by ${esc(authorLine(w))}` : 'Author unknown'}${yearOf(w) ? ` · ${yearOf(w)}` : ''}</p>
        <div class="bp-stats" aria-live="polite"></div>
        <div class="bp-me"></div>
        <div class="bp-links">
          ${inLib ? `<button class="btn ghost sm" data-open="${esc(inLib.id)}">${icon('book')}Open in your library</button>` : ''}
          ${!inLib ? `<a class="btn ghost sm" href="#discover" data-free>${icon('cloudDown')}${free ? 'Read it free' : 'Look for a free copy'}</a>` : ''}
          ${state.user ? `<button class="btn ghost sm" data-addlist>${icon('list')}Add to a list</button>` : ''}
          <button class="btn ghost sm" data-share>${icon('share')}Share</button>
        </div>
      </div>
    </div>
    ${w.description ? `<section class="bp-about"><h2 class="sec-h">About this book</h2><div class="bp-desc">${esc(w.description).split(/\n{2,}/).map((p) => `<p>${p}</p>`).join('')}</div>${w.description.length > 420 ? '<button class="link-btn" data-more>Read more</button>' : ''}</section>` : ''}
    ${w.subjects?.length ? `<div class="bp-subjects">${w.subjects.slice(0, 10).map((t) => `<a class="chip" href="#books" data-subject="${esc(t)}">${esc(t)}</a>`).join('')}</div>` : ''}
    <section class="bp-reviews"><h2 class="sec-h">Reviews</h2><div class="rv-list"><p class="muted small">Loading…</p></div><button class="btn ghost sm" data-more-rv hidden>More reviews</button></section>
  </div>`;
  const s = root.firstElementChild;
  bindReviewActions(s);
  const desc = s.querySelector('.bp-desc');
  if (desc && w.description.length > 420) desc.classList.add('clamped');

  const drawStats = async () => {
    const st = (await workStats([id]).catch(() => new Map())).get(id);
    const box = s.querySelector('.bp-stats');
    if (!box) return;
    if (!st?.ratings) { box.innerHTML = `<p class="muted small">${st?.readers ? `${st.readers} ${st.readers === 1 ? 'person has' : 'people have'} read this on Margin. No ratings yet.` : 'No ratings on Margin yet.'}</p>`; return; }
    const max = Math.max(1, ...st.histogram);
    box.innerHTML = `<div class="bp-avg"><strong>${avgText(st.average)}</strong>${stars(st.average * 2, { size: 18 })}<span class="small muted">${st.ratings} rating${st.ratings === 1 ? '' : 's'} · ${st.readers} read${st.likes ? ` · ${st.likes} ${icon('heartFill')}` : ''}</span></div>
      <div class="histo" aria-label="How people rated it">${st.histogram.map((n, i) => `<i style="--h:${Math.max(4, (n / max) * 100)}%" title="${(i + 1) / 2} stars: ${n}"></i>`).join('')}</div>`;
  };

  const drawMe = () => {
    const box = s.querySelector('.bp-me');
    if (!box) return;
    if (!state.user) { box.innerHTML = signedOutNote('rate, review and track this book'); return; }
    const e = myEntry(id);
    box.innerHTML = `<div class="me-card">
      <div class="seg status-seg" role="group" aria-label="Your shelf">${Object.entries(STATUS).map(([k, l]) => `<button type="button" data-status="${k}" aria-pressed="${e?.status === k}">${l}</button>`).join('')}</div>
      <div class="me-row">
        ${ratingInput(e?.rating || 0)}
        <button type="button" class="icon-btn like-btn${e?.liked ? ' on' : ''}" data-like aria-pressed="${!!e?.liked}" aria-label="${e?.liked ? 'Unlike' : 'Like'}">${icon(e?.liked ? 'heartFill' : 'heart')}</button>
      </div>
      <button type="button" class="btn ${e?.review ? 'ghost' : 'solid'} sm" data-write>${icon('review')}${e?.review ? 'Edit your review' : 'Write a review'}</button>
    </div>`;
    bindRating(box.querySelector('.rate'), async (v) => {
      try { await saveEntry(id, { rating: v || null, status: myEntry(id)?.status || 'read' }); drawMe(); drawStats(); toast(v ? `Rated ${v / 2} star${v === 2 ? '' : 's'}` : 'Rating removed'); } catch (x) { toast(x.message, { tone: 'error' }); drawMe(); }
    });
  };

  const drawReviews = async (append = false) => {
    const list = s.querySelector('.bp-reviews .rv-list');
    const more = s.querySelector('[data-more-rv]');
    const offset = append ? list.querySelectorAll('.rv').length : 0;
    try {
      const rows = await workReviews(id, { offset, limit: 15 });
      const html = rows.map((r) => reviewCard(r)).join('');
      if (append) list.insertAdjacentHTML('beforeend', html);
      else list.innerHTML = html || `<div class="empty-mini">${icon('review')}<p>No reviews yet. Read it? Say what you thought.</p></div>`;
      if (rows.length) fillReviewStats(list, rows);
      more.hidden = rows.length < 15;
    } catch { if (!append) list.innerHTML = `<p class="muted small">Reviews could not load.</p>`; }
  };

  s.addEventListener('click', async (e) => {
    const t = e.target;
    const st = t.closest('[data-status]')?.dataset.status;
    if (st) {
      const cur = myEntry(id);
      try {
        if (cur?.status === st && !cur.rating && !cur.review && !cur.liked) { await removeEntry(id); toast('Removed from your shelf'); }
        else { await saveEntry(id, { status: st }); toast(`Added to ${STATUS[st]}`); }
        drawMe(); drawStats();
      } catch (x) { toast(x.message, { tone: 'error' }); }
      return;
    }
    if (t.closest('[data-like]')) {
      const cur = myEntry(id);
      try { await saveEntry(id, { liked: !cur?.liked, status: cur?.status || 'read' }); drawMe(); drawStats(); } catch (x) { toast(x.message, { tone: 'error' }); }
      return;
    }
    if (t.closest('[data-write]')) { openLogSheet(id, { onSaved: () => { drawMe(); drawStats(); drawReviews(); } }); return; }
    if (t.closest('[data-more-rv]')) { drawReviews(true); return; }
    if (t.closest('[data-more]')) { desc.classList.remove('clamped'); t.closest('[data-more]').remove(); return; }
    const open = t.closest('[data-open]')?.dataset.open;
    if (open) { nav('read', open); return; }
    if (t.closest('[data-free]')) { e.preventDefault(); const { searchDiscover } = await import('./discover.js'); searchDiscover(w.title, id.startsWith('ia:') ? 'archive' : 'gutenberg'); nav('discover'); return; }
    const subj = t.closest('[data-subject]')?.dataset.subject;
    if (subj) { e.preventDefault(); home.q = subj; nav('books'); return; }
    if (t.closest('[data-addlist]')) { addToListSheet(id); return; }
    if (t.closest('[data-share]')) {
      const url = `${location.origin}${location.pathname}#book/${encodeURIComponent(id)}`;
      try {
        if (navigator.share) await navigator.share({ title: w.title, text: `${w.title} on Margin`, url });
        else { await navigator.clipboard.writeText(url); toast('Link copied'); }
      } catch { /* closed the share sheet */ }
    }
  });

  drawMe();
  drawStats();
  drawReviews();
}

/* ---------------- half-star rating input ---------------- */
function ratingInput(v) {
  return `<div class="rate" role="slider" tabindex="0" aria-label="Your rating" aria-valuemin="0" aria-valuemax="5" aria-valuenow="${v / 2}" aria-valuetext="${v ? `${v / 2} stars` : 'Not rated'}" data-v="${v}">
    ${stars(v, { size: 30, label: false })}<span class="rate-val">${v ? (v / 2).toFixed(1) : 'Rate'}</span>
  </div>`;
}

// Tap or drag across the stars; the left half of a star gives a half. Tap your rating again to clear it.
function bindRating(el, onChange, { live = false } = {}) {
  if (!el) return;
  const starsEl = el.querySelector('.stars');
  let v = +el.dataset.v || 0;
  let preview = v;
  const show = (x) => {
    starsEl.style.setProperty('--v', `${x * 10}%`);
    el.querySelector('.rate-val').textContent = x ? (x / 2).toFixed(1) : 'Rate';
    el.setAttribute('aria-valuenow', x / 2);
    el.setAttribute('aria-valuetext', x ? `${x / 2} stars` : 'Not rated');
  };
  const at = (clientX) => {
    const r = starsEl.getBoundingClientRect();
    return Math.max(1, Math.min(10, Math.ceil(((clientX - r.left) / r.width) * 10)));
  };
  let down = false;
  let moved = false;
  el.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('.stars')) return;
    down = true; moved = false;
    el.setPointerCapture(e.pointerId);
    preview = at(e.clientX); show(preview);
  });
  el.addEventListener('pointermove', (e) => {
    if (!down) return;
    const x = at(e.clientX);
    if (x !== preview) { moved = true; preview = x; show(x); }
  });
  const finish = () => {
    if (!down) return;
    down = false;
    const next = !moved && preview === v ? 0 : preview;
    v = next; el.dataset.v = v; show(v);
    if (live) onChange(v); else onChange(v);
  };
  el.addEventListener('pointerup', finish);
  el.addEventListener('pointercancel', () => { down = false; show(v); });
  el.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
    if (step == null && e.key !== 'Delete' && e.key !== 'Backspace') return;
    e.preventDefault();
    v = step == null ? 0 : Math.max(0, Math.min(10, v + step));
    el.dataset.v = v; show(v);
    clearTimeout(el._t);
    el._t = setTimeout(() => onChange(v), live ? 0 : 600);
  });
}

/* ---------------- the log sheet: status, rating, like, date, review ---------------- */
export async function openLogSheet(workId, { onSaved, title } = {}) {
  if (!state.user) { toast('Sign in to rate and review books.', { action: 'Sign in', onAction: () => { location.hash = '#welcome'; } }); return; }
  let w = cachedWork(workId);
  try { if (!w) w = await getWork(workId); await loadMyShelf(); } catch { /* shown below */ }
  if (!w) { toast('This book could not be loaded. Check your connection.', { tone: 'error' }); return; }
  const e = myEntry(workId) || {};
  const draft = { status: e.status || 'read', rating: e.rating || 0, liked: !!e.liked, review: e.review || '', spoiler: !!e.spoiler, finished_on: e.finished_on || new Date().toISOString().slice(0, 10) };
  const s = sheet({ title: title || (e.review ? 'Edit your review' : 'Rate and review'), wide: true, body: `
    <div class="log-book">${workCover(w)}<div><h3>${esc(w.title)}</h3><p class="muted small">${esc(authorLine(w))}${yearOf(w) ? ` · ${yearOf(w)}` : ''}</p></div></div>
    <div class="seg status-seg" role="group" aria-label="Shelf">${Object.entries(STATUS).map(([k, l]) => `<button type="button" data-status="${k}" aria-pressed="${draft.status === k}">${l}</button>`).join('')}</div>
    <div class="me-row">${ratingInput(draft.rating)}<button type="button" class="icon-btn like-btn${draft.liked ? ' on' : ''}" data-like aria-pressed="${draft.liked}" aria-label="Like">${icon(draft.liked ? 'heartFill' : 'heart')}</button></div>
    <label class="field" data-date ${draft.status === 'read' ? '' : 'hidden'}><span>Finished on</span><input type="date" name="finished" value="${esc(draft.finished_on)}" max="${new Date().toISOString().slice(0, 10)}"></label>
    <label class="field"><span>Your review</span><textarea name="review" rows="7" maxlength="10000" placeholder="What stayed with you? Others will see this on the book’s page and your profile.">${esc(draft.review)}</textarea><small class="count muted"></small></label>
    <label class="switch"><input type="checkbox" name="spoiler" ${draft.spoiler ? 'checked' : ''}><span>Contains spoilers</span></label>
    <div class="row-end">${e.work_id ? '<button type="button" class="btn ghost" data-remove>Remove from shelf</button>' : ''}<button type="button" class="btn solid" data-save>Save</button></div>` });
  const b = s.body;
  const ta = b.querySelector('textarea');
  const count = b.querySelector('.count');
  const upd = () => { count.textContent = ta.value.length > 9000 ? `${10000 - ta.value.length} characters left` : ''; };
  ta.addEventListener('input', upd); upd();
  bindRating(b.querySelector('.rate'), (v) => { draft.rating = v; });
  b.addEventListener('click', async (ev) => {
    const st = ev.target.closest('[data-status]')?.dataset.status;
    if (st) {
      draft.status = st;
      b.querySelectorAll('[data-status]').forEach((x) => x.setAttribute('aria-pressed', x.dataset.status === st));
      b.querySelector('[data-date]').hidden = st !== 'read';
      return;
    }
    const like = ev.target.closest('[data-like]');
    if (like) { draft.liked = !draft.liked; like.classList.toggle('on', draft.liked); like.setAttribute('aria-pressed', draft.liked); like.innerHTML = icon(draft.liked ? 'heartFill' : 'heart'); return; }
    if (ev.target.closest('[data-remove]')) {
      const ok = await confirmBox({ title: 'Remove from your shelf?', text: 'Your rating and review of this book are deleted.', confirm: 'Remove', danger: true });
      if (!ok) return;
      try { await removeEntry(workId); toast('Removed from your shelf'); s.close(); onSaved?.(); } catch (x) { toast(x.message, { tone: 'error' }); }
      return;
    }
    const save = ev.target.closest('[data-save]');
    if (save) {
      save.disabled = true;
      try {
        await saveEntry(workId, {
          status: draft.status,
          rating: draft.rating || null,
          liked: draft.liked,
          review: ta.value.trim(),
          spoiler: b.querySelector('[name=spoiler]').checked,
          finished_on: draft.status === 'read' ? (b.querySelector('[name=finished]').value || null) : null,
        });
        toast(ta.value.trim() ? 'Review saved' : 'Saved to your shelf');
        s.close();
        onSaved?.();
      } catch (x) { save.disabled = false; toast(x.message, { tone: 'error' }); }
    }
  });
}

// From the library or the end of a book: find the book in the catalogue, remember it, then rate it.
export async function rateLibraryBook(book, opts = {}) {
  if (!state.user) { toast('Sign in to rate and review books.', { action: 'Sign in', onAction: () => { location.hash = '#welcome'; } }); return; }
  const close = toast('Finding this book in the catalogue…', { duration: 8000 });
  let workId = '';
  try { workId = await resolveWork(book); } catch { /* handled below */ }
  close();
  if (!workId) {
    toast('This book is not in the catalogue. Search for it in Books to rate it.', { action: 'Search', onAction: () => { home.q = book.title; location.hash = '#books'; }, duration: 7000 });
    return;
  }
  if (book.workId !== workId) updateBook(book.id, { workId }, { silent: true }).catch(() => {});
  await getWorks([workId]).catch(() => {});
  openLogSheet(workId, { title: `Rate “${book.title}”`, ...opts });
}

export function setBooksQuery(q) { home.q = q; }

/* ---------------- add a book to one of your lists ---------------- */
export async function addToListSheet(workId) {
  if (!state.user) return;
  const s = sheet({ title: 'Add to a list', body: '<p class="muted">Loading your lists…</p>' });
  let lists = await userLists(state.user.id).catch(() => []);
  const draw = () => {
    s.body.innerHTML = `${lists.length ? `<ul class="pick-list">${lists.map((l) => {
      const has = (l.items || []).some((i) => i.work_id === workId);
      return `<li><button type="button" data-pick="${esc(l.id)}" ${has ? 'disabled' : ''}>${icon(has ? 'check' : 'plus')}<span><strong>${esc(l.title)}</strong><span class="small muted">${l.items?.length || 0} books${l.is_public ? '' : ' · Private'}</span></span></button></li>`;
    }).join('')}</ul>` : '<p class="muted">You have no lists yet. Make your first one.</p>'}
    <form class="new-list"><label class="field"><span>New list</span><input name="title" maxlength="100" placeholder="Books that made me cry on a train" required></label>
    <label class="switch"><input type="checkbox" name="ranked"><span>Ranked list (numbered)</span></label>
    <div class="row-end"><button class="btn solid" type="submit">Create and add</button></div></form>`;
  };
  draw();
  s.body.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-pick]');
    if (!b) return;
    b.disabled = true;
    try { await addToList(b.dataset.pick, workId); toast('Added to the list', { action: 'Open list', onAction: () => { location.hash = `#list/${b.dataset.pick}`; } }); s.close(); } catch (x) { b.disabled = false; toast(x.message, { tone: 'error' }); }
  });
  s.body.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const btn = f.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      const l = await saveList({ title: f.title.value, ranked: f.ranked.checked });
      await addToList(l.id, workId);
      toast(`Added to “${l.title}”`, { action: 'Open list', onAction: () => { location.hash = `#list/${l.id}`; } });
      s.close();
    } catch (x) { btn.disabled = false; toast(x.message, { tone: 'error' }); }
  });
}
