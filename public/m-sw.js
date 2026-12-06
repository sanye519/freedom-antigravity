'use strict';

const CACHE_NAME = 'agy-mobile-static-v3';
const PRECACHE_ASSETS = [
  '/favicon.svg?v=3',
  '/assets/icon-192.png?v=3',
  '/assets/apple-touch-icon.png?v=3',
  '/assets/fonts/fonts.css?v=20261205-v223',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_ASSETS).catch(() => {}))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // API, SSE, and HTML documents always hit network first so live data and auth stay fresh.
  if (url.pathname.startsWith('/api/') || url.pathname === '/health' || req.mode === 'navigate') return;
  if (url.pathname.startsWith('/assets/fonts/') || url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => {});
        }
        return res;
      })),
    );
  }
});
