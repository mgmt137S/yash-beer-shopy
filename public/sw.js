const SW_VERSION='yash-beer-shop-shell-v2';
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',event=>event.waitUntil((async()=>{const keys=await caches.keys();await Promise.all(keys.filter(k=>k.startsWith('yash-beer-shop-')&&k!==SW_VERSION).map(k=>caches.delete(k)));await self.clients.claim()})()));
// Deliberately do not cache navigation, API, auth, stock, price or sales responses.
// Transactions always require a live Supabase connection; no stale offline inventory is served.
