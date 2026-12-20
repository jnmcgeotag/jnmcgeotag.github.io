// Offline cache for the iPhone web app. Bump VERSION with every release so phones pick up the new files.
const VERSION = 'jnmc-geotag-web-0.6.4';
const FILES = ['./', './index.html', './styles.css', './app.js', './card.js', './exif.js', './setup.js', './staff_data.js', './upload.js', './lens.js', './profile.js', './config.js', './campus_map.bin',
  './manifest.webmanifest', './icon.svg', './icon-180.png', './icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('message', (e) => { if (e.data === 'skipWaiting') self.skipWaiting(); });
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // place-name lookups go straight to the network
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request)));
});
