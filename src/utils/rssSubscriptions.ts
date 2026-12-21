import { ArticleDoc } from '../types';
import { CURATED_RSS_FEEDS, RssFeedLang, RssFeedSource } from './rssCatalog';

export const RSS_MAX_FETCH_PER_SYNC = 10; // Default per-sync fetch cap when retain >= 10 or unlimited
export const RSS_EMPTY_FOLDER_FALLBACK_COUNT = 3; // Fallback when first subscribing to low-frequency feeds
export const RSS_MAX_FETCH_OPTIONS = [1, 3, 5, 10] as const;
export const RSS_MAX_RETAIN_OPTIONS = [3, 6, 10, 20, 0] as const; // 0 = 不限
export const RSS_FETCH_RANGE_DAYS_OPTIONS = [3, 7, 30, 0] as const; // 0 = 不限

const DEFAULT_RSS_ORDER = CURATED_RSS_FEEDS.map((f) => f.id);
const CURATED_RSS_ID_SET = new Set(DEFAULT_RSS_ORDER);

export interface CustomRssFeed {
  id: string;
  lang: RssFeedLang;
  name: string;
  feedUrl: string;
  addedAt: number;
}

export interface RssSubscriptionSettings {
  subscribedIds: string[];
  feedOrder: string[];
  customFeeds: CustomRssFeed[];
  maxRetainCount: number; // legacy mirror of maxRetainCountZh (default 3, 0 = unlimited)
  maxRetainCountZh: number; // default 3, 0 = unlimited
  maxRetainCountEn: number; // default 3, 0 = unlimited
  fetchRangeDaysZh: number; // default 3, 0 = unlimited
  fetchRangeDaysEn: number; // default 3, 0 = unlimited
  fetchCountZh: number; // default 3, constrained <= maxRetainCountZh (when > 0)
  fetchCountEn: number; // default 3, constrained <= maxRetainCountEn (when > 0)
  showBatchRefreshZh: boolean; // default true
  showBatchRefreshEn: boolean; // default true
  autoClearCompletedZh: boolean; // default true
  autoClearCompletedEn: boolean; // default true
  autoConvertSimplified: boolean; // default true
  lastAutoCheckAt: number;
  lastAutoCheckDateKey: string;
  updatedAt: number;
}

export interface ManagedRssArticleRecord {
  docId: string;
  feedId: string;
  folderName: string;
  articleGuid: string;
  articleTitle: string;
  pubDateMs: number;
  importedAt: number;
}

export type ManagedRssArticleMap = Record<string, ManagedRssArticleRecord>;

const SETTINGS_KEY = 'feiread_rss_subscriptions_v1';
const MANAGED_MAP_KEY = 'feiread_rss_managed_articles_v1';
const SEEN_GUIDS_KEY = 'feiread_rss_seen_guids_v1';
const MAX_SEEN_GUIDS_PER_FEED = 300;

export const DEFAULT_RSS_SETTINGS: RssSubscriptionSettings = {
  subscribedIds: [],
  feedOrder: [...DEFAULT_RSS_ORDER],
  customFeeds: [],
  maxRetainCount: 3,
  maxRetainCountZh: 3,
  maxRetainCountEn: 3,
  fetchRangeDaysZh: 3,
  fetchRangeDaysEn: 3,
  fetchCountZh: 3,
  fetchCountEn: 3,
  showBatchRefreshZh: true,
  showBatchRefreshEn: true,
  autoClearCompletedZh: true,
  autoClearCompletedEn: true,
  autoConvertSimplified: true,
  lastAutoCheckAt: 0,
  lastAutoCheckDateKey: '',
  updatedAt: 0,
};

export function toCustomRssFeedSource(custom: CustomRssFeed): RssFeedSource {
  let host = '';
  try {
    host = new URL(custom.feedUrl).hostname.replace(/^www\./, '');
  } catch {
    host = custom.feedUrl;
  }
  return {
    id: custom.id,
    lang: custom.lang === 'en' ? 'en' : 'zh',
    name: custom.name,
    subtitle: host || '自定义 RSS 订阅源',
    frequencyHint: '自定义',
    feedUrl: custom.feedUrl,
    strategy: 'generic',
    isCustom: true,
  };
}

export function getAllRssFeeds(customFeeds: CustomRssFeed[] | undefined): RssFeedSource[] {
  const customList = Array.isArray(customFeeds) ? customFeeds.map(toCustomRssFeedSource) : [];
  return [...CURATED_RSS_FEEDS, ...customList];
}

export function getRssFeedById(
  id: string,
  customFeeds: CustomRssFeed[] | undefined
): RssFeedSource | undefined {
  const curated = CURATED_RSS_FEEDS.find((f) => f.id === id);
  if (curated) return curated;
  const custom = (customFeeds || []).find((f) => f.id === id);
  return custom ? toCustomRssFeedSource(custom) : undefined;
}

export function normalizeCustomFeeds(raw: unknown): CustomRssFeed[] {
  if (!Array.isArray(raw)) return [];
  const seenIds = new Set<string>();
  const seenUrls = new Set<string>();
  const out: CustomRssFeed[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Partial<CustomRssFeed>;
    const id = typeof r.id === 'string' ? r.id.trim() : '';
    const name = typeof r.name === 'string' ? r.name.trim() : '';
    const feedUrl = typeof r.feedUrl === 'string' ? r.feedUrl.trim() : '';
    if (!id || !name || !/^https?:\/\/\S+/i.test(feedUrl)) continue;
    if (CURATED_RSS_ID_SET.has(id) || seenIds.has(id) || seenUrls.has(feedUrl.toLowerCase())) {
      continue;
    }
    seenIds.add(id);
    seenUrls.add(feedUrl.toLowerCase());
    out.push({
      id,
      lang: r.lang === 'en' ? 'en' : 'zh',
      name: name.slice(0, 48),
      feedUrl,
      addedAt: typeof r.addedAt === 'number' && Number.isFinite(r.addedAt) ? r.addedAt : Date.now(),
    });
  }
  return out;
}

export function normalizeRssOrder(rawOrder: unknown, customFeeds: CustomRssFeed[]): string[] {
  const validIds = new Set([...DEFAULT_RSS_ORDER, ...customFeeds.map((c) => c.id)]);
  const seen = new Set<string>();
  const out: string[] = [];
  if (Array.isArray(rawOrder)) {
    for (const item of rawOrder) {
      if (typeof item !== 'string') continue;
      const id = item.trim();
      if (validIds.has(id) && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  }
  for (const id of DEFAULT_RSS_ORDER) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  for (const c of customFeeds) {
    if (!seen.has(c.id)) {
      seen.add(c.id);
      out.push(c.id);
    }
  }
  return out;
}

export function getOrderedRssFeeds(
  settings: Pick<RssSubscriptionSettings, 'feedOrder' | 'customFeeds'>,
  lang?: RssFeedLang
): RssFeedSource[] {
  const all = getAllRssFeeds(settings.customFeeds);
  const byId = new Map<string, RssFeedSource>(all.map((f) => [f.id, f]));
  const normalizedOrder = normalizeRssOrder(settings.feedOrder, settings.customFeeds || []);
  const out: RssFeedSource[] = [];
  for (const id of normalizedOrder) {
    const f = byId.get(id);
    if (f && (!lang || f.lang === lang)) out.push(f);
  }
  return out;
}

export function clampRssMaxRetainCount(rawValue: unknown, fallback: number): number {
  const rounded =
    typeof rawValue === 'number' && Number.isFinite(rawValue) ? Math.round(rawValue) : fallback;
  return rounded <= 0 ? 0 : Math.max(3, Math.min(100, rounded));
}

export function getRssMaxRetainCount(
  settings: Pick<RssSubscriptionSettings, 'maxRetainCount' | 'maxRetainCountZh' | 'maxRetainCountEn'>,
  lang: RssFeedLang
): number {
  const raw = lang === 'en' ? settings.maxRetainCountEn : settings.maxRetainCountZh;
  return clampRssMaxRetainCount(
    typeof raw === 'number' && Number.isFinite(raw) ? raw : settings.maxRetainCount,
    DEFAULT_RSS_SETTINGS.maxRetainCount
  );
}

export function clampRssFetchRangeDays(rawValue: unknown, fallback: number): number {
  const rounded =
    typeof rawValue === 'number' && Number.isFinite(rawValue) ? Math.round(rawValue) : fallback;
  if (rounded <= 0) return 0;
  return Math.max(1, Math.min(365, rounded));
}

export function getRssFetchRangeDays(
  settings: Pick<RssSubscriptionSettings, 'fetchRangeDaysZh' | 'fetchRangeDaysEn'>,
  lang: RssFeedLang
): number {
  const raw = lang === 'en' ? settings.fetchRangeDaysEn : settings.fetchRangeDaysZh;
  return clampRssFetchRangeDays(raw, DEFAULT_RSS_SETTINGS.fetchRangeDaysZh);
}

export function clampRssFetchCount(
  rawValue: unknown,
  maxRetainCount: number,
  fallback: number
): number {
  const rounded =
    typeof rawValue === 'number' && Number.isFinite(rawValue) ? Math.round(rawValue) : fallback;
  const bounded = Math.max(1, Math.min(10, rounded));
  return maxRetainCount > 0 ? Math.min(bounded, maxRetainCount) : bounded;
}

export function getRssFetchCount(
  settings: Pick<
    RssSubscriptionSettings,
    'maxRetainCount' | 'maxRetainCountZh' | 'maxRetainCountEn' | 'fetchCountZh' | 'fetchCountEn'
  >,
  lang: RssFeedLang
): number {
  const maxRetain = getRssMaxRetainCount(settings, lang);
  const fallback =
    maxRetain > 0 ? Math.min(RSS_MAX_FETCH_PER_SYNC, maxRetain) : RSS_MAX_FETCH_PER_SYNC;
  const raw = lang === 'en' ? settings.fetchCountEn : settings.fetchCountZh;
  return clampRssFetchCount(raw, maxRetain, fallback);
}

export function normalizeRssSettings(
  raw: Partial<RssSubscriptionSettings> | null | undefined
): RssSubscriptionSettings {
  const customFeeds = normalizeCustomFeeds(raw?.customFeeds);
  const validIds = new Set([...DEFAULT_RSS_ORDER, ...customFeeds.map((c) => c.id)]);

  const subscribedIds = Array.isArray(raw?.subscribedIds)
    ? Array.from(
        new Set(
          raw.subscribedIds
            .filter((s): s is string => typeof s === 'string')
            .map((s) => s.trim())
            .filter((id) => validIds.has(id))
        )
      )
    : [];

  const feedOrder = normalizeRssOrder(raw?.feedOrder, customFeeds);

  const legacyRetain = clampRssMaxRetainCount(
    raw?.maxRetainCount,
    DEFAULT_RSS_SETTINGS.maxRetainCount
  );
  const maxRetainCountZh =
    typeof raw?.maxRetainCountZh === 'number' && Number.isFinite(raw.maxRetainCountZh)
      ? clampRssMaxRetainCount(raw.maxRetainCountZh, legacyRetain)
      : legacyRetain;
  const maxRetainCountEn =
    typeof raw?.maxRetainCountEn === 'number' && Number.isFinite(raw.maxRetainCountEn)
      ? clampRssMaxRetainCount(raw.maxRetainCountEn, legacyRetain)
      : legacyRetain;

  const fetchRangeDaysZh = clampRssFetchRangeDays(
    raw?.fetchRangeDaysZh,
    DEFAULT_RSS_SETTINGS.fetchRangeDaysZh
  );
  const fetchRangeDaysEn = clampRssFetchRangeDays(
    raw?.fetchRangeDaysEn,
    DEFAULT_RSS_SETTINGS.fetchRangeDaysEn
  );

  const defaultFetchZh =
    maxRetainCountZh > 0
      ? Math.min(RSS_MAX_FETCH_PER_SYNC, maxRetainCountZh)
      : RSS_MAX_FETCH_PER_SYNC;
  const defaultFetchEn =
    maxRetainCountEn > 0
      ? Math.min(RSS_MAX_FETCH_PER_SYNC, maxRetainCountEn)
      : RSS_MAX_FETCH_PER_SYNC;
  const fetchCountZh = clampRssFetchCount(raw?.fetchCountZh, maxRetainCountZh, defaultFetchZh);
  const fetchCountEn = clampRssFetchCount(raw?.fetchCountEn, maxRetainCountEn, defaultFetchEn);

  const showBatchRefreshZh =
    typeof raw?.showBatchRefreshZh === 'boolean'
      ? raw.showBatchRefreshZh
      : DEFAULT_RSS_SETTINGS.showBatchRefreshZh;
  const showBatchRefreshEn =
    typeof raw?.showBatchRefreshEn === 'boolean'
      ? raw.showBatchRefreshEn
      : DEFAULT_RSS_SETTINGS.showBatchRefreshEn;
  const autoClearCompletedZh =
    typeof raw?.autoClearCompletedZh === 'boolean'
      ? raw.autoClearCompletedZh
      : DEFAULT_RSS_SETTINGS.autoClearCompletedZh;
  const autoClearCompletedEn =
    typeof raw?.autoClearCompletedEn === 'boolean'
      ? raw.autoClearCompletedEn
      : DEFAULT_RSS_SETTINGS.autoClearCompletedEn;

  const autoConvertSimplified =
    typeof raw?.autoConvertSimplified === 'boolean'
      ? raw.autoConvertSimplified
      : DEFAULT_RSS_SETTINGS.autoConvertSimplified;

  const rawUpdatedAt =
    typeof raw?.updatedAt === 'number' && Number.isFinite(raw.updatedAt) && raw.updatedAt > 0
      ? Math.round(raw.updatedAt)
      : 0;
  const hasExistingCustomization =
    customFeeds.length > 0 ||
    subscribedIds.length > 0 ||
    maxRetainCountZh !== DEFAULT_RSS_SETTINGS.maxRetainCountZh ||
    maxRetainCountEn !== DEFAULT_RSS_SETTINGS.maxRetainCountEn ||
    fetchRangeDaysZh !== DEFAULT_RSS_SETTINGS.fetchRangeDaysZh ||
    fetchRangeDaysEn !== DEFAULT_RSS_SETTINGS.fetchRangeDaysEn ||
    fetchCountZh !== DEFAULT_RSS_SETTINGS.fetchCountZh ||
    fetchCountEn !== DEFAULT_RSS_SETTINGS.fetchCountEn ||
    showBatchRefreshZh !== DEFAULT_RSS_SETTINGS.showBatchRefreshZh ||
    showBatchRefreshEn !== DEFAULT_RSS_SETTINGS.showBatchRefreshEn ||
    autoClearCompletedZh !== DEFAULT_RSS_SETTINGS.autoClearCompletedZh ||
    autoClearCompletedEn !== DEFAULT_RSS_SETTINGS.autoClearCompletedEn ||
    autoConvertSimplified !== DEFAULT_RSS_SETTINGS.autoConvertSimplified;
  const fallbackUpdatedAt = hasExistingCustomization
    ? Math.max(1, ...customFeeds.map((c) => c.addedAt || 1))
    : 0;

  return {
    subscribedIds,
    feedOrder,
    customFeeds,
    maxRetainCount: maxRetainCountZh,
    maxRetainCountZh,
    maxRetainCountEn,
    fetchRangeDaysZh,
    fetchRangeDaysEn,
    fetchCountZh,
    fetchCountEn,
    showBatchRefreshZh,
    showBatchRefreshEn,
    autoClearCompletedZh,
    autoClearCompletedEn,
    autoConvertSimplified,
    lastAutoCheckAt:
      typeof raw?.lastAutoCheckAt === 'number' && Number.isFinite(raw.lastAutoCheckAt)
        ? raw.lastAutoCheckAt
        : 0,
    lastAutoCheckDateKey:
      typeof raw?.lastAutoCheckDateKey === 'string' ? raw.lastAutoCheckDateKey : '',
    updatedAt: rawUpdatedAt || fallbackUpdatedAt,
  };
}

export function loadRssSubscriptionSettings(): RssSubscriptionSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_RSS_SETTINGS };
    return normalizeRssSettings(JSON.parse(raw) as Partial<RssSubscriptionSettings>);
  } catch {
    return { ...DEFAULT_RSS_SETTINGS };
  }
}

export function saveRssSubscriptionSettings(settings: RssSubscriptionSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(normalizeRssSettings(settings)));
  } catch {
    // ignore quota errors
  }
}

export function loadManagedRssArticles(): ManagedRssArticleMap {
  try {
    const raw = localStorage.getItem(MANAGED_MAP_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: ManagedRssArticleMap = {};
    for (const [docId, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (!val || typeof val !== 'object') continue;
      const r = val as Partial<ManagedRssArticleRecord>;
      if (typeof r.feedId !== 'string' || typeof r.articleGuid !== 'string') continue;
      out[docId] = {
        docId,
        feedId: r.feedId,
        folderName: typeof r.folderName === 'string' ? r.folderName : '',
        articleGuid: r.articleGuid,
        articleTitle: typeof r.articleTitle === 'string' ? r.articleTitle : '',
        pubDateMs: typeof r.pubDateMs === 'number' && Number.isFinite(r.pubDateMs) ? r.pubDateMs : 0,
        importedAt: typeof r.importedAt === 'number' && Number.isFinite(r.importedAt) ? r.importedAt : 0,
      };
    }
    return out;
  } catch {
    return {};
  }
}

export function saveManagedRssArticles(map: ManagedRssArticleMap): void {
  try {
    localStorage.setItem(MANAGED_MAP_KEY, JSON.stringify(map));
  } catch {
    // ignore quota errors
  }
}

export function loadSeenRssGuids(): Record<string, string[]> {
  try {
    const raw = localStorage.getItem(SEEN_GUIDS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, string[]> = {};
    for (const [feedId, list] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      out[feedId] = list
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .slice(0, MAX_SEEN_GUIDS_PER_FEED);
    }
    return out;
  } catch {
    return {};
  }
}

export function saveSeenRssGuids(map: Record<string, string[]>): void {
  try {
    const trimmed: Record<string, string[]> = {};
    for (const [feedId, list] of Object.entries(map)) {
      trimmed[feedId] = Array.from(new Set(list)).slice(0, MAX_SEEN_GUIDS_PER_FEED);
    }
    localStorage.setItem(SEEN_GUIDS_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore quota errors
  }
}

export function addSeenRssGuid(
  map: Record<string, string[]>,
  feedId: string,
  guid: string
): Record<string, string[]> {
  if (!feedId || !guid) return map;
  const prev = map[feedId] || [];
  const nextList = [guid, ...prev.filter((g) => g !== guid)].slice(0, MAX_SEEN_GUIDS_PER_FEED);
  return {
    ...map,
    [feedId]: nextList,
  };
}

export function isRssDocProtectedFromRetention(
  doc: ArticleDoc,
  activeDocId: string | null
): boolean {
  if (!doc) return true;
  if (activeDocId && doc.id === activeDocId) return true;
  if (Array.isArray(doc.notes) && doc.notes.some((n) => !n.deleted)) return true;
  return false;
}
