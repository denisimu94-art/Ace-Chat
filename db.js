// Chats live in IndexedDB on this device only. Settings live in localStorage.
import { DEFAULT_SETTINGS } from './core.js';

const DB_NAME = 'ace-chat';
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('chats')) db.createObjectStore('chats', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function tx(mode, fn) {
  return open().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction('chats', mode);
    const store = t.objectStore('chats');
    let result;
    Promise.resolve(fn(store)).then((r) => { result = r; });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

const wrap = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

export const db = {
  all: () => tx('readonly', (s) => wrap(s.getAll())),
  get: (id) => tx('readonly', (s) => wrap(s.get(id))),
  put: (chat) => tx('readwrite', (s) => wrap(s.put(chat))),
  del: (id) => tx('readwrite', (s) => wrap(s.delete(id))),
};

const SKEY = 'ace-chat-settings';

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SKEY);
    return { ...DEFAULT_SETTINGS, ...(raw ? JSON.parse(raw) : {}) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(s) {
  try { localStorage.setItem(SKEY, JSON.stringify(s)); return true; } catch { return false; }
}

export async function askPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist();
  } catch { /* not supported */ }
  return false;
}
