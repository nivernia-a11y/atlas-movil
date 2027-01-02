// Service worker mínimo: permite instalar Atlas como app.
// Ficheros propios: primero la red (siempre la última versión), si no hay red o el servidor falla, la copia guardada.
// Los datos de Binance NO se tocan ni se guardan.
const CACHE = 'atlas-movil-v35';
self.addEventListener('install', e => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== self.location.origin) return;
  e.respondWith(fetch(e.request, {cache: 'no-cache'}).then(r => {
    // Solo se guardan las respuestas buenas: una página de error guardada saldría después sin red
    if (r.ok) { const c = r.clone(); caches.open(CACHE).then(ca => ca.put(e.request, c)).catch(() => {}); }
    // Un fallo del servidor (5xx) también tira de la copia, si la hay
    return r.status >= 500 ? caches.match(e.request).then(c => c || r) : r;
  }).catch(() => caches.match(e.request)));
});
