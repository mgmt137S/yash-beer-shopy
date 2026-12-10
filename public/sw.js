const SW_VERSION='yash-beer-shop-shell-v5';
const APP_SHELL=['/','/index.html','/manifest.webmanifest'];

self.addEventListener('install',event=>event.waitUntil((async()=>{
 const cache=await caches.open(SW_VERSION);
 await cache.addAll(APP_SHELL);
 await self.skipWaiting();
})()));

self.addEventListener('activate',event=>event.waitUntil((async()=>{
 const keys=await caches.keys();
 await Promise.all(keys.filter(key=>key.startsWith('yash-beer-shop-')&&key!==SW_VERSION).map(key=>caches.delete(key)));
 await self.clients.claim();
})()));

self.addEventListener('fetch',event=>{
 const request=event.request;
 if(request.method!=='GET')return;
 const url=new URL(request.url);
 if(url.origin!==self.location.origin)return;

 if(request.mode==='navigate'){
  event.respondWith((async()=>{
   try{
    const response=await fetch(request);
    if(response.ok){const cache=await caches.open(SW_VERSION);cache.put('/index.html',response.clone())}
    return response;
   }catch{
    return (await caches.match('/index.html'))||(await caches.match('/'));
   }
  })());
  return;
 }

 const isAppAsset=url.pathname.startsWith('/assets/')
  ||url.pathname.startsWith('/icons/')
  ||url.pathname.startsWith('/products/')
  ||url.pathname==='/manifest.webmanifest';
 if(!isAppAsset)return;

 event.respondWith((async()=>{
  const cached=await caches.match(request);
  if(cached)return cached;
  const response=await fetch(request);
  if(response.ok){const cache=await caches.open(SW_VERSION);cache.put(request,response.clone())}
  return response;
 })());
});
