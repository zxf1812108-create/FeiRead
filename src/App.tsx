import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  FileInput,
  FolderPlus,
  Lock,
  LockOpen,
  Music2,
  Paperclip,
  Scissors,
  Settings,
  Trash,
  Undo2,
} from 'lucide-react';
import { useAiTtsPlayer } from './hooks/useAiTtsPlayer';
import {
  loadPlaybackHighlightStyle,
  loadTtsConfig,
  PlaybackHighlightStyle,
  savePlaybackHighlightStyle,
  saveTtsConfig,
  TtsConfig,
} from './utils/ttsService';
import { AudioBindModal } from './components/AudioBindModal';
import {
  DocAudioBinding,
  formatAudioTime,
  getActiveSubtitleAnchorRange,
} from './utils/audioAlignment';
import { ASR_PRESETS, loadAsrConfig } from './utils/audioTranscription';
import {
  deleteDocAudioBinding,
  getDocAudioBinding,
  listBoundAudioDocIds,
  saveDocAudioBinding,
  saveWebAudioBlob,
} from './utils/audioStorage';
import { ImportModal, ImportedAudioDocPayload } from './components/ImportModal';
import {
  applyLocalBackupRestore,
  buildLocalBackupZip,
  deleteLocalBackupSnapshot,
  downloadBackupBytes,
  formatBackupSize,
  listLocalBackupSnapshots,
  LocalBackupSnapshotMeta,
  ParsedLocalBackupPreview,
  readLocalBackupSnapshotBytes,
  RestoreStrategy,
  runDailyAutoBackupIfDue,
  saveLocalBackupSnapshot,
} from './utils/localBackup';
import { InputPastePopover } from './components/InputPastePopover';
import { MdictLookupPopup, MdictLookupPopupHandle } from './components/MdictLookupPopup';
import {
  DocReadMetrics,
  DocViewStateSnapshot,
  MdictPhraseProbeOutcome,
  MinimalDocView,
  MinimalDocViewHandle,
} from './components/MinimalDocView';
import { NoteAnchorTarget, ReadingNotePopover } from './components/ReadingNotePopover';
import {
  DragPayload,
  InsertPosition,
  MinimalTreeView,
  MinimalTreeViewHandle,
  TreeSelection,
} from './components/MinimalTreeView';
import {
  StorageFolderConfirmResult,
  StorageFolderModal,
} from './components/StorageFolderModal';
import { SyncModal } from './components/SyncModal';
import {
  checkAndPullExternalLocalFsChanges,
  getEncryptedDocRelPaths,
  resetLocalFsSyncManifest,
  sanitizeFsName,
  saveLocalImageFiles,
  scanAndMergeFromLocalFs,
  subscribeLocalStorageResume,
  syncWorkspaceToLocalFs,
  verifyLocalStorageReady,
} from './utils/localFs';
import {
  ArticleDoc,
  FolderCategory,
  FolderNode,
  MdictDictionarySummary,
  MdictLookupResult,
  PurgedSyncRecords,
  QuotaStats,
  ReaderKeepScreenOnMinutes,
  ReadingNote,
  SyncedFetchSubscriptions,
  SyncedTreeState,
  WebDavConfig,
} from './types';
import { computeOrderedInsertOrder, getFrontOrderStart } from './utils/docOrdering';
import { extractSyncedFetchSubscriptions } from './utils/fetchSubscriptionSync';
import {
  insertFolderAtCategoryEnd,
  migrateLegacyFoldersByCategoryOnce,
  resolveFolderCategory,
} from './utils/folderCategory';
import { CustomRssFeed } from './utils/rssSubscriptions';
import {
  getActiveNotes,
  notesSignature,
  relocateNotesAfterContentEdit,
  sanitizeNotesList,
} from './utils/notes';
import {
  attachMdictCss,
  deleteMdictDictionary,
  importMdictFile,
  listMdictDictionaries,
  reorderMdictDictionaries,
  stripDictExt,
} from './utils/mdictStorage';
import {
  invalidateMdictWorkerCache,
  lookupMdictWordProgressive,
  prewarmMdictWorker,
  searchMdictHeadwordsAsync,
} from './utils/mdictClient';
import {
  applyThemeMode,
  AppThemeMode,
  DEFAULT_LAN_WEBDAV_PATH,
  DEFAULT_READER_SETTINGS,
  dedupeDocsById,
  loadActiveMdictId,
  loadDocs,
  loadFolders,
  loadFoldersDirty,
  loadLastOpenedDocId,
  loadPurgedSyncRecords,
  loadQuotaStats,
  loadReaderSettings,
  loadStorageDirConfig,
  loadTheme,
  loadTreeToolbarOrder,
  loadTreeViewState,
  loadWebDavConfig,
  MAX_DOC_FONT_SIZE,
  MIN_DOC_FONT_SIZE,
  normalizeKeepScreenOnMinutes,
  saveActiveMdictId,
  saveDocs,
  formatCloudSizeLimitLabel,
  getEffectiveCloudSyncMaxSizeKb,
  saveFolders,
  saveFoldersDirty,
  saveLastOpenedDocId,
  savePurgedSyncRecords,
  saveQuotaStats,
  saveReaderSettings,
  saveStorageDirConfig,
  saveTheme,
  saveTreeToolbarOrder,
  saveTreeViewState,
  saveWebDavConfig,
  StorageDirectoryConfig,
  TreeToolbarIconId,
} from './utils/storage';
import {
  ExtractedEbookImage,
  isEbookFile,
  isSupportedImportFile,
  parseEbookFile,
} from './utils/ebookParser';
import {
  extractExcerpt,
  getByteSize,
  readTextFileSmart,
  sha256Hex,
} from './utils/textParser';
import {
  INBOX_FOLDER_ID,
  isReservedInboxName,
  resolveDuplicateDocImport,
} from './utils/inbox';
import { pruneExpiredPurgedRecords, purgeExpiredTrash } from './utils/trash';
import {
  fetchRemoteDocBody,
  isDocBodyMissing,
  probeRemoteManifestPassword,
  resetRemoteManifestOnWebDav,
  runAutoMetadataProgressSync,
} from './utils/webdavSync';
import {
  applyWifiReceivedDocToDocs,
  computeWifiSyncFingerprint,
  isWifiSyncNativeAvailable,
  runWifiBidirectionalSync,
  startWifiSyncHost,
  updateWifiSyncStateHash,
  WifiDocBodyPayload,
  WifiPeer,
  WifiServerInfo,
} from './utils/wifiSync';
import {
  LanDirectAction,
  pushLanDirectState,
  startLanDirectServer,
  stopLanDirectServer,
  subscribeLanDirectActions,
} from './utils/lanDirect';
import {
  getLanWebDavKeepAliveStatus,
  getLanWebDavStatus,
  isLanWebDavNativeAvailable,
  isLanWebDavWriteBusyNow,
  LanWebDavKeepAliveStatus,
  LanWebDavRenameRecord,
  requestLanWebDavIgnoreBatteryOptimizations,
  startLanWebDavServer,
  stopLanWebDavServer,
  subscribeLanWebDavChanges,
  subscribeLanWebDavStopped,
  updateLanWebDavHiddenPaths,
} from './utils/lanWebdav';
import { hydrateDocBodiesFromIdb } from './utils/docBodyStorage';
import {
  clearEncryptionPassword,
  getEncryptionPasswordEpoch,
  getRuntimeEncryptionPassword,
  initSecureSecretStore,
  saveEncryptionPassword,
  verifyEncryptionPassword,
} from './utils/secureSecret';
import { useWhistleWakeLock } from './hooks/useWhistleWakeLock';
import { useReaderWakeLock } from './hooks/useReaderWakeLock';
import { useExternalFileImport } from './hooks/useExternalFileImport';
import { moveNativeAppToBackground, subscribeNativeSystemBack } from './utils/readerNative';
import { useDocAudioPlayer } from './hooks/useDocAudioPlayer';
import { audioStateSignature, SyncedAudioState } from './utils/audioSync';
import { usePodcastManager } from './hooks/usePodcastManager';
import { usePodcastSubscriptions } from './hooks/usePodcastSubscriptions';
import { useRssSubscriptions } from './hooks/useRssSubscriptions';
import {
  extractBackupAnchorText,
  extractReadAnchorText,
  relocateCharOffsetByAnchor,
  relocateOffsetAfterContentEdit,
  resolveComparableProgressPercent,
} from './utils/progressSync';
import { ProgressConflictModal } from './components/ProgressConflictModal';

type MainView = 'tree' | 'doc';

type SilentAutoSyncResult =
  | { status: 'skipped'; reason?: string }
  | { status: 'offline' }
  | { status: 'auth-error' }
  | { status: 'decrypt-error'; message: string }
  | { status: 'rate-limited' }
  | { status: 'error'; message?: string }
  | {
      status: 'ok';
      didPull: boolean;
      didPush: boolean;
      addedDocsCount: number;
      oversizedInboxCount: number;
      unsupportedInboxCount: number;
      skippedDuplicateInboxCount: number;
      dropboxError?: string;
    };

type MdictHistoryEntry = {
  queryWord: string;
  dictId: string | null;
  scrollTop: number;
};

const AUTO_PROGRESS_SYNC_INTERVAL_MS = 60 * 1000;
const AUTO_PROGRESS_DEBOUNCE_MS = 3 * 1000;
const AUTO_PROGRESS_MIN_INTERVAL_MS = 30 * 1000;
const AUTO_TREE_POLL_INTERVAL_MS = 45 * 1000;
const AUTO_CATALOG_DEBOUNCE_MS = 2000;
const AUTO_PULL_COOLDOWN_MS = 15_000;
const AUTO_SYNC_BACKOFF_STEPS_MS = [30_000, 60_000, 180_000, 300_000];
const TOOLBAR_TOAST_DURATION_MS = 1200;
const MAX_TOAST_DURATION_MS = 1600;
const TOOLBAR_LONG_PRESS_MS = 380;

// Insert-below icon depicting placing the cut folder/article beneath the currently selected row
const InsertBelowIcon: React.FC<{ className?: string; strokeWidth?: number }> = ({
  className = 'w-[22px] h-[22px]',
  strokeWidth = 1.8,
}) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={strokeWidth}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <path d="M5 4h14" />
    <path d="M12 7.5V13" />
    <path d="m9.5 10.5 2.5 2.5 2.5-2.5" />
    <rect x="5" y="16.5" width="14" height="3.8" rx="1.2" />
  </svg>
);

function formatAdaptiveProgressPercent(progress: number, decimals: number): string {
  const clamped = Math.min(100, Math.max(0, Number.isFinite(progress) ? progress : 0));
  if (clamped <= 0) return '0%';
  if (clamped >= 100) return '100%';
  const safeDecimals = Math.min(3, Math.max(0, Math.round(decimals)));
  const factor = 10 ** safeDecimals;
  const rounded = Math.round(clamped * factor) / factor;
  if (rounded <= 0) return '0%';
  if (rounded >= 100) {
    return safeDecimals === 0 ? '99%' : `${(100 - 1 / factor).toFixed(safeDecimals)}%`;
  }
  return `${rounded.toFixed(safeDecimals)}%`;
}

export default function App() {
  const [folders, setFolders] = useState<FolderNode[]>(() => loadFolders());
  const [docs, setDocs] = useState<ArticleDoc[]>(() => loadDocs());
  const [docBodiesHydrated, setDocBodiesHydrated] = useState(false);
  const docBodiesHydratedRef = useRef(false);
  const startupLocalFsVerifiedRef = useRef(false);
  const [foldersDirty, setFoldersDirty] = useState<boolean>(() => loadFoldersDirty());
  const [purgedRecords, setPurgedRecords] = useState<PurgedSyncRecords>(() =>
    loadPurgedSyncRecords()
  );
  const [webDavConfig, setWebDavConfig] = useState<WebDavConfig>(() => loadWebDavConfig());
  const [quotaStats, setQuotaStats] = useState<QuotaStats>(() => loadQuotaStats());

  const initialTreeState = useMemo(() => loadTreeViewState(), []);

  const [mainView, setMainView] = useState<MainView>('tree');
  const [selectedDocId, setSelectedDocId] = useState<string | null>(() => loadLastOpenedDocId());
  const [liveReadProgress, setLiveReadProgress] = useState<number>(0);
  const [treeToolbarOrder, setTreeToolbarOrder] = useState<TreeToolbarIconId[]>(() =>
    loadTreeToolbarOrder()
  );
  const [draggingToolbarIconId, setDraggingToolbarIconId] = useState<string | null>(null);

  const [collapsedFolderIds, setCollapsedFolderIds] = useState<string[]>(
    () => initialTreeState.collapsedIds
  );
  const [treeScrollTop, setTreeScrollTop] = useState<number>(() => initialTreeState.scrollTop);
  const [treeStateUpdatedAt, setTreeStateUpdatedAt] = useState<number>(
    () => initialTreeState.updatedAt
  );
  const [activeTarget, setActiveTarget] = useState<TreeSelection | null>(
    () => initialTreeState.activeTarget
  );
  const [cutItem, setCutItem] = useState<TreeSelection | null>(null);
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [cutDocIds, setCutDocIds] = useState<string[]>([]);
  const [pickCutMode, setPickCutMode] = useState(false);

  const selectedDocIdSet = useMemo(() => new Set(selectedDocIds), [selectedDocIds]);
  const cutDocIdSet = useMemo(() => new Set(cutDocIds), [cutDocIds]);
  const hasActiveCut = Boolean(cutItem) || cutDocIds.length > 0;
  const isMultiSelectMode = selectedDocIds.length > 0 && !hasActiveCut;

  useEffect(() => {
    const liveIds = new Set(docs.filter((d) => !d.deleted).map((d) => d.id));
    setSelectedDocIds((prev) => {
      if (prev.length === 0) return prev;
      const next = prev.filter((id) => liveIds.has(id));
      return next.length === prev.length ? prev : next;
    });
    setCutDocIds((prev) => {
      if (prev.length === 0) return prev;
      const next = prev.filter((id) => liveIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [docs]);

  const [storageDir, setStorageDir] = useState<StorageDirectoryConfig>(() =>
    loadStorageDirConfig()
  );
  const [showStorageFolderModal, setShowStorageFolderModal] = useState(false);
  const [storageModalSubtitle, setStorageModalSubtitle] = useState<string | undefined>(undefined);
  const [localFsReady, setLocalFsReady] = useState(false);
  const [startupLocalFsCheckDone, setStartupLocalFsCheckDone] = useState(false);
  const [showSyncModal, setShowSyncModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [boundAudioDocIds, setBoundAudioDocIds] = useState<Set<string>>(() => new Set());
  const [treeAudioModalTarget, setTreeAudioModalTarget] = useState<{
    doc: ArticleDoc;
    binding: DocAudioBinding | null;
  } | null>(null);
  const [notePopoverState, setNotePopoverState] = useState<{
    initialNoteId: string | null;
    defaultAnchor: NoteAnchorTarget;
  } | null>(null);
  const [outlineReturnPos, setOutlineReturnPos] = useState<{
    charOffset: number;
    readProgress: number;
  } | null>(null);
  const [fontSize, setFontSize] = useState<number>(() => {
    const raw = loadReaderSettings().fontSize;
    if (!Number.isFinite(raw)) return DEFAULT_READER_SETTINGS.fontSize;
    return Math.min(MAX_DOC_FONT_SIZE, Math.max(MIN_DOC_FONT_SIZE, Math.round(raw)));
  });
  const [autoHyphenate, setAutoHyphenate] = useState<boolean>(
    () => loadReaderSettings().autoHyphenate ?? true
  );
  const [showWhistleButton, setShowWhistleButton] = useState<boolean>(
    () => Boolean(loadReaderSettings().showWhistleButton)
  );
  const [ttsConfig, setTtsConfig] = useState<TtsConfig>(() => loadTtsConfig());
  const [playbackHighlightStyle, setPlaybackHighlightStyle] = useState<PlaybackHighlightStyle>(
    () => loadPlaybackHighlightStyle()
  );
  const handleChangePlaybackHighlightStyle = useCallback((next: PlaybackHighlightStyle) => {
    setPlaybackHighlightStyle(next);
    savePlaybackHighlightStyle(next);
  }, []);
  const [pendingEncryptedTts, setPendingEncryptedTts] = useState<
    | { kind: 'selection'; text: string }
    | { kind: 'page'; content: string; startOffset: number }
    | null
  >(null);
  const handleChangeTtsConfig = useCallback((next: TtsConfig) => {
    setTtsConfig(next);
    saveTtsConfig(next);
  }, []);
  const allRssFolderIdsRef = useRef<Set<string>>(new Set());
  const customRssFeedsRef = useRef<CustomRssFeed[]>([]);
  const [keepScreenOnMinutes, setKeepScreenOnMinutes] = useState<ReaderKeepScreenOnMinutes>(() =>
    normalizeKeepScreenOnMinutes(loadReaderSettings().keepScreenOnMinutes)
  );
  const [docOverlayOpen, setDocOverlayOpen] = useState<boolean>(false);
  const [liveProgressDecimals, setLiveProgressDecimals] = useState<number>(0);
  const [mdictDicts, setMdictDicts] = useState<MdictDictionarySummary[]>([]);
  const [activeMdictId, setActiveMdictId] = useState<string | null>(() => loadActiveMdictId());
  const [mdictLookup, setMdictLookup] = useState<{
    queryWord: string;
    placement: 'top' | 'bottom';
    loading: boolean;
    results: MdictLookupResult[];
    currentIndex: number;
    suggestions: string[];
    error: string | null;
    history: MdictHistoryEntry[];
    restoreScrollTop: number | null;
  } | null>(null);
  const mdictLookupRef = useRef(mdictLookup);
  mdictLookupRef.current = mdictLookup;
  const mdictPendingEditOriginRef = useRef<MdictHistoryEntry | null>(null);
  const [mdictLookupPending, setMdictLookupPending] = useState(false);
  const [lanRunning, setLanRunning] = useState(false);
  const [lanUrl, setLanUrl] = useState('');
  const [lanLoading, setLanLoading] = useState(false);
  const [lanWebDavRunning, setLanWebDavRunning] = useState(false);
  const lanWebDavRunningRef = useRef(lanWebDavRunning);
  lanWebDavRunningRef.current = lanWebDavRunning;
  const [lanWebDavUrl, setLanWebDavUrl] = useState('');
  const [lanWebDavIpUrl, setLanWebDavIpUrl] = useState('');
  const [lanWebDavMdnsActive, setLanWebDavMdnsActive] = useState(false);
  const [lanWebDavLoading, setLanWebDavLoading] = useState(false);
  const [lanWebDavKeepAlive, setLanWebDavKeepAlive] = useState<LanWebDavKeepAliveStatus>({
    ignoringBatteryOptimizations: true,
  });
  const [wifiServerInfo, setWifiServerInfo] = useState<WifiServerInfo | null>(null);
  const [wifiPeers, setWifiPeers] = useState<WifiPeer[]>([]);
  const wifiPeersRef = useRef<WifiPeer[]>([]);
  const [wifiLocalStateHash, setWifiLocalStateHash] = useState('');
  const wifiLocalStateHashRef = useRef('');
  const [wifiImageVersion, setWifiImageVersion] = useState(0);
  const [wifiQuickBubble, setWifiQuickBubble] = useState<{
    status: 'syncing' | 'done' | 'error';
    text?: string;
    action?: 'settings';
  } | null>(null);
  const wifiQuickBubbleRef = useRef(wifiQuickBubble);
  wifiQuickBubbleRef.current = wifiQuickBubble;
  const wifiServerInfoRef = useRef<WifiServerInfo | null>(wifiServerInfo);
  wifiServerInfoRef.current = wifiServerInfo;
  const [wifiBubbleDots, setWifiBubbleDots] = useState(1);
  const [wifiSyncEpoch, setWifiSyncEpoch] = useState(0);
  const wifiAutoSyncingRef = useRef(false);
  const wifiIncomingActiveRef = useRef(false);
  const wifiDeferredStopHostRef = useRef<(() => void) | null>(null);
  const wifiDeferredStopTimerRef = useRef<number | null>(null);
  const wifiBubbleTimerRef = useRef<number | null>(null);
  const wifiIncomingSyncTimerRef = useRef<number | null>(null);
  const wifiResolutionPushTimerRef = useRef<number | null>(null);
  const wifiLastSyncedPairRef = useRef<
    Map<
      string,
      {
        localHash: string;
        peerHash: string;
        at: number;
        isError?: boolean;
        isAuthError?: boolean;
      }
    >
  >(new Map());
  const [toast, setToast] = useState<{ msg: string } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [windowDragging, setWindowDragging] = useState(false);
  const [dismissedConflictKeys, setDismissedConflictKeys] = useState<Record<string, string>>({});
  const [wifiConflictBatchTotal, setWifiConflictBatchTotal] = useState(0);

  const docViewRef = useRef<MinimalDocViewHandle>(null);
  const treeViewRef = useRef<MinimalTreeViewHandle>(null);
  const mdictPopupRef = useRef<MdictLookupPopupHandle>(null);
  const toolbarBtnRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());
  const suppressToolbarClickRef = useRef(false);
  const treeToolbarOrderRef = useRef<TreeToolbarIconId[]>(treeToolbarOrder);
  treeToolbarOrderRef.current = treeToolbarOrder;
  const mdictLookupReqRef = useRef(0);
  const pendingMdictAutoExpandRef = useRef(false);
  const docsRef = useRef<ArticleDoc[]>(docs);
  docsRef.current = docs;
  const foldersRef = useRef<FolderNode[]>(folders);
  foldersRef.current = folders;
  const webDavConfigRef = useRef<WebDavConfig>(webDavConfig);
  webDavConfigRef.current = webDavConfig;
  const purgedRecordsRef = useRef<PurgedSyncRecords>(purgedRecords);
  purgedRecordsRef.current = purgedRecords;
  const mainViewRef = useRef<MainView>(mainView);
  mainViewRef.current = mainView;
  const selectedDocIdRef = useRef<string | null>(selectedDocId);
  selectedDocIdRef.current = selectedDocId;
  const collapsedFolderIdsRef = useRef<string[]>(collapsedFolderIds);
  collapsedFolderIdsRef.current = collapsedFolderIds;
  const activeTargetRef = useRef<TreeSelection | null>(activeTarget);
  activeTargetRef.current = activeTarget;
  const treeScrollTopRef = useRef<number>(treeScrollTop);
  treeScrollTopRef.current = treeScrollTop;
  const treeStateUpdatedAtRef = useRef<number>(treeStateUpdatedAt);
  treeStateUpdatedAtRef.current = treeStateUpdatedAt;
  const activeAutoSyncPromiseRef = useRef<Promise<SilentAutoSyncResult> | null>(null);
  const autoProgressDirtyRef = useRef(false);
  const autoCatalogDirtyRef = useRef(false);
  const autoMutationSeqRef = useRef(0);
  const autoCatalogDebounceTimerRef = useRef<number | null>(null);
  const autoProgressDebounceTimerRef = useRef<number | null>(null);
  const returnBtnLongPressTimerRef = useRef<number | null>(null);
  const suppressReturnBtnClickRef = useRef(false);
  const suppressReturnBtnClickTimerRef = useRef<number | null>(null);
  const toolbarBlankTapRef = useRef<{ pointerId: number; startX: number; startY: number } | null>(null);
  const swallowFooterTapRef = useRef<{
    active: boolean;
    expiresAt: number;
    closeMdict: boolean;
    closed: boolean;
  }>({
    active: false,
    expiresAt: 0,
    closeMdict: false,
    closed: false,
  });
  const footerCloseMdictFallbackTimerRef = useRef<number | null>(null);
  const lastAutoProgressPushAtRef = useRef(0);
  const lastAutoPullAtRef = useRef(0);
  const autoSyncFailCountRef = useRef(0);
  const autoSyncBackoffUntilRef = useRef(0);
  const lastAuthErrorKeyRef = useRef('');
  const lastOversizedInboxNoticeAtRef = useRef(0);
  const lastWifiPeerCloudConfiguredRef = useRef(false);
  const wifiCloudSyncNeededRef = useRef(false);
  const triggerPostWifiCloudSyncRef = useRef<
    (isInitiator: boolean, peerCloudConfigured: boolean) => void
  >(() => {});
  const storageDirRef = useRef<StorageDirectoryConfig>(storageDir);
  storageDirRef.current = storageDir;
  const getSyncedFetchSubscriptionsRef = useRef<() => SyncedFetchSubscriptions>(() => ({}));
  const applySyncedFetchSubscriptionsRef = useRef<(subs?: SyncedFetchSubscriptions) => void>(
    () => {}
  );
  const localFsTimerRef = useRef<number | null>(null);
  const saveDocsTimerRef = useRef<number | null>(null);
  const isPullingLocalFsRef = useRef(false);
  const openDocReqIdRef = useRef(0);

  useEffect(() => {
    if (mainView === 'doc' && mdictLookup && pendingMdictAutoExpandRef.current) {
      pendingMdictAutoExpandRef.current = false;
      mdictPopupRef.current?.autoExpandIfOverflowing();
    } else if (!mdictLookup && !mdictLookupPending) {
      pendingMdictAutoExpandRef.current = false;
    }
  }, [mainView, mdictLookup, mdictLookupPending]);

  useEffect(() => {
    let cancelled = false;
    listMdictDictionaries()
      .then((list) => {
        if (cancelled) return;
        setMdictDicts(list);
        const storedActiveId = loadActiveMdictId();
        const resolvedActiveId =
          list.length === 0
            ? null
            : storedActiveId && list.some((d) => d.id === storedActiveId)
              ? storedActiveId
              : list[0].id;
        setActiveMdictId((prev) => {
          if (list.length === 0) {
            saveActiveMdictId(null);
            return null;
          }
          if (prev && list.some((d) => d.id === prev)) return prev;
          saveActiveMdictId(list[0].id);
          return list[0].id;
        });
        if (list.length > 0) {
          const orderedWarmIds = [
            ...(resolvedActiveId ? [resolvedActiveId] : []),
            ...list.map((d) => d.id).filter((id) => id !== resolvedActiveId),
          ];
          window.setTimeout(() => {
            if (!cancelled) {
              prewarmMdictWorker(orderedWarmIds);
            }
          }, 120);
        }
      })
      .catch(() => {
        // Ignore IndexedDB unavailable errors on startup
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Reset doc-local overlay state when leaving reading view
  useEffect(() => {
    if (mainView !== 'doc') {
      setDocOverlayOpen(false);
    }
  }, [mainView]);

  // Prewarm MDict worker DB & Blob handles whenever entering reading view
  useEffect(() => {
    if (mainView !== 'doc' || mdictDicts.length === 0) return;
    const orderedWarmIds = [
      ...(activeMdictId && mdictDicts.some((d) => d.id === activeMdictId) ? [activeMdictId] : []),
      ...mdictDicts.map((d) => d.id).filter((id) => id !== activeMdictId),
    ];
    prewarmMdictWorker(orderedWarmIds);
  }, [mainView, mdictDicts, activeMdictId]);

  const activeFolders = useMemo(() => folders.filter((f) => !f.deleted), [folders]);
  const collapsedFolderSet = useMemo(() => new Set(collapsedFolderIds), [collapsedFolderIds]);

  const [themeMode, setThemeMode] = useState<AppThemeMode>(() => loadTheme());

  // Apply and persist user-selected color mode (light / dark / eink)
  useEffect(() => {
    applyThemeMode(themeMode);
    saveTheme(themeMode);
  }, [themeMode]);

  // Suppress all browser / WebView context menus triggered by text selection or long-press
  useEffect(() => {
    const blockContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };
    window.addEventListener('contextmenu', blockContextMenu, { capture: true });
    return () => {
      window.removeEventListener('contextmenu', blockContextMenu, { capture: true });
    };
  }, []);

  // Track whether an encryption password exists & its rotation epoch (never store plaintext password in React state)
  const [hasEncPassword, setHasEncPassword] = useState(false);
  const [encPasswordEpoch, setEncPasswordEpoch] = useState(0);

  // Initialize hardware-backed / WebCrypto secret store FIRST, then hydrate document bodies from IndexedDB
  useEffect(() => {
    let cancelled = false;
    void initSecureSecretStore()
      .then((secretStatus) => {
        if (cancelled) return null;
        setHasEncPassword(secretStatus.hasPassword);
        setEncPasswordEpoch(getEncryptionPasswordEpoch());
        return hydrateDocBodiesFromIdb(docsRef.current);
      })
      .then((result) => {
        if (cancelled || !result) return;
        const { docs: hydratedDocs, hydratedCount, migratedCount } = result;
        if (hydratedCount > 0) {
          autoMutationSeqRef.current++;
          const bodyById = new Map<string, string>();
          for (const d of hydratedDocs) {
            if (d.content) bodyById.set(d.id, d.content);
          }
          setDocs((prev) => {
            const merged = dedupeDocsById(prev).map((d) => {
              if (!d.content && d.syncStatus !== 'remote-only') {
                const body = bodyById.get(d.id);
                if (body) return { ...d, content: body };
              }
              return d;
            });
            docsRef.current = merged;
            return merged;
          });
        }
        docBodiesHydratedRef.current = true;
        setDocBodiesHydrated(true);
        if (migratedCount > 0) {
          saveDocs(docsRef.current);
        }
      })
      .catch(() => {
        if (cancelled) return;
        docBodiesHydratedRef.current = true;
        setDocBodiesHydrated(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Automatically create one daily snapshot (including images) on first open and keep only the latest 3
  const dailyAutoBackupCheckedRef = useRef(false);
  useEffect(() => {
    if (!docBodiesHydrated || dailyAutoBackupCheckedRef.current) return;
    dailyAutoBackupCheckedRef.current = true;
    const timer = window.setTimeout(() => {
      void runDailyAutoBackupIfDue({
        folders: foldersRef.current,
        docs: docsRef.current,
        treeState: {
          collapsedIds: collapsedFolderIdsRef.current,
          activeTarget: activeTargetRef.current,
          scrollTop: treeScrollTopRef.current,
          updatedAt: treeStateUpdatedAtRef.current,
        },
        storageConfig: storageDirRef.current,
      });
    }, 4500);
    return () => window.clearTimeout(timer);
  }, [docBodiesHydrated]);

  // Persist locally (debounce metadata & incremental IDB body sync so opening/turning pages never stalls UI)
  useEffect(() => saveFolders(folders), [folders]);
  useEffect(() => {
    if (!docBodiesHydratedRef.current) return;
    if (saveDocsTimerRef.current !== null) {
      window.clearTimeout(saveDocsTimerRef.current);
    }
    saveDocsTimerRef.current = window.setTimeout(() => {
      saveDocsTimerRef.current = null;
      saveDocs(docsRef.current);
    }, 500);
    return () => {
      if (saveDocsTimerRef.current !== null) {
        window.clearTimeout(saveDocsTimerRef.current);
        saveDocsTimerRef.current = null;
      }
    };
  }, [docs, docBodiesHydrated]);
  useEffect(() => {
    const flushDocsNow = () => {
      if (!docBodiesHydratedRef.current) return;
      if (saveDocsTimerRef.current !== null) {
        window.clearTimeout(saveDocsTimerRef.current);
        saveDocsTimerRef.current = null;
      }
      saveDocs(docsRef.current);
    };
    const onVis = () => {
      if (document.visibilityState === 'hidden') flushDocsNow();
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', flushDocsNow);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', flushDocsNow);
    };
  }, []);
  useEffect(() => saveFoldersDirty(foldersDirty), [foldersDirty]);
  useEffect(() => savePurgedSyncRecords(purgedRecords), [purgedRecords]);
  useEffect(() => saveWebDavConfig(webDavConfig), [webDavConfig]);
  useEffect(() => saveQuotaStats(quotaStats), [quotaStats]);
  useEffect(() => saveLastOpenedDocId(selectedDocId), [selectedDocId]);
  useEffect(
    () =>
      saveTreeViewState({
        collapsedIds: collapsedFolderIds,
        activeTarget,
        scrollTop: treeScrollTop,
        updatedAt: treeStateUpdatedAt,
      }),
    [collapsedFolderIds, activeTarget, treeScrollTop, treeStateUpdatedAt]
  );

  // Pull external edits / new files / renames / deletions from the bound phone/local folder
  const pullExternalLocalChanges = async (options?: {
    forceScan?: boolean;
    silent?: boolean;
    externalRenames?: LanWebDavRenameRecord[];
    fromWebDav?: boolean;
  }) => {
    if (isPullingLocalFsRef.current) return;
    if (!storageDirRef.current.initialized) return;
    // Wait until any debounced in-app write has flushed first so we never race our own edits
    if (localFsTimerRef.current !== null && !options?.forceScan) return;
    // Pause background disk scans while PC WebDAV client is actively saving files
    if (!options?.forceScan && !options?.fromWebDav && isLanWebDavWriteBusyNow()) return;

    isPullingLocalFsRef.current = true;
    try {
      const res = await checkAndPullExternalLocalFsChanges(
        foldersRef.current,
        docsRef.current,
        storageDirRef.current,
        {
          protectedDocId: null,
          forceScan: options?.forceScan,
          externalRenames: options?.externalRenames,
          localFetchSubscriptions: getSyncedFetchSubscriptionsRef.current(),
        }
      );

      if (res.subscriptionsChanged && res.fetchSubscriptions) {
        applySyncedFetchSubscriptionsRef.current(res.fetchSubscriptions);
        if (!res.changed) {
          markAutoCatalogDirty(true, options?.fromWebDav ? 9000 : undefined);
        }
      }

      if (res.changed) {
        foldersRef.current = res.folders;
        docsRef.current = res.docs;
        setFolders(res.folders);
        setDocs(res.docs);
        setFoldersDirty(true);
        markAutoCatalogDirty(true, options?.fromWebDav ? 9000 : undefined);

        if (!options?.silent) {
          const parts: string[] = [];
          if (res.updatedCount > 0) parts.push(`更新 ${res.updatedCount} 篇`);
          if (res.addedCount > 0) parts.push(`新增 ${res.addedCount} 篇`);
          if (res.renamedCount > 0) parts.push(`重命名 ${res.renamedCount} 篇`);
          if (res.removedCount > 0) parts.push(`移入回收站 ${res.removedCount} 篇`);
          if (parts.length > 0) {
            showToast(
              options?.fromWebDav
                ? `已同步网络磁盘变更（${parts.join('，')}）`
                : `已同步本地变更（${parts.join('，')}）`
            );
          }
        }
      }
    } catch {
      // Ignore transient disk polling errors
    } finally {
      isPullingLocalFsRef.current = false;
    }
  };

  // Verify real local folder binding on startup (after IDB body hydration), pull external edits
  useEffect(() => {
    if (!docBodiesHydrated || !storageDir.initialized || startupLocalFsVerifiedRef.current) return;
    startupLocalFsVerifiedRef.current = true;
    let cancelled = false;
    verifyLocalStorageReady(storageDir)
      .then(async (status) => {
        if (cancelled) return;
        if (status.needsRebind) {
          setLocalFsReady(false);
          setStorageModalSubtitle(
            '请授权并创建手机本地目录，原有文档将自动保存为该目录中的 .md / .txt 文件'
          );
          setShowStorageFolderModal(true);
          return;
        }
        const effectiveConfig = status.updatedConfig ?? storageDir;
        if (status.updatedConfig) {
          setStorageDir(status.updatedConfig);
          saveStorageDirConfig(status.updatedConfig);
          storageDirRef.current = status.updatedConfig;
        }
        setLocalFsReady(status.ready);

        if (status.ready && status.isRealDisk) {
          const pulled = await checkAndPullExternalLocalFsChanges(
            foldersRef.current,
            docsRef.current,
            effectiveConfig,
            {
              forceScan: true,
              localFetchSubscriptions: getSyncedFetchSubscriptionsRef.current(),
            }
          );
          if (cancelled) return;
          if (pulled.subscriptionsChanged && pulled.fetchSubscriptions) {
            applySyncedFetchSubscriptionsRef.current(pulled.fetchSubscriptions);
            if (!pulled.changed) {
              markAutoCatalogDirty();
            }
          }
          if (pulled.changed) {
            foldersRef.current = pulled.folders;
            docsRef.current = pulled.docs;
            setFolders(pulled.folders);
            setDocs(pulled.docs);
            setFoldersDirty(true);
            markAutoCatalogDirty();
          }
          await syncWorkspaceToLocalFs(pulled.folders, pulled.docs, effectiveConfig, {
            fetchSubscriptions: pulled.fetchSubscriptions ?? getSyncedFetchSubscriptionsRef.current(),
          });
        }
      })
      .catch(() => {
        if (!cancelled) setLocalFsReady(false);
      })
      .finally(() => {
        if (!cancelled) setStartupLocalFsCheckDone(true);
      });
    return () => {
      cancelled = true;
    };
  }, [docBodiesHydrated]);

  // Continuously mirror folder & document mutations to the bound local folder on disk
  useEffect(() => {
    if (!docBodiesHydrated || !storageDir.initialized || !localFsReady) return;
    if (localFsTimerRef.current !== null) {
      window.clearTimeout(localFsTimerRef.current);
    }
    const delayMs = lanWebDavRunningRef.current && isLanWebDavWriteBusyNow() ? 1600 : 280;
    localFsTimerRef.current = window.setTimeout(() => {
      localFsTimerRef.current = null;
      void syncWorkspaceToLocalFs(foldersRef.current, docsRef.current, storageDirRef.current, {
        fetchSubscriptions: getSyncedFetchSubscriptionsRef.current(),
      });
    }, delayMs);
    return () => {
      if (localFsTimerRef.current !== null) {
        window.clearTimeout(localFsTimerRef.current);
        localFsTimerRef.current = null;
      }
    };
  }, [folders, docs, storageDir, localFsReady, docBodiesHydrated, encPasswordEpoch]);

  // Real-time two-way sync: check for external edits immediately on app resume & every 3s in foreground
  useEffect(() => {
    if (!storageDir.initialized || !localFsReady) return;

    const unsubscribeResume = subscribeLocalStorageResume(() => {
      void pullExternalLocalChanges();
    });

    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void pullExternalLocalChanges();
      }
    }, 3000);

    return () => {
      unsubscribeResume();
      window.clearInterval(interval);
    };
  }, [storageDir.initialized, localFsReady]);

  // Flush pending local disk writes immediately when app goes to background or closes
  useEffect(() => {
    if (!storageDir.initialized || !localFsReady) return;
    const flushNow = () => {
      if (localFsTimerRef.current !== null) {
        window.clearTimeout(localFsTimerRef.current);
        localFsTimerRef.current = null;
      }
      void syncWorkspaceToLocalFs(foldersRef.current, docsRef.current, storageDirRef.current, {
        fetchSubscriptions: getSyncedFetchSubscriptionsRef.current(),
      });
    };
    const onVisChange = () => {
      if (document.visibilityState === 'hidden') {
        flushNow();
      }
    };
    document.addEventListener('visibilitychange', onVisChange);
    window.addEventListener('pagehide', flushNow);
    return () => {
      document.removeEventListener('visibilitychange', onVisChange);
      window.removeEventListener('pagehide', flushNow);
    };
  }, [storageDir.initialized, localFsReady]);

  // Automatically permanently delete Trash items & expired purge tombstones older than 30 days
  const runExpiredTrashCleanup = () => {
    const now = Date.now();
    const res = purgeExpiredTrash(foldersRef.current, docsRef.current, now);
    const prevPurged = purgedRecordsRef.current;
    const prunedPrev = pruneExpiredPurgedRecords(prevPurged, now);
    const prunedChanged =
      Object.keys(prunedPrev.docs).length !== Object.keys(prevPurged.docs).length ||
      Object.keys(prunedPrev.folders).length !== Object.keys(prevPurged.folders).length;

    if (!res.changed) {
      if (prunedChanged) {
        purgedRecordsRef.current = prunedPrev;
        setPurgedRecords(prunedPrev);
      }
      return;
    }
    foldersRef.current = res.folders;
    docsRef.current = res.docs;
    setFolders(res.folders);
    setDocs(res.docs);
    setPurgedRecords((prev) => {
      const base = pruneExpiredPurgedRecords(prev, now);
      const nextDocs = { ...base.docs };
      const nextDocFormats = { ...(base.docFormats || {}) };
      const nextFolders = { ...base.folders };
      for (const fid of res.expiredFolderIds) nextFolders[fid] = now;
      for (const d of res.expiredDocs) {
        nextDocs[d.id] = now;
        nextDocFormats[d.id] = d.format === 'md' ? 'md' : 'txt';
      }
      const next = { docs: nextDocs, docFormats: nextDocFormats, folders: nextFolders };
      purgedRecordsRef.current = next;
      return next;
    });
    setFoldersDirty(true);
  };

  useEffect(() => {
    runExpiredTrashCleanup();
    const interval = window.setInterval(runExpiredTrashCleanup, 60 * 60 * 1000);
    return () => window.clearInterval(interval);
  }, []);

  // Keep PC Direct Connect snapshot in sync while LAN server is active
  useEffect(() => {
    if (!lanRunning) return;
    pushLanDirectState(activeFolders, docs);
  }, [lanRunning, activeFolders, docs]);

  // Stop LAN servers on unmount
  useEffect(() => {
    return () => {
      stopLanDirectServer();
      void stopLanWebDavServer();
    };
  }, []);

  // Keep LAN WebDAV hidden encrypted document paths in sync while active
  useEffect(() => {
    if (!lanWebDavRunning) return;
    const hiddenPaths = getEncryptedDocRelPaths(folders, docs);
    void updateLanWebDavHiddenPaths(hiddenPaths);
  }, [lanWebDavRunning, folders, docs]);

  // Sync LAN WebDAV running state & keep-alive permissions with native plugin
  const refreshLanWebDavNativeState = async () => {
    if (!isLanWebDavNativeAvailable()) return;
    const status = await getLanWebDavStatus();
    setLanWebDavRunning(status.running);
    setLanWebDavUrl(status.running ? status.url : '');
    setLanWebDavIpUrl(status.running ? status.ipUrl || '' : '');
    setLanWebDavMdnsActive(status.running ? Boolean(status.mdnsActive) : false);
    setLanWebDavKeepAlive({
      ignoringBatteryOptimizations: status.ignoringBatteryOptimizations ?? true,
    });
  };

  // Keep LAN WebDAV state in sync when opening Settings or resuming app (e.g., after battery settings)
  useEffect(() => {
    if (!isLanWebDavNativeAvailable()) return;
    void refreshLanWebDavNativeState();
    const unsubscribeResume = subscribeLocalStorageResume(() => {
      void refreshLanWebDavNativeState();
    });
    return () => {
      unsubscribeResume();
    };
  }, []);

  useEffect(() => {
    if (!showSyncModal || !isLanWebDavNativeAvailable()) return;
    void refreshLanWebDavNativeState();
  }, [showSyncModal]);

  // Listen for native WebDAV auto-stop events (Wi-Fi disconnected/changed or 3h inactivity timeout)
  useEffect(() => {
    if (!isLanWebDavNativeAvailable()) return;
    return subscribeLanWebDavStopped(true, (event) => {
      setLanWebDavRunning(false);
      setLanWebDavUrl('');
      setLanWebDavIpUrl('');
      setLanWebDavMdnsActive(false);
      if (event.reason === 'wifi_changed') {
        showToast('Wi-Fi 断开，网盘已关');
      } else if (event.reason === 'idle_timeout') {
        showToast('超时无访问，网盘已关');
      }
    });
  }, []);

  // Receive debounced file/folder mutations & MOVE renames from LAN WebDAV network drive
  useEffect(() => {
    if (!lanWebDavRunning) return;
    return subscribeLanWebDavChanges(true, (event) => {
      void pullExternalLocalChanges({
        forceScan: true,
        externalRenames: event.renames,
        fromWebDav: true,
      });
    });
  }, [lanWebDavRunning]);

  // Receive live edits / imports from PC browser while 电脑直连 is enabled
  useEffect(() => {
    if (!lanRunning) return;
    return subscribeLanDirectActions(true, async (action: LanDirectAction) => {
      const now = Date.now();
      if (action.type === 'createFolder') {
        const name = action.name?.trim();
        if (!name || isReservedInboxName(name)) return;
        setFolders((prev) => {
          if (prev.some((f) => f.id === action.id)) return prev;
          const maxOrder = prev.reduce((m, f) => Math.max(m, f.order), -1);
          return [
            ...prev,
            {
              id: action.id || `folder_${now}`,
              name,
              parentId: null,
              order: maxOrder + 1,
              updatedAt: now,
            },
          ];
        });
        setFoldersDirty(true);
        markAutoCatalogDirty();
        return;
      }

      if (action.type === 'createDoc') {
        if (action.folderId === INBOX_FOLDER_ID) return;
        const content = action.content ?? '';
        const hash = await sha256Hex(content);
        setDocs((prev) => {
          if (prev.some((d) => d.id === action.id)) return prev;
          const targetFolderId = action.folderId ?? null;
          const nextOrder = getFrontOrderStart(prev, targetFolderId, 1);
          const uniqueTitle = makeUniqueDocTitleInFolder(
            prev,
            targetFolderId,
            action.title?.trim() || '无标题文档'
          );
          return [
            ...prev,
            {
              id: action.id || `doc_${now}`,
              title: uniqueTitle,
              folderId: targetFolderId,
              order: nextOrder,
              content,
              contentHash: hash,
              excerpt: extractExcerpt(content),
              tags: [],
              starred: false,
              readProgress: 0,
              lastReadAt: null,
              lastMode: 'read',
              lastScrollTop: 0,
              lastCharOffset: 0,
              format: 'txt',
              createdAt: now,
              updatedAt: now,
              syncStatus: 'dirty',
              byteSize: getByteSize(content),
            },
          ];
        });
        markAutoCatalogDirty();
        return;
      }

      if (action.type === 'saveDoc') {
        const content = action.content ?? '';
        const requestedTitle = action.title?.trim() || '无标题文档';
        const hash = await sha256Hex(content);
        const byteSize = getByteSize(content);
        const excerpt = extractExcerpt(content);
        setDocs((prev) =>
          prev.map((d) => {
            if (d.id !== action.docId) return d;
            const safeTitle = makeUniqueDocTitleInFolder(
              prev,
              d.folderId ?? null,
              requestedTitle,
              d.id
            );
            const prevContent = d.content || '';
            const prevOffset = Math.max(0, Math.round(d.lastCharOffset ?? 0));
            const anchor =
              d.readAnchorText ||
              (prevContent && prevOffset > 0 ? extractReadAnchorText(prevContent, prevOffset) : '');
            const backupAnchor =
              d.readBackupAnchorText ||
              (prevContent && prevOffset > 0
                ? extractBackupAnchorText(prevContent, prevOffset)
                : '');
            const relocated =
              (anchor || backupAnchor || prevContent) && prevOffset > 0 && content
                ? relocateOffsetAfterContentEdit(content, prevOffset, {
                    prevContent: prevContent || undefined,
                    primaryAnchor: anchor || undefined,
                    backupAnchor: backupAnchor || undefined,
                    fallbackToBoundaryOnDelete: true,
                  })
                : null;
            const relocatedNotes =
              content && d.notes && d.notes.length > 0
                ? relocateNotesAfterContentEdit(d.notes, content, {
                    prevContent,
                    bumpUpdatedAt: true,
                    now,
                  })
                : d.notes;
            return {
              ...d,
              title: safeTitle,
              content,
              contentHash: hash,
              byteSize,
              excerpt,
              updatedAt: now,
              syncStatus: 'dirty',
              notes: relocatedNotes,
              ...(relocated?.matched
                ? {
                    lastCharOffset: relocated.offset,
                    readProgress: relocated.progress,
                    lastScrollTop: 0,
                    readAnchorText: extractReadAnchorText(content, relocated.offset) || anchor,
                    readBackupAnchorText:
                      extractBackupAnchorText(content, relocated.offset) ||
                      backupAnchor ||
                      undefined,
                  }
                : {}),
            };
          })
        );
        markAutoCatalogDirty();
        return;
      }

      if (action.type === 'deleteDoc') {
        setDocs((prev) =>
          prev.map((d) =>
            d.id === action.docId
              ? { ...d, deleted: true, updatedAt: now, syncStatus: 'dirty' }
              : d
          )
        );
        if (selectedDocId === action.docId) {
          setSelectedDocId(null);
          setMainView('tree');
        }
        markAutoCatalogDirty();
        return;
      }

      if (action.type === 'importDocs' && Array.isArray(action.items) && action.items.length > 0) {
        const created: ArticleDoc[] = [];
        for (let i = 0; i < action.items.length; i++) {
          const item = action.items[i];
          if (item.folderId === INBOX_FOLDER_ID) continue;
          const content = item.content ?? '';
          const dupRes = await resolveDuplicateDocImport(
            item.title?.trim() || '导入文档',
            content,
            [...docsRef.current, ...created]
          );
          if (dupRes.action === 'skip') continue;
          created.push({
            id: `doc_${now + i}_${Math.random().toString(36).slice(2, 6)}`,
            title: dupRes.title,
            folderId: item.folderId ?? null,
            order: 0,
            content,
            contentHash: dupRes.contentHash,
            excerpt: extractExcerpt(content),
            tags: [],
            starred: false,
            readProgress: 0,
            lastReadAt: null,
            lastMode: 'read',
            lastScrollTop: 0,
            lastCharOffset: 0,
            format: item.format ?? 'txt',
            createdAt: now + i,
            updatedAt: now + i,
            syncStatus: 'dirty',
            byteSize: getByteSize(content),
          });
        }
        if (created.length > 0) {
          setDocs((prev) => {
            const base = dedupeDocsById(prev);
            const existingIds = new Set(base.map((d) => d.id));
            const uniqueNew = created.filter((d) => {
              if (existingIds.has(d.id)) return false;
              existingIds.add(d.id);
              return true;
            });
            if (uniqueNew.length === 0) return base;
            const grouped = new Map<string | null, ArticleDoc[]>();
            for (const doc of uniqueNew) {
              const key = doc.folderId ?? null;
              const list = grouped.get(key);
              if (list) list.push(doc);
              else grouped.set(key, [doc]);
            }
            const assignedOrders = new Map<string, number>();
            for (const [folderKey, group] of grouped.entries()) {
              const startOrder = getFrontOrderStart(base, folderKey, group.length);
              group.forEach((doc, idx) => {
                assignedOrders.set(doc.id, startOrder + idx);
              });
            }
            return [
              ...base,
              ...uniqueNew.map((doc) => ({
                ...doc,
                order: assignedOrders.get(doc.id) ?? doc.order,
              })),
            ];
          });
          markAutoCatalogDirty();
        }
        return;
      }

      if (action.type === 'importEbook' && action.fileName && action.base64) {
        if (action.folderId === INBOX_FOLDER_ID) return;
        try {
          const binStr = window.atob(action.base64);
          const bytes = new Uint8Array(binStr.length);
          for (let i = 0; i < binStr.length; i++) {
            bytes[i] = binStr.charCodeAt(i);
          }
          const file = new File([bytes], action.fileName);
          const parsed = await parseEbookFile(file);
          await handleImportDocs([
            {
              title: parsed.title,
              content: parsed.content,
              folderId: action.folderId ?? null,
              format: parsed.images && parsed.images.length > 0 ? 'md' : 'txt',
              images: parsed.images,
            },
          ]);
        } catch (err) {
          showToast(err instanceof Error ? err.message : `解析电子书「${action.fileName}」失败`);
        }
      }
    });
  }, [lanRunning, selectedDocId]);

  const showToast = (msg: string, durationMs = TOOLBAR_TOAST_DURATION_MS) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    if (wifiQuickBubbleRef.current && wifiQuickBubbleRef.current.status !== 'syncing') {
      if (wifiBubbleTimerRef.current !== null) {
        window.clearTimeout(wifiBubbleTimerRef.current);
        wifiBubbleTimerRef.current = null;
      }
      setWifiQuickBubble(null);
    }
    const effectiveDuration = Math.min(Math.max(0, durationMs), MAX_TOAST_DURATION_MS);
    setToast({ msg });
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast((prev) => (prev?.msg === msg ? null : prev));
    }, effectiveDuration);
  };

  const showFeedToast = (msg: string, durationMs = MAX_TOAST_DURATION_MS) => {
    if (mainViewRef.current === 'doc') return;
    showToast(msg, durationMs);
  };

  const selectedDoc = useMemo(
    () => docs.find((d) => d.id === selectedDocId && !d.deleted) ?? null,
    [docs, selectedDocId]
  );

  // Folder CRUD & Drag Reorder
  const handleCreateFolder = (name: string): FolderNode | null => {
    const trimmed = name.trim();
    if (!trimmed) return null;
    if (isReservedInboxName(trimmed)) {
      showToast('inbox 为云端投递箱保留名称');
      return null;
    }
    const now = Date.now();
    const next: FolderNode = {
      id: `folder_${now}_${Math.random().toString(36).slice(2, 6)}`,
      name: trimmed,
      parentId: null,
      order: 0,
      updatedAt: now,
      category: 'manual',
    };
    const updatedFolders = insertFolderAtCategoryEnd(
      foldersRef.current,
      next,
      customRssFeedsRef.current,
      now
    );
    foldersRef.current = updatedFolders;
    setFolders(updatedFolders);
    setFoldersDirty(true);
    markAutoCatalogDirty();
    return updatedFolders.find((f) => f.id === next.id) ?? next;
  };

  const handleRenameFolder = (folderId: string, name: string) => {
    if (folderId === INBOX_FOLDER_ID) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    if (isReservedInboxName(trimmed)) {
      showToast('inbox 为云端投递箱保留名称');
      return;
    }
    setFolders((prev) =>
      prev.map((f) => (f.id === folderId ? { ...f, name: trimmed, updatedAt: Date.now() } : f))
    );
    setFoldersDirty(true);
    markAutoCatalogDirty();
  };

  const getDocTitleCompareKey = (title: string): string =>
    sanitizeFsName(title, '无标题文档').toLowerCase();

  const hasDuplicateDocTitleInFolder = (
    allDocs: ArticleDoc[],
    folderId: string | null,
    candidateTitle: string,
    excludeDocId?: string
  ): boolean => {
    const targetKey = getDocTitleCompareKey(candidateTitle);
    return allDocs.some(
      (d) =>
        !d.deleted &&
        d.id !== excludeDocId &&
        (d.folderId ?? null) === (folderId ?? null) &&
        getDocTitleCompareKey(d.title) === targetKey
    );
  };

  const makeUniqueDocTitleInFolder = (
    allDocs: ArticleDoc[],
    folderId: string | null,
    baseTitle: string,
    excludeDocId?: string
  ): string => {
    const cleanBase = baseTitle.trim() || '无标题文档';
    if (!hasDuplicateDocTitleInFolder(allDocs, folderId, cleanBase, excludeDocId)) {
      return cleanBase;
    }
    let suffix = 2;
    let candidate = `${cleanBase} (${suffix})`;
    while (hasDuplicateDocTitleInFolder(allDocs, folderId, candidate, excludeDocId)) {
      suffix += 1;
      candidate = `${cleanBase} (${suffix})`;
    }
    return candidate;
  };

  const handleRenameDoc = (docId: string, title: string) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    const currentDoc = docsRef.current.find((d) => d.id === docId && !d.deleted);
    if (!currentDoc) return;
    if (hasDuplicateDocTitleInFolder(docsRef.current, currentDoc.folderId ?? null, trimmed, docId)) {
      showToast('已有同名文档');
      return;
    }
    if (trimmed === currentDoc.title) return;
    setDocs((prev) =>
      prev.map((d) =>
        d.id === docId
          ? { ...d, title: trimmed, updatedAt: Date.now(), syncStatus: 'dirty' }
          : d
      )
    );
    markAutoCatalogDirty();
  };

  // Trash: Move Doc or Folder (with all docs inside it) to 30-day Trash
  const handleMoveToTrash = (payload: DragPayload) => {
    const now = Date.now();
    if (payload.kind === 'doc') {
      setDocs((prev) =>
        prev.map((d) =>
          d.id === payload.id
            ? {
                ...d,
                deleted: true,
                deletedAt: now,
                deletedByFolderId: undefined,
                updatedAt: now,
                syncStatus: 'dirty',
              }
            : d
        )
      );
      if (selectedDocId === payload.id) setSelectedDocId(null);
      if (activeTarget?.kind === 'doc' && activeTarget.id === payload.id) {
        setActiveTarget(null);
      }
      if (cutItem?.kind === 'doc' && cutItem.id === payload.id) {
        setCutItem(null);
      }
      setSelectedDocIds((prev) =>
        prev.includes(payload.id) ? prev.filter((id) => id !== payload.id) : prev
      );
      setCutDocIds((prev) =>
        prev.includes(payload.id) ? prev.filter((id) => id !== payload.id) : prev
      );
      markAutoCatalogDirty();
      return;
    }

    const folderId = payload.id;
    if (folderId === INBOX_FOLDER_ID) {
      showToast('inbox 目录不可删除');
      return;
    }

    const docIdsInFolder = new Set(
      docsRef.current.filter((d) => !d.deleted && d.folderId === folderId).map((d) => d.id)
    );

    setFolders((prev) =>
      prev.map((f) =>
        f.id === folderId
          ? { ...f, deleted: true, deletedAt: now, updatedAt: now }
          : f
      )
    );
    setDocs((prev) =>
      prev.map((d) =>
        docIdsInFolder.has(d.id)
          ? {
              ...d,
              deleted: true,
              deletedAt: now,
              deletedByFolderId: folderId,
              updatedAt: now,
              syncStatus: 'dirty',
            }
          : d
      )
    );
    setFoldersDirty(true);
    markAutoCatalogDirty();
    setCollapsedFolderIds((prev) => prev.filter((id) => id !== folderId));

    if (selectedDocId && docIdsInFolder.has(selectedDocId)) {
      setSelectedDocId(null);
    }
    if (
      activeTarget &&
      ((activeTarget.kind === 'folder' && activeTarget.id === folderId) ||
        (activeTarget.kind === 'doc' && docIdsInFolder.has(activeTarget.id)))
    ) {
      setActiveTarget(null);
    }
    if (
      cutItem &&
      ((cutItem.kind === 'folder' && cutItem.id === folderId) ||
        (cutItem.kind === 'doc' && docIdsInFolder.has(cutItem.id)))
    ) {
      setCutItem(null);
    }
    setSelectedDocIds((prev) => {
      if (prev.length === 0) return prev;
      const next = prev.filter((id) => !docIdsInFolder.has(id));
      return next.length === prev.length ? prev : next;
    });
    setCutDocIds((prev) => {
      if (prev.length === 0) return prev;
      const next = prev.filter((id) => !docIdsInFolder.has(id));
      return next.length === prev.length ? prev : next;
    });
  };

  const handleMoveDocsToTrash = (docIds: string[]) => {
    const idSet = new Set(docIds);
    if (idSet.size === 0) return;
    const now = Date.now();
    setDocs((prev) =>
      prev.map((d) =>
        idSet.has(d.id) && !d.deleted
          ? {
              ...d,
              deleted: true,
              deletedAt: now,
              deletedByFolderId: undefined,
              updatedAt: now,
              syncStatus: 'dirty',
            }
          : d
      )
    );
    if (selectedDocId && idSet.has(selectedDocId)) {
      setSelectedDocId(null);
    }
    if (activeTarget?.kind === 'doc' && idSet.has(activeTarget.id)) {
      setActiveTarget(null);
    }
    if (cutItem?.kind === 'doc' && idSet.has(cutItem.id)) {
      setCutItem(null);
    }
    setSelectedDocIds((prev) => prev.filter((id) => !idSet.has(id)));
    setCutDocIds((prev) => prev.filter((id) => !idSet.has(id)));
    markAutoCatalogDirty();
  };

  const handleRestoreFolderFromTrash = (folderId: string) => {
    const now = Date.now();
    const target = foldersRef.current.find((f) => f.id === folderId);
    if (target) {
      const restored: FolderNode = {
        ...target,
        deleted: false,
        deletedAt: undefined,
        updatedAt: now,
      };
      const updatedFolders = insertFolderAtCategoryEnd(
        foldersRef.current,
        restored,
        customRssFeedsRef.current,
        now
      );
      foldersRef.current = updatedFolders;
      setFolders(updatedFolders);
    }
    setDocs((prev) =>
      prev.map((d) =>
        d.deleted &&
        (d.deletedByFolderId === folderId || (!d.deletedByFolderId && d.folderId === folderId))
          ? {
              ...d,
              folderId,
              deleted: false,
              deletedAt: undefined,
              deletedByFolderId: undefined,
              updatedAt: now,
              syncStatus: 'dirty',
            }
          : d
      )
    );
    refreshBoundAudioDocIds();
    setFoldersDirty(true);
    markAutoCatalogDirty();
  };

  const handleRestoreDocFromTrash = (docId: string) => {
    const now = Date.now();
    const activeFolderIdSet = new Set(activeFolders.map((f) => f.id));
    const target = docsRef.current.find((d) => d.id === docId);
    if (!target) return;
    const canKeepOriginFolder =
      target.folderId === INBOX_FOLDER_ID ||
      (target.folderId !== null && activeFolderIdSet.has(target.folderId));
    const restoredFolderId = canKeepOriginFolder ? target.folderId : null;
    const restoredTitle = makeUniqueDocTitleInFolder(
      docsRef.current,
      restoredFolderId,
      target.title,
      target.id
    );
    setDocs((prev) => {
      const restoredOrder = getFrontOrderStart(prev, restoredFolderId, 1, new Set([docId]));
      return prev.map((d) => {
        if (d.id !== docId) return d;
        const finalTitle = makeUniqueDocTitleInFolder(prev, restoredFolderId, d.title, d.id);
        return {
          ...d,
          title: finalTitle,
          folderId: restoredFolderId,
          order: restoredOrder,
          deleted: false,
          deletedAt: undefined,
          deletedByFolderId: undefined,
          updatedAt: now,
          syncStatus: 'dirty',
        };
      });
    });
    if (restoredTitle !== target.title) {
      showToast('已重命名恢复');
    }
    refreshBoundAudioDocIds();
    markAutoCatalogDirty();
  };

  const purgeTrashedPodcastAudioRef = useRef<((docIds: string[]) => Promise<void>) | null>(null);

  const handleEmptyTrash = () => {
    const now = Date.now();
    const deletedFolderIds = foldersRef.current.filter((f) => f.deleted).map((f) => f.id);
    const deletedDocs = docsRef.current.filter((d) => d.deleted);
    if (deletedFolderIds.length === 0 && deletedDocs.length === 0) return;

    const purgedDocIds = deletedDocs.map((d) => d.id);
    setFolders((prev) => prev.filter((f) => !f.deleted));
    setDocs((prev) => prev.filter((d) => !d.deleted));
    setPurgedRecords((prev) => {
      const nextDocs = { ...prev.docs };
      const nextDocFormats = { ...(prev.docFormats || {}) };
      const nextFolders = { ...prev.folders };
      for (const d of deletedDocs) {
        nextDocs[d.id] = now;
        nextDocFormats[d.id] = d.format === 'md' ? 'md' : 'txt';
      }
      for (const id of deletedFolderIds) nextFolders[id] = now;
      return { docs: nextDocs, docFormats: nextDocFormats, folders: nextFolders };
    });
    if (purgedDocIds.length > 0) {
      void purgeTrashedPodcastAudioRef.current?.(purgedDocIds);
    }
    setFoldersDirty(true);
  };

  const handleDeleteFolder = (folderId: string) => {
    handleMoveToTrash({ kind: 'folder', id: folderId });
  };

  const handleToggleFolderCollapse = (id: string) => {
    setCollapsedFolderIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
    setTreeStateUpdatedAt(Date.now());
    setFoldersDirty(true);
    markAutoCatalogDirty();
  };

  const handleExpandFolder = (id: string) => {
    if (!collapsedFolderIds.includes(id)) return;
    setCollapsedFolderIds((prev) => prev.filter((item) => item !== id));
    setTreeStateUpdatedAt(Date.now());
    setFoldersDirty(true);
    markAutoCatalogDirty();
  };

  const handleTreeScrollTopChange = (nextScrollTop: number) => {
    if (Math.round(nextScrollTop) !== Math.round(treeScrollTop)) {
      setTreeScrollTop(nextScrollTop);
      setTreeStateUpdatedAt(Date.now());
      setFoldersDirty(true);
    }
  };

  const captureAndSaveTreeState = (
    overrideTarget?: TreeSelection | null,
    overrideCollapsed?: string[]
  ) => {
    const currentScroll = treeViewRef.current?.getScrollTop() ?? treeScrollTop;
    const nextTarget = overrideTarget !== undefined ? overrideTarget : activeTarget;
    const nextCollapsed = overrideCollapsed !== undefined ? overrideCollapsed : collapsedFolderIds;
    const changed =
      Math.round(currentScroll) !== Math.round(treeScrollTop) ||
      nextTarget?.kind !== activeTarget?.kind ||
      nextTarget?.id !== activeTarget?.id ||
      nextCollapsed !== collapsedFolderIds;
    const nextUpdatedAt = changed ? Date.now() : treeStateUpdatedAt;
    if (changed) {
      setTreeStateUpdatedAt(nextUpdatedAt);
      setFoldersDirty(true);
    }
    setTreeScrollTop(currentScroll);
    saveTreeViewState({
      collapsedIds: nextCollapsed,
      activeTarget: nextTarget,
      scrollTop: currentScroll,
      updatedAt: nextUpdatedAt,
    });
  };

  const handleMoveFolderToPosition = (
    sourceFolderId: string,
    targetFolderId: string,
    position: 'before' | 'after'
  ) => {
    if (
      sourceFolderId === targetFolderId ||
      sourceFolderId === INBOX_FOLDER_ID ||
      targetFolderId === INBOX_FOLDER_ID
    ) {
      return;
    }
    const now = Date.now();
    setFolders((prev) => {
      const sorted = [...prev].sort((a, b) => a.order - b.order);
      const source = sorted.find((f) => f.id === sourceFolderId);
      if (!source) return prev;

      const withoutSource = sorted.filter((f) => f.id !== sourceFolderId);
      const targetIdx = withoutSource.findIndex((f) => f.id === targetFolderId);
      if (targetIdx < 0) return prev;

      const insertIdx = position === 'before' ? targetIdx : targetIdx + 1;
      withoutSource.splice(insertIdx, 0, source);

      return withoutSource.map((f, idx) => ({
        ...f,
        order: idx,
        updatedAt: f.id === sourceFolderId || f.order !== idx ? now : f.updatedAt,
      }));
    });
    setFoldersDirty(true);
    markAutoCatalogDirty();
  };

  // Article Drag-to-Reorder / Move across folders
  const handleMoveDocToPosition = (
    docId: string,
    targetFolderId: string | null,
    targetDocId: string | null,
    position: InsertPosition
  ) => {
    if (targetFolderId === INBOX_FOLDER_ID) return;
    const currentMoving = docsRef.current.find((d) => d.id === docId && !d.deleted);
    if (!currentMoving) return;
    if (
      (currentMoving.folderId ?? null) !== (targetFolderId ?? null) &&
      hasDuplicateDocTitleInFolder(docsRef.current, targetFolderId, currentMoving.title, docId)
    ) {
      showToast('目标目录已有同名文档');
      return;
    }
    const now = Date.now();
    setDocs((prev) => {
      const movingDoc = prev.find((d) => d.id === docId);
      if (!movingDoc) return prev;

      if (targetDocId === null && position === 'before') {
        const frontOrder = getFrontOrderStart(prev, targetFolderId, 1, new Set([docId]));
        return prev.map((d) =>
          d.id === docId
            ? {
                ...d,
                folderId: targetFolderId,
                order: frontOrder,
                updatedAt: now,
                syncStatus: 'dirty',
              }
            : d
        );
      }

      const targetSiblings = prev
        .filter((d) => !d.deleted && d.folderId === targetFolderId && d.id !== docId)
        .sort((a, b) => a.order - b.order || b.updatedAt - a.updatedAt);

      let insertIdx = targetSiblings.length;
      if (targetDocId && position !== 'end') {
        const targetIdx = targetSiblings.findIndex((d) => d.id === targetDocId);
        if (targetIdx >= 0) {
          insertIdx = position === 'before' ? targetIdx : targetIdx + 1;
        }
      }

      const nextSiblings = [...targetSiblings];
      nextSiblings.splice(insertIdx, 0, {
        ...movingDoc,
        folderId: targetFolderId,
        updatedAt: now,
        syncStatus: 'dirty',
      });

      const orderMap = new Map(nextSiblings.map((d, i) => [d.id, i]));

      return prev.map((d) => {
        if (d.id === docId) {
          return {
            ...d,
            folderId: targetFolderId,
            order: orderMap.get(d.id) ?? insertIdx,
            updatedAt: now,
            syncStatus: 'dirty',
          };
        }
        if (orderMap.has(d.id)) {
          const nextOrder = orderMap.get(d.id)!;
          if (nextOrder !== d.order) {
            return { ...d, order: nextOrder, updatedAt: now, syncStatus: 'dirty' };
          }
        }
        return d;
      });
    });
    markAutoCatalogDirty();
  };

  const getOrderedDocIds = (ids: string[]): string[] => {
    const idSet = new Set(ids);
    const liveDocs = docsRef.current.filter((d) => !d.deleted && idSet.has(d.id));
    if (liveDocs.length <= 1) return liveDocs.map((d) => d.id);

    const folderOrder = new Map<string, number>();
    folderOrder.set(INBOX_FOLDER_ID, -1);
    activeFolders.forEach((f, idx) => folderOrder.set(f.id, idx));
    const uncategorizedRank = activeFolders.length + 1;

    return liveDocs
      .slice()
      .sort((a, b) => {
        const rankA = a.folderId ? (folderOrder.get(a.folderId) ?? uncategorizedRank) : uncategorizedRank;
        const rankB = b.folderId ? (folderOrder.get(b.folderId) ?? uncategorizedRank) : uncategorizedRank;
        if (rankA !== rankB) return rankA - rankB;
        return a.order - b.order || b.updatedAt - a.updatedAt;
      })
      .map((d) => d.id);
  };

  const handleMoveDocsBatchToPosition = (
    docIds: string[],
    targetFolderId: string | null,
    targetDocId: string | null,
    position: InsertPosition
  ): boolean => {
    if (targetFolderId === INBOX_FOLDER_ID) return false;
    const movingIdSet = new Set(docIds);
    const movingDocs = docIds
      .map((id) => docsRef.current.find((d) => d.id === id && !d.deleted))
      .filter((d): d is ArticleDoc => Boolean(d));
    if (movingDocs.length === 0) return false;

    const occupiedKeys = new Set(
      docsRef.current
        .filter(
          (d) =>
            !d.deleted &&
            (d.folderId ?? null) === (targetFolderId ?? null) &&
            !movingIdSet.has(d.id)
        )
        .map((d) => getDocTitleCompareKey(d.title))
    );
    for (const movingDoc of movingDocs) {
      const key = getDocTitleCompareKey(movingDoc.title);
      if (occupiedKeys.has(key)) {
        showToast(`目标目录已有同名文档「${movingDoc.title || '无标题文档'}」`);
        return false;
      }
      occupiedKeys.add(key);
    }

    const now = Date.now();
    setDocs((prev) => {
      const liveMoving = docIds
        .map((id) => prev.find((d) => d.id === id && !d.deleted))
        .filter((d): d is ArticleDoc => Boolean(d));
      if (liveMoving.length === 0) return prev;

      if (targetDocId === null && position === 'before') {
        const frontStart = getFrontOrderStart(prev, targetFolderId, liveMoving.length, movingIdSet);
        const frontOrderMap = new Map(liveMoving.map((doc, idx) => [doc.id, frontStart + idx]));
        return prev.map((d) => {
          if (frontOrderMap.has(d.id) && !d.deleted) {
            return {
              ...d,
              folderId: targetFolderId,
              order: frontOrderMap.get(d.id)!,
              updatedAt: now,
              syncStatus: 'dirty',
            };
          }
          return d;
        });
      }

      const targetSiblings = prev
        .filter(
          (d) =>
            !d.deleted &&
            (d.folderId ?? null) === (targetFolderId ?? null) &&
            !movingIdSet.has(d.id)
        )
        .sort((a, b) => a.order - b.order || b.updatedAt - a.updatedAt);

      let insertIdx = targetSiblings.length;
      if (targetDocId && position !== 'end') {
        const targetIdx = targetSiblings.findIndex((d) => d.id === targetDocId);
        if (targetIdx >= 0) {
          insertIdx = position === 'before' ? targetIdx : targetIdx + 1;
        }
      }

      const nextSiblings = [...targetSiblings];
      nextSiblings.splice(
        insertIdx,
        0,
        ...liveMoving.map((doc) => ({
          ...doc,
          folderId: targetFolderId,
          updatedAt: now,
          syncStatus: 'dirty' as const,
        }))
      );

      const orderMap = new Map(nextSiblings.map((d, i) => [d.id, i]));

      return prev.map((d) => {
        if (movingIdSet.has(d.id) && !d.deleted) {
          return {
            ...d,
            folderId: targetFolderId,
            order: orderMap.get(d.id) ?? d.order,
            updatedAt: now,
            syncStatus: 'dirty',
          };
        }
        if (orderMap.has(d.id)) {
          const nextOrder = orderMap.get(d.id)!;
          if (nextOrder !== d.order) {
            return { ...d, order: nextOrder, updatedAt: now, syncStatus: 'dirty' };
          }
        }
        return d;
      });
    });
    markAutoCatalogDirty();
    return true;
  };

  // Bottom Toolbar: Selection, Cut, Paste & Encrypt Handlers
  const handleToggleSelectDoc = (docId: string, seedActiveDocId?: string) => {
    if (pickCutMode || hasActiveCut) return;
    const isLive = docsRef.current.some((d) => !d.deleted && d.id === docId);
    if (!isLive) return;
    setSelectedDocIds((prev) => {
      if (prev.includes(docId)) {
        return prev.filter((id) => id !== docId);
      }
      if (
        prev.length === 0 &&
        seedActiveDocId &&
        seedActiveDocId !== docId &&
        docsRef.current.some((d) => !d.deleted && d.id === seedActiveDocId)
      ) {
        return [seedActiveDocId, docId];
      }
      return [...prev, docId];
    });
  };

  const handleSelectTreeTarget = (target: TreeSelection) => {
    if (pickCutMode) {
      if (target.kind === 'folder' && target.id === INBOX_FOLDER_ID) {
        showToast('inbox 目录不可剪切');
        return;
      }
      setCutItem(target);
      setActiveTarget(target);
      setPickCutMode(false);
      setTreeStateUpdatedAt(Date.now());
      setFoldersDirty(true);
      return;
    }
    if (selectedDocIds.length > 0 && !hasActiveCut) {
      setSelectedDocIds([]);
    }
    if (activeTarget?.kind !== target.kind || activeTarget?.id !== target.id) {
      setActiveTarget(target);
      setTreeStateUpdatedAt(Date.now());
      setFoldersDirty(true);
    }
  };

  const isSelectedEncrypted = useMemo(() => {
    if (!activeTarget) return false;
    if (activeTarget.kind === 'doc') {
      const targetDoc = docs.find((d) => d.id === activeTarget.id && !d.deleted);
      return Boolean(targetDoc?.encrypted);
    }
    const folderDocs = docs.filter((d) => !d.deleted && d.folderId === activeTarget.id);
    return folderDocs.length > 0 && folderDocs.every((d) => Boolean(d.encrypted));
  }, [activeTarget, docs]);

  const handleEncryptButtonClick = () => {
    if (isMultiSelectMode) {
      showToast('多选时暂不可加密');
      return;
    }
    if (!activeTarget) {
      showToast('请先选文档或目录');
      return;
    }

    const now = Date.now();
    const hasPassword = hasEncPassword;

    if (activeTarget.kind === 'doc') {
      const targetDoc = docs.find((d) => d.id === activeTarget.id && !d.deleted);
      if (!targetDoc) return;
      const nextEncrypted = !targetDoc.encrypted;

      setDocs((prev) =>
        prev.map((d) =>
          d.id === targetDoc.id
            ? {
                ...d,
                encrypted: nextEncrypted,
                updatedAt: now,
                syncStatus: 'dirty',
              }
            : d
        )
      );

      if (nextEncrypted && !hasPassword) {
        showToast('已加密，同步前请设密码');
      }
      markAutoCatalogDirty();
      return;
    }

    // Selected target is a directory
    const folderDocs = docs.filter((d) => !d.deleted && d.folderId === activeTarget.id);
    if (folderDocs.length === 0) {
      showToast('该目录下暂无文档');
      return;
    }

    const encryptedCount = folderDocs.filter((d) => d.encrypted).length;
    const nextEncrypted = encryptedCount < folderDocs.length;
    const targetIds = new Set(folderDocs.map((d) => d.id));

    setDocs((prev) =>
      prev.map((d) =>
        targetIds.has(d.id)
          ? {
              ...d,
              encrypted: nextEncrypted,
              updatedAt: now,
              syncStatus: 'dirty',
            }
          : d
      )
    );
    markAutoCatalogDirty();

    if (nextEncrypted && !hasPassword) {
      showToast('已加密，同步前请设密码');
    }
  };

  const handleCutOrInsertClick = () => {
    if (cutDocIds.length > 0) {
      if (!activeTarget) {
        showToast('请先选目标位置');
        return;
      }
      if (activeTarget.kind === 'doc') {
        if (cutDocIds.includes(activeTarget.id)) {
          setCutDocIds([]);
          showToast('已取消移动');
          return;
        }
        const targetDoc = docs.find((d) => d.id === activeTarget.id && !d.deleted);
        if (!targetDoc) return;
        if (targetDoc.folderId === INBOX_FOLDER_ID) {
          showToast('不能将文档移入 inbox 目录');
          return;
        }
        const moved = handleMoveDocsBatchToPosition(
          cutDocIds,
          targetDoc.folderId,
          targetDoc.id,
          'after'
        );
        if (moved) {
          const count = cutDocIds.length;
          setActiveTarget({ kind: 'doc', id: cutDocIds[0] });
          setCutDocIds([]);
          showToast(`已移动 ${count} 篇文档`);
        }
        return;
      }
      if (activeTarget.id === INBOX_FOLDER_ID) {
        showToast('不能将文档移入 inbox 目录');
        return;
      }
      const moved = handleMoveDocsBatchToPosition(cutDocIds, activeTarget.id, null, 'before');
      if (moved) {
        const count = cutDocIds.length;
        handleExpandFolder(activeTarget.id);
        setActiveTarget({ kind: 'doc', id: cutDocIds[0] });
        setCutDocIds([]);
        showToast(`已移动 ${count} 篇文档`);
      }
      return;
    }

    if (!cutItem) {
      if (pickCutMode) {
        setPickCutMode(false);
        return;
      }
      if (selectedDocIds.length > 0) {
        const ordered = getOrderedDocIds(selectedDocIds);
        if (ordered.length === 0) return;
        setCutDocIds(ordered);
        setSelectedDocIds([]);
        setActiveTarget(null);
        return;
      }
      if (activeTarget) {
        if (activeTarget.kind === 'folder' && activeTarget.id === INBOX_FOLDER_ID) {
          showToast('inbox 目录不可剪切');
          return;
        }
        setCutItem(activeTarget);
      } else {
        showToast('请先选要剪切的项目');
      }
      return;
    }

    if (!activeTarget) {
      showToast('请先选目标位置');
      return;
    }

    if (cutItem.kind === 'folder') {
      let targetFolderId: string | null = null;
      if (activeTarget.kind === 'folder') {
        targetFolderId = activeTarget.id;
      } else {
        const targetDoc = docs.find((d) => d.id === activeTarget.id);
        targetFolderId = targetDoc?.folderId ?? null;
      }

      if (!targetFolderId || targetFolderId === INBOX_FOLDER_ID) {
        showToast('请选择常规目录');
        return;
      }
      if (targetFolderId === cutItem.id) {
        setCutItem(null);
        return;
      }
      handleMoveFolderToPosition(cutItem.id, targetFolderId, 'after');
      setActiveTarget(cutItem);
      setCutItem(null);
      return;
    }

    if (activeTarget.kind === 'doc') {
      if (activeTarget.id === cutItem.id) {
        setCutItem(null);
        return;
      }
      const targetDoc = docs.find((d) => d.id === activeTarget.id);
      if (!targetDoc) return;
      if (targetDoc.folderId === INBOX_FOLDER_ID) {
        showToast('不能将文档移入 inbox 目录');
        return;
      }
      handleMoveDocToPosition(cutItem.id, targetDoc.folderId, targetDoc.id, 'after');
      setActiveTarget(cutItem);
      setCutItem(null);
    } else {
      if (activeTarget.id === INBOX_FOLDER_ID) {
        showToast('不能将文档移入 inbox 目录');
        return;
      }
      handleMoveDocToPosition(cutItem.id, activeTarget.id, null, 'before');
      handleExpandFolder(activeTarget.id);
      setActiveTarget(cutItem);
      setCutItem(null);
    }
  };

  // Document CRUD & View State Persistence
  const handleCreateDoc = async (targetFolderId?: string | null) => {
    const requestedFolderId =
      targetFolderId !== undefined ? targetFolderId : activeFolders[0]?.id ?? null;
    const folderId =
      requestedFolderId === INBOX_FOLDER_ID ? (activeFolders[0]?.id ?? null) : requestedFolderId;
    const now = Date.now();
    const hash = await sha256Hex('');
    const nextOrder = getFrontOrderStart(docsRef.current, folderId, 1);
    const uniqueTitle = makeUniqueDocTitleInFolder(docsRef.current, folderId, '无标题文档');

    const newDoc: ArticleDoc = {
      id: `doc_${now}_${Math.random().toString(36).slice(2, 6)}`,
      title: uniqueTitle,
      folderId,
      order: nextOrder,
      content: '',
      contentHash: hash,
      excerpt: '',
      tags: [],
      starred: false,
      readProgress: 0,
      lastReadAt: now,
      lastMode: 'read',
      lastScrollTop: 0,
      lastCharOffset: 0,
      format: 'txt',
      createdAt: now,
      updatedAt: now,
      syncStatus: 'dirty',
      byteSize: 0,
    };

    const nextTarget: TreeSelection = { kind: 'doc', id: newDoc.id };
    const nextCollapsed =
      folderId && collapsedFolderIds.includes(folderId)
        ? collapsedFolderIds.filter((id) => id !== folderId)
        : collapsedFolderIds;
    if (nextCollapsed !== collapsedFolderIds) {
      setCollapsedFolderIds(nextCollapsed);
    }
    captureAndSaveTreeState(nextTarget, nextCollapsed);

    setDocs((prev) => {
      const base = dedupeDocsById(prev);
      return base.some((d) => d.id === newDoc.id) ? base : [...base, newDoc];
    });
    markAutoCatalogDirty();
    setSelectedDocId(newDoc.id);
    setActiveTarget(nextTarget);
    setMainView('doc');
  };

  const handleUpdateDocViewState = (
    docId: string,
    state: DocViewStateSnapshot,
    scheduleAutoSync = true
  ) => {
    const current = docsRef.current.find((d) => d.id === docId);
    if (!current) return;
    const nextScroll = Math.max(0, Math.round(state.scrollTop));
    const nextCharOffset = Math.max(0, Math.round(state.charOffset));
    const nextProgress = Math.min(100, Math.max(0, Math.round(state.readProgress * 1000) / 1000));
    const prevScroll = Math.round(current.lastScrollTop ?? 0);
    const prevCharOffset = Math.round(current.lastCharOffset ?? 0);
    const prevProgress = Math.round((current.readProgress ?? 0) * 1000) / 1000;
    const prevMode = current.lastMode ?? 'read';
    if (
      prevMode === state.mode &&
      prevScroll === nextScroll &&
      prevCharOffset === nextCharOffset &&
      prevProgress === nextProgress
    ) {
      return;
    }
    const now = Date.now();
    const nextAnchor = current.content
      ? extractReadAnchorText(current.content, nextCharOffset) || current.readAnchorText
      : current.readAnchorText;
    const nextBackupAnchor =
      current.content && !current.encrypted
        ? extractBackupAnchorText(current.content, nextCharOffset) || undefined
        : current.readBackupAnchorText;
    const nextDocs = docsRef.current.map((d) =>
      d.id === docId
        ? {
            ...d,
            lastMode: state.mode,
            lastScrollTop: nextScroll,
            lastCharOffset: nextCharOffset,
            readProgress: nextProgress,
            readAnchorText: nextAnchor,
            readBackupAnchorText: nextBackupAnchor,
            lastReadAt: now,
            updatedAt: now,
          }
        : d
    );
    docsRef.current = nextDocs;
    setDocs(nextDocs);
    setFoldersDirty(true);
    autoProgressDirtyRef.current = true;
    autoMutationSeqRef.current++;
    if (scheduleAutoSync && mainViewRef.current === 'doc') {
      scheduleAutoProgressSyncRef.current();
    }
  };

  const handleMarkDocCompleted = (docId: string) => {
    const current = docsRef.current.find((d) => d.id === docId);
    if (!current || current.deleted || current.completedAt) return;
    const now = Date.now();
    const nextDocs = docsRef.current.map((d) =>
      d.id === docId ? { ...d, completedAt: now, updatedAt: now } : d
    );
    docsRef.current = nextDocs;
    setDocs(nextDocs);
    markAutoCatalogDirty();
  };

  const handleOpenDoc = (docId: string) => {
    const reqId = ++openDocReqIdRef.current;
    flushPendingCompletedDocsRef.current?.(docId);

    const finishOpen = () => {
      if (openDocReqIdRef.current !== reqId) return;
      const target = docsRef.current.find((d) => d.id === docId);
      const nextTarget: TreeSelection = { kind: 'doc', id: docId };
      captureAndSaveTreeState(nextTarget);
      setSelectedDocIds([]);
      setActiveTarget(nextTarget);
      setSelectedDocId(docId);
      setLiveReadProgress(target?.readProgress ?? 0);
      setLiveProgressDecimals(0);
      setNotePopoverState(null);
      setOutlineReturnPos(null);
      // Plan B: clear session dismissal on book open so any unresolved pending progress prompts cleanly
      setDismissedConflictKeys((prev) => {
        if (!prev[docId]) return prev;
        const next = { ...prev };
        delete next[docId];
        return next;
      });
      setMainView('doc');
      // Pull any newer reading progress / notes / directory changes immediately (304 = 0 bytes if unchanged)
      void runSilentAutoSyncRef.current({ forcePullCheck: true, bypassThrottle: true });
    };

    if (storageDirRef.current.initialized && localFsReady) {
      // Fast fingerprint check (<5ms when unchanged); if disk file was edited externally,
      // finish relocating reading progress & bookmarks before mounting MinimalDocView.
      void Promise.race([
        pullExternalLocalChanges({ silent: false }),
        new Promise<void>((resolve) => window.setTimeout(resolve, 900)),
      ]).finally(finishOpen);
      return;
    }

    finishOpen();
  };

  const getConflictSnapshotKey = (doc: ArticleDoc): string => {
    const p = doc.pendingRemoteProgress;
    if (!p) return '';
    return `${Math.round(p.lastCharOffset)}:${Math.round(p.readProgress * 1000)}:${p.lastReadAt}:${p.source}`;
  };

  const wifiConflictDocs = useMemo(() => {
    if (mainView !== 'tree') return [];
    return docs.filter(
      (d) =>
        !d.deleted &&
        d.pendingRemoteProgress?.source === 'wifi' &&
        dismissedConflictKeys[d.id] !== getConflictSnapshotKey(d)
    );
  }, [mainView, docs, dismissedConflictKeys]);

  const hasPendingWifiConflicts = wifiConflictDocs.length > 0;

  useEffect(() => {
    if (wifiConflictDocs.length === 0) {
      setWifiConflictBatchTotal(0);
    } else if (wifiConflictDocs.length > wifiConflictBatchTotal) {
      setWifiConflictBatchTotal(wifiConflictDocs.length);
    }
  }, [wifiConflictDocs.length, wifiConflictBatchTotal]);

  const scheduleWifiPushAfterResolution = (
    nextDocs: ArticleDoc[],
    nextDismissed: Record<string, string>
  ) => {
    wifiLastSyncedPairRef.current.clear();
    if (wifiResolutionPushTimerRef.current !== null) {
      window.clearTimeout(wifiResolutionPushTimerRef.current);
      wifiResolutionPushTimerRef.current = null;
    }

    // Wait until the user resolves all queued Wi-Fi conflicts before pushing in one clean round-trip
    const remainingWifiConflicts = nextDocs.filter(
      (d) =>
        !d.deleted &&
        d.pendingRemoteProgress?.source === 'wifi' &&
        nextDismissed[d.id] !== getConflictSnapshotKey(d)
    );
    if (remainingWifiConflicts.length > 0 || mainViewRef.current !== 'tree') {
      return;
    }

    // Fallback direct push for the non-leader (host) device if the leader hasn't already initiated sync
    wifiResolutionPushTimerRef.current = window.setTimeout(() => {
      wifiResolutionPushTimerRef.current = null;
      if (
        !appMountedRef.current ||
        mainViewRef.current !== 'tree' ||
        wifiAutoSyncingRef.current ||
        wifiQuickBubbleRef.current?.status === 'syncing'
      ) {
        return;
      }
      const password = getRuntimeEncryptionPassword();
      const myInfo = wifiServerInfoRef.current;
      const peer = wifiPeersRef.current[0];
      if (!password || !myInfo?.running || !peer) {
        triggerPostWifiCloudSyncRef.current(true, false);
        return;
      }
      // Leader automatically syncs via effect once fingerprint updates; non-leader pushes directly
      if (myInfo.instanceId < peer.id) return;

      const pushToPeer = async () => {
        wifiAutoSyncingRef.current = true;
        if (wifiBubbleTimerRef.current !== null) {
          window.clearTimeout(wifiBubbleTimerRef.current);
          wifiBubbleTimerRef.current = null;
        }
        setWifiQuickBubble({ status: 'syncing' });
        try {
          const summary = await runWifiBidirectionalSync({
            host: peer.ip,
            port: peer.port,
            password,
            storageDir: storageDirRef.current,
            getLocalState: () => wifiCallbacksRef.current.getLocalState(),
            applyMergedCatalog: (...args) => wifiCallbacksRef.current.applyMergedCatalog(...args),
            applyReceivedDocBody: (payload) =>
              wifiCallbacksRef.current.applyReceivedDocBody(payload),
          });
          setWifiImageVersion((v) => v + 1);
          const stillHasWifiConflict = docsRef.current.some(
            (d) => !d.deleted && d.pendingRemoteProgress?.source === 'wifi'
          );
          if (appMountedRef.current && mainViewRef.current === 'tree') {
            if (stillHasWifiConflict) {
              setWifiQuickBubble(null);
            } else {
              setWifiQuickBubble({ status: 'done', text: '同步完成' });
              scheduleHideWifiBubble(TOOLBAR_TOAST_DURATION_MS);
            }
          }
          if (!stillHasWifiConflict) {
            triggerPostWifiCloudSyncRef.current(true, summary.peerCloudConfigured);
          }
        } catch {
          if (appMountedRef.current && mainViewRef.current === 'tree') {
            setWifiQuickBubble(null);
          }
          const stillHasWifiConflict = docsRef.current.some(
            (d) => !d.deleted && d.pendingRemoteProgress?.source === 'wifi'
          );
          if (!stillHasWifiConflict) {
            triggerPostWifiCloudSyncRef.current(true, false);
          }
        } finally {
          wifiAutoSyncingRef.current = false;
        }
      };
      void pushToPeer();
    }, 650);
  };

  const handleAcceptRemoteProgress = (docId: string) => {
    const target = docsRef.current.find((d) => d.id === docId);
    const pending = target?.pendingRemoteProgress;
    if (!target || !pending) return;

    const relocated = target.content
      ? relocateCharOffsetByAnchor(
          target.content,
          pending.lastCharOffset,
          pending.anchorText,
          pending.backupAnchorText
        )
      : null;
    const finalOffset = relocated?.matched
      ? relocated.offset
      : Math.max(0, Math.round(pending.lastCharOffset));
    const finalProgress = target.content
      ? resolveComparableProgressPercent(
          target.content.length,
          finalOffset,
          pending.readProgress,
          true
        )
      : pending.readProgress;
    const finalAnchor =
      (target.content ? extractReadAnchorText(target.content, finalOffset) : '') ||
      pending.anchorText ||
      target.readAnchorText;
    const finalBackupAnchor =
      (target.content && !target.encrypted
        ? extractBackupAnchorText(target.content, finalOffset)
        : '') ||
      pending.backupAnchorText ||
      target.readBackupAnchorText;
    const resolvedOverrideAt =
      pending.source === 'wifi'
        ? Math.max(
            Date.now(),
            (pending.lastReadAt || 0) + 1000,
            (target.lastReadAt || 0) + 1000,
            (target.progressOverrideAt || 0) + 1
          )
        : target.progressOverrideAt;

    const nextDocs = docsRef.current.map((d) =>
      d.id === docId
        ? {
            ...d,
            readProgress: finalProgress,
            lastCharOffset: finalOffset,
            lastScrollTop: relocated?.matched ? 0 : Math.max(0, Math.round(pending.lastScrollTop)),
            lastMode: pending.lastMode ?? d.lastMode ?? 'read',
            lastReadAt: pending.lastReadAt || Date.now(),
            readAnchorText: finalAnchor || undefined,
            readBackupAnchorText: finalBackupAnchor || undefined,
            lastSyncedCharOffset: Math.max(0, Math.round(pending.lastCharOffset)),
            lastSyncedProgress: pending.readProgress,
            lastSyncedReadAt: pending.lastReadAt,
            progressOverrideAt: resolvedOverrideAt,
            pendingRemoteProgress: null,
          }
        : d
    );
    docsRef.current = nextDocs;
    setDocs(nextDocs);
    const nextDismissed = { ...dismissedConflictKeys };
    delete nextDismissed[docId];
    setDismissedConflictKeys(nextDismissed);
    if (selectedDocIdRef.current === docId) {
      setLiveReadProgress(finalProgress);
    }
    if (mainViewRef.current === 'doc' && selectedDocIdRef.current === docId) {
      docViewRef.current?.jumpToCharOffset(finalOffset);
    }
    if (pending.source === 'wifi') {
      autoProgressDirtyRef.current = true;
      autoMutationSeqRef.current++;
      wifiCloudSyncNeededRef.current = true;
      scheduleWifiPushAfterResolution(nextDocs, nextDismissed);
    }
    showToast(pending.source === 'wifi' ? '已采用对端阅读进度' : '已同步至云端阅读进度');
  };

  const handleKeepLocalProgress = (docId: string) => {
    const target = docsRef.current.find((d) => d.id === docId);
    const pending = target?.pendingRemoteProgress;
    if (!target || !pending) return;

    // Flush the very latest viewport position so recent page turns aren't lost
    let localOffset = Math.max(0, Math.round(target.lastCharOffset ?? 0));
    let localProgress = target.readProgress ?? 0;
    let localScrollTop = Math.max(0, Math.round(target.lastScrollTop ?? 0));
    if (mainViewRef.current === 'doc' && selectedDocIdRef.current === docId && docViewRef.current) {
      const live = docViewRef.current.flushAndCaptureViewState();
      localOffset = Math.max(0, Math.round(live.charOffset));
      localProgress = Math.min(100, Math.max(0, Math.round(live.readProgress * 1000) / 1000));
      localScrollTop = Math.max(0, Math.round(live.scrollTop));
    }

    const overrideTs = Math.max(
      Date.now(),
      (pending.lastReadAt || 0) + 1000,
      (target.lastReadAt || 0) + 1000,
      (target.progressOverrideAt || 0) + 1
    );
    const localAnchor = target.content
      ? extractReadAnchorText(target.content, localOffset) || target.readAnchorText
      : target.readAnchorText;
    const localBackupAnchor =
      target.content && !target.encrypted
        ? extractBackupAnchorText(target.content, localOffset) || undefined
        : target.readBackupAnchorText;

    const nextDocs = docsRef.current.map((d) =>
      d.id === docId
        ? {
            ...d,
            readProgress: localProgress,
            lastCharOffset: localOffset,
            lastScrollTop: localScrollTop,
            readAnchorText: localAnchor,
            readBackupAnchorText: localBackupAnchor,
            lastReadAt: overrideTs,
            updatedAt: Math.max(d.updatedAt, overrideTs),
            progressOverrideAt: overrideTs,
            // Acknowledge rejected remote snapshot as baseline so next sync pushes local cleanly even if offline right now
            lastSyncedCharOffset: Math.max(0, Math.round(pending.lastCharOffset)),
            lastSyncedProgress: pending.readProgress,
            lastSyncedReadAt: pending.lastReadAt,
            pendingRemoteProgress: null,
          }
        : d
    );
    docsRef.current = nextDocs;
    setDocs(nextDocs);
    const nextDismissed = { ...dismissedConflictKeys };
    delete nextDismissed[docId];
    setDismissedConflictKeys(nextDismissed);
    setFoldersDirty(true);
    autoProgressDirtyRef.current = true;
    autoMutationSeqRef.current++;
    if (pending.source === 'wifi') {
      wifiCloudSyncNeededRef.current = true;
      scheduleWifiPushAfterResolution(nextDocs, nextDismissed);
    } else {
      void runSilentAutoSyncRef.current({ bypassThrottle: true });
    }
    showToast('已保留本机进度');
  };

  const handleDismissProgressConflict = (doc: ArticleDoc) => {
    const key = getConflictSnapshotKey(doc);
    if (!key) return;
    setDismissedConflictKeys((prev) => ({ ...prev, [doc.id]: key }));
  };

  const pendingCompletedDocIdsRef = useRef<Set<string>>(new Set());
  const completeAndSyncRssDocRef = useRef<((docId: string) => boolean) | null>(null);
  const completeAndSyncPodcastDocRef = useRef<((docId: string) => boolean) | null>(null);

  const flushPendingCompletedDocs = (excludeDocId?: string) => {
    const pending = pendingCompletedDocIdsRef.current;
    if (pending.size === 0) return;
    const ids = Array.from(pending);
    for (const id of ids) {
      pending.delete(id);
      if (id === excludeDocId) continue;
      const handledByRss = completeAndSyncRssDocRef.current?.(id) ?? false;
      if (!handledByRss) {
        completeAndSyncPodcastDocRef.current?.(id);
      }
    }
  };
  const flushPendingCompletedDocsRef = useRef(flushPendingCompletedDocs);
  flushPendingCompletedDocsRef.current = flushPendingCompletedDocs;

  const handleExitDocToTree = () => {
    if (autoProgressDebounceTimerRef.current !== null) {
      window.clearTimeout(autoProgressDebounceTimerRef.current);
      autoProgressDebounceTimerRef.current = null;
    }
    const exitingDocId = mainView === 'doc' && selectedDoc ? selectedDoc.id : null;
    if (exitingDocId && docViewRef.current) {
      const captured = docViewRef.current.flushAndCaptureViewState({ finalizeCompletion: true });
      handleUpdateDocViewState(exitingDocId, captured, false);
    }
    mdictLookupReqRef.current++;
    setMdictLookupPending(false);
    setMdictLookup(null);
    setNotePopoverState(null);
    setOutlineReturnPos(null);
    forceDisableWhistle();
    forceStopAudio();
    aiTtsStopRef.current();
    setMainView('tree');
    // Defer completed must-read doc cleanup until user opens another doc or leaves app,
    // so they have time to move a finished article to another folder to keep it.
    if (exitingDocId) {
      const exitingDoc = docsRef.current.find((d) => d.id === exitingDocId && !d.deleted);
      if (exitingDoc?.completedAt) {
        pendingCompletedDocIdsRef.current.add(exitingDocId);
      }
    }
    if (autoProgressDirtyRef.current || autoCatalogDirtyRef.current) {
      void runSilentAutoSyncRef.current({ bypassThrottle: true });
    }
  };

  const handleSaveReadingNote = (payload: {
    noteId: string | null;
    charOffset: number;
    anchorText: string;
    content: string;
  }) => {
    const docId = selectedDocIdRef.current;
    if (!docId) return;
    const now = Date.now();
    const trimmed = payload.content.replace(/[\r\n]+/g, ' ').trim();

    let changed = false;
    const nextDocs = docsRef.current.map((doc) => {
      if (doc.id !== docId) return doc;
      const existing = sanitizeNotesList(doc.notes) ?? [];

      const safeOffset = Math.max(0, Math.round(payload.charOffset));
      const computedBackupAnchor = doc.content
        ? extractBackupAnchorText(doc.content, safeOffset) || undefined
        : undefined;

      if (payload.noteId) {
        const idx = existing.findIndex((n) => n.id === payload.noteId);
        if (idx === -1) {
          if (!trimmed) return doc;
          const created: ReadingNote = {
            id: payload.noteId,
            charOffset: safeOffset,
            anchorText: payload.anchorText.trim(),
            ...(computedBackupAnchor ? { backupAnchorText: computedBackupAnchor } : {}),
            content: trimmed,
            createdAt: now,
            updatedAt: now,
          };
          changed = true;
          return { ...doc, notes: sanitizeNotesList([...existing, created]) };
        }
        const prevNote = existing[idx];
        if (!trimmed) {
          // Emptying an existing bookmark soft-deletes it so sync propagates cleanly
          const updated: ReadingNote = {
            ...prevNote,
            deleted: true,
            deletedAt: now,
            updatedAt: now,
          };
          const nextNotes = sanitizeNotesList(
            existing.map((item, i) => (i === idx ? updated : item))
          );
          const hasRemaining = Boolean(nextNotes?.some((n) => !n.deleted));
          changed = true;
          return {
            ...doc,
            ...(hasRemaining || !doc.starred
              ? {}
              : { starred: false, updatedAt: now, syncStatus: 'dirty' as const }),
            notes: nextNotes,
          };
        }
        const backfilledBackup =
          prevNote.backupAnchorText ||
          (doc.content ? extractBackupAnchorText(doc.content, prevNote.charOffset) || undefined : undefined);
        if (
          prevNote.content === trimmed &&
          !prevNote.deleted &&
          (prevNote.backupAnchorText || '') === (backfilledBackup || '')
        ) {
          return doc;
        }
        const updated: ReadingNote = {
          ...prevNote,
          ...(backfilledBackup ? { backupAnchorText: backfilledBackup } : {}),
          content: trimmed,
          updatedAt: now,
          deleted: undefined,
          deletedAt: undefined,
        };
        const nextNotes = [...existing];
        nextNotes[idx] = updated;
        changed = true;
        return { ...doc, notes: sanitizeNotesList(nextNotes) };
      }

      if (!trimmed) return doc;
      const created: ReadingNote = {
        id: `note-${now}-${Math.random().toString(36).slice(2, 8)}`,
        charOffset: safeOffset,
        anchorText: payload.anchorText.trim(),
        ...(computedBackupAnchor ? { backupAnchorText: computedBackupAnchor } : {}),
        content: trimmed,
        createdAt: now,
        updatedAt: now,
      };
      changed = true;
      return { ...doc, notes: sanitizeNotesList([...existing, created]) };
    });

    if (!changed) return;
    docsRef.current = nextDocs;
    setDocs(nextDocs);
    markAutoCatalogDirty();
  };

  const handleOpenNotePopover = () => {
    if (notePopoverState) {
      setNotePopoverState(null);
      return;
    }
    if (!selectedDoc) return;
    setMdictLookup(null);

    const ctx = docViewRef.current?.captureNoteAnchorContext();
    const defaultAnchor: NoteAnchorTarget = ctx?.defaultAnchor ?? {
      charOffset: Math.max(0, Math.round(selectedDoc.lastCharOffset ?? 0)),
      anchorText: '',
    };
    // Edit existing bookmark if default anchor paragraph already has one; otherwise show temporary vertical bar to create new
    const initialNoteId = ctx?.defaultAnchorNoteId ?? null;

    setNotePopoverState({
      initialNoteId,
      defaultAnchor,
    });
  };

  const handleOpenNoteFromMargin = (noteId: string) => {
    if (!selectedDoc) return;
    setMdictLookup(null);

    const ctx = docViewRef.current?.captureNoteAnchorContext();
    const defaultAnchor: NoteAnchorTarget = ctx?.defaultAnchor ?? {
      charOffset: Math.max(0, Math.round(selectedDoc.lastCharOffset ?? 0)),
      anchorText: '',
    };

    setNotePopoverState({
      initialNoteId: noteId,
      defaultAnchor,
    });
  };

  const handleReturnFromOutlineJump = () => {
    if (suppressReturnBtnClickRef.current) {
      suppressReturnBtnClickRef.current = false;
      if (suppressReturnBtnClickTimerRef.current !== null) {
        window.clearTimeout(suppressReturnBtnClickTimerRef.current);
        suppressReturnBtnClickTimerRef.current = null;
      }
      return;
    }
    const target = outlineReturnPos;
    if (!target) return;
    dismissReadingOverlaysAndSelection();
    setOutlineReturnPos(null);
    docViewRef.current?.jumpToCharOffset(target.charOffset);
  };

  const handleChangeFontSize = (nextSize: number) => {
    docViewRef.current?.captureTypographyAnchor();
    const clamped = Math.min(MAX_DOC_FONT_SIZE, Math.max(MIN_DOC_FONT_SIZE, Math.round(nextSize)));
    setFontSize(clamped);
    const prev = loadReaderSettings();
    saveReaderSettings({ ...prev, fontSize: clamped });
  };

  const handleToggleAutoHyphenate = () => {
    docViewRef.current?.captureTypographyAnchor();
    setAutoHyphenate((prev) => {
      const next = !prev;
      const current = loadReaderSettings();
      saveReaderSettings({ ...current, autoHyphenate: next });
      return next;
    });
  };

  const handleChangeKeepScreenOnMinutes = useCallback((nextMins: ReaderKeepScreenOnMinutes) => {
    const safe = normalizeKeepScreenOnMinutes(nextMins);
    setKeepScreenOnMinutes(safe);
    const current = loadReaderSettings();
    saveReaderSettings({ ...current, keepScreenOnMinutes: safe });
  }, []);

  const docProgressConflictVisible = Boolean(
    mainView === 'doc' &&
      selectedDoc &&
      selectedDoc.pendingRemoteProgress &&
      selectedDoc.content &&
      dismissedConflictKeys[selectedDoc.id] !== getConflictSnapshotKey(selectedDoc)
  );

  const docReadingInterrupted = Boolean(
    mainView !== 'doc' ||
      !selectedDoc ||
      selectedDoc.deleted ||
      !storageDir.initialized ||
      showStorageFolderModal ||
      showSyncModal ||
      showImportModal ||
      Boolean(mdictLookup) ||
      Boolean(notePopoverState) ||
      docOverlayOpen ||
      docProgressConflictVisible
  );

  const notifyReadingActivityRef = useRef<(() => void) | null>(null);

  const {
    whistleSensitivity,
    whistleEnabled,
    whistleStarting,
    handleChangeWhistleSensitivity,
    handleToggleWhistlePageTurn,
    forceDisableWhistle,
  } = useWhistleWakeLock({
    active:
      mainView === 'doc' &&
      !showSyncModal &&
      !showImportModal &&
      !showStorageFolderModal,
    onActivity: () => notifyReadingActivityRef.current?.(),
    onTurnPageDown: () => docViewRef.current?.turnPageDown(),
    onToast: showToast,
  });

  const { notifyReadingActivity } = useReaderWakeLock({
    readingActive: !docReadingInterrupted,
    keepScreenOnMinutes,
    onIdleTimeout: () => forceDisableWhistle('声控翻页长时间未使用，已自动关闭'),
  });
  notifyReadingActivityRef.current = notifyReadingActivity;

  const refreshBoundAudioDocIds = useCallback(() => {
    void listBoundAudioDocIds().then((ids) => {
      setBoundAudioDocIds(ids);
    });
  }, []);

  useEffect(() => {
    refreshBoundAudioDocIds();
  }, [refreshBoundAudioDocIds]);

  const handleAudioStateSyncUpdate = useCallback((docId: string, state: SyncedAudioState) => {
    const current = docsRef.current.find((d) => d.id === docId);
    if (!current || current.deleted) return;
    const prevUpdatedAt = current.audioUpdatedAt || 0;
    const nextUpdatedAt = Math.max(state.audioUpdatedAt || Date.now(), prevUpdatedAt + 1);
    if (audioStateSignature(current) === audioStateSignature(state) && prevUpdatedAt > 0) {
      return;
    }
    const nextDocs = docsRef.current.map((d) =>
      d.id === docId
        ? {
            ...d,
            audioTimeSec: state.audioTimeSec,
            audioTrackIndex: state.audioTrackIndex,
            audioTrackTimeSec: state.audioTrackTimeSec,
            audioPlaybackRate: state.audioPlaybackRate,
            audioCalibrationAnchors: state.audioCalibrationAnchors,
            audioUpdatedAt: nextUpdatedAt,
          }
        : d
    );
    docsRef.current = nextDocs;
    setDocs(nextDocs);
    autoProgressDirtyRef.current = true;
    autoMutationSeqRef.current++;
    scheduleAutoProgressSyncRef.current();
  }, []);

  const {
    audioBinding,
    isAudioPlaying,
    audioBusy,
    audioCurrentTimeSec,
    audioDurationSec,
    seekFollowNonce,
    aiAlignModalOpen,
    aiAlignRunning,
    aiAlignProgressText,
    aiAlignError,
    handleToggleBoundAudioPlay,
    handleStepAudioSentence,
    handleSeekAudioRelative,
    handleAlignAudioToCurrentPage,
    handleAlignAudioLongPress,
    handleConfirmAiAlign,
    handleCancelAiAlign,
    handlePlayAudioFromCharOffset,
    handleAudioManualPageDown,
    handleUserViewportNavigated,
    reloadAudioBinding,
    forceStopAudio,
  } = useDocAudioPlayer({
    mainView,
    doc: selectedDoc,
    docViewRef,
    readingInterrupted: docReadingInterrupted,
    onToast: showToast,
    onBindingListChanged: refreshBoundAudioDocIds,
    onAudioStateSyncUpdate: handleAudioStateSyncUpdate,
    onAudioUserActivity: notifyReadingActivity,
  });

  // Auto-disable whistle page-turn whenever audio starts playing so the hidden whistle control
  // never stays secretly active in the background or false-triggers from audio playback.
  useEffect(() => {
    if (isAudioPlaying && whistleEnabled) {
      forceDisableWhistle();
    }
  }, [isAudioPlaying, whistleEnabled, forceDisableWhistle]);

  const aiTts = useAiTtsPlayer({
    config: ttsConfig,
    onRateChange: (nextRate) => {
      setTtsConfig((prev) => {
        const updated = { ...prev, rate: nextRate };
        saveTtsConfig(updated);
        return updated;
      });
    },
    onBeforeStart: () => {
      forceDisableWhistle();
      forceStopAudio();
    },
    onEnsureCharOffsetVisible: (charOffset) => {
      docViewRef.current?.ensureCharOffsetVisible(charOffset);
    },
    onNotify: (msg) => showToast(msg),
  });
  const aiTtsStopRef = useRef(aiTts.stop);
  aiTtsStopRef.current = aiTts.stop;
  const alignLongPressTimerRef = useRef<number | null>(null);
  const alignLongPressFiredRef = useRef(false);
  useEffect(() => {
    return () => {
      if (alignLongPressTimerRef.current !== null) {
        window.clearTimeout(alignLongPressTimerRef.current);
        alignLongPressTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (isAudioPlaying && aiTts.isActive) {
      aiTts.stop();
    }
  }, [isAudioPlaying, aiTts.isActive, aiTts.stop]);

  useEffect(() => {
    if (aiTts.isActive && whistleEnabled) {
      forceDisableWhistle();
    }
  }, [aiTts.isActive, whistleEnabled, forceDisableWhistle]);

  const activeDocIdForTts = mainView === 'doc' && selectedDoc ? selectedDoc.id : null;
  const prevTtsDocIdRef = useRef<string | null>(activeDocIdForTts);
  useEffect(() => {
    if (prevTtsDocIdRef.current !== activeDocIdForTts) {
      prevTtsDocIdRef.current = activeDocIdForTts;
      if (aiTts.mode !== null) {
        aiTts.stop();
      }
    }
  }, [activeDocIdForTts, aiTts.mode, aiTts.stop]);

  const startAiTtsGuarded = useCallback(
    (
      target:
        | { kind: 'selection'; text: string }
        | { kind: 'page'; content: string; startOffset: number }
    ) => {
      if (selectedDoc?.encrypted && ttsConfig.engine !== 'system') {
        setPendingEncryptedTts(target);
        return;
      }
      if (target.kind === 'selection') {
        aiTts.startFromText(target.text);
      } else {
        aiTts.startFromDoc(target.content, target.startOffset);
      }
    },
    [selectedDoc?.encrypted, ttsConfig.engine, aiTts]
  );

  const hasExactAudioAnchors = Boolean(
    audioBinding && (audioBinding.subtitleAnchors?.length ?? 0) >= 2
  );

  const activeAudioHighlightRange = useMemo<{ start: number; end: number } | null>(() => {
    if (
      mainView !== 'doc' ||
      !selectedDoc?.content ||
      !audioBinding ||
      !isAudioPlaying ||
      (audioBinding.subtitleAnchors?.length ?? 0) < 2
    ) {
      return null;
    }
    const active = getActiveSubtitleAnchorRange(
      selectedDoc.content,
      audioCurrentTimeSec,
      audioBinding
    );
    return active ? { start: active.startOffset, end: active.endOffset } : null;
  }, [mainView, selectedDoc?.content, audioBinding, isAudioPlaying, audioCurrentTimeSec]);

  const speakSelectionPreferLocalAudio = useCallback(
    (text: string, startOffset?: number) => {
      if (hasExactAudioAnchors && typeof startOffset === 'number' && startOffset >= 0) {
        if (aiTts.isActive) {
          aiTts.stop();
        }
        forceDisableWhistle();
        void handlePlayAudioFromCharOffset(startOffset);
        return;
      }
      startAiTtsGuarded({ kind: 'selection', text });
    },
    [
      hasExactAudioAnchors,
      aiTts,
      forceDisableWhistle,
      handlePlayAudioFromCharOffset,
      startAiTtsGuarded,
    ]
  );

  const handleToolbarAiTtsClick = () => {
    if (!selectedDoc) return;
    const selRange = docViewRef.current?.getActiveSelectionRange() || null;
    if (selRange && selRange.text) {
      docViewRef.current?.clearSelectionIfActive();
      speakSelectionPreferLocalAudio(
        selRange.text,
        selRange.startOffset >= 0 ? selRange.startOffset : undefined
      );
      return;
    }
    const startOffset = docViewRef.current?.getCurrentVisibleCharOffset() ?? 0;
    startAiTtsGuarded({
      kind: 'page',
      content: selectedDoc.content || '',
      startOffset,
    });
  };

  const { reconcileDailyPodcastAudio, untrackManagedDailyAudio, syncingDailyAudio } =
    usePodcastManager({
      folders,
      docs,
      ready: docBodiesHydrated && (!storageDir.initialized || startupLocalFsCheckDone),
      onToast: showFeedToast,
      onAudioBindingChanged: reloadAudioBinding,
    });

  const ensureManagedSubscriptionFolder = (
    folderName: string,
    preferredFolderId?: string,
    category?: FolderCategory
  ): FolderNode | null => {
    const trimmed = folderName.trim();
    if (!trimmed || isReservedInboxName(trimmed)) return null;
    const existing = foldersRef.current.find(
      (f) =>
        !f.deleted &&
        (f.name.trim().toLowerCase() === trimmed.toLowerCase() ||
          (preferredFolderId && f.id === preferredFolderId))
    );
    if (existing) {
      if (category && !existing.category) {
        const updatedExisting: FolderNode = {
          ...existing,
          category,
          updatedAt: Date.now(),
        };
        const updatedFolders = foldersRef.current.map((f) =>
          f.id === existing.id ? updatedExisting : f
        );
        foldersRef.current = updatedFolders;
        setFolders(updatedFolders);
        setFoldersDirty(true);
        markAutoCatalogDirty();
        return updatedExisting;
      }
      return existing;
    }
    const now = Date.now();
    // If a soft-deleted folder with the canonical preferredFolderId exists in Trash,
    // revive that canonical ID cleanly (keeping any previously trashed docs in Trash as standalone items)
    // so re-subscribing never fragments into random folder IDs.
    const deletedPreferred = preferredFolderId
      ? foldersRef.current.find((f) => f.deleted && f.id === preferredFolderId)
      : undefined;
    if (deletedPreferred) {
      const revived: FolderNode = {
        ...deletedPreferred,
        name: trimmed,
        parentId: null,
        deleted: false,
        deletedAt: undefined,
        updatedAt: now,
        ...(category ? { category } : {}),
      };
      const updatedFolders = insertFolderAtCategoryEnd(
        foldersRef.current,
        revived,
        customRssFeedsRef.current,
        now
      );
      foldersRef.current = updatedFolders;
      setFolders(updatedFolders);
      // Detach deletedByFolderId on previously trashed docs so they remain in Trash instead of silently resurrecting
      const hasAttachedTrashedDocs = docsRef.current.some(
        (d) => d.deleted && d.deletedByFolderId === deletedPreferred.id
      );
      if (hasAttachedTrashedDocs) {
        setDocs((prev) => {
          const nextDocs = prev.map((d) =>
            d.deleted && d.deletedByFolderId === deletedPreferred.id
              ? { ...d, deletedByFolderId: undefined }
              : d
          );
          docsRef.current = nextDocs;
          return nextDocs;
        });
      }
      setFoldersDirty(true);
      markAutoCatalogDirty();
      return updatedFolders.find((f) => f.id === revived.id) ?? revived;
    }

    const canUsePreferredId =
      Boolean(preferredFolderId) &&
      !foldersRef.current.some((f) => f.id === preferredFolderId);
    const next: FolderNode = {
      id: canUsePreferredId
        ? (preferredFolderId as string)
        : `folder_${now}_${Math.random().toString(36).slice(2, 6)}`,
      name: trimmed,
      parentId: null,
      order: 0,
      updatedAt: now,
      ...(category ? { category } : {}),
    };
    const updatedFolders = insertFolderAtCategoryEnd(
      foldersRef.current,
      next,
      customRssFeedsRef.current,
      now
    );
    foldersRef.current = updatedFolders;
    setFolders(updatedFolders);
    setFoldersDirty(true);
    markAutoCatalogDirty();
    return updatedFolders.find((f) => f.id === next.id) ?? next;
  };

  const cleanupUnsubscribedFolder = (
    folderId: string,
    docIdsToTrash: string[],
    trashFolderItself: boolean
  ) => {
    const idSet = new Set(docIdsToTrash);
    const now = Date.now();
    const shouldTrashFolder =
      trashFolderItself && Boolean(folderId) && folderId !== INBOX_FOLDER_ID;

    if (selectedDocId && idSet.has(selectedDocId)) {
      forceStopAudio();
      setSelectedDocId(null);
      if (mainView === 'doc') {
        setMainView('tree');
      }
    }

    let nextDocsSnapshot = docsRef.current;
    if (idSet.size > 0) {
      nextDocsSnapshot = docsRef.current.map((d) =>
        idSet.has(d.id) && !d.deleted
          ? {
              ...d,
              deleted: true,
              deletedAt: now,
              deletedByFolderId: shouldTrashFolder ? folderId : undefined,
              updatedAt: now,
              syncStatus: 'dirty' as const,
            }
          : d
      );
      docsRef.current = nextDocsSnapshot;
      setDocs(nextDocsSnapshot);
    }

    if (shouldTrashFolder) {
      const stillHasLiveDoc = nextDocsSnapshot.some(
        (d) => !d.deleted && d.folderId === folderId
      );
      if (!stillHasLiveDoc) {
        const nextFolders = foldersRef.current.map((f) =>
          f.id === folderId && !f.deleted
            ? { ...f, deleted: true, deletedAt: now, updatedAt: now }
            : f
        );
        foldersRef.current = nextFolders;
        setFolders(nextFolders);
        setCollapsedFolderIds((prev) => prev.filter((id) => id !== folderId));
        setFoldersDirty(true);
      }
    }

    if (
      activeTarget &&
      ((shouldTrashFolder && activeTarget.kind === 'folder' && activeTarget.id === folderId) ||
        (activeTarget.kind === 'doc' && idSet.has(activeTarget.id)))
    ) {
      setActiveTarget(null);
    }
    if (
      cutItem &&
      ((shouldTrashFolder && cutItem.kind === 'folder' && cutItem.id === folderId) ||
        (cutItem.kind === 'doc' && idSet.has(cutItem.id)))
    ) {
      setCutItem(null);
    }

    if (idSet.size > 0 || shouldTrashFolder) {
      markAutoCatalogDirty();
    }
  };

  const trashManagedSubscriptionDocs = (docIds: string[]) => {
    if (!docIds || docIds.length === 0) return;
    const idSet = new Set(docIds);
    const now = Date.now();
    setDocs((prev) => {
      const next = prev.map((d) =>
        idSet.has(d.id) && !d.deleted
          ? {
              ...d,
              deleted: true,
              deletedAt: now,
              deletedByFolderId: undefined,
              updatedAt: now,
              syncStatus: 'dirty' as const,
            }
          : d
      );
      docsRef.current = next;
      return next;
    });
    if (activeTarget?.kind === 'doc' && idSet.has(activeTarget.id)) {
      setActiveTarget(null);
    }
    if (cutItem?.kind === 'doc' && idSet.has(cutItem.id)) {
      setCutItem(null);
    }
    markAutoCatalogDirty();
  };

  const {
    podcastSettings,
    podcastSyncStatus,
    syncedDocCountByPodcast,
    podcastFolderIdToId,
    refreshingPodcastId,
    downloadingPodcastFolderIds,
    getPodcastUnsubscribeImpact,
    togglePodcastSubscription,
    updatePodcastFetchRangeDays,
    updatePodcastFetchCount,
    updatePodcastMaxRetainCount,
    updatePodcastWifiOnlyAudio,
    togglePodcastBatchRefresh,
    updatePodcastAutoClearCompleted,
    reorderPodcasts,
    syncPodcastsNow,
    refreshPodcastBatch,
    completeAndSyncPodcastDoc,
    purgeTrashedPodcastAudio,
    cancelPodcastSync,
    applySyncedPodcastSettings,
  } = usePodcastSubscriptions({
    folders,
    docs,
    activeDocId: mainView === 'doc' ? selectedDocId : null,
    deferredCompletedDocIdsRef: pendingCompletedDocIdsRef,
    onEnsureFolder: ensureManagedSubscriptionFolder,
    onImportPodcastDoc: async ({ title, content, folderId, fixedId, pubDateMs, getSiblingPubDateMs }) => {
      const ids = await handleImportDocs(
        [{ title, content, folderId, format: 'txt', fixedId, pubDateMs }],
        getSiblingPubDateMs ? { getSiblingPubDateMs } : undefined
      );
      return ids[0] ?? null;
    },
    onTrashDocs: trashManagedSubscriptionDocs,
    onCleanupUnsubscribedFolder: cleanupUnsubscribedFolder,
    onAudioBindingChanged: (docId: string) => {
      refreshBoundAudioDocIds();
      reloadAudioBinding(docId);
    },
    onToast: showFeedToast,
    onSettingsChanged: () => markAutoCatalogDirty(),
  });

  const handleToggleShowWhistleButton = useCallback(() => {
    setShowWhistleButton((prev) => {
      const next = !prev;
      const current = loadReaderSettings();
      saveReaderSettings({ ...current, showWhistleButton: next });
      if (!next) {
        forceDisableWhistle();
      }
      return next;
    });
  }, [forceDisableWhistle]);

  const {
    rssSettings,
    rssSyncStatus,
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
    syncRssNow,
    refreshRssBatch,
    completeAndSyncRssDoc,
    cancelRssSync,
    applySyncedRssSettings,
  } = useRssSubscriptions({
    folders,
    docs,
    activeDocId: mainView === 'doc' ? selectedDocId : null,
    deferredCompletedDocIdsRef: pendingCompletedDocIdsRef,
    startupReady: docBodiesHydrated,
    onEnsureFolder: ensureManagedSubscriptionFolder,
    onImportRssDoc: async ({ title, content, folderId, fixedId, pubDateMs, getSiblingPubDateMs }) => {
      const ids = await handleImportDocs(
        [{ title, content, folderId, format: 'txt', fixedId, pubDateMs }],
        getSiblingPubDateMs ? { getSiblingPubDateMs } : undefined
      );
      return ids[0] ?? null;
    },
    onTrashDocs: trashManagedSubscriptionDocs,
    onCleanupUnsubscribedFolder: cleanupUnsubscribedFolder,
    onToast: showFeedToast,
    onSettingsChanged: () => markAutoCatalogDirty(),
  });
  allRssFolderIdsRef.current = allRssFolderIds;
  completeAndSyncPodcastDocRef.current = completeAndSyncPodcastDoc;
  completeAndSyncRssDocRef.current = completeAndSyncRssDoc;
  purgeTrashedPodcastAudioRef.current = purgeTrashedPodcastAudio;

  useEffect(() => {
    const onHiddenFlushCompleted = () => {
      if (document.visibilityState === 'hidden') {
        const activeId = mainViewRef.current === 'doc' ? (selectedDocIdRef.current ?? undefined) : undefined;
        flushPendingCompletedDocsRef.current(activeId);
      }
    };
    document.addEventListener('visibilitychange', onHiddenFlushCompleted);
    return () => document.removeEventListener('visibilitychange', onHiddenFlushCompleted);
  }, []);
  customRssFeedsRef.current = rssSettings.customFeeds;
  const rssSettingsRef = useRef(rssSettings);
  rssSettingsRef.current = rssSettings;
  const podcastSettingsRef = useRef(podcastSettings);
  podcastSettingsRef.current = podcastSettings;

  const getSyncedFetchSubscriptionsSnapshot = (): SyncedFetchSubscriptions =>
    extractSyncedFetchSubscriptions(rssSettingsRef.current, podcastSettingsRef.current);

  const applySyncedFetchSubscriptions = (subs?: SyncedFetchSubscriptions) => {
    if (!subs) return;
    if (subs.rss) {
      applySyncedRssSettings(subs.rss);
    }
    if (subs.podcast) {
      applySyncedPodcastSettings(subs.podcast);
    }
  };
  getSyncedFetchSubscriptionsRef.current = getSyncedFetchSubscriptionsSnapshot;
  applySyncedFetchSubscriptionsRef.current = applySyncedFetchSubscriptions;

  // Mirror RSS / podcast custom feeds & subscription settings changes to local folder backup (.feiread-index.json)
  useEffect(() => {
    if (!docBodiesHydrated || !storageDir.initialized || !localFsReady) return;
    if (localFsTimerRef.current !== null) {
      window.clearTimeout(localFsTimerRef.current);
    }
    const delayMs = lanWebDavRunningRef.current && isLanWebDavWriteBusyNow() ? 1600 : 280;
    localFsTimerRef.current = window.setTimeout(() => {
      localFsTimerRef.current = null;
      void syncWorkspaceToLocalFs(foldersRef.current, docsRef.current, storageDirRef.current, {
        fetchSubscriptions: getSyncedFetchSubscriptionsRef.current(),
      });
    }, delayMs);
    return () => {
      if (localFsTimerRef.current !== null) {
        window.clearTimeout(localFsTimerRef.current);
        localFsTimerRef.current = null;
      }
    };
  }, [
    rssSettings.updatedAt,
    podcastSettings.updatedAt,
    docBodiesHydrated,
    storageDir.initialized,
    localFsReady,
  ]);

  const folderCategoryMigratedRef = useRef(false);
  useEffect(() => {
    if (folderCategoryMigratedRef.current) return;
    folderCategoryMigratedRef.current = true;
    const migrated = migrateLegacyFoldersByCategoryOnce(
      foldersRef.current,
      rssSettings.customFeeds
    );
    if (migrated.changed) {
      foldersRef.current = migrated.folders;
      setFolders(migrated.folders);
      setFoldersDirty(true);
    }

    const hasExistingSubs =
      (rssSettingsRef.current.updatedAt || 0) > 0 ||
      (podcastSettingsRef.current.updatedAt || 0) > 0;
    if (hasExistingSubs) {
      let alreadyQueued = false;
      try {
        alreadyQueued = localStorage.getItem('feiread_fetch_sub_sync_queued_v1') === '1';
        if (!alreadyQueued) {
          localStorage.setItem('feiread_fetch_sub_sync_queued_v1', '1');
        }
      } catch {
        alreadyQueued = true;
      }
      if (!alreadyQueued) {
        markAutoCatalogDirty();
      }
    }
  }, [rssSettings.customFeeds]);

  const folderCategoryById = useMemo(() => {
    const map: Record<string, FolderCategory> = {};
    for (const f of activeFolders) {
      map[f.id] = resolveFolderCategory(f, rssSettings.customFeeds);
    }
    return map;
  }, [activeFolders, rssSettings.customFeeds]);

  const selectedTreeDoc = useMemo(() => {
    if (activeTarget?.kind !== 'doc') return null;
    return docs.find((d) => !d.deleted && d.id === activeTarget.id) ?? null;
  }, [activeTarget, docs]);

  const handleOpenTreeAudioModal = async () => {
    if (!selectedTreeDoc) return;
    const existing = await getDocAudioBinding(selectedTreeDoc.id);
    setTreeAudioModalTarget({ doc: selectedTreeDoc, binding: existing });
  };

  const handleSaveTreeAudioBinding = async (next: DocAudioBinding) => {
    await saveDocAudioBinding(next);
    if (!next.managedByApp) {
      untrackManagedDailyAudio(next.docId);
    }
    refreshBoundAudioDocIds();
    reloadAudioBinding(next.docId);
    setTreeAudioModalTarget((prev) =>
      prev && prev.doc.id === next.docId ? { ...prev, binding: next } : prev
    );
    const count = next.tracks?.length ?? 0;
    showToast(
      count > 1
        ? `已附加有声书文件夹（共 ${count} 轨）`
        : `已附加音频：${next.fileName}`
    );
  };

  const handleUnbindTreeAudio = async (docId: string) => {
    await deleteDocAudioBinding(docId);
    untrackManagedDailyAudio(docId);
    refreshBoundAudioDocIds();
    reloadAudioBinding(docId);
    setTreeAudioModalTarget(null);
    showToast('已解绑音频');
  };

  const closeMdictPopup = () => {
    if (footerCloseMdictFallbackTimerRef.current !== null) {
      window.clearTimeout(footerCloseMdictFallbackTimerRef.current);
      footerCloseMdictFallbackTimerRef.current = null;
    }
    mdictLookupReqRef.current++;
    pendingMdictAutoExpandRef.current = false;
    mdictPendingEditOriginRef.current = null;
    setMdictLookupPending(false);
    setMdictLookup(null);
  };

  const dismissReadingOverlaysAndSelection = () => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    closeMdictPopup();
    setNotePopoverState(null);
    if (docViewRef.current) {
      docViewRef.current.clearPopupsAndSelection();
    } else {
      try {
        window.getSelection()?.removeAllRanges();
      } catch {
        // ignore
      }
    }
  };

  const runMdictLookup = async (
    word: string,
    placement: 'top' | 'bottom',
    preferredDictId?: string | null,
    dictListOverride?: MdictDictionarySummary[],
    options?: {
      pushHistory?: boolean;
      isLiveEdit?: boolean;
      keepOpenOnMiss?: boolean;
      preserveOnMiss?: boolean;
      historyOverride?: MdictHistoryEntry[];
      restoreScrollTop?: number | null;
    }
  ): Promise<'hit' | 'miss' | 'cancelled'> => {
    const sourceDicts = dictListOverride || mdictDicts;
    if (sourceDicts.length === 0) return 'miss';

    const cleanedWord = word.trim();
    const prevLookup = mdictLookupRef.current;

    // Build next history stack cleanly
    let nextHistory: MdictHistoryEntry[] = [];
    if (options?.historyOverride) {
      nextHistory = options.historyOverride;
    } else if (options?.pushHistory && prevLookup) {
      const prevDictId = prevLookup.results[prevLookup.currentIndex]?.dictId ?? activeMdictId;
      const prevScroll = mdictPopupRef.current?.getScrollTop() ?? 0;
      const baseHistory = prevLookup.history;
      const originToPush =
        mdictPendingEditOriginRef.current ??
        (prevLookup.results.length > 0 &&
        prevLookup.queryWord.trim().toLowerCase() !== cleanedWord.toLowerCase()
          ? {
              queryWord: prevLookup.queryWord,
              dictId: prevDictId,
              scrollTop: prevScroll,
            }
          : null);
      if (
        originToPush &&
        originToPush.queryWord.trim().toLowerCase() !== cleanedWord.toLowerCase()
      ) {
        const last = baseHistory[baseHistory.length - 1];
        if (!last || last.queryWord.trim().toLowerCase() !== originToPush.queryWord.trim().toLowerCase()) {
          nextHistory = [...baseHistory, originToPush];
        } else {
          nextHistory = baseHistory;
        }
      } else {
        nextHistory = baseHistory;
      }
      mdictPendingEditOriginRef.current = null;
    } else if (options?.isLiveEdit && prevLookup) {
      nextHistory = prevLookup.history;
    } else {
      mdictPendingEditOriginRef.current = null;
      nextHistory = [];
    }

    if (!cleanedWord) {
      if (options?.keepOpenOnMiss || options?.isLiveEdit) {
        mdictLookupReqRef.current++;
        setMdictLookupPending(false);
        setMdictLookup((prev) =>
          prev
            ? {
                ...prev,
                queryWord: '',
                loading: false,
                results: [],
                currentIndex: 0,
                suggestions: [],
                error: null,
                history: nextHistory,
                restoreScrollTop: null,
              }
            : null
        );
      }
      return 'miss';
    }

    const firstId =
      preferredDictId && sourceDicts.some((d) => d.id === preferredDictId)
        ? preferredDictId
        : activeMdictId && sourceDicts.some((d) => d.id === activeMdictId)
          ? activeMdictId
          : sourceDicts[0].id;
    const orderedIds = [
      firstId,
      ...sourceDicts.map((d) => d.id).filter((id) => id !== firstId),
    ];

    const reqId = ++mdictLookupReqRef.current;
    setMdictLookupPending(true);
    let foundMatch = false;

    try {
      const shouldFetchSuggestions = Boolean(options?.isLiveEdit || options?.keepOpenOnMiss);
      let latestSuggestions: string[] = [];
      let hasOpenedPopup = false;
      let resolvedHistory = nextHistory;

      const commitLiveEditHistoryIfNeeded = () => {
        if (options?.isLiveEdit && mdictPendingEditOriginRef.current) {
          const origin = mdictPendingEditOriginRef.current;
          if (origin.queryWord.trim().toLowerCase() !== cleanedWord.toLowerCase()) {
            const last = resolvedHistory[resolvedHistory.length - 1];
            if (
              !last ||
              last.queryWord.trim().toLowerCase() !== origin.queryWord.trim().toLowerCase()
            ) {
              resolvedHistory = [...resolvedHistory, origin];
            }
            mdictPendingEditOriginRef.current = null;
          }
        }
      };

      const suggestionsPromise = shouldFetchSuggestions
        ? searchMdictHeadwordsAsync(orderedIds, cleanedWord, 25)
            .then((words) => {
              if (mdictLookupReqRef.current !== reqId) return words;
              latestSuggestions = words;
              if (hasOpenedPopup) {
                setMdictLookup((prev) =>
                  prev && prev.queryWord === cleanedWord
                    ? { ...prev, suggestions: words }
                    : prev
                );
              }
              return words;
            })
            .catch(() => [] as string[])
        : Promise.resolve<string[]>([]);

      await lookupMdictWordProgressive(orderedIds, cleanedWord, {
        isCancelled: () => mdictLookupReqRef.current !== reqId,
        onUpdate: (results, done) => {
          if (mdictLookupReqRef.current !== reqId) return;

          if (results.length > 0) {
            foundMatch = true;
            commitLiveEditHistoryIfNeeded();
            if (!hasOpenedPopup) {
              hasOpenedPopup = true;
              setMdictLookupPending(false);
              setMdictLookup({
                queryWord: cleanedWord,
                placement,
                loading: false,
                results,
                currentIndex: 0,
                suggestions: shouldFetchSuggestions ? latestSuggestions : [],
                error: null,
                history: resolvedHistory,
                restoreScrollTop: options?.restoreScrollTop ?? null,
              });
            } else {
              // Secondary dictionaries finished in background: append matches without
              // replacing the displayed result object reference so shadow DOM won't flicker.
              setMdictLookup((prev) => {
                if (!prev || prev.queryWord !== cleanedWord) return prev;
                const safeIndex =
                  prev.currentIndex >= 0 && prev.currentIndex < results.length
                    ? prev.currentIndex
                    : 0;
                return {
                  ...prev,
                  results,
                  currentIndex: safeIndex,
                };
              });
            }
            return;
          }

          if (done) {
            if (options?.preserveOnMiss) {
              return;
            }
            if (!options?.keepOpenOnMiss && !options?.isLiveEdit) {
              // Close dictionary popup when selected text has no match so floating Copy popover can appear
              setMdictLookup(null);
            } else {
              hasOpenedPopup = true;
              setMdictLookup({
                queryWord: cleanedWord,
                placement,
                loading: false,
                results: [],
                currentIndex: 0,
                suggestions: shouldFetchSuggestions ? latestSuggestions : [],
                error: null,
                history: resolvedHistory,
                restoreScrollTop: options?.restoreScrollTop ?? null,
              });
            }
          }
        },
      });

      await suggestionsPromise;
      if (mdictLookupReqRef.current !== reqId) return 'cancelled';
      return foundMatch ? 'hit' : 'miss';
    } catch {
      if (mdictLookupReqRef.current !== reqId) return 'cancelled';
      if (options?.preserveOnMiss) {
        return 'miss';
      }
      if (options?.keepOpenOnMiss || options?.isLiveEdit) {
        setMdictLookup((prev) =>
          prev
            ? {
                ...prev,
                queryWord: cleanedWord,
                loading: false,
                results: [],
                currentIndex: 0,
                suggestions: [],
                error: '查词失败，请重试',
                restoreScrollTop: null,
              }
            : null
        );
      } else {
        setMdictLookup(null);
      }
      return 'miss';
    } finally {
      if (mdictLookupReqRef.current === reqId) {
        setMdictLookupPending(false);
      }
    }
  };

  const handleProbeMdictPhrase = async ({
    phrase,
    placement,
    isFinalRelease = false,
  }: {
    phrase: string;
    placement: 'top' | 'bottom';
    isFinalRelease?: boolean;
  }): Promise<MdictPhraseProbeOutcome> => {
    if (mdictDicts.length === 0) return 'miss';
    const cleaned = phrase.trim();
    if (!cleaned) return 'miss';

    setNotePopoverState(null);
    pendingMdictAutoExpandRef.current = false;

    // If the popup is already showing a valid match for this exact phrase
    // (e.g., primary dictionary hit while secondary dictionaries are still scanning),
    // immediately confirm the hit without cancelling or restarting the progressive lookup.
    const currentLookup = mdictLookupRef.current;
    if (
      currentLookup &&
      currentLookup.results.length > 0 &&
      currentLookup.queryWord.trim().toLowerCase() === cleaned.toLowerCase()
    ) {
      return 'hit';
    }

    const status = await runMdictLookup(cleaned, placement, undefined, undefined, {
      preserveOnMiss: !isFinalRelease,
    });
    if (status === 'hit') {
      return 'hit';
    }
    if (status === 'cancelled') {
      return 'cancelled';
    }
    if (isFinalRelease) {
      setMdictLookup(null);
      return 'miss';
    }
    // Mid-drag miss: keep the user's word-by-word phrase drag alive without forcing sentence snap
    // or closing the preview prematurely while they are still sliding across words.
    return 'miss';
  };

  const handleLiveMdictQuery = (rawQuery: string) => {
    const cur = mdictLookupRef.current;
    if (!cur) return;
    const trimmed = rawQuery.trim();
    // Remember the last viewed definition before the user edits away to another word
    if (
      !mdictPendingEditOriginRef.current &&
      cur.results.length > 0 &&
      cur.queryWord.trim().toLowerCase() !== trimmed.toLowerCase()
    ) {
      mdictPendingEditOriginRef.current = {
        queryWord: cur.queryWord,
        dictId: cur.results[cur.currentIndex]?.dictId ?? activeMdictId,
        scrollTop: mdictPopupRef.current?.getScrollTop() ?? 0,
      };
    }
    const currentDictId = cur.results[cur.currentIndex]?.dictId || activeMdictId;
    void runMdictLookup(rawQuery, cur.placement, currentDictId, undefined, {
      isLiveEdit: true,
      keepOpenOnMiss: true,
    });
  };

  const handleSelectMdictSuggestion = (word: string) => {
    const cur = mdictLookupRef.current;
    if (!cur) return;
    const currentDictId = cur.results[cur.currentIndex]?.dictId || activeMdictId;
    void runMdictLookup(word, cur.placement, currentDictId, undefined, {
      pushHistory: true,
      keepOpenOnMiss: true,
    });
  };

  const handleMdictGoBack = () => {
    const cur = mdictLookupRef.current;
    if (!cur || cur.history.length === 0) return;
    const nextHistory = cur.history.slice(0, -1);
    const target = cur.history[cur.history.length - 1];
    mdictPendingEditOriginRef.current = null;
    void runMdictLookup(target.queryWord, cur.placement, target.dictId, undefined, {
      historyOverride: nextHistory,
      keepOpenOnMiss: true,
      restoreScrollTop: target.scrollTop,
    });
  };

  const handleCycleMdictResult = () => {
    setMdictLookup((prev) => {
      if (!prev || prev.results.length <= 1) return prev;
      return {
        ...prev,
        currentIndex: (prev.currentIndex + 1) % prev.results.length,
        restoreScrollTop: null,
      };
    });
  };

  const handleSelectActiveMdict = (dictId: string) => {
    setActiveMdictId(dictId);
    saveActiveMdictId(dictId);
  };

  const handleImportMdictFiles = async (files: FileList) => {
    const dictFiles: File[] = [];
    const cssFiles: File[] = [];

    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const lower = f.name.toLowerCase();
      if (lower.endsWith('.mdx')) {
        dictFiles.push(f);
      } else if (lower.endsWith('.css')) {
        cssFiles.push(f);
      } else {
        throw new Error(`不支持的文件「${f.name}」，请选择 .mdx 词典或 .css 样式文件`);
      }
    }

    const imported: MdictDictionarySummary[] = [];
    for (const f of dictFiles) {
      const summary = await importMdictFile(f);
      imported.push(summary);
    }

    let currentList = await listMdictDictionaries();
    let nextActiveId = activeMdictId;
    if (imported.length > 0 && (!nextActiveId || !currentList.some((d) => d.id === nextActiveId))) {
      nextActiveId = imported[0].id;
      setActiveMdictId(nextActiveId);
      saveActiveMdictId(nextActiveId);
    }

    // Match each selected .css file to its corresponding .mdx dictionary
    for (const cssFile of cssFiles) {
      const cssBase = cssFile.name.replace(/\.css$/i, '').toLowerCase();
      const matched =
        imported.find((d) => stripDictExt(d.fileName).toLowerCase() === cssBase) ||
        currentList.find((d) => stripDictExt(d.fileName).toLowerCase() === cssBase) ||
        (imported.length === 1 ? imported[0] : null) ||
        (currentList.length === 1 ? currentList[0] : null) ||
        (dictFiles.length === 0 && nextActiveId
          ? currentList.find((d) => d.id === nextActiveId) || null
          : null);

      if (!matched) {
        throw new Error(
          `未找到与「${cssFile.name}」同名的词典，请点击对应词典右侧的「样式」按钮手动导入`
        );
      }
      await attachMdictCss(matched.id, cssFile);
    }

    if (cssFiles.length > 0) {
      currentList = await listMdictDictionaries();
    }
    invalidateMdictWorkerCache();
    setMdictDicts(currentList);
    if (currentList.length > 0) {
      prewarmMdictWorker(currentList.map((d) => d.id));
    }
    if (mdictLookup && (cssFiles.length > 0 || imported.length > 0)) {
      const currentDictId =
        mdictLookup.results[mdictLookup.currentIndex]?.dictId || nextActiveId;
      void runMdictLookup(mdictLookup.queryWord, mdictLookup.placement, currentDictId, currentList);
    }
  };

  const handleAttachMdictCss = async (dictId: string, cssFile: File) => {
    await attachMdictCss(dictId, cssFile);
    invalidateMdictWorkerCache(dictId);
    const updatedList = await listMdictDictionaries();
    setMdictDicts(updatedList);
    if (mdictLookup) {
      const currentDictId = mdictLookup.results[mdictLookup.currentIndex]?.dictId || dictId;
      void runMdictLookup(mdictLookup.queryWord, mdictLookup.placement, currentDictId, updatedList);
    }
  };

  const handleDeleteMdictDict = async (id: string) => {
    await deleteMdictDictionary(id);
    invalidateMdictWorkerCache(id);
    const updatedList = await listMdictDictionaries();
    setMdictDicts(updatedList);
    let nextActive = activeMdictId;
    if (activeMdictId === id) {
      nextActive = updatedList[0]?.id || null;
      setActiveMdictId(nextActive);
      saveActiveMdictId(nextActive);
    }
    if (updatedList.length === 0) {
      setMdictLookup(null);
    } else if (mdictLookup) {
      const currentDictId = mdictLookup.results[mdictLookup.currentIndex]?.dictId;
      const preferred = currentDictId && currentDictId !== id ? currentDictId : nextActive;
      void runMdictLookup(mdictLookup.queryWord, mdictLookup.placement, preferred, updatedList);
    }
  };

  const handleReorderMdictDicts = (orderedIds: string[], commit = true) => {
    setMdictDicts((prev) => {
      const byId = new Map(prev.map((d) => [d.id, d]));
      const next: MdictDictionarySummary[] = [];
      for (const id of orderedIds) {
        const found = byId.get(id);
        if (found) {
          next.push({ ...found, sortOrder: next.length });
          byId.delete(id);
        }
      }
      for (const leftover of byId.values()) {
        next.push({ ...leftover, sortOrder: next.length });
      }
      return next;
    });
    if (commit) {
      void reorderMdictDictionaries(orderedIds).catch(() => {
        // ignore storage errors
      });
    }
  };

  // Batch Import .txt / .md / ebook / pasted text (defaults to .txt storage format, silently deduplicates)
  const handleImportDocs = async (
    items: Array<{
      title: string;
      content: string;
      folderId: string | null;
      format?: 'txt' | 'md';
      images?: ExtractedEbookImage[];
      fixedId?: string;
      pubDateMs?: number;
    }>,
    options?: {
      getSiblingPubDateMs?: (docId: string) => number | undefined;
    }
  ) => {
    const now = Date.now();
    const created: ArticleDoc[] = [];
    const createdHasExplicitOrder = new Set<string>();
    const pendingSiblingOrderUpdates = new Map<string, number>();
    const matchedExistingIds: string[] = [];
    let totalSavedImages = 0;
    let totalFailedImages = 0;
    let imageTarget: 'local-fs' | 'browser-cache' = 'local-fs';

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.folderId === INBOX_FOLDER_ID) continue;

      if (item.images && item.images.length > 0) {
        const res = await saveLocalImageFiles(item.images, storageDirRef.current);
        totalSavedImages += res.savedCount;
        totalFailedImages += res.failedCount;
        imageTarget = res.target;
      }

      const existingPool = [...docsRef.current, ...created].map((d) =>
        pendingSiblingOrderUpdates.has(d.id)
          ? { ...d, order: pendingSiblingOrderUpdates.get(d.id)! }
          : d
      );
      if (item.fixedId) {
        const existingByFixedId = existingPool.find((d) => !d.deleted && d.id === item.fixedId);
        if (existingByFixedId) {
          if (!matchedExistingIds.includes(existingByFixedId.id)) {
            matchedExistingIds.push(existingByFixedId.id);
          }
          continue;
        }
      }

      const dupRes = await resolveDuplicateDocImport(item.title, item.content, existingPool);
      if (dupRes.action === 'skip') {
        const existingDoc = existingPool.find(
          (d) => !d.deleted && d.contentHash && d.contentHash === dupRes.contentHash
        );
        if (existingDoc && !matchedExistingIds.includes(existingDoc.id)) {
          matchedExistingIds.push(existingDoc.id);
        }
        continue;
      }

      const canUseFixedId =
        Boolean(item.fixedId) && !existingPool.some((d) => d.id === item.fixedId);
      const docId = canUseFixedId
        ? (item.fixedId as string)
        : `doc_${now + i}_${Math.random().toString(36).slice(2, 6)}`;

      let initialOrder = 0;
      if (
        options?.getSiblingPubDateMs &&
        typeof item.pubDateMs === 'number' &&
        Number.isFinite(item.pubDateMs) &&
        item.pubDateMs > 0
      ) {
        const ordered = computeOrderedInsertOrder(
          existingPool,
          item.folderId,
          item.pubDateMs,
          options.getSiblingPubDateMs
        );
        initialOrder = ordered.order;
        createdHasExplicitOrder.add(docId);
        for (const upd of ordered.siblingOrderUpdates) {
          pendingSiblingOrderUpdates.set(upd.id, upd.order);
        }
      }

      created.push({
        id: docId,
        title: dupRes.title,
        folderId: item.folderId,
        order: initialOrder,
        content: item.content,
        contentHash: dupRes.contentHash,
        excerpt: extractExcerpt(item.content),
        tags: [],
        starred: false,
        readProgress: 0,
        lastReadAt: null,
        lastMode: 'read',
        lastScrollTop: 0,
        format: item.format ?? 'txt',
        createdAt: now + i,
        updatedAt: now + i,
        syncStatus: 'dirty',
        byteSize: getByteSize(item.content),
      });
    }

    if (created.length > 0) {
      setDocs((prev) => {
        let base = dedupeDocsById(prev);
        if (pendingSiblingOrderUpdates.size > 0) {
          base = base.map((d) =>
            pendingSiblingOrderUpdates.has(d.id)
              ? {
                  ...d,
                  order: pendingSiblingOrderUpdates.get(d.id)!,
                  updatedAt: now,
                  syncStatus: 'dirty',
                }
              : d
          );
        }
        const existingIds = new Set(base.map((d) => d.id));
        const uniqueNew = created.filter((d) => {
          if (existingIds.has(d.id)) return false;
          existingIds.add(d.id);
          return true;
        });
        if (uniqueNew.length === 0) {
          docsRef.current = base;
          return base;
        }
        // Assign front orders per folder for items without explicit publish-date placement
        const groupedUndated = new Map<string | null, ArticleDoc[]>();
        for (const doc of uniqueNew) {
          if (createdHasExplicitOrder.has(doc.id)) continue;
          const key = doc.folderId ?? null;
          const list = groupedUndated.get(key);
          if (list) list.push(doc);
          else groupedUndated.set(key, [doc]);
        }
        const assignedOrders = new Map<string, number>();
        if (groupedUndated.size > 0) {
          const placedExplicit = uniqueNew.filter((d) => createdHasExplicitOrder.has(d.id));
          const poolForFront = placedExplicit.length > 0 ? [...base, ...placedExplicit] : base;
          for (const [folderKey, group] of groupedUndated.entries()) {
            const startOrder = getFrontOrderStart(poolForFront, folderKey, group.length);
            group.forEach((doc, idx) => {
              assignedOrders.set(doc.id, startOrder + idx);
            });
          }
        }
        const finalNew = uniqueNew.map((doc) => ({
          ...doc,
          order: assignedOrders.has(doc.id)
            ? assignedOrders.get(doc.id)!
            : pendingSiblingOrderUpdates.get(doc.id) ?? doc.order,
        }));
        const next = [...base, ...finalNew];
        docsRef.current = next;
        return next;
      });
      markAutoCatalogDirty();
    }

    if (totalSavedImages > 0) {
      showToast(
        totalFailedImages > 0
          ? `已存 ${totalSavedImages} 张插图，${totalFailedImages} 张失败`
          : `已存 ${totalSavedImages} 张插图`
      );
    } else if (totalFailedImages > 0) {
      showToast(`已导入，${totalFailedImages} 张插图失败`);
    }

    return created.length > 0 ? created.map((d) => d.id) : matchedExistingIds;
  };

  // Local Backup & Restore (single-file .zip with images default ON, WebDAV password & ASR token included, encryption password excluded)
  const getCurrentTreeStateSnapshot = () => ({
    collapsedIds: collapsedFolderIdsRef.current,
    activeTarget: activeTargetRef.current,
    scrollTop: treeScrollTopRef.current,
    updatedAt: treeStateUpdatedAtRef.current,
  });

  const handleListLocalBackups = async (): Promise<LocalBackupSnapshotMeta[]> => {
    return listLocalBackupSnapshots(storageDirRef.current);
  };

  const handleExportLocalBackup = async (
    includeImages: boolean
  ): Promise<{ ok: boolean; message: string }> => {
    const built = await buildLocalBackupZip({
      folders: foldersRef.current,
      docs: docsRef.current,
      treeState: getCurrentTreeStateSnapshot(),
      storageConfig: storageDirRef.current,
      reason: 'manual',
      includeImages,
    });
    const saved = await saveLocalBackupSnapshot({
      bytes: built.bytes,
      fileName: built.fileName,
      manifest: built.manifest,
      storageConfig: storageDirRef.current,
    });
    const downloaded = downloadBackupBytes(built.bytes, built.fileName);
    const sizeText = formatBackupSize(built.bytes.length);
    if (saved.ok && saved.source === 'disk') {
      return {
        ok: true,
        message: `已导出（${sizeText}），并保存到 backups/${built.fileName}`,
      };
    }
    if (downloaded) {
      return {
        ok: true,
        message: `已导出 ${built.fileName}（${sizeText}）`,
      };
    }
    if (saved.ok) {
      return {
        ok: true,
        message: `已保存备份快照（${sizeText}）`,
      };
    }
    return { ok: false, message: saved.error || '导出备份失败' };
  };

  const handleReadLocalBackupSnapshotBytes = async (
    meta: LocalBackupSnapshotMeta
  ): Promise<Uint8Array | null> => {
    return readLocalBackupSnapshotBytes(meta, storageDirRef.current);
  };

  const handleDeleteLocalBackupSnapshot = async (
    meta: LocalBackupSnapshotMeta
  ): Promise<boolean> => {
    return deleteLocalBackupSnapshot(meta, storageDirRef.current);
  };

  const handleApplyLocalBackupRestore = async (
    parsed: ParsedLocalBackupPreview,
    strategy: RestoreStrategy
  ) => {
    // Safety net: automatically create a rollback snapshot before overwrite restore
    if (strategy === 'overwrite' && docsRef.current.some((d) => !d.deleted)) {
      try {
        const rollback = await buildLocalBackupZip({
          folders: foldersRef.current,
          docs: docsRef.current,
          treeState: getCurrentTreeStateSnapshot(),
          storageConfig: storageDirRef.current,
          reason: 'pre-restore',
          includeImages: true,
        });
        await saveLocalBackupSnapshot({
          bytes: rollback.bytes,
          fileName: rollback.fileName,
          manifest: rollback.manifest,
          storageConfig: storageDirRef.current,
        });
      } catch {
        // Non-fatal: continue with restore even if pre-restore snapshot fails
      }
    }

    const res = await applyLocalBackupRestore({
      parsed,
      strategy,
      currentFolders: foldersRef.current,
      currentDocs: docsRef.current,
      currentTreeState: getCurrentTreeStateSnapshot(),
      storageConfig: storageDirRef.current,
    });

    if (!res.ok) return res;

    // Prevent older restored backup from silently overwriting Jianguoyun cloud state
    autoCatalogDirtyRef.current = false;
    autoProgressDirtyRef.current = false;
    autoMutationSeqRef.current++;
    autoSyncBackoffUntilRef.current = Date.now() + 5 * 60 * 1000;

    foldersRef.current = res.folders;
    docsRef.current = res.docs;
    purgedRecordsRef.current = res.purgedRecords;
    setFolders(res.folders);
    setDocs(res.docs);
    setPurgedRecords(res.purgedRecords);

    if (res.webDavConfig) {
      const sanitized: WebDavConfig = { ...res.webDavConfig, encryptionPassword: '' };
      webDavConfigRef.current = sanitized;
      setWebDavConfig(sanitized);
    }

    if (strategy === 'overwrite') {
      collapsedFolderIdsRef.current = res.treeState.collapsedIds;
      activeTargetRef.current = res.treeState.activeTarget;
      treeScrollTopRef.current = res.treeState.scrollTop;
      treeStateUpdatedAtRef.current = res.treeState.updatedAt;
      setCollapsedFolderIds(res.treeState.collapsedIds);
      setActiveTarget(res.treeState.activeTarget);
      setTreeScrollTop(res.treeState.scrollTop);
      setTreeStateUpdatedAt(res.treeState.updatedAt);

      if (res.theme) {
        setThemeMode(res.theme);
        applyThemeMode(res.theme);
      }
      if (res.readerSettings) {
        setFontSize(res.readerSettings.fontSize);
        setAutoHyphenate(Boolean(res.readerSettings.autoHyphenate));
        setShowWhistleButton(Boolean(res.readerSettings.showWhistleButton));
        setKeepScreenOnMinutes(normalizeKeepScreenOnMinutes(res.readerSettings.keepScreenOnMinutes));
      }
      if (res.treeToolbarOrder) {
        setTreeToolbarOrder(res.treeToolbarOrder);
      }
      if (res.activeMdictId !== undefined) {
        setActiveMdictId(res.activeMdictId);
      }
      if (res.rssSettings) {
        applySyncedRssSettings(res.rssSettings);
      }
      if (res.podcastSettings) {
        applySyncedPodcastSettings(res.podcastSettings);
      }
    }

    const currentOpenId = selectedDocIdRef.current;
    if (currentOpenId && !res.docs.some((d) => !d.deleted && d.id === currentOpenId)) {
      setSelectedDocId(null);
      setMainView('tree');
    }

    refreshBoundAudioDocIds();
    return res;
  };

  // WebDAV Manual Sync
  const applyQuotaDelta = (delta: {
    uploadBytes: number;
    downloadBytes: number;
    requestCount: number;
    skippedByEtag304: number;
    skippedByHashMatch: number;
  }) => {
    setQuotaStats((prev) => ({
      ...prev,
      uploadBytes: prev.uploadBytes + delta.uploadBytes,
      downloadBytes: prev.downloadBytes + delta.downloadBytes,
      requestCount: prev.requestCount + delta.requestCount,
      skippedByEtag304: prev.skippedByEtag304 + delta.skippedByEtag304,
      skippedByHashMatch: prev.skippedByHashMatch + delta.skippedByHashMatch,
    }));
  };

  const rehydrateLockedEncryptedDocs = async (): Promise<number> => {
    let unlockedCount = 0;
    try {
      const idbRes = await hydrateDocBodiesFromIdb(docsRef.current);
      if (idbRes.hydratedCount > 0) {
        unlockedCount += idbRes.hydratedCount;
        const bodyById = new Map<string, string>();
        for (const d of idbRes.docs) {
          if (d.content) bodyById.set(d.id, d.content);
        }
        const merged = docsRef.current.map((d) => {
          if (!d.content && d.syncStatus !== 'remote-only') {
            const body = bodyById.get(d.id);
            if (body) return { ...d, content: body };
          }
          return d;
        });
        docsRef.current = merged;
        setDocs(merged);
      }
    } catch {
      // ignore IDB hydration errors
    }

    if (storageDirRef.current.initialized && localFsReady) {
      try {
        const pulled = await checkAndPullExternalLocalFsChanges(
          foldersRef.current,
          docsRef.current,
          storageDirRef.current,
          {
            forceScan: true,
            localFetchSubscriptions: getSyncedFetchSubscriptionsRef.current(),
          }
        );
        if (pulled.subscriptionsChanged && pulled.fetchSubscriptions) {
          applySyncedFetchSubscriptionsRef.current(pulled.fetchSubscriptions);
        }
        if (pulled.changed) {
          const prevEmptyCount = docsRef.current.filter((d) => !d.content).length;
          const nextEmptyCount = pulled.docs.filter((d) => !d.content).length;
          unlockedCount += Math.max(0, prevEmptyCount - nextEmptyCount);
          foldersRef.current = pulled.folders;
          docsRef.current = pulled.docs;
          setFolders(pulled.folders);
          setDocs(pulled.docs);
        }
      } catch {
        // ignore localFs pull errors
      }
    }
    return unlockedCount;
  };

  const handleSaveEncryptionPassword = async (options: {
    currentPassword?: string;
    newPassword: string;
    forceOverwrite?: boolean;
    rebuildCloudManifest?: boolean;
    draftWebDavConfig?: WebDavConfig;
  }): Promise<{
    ok: boolean;
    changed: boolean;
    previousPassword?: string;
    rebuiltCloudManifest?: boolean;
    error?: string;
  }> => {
    const previousPassword = getRuntimeEncryptionPassword();
    if (
      !options.forceOverwrite &&
      previousPassword &&
      docsRef.current.some(
        (d) => d.encrypted && !d.deleted && !d.content && d.syncStatus !== 'remote-only'
      )
    ) {
      await rehydrateLockedEncryptedDocs();
    }

    const res = await saveEncryptionPassword({
      currentPassword: options.currentPassword,
      newPassword: options.newPassword,
      forceOverwrite: options.forceOverwrite,
    });
    if (!res.ok) return res;

    setHasEncPassword(Boolean(getRuntimeEncryptionPassword()));
    let rebuiltCloudManifest = false;

    if (
      options.rebuildCloudManifest &&
      options.draftWebDavConfig &&
      options.draftWebDavConfig.username.trim() &&
      options.draftWebDavConfig.password.trim()
    ) {
      const delRes = await resetRemoteManifestOnWebDav(options.draftWebDavConfig);
      if (!delRes.ok) {
        return {
          ok: false,
          changed: res.changed,
          error: delRes.message || '清理云端旧目录索引失败，请检查网络后重试',
        };
      }
      rebuiltCloudManifest = true;
    }

    if (res.changed || rebuiltCloudManifest) {
      const nextEpoch = getEncryptionPasswordEpoch();
      setEncPasswordEpoch(nextEpoch);

      // Immediately unlock any locally stored encrypted docs that can now be decrypted with the new password
      await rehydrateLockedEncryptedDocs();

      const now = Date.now();
      const nextDocs = docsRef.current.map((d) =>
        d.encrypted && !d.deleted && !isDocBodyMissing(d)
          ? { ...d, updatedAt: now, syncStatus: 'dirty' as const, cloudBodySynced: false }
          : d
      );
      docsRef.current = nextDocs;
      setDocs(nextDocs);
      // Immediately re-encrypt cached encrypted bodies in IndexedDB under the new password
      saveDocs(nextDocs);
      setFoldersDirty(true);
      autoSyncFailCountRef.current = 0;
      autoSyncBackoffUntilRef.current = 0;
      lastAuthErrorKeyRef.current = '';

      // If LAN Direct server is currently running, refresh it with the new password
      if (lanRunning) {
        void startLanDirectServer(
          activeFolders,
          nextDocs,
          getRuntimeEncryptionPassword()
        ).catch(() => {});
      }
    }

    return {
      ok: true,
      changed: res.changed,
      previousPassword:
        !options.forceOverwrite && !rebuiltCloudManifest && previousPassword
          ? previousPassword
          : undefined,
      rebuiltCloudManifest,
    };
  };

  const handleClearEncryptionPassword = async (options: {
    currentPassword?: string;
    force?: boolean;
    rebuildCloudManifest?: boolean;
    draftWebDavConfig?: WebDavConfig;
  }): Promise<{ ok: boolean; message: string }> => {
    const previousPassword = getRuntimeEncryptionPassword();
    if (!options.force && previousPassword) {
      const verified = await verifyEncryptionPassword(options.currentPassword || '');
      if (!verified) {
        return { ok: false, message: '当前加密密码不正确' };
      }
      // Decrypt any unhydrated local encrypted docs into memory before clearing the password
      await rehydrateLockedEncryptedDocs();
    }

    const clearRes = await clearEncryptionPassword({
      currentPassword: options.currentPassword,
      force: options.force,
    });
    if (!clearRes.ok) {
      return { ok: false, message: clearRes.error || '清除加密密码失败' };
    }

    setHasEncPassword(false);
    setEncPasswordEpoch(getEncryptionPasswordEpoch());

    const now = Date.now();
    let convertedCount = 0;
    let unreadableCount = 0;
    const nextDocs = docsRef.current.map((d) => {
      if (!d.encrypted) return d;
      if (!isDocBodyMissing(d)) {
        convertedCount += 1;
        return {
          ...d,
          encrypted: false,
          excerpt: extractExcerpt(d.content),
          readAnchorText:
            d.readAnchorText ||
            (d.content ? extractReadAnchorText(d.content, d.lastCharOffset ?? 0) || undefined : undefined),
          updatedAt: now,
          syncStatus: 'dirty' as const,
          cloudBodySynced: false,
        };
      }
      if (options.force || options.rebuildCloudManifest) {
        if (!d.deleted && d.syncStatus !== 'remote-only') {
          unreadableCount += 1;
        }
        return {
          ...d,
          encrypted: false,
          updatedAt: now,
        };
      }
      return d;
    });
    docsRef.current = nextDocs;
    setDocs(nextDocs);
    // Immediately rewrite decrypted doc bodies as plaintext in IndexedDB (and localFs effect rewrites disk files)
    saveDocs(nextDocs);
    setFoldersDirty(true);
    autoSyncFailCountRef.current = 0;
    autoSyncBackoffUntilRef.current = 0;
    lastAuthErrorKeyRef.current = '';

    if (lanRunning) {
      void startLanDirectServer(activeFolders, nextDocs, '').catch(() => {});
    }

    const candidateCfg = options.draftWebDavConfig || webDavConfigRef.current;
    const hasWebDav = Boolean(candidateCfg.username.trim() && candidateCfg.password.trim());
    if (!hasWebDav) {
      const parts: string[] = ['已彻底关闭并清除本机加密密码'];
      if (convertedCount > 0) parts.push(`${convertedCount} 篇加密文档已转为明文`);
      if (unreadableCount > 0) parts.push(`另有 ${unreadableCount} 篇旧密文文档无法解开`);
      const msg = parts.join('，');
      showToast(msg);
      return { ok: true, message: msg };
    }

    const sanitizedConfig: WebDavConfig = {
      ...webDavConfigRef.current,
      ...candidateCfg,
      username: candidateCfg.username.trim(),
      password: candidateCfg.password.trim(),
      encryptionPassword: '',
      lastManifestEtag: undefined,
      lastAutoManifestEtag: undefined,
      enabled: true,
    };
    webDavConfigRef.current = sanitizedConfig;
    setWebDavConfig(sanitizedConfig);
    autoCatalogDirtyRef.current = true;
    autoMutationSeqRef.current++;

    let rebuiltCloudPlain = false;
    if (options.force || options.rebuildCloudManifest) {
      const probe = await probeRemoteManifestPassword(sanitizedConfig, '');
      if (probe.status === 'wrong-password') {
        const delRes = await resetRemoteManifestOnWebDav(sanitizedConfig);
        if (!delRes.ok) {
          return {
            ok: true,
            message: `本机密码已清除，但清理云端旧加密索引失败（${delRes.message}）`,
          };
        }
        rebuiltCloudPlain = true;
      }
    }

    const syncRes = await runSilentAutoSyncRef.current({
      forcePullCheck: true,
      bypassThrottle: true,
      isManual: true,
      previousEncryptionPassword:
        !options.force && !rebuiltCloudPlain && previousPassword ? previousPassword : undefined,
      forceDisableEncryption: true,
    });

    if (syncRes.status === 'ok') {
      void reconcileDailyPodcastAudio({ forceRetry: true });
      const parts: string[] = [
        rebuiltCloudPlain
          ? '已关闭并清除加密密码，并重建明文云端索引'
          : '已彻底关闭并清除加密密码，本机与云端已转为明文同步',
      ];
      if (convertedCount > 0) parts.push(`${convertedCount} 篇加密文档已转为明文`);
      if (unreadableCount > 0) parts.push(`${unreadableCount} 篇旧密文文档无法解开`);
      const msg = parts.join('；');
      showToast(msg);
      return { ok: true, message: msg };
    }
    if (syncRes.status === 'decrypt-error') {
      const msg = '本机密码已清除，但云端旧索引无法解密；请检查后重新同步或重设密码';
      showToast(msg);
      return { ok: true, message: msg };
    }
    if (syncRes.status === 'auth-error') {
      return {
        ok: true,
        message: '本机加密密码已清除，但坚果云账号或应用密码错误，云端尚未同步',
      };
    }
    return {
      ok: true,
      message:
        syncRes.status === 'error' && syncRes.message
          ? `本机加密密码已清除，云端同步稍后重试（${syncRes.message}）`
          : '已彻底关闭并清除本机加密密码，联网后将自动以明文同步云端',
    };
  };

  const handleSaveSyncConfig = (
    nextConfig: WebDavConfig,
    syncOptions?: {
      previousEncryptionPassword?: string;
      rebuiltCloudManifest?: boolean;
      passwordMode?: 'setup' | 'change' | 'reset';
    }
  ) => {
    const sanitizedConfig: WebDavConfig = { ...nextConfig, encryptionPassword: '' };
    webDavConfigRef.current = sanitizedConfig;
    setWebDavConfig(sanitizedConfig);
    setFoldersDirty(true);
    autoSyncFailCountRef.current = 0;
    autoSyncBackoffUntilRef.current = 0;
    lastAuthErrorKeyRef.current = '';

    if (sanitizedConfig.username.trim() && sanitizedConfig.password.trim()) {
      autoCatalogDirtyRef.current = true;
      autoMutationSeqRef.current++;
      void runSilentAutoSyncRef
        .current({
          forcePullCheck: true,
          bypassThrottle: true,
          isManual: true,
          previousEncryptionPassword: syncOptions?.previousEncryptionPassword,
        })
        .then((res) => {
          if (!appMountedRef.current) return;
          if (res.status === 'auth-error') {
            showToast('账号或密码错误');
          } else if (res.status === 'decrypt-error') {
            showToast(res.message);
          } else if (res.status === 'rate-limited') {
            showToast('请求频繁，稍后再试');
          } else if (res.status === 'error') {
            showToast(res.message || '同步失败');
          } else if (res.status === 'ok') {
            if (syncOptions?.rebuiltCloudManifest) {
              void reconcileDailyPodcastAudio({ forceRetry: true });
              showToast(
                res.addedDocsCount > 0
                  ? `密码已重置，新增 ${res.addedDocsCount} 篇`
                  : '密码已重置并同步'
              );
              return;
            }
            if (syncOptions?.passwordMode === 'change') {
              showToast('密码已改并同步');
              return;
            }
            if (syncOptions?.passwordMode === 'reset') {
              void reconcileDailyPodcastAudio({ forceRetry: true });
              showToast(
                res.addedDocsCount > 0
                  ? `密码已重设，新增 ${res.addedDocsCount} 篇`
                  : '密码已重设并同步'
              );
              return;
            }
            if (res.oversizedInboxCount > 0) {
              lastOversizedInboxNoticeAtRef.current = Date.now();
              const limitKb = getEffectiveCloudSyncMaxSizeKb(webDavConfigRef.current);
              const limitLabel = formatCloudSizeLimitLabel(limitKb > 0 ? limitKb : 200);
              showToast(
                res.addedDocsCount > 0
                  ? `新增 ${res.addedDocsCount} 篇，${res.oversizedInboxCount} 个超限`
                  : `${res.oversizedInboxCount} 个文件超 ${limitLabel}，已跳过`
              );
            } else if (res.addedDocsCount > 0) {
              showToast(
                res.dropboxError
                  ? `新增 ${res.addedDocsCount} 篇（${res.dropboxError}）`
                  : `新增 ${res.addedDocsCount} 篇`
              );
            } else if (res.dropboxError) {
              showToast(res.dropboxError);
            } else if (res.unsupportedInboxCount > 0) {
              showToast(`${res.unsupportedInboxCount} 个文件格式不支持`);
            } else if (res.skippedDuplicateInboxCount > 0) {
              showToast(`跳过 ${res.skippedDuplicateInboxCount} 篇重复文档`);
            } else if (syncOptions?.passwordMode === 'setup') {
              showToast('密码已设并同步');
            }
          }
        });
    } else if (syncOptions?.passwordMode === 'change') {
      showToast('本机加密密码已修改');
    } else if (syncOptions?.passwordMode === 'reset') {
      showToast('本机加密密码已重设');
    } else if (syncOptions?.passwordMode === 'setup') {
      showToast('本机加密密码已设置');
    }
  };

  const handleToggleLanDirect = async (next: boolean) => {
    setLanLoading(true);
    try {
      if (next) {
        const res = await startLanDirectServer(
          activeFolders,
          docs,
          getRuntimeEncryptionPassword()
        );
        setLanRunning(res.running);
        setLanUrl(res.url);
        if (res.running && res.url) {
          showToast('电脑直连已开启');
        }
      } else {
        await stopLanDirectServer();
        setLanRunning(false);
        setLanUrl('');
        showToast('电脑直连已关闭');
      }
    } catch (err) {
      setLanRunning(false);
      setLanUrl('');
      showToast(err instanceof Error ? err.message : '开启电脑直连失败');
    } finally {
      setLanLoading(false);
    }
  };

  const copyTextToClipboard = async (text: string, successMsg: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      showToast(successMsg);
    } catch {
      showToast('请长按内容手动复制');
    }
  };

  const handleCopyLanUrl = async (url: string) => {
    await copyTextToClipboard(url, '已复制直连地址');
  };

  const handleToggleLanWebDav = async (next: boolean) => {
    setLanWebDavLoading(true);
    try {
      if (next) {
        if (!isLanWebDavNativeAvailable()) {
          showToast('仅支持 Android 端');
          return;
        }
        if (!storageDirRef.current.initialized || !localFsReady) {
          showToast('请先绑定本地目录');
          return;
        }

        // Ensure latest in-app workspace files are flushed to local disk before serving
        if (localFsTimerRef.current !== null) {
          window.clearTimeout(localFsTimerRef.current);
          localFsTimerRef.current = null;
        }
        await syncWorkspaceToLocalFs(foldersRef.current, docsRef.current, storageDirRef.current, {
          fetchSubscriptions: getSyncedFetchSubscriptionsRef.current(),
        });

        const hiddenPaths = getEncryptedDocRelPaths(foldersRef.current, docsRef.current);
        const res = await startLanWebDavServer({
          basePath: DEFAULT_LAN_WEBDAV_PATH,
          hiddenPaths,
        });
        setLanWebDavRunning(res.running);
        setLanWebDavUrl(res.url);
        setLanWebDavIpUrl(res.ipUrl || '');
        setLanWebDavMdnsActive(Boolean(res.mdnsActive));
        const nextKeepAlive: LanWebDavKeepAliveStatus = {
          ignoringBatteryOptimizations: res.ignoringBatteryOptimizations ?? true,
        };
        setLanWebDavKeepAlive(nextKeepAlive);
        if (res.running && res.url) {
          showToast('局域网网络磁盘已开启');
          // On first enable, guide user once to ignore battery optimizations for stable background/screen-off connections
          if (!nextKeepAlive.ignoringBatteryOptimizations) {
            const promptKey = 'feiread_lan_webdav_battery_prompted_v1';
            let alreadyPrompted = false;
            try {
              alreadyPrompted = localStorage.getItem(promptKey) === '1';
              if (!alreadyPrompted) {
                localStorage.setItem(promptKey, '1');
              }
            } catch {
              // ignore storage errors
            }
            if (!alreadyPrompted) {
              const opt = await requestLanWebDavIgnoreBatteryOptimizations();
              setLanWebDavKeepAlive({
                ignoringBatteryOptimizations: opt.ignoring,
              });
            }
          }
        }
      } else {
        await stopLanWebDavServer();
        setLanWebDavRunning(false);
        setLanWebDavUrl('');
        setLanWebDavIpUrl('');
        setLanWebDavMdnsActive(false);
        showToast('局域网网络磁盘已关闭');
      }
    } catch (err) {
      setLanWebDavRunning(false);
      setLanWebDavUrl('');
      setLanWebDavIpUrl('');
      setLanWebDavMdnsActive(false);
      showToast(err instanceof Error ? err.message : '开启局域网网络磁盘失败');
    } finally {
      setLanWebDavLoading(false);
    }
  };

  const handleRequestLanWebDavBatteryUnrestricted = async () => {
    if (!isLanWebDavNativeAvailable()) return;
    const res = await requestLanWebDavIgnoreBatteryOptimizations();
    const latest = await getLanWebDavKeepAliveStatus();
    setLanWebDavKeepAlive({
      ignoringBatteryOptimizations: res.ignoring || latest.ignoringBatteryOptimizations,
    });
    if (res.ignoring || latest.ignoringBatteryOptimizations) {
      showToast('已设为电池无限制');
    }
  };

  const runSilentAutoSync = async (options?: {
    forcePullCheck?: boolean;
    bypassThrottle?: boolean;
    isManual?: boolean;
    skipInboxCheck?: boolean;
    previousEncryptionPassword?: string;
    forceDisableEncryption?: boolean;
  }): Promise<SilentAutoSyncResult> => {
    const cfg = webDavConfigRef.current;
    if (!cfg.username.trim() || !cfg.password.trim()) return { status: 'skipped' };
    if (!docBodiesHydratedRef.current) {
      return { status: 'skipped', reason: '正在加载本地文档，请稍后再试' };
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { status: 'offline' };
    }
    if (activeAutoSyncPromiseRef.current) {
      return { status: 'skipped', reason: '正在同步中，请稍候' };
    }
    // Pause background WebDAV sync while user is resolving Wi-Fi progress conflicts in Directory Mode,
    // but allow explicit manual pull-to-refresh to run (Wi-Fi conflict state is preserved in merge).
    if (
      !options?.isManual &&
      mainViewRef.current === 'tree' &&
      docsRef.current.some((d) => !d.deleted && d.pendingRemoteProgress?.source === 'wifi')
    ) {
      return { status: 'skipped' };
    }

    const now = Date.now();
    if (!options?.isManual && now < autoSyncBackoffUntilRef.current) {
      return { status: 'skipped' };
    }

    const hasLocalChanges = autoProgressDirtyRef.current || autoCatalogDirtyRef.current;
    if (!hasLocalChanges && !options?.forcePullCheck) return { status: 'skipped' };

    if (
      !hasLocalChanges &&
      !options?.bypassThrottle &&
      now - lastAutoPullAtRef.current < AUTO_PULL_COOLDOWN_MS
    ) {
      return { status: 'skipped' };
    }

    const seqBefore = autoMutationSeqRef.current;
    const prevLiveDocIds = new Set(
      docsRef.current.filter((d) => !d.deleted).map((d) => d.id)
    );
    const currentTreeScroll =
      mainViewRef.current === 'tree'
        ? treeViewRef.current?.getScrollTop() ?? treeScrollTopRef.current
        : treeScrollTopRef.current;
    const localTreeState: SyncedTreeState = {
      collapsedIds: collapsedFolderIdsRef.current,
      activeTarget: activeTargetRef.current,
      scrollTop: currentTreeScroll,
      updatedAt: treeStateUpdatedAtRef.current,
    };

    const task = (async (): Promise<SilentAutoSyncResult> => {
      try {
        const outcome = await runAutoMetadataProgressSync(
          cfg,
          foldersRef.current,
          docsRef.current,
          localTreeState,
          hasLocalChanges,
          purgedRecordsRef.current,
          true,
          {
            skipInboxCheck: options?.skipInboxCheck,
            forceDiscoverAlternates: Boolean(options?.isManual),
            previousEncryptionPassword: options?.previousEncryptionPassword,
            forceDisableEncryption: options?.forceDisableEncryption,
            fetchSubscriptions: getSyncedFetchSubscriptionsSnapshot(),
          }
        );
        applyQuotaDelta(outcome.quotaDelta);

        if (outcome.authFailed) {
          const stepIdx = Math.min(
            autoSyncFailCountRef.current,
            AUTO_SYNC_BACKOFF_STEPS_MS.length - 1
          );
          autoSyncFailCountRef.current++;
          autoSyncBackoffUntilRef.current = Date.now() + AUTO_SYNC_BACKOFF_STEPS_MS[stepIdx];
          const credKey = `${cfg.baseUrl}|${cfg.username.trim()}|${cfg.password.trim()}`;
          if (!options?.isManual && lastAuthErrorKeyRef.current !== credKey) {
            lastAuthErrorKeyRef.current = credKey;
            showToast('账号或密码错误');
          }
          return { status: 'auth-error' };
        }

        if (outcome.manifestDecryptError) {
          const stepIdx = Math.min(
            autoSyncFailCountRef.current,
            AUTO_SYNC_BACKOFF_STEPS_MS.length - 1
          );
          autoSyncFailCountRef.current++;
          autoSyncBackoffUntilRef.current = Date.now() + AUTO_SYNC_BACKOFF_STEPS_MS[stepIdx];
          const encKey = `decrypt|${cfg.baseUrl}|epoch:${getEncryptionPasswordEpoch()}|${outcome.manifestDecryptError}`;
          if (!options?.isManual && lastAuthErrorKeyRef.current !== encKey) {
            lastAuthErrorKeyRef.current = encKey;
            showToast(outcome.manifestDecryptError);
          }
          return { status: 'decrypt-error', message: outcome.manifestDecryptError };
        }

        if (outcome.wasRateLimited) {
          const stepIdx = Math.min(
            autoSyncFailCountRef.current,
            AUTO_SYNC_BACKOFF_STEPS_MS.length - 1
          );
          autoSyncFailCountRef.current++;
          autoSyncBackoffUntilRef.current = Date.now() + AUTO_SYNC_BACKOFF_STEPS_MS[stepIdx];
          return { status: 'rate-limited' };
        }

        autoSyncFailCountRef.current = 0;
        autoSyncBackoffUntilRef.current = 0;
        lastAuthErrorKeyRef.current = '';
        lastAutoPullAtRef.current = Date.now();

        setWebDavConfig((prev) => ({
          ...prev,
          cloudSyncMaxSizeKb: outcome.config.cloudSyncMaxSizeKb,
          syncShortDocsViaCloud: outcome.config.syncShortDocsViaCloud,
          settingsUpdatedAt: outcome.config.settingsUpdatedAt,
          lastAutoManifestEtag: outcome.config.lastAutoManifestEtag,
          lastSyncedAt: outcome.config.lastSyncedAt ?? prev.lastSyncedAt,
        }));

        const noConcurrentMutation = autoMutationSeqRef.current === seqBefore;

        if (outcome.didPull) {
          if (noConcurrentMutation) {
            const nextFolders = outcome.folders.map((f) => ({ ...f, parentId: null }));
            foldersRef.current = nextFolders;
            setFolders(nextFolders);
          } else {
            const outcomeFolderMap = new Map(
              outcome.folders.map((f) => [f.id, { ...f, parentId: null }])
            );
            setFolders((prev) => {
              const merged = new Map<string, FolderNode>();
              for (const f of prev) merged.set(f.id, f);
              for (const [id, rf] of outcomeFolderMap) {
                const lf = merged.get(id);
                if (!lf || rf.updatedAt > lf.updatedAt) {
                  merged.set(id, rf);
                }
              }
              const nextFolders = Array.from(merged.values());
              foldersRef.current = nextFolders;
              return nextFolders;
            });
          }

          let nextCollapsedIds = collapsedFolderIdsRef.current;
          if (outcome.treeState.updatedAt > treeStateUpdatedAtRef.current) {
            nextCollapsedIds = outcome.treeState.collapsedIds;
            setCollapsedFolderIds(outcome.treeState.collapsedIds);
            setActiveTarget(outcome.treeState.activeTarget);
            setTreeScrollTop(outcome.treeState.scrollTop);
            setTreeStateUpdatedAt(outcome.treeState.updatedAt);
          }

          if (outcome.fetchSubscriptions) {
            applySyncedFetchSubscriptions(outcome.fetchSubscriptions);
          }

          if (outcome.ingestedFolderIds && outcome.ingestedFolderIds.length > 0) {
            const expandSet = new Set(outcome.ingestedFolderIds);
            const filtered = nextCollapsedIds.filter((id) => !expandSet.has(id));
            if (filtered.length !== nextCollapsedIds.length) {
              collapsedFolderIdsRef.current = filtered;
              setCollapsedFolderIds(filtered);
            }
          }
        }

        if (outcome.didPull || outcome.didPush) {
          const outcomeDocMap = new Map(outcome.docs.map((d) => [d.id, d]));
          if (noConcurrentMutation) {
            setDocs((prev) => {
              const prevMap = new Map(prev.map((d) => [d.id, d]));
              const nextList = outcome.docs.map((next) => {
                const curr = prevMap.get(next.id);
                if (curr?.pendingRemoteProgress?.source === 'wifi') {
                  return {
                    ...next,
                    readProgress: curr.readProgress,
                    lastCharOffset: curr.lastCharOffset,
                    lastScrollTop: curr.lastScrollTop,
                    lastMode: curr.lastMode,
                    lastReadAt: curr.lastReadAt,
                    readAnchorText: curr.readAnchorText,
                    readBackupAnchorText: curr.readBackupAnchorText,
                    progressOverrideAt: curr.progressOverrideAt,
                    pendingRemoteProgress: curr.pendingRemoteProgress,
                  };
                }
                return next;
              });
              docsRef.current = nextList;
              return nextList;
            });
          } else {
            setDocs((prev) => {
              const seenIds = new Set<string>();
              const updatedExisting = dedupeDocsById(prev).map((curr) => {
                seenIds.add(curr.id);
                const next = outcomeDocMap.get(curr.id);
                if (!next) return curr;
                const currOverrideTs = curr.progressOverrideAt ?? 0;
                const nextOverrideTs = next.progressOverrideAt ?? 0;
                const keepWifiConflict =
                  curr.pendingRemoteProgress?.source === 'wifi' ||
                  currOverrideTs > nextOverrideTs;
                const currProgressTs = curr.lastReadAt ?? 0;
                const nextProgressTs = next.lastReadAt ?? 0;
                const useNextProgress =
                  !keepWifiConflict &&
                  (nextOverrideTs > currOverrideTs || nextProgressTs > currProgressTs);
                const useNextCatalog = next.updatedAt > curr.updatedAt;
                const downloadedBody =
                  curr.syncStatus === 'remote-only' && !curr.content && Boolean(next.content);
                const cloudFlagChanged = Boolean(next.cloudBodySynced) !== Boolean(curr.cloudBodySynced);
                const pendingChanged =
                  !keepWifiConflict &&
                  ((next.pendingRemoteProgress?.lastCharOffset ?? -1) !==
                    (curr.pendingRemoteProgress?.lastCharOffset ?? -1) ||
                    (next.pendingRemoteProgress?.lastReadAt ?? -1) !==
                      (curr.pendingRemoteProgress?.lastReadAt ?? -1) ||
                    (next.pendingRemoteProgress?.source ?? '') !==
                      (curr.pendingRemoteProgress?.source ?? ''));
                const baselineChanged =
                  !keepWifiConflict &&
                  (next.lastSyncedCharOffset !== curr.lastSyncedCharOffset ||
                    next.lastSyncedProgress !== curr.lastSyncedProgress);
                const notesChanged =
                  notesSignature(next.notes) !== notesSignature(curr.notes) ||
                  next.lastSyncedNotesSig !== curr.lastSyncedNotesSig;
                const useNextAudio = (next.audioUpdatedAt ?? 0) > (curr.audioUpdatedAt ?? 0);
                const audioBaselineChanged =
                  !useNextAudio &&
                  next.lastSyncedAudioUpdatedAt !== curr.lastSyncedAudioUpdatedAt &&
                  (next.lastSyncedAudioUpdatedAt ?? 0) > (curr.lastSyncedAudioUpdatedAt ?? 0);
                if (
                  !useNextProgress &&
                  !useNextCatalog &&
                  !downloadedBody &&
                  !cloudFlagChanged &&
                  !pendingChanged &&
                  !baselineChanged &&
                  !notesChanged &&
                  !useNextAudio &&
                  !audioBaselineChanged
                ) {
                  return curr;
                }
                return {
                  ...curr,
                  cloudBodySynced: Boolean(next.cloudBodySynced),
                  ...(notesChanged
                    ? {
                        notes: next.notes,
                        lastSyncedNotesSig: next.lastSyncedNotesSig,
                      }
                    : {}),
                  ...(useNextAudio
                    ? {
                        audioTimeSec: next.audioTimeSec,
                        audioTrackIndex: next.audioTrackIndex,
                        audioTrackTimeSec: next.audioTrackTimeSec,
                        audioPlaybackRate: next.audioPlaybackRate,
                        audioCalibrationAnchors: next.audioCalibrationAnchors,
                        audioUpdatedAt: next.audioUpdatedAt,
                        lastSyncedAudioUpdatedAt: next.lastSyncedAudioUpdatedAt,
                      }
                    : audioBaselineChanged
                      ? { lastSyncedAudioUpdatedAt: next.lastSyncedAudioUpdatedAt }
                      : {}),
                  ...(pendingChanged
                    ? { pendingRemoteProgress: next.pendingRemoteProgress ?? null }
                    : {}),
                  ...(baselineChanged
                    ? {
                        lastSyncedCharOffset: next.lastSyncedCharOffset,
                        lastSyncedProgress: next.lastSyncedProgress,
                        lastSyncedReadAt: next.lastSyncedReadAt,
                      }
                    : {}),
                  ...(downloadedBody
                    ? {
                        content: next.content,
                        contentHash: next.contentHash,
                        byteSize: next.byteSize,
                        excerpt: next.excerpt,
                        syncStatus: next.syncStatus,
                      }
                    : {}),
                  ...(useNextCatalog
                    ? {
                        title: next.title,
                        folderId: next.folderId,
                        order: next.order,
                        starred: next.starred,
                        tags: next.tags,
                        deleted: next.deleted,
                        deletedAt: next.deletedAt,
                        deletedByFolderId: next.deletedByFolderId,
                        updatedAt: next.updatedAt,
                        syncStatus: next.syncStatus,
                      }
                    : {}),
                  ...(useNextProgress
                    ? {
                        readProgress: next.readProgress,
                        lastCharOffset: next.lastCharOffset,
                        lastScrollTop: next.lastScrollTop,
                        lastMode: next.lastMode,
                        lastReadAt: next.lastReadAt,
                        readAnchorText: next.readAnchorText ?? curr.readAnchorText,
                        readBackupAnchorText: next.readBackupAnchorText ?? curr.readBackupAnchorText,
                        progressOverrideAt: next.progressOverrideAt ?? curr.progressOverrideAt,
                      }
                    : {}),
                };
              });
              // Option A: append newly discovered remote catalog docs not yet present locally
              const addedRemote = outcome.docs.filter((d) => !seenIds.has(d.id));
              const nextList =
                addedRemote.length > 0 ? [...updatedExisting, ...addedRemote] : updatedExisting;
              docsRef.current = nextList;
              return nextList;
            });
          }
          const openDocId = selectedDocIdRef.current;
          if (
            mainViewRef.current === 'doc' &&
            openDocId &&
            Object.prototype.hasOwnProperty.call(outcome.pulledProgressDocIds, openDocId) &&
            noConcurrentMutation
          ) {
            const pulledOffset = outcome.pulledProgressDocIds[openDocId];
            const pulledDoc = outcomeDocMap.get(openDocId);
            if (pulledDoc) {
              setLiveReadProgress(pulledDoc.readProgress);
            }
            docViewRef.current?.jumpToCharOffset(pulledOffset);
          }
        } else {
          // Persist freshly stamped lastSyncedNotesSig / lastSyncedAudioUpdatedAt baselines even on no-op syncs
          const outcomeNoteSigMap = new Map(
            outcome.docs
              .filter((d) => typeof d.lastSyncedNotesSig === 'string')
              .map((d) => [d.id, d.lastSyncedNotesSig as string])
          );
          const outcomeAudioSyncMap = new Map(
            outcome.docs
              .filter((d) => typeof d.lastSyncedAudioUpdatedAt === 'number')
              .map((d) => [d.id, d.lastSyncedAudioUpdatedAt as number])
          );
          if (outcomeNoteSigMap.size > 0 || outcomeAudioSyncMap.size > 0) {
            setDocs((prev) => {
              let changed = false;
              const nextList = prev.map((d) => {
                const sig = outcomeNoteSigMap.get(d.id);
                const audioTs = outcomeAudioSyncMap.get(d.id);
                const needNotesStamp =
                  sig !== undefined && d.lastSyncedNotesSig !== sig && notesSignature(d.notes) === sig;
                const needAudioStamp =
                  audioTs !== undefined &&
                  d.lastSyncedAudioUpdatedAt !== audioTs &&
                  (d.audioUpdatedAt ?? 0) === audioTs;
                if (needNotesStamp || needAudioStamp) {
                  changed = true;
                  return {
                    ...d,
                    ...(needNotesStamp ? { lastSyncedNotesSig: sig } : {}),
                    ...(needAudioStamp ? { lastSyncedAudioUpdatedAt: audioTs } : {}),
                  };
                }
                return d;
              });
              if (!changed) return prev;
              docsRef.current = nextList;
              return nextList;
            });
          }
        }

        if (outcome.didPush) {
          lastAutoProgressPushAtRef.current = Date.now();
        }
        if (noConcurrentMutation) {
          autoProgressDirtyRef.current = false;
          autoCatalogDirtyRef.current = false;
          setFoldersDirty(false);
          if (autoProgressDebounceTimerRef.current !== null) {
            window.clearTimeout(autoProgressDebounceTimerRef.current);
            autoProgressDebounceTimerRef.current = null;
          }
          if (outcome.purgedSynced) {
            setPurgedRecords({ docs: {}, docFormats: {}, folders: {} });
          }
        }
        const addedDocsCount = outcome.didPull
          ? outcome.docs.filter((d) => !d.deleted && !prevLiveDocIds.has(d.id)).length
          : 0;
        const oversizedInboxCount = outcome.oversizedInboxCount ?? 0;
        const unsupportedInboxCount = outcome.unsupportedInboxCount ?? 0;
        const skippedDuplicateInboxCount = outcome.skippedDuplicateInboxCount ?? 0;
        if (
          !options?.isManual &&
          oversizedInboxCount > 0 &&
          mainViewRef.current === 'tree' &&
          Date.now() - lastOversizedInboxNoticeAtRef.current > 10 * 60 * 1000
        ) {
          lastOversizedInboxNoticeAtRef.current = Date.now();
          const limitKb = getEffectiveCloudSyncMaxSizeKb(outcome.config);
          const limitLabel = formatCloudSizeLimitLabel(limitKb > 0 ? limitKb : 200);
          showToast(`${oversizedInboxCount} 个文件超 ${limitLabel}，已跳过`);
        }
        return {
          status: 'ok',
          didPull: outcome.didPull,
          didPush: outcome.didPush,
          addedDocsCount,
          oversizedInboxCount,
          unsupportedInboxCount,
          skippedDuplicateInboxCount,
          dropboxError: outcome.dropboxError,
        };
      } catch (err) {
        // Silent exponential backoff on network/transient errors — never interrupt reading
        const stepIdx = Math.min(
          autoSyncFailCountRef.current,
          AUTO_SYNC_BACKOFF_STEPS_MS.length - 1
        );
        autoSyncFailCountRef.current++;
        autoSyncBackoffUntilRef.current = Date.now() + AUTO_SYNC_BACKOFF_STEPS_MS[stepIdx];
        const message =
          err instanceof Error && err.message.trim()
            ? err.message.trim()
            : '同步失败，请检查网络';
        return { status: 'error', message };
      } finally {
        activeAutoSyncPromiseRef.current = null;
      }
    })();

    activeAutoSyncPromiseRef.current = task;
    return await task;
  };

  const runSilentAutoSyncRef = useRef(runSilentAutoSync);
  runSilentAutoSyncRef.current = runSilentAutoSync;

  const clearAutoProgressDebounceTimer = () => {
    if (autoProgressDebounceTimerRef.current !== null) {
      window.clearTimeout(autoProgressDebounceTimerRef.current);
      autoProgressDebounceTimerRef.current = null;
    }
  };

  // Reading-mode progress push: 3s debounce after page turn + 30s minimum interval between automatic pushes
  const scheduleAutoProgressSync = () => {
    const cfg = webDavConfigRef.current;
    if (!cfg.username.trim() || !cfg.password.trim()) return;
    if (mainViewRef.current !== 'doc') return;
    clearAutoProgressDebounceTimer();
    const now = Date.now();
    const remainingCooldown = Math.max(
      0,
      AUTO_PROGRESS_MIN_INTERVAL_MS - (now - lastAutoProgressPushAtRef.current)
    );
    const delayMs = Math.max(AUTO_PROGRESS_DEBOUNCE_MS, remainingCooldown);
    autoProgressDebounceTimerRef.current = window.setTimeout(() => {
      autoProgressDebounceTimerRef.current = null;
      if (!appMountedRef.current || mainViewRef.current !== 'doc') return;
      if (document.visibilityState === 'hidden') return;
      if (!autoProgressDirtyRef.current && !autoCatalogDirtyRef.current) return;
      if (activeAutoSyncPromiseRef.current) {
        void activeAutoSyncPromiseRef.current.finally(() => {
          if (
            appMountedRef.current &&
            mainViewRef.current === 'doc' &&
            autoProgressDirtyRef.current
          ) {
            scheduleAutoProgressSyncRef.current();
          }
        });
        return;
      }
      void runSilentAutoSyncRef.current({
        bypassThrottle: true,
        skipInboxCheck: !autoCatalogDirtyRef.current,
      });
    }, delayMs);
  };

  const scheduleAutoProgressSyncRef = useRef(scheduleAutoProgressSync);
  scheduleAutoProgressSyncRef.current = scheduleAutoProgressSync;

  const markAutoCatalogDirty = (triggerDebounce = true, customDelayMs?: number) => {
    autoCatalogDirtyRef.current = true;
    autoMutationSeqRef.current++;
    if (!triggerDebounce) return;
    const cfg = webDavConfigRef.current;
    if (!cfg.username.trim() || !cfg.password.trim()) return;
    if (autoCatalogDebounceTimerRef.current !== null) {
      window.clearTimeout(autoCatalogDebounceTimerRef.current);
    }
    const delayMs =
      customDelayMs ?? (lanWebDavRunningRef.current ? 9000 : AUTO_CATALOG_DEBOUNCE_MS);
    autoCatalogDebounceTimerRef.current = window.setTimeout(() => {
      autoCatalogDebounceTimerRef.current = null;
      if (autoCatalogDirtyRef.current || autoProgressDirtyRef.current) {
        clearAutoProgressDebounceTimer();
        void runSilentAutoSyncRef.current({ bypassThrottle: true });
      }
    }, delayMs);
  };

  // Auto-sync Trigger 1: Every 60 seconds while reading (fallback progress push & light 304 pull check for remote notes)
  const webDavConfigured = Boolean(webDavConfig.username.trim() && webDavConfig.password.trim());
  useEffect(() => {
    if (!webDavConfigured || mainView !== 'doc') {
      clearAutoProgressDebounceTimer();
      return;
    }
    const timer = window.setInterval(() => {
      const openDocId = selectedDocIdRef.current;
      if (openDocId && docViewRef.current) {
        const captured = docViewRef.current.flushAndCaptureViewState();
        handleUpdateDocViewState(openDocId, captured, false);
      }
      if (autoProgressDirtyRef.current || autoCatalogDirtyRef.current) {
        clearAutoProgressDebounceTimer();
        void runSilentAutoSyncRef.current({
          bypassThrottle: true,
          skipInboxCheck: !autoCatalogDirtyRef.current,
        });
      } else if (
        document.visibilityState === 'visible' &&
        (typeof navigator === 'undefined' || navigator.onLine !== false)
      ) {
        void runSilentAutoSyncRef.current({ forcePullCheck: true, skipInboxCheck: true });
      }
    }, AUTO_PROGRESS_SYNC_INTERVAL_MS);
    return () => {
      window.clearInterval(timer);
      clearAutoProgressDebounceTimer();
    };
  }, [webDavConfigured, mainView]);

  // Auto-sync Trigger 1b (Plan A): While staying in Directory Mode in foreground,
  // poll Jianguoyun cloud & inbox every 45s (stops immediately in Reading Mode, background, or offline).
  useEffect(() => {
    if (!webDavConfigured || !docBodiesHydrated || mainView !== 'tree') return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      void runSilentAutoSyncRef.current({ forcePullCheck: true });
    }, AUTO_TREE_POLL_INTERVAL_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [webDavConfigured, docBodiesHydrated, mainView]);

  // Auto-sync Trigger 2: Startup light pull + foreground/background lifecycle sync
  // Wait for secret store & IndexedDB body hydration before running the first sync so we never
  // treat hydrated local docs as missing bodies or attempt decryption before the key is loaded.
  useEffect(() => {
    if (!webDavConfigured || !docBodiesHydrated) return;
    void runSilentAutoSyncRef.current({ forcePullCheck: true });

    const flushAndPushIfDirty = () => {
      clearAutoProgressDebounceTimer();
      if (mainViewRef.current === 'doc' && selectedDocIdRef.current && docViewRef.current) {
        const captured = docViewRef.current.flushAndCaptureViewState();
        handleUpdateDocViewState(selectedDocIdRef.current, captured, false);
      }
      if (autoProgressDirtyRef.current || autoCatalogDirtyRef.current) {
        void runSilentAutoSyncRef.current({ bypassThrottle: true });
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushAndPushIfDirty();
      } else if (document.visibilityState === 'visible') {
        void runSilentAutoSyncRef.current({ forcePullCheck: true });
      }
    };

    const onOnline = () => {
      clearAutoProgressDebounceTimer();
      if (mainViewRef.current === 'doc' && selectedDocIdRef.current && docViewRef.current) {
        const captured = docViewRef.current.flushAndCaptureViewState();
        handleUpdateDocViewState(selectedDocIdRef.current, captured, false);
      }
      autoSyncBackoffUntilRef.current = 0;
      void runSilentAutoSyncRef.current({ forcePullCheck: true, bypassThrottle: true });
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', flushAndPushIfDirty);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', flushAndPushIfDirty);
      window.removeEventListener('online', onOnline);
    };
  }, [webDavConfigured, docBodiesHydrated]);

  useEffect(() => {
    return () => {
      if (autoCatalogDebounceTimerRef.current !== null) {
        window.clearTimeout(autoCatalogDebounceTimerRef.current);
        autoCatalogDebounceTimerRef.current = null;
      }
      clearAutoProgressDebounceTimer();
      if (returnBtnLongPressTimerRef.current !== null) {
        window.clearTimeout(returnBtnLongPressTimerRef.current);
        returnBtnLongPressTimerRef.current = null;
      }
      if (suppressReturnBtnClickTimerRef.current !== null) {
        window.clearTimeout(suppressReturnBtnClickTimerRef.current);
        suppressReturnBtnClickTimerRef.current = null;
      }
    };
  }, []);

  const getWifiLocalState = () => {
    const currentTreeScroll =
      mainViewRef.current === 'tree'
        ? treeViewRef.current?.getScrollTop() ?? treeScrollTopRef.current
        : treeScrollTopRef.current;
    const cfg = webDavConfigRef.current;
    return {
      folders: foldersRef.current,
      docs: docsRef.current,
      treeState: {
        collapsedIds: collapsedFolderIdsRef.current,
        activeTarget: activeTargetRef.current,
        scrollTop: currentTreeScroll,
        updatedAt: treeStateUpdatedAtRef.current,
      },
      purgedRecords: purgedRecordsRef.current,
      cloudConfigured: Boolean(cfg.username.trim() && cfg.password.trim()),
      fetchSubscriptions: getSyncedFetchSubscriptionsSnapshot(),
    };
  };

  const applyWifiMergedCatalog = (
    nextFolders: FolderNode[],
    nextDocs: ArticleDoc[],
    nextTreeState: SyncedTreeState,
    nextPurgedRecords?: PurgedSyncRecords,
    nextFetchSubscriptions?: SyncedFetchSubscriptions
  ) => {
    const normalizedFolders = nextFolders.map((f) => ({ ...f, parentId: null }));
    foldersRef.current = normalizedFolders;
    docsRef.current = nextDocs;
    setFolders(normalizedFolders);
    setDocs(nextDocs);
    if (nextTreeState.updatedAt > treeStateUpdatedAtRef.current) {
      setCollapsedFolderIds(nextTreeState.collapsedIds);
      setActiveTarget(nextTreeState.activeTarget);
      setTreeScrollTop(nextTreeState.scrollTop);
      setTreeStateUpdatedAt(nextTreeState.updatedAt);
    }
    if (nextPurgedRecords) {
      const pruned = pruneExpiredPurgedRecords(nextPurgedRecords);
      purgedRecordsRef.current = pruned;
      setPurgedRecords(pruned);
    }
    if (nextFetchSubscriptions) {
      applySyncedFetchSubscriptions(nextFetchSubscriptions);
    }
    setFoldersDirty(true);
    const hasUnresolvedWifiConflict = nextDocs.some(
      (d) => !d.deleted && d.pendingRemoteProgress?.source === 'wifi'
    );
    // Record mutation so any in-flight WebDAV sync won't clobber newly merged Wi-Fi state,
    // and let triggerPostWifiCloudSync coordinate a single-side cloud push once Wi-Fi completes.
    autoMutationSeqRef.current++;
    if (autoCatalogDebounceTimerRef.current !== null) {
      window.clearTimeout(autoCatalogDebounceTimerRef.current);
      autoCatalogDebounceTimerRef.current = null;
    }
    clearAutoProgressDebounceTimer();
    if (!hasUnresolvedWifiConflict) {
      wifiCloudSyncNeededRef.current = true;
    }
  };

  const applyWifiReceivedDocBody = async (payload: WifiDocBodyPayload) => {
    wifiCloudSyncNeededRef.current = true;
    const nextDocs = applyWifiReceivedDocToDocs(docsRef.current, payload);
    docsRef.current = nextDocs;
    setDocs(nextDocs);
    if (saveDocsTimerRef.current !== null) {
      window.clearTimeout(saveDocsTimerRef.current);
      saveDocsTimerRef.current = null;
    }
    saveDocs(nextDocs);
  };

  const triggerPostWifiCloudSync = (isInitiator: boolean, peerCloudConfigured: boolean) => {
    const cfg = webDavConfigRef.current;
    if (!cfg.username.trim() || !cfg.password.trim()) return;
    if (docsRef.current.some((d) => !d.deleted && d.pendingRemoteProgress?.source === 'wifi')) {
      return;
    }
    // Single-side coordination: prefer the Wi-Fi initiator to sync to WebDAV cloud so both devices
    // never race against Jianguoyun at the same instant; fall back to host if initiator has no cloud.
    if (!isInitiator && peerCloudConfigured) {
      wifiCloudSyncNeededRef.current = false;
      return;
    }
    const needsSync =
      wifiCloudSyncNeededRef.current ||
      autoProgressDirtyRef.current ||
      autoCatalogDirtyRef.current;
    // Anti-ping-pong guard: if we just pulled from cloud (<4s ago) and Wi-Fi didn't bring new
    // changes or conflict resolutions back to us, skip a redundant immediate cloud round-trip.
    if (!needsSync && Date.now() - lastAutoPullAtRef.current < 4000) {
      return;
    }

    wifiCloudSyncNeededRef.current = false;
    autoCatalogDirtyRef.current = true;
    autoProgressDirtyRef.current = true;
    autoSyncBackoffUntilRef.current = 0;

    const trigger = () => {
      if (!appMountedRef.current) return;
      void runSilentAutoSyncRef.current({ forcePullCheck: true, bypassThrottle: true });
    };
    if (activeAutoSyncPromiseRef.current) {
      void activeAutoSyncPromiseRef.current.finally(trigger);
    } else {
      trigger();
    }
  };
  triggerPostWifiCloudSyncRef.current = triggerPostWifiCloudSync;

  const wifiCallbacksRef = useRef({
    getLocalState: getWifiLocalState,
    applyMergedCatalog: applyWifiMergedCatalog,
    applyReceivedDocBody: applyWifiReceivedDocBody,
  });
  wifiCallbacksRef.current = {
    getLocalState: getWifiLocalState,
    applyMergedCatalog: applyWifiMergedCatalog,
    applyReceivedDocBody: applyWifiReceivedDocBody,
  };

  const scheduleHideWifiBubble = (delayMs = TOOLBAR_TOAST_DURATION_MS) => {
    if (wifiBubbleTimerRef.current !== null) {
      window.clearTimeout(wifiBubbleTimerRef.current);
    }
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToast(null);
    wifiBubbleTimerRef.current = window.setTimeout(() => {
      wifiBubbleTimerRef.current = null;
      setWifiQuickBubble(null);
    }, delayMs);
  };

  const clearWifiIncomingSafetyTimer = () => {
    if (wifiIncomingSyncTimerRef.current !== null) {
      window.clearTimeout(wifiIncomingSyncTimerRef.current);
      wifiIncomingSyncTimerRef.current = null;
    }
  };

  const armWifiIncomingSafetyTimer = () => {
    clearWifiIncomingSafetyTimer();
    wifiIncomingSyncTimerRef.current = window.setTimeout(() => {
      wifiIncomingSyncTimerRef.current = null;
      wifiIncomingActiveRef.current = false;
      setWifiSyncEpoch((v) => v + 1);
      if (!wifiAutoSyncingRef.current) {
        setWifiQuickBubble((prev) => (prev?.status === 'syncing' ? null : prev));
        if (document.visibilityState === 'hidden' && wifiDeferredStopHostRef.current) {
          const stopPending = wifiDeferredStopHostRef.current;
          wifiDeferredStopHostRef.current = null;
          stopPending();
        }
      }
    }, 90_000);
  };

  // Plan A: Only keep Wi-Fi P2P host & UDP/NSD discovery active while in Directory Mode
  // and app is in foreground. Automatically shuts down in Reading Mode or background for 0% E-Ink reading drain.
  const wifiHostShouldRun = mainView === 'tree';

  useEffect(() => {
    wifiLastSyncedPairRef.current.clear();
  }, [hasEncPassword, encPasswordEpoch]);

  // Keep local sync fingerprint updated while Wi-Fi standby is active, and push changes to native UDP beacon.
  // Paused during active transfers to prevent mid-sync SHA-256 & UDP beacon thrashing; recomputes once on finish.
  useEffect(() => {
    const password = getRuntimeEncryptionPassword();
    if (!password || !isWifiSyncNativeAvailable() || !wifiHostShouldRun) return;
    if (wifiAutoSyncingRef.current || wifiIncomingActiveRef.current) return;

    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (wifiAutoSyncingRef.current || wifiIncomingActiveRef.current) return;
      void computeWifiSyncFingerprint(
        foldersRef.current,
        docsRef.current,
        storageDirRef.current,
        getSyncedFetchSubscriptionsSnapshot()
      ).then((nextHash) => {
        if (cancelled) return;
        if (nextHash !== wifiLocalStateHashRef.current) {
          wifiLocalStateHashRef.current = nextHash;
          setWifiLocalStateHash(nextHash);
          void updateWifiSyncStateHash(nextHash);
        }
      });
    }, 220);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    wifiHostShouldRun,
    hasEncPassword,
    encPasswordEpoch,
    folders,
    docs,
    storageDir,
    wifiImageVersion,
    wifiSyncEpoch,
    rssSettings.updatedAt,
    podcastSettings.updatedAt,
  ]);

  useEffect(() => {
    const password = getRuntimeEncryptionPassword();
    if (!password || !isWifiSyncNativeAvailable() || !wifiHostShouldRun) {
      setWifiServerInfo(null);
      wifiPeersRef.current = [];
      setWifiPeers([]);
      clearWifiIncomingSafetyTimer();
      if (!wifiHostShouldRun) {
        setWifiQuickBubble(null);
      }
      return;
    }

    let disposed = false;
    let lifecycleId = 0;
    let activeStop: (() => Promise<void>) | null = null;

    const clearDeferredStop = () => {
      wifiDeferredStopHostRef.current = null;
      if (wifiDeferredStopTimerRef.current !== null) {
        window.clearTimeout(wifiDeferredStopTimerRef.current);
        wifiDeferredStopTimerRef.current = null;
      }
    };

    const stopHost = async () => {
      clearDeferredStop();
      lifecycleId++;
      const stopFn = activeStop;
      activeStop = null;
      wifiIncomingActiveRef.current = false;
      setWifiServerInfo(null);
      wifiPeersRef.current = [];
      setWifiPeers([]);
      clearWifiIncomingSafetyTimer();
      if (stopFn) {
        await stopFn().catch(() => {});
      }
    };

    const isPageHidden = () => document.visibilityState === 'hidden';

    const startHost = async () => {
      clearDeferredStop();
      if (disposed || isPageHidden()) return;
      if (activeStop) return;
      const runId = ++lifecycleId;
      try {
        let initialHash = wifiLocalStateHashRef.current;
        if (!initialHash) {
          initialHash = await computeWifiSyncFingerprint(
            foldersRef.current,
            docsRef.current,
            storageDirRef.current,
            getSyncedFetchSubscriptionsSnapshot()
          );
          if (disposed || runId !== lifecycleId || isPageHidden()) return;
          wifiLocalStateHashRef.current = initialHash;
          setWifiLocalStateHash(initialHash);
        }

        const res = await startWifiSyncHost(
          password,
          {
            getLocalState: () => wifiCallbacksRef.current.getLocalState(),
            applyMergedCatalog: (...args) => wifiCallbacksRef.current.applyMergedCatalog(...args),
            applyReceivedDocBody: (payload) =>
              wifiCallbacksRef.current.applyReceivedDocBody(payload),
            onPeersChange: (nextPeers) => {
              if (disposed || runId !== lifecycleId) return;
              const prev = wifiPeersRef.current;
              const same =
                prev.length === nextPeers.length &&
                prev.every(
                  (p, i) =>
                    p.id === nextPeers[i].id &&
                    p.name === nextPeers[i].name &&
                    p.ip === nextPeers[i].ip &&
                    p.port === nextPeers[i].port &&
                    (p.stateHash || '') === (nextPeers[i].stateHash || '')
                );
              if (!same) {
                wifiPeersRef.current = nextPeers;
                setWifiPeers(nextPeers);
              }
            },
            onImageReceived: () => {
              if (!disposed) {
                setWifiImageVersion((v) => v + 1);
              }
            },
            onIncomingActivity: () => {
              if (!disposed && mainViewRef.current === 'tree') {
                armWifiIncomingSafetyTimer();
              }
            },
            onPeerCloudStatus: (peerCloudConfigured) => {
              if (!disposed && runId === lifecycleId) {
                lastWifiPeerCloudConfiguredRef.current = peerCloudConfigured;
              }
            },
            onIncomingSync: (status) => {
              if (disposed || runId !== lifecycleId) return;
              if (status === 'start') {
                wifiIncomingActiveRef.current = true;
                lastWifiPeerCloudConfiguredRef.current = false;
                if (mainViewRef.current === 'tree' && !wifiAutoSyncingRef.current) {
                  if (wifiBubbleTimerRef.current !== null) {
                    window.clearTimeout(wifiBubbleTimerRef.current);
                    wifiBubbleTimerRef.current = null;
                  }
                  setWifiQuickBubble({ status: 'syncing' });
                  armWifiIncomingSafetyTimer();
                }
              } else if (status === 'end') {
                wifiIncomingActiveRef.current = false;
                clearWifiIncomingSafetyTimer();
                setWifiImageVersion((v) => v + 1);
                setWifiSyncEpoch((v) => v + 1);
                if (!wifiAutoSyncingRef.current) {
                  const hasWifiConflict = docsRef.current.some(
                    (d) => !d.deleted && d.pendingRemoteProgress?.source === 'wifi'
                  );
                  if (mainViewRef.current === 'tree') {
                    if (hasWifiConflict) {
                      setWifiQuickBubble(null);
                    } else {
                      setWifiQuickBubble({ status: 'done', text: '同步完成' });
                      scheduleHideWifiBubble(TOOLBAR_TOAST_DURATION_MS);
                    }
                  }
                  if (!hasWifiConflict) {
                    triggerPostWifiCloudSyncRef.current(
                      false,
                      lastWifiPeerCloudConfiguredRef.current
                    );
                  }
                  if (document.visibilityState === 'hidden' && wifiDeferredStopHostRef.current) {
                    const stopPending = wifiDeferredStopHostRef.current;
                    wifiDeferredStopHostRef.current = null;
                    stopPending();
                  }
                }
              }
            },
          },
          initialHash
        );
        if (disposed || runId !== lifecycleId || isPageHidden()) {
          await res.stop().catch(() => {});
          return;
        }
        activeStop = res.stop;
        setWifiServerInfo(res.info);
      } catch {
        // Ignore transient offline / no-Wi-Fi errors while waiting in directory mode
      }
    };

    if (document.visibilityState === 'visible') {
      void startHost();
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        // Do not cut off an active Wi-Fi transfer when an E-Ink screen auto-sleeps;
        // defer stopping until transfer finishes (with a 90s safety fallback).
        if (wifiAutoSyncingRef.current || wifiIncomingActiveRef.current) {
          wifiDeferredStopHostRef.current = () => {
            void stopHost();
          };
          if (wifiDeferredStopTimerRef.current !== null) {
            window.clearTimeout(wifiDeferredStopTimerRef.current);
          }
          wifiDeferredStopTimerRef.current = window.setTimeout(() => {
            wifiDeferredStopTimerRef.current = null;
            if (document.visibilityState === 'hidden') {
              void stopHost();
            }
          }, 90_000);
        } else {
          void stopHost();
        }
      } else if (document.visibilityState === 'visible') {
        clearDeferredStop();
        void startHost();
      }
    };

    const handlePageHide = () => {
      void stopHost();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      disposed = true;
      clearDeferredStop();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      void stopHost();
    };
  }, [hasEncPassword, encPasswordEpoch, wifiHostShouldRun]);

  const appMountedRef = useRef(true);
  useEffect(() => {
    appMountedRef.current = true;
    return () => {
      appMountedRef.current = false;
    };
  }, []);

  // Plan A Auto-Sync: When both devices are in Directory Mode on the same Wi-Fi and their data
  // fingerprints differ, the deterministic leader (smaller instanceId) automatically initiates bidirectional sync.
  useEffect(() => {
    const password = getRuntimeEncryptionPassword();
    if (
      mainView !== 'tree' ||
      hasPendingWifiConflicts ||
      !password ||
      !wifiServerInfo?.running ||
      !wifiLocalStateHash ||
      wifiAutoSyncingRef.current
    ) {
      return;
    }

    const myId = wifiServerInfo.instanceId;
    const now = Date.now();
    const candidate = wifiPeers.find((peer) => {
      const peerHash = (peer.stateHash || '').trim();
      if (!peerHash || peerHash === wifiLocalStateHash) return false;
      // Deterministic leader election prevents both peers from initiating simultaneously
      if (myId >= peer.id) return false;

      const prev = wifiLastSyncedPairRef.current.get(peer.id);
      if (prev) {
        if (now - prev.at < 2500) return false;
        if (prev.localHash === wifiLocalStateHash && prev.peerHash === peerHash) {
          if (!prev.isError || prev.isAuthError) return false;
          if (now - prev.at < 30_000) return false;
        }
      }
      return true;
    });

    if (!candidate) return;

    const peerHashSnapshot = (candidate.stateHash || '').trim();
    const localHashSnapshot = wifiLocalStateHash;

    const runAutoSync = async () => {
      wifiAutoSyncingRef.current = true;
      if (wifiBubbleTimerRef.current !== null) {
        window.clearTimeout(wifiBubbleTimerRef.current);
        wifiBubbleTimerRef.current = null;
      }
      setWifiQuickBubble({ status: 'syncing' });

      try {
        const summary = await runWifiBidirectionalSync({
          host: candidate.ip,
          port: candidate.port,
          password,
          storageDir: storageDirRef.current,
          getLocalState: () => wifiCallbacksRef.current.getLocalState(),
          applyMergedCatalog: (...args) => wifiCallbacksRef.current.applyMergedCatalog(...args),
          applyReceivedDocBody: (payload) =>
            wifiCallbacksRef.current.applyReceivedDocBody(payload),
        });

        wifiLastSyncedPairRef.current.set(candidate.id, {
          localHash: localHashSnapshot,
          peerHash: peerHashSnapshot,
          at: Date.now(),
        });
        setWifiImageVersion((v) => v + 1);

        const hasWifiConflict = docsRef.current.some(
          (d) => !d.deleted && d.pendingRemoteProgress?.source === 'wifi'
        );
        if (appMountedRef.current && mainViewRef.current === 'tree') {
          if (hasWifiConflict) {
            setWifiQuickBubble(null);
          } else {
            setWifiQuickBubble({ status: 'done', text: '同步完成' });
            scheduleHideWifiBubble(TOOLBAR_TOAST_DURATION_MS);
          }
        }
        if (!hasWifiConflict) {
          triggerPostWifiCloudSyncRef.current(true, summary.peerCloudConfigured);
        }
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err || '');
        const lower = raw.toLowerCase();
        const isAuthError =
          lower.includes('401') ||
          lower.includes('auth') ||
          lower.includes('密码') ||
          lower.includes('invalid');
        wifiLastSyncedPairRef.current.set(candidate.id, {
          localHash: localHashSnapshot,
          peerHash: peerHashSnapshot,
          at: Date.now(),
          isError: true,
          isAuthError,
        });

        if (appMountedRef.current && mainViewRef.current === 'tree') {
          if (isAuthError) {
            setWifiQuickBubble({
              status: 'error',
              text: 'Wi-Fi 同步密码不一致',
              action: 'settings',
            });
            scheduleHideWifiBubble(TOOLBAR_TOAST_DURATION_MS);
          } else {
            // Peer may have just entered Reading Mode or locked screen; dismiss quietly
            setWifiQuickBubble(null);
          }
        }
      } finally {
        wifiAutoSyncingRef.current = false;
        setWifiSyncEpoch((v) => v + 1);
        if (
          document.visibilityState === 'hidden' &&
          !wifiIncomingActiveRef.current &&
          wifiDeferredStopHostRef.current
        ) {
          const stopPending = wifiDeferredStopHostRef.current;
          wifiDeferredStopHostRef.current = null;
          stopPending();
        }
      }
    };

    void runAutoSync();
  }, [
    mainView,
    hasPendingWifiConflicts,
    wifiServerInfo,
    wifiPeers,
    wifiLocalStateHash,
    hasEncPassword,
    encPasswordEpoch,
  ]);

  // Animate expanding/contracting 3-dot ellipsis (1 -> 2 -> 3 -> 2 -> 1) while Wi-Fi sync is running
  useEffect(() => {
    if (wifiQuickBubble?.status !== 'syncing') {
      setWifiBubbleDots(1);
      return;
    }
    const sequence = [1, 2, 3, 2];
    let step = 0;
    setWifiBubbleDots(sequence[0]);
    const timer = window.setInterval(() => {
      step = (step + 1) % sequence.length;
      setWifiBubbleDots(sequence[step]);
    }, 380);
    return () => {
      window.clearInterval(timer);
    };
  }, [wifiQuickBubble?.status]);

  useEffect(() => {
    return () => {
      if (wifiBubbleTimerRef.current !== null) {
        window.clearTimeout(wifiBubbleTimerRef.current);
        wifiBubbleTimerRef.current = null;
      }
      if (wifiResolutionPushTimerRef.current !== null) {
        window.clearTimeout(wifiResolutionPushTimerRef.current);
        wifiResolutionPushTimerRef.current = null;
      }
      clearWifiIncomingSafetyTimer();
    };
  }, []);

  const computeEffectiveLongPressDelay = (
    eventTimeStamp: number,
    baseMs: number = TOOLBAR_LONG_PRESS_MS
  ): number => {
    const nowPerf = typeof performance !== 'undefined' ? performance.now() : 0;
    const rawLag =
      nowPerf > 0 && eventTimeStamp > 0 && eventTimeStamp <= nowPerf
        ? nowPerf - eventTimeStamp
        : 0;
    // Compensate Android system edge-gesture delivery buffering (up to 600ms) while keeping >= 120ms tap guard
    const deliveryLag = rawLag >= 0 && rawLag <= 600 ? rawLag : 0;
    return Math.max(120, baseMs - deliveryLag);
  };

  const handleProgressLabelClick = () => {
    const wasOutlineOpen = Boolean(docViewRef.current?.isOutlineOpen());
    dismissReadingOverlaysAndSelection();
    if (!wasOutlineOpen) {
      docViewRef.current?.openOutline();
    }
  };

  const clearSuppressReturnBtnClickTimer = () => {
    if (suppressReturnBtnClickTimerRef.current !== null) {
      window.clearTimeout(suppressReturnBtnClickTimerRef.current);
      suppressReturnBtnClickTimerRef.current = null;
    }
  };

  const scheduleSuppressReturnBtnClickReset = () => {
    clearSuppressReturnBtnClickTimer();
    suppressReturnBtnClickTimerRef.current = window.setTimeout(() => {
      suppressReturnBtnClickTimerRef.current = null;
      suppressReturnBtnClickRef.current = false;
    }, 400);
  };

  const triggerReturnBtnLongPress = () => {
    returnBtnLongPressTimerRef.current = null;
    clearSuppressReturnBtnClickTimer();
    suppressReturnBtnClickRef.current = true;
    try {
      navigator.vibrate?.(10);
    } catch {
      // ignore
    }
    setOutlineReturnPos(null);
  };

  const handleReturnBtnTouchStart = (e: React.TouchEvent<HTMLButtonElement>) => {
    if (e.touches.length !== 1) return;
    clearSuppressReturnBtnClickTimer();
    suppressReturnBtnClickRef.current = false;

    const touch = e.touches[0];
    const touchId = touch.identifier;
    const startX = touch.clientX;
    const startY = touch.clientY;
    let longPressFired = false;
    let movedTooFar = false;

    const clearTimer = () => {
      if (returnBtnLongPressTimerRef.current !== null) {
        window.clearTimeout(returnBtnLongPressTimerRef.current);
        returnBtnLongPressTimerRef.current = null;
      }
    };

    clearTimer();
    returnBtnLongPressTimerRef.current = window.setTimeout(() => {
      longPressFired = true;
      triggerReturnBtnLongPress();
    }, computeEffectiveLongPressDelay(e.timeStamp));

    const onTouchMove = (moveEvent: TouchEvent) => {
      for (let i = 0; i < moveEvent.touches.length; i++) {
        const t = moveEvent.touches[i];
        if (t.identifier === touchId) {
          if (Math.hypot(t.clientX - startX, t.clientY - startY) >= 12) {
            movedTooFar = true;
            clearTimer();
          }
          break;
        }
      }
    };

    const cleanup = (endEvent: TouchEvent) => {
      let matched = false;
      for (let i = 0; i < endEvent.changedTouches.length; i++) {
        if (endEvent.changedTouches[i].identifier === touchId) {
          matched = true;
          break;
        }
      }
      if (!matched) return;
      clearTimer();
      if (longPressFired || movedTooFar) {
        suppressReturnBtnClickRef.current = true;
        scheduleSuppressReturnBtnClickReset();
      }
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', cleanup);
      window.removeEventListener('touchcancel', cleanup);
    };

    window.addEventListener('touchmove', onTouchMove, { passive: true });
    window.addEventListener('touchend', cleanup, { passive: true });
    window.addEventListener('touchcancel', cleanup, { passive: true });
  };

  const handleReturnBtnPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === 'touch') return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    clearSuppressReturnBtnClickTimer();
    suppressReturnBtnClickRef.current = false;

    const pointerId = e.pointerId;
    const startX = e.clientX;
    const startY = e.clientY;
    let longPressFired = false;
    let movedTooFar = false;

    const clearTimer = () => {
      if (returnBtnLongPressTimerRef.current !== null) {
        window.clearTimeout(returnBtnLongPressTimerRef.current);
        returnBtnLongPressTimerRef.current = null;
      }
    };

    clearTimer();
    returnBtnLongPressTimerRef.current = window.setTimeout(() => {
      longPressFired = true;
      triggerReturnBtnLongPress();
    }, computeEffectiveLongPressDelay(e.timeStamp));

    const onPointerMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) >= 12) {
        movedTooFar = true;
        clearTimer();
      }
    };

    const cleanup = (endEvent: PointerEvent) => {
      if (endEvent.pointerId !== pointerId) return;
      clearTimer();
      if (longPressFired || movedTooFar) {
        suppressReturnBtnClickRef.current = true;
        scheduleSuppressReturnBtnClickReset();
      }
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  // Drag-to-reorder handler for movable bottom toolbar icons in Directory Mode
  const handleToolbarIconPointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    iconId: TreeToolbarIconId
  ) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    const pointerId = e.pointerId;
    const startX = e.clientX;
    const startY = e.clientY;
    let dragging = false;

    const onPointerMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;

      if (!dragging) {
        if (Math.abs(dx) >= 10 || Math.hypot(dx, dy) >= 14) {
          dragging = true;
          suppressToolbarClickRef.current = true;
          setDraggingToolbarIconId(`tree:${iconId}`);
        } else {
          return;
        }
      }

      if (moveEvent.cancelable) {
        moveEvent.preventDefault();
      }

      const currentOrder = treeToolbarOrderRef.current;
      const fromIdx = currentOrder.indexOf(iconId);
      if (fromIdx === -1) return;

      let toIdx = 0;
      for (let i = 0; i < currentOrder.length; i++) {
        const otherId = currentOrder[i];
        if (otherId === iconId) continue;
        const btn = toolbarBtnRefs.current.get(`tree:${otherId}`);
        if (!btn) continue;
        const rect = btn.getBoundingClientRect();
        const midX = rect.left + rect.width / 2;
        if (moveEvent.clientX > midX) {
          toIdx++;
        }
      }

      if (toIdx !== fromIdx) {
        const nextOrder = [...currentOrder];
        nextOrder.splice(fromIdx, 1);
        nextOrder.splice(toIdx, 0, iconId);
        treeToolbarOrderRef.current = nextOrder;
        setTreeToolbarOrder(nextOrder);
        saveTreeToolbarOrder(nextOrder);
      }
    };

    const cleanup = (endEvent: PointerEvent) => {
      if (endEvent.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      if (dragging) {
        setDraggingToolbarIconId(null);
        window.setTimeout(() => {
          suppressToolbarClickRef.current = false;
        }, 120);
      }
    };

    window.addEventListener('pointermove', onPointerMove, { passive: false });
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  const handleFetchRemoteBody = async (docId: string) => {
    const targetDoc = docs.find((d) => d.id === docId);
    const { content, bytes } = await fetchRemoteDocBody(
      webDavConfig,
      docId,
      Boolean(targetDoc?.encrypted),
      targetDoc?.format ?? 'txt'
    );
    const hash = await sha256Hex(content);
    setDocs((prev) =>
      prev.map((d) => {
        if (d.id !== docId) return d;
        const prevOffset = Math.max(0, Math.round(d.lastCharOffset ?? 0));
        const anchor = d.readAnchorText;
        const backupAnchor = d.readBackupAnchorText;
        const relocated =
          (anchor || backupAnchor || d.content) && prevOffset > 0 && content
            ? relocateOffsetAfterContentEdit(content, prevOffset, {
                prevContent: d.content || undefined,
                primaryAnchor: anchor,
                backupAnchor,
                fallbackToBoundaryOnDelete: true,
              })
            : null;
        const relocatedNotes =
          content && d.notes && d.notes.length > 0
            ? relocateNotesAfterContentEdit(d.notes, content, { prevContent: d.content })
            : d.notes;
        return {
          ...d,
          content,
          contentHash: hash,
          excerpt: d.encrypted ? '' : extractExcerpt(content),
          byteSize: getByteSize(content),
          syncStatus: 'synced',
          notes: relocatedNotes,
          ...(relocated?.matched
            ? {
                lastCharOffset: relocated.offset,
                readProgress: relocated.progress,
                lastScrollTop: 0,
                readAnchorText: extractReadAnchorText(content, relocated.offset) || anchor,
                readBackupAnchorText:
                  extractBackupAnchorText(content, relocated.offset) || backupAnchor || undefined,
              }
            : {}),
        };
      })
    );
    applyQuotaDelta({
      uploadBytes: 0,
      downloadBytes: bytes,
      requestCount: 1,
      skippedByEtag304: 0,
      skippedByHashMatch: 0,
    });
  };

  const defaultImportFolderId = useMemo(() => {
    const regularFolders = activeFolders.filter((f) => f.id !== INBOX_FOLDER_ID);
    const fallbackId = regularFolders[0]?.id ?? null;
    if (activeTarget?.kind === 'folder') {
      if (activeTarget.id === INBOX_FOLDER_ID) return fallbackId;
      if (regularFolders.some((f) => f.id === activeTarget.id)) return activeTarget.id;
      return fallbackId;
    }
    if (activeTarget?.kind === 'doc') {
      const docFolder = docs.find((d) => d.id === activeTarget.id)?.folderId ?? null;
      if (docFolder && docFolder !== INBOX_FOLDER_ID && regularFolders.some((f) => f.id === docFolder)) {
        return docFolder;
      }
    }
    return fallbackId;
  }, [activeTarget, docs, activeFolders]);

  const defaultImportFolderIdRef = useRef<string | null>(defaultImportFolderId);
  defaultImportFolderIdRef.current = defaultImportFolderId;

  // Receive files shared or opened via Android ACTION_VIEW / ACTION_SEND intents
  useExternalFileImport({
    enabled: docBodiesHydrated,
    getTargetFolderId: () => defaultImportFolderIdRef.current,
    onImportDocs: handleImportDocs,
    onOpenDoc: handleOpenDoc,
    onToast: showToast,
  });

  const handleWindowDrop = async (e: React.DragEvent) => {
    if (!e.dataTransfer.files || e.dataTransfer.files.length === 0) return;
    e.preventDefault();
    setWindowDragging(false);
    const files = Array.from(e.dataTransfer.files).filter(isSupportedImportFile);
    if (files.length === 0) return;
    const parsed: Array<{
      title: string;
      content: string;
      folderId: string | null;
      format: 'txt';
      images?: ExtractedEbookImage[];
    }> = [];
    const failedMsgs: string[] = [];
    for (const file of files) {
      if (isEbookFile(file)) {
        try {
          const ebookDoc = await parseEbookFile(file);
          parsed.push({
            title: ebookDoc.title,
            content: ebookDoc.content,
            folderId: defaultImportFolderId,
            format: 'txt',
            images: ebookDoc.images,
          });
        } catch (err) {
          failedMsgs.push(err instanceof Error ? err.message : `解析「${file.name}」失败`);
        }
      } else {
        const content = await readTextFileSmart(file);
        const title = file.name.replace(/\.(txt|md|markdown|text)$/i, '').trim() || '导入文档';
        parsed.push({ title, content, folderId: defaultImportFolderId, format: 'txt' });
      }
    }
    if (parsed.length > 0) {
      await handleImportDocs(parsed);
    }
    if (failedMsgs.length > 0) {
      showToast(failedMsgs[0]);
    }
  };

  const treeWifiConflictVisible = Boolean(
    mainView === 'tree' &&
      wifiConflictDocs.length > 0 &&
      wifiQuickBubble?.status !== 'syncing' &&
      !showSyncModal &&
      !showImportModal &&
      !showStorageFolderModal &&
      wifiConflictDocs[0]?.pendingRemoteProgress
  );
  const hideTreeToolbarIcons = Boolean(
    !storageDir.initialized ||
      showStorageFolderModal ||
      showSyncModal ||
      showImportModal ||
      treeAudioModalTarget ||
      treeWifiConflictVisible
  );
  const hideDocToolbarIcons = Boolean(
    mdictLookup || notePopoverState || docOverlayOpen || docProgressConflictVisible
  );
  const hideBottomToolbarIcons =
    mainView === 'tree' ? hideTreeToolbarIcons : hideDocToolbarIcons;
  const showInlineAudioControls = Boolean(
    mainView === 'doc' && selectedDoc && audioBinding && isAudioPlaying
  );

  const handleSystemBackRef = useRef<() => void>(() => {});
  handleSystemBackRef.current = () => {
    if (!storageDir.initialized || showStorageFolderModal) {
      if (storageDir.initialized && !storageModalSubtitle) {
        setShowStorageFolderModal(false);
        setStorageModalSubtitle(undefined);
        return;
      }
      moveNativeAppToBackground();
      return;
    }

    if (showSyncModal) {
      setShowSyncModal(false);
      return;
    }

    if (showImportModal) {
      setShowImportModal(false);
      return;
    }

    if (mainView === 'doc') {
      if (docViewRef.current?.closeTopModal()) {
        return;
      }
      if (docProgressConflictVisible && selectedDoc) {
        handleDismissProgressConflict(selectedDoc);
        return;
      }
      if (notePopoverState) {
        setNotePopoverState(null);
        docViewRef.current?.clearPopupsAndSelection();
        return;
      }
      if (mdictLookup) {
        closeMdictPopup();
        return;
      }
      if (docViewRef.current?.clearSelectionIfActive()) {
        return;
      }
      handleExitDocToTree();
      return;
    }

    if (treeAudioModalTarget) {
      setTreeAudioModalTarget(null);
      return;
    }

    if (treeWifiConflictVisible && wifiConflictDocs[0]) {
      handleDismissProgressConflict(wifiConflictDocs[0]);
      return;
    }

    if (treeViewRef.current?.handleSystemBack()) {
      return;
    }

    if (pickCutMode || cutItem || cutDocIds.length > 0) {
      setPickCutMode(false);
      setCutItem(null);
      setCutDocIds([]);
      return;
    }

    if (selectedDocIds.length > 0) {
      setSelectedDocIds([]);
      return;
    }

    moveNativeAppToBackground();
  };

  useEffect(() => {
    return subscribeNativeSystemBack(() => {
      handleSystemBackRef.current();
    });
  }, []);

  return (
    <div
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setWindowDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setWindowDragging(false);
      }}
      onDrop={handleWindowDrop}
      className="h-full w-full flex flex-col overflow-hidden bg-[var(--fei-bg)] text-[var(--fei-text-primary)] pt-[env(safe-area-inset-top,0px)]"
    >
      {/* Main Area (Above Bottom Toolbar) */}
      <main className="flex-1 min-h-0 overflow-hidden">
        {mainView === 'doc' && selectedDoc ? (
          <MinimalDocView
            key={selectedDoc.id}
            ref={docViewRef}
            doc={selectedDoc}
            storageDir={storageDir}
            docFolderName={
              selectedDoc.folderId
                ? folders.find((f) => f.id === selectedDoc.folderId)?.name ?? null
                : null
            }
            fontSize={fontSize}
            autoHyphenate={autoHyphenate}
            hasActiveMdict={mdictDicts.length > 0}
            isMdictPopupOpen={mdictLookup !== null}
            isMdictLookupPending={mdictLookupPending}
            pendingBookmarkCharOffset={
              notePopoverState && !notePopoverState.initialNoteId
                ? notePopoverState.defaultAnchor.charOffset
                : null
            }
            onEnglishWordSelected={({ word, placement }) => {
              setNotePopoverState(null);
              pendingMdictAutoExpandRef.current = false;
              void runMdictLookup(word, placement);
            }}
            onProbeMdictPhrase={handleProbeMdictPhrase}
            onClearMdictLookup={() => {
              mdictLookupReqRef.current++;
              pendingMdictAutoExpandRef.current = false;
              setMdictLookupPending(false);
              setMdictLookup(null);
            }}
            onMdictPopupReleased={() => {
              if (mdictPopupRef.current) {
                mdictPopupRef.current.autoExpandIfOverflowing();
              } else {
                pendingMdictAutoExpandRef.current = true;
              }
            }}
            onCopyFeedback={(copied) =>
              showToast(copied ? '已复制选中内容' : '复制失败，请重试')
            }
            onMdictPopupVolumeKey={(direction) => {
              if (direction === 'up') {
                mdictPopupRef.current?.pageUp();
              } else {
                mdictPopupRef.current?.pageDown();
              }
            }}
            disableVolumeKeyPageTurn={isAudioPlaying}
            onViewStateChange={(state) => {
              handleUpdateDocViewState(selectedDoc.id, state);
              notifyReadingActivity();
            }}
            onReadProgressChange={setLiveReadProgress}
            onReadMetricsChange={(metrics: DocReadMetrics) => {
              setLiveReadProgress(metrics.progress);
              setLiveProgressDecimals((prev) =>
                prev === metrics.progressDecimals ? prev : metrics.progressDecimals
              );
            }}
            onDocCompleted={handleMarkDocCompleted}
            onOpenNoteFromMargin={handleOpenNoteFromMargin}
            onQuickBookmarkTap={handleOpenNotePopover}
            onCenterTapAudioToggle={
              audioBinding
                ? () => {
                    void handleToggleBoundAudioPlay();
                  }
                : undefined
            }
            onOutlineNavigate={(origin) => {
              setOutlineReturnPos((prev) => prev ?? origin);
            }}
            onOverlayOpenChange={setDocOverlayOpen}
            onManualPageDown={(payload) => {
              notifyReadingActivity();
              handleAudioManualPageDown(payload);
            }}
            onFetchRemoteBody={() => handleFetchRemoteBody(selectedDoc.id)}
            onReturnToTree={handleExitDocToTree}
            showSpeakButton={(ttsConfig.enabled && !audioBinding) || hasExactAudioAnchors}
            speakButtonLabel={hasExactAudioAnchors ? '播放' : '朗读'}
            onSpeakSelectedText={speakSelectionPreferLocalAudio}
            activeHighlightRange={aiTts.activeRange ?? activeAudioHighlightRange}
            highlightStyle={playbackHighlightStyle}
            followActiveHighlight={hasExactAudioAnchors ? true : ttsConfig.autoTurnPage}
            forceFollowNonce={seekFollowNonce}
            onUserViewportNavigated={handleUserViewportNavigated}
          />
        ) : (
          <MinimalTreeView
            ref={treeViewRef}
            folders={activeFolders}
            docs={docs}
            boundAudioDocIds={boundAudioDocIds}
            collapsedIds={collapsedFolderSet}
            initialScrollTop={treeScrollTop}
            activeTarget={activeTarget}
            cutItem={cutItem}
            selectedDocIds={selectedDocIdSet}
            cutDocIds={cutDocIdSet}
            pickCutMode={pickCutMode}
            onToggleCollapse={handleToggleFolderCollapse}
            onExpandFolder={handleExpandFolder}
            onScrollTopChange={handleTreeScrollTopChange}
            onSelectTarget={handleSelectTreeTarget}
            onToggleSelectDoc={handleToggleSelectDoc}
            onCancelMultiSelect={() => setSelectedDocIds([])}
            onClearSelection={() => {
              if (activeTarget !== null) {
                setActiveTarget(null);
                setTreeStateUpdatedAt(Date.now());
                setFoldersDirty(true);
              }
            }}
            onOpenDoc={handleOpenDoc}
            onCancelCut={() => {
              setCutItem(null);
              setCutDocIds([]);
              setPickCutMode(false);
            }}
            onCreateFolder={handleCreateFolder}
            onRenameFolder={handleRenameFolder}
            onRenameDoc={handleRenameDoc}
            onDeleteFolder={handleDeleteFolder}
            onDeleteDoc={(docId) => handleMoveToTrash({ kind: 'doc', id: docId })}
            onDeleteDocs={handleMoveDocsToTrash}
            onCreateDocInFolder={(folderId) => handleCreateDoc(folderId)}
            onMoveFolderToPosition={handleMoveFolderToPosition}
            onMoveDocToPosition={handleMoveDocToPosition}
            rssFolderIdToFeedId={rssFolderIdToFeedId}
            podcastFolderIdToId={podcastFolderIdToId}
            folderCategoryById={folderCategoryById}
            refreshingRssFeedId={refreshingRssFeedId}
            refreshingPodcastId={refreshingPodcastId}
            onRefreshRssBatch={(feedId) => void refreshRssBatch(feedId)}
            onRefreshPodcastBatch={(podcastId) => void refreshPodcastBatch(podcastId)}
            syncingDailyAudio={syncingDailyAudio}
            downloadingFolderIds={
              new Set([...downloadingPodcastFolderIds, ...downloadingRssFolderIds])
            }
          />
        )}
      </main>

      {/* Bottom Toolbar (All icons use monochrome tone; all non-rightmost icons support drag reordering) */}
      <footer
        aria-label="底部工具栏"
        onPointerDownCapture={(e) => {
          if (footerCloseMdictFallbackTimerRef.current !== null) {
            window.clearTimeout(footerCloseMdictFallbackTimerRef.current);
            footerCloseMdictFallbackTimerRef.current = null;
          }
          if (hideBottomToolbarIcons || mdictLookup || mdictLookupPending) {
            swallowFooterTapRef.current = {
              active: true,
              expiresAt: Date.now() + 800,
              closeMdict: Boolean(mdictLookup || mdictLookupPending),
              closed: false,
            };
            toolbarBlankTapRef.current = null;
            e.stopPropagation();
            e.preventDefault();
            return;
          }
          swallowFooterTapRef.current = {
            active: false,
            expiresAt: 0,
            closeMdict: false,
            closed: false,
          };
        }}
        onPointerUpCapture={(e) => {
          if (
            swallowFooterTapRef.current.active &&
            Date.now() < swallowFooterTapRef.current.expiresAt
          ) {
            e.stopPropagation();
            e.preventDefault();
            if (swallowFooterTapRef.current.closeMdict && !swallowFooterTapRef.current.closed) {
              if (footerCloseMdictFallbackTimerRef.current !== null) {
                window.clearTimeout(footerCloseMdictFallbackTimerRef.current);
              }
              footerCloseMdictFallbackTimerRef.current = window.setTimeout(() => {
                footerCloseMdictFallbackTimerRef.current = null;
                if (swallowFooterTapRef.current.closeMdict && !swallowFooterTapRef.current.closed) {
                  swallowFooterTapRef.current.closed = true;
                  closeMdictPopup();
                }
              }, 60);
            }
          }
        }}
        onPointerCancelCapture={() => {
          if (footerCloseMdictFallbackTimerRef.current !== null) {
            window.clearTimeout(footerCloseMdictFallbackTimerRef.current);
            footerCloseMdictFallbackTimerRef.current = null;
          }
          swallowFooterTapRef.current = {
            active: false,
            expiresAt: 0,
            closeMdict: false,
            closed: false,
          };
        }}
        onClickCapture={(e) => {
          if (footerCloseMdictFallbackTimerRef.current !== null) {
            window.clearTimeout(footerCloseMdictFallbackTimerRef.current);
            footerCloseMdictFallbackTimerRef.current = null;
          }
          if (
            swallowFooterTapRef.current.active &&
            Date.now() < swallowFooterTapRef.current.expiresAt
          ) {
            const shouldClose =
              swallowFooterTapRef.current.closeMdict && !swallowFooterTapRef.current.closed;
            swallowFooterTapRef.current = {
              active: false,
              expiresAt: 0,
              closeMdict: false,
              closed: true,
            };
            e.stopPropagation();
            e.preventDefault();
            if (shouldClose || mdictLookup || mdictLookupPending) {
              closeMdictPopup();
            }
            return;
          }
          if (hideBottomToolbarIcons || mdictLookup || mdictLookupPending) {
            e.stopPropagation();
            e.preventDefault();
            if (mdictLookup || mdictLookupPending) {
              closeMdictPopup();
            }
          }
        }}
        onPointerDown={(e) => {
          if (mainViewRef.current !== 'doc') {
            toolbarBlankTapRef.current = null;
            return;
          }
          if (e.pointerType === 'mouse' && e.button !== 0) return;
          if (
            e.target instanceof Element &&
            e.target.closest('button, a, input, textarea, [role="button"]')
          ) {
            toolbarBlankTapRef.current = null;
            return;
          }
          toolbarBlankTapRef.current = {
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
          };
        }}
        onPointerUp={(e) => {
          const start = toolbarBlankTapRef.current;
          toolbarBlankTapRef.current = null;
          if (!start || start.pointerId !== e.pointerId) return;
          if (mainViewRef.current !== 'doc') return;
          if (suppressToolbarClickRef.current || draggingToolbarIconId !== null) return;
          if (Math.hypot(e.clientX - start.startX, e.clientY - start.startY) >= 10) return;
          if (
            e.target instanceof Element &&
            e.target.closest('button, a, input, textarea, [role="button"]')
          ) {
            return;
          }
          dismissReadingOverlaysAndSelection();
        }}
        onPointerCancel={() => {
          toolbarBlankTapRef.current = null;
        }}
        onContextMenu={(e) => e.preventDefault()}
        className="relative shrink-0 bg-[var(--fei-bg-bar)] border-t border-[var(--fei-border)] pb-[env(safe-area-inset-bottom,0px)] select-none"
      >
        {mainView === 'tree' && wifiQuickBubble && (
          <div
            role="status"
            aria-live="polite"
            onClick={
              wifiQuickBubble.action
                ? () => {
                    const action = wifiQuickBubble.action;
                    if (wifiBubbleTimerRef.current !== null) {
                      window.clearTimeout(wifiBubbleTimerRef.current);
                      wifiBubbleTimerRef.current = null;
                    }
                    setWifiQuickBubble(null);
                    if (action === 'settings') {
                      setShowSyncModal(true);
                    }
                  }
                : undefined
            }
            className={`absolute bottom-[calc(100%+10px)] left-1/2 -translate-x-1/2 z-40 px-3.5 py-1.5 rounded-lg bg-[var(--fei-bg-surface)] border border-[var(--fei-modal-border)] eink:border-[var(--fei-border-strong)] text-[12.5px] font-medium text-[var(--fei-text-primary)] whitespace-nowrap shadow-md eink:shadow-none select-none ${
              wifiQuickBubble.action ? 'cursor-pointer hover:bg-[var(--fei-bg-hover)]' : 'pointer-events-none'
            }`}
          >
            {wifiQuickBubble.status === 'syncing' ? (
              <span className="inline-flex items-baseline">
                <span>同步中</span>
                <span className="inline-block w-[1.15em] text-left">
                  {'.'.repeat(wifiBubbleDots)}
                </span>
              </span>
            ) : (
              <span>{wifiQuickBubble.text}</span>
            )}
          </div>
        )}
        <div
          aria-hidden={hideBottomToolbarIcons || undefined}
          className={`h-[54px] max-w-[760px] mx-auto ${
            mainView === 'doc' ? 'px-2 sm:px-6' : 'px-3 sm:px-6'
          } flex items-center justify-start gap-0 ${
            hideBottomToolbarIcons ? 'invisible pointer-events-none' : ''
          }`}
        >
          {mainView === 'tree' ? (
            <>
              {treeToolbarOrder.map((iconId) => {
                const key = `tree:${iconId}`;
                const isDraggingThis = draggingToolbarIconId === key;
                const dragCls = isDraggingThis
                  ? 'bg-[var(--fei-bg-selected)] border border-transparent eink:border-[var(--fei-border-strong)] text-[var(--fei-text-primary)] scale-105 opacity-90'
                  : '';
                const bindRef = (el: HTMLButtonElement | null) => {
                  toolbarBtnRefs.current.set(key, el);
                };

                if (iconId === 'import') {
                  return (
                    <button
                      key={iconId}
                      ref={bindRef}
                      type="button"
                      onPointerDown={(e) => handleToolbarIconPointerDown(e, 'import')}
                      onClick={() => {
                        if (suppressToolbarClickRef.current) return;
                        setShowImportModal(true);
                      }}
                      aria-label="导入文档"
                      title="导入文档（可拖动调整图标位置）"
                      className={`w-[42px] sm:w-[48px] h-[46px] inline-flex items-center justify-center rounded-lg text-[var(--fei-text-muted)] hover:bg-[var(--fei-bg-hover)] transition-all shrink-0 touch-none select-none ${dragCls}`}
                    >
                      <FileInput className="w-[21px] h-[21px]" strokeWidth={1.8} />
                    </button>
                  );
                }

                if (iconId === 'newFolder') {
                  return (
                    <button
                      key={iconId}
                      ref={bindRef}
                      type="button"
                      onPointerDown={(e) => handleToolbarIconPointerDown(e, 'newFolder')}
                      onClick={() => {
                        if (suppressToolbarClickRef.current) return;
                        treeViewRef.current?.startCreateFolder();
                      }}
                      aria-label="新建文件夹"
                      title="新建文件夹（可拖动调整图标位置）"
                      className={`w-[42px] sm:w-[48px] h-[46px] inline-flex items-center justify-center rounded-lg text-[var(--fei-text-muted)] hover:bg-[var(--fei-bg-hover)] transition-all shrink-0 touch-none select-none ${dragCls}`}
                    >
                      <FolderPlus className="w-[21px] h-[21px]" strokeWidth={1.8} />
                    </button>
                  );
                }

                if (iconId === 'cut') {
                  const canCut =
                    hasActiveCut ||
                    selectedDocIds.length > 0 ||
                    (activeTarget !== null &&
                      !(activeTarget.kind === 'folder' && activeTarget.id === INBOX_FOLDER_ID));
                  return (
                    <button
                      key={iconId}
                      ref={bindRef}
                      type="button"
                      aria-disabled={!canCut}
                      onPointerDown={(e) => handleToolbarIconPointerDown(e, 'cut')}
                      onClick={() => {
                        if (suppressToolbarClickRef.current) return;
                        handleCutOrInsertClick();
                      }}
                      aria-label={
                        hasActiveCut
                          ? '插入到当前选中位置的下方'
                          : selectedDocIds.length > 0
                            ? `剪切选中的 ${selectedDocIds.length} 篇文档`
                            : canCut
                              ? '剪切目录或文章'
                              : '请先选中要剪切的目录或文章'
                      }
                      title={
                        hasActiveCut
                          ? '插入到当前选中位置的下方'
                          : selectedDocIds.length > 0
                            ? `剪切选中的 ${selectedDocIds.length} 篇文档（可拖动调整图标位置）`
                            : canCut
                              ? '剪切选定的目录或文章（可拖动调整图标位置）'
                              : '请先选中可剪切的目录或文章'
                      }
                      className={`w-[42px] sm:w-[48px] h-[46px] inline-flex items-center justify-center rounded-lg transition-all shrink-0 touch-none select-none ${
                        isDraggingThis
                          ? dragCls
                          : hasActiveCut
                            ? 'bg-[var(--fei-bg-selected)] border border-transparent eink:border-[var(--fei-border-strong)] text-[var(--fei-text-primary)]'
                            : !canCut
                              ? 'text-[var(--fei-text-muted)] opacity-30 eink:opacity-45'
                              : 'text-[var(--fei-text-muted)] hover:bg-[var(--fei-bg-hover)]'
                      }`}
                    >
                      {hasActiveCut ? (
                        <InsertBelowIcon className="w-[21px] h-[21px]" strokeWidth={1.8} />
                      ) : (
                        <Scissors className="w-[21px] h-[21px]" strokeWidth={1.8} />
                      )}
                    </button>
                  );
                }

                if (iconId === 'delete') {
                  const isInboxSelected =
                    selectedDocIds.length === 0 &&
                    activeTarget?.kind === 'folder' &&
                    activeTarget.id === INBOX_FOLDER_ID;
                  const canDelete =
                    !hasActiveCut &&
                    !pickCutMode &&
                    (selectedDocIds.length > 0 || (activeTarget !== null && !isInboxSelected));
                  return (
                    <button
                      key={iconId}
                      ref={bindRef}
                      type="button"
                      aria-disabled={!canDelete}
                      onPointerDown={(e) => handleToolbarIconPointerDown(e, 'delete')}
                      onClick={() => {
                        if (suppressToolbarClickRef.current) return;
                        if (hasActiveCut || pickCutMode) {
                          showToast('请先完成或取消当前剪切');
                          return;
                        }
                        if (!canDelete) {
                          showToast(
                            isInboxSelected
                              ? 'inbox 目录不可删除'
                              : '请先选中要删除的文档或目录'
                          );
                          return;
                        }
                        treeViewRef.current?.requestDeleteSelection();
                      }}
                      aria-label={
                        selectedDocIds.length > 0
                          ? `删除选中的 ${selectedDocIds.length} 篇文档`
                          : canDelete
                            ? '删除当前选中的文档或目录'
                            : isInboxSelected
                              ? 'inbox 目录不可删除'
                              : '请先选中要删除的文档或目录'
                      }
                      title={
                        hasActiveCut || pickCutMode
                          ? '剪切进行中，暂不可删除'
                          : selectedDocIds.length > 0
                            ? `删除选中的 ${selectedDocIds.length} 篇文档（可拖动调整图标位置）`
                            : canDelete
                              ? '删除选定的文档或目录（可拖动调整图标位置）'
                              : isInboxSelected
                                ? 'inbox 目录不可删除'
                                : '请先选中可删除的文档或目录'
                      }
                      className={`w-[42px] sm:w-[48px] h-[46px] inline-flex items-center justify-center rounded-lg transition-all shrink-0 touch-none select-none ${
                        isDraggingThis
                          ? dragCls
                          : !canDelete
                            ? 'text-[var(--fei-text-muted)] opacity-30 eink:opacity-45'
                            : 'text-[var(--fei-text-muted)] hover:bg-[var(--fei-bg-hover)]'
                      }`}
                    >
                      <Trash className="w-[21px] h-[21px]" strokeWidth={1.8} />
                    </button>
                  );
                }

                if (iconId === 'attach') {
                  const canAttach = !isMultiSelectMode && selectedTreeDoc !== null;
                  const selectedHasAudio = Boolean(
                    !isMultiSelectMode && selectedTreeDoc && boundAudioDocIds.has(selectedTreeDoc.id)
                  );
                  return (
                    <button
                      key={iconId}
                      ref={bindRef}
                      type="button"
                      aria-disabled={!canAttach}
                      onPointerDown={(e) => handleToolbarIconPointerDown(e, 'attach')}
                      onClick={() => {
                        if (suppressToolbarClickRef.current) return;
                        if (!canAttach) {
                          showToast(isMultiSelectMode ? '多选时暂不可附加音频' : '请先选一篇文档');
                          return;
                        }
                        void handleOpenTreeAudioModal();
                      }}
                      aria-label={
                        canAttach
                          ? selectedHasAudio
                            ? '管理已附加的音频或有声书'
                            : '为选中的文档附加音频或有声书文件夹'
                          : '请先选中一篇文档以附加音频'
                      }
                      title={
                        canAttach
                          ? selectedHasAudio
                            ? '管理已附加的音频 / 有声书（可拖动调整图标位置）'
                            : '为选中文档附加音频或有声书文件夹（可拖动调整图标位置）'
                          : '选中文档后可附加音频或有声书文件夹'
                      }
                      className={`w-[42px] sm:w-[48px] h-[46px] inline-flex items-center justify-center rounded-lg transition-all shrink-0 touch-none select-none ${
                        isDraggingThis
                          ? dragCls
                          : !canAttach
                            ? 'text-[var(--fei-text-muted)] opacity-30 eink:opacity-45'
                            : 'text-[var(--fei-text-muted)] hover:bg-[var(--fei-bg-hover)]'
                      }`}
                    >
                      <Paperclip className="w-[21px] h-[21px]" strokeWidth={1.8} />
                    </button>
                  );
                }

                const canEncrypt = (() => {
                  if (isMultiSelectMode) return false;
                  if (!activeTarget) return false;
                  if (activeTarget.kind === 'doc') {
                    return docs.some((d) => d.id === activeTarget.id && !d.deleted);
                  }
                  return docs.some((d) => !d.deleted && d.folderId === activeTarget.id);
                })();

                return (
                  <button
                    key={iconId}
                    ref={bindRef}
                    type="button"
                    aria-disabled={!canEncrypt}
                    onPointerDown={(e) => handleToolbarIconPointerDown(e, 'encrypt')}
                    onClick={() => {
                      if (suppressToolbarClickRef.current) return;
                      handleEncryptButtonClick();
                    }}
                    aria-label={
                      !canEncrypt
                        ? '请先选中可加密的文档或非空目录'
                        : isSelectedEncrypted
                          ? '解密选中的文档或目录'
                          : '加密选中的文档或目录'
                    }
                    title={
                      !canEncrypt
                        ? '选中文档或非空目录后可加密'
                        : isSelectedEncrypted
                          ? '当前已加密，点击解密（可拖动调整图标位置）'
                          : '当前未加密，点击加密（可拖动调整图标位置）'
                    }
                    className={`w-[42px] sm:w-[48px] h-[46px] inline-flex items-center justify-center rounded-lg transition-all shrink-0 touch-none select-none ${
                      isDraggingThis
                        ? dragCls
                        : !canEncrypt
                          ? 'text-[var(--fei-text-muted)] opacity-30 eink:opacity-45'
                          : 'text-[var(--fei-text-muted)] hover:bg-[var(--fei-bg-hover)]'
                    }`}
                  >
                    {isSelectedEncrypted ? (
                      <Lock className="w-[21px] h-[21px]" strokeWidth={1.8} />
                    ) : (
                      <LockOpen className="w-[21px] h-[21px]" strokeWidth={1.8} />
                    )}
                  </button>
                );
              })}

              {/* 最右侧固定：设置图标 */}
              <button
                type="button"
                onClick={() => setShowSyncModal(true)}
                aria-label="设置（控制、直连、安全、工具与回收）"
                title="设置（控制、直连、安全、工具与回收）"
                className="ml-auto w-[42px] sm:w-[48px] h-[46px] inline-flex items-center justify-center rounded-lg text-[var(--fei-text-muted)] hover:bg-[var(--fei-bg-hover)] transition-all shrink-0 select-none"
              >
                <Settings className="w-[21px] h-[21px]" strokeWidth={1.8} />
              </button>
            </>
          ) : (
            /* 文档浏览模式：最左固定返回；音频播放时显示五个纯文字播放控制键，未播放时显示口哨按钮；最右固定进度百分比 */
            <>
              <button
                type="button"
                onClick={handleExitDocToTree}
                aria-label="返回目录"
                title="返回目录"
                className="w-[38px] sm:w-[46px] h-[46px] inline-flex items-center justify-center rounded-lg text-[var(--fei-text-muted)] hover:bg-[var(--fei-bg-hover)] transition-colors shrink-0 select-none cursor-pointer"
              >
                <ArrowLeft className="w-[21px] h-[21px]" strokeWidth={1.8} />
              </button>

              {showInlineAudioControls ? (
                <div
                  data-audio-mini-bar="true"
                  className="flex items-center gap-0.5 sm:gap-1 ml-0.5 min-w-0 shrink select-none"
                >
                  <button
                    type="button"
                    disabled={audioBusy}
                    onClick={() => void handleSeekAudioRelative(-10)}
                    aria-label="倒退 10 秒"
                    title="倒退 10 秒"
                    className="h-[44px] px-2 sm:px-3 inline-flex items-center justify-center rounded-lg text-[12px] sm:text-[13px] font-medium tabular-nums whitespace-nowrap text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] disabled:opacity-40 transition-colors cursor-pointer"
                  >
                    -10s
                  </button>
                  <button
                    type="button"
                    disabled={audioBusy}
                    onClick={() => void handleStepAudioSentence(-1)}
                    aria-label="后退到上一句开头"
                    title="上一句"
                    className="h-[44px] px-2 sm:px-3 inline-flex items-center justify-center rounded-lg text-[12px] sm:text-[13px] whitespace-nowrap text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] disabled:opacity-40 transition-colors cursor-pointer"
                  >
                    上句
                  </button>
                  <button
                    type="button"
                    disabled={audioBusy}
                    onClick={() => void handleStepAudioSentence(1)}
                    aria-label="快进到下一句"
                    title="下一句"
                    className="h-[44px] px-2 sm:px-3 inline-flex items-center justify-center rounded-lg text-[12px] sm:text-[13px] whitespace-nowrap text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] disabled:opacity-40 transition-colors cursor-pointer"
                  >
                    下句
                  </button>
                  <button
                    type="button"
                    disabled={audioBusy}
                    onClick={() => void handleSeekAudioRelative(30)}
                    aria-label="前进 30 秒"
                    title="前进 30 秒"
                    className="h-[44px] px-2 sm:px-3 inline-flex items-center justify-center rounded-lg text-[12px] sm:text-[13px] font-medium tabular-nums whitespace-nowrap text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] disabled:opacity-40 transition-colors cursor-pointer"
                  >
                    +30s
                  </button>
                  {!hasExactAudioAnchors && (
                    <button
                      type="button"
                      disabled={audioBusy}
                      onPointerDown={(e) => {
                        if (e.button !== 0 || audioBusy) return;
                        alignLongPressFiredRef.current = false;
                        if (alignLongPressTimerRef.current !== null) {
                          window.clearTimeout(alignLongPressTimerRef.current);
                        }
                        alignLongPressTimerRef.current = window.setTimeout(() => {
                          alignLongPressTimerRef.current = null;
                          alignLongPressFiredRef.current = true;
                          handleAlignAudioLongPress();
                        }, 520);
                      }}
                      onPointerUp={() => {
                        if (alignLongPressTimerRef.current !== null) {
                          window.clearTimeout(alignLongPressTimerRef.current);
                          alignLongPressTimerRef.current = null;
                        }
                      }}
                      onPointerLeave={() => {
                        if (alignLongPressTimerRef.current !== null) {
                          window.clearTimeout(alignLongPressTimerRef.current);
                          alignLongPressTimerRef.current = null;
                        }
                      }}
                      onPointerCancel={() => {
                        if (alignLongPressTimerRef.current !== null) {
                          window.clearTimeout(alignLongPressTimerRef.current);
                          alignLongPressTimerRef.current = null;
                        }
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                      }}
                      onClick={() => {
                        if (alignLongPressFiredRef.current) {
                          alignLongPressFiredRef.current = false;
                          return;
                        }
                        void handleAlignAudioToCurrentPage();
                      }}
                      aria-label="单击将音频对齐到当前页面开头，长按启动 AI 精确对齐"
                      title="单击对齐本页，长按 AI 精确对齐"
                      className="h-[44px] px-2 sm:px-3 inline-flex items-center justify-center rounded-lg text-[12px] sm:text-[13px] whitespace-nowrap text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] disabled:opacity-40 transition-colors cursor-pointer touch-none select-none"
                    >
                      对齐
                    </button>
                  )}
                </div>
              ) : aiTts.isActive && !showSyncModal ? (
                <div
                  data-ai-tts-bar="true"
                  className="flex items-center gap-0.5 sm:gap-1 ml-0.5 min-w-0 shrink select-none"
                >
                  <button
                    type="button"
                    onClick={aiTts.togglePlayPause}
                    aria-label={
                      aiTts.status === 'loading'
                        ? '正在合成，点击取消'
                        : aiTts.status === 'playing'
                          ? '暂停朗读'
                          : '继续朗读'
                    }
                    className="h-[44px] px-2 sm:px-3 inline-flex items-center justify-center rounded-lg text-[12px] sm:text-[13px] font-medium whitespace-nowrap text-[var(--fei-text-primary)] bg-[var(--fei-bg-selected)] border border-transparent eink:border-[var(--fei-border-strong)] hover:bg-[var(--fei-bg-hover)] transition-colors cursor-pointer"
                  >
                    {aiTts.status === 'loading'
                      ? '缓冲中'
                      : aiTts.status === 'playing'
                        ? '暂停'
                        : '继续'}
                  </button>
                  <button
                    type="button"
                    onClick={() => aiTts.stepSegment(-1)}
                    aria-label="上一句"
                    className="h-[44px] px-2 sm:px-2.5 inline-flex items-center justify-center rounded-lg text-[12px] sm:text-[13px] whitespace-nowrap text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] transition-colors cursor-pointer"
                  >
                    上句
                  </button>
                  <button
                    type="button"
                    onClick={() => aiTts.stepSegment(1)}
                    aria-label="下一句"
                    className="h-[44px] px-2 sm:px-2.5 inline-flex items-center justify-center rounded-lg text-[12px] sm:text-[13px] whitespace-nowrap text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] transition-colors cursor-pointer"
                  >
                    下句
                  </button>
                  <button
                    type="button"
                    onClick={aiTts.cycleRate}
                    aria-label="切换朗读语速"
                    className="h-[44px] px-2 sm:px-2.5 inline-flex items-center justify-center rounded-lg text-[12px] sm:text-[13px] font-medium tabular-nums whitespace-nowrap text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] transition-colors cursor-pointer"
                  >
                    {aiTts.activeRate}x
                  </button>
                  <button
                    type="button"
                    onClick={aiTts.stop}
                    aria-label="停止朗读"
                    className="h-[44px] px-2 sm:px-2.5 inline-flex items-center justify-center rounded-lg text-[12px] sm:text-[13px] whitespace-nowrap text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] transition-colors cursor-pointer"
                  >
                    停止
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-0.5 shrink-0">
                  {ttsConfig.enabled && !audioBinding && (
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onTouchStart={(e) => e.stopPropagation()}
                      onClick={handleToolbarAiTtsClick}
                      aria-label="AI 朗读（若有选中文字则朗读选中内容，否则从当前页开头朗读）"
                      title="AI 朗读（选中句子则读选中内容，否则从本页开头朗读）"
                      className="h-[46px] px-2.5 sm:px-3 inline-flex items-center justify-center rounded-lg text-[13px] sm:text-[14px] font-medium whitespace-nowrap text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] transition-colors shrink-0 select-none cursor-pointer"
                    >
                      AI读
                    </button>
                  )}
                  {showWhistleButton && (
                    <button
                      type="button"
                      disabled={whistleStarting}
                      onClick={() => void handleToggleWhistlePageTurn()}
                      aria-label={whistleEnabled ? '关闭口哨翻页' : '开启口哨翻页'}
                      aria-pressed={whistleEnabled}
                      title={
                        whistleEnabled
                          ? '口哨翻页已开启（点击关闭）'
                          : '开启口哨翻页（吹一声口哨翻下一页）'
                      }
                      className={`w-[44px] sm:w-[48px] h-[46px] inline-flex items-center justify-center rounded-lg transition-colors shrink-0 select-none disabled:opacity-50 cursor-pointer ${
                        whistleEnabled
                          ? 'bg-[var(--fei-bg-selected)] border border-transparent eink:border-[var(--fei-border-strong)] text-[var(--fei-text-primary)]'
                          : 'text-[var(--fei-text-muted)] hover:bg-[var(--fei-bg-hover)]'
                      }`}
                    >
                      <Music2 className="w-[20px] h-[20px]" strokeWidth={1.8} />
                    </button>
                  )}
                </div>
              )}

              {/* 最右侧固定：跳转返回按钮（临时） + 自适应精度百分比阅读进度 */}
              <div className="ml-auto flex items-center gap-0 shrink-0">
                {outlineReturnPos !== null && (
                  <button
                    type="button"
                    onTouchStart={handleReturnBtnTouchStart}
                    onPointerDown={handleReturnBtnPointerDown}
                    onClick={handleReturnFromOutlineJump}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                    aria-label={`返回跳转前位置（${formatAdaptiveProgressPercent(outlineReturnPos.readProgress, liveProgressDecimals)}），长按清除返回标记`}
                    title={`单击返回跳转前位置（${formatAdaptiveProgressPercent(outlineReturnPos.readProgress, liveProgressDecimals)}），长按清除`}
                    className="w-[34px] sm:w-[38px] h-[46px] inline-flex items-center justify-center rounded-lg text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] transition-colors touch-none select-none shrink-0 cursor-pointer"
                  >
                    <Undo2 className="w-[18px] h-[18px]" strokeWidth={1.85} />
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleProgressLabelClick}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  aria-label={`当前阅读进度 ${formatAdaptiveProgressPercent(liveReadProgress, liveProgressDecimals)}，单击打开文档结构`}
                  title="单击打开文档结构"
                  className="min-w-[52px] sm:min-w-[64px] h-[46px] pl-1.5 pr-1.5 sm:pl-3 sm:pr-2 mr-1 sm:mr-1 inline-flex items-center justify-end rounded-lg text-[13.5px] sm:text-[14px] font-medium tabular-nums text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] transition-colors select-none whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {formatAdaptiveProgressPercent(liveReadProgress, liveProgressDecimals)}
                </button>
              </div>
            </>
          )}
        </div>
      </footer>

      {/* First-Launch or User-Triggered Real Storage Folder Selector Modal */}
      {(!storageDir.initialized || showStorageFolderModal) && (
        <StorageFolderModal
          initialPath={storageDir.folderPath}
          allowCancel={storageDir.initialized && !storageModalSubtitle}
          subtitle={storageModalSubtitle}
          onCancel={() => {
            setShowStorageFolderModal(false);
            setStorageModalSubtitle(undefined);
          }}
          onConfirm={async (result: StorageFolderConfirmResult) => {
            const next: StorageDirectoryConfig = {
              initialized: true,
              folderPath: result.folderPath,
              storageMode: result.storageMode,
              treeUri: result.treeUri,
              selectedAt: Date.now(),
            };
            resetLocalFsSyncManifest();
            setStorageDir(next);
            saveStorageDirConfig(next);
            storageDirRef.current = next;
            setLocalFsReady(true);
            setShowStorageFolderModal(false);
            setStorageModalSubtitle(undefined);

            if (result.storageMode !== 'browser-only') {
              const merged = await scanAndMergeFromLocalFs(
                foldersRef.current,
                docsRef.current,
                next,
                { localFetchSubscriptions: getSyncedFetchSubscriptionsRef.current() }
              );
              if (merged.subscriptionsChanged && merged.fetchSubscriptions) {
                applySyncedFetchSubscriptionsRef.current(merged.fetchSubscriptions);
                markAutoCatalogDirty();
              }
              if (merged.importedFolderCount > 0 || merged.importedDocCount > 0) {
                setFolders(merged.folders);
                setDocs(merged.docs);
              }
              const synced = await syncWorkspaceToLocalFs(
                merged.folders,
                merged.docs,
                next,
                {
                  forceFull: true,
                  fetchSubscriptions:
                    merged.fetchSubscriptions ?? getSyncedFetchSubscriptionsRef.current(),
                }
              );
              if (!synced.ok) {
                showToast(synced.error || '已绑定，写入失败');
              } else if (merged.importedDocCount > 0) {
                showToast(`已绑定，载入 ${merged.importedDocCount} 篇`);
              } else if (merged.subscriptionsChanged) {
                showToast('已绑定并恢复配置');
              } else {
                showToast(`已创建并绑定目录 ${result.folderPath}`);
              }
            } else {
              showToast(`文档目录已设为 ${result.folderPath}`);
            }
          }}
        />
      )}

      {/* Settings Modal: Sync, Encryption, PC Direct Connect, Local Folder & Dictionary */}
      {showSyncModal && (
        <SyncModal
          themeMode={themeMode}
          onChangeThemeMode={setThemeMode}
          fontSize={fontSize}
          onChangeFontSize={handleChangeFontSize}
          autoHyphenate={autoHyphenate}
          onToggleAutoHyphenate={handleToggleAutoHyphenate}
          showWhistleButton={showWhistleButton}
          onToggleShowWhistleButton={handleToggleShowWhistleButton}
          whistleSensitivity={whistleSensitivity}
          onChangeWhistleSensitivity={handleChangeWhistleSensitivity}
          keepScreenOnMinutes={keepScreenOnMinutes}
          onChangeKeepScreenOnMinutes={handleChangeKeepScreenOnMinutes}
          playbackHighlightStyle={playbackHighlightStyle}
          onChangePlaybackHighlightStyle={handleChangePlaybackHighlightStyle}
          config={webDavConfig}
          storageFolderPath={storageDir.folderPath}
          onChangeStorageFolder={() => {
            setShowSyncModal(false);
            setStorageModalSubtitle(undefined);
            setShowStorageFolderModal(true);
          }}
          lanRunning={lanRunning}
          lanUrl={lanUrl}
          lanLoading={lanLoading}
          onToggleLan={handleToggleLanDirect}
          onCopyLanUrl={handleCopyLanUrl}
          lanWebDavRunning={lanWebDavRunning}
          lanWebDavUrl={lanWebDavUrl}
          lanWebDavIpUrl={lanWebDavIpUrl}
          lanWebDavMdnsActive={lanWebDavMdnsActive}
          lanWebDavLoading={lanWebDavLoading}
          lanWebDavSupported={isLanWebDavNativeAvailable()}
          lanWebDavKeepAlive={lanWebDavKeepAlive}
          onToggleLanWebDav={handleToggleLanWebDav}
          onCopyLanWebDavText={(text, label) => void copyTextToClipboard(text, label)}
          onRequestLanWebDavBatteryUnrestricted={() =>
            void handleRequestLanWebDavBatteryUnrestricted()
          }
          ttsConfig={ttsConfig}
          onChangeTtsConfig={handleChangeTtsConfig}
          onPreviewTts={(cfg) => void aiTts.playSample(cfg)}
          isTtsPreviewPlaying={aiTts.isActive && showSyncModal}
          onStopTtsPreview={aiTts.stop}
          dictionaries={mdictDicts}
          activeDictId={activeMdictId}
          onImportDictFiles={handleImportMdictFiles}
          onAttachDictCss={handleAttachMdictCss}
          onSelectDict={(id) => {
            handleSelectActiveMdict(id);
            if (mdictLookup) {
              void runMdictLookup(mdictLookup.queryWord, mdictLookup.placement, id);
            }
          }}
          onReorderDicts={handleReorderMdictDicts}
          onDeleteDict={handleDeleteMdictDict}
          folders={folders}
          docs={docs}
          onOpenTrashTab={runExpiredTrashCleanup}
          onRestoreFolder={handleRestoreFolderFromTrash}
          onRestoreDoc={handleRestoreDocFromTrash}
          onEmptyTrash={handleEmptyTrash}
          hasEncryptionPassword={hasEncPassword}
          onSaveEncryptionPassword={handleSaveEncryptionPassword}
          onClearEncryptionPassword={handleClearEncryptionPassword}
          onSaveConfig={handleSaveSyncConfig}
          podcastSettings={podcastSettings}
          podcastSyncStatus={podcastSyncStatus}
          syncedDocCountByPodcast={syncedDocCountByPodcast}
          getPodcastUnsubscribeImpact={getPodcastUnsubscribeImpact}
          onTogglePodcast={togglePodcastSubscription}
          onChangePodcastFetchRangeDays={updatePodcastFetchRangeDays}
          onChangePodcastFetchCount={updatePodcastFetchCount}
          onChangePodcastMaxRetainCount={updatePodcastMaxRetainCount}
          onChangePodcastWifiOnly={updatePodcastWifiOnlyAudio}
          onTogglePodcastBatchRefresh={togglePodcastBatchRefresh}
          onChangePodcastAutoClearCompleted={updatePodcastAutoClearCompleted}
          onReorderPodcasts={reorderPodcasts}
          onSyncPodcastsNow={syncPodcastsNow}
          onCancelPodcastSync={cancelPodcastSync}
          rssSettings={rssSettings}
          rssSyncStatus={rssSyncStatus}
          syncedDocCountByRss={syncedDocCountByRss}
          getRssUnsubscribeImpact={getRssUnsubscribeImpact}
          onToggleRss={toggleRssSubscription}
          onAddCustomRss={addCustomRssFeed}
          onRemoveCustomRss={removeCustomRssFeed}
          onChangeRssMaxRetainCount={updateRssMaxRetainCount}
          onChangeRssFetchCount={updateRssFetchCount}
          onChangeRssFetchRangeDays={updateRssFetchRangeDays}
          onChangeRssAutoConvertSimplified={updateRssAutoConvertSimplified}
          onToggleRssBatchRefresh={toggleRssBatchRefresh}
          onChangeRssAutoClearCompleted={updateRssAutoClearCompleted}
          onReorderRssFeeds={reorderRssFeeds}
          onSyncRssNow={(lang) => syncRssNow({ lang })}
          onCancelRssSync={cancelRssSync}
          onListLocalBackups={handleListLocalBackups}
          onExportLocalBackup={handleExportLocalBackup}
          onReadLocalBackupSnapshotBytes={handleReadLocalBackupSnapshotBytes}
          onDeleteLocalBackupSnapshot={handleDeleteLocalBackupSnapshot}
          onApplyLocalBackupRestore={handleApplyLocalBackupRestore}
          onClose={() => setShowSyncModal(false)}
        />
      )}

      {/* Import Directory Picker + Paste Box + Multi-file Modal */}
      {showImportModal && (
        <ImportModal
          folders={activeFolders}
          defaultFolderId={defaultImportFolderId}
          onCreateFolder={handleCreateFolder}
          onImportDocs={async (items) => {
            await handleImportDocs(items);
          }}
          onImportAudioDoc={async (payload: ImportedAudioDocPayload) => {
            const ids = await handleImportDocs([
              {
                title: payload.title,
                content: payload.content,
                folderId: payload.folderId,
                format: 'txt',
              },
            ]);
            const docId = ids[0];
            if (!docId) return;

            const now = Date.now();
            let binding: DocAudioBinding;
            if (payload.source.kind === 'android-saf') {
              binding = {
                docId,
                sourceType: 'android-saf',
                uri: payload.source.uri,
                fileName: payload.source.fileName,
                mimeType: payload.source.mimeType,
                fileSize: payload.source.fileSize,
                durationSec: payload.durationSec,
                subtitleFileName: payload.subtitleAnchors.length > 0 ? '转写时间戳' : undefined,
                subtitleAnchors:
                  payload.subtitleAnchors.length > 0 ? payload.subtitleAnchors : undefined,
                subtitleCueCount: payload.cueCount > 0 ? payload.cueCount : undefined,
                calibrationAnchors: [],
                autoFollowPage: false,
                playbackRate: 1.0,
                boundAt: now,
                updatedAt: now,
              };
            } else {
              await saveWebAudioBlob(docId, payload.source.file);
              binding = {
                docId,
                sourceType: 'web-idb',
                fileName: payload.source.fileName,
                mimeType: payload.source.mimeType,
                fileSize: payload.source.fileSize,
                durationSec: payload.durationSec,
                subtitleFileName: payload.subtitleAnchors.length > 0 ? '转写时间戳' : undefined,
                subtitleAnchors:
                  payload.subtitleAnchors.length > 0 ? payload.subtitleAnchors : undefined,
                subtitleCueCount: payload.cueCount > 0 ? payload.cueCount : undefined,
                calibrationAnchors: [],
                autoFollowPage: false,
                playbackRate: 1.0,
                boundAt: now,
                updatedAt: now,
              };
            }

            await saveDocAudioBinding(binding);
            refreshBoundAudioDocIds();
            reloadAudioBinding(docId);
            showToast('已转写并绑定音频');
          }}
          onClose={() => setShowImportModal(false)}
        />
      )}

      {/* Wi-Fi Sync Reading Progress Conflict Modal — resolve all conflicts immediately in Directory Mode */}
      {mainView === 'tree' &&
        wifiConflictDocs.length > 0 &&
        wifiQuickBubble?.status !== 'syncing' &&
        !showSyncModal &&
        !showImportModal &&
        !showStorageFolderModal &&
        wifiConflictDocs[0].pendingRemoteProgress && (
          <ProgressConflictModal
            doc={wifiConflictDocs[0]}
            pending={wifiConflictDocs[0].pendingRemoteProgress}
            queuePosition={
              Math.max(wifiConflictBatchTotal, wifiConflictDocs.length) > 1
                ? {
                    current: Math.max(
                      1,
                      Math.max(wifiConflictBatchTotal, wifiConflictDocs.length) -
                        wifiConflictDocs.length +
                        1
                    ),
                    total: Math.max(wifiConflictBatchTotal, wifiConflictDocs.length),
                  }
                : undefined
            }
            onAcceptRemote={() => handleAcceptRemoteProgress(wifiConflictDocs[0].id)}
            onKeepLocal={() => handleKeepLocalProgress(wifiConflictDocs[0].id)}
            onDismiss={() => handleDismissProgressConflict(wifiConflictDocs[0])}
          />
        )}

      {/* Plan-B Reading Progress Confirmation Modal (on book open or immediately if already open) */}
      {mainView === 'doc' &&
        selectedDoc &&
        selectedDoc.pendingRemoteProgress &&
        Boolean(selectedDoc.content) &&
        dismissedConflictKeys[selectedDoc.id] !== getConflictSnapshotKey(selectedDoc) && (
          <ProgressConflictModal
            doc={selectedDoc}
            pending={selectedDoc.pendingRemoteProgress}
            onAcceptRemote={() => handleAcceptRemoteProgress(selectedDoc.id)}
            onKeepLocal={() => handleKeepLocalProgress(selectedDoc.id)}
            onDismiss={() => handleDismissProgressConflict(selectedDoc)}
          />
        )}

      {/* Adaptive MDict Lookup Popup in Read Mode */}
      {mainView === 'doc' && mdictLookup && (
        <MdictLookupPopup
          ref={mdictPopupRef}
          queryWord={mdictLookup.queryWord}
          placement={mdictLookup.placement}
          fontSize={fontSize}
          loading={mdictLookup.loading}
          result={mdictLookup.results[mdictLookup.currentIndex] ?? null}
          matchCount={mdictLookup.results.length}
          error={mdictLookup.error}
          suggestions={mdictLookup.suggestions}
          canGoBack={mdictLookup.history.length > 0}
          restoreScrollTop={mdictLookup.restoreScrollTop}
          dictionaries={mdictDicts}
          activeDictId={activeMdictId}
          onCycleDict={handleCycleMdictResult}
          onLookupWord={(nextWord) => {
            const currentDictId =
              mdictLookup.results[mdictLookup.currentIndex]?.dictId || activeMdictId;
            void runMdictLookup(nextWord, mdictLookup.placement, currentDictId, undefined, {
              pushHistory: true,
              keepOpenOnMiss: true,
            });
          }}
          onLiveQueryChange={handleLiveMdictQuery}
          onSelectSuggestion={handleSelectMdictSuggestion}
          onGoBack={handleMdictGoBack}
          onRestoreScrollTopDone={() => {
            setMdictLookup((prev) => (prev ? { ...prev, restoreScrollTop: null } : null));
          }}
          onClose={closeMdictPopup}
        />
      )}

      {/* Single-line Bookmark Input Popover in Read Mode */}
      {mainView === 'doc' && selectedDoc && notePopoverState && (
        <ReadingNotePopover
          initialNote={
            notePopoverState.initialNoteId
              ? getActiveNotes(selectedDoc.notes).find(
                  (n) => n.id === notePopoverState.initialNoteId
                ) ?? null
              : null
          }
          defaultAnchor={notePopoverState.defaultAnchor}
          fontSize={fontSize}
          onSaveNote={handleSaveReadingNote}
          onClose={() => {
            setNotePopoverState(null);
            docViewRef.current?.clearPopupsAndSelection();
          }}
        />
      )}

      {/* Document Audio Binding & Management Modal (Directory View) */}
      {mainView === 'tree' && treeAudioModalTarget && (
        <AudioBindModal
          docId={treeAudioModalTarget.doc.id}
          docTitle={treeAudioModalTarget.doc.title || '无标题文档'}
          docContent={treeAudioModalTarget.doc.content}
          binding={treeAudioModalTarget.binding}
          onSaveBinding={async (next) => {
            await handleSaveTreeAudioBinding(next);
          }}
          onUnbind={async () => {
            await handleUnbindTreeAudio(treeAudioModalTarget.doc.id);
          }}
          onClose={() => setTreeAudioModalTarget(null)}
        />
      )}

      {/* Drag Overlay */}
      {windowDragging && (
        <div className="fixed inset-0 z-50 bg-black/10 dark:bg-black/25 eink:bg-transparent flex items-center justify-center pointer-events-none">
          <div className="px-5 py-3 rounded-xl bg-[var(--fei-bg-surface)] border-[1.5px] border-[var(--fei-modal-border)] shadow-lg eink:shadow-none text-[14px] text-[var(--fei-text-primary)]">
            松开导入 .txt / .md / .epub / .mobi 等文档
          </div>
        </div>
      )}

      {/* Global Input Long-Press Paste Popover */}
      <InputPastePopover onFeedback={showToast} />

      {/* Encrypted document cloud TTS confirmation */}
      {pendingEncryptedTts && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="加密文档云端朗读确认"
          className="fixed inset-0 z-50 bg-black/35 eink:bg-black/20 flex items-center justify-center p-5"
          onClick={() => setPendingEncryptedTts(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[320px] rounded-2xl bg-[var(--fei-bg-surface)] border border-[var(--fei-modal-border)] shadow-xl eink:shadow-none p-5 space-y-4"
          >
            <div className="space-y-1.5">
              <h3 className="text-[15px] font-semibold text-[var(--fei-text-primary)]">
                朗读加密文档
              </h3>
              <p className="text-[13px] text-[var(--fei-text-secondary)] leading-relaxed">
                当前文档已加密，使用「{ttsConfig.engine === 'azure' ? 'Azure F0' : '硅基流动'}」合成语音时，会将待朗读文本发送至对应云端服务。确认继续吗？
              </p>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingEncryptedTts(null)}
                className="h-9 px-3.5 rounded-lg border border-[var(--fei-border)] text-[13px] text-[var(--fei-text-secondary)] hover:bg-[var(--fei-bg-hover)] cursor-pointer transition-colors"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = pendingEncryptedTts;
                  setPendingEncryptedTts(null);
                  if (target.kind === 'selection') {
                    aiTts.startFromText(target.text);
                  } else {
                    aiTts.startFromDoc(target.content, target.startOffset);
                  }
                }}
                className="h-9 px-3.5 rounded-lg bg-[var(--fei-text-primary)] text-[var(--fei-bg)] text-[13px] font-medium hover:opacity-90 cursor-pointer transition-opacity"
              >
                继续朗读
              </button>
            </div>
          </div>
        </div>
      )}

      {/* AI Audio Alignment Confirmation & Progress Modal */}
      {aiAlignModalOpen && audioBinding && (() => {
        const asrCfg = loadAsrConfig();
        const preset = ASR_PRESETS[asrCfg.preset];
        const dur = audioDurationSec > 0 ? audioDurationSec : audioBinding.durationSec || 0;
        const needsSettingsRedirect = Boolean(
          aiAlignError && (aiAlignError.includes('设置') || aiAlignError.includes('API Key'))
        );
        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="AI 精确对齐"
            className="fixed inset-0 z-50 bg-black/35 eink:bg-black/20 flex items-center justify-center p-5"
            onClick={() => {
              if (!aiAlignRunning) {
                handleCancelAiAlign();
              }
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-[330px] rounded-2xl bg-[var(--fei-bg-surface)] border border-[var(--fei-modal-border)] shadow-xl eink:shadow-none p-5 space-y-4"
            >
              <div className="space-y-1.5">
                <h3 className="text-[15px] font-semibold text-[var(--fei-text-primary)]">
                  AI 精确对齐
                </h3>
                {!aiAlignRunning && !aiAlignError && (
                  <p className="text-[13px] text-[var(--fei-text-secondary)] leading-relaxed">
                    将把当前音频（{audioBinding.fileName || '已绑定音频'}
                    {dur > 0 ? `，${formatAudioTime(dur)}` : ''}
                    ）发送至转写服务（{preset ? preset.shortLabel : '自定义'} · {asrCfg.model}）生成时间戳，并仅在本地匹配到当前文档（不会生成临时文档）。
                  </p>
                )}
                {aiAlignRunning && (
                  <p className="text-[13px] text-[var(--fei-text-secondary)] leading-relaxed">
                    {aiAlignProgressText || '正在处理…'}
                  </p>
                )}
                {aiAlignError && !aiAlignRunning && (
                  <p className="text-[13px] text-[var(--fei-text-primary)] leading-relaxed">
                    {aiAlignError}
                  </p>
                )}
              </div>

              <div className="flex items-center justify-end gap-2">
                {aiAlignRunning ? (
                  <button
                    type="button"
                    onClick={handleCancelAiAlign}
                    className="h-9 px-3.5 rounded-lg border border-[var(--fei-border)] text-[13px] text-[var(--fei-text-secondary)] hover:bg-[var(--fei-bg-hover)] cursor-pointer transition-colors"
                  >
                    取消
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={handleCancelAiAlign}
                      className="h-9 px-3.5 rounded-lg border border-[var(--fei-border)] text-[13px] text-[var(--fei-text-secondary)] hover:bg-[var(--fei-bg-hover)] cursor-pointer transition-colors"
                    >
                      {aiAlignError ? '关闭' : '取消'}
                    </button>
                    {needsSettingsRedirect ? (
                      <button
                        type="button"
                        onClick={() => {
                          handleCancelAiAlign();
                          setShowSyncModal(true);
                        }}
                        className="h-9 px-3.5 rounded-lg bg-[var(--fei-text-primary)] text-[var(--fei-bg)] text-[13px] font-medium hover:opacity-90 cursor-pointer transition-opacity"
                      >
                        去设置
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleConfirmAiAlign()}
                        className="h-9 px-3.5 rounded-lg bg-[var(--fei-text-primary)] text-[var(--fei-bg)] text-[13px] font-medium hover:opacity-90 cursor-pointer transition-opacity"
                      >
                        {aiAlignError ? '重试' : '开始对齐'}
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Toast */}
      {toast && (
        <div className="pointer-events-none select-none fixed bottom-16 left-1/2 -translate-x-1/2 z-50 max-w-[calc(100vw-32px)] px-3.5 py-1.5 rounded-lg bg-[var(--fei-bg-surface)] border border-[var(--fei-modal-border)] eink:border-[var(--fei-border-strong)] text-[var(--fei-text-secondary)] eink:text-[var(--fei-text-primary)] text-[12px] leading-snug text-center shadow-sm eink:shadow-none">
          <span>{toast.msg}</span>
        </div>
      )}
    </div>
  );
}
