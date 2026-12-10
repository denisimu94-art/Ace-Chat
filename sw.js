// Network first, so a new version shows up as soon as the app is reopened; the cached copy only serves when offline.
const CACHE = 'ace-chat-v22';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'core.js', 'db.js', 'pyworker.js', 'vendor/marked.min.js', 'vendor/purify.min.js',
  'fonts/CrimsonText-Regular.ttf', 'fonts/CrimsonText-Italic.ttf', 'icons/icon-192.png', 'manifest.webmanifest'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('ace-chat-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // never touch API calls
  if (url.pathname.includes('/maschenwerk/')) return;                         // a separate app with its own worker
  e.respondWith(
    // no-cache: always ask GitHub whether the file changed (it otherwise keeps old copies for 10 minutes)
    fetch(new Request(e.request.url, { cache: 'no-cache', credentials: 'same-origin' })).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request).then((r) => r || caches.match('index.html')))
  );
});
