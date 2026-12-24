// Profiles: what someone has read, when, how they rated it and what they wrote. Public by default.
import { esc } from './util.js';
import { icon } from './icons.js';
import { toast, sheet, confirmBox, dropOverlays } from './ui.js';
import { state } from './store.js';
import { avatar } from './account.js';
import { stars, workCover, listCards, personRow } from './books.js';
import {
  myProfile, profileByUsername, userShelf, userCounts, updateProfile, getWorks, cachedWork, loadMyShelf, report,
  socialCounts, myFollowing, follow, followList, blockUser, isBlockedByMe, userLists, saveList, unreadCount,
} from './social.js';

const TABS = [
  ['diary', 'Diary'],
  ['reviews', 'Reviews'],
  ['reading', 'Reading'],
  ['want', 'Want to read'],
  ['lists', 'Lists'],
];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const nameOf = (p) => p.display_name || p.username;
const joined = (p) => { const d = new Date(p.created_at); return `Reading on Margin since ${MONTHS[d.getMonth()]} ${d.getFullYear()}`; };

export async function renderProfile(root, nav, username, tab = 'diary') {
  const own = !username;
  if (own && !state.user) {
    root.innerHTML = `<div class="screen"><div class="screen-head"><div><h1>Your <span class="stroke">profile</span></h1><p>A diary of every book you finish, your ratings and reviews, in one page you can share.</p></div></div>
      <div class="signin-note big">${icon('user')}<p>Sign in to keep a reading diary, rate books and follow what other readers think. Your library keeps working without an account.</p><a class="btn solid" href="#welcome">Sign in or create an account</a></div>
      <a class="btn ghost" href="#settings">${icon('gear')}Settings</a></div>`;
    return;
  }
  root.innerHTML = '<div class="screen profile"><p class="muted">Loading…</p></div>';
  let p;
  try { p = own ? await myProfile() : await profileByUsername(username); } catch { p = undefined; }
  if (!root.isConnected) return;
  if (p === undefined) { root.innerHTML = `<div class="screen"><div class="empty-mini">${icon('wifiOff')}<p>${navigator.onLine ? 'This profile could not load. Try again.' : 'You are offline. Profiles need a connection.'}</p></div></div>`; return; }
  if (!p) {
    root.innerHTML = `<div class="screen"><div class="empty-mini">${icon('user')}<p>${own ? 'Your profile is still being set up. Reload in a moment.' : `There is no reader called @${esc(username)}, or their profile is private.`}</p><a class="btn ghost sm" href="#books">Find books</a></div></div>`;
    return;
  }
  const mine = state.user && p.id === state.user.id;
  if (mine && !own && !tab) tab = 'diary';
  if (!TABS.some(([k]) => k === tab)) tab = 'diary';
  document.title = `${nameOf(p)} · Margin`;
  const pic = p.avatar_url || (mine ? state.user.avatar : '');

  root.innerHTML = `<div class="screen profile">
    <header class="pf-head">
      ${avatar({ name: nameOf(p), avatar: pic }, 88)}
      <div class="pf-id">
        <h1>${esc(nameOf(p))}</h1>
        <p class="muted">@${esc(p.username)}${mine && !p.is_public ? ` · ${icon('eye')}Only you can see this profile` : ''}</p>
        ${p.bio ? `<p class="pf-bio">${esc(p.bio)}</p>` : ''}
        <p class="small muted">${joined(p)}</p>
      </div>
      <div class="pf-acts">
        ${mine ? `<a class="btn solid sm" href="#inbox">${icon('review')}Messages<span class="badge" data-unread hidden></span></a><button class="btn ghost sm" data-edit>${icon('edit')}Edit profile</button><a class="btn ghost sm" href="#settings">${icon('gear')}Settings</a>` : ''}
        ${!mine && state.user ? `<button class="btn solid sm" data-follow aria-pressed="false">Follow</button><a class="btn ghost sm" href="#chat/${esc(p.username)}">${icon('review')}Message</a>` : ''}
        ${!mine && !state.user ? `<a class="btn solid sm" href="#welcome">Sign in to follow</a>` : ''}
        ${p.instagram ? `<a class="btn ghost sm" href="https://www.instagram.com/${encodeURIComponent(p.instagram)}/" target="_blank" rel="noopener noreferrer me">${icon('instagram')}@${esc(p.instagram)}</a>` : mine ? `<button class="btn ghost sm" data-edit data-focus="instagram">${icon('instagram')}Add Instagram</button>` : ''}
        <button class="btn ghost sm" data-share>${icon('share')}Share</button>
        ${!mine && state.user ? `<button class="btn ghost sm" data-more aria-label="More">${icon('more')}</button>` : ''}
      </div>
    </header>
    <p class="pf-social" data-social><button class="link-btn" data-flist="followers"><b>–</b> followers</button><button class="link-btn" data-flist="following"><b>–</b> following</button></p>
    <div class="pf-stats" data-stats><div><strong>–</strong><span>Books read</span></div><div><strong>–</strong><span>This year</span></div><div><strong>–</strong><span>Reviews</span></div><div><strong>–</strong><span>Want to read</span></div></div>
    <section class="pf-favs" data-favs hidden><h2 class="sec-h">Favourite books</h2><div class="fav-row"></div></section>
    <div class="seg pf-tabs" role="tablist" aria-label="Shelves">${TABS.map(([k, l]) => `<button type="button" role="tab" data-tab-k="${k}" aria-selected="${k === tab}">${l}</button>`).join('')}</div>
    <section class="pf-body" data-body aria-live="polite"></section>
  </div>`;
  const s = root.firstElementChild;

  socialCounts(p.id).then((c) => {
    const box = s.querySelector('[data-social]');
    if (!box) return;
    box.querySelector('[data-flist=followers] b').textContent = c.followers;
    box.querySelector('[data-flist=following] b').textContent = c.following;
  }).catch(() => {});
  if (mine) unreadCount().then((n) => { const b = s.querySelector('[data-unread]'); if (b && n) { b.textContent = n; b.hidden = false; } }).catch(() => {});
  const fb = s.querySelector('[data-follow]');
  const setFollow = (on) => { if (!fb) return; fb.setAttribute('aria-pressed', on); fb.textContent = on ? 'Following' : 'Follow'; fb.classList.toggle('solid', !on); fb.classList.toggle('ghost', on); };
  if (fb) myFollowing().then((set) => setFollow(set.has(p.id))).catch(() => {});

  userCounts(p.id).then((c) => {
    const box = s.querySelector('[data-stats]');
    if (!box) return;
    box.innerHTML = [[c.read, 'Books read'], [c.thisYear, 'This year'], [c.reviews, 'Reviews'], [c.want, 'Want to read']]
      .map(([n, l]) => `<div><strong>${n}</strong><span>${l}</span></div>`).join('');
  }).catch(() => {});

  if (p.favourites?.length) {
    getWorks(p.favourites).then((ws) => {
      const box = s.querySelector('[data-favs]');
      if (!box || !ws.length) return;
      const order = p.favourites.map((id) => ws.find((w) => w.id === id)).filter(Boolean);
      box.querySelector('.fav-row').innerHTML = order.map((w) => `<a href="#book/${esc(w.id)}" title="${esc(w.title)}">${workCover(w, { small: false })}</a>`).join('');
      box.hidden = false;
    }).catch(() => {});
  } else if (mine) {
    const box = s.querySelector('[data-favs]');
    box.hidden = false;
    box.querySelector('.fav-row').innerHTML = `<button class="fav-empty" data-edit>${icon('plus')}<span>Pick up to four favourites</span></button>`;
  }

  const body = s.querySelector('[data-body]');
  const drawTab = async (k) => {
    tab = k;
    s.querySelectorAll('[data-tab-k]').forEach((b) => b.setAttribute('aria-selected', b.dataset.tabK === k));
    const hash = own ? `#me${k === 'diary' ? '' : `/${k}`}` : `#u/${encodeURIComponent(p.username)}${k === 'diary' ? '' : `/${k}`}`;
    if (location.hash !== hash) history.replaceState(null, '', hash);
    body.innerHTML = '<p class="muted small">Loading…</p>';
    try {
      if (k === 'lists') {
        const ls = await userLists(p.id);
        if (tab !== k || !body.isConnected) return;
        body.innerHTML = `${mine ? `<div class="row-start"><button class="btn ghost sm" data-newlist>${icon('plus')}New list</button></div>` : ''}${ls.length ? await listCards(ls) : `<div class="empty-mini">${icon('list')}<p>${mine ? 'Make lists of books: favourites of the year, books for a trip, the best of a genre.' : 'No lists yet.'}</p></div>`}`;
        return;
      }
      const rows = await userShelf(p.id, k === 'diary' ? { status: 'read' } : k === 'reviews' ? { reviewed: true } : { status: k });
      if (tab !== k || !body.isConnected) return;
      body.innerHTML = rows.length ? (k === 'diary' ? diary(rows) : k === 'reviews' ? reviews(rows) : shelfRows(rows)) : emptyTab(k, mine);
    } catch { body.innerHTML = '<p class="muted small">This shelf could not load.</p>'; }
  };

  s.addEventListener('click', async (e) => {
    const k = e.target.closest('[data-tab-k]')?.dataset.tabK;
    if (k) { drawTab(k); return; }
    const ed = e.target.closest('[data-edit]');
    if (ed) { editProfile(p, () => renderProfile(root, nav, username, tab), ed.dataset.focus); return; }
    const rev = e.target.closest('[data-reveal]');
    if (rev) { rev.closest('[data-spoiler]').classList.add('shown'); rev.remove(); return; }
    if (e.target.closest('[data-follow]')) {
      const on = fb.getAttribute('aria-pressed') !== 'true';
      setFollow(on);
      const n = s.querySelector('[data-flist=followers] b');
      n.textContent = Math.max(0, (parseInt(n.textContent, 10) || 0) + (on ? 1 : -1));
      try { await follow(p.id, on); } catch (x) { setFollow(!on); toast(x.message, { tone: 'error' }); }
      return;
    }
    const fl = e.target.closest('[data-flist]')?.dataset.flist;
    if (fl) { peopleSheet(p, fl); return; }
    if (e.target.closest('[data-newlist]')) { newListSheet(); return; }
    if (e.target.closest('[data-more]')) { moreSheet(p); return; }
    if (e.target.closest('[data-share]')) {
      const url = `${location.origin}${location.pathname}#u/${encodeURIComponent(p.username)}`;
      try {
        if (navigator.share) await navigator.share({ title: `${nameOf(p)} on Margin`, url });
        else { await navigator.clipboard.writeText(url); toast('Profile link copied'); }
      } catch { /* closed the share sheet */ }
      return;
    }
    if (e.target.closest('[data-report]')) {
      try { await report('profile', p.id); toast('Thanks. The profile has been reported.'); } catch (x) { toast(x.message, { tone: 'error' }); }
    }
  });
  drawTab(tab);
}

function emptyTab(k, mine) {
  const msg = {
    diary: mine ? 'Books you mark as read show up here, by the date you finished them.' : 'No books logged yet.',
    reviews: mine ? 'Your reviews show up here. Open any book and write what you thought.' : 'No reviews yet.',
    reading: mine ? 'Books you are reading now show up here.' : 'Not reading anything right now.',
    want: mine ? 'Save books you want to read and they wait for you here.' : 'Nothing saved yet.',
  }[k];
  return `<div class="empty-mini">${icon(k === 'reviews' ? 'review' : 'book')}<p>${msg}</p>${mine ? '<a class="btn ghost sm" href="#books">Find books</a>' : ''}</div>`;
}

// The diary: books by the month they were finished, newest first.
function diary(rows) {
  let month = '';
  return `<ol class="diary">${rows.map((r) => {
    const w = r.work || cachedWork(r.work_id);
    if (!w) return '';
    const d = r.finished_on ? new Date(`${r.finished_on}T12:00:00`) : null;
    const m = d ? `${MONTHS[d.getMonth()]} ${d.getFullYear()}` : 'Date not set';
    const head = m !== month ? `<li class="diary-month">${m}</li>` : '';
    month = m;
    return `${head}<li><a class="diary-row" href="#book/${esc(w.id)}">
      <span class="diary-day">${d ? d.getDate() : ''}</span>
      ${workCover(w)}
      <span class="diary-t"><strong>${esc(w.title)}</strong><span class="small muted">${esc((w.authors || [])[0] || '')}${w.year ? ` · ${w.year}` : ''}</span></span>
      <span class="diary-m">${r.rating ? stars(r.rating, { size: 14 }) : ''}${r.liked ? `<span class="liked">${icon('heartFill')}</span>` : ''}${r.review ? `<span class="muted" title="Has a review">${icon('review')}</span>` : ''}</span>
    </a></li>`;
  }).join('')}</ol>`;
}

function reviews(rows) {
  return `<div class="rv-list">${rows.map((r) => {
    const w = r.work || cachedWork(r.work_id);
    if (!w) return '';
    const paras = esc(r.review).split(/\n{2,}/).map((t) => `<p>${t.replace(/\n/g, '<br>')}</p>`).join('');
    return `<article class="rv with-book">
      <a class="rv-book" href="#book/${esc(w.id)}" aria-label="${esc(w.title)}">${workCover(w)}</a>
      <div class="rv-main">
        <a class="rv-title" href="#book/${esc(w.id)}">${esc(w.title)}${w.year ? ` <span>${w.year}</span>` : ''}</a>
        <div class="rv-head">${r.rating ? stars(r.rating, { size: 14 }) : ''}${r.liked ? `<span class="liked">${icon('heartFill')}</span>` : ''}</div>
        ${r.spoiler ? `<div class="rv-text spoiler" data-spoiler><button type="button" class="spoiler-cover" data-reveal>This review has spoilers. Tap to read it.</button>${paras}</div>` : `<div class="rv-text">${paras}</div>`}
      </div>
    </article>`;
  }).join('')}</div>`;
}

function shelfRows(rows) {
  return `<div class="shelf-grid">${rows.map((r) => {
    const w = r.work || cachedWork(r.work_id);
    return w ? `<a class="sb" href="#book/${esc(w.id)}">${workCover(w)}<span class="sb-title">${esc(w.title)}</span><span class="sb-meta">${esc((w.authors || [])[0] || '')}</span></a>` : '';
  }).join('')}</div>`;
}

/* ---------------- edit your profile ---------------- */
async function editProfile(p, done, focus) {
  const shelf = await loadMyShelf().catch(() => new Map());
  const readIds = [...shelf.values()].filter((r) => r.status === 'read' || r.liked || r.rating).map((r) => r.work_id);
  await getWorks(readIds.slice(0, 60)).catch(() => {});
  let favs = [...(p.favourites || [])];
  const pool = [...new Set([...favs, ...readIds])].map((id) => cachedWork(id)).filter(Boolean);
  const s = sheet({ title: 'Edit profile', wide: true, body: `
    <form class="edit-pf" novalidate>
      <label class="field"><span>Name</span><input name="display_name" maxlength="50" value="${esc(p.display_name || '')}" autocomplete="name"></label>
      <label class="field"><span>Username</span><input name="username" maxlength="20" value="${esc(p.username)}" autocapitalize="none" autocomplete="username" spellcheck="false" pattern="[a-z0-9_]{3,20}"><small class="muted">Your page is at #u/<b data-un>${esc(p.username)}</b>. 3 to 20 lowercase letters, numbers or _.</small></label>
      <label class="field"><span>About you</span><textarea name="bio" rows="3" maxlength="300" placeholder="What do you like to read?">${esc(p.bio || '')}</textarea></label>
      <label class="field"><span>Instagram</span><input name="instagram" maxlength="60" value="${esc(p.instagram || '')}" placeholder="your.username or a profile link" autocapitalize="none" spellcheck="false" inputmode="url"><small class="muted">Shown on your profile as a button that opens your Instagram.</small></label>
      <label class="switch"><input type="checkbox" name="is_public" ${p.is_public ? 'checked' : ''}><span>Public profile: anyone can see your diary, ratings and reviews. Turn it off to keep them to yourself. Highlights and notes are always private.</span></label>
      <fieldset class="fav-pick"><legend>Favourite books <span class="muted small" data-favn></span></legend>
        ${pool.length ? `<div class="fav-grid">${pool.map((w) => `<button type="button" class="fav-opt" data-fav="${esc(w.id)}" aria-pressed="${favs.includes(w.id)}" title="${esc(w.title)}">${workCover(w)}<span>${esc(w.title)}</span></button>`).join('')}</div>`
          : '<p class="muted small">Rate or mark books as read and you can pick favourites from them here.</p>'}
      </fieldset>
      <p class="form-error" role="alert" hidden></p>
      <div class="row-end"><button type="submit" class="btn solid">Save profile</button></div>
    </form>` });
  const f = s.body.querySelector('form');
  if (focus && f[focus]) setTimeout(() => f[focus].focus(), 260);
  const err = f.querySelector('.form-error');
  const favN = f.querySelector('[data-favn]');
  const showN = () => { if (favN) favN.textContent = `${favs.length} of 4`; };
  showN();
  f.username.addEventListener('input', () => {
    f.username.value = f.username.value.toLowerCase().replace(/[^a-z0-9_]/g, '');
    f.querySelector('[data-un]').textContent = f.username.value || '…';
  });
  f.addEventListener('click', (e) => {
    const b = e.target.closest('[data-fav]');
    if (!b) return;
    const id = b.dataset.fav;
    if (favs.includes(id)) favs = favs.filter((x) => x !== id);
    else if (favs.length >= 4) { toast('Four favourites at most. Remove one first.'); return; }
    else favs.push(id);
    b.setAttribute('aria-pressed', favs.includes(id));
    showN();
  });
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.hidden = true;
    const username = f.username.value.trim();
    if (!/^[a-z0-9_]{3,20}$/.test(username)) { err.textContent = 'Usernames are 3 to 20 lowercase letters, numbers or _.'; err.hidden = false; f.username.focus(); return; }
    // Accept @name, name or a full instagram.com link.
    const igRaw = f.instagram.value.trim();
    const instagram = (igRaw.match(/instagram\.com\/([A-Za-z0-9._]{1,30})/i)?.[1] || igRaw.replace(/^@/, '')).trim();
    if (instagram && !/^[A-Za-z0-9._]{1,30}$/.test(instagram)) { err.textContent = 'That Instagram username does not look right. Use only letters, numbers, . and _.'; err.hidden = false; f.instagram.focus(); return; }
    const btn = f.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      await updateProfile({ display_name: f.display_name.value.trim(), username, bio: f.bio.value.trim(), is_public: f.is_public.checked, favourites: favs, instagram: instagram || null });
      toast('Profile saved');
      s.close();
      done?.();
    } catch (x) { err.textContent = x.message; err.hidden = false; btn.disabled = false; }
  });
}

async function peopleSheet(p, which) {
  const s = sheet({ title: which === 'followers' ? `Following ${nameOf(p)}` : `${nameOf(p)} follows`, body: '<p class="muted">Loading…</p>' });
  const list = await followList(p.id, which).catch(() => []);
  s.body.innerHTML = list.length ? `<ul class="people">${list.map(personRow).join('')}</ul>` : `<p class="muted">${which === 'followers' ? 'No followers yet.' : 'Not following anyone yet.'}</p>`;
  s.body.addEventListener('click', async (e) => { const a = e.target.closest('a[href^="#"]'); if (!a) return; e.preventDefault(); await dropOverlays(); location.hash = a.getAttribute('href'); });
}

export function newListSheet(existing, done) {
  const l = existing || {};
  const s = sheet({ title: existing ? 'Edit list' : 'New list', body: `<form class="list-form">
    <label class="field"><span>Name</span><input name="title" maxlength="100" required value="${esc(l.title || '')}" placeholder="Books that made me cry on a train"></label>
    <label class="field"><span>About this list</span><textarea name="description" rows="3" maxlength="1000">${esc(l.description || '')}</textarea></label>
    <label class="switch"><input type="checkbox" name="ranked" ${l.ranked ? 'checked' : ''}><span>Ranked list (numbered)</span></label>
    <label class="switch"><input type="checkbox" name="is_public" ${l.is_public === false ? '' : 'checked'}><span>Anyone can see this list</span></label>
    <div class="row-end"><button class="btn solid" type="submit">${existing ? 'Save list' : 'Create list'}</button></div></form>` });
  s.body.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const btn = f.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      const saved = await saveList({ title: f.title.value, description: f.description.value, ranked: f.ranked.checked, is_public: f.is_public.checked }, existing?.id);
      if (done) { s.close(); done(saved); } else { await dropOverlays(); location.hash = `#list/${saved.id}`; }
    } catch (x) { btn.disabled = false; toast(x.message, { tone: 'error' }); }
  });
}

async function moreSheet(p) {
  const blocked = await isBlockedByMe(p.id).catch(() => false);
  const s = sheet({ title: nameOf(p), body: `<div class="act-list">
    <button data-m="block" class="${blocked ? '' : 'danger'}">${icon('close')}${blocked ? 'Unblock' : 'Block'} @${esc(p.username)}</button>
    <button data-m="report">${icon('flag')}Report this profile</button></div>` });
  s.body.addEventListener('click', async (e) => {
    const m = e.target.closest('[data-m]')?.dataset.m;
    if (!m) return;
    await dropOverlays();
    if (m === 'report') { try { await report('profile', p.id); toast('Thanks. The profile has been reported.'); } catch (x) { toast(x.message, { tone: 'error' }); } }
    if (m === 'block') {
      if (!blocked && !(await confirmBox({ title: `Block @${p.username}?`, text: 'They cannot follow you, message you or invite you to read together, and you stop following each other.', confirm: 'Block', danger: true }))) return;
      try { await blockUser(p.id, !blocked); toast(blocked ? 'Unblocked' : 'Blocked'); } catch { toast('Could not do that. Try again.', { tone: 'error' }); }
    }
  });
}
