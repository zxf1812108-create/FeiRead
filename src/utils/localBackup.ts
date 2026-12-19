import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import {
  ArticleDoc,
  FolderNode,
  PurgedSyncRecords,
  ReaderSettings,
  WebDavConfig,
} from '../types';
import {
  AsrServiceConfig,
  loadAsrConfig,
  saveAsrConfig,
} from './audioTranscription';
import { encryptText } from './crypto';
import {
  hydrateDocBodiesFromIdb,
  readAllRawDocBodiesFromIdb,
  writeRawDocBodiesToIdb,
} from './docBodyStorage';
import {
  deleteLocalBackupFile,
  listLocalBackupFiles,
  LocalBinaryImageFile,
  readAllLocalImagesForBackup,
  readLocalBackupFile,
  saveLocalImageFiles,
  writeLocalBackupFile,
} from './localFs';
import {
  DailyManagedAudioMap,
  loadDailyManagedAudioMap,
  saveDailyManagedAudioMap,
} from './podcastStorage';
import {
  loadLatestPodcastPubDateMap,
  loadManagedPodcastEpisodes,
  loadPodcastSubscriptionSettings,
  loadPendingPodcastTranscripts,
  loadSeenPodcastGuids,
  ManagedPodcastEpisodeMap,
  PendingPodcastTranscriptMap,
  PodcastSubscriptionSettings,
  saveLatestPodcastPubDateMap,
  saveManagedPodcastEpisodes,
  savePodcastSubscriptionSettings,
  savePendingPodcastTranscripts,
  saveSeenPodcastGuids,
} from './podcastSubscriptions';
import { getLocalDateKey } from './rssCatalog';
import {
  loadManagedRssArticles,
  loadRssSubscriptionSettings,
  loadSeenRssGuids,
  ManagedRssArticleMap,
  RssSubscriptionSettings,
  saveManagedRssArticles,
  saveRssSubscriptionSettings,
  saveSeenRssGuids,
} from './rssSubscriptions';
import {
  getEncryptionPasswordVerifier,
  getRuntimeEncryptionPassword,
  getStoredAsrToken,
  hasEncryptionPassword,
  restoreEncryptionPasswordVerifier,
  saveStoredAsrToken,
} from './secureSecret';
import {
  AppThemeMode,
  dedupeDocsById,
  DocToolbarIconId,
  LanWebDavConfig,
  loadActiveMdictId,
  loadDocToolbarOrder,
  loadLanWebDavConfig,
  loadPurgedSyncRecords,
  loadReaderSettings,
  loadTheme,
  loadTreeToolbarOrder,
  loadTreeViewState,
  loadWebDavConfig,
  PersistedTreeState,
  saveActiveMdictId,
  saveDocs,
  saveDocToolbarOrder,
  saveFolders,
  saveLanWebDavConfig,
  savePurgedSyncRecords,
  saveReaderSettings,
  saveTheme,
  saveTreeToolbarOrder,
  saveTreeViewState,
  saveWebDavConfig,
  StorageDirectoryConfig,
  TreeToolbarIconId,
} from './storage';

export const LOCAL_BACKUP_FORMAT_VERSION = 1;
export const MAX_AUTO_BACKUPS = 3;
const MAX_PRE_RESTORE_BACKUPS = 1;
const LAST_AUTO_BACKUP_DATE_KEY = 'feiread_last_auto_backup_date_v1';
const BACKUP_IDB_NAME = 'feiread_local_backups_v1';
const BACKUP_IDB_STORE = 'snapshots';

export type BackupReason = 'manual' | 'auto' | 'pre-restore';
export type RestoreStrategy = 'merge' | 'overwrite';

export interface BackupManifest {
  version: number;
  createdAt: number;
  dateKey: string;
  reason: BackupReason;
  folderCount: number;
  docCount: number;
  encryptedDocCount: number;
  noteCount: number;
  imageCount: number;
  includesImages: boolean;
  includesWebDavPassword: boolean;
  includesAsrToken: boolean;
  excludesEncryptionPassword: true;
}

interface BackupCatalogPayload {
  folders: FolderNode[];
  docs: ArticleDoc[];
  purgedRecords: PurgedSyncRecords;
  treeState: PersistedTreeState;
}

interface BackupSettingsPayload {
  reader?: ReaderSettings;
  theme?: AppThemeMode;
  treeToolbarOrder?: TreeToolbarIconId[];
  docToolbarOrder?: DocToolbarIconId[];
  activeMdictId?: string | null;
  lanWebDav?: LanWebDavConfig;
  webDav?: WebDavConfig;
  asr?: {
    config: AsrServiceConfig;
    token: string;
  };
  rss?: {
    settings: RssSubscriptionSettings;
    managedArticles: ManagedRssArticleMap;
    seenGuids: Record<string, string[]>;
  };
  podcast?: {
    settings: PodcastSubscriptionSettings;
    managedArticles: ManagedPodcastEpisodeMap;
    seenGuids: Record<string, string[]>;
    latestPubDates: Record<string, number>;
    pendingTranscripts: PendingPodcastTranscriptMap;
    dailyManagedAudio: DailyManagedAudioMap;
  };
  encryptionVerifier?: string;
}

export interface LocalBackupSnapshotMeta {
  id: string;
  source: 'disk' | 'idb';
  relPath?: string;
  fileName: string;
  reason: BackupReason;
  createdAt: number;
  dateKey: string;
  size: number;
  docCount?: number;
  folderCount?: number;
  encryptedDocCount?: number;
  imageCount?: number;
}

export interface ParsedLocalBackupPreview {
  manifest: BackupManifest;
  fileName: string;
  size: number;
  bytes: Uint8Array;
  hasWebDavConfig: boolean;
  hasWebDavPassword: boolean;
  hasAsrConfig: boolean;
  hasAsrToken: boolean;
  hasEncryptionVerifier: boolean;
}

export interface ApplyRestoreResult {
  ok: boolean;
  error?: string;
  folders: FolderNode[];
  docs: ArticleDoc[];
  treeState: PersistedTreeState;
  purgedRecords: PurgedSyncRecords;
  theme?: AppThemeMode;
  readerSettings?: ReaderSettings;
  webDavConfig?: WebDavConfig;
  treeToolbarOrder?: TreeToolbarIconId[];
  docToolbarOrder?: DocToolbarIconId[];
  activeMdictId?: string | null;
  rssSettings?: RssSubscriptionSettings;
  podcastSettings?: PodcastSubscriptionSettings;
  restoredImageCount: number;
  restoredWebDav: boolean;
  restoredAsr: boolean;
  encryptedDocCount: number;
  needsEncryptionPassword: boolean;
  skippedEncryptedBodyCount: number;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function buildBackupFileName(reason: BackupReason, now = Date.now()): string {
  const d = new Date(now);
  const stamp = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}-${pad2(
    d.getHours()
  )}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
  const prefix =
    reason === 'auto'
      ? 'fread-auto'
      : reason === 'pre-restore'
        ? 'fread-pre-restore'
        : 'fread-backup';
  return `${prefix}-${stamp}.zip`;
}

function inferBackupReasonFromName(fileName: string): BackupReason {
  const lower = (fileName || '').toLowerCase();
  if (lower.startsWith('fread-auto-') || lower.startsWith('feiread-auto-')) return 'auto';
  if (lower.startsWith('fread-pre-restore-') || lower.startsWith('feiread-pre-restore-')) {
    return 'pre-restore';
  }
  return 'manual';
}

function inferDateKeyFromNameOrTime(fileName: string, ts: number): string {
  const match = (fileName || '').match(/(\d{4}-\d{2}-\d{2})/);
  if (match) return match[1];
  return getLocalDateKey(ts || Date.now());
}

function stripDocBodyForCatalog(doc: ArticleDoc): ArticleDoc {
  return {
    ...doc,
    content: '',
  };
}

function guessMimeFromRelPath(relPath: string): string {
  const lower = relPath.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  if (lower.endsWith('.avif')) return 'image/avif';
  return 'image/jpeg';
}

function isAlreadyCompressedExt(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  return (
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg') ||
    lower.endsWith('.png') ||
    lower.endsWith('.webp') ||
    lower.endsWith('.gif') ||
    lower.endsWith('.avif')
  );
}

function sanitizeZipDocId(docId: string): string {
  return docId.replace(/[\\/:*?"<>|]/g, '_');
}

function safeParseJson<T>(bytes: Uint8Array | undefined): T | null {
  if (!bytes || bytes.length === 0) return null;
  try {
    return JSON.parse(strFromU8(bytes)) as T;
  } catch {
    return null;
  }
}

export async function buildLocalBackupZip(options: {
  folders: FolderNode[];
  docs: ArticleDoc[];
  treeState?: PersistedTreeState;
  storageConfig: StorageDirectoryConfig;
  reason: BackupReason;
  includeImages?: boolean;
}): Promise<{ bytes: Uint8Array; fileName: string; manifest: BackupManifest }> {
  const now = Date.now();
  const dateKey = getLocalDateKey(now);
  const includeImages = options.includeImages ?? true;
  const dedupedDocs = dedupeDocsById(options.docs);

  const rawIdbBodies = await readAllRawDocBodiesFromIdb();
  const encPwd = getRuntimeEncryptionPassword();

  const zipFiles: Record<string, Uint8Array | [Uint8Array, { level: 0 | 6 }]> = {};
  const catalogDocs: ArticleDoc[] = [];
  let noteCount = 0;
  let encryptedDocCount = 0;

  for (const doc of dedupedDocs) {
    catalogDocs.push(stripDocBodyForCatalog(doc));
    if (doc.notes && doc.notes.length > 0) {
      noteCount += doc.notes.length;
    }
    if (doc.encrypted) {
      encryptedDocCount += 1;
    }

    const ext = doc.format === 'txt' ? 'txt' : 'md';
    const docEntryPath = `docs/${sanitizeZipDocId(doc.id)}.${ext}`;
    const storedRaw = rawIdbBodies[doc.id];

    if (doc.encrypted) {
      // NEVER write plaintext of an encrypted document into the backup archive.
      if (storedRaw && storedRaw.startsWith('FEIENC')) {
        zipFiles[docEntryPath] = [strToU8(storedRaw), { level: 6 }];
      } else if (doc.content && encPwd) {
        const cipher = await encryptText(doc.content, encPwd);
        zipFiles[docEntryPath] = [strToU8(cipher), { level: 6 }];
      }
      continue;
    }

    const plainBody = storedRaw ?? doc.content ?? '';
    if (plainBody.length > 0) {
      zipFiles[docEntryPath] = [strToU8(plainBody), { level: 6 }];
    }
  }

  // Include local images by default
  let imageCount = 0;
  if (includeImages) {
    const images = await readAllLocalImagesForBackup(options.storageConfig);
    for (const img of images) {
      const cleanRel = img.relPath.replace(/\\/g, '/').replace(/^\/+/, '');
      if (!cleanRel || !img.bytes || img.bytes.length === 0) continue;
      const entryPath = cleanRel.toLowerCase().startsWith('images/')
        ? cleanRel
        : `images/${cleanRel}`;
      const level = isAlreadyCompressedExt(entryPath) ? 0 : 6;
      zipFiles[entryPath] = [img.bytes, { level }];
      imageCount += 1;
    }
  }

  // Settings including WebDAV password and ASR token, strictly excluding encryption password
  const webDavRaw = loadWebDavConfig();
  const { encryptionPassword: _omitEncPwd, ...safeWebDav } = webDavRaw;
  const webDavForBackup: WebDavConfig = { ...safeWebDav, encryptionPassword: '' };
  const asrConfig = loadAsrConfig();
  const asrToken = await getStoredAsrToken();

  const settingsPayload: BackupSettingsPayload = {
    reader: loadReaderSettings(),
    theme: loadTheme(),
    treeToolbarOrder: loadTreeToolbarOrder(),
    docToolbarOrder: loadDocToolbarOrder(),
    activeMdictId: loadActiveMdictId(),
    lanWebDav: loadLanWebDavConfig(),
    webDav: webDavForBackup,
    asr: {
      config: asrConfig,
      token: asrToken,
    },
    rss: {
      settings: loadRssSubscriptionSettings(),
      managedArticles: loadManagedRssArticles(),
      seenGuids: loadSeenRssGuids(),
    },
    podcast: {
      settings: loadPodcastSubscriptionSettings(),
      managedArticles: loadManagedPodcastEpisodes(),
      seenGuids: loadSeenPodcastGuids(),
      latestPubDates: loadLatestPodcastPubDateMap(),
      pendingTranscripts: loadPendingPodcastTranscripts(),
      dailyManagedAudio: loadDailyManagedAudioMap(),
    },
    encryptionVerifier: getEncryptionPasswordVerifier() || undefined,
  };

  const catalogPayload: BackupCatalogPayload = {
    folders: options.folders,
    docs: catalogDocs,
    purgedRecords: loadPurgedSyncRecords(),
    treeState: options.treeState ?? loadTreeViewState(),
  };

  const manifest: BackupManifest = {
    version: LOCAL_BACKUP_FORMAT_VERSION,
    createdAt: now,
    dateKey,
    reason: options.reason,
    folderCount: options.folders.filter((f) => !f.deleted).length,
    docCount: dedupedDocs.filter((d) => !d.deleted).length,
    encryptedDocCount,
    noteCount,
    imageCount,
    includesImages: includeImages,
    includesWebDavPassword: Boolean(webDavForBackup.password),
    includesAsrToken: Boolean(asrToken),
    excludesEncryptionPassword: true,
  };

  zipFiles['manifest.json'] = [strToU8(JSON.stringify(manifest, null, 2)), { level: 6 }];
  zipFiles['catalog.json'] = [strToU8(JSON.stringify(catalogPayload)), { level: 6 }];
  zipFiles['settings.json'] = [strToU8(JSON.stringify(settingsPayload)), { level: 6 }];

  const bytes = zipSync(zipFiles);
  const fileName = buildBackupFileName(options.reason, now);
  return { bytes, fileName, manifest };
}

export function parseAndValidateLocalBackup(
  bytes: Uint8Array,
  fileName: string
): ParsedLocalBackupPreview {
  if (!bytes || bytes.length === 0) {
    throw new Error('备份文件为空');
  }
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes);
  } catch {
    throw new Error('无法解压该文件，请确认是有效的 .zip 备份');
  }

  const manifest = safeParseJson<BackupManifest>(entries['manifest.json']);
  const catalog = safeParseJson<BackupCatalogPayload>(entries['catalog.json']);
  if (!manifest || !catalog || !Array.isArray(catalog.folders) || !Array.isArray(catalog.docs)) {
    throw new Error('备份包缺少必要的清单或目录数据');
  }
  if (manifest.version !== LOCAL_BACKUP_FORMAT_VERSION) {
    throw new Error(`不支持的备份版本（v${String(manifest.version)}）`);
  }

  const settings = safeParseJson<BackupSettingsPayload>(entries['settings.json']);

  return {
    manifest,
    fileName,
    size: bytes.length,
    bytes,
    hasWebDavConfig: Boolean(settings?.webDav?.baseUrl || settings?.webDav?.username),
    hasWebDavPassword: Boolean(settings?.webDav?.password),
    hasAsrConfig: Boolean(settings?.asr?.config?.endpoint),
    hasAsrToken: Boolean(settings?.asr?.token),
    hasEncryptionVerifier: Boolean(settings?.encryptionVerifier),
  };
}

function mergeFolders(localFolders: FolderNode[], backupFolders: FolderNode[]): FolderNode[] {
  const byId = new Map<string, FolderNode>();
  for (const f of localFolders) {
    byId.set(f.id, f);
  }
  for (const bf of backupFolders) {
    const existing = byId.get(bf.id);
    if (!existing || (bf.updatedAt ?? 0) > (existing.updatedAt ?? 0)) {
      byId.set(bf.id, bf);
    }
  }
  return Array.from(byId.values());
}

function mergePurgedRecords(
  local: PurgedSyncRecords,
  backup: PurgedSyncRecords
): PurgedSyncRecords {
  return {
    docs: { ...backup.docs, ...local.docs },
    folders: { ...backup.folders, ...local.folders },
  };
}

function mergeSeenGuidMaps(
  local: Record<string, string[]>,
  backup: Record<string, string[]>
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const keys = new Set([...Object.keys(local), ...Object.keys(backup)]);
  for (const key of keys) {
    const merged = new Set([...(backup[key] || []), ...(local[key] || [])]);
    out[key] = Array.from(merged);
  }
  return out;
}

export async function applyLocalBackupRestore(options: {
  parsed: ParsedLocalBackupPreview;
  strategy: RestoreStrategy;
  currentFolders: FolderNode[];
  currentDocs: ArticleDoc[];
  currentTreeState: PersistedTreeState;
  storageConfig: StorageDirectoryConfig;
}): Promise<ApplyRestoreResult> {
  const { parsed, strategy, currentFolders, currentDocs, currentTreeState, storageConfig } = options;

  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(parsed.bytes);
  } catch {
    return {
      ok: false,
      error: '无法读取备份压缩包内容',
      folders: currentFolders,
      docs: currentDocs,
      treeState: currentTreeState,
      purgedRecords: loadPurgedSyncRecords(),
      restoredImageCount: 0,
      restoredWebDav: false,
      restoredAsr: false,
      encryptedDocCount: 0,
      needsEncryptionPassword: false,
      skippedEncryptedBodyCount: 0,
    };
  }

  const catalog = safeParseJson<BackupCatalogPayload>(entries['catalog.json']);
  if (!catalog || !Array.isArray(catalog.folders) || !Array.isArray(catalog.docs)) {
    return {
      ok: false,
      error: '备份目录数据已损坏',
      folders: currentFolders,
      docs: currentDocs,
      treeState: currentTreeState,
      purgedRecords: loadPurgedSyncRecords(),
      restoredImageCount: 0,
      restoredWebDav: false,
      restoredAsr: false,
      encryptedDocCount: 0,
      needsEncryptionPassword: false,
      skippedEncryptedBodyCount: 0,
    };
  }

  const settings = safeParseJson<BackupSettingsPayload>(entries['settings.json']);
  const backupDocs = dedupeDocsById(catalog.docs);
  const currentDeduped = dedupeDocsById(currentDocs);

  // Extract raw doc bodies from zip
  const backupBodiesByDocId: Record<string, string> = {};
  for (const doc of backupDocs) {
    const base = sanitizeZipDocId(doc.id);
    const preferredPath = `docs/${base}.${doc.format === 'txt' ? 'txt' : 'md'}`;
    const fallbackPath = `docs/${base}.${doc.format === 'txt' ? 'md' : 'txt'}`;
    const rawBytes = entries[preferredPath] ?? entries[fallbackPath];
    if (rawBytes && rawBytes.length > 0) {
      backupBodiesByDocId[doc.id] = strFromU8(rawBytes);
    }
  }

  // Decide final folders, docs, purged records, treeState, and bodies to write
  let nextFolders: FolderNode[];
  let nextDocs: ArticleDoc[];
  let nextPurged: PurgedSyncRecords;
  let nextTreeState: PersistedTreeState;
  const bodiesToWrite: Record<string, string> = {};
  const hasEncPwd = hasEncryptionPassword();
  let skippedEncryptedBodyCount = 0;

  if (strategy === 'overwrite') {
    nextFolders = catalog.folders;
    nextDocs = backupDocs.map((d) => {
      if (d.encrypted && !hasEncPwd) {
        if (backupBodiesByDocId[d.id]) skippedEncryptedBodyCount += 1;
        return { ...d, content: '' };
      }
      return d;
    });
    nextPurged = catalog.purgedRecords || { docs: {}, folders: {} };
    nextTreeState = catalog.treeState || currentTreeState;
    for (const [docId, body] of Object.entries(backupBodiesByDocId)) {
      bodiesToWrite[docId] = body;
    }
  } else {
    nextFolders = mergeFolders(currentFolders, catalog.folders);
    const localById = new Map(currentDeduped.map((d) => [d.id, d]));
    const mergedById = new Map(currentDeduped.map((d) => [d.id, d]));

    for (const bd of backupDocs) {
      const existing = localById.get(bd.id);
      const takeBackup =
        !existing ||
        (bd.updatedAt ?? 0) > (existing.updatedAt ?? 0) ||
        ((bd.updatedAt ?? 0) === (existing.updatedAt ?? 0) &&
          !existing.content &&
          Boolean(backupBodiesByDocId[bd.id]));
      if (takeBackup) {
        mergedById.set(bd.id, bd.encrypted && !hasEncPwd ? { ...bd, content: '' } : bd);
        if (backupBodiesByDocId[bd.id]) {
          bodiesToWrite[bd.id] = backupBodiesByDocId[bd.id];
          if (bd.encrypted && !hasEncPwd) {
            skippedEncryptedBodyCount += 1;
          }
        }
      }
    }
    nextDocs = dedupeDocsById(Array.from(mergedById.values()));
    nextPurged = mergePurgedRecords(
      loadPurgedSyncRecords(),
      catalog.purgedRecords || { docs: {}, folders: {} }
    );
    nextTreeState = currentTreeState;
  }

  // Persist raw bodies to IndexedDB first (keeps FEIENC* ciphertexts untouched)
  await writeRawDocBodiesToIdb(bodiesToWrite, strategy === 'overwrite');

  // Hydrate bodies back into memory (transparently decrypts encrypted docs if matching password is set)
  const hydrated = await hydrateDocBodiesFromIdb(nextDocs);
  nextDocs = dedupeDocsById(hydrated.docs);

  // Persist folders, docs, purgedRecords, treeState
  saveFolders(nextFolders);
  saveDocs(nextDocs);
  savePurgedSyncRecords(nextPurged);
  if (strategy === 'overwrite') {
    saveTreeViewState(nextTreeState);
  }

  // Restore images
  const imageFiles: LocalBinaryImageFile[] = [];
  for (const [entryPath, fileBytes] of Object.entries(entries)) {
    const clean = entryPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean.toLowerCase().startsWith('images/') || !fileBytes || fileBytes.length === 0) {
      continue;
    }
    imageFiles.push({
      relPath: clean,
      mimeType: guessMimeFromRelPath(clean),
      bytes: fileBytes,
    });
  }
  let restoredImageCount = 0;
  if (imageFiles.length > 0) {
    const imgRes = await saveLocalImageFiles(imageFiles, storageConfig);
    restoredImageCount = imgRes.savedCount;
  }

  // Restore settings & credentials (WebDAV password + ASR token included, encryption password excluded)
  let restoredWebDav = false;
  let restoredAsr = false;
  let restoredWebDavConfig: WebDavConfig | undefined;
  let restoredTheme: AppThemeMode | undefined;
  let restoredReader: ReaderSettings | undefined;
  let restoredTreeToolbarOrder: TreeToolbarIconId[] | undefined;
  let restoredDocToolbarOrder: DocToolbarIconId[] | undefined;
  let restoredActiveMdictId: string | null | undefined;
  let restoredRssSettings: RssSubscriptionSettings | undefined;
  let restoredPodcastSettings: PodcastSubscriptionSettings | undefined;

  if (settings) {
    if (settings.encryptionVerifier) {
      restoreEncryptionPasswordVerifier(settings.encryptionVerifier);
    }

    if (strategy === 'overwrite') {
      if (settings.reader) {
        saveReaderSettings(settings.reader);
        restoredReader = settings.reader;
      }
      if (settings.theme) {
        saveTheme(settings.theme);
        restoredTheme = settings.theme;
      }
      if (settings.treeToolbarOrder) {
        saveTreeToolbarOrder(settings.treeToolbarOrder);
        restoredTreeToolbarOrder = settings.treeToolbarOrder;
      }
      if (settings.docToolbarOrder) {
        saveDocToolbarOrder(settings.docToolbarOrder);
        restoredDocToolbarOrder = settings.docToolbarOrder;
      }
      if (settings.activeMdictId !== undefined) {
        saveActiveMdictId(settings.activeMdictId);
        restoredActiveMdictId = settings.activeMdictId;
      }
      if (settings.lanWebDav) {
        saveLanWebDavConfig(settings.lanWebDav);
      }
    }

    if (settings.webDav) {
      const currentWebDav = loadWebDavConfig();
      const shouldApply =
        strategy === 'overwrite' || (!currentWebDav.username && !currentWebDav.password);
      if (shouldApply) {
        const nextWebDav: WebDavConfig = {
          ...currentWebDav,
          ...settings.webDav,
          // Never import an encryptionPassword field from backup
          encryptionPassword: '',
        };
        saveWebDavConfig(nextWebDav);
        restoredWebDavConfig = nextWebDav;
        restoredWebDav = true;
      }
    }

    if (settings.asr) {
      const currentAsrToken = await getStoredAsrToken();
      if (strategy === 'overwrite' || !currentAsrToken) {
        if (settings.asr.config) {
          saveAsrConfig(settings.asr.config);
        }
        if (typeof settings.asr.token === 'string' && settings.asr.token.trim()) {
          await saveStoredAsrToken(settings.asr.token);
          restoredAsr = true;
        } else if (strategy === 'overwrite' && settings.asr.token === '') {
          await saveStoredAsrToken('');
        }
      }
    }

    if (settings.rss) {
      if (strategy === 'overwrite') {
        saveRssSubscriptionSettings(settings.rss.settings);
        saveManagedRssArticles(settings.rss.managedArticles || {});
        saveSeenRssGuids(settings.rss.seenGuids || {});
        restoredRssSettings = settings.rss.settings;
      } else {
        saveManagedRssArticles({
          ...(settings.rss.managedArticles || {}),
          ...loadManagedRssArticles(),
        });
        saveSeenRssGuids(mergeSeenGuidMaps(loadSeenRssGuids(), settings.rss.seenGuids || {}));
      }
    }

    if (settings.podcast) {
      if (strategy === 'overwrite') {
        savePodcastSubscriptionSettings(settings.podcast.settings);
        saveManagedPodcastEpisodes(settings.podcast.managedArticles || {});
        saveSeenPodcastGuids(settings.podcast.seenGuids || {});
        saveLatestPodcastPubDateMap(settings.podcast.latestPubDates || {});
        savePendingPodcastTranscripts(settings.podcast.pendingTranscripts || {});
        saveDailyManagedAudioMap(settings.podcast.dailyManagedAudio || {});
        restoredPodcastSettings = settings.podcast.settings;
      } else {
        saveManagedPodcastEpisodes({
          ...(settings.podcast.managedArticles || {}),
          ...loadManagedPodcastEpisodes(),
        });
        saveSeenPodcastGuids(
          mergeSeenGuidMaps(loadSeenPodcastGuids(), settings.podcast.seenGuids || {})
        );
        saveLatestPodcastPubDateMap({
          ...(settings.podcast.latestPubDates || {}),
          ...loadLatestPodcastPubDateMap(),
        });
        savePendingPodcastTranscripts({
          ...(settings.podcast.pendingTranscripts || {}),
          ...loadPendingPodcastTranscripts(),
        });
        saveDailyManagedAudioMap({
          ...(settings.podcast.dailyManagedAudio || {}),
          ...loadDailyManagedAudioMap(),
        });
      }
    }
  }

  const encryptedDocCount = nextDocs.filter((d) => !d.deleted && d.encrypted).length;

  return {
    ok: true,
    folders: nextFolders,
    docs: nextDocs,
    treeState: nextTreeState,
    purgedRecords: nextPurged,
    theme: restoredTheme,
    readerSettings: restoredReader,
    webDavConfig: restoredWebDavConfig,
    treeToolbarOrder: restoredTreeToolbarOrder,
    docToolbarOrder: restoredDocToolbarOrder,
    activeMdictId: restoredActiveMdictId,
    rssSettings: restoredRssSettings,
    podcastSettings: restoredPodcastSettings,
    restoredImageCount,
    restoredWebDav,
    restoredAsr,
    encryptedDocCount,
    needsEncryptionPassword: encryptedDocCount > 0 && !hasEncPwd,
    skippedEncryptedBodyCount,
  };
}

// ---------- IndexedDB fallback snapshot storage (used when no local disk folder is bound) ----------

interface StoredIdbSnapshotRecord {
  id: string;
  fileName: string;
  reason: BackupReason;
  createdAt: number;
  dateKey: string;
  size: number;
  docCount: number;
  folderCount: number;
  encryptedDocCount: number;
  imageCount: number;
  bytes: Uint8Array;
}

function openBackupIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(BACKUP_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(BACKUP_IDB_STORE)) {
        db.createObjectStore(BACKUP_IDB_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open backup DB'));
  });
}

async function putSnapshotInIdb(record: StoredIdbSnapshotRecord): Promise<boolean> {
  try {
    const db = await openBackupIdb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(BACKUP_IDB_STORE, 'readwrite');
      tx.objectStore(BACKUP_IDB_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return true;
  } catch {
    return false;
  }
}

async function listSnapshotsInIdb(): Promise<LocalBackupSnapshotMeta[]> {
  try {
    const db = await openBackupIdb();
    const out: LocalBackupSnapshotMeta[] = [];
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(BACKUP_IDB_STORE, 'readonly');
      const req = tx.objectStore(BACKUP_IDB_STORE).openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          const rec = cursor.value as StoredIdbSnapshotRecord;
          if (rec && rec.id) {
            out.push({
              id: rec.id,
              source: 'idb',
              fileName: rec.fileName,
              reason: rec.reason,
              createdAt: rec.createdAt,
              dateKey: rec.dateKey,
              size: rec.size,
              docCount: rec.docCount,
              folderCount: rec.folderCount,
              encryptedDocCount: rec.encryptedDocCount,
              imageCount: rec.imageCount,
            });
          }
          cursor.continue();
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return out;
  } catch {
    return [];
  }
}

async function readSnapshotBytesFromIdb(id: string): Promise<Uint8Array | null> {
  try {
    const db = await openBackupIdb();
    const record = await new Promise<StoredIdbSnapshotRecord | undefined>((resolve, reject) => {
      const tx = db.transaction(BACKUP_IDB_STORE, 'readonly');
      const req = tx.objectStore(BACKUP_IDB_STORE).get(id);
      req.onsuccess = () => resolve(req.result as StoredIdbSnapshotRecord | undefined);
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (!record || !record.bytes) return null;
    return record.bytes instanceof Uint8Array ? record.bytes : new Uint8Array(record.bytes);
  } catch {
    return null;
  }
}

async function deleteSnapshotFromIdb(id: string): Promise<boolean> {
  try {
    const db = await openBackupIdb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(BACKUP_IDB_STORE, 'readwrite');
      tx.objectStore(BACKUP_IDB_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return true;
  } catch {
    return false;
  }
}

export async function listLocalBackupSnapshots(
  storageConfig: StorageDirectoryConfig
): Promise<LocalBackupSnapshotMeta[]> {
  const results: LocalBackupSnapshotMeta[] = [];

  if (storageConfig.initialized) {
    const diskFiles = await listLocalBackupFiles(storageConfig);
    for (const f of diskFiles) {
      results.push({
        id: `disk:${f.relPath}`,
        source: 'disk',
        relPath: f.relPath,
        fileName: f.fileName,
        reason: inferBackupReasonFromName(f.fileName),
        createdAt: f.lastModified || 0,
        dateKey: inferDateKeyFromNameOrTime(f.fileName, f.lastModified || 0),
        size: f.size,
      });
    }
  }

  const idbSnaps = await listSnapshotsInIdb();
  results.push(...idbSnaps);

  results.sort((a, b) => b.createdAt - a.createdAt);
  return results;
}

export async function readLocalBackupSnapshotBytes(
  meta: LocalBackupSnapshotMeta,
  storageConfig: StorageDirectoryConfig
): Promise<Uint8Array | null> {
  if (meta.source === 'disk' && meta.relPath) {
    return readLocalBackupFile(meta.relPath, storageConfig);
  }
  return readSnapshotBytesFromIdb(meta.id);
}

export async function deleteLocalBackupSnapshot(
  meta: LocalBackupSnapshotMeta,
  storageConfig: StorageDirectoryConfig
): Promise<boolean> {
  if (meta.source === 'disk' && meta.relPath) {
    return deleteLocalBackupFile(meta.relPath, storageConfig);
  }
  return deleteSnapshotFromIdb(meta.id);
}

async function pruneOldSnapshots(storageConfig: StorageDirectoryConfig): Promise<void> {
  const all = await listLocalBackupSnapshots(storageConfig);
  const autoSnaps = all.filter((s) => s.reason === 'auto');
  for (const stale of autoSnaps.slice(MAX_AUTO_BACKUPS)) {
    await deleteLocalBackupSnapshot(stale, storageConfig);
  }
  const preRestoreSnaps = all.filter((s) => s.reason === 'pre-restore');
  for (const stale of preRestoreSnaps.slice(MAX_PRE_RESTORE_BACKUPS)) {
    await deleteLocalBackupSnapshot(stale, storageConfig);
  }
}

export async function saveLocalBackupSnapshot(options: {
  bytes: Uint8Array;
  fileName: string;
  manifest: BackupManifest;
  storageConfig: StorageDirectoryConfig;
}): Promise<{ ok: boolean; source: 'disk' | 'idb'; relPath?: string; error?: string }> {
  const { bytes, fileName, manifest, storageConfig } = options;

  let savedSource: 'disk' | 'idb' = 'idb';
  let savedRelPath: string | undefined;

  if (storageConfig.initialized) {
    const diskRes = await writeLocalBackupFile(fileName, bytes, storageConfig);
    if (diskRes.ok) {
      savedSource = 'disk';
      savedRelPath = diskRes.relPath;
    }
  }

  if (savedSource === 'idb') {
    const ok = await putSnapshotInIdb({
      id: `idb:${fileName}`,
      fileName,
      reason: manifest.reason,
      createdAt: manifest.createdAt,
      dateKey: manifest.dateKey,
      size: bytes.length,
      docCount: manifest.docCount,
      folderCount: manifest.folderCount,
      encryptedDocCount: manifest.encryptedDocCount,
      imageCount: manifest.imageCount,
      bytes,
    });
    if (!ok) {
      return { ok: false, source: 'idb', error: '保存快照失败' };
    }
  }

  await pruneOldSnapshots(storageConfig);
  return { ok: true, source: savedSource, relPath: savedRelPath };
}

export function downloadBackupBytes(bytes: Uint8Array, fileName: string): boolean {
  try {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    window.setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 1500);
    return true;
  } catch {
    return false;
  }
}

export function loadLastAutoBackupDateKey(): string {
  try {
    return localStorage.getItem(LAST_AUTO_BACKUP_DATE_KEY) || '';
  } catch {
    return '';
  }
}

export function saveLastAutoBackupDateKey(dateKey: string): void {
  try {
    localStorage.setItem(LAST_AUTO_BACKUP_DATE_KEY, dateKey);
  } catch {
    // ignore
  }
}

export function formatBackupSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatBackupTimestamp(ts: number): string {
  if (!ts) return '未知时间';
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(
    d.getHours()
  )}:${pad2(d.getMinutes())}`;
}

export async function runDailyAutoBackupIfDue(options: {
  folders: FolderNode[];
  docs: ArticleDoc[];
  treeState: PersistedTreeState;
  storageConfig: StorageDirectoryConfig;
}): Promise<{ created: boolean; fileName?: string; source?: 'disk' | 'idb' }> {
  const activeDocs = options.docs.filter((d) => !d.deleted);
  if (activeDocs.length === 0) {
    return { created: false };
  }

  const todayKey = getLocalDateKey(Date.now());
  if (loadLastAutoBackupDateKey() === todayKey) {
    return { created: false };
  }

  // Double-check existing snapshots so reinstalling/clearing one key won't duplicate today's snapshot
  const existing = await listLocalBackupSnapshots(options.storageConfig);
  const alreadyHasTodayAuto = existing.some(
    (s) => s.reason === 'auto' && s.dateKey === todayKey
  );
  if (alreadyHasTodayAuto) {
    saveLastAutoBackupDateKey(todayKey);
    return { created: false };
  }

  const built = await buildLocalBackupZip({
    folders: options.folders,
    docs: options.docs,
    treeState: options.treeState,
    storageConfig: options.storageConfig,
    reason: 'auto',
    includeImages: true,
  });

  const saved = await saveLocalBackupSnapshot({
    bytes: built.bytes,
    fileName: built.fileName,
    manifest: built.manifest,
    storageConfig: options.storageConfig,
  });

  if (saved.ok) {
    saveLastAutoBackupDateKey(todayKey);
    return { created: true, fileName: built.fileName, source: saved.source };
  }
  return { created: false };
}
