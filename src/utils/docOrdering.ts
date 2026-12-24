import type { ArticleDoc } from '../types';

export type OrderableDoc = Pick<ArticleDoc, 'id' | 'folderId' | 'order' | 'updatedAt' | 'deleted'>;

/**
 * Returns the live sibling documents in a target folder, sorted identically to the tree view.
 */
function getSortedFolderSiblings(
  docs: readonly OrderableDoc[],
  folderId: string | null,
  excludeIds?: ReadonlySet<string>
): OrderableDoc[] {
  const targetFolder = folderId ?? null;
  return docs
    .filter(
      (d) =>
        !d.deleted &&
        (d.folderId ?? null) === targetFolder &&
        (!excludeIds || !excludeIds.has(d.id))
    )
    .sort((a, b) => a.order - b.order || b.updatedAt - a.updatedAt);
}

/**
 * Returns the smallest finite order value among live docs in `folderId`,
 * or `null` if the folder has no live docs with a finite numeric order.
 */
export function getFolderMinOrder(
  docs: readonly OrderableDoc[],
  folderId: string | null,
  excludeIds?: ReadonlySet<string>
): number | null {
  const targetFolder = folderId ?? null;
  let minOrder: number | null = null;
  for (const doc of docs) {
    if (doc.deleted) continue;
    if ((doc.folderId ?? null) !== targetFolder) continue;
    if (excludeIds && excludeIds.has(doc.id)) continue;
    if (!Number.isFinite(doc.order)) continue;
    if (minOrder === null || doc.order < minOrder) {
      minOrder = doc.order;
    }
  }
  return minOrder;
}

/**
 * Computes the starting `order` value for prepending `count` items at the very front of `folderId`
 * without mutating any existing sibling documents.
 *
 * - Single item in non-empty folder: `minOrder - 1`
 * - Batch of `k` items in non-empty folder: `minOrder - k, ..., minOrder - 1` (preserves batch order)
 * - Empty folder: `0, ..., k - 1`
 */
export function getFrontOrderStart(
  docs: readonly OrderableDoc[],
  folderId: string | null,
  count = 1,
  excludeIds?: ReadonlySet<string>
): number {
  const safeCount = Math.max(1, Math.floor(count));
  const minOrder = getFolderMinOrder(docs, folderId, excludeIds);
  if (minOrder === null) return 0;
  return minOrder - safeCount;
}

export interface OrderedInsertResult {
  order: number;
  /** Non-empty only when existing siblings share identical orders or float precision is exhausted. */
  siblingOrderUpdates: Array<{ id: string; order: number }>;
}

/**
 * Computes the `order` for inserting a dated item (RSS / Podcast / dated dropbox article)
 * in descending `pubDateMs` order among live siblings in `folderId`.
 *
 * - Undated items (`!pubDateMs` or `<= 0`) default to the front (`minOrder - 1`).
 * - Normal cases (insert at front, tail, or between two distinct sibling orders) leave ALL
 *   existing siblings untouched (`siblingOrderUpdates: []`).
 * - Degenerate exact-tie or float-underflow cases normalize only that folder's siblings to
 *   clean integers so order remains deterministic.
 */
export function computeOrderedInsertOrder(
  docs: readonly OrderableDoc[],
  folderId: string | null,
  itemPubDateMs: number | undefined,
  getSiblingPubDateMs: (docId: string) => number | undefined
): OrderedInsertResult {
  const siblings = getSortedFolderSiblings(docs, folderId);
  if (siblings.length === 0) {
    return { order: 0, siblingOrderUpdates: [] };
  }

  if (
    typeof itemPubDateMs !== 'number' ||
    !Number.isFinite(itemPubDateMs) ||
    itemPubDateMs <= 0
  ) {
    return {
      order: getFrontOrderStart(docs, folderId, 1),
      siblingOrderUpdates: [],
    };
  }

  let hasAnyDatedSibling = false;
  let lastDatedIdx = -1;
  let insertIdx = -1;

  for (let i = 0; i < siblings.length; i++) {
    const rawPub = getSiblingPubDateMs(siblings[i].id);
    if (typeof rawPub !== 'number' || !Number.isFinite(rawPub) || rawPub <= 0) {
      continue;
    }
    hasAnyDatedSibling = true;
    lastDatedIdx = i;
    if (itemPubDateMs >= rawPub) {
      insertIdx = i;
      break;
    }
  }

  if (!hasAnyDatedSibling) {
    return {
      order: getFrontOrderStart(docs, folderId, 1),
      siblingOrderUpdates: [],
    };
  }

  if (insertIdx === -1) {
    // Older than every existing dated sibling: place right after the last dated sibling.
    insertIdx = lastDatedIdx + 1;
  }

  if (insertIdx <= 0) {
    const firstOrder = Number.isFinite(siblings[0].order) ? siblings[0].order : 0;
    return {
      order: firstOrder - 1,
      siblingOrderUpdates: [],
    };
  }

  if (insertIdx >= siblings.length) {
    const lastOrder = Number.isFinite(siblings[siblings.length - 1].order)
      ? siblings[siblings.length - 1].order
      : 0;
    return {
      order: lastOrder + 1,
      siblingOrderUpdates: [],
    };
  }

  const prevOrder = siblings[insertIdx - 1].order;
  const nextOrder = siblings[insertIdx].order;
  if (Number.isFinite(prevOrder) && Number.isFinite(nextOrder) && prevOrder < nextOrder) {
    const mid = (prevOrder + nextOrder) / 2;
    if (mid > prevOrder && mid < nextOrder) {
      return { order: mid, siblingOrderUpdates: [] };
    }
  }

  // Fallback for exact ties or exhausted float precision: normalize folder siblings to integers
  const siblingOrderUpdates: Array<{ id: string; order: number }> = [];
  for (let i = 0; i < siblings.length; i++) {
    const targetOrder = i < insertIdx ? i : i + 1;
    if (siblings[i].order !== targetOrder) {
      siblingOrderUpdates.push({ id: siblings[i].id, order: targetOrder });
    }
  }
  return { order: insertIdx, siblingOrderUpdates };
}

/**
 * Extracts a conservative UTC timestamp (ms) from a dropbox filename or title when it contains
 * an explicit calendar date (YYYY-MM-DD, YYYY_MM_DD, YYYY.MM.DD, or YYYYMMDD).
 * Returns `undefined` if no valid date token is found.
 */
export function parseDropboxDocDateMs(fileNameOrTitle: string): number | undefined {
  if (!fileNameOrTitle) return undefined;
  const sepMatch = fileNameOrTitle.match(/\b(20\d{2})[-_.](0[1-9]|1[0-2])[-_.](0[1-9]|[12]\d|3[01])\b/);
  const compactMatch = !sepMatch
    ? fileNameOrTitle.match(/(?:^|\D)(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:\D|$)/)
    : null;
  const m = sepMatch || compactMatch;
  if (!m) return undefined;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return undefined;
  }
  return date.getTime();
}
