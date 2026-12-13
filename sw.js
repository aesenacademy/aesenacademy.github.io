const VERSION = 'aesen-v4-layout-2';
const CORE = ['./','index.html','manifest.json','icon.svg','transfer-config.js','aesen-transfer.js','aesen-layout.css'];
self.addEventListener('install', event => event.waitUntil(
  caches.open(VERSION).then(cache => cache.addAll(CORE)).then(() => self.skipWaiting())
));
self.addEventListener('activate', event => event.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(key =>
    key !== VERSION && (key.startsWith('aesen-') || key.startsWith('saku-cpns-'))
  ).map(key => caches.delete(key)))).then(() => self.clients.claim())
));
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(fetch(request).then(response => {
    if (response.ok) {
      const copy = response.clone();
      event.waitUntil(caches.open(VERSION).then(cache => cache.put(request,copy)));
    }
    return response;
  }).catch(async () => await caches.match(request) ||
    (request.mode === 'navigate' ? await caches.match('index.html') : Response.error())));
});

