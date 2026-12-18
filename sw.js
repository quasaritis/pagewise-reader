// Margin service worker: the app opens offline. Books themselves live in IndexedDB, not here.
const VERSION = 'margin-v4';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css', 'fonts/fonts.css',
  'js/app.js', 'js/util.js', 'js/db.js', 'js/store.js', 'js/icons.js', 'js/ui.js', 'js/formats.js', 'js/paged.js', 'js/flow.js',
  'js/reader.js', 'js/cloud.js', 'js/celebrate.js', 'js/library.js', 'js/discover.js', 'js/dict.js', 'js/stats.js', 'js/account.js',
  'lib/jszip.min.js', 'lib/supabase.js', 'lib/pdfjs/pdf.min.js', 'lib/pdfjs/pdf.worker.min.js',
  'icons/icon.svg', 'icons/icon-192.png',
  'fonts/schibstedgrotesk-normal-400-900-latin.woff2', 'fonts/literata-normal-300-800-latin.woff2',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('message', (e) => { if (e.data === 'skip') self.skipWaiting(); });

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return; // libraries, Supabase and book downloads go straight to the network
  if (url.pathname.endsWith('.apk')) return; // the Android app download is never cached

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
