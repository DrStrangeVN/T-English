/**
 * Async IndexedDB Persistence Layer with Safe Fallback.
 * Stores full T-English state without hitting the 5MB localStorage ceiling.
 */

const DB_NAME = 't-english-v3-idb';
const STORE_NAME = 'state_snapshots';
const STATE_RECORD_KEY = 'primary';

let connection: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (connection) return connection;
  connection = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE_NAME)) {
          req.result.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => { db.close(); connection = null; };
        db.onclose = () => { connection = null; };
        resolve(db);
      };
      req.onerror = () => { connection = null; resolve(null); };
    } catch {
      resolve(null);
    }
  });
  // A failed open can be retried on the next request.
  void connection.then((db) => { if (!db) connection = null; });
  return connection;
}

export async function saveStateToIdb<T>(state: T): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      // Compare inside this transaction so an older popover cannot clobber a newer save.
      const store = tx.objectStore(STORE_NAME);
      const read = store.get(STATE_RECORD_KEY);
      read.onsuccess = () => {
        const incoming = (state as { updatedAt?: number })?.updatedAt ?? 0;
        if ((read.result?.updatedAt ?? 0) <= incoming) {
          try { store.put(state, STATE_RECORD_KEY); }
          catch { tx.abort(); }
        }
      };
      tx.oncomplete = () => {
        resolve(true);
      };
      tx.onabort = tx.onerror = () => {
        resolve(false);
      };
    } catch {
      resolve(false);
    }
  });
}

export async function loadStateFromIdb<T>(): Promise<T | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(STATE_RECORD_KEY);
      req.onsuccess = () => {
        resolve((req.result as T | undefined) ?? null);
      };
      tx.onabort = req.onerror = () => {
        resolve(null);
      };
    } catch {
      resolve(null);
    }
  });
}
