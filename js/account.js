// Welcome and sign-in, and the settings screen.
import { esc, fmtBytes, fmtAgo, download, loadScript, h } from './util.js';
import { icon } from './icons.js';
import { toast, confirmBox, promptBox, sheet } from './ui.js';
import { state, setSettings, setGuest, on, emit, DEFAULT_SETTINGS } from './store.js';
import { db, storageEstimate, requestPersist } from './db.js';
import { MEANING_LANGS } from './dict.js';
import { signInEmail, signUpEmail, signInGoogle, googleAvailable, signOut, changePassword, updateName, sync, pushNow, pullNow, wipeLocal } from './cloud.js';

const BASE = new URL('../', import.meta.url).href;

/* ---------------- welcome ---------------- */
export function renderWelcome(root, { onGuest }) {
  let mode = 'in';
  root.innerHTML = `<div class="welcome">
    <div class="welcome-art" aria-hidden="true">
      <div class="spread">
        <div class="pg">
          <h4>Chapter 1</h4>
          <p><span class="swipe" style="--d:700ms">It is a truth universally acknowledged,</span> that a single man in possession of a good fortune, must be in want of a wife.</p>
          <p>However little known the feelings or views of such a man may be on his first entering a neighbourhood, this truth is so well fixed in the minds of the surrounding families, that he is considered the rightful property of some one or other of their daughters.</p>
          <p>“My dear Mr. Bennet,” said his lady to him one day, “have you heard that Netherfield Park is let at last?”</p>
          <span class="pgno" style="left:9%">1</span>
        </div>
        <div class="pg">
          <p>Mr. Bennet replied that he had not.</p>
          <p>“But it is,” returned she; “for Mrs. Long has just been here, and she told me all about it.”</p>
          <p>Mr. Bennet made no answer.</p>
          <p>“Do you not want to know who has taken it?” cried his wife impatiently.</p>
          <p><span class="swipe pink" style="--d:1500ms">“You want to tell me, and I have no objection to hearing it.”</span></p>
          <p>This was invitation enough.</p>
          <span class="pgno" style="right:9%">2</span>
        </div>
        <svg class="art-pin" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z"/></svg>
        <div class="art-note"><b>${icon('note')}Your note</b>Mr. Bennet is having far too much fun here.</div>
        <div class="art-bar"><i></i></div>
      </div>
      <p class="welcome-caption">Pride and Prejudice, Jane Austen, 1813. Public domain, and one tap away in Discover.</p>
    </div>
    <div class="welcome-form">
      <div class="wordmark">${wordmark()}</div>
      <h1>Every book you own, <span class="nw"><span class="stroke">one shelf</span>.</span></h1>
      <p>PDFs, EPUBs, manga and comics, on your phone and your computer. Highlight, pin notes, and pick up exactly where you stopped.</p>
      <button class="btn ghost block" data-google style="min-height:52px" hidden>${icon('google')}Continue with Google</button>
      <div class="or" data-google-or hidden>or with email</div>
      <form novalidate>
        <label class="field" data-name hidden><span>Your name</span><input name="name" autocomplete="name" placeholder="What should we call you?"></label>
        <label class="field"><span>Email</span><input name="email" type="email" autocomplete="email" inputmode="email" required></label>
        <label class="field"><span>Password</span><span class="pw-wrap"><input name="password" type="password" autocomplete="current-password" minlength="6" required><button type="button" class="icon-btn sm" data-peek aria-label="Show password">${icon('eye')}</button></span></label>
        <p class="form-error" role="alert" hidden></p>
        <button class="btn solid block" type="submit" style="min-height:52px">Sign in</button>
      </form>
      <p class="auth-switch"><span>New here?</span> <button type="button" data-switch>Create an account</button></p>
      <p class="guest-line">Just want to read? <button type="button" data-guest>Continue as guest</button>. Your books stay on this device, and you can sign in later to back them up.</p>
    </div>
  </div>`;
  const s = root.firstElementChild;
  const form = s.querySelector('form');
  // Show Google only once it is switched on for this project, so there is never a button that cannot work.
  googleAvailable().then((ok) => { if (ok) s.querySelectorAll('[data-google], [data-google-or]').forEach((el) => { el.hidden = false; }); });
  const err = s.querySelector('.form-error');
  const submit = form.querySelector('[type=submit]');
  const showErr = (m) => { err.textContent = m; err.hidden = !m; };

  const setMode = (m) => {
    mode = m;
    s.querySelector('[data-name]').hidden = m === 'in';
    submit.textContent = m === 'in' ? 'Sign in' : 'Create account';
    form.password.autocomplete = m === 'in' ? 'current-password' : 'new-password';
    s.querySelector('.auth-switch span').textContent = m === 'in' ? 'New here?' : 'Already have an account?';
    s.querySelector('[data-switch]').textContent = m === 'in' ? 'Create an account' : 'Sign in';
    showErr('');
  };

  s.addEventListener('click', async (e) => {
    if (e.target.closest('[data-switch]')) setMode(mode === 'in' ? 'up' : 'in');
    if (e.target.closest('[data-peek]')) {
      const p = form.password;
      p.type = p.type === 'password' ? 'text' : 'password';
      e.target.closest('[data-peek]').setAttribute('aria-label', p.type === 'password' ? 'Show password' : 'Hide password');
    }
    if (e.target.closest('[data-guest]')) { await setGuest(true); onGuest(); }
    if (e.target.closest('[data-google]')) {
      const b = e.target.closest('[data-google]');
      b.disabled = true;
      if (!(await googleAvailable())) {
        b.disabled = false;
        showErr('Google sign-in is being set up. Use email for now, or continue as a guest; your books carry over when you sign in.');
        return;
      }
      try { await signInGoogle(); } catch (x) { b.disabled = false; showErr(x.message || 'Google sign-in did not start.'); }
    }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = form.email.value.trim();
    const password = form.password.value;
    const name = form.name.value.trim();
    if (!/^\S+@\S+\.\S+$/.test(email)) return showErr('Enter a valid email address.');
    if (password.length < 6) return showErr('Use a password of at least 6 characters.');
    showErr('');
    submit.disabled = true;
    const label = submit.textContent;
    submit.textContent = mode === 'in' ? 'Signing in…' : 'Creating your account…';
    try {
      if (mode === 'in') await signInEmail(email, password);
      else await signUpEmail(name, email, password);
      // The auth event takes it from here.
    } catch (x) {
      showErr(x.message || 'Something went wrong. Try again.');
      submit.disabled = false;
      submit.textContent = label;
    }
  });
  on('auth-error', (e) => showErr(e.detail || 'Sign-in was cancelled.'));
}

export function wordmark() {
  return `<span class="wm"><svg viewBox="0 0 32 32" width="30" height="30" aria-hidden="true"><rect x="3" y="3" width="26" height="26" rx="7" fill="currentColor"/><path d="M8 19.5c4-1.6 10-1.2 16-3.2" stroke="#ffd84a" stroke-width="5.5" stroke-linecap="round" fill="none"/><path d="M10 11h12" style="stroke:var(--bg)" stroke-width="2.2" stroke-linecap="round" opacity=".9"/></svg>Margin</span>`;
}

/* ---------------- settings ---------------- */
export async function renderSettings(root, nav) {
  const u = state.user;
  const st = state.settings;
  const est = await storageEstimate();
  const fileBytes = state.books.reduce((s, b) => s + (b.hasFile ? b.size || 0 : 0), 0);
  const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const seg = (key, opts) => `<div class="seg" role="group">${opts.map(([v, l]) => `<button data-set="${key}" data-val="${v}" aria-pressed="${String(st[key]) === String(v)}">${l}</button>`).join('')}</div>`;

  root.innerHTML = `<div class="screen"><div class="screen-head"><div><h1>Settings</h1></div></div><div class="set-wrap">
    <section class="card">
      <h2>Account</h2>
      ${u ? `<div class="acct">
          ${avatar(u, 56)}
          <div class="acct-main"><h3>${esc(u.name)}</h3><p>${esc(u.email)} · ${u.provider === 'google' ? 'Google' : 'Email'} account</p></div>
          <button class="btn ghost sm" data-a="signout">${icon('logout')}Sign out</button>
        </div>
        <div class="sync-line"><span class="dot ${sync.status}"></span><span data-sync>${syncText()}</span><button class="btn ghost sm" data-a="sync" style="margin-left:auto">${icon('sync')}Sync now</button></div>
        <div class="row-end" style="justify-content:flex-start">
          <button class="btn ghost sm" data-a="name">${icon('edit')}Change name</button>
          ${u.provider !== 'google' ? `<button class="btn ghost sm" data-a="password">${icon('edit')}Change password</button>` : ''}
        </div>`
      : `<div class="acct"><div class="acct-main"><h3>Reading as a guest</h3><p>Everything is saved on this device. Sign in to back up your books, highlights and progress, and continue on any phone or computer.</p></div><button class="btn solid sm" data-a="signin">${icon('user')}Sign in or create account</button></div>`}
    </section>

    <section class="card">
      <h2>Appearance</h2>
      <div class="set-row"><div><strong>Theme</strong><small>The library and menus. Books have their own page colours.</small></div></div>
      ${seg('theme', [['system', 'Match device'], ['light', 'Light'], ['dark', 'Dark']])}
      <div class="set-row"><div><strong>Daily reading goal</strong><small>Shown on your library and in Reading.</small></div><span class="goal-out">${st.goalMinutes} min</span></div>
      <input type="range" min="5" max="120" step="5" value="${st.goalMinutes}" data-range="goalMinutes" aria-label="Daily reading goal in minutes">
    </section>

    <section class="card">
      <h2>Reading defaults</h2>
      <div class="set-row"><div><strong>PDFs and comics</strong><small>Turn pages like a book, or scroll one long strip.</small></div></div>
      ${seg('pdfMode', [['paged', 'Pages'], ['scroll', 'Scroll']])}
      <div class="set-row"><div><strong>Two-page spreads</strong><small>On wide screens, show pages side by side.</small></div></div>
      ${seg('spread', [['auto', 'Automatic'], ['single', 'Always one'], ['double', 'Always two']])}
      <label class="set-row switch"><div><strong>Page-turn animation</strong><small>The paper flip when you turn a page.</small></div><input type="checkbox" data-check="flip" ${st.flip ? 'checked' : ''}></label>
      <label class="set-row switch"><div><strong>Tap page edges to turn</strong><small>Left and right thirds of the page.</small></div><input type="checkbox" data-check="tapZones" ${st.tapZones ? 'checked' : ''}></label>
      <div class="set-row"><div><strong>Highlighter colour</strong><small>The colour new highlights start with.</small></div>
        <div style="display:flex;gap:8px">${['yellow', 'green', 'blue', 'pink', 'orange'].map((c) => `<button class="swatch c-${c}" data-set="highlightColor" data-val="${c}" aria-pressed="${st.highlightColor === c}" aria-label="${c}"></button>`).join('')}</div></div>
      <div class="set-row"><div><strong>Word meanings in</strong><small>Tap a word with Meaning on: you get the English meaning and this language too.</small></div>
        <select class="set-select" data-select="meaningLang" aria-label="Word meanings in">${MEANING_LANGS.map(([c, n]) => `<option value="${c}"${(st.meaningLang || 'hi') === c ? ' selected' : ''}>${c === 'off' ? 'English only' : n}</option>`).join('')}</select></div>
    </section>

    <section class="card storage">
      <h2>Storage and backup</h2>
      <p class="muted">${state.books.length} ${state.books.length === 1 ? 'book' : 'books'} · ${fmtBytes(fileBytes)} of book files on this device${est?.quota ? ` · ${fmtBytes(est.quota - est.usage)} free for the app` : ''}</p>
      ${est?.quota ? `<div class="bar"><i style="transform:scaleX(${Math.min(1, est.usage / est.quota) || 0.004})"></i></div>` : ''}
      ${u ? `<label class="set-row switch"><div><strong>Back up book files to the cloud</strong><small>Files up to 50 MB, so they open on your other devices. Progress and notes always sync.</small></div><input type="checkbox" data-check="cloudFiles" ${st.cloudFiles ? 'checked' : ''}></label>` : ''}
      <div class="row-end" style="justify-content:flex-start">
        <button class="btn ghost sm" data-a="export">${icon('download')}Save a backup file</button>
        <label class="btn ghost sm">${icon('upload')}Restore from backup<input type="file" accept=".margin,.zip,.json" hidden data-restore></label>
        <button class="btn ghost sm" data-a="persist">${icon('check')}Keep books when space is low</button>
      </div>
      <div class="set-row" style="margin-top:12px"><div><strong>Remove everything from this device</strong><small>Books, highlights and reading history.${u ? ' Your cloud library stays.' : ''}</small></div><button class="btn ghost sm" data-a="wipe" style="color:var(--danger)">${icon('trash')}Clear device</button></div>
    </section>

    ${installed ? '' : `<section class="card install-card" ${window.__installPrompt || /iphone|ipad|android/i.test(navigator.userAgent) ? '' : 'hidden'}>
      <h2>Install Margin</h2>
      <p class="muted">Put Margin on your home screen or dock. It opens full screen, works offline, and opens book files directly.</p>
      <div class="row-end" style="justify-content:flex-start">${/android/i.test(navigator.userAgent) ? `<a class="btn solid sm" href="${ANDROID_APK}" download>${icon('install')}Download Android app</a><button class="btn ghost sm" data-a="install">Add to home screen</button>` : `<button class="btn solid sm" data-a="install">${icon('install')}Install app</button>`}</div>
    </section>`}

    <section class="card">
      <h2>About</h2>
      <p class="muted">Margin reads PDF, EPUB, CBZ, CBR, CB7, CBT, ZIP, RAR, 7Z, TAR, TXT, Markdown, HTML, FB2 and folders of pictures. Files never leave your device unless you sign in and turn on cloud backup.</p>
      <p class="muted small" style="margin-top:10px">Keyboard: arrows or space turn pages · H highlight · B bookmark · T contents · / search · F full screen · + and − zoom.</p>
      <p class="muted small" style="margin-top:10px">Built with pdf.js (Mozilla), JSZip, libarchive.js and Supabase. Free books from Project Gutenberg, Open Library and the Internet Archive. Word definitions from the Free Dictionary API.</p>
    </section>
  </div></div>`;

  const s = root.firstElementChild;
  const unsub = on('sync', () => {
    const el = s.querySelector('[data-sync]');
    if (!el || !el.isConnected) return unsub();
    el.textContent = syncText();
    s.querySelector('.sync-line .dot').className = `dot ${sync.status}`;
  });

  s.addEventListener('click', async (e) => {
    const set = e.target.closest('[data-set]');
    if (set) {
      const key = set.dataset.set;
      const val = set.dataset.val;
      await setSettings({ [key]: val });
      s.querySelectorAll(`[data-set="${key}"]`).forEach((b) => b.setAttribute('aria-pressed', b.dataset.val === val));
      return;
    }
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (!a) return;
    if (a === 'signin') { await setGuest(false); nav('welcome'); }
    if (a === 'sync') { await pullNow().catch(() => {}); await pushNow().catch(() => {}); toast(sync.status === 'error' ? `Sync failed: ${sync.error}` : 'Up to date'); }
    if (a === 'signout') {
      const s2 = sheet({ title: 'Sign out', body: `<p class="muted">Your books are backed up to your account. Keep a copy on this device too?</p>
        <div class="act-list" style="margin-top:12px"><button data-k="keep">${icon('book')}Sign out and keep books here</button><button class="danger" data-k="clear">${icon('trash')}Sign out and remove them from this device</button></div>` });
      s2.body.addEventListener('click', async (ev) => {
        const k = ev.target.closest('[data-k]')?.dataset.k;
        if (!k) return;
        s2.close();
        await signOut({ clearLocal: k === 'clear' });
        await setGuest(false);
        toast('Signed out');
        nav('welcome');
      });
    }
    if (a === 'name') {
      const v = await promptBox({ title: 'Your name', label: 'Name', value: state.user?.name || '' });
      if (v?.trim()) { try { await updateName(v.trim()); toast('Name saved'); renderSettings(root, nav); } catch (x) { toast(x.message, { tone: 'error' }); } }
    }
    if (a === 'password') {
      const v = await promptBox({ title: 'New password', label: 'At least 6 characters', value: '', confirm: 'Change password' });
      if (v == null) return;
      if (v.length < 6) return toast('Use at least 6 characters.', { tone: 'error' });
      try { await changePassword(v); toast('Password changed'); } catch (x) { toast(x.message, { tone: 'error' }); }
    }
    if (a === 'export') exportBackup(e.target.closest('[data-a]'));
    if (a === 'persist') { const ok = await requestPersist(); toast(ok ? 'Your books will be kept even when the device is low on space.' : 'This browser decides on its own; installing the app usually helps.'); }
    if (a === 'install') installApp();
    if (a === 'wipe') {
      const ok = await confirmBox({ title: 'Clear this device?', text: `This removes ${state.books.length} books, their highlights, notes and reading history from this device.${state.user ? ' Your cloud library is not touched; signing in again brings it back.' : ' This cannot be undone. Save a backup file first if you might want them back.'}`, confirm: 'Clear device', danger: true });
      if (!ok) return;
      await wipeLocal();
      toast('This device is cleared');
      renderSettings(root, nav);
    }
  });
  s.addEventListener('input', (e) => {
    const r = e.target.closest('[data-range]');
    if (r) { s.querySelector('.goal-out').textContent = `${r.value} min`; }
  });
  s.addEventListener('change', async (e) => {
    const r = e.target.closest('[data-range]');
    if (r) await setSettings({ [r.dataset.range]: Number(r.value) });
    const c = e.target.closest('[data-check]');
    if (c) await setSettings({ [c.dataset.check]: c.checked });
    const sl = e.target.closest('[data-select]');
    if (sl) { await setSettings({ [sl.dataset.select]: sl.value }); toast('Saved'); }
    if (e.target.matches('[data-restore]') && e.target.files[0]) { await restoreBackup(e.target.files[0]); e.target.value = ''; renderSettings(root, nav); }
  });
}

function syncText() {
  if (sync.status === 'syncing') return 'Syncing…';
  if (sync.status === 'offline') return 'Offline. Changes will sync when you are back online.';
  if (sync.status === 'error') return `Sync problem: ${sync.error || 'try again'}`;
  return sync.lastSync ? `Synced ${fmtAgo(sync.lastSync).toLowerCase()}` : 'Ready to sync';
}

export function avatar(u, size = 36) {
  const initial = esc((u?.name || '?').trim()[0] || '?').toUpperCase();
  return `<span class="avatar" style="width:${size}px;height:${size}px;font-size:${size * 0.42}px">${u?.avatar ? `<img src="${esc(u.avatar)}" alt="" referrerpolicy="no-referrer">` : initial}</span>`;
}

/* ---------------- backup: one .margin file (a zip) with books, files and notes ---------------- */
async function jszip() {
  await loadScript(BASE + 'lib/jszip.min.js');
  return window.JSZip;
}

async function exportBackup(btn) {
  btn.disabled = true;
  try {
    const Z = await jszip();
    const zip = new Z();
    const [books, anns, log] = await Promise.all([db.all('books'), db.all('annotations'), db.all('log')]);
    zip.file('margin.json', JSON.stringify({ app: 'margin', version: 1, exportedAt: Date.now(), books, annotations: anns, log, settings: state.settings }));
    for (const b of books) {
      const f = await db.get('files', b.id);
      if (f?.blob) zip.file(`files/${b.id}`, f.blob);
      const c = await db.get('covers', b.id);
      if (c?.blob) zip.file(`covers/${b.id}`, c.blob);
    }
    const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
    download(blob, `margin-backup-${new Date().toISOString().slice(0, 10)}.margin`);
    toast('Backup saved');
  } catch (x) {
    toast(`Backup failed: ${x.message}`, { tone: 'error' });
  } finally { btn.disabled = false; }
}

async function restoreBackup(file) {
  try {
    let data;
    let zip = null;
    if (/\.json$/i.test(file.name)) data = JSON.parse(await file.text());
    else {
      const Z = await jszip();
      zip = await Z.loadAsync(file);
      data = JSON.parse(await zip.file('margin.json').async('string'));
    }
    if (data?.app !== 'margin') throw new Error('This is not a Margin backup.');
    let added = 0;
    for (const b of data.books || []) {
      const mine = await db.get('books', b.id);
      if (mine && (mine.updatedAt || 0) >= (b.updatedAt || 0)) continue;
      const f = zip?.file(`files/${b.id}`);
      if (f) { await db.put('files', { id: b.id, blob: await f.async('blob') }); b.hasFile = true; } else if (!mine?.hasFile) b.hasFile = false;
      const c = zip?.file(`covers/${b.id}`);
      if (c) await db.put('covers', { id: b.id, blob: await c.async('blob') });
      await db.put('books', { ...b, updatedAt: Date.now() });
      emit('change', { kind: 'book', id: b.id });
      added++;
    }
    for (const a of data.annotations || []) {
      const mine = await db.get('annotations', a.id);
      if (!mine || (mine.updatedAt || 0) < (a.updatedAt || 0)) { await db.put('annotations', { ...a, updatedAt: Date.now() }); emit('change', { kind: 'annotation', id: a.id }); }
    }
    for (const l of data.log || []) {
      const mine = await db.get('log', l.day);
      if (!mine || mine.seconds < l.seconds) { await db.put('log', l); emit('change', { kind: 'log', day: l.day }); }
    }
    const { loadState } = await import('./store.js');
    await loadState();
    emit('books');
    toast(`Restored ${added} ${added === 1 ? 'book' : 'books'}`);
  } catch (x) {
    toast(x.message || 'That backup could not be read.', { tone: 'error' });
  }
}

/* ---------------- install ---------------- */
// The signed Android app, served next to the site (see README, Android app).
export const ANDROID_APK = '/Margin.apk';
export function installApp() {
  const p = window.__installPrompt;
  if (p) {
    p.prompt();
    p.userChoice.finally(() => { window.__installPrompt = null; });
    return;
  }
  const ios = /iphone|ipad/i.test(navigator.userAgent);
  sheet({ title: 'Install Margin', body: `<div class="install-note">${ios
    ? `<p>In Safari, tap the Share button ${icon('upload')}, then <strong>Add to Home Screen</strong>.</p>`
    : `<p>Open your browser menu and choose <strong>Install app</strong> or <strong>Add to Home screen</strong>.</p>`}</div>` });
}

export { DEFAULT_SETTINGS, h };
