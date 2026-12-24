// Lists: anyone can gather books under a name, ranked or not, and share them.
import { esc, debounce } from './util.js';
import { icon } from './icons.js';
import { toast, confirmBox } from './ui.js';
import { state } from './store.js';
import { avatar } from './account.js';
import { workCover } from './books.js';
import { newListSheet } from './profile.js';
import { getList, deleteList, addToList, removeFromList, reorderList, searchBooks, report } from './social.js';

export async function renderList(root, nav, id) {
  root.innerHTML = '<div class="screen list-page"><p class="muted">Loading…</p></div>';
  let l;
  try { l = await getList(id); } catch { l = undefined; }
  if (!root.isConnected) return;
  if (!l) {
    root.innerHTML = `<div class="screen"><div class="empty-mini">${icon('list')}<p>${l === undefined && !navigator.onLine ? 'You are offline. Lists need a connection.' : 'This list does not exist, or it is private.'}</p><a class="btn ghost sm" href="#books">Find books</a></div></div>`;
    return;
  }
  const mine = state.user && l.user_id === state.user.id;
  const p = l.profile || {};
  const name = p.display_name || p.username || 'A reader';
  document.title = `${l.title} · Margin`;

  const draw = () => {
    // Keep what is being typed: adding a book redraws the page underneath the search box.
    const was = root.querySelector('.lp-add input');
    const typed = was?.value || '';
    const focused = was && document.activeElement === was;
    root.innerHTML = `<div class="screen list-page">
      <header class="lp-head">
        <h1>${esc(l.title)}</h1>
        <p class="lp-by"><a class="who" href="#u/${esc(p.username || '')}">${avatar({ name, avatar: p.avatar_url }, 28)}<span>${esc(name)}</span></a><span class="muted small">${l.items.length} book${l.items.length === 1 ? '' : 's'}${l.ranked ? ' · Ranked' : ''}${l.is_public ? '' : ' · Only you can see this'}</span></p>
        ${l.description ? `<p class="lp-desc">${esc(l.description)}</p>` : ''}
        <div class="bp-links">
          ${mine ? `<button class="btn ghost sm" data-edit>${icon('edit')}Edit list</button><button class="btn ghost sm" data-delete>${icon('trash')}Delete</button>` : ''}
          <button class="btn ghost sm" data-share>${icon('share')}Share</button>
          ${!mine && state.user ? `<button class="btn ghost sm" data-report aria-label="Report this list">${icon('flag')}</button>` : ''}
        </div>
      </header>
      ${mine ? `<form class="disc-top lp-add" role="search"><label class="disc-search">${icon('plus')}<input type="search" name="q" placeholder="Add a book: search by title or author" aria-label="Add a book to this list" autocomplete="off"></label></form><div class="lp-found"></div>` : ''}
      ${l.items.length ? `<ol class="lp-items${l.ranked ? ' ranked' : ''}">${l.items.map((it, i) => {
        const w = it.work;
        if (!w) return '';
        return `<li class="lp-item">
          ${l.ranked ? `<span class="lp-n">${i + 1}</span>` : ''}
          <a href="#book/${esc(w.id)}" class="lp-cover">${workCover(w)}</a>
          <div class="lp-t"><a href="#book/${esc(w.id)}"><strong>${esc(w.title)}</strong></a><span class="small muted">${esc((w.authors || [])[0] || '')}${w.year ? ` · ${w.year}` : ''}</span>${it.note ? `<p>${esc(it.note)}</p>` : ''}</div>
          ${mine ? `<div class="lp-tools">
            <button class="icon-btn sm" data-up="${i}" aria-label="Move up" ${i === 0 ? 'disabled' : ''}>${icon('back')}</button>
            <button class="icon-btn sm" data-down="${i}" aria-label="Move down" ${i === l.items.length - 1 ? 'disabled' : ''}>${icon('back')}</button>
            <button class="icon-btn sm" data-remove="${esc(w.id)}" aria-label="Remove from list">${icon('close')}</button></div>` : ''}
        </li>`;
      }).join('')}</ol>` : `<div class="empty-mini">${icon('list')}<p>${mine ? 'No books yet. Search above to add the first one.' : 'This list is empty.'}</p></div>`}
    </div>`;
    if (mine) bindAdd(typed, focused);
  };

  const bindAdd = (typed = '', focused = false) => {
    const input = root.querySelector('.lp-add input');
    const found = root.querySelector('.lp-found');
    let turn = 0;
    const run = debounce(async () => {
      const q = input.value.trim();
      if (q.length < 2) return;
      const mineTurn = ++turn;
      const res = await searchBooks(q).catch(() => null);
      if (mineTurn !== turn || input.value.trim() !== q || !found.isConnected) return;
      if (!res) { found.innerHTML = '<p class="muted small">Search did not answer. Check your connection and try again.</p>'; return; }
      found.innerHTML = res.length ? `<ul class="lp-results">${res.slice(0, 8).map((w) => `<li><button type="button" data-add="${esc(w.id)}" ${l.items.some((i) => i.work_id === w.id) ? 'disabled' : ''}>${workCover(w)}<span><strong>${esc(w.title)}</strong><span class="small muted">${esc((w.authors || [])[0] || '')}${w.year ? ` · ${w.year}` : ''}</span></span>${icon(l.items.some((i) => i.work_id === w.id) ? 'check' : 'plus')}</button></li>`).join('')}</ul>` : '<p class="muted small">No books found.</p>';
    }, 450);
    // Old results go at once, so a tap never adds a book from the previous search.
    input.addEventListener('input', () => { turn++; found.innerHTML = input.value.trim().length < 2 ? '' : '<p class="muted small">Searching…</p>'; run(); });
    root.querySelector('.lp-add').addEventListener('submit', (e) => { e.preventDefault(); run(); });
    if (focused) input.focus();
    if (typed) { input.value = typed; input.dispatchEvent(new Event('input')); }
  };

  const reload = async () => { const fresh = await getList(id).catch(() => null); if (fresh && root.isConnected) { l = fresh; draw(); } };

  root.addEventListener('click', async (e) => {
    const t = e.target;
    const add = t.closest('[data-add]')?.dataset.add;
    if (add) {
      t.closest('[data-add]').disabled = true;
      root.querySelector('.lp-add input').value = '';
      try { await addToList(id, add); toast('Added'); await reload(); } catch (x) { toast(x.message, { tone: 'error' }); } return; }
    const rm = t.closest('[data-remove]')?.dataset.remove;
    if (rm) { try { await removeFromList(id, rm); l.items = l.items.filter((i) => i.work_id !== rm); draw(); toast('Removed from the list'); } catch { toast('Could not remove it. Try again.', { tone: 'error' }); } return; }
    const up = t.closest('[data-up]')?.dataset.up;
    const down = t.closest('[data-down]')?.dataset.down;
    if (up != null || down != null) {
      const i = +(up ?? down);
      const j = up != null ? i - 1 : i + 1;
      [l.items[i], l.items[j]] = [l.items[j], l.items[i]];
      draw();
      reorderList(id, l.items.map((x) => x.work_id)).catch(() => toast('Could not save the order.', { tone: 'error' }));
      return;
    }
    if (t.closest('[data-edit]')) { newListSheet(l, (saved) => { Object.assign(l, saved); draw(); }); return; }
    if (t.closest('[data-delete]')) {
      if (!(await confirmBox({ title: `Delete “${l.title}”?`, text: 'The list is deleted for everyone. The books stay on their pages.', confirm: 'Delete list', danger: true }))) return;
      try { await deleteList(id); toast('List deleted'); nav('me', 'lists'); } catch (x) { toast(x.message, { tone: 'error' }); }
      return;
    }
    if (t.closest('[data-report]')) { try { await report('list', id); toast('Thanks. The list has been reported.'); } catch (x) { toast(x.message, { tone: 'error' }); } return; }
    if (t.closest('[data-share]')) {
      const url = `${location.origin}${location.pathname}#list/${id}`;
      try { if (navigator.share) await navigator.share({ title: l.title, text: `${l.title}, a list on Margin`, url }); else { await navigator.clipboard.writeText(url); toast('Link copied'); } } catch { /* closed */ }
    }
  });
  draw();
}
