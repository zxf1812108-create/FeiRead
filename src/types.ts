export type SyncStatus = 'synced' | 'dirty' | 'remote-only' | 'conflict';

export interface SyncedAudioCalibrationAnchor {
  id: string;
  charOffset: number;
  timeSec: number;
  anchorText?: string;
  createdAt: number;
}

export interface ReadingNote {
  id: string;
  charOffset: number;
  anchorText: string;
  backupAnchorText?: string;
  content: string;
  createdAt: number;
  updatedAt: number;
  deleted?: boolean;
  deletedAt?: number;
}

export type FolderCategory = 'manual' | 'podcast' | 'rss-en' | 'rss-zh';

export interface FolderNode {
  id: string;
  name: string;
  parentId: string | null;
  order: number;
  updatedAt: number;
  category?: FolderCategory;
  deleted?: boolean;
  deletedAt?: number;
}

export interface PendingRemoteProgress {
  readProgress: number;
  lastCharOffset: number;
  lastScrollTop: number;
  lastMode?: 'read' | 'edit';
  lastReadAt: number;
  anchorText?: string;
  backupAnchorText?: string;
  source: 'cloud' | 'wifi';
  detectedAt: number;
}

export interface ArticleDoc {
  id: string;
  title: string;
  folderId: string | null;
  order: number;
  content: string;
  contentHash: string;
  excerpt: string;
  tags: string[];
  starred: boolean;
  readProgress: number; // 0 to 100
  completedAt?: number;
  lastReadAt: number | null;
  lastMode?: 'read' | 'edit';
  lastScrollTop?: number;
  lastCharOffset?: number;
  readAnchorText?: string;
  readBackupAnchorText?: string;
  lastSyncedCharOffset?: number;
  lastSyncedProgress?: number;
  lastSyncedReadAt?: number;
  progressOverrideAt?: number;
  pendingRemoteProgress?: PendingRemoteProgress | null;
  encrypted?: boolean;
  format?: 'txt' | 'md';
  createdAt: number;
  updatedAt: number;
  syncStatus: SyncStatus;
  lastSyncedContentHash?: string;
  cloudBodySynced?: boolean;
  deleted?: boolean;
  deletedAt?: number;
  deletedByFolderId?: string;
  notes?: ReadingNote[];
  lastSyncedNotesSig?: string;
  audioTimeSec?: number;
  audioTrackIndex?: number;
  audioTrackTimeSec?: number;
  audioPlaybackRate?: number;
  audioCalibrationAnchors?: SyncedAudioCalibrationAnchor[];
  audioUpdatedAt?: number;
  lastSyncedAudioUpdatedAt?: number;
  byteSize: number;
}

export interface ManifestDocEntry {
  id: string;
  title: string;
  folderId: string | null;
  order: number;
  contentHash: string;
  excerpt: string;
  tags: string[];
  starred: boolean;
  readProgress: number;
  completedAt?: number;
  lastReadAt?: number | null;
  lastMode?: 'read' | 'edit';
  lastScrollTop?: number;
  lastCharOffset?: number;
  readAnchorText?: string;
  readBackupAnchorText?: string;
  progressOverrideAt?: number;
  encrypted?: boolean;
  format?: 'txt' | 'md';
  cloudBodySynced?: boolean;
  updatedAt: number;
  createdAt: number;
  deleted?: boolean;
  deletedAt?: number;
  deletedByFolderId?: string;
  notes?: ReadingNote[];
  audioTimeSec?: number;
  audioTrackIndex?: number;
  audioTrackTimeSec?: number;
  audioPlaybackRate?: number;
  audioCalibrationAnchors?: SyncedAudioCalibrationAnchor[];
  audioUpdatedAt?: number;
  byteSize: number;
}

export interface PurgedSyncRecords {
  docs: Record<string, number>;
  docFormats?: Record<string, 'txt' | 'md'>;
  folders: Record<string, number>;
}

export interface SyncedTreeState {
  collapsedIds: string[];
  activeTarget: { kind: 'folder' | 'doc'; id: string } | null;
  scrollTop: number;
  updatedAt: number;
}

export interface SyncedSettings {
  syncShortDocsViaCloud?: boolean;
  cloudSyncMaxSizeKb?: number;
  updatedAt: number;
}

export interface SyncedCustomRssFeed {
  id: string;
  lang: 'zh' | 'en';
  name: string;
  feedUrl: string;
  addedAt: number;
}

export interface SyncedRssSubscriptions {
  subscribedIds: string[];
  feedOrder: string[];
  customFeeds: SyncedCustomRssFeed[];
  maxRetainCount: number;
  maxRetainCountZh?: number;
  maxRetainCountEn?: number;
  fetchRangeDaysZh?: number;
  fetchRangeDaysEn?: number;
  fetchCountZh?: number;
  fetchCountEn?: number;
  showBatchRefreshZh?: boolean;
  showBatchRefreshEn?: boolean;
  autoClearCompletedZh?: boolean;
  autoClearCompletedEn?: boolean;
  autoConvertSimplified: boolean;
  updatedAt: number;
}

export interface SyncedPodcastSubscriptions {
  subscribedIds: string[];
  podcastOrder: string[];
  podcastOrderCustomized?: boolean;
  fetchCount: number;
  maxRetainCount: number;
  wifiOnlyAudio: boolean;
  showBatchRefresh?: boolean;
  autoClearCompleted?: boolean;
  updatedAt: number;
}

export interface SyncedFetchSubscriptions {
  rss?: SyncedRssSubscriptions;
  podcast?: SyncedPodcastSubscriptions;
}

export interface RemoteManifest {
  version: number;
  updatedAt: number;
  folders: FolderNode[];
  docs: Record<string, ManifestDocEntry>;
  treeState?: SyncedTreeState;
  syncSettings?: SyncedSettings;
  fetchSubscriptions?: SyncedFetchSubscriptions;
}

export interface WebDavConfig {
  provider?: 'jianguoyun';
  enabled: boolean;
  baseUrl: string; // e.g. https://dav.jianguoyun.com/dav/FeiRead/
  username: string;
  password: string;
  encryptionPassword?: string;
  syncShortDocsViaCloud?: boolean;
  cloudSyncMaxSizeKb?: number;
  settingsUpdatedAt?: number;
  lazyFetch: boolean; // On-demand body fetch to save download quota
  lastManifestEtag?: string;
  lastAutoManifestEtag?: string;
  lastSyncedAt?: number;
}

export interface QuotaStats {
  monthKey: string; // YYYY-MM
  uploadBytes: number;
  downloadBytes: number;
  requestCount: number;
  skippedByEtag304: number;
  skippedByHashMatch: number;
}

export interface SyncLogEntry {
  id: string;
  timestamp: number;
  mode: 'live' | 'simulate';
  summary: string;
  requests: number;
  uploadBytes: number;
  downloadBytes: number;
  status: 'success' | 'noop' | 'error';
}

export type ReaderPaper = 'white' | 'paper' | 'dark';
export type ReaderWidth = 'narrow' | 'medium' | 'wide';
export type WhistleSensitivity = 'low' | 'medium' | 'high';
export type ReaderKeepScreenOnMinutes = 3 | 5 | 10 | 15;

export interface ReaderSettings {
  fontSize: number; // 13 - 24
  lineHeight: number; // 1.6 - 2.2
  width: ReaderWidth;
  paper: ReaderPaper;
  indentFirstLine: boolean;
  autoHyphenate?: boolean;
  progressDisplayMode?: 'percent' | 'pages';
  whistleSensitivity?: WhistleSensitivity;
  showWhistleButton?: boolean;
  keepScreenOnMinutes?: ReaderKeepScreenOnMinutes;
  focusToolbarHidden?: boolean;
}

export type SmartView = 'all' | 'recent' | 'starred' | 'dirty' | 'trash';
export type SortMode = 'custom' | 'updated' | 'title' | 'length';

export interface MdictKeyBlockMeta {
  numEntries: number;
  firstKey: string;
  lastKey: string;
  compressedOffset: number;
  compressedSize: number;
  decompressedSize: number;
}

export interface MdictRecordBlockMeta {
  compressedOffset: number;
  compressedSize: number;
  decompressedOffset: number;
  decompressedSize: number;
}

export type MdictEncoding = 'utf-8' | 'utf-16le' | 'gb18030' | 'big5';

export interface MdictDictionaryRecord {
  id: string;
  fileName: string;
  title: string;
  description: string;
  encoding: MdictEncoding;
  version: number;
  encrypt: number;
  isStripKey: boolean;
  isCaseSensitive: boolean;
  styleSheet?: Record<string, { prefix: string; suffix: string }>;
  cssText?: string;
  cssFileName?: string;
  numEntries: number;
  fileSize: number;
  addedAt: number;
  sortOrder?: number;
  totalRecordDecompressedSize: number;
  keyBlocks: MdictKeyBlockMeta[];
  recordBlocks: MdictRecordBlockMeta[];
}

export interface MdictDictionarySummary {
  id: string;
  fileName: string;
  title: string;
  description: string;
  numEntries: number;
  fileSize: number;
  addedAt: number;
  sortOrder?: number;
  cssFileName?: string;
}

export interface MdictLookupResult {
  dictId: string;
  dictTitle: string;
  dictCssText?: string;
  queryWord: string;
  matchedHeadword: string;
  htmlDefinitions: string[];
}

