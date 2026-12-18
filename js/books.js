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
  return `<article class="rv${showBook ? ' with-book' : ''}">
    ${showBook && w ? `<a class="rv-book" href="#book/${esc(w.id)}" aria-label="${esc(w.title)}">${workCover(w)}</a>` : ''}
    <div class="rv-main">
      ${showBook && w ? `<a class="rv-title" href="#book/${esc(w.id)}">${esc(w.title)}${yearOf(w) ? ` <span>${yearOf(w)}</span>` : ''}</a>` : ''}
      <div class="rv-head">${personLink(r.profile)}${r.rating ? stars(r.rating, { size: 14 }) : ''}${r.liked ? `<span class="liked" title="Liked">${icon('heartFill')}</span>` : ''}<time class="small muted">${esc(fmtAgo(new Date(r.reviewed_at).getTime()))}</time></div>
      ${reviewText(r)}
      ${!mine && state.user ? `<div class="rv-acts"><button type="button" class="link-btn" data-report="${esc(r.user_id)}:${esc(r.work_id)}">${icon('flag')}Report</button></div>` : ''}
    </div>
  </article>`;
}

function bindReviewActions(root) {
  root.addEventListener('click', async (e) => {
    const rev = e.target.closest('[data-reveal]');
    if (rev) { rev.closest('[data-spoiler]').classList.add('shown'); rev.remove(); return; }
    const rep = e.target.closest('[data-report]');
    if (rep) {
      const ok = await confirmBox({ title: 'Report this review?', text: 'Report reviews that are abusive, hateful, spam, or that give away a plot without a spoiler warning. It is hidden for everyone if it breaks the rules.', confirm: 'Report review' });
      if (!ok) return;
      try { await report('review', rep.dataset.report); toast('Thanks. The review has been reported.'); rep.remove(); } catch (x) { toast(x.message, { tone: 'error' }); }
    }
  });
}

function shelfGrid(list, statsMap) {
  return `<div class="shelf-grid">${list.map((w) => {
    const st = statsMap?.get(w.id);
    return `<a class="sb" href="#book/${esc(w.id)}">${workCover(w)}<span class="sb-title">${esc(w.title)}</span>${st?.ratings ? `<span class="sb-meta">${stars(st.average * 2, { size: 12 })}<span>${avgText(st.average)}</span></span>` : w.authors?.length ? `<span class="sb-meta">${esc(w.authors[0])}</span>` : ''}</a>`;
  }).join('')}</div>`;
}

const signedOutNote = (what) => `<div class="signin-note">${icon('user')}<p>Sign in to ${what}. Reading stays free without an account.</p><a class="btn solid sm" href="#welcome">Sign in</a></div>`;

/* ---------------- the Books home ---------------- */
const home = { q: '', results: null };

export async function renderBooksHome(root, nav) {
  root.innerHTML = `<div class="screen books-home">
    <div class="screen-head"><div><h1>What are you <span class="stroke">reading</span>?</h1><p>Rate the books you have read, review them, and see what everyone else thinks.</p></div></div>
    <form class="disc-top" role="search">
      <label class="disc-search">${icon('search')}<input type="search" name="q" placeholder="Any book, any author" aria-label="Search all books" autocomplete="off" enterkeyhint="search"></label>
      <button class="btn solid" type="submit">Search</button>
    </form>
    <section class="bh-results" hidden><h2 class="sec-h"></h2><div class="bh-res-list"></div></section>
    <section class="bh-popular"><h2 class="sec-h">Popular on Margin this month</h2><div class="bh-pop"></div></section>
    <section class="bh-reviews"><h2 class="sec-h">Latest reviews</h2><div class="rv-list"></div></section>
    <section class="bh-trending"><h2 class="sec-h">Trending today</h2><p class="sec-sub">What readers are opening on Open Library right now.</p><div class="bh-trend"></div></section>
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
    box.hidden = false;
    box.querySelector('.sec-h').textContent = `Books matching “${home.q}”`;
    list.innerHTML = '<div class="shelf-grid">' + Array.from({ length: 6 }, () => '<div class="sb skeleton"><div class="cover"></div><span class="sb-title">Loading</span></div>').join('') + '</div>';
    try {
      const res = await searchBooks(home.q, ctrl.signal);
      if (!res.length) { list.innerHTML = `<div class="empty-mini">${icon('search')}<p>No books found. Check the spelling, or try the author’s name.</p></div>`; return; }
      list.innerHTML = shelfGrid(res);
      const st = await workStats(res.map((r) => r.id)).catch(() => new Map());
      if (st.size && !ctrl.signal.aborted) list.innerHTML = shelfGrid(res, st);
    } catch (e) {
      if (ctrl.signal.aborted) return;
      list.innerHTML = `<div class="empty-mini">${icon('wifiOff')}<p>${navigator.onLine ? 'The book search did not answer. Try again in a moment.' : 'You are offline. Search needs a connection.'}</p></div>`;
    }
  };

  s.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); home.q = input.value.trim(); input.blur(); runSearch(); });
  input.addEventListener('input', debounce(() => {
    const v = input.value.trim();
    if (v !== home.q && (v.length > 2 || !v)) { home.q = v; runSearch(); }
  }, 600));
  if (home.q) runSearch();

  // Popular on Margin and the latest reviews, from everyone.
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
  }).catch(() => {
    s.querySelector('.bh-popular').hidden = true;
    rv.innerHTML = `<div class="empty-mini">${icon('wifiOff')}<p>Reviews could not load. Check your connection.</p></div>`;
  });

  // Trending on Open Library: fresh every day, so the page is never empty.
  const tr = s.querySelector('.bh-trend');
  tr.innerHTML = '<p class="muted small">Loading…</p>';
  fetch('https://openlibrary.org/trending/daily.json?limit=18').then((r) => r.json()).then((j) => {
    const list = (j.works || []).filter((d) => d.key && d.title).map((d) => ({
      id: `ol:${d.key.split('/').pop()}`, title: d.title, authors: (d.author_name || []).slice(0, 2), year: d.first_publish_year || null,
      cover_url: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : '',
    }));
    tr.innerHTML = list.length ? shelfGrid(list) : '';
    if (!list.length) s.querySelector('.bh-trending').hidden = true;
  }).catch(() => { s.querySelector('.bh-trending').hidden = true; });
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
