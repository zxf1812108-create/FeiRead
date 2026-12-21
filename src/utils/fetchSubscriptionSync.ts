import {
  SyncedFetchSubscriptions,
  SyncedPodcastSubscriptions,
  SyncedRssSubscriptions,
} from '../types';
import {
  normalizePodcastSettings,
  PodcastSubscriptionSettings,
} from './podcastSubscriptions';
import { normalizeRssSettings, RssSubscriptionSettings } from './rssSubscriptions';

export function normalizeSyncedRssSubscriptions(
  raw: Partial<SyncedRssSubscriptions> | null | undefined
): SyncedRssSubscriptions | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const normalized = normalizeRssSettings({
    subscribedIds: raw.subscribedIds,
    feedOrder: raw.feedOrder,
    customFeeds: raw.customFeeds,
    maxRetainCount: raw.maxRetainCount,
    maxRetainCountZh: raw.maxRetainCountZh,
    maxRetainCountEn: raw.maxRetainCountEn,
    fetchRangeDaysZh: raw.fetchRangeDaysZh,
    fetchRangeDaysEn: raw.fetchRangeDaysEn,
    fetchCountZh: raw.fetchCountZh,
    fetchCountEn: raw.fetchCountEn,
    showBatchRefreshZh: raw.showBatchRefreshZh,
    showBatchRefreshEn: raw.showBatchRefreshEn,
    autoClearCompletedZh: raw.autoClearCompletedZh,
    autoClearCompletedEn: raw.autoClearCompletedEn,
    autoConvertSimplified: raw.autoConvertSimplified,
    updatedAt: raw.updatedAt,
  });
  return {
    subscribedIds: normalized.subscribedIds,
    feedOrder: normalized.feedOrder,
    customFeeds: normalized.customFeeds,
    maxRetainCount: normalized.maxRetainCount,
    maxRetainCountZh: normalized.maxRetainCountZh,
    maxRetainCountEn: normalized.maxRetainCountEn,
    fetchRangeDaysZh: normalized.fetchRangeDaysZh,
    fetchRangeDaysEn: normalized.fetchRangeDaysEn,
    fetchCountZh: normalized.fetchCountZh,
    fetchCountEn: normalized.fetchCountEn,
    showBatchRefreshZh: normalized.showBatchRefreshZh,
    showBatchRefreshEn: normalized.showBatchRefreshEn,
    autoClearCompletedZh: normalized.autoClearCompletedZh,
    autoClearCompletedEn: normalized.autoClearCompletedEn,
    autoConvertSimplified: normalized.autoConvertSimplified,
    updatedAt: normalized.updatedAt,
  };
}

export function normalizeSyncedPodcastSubscriptions(
  raw: Partial<SyncedPodcastSubscriptions> | null | undefined
): SyncedPodcastSubscriptions | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const normalized = normalizePodcastSettings({
    subscribedIds: raw.subscribedIds,
    podcastOrder: raw.podcastOrder,
    podcastOrderCustomized: raw.podcastOrderCustomized,
    fetchCount: raw.fetchCount,
    maxRetainCount: raw.maxRetainCount,
    wifiOnlyAudio: raw.wifiOnlyAudio,
    showBatchRefresh: raw.showBatchRefresh,
    autoClearCompleted: raw.autoClearCompleted,
    updatedAt: raw.updatedAt,
  });
  return {
    subscribedIds: normalized.subscribedIds,
    podcastOrder: normalized.podcastOrder,
    podcastOrderCustomized: normalized.podcastOrderCustomized,
    fetchCount: normalized.fetchCount,
    maxRetainCount: normalized.maxRetainCount,
    wifiOnlyAudio: normalized.wifiOnlyAudio,
    showBatchRefresh: normalized.showBatchRefresh,
    autoClearCompleted: normalized.autoClearCompleted,
    updatedAt: normalized.updatedAt,
  };
}

export function extractSyncedFetchSubscriptions(
  rss: RssSubscriptionSettings,
  podcast: PodcastSubscriptionSettings
): SyncedFetchSubscriptions {
  return {
    rss: normalizeSyncedRssSubscriptions(rss),
    podcast: normalizeSyncedPodcastSubscriptions(podcast),
  };
}

export function mergeSyncedFetchSubscriptions(
  localRaw: SyncedFetchSubscriptions | undefined,
  remoteRaw: SyncedFetchSubscriptions | undefined
): {
  merged: SyncedFetchSubscriptions;
  pulledRss: boolean;
  pulledPodcast: boolean;
  needPush: boolean;
} {
  const localRss = normalizeSyncedRssSubscriptions(localRaw?.rss);
  const remoteRss = normalizeSyncedRssSubscriptions(remoteRaw?.rss);
  const localPod = normalizeSyncedPodcastSubscriptions(localRaw?.podcast);
  const remotePod = normalizeSyncedPodcastSubscriptions(remoteRaw?.podcast);

  let mergedRss = localRss ?? remoteRss;
  let pulledRss = false;
  let needPush = false;

  const localRssTs = localRss?.updatedAt || 0;
  const remoteRssTs = remoteRss?.updatedAt || 0;
  if (remoteRss && remoteRssTs > localRssTs) {
    mergedRss = remoteRss;
    pulledRss = true;
  } else if (localRss && localRssTs > remoteRssTs) {
    mergedRss = localRss;
    needPush = true;
  }

  let mergedPod = localPod ?? remotePod;
  let pulledPodcast = false;

  const localPodTs = localPod?.updatedAt || 0;
  const remotePodTs = remotePod?.updatedAt || 0;
  if (remotePod && remotePodTs > localPodTs) {
    mergedPod = remotePod;
    pulledPodcast = true;
  } else if (localPod && localPodTs > remotePodTs) {
    mergedPod = localPod;
    needPush = true;
  }

  return {
    merged: {
      ...(mergedRss ? { rss: mergedRss } : {}),
      ...(mergedPod ? { podcast: mergedPod } : {}),
    },
    pulledRss,
    pulledPodcast,
    needPush,
  };
}

export function fetchSubscriptionsFingerprint(subs?: SyncedFetchSubscriptions): string {
  if (!subs) return '';
  const rss = normalizeSyncedRssSubscriptions(subs.rss);
  const pod = normalizeSyncedPodcastSubscriptions(subs.podcast);
  const rssSig =
    rss && rss.updatedAt > 0
      ? [
          rss.updatedAt,
          rss.subscribedIds.join(','),
          rss.feedOrder.join(','),
          rss.maxRetainCount,
          rss.maxRetainCountZh ?? rss.maxRetainCount,
          rss.maxRetainCountEn ?? rss.maxRetainCount,
          rss.fetchRangeDaysZh ?? 3,
          rss.fetchRangeDaysEn ?? 3,
          rss.fetchCountZh ?? 3,
          rss.fetchCountEn ?? 3,
          rss.showBatchRefreshZh === false ? 0 : 1,
          rss.showBatchRefreshEn === false ? 0 : 1,
          rss.autoClearCompletedZh === false ? 0 : 1,
          rss.autoClearCompletedEn === false ? 0 : 1,
          rss.autoConvertSimplified ? 1 : 0,
          rss.customFeeds
            .map((c) => `${c.id}:${c.lang}:${c.name}:${c.feedUrl}:${c.addedAt}`)
            .sort()
            .join('|'),
        ].join('#')
      : '';
  const podSig =
    pod && pod.updatedAt > 0
      ? [
          pod.updatedAt,
          pod.subscribedIds.join(','),
          pod.podcastOrder.join(','),
          pod.podcastOrderCustomized ? 1 : 0,
          pod.fetchCount,
          pod.maxRetainCount,
          pod.wifiOnlyAudio ? 1 : 0,
          pod.showBatchRefresh ? 1 : 0,
          pod.autoClearCompleted === false ? 0 : 1,
        ].join('#')
      : '';
  return `R:${rssSig}|P:${podSig}`;
}
