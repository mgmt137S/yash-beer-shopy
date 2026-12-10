const DB_NAME = 'yash-beer-shop-offline';
const DB_VERSION = 1;
export const MAX_PENDING_SCANS = 15;
const SCAN_STORE = 'scans';
const SNAPSHOT_STORE = 'snapshots';

let databasePromise;

function openDatabase(indexedDBApi = globalThis.indexedDB) {
  if (!indexedDBApi) return Promise.reject(new Error('This browser does not support local offline storage.'));
  if (!databasePromise) {
    databasePromise = new Promise((resolve, reject) => {
      const request = indexedDBApi.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(SCAN_STORE)) {
          const scans = db.createObjectStore(SCAN_STORE, { keyPath: 'id' });
          scans.createIndex('status', 'status', { unique: false });
          scans.createIndex('scanned_at', 'scanned_at', { unique: false });
        }
        if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) db.createObjectStore(SNAPSHOT_STORE, { keyPath: 'key' });
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); databasePromise = null; };
        resolve(db);
      };
      request.onerror = () => { databasePromise = null; reject(request.error || new Error('Could not open local offline storage.')); };
      request.onblocked = () => { databasePromise = null; reject(new Error('Offline storage is busy in another app tab. Close duplicate tabs and retry.')); };
    });
  }
  return databasePromise;
}

// Resolve writes only after IndexedDB confirms the transaction was committed.
function transactionResult(request, transaction) {
  return new Promise((resolve, reject) => {
    let value;
    let requestDone = false;
    request.onsuccess = () => { value = request.result; requestDone = true; };
    request.onerror = () => reject(request.error || new Error('Local storage request failed.'));
    transaction.oncomplete = () => resolve(requestDone ? value : undefined);
    transaction.onerror = () => reject(transaction.error || new Error('Local storage transaction failed.'));
    transaction.onabort = () => reject(transaction.error || new Error('Local storage transaction was aborted.'));
  });
}

export function createIndexedDbStorage(indexedDBApi = globalThis.indexedDB) {
  return {
    async putScan(scan) {
      const db = await openDatabase(indexedDBApi);
      return new Promise((resolve, reject) => {
        const tx = db.transaction(SCAN_STORE, 'readwrite');
        const store = tx.objectStore(SCAN_STORE);
        let result;
        const existing = store.get(scan.id);
        existing.onsuccess = () => {
          if (!existing.result) {
            const count = store.count();
            count.onsuccess = () => {
              if (count.result >= MAX_PENDING_SCANS) {
                tx.abort();
                reject(new Error('Offline scan queue is full (15 scans). Connect to the internet and sync pending scans before scanning more.'));
                return;
              }
              store.put(scan);
              result = scan;
            };
            count.onerror = () => reject(count.error || new Error('Could not check offline queue capacity.'));
          } else {
            store.put(scan);
            result = scan;
          }
        };
        existing.onerror = () => reject(existing.error || new Error('Could not check existing offline scan.'));
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error || new Error('Local offline queue transaction failed.'));
        tx.onabort = () => reject(tx.error || new Error('Local offline queue transaction was aborted.'));
      });
    },
    async getScans() {
      const db = await openDatabase(indexedDBApi);
      const tx = db.transaction(SCAN_STORE, 'readonly');
      return transactionResult(tx.objectStore(SCAN_STORE).getAll(), tx);
    },
    async deleteScan(id) {
      const db = await openDatabase(indexedDBApi);
      const tx = db.transaction(SCAN_STORE, 'readwrite');
      return transactionResult(tx.objectStore(SCAN_STORE).delete(id), tx);
    },
    async deleteScanIfPending(id) {
      const db = await openDatabase(indexedDBApi);
      return new Promise((resolve, reject) => {
        const tx = db.transaction(SCAN_STORE, 'readwrite');
        const store = tx.objectStore(SCAN_STORE);
        let removed = false;
        const request = store.get(id);
        request.onsuccess = () => {
          if (request.result?.status === 'pending') { store.delete(id); removed = true; }
        };
        request.onerror = () => reject(request.error || new Error('Could not check pending scan state.'));
        tx.oncomplete = () => resolve(removed);
        tx.onerror = () => reject(tx.error || new Error('Could not atomically remove the confirmed sale.'));
        tx.onabort = () => reject(tx.error || new Error('Confirmed sale queue transaction was aborted.'));
      });
    },
    async saveSnapshot(key, value) {
      const db = await openDatabase(indexedDBApi);
      const tx = db.transaction(SNAPSHOT_STORE, 'readwrite');
      return transactionResult(tx.objectStore(SNAPSHOT_STORE).put({ key, value, updated_at: new Date().toISOString() }), tx);
    },
    async getSnapshot(key) {
      const db = await openDatabase(indexedDBApi);
      const tx = db.transaction(SNAPSHOT_STORE, 'readonly');
      const result = await transactionResult(tx.objectStore(SNAPSHOT_STORE).get(key), tx);
      return result?.value ?? null;
    }
  };
}

export async function requestPersistentStorage(navigatorApi = globalThis.navigator) {
  const storage = navigatorApi?.storage;
  if (!storage?.persist) return null;
  try { return await storage.persist(); }
  catch { return false; }
}

export function createOfflineQueue(storage) {
  if (!storage) throw new Error('Offline queue storage adapter is required.');
  return {
    async enqueue(scan) {
      const item = {
        ...scan,
        id: scan.id,
        scanned_at: scan.scanned_at || new Date().toISOString(),
        status: scan.status || 'pending',
        attempts: Number(scan.attempts || 0),
        last_error: scan.last_error || null
      };
      if (!item.id || !item.barcode || !item.scanned_at) throw new Error('A unique scan ID, barcode and scan timestamp are required.');
      await storage.putScan(item);
      return item;
    },
    async all() {
      const rows = await storage.getScans();
      return [...rows].sort((a, b) => String(a.scanned_at).localeCompare(String(b.scanned_at)));
    },
    async pending() { return (await this.all()).filter((row) => row.status === 'pending'); },
    async capacity() { const count = (await this.all()).length; return { count, max: MAX_PENDING_SCANS, available: Math.max(0, MAX_PENDING_SCANS - count) }; },
    async cancelRequests() { return (await this.all()).filter((row) => row.status === 'cancel_requested'); },
    async requestCancel(id, requestedAt = new Date().toISOString()) {
      const rows = await storage.getScans();
      const item = rows.find((row) => row.id === id);
      if (!item) throw new Error('Pending scan was not found in local storage.');
      if (item.status === 'cancel_requested') return item;
      if (!['pending', 'failed'].includes(item.status)) throw new Error('This scan can no longer be cancelled locally.');
      const updated = { ...item, status: 'cancel_requested', cancel_requested_at: requestedAt, last_error: null };
      await storage.putScan(updated);
      return updated;
    },
    async remove(id) { await storage.deleteScan(id); },
    async removeIfPending(id) {
      if (storage.deleteScanIfPending) return storage.deleteScanIfPending(id);
      const item = (await storage.getScans()).find((row) => row.id === id);
      if (item?.status !== 'pending') return false;
      await storage.deleteScan(id);
      return true;
    },
    async markFailed(id, message) {
      const rows = await storage.getScans();
      const item = rows.find((row) => row.id === id);
      if (!item) return;
      await storage.putScan({ ...item, status: item.cancel_requested_at ? 'cancel_failed' : 'failed', last_error: String(message || 'Sync failed'), attempts: Number(item.attempts || 0) + 1 });
    },
    async retryFailed(id) {
      const rows = await storage.getScans();
      const item = rows.find((row) => row.id === id);
      if (!item) return;
      await storage.putScan({ ...item, status: item.cancel_requested_at ? 'cancel_requested' : 'pending', last_error: null });
    },
    async saveSnapshot(value) { await storage.saveSnapshot('shop-bootstrap', value); },
    async readSnapshot() { return storage.getSnapshot('shop-bootstrap'); },
    async saveOptions(value) { await storage.saveSnapshot('shop-options', value); },
    async readOptions() { return storage.getSnapshot('shop-options'); }
  };
}

export const offlineQueue = createOfflineQueue(createIndexedDbStorage());
