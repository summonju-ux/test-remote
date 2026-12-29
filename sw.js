// Service worker : met en cache l'interface pour un lancement rapide / hors ligne.
// Les prix passent toujours par le réseau d'abord ; les fichiers de prix du site (data/*-prices.json,
// data/pokemon-cm.json…) et l'historique des cotes (data/history/…, mis à jour chaque nuit) sont gardés au
// passage en secours hors ligne, comme les bases de cartes.
const CACHE = 'cardscan-v60';
const SHELL = ['./', 'index.html', 'css/style.css', 'js/app.js', 'js/api.js', 'js/history.js', 'js/ebay.js', 'js/hash.js', 'js/recognizer.js', 'js/ocr.js', 'js/names.js', 'js/fr-cards.js', 'js/detect.js', 'js/scan-core.js', 'js/scan-worker.js', 'js/demo.js', 'js/frame-guard.js', 'js/core.js', 'css/base.css', 'fonts/archivo.css', 'fonts/archivo-latin.woff2', 'fonts/archivo-latin-ext.woff2', 'js/features/index.js',
  'js/features/my-copy.js', 'js/features/portfolio.js', 'js/features/sets.js', 'js/features/decks.js', 'js/features/cm-export.js', 'js/features/lists.js', 'js/features/session.js', 'js/features/market.js', 'js/features/fr-print.js', 'js/features/grading.js', 'js/features/import-parse.js', 'js/features/import-resolve.js', 'js/features/import-ui.js', 'js/qr.js', 'js/features/sealed.js', 'js/pack.js', 'js/features/explore.js', 'js/features/releases.js', 'js/features/print-lang.js', 'js/features/lang-adj.js', 'js/onboarding.js',
  'css/features.css', 'css/features/my-copy.css', 'css/features/portfolio.css', 'css/features/sets.css', 'css/features/decks.css', 'css/features/lists.css', 'css/features/session.css', 'css/features/market.css', 'css/features/fr-print.css', 'css/features/sealed.css', 'css/features/pack.css', 'css/features/explore.css', 'css/features/releases.css', 'css/onboarding.css', 'css/desktop.css',
  'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'favicon.ico', 'data/pokemon-fr.json'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // Réseau d'abord, cache en secours
  e.respondWith(fetch(e.request).then((res) => {
    // on ne garde que les réponses complètes et réussies du site lui-même (pas de 404, 206, redirections)
    if (res.ok && res.status === 200 && res.type === 'basic') {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
    }
    return res;
  }).catch(() => caches.match(e.request, { ignoreSearch: e.request.mode === 'navigate' }))); // ?demo, ?game=… hors ligne
});

// Toucher une notification d'alerte de prix ouvre (ou remet au premier plan) l'appli
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((ws) =>
    (ws.length ? ws[0].focus() : self.clients.openWindow('./'))));
});
