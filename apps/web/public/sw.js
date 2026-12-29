const SHELL_CACHE = 'yakou-shell-v3';
const DICT_CACHE = 'yakou-dict-v2';
const OCR_CACHE = 'yakou-ocr-v1';
const ACTIVE_CACHES = new Set([SHELL_CACHE, DICT_CACHE, OCR_CACHE]);
const SHELL_ASSETS = ['/', '/index.html', '/manifest.webmanifest', '/icon/32.png', '/icon/128.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => !ACTIVE_CACHES.has(k)).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

function networkFirst(req, cacheName) {
  return fetch(req)
    .then((res) => {
      if (res.ok && res.type === 'basic') {
        const clone = res.clone();
        caches.open(cacheName).then((cache) => cache.put(req, clone));
      }
      return res;
    })
    .catch(() => caches.match(req));
}

function cacheFirst(req, cacheName) {
  return caches.match(req).then((cached) => {
    if (cached) return cached;
    return fetch(req).then((res) => {
      if (res.ok && res.type === 'basic') {
        const clone = res.clone();
        caches.open(cacheName).then((cache) => cache.put(req, clone));
      }
      return res;
    });
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Network-first for HTML navigations and manifests so updates refresh cleanly
  if (
    req.mode === 'navigate' ||
    url.pathname === '/manifest.webmanifest' ||
    url.pathname === '/dictionary/manifest.json' ||
    url.pathname === '/ocr/ocr-manifest.json'
  ) {
    const cacheName = url.pathname.startsWith('/dictionary/')
      ? DICT_CACHE
      : url.pathname.startsWith('/ocr/')
        ? OCR_CACHE
        : SHELL_CACHE;
    event.respondWith(networkFirst(req, cacheName));
    return;
  }

  // Cache-first for dictionary shards, bloom filter, and OCR worker/WASM/model assets
  if (url.pathname.startsWith('/dictionary/')) {
    event.respondWith(cacheFirst(req, DICT_CACHE));
    return;
  }

  if (url.pathname.startsWith('/ocr/')) {
    event.respondWith(cacheFirst(req, OCR_CACHE));
    return;
  }

  event.respondWith(cacheFirst(req, SHELL_CACHE));
});
