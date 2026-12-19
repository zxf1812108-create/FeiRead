import { FolderCategory, FolderNode } from '../types';
import { CURATED_PODCASTS } from './podcastCatalog';
import { CustomRssFeed, getAllRssFeeds, getRssFeedById } from './rssSubscriptions';

const FOLDER_CATEGORY_MIGRATED_KEY = 'feiread_folder_category_order_migrated_v1';

export const FOLDER_CATEGORY_RANK: Record<FolderCategory, number> = {
  manual: 0,
  podcast: 1,
  'rss-en': 2,
  'rss-zh': 3,
};

export function isValidFolderCategory(raw: unknown): raw is FolderCategory {
  return raw === 'manual' || raw === 'podcast' || raw === 'rss-en' || raw === 'rss-zh';
}

export function resolveFolderCategory(
  folder: Pick<FolderNode, 'id' | 'name' | 'category'>,
  customRssFeeds: CustomRssFeed[] = []
): FolderCategory {
  if (isValidFolderCategory(folder.category)) {
    return folder.category;
  }

  if (folder.id.startsWith('folder_pod_')) {
    return 'podcast';
  }

  if (folder.id.startsWith('folder_rss_')) {
    const feedId = folder.id.slice('folder_rss_'.length);
    const matchedFeed = getRssFeedById(feedId, customRssFeeds);
    if (matchedFeed) {
      return matchedFeed.lang === 'en' ? 'rss-en' : 'rss-zh';
    }
    if (feedId.startsWith('en-')) {
      return 'rss-en';
    }
    return 'rss-zh';
  }

  const normalizedName = (folder.name || '').trim().toLowerCase();
  if (normalizedName) {
    if (CURATED_PODCASTS.some((p) => p.name.trim().toLowerCase() === normalizedName)) {
      return 'podcast';
    }
    const allFeeds = getAllRssFeeds(customRssFeeds);
    const matchedByName = allFeeds.find((f) => f.name.trim().toLowerCase() === normalizedName);
    if (matchedByName) {
      return matchedByName.lang === 'en' ? 'rss-en' : 'rss-zh';
    }
  }

  return 'manual';
}

/**
 * Inserts a new (or restored) folder immediately after the last active folder of its own category.
 * If no active folder of that category exists yet, inserts after the last active folder belonging
 * to an earlier category (manual < podcast < rss-en < rss-zh), or at the start if none exist.
 * Existing manual cross-category positions of other folders are preserved.
 */
export function insertFolderAtCategoryEnd(
  existingFolders: FolderNode[],
  folderToInsert: FolderNode,
  customRssFeeds: CustomRssFeed[] = [],
  now = Date.now()
): FolderNode[] {
  const targetCategory = resolveFolderCategory(folderToInsert, customRssFeeds);
  const targetRank = FOLDER_CATEGORY_RANK[targetCategory];

  const deletedFolders: FolderNode[] = [];
  const activeFolders: FolderNode[] = [];

  for (const f of existingFolders) {
    if (f.id === folderToInsert.id) continue;
    if (f.deleted) {
      deletedFolders.push(f);
    } else {
      activeFolders.push(f);
    }
  }

  activeFolders.sort((a, b) => a.order - b.order);

  let insertIdx = -1;
  for (let i = activeFolders.length - 1; i >= 0; i--) {
    if (resolveFolderCategory(activeFolders[i], customRssFeeds) === targetCategory) {
      insertIdx = i + 1;
      break;
    }
  }

  if (insertIdx === -1) {
    for (let i = activeFolders.length - 1; i >= 0; i--) {
      const rank = FOLDER_CATEGORY_RANK[resolveFolderCategory(activeFolders[i], customRssFeeds)];
      if (rank < targetRank) {
        insertIdx = i + 1;
        break;
      }
    }
  }

  if (insertIdx === -1) {
    insertIdx = 0;
  }

  const normalizedNew: FolderNode = {
    ...folderToInsert,
    category: targetCategory,
    deleted: false,
    deletedAt: undefined,
  };

  activeFolders.splice(insertIdx, 0, normalizedNew);

  const reindexedActive = activeFolders.map((f, idx) => ({
    ...f,
    order: idx,
    updatedAt: f.id === normalizedNew.id || f.order !== idx ? now : f.updatedAt,
  }));

  return [...reindexedActive, ...deletedFolders];
}

/**
 * One-time migration for legacy folder lists:
 * Backfills explicit `category` on folders and stably sorts active folders into
 * manual -> podcast -> rss-en -> rss-zh order once, preserving relative order within each group.
 * After this one-time migration runs, user cross-category drags are never overridden.
 */
export function migrateLegacyFoldersByCategoryOnce(
  folders: FolderNode[],
  customRssFeeds: CustomRssFeed[] = []
): { folders: FolderNode[]; changed: boolean } {
  let alreadyMigrated = false;
  try {
    alreadyMigrated = localStorage.getItem(FOLDER_CATEGORY_MIGRATED_KEY) === '1';
  } catch {
    alreadyMigrated = false;
  }

  if (alreadyMigrated) {
    return { folders, changed: false };
  }

  try {
    localStorage.setItem(FOLDER_CATEGORY_MIGRATED_KEY, '1');
  } catch {
    // ignore storage errors
  }

  if (folders.length === 0) {
    return { folders, changed: false };
  }

  const now = Date.now();
  const deletedFolders: FolderNode[] = [];
  const activeFolders: FolderNode[] = [];
  let changed = false;

  for (const f of folders) {
    const resolved = resolveFolderCategory(f, customRssFeeds);
    const nextFolder = f.category === resolved ? f : { ...f, category: resolved };
    if (f.category !== resolved) {
      changed = true;
    }
    if (nextFolder.deleted) {
      deletedFolders.push(nextFolder);
    } else {
      activeFolders.push(nextFolder);
    }
  }

  const originalActiveOrder = [...activeFolders].sort((a, b) => a.order - b.order);
  const groupedActive = [...originalActiveOrder].sort((a, b) => {
    const rankDiff =
      FOLDER_CATEGORY_RANK[resolveFolderCategory(a, customRssFeeds)] -
      FOLDER_CATEGORY_RANK[resolveFolderCategory(b, customRssFeeds)];
    if (rankDiff !== 0) return rankDiff;
    return a.order - b.order;
  });

  const reindexedActive = groupedActive.map((f, idx) => {
    const orderChanged = f.order !== idx;
    if (orderChanged) changed = true;
    return {
      ...f,
      order: idx,
      updatedAt: orderChanged ? now : f.updatedAt,
    };
  });

  if (!changed) {
    return { folders, changed: false };
  }

  return {
    folders: [...reindexedActive, ...deletedFolders],
    changed: true,
  };
}
