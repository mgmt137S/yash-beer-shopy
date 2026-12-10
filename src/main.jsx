import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createClient } from '@supabase/supabase-js';
import { LayoutDashboard, Beer, Package, Warehouse, ArrowLeftRight, ChartNoAxesCombined, Settings, LogOut, ScanBarcode, Plus, RefreshCw, AlertTriangle, CheckCircle2, XCircle, Wallet, TrendingUp, Boxes, Menu, X, CalendarDays, CircleDollarSign, ShieldCheck, LoaderCircle, FlaskConical } from 'lucide-react';
import './style.css';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './supabase-config.js';
import { createTimeoutFetch, withTimeout, describeConnectionError } from './startup-utils.js';
import { offlineQueue, requestPersistentStorage } from './offline-queue.js';
import { sortByGodownStock, getGodownLowStockCases } from './inventory-utils.js';
import { formatIndiaDateTime, formatIndiaHour, isWithinSaleCancellationWindow } from './time-utils.js';
import { isConfirmedBarcodeSale, resolveSaleProduct } from './sale-utils.js';

const supabase=SUPABASE_URL&&SUPABASE_PUBLISHABLE_KEY?createClient(SUPABASE_URL,SUPABASE_PUBLISHABLE_KEY,{global:{fetch:createTimeoutFetch(15000)}}):null;
const money=n=>'₹'+Number(n||0).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
const dateTime=formatIndiaDateTime;

const relative=(v,now=Date.now())=>{const t=Date.parse(v);if(!Number.isFinite(t))return 'Time unavailable';const m=Math.max(0,Math.floor((now-t)/60000));return m<1?'Now':m<60?m+' min ago':m<1440?Math.floor(m/60)+' hour'+(Math.floor(m/60)===1?'':'s')+' ago':Math.floor(m/1440)+' days ago'};
const cases=(qty,cap)=>({cases:Math.floor((qty||0)/cap),loose:(qty||0)%cap});
const stockState=(qty,low,reorder)=>qty===0?'Out of Stock':qty<=reorder?'Reorder':qty<=low?'Low Stock':'OK';
const nav=[['Dashboard',LayoutDashboard],['Godown Inventory',Warehouse],['Transfer Stock',ArrowLeftRight],['Scanner Test',ScanBarcode],['Reports',ChartNoAxesCombined],['Expenses',Wallet]];
const PLACEHOLDER_BARCODES=new Set(['1111111111','0000000000','2222222222','2222222232','3333333333']);
const isPlaceholderBarcode=value=>PLACEHOLDER_BARCODES.has(String(value||'').trim());
const emptyBeerForm=()=>({id:null,name:'',barcode:'',case_capacity:'12',selling_price:'',purchase_cost:'',image_url:'',case_image_url:'',godown_low_stock:'0',fridge_low_stock:'0',initial_godown_quantity:'0',initial_fridge_quantity:'0'});
function App(){
 const [authMode,setAuthMode]=useState('login');
 const [session,setSession]=useState(null),[profile,setProfile]=useState(null),[page,setPage]=useState('Dashboard'),[products,setProducts]=useState([]),[balances,setBalances]=useState([]),[sales,setSales]=useState([]),[items,setItems]=useState([]),[expenses,setExpenses]=useState([]),[scanner,setScanner]=useState(null),[setup,setSetup]=useState(null),[loading,setLoading]=useState(true),[authReady,setAuthReady]=useState(false),[authError,setAuthError]=useState(''),[syncStatus,setSyncStatus]=useState('CONNECTING'),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[email,setEmail]=useState(''),[password,setPassword]=useState(''),[search,setSearch]=useState(''),[mobileOpen,setMobileOpen]=useState(false);
 const [scanText,setScanText]=useState(''),[scanResult,setScanResult]=useState(null),[scanBusy,setScanBusy]=useState(false),[salePopup,setSalePopup]=useState(null),[reportDate,setReportDate]=useState(''),[reportMode,setReportMode]=useState('day'),[reportData,setReportData]=useState(null),[customStart,setCustomStart]=useState(''),[customEnd,setCustomEnd]=useState(''),[expenseForm,setExpenseForm]=useState({amount:'',category:'electricity',description:''}),[stockForm,setStockForm]=useState({product_id:'',cases:'',unit_cost:'',supplier:'',invoice_reference:'',notes:''}),[transferForm,setTransferForm]=useState({product_id:'',cases:''}),[opening,setOpening]=useState({}),[productEdit,setProductEdit]=useState(emptyBeerForm()),[beerImageFile,setBeerImageFile]=useState(null),[caseImageFile,setCaseImageFile]=useState(null),[adminProducts,setAdminProducts]=useState([]),[pendingScans,setPendingScans]=useState([]),[queueSyncing,setQueueSyncing]=useState(false),[offlineMode,setOfflineMode]=useState(false),[isOnline,setIsOnline]=useState(typeof navigator==='undefined'?true:navigator.onLine),[health,setHealth]=useState(null),[fridgeSummary,setFridgeSummary]=useState(null),[totalProfit,setTotalProfit]=useState(null),[dashboardSummary,setDashboardSummary]=useState(null),[serverNow,setServerNow]=useState(0),[fridgeOpening,setFridgeOpening]=useState({}),[fridgeComplimentary,setFridgeComplimentary]=useState('0'),[complimentaryInput,setComplimentaryInput]=useState('0'),[profitInput,setProfitInput]=useState(''),[manualSale,setManualSale]=useState({product_id:'',quantity:'1',hourValue:''}),[resetConfirmation,setResetConfirmation]=useState('');
 const scanRef=useRef(null),scannerCaptureRef=useRef(null),scanBuffer=useRef(''),scanTimer=useRef(null),salePopupTimer=useRef(null),salePopupExitTimer=useRef(null),scanProcessingRef=useRef(false),lastScanRef=useRef({code:'',at:0}),scanQueueRef=useRef(Promise.resolve()),lastProcessedScanAtRef=useRef(0),manualSaleInFlightRef=useRef(false),profileLoadedRef=useRef(false),refreshInFlight=useRef(null),refreshQueuedRef=useRef(false),optionalInFlight=useRef(false),authCheckInFlight=useRef(null),authEventSequence=useRef(0),queueSyncInFlight=useRef(null);
 const admin=profile?.role==='super_admin';
 const date=dashboardSummary?.business_date||(serverNow?new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date(serverNow)):'');
 const say=(s)=>{setNotice(s);setTimeout(()=>setNotice(''),3500)};
 const fail=e=>setError(e?.message||String(e));
  const showScanPopup=payload=>{clearTimeout(salePopupTimer.current);clearTimeout(salePopupExitTimer.current);setSalePopup({...payload,closing:false});salePopupTimer.current=setTimeout(()=>{setSalePopup(current=>current?{...current,closing:true}:null);salePopupExitTimer.current=setTimeout(()=>setSalePopup(null),350)},payload.kind==='success'?2650:payload.kind==='pending'?3400:3800)};
  const closeScanPopup=()=>{clearTimeout(salePopupTimer.current);clearTimeout(salePopupExitTimer.current);setSalePopup(current=>current?{...current,closing:true}:null);salePopupExitTimer.current=setTimeout(()=>setSalePopup(null),220)};
  useEffect(()=>()=>{clearTimeout(salePopupTimer.current);clearTimeout(salePopupExitTimer.current)},[]);
  const createScanId=()=>{try{if(globalThis.crypto?.randomUUID)return globalThis.crypto.randomUUID();if(globalThis.crypto?.getRandomValues){const bytes=new Uint8Array(16);globalThis.crypto.getRandomValues(bytes);bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;return [...bytes].map((v,i)=>`${v.toString(16).padStart(2,'0')}${[3,5,7,9].includes(i)?'-':''}`).join('')}}catch{}return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const r=Math.random()*16|0;return (c==='x'?r:(r&3|8)).toString(16)})};
 async function restoreOfflineSnapshot(userId=null){
  try{
   const cached=await offlineQueue.readSnapshot();
   if(!cached?.profile||(userId&&cached.profile.id!==userId))return false;
   setProducts(cached.products||[]);setAdminProducts(cached.adminProducts||cached.products||[]);
   setBalances(cached.balances||[]);setSales(cached.sales||[]);setItems(cached.items||[]);
   setExpenses(cached.expenses||[]);setSetup(cached.setup||null);setProfile(cached.profile);
   const options=await offlineQueue.readOptions();
   if(options){
    if(options.scanner!==undefined)setScanner(options.scanner);
    if(options.fridgeSummary!==undefined)setFridgeSummary(options.fridgeSummary);
    if(options.totalProfit!==undefined)setTotalProfit(options.totalProfit);
    if(options.serverNow){const trustedTime=Date.parse(options.serverNow);if(Number.isFinite(trustedTime))setServerNow(trustedTime)}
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
    if(typeof navigator!=='undefined'&&!navigator.onLine){
     if(await restoreOfflineSnapshot(session.user.id))return true;
     throw new Error('No internet connection and no saved shop data is available on this device yet.');
    }
    const [p,b,s,si,e,st,pr,ds]=await withTimeout(Promise.all([
     supabase.from('products').select('*').eq('is_active',true).order('brand').order('size_ml'),
     supabase.from('inventory_balances').select('*'),
     supabase.from('sales').select('*').order('recorded_at',{ascending:false,nullsFirst:false}).order('created_at',{ascending:false}).limit(150),
     supabase.from('sale_items').select('*,products(id,name,image_url)'),
     supabase.from('expenses').select('*').order('expense_date',{ascending:false}).limit(500),
     supabase.from('system_setup').select('*').eq('id',true).maybeSingle(),
     supabase.from('profiles').select('*').eq('id',session.user.id).single(),
     supabase.rpc('get_dashboard_summary')
    ]),22000,'Essential shop data');
    for(const x of [p,b,s,si,e,st,pr,ds])if(x.error)throw x.error;
    if(!pr.data)throw new Error('Your staff profile could not be found. Please sign in again.');
    const activeProducts=p.data||[];
    let allCatalogue=activeProducts;
    if(pr.data.role==='super_admin'){
     const allResult=await supabase.from('products').select('*').order('brand').order('size_ml');
     if(!allResult.error)allCatalogue=allResult.data||activeProducts;
    }else setAdminProducts([]);
    setProducts(activeProducts);setAdminProducts(allCatalogue);setBalances(b.data||[]);setSales(s.data||[]);setItems(si.data||[]);setExpenses(e.data||[]);setSetup(st.data);setProfile(pr.data);setDashboardSummary(ds.data||null);if(ds.data?.server_time){const trustedTime=Date.parse(ds.data.server_time);if(Number.isFinite(trustedTime))setServerNow(trustedTime)}offlineQueue.saveOptions({dashboardSummary:ds.data,serverNow:ds.data?.server_time||null}).catch(cacheError=>console.warn('Dashboard snapshot was not saved',cacheError));profileLoadedRef.current=true;setOfflineMode(false);
    offlineQueue.saveSnapshot({profile:pr.data,products:activeProducts,adminProducts:allCatalogue,balances:b.data||[],sales:s.data||[],items:si.data||[],expenses:e.data||[],setup:st.data}).catch(cacheError=>console.warn('Shop offline snapshot was not saved',cacheError));
    if(!optionalInFlight.current){
     optionalInFlight.current=true;
     (async()=>{
      try{
       const optional=await Promise.allSettled([
        supabase.from('scanner_settings').select('*').eq('id',true).maybeSingle(),
        supabase.rpc('get_fridge_stock_summary'),
        supabase.rpc('get_total_profit')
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
       
       if(scannerData!==undefined)setScanner(scannerData);
       if(fridgeData!==undefined){setFridgeSummary(fridgeData);if(fridgeData?.complimentary_stock!==undefined)setComplimentaryInput(String(fridgeData.complimentary_stock))}
       if(profitData!==undefined)setTotalProfit(Number(profitData||0));
       
       offlineQueue.saveOptions({scanner:scannerData,fridgeSummary:fridgeData,totalProfit:profitData===undefined?undefined:Number(profitData||0),dashboardSummary:ds.data,serverNow:ds.data?.server_time||null}).catch(cacheError=>console.warn('Optional offline data was not saved',cacheError));
       if(optionalFailures.length)setError('Some optional data is temporarily unavailable ('+optionalFailures.join(', ')+'). Refresh to retry; core shop data is loaded.');
      }catch(optionalError){setError('Optional shop panels could not be refreshed. Core shop data is still available. '+describeConnectionError(optionalError))}
      finally{optionalInFlight.current=false}
     })();
    }
    return true;
   }catch(e){
    if(await restoreOfflineSnapshot(session.user.id))return true;
    setError(describeConnectionError(e));return false;
   }finally{setLoading(false);refreshInFlight.current=null;if(refreshQueuedRef.current){refreshQueuedRef.current=false;if(typeof navigator==='undefined'||navigator.onLine)Promise.resolve().then(()=>refresh())}}
  })();
  refreshInFlight.current=task;return task;
 },[session]);
 const retryAuth=useCallback(async()=>{
  if(!supabase){setAuthReady(true);return false}
  if(authCheckInFlight.current)return authCheckInFlight.current;
  const task=(async()=>{
   setAuthReady(false);setAuthError('');
   const eventVersion=authEventSequence.current;
   try{
    const result=await withTimeout(supabase.auth.getSession(),10000,'Authentication check');
    if(result.error)throw result.error;
    if(authEventSequence.current===eventVersion)setSession(result.data.session);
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
 },[session,refresh]);
 useEffect(()=>{
  const handleOffline=()=>{setIsOnline(false);setSyncStatus('OFFLINE')};
  const handleOnline=()=>{setIsOnline(true);if(session){refresh().then(()=>syncPendingScans()).catch(()=>{})}else retryAuth()};
  window.addEventListener('offline',handleOffline);
  window.addEventListener('online',handleOnline);
  return()=>{window.removeEventListener('offline',handleOffline);window.removeEventListener('online',handleOnline)};
 },[session,refresh,retryAuth]);
 useEffect(()=>{
  if(!session)return;
  let active=true,currentChannel=null,retryTimer=null,retryAttempt=0,reconnecting=false;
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
    .on('postgres_changes',{event:'*',schema:'public',table:'sales'},()=>refresh())
    .on('postgres_changes',{event:'*',schema:'public',table:'inventory_balances'},()=>refresh())
    .on('postgres_changes',{event:'*',schema:'public',table:'expenses'},()=>refresh())
    .on('postgres_changes',{event:'*',schema:'public',table:'stock_movements'},()=>refresh())
    .on('postgres_changes',{event:'*',schema:'public',table:'fridge_settings'},()=>refresh())
    .on('postgres_changes',{event:'*',schema:'public',table:'products'},()=>refresh());
   currentChannel=channel;
   channel.subscribe(status=>{
    if(!active)return;
    setSyncStatus(status);
    if(status==='SUBSCRIBED'){retryAttempt=0;if(retryTimer){clearTimeout(retryTimer);retryTimer=null}}
    else if(['CHANNEL_ERROR','TIMED_OUT','CLOSED'].includes(status))scheduleReconnect();
   });
  };
  connect();
  const onOnline=()=>{if(active){refresh();scheduleReconnect()}};
  const onFocus=()=>{if(document.visibilityState==='visible'){refresh();if(retryTimer)scheduleReconnect()}};
  window.addEventListener('online',onOnline);
  window.addEventListener('focus',onFocus);
  return()=>{
   active=false;if(retryTimer)clearTimeout(retryTimer);
   window.removeEventListener('online',onOnline);window.removeEventListener('focus',onFocus);
   if(currentChannel)supabase.removeChannel(currentChannel);
  };
 },[session,refresh]);
 useEffect(()=>{reloadPendingScans();},[]);
 useEffect(()=>{requestPersistentStorage().then(granted=>{if(granted===false)console.warn('Browser did not grant persistent storage; keep regular device backups.');}).catch(()=>{});},[]);
 useEffect(()=>{if(!session)return;reloadPendingScans().then(()=>{if(setup?.data_epoch&&navigator.onLine)syncPendingScans()});const timer=setInterval(()=>{if(navigator.onLine){if(offlineMode)refresh();else if(setup?.data_epoch)syncPendingScans()}},15000);const onMessage=event=>{if(event.data?.type==='YASH_SCAN_SYNC_REQUEST')syncPendingScans()};navigator.serviceWorker?.addEventListener('message',onMessage);return()=>{clearInterval(timer);navigator.serviceWorker?.removeEventListener('message',onMessage)}},[session,offlineMode,setup?.data_epoch]);
 useEffect(()=>{
  if(!session)return;
  const tick=()=>setServerNow(v=>v>0?v+1000:v);
  let probeInFlight=false;
  const syncClock=async()=>{
   if(probeInFlight||!navigator.onLine)return;
   probeInFlight=true;
   try{
    const {data,error}=await withTimeout(supabase.rpc('get_dashboard_summary'),12000,'Shop server health check');
    if(error)throw error;
    setDashboardSummary(data||null);
    const trustedTime=Date.parse(data?.server_time);
    if(Number.isFinite(trustedTime))setServerNow(trustedTime);
    setIsOnline(true);
    setSyncStatus(current=>current==='SERVER_UNAVAILABLE'?'CONNECTING':current);
   }catch(e){
    console.warn('Shop server health check failed; automatic retry will continue',e);
    setIsOnline(false);
    setSyncStatus(current=>current==='SUBSCRIBED'?'SERVER_UNAVAILABLE':current);
   }finally{probeInFlight=false}
  };
  syncClock();
  const id=setInterval(tick,1000);
  const clockPoll=setInterval(syncClock,20000);
  const dataRefresh=setInterval(()=>{if(document.visibilityState==='visible'&&navigator.onLine)refresh()},60000);
  const refreshIfActive=()=>{if(document.visibilityState==='visible'){syncClock();refresh()}};
  window.addEventListener('focus',refreshIfActive);
  document.addEventListener('visibilitychange',refreshIfActive);
  return()=>{clearInterval(id);clearInterval(clockPoll);clearInterval(dataRefresh);window.removeEventListener('focus',refreshIfActive);document.removeEventListener('visibilitychange',refreshIfActive)};
 },[session,refresh]);
 useEffect(()=>{if(page!=='Admin Panel'||!admin)return;supabase.rpc('get_system_health').then(({data,error})=>{if(error)fail(error);else setHealth(data)})},[page,admin]);
 useEffect(()=>{if(page!=='Reports'||!session||!reportDate)return;const [year,month,dayOfMonth]=reportDate.split('-').map(Number);const d=new Date(Date.UTC(year,month-1,dayOfMonth));const isoDate=value=>value.toISOString().slice(0,10);let start=reportDate,end=reportDate;if(reportMode==='week'){const day=(d.getUTCDay()+6)%7;d.setUTCDate(d.getUTCDate()-day);start=isoDate(d);const z=new Date(d);z.setUTCDate(z.getUTCDate()+6);end=isoDate(z)}else if(reportMode==='month'){start=reportDate.slice(0,7)+'-01';const z=new Date(Date.UTC(year,month,0));end=isoDate(z)}else if(reportMode==='year'){start=reportDate.slice(0,4)+'-01-01';end=reportDate.slice(0,4)+'-12-31'}else if(reportMode==='custom'){start=customStart;end=customEnd}if(!start||!end||end<start)return;supabase.rpc('get_business_report',{p_start_date:start,p_end_date:end}).then(({data,error})=>{if(error)fail(error);else setReportData(data)});},[page,reportDate,reportMode,customStart,customEnd,session]);
 const bal=(id,loc)=>balances.find(x=>x.product_id===id&&x.location===loc)?.quantity||0;
 const todaySales=sales.filter(s=>s.status==='completed'&&todayDate(s.created_at)===date),todayItems=items.filter(i=>todaySales.some(s=>s.id===i.sale_id));
 const total=dashboardSummary?Number(dashboardSummary.sales||0):todaySales.reduce((a,s)=>a+Number(s.total_amount),0),cost=dashboardSummary?Number(dashboardSummary.cost_of_goods_sold||0):todaySales.reduce((a,s)=>a+Number(s.total_cost),0),gross=dashboardSummary?Number(dashboardSummary.gross_profit||0):total-cost;
 const expenseTotal=dashboardSummary?Number(dashboardSummary.expenses||0):expenses.filter(e=>e.expense_date===date).reduce((a,e)=>a+Number(e.amount),0);
 const units=dashboardSummary?Number(dashboardSummary.units||0):todayItems.reduce((a,i)=>a+Number(i.quantity),0),transactionCount=dashboardSummary?Number(dashboardSummary.transactions||0):todaySales.length;
 const lowGodown=getGodownLowStockCases(products,balances);
 const godownStockTotals=products.filter(p=>p.is_active!==false).reduce((totals,p)=>{const quantity=Math.max(0,Number(bal(p.id,'godown'))||0);const productCases=cases(quantity,Math.max(1,Number(p.case_capacity)||1));totals.totalCases+=productCases.cases;totals.totalLooseUnits+=productCases.loose;totals.totalUnits+=quantity;totals.sellingPotential+=quantity*Number(p.selling_price||0);totals.purchaseValue+=quantity*Number(p.purchase_cost||0);return totals},{totalCases:0,totalLooseUnits:0,totalUnits:0,sellingPotential:0,purchaseValue:0});
 const businessClock=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(serverNow)).split(':').map(Number);
 const businessMinutes=businessClock[0]*60+businessClock[1];
 const manualHourOptions=(()=>{const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'}).formatToParts(new Date(serverNow)).map(part=>[part.type,part.value]));const hourStart=Date.UTC(Number(parts.year),Number(parts.month)-1,Number(parts.day),Number(parts.hour))-330*60000;return Array.from({length:4},(_,offset)=>{const value=new Date(hourStart-offset*3600000).toISOString();const hour=(Number(parts.hour)-offset+24)%24;return {value,label:formatIndiaHour(hour)}})})();
 const showEveningFridgeReminder=businessMinutes>=1230&&businessMinutes<1320;
  const fridgeLowItems=products.filter(p=>p.fridge_reminder_enabled!==false&&Number(p.fridge_low_stock)>=0&&bal(p.id,'fridge')<=Number(p.fridge_low_stock)).map(p=>({...p,fridge_add_quantity:Math.max(0,Number(p.fridge_low_stock)-bal(p.id,'fridge'))}));
 const filtered=products.filter(p=>(p.name+' '+p.barcode).toLowerCase().includes(search.toLowerCase()));
 const godownFiltered=sortByGodownStock(filtered,balances);
 const invoke=async(name,args)=>{const {data,error}=await supabase.rpc(name,args);if(error)throw error;return data};
 async function reloadPendingScans(){
  try{setPendingScans(await offlineQueue.all())}
  catch(e){setError('Local offline queue is unavailable: '+(e?.message||String(e)))}
 }
 async function requestBackgroundScanSync(){
  try{const registration=await navigator.serviceWorker?.ready;if(registration?.sync)await registration.sync.register('yash-scan-sync');registration?.active?.postMessage({type:'YASH_SCAN_QUEUE_UPDATED'})}
  catch(e){console.warn('Background sync registration is unavailable',e)}
 }
 function isTemporarySyncFailure(error){
  const message=String(error?.message||error||'').toLowerCase();const status=Number(error?.status||error?.statusCode||0);
  return !navigator.onLine||[401,403,408,425,429].includes(status)||status>=500||/failed to fetch|network|timeout|timed out|abort|connection|load failed|offline/.test(message);
 }
 async function syncPendingScans(){
  if(!session||!supabase||!navigator.onLine)return false;
  if(queueSyncInFlight.current)return queueSyncInFlight.current;
  const task=(async()=>{
   setQueueSyncing(true);let completed=0,cancelled=0;
   const processCancelRequests=async()=>{
    const requests=await offlineQueue.cancelRequests();
    for(const scan of requests){
     if(!navigator.onLine)break;
     try{
      if(!setup?.data_epoch||!scan.data_epoch||scan.data_epoch!==setup.data_epoch){await offlineQueue.markFailed(scan.id,'This cancellation belongs to an older business period. The sale will not be uploaded.');continue}
      const {data,error}=await supabase.rpc('cancel_pending_scan',{p_idempotency_key:scan.id,p_data_epoch:scan.data_epoch,p_scanned_at:scan.scanned_at,p_requested_at:scan.cancel_requested_at,p_reason:'Customer returned the item'});
      if(error)throw error;
      await offlineQueue.remove(scan.id);cancelled++;
     }catch(e){
      if(isTemporarySyncFailure(e))break;
      await offlineQueue.markFailed(scan.id,e?.message||String(e));
      if(page!=='Scanner Test')showScanPopup({kind:'failed',ok:false,heading:'CANCELLATION FAILED',product:products.find(p=>p.id===scan.product_id),message:e?.message||'The pending sale could not be cancelled. Please check its status.'});
     }
    }
   };
   try{
    await processCancelRequests();
    const queued=await offlineQueue.pending();
    for(const scan of queued){
     if(!navigator.onLine)break;
     try{
      const current=(await offlineQueue.all()).find(item=>item.id===scan.id);
      if(!current||current.status!=='pending')continue;
      if(!setup?.data_epoch||!scan.data_epoch||scan.data_epoch!==setup.data_epoch){await offlineQueue.markFailed(scan.id,'This saved scan belongs to an older or unknown business period. It will not be uploaded.');continue}
      const {data,error}=await supabase.rpc('record_barcode_sale_at',{p_barcode:scan.barcode,p_idempotency_key:scan.id,p_scanned_at:scan.scanned_at,p_data_epoch:scan.data_epoch});
      if(error)throw error;
      if(data?.cancelled){await offlineQueue.remove(scan.id);cancelled++;continue}
      if(!isConfirmedBarcodeSale(data))throw new Error('The server did not confirm a completed sale. This scan remains saved for retry.');
      const removed=await offlineQueue.removeIfPending(scan.id);
      if(!removed)continue;
      completed++;
      if(page!=='Scanner Test'&&data?.status==='completed'&&data?.sale_id){const product=products.find(p=>p.id===scan.product_id)||products.find(p=>p.barcode===scan.barcode)||{id:scan.product_id,name:data.product||scan.product_name||'Beer'};showScanPopup({kind:'success',ok:true,heading:'Sale Completed Successfully',product,amount:Number(data.amount??data.total_amount??0),quantity:1,saleId:data.sale_id,transactionAt:data.recorded_at||data.scanned_at||scan.scanned_at,message:data.duplicate?'This transaction was already safely recorded.':'Server confirmed the sale and updated Fridge stock.'})}
     }catch(e){if(isTemporarySyncFailure(e))break;await offlineQueue.markFailed(scan.id,e?.message||String(e));if(page!=='Scanner Test'){const product=products.find(p=>p.id===scan.product_id)||products.find(p=>p.barcode===scan.barcode);showScanPopup({kind:'failed',ok:false,heading:'SALE FAILED',product,message:e?.message||'The sale could not be confirmed. Please check Fridge stock and retry.'})}}
    }
    await processCancelRequests();
    await reloadPendingScans();
    if(completed>0||cancelled>0){if(completed>0)say(completed+' offline scan'+(completed===1?'':'s')+' synced successfully');if(cancelled>0)say(cancelled+' pending sale cancellation'+(cancelled===1?'':'s')+' synchronized');await refresh()}
    if((await offlineQueue.pending()).length>0||(await offlineQueue.cancelRequests()).length>0)requestBackgroundScanSync();
    return completed>0||cancelled>0;
   }catch(e){console.warn('Offline sale queue sync paused',e);return false}
   finally{setQueueSyncing(false);queueSyncInFlight.current=null}
  })();
  queueSyncInFlight.current=task;return task;
 }
 async function retryFailedScan(id){
  try{await offlineQueue.retryFailed(id);await reloadPendingScans();syncPendingScans()}
  catch(e){fail(e)}
 }

 async function login(e){e.preventDefault();setBusy(true);setError('');try{if(authMode==='signup'){const {data,error}=await supabase.auth.signUp({email:email.trim(),password,options:{emailRedirectTo:window.location.origin}});if(error)throw error;if(data.session){say('Account created and signed in.')}else{setNotice('Account request accepted. Please check your email for verification before signing in.')}}else{const {error}=await supabase.auth.signInWithPassword({email:email.trim(),password});if(error)throw error;}}catch(e){fail(e)}finally{setBusy(false)}}
 async function logout(){await offlineQueue.saveSnapshot(null).catch(()=>{});setOfflineMode(false);await supabase.auth.signOut();setSession(null)}
 function todayDate(v){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date(v))}
 useEffect(()=>{const businessDate=dashboardSummary?.business_date;if(!businessDate)return;setReportDate(v=>v||businessDate);setCustomStart(v=>v||businessDate);setCustomEnd(v=>v||businessDate)},[dashboardSummary?.business_date]);
  const canCancelSale=s=>s.status!=='cancelled'&&isWithinSaleCancellationWindow(s.scanned_at||s.recorded_at||s.created_at,serverNow);
  const canCancelQueuedScan=scan=>!scan.cancel_requested_at&&['pending','failed'].includes(scan.status)&&isWithinSaleCancellationWindow(scan.scanned_at,serverNow);
  async function cancelQueuedScan(id){try{if(!serverNow)throw new Error('Shop server clock is not synchronized. Please reconnect and retry.');await offlineQueue.requestCancel(id,new Date(serverNow).toISOString());await reloadPendingScans();say('Cancellation safely saved on this laptop');if(navigator.onLine&&!offlineMode){const active=queueSyncInFlight.current;if(active)await active.catch(()=>{});await syncPendingScans()}}catch(e){fail(e)}}
  
  async function cancelSale(saleId){setBusy(true);try{const result=await invoke('cancel_sale',{p_sale_id:saleId});say(result?.duplicate?'Sale was already cancelled':'Sale cancelled · Fridge stock and profit reversed');await refresh()}catch(e){fail(e)}finally{setBusy(false)}}
  async function resetBusinessData(e){e.preventDefault();if(resetConfirmation!=='RESET YASH BEER SHOP DATA')return;setBusy(true);try{const result=await invoke('reset_business_data',{p_confirmation:resetConfirmation});for(const scan of await offlineQueue.all())await offlineQueue.remove(scan.id);setPendingScans([]);setResetConfirmation('');await refresh();say('Fresh business-data reset completed. Product catalogue and settings were preserved.');return result}catch(e){fail(e)}finally{setBusy(false)}}
  async function submitManualSale(e){e.preventDefault();if(manualSaleInFlightRef.current)return;manualSaleInFlightRef.current=true;setBusy(true);try{const p=products.find(x=>x.id===manualSale.product_id);const quantity=Number(manualSale.quantity);if(!p)throw new Error('Select a beer');if(!Number.isInteger(quantity)||quantity<1)throw new Error('Enter a whole quantity above zero');const p_sold_at=manualSale.hourValue&&manualHourOptions.some(option=>option.value===manualSale.hourValue)?manualSale.hourValue:manualHourOptions[0]?.value;if(!p_sold_at)throw new Error('Select a valid sale hour');const result=await invoke('record_manual_sale_at_hour',{p_product_id:p.id,p_quantity:quantity,p_sold_at,p_idempotency_key:createScanId(),p_data_epoch:setup?.data_epoch});if(!result?.sale_id||result.status!=='completed')throw new Error('The server did not confirm a completed sale. Please refresh before retrying.');showScanPopup({kind:'success',ok:true,heading:'Sale Completed Successfully',product:p,amount:Number(result.amount??0),quantity,saleId:result.sale_id,transactionAt:p_sold_at,message:'Sale saved in the selected hour. Fridge stock and profit were updated.'});say('Manual sale recorded');setManualSale(v=>({...v,quantity:'1',hourValue:''}));await refresh()}catch(e){fail(e)}finally{manualSaleInFlightRef.current=false;setBusy(false)}}
 async function processScan(raw,diagnostic=true,manual=false){
  const prepared=scanner?.prefix&&raw.startsWith(scanner.prefix)?raw.slice(scanner.prefix.length):raw;
  const code=prepared.replace(/\s/g,'');
  if(!code)return;
  if(code.length<(scanner?.min_length||8)||code.length>(scanner?.max_length||18)){
   setScanResult({ok:false,raw,code,message:'Barcode length invalid'});
   if(!diagnostic&&page!=='Scanner Test')showScanPopup({kind:'failed',ok:false,heading:'SCAN FAILED',message:'Barcode length invalid'});
   if(diagnostic)invoke('log_scanner_diagnostic',{p_event_type:'invalid_input',p_barcode:code,p_product_id:null,p_details:{length:code.length}}).catch(()=>{});
   return;
  }
  const product=products.find(p=>p.barcode===code);
  const placeholderBarcode=!!product?.barcode_is_placeholder;
  setScanResult({ok:!!product&&!placeholderBarcode,raw,code,product:product||null,message:placeholderBarcode?'Placeholder barcode · not valid for sales':product?'Product recognized':'Barcode saved locally; checking catalogue'});
  if(diagnostic){
   if(navigator.onLine)invoke('log_scanner_diagnostic',{p_event_type:placeholderBarcode?'placeholder_barcode':product?'diagnostic_success':'unknown_barcode',p_barcode:code,p_product_id:product?.id||null,p_details:{source:'scanner_test'}}).catch(()=>{});
   return;
  }
  if(placeholderBarcode){
   showScanPopup({kind:'failed',ok:false,heading:'PLACEHOLDER BARCODE',product,message:'This temporary barcode cannot be used for sales. Replace it with the verified manufacturer barcode in Admin Panel.'});
   say('Placeholder barcode blocked. No sale was recorded.');
   return;
  }
  if(!manual&&(!scanner?.enabled||!scanner?.auto_sale)){say('Scanner auto-sale is disabled');return}
  if(!product){showScanPopup({kind:'failed',ok:false,heading:'Sale Could Not Be Completed',message:'Barcode not recognized in the current product catalogue'});if(navigator.onLine)invoke('log_scanner_diagnostic',{p_event_type:'unknown_barcode',p_barcode:code,p_product_id:null,p_details:{source:'sales_scanner'}}).catch(()=>{});return}
   const scanNow=globalThis.performance?.now?.()??0;const duplicateWindow=Math.max(0,Number(scanner?.duplicate_window_ms??350));if(scanner?.duplicate_prevention_enabled!==false&&lastScanRef.current.code===code&&scanNow-lastScanRef.current.at<duplicateWindow){say('Duplicate scanner event ignored by your Scanner Settings.');return}lastScanRef.current={code,at:scanNow};
   scanProcessingRef.current=true;
   const scannedAt=new Date(serverNow||Date.now()).toISOString();const key=createScanId();
  try{
   await offlineQueue.enqueue({id:key,barcode:code,product_id:product.id,product_name:product.name,scanned_at:scannedAt,data_epoch:setup?.data_epoch||null,status:'pending'});
   await reloadPendingScans();setScanBusy(true);
   if(!navigator.onLine||offlineMode){showScanPopup({kind:'pending',ok:false,heading:'Sale Saved Offline',product,quantity:1,message:'Saved on this device only. The sale is not complete until the server confirms it.'});say('Scan safely saved on this laptop. It will sync when internet returns.')}
   else {showScanPopup({kind:'pending',ok:false,heading:'Sale Pending Confirmation',product,quantity:1,message:'Waiting for the server to confirm and save the transaction.'});say('Scan saved locally. Syncing sale…')}
   if(navigator.serviceWorker?.controller)requestBackgroundScanSync();
   if(navigator.onLine&&!offlineMode)syncPendingScans();
  }catch(e){fail(new Error('The scan could not be saved to this laptop. '+(e?.message||String(e))))}
  finally{scanProcessingRef.current=false;setScanBusy(false);setTimeout(()=>scannerCaptureRef.current?.focus({preventScroll:true}),80)}
 }
 function doScan(raw,diagnostic=true,manual=false){
  const run=async()=>{const minInterval=Math.max(0,Number(scanner?.min_scan_interval_ms||0));const delay=Math.max(0,Number(scanner?.processing_delay_ms||0));const last=lastProcessedScanAtRef.current;const wait=Math.max(delay,minInterval-(Date.now()-last),0);if(wait)await new Promise(resolve=>setTimeout(resolve,wait));const result=await processScan(raw,diagnostic,manual);lastProcessedScanAtRef.current=Date.now();return result};
  const task=scanQueueRef.current.then(run,run);
  scanQueueRef.current=task.catch(error=>{console.warn('Queued scanner event failed',error)});
  return task;
 }
 useEffect(()=>{if(!scanner?.enabled||scanner?.input_mode!=='keyboard_wedge'||page==='Scanner Test'||(!session&&!offlineMode))return;const focusCapture=e=>{if(e?.target?.closest?.('input,textarea,select,[contenteditable=true],[role=textbox]'))return;scannerCaptureRef.current?.focus({preventScroll:true})};if(scanner.auto_focus)focusCapture();window.addEventListener('pointerdown',focusCapture,true);const handler=e=>{const isCapture=e.target===scannerCaptureRef.current;if(!isCapture&&(e.target instanceof HTMLInputElement||e.target instanceof HTMLTextAreaElement||e.target instanceof HTMLSelectElement||e.target?.isContentEditable||e.target?.closest?.('form,select,[contenteditable=true],[role=textbox]')))return;if(e.ctrlKey||e.altKey||e.metaKey)return;if((scanner.suffix==='Enter'&&e.key==='Enter')||(scanner.suffix==='Tab'&&e.key==='Tab')){e.preventDefault();const v=scanBuffer.current;scanBuffer.current='';clearTimeout(scanTimer.current);if(v)doScan(v,false);return}if(e.key.length===1){if(isCapture)e.preventDefault();scanBuffer.current+=e.key;clearTimeout(scanTimer.current);if(scanner.suffix!=='Enter'&&scanner.suffix!=='Tab')scanTimer.current=setTimeout(()=>{const v=scanBuffer.current;scanBuffer.current='';if(v.length>=8)doScan(v,false)},scanner.completion_timeout_ms||120)}};window.addEventListener('keydown',handler);return()=>{window.removeEventListener('keydown',handler);window.removeEventListener('pointerdown',focusCapture,true);clearTimeout(scanTimer.current);scanBuffer.current=''}},[scanner,page,session,offlineMode,products,setup?.data_epoch]);
 async function addStock(e){e.preventDefault();setBusy(true);try{const p=products.find(x=>x.id===stockForm.product_id);if(!p)throw Error('Choose a product');const n=Number(stockForm.cases),qty=n*p.case_capacity;if(!Number.isInteger(n)||n<=0)throw Error('Enter a whole number of cases');await invoke('add_godown_stock',{p_product_id:p.id,p_quantity:qty,p_unit_cost:Number(stockForm.unit_cost||p.purchase_cost),p_supplier:stockForm.supplier||null,p_invoice_reference:stockForm.invoice_reference||null,p_purchase_date:date,p_notes:stockForm.notes||null});say('Godown cases added');setStockForm({product_id:'',cases:'',unit_cost:'',supplier:'',invoice_reference:'',notes:''});await refresh()}catch(e){fail(e)}finally{setBusy(false)}}
 async function transfer(e){e.preventDefault();setBusy(true);try{const p=products.find(x=>x.id===transferForm.product_id);if(!p)throw Error('Choose a product');const n=Number(transferForm.cases),qty=n*p.case_capacity;if(!Number.isInteger(n)||n<=0)throw Error('Enter a whole number of cases');await invoke('transfer_to_fridge',{p_product_id:p.id,p_quantity:qty,p_notes:null});say('Cases transferred to fridge');setTransferForm({product_id:'',cases:''});await refresh()}catch(e){fail(e)}finally{setBusy(false)}}
 async function addExpense(e){e.preventDefault();setBusy(true);try{await invoke('add_expense',{p_amount:Number(expenseForm.amount),p_category:expenseForm.category,p_description:expenseForm.description||null,p_expense_date:date});setExpenseForm({amount:'',category:'electricity',description:''});say('Expense saved');await refresh()}catch(e){fail(e)}finally{setBusy(false)}}
 async function initialize(e){e.preventDefault();setBusy(true);try{const rows=products.map(p=>({product_id:p.id,godown_quantity:Number(opening[p.id]?.g||0)*p.case_capacity,fridge_quantity:0}));if(rows.some(r=>!Number.isInteger(r.godown_quantity)||!Number.isInteger(r.fridge_quantity)||r.godown_quantity<0||r.fridge_quantity<0))throw Error('Stock must be whole non-negative units');await invoke('initialize_opening_stock',{p_rows:rows,p_starting_date:date});say('Initial stock saved. Setup is now locked.');await refresh()}catch(e){fail(e)}finally{setBusy(false)}}
 async function initializeFridge(e){e.preventDefault();setBusy(true);try{const rows=products.map(p=>({product_id:p.id,fridge_quantity:Number(fridgeOpening[p.id]?.cases||0)*p.case_capacity+Number(fridgeOpening[p.id]?.loose||0)}));if(rows.some(r=>!Number.isInteger(r.fridge_quantity)||r.fridge_quantity<0))throw Error('Fridge quantities must be whole non-negative units');await invoke('initialize_fridge_stock',{p_rows:rows,p_complimentary_stock:Number(fridgeComplimentary)});say('First-time fridge stock setup completed');setFridgeOpening({});await refresh()}catch(e){fail(e)}finally{setBusy(false)}}
 async function saveComplimentary(e){e.preventDefault();setBusy(true);try{await invoke('set_complimentary_stock',{p_quantity:Number(complimentaryInput)});say('Complimentary stock updated');await refresh()}catch(e){fail(e)}finally{setBusy(false)}}
 async function saveTotalProfit(e){e.preventDefault();setBusy(true);try{await invoke('set_total_profit_baseline',{p_amount:Number(profitInput)});setProfitInput('');await refresh()}catch(e){fail(e)}finally{setBusy(false)}}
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
   const uploadImage=async imageFile=>{if(!imageFile)return null;const safeName=imageFile.name.replace(/[^a-zA-Z0-9._-]/g,'_');const path=productId+'/'+crypto.randomUUID()+'-'+safeName;const upload=await supabase.storage.from('product-images').upload(path,imageFile,{contentType:imageFile.type,cacheControl:'31536000',upsert:false});if(upload.error)throw upload.error;return supabase.storage.from('product-images').getPublicUrl(path).data.publicUrl};
   const nextBeerImage=await uploadImage(beerImageFile)||oldBeerImage;
   const nextCaseImage=await uploadImage(caseImageFile)||oldCaseImage;
   if(nextBeerImage!==oldBeerImage||nextCaseImage!==oldCaseImage){
    await invoke('save_product_catalogue_admin_v4',{...payload,p_product_id:productId,p_image_url:nextBeerImage,p_case_image_url:nextCaseImage});
    const removeOld=async(url,next)=>{if(!url||url===next)return;const marker='/storage/v1/object/public/product-images/';const at=url.indexOf(marker);if(at>=0){const oldPath=decodeURIComponent(url.slice(at+marker.length).split('?')[0]);if(oldPath)await supabase.storage.from('product-images').remove([oldPath]).catch(()=>{})}};
    await Promise.all([removeOld(oldBeerImage,nextBeerImage),removeOld(oldCaseImage,nextCaseImage)]);
   }
   say(saved.created?'New beer added to the complete catalogue':'Beer details updated');
   setBeerImageFile(null);setCaseImageFile(null);setProductEdit(emptyBeerForm());await refresh();
  }catch(e){fail(e);await refresh().catch(()=>{})}
  finally{setBusy(false)}
 }
 const productCard=(p,loc)=>{const q=bal(p.id,loc),c=cases(q,p.case_capacity),state=stockState(q,p[loc+'_low_stock'],p[loc+'_reorder_stock']);return <article className="product-card" key={p.id}><div className="product-art">{loc==='godown'&&p.case_image_url?<img className="product-image" src={p.case_image_url} alt={p.name+' case'}/>:<Package size={34}/>}</div><div className="product-title">{p.name}</div><div className="muted">{p.case_capacity} units per case</div><div className="quantity"><b>{loc==='godown'?c.cases:q}</b> {loc==='godown'?'cases':'units'}</div><div className={'status '+state.toLowerCase().replaceAll(' ','-')}>{state}</div></article>};
 if(!supabase)return <div className="setup-screen"><div className="login-card"><h1>YASH BEER SHOP</h1><p>Supabase configuration is not set yet.</p><p className="muted">Production connection settings are unavailable. Contact the administrator.</p></div></div>;
 if(!authReady)return <div className="loading" role="status"><LoaderCircle className="spin"/> Checking your secure login…</div>;
 if(authError)return <div className="loading"><section className="login-card startup-error" role="alert"><AlertTriangle size={28}/><h2>Could not verify your login</h2><p>{authError}</p><button className="primary full" onClick={retryAuth}>Retry connection</button><button className="secondary full" onClick={async()=>{await supabase.auth.signOut().catch(()=>{});setSession(null);setProfile(null);profileLoadedRef.current=false;setAuthError('');setAuthReady(true)}}>Return to sign in</button></section></div>;
 if(!session&&!offlineMode)return <div className="login-screen"><form className="login-card" onSubmit={login}><div className="brand-mark"><Beer/></div><p className="eyebrow">SHOP MANAGEMENT SYSTEM</p><h1>YASH BEER SHOP</h1><p className="muted">{authMode==='signup'?'Create an approved staff account':'Sign in to your business workspace'}</p>{notice&&<div className="alert success">{notice}</div>}{error&&<div className="alert error">{error}</div>}<label>Email address<input type="email" value={email} onChange={e=>setEmail(e.target.value)} required autoComplete="username"/></label><label>Password<input type="password" value={password} onChange={e=>setPassword(e.target.value)} required autoComplete="current-password"/></label><button className="primary full" disabled={busy}>{busy?(authMode==='signup'?'Creating…':'Signing in…'):(authMode==='signup'?'Create approved account':'Sign in securely')}</button><button type="button" className="secondary full auth-switch" onClick={()=>setAuthMode(authMode==='signup'?'login':'signup')}>{authMode==='signup'?'Back to sign in':'First time? Create account'}</button><small>Only the two email addresses approved for YASH BEER SHOP can register. Choose your own password; no default password is created.</small></form></div>;
 if(loading)return <div className="loading" role="status"><LoaderCircle className="spin"/> Loading your shop securely…</div>;
 if(!profile)return <div className="loading"><section className="login-card startup-error" role="alert"><AlertTriangle size={28}/><h2>Your shop data could not be loaded</h2><p>{error||'The dashboard could not verify the required shop data.'}</p><button className="primary full" onClick={refresh}>Retry loading shop</button><button className="secondary full" onClick={retryAuth}>Re-check login session</button><button className="secondary full" onClick={async()=>{await supabase.auth.signOut().catch(()=>{});setSession(null);setProfile(null);profileLoadedRef.current=false;setError('');setAuthReady(true)}}>Sign out and sign in again</button></section></div>;
 const pageTitle=page==='Dashboard'?'Dashboard':page;
 return <div className="app-shell">
  <aside className={'sidebar '+(mobileOpen?'open':'')}><div className="brand"><div className="brand-mark"><Beer/></div><div><b>YASH BEER SHOP</b><small>Management system</small></div><button className="icon-btn mobile-close" onClick={()=>setMobileOpen(false)}><X/></button></div><div className="nav-label">WORKSPACE</div>{nav.map(([n,Icon])=><button key={n} className={'nav-item '+(page===n?'active':'')} onClick={()=>{setPage(n);setMobileOpen(false)}}><Icon size={19}/><span>{n}</span></button>)}{admin&&<><div className="nav-label">ADMINISTRATION</div><button className={'nav-item '+(page==='Admin Panel'?'active':'')} onClick={()=>{setPage('Admin Panel');setMobileOpen(false)}}><ShieldCheck size={19}/><span>Admin Panel</span></button><button className={'nav-item '+(page==='Scanner Settings'?'active':'')} onClick={()=>{setPage('Scanner Settings');setMobileOpen(false)}}><Settings size={19}/><span>Scanner Settings</span></button></>}<div className="sidebar-bottom"><div className="user-chip"><div className="avatar">{profile.email?.[0]?.toUpperCase()}</div><div><b>{profile.email}</b><small>{admin?'Super Admin':'Management'}</small></div></div><button className="nav-item" onClick={logout}><LogOut size={18}/> Sign out</button></div></aside>
  <main className="main">{scanner?.enabled&&scanner?.input_mode==='keyboard_wedge'&&page!=='Scanner Test'&&<input ref={scannerCaptureRef} className="scanner-capture" type="text" aria-label="Barcode scanner capture" autoComplete="off" tabIndex={-1}/>}<header className="topbar"><button className="icon-btn mobile-menu" onClick={()=>setMobileOpen(true)}><Menu/></button><div><div className="eyebrow">YASH BEER SHOP / WORKSPACE</div><h1>{pageTitle}</h1></div><div className="top-actions">{syncStatus==='SUBSCRIBED'?<><span className="live-dot"/> <span className="muted">Live sync</span></>:<><span className="muted">{syncStatus==='CHANNEL_ERROR'||syncStatus==='TIMED_OUT'||syncStatus==='CLOSED'||syncStatus==='SERVER_UNAVAILABLE'?'Reconnecting…':'Connecting…'}</span></>}<span className={'muted network-state '+(isOnline?'online':'offline')}>{isOnline?'Online':'Offline'} · {pendingScans.length}/15 queued</span><button className="icon-btn" onClick={refresh}><RefreshCw size={18}/></button><span className="date-pill"><CalendarDays size={16}/>{date}</span></div></header>
  {page!=='Dashboard'&&showEveningFridgeReminder&&fridgeLowItems.length>0&&<section className="alert warning fridge-reminder"><AlertTriangle size={18}/><div><b>Evening Fridge Stock Reminder</b><small>8:30 PM–10:00 PM IST</small>{fridgeLowItems.map(p=><div className="simple-row" key={p.id}><span>{p.name} · {bal(p.id,'fridge')} bottles</span><b>Add {p.fridge_add_quantity} bottles</b></div>)}</div></section>}{offlineMode&&<div className="alert warning"><AlertTriangle size={17}/>Offline mode: last saved product list is active. Scans are stored on this laptop and will sync when login/network is restored.</div>}{!isOnline&&<div className="alert warning"><AlertTriangle size={17}/>Shop server is temporarily unreachable. Your saved data remains safe; the app is retrying automatically. Barcode scans will be queued until the server reconnects.</div>}{error&&<div className="alert error"><AlertTriangle size={17}/>{error}<button onClick={()=>setError('')}>×</button></div>}{notice&&<div className="alert success"><CheckCircle2 size={17}/>{notice}</div>}
  {!setup?.initialized&&<div className="alert warning"><AlertTriangle size={18}/> Initial opening stock setup is pending. Complete full-case opening stock setup before scanning sales.</div>}
   {page==='Dashboard'&&<><div className="welcome-row"><div><h2>Good day, {profile.email?.split('@')[0]}</h2><p className="muted">Here’s your shop performance for today.</p></div></div><section className="stats-grid dashboard-kpis"><div className="stat-card dark"><div className="stat-head">TOTAL SALES <CircleDollarSign/></div><div className="stat-value">{money(total)}</div><div className="stat-foot">{units} units sold · {transactionCount} transactions</div></div><div className="stat-card profit-feature"><div className="stat-head">TODAY'S GROSS PROFIT <TrendingUp/></div><div className="stat-value green">{money(gross)}</div><div className="stat-foot">Today's sales less product cost</div></div><div className="stat-card"><div className="stat-head">EXPENSES <Wallet/></div><div className="stat-value red">{money(expenseTotal)}</div><div className="stat-foot">Recorded expenses for this day</div></div><section className="panel low-stock-compact"><div className="panel-head"><div><h3>Godown low stock</h3><p className="muted">Remaining full cases only</p></div><AlertTriangle className="red"/></div>{lowGodown.length?lowGodown.map(row=><div className="low-stock-line" key={row.product.id}><span>{row.product.name}</span><strong className="red">{row.currentCases} cases</strong></div>):<p className="muted small">No Godown low-stock items.</p>}</section></section><div className="content-grid dashboard-content"><section className="panel"><div className="panel-head"><div><h3>Latest sales</h3><p className="muted">Confirmed transactions · newest first</p></div>{syncStatus==='SUBSCRIBED'&&<span className="live-tag"><i/> LIVE</span>}</div>{sales.slice(0,8).length?sales.slice(0,8).map(s=>{const line=items.find(i=>i.sale_id===s.id),p=resolveSaleProduct(line,products);return <div className="sale-row" key={s.id}><div className="sale-icon">{p?.image_url?<><img className="sale-product-image" src={p.image_url} alt={p.name||'Product'} onError={e=>{e.currentTarget.style.display='none';if(e.currentTarget.nextElementSibling)e.currentTarget.nextElementSibling.style.display='grid'}}/><span className="sale-image-fallback" style={{display:'none'}}>{(p?.name||'Product').slice(0,2).toUpperCase()}</span></>:<span className="sale-image-fallback">{(p?.name||'Sale').slice(0,2).toUpperCase()}</span>}</div><div className="sale-desc"><b>{p?.name||line?.products?.name||'Sale'}</b><small>{line?.quantity??1} units · {dateTime(s.created_at)}</small></div><div className="sale-price"><b>{money(s.total_amount)}</b><small>{s.status==='cancelled'?'CANCELLED · '+dateTime(s.cancelled_at):'Recorded '+relative(s.recorded_at||s.created_at,serverNow)}</small>{canCancelSale(s)&&<button className="tiny danger" disabled={busy} onClick={()=>cancelSale(s.id)}>Cancel · 3 min</button>}</div></div>}):<div className="empty"><Boxes/><b>No sales yet</b><span>Completed barcode sales will appear here.</span></div>}</section></div>{pendingScans.length>0&&<section className="panel scan-queue-panel"><div className="panel-head"><div><h3>Barcode sync queue</h3><p className="muted">{pendingScans.filter(x=>x.status==='pending').length} waiting · {pendingScans.filter(x=>x.status==='failed'||x.status==='cancel_failed').length} need attention</p></div><span className="live-tag">{queueSyncing?'SYNCING':isOnline?'ONLINE':'OFFLINE'}</span></div>{pendingScans.slice(0,5).map(scan=><div className="simple-row" key={scan.id}><span><b className="mono">{scan.barcode}</b><small className="block muted">{dateTime(scan.scanned_at)} · {scan.product_name||'Product not cached'}</small>{scan.last_error&&<small className="block red">{scan.last_error}</small>}</span>{scan.status==='cancel_failed'?<button className="tiny danger" onClick={()=>retryFailedScan(scan.id)}>Retry cancel</button>:scan.status==='failed'?<span className="queue-actions"><button className="tiny" onClick={()=>retryFailedScan(scan.id)}>Retry</button>{canCancelQueuedScan(scan)&&<button className="tiny danger" onClick={()=>cancelQueuedScan(scan.id)}>Cancel</button>}</span>:scan.status==='cancel_requested'?<strong className="muted">Cancel pending</strong>:<span className="queue-actions"><strong className="muted">Pending</strong>{canCancelQueuedScan(scan)&&<button className="tiny danger" onClick={()=>cancelQueuedScan(scan.id)}>Cancel</button>}</span>}</div>)}</section>}</>}
   {page==='Godown Inventory'&&<><div className="section-intro"><div><h2>Godown inventory</h2><p className="muted">Cases and loose units currently held in the godown.</p></div><button className="orange" onClick={()=>document.getElementById('add-stock')?.scrollIntoView({behavior:'smooth'})}><Plus size={18}/> ADD NEW STOCK</button></div><div className="summary-strip"><span>Full cases <b>{godownStockTotals.totalCases.toLocaleString('en-IN')}</b></span><span>Loose units <b>{godownStockTotals.totalLooseUnits.toLocaleString('en-IN')}</b></span><span>Total units <b>{godownStockTotals.totalUnits.toLocaleString('en-IN')}</b></span><span>Selling potential <b>{money(godownStockTotals.sellingPotential)}</b></span><span>Purchase value <b>{money(godownStockTotals.purchaseValue)}</b></span></div><div className="product-grid">{godownFiltered.map(p=>productCard(p,'godown'))}</div><section className="panel form-panel" id="add-stock"><h3>Add new stock</h3><form className="form-grid" onSubmit={addStock}><label>Product<select required value={stockForm.product_id} onChange={e=>{const p=products.find(p=>p.id===e.target.value);setStockForm({...stockForm,product_id:e.target.value,unit_cost:p?.purchase_cost||''})}}><option value="">Choose product</option>{products.map(p=><option value={p.id}>{p.name}</option>)}</select></label><label>Cases<input type="number" min="0" step="1" value={stockForm.cases} onChange={e=>setStockForm({...stockForm,cases:e.target.value})}/></label><label>Purchase cost / unit<input type="number" min="0" step=".01" value={stockForm.unit_cost} onChange={e=>setStockForm({...stockForm,unit_cost:e.target.value})}/></label><label>Supplier<input value={stockForm.supplier} onChange={e=>setStockForm({...stockForm,supplier:e.target.value})}/></label><label>Invoice reference<input value={stockForm.invoice_reference} onChange={e=>setStockForm({...stockForm,invoice_reference:e.target.value})}/></label><label className="wide">Notes<input value={stockForm.notes} onChange={e=>setStockForm({...stockForm,notes:e.target.value})}/></label><button className="orange" disabled={busy||!admin}>{busy?'Saving…':'Confirm stock purchase'}</button>{!admin&&<small>Only Super Admin can add godown stock.</small>}</form></section></>}{page==='Transfer Stock'&&<><section className="panel"><div className="panel-head"><div><h2>Fridge Stock Summary</h2><p className="muted">Read-only stock snapshot · {fridgeSummary?.business_date||date}</p></div><Boxes/></div><div className="summary-strip"><span>Opening Stock Today <b>{fridgeSummary?.opening_stock_today??0} bottles</b></span><span>Current Available <b>{fridgeSummary?.current_fridge_stock??0} bottles</b></span><span>Complimentary Stock <b>{fridgeSummary?.complimentary_stock??0} bottles</b></span></div></section><section className="panel"><div className="panel-head"><div><h3>Individual fridge stock</h3><p className="muted">Current available quantity for each active beer</p></div><Boxes/></div><div className="table-wrap"><table><thead><tr><th>Beer / Product</th><th>Available fridge stock</th></tr></thead><tbody>{products.map(p=><tr key={p.id}><td>{p.name}<small className="block muted">{p.size_ml} ml</small></td><td><b>{bal(p.id,'fridge')} {p.unit_label||'bottles'}</b></td></tr>)}</tbody></table></div></section><section className="panel form-panel"><h2>Transfer stock to fridge</h2><p className="muted">Transfer moves stock only; it does not create a sale.</p><form className="form-grid" onSubmit={transfer}><label>Product<select required value={transferForm.product_id} onChange={e=>setTransferForm({...transferForm,product_id:e.target.value})}><option value="">Choose product</option>{products.map(p=><option value={p.id}>{p.name} · available {Math.floor(bal(p.id,'godown')/p.case_capacity)} cases</option>)}</select></label><label>Cases<input type="number" min="0" step="1" value={transferForm.cases} onChange={e=>setTransferForm({...transferForm,cases:e.target.value})}/></label><button className="primary" disabled={busy||!setup?.initialized}>{busy?'Transferring…':'Confirm transfer'}</button>{!setup?.initialized&&<small>Complete one-time opening stock setup first.</small>}</form></section></>}
  {page==='Scanner Test'&&<section className="panel scanner-test"><div className="panel-head"><div><h2>Scanner test</h2><p className="muted">Diagnostic mode only — it never creates a sale or changes stock.</p></div><FlaskConical/></div><div className="scanner-status-card"><span className="status-indicator waiting"/><div><b>{scanner?.enabled?'Ready to Scan':'Scanner Disabled'}</b><small>{scanner?.enabled?'Waiting for scanner input · physical USB connection cannot be verified by the browser':'Enable barcode scanning in Scanner Settings to begin'}</small></div></div><form onSubmit={e=>{e.preventDefault();doScan(scanText,true)}} className="scan-form"><input ref={scanRef} autoFocus value={scanText} onChange={e=>setScanText(e.target.value)} placeholder="Scan any product barcode here" inputMode="numeric"/><button className="primary">TEST BARCODE</button></form>{scanResult&&<div className={'scan-result large '+(scanResult.ok?'good':'bad')}>{scanResult.ok?<CheckCircle2/>:<XCircle/>}<div><b>{scanResult.message}</b><small>Raw: {scanResult.raw} · Normalized: {scanResult.code}</small>{scanResult.product&&<small>{scanResult.product.name} · {scanResult.product.size_ml} ml · {money(scanResult.product.selling_price)}</small>}</div></div>}<p className="muted small">A successful test identifies the product only. It never creates a sale or changes stock.</p></section>}
  {page==='Reports'&&<><div className="section-intro"><div><h2>Business reports</h2><p className="muted">Server-side totals for all saved transactions · India business dates.</p></div><input type="date" value={reportDate} onChange={e=>setReportDate(e.target.value)}/></div><div className="report-tabs">{[['day','Daily'],['week','Weekly'],['month','Monthly'],['year','Yearly'],['custom','Custom range']].map(([v,l])=><button className={reportMode===v?'selected':''} onClick={()=>setReportMode(v)}>{l}</button>)}</div>{reportMode==='custom'&&<div className="custom-dates"><label>From<input type="date" value={customStart} onChange={e=>setCustomStart(e.target.value)}/></label><label>To<input type="date" value={customEnd} onChange={e=>setCustomEnd(e.target.value)}/></label></div>}{reportData&&<><div className="report-period muted">{reportData.start_date} → {reportData.end_date}</div><section className="stats-grid"><div className="stat-card"><div className="stat-head">TOTAL SALES</div><div className="stat-value">{money(reportData.sales)}</div><div className="stat-foot">{reportData.transactions} transactions</div></div><div className="stat-card"><div className="stat-head">UNITS SOLD</div><div className="stat-value">{reportData.units}</div></div><div className="stat-card"><div className="stat-head">GROSS PROFIT</div><div className="stat-value green">{money(reportData.gross_profit)}</div><div className="stat-foot">Sales less cost of goods</div></div></section><section className="panel"><h3>Sales by day</h3>{reportData.daily?.length?reportData.daily.map(d=><div className="report-bar-row"><span>{d.date}</span><div className="report-bar-track"><i style={{width:(100*Number(d.sales)/Math.max(1,...reportData.daily.map(x=>Number(x.sales))))+'%'}}/></div><b>{money(d.sales)}</b><small>{d.units} units</small></div>):<div className="empty">No sales in this period.</div>}</section><section className="panel"><h3>Product ranking</h3><div className="table-wrap"><table><thead><tr><th>Product</th><th>Units</th><th>Revenue</th><th>Product profit</th></tr></thead><tbody>{(reportData.products||[]).map(p=><tr><td>{p.name}</td><td>{p.units}</td><td>{money(p.sales)}</td><td>{money(p.profit)}</td></tr>)}</tbody></table></div></section><section className="panel"><h3>Sales by hour</h3>{(reportData.hourly||[]).length?reportData.hourly.map(h=><div className="simple-row"><span>{formatIndiaHour(h.hour)} · {h.units} units</span><b>{money(h.sales)}</b></div>):<div className="empty">No hourly sales data.</div>}</section></>}</>}
  {page==='Expenses'&&<><section className="panel form-panel"><h2>Add expense</h2><form className="form-grid" onSubmit={addExpense}><label>Amount (₹)<input required type="number" min=".01" step=".01" value={expenseForm.amount} onChange={e=>setExpenseForm({...expenseForm,amount:e.target.value})}/></label><label>Category<select value={expenseForm.category} onChange={e=>setExpenseForm({...expenseForm,category:e.target.value})}>{['electricity','rent','transport','staff','other'].map(x=><option>{x}</option>)}</select></label><label className="wide">Description<input value={expenseForm.description} onChange={e=>setExpenseForm({...expenseForm,description:e.target.value})}/></label><button className="primary" disabled={busy}>{busy?'Saving…':'Save expense'}</button></form></section><section className="panel"><h3>Expense history</h3>{expenses.filter(e=>e.expense_date===date).map(e=><div className="simple-row"><span>{e.category} · {e.description||e.expense_date}</span><b className="red">{money(e.amount)}</b></div>)}{!expenses.some(e=>e.expense_date===date)&&<div className="empty">No expenses recorded for this date.</div>}</section></>}
  {page==='Admin Panel'&&admin&&<><div className="stats-grid"><div className="stat-card"><div className="stat-head">PRODUCTS</div><div className="stat-value">{products.length}</div></div><div className="stat-card"><div className="stat-head">DATABASE STATUS</div><div className="stat-value green">Connected</div></div><div className="stat-card"><div className="stat-head">SETUP STATUS</div><div className="stat-value">{setup?.initialized?'Complete':'Pending'}</div></div><div className="stat-card"><div className="stat-head">USER ROLE</div><div className="stat-value">Super Admin</div></div></div><section className="panel"><h3>Database & storage usage</h3>{health?<><div className="usage-row"><span>Database</span><b>{(health.database_bytes/1048576).toFixed(1)} MB / {(health.database_limit_bytes/1048576).toFixed(0)} MB</b></div><div className="usage-track"><i style={{width:Math.min(100,100*health.database_bytes/health.database_limit_bytes)+'%'}}/></div><div className="diagnostic-grid"><div><span className="eyebrow">STORAGE BUCKETS</span><b>{health.storage_buckets}</b></div><div><span className="eyebrow">STORAGE OBJECTS</span><b>{health.storage_objects}</b></div><div><span className="eyebrow">IMAGE STORAGE</span><b>{(health.storage_bytes/1048576).toFixed(2)} MB used</b></div><div><span className="eyebrow">SAVED SALES</span><b>{health.sales}</b></div></div></>:<p className="muted">Loading verified usage metrics…</p>}<p className="muted small">Storage quota is separate from database quota. Product images are kept in the Supabase product-images bucket.</p></section><section className="panel"><h3>System administration</h3><p className="muted">Catalogue and scanner controls are protected by database role checks.</p><button className="secondary" onClick={()=>setPage('Scanner Settings')}>Open scanner settings</button></section><section className="panel"><h3>One-time opening stock setup</h3>{setup?.initialized?<div className="alert success">Opening stock was initialized on {setup.starting_date}. This wizard is locked.</div>:<><p className="muted">Enter the actual full-case quantities held in the godown. Fridge stock starts at zero and is filled through case transfers.</p><form onSubmit={initialize}><div className="table-wrap"><table><thead><tr><th>Product</th><th>Godown cases</th></tr></thead><tbody>{products.map(p=><tr><td>{p.name}<small className="block muted">{p.case_capacity} bottles per case</small></td><td><input className="qty-input" type="number" min="0" step="1" value={opening[p.id]?.g??''} onChange={e=>setOpening(o=>({...o,[p.id]:{...o[p.id],g:e.target.value}}))}/></td></tr>)}</tbody></table></div><p className="muted small">All quantities are full cases only. Fridge stock remains internal and is replenished through case transfers. This one-time action is permanent.</p><button className="primary" disabled={busy}>{busy?'Saving…':'Confirm and initialize stock'}</button></form></>}</section></>}
{page==='Admin Panel'&&admin&&<section className="panel form-panel"><h3>Manage Beers / Add New Beer</h3><p className="muted">Only the required product details are shown here. New products automatically get zero Godown and Fridge stock.</p><div className="form-grid"><label className="wide">Edit existing beer<select value={productEdit.id||''} onChange={e=>{const p=adminProducts.find(x=>x.id===e.target.value);setProductEdit(p?{id:p.id,name:p.name,barcode:p.barcode,case_capacity:String(p.case_capacity),selling_price:String(p.selling_price),purchase_cost:String(p.purchase_cost),godown_low_stock:String(p.godown_low_stock),fridge_low_stock:String(p.fridge_low_stock),image_url:p.image_url||'',case_image_url:p.case_image_url||'',is_active:p.is_active}:emptyBeerForm());setBeerImageFile(null);setCaseImageFile(null)}}><option value="">Add a new beer instead</option>{adminProducts.map(p=><option key={p.id} value={p.id}>{p.name}{p.is_active?'':' · Inactive'}{p.barcode_is_placeholder?' · PLACEHOLDER BARCODE':''}</option>)}</select></label><div className="wide"><button type="button" className="secondary" onClick={()=>{setProductEdit(emptyBeerForm());setBeerImageFile(null);setCaseImageFile(null)}}>+ Add New Beer</button></div></div><form className="form-grid" onSubmit={saveBeer}><label>Product Name<input required maxLength="120" value={productEdit.name} onChange={e=>setProductEdit({...productEdit,name:e.target.value})}/></label><label>Barcode Number<input required inputMode="numeric" pattern="[0-9]{8,64}" value={productEdit.barcode} onChange={e=>setProductEdit({...productEdit,barcode:e.target.value.replace(/\D/g,'')})}/>{isPlaceholderBarcode(productEdit.barcode)&&<small className="muted">PLACEHOLDER BARCODE · replace with verified manufacturer barcode when available.</small>}</label><label>Units per Case<input type="number" min="1" step="1" required value={productEdit.case_capacity} onChange={e=>setProductEdit({...productEdit,case_capacity:e.target.value})}/></label><label>Selling Price (₹)<input type="number" min="0" step=".01" required value={productEdit.selling_price} onChange={e=>setProductEdit({...productEdit,selling_price:e.target.value})}/></label><label>Purchase Cost (₹)<input type="number" min="0" step=".01" required value={productEdit.purchase_cost} onChange={e=>setProductEdit({...productEdit,purchase_cost:e.target.value})}/></label><label>Godown Low-Stock Threshold<input type="number" min="0" step="1" required value={productEdit.godown_low_stock} onChange={e=>setProductEdit({...productEdit,godown_low_stock:e.target.value})}/></label><label>Fridge Low-Stock Threshold<input type="number" min="0" step="1" required value={productEdit.fridge_low_stock} onChange={e=>setProductEdit({...productEdit,fridge_low_stock:e.target.value})}/></label>{!productEdit.id&&<><label>Initial Godown Stock (bottles)<input type="number" min="0" step="1" value={productEdit.initial_godown_quantity} onChange={e=>setProductEdit({...productEdit,initial_godown_quantity:e.target.value})}/></label><label>Initial Fridge Stock (bottles)<input type="number" min="0" step="1" value={productEdit.initial_fridge_quantity} onChange={e=>setProductEdit({...productEdit,initial_fridge_quantity:e.target.value})}/></label></>}<label>Beer Image (PNG / JPG / WebP, max 4 MB)<input type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>setBeerImageFile(e.target.files?.[0]||null)}/>{beerImageFile&&<small className="muted">Selected: {beerImageFile.name}</small>}</label><label>Case Image (Godown display · PNG / JPG / WebP, max 4 MB)<input type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>setCaseImageFile(e.target.files?.[0]||null)}/>{caseImageFile&&<small className="muted">Selected: {caseImageFile.name}</small>}</label><button className="primary" disabled={busy}>{busy?'Saving…':productEdit.id?'Save Beer Details':'Add New Beer'}</button><button type="button" className="secondary" onClick={()=>{setProductEdit(emptyBeerForm());setBeerImageFile(null);setCaseImageFile(null)}}>Reset Form</button>{productEdit.id&&<button type="button" className="secondary" onClick={async()=>{setBusy(true);try{await invoke('set_product_active',{p_product_id:productEdit.id,p_is_active:!productEdit.is_active});say(productEdit.is_active?'Beer discontinued':'Beer reactivated');setProductEdit({...productEdit,is_active:!productEdit.is_active});await refresh()}catch(e){fail(e)}finally{setBusy(false)}}}>{productEdit.is_active?'Discontinue Beer':'Reactivate Beer'}</button>}</form></section>}{page==='Admin Panel'&&admin&&<section className="panel form-panel"><h3>First-time Fridge Stock Setup</h3>{fridgeSummary?.setup_complete?<div className="alert success">Fridge opening stock setup is complete. Daily opening snapshots are recorded automatically.</div>:<><p className="muted">Enter actual quantities already present in the fridge. This one-time opening entry does not deduct Godown stock or create a transfer.</p><form onSubmit={initializeFridge}><div className="table-wrap"><table><thead><tr><th>Product</th><th>Fridge cases</th><th>Loose bottles</th></tr></thead><tbody>{products.map(p=><tr key={p.id}><td>{p.name}<small className="block muted">{p.case_capacity} bottles/case · Godown {bal(p.id,'godown')}</small></td><td><input className="qty-input" type="number" min="0" step="1" value={fridgeOpening[p.id]?.cases??''} onChange={e=>setFridgeOpening(o=>({...o,[p.id]:{...o[p.id],cases:e.target.value}}))}/></td><td><input className="qty-input" type="number" min="0" step="1" value={fridgeOpening[p.id]?.loose??''} onChange={e=>setFridgeOpening(o=>({...o,[p.id]:{...o[p.id],loose:e.target.value}}))}/></td></tr>)}</tbody></table></div><label>Complimentary stock (bottles)<input type="number" min="0" step="1" value={fridgeComplimentary} onChange={e=>setFridgeComplimentary(e.target.value)}/></label><button className="primary" disabled={busy||!setup?.initialized}>{busy?'Saving…':'Initialize fridge stock'}</button>{!setup?.initialized&&<small>Complete Godown opening stock setup first.</small>}</form></>}</section>}
{page==='Admin Panel'&&admin&&fridgeSummary?.setup_complete&&<section className="panel form-panel"><h3>Complimentary Stock Management</h3><p className="muted">Only Super Admin can change this quantity. It is separate from paid sale stock.</p><form className="form-grid" onSubmit={saveComplimentary}><label>Complimentary bottles<input type="number" min="0" step="1" value={complimentaryInput} onChange={e=>setComplimentaryInput(e.target.value)}/></label><button className="primary" disabled={busy}>{busy?'Saving…':'Save complimentary stock'}</button></form></section>}
{page==='Admin Panel'&&admin&&<section className="panel form-panel"><h3>Total Profit Adjustment</h3><p className="muted">Set an exact profit baseline. Future completed sales add their actual profit automatically.</p><form className="form-grid" onSubmit={saveTotalProfit}><label>Total Profit (₹)<input type="number" min="0" step="0.01" value={profitInput} onChange={e=>setProfitInput(e.target.value)} required placeholder={money(totalProfit)}/></label><button className="primary" disabled={busy||profitInput==='' }>{busy?'Saving…':'Save Total Profit'}</button></form></section>}
{page==='Scanner Settings'&&admin&&<ScannerSettings scanner={scanner} invoke={invoke} refresh={refresh} say={say} fail={fail} busy={busy} setBusy={setBusy}/>}
  {page==='Admin Panel'&&admin&&<section className="panel form-panel"><h3>Manual Beer Sale</h3><p className="muted">Record a sale missed by the scanner. This uses the same Fridge, revenue and profit accounting.</p><form className="form-grid" onSubmit={submitManualSale}><label>Beer<select required value={manualSale.product_id} onChange={e=>setManualSale(v=>({...v,product_id:e.target.value}))}><option value="">Select beer</option>{products.map(p=><option key={p.id} value={p.id}>{p.name} · Fridge {bal(p.id,'fridge')}</option>)}</select></label><label>Quantity<input type="number" min="1" step="1" required value={manualSale.quantity} onChange={e=>setManualSale(v=>({...v,quantity:e.target.value}))}/></label><label>Select hour<select required value={manualSale.hourValue&&manualHourOptions.some(option=>option.value===manualSale.hourValue)?manualSale.hourValue:manualHourOptions[0]?.value||''} onChange={e=>setManualSale(v=>({...v,hourValue:e.target.value}))}>{manualHourOptions.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}</select></label><button className="primary" disabled={busy||!setup?.data_epoch}>{busy?'Saving…':'Save Manual Sale'}</button></form></section>}{page==='Admin Panel'&&admin&&<section className="panel form-panel"><h3>Reset old business data</h3><p className="muted">This clears sales, expenses, stock movements and Godown/Fridge quantities. It keeps product catalogue, barcodes, prices, conversion, user accounts, scanner and Fridge reminder settings, and image assets. Old offline scans are invalidated by a new business period ID.</p><form className="form-grid" onSubmit={resetBusinessData}><label className="wide">Type RESET YASH BEER SHOP DATA to confirm<input value={resetConfirmation} onChange={e=>setResetConfirmation(e.target.value)} autoComplete="off"/></label><button className="danger" disabled={busy||resetConfirmation!=='RESET YASH BEER SHOP DATA'}>{busy?'Resetting…':'Reset business data'}</button></form><small className="muted">This reset is permanent. This button is enabled only for the Super Admin.</small></section>}{salePopup?.kind==='success'&&page!=='Scanner Test'&&<div className={'sale-success-overlay '+(salePopup.closing?'closing':'')} role="presentation" aria-live="polite"><div className="sale-beer-stage"><div className="sale-beer-glow"/><i className="sale-beer-ring"/><i className="sale-beer-ring second"/>{salePopup.product?.image_url?<img className="sale-beer-bottle" src={salePopup.product.image_url} alt={salePopup.product.name||'Beer'}/>:<div className="sale-beer-bottle sale-beer-fallback"><Beer size={170} strokeWidth={1.2}/></div>}<div className="sale-beer-price">{money(salePopup.product?.selling_price)}</div>{Array.from({length:22},(_,i)=>{const angle=i*2.399;return <i key={'bubble'+i} className="sale-beer-bubble" style={{left:(8+(i*37)%84)+'%',width:(6+(i*7)%13)+'px',height:(6+(i*7)%13)+'px',animationDelay:(.25+(i%8)*.17)+'s',animationDuration:(1.4+(i%5)*.22)+'s','--bubble-x':Math.round(Math.sin(angle)*42)+'px'}}/>})}{Array.from({length:18},(_,i)=>{const angle=i/18*Math.PI*2,r=145+(i%4)*20;return <i key={'spark'+i} className="sale-beer-spark" style={{'--spark-x':Math.cos(angle)*r+'px','--spark-y':Math.sin(angle)*r+'px',animationDelay:(.25+(i%4)*.04)+'s',background:['#ffd54a','#ff5a3c','#fff','#4fc3f7','#ffb300'][i%5]}}/>})}</div></div>}
  <footer>YASH BEER SHOP <span>· Secure business workspace · India Standard Time</span></footer>
  </main>
 </div>
}
function ScannerSettings({scanner,invoke,refresh,say,fail,busy,setBusy}){
 const [s,setS]=useState(scanner||{});useEffect(()=>setS(scanner||{}),[scanner]);
 const save=async e=>{e.preventDefault();setBusy(true);try{await invoke('update_scanner_settings',{p_enabled:s.enabled,p_auto_sale:s.auto_sale,p_sound_enabled:s.sound_enabled,p_auto_focus:s.auto_focus,p_success_notifications:s.success_notifications,p_input_mode:s.input_mode,p_prefix:s.prefix||'',p_suffix:s.suffix,p_completion_timeout_ms:Number(s.completion_timeout_ms),p_min_length:Number(s.min_length),p_max_length:Number(s.max_length),p_duplicate_prevention_enabled:!!s.duplicate_prevention_enabled,p_duplicate_window_ms:Number(s.duplicate_window_ms||0),p_min_scan_interval_ms:Number(s.min_scan_interval_ms||0),p_processing_delay_ms:Number(s.processing_delay_ms||0)});say('Scanner settings saved securely');await refresh()}catch(e){fail(e)}finally{setBusy(false)}};
 const toggle=(key,label,desc)=><label className="toggle-row"><span><b>{label}</b><small>{desc}</small></span><input type="checkbox" checked={!!s[key]} onChange={e=>setS({...s,[key]:e.target.checked})}/></label>;
 return <section className="panel form-panel"><div className="panel-head"><div><h2>Scanner settings</h2><p className="muted">Protected configuration · Super Admin only</p></div><ShieldCheck/></div><div className="diagnostic-grid"><div><span className="eyebrow">MODEL</span><b>ATPOS AT-1100LW</b></div><div><span className="eyebrow">INPUT STATUS</span><b>Keyboard input ready for testing</b></div><div><span className="eyebrow">LAST SCAN</span><b>Available in diagnostics</b></div><div><span className="eyebrow">CONNECTION</span><b>Physical USB status not detectable</b></div></div><form onSubmit={save}>{toggle('enabled','Enable barcode scanning','Allow barcode scans in the application.')}{toggle('auto_sale','Automatic sale after valid scan','A valid scan commits one fridge sale.')}{toggle('sound_enabled','Sound feedback','Browser sound may be restricted by device settings.')}{toggle('auto_focus','Automatic scanner focus','Keep the diagnostic field ready for scanning.')}{toggle('success_notifications','Success notifications','Show a confirmation after database commit.')}<div className="form-grid"><label>Input mode<select value={s.input_mode||'keyboard_wedge'} onChange={e=>setS({...s,input_mode:e.target.value})}><option value="keyboard_wedge">USB HID keyboard</option><option value="manual">Manual only</option></select></label><label>Suffix<select value={s.suffix||'Enter'} onChange={e=>setS({...s,suffix:e.target.value})}><option>Enter</option><option>Tab</option><option>None</option></select></label><label>Prefix<input value={s.prefix||''} onChange={e=>setS({...s,prefix:e.target.value})}/></label><label>Completion timeout (ms)<input type="number" min="30" max="2000" value={s.completion_timeout_ms||120} onChange={e=>setS({...s,completion_timeout_ms:e.target.value})}/></label><label>Minimum barcode length<input type="number" min="1" max="64" value={s.min_length||8} onChange={e=>setS({...s,min_length:e.target.value})}/></label><label>Maximum barcode length<input type="number" min="1" max="64" value={s.max_length||18} onChange={e=>setS({...s,max_length:e.target.value})}/></label><label>Duplicate prevention window (ms)<input type="number" min="0" max="10000" value={s.duplicate_window_ms??350} onChange={e=>setS({...s,duplicate_window_ms:e.target.value})}/></label><label>Minimum scan interval (ms)<input type="number" min="0" max="10000" value={s.min_scan_interval_ms??0} onChange={e=>setS({...s,min_scan_interval_ms:e.target.value})}/></label><label>Processing delay (ms)<input type="number" min="0" max="5000" value={s.processing_delay_ms??0} onChange={e=>setS({...s,processing_delay_ms:e.target.value})}/></label></div>{toggle('duplicate_prevention_enabled','Prevent accidental duplicate scans','Ignore the same barcode only within the configured duplicate window.')}<button className="primary" disabled={busy}>{busy?'Saving…':'Save scanner settings'}</button></form><div className="guide"><h3>AT-1100LW connection guide</h3><ol><li>Plug the wireless USB receiver into the laptop.</li><li>Switch on the scanner and check its battery.</li><li>Open Scanner Test and click the scan field.</li><li>Scan one of your product barcodes and check the complete digits.</li></ol><p className="muted">A browser can detect incoming keyboard characters, but cannot reliably confirm physical USB hardware connectivity.</p></div></section>
}
class ShopErrorBoundary extends React.Component {
 constructor(props){super(props);this.state={failed:false}}
 static getDerivedStateFromError(){return {failed:true}}
 componentDidCatch(error,info){console.error('Shop UI rendering error',error,info)}
 render(){if(this.state.failed)return <div className="loading"><section className="login-card startup-error" role="alert"><AlertTriangle size={28}/><h2>The shop screen hit an unexpected error</h2><p>Your saved business data is unchanged. Restart the app to recover.</p><button className="primary full" onClick={()=>window.location.reload()}>Restart app</button></section></div>;return this.props.children}
}
createRoot(document.getElementById('root')).render(<ShopErrorBoundary><App/></ShopErrorBoundary>);
if('serviceWorker' in navigator){window.addEventListener('load',()=>navigator.serviceWorker.register('/sw.js',{scope:'/',updateViaCache:'none'}).then(registration=>registration.update().catch(err=>console.warn('Service worker update check failed',err))).catch(err=>console.warn('Service worker registration failed',err)));}
