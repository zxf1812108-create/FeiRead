import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookA,
  Check,
  Contrast,
  Copy,
  Eye,
  EyeOff,
  FileCode2,
  FileText,
  Folder,
  Loader2,
  Minus,
  Moon,
  Music2,
  Plus,
  RefreshCw,
  RotateCcw,
  Square,
  Sun,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { LocalBackupSection } from './LocalBackupSection';
import { TtsSettingsSection } from './TtsSettingsSection';
import { PlaybackHighlightStyle, TtsConfig } from '../utils/ttsService';
import {
  ApplyRestoreResult,
  LocalBackupSnapshotMeta,
  ParsedLocalBackupPreview,
  RestoreStrategy,
} from '../utils/localBackup';
import {
  ArticleDoc,
  FolderNode,
  MdictDictionarySummary,
  ReaderKeepScreenOnMinutes,
  WebDavConfig,
  WhistleSensitivity,
} from '../types';
import { stripDictExt } from '../utils/mdictStorage';
import { getDocAudioBinding } from '../utils/audioStorage';
import {
  AppThemeMode,
  getEffectiveCloudSyncMaxSizeKb,
  MAX_CLOUD_SYNC_MAX_SIZE_KB,
  MAX_DOC_FONT_SIZE,
  MIN_DOC_FONT_SIZE,
  normalizeCloudSyncMaxSizeKb,
  READER_KEEP_SCREEN_ON_OPTIONS,
} from '../utils/storage';
import { getItemDeletedAt } from '../utils/trash';
import {
  DEFAULT_JIANGUOYUN_URL,
  normalizeWebDavBaseUrl,
  probeRemoteManifestPassword,
  testWebDavConnection,
} from '../utils/webdavSync';
import {
  validateNewEncryptionPasswordInput,
  verifyEncryptionPassword,
} from '../utils/secureSecret';
import { LanWebDavKeepAliveStatus } from '../utils/lanWebdav';
import { formatMicErrorMessage, WhistleDetector } from '../utils/whistleDetector';
import { CuratedPodcastInfo } from '../utils/podcastCatalog';
import {
  getOrderedCuratedPodcasts,
  PODCAST_FETCH_COUNT_OPTIONS,
  PODCAST_FETCH_RANGE_DAYS_OPTIONS,
  PODCAST_MAX_RETAIN_OPTIONS,
  PodcastSubscriptionSettings,
} from '../utils/podcastSubscriptions';
import { PodcastSyncStatus, PodcastUnsubscribeImpact } from '../hooks/usePodcastSubscriptions';
import { RssFeedLang, RssFeedSource } from '../utils/rssCatalog';
import {
  getOrderedRssFeeds,
  RSS_FETCH_RANGE_DAYS_OPTIONS,
  RSS_MAX_FETCH_OPTIONS,
  RSS_MAX_RETAIN_OPTIONS,
  RssSubscriptionSettings,
} from '../utils/rssSubscriptions';
import { RssSyncStatus, RssUnsubscribeImpact } from '../hooks/useRssSubscriptions';

const CLOUD_SYNC_SIZE_PRESETS_KB: Array<{ kb: number; label: string }> = [
  { kb: 0, label: '关闭' },
  { kb: 200, label: '200 KB' },
  { kb: 500, label: '500 KB' },
  { kb: 1024, label: '1 MB' },
  { kb: 2048, label: '2 MB' },
];

type SettingsTabId = 'fetch' | 'control' | 'security' | 'tools' | 'trash';
type FetchSubTabId = 'podcast' | 'rss-zh' | 'rss-en';

const SETTINGS_TABS: Array<{ id: SettingsTabId; label: string }> = [
  { id: 'fetch', label: '抓取' },
  { id: 'control', label: '控制' },
  { id: 'security', label: '安全' },
  { id: 'tools', label: '工具' },
  { id: 'trash', label: '回收' },
];

const FETCH_SUB_TABS: Array<{ id: FetchSubTabId; label: string }> = [
  { id: 'podcast', label: '播客' },
  { id: 'rss-en', label: '英文 RSS' },
  { id: 'rss-zh', label: '中文 RSS' },
];

interface SyncModalProps {
  themeMode: AppThemeMode;
  onChangeThemeMode: (mode: AppThemeMode) => void;
  fontSize: number;
  onChangeFontSize: (nextSize: number) => void;
  autoHyphenate: boolean;
  onToggleAutoHyphenate: () => void;
  showWhistleButton: boolean;
  onToggleShowWhistleButton: () => void;
  whistleSensitivity: WhistleSensitivity;
  onChangeWhistleSensitivity: (sensitivity: WhistleSensitivity) => void;
  keepScreenOnMinutes: ReaderKeepScreenOnMinutes;
  onChangeKeepScreenOnMinutes: (minutes: ReaderKeepScreenOnMinutes) => void;
  playbackHighlightStyle: PlaybackHighlightStyle;
  onChangePlaybackHighlightStyle: (style: PlaybackHighlightStyle) => void;
  config: WebDavConfig;
  storageFolderPath: string;
  onChangeStorageFolder: () => void;
  lanRunning: boolean;
  lanUrl: string;
  lanLoading: boolean;
  onToggleLan: (next: boolean) => void;
  onCopyLanUrl: (url: string) => void;
  lanWebDavRunning: boolean;
  lanWebDavUrl: string;
  lanWebDavIpUrl: string;
  lanWebDavMdnsActive: boolean;
  lanWebDavLoading: boolean;
  lanWebDavSupported: boolean;
  lanWebDavKeepAlive: LanWebDavKeepAliveStatus;
  onToggleLanWebDav: (next: boolean) => void;
  onCopyLanWebDavText: (text: string, toastMsg: string) => void;
  onRequestLanWebDavBatteryUnrestricted: () => void;
  ttsConfig: TtsConfig;
  onChangeTtsConfig: (next: TtsConfig) => void;
  onPreviewTts: (cfg: TtsConfig) => void;
  isTtsPreviewPlaying: boolean;
  onStopTtsPreview: () => void;
  dictionaries: MdictDictionarySummary[];
  activeDictId: string | null;
  onImportDictFiles: (files: FileList) => Promise<void>;
  onAttachDictCss: (dictId: string, file: File) => Promise<void>;
  onSelectDict: (id: string) => void;
  onReorderDicts: (orderedIds: string[], commit?: boolean) => void;
  onDeleteDict: (id: string) => Promise<void>;
  folders: FolderNode[];
  docs: ArticleDoc[];
  onOpenTrashTab?: () => void;
  onRestoreFolder: (folderId: string) => void;
  onRestoreDoc: (docId: string) => void;
  onEmptyTrash: () => void;
  hasEncryptionPassword: boolean;
  onSaveEncryptionPassword: (options: {
    currentPassword?: string;
    newPassword: string;
    forceOverwrite?: boolean;
    rebuildCloudManifest?: boolean;
    draftWebDavConfig?: WebDavConfig;
  }) => Promise<{
    ok: boolean;
    changed: boolean;
    previousPassword?: string;
    rebuiltCloudManifest?: boolean;
    error?: string;
  }>;
  onClearEncryptionPassword: (options: {
    currentPassword?: string;
    force?: boolean;
    rebuildCloudManifest?: boolean;
    draftWebDavConfig?: WebDavConfig;
  }) => Promise<{ ok: boolean; message: string }>;
  onSaveConfig: (
    next: WebDavConfig,
    syncOptions?: {
      previousEncryptionPassword?: string;
      rebuiltCloudManifest?: boolean;
      passwordMode?: 'setup' | 'change' | 'reset';
    }
  ) => void;
  podcastSettings: PodcastSubscriptionSettings;
  podcastSyncStatus: PodcastSyncStatus;
  syncedDocCountByPodcast: Record<string, number>;
  getPodcastUnsubscribeImpact: (podcastId: string) => PodcastUnsubscribeImpact;
  onTogglePodcast: (podcastId: string, enabled: boolean) => void;
  onChangePodcastFetchRangeDays: (days: number) => void;
  onChangePodcastFetchCount: (count: number) => void;
  onChangePodcastMaxRetainCount: (count: number) => void;
  onChangePodcastWifiOnly: (wifiOnly: boolean) => void;
  onTogglePodcastBatchRefresh: (podcastId: string, enabled: boolean) => void;
  onChangePodcastAutoClearCompleted: (enabled: boolean) => void;
  onReorderPodcasts: (orderedIds: string[], commit?: boolean) => void;
  onSyncPodcastsNow: () => void;
  onCancelPodcastSync: () => void;
  rssSettings: RssSubscriptionSettings;
  rssSyncStatus: RssSyncStatus;
  syncedDocCountByRss: Record<string, number>;
  getRssUnsubscribeImpact: (feedId: string) => RssUnsubscribeImpact;
  onToggleRss: (feedId: string, enabled: boolean) => void;
  onAddCustomRss: (
    url: string,
    name?: string,
    lang?: RssFeedLang
  ) => Promise<{ ok: boolean; error?: string }>;
  onRemoveCustomRss: (feedId: string) => void;
  onChangeRssMaxRetainCount: (lang: RssFeedLang, count: number) => void;
  onChangeRssFetchCount: (lang: RssFeedLang, count: number) => void;
  onChangeRssFetchRangeDays: (lang: RssFeedLang, days: number) => void;
  onChangeRssAutoConvertSimplified: (enabled: boolean) => void;
  onToggleRssBatchRefresh: (feedId: string, enabled: boolean) => void;
  onChangeRssAutoClearCompleted: (lang: RssFeedLang, enabled: boolean) => void;
  onReorderRssFeeds: (orderedIds: string[], commit?: boolean) => void;
  onSyncRssNow: (lang?: RssFeedLang) => void;
  onCancelRssSync: () => void;
  onListLocalBackups: () => Promise<LocalBackupSnapshotMeta[]>;
  onExportLocalBackup: (includeImages: boolean) => Promise<{ ok: boolean; message: string }>;
  onReadLocalBackupSnapshotBytes: (meta: LocalBackupSnapshotMeta) => Promise<Uint8Array | null>;
  onDeleteLocalBackupSnapshot: (meta: LocalBackupSnapshotMeta) => Promise<boolean>;
  onApplyLocalBackupRestore: (
    parsed: ParsedLocalBackupPreview,
    strategy: RestoreStrategy
  ) => Promise<ApplyRestoreResult>;
  onClose: () => void;
}

export const SyncModal: React.FC<SyncModalProps> = ({
  themeMode,
  onChangeThemeMode,
  fontSize,
  onChangeFontSize,
  autoHyphenate,
  onToggleAutoHyphenate,
  showWhistleButton,
  onToggleShowWhistleButton,
  whistleSensitivity,
  onChangeWhistleSensitivity,
  keepScreenOnMinutes,
  onChangeKeepScreenOnMinutes,
  playbackHighlightStyle,
  onChangePlaybackHighlightStyle,
  config,
  storageFolderPath,
  onChangeStorageFolder,
  lanRunning,
  lanUrl,
  lanLoading,
  onToggleLan,
  onCopyLanUrl,
  lanWebDavRunning,
  lanWebDavUrl,
  lanWebDavIpUrl,
  lanWebDavMdnsActive,
  lanWebDavLoading,
  lanWebDavSupported,
  lanWebDavKeepAlive,
  onToggleLanWebDav,
  onCopyLanWebDavText,
  onRequestLanWebDavBatteryUnrestricted,
  ttsConfig,
  onChangeTtsConfig,
  onPreviewTts,
  isTtsPreviewPlaying,
  onStopTtsPreview,
  dictionaries,
  activeDictId,
  onImportDictFiles,
  onAttachDictCss,
  onSelectDict,
  onReorderDicts,
  onDeleteDict,
  folders,
  docs,
  onOpenTrashTab,
  onRestoreFolder,
  onRestoreDoc,
  onEmptyTrash,
  hasEncryptionPassword,
  onSaveEncryptionPassword,
  onClearEncryptionPassword,
  onSaveConfig,
  podcastSettings,
  podcastSyncStatus,
  syncedDocCountByPodcast,
  getPodcastUnsubscribeImpact,
  onTogglePodcast,
  onChangePodcastFetchRangeDays,
  onChangePodcastFetchCount,
  onChangePodcastMaxRetainCount,
  onChangePodcastWifiOnly,
  onTogglePodcastBatchRefresh,
  onChangePodcastAutoClearCompleted,
  onReorderPodcasts,
  onSyncPodcastsNow,
  onCancelPodcastSync,
  rssSettings,
  rssSyncStatus,
  syncedDocCountByRss,
  getRssUnsubscribeImpact,
  onToggleRss,
  onAddCustomRss,
  onRemoveCustomRss,
  onChangeRssMaxRetainCount,
  onChangeRssFetchCount,
  onChangeRssFetchRangeDays,
  onChangeRssAutoConvertSimplified,
  onToggleRssBatchRefresh,
  onChangeRssAutoClearCompleted,
  onReorderRssFeeds,
  onSyncRssNow,
  onCancelRssSync,
  onListLocalBackups,
  onExportLocalBackup,
  onReadLocalBackupSnapshotBytes,
  onDeleteLocalBackupSnapshot,
  onApplyLocalBackupRestore,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTabId>('fetch');
  const [fetchSubTab, setFetchSubTab] = useState<FetchSubTabId>('podcast');
  const [confirmEmptyTrash, setConfirmEmptyTrash] = useState(false);
  const [trashAudioBytes, setTrashAudioBytes] = useState(0);
  const [pendingUnsubscribeConfirm, setPendingUnsubscribeConfirm] = useState<{
    kind: 'podcast' | 'rss' | 'remove-custom-rss';
    id: string;
    name: string;
    removableCount: number;
    protectedCount: number;
  } | null>(null);

  const [baseUrl, setBaseUrl] = useState(config.baseUrl || DEFAULT_JIANGUOYUN_URL);
  const [username, setUsername] = useState(config.username || '');
  const [password, setPassword] = useState(config.password || '');
  const [cloudSyncMaxSizeKb, setCloudSyncMaxSizeKb] = useState<number>(() =>
    getEffectiveCloudSyncMaxSizeKb(config)
  );
  const [cloudSyncSizeInput, setCloudSyncSizeInput] = useState<string>(() =>
    String(getEffectiveCloudSyncMaxSizeKb(config))
  );

  const deletedDocIdsSig = useMemo(
    () =>
      docs
        .filter((d) => d.deleted)
        .map((d) => d.id)
        .sort()
        .join(','),
    [docs]
  );

  useEffect(() => {
    if (activeTab !== 'trash') return;
    const ids = deletedDocIdsSig ? deletedDocIdsSig.split(',') : [];
    if (ids.length === 0) {
      setTrashAudioBytes(0);
      return;
    }
    let cancelled = false;
    void (async () => {
      let total = 0;
      for (const id of ids) {
        const binding = await getDocAudioBinding(id);
        if (binding?.managedByApp && binding.fileSize > 0) {
          total += binding.fileSize;
        }
      }
      if (!cancelled) {
        setTrashAudioBytes(total);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeTab, deletedDocIdsSig]);

  // Write-only encryption password fields (never pre-filled or displayed in plaintext)
  const [encEditMode, setEncEditMode] = useState<'none' | 'change' | 'reset' | 'clear'>('none');
  const [currentEncPassword, setCurrentEncPassword] = useState('');
  const [newEncPassword, setNewEncPassword] = useState('');
  const [confirmEncPassword, setConfirmEncPassword] = useState('');
  const [showEncPassword, setShowEncPassword] = useState(false);
  const [savingSecurity, setSavingSecurity] = useState(false);
  const [confirmForceClear, setConfirmForceClear] = useState(false);
  const [clearingEncPassword, setClearingEncPassword] = useState(false);
  const [encFeedbackMsg, setEncFeedbackMsg] = useState<{ ok: boolean; message: string } | null>(
    null
  );
  const [cloudIndexConflict, setCloudIndexConflict] = useState<{
    kind: 'save' | 'clear';
    mode: 'setup' | 'reset' | 'clear';
    message: string;
  } | null>(null);
  const currentEncInputRef = useRef<HTMLInputElement>(null);
  const newEncInputRef = useRef<HTMLInputElement>(null);

  const scrollInputIntoView = (el: HTMLInputElement | null) => {
    if (!el) return;
    window.setTimeout(() => {
      try {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } catch {
        // ignore
      }
    }, 260);
  };

  const [showAppPassword, setShowAppPassword] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [testingConn, setTestingConn] = useState(false);
  const [testConnResult, setTestConnResult] = useState<{ ok: boolean; message: string } | null>(
    null
  );

  const dictFileInputRef = useRef<HTMLInputElement>(null);
  const dictCssInputRef = useRef<HTMLInputElement>(null);
  const pendingCssDictIdRef = useRef<string | null>(null);
  const [dictImporting, setDictImporting] = useState(false);
  const [busyDictId, setBusyDictId] = useState<string | null>(null);
  const [dictErrorMsg, setDictErrorMsg] = useState<string | null>(null);
  const [draggingDictId, setDraggingDictId] = useState<string | null>(null);
  const dictListRef = useRef<HTMLDivElement>(null);
  const dictRowRefs = useRef<Map<string, HTMLDivElement | null>>(new Map());
  const dictionariesRef = useRef<MdictDictionarySummary[]>(dictionaries);
  dictionariesRef.current = dictionaries;
  const suppressDictClickRef = useRef(false);

  const orderedPodcasts = useMemo(
    () => getOrderedCuratedPodcasts(podcastSettings.podcastOrder),
    [podcastSettings.podcastOrder]
  );
  const [draggingPodcastId, setDraggingPodcastId] = useState<string | null>(null);
  const podcastRowRefs = useRef<Map<string, HTMLDivElement | null>>(new Map());
  const orderedPodcastsRef = useRef<CuratedPodcastInfo[]>(orderedPodcasts);
  orderedPodcastsRef.current = orderedPodcasts;
  const suppressPodcastClickRef = useRef(false);

  const activeRssLang: RssFeedLang = fetchSubTab === 'rss-en' ? 'en' : 'zh';
  const orderedAllRssFeeds = useMemo(
    () => getOrderedRssFeeds(rssSettings),
    [rssSettings.feedOrder, rssSettings.customFeeds]
  );
  const orderedRssFeeds = useMemo(
    () => orderedAllRssFeeds.filter((f) => f.lang === activeRssLang),
    [orderedAllRssFeeds, activeRssLang]
  );
  const subscribedVisibleRssCount = useMemo(
    () => orderedRssFeeds.filter((f) => rssSettings.subscribedIds.includes(f.id)).length,
    [orderedRssFeeds, rssSettings.subscribedIds]
  );
  const [draggingRssId, setDraggingRssId] = useState<string | null>(null);
  const rssRowRefs = useRef<Map<string, HTMLDivElement | null>>(new Map());
  const orderedRssFeedsRef = useRef<RssFeedSource[]>(orderedRssFeeds);
  orderedRssFeedsRef.current = orderedRssFeeds;
  const orderedAllRssFeedsRef = useRef<RssFeedSource[]>(orderedAllRssFeeds);
  orderedAllRssFeedsRef.current = orderedAllRssFeeds;
  const suppressRssClickRef = useRef(false);
  const listDragCleanupRef = useRef<(() => void) | null>(null);
  const suppressRowClickTimerRef = useRef<number | null>(null);
  const [customRssUrl, setCustomRssUrl] = useState('');
  const [customRssName, setCustomRssName] = useState('');
  const [addingCustomRss, setAddingCustomRss] = useState(false);
  const [customRssError, setCustomRssError] = useState<string | null>(null);

  useEffect(() => {
    listDragCleanupRef.current?.();
  }, [activeTab, fetchSubTab]);

  useEffect(() => {
    return () => {
      listDragCleanupRef.current?.();
      listDragCleanupRef.current = null;
      if (suppressRowClickTimerRef.current !== null) {
        window.clearTimeout(suppressRowClickTimerRef.current);
        suppressRowClickTimerRef.current = null;
      }
    };
  }, []);

  const startListRowDrag = (
    e: React.PointerEvent<HTMLElement>,
    options: {
      itemId: string;
      ignoreButtonTarget?: boolean;
      getOrderedIds: () => string[];
      mapCommittedOrder?: (visibleOrder: string[]) => string[];
      rowRefs: React.RefObject<Map<string, HTMLDivElement | null>>;
      getScrollContainer?: () => HTMLElement | null;
      suppressClickRef: React.RefObject<boolean>;
      setDraggingId: React.Dispatch<React.SetStateAction<string | null>>;
      onReorder: (orderedIds: string[], commit?: boolean) => void;
    }
  ) => {
    const initialOrder = options.getOrderedIds();
    if (initialOrder.length <= 1) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (
      options.ignoreButtonTarget &&
      e.target instanceof Element &&
      e.target.closest('button')
    ) {
      return;
    }

    listDragCleanupRef.current?.();
    if (suppressRowClickTimerRef.current !== null) {
      window.clearTimeout(suppressRowClickTimerRef.current);
      suppressRowClickTimerRef.current = null;
    }
    options.suppressClickRef.current = false;

    const pointerId = e.pointerId;
    const isTouch = e.pointerType === 'touch';
    const startX = e.clientX;
    const startY = e.clientY;
    const rowTarget = e.currentTarget as HTMLElement;
    const scrollParent =
      options.getScrollContainer?.() ??
      ((rowTarget.closest('.overflow-y-auto') as HTMLElement | null) || null);

    let finished = false;
    let dragging = false;
    let orderChanged = false;
    let committed = false;
    let currentClientY = startY;
    let latestIds = options.mapCommittedOrder
      ? options.mapCommittedOrder(initialOrder)
      : initialOrder;
    let longPressTimer: number | null = null;
    let autoScrollRafId: number | null = null;
    let scrollLocked = false;
    let prevScrollTouchAction = '';
    let prevRowTouchAction = '';

    const clearLongPressTimer = () => {
      if (longPressTimer !== null) {
        window.clearTimeout(longPressTimer);
        longPressTimer = null;
      }
    };

    const stopAutoScroll = () => {
      if (autoScrollRafId !== null) {
        window.cancelAnimationFrame(autoScrollRafId);
        autoScrollRafId = null;
      }
    };

    const lockTouchScroll = () => {
      if (scrollLocked) return;
      scrollLocked = true;
      if (scrollParent) {
        prevScrollTouchAction = scrollParent.style.touchAction;
        scrollParent.style.touchAction = 'none';
      }
      prevRowTouchAction = rowTarget.style.touchAction;
      rowTarget.style.touchAction = 'none';
    };

    const unlockTouchScroll = () => {
      if (!scrollLocked) return;
      scrollLocked = false;
      if (scrollParent) {
        scrollParent.style.touchAction = prevScrollTouchAction;
      }
      rowTarget.style.touchAction = prevRowTouchAction;
    };

    const reorderAtY = (clientY: number) => {
      const currentOrder = options.getOrderedIds();
      const fromIdx = currentOrder.indexOf(options.itemId);
      if (fromIdx === -1) return;

      let toIdx = 0;
      for (let i = 0; i < currentOrder.length; i++) {
        const otherId = currentOrder[i];
        if (otherId === options.itemId) continue;
        const rowEl = options.rowRefs.current.get(otherId);
        if (!rowEl) continue;
        const rect = rowEl.getBoundingClientRect();
        const midY = rect.top + rect.height / 2;
        if (clientY > midY) {
          toIdx++;
        }
      }

      if (toIdx !== fromIdx) {
        const nextVisible = [...currentOrder];
        nextVisible.splice(fromIdx, 1);
        nextVisible.splice(toIdx, 0, options.itemId);
        const mapped = options.mapCommittedOrder
          ? options.mapCommittedOrder(nextVisible)
          : nextVisible;
        latestIds = mapped;
        orderChanged = true;
        options.onReorder(mapped, false);
      }
    };

    const tickAutoScroll = () => {
      if (!dragging || finished) {
        autoScrollRafId = null;
        return;
      }
      if (scrollParent) {
        const listRect = scrollParent.getBoundingClientRect();
        const edgeZone = Math.min(44, Math.max(24, listRect.height * 0.22));
        const maxScrollTop = scrollParent.scrollHeight - scrollParent.clientHeight;
        let delta = 0;
        if (currentClientY < listRect.top + edgeZone && scrollParent.scrollTop > 0) {
          const ratio = Math.min(1, Math.max(0, (listRect.top + edgeZone - currentClientY) / edgeZone));
          delta = -(3 + ratio * 7);
        } else if (
          currentClientY > listRect.bottom - edgeZone &&
          scrollParent.scrollTop < maxScrollTop
        ) {
          const ratio = Math.min(
            1,
            Math.max(0, (currentClientY - (listRect.bottom - edgeZone)) / edgeZone)
          );
          delta = 3 + ratio * 7;
        }
        if (delta !== 0) {
          const prevTop = scrollParent.scrollTop;
          scrollParent.scrollTop = Math.max(0, Math.min(maxScrollTop, prevTop + delta));
          if (scrollParent.scrollTop !== prevTop) {
            reorderAtY(currentClientY);
          }
        }
      }
      autoScrollRafId = window.requestAnimationFrame(tickAutoScroll);
    };

    const activateDrag = () => {
      if (finished || dragging) return;
      clearLongPressTimer();
      dragging = true;
      options.suppressClickRef.current = true;
      options.setDraggingId(options.itemId);
      lockTouchScroll();
      if (isTouch) {
        try {
          navigator.vibrate?.(10);
        } catch {
          // ignore
        }
      }
      autoScrollRafId = window.requestAnimationFrame(tickAutoScroll);
    };

    const finalize = (fromUserRelease: boolean) => {
      if (finished) return;
      finished = true;
      clearLongPressTimer();
      stopAutoScroll();
      unlockTouchScroll();
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerEnd);
      window.removeEventListener('pointercancel', onPointerEnd);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('touchcancel', onTouchEnd);
      scrollParent?.removeEventListener('scroll', onParentScroll);
      if (listDragCleanupRef.current === cleanupAbort) {
        listDragCleanupRef.current = null;
      }

      if (dragging) {
        options.setDraggingId(null);
        if (orderChanged && !committed) {
          committed = true;
          options.onReorder(latestIds, true);
        }
        if (fromUserRelease) {
          if (suppressRowClickTimerRef.current !== null) {
            window.clearTimeout(suppressRowClickTimerRef.current);
          }
          suppressRowClickTimerRef.current = window.setTimeout(() => {
            suppressRowClickTimerRef.current = null;
            options.suppressClickRef.current = false;
          }, 140);
        } else {
          options.suppressClickRef.current = false;
        }
      }
    };

    const cleanupAbort = () => finalize(false);

    const onParentScroll = () => {
      if (!dragging) {
        finalize(false);
      }
    };

    const onPointerMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      currentClientY = moveEvent.clientY;
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;

      if (!dragging) {
        if (isTouch) {
          if (Math.hypot(dx, dy) >= 8) {
            finalize(false);
          }
          return;
        }
        if (Math.abs(dy) >= 5 || Math.hypot(dx, dy) >= 8) {
          activateDrag();
        } else {
          return;
        }
      }

      if (moveEvent.cancelable) {
        moveEvent.preventDefault();
      }
      reorderAtY(moveEvent.clientY);
    };

    const onTouchMove = (touchEvent: TouchEvent) => {
      const touch = touchEvent.touches[0];
      if (!dragging) {
        if (touch && Math.hypot(touch.clientX - startX, touch.clientY - startY) >= 8) {
          finalize(false);
        }
        return;
      }
      if (touchEvent.cancelable) {
        touchEvent.preventDefault();
      }
      if (touch) {
        currentClientY = touch.clientY;
        reorderAtY(touch.clientY);
      }
    };

    const onPointerEnd = (endEvent: PointerEvent) => {
      if (endEvent.pointerId !== pointerId) return;
      // On touch, Android WebView may fire a stray pointercancel while the finger is still down;
      // keep the drag alive via touchmove until physical touchend/touchcancel arrives.
      if (endEvent.type === 'pointercancel' && isTouch && dragging) {
        return;
      }
      finalize(true);
    };

    const onTouchEnd = (touchEvent: TouchEvent) => {
      if (touchEvent.type === 'touchcancel' || touchEvent.touches.length === 0) {
        finalize(true);
      }
    };

    if (isTouch) {
      longPressTimer = window.setTimeout(() => {
        longPressTimer = null;
        activateDrag();
      }, 340);
    }

    listDragCleanupRef.current = cleanupAbort;
    window.addEventListener('pointermove', onPointerMove, { passive: false });
    window.addEventListener('pointerup', onPointerEnd);
    window.addEventListener('pointercancel', onPointerEnd);
    if (isTouch) {
      window.addEventListener('touchmove', onTouchMove, { passive: false });
      window.addEventListener('touchend', onTouchEnd);
      window.addEventListener('touchcancel', onTouchEnd);
    }
    scrollParent?.addEventListener('scroll', onParentScroll, { passive: true });
  };

  const handlePodcastRowPointerDown = (
    e: React.PointerEvent<HTMLElement>,
    podcastId: string
  ) => {
    startListRowDrag(e, {
      itemId: podcastId,
      getOrderedIds: () => orderedPodcastsRef.current.map((p) => p.id),
      rowRefs: podcastRowRefs,
      suppressClickRef: suppressPodcastClickRef,
      setDraggingId: setDraggingPodcastId,
      onReorder: onReorderPodcasts,
    });
  };

  const handleRssRowPointerDown = (
    e: React.PointerEvent<HTMLElement>,
    feedId: string
  ) => {
    startListRowDrag(e, {
      itemId: feedId,
      ignoreButtonTarget: true,
      getOrderedIds: () => orderedRssFeedsRef.current.map((f) => f.id),
      mapCommittedOrder: (reorderedVisibleIds) => {
        const visibleSet = new Set(reorderedVisibleIds);
        let cursor = 0;
        return orderedAllRssFeedsRef.current.map((f) => {
          if (visibleSet.has(f.id)) {
            const replacement = reorderedVisibleIds[cursor];
            cursor += 1;
            return replacement ?? f.id;
          }
          return f.id;
        });
      },
      rowRefs: rssRowRefs,
      suppressClickRef: suppressRssClickRef,
      setDraggingId: setDraggingRssId,
      onReorder: onReorderRssFeeds,
    });
  };

  const handleAddCustomRssClick = async () => {
    if (addingCustomRss) return;
    const trimmedUrl = customRssUrl.trim();
    if (!trimmedUrl) {
      setCustomRssError('请输入 RSS 订阅地址');
      return;
    }
    setCustomRssError(null);
    setAddingCustomRss(true);
    try {
      const res = await onAddCustomRss(
        trimmedUrl,
        customRssName.trim() || undefined,
        activeRssLang
      );
      if (!res.ok) {
        setCustomRssError(res.error || '添加失败');
      } else {
        setCustomRssUrl('');
        setCustomRssName('');
        setCustomRssError(null);
      }
    } catch (err) {
      setCustomRssError(err instanceof Error ? err.message : '添加失败');
    } finally {
      setAddingCustomRss(false);
    }
  };

  const handleDictRowPointerDown = (
    e: React.PointerEvent<HTMLElement>,
    dictId: string
  ) => {
    startListRowDrag(e, {
      itemId: dictId,
      ignoreButtonTarget: true,
      getOrderedIds: () => dictionariesRef.current.map((d) => d.id),
      rowRefs: dictRowRefs,
      getScrollContainer: () => dictListRef.current,
      suppressClickRef: suppressDictClickRef,
      setDraggingId: setDraggingDictId,
      onReorder: onReorderDicts,
    });
  };

  const testDetectorRef = useRef<WhistleDetector | null>(null);
  const [whistleTesting, setWhistleTesting] = useState(false);
  const [whistleTestBusy, setWhistleTestBusy] = useState(false);
  const [whistleTestResult, setWhistleTestResult] = useState<{
    count: number;
    frequencyHz: number;
  } | null>(null);
  const [whistleTestError, setWhistleTestError] = useState<string | null>(null);

  useEffect(() => {
    if (testDetectorRef.current) {
      testDetectorRef.current.setSensitivity(whistleSensitivity);
    }
  }, [whistleSensitivity]);

  // Stop whistle microphone test when leaving the Control tab
  useEffect(() => {
    if (activeTab !== 'control' && testDetectorRef.current) {
      testDetectorRef.current.stop();
      testDetectorRef.current = null;
      setWhistleTesting(false);
    }
    if (activeTab !== 'trash' && confirmEmptyTrash) {
      setConfirmEmptyTrash(false);
    }
    if (activeTab !== 'fetch' && pendingUnsubscribeConfirm) {
      setPendingUnsubscribeConfirm(null);
    }
  }, [activeTab, confirmEmptyTrash, pendingUnsubscribeConfirm]);

  useEffect(() => {
    if (!pendingUnsubscribeConfirm) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setPendingUnsubscribeConfirm(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [pendingUnsubscribeConfirm]);

  const handleRequestPodcastToggle = (podcast: CuratedPodcastInfo, nextChecked: boolean) => {
    if (nextChecked) {
      onTogglePodcast(podcast.id, true);
      return;
    }
    const impact = getPodcastUnsubscribeImpact(podcast.id);
    if (impact.totalCount <= 0) {
      onTogglePodcast(podcast.id, false);
      return;
    }
    setPendingUnsubscribeConfirm({
      kind: 'podcast',
      id: podcast.id,
      name: podcast.name,
      removableCount: impact.removableCount,
      protectedCount: impact.protectedCount,
    });
  };

  const handleRequestRssToggle = (feed: RssFeedSource, nextChecked: boolean) => {
    if (nextChecked) {
      onToggleRss(feed.id, true);
      return;
    }
    const impact = getRssUnsubscribeImpact(feed.id);
    if (impact.totalCount <= 0) {
      onToggleRss(feed.id, false);
      return;
    }
    setPendingUnsubscribeConfirm({
      kind: 'rss',
      id: feed.id,
      name: feed.name,
      removableCount: impact.removableCount,
      protectedCount: impact.protectedCount,
    });
  };

  const handleRequestRemoveCustomRss = (feed: RssFeedSource) => {
    const impact = getRssUnsubscribeImpact(feed.id);
    if (impact.totalCount <= 0) {
      onRemoveCustomRss(feed.id);
      return;
    }
    setPendingUnsubscribeConfirm({
      kind: 'remove-custom-rss',
      id: feed.id,
      name: feed.name,
      removableCount: impact.removableCount,
      protectedCount: impact.protectedCount,
    });
  };

  const handleConfirmPendingUnsubscribe = () => {
    if (!pendingUnsubscribeConfirm) return;
    const target = pendingUnsubscribeConfirm;
    setPendingUnsubscribeConfirm(null);
    if (target.kind === 'podcast') {
      onTogglePodcast(target.id, false);
    } else if (target.kind === 'rss') {
      onToggleRss(target.id, false);
    } else {
      onRemoveCustomRss(target.id);
    }
  };

  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden' && testDetectorRef.current) {
        testDetectorRef.current.stop();
        testDetectorRef.current = null;
        setWhistleTesting(false);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      if (testDetectorRef.current) {
        testDetectorRef.current.stop();
        testDetectorRef.current = null;
      }
    };
  }, []);

  const handleToggleWhistleTest = async () => {
    if (whistleTestBusy) return;
    if (whistleTesting) {
      testDetectorRef.current?.stop();
      testDetectorRef.current = null;
      setWhistleTesting(false);
      return;
    }

    setWhistleTestError(null);
    setWhistleTestResult(null);
    setWhistleTestBusy(true);

    const detector = new WhistleDetector({
      sensitivity: whistleSensitivity,
      onWhistle: (evt) => {
        setWhistleTestResult((prev) => ({
          count: (prev?.count ?? 0) + 1,
          frequencyHz: evt.frequencyHz,
        }));
      },
      onError: (msg) => {
        setWhistleTestError(msg);
      },
    });
    testDetectorRef.current = detector;

    try {
      await detector.start();
      if (testDetectorRef.current === detector) {
        setWhistleTesting(true);
      } else {
        detector.stop();
      }
    } catch (err) {
      if (testDetectorRef.current === detector) {
        testDetectorRef.current = null;
      }
      setWhistleTesting(false);
      setWhistleTestError(formatMicErrorMessage(err));
    } finally {
      setWhistleTestBusy(false);
    }
  };

  const handleDictFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setDictErrorMsg(null);
    setDictImporting(true);
    try {
      await onImportDictFiles(files);
    } catch (err) {
      setDictErrorMsg(err instanceof Error ? err.message : '导入词典失败');
    } finally {
      setDictImporting(false);
      e.target.value = '';
    }
  };

  const handleDictCssFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetId = pendingCssDictIdRef.current;
    pendingCssDictIdRef.current = null;
    e.target.value = '';
    if (!file || !targetId) return;

    setDictErrorMsg(null);
    setBusyDictId(targetId);
    try {
      await onAttachDictCss(targetId, file);
    } catch (err) {
      setDictErrorMsg(err instanceof Error ? err.message : '导入样式文件失败');
    } finally {
      setBusyDictId(null);
    }
  };

  // Clear any residual long-press text selection when opening from the toolbar button
  useEffect(() => {
    const clearSel = () => {
      try {
        window.getSelection()?.removeAllRanges();
      } catch {
        // ignore
      }
    };
    clearSel();
    const rafId = window.requestAnimationFrame(clearSel);
    const t1 = window.setTimeout(clearSel, 120);
    const t2 = window.setTimeout(clearSel, 260);
    window.addEventListener('pointerup', clearSel, { once: true });
    window.addEventListener('touchend', clearSel, { once: true });
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.removeEventListener('pointerup', clearSel);
      window.removeEventListener('touchend', clearSel);
    };
  }, []);

  // Trash derived lists
  const deletedFolders = useMemo(
    () =>
      folders
        .filter((f) => f.deleted)
        .sort((a, b) => getItemDeletedAt(b) - getItemDeletedAt(a)),
    [folders]
  );

  const deletedFolderIdSet = useMemo(
    () => new Set(deletedFolders.map((f) => f.id)),
    [deletedFolders]
  );

  const folderNameMap = useMemo(
    () => new Map(folders.map((f) => [f.id, f.name])),
    [folders]
  );

  const deletedDocs = useMemo(
    () =>
      docs
        .filter((d) => d.deleted)
        .sort((a, b) => getItemDeletedAt(b) - getItemDeletedAt(a)),
    [docs]
  );

  const { docsByDeletedFolder, standaloneDeletedDocs } = useMemo(() => {
    const grouped = new Map<string, ArticleDoc[]>();
    const standalone: ArticleDoc[] = [];

    for (const doc of deletedDocs) {
      const parentDeletedFolderId =
        doc.deletedByFolderId && deletedFolderIdSet.has(doc.deletedByFolderId)
          ? doc.deletedByFolderId
          : doc.folderId && deletedFolderIdSet.has(doc.folderId)
            ? doc.folderId
            : null;

      if (parentDeletedFolderId) {
        const list = grouped.get(parentDeletedFolderId) || [];
        list.push(doc);
        grouped.set(parentDeletedFolderId, list);
      } else {
        standalone.push(doc);
      }
    }

    return { docsByDeletedFolder: grouped, standaloneDeletedDocs: standalone };
  }, [deletedDocs, deletedFolderIdSet]);

  const hasTrashItems = deletedFolders.length > 0 || deletedDocs.length > 0;

  const { encryptedDocCount, lockedLocalEncryptedCount } = useMemo(() => {
    let total = 0;
    let locked = 0;
    for (const d of docs) {
      if (d.deleted || !d.encrypted) continue;
      total += 1;
      if (!d.content && d.syncStatus !== 'remote-only') {
        locked += 1;
      }
    }
    return { encryptedDocCount: total, lockedLocalEncryptedCount: locked };
  }, [docs]);

  const hasPendingEncPasswordInput = useMemo(() => {
    if (!hasEncryptionPassword) {
      return Boolean(newEncPassword || confirmEncPassword);
    }
    if (encEditMode === 'change') {
      return Boolean(currentEncPassword || newEncPassword || confirmEncPassword);
    }
    if (encEditMode === 'reset') {
      return Boolean(newEncPassword || confirmEncPassword);
    }
    return false;
  }, [
    hasEncryptionPassword,
    encEditMode,
    currentEncPassword,
    newEncPassword,
    confirmEncPassword,
  ]);

  const hasUnsavedSecurityChanges = useMemo(() => {
    const initialMaxKb = getEffectiveCloudSyncMaxSizeKb(config);
    return (
      normalizeWebDavBaseUrl(baseUrl || DEFAULT_JIANGUOYUN_URL) !==
        normalizeWebDavBaseUrl(config.baseUrl || DEFAULT_JIANGUOYUN_URL) ||
      username.trim() !== (config.username || '').trim() ||
      password.trim() !== (config.password || '').trim() ||
      cloudSyncMaxSizeKb !== initialMaxKb ||
      hasPendingEncPasswordInput
    );
  }, [
    baseUrl,
    username,
    password,
    cloudSyncMaxSizeKb,
    hasPendingEncPasswordInput,
    config,
  ]);

  const buildDraftWebDavConfig = (): WebDavConfig => {
    const normalizedUrl = normalizeWebDavBaseUrl(baseUrl || DEFAULT_JIANGUOYUN_URL);
    const normalizedMaxKb = normalizeCloudSyncMaxSizeKb(cloudSyncMaxSizeKb);
    const trimmedUser = username.trim();
    const trimmedPass = password.trim();
    return {
      ...config,
      provider: 'jianguoyun',
      baseUrl: normalizedUrl,
      username: trimmedUser,
      password: trimmedPass,
      encryptionPassword: '',
      cloudSyncMaxSizeKb: normalizedMaxKb,
      syncShortDocsViaCloud: normalizedMaxKb > 0,
      enabled: Boolean(trimmedUser && trimmedPass),
    };
  };

  const resetEncFormState = () => {
    setEncEditMode('none');
    setCurrentEncPassword('');
    setNewEncPassword('');
    setConfirmEncPassword('');
    setConfirmForceClear(false);
    setCloudIndexConflict(null);
    setErrorMsg(null);
  };

  const handleTestConnection = async () => {
    if (testingConn) return;
    if (!username.trim() || !password.trim()) {
      setTestConnResult({ ok: false, message: '请先填写坚果云账号和应用密码' });
      return;
    }
    setTestingConn(true);
    setTestConnResult(null);
    try {
      const testCfg = buildDraftWebDavConfig();
      const candidatePwd =
        !hasEncryptionPassword || encEditMode === 'change' || encEditMode === 'reset'
          ? newEncPassword.trim()
          : '';
      const res = await testWebDavConnection(testCfg, {
        candidateEncryptionPassword: candidatePwd || undefined,
      });
      setTestConnResult(res);
    } catch (err) {
      setTestConnResult({
        ok: false,
        message: err instanceof Error && err.message ? err.message : '连接检测失败，请检查网络',
      });
    } finally {
      setTestingConn(false);
    }
  };

  const commitSecuritySave = async (options?: { rebuildCloudManifest?: boolean }) => {
    if (savingSecurity || clearingEncPassword) return;
    setErrorMsg(null);
    setEncFeedbackMsg(null);

    const draftCfg = buildDraftWebDavConfig();
    const hasWebDavCreds = Boolean(draftCfg.username && draftCfg.password);

    let encPasswordChanged = false;
    let previousEncryptionPassword: string | undefined;
    let rebuiltCloudManifest = false;
    let passwordMode: 'setup' | 'change' | 'reset' | undefined;

    if (hasPendingEncPasswordInput) {
      const requiresCurrent = hasEncryptionPassword && encEditMode === 'change';
      const isResetMode = hasEncryptionPassword && encEditMode === 'reset';
      passwordMode = !hasEncryptionPassword ? 'setup' : isResetMode ? 'reset' : 'change';

      if (requiresCurrent && !currentEncPassword.trim()) {
        setActiveTab('security');
        setErrorMsg('请输入当前加密密码');
        return;
      }
      const pwdErr = validateNewEncryptionPasswordInput(newEncPassword);
      if (pwdErr) {
        setActiveTab('security');
        setErrorMsg(pwdErr);
        return;
      }
      if (newEncPassword !== confirmEncPassword) {
        setActiveTab('security');
        setErrorMsg('两次输入的加密密码不一致');
        return;
      }
      if (requiresCurrent && currentEncPassword.trim() === newEncPassword) {
        setActiveTab('security');
        setErrorMsg('新密码与当前密码相同，无需修改');
        return;
      }

      setSavingSecurity(true);
      try {
        // For first-time setup or reset when WebDAV is configured: probe remote _manifest.json first.
        // If remote index matches the entered password -> merge safely without destroying cloud data.
        // If remote index fails to decrypt -> ask user once inline before overwriting/rebuilding cloud index.
        if (
          !options?.rebuildCloudManifest &&
          hasWebDavCreds &&
          (passwordMode === 'setup' || passwordMode === 'reset')
        ) {
          const probe = await probeRemoteManifestPassword(draftCfg, newEncPassword);
          if (probe.status === 'wrong-password') {
            setActiveTab('security');
            setCloudIndexConflict({
              kind: 'save',
              mode: passwordMode,
              message:
                passwordMode === 'setup'
                  ? '云端已有加密索引，但输入的密码无法解密。若是换机同步原有数据，请返回修改为原云端密码；若要启用全新密码，可确认直接重建云端索引（不会删除 The Daily 与 inbox 原文）。'
                  : '云端已有旧加密索引，但输入的密码无法解密。若想恢复原云端数据，请返回改填原密码；若已忘记旧密码，可确认用新密码直接重建云端索引（不会删除 The Daily 与 inbox 原文）。',
            });
            return;
          }
        }

        const res = await onSaveEncryptionPassword({
          currentPassword: requiresCurrent ? currentEncPassword : undefined,
          newPassword: newEncPassword,
          forceOverwrite: isResetMode,
          rebuildCloudManifest: Boolean(options?.rebuildCloudManifest),
          draftWebDavConfig: hasWebDavCreds ? draftCfg : undefined,
        });
        if (!res.ok) {
          setActiveTab('security');
          setErrorMsg(res.error || '加密密码保存失败');
          return;
        }
        encPasswordChanged = Boolean(res.changed);
        previousEncryptionPassword = res.previousPassword;
        rebuiltCloudManifest = Boolean(res.rebuiltCloudManifest);
        setCloudIndexConflict(null);
      } finally {
        setSavingSecurity(false);
      }
    }

    const endpointChanged =
      normalizeWebDavBaseUrl(config.baseUrl || DEFAULT_JIANGUOYUN_URL) !== draftCfg.baseUrl ||
      (config.username || '').trim() !== draftCfg.username;
    const shouldResetManifestEtag = endpointChanged || encPasswordChanged || rebuiltCloudManifest;

    const initialMaxKb = getEffectiveCloudSyncMaxSizeKb(config);
    const syncedSettingChanged = initialMaxKb !== draftCfg.cloudSyncMaxSizeKb;

    onSaveConfig(
      {
        ...draftCfg,
        lastManifestEtag: shouldResetManifestEtag ? undefined : config.lastManifestEtag,
        lastAutoManifestEtag: shouldResetManifestEtag ? undefined : config.lastAutoManifestEtag,
        settingsUpdatedAt: syncedSettingChanged ? Date.now() : (config.settingsUpdatedAt || 0),
      },
      passwordMode
        ? {
            previousEncryptionPassword,
            rebuiltCloudManifest,
            passwordMode,
          }
        : undefined
    );
    onClose();
  };

  const handleClearEncPasswordAction = async (options?: {
    force?: boolean;
    rebuildCloudManifest?: boolean;
  }) => {
    if (clearingEncPassword || savingSecurity) return;
    setErrorMsg(null);
    setEncFeedbackMsg(null);
    const isForce = Boolean(options?.force);
    const draftCfg = buildDraftWebDavConfig();
    const hasWebDavCreds = Boolean(draftCfg.username && draftCfg.password);

    if (!isForce) {
      if (!currentEncPassword.trim()) {
        setErrorMsg('请输入当前加密密码，或使用下方「忘记密码，强制关闭」');
        return;
      }
      const verified = await verifyEncryptionPassword(currentEncPassword);
      if (!verified) {
        setErrorMsg('当前加密密码不正确');
        return;
      }
      if (hasWebDavCreds && !options?.rebuildCloudManifest) {
        setClearingEncPassword(true);
        try {
          const probe = await probeRemoteManifestPassword(draftCfg, currentEncPassword.trim());
          if (probe.status === 'wrong-password') {
            setCloudIndexConflict({
              kind: 'clear',
              mode: 'clear',
              message:
                '当前密码验证通过，但云端旧目录索引曾由其他密码加密，无法自动解密转换。是否清除本机密码并清理旧云端索引、重建为明文（不会删除 The Daily 与 inbox 原文）？',
            });
            return;
          }
        } finally {
          setClearingEncPassword(false);
        }
      }
    }

    setClearingEncPassword(true);
    try {
      const res = await onClearEncryptionPassword({
        currentPassword: isForce ? undefined : currentEncPassword,
        force: isForce,
        rebuildCloudManifest: Boolean(options?.rebuildCloudManifest),
        draftWebDavConfig: hasWebDavCreds ? draftCfg : undefined,
      });
      if (!res.ok) {
        setErrorMsg(res.message || '清除加密密码失败');
        return;
      }
      resetEncFormState();
      setTestConnResult(null);
      setEncFeedbackMsg({ ok: true, message: res.message });
    } catch (err) {
      setErrorMsg(err instanceof Error && err.message ? err.message : '清除加密密码失败');
    } finally {
      setClearingEncPassword(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (encEditMode === 'clear') {
      if (currentEncPassword.trim()) {
        await handleClearEncPasswordAction({ force: false });
      } else {
        setConfirmForceClear(true);
      }
      return;
    }
    await commitSecuritySave();
  };

  const formatLastSyncedLabel = (ts?: number): string => {
    if (!ts) return '尚未同步';
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return '刚刚';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
    const d = new Date(ts);
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(
      d.getMinutes()
    ).padStart(2, '0')}`;
  };

  const themeOptions: Array<{
    id: AppThemeMode;
    label: string;
    Icon: React.FC<{ className?: string; strokeWidth?: number }>;
  }> = [
    { id: 'light', label: '浅色', Icon: Sun },
    { id: 'dark', label: '深色', Icon: Moon },
    { id: 'eink', label: '墨水屏', Icon: Contrast },
  ];

  const handleSelectTab = (tabId: SettingsTabId) => {
    setActiveTab(tabId);
    if (tabId === 'trash') {
      onOpenTrashTab?.();
    }
  };

  const showSaveFooter = activeTab === 'security' || hasUnsavedSecurityChanges;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/20 dark:bg-black/45 eink:bg-transparent p-4"
      onClick={onClose}
      onContextMenu={(e) => e.preventDefault()}
    >
      <form
        onSubmit={handleSave}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[390px] h-[min(86vh,580px)] flex flex-col bg-[var(--fei-bg-surface)] border-[1.5px] border-[var(--fei-modal-border)] rounded-2xl shadow-xl eink:shadow-none overflow-hidden text-[var(--fei-text-primary)]"
      >
        {/* Pinned Header + 5-Tab Bar */}
        <div className="px-4 pt-3.5 pb-3 border-b border-[var(--fei-border)] space-y-2.5 shrink-0 select-none">
          <div className="flex items-center justify-between px-0.5">
            <h2 className="text-[14px] font-medium text-[var(--fei-text-primary)]">
              设置
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭设置"
              className="w-7 h-7 -mr-1 inline-flex items-center justify-center rounded-lg text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div
            role="tablist"
            aria-label="设置分类"
            className="rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] p-1 grid grid-cols-5 gap-0.5"
          >
            {SETTINGS_TABS.map((tab) => {
              const isSelected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => handleSelectTab(tab.id)}
                  className={`h-8 rounded-lg text-[12.5px] border transition-colors cursor-pointer select-none whitespace-nowrap ${
                    isSelected
                      ? 'bg-[var(--fei-bg-surface)] dark:bg-[var(--fei-bg-selected)] eink:bg-[var(--fei-bg-selected)] border-[var(--fei-border)] dark:border-[var(--fei-border-strong)] eink:border-[var(--fei-border-strong)] text-[var(--fei-text-primary)] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.06)] dark:shadow-none eink:shadow-none'
                      : 'border-transparent text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Scrollable Tab Content */}
        <div
          className={`flex-1 min-h-0 overflow-y-auto px-4 pt-4 space-y-4 ${
            activeTab === 'security' ? 'pb-16' : 'pb-4'
          }`}
        >
          {/* 标签 1：控制（颜色模式、声控翻页、字体设置、本地文档目录） */}
          {activeTab === 'control' && (
            <>
              <section className="space-y-2">
                <h3 className="px-0.5 text-[13.5px] font-medium text-[var(--fei-text-primary)]">
                  颜色模式
                </h3>

                <div
                  role="radiogroup"
                  aria-label="颜色模式"
                  className="rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] p-1 grid grid-cols-3 gap-1"
                >
                  {themeOptions.map(({ id, label, Icon }) => {
                    const isSelected = themeMode === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        onClick={() => onChangeThemeMode(id)}
                        className={`h-8 rounded-lg inline-flex items-center justify-center gap-1.5 text-[12.5px] border transition-colors cursor-pointer select-none ${
                          isSelected
                            ? 'bg-[var(--fei-bg-surface)] dark:bg-[var(--fei-bg-selected)] eink:bg-[var(--fei-bg-selected)] border-[var(--fei-border)] dark:border-[var(--fei-border-strong)] eink:border-[var(--fei-border-strong)] text-[var(--fei-text-primary)] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.06)] dark:shadow-none eink:shadow-none'
                            : 'border-transparent text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)]'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5 shrink-0" strokeWidth={1.8} />
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>
              </section>

              <section className="space-y-2">
                <h3 className="px-0.5 text-[13.5px] font-medium text-[var(--fei-text-primary)]">
                  播放标记
                </h3>

                <div className="rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] p-2.5 space-y-2">
                  <div
                    role="radiogroup"
                    aria-label="播放标记方式"
                    className="rounded-lg bg-[var(--fei-bg-surface)]/70 dark:bg-black/20 eink:bg-white border border-[var(--fei-border)] p-0.5 grid grid-cols-3 gap-0.5"
                  >
                    {(
                      [
                        { id: 'highlight', label: '整句高亮' },
                        { id: 'bar', label: '左侧竖条' },
                        { id: 'none', label: '无' },
                      ] as const
                    ).map(({ id, label }) => {
                      const isSelected = playbackHighlightStyle === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          role="radio"
                          aria-checked={isSelected}
                          onClick={() => onChangePlaybackHighlightStyle(id)}
                          className={`h-7 rounded-md text-[12px] border transition-colors cursor-pointer select-none ${
                            isSelected
                              ? 'bg-[var(--fei-bg-surface)] dark:bg-[var(--fei-bg-selected)] eink:bg-[var(--fei-bg-selected)] border-[var(--fei-border)] dark:border-[var(--fei-border-strong)] eink:border-[var(--fei-border-strong)] text-[var(--fei-text-primary)] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.05)] dark:shadow-none eink:shadow-none'
                              : 'border-transparent text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)]'
                          }`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                  <p className="px-0.5 text-[11.5px] leading-relaxed text-[var(--fei-text-muted)]">
                    同时适用于精确时间戳音频与 AI 朗读；选「无」仍保持自动翻页
                  </p>
                </div>
              </section>

              <section className="space-y-2">
                <h3 className="px-0.5 text-[13.5px] font-medium text-[var(--fei-text-primary)]">
                  防自动息屏
                </h3>

                <div className="rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] p-2.5 space-y-2">
                  <div
                    role="radiogroup"
                    aria-label="阅读防自动息屏时长"
                    className="rounded-lg bg-[var(--fei-bg-surface)]/70 dark:bg-black/20 eink:bg-white border border-[var(--fei-border)] p-0.5 grid grid-cols-4 gap-0.5"
                  >
                    {READER_KEEP_SCREEN_ON_OPTIONS.map((mins) => {
                      const isSelected = keepScreenOnMinutes === mins;
                      return (
                        <button
                          key={mins}
                          type="button"
                          role="radio"
                          aria-checked={isSelected}
                          onClick={() => onChangeKeepScreenOnMinutes(mins)}
                          className={`h-7 rounded-md text-[12px] border transition-colors cursor-pointer select-none ${
                            isSelected
                              ? 'bg-[var(--fei-bg-surface)] dark:bg-[var(--fei-bg-selected)] eink:bg-[var(--fei-bg-selected)] border-[var(--fei-border)] dark:border-[var(--fei-border-strong)] eink:border-[var(--fei-border-strong)] text-[var(--fei-text-primary)] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.05)] dark:shadow-none eink:shadow-none'
                              : 'border-transparent text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)]'
                          }`}
                        >
                          {`${mins}分`}
                        </button>
                      );
                    })}
                  </div>
                  <p className="px-0.5 text-[11.5px] leading-relaxed text-[var(--fei-text-muted)]">
                    仅阅读界面生效（播音、纯阅读与声控翻页通用）；无操作超时后自动关闭
                  </p>
                </div>
              </section>

              <section className="space-y-2">
                <h3 className="px-0.5 text-[13.5px] font-medium text-[var(--fei-text-primary)]">
                  声控翻页
                </h3>

                <div className="rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] divide-y divide-[var(--fei-border)] overflow-hidden">
                  <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="text-[12.5px] text-[var(--fei-text-primary)]">口哨按钮</div>
                      <div className="text-[11px] leading-snug text-[var(--fei-text-muted)] mt-0.5">
                        在阅读界面工具栏中显示口哨翻页按钮
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={showWhistleButton}
                      aria-label="显示口哨按钮"
                      onClick={onToggleShowWhistleButton}
                      className={`relative inline-flex h-[22px] w-[40px] shrink-0 items-center rounded-full border transition-colors duration-150 cursor-pointer ${
                        showWhistleButton
                          ? 'bg-[var(--fei-switch-track-on)] border-[var(--fei-switch-track-on)]'
                          : 'bg-[var(--fei-switch-track-off)] border-[var(--fei-border-strong)]'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`inline-block h-[16px] w-[16px] rounded-full transition-transform duration-150 ${
                          showWhistleButton
                            ? 'translate-x-[20px] bg-[var(--fei-switch-thumb-on)]'
                            : 'translate-x-[2px] bg-[var(--fei-switch-thumb-off)]'
                        }`}
                      />
                    </button>
                  </div>

                  <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                    <span className="text-[12.5px] text-[var(--fei-text-muted)] shrink-0">
                      灵敏度
                    </span>
                    <div
                      role="radiogroup"
                      aria-label="声控翻页灵敏度"
                      className="flex-1 max-w-[196px] rounded-lg bg-[var(--fei-bg-surface)]/70 dark:bg-black/20 eink:bg-white border border-[var(--fei-border)] p-0.5 grid grid-cols-3 gap-0.5"
                    >
                      {(
                        [
                          { id: 'low', label: '低' },
                          { id: 'medium', label: '中' },
                          { id: 'high', label: '高' },
                        ] as const
                      ).map((opt) => {
                        const isSelected = whistleSensitivity === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            role="radio"
                            aria-checked={isSelected}
                            onClick={() => onChangeWhistleSensitivity(opt.id)}
                            className={`h-7 rounded-md text-[12px] border transition-colors cursor-pointer select-none ${
                              isSelected
                                ? 'bg-[var(--fei-bg-surface)] dark:bg-[var(--fei-bg-selected)] eink:bg-[var(--fei-bg-selected)] border-[var(--fei-border)] dark:border-[var(--fei-border-strong)] eink:border-[var(--fei-border-strong)] text-[var(--fei-text-primary)] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.05)] dark:shadow-none eink:shadow-none'
                                : 'border-transparent text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="px-3.5 py-2.5 flex items-center justify-between gap-2.5">
                    <div className="min-w-0 flex-1">
                      <div
                        className={`text-[12px] text-[var(--fei-text-muted)] ${
                          whistleTestError ? 'leading-relaxed' : 'truncate'
                        }`}
                      >
                        {whistleTestError ? (
                          <span className="text-[var(--fei-text-primary)]">{whistleTestError}</span>
                        ) : whistleTesting ? (
                          whistleTestResult ? (
                            <span className="text-[var(--fei-text-primary)]">
                              已识别 · {whistleTestResult.frequencyHz} Hz（第{' '}
                              {whistleTestResult.count} 次）
                            </span>
                          ) : (
                            '监听中，吹一声口哨试试…'
                          )
                        ) : (
                          '吹一声口哨翻下一页'
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={whistleTestBusy}
                      onClick={() => void handleToggleWhistleTest()}
                      className={`h-7 px-2.5 rounded-lg inline-flex items-center gap-1 text-[12px] border bg-[var(--fei-bg-subtle)] hover:bg-[var(--fei-bg-selected)] transition-colors shrink-0 whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                        whistleTesting
                          ? 'border-[var(--fei-border-strong)] text-[var(--fei-text-primary)] font-medium'
                          : 'border-[var(--fei-border)] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)]'
                      }`}
                    >
                      {whistleTesting ? (
                        <Square className="w-3 h-3 shrink-0 fill-current" strokeWidth={1.75} />
                      ) : (
                        <Music2 className="w-3.5 h-3.5 shrink-0" strokeWidth={1.8} />
                      )}
                      <span>
                        {whistleTestBusy ? '启动中…' : whistleTesting ? '停止测试' : '试吹测试'}
                      </span>
                    </button>
                  </div>
                </div>
              </section>

              <section className="space-y-2">
                <h3 className="px-0.5 text-[13.5px] font-medium text-[var(--fei-text-primary)]">
                  字体设置
                </h3>

                <div className="rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] divide-y divide-[var(--fei-border)] overflow-hidden">
                  <div className="px-3.5 py-2.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12.5px] text-[var(--fei-text-primary)]">字号</span>
                      <span className="text-[12px] font-code tabular-nums text-[var(--fei-text-muted)]">
                        {fontSize} px
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onChangeFontSize(fontSize - 1)}
                        disabled={fontSize <= MIN_DOC_FONT_SIZE}
                        aria-label="减小字号"
                        className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] active:bg-[var(--fei-bg-selected)] disabled:opacity-35 transition-colors shrink-0 cursor-pointer"
                      >
                        <Minus className="w-4 h-4" strokeWidth={1.75} />
                      </button>

                      <input
                        type="range"
                        min={MIN_DOC_FONT_SIZE}
                        max={MAX_DOC_FONT_SIZE}
                        step={1}
                        value={fontSize}
                        onChange={(e) => onChangeFontSize(Number(e.target.value))}
                        aria-label="字号滑块"
                        className="flex-1 min-w-0 h-1.5 accent-[var(--fei-btn-primary-bg)] cursor-pointer"
                      />

                      <button
                        type="button"
                        onClick={() => onChangeFontSize(fontSize + 1)}
                        disabled={fontSize >= MAX_DOC_FONT_SIZE}
                        aria-label="增大字号"
                        className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] active:bg-[var(--fei-bg-selected)] disabled:opacity-35 transition-colors shrink-0 cursor-pointer"
                      >
                        <Plus className="w-4 h-4" strokeWidth={1.75} />
                      </button>
                    </div>
                    <div className="text-[11px] leading-snug text-[var(--fei-text-muted)]">
                      对所有文档统一生效
                    </div>
                  </div>

                  <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="text-[12.5px] text-[var(--fei-text-primary)]">自动断字</div>
                      <div className="text-[11px] leading-snug text-[var(--fei-text-muted)] mt-0.5">
                        行末英文长词自动按音节连字符断行
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={autoHyphenate}
                      aria-label="自动断字"
                      onClick={onToggleAutoHyphenate}
                      className={`relative inline-flex h-[22px] w-[40px] shrink-0 items-center rounded-full border transition-colors duration-150 cursor-pointer ${
                        autoHyphenate
                          ? 'bg-[var(--fei-switch-track-on)] border-[var(--fei-switch-track-on)]'
                          : 'bg-[var(--fei-switch-track-off)] border-[var(--fei-border-strong)]'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`inline-block h-[16px] w-[16px] rounded-full transition-transform duration-150 ${
                          autoHyphenate
                            ? 'translate-x-[20px] bg-[var(--fei-switch-thumb-on)]'
                            : 'translate-x-[2px] bg-[var(--fei-switch-thumb-off)]'
                        }`}
                      />
                    </button>
                  </div>
                </div>
              </section>

              <section className="space-y-2">
                <h3 className="text-[13.5px] font-medium text-[var(--fei-text-primary)] px-0.5">
                  本地文档目录
                </h3>
                <div className="rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] px-3.5 py-2.5 flex items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2 min-w-0">
                    <Folder
                      className="w-4 h-4 text-[var(--fei-text-muted)] shrink-0"
                      strokeWidth={1.75}
                    />
                    <span className="text-[12.5px] font-code text-[var(--fei-text-primary)] truncate">
                      {storageFolderPath || '/Documents/FeiRead'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={onChangeStorageFolder}
                    className="px-2.5 py-1 rounded-lg border border-[var(--fei-border)] text-[12px] text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] shrink-0 transition-colors cursor-pointer"
                  >
                    更改
                  </button>
                </div>
              </section>
            </>
          )}

          {/* 标签 2：抓取（二级标签：播客 / 中文 RSS / 英文 RSS） */}
          {activeTab === 'fetch' && (
            <>
              <div
                role="tablist"
                aria-label="抓取类型"
                className="rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] p-1 grid grid-cols-3 gap-1 select-none"
              >
                {FETCH_SUB_TABS.map((sub) => {
                  const isSelected = fetchSubTab === sub.id;
                  return (
                    <button
                      key={sub.id}
                      type="button"
                      role="tab"
                      aria-selected={isSelected}
                      onClick={() => {
                        setFetchSubTab(sub.id);
                        setCustomRssError(null);
                      }}
                      className={`h-7 rounded-lg text-[12px] border transition-colors cursor-pointer select-none whitespace-nowrap ${
                        isSelected
                          ? 'bg-[var(--fei-bg-surface)] dark:bg-[var(--fei-bg-selected)] eink:bg-[var(--fei-bg-selected)] border-[var(--fei-border)] dark:border-[var(--fei-border-strong)] eink:border-[var(--fei-border-strong)] text-[var(--fei-text-primary)] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.05)] dark:shadow-none eink:shadow-none'
                          : 'border-transparent text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)]'
                      }`}
                    >
                      {sub.label}
                    </button>
                  );
                })}
              </div>

              {fetchSubTab === 'podcast' && (
                <>
                  <section className="space-y-2">
                    <div className="rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] divide-y divide-[var(--fei-border)] overflow-hidden">
                      {/* 抓取范围 */}
                      <div className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                        <span className="text-[13px] font-medium text-[var(--fei-text-primary)] shrink-0">
                          抓取范围
                        </span>
                        <div className="inline-flex items-center rounded-lg border border-[var(--fei-border)] bg-[var(--fei-bg)] p-0.5 gap-0.5">
                          {PODCAST_FETCH_RANGE_DAYS_OPTIONS.map((days) => {
                            const active = podcastSettings.fetchRangeDays === days;
                            const label =
                              days === 0
                                ? '不限'
                                : days === 7
                                  ? '近一周'
                                  : days === 30
                                    ? '近一月'
                                    : `近 ${days} 天`;
                            return (
                              <button
                                key={days}
                                type="button"
                                onClick={() => onChangePodcastFetchRangeDays(days)}
                                className={`px-2 py-1 rounded-md text-[11.5px] transition-colors cursor-pointer ${
                                  active
                                    ? 'bg-[var(--fei-text-primary)] text-[var(--fei-bg)] font-medium'
                                    : 'text-[var(--fei-text-secondary)] hover:text-[var(--fei-text-primary)]'
                                }`}
                              >
                                {label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* 每次抓取最近几期 */}
                      <div className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                        <span className="text-[13px] font-medium text-[var(--fei-text-primary)] shrink-0">
                          每次抓取最近
                        </span>
                        <div className="inline-flex items-center rounded-lg border border-[var(--fei-border)] bg-[var(--fei-bg)] p-0.5 gap-0.5">
                          {PODCAST_FETCH_COUNT_OPTIONS.map((cnt) => {
                            const active = podcastSettings.fetchCount === cnt;
                            return (
                              <button
                                key={cnt}
                                type="button"
                                onClick={() => onChangePodcastFetchCount(cnt)}
                                className={`px-2 py-1 rounded-md text-[11.5px] transition-colors cursor-pointer ${
                                  active
                                    ? 'bg-[var(--fei-text-primary)] text-[var(--fei-bg)] font-medium'
                                    : 'text-[var(--fei-text-secondary)] hover:text-[var(--fei-text-primary)]'
                                }`}
                              >
                                {cnt} 期
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* 最多保留几期 */}
                      <div className="px-3.5 py-2.5 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[13px] font-medium text-[var(--fei-text-primary)] shrink-0">
                            最多保留期数
                          </span>
                          <div className="inline-flex items-center rounded-lg border border-[var(--fei-border)] bg-[var(--fei-bg)] p-0.5 gap-0.5">
                            {PODCAST_MAX_RETAIN_OPTIONS.map((cnt) => {
                              const active = podcastSettings.maxRetainCount === cnt;
                              const disabled = cnt > 0 && cnt < podcastSettings.fetchCount;
                              return (
                                <button
                                  key={cnt}
                                  type="button"
                                  disabled={disabled}
                                  onClick={() => onChangePodcastMaxRetainCount(cnt)}
                                  className={`px-2 py-1 rounded-md text-[11.5px] transition-colors ${
                                    disabled
                                      ? 'opacity-35 cursor-not-allowed text-[var(--fei-text-muted)]'
                                      : active
                                        ? 'bg-[var(--fei-text-primary)] text-[var(--fei-bg)] font-medium cursor-pointer'
                                        : 'text-[var(--fei-text-secondary)] hover:text-[var(--fei-text-primary)] cursor-pointer'
                                  }`}
                                >
                                  {cnt === 0 ? '不限' : `${cnt} 期`}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                        <p className="text-[11px] leading-relaxed text-[var(--fei-text-muted)]">
                          超出后自动将较旧期数文稿移入回收站并删除对应音频；正在阅读与已加书签文档自动保护。
                        </p>
                      </div>

                      {/* 仅在 Wi-Fi 下自动下载音频 */}
                      <div className="flex items-center justify-between gap-3 px-3.5 h-11">
                        <span className="text-[13px] font-medium text-[var(--fei-text-primary)]">
                          仅在 Wi-Fi 下自动下载音频
                        </span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={podcastSettings.wifiOnlyAudio}
                          aria-label="切换仅在 Wi-Fi 下自动下载音频"
                          onClick={() => onChangePodcastWifiOnly(!podcastSettings.wifiOnlyAudio)}
                          className={`relative inline-flex h-[22px] w-[40px] shrink-0 items-center rounded-full border transition-colors duration-150 cursor-pointer ${
                            podcastSettings.wifiOnlyAudio
                              ? 'bg-[var(--fei-switch-track-on)] border-[var(--fei-switch-track-on)]'
                              : 'bg-[var(--fei-switch-track-off)] border-[var(--fei-border-strong)]'
                          }`}
                        >
                          <span
                            className={`inline-block h-[16px] w-[16px] rounded-full transition-transform duration-150 ${
                              podcastSettings.wifiOnlyAudio
                                ? 'translate-x-[20px] bg-[var(--fei-switch-thumb-on)]'
                                : 'translate-x-[2px] bg-[var(--fei-switch-thumb-off)]'
                            }`}
                          />
                        </button>
                      </div>

                      {/* 自动清除已读完文档 */}
                      <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] font-medium text-[var(--fei-text-primary)]">
                            自动清除已读完文档
                          </div>
                          <div className="text-[11px] leading-snug text-[var(--fei-text-muted)] mt-0.5">
                            刷新时自动清理已读完期数（以文档阅读为准，已加书签与正在阅读保护）
                          </div>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={podcastSettings.autoClearCompleted}
                          aria-label="切换播客自动清除已读完文档"
                          onClick={() =>
                            onChangePodcastAutoClearCompleted(!podcastSettings.autoClearCompleted)
                          }
                          className={`relative inline-flex h-[22px] w-[40px] shrink-0 items-center rounded-full border transition-colors duration-150 cursor-pointer ${
                            podcastSettings.autoClearCompleted
                              ? 'bg-[var(--fei-switch-track-on)] border-[var(--fei-switch-track-on)]'
                              : 'bg-[var(--fei-switch-track-off)] border-[var(--fei-border-strong)]'
                          }`}
                        >
                          <span
                            className={`inline-block h-[16px] w-[16px] rounded-full transition-transform duration-150 ${
                              podcastSettings.autoClearCompleted
                                ? 'translate-x-[20px] bg-[var(--fei-switch-thumb-on)]'
                                : 'translate-x-[2px] bg-[var(--fei-switch-thumb-off)]'
                            }`}
                          />
                        </button>
                      </div>

                      {/* 同步状态与立即更新 */}
                      <div className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          {podcastSyncStatus.syncing ? (
                            <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--fei-text-primary)]">
                              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                              <span className="truncate">
                                {podcastSyncStatus.stageText || '正在同步播客…'}
                              </span>
                            </div>
                          ) : (
                            <div className="text-[11.5px] text-[var(--fei-text-muted)] truncate">
                              {podcastSyncStatus.lastSummary
                                ? podcastSyncStatus.lastSummary
                                : podcastSettings.subscribedIds.length > 0
                                  ? `已订阅 ${podcastSettings.subscribedIds.length} 档 · 每 6 小时自动静默检查更新`
                                  : '勾选下方播客后，将在目录自动建夹并同步文本与音频'}
                            </div>
                          )}
                        </div>
                        {podcastSyncStatus.syncing ? (
                          <button
                            type="button"
                            onClick={onCancelPodcastSync}
                            className="h-7 px-2.5 rounded-lg inline-flex items-center gap-1 text-[12px] font-medium border border-[var(--fei-border-strong)] bg-[var(--fei-bg)] text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] shrink-0 transition-colors cursor-pointer"
                          >
                            <Square className="w-3 h-3" />
                            <span>停止</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={podcastSettings.subscribedIds.length === 0}
                            onClick={onSyncPodcastsNow}
                            className="h-7 px-2.5 rounded-lg inline-flex items-center gap-1 text-[12px] font-medium border border-[var(--fei-border)] bg-[var(--fei-bg)] text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] disabled:opacity-40 disabled:cursor-not-allowed shrink-0 transition-colors cursor-pointer"
                          >
                            <RefreshCw className="w-3 h-3" />
                            <span>立即更新</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </section>

                  {/* 精选免登录免费逐字稿播客列表（支持长按拖动排序） */}
                  <section>
                    <div className="rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] divide-y divide-[var(--fei-border)] overflow-hidden">
                      {orderedPodcasts.map((podcast) => {
                        const checked = podcastSettings.subscribedIds.includes(podcast.id);
                        const existingCount = syncedDocCountByPodcast[podcast.id] || 0;
                        const isDraggingThis = draggingPodcastId === podcast.id;
                        return (
                          <div
                            key={podcast.id}
                            ref={(el) => {
                              podcastRowRefs.current.set(podcast.id, el);
                            }}
                            role="checkbox"
                            tabIndex={0}
                            aria-checked={checked}
                            title="点击订阅或取消，长按可拖动调整顺序"
                            onPointerDown={(e) => handlePodcastRowPointerDown(e, podcast.id)}
                            onContextMenu={(e) => e.preventDefault()}
                            onClick={() => {
                              if (suppressPodcastClickRef.current) return;
                              handleRequestPodcastToggle(podcast, !checked);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === ' ' || e.key === 'Enter') {
                                e.preventDefault();
                                handleRequestPodcastToggle(podcast, !checked);
                              }
                            }}
                            className={`w-full px-3.5 py-2.5 flex items-center gap-2.5 text-left select-none transition-colors cursor-pointer ${
                              isDraggingThis
                                ? 'bg-[var(--fei-bg-selected)] ring-1 ring-inset ring-[var(--fei-border-strong)] shadow-sm eink:shadow-none opacity-95 relative z-10'
                                : 'hover:bg-[var(--fei-bg-hover)]'
                            }`}
                          >

                            <span
                              className={`w-4 h-4 rounded-[5px] border flex items-center justify-center shrink-0 transition-colors ${
                                checked
                                  ? 'bg-[var(--fei-text-primary)] border-[var(--fei-text-primary)] text-[var(--fei-bg)]'
                                  : 'border-[var(--fei-border-strong)] bg-[var(--fei-bg)]'
                              }`}
                            >
                              {checked && <Check className="w-3 h-3" strokeWidth={2.5} />}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[13px] font-medium text-[var(--fei-text-primary)] truncate">
                                  {podcast.name}
                                </span>
                                <span className="text-[11px] text-[var(--fei-text-muted)] shrink-0">
                                  {podcast.durationHint}
                                </span>
                              </div>
                              <div className="flex items-center justify-between gap-2 mt-0.5">
                                <span className="text-[11.5px] text-[var(--fei-text-muted)] truncate">
                                  {podcast.subtitle}
                                  {existingCount > 0 ? ` · 目录已有 ${existingCount} 期` : ''}
                                </span>
                                {checked && (() => {
                                  const batchOn = podcastSettings.batchRefreshIds.includes(podcast.id);
                                  return (
                                    <button
                                      type="button"
                                      role="switch"
                                      aria-checked={batchOn}
                                      aria-label={`切换 ${podcast.name} 换一批按钮`}
                                      onPointerDown={(e) => e.stopPropagation()}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onTogglePodcastBatchRefresh(podcast.id, !batchOn);
                                      }}
                                      className="inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                                    >
                                      <span className="text-[11px] text-[var(--fei-text-muted)]">
                                        换一批
                                      </span>
                                      <span
                                        className={`relative inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-full border transition-colors duration-150 ${
                                          batchOn
                                            ? 'bg-[var(--fei-switch-track-on)] border-[var(--fei-switch-track-on)]'
                                            : 'bg-[var(--fei-switch-track-off)] border-[var(--fei-border-strong)]'
                                        }`}
                                      >
                                        <span
                                          className={`inline-block h-[12px] w-[12px] rounded-full transition-transform duration-150 ${
                                            batchOn
                                              ? 'translate-x-[16px] bg-[var(--fei-switch-thumb-on)]'
                                              : 'translate-x-[2px] bg-[var(--fei-switch-thumb-off)]'
                                          }`}
                                        />
                                      </span>
                                    </button>
                                  );
                                })()}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>

                  <p className="px-0.5 text-[11px] leading-relaxed text-[var(--fei-text-muted)]">
                    未开启「换一批」为必读栏目（满上限不删未读；读完返回目录先保留方便移走，下次打开其他文档或切回后台时自动清理并补货）；开启后为浏览栏目（可手动换批）。长按播客行拖动可调整顺序；取消勾选将停止更新并清理对应目录（已加书签与手动文档会保留）。
                  </p>
                </>
              )}

              {(fetchSubTab === 'rss-zh' || fetchSubTab === 'rss-en') && (
                <>
                  <section className="space-y-2">
                    <div className="rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] divide-y divide-[var(--fei-border)] overflow-hidden">
                      {/* 抓取范围 & 每次最多抓取 */}
                      {(() => {
                        const activeMaxRetain =
                          activeRssLang === 'en'
                            ? rssSettings.maxRetainCountEn
                            : rssSettings.maxRetainCountZh;
                        const activeFetchRangeDays =
                          activeRssLang === 'en'
                            ? rssSettings.fetchRangeDaysEn
                            : rssSettings.fetchRangeDaysZh;
                        const activeFetchCount =
                          activeRssLang === 'en'
                            ? rssSettings.fetchCountEn
                            : rssSettings.fetchCountZh;
                        const formatRangeLabel = (days: number) => {
                          if (days === 0) return '不限';
                          if (days === 7) return '近一周';
                          if (days === 30) return '近一月';
                          return `近 ${days} 天`;
                        };
                        return (
                          <>
                            <div className="px-3.5 py-2.5 space-y-1.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[13px] font-medium text-[var(--fei-text-primary)] shrink-0">
                                  抓取范围
                                </span>
                                <div className="inline-flex items-center rounded-lg border border-[var(--fei-border)] bg-[var(--fei-bg)] p-0.5 gap-0.5">
                                  {RSS_FETCH_RANGE_DAYS_OPTIONS.map((days) => {
                                    const active = activeFetchRangeDays === days;
                                    return (
                                      <button
                                        key={days}
                                        type="button"
                                        onClick={() =>
                                          onChangeRssFetchRangeDays(activeRssLang, days)
                                        }
                                        className={`px-2 py-1 rounded-md text-[11.5px] transition-colors cursor-pointer ${
                                          active
                                            ? 'bg-[var(--fei-text-primary)] text-[var(--fei-bg)] font-medium'
                                            : 'text-[var(--fei-text-secondary)] hover:text-[var(--fei-text-primary)]'
                                        }`}
                                      >
                                        {formatRangeLabel(days)}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                            </div>

                            {/* 每次最多抓取 */}
                            <div className="px-3.5 py-2.5 space-y-1.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[13px] font-medium text-[var(--fei-text-primary)] shrink-0">
                                  每次最多抓取
                                </span>
                                <div className="inline-flex items-center rounded-lg border border-[var(--fei-border)] bg-[var(--fei-bg)] p-0.5 gap-0.5">
                                  {RSS_MAX_FETCH_OPTIONS.map((cnt) => {
                                    const active = activeFetchCount === cnt;
                                    const disabled = activeMaxRetain > 0 && cnt > activeMaxRetain;
                                    return (
                                      <button
                                        key={cnt}
                                        type="button"
                                        disabled={disabled}
                                        onClick={() => onChangeRssFetchCount(activeRssLang, cnt)}
                                        className={`px-2 py-1 rounded-md text-[11.5px] transition-colors ${
                                          disabled
                                            ? 'opacity-35 cursor-not-allowed text-[var(--fei-text-muted)]'
                                            : active
                                              ? 'bg-[var(--fei-text-primary)] text-[var(--fei-bg)] font-medium cursor-pointer'
                                              : 'text-[var(--fei-text-secondary)] hover:text-[var(--fei-text-primary)] cursor-pointer'
                                        }`}
                                      >
                                        {cnt} 篇
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                              <p className="text-[11px] leading-relaxed text-[var(--fei-text-muted)]">
                                单源单次抓取上限，不超过「最多保留篇数」。
                              </p>
                            </div>
                          </>
                        );
                      })()}

                      {/* 最多保留篇数 */}
                      <div className="px-3.5 py-2.5 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[13px] font-medium text-[var(--fei-text-primary)] shrink-0">
                            最多保留篇数
                          </span>
                          <div className="inline-flex items-center rounded-lg border border-[var(--fei-border)] bg-[var(--fei-bg)] p-0.5 gap-0.5">
                            {RSS_MAX_RETAIN_OPTIONS.map((cnt) => {
                              const currentMaxRetain =
                                activeRssLang === 'en'
                                  ? rssSettings.maxRetainCountEn
                                  : rssSettings.maxRetainCountZh;
                              const active = currentMaxRetain === cnt;
                              return (
                                <button
                                  key={cnt}
                                  type="button"
                                  onClick={() => onChangeRssMaxRetainCount(activeRssLang, cnt)}
                                  className={`px-2 py-1 rounded-md text-[11.5px] transition-colors cursor-pointer ${
                                    active
                                      ? 'bg-[var(--fei-text-primary)] text-[var(--fei-bg)] font-medium'
                                      : 'text-[var(--fei-text-secondary)] hover:text-[var(--fei-text-primary)]'
                                  }`}
                                >
                                  {cnt === 0 ? '不限' : `${cnt} 篇`}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                        <p className="text-[11px] leading-relaxed text-[var(--fei-text-muted)]">
                          超出后自动将较旧文章移入回收站；正在阅读与已加书签文档自动保护。
                        </p>
                      </div>

                      {/* 繁体自动转简体开关（仅中文 RSS 显示） */}
                      {activeRssLang === 'zh' && (
                        <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                          <div className="min-w-0 flex-1">
                            <div className="text-[13px] font-medium text-[var(--fei-text-primary)]">
                              繁体自动转简体
                            </div>
                            <div className="text-[11px] leading-snug text-[var(--fei-text-muted)] mt-0.5">
                              抓取繁体中文源时自动转为简体标题与正文
                            </div>
                          </div>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={rssSettings.autoConvertSimplified}
                            aria-label="切换繁体自动转简体"
                            onClick={() =>
                              onChangeRssAutoConvertSimplified(!rssSettings.autoConvertSimplified)
                            }
                            className={`relative inline-flex h-[22px] w-[40px] shrink-0 items-center rounded-full border transition-colors duration-150 cursor-pointer ${
                              rssSettings.autoConvertSimplified
                                ? 'bg-[var(--fei-switch-track-on)] border-[var(--fei-switch-track-on)]'
                                : 'bg-[var(--fei-switch-track-off)] border-[var(--fei-border-strong)]'
                            }`}
                          >
                            <span
                              className={`inline-block h-[16px] w-[16px] rounded-full transition-transform duration-150 ${
                                rssSettings.autoConvertSimplified
                                  ? 'translate-x-[20px] bg-[var(--fei-switch-thumb-on)]'
                                  : 'translate-x-[2px] bg-[var(--fei-switch-thumb-off)]'
                              }`}
                            />
                          </button>
                        </div>
                      )}

                      {/* 自动清除已读完文档 */}
                      {(() => {
                        const autoClear =
                          activeRssLang === 'en'
                            ? rssSettings.autoClearCompletedEn
                            : rssSettings.autoClearCompletedZh;
                        return (
                          <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                            <div className="min-w-0 flex-1">
                              <div className="text-[13px] font-medium text-[var(--fei-text-primary)]">
                                自动清除已读完文档
                              </div>
                              <div className="text-[11px] leading-snug text-[var(--fei-text-muted)] mt-0.5">
                                刷新时自动清理已读完文章（已加书签与正在阅读保护）
                              </div>
                            </div>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={autoClear}
                              aria-label={`切换${activeRssLang === 'en' ? '英文' : '中文'} RSS 自动清除已读完文档`}
                              onClick={() =>
                                onChangeRssAutoClearCompleted(activeRssLang, !autoClear)
                              }
                              className={`relative inline-flex h-[22px] w-[40px] shrink-0 items-center rounded-full border transition-colors duration-150 cursor-pointer ${
                                autoClear
                                  ? 'bg-[var(--fei-switch-track-on)] border-[var(--fei-switch-track-on)]'
                                  : 'bg-[var(--fei-switch-track-off)] border-[var(--fei-border-strong)]'
                              }`}
                            >
                              <span
                                className={`inline-block h-[16px] w-[16px] rounded-full transition-transform duration-150 ${
                                  autoClear
                                    ? 'translate-x-[20px] bg-[var(--fei-switch-thumb-on)]'
                                    : 'translate-x-[2px] bg-[var(--fei-switch-thumb-off)]'
                                }`}
                              />
                            </button>
                          </div>
                        );
                      })()}

                      {/* 同步状态与立即更新 */}
                      <div className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          {rssSyncStatus.syncing ? (
                            <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--fei-text-primary)]">
                              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                              <span className="truncate">
                                {rssSyncStatus.stageText || '正在抓取 RSS 全文…'}
                              </span>
                            </div>
                          ) : (
                            <div className="text-[11.5px] text-[var(--fei-text-muted)] truncate">
                              {rssSyncStatus.lastSummary
                                ? rssSyncStatus.lastSummary
                                : subscribedVisibleRssCount > 0
                                  ? `已订阅 ${subscribedVisibleRssCount} 个${activeRssLang === 'en' ? '英文' : '中文'}源 · 每日自动抓取全文`
                                  : `勾选下方${activeRssLang === 'en' ? '英文' : '中文'} RSS 后，将在目录分别建夹并同步全文`}
                            </div>
                          )}
                        </div>
                        {rssSyncStatus.syncing ? (
                          <button
                            type="button"
                            onClick={onCancelRssSync}
                            className="h-7 px-2.5 rounded-lg inline-flex items-center gap-1 text-[12px] font-medium border border-[var(--fei-border-strong)] bg-[var(--fei-bg)] text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] shrink-0 transition-colors cursor-pointer"
                          >
                            <Square className="w-3 h-3" />
                            <span>停止</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={subscribedVisibleRssCount === 0}
                            onClick={() => onSyncRssNow(activeRssLang)}
                            className="h-7 px-2.5 rounded-lg inline-flex items-center gap-1 text-[12px] font-medium border border-[var(--fei-border)] bg-[var(--fei-bg)] text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] disabled:opacity-40 disabled:cursor-not-allowed shrink-0 transition-colors cursor-pointer"
                          >
                            <RefreshCw className="w-3 h-3" />
                            <span>立即更新</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </section>

                  {/* 精选 + 自定义 RSS 列表（支持长按拖动排序） */}
                  <section>
                    <div className="rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] divide-y divide-[var(--fei-border)] overflow-hidden">
                      {orderedRssFeeds.map((feed) => {
                        const checked = rssSettings.subscribedIds.includes(feed.id);
                        const existingCount = syncedDocCountByRss[feed.id] || 0;
                        const isDraggingThis = draggingRssId === feed.id;
                        return (
                          <div
                            key={feed.id}
                            ref={(el) => {
                              rssRowRefs.current.set(feed.id, el);
                            }}
                            role="checkbox"
                            tabIndex={0}
                            aria-checked={checked}
                            title="点击订阅或取消，长按可拖动调整顺序"
                            onPointerDown={(e) => handleRssRowPointerDown(e, feed.id)}
                            onContextMenu={(e) => e.preventDefault()}
                            onClick={() => {
                              if (suppressRssClickRef.current) return;
                              handleRequestRssToggle(feed, !checked);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === ' ' || e.key === 'Enter') {
                                e.preventDefault();
                                handleRequestRssToggle(feed, !checked);
                              }
                            }}
                            className={`w-full px-3.5 py-2.5 flex items-center gap-2.5 text-left select-none transition-colors cursor-pointer ${
                              isDraggingThis
                                ? 'bg-[var(--fei-bg-selected)] ring-1 ring-inset ring-[var(--fei-border-strong)] shadow-sm eink:shadow-none opacity-95 relative z-10'
                                : 'hover:bg-[var(--fei-bg-hover)]'
                            }`}
                          >

                            <span
                              className={`w-4 h-4 rounded-[5px] border flex items-center justify-center shrink-0 transition-colors ${
                                checked
                                  ? 'bg-[var(--fei-text-primary)] border-[var(--fei-text-primary)] text-[var(--fei-bg)]'
                                  : 'border-[var(--fei-border-strong)] bg-[var(--fei-bg)]'
                              }`}
                            >
                              {checked && <Check className="w-3 h-3" strokeWidth={2.5} />}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[13px] font-medium text-[var(--fei-text-primary)] truncate">
                                  {feed.name}
                                </span>
                                {feed.isCustom && (
                                  <button
                                    type="button"
                                    onPointerDown={(e) => e.stopPropagation()}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleRequestRemoveCustomRss(feed);
                                    }}
                                    aria-label={`移除 ${feed.name}`}
                                    title="移除自定义源"
                                    className="w-6 h-6 -mr-1 shrink-0 inline-flex items-center justify-center rounded-md text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] transition-colors cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                              <div className="flex items-center justify-between gap-2 mt-0.5">
                                <span className="text-[11.5px] text-[var(--fei-text-muted)] truncate">
                                  {feed.subtitle}
                                  {existingCount > 0 ? ` · 目录已有 ${existingCount} 篇` : ''}
                                </span>
                                {checked && (() => {
                                  const batchOn = rssSettings.batchRefreshIds.includes(feed.id);
                                  return (
                                    <button
                                      type="button"
                                      role="switch"
                                      aria-checked={batchOn}
                                      aria-label={`切换 ${feed.name} 换一批按钮`}
                                      onPointerDown={(e) => e.stopPropagation()}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onToggleRssBatchRefresh(feed.id, !batchOn);
                                      }}
                                      className="inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                                    >
                                      <span className="text-[11px] text-[var(--fei-text-muted)]">
                                        换一批
                                      </span>
                                      <span
                                        className={`relative inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-full border transition-colors duration-150 ${
                                          batchOn
                                            ? 'bg-[var(--fei-switch-track-on)] border-[var(--fei-switch-track-on)]'
                                            : 'bg-[var(--fei-switch-track-off)] border-[var(--fei-border-strong)]'
                                        }`}
                                      >
                                        <span
                                          className={`inline-block h-[12px] w-[12px] rounded-full transition-transform duration-150 ${
                                            batchOn
                                              ? 'translate-x-[16px] bg-[var(--fei-switch-thumb-on)]'
                                              : 'translate-x-[2px] bg-[var(--fei-switch-thumb-off)]'
                                          }`}
                                        />
                                      </span>
                                    </button>
                                  );
                                })()}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>

                  {/* 添加自定义 RSS 链接 */}
                  <section className="space-y-2">
                    <h3 className="px-0.5 text-[12.5px] font-medium text-[var(--fei-text-primary)]">
                      {activeRssLang === 'en' ? '添加自定义英文 RSS' : '添加自定义中文 RSS'}
                    </h3>
                    <div className="rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] divide-y divide-[var(--fei-border)] overflow-hidden">
                      <div className="flex items-center gap-2 px-3.5 h-10">
                        <input
                          type="url"
                          autoComplete="off"
                          autoCapitalize="none"
                          autoCorrect="off"
                          spellCheck={false}
                          value={customRssUrl}
                          onFocus={(e) => scrollInputIntoView(e.currentTarget)}
                          onChange={(e) => {
                            setCustomRssUrl(e.target.value);
                            if (customRssError) setCustomRssError(null);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void handleAddCustomRssClick();
                            }
                          }}
                          placeholder="粘贴 RSS / Atom 链接（https://...）"
                          className="flex-1 min-w-0 bg-transparent text-[12.5px] font-code text-[var(--fei-text-primary)] placeholder:text-[var(--fei-text-muted)] outline-none select-text"
                        />
                      </div>
                      <div className="flex items-center gap-2 px-3.5 h-10">
                        <input
                          type="text"
                          autoComplete="off"
                          value={customRssName}
                          onFocus={(e) => scrollInputIntoView(e.currentTarget)}
                          onChange={(e) => setCustomRssName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void handleAddCustomRssClick();
                            }
                          }}
                          placeholder="目录名称（可选，留空自动识别）"
                          className="flex-1 min-w-0 bg-transparent text-[12.5px] text-[var(--fei-text-primary)] placeholder:text-[var(--fei-text-muted)] outline-none select-text"
                        />
                        <button
                          type="button"
                          disabled={addingCustomRss || !customRssUrl.trim()}
                          onClick={() => void handleAddCustomRssClick()}
                          className="h-7 px-2.5 rounded-lg inline-flex items-center gap-1 text-[12px] font-medium border border-[var(--fei-border)] bg-[var(--fei-bg)] text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] disabled:opacity-40 disabled:cursor-not-allowed shrink-0 transition-colors cursor-pointer"
                        >
                          {addingCustomRss ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Plus className="w-3 h-3" />
                          )}
                          <span>{addingCustomRss ? '检测中' : '添加'}</span>
                        </button>
                      </div>
                      {customRssError && (
                        <div className="px-3.5 py-2 text-[11.5px] text-[var(--fei-text-primary)]">
                          {customRssError}
                        </div>
                      )}
                    </div>
                  </section>

                  <p className="px-0.5 text-[11px] leading-relaxed text-[var(--fei-text-muted)]">
                    未开启「换一批」为必读栏目（满上限不删未读；读完返回目录先保留方便移走，下次打开其他文档或切回后台时自动清理并补货）；开启后为浏览栏目（先清空再按抓取范围换一批）。长按 RSS 行拖动可调整顺序；取消勾选将清理对应目录（已加书签与手动文档会保留）。
                  </p>
                </>
              )}
            </>
          )}

          {/* 标签 3：安全（同步设置、加密密码） */}
          {activeTab === 'security' && (
            <>
              <section className="space-y-2">
                <h3 className="px-0.5 text-[13.5px] font-medium text-[var(--fei-text-primary)]">
                  同步设置
                </h3>

                <div className="rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] divide-y divide-[var(--fei-border)] overflow-hidden">
                  <div className="flex items-center gap-2.5 px-3.5 h-10">
                    <span className="w-11 shrink-0 text-[12.5px] text-[var(--fei-text-muted)] select-none">
                      地址
                    </span>
                    <input
                      type="url"
                      autoComplete="off"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      value={baseUrl}
                      onFocus={(e) => scrollInputIntoView(e.currentTarget)}
                      onChange={(e) => {
                        setBaseUrl(e.target.value);
                        setTestConnResult(null);
                      }}
                      placeholder={DEFAULT_JIANGUOYUN_URL}
                      className="flex-1 min-w-0 bg-transparent text-[13px] font-code text-[var(--fei-text-primary)] placeholder:text-[var(--fei-text-muted)] outline-none select-text"
                    />
                  </div>

                  <div className="flex items-center gap-2.5 px-3.5 h-10">
                    <span className="w-11 shrink-0 text-[12.5px] text-[var(--fei-text-muted)] select-none">
                      账号
                    </span>
                    <input
                      type="text"
                      autoComplete="off"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      value={username}
                      onFocus={(e) => scrollInputIntoView(e.currentTarget)}
                      onChange={(e) => {
                        setUsername(e.target.value);
                        setTestConnResult(null);
                      }}
                      placeholder="输入账号"
                      className="flex-1 min-w-0 bg-transparent text-[13px] text-[var(--fei-text-primary)] placeholder:text-[var(--fei-text-muted)] outline-none select-text"
                    />
                  </div>

                  <div className="flex items-center gap-2.5 pl-3.5 pr-2 h-10">
                    <span className="w-11 shrink-0 text-[12.5px] text-[var(--fei-text-muted)] select-none">
                      密码
                    </span>
                    <input
                      type={showAppPassword ? 'text' : 'password'}
                      autoComplete="off"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      value={password}
                      onFocus={(e) => scrollInputIntoView(e.currentTarget)}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        setTestConnResult(null);
                      }}
                      placeholder="输入应用密码"
                      className="flex-1 min-w-0 bg-transparent text-[13px] font-code text-[var(--fei-text-primary)] placeholder:text-[var(--fei-text-muted)] outline-none select-text"
                    />
                    <button
                      type="button"
                      onClick={() => setShowAppPassword((v) => !v)}
                      aria-label={showAppPassword ? '隐藏密码' : '显示密码'}
                      className="w-7 h-7 inline-flex items-center justify-center rounded text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] shrink-0 transition-colors"
                    >
                      {showAppPassword ? (
                        <EyeOff className="w-3.5 h-3.5" />
                      ) : (
                        <Eye className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>

                  <div className="px-3.5 py-2.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-[12.5px] text-[var(--fei-text-primary)]">
                          云端同步文档大小上限
                        </div>
                        <div className="text-[11px] leading-snug text-[var(--fei-text-muted)] mt-0.5">
                          不超过上限的文档（含坚果云 inbox 与 The Daily 投递）自动同步正文；设为 0
                          仅同步目录与进度
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0 rounded-lg border border-[var(--fei-border)] bg-[var(--fei-bg)] px-2 h-8">
                        <input
                          type="number"
                          inputMode="numeric"
                          min={0}
                          max={MAX_CLOUD_SYNC_MAX_SIZE_KB}
                          step={50}
                          aria-label="云端同步文档大小上限（KB）"
                          value={cloudSyncSizeInput}
                          onChange={(e) => {
                            const raw = e.target.value;
                            setCloudSyncSizeInput(raw);
                            if (raw.trim() === '') {
                              setCloudSyncMaxSizeKb(0);
                              return;
                            }
                            const nextVal = normalizeCloudSyncMaxSizeKb(raw, cloudSyncMaxSizeKb);
                            setCloudSyncMaxSizeKb(nextVal);
                          }}
                          onBlur={() => {
                            const safeVal = normalizeCloudSyncMaxSizeKb(
                              cloudSyncSizeInput === '' ? 0 : cloudSyncSizeInput,
                              cloudSyncMaxSizeKb
                            );
                            setCloudSyncMaxSizeKb(safeVal);
                            setCloudSyncSizeInput(String(safeVal));
                          }}
                          className="w-14 bg-transparent text-right text-[12.5px] font-code tabular-nums text-[var(--fei-text-primary)] outline-none"
                        />
                        <span className="text-[11px] font-code text-[var(--fei-text-muted)] select-none">
                          KB
                        </span>
                      </div>
                    </div>

                    <div className="grid grid-cols-5 gap-1.5">
                      {CLOUD_SYNC_SIZE_PRESETS_KB.map((preset) => {
                        const active = cloudSyncMaxSizeKb === preset.kb;
                        return (
                          <button
                            key={preset.kb}
                            type="button"
                            onClick={() => {
                              setCloudSyncMaxSizeKb(preset.kb);
                              setCloudSyncSizeInput(String(preset.kb));
                            }}
                            className={`h-7 rounded-md text-[11px] font-code tabular-nums border transition-colors cursor-pointer ${
                              active
                                ? 'bg-[var(--fei-btn-primary-bg)] text-[var(--fei-btn-primary-text)] border-[var(--fei-btn-primary-bg)]'
                                : 'bg-[var(--fei-bg)] text-[var(--fei-text-secondary)] border-[var(--fei-border)] hover:text-[var(--fei-text-primary)]'
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="px-3.5 py-2 space-y-1.5">
                    <div className="flex items-center justify-between gap-3">
                      <div className="text-[11.5px] text-[var(--fei-text-muted)] min-w-0">
                        {Boolean(config.username.trim() && config.password.trim()) ? (
                          <span>
                            上次云端同步{' '}
                            <span className="font-code tabular-nums">
                              {formatLastSyncedLabel(config.lastSyncedAt)}
                            </span>
                          </span>
                        ) : (
                          <span>可测试账号与云端目录检测</span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={handleTestConnection}
                        disabled={testingConn || !username.trim() || !password.trim()}
                        className="h-7 px-2.5 rounded-md border border-[var(--fei-border)] bg-[var(--fei-bg)] text-[11.5px] text-[var(--fei-text-secondary)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] disabled:opacity-45 shrink-0 transition-colors cursor-pointer"
                      >
                        {testingConn ? '检测中...' : '测试连接'}
                      </button>
                    </div>
                    {testConnResult && (
                      <p
                        className={`text-[11.5px] leading-relaxed break-all ${
                          testConnResult.ok
                            ? 'text-[var(--fei-text-secondary)]'
                            : 'text-[var(--fei-text-primary)] font-medium'
                        }`}
                      >
                        {testConnResult.message}
                      </p>
                    )}
                  </div>
                </div>
              </section>

              <section className="space-y-2">
                <div className="flex items-center justify-between gap-2 px-0.5">
                  <div className="flex items-center gap-2 min-w-0">
                    <h3 className="text-[13.5px] font-medium text-[var(--fei-text-primary)]">
                      加密密码
                    </h3>
                    {!hasEncryptionPassword && (
                      <span className="text-[11.5px] text-[var(--fei-text-muted)]">
                        未开启（可选）
                      </span>
                    )}
                  </div>
                  {hasEncryptionPassword && encEditMode !== 'none' && (
                    <div className="flex items-center gap-2.5 shrink-0">
                      {encEditMode === 'change' && (
                        <button
                          type="button"
                          onClick={() => {
                            setEncEditMode('reset');
                            setCurrentEncPassword('');
                            setCloudIndexConflict(null);
                            setErrorMsg(null);
                            window.setTimeout(() => {
                              newEncInputRef.current?.focus();
                              scrollInputIntoView(newEncInputRef.current);
                            }, 50);
                          }}
                          className="text-[12px] text-[var(--fei-text-secondary)] hover:text-[var(--fei-text-primary)] underline underline-offset-2 transition-colors cursor-pointer"
                        >
                          忘记旧密码？重设
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => resetEncFormState()}
                        className="text-[12px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] transition-colors cursor-pointer"
                      >
                        取消
                      </button>
                    </div>
                  )}
                </div>

                {hasEncryptionPassword && encEditMode === 'none' ? (
                  <div className="rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] px-3.5 py-2 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-11 shrink-0 text-[12.5px] text-[var(--fei-text-muted)] select-none">
                        状态
                      </span>
                      <span className="text-[12.5px] text-[var(--fei-text-primary)] truncate">
                        已开启
                        {encryptedDocCount > 0 && (
                          <span className="text-[var(--fei-text-muted)]">
                            {` · ${encryptedDocCount} 篇加密文档`}
                          </span>
                        )}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setEncEditMode('change');
                          setEncFeedbackMsg(null);
                          setCloudIndexConflict(null);
                          setErrorMsg(null);
                          window.setTimeout(() => {
                            currentEncInputRef.current?.focus();
                            scrollInputIntoView(currentEncInputRef.current);
                          }, 50);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-[var(--fei-bg-surface)] border border-[var(--fei-border)] text-[12px] text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] transition-colors shrink-0 cursor-pointer"
                      >
                        修改
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEncEditMode('clear');
                          setCurrentEncPassword('');
                          setNewEncPassword('');
                          setConfirmEncPassword('');
                          setConfirmForceClear(false);
                          setEncFeedbackMsg(null);
                          setCloudIndexConflict(null);
                          setErrorMsg(null);
                          window.setTimeout(() => {
                            currentEncInputRef.current?.focus();
                            scrollInputIntoView(currentEncInputRef.current);
                          }, 50);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-[var(--fei-bg-surface)] border border-[var(--fei-border)] text-[12px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] transition-colors shrink-0 cursor-pointer"
                      >
                        关闭
                      </button>
                    </div>
                  </div>
                ) : hasEncryptionPassword && encEditMode === 'clear' ? (
                  <div className="rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] overflow-hidden">
                    <div className="flex items-center gap-2.5 pl-3.5 pr-2 h-10 border-b border-[var(--fei-border)]">
                      <span className="w-11 shrink-0 text-[12.5px] text-[var(--fei-text-muted)] select-none">
                        当前
                      </span>
                      <input
                        ref={currentEncInputRef}
                        type={showEncPassword ? 'text' : 'password'}
                        autoComplete="off"
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        value={currentEncPassword}
                        onFocus={(e) => scrollInputIntoView(e.currentTarget)}
                        onChange={(e) => {
                          setCurrentEncPassword(e.target.value);
                          setConfirmForceClear(false);
                          setCloudIndexConflict(null);
                          if (errorMsg) setErrorMsg(null);
                        }}
                        placeholder="输入当前加密密码（忘记可留空强制关闭）"
                        className="flex-1 min-w-0 bg-transparent text-[13px] font-code text-[var(--fei-text-primary)] placeholder:text-[var(--fei-text-muted)] outline-none select-text"
                      />
                      <button
                        type="button"
                        onClick={() => setShowEncPassword((v) => !v)}
                        aria-label={showEncPassword ? '隐藏加密密码' : '显示加密密码'}
                        className="w-7 h-7 inline-flex items-center justify-center rounded text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] shrink-0 transition-colors cursor-pointer"
                      >
                        {showEncPassword ? (
                          <EyeOff className="w-3.5 h-3.5" />
                        ) : (
                          <Eye className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>

                    <div className="px-3.5 py-2.5 space-y-2.5">
                      <p className="text-[11.5px] leading-relaxed text-[var(--fei-text-muted)]">
                        {encryptedDocCount > 0
                          ? `彻底关闭并清除加密密码。输入当前密码可将本机 ${encryptedDocCount} 篇已加密文档与云端索引安全转为明文（Wi-Fi 同步将同步停用）。`
                          : '彻底关闭并清除加密密码，并将云端目录索引转为明文保存（Wi-Fi 同步将同步停用）。'}
                      </p>

                      {currentEncPassword.trim() ? (
                        <button
                          type="button"
                          disabled={clearingEncPassword}
                          onClick={() => void handleClearEncPasswordAction({ force: false })}
                          className="w-full h-8 rounded-lg bg-[var(--fei-btn-primary-bg)] text-[var(--fei-btn-primary-text)] text-[12px] font-medium disabled:opacity-50 transition-colors cursor-pointer"
                        >
                          {clearingEncPassword ? '正在解除加密并同步…' : '确认关闭并清除密码'}
                        </button>
                      ) : confirmForceClear ? (
                        <div className="space-y-2 pt-0.5">
                          <p className="text-[11.5px] leading-relaxed text-[var(--fei-text-primary)]">
                            {lockedLocalEncryptedCount > 0
                              ? `强制关闭将清除本机加密密码并重建明文云端索引（不删除 The Daily 与 inbox 原文）；本机当前有 ${lockedLocalEncryptedCount} 篇未解密的旧密文文档将无法恢复。`
                              : '强制关闭将直接清除本机加密密码，把已读取的加密文档转为明文，并重建明文云端索引（不会删除 The Daily 与 inbox 原文）。'}
                          </p>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={clearingEncPassword}
                              onClick={() => void handleClearEncPasswordAction({ force: true })}
                              className="flex-1 h-8 rounded-lg bg-[var(--fei-btn-primary-bg)] text-[var(--fei-btn-primary-text)] text-[12px] font-medium disabled:opacity-50 transition-colors cursor-pointer"
                            >
                              {clearingEncPassword ? '正在清除…' : '确认强制清除'}
                            </button>
                            <button
                              type="button"
                              disabled={clearingEncPassword}
                              onClick={() => setConfirmForceClear(false)}
                              className="px-3 h-8 rounded-lg bg-[var(--fei-bg-surface)] border border-[var(--fei-border)] text-[12px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] transition-colors cursor-pointer"
                            >
                              取消
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={clearingEncPassword}
                          onClick={() => setConfirmForceClear(true)}
                          className="w-full h-8 rounded-lg bg-[var(--fei-bg-surface)] border border-[var(--fei-border)] text-[12px] text-[var(--fei-text-secondary)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] disabled:opacity-50 transition-colors cursor-pointer"
                        >
                          忘记密码，强制关闭并清除
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] divide-y divide-[var(--fei-border)] overflow-hidden">
                    {hasEncryptionPassword && encEditMode === 'change' && (
                      <div className="flex items-center gap-2.5 px-3.5 h-10">
                        <span className="w-11 shrink-0 text-[12.5px] text-[var(--fei-text-muted)] select-none">
                          当前
                        </span>
                        <input
                          ref={currentEncInputRef}
                          type={showEncPassword ? 'text' : 'password'}
                          autoComplete="off"
                          autoCapitalize="none"
                          autoCorrect="off"
                          spellCheck={false}
                          value={currentEncPassword}
                          onFocus={(e) => scrollInputIntoView(e.currentTarget)}
                          onChange={(e) => {
                            setCurrentEncPassword(e.target.value);
                            setCloudIndexConflict(null);
                            if (errorMsg) setErrorMsg(null);
                          }}
                          placeholder="输入当前加密密码"
                          className="flex-1 min-w-0 bg-transparent text-[13px] font-code text-[var(--fei-text-primary)] placeholder:text-[var(--fei-text-muted)] outline-none select-text"
                        />
                      </div>
                    )}

                    <div className="flex items-center gap-2.5 pl-3.5 pr-2 h-10">
                      <span className="w-11 shrink-0 text-[12.5px] text-[var(--fei-text-muted)] select-none">
                        {hasEncryptionPassword ? '新密码' : '密码'}
                      </span>
                      <input
                        ref={newEncInputRef}
                        type={showEncPassword ? 'text' : 'password'}
                        autoComplete="off"
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        value={newEncPassword}
                        onFocus={(e) => scrollInputIntoView(e.currentTarget)}
                        onChange={(e) => {
                          setNewEncPassword(e.target.value);
                          setCloudIndexConflict(null);
                          setEncFeedbackMsg(null);
                          if (errorMsg) setErrorMsg(null);
                        }}
                        placeholder={
                          !hasEncryptionPassword
                            ? '设置新密码，或输入已有云端密码（至少 6 位）'
                            : encEditMode === 'reset'
                            ? '输入原云端密码或全新密码（至少 6 位）'
                            : '输入新加密密码（至少 6 位）'
                        }
                        className="flex-1 min-w-0 bg-transparent text-[13px] font-code text-[var(--fei-text-primary)] placeholder:text-[var(--fei-text-muted)] outline-none select-text"
                      />
                      <button
                        type="button"
                        onClick={() => setShowEncPassword((v) => !v)}
                        aria-label={showEncPassword ? '隐藏加密密码' : '显示加密密码'}
                        className="w-7 h-7 inline-flex items-center justify-center rounded text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] shrink-0 transition-colors cursor-pointer"
                      >
                        {showEncPassword ? (
                          <EyeOff className="w-3.5 h-3.5" />
                        ) : (
                          <Eye className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>

                    <div className="flex items-center gap-2.5 px-3.5 h-10">
                      <span className="w-11 shrink-0 text-[12.5px] text-[var(--fei-text-muted)] select-none">
                        确认
                      </span>
                      <input
                        type={showEncPassword ? 'text' : 'password'}
                        autoComplete="off"
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        value={confirmEncPassword}
                        onFocus={(e) => scrollInputIntoView(e.currentTarget)}
                        onChange={(e) => {
                          setConfirmEncPassword(e.target.value);
                          setCloudIndexConflict(null);
                          if (errorMsg) setErrorMsg(null);
                        }}
                        placeholder={
                          hasEncryptionPassword ? '再次输入新密码' : '再次输入加密密码'
                        }
                        className="flex-1 min-w-0 bg-transparent text-[13px] font-code text-[var(--fei-text-primary)] placeholder:text-[var(--fei-text-muted)] outline-none select-text"
                      />
                    </div>
                  </div>
                )}

                {cloudIndexConflict && (
                  <div className="rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] px-3.5 py-2.5 space-y-2">
                    <p className="text-[12px] leading-relaxed text-[var(--fei-text-primary)]">
                      {cloudIndexConflict.message}
                      {cloudIndexConflict.kind === 'save' && lockedLocalEncryptedCount > 0 && (
                        <span>
                          {`（注意：本机另有 ${lockedLocalEncryptedCount} 篇未解密的旧密文文档，换用全新密码后将无法解开）`}
                        </span>
                      )}
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={savingSecurity || clearingEncPassword}
                        onClick={() => {
                          if (cloudIndexConflict.kind === 'clear') {
                            void handleClearEncPasswordAction({
                              force: false,
                              rebuildCloudManifest: true,
                            });
                          } else {
                            void commitSecuritySave({ rebuildCloudManifest: true });
                          }
                        }}
                        className="flex-1 h-8 px-2.5 rounded-lg bg-[var(--fei-btn-primary-bg)] text-[var(--fei-btn-primary-text)] text-[12px] font-medium disabled:opacity-50 transition-colors cursor-pointer"
                      >
                        {savingSecurity || clearingEncPassword
                          ? '处理中…'
                          : cloudIndexConflict.kind === 'clear'
                          ? '清除密码并重建明文索引'
                          : '用新密码并重建云端索引'}
                      </button>
                      <button
                        type="button"
                        disabled={savingSecurity || clearingEncPassword}
                        onClick={() => {
                          setCloudIndexConflict(null);
                          window.setTimeout(() => {
                            if (cloudIndexConflict.kind === 'clear') {
                              currentEncInputRef.current?.focus();
                            } else {
                              newEncInputRef.current?.focus();
                            }
                          }, 40);
                        }}
                        className="px-3 h-8 rounded-lg bg-[var(--fei-bg-surface)] border border-[var(--fei-border)] text-[12px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] transition-colors cursor-pointer"
                      >
                        返回修改
                      </button>
                    </div>
                  </div>
                )}

                {encEditMode !== 'clear' && (
                  <p className="px-0.5 text-[11.5px] leading-relaxed text-[var(--fei-text-muted)]">
                    {!hasEncryptionPassword
                      ? '首次使用可留空不加密，或设置新密码；若换机同步已有坚果云，直接输入原云端密码即可自动核验并合并，密码仅保存在本机安全密钥库，绝不上传。'
                      : encEditMode === 'change'
                      ? '修改密码将自动先用旧密码同步解密云端，再用新密码统一重加密本机与云端，不会丢失任何数据。'
                      : encEditMode === 'reset'
                      ? '无需旧密码；若输入原云端密码将自动合并恢复，若启用全新密码将在确认后自动重建云端索引。'
                      : '由系统安全密钥库加密保存在本机且不可查看，绝不上传云端；点击「关闭」可转为明文并彻底清除密码。'}
                  </p>
                )}

                {encFeedbackMsg && (
                  <p
                    className={`px-0.5 text-[12px] leading-relaxed ${
                      encFeedbackMsg.ok
                        ? 'text-[var(--fei-text-secondary)]'
                        : 'text-[var(--fei-text-primary)] font-medium'
                    }`}
                  >
                    {encFeedbackMsg.message}
                  </p>
                )}

                {errorMsg && (
                  <p className="px-0.5 text-[12px] text-[var(--fei-text-primary)]">{errorMsg}</p>
                )}
              </section>

              <LocalBackupSection
                hasEncryptionPassword={hasEncryptionPassword}
                onListSnapshots={onListLocalBackups}
                onExportBackup={onExportLocalBackup}
                onReadSnapshotBytes={onReadLocalBackupSnapshotBytes}
                onDeleteSnapshot={onDeleteLocalBackupSnapshot}
                onApplyRestore={async (parsed, strategy) => {
                  const res = await onApplyLocalBackupRestore(parsed, strategy);
                  if (res.ok && res.webDavConfig) {
                    setBaseUrl(res.webDavConfig.baseUrl || DEFAULT_JIANGUOYUN_URL);
                    setUsername(res.webDavConfig.username || '');
                    setPassword(res.webDavConfig.password || '');
                    const nextMaxKb = getEffectiveCloudSyncMaxSizeKb(res.webDavConfig);
                    setCloudSyncMaxSizeKb(nextMaxKb);
                    setCloudSyncSizeInput(String(nextMaxKb));
                  }
                  return res;
                }}
              />
            </>
          )}

          {/* 标签 4：工具（AI 朗读、直连传输、词典） */}
          {activeTab === 'tools' && (
            <>
              <TtsSettingsSection
                config={ttsConfig}
                onChange={onChangeTtsConfig}
                onPreview={onPreviewTts}
                isPreviewPlaying={isTtsPreviewPlaying}
                onStopPreview={onStopTtsPreview}
              />

              <section className="space-y-2">
                <h3 className="px-0.5 text-[13.5px] font-medium text-[var(--fei-text-primary)]">
                  直连
                </h3>

                <div className="rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] divide-y divide-[var(--fei-border)] overflow-hidden">
                  <div className="flex items-center justify-between gap-3 px-3.5 h-11">
                    <span className="text-[13.5px] font-medium text-[var(--fei-text-primary)]">
                      局域网网络磁盘
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={lanWebDavRunning}
                      aria-label="切换局域网网络磁盘"
                      disabled={lanWebDavLoading}
                      onClick={() => onToggleLanWebDav(!lanWebDavRunning)}
                      className={`relative inline-flex h-[22px] w-[40px] shrink-0 items-center rounded-full border transition-colors duration-150 disabled:opacity-50 cursor-pointer ${
                        lanWebDavRunning
                          ? 'bg-[var(--fei-switch-track-on)] border-[var(--fei-switch-track-on)]'
                          : 'bg-[var(--fei-switch-track-off)] border-[var(--fei-border-strong)]'
                      }`}
                    >
                      <span
                        className={`inline-block h-[16px] w-[16px] rounded-full transition-transform duration-150 ${
                          lanWebDavRunning
                            ? 'translate-x-[20px] bg-[var(--fei-switch-thumb-on)]'
                            : 'translate-x-[2px] bg-[var(--fei-switch-thumb-off)]'
                        }`}
                      />
                    </button>
                  </div>

                  {lanWebDavRunning && lanWebDavUrl && (
                    <div className="px-3.5 py-2.5 space-y-2">
                      <div className="space-y-1">
                        <div className="text-[11.5px] text-[var(--fei-text-muted)]">
                          {lanWebDavMdnsActive
                            ? '网络磁盘地址（推荐，多设备可共用同一盘符）'
                            : '网络磁盘地址（WebDAV）'}
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12.5px] font-code text-[var(--fei-text-primary)] truncate select-all">
                            {lanWebDavUrl}
                          </span>
                          <button
                            type="button"
                            onClick={() => onCopyLanWebDavText(lanWebDavUrl, '已复制网络磁盘地址')}
                            aria-label="复制网络磁盘地址"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[12px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] shrink-0 transition-colors cursor-pointer"
                          >
                            <Copy className="w-3.5 h-3.5" />
                            <span>复制</span>
                          </button>
                        </div>
                      </div>

                      {lanWebDavIpUrl && lanWebDavIpUrl !== lanWebDavUrl && (
                        <div className="space-y-1 pt-1.5 border-t border-[var(--fei-border)]">
                          <div className="text-[11px] text-[var(--fei-text-muted)]">
                            备用 IP 地址（当前路由器不支持 .local 域名时使用）
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[12px] font-code text-[var(--fei-text-secondary)] truncate select-all">
                              {lanWebDavIpUrl}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                onCopyLanWebDavText(lanWebDavIpUrl, '已复制备用 IP 地址')
                              }
                              aria-label="复制备用 IP 地址"
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[12px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] shrink-0 transition-colors cursor-pointer"
                            >
                              <Copy className="w-3.5 h-3.5" />
                              <span>复制</span>
                            </button>
                          </div>
                        </div>
                      )}

                      <p className="text-[11px] leading-relaxed text-[var(--fei-text-muted)]">
                        在资源管理器中右击「此电脑」→ 选择「网络映射驱动器」，如 W: 并粘贴上方地址
                      </p>

                      {lanWebDavSupported && !lanWebDavKeepAlive.ignoringBatteryOptimizations && (
                        <div className="pt-1.5 border-t border-[var(--fei-border)]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] leading-snug text-[var(--fei-text-secondary)]">
                              建议设为电池无限制，防止息屏或切后台时断连
                            </span>
                            <button
                              type="button"
                              onClick={onRequestLanWebDavBatteryUnrestricted}
                              className="px-2 py-1 rounded-md border border-[var(--fei-border-strong)] text-[11.5px] text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] shrink-0 transition-colors cursor-pointer"
                            >
                              去设置
                            </button>
                          </div>
                        </div>
                      )}

                      <p className="text-[11px] leading-relaxed text-[var(--fei-text-muted)] pt-1.5 border-t border-[var(--fei-border)]">
                        支持在电脑端直接编辑、新建、删除、重命名与移动；仅支持单层文件夹，加密文档在电脑端自动隐藏。同
                        Wi-Fi
                        下仅允许一台设备开启（新设备开启前会自动检测并避让）；已启用后台与息屏保活，切离当前
                        Wi-Fi 或连续 3 小时无访问将自动关闭。
                      </p>
                    </div>
                  )}
                </div>

                <div className="rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] divide-y divide-[var(--fei-border)] overflow-hidden">
                  <div className="flex items-center justify-between gap-3 px-3.5 h-11">
                    <span className="text-[13.5px] font-medium text-[var(--fei-text-primary)]">
                      电脑直连
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={lanRunning}
                      aria-label="切换电脑直连"
                      disabled={lanLoading}
                      onClick={() => onToggleLan(!lanRunning)}
                      className={`relative inline-flex h-[22px] w-[40px] shrink-0 items-center rounded-full border transition-colors duration-150 disabled:opacity-50 cursor-pointer ${
                        lanRunning
                          ? 'bg-[var(--fei-switch-track-on)] border-[var(--fei-switch-track-on)]'
                          : 'bg-[var(--fei-switch-track-off)] border-[var(--fei-border-strong)]'
                      }`}
                    >
                      <span
                        className={`inline-block h-[16px] w-[16px] rounded-full transition-transform duration-150 ${
                          lanRunning
                            ? 'translate-x-[20px] bg-[var(--fei-switch-thumb-on)]'
                            : 'translate-x-[2px] bg-[var(--fei-switch-thumb-off)]'
                        }`}
                      />
                    </button>
                  </div>

                  {lanRunning && lanUrl && (
                    <div className="px-3.5 py-2.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12.5px] font-code text-[var(--fei-text-primary)] truncate select-all">
                          {lanUrl}
                        </span>
                        <button
                          type="button"
                          onClick={() => onCopyLanUrl(lanUrl)}
                          aria-label="复制直连地址"
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[12px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] shrink-0 transition-colors cursor-pointer"
                        >
                          <Copy className="w-3.5 h-3.5" />
                          <span>复制</span>
                        </button>
                      </div>
                      <p className="text-[11.5px] leading-relaxed text-[var(--fei-text-muted)]">
                        手机与电脑连入同一 Wi-Fi，在电脑浏览器打开上方地址即可管理文档或传书
                        {hasEncryptionPassword ? '（需输入加密密码验证）' : ''}
                      </p>
                    </div>
                  )}
                </div>
              </section>

              <section className="space-y-2">
              <div className="flex items-center justify-between gap-2 px-0.5">
                <h3 className="text-[13.5px] font-medium text-[var(--fei-text-primary)]">
                  词典
                </h3>
                <input
                  ref={dictFileInputRef}
                  type="file"
                  multiple
                  onChange={handleDictFileChange}
                  className="hidden"
                />
                <input
                  ref={dictCssInputRef}
                  type="file"
                  onChange={handleDictCssFileChange}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => dictFileInputRef.current?.click()}
                  disabled={dictImporting}
                  className="h-7 px-2.5 rounded-lg inline-flex items-center gap-1 text-[12px] font-medium border border-[var(--fei-border)] bg-[var(--fei-bg-subtle)] text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] disabled:opacity-60 transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" strokeWidth={1.75} />
                  <span>{dictImporting ? '解析中…' : '导入词库'}</span>
                </button>
              </div>

              {dictErrorMsg && (
                <div className="px-3 py-2 rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] text-[12px] text-[var(--fei-text-primary)] leading-relaxed">
                  {dictErrorMsg}
                </div>
              )}

              <div className="rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] overflow-hidden">
                {dictionaries.length === 0 ? (
                  <div className="px-3.5 py-6 text-center text-[12px] leading-relaxed text-[var(--fei-text-muted)]">
                    暂未导入词典，支持导入 .mdx 词库及配套 .css 样式文件
                  </div>
                ) : (
                  <div
                    ref={dictListRef}
                    className="max-h-[340px] overflow-y-auto divide-y divide-[var(--fei-border)]"
                  >
                    {dictionaries.map((dict) => {
                      const isActive = dict.id === activeDictId;
                      const isBusy = busyDictId === dict.id;
                      const isDraggingThis = draggingDictId === dict.id;
                      const canReorder = dictionaries.length > 1;
                      const displayName = stripDictExt(dict.fileName) || dict.title;
                      return (
                        <div
                          key={dict.id}
                          ref={(el) => {
                            dictRowRefs.current.set(dict.id, el);
                          }}
                          onPointerDown={(e) => handleDictRowPointerDown(e, dict.id)}
                          onContextMenu={(e) => e.preventDefault()}
                          onClick={() => {
                            if (suppressDictClickRef.current) return;
                            onSelectDict(dict.id);
                          }}
                          title={canReorder ? '点击设为优先词典，长按或拖动可调整词典顺序' : undefined}
                          className={`flex items-center gap-2.5 px-3.5 py-2 min-h-[42px] cursor-pointer select-none transition-colors ${
                            isDraggingThis
                              ? 'bg-[var(--fei-bg-selected)] ring-1 ring-inset ring-[var(--fei-border-strong)] shadow-sm eink:shadow-none opacity-95 relative z-10'
                              : isActive
                                ? 'bg-[var(--fei-bg-selected)]'
                                : 'hover:bg-[var(--fei-bg-hover)]'
                          }`}
                        >

                          <div className="w-4 h-4 flex items-center justify-center shrink-0 text-[var(--fei-text-primary)]">
                            {isActive ? (
                              <Check className="w-3.5 h-3.5" strokeWidth={2} />
                            ) : (
                              <BookA
                                className="w-3.5 h-3.5 text-[var(--fei-text-muted)]"
                                strokeWidth={1.65}
                              />
                            )}
                          </div>

                          <div className="flex-1 min-w-0">
                            <div className="text-[13px] font-medium text-[var(--fei-text-primary)] truncate">
                              {displayName}
                            </div>
                          </div>

                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={(e) => {
                                e.stopPropagation();
                                pendingCssDictIdRef.current = dict.id;
                                dictCssInputRef.current?.click();
                              }}
                              title={dict.cssFileName ? '替换配套 .css 样式' : '导入配套 .css 样式'}
                              aria-label={`为 ${displayName} 导入样式`}
                              className="h-7 px-1.5 inline-flex items-center gap-1 rounded-lg text-[11.5px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] transition-colors disabled:opacity-50"
                            >
                              <FileCode2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                              <span>{dict.cssFileName ? '换样式' : '样式'}</span>
                            </button>

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={async (e) => {
                                e.stopPropagation();
                                setBusyDictId(dict.id);
                                setDictErrorMsg(null);
                                try {
                                  await onDeleteDict(dict.id);
                                } catch (err) {
                                  setDictErrorMsg(
                                    err instanceof Error ? err.message : '删除词典失败'
                                  );
                                } finally {
                                  setBusyDictId(null);
                                }
                              }}
                              title="移除词库"
                              aria-label={`移除词库 ${displayName}`}
                              className="w-7 h-7 inline-flex items-center justify-center rounded-lg text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] transition-colors shrink-0 disabled:opacity-50"
                            >
                              <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
              {dictionaries.length > 1 && (
                <p className="px-0.5 text-[11px] leading-relaxed text-[var(--fei-text-muted)]">
                  点击词典可设为优先词典，长按词典行拖动可调整顺序。
                </p>
              )}
              </section>
            </>
          )}

          {/* 标签 5：回收（30天回收站） */}
          {activeTab === 'trash' && (
            <section className="space-y-2.5">
              <div className="flex items-center justify-between gap-2 px-0.5 min-h-[28px]">
                <span className="text-[12px] text-[var(--fei-text-muted)]">
                  30天后删文 · 音频3天清理
                  {trashAudioBytes > 0
                    ? `（约 ${
                        trashAudioBytes >= 1024 * 1024
                          ? `${(trashAudioBytes / (1024 * 1024)).toFixed(trashAudioBytes >= 100 * 1024 * 1024 ? 0 : 1)} MB`
                          : `${Math.max(1, Math.round(trashAudioBytes / 1024))} KB`
                      }）`
                    : ''}
                </span>

                {hasTrashItems &&
                  (confirmEmptyTrash ? (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          onEmptyTrash();
                          setTrashAudioBytes(0);
                          setConfirmEmptyTrash(false);
                        }}
                        className="h-7 px-2.5 rounded-lg bg-[var(--fei-bg-subtle)] border border-[var(--fei-border-strong)] text-[var(--fei-text-primary)] text-[12px] font-medium hover:bg-[var(--fei-bg-selected)] transition-colors whitespace-nowrap cursor-pointer"
                      >
                        确认清空
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmEmptyTrash(false)}
                        className="h-7 px-2 rounded-lg text-[12px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] transition-colors whitespace-nowrap cursor-pointer"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmEmptyTrash(true)}
                      className="h-7 px-2.5 rounded-lg text-[12px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] transition-colors whitespace-nowrap cursor-pointer"
                    >
                      清空
                    </button>
                  ))}
              </div>

              {!hasTrashItems ? (
                <div className="py-12 px-4 flex flex-col items-center justify-center text-center space-y-2.5">
                  <Trash2
                    className="w-8 h-8 text-[var(--fei-text-muted)] opacity-55"
                    strokeWidth={1.5}
                  />
                  <div className="text-[14px] text-[var(--fei-text-primary)]">
                    回收站为空
                  </div>
                  <p className="text-[12px] leading-relaxed text-[var(--fei-text-muted)] max-w-[260px]">
                    在目录界面选中文档或目录，点击底部工具栏的删除图标即可移入回收站
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {deletedFolders.map((folder) => {
                    const childDocs = docsByDeletedFolder.get(folder.id) || [];
                    return (
                      <div
                        key={folder.id}
                        className="rounded-xl bg-[var(--fei-bg-subtle)]/65 border border-[var(--fei-border)] overflow-hidden"
                      >
                        <div className="flex items-center gap-2 px-3 py-2.5 min-h-[44px]">
                          <Folder
                            className="w-4 h-4 text-[var(--fei-text-muted)] shrink-0"
                            strokeWidth={1.75}
                          />
                          <div className="flex-1 min-w-0">
                            <div className="text-[14px] font-medium text-[var(--fei-text-primary)] truncate">
                              {folder.name}
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => onRestoreFolder(folder.id)}
                            title="恢复目录及其中文档"
                            aria-label={`恢复目录 ${folder.name}`}
                            className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] transition-colors shrink-0 cursor-pointer"
                          >
                            <RotateCcw className="w-4 h-4" strokeWidth={1.75} />
                          </button>
                        </div>

                        {childDocs.length > 0 && (
                          <div className="border-t border-[var(--fei-border)] divide-y divide-[var(--fei-border)]/70 bg-[var(--fei-bg)]/45">
                            {childDocs.map((doc) => (
                              <div
                                key={doc.id}
                                className="flex items-center gap-2 pl-8 pr-3 py-2 min-h-[38px]"
                              >
                                <FileText
                                  className="w-3.5 h-3.5 text-[var(--fei-text-muted)] shrink-0"
                                  strokeWidth={1.75}
                                />
                                <span className="flex-1 min-w-0 text-[13px] text-[var(--fei-text-primary)] truncate">
                                  {doc.title || '无标题文档'}
                                </span>
                                {doc.encrypted && (
                                  <span
                                    aria-label="已加密"
                                    className="text-[13px] font-code text-[var(--fei-text-muted)] shrink-0"
                                  >
                                    *
                                  </span>
                                )}
                                <button
                                  type="button"
                                  onClick={() => onRestoreDoc(doc.id)}
                                  title="单独恢复该文档"
                                  aria-label={`恢复文档 ${doc.title || '无标题文档'}`}
                                  className="w-7 h-7 inline-flex items-center justify-center rounded text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] transition-colors shrink-0 cursor-pointer"
                                >
                                  <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.75} />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {standaloneDeletedDocs.map((doc) => {
                    const originFolder = doc.folderId
                      ? folderNameMap.get(doc.folderId)
                      : undefined;
                    return (
                      <div
                        key={doc.id}
                        className="flex items-center gap-2 px-3 py-2.5 min-h-[44px] rounded-xl bg-[var(--fei-bg-subtle)]/45 border border-[var(--fei-border)]/70 hover:bg-[var(--fei-bg-hover)] transition-colors"
                      >
                        <FileText
                          className="w-4 h-4 text-[var(--fei-text-muted)] shrink-0"
                          strokeWidth={1.75}
                        />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-[14px] text-[var(--fei-text-primary)] truncate">
                              {doc.title || '无标题文档'}
                            </span>
                            {doc.encrypted && (
                              <span
                                aria-label="已加密"
                                className="text-[13px] font-code text-[var(--fei-text-muted)] shrink-0"
                              >
                                *
                              </span>
                            )}
                          </div>
                          {originFolder && (
                            <div className="text-[11.5px] text-[var(--fei-text-muted)] mt-0.5 truncate">
                              原目录：{originFolder}
                            </div>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => onRestoreDoc(doc.id)}
                          title="恢复文档"
                          aria-label={`恢复文档 ${doc.title || '无标题文档'}`}
                          className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] transition-colors shrink-0 cursor-pointer"
                        >
                          <RotateCcw className="w-4 h-4" strokeWidth={1.75} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}
        </div>

        {/* Pinned Save/Cancel Footer (shown on Security tab or when Security edits are unsaved) */}
        {showSaveFooter && (
          <div className="px-4 py-3 border-t border-[var(--fei-border)] flex items-center gap-2.5 shrink-0 select-none">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 h-9 rounded-xl bg-[var(--fei-bg-subtle)] text-[13px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] transition-colors select-none cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={savingSecurity || clearingEncPassword}
              className="flex-1 h-9 rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] text-[13px] font-medium text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] disabled:opacity-50 transition-colors select-none cursor-pointer"
            >
              {savingSecurity ? '保存中…' : clearingEncPassword ? '处理中…' : '保存'}
            </button>
          </div>
        )}
      </form>

      {pendingUnsubscribeConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setPendingUnsubscribeConfirm(null)}
          className="fixed inset-0 z-50 bg-black/20 eink:bg-black/40 flex items-center justify-center p-5"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[310px] rounded-2xl bg-[var(--fei-bg)] border border-[var(--fei-border)] shadow-lg eink:shadow-none p-4 space-y-3 select-none"
          >
            <div className="space-y-1.5">
              <div className="text-[14px] font-medium text-[var(--fei-text-primary)] leading-snug">
                {pendingUnsubscribeConfirm.kind === 'remove-custom-rss'
                  ? `移除「${pendingUnsubscribeConfirm.name}」？`
                  : `取消订阅「${pendingUnsubscribeConfirm.name}」？`}
              </div>
              <p className="text-[12px] leading-relaxed text-[var(--fei-text-muted)]">
                {(() => {
                  const isPodcast = pendingUnsubscribeConfirm.kind === 'podcast';
                  const unit = isPodcast ? '期' : '篇';
                  const { removableCount, protectedCount } = pendingUnsubscribeConfirm;
                  if (removableCount > 0 && protectedCount === 0) {
                    return isPodcast
                      ? `将清理目录内 ${removableCount} 期内容及本地音频，并移除该目录（文稿可从回收站找回）。`
                      : `将清理目录内 ${removableCount} 篇文章并移除该目录（可从回收站找回）。`;
                  }
                  if (removableCount > 0 && protectedCount > 0) {
                    return isPodcast
                      ? `将清理 ${removableCount} 期普通内容及对应音频；原目录与 ${protectedCount} 期收藏、笔记或手动文档会保留。`
                      : `将清理 ${removableCount} 篇普通文章；原目录与 ${protectedCount} 篇收藏、笔记或手动文档会保留。`;
                  }
                  return `目录内 ${protectedCount} ${unit}均为收藏、笔记或手动文档，取消后将停止更新并保留原目录与内容。`;
                })()}
              </p>
            </div>
            <div className="flex items-center gap-2 pt-0.5">
              <button
                type="button"
                onClick={() => setPendingUnsubscribeConfirm(null)}
                className="flex-1 h-8 rounded-lg bg-[var(--fei-bg-subtle)] text-[12.5px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] transition-colors cursor-pointer"
              >
                保留
              </button>
              <button
                type="button"
                onClick={handleConfirmPendingUnsubscribe}
                className="flex-1 h-8 rounded-lg bg-[var(--fei-bg-subtle)] border border-[var(--fei-border-strong)] text-[12.5px] font-medium text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] transition-colors cursor-pointer"
              >
                {pendingUnsubscribeConfirm.kind === 'remove-custom-rss' ? '确认移除' : '确认取消'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
