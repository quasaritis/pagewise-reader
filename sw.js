// Margin service worker: the app opens offline. Books themselves live in IndexedDB, not here.
const VERSION = 'margin-v13';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css', 'fonts/fonts.css',
  'js/app.js', 'js/util.js', 'js/db.js', 'js/store.js', 'js/icons.js', 'js/ui.js', 'js/formats.js', 'js/paged.js', 'js/flow.js',
  'js/reader.js', 'js/cloud.js', 'js/celebrate.js', 'js/library.js', 'js/discover.js', 'js/dict.js', 'js/stats.js', 'js/account.js', 'js/social.js', 'js/books.js', 'js/profile.js', 'js/lists.js', 'js/messages.js', 'js/together.js', 'js/listen.js', 'js/ambient.js', 'js/plan.js', 'js/practice.js', 'js/highlights.js', 'js/share.js', 'js/ink.js', 'js/speed.js', 'js/translate.js', 'js/shelves.js', 'js/ocr.js', 'js/pagepic.js', 'js/panels.js', 'js/pdfout.js', 'js/focus.js', 'js/recap.js', 'js/scan.js',
  'lib/jszip.min.js', 'lib/supabase.js', 'lib/pdfjs/pdf.min.js', 'lib/pdfjs/pdf.worker.min.js',
  'icons/icon.svg', 'icons/icon-192.png',
  'fonts/schibstedgrotesk-normal-400-900-latin.woff2', 'fonts/literata-normal-300-800-latin.woff2',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION && k !== SHARE && k !== VOICES && k !== SOUNDS && k !== OCR) await caches.delete(k);
    await self.clients.claim();
  })());
});

// Files shared to Margin from other apps (Android share sheet) arrive as a POST to ./share-target.
// They wait in a cache until the page picks them up, then the page opens with ?shared=1.
const SHARE = 'margin-share';
// The downloaded voice engine. Kept across app updates; see js/listen.js.
const VOICES = 'margin-voices-1';
// Background sounds, kept once played. See js/ambient.js.
const SOUNDS = 'margin-sounds-1';
// The text reader for pictures, kept once used. See js/ocr.js.
const OCR = 'margin-ocr-1';
const EXT = { 'application/pdf': 'pdf', 'application/epub+zip': 'epub', 'application/zip': 'zip', 'application/vnd.rar': 'rar',
  'application/x-rar-compressed': 'rar', 'application/x-7z-compressed': '7z', 'application/x-tar': 'tar', 'text/plain': 'txt',
  'text/markdown': 'md', 'text/html': 'html' };
async function receiveShare(req) {
  try {
    const form = await req.formData();
    const files = form.getAll('books').filter((f) => f && typeof f === 'object' && f.size);
    const cache = await caches.open(SHARE);
    let n = 0;
    for (const f of files) {
      let name = f.name || 'Shared book';
      if (!/\.[a-z0-9]{2,5}$/i.test(name) && EXT[f.type]) name += '.' + EXT[f.type];
      await cache.put(`./__shared/${Date.now()}-${n++}`, new Response(f, { headers: { 'content-type': f.type || 'application/octet-stream', 'x-name': encodeURIComponent(name) } }));
    }
    return Response.redirect(n ? './?shared=1#library' : './#library', 303);
  } catch {
    return Response.redirect('./#library', 303);
  }
}

self.addEventListener('message', (e) => { if (e.data === 'skip') self.skipWaiting(); });

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method === 'POST' && url.origin === location.origin && url.pathname.endsWith('/share-target')) { e.respondWith(receiveShare(req)); return; }
  if (req.method !== 'GET') return;
  if (url.origin !== location.origin) return; // libraries, Supabase and book downloads go straight to the network
  if (url.pathname.endsWith('.apk')) return; // the Android app download is never cached

  // Before the page rule below: the engine opens in a frame, and must never be saved as the app's own page.
  if (url.pathname.startsWith('/voice/')) {
    // Big voice files come from the download on this device; the two small scripts refresh when online.
    const fresh = /\/(engine\.html|worker\.js)$/.test(url.pathname);
    e.respondWith((async () => {
      const c = await caches.open(VOICES);
      const hit = await c.match(url.pathname);
      if (!hit) return fetch(req);
      if (!fresh) return hit;
      return fetch(req).then((res) => { if (!res.ok) return hit; c.put(url.pathname, res.clone()); return res; }).catch(() => hit);
    })());
    return;
  }
  if (url.pathname.startsWith('/sounds/') || url.pathname.startsWith('/ocr/')) {
    e.respondWith((async () => {
      const c = await caches.open(url.pathname.startsWith('/ocr/') ? OCR : SOUNDS);
      const hit = await c.match(url.pathname);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.status === 200) c.put(url.pathname, res.clone());
      return res;
    })());
    return;
  }
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then((res) => {
      // Keep only real pages as the offline copy, never a download.
      if (res.ok && (res.headers.get('content-type') || '').includes('text/html')) {
        const copy = res.clone();
        caches.open(VERSION).then((c) => c.put('index.html', copy));
      }
      return res;
    }).catch(() => caches.match('index.html')));
    return;
  }
  // Stale-while-revalidate for the app's own files; lazily cache pdf.js fonts, cmaps and archive workers.
  e.respondWith(caches.open(VERSION).then(async (c) => {
    const hit = await c.match(req, { ignoreSearch: true });
    const net = fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()); return res; }).catch(() => hit);
    return hit || net;
  }));
});
