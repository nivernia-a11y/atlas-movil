// Service worker mínimo: permite instalar Atlas como app.
// Ficheros propios: primero la red (siempre la última versión), si no hay red, la copia guardada.
// Los datos de Binance NO se tocan ni se guardan.
const CACHE = 'atlas-movil-v12';
self.addEventListener('install', e => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== self.location.origin) return;
  e.respondWith(fetch(e.request, {cache: 'no-cache'}).then(r => {
    const c = r.clone(); caches.open(CACHE).then(ca => ca.put(e.request, c)).catch(() => {}); return r;
  }).catch(() => caches.match(e.request)));
});
