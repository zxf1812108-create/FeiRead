import { DocAudioBinding } from './audioAlignment';

const DB_NAME = 'feiread_audio_v1';
const DB_VERSION = 1;
const STORE_BINDINGS = 'bindings';
const STORE_BLOBS = 'blobs';

let dbPromise: Promise<IDBDatabase> | null = null;

function openAudioDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB unavailable'));
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_BINDINGS)) {
        db.createObjectStore(STORE_BINDINGS, { keyPath: 'docId' });
      }
      if (!db.objectStoreNames.contains(STORE_BLOBS)) {
        db.createObjectStore(STORE_BLOBS, { keyPath: 'docId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('Failed to open audio IndexedDB'));
    };
  });
  return dbPromise;
}

export async function getDocAudioBinding(docId: string): Promise<DocAudioBinding | null> {
  if (!docId) return null;
  try {
    const db = await openAudioDb();
    return await new Promise<DocAudioBinding | null>((resolve, reject) => {
      const tx = db.transaction(STORE_BINDINGS, 'readonly');
      const req = tx.objectStore(STORE_BINDINGS).get(docId);
      req.onsuccess = () => resolve((req.result as DocAudioBinding | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function saveDocAudioBinding(binding: DocAudioBinding): Promise<void> {
  const db = await openAudioDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_BINDINGS, 'readwrite');
    tx.objectStore(STORE_BINDINGS).put(binding);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveWebAudioBlob(docId: string, blob: Blob): Promise<void> {
  const db = await openAudioDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_BLOBS, 'readwrite');
    tx.objectStore(STORE_BLOBS).put({ docId, blob, savedAt: Date.now() });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getWebAudioBlob(docId: string): Promise<Blob | null> {
  if (!docId) return null;
  try {
    const db = await openAudioDb();
    return await new Promise<Blob | null>((resolve, reject) => {
      const tx = db.transaction(STORE_BLOBS, 'readonly');
      const req = tx.objectStore(STORE_BLOBS).get(docId);
      req.onsuccess = () => {
        const rec = req.result as { docId: string; blob?: Blob } | undefined;
        resolve(rec?.blob ?? null);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function deleteWebAudioBlobsForDoc(docId: string): Promise<void> {
  if (!docId) return;
  const trackPrefix = `${docId}::track::`;
  try {
    const db = await openAudioDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_BLOBS, 'readwrite');
      const store = tx.objectStore(STORE_BLOBS);
      store.delete(docId);
      const keysReq = store.getAllKeys();
      keysReq.onsuccess = () => {
        for (const key of keysReq.result || []) {
          if (typeof key === 'string' && key.startsWith(trackPrefix)) {
            store.delete(key);
          }
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore cleanup errors
  }
}

export async function deleteDocAudioBinding(docId: string): Promise<void> {
  if (!docId) return;
  const trackPrefix = `${docId}::track::`;
  try {
    const db = await openAudioDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_BINDINGS, STORE_BLOBS], 'readwrite');
      tx.objectStore(STORE_BINDINGS).delete(docId);
      const blobStore = tx.objectStore(STORE_BLOBS);
      blobStore.delete(docId);
      const keysReq = blobStore.getAllKeys();
      keysReq.onsuccess = () => {
        for (const key of keysReq.result || []) {
          if (typeof key === 'string' && key.startsWith(trackPrefix)) {
            blobStore.delete(key);
          }
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore cleanup errors
  }
}

export async function listBoundAudioDocIds(): Promise<Set<string>> {
  try {
    const db = await openAudioDb();
    return await new Promise<Set<string>>((resolve, reject) => {
      const tx = db.transaction(STORE_BINDINGS, 'readonly');
      const req = tx.objectStore(STORE_BINDINGS).getAllKeys();
      req.onsuccess = () => {
        const keys = (req.result || []).filter((k): k is string => typeof k === 'string');
        resolve(new Set(keys));
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return new Set();
  }
}
