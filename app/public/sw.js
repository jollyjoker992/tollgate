// The service worker of the chat app. It keeps a copy of the app itself (the
// page, its scripts and styles) so the installed app opens quickly and even
// without a connection. It never keeps anything a user sent or received:
// requests to the gateway (/v1/*) and the admin page are left alone.
const CACHE = 'parley-app-v1';
const SHELL = ['/', '/icon.svg', '/manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

const keep = async (key, response) => {
  if (response.ok && response.type === 'basic') (await caches.open(CACHE)).put(key, response.clone());
  return response;
};

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (/^\/(v1|admin|healthz)(\/|$)/.test(url.pathname)) return;

  // Opening the app: the newest page when online, the kept one when not.
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).then((response) => keep('/', response)).catch(async () => (await caches.match('/')) ?? Response.error()));
    return;
  }
  // Built files carry a fingerprint in their name and never change: the kept copy is always right.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(caches.match(request).then((hit) => hit ?? fetch(request).then((response) => keep(request, response))));
    return;
  }
  event.respondWith(fetch(request).then((response) => keep(request, response)).catch(async () => (await caches.match(request)) ?? Response.error()));
});
