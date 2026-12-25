// Service worker minimal : rend l'app installable, sans rien mettre en cache
// (les positions sont des données sensibles et doivent toujours être fraîches).
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
