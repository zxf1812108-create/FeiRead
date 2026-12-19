import { MdictLookupResult } from '../types';
import {
  clearLocalMdictCaches,
  hasMdictHeadwordPrefixAcrossAll,
  lookupMdictWord,
  prewarmMdictDictionaries,
  searchMdictHeadwordsAcrossAll,
} from './mdictStorage';

type WorkerRequestPayload =
  | { type: 'prewarm'; dictIds: string[] }
  | { type: 'lookupSingle'; dictId: string; rawWord: string }
  | { type: 'searchHeadwords'; dictIds: string[]; prefix: string; limit: number }
  | { type: 'hasPrefix'; dictIds: string[]; prefix: string }
  | { type: 'invalidate'; dictId?: string };

interface WorkerResponseMessage {
  reqId: number;
  ok: boolean;
  data?: unknown;
  error?: string;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

let workerInstance: Worker | null = null;
let workerDisabled = false;
let nextReqId = 1;
const pendingRequests = new Map<number, PendingRequest>();

function disableWorkerAndRejectPending(reason: string): void {
  workerDisabled = true;
  if (workerInstance) {
    try {
      workerInstance.terminate();
    } catch {
      // ignore
    }
    workerInstance = null;
  }
  const err = new Error(reason);
  for (const [reqId, pending] of pendingRequests.entries()) {
    pendingRequests.delete(reqId);
    pending.reject(err);
  }
}

function getMdictWorker(): Worker | null {
  if (workerDisabled || typeof Worker === 'undefined') {
    return null;
  }
  if (workerInstance) {
    return workerInstance;
  }
  try {
    // Use ES module worker only in Vite dev server; in production Vite bundles
    // classic IIFE workers compatible with legacy Android WebView (Chrome 74-79).
    const w = import.meta.env.DEV
      ? new Worker(new URL('./mdictWorker.ts', import.meta.url), { type: 'module' })
      : new Worker(new URL('./mdictWorker.ts', import.meta.url));

    w.onmessage = (event: MessageEvent<WorkerResponseMessage>) => {
      const msg = event.data;
      if (!msg || typeof msg.reqId !== 'number') return;
      const pending = pendingRequests.get(msg.reqId);
      if (!pending) return;
      pendingRequests.delete(msg.reqId);
      if (msg.ok) {
        pending.resolve(msg.data);
      } else {
        pending.reject(new Error(msg.error || '词库查询失败'));
      }
    };

    w.onerror = () => {
      disableWorkerAndRejectPending('MDict worker crashed');
    };

    workerInstance = w;
    return w;
  } catch {
    workerDisabled = true;
    return null;
  }
}

function callWorkerWithFallback<T>(
  payload: WorkerRequestPayload,
  fallbackFn: () => Promise<T>
): Promise<T> {
  const worker = getMdictWorker();
  if (!worker) {
    return fallbackFn();
  }

  return new Promise<T>((resolve, reject) => {
    const reqId = nextReqId++;
    pendingRequests.set(reqId, {
      resolve: (val) => resolve(val as T),
      reject: () => {
        // If worker died mid-flight, transparently fall back to main thread
        if (workerDisabled) {
          fallbackFn().then(resolve, reject);
        } else {
          // Even for per-request worker errors (e.g. legacy WebView IDB in worker quirks),
          // retry once on main thread before failing.
          fallbackFn().then(resolve, reject);
        }
      },
    });
    try {
      worker.postMessage({ ...payload, reqId });
    } catch {
      pendingRequests.delete(reqId);
      disableWorkerAndRejectPending('MDict worker postMessage failed');
      fallbackFn().then(resolve, reject);
    }
  });
}

function yieldForPopupPaint(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        setTimeout(resolve, 0);
      });
    } else {
      setTimeout(resolve, 16);
    }
  });
}

export function prewarmMdictWorker(dictIds: string[]): void {
  if (dictIds.length === 0) return;
  void callWorkerWithFallback(
    { type: 'prewarm', dictIds },
    () => prewarmMdictDictionaries(dictIds)
  ).catch(() => {
    // Ignore background prewarm failures
  });
}

export function invalidateMdictWorkerCache(dictId?: string): void {
  clearLocalMdictCaches(dictId);
  const worker = workerInstance;
  if (!worker || workerDisabled) return;
  const reqId = nextReqId++;
  pendingRequests.set(reqId, {
    resolve: () => {},
    reject: () => {},
  });
  try {
    worker.postMessage({ type: 'invalidate', dictId, reqId });
  } catch {
    pendingRequests.delete(reqId);
  }
}

export function lookupMdictSingleAsync(
  dictId: string,
  rawWord: string
): Promise<MdictLookupResult | null> {
  return callWorkerWithFallback(
    { type: 'lookupSingle', dictId, rawWord },
    () => lookupMdictWord(dictId, rawWord)
  );
}

export function searchMdictHeadwordsAsync(
  dictIds: string[],
  prefix: string,
  limit = 25
): Promise<string[]> {
  return callWorkerWithFallback(
    { type: 'searchHeadwords', dictIds, prefix, limit },
    () => searchMdictHeadwordsAcrossAll(dictIds, prefix, limit)
  );
}

export function hasMdictHeadwordPrefixAsync(
  dictIds: string[],
  prefix: string
): Promise<boolean> {
  return callWorkerWithFallback(
    { type: 'hasPrefix', dictIds, prefix },
    () => hasMdictHeadwordPrefixAcrossAll(dictIds, prefix)
  );
}

export async function lookupMdictWordProgressive(
  orderedIds: string[],
  rawWord: string,
  options: {
    isCancelled: () => boolean;
    onUpdate: (results: MdictLookupResult[], done: boolean) => void;
  }
): Promise<MdictLookupResult[]> {
  const uniqueIds: string[] = [];
  for (const id of orderedIds) {
    if (id && !uniqueIds.includes(id)) {
      uniqueIds.push(id);
    }
  }

  if (uniqueIds.length === 0) {
    if (!options.isCancelled()) {
      options.onUpdate([], true);
    }
    return [];
  }

  const accumulated: MdictLookupResult[] = [];
  let hasYieldedAfterFirstHit = false;
  let lastNotifiedDone = false;

  for (let i = 0; i < uniqueIds.length; i++) {
    if (options.isCancelled()) {
      return accumulated;
    }

    const dictId = uniqueIds[i];
    let hit: MdictLookupResult | null = null;
    try {
      hit = await lookupMdictSingleAsync(dictId, rawWord);
    } catch {
      hit = null;
    }

    if (options.isCancelled()) {
      return accumulated;
    }

    const isLast = i === uniqueIds.length - 1;
    if (hit && hit.htmlDefinitions.length > 0) {
      accumulated.push(hit);
      options.onUpdate([...accumulated], isLast);
      if (isLast) {
        lastNotifiedDone = true;
      } else if (!hasYieldedAfterFirstHit) {
        hasYieldedAfterFirstHit = true;
        // Let the popup paint the first hit before querying secondary dictionaries
        await yieldForPopupPaint();
      }
    } else if (isLast) {
      options.onUpdate([...accumulated], true);
      lastNotifiedDone = true;
    }
  }

  if (!lastNotifiedDone && !options.isCancelled()) {
    options.onUpdate([...accumulated], true);
  }

  return accumulated;
}
