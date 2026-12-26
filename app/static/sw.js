/* Guarda la app (no los datos) para poder abrirla sin conexión.
   Los datos van por IndexedDB, en offline.js. Al cambiar de versión se borra lo viejo. */
const CACHE = 'nummus-v4';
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

  if (url.pathname === '/healthz') return;        // pregunta si el servidor vive: nunca de lo guardado
  // Primero la red (así una versión nueva entra al recargar); si no hay o no contesta, lo guardado.
  e.respondWith(responder(e, req));
});

/* Con el servidor apagado la conexión no falla enseguida: puede quedarse colgada más de un minuto.
   Si hay copia guardada se espera poco, y tras el primer silencio los demás archivos salen de una. */
const ESPERA = 4000;
const CAIDO = 15000;
let caidoHasta = 0;

async function responder(e, req) {
  const cache = await caches.open(CACHE);
  const copia = (await cache.match(req)) || (req.mode === 'navigate' ? await cache.match('/') : undefined);
  let guardado = null;
  const red = fetch(req).then((res) => {
    // 502-504: el proxy de Tailscale contesta, pero la app está apagada.
    if (res.status >= 502 && res.status <= 504 && copia) throw new Error('sin servidor');
    caidoHasta = 0;
    if (res.ok) guardado = cache.put(req, res.clone()).catch(() => {});
    return res;
  });
  // Aunque se responda con la copia, se deja terminar la red para que la próxima vez esté al día.
  e.waitUntil(red.then(() => guardado, () => {}));
  if (!copia) return red;
  // ?off=1: el APK ya comprobó que el servidor no contesta.
  if (req.mode === 'navigate' && new URL(req.url).searchParams.get('off') === '1') caidoHasta = Date.now() + CAIDO;
  if (Date.now() < caidoHasta) return copia;
  let reloj;
  const silencio = new Promise((ok) => { reloj = setTimeout(() => ok(null), ESPERA); });
  const res = await Promise.race([red.catch(() => null), silencio]);
  clearTimeout(reloj);
  if (res) return res;
  caidoHasta = Date.now() + CAIDO;
  return copia;
}
