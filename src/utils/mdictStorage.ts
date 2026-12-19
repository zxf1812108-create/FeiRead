import { MdictDictionaryRecord, MdictDictionarySummary, MdictLookupResult } from '../types';
import {
  clearMdictLookupCache,
  hasMdictHeadwordPrefixInBlob,
  lookupInMdictBlob,
  parseMdictIndexFromBlob,
  sanitizeMdictCss,
  searchMdictHeadwordsInBlob,
} from './mdict';

export function stripDictExt(fileName: string): string {
  return fileName.replace(/\.mdx$/i, '');
}

const DB_NAME = 'feiread_mdict_db';
const DB_VERSION = 1;
const STORE_DICTS = 'dicts';
const STORE_BLOBS = 'blobs';

const recordCache = new Map<string, MdictDictionaryRecord>();
const blobCache = new Map<string, Blob>();
let dbPromise: Promise<IDBDatabase> | null = null;

function openMdictDbRaw(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('当前环境不支持本地词库存储 (IndexedDB)'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_DICTS)) {
        db.createObjectStore(STORE_DICTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_BLOBS)) {
        db.createObjectStore(STORE_BLOBS);
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        dbPromise = null;
      };
      db.onversionchange = () => {
        try {
          db.close();
        } catch {
          // ignore
        }
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('打开词库数据库失败'));
    };
  });
}

function getMdictDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = openMdictDbRaw().catch((err) => {
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

async function withMdictDb<T>(operation: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const db = await getMdictDb();
  try {
    return await operation(db);
  } catch (err) {
    const name = err && typeof err === 'object' && 'name' in err ? String((err as Error).name) : '';
    if (name === 'InvalidStateError') {
      dbPromise = null;
      const freshDb = await getMdictDb();
      return operation(freshDb);
    }
    throw err;
  }
}

export function clearLocalMdictCaches(dictId?: string): void {
  if (dictId) {
    recordCache.delete(dictId);
    blobCache.delete(dictId);
    clearMdictLookupCache(dictId);
    return;
  }
  recordCache.clear();
  blobCache.clear();
  clearMdictLookupCache();
}

function toSummary(rec: MdictDictionaryRecord): MdictDictionarySummary {
  return {
    id: rec.id,
    fileName: rec.fileName,
    title: rec.title,
    description: rec.description,
    numEntries: rec.numEntries,
    fileSize: rec.fileSize,
    addedAt: rec.addedAt,
    sortOrder: rec.sortOrder,
    cssFileName: rec.cssFileName,
  };
}

export async function listMdictDictionaries(): Promise<MdictDictionarySummary[]> {
  return withMdictDb(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_DICTS, 'readonly');
        const store = tx.objectStore(STORE_DICTS);
        const req = store.getAll();
        req.onsuccess = () => {
          const records = (req.result || []) as MdictDictionaryRecord[];
          for (const r of records) {
            recordCache.set(r.id, r);
          }
          records.sort((a, b) => {
            const oa = typeof a.sortOrder === 'number' ? a.sortOrder : Number.MAX_SAFE_INTEGER;
            const ob = typeof b.sortOrder === 'number' ? b.sortOrder : Number.MAX_SAFE_INTEGER;
            if (oa !== ob) return oa - ob;
            return a.addedAt - b.addedAt;
          });
          resolve(records.map(toSummary));
        };
        req.onerror = () => reject(req.error || new Error('读取词典列表失败'));
      })
  );
}

function decodeCssBytesText(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '');
  } catch {
    return new TextDecoder('gb18030').decode(bytes);
  }
}

export async function importMdictFile(file: File): Promise<MdictDictionarySummary> {
  const lower = file.name.toLowerCase();
  if (!lower.endsWith('.mdx')) {
    throw new Error(`文件「${file.name}」不是受支持的 .mdx 词典文件`);
  }

  const record = await parseMdictIndexFromBlob(file, file.name);
  await withMdictDb(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction([STORE_DICTS, STORE_BLOBS], 'readwrite');
        tx.objectStore(STORE_DICTS).put(record);
        tx.objectStore(STORE_BLOBS).put(file, record.id);
        tx.oncomplete = () => {
          recordCache.set(record.id, record);
          blobCache.set(record.id, file);
          resolve();
        };
        tx.onerror = () => {
          reject(tx.error || new Error('保存词典文件失败'));
        };
      })
  );

  return toSummary(record);
}

export async function deleteMdictDictionary(id: string): Promise<void> {
  await withMdictDb(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction([STORE_DICTS, STORE_BLOBS], 'readwrite');
        tx.objectStore(STORE_DICTS).delete(id);
        tx.objectStore(STORE_BLOBS).delete(id);
        tx.oncomplete = () => {
          clearLocalMdictCaches(id);
          resolve();
        };
        tx.onerror = () => {
          reject(tx.error || new Error('删除词典失败'));
        };
      })
  );
}

export async function reorderMdictDictionaries(orderedIds: string[]): Promise<void> {
  if (orderedIds.length === 0) return;
  const orderMap = new Map<string, number>();
  orderedIds.forEach((id, idx) => orderMap.set(id, idx));

  await withMdictDb(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_DICTS, 'readwrite');
        const store = tx.objectStore(STORE_DICTS);
        const getAllReq = store.getAll();
        getAllReq.onsuccess = () => {
          const records = (getAllReq.result || []) as MdictDictionaryRecord[];
          let fallbackOrder = orderedIds.length;
          for (const rec of records) {
            const nextOrder = orderMap.has(rec.id)
              ? (orderMap.get(rec.id) as number)
              : fallbackOrder++;
            if (rec.sortOrder !== nextOrder) {
              const updated: MdictDictionaryRecord = { ...rec, sortOrder: nextOrder };
              store.put(updated);
              recordCache.set(rec.id, updated);
            }
          }
        };
        getAllReq.onerror = () => {
          reject(getAllReq.error || new Error('读取词典排序失败'));
        };
        tx.oncomplete = () => {
          resolve();
        };
        tx.onerror = () => {
          reject(tx.error || new Error('保存词典排序失败'));
        };
      })
  );
}

function readFileArrayBuffer(file: File): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === 'function') {
    return file.arrayBuffer();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error || new Error('读取样式文件失败'));
    reader.readAsArrayBuffer(file);
  });
}

async function decodeCssFileText(file: File): Promise<string> {
  const bytes = new Uint8Array(await readFileArrayBuffer(file));
  return decodeCssBytesText(bytes);
}

export async function attachMdictCss(
  dictId: string,
  cssFile: File
): Promise<MdictDictionarySummary> {
  if (!cssFile.name.toLowerCase().endsWith('.css')) {
    throw new Error(`文件「${cssFile.name}」不是 .css 样式文件`);
  }
  const rawCss = await decodeCssFileText(cssFile);
  const cleanedCss = sanitizeMdictCss(rawCss);

  return withMdictDb(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_DICTS, 'readwrite');
        const store = tx.objectStore(STORE_DICTS);
        const getReq = store.get(dictId);
        getReq.onsuccess = () => {
          const rec = getReq.result as MdictDictionaryRecord | undefined;
          if (!rec) {
            reject(new Error('未找到对应的词典记录'));
            return;
          }
          const updated: MdictDictionaryRecord = {
            ...rec,
            cssText: cleanedCss,
            cssFileName: cssFile.name,
          };
          store.put(updated);
          recordCache.set(dictId, updated);
          clearMdictLookupCache(dictId);
          tx.oncomplete = () => {
            resolve(toSummary(updated));
          };
        };
        getReq.onerror = () => {
          reject(getReq.error || new Error('读取词典记录失败'));
        };
        tx.onerror = () => {
          reject(tx.error || new Error('保存样式文件失败'));
        };
      })
  );
}

export async function removeMdictCss(dictId: string): Promise<MdictDictionarySummary> {
  return withMdictDb(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_DICTS, 'readwrite');
        const store = tx.objectStore(STORE_DICTS);
        const getReq = store.get(dictId);
        getReq.onsuccess = () => {
          const rec = getReq.result as MdictDictionaryRecord | undefined;
          if (!rec) {
            reject(new Error('未找到对应的词典记录'));
            return;
          }
          const updated: MdictDictionaryRecord = {
            ...rec,
            cssText: undefined,
            cssFileName: undefined,
          };
          store.put(updated);
          recordCache.set(dictId, updated);
          clearMdictLookupCache(dictId);
          tx.oncomplete = () => {
            resolve(toSummary(updated));
          };
        };
        getReq.onerror = () => {
          reject(getReq.error || new Error('读取词典记录失败'));
        };
        tx.onerror = () => {
          reject(tx.error || new Error('移除样式失败'));
        };
      })
  );
}

async function loadMdictRecordAndBlob(
  id: string,
  forceRefreshBlob = false
): Promise<{ record: MdictDictionaryRecord; blob: Blob; fromBlobCache: boolean } | null> {
  const cachedRecord = recordCache.get(id);
  const cachedBlob = forceRefreshBlob ? undefined : blobCache.get(id);
  if (cachedRecord && cachedBlob) {
    return { record: cachedRecord, blob: cachedBlob, fromBlobCache: true };
  }

  return withMdictDb(
    (db) =>
      new Promise((resolve, reject) => {
        const needRecord = !cachedRecord;
        const needBlob = !cachedBlob;
        const stores: string[] = [];
        if (needRecord) stores.push(STORE_DICTS);
        if (needBlob) stores.push(STORE_BLOBS);

        const tx = db.transaction(stores, 'readonly');
        const blobReq = needBlob ? tx.objectStore(STORE_BLOBS).get(id) : null;
        const recReq = needRecord ? tx.objectStore(STORE_DICTS).get(id) : null;

        let blobResult: Blob | undefined = cachedBlob;
        let recResult: MdictDictionaryRecord | undefined = cachedRecord;

        if (blobReq) {
          blobReq.onsuccess = () => {
            blobResult = blobReq.result as Blob | undefined;
            if (blobResult) blobCache.set(id, blobResult);
          };
        }
        if (recReq) {
          recReq.onsuccess = () => {
            recResult = recReq.result as MdictDictionaryRecord | undefined;
            if (recResult) recordCache.set(id, recResult);
          };
        }

        tx.oncomplete = () => {
          if (!recResult || !blobResult) {
            resolve(null);
          } else {
            resolve({ record: recResult, blob: blobResult, fromBlobCache: false });
          }
        };
        tx.onerror = () => {
          reject(tx.error || new Error('读取词典数据失败'));
        };
      })
  );
}

export async function prewarmMdictDictionaries(dictIds: string[]): Promise<void> {
  if (dictIds.length === 0) return;
  try {
    await getMdictDb();
    for (const id of dictIds) {
      if (recordCache.has(id) && blobCache.has(id)) continue;
      await loadMdictRecordAndBlob(id).catch(() => null);
    }
  } catch {
    // Ignore prewarm errors
  }
}

export async function lookupMdictWord(
  dictId: string,
  rawWord: string
): Promise<MdictLookupResult | null> {
  const loaded = await loadMdictRecordAndBlob(dictId);
  if (!loaded) return null;
  try {
    return await lookupInMdictBlob(loaded.blob, loaded.record, rawWord);
  } catch (err) {
    if (loaded.fromBlobCache) {
      blobCache.delete(dictId);
      const reloaded = await loadMdictRecordAndBlob(dictId, true);
      if (!reloaded) return null;
      return lookupInMdictBlob(reloaded.blob, reloaded.record, rawWord);
    }
    throw err;
  }
}

export async function lookupMdictWordAcrossAll(
  dictIds: string[],
  rawWord: string
): Promise<MdictLookupResult[]> {
  if (dictIds.length === 0) return [];
  const results = await Promise.all(
    dictIds.map(async (id) => {
      try {
        return await lookupMdictWord(id, rawWord);
      } catch {
        return null;
      }
    })
  );
  return results.filter((r): r is MdictLookupResult => r !== null && r.htmlDefinitions.length > 0);
}

export async function searchMdictHeadwords(
  dictId: string,
  prefix: string,
  limit = 25
): Promise<string[]> {
  const loaded = await loadMdictRecordAndBlob(dictId);
  if (!loaded) return [];
  try {
    return await searchMdictHeadwordsInBlob(loaded.blob, loaded.record, prefix, limit);
  } catch (err) {
    if (loaded.fromBlobCache) {
      blobCache.delete(dictId);
      const reloaded = await loadMdictRecordAndBlob(dictId, true);
      if (!reloaded) return [];
      return searchMdictHeadwordsInBlob(reloaded.blob, reloaded.record, prefix, limit);
    }
    throw err;
  }
}

export async function searchMdictHeadwordsAcrossAll(
  dictIds: string[],
  prefix: string,
  limit = 25
): Promise<string[]> {
  const cleaned = prefix.trim();
  if (!cleaned || dictIds.length === 0) return [];
  const lists = await Promise.all(
    dictIds.map(async (id) => {
      try {
        return await searchMdictHeadwords(id, cleaned, limit);
      } catch {
        return [];
      }
    })
  );

  const merged: string[] = [];
  const seenLower = new Set<string>();
  const lowerPrefix = cleaned.toLowerCase();

  for (const list of lists) {
    for (const word of list) {
      const low = word.toLowerCase();
      if (seenLower.has(low)) continue;
      seenLower.add(low);
      merged.push(word);
    }
  }

  // Sort: exact match first, then shorter / alphabetical prefix matches
  merged.sort((a, b) => {
    const al = a.toLowerCase();
    const bl = b.toLowerCase();
    const aExact = al === lowerPrefix ? 0 : 1;
    const bExact = bl === lowerPrefix ? 0 : 1;
    if (aExact !== bExact) return aExact - bExact;
    const aStarts = al.startsWith(lowerPrefix) ? 0 : 1;
    const bStarts = bl.startsWith(lowerPrefix) ? 0 : 1;
    if (aStarts !== bStarts) return aStarts - bStarts;
    if (a.length !== b.length) return a.length - b.length;
    return al.localeCompare(bl);
  });

  return merged.slice(0, limit);
}

export async function hasMdictHeadwordPrefix(
  dictId: string,
  prefix: string
): Promise<boolean> {
  const loaded = await loadMdictRecordAndBlob(dictId);
  if (!loaded) return false;
  try {
    return await hasMdictHeadwordPrefixInBlob(loaded.blob, loaded.record, prefix);
  } catch (err) {
    if (loaded.fromBlobCache) {
      blobCache.delete(dictId);
      const reloaded = await loadMdictRecordAndBlob(dictId, true);
      if (!reloaded) return false;
      return hasMdictHeadwordPrefixInBlob(reloaded.blob, reloaded.record, prefix);
    }
    return false;
  }
}

export async function hasMdictHeadwordPrefixAcrossAll(
  dictIds: string[],
  prefix: string
): Promise<boolean> {
  const cleaned = prefix.trim();
  if (!cleaned || dictIds.length === 0) return false;
  for (const id of dictIds) {
    try {
      if (await hasMdictHeadwordPrefix(id, cleaned)) {
        return true;
      }
    } catch {
      // continue to next dictionary
    }
  }
  return false;
}
