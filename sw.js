// ===============================================================
//  SERVICE WORKER v3 — Actualización Inteligente de Caché (Cuba)
//  - Bypassa caché HTTP vieja del navegador (cache: 'no-cache')
//  - Compara ETag / Last-Modified / Hash real del HTML
//  - Carga instantánea desde caché + actualización silenciosa real
// ===============================================================

const CACHE_VERSION = 'pm-v3';
const SHELL_CACHE = CACHE_VERSION + '-shell';
const IMG_CACHE = CACHE_VERSION + '-images';
const DYNAMIC_CACHE = CACHE_VERSION + '-dynamic';

const MAX_IMAGES = 150;
const NETWORK_TIMEOUT_MS = 7000;

const SHELL_FILES = [
  '/1-Primera-mano/',
  '/1-Primera-mano/index.html',
  '/1-Primera-mano/manifest.json',
  '/1-Primera-mano/icons/icon-192.png'
];

const OFFLINE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="240" viewBox="0 0 300 240"><rect width="100%" height="100%" fill="#111"/><text x="50%" y="50%" fill="#d4af37" font-family="sans-serif" font-size="16" text-anchor="middle" dy=".3em">📡 Sin conexión</text></svg>`;

// ──────────── INSTALACIÓN ────────────
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) =>
      Promise.all(
        SHELL_FILES.map((url) =>
          fetch(url, { cache: 'no-cache' })
            .then((res) => (res.ok ? cache.put(url, res) : null))
            .catch(() => null)
        )
      )
    )
  );
  self.skipWaiting();
});

// ──────────── ACTIVACIÓN: Purgar TODAS las versiones viejas ────────────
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

// ──────────── MENSAJES DESDE LA WEB (Forzar limpieza / recarga) ────────────
self.addEventListener('message', (event) => {
  if (!event.data) return;
  if (event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
  if (event.data.type === 'FORCE_REFRESH') {
    event.waitUntil(
      caches.delete(SHELL_CACHE).then(() => self.clients.matchAll()).then((clients) => {
        clients.forEach((c) => c.postMessage({ type: 'CACHE_CLEARED' }));
      })
    );
  }
});

// ──────────── ESTRATEGIA DE FETCH ────────────
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  if (event.request.method !== 'GET') return;
  if (url.hostname.includes('goatcounter') || url.hostname.includes('gc.zgo.at')) return;

  // 1. HTML PRINCIPAL: Network-First con timeout corto (para ver cambios al instante)
  //    Si hay red rápida (<3s) entrega lo más nuevo; si ETECSA está lenta/caída, entrega caché y actualiza en segundo plano.
  if (event.request.mode === 'navigate' || url.pathname.endsWith('.html') || url.pathname.endsWith('/')) {
    event.respondWith(networkFirstWithFastFallback(event.request, SHELL_CACHE));
    return;
  }

  // 2. IMÁGENES: Cache-first con límite de 150 fotos y fallback SVG
  if (isImage(event.request)) {
    event.respondWith(cacheFirstImage(event.request, IMG_CACHE));
    return;
  }

  // 3. OTROS ASSETS: Stale-while-revalidate con no-cache
  event.respondWith(staleWhileRevalidateAsset(event.request, DYNAMIC_CACHE));
});

// ──────────── UTILIDADES ────────────

function fetchWithTimeout(request, options = {}, timeoutMs = NETWORK_TIMEOUT_MS) {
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
    const toDelete = keys.slice(0, keys.length - maxItems);
    await Promise.all(toDelete.map((k) => cache.delete(k)));
  }
}

/**
 * Estrategia híbrida para HTML en Cuba:
 * - Intenta red con `cache: 'no-cache'` (siempre pregunta al servidor por ETag real).
 * - Si la red responde en <= 2.5s, devuelve la versión NUEVA al instante y actualiza caché.
 * - Si la red tarda > 2.5s o falla, devuelve caché inmediatamente y sigue actualizando en background.
 */
async function networkFirstWithFastFallback(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);

  const networkPromise = fetch(request, { cache: 'no-cache' }).then(async (response) => {
    if (response && response.ok) {
      let hasChanged = false;
      if (cached) {
        const oldEtag = cached.headers.get('etag');
        const newEtag = response.headers.get('etag');
        if (oldEtag && newEtag) {
          hasChanged = oldEtag !== newEtag;
        } else {
          const [oldText, newText] = await Promise.all([cached.clone().text(), response.clone().text()]);
          hasChanged = oldText !== newText;
        }
      }

      await cache.put(request, response.clone());

      if (hasChanged && cached) {
        const clients = await self.clients.matchAll({ type: 'window' });
        clients.forEach((client) => client.postMessage({ type: 'CONTENT_UPDATED' }));
      }
    }
    return response;
  });

  // Si no hay caché aún, esperar la red (con fallback offline)
  if (!cached) {
    return networkPromise.catch(() =>
      new Response('<h1 style="text-align:center;margin-top:40vh;font-family:sans-serif;color:#d4af37;background:#0a0a0a;">📡 Sin conexión — Reintenta cuando vuelva la señal</h1>', {
        headers: { 'Content-Type': 'text/html; charset=utf-8' }
      })
    );
  }

  // Carrera entre red (máx 2.5s) y caché: si ETECSA responde rápido ves lo nuevo al instante; si está lenta, ves caché en 0ms
  const fastTimeout = new Promise((resolve) => setTimeout(() => resolve(null), 2500));
  const winner = await Promise.race([networkPromise.catch(() => null), fastTimeout]);
  return winner || cached;
}

async function cacheFirstImage(request, cacheName) {
  const cached = await caches.match(request);
  if (cached) return cached;

  try {
    const response = await fetchWithTimeout(request, {}, NETWORK_TIMEOUT_MS);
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

async function staleWhileRevalidateAsset(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);

  const network = fetchWithTimeout(request, { cache: 'no-cache' }, NETWORK_TIMEOUT_MS)
    .then((res) => {
      if (res && res.ok) cache.put(request, res.clone());
      return res;
    })
    .catch(() => cached);

  return cached || network;
}

function isImage(request) {
  const url = request.url.toLowerCase();
  return url.endsWith('.webp') || url.endsWith('.jpg') || url.endsWith('.jpeg') ||
         url.endsWith('.png') || url.endsWith('.gif') || url.endsWith('.svg');
}
