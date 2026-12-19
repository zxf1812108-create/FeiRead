import { useCallback, useEffect, useMemo, useRef } from 'react';
import { ArticleDoc, FolderNode } from '../types';
import {
  checkNativeAudioUri,
  deleteNativeAudioFile,
  downloadNativeAudioToDefaultDir,
  fetchNativePodcastRss,
  isNativeAudioAvailable,
  NativeRssEpisodeItem,
} from '../utils/audioPlayer';
import {
  getDocAudioBinding,
  deleteDocAudioBinding,
  saveDocAudioBinding,
} from '../utils/audioStorage';
import { isDailyFolderName } from '../utils/inbox';
import {
  buildDailyAudioFileName,
  createAudioBindingFromDownload,
  DailyManagedAudioMap,
  DEFAULT_THE_DAILY_RSS_URL,
  findMatchingRssEpisodeForDailyDoc,
  loadDailyManagedAudioMap,
  parseDailyDocTitle,
  saveDailyManagedAudioMap,
} from '../utils/podcastStorage';

const RSS_CACHE_TTL_MS = 5 * 60 * 1000;
const UNMATCHED_RETRY_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const RECONCILE_DEBOUNCE_MS = 450;

interface UseDailyPodcastSyncOptions {
  folders: FolderNode[];
  docs: ArticleDoc[];
  onToast: (msg: string, durationMs?: number) => void;
  onAudioBindingChanged?: (docId: string) => void;
}

interface UnmatchedRecord {
  title: string;
  triedAt: number;
}

/**
 * Text-centric Android The Daily podcast synchronizer:
 * - Watches the dedicated `The Daily` directory for document additions, renames, restores, and deletions.
 * - Automatically matches & downloads missing MP3s into FeiRead's default local `audio/` directory and binds them.
 * - Automatically deletes the corresponding downloaded MP3 and binding when a `The Daily` document is deleted.
 */
export function usePodcastManager({
  folders,
  docs,
  onToast,
  onAudioBindingChanged,
}: UseDailyPodcastSyncOptions) {
  const foldersRef = useRef(folders);
  foldersRef.current = folders;
  const docsRef = useRef(docs);
  docsRef.current = docs;
  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;
  const onBindingChangedRef = useRef(onAudioBindingChanged);
  onBindingChangedRef.current = onAudioBindingChanged;

  const managedMapRef = useRef<DailyManagedAudioMap>(loadDailyManagedAudioMap());
  const unmatchedMapRef = useRef<Record<string, UnmatchedRecord>>({});
  const verifiedReadableUrisRef = useRef<Set<string>>(new Set());
  const rssCacheRef = useRef<{
    fetchedAt: number;
    stopBeforeEpochMs: number;
    episodes: NativeRssEpisodeItem[];
  } | null>(null);

  const runningRef = useRef(false);
  const pendingRunRef = useRef<{ forceRetry: boolean } | null>(null);

  const getDailyFolderIds = useCallback((folderList: FolderNode[]): Set<string> => {
    const ids = new Set<string>();
    for (const f of folderList) {
      if (!f.deleted && isDailyFolderName(f.name)) {
        ids.add(f.id);
      }
    }
    return ids;
  }, []);

  const persistManagedMap = useCallback((next: DailyManagedAudioMap) => {
    managedMapRef.current = next;
    saveDailyManagedAudioMap(next);
  }, []);

  const fetchEpisodesWithCache = useCallback(
    async (
      stopBeforeEpochMs: number,
      forceRefresh: boolean
    ): Promise<{ episodes: NativeRssEpisodeItem[] | null; error?: string }> => {
      const now = Date.now();
      const cache = rssCacheRef.current;
      const cacheCoversRange =
        cache &&
        !forceRefresh &&
        now - cache.fetchedAt < RSS_CACHE_TTL_MS &&
        (cache.stopBeforeEpochMs === 0 ||
          (stopBeforeEpochMs > 0 && cache.stopBeforeEpochMs <= stopBeforeEpochMs));
      if (cacheCoversRange && cache) {
        return { episodes: cache.episodes };
      }

      const res = await fetchNativePodcastRss(
        DEFAULT_THE_DAILY_RSS_URL,
        350,
        stopBeforeEpochMs
      );
      if (!res.ok || !Array.isArray(res.episodes)) {
        return { episodes: null, error: res.error || '拉取播客列表失败' };
      }
      rssCacheRef.current = {
        fetchedAt: Date.now(),
        stopBeforeEpochMs,
        episodes: res.episodes,
      };
      return { episodes: res.episodes };
    },
    []
  );

  const runReconcile = useCallback(
    async (options?: { forceRetry?: boolean }) => {
      if (!isNativeAudioAvailable()) return;
      const forceRetry = Boolean(options?.forceRetry);

      if (runningRef.current) {
        pendingRunRef.current = {
          forceRetry: Boolean(pendingRunRef.current?.forceRetry || forceRetry),
        };
        return;
      }

      runningRef.current = true;
      try {
        const currentFolders = foldersRef.current;
        const currentDocs = docsRef.current;
        const dailyFolderIds = getDailyFolderIds(currentFolders);

        const activeDailyDocs = currentDocs.filter(
          (d) => !d.deleted && Boolean(d.folderId && dailyFolderIds.has(d.folderId))
        );
        const liveDocIdSet = new Set(currentDocs.filter((d) => !d.deleted).map((d) => d.id));
        const activeDailyDocIdSet = new Set(activeDailyDocs.map((d) => d.id));

        // 1. Delete audio files for deleted The Daily documents
        const nextManaged: DailyManagedAudioMap = { ...managedMapRef.current };
        let managedDirty = false;

        for (const [docId, rec] of Object.entries(nextManaged)) {
          if (!liveDocIdSet.has(docId)) {
            await deleteNativeAudioFile(rec.audioUri);
            verifiedReadableUrisRef.current.delete(rec.audioUri);
            await deleteDocAudioBinding(docId);
            delete nextManaged[docId];
            delete unmatchedMapRef.current[docId];
            managedDirty = true;
            onBindingChangedRef.current?.(docId);
          }
        }

        // Also clean up bindings of deleted docs inside The Daily (ONLY delete disk file if explicitly managedByApp!)
        for (const d of currentDocs) {
          if (!d.deleted || !d.folderId || !dailyFolderIds.has(d.folderId)) continue;
          if (nextManaged[d.id]) continue;
          const existingBinding = await getDocAudioBinding(d.id);
          if (existingBinding) {
            if (existingBinding.managedByApp && existingBinding.uri) {
              await deleteNativeAudioFile(existingBinding.uri);
              verifiedReadableUrisRef.current.delete(existingBinding.uri);
            }
            await deleteDocAudioBinding(d.id);
            onBindingChangedRef.current?.(d.id);
          }
        }

        if (managedDirty) {
          persistManagedMap(nextManaged);
        }

        // Prune unmatched entries for removed docs
        for (const docId of Object.keys(unmatchedMapRef.current)) {
          if (!activeDailyDocIdSet.has(docId)) {
            delete unmatchedMapRef.current[docId];
          }
        }

        if (activeDailyDocs.length === 0) {
          return;
        }

        // 2. Find active The Daily docs that do not have a readable bound audio file
        const now = Date.now();
        const docsNeedingAudio: ArticleDoc[] = [];

        for (const doc of activeDailyDocs) {
          const binding = await getDocAudioBinding(doc.id);
          if (binding) {
            // Respect user-attached multi-track folder/audiobook or web-idb audio
            if (Array.isArray(binding.tracks) && binding.tracks.length > 0) {
              continue;
            }
            if (binding.uri) {
              if (verifiedReadableUrisRef.current.has(binding.uri)) {
                continue;
              }
              const check = await checkNativeAudioUri(binding.uri);
              if (check.ok && check.readable) {
                verifiedReadableUrisRef.current.add(binding.uri);
                continue;
              }
              // Stale/deleted local file -> clear stale binding so managed daily docs can re-download cleanly
              if (binding.managedByApp || managedMapRef.current[doc.id]) {
                await deleteDocAudioBinding(doc.id);
                onBindingChangedRef.current?.(doc.id);
              } else {
                // Keep manual user binding untouched rather than overwriting it with RSS download
                continue;
              }
            } else {
              continue;
            }
          }

          if (!forceRetry) {
            const prevFail = unmatchedMapRef.current[doc.id];
            if (
              prevFail &&
              prevFail.title === doc.title &&
              now - prevFail.triedAt < UNMATCHED_RETRY_COOLDOWN_MS
            ) {
              continue;
            }
          }
          docsNeedingAudio.push(doc);
        }

        if (docsNeedingAudio.length === 0) {
          return;
        }

        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          return;
        }

        // 3. Determine optimal RSS scan depth based on oldest unmatched doc's date
        let oldestDocDateMs = Infinity;
        let hasUndatedDoc = false;
        for (const doc of docsNeedingAudio) {
          const parsed = parseDailyDocTitle(doc.title);
          if (parsed.dateUtcMs > 0) {
            if (parsed.dateUtcMs < oldestDocDateMs) {
              oldestDocDateMs = parsed.dateUtcMs;
            }
          } else {
            hasUndatedDoc = true;
          }
        }
        const stopBeforeEpochMs =
          !hasUndatedDoc && Number.isFinite(oldestDocDateMs) && oldestDocDateMs > 0
            ? Math.max(0, oldestDocDateMs - 7 * 86400 * 1000)
            : 0;

        const { episodes, error: rssError } = await fetchEpisodesWithCache(
          stopBeforeEpochMs,
          forceRetry
        );
        if (!episodes || episodes.length === 0) {
          if (forceRetry && rssError) {
            onToastRef.current(`The Daily 播客列表拉取失败：${rssError}`, 3200);
          }
          return;
        }

        // 4. Pre-match all pending docs against RSS so progress count is accurate
        const matchedQueue: Array<{ doc: ArticleDoc; episode: NativeRssEpisodeItem }> = [];
        for (const doc of docsNeedingAudio) {
          const matched = findMatchingRssEpisodeForDailyDoc(doc.title, doc.content, episodes);
          if (!matched) {
            unmatchedMapRef.current[doc.id] = { title: doc.title, triedAt: Date.now() };
            continue;
          }
          matchedQueue.push({ doc, episode: matched });
        }

        if (matchedQueue.length === 0) {
          return;
        }

        onToastRef.current(
          matchedQueue.length === 1
            ? '正在自动下载 The Daily 音频…'
            : `正在为 ${matchedQueue.length} 篇 The Daily 下载音频…`,
          2200
        );

        // 5. Download audio sequentially for each matched doc
        let downloadedCount = 0;
        let failedCount = 0;
        let lastError = '';
        let lastDownloadedTitle = '';

        for (const { doc, episode: matched } of matchedQueue) {
          // Verify doc still exists and is still live in The Daily before downloading
          const stillLive = docsRef.current.some(
            (d) =>
              d.id === doc.id &&
              !d.deleted &&
              Boolean(d.folderId && getDailyFolderIds(foldersRef.current).has(d.folderId))
          );
          if (!stillLive) continue;

          const fileName = buildDailyAudioFileName(doc.title, matched.mimeType || 'audio/mpeg');
          const dlRes = await downloadNativeAudioToDefaultDir({
            url: matched.audioUrl,
            fileName,
            mimeType: matched.mimeType || 'audio/mpeg',
          });

          if (!dlRes.ok || !dlRes.uri) {
            failedCount += 1;
            if (dlRes.error) {
              lastError = dlRes.error;
            }
            continue;
          }

          // Re-verify doc wasn't deleted while downloading; if deleted, clean up orphan audio immediately
          const liveAfterDownload = docsRef.current.some((d) => d.id === doc.id && !d.deleted);
          if (!liveAfterDownload) {
            await deleteNativeAudioFile(dlRes.uri);
            continue;
          }

          const binding = createAudioBindingFromDownload(doc.id, {
            uri: dlRes.uri,
            fileName: dlRes.fileName || fileName,
            mimeType: dlRes.mimeType || matched.mimeType || 'audio/mpeg',
            fileSize: dlRes.fileSize || matched.fileSize || 0,
            durationSec:
              dlRes.durationSec && dlRes.durationSec > 0
                ? dlRes.durationSec
                : matched.durationSec || 0,
          });
          await saveDocAudioBinding(binding);
          verifiedReadableUrisRef.current.add(dlRes.uri);
          delete unmatchedMapRef.current[doc.id];

          const updatedMap: DailyManagedAudioMap = {
            ...managedMapRef.current,
            [doc.id]: {
              docId: doc.id,
              docTitle: doc.title,
              audioUri: dlRes.uri,
              fileName: binding.fileName,
              episodeGuid: matched.guid,
              episodeTitle: matched.title,
              matchedAt: Date.now(),
            },
          };
          persistManagedMap(updatedMap);
          onBindingChangedRef.current?.(doc.id);

          downloadedCount += 1;
          lastDownloadedTitle = matched.title;
        }

        if (downloadedCount > 0 && failedCount === 0) {
          onToastRef.current(
            downloadedCount === 1
              ? `已自动下载并绑定音频：${lastDownloadedTitle}`
              : `已自动下载并绑定 ${downloadedCount} 期 The Daily 音频`,
            2600
          );
        } else if (downloadedCount > 0 && failedCount > 0) {
          onToastRef.current(
            `已下载 ${downloadedCount} 期 The Daily 音频，${failedCount} 期失败${lastError ? `（${lastError}）` : ''}`,
            3400
          );
        } else if (failedCount > 0) {
          onToastRef.current(
            `The Daily 音频下载失败${lastError ? `：${lastError}` : '，请检查网络后重试'}`,
            3600
          );
        }
      } finally {
        runningRef.current = false;
        const queued = pendingRunRef.current;
        pendingRunRef.current = null;
        if (queued) {
          void runReconcile(queued);
        }
      }
    },
    [fetchEpisodesWithCache, getDailyFolderIds, persistManagedMap]
  );

  // Build deterministic signature of The Daily folder contents + deletions so any change triggers reconciliation
  const dailyWatchSignature = useMemo(() => {
    const dailyIds = new Set<string>();
    for (const f of folders) {
      if (!f.deleted && isDailyFolderName(f.name)) {
        dailyIds.add(f.id);
      }
    }
    const activeEntries: string[] = [];
    const deletedDailyIds: string[] = [];
    for (const d of docs) {
      if (!d.folderId || !dailyIds.has(d.folderId)) continue;
      if (d.deleted) {
        deletedDailyIds.push(d.id);
      } else {
        activeEntries.push(`${d.id}:${d.title}`);
      }
    }
    const trackedMissing: string[] = [];
    const liveIds = new Set(docs.filter((d) => !d.deleted).map((d) => d.id));
    for (const trackedId of Object.keys(managedMapRef.current)) {
      if (!liveIds.has(trackedId)) {
        trackedMissing.push(trackedId);
      }
    }
    activeEntries.sort();
    deletedDailyIds.sort();
    trackedMissing.sort();
    return `${Array.from(dailyIds).sort().join(',')}|${activeEntries.join(';')}|${deletedDailyIds.join(',')}|${trackedMissing.join(',')}`;
  }, [folders, docs]);

  useEffect(() => {
    if (!isNativeAudioAvailable()) return;
    const timer = window.setTimeout(() => {
      void runReconcile({ forceRetry: false });
    }, RECONCILE_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [dailyWatchSignature, runReconcile]);

  const untrackManagedDailyAudio = useCallback(
    (docId: string) => {
      if (!docId || !managedMapRef.current[docId]) return;
      const next = { ...managedMapRef.current };
      delete next[docId];
      persistManagedMap(next);
    },
    [persistManagedMap]
  );

  return {
    reconcileDailyPodcastAudio: runReconcile,
    untrackManagedDailyAudio,
  };
}
