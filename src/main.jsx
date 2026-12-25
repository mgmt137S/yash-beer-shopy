import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createClient } from '@supabase/supabase-js';
import { LayoutDashboard, Beer, Package, Warehouse, ArrowLeftRight, ChartNoAxesCombined, Settings, LogOut, ScanBarcode, Plus, RefreshCw, AlertTriangle, CheckCircle2, XCircle, Wallet, TrendingUp, Boxes, Menu, X, CalendarDays, CircleDollarSign, ShieldCheck, LoaderCircle, FlaskConical, Bell, Eye, EyeOff } from 'lucide-react';
import './style.css';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './supabase-config.js';
import { createTimeoutFetch, withTimeout, describeConnectionError } from './startup-utils.js';
import { shopSnapshots } from './shop-snapshots.js';
import { offlineSales } from './offline-sales.js';
import { sortByGodownStock, getGodownLowStockCases, getCaseBreakdown } from './inventory-utils.js';
import { formatIndiaDateTime, formatIndiaHour, indiaTimestampFrom12Hour, isWithinSaleCancellationWindow } from './time-utils.js';
import { isConfirmedBarcodeSale, resolveSaleProduct } from './sale-utils.js';
import { decodeScannerPayload } from './scanner-utils.js';
import { pushSubscriptionMatchesKey } from './push-utils.js';

const supabase=SUPABASE_URL&&SUPABASE_PUBLISHABLE_KEY?createClient(SUPABASE_URL,SUPABASE_PUBLISHABLE_KEY,{auth:{autoRefreshToken:true,persistSession:true,detectSessionInUrl:true},global:{fetch:createTimeoutFetch(30000)}}):null;
let shopAuthRefreshInFlight=null;
async function getFreshShopSession(label='Shop session',forceRefresh=false,nowMs=Date.now()){
 const current=await withTimeout(supabase.auth.getSession(),12000,label+' check');
 if(current.error)throw current.error;
 let active=current.data.session;
 if(!active?.access_token)throw new Error('Your shop login is no longer active. Please sign in again.');
 const expiresAt=Number(active.expires_at||0)*1000;
 if(forceRefresh||(expiresAt&&expiresAt<=nowMs+5*60*1000)){
  if(!shopAuthRefreshInFlight){
   shopAuthRefreshInFlight=withTimeout(supabase.auth.refreshSession(),15000,label+' renewal').finally(()=>{shopAuthRefreshInFlight=null});
  }
  const renewed=await shopAuthRefreshInFlight;
  if(renewed.error||!renewed.data.session?.access_token){
   const latest=await supabase.auth.getSession().catch(()=>null);
   const recovered=latest?.data?.session;
   if(recovered?.access_token&&(!recovered.expires_at||recovered.expires_at*1000>Date.now()+15000))return recovered;
   throw renewed.error||new Error('Your shop login session could not be renewed. Please sign in again.');
  }
  active=renewed.data.session;
 }
 return active;
}
const money=n=>'₹'+Number(n||0).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
const indiaDateTimeLocal=()=>{const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date()).map(x=>[x.type,x.value]));return p.year+'-'+p.month+'-'+p.day+'T'+p.hour+':'+p.minute};
const dateTime=formatIndiaDateTime;

const relative=(v,now=Date.now())=>{const t=Date.parse(v);if(!Number.isFinite(t))return 'Time unavailable';const m=Math.max(0,Math.floor((now-t)/60000));return m<1?'Now':m<60?m+' min ago':m<1440?Math.floor(m/60)+' hour'+(Math.floor(m/60)===1?'':'s')+' ago':Math.floor(m/1440)+' days ago'};
const cases=getCaseBreakdown;
const stockState=(qty,low,reorder)=>qty===0?'Out of Stock':qty<=reorder?'Reorder':qty<=low?'Low Stock':'OK';
const groupProductsByBrand=rows=>{
 const groups=new Map();
 for(const product of rows||[]){
  const name=String(product.name||'').trim(),rawBrand=String(product.brand||'').trim();
  const brand=rawBrand&&rawBrand.toLowerCase()!==name.toLowerCase()?rawBrand:(name.replace(/\s+\d+\s*ml$/i,'').trim()||rawBrand||'Other');
  if(!groups.has(brand))groups.set(brand,[]);
  groups.get(brand).push(product);
 }
 return [...groups.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([brand,products])=>({
  brand,
  products:products.sort((a,b)=>Number(b.size_ml||0)-Number(a.size_ml||0)||String(a.name||'').localeCompare(String(b.name||'')))
 }));
};
const nav=[['Dashboard',LayoutDashboard],['Fridge Inventory',Package],['Godown Inventory',Warehouse],['Transfer Stock',ArrowLeftRight],['Reports',ChartNoAxesCombined],['Expenses',Wallet]];
const PLACEHOLDER_BARCODES=new Set(['1111111111','0000000000','2222222222','2222222232','3333333333']);
const isPlaceholderBarcode=value=>PLACEHOLDER_BARCODES.has(String(value||'').trim());
const RECENT_ACTION_TTL=24*60*60*1000;
const readRecentActions=key=>{try{const rows=JSON.parse(localStorage.getItem(key)||'[]');if(!Array.isArray(rows))return[];const valid=rows.filter(row=>row&&Number.isFinite(Number(row.at))&&Date.now()-Number(row.at)<RECENT_ACTION_TTL);if(valid.length!==rows.length)localStorage.setItem(key,JSON.stringify(valid));return valid}catch{return[]}};
const writeRecentActions=(key,rows)=>{try{localStorage.setItem(key,JSON.stringify(rows))}catch{}return rows};
const emptyBeerForm=()=>({id:null,name:'',barcode:'',case_capacity:'12',selling_price:'',purchase_cost:'',image_url:'',case_image_url:'',godown_low_stock:'0',fridge_low_stock:'0',fridge_reminder_enabled:true,initial_godown_quantity:'0',initial_fridge_quantity:'0'});
function App(){
 const [authMode,setAuthMode]=useState('login');
 const [dashboardMoneyHidden,setDashboardMoneyHidden]=useState(()=>typeof window==='undefined'?true:!window.matchMedia('(max-width: 720px)').matches);
 useEffect(()=>{const media=window.matchMedia('(max-width: 720px)');const sync=()=>setDashboardMoneyHidden(!media.matches);sync();media.addEventListener?.('change',sync);return()=>media.removeEventListener?.('change',sync)},[]);
 const [session,setSession]=useState(null),[profile,setProfile]=useState(null),[page,setPage]=useState('Dashboard'),[products,setProducts]=useState([]),[balances,setBalances]=useState([]),[sales,setSales]=useState([]),[items,setItems]=useState([]),[expenses,setExpenses]=useState([]),[scanner,setScanner]=useState(null),[setup,setSetup]=useState(null),[loading,setLoading]=useState(true),[authReady,setAuthReady]=useState(false),[authError,setAuthError]=useState(''),[syncStatus,setSyncStatus]=useState('CONNECTING'),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[email,setEmail]=useState(''),[password,setPassword]=useState(''),[search,setSearch]=useState(''),[mobileOpen,setMobileOpen]=useState(false);
 const [scanText,setScanText]=useState(''),[scanResult,setScanResult]=useState(null),[scanBusy,setScanBusy]=useState(false),[salePopup,setSalePopup]=useState(null),[reportDate,setReportDate]=useState(''),[reportMode,setReportMode]=useState('day'),[reportData,setReportData]=useState(null),[reportLoading,setReportLoading]=useState(false),[reportRefreshToken,setReportRefreshToken]=useState(0),[customStart,setCustomStart]=useState(''),[customEnd,setCustomEnd]=useState(''),[expenseForm,setExpenseForm]=useState({amount:'',category:'electricity',description:''}),[stockForm,setStockForm]=useState({product_id:'',cases:''}),[bulkTransfer,setBulkTransfer]=useState({}),[transferNotes,setTransferNotes]=useState(''),[opening,setOpening]=useState({}),[productEdit,setProductEdit]=useState(emptyBeerForm()),[beerImageFile,setBeerImageFile]=useState(null),[caseImageFile,setCaseImageFile]=useState(null),[adminProducts,setAdminProducts]=useState([]),[offlineMode,setOfflineMode]=useState(false),[isOnline,setIsOnline]=useState(typeof navigator==='undefined'?true:navigator.onLine),[health,setHealth]=useState(null),[fridgeSummary,setFridgeSummary]=useState(null),[dashboardSummary,setDashboardSummary]=useState(null),[serverNow,setServerNow]=useState(0),[fridgeOpening,setFridgeOpening]=useState({}),[fridgeComplimentary,setFridgeComplimentary]=useState('0'),[profitInput,setProfitInput]=useState(''),[profitPercentInput,setProfitPercentInput]=useState('0'),[manualSale,setManualSale]=useState({product_id:'',quantity:'1',unit:'unit',minutesAgo:'0'}),[complimentaryForm,setComplimentaryForm]=useState({product_id:'',quantity:'1'}),[scheduledAnalytics,setScheduledAnalytics]=useState([]),[analyticsLoading,setAnalyticsLoading]=useState(false),[pushStatus,setPushStatus]=useState('off'),[pushBusy,setPushBusy]=useState(false),[manageBeersOpen,setManageBeersOpen]=useState(false),[recentGodownAdds,setRecentGodownAdds]=useState(()=>readRecentActions('yash-beer-shop:recent-godown-adds')),[recentTransfers,setRecentTransfers]=useState(()=>readRecentActions('yash-beer-shop:recent-fridge-transfers')),[stockForecast,setStockForecast]=useState([]),[totalProfit,setTotalProfit]=useState(null),[grossProfitDisplay,setGrossProfitDisplay]=useState(null),[pendingOfflineSales,setPendingOfflineSales]=useState([]),[inAppSaleNotification,setInAppSaleNotification]=useState(null);
 const scanRef=useRef(null),scannerCaptureRef=useRef(null),scanBuffer=useRef(''),scanBufferStartedAtRef=useRef(0),scanTimer=useRef(null),salePopupTimer=useRef(null),salePopupExitTimer=useRef(null),scanProcessingRef=useRef(false),lastScanRef=useRef({code:'',at:0}),scanSequenceRef=useRef(Promise.resolve()),scannerRuntimeRef=useRef(null),serverClockRef=useRef({serverMs:0,clientMs:0}),lastProcessedScanAtRef=useRef(0),manualSaleInFlightRef=useRef(false),profileLoadedRef=useRef(false),refreshInFlight=useRef(null),refreshQueuedRef=useRef(false),optionalInFlight=useRef(false),authCheckInFlight=useRef(null),authEventSequence=useRef(0),complimentarySubmitRef=useRef(false),ownSaleIdsRef=useRef(new Set()),inAppSaleTimerRef=useRef(null),offlineSyncInFlightRef=useRef(false),lastTextEntryActivityAtRef=useRef(0),fieldScanCaptureRef=useRef({text:'',startedAt:0,lastAt:0,targets:[]});
 const admin=profile?.role==='super_admin';
 function syncServerClock(value){const serverMs=Date.parse(value);if(Number.isFinite(serverMs)){serverClockRef.current={serverMs,clientMs:Date.now()};setServerNow(serverMs)}}
 function sessionClockNow(){const clock=serverClockRef.current;return clock.serverMs>0?clock.serverMs+(Date.now()-clock.clientMs):Date.now()}
 useEffect(()=>{
  const pruneRecentActions=()=>{
   const now=Date.now();
   setRecentGodownAdds(rows=>{const next=rows.filter(row=>Number.isFinite(Number(row.at))&&now-Number(row.at)<RECENT_ACTION_TTL);if(next.length!==rows.length)writeRecentActions('yash-beer-shop:recent-godown-adds',next);return next});
   setRecentTransfers(rows=>{const next=rows.filter(row=>Number.isFinite(Number(row.at))&&now-Number(row.at)<RECENT_ACTION_TTL);if(next.length!==rows.length)writeRecentActions('yash-beer-shop:recent-fridge-transfers',next);return next});
  };
  const onVisible=()=>{if(document.visibilityState==='visible')pruneRecentActions()};
  const interval=window.setInterval(pruneRecentActions,60000);
  window.addEventListener('focus',pruneRecentActions);
  document.addEventListener('visibilitychange',onVisible);
  return()=>{window.clearInterval(interval);window.removeEventListener('focus',pruneRecentActions);document.removeEventListener('visibilitychange',onVisible)};
 },[]);
 const date=dashboardSummary?.business_date||(serverNow?new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date(serverNow)):''),estimatedServerNow=serverClockRef.current.serverMs>0?serverClockRef.current.serverMs+(Date.now()-serverClockRef.current.clientMs):(serverNow||Date.now());
 const say=(s)=>{setNotice(s);setTimeout(()=>setNotice(''),3500)};
 const fail=e=>setError(e?.message||String(e));
 const urlBase64ToUint8Array=value=>{const padding='='.repeat((4-value.length%4)%4);const base64=(value+padding).replace(/-/g,'+').replace(/_/g,'/');const raw=window.atob(base64);return Uint8Array.from([...raw].map(char=>char.charCodeAt(0)))};
async function getOrCreatePushSubscription(registration,publicKey){
 let subscription=await registration.pushManager.getSubscription();
 if(subscription&&!pushSubscriptionMatchesKey(subscription,publicKey)){
  const removed=await subscription.unsubscribe().catch(()=>false);
  if(!removed&&await registration.pushManager.getSubscription())throw new Error('This phone could not replace its old notification key. Re-enable phone alerts in Chrome site settings, then try again.');
  subscription=null;
 }
 if(!subscription)subscription=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:urlBase64ToUint8Array(publicKey)});
 return subscription;
}
 async function savePhoneSubscription(subscription){
  const serialized=subscription?.toJSON?.();
  if(!serialized?.endpoint||!serialized.keys?.p256dh||!serialized.keys?.auth)throw new Error('The browser did not return a complete push subscription.');
  const {error}=await supabase.rpc('register_shop_push_subscription',{p_endpoint:serialized.endpoint,p_p256dh:serialized.keys.p256dh,p_auth:serialized.keys.auth,p_device_label:String(navigator.userAgent||'Android device').slice(0,200)});
  if(error)throw error;
 }

 async function enablePhoneNotifications(){
  if(pushBusy)return;
  setPushBusy(true);
  try{
   if(!('Notification' in window)||!('serviceWorker' in navigator)||!('PushManager' in window))throw new Error('This browser does not support phone push notifications. Open YASH BEER SHOP in Chrome on Android.');
   if(!session?.user?.id)throw new Error('Please sign in before enabling phone notifications.');
   const vapidPublicKey=import.meta.env.VITE_VAPID_PUBLIC_KEY;
   if(!vapidPublicKey)throw new Error('Phone notification configuration is missing. Contact the app administrator.');
   if(Notification.permission==='denied'){setPushStatus('denied');throw new Error('Notifications are blocked for this site in Chrome settings. Allow notifications for beer-shopy.vercel.app, then try again.')}
   const permission=Notification.permission==='granted'?'granted':await Notification.requestPermission();
   if(permission!=='granted'){setPushStatus('off');throw new Error('Notification permission was not granted.')}
   const registration=await navigator.serviceWorker.register('/sw.js',{scope:'/'});
   await navigator.serviceWorker.ready;
   const subscription=await getOrCreatePushSubscription(registration,vapidPublicKey);
   const serialized=subscription.toJSON();
   if(!serialized.endpoint||!serialized.keys?.p256dh||!serialized.keys?.auth)throw new Error('The browser did not return a complete push subscription.');
   await savePhoneSubscription(subscription);
   setPushStatus('enabled');say('Phone notifications enabled on this device. You will receive a message after each confirmed beer sale.');
  }catch(e){fail(e);say(e?.message||'Could not enable phone notifications.')}
  finally{setPushBusy(false)}
 }
 async function showInAppSaleFallback(sale){
  if(!sale?.id||ownSaleIdsRef.current.has(sale.id))return;
  if(pushStatus==='enabled'&&typeof Notification!=='undefined'&&Notification.permission==='granted')return;
  try{
   const {data,error}=await supabase.rpc('get_sale_notification_details',{p_sale_id:sale.id});
   if(error||!data?.sale||!data?.items?.length)return;
   const first=data.items[0],product=first?.products||{};
   const quantity=data.items.reduce((sum,item)=>sum+Number(item.quantity||0),0);
   const amount=Number(data.sale.total_amount||0);
   setInAppSaleNotification({id:sale.id,name:product.name||'Beer sale completed',image:product.image_url||'',body:quantity+' bottle'+(quantity===1?'':'s')+' · ₹'+amount.toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2})});
   if(inAppSaleTimerRef.current)clearTimeout(inAppSaleTimerRef.current);
   inAppSaleTimerRef.current=setTimeout(()=>setInAppSaleNotification(null),8000);
  }catch(error){console.warn('In-app sale notification fallback failed',error)}
 }
 function markOwnSale(saleId){
  if(!saleId)return;
  const ids=ownSaleIdsRef.current;ids.add(saleId);
  while(ids.size>50)ids.delete(ids.values().next().value);
 }


 async function sendSalePushNotification(saleId){
  if(!saleId)return false;
  let result={};
  try{
   const activeSession=await getFreshShopSession('Phone alert session',false,sessionClockNow());
   let response=null,lastRequestError=null;
   for(let attempt=0;attempt<3;attempt++){
    try{
     response=await fetch('/api/notify-sale',{method:'POST',keepalive:true,headers:{'Content-Type':'application/json','Authorization':'Bearer '+activeSession.access_token},body:JSON.stringify({sale_id:saleId})});
     result=await response.json().catch(()=>({}));
     const retryable=[408,425,429,500,502,503,504].includes(response.status);
     if(response.ok||!retryable||attempt===2)break;
    }catch(requestError){
     lastRequestError=requestError;
     if(attempt===2)throw requestError;
    }
    await new Promise(resolve=>setTimeout(resolve,500*(attempt+1)));
   }
   if(!response)throw lastRequestError||new Error('The phone notification request could not be completed.');
   const total=Number(result.total??(Number(result.sent||0)+Number(result.failed||0)));
   const deliveryStatus=Number(result.sent||0)===total&&total>0?'sent':Number(result.sent||0)>0?'partial':'failed';
   if(!response.ok||deliveryStatus!=='sent'){
    const message=result.errors?.[0]?.message||result.message||result.error||'The push provider did not confirm delivery.';
    console.warn('Sale push notification failed',{saleId,...result});
    say('Sale saved. Phone alert '+deliveryStatus+': '+message);
    return false;
   }
   return true;
  }catch(notificationError){
   console.warn('Sale push notification request failed',{saleId,error:notificationError});
   say('Sale saved, but phone alert failed: '+(notificationError?.message||'Please use Test phone alert.'));
   return false;
  }
 }
 async function sendTestPhoneNotification(){
  if(pushBusy)return;
  setPushBusy(true);
  try{
   const activeSession=await getFreshShopSession('Phone test session',false,sessionClockNow());
   const response=await fetch('/api/notify-sale',{method:'POST',keepalive:true,headers:{'Content-Type':'application/json','Authorization':'Bearer '+activeSession.access_token},body:JSON.stringify({test:true})});
   const result=await response.json().catch(()=>({}));
   if(!response.ok||!result.sent)throw new Error(result.errors?.[0]?.message||result.message||result.error||'Push provider did not confirm delivery.');
   const total=Number(result.total??(Number(result.sent||0)+Number(result.failed||0)));
   if(Number(result.failed||0)>0){
    say('Test push accepted by '+result.sent+'/'+total+' shop devices; '+result.failed+' failed. '+(result.errors?.[0]?.message||'Check the affected phone subscription.'));
   }else{
    say('Test push accepted for all '+result.sent+' registered shop device(s). Check each phone notification shade.');
   }
  }catch(e){fail(e);say('Test notification failed: '+(e?.message||'Unknown error'))}
  finally{setPushBusy(false)}
 }
  const showScanPopup=payload=>{clearTimeout(salePopupTimer.current);clearTimeout(salePopupExitTimer.current);setSalePopup({...payload,closing:false});salePopupTimer.current=setTimeout(()=>{setSalePopup(current=>current?{...current,closing:true}:null);salePopupExitTimer.current=setTimeout(()=>setSalePopup(null),350)},payload.kind==='success'?1250:2800)};
  const closeScanPopup=()=>{clearTimeout(salePopupTimer.current);clearTimeout(salePopupExitTimer.current);setSalePopup(current=>current?{...current,closing:true}:null);salePopupExitTimer.current=setTimeout(()=>setSalePopup(null),220)};
  useEffect(()=>()=>{clearTimeout(salePopupTimer.current);clearTimeout(salePopupExitTimer.current)},[]);
  const createScanId=()=>{try{if(globalThis.crypto?.randomUUID)return globalThis.crypto.randomUUID();if(globalThis.crypto?.getRandomValues){const bytes=new Uint8Array(16);globalThis.crypto.getRandomValues(bytes);bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;return [...bytes].map((v,i)=>`${v.toString(16).padStart(2,'0')}${[3,5,7,9].includes(i)?'-':''}`).join('')}}catch{}return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const r=Math.random()*16|0;return (c==='x'?r:(r&3|8)).toString(16)})};
 async function restoreOfflineSnapshot(userId=null){
  try{
   const cached=await shopSnapshots.readSnapshot();
   if(!cached?.profile||(userId&&cached.profile.id!==userId))return false;
   setProducts(cached.products||[]);setAdminProducts(cached.adminProducts||cached.products||[]);
   setBalances(cached.balances||[]);setSales(cached.sales||[]);setItems(cached.items||[]);
   setExpenses(cached.expenses||[]);setSetup(cached.setup||null);setProfile(cached.profile);
   const options=await shopSnapshots.readOptions();
   if(options){
    if(options.scanner!==undefined)setScanner(options.scanner);
    if(options.fridgeSummary!==undefined)setFridgeSummary(options.fridgeSummary);
    if(options.totalProfit!==undefined){setTotalProfit(Number(options.totalProfit||0));setProfitInput(String(Number(options.totalProfit||0)))}
    if(options.grossProfitDisplay!==undefined){setGrossProfitDisplay(options.grossProfitDisplay);setProfitPercentInput(String(options.grossProfitDisplay?.adjustment_percent??0))}
    if(Array.isArray(options.stockForecast))setStockForecast(options.stockForecast);
    if(options.serverNow)syncServerClock(options.serverNow)
    if(options.dashboardSummary)setDashboardSummary(options.dashboardSummary);
   }
   profileLoadedRef.current=true;setOfflineMode(true);
   setIsOnline(typeof navigator==='undefined'?false:navigator.onLine);setLoading(false);return true;
  }catch(cacheError){console.warn('Offline shop snapshot could not be restored',cacheError);return false}
 }
 const refresh=useCallback(async()=>{
  if(!supabase||!session)return false;
  if(refreshInFlight.current){refreshQueuedRef.current=true;return refreshInFlight.current;}
  const task=(async()=>{
   if(!profileLoadedRef.current)setLoading(true);
   setError('');
   try{
    await getFreshShopSession('Dashboard session',false,sessionClockNow());
    if(typeof navigator!=='undefined'&&!navigator.onLine){
     if(await restoreOfflineSnapshot(session.user.id))return true;
     throw new Error('No internet connection and no saved shop data is available on this device yet.');
    }
    const [p,b,s,e,st,pr,ds]=await withTimeout(Promise.all([
     supabase.from('products').select('*').eq('is_active',true).order('brand').order('size_ml'),
     supabase.from('inventory_balances').select('*'),
     supabase.from('sales').select('*').order('recorded_at',{ascending:false,nullsFirst:false}).order('created_at',{ascending:false}).limit(150),
     supabase.from('expenses').select('*').order('expense_date',{ascending:false}).limit(500),
     supabase.from('system_setup').select('*').eq('id',true).maybeSingle(),
     supabase.from('profiles').select('*').eq('id',session.user.id).single(),
     supabase.rpc('get_dashboard_summary')
    ]),35000,'Essential shop data');
    for(const x of [p,b,s,e,st,pr,ds])if(x.error)throw x.error;
    if(!pr.data)throw new Error('Your staff profile could not be found. Please sign in again.');
    // sale_items is a growing ledger. Fetching it without a sale_id filter hits
    // PostgREST's 1,000-row cap and returns only the oldest items, leaving the
    // newest dashboard sales without matching product names/images.
    const recentSaleIds=(s.data||[]).map(row=>row.id).filter(Boolean);
    const si=recentSaleIds.length
     ? await withTimeout(supabase.from('sale_items')
       .select('id,sale_id,product_id,quantity,product:products!sale_items_product_id_fkey(id,name,image_url)')
       .in('sale_id',recentSaleIds),20000,'Latest sale product details')
     : {data:[],error:null};
    if(si.error)throw si.error;
    const activeProducts=p.data||[];
    let allCatalogue=activeProducts;
    if(pr.data.role==='super_admin'){
     const allResult=await supabase.from('products').select('*').order('brand').order('size_ml');
     if(!allResult.error)allCatalogue=allResult.data||activeProducts;
    }else setAdminProducts([]);
    setProducts(activeProducts);setAdminProducts(allCatalogue);setBalances(b.data||[]);setSales(s.data||[]);setItems(si.data||[]);setExpenses(e.data||[]);setSetup(st.data);setProfile(pr.data);setDashboardSummary(ds.data||null);setIsOnline(typeof navigator==='undefined'?true:navigator.onLine);setSyncStatus(current=>current==='SERVER_UNAVAILABLE'?'CONNECTING':current);if(ds.data?.server_time)syncServerClock(ds.data.server_time);shopSnapshots.saveOptions({dashboardSummary:ds.data,serverNow:ds.data?.server_time||null}).catch(cacheError=>console.warn('Dashboard snapshot was not saved',cacheError));profileLoadedRef.current=true;setOfflineMode(false);
    shopSnapshots.saveSnapshot({profile:pr.data,products:activeProducts,adminProducts:allCatalogue,balances:b.data||[],sales:s.data||[],items:si.data||[],expenses:e.data||[],setup:st.data}).catch(cacheError=>console.warn('Shop offline snapshot was not saved',cacheError));
    if(!optionalInFlight.current){
     optionalInFlight.current=true;
     (async()=>{
      try{
       const optional=await Promise.allSettled([
        supabase.from('scanner_settings').select('*').eq('id',true).maybeSingle(),
        supabase.rpc('get_fridge_stock_summary'),
        supabase.rpc('get_total_profit'),
        supabase.rpc('get_gross_profit_display'),
        supabase.rpc('get_stock_coverage_forecast')
       ]);
       const optionalFailures=[];
       const readOptional=(result,label)=>{
        if(result.status!=='fulfilled'){optionalFailures.push(label);return undefined}
        if(result.value?.error){optionalFailures.push(label);return undefined}
        return result.value.data;
       };
       const scannerData=readOptional(optional[0],'scanner settings');
       const fridgeData=readOptional(optional[1],'fridge summary');
       const profitData=readOptional(optional[2],'total profit');
       const grossProfitData=readOptional(optional[3],'gross profit display');
       const forecastData=readOptional(optional[4],'stock coverage forecast');
       
       if(scannerData!==undefined)setScanner(scannerData);
       if(fridgeData!==undefined)setFridgeSummary(fridgeData)
       if(profitData!==undefined){setTotalProfit(Number(profitData||0));setProfitInput(String(Number(profitData||0)))}
       if(grossProfitData!==undefined){setGrossProfitDisplay(grossProfitData);setProfitPercentInput(String(grossProfitData?.adjustment_percent??0))}
       if(Array.isArray(forecastData))setStockForecast(forecastData);
       
       shopSnapshots.saveOptions({scanner:scannerData,fridgeSummary:fridgeData,totalProfit:profitData===undefined?undefined:Number(profitData||0),grossProfitDisplay:grossProfitData,stockForecast:forecastData,dashboardSummary:ds.data,serverNow:ds.data?.server_time||null}).catch(cacheError=>console.warn('Optional offline data was not saved',cacheError));
       if(optionalFailures.length)setError('Some optional data is temporarily unavailable ('+optionalFailures.join(', ')+'). Refresh to retry; core shop data is loaded.');
      }catch(optionalError){setError('Optional shop panels could not be refreshed. Core shop data is still available. '+describeConnectionError(optionalError))}
      finally{optionalInFlight.current=false}
     })();
    }
    return true;
   }catch(e){
    if(typeof navigator!=='undefined'&&!navigator.onLine&&await restoreOfflineSnapshot(session.user.id))return true;
    setOfflineMode(false);
    setIsOnline(typeof navigator==='undefined'?true:navigator.onLine);
    setSyncStatus(typeof navigator!=='undefined'&&!navigator.onLine?'OFFLINE':'SERVER_UNAVAILABLE');
    setError(typeof navigator!=='undefined'&&!navigator.onLine?describeConnectionError(e):'Shop server is temporarily unavailable. Your internet connection is active; the app will retry automatically. '+(e?.message||''));return false;
   }finally{setLoading(false);refreshInFlight.current=null;if(refreshQueuedRef.current){refreshQueuedRef.current=false;if(typeof navigator==='undefined'||navigator.onLine)Promise.resolve().then(()=>refresh())}}
  })();
  refreshInFlight.current=task;return task;
 },[session?.user?.id]);
 const retryAuth=useCallback(async()=>{
  if(!supabase){setAuthReady(true);return false}
  if(authCheckInFlight.current)return authCheckInFlight.current;
  const task=(async()=>{
   setAuthReady(false);setAuthError('');
   const eventVersion=authEventSequence.current;
   try{
    const result=await withTimeout(supabase.auth.getSession(),25000,'Authentication check');
    if(result.error)throw result.error;
    let nextSession=result.data.session;
    if(nextSession?.expires_at&&nextSession.expires_at*1000<=sessionClockNow()+90000)nextSession=await getFreshShopSession('Login session',false,sessionClockNow());
    if(authEventSequence.current===eventVersion)setSession(nextSession);
    setAuthError('');setOfflineMode(false);return true;
   }catch(e){
    if(typeof navigator!=='undefined'&&!navigator.onLine&&await restoreOfflineSnapshot()){setAuthError('');return false}
    setAuthError(describeConnectionError(e));return false;
   }finally{setAuthReady(true);authCheckInFlight.current=null}
  })();
  authCheckInFlight.current=task;return task;
 },[]);
 useEffect(()=>{
  if(!supabase){setLoading(false);setAuthReady(true);return}
  const {data:{subscription}}=supabase.auth.onAuthStateChange((_event,nextSession)=>{
   authEventSequence.current+=1;
   setSession(nextSession);
   setAuthReady(true);
   setAuthError('');
  });
  retryAuth();
  return()=>subscription.unsubscribe();
 },[retryAuth]);
 useEffect(()=>{
  if(session){profileLoadedRef.current=false;setProfile(null);setOfflineMode(false);refresh()}
  else if(!offlineMode){profileLoadedRef.current=false;setProfile(null);setLoading(false)}
 },[session?.user?.id,refresh]);
 useEffect(()=>{
  if(!session?.user?.id)return;
  let active=true,checking=false;
  const maintainShopSession=async()=>{
   if(!active||checking||!navigator.onLine||document.visibilityState==='hidden')return;
   checking=true;
   try{
    const fresh=await getFreshShopSession('Shop session keepalive',false,sessionClockNow());
    if(active&&fresh?.access_token){
     const current=await supabase.auth.getSession().catch(()=>null);
     if(current?.data?.session?.access_token!==fresh.access_token)setSession(fresh);
    }
   }catch(sessionError){
    console.warn('Shop session keepalive failed; the next scanner request will attempt recovery',sessionError);
   }finally{checking=false}
  };
  maintainShopSession();
  const timer=window.setInterval(maintainShopSession,120000);
  const onVisible=()=>{if(document.visibilityState==='visible')maintainShopSession()};
  window.addEventListener('focus',onVisible);
  document.addEventListener('visibilitychange',onVisible);
  window.addEventListener('online',onVisible);
  return()=>{active=false;clearInterval(timer);window.removeEventListener('focus',onVisible);document.removeEventListener('visibilitychange',onVisible);window.removeEventListener('online',onVisible)};
 },[session?.user?.id]);

 useEffect(()=>{
  let active=true,syncing=false,lastSavedEndpoint='',lastSavedKey='',lastSavedAt=0;
  if(!session){setPushStatus('off');return()=>{active=false}}
  if(!('Notification' in window)||!('serviceWorker' in navigator)||!('PushManager' in window)){setPushStatus('unsupported');return()=>{active=false}}
  if(Notification.permission==='denied'){setPushStatus('denied');return()=>{active=false}}
  const syncRegisteredSubscription=async(forceSave=false)=>{
   if(!active||syncing||Notification.permission!=='granted'||!navigator.onLine)return;
   syncing=true;
   try{
    const vapidPublicKey=import.meta.env.VITE_VAPID_PUBLIC_KEY;
    if(!vapidPublicKey)throw new Error('Phone notification configuration is missing.');
    const registration=await navigator.serviceWorker.register('/sw.js',{scope:'/'});
    await navigator.serviceWorker.ready;
    const existing=await getOrCreatePushSubscription(registration,vapidPublicKey);
    if(!active)return;
    const endpoint=existing?.endpoint||'';
    if(!endpoint)throw new Error('The browser push subscription has no endpoint.');
    const needsSave=forceSave||endpoint!==lastSavedEndpoint||vapidPublicKey!==lastSavedKey||Date.now()-lastSavedAt>=5*60*1000;
    if(needsSave){
     await savePhoneSubscription(existing);
     lastSavedEndpoint=endpoint;
     lastSavedKey=vapidPublicKey;
     lastSavedAt=Date.now();
    }
    if(active)setPushStatus('enabled');
   }catch(syncError){
    console.warn('Existing phone push subscription could not be synchronized; automatic retry will continue',syncError);
    if(active)setPushStatus('off');
   }finally{syncing=false}
  };
  syncRegisteredSubscription(true);
  const onVisible=()=>{if(document.visibilityState==='visible')syncRegisteredSubscription(true)};
  const onOnline=()=>syncRegisteredSubscription(true);
  const interval=window.setInterval(()=>syncRegisteredSubscription(false),60000);
  window.addEventListener('focus',onVisible);
  window.addEventListener('online',onOnline);
  document.addEventListener('visibilitychange',onVisible);
  return()=>{active=false;window.clearInterval(interval);window.removeEventListener('focus',onVisible);window.removeEventListener('online',onOnline);document.removeEventListener('visibilitychange',onVisible)};
 },[session?.user?.id]);
 useEffect(()=>{
  const handleOffline=()=>{setIsOnline(false);setSyncStatus('OFFLINE')};
  const handleOnline=()=>{setIsOnline(true);if(session){refresh().catch(()=>{})}else retryAuth()};
  window.addEventListener('offline',handleOffline);
  window.addEventListener('online',handleOnline);
  return()=>{window.removeEventListener('offline',handleOffline);window.removeEventListener('online',handleOnline)};
 },[session?.user?.id,refresh,retryAuth]);
 useEffect(()=>{
  if(!session)return;
  let active=true,currentChannel=null,retryTimer=null,retryAttempt=0,reconnecting=false,refreshTimer=null;
  const scheduleRefresh=()=>{if(refreshTimer)clearTimeout(refreshTimer);refreshTimer=setTimeout(()=>{refreshTimer=null;if(active)refresh()},500)};
  const scheduleReconnect=()=>{
   if(!active||retryTimer)return;
   setSyncStatus('RECONNECTING');
   const delay=Math.min(30000,1000*Math.pow(2,Math.min(retryAttempt++,5)));
   retryTimer=setTimeout(async()=>{
    retryTimer=null;
    if(!active||reconnecting)return;
    reconnecting=true;
    const old=currentChannel;currentChannel=null;
    if(old){try{await supabase.removeChannel(old)}catch(e){console.warn('Live channel cleanup failed',e)}}
    reconnecting=false;
    if(active)connect();
   },delay);
  };
  const connect=()=>{
   if(!active||currentChannel)return;
   const channel=supabase.channel('shop-live')
    .on('postgres_changes',{event:'*',schema:'public',table:'sales'},payload=>{scheduleRefresh();const sale=payload?.new;const isOwnSale=payload?.eventType==='INSERT'&&sale?.id&&ownSaleIdsRef.current.has(sale.id);if(payload?.eventType==='UPDATE'||(payload?.eventType==='INSERT'&&!isOwnSale))setReportRefreshToken(v=>v+1);if(payload?.eventType==='INSERT'&&sale?.status==='completed'&&!isOwnSale)window.setTimeout(()=>showInAppSaleFallback(sale),450)})
    .on('postgres_changes',{event:'*',schema:'public',table:'sale_items'},scheduleRefresh)
    .on('postgres_changes',{event:'*',schema:'public',table:'inventory_balances'},scheduleRefresh)
    .on('postgres_changes',{event:'*',schema:'public',table:'expenses'},scheduleRefresh)
    .on('postgres_changes',{event:'*',schema:'public',table:'stock_movements'},scheduleRefresh)
    .on('postgres_changes',{event:'*',schema:'public',table:'fridge_settings'},scheduleRefresh)
    .on('postgres_changes',{event:'*',schema:'public',table:'products'},scheduleRefresh);
   currentChannel=channel;
   channel.subscribe(status=>{
    if(!active)return;
    setSyncStatus(status);
    if(status==='SUBSCRIBED'){retryAttempt=0;if(retryTimer){clearTimeout(retryTimer);retryTimer=null}}
    else if(['CHANNEL_ERROR','TIMED_OUT','CLOSED'].includes(status))scheduleReconnect();
   });
  };
  connect();
  const onOnline=()=>{if(active)scheduleReconnect()};
  const onFocus=()=>{if(document.visibilityState==='visible'){refresh();if(retryTimer)scheduleReconnect()}};
  window.addEventListener('online',onOnline);
  window.addEventListener('focus',onFocus);
  return()=>{
   active=false;if(retryTimer)clearTimeout(retryTimer);if(refreshTimer)clearTimeout(refreshTimer);
   window.removeEventListener('online',onOnline);window.removeEventListener('focus',onFocus);
   if(currentChannel)supabase.removeChannel(currentChannel);
  };
 },[session?.user?.id,refresh]);
 useEffect(()=>{
  if(!session)return;
  const tick=()=>setServerNow(v=>v>0?v+1000:v);
  const id=setInterval(tick,1000);
  const dataRefresh=setInterval(()=>{if(document.visibilityState==='visible'&&navigator.onLine)refresh()},900000);
  const refreshIfActive=()=>{if(document.visibilityState==='visible'&&navigator.onLine)refresh()};
  document.addEventListener('visibilitychange',refreshIfActive);
  return()=>{clearInterval(id);clearInterval(dataRefresh);document.removeEventListener('visibilitychange',refreshIfActive)};
 },[session?.user?.id,refresh]);
 useEffect(()=>{
  if(!session||!scanner?.enabled||typeof navigator==='undefined'||!navigator.wakeLock)return;
  let active=true,screenLock=null,requesting=false;
  const release=async()=>{const current=screenLock;screenLock=null;if(current?.release)await current.release().catch(()=>{})};
  const acquire=async()=>{
   if(!active||document.visibilityState!=='visible'||screenLock||requesting)return;
   requesting=true;
   try{
    screenLock=await navigator.wakeLock.request('screen');
    screenLock.addEventListener('release',()=>{screenLock=null;if(active&&document.visibilityState==='visible')acquire()},{once:true});
   }catch(wakeError){console.info('Screen wake lock is unavailable; browser and OS power settings still apply',wakeError?.name||'unsupported')}
   finally{requesting=false}
  };
  const onVisibility=()=>{if(document.visibilityState==='visible')acquire();else release()};
  acquire();
  document.addEventListener('visibilitychange',onVisibility);
  return()=>{active=false;document.removeEventListener('visibilitychange',onVisibility);release()};
 },[session?.user?.id,scanner?.enabled]);
 useEffect(()=>()=>{if(inAppSaleTimerRef.current)clearTimeout(inAppSaleTimerRef.current)},[]);
 useEffect(()=>{
  const prune=()=>{
   setRecentGodownAdds(rows=>writeRecentActions('yash-beer-shop:recent-godown-adds',rows.filter(row=>Date.now()-Number(row.at)<RECENT_ACTION_TTL)));
   setRecentTransfers(rows=>writeRecentActions('yash-beer-shop:recent-fridge-transfers',rows.filter(row=>Date.now()-Number(row.at)<RECENT_ACTION_TTL)));
  };
  prune();
  const timer=setInterval(prune,60000);
  return()=>clearInterval(timer);
 },[]);
 useEffect(()=>{if(page!=='Admin Panel'||!admin)return;supabase.rpc('get_system_health').then(({data,error})=>{if(error)fail(error);else setHealth(data)})},[page,admin]);
 
 useEffect(()=>{if(page!=='Admin Panel'||!admin||!session)return;let active=true;setAnalyticsLoading(true);supabase.rpc('get_recent_analytics_snapshots',{p_days:14}).then(({data,error})=>{if(!active)return;if(error){fail(error);return;}setScheduledAnalytics(Array.isArray(data)?data:[])}).finally(()=>{if(active)setAnalyticsLoading(false)});return()=>{active=false}},[page,admin,session]);
 useEffect(()=>{if(page!=='Reports'||!session||!reportDate){setReportLoading(false);return}const [year,month,dayOfMonth]=reportDate.split('-').map(Number);const d=new Date(Date.UTC(year,month-1,dayOfMonth));const isoDate=value=>value.toISOString().slice(0,10);let start=reportDate,end=reportDate;if(reportMode==='week'){const day=(d.getUTCDay()+6)%7;d.setUTCDate(d.getUTCDate()-day);start=isoDate(d);const z=new Date(d);z.setUTCDate(z.getUTCDate()+6);end=isoDate(z)}else if(reportMode==='month'){start=reportDate.slice(0,7)+'-01';const z=new Date(Date.UTC(year,month,0));end=isoDate(z)}else if(reportMode==='year'){start=reportDate.slice(0,4)+'-01-01';end=reportDate.slice(0,4)+'-12-31'}else if(reportMode==='custom'){start=customStart;end=customEnd}if(!start||!end||end<start){setReportData(null);setReportLoading(false);return}let active=true;setReportData(null);setReportLoading(true);supabase.rpc('get_business_report',{p_start_date:start,p_end_date:end}).then(({data,error})=>{if(!active)return;if(error){fail(error);setReportData(null)}else setReportData(data)}).catch(error=>{if(active){fail(error);setReportData(null)}}).finally(()=>{if(active)setReportLoading(false)});return()=>{active=false}},[page,reportDate,reportMode,customStart,customEnd,session,reportRefreshToken]);
 const bal=(id,loc)=>Math.max(0,(balances.find(x=>x.product_id===id&&x.location===loc)?.quantity||0)-(loc==='fridge'?pendingOfflineSales.filter(x=>(!x.status||x.status==='pending'||x.status==='cancel-requested')&&x.product_id===id&&x.data_epoch===setup?.data_epoch).reduce((sum,x)=>sum+Number(x.quantity||1),0):0));
 const todaySales=sales.filter(s=>s.status==='completed'&&todayDate(s.created_at)===date),todayItems=items.filter(i=>todaySales.some(s=>s.id===i.sale_id));
 const total=dashboardSummary?Number(dashboardSummary.sales||0):todaySales.reduce((a,s)=>a+Number(s.total_amount),0),cost=dashboardSummary?Number(dashboardSummary.cost_of_goods_sold||0):todaySales.reduce((a,s)=>a+Number(s.total_cost),0),gross=dashboardSummary?Number(dashboardSummary.gross_profit||0):total-cost;
 const expenseTotal=dashboardSummary?Number(dashboardSummary.expenses||0):expenses.filter(e=>e.expense_date===date).reduce((a,e)=>a+Number(e.amount),0);
 const units=dashboardSummary?Number(dashboardSummary.units||0):todayItems.reduce((a,i)=>a+Number(i.quantity),0),transactionCount=dashboardSummary?Number(dashboardSummary.transactions||0):todaySales.length;
 const lowGodown=getGodownLowStockCases(products,balances);
 const godownStockTotals=products.filter(p=>p.is_active!==false).reduce((totals,p)=>{const quantity=Math.max(0,Number(bal(p.id,'godown'))||0);const productCases=cases(quantity,Math.max(1,Number(p.case_capacity)||1));totals.totalCases+=productCases.cases;totals.totalLooseUnits+=productCases.loose;totals.totalUnits+=quantity;totals.sellingPotential+=quantity*Number(p.selling_price||0);totals.purchaseValue+=quantity*Number(p.purchase_cost||0);return totals},{totalCases:0,totalLooseUnits:0,totalUnits:0,sellingPotential:0,purchaseValue:0});
 const fridgeStockTotals=products.filter(p=>p.is_active!==false).reduce((totals,p)=>{const quantity=Math.max(0,Number(bal(p.id,'fridge'))||0);const productCases=cases(quantity,Math.max(1,Number(p.case_capacity)||1));totals.totalCases+=productCases.cases;totals.totalLooseUnits+=productCases.loose;totals.totalUnits+=quantity;if(quantity>=1&&stockState(quantity,p.fridge_low_stock,p.fridge_reorder_stock)!=='OK')totals.lowStock+=1;return totals},{totalCases:0,totalLooseUnits:0,totalUnits:0,lowStock:0});
 const businessClock=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(serverNow)).split(':').map(Number);
 const businessMinutes=businessClock[0]*60+businessClock[1];
 const showEveningFridgeReminder=businessMinutes>=1230&&businessMinutes<1320;
  const fridgeLowItems=products.filter(p=>p.fridge_reminder_enabled===true&&Number(p.fridge_low_stock)>=0&&bal(p.id,'fridge')<=Number(p.fridge_low_stock)).map(p=>({...p,fridge_add_quantity:Math.max(1,Number(p.fridge_low_stock)-bal(p.id,'fridge'))}));
 const filtered=products.filter(p=>(p.name+' '+p.barcode).toLowerCase().includes(search.toLowerCase()));
 const fridgeVisibleProducts=filtered.filter(p=>p.is_active!==false&&bal(p.id,'fridge')>=1);
 const godownVisibleProducts=sortByGodownStock(filtered.filter(p=>p.is_active!==false&&bal(p.id,'godown')>=1),balances);
 const fridgeProductGroups=groupProductsByBrand(fridgeVisibleProducts);
 const godownProductGroups=groupProductsByBrand(godownVisibleProducts);
 const invoke=async(name,args)=>{const {data,error}=await supabase.rpc(name,args);if(error)throw error;return data};
 function logScannerCapture(raw,source,elapsedMs=0){
  if(!navigator.onLine)return;
  const latest=scannerRuntimeRef.current,decoded=decodeScannerPayload(raw,latest?.products||[],latest?.scanner?.prefix||'');
  const code=decoded.kind==='matched'?decoded.barcodes?.[0]:decoded.code;
  const product=latest?.products?.find(item=>item.barcode===code);
  invoke('log_scanner_diagnostic',{p_event_type:'scanner_input_captured',p_barcode:String(raw||'').slice(0,64),p_product_id:product?.id||null,p_details:{source,elapsed_ms:Math.max(0,Math.round(Number(elapsedMs)||0)),payload_length:String(raw||'').length,page:latest?.page||'unknown',decode_kind:decoded.kind}}).catch(error=>console.warn('Scanner capture diagnostic failed',error));
 }
 async function login(e){e.preventDefault();setBusy(true);setError('');try{if(authMode==='signup'){const {data,error}=await supabase.auth.signUp({email:email.trim(),password,options:{emailRedirectTo:window.location.origin}});if(error)throw error;if(data.session){say('Account created and signed in.')}else{setNotice('Account request accepted. Please check your email for verification before signing in.')}}else{const {error}=await supabase.auth.signInWithPassword({email:email.trim(),password});if(error)throw error;}}catch(e){fail(e)}finally{setBusy(false)}}
 async function logout(){await shopSnapshots.saveSnapshot(null).catch(()=>{});setOfflineMode(false);await supabase.auth.signOut({scope:'local'});setSession(null)}
 function todayDate(v){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date(v))}
 useEffect(()=>{const businessDate=dashboardSummary?.business_date;if(!businessDate)return;setReportDate(v=>v||businessDate);setCustomStart(v=>v||businessDate);setCustomEnd(v=>v||businessDate)},[dashboardSummary?.business_date]);
  const canCancelSale=s=>s.status!=='cancelled'&&isWithinSaleCancellationWindow(s.scanned_at||s.recorded_at||s.created_at,serverNow);
  async function cancelSale(saleId){setBusy(true);try{const result=await invoke('cancel_sale',{p_sale_id:saleId});say(result?.duplicate?'Sale was already cancelled':'Sale cancelled · Fridge stock and profit reversed');await refresh()}catch(e){fail(e)}finally{setBusy(false)}}

  async function submitManualSale(e){e.preventDefault();if(manualSaleInFlightRef.current)return;manualSaleInFlightRef.current=true;setBusy(true);try{const p=products.find(x=>x.id===manualSale.product_id);const count=Number(manualSale.quantity);if(!p)throw new Error('Select a beer');if(!Number.isInteger(count)||count<1)throw new Error('Enter a whole quantity above zero');const unitMultiplier=manualSale.unit==='case'?Number(p.case_capacity):1;const quantity=count*unitMultiplier;if(!Number.isSafeInteger(quantity)||quantity<1)throw new Error('Invalid sale quantity');const minutesAgo=Number(manualSale.minutesAgo);if(!Number.isInteger(minutesAgo)||minutesAgo<0||minutesAgo>180)throw new Error('Choose a time within the last 3 hours');const p_sold_at=new Date(estimatedServerNow-minutesAgo*60000).toISOString();const result=await invoke('record_manual_sale_at_hour',{p_product_id:p.id,p_quantity:quantity,p_sold_at,p_idempotency_key:createScanId(),p_data_epoch:setup?.data_epoch});if(!result?.sale_id||result.status!=='completed')throw new Error('The server did not confirm a completed sale. Please refresh before retrying.');markOwnSale(result.sale_id);showScanPopup({kind:'success',ok:true,heading:'Sale Completed Successfully',product:p,amount:Number(result.amount??0),quantity,saleId:result.sale_id,transactionAt:p_sold_at,message:'Sale saved. Fridge stock, sales, profit and reports were updated.'});sendSalePushNotification(result.sale_id);say('Manual sale recorded');setManualSale(v=>({...v,quantity:'1',unit:'unit',minutesAgo:'0'}));await refresh();setReportRefreshToken(v=>v+1)}catch(e){fail(e)}finally{manualSaleInFlightRef.current=false;setBusy(false)}}
 async function processSingleBarcode(code,raw,diagnostic=true,manual=false){
  const product=products.find(p=>p.barcode===code),placeholderBarcode=!!product?.barcode_is_placeholder;
  setScanResult({ok:!!product&&!placeholderBarcode,raw,code,product:product||null,message:placeholderBarcode?'Placeholder barcode · not valid for sales':product?'Product recognized':'Barcode not recognized'});
  if(diagnostic){if(navigator.onLine)invoke('log_scanner_diagnostic',{p_event_type:placeholderBarcode?'placeholder_barcode':product?'diagnostic_success':'unknown_barcode',p_barcode:code,p_product_id:product?.id||null,p_details:{source:'scanner_test'}}).catch(()=>{});return}
  if(placeholderBarcode){showScanPopup({kind:'failed',ok:false,heading:'PLACEHOLDER BARCODE',product,message:'This temporary barcode cannot be used for sales. Replace it with the verified manufacturer barcode in Admin Panel.'});say('Placeholder barcode blocked. No sale was recorded.');return}
  if(!manual&&!scanner?.enabled){say('Barcode scanner is disabled');return}
  if(!product){showScanPopup({kind:'failed',ok:false,heading:'Sale Could Not Be Completed',message:'Barcode not recognized in the current product catalogue'});if(navigator.onLine)invoke('log_scanner_diagnostic',{p_event_type:'unknown_barcode',p_barcode:code,p_product_id:null,p_details:{source:'sales_scanner'}}).catch(()=>{});return}
  if(!session){showScanPopup({kind:'failed',ok:false,heading:'LOGIN REQUIRED',product,message:'Sign in before recording a sale.'});return}
  const scanNow=globalThis.performance?.now?.()??Date.now(),duplicateWindow=Math.max(0,Number(scanner?.duplicate_window_ms??350));
  if(!navigator.onLine||offlineMode){
   const epoch=setup?.data_epoch;
   if(!epoch){showScanPopup({kind:'failed',ok:false,heading:'OFFLINE SALE UNAVAILABLE',product,message:'Shop data is not ready on this device. Reconnect and refresh before scanning.'});return}
   if(bal(product.id,'fridge')<1){showScanPopup({kind:'failed',ok:false,heading:'NO FRIDGE STOCK',product,message:'There is no available fridge stock for this product, including pending offline sales.'});return}
   if(scanner?.duplicate_prevention_enabled===true&&lastScanRef.current.code===code&&scanNow-lastScanRef.current.at<duplicateWindow){say('Duplicate scanner event ignored by your Scanner Settings.');return}
   lastScanRef.current={code,at:scanNow};scanProcessingRef.current=true;setScanBusy(true);
   const clock=serverClockRef.current;const scannedAt=new Date(clock.serverMs>0?clock.serverMs+(Date.now()-clock.clientMs):Date.now()).toISOString();const key=createScanId();
   try{
    const queued={idempotency_key:key,barcode:code,product_id:product.id,quantity:1,scanned_at:scannedAt,data_epoch:epoch,user_id:session.user.id,product_snapshot:{id:product.id,name:product.name,brand:product.brand,size_ml:product.size_ml,selling_price:product.selling_price,image_url:product.image_url}};
    await offlineSales.enqueue(queued);
    setPendingOfflineSales(await offlineSales.list(session.user.id));
    showScanPopup({kind:'success',ok:true,heading:'SALE SAVED · PENDING SYNC',product,amount:Number(product.selling_price||0),quantity:1,transactionAt:scannedAt,message:'Saved securely on this laptop. It will sync automatically when internet returns.'});
    say('Offline sale saved. Pending sync: '+(pendingOfflineSales.length+1));
   }catch(storageError){
    showScanPopup({kind:'failed',ok:false,heading:'OFFLINE SAVE FAILED',product,message:'This browser could not save the sale safely. No sale was recorded. Reconnect before scanning again.'});
    fail(storageError);
   }finally{scanProcessingRef.current=false;setScanBusy(false);setTimeout(()=>scannerCaptureRef.current?.focus({preventScroll:true}),80)}
   return;
  }
  if(scanner?.duplicate_prevention_enabled===true&&lastScanRef.current.code===code&&scanNow-lastScanRef.current.at<duplicateWindow){say('Duplicate scanner event ignored by your Scanner Settings.');return}
  lastScanRef.current={code,at:scanNow};
  scanProcessingRef.current=true;setScanBusy(true);
  const clock=serverClockRef.current;const scannedAt=new Date(clock.serverMs>0?clock.serverMs+(Date.now()-clock.clientMs):Date.now()).toISOString(),key=createScanId();
  try{
   const epoch=setup?.data_epoch;
   if(!epoch)throw new Error('Shop business period is not ready. Refresh the app and scan again.');
   const activeSession=await getFreshShopSession('Scanner sale session',false,sessionClockNow());
   const saleArgs={p_barcode:code,p_idempotency_key:key,p_scanned_at:scannedAt,p_data_epoch:epoch};let saleResponse=await withTimeout(supabase.rpc('record_barcode_sale_at',saleArgs),18000,'Scanner sale request');const authFailure=error=>error&&(error.status===401||error.code==='PGRST301'||/jwt expired|invalid jwt|token.*expired/i.test(error.message||''));if(saleResponse.error&&authFailure(saleResponse.error)){const recovered=await getFreshShopSession('Scanner session recovery',true,sessionClockNow());if(recovered.access_token===activeSession.access_token)throw new Error('Your shop login could not be renewed. Please sign in again; no sale was recorded.');setSession(recovered);saleResponse=await supabase.rpc('record_barcode_sale_at',saleArgs)}const {data,error}=saleResponse;if(error)throw error;
   if(!isConfirmedBarcodeSale(data))throw new Error('Server did not confirm the sale. No successful sale was recorded.');
   markOwnSale(data.sale_id);showScanPopup({kind:'success',ok:true,heading:'Sale Completed Successfully',product,amount:Number(data.amount??data.total_amount??0),quantity:1,saleId:data.sale_id,transactionAt:data.recorded_at||data.scanned_at||scannedAt,message:'Sale recorded. Fridge stock, Latest Sales, Dashboard, profit and reports are updated.'});sendSalePushNotification(data.sale_id);
   say('Sale completed successfully');
   // Keep the scanner queue moving; do not wait for the full dashboard refresh.
   refresh().catch(refreshError=>console.warn('Post-sale dashboard refresh is pending',refreshError));setReportRefreshToken(v=>v+1);
  }catch(e){
   if(navigator.onLine)invoke('log_scanner_diagnostic',{p_event_type:'sale_rpc_failed',p_barcode:code,p_product_id:product.id,p_details:{source:'sales_scanner',stage:'record_barcode_sale_at',status:Number(e?.status)||null,code:e?.code||null,message:String(e?.message||'Unknown scanner sale error').slice(0,180)}}).catch(logError=>console.warn('Scanner sale failure diagnostic could not be saved',logError));
   const networkFailure=!navigator.onLine||e?.status===0||/failed to fetch|network request|network error|timeout|connection lost|offline/i.test(String(e?.message||''));
   if(networkFailure&&session?.user?.id&&setup?.data_epoch){
    try{
     await offlineSales.enqueue({idempotency_key:key,barcode:code,product_id:product.id,quantity:1,scanned_at:scannedAt,data_epoch:setup.data_epoch,user_id:session.user.id,product_snapshot:{id:product.id,name:product.name,brand:product.brand,size_ml:product.size_ml,selling_price:product.selling_price,image_url:product.image_url}});
     setPendingOfflineSales(await offlineSales.list(session.user.id));
     showScanPopup({kind:'success',ok:true,heading:'SALE SAVED · PENDING SYNC',product,amount:Number(product.selling_price||0),quantity:1,transactionAt:scannedAt,message:'Connection dropped during sale. The same transaction ID is safely queued and will sync once online.'});
     say('Connection lost. Sale saved for automatic sync.');
    }catch(storageError){showScanPopup({kind:'failed',ok:false,heading:'SALE NOT SAVED',product,message:'Connection failed and this browser could not persist the transaction. No sale was confirmed.'});fail(storageError)}
   }else{showScanPopup({kind:'failed',ok:false,heading:'SALE FAILED',product,message:e?.message||'The server could not confirm this sale. Please check the connection and try again.'});fail(e)}
  }
  finally{scanProcessingRef.current=false;setScanBusy(false);setTimeout(()=>scannerCaptureRef.current?.focus({preventScroll:true}),80)}
 }
 async function discardPendingOfflineSale(key){
  try{
   const rows=await offlineSales.list(session.user.id),row=rows.find(item=>item.idempotency_key===key);
   if(!row||row.status==='cancel-requested'||row.status==='cancel-blocked')return;
   if(!isWithinSaleCancellationWindow(row.scanned_at,estimatedServerNow)){say('The 3-minute cancellation window has expired.');return}
   await offlineSales.update(key,{status:'cancel-requested',cancel_requested_at:new Date(estimatedServerNow).toISOString(),last_error:null});
   setPendingOfflineSales(await offlineSales.list(session.user.id));
   say(navigator.onLine?'Cancellation requested. Confirming with the server…':'Cancellation saved locally. It will be finalized when internet returns.');
   if(navigator.onLine)await syncPendingOfflineSales();
  }catch(error){fail(error)}
 }
 async function retryBlockedOfflineSale(key){
  try{
   const rows=await offlineSales.list(session.user.id),row=rows.find(item=>item.idempotency_key===key);
   if(!row||!['blocked','cancel-blocked'].includes(row.status))return;
   if(row.status==='cancel-blocked'&&!isWithinSaleCancellationWindow(row.scanned_at,estimatedServerNow)){say('The 3-minute cancellation window has expired.');return}
   await offlineSales.update(key,{status:row.status==='cancel-blocked'?'cancel-requested':'pending',last_error:null});
   setPendingOfflineSales(await offlineSales.list(session.user.id));
   if(navigator.onLine)await syncPendingOfflineSales();
  }catch(error){fail(error)}
 }
 async function syncPendingOfflineSales(){
  if(offlineSyncInFlightRef.current||!session?.user?.id||!setup?.data_epoch||!navigator.onLine)return;
  offlineSyncInFlightRef.current=true;let synced=0,stale=0,cancelledExisting=0,needsRefresh=false;
  try{
   const rows=await offlineSales.list(session.user.id);
   for(const row of rows){
    if(row.data_epoch!==setup.data_epoch){await offlineSales.remove(row.idempotency_key);stale++;needsRefresh=true;continue}
    if(row.status==='cancel-requested'){
     const cancellation=await supabase.rpc('cancel_pending_scan',{
      p_idempotency_key:row.idempotency_key,p_data_epoch:row.data_epoch,
      p_scanned_at:row.scanned_at,p_requested_at:row.cancel_requested_at,
      p_reason:'Offline pending sale cancelled by shop user'
     });
     if(cancellation.error){
      const networkFailure=!navigator.onLine||cancellation.error.status===0||/failed to fetch|network request|network error|timeout|connection lost|offline/i.test(String(cancellation.error.message||''));
      if(networkFailure)break;
      await offlineSales.update(row.idempotency_key,{status:'cancel-blocked',last_error:String(cancellation.error.message||'Cancellation could not be confirmed').slice(0,240)});
      needsRefresh=true;continue;
     }
     if(cancellation.data?.cancelled){
      if(cancellation.data?.resolved_existing_sale){cancelledExisting++;needsRefresh=true}
      await offlineSales.remove(row.idempotency_key);continue;
     }
     await offlineSales.update(row.idempotency_key,{status:'cancel-blocked',last_error:'The server did not confirm the cancellation.'});
     needsRefresh=true;continue;
    }
    if(row.status==='blocked'||row.status==='cancel-blocked')continue;
    const response=await supabase.rpc('record_barcode_sale_at',{
     p_barcode:row.barcode,p_idempotency_key:row.idempotency_key,
     p_scanned_at:row.scanned_at,p_data_epoch:row.data_epoch
    });
    if(response.error){
     if(/older business period|data.*epoch|business period/i.test(response.error.message||'')){
      await offlineSales.remove(row.idempotency_key);stale++;needsRefresh=true;continue;
     }
     const networkFailure=!navigator.onLine||response.error.status===0||/failed to fetch|network request|network error|timeout|connection lost|offline/i.test(String(response.error.message||''));
     if(networkFailure)break;
     await offlineSales.update(row.idempotency_key,{status:'blocked',last_error:String(response.error.message||'Sale could not be synchronized').slice(0,240)});
     needsRefresh=true;continue;
    }
    if(!isConfirmedBarcodeSale(response.data)){
     if(response.data?.cancelled||response.data?.status==='cancelled'){await offlineSales.remove(row.idempotency_key);stale++;continue}
     await offlineSales.update(row.idempotency_key,{status:'blocked',last_error:'The server did not confirm this sale.'});
     continue;
    }
    markOwnSale(response.data.sale_id);
    await sendSalePushNotification(response.data.sale_id);
    await offlineSales.remove(row.idempotency_key);synced++;
   }
   setPendingOfflineSales(await offlineSales.list(session.user.id));
   if(synced||cancelledExisting||needsRefresh){
    await refresh().catch(refreshError=>console.warn('Offline sale sync refresh is pending',refreshError));
    setReportRefreshToken(v=>v+1);
   }
   if(synced)say(synced+' offline sale'+(synced===1?'':'s')+' synchronized successfully. Phone notifications sent.');
   if(cancelledExisting)say(cancelledExisting+' offline sale'+(cancelledExisting===1?' was':'s were')+' cancelled and reversed.');
   if(stale)say(stale+' old-period or already-cancelled offline sale'+(stale===1?' was':'s were')+' discarded safely.');
  }catch(error){console.warn('Offline sale sync will retry automatically',error)}
  finally{offlineSyncInFlightRef.current=false}
 }
 useEffect(()=>{let active=true;if(session?.user?.id){offlineSales.list(session.user.id).then(rows=>{if(active)setPendingOfflineSales(rows)}).catch(error=>console.warn('Could not restore offline sales queue',error))}else setPendingOfflineSales([]);return()=>{active=false}},[session?.user?.id]);
 useEffect(()=>{if(!isOnline||!session?.user?.id||!setup?.data_epoch)return;syncPendingOfflineSales();if(pendingOfflineSales.length===0)return;const retry=setInterval(()=>syncPendingOfflineSales(),20000);return()=>clearInterval(retry)},[isOnline,session?.user?.id,setup?.data_epoch,pendingOfflineSales.length]);
 async function processScan(raw,diagnostic=true,manual=false){
  const decoded=decodeScannerPayload(raw,products,scanner?.prefix||'');
  if(decoded.kind==='empty')return;
  if(decoded.kind==='status'){
   if(diagnostic)setScanResult({ok:true,raw,code:'',product:null,message:'Scanner status/configuration message ignored. No sale was recorded.'});
   if(navigator.onLine)invoke('log_scanner_diagnostic',{p_event_type:'scanner_status_ignored',p_barcode:String(raw).slice(0,64),p_product_id:null,p_details:{source:diagnostic?'scanner_test':'sales_scanner',reason:decoded.message,raw_length:String(raw).length}}).catch(()=>{});
   return;
  }
  if(decoded.kind==='ambiguous'){
   setScanResult({ok:false,raw,code:decoded.code,product:null,message:'Scanner sent a combined barcode stream that could not be split safely. No sale was recorded.'});
   if(!diagnostic)showScanPopup({kind:'failed',ok:false,heading:'SCAN DATA AMBIGUOUS',message:'Scanner sent combined data that could not be split safely. No sale was recorded.'});
   if(navigator.onLine)invoke('log_scanner_diagnostic',{p_event_type:'scanner_ambiguous_stream',p_barcode:String(raw).slice(0,64),p_product_id:null,p_details:{source:diagnostic?'scanner_test':'sales_scanner',raw_length:String(raw).length}}).catch(()=>{});
   return;
  }
  if(decoded.kind==='unknown'){
   const code=decoded.code;
   if(code.length<(scanner?.min_length||8)||code.length>(scanner?.max_length||18)){
    setScanResult({ok:false,raw,code,message:'Barcode length invalid'});
    if(!diagnostic)showScanPopup({kind:'failed',ok:false,heading:'SCAN FAILED',message:'Barcode length invalid. Check scanner upload mode and suffix.'});
    if(navigator.onLine)invoke('log_scanner_diagnostic',{p_event_type:'invalid_input',p_barcode:code,p_product_id:null,p_details:{length:code.length,source:diagnostic?'scanner_test':'sales_scanner'}}).catch(()=>{});
    return;
   }
   setScanResult({ok:false,raw,code,product:null,message:'Barcode not recognized'});
   if(!diagnostic)showScanPopup({kind:'failed',ok:false,heading:'Sale Could Not Be Completed',message:'Barcode not recognized in the current product catalogue. No sale was recorded.'});
   if(navigator.onLine)invoke('log_scanner_diagnostic',{p_event_type:'unknown_barcode',p_barcode:code,p_product_id:null,p_details:{source:diagnostic?'scanner_test':'sales_scanner'}}).catch(()=>{});
   return;
  }
  const codes=decoded.barcodes;
  if(diagnostic&&codes.length>1){
   const matched=codes.map(code=>products.find(p=>p.barcode===code)).filter(Boolean);
   for(const code of codes){const p=products.find(item=>item.barcode===code);if(navigator.onLine)invoke('log_scanner_diagnostic',{p_event_type:p?.barcode_is_placeholder?'placeholder_barcode':'diagnostic_success',p_barcode:code,p_product_id:p?.id||null,p_details:{source:'scanner_test',batch_size:codes.length}}).catch(()=>{})}
   setScanResult({ok:matched.length===codes.length&&matched.every(p=>!p.barcode_is_placeholder),raw,code:codes.join(' · '),product:matched[0]||null,message:`${codes.length} barcode values decoded. Diagnostic mode only — no sale or stock change.`});
   return;
  }
  for(const code of codes)await processSingleBarcode(code,raw,diagnostic,manual);
 }
 function doScan(raw,diagnostic=true,manual=false){
  const run=async()=>{const minInterval=Math.max(0,Number(scanner?.min_scan_interval_ms||0));const delay=Math.max(0,Number(scanner?.processing_delay_ms||0));const last=lastProcessedScanAtRef.current;const wait=Math.max(delay,minInterval-(Date.now()-last),0);if(wait)await new Promise(resolve=>setTimeout(resolve,wait));const result=await processScan(raw,diagnostic,manual);lastProcessedScanAtRef.current=Date.now();return result};
  const task=scanSequenceRef.current.then(run,run);
  scanSequenceRef.current=task.catch(error=>{console.warn('Queued scanner event failed',error)});
  return task;
 }
 scannerRuntimeRef.current={scanner,page,session,products,doScan};
 useEffect(()=>{
  if(!scanner?.enabled||scanner.input_mode!=='keyboard_wedge'||!scanner.auto_focus||!session||page==='Scanner Test')return;
  const target=scannerCaptureRef.current;if(!target)return;
  const active=document.activeElement;
  if(!active||active===document.body||active===document.documentElement)target.focus({preventScroll:true});
 },[scanner?.enabled,scanner?.input_mode,scanner?.auto_focus,session?.user?.id,page]);
 useEffect(()=>{
  const isTextEntry=element=>!!element&&element!==scannerCaptureRef.current&&!!element.matches?.('input,textarea,select,[contenteditable=true],[role=textbox]');
  const noteTextEntryActivity=element=>{if(isTextEntry(element))lastTextEntryActivityAtRef.current=Date.now()};
  const focusCapture=e=>{
   const r=scannerRuntimeRef.current;
   if(!r?.scanner?.enabled||r.scanner.input_mode!=='keyboard_wedge'||!r.session||!r.scanner.auto_focus)return;
   if(isTextEntry(e?.target)){noteTextEntryActivity(e.target);return}
   window.setTimeout(()=>{const active=document.activeElement;if(!isTextEntry(active))scannerCaptureRef.current?.focus({preventScroll:true})},0);
  };
  const refocusAfterWake=()=>{
   if(document.visibilityState==='hidden')return;
   const active=document.activeElement;
   if(isTextEntry(active)){
    if(!lastTextEntryActivityAtRef.current)lastTextEntryActivityAtRef.current=Date.now();
    if(Date.now()-lastTextEntryActivityAtRef.current<2500)return;
   }
   window.setTimeout(()=>{
    const r=scannerRuntimeRef.current,current=document.activeElement;
    if(document.visibilityState!=='hidden'&&r?.scanner?.enabled&&r.scanner.input_mode==='keyboard_wedge'&&r.scanner.auto_focus&&r.session&&r.page!=='Scanner Test'){
     if(isTextEntry(current)&&Date.now()-lastTextEntryActivityAtRef.current>=2500)current.blur?.();
     if(!isTextEntry(document.activeElement))scannerCaptureRef.current?.focus({preventScroll:true});
    }
   },180);
  };
  const focusWatchdog=()=>{
   const r=scannerRuntimeRef.current;
   if(document.visibilityState==='hidden'||!r?.scanner?.enabled||r.scanner.input_mode!=='keyboard_wedge'||!r.scanner.auto_focus||!r.session||r.page==='Scanner Test')return;
   const active=document.activeElement;
   if(isTextEntry(active)){
    if(!lastTextEntryActivityAtRef.current)lastTextEntryActivityAtRef.current=Date.now();
    if(Date.now()-lastTextEntryActivityAtRef.current<2500)return;
    active.blur?.();
   }
   if(document.activeElement!==scannerCaptureRef.current)scannerCaptureRef.current?.focus({preventScroll:true});
  };
  const focusWatchdogId=window.setInterval(focusWatchdog,1000);
  const flushBufferedScan=()=>{const value=scanBuffer.current,started=scanBufferStartedAtRef.current;scanBuffer.current='';scanBufferStartedAtRef.current=0;clearTimeout(scanTimer.current);if(scannerCaptureRef.current)scannerCaptureRef.current.value='';const latest=scannerRuntimeRef.current;if(value&&latest?.scanner?.enabled&&latest.session){logScannerCapture(value,'keyboard_wedge_buffer',started?Date.now()-started:0);latest.doScan(value,latest.page==='Scanner Test').catch(error=>console.warn('Scanner buffer processing failed',error))}};
  const scheduleScanFlush=()=>{
   clearTimeout(scanTimer.current);
   const latest=scannerRuntimeRef.current,c=latest?.scanner;
   const configured=Number(c?.completion_timeout_ms);
   const idleTimeout=Math.max(150,Math.min(350,Number.isFinite(configured)&&configured>0?configured:250));
   const decoded=decodeScannerPayload(scanBuffer.current,latest?.products||[],c?.prefix||'');
   const delay=decoded.kind==='matched'?Math.min(60,idleTimeout):idleTimeout;
   scanTimer.current=setTimeout(flushBufferedScan,delay);
  };
  const appendScanCharacters=chunk=>{if(!chunk)return;const current=scannerRuntimeRef.current,decoded=decodeScannerPayload(scanBuffer.current,current?.products||[],current?.scanner?.prefix||'');if(decoded.kind==='matched'&&decoded.barcodes?.length===1)flushBufferedScan();if(!scanBuffer.current)scanBufferStartedAtRef.current=Date.now();scanBuffer.current+=chunk;scheduleScanFlush()};
  const captureInput=e=>{
   if(e.target!==scannerCaptureRef.current){noteTextEntryActivity(e.target);return}
   const chunk=e.target.value||'';
   if(chunk){e.target.value='';appendScanCharacters(chunk)}
  };
  const handler=e=>{
   const r=scannerRuntimeRef.current,c=r?.scanner;
   if(!c?.enabled||c.input_mode!=='keyboard_wedge'||!r.session||document.visibilityState==='hidden')return;
   const fieldCapture=fieldScanCaptureRef.current,now=Date.now();
   const printable=e.key?.length===1&&!e.ctrlKey&&!e.altKey&&!e.metaKey;
   const suffix=e.key==='Enter'||e.key==='Tab';
   if(e.target===scannerCaptureRef.current){
    if(suffix){if(scanBuffer.current){e.preventDefault();flushBufferedScan()}return}
    if(printable){e.preventDefault();appendScanCharacters(e.key)}
    return;
   }
   if(r.page!=='Scanner Test'&&suffix&&fieldCapture.text){
    const elapsed=now-fieldCapture.startedAt;
    const decoded=decodeScannerPayload(fieldCapture.text,r.products||[],r.scanner?.prefix||'');
    const unknownNumeric=decoded.kind==='unknown'&&/^\d{8,64}$/.test(String(decoded.code||''));
    const likelyScanner=elapsed<=8000&&fieldCapture.text.length>=8&&fieldCapture.text.length<=128&&(decoded.kind==='matched'||unknownNumeric);
    if(likelyScanner){
     e.preventDefault();
     const captured=fieldCapture.text,snapshots=fieldCapture.targets.slice();
     fieldCapture.text='';fieldCapture.startedAt=0;fieldCapture.lastAt=0;fieldCapture.targets=[];
     for(const snapshot of snapshots){
      try{
       const target=snapshot.target;
       if(!target?.isConnected)continue;
       if(target.isContentEditable)target.textContent=snapshot.value;
       else{
        const prototype=target instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:target instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype;
        const setter=Object.getOwnPropertyDescriptor(prototype,'value')?.set;
        if(setter)setter.call(target,snapshot.value);
        else if('value' in target)target.value=snapshot.value;
       }
       target.dispatchEvent(new Event('input',{bubbles:true}));
      }catch(restoreError){console.warn('Could not restore scanner target field after capture',restoreError)}
     }
     scanBuffer.current='';scanBufferStartedAtRef.current=0;
     logScannerCapture(captured,'focused_field',elapsed);
     r.doScan(captured,false).catch(error=>console.warn('Recovered scanner-field sale failed',error));
     window.setTimeout(()=>scannerCaptureRef.current?.focus({preventScroll:true}),100);
     return;
    }
    fieldCapture.text='';fieldCapture.startedAt=0;fieldCapture.lastAt=0;fieldCapture.targets=[];
   }
   if(r.page!=='Scanner Test'&&printable&&(isTextEntry(e.target)||fieldCapture.text)){
    if(!fieldCapture.text&&isTextEntry(e.target)&&scanBuffer.current){fieldCapture.text=scanBuffer.current;fieldCapture.startedAt=scanBufferStartedAtRef.current||now;fieldCapture.lastAt=now-1;fieldCapture.targets=[];scanBuffer.current='';scanBufferStartedAtRef.current=0;clearTimeout(scanTimer.current)}
    const target=e.target;
    if(isTextEntry(target)){
     noteTextEntryActivity(target);
     if(!fieldCapture.targets.some(snapshot=>snapshot.target===target)){
      const value=target.isContentEditable?String(target.textContent||''):String(target.value||'');
      fieldCapture.targets.push({target,value});
     }
    }
    if(!fieldCapture.text||now-fieldCapture.lastAt>1000||now-fieldCapture.startedAt>8000){
     fieldCapture.text='';fieldCapture.startedAt=now;fieldCapture.lastAt=0;fieldCapture.targets=[];
     if(isTextEntry(target)){
      const value=target.isContentEditable?String(target.textContent||''):String(target.value||'');
      fieldCapture.targets.push({target,value});
     }
    }
    fieldCapture.text+=e.key;
    fieldCapture.lastAt=now;
    if(fieldCapture.text.length>128){fieldCapture.text='';fieldCapture.startedAt=0;fieldCapture.lastAt=0;fieldCapture.targets=[]}
    return;
   }
   if(isTextEntry(e.target)){noteTextEntryActivity(e.target);return}
   const capture=e.target===scannerCaptureRef.current||(r.page==='Scanner Test'&&e.target===scanRef.current);
   if(e.target===scannerCaptureRef.current){
    if((e.key==='Enter'||e.key==='Tab')&&scanBuffer.current){e.preventDefault();flushBufferedScan();return}
    if(e.key.length===1&&!e.ctrlKey&&!e.altKey&&!e.metaKey){e.preventDefault();appendScanCharacters(e.key)}
    return;
   }
   if(capture){
    if((e.key==='Enter'||e.key==='Tab')&&scanBuffer.current){e.preventDefault();flushBufferedScan();return}
    if(e.key.length===1){e.preventDefault();appendScanCharacters(e.key)}
    return;
   }
   if(e.ctrlKey||e.altKey||e.metaKey)return;
   if((e.key==='Enter'||e.key==='Tab')&&scanBuffer.current){e.preventDefault();flushBufferedScan();return}
   if(e.key.length===1)appendScanCharacters(e.key);
  };
  const clearPartialScan=()=>{if(document.visibilityState==='hidden'){clearTimeout(scanTimer.current);scanBuffer.current='';scanBufferStartedAtRef.current=0;fieldScanCaptureRef.current={text:'',startedAt:0,lastAt:0,targets:[]};if(scannerCaptureRef.current)scannerCaptureRef.current.value=''}else refocusAfterWake()};
  window.addEventListener('pointerdown',focusCapture,true);window.addEventListener('keydown',handler,true);window.addEventListener('input',captureInput,true);window.addEventListener('focus',refocusAfterWake);window.addEventListener('focusin',refocusAfterWake,true);window.addEventListener('pageshow',refocusAfterWake);window.addEventListener('online',refocusAfterWake);document.addEventListener('visibilitychange',clearPartialScan);
  return()=>{window.removeEventListener('pointerdown',focusCapture,true);window.removeEventListener('keydown',handler,true);window.removeEventListener('input',captureInput,true);window.removeEventListener('focus',refocusAfterWake);window.removeEventListener('focusin',refocusAfterWake,true);window.removeEventListener('pageshow',refocusAfterWake);window.removeEventListener('online',refocusAfterWake);document.removeEventListener('visibilitychange',clearPartialScan);clearInterval(focusWatchdogId);clearTimeout(scanTimer.current);scanBuffer.current='';scanBufferStartedAtRef.current=0;fieldScanCaptureRef.current={text:'',startedAt:0,lastAt:0,targets:[]};if(scannerCaptureRef.current)scannerCaptureRef.current.value=''}
 },[]);
 async function addStock(e){e.preventDefault();setBusy(true);try{const p=products.find(x=>x.id===stockForm.product_id);if(!p)throw Error('Choose a product');const casesCount=Number(stockForm.cases||0);if(!Number.isInteger(casesCount)||casesCount<=0)throw Error('Enter a whole number of cases above zero');const qty=casesCount*Number(p.case_capacity);if(!Number.isSafeInteger(qty)||qty<=0)throw Error('Invalid case quantity');const unitCost=Number(p.purchase_cost||0);if(!Number.isFinite(unitCost)||unitCost<0)throw Error('The saved product purchase cost is invalid');await invoke('add_godown_stock',{p_product_id:p.id,p_quantity:qty,p_unit_cost:unitCost});setRecentGodownAdds(rows=>writeRecentActions('yash-beer-shop:recent-godown-adds',[{product_id:p.id,name:p.name,cases:casesCount,quantity:qty,at:Date.now()},...rows].filter(row=>Date.now()-Number(row.at)<RECENT_ACTION_TTL).slice(0,20)));say('Godown stock purchase recorded');setStockForm({product_id:'',cases:''});await refresh()}catch(e){fail(e)}finally{setBusy(false)}}
 async function transfer(e){
  e.preventDefault();setBusy(true);
  try{
   const rows=Object.entries(bulkTransfer).filter(([,value])=>Number(value?.cases||0)>0||Number(value?.loose||0)>0);
   if(!rows.length)throw Error('Enter cases or loose units for at least one product');
   const transfers=rows.map(([productId,value])=>{
    const product=products.find(item=>item.id===productId),casesCount=Number(value?.cases||0),loose=Number(value?.loose||0);
    if(!product||!Number.isInteger(casesCount)||casesCount<0||!Number.isInteger(loose)||loose<0||loose>=product.case_capacity)throw Error('Enter whole cases and loose units below the case capacity');
    const quantity=casesCount*Number(product.case_capacity)+loose;
    if(!Number.isSafeInteger(quantity)||quantity<1||quantity>bal(product.id,'godown'))throw Error('Not enough godown stock for '+(product?.name||'one selected product'));
    return {product_id:product.id,quantity,cases:casesCount,loose};
   });
   await invoke('transfer_many_to_fridge',{p_idempotency_key:createScanId(),p_transfers:transfers.map(({product_id,quantity})=>({product_id,quantity})),p_notes:transferNotes.trim()||'Bulk fridge transfer'});
   const recentRows=transfers.map(row=>{const product=products.find(item=>item.id===row.product_id);return{product_id:row.product_id,name:product?.name||'Beer',cases:row.cases,loose:row.loose,quantity:row.quantity,at:Date.now()}});
   setRecentTransfers(rows=>writeRecentActions('yash-beer-shop:recent-fridge-transfers',[...recentRows,...rows].filter(row=>Date.now()-Number(row.at)<RECENT_ACTION_TTL).slice(0,30)));
   say('Bulk transfer completed · '+transfers.length+' product(s)');
   setBulkTransfer({});setTransferNotes('');await refresh();
  }catch(e){fail(e)}finally{setBusy(false)}
 }
 async function addExpense(e){e.preventDefault();setBusy(true);try{await invoke('add_expense',{p_amount:Number(expenseForm.amount),p_category:expenseForm.category,p_description:expenseForm.description||null,p_expense_date:date});setExpenseForm({amount:'',category:'electricity',description:''});say('Expense saved');await refresh()}catch(e){fail(e)}finally{setBusy(false)}}
 async function initialize(e){e.preventDefault();setBusy(true);try{const rows=products.map(p=>{const casesCount=Number(opening[p.id]?.g||0),loose=Number(opening[p.id]?.loose||0);if(!Number.isInteger(casesCount)||casesCount<0||!Number.isInteger(loose)||loose<0||loose>=p.case_capacity)throw Error('Enter whole cases and loose units below '+p.case_capacity+' for '+p.name);return{product_id:p.id,godown_quantity:casesCount*p.case_capacity+loose,fridge_quantity:0}});if(rows.some(r=>!Number.isSafeInteger(r.godown_quantity)||r.godown_quantity<0))throw Error('Stock must be whole non-negative units');await invoke('initialize_opening_stock',{p_rows:rows,p_starting_date:date});say('Initial stock saved. Setup is now locked.');await refresh()}catch(e){fail(e)}finally{setBusy(false)}}
 async function initializeFridge(e){e.preventDefault();setBusy(true);try{const rows=products.map(p=>{const casesCount=Number(fridgeOpening[p.id]?.cases||0),loose=Number(fridgeOpening[p.id]?.loose||0);if(!Number.isInteger(casesCount)||casesCount<0||!Number.isInteger(loose)||loose<0||loose>=p.case_capacity)throw Error('Enter whole cases and loose units below '+p.case_capacity+' for '+p.name);return{product_id:p.id,fridge_quantity:casesCount*p.case_capacity+loose}});if(rows.some(r=>!Number.isSafeInteger(r.fridge_quantity)||r.fridge_quantity<0))throw Error('Fridge quantities must be whole non-negative units');await invoke('initialize_fridge_stock',{p_rows:rows,p_complimentary_stock:Number(fridgeComplimentary)});say('First-time fridge stock setup completed');setFridgeOpening({});await refresh()}catch(e){fail(e)}finally{setBusy(false)}}
 async function submitComplimentary(e){
  e.preventDefault();
  if(complimentarySubmitRef.current)return;
  complimentarySubmitRef.current=true;
  setBusy(true);
  try{
   const quantity=Number(complimentaryForm.quantity);
   if(!complimentaryForm.product_id)throw new Error('Select a beer');
   if(!Number.isInteger(quantity)||quantity<1)throw new Error('Quantity must be a whole number above zero');
   const result=await invoke('record_complimentary_entry',{p_product_id:complimentaryForm.product_id,p_quantity:quantity,p_given_at:new Date().toISOString(),p_reason:null,p_idempotency_key:createScanId()});
   if(!result?.entry_id)throw new Error('Server did not confirm the complimentary entry');
   say(result.duplicate?'Complimentary entry was already recorded':'Complimentary beer recorded · fridge stock deducted');
   setComplimentaryForm(v=>({...v,quantity:'1'}));
   await refresh();
  }catch(e){fail(e)}
  finally{complimentarySubmitRef.current=false;setBusy(false)}
 }
 async function saveTotalProfit(e){
  e.preventDefault();setBusy(true);
  try{
   const amount=Number(profitInput);
   if(!Number.isFinite(amount)||amount<0)throw Error('Enter a valid non-negative profit amount');
   const result=await invoke('set_total_profit_baseline',{p_amount:amount});
   if(result?.total_profit===undefined)throw Error('Server did not confirm the updated total profit');
   setTotalProfit(Number(result.total_profit));setProfitInput(String(Number(result.total_profit)));
   say('Total profit updated. Future sales will continue adding automatically.');
   await refresh();
  }catch(e){fail(e)}finally{setBusy(false)}
 }
 async function saveProfitPercentage(e){
  e.preventDefault();setBusy(true);
  try{
   const percent=Number(profitPercentInput);
   if(![0,10,20,30,40,50,60].includes(percent))throw Error('Choose 0%, 10%, 20%, 30%, 40%, 50% or 60%');
   const result=await invoke('set_gross_profit_display_adjustment',{p_percent:percent});
   if(result?.adjusted_gross_profit===undefined||result?.adjustment_percent===undefined)throw Error('Server did not confirm the gross-profit display setting');
   setGrossProfitDisplay(result);
   setProfitPercentInput(String(result.adjustment_percent));
   say('Gross profit display set to '+result.adjustment_percent+'%');
   await refresh();
  }catch(e){fail(e)}finally{setBusy(false)}
 }
 async function saveBeer(e){
  e.preventDefault();setBusy(true);
  try{
   const payload={
    p_product_id:productEdit.id||null,p_name:productEdit.name.trim(),
    p_barcode:productEdit.barcode.trim(),p_case_capacity:Number(productEdit.case_capacity),
    p_selling_price:Number(productEdit.selling_price),p_purchase_cost:Number(productEdit.purchase_cost),
    p_godown_low_stock:Number(productEdit.godown_low_stock),p_fridge_low_stock:Number(productEdit.fridge_low_stock),
    p_image_url:productEdit.image_url||null,p_case_image_url:productEdit.case_image_url||null,
    p_barcode_is_placeholder:isPlaceholderBarcode(productEdit.barcode),
    p_initial_godown_quantity:productEdit.id?0:Number(productEdit.initial_godown_quantity||0),
    p_initial_fridge_quantity:productEdit.id?0:Number(productEdit.initial_fridge_quantity||0)
   };
   if(!payload.p_name)throw new Error('Enter product name');
   if(!/^[0-9]{8,64}$/.test(payload.p_barcode))throw new Error('Barcode must contain 8 to 64 digits');
   if(!Number.isInteger(payload.p_case_capacity)||payload.p_case_capacity<=0)throw new Error('Units per case must be a positive whole number');
   if([payload.p_selling_price,payload.p_purchase_cost].some(v=>!Number.isFinite(v)||v<0)||[payload.p_godown_low_stock,payload.p_fridge_low_stock,payload.p_initial_godown_quantity,payload.p_initial_fridge_quantity].some(v=>!Number.isInteger(v)||v<0))throw new Error('Prices must be non-negative and stock quantities must be whole non-negative units');
   for(const imageFile of [beerImageFile,caseImageFile])if(imageFile&&(!['image/png','image/jpeg','image/webp'].includes(imageFile.type)||imageFile.size>4*1024*1024))throw new Error('Images must be PNG, JPG or WebP and 4 MB or smaller');
   const oldBeerImage=payload.p_image_url,oldCaseImage=payload.p_case_image_url;
   const saved=await invoke('save_product_catalogue_admin_v4',payload);
   const productId=saved?.product_id;
   if(!productId)throw new Error('Product save did not return its ID');
   const reminderSetting=await invoke('set_product_fridge_reminder',{p_product_id:productId,p_enabled:Boolean(productEdit.fridge_reminder_enabled)});
   if(reminderSetting?.fridge_reminder_enabled!==Boolean(productEdit.fridge_reminder_enabled))throw new Error('Product saved, but the fridge reminder setting could not be confirmed. Please save again.');
   const uploadImage=async imageFile=>{if(!imageFile)return null;const safeName=imageFile.name.replace(/[^a-zA-Z0-9._-]/g,'_');const path=productId+'/'+crypto.randomUUID()+'-'+safeName;const upload=await supabase.storage.from('product-images').upload(path,imageFile,{contentType:imageFile.type,cacheControl:'31536000',upsert:false});if(upload.error)throw upload.error;return supabase.storage.from('product-images').getPublicUrl(path).data.publicUrl};
   const nextBeerImage=await uploadImage(beerImageFile)||oldBeerImage;
   const nextCaseImage=await uploadImage(caseImageFile)||oldCaseImage;
   if(nextBeerImage!==oldBeerImage||nextCaseImage!==oldCaseImage){
    await invoke('save_product_catalogue_admin_v4',{...payload,p_product_id:productId,p_image_url:nextBeerImage,p_case_image_url:nextCaseImage});
    const removeOld=async(url,next)=>{if(!url||url===next)return;const marker='/storage/v1/object/public/product-images/';const at=url.indexOf(marker);if(at>=0){const oldPath=decodeURIComponent(url.slice(at+marker.length).split('?')[0]);if(oldPath)await supabase.storage.from('product-images').remove([oldPath]).catch(()=>{})}};
    await Promise.all([removeOld(oldBeerImage,nextBeerImage),removeOld(oldCaseImage,nextCaseImage)]);
   }
   say(saved.created?'New beer added to the complete catalogue':'Beer details updated');
   setBeerImageFile(null);setCaseImageFile(null);setProductEdit(emptyBeerForm());setManageBeersOpen(false);await refresh();
  }catch(e){fail(e);await refresh().catch(()=>{})}
  finally{setBusy(false)}
 }
 const productCard=(p,loc)=>{const q=bal(p.id,loc),c=cases(q,p.case_capacity),state=stockState(q,p[loc+'_low_stock'],p[loc+'_reorder_stock']),forecast=loc==='godown'?stockForecast.find(row=>row.product_id===p.id):null,cover=forecast?.days_to_stockout===null||forecast?.confidence==='insufficient'?'Not enough sales data':Number(forecast?.days_to_stockout)===0?'0 Days':Number.isFinite(Number(forecast?.days_to_stockout))?Math.floor(Number(forecast.days_to_stockout))===Math.ceil(Number(forecast.days_to_stockout))?Math.round(Number(forecast.days_to_stockout))+' Days':Math.floor(Number(forecast.days_to_stockout))+'–'+Math.ceil(Number(forecast.days_to_stockout))+' Days':'Not enough sales data',image=loc==='godown'?p.case_image_url:p.image_url,brand=String(p.brand||'').trim(),fullName=String(p.name||'').trim(),shortName=brand&&fullName.toLowerCase().startsWith(brand.toLowerCase())?fullName.slice(brand.length).trim():fullName,displayName=shortName||(String(Number(p.size_ml)||'')+' ml');return <article className="product-card" key={p.id}><div className="product-art">{image?<img className="product-image" src={image} alt={p.name+(loc==='godown'?' case':'')}/>:loc==='godown'?null:<Package size={34}/>}</div><div className="product-title">{displayName}</div><div className="muted">{p.case_capacity} units per case</div><div className="quantity"><b>{c.cases}</b> Cases · <b>{c.loose}</b> Loose</div><div className="muted">Total: <b>{q}</b> {p.unit_label||'bottles'}</div>{loc==='godown'&&<div className="muted stock-cover">Purchase value: <b>{money(q*Number(p.purchase_cost||0))}</b></div>}{loc==='godown'&&<div className="muted stock-cover">Estimated stock coverage: <b>{cover}</b>{forecast?.confidence==='provisional'&&<small className="block">Provisional · {forecast.valid_days} valid day(s)</small>}</div>}{loc==='fridge'&&<div className="muted stock-cover">Low-stock threshold: <b>{Number(p.fridge_low_stock||0)}</b> {p.unit_label||'bottles'}</div>}<div className={'status '+state.toLowerCase().replaceAll(' ','-')}>{state}</div></article>};
 if(!supabase)return <div className="setup-screen"><div className="login-card"><h1>YASH BEER SHOP</h1><p>Supabase configuration is not set yet.</p><p className="muted">Production connection settings are unavailable. Contact the administrator.</p></div></div>;
 if(!authReady)return <div className="loading" role="status"><LoaderCircle className="spin"/> Checking your secure login…</div>;
 if(authError)return <div className="loading"><section className="login-card startup-error" role="alert"><AlertTriangle size={28}/><h2>Could not verify your login</h2><p>{authError}</p><button className="primary full" onClick={retryAuth}>Retry connection</button><button className="secondary full" onClick={async()=>{await supabase.auth.signOut({scope:'local'}).catch(()=>{});setSession(null);setProfile(null);profileLoadedRef.current=false;setAuthError('');setAuthReady(true)}}>Return to sign in</button></section></div>;
 if(!session&&!offlineMode)return <div className="login-screen"><form className="login-card" onSubmit={login}><div className="brand-mark"><Beer/></div><p className="eyebrow">SHOP MANAGEMENT SYSTEM</p><h1>YASH BEER SHOP</h1><p className="muted">{authMode==='signup'?'Create an approved staff account':'Sign in to your business workspace'}</p>{notice&&<div className="alert success">{notice}</div>}{error&&<div className="alert error">{error}</div>}<label>Email address<input type="email" value={email} onChange={e=>setEmail(e.target.value)} required autoComplete="username"/></label><label>Password<input type="password" value={password} onChange={e=>setPassword(e.target.value)} required autoComplete="current-password"/></label><button className="primary full" disabled={busy}>{busy?(authMode==='signup'?'Creating…':'Signing in…'):(authMode==='signup'?'Create approved account':'Sign in securely')}</button><button type="button" className="secondary full auth-switch" onClick={()=>setAuthMode(authMode==='signup'?'login':'signup')}>{authMode==='signup'?'Back to sign in':'First time? Create account'}</button><small>Only the two email addresses approved for YASH BEER SHOP can register. Choose your own password; no default password is created.</small></form></div>;
 if(loading)return <div className="loading" role="status"><LoaderCircle className="spin"/> Loading your shop securely…</div>;
 if(!profile)return <div className="loading"><section className="login-card startup-error" role="alert"><AlertTriangle size={28}/><h2>Your shop data could not be loaded</h2><p>{error||'The dashboard could not verify the required shop data.'}</p><button className="primary full" onClick={refresh}>Retry loading shop</button><button className="secondary full" onClick={retryAuth}>Re-check login session</button><button className="secondary full" onClick={async()=>{await supabase.auth.signOut().catch(()=>{});setSession(null);setProfile(null);profileLoadedRef.current=false;setError('');setAuthReady(true)}}>Sign out and sign in again</button></section></div>;
 const pageTitle=page==='Dashboard'?'Dashboard':page;
 return <div className="app-shell">{inAppSaleNotification&&<div className="inapp-sale-toast" role="status" aria-live="polite"><div className="inapp-sale-art">{inAppSaleNotification.image?<img src={inAppSaleNotification.image} alt=""/>:<span>SALE</span>}</div><div className="inapp-sale-copy"><b>{inAppSaleNotification.name}</b><span>{inAppSaleNotification.body}</span></div><button type="button" className="inapp-sale-close" aria-label="Dismiss notification" onClick={()=>setInAppSaleNotification(null)}>×</button></div>}
  <aside className={'sidebar '+(mobileOpen?'open':'')}><div className="brand"><div className="brand-mark"><Beer/></div><div><b>YASH BEER SHOP</b><small>Management system</small></div><button className="icon-btn mobile-close" onClick={()=>setMobileOpen(false)}><X/></button></div><div className="nav-label">WORKSPACE</div>{nav.map(([n,Icon])=><button key={n} className={'nav-item '+(page===n?'active':'')} onClick={()=>{setPage(n);setMobileOpen(false)}}><Icon size={19}/><span>{n}</span></button>)}<div className="nav-label">ADMINISTRATION</div><button className={'nav-item '+(page==='Admin Panel'?'active':'')} onClick={()=>{setPage('Admin Panel');setMobileOpen(false)}}><ShieldCheck size={19}/><span>Admin Panel</span></button><div className="sidebar-bottom"><div className="user-chip"><div className="avatar">{profile.email?.[0]?.toUpperCase()}</div><div><b>{profile.email}</b><small>{admin?'Super Admin':'Management'}</small></div></div><button className="nav-item" onClick={logout}><LogOut size={18}/> Sign out</button></div></aside>
  <main className="main">{scanner?.enabled&&scanner?.input_mode==='keyboard_wedge'&&page!=='Scanner Test'&&<input ref={scannerCaptureRef} className="scanner-capture" type="text" aria-label="Barcode scanner capture" autoComplete="off" tabIndex={-1}/>}<header className="topbar"><button className="icon-btn mobile-menu" onClick={()=>setMobileOpen(true)}><Menu/></button><div><div className="eyebrow">YASH BEER SHOP / WORKSPACE</div><h1>{pageTitle}</h1></div><div className="top-actions"><span className={'muted network-state '+(isOnline?'online':'offline')}>{!isOnline?'Offline':syncStatus==='SERVER_UNAVAILABLE'?'Server unavailable':syncStatus==='RECONNECTING'?'Reconnecting':'Online'}</span><button type="button" className="secondary phone-notification-button" onClick={enablePhoneNotifications} disabled={pushBusy||pushStatus==='unsupported'} title="Enable sale alerts on this phone"><Bell size={15}/>{pushBusy?'Enabling…':pushStatus==='enabled'?'Phone alerts on':pushStatus==='denied'?'Alerts blocked':pushStatus==='unsupported'?'Alerts unavailable':'Enable phone alerts'}</button>{pushStatus==='enabled'&&<button type="button" className="secondary phone-test-button" onClick={sendTestPhoneNotification} disabled={pushBusy} title="Send a test push to this phone"><Bell size={14}/>Test phone alert</button>}{scanner?.enabled&&scanner?.input_mode==='keyboard_wedge'&&<button type="button" className="scanner-focus-button" onClick={()=>{const target=page==='Scanner Test'?scanRef.current:scannerCaptureRef.current;target?.focus({preventScroll:true})}} aria-live="polite"><ScanBarcode size={16}/> {scanBusy?'Processing scan…':'Scanner ready'}</button>}<button className="icon-btn" onClick={refresh}><RefreshCw size={18}/></button><span className="date-pill"><CalendarDays size={16}/>{date}</span></div></header>
  {pendingOfflineSales.length>0&&<div className="alert warning"><AlertTriangle size={17}/><div><b>{pendingOfflineSales.length} offline sale{pendingOfflineSales.length===1?'':'s'} pending synchronization.</b><small>Fridge availability includes these saved sales.</small>{pendingOfflineSales.map(row=><div className="simple-row" key={row.idempotency_key}><span>{row.product_snapshot?.name||row.barcode} · ₹{Number(row.product_snapshot?.selling_price||0).toFixed(2)} · {row.status==='cancel-requested'?'Cancellation queued':row.status==='cancel-blocked'?'Cancellation needs review':row.status==='blocked'?'Needs review':'Pending sync'}</span>{row.status==='blocked'||row.status==='cancel-blocked'?<button type="button" className="secondary" onClick={()=>retryBlockedOfflineSale(row.idempotency_key)}>Retry</button>:row.status==='cancel-requested'?<small>Waiting for server confirmation</small>:<button type="button" className="secondary" disabled={!isWithinSaleCancellationWindow(row.scanned_at,estimatedServerNow)} onClick={()=>discardPendingOfflineSale(row.idempotency_key)}>Cancel pending</button>}</div>)}</div></div>}{page!=='Dashboard'&&showEveningFridgeReminder&&fridgeLowItems.length>0&&<section className="alert warning fridge-reminder"><AlertTriangle size={18}/><div><b>Evening Fridge Stock Reminder</b><small>8:30 PM–10:00 PM IST</small>{fridgeLowItems.map(p=><div className="simple-row" key={p.id}><span>{p.name} · {bal(p.id,'fridge')} bottles</span><b>Add {p.fridge_add_quantity} bottles</b></div>)}</div></section>}{offlineMode&&<div className="alert warning"><AlertTriangle size={17}/>Offline mode: sales are saved securely on this device and queued for automatic synchronization.</div>}{!isOnline&&<div className="alert warning"><AlertTriangle size={17}/>Internet connection unavailable. Barcode scans are saved locally as Pending Sync.</div>}{error&&<div className="alert error"><AlertTriangle size={17}/>{error}<button onClick={()=>setError('')}>×</button></div>}{notice&&<div className="alert success"><CheckCircle2 size={17}/>{notice}</div>}
  {!setup?.initialized&&<div className="alert warning"><AlertTriangle size={18}/> Initial opening stock setup is pending. Complete full-case opening stock setup before scanning sales.</div>}
   {page==='Dashboard'&&<><div className="welcome-row"><div><h2>Good day, {profile.email?.split('@')[0]}</h2><p className="muted">Here’s your shop performance for today.</p></div></div><section className="stats-grid dashboard-kpis"><div className="stat-card dark"><div className="stat-head">TOTAL SALES <CircleDollarSign/></div><button type="button" className={"stat-value privacy-amount "+(dashboardMoneyHidden?"is-hidden":"")} onClick={()=>setDashboardMoneyHidden(v=>!v)} aria-label={dashboardMoneyHidden?"Show total sales amount":"Hide total sales amount"} title={dashboardMoneyHidden?"Click to reveal amount":"Click to hide amount"}>{dashboardMoneyHidden?<><span className="privacy-dots" aria-hidden="true">••••••</span><Eye size={16}/></>:<>{money(total)}<EyeOff size={16}/></>}</button><div className="stat-foot">{units} units sold · {transactionCount} transactions</div></div><div className="stat-card profit-feature"><div className="stat-head">TODAY’S GROSS PROFIT <TrendingUp/></div><button type="button" className={"stat-value green privacy-amount "+(dashboardMoneyHidden?"is-hidden":"")} onClick={()=>setDashboardMoneyHidden(v=>!v)} aria-label={dashboardMoneyHidden?"Show gross profit amount":"Hide gross profit amount"} title={dashboardMoneyHidden?"Click to reveal amount":"Click to hide amount"}>{dashboardMoneyHidden?<><span className="privacy-dots" aria-hidden="true">••••••</span><Eye size={16}/></>:<>{money(grossProfitDisplay?.adjusted_gross_profit??0)}<EyeOff size={16}/></>}</button><div className="stat-foot">Only completed sales for {date||"today"} · IST</div></div><div className="stat-card"><div className="stat-head">EXPENSES <Wallet/></div><div className="stat-value red">{money(expenseTotal)}</div><div className="stat-foot">Recorded expenses for this day</div></div><section className="panel low-stock-compact"><div className="panel-head"><div><h3>Godown low stock</h3><p className="muted">Remaining full cases only</p></div><AlertTriangle className="red"/></div>{lowGodown.length?lowGodown.map(row=><div className="low-stock-line" key={row.product.id}><span>{row.product.name}</span><strong className="red">{row.currentCases} cases</strong></div>):<p className="muted small">No Godown low-stock items.</p>}</section></section><div className="content-grid dashboard-content"><section className="panel"><div className="panel-head"><div><h3>Latest sales</h3><p className="muted">Confirmed transactions · newest first</p></div>{syncStatus==='SUBSCRIBED'&&<span className="live-tag"><i/> LIVE</span>}</div>{sales.slice(0,8).length?sales.slice(0,8).map(s=>{const line=items.find(i=>i.sale_id===s.id),p=resolveSaleProduct(line,products);return <div className="sale-row" key={s.id}><div className="sale-icon">{p?.image_url?<><img className="sale-product-image" src={p.image_url} alt={p.name||'Product'} onError={e=>{e.currentTarget.style.display='none';if(e.currentTarget.nextElementSibling)e.currentTarget.nextElementSibling.style.display='grid'}}/><span className="sale-image-fallback" style={{display:'none'}}>{(p?.name||'Product').slice(0,2).toUpperCase()}</span></>:<span className="sale-image-fallback">{(p?.name||'Sale').slice(0,2).toUpperCase()}</span>}</div><div className="sale-desc"><b>{p?.name||line?.product?.name||line?.products?.name||'Product details unavailable'}</b><small>{line?.quantity??1} units · {dateTime(s.created_at)}</small></div><div className="sale-price"><b>{money(s.total_amount)}</b><small>{s.status==='cancelled'?'CANCELLED · '+dateTime(s.cancelled_at):'Recorded '+relative(s.recorded_at||s.created_at,serverNow)}</small>{canCancelSale(s)&&<button className="tiny danger" disabled={busy} onClick={()=>cancelSale(s.id)}>Cancel · 3 min</button>}</div></div>}):<div className="empty"><Boxes/><b>No sales yet</b><span>Completed barcode sales will appear here.</span></div>}</section></div></>}
   {page==='Fridge Inventory'&&<><div className="section-intro"><div><h2>Fridge inventory</h2><p className="muted">Live available stock · sales deduct from fridge only.</p></div></div><div className="summary-strip"><span>Products <b>{fridgeVisibleProducts.length}</b></span><span>Full cases <b>{fridgeStockTotals.totalCases.toLocaleString('en-IN')}</b></span><span>Loose units <b>{fridgeStockTotals.totalLooseUnits.toLocaleString('en-IN')}</b></span><span>Total bottles / packs <b>{fridgeStockTotals.totalUnits.toLocaleString('en-IN')}</b></span><span>Low-stock items <b>{fridgeStockTotals.lowStock}</b></span></div><div className="product-grid">{fridgeProductGroups.length?fridgeProductGroups.map(group=><React.Fragment key={group.brand}><div style={{gridColumn:'1 / -1',display:'flex',alignItems:'center',justifyContent:'space-between',gap:10,marginTop:8,padding:'7px 2px',borderBottom:'1px solid #e8ece6',fontWeight:800,color:'#174d38',fontSize:13}}>{group.brand}<span style={{fontSize:10,fontWeight:600,color:'#87938b'}}>{group.products.length} size{group.products.length===1?'':'s'}</span></div>{group.products.map(p=>productCard(p,'fridge'))}</React.Fragment>):<div className="empty" style={{gridColumn:'1 / -1'}}>No fridge stock available. Add stock or transfer beer to the fridge.</div>}</div></>}
  {page==='Godown Inventory'&&<><div className="section-intro"><div><h2>Godown inventory</h2><p className="muted">Cases and loose units currently held in the godown.</p></div><button className="orange" onClick={()=>document.getElementById('add-stock')?.scrollIntoView({behavior:'smooth'})}><Plus size={18}/> ADD NEW STOCK</button></div><div className="summary-strip"><span>Products <b>{godownVisibleProducts.length}</b></span><span>Full cases <b>{godownStockTotals.totalCases.toLocaleString('en-IN')}</b></span><span>Loose units <b>{godownStockTotals.totalLooseUnits.toLocaleString('en-IN')}</b></span><span>Total units <b>{godownStockTotals.totalUnits.toLocaleString('en-IN')}</b></span><span>Selling potential <b>{money(godownStockTotals.sellingPotential)}</b></span><span>Purchase value <b>{money(godownStockTotals.purchaseValue)}</b></span></div><div className="product-grid">{godownProductGroups.length?godownProductGroups.map(group=><React.Fragment key={group.brand}><div style={{gridColumn:'1 / -1',display:'flex',alignItems:'center',justifyContent:'space-between',gap:10,marginTop:8,padding:'7px 2px',borderBottom:'1px solid #e8ece6',fontWeight:800,color:'#174d38',fontSize:13}}>{group.brand}<span style={{fontSize:10,fontWeight:600,color:'#87938b'}}>{group.products.length} size{group.products.length===1?'':'s'}</span></div>{group.products.map(p=>productCard(p,'godown'))}</React.Fragment>):<div className="empty" style={{gridColumn:'1 / -1'}}>No godown stock available. Add stock to show products here.</div>}</div><section className="panel form-panel" id="add-stock"><h3>Add new stock</h3><form className="form-grid" onSubmit={addStock}><label>Product<select required value={stockForm.product_id} onChange={e=>setStockForm(v=>({...v,product_id:e.target.value}))}><option value="">Choose product</option>{products.map(p=><option key={p.id} value={p.id}>{p.name} · {p.size_ml} ml</option>)}</select></label><label>Cases<input type="number" min="1" step="1" required value={stockForm.cases} onChange={e=>setStockForm({...stockForm,cases:e.target.value})}/></label><button className="orange" disabled={busy||!admin}>{busy?'Saving…':'Confirm stock addition'}</button>{!admin&&<small>Only Super Admin can add godown stock.</small>}</form>{recentGodownAdds.length>0&&<div className="recent-additions"><h4>Recently added · clears after 24 hours</h4>{recentGodownAdds.map((row,index)=><div className="simple-row" key={row.at+'-'+index}><span>{row.name}</span><b>{row.cases} Cases</b></div>)}</div>}</section></>}{page==='Transfer Stock'&&<><section className="panel"><div className="panel-head"><div><h2>Fridge Stock Summary</h2><p className="muted">Read-only stock snapshot · {fridgeSummary?.business_date||date}</p></div><Boxes/></div><div className="summary-strip"><span>Opening Stock Today <b>{fridgeSummary?.opening_stock_today??0} bottles</b></span><span>Current Available <b>{fridgeSummary?.current_fridge_stock??0} bottles</b></span><span>Complimentary Stock <b>{fridgeSummary?.complimentary_stock??0} bottles</b></span></div></section><section className="panel"><div className="panel-head"><div><h3>Individual fridge stock</h3><p className="muted">Current available quantity for each active beer</p></div><Boxes/></div><div className="table-wrap"><table><thead><tr><th>Beer / Product</th><th>Available fridge stock</th></tr></thead><tbody>{products.map(p=><tr key={p.id}><td>{p.name}<small className="block muted">{p.size_ml} ml</small></td><td><b>{bal(p.id,'fridge')} {p.unit_label||'bottles'}</b></td></tr>)}</tbody></table></div></section><section className="panel form-panel"><h2>Transfer stock to fridge</h2><p className="muted">Transfer moves stock only; it does not create a sale.</p><form onSubmit={transfer}><div className="table-wrap"><table><thead><tr><th>Beer / Product</th><th>Godown available</th><th>Cases to transfer</th><th>Loose units to transfer</th></tr></thead><tbody>{products.map(p=>{const available=cases(bal(p.id,'godown'),p.case_capacity);return <tr key={p.id}><td>{p.name}<small className="block muted">{p.size_ml} ml · {p.case_capacity} units per case</small></td><td>{available.cases} cases · {available.loose} loose · {bal(p.id,'godown')} total</td><td><input className="qty-input" aria-label={'Cases to transfer for '+p.name} type="number" min="0" step="1" value={bulkTransfer[p.id]?.cases??''} onChange={e=>setBulkTransfer(current=>({...current,[p.id]:{...(current[p.id]||{}),cases:e.target.value}}))}/></td><td><input className="qty-input" aria-label={'Loose units to transfer for '+p.name} type="number" min="0" max={Math.max(0,p.case_capacity-1)} step="1" value={bulkTransfer[p.id]?.loose??''} onChange={e=>setBulkTransfer(current=>({...current,[p.id]:{...(current[p.id]||{}),loose:e.target.value}}))}/></td></tr>})}</tbody></table></div><label>Transfer notes (optional)<input value={transferNotes} onChange={e=>setTransferNotes(e.target.value)} placeholder="e.g. Evening fridge replenishment"/></label><p className="muted small">Enter cases and/or loose units for one or more products. All selected products transfer together in one database transaction; if any item fails, the whole batch is rolled back.</p><button className="primary" disabled={busy||!setup?.initialized||!Object.values(bulkTransfer).some(value=>Number(value?.cases||0)>0||Number(value?.loose||0)>0)}>{busy?'Transferring…':'Confirm bulk transfer'}</button>{!setup?.initialized&&<small>Complete one-time opening stock setup first.</small>}</form>{recentTransfers.length>0&&<div className="recent-additions"><h4>Recently transferred · clears after 24 hours</h4>{recentTransfers.map((row,index)=><div className="simple-row" key={row.at+'-'+index}><span>{row.name}</span><b>{row.cases} Cases · {row.loose||0} Loose</b></div>)}</div>}</section></>}
  {page==='Scanner Test'&&admin&&<section className="panel scanner-test"><div className="panel-head"><div><h2>Scanner test</h2><p className="muted">Diagnostic mode only — it never creates a sale or changes stock.</p></div><FlaskConical/></div><div className="scanner-status-card"><span className="status-indicator waiting"/><div><b>{scanner?.enabled?'Ready to Scan':'Scanner Disabled'}</b><small>{scanner?.enabled?'Waiting for scanner input · physical USB connection cannot be verified by the browser':'Enable barcode scanning in Scanner Settings to begin'}</small></div></div><form onSubmit={e=>{e.preventDefault();doScan(scanText,true)}} className="scan-form"><input ref={scanRef} autoFocus value={scanText} onChange={e=>setScanText(e.target.value)} placeholder="Scan any product barcode here" inputMode="numeric"/><button className="primary">TEST BARCODE</button></form>{scanResult&&<div className={'scan-result large '+(scanResult.ok?'good':'bad')}>{scanResult.ok?<CheckCircle2/>:<XCircle/>}<div><b>{scanResult.message}</b><small>Raw: {scanResult.raw} · Normalized: {scanResult.code}</small>{scanResult.product&&<small>{scanResult.product.name} · {scanResult.product.size_ml} ml · {money(scanResult.product.selling_price)}</small>}</div></div>}<p className="muted small">A successful test identifies the product only. It never creates a sale or changes stock.</p></section>}
  {page==='Reports'&&<><div className="section-intro"><div><h2>Business reports</h2><p className="muted">Server-side totals for all saved transactions · India business dates.</p></div><input type="date" value={reportDate} onChange={e=>setReportDate(e.target.value)}/></div><div className="report-tabs">{[['day','Daily'],['week','Weekly'],['month','Monthly'],['year','Yearly'],['custom','Custom range']].map(([v,l])=><button className={reportMode===v?'selected':''} onClick={()=>setReportMode(v)}>{l}</button>)}</div>{reportMode==='custom'&&<div className="custom-dates"><label>From<input type="date" value={customStart} onChange={e=>setCustomStart(e.target.value)}/></label><label>To<input type="date" value={customEnd} onChange={e=>setCustomEnd(e.target.value)}/></label></div>}{reportLoading&&<div className="panel muted" role="status">Loading report data…</div>}{!reportLoading&&!reportData&&<div className="panel empty">Select a valid report date range to load actual sales data.</div>}{reportData&&<><div className="report-period muted">{reportData.start_date} → {reportData.end_date}</div><section className="stats-grid"><div className="stat-card"><div className="stat-head">TOTAL SALES</div><div className="stat-value">{money(reportData.sales)}</div><div className="stat-foot">{reportData.transactions} transactions</div></div><div className="stat-card"><div className="stat-head">UNITS SOLD</div><div className="stat-value">{reportData.units}</div></div><div className="stat-card"><div className="stat-head">GROSS PROFIT</div><div className="stat-value green">{money(reportData.gross_profit)}</div><div className="stat-foot">Sales less cost of goods</div></div></section><section className="panel"><h3>Sales by day</h3>{reportData.daily?.length?reportData.daily.map(d=><div className="report-bar-row"><span>{d.date}</span><div className="report-bar-track"><i style={{width:(100*Number(d.sales)/Math.max(1,...reportData.daily.map(x=>Number(x.sales))))+'%'}}/></div><b>{money(d.sales)}</b><small>{d.units} units</small></div>):<div className="empty">No sales in this period.</div>}</section><section className="panel"><h3>Inventory forecast</h3><p className="muted">Estimated days of stock remaining using current Godown + Fridge stock and average completed sales in the selected report period ({reportData.start_date} to {reportData.end_date}). This is an estimate, not a purchase order.</p><div className="table-wrap"><table><thead><tr><th>Product</th><th>Current stock</th><th>Average sold / day</th><th>Estimated cover</th></tr></thead><tbody>{(reportData.products||[]).map(p=>{const available=bal(p.product_id,'godown')+bal(p.product_id,'fridge');const days=Math.max(1,Math.round((Date.parse(reportData.end_date+'T00:00:00Z')-Date.parse(reportData.start_date+'T00:00:00Z'))/86400000)+1);const rate=Number(p.units||0)/days;const cover=rate>0?Math.floor(available/rate):null;return <tr key={p.product_id}><td>{p.name}</td><td>{available} bottles</td><td>{rate.toFixed(1)}</td><td>{rate<=0?'No sales in period':available<=0?'Out of stock':cover+' days'}</td></tr>})}</tbody></table></div></section><section className="panel"><h3>Product ranking</h3><div className="table-wrap"><table><thead><tr><th>Product</th><th>Units</th><th>Revenue</th><th>Product profit</th></tr></thead><tbody>{(reportData.products||[]).map(p=><tr><td>{p.name}</td><td>{p.units}</td><td>{money(p.sales)}</td><td>{money(p.profit)}</td></tr>)}</tbody></table></div></section><section className="panel"><div className="panel-head"><div><h3>Sales by Hours</h3><p className="muted">Actual completed sales · India Standard Time</p></div><ChartNoAxesCombined/></div><div className="hourly-sales-chart" role="img" aria-label="24-hour sales chart based on completed transactions">{Array.from({length:24},(_,hour)=>{const item=(reportData.hourly||[]).find(row=>Number(row.hour)===hour),amount=Number(item?.sales||0),units=Number(item?.units||0),peak=Math.max(1,...(reportData.hourly||[]).map(row=>Number(row.sales||0)));return <div className="hourly-sales-column" key={hour} title={formatIndiaHour(hour)+' · '+money(amount)+' · '+units+' units'}><div className="hourly-sales-bar-area"><i style={{height:(amount>0?Math.max(4,amount/peak*100):0)+'%'}}/></div><span>{formatIndiaHour(hour)}</span><b>{amount>0?'₹'+new Intl.NumberFormat('en-IN',{notation:'compact',maximumFractionDigits:1}).format(amount):'—'}</b></div>})}</div>{!(reportData.hourly||[]).some(h=>Number(h.sales)>0)&&<p className="muted small">No completed sales in this selected period. The 24-hour time axis is still shown.</p>}</section></>}</>}
  {page==='Expenses'&&<><section className="panel form-panel"><h2>Add expense</h2><form className="form-grid" onSubmit={addExpense}><label>Amount (₹)<input required type="number" min=".01" step=".01" value={expenseForm.amount} onChange={e=>setExpenseForm({...expenseForm,amount:e.target.value})}/></label><label>Category<select value={expenseForm.category} onChange={e=>setExpenseForm({...expenseForm,category:e.target.value})}>{['electricity','rent','transport','staff','other'].map(x=><option>{x}</option>)}</select></label><label className="wide">Description<input value={expenseForm.description} onChange={e=>setExpenseForm({...expenseForm,description:e.target.value})}/></label><button className="primary" disabled={busy}>{busy?'Saving…':'Save expense'}</button></form></section><section className="panel"><h3>Expense history</h3>{expenses.filter(e=>e.expense_date===date).map(e=><div className="simple-row"><span>{e.category} · {e.description||e.expense_date}</span><b className="red">{money(e.amount)}</b></div>)}{!expenses.some(e=>e.expense_date===date)&&<div className="empty">No expenses recorded for this date.</div>}</section></>}
  {page==='Admin Panel'&&!admin&&<section className="panel"><h2>Admin access required</h2><p className="muted">This account has Management access. Sign out and sign in with the Super Admin account to manage products, discontinue beers and change protected settings.</p></section>}
  {page==='Admin Panel'&&admin&&<><div className="stats-grid"><div className="stat-card"><div className="stat-head">PRODUCTS</div><div className="stat-value">{products.length}</div></div><div className="stat-card"><div className="stat-head">DATABASE STATUS</div><div className="stat-value green">Connected</div></div><div className="stat-card"><div className="stat-head">SETUP STATUS</div><div className="stat-value">{setup?.initialized?'Complete':'Pending'}</div></div><div className="stat-card"><div className="stat-head">USER ROLE</div><div className="stat-value">Super Admin</div></div></div><section className="panel"><h3>Database & storage usage</h3>{health?<><div className="usage-row"><span>Database</span><b>{(health.database_bytes/1048576).toFixed(1)} MB / {(health.database_limit_bytes/1048576).toFixed(0)} MB</b></div><div className="usage-track"><i style={{width:Math.min(100,100*health.database_bytes/health.database_limit_bytes)+'%'}}/></div><div className="diagnostic-grid"><div><span className="eyebrow">STORAGE BUCKETS</span><b>{health.storage_buckets}</b></div><div><span className="eyebrow">STORAGE OBJECTS</span><b>{health.storage_objects}</b></div><div><span className="eyebrow">IMAGE STORAGE</span><b>{(health.storage_bytes/1048576).toFixed(2)} MB used</b></div><div><span className="eyebrow">SAVED SALES</span><b>{health.sales}</b></div></div></>:<p className="muted">Loading verified usage metrics…</p>}<p className="muted small">Storage quota is separate from database quota. Product images are kept in the Supabase product-images bucket.</p></section><section className="panel"><h3>System administration</h3><p className="muted">Catalogue and scanner controls are protected by database role checks.</p><button className="secondary" onClick={()=>setPage('Scanner Settings')}>Open scanner settings</button></section><section className="panel"><h3>Scheduled analytics · Daily</h3><p className="muted">Daily business snapshots are saved automatically at 12:10 AM India time. Each date is upserted, so reruns do not create duplicate reports.</p>{analyticsLoading?<p className="muted">Loading scheduled analytics…</p>:scheduledAnalytics.length?<div className="table-wrap"><table><thead><tr><th>Business date</th><th>Sales</th><th>Gross profit</th><th>Expenses</th><th>Transactions</th><th>Units</th></tr></thead><tbody>{scheduledAnalytics.map(row=><tr key={row.business_date}><td>{row.business_date}</td><td>{money(row.sales)}</td><td>{money(row.gross_profit)}</td><td>{money(row.expenses)}</td><td>{row.transactions}</td><td>{row.units}</td></tr>)}</tbody></table></div>:<p className="muted">No daily snapshots yet. The first scheduled snapshot runs at 12:10 AM IST.</p>}</section><section className="panel"><h3>One-time opening stock setup</h3>{setup?.initialized?<div className="alert success">Opening stock was initialized on {setup.starting_date}. This wizard is locked.</div>:<><p className="muted">Enter actual opening godown stock as full cases plus loose bottles / packs.</p><form onSubmit={initialize}><div className="table-wrap"><table><thead><tr><th>Product</th><th>Godown cases</th><th>Loose units</th></tr></thead><tbody>{products.map(p=><tr key={p.id}><td>{p.name}<small className="block muted">{p.size_ml} ml · {p.case_capacity} units per case</small></td><td><input className="qty-input" type="number" min="0" step="1" value={opening[p.id]?.g??''} onChange={e=>setOpening(o=>({...o,[p.id]:{...o[p.id],g:e.target.value}}))}/></td><td><input className="qty-input" type="number" min="0" max={Math.max(0,p.case_capacity-1)} step="1" value={opening[p.id]?.loose??''} onChange={e=>setOpening(o=>({...o,[p.id]:{...o[p.id],loose:e.target.value}}))}/></td></tr>)}</tbody></table></div><p className="muted small">Fridge stock is initialized separately below. The database locks this one-time opening setup after confirmation.</p><button className="primary" disabled={busy}>{busy?'Saving…':'Confirm and initialize stock'}</button></form></>}</section></>}
{page==='Admin Panel'&&admin&&<section className="panel form-panel"><div className="panel-head"><h3>Manage Beers / Add New Beer</h3><button type="button" className="secondary" onClick={()=>setManageBeersOpen(v=>!v)}>{manageBeersOpen?'Close Form':'Add New Beer'}</button></div>{manageBeersOpen&&<><div className="form-grid"><label className="wide">Edit existing beer<select value={productEdit.id||''} onChange={e=>{setManageBeersOpen(true);const p=adminProducts.find(x=>x.id===e.target.value);setProductEdit(p?{id:p.id,name:p.name,barcode:p.barcode,case_capacity:String(p.case_capacity),selling_price:String(p.selling_price),purchase_cost:String(p.purchase_cost),godown_low_stock:String(p.godown_low_stock),fridge_low_stock:String(p.fridge_low_stock),fridge_reminder_enabled:p.fridge_reminder_enabled!==false,image_url:p.image_url||'',case_image_url:p.case_image_url||'',is_active:p.is_active}:emptyBeerForm());setBeerImageFile(null);setCaseImageFile(null)}}><option value="">Add a new beer instead</option>{adminProducts.map(p=><option key={p.id} value={p.id}>{p.name}{p.is_active?'':' · Inactive'}{p.barcode_is_placeholder?' · PLACEHOLDER BARCODE':''}</option>)}</select></label><div className="wide"><button type="button" className="secondary" onClick={()=>{setManageBeersOpen(true);setProductEdit(emptyBeerForm());setBeerImageFile(null);setCaseImageFile(null)}}>+ Add New Beer</button></div></div><form className="form-grid" onSubmit={saveBeer}><label>Product Name<input required maxLength="120" value={productEdit.name} onChange={e=>setProductEdit({...productEdit,name:e.target.value})}/></label><label>Barcode Number<input required inputMode="numeric" pattern="[0-9]{8,64}" value={productEdit.barcode} onChange={e=>setProductEdit({...productEdit,barcode:e.target.value.replace(/\D/g,'')})}/>{isPlaceholderBarcode(productEdit.barcode)&&<small className="muted">PLACEHOLDER BARCODE · replace with verified manufacturer barcode when available.</small>}</label><label>Units per Case<input type="number" min="1" step="1" required value={productEdit.case_capacity} onChange={e=>setProductEdit({...productEdit,case_capacity:e.target.value})}/></label><label>Selling Price (₹)<input type="number" min="0" step=".01" required value={productEdit.selling_price} onChange={e=>setProductEdit({...productEdit,selling_price:e.target.value})}/></label><label>Purchase Cost (₹)<input type="number" min="0" step=".01" required value={productEdit.purchase_cost} onChange={e=>setProductEdit({...productEdit,purchase_cost:e.target.value})}/></label><label>Godown Low-Stock Threshold<input type="number" min="0" step="1" required value={productEdit.godown_low_stock} onChange={e=>setProductEdit({...productEdit,godown_low_stock:e.target.value})}/></label><label>Fridge Low-Stock Threshold<input type="number" min="0" step="1" required value={productEdit.fridge_low_stock} onChange={e=>setProductEdit({...productEdit,fridge_low_stock:e.target.value})}/></label><label className="wide reminder-toggle"><span>Evening fridge reminder</span><span className="muted small">Include this beer in the 8:30 PM–10:00 PM IST reminder.</span><input type="checkbox" checked={Boolean(productEdit.fridge_reminder_enabled)} onChange={e=>setProductEdit({...productEdit,fridge_reminder_enabled:e.target.checked})}/></label>{!productEdit.id&&<><label>Initial Godown Stock (bottles)<input type="number" min="0" step="1" value={productEdit.initial_godown_quantity} onChange={e=>setProductEdit({...productEdit,initial_godown_quantity:e.target.value})}/></label><label>Initial Fridge Stock (bottles)<input type="number" min="0" step="1" value={productEdit.initial_fridge_quantity} onChange={e=>setProductEdit({...productEdit,initial_fridge_quantity:e.target.value})}/></label></>}<label>Beer Image (PNG / JPG / WebP, max 4 MB)<input type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>setBeerImageFile(e.target.files?.[0]||null)}/>{beerImageFile&&<small className="muted">Selected: {beerImageFile.name}</small>}</label><label>Case Image (Godown display · PNG / JPG / WebP, max 4 MB)<input type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>setCaseImageFile(e.target.files?.[0]||null)}/>{caseImageFile&&<small className="muted">Selected: {caseImageFile.name}</small>}</label><button className="primary" disabled={busy}>{busy?'Saving…':productEdit.id?'Save Beer Details':'Add New Beer'}</button><button type="button" className="secondary" onClick={()=>{setProductEdit(emptyBeerForm());setBeerImageFile(null);setCaseImageFile(null)}}>Reset Form</button>{productEdit.id&&<button type="button" className="secondary" onClick={async()=>{setBusy(true);try{await invoke('set_product_active',{p_product_id:productEdit.id,p_is_active:!productEdit.is_active});say(productEdit.is_active?'Beer discontinued':'Beer reactivated');setProductEdit({...productEdit,is_active:!productEdit.is_active});await refresh()}catch(e){fail(e)}finally{setBusy(false)}}}>{productEdit.is_active?'Discontinue Beer':'Reactivate Beer'}</button>}</form></>}</section>}{page==='Admin Panel'&&admin&&<section className="panel form-panel"><h3>First-time Fridge Stock Setup</h3>{fridgeSummary?.setup_complete?<div className="alert success">Fridge opening stock setup is complete. Daily opening snapshots are recorded automatically.</div>:<><p className="muted">Enter actual quantities already present in the fridge. This one-time opening entry does not deduct Godown stock or create a transfer.</p><form onSubmit={initializeFridge}><div className="table-wrap"><table><thead><tr><th>Product</th><th>Fridge cases</th><th>Loose bottles</th></tr></thead><tbody>{products.map(p=><tr key={p.id}><td>{p.name}<small className="block muted">{p.case_capacity} bottles/case · Godown {bal(p.id,'godown')}</small></td><td><input className="qty-input" type="number" min="0" step="1" value={fridgeOpening[p.id]?.cases??''} onChange={e=>setFridgeOpening(o=>({...o,[p.id]:{...o[p.id],cases:e.target.value}}))}/></td><td><input className="qty-input" type="number" min="0" step="1" value={fridgeOpening[p.id]?.loose??''} onChange={e=>setFridgeOpening(o=>({...o,[p.id]:{...o[p.id],loose:e.target.value}}))}/></td></tr>)}</tbody></table></div><label>Complimentary stock (bottles)<input type="number" min="0" step="1" value={fridgeComplimentary} onChange={e=>setFridgeComplimentary(e.target.value)}/></label><button className="primary" disabled={busy||!setup?.initialized}>{busy?'Saving…':'Initialize fridge stock'}</button>{!setup?.initialized&&<small>Complete Godown opening stock setup first.</small>}</form></>}</section>}
{page==='Admin Panel'&&admin&&<section className="panel form-panel">
 <h3>Complimentary</h3><p className="muted">Select a beer and quantity. The app records the current time automatically, deducts Fridge stock, and never creates a sale, revenue or profit entry.</p>
 <form className="form-grid" onSubmit={submitComplimentary}>
  <label>Beer / Product<select required value={complimentaryForm.product_id} onChange={e=>setComplimentaryForm(v=>({...v,product_id:e.target.value}))}><option value="">Select beer</option>{products.map(p=><option key={p.id} value={p.id}>{p.name} · Fridge {bal(p.id,'fridge')}</option>)}</select></label>
  <label>Quantity (bottles)<input type="number" min="1" step="1" required value={complimentaryForm.quantity} onChange={e=>setComplimentaryForm(v=>({...v,quantity:e.target.value}))}/></label>
  <button className="primary" disabled={busy}>{busy?'Saving…':'Submit Complimentary Entry'}</button>
 </form>

 </section>}
{page==='Admin Panel'&&admin&&<section className="panel form-panel"><h3>Total Profit Adjustment</h3><p className="muted">Set an exact total profit. This records an audited adjustment; every future sale continues adding its actual profit automatically.</p><form className="form-grid" onSubmit={saveTotalProfit}><label>Total Profit (₹)<input type="number" min="0" step="0.01" value={profitInput} onChange={e=>setProfitInput(e.target.value)} required/></label><button className="primary" disabled={busy||profitInput==='' }>{busy?'Saving…':'Save Total Profit'}</button></form></section>}{page==='Admin Panel'&&admin&&<section className="panel form-panel"><h3>Gross Profit Adjustment</h3><p className="muted">Select the percentage used only for the dashboard gross-profit display. The original sales, purchase costs and profit ledger are not changed.</p><form className="form-grid" onSubmit={saveProfitPercentage}><label>Adjustment Percentage<select value={profitPercentInput} onChange={e=>setProfitPercentInput(e.target.value)}>{[0,10,20,30,40,50,60].map(value=><option key={value} value={String(value)}>{value}%</option>)}</select></label><div className="muted">Selected percentage: <b>{profitPercentInput}%</b></div><button className="primary" disabled={busy}>{busy?'Saving…':'Save Adjustment'}</button></form></section>}
{page==='Scanner Settings'&&admin&&<ScannerSettings scanner={scanner} invoke={invoke} refresh={refresh} say={say} fail={fail} busy={busy} setBusy={setBusy}/>}
  {page==='Admin Panel'&&admin&&<section className="panel form-panel"><h3>Manual Beer Sale</h3><p className="muted">Quick entry for a missed scanner sale. Only choose the beer, unit, quantity and time.</p><form className="form-grid" onSubmit={submitManualSale}><label>Beer<select required value={manualSale.product_id} onChange={e=>setManualSale(v=>({...v,product_id:e.target.value,unit:'unit'}))}><option value="">Select beer</option>{products.map(p=><option key={p.id} value={p.id}>{p.name} · Fridge {bal(p.id,'fridge')}</option>)}</select></label><label>Unit<select value={manualSale.unit} onChange={e=>setManualSale(v=>({...v,unit:e.target.value}))}><option value="unit">Single unit</option>{products.find(p=>p.id===manualSale.product_id)?.case_capacity>1&&<option value="case">Full case ({products.find(p=>p.id===manualSale.product_id).case_capacity} units)</option>}</select></label><label>Quantity<input type="number" min="1" step="1" required value={manualSale.quantity} onChange={e=>setManualSale(v=>({...v,quantity:e.target.value}))}/></label><label>Sale time · last 3 hours<select required value={manualSale.minutesAgo} onChange={e=>setManualSale(v=>({...v,minutesAgo:e.target.value}))}>{Array.from({length:13},(_,index)=>index*15).map(minutes=>{const value=String(minutes);const at=new Date(estimatedServerNow-minutes*60000).toISOString();return <option key={value} value={value}>{minutes===0?'Now':minutes+' min ago'} · {dateTime(at)}</option>})}</select></label><button className="primary" disabled={busy||!setup?.data_epoch}>{busy?'Saving…':'Save Sale'}</button></form></section>}{salePopup?.kind==='success'&&page!=='Scanner Test'&&<div className={'sale-success-overlay '+(salePopup.closing?'closing':'')} role="presentation" aria-live="polite"><div className="sale-beer-stage"><div className="sale-beer-glow"/><i className="sale-beer-ring"/><i className="sale-beer-ring second"/>{salePopup.product?.image_url?<img className="sale-beer-bottle" src={salePopup.product.image_url} alt={salePopup.product.name||'Beer'}/>:<div className="sale-beer-bottle sale-beer-fallback"><Beer size={170} strokeWidth={1.2}/></div>}<div className="sale-beer-price">{money(salePopup.product?.selling_price)}</div>{Array.from({length:22},(_,i)=>{const angle=i*2.399;return <i key={'bubble'+i} className="sale-beer-bubble" style={{left:(8+(i*37)%84)+'%',width:(6+(i*7)%13)+'px',height:(6+(i*7)%13)+'px',animationDelay:(.25+(i%8)*.17)+'s',animationDuration:(1.4+(i%5)*.22)+'s','--bubble-x':Math.round(Math.sin(angle)*42)+'px'}}/>})}{Array.from({length:18},(_,i)=>{const angle=i/18*Math.PI*2,r=145+(i%4)*20;return <i key={'spark'+i} className="sale-beer-spark" style={{'--spark-x':Math.cos(angle)*r+'px','--spark-y':Math.sin(angle)*r+'px',animationDelay:(.25+(i%4)*.04)+'s',background:['#ffd54a','#ff5a3c','#fff','#4fc3f7','#ffb300'][i%5]}}/>})}</div></div>}
  <footer>YASH BEER SHOP <span>· Secure business workspace · India Standard Time</span></footer>
  </main>
 </div>
}
function ScannerSettings({scanner,invoke,refresh,say,fail,busy,setBusy}){
 const [s,setS]=useState(scanner||{});useEffect(()=>setS(scanner||{}),[scanner]);
 const save=async e=>{e.preventDefault();setBusy(true);try{await invoke('update_scanner_settings',{p_enabled:s.enabled,p_auto_sale:true,p_sound_enabled:s.sound_enabled,p_auto_focus:s.auto_focus,p_success_notifications:s.success_notifications,p_input_mode:s.input_mode,p_prefix:s.prefix||'',p_suffix:s.suffix,p_completion_timeout_ms:Number(s.completion_timeout_ms),p_min_length:Number(s.min_length),p_max_length:Number(s.max_length),p_duplicate_prevention_enabled:!!s.duplicate_prevention_enabled,p_duplicate_window_ms:Number(s.duplicate_window_ms||0),p_min_scan_interval_ms:Number(s.min_scan_interval_ms||0),p_processing_delay_ms:Number(s.processing_delay_ms||0)});say('Scanner settings saved securely');await refresh()}catch(e){fail(e)}finally{setBusy(false)}};
 const toggle=(key,label,desc)=><label className="toggle-row"><span><b>{label}</b><small>{desc}</small></span><input type="checkbox" checked={!!s[key]} onChange={e=>setS({...s,[key]:e.target.checked})}/></label>;
 return <section className="panel form-panel"><div className="panel-head"><div><h2>Scanner settings</h2><p className="muted">Protected configuration · Super Admin only</p></div><ShieldCheck/></div><div className="diagnostic-grid"><div><span className="eyebrow">MODEL</span><b>ATPOS AT-1100LW</b></div><div><span className="eyebrow">INPUT STATUS</span><b>Keyboard input ready for testing</b></div><div><span className="eyebrow">LAST SCAN</span><b>Available in diagnostics</b></div><div><span className="eyebrow">CONNECTION</span><b>Physical USB status not detectable</b></div></div><form onSubmit={save}>{toggle('enabled','Enable barcode scanning','Allow barcode scans in the application.')}<div className="toggle-row"><span><b>Automatic sale after valid scan</b><small>Always on · each valid scan records a fridge sale immediately.</small></span><b className="status">ON</b></div>{toggle('sound_enabled','Sound feedback','Browser sound may be restricted by device settings.')}{toggle('auto_focus','Automatic scanner focus','Keep the diagnostic field ready for scanning.')}{toggle('success_notifications','In-app success confirmation','Show a confirmation inside the app after database commit. Phone push alerts are controlled separately in the top bar.')}<div className="form-grid"><label>Input mode<select value={s.input_mode||'keyboard_wedge'} onChange={e=>setS({...s,input_mode:e.target.value})}><option value="keyboard_wedge">USB HID keyboard</option><option value="manual">Manual only</option></select></label><label>Suffix<select value={s.suffix||'Enter'} onChange={e=>setS({...s,suffix:e.target.value})}><option>Enter</option><option>Tab</option><option>None</option></select></label><label>Prefix<input value={s.prefix||''} onChange={e=>setS({...s,prefix:e.target.value})}/></label><label>Idle fallback after last scanner character (ms)<input type="number" min="150" max="2000" value={s.completion_timeout_ms??350} onChange={e=>setS({...s,completion_timeout_ms:e.target.value})}/></label><label>Minimum barcode length<input type="number" min="1" max="64" value={s.min_length||8} onChange={e=>setS({...s,min_length:e.target.value})}/></label><label>Maximum barcode length<input type="number" min="1" max="64" value={s.max_length||18} onChange={e=>setS({...s,max_length:e.target.value})}/></label><label>Duplicate prevention window (ms)<input type="number" min="0" max="10000" value={s.duplicate_window_ms??350} onChange={e=>setS({...s,duplicate_window_ms:e.target.value})}/></label><label>Minimum scan interval (ms)<input type="number" min="0" max="10000" value={s.min_scan_interval_ms??0} onChange={e=>setS({...s,min_scan_interval_ms:e.target.value})}/></label><label>Processing delay (ms)<input type="number" min="0" max="5000" value={s.processing_delay_ms??0} onChange={e=>setS({...s,processing_delay_ms:e.target.value})}/></label></div>{toggle('duplicate_prevention_enabled','Prevent accidental duplicate scans','Ignore the same barcode only within the configured duplicate window.')}<button className="primary" disabled={busy}>{busy?'Saving…':'Save scanner settings'}</button></form><div className="guide"><h3>AT-1100LW connection guide</h3><ol><li>Plug the wireless USB receiver into the laptop.</li><li>Switch on the scanner and check its battery.</li><li>Open Scanner Test and click the scan field.</li><li>Scan one of your product barcodes and check the complete digits.</li></ol><p className="muted">A browser can detect incoming keyboard characters, but cannot reliably confirm physical USB hardware connectivity.</p></div></section>
}
class ShopErrorBoundary extends React.Component {
 constructor(props){super(props);this.state={failed:false}}
 static getDerivedStateFromError(){return {failed:true}}
 componentDidCatch(error,info){console.error('Shop UI rendering error',error,info)}
 render(){if(this.state.failed)return <div className="loading"><section className="login-card startup-error" role="alert"><AlertTriangle size={28}/><h2>The shop screen hit an unexpected error</h2><p>Your saved business data is unchanged. Restart the app to recover.</p><button className="primary full" onClick={()=>window.location.reload()}>Restart app</button></section></div>;return this.props.children}
}
createRoot(document.getElementById('root')).render(<ShopErrorBoundary><App/></ShopErrorBoundary>);
// The service worker is registered only after the user enables phone notifications.