// Maschenwerk moved to its own address. This worker only cleans up the old copy and removes itself.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('maschenwerk-')) await caches.delete(k);
    await self.registration.unregister();
    for (const c of await self.clients.matchAll({ type: 'window' })) c.navigate('https://denisimu94-art.github.io/Maschenwerk/');
  })());
});
