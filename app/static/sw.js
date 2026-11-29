/* Guarda la app (no los datos) para poder abrirla sin conexión.
   Los datos van por IndexedDB, en offline.js. Al cambiar de versión se borra lo viejo. */
const CACHE = 'nummus-v1';
const SHELL = [
  '/', '/static/app.js', '/static/offline.js', '/static/icons.js', '/static/style.css',
  '/static/icon.svg', '/static/icon-192.png', '/static/icon-512.png', '/manifest.webmanifest',
  '/static/vendor/chart.umd.js', '/static/vendor/lottie_light.min.js',
];

self.addEventListener('install', (e) => {
  // uno por uno: si algún archivo falla, los demás igual quedan guardados
  e.waitUntil(caches.open(CACHE)
    .then((c) => Promise.all(SHELL.map((u) => c.add(u).catch(() => null))))
    .then(() => self.skipWaiting())
    .catch(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;   // los datos no se guardan aquí
  if (url.pathname.startsWith('/static/anim/')) return;  // animaciones: pesan y no son esenciales

  // Primero la red (así una versión nueva entra al recargar); si no hay, lo guardado.
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit || caches.match('/')))
  );
});
