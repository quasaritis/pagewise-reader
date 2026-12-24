// Every highlight from every book in one place: search it, filter by colour or book, open it or share it.
import { esc, fmtAgo, debounce, copyText } from './util.js';
import { icon } from './icons.js';
import { toast } from './ui.js';
import { state, allAnnotations } from './store.js';
import { quoteSheet } from './share.js';

const COLORS = ['yellow', 'green', 'blue', 'pink', 'orange'];
const STEP = 60;

export async function renderHighlights(root, nav) {
  const all = (await allAnnotations()).filter((a) => a.type === 'highlight' && a.text).sort((a, b) => b.createdAt - a.createdAt);
  const books = new Map(state.books.map((b) => [b.id, b]));
  const inBooks = [...new Set(all.map((a) => a.bookId))].map((id) => books.get(id)).filter(Boolean).sort((a, b) => a.title.localeCompare(b.title));
  const v = { q: '', color: '', book: '', n: STEP };
  root.innerHTML = `<div class="screen">
    <div class="screen-head"><div><h1>Highlights</h1><p>${all.length ? `${all.length} ${all.length === 1 ? 'passage' : 'passages'} you marked, from ${inBooks.length} ${inBooks.length === 1 ? 'book' : 'books'}.` : 'Passages you mark in any book collect here.'}</p></div></div>
    ${all.length ? `<div class="hl-bar">
      <label class="lib-search">${icon('search')}<input type="search" placeholder="Search highlights and notes" aria-label="Search highlights and notes"></label>
      ${inBooks.length > 1 ? `<span class="select-wrap"><select aria-label="Book"><option value="">All books</option>${inBooks.map((b) => `<option value="${b.id}">${esc(b.title)}</option>`).join('')}</select></span>` : ''}
      <span class="hl-dots" role="group" aria-label="Colour">${COLORS.filter((c) => all.some((a) => (a.color || 'yellow') === c)).map((c) => `<button class="dot c-${c}" data-c="${c}" aria-pressed="false" aria-label="Only ${c}"></button>`).join('')}</span>
    </div>
    <div class="hl-out"></div>` : `<div class="empty-mini">${icon('marker')}<p>Open a book, select a line and pick a colour.</p></div>`}
  </div>`;
  if (!all.length) return;
  const out = root.querySelector('.hl-out');
  const draw = () => {
    const q = v.q.trim().toLowerCase();
    const list = all.filter((a) => (!v.color || (a.color || 'yellow') === v.color) && (!v.book || a.bookId === v.book) && (!q || `${a.text} ${a.note || ''} ${books.get(a.bookId)?.title || ''}`.toLowerCase().includes(q)));
    out.innerHTML = list.length ? `<div class="quotes hl-list">${list.slice(0, v.n).map((a) => {
      const b = books.get(a.bookId);
      return `<article class="quote" data-id="${a.id}"><p><span class="hlq c-${a.color || 'yellow'}">${esc(a.text.length > 480 ? a.text.slice(0, 480) + '…' : a.text)}</span></p>${a.note ? `<p class="hl-note">${esc(a.note)}</p>` : ''}
        <footer><small>${esc(b?.title || 'A removed book')}, ${fmtAgo(a.createdAt).toLowerCase()}</small><span>${b ? `<button class="icon-btn sm" data-h="open" aria-label="Open in the book">${icon('book')}</button>` : ''}<button class="icon-btn sm" data-h="copy" aria-label="Copy">${icon('copy')}</button><button class="icon-btn sm" data-h="share" aria-label="Share as a picture">${icon('share')}</button></span></footer></article>`;
    }).join('')}</div>${list.length > v.n ? '<button class="btn ghost block" data-h="more">Show more</button>' : ''}` : `<div class="empty-mini">${icon('search')}<p>No highlights match.</p></div>`;
  };
  draw();
  root.querySelector('input').addEventListener('input', debounce((e) => { v.q = e.target.value; v.n = STEP; draw(); }, 120));
  root.querySelector('select')?.addEventListener('change', (e) => { v.book = e.target.value; v.n = STEP; draw(); });
  root.firstElementChild.addEventListener('click', async (e) => {
    const c = e.target.closest('[data-c]');
    if (c) { v.color = v.color === c.dataset.c ? '' : c.dataset.c; v.n = STEP; root.querySelectorAll('[data-c]').forEach((d) => { d.classList.toggle('on', d.dataset.c === v.color); d.setAttribute('aria-pressed', d.dataset.c === v.color); }); draw(); return; }
    const act = e.target.closest('[data-h]')?.dataset.h;
    if (!act) return;
    if (act === 'more') { v.n += STEP; draw(); return; }
    const a = all.find((x) => x.id === e.target.closest('[data-id]').dataset.id);
    if (act === 'open') nav('read', a.bookId, a.id);
    if (act === 'copy') { await copyText(a.text); toast('Copied'); }
    if (act === 'share') quoteSheet({ text: a.text, color: a.color, book: books.get(a.bookId) });
  });
}
