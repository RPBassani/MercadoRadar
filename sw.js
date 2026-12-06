const CACHE_NAME = 'mercadoradar-v3';
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './mock-data.js',
  './supabase-config.js',
  './db.js',
  './flyer-reader.js',
  './app.js',
  './manifest.json',
  './icon.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);

  // Nunca interceptar chamadas de API do Supabase ou Gemini (sempre rede ao vivo)
  if (
    url.hostname.endsWith('.supabase.co') ||
    url.hostname === 'generativelanguage.googleapis.com' ||
    url.pathname.includes('/rest/v1/')
  ) {
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).catch(() => caches.match('./index.html'));
    })
  );
});
