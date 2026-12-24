import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArticleDoc, FolderCategory, FolderNode, SyncedPodcastSubscriptions } from '../types';
import { AudioSubtitleAnchor, DocAudioBinding } from '../utils/audioAlignment';
import {
  deleteNativeAudioFile,
  downloadNativeAudioToDefaultDir,
  getDeviceNetworkStatus,
  isNativeAudioAvailable,
  probeWebAudioDuration,
} from '../utils/audioPlayer';
import {
  deleteDocAudioBinding,
  deleteWebAudioBlobsForDoc,
  getDocAudioBinding,
  saveDocAudioBinding,
  saveWebAudioBlob,
} from '../utils/audioStorage';
import {
  buildSubscribedAudioFileName,
  buildSubscribedEpisodeDocTitle,
  CURATED_PODCASTS,
  extractEpisodeTranscript,
  fetchCuratedPodcastEpisodes,
  getCuratedPodcastById,
  isPromoTrailerEpisode,
} from '../utils/podcastCatalog';
import {
  addSeenPodcastGuid,
  clampPodcastFetchRangeDays,
  isPodcastDocProtectedFromRetention,
  loadLatestPodcastPubDateMap,
  loadManagedPodcastEpisodes,
  loadPendingPodcastTranscripts,
  loadPodcastSubscriptionSettings,
  loadSeenPodcastGuids,
  ManagedPodcastEpisodeMap,
  ManagedPodcastEpisodeRecord,
  normalizePodcastSettings,
  PendingPodcastTranscriptMap,
  PodcastSubscriptionSettings,
  pruneExpiredPendingPodcastTranscripts,
  removePendingPodcastTranscript,
  saveLatestPodcastPubDateMap,
  saveManagedPodcastEpisodes,
  savePendingPodcastTranscripts,
  savePodcastSubscriptionSettings,
  saveSeenPodcastGuids,
  upsertPendingPodcastTranscript,
} from '../utils/podcastSubscriptions';
import { getLocalDateKey, getStartOfDaysAgoMs } from '../utils/rssCatalog';
import { sha256Hex } from '../utils/textParser';

const AUTO_CHECK_COOLDOWN_MS = 6 * 60 * 60 * 1000; // 6 hours (or immediately on a new local calendar day)
const STARTUP_CHECK_DELAY_MS = 2800;
const TRASH_AUDIO_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000; // Auto-clean managed podcast audio in Trash after 3 days

export interface PodcastSyncStatus {
  syncing: boolean;
  stageText: string;
  completedCount: number;
  totalCount: number;
  lastSummary: string;
}

interface PendingAudioQueueItem {
  docId: string;
  podcastId: string;
  podcastName: string;
  docTitle: string;
  audioUrl: string;
  audioMimeType: string;
  durationSec: number;
  subtitleAnchors?: AudioSubtitleAnchor[];
  subtitleFileName?: string;
}

interface UsePodcastSubscriptionsOptions {
  folders: FolderNode[];
  docs: ArticleDoc[];
  activeDocId: string | null;
  deferredCompletedDocIdsRef?: { current: Set<string> };
  onEnsureFolder: (
    folderName: string,
    preferredFolderId?: string,
    category?: FolderCategory
  ) => FolderNode | null;
  onImportPodcastDoc: (item: {
    title: string;
    content: string;
    folderId: string;
    fixedId?: string;
    pubDateMs?: number;
    getSiblingPubDateMs?: (docId: string) => number | undefined;
  }) => Promise<string | null>;
  onTrashDocs: (docIds: string[]) => void;
  onCleanupUnsubscribedFolder?: (
    folderId: string,
    docIdsToTrash: string[],
    trashFolderItself: boolean
  ) => void;
  onAudioBindingChanged?: (docId: string) => void;
  onToast: (msg: string, durationMs?: number) => void;
  onSettingsChanged?: () => void;
}

export interface PodcastUnsubscribeImpact {
  hasFolder: boolean;
  removableCount: number;
  protectedCount: number;
  totalCount: number;
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binStr = atob(base64);
  const len = binStr.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || 'audio/mpeg' });
}

export function usePodcastSubscriptions({
  folders,
  docs,
  activeDocId,
  deferredCompletedDocIdsRef,
  onEnsureFolder,
  onImportPodcastDoc,
  onTrashDocs,
  onCleanupUnsubscribedFolder,
  onAudioBindingChanged,
  onToast,
  onSettingsChanged,
}: UsePodcastSubscriptionsOptions) {
  const [settings, setSettings] = useState<PodcastSubscriptionSettings>(() =>
    loadPodcastSubscriptionSettings()
  );
  const [syncStatus, setSyncStatus] = useState<PodcastSyncStatus>({
    syncing: false,
    stageText: '',
    completedCount: 0,
    totalCount: 0,
    lastSummary: '',
  });
  const [managedVersion, setManagedVersion] = useState(0);
  const [refreshingPodcastId, setRefreshingPodcastId] = useState<string | null>(null);
  const [downloadingPodcastId, setDownloadingPodcastId] = useState<string | null>(null);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const foldersRef = useRef(folders);
  foldersRef.current = folders;
  const docsRef = useRef(docs);
  docsRef.current = docs;
  const activeDocIdRef = useRef(activeDocId);
  activeDocIdRef.current = activeDocId;
  const deferredRef = useRef(deferredCompletedDocIdsRef);
  deferredRef.current = deferredCompletedDocIdsRef;
  const onEnsureFolderRef = useRef(onEnsureFolder);
  onEnsureFolderRef.current = onEnsureFolder;
  const onImportPodcastDocRef = useRef(onImportPodcastDoc);
  onImportPodcastDocRef.current = onImportPodcastDoc;
  const onTrashDocsRef = useRef(onTrashDocs);
  onTrashDocsRef.current = onTrashDocs;
  const onCleanupUnsubscribedFolderRef = useRef(onCleanupUnsubscribedFolder);
  onCleanupUnsubscribedFolderRef.current = onCleanupUnsubscribedFolder;
  const onAudioBindingChangedRef = useRef(onAudioBindingChanged);
  onAudioBindingChangedRef.current = onAudioBindingChanged;
  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;
  const onSettingsChangedRef = useRef(onSettingsChanged);
  onSettingsChangedRef.current = onSettingsChanged;

  const managedRef = useRef<ManagedPodcastEpisodeMap>(loadManagedPodcastEpisodes());
  const seenGuidsRef = useRef<Record<string, string[]>>(loadSeenPodcastGuids());
  const latestPubDateRef = useRef<Record<string, number>>(loadLatestPodcastPubDateMap());
  const pendingTranscriptsRef = useRef<PendingPodcastTranscriptMap>(
    loadPendingPodcastTranscripts()
  );
  const runningRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const pendingTargetIdsRef = useRef<Set<string> | null>(null);
  const inFlightAudioCleanupRef = useRef<Set<string>>(new Set());

  const persistSettings = useCallback((next: PodcastSubscriptionSettings, markDirty = false) => {
    const stamped: PodcastSubscriptionSettings = markDirty
      ? {
          ...next,
          updatedAt: Math.max(Date.now(), (settingsRef.current.updatedAt || 0) + 1),
        }
      : next;
    const normalized = normalizePodcastSettings(stamped);
    settingsRef.current = normalized;
    setSettings(normalized);
    savePodcastSubscriptionSettings(normalized);
    if (markDirty) {
      onSettingsChangedRef.current?.();
    }
  }, []);

  const applySyncedPodcastSettings = useCallback((synced: SyncedPodcastSubscriptions) => {
    if (!synced || typeof synced.updatedAt !== 'number') return;
    const cur = settingsRef.current;
    if (synced.updatedAt <= (cur.updatedAt || 0)) return;
    const normalized = normalizePodcastSettings({
      ...synced,
      lastAutoCheckAt: cur.lastAutoCheckAt,
      lastAutoCheckDateKey: cur.lastAutoCheckDateKey,
    });
    settingsRef.current = normalized;
    setSettings(normalized);
    savePodcastSubscriptionSettings(normalized);
  }, []);

  const persistManaged = useCallback((next: ManagedPodcastEpisodeMap) => {
    managedRef.current = next;
    saveManagedPodcastEpisodes(next);
    setManagedVersion((v) => v + 1);
  }, []);

  const persistSeenGuids = useCallback((next: Record<string, string[]>) => {
    seenGuidsRef.current = next;
    saveSeenPodcastGuids(next);
  }, []);

  const persistLatestPubDates = useCallback((next: Record<string, number>) => {
    latestPubDateRef.current = next;
    saveLatestPodcastPubDateMap(next);
  }, []);

  const persistPendingTranscripts = useCallback((next: PendingPodcastTranscriptMap) => {
    pendingTranscriptsRef.current = next;
    savePendingPodcastTranscripts(next);
  }, []);

  const cleanupManagedAudioForDoc = useCallback(async (docId: string, rec?: ManagedPodcastEpisodeRecord) => {
    if (inFlightAudioCleanupRef.current.has(docId)) return;
    inFlightAudioCleanupRef.current.add(docId);
    try {
      const existingBinding = await getDocAudioBinding(docId);
      const shouldDeleteFile = Boolean(existingBinding?.managedByApp || rec?.audioDownloaded);
      if (shouldDeleteFile) {
        const uriToDelete = existingBinding?.uri || rec?.audioUri;
        if (uriToDelete && isNativeAudioAvailable()) {
          await deleteNativeAudioFile(uriToDelete);
        }
        if (existingBinding?.sourceType === 'web-idb' || rec?.audioSourceType === 'web-idb') {
          await deleteWebAudioBlobsForDoc(docId);
        }
      }
      if (existingBinding) {
        await deleteDocAudioBinding(docId);
      }
      onAudioBindingChangedRef.current?.(docId);
    } finally {
      inFlightAudioCleanupRef.current.delete(docId);
    }
  }, []);

  const findFolderForPodcast = useCallback(
    (podcastId: string, podcastName: string): FolderNode | undefined => {
      const preferredId = `folder_pod_${podcastId}`;
      return foldersRef.current.find(
        (f) =>
          !f.deleted &&
          (f.id === preferredId ||
            f.name.trim().toLowerCase() === podcastName.trim().toLowerCase())
      );
    },
    []
  );

  const classifyPodcastFolderDocsForUnsubscribe = useCallback(
    (podcastId: string, folderId: string) => {
      const removable: ArticleDoc[] = [];
      const kept: ArticleDoc[] = [];
      for (const doc of docsRef.current) {
        if (doc.deleted || doc.folderId !== folderId) continue;
        const rec = managedRef.current[doc.id];
        const isManagedPodcastDoc =
          Boolean(rec && rec.podcastId === podcastId) || doc.id.startsWith('doc_pod_');
        const hasActiveNotes = Array.isArray(doc.notes) && doc.notes.some((n) => !n.deleted);
        if (!isManagedPodcastDoc || doc.starred || hasActiveNotes) {
          kept.push(doc);
        } else {
          removable.push(doc);
        }
      }
      return { removable, kept };
    },
    []
  );

  const getPodcastUnsubscribeImpact = useCallback(
    (podcastId: string): PodcastUnsubscribeImpact => {
      const podcast = getCuratedPodcastById(podcastId);
      if (!podcast) {
        return { hasFolder: false, removableCount: 0, protectedCount: 0, totalCount: 0 };
      }
      const folder = findFolderForPodcast(podcast.id, podcast.name);
      if (!folder) {
        return { hasFolder: false, removableCount: 0, protectedCount: 0, totalCount: 0 };
      }
      const { removable, kept } = classifyPodcastFolderDocsForUnsubscribe(podcast.id, folder.id);
      return {
        hasFolder: true,
        removableCount: removable.length,
        protectedCount: kept.length,
        totalCount: removable.length + kept.length,
      };
    },
    [classifyPodcastFolderDocsForUnsubscribe, findFolderForPodcast]
  );

  const clearCompletedForPodcast = useCallback(
    async (podcastId: string, folderNodeOverride?: FolderNode | null): Promise<Set<string>> => {
      const clearedIds = new Set<string>();
      const podcast = getCuratedPodcastById(podcastId);
      if (!podcast) return clearedIds;
      const targetFolder = folderNodeOverride ?? findFolderForPodcast(podcast.id, podcast.name);
      if (!targetFolder) return clearedIds;

      const toClear: Array<{ docId: string; rec?: ManagedPodcastEpisodeRecord }> = [];
      for (const doc of docsRef.current) {
        if (doc.deleted || doc.folderId !== targetFolder.id) continue;
        if (!doc.completedAt) continue;
        const rec = managedRef.current[doc.id];
        const belongsToPodcast =
          (rec && rec.podcastId === podcastId) || (!rec && doc.id.startsWith('doc_pod_'));
        if (!belongsToPodcast) continue;
        if (deferredRef.current?.current.has(doc.id)) continue;
        if (isPodcastDocProtectedFromRetention(doc, activeDocIdRef.current)) continue;
        toClear.push({
          docId: doc.id,
          rec: rec && rec.podcastId === podcastId ? rec : undefined,
        });
      }
      if (toClear.length === 0) return clearedIds;

      const nextSeenBase = { ...seenGuidsRef.current };
      let nextSeen = nextSeenBase;
      let seenChanged = false;
      const trashedList: string[] = [];
      for (const { docId, rec } of toClear) {
        clearedIds.add(docId);
        trashedList.push(docId);
        if (rec) {
          nextSeen = addSeenPodcastGuid(nextSeen, podcastId, rec.episodeGuid);
          seenChanged = true;
        }
      }
      if (seenChanged) {
        persistSeenGuids(nextSeen);
      }
      onTrashDocsRef.current(trashedList);
      return clearedIds;
    },
    [findFolderForPodcast, persistSeenGuids]
  );

  /**
   * Apply per-podcast retention limit for a subscribed podcast folder:
   * - Only prunes system-managed podcast docs (never manual user docs).
   * - Protects currently open doc and bookmarked/noted docs.
   * - Moves pruned docs to trash and immediately deletes their managed local audio files.
   */
  const applyRetentionForPodcast = useCallback(
    async (
      podcastId: string,
      maxRetainCount: number,
      newlyImportedDocIds?: Set<string>,
      folderNodeOverride?: FolderNode | null,
      excludeDocIds?: Set<string>
    ): Promise<number> => {
      if (maxRetainCount <= 0) return 0; // 0 = unlimited
      const podcast = getCuratedPodcastById(podcastId);
      if (!podcast) return 0;

      const targetFolder = folderNodeOverride ?? findFolderForPodcast(podcast.id, podcast.name);
      if (!targetFolder) return 0;

      const folderDocsById = new Map<string, ArticleDoc>();
      for (const d of docsRef.current) {
        if (!d.deleted && d.folderId === targetFolder.id && !excludeDocIds?.has(d.id)) {
          folderDocsById.set(d.id, d);
        }
      }

      const eligible: Array<{
        docId: string;
        rec?: ManagedPodcastEpisodeRecord;
        sortTs: number;
      }> = [];
      const seenEligibleIds = new Set<string>();

      for (const doc of folderDocsById.values()) {
        const rec = managedRef.current[doc.id];
        const belongsToPodcast =
          (rec && rec.podcastId === podcastId) || (!rec && doc.id.startsWith('doc_pod_'));
        if (!belongsToPodcast) continue;
        if (isPodcastDocProtectedFromRetention(doc, activeDocIdRef.current)) {
          continue;
        }
        seenEligibleIds.add(doc.id);
        eligible.push({
          docId: doc.id,
          rec: rec && rec.podcastId === podcastId ? rec : undefined,
          sortTs: rec?.pubDateMs || rec?.importedAt || doc.createdAt || 0,
        });
      }

      // Include episodes imported during the current sync cycle before React flushes docsRef.current
      if (newlyImportedDocIds && newlyImportedDocIds.size > 0) {
        for (const docId of newlyImportedDocIds) {
          if (seenEligibleIds.has(docId) || folderDocsById.has(docId)) continue;
          const rec = managedRef.current[docId];
          if (!rec || rec.podcastId !== podcastId) continue;
          seenEligibleIds.add(docId);
          eligible.push({
            docId,
            rec,
            sortTs: rec.pubDateMs || rec.importedAt || Date.now(),
          });
        }
      }

      if (eligible.length <= maxRetainCount) {
        return 0;
      }

      // Sort newest first by episode publication date (fallback importedAt / createdAt)
      eligible.sort((a, b) => b.sortTs - a.sortTs);

      const toPrune = eligible.slice(maxRetainCount);
      if (toPrune.length === 0) return 0;

      const prunedIds: string[] = [];
      let nextSeen = { ...seenGuidsRef.current };
      let seenChanged = false;

      for (const { docId, rec } of toPrune) {
        prunedIds.push(docId);
        if (rec) {
          nextSeen = addSeenPodcastGuid(nextSeen, podcastId, rec.episodeGuid);
          seenChanged = true;
        }
      }

      if (seenChanged) {
        persistSeenGuids(nextSeen);
      }
      onTrashDocsRef.current(prunedIds);
      return prunedIds.length;
    },
    [findFolderForPodcast, persistSeenGuids]
  );

  const downloadAndBindAudioItem = useCallback(
    async (
      item: PendingAudioQueueItem,
      signal: AbortSignal
    ): Promise<{ ok: boolean; error?: string }> => {
      if (signal.aborted) return { ok: false, error: '已取消' };
      if (!settingsRef.current.subscribedIds.includes(item.podcastId)) {
        return { ok: false, error: '已取消订阅' };
      }
      // Verify doc is still live before downloading
      const stillLive = docsRef.current.some((d) => d.id === item.docId && !d.deleted);
      if (!stillLive) return { ok: false, error: '文档已删除' };

      const fileName = buildSubscribedAudioFileName(
        item.podcastName,
        item.docTitle,
        item.audioMimeType
      );
      const now = Date.now();

      if (isNativeAudioAvailable()) {
        const dlRes = await downloadNativeAudioToDefaultDir({
          url: item.audioUrl,
          fileName,
          mimeType: item.audioMimeType || 'audio/mpeg',
        });
        if (!dlRes.ok || !dlRes.uri) {
          return { ok: false, error: dlRes.error || '音频下载失败' };
        }
        // Re-verify doc wasn't deleted or podcast unsubscribed while downloading
        const liveAfter =
          settingsRef.current.subscribedIds.includes(item.podcastId) &&
          docsRef.current.some((d) => d.id === item.docId && !d.deleted);
        if (!liveAfter) {
          await deleteNativeAudioFile(dlRes.uri);
          return { ok: false, error: '文档已删除' };
        }

        const binding: DocAudioBinding = {
          docId: item.docId,
          sourceType: 'android-saf',
          uri: dlRes.uri,
          fileName: dlRes.fileName || fileName,
          mimeType: dlRes.mimeType || item.audioMimeType || 'audio/mpeg',
          fileSize: dlRes.fileSize || 0,
          durationSec:
            dlRes.durationSec && dlRes.durationSec > 0
              ? dlRes.durationSec
              : item.durationSec || 0,
          playbackRate: 1.0,
          lastAudioTimeSec: 0,
          autoFollowPage: false,
          calibrationAnchors: [],
          subtitleFileName: item.subtitleFileName,
          subtitleAnchors: item.subtitleAnchors,
          subtitleCueCount: item.subtitleAnchors?.length,
          managedByApp: true,
          boundAt: now,
          updatedAt: now,
        };
        await saveDocAudioBinding(binding);

        const cur = managedRef.current[item.docId];
        if (cur) {
          persistManaged({
            ...managedRef.current,
            [item.docId]: {
              ...cur,
              audioUri: dlRes.uri,
              audioSourceType: 'android-saf',
              audioDownloaded: true,
            },
          });
        }
        onAudioBindingChangedRef.current?.(item.docId);
        return { ok: true };
      }

      // Web preview: download audio through safe server proxy and store in IndexedDB
      try {
        const resp = await fetch('/api/podcast/audio', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: item.audioUrl }),
          signal,
        });
        const data = (await resp.json()) as {
          ok?: boolean;
          mimeType?: string;
          fileSize?: number;
          audioBase64?: string;
          error?: string;
        };
        if (!data?.ok || !data.audioBase64) {
          return { ok: false, error: data?.error || '音频下载失败' };
        }
        const liveAfter =
          settingsRef.current.subscribedIds.includes(item.podcastId) &&
          docsRef.current.some((d) => d.id === item.docId && !d.deleted);
        if (!liveAfter) {
          return { ok: false, error: '文档已删除' };
        }

        const mime = data.mimeType || item.audioMimeType || 'audio/mpeg';
        const blob = base64ToBlob(data.audioBase64, mime);
        await saveWebAudioBlob(item.docId, blob);
        const probedDur = await probeWebAudioDuration(blob);

        const binding: DocAudioBinding = {
          docId: item.docId,
          sourceType: 'web-idb',
          fileName,
          mimeType: mime,
          fileSize: data.fileSize || blob.size,
          durationSec: probedDur > 0 ? probedDur : item.durationSec || 0,
          playbackRate: 1.0,
          lastAudioTimeSec: 0,
          autoFollowPage: false,
          calibrationAnchors: [],
          subtitleFileName: item.subtitleFileName,
          subtitleAnchors: item.subtitleAnchors,
          subtitleCueCount: item.subtitleAnchors?.length,
          managedByApp: true,
          boundAt: now,
          updatedAt: now,
        };
        await saveDocAudioBinding(binding);

        const cur = managedRef.current[item.docId];
        if (cur) {
          persistManaged({
            ...managedRef.current,
            [item.docId]: {
              ...cur,
              audioSourceType: 'web-idb',
              audioDownloaded: true,
            },
          });
        }
        onAudioBindingChangedRef.current?.(item.docId);
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : '音频下载失败',
        };
      }
    },
    [persistManaged]
  );

  const syncSubscriptions = useCallback(
    async (options?: {
      podcastIds?: string[];
      silent?: boolean;
      isBatchRefresh?: boolean;
    }): Promise<{ imported: number; failed: boolean; aborted: boolean }> => {
      const orderIndex = new Map<string, number>();
      settingsRef.current.podcastOrder.forEach((id, idx) => orderIndex.set(id, idx));
      const rawTargetIds =
        options?.podcastIds && options.podcastIds.length > 0
          ? options.podcastIds.filter((id) => settingsRef.current.subscribedIds.includes(id))
          : [...settingsRef.current.subscribedIds];
      const targetIds = [...rawTargetIds].sort(
        (a, b) => (orderIndex.get(a) ?? 999) - (orderIndex.get(b) ?? 999)
      );

      if (targetIds.length === 0) {
        if (!options?.silent) {
          onToastRef.current('请先勾选播客');
        }
        return { imported: 0, failed: false, aborted: false };
      }

      if (runningRef.current) {
        if (!options?.silent) {
          if (!pendingTargetIdsRef.current) {
            pendingTargetIdsRef.current = new Set<string>();
          }
          for (const id of targetIds) pendingTargetIdsRef.current.add(id);
        }
        return { imported: 0, failed: false, aborted: false };
      }

      const net = await getDeviceNetworkStatus();
      if (!net.online) {
        if (!options?.silent) {
          onToastRef.current('无网络');
        }
        return { imported: 0, failed: true, aborted: false };
      }

      runningRef.current = true;
      const controller = new AbortController();
      abortRef.current = controller;
      const signal = controller.signal;

      const curSettings = settingsRef.current;
      const audioQueue: PendingAudioQueueItem[] = [];
      let totalImportedTexts = 0;
      let totalPruned = 0;
      let totalSkippedNoTranscript = 0;
      let totalSkippedIncomplete = 0;
      let totalFailedFeeds = 0;

      // Expire pending transcripts older than 7 days and mark them seen so they stop retrying forever
      const prunedPending = pruneExpiredPendingPodcastTranscripts(
        pendingTranscriptsRef.current,
        Date.now()
      );
      if (prunedPending.changed) {
        let nextSeen = seenGuidsRef.current;
        for (const [pid, expiredGuids] of Object.entries(prunedPending.expiredByPodcast)) {
          for (const guid of expiredGuids) {
            nextSeen = addSeenPodcastGuid(nextSeen, pid, guid);
          }
        }
        if (nextSeen !== seenGuidsRef.current) {
          persistSeenGuids(nextSeen);
        }
        persistPendingTranscripts(prunedPending.nextMap);
      }

      setSyncStatus({
        syncing: true,
        stageText: `正在检查 ${targetIds.length} 个播客更新…`,
        completedCount: 0,
        totalCount: targetIds.length,
        lastSummary: '',
      });

      try {
        // Phase 1: Fetch RSS + official transcripts for all target podcasts
        for (let pIdx = 0; pIdx < targetIds.length; pIdx++) {
          if (signal.aborted) break;
          const podcastId = targetIds[pIdx];
          // If user unchecked this podcast mid-sync, skip it
          if (!settingsRef.current.subscribedIds.includes(podcastId)) continue;
          const podcast = getCuratedPodcastById(podcastId);
          if (!podcast) continue;
          setDownloadingPodcastId(podcastId);

          setSyncStatus((prev) => ({
            ...prev,
            syncing: true,
            stageText: `正在拉取 ${podcast.name} 列表 (${pIdx + 1}/${targetIds.length})…`,
            completedCount: pIdx,
            totalCount: targetIds.length,
          }));

          const existingPodFolder = findFolderForPodcast(podcast.id, podcast.name);
          const clearedCompletedIds = settingsRef.current.autoClearCompleted
            ? await clearCompletedForPodcast(podcastId, existingPodFolder)
            : new Set<string>();
          if (clearedCompletedIds.size > 0) {
            totalPruned += clearedCompletedIds.size;
          }

          const maxRetain = settingsRef.current.maxRetainCount;
          // All columns hold unread docs when reaching maxRetain during auto-sync (only batch refresh clears first)
          const holdUnreadWhenFull = !options?.isBatchRefresh && maxRetain > 0;
          let remainingSlots = Number.POSITIVE_INFINITY;

          if (holdUnreadWhenFull && existingPodFolder) {
            let liveManagedCount = 0;
            for (const doc of docsRef.current) {
              if (doc.deleted || doc.folderId !== existingPodFolder.id) continue;
              if (clearedCompletedIds.has(doc.id)) continue;
              const isManagedPodDoc =
                Boolean(managedRef.current[doc.id]) || doc.id.startsWith('doc_pod_');
              if (isManagedPodDoc) liveManagedCount += 1;
            }
            remainingSlots = Math.max(0, maxRetain - liveManagedCount);
            if (remainingSlots <= 0) {
              continue;
            }
          }

          const seenSet = new Set(seenGuidsRef.current[podcastId] || []);
          const pendingForPodcast = pendingTranscriptsRef.current[podcastId] || {};
          const remainingPendingGuids = new Set(
            Object.keys(pendingForPodcast).filter((g) => !seenSet.has(g))
          );

          const syncStartedAt = Date.now();
          const podcastRangeDays = clampPodcastFetchRangeDays(
            settingsRef.current.fetchRangeDays,
            7
          );
          const rangeCutoffMs = getStartOfDaysAgoMs(podcastRangeDays, syncStartedAt);
          const activeFetchCount = settingsRef.current.fetchCount;
          const maxNewCount = holdUnreadWhenFull
            ? Math.min(activeFetchCount, remainingSlots)
            : activeFetchCount;
          const fetchLimit =
            podcastRangeDays <= 0 || podcastRangeDays >= 30 || options?.isBatchRefresh
              ? Math.max(activeFetchCount * 6, 60)
              : Math.max(activeFetchCount * 3, remainingPendingGuids.size > 0 ? 20 : 12);
          const feedRes = await fetchCuratedPodcastEpisodes(podcast, fetchLimit, signal);
          if (signal.aborted || !settingsRef.current.subscribedIds.includes(podcastId)) {
            continue;
          }
          if (!feedRes.ok || feedRes.episodes.length === 0) {
            totalFailedFeeds += 1;
            continue;
          }

          let maxImportedPubMs = latestPubDateRef.current[podcastId] || 0;
          let importedNewCount = 0;
          let importedPendingCount = 0;
          const maxPendingImportsPerSync = holdUnreadWhenFull
            ? Math.min(Math.max(activeFetchCount, 5), remainingSlots)
            : Math.max(activeFetchCount, 5);
          const newlyImportedDocIds = new Set<string>();
          let folderNode: FolderNode | null = null;

          for (const ep of feedRes.episodes) {
            if (signal.aborted) break;
            if (!settingsRef.current.subscribedIds.includes(podcastId)) break;
            if (holdUnreadWhenFull && importedNewCount + importedPendingCount >= remainingSlots) {
              break;
            }

            const isPendingRetry = remainingPendingGuids.has(ep.guid);
            const reachedNewLimit = importedNewCount >= maxNewCount;
            const reachedPendingLimit = importedPendingCount >= maxPendingImportsPerSync;
            if (reachedNewLimit && (remainingPendingGuids.size === 0 || reachedPendingLimit)) {
              break;
            }
            if (!isPendingRetry && reachedNewLimit) {
              continue;
            }
            if (isPendingRetry && reachedPendingLimit) {
              remainingPendingGuids.delete(ep.guid);
              continue;
            }

            const parsedEpPubMs = Date.parse(ep.pubDate || '');
            const hasValidEpPub = Number.isFinite(parsedEpPubMs) && parsedEpPubMs > 0;

            if (seenSet.has(ep.guid)) {
              if (pendingTranscriptsRef.current[podcastId]?.[ep.guid]) {
                persistPendingTranscripts(
                  removePendingPodcastTranscript(pendingTranscriptsRef.current, podcastId, ep.guid)
                );
              }
              remainingPendingGuids.delete(ep.guid);
              continue;
            }

            // Filter by configured fetchRangeDays (0 = unlimited), including pending transcript retries
            // so narrowing the range immediately stops importing older episodes. Undated entries pass through.
            if (podcastRangeDays > 0 && hasValidEpPub && parsedEpPubMs < rangeCutoffMs) {
              if (isPendingRetry) {
                if (pendingTranscriptsRef.current[podcastId]?.[ep.guid]) {
                  persistPendingTranscripts(
                    removePendingPodcastTranscript(pendingTranscriptsRef.current, podcastId, ep.guid)
                  );
                }
                remainingPendingGuids.delete(ep.guid);
              }
              continue;
            }

            // Prevent duplicate doc + duplicate audio download if the same episode is already in Trash (e.g. quick unsubscribe + resubscribe)
            const hasTrashedCopy = docsRef.current.some((d) => {
              if (!d.deleted) return false;
              const rec = managedRef.current[d.id];
              return Boolean(rec && rec.podcastId === podcastId && rec.episodeGuid === ep.guid);
            });
            if (hasTrashedCopy) {
              const nextSeen = addSeenPodcastGuid(seenGuidsRef.current, podcastId, ep.guid);
              persistSeenGuids(nextSeen);
              seenSet.add(ep.guid);
              remainingPendingGuids.delete(ep.guid);
              continue;
            }

            // Skip short promo trailers right away and mark seen to avoid repeated useless fetches
            if (isPromoTrailerEpisode(ep)) {
              const nextSeen = addSeenPodcastGuid(seenGuidsRef.current, podcastId, ep.guid);
              persistSeenGuids(nextSeen);
              seenSet.add(ep.guid);
              if (pendingTranscriptsRef.current[podcastId]?.[ep.guid]) {
                persistPendingTranscripts(
                  removePendingPodcastTranscript(pendingTranscriptsRef.current, podcastId, ep.guid)
                );
              }
              remainingPendingGuids.delete(ep.guid);
              continue;
            }

            setSyncStatus((prev) => ({
              ...prev,
              stageText: `抓取文稿：${podcast.name} · ${ep.title.slice(0, 26)}`,
            }));

            const extracted = await extractEpisodeTranscript(podcast, ep, signal);
            if (signal.aborted || !settingsRef.current.subscribedIds.includes(podcastId)) {
              break;
            }
            if (extracted.reason === 'trailer') {
              const nextSeen = addSeenPodcastGuid(seenGuidsRef.current, podcastId, ep.guid);
              persistSeenGuids(nextSeen);
              seenSet.add(ep.guid);
              if (pendingTranscriptsRef.current[podcastId]?.[ep.guid]) {
                persistPendingTranscripts(
                  removePendingPodcastTranscript(pendingTranscriptsRef.current, podcastId, ep.guid)
                );
              }
              remainingPendingGuids.delete(ep.guid);
              continue;
            }

            if (!extracted.found || !extracted.content) {
              // Do NOT mark as seen when transcript is missing or incomplete; track for 7-day retry
              const nextPending = upsertPendingPodcastTranscript(
                pendingTranscriptsRef.current,
                podcastId,
                ep.guid,
                Date.now()
              );
              if (nextPending !== pendingTranscriptsRef.current) {
                persistPendingTranscripts(nextPending);
              }
              remainingPendingGuids.delete(ep.guid);
              if (extracted.reason === 'incomplete') {
                totalSkippedIncomplete += 1;
              }
              totalSkippedNoTranscript += 1;
              continue;
            }

            const docTitle = buildSubscribedEpisodeDocTitle(ep);
            const deterministicKey = `${podcast.id}|${(ep.guid || ep.title || '').trim()}`;
            const deterministicHash = await sha256Hex(deterministicKey);
            if (signal.aborted || !settingsRef.current.subscribedIds.includes(podcastId)) {
              break;
            }

            if (!folderNode) {
              folderNode = onEnsureFolderRef.current(
                podcast.name,
                `folder_pod_${podcast.id}`,
                'podcast'
              );
            }
            if (!folderNode) break;

            const fixedDocId = `doc_pod_${deterministicHash.slice(0, 16)}`;
            const docId = await onImportPodcastDocRef.current({
              title: docTitle,
              content: extracted.content,
              folderId: folderNode.id,
              fixedId: fixedDocId,
              pubDateMs: hasValidEpPub ? parsedEpPubMs : undefined,
              getSiblingPubDateMs: (id) => managedRef.current[id]?.pubDateMs,
            });
            if (!docId) continue;
            if (signal.aborted || !settingsRef.current.subscribedIds.includes(podcastId)) {
              onTrashDocsRef.current([docId]);
              break;
            }

            const pubDateMs = hasValidEpPub ? parsedEpPubMs : Date.now();
            if (pubDateMs > maxImportedPubMs) {
              maxImportedPubMs = pubDateMs;
            }

            const record: ManagedPodcastEpisodeRecord = {
              docId,
              podcastId,
              folderName: podcast.name,
              episodeGuid: ep.guid,
              episodeTitle: ep.title,
              pubDateMs,
              audioUrl: ep.audioUrl,
              audioMimeType: ep.mimeType || 'audio/mpeg',
              audioDownloaded: false,
              importedAt: Date.now(),
            };

            persistManaged({
              ...managedRef.current,
              [docId]: record,
            });
            const nextSeen = addSeenPodcastGuid(seenGuidsRef.current, podcastId, ep.guid);
            persistSeenGuids(nextSeen);
            seenSet.add(ep.guid);
            if (pendingTranscriptsRef.current[podcastId]?.[ep.guid]) {
              persistPendingTranscripts(
                removePendingPodcastTranscript(pendingTranscriptsRef.current, podcastId, ep.guid)
              );
            }
            remainingPendingGuids.delete(ep.guid);

            audioQueue.push({
              docId,
              podcastId,
              podcastName: podcast.name,
              docTitle,
              audioUrl: ep.audioUrl,
              audioMimeType: ep.mimeType || 'audio/mpeg',
              durationSec: ep.durationSec || 0,
              subtitleAnchors: extracted.subtitleAnchors,
              subtitleFileName: extracted.subtitleFileName,
            });

            newlyImportedDocIds.add(docId);
            if (isPendingRetry) {
              importedPendingCount += 1;
            } else {
              importedNewCount += 1;
            }
            totalImportedTexts += 1;
          }

          if (
            settingsRef.current.subscribedIds.includes(podcastId) &&
            maxImportedPubMs > (latestPubDateRef.current[podcastId] || 0)
          ) {
            persistLatestPubDates({
              ...latestPubDateRef.current,
              [podcastId]: maxImportedPubMs,
            });
          }

          if (!settingsRef.current.subscribedIds.includes(podcastId)) {
            continue;
          }

          // Also enqueue any existing live managed docs for this podcast missing audio
          const queuedIds = new Set(audioQueue.map((q) => q.docId));
          const liveIds = new Set(docsRef.current.filter((d) => !d.deleted).map((d) => d.id));
          for (const rec of Object.values(managedRef.current)) {
            if (
              rec.podcastId === podcastId &&
              !rec.audioDownloaded &&
              rec.audioUrl &&
              liveIds.has(rec.docId) &&
              !queuedIds.has(rec.docId)
            ) {
              const docObj = docsRef.current.find((d) => d.id === rec.docId && !d.deleted);
              if (docObj) {
                audioQueue.push({
                  docId: rec.docId,
                  podcastId,
                  podcastName: podcast.name,
                  docTitle: docObj.title,
                  audioUrl: rec.audioUrl,
                  audioMimeType: rec.audioMimeType || 'audio/mpeg',
                  durationSec: 0,
                });
                queuedIds.add(rec.docId);
              }
            }
          }

          // Apply retention policy for this subscribed podcast (unless batch-refresh holds unread docs when full)
          if (!holdUnreadWhenFull && !signal.aborted && settingsRef.current.subscribedIds.includes(podcastId)) {
            const pruned = await applyRetentionForPodcast(
              podcastId,
              settingsRef.current.maxRetainCount,
              newlyImportedDocIds,
              folderNode,
              clearedCompletedIds
            );
            totalPruned += pruned;
          }
        }

        // Phase 2: Sequential background audio download queue
        let downloadedAudioCount = 0;
        let failedAudioCount = 0;
        let skippedAudioCellular = false;

        if (!signal.aborted && audioQueue.length > 0) {
          const latestNet = await getDeviceNetworkStatus();
          if (settingsRef.current.wifiOnlyAudio && !latestNet.isWifi) {
            skippedAudioCellular = true;
          } else {
            for (let i = 0; i < audioQueue.length; i++) {
              if (signal.aborted) break;
              const item = audioQueue[i];
              // Skip if unsubscribed, pruned, or deleted before its turn
              if (
                !settingsRef.current.subscribedIds.includes(item.podcastId) ||
                !managedRef.current[item.docId]
              ) {
                continue;
              }
              if (settingsRef.current.wifiOnlyAudio) {
                const stepNet = await getDeviceNetworkStatus();
                if (!stepNet.isWifi) {
                  skippedAudioCellular = true;
                  break;
                }
              }

              setDownloadingPodcastId(item.podcastId);
              setSyncStatus({
                syncing: true,
                stageText: `正在下载音频 (${i + 1}/${audioQueue.length})：${item.podcastName}`,
                completedCount: i,
                totalCount: audioQueue.length,
                lastSummary: '',
              });

              const res = await downloadAndBindAudioItem(item, signal);
              if (res.ok) {
                downloadedAudioCount += 1;
              } else if (!signal.aborted) {
                failedAudioCount += 1;
              }
            }
          }
        }

        // Record last check time when running a full subscribed sync
        if (!options?.podcastIds || options.podcastIds.length === settingsRef.current.subscribedIds.length) {
          const now = Date.now();
          persistSettings({
            ...settingsRef.current,
            lastAutoCheckAt: now,
            lastAutoCheckDateKey: getLocalDateKey(now),
          });
        }

        const summaryParts: string[] = [];
        if (signal.aborted) {
          summaryParts.push('已停止');
        }
        if (totalImportedTexts > 0) {
          summaryParts.push(`新增 ${totalImportedTexts} 期`);
        }
        if (downloadedAudioCount > 0) {
          summaryParts.push(`音频 ${downloadedAudioCount} 期`);
        }
        if (skippedAudioCellular) {
          summaryParts.push('非 Wi-Fi 待下载音频');
        }
        if (totalPruned > 0) {
          summaryParts.push(`清理 ${totalPruned} 期旧内容`);
        }
        if (failedAudioCount > 0) {
          summaryParts.push(`${failedAudioCount} 期音频失败`);
        }
        if (totalImportedTexts === 0 && downloadedAudioCount === 0 && !signal.aborted) {
          if (totalFailedFeeds === targetIds.length) {
            summaryParts.push('请求失败，请检查网络');
          } else if (totalSkippedIncomplete > 0) {
            summaryParts.push('最新文稿尚未完整，稍后重试');
          } else if (totalSkippedNoTranscript > 0) {
            summaryParts.push('最新期暂未发布文稿');
          } else {
            summaryParts.push('已是最新');
          }
        }

        const summary = summaryParts.join(' · ');
        setSyncStatus({
          syncing: false,
          stageText: '',
          completedCount: 0,
          totalCount: 0,
          lastSummary: summary,
        });

        if (!options?.isBatchRefresh && (!options?.silent || totalImportedTexts > 0 || downloadedAudioCount > 0)) {
          onToastRef.current(`播客更新：${summary}`, 1600);
        }

        return {
          imported: totalImportedTexts,
          failed: totalImportedTexts === 0 && totalFailedFeeds === targetIds.length,
          aborted: signal.aborted,
        };
      } finally {
        runningRef.current = false;
        abortRef.current = null;
        setDownloadingPodcastId(null);
        const pending = pendingTargetIdsRef.current;
        pendingTargetIdsRef.current = null;
        if (pending && pending.size > 0 && !signal.aborted) {
          void syncSubscriptions({ podcastIds: Array.from(pending), silent: true });
        }
      }
    },
    [
      applyRetentionForPodcast,
      clearCompletedForPodcast,
      downloadAndBindAudioItem,
      findFolderForPodcast,
      persistLatestPubDates,
      persistManaged,
      persistPendingTranscripts,
      persistSeenGuids,
      persistSettings,
    ]
  );

  const cancelSync = useCallback(() => {
    pendingTargetIdsRef.current = null;
    abortRef.current?.abort();
  }, []);

  const refreshPodcastBatch = useCallback(
    async (podcastId: string) => {
      if (runningRef.current) {
        onToastRef.current('抓取中');
        return;
      }

      const podcast = getCuratedPodcastById(podcastId);
      if (!podcast || !settingsRef.current.subscribedIds.includes(podcastId)) {
        return;
      }

      const net = await getDeviceNetworkStatus();
      if (!net.online) {
        onToastRef.current('无网络');
        return;
      }

      const targetFolder = findFolderForPodcast(podcast.id, podcast.name);
      const maxRetain = settingsRef.current.maxRetainCount;
      const prunedIds: string[] = [];
      let protectedCount = 0;

      if (targetFolder) {
        let nextSeen = { ...seenGuidsRef.current };
        let seenChanged = false;

        for (const doc of docsRef.current) {
          if (doc.deleted || doc.folderId !== targetFolder.id) continue;
          const rec = managedRef.current[doc.id];
          const isManagedPodDoc = Boolean(rec) || doc.id.startsWith('doc_pod_');
          if (!isManagedPodDoc) continue;
          if (isPodcastDocProtectedFromRetention(doc, activeDocIdRef.current)) {
            protectedCount += 1;
            continue;
          }

          prunedIds.push(doc.id);
          if (rec) {
            nextSeen = addSeenPodcastGuid(nextSeen, rec.podcastId || podcastId, rec.episodeGuid);
            seenChanged = true;
          }
        }

        if (prunedIds.length === 0 && maxRetain > 0 && protectedCount >= maxRetain) {
          onToastRef.current('受保护文档已占满上限，请调整保留期数', 2000);
          return;
        }

        if (prunedIds.length > 0) {
          if (seenChanged) {
            persistSeenGuids(nextSeen);
          }
          onTrashDocsRef.current(prunedIds);
        }
      }

      setRefreshingPodcastId(podcastId);
      try {
        const res = await syncSubscriptions({
          podcastIds: [podcastId],
          silent: true,
          isBatchRefresh: true,
        });

        const cleared = prunedIds.length;
        if (res.aborted) {
          onToastRef.current(cleared > 0 ? `清理 ${cleared} 期，已停止` : '已停止', 1600);
        } else if (res.failed) {
          onToastRef.current(cleared > 0 ? `清理 ${cleared} 期，拉取失败` : '拉取失败', 1600);
        } else if (res.imported > 0 && cleared > 0) {
          onToastRef.current(`清理 ${cleared} 期，新增 ${res.imported} 期`, 1600);
        } else if (res.imported > 0) {
          onToastRef.current(`新增 ${res.imported} 期`, 1600);
        } else if (cleared > 0) {
          onToastRef.current(`清理 ${cleared} 期，暂无更多`, 1600);
        } else {
          onToastRef.current('暂无', 1600);
        }
      } finally {
        setRefreshingPodcastId((prev) => (prev === podcastId ? null : prev));
      }
    },
    [findFolderForPodcast, persistSeenGuids, syncSubscriptions]
  );

  const completeAndSyncPodcastDoc = useCallback(
    (docId: string): boolean => {
      const doc = docsRef.current.find((d) => d.id === docId && !d.deleted);
      if (!doc || !doc.completedAt) return false;
      const hasActiveNotes = Array.isArray(doc.notes) && doc.notes.some((n) => !n.deleted);
      if (hasActiveNotes) return false;

      const rec = managedRef.current[docId];
      let podcastId: string | null = rec?.podcastId ?? null;
      if (!podcastId && doc.id.startsWith('doc_pod_')) {
        const matchedPod = CURATED_PODCASTS.find((p) => {
          const folder = findFolderForPodcast(p.id, p.name);
          return folder?.id === doc.folderId;
        });
        podcastId = matchedPod?.id ?? null;
      }
      if (!podcastId) return false;

      const podcast = getCuratedPodcastById(podcastId);
      if (!podcast || !settingsRef.current.subscribedIds.includes(podcastId)) return false;
      // Preserve episodes that the user moved out of the subscription folder
      const targetFolder = findFolderForPodcast(podcast.id, podcast.name);
      if (!targetFolder || doc.folderId !== targetFolder.id) return false;
      // Only must-read columns (batch refresh switch OFF) auto-delete and trigger refill
      if (settingsRef.current.batchRefreshIds.includes(podcastId)) return false;
      if (!settingsRef.current.autoClearCompleted) return false;

      if (rec) {
        const nextSeen = addSeenPodcastGuid(
          seenGuidsRef.current,
          rec.podcastId || podcastId,
          rec.episodeGuid
        );
        persistSeenGuids(nextSeen);
      }

      onTrashDocsRef.current([docId]);

      if (!runningRef.current) {
        void syncSubscriptions({ podcastIds: [podcastId], silent: true });
      }
      return true;
    },
    [findFolderForPodcast, persistSeenGuids, syncSubscriptions]
  );

  const togglePodcastSubscription = useCallback(
    (podcastId: string, enabled: boolean) => {
      const cur = settingsRef.current;
      const exists = cur.subscribedIds.includes(podcastId);
      if (enabled === exists) return;

      const nextIds = enabled
        ? [...cur.subscribedIds, podcastId]
        : cur.subscribedIds.filter((id) => id !== podcastId);
      persistSettings(
        {
          ...cur,
          subscribedIds: nextIds,
        },
        true
      );

      const podcast = getCuratedPodcastById(podcastId);
      if (!podcast) return;

      if (enabled) {
        // Ensure the podcast folder exists right away
        const folder = onEnsureFolderRef.current(
          podcast.name,
          `folder_pod_${podcast.id}`,
          'podcast'
        );
        // If the folder currently has 0 active docs, clear historical seen GUIDs & watermark so re-subscribing pulls fresh episodes
        if (folder) {
          const activeInFolder = docsRef.current.some(
            (d) => !d.deleted && d.folderId === folder.id
          );
          if (!activeInFolder) {
            if (seenGuidsRef.current[podcastId]?.length) {
              const nextSeen = { ...seenGuidsRef.current };
              delete nextSeen[podcastId];
              persistSeenGuids(nextSeen);
            }
            if (latestPubDateRef.current[podcastId]) {
              const nextLatest = { ...latestPubDateRef.current };
              delete nextLatest[podcastId];
              persistLatestPubDates(nextLatest);
            }
            if (pendingTranscriptsRef.current[podcastId]) {
              const nextPending = { ...pendingTranscriptsRef.current };
              delete nextPending[podcastId];
              persistPendingTranscripts(nextPending);
            }
          }
        }
        void syncSubscriptions({ podcastIds: [podcastId], silent: false });
      } else {
        // Cancel any queued sync for this podcast
        if (pendingTargetIdsRef.current) {
          pendingTargetIdsRef.current.delete(podcastId);
        }

        const targetFolder = findFolderForPodcast(podcast.id, podcast.name);
        let removedCount = 0;
        let keptCount = 0;

        const nextManaged: ManagedPodcastEpisodeMap = { ...managedRef.current };
        const keptGuids: string[] = [];
        const removableIds: string[] = [];
        const existingDocIds = new Set(docsRef.current.map((d) => d.id));

        if (targetFolder) {
          const { removable, kept } = classifyPodcastFolderDocsForUnsubscribe(
            podcast.id,
            targetFolder.id
          );
          removedCount = removable.length;
          keptCount = kept.length;

          for (const doc of kept) {
            const rec = nextManaged[doc.id];
            if (rec?.episodeGuid) keptGuids.push(rec.episodeGuid);
          }

          for (const doc of removable) {
            removableIds.push(doc.id);
          }
        }

        // Remove stale managed entries only for docs that are permanently gone (not in Trash)
        for (const [docId, rec] of Object.entries(nextManaged)) {
          if (rec.podcastId === podcastId && !existingDocIds.has(docId)) {
            delete nextManaged[docId];
          }
        }
        persistManaged(nextManaged);

        // Reset seen/watermark/pending state for clean future re-subscription (keeping GUIDs of protected docs)
        const nextSeen = { ...seenGuidsRef.current };
        if (keptGuids.length > 0) {
          nextSeen[podcastId] = keptGuids;
        } else {
          delete nextSeen[podcastId];
        }
        persistSeenGuids(nextSeen);

        if (latestPubDateRef.current[podcastId]) {
          const nextLatest = { ...latestPubDateRef.current };
          delete nextLatest[podcastId];
          persistLatestPubDates(nextLatest);
        }
        if (pendingTranscriptsRef.current[podcastId]) {
          const nextPending = { ...pendingTranscriptsRef.current };
          delete nextPending[podcastId];
          persistPendingTranscripts(nextPending);
        }

        if (targetFolder) {
          const trashFolderItself = keptCount === 0;
          if (onCleanupUnsubscribedFolderRef.current) {
            onCleanupUnsubscribedFolderRef.current(
              targetFolder.id,
              removableIds,
              trashFolderItself
            );
          } else if (removableIds.length > 0) {
            onTrashDocsRef.current(removableIds);
          }
        }

        if (keptCount > 0 && removedCount > 0) {
          onToastRef.current(`已退订，清理 ${removedCount} 期，留 ${keptCount} 期`, 1600);
        } else if (keptCount > 0) {
          onToastRef.current(`已退订，保留 ${keptCount} 期`, 1600);
        } else if (removedCount > 0) {
          onToastRef.current('已退订并删目录', 1600);
        } else {
          onToastRef.current('已退订', 1600);
        }
      }
    },
    [
      classifyPodcastFolderDocsForUnsubscribe,
      findFolderForPodcast,
      persistLatestPubDates,
      persistManaged,
      persistPendingTranscripts,
      persistSeenGuids,
      persistSettings,
      syncSubscriptions,
    ]
  );

  const updateFetchCount = useCallback(
    (nextFetchCount: number) => {
      const cur = settingsRef.current;
      const safeFetch = Math.max(1, Math.min(20, Math.round(nextFetchCount)));
      // Keep invariant: maxRetainCount === 0 (unlimited) || maxRetainCount >= fetchCount
      const nextRetain =
        cur.maxRetainCount > 0 && cur.maxRetainCount < safeFetch
          ? safeFetch
          : cur.maxRetainCount;
      persistSettings(
        {
          ...cur,
          fetchCount: safeFetch,
          maxRetainCount: nextRetain,
        },
        true
      );
    },
    [persistSettings]
  );

  const updateFetchRangeDays = useCallback(
    (nextDays: number) => {
      const safeDays = clampPodcastFetchRangeDays(nextDays, 7);
      persistSettings(
        {
          ...settingsRef.current,
          fetchRangeDays: safeDays,
        },
        true
      );
    },
    [persistSettings]
  );

  const updateMaxRetainCount = useCallback(
    (nextMaxRetain: number) => {
      const cur = settingsRef.current;
      const safeRetain =
        nextMaxRetain <= 0
          ? 0
          : Math.max(cur.fetchCount, Math.min(100, Math.round(nextMaxRetain)));
      persistSettings(
        {
          ...cur,
          maxRetainCount: safeRetain,
        },
        true
      );
      // Immediately enforce tighter retention for currently subscribed podcasts
      if (safeRetain > 0 && cur.subscribedIds.length > 0) {
        void (async () => {
          let prunedTotal = 0;
          for (const pid of cur.subscribedIds) {
            prunedTotal += await applyRetentionForPodcast(pid, safeRetain);
          }
          if (prunedTotal > 0) {
            onToastRef.current(`已清理 ${prunedTotal} 期旧播客`, 2600);
          }
        })();
      }
    },
    [applyRetentionForPodcast, persistSettings]
  );

  const updateWifiOnlyAudio = useCallback(
    (wifiOnly: boolean) => {
      persistSettings(
        {
          ...settingsRef.current,
          wifiOnlyAudio: wifiOnly,
        },
        true
      );
    },
    [persistSettings]
  );

  const togglePodcastBatchRefresh = useCallback(
    (podcastId: string, enabled: boolean) => {
      const cur = settingsRef.current;
      const set = new Set(cur.batchRefreshIds);
      if (enabled) {
        if (cur.subscribedIds.includes(podcastId)) {
          set.add(podcastId);
        }
      } else {
        set.delete(podcastId);
      }
      persistSettings(
        {
          ...cur,
          batchRefreshIds: Array.from(set),
        },
        true
      );
    },
    [persistSettings]
  );

  const updatePodcastAutoClearCompleted = useCallback(
    (enabled: boolean) => {
      persistSettings(
        {
          ...settingsRef.current,
          autoClearCompleted: enabled,
        },
        true
      );
    },
    [persistSettings]
  );

  const reorderPodcasts = useCallback(
    (orderedIds: string[], commit = true) => {
      const nextUpdatedAt = commit
        ? Math.max(Date.now(), (settingsRef.current.updatedAt || 0) + 1)
        : settingsRef.current.updatedAt;
      const normalized = normalizePodcastSettings({
        ...settingsRef.current,
        podcastOrder: orderedIds,
        podcastOrderCustomized: true,
        updatedAt: nextUpdatedAt,
      });
      settingsRef.current = normalized;
      setSettings(normalized);
      if (commit) {
        savePodcastSubscriptionSettings(normalized);
        onSettingsChangedRef.current?.();
      }
    },
    []
  );

  // Automatic daily + 6-hour foreground check (mirrors RSS auto-check)
  const checkAndTriggerAutoSync = useCallback(() => {
    const cur = settingsRef.current;
    if (cur.subscribedIds.length === 0) return;
    const now = Date.now();
    const todayKey = getLocalDateKey(now);
    const crossedNewDay = cur.lastAutoCheckDateKey !== todayKey;
    const cooldownElapsed = now - cur.lastAutoCheckAt >= AUTO_CHECK_COOLDOWN_MS;
    if (!crossedNewDay && !cooldownElapsed) return;
    void syncSubscriptions({ silent: true });
  }, [syncSubscriptions]);

  const purgeExpiredTrashedAudio = useCallback(async () => {
    const now = Date.now();
    const expiredDocs = docsRef.current.filter(
      (d) => d.deleted && d.deletedAt && now - d.deletedAt >= TRASH_AUDIO_MAX_AGE_MS
    );
    if (expiredDocs.length === 0) return;

    const nextManaged: ManagedPodcastEpisodeMap = { ...managedRef.current };
    let managedChanged = false;
    for (const doc of expiredDocs) {
      const rec = nextManaged[doc.id];
      const binding = await getDocAudioBinding(doc.id);
      const shouldClean = Boolean(binding?.managedByApp || rec?.audioDownloaded);
      if (!shouldClean) continue;
      await cleanupManagedAudioForDoc(doc.id, rec);
      if (rec && (rec.audioDownloaded || rec.audioUri || rec.audioSourceType)) {
        nextManaged[doc.id] = {
          ...rec,
          audioDownloaded: false,
          audioUri: undefined,
          audioSourceType: undefined,
        };
        managedChanged = true;
      }
    }
    if (managedChanged) {
      persistManaged(nextManaged);
    }
  }, [cleanupManagedAudioForDoc, persistManaged]);

  const startupCheckedRef = useRef(false);
  useEffect(() => {
    if (startupCheckedRef.current) return;
    startupCheckedRef.current = true;
    const timer = window.setTimeout(() => {
      void purgeExpiredTrashedAudio();
      checkAndTriggerAutoSync();
    }, STARTUP_CHECK_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [checkAndTriggerAutoSync, purgeExpiredTrashedAudio]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void purgeExpiredTrashedAudio();
        checkAndTriggerAutoSync();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [checkAndTriggerAutoSync, purgeExpiredTrashedAudio]);

  // Keep local audio & managed records while podcast docs are in Trash so restore recovers audio offline;
  // mark trashed episode GUIDs seen so they aren't re-imported, and purge audio only once docs are permanently gone.
  const deletedDocWatchSig = useMemo(() => {
    const existingIds = new Set<string>();
    const liveIds = new Set<string>();
    for (const d of docs) {
      existingIds.add(d.id);
      if (!d.deleted) liveIds.add(d.id);
    }
    const trashed: string[] = [];
    const purged: string[] = [];
    for (const docId of Object.keys(managedRef.current)) {
      if (!existingIds.has(docId)) purged.push(docId);
      else if (!liveIds.has(docId)) trashed.push(docId);
    }
    trashed.sort();
    purged.sort();
    return `${managedVersion}|t:${trashed.join(',')}|p:${purged.join(',')}`;
  }, [docs, managedVersion]);

  useEffect(() => {
    const existingIds = new Set<string>();
    const liveIds = new Set<string>();
    for (const d of docsRef.current) {
      existingIds.add(d.id);
      if (!d.deleted) liveIds.add(d.id);
    }
    const trashed: ManagedPodcastEpisodeRecord[] = [];
    const purged: ManagedPodcastEpisodeRecord[] = [];
    for (const rec of Object.values(managedRef.current)) {
      if (!existingIds.has(rec.docId)) {
        purged.push(rec);
      } else if (!liveIds.has(rec.docId)) {
        trashed.push(rec);
      }
    }
    if (trashed.length === 0 && purged.length === 0) return;

    // For soft-deleted (in Trash) docs: keep audio & managed record, only ensure GUID is seen
    if (trashed.length > 0) {
      let nextSeen = seenGuidsRef.current;
      let seenChanged = false;
      for (const rec of trashed) {
        if (!settingsRef.current.subscribedIds.includes(rec.podcastId)) continue;
        const list = nextSeen[rec.podcastId];
        if (!list || !list.includes(rec.episodeGuid)) {
          nextSeen = addSeenPodcastGuid(nextSeen, rec.podcastId, rec.episodeGuid);
          seenChanged = true;
        }
      }
      if (seenChanged) {
        persistSeenGuids(nextSeen);
      }
    }

    // For permanently purged (emptied from Trash) docs: free local audio & remove managed record
    if (purged.length > 0) {
      void (async () => {
        const nextManaged: ManagedPodcastEpisodeMap = { ...managedRef.current };
        let nextSeen = { ...seenGuidsRef.current };
        let changed = false;
        for (const rec of purged) {
          if (!nextManaged[rec.docId]) continue;
          nextSeen = addSeenPodcastGuid(nextSeen, rec.podcastId, rec.episodeGuid);
          await cleanupManagedAudioForDoc(rec.docId, rec);
          delete nextManaged[rec.docId];
          changed = true;
        }
        if (changed) {
          persistSeenGuids(nextSeen);
          persistManaged(nextManaged);
        }
      })();
    }
  }, [deletedDocWatchSig, cleanupManagedAudioForDoc, persistManaged, persistSeenGuids]);

  const purgeTrashedPodcastAudio = useCallback(
    async (docIds: string[]) => {
      if (docIds.length === 0) return;
      const nextManaged: ManagedPodcastEpisodeMap = { ...managedRef.current };
      let managedChanged = false;
      for (const docId of docIds) {
        const rec = nextManaged[docId];
        if (rec) {
          delete nextManaged[docId];
          managedChanged = true;
        }
        const binding = await getDocAudioBinding(docId);
        if (binding?.managedByApp || rec?.audioDownloaded) {
          await cleanupManagedAudioForDoc(docId, rec);
        }
      }
      if (managedChanged) {
        persistManaged(nextManaged);
      }
    },
    [cleanupManagedAudioForDoc, persistManaged]
  );

  // Compute live episode count per curated podcast for clean status indicators in Podcast tab
  const syncedDocCountByPodcast = useMemo(() => {
    const counts: Record<string, number> = {};
    const folderIdByPodcastId = new Map<string, string>();
    for (const p of CURATED_PODCASTS) {
      const preferredId = `folder_pod_${p.id}`;
      const folder = folders.find(
        (f) =>
          !f.deleted &&
          (f.id === preferredId || f.name.trim().toLowerCase() === p.name.trim().toLowerCase())
      );
      if (folder) folderIdByPodcastId.set(p.id, folder.id);
    }
    for (const [podcastId, folderId] of folderIdByPodcastId.entries()) {
      let c = 0;
      for (const d of docs) {
        if (!d.deleted && d.folderId === folderId) c++;
      }
      if (c > 0) counts[podcastId] = c;
    }
    return counts;
  }, [folders, docs, managedVersion]);

  // Map subscribed podcast folders to podcast IDs when per-item batch-refresh is enabled
  const podcastFolderIdToId = useMemo(() => {
    const map: Record<string, string> = {};
    const subscribedSet = new Set(settings.subscribedIds);
    const batchRefreshSet = new Set(settings.batchRefreshIds);
    if (batchRefreshSet.size === 0) return map;
    for (const p of CURATED_PODCASTS) {
      if (!subscribedSet.has(p.id) || !batchRefreshSet.has(p.id)) continue;
      const preferredId = `folder_pod_${p.id}`;
      const folder = folders.find(
        (f) =>
          !f.deleted &&
          (f.id === preferredId || f.name.trim().toLowerCase() === p.name.trim().toLowerCase())
      );
      if (folder) {
        map[folder.id] = p.id;
      }
    }
    return map;
  }, [folders, settings.subscribedIds, settings.batchRefreshIds]);

  const downloadingPodcastFolderIds = useMemo(() => {
    const activeIds = new Set<string>();
    if (downloadingPodcastId) activeIds.add(downloadingPodcastId);
    if (refreshingPodcastId) activeIds.add(refreshingPodcastId);
    if (activeIds.size === 0) return [] as string[];
    const out: string[] = [];
    for (const pid of activeIds) {
      const p = getCuratedPodcastById(pid);
      if (!p) continue;
      const preferredId = `folder_pod_${p.id}`;
      const folder = folders.find(
        (f) =>
          !f.deleted &&
          (f.id === preferredId || f.name.trim().toLowerCase() === p.name.trim().toLowerCase())
      );
      if (folder) out.push(folder.id);
    }
    return out;
  }, [folders, downloadingPodcastId, refreshingPodcastId]);

  return {
    podcastSettings: settings,
    podcastSyncStatus: syncStatus,
    syncedDocCountByPodcast,
    podcastFolderIdToId,
    refreshingPodcastId,
    downloadingPodcastFolderIds,
    getPodcastUnsubscribeImpact,
    togglePodcastSubscription,
    updatePodcastFetchRangeDays: updateFetchRangeDays,
    updatePodcastFetchCount: updateFetchCount,
    updatePodcastMaxRetainCount: updateMaxRetainCount,
    updatePodcastWifiOnlyAudio: updateWifiOnlyAudio,
    togglePodcastBatchRefresh,
    updatePodcastAutoClearCompleted,
    reorderPodcasts,
    syncPodcastsNow: (options?: { silent?: boolean }) =>
      syncSubscriptions({ silent: options?.silent ?? false }),
    refreshPodcastBatch,
    completeAndSyncPodcastDoc,
    purgeTrashedPodcastAudio,
    cancelPodcastSync: cancelSync,
    applySyncedPodcastSettings,
  };
}
