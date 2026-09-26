'use strict';

// Bump this whenever any cached file changes so clients pick up the update.
var CACHE_NAME = 'orrery-calendar-v2';

// Every file the app needs to run — once these are cached, the app works
// fully offline, including a hard refresh with no network at all.
var PRECACHE_URLS = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './pwa.js',
  './astronomy.js',
  './manifest.webmanifest',
  './assets/Orbit%20and%20planet%20dark.png',
  './assets/Orbit%20and%20planet%20light.png',
  './assets/Orbit%20and%20planet%20tint.png',
  './assets/icon-192.png',
  './assets/icon-512.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(function (cache) { return cache.addAll(PRECACHE_URLS); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys()
      .then(function (keys) {
        return Promise.all(
          keys
            .filter(function (key) { return key !== CACHE_NAME; })
            .map(function (key) { return caches.delete(key); })
        );
      })
      .then(function () { return self.clients.claim(); })
  );
});

// Cache-first: everything the app needs was precached on install, so this
// serves instantly and works with no network at all. Anything not already
// cached (e.g. a future asset) falls back to the network and is cached for
// next time; a failed navigation falls back to the cached shell so the app
// still opens offline.
self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;

  event.respondWith(
    caches.match(request).then(function (cached) {
      if (cached) return cached;

      return fetch(request).then(function (response) {
        if (response && response.ok && response.type === 'basic') {
          var copy = response.clone();
          caches.open(CACHE_NAME).then(function (cache) { cache.put(request, copy); });
        }
        return response;
      }).catch(function () {
        if (request.mode === 'navigate') return caches.match('./index.html');
        // respondWith() rejects on undefined; an explicit network error is valid.
        return Response.error();
      });
    })
  );
});
