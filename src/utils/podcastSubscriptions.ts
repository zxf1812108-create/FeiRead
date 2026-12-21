import { ArticleDoc } from '../types';
import { CURATED_PODCASTS, CuratedPodcastInfo } from './podcastCatalog';

export const PODCAST_FETCH_RANGE_DAYS_OPTIONS = [3, 7, 30, 0] as const; // 0 = 不限
export const PODCAST_FETCH_COUNT_OPTIONS = [1, 3, 5, 10] as const;
export const PODCAST_MAX_RETAIN_OPTIONS = [3, 6, 10, 20, 0] as const; // 0 = 不限

const DEFAULT_PODCAST_ORDER = CURATED_PODCASTS.map((p) => p.id);
const LEGACY_DEFAULT_PODCAST_ORDER = [
  'npr-up-first',
  'npr-the-indicator',
  'npr-planet-money',
  'npr-short-wave',
  'npr-throughline',
  'npr-fresh-air',
  'hidden-brain',
  'this-american-life',
  '99-percent-invisible',
];
const VALID_PODCAST_IDS = new Set(DEFAULT_PODCAST_ORDER);

function isSameIdOrder(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export interface PodcastSubscriptionSettings {
  subscribedIds: string[];
  podcastOrder: string[];
  podcastOrderCustomized?: boolean;
  fetchRangeDays: number; // default 7, 0 = unlimited
  fetchCount: number; // default 1
  maxRetainCount: number; // default 3, 0 = unlimited; when > 0, always >= fetchCount
  wifiOnlyAudio: boolean;
  batchRefreshIds: string[]; // podcast IDs with batch refresh button enabled (default empty = all off)
  autoClearCompleted: boolean; // default true
  lastAutoCheckAt: number;
  lastAutoCheckDateKey: string;
  updatedAt: number;
}

export interface ManagedPodcastEpisodeRecord {
  docId: string;
  podcastId: string;
  folderName: string;
  episodeGuid: string;
  episodeTitle: string;
  pubDateMs: number;
  audioUrl: string;
  audioMimeType: string;
  audioUri?: string;
  audioSourceType?: 'android-saf' | 'web-idb';
  audioDownloaded: boolean;
  importedAt: number;
}

export type ManagedPodcastEpisodeMap = Record<string, ManagedPodcastEpisodeRecord>;

const SETTINGS_KEY = 'feiread_podcast_subscriptions_v1';
const MANAGED_MAP_KEY = 'feiread_podcast_managed_episodes_v1';
const SEEN_GUIDS_KEY = 'feiread_podcast_seen_guids_v1';
const LATEST_PUB_DATE_KEY = 'feiread_podcast_latest_pub_v1';
const PENDING_TRANSCRIPTS_KEY = 'feiread_podcast_pending_transcripts_v1';
const MAX_SEEN_GUIDS_PER_PODCAST = 240;
export const PENDING_TRANSCRIPT_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_PENDING_PER_PODCAST = 30;

export type PendingPodcastTranscriptMap = Record<string, Record<string, number>>;

export const DEFAULT_PODCAST_SETTINGS: PodcastSubscriptionSettings = {
  subscribedIds: [],
  podcastOrder: [...DEFAULT_PODCAST_ORDER],
  podcastOrderCustomized: false,
  fetchRangeDays: 7,
  fetchCount: 1,
  maxRetainCount: 3,
  wifiOnlyAudio: false,
  batchRefreshIds: [],
  autoClearCompleted: true,
  lastAutoCheckAt: 0,
  lastAutoCheckDateKey: '',
  updatedAt: 0,
};

export function normalizePodcastOrder(rawOrder: unknown): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  if (Array.isArray(rawOrder)) {
    for (const item of rawOrder) {
      if (typeof item !== 'string') continue;
      const id = item.trim();
      if (VALID_PODCAST_IDS.has(id) && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  }
  for (const id of DEFAULT_PODCAST_ORDER) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export function getOrderedCuratedPodcasts(order: string[] | undefined): CuratedPodcastInfo[] {
  const normalized = normalizePodcastOrder(order);
  const byId = new Map<string, CuratedPodcastInfo>();
  for (const p of CURATED_PODCASTS) {
    byId.set(p.id, p);
  }
  const out: CuratedPodcastInfo[] = [];
  for (const id of normalized) {
    const p = byId.get(id);
    if (p) out.push(p);
  }
  return out;
}

export function clampPodcastFetchRangeDays(rawValue: unknown, fallback: number): number {
  if (typeof rawValue !== 'number' || !Number.isFinite(rawValue)) return fallback;
  const rounded = Math.round(rawValue);
  if (rounded <= 0) return 0;
  return (PODCAST_FETCH_RANGE_DAYS_OPTIONS as readonly number[]).includes(rounded)
    ? rounded
    : fallback;
}

export function normalizePodcastSettings(
  raw: Partial<PodcastSubscriptionSettings> | null | undefined
): PodcastSubscriptionSettings {
  const subscribedIds = Array.isArray(raw?.subscribedIds)
    ? Array.from(
        new Set(
          raw.subscribedIds.filter(
            (s): s is string => typeof s === 'string' && VALID_PODCAST_IDS.has(s.trim())
          )
        )
      )
    : [];
  const rawValidOrder = Array.isArray(raw?.podcastOrder)
    ? raw.podcastOrder
        .filter((s): s is string => typeof s === 'string')
        .map((s) => s.trim())
        .filter((id, idx, arr) => VALID_PODCAST_IDS.has(id) && arr.indexOf(id) === idx)
    : [];
  const normalizedRawOrder = normalizePodcastOrder(raw?.podcastOrder);
  const matchesRelativeDefaultOrder =
    rawValidOrder.length > 0 &&
    rawValidOrder.every((id, i) => {
      if (i === 0) return true;
      return (
        DEFAULT_PODCAST_ORDER.indexOf(rawValidOrder[i - 1]) < DEFAULT_PODCAST_ORDER.indexOf(id)
      );
    });
  const wasUnmodifiedDefaultOrder =
    !raw?.podcastOrderCustomized &&
    (rawValidOrder.length === 0 ||
      matchesRelativeDefaultOrder ||
      isSameIdOrder(rawValidOrder, LEGACY_DEFAULT_PODCAST_ORDER));
  const podcastOrder = wasUnmodifiedDefaultOrder ? [...DEFAULT_PODCAST_ORDER] : normalizedRawOrder;
  const podcastOrderCustomized = Boolean(
    raw?.podcastOrderCustomized ||
      (!wasUnmodifiedDefaultOrder &&
        Array.isArray(raw?.podcastOrder) &&
        !isSameIdOrder(podcastOrder, DEFAULT_PODCAST_ORDER))
  );
  const fetchRangeDays = clampPodcastFetchRangeDays(
    raw?.fetchRangeDays,
    DEFAULT_PODCAST_SETTINGS.fetchRangeDays
  );
  const rawFetch = typeof raw?.fetchCount === 'number' && Number.isFinite(raw.fetchCount)
    ? Math.round(raw.fetchCount)
    : DEFAULT_PODCAST_SETTINGS.fetchCount;
  const fetchCount = Math.max(1, Math.min(20, rawFetch));

  const rawRetain =
    typeof raw?.maxRetainCount === 'number' && Number.isFinite(raw.maxRetainCount)
      ? Math.round(raw.maxRetainCount)
      : DEFAULT_PODCAST_SETTINGS.maxRetainCount;
  // 0 means unlimited; otherwise enforce maxRetainCount >= fetchCount
  const maxRetainCount = rawRetain <= 0 ? 0 : Math.max(fetchCount, Math.min(100, rawRetain));

  const wifiOnlyAudio = Boolean(raw?.wifiOnlyAudio);
  const batchRefreshIds = Array.isArray(raw?.batchRefreshIds)
    ? Array.from(
        new Set(
          raw.batchRefreshIds
            .filter((s): s is string => typeof s === 'string')
            .map((s) => s.trim())
            .filter((id) => VALID_PODCAST_IDS.has(id) && subscribedIds.includes(id))
        )
      )
    : [];
  const autoClearCompleted =
    typeof raw?.autoClearCompleted === 'boolean'
      ? raw.autoClearCompleted
      : DEFAULT_PODCAST_SETTINGS.autoClearCompleted;
  const rawUpdatedAt =
    typeof raw?.updatedAt === 'number' && Number.isFinite(raw.updatedAt) && raw.updatedAt > 0
      ? Math.round(raw.updatedAt)
      : 0;
  const hasExistingCustomization =
    subscribedIds.length > 0 ||
    podcastOrderCustomized ||
    fetchRangeDays !== DEFAULT_PODCAST_SETTINGS.fetchRangeDays ||
    fetchCount !== DEFAULT_PODCAST_SETTINGS.fetchCount ||
    maxRetainCount !== DEFAULT_PODCAST_SETTINGS.maxRetainCount ||
    wifiOnlyAudio !== DEFAULT_PODCAST_SETTINGS.wifiOnlyAudio ||
    batchRefreshIds.length > 0 ||
    autoClearCompleted !== DEFAULT_PODCAST_SETTINGS.autoClearCompleted;

  return {
    subscribedIds,
    podcastOrder,
    podcastOrderCustomized,
    fetchRangeDays,
    fetchCount,
    maxRetainCount,
    wifiOnlyAudio,
    batchRefreshIds,
    autoClearCompleted,
    lastAutoCheckAt:
      typeof raw?.lastAutoCheckAt === 'number' && Number.isFinite(raw.lastAutoCheckAt)
        ? raw.lastAutoCheckAt
        : 0,
    lastAutoCheckDateKey:
      typeof raw?.lastAutoCheckDateKey === 'string' ? raw.lastAutoCheckDateKey : '',
    updatedAt: rawUpdatedAt || (hasExistingCustomization ? 1 : 0),
  };
}

export function loadPodcastSubscriptionSettings(): PodcastSubscriptionSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_PODCAST_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<PodcastSubscriptionSettings>;
    return normalizePodcastSettings(parsed);
  } catch {
    return { ...DEFAULT_PODCAST_SETTINGS };
  }
}

export function savePodcastSubscriptionSettings(settings: PodcastSubscriptionSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(normalizePodcastSettings(settings)));
  } catch {
    // ignore quota errors
  }
}

export function loadManagedPodcastEpisodes(): ManagedPodcastEpisodeMap {
  try {
    const raw = localStorage.getItem(MANAGED_MAP_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: ManagedPodcastEpisodeMap = {};
    for (const [docId, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (!val || typeof val !== 'object') continue;
      const r = val as Partial<ManagedPodcastEpisodeRecord>;
      if (typeof r.podcastId !== 'string' || typeof r.episodeGuid !== 'string') continue;
      out[docId] = {
        docId,
        podcastId: r.podcastId,
        folderName: typeof r.folderName === 'string' ? r.folderName : '',
        episodeGuid: r.episodeGuid,
        episodeTitle: typeof r.episodeTitle === 'string' ? r.episodeTitle : '',
        pubDateMs: typeof r.pubDateMs === 'number' && Number.isFinite(r.pubDateMs) ? r.pubDateMs : 0,
        audioUrl: typeof r.audioUrl === 'string' ? r.audioUrl : '',
        audioMimeType: typeof r.audioMimeType === 'string' ? r.audioMimeType : 'audio/mpeg',
        audioUri: typeof r.audioUri === 'string' ? r.audioUri : undefined,
        audioSourceType:
          r.audioSourceType === 'android-saf' || r.audioSourceType === 'web-idb'
            ? r.audioSourceType
            : undefined,
        audioDownloaded: Boolean(r.audioDownloaded),
        importedAt: typeof r.importedAt === 'number' && Number.isFinite(r.importedAt) ? r.importedAt : 0,
      };
    }
    return out;
  } catch {
    return {};
  }
}

export function saveManagedPodcastEpisodes(map: ManagedPodcastEpisodeMap): void {
  try {
    localStorage.setItem(MANAGED_MAP_KEY, JSON.stringify(map));
  } catch {
    // ignore quota errors
  }
}

export function loadSeenPodcastGuids(): Record<string, string[]> {
  try {
    const raw = localStorage.getItem(SEEN_GUIDS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, string[]> = {};
    for (const [podcastId, list] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      out[podcastId] = list
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .slice(0, MAX_SEEN_GUIDS_PER_PODCAST);
    }
    return out;
  } catch {
    return {};
  }
}

export function saveSeenPodcastGuids(map: Record<string, string[]>): void {
  try {
    const trimmed: Record<string, string[]> = {};
    for (const [podcastId, list] of Object.entries(map)) {
      trimmed[podcastId] = Array.from(new Set(list)).slice(0, MAX_SEEN_GUIDS_PER_PODCAST);
    }
    localStorage.setItem(SEEN_GUIDS_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore quota errors
  }
}

export function addSeenPodcastGuid(
  map: Record<string, string[]>,
  podcastId: string,
  guid: string
): Record<string, string[]> {
  if (!podcastId || !guid) return map;
  const prev = map[podcastId] || [];
  const nextList = [guid, ...prev.filter((g) => g !== guid)].slice(0, MAX_SEEN_GUIDS_PER_PODCAST);
  return {
    ...map,
    [podcastId]: nextList,
  };
}

export function loadLatestPodcastPubDateMap(): Record<string, number> {
  try {
    const raw = localStorage.getItem(LATEST_PUB_DATE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, number> = {};
    for (const [podcastId, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
        out[podcastId] = val;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveLatestPodcastPubDateMap(map: Record<string, number>): void {
  try {
    localStorage.setItem(LATEST_PUB_DATE_KEY, JSON.stringify(map));
  } catch {
    // ignore quota errors
  }
}

export function loadPendingPodcastTranscripts(): PendingPodcastTranscriptMap {
  try {
    const raw = localStorage.getItem(PENDING_TRANSCRIPTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: PendingPodcastTranscriptMap = {};
    for (const [podcastId, entries] of Object.entries(parsed as Record<string, unknown>)) {
      if (!entries || typeof entries !== 'object') continue;
      const valid: Record<string, number> = {};
      for (const [guid, firstMissedAt] of Object.entries(entries as Record<string, unknown>)) {
        if (
          guid.trim().length > 0 &&
          typeof firstMissedAt === 'number' &&
          Number.isFinite(firstMissedAt) &&
          firstMissedAt > 0
        ) {
          valid[guid] = firstMissedAt;
        }
      }
      if (Object.keys(valid).length > 0) {
        out[podcastId] = valid;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function savePendingPodcastTranscripts(map: PendingPodcastTranscriptMap): void {
  try {
    const cleaned: PendingPodcastTranscriptMap = {};
    for (const [podcastId, entries] of Object.entries(map)) {
      if (!entries) continue;
      const sorted = Object.entries(entries)
        .filter(([guid, ts]) => guid.trim().length > 0 && Number.isFinite(ts) && ts > 0)
        .sort((a, b) => b[1] - a[1])
        .slice(0, MAX_PENDING_PER_PODCAST);
      if (sorted.length > 0) {
        cleaned[podcastId] = Object.fromEntries(sorted);
      }
    }
    localStorage.setItem(PENDING_TRANSCRIPTS_KEY, JSON.stringify(cleaned));
  } catch {
    // ignore quota errors
  }
}

export function upsertPendingPodcastTranscript(
  map: PendingPodcastTranscriptMap,
  podcastId: string,
  guid: string,
  now = Date.now()
): PendingPodcastTranscriptMap {
  if (!podcastId || !guid) return map;
  const prevPodcast = map[podcastId] || {};
  // Preserve original firstMissedAt timestamp so the 7-day TTL does not reset on every retry
  if (typeof prevPodcast[guid] === 'number' && prevPodcast[guid] > 0) {
    return map;
  }
  const mergedEntries = Object.entries({ ...prevPodcast, [guid]: now })
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_PENDING_PER_PODCAST);
  return {
    ...map,
    [podcastId]: Object.fromEntries(mergedEntries),
  };
}

export function removePendingPodcastTranscript(
  map: PendingPodcastTranscriptMap,
  podcastId: string,
  guid: string
): PendingPodcastTranscriptMap {
  if (!podcastId || !guid) return map;
  const prevPodcast = map[podcastId];
  if (!prevPodcast || !(guid in prevPodcast)) return map;
  const nextPodcast = { ...prevPodcast };
  delete nextPodcast[guid];
  const nextMap = { ...map };
  if (Object.keys(nextPodcast).length === 0) {
    delete nextMap[podcastId];
  } else {
    nextMap[podcastId] = nextPodcast;
  }
  return nextMap;
}

export function pruneExpiredPendingPodcastTranscripts(
  map: PendingPodcastTranscriptMap,
  now = Date.now()
): {
  nextMap: PendingPodcastTranscriptMap;
  expiredByPodcast: Record<string, string[]>;
  changed: boolean;
} {
  const nextMap: PendingPodcastTranscriptMap = {};
  const expiredByPodcast: Record<string, string[]> = {};
  let changed = false;

  for (const [podcastId, entries] of Object.entries(map)) {
    const kept: Record<string, number> = {};
    const expired: string[] = [];
    for (const [guid, firstMissedAt] of Object.entries(entries || {})) {
      if (!Number.isFinite(firstMissedAt) || firstMissedAt <= 0 || now - firstMissedAt > PENDING_TRANSCRIPT_TTL_MS) {
        expired.push(guid);
        changed = true;
      } else {
        kept[guid] = firstMissedAt;
      }
    }
    if (Object.keys(kept).length > 0) {
      nextMap[podcastId] = kept;
    } else if (Object.keys(entries || {}).length > 0) {
      changed = true;
    }
    if (expired.length > 0) {
      expiredByPodcast[podcastId] = expired;
    }
  }

  return { nextMap, expiredByPodcast, changed };
}

/**
 * Determines whether a managed podcast doc is protected from automatic pruning:
 * - Currently opened/reading doc
 * - Has active bookmarks / reading notes
 */
export function isPodcastDocProtectedFromRetention(
  doc: ArticleDoc,
  activeDocId: string | null
): boolean {
  if (!doc) return true;
  if (activeDocId && doc.id === activeDocId) return true;
  if (Array.isArray(doc.notes) && doc.notes.some((n) => !n.deleted)) return true;
  return false;
}
