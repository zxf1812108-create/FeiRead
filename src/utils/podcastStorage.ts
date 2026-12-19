import { DocAudioBinding } from './audioAlignment';
import { NativeRssEpisodeItem } from './audioPlayer';
import { DAILY_FOLDER_NAME } from './inbox';

export const DEFAULT_THE_DAILY_RSS_URL = 'https://feeds.simplecast.com/54nAGcIl';
export const DEFAULT_THE_DAILY_FOLDER_NAME = DAILY_FOLDER_NAME;

const DAILY_MANAGED_AUDIO_KEY = 'feiread_daily_managed_audio_v1';

export interface DailyManagedAudioRecord {
  docId: string;
  docTitle: string;
  audioUri: string;
  fileName: string;
  episodeGuid: string;
  episodeTitle: string;
  matchedAt: number;
}

export type DailyManagedAudioMap = Record<string, DailyManagedAudioRecord>;

export function loadDailyManagedAudioMap(): DailyManagedAudioMap {
  try {
    const raw = localStorage.getItem(DAILY_MANAGED_AUDIO_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: DailyManagedAudioMap = {};
    for (const [docId, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (
        val &&
        typeof val === 'object' &&
        typeof (val as DailyManagedAudioRecord).audioUri === 'string' &&
        (val as DailyManagedAudioRecord).audioUri.trim()
      ) {
        const rec = val as DailyManagedAudioRecord;
        out[docId] = {
          docId,
          docTitle: typeof rec.docTitle === 'string' ? rec.docTitle : '',
          audioUri: rec.audioUri.trim(),
          fileName: typeof rec.fileName === 'string' ? rec.fileName : '',
          episodeGuid: typeof rec.episodeGuid === 'string' ? rec.episodeGuid : '',
          episodeTitle: typeof rec.episodeTitle === 'string' ? rec.episodeTitle : '',
          matchedAt: typeof rec.matchedAt === 'number' ? rec.matchedAt : 0,
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveDailyManagedAudioMap(map: DailyManagedAudioMap): void {
  try {
    localStorage.setItem(DAILY_MANAGED_AUDIO_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export interface ParsedDailyDocTitle {
  dateIso: string; // YYYY-MM-DD or ''
  dateUtcMs: number; // UTC midnight epoch ms or 0
  cleanTitle: string;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 2016 || year > 2099 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

/**
 * Parse The Daily transcript title formats:
 * - `YYMMDD-Title` (primary, e.g. `261204-The End of the Cybertruck, a Culture War on Wheels`)
 * - `YYYYMMDD-Title` / `YYYY-MM-DD-Title` / `YYYY-MM-DD Title` / `YYMMDD Title`
 */
export function parseDailyDocTitle(rawTitle: string): ParsedDailyDocTitle {
  const trimmed = (rawTitle || '').trim();
  if (!trimmed) {
    return { dateIso: '', dateUtcMs: 0, cleanTitle: '' };
  }

  // 1. YYYY-MM-DD[-_ ]Title or YYYY.MM.DD[-_ ]Title
  const isoPrefix = trimmed.match(/^(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})(?:[\s\-_–—]+(.*))?$/);
  if (isoPrefix) {
    const year = Number(isoPrefix[1]);
    const month = Number(isoPrefix[2]);
    const day = Number(isoPrefix[3]);
    if (isValidCalendarDate(year, month, day)) {
      const mm = String(month).padStart(2, '0');
      const dd = String(day).padStart(2, '0');
      return {
        dateIso: `${year}-${mm}-${dd}`,
        dateUtcMs: Date.UTC(year, month - 1, day),
        cleanTitle: (isoPrefix[4] || '').trim(),
      };
    }
  }

  // 2. YYYYMMDD[-_ ]Title
  const compact8 = trimmed.match(/^(20\d{2})(\d{2})(\d{2})(?:[\s\-_–—]+(.*))?$/);
  if (compact8) {
    const year = Number(compact8[1]);
    const month = Number(compact8[2]);
    const day = Number(compact8[3]);
    if (isValidCalendarDate(year, month, day)) {
      const mm = String(month).padStart(2, '0');
      const dd = String(day).padStart(2, '0');
      return {
        dateIso: `${year}-${mm}-${dd}`,
        dateUtcMs: Date.UTC(year, month - 1, day),
        cleanTitle: (compact8[4] || '').trim(),
      };
    }
  }

  // 3. YYMMDD[-_ ]Title (primary user format: 261204-The End of the Cybertruck...)
  const compact6 = trimmed.match(/^(\d{2})(\d{2})(\d{2})(?:[\s\-_–—]+(.*))?$/);
  if (compact6) {
    const year = 2000 + Number(compact6[1]);
    const month = Number(compact6[2]);
    const day = Number(compact6[3]);
    if (isValidCalendarDate(year, month, day)) {
      const mm = String(month).padStart(2, '0');
      const dd = String(day).padStart(2, '0');
      return {
        dateIso: `${year}-${mm}-${dd}`,
        dateUtcMs: Date.UTC(year, month - 1, day),
        cleanTitle: (compact6[4] || '').trim(),
      };
    }
  }

  return { dateIso: '', dateUtcMs: 0, cleanTitle: trimmed };
}

export function buildDailyAudioFileName(docTitle: string, mimeType = 'audio/mpeg'): string {
  const base = (docTitle || 'the_daily_episode')
    .replace(/[\\/:*?"<>|\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 110)
    .trim();
  const lm = (mimeType || '').toLowerCase();
  let ext = '.mp3';
  if (lm.includes('mp4') || lm.includes('m4a')) ext = '.m4a';
  else if (lm.includes('ogg')) ext = '.ogg';
  else if (lm.includes('aac')) ext = '.aac';
  return `${base || 'the_daily_episode'}${ext}`;
}

export function createAudioBindingFromDownload(
  docId: string,
  download: {
    uri: string;
    fileName: string;
    mimeType?: string;
    fileSize?: number;
    durationSec?: number;
  }
): DocAudioBinding {
  const now = Date.now();
  return {
    docId,
    sourceType: 'android-saf',
    uri: download.uri,
    fileName: download.fileName,
    mimeType: download.mimeType || 'audio/mpeg',
    fileSize: download.fileSize || 0,
    durationSec: download.durationSec || 0,
    playbackRate: 1.0,
    lastAudioTimeSec: 0,
    autoFollowPage: false,
    calibrationAnchors: [],
    managedByApp: true,
    boundAt: now,
    updatedAt: now,
  };
}

// ============================================================================
// Episode Matching: The Daily Doc (`YYMMDD-Title`) -> RSS Episode
// ============================================================================

const MATCH_STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'into',
  'over',
  'about',
  'after',
  'before',
  'what',
  'when',
  'where',
  'which',
  'while',
  'how',
  'why',
  'who',
  'are',
  'was',
  'were',
  'has',
  'have',
  'had',
  'will',
  'can',
  'not',
  'but',
  'you',
  'your',
  'our',
  'his',
  'her',
  'its',
  'they',
  'their',
  'new',
  'york',
  'times',
  'daily',
  'podcast',
  'transcript',
  'episode',
  'sunday',
  'read',
]);

function normalizeTitleForMatch(raw: string): string {
  return (raw || '')
    .toLowerCase()
    .replace(/[’'`]/g, '')
    .replace(/\b20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}\b/g, ' ')
    .replace(/\bthe\s+daily\b/g, ' ')
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractMeaningfulTokens(raw: string): string[] {
  const norm = normalizeTitleForMatch(raw);
  if (!norm) return [];
  return Array.from(
    new Set(
      norm
        .split(' ')
        .filter((w) => w.length >= 3 && !MATCH_STOP_WORDS.has(w))
    )
  );
}

function getEpisodePubDateMidnightMs(pubDate: string): number[] {
  const ts = Date.parse(pubDate || '');
  if (!Number.isFinite(ts) || ts <= 0) return [];
  const dUtc = new Date(ts);
  const utcMidnight = Date.UTC(
    dUtc.getUTCFullYear(),
    dUtc.getUTCMonth(),
    dUtc.getUTCDate()
  );
  // Also compute US Eastern (-5h) calendar day since NYT publishes early morning ET
  const dEt = new Date(ts - 5 * 3600 * 1000);
  const etMidnight = Date.UTC(
    dEt.getUTCFullYear(),
    dEt.getUTCMonth(),
    dEt.getUTCDate()
  );
  return utcMidnight === etMidnight ? [utcMidnight] : [utcMidnight, etMidnight];
}

function computeMinDateDiffDays(docDateUtcMs: number, epPubDate: string): number | null {
  if (!docDateUtcMs) return null;
  const epDays = getEpisodePubDateMidnightMs(epPubDate);
  if (epDays.length === 0) return null;
  let minDiff = Infinity;
  for (const epMs of epDays) {
    const diff = Math.abs(docDateUtcMs - epMs) / 86400000;
    if (diff < minDiff) minDiff = diff;
  }
  return Number.isFinite(minDiff) ? minDiff : null;
}

/**
 * Match a document inside `The Daily` directory against RSS episodes.
 * Combines `YYMMDD` date proximity (±1 day timezone tolerance) with punctuation-tolerant title matching.
 */
export function findMatchingRssEpisodeForDailyDoc(
  docTitle: string,
  docContent: string,
  episodes: NativeRssEpisodeItem[]
): NativeRssEpisodeItem | null {
  if (!episodes || episodes.length === 0) return null;

  const parsed = parseDailyDocTitle(docTitle);
  const titleTarget = parsed.cleanTitle || docTitle;
  const docNormTitle = normalizeTitleForMatch(titleTarget);
  const docTitleTokens = new Set(extractMeaningfulTokens(titleTarget));

  const headSample = docContent ? docContent.slice(0, 600) : '';
  const docHeadNorm = headSample ? normalizeTitleForMatch(headSample) : '';
  const docHeadTokens = headSample ? new Set(extractMeaningfulTokens(headSample)) : new Set<string>();

  let bestEp: NativeRssEpisodeItem | null = null;
  let bestScore = 0;

  for (const ep of episodes) {
    if (!ep.audioUrl) continue;
    const epNormTitle = normalizeTitleForMatch(ep.title);
    const epTokens = extractMeaningfulTokens(ep.title);
    const diffDays = computeMinDateDiffDays(parsed.dateUtcMs, ep.pubDate);

    let score = 0;

    // 1. Date proximity (tolerates ±1 day for US Eastern vs Beijing timezone difference)
    if (diffDays !== null) {
      if (diffDays <= 0.5) {
        score += 45;
      } else if (diffDays <= 1.5) {
        score += 35;
      } else if (diffDays <= 2.5) {
        score += 12;
      } else if (diffDays > 7) {
        score -= 25;
      }
    }

    // 2. Normalized title match
    if (epNormTitle.length >= 6 && docNormTitle.length >= 6) {
      if (docNormTitle === epNormTitle) {
        score += 100;
      } else if (docNormTitle.includes(epNormTitle) || epNormTitle.includes(docNormTitle)) {
        score += 82;
      } else if (docHeadNorm && docHeadNorm.includes(epNormTitle)) {
        score += 65;
      }
    }

    // 3. Meaningful token overlap
    let titleHits = 0;
    let headHits = 0;
    if (epTokens.length > 0) {
      for (const tok of epTokens) {
        if (docTitleTokens.has(tok)) titleHits++;
        if (docHeadTokens.has(tok)) headHits++;
      }
      const titleRatio = titleHits / epTokens.length;
      const headRatio = headHits / epTokens.length;

      if (titleRatio >= 0.55 && titleHits >= 2) {
        score += Math.round(titleRatio * 70);
      } else if (titleHits >= 1 && diffDays !== null && diffDays <= 1.5) {
        score += Math.max(25, Math.round(titleRatio * 60));
      } else if (headRatio >= 0.65 && headHits >= 2) {
        score += Math.round(headRatio * 55);
      }
    }

    // 4. Exact date match with no clean title supplied (e.g. doc named simply "261204")
    if (diffDays !== null && diffDays <= 0.5 && !parsed.cleanTitle && docNormTitle.length < 4) {
      score += 20;
    }

    if (score > bestScore) {
      bestScore = score;
      bestEp = ep;
    }
  }

  return bestScore >= 55 ? bestEp : null;
}
