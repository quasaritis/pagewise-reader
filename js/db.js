// IndexedDB storage: everything a reader owns lives on their device first.
// Stores: books (metadata), files (the book bytes), covers, annotations, log (reading time per day), kv (settings).

const DB_NAME = 'margin-reader';
const DB_VERSION = 1;
const STORES = {
  books: { keyPath: 'id' },
  files: { keyPath: 'id' },
  covers: { keyPath: 'id' },
  annotations: { keyPath: 'id', indexes: [['bookId', 'bookId']] },
  log: { keyPath: 'day' },
  kv: { keyPath: 'key' },
};

let dbp = null;
const memory = {}; // fallback when IndexedDB is unavailable (private mode on some browsers)
let useMemory = false;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve) => {
    let req;
    try { req = indexedDB.open(DB_NAME, DB_VERSION); } catch { useMemory = true; return resolve(null); }
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const [name, cfg] of Object.entries(STORES)) {
        if (db.objectStoreNames.contains(name)) continue;
        const s = db.createObjectStore(name, { keyPath: cfg.keyPath });
        for (const [iname, key] of cfg.indexes || []) s.createIndex(iname, key);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { useMemory = true; resolve(null); };
    req.onblocked = () => { useMemory = true; resolve(null); };
  });
  return dbp;
}

const mem = (store) => (memory[store] ||= new Map());
const wrap = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

async function tx(store, mode, fn) {
  const db = await open();
  if (!db || useMemory) return fn(null);
  const t = db.transaction(store, mode);
  const s = t.objectStore(store);
  const out = await fn(s);
  if (mode === 'readwrite') await new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); });
  return out;
}

export const db = {
  async get(store, key) {
    return tx(store, 'readonly', (s) => (s ? wrap(s.get(key)) : mem(store).get(key)));
  },
  async all(store) {
    return tx(store, 'readonly', (s) => (s ? wrap(s.getAll()) : [...mem(store).values()]));
  },
  async put(store, value) {
    const key = value[STORES[store].keyPath];
    return tx(store, 'readwrite', (s) => (s ? wrap(s.put(value)) : mem(store).set(key, value)));
  },
  async putMany(store, values) {
    if (!values.length) return;
    return tx(store, 'readwrite', async (s) => {
      if (!s) { for (const v of values) mem(store).set(v[STORES[store].keyPath], v); return; }
      for (const v of values) s.put(v);
    });
  },
  async del(store, key) {
    return tx(store, 'readwrite', (s) => (s ? wrap(s.delete(key)) : mem(store).delete(key)));
  },
  async byIndex(store, index, value) {
    return tx(store, 'readonly', (s) => (s ? wrap(s.index(index).getAll(value)) : [...mem(store).values()].filter((v) => v[index] === value)));
  },
  async clear(store) {
    return tx(store, 'readwrite', (s) => (s ? wrap(s.clear()) : mem(store).clear()));
  },
  async kvGet(key, fallback = null) {
    const r = await this.get('kv', key);
    return r ? r.value : fallback;
  },
  async kvSet(key, value) {
    return this.put('kv', { key, value });
  },
  get persistent() { return !useMemory; },
};

export async function storageEstimate() {
  try {
    const e = await navigator.storage.estimate();
    return { used: e.usage || 0, quota: e.quota || 0 };
  } catch { return { used: 0, quota: 0 }; }
}

export async function requestPersist() {
  try { if (navigator.storage?.persist) return await navigator.storage.persist(); } catch {}
  return false;
}
