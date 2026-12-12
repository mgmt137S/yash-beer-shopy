const DB_NAME = 'yash-beer-shop-offline';
const DB_VERSION = 3;
const SNAPSHOT_STORE = 'snapshots';
const PENDING_SALES_STORE = 'pending_sales';

let databasePromise;

function openDatabase(indexedDBApi = globalThis.indexedDB) {
  if (!indexedDBApi) return Promise.reject(new Error('This browser does not support local shop storage.'));
  if (!databasePromise) {
    databasePromise = new Promise((resolve, reject) => {
      const request = indexedDBApi.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = event => {
        const db = request.result;
        // Remove the obsolete v1 scan queue. New queued sales use a separate, validated store.
        if (db.objectStoreNames.contains('scans')) db.deleteObjectStore('scans');
        if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) db.createObjectStore(SNAPSHOT_STORE, { keyPath: 'key' });
        if (!db.objectStoreNames.contains(PENDING_SALES_STORE)) {
          const store = db.createObjectStore(PENDING_SALES_STORE, { keyPath: 'id' });
          store.createIndex('user_id', 'user_id', { unique: false });
          store.createIndex('idempotency_key', 'idempotency_key', { unique: true });
        }
        // A prior v2 database had snapshots only; v3 creates the new queue without replaying old scans.
        if (event.oldVersion < 2 && db.objectStoreNames.contains('scans')) db.deleteObjectStore('scans');
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); databasePromise = null; };
        resolve(db);
      };
      request.onerror = () => { databasePromise = null; reject(request.error || new Error('Could not open local shop storage.')); };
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
    request.onerror = () => reject(request.error || new Error('Local shop storage request failed.'));
    transaction.oncomplete = () => resolve(requestDone ? value : undefined);
    transaction.onerror = () => reject(transaction.error || new Error('Local shop storage transaction failed.'));
    transaction.onabort = () => reject(transaction.error || new Error('Local shop storage transaction was aborted.'));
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

export const shopSnapshots = {
  async saveSnapshot(value) { return storage.save('shop-bootstrap', value); },
  async readSnapshot() { return storage.read('shop-bootstrap'); },
  async saveOptions(value) { return storage.save('shop-options', value); },
  async readOptions() { return storage.read('shop-options'); }
};

export const pendingSales = {
  async save(record) {
    const db = await openDatabase();
    const tx = db.transaction(PENDING_SALES_STORE, 'readwrite');
    return transactionResult(tx.objectStore(PENDING_SALES_STORE).put(record), tx);
  },
  async list(userId) {
    const db = await openDatabase();
    const tx = db.transaction(PENDING_SALES_STORE, 'readonly');
    const rows = await transactionResult(tx.objectStore(PENDING_SALES_STORE).getAll(), tx);
    return (rows || []).filter(row => !userId || row.user_id === userId)
      .sort((a, b) => String(a.scanned_at).localeCompare(String(b.scanned_at)));
  },
  async remove(id) {
    const db = await openDatabase();
    const tx = db.transaction(PENDING_SALES_STORE, 'readwrite');
    return transactionResult(tx.objectStore(PENDING_SALES_STORE).delete(id), tx);
  },
  async update(id, patch) {
    const db = await openDatabase();
    const readTx = db.transaction(PENDING_SALES_STORE, 'readonly');
    const current = await transactionResult(readTx.objectStore(PENDING_SALES_STORE).get(id), readTx);
    if (!current) return null;
    const writeTx = db.transaction(PENDING_SALES_STORE, 'readwrite');
    return transactionResult(writeTx.objectStore(PENDING_SALES_STORE).put({ ...current, ...patch, id }), writeTx);
  }
};
