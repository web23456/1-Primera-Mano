// ===============================================================
//  SERVICE WORKER v5 — Basado en Gestores Bot (Actualización Real)
//  - HTML: Network-First con cache: 'no-cache' (siempre fresco)
//  - JSON/API: Network-First con cache: 'no-store'
//  - Imágenes/CDNs: Stale-While-Revalidate (0ms en Cuba + actualización silenciosa)
// ===============================================================

const CACHE_NAME = 'primera-mano-v5-20261209';
const IMG_CACHE = 'primera-mano-img-v5';
const MAX_IMAGES = 150;

const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(
        ASSETS_TO_CACHE.map((url) =>
          fetch(url, { cache: 'no-cache' })
            .then((res) => (res.ok ? cache.put(url, res) : null))
            .catch(() => null)
        )
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((k) => k !== CACHE_NAME && k !== IMG_CACHE).map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('message', (event) => {
  if (!event.data) return;
  if (event.data.action === 'skipWaiting' || event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

async function trimImageCache() {
  const cache = await caches.open(IMG_CACHE);
  const keys = await cache.keys();
  if (keys.length > MAX_IMAGES) {
    await Promise.all(keys.slice(0, keys.length - MAX_IMAGES).map((k) => cache.delete(k)));
  }
}

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.hostname.includes('goatcounter') || url.hostname.includes('gc.zgo.at')) return;

  const isHtml =
    event.request.mode === 'navigate' ||
    (event.request.headers.get('accept') || '').includes('text/html') ||
    url.pathname.endsWith('index.html') ||
    url.pathname.endsWith('/');

  // 1. JSON y APIs: nunca servir caché vieja
  if (url.pathname.endsWith('.json') || url.pathname.includes('/api/')) {
    event.respondWith(
      fetch(event.request, { cache: 'no-store' }).catch(() => caches.match(event.request))
    );
    return;
  }

  // 2. HTML principal: Network-First real (igual que Gestores Bot)
  if (isHtml) {
    event.respondWith(
      fetch(event.request, { cache: 'no-cache' })
        .then((networkRes) => {
          if (networkRes && networkRes.status === 200) {
            const clone = networkRes.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return networkRes;
        })
        .catch(() =>
          caches.match(event.request).then((cached) => cached || caches.match('./index.html'))
        )
    );
    return;
  }

  // 3. Imágenes y recursos estáticos: Stale-While-Revalidate (instantáneo + actualiza en segundo plano)
  const targetCache = /\.(webp|jpg|jpeg|png|gif|svg)$/i.test(url.pathname) ? IMG_CACHE : CACHE_NAME;
  event.respondWith(
    caches.match(event.request).then((cached) => {
      const network = fetch(event.request)
        .then((res) => {
          if (res && (res.status === 200 || res.type === 'opaque')) {
            const clone = res.clone();
            caches.open(targetCache).then((c) => {
              c.put(event.request, clone);
              if (targetCache === IMG_CACHE) trimImageCache();
            });
          }
          return res;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
