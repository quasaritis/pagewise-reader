// Discover: free, legal books from Project Gutenberg, Open Library and the Internet Archive.
import { esc, debounce } from './util.js';
import { icon } from './icons.js';
import { toast } from './ui.js';
import { state } from './store.js';
import { fetchBook, FUNCTIONS_URL, SUPABASE_KEY } from './cloud.js';
import { importFiles, genCover } from './library.js';

const SOURCES = [
  ['gutenberg', 'Project Gutenberg'],
  ['openlibrary', 'Open Library'],
  ['archive', 'Internet Archive'],
];
const TOPICS = ['Adventure', 'Mystery', 'Science fiction', 'Romance', 'Philosophy', 'Poetry', 'History', 'Horror', 'Fairy tales', 'Children', 'Science', 'Humor'];

const ui = {
  source: localStorage.getItem('margin-src') || 'gutenberg',
  q: '',
  topic: '',
};
const cache = new Map();

// A book page sends people here to read a free copy: open Discover already searching for it.
export function searchDiscover(q, source) {
  ui.q = q; ui.topic = '';
  if (source && SOURCES.some(([k]) => k === source)) ui.source = source;
}

async function getJSON(url, signal) {
  if (cache.has(url)) return cache.get(url);
  let data;
  try {
    const r = await fetch(url, { signal });
    if (!r.ok) throw new Error(r.status);
    data = await r.json();
  } catch (e) {
    if (signal?.aborted) throw e;
    const r = await fetch(`${FUNCTIONS_URL}/book-proxy?url=${encodeURIComponent(url)}`, { signal, headers: { apikey: SUPABASE_KEY } });
    if (!r.ok) throw new Error('The library did not answer.');
    data = await r.json();
  }
  cache.set(url, data);
  return data;
}

/* ---------- each catalogue, normalised to one shape ---------- */
// { key, title, author, cover, year, source, sourceLabel, info, get: async () => ({ url, name }) }

// Project Gutenberg's own catalogue feed (OPDS): fast, and readable straight from the browser.
async function searchGutenbergFeed(q, topic, signal) {
  const params = new URLSearchParams({ sort_order: 'downloads' });
  if (q || topic) params.set('query', q || topic);
  const url = `https://www.gutenberg.org/ebooks/search.opds/?${params}`;
  let xml = cache.get(url);
  if (!xml) {
    const timer = new AbortController();
    const stop = () => timer.abort();
    signal?.addEventListener('abort', stop);
    const t = setTimeout(stop, 9000);
    try {
      const r = await fetch(url, { signal: timer.signal });
      if (!r.ok) throw new Error(r.status);
      xml = await r.text();
    } finally { clearTimeout(t); signal?.removeEventListener('abort', stop); }
    cache.set(url, xml);
  }
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('Unreadable catalogue');
  return [...doc.getElementsByTagName('entry')].map((e) => {
    const id = (e.getElementsByTagName('id')[0]?.textContent || '').match(/\/ebooks\/(\d+)\.opds$/)?.[1];
    if (!id) return null; // subject and shelf headings, not books
    return {
      key: `pg-${id}`,
      title: e.getElementsByTagName('title')[0]?.textContent?.trim() || 'Untitled',
      author: e.getElementsByTagName('content')[0]?.textContent?.trim() || '',
      cover: `https://www.gutenberg.org/cache/epub/${id}/pg${id}.cover.medium.jpg`,
      info: '',
      source: 'gutenberg',
      sourceLabel: 'Project Gutenberg',
      page: `https://www.gutenberg.org/ebooks/${id}`,
      get: async () => ({ url: `https://www.gutenberg.org/ebooks/${id}.epub3.images`, name: `${id}.epub` }),
    };
  }).filter(Boolean);
}

async function searchGutenberg(q, topic, signal) {
  try {
    return await searchGutenbergFeed(q, topic, signal);
  } catch (e) {
    if (signal?.aborted) throw e;
  }
  // Fallback: Gutendex, a slower third-party index of the same catalogue.
  const params = new URLSearchParams();
  if (q) params.set('search', q);
  if (topic) params.set('topic', topic);
  const data = await getJSON(`https://gutendex.com/books/?${params}`, signal);
  return (data.results || []).map((b) => {
    const f = b.formats || {};
    const epub = Object.keys(f).find((k) => k.startsWith('application/epub'));
    return {
      key: `pg-${b.id}`,
      title: b.title,
      author: (b.authors || []).map((a) => a.name.split(', ').reverse().join(' ')).join(', '),
      cover: f['image/jpeg'] || '',
      info: b.download_count ? `${b.download_count.toLocaleString()} downloads` : '',
      source: 'gutenberg',
      sourceLabel: 'Project Gutenberg',
      page: `https://www.gutenberg.org/ebooks/${b.id}`,
      get: async () => ({ url: (f[epub] || `https://www.gutenberg.org/ebooks/${b.id}.epub3.images`).replace(/^http:/, 'https:'), name: `${b.id}.epub` }),
    };
  });
}

async function iaFile(id) {
  const meta = await getJSON(`https://archive.org/metadata/${encodeURIComponent(id)}`);
  const files = (meta.files || []).filter((f) => !/_encrypted|_lcp/i.test(f.name));
  const smallest = (list) => list.sort((a, b) => (+a.size || Infinity) - (+b.size || Infinity))[0];
  const pick = smallest(files.filter((f) => /\.epub$/i.test(f.name)))
    || smallest(files.filter((f) => f.format === 'Text PDF'))
    || smallest(files.filter((f) => /\.pdf$/i.test(f.name)))
    || smallest(files.filter((f) => /\.(cbz|cbr)$/i.test(f.name)));
  if (!pick) throw new Error('This item has no free download.');
  const mb = Math.round((+pick.size || 0) / 1048576);
  if (mb > 115) throw new Error(`This scan is ${mb} MB, too big to add here. Open it on archive.org instead.`);
  if (meta.metadata?.['access-restricted-item'] === 'true' || /lending/i.test(meta.metadata?.collection || '')) throw new Error('This book can only be borrowed, not downloaded.');
  return { url: `https://archive.org/download/${encodeURIComponent(id)}/${pick.name.split('/').map(encodeURIComponent).join('/')}`, name: pick.name.split('/').pop() };
}

async function searchOpenLibrary(q, topic, signal) {
  const params = new URLSearchParams({
    q: q || `subject:"${(topic || 'classics').toLowerCase()}"`,
    has_fulltext: 'true',
    ebook_access: 'public',
    limit: '30',
    fields: 'key,title,author_name,cover_i,ia,first_publish_year,ebook_access,public_scan_b',
  });
  const data = await getJSON(`https://openlibrary.org/search.json?${params}`, signal);
  return (data.docs || [])
    .filter((d) => (d.ebook_access === 'public' || d.public_scan_b) && d.ia?.length)
    .map((d) => ({
      key: `ol-${d.key}`,
      title: d.title,
      author: (d.author_name || []).slice(0, 2).join(', '),
      cover: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : '',
      info: d.first_publish_year ? `First published ${d.first_publish_year}` : '',
      source: 'openlibrary',
      sourceLabel: 'Open Library',
      page: `https://openlibrary.org${d.key}`,
      get: () => iaFile(d.ia[0]),
    }));
}

async function searchArchive(q, topic, signal) {
  const term = q ? `(${q.replace(/[()":]/g, ' ')})` : `subject:(${topic || 'fiction'})`;
  const query = `${term} AND mediatype:texts AND format:(EPUB OR "Text PDF") AND NOT collection:(inlibrary OR printdisabled OR lendinglibrary) AND NOT access-restricted-item:true`;
  const params = new URLSearchParams({ q: query, rows: '30', page: '1', output: 'json' });
  ['identifier', 'title', 'creator', 'year', 'downloads'].forEach((f) => params.append('fl[]', f));
  params.append('sort[]', 'downloads desc');
  const data = await getJSON(`https://archive.org/advancedsearch.php?${params}`, signal);
  return (data.response?.docs || []).map((d) => ({
    key: `ia-${d.identifier}`,
    title: Array.isArray(d.title) ? d.title[0] : d.title || d.identifier,
    author: Array.isArray(d.creator) ? d.creator.slice(0, 2).join(', ') : d.creator || '',
    cover: `https://archive.org/services/img/${encodeURIComponent(d.identifier)}`,
    info: [d.year, d.downloads ? `${Number(d.downloads).toLocaleString()} downloads` : ''].filter(Boolean).join(' · '),
    source: 'archive',
    sourceLabel: 'Internet Archive',
    page: `https://archive.org/details/${d.identifier}`,
    get: () => iaFile(d.identifier),
  }));
}

const SEARCH = { gutenberg: searchGutenberg, openlibrary: searchOpenLibrary, archive: searchArchive };

/* ---------- screen ---------- */
export function renderDiscover(root, nav) {
  root.innerHTML = `<div class="screen">
    <div class="screen-head"><div><h1>Find a <span class="stroke green">free</span> book</h1><p>Classics and public-domain books from open libraries. Add one and it opens like any other book on your shelf.</p></div></div>
    <form class="disc-top" role="search">
      <label class="disc-search">${icon('search')}<input type="search" name="q" placeholder="Title, author, subject" aria-label="Search free books" autocomplete="off" enterkeyhint="search"></label>
      <button class="btn solid" type="submit">Search</button>
    </form>
    <div class="seg" role="tablist" aria-label="Library">${SOURCES.map(([k, l]) => `<button type="button" role="tab" data-src="${k}" aria-selected="${ui.source === k}">${l.replace(/^(Project|Internet) /, '<span class="wide-only">$1 </span>')}</button>`).join('')}</div>
    <div class="topic-row">${TOPICS.map((t) => `<button type="button" class="chip" data-topic="${esc(t)}">${t}</button>`).join('')}</div>
    <div class="disc-shelves"><h2 class="disc-heading"></h2><div class="disc-grid" aria-live="polite"></div></div>
    <p class="disc-note">Books here come from Project Gutenberg, Open Library and the Internet Archive, and are free to read where they are public domain. Borrow-only books are left out. Downloads go straight to your device.</p>
  </div>`;
  const s = root.firstElementChild;
  const grid = s.querySelector('.disc-grid');
  const heading = s.querySelector('.disc-heading');
  const input = s.querySelector('input');
  input.value = ui.q;
  let ctrl;
  let results = [];

  const draw = () => {
    s.querySelectorAll('[data-src]').forEach((b) => b.setAttribute('aria-selected', b.dataset.src === ui.source));
    s.querySelectorAll('[data-topic]').forEach((b) => b.classList.toggle('on', b.dataset.topic === ui.topic));
  };

  const load = async () => {
    draw();
    ctrl?.abort();
    ctrl = new AbortController();
    const label = SOURCES.find(([k]) => k === ui.source)[1];
    heading.textContent = ui.q ? `Results for “${ui.q}” in ${label}` : ui.topic ? `${ui.topic} from ${label}` : `Most read on ${label}`;
    grid.innerHTML = Array.from({ length: 8 }, () => '<div class="disc-card skeleton" aria-hidden="true"><div class="cover"></div><div><h3>Loading a title here</h3><p>An author name</p></div></div>').join('');
    try {
      results = await SEARCH[ui.source](ui.q, ui.topic, ctrl.signal);
      if (!results.length) {
        grid.innerHTML = `<div class="empty-mini">${icon('search')}<p>Nothing free to download for that here. Try another library above, or a shorter search.</p></div>`;
        return;
      }
      grid.innerHTML = results.map(card).join('');
    } catch (e) {
      if (ctrl.signal.aborted) return;
      grid.innerHTML = `<div class="empty-mini">${icon('wifiOff')}<p>${navigator.onLine ? `${label} did not answer. Try again in a moment, or switch library.` : 'You are offline. Discover needs a connection; your own books still open.'}</p><button class="btn ghost sm" data-retry>${icon('refresh')}Try again</button></div>`;
    }
  };

  s.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault();
    ui.q = input.value.trim();
    ui.topic = '';
    input.blur();
    load();
  });
  input.addEventListener('input', debounce(() => {
    const v = input.value.trim();
    if (v.length > 2 && v !== ui.q) { ui.q = v; ui.topic = ''; load(); }
    if (!v && ui.q) { ui.q = ''; load(); }
  }, 650));
  s.addEventListener('click', async (e) => {
    const src = e.target.closest('[data-src]')?.dataset.src;
    if (src) { ui.source = src; localStorage.setItem('margin-src', src); load(); return; }
    const topic = e.target.closest('[data-topic]')?.dataset.topic;
    if (topic) { ui.topic = ui.topic === topic ? '' : topic; ui.q = ''; input.value = ''; load(); return; }
    if (e.target.closest('[data-retry]')) { cache.clear(); load(); return; }
    const openId = e.target.closest('[data-open]')?.dataset.open;
    if (openId) { nav('read', openId); return; }
    const revKey = e.target.closest('[data-reviews]')?.dataset.reviews;
    if (revKey) {
      const item = results.find((r) => r.key === revKey);
      if (!item) return;
      const btn = e.target.closest('[data-reviews]');
      btn.disabled = true;
      const { resolveWork } = await import('./social.js');
      const id = await resolveWork({ sourceUrl: item.page, title: item.title, author: item.author }).catch(() => '');
      btn.disabled = false;
      if (id) nav('book', id); else toast('This book has no page in the catalogue yet.');
      return;
    }
    const addKey = e.target.closest('[data-add]')?.dataset.add;
    if (addKey) {
      const item = results.find((r) => r.key === addKey);
      if (item) addFromCatalogue(item, e.target.closest('[data-add]'), nav);
    }
  });
  load();
}

function owned(item) {
  return state.books.find((b) => b.sourceUrl === item.page);
}

function card(item) {
  const have = owned(item);
  const fake = { title: item.title, author: item.author };
  return `<article class="disc-card">
    <div class="cover">${genCover(fake, true)}${item.cover ? `<img src="${esc(item.cover)}" alt="" loading="lazy" decoding="async" onerror="this.remove()">` : ''}</div>
    <div>
      <h3>${esc(item.title)}</h3>
      ${item.author ? `<p>${esc(item.author)}</p>` : ''}
      <div class="src">${esc(item.info || item.sourceLabel)}</div>
      ${have
        ? `<button class="btn ghost sm" data-open="${have.id}">${icon('book')}Open</button>`
        : `<button class="btn solid sm" data-add="${esc(item.key)}">${icon('plus')}Add to library</button>`}
      <button class="link-btn" data-reviews="${esc(item.key)}">${icon('star')}Ratings and reviews</button>
    </div>
  </article>`;
}

async function addFromCatalogue(item, btn, nav) {
  btn.disabled = true;
  const label = btn.innerHTML;
  const set = (t) => { btn.innerHTML = `${icon('cloudDown')}${esc(t)}`; };
  set('Finding file');
  try {
    const { url, name } = await item.get();
    const blob = await fetchBook(url, set);
    if (blob.size < 1024) throw new Error('The download was empty.');
    set('Preparing');
    const file = new File([blob], name, { type: blob.type });
    const [book] = await importFiles([file], { source: item.source, sourceUrl: item.page, title: item.title, author: item.author, quiet: true });
    if (!book) throw new Error('That file could not be opened.');
    btn.outerHTML = `<button class="btn ghost sm" data-open="${book.id}">${icon('book')}Open</button>`;
    toast(`Added “${book.title}”`, { action: 'Read now', onAction: () => nav('read', book.id) });
  } catch (e) {
    btn.disabled = false;
    btn.innerHTML = label;
    toast(e.message || 'Could not download that book.', { tone: 'error', duration: 6000 });
  }
}

// The same free copy someone else has, from its catalogue page (used by Read together).
export async function addFreeCopy(sourceUrl, title, author, onStatus) {
  let m;
  let get;
  if ((m = sourceUrl.match(/gutenberg\.org\/ebooks\/(\d+)/))) get = { url: `https://www.gutenberg.org/ebooks/${m[1]}.epub3.images`, name: `${m[1]}.epub`, source: 'gutenberg' };
  else if ((m = sourceUrl.match(/archive\.org\/details\/([A-Za-z0-9._-]+)/))) get = { ...(await iaFile(m[1])), source: 'archive' };
  else throw new Error('This book has no free copy to download.');
  const blob = await fetchBook(get.url, onStatus);
  if (blob.size < 1024) throw new Error('The download was empty.');
  const [book] = await importFiles([new File([blob], get.name, { type: blob.type })], { source: get.source, sourceUrl, title, author, quiet: true });
  if (!book) throw new Error('That file could not be opened.');
  return book;
}
