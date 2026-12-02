/*
 * Circuit Timer – Service Worker
 *  - Precache der kompletten App-Shell beim Installieren (atomar: alles oder nichts)
 *  - Danach: Cache zuerst (sofortiger Start, auch offline), im Hintergrund Aktualisierung
 *  - WICHTIG: Bei jeder Änderung an einer Datei VERSION hochzählen, damit alle Geräte
 *    das neue, konsistente Set an Dateien laden.
 */
const VERSION = 'v2';
const CACHE = 'circuit-timer-' + VERSION;
const ASSETS = [
  './', './index.html', './style.css',
  './timeline.js', './audio.js', './app.js',
  './manifest.webmanifest',
  './icon-180.png', './icon-192.png', './icon-512.png', './icon-maskable-512.png'
];
const INDEX_URL = new URL('./index.html', self.registration.scope).href;

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      // cache:'reload' umgeht den HTTP-Cache des Browsers -> wirklich frische Dateien
      .then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('circuit-timer-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // Navigationen (auch mit ?-Parametern, z. B. vom Homescreen-Start) -> immer index.html
    const key = req.mode === 'navigate' ? INDEX_URL : req;
    const cached = await cache.match(key, { ignoreSearch: true });

    const network = fetch(req.mode === 'navigate' ? INDEX_URL : req.url, { cache: 'no-cache' })
      .then((res) => {
        if (res && res.ok && res.type === 'basic') cache.put(key, res.clone());
        return res;
      })
      .catch(() => null);

    if (cached) { e.waitUntil(network); return cached; }   // sofort aus dem Cache, Update im Hintergrund
    const res = await network;
    if (res) return res;
    if (req.mode === 'navigate') {
      const fallback = await cache.match(INDEX_URL);
      if (fallback) return fallback;
    }
    return Response.error();
  })());
});
