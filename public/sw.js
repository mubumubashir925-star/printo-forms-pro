// Clean-up service worker.
// Older versions of PrintoForms registered a caching service worker on some devices.
// This app no longer uses one (so updates always load fresh). If an old one is still
// installed on a phone/PC, this file replaces it, deletes its caches and unregisters itself.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    try { for (const k of await caches.keys()) await caches.delete(k); } catch (e) {}
    try { await self.registration.unregister(); } catch (e) {}
    try { for (const c of await self.clients.matchAll()) c.navigate(c.url); } catch (e) {}
  })());
});
