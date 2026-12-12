const SW_VERSION='yash-beer-shop-shell-v7';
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

self.addEventListener('push',event=>{
 let payload={};
 try{payload=event.data?event.data.json():{}}catch{payload={body:event.data?.text()||'A beer sale was completed.'}}
 const title=String(payload.title||'YASH BEER SHOP · Beer sold');
 const options={
  body:String(payload.body||'A confirmed beer sale was recorded.'),
  icon:payload.icon||'/icons/icon-192.svg',
  badge:'/icons/icon-192.svg',
  image:payload.image||undefined,
  tag:payload.tag||('yash-beer-sale-'+Date.now()),
  renotify:false,
  requireInteraction:true,
  vibrate:[180,80,180],
  data:payload.data||{url:'/'}
 };
 event.waitUntil((async()=>{
  try{
   await self.registration.showNotification(title,options);
  }catch(error){
   // A missing or unsupported product image must never suppress the sale alert.
   const fallback={...options};
   delete fallback.image;
   delete fallback.icon;
   delete fallback.badge;
   await self.registration.showNotification(title,fallback);
  }
 })());
});

self.addEventListener('notificationclick',event=>{
 event.notification.close();
 const target=new URL(event.notification.data?.url||'/',self.location.origin).href;
 event.waitUntil((async()=>{
  const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
  for(const client of windows){
   if('focus' in client){await client.focus();if('navigate' in client)await client.navigate(target);return}
  }
  if(self.clients.openWindow)await self.clients.openWindow(target);
 })());
});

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
