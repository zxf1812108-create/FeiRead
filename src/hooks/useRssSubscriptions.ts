import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArticleDoc, FolderCategory, FolderNode, SyncedRssSubscriptions } from '../types';
import { getDeviceNetworkStatus } from '../utils/audioPlayer';
import {
  buildRssArticleDocTitle,
  convertTraditionalToSimplified,
  extractRssArticleFullText,
  fetchRssFeedEntries,
  getLocalDateKey,
  getStartOfDaysAgoMs,
  probeCustomRssFeed,
  RssFeedEntry,
  RssFeedLang,
} from '../utils/rssCatalog';
import {
  addSeenRssGuid,
  clampRssFetchCount,
  clampRssFetchRangeDays,
  CustomRssFeed,
  getAllRssFeeds,
  getRssFeedById,
  getRssFetchCount,
  getRssFetchRangeDays,
  getRssMaxRetainCount,
  isRssDocProtectedFromRetention,
  loadManagedRssArticles,
  loadRssSubscriptionSettings,
  loadSeenRssGuids,
  ManagedRssArticleMap,
  ManagedRssArticleRecord,
  normalizeRssSettings,
  RssSubscriptionSettings,
  saveManagedRssArticles,
  saveRssSubscriptionSettings,
  saveSeenRssGuids,
} from '../utils/rssSubscriptions';
import { sha256Hex } from '../utils/textParser';

const AUTO_CHECK_COOLDOWN_MS = 6 * 60 * 60 * 1000; // 6 hours (or immediately on a new local calendar day)
const STARTUP_CHECK_DELAY_MS = 3800;

export interface RssSyncStatus {
  syncing: boolean;
  stageText: string;
  completedCount: number;
  totalCount: number;
  lastSummary: string;
}

interface UseRssSubscriptionsOptions {
  folders: FolderNode[];
  docs: ArticleDoc[];
  activeDocId: string | null;
  deferredCompletedDocIdsRef?: { current: Set<string> };
  startupReady?: boolean;
  onEnsureFolder: (
    folderName: string,
    preferredFolderId?: string,
    category?: FolderCategory
  ) => FolderNode | null;
  onImportRssDoc: (item: {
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
  onToast: (msg: string, durationMs?: number) => void;
  onSettingsChanged?: () => void;
}

export interface RssUnsubscribeImpact {
  hasFolder: boolean;
  removableCount: number;
  protectedCount: number;
  totalCount: number;
}

export function useRssSubscriptions({
  folders,
  docs,
  activeDocId,
  deferredCompletedDocIdsRef,
  startupReady = true,
  onEnsureFolder,
  onImportRssDoc,
  onTrashDocs,
  onCleanupUnsubscribedFolder,
  onToast,
  onSettingsChanged,
}: UseRssSubscriptionsOptions) {
  const [settings, setSettings] = useState<RssSubscriptionSettings>(() =>
    loadRssSubscriptionSettings()
  );
  const [syncStatus, setSyncStatus] = useState<RssSyncStatus>({
    syncing: false,
    stageText: '',
    completedCount: 0,
    totalCount: 0,
    lastSummary: '',
  });
  const [managedVersion, setManagedVersion] = useState(0);
  const [refreshingRssFeedId, setRefreshingRssFeedId] = useState<string | null>(null);
  const [downloadingRssFeedId, setDownloadingRssFeedId] = useState<string | null>(null);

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
  const onImportRssDocRef = useRef(onImportRssDoc);
  onImportRssDocRef.current = onImportRssDoc;
  const onTrashDocsRef = useRef(onTrashDocs);
  onTrashDocsRef.current = onTrashDocs;
  const onCleanupUnsubscribedFolderRef = useRef(onCleanupUnsubscribedFolder);
  onCleanupUnsubscribedFolderRef.current = onCleanupUnsubscribedFolder;
  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;
  const onSettingsChangedRef = useRef(onSettingsChanged);
  onSettingsChangedRef.current = onSettingsChanged;

  const managedRef = useRef<ManagedRssArticleMap>(loadManagedRssArticles());
  const seenGuidsRef = useRef<Record<string, string[]>>(loadSeenRssGuids());
  const runningRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const pendingTargetIdsRef = useRef<Set<string> | null>(null);

  const persistSettings = useCallback((next: RssSubscriptionSettings, markDirty = false) => {
    const stamped: RssSubscriptionSettings = markDirty
      ? {
          ...next,
          updatedAt: Math.max(Date.now(), (settingsRef.current.updatedAt || 0) + 1),
        }
      : next;
    const normalized = normalizeRssSettings(stamped);
    settingsRef.current = normalized;
    setSettings(normalized);
    saveRssSubscriptionSettings(normalized);
    if (markDirty) {
      onSettingsChangedRef.current?.();
    }
  }, []);

  const applySyncedRssSettings = useCallback((synced: SyncedRssSubscriptions) => {
    if (!synced || typeof synced.updatedAt !== 'number') return;
    const cur = settingsRef.current;
    if (synced.updatedAt <= (cur.updatedAt || 0)) return;
    const normalized = normalizeRssSettings({
      ...synced,
      lastAutoCheckAt: cur.lastAutoCheckAt,
      lastAutoCheckDateKey: cur.lastAutoCheckDateKey,
    });
    settingsRef.current = normalized;
    setSettings(normalized);
    saveRssSubscriptionSettings(normalized);
  }, []);

  const persistManaged = useCallback((next: ManagedRssArticleMap) => {
    managedRef.current = next;
    saveManagedRssArticles(next);
    setManagedVersion((v) => v + 1);
  }, []);

  const persistSeenGuids = useCallback((next: Record<string, string[]>) => {
    seenGuidsRef.current = next;
    saveSeenRssGuids(next);
  }, []);

  const findFolderForFeed = useCallback((feedId: string, feedName: string): FolderNode | undefined => {
    const preferredId = `folder_rss_${feedId}`;
    return foldersRef.current.find(
      (f) =>
        !f.deleted &&
        (f.id === preferredId || f.name.trim().toLowerCase() === feedName.trim().toLowerCase())
    );
  }, []);

  const classifyRssFolderDocsForUnsubscribe = useCallback((feedId: string, folderId: string) => {
    const removable: ArticleDoc[] = [];
    const kept: ArticleDoc[] = [];
    for (const doc of docsRef.current) {
      if (doc.deleted || doc.folderId !== folderId) continue;
      const rec = managedRef.current[doc.id];
      const isManagedRssDoc = Boolean(rec && rec.feedId === feedId) || doc.id.startsWith('doc_rss_');
      const hasActiveNotes = Array.isArray(doc.notes) && doc.notes.some((n) => !n.deleted);
      if (!isManagedRssDoc || doc.starred || hasActiveNotes) {
        kept.push(doc);
      } else {
        removable.push(doc);
      }
    }
    return { removable, kept };
  }, []);

  const getRssUnsubscribeImpact = useCallback(
    (feedId: string): RssUnsubscribeImpact => {
      const feed = getRssFeedById(feedId, settingsRef.current.customFeeds);
      if (!feed) {
        return { hasFolder: false, removableCount: 0, protectedCount: 0, totalCount: 0 };
      }
      const folder = findFolderForFeed(feed.id, feed.name);
      if (!folder) {
        return { hasFolder: false, removableCount: 0, protectedCount: 0, totalCount: 0 };
      }
      const { removable, kept } = classifyRssFolderDocsForUnsubscribe(feed.id, folder.id);
      return {
        hasFolder: true,
        removableCount: removable.length,
        protectedCount: kept.length,
        totalCount: removable.length + kept.length,
      };
    },
    [classifyRssFolderDocsForUnsubscribe, findFolderForFeed]
  );

  const cleanupRssFolderOnUnsubscribe = useCallback(
    (feedId: string, feedName: string): { removedCount: number; keptCount: number } => {
      if (pendingTargetIdsRef.current) {
        pendingTargetIdsRef.current.delete(feedId);
      }

      const targetFolder = findFolderForFeed(feedId, feedName);
      let removedCount = 0;
      let keptCount = 0;

      const nextManaged: ManagedRssArticleMap = { ...managedRef.current };
      const keptGuids: string[] = [];
      const keptDocIds = new Set<string>();
      const removableIds: string[] = [];

      if (targetFolder) {
        const { removable, kept } = classifyRssFolderDocsForUnsubscribe(feedId, targetFolder.id);
        removedCount = removable.length;
        keptCount = kept.length;

        for (const doc of kept) {
          keptDocIds.add(doc.id);
          const rec = nextManaged[doc.id];
          if (rec?.articleGuid) keptGuids.push(rec.articleGuid);
        }

        for (const doc of removable) {
          removableIds.push(doc.id);
          delete nextManaged[doc.id];
        }
      }

      for (const [docId, rec] of Object.entries(nextManaged)) {
        if (rec.feedId === feedId && !keptDocIds.has(docId)) {
          delete nextManaged[docId];
        }
      }
      persistManaged(nextManaged);

      const nextSeen = { ...seenGuidsRef.current };
      if (keptGuids.length > 0) {
        nextSeen[feedId] = keptGuids;
      } else {
        delete nextSeen[feedId];
      }
      persistSeenGuids(nextSeen);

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

      return { removedCount, keptCount };
    },
    [classifyRssFolderDocsForUnsubscribe, findFolderForFeed, persistManaged, persistSeenGuids]
  );

  const clearCompletedForFeed = useCallback(
    (feedId: string, folderNodeOverride?: FolderNode | null): Set<string> => {
      const clearedIds = new Set<string>();
      const feed = getRssFeedById(feedId, settingsRef.current.customFeeds);
      if (!feed) return clearedIds;
      const targetFolder = folderNodeOverride ?? findFolderForFeed(feed.id, feed.name);
      if (!targetFolder) return clearedIds;

      const toClear: Array<{ docId: string; rec?: ManagedRssArticleRecord }> = [];
      for (const doc of docsRef.current) {
        if (doc.deleted || doc.folderId !== targetFolder.id) continue;
        if (!doc.completedAt) continue;
        const rec = managedRef.current[doc.id];
        const belongsToFeed =
          (rec && rec.feedId === feedId) || (!rec && doc.id.startsWith('doc_rss_'));
        if (!belongsToFeed) continue;
        if (deferredRef.current?.current.has(doc.id)) continue;
        if (isRssDocProtectedFromRetention(doc, activeDocIdRef.current)) continue;
        toClear.push({ docId: doc.id, rec: rec && rec.feedId === feedId ? rec : undefined });
      }
      if (toClear.length === 0) return clearedIds;

      const nextManaged: ManagedRssArticleMap = { ...managedRef.current };
      let nextSeen = { ...seenGuidsRef.current };
      const trashedList: string[] = [];
      for (const { docId, rec } of toClear) {
        clearedIds.add(docId);
        trashedList.push(docId);
        if (rec) {
          nextSeen = addSeenRssGuid(nextSeen, feedId, rec.articleGuid);
          delete nextManaged[docId];
        }
      }
      persistSeenGuids(nextSeen);
      persistManaged(nextManaged);
      onTrashDocsRef.current(trashedList);
      return clearedIds;
    },
    [findFolderForFeed, persistManaged, persistSeenGuids]
  );

  const applyRetentionForFeed = useCallback(
    (
      feedId: string,
      maxRetainCount: number,
      newlyImportedDocIds?: Set<string>,
      folderNodeOverride?: FolderNode | null,
      excludeDocIds?: Set<string>
    ): number => {
      if (maxRetainCount <= 0) return 0;
      const feed = getRssFeedById(feedId, settingsRef.current.customFeeds);
      if (!feed) return 0;

      const targetFolder = folderNodeOverride ?? findFolderForFeed(feed.id, feed.name);
      if (!targetFolder) return 0;

      const folderDocsById = new Map<string, ArticleDoc>();
      for (const d of docsRef.current) {
        if (!d.deleted && d.folderId === targetFolder.id && !excludeDocIds?.has(d.id)) {
          folderDocsById.set(d.id, d);
        }
      }

      const eligible: Array<{
        docId: string;
        rec?: ManagedRssArticleRecord;
        sortTs: number;
      }> = [];
      const seenEligibleIds = new Set<string>();

      for (const doc of folderDocsById.values()) {
        const rec = managedRef.current[doc.id];
        const belongsToFeed =
          (rec && rec.feedId === feedId) || (!rec && doc.id.startsWith('doc_rss_'));
        if (!belongsToFeed) continue;
        if (isRssDocProtectedFromRetention(doc, activeDocIdRef.current)) continue;
        seenEligibleIds.add(doc.id);
        eligible.push({
          docId: doc.id,
          rec: rec && rec.feedId === feedId ? rec : undefined,
          sortTs: rec?.pubDateMs || rec?.importedAt || doc.createdAt || 0,
        });
      }

      // Include docs imported during the current sync cycle before React flushes docsRef.current
      if (newlyImportedDocIds && newlyImportedDocIds.size > 0) {
        for (const docId of newlyImportedDocIds) {
          if (seenEligibleIds.has(docId) || folderDocsById.has(docId)) continue;
          const rec = managedRef.current[docId];
          if (!rec || rec.feedId !== feedId) continue;
          seenEligibleIds.add(docId);
          eligible.push({
            docId,
            rec,
            sortTs: rec.pubDateMs || rec.importedAt || Date.now(),
          });
        }
      }

      if (eligible.length <= maxRetainCount) return 0;

      eligible.sort((a, b) => b.sortTs - a.sortTs);

      const toPrune = eligible.slice(maxRetainCount);
      if (toPrune.length === 0) return 0;

      const prunedIds: string[] = [];
      const nextManaged: ManagedRssArticleMap = { ...managedRef.current };
      let nextSeen = { ...seenGuidsRef.current };

      for (const { docId, rec } of toPrune) {
        prunedIds.push(docId);
        if (rec) {
          nextSeen = addSeenRssGuid(nextSeen, feedId, rec.articleGuid);
          delete nextManaged[docId];
        }
      }

      persistSeenGuids(nextSeen);
      persistManaged(nextManaged);
      onTrashDocsRef.current(prunedIds);
      return prunedIds.length;
    },
    [findFolderForFeed, persistManaged, persistSeenGuids]
  );

  const syncRssFeeds = useCallback(
    async (options?: {
      feedIds?: string[];
      lang?: RssFeedLang;
      silent?: boolean;
      isBatchRefresh?: boolean;
    }): Promise<{ imported: number; failed: boolean; aborted: boolean }> => {
      const orderIndex = new Map<string, number>();
      settingsRef.current.feedOrder.forEach((id, idx) => orderIndex.set(id, idx));

      let rawTargetIds =
        options?.feedIds && options.feedIds.length > 0
          ? options.feedIds.filter((id) => settingsRef.current.subscribedIds.includes(id))
          : [...settingsRef.current.subscribedIds];
      if (options?.lang) {
        rawTargetIds = rawTargetIds.filter((id) => {
          const feed = getRssFeedById(id, settingsRef.current.customFeeds);
          return feed?.lang === options.lang;
        });
      }
      const targetIds = [...rawTargetIds].sort(
        (a, b) => (orderIndex.get(a) ?? 999) - (orderIndex.get(b) ?? 999)
      );

      if (targetIds.length === 0) {
        if (!options?.silent) {
          const label =
            options?.lang === 'en'
              ? '请先勾选至少一个英文 RSS 订阅源'
              : options?.lang === 'zh'
                ? '请先勾选至少一个中文 RSS 订阅源'
                : '请先勾选至少一个 RSS 订阅源';
          onToastRef.current(label);
        }
        return { imported: 0, failed: false, aborted: false };
      }

      if (runningRef.current) {
        // Never queue duplicate silent auto-syncs while a sync is already in flight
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

      const syncStartedAt = Date.now();
      const syncedFeedIdsInRun = new Set<string>();
      let totalImported = 0;
      let totalPruned = 0;
      let totalFailedFeeds = 0;
      let lastFeedError = '';

      setSyncStatus({
        syncing: true,
        stageText: `正在检查 ${targetIds.length} 个 RSS 更新…`,
        completedCount: 0,
        totalCount: targetIds.length,
        lastSummary: '',
      });

      try {
        for (let fIdx = 0; fIdx < targetIds.length; fIdx++) {
          if (signal.aborted) break;
          const feedId = targetIds[fIdx];
          if (!settingsRef.current.subscribedIds.includes(feedId)) continue;
          const feed = getRssFeedById(feedId, settingsRef.current.customFeeds);
          if (!feed) continue;
          syncedFeedIdsInRun.add(feedId);
          setDownloadingRssFeedId(feedId);

          setSyncStatus((prev) => ({
            ...prev,
            syncing: true,
            stageText: `正在拉取 ${feed.name} (${fIdx + 1}/${targetIds.length})…`,
            completedCount: fIdx,
            totalCount: targetIds.length,
          }));

          const existingFolder = findFolderForFeed(feed.id, feed.name);
          const autoClearEnabled =
            feed.lang === 'en'
              ? settingsRef.current.autoClearCompletedEn
              : settingsRef.current.autoClearCompletedZh;
          const clearedCompletedIds = autoClearEnabled
            ? clearCompletedForFeed(feedId, existingFolder)
            : new Set<string>();
          if (clearedCompletedIds.size > 0) {
            totalPruned += clearedCompletedIds.size;
          }

          const feedFetchCount = getRssFetchCount(settingsRef.current, feed.lang);
          const feedMaxRetain = getRssMaxRetainCount(settingsRef.current, feed.lang);
          // All columns hold unread docs when reaching maxRetain during auto-sync (only batch refresh clears first)
          const holdUnreadWhenFull = !options?.isBatchRefresh && feedMaxRetain > 0;
          let remainingSlots = Number.POSITIVE_INFINITY;

          if (holdUnreadWhenFull && existingFolder) {
            let liveManagedCount = 0;
            for (const doc of docsRef.current) {
              if (doc.deleted || doc.folderId !== existingFolder.id) continue;
              if (clearedCompletedIds.has(doc.id)) continue;
              const isManagedRssDoc =
                Boolean(managedRef.current[doc.id]) || doc.id.startsWith('doc_rss_');
              if (isManagedRssDoc) liveManagedCount += 1;
            }
            remainingSlots = Math.max(0, feedMaxRetain - liveManagedCount);
            if (remainingSlots <= 0) {
              continue;
            }
          }

          const listRes = await fetchRssFeedEntries(feed, signal);
          if (signal.aborted || !settingsRef.current.subscribedIds.includes(feedId)) {
            continue;
          }
          if (!listRes.ok || listRes.entries.length === 0) {
            totalFailedFeeds += 1;
            if (listRes.error) {
              lastFeedError = listRes.error.slice(0, 40);
            }
            continue;
          }

          const seenSet = new Set(seenGuidsRef.current[feedId] || []);

          // Filter entries strictly by per-language configured date range (0 = unlimited).
          // Undated listing entries (pubDateMs <= 0) pass through to article-page date verification.
          const feedRangeDays = getRssFetchRangeDays(settingsRef.current, feed.lang);
          const rangeCutoffMs = getStartOfDaysAgoMs(feedRangeDays, syncStartedAt);
          const unseenEntries = listRes.entries.filter((e) => !seenSet.has(e.guid));
          const inWindowCandidates =
            feedRangeDays <= 0
              ? unseenEntries
              : unseenEntries.filter((e) => e.pubDateMs <= 0 || e.pubDateMs >= rangeCutoffMs);

          const candidates: RssFeedEntry[] = inWindowCandidates;
          let targetLimit = feedFetchCount;

          if (feedMaxRetain > 0) {
            targetLimit = Math.min(targetLimit, feedMaxRetain);
          }
          if (holdUnreadWhenFull) {
            targetLimit = Math.min(targetLimit, remainingSlots);
          }

          let importedForFeed = 0;
          let attemptedForFeed = 0;
          const newlyImportedDocIds = new Set<string>();
          const maxAttempts = Math.min(candidates.length, targetLimit + 8);
          let folderNode: FolderNode | null = existingFolder || null;

          for (const entry of candidates) {
            if (signal.aborted) break;
            if (!settingsRef.current.subscribedIds.includes(feedId)) break;
            if (importedForFeed >= targetLimit || attemptedForFeed >= maxAttempts) break;
            attemptedForFeed += 1;

            const previewTitle = entry.title ? entry.title.slice(0, 22) : feed.name;
            setSyncStatus((prev) => ({
              ...prev,
              stageText: `抓取全文：${feed.name} · ${previewTitle}`,
            }));

            const extracted = await extractRssArticleFullText(
              feed,
              entry,
              { autoConvertSimplified: settingsRef.current.autoConvertSimplified },
              signal
            );
            if (signal.aborted || !settingsRef.current.subscribedIds.includes(feedId)) {
              break;
            }

            if (!extracted.ok || !extracted.content) {
              // Only permanently mark confirmed paywalled stubs as seen; transient/short extraction failures may recover later
              if (extracted.skippedReason === 'paywall') {
                const nextSeen = addSeenRssGuid(seenGuidsRef.current, feedId, entry.guid);
                persistSeenGuids(nextSeen);
                seenSet.add(entry.guid);
              }
              continue;
            }

            // Double-check actual article pubDateMs for sites whose listing page lacked precise timestamps
            if (
              feedRangeDays > 0 &&
              extracted.pubDateMs > 0 &&
              extracted.pubDateMs < rangeCutoffMs
            ) {
              continue;
            }

            const docTitle = buildRssArticleDocTitle(extracted.title, extracted.pubDateMs);
            const deterministicKey = `${feed.id}|${(entry.guid || entry.link || extracted.title).trim()}`;
            const deterministicHash = await sha256Hex(deterministicKey);
            if (signal.aborted || !settingsRef.current.subscribedIds.includes(feedId)) {
              break;
            }

            if (!folderNode) {
              folderNode = onEnsureFolderRef.current(
                feed.name,
                `folder_rss_${feed.id}`,
                feed.lang === 'en' ? 'rss-en' : 'rss-zh'
              );
            }
            if (!folderNode) break;

            const fixedDocId = `doc_rss_${deterministicHash.slice(0, 16)}`;

            const docId = await onImportRssDocRef.current({
              title: docTitle,
              content: extracted.content,
              folderId: folderNode.id,
              fixedId: fixedDocId,
              pubDateMs: extracted.pubDateMs > 0 ? extracted.pubDateMs : undefined,
              getSiblingPubDateMs: (id) => managedRef.current[id]?.pubDateMs,
            });
            if (!docId) continue;
            if (signal.aborted || !settingsRef.current.subscribedIds.includes(feedId)) {
              onTrashDocsRef.current([docId]);
              break;
            }

            const record: ManagedRssArticleRecord = {
              docId,
              feedId,
              folderName: feed.name,
              articleGuid: entry.guid,
              articleTitle: extracted.title,
              pubDateMs: extracted.pubDateMs || Date.now(),
              importedAt: Date.now(),
            };

            persistManaged({
              ...managedRef.current,
              [docId]: record,
            });
            const nextSeen = addSeenRssGuid(seenGuidsRef.current, feedId, entry.guid);
            persistSeenGuids(nextSeen);
            seenSet.add(entry.guid);

            newlyImportedDocIds.add(docId);
            importedForFeed += 1;
            totalImported += 1;

            if (!holdUnreadWhenFull && feedMaxRetain > 0) {
              totalPruned += applyRetentionForFeed(
                feedId,
                feedMaxRetain,
                newlyImportedDocIds,
                folderNode,
                clearedCompletedIds
              );
            }
          }

          if (!holdUnreadWhenFull && !signal.aborted && settingsRef.current.subscribedIds.includes(feedId)) {
            totalPruned += applyRetentionForFeed(
              feedId,
              getRssMaxRetainCount(settingsRef.current, feed.lang),
              newlyImportedDocIds,
              folderNode,
              clearedCompletedIds
            );
          }
        }

        // Record check time when running a full subscribed sync
        if (!options?.feedIds || options.feedIds.length === settingsRef.current.subscribedIds.length) {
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
        if (totalImported > 0) {
          summaryParts.push(`新增 ${totalImported} 篇`);
        }
        if (totalPruned > 0) {
          summaryParts.push(`清理 ${totalPruned} 篇旧文`);
        }
        if (totalImported === 0 && !signal.aborted) {
          if (totalFailedFeeds === targetIds.length) {
            summaryParts.push(lastFeedError || '请求失败，请检查网络');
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

        if (!options?.isBatchRefresh && (!options?.silent || totalImported > 0)) {
          onToastRef.current(`RSS 更新：${summary}`, 1600);
        }

        return {
          imported: totalImported,
          failed: totalImported === 0 && totalFailedFeeds === targetIds.length,
          aborted: signal.aborted,
        };
      } finally {
        runningRef.current = false;
        abortRef.current = null;
        setDownloadingRssFeedId(null);
        const pending = pendingTargetIdsRef.current;
        pendingTargetIdsRef.current = null;
        if (pending && pending.size > 0 && !signal.aborted) {
          const remaining = Array.from(pending).filter((id) => !syncedFeedIdsInRun.has(id));
          if (remaining.length > 0) {
            void syncRssFeeds({ feedIds: remaining, silent: true });
          }
        }
      }
    },
    [
      applyRetentionForFeed,
      clearCompletedForFeed,
      findFolderForFeed,
      persistManaged,
      persistSeenGuids,
      persistSettings,
    ]
  );

  const refreshRssBatch = useCallback(
    async (feedId: string) => {
      if (runningRef.current) {
        onToastRef.current('抓取中');
        return;
      }

      const feed = getRssFeedById(feedId, settingsRef.current.customFeeds);
      if (!feed || !settingsRef.current.subscribedIds.includes(feedId)) {
        return;
      }

      const net = await getDeviceNetworkStatus();
      if (!net.online) {
        onToastRef.current('无网络');
        return;
      }

      const targetFolder = findFolderForFeed(feed.id, feed.name);
      const feedMaxRetain = getRssMaxRetainCount(settingsRef.current, feed.lang);
      const prunedIds: string[] = [];
      let protectedCount = 0;

      if (targetFolder) {
        const nextManaged: ManagedRssArticleMap = { ...managedRef.current };
        let nextSeen = { ...seenGuidsRef.current };

        for (const doc of docsRef.current) {
          if (doc.deleted || doc.folderId !== targetFolder.id) continue;
          const rec = nextManaged[doc.id];
          const isManagedRssDoc = Boolean(rec) || doc.id.startsWith('doc_rss_');
          if (!isManagedRssDoc) continue;

          if (isRssDocProtectedFromRetention(doc, activeDocIdRef.current)) {
            protectedCount += 1;
            continue;
          }

          prunedIds.push(doc.id);
          if (rec) {
            nextSeen = addSeenRssGuid(nextSeen, rec.feedId || feedId, rec.articleGuid);
            delete nextManaged[doc.id];
          }
        }

        if (prunedIds.length === 0 && feedMaxRetain > 0 && protectedCount >= feedMaxRetain) {
          onToastRef.current('受保护文档已占满上限，请调整保留篇数', 2000);
          return;
        }

        if (prunedIds.length > 0) {
          persistSeenGuids(nextSeen);
          persistManaged(nextManaged);
          onTrashDocsRef.current(prunedIds);
        }
      }

      setRefreshingRssFeedId(feedId);
      try {
        const res = await syncRssFeeds({
          feedIds: [feedId],
          silent: true,
          isBatchRefresh: true,
        });

        const cleared = prunedIds.length;
        if (res.aborted) {
          onToastRef.current(cleared > 0 ? `清理 ${cleared} 篇，已停止` : '已停止', 1600);
        } else if (res.failed) {
          onToastRef.current(cleared > 0 ? `清理 ${cleared} 篇，拉取失败` : '拉取失败', 1600);
        } else if (res.imported > 0 && cleared > 0) {
          onToastRef.current(`清理 ${cleared} 篇，新增 ${res.imported} 篇`, 1600);
        } else if (res.imported > 0) {
          onToastRef.current(`新增 ${res.imported} 篇`, 1600);
        } else if (cleared > 0) {
          onToastRef.current(`清理 ${cleared} 篇，暂无更多`, 1600);
        } else {
          onToastRef.current('暂无', 1600);
        }
      } finally {
        setRefreshingRssFeedId((prev) => (prev === feedId ? null : prev));
      }
    },
    [findFolderForFeed, persistManaged, persistSeenGuids, syncRssFeeds]
  );

  const completeAndSyncRssDoc = useCallback(
    (docId: string): boolean => {
      const doc = docsRef.current.find((d) => d.id === docId && !d.deleted);
      if (!doc || !doc.completedAt) return false;
      const hasActiveNotes = Array.isArray(doc.notes) && doc.notes.some((n) => !n.deleted);
      if (hasActiveNotes) return false;

      const rec = managedRef.current[docId];
      let feedId: string | null = rec?.feedId ?? null;
      if (!feedId && doc.id.startsWith('doc_rss_')) {
        const allFeeds = getAllRssFeeds(settingsRef.current.customFeeds);
        const matchedFeed = allFeeds.find((f) => {
          const folder = findFolderForFeed(f.id, f.name);
          return folder?.id === doc.folderId;
        });
        feedId = matchedFeed?.id ?? null;
      }
      if (!feedId) return false;

      const feed = getRssFeedById(feedId, settingsRef.current.customFeeds);
      if (!feed || !settingsRef.current.subscribedIds.includes(feedId)) return false;
      // Preserve articles that the user moved out of the subscription folder
      const targetFolder = findFolderForFeed(feed.id, feed.name);
      if (!targetFolder || doc.folderId !== targetFolder.id) return false;
      // Only must-read columns (batch refresh switch OFF) auto-delete and trigger refill
      if (settingsRef.current.batchRefreshIds.includes(feedId)) return false;

      const autoClearEnabled =
        feed.lang === 'en'
          ? settingsRef.current.autoClearCompletedEn
          : settingsRef.current.autoClearCompletedZh;
      if (!autoClearEnabled) return false;

      if (rec) {
        const nextSeen = addSeenRssGuid(
          seenGuidsRef.current,
          rec.feedId || feedId,
          rec.articleGuid
        );
        const nextManaged = { ...managedRef.current };
        delete nextManaged[docId];
        persistSeenGuids(nextSeen);
        persistManaged(nextManaged);
      }

      onTrashDocsRef.current([docId]);

      if (!runningRef.current) {
        void syncRssFeeds({ feedIds: [feedId], silent: true });
      }
      return true;
    },
    [findFolderForFeed, persistManaged, persistSeenGuids, syncRssFeeds]
  );

  const cancelRssSync = useCallback(() => {
    pendingTargetIdsRef.current = null;
    abortRef.current?.abort();
  }, []);

  const toggleRssSubscription = useCallback(
    (feedId: string, enabled: boolean) => {
      const cur = settingsRef.current;
      const exists = cur.subscribedIds.includes(feedId);
      if (enabled === exists) return;

      const nextIds = enabled
        ? [...cur.subscribedIds, feedId]
        : cur.subscribedIds.filter((id) => id !== feedId);
      persistSettings(
        {
          ...cur,
          subscribedIds: nextIds,
        },
        true
      );

      const feed = getRssFeedById(feedId, cur.customFeeds);
      if (!feed) return;

      if (enabled) {
        const folder = onEnsureFolderRef.current(
          feed.name,
          `folder_rss_${feed.id}`,
          feed.lang === 'en' ? 'rss-en' : 'rss-zh'
        );
        if (folder) {
          const activeInFolder = docsRef.current.some(
            (d) => !d.deleted && d.folderId === folder.id
          );
          if (!activeInFolder && seenGuidsRef.current[feedId]?.length) {
            const nextSeen = { ...seenGuidsRef.current };
            delete nextSeen[feedId];
            persistSeenGuids(nextSeen);
          }
        }
        void syncRssFeeds({ feedIds: [feedId], silent: false });
      } else {
        const { removedCount, keptCount } = cleanupRssFolderOnUnsubscribe(feed.id, feed.name);
        if (keptCount > 0 && removedCount > 0) {
          onToastRef.current(`已退订，清理 ${removedCount} 篇，留 ${keptCount} 篇`, 1600);
        } else if (keptCount > 0) {
          onToastRef.current(`已退订，保留 ${keptCount} 篇`, 1600);
        } else if (removedCount > 0) {
          onToastRef.current('已退订并删目录', 1600);
        } else {
          onToastRef.current('已退订', 1600);
        }
      }
    },
    [cleanupRssFolderOnUnsubscribe, persistSeenGuids, persistSettings, syncRssFeeds]
  );

  const addCustomRssFeed = useCallback(
    async (
      rawUrl: string,
      customName?: string,
      lang: RssFeedLang = 'zh'
    ): Promise<{ ok: boolean; error?: string }> => {
      const url = rawUrl.trim();
      if (!/^https?:\/\/\S+/i.test(url)) {
        return { ok: false, error: '请输入以 https:// 开头的有效 RSS 地址' };
      }

      const cur = settingsRef.current;
      const allExisting = getAllRssFeeds(cur.customFeeds);
      if (allExisting.some((f) => f.feedUrl.toLowerCase() === url.toLowerCase())) {
        return { ok: false, error: '该 RSS 地址已在列表中' };
      }

      const probe = await probeCustomRssFeed(url, undefined, lang);
      if (!probe.ok) {
        return { ok: false, error: probe.error || '无法解析该 RSS 地址' };
      }

      let resolvedName = (customName || '').trim() || probe.feedTitle || '自定义 RSS';
      if (!customName?.trim() && lang === 'zh' && cur.autoConvertSimplified) {
        resolvedName = convertTraditionalToSimplified(resolvedName);
      }
      resolvedName = resolvedName.slice(0, 40);

      const newId = `custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const customFeed: CustomRssFeed = {
        id: newId,
        lang,
        name: resolvedName,
        feedUrl: url,
        addedAt: Date.now(),
      };

      const nextCustomFeeds = [...cur.customFeeds, customFeed];
      const nextOrder = [...cur.feedOrder, newId];
      const nextSubscribed = [...cur.subscribedIds, newId];

      persistSettings(
        {
          ...cur,
          customFeeds: nextCustomFeeds,
          feedOrder: nextOrder,
          subscribedIds: nextSubscribed,
        },
        true
      );

      onEnsureFolderRef.current(
        resolvedName,
        `folder_rss_${newId}`,
        lang === 'en' ? 'rss-en' : 'rss-zh'
      );
      onToastRef.current('已添加，开始抓取', 2400);
      void syncRssFeeds({ feedIds: [newId], silent: false });
      return { ok: true };
    },
    [persistSettings, syncRssFeeds]
  );

  const removeCustomRssFeed = useCallback(
    (feedId: string) => {
      const cur = settingsRef.current;
      const target = cur.customFeeds.find((c) => c.id === feedId);
      if (!target) return;
      persistSettings(
        {
          ...cur,
          customFeeds: cur.customFeeds.filter((c) => c.id !== feedId),
          subscribedIds: cur.subscribedIds.filter((id) => id !== feedId),
          feedOrder: cur.feedOrder.filter((id) => id !== feedId),
        },
        true
      );
      const { removedCount, keptCount } = cleanupRssFolderOnUnsubscribe(target.id, target.name);
      if (keptCount > 0 && removedCount > 0) {
        onToastRef.current(`已移除，清理 ${removedCount} 篇，留 ${keptCount} 篇`, 1600);
      } else if (keptCount > 0) {
        onToastRef.current(`已移除，保留 ${keptCount} 篇`, 1600);
      } else if (removedCount > 0) {
        onToastRef.current('已移除并删目录', 1600);
      } else {
        onToastRef.current('已移除', 1600);
      }
    },
    [cleanupRssFolderOnUnsubscribe, persistSettings]
  );

  const updateRssMaxRetainCount = useCallback(
    (lang: RssFeedLang, nextMaxRetain: number) => {
      const cur = settingsRef.current;
      const safeRetain =
        nextMaxRetain <= 0 ? 0 : Math.max(3, Math.min(100, Math.round(nextMaxRetain)));
      const curFetchCount = getRssFetchCount(cur, lang);
      const clampedFetchCount =
        safeRetain > 0 ? Math.min(curFetchCount, safeRetain) : curFetchCount;
      persistSettings(
        {
          ...cur,
          ...(lang === 'en'
            ? { maxRetainCountEn: safeRetain, fetchCountEn: clampedFetchCount }
            : {
                maxRetainCount: safeRetain,
                maxRetainCountZh: safeRetain,
                fetchCountZh: clampedFetchCount,
              }),
        },
        true
      );
      if (safeRetain > 0 && cur.subscribedIds.length > 0) {
        let prunedTotal = 0;
        for (const fid of cur.subscribedIds) {
          const feed = getRssFeedById(fid, cur.customFeeds);
          if (!feed || feed.lang !== lang) continue;
          prunedTotal += applyRetentionForFeed(fid, safeRetain);
        }
        if (prunedTotal > 0) {
          onToastRef.current(`已清理 ${prunedTotal} 篇旧文`, 2600);
        }
      }
    },
    [applyRetentionForFeed, persistSettings]
  );

  const updateRssFetchCount = useCallback(
    (lang: RssFeedLang, nextFetchCount: number) => {
      const cur = settingsRef.current;
      const maxRetain = getRssMaxRetainCount(cur, lang);
      const safeFetchCount = clampRssFetchCount(
        nextFetchCount,
        maxRetain,
        getRssFetchCount(cur, lang)
      );
      persistSettings(
        {
          ...cur,
          ...(lang === 'en' ? { fetchCountEn: safeFetchCount } : { fetchCountZh: safeFetchCount }),
        },
        true
      );
    },
    [persistSettings]
  );

  const updateRssFetchRangeDays = useCallback(
    (lang: RssFeedLang, nextDays: number) => {
      const cur = settingsRef.current;
      const safeDays = clampRssFetchRangeDays(nextDays, 3);
      persistSettings(
        {
          ...cur,
          ...(lang === 'en' ? { fetchRangeDaysEn: safeDays } : { fetchRangeDaysZh: safeDays }),
        },
        true
      );
    },
    [persistSettings]
  );

  const updateRssAutoConvertSimplified = useCallback(
    (enabled: boolean) => {
      persistSettings(
        {
          ...settingsRef.current,
          autoConvertSimplified: enabled,
        },
        true
      );
    },
    [persistSettings]
  );

  const toggleRssBatchRefresh = useCallback(
    (feedId: string, enabled: boolean) => {
      const cur = settingsRef.current;
      const set = new Set(cur.batchRefreshIds);
      if (enabled) {
        if (cur.subscribedIds.includes(feedId)) {
          set.add(feedId);
        }
      } else {
        set.delete(feedId);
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

  const updateRssAutoClearCompleted = useCallback(
    (lang: RssFeedLang, enabled: boolean) => {
      persistSettings(
        {
          ...settingsRef.current,
          ...(lang === 'en'
            ? { autoClearCompletedEn: enabled }
            : { autoClearCompletedZh: enabled }),
        },
        true
      );
    },
    [persistSettings]
  );

  const reorderRssFeeds = useCallback((orderedIds: string[], commit = true) => {
    const nextUpdatedAt = commit
      ? Math.max(Date.now(), (settingsRef.current.updatedAt || 0) + 1)
      : settingsRef.current.updatedAt;
    const normalized = normalizeRssSettings({
      ...settingsRef.current,
      feedOrder: orderedIds,
      updatedAt: nextUpdatedAt,
    });
    settingsRef.current = normalized;
    setSettings(normalized);
    if (commit) {
      saveRssSubscriptionSettings(normalized);
      onSettingsChangedRef.current?.();
    }
  }, []);

  // Automatic daily + 6-hour foreground check
  const checkAndTriggerAutoSync = useCallback(() => {
    if (runningRef.current) return;
    const cur = settingsRef.current;
    if (cur.subscribedIds.length === 0) return;
    const now = Date.now();
    const todayKey = getLocalDateKey(now);
    const crossedNewDay = cur.lastAutoCheckDateKey !== todayKey;
    const cooldownElapsed = now - cur.lastAutoCheckAt >= AUTO_CHECK_COOLDOWN_MS;
    if (!crossedNewDay && !cooldownElapsed) return;
    void syncRssFeeds({ silent: true });
  }, [syncRssFeeds]);

  const startupCheckedRef = useRef(false);
  useEffect(() => {
    if (!startupReady || startupCheckedRef.current) return;
    startupCheckedRef.current = true;
    const timer = window.setTimeout(() => {
      checkAndTriggerAutoSync();
    }, STARTUP_CHECK_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [startupReady, checkAndTriggerAutoSync]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkAndTriggerAutoSync();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [checkAndTriggerAutoSync]);

  // Watch manual user deletions -> mark articleGuid seen so it won't be re-imported
  const deletedDocWatchSig = useMemo(() => {
    const liveIds = new Set(docs.filter((d) => !d.deleted).map((d) => d.id));
    const missing: string[] = [];
    for (const docId of Object.keys(managedRef.current)) {
      if (!liveIds.has(docId)) missing.push(docId);
    }
    missing.sort();
    return `${managedVersion}|${missing.join(',')}`;
  }, [docs, managedVersion]);

  useEffect(() => {
    const liveIds = new Set(docsRef.current.filter((d) => !d.deleted).map((d) => d.id));
    const orphaned: ManagedRssArticleRecord[] = [];
    for (const rec of Object.values(managedRef.current)) {
      if (!liveIds.has(rec.docId)) orphaned.push(rec);
    }
    if (orphaned.length === 0) return;

    const nextManaged: ManagedRssArticleMap = { ...managedRef.current };
    let nextSeen = { ...seenGuidsRef.current };
    let changed = false;
    for (const rec of orphaned) {
      if (!nextManaged[rec.docId]) continue;
      nextSeen = addSeenRssGuid(nextSeen, rec.feedId, rec.articleGuid);
      delete nextManaged[rec.docId];
      changed = true;
    }
    if (changed) {
      persistSeenGuids(nextSeen);
      persistManaged(nextManaged);
    }
  }, [deletedDocWatchSig, persistManaged, persistSeenGuids]);

  // Live article count per RSS feed for status display in Settings
  const syncedDocCountByRss = useMemo(() => {
    const counts: Record<string, number> = {};
    const allFeeds = getAllRssFeeds(settings.customFeeds);
    const folderIdByFeedId = new Map<string, string>();
    for (const feed of allFeeds) {
      const preferredId = `folder_rss_${feed.id}`;
      const folder = folders.find(
        (f) =>
          !f.deleted &&
          (f.id === preferredId || f.name.trim().toLowerCase() === feed.name.trim().toLowerCase())
      );
      if (folder) folderIdByFeedId.set(feed.id, folder.id);
    }
    for (const [feedId, folderId] of folderIdByFeedId.entries()) {
      let c = 0;
      for (const d of docs) {
        if (!d.deleted && d.folderId === folderId) c++;
      }
      if (c > 0) counts[feedId] = c;
    }
    return counts;
  }, [folders, docs, settings.customFeeds, managedVersion]);

  // Map RSS folders to feed IDs (subscribed for "换一批" action; all RSS folders for RSS doc recognition)
  const { rssFolderIdToFeedId, allRssFolderIds } = useMemo(() => {
    const subscribedMap: Record<string, string> = {};
    const allIds = new Set<string>();
    const subscribedSet = new Set(settings.subscribedIds);
    const batchRefreshSet = new Set(settings.batchRefreshIds);
    const allFeeds = getAllRssFeeds(settings.customFeeds);

    for (const f of folders) {
      if (!f.deleted && f.id.startsWith('folder_rss_')) {
        allIds.add(f.id);
      }
    }

    for (const feed of allFeeds) {
      const preferredId = `folder_rss_${feed.id}`;
      const folder = folders.find(
        (f) =>
          !f.deleted &&
          (f.id === preferredId || f.name.trim().toLowerCase() === feed.name.trim().toLowerCase())
      );
      if (folder) {
        allIds.add(folder.id);
        if (subscribedSet.has(feed.id) && batchRefreshSet.has(feed.id)) {
          subscribedMap[folder.id] = feed.id;
        }
      }
    }

    return { rssFolderIdToFeedId: subscribedMap, allRssFolderIds: allIds };
  }, [
    folders,
    settings.subscribedIds,
    settings.customFeeds,
    settings.batchRefreshIds,
  ]);

  const downloadingRssFolderIds = useMemo(() => {
    const activeIds = new Set<string>();
    if (downloadingRssFeedId) activeIds.add(downloadingRssFeedId);
    if (refreshingRssFeedId) activeIds.add(refreshingRssFeedId);
    if (activeIds.size === 0) return [] as string[];
    const out: string[] = [];
    for (const fid of activeIds) {
      const feed = getRssFeedById(fid, settings.customFeeds);
      if (!feed) continue;
      const preferredId = `folder_rss_${feed.id}`;
      const folder = folders.find(
        (f) =>
          !f.deleted &&
          (f.id === preferredId || f.name.trim().toLowerCase() === feed.name.trim().toLowerCase())
      );
      if (folder) out.push(folder.id);
    }
    return out;
  }, [folders, settings.customFeeds, downloadingRssFeedId, refreshingRssFeedId]);

  return {
    rssSettings: settings,
    rssSyncStatus: syncStatus,
    syncedDocCountByRss,
    rssFolderIdToFeedId,
    allRssFolderIds,
    refreshingRssFeedId,
    downloadingRssFolderIds,
    getRssUnsubscribeImpact,
    toggleRssSubscription,
    addCustomRssFeed,
    removeCustomRssFeed,
    updateRssMaxRetainCount,
    updateRssFetchCount,
    updateRssFetchRangeDays,
    updateRssAutoConvertSimplified,
    toggleRssBatchRefresh,
    updateRssAutoClearCompleted,
    reorderRssFeeds,
    syncRssNow: async (options?: { silent?: boolean; lang?: RssFeedLang }): Promise<void> => {
      await syncRssFeeds({ silent: options?.silent ?? false, lang: options?.lang });
    },
    refreshRssBatch,
    completeAndSyncRssDoc,
    cancelRssSync,
    applySyncedRssSettings,
  };
}
