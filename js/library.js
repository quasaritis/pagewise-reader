// The library: continue-reading hero, shelves, search, sort, and importing books.
import { $, esc, fmtBytes, fmtDuration, fmtAgo, coverTone, debounce, h, dayKey, download } from './util.js';
import { shelfNames, shelfSheet } from './shelves.js';
import { rollPlan, planFor, planSheet } from './plan.js';
import { icon } from './icons.js';
import { toast, sheet, confirmBox, promptBox } from './ui.js';
import { state, addBook, updateBook, removeBook, restoreBook, coverURL, setCover, getFile, getCover, annotationsFor, readingLog, on } from './store.js';
import { inspectFile, packImages, ACCEPT, FORMAT_LABEL } from './formats.js';
import { ensureBookFile } from './cloud.js';
import { db } from './db.js';

const SHELVES = [
  ['all', 'All'], ['reading', 'Reading'], ['want', 'Want to read'], ['finished', 'Finished'], ['favorite', 'Favourites'],
];
const SORTS = [['recent', 'Recently read'], ['added', 'Recently added'], ['title', 'Title'], ['author', 'Author'], ['progress', 'Progress']];

const view = {
  shelf: localStorage.getItem('margin-shelf') || 'all',
  sort: localStorage.getItem('margin-sort') || 'recent',
  layout: localStorage.getItem('margin-layout') || 'grid',
  q: '',
};

export function genCover(book, small = false) {
  const [bg, fg] = coverTone(book.title + book.author);
  return `<div class="gen-cover" style="--bgc:${bg};--fg:#fff">
    <b>${esc(book.title)}</b>
    <svg viewBox="0 0 200 40" preserveAspectRatio="none" aria-hidden="true"><path d="M4 26 C 50 14, 110 30, 196 18" stroke="${fg}" stroke-width="16" stroke-linecap="round" fill="none" opacity=".9"/></svg>
    ${small ? '' : `<small>${esc(book.author || FORMAT_LABEL[book.format] || '')}</small>`}
  </div>`;
}

export async function coverHTML(book, small = false) {
  const url = book.hasCover ? await coverURL(book.id) : '';
  return `<div class="cover">${url ? `<img src="${url}" alt="" loading="lazy" decoding="async">` : genCover(book, small)}</div>`;
}

function sorted(list) {
  const by = {
    recent: (a, b) => (b.lastOpened || b.addedAt) - (a.lastOpened || a.addedAt),
    added: (a, b) => b.addedAt - a.addedAt,
    title: (a, b) => a.title.localeCompare(b.title),
    author: (a, b) => (a.author || '~').localeCompare(b.author || '~') || a.title.localeCompare(b.title),
    progress: (a, b) => (b.progress || 0) - (a.progress || 0),
  }[view.sort];
  return [...list].sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || by(a, b));
}

function filtered() {
  const q = view.q.trim().toLowerCase();
  return state.books.filter((b) => {
    if (view.shelf === 'reading' && b.status !== 'reading') return false;
    if (view.shelf === 'finished' && b.status !== 'finished') return false;
    if (view.shelf === 'want' && b.status !== 'want') return false;
    if (view.shelf === 'favorite' && !b.favorite) return false;
    if (view.shelf.startsWith('my:') && !b.shelves?.includes(view.shelf.slice(3))) return false;
    if (q && !`${b.title} ${b.author}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

async function todaySeconds() {
  const row = await db.get('log', dayKey());
  return row?.seconds || 0;
}

/* ---------- screen ---------- */
export async function renderLibrary(root, nav) {
  const books = state.books;
  root.innerHTML = `<div class="screen lib"><div class="lib-hero"></div><div class="lib-body"></div></div>`;
  const screen = root.firstElementChild;
  if (!books.length) {
    screen.innerHTML = emptyState();
    bindImports(screen);
    screen.querySelector('[data-go="discover"]')?.addEventListener('click', () => nav('discover'));
    return;
  }
  await renderHero(screen.querySelector('.lib-hero'), nav);
  await renderShelf(screen.querySelector('.lib-body'), nav);
}

function emptyState() {
  return `<section class="empty">
    <div>
      <h2>Your shelf is <span class="nw"><span class="stroke">empty</span>.</span> Let’s fill it.</h2>
      <p>Add a PDF, an EPUB, a comic or a folder of manga pages. Everything opens right here, on your phone or computer, and stays private on your device.</p>
      <div class="row">
        <button class="btn solid" data-import="file">${icon('upload')}Add books</button>
        <button class="btn ghost" data-import="folder">${icon('folder')}Add a folder of pages</button>
        <button class="btn ghost" data-go="discover">${icon('compass')}Find free books</button>
      </div>
      <div class="formats">${['PDF', 'EPUB', 'CBZ', 'CBR', 'CB7', 'CBT', 'ZIP', 'RAR', '7Z', 'TXT', 'Markdown', 'HTML', 'FB2', 'JPG', 'PNG', 'WEBP'].map((f) => `<span>${f}</span>`).join('')}</div>
    </div>
    <div class="drop-art" aria-hidden="true">${dropArt()}</div>
  </section>`;
}

function dropArt() {
  // A small stack of books being highlighted: drawn, not stock.
  return `<svg viewBox="0 0 400 320" width="100%" height="100%">
    <g transform="rotate(-6 200 160)">
      <rect x="70" y="58" width="150" height="214" rx="6" fill="#1d3a5f"/>
      <rect x="70" y="58" width="12" height="214" fill="#000" opacity=".18"/>
      <path d="M96 120 C 130 108, 170 128, 204 112" stroke="#ffd84a" stroke-width="16" stroke-linecap="round" fill="none"/>
      <rect x="96" y="150" width="96" height="8" rx="4" fill="#fff" opacity=".7"/><rect x="96" y="168" width="70" height="8" rx="4" fill="#fff" opacity=".5"/>
    </g>
    <g transform="rotate(5 250 170)">
      <rect x="190" y="70" width="150" height="214" rx="6" fill="#fbfbf9" stroke="#141519" stroke-opacity=".08"/>
      <rect x="208" y="98" width="110" height="7" rx="3.5" fill="#141519" opacity=".75"/>
      ${[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => `<rect x="208" y="${122 + i * 16}" width="${[112, 104, 114, 96, 110, 108, 88, 112, 70][i]}" height="5" rx="2.5" fill="#141519" opacity=".22"/>`).join('')}
      <rect x="204" y="165" width="92" height="12" rx="3" fill="#ffd84a" opacity=".75"/>
      <path d="M318 196c-6 0-11 5-11 11 0 8 11 21 11 21s11-13 11-21c0-6-5-11-11-11z" fill="#d6336c"/><circle cx="318" cy="207" r="4" fill="#fff"/>
    </g>
  </svg>`;
}

async function renderHero(host, nav) {
  const current = [...state.books].filter((b) => b.lastOpened && b.status !== 'finished').sort((a, b) => b.lastOpened - a.lastOpened)[0];
  if (!current) { host.innerHTML = ''; return; }
  await rollPlan(current);
  const plan = planFor(current);
  const goal = state.settings.goalMinutes * 60;
  const today = await todaySeconds();
  const pct = Math.round((current.progress || 0) * 100);
  const where = current.format === 'pdf' || current.format === 'comic'
    ? (current.pages ? `Page ${(current.location?.page ?? 0) + 1} of ${current.pages}` : '')
    : '';
  let quote = '';
  try {
    const anns = await annotationsFor(current.id);
    const last = anns.filter((a) => a.type === 'highlight' && a.text?.length > 20).sort((a, b) => b.createdAt - a.createdAt)[0];
    if (last) quote = last.text.slice(0, 180) + (last.text.length > 180 ? '…' : '');
  } catch {}
  host.innerHTML = `<section class="hero">
    <button class="hero-cover" data-open="${current.id}" aria-label="Continue ${esc(current.title)}">${await coverHTML(current)}</button>
    <div>
      <h2>${esc(current.title)}</h2>
      ${current.author ? `<p class="by">${esc(current.author)}</p>` : ''}
      <div class="hero-meta"><span>${pct}% read</span>${where ? `<span>${where}</span>` : ''}<span>Last opened ${fmtAgo(current.lastOpened).toLowerCase()}</span></div>
      <div class="bar"><i style="transform:scaleX(${current.progress || 0})"></i></div>
      <div class="hero-acts">
        <button class="btn solid" data-open="${current.id}">${icon('book')}Continue reading</button>
        <button class="btn ghost" data-import="file">${icon('upload')}Add books</button>
      </div>
      ${plan ? `<button class="hero-plan${plan.done ? ' done' : ''}" data-plan aria-label="${esc(plan.text)} Change the plan.">${icon(plan.done ? 'check' : 'calendar')}<span><strong>${esc(plan.short)}</strong>${esc(plan.until)}</span></button>` : ''}
      <p class="hero-today">${today >= goal ? `Daily goal met: ${fmtDuration(today)} read today.` : `${fmtDuration(today)} of your ${state.settings.goalMinutes} min goal today.`}</p>
    </div>
    ${quote ? `<p class="hero-quote"><span class="hlq c-yellow" style="color:#141519">${esc(quote)}</span></p>` : ''}
  </section>`;
  bindImports(host);
  host.addEventListener('click', (e) => {
    if (e.target.closest('[data-plan]')) { planSheet(current.id); return; }
    const id = e.target.closest('[data-open]')?.dataset.open;
    if (id) nav('read', id);
  });
}

async function renderShelf(host, nav) {
  const counts = {
    all: state.books.length,
    reading: state.books.filter((b) => b.status === 'reading').length,
    want: state.books.filter((b) => b.status === 'want').length,
    finished: state.books.filter((b) => b.status === 'finished').length,
    favorite: state.books.filter((b) => b.favorite).length,
  };
  const mine = shelfNames();
  if (view.shelf.startsWith('my:') && !mine.includes(view.shelf.slice(3))) view.shelf = 'all';
  const tabs = [...SHELVES, ...mine.map((n) => [`my:${n}`, n])];
  for (const n of mine) counts[`my:${n}`] = state.books.filter((b) => b.shelves?.includes(n)).length;
  host.innerHTML = `
    <div class="shelf-bar">
      <div class="shelf-tabs" role="tablist" aria-label="Shelves">${tabs.map(([k, l]) => `<button class="shelf-tab" role="tab" data-shelf="${esc(k)}" aria-selected="${view.shelf === k}"><span>${esc(l)}</span><em>${counts[k]}</em></button>`).join('')}</div>
      <label class="lib-search">${icon('search')}<input type="search" placeholder="Search your books" value="${esc(view.q)}" aria-label="Search your books"></label>
      <span class="select-wrap"><select aria-label="Sort books">${SORTS.map(([k, l]) => `<option value="${k}" ${view.sort === k ? 'selected' : ''}>${l}</option>`).join('')}</select></span>
      <button class="icon-btn" data-layout aria-label="${view.layout === 'grid' ? 'Show as list' : 'Show as grid'}">${icon(view.layout === 'grid' ? 'rows' : 'grid')}</button>
      <button class="btn solid sm" data-add>${icon('plus')}Add</button>
    </div>
    <div class="books"></div>`;
  bindImports(host);
  const drawBooks = async () => {
    const list = sorted(filtered());
    const box = host.querySelector('.books');
    if (!list.length) {
      box.className = 'books';
      box.innerHTML = `<div class="empty-mini">${icon(view.q ? 'search' : 'book')}<p>${view.q ? `No books match “${esc(view.q)}”.` : { reading: 'Books you start appear here.', want: 'Mark books as “Want to read” from their details.', finished: 'Books you finish land here.', favorite: 'Star a book to keep it here.' }[view.shelf] || 'Nothing here yet.'}</p></div>`;
      return;
    }
    box.className = `books ${view.layout}`;
    const cards = await Promise.all(list.map(async (b) => `
      <article class="book" data-id="${b.id}">
        <button class="book-open" data-open="${b.id}" aria-label="Open ${esc(b.title)}">
          ${b.pinned ? `<span class="pinmark" title="Pinned">${icon('pinTop')}</span>` : ''}
          ${b.status === 'finished' ? `<span class="badge done">${icon('check')}Done</span>` : !b.hasFile && b.remoteFile ? `<span class="badge cloud">${icon('cloud')}Cloud</span>` : ''}
          ${await coverHTML(b, view.layout === 'list')}
        </button>
        <div class="book-info">
          <span class="book-title">${esc(b.title)}</span>
          <span class="book-sub">${esc(b.author || FORMAT_LABEL[b.format] || '')}${b.progress ? ` · ${Math.round(b.progress * 100)}%` : ''}</span>
          ${b.progress && b.status !== 'finished' ? `<div class="bar"><i style="transform:scaleX(${b.progress})"></i></div>` : ''}
        </div>
        <button class="icon-btn sm book-more" data-more="${b.id}" aria-label="Details for ${esc(b.title)}">${icon('more')}</button>
      </article>`));
    box.innerHTML = cards.join('');
  };
  await drawBooks();
  host.addEventListener('click', (e) => {
    const t = e.target;
    const shelf = t.closest('[data-shelf]')?.dataset.shelf;
    if (shelf) {
      view.shelf = shelf; localStorage.setItem('margin-shelf', shelf);
      host.querySelectorAll('[data-shelf]').forEach((b) => b.setAttribute('aria-selected', b.dataset.shelf === shelf));
      drawBooks();
      return;
    }
    if (t.closest('[data-add]')) { addSheet(nav); return; }
    if (t.closest('[data-layout]')) {
      view.layout = view.layout === 'grid' ? 'list' : 'grid';
      localStorage.setItem('margin-layout', view.layout);
      const b = t.closest('[data-layout]');
      b.innerHTML = icon(view.layout === 'grid' ? 'rows' : 'grid');
      drawBooks();
      return;
    }
    const more = t.closest('[data-more]')?.dataset.more;
    if (more) { openDetails(more, nav); return; }
    const open = t.closest('[data-open]')?.dataset.open;
    if (open) nav('read', open);
  });
  host.addEventListener('contextmenu', (e) => {
    const card = e.target.closest('.book');
    if (!card) return;
    e.preventDefault();
    openDetails(card.dataset.id, nav);
  });
  // Long-press on touch opens details.
  let lp;
  host.addEventListener('pointerdown', (e) => {
    const card = e.target.closest('.book');
    if (!card || e.pointerType !== 'touch') return;
    lp = setTimeout(() => { lp = 'fired'; openDetails(card.dataset.id, nav); }, 520);
  });
  const cancel = () => { if (lp !== 'fired') clearTimeout(lp); };
  host.addEventListener('pointerup', (e) => { if (lp === 'fired') { e.preventDefault(); lp = null; host.addEventListener('click', (ev) => ev.stopPropagation(), { capture: true, once: true }); } else cancel(); });
  host.addEventListener('pointermove', cancel);
  host.querySelector('.lib-search input').addEventListener('input', debounce((e) => { view.q = e.target.value; drawBooks(); }, 120));
  host.querySelector('select').addEventListener('change', (e) => { view.sort = e.target.value; localStorage.setItem('margin-sort', view.sort); drawBooks(); });
}

/* ---------- book details ---------- */
export async function openDetails(id, nav) {
  const b = state.books.find((x) => x.id === id);
  if (!b) return;
  const anns = await annotationsFor(id);
  const hl = anns.filter((a) => a.type === 'highlight').length;
  const notes = anns.filter((a) => a.note).length;
  const statusLabel = { new: 'Not started', reading: 'Reading', finished: 'Finished', want: 'Want to read' }[b.status] || 'Not started';
  const s = sheet({ title: 'Book details', wide: false, body: `
    <div class="details">
      ${await coverHTML(b)}
      <div>
        <h3>${esc(b.title)}</h3>
        <p class="by">${esc(b.author || 'Unknown author')}</p>
        <div class="row-end" style="justify-content:flex-start;margin-top:14px">
          <button class="btn solid sm" data-d="open">${icon('book')}${b.progress ? 'Continue' : 'Start reading'}</button>
          <button class="icon-btn" data-d="fav" aria-label="${b.favorite ? 'Remove from favourites' : 'Add to favourites'}">${icon(b.favorite ? 'starFill' : 'star')}</button>
        </div>
      </div>
    </div>
    <div class="facts">
      <div><strong>${Math.round((b.progress || 0) * 100)}%</strong><span>${statusLabel}</span></div>
      <div><strong>${fmtDuration(b.readSeconds || 0)}</strong><span>Time reading</span></div>
      <div><strong>${hl}</strong><span>Highlights${notes ? `, ${notes} notes` : ''}</span></div>
      <div><strong>${FORMAT_LABEL[b.format] || b.format}${b.pages ? ` · ${b.pages} pp` : ''}</strong><span>${b.size ? fmtBytes(b.size) : 'Size unknown'}</span></div>
      <div><strong>${b.lastOpened ? fmtAgo(b.lastOpened) : 'Never'}</strong><span>Last opened</span></div>
      <div><strong>${new Date(b.addedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</strong><span>Added</span></div>
    </div>
    <div class="act-list">
      <button data-d="rate">${icon('review')}Rate and review on Margin</button>
      <button data-d="pin">${icon('pinTop')}${b.pinned ? 'Unpin from top of library' : 'Pin to top of library'}</button>
      <button data-d="shelf">${icon('library')}${b.shelves?.length ? `On ${b.shelves.map((n) => `“${esc(n)}”`).join(', ')}` : 'Put on a shelf of your own'}</button>
      ${b.status !== 'finished' ? `<button data-d="plan">${icon('calendar')}${b.plan ? 'Change the finish date' : 'Finish by a date'}</button>` : ''}
      ${b.status !== 'want' ? `<button data-d="want">${icon('bookmark')}Move to Want to read</button>` : ''}
      ${b.status !== 'finished' ? `<button data-d="finish">${icon('check')}Mark as finished</button>` : `<button data-d="reread">${icon('refresh')}Read again from the start</button>`}
      ${b.progress && b.status !== 'finished' ? `<button data-d="reset">${icon('undo')}Reset progress</button>` : ''}
      <button data-d="edit">${icon('edit')}Edit title and author</button>
      <label>${icon('upload')}Change cover picture<input type="file" accept="image/*" hidden data-cover></label>
      ${b.hasFile && b.kind === 'paged' ? `<button data-d="pdf">${icon('note')}${b.format === 'pdf' ? 'Save a PDF with my notes in it' : 'Save as a PDF'}</button>` : ''}
      ${b.hasFile ? `<button data-d="save">${icon('download')}Save a copy of the file</button>` : b.remoteFile ? `<button data-d="fetch">${icon('cloudDown')}Download to this device</button>` : ''}
      <button class="danger" data-d="delete">${icon('trash')}Remove from library</button>
    </div>` });
  s.body.addEventListener('change', async (e) => {
    if (!e.target.matches('[data-cover]')) return;
    const f = e.target.files[0];
    if (!f) return;
    const { makeThumb, loadImage } = await import('./util.js');
    const url = URL.createObjectURL(f);
    try { const blob = await makeThumb(await loadImage(url), 480); await setCover(id, blob); await updateBook(id, { coverPath: null }); toast('Cover updated'); s.close(); } catch { toast('That picture could not be used.', { tone: 'error' }); } finally { URL.revokeObjectURL(url); }
  });
  s.body.addEventListener('click', async (e) => {
    const d = e.target.closest('[data-d]')?.dataset.d;
    if (!d) return;
    if (d === 'open') { s.close(); nav('read', id); }
    if (d === 'rate') { s.close(); const { rateLibraryBook } = await import('./books.js'); rateLibraryBook(b); }
    if (d === 'fav') { await updateBook(id, { favorite: !b.favorite }); toast(b.favorite ? 'Added to favourites' : 'Removed from favourites'); s.close(); }
    if (d === 'plan') { s.close(); planSheet(id); }
    if (d === 'shelf') { s.close(); shelfSheet(id); }
    if (d === 'pin') { await updateBook(id, { pinned: !b.pinned }); toast(b.pinned ? 'Pinned to the top' : 'Unpinned'); s.close(); }
    if (d === 'want') { await updateBook(id, { status: 'want' }); toast('Moved to Want to read'); s.close(); }
    if (d === 'finish') { await updateBook(id, { status: 'finished', finishedAt: Date.now(), progress: 1 }); s.close(); toast('Marked as finished', { action: 'Rate it', duration: 6000, onAction: async () => { const { rateLibraryBook } = await import('./books.js'); rateLibraryBook(b); } }); }
    if (d === 'reread' || d === 'reset') { await updateBook(id, { status: d === 'reread' ? 'reading' : 'new', progress: 0, location: null, finishedAt: 0 }); toast('Progress reset'); s.close(); }
    if (d === 'edit') {
      s.close();
      const title = await promptBox({ title: 'Edit title', label: 'Title', value: b.title });
      if (title == null) return;
      const author = await promptBox({ title: 'Edit author', label: 'Author', value: b.author || '', placeholder: 'Leave blank if unknown' });
      await updateBook(id, { title: title.trim() || b.title, author: (author ?? b.author).trim() });
      toast('Details saved');
    }
    if (d === 'save') {
      const f = await getFile(id);
      if (f) download(f, `${b.title.replace(/[\\/:*?"<>|]+/g, '').trim() || 'book'}.${b.ext && b.ext !== 'images' ? b.ext : 'cbz'}`);
    }
    if (d === 'pdf') { s.close(); import('./pdfout.js').then((m) => m.savePdf(b)); }
    if (d === 'fetch') {
      s.close();
      try { await ensureBookFile(b); toast('Downloaded to this device'); } catch (err) { toast(err.message, { tone: 'error' }); }
    }
    if (d === 'delete') {
      s.close();
      const ok = await confirmBox({ title: `Remove “${b.title}”?`, text: 'The book, its highlights, notes and pins are removed from this device and from your cloud library.', confirm: 'Remove book', danger: true });
      if (!ok) return;
      const [file, cover, anns] = await Promise.all([getFile(id), getCover(id), annotationsFor(id)]);
      const copy = { ...b, remoteFile: null, coverPath: null, updatedAt: Date.now() };
      await removeBook(id);
      toast('Book removed', { action: 'Undo', duration: 6000, onAction: () => restoreBook(copy, file, cover, anns) });
    }
  });
}

/* ---------- importing ---------- */
let fileInput, folderInput, importHost;
function inputs() {
  if (!fileInput) {
    fileInput = h(`<input type="file" multiple accept="${ACCEPT}" hidden>`);
    folderInput = h('<input type="file" webkitdirectory directory multiple hidden>');
    document.body.append(fileInput, folderInput);
    fileInput.addEventListener('change', () => { importFiles([...fileInput.files]); fileInput.value = ''; });
    folderInput.addEventListener('change', () => { importFolder([...folderInput.files]); folderInput.value = ''; });
  }
}
function bindImports(root) {
  root.addEventListener('click', (e) => {
    const k = e.target.closest('[data-import]')?.dataset.import;
    if (!k) return;
    inputs();
    (k === 'folder' ? folderInput : fileInput).click();
  });
}
// Everything that can become a book, from one button.
function addSheet(nav) {
  const s = sheet({ title: 'Add to your library', body: `<div class="act-list add-list">
    <button data-import="file">${icon('upload')}<span>Books, comics or pictures<small>PDF, EPUB, CBZ, CBR, ZIP, TXT and more</small></span></button>
    <button data-import="folder">${icon('folder')}<span>A folder of pages<small>Its pictures become one book</small></span></button>
    <button data-a="scan">${icon('camera')}<span>Scan paper pages<small>Take pictures of a book or notes; they come out flat and clean</small></span></button>
    <button data-a="paste">${icon('edit')}<span>Paste text<small>An article, notes or a story, read like a book</small></span></button>
    <button data-a="free">${icon('compass')}<span>Find free books<small>Classics you can keep</small></span></button>
  </div>` });
  bindImports(s.body);
  s.body.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    s.close();
    if (b.dataset.a === 'free') nav('discover');
    if (b.dataset.a === 'scan') setTimeout(() => import('./scan.js').then((m) => m.scanPages(importFolder)), 240);
    if (b.dataset.a === 'paste') setTimeout(pasteSheet, 240);
  });
}
function pasteSheet() {
  const s = sheet({ title: 'Paste text', body: `<form class="paste">
    <label class="field"><span>Title</span><input name="title" maxlength="120" placeholder="Taken from the first line if left empty"></label>
    <label class="field"><span>Text</span><textarea name="text" rows="9" required placeholder="Paste or write here"></textarea></label>
    <div class="row-end"><button class="btn solid">${icon('check')}Add to library</button></div></form>` });
  s.body.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = e.target.text.value.trim();
    if (!text) return;
    const first = text.split('\n')[0].trim();
    const title = e.target.title.value.trim() || (first.length > 60 ? `${first.slice(0, 58).replace(/\s+\S*$/, '')}…` : first);
    s.close();
    // One line break in pasted text nearly always means a new paragraph.
    const body = /\n\s*\n/.test(text) ? text : text.replace(/\n+/g, '\n\n');
    await importFiles([new File([body], `${title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Pasted text'}.txt`, { type: 'text/plain' })], { title, source: 'paste' });
  });
}
export function pickFiles() { inputs(); fileInput.click(); }

function progressRow(name) {
  importHost ||= document.body.appendChild(h('<div class="imports" aria-live="polite"></div>'));
  const row = h(`<div class="import-row"><strong>${esc(name)}</strong><span>Reading file…</span><div class="bar"><i></i></div></div>`);
  importHost.appendChild(row);
  return {
    set: (t) => { row.querySelector('span').textContent = t; },
    done: () => row.remove(),
  };
}

const IMG = /\.(jpe?g|png|webp|gif|avif|bmp)$/i;
export async function importFiles(files, opts = {}) {
  if (!files.length) return [];
  const images = files.filter((f) => IMG.test(f.name));
  const others = files.filter((f) => !IMG.test(f.name));
  const added = [];
  // Several loose pictures picked together read as one comic.
  if (images.length > 1) {
    const b = await importFolder(images, 'Pictures ' + new Date().toLocaleDateString());
    if (b) added.push(b);
  } else if (images.length === 1) others.push(images[0]);
  for (const f of others) {
    const row = progressRow(f.name);
    try {
      const dupe = state.books.find((b) => b.size === f.size && b.title && f.name.toLowerCase().includes(b.title.toLowerCase().slice(0, 12)) && b.hasFile);
      const info = await inspectFile(f, (t) => row.set(t));
      if (dupe && dupe.title === info.title) { toast(`“${info.title}” is already in your library.`); row.done(); continue; }
      const file = info.unwrapped || f;
      row.set('Adding to your library');
      const book = await addBook({ ...info, fileName: f.name, source: opts.source || 'upload', sourceUrl: opts.sourceUrl || '', author: opts.author || info.author, title: opts.title || info.title }, file, info.cover);
      added.push(book);
    } catch (err) {
      console.error(err);
      toast(`${f.name}: ${err.message || 'could not be added.'}`, { tone: 'error', duration: 6000 });
    } finally { row.done(); }
  }
  if (added.length && !opts.quiet) toast(added.length === 1 ? `Added “${added[0].title}”` : `Added ${added.length} books`);
  return added;
}

async function importFolder(files, title) {
  const imgs = files.filter((f) => IMG.test(f.name));
  const nonImg = files.filter((f) => !IMG.test(f.name) && /\.(pdf|epub|cbz|cbr|cb7|cbt|zip|rar|7z|txt|md)$/i.test(f.name));
  if (nonImg.length) await importFiles(nonImg);
  if (!imgs.length) return null;
  const folder = title || (imgs[0].webkitRelativePath || '').split('/')[0] || 'Pictures';
  const row = progressRow(folder);
  try {
    row.set(`Packing ${imgs.length} pages`);
    const { file, info } = await packImages(imgs, folder);
    const book = await addBook({ ...info, title: folder, fileName: file.name }, file, info.cover);
    toast(`Added “${folder}” (${imgs.length} pages)`);
    return book;
  } catch (err) {
    toast(err.message || 'Those pictures could not be added.', { tone: 'error' });
    return null;
  } finally { row.done(); }
}

/* ---------- drag and drop anywhere ---------- */
export function enableDrop() {
  const zone = document.body.appendChild(h('<div class="dropzone" aria-hidden="true"><div>Drop to add to your library<small>PDF, EPUB, comics, text or pictures</small></div></div>'));
  let depth = 0;
  addEventListener('dragenter', (e) => { if (!e.dataTransfer?.types?.includes('Files')) return; depth++; zone.classList.add('on'); });
  addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) zone.classList.remove('on'); });
  addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
  addEventListener('drop', async (e) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    depth = 0;
    zone.classList.remove('on');
    const items = [...(e.dataTransfer.items || [])];
    const entries = items.map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
    if (entries.some((en) => en.isDirectory)) {
      for (const en of entries) {
        if (en.isDirectory) await importFolder(await readDir(en), en.name);
        else await importFiles([await new Promise((r) => en.file(r))]);
      }
    } else importFiles([...e.dataTransfer.files]);
  });
}

async function readDir(dir) {
  const out = [];
  const walk = async (d) => {
    const reader = d.createReader();
    for (;;) {
      const batch = await new Promise((r, j) => reader.readEntries(r, j));
      if (!batch.length) break;
      for (const en of batch) {
        if (en.isDirectory) await walk(en);
        else out.push(await new Promise((r) => en.file(r)));
      }
    }
  };
  await walk(dir);
  return out;
}

export function libraryListeners(rerender) {
  on('books', debounce(rerender, 60));
}

// Files shared to Margin from another app: the service worker parks them in a cache (see sw.js).
export async function consumeSharedFiles() {
  const url = new URL(location.href);
  if (!url.searchParams.has('shared')) return [];
  url.searchParams.delete('shared');
  history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  if (!('caches' in window)) return [];
  const cache = await caches.open('margin-share');
  const files = [];
  for (const req of await cache.keys()) {
    const res = await cache.match(req);
    if (res) {
      const blob = await res.blob();
      files.push(new File([blob], decodeURIComponent(res.headers.get('x-name') || 'Shared book'), { type: blob.type }));
    }
    await cache.delete(req);
  }
  if (!files.length) { toast('Nothing to open in what was shared.'); return []; }
  return importFiles(files);
}

// Share target and "open with": files handed to the installed app.
export async function consumeLaunchFiles() {
  if ('launchQueue' in window) {
    window.launchQueue.setConsumer(async (params) => {
      if (!params.files?.length) return;
      const files = await Promise.all(params.files.map((h) => h.getFile()));
      importFiles(files);
    });
  }
}

export { readingLog };
