import {
  ArticleDoc,
  FolderNode,
  PurgedSyncRecords,
  QuotaStats,
  ReaderSettings,
  SyncLogEntry,
  WebDavConfig,
} from '../types';
import { createInitialQuotaStats, getCurrentMonthKey } from './webdavSync';
import { pruneExpiredPurgedRecords } from './trash';
import { isDocBodyIdbAvailable, syncDocBodiesToIdb } from './docBodyStorage';

const KEYS = {
  FOLDERS: 'feiread_folders_v1',
  DOCS: 'feiread_docs_v1',
  READER: 'feiread_reader_v1',
  WEBDAV: 'feiread_webdav_v1',
  QUOTA: 'feiread_quota_v1',
  LOGS: 'feiread_sync_logs_v1',
  THEME: 'feiread_theme_v1',
  FOLDERS_DIRTY: 'feiread_folders_dirty_v1',
  TREE_STATE: 'feiread_tree_state_v1',
  STORAGE_DIR: 'feiread_storage_dir_v1',
  LAST_DOC_ID: 'feiread_last_doc_id_v1',
  PURGED_RECORDS: 'feiread_purged_records_v1',
  ACTIVE_MDICT: 'feiread_active_mdict_v1',
  TREE_TOOLBAR_ORDER_LEGACY: 'feiread_tree_toolbar_order_v1',
  TREE_TOOLBAR_ORDER: 'feiread_tree_toolbar_order_v2',
  DOC_TOOLBAR_ORDER_LEGACY: 'feiread_doc_toolbar_order_v1',
  DOC_TOOLBAR_ORDER: 'feiread_doc_toolbar_order_v2',
  DOC_FOCUS_TOOLBAR_HIDDEN: 'feiread_doc_focus_toolbar_hidden_v1',
  LAN_WEBDAV: 'feiread_lan_webdav_v1',
};

export type LocalStorageBackendMode = 'saf' | 'path' | 'web-fs' | 'browser-only';

export interface StorageDirectoryConfig {
  initialized: boolean;
  folderPath: string;
  selectedAt: number;
  storageMode?: LocalStorageBackendMode;
  treeUri?: string;
}

export interface PersistedTreeState {
  collapsedIds: string[];
  activeTarget: { kind: 'folder' | 'doc'; id: string } | null;
  scrollTop: number;
  updatedAt: number;
}

export const MIN_DOC_FONT_SIZE = 13;
export const MAX_DOC_FONT_SIZE = 24;

export const READER_KEEP_SCREEN_ON_OPTIONS = [3, 5, 10, 15] as const;

export function normalizeKeepScreenOnMinutes(raw: unknown): 3 | 5 | 10 | 15 {
  if (raw === 3 || raw === 5 || raw === 10 || raw === 15) {
    return raw;
  }
  return 5;
}

export const DEFAULT_READER_SETTINGS: ReaderSettings = {
  fontSize: 16,
  lineHeight: 1.62,
  width: 'medium',
  paper: 'white',
  indentFirstLine: false,
  autoHyphenate: true,
  progressDisplayMode: 'percent',
  whistleSensitivity: 'medium',
  showWhistleButton: false,
  keepScreenOnMinutes: 5,
  focusToolbarHidden: false,
};

export const DEFAULT_CLOUD_SYNC_MAX_SIZE_KB = 200;
export const MAX_CLOUD_SYNC_MAX_SIZE_KB = 10240;

export function normalizeCloudSyncMaxSizeKb(
  raw: unknown,
  fallback = DEFAULT_CLOUD_SYNC_MAX_SIZE_KB
): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.min(MAX_CLOUD_SYNC_MAX_SIZE_KB, Math.max(0, Math.round(raw)));
  }
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number(raw.trim());
    if (Number.isFinite(parsed)) {
      return Math.min(MAX_CLOUD_SYNC_MAX_SIZE_KB, Math.max(0, Math.round(parsed)));
    }
  }
  return fallback;
}

export function getEffectiveCloudSyncMaxSizeKb(
  config: Pick<WebDavConfig, 'cloudSyncMaxSizeKb' | 'syncShortDocsViaCloud'>
): number {
  if (typeof config.cloudSyncMaxSizeKb === 'number' && Number.isFinite(config.cloudSyncMaxSizeKb)) {
    return normalizeCloudSyncMaxSizeKb(config.cloudSyncMaxSizeKb);
  }
  return DEFAULT_CLOUD_SYNC_MAX_SIZE_KB;
}

export function formatCloudSizeLimitLabel(kb: number): string {
  const safe = normalizeCloudSyncMaxSizeKb(kb, 0);
  if (safe <= 0) return '0 KB（关闭）';
  if (safe >= 1024 && safe % 1024 === 0) {
    return `${safe / 1024} MB`;
  }
  if (safe >= 1024 && safe % 512 === 0) {
    return `${(safe / 1024).toFixed(1)} MB`;
  }
  return `${safe} KB`;
}

export const DEFAULT_WEBDAV_CONFIG: WebDavConfig = {
  provider: 'jianguoyun',
  enabled: false,
  baseUrl: 'https://dav.jianguoyun.com/dav/FeiRead/',
  username: '',
  password: '',
  encryptionPassword: '',
  syncShortDocsViaCloud: true,
  cloudSyncMaxSizeKb: DEFAULT_CLOUD_SYNC_MAX_SIZE_KB,
  settingsUpdatedAt: 0,
  lazyFetch: false,
};

function safeParse<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function loadFolders(): FolderNode[] {
  const loaded = safeParse<FolderNode[]>(localStorage.getItem(KEYS.FOLDERS), []);
  return loaded.map((f, idx) => ({
    ...f,
    parentId: null,
    order: typeof f.order === 'number' ? f.order : idx,
  }));
}

export function saveFolders(folders: FolderNode[]): void {
  try {
    localStorage.setItem(KEYS.FOLDERS, JSON.stringify(folders));
  } catch {
    // Ignore localStorage quota errors when real filesystem persistence is active
  }
}

export function dedupeDocsById(docs: ArticleDoc[]): ArticleDoc[] {
  if (docs.length <= 1) return docs;
  const indexById = new Map<string, number>();
  const result: ArticleDoc[] = [];
  let hasDuplicate = false;
  for (const doc of docs) {
    const existingIdx = indexById.get(doc.id);
    if (existingIdx === undefined) {
      indexById.set(doc.id, result.length);
      result.push(doc);
      continue;
    }
    hasDuplicate = true;
    const existing = result[existingIdx];
    const nextUpdatedAt = doc.updatedAt ?? 0;
    const existingUpdatedAt = existing.updatedAt ?? 0;
    const preferNext =
      nextUpdatedAt > existingUpdatedAt ||
      (nextUpdatedAt === existingUpdatedAt && !existing.content && Boolean(doc.content));
    if (preferNext) {
      result[existingIdx] = doc;
    }
  }
  return hasDuplicate ? result : docs;
}

export function loadDocs(): ArticleDoc[] {
  return dedupeDocsById(safeParse<ArticleDoc[]>(localStorage.getItem(KEYS.DOCS), []));
}

function sanitizeDocForLocalStorage(doc: ArticleDoc, stripAllBodies: boolean): ArticleDoc {
  if (doc.encrypted) {
    return {
      ...doc,
      content: '',
      excerpt: '',
      readAnchorText: undefined,
      readBackupAnchorText: undefined,
      pendingRemoteProgress: doc.pendingRemoteProgress
        ? {
            ...doc.pendingRemoteProgress,
            anchorText: undefined,
            backupAnchorText: undefined,
          }
        : undefined,
    };
  }
  return stripAllBodies && doc.content ? { ...doc, content: '' } : doc;
}

export function saveDocs(docs: ArticleDoc[]): void {
  const offloadBodies = isDocBodyIdbAvailable();
  if (offloadBodies) {
    void syncDocBodiesToIdb(docs);
  }
  const payload = docs.map((d) => sanitizeDocForLocalStorage(d, offloadBodies));
  try {
    localStorage.setItem(KEYS.DOCS, JSON.stringify(payload));
  } catch {
    // Fallback: if localStorage is still tight, retry stripped metadata only
    try {
      const minimal = docs.map((d) => sanitizeDocForLocalStorage(d, true));
      localStorage.setItem(KEYS.DOCS, JSON.stringify(minimal));
    } catch {
      // Ignore localStorage quota errors when real filesystem persistence is active
    }
  }
}

export function loadReaderSettings(): ReaderSettings {
  const parsed = safeParse<Partial<ReaderSettings>>(localStorage.getItem(KEYS.READER), {});
  return {
    ...DEFAULT_READER_SETTINGS,
    ...parsed,
    showWhistleButton: Boolean(parsed.showWhistleButton),
  };
}

export function saveReaderSettings(settings: ReaderSettings): void {
  localStorage.setItem(KEYS.READER, JSON.stringify(settings));
}

export function loadWebDavConfig(): WebDavConfig {
  const parsed = safeParse<Partial<WebDavConfig>>(localStorage.getItem(KEYS.WEBDAV), {});
  const maxKb =
    typeof parsed.cloudSyncMaxSizeKb === 'number' && Number.isFinite(parsed.cloudSyncMaxSizeKb)
      ? normalizeCloudSyncMaxSizeKb(parsed.cloudSyncMaxSizeKb)
      : DEFAULT_CLOUD_SYNC_MAX_SIZE_KB;
  return {
    ...DEFAULT_WEBDAV_CONFIG,
    ...parsed,
    cloudSyncMaxSizeKb: maxKb,
    syncShortDocsViaCloud: maxKb > 0,
    // Encryption password is stored strictly in Android Keystore / WebCrypto keystore (never localStorage)
    encryptionPassword: '',
    lazyFetch: false,
  };
}

export function saveWebDavConfig(config: WebDavConfig): void {
  const { encryptionPassword: _omitEncryptionPassword, ...safeConfig } = config;
  localStorage.setItem(KEYS.WEBDAV, JSON.stringify(safeConfig));
}

export function loadQuotaStats(): QuotaStats {
  const stats = safeParse<QuotaStats>(localStorage.getItem(KEYS.QUOTA), createInitialQuotaStats());
  const currentMonth = getCurrentMonthKey();
  if (stats.monthKey !== currentMonth) {
    return createInitialQuotaStats();
  }
  return stats;
}

export function saveQuotaStats(stats: QuotaStats): void {
  localStorage.setItem(KEYS.QUOTA, JSON.stringify(stats));
}

export function loadSyncLogs(): SyncLogEntry[] {
  return safeParse<SyncLogEntry[]>(localStorage.getItem(KEYS.LOGS), []);
}

export function saveSyncLogs(logs: SyncLogEntry[]): void {
  localStorage.setItem(KEYS.LOGS, JSON.stringify(logs.slice(0, 20)));
}

export type AppThemeMode = 'light' | 'dark' | 'eink';

export function loadTheme(): AppThemeMode {
  const saved = localStorage.getItem(KEYS.THEME);
  if (saved === 'dark' || saved === 'light' || saved === 'eink') return saved;
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

export function saveTheme(theme: AppThemeMode): void {
  localStorage.setItem(KEYS.THEME, theme);
}

export function applyThemeMode(theme: AppThemeMode): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.toggle('dark', theme === 'dark');
  root.classList.toggle('eink', theme === 'eink');
}

export function loadFoldersDirty(): boolean {
  return localStorage.getItem(KEYS.FOLDERS_DIRTY) === '1';
}

export function saveFoldersDirty(dirty: boolean): void {
  localStorage.setItem(KEYS.FOLDERS_DIRTY, dirty ? '1' : '0');
}

export function loadTreeViewState(): PersistedTreeState {
  const parsed = safeParse<Partial<PersistedTreeState>>(localStorage.getItem(KEYS.TREE_STATE), {});
  const collapsedIds = Array.isArray(parsed.collapsedIds)
    ? parsed.collapsedIds.filter((id): id is string => typeof id === 'string')
    : [];
  const rawTarget = parsed.activeTarget;
  const activeTarget =
    rawTarget &&
    (rawTarget.kind === 'folder' || rawTarget.kind === 'doc') &&
    typeof rawTarget.id === 'string'
      ? { kind: rawTarget.kind, id: rawTarget.id }
      : null;
  const scrollTop =
    typeof parsed.scrollTop === 'number' && Number.isFinite(parsed.scrollTop) && parsed.scrollTop >= 0
      ? parsed.scrollTop
      : 0;
  const updatedAt =
    typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : 0;
  return { collapsedIds, activeTarget, scrollTop, updatedAt };
}

export function saveTreeViewState(state: PersistedTreeState): void {
  localStorage.setItem(KEYS.TREE_STATE, JSON.stringify(state));
}

export function loadStorageDirConfig(): StorageDirectoryConfig {
  const parsed = safeParse<Partial<StorageDirectoryConfig>>(
    localStorage.getItem(KEYS.STORAGE_DIR),
    {}
  );
  const rawMode = parsed.storageMode;
  const storageMode: LocalStorageBackendMode | undefined =
    rawMode === 'saf' ||
    rawMode === 'path' ||
    rawMode === 'web-fs' ||
    rawMode === 'browser-only'
      ? rawMode
      : undefined;
  return {
    initialized: parsed.initialized === true,
    folderPath:
      typeof parsed.folderPath === 'string' && parsed.folderPath.trim()
        ? parsed.folderPath.trim()
        : '/Documents/FeiRead',
    selectedAt: typeof parsed.selectedAt === 'number' ? parsed.selectedAt : 0,
    storageMode,
    treeUri: typeof parsed.treeUri === 'string' && parsed.treeUri.trim() ? parsed.treeUri.trim() : undefined,
  };
}

export function saveStorageDirConfig(config: StorageDirectoryConfig): void {
  localStorage.setItem(KEYS.STORAGE_DIR, JSON.stringify(config));
}

export function loadLastOpenedDocId(): string | null {
  const val = localStorage.getItem(KEYS.LAST_DOC_ID);
  return val && val.trim() ? val.trim() : null;
}

export function saveLastOpenedDocId(docId: string | null): void {
  if (docId) {
    localStorage.setItem(KEYS.LAST_DOC_ID, docId);
  } else {
    localStorage.removeItem(KEYS.LAST_DOC_ID);
  }
}

export function loadPurgedSyncRecords(): PurgedSyncRecords {
  const parsed = safeParse<Partial<PurgedSyncRecords>>(
    localStorage.getItem(KEYS.PURGED_RECORDS),
    {}
  );
  return pruneExpiredPurgedRecords({
    docs: parsed.docs && typeof parsed.docs === 'object' ? parsed.docs : {},
    docFormats:
      parsed.docFormats && typeof parsed.docFormats === 'object' ? parsed.docFormats : {},
    folders: parsed.folders && typeof parsed.folders === 'object' ? parsed.folders : {},
  });
}

export function savePurgedSyncRecords(records: PurgedSyncRecords): void {
  const pruned = pruneExpiredPurgedRecords(records);
  localStorage.setItem(KEYS.PURGED_RECORDS, JSON.stringify(pruned));
}

export function loadActiveMdictId(): string | null {
  const val = localStorage.getItem(KEYS.ACTIVE_MDICT);
  return val && val.trim() ? val.trim() : null;
}

export function saveActiveMdictId(dictId: string | null): void {
  if (dictId) {
    localStorage.setItem(KEYS.ACTIVE_MDICT, dictId);
  } else {
    localStorage.removeItem(KEYS.ACTIVE_MDICT);
  }
}

export type TreeToolbarIconId = 'import' | 'newFolder' | 'cut' | 'delete' | 'encrypt' | 'attach';
export type DocToolbarIconId = 'back' | 'audio' | 'whistle';

export const DEFAULT_TREE_TOOLBAR_ORDER: TreeToolbarIconId[] = [
  'import',
  'newFolder',
  'cut',
  'delete',
  'encrypt',
  'attach',
];

export const DEFAULT_DOC_TOOLBAR_ORDER: DocToolbarIconId[] = [
  'back',
  'whistle',
  'audio',
];

function normalizeToolbarOrder<T extends string>(raw: unknown, defaults: readonly T[]): T[] {
  const allowed = new Set<string>(defaults);
  const seen = new Set<T>();
  const result: T[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string' && allowed.has(item) && !seen.has(item as T)) {
        seen.add(item as T);
        result.push(item as T);
      }
    }
  }
  for (const item of defaults) {
    if (!seen.has(item)) {
      result.push(item);
    }
  }
  return result;
}

function migrateTreeToolbarRaw(parsed: unknown): TreeToolbarIconId[] {
  if (!Array.isArray(parsed)) return [...DEFAULT_TREE_TOOLBAR_ORDER];
  const allowed = new Set<string>(DEFAULT_TREE_TOOLBAR_ORDER);
  const seen = new Set<TreeToolbarIconId>();
  const existing: TreeToolbarIconId[] = [];
  for (const item of parsed) {
    if (
      typeof item === 'string' &&
      item !== 'edit' &&
      item !== 'read' &&
      allowed.has(item) &&
      !seen.has(item as TreeToolbarIconId)
    ) {
      seen.add(item as TreeToolbarIconId);
      existing.push(item as TreeToolbarIconId);
    }
  }
  // Insert newly introduced 'import' / 'newFolder' icons directly before 'cut' if missing
  const missingLeading: TreeToolbarIconId[] = [];
  if (!seen.has('import')) missingLeading.push('import');
  if (!seen.has('newFolder')) missingLeading.push('newFolder');
  if (missingLeading.length > 0) {
    const cutIdx = existing.indexOf('cut');
    const insertAt = cutIdx >= 0 ? cutIdx : 0;
    existing.splice(insertAt, 0, ...missingLeading);
  }
  // Insert newly introduced 'delete' icon directly after 'cut' if missing
  if (!seen.has('delete')) {
    const cutIdx = existing.indexOf('cut');
    if (cutIdx >= 0) {
      existing.splice(cutIdx + 1, 0, 'delete');
    } else {
      existing.push('delete');
    }
  }
  return normalizeToolbarOrder(existing, DEFAULT_TREE_TOOLBAR_ORDER);
}

export function loadTreeToolbarOrder(): TreeToolbarIconId[] {
  const rawV2 = localStorage.getItem(KEYS.TREE_TOOLBAR_ORDER);
  if (rawV2) {
    const parsed = safeParse<unknown>(rawV2, null);
    const normalized = migrateTreeToolbarRaw(parsed);
    const needsSave =
      !Array.isArray(parsed) ||
      parsed.length !== normalized.length ||
      parsed.some((item, idx) => item !== normalized[idx]);
    if (needsSave) {
      saveTreeToolbarOrder(normalized);
    }
    return normalized;
  }
  const rawLegacy = localStorage.getItem(KEYS.TREE_TOOLBAR_ORDER_LEGACY);
  if (rawLegacy) {
    const parsed = safeParse<unknown>(rawLegacy, null);
    const normalized = migrateTreeToolbarRaw(parsed);
    saveTreeToolbarOrder(normalized);
    return normalized;
  }
  return [...DEFAULT_TREE_TOOLBAR_ORDER];
}

export function saveTreeToolbarOrder(order: TreeToolbarIconId[]): void {
  try {
    localStorage.setItem(KEYS.TREE_TOOLBAR_ORDER, JSON.stringify(order));
  } catch {
    // ignore storage quota errors
  }
}

export function loadDocToolbarOrder(): DocToolbarIconId[] {
  const rawV2 = localStorage.getItem(KEYS.DOC_TOOLBAR_ORDER);
  if (rawV2) {
    const parsed = safeParse<unknown>(rawV2, null);
    const normalized = normalizeToolbarOrder(parsed, DEFAULT_DOC_TOOLBAR_ORDER);
    const needsSave =
      !Array.isArray(parsed) ||
      parsed.length !== normalized.length ||
      parsed.some((item, idx) => item !== normalized[idx]);
    if (needsSave) {
      saveDocToolbarOrder(normalized);
    }
    return normalized;
  }

  // Migrate v1 order by swapping 'audio' and 'whistle' positions once
  const rawV1 = localStorage.getItem(KEYS.DOC_TOOLBAR_ORDER_LEGACY);
  if (rawV1) {
    const parsed = safeParse<unknown>(rawV1, null);
    const normalizedV1 = normalizeToolbarOrder(parsed, DEFAULT_DOC_TOOLBAR_ORDER);
    const audioIdx = normalizedV1.indexOf('audio');
    const whistleIdx = normalizedV1.indexOf('whistle');
    if (audioIdx !== -1 && whistleIdx !== -1) {
      const swapped = [...normalizedV1];
      swapped[audioIdx] = 'whistle';
      swapped[whistleIdx] = 'audio';
      saveDocToolbarOrder(swapped);
      return swapped;
    }
    saveDocToolbarOrder(normalizedV1);
    return normalizedV1;
  }

  return [...DEFAULT_DOC_TOOLBAR_ORDER];
}

export function saveDocToolbarOrder(order: DocToolbarIconId[]): void {
  try {
    localStorage.setItem(KEYS.DOC_TOOLBAR_ORDER, JSON.stringify(order));
  } catch {
    // ignore storage quota errors
  }
}

export function loadDocFocusToolbarHidden(docId: string): boolean {
  if (!docId) return false;
  const raw = localStorage.getItem(KEYS.DOC_FOCUS_TOOLBAR_HIDDEN);
  if (!raw) return false;
  const map = safeParse<Record<string, boolean>>(raw, {});
  if (!map || typeof map !== 'object') return false;
  return map[docId] === true;
}

export function saveDocFocusToolbarHidden(docId: string, hidden: boolean): void {
  if (!docId) return;
  try {
    const raw = localStorage.getItem(KEYS.DOC_FOCUS_TOOLBAR_HIDDEN);
    const map = raw ? safeParse<Record<string, boolean>>(raw, {}) : {};
    const next: Record<string, boolean> =
      map && typeof map === 'object' ? { ...map } : {};
    next[docId] = Boolean(hidden);
    localStorage.setItem(KEYS.DOC_FOCUS_TOOLBAR_HIDDEN, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}

export interface LanWebDavConfig {
  customPath: string;
}

const LAN_WEBDAV_SLUG_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

export function sanitizeLanWebDavPath(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return cleaned;
}

export function generateDefaultLanWebDavPath(): string {
  const chars: string[] = [];
  const len = 4;
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint8Array(len);
    crypto.getRandomValues(buf);
    for (let i = 0; i < len; i++) {
      chars.push(LAN_WEBDAV_SLUG_ALPHABET[buf[i] % LAN_WEBDAV_SLUG_ALPHABET.length]);
    }
  } else {
    for (let i = 0; i < len; i++) {
      chars.push(
        LAN_WEBDAV_SLUG_ALPHABET[Math.floor(Math.random() * LAN_WEBDAV_SLUG_ALPHABET.length)]
      );
    }
  }
  return `dav-${chars.join('')}`;
}

export const DEFAULT_LAN_WEBDAV_PATH = 'feiread';

export function loadLanWebDavConfig(): LanWebDavConfig {
  return { customPath: DEFAULT_LAN_WEBDAV_PATH };
}

export function saveLanWebDavConfig(_config?: LanWebDavConfig): LanWebDavConfig {
  const normalized: LanWebDavConfig = { customPath: DEFAULT_LAN_WEBDAV_PATH };
  try {
    localStorage.setItem(KEYS.LAN_WEBDAV, JSON.stringify(normalized));
  } catch {
    // ignore storage quota errors
  }
  return normalized;
}
