/* Service Worker: hält die zuletzt geladene Menükarte und die App-Dateien vor,
   damit z. B. der TV im Essenssaal bei kurzem Server- oder Netzausfall nicht leer bleibt.
   Persönliche Daten (/api/my, Auswertung, Konten ...) werden NIE zwischengespeichert. */
const CACHE = 'essensplan-v2', CACHEABLE_API = ['/api/public', '/api/state'];
self.addEventListener('install', e => { self.skipWaiting(); });
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
    const r = e.request, u = new URL(r.url);
    if (r.method !== 'GET' || u.origin !== location.origin || r.headers.has('Authorization')) return;
    if (u.pathname.startsWith('/api/') && !CACHEABLE_API.includes(u.pathname)) return;
    e.respondWith(fetch(r).then(res => { if (res.ok) { const c = res.clone(); caches.open(CACHE).then(ch => ch.put(r, c)); } return res; }).catch(() => caches.match(r, { ignoreSearch: true })));
});
