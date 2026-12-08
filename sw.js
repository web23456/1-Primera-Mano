// ===============================================================
//  SERVICE WORKER v4 — Cero productos viejos al recargar (Cuba)
//  - HTML: Network-First real (cache: 'reload') -> siempre muestra
//    los productos nuevos al recargar; solo usa caché si estás offline.
//  - Imágenes: Cache-First (límite 150) -> carga instantánea y 0 MB extra.
// ===============================================================

const CACHE_VERSION = 'pm-v4';
const SHELL_CACHE = CACHE_VERSION + '-shell';
const IMG_CACHE = CACHE_VERSION + '-images';
const DYNAMIC_CACHE = CACHE_VERSION + '-dynamic';

const MAX_IMAGES = 150;
const HTML_TIMEOUT_MS = 10000;
const IMG_TIMEOUT_MS = 8000;

const OFFLINE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="240" viewBox="0 0 300 240"><rect width="100%" height="100%" fill="#111"/><text x="50%" y="50%" fill="#d4af37" font-family="sans-serif" font-size="16" text-anchor="middle" dy=".3em">📡 Sin conexión</text></svg>`;

self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((k) => !k.startsWith(CACHE_VERSION)).map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  if (event.request.method !== 'GET') return;
  if (url.hostname.includes('goatcounter') || url.hostname.includes('gc.zgo.at')) return;

  // 1. HTML PRINCIPAL: Network-First REAL (nunca muestra productos viejos si hay internet)
  if (event.request.mode === 'navigate' || url.pathname.endsWith('.html') || url.pathname.endsWith('/')) {
    event.respondWith(networkFirstHtml(event.request, SHELL_CACHE));
    return;
  }

  // 2. IMÁGENES: Cache-First (instantáneo y ahorra datos en Cuba)
  if (isImage(event.request)) {
    event.respondWith(cacheFirstImage(event.request, IMG_CACHE));
    return;
  }

  // 3. OTROS RECURSOS: Cache-First con actualización
  event.respondWith(cacheFirstAsset(event.request, DYNAMIC_CACHE));
});

function fetchWithTimeout(request, options = {}, timeoutMs = HTML_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Network timeout')), timeoutMs);
    fetch(request, options).then(
      (res) => { clearTimeout(timer); resolve(res); },
      (err) => { clearTimeout(timer); reject(err); }
    );
  });
}

async function trimCache(cacheName, maxItems) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length > maxItems) {
    await Promise.all(keys.slice(0, keys.length - maxItems).map((k) => cache.delete(k)));
  }
}

async function networkFirstHtml(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    // cache: 'reload' fuerza a validar contra GitHub Pages sin usar caché vieja del navegador
    const response = await fetchWithTimeout(request, { cache: 'reload' }, HTML_TIMEOUT_MS);
    if (response && response.ok) {
      await cache.put(request, response.clone());
      return response;
    }
  } catch (e) {
    // Solo si no hay conexión o expiró el tiempo, servir la copia offline
  }

  const cached = await cache.match(request);
  if (cached) return cached;

  return new Response('<h1 style="text-align:center;margin-top:40vh;font-family:sans-serif;color:#d4af37;background:#0a0a0a;">📡 Sin conexión — Reintenta cuando vuelva la señal</h1>', {
    headers: { 'Content-Type': 'text/html; charset=utf-8' }
  });
}

async function cacheFirstImage(request, cacheName) {
  const cached = await caches.match(request);
  if (cached) return cached;

  try {
    const response = await fetchWithTimeout(request, {}, IMG_TIMEOUT_MS);
    if (response && response.ok) {
      const cache = await caches.open(cacheName);
      await cache.put(request, response.clone());
      trimCache(cacheName, MAX_IMAGES);
    }
    return response;
  } catch (e) {
    return new Response(OFFLINE_SVG, {
      headers: { 'Content-Type': 'image/svg+xml' }
    });
  }
}

async function cacheFirstAsset(request, cacheName) {
  const cached = await caches.match(request);
  if (cached) return cached;

  try {
    const response = await fetchWithTimeout(request, {}, IMG_TIMEOUT_MS);
    if (response && response.ok) {
      const cache = await caches.open(cacheName);
      cache.put(request, response.clone());
    }
    return response;
  } catch (e) {
    return new Response('', { status: 504, statusText: 'Offline' });
  }
}

function isImage(request) {
  const url = request.url.toLowerCase();
  return url.endsWith('.webp') || url.endsWith('.jpg') || url.endsWith('.jpeg') ||
         url.endsWith('.png') || url.endsWith('.gif') || url.endsWith('.svg');
}
