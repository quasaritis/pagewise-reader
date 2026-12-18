// The shell: theme, navigation, routing between library, discover, reading stats, settings and the reader.
import { $, debounce, fmtDuration, dayKey } from './util.js';
import { icon } from './icons.js';
import { toast, closeTopSheet, dropOverlays, forgetOverlays } from './ui.js';
import { state, loadState, on, setGuest } from './store.js';
import { db } from './db.js';
import { initAuth } from './cloud.js';
import { renderLibrary, enableDrop, consumeLaunchFiles, consumeSharedFiles, pickFiles } from './library.js';
import { renderDiscover } from './discover.js';
import { renderStats } from './stats.js';
import { renderWelcome, renderSettings, wordmark, avatar } from './account.js';
import { openReader, closeReader, readerOpen } from './reader.js';
import { renderBooksHome, renderBook } from './books.js';
import { renderProfile } from './profile.js';
import { forgetSocial } from './social.js';

const appEl = $('#app');
const readerRoot = $('#reader');
const TABS = [
  ['library', 'Library', 'library'],
  ['books', 'Books', 'star'],
  ['discover', 'Free books', 'compass'],
  ['stats', 'Reading', 'chart'],
  ['me', 'Profile', 'user'],
];
// Screens that are not tabs, and the tab that stays lit while they are open.
const PAGES = { book: 'books', u: 'me', settings: 'me' };

/* ---------- theme ---------- */
const dark = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const t = state.settings.theme;
  const mode = t === 'system' ? (dark.matches ? 'dark' : 'light') : t;
  document.documentElement.dataset.mode = mode;
  try { localStorage.setItem('margin-theme', JSON.stringify(t)); } catch {}
  $('meta[name=theme-color]')?.setAttribute('content', mode === 'dark' ? '#121316' : '#ffffff');
}
dark.addEventListener('change', applyTheme);

/* ---------- routing ---------- */
const route = () => {
  const [name = 'library', id = '', extra = ''] = location.hash.replace(/^#\/?/, '').split('/');
  return { name: name || 'library', id: decodeURIComponent(id), extra: decodeURIComponent(extra) };
};
export async function nav(name, id, extra) {
  await dropOverlays();
  const hash = `#${name}${id ? `/${encodeURIComponent(id)}` : ''}${extra ? `/${encodeURIComponent(extra)}` : ''}`;
  if (location.hash === hash) render();
  else location.hash = hash;
}

let shellBuilt = false;
let current = '';
function buildShell() {
  appEl.innerHTML = `<div class="app">
    <nav class="nav" aria-label="Main">
      <a class="wordmark" href="#library">${wordmark()}</a>
      ${TABS.map(([k, l, ic]) => `<a class="nav-link" href="#${k}" data-tab="${k}">${icon(ic)}<span>${l}</span></a>`).join('')}
      <div class="nav-spacer"></div>
      <a class="nav-goal" href="#stats" style="text-decoration:none"><span class="small muted">Today</span><strong data-today>0 min</strong><div class="bar"><i data-today-bar style="transform:scaleX(0)"></i></div></a>
      <a class="nav-user" href="#me" data-user></a>
    </nav>
    <main class="main" id="main" tabindex="-1"></main>
    <nav class="tabbar" aria-label="Main">${TABS.map(([k, l, ic]) => `<a href="#${k}" data-tab="${k}">${icon(ic)}<span>${l}</span></a>`).join('')}</nav>
  </div>`;
  shellBuilt = true;
  updateChrome();
}

async function updateChrome() {
  if (!shellBuilt) return;
  const u = state.user;
  const userEl = $('[data-user]', appEl);
  if (userEl) userEl.innerHTML = u ? `${avatar(u, 32)}<span>${u.name}</span>` : `${avatar({ name: 'G' }, 32)}<span>Guest · Sign in to sync</span>`;
  const row = await db.get('log', dayKey());
  const sec = row?.seconds || 0;
  const t = $('[data-today]', appEl);
  if (t) t.textContent = `${Math.floor(sec / 60)} of ${state.settings.goalMinutes} min`;
  const bar = $('[data-today-bar]', appEl);
  if (bar) bar.style.transform = `scaleX(${Math.min(1, sec / (state.settings.goalMinutes * 60))})`;
}

function needsWelcome() { return !state.user && !state.guest; }
let ownUsername = '';

async function render() {
  const r = route();
  forgetOverlays();
  if (r.name !== 'read' && readerOpen()) await closeReader();

  // Shared links to a book or a profile open for anyone; everything else asks first-time visitors to choose.
  const open = ['book', 'u', 'books'].includes(r.name);
  if (r.name === 'welcome' || (needsWelcome() && !open)) {
    if (r.name !== 'welcome' && needsWelcome()) { history.replaceState(null, '', '#welcome'); }
    shellBuilt = false;
    current = 'welcome';
    document.title = 'Margin';
    renderWelcome(appEl, { onGuest: () => { history.replaceState(null, '', '#library'); render(); } });
    return;
  }
  if (!shellBuilt) buildShell();

  if (r.name === 'read') {
    if (!state.books.some((b) => b.id === r.id)) { toast('That book is not in your library.'); nav('library'); return; }
    document.body.classList.add('reading');
    const back = current && !['read', 'welcome'].includes(current.split('/')[0]) ? current : null;
    current = 'read';
    await openReader(r.id, readerRoot, {
      annId: r.extra,
      onExit: async () => {
        await dropOverlays();
        if (route().name !== 'read') return;
        if (back) history.back();
        else { history.replaceState(null, '', '#library'); render(); }
      },
    });
    return;
  }
  document.body.classList.remove('reading');

  const main = $('#main', appEl);
  const name = TABS.some(([k]) => k === r.name) || PAGES[r.name] ? r.name : 'library';
  // A profile that is your own lights the Profile tab; someone else's lights nothing.
  $$tabs(name === 'u' && !(state.user && r.id === ownUsername) ? '' : PAGES[name] || name);
  const key = `${name}/${r.id}`;
  const changed = current !== key;
  current = key;
  const tab = TABS.find(([k]) => k === name);
  document.title = name === 'library' ? 'Margin' : tab ? `${tab[1]} · Margin` : name === 'settings' ? 'Settings · Margin' : 'Margin';
  if (name === 'library') await renderLibrary(main, nav);
  if (name === 'books') await renderBooksHome(main, nav);
  if (name === 'book') await renderBook(main, nav, r.id);
  if (name === 'discover') renderDiscover(main, nav);
  if (name === 'stats') await renderStats(main, nav);
  if (name === 'me') await renderProfile(main, nav, '', r.id);
  if (name === 'u') await renderProfile(main, nav, r.id, r.extra);
  if (name === 'settings') await renderSettings(main, nav);
  if (changed) { scrollTo(0, 0); main.focus({ preventScroll: true }); }
}

function $$tabs(name) {
  appEl.querySelectorAll('[data-tab]').forEach((a) => {
    if (a.dataset.tab === name) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}

// Re-render the visible screen when data changes underneath it (sync, imports), but never under the reader.
const refresh = debounce(() => {
  updateChrome();
  if (readerOpen() || current === 'welcome' || current === 'read') return;
  if (document.querySelector('.sheet-wrap')) return; // do not yank a screen while a sheet is open over it
  const screen = current.split('/')[0];
  if (['library', 'stats'].includes(screen)) render();
}, 150);

/* ---------- boot ---------- */
async function boot() {
  await loadState();
  applyTheme();
  on('settings', () => { applyTheme(); updateChrome(); });
  on('books', refresh);
  on('log', () => updateChrome());
  on('annotations', refresh);
  on('owner-switch', () => toast('Signed in to a different account. This device now shows that account’s library.'));
  on('profile', (e) => { ownUsername = e.detail?.username || ''; });
  on('auth', async (e) => {
    forgetSocial();
    ownUsername = '';
    if (e.detail) import('./social.js').then((m) => m.myProfile()).then((p) => { ownUsername = p?.username || ''; }).catch(() => {});
    updateChrome();
    if (e.detail) {
      await setGuest(false);
      toast(`Signed in as ${e.detail.name}`);
      if (current === 'welcome' || route().name === 'welcome') nav('library');
    } else if (!state.guest && !readerOpen()) nav('welcome');
  });

  addEventListener('hashchange', render);
  // Auth must settle before the first screen decides between welcome and library; offline it falls back fast.
  await Promise.race([initAuth().catch(() => null), new Promise((r) => setTimeout(r, 4000))]);
  if (state.user && route().name === 'welcome') history.replaceState(null, '', '#library');
  await render();
  document.documentElement.classList.add('ready');

  enableDrop();
  consumeLaunchFiles();
  // A single book shared from another app opens straight away.
  consumeSharedFiles().then((added) => { if (added?.length === 1 && added[0]?.id) nav('read', added[0].id); }).catch(() => toast('Could not open the shared file.'));

  // Keyboard: "o" opens files from anywhere outside the reader.
  addEventListener('keydown', (e) => {
    if (readerOpen() || e.target.closest('input, textarea, select, [contenteditable]')) return;
    if (e.key === 'o' && !e.metaKey && !e.ctrlKey && !e.altKey && current !== 'welcome') { e.preventDefault(); pickFiles(); }
    if (e.key === 'Escape') closeTopSheet();
  });
  addEventListener('offline', () => toast('You are offline. Your books still open.'));
}

/* ---------- PWA ---------- */
addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  window.__installPrompt = e;
  document.querySelectorAll('.install-card').forEach((c) => { c.hidden = false; });
});
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').then((reg) => {
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        w?.addEventListener('statechange', () => {
          if (w.state === 'installed' && navigator.serviceWorker.controller) {
            toast('A new version of Margin is ready.', {
              action: 'Reload', duration: 12000,
              onAction: () => {
                navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
                (reg.waiting || w).postMessage('skip');
              },
            });
          }
        });
      });
    }).catch(() => {});
  });
}

boot().catch((err) => {
  console.error(err);
  appEl.innerHTML = `<div class="screen"><div class="empty-mini"><p>Margin could not start: ${String(err.message || err)}. Reload the page; if it keeps happening, your browser may be blocking storage (private mode).</p></div></div>`;
});
