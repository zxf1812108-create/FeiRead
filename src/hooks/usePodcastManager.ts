import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArticleDoc, FolderNode } from '../types';
import {
  checkNativeAudioUri,
  deleteNativeAudioFile,
  downloadNativeAudioToDefaultDir,
  fetchNativePodcastRss,
  isNativeAudioAvailable,
  listNativeDefaultAudioFiles,
  NativeDefaultAudioFile,
  NativeRssEpisodeItem,
  probeNativeAudioDuration,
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
const AUTO_ERROR_TOAST_COOLDOWN_MS = 10 * 60 * 1000;
const FAST_RSS_FALLBACK_DAYS = 21;
const RECONCILE_DEBOUNCE_MS = 450;

interface UseDailyPodcastSyncOptions {
  folders: FolderNode[];
  docs: ArticleDoc[];
  ready?: boolean;
  onToast: (msg: string, durationMs?: number) => void;
  onAudioBindingChanged?: (docId: string) => void;
}

interface UnmatchedRecord {
  title: string;
  triedAt: number;
}

function normalizeMatchKey(raw: string): string {
  return (raw || '')
    .toLowerCase()
    .replace(/\.[a-z0-9]{2,4}$/i, '')
    .replace(/[’'`]/g, '')
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function findMatchingLocalAudioFile(
  doc: ArticleDoc,
  files: NativeDefaultAudioFile[],
  preferredFileName?: string
): NativeDefaultAudioFile | null {
  if (!files || files.length === 0) return null;

  const expectedName = buildDailyAudioFileName(doc.title, 'audio/mpeg');
  const expectedLower = expectedName.toLowerCase();
  const preferredLower = preferredFileName ? preferredFileName.trim().toLowerCase() : '';
  const expectedStem = normalizeMatchKey(expectedName);
  const titleKey = normalizeMatchKey(doc.title);
  const parsedDoc = parseDailyDocTitle(doc.title);
  const cleanTitleKey = normalizeMatchKey(parsedDoc.cleanTitle);

  // 1. Exact file name match (preferred recorded name or computed name)
  if (preferredLower) {
    const exactPref = files.find((f) => f.fileName.toLowerCase() === preferredLower);
    if (exactPref) return exactPref;
  }
  const exactExpected = files.find((f) => f.fileName.toLowerCase() === expectedLower);
  if (exactExpected) return exactExpected;

  // 2. Normalized stem match (handles extension differences like .m4a/.mp3 or sanitized punctuation)
  for (const f of files) {
    const fileStem = normalizeMatchKey(f.fileName);
    if (!fileStem) continue;
    if (expectedStem && fileStem === expectedStem) return f;
    if (titleKey && titleKey.length >= 6 && fileStem === titleKey) return f;
  }

  // 3. Same YYMMDD date prefix + strong clean-title overlap
  if (parsedDoc.dateUtcMs > 0 && cleanTitleKey.length >= 6) {
    for (const f of files) {
      const parsedFile = parseDailyDocTitle(f.fileName.replace(/\.[a-z0-9]{2,4}$/i, ''));
      if (parsedFile.dateUtcMs === parsedDoc.dateUtcMs) {
        const fileCleanKey = normalizeMatchKey(parsedFile.cleanTitle);
        if (
          fileCleanKey.length >= 6 &&
          (fileCleanKey === cleanTitleKey ||
            fileCleanKey.includes(cleanTitleKey) ||
            cleanTitleKey.includes(fileCleanKey))
        ) {
          return f;
        }
      }
    }
  }

  return null;
}

/**
 * Text-centric Android The Daily podcast synchronizer:
 * - Waits for startup data & local-fs verification before reconciling.
 * - Watches the dedicated `The Daily` directory for additions, renames, restores, and deletions.
 * - Never wipes local audio/bindings on transient startup read errors or brief doc-ID absence.
 * - Recovers existing local MP3s in FeiRead's default `audio/` dir before hitting the network.
 * - Uses two-stage streaming RSS fetch so recent episodes match quickly without waiting on 20MB+ full history.
 */
export function usePodcastManager({
  folders,
  docs,
  ready = true,
  onToast,
  onAudioBindingChanged,
}: UseDailyPodcastSyncOptions) {
  const foldersRef = useRef(folders);
  foldersRef.current = folders;
  const docsRef = useRef(docs);
  docsRef.current = docs;
  const readyRef = useRef(ready);
  readyRef.current = ready;
  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;
  const onBindingChangedRef = useRef(onAudioBindingChanged);
  onBindingChangedRef.current = onAudioBindingChanged;

  const [syncingDailyAudio, setSyncingDailyAudio] = useState(false);

  const managedMapRef = useRef<DailyManagedAudioMap>(loadDailyManagedAudioMap());
  const unmatchedMapRef = useRef<Record<string, UnmatchedRecord>>({});
  const verifiedReadableUrisRef = useRef<Set<string>>(new Set());
  const seenLiveDocIdsRef = useRef<Set<string>>(new Set());
  const lastAutoErrorToastAtRef = useRef<number>(0);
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

      // Defer automatic startup reconcile until documents & local folder verification are ready
      if (!readyRef.current && !forceRetry) {
        return;
      }

      if (runningRef.current) {
        pendingRunRef.current = {
          forceRetry: Boolean(pendingRunRef.current?.forceRetry || forceRetry),
        };
        return;
      }

      runningRef.current = true;
      setSyncingDailyAudio(true);
      try {
        const currentFolders = foldersRef.current;
        const currentDocs = docsRef.current;
        const dailyFolderIds = getDailyFolderIds(currentFolders);

        const activeDailyDocs = currentDocs.filter(
          (d) => !d.deleted && Boolean(d.folderId && dailyFolderIds.has(d.folderId))
        );
        const liveDocIdSet = new Set(currentDocs.filter((d) => !d.deleted).map((d) => d.id));
        const deletedDocIdSet = new Set(currentDocs.filter((d) => d.deleted).map((d) => d.id));
        const activeDailyDocIdSet = new Set(activeDailyDocs.map((d) => d.id));

        // 1. Reconcile managed audio records safely (migrate changed doc IDs, only delete on explicit deletion)
        const nextManaged: DailyManagedAudioMap = { ...managedMapRef.current };
        let managedDirty = false;
        const activeByNormTitle = new Map<string, ArticleDoc>();
        for (const d of activeDailyDocs) {
          const key = normalizeMatchKey(d.title);
          if (key) activeByNormTitle.set(key, d);
        }

        for (const [docId, rec] of Object.entries(nextManaged)) {
          if (liveDocIdSet.has(docId)) {
            seenLiveDocIdsRef.current.add(docId);
            continue;
          }

          // Check if the document was re-imported with a new ID but same title
          const recKey = normalizeMatchKey(rec.docTitle);
          const migratedDoc = recKey ? activeByNormTitle.get(recKey) : undefined;
          if (migratedDoc && !nextManaged[migratedDoc.id]) {
            const existingTargetBinding = await getDocAudioBinding(migratedDoc.id);
            if (!existingTargetBinding) {
              const check = await checkNativeAudioUri(rec.audioUri);
              if (check.ok && check.readable) {
                const oldBinding = await getDocAudioBinding(docId);
                const migratedBinding = oldBinding
                  ? { ...oldBinding, docId: migratedDoc.id, updatedAt: Date.now() }
                  : createAudioBindingFromDownload(migratedDoc.id, {
                      uri: rec.audioUri,
                      fileName: check.fileName || rec.fileName || buildDailyAudioFileName(migratedDoc.title),
                      mimeType: 'audio/mpeg',
                      durationSec: check.durationSec || 0,
                    });
                await saveDocAudioBinding(migratedBinding);
                verifiedReadableUrisRef.current.add(rec.audioUri);
                nextManaged[migratedDoc.id] = {
                  ...rec,
                  docId: migratedDoc.id,
                  docTitle: migratedDoc.title,
                };
                delete nextManaged[docId];
                delete unmatchedMapRef.current[docId];
                managedDirty = true;
                seenLiveDocIdsRef.current.add(migratedDoc.id);
                onBindingChangedRef.current?.(migratedDoc.id);
                continue;
              }
            }
          }

          const explicitlyDeleted = deletedDocIdSet.has(docId);
          const disappearedThisSession = seenLiveDocIdsRef.current.has(docId);

          if (explicitlyDeleted || disappearedThisSession) {
            await deleteNativeAudioFile(rec.audioUri);
            verifiedReadableUrisRef.current.delete(rec.audioUri);
            await deleteDocAudioBinding(docId);
            delete nextManaged[docId];
            delete unmatchedMapRef.current[docId];
            seenLiveDocIdsRef.current.delete(docId);
            managedDirty = true;
            onBindingChangedRef.current?.(docId);
          }
          // Otherwise (missing at cold start, not in Trash, not migrated): keep file & record safe!
        }

        // Record all currently live doc IDs
        for (const id of liveDocIdSet) {
          seenLiveDocIdsRef.current.add(id);
        }

        // Also clean up bindings of explicitly deleted docs inside The Daily (ONLY delete disk file if explicitly managedByApp!)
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
              // Only clear stale binding when the file is CONFIRMED missing from disk.
              // On transient Android read/permission errors on cold start, preserve the binding!
              if (!check.ok || check.missing !== true) {
                continue;
              }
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
          if (forceRetry) {
            onToastRef.current('The Daily 目录文档均已绑定音频', 2200);
          }
          return;
        }

        // 2.5. Local recovery: check FeiRead's default `audio/` directory BEFORE hitting the network
        let recoveredLocalCount = 0;
        const stillNeedingNetwork: ArticleDoc[] = [];
        const localAudioFiles = await listNativeDefaultAudioFiles();

        for (const doc of docsNeedingAudio) {
          const prevRec = managedMapRef.current[doc.id];
          const localMatch = findMatchingLocalAudioFile(doc, localAudioFiles, prevRec?.fileName);
          if (localMatch) {
            const check = await checkNativeAudioUri(localMatch.uri);
            if (check.ok && check.readable) {
              const durationSec =
                check.durationSec && check.durationSec > 0
                  ? check.durationSec
                  : await probeNativeAudioDuration(localMatch.uri);
              const restoredBinding = createAudioBindingFromDownload(doc.id, {
                uri: localMatch.uri,
                fileName: check.fileName || localMatch.fileName,
                mimeType: localMatch.fileName.toLowerCase().endsWith('.m4a')
                  ? 'audio/mp4'
                  : 'audio/mpeg',
                fileSize: localMatch.fileSize || 0,
                durationSec: durationSec || 0,
              });
              await saveDocAudioBinding(restoredBinding);
              verifiedReadableUrisRef.current.add(localMatch.uri);
              delete unmatchedMapRef.current[doc.id];
              const updatedMap: DailyManagedAudioMap = {
                ...managedMapRef.current,
                [doc.id]: {
                  docId: doc.id,
                  docTitle: doc.title,
                  audioUri: localMatch.uri,
                  fileName: restoredBinding.fileName,
                  episodeGuid: prevRec?.episodeGuid || '',
                  episodeTitle: prevRec?.episodeTitle || doc.title,
                  matchedAt: Date.now(),
                },
              };
              persistManagedMap(updatedMap);
              onBindingChangedRef.current?.(doc.id);
              recoveredLocalCount += 1;
              continue;
            }
          }
          stillNeedingNetwork.push(doc);
        }

        if (stillNeedingNetwork.length === 0) {
          if (recoveredLocalCount > 0) {
            onToastRef.current(
              recoveredLocalCount === 1
                ? '已从本地音频目录自动恢复绑定'
                : `已从本地音频目录恢复 ${recoveredLocalCount} 篇音频`,
              2400
            );
          }
          return;
        }

        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          if (forceRetry) {
            onToastRef.current('当前处于离线状态，无法拉取 The Daily 音频', 2800);
          }
          return;
        }

        // 3. Two-stage streaming RSS fetch:
        //    Pass 1: quickly scan only recent episodes (up to oldest recent dated doc - 7d, or last 21 days)
        //            so one old/undated doc doesn't force downloading the full 20.7MB feed before matching new docs.
        //    Pass 2: only if docs remain unmatched, fall back to full scan (`stopBeforeEpochMs = 0`).
        const recentCutoffMs = Date.now() - FAST_RSS_FALLBACK_DAYS * 86400 * 1000;
        let fastStopBeforeMs = recentCutoffMs;
        let needsDeepFallback = false;

        for (const doc of stillNeedingNetwork) {
          const parsed = parseDailyDocTitle(doc.title);
          if (parsed.dateUtcMs > 0) {
            const docBoundary = Math.max(0, parsed.dateUtcMs - 7 * 86400 * 1000);
            if (docBoundary < recentCutoffMs) {
              needsDeepFallback = true;
            } else if (docBoundary < fastStopBeforeMs) {
              fastStopBeforeMs = docBoundary;
            }
          } else {
            needsDeepFallback = true;
          }
        }

        const fastRes = await fetchEpisodesWithCache(fastStopBeforeMs, forceRetry);
        let episodes: NativeRssEpisodeItem[] = fastRes.episodes || [];
        let rssError = fastRes.error;
        let scannedFullFeed = false;

        if (!fastRes.episodes || fastRes.episodes.length === 0) {
          const showErr =
            forceRetry || Date.now() - lastAutoErrorToastAtRef.current > AUTO_ERROR_TOAST_COOLDOWN_MS;
          if (showErr && rssError) {
            lastAutoErrorToastAtRef.current = Date.now();
            onToastRef.current(`The Daily 播客列表拉取失败：${rssError}`, 3600);
          }
          return;
        }

        // 4. Match pending docs against fast pass first
        const matchedQueue: Array<{ doc: ArticleDoc; episode: NativeRssEpisodeItem }> = [];
        const unmatchedAfterFast: ArticleDoc[] = [];

        for (const doc of stillNeedingNetwork) {
          const matched = findMatchingRssEpisodeForDailyDoc(doc.title, doc.content, episodes);
          if (matched) {
            matchedQueue.push({ doc, episode: matched });
          } else {
            unmatchedAfterFast.push(doc);
          }
        }

        // Pass 2: if older/undated docs remain unmatched, run full scan
        if (unmatchedAfterFast.length > 0 && needsDeepFallback) {
          const deepRes = await fetchEpisodesWithCache(0, forceRetry);
          if (deepRes.episodes && deepRes.episodes.length > 0) {
            episodes = deepRes.episodes;
            scannedFullFeed = true;
            for (const doc of unmatchedAfterFast) {
              const matched = findMatchingRssEpisodeForDailyDoc(doc.title, doc.content, episodes);
              if (matched) {
                matchedQueue.push({ doc, episode: matched });
              } else {
                unmatchedMapRef.current[doc.id] = { title: doc.title, triedAt: Date.now() };
              }
            }
          } else if (deepRes.error && unmatchedAfterFast.length > 0 && forceRetry) {
            onToastRef.current(`The Daily 历史播客拉取失败：${deepRes.error}`, 3400);
          }
        } else {
          for (const doc of unmatchedAfterFast) {
            unmatchedMapRef.current[doc.id] = { title: doc.title, triedAt: Date.now() };
          }
        }

        if (matchedQueue.length === 0) {
          if (recoveredLocalCount > 0) {
            onToastRef.current(`已从本地恢复 ${recoveredLocalCount} 篇音频`, 2400);
          } else if (forceRetry) {
            onToastRef.current(
              scannedFullFeed
                ? `未在 The Daily 播客源中找到匹配音频（${stillNeedingNetwork.length} 篇）`
                : `最近节目中未找到匹配音频（${stillNeedingNetwork.length} 篇）`,
              3200
            );
          }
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
        setSyncingDailyAudio(false);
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
    if (!isNativeAudioAvailable() || !ready) return;
    const timer = window.setTimeout(() => {
      void runReconcile({ forceRetry: false });
    }, RECONCILE_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [dailyWatchSignature, ready, runReconcile]);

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
    syncingDailyAudio,
  };
}
