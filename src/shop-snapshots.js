const DB_NAME = 'yash-beer-shop-offline';
const DB_VERSION = 2;
const SNAPSHOT_STORE = 'snapshots';

let databasePromise;

function openDatabase(indexedDBApi = globalThis.indexedDB) {
  if (!indexedDBApi) return Promise.reject(new Error('This browser does not support local shop snapshots.'));
  if (!databasePromise) {
    databasePromise = new Promise((resolve, reject) => {
      const request = indexedDBApi.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        // Remove the former barcode queue store so old pending scans can never be replayed.
        if (db.objectStoreNames.contains('scans')) db.deleteObjectStore('scans');
        if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) db.createObjectStore(SNAPSHOT_STORE, { keyPath: 'key' });
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); databasePromise = null; };
        resolve(db);
      };
      request.onerror = () => { databasePromise = null; reject(request.error || new Error('Could not open local shop snapshots.')); };
      request.onblocked = () => { databasePromise = null; reject(new Error('Local shop storage is busy in another tab. Close duplicate tabs and retry.')); };
    });
  }
  return databasePromise;
}

function transactionResult(request, transaction) {
  return new Promise((resolve, reject) => {
    let value;
    let requestDone = false;
    request.onsuccess = () => { value = request.result; requestDone = true; };
    request.onerror = () => reject(request.error || new Error('Local snapshot request failed.'));
    transaction.oncomplete = () => resolve(requestDone ? value : undefined);
    transaction.onerror = () => reject(transaction.error || new Error('Local snapshot transaction failed.'));
    transaction.onabort = () => reject(transaction.error || new Error('Local snapshot transaction was aborted.'));
  });
}

const storage = {
  async save(key, value) {
    const db = await openDatabase();
    const tx = db.transaction(SNAPSHOT_STORE, 'readwrite');
    return transactionResult(tx.objectStore(SNAPSHOT_STORE).put({ key, value, updated_at: new Date().toISOString() }), tx);
  },
  async read(key) {
    const db = await openDatabase();
    const tx = db.transaction(SNAPSHOT_STORE, 'readonly');
    const result = await transactionResult(tx.objectStore(SNAPSHOT_STORE).get(key), tx);
    return result?.value ?? null;
  }
};

// Snapshots are read-only fallback data; barcode sales are never stored locally.
export const shopSnapshots = {
  async saveSnapshot(value) { return storage.save('shop-bootstrap', value); },
  async readSnapshot() { return storage.read('shop-bootstrap'); },
  async saveOptions(value) { return storage.save('shop-options', value); },
  async readOptions() { return storage.read('shop-options'); }
};
