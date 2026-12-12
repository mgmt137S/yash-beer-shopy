const DB_NAME='yash-beer-shop-offline-sales';
const STORE='pending_sales';
let dbPromise;
function openDb(){
 if(!globalThis.indexedDB)return Promise.reject(new Error('This browser does not support persistent offline sales storage.'));
 if(!dbPromise)dbPromise=new Promise((resolve,reject)=>{
  const req=indexedDB.open(DB_NAME,1);
  req.onupgradeneeded=()=>{const db=req.result;if(!db.objectStoreNames.contains(STORE)){const store=db.createObjectStore(STORE,{keyPath:'idempotency_key'});store.createIndex('user_id','user_id',{unique:false});store.createIndex('created_at','created_at',{unique:false})}};
  req.onsuccess=()=>{const db=req.result;db.onversionchange=()=>{db.close();dbPromise=null};resolve(db)};
  req.onerror=()=>{dbPromise=null;reject(req.error||new Error('Could not open offline sales storage'))};
  req.onblocked=()=>{dbPromise=null;reject(new Error('Offline sales storage is busy in another tab'))};
 });
 return dbPromise;
}
function requestValue(req,tx){return new Promise((resolve,reject)=>{let value;req.onsuccess=()=>value=req.result;req.onerror=()=>reject(req.error||new Error('Offline sales storage request failed'));tx.oncomplete=()=>resolve(value);tx.onerror=()=>reject(tx.error||new Error('Offline sales storage transaction failed'));tx.onabort=()=>reject(tx.error||new Error('Offline sales storage transaction aborted'))})}
export const offlineSales={
 async enqueue(sale){const db=await openDb();const tx=db.transaction(STORE,'readwrite');return requestValue(tx.objectStore(STORE).add({...sale,created_at:sale.created_at||new Date().toISOString()}),tx)},
 async list(userId){const db=await openDb();const tx=db.transaction(STORE,'readonly');const rows=await requestValue(tx.objectStore(STORE).getAll(),tx);return (rows||[]).filter(row=>!userId||row.user_id===userId).sort((a,b)=>String(a.created_at).localeCompare(String(b.created_at)))},
 async remove(key){const db=await openDb();const tx=db.transaction(STORE,'readwrite');return requestValue(tx.objectStore(STORE).delete(key),tx)},
 async update(key,patch){const db=await openDb();const readTx=db.transaction(STORE,'readonly');const current=await requestValue(readTx.objectStore(STORE).get(key),readTx);if(!current)return null;const writeTx=db.transaction(STORE,'readwrite');return requestValue(writeTx.objectStore(STORE).put({...current,...patch,idempotency_key:key}),writeTx)},
 async clearUser(userId){const rows=await this.list(userId);for(const row of rows)await this.remove(row.idempotency_key);return rows.length}
};
