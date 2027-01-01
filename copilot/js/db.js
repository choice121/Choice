// Choice Copilot — Zero-Dependency IndexedDB Local-First Store & Offline Outbox
const DB_NAME = 'choice_copilot_db_v1';
const DB_VERSION = 1;

let _dbPromise = null;

export function openCopilotDB() {
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('clients')) {
        db.createObjectStore('clients', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('messages')) {
        const ms = db.createObjectStore('messages', { keyPath: 'id' });
        ms.createIndex('customer_id', 'customer_id', { unique: false });
      }
      if (!db.objectStoreNames.contains('curations')) {
        db.createObjectStore('curations', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('rules')) {
        db.createObjectStore('rules', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('outbox')) {
        db.createObjectStore('outbox', { keyPath: 'local_id' });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return _dbPromise;
}

async function tx(storeName, mode, fn) {
  const db = await openCopilotDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(storeName, mode);
    const store = t.objectStore(storeName);
    const res = fn(store, t);
    t.oncomplete = () => resolve(res?._val !== undefined ? res._val : (res?.result ?? undefined));
    t.onerror = () => reject(t.error);
  });
}

export async function getAll(storeName) {
  const db = await openCopilotDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(storeName, 'readonly');
    const req = t.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
    req.onerror = () => reject(req.error);
  });
}

export async function putMany(storeName, items, replaceAll = false) {
  if (!Array.isArray(items)) return;
  const db = await openCopilotDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(storeName, 'readwrite');
    const store = t.objectStore(storeName);
    if (replaceAll) store.clear();
    for (const item of items) {
      if (item && (item.id || item.local_id || item.key)) {
        store.put(item);
      }
    }
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

export async function putOne(storeName, item) {
  return tx(storeName, 'readwrite', (store) => store.put(item));
}

export async function deleteOne(storeName, key) {
  return tx(storeName, 'readwrite', (store) => store.delete(key));
}

export async function getMessagesForCustomer(customerId) {
  const db = await openCopilotDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction('messages', 'readonly');
    const idx = t.objectStore('messages').index('customer_id');
    const req = idx.getAll(customerId);
    req.onsuccess = () => {
      const list = Array.isArray(req.result) ? req.result : [];
      list.sort((a, b) => new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime());
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function getMeta(key, fallback = null) {
  const db = await openCopilotDB();
  return new Promise((resolve) => {
    const t = db.transaction('meta', 'readonly');
    const req = t.objectStore('meta').get(key);
    req.onsuccess = () => resolve(req.result ? req.result.value : fallback);
    req.onerror = () => resolve(fallback);
  });
}

export async function setMeta(key, value) {
  return putOne('meta', { key, value, updated_at: Date.now() });
}

export async function enqueueOutbox(actionType, payload) {
  const item = {
    local_id: 'out_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
    actionType,
    payload,
    created_at: new Date().toISOString(),
    attempts: 0,
  };
  await putOne('outbox', item);
  return item;
}
