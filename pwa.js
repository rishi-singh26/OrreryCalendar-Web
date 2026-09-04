(function () {
  'use strict';

  // Service workers require a secure context (https:, or http://localhost) —
  // opening this file directly (file://) simply skips registration, so the
  // app still works, just without offline caching until it's served over http(s).
  if (!('serviceWorker' in navigator)) return;

  window.addEventListener('load', function () {
    navigator.serviceWorker.register('sw.js').catch(function () {
      // Offline support just won't be available this session; the app itself
      // still runs fine online.
    });
  });
})();
