(function () {
  'use strict';

  // Service workers require a secure context (https:, or http://localhost) —
  // opening this file directly (file://) simply skips registration, so the
  // app still works, just without offline caching until it's served over http(s).
  if (!('serviceWorker' in navigator)) return;

  window.addEventListener('load', function () {
    navigator.serviceWorker.register('sw.js').then(function (registration) {
      // Browsers only re-check sw.js for changes occasionally on their own
      // (and can go a long time between checks), which can leave a returning
      // visitor's cache — and therefore every cached file, not just this one
      // — stuck on a stale, already-fixed-on-disk version indefinitely.
      // Asking explicitly here is cheap and makes sw.js's own skipWaiting()/
      // clients.claim() take effect on the very next reload instead.
      registration.update().catch(function () {});
    }).catch(function () {
      // Offline support just won't be available this session; the app itself
      // still runs fine online.
    });
  });
})();
