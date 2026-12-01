const cacheName = 'ma-musique-v45';
const assets = ['./', './index.html', './style.css?v=43', './app.js?v=45', './playlist-tools.js?v=6', './mini-player.js?v=4', './playlist-import.js?v=1', './listening-recap.js?v=2', './sound-preferences.js?v=5', './lyrics.js?v=8', './manifest.webmanifest', './spicify-black-180.png', './spicify-black-192.png', './spicify-black-512.png', './catalogue.json'];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(assets.map(url => new Request(url, {cache:'reload'})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('ma-musique-') && key !== cacheName).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET' || event.request.headers.has('range')) return;
  if (event.request.mode === 'navigate') {
    const url = new URL(event.request.url);
    if (url.origin !== self.location.origin || !['/', '/index.html'].includes(url.pathname)) return;
    event.respondWith(fetch(event.request, {cache:'no-cache'}).catch(() => caches.match('./index.html')));
    return;
  }
  if (!assets.some(asset => new URL(asset, self.registration.scope).href === event.request.url)) return;
  event.respondWith(caches.match(event.request).then(response => response || fetch(event.request)));
});
