// IndexedDB document body store so localStorage only holds lightweight metadata (<100KB)
// instead of megabytes of full book contents, avoiding the 5MB localStorage quota limit.
// Encrypted documents (`doc.encrypted === true`) are stored as AES-256-GCM ciphertexts (`FEIENC2:...`)
// and decrypted transparently in memory during startup hydration (0 popups).

import { ArticleDoc } from '../types';
import { decryptText, encryptText, isEncryptedPayload } from './crypto';
import { getEncryptionPasswordEpoch, getRuntimeEncryptionPassword } from './secureSecret';

const IDB_NAME = 'feiread_doc_bodies_v1';
const IDB_VERSION = 1;
const STORE_NAME = 'bodies';

let dbPromise: Promise<IDBDatabase> | null = null;
let idbUnavailable = false;
// Track last-written body signature per docId to make periodic saves O(changed) instead of rewriting megabytes
const writtenBodySigById = new Map<string, string>();
let writeChain: Promise<void> = Promise.resolve();

export function isDocBodyIdbAvailable(): boolean {
  return !idbUnavailable && typeof indexedDB !== 'undefined';
}

function openBodyDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      idbUnavailable = true;
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        idbUnavailable = true;
        reject(req.error || new Error('Failed to open doc body DB'));
      };
    } catch (err) {
      idbUnavailable = true;
      reject(err);
    }
  });
  return dbPromise;
}

function getBodySignature(doc: ArticleDoc, encEpoch: number, hasPwd: boolean): string {
  const isEnc = Boolean(doc.encrypted && hasPwd);
  return `${doc.content.length}:${doc.contentHash || ''}:${doc.updatedAt}:${isEnc ? `enc:${encEpoch}` : 'plain'}`;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const run = async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx]);
    }
  };
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => run());
  await Promise.all(workers);
  return results;
}

/**
 * Hydrate full document bodies from IndexedDB on app startup (must run after initSecureSecretStore).
 * Transparently decrypts any `FEIENC*:` encrypted body using the runtime encryption password,
 * and migrates any legacy plaintext bodies from localStorage into IndexedDB.
 */
export async function hydrateDocBodiesFromIdb(
  docs: ArticleDoc[]
): Promise<{ docs: ArticleDoc[]; hydratedCount: number; migratedCount: number }> {
  if (!isDocBodyIdbAvailable() || docs.length === 0) {
    return { docs, hydratedCount: 0, migratedCount: 0 };
  }

  try {
    const db = await openBodyDb();
    const encPwd = getRuntimeEncryptionPassword();
    const encEpoch = getEncryptionPasswordEpoch();

    // Step 1: Read all stored records in a single readonly transaction
    const storedMap = new Map<string, string>();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          if (typeof cursor.key === 'string' && typeof cursor.value === 'string') {
            storedMap.set(cursor.key, cursor.value);
          }
          cursor.continue();
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    // Step 2: Decrypt any encrypted bodies outside the IDB transaction (with bounded concurrency)
    const decryptTargets: Array<{ docId: string; raw: string }> = [];
    for (const d of docs) {
      if (!d.content && d.syncStatus !== 'remote-only') {
        const stored = storedMap.get(d.id);
        if (stored && isEncryptedPayload(stored)) {
          decryptTargets.push({ docId: d.id, raw: stored });
        }
      }
    }

    const decryptedMap = new Map<string, string>();
    if (decryptTargets.length > 0 && encPwd) {
      await mapWithConcurrency(decryptTargets, 4, async ({ docId, raw }) => {
        try {
          const plain = await decryptText(raw, encPwd);
          decryptedMap.set(docId, plain);
        } catch {
          // Leave unreadable ciphertext out of UI plaintext
        }
      });
    }

    let hydratedCount = 0;
    let migratedCount = 0;
    const toMigrate: Array<{ doc: ArticleDoc; content: string }> = [];
    const toUpgradeCiphertext: Array<{ doc: ArticleDoc; content: string }> = [];

    const hydratedDocs = docs.map((d) => {
      if (d.content) {
        const existingStored = storedMap.get(d.id);
        if (existingStored === undefined) {
          toMigrate.push({ doc: d, content: d.content });
          migratedCount += 1;
        } else if (d.encrypted && encPwd && !isEncryptedPayload(existingStored)) {
          toUpgradeCiphertext.push({ doc: d, content: d.content });
        } else {
          writtenBodySigById.set(d.id, getBodySignature(d, encEpoch, Boolean(encPwd)));
        }
        return d;
      }

      if (d.syncStatus === 'remote-only') {
        return d;
      }

      const stored = storedMap.get(d.id);
      if (typeof stored === 'string' && stored.length > 0) {
        let resolvedContent = '';
        if (isEncryptedPayload(stored)) {
          resolvedContent = decryptedMap.get(d.id) || '';
          if (!resolvedContent) return d;
        } else {
          resolvedContent = stored;
          // Legacy plaintext IDB body for an encrypted doc: schedule immediate ciphertext upgrade
          if (d.encrypted && encPwd) {
            toUpgradeCiphertext.push({ doc: d, content: resolvedContent });
          }
        }
        hydratedCount += 1;
        const hydratedDoc: ArticleDoc = { ...d, content: resolvedContent };
        if (!(d.encrypted && encPwd && !isEncryptedPayload(stored))) {
          writtenBodySigById.set(d.id, getBodySignature(hydratedDoc, encEpoch, Boolean(encPwd)));
        }
        return hydratedDoc;
      }
      return d;
    });

    // Step 3: Encrypt & persist any migrated or legacy-plaintext encrypted bodies
    const writeBatch = [...toMigrate, ...toUpgradeCiphertext];
    if (writeBatch.length > 0) {
      const prepared = await mapWithConcurrency(writeBatch, 4, async ({ doc, content }) => {
        if (doc.encrypted) {
          if (!encPwd) return null;
          const cipher = await encryptText(content, encPwd);
          return {
            id: doc.id,
            storedValue: cipher,
            sig: getBodySignature({ ...doc, content }, encEpoch, true),
          };
        }
        return {
          id: doc.id,
          storedValue: content,
          sig: getBodySignature({ ...doc, content }, encEpoch, Boolean(encPwd)),
        };
      });

      const validPrepared = prepared.filter(
        (item): item is { id: string; storedValue: string; sig: string } => item !== null
      );

      if (validPrepared.length > 0) {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          const store = tx.objectStore(STORE_NAME);
          for (const item of validPrepared) {
            store.put(item.storedValue, item.id);
            writtenBodySigById.set(item.id, item.sig);
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      }
    }

    return { docs: hydratedDocs, hydratedCount, migratedCount };
  } catch {
    return { docs, hydratedCount: 0, migratedCount: 0 };
  }
}

/**
 * Incrementally sync changed document bodies to IndexedDB and prune removed doc IDs.
 * Encrypted docs are always encrypted to `FEIENC2:...` BEFORE opening the IDB transaction.
 */
export function syncDocBodiesToIdb(docs: ArticleDoc[]): Promise<void> {
  if (!isDocBodyIdbAvailable()) return Promise.resolve();

  const snapshot = docs.map((d) => ({
    id: d.id,
    content: d.content,
    contentHash: d.contentHash,
    updatedAt: d.updatedAt,
    encrypted: Boolean(d.encrypted),
  }));

  const task = async () => {
    try {
      const encPwd = getRuntimeEncryptionPassword();
      const encEpoch = getEncryptionPasswordEpoch();
      const hasPwd = Boolean(encPwd);
      const activeIds = new Set<string>();
      const toWrite: Array<{
        id: string;
        content: string;
        encrypted: boolean;
        sig: string;
      }> = [];
      const toDelete: string[] = [];

      for (const d of snapshot) {
        activeIds.add(d.id);
        if (!d.content) continue;
        // Never persist plaintext of an encrypted document if encryption password is unavailable
        if (d.encrypted && !hasPwd) continue;
        const sig = `${d.content.length}:${d.contentHash || ''}:${d.updatedAt}:${d.encrypted && hasPwd ? `enc:${encEpoch}` : 'plain'}`;
        if (writtenBodySigById.get(d.id) !== sig) {
          toWrite.push({ id: d.id, content: d.content, encrypted: d.encrypted, sig });
        }
      }

      for (const existingId of writtenBodySigById.keys()) {
        if (!activeIds.has(existingId)) {
          toDelete.push(existingId);
        }
      }

      if (toWrite.length === 0 && toDelete.length === 0) return;

      // Encrypt outside IndexedDB transaction so WebCrypto async calls never auto-commit the transaction
      const preparedWrites = await mapWithConcurrency(toWrite, 4, async (item) => {
        const storedValue =
          item.encrypted && encPwd ? await encryptText(item.content, encPwd) : item.content;
        return { id: item.id, storedValue, sig: item.sig };
      });

      const db = await openBodyDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        for (const item of preparedWrites) {
          store.put(item.storedValue, item.id);
          writtenBodySigById.set(item.id, item.sig);
        }
        for (const id of toDelete) {
          store.delete(id);
          writtenBodySigById.delete(id);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // Ignore transient IDB write errors
    }
  };

  writeChain = writeChain.then(task, task);
  return writeChain;
}

/**
 * Remove a single doc body from IndexedDB (e.g. on permanent purge).
 */
export async function deleteDocBodyFromIdb(docId: string): Promise<void> {
  if (!isDocBodyIdbAvailable()) return;
  try {
    const db = await openBodyDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(docId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    writtenBodySigById.delete(docId);
  } catch {
    // ignore
  }
}

/**
 * Read all raw stored document bodies from IndexedDB without decrypting ciphertexts.
 * Used by local backup so encrypted documents remain strictly encrypted inside the zip.
 */
export async function readAllRawDocBodiesFromIdb(): Promise<Record<string, string>> {
  if (!isDocBodyIdbAvailable()) return {};
  try {
    const db = await openBodyDb();
    const out: Record<string, string> = {};
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          if (typeof cursor.key === 'string' && typeof cursor.value === 'string') {
            out[cursor.key] = cursor.value;
          }
          cursor.continue();
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return out;
  } catch {
    return {};
  }
}

/**
 * Write raw document bodies (plaintext or FEIENC* ciphertext) directly to IndexedDB.
 * When replaceAll is true, clears existing entries first (used for overwrite restore).
 */
export async function writeRawDocBodiesToIdb(
  entries: Record<string, string>,
  replaceAll: boolean
): Promise<void> {
  if (!isDocBodyIdbAvailable()) return;
  const task = async () => {
    try {
      const db = await openBodyDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        if (replaceAll) {
          store.clear();
          writtenBodySigById.clear();
        }
        for (const [docId, rawBody] of Object.entries(entries)) {
          if (typeof rawBody === 'string' && rawBody.length > 0) {
            store.put(rawBody, docId);
            writtenBodySigById.delete(docId);
          }
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // ignore
    }
  };
  writeChain = writeChain.then(task, task);
  return writeChain;
}

