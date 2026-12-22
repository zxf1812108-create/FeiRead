import { AudioSubtitleAnchor } from './audioAlignment';
import {
  fetchNativePodcastRss,
  fetchNativeUrlText,
  isNativeAudioAvailable,
  NativeRssEpisodeItem,
} from './audioPlayer';

export type PodcastCategoryId = 'news' | 'stories';

export type PodcastTranscriptStrategy =
  | 'npr'
  | 'hiddenbrain'
  | 'tal'
  | '99pi'
  | 'cbs60'
  | 'guardian';

export interface CuratedPodcastInfo {
  id: string;
  name: string;
  subtitle: string;
  category: PodcastCategoryId;
  durationHint: string;
  rssUrls: string[];
  strategy: PodcastTranscriptStrategy;
  minTranscriptChars?: number;
}

export const PODCAST_CATEGORIES: Array<{ id: PodcastCategoryId; label: string }> = [
  { id: 'news', label: '新闻与经济' },
  { id: 'stories', label: '故事与人文' },
];

export const CURATED_PODCASTS: CuratedPodcastInfo[] = [
  {
    id: 'npr-the-indicator',
    name: 'The Indicator from Planet Money',
    subtitle: 'NPR 每日轻量经济科普',
    category: 'news',
    durationHint: '约10分钟',
    rssUrls: ['https://feeds.npr.org/510325/podcast.xml'],
    strategy: 'npr',
  },
  {
    id: 'npr-short-wave',
    name: 'Short Wave',
    subtitle: 'NPR 每日科学趣闻',
    category: 'news',
    durationHint: '约12分钟',
    rssUrls: ['https://feeds.npr.org/510351/podcast.xml'],
    strategy: 'npr',
  },
  {
    id: 'npr-up-first',
    name: 'Up First',
    subtitle: 'NPR 每日晨间新闻',
    category: 'news',
    durationHint: '约15分钟',
    rssUrls: ['https://feeds.npr.org/510318/podcast.xml'],
    strategy: 'npr',
  },
  {
    id: 'npr-politics',
    name: 'The NPR Politics Podcast',
    subtitle: 'NPR 每日美国政治解读',
    category: 'news',
    durationHint: '约20分钟',
    rssUrls: ['https://feeds.npr.org/510310/podcast.xml'],
    strategy: 'npr',
  },
  {
    id: 'npr-planet-money',
    name: 'Planet Money',
    subtitle: 'NPR 经济与商业故事',
    category: 'news',
    durationHint: '约25分钟',
    rssUrls: ['https://feeds.npr.org/510289/podcast.xml'],
    strategy: 'npr',
  },
  {
    id: '99-percent-invisible',
    name: '99% Invisible',
    subtitle: '设计与日常世界背后的故事',
    category: 'stories',
    durationHint: '约35分钟',
    rssUrls: [
      'https://feeds.simplecast.com/BqbsxVfO',
      'https://feeds.simplecast.com/bQ9_IKlu',
    ],
    strategy: '99pi',
  },
  {
    id: 'guardian-audio-long-read',
    name: 'The Audio Long Read',
    subtitle: '《卫报》深度非虚构长文真人朗读',
    category: 'stories',
    durationHint: '约35分钟',
    rssUrls: ['https://www.theguardian.com/news/series/the-audio-long-read/podcast.xml'],
    strategy: 'guardian',
  },
  {
    id: 'cbs-60-minutes',
    name: '60 Minutes',
    subtitle: 'CBS 深度调查与人物访谈',
    category: 'news',
    durationHint: '约43分钟',
    rssUrls: [
      'https://rss.amperwave.net/v2/feed/audacynetwork/4cbf0abf775be3cab2bd61a739939f1b',
    ],
    strategy: 'cbs60',
  },
  {
    id: 'npr-throughline',
    name: 'Throughline',
    subtitle: 'NPR 从历史看当下',
    category: 'news',
    durationHint: '约45分钟',
    rssUrls: ['https://feeds.npr.org/510333/podcast.xml'],
    strategy: 'npr',
  },
  {
    id: 'npr-fresh-air',
    name: 'Fresh Air',
    subtitle: 'NPR 深度文化人物访谈',
    category: 'news',
    durationHint: '约45分钟',
    rssUrls: ['https://feeds.npr.org/381444908/podcast.xml'],
    strategy: 'npr',
  },
  {
    id: 'npr-wait-wait',
    name: "Wait Wait... Don't Tell Me!",
    subtitle: 'NPR 每周时事喜剧问答',
    category: 'news',
    durationHint: '约48分钟',
    rssUrls: ['https://feeds.npr.org/344098539/podcast.xml'],
    strategy: 'npr',
  },
  {
    id: 'hidden-brain',
    name: 'Hidden Brain',
    subtitle: '心理学与人类行为',
    category: 'news',
    durationHint: '约50分钟',
    rssUrls: ['https://feeds.simplecast.com/kwWc0lhf'],
    strategy: 'hiddenbrain',
  },
  {
    id: 'this-american-life',
    name: 'This American Life',
    subtitle: '美式非虚构叙事标杆',
    category: 'stories',
    durationHint: '约60分钟',
    rssUrls: [
      'https://www.thisamericanlife.org/podcast/rss.xml',
      'https://feeds.thisamericanlife.org/talpodcast',
    ],
    strategy: 'tal',
  },
];

export function getCuratedPodcastById(id: string): CuratedPodcastInfo | undefined {
  return CURATED_PODCASTS.find((p) => p.id === id);
}

// ============================================================================
// Dual-Platform Network Fetching (Android Native + Web Proxy)
// ============================================================================

export interface RemoteTextResponse {
  ok: boolean;
  status?: number;
  finalUrl?: string;
  contentType?: string;
  text: string;
  error?: string;
}

export async function fetchRemoteText(url: string, signal?: AbortSignal): Promise<RemoteTextResponse> {
  if (!url || (!url.startsWith('https://') && !url.startsWith('http://'))) {
    return { ok: false, text: '', error: '无效地址' };
  }
  if (signal?.aborted) {
    return { ok: false, text: '', error: '已取消' };
  }
  if (isNativeAudioAvailable()) {
    return await fetchNativeUrlText(url);
  }
  try {
    const resp = await fetch('/api/podcast/fetch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
      signal,
    });
    const data = (await resp.json()) as {
      ok?: boolean;
      status?: number;
      finalUrl?: string;
      contentType?: string;
      text?: string;
      error?: string;
    };
    return {
      ok: Boolean(data?.ok),
      status: data?.status,
      finalUrl: data?.finalUrl,
      contentType: data?.contentType,
      text: typeof data?.text === 'string' ? data.text : '',
      error: data?.error,
    };
  } catch (err) {
    return {
      ok: false,
      text: '',
      error: err instanceof Error ? err.message : '网络请求失败',
    };
  }
}

function parseItunesDurationSec(raw: string): number {
  const s = (raw || '').trim();
  if (!s) return 0;
  if (s.includes(':')) {
    const parts = s.split(':').map((p) => Number(p.trim()));
    if (parts.some((n) => !Number.isFinite(n))) return 0;
    if (parts.length === 3) return Math.max(0, parts[0] * 3600 + parts[1] * 60 + parts[2]);
    if (parts.length === 2) return Math.max(0, parts[0] * 60 + parts[1]);
    return 0;
  }
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function parseRssXmlInBrowser(xmlText: string, limit: number): NativeRssEpisodeItem[] {
  if (typeof DOMParser === 'undefined' || !xmlText.trim()) return [];
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'text/xml');
  const items = Array.from(doc.getElementsByTagName('item'));
  const episodes: NativeRssEpisodeItem[] = [];

  for (const item of items) {
    if (episodes.length >= limit) break;
    let title = '';
    let guid = '';
    let pubDate = '';
    let link = '';
    let audioUrl = '';
    let mimeType = 'audio/mpeg';
    let fileSize = 0;
    let durationSec = 0;
    let episodeNumber = '';
    let description = '';
    let transcriptUrl = '';
    let transcriptType = '';
    let transcriptPrio = -1;

    for (const child of Array.from(item.children)) {
      const local = (child.localName || child.nodeName || '').toLowerCase();
      const text = (child.textContent || '').trim();
      if (local === 'title' && !title) {
        title = text;
      } else if (local === 'guid' && !guid) {
        guid = text;
      } else if (local === 'pubdate' && !pubDate) {
        pubDate = text;
      } else if (local === 'link' && !link) {
        link = text;
      } else if (local === 'episode' && !episodeNumber) {
        episodeNumber = text;
      } else if (local === 'duration' && durationSec <= 0) {
        durationSec = parseItunesDurationSec(text);
      } else if ((local === 'description' || local === 'encoded') && text) {
        const clipped = text.length > 16000 ? text.slice(0, 16000) : text;
        if (!description || clipped.length > description.length) {
          description = clipped;
        }
      } else if (local === 'enclosure' && !audioUrl) {
        const urlAttr = child.getAttribute('url')?.trim() || '';
        const typeAttr = child.getAttribute('type')?.trim() || '';
        const lenAttr = Number(child.getAttribute('length') || '0');
        if (urlAttr) audioUrl = urlAttr;
        if (typeAttr) mimeType = typeAttr;
        if (Number.isFinite(lenAttr) && lenAttr > 0) fileSize = lenAttr;
      } else if (local === 'transcript') {
        const tUrl = child.getAttribute('url')?.trim() || '';
        const tType = child.getAttribute('type')?.trim() || '';
        if (tUrl) {
          const lt = tType.toLowerCase();
          let prio = 1;
          if (lt.includes('vtt')) prio = 5;
          else if (lt.includes('srt') || lt.includes('subrip')) prio = 4;
          else if (lt.includes('json')) prio = 3;
          else if (lt.includes('plain') || lt.includes('html')) prio = 2;
          if (prio > transcriptPrio) {
            transcriptPrio = prio;
            transcriptUrl = tUrl;
            transcriptType = tType;
          }
        }
      }
    }

    if (!audioUrl) continue;
    episodes.push({
      guid: guid || audioUrl,
      title: title || 'Untitled Episode',
      pubDate,
      link,
      audioUrl,
      mimeType,
      fileSize,
      durationSec,
      episodeNumber: episodeNumber || undefined,
      transcriptUrl: transcriptUrl || undefined,
      transcriptType: transcriptType || undefined,
      description: description || undefined,
    });
  }

  return episodes;
}

export async function fetchCuratedPodcastEpisodes(
  podcast: CuratedPodcastInfo,
  limit = 12,
  signal?: AbortSignal
): Promise<{ ok: boolean; episodes: NativeRssEpisodeItem[]; error?: string }> {
  let lastError = '拉取播客列表失败';

  for (const rssUrl of podcast.rssUrls) {
    if (signal?.aborted) {
      return { ok: false, episodes: [], error: '已取消' };
    }
    if (isNativeAudioAvailable()) {
      const res = await fetchNativePodcastRss(rssUrl, limit, 0);
      if (res.ok && Array.isArray(res.episodes) && res.episodes.length > 0) {
        return { ok: true, episodes: res.episodes };
      }
      if (res.error) lastError = res.error;
    } else {
      const res = await fetchRemoteText(rssUrl, signal);
      if (res.ok && res.text) {
        const eps = parseRssXmlInBrowser(res.text, limit);
        if (eps.length > 0) {
          return { ok: true, episodes: eps };
        }
      }
      if (res.error) lastError = res.error;
    }
  }

  return { ok: false, episodes: [], error: lastError };
}

// ============================================================================
// Transcript Parsing & Extraction
// ============================================================================

export type TranscriptSourceKind =
  | 'official-timed'
  | 'official-transcript'
  | 'fallback-article';

export interface ExtractedEpisodeTranscript {
  found: boolean;
  content: string;
  subtitleAnchors?: AudioSubtitleAnchor[];
  subtitleFileName?: string;
  reason?: 'not-found' | 'incomplete' | 'trailer';
}

const NARRATIVE_OR_MUSIC_HEAVY_PODCAST_IDS = new Set<string>([
  '99-percent-invisible',
  'this-american-life',
  'npr-throughline',
]);

const PROMO_TRAILER_TITLE_RE =
  /\b(trailer|introducing|preview|teaser|promo|sneak\s+peek|coming\s+soon)\b/i;

export function isPromoTrailerEpisode(episode: NativeRssEpisodeItem): boolean {
  const dur = Number(episode.durationSec || 0);
  if (!(dur > 0 && dur < 150)) return false;
  return PROMO_TRAILER_TITLE_RE.test((episode.title || '').trim());
}

function parseDurationHintSec(durationHint: string | undefined): number {
  const m = (durationHint || '').match(/(\d+(?:\.\d+)?)/);
  if (!m) return 600;
  const mins = Number(m[1]);
  if (!Number.isFinite(mins) || mins <= 0) return 600;
  return Math.max(120, Math.round(mins * 60));
}

function estimateEpisodeDurationSec(
  podcast: CuratedPodcastInfo,
  episode: NativeRssEpisodeItem
): { durationSec: number; isEstimated: boolean } {
  if (typeof episode.durationSec === 'number' && Number.isFinite(episode.durationSec) && episode.durationSec > 0) {
    return { durationSec: episode.durationSec, isEstimated: false };
  }
  if (typeof episode.fileSize === 'number' && Number.isFinite(episode.fileSize) && episode.fileSize > 160_000) {
    // Conservative ~160 kbps (20,000 bytes/sec) to avoid overestimating duration on higher-bitrate feeds
    const est = Math.min(10800, Math.max(60, Math.round(episode.fileSize / 20_000)));
    return { durationSec: est, isEstimated: true };
  }
  const hintSec = parseDurationHintSec(podcast.durationHint);
  return {
    durationSec: Math.max(120, Math.round(hintSec * 0.7)),
    isEstimated: true,
  };
}

function stripHtmlToPlainText(raw: string): string {
  return cleanPlainLine(
    (raw || '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<\/p>/gi, ' ')
  );
}

function countSpokenWords(text: string): number {
  if (!text) return 0;
  const cleanedLines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) =>
      line
        .trim()
        .replace(/^\[?\(?\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?\)?\]?\s*/g, '')
        .replace(/^(?:[A-Z][A-Za-z0-9 .,'-]{1,36}|Speaker\s+\d+):\s*/i, '')
    )
    .join(' ')
    .replace(/\[?\(?\b\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?\b\)?\]?/g, ' ');

  const latinWords = cleanedLines.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g);
  const cjkChars = cleanedLines.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g);
  return (latinWords ? latinWords.length : 0) + (cjkChars ? cjkChars.length : 0);
}

function normalizeWordsForComparison(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function isLikelyDescriptionDuplicate(
  bodyOnly: string,
  rawDescription: string | undefined,
  estimatedDurationSec: number
): boolean {
  if (!rawDescription) return false;
  const descClean = stripHtmlToPlainText(rawDescription);
  if (descClean.length < 80) return false;

  const descWords = normalizeWordsForComparison(descClean);
  const bodyWords = normalizeWordsForComparison(bodyOnly);
  if (descWords.length < 15 || bodyWords.length === 0) return false;

  // Real long-form transcripts are many times longer than the RSS episode summary
  if (bodyWords.length > Math.max(descWords.length * 2.4, 520)) {
    return false;
  }

  const descNorm = descWords.join(' ');
  const bodyNorm = bodyWords.join(' ');
  const descProbe = descNorm.slice(0, Math.min(descNorm.length, 110));
  if (
    estimatedDurationSec >= 300 &&
    bodyWords.length <= descWords.length * 1.8 &&
    descProbe.length >= 50 &&
    (bodyNorm.includes(descProbe) || descNorm.includes(bodyNorm))
  ) {
    return true;
  }

  // 3-word shingle overlap check to catch lightly edited show-notes/intro pages
  if (descWords.length >= 6 && bodyWords.length >= 6) {
    const descShingles = new Set<string>();
    for (let i = 0; i <= descWords.length - 3; i++) {
      descShingles.add(`${descWords[i]} ${descWords[i + 1]} ${descWords[i + 2]}`);
    }
    let matched = 0;
    const totalBodyShingles = bodyWords.length - 2;
    for (let i = 0; i < totalBodyShingles; i++) {
      if (descShingles.has(`${bodyWords[i]} ${bodyWords[i + 1]} ${bodyWords[i + 2]}`)) {
        matched++;
      }
    }
    const overlapRatio = totalBodyShingles > 0 ? matched / totalBodyShingles : 0;
    if (bodyWords.length <= Math.max(descWords.length * 2.0, 260) && overlapRatio >= 0.55) {
      return true;
    }
    if (estimatedDurationSec >= 300 && bodyWords.length <= descWords.length * 1.5 && overlapRatio >= 0.35) {
      return true;
    }
  }

  return false;
}

function hasTranscriptStructure(paragraphs: string[], estimatedDurationSec: number): boolean {
  const nonEmpty = paragraphs.map((p) => p.trim()).filter((p) => p.length >= 20);
  let speakerLikeCount = 0;
  for (const p of nonEmpty) {
    if (
      /^(?:[A-Z][A-Za-z0-9 .,'-]{1,32}|[A-Z][A-Z .'-]{2,28}|Speaker\s+\d+):\s+\S/.test(p) ||
      /^\[?\(?\d{1,2}:\d{2}(?::\d{2})?\)?\]?\s+\S/.test(p)
    ) {
      speakerLikeCount++;
    }
  }
  if (speakerLikeCount >= 4) return true;
  const minParagraphs = Math.max(8, Math.floor(estimatedDurationSec / 120));
  return nonEmpty.length >= minParagraphs;
}

function parseTimestampSec(raw: string): number | null {
  const clean = raw.trim().replace(',', '.');
  const m = clean.match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?$/);
  if (!m) return null;
  const h = m[1] ? Number(m[1]) : 0;
  const min = Number(m[2]);
  const sec = Number(m[3]);
  const ms = m[4] ? Number(m[4].padEnd(3, '0')) : 0;
  if (!Number.isFinite(h) || !Number.isFinite(min) || !Number.isFinite(sec)) return null;
  return h * 3600 + min * 60 + sec + ms / 1000;
}

function cleanPlainLine(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : ' ';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : ' ';
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&lsquo;/gi, '‘')
    .replace(/&rsquo;/gi, '’')
    .replace(/&ldquo;/gi, '“')
    .replace(/&rdquo;/gi, '”')
    .replace(/&hellip;/gi, '…')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatEpisodeHeader(podcastName: string, episode: NativeRssEpisodeItem): string {
  const parts: string[] = [episode.title.trim()];
  const metaParts: string[] = [podcastName];
  const pubMs = Date.parse(episode.pubDate || '');
  if (Number.isFinite(pubMs) && pubMs > 0) {
    const d = new Date(pubMs);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    metaParts.push(`${yyyy}-${mm}-${dd}`);
  }
  if (episode.durationSec && episode.durationSec > 30) {
    const mins = Math.round(episode.durationSec / 60);
    metaParts.push(`${mins} min`);
  }
  parts.push(metaParts.join(' · '));
  return `${parts.join('\n')}\n\n`;
}

function parseTimedCuesToDocument(
  header: string,
  cues: Array<{ startSec: number; endSec: number; speaker?: string; text: string }>
): { content: string; anchors: AudioSubtitleAnchor[]; lastCueEndSec: number } {
  const validCues = cues
    .map((c) => ({
      startSec: Math.max(0, c.startSec),
      endSec: Math.max(c.startSec, c.endSec),
      speaker: c.speaker ? cleanPlainLine(c.speaker) : '',
      text: cleanPlainLine(c.text),
    }))
    .filter((c) => c.text.length > 0);

  if (validCues.length === 0) {
    return { content: '', anchors: [], lastCueEndSec: 0 };
  }

  let body = header;
  const anchors: AudioSubtitleAnchor[] = [];
  let paraText = '';
  let paraSpeaker = '';
  let paraStartSec = validCues[0].startSec;
  let paraLastEndSec = validCues[0].endSec;
  let maxEndSec = validCues[0].endSec;

  const flushParagraph = () => {
    const trimmed = paraText.trim();
    if (!trimmed) return;
    const prefix = paraSpeaker ? `${paraSpeaker}: ` : '';
    const line = `${prefix}${trimmed}`;
    const charOffset = body.length;
    body += `${line}\n\n`;
    anchors.push({
      charOffset,
      timeSec: Number(paraStartSec.toFixed(2)),
    });
    paraText = '';
    paraSpeaker = '';
  };

  for (let i = 0; i < validCues.length; i++) {
    const cue = validCues[i];
    if (cue.endSec > maxEndSec) {
      maxEndSec = cue.endSec;
    }
    const speakerChanged = Boolean(cue.speaker && paraSpeaker && cue.speaker !== paraSpeaker);
    const gap = cue.startSec - paraLastEndSec;
    const shouldBreak =
      paraText.length > 0 &&
      (speakerChanged ||
        gap >= 2.2 ||
        (paraText.length >= 260 && /[.!?。！？"”]$/.test(paraText.trim())));

    if (shouldBreak) {
      flushParagraph();
    }

    if (!paraText) {
      paraStartSec = cue.startSec;
      paraSpeaker = cue.speaker;
    } else if (!paraSpeaker && cue.speaker) {
      paraSpeaker = cue.speaker;
    }

    const joiner = paraText && !paraText.endsWith(' ') && !/^[,.!?;:]/.test(cue.text) ? ' ' : '';
    paraText += `${joiner}${cue.text}`;
    paraLastEndSec = Math.max(paraLastEndSec, cue.endSec);
  }
  flushParagraph();

  return { content: body.trim(), anchors, lastCueEndSec: maxEndSec };
}

function parseVttOrSrtTranscript(
  rawText: string,
  header: string
): { content: string; anchors: AudioSubtitleAnchor[]; lastCueEndSec: number } {
  const normalized = rawText.replace(/\r\n?/g, '\n').replace(/^WEBVTT[^\n]*\n+/i, '');
  const blocks = normalized.split(/\n{2,}/);
  const cues: Array<{ startSec: number; endSec: number; speaker?: string; text: string }> = [];

  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length < 2) continue;
    const timeLineIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeLineIdx < 0) continue;
    const timeMatch = lines[timeLineIdx].match(
      /(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3})\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3})/
    );
    if (!timeMatch) continue;
    const startSec = parseTimestampSec(timeMatch[1]);
    const endSec = parseTimestampSec(timeMatch[2]);
    if (startSec === null || endSec === null) continue;

    let rawBody = lines.slice(timeLineIdx + 1).join(' ');
    let speaker = '';
    const vMatch = rawBody.match(/^<v\s+([^>]+)>/i);
    if (vMatch) {
      speaker = vMatch[1].trim();
      rawBody = rawBody.replace(/^<v\s+[^>]+>/i, '').replace(/<\/v>/gi, '');
    }
    const text = cleanPlainLine(rawBody);
    if (!text) continue;
    cues.push({ startSec, endSec, speaker, text });
  }

  return parseTimedCuesToDocument(header, cues);
}

function parseJsonTranscript(
  rawText: string,
  header: string
): { content: string; anchors: AudioSubtitleAnchor[]; lastCueEndSec: number } {
  try {
    const parsed = JSON.parse(rawText) as {
      segments?: Array<{
        startTime?: number;
        endTime?: number;
        start?: number;
        end?: number;
        speaker?: string;
        body?: string;
        text?: string;
      }>;
    };
    const segs = Array.isArray(parsed?.segments) ? parsed.segments : [];
    const cues = segs
      .map((s) => ({
        startSec: Number(s.startTime ?? s.start ?? 0),
        endSec: Number(s.endTime ?? s.end ?? s.startTime ?? s.start ?? 0),
        speaker: typeof s.speaker === 'string' ? s.speaker : '',
        text: typeof s.body === 'string' ? s.body : typeof s.text === 'string' ? s.text : '',
      }))
      .filter((c) => Number.isFinite(c.startSec) && c.text.trim().length > 0);
    return parseTimedCuesToDocument(header, cues);
  } catch {
    return { content: '', anchors: [], lastCueEndSec: 0 };
  }
}

function removeNoiseElements(root: Element | Document): void {
  const selectors = [
    'script',
    'style',
    'noscript',
    'iframe',
    'svg',
    'nav',
    'header',
    'footer',
    'aside',
    'form',
    'button',
    '[role="navigation"]',
    '[aria-hidden="true"]',
    '.ad',
    '.ads',
    '.advertisement',
    '.newsletter',
    '.subscribe',
    '.share',
    '.social',
    '.related',
    '.recommended',
    '.podcast-player',
    '.audio-module',
    '.transcript-disclaimer',
    '.disclaimer',
    '.copyright',
    '.sponsor',
    '.sponsors',
  ];
  for (const sel of selectors) {
    try {
      root.querySelectorAll(sel).forEach((el) => el.remove());
    } catch {
      // ignore invalid selector
    }
  }
}

const NOISE_PARAGRAPH_PATTERNS = [
  /^copyright\s*©?\s*\d{4}/i,
  /^visit our website terms of use/i,
  /^npr transcripts are created on a rush deadline/i,
  /^accuracy and availability of transcripts for npr/i,
  /^this text may not be in its final form/i,
  /^the authoritative record of npr/i,
  /^the transcript below may be for an earlier version/i,
  /^our transcripts are provided by various partners/i,
  /^transcript provided by/i,
  /^for more episodes of hidden brain/i,
  /^support for .* comes from/i,
  /^cookie settings/i,
  /^sign up for/i,
  /^subscribe to/i,
  /^follow us on/i,
  /^download transcript/i,
  /^hide transcript/i,
  /^show transcript/i,
  /^toggle transcript/i,
];

function isBoilerplateParagraph(text: string): boolean {
  const t = text.trim();
  if (!t || t.length < 2) return true;
  return NOISE_PARAGRAPH_PATTERNS.some((re) => re.test(t));
}

function extractParagraphsFromElement(el: Element): string[] {
  const clone = el.cloneNode(true) as Element;
  removeNoiseElements(clone);

  // Convert <br> tags to real newlines before reading textContent so <br><br>-separated transcripts
  // (such as Hidden Brain's toggle panel <div>) preserve paragraph boundaries instead of collapsing into one line.
  const ownerDoc = clone.ownerDocument || document;
  const brNodes = Array.from(clone.querySelectorAll('br'));
  for (const br of brNodes) {
    br.replaceWith(ownerDoc.createTextNode('\n'));
  }

  const blocks = Array.from(clone.querySelectorAll('p, h2, h3, h4, blockquote, li')).filter(
    (node) => !(node.parentElement && node.parentElement.closest('p, blockquote, li'))
  );
  const totalTextLen = cleanPlainLine(clone.textContent || '').length;
  let blocksTextLen = 0;
  for (const node of blocks) {
    blocksTextLen += cleanPlainLine(node.textContent || '').length;
  }

  const lines: string[] = [];

  if (blocks.length >= 3 && (totalTextLen === 0 || blocksTextLen >= totalTextLen * 0.55)) {
    for (const node of blocks) {
      const rawNodeText = (node.textContent || '').replace(/\r\n?/g, '\n');
      const parts = rawNodeText.includes('\n\n') ? rawNodeText.split(/\n{2,}/) : [rawNodeText];
      for (const part of parts) {
        const txt = cleanPlainLine(part);
        if (!txt || isBoilerplateParagraph(txt)) continue;
        if (lines.length > 0 && lines[lines.length - 1] === txt) continue;
        lines.push(txt);
      }
    }
  } else {
    const raw = (clone.textContent || '').replace(/\r\n?/g, '\n');
    for (const part of raw.split(/\n+/)) {
      const txt = cleanPlainLine(part);
      if (!txt || isBoilerplateParagraph(txt)) continue;
      if (lines.length > 0 && lines[lines.length - 1] === txt) continue;
      lines.push(txt);
    }
  }

  return lines;
}

function buildParagraphDocWithInlineTimestamps(
  header: string,
  paragraphs: string[]
): { content: string; anchors: AudioSubtitleAnchor[] } {
  let body = header;
  const anchors: AudioSubtitleAnchor[] = [];
  let lastSec = -1;

  for (const para of paragraphs) {
    const cleaned = para.trim();
    if (!cleaned) continue;
    const tsMatch = cleaned.match(
      /(?:^|[\s[(])(\d{1,2}:\d{2}(?::\d{2})?)(?:[\s\])]|$)/
    );
    const charOffset = body.length;
    if (tsMatch) {
      const parsed = parseTimestampSec(tsMatch[1]);
      if (parsed !== null && parsed >= lastSec) {
        anchors.push({ charOffset, timeSec: Number(parsed.toFixed(2)) });
        lastSec = parsed;
      }
    }
    body += `${cleaned}\n\n`;
  }

  return {
    content: body.trim(),
    anchors: anchors.length >= 4 ? anchors : [],
  };
}

function parseHtmlDocument(html: string): Document | null {
  if (typeof DOMParser === 'undefined' || !html) return null;
  try {
    return new DOMParser().parseFromString(html, 'text/html');
  } catch {
    return null;
  }
}

function resolveUrlSafe(href: string, baseUrl: string): string {
  try {
    return new URL(href, baseUrl).toString();
  } catch {
    return '';
  }
}

function extractLinksFromText(raw: string): string[] {
  if (!raw) return [];
  const matches = raw.match(/https?:\/\/[^\s"'<>()]+/gi) || [];
  return Array.from(new Set(matches.map((u) => u.replace(/[.,;!?]+$/, ''))));
}

function extractAfterTranscriptHeading(doc: Document): string[] {
  const headings = Array.from(doc.querySelectorAll('h1, h2, h3, h4, strong, b, summary'));
  const target = headings.find((h) => /\btranscript\b/i.test((h.textContent || '').trim()));
  if (!target) return [];

  const out: string[] = [];
  // If heading is inside a <details> or dedicated container, extract from its parent
  const detailsParent = target.closest('details');
  if (detailsParent) {
    return extractParagraphsFromElement(detailsParent).filter(
      (p) => !/^transcript$/i.test(p.trim())
    );
  }

  let cur: Element | null = target.nextElementSibling;
  if (!cur && target.parentElement) {
    cur = target.parentElement.nextElementSibling;
  }
  let guard = 0;
  while (cur && guard < 400) {
    guard++;
    const tag = cur.tagName.toLowerCase();
    const curText = cleanPlainLine(cur.textContent || '');
    if ((tag === 'h2' || tag === 'h3') && /related|subscribe|credits|comments|share|more episodes/i.test(curText)) {
      break;
    }
    if (tag === 'p' || tag === 'blockquote' || tag === 'h3' || tag === 'h4') {
      if (curText && !isBoilerplateParagraph(curText)) {
        out.push(curText);
      }
    } else if (tag === 'div' || tag === 'section' || tag === 'article') {
      const sub = extractParagraphsFromElement(cur);
      for (const s of sub) out.push(s);
      if (sub.join(' ').length > 1800) break;
    }
    cur = cur.nextElementSibling;
  }
  return out;
}

interface HtmlTranscriptExtraction {
  paragraphs: string[];
  sourceKind: 'official-transcript' | 'fallback-article';
}

function extractNprTranscriptFromHtml(
  html: string,
  isDedicatedTranscriptUrl = false
): HtmlTranscriptExtraction {
  const doc = parseHtmlDocument(html);
  if (!doc) return { paragraphs: [], sourceKind: 'fallback-article' };
  const hasNoTranscriptBodyFlag = Boolean(doc.body?.classList.contains('no-transcript'));
  const dedicatedSelectors = [
    '.transcript.storytext',
    '#storytext .transcript',
    '.transcript',
  ];
  for (const sel of dedicatedSelectors) {
    const el = doc.querySelector(sel);
    if (!el) continue;
    if (sel === '.transcript' && hasNoTranscriptBodyFlag) continue;
    const paras = extractParagraphsFromElement(el);
    if (paras.join('\n').length >= 600) {
      return { paragraphs: paras, sourceKind: 'official-transcript' };
    }
  }
  if (hasNoTranscriptBodyFlag && isDedicatedTranscriptUrl) {
    return { paragraphs: [], sourceKind: 'fallback-article' };
  }
  const fallbackSelectors = ['#storytext', 'article'];
  for (const sel of fallbackSelectors) {
    const el = doc.querySelector(sel);
    if (!el) continue;
    const paras = extractParagraphsFromElement(el);
    if (paras.join('\n').length >= 600) {
      return {
        paragraphs: paras,
        sourceKind: isDedicatedTranscriptUrl ? 'official-transcript' : 'fallback-article',
      };
    }
  }
  return { paragraphs: [], sourceKind: 'fallback-article' };
}

const NPR_PROGRAM_ARCHIVE_SLUGS: Record<string, string> = {
  'npr-fresh-air': 'fresh-air',
  'npr-wait-wait': 'wait-wait-dont-tell-me',
};

interface NprProgramArchiveCacheEntry {
  html: string;
  fetchedAt: number;
}

const nprProgramArchiveCache = new Map<string, NprProgramArchiveCacheEntry>();
const NPR_PROGRAM_ARCHIVE_CACHE_TTL_MS = 2 * 60 * 1000;

function extractNprEpisodeDateStr(episode: NativeRssEpisodeItem): string {
  const link = (episode.link || '').trim();
  const linkDate = link.match(/npr\.org\/(\d{4})\/(\d{2})\/(\d{2})\//i);
  if (linkDate) {
    return `${linkDate[1]}-${linkDate[2]}-${linkDate[3]}`;
  }
  const pubMs = Date.parse(episode.pubDate || '');
  if (Number.isFinite(pubMs) && pubMs > 0) {
    // Shift -5h to align NPR US Eastern broadcast date
    const d = new Date(pubMs - 5 * 3600 * 1000);
    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }
  return '';
}

function shiftIsoDateDays(isoDate: string, deltaDays: number): string {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays));
  const yyyy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

async function fetchNprProgramArchiveHtml(
  programSlug: string,
  dateStr: string,
  signal?: AbortSignal
): Promise<string> {
  const url = dateStr
    ? `https://www.npr.org/programs/${programSlug}/archive?date=${encodeURIComponent(dateStr)}`
    : `https://www.npr.org/programs/${programSlug}/archive`;
  const now = Date.now();
  const cached = nprProgramArchiveCache.get(url);
  if (cached && now - cached.fetchedAt < NPR_PROGRAM_ARCHIVE_CACHE_TTL_MS) {
    return cached.html;
  }
  const res = await fetchRemoteText(url, signal);
  if (res.ok && res.text) {
    nprProgramArchiveCache.set(url, { html: res.text, fetchedAt: now });
    return res.text;
  }
  return '';
}

interface NprProgramSegmentRef {
  storyId: string;
  title?: string;
}

function parseNprProgramArchiveSegments(
  archiveHtml: string,
  targetDate: string,
  episodeTitle: string
): NprProgramSegmentRef[] {
  const doc = parseHtmlDocument(archiveHtml);
  if (!doc) return [];

  const showArticles = Array.from(doc.querySelectorAll('article.program-show[data-episode-date]'));
  if (showArticles.length === 0) return [];

  const titleTokens = new Set(
    normalizeWordsForComparison(episodeTitle).filter((w) => w.length >= 4)
  );
  const adjacentDates = targetDate
    ? new Set([shiftIsoDateDays(targetDate, -1), shiftIsoDateDays(targetDate, 1)].filter(Boolean))
    : new Set<string>();

  let matchedArticle: Element | null = null;
  if (targetDate) {
    matchedArticle =
      showArticles.find((a) => (a.getAttribute('data-episode-date') || '').trim() === targetDate) ||
      null;
  }
  if (!matchedArticle && titleTokens.size > 0) {
    let bestScore = 0;
    for (const art of showArticles) {
      const artDate = (art.getAttribute('data-episode-date') || '').trim();
      if (targetDate && artDate && !adjacentDates.has(artDate)) continue;
      const artTitle = cleanPlainLine(art.querySelector('.program-show__title')?.textContent || '');
      const artWords = normalizeWordsForComparison(artTitle);
      let hits = 0;
      for (const w of artWords) {
        if (titleTokens.has(w)) hits++;
      }
      if (hits > bestScore) {
        bestScore = hits;
        matchedArticle = art;
      }
    }
    if (bestScore < 2) matchedArticle = null;
  }
  if (!matchedArticle) return [];

  const ordered: NprProgramSegmentRef[] = [];
  const seenIds = new Set<string>();
  const validIdRe = /^(?:(?:nx|g)-s1-\d+|\d{6,12})$/i;
  const addSegment = (storyId: string, title?: string) => {
    const cleanId = storyId.trim();
    if (!cleanId || !validIdRe.test(cleanId) || seenIds.has(cleanId)) return;
    seenIds.add(cleanId);
    ordered.push({ storyId: cleanId, title: title ? cleanPlainLine(title) : undefined });
  };

  // Primary: ordered segments list from data-play-all JSON (matches exact broadcast order)
  const playAllEl = matchedArticle.querySelector('[data-play-all]');
  const playAllRaw = playAllEl?.getAttribute('data-play-all') || '';
  if (playAllRaw) {
    try {
      const parsed = JSON.parse(playAllRaw) as {
        segments?: unknown[];
        audioData?: Array<{ uid?: string; title?: string; storyUrl?: string }>;
      };
      const titleByStoryId = new Map<string, string>();
      if (Array.isArray(parsed.audioData)) {
        for (const item of parsed.audioData) {
          const uid = typeof item?.uid === 'string' ? item.uid : '';
          const sid = uid.split(':')[0] || '';
          const rawTitle = typeof item?.title === 'string' ? item.title : '';
          if (sid && rawTitle) {
            titleByStoryId.set(
              sid,
              rawTitle.replace(/^(?:FAW?|Fresh Air|WWDTM|Wait Wait):\s*/i, '').trim()
            );
          }
        }
      }
      if (Array.isArray(parsed.segments)) {
        for (const seg of parsed.segments) {
          const sid = String(seg || '').split(':')[0].trim();
          if (validIdRe.test(sid)) {
            addSegment(sid, titleByStoryId.get(sid));
          }
        }
      }
    } catch {
      // fall through to DOM link scan
    }
  }

  // Fallback: scan transcript/story links inside the matched show article
  const links = Array.from(matchedArticle.querySelectorAll('a[href]'));
  for (const a of links) {
    const href = (a.getAttribute('href') || '').trim();
    const trMatch = href.match(/\/transcripts\/((?:nx|g)-s1-\d+|\d{6,12})\b/i);
    if (trMatch) {
      addSegment(trMatch[1]);
      continue;
    }
    const storyMatch = href.match(/npr\.org\/\d{4}\/\d{2}\/\d{2}\/((?:nx|g)-s1-\d+|\d{6,12})\b/i);
    if (storyMatch) {
      addSegment(storyMatch[1]);
    }
  }

  // Final fallback: article-level data-episode-id (e.g. g-s1-158966 on Wait Wait... Don't Tell Me!)
  if (ordered.length === 0) {
    const epId = (matchedArticle.getAttribute('data-episode-id') || '').trim();
    if (epId) {
      addSegment(epId);
    }
  }

  return ordered;
}

function slugifyWordPressTitle(title: string): string {
  return cleanPlainLine(title)
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function isHiddenBrainEpisodeUrl(url: string): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    if (!/(?:^|\.)hiddenbrain\.org$/i.test(u.hostname)) return false;
    const p = u.pathname.replace(/\/+$/, '');
    return p.length > 1 && (/^\/podcast\/.+/i.test(p) || /^\/episodes?\/.+/i.test(p));
  } catch {
    return false;
  }
}

function extractHiddenBrainTranscriptFromHtml(html: string): HtmlTranscriptExtraction {
  const doc = parseHtmlDocument(html);
  if (!doc) return { paragraphs: [], sourceKind: 'fallback-article' };

  const panelSelectors = [
    '#ub-content-toggle-panel-0-transcript',
    '[id^="ub-content-toggle-panel"][id*="transcript"]',
    '.wp-block-ub-content-toggle-accordion-content-wrap',
  ];
  for (const sel of panelSelectors) {
    const el = doc.querySelector(sel);
    if (!el) continue;
    const paras = extractParagraphsFromElement(el);
    if (paras.join('\n').length >= 700) {
      return { paragraphs: paras, sourceKind: 'official-transcript' };
    }
  }

  return extractGenericTranscriptFromHtml(html, true);
}

async function searchHiddenBrainWpEpisodeUrls(
  episodeTitle: string,
  signal?: AbortSignal
): Promise<string[]> {
  const cleanedTitle = cleanPlainLine(episodeTitle);
  if (!cleanedTitle) return [];
  const apiUrl = `https://www.hiddenbrain.org/wp-json/wp/v2/posts?search=${encodeURIComponent(
    cleanedTitle
  )}&per_page=8&_fields=id,slug,link,title,date`;
  const res = await fetchRemoteText(apiUrl, signal);
  if (!res.ok || !res.text) return [];

  try {
    const posts = JSON.parse(res.text) as Array<{
      link?: string;
      slug?: string;
      title?: { rendered?: string };
    }>;
    if (!Array.isArray(posts) || posts.length === 0) return [];

    const targetNorm = normalizeWordsForComparison(cleanedTitle).join(' ');
    const targetWords = new Set(normalizeWordsForComparison(cleanedTitle));

    const scored = posts
      .map((post) => {
        const link = typeof post?.link === 'string' ? post.link.trim() : '';
        if (!link) return null;
        const postTitle = cleanPlainLine(post?.title?.rendered || '');
        const postNorm = normalizeWordsForComparison(postTitle).join(' ');
        const postWords = normalizeWordsForComparison(postTitle);

        let score = 0;
        if (postNorm && postNorm === targetNorm) {
          score += 100;
        } else if (postNorm && targetNorm && (postNorm.includes(targetNorm) || targetNorm.includes(postNorm))) {
          score += 60;
        }
        let overlap = 0;
        for (const w of postWords) {
          if (targetWords.has(w)) overlap++;
        }
        const denom = Math.max(targetWords.size, postWords.length, 1);
        score += Math.round((overlap / denom) * 50);
        if (isHiddenBrainEpisodeUrl(link)) {
          score += 15;
        }
        return { link, score, overlap };
      })
      .filter((x): x is { link: string; score: number; overlap: number } => Boolean(x))
      .filter((x) => x.score >= 35 && x.overlap >= Math.min(2, targetWords.size))
      .sort((a, b) => b.score - a.score);

    return Array.from(new Set(scored.map((s) => s.link))).slice(0, 2);
  } catch {
    return [];
  }
}

function extractTalTranscriptFromHtml(html: string): string[] {
  const doc = parseHtmlDocument(html);
  if (!doc) return [];
  const root =
    doc.querySelector('.content .act-inner') ||
    doc.querySelector('.transcript') ||
    doc.querySelector('article') ||
    doc.body;
  if (!root) return [];

  const acts = Array.from(doc.querySelectorAll('.act'));
  if (acts.length > 0) {
    const out: string[] = [];
    for (const act of acts) {
      const actTitle = cleanPlainLine(act.querySelector('h3, h2')?.textContent || '');
      if (actTitle) out.push(actTitle);
      const turns = Array.from(act.querySelectorAll('.host, .interviewer, .subject, .speech, p'));
      for (const turn of turns) {
        if (turn.tagName.toLowerCase() === 'p' && turn.closest('.host, .interviewer, .subject, .speech')) {
          continue;
        }
        const speaker = cleanPlainLine(turn.querySelector('h4, .speaker')?.textContent || '');
        const pNodes = Array.from(turn.querySelectorAll('p'));
        if (pNodes.length > 0) {
          pNodes.forEach((p, idx) => {
            const txt = cleanPlainLine(p.textContent || '');
            if (!txt || isBoilerplateParagraph(txt)) return;
            out.push(idx === 0 && speaker ? `${speaker}: ${txt}` : txt);
          });
        } else {
          const txt = cleanPlainLine(turn.textContent || '');
          if (txt && !isBoilerplateParagraph(txt)) out.push(txt);
        }
      }
    }
    if (out.join('\n').length >= 600) return out;
  }

  return extractParagraphsFromElement(root);
}

function extractGenericTranscriptFromHtml(
  html: string,
  isDedicatedTranscriptUrl = false
): HtmlTranscriptExtraction {
  const doc = parseHtmlDocument(html);
  if (!doc) return { paragraphs: [], sourceKind: 'fallback-article' };

  // 1. Dedicated transcript container
  const transcriptSelectors = [
    '[class*="transcript-content"]',
    '[class*="transcript_content"]',
    '[id*="transcript"]',
    '[class*="transcript"]',
    '.episode-transcript',
    '.podcast-transcript',
  ];
  for (const sel of transcriptSelectors) {
    const candidates = Array.from(doc.querySelectorAll(sel));
    for (const el of candidates) {
      const paras = extractParagraphsFromElement(el);
      if (paras.join('\n').length >= 700) {
        return { paragraphs: paras, sourceKind: 'official-transcript' };
      }
    }
  }

  // 2. Content after a "Transcript" heading
  const afterHeading = extractAfterTranscriptHeading(doc);
  if (afterHeading.join('\n').length >= 400) {
    return { paragraphs: afterHeading, sourceKind: 'official-transcript' };
  }

  // 3. Main article body (used by episode pages or dedicated transcript pages)
  const articleSelectors = [
    '.body.markup',
    '.entry-content',
    '.post-content',
    '.article-content',
    '.widget-richtext',
    'article',
    'main',
  ];
  for (const sel of articleSelectors) {
    const el = doc.querySelector(sel);
    if (!el) continue;
    const paras = extractParagraphsFromElement(el);
    if (paras.join('\n').length >= 400) {
      return {
        paragraphs: paras,
        sourceKind: isDedicatedTranscriptUrl ? 'official-transcript' : 'fallback-article',
      };
    }
  }

  return { paragraphs: [], sourceKind: 'fallback-article' };
}

function findTranscriptSubpageLink(html: string, baseUrl: string): string {
  const doc = parseHtmlDocument(html);
  if (!doc) return '';
  const links = Array.from(doc.querySelectorAll('a[href]'));
  for (const a of links) {
    const href = (a.getAttribute('href') || '').trim();
    const text = (a.textContent || '').trim().toLowerCase();
    if (!href || href.startsWith('#') || href.startsWith('javascript:')) continue;
    if (
      href.toLowerCase().includes('transcript') ||
      text === 'transcript' ||
      text.includes('read transcript') ||
      text.includes('full transcript') ||
      text.includes('view transcript')
    ) {
      const resolved = resolveUrlSafe(href, baseUrl);
      if (resolved && resolved !== baseUrl) {
        return resolved;
      }
    }
  }
  return '';
}

// ============================================================================
// CBS 60 Minutes Full-Episode Multi-Segment Transcript Resolver
// ============================================================================

const CBS60_RSS_URL = 'https://www.cbsnews.com/latest/rss/60-minutes';
const CBS60_HOME_URL = 'https://www.cbsnews.com/60-minutes/';
const CBS60_CACHE_TTL_MS = 2 * 60 * 1000;

const CBS60_STOP_WORDS = new Set([
  'minutes',
  'minute',
  'cbs',
  'news',
  'correspondent',
  'producer',
  'producers',
  'associate',
  'edited',
  'reports',
  'report',
  'reporting',
  'story',
  'stories',
  'segment',
  'double',
  'length',
  'interview',
  'speaks',
  'sits',
  'down',
  'about',
  'their',
  'there',
  'where',
  'which',
  'these',
  'those',
  'after',
  'before',
  'world',
  'america',
  'american',
  'years',
  'year',
  'million',
  'billion',
  'people',
  'could',
  'would',
  'should',
  'being',
  'through',
  'including',
  'percent',
  'since',
  'while',
  'under',
  'first',
  'part',
  'into',
  'from',
  'with',
  'that',
  'this',
  'have',
  'been',
  'were',
  'more',
  'most',
  'some',
  'many',
  'such',
  'over',
  'also',
  'what',
  'when',
  'they',
  'them',
  'than',
  'then',
  'only',
  'very',
  'just',
  'still',
  'back',
  'much',
  'other',
  'each',
  'both',
  'transcript',
  'extended',
  'sunday',
  'broadcast',
  'learn',
  'choices',
  'megaphone',
]);

interface Cbs60ExpectedSegment {
  title: string;
  summary: string;
  strongKeywords: Set<string>;
  keywords: Set<string>;
}

interface Cbs60BroadcastInfo {
  broadcastDateMs: number;
  segments: Cbs60ExpectedSegment[];
}

interface Cbs60CatalogCandidate {
  url: string;
  title: string;
  description: string;
  pubDateMs: number;
  isTranscript: boolean;
  tokens: Set<string>;
}

interface Cbs60CacheEntry {
  fetchedAt: number;
  items: Cbs60CatalogCandidate[];
}

const cbs60IndexCache = new Map<string, Cbs60CacheEntry>();

function isCbs60FullBroadcast(episode: NativeRssEpisodeItem): boolean {
  const title = (episode.title || '').trim();
  if (!title) return false;
  if (/^\s*(?:extended\s+interview|bonus|preview|trailer|overtime|promo)\b/i.test(title)) {
    return false;
  }
  return /^\s*\d{1,2}\/\d{1,2}\/\d{4}\s*:\s*\S/.test(title);
}

function extractCbs60KeywordSets(
  segTitle: string,
  segSummary: string
): { strongKeywords: Set<string>; keywords: Set<string> } {
  const strongKeywords = new Set<string>();
  const keywords = new Set<string>();

  for (const w of normalizeWordsForComparison(segTitle)) {
    if (w.length >= 3 && !CBS60_STOP_WORDS.has(w)) {
      strongKeywords.add(w);
      keywords.add(w);
    }
  }

  // Capitalized mid-sentence proper nouns / names / acronyms in summary carry high disambiguation power
  const properMatches = segSummary.match(/\b[A-Z][A-Za-z0-9'-]{2,}\b/g) || [];
  for (const raw of properMatches) {
    const w = raw.toLowerCase().replace(/^['-]+|['-]+$/g, '');
    if (w.length >= 4 && !CBS60_STOP_WORDS.has(w)) {
      strongKeywords.add(w);
      keywords.add(w);
    }
  }

  for (const w of normalizeWordsForComparison(segSummary)) {
    if (w.length >= 4 && !CBS60_STOP_WORDS.has(w)) {
      keywords.add(w);
    }
  }

  return { strongKeywords, keywords };
}

function parseCbs60BroadcastInfo(episode: NativeRssEpisodeItem): Cbs60BroadcastInfo | null {
  const title = (episode.title || '').trim();
  const m = title.match(/^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s*:\s*(.+)$/);
  if (!m) return null;

  const month = Number(m[1]);
  const day = Number(m[2]);
  const year = Number(m[3]);
  const restTitle = m[4].trim();
  // Broadcast airs Sunday evening US Eastern (~00:00 UTC Monday)
  const broadcastDateMs = Date.UTC(year, month - 1, day, 23, 0, 0);

  const rawTitleParts = (restTitle.includes(';') ? restTitle.split(';') : restTitle.split(','))
    .map((p) => cleanPlainLine(p))
    .filter((p) => p.length >= 2);

  // Extract segment paragraphs from RSS HTML description in exact broadcast order
  const descRaw = episode.description || '';
  const descParas: Array<{ heading: string; text: string }> = [];
  const pMatches = [...descRaw.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)];
  const rawBlocks =
    pMatches.length > 0
      ? pMatches.map((pm) => pm[1])
      : descRaw
          .split(/\n{2,}/)
          .map((s) => s.trim())
          .filter(Boolean);

  for (const blockHtml of rawBlocks) {
    const plain = cleanPlainLine(blockHtml);
    if (!plain || plain.length < 40) continue;
    if (/learn more about your ad choices|megaphone\.fm\/adchoices|podcastchoices\.com/i.test(plain)) {
      continue;
    }
    let heading = '';
    const strongLead = blockHtml.match(/^\s*<(?:strong|b)[^>]*>([\s\S]*?)<\/(?:strong|b)>\s*[–—\-:]/i);
    if (strongLead) {
      heading = cleanPlainLine(strongLead[1]);
    }
    descParas.push({ heading, text: plain });
  }

  const segments: Cbs60ExpectedSegment[] = [];
  if (rawTitleParts.length > 0 && descParas.length === rawTitleParts.length) {
    for (let i = 0; i < rawTitleParts.length; i++) {
      const segTitle = rawTitleParts[i];
      const segSummary = descParas[i].text;
      const { strongKeywords, keywords } = extractCbs60KeywordSets(segTitle, segSummary);
      segments.push({ title: segTitle, summary: segSummary, strongKeywords, keywords });
    }
  } else if (descParas.length >= 2 && descParas.length <= 4) {
    for (let i = 0; i < descParas.length; i++) {
      const segTitle = rawTitleParts[i] || descParas[i].heading || `Segment ${i + 1}`;
      const segSummary = descParas[i].text;
      const { strongKeywords, keywords } = extractCbs60KeywordSets(segTitle, segSummary);
      segments.push({ title: segTitle, summary: segSummary, strongKeywords, keywords });
    }
  } else {
    for (let i = 0; i < rawTitleParts.length; i++) {
      const segTitle = rawTitleParts[i];
      const segSummary = descParas[i]?.text || '';
      const { strongKeywords, keywords } = extractCbs60KeywordSets(segTitle, segSummary);
      segments.push({ title: segTitle, summary: segSummary, strongKeywords, keywords });
    }
  }

  if (segments.length === 0) return null;
  return { broadcastDateMs, segments };
}

function normalizeCbs60NewsUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim().split(/[?#]/)[0];
  if (!trimmed) return '';
  const full = trimmed.startsWith('http')
    ? trimmed
    : trimmed.startsWith('/')
      ? `https://www.cbsnews.com${trimmed}`
      : '';
  if (!/^https:\/\/www\.cbsnews\.com\/news\/[a-z0-9-]+\/?$/i.test(full)) return '';
  return full.endsWith('/') ? full : `${full}/`;
}

function isUsableCbs60CandidateUrl(url: string): boolean {
  if (!url) return false;
  if (!/-60-minutes(?:-transcript)?\/$/i.test(url)) return false;
  if (/\/(?:about-us|60-minutes-secure-tip-system|.*-preview|.*-takeaways)-/i.test(url)) {
    return false;
  }
  if (/-(?:preview|takeaways)-60-minutes\/$/i.test(url)) return false;
  if (/\/about-us-60-minutes\/$/i.test(url)) return false;
  return true;
}

function buildCbs60CandidateTokens(url: string, title: string, description: string): Set<string> {
  const slugPart = (url.match(/\/news\/([^/]+)\/?$/i)?.[1] || '').replace(/-/g, ' ');
  const combined = `${slugPart} ${title} ${description}`;
  const tokens = new Set<string>();
  for (const w of normalizeWordsForComparison(combined)) {
    if (w.length >= 3 && !CBS60_STOP_WORDS.has(w)) {
      tokens.add(w);
    }
  }
  return tokens;
}

function parseCbs60RssCandidates(xmlText: string): Cbs60CatalogCandidate[] {
  const out: Cbs60CatalogCandidate[] = [];
  const seen = new Set<string>();
  const itemMatches = [...xmlText.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)];
  for (const im of itemMatches) {
    const block = im[1];
    const rawLink = (block.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i)?.[1] || '').trim();
    const url = normalizeCbs60NewsUrl(rawLink);
    if (!isUsableCbs60CandidateUrl(url) || seen.has(url)) continue;
    seen.add(url);

    const rawTitle =
      block.match(/<title\b[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i)?.[1] || '';
    const rawDesc =
      block.match(/<description\b[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/description>/i)?.[1] ||
      '';
    const rawPubDate = (block.match(/<pubDate\b[^>]*>([\s\S]*?)<\/pubDate>/i)?.[1] || '').trim();
    const pubDateMs = Date.parse(rawPubDate);

    const title = cleanPlainLine(rawTitle);
    const description = cleanPlainLine(rawDesc);
    const isTranscript = /-60-minutes-transcript\/$/i.test(url);

    out.push({
      url,
      title,
      description,
      pubDateMs: Number.isFinite(pubDateMs) && pubDateMs > 0 ? pubDateMs : 0,
      isTranscript,
      tokens: buildCbs60CandidateTokens(url, title, description),
    });
  }
  return out;
}

function parseCbs60HomeCandidates(htmlText: string): Cbs60CatalogCandidate[] {
  const titleByUrl = new Map<string, string>();
  const doc = parseHtmlDocument(htmlText);
  if (doc) {
    for (const a of Array.from(doc.querySelectorAll('a[href*="/news/"]'))) {
      const url = normalizeCbs60NewsUrl(a.getAttribute('href') || '');
      if (!isUsableCbs60CandidateUrl(url)) continue;
      const anchorText = cleanPlainLine(a.textContent || '');
      if (anchorText.length >= 8 && (!titleByUrl.has(url) || anchorText.length > (titleByUrl.get(url)?.length || 0))) {
        titleByUrl.set(url, anchorText);
      } else if (!titleByUrl.has(url)) {
        titleByUrl.set(url, '');
      }
    }
  }

  // Also scan raw HTML/JSON for any relative or absolute /news/...-60-minutes(-transcript)/ URLs
  for (const m of htmlText.matchAll(/(?:https:\/\/www\.cbsnews\.com)?\/news\/[a-z0-9-]+\//gi)) {
    const url = normalizeCbs60NewsUrl(m[0]);
    if (isUsableCbs60CandidateUrl(url) && !titleByUrl.has(url)) {
      titleByUrl.set(url, '');
    }
  }

  const out: Cbs60CatalogCandidate[] = [];
  for (const [url, title] of titleByUrl.entries()) {
    const isTranscript = /-60-minutes-transcript\/$/i.test(url);
    out.push({
      url,
      title,
      description: '',
      pubDateMs: 0,
      isTranscript,
      tokens: buildCbs60CandidateTokens(url, title, ''),
    });
  }
  return out;
}

async function fetchCbs60IndexSource(
  sourceUrl: string,
  kind: 'rss' | 'home',
  signal?: AbortSignal
): Promise<Cbs60CatalogCandidate[]> {
  const now = Date.now();
  const cached = cbs60IndexCache.get(sourceUrl);
  if (cached && now - cached.fetchedAt < CBS60_CACHE_TTL_MS) {
    return cached.items;
  }
  const res = await fetchRemoteText(sourceUrl, signal);
  if (!res.ok || !res.text) return cached?.items || [];
  const items =
    kind === 'rss' ? parseCbs60RssCandidates(res.text) : parseCbs60HomeCandidates(res.text);
  cbs60IndexCache.set(sourceUrl, { fetchedAt: now, items });
  return items;
}

function mergeCbs60Candidates(
  primary: Cbs60CatalogCandidate[],
  secondary: Cbs60CatalogCandidate[]
): Cbs60CatalogCandidate[] {
  const byUrl = new Map<string, Cbs60CatalogCandidate>();
  for (const c of primary) {
    byUrl.set(c.url, c);
  }
  for (const c of secondary) {
    const existing = byUrl.get(c.url);
    if (!existing) {
      byUrl.set(c.url, c);
    } else if (!existing.title && c.title) {
      const mergedTokens = new Set<string>([...existing.tokens, ...c.tokens]);
      byUrl.set(c.url, { ...existing, title: c.title, tokens: mergedTokens });
    }
  }
  return Array.from(byUrl.values());
}

function scoreCbs60CandidateForSegment(
  seg: Cbs60ExpectedSegment,
  cand: Cbs60CatalogCandidate,
  broadcastDateMs: number
): number {
  // Reject candidates whose known publication date is far from this broadcast
  if (broadcastDateMs > 0 && cand.pubDateMs > 0) {
    const deltaDays = Math.abs(cand.pubDateMs - broadcastDateMs) / (24 * 3600 * 1000);
    if (deltaDays > 4.5) return -1;
  }

  let score = 0;
  let strongHits = 0;
  let totalHits = 0;

  for (const kw of seg.keywords) {
    if (cand.tokens.has(kw)) {
      totalHits++;
      if (seg.strongKeywords.has(kw)) {
        strongHits++;
        score += 3;
      } else {
        score += 1.5;
      }
    }
  }

  // Require meaningful topical match (at least 1 strong proper-noun/title hit or 2+ keyword hits)
  if (strongHits === 0 && totalHits < 2) return 0;
  if (score < 3) return 0;

  // Prefer direct transcript pages over story pages when keyword scores tie or are close
  if (cand.isTranscript) {
    score += 2;
  }
  if (broadcastDateMs > 0 && cand.pubDateMs > 0) {
    const deltaDays = Math.abs(cand.pubDateMs - broadcastDateMs) / (24 * 3600 * 1000);
    if (deltaDays <= 1.5) score += 1;
  }

  return score;
}

function extractCbs60DatePublishedMs(html: string): number {
  const m =
    html.match(/"datePublished"\s*:\s*"([^"]+)"/i) ||
    html.match(/<meta[^>]+property=["']article:published_time["'][^>]+content=["']([^"']+)["']/i);
  if (!m) return 0;
  const ms = Date.parse(m[1]);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

function extractCbs60TranscriptUrlFromStoryHtml(html: string): string {
  const matches = [
    ...html.matchAll(/(?:https:\/\/www\.cbsnews\.com)?\/news\/[a-z0-9-]+-60-minutes-transcript\//gi),
  ];
  for (const m of matches) {
    const normalized = normalizeCbs60NewsUrl(m[0]);
    if (normalized) return normalized;
  }
  return '';
}

const CBS60_CHROME_PARAGRAPH_PATTERNS = [
  /^the following script is from\b/i,
  /^first published on\b/i,
  /^watch(?:\s+the)?\s+(?:video|full|60 minutes)/i,
  /^more from cbs news\b/i,
  /^in:\s*/i,
  /^©\s*\d{4}\s*cbs/i,
  /^get breaking news\b/i,
  /^sign up for the\b/i,
];

function isCbs60ChromeParagraph(text: string): boolean {
  if (isBoilerplateParagraph(text)) return true;
  const t = text.trim();
  return CBS60_CHROME_PARAGRAPH_PATTERNS.some((re) => re.test(t));
}

function extractCbs60TranscriptFromHtml(html: string): string[] {
  const doc = parseHtmlDocument(html);
  if (doc) {
    const container =
      doc.querySelector('section.content__body') ||
      doc.querySelector('[class*="content__body"]') ||
      doc.querySelector('article') ||
      doc.body;
    if (container) {
      const clone = container.cloneNode(true) as Element;
      removeNoiseElements(clone);
      const cbsNoiseSelectors = [
        'figure',
        '.embed',
        '[class*="embed"]',
        '[class*="related"]',
        '[class*="newsletter"]',
        '[class*="promo"]',
        '[class*="content-footer"]',
        '[class*="content__tags"]',
        '[class*="video"]',
        '.ad-unit',
        '.ad-slot',
        '[class^="ad-"]',
        '[class*=" ad-"]',
      ];
      for (const sel of cbsNoiseSelectors) {
        try {
          clone.querySelectorAll(sel).forEach((el) => el.remove());
        } catch {
          // ignore
        }
      }
      const paras: string[] = [];
      for (const p of Array.from(clone.querySelectorAll('p'))) {
        const text = cleanPlainLine(p.textContent || '');
        if (!text || isCbs60ChromeParagraph(text)) continue;
        paras.push(text);
      }
      if (paras.length > 0) return paras;
    }
  }

  // Fallback regex extraction when DOMParser is unavailable
  const bodyMatch = html.match(/<section[^>]*class="[^"]*content__body[^"]*"[^>]*>([\s\S]*?)<\/section>/i);
  if (!bodyMatch) return [];
  const cleanedBody = bodyMatch[1]
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<figure[\s\S]*?<\/figure>/gi, ' ')
    .replace(/<aside[\s\S]*?<\/aside>/gi, ' ');
  const paras: string[] = [];
  for (const pm of cleanedBody.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
    const text = cleanPlainLine(pm[1]);
    if (!text || isCbs60ChromeParagraph(text)) continue;
    paras.push(text);
  }
  return paras;
}

const GUARDIAN_LONG_READ_RSS_URL = 'https://www.theguardian.com/news/series/the-long-read/rss';

const GUARDIAN_BOILERPLATE_PATTERNS: RegExp[] = [
  /^skip past newsletter promotion/i,
  /^after newsletter promotion/i,
  /^privacy notice:\s*newsletters may contain/i,
  /^follow guardian long read/i,
  /^find all our (?:long reads|stories)/i,
  /^explore more on these topics/i,
  /^this article was amended on /i,
  /^most viewed$/i,
  /^\[?listen to (?:our|this) .*podcast/i,
  /^sign up (?:for|to) .*newsletter/i,
];

function isGuardianWrittenArticleUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl.trim());
    if (!/(^|\.)theguardian\.com$/i.test(u.hostname)) return false;
    const p = u.pathname.toLowerCase();
    if (
      /\/audio\/|\/podcast|\/series\/|\/profile\/|\/support|\/subscribe|\/help|\/email-newsletters|\/info\//.test(
        p
      )
    ) {
      return false;
    }
    return /\/20\d{2}\//.test(p);
  } catch {
    return false;
  }
}

function isGuardianAudioEpisodeUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl.trim());
    if (!/(^|\.)theguardian\.com$/i.test(u.hostname)) return false;
    const p = u.pathname.toLowerCase();
    return /\/audio\/20\d{2}\//.test(p);
  } catch {
    return false;
  }
}

function normalizeGuardianMatchTokens(rawTitle: string): string[] {
  const cleaned = (rawTitle || '')
    .replace(/^the\s+audio\s+long\s+read\s*[:\-–—]\s*/i, '')
    .replace(/^audio\s+long\s+read\s*[:\-–—]\s*/i, '')
    .replace(/^(?:best\s+of\s+20\d{2}|from\s+the\s+archive|classic|encore)\s*[:\-–—]\s*/i, '')
    .replace(/\s*[–—-]\s*podcast\s*$/i, '')
    .replace(/\s*\|\s*the\s+guardian\s*$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  const stop = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'how', 'why', 'what', 'who', 'are', 'was', 'has', 'have', 'into', 'over', 'about', 'after', 'before', 'your', 'our', 'their', 'podcast']);
  return Array.from(new Set(cleaned.split(' ').filter((w) => w.length >= 3 && !stop.has(w))));
}

function scoreGuardianTitleMatch(episodeTitle: string, candidateTitle: string): number {
  const a = normalizeGuardianMatchTokens(episodeTitle);
  const b = normalizeGuardianMatchTokens(candidateTitle);
  if (a.length === 0 || b.length === 0) return 0;
  const setB = new Set(b);
  let overlap = 0;
  for (const w of a) {
    if (setB.has(w)) overlap++;
  }
  const minLen = Math.min(a.length, b.length);
  if (overlap < 2 && overlap < minLen) return 0;
  return overlap / minLen;
}

function extractGuardianArticleFromHtml(
  html: string,
  baseUrl: string,
  episodeTitle: string
): { paragraphs: string[]; linkedArticleUrls: string[] } {
  const doc = parseHtmlDocument(html);
  if (!doc) return { paragraphs: [], linkedArticleUrls: [] };

  const linkedCandidates: Array<{ url: string; score: number }> = [];
  const seenUrls = new Set<string>();
  const linkScope = doc.querySelector('#maincontent') || doc.querySelector('main') || doc.body;
  if (linkScope) {
    const anchors = Array.from(linkScope.querySelectorAll('a[href]'));
    for (const a of anchors) {
      const resolved = resolveUrlSafe(a.getAttribute('href') || '', baseUrl);
      if (!resolved || seenUrls.has(resolved) || !isGuardianWrittenArticleUrl(resolved)) continue;
      seenUrls.add(resolved);
      const anchorText = cleanPlainLine(a.textContent || '');
      const parentText = cleanPlainLine(a.closest('p, li')?.textContent || '');
      let score = 0;
      if (/read\s+(?:the\s+)?(?:original\s+)?(?:text\s+version|written\s+version|article|story|piece|full\s+article)|text\s+version\s+here|read\s+it\s+here|original\s+long\s+read/i.test(anchorText)) {
        score += 6;
      } else if (/read\s+(?:the\s+)?(?:original\s+)?(?:text\s+version|written\s+version|article|story|piece|full\s+article)|published\s+(?:in|on)|you\s+can\s+read/i.test(parentText)) {
        score += 3.5;
      }
      score += scoreGuardianTitleMatch(episodeTitle, anchorText) * 4;
      const slugMatch = scoreGuardianTitleMatch(
        episodeTitle,
        resolved.split('/').filter(Boolean).pop()?.replace(/-/g, ' ') || ''
      );
      score += slugMatch * 4;
      if (score >= 1.5) {
        linkedCandidates.push({ url: resolved, score });
      }
    }
  }
  linkedCandidates.sort((a, b) => b.score - a.score);

  const selectors = [
    '#maincontent [data-gu-name="body"]',
    '[data-gu-name="body"]',
    '.article-body-commercial-selector',
    '#maincontent',
    'article',
    'main',
  ];
  let container: Element | null = null;
  for (const sel of selectors) {
    const el = doc.querySelector(sel);
    if (el && (el.textContent || '').trim().length >= 300) {
      container = el;
      break;
    }
  }

  const paragraphs: string[] = [];
  if (container) {
    const clone = container.cloneNode(true) as Element;
    clone
      .querySelectorAll(
        [
          'script',
          'style',
          'noscript',
          'iframe',
          'svg',
          'canvas',
          'form',
          'button',
          'nav',
          'header',
          'footer',
          'aside',
          'figcaption',
          '[aria-hidden="true"]',
          '[data-component="rich-link"]',
          '[data-spacefinder-role="richLink"]',
          '[data-gu-name="lines"]',
          '[data-gu-name="media"]',
          '[data-gu-name="meta"]',
          '.element-embed',
          '.element-rich-link',
          '.submeta',
          '.ad',
          '.ads',
          '.newsletter',
          '.donate',
          '.donation',
        ].join(', ')
      )
      .forEach((el) => el.remove());

    const rawParas = extractParagraphsFromElement(clone);
    const seen = new Set<string>();
    for (const p of rawParas) {
      const cleaned = cleanPlainLine(p);
      if (!cleaned) continue;
      if (isBoilerplateParagraph(cleaned)) continue;
      if (GUARDIAN_BOILERPLATE_PATTERNS.some((re) => re.test(cleaned))) continue;
      if (seen.has(cleaned) && cleaned.length < 40) continue;
      seen.add(cleaned);
      paragraphs.push(cleaned);
    }
  }

  return {
    paragraphs,
    linkedArticleUrls: linkedCandidates.slice(0, 4).map((c) => c.url),
  };
}

async function findGuardianLongReadUrlFromSeriesRss(
  episodeTitle: string,
  signal?: AbortSignal
): Promise<string> {
  const res = await fetchRemoteText(GUARDIAN_LONG_READ_RSS_URL, signal);
  if (!res.ok || !res.text) return '';
  const doc = new DOMParser().parseFromString(res.text, 'text/xml');
  if (doc.querySelector('parsererror')) return '';
  const items = Array.from(doc.querySelectorAll('item'));
  let bestUrl = '';
  let bestScore = 0;
  for (const item of items) {
    const link = cleanPlainLine(item.querySelector('link')?.textContent || '');
    const title = cleanPlainLine(item.querySelector('title')?.textContent || '');
    const isWritten = isGuardianWrittenArticleUrl(link);
    const isAudioEp = isGuardianAudioEpisodeUrl(link);
    if (!link || !title || (!isWritten && !isAudioEp)) continue;
    const rawScore = scoreGuardianTitleMatch(episodeTitle, title);
    const effectiveScore = rawScore + (isWritten ? 0.05 : 0);
    if (rawScore >= 0.6 && effectiveScore > bestScore) {
      bestScore = effectiveScore;
      bestUrl = link;
    }
  }
  return bestUrl;
}

export async function extractEpisodeTranscript(
  podcast: CuratedPodcastInfo,
  episode: NativeRssEpisodeItem,
  signal?: AbortSignal
): Promise<ExtractedEpisodeTranscript> {
  if (isPromoTrailerEpisode(episode)) {
    return { found: false, content: '', reason: 'trailer' };
  }
  if (podcast.strategy === 'cbs60' && !isCbs60FullBroadcast(episode)) {
    return { found: false, content: '', reason: 'trailer' };
  }

  const durationInfo = estimateEpisodeDurationSec(podcast, episode);
  const estimatedDurationSec = durationInfo.durationSec;
  const isNarrativeHeavy = NARRATIVE_OR_MUSIC_HEAVY_PODCAST_IDS.has(podcast.id);
  const minChars =
    estimatedDurationSec < 180
      ? Math.min(podcast.minTranscriptChars ?? 850, 500)
      : podcast.minTranscriptChars ?? 850;
  const header = formatEpisodeHeader(podcast.name, episode);
  let rejectedAsIncomplete = false;

  const acceptIfValid = (
    content: string,
    sourceKind: TranscriptSourceKind,
    options?: {
      anchors?: AudioSubtitleAnchor[];
      subtitleFileName?: string;
      paragraphs?: string[];
      lastCueEndSec?: number;
    }
  ): ExtractedEpisodeTranscript | null => {
    const bodyOnly = content.startsWith(header.trim())
      ? content.slice(header.trim().length).trim()
      : content.trim();
    if (!bodyOnly) return null;

    // Reject obvious bot-block / login walls
    if (
      /enable javascript|checking your browser|cloudflare|please sign in to read/i.test(
        bodyOnly.slice(0, 600)
      ) &&
      bodyOnly.length < 2200
    ) {
      return null;
    }

    if (bodyOnly.length < minChars) {
      if (bodyOnly.length >= 60) rejectedAsIncomplete = true;
      return null;
    }

    // Reject text that is merely a copy/variant of the RSS episode summary
    if (isLikelyDescriptionDuplicate(bodyOnly, episode.description, estimatedDurationSec)) {
      rejectedAsIncomplete = true;
      return null;
    }

    // Spoken word count vs. effective speech duration (deducting intro/outro/ad buffer)
    const wordCount = countSpokenWords(bodyOnly);
    const minAbsWords =
      estimatedDurationSec < 180 ? 120 : estimatedDurationSec < 300 ? 220 : 380;
    if (wordCount < minAbsWords) {
      rejectedAsIncomplete = true;
      return null;
    }

    const adBufferSec = Math.min(estimatedDurationSec * 0.15, 180);
    const effectiveMin = Math.max(2, (estimatedDurationSec - adBufferSec) / 60);
    const minWpm =
      sourceKind === 'fallback-article'
        ? isNarrativeHeavy
          ? 55
          : 70
        : isNarrativeHeavy
          ? 40
          : 45;
    const wpm = wordCount / effectiveMin;
    if (wpm < minWpm) {
      rejectedAsIncomplete = true;
      return null;
    }

    // For timed captions with authoritative RSS duration, ensure timestamps cover >= 70% of episode
    if (
      sourceKind === 'official-timed' &&
      !durationInfo.isEstimated &&
      estimatedDurationSec >= 180 &&
      typeof options?.lastCueEndSec === 'number' &&
      options.lastCueEndSec > 0 &&
      options.lastCueEndSec < estimatedDurationSec * 0.7
    ) {
      rejectedAsIncomplete = true;
      return null;
    }

    // For generic article fallbacks on full-length episodes, require transcript-like paragraph/speaker structure
    if (sourceKind === 'fallback-article' && estimatedDurationSec >= 300) {
      const paras =
        options?.paragraphs && options.paragraphs.length > 0
          ? options.paragraphs
          : bodyOnly.split(/\n{2,}/);
      if (!hasTranscriptStructure(paras, estimatedDurationSec)) {
        rejectedAsIncomplete = true;
        return null;
      }
    }

    const anchors = options?.anchors;
    return {
      found: true,
      content,
      subtitleAnchors: anchors && anchors.length >= 2 ? anchors : undefined,
      subtitleFileName:
        anchors && anchors.length >= 2 ? options?.subtitleFileName || '播客官方字幕' : undefined,
    };
  };

  // Stage 1: Standard Podcasting 2.0 <podcast:transcript> tag (best quality + exact timestamps!)
  if (episode.transcriptUrl) {
    const res = await fetchRemoteText(episode.transcriptUrl, signal);
    if (res.ok && res.text) {
      const ct = `${episode.transcriptType || ''} ${res.contentType || ''} ${episode.transcriptUrl}`.toLowerCase();
      if (ct.includes('vtt') || ct.includes('srt') || ct.includes('subrip') || /^WEBVTT/i.test(res.text.trim())) {
        const parsed = parseVttOrSrtTranscript(res.text, header);
        const accepted = acceptIfValid(parsed.content, 'official-timed', {
          anchors: parsed.anchors,
          subtitleFileName: '官方时间戳字幕',
          lastCueEndSec: parsed.lastCueEndSec,
        });
        if (accepted) return accepted;
      } else if (ct.includes('json') || res.text.trim().startsWith('{')) {
        const parsed = parseJsonTranscript(res.text, header);
        const accepted = acceptIfValid(parsed.content, 'official-timed', {
          anchors: parsed.anchors,
          subtitleFileName: '官方时间戳文稿',
          lastCueEndSec: parsed.lastCueEndSec,
        });
        if (accepted) return accepted;
      } else if (ct.includes('html') || /<html|<body|<p\b/i.test(res.text.slice(0, 500))) {
        const extractedHtml = extractGenericTranscriptFromHtml(res.text, true);
        const built = buildParagraphDocWithInlineTimestamps(header, extractedHtml.paragraphs);
        const accepted = acceptIfValid(built.content, 'official-transcript', {
          anchors: built.anchors,
          subtitleFileName: '官方文稿时间戳',
          paragraphs: extractedHtml.paragraphs,
        });
        if (accepted) return accepted;
      } else {
        const paras = res.text
          .replace(/\r\n?/g, '\n')
          .split(/\n{2,}/)
          .map((p) => cleanPlainLine(p))
          .filter((p) => p && !isBoilerplateParagraph(p));
        const built = buildParagraphDocWithInlineTimestamps(header, paras);
        const accepted = acceptIfValid(built.content, 'official-transcript', {
          anchors: built.anchors,
          subtitleFileName: '官方文稿时间戳',
          paragraphs: paras,
        });
        if (accepted) return accepted;
      }
    }
  }

  const descLinks = extractLinksFromText(episode.description || '');
  const primaryLink = (episode.link || '').trim();

  // Stage 2: Podcast-specific official transcript extractors
  if (podcast.strategy === 'npr') {
    const candidateSources = [primaryLink, ...descLinks];
    let storyId = '';
    for (const u of candidateSources) {
      const m = u.match(/npr\.org\/(?:[^/]+\/)*(?:nx-s1-\d+|\d{6,12})/i);
      if (m) {
        const idMatch = m[0].match(/(nx-s1-\d+|\d{6,12})$/i);
        if (idMatch) {
          storyId = idMatch[1];
          break;
        }
      }
    }

    if (storyId) {
      const trRes = await fetchRemoteText(`https://www.npr.org/transcripts/${storyId}`, signal);
      if (trRes.ok && trRes.text) {
        const extractedHtml = extractNprTranscriptFromHtml(trRes.text, true);
        const built = buildParagraphDocWithInlineTimestamps(header, extractedHtml.paragraphs);
        const accepted = acceptIfValid(built.content, extractedHtml.sourceKind, {
          anchors: built.anchors,
          paragraphs: extractedHtml.paragraphs,
        });
        if (accepted) return accepted;
      }
    }

    // Program-level NPR shows (Fresh Air, Wait Wait... Don't Tell Me!) emit show-wrapper links (`no-transcript`)
    // in podcast RSS; resolve that broadcast date's ordered segment/episode IDs from the official NPR program archive.
    const archiveProgramSlug = NPR_PROGRAM_ARCHIVE_SLUGS[podcast.id];
    if (archiveProgramSlug) {
      const targetDate = extractNprEpisodeDateStr(episode);
      const archiveHtml = await fetchNprProgramArchiveHtml(archiveProgramSlug, targetDate, signal);
      if (archiveHtml) {
        const segments = parseNprProgramArchiveSegments(
          archiveHtml,
          targetDate,
          episode.title
        ).filter((s) => s.storyId !== storyId);

        if (segments.length > 0) {
          const combinedParagraphs: string[] = [];
          let fetchedSegmentCount = 0;

          for (const seg of segments.slice(0, 6)) {
            if (signal?.aborted) break;
            const segRes = await fetchRemoteText(
              `https://www.npr.org/transcripts/${seg.storyId}`,
              signal
            );
            if (!segRes.ok || !segRes.text) continue;
            const segExtracted = extractNprTranscriptFromHtml(segRes.text, true);
            if (
              segExtracted.sourceKind !== 'official-transcript' ||
              segExtracted.paragraphs.join('\n').length < 300
            ) {
              continue;
            }
            if (segments.length > 1 && seg.title) {
              combinedParagraphs.push(seg.title);
            }
            for (const p of segExtracted.paragraphs) {
              combinedParagraphs.push(p);
            }
            fetchedSegmentCount++;
          }

          if (fetchedSegmentCount > 0 && combinedParagraphs.length > 0) {
            const built = buildParagraphDocWithInlineTimestamps(header, combinedParagraphs);
            const accepted = acceptIfValid(built.content, 'official-transcript', {
              anchors: built.anchors,
              paragraphs: combinedParagraphs,
            });
            if (accepted) return accepted;
          }
        }
      }
    }

    const pageUrl = primaryLink || descLinks.find((u) => u.includes('npr.org')) || '';
    if (pageUrl) {
      const pageRes = await fetchRemoteText(pageUrl, signal);
      if (pageRes.ok && pageRes.text) {
        const subLink = findTranscriptSubpageLink(pageRes.text, pageRes.finalUrl || pageUrl);
        if (subLink) {
          const subRes = await fetchRemoteText(subLink, signal);
          if (subRes.ok && subRes.text) {
            const extractedHtml = extractNprTranscriptFromHtml(subRes.text, true);
            const built = buildParagraphDocWithInlineTimestamps(header, extractedHtml.paragraphs);
            const accepted = acceptIfValid(built.content, extractedHtml.sourceKind, {
              anchors: built.anchors,
              paragraphs: extractedHtml.paragraphs,
            });
            if (accepted) return accepted;
          }
        }
        const extractedHtml = extractNprTranscriptFromHtml(pageRes.text, false);
        const built = buildParagraphDocWithInlineTimestamps(header, extractedHtml.paragraphs);
        const accepted = acceptIfValid(built.content, extractedHtml.sourceKind, {
          anchors: built.anchors,
          paragraphs: extractedHtml.paragraphs,
        });
        if (accepted) return accepted;
      }
    }
    return { found: false, content: '', reason: rejectedAsIncomplete ? 'incomplete' : 'not-found' };
  }

  if (podcast.strategy === 'hiddenbrain') {
    const triedUrls = new Set<string>();
    const tryHiddenBrainPage = async (url: string): Promise<ExtractedEpisodeTranscript | null> => {
      const cleanUrl = url.trim();
      if (!cleanUrl || triedUrls.has(cleanUrl)) return null;
      triedUrls.add(cleanUrl);
      const pageRes = await fetchRemoteText(cleanUrl, signal);
      if (!pageRes.ok || !pageRes.text) return null;

      const extractedHtml = extractHiddenBrainTranscriptFromHtml(pageRes.text);
      if (extractedHtml.paragraphs.length > 0) {
        const built = buildParagraphDocWithInlineTimestamps(header, extractedHtml.paragraphs);
        const accepted = acceptIfValid(built.content, extractedHtml.sourceKind, {
          anchors: built.anchors,
          subtitleFileName: '官方文稿时间戳',
          paragraphs: extractedHtml.paragraphs,
        });
        if (accepted) return accepted;
      }

      const subLink = findTranscriptSubpageLink(pageRes.text, pageRes.finalUrl || cleanUrl);
      if (subLink && !triedUrls.has(subLink)) {
        triedUrls.add(subLink);
        const subRes = await fetchRemoteText(subLink, signal);
        if (subRes.ok && subRes.text) {
          const subExtracted = extractHiddenBrainTranscriptFromHtml(subRes.text);
          const built = buildParagraphDocWithInlineTimestamps(header, subExtracted.paragraphs);
          const accepted = acceptIfValid(built.content, subExtracted.sourceKind, {
            anchors: built.anchors,
            subtitleFileName: '官方文稿时间戳',
            paragraphs: subExtracted.paragraphs,
          });
          if (accepted) return accepted;
        }
      }
      return null;
    };

    // 1. Deep episode link from RSS if present (ignore bare homepage links like https://hiddenbrain.org/)
    const rssDeepCandidates = [
      primaryLink,
      ...descLinks.filter((u) => /transcript/i.test(u)),
      ...descLinks,
    ].filter((u) => isHiddenBrainEpisodeUrl(u));
    for (const u of rssDeepCandidates) {
      const hit = await tryHiddenBrainPage(u);
      if (hit) return hit;
    }

    // 2. Direct WordPress podcast slug URL derived from episode title
    const slug = slugifyWordPressTitle(episode.title || '');
    if (slug) {
      const hit = await tryHiddenBrainPage(`https://www.hiddenbrain.org/podcast/${slug}/`);
      if (hit) return hit;
    }

    // 3. Official WordPress REST API title search fallback (handles suffixed slugs like -2 or punctuation variants)
    const wpMatchedUrls = await searchHiddenBrainWpEpisodeUrls(episode.title || '', signal);
    for (const u of wpMatchedUrls) {
      const hit = await tryHiddenBrainPage(u);
      if (hit) return hit;
    }

    return { found: false, content: '', reason: rejectedAsIncomplete ? 'incomplete' : 'not-found' };
  }

  if (podcast.strategy === 'tal') {
    let epNum = (episode.episodeNumber || '').replace(/\D+/g, '');
    if (!epNum) {
      const fromLink = primaryLink.match(/thisamericanlife\.org\/(\d{2,4})\b/i);
      if (fromLink) epNum = fromLink[1];
    }
    if (!epNum) {
      const fromTitle = episode.title.match(/^\s*#?(\d{2,4})\s*[:\-–—]/);
      if (fromTitle) epNum = fromTitle[1];
    }
    if (epNum) {
      const trRes = await fetchRemoteText(
        `https://www.thisamericanlife.org/${epNum}/transcript`,
        signal
      );
      if (trRes.ok && trRes.text) {
        const paras = extractTalTranscriptFromHtml(trRes.text);
        const built = buildParagraphDocWithInlineTimestamps(header, paras);
        const accepted = acceptIfValid(built.content, 'official-transcript', {
          anchors: built.anchors,
          paragraphs: paras,
        });
        if (accepted) return accepted;
      }
    }
    return { found: false, content: '', reason: rejectedAsIncomplete ? 'incomplete' : 'not-found' };
  }

  if (podcast.strategy === 'cbs60') {
    const info = parseCbs60BroadcastInfo(episode);
    if (!info || info.segments.length === 0) {
      return { found: false, content: '', reason: 'not-found' };
    }

    const rssCandidates = await fetchCbs60IndexSource(CBS60_RSS_URL, 'rss', signal);
    let allCandidates = rssCandidates;

    // Check if RSS alone can cover every expected segment; if not, also fetch CBS 60 Minutes homepage
    const canRssCoverAll = (() => {
      const used = new Set<string>();
      for (const seg of info.segments) {
        let bestUrl = '';
        let bestScore = 0;
        for (const cand of rssCandidates) {
          if (used.has(cand.url)) continue;
          const sc = scoreCbs60CandidateForSegment(seg, cand, info.broadcastDateMs);
          if (sc > bestScore) {
            bestScore = sc;
            bestUrl = cand.url;
          }
        }
        if (!bestUrl) return false;
        used.add(bestUrl);
      }
      return true;
    })();

    if (!canRssCoverAll) {
      const homeCandidates = await fetchCbs60IndexSource(CBS60_HOME_URL, 'home', signal);
      allCandidates = mergeCbs60Candidates(rssCandidates, homeCandidates);
    }

    const usedTranscriptUrls = new Set<string>();
    const combinedParagraphs: string[] = [];
    let resolvedSegmentCount = 0;

    for (const seg of info.segments) {
      if (signal?.aborted) break;

      const ranked = allCandidates
        .map((cand) => ({
          cand,
          score: scoreCbs60CandidateForSegment(seg, cand, info.broadcastDateMs),
        }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 4);

      let matchedParas: string[] | null = null;

      for (const { cand } of ranked) {
        if (signal?.aborted) break;
        let transcriptUrl = cand.isTranscript ? cand.url : '';
        if (transcriptUrl && usedTranscriptUrls.has(transcriptUrl)) continue;

        if (!transcriptUrl) {
          const storyRes = await fetchRemoteText(cand.url, signal);
          if (!storyRes.ok || !storyRes.text) continue;
          const storyPubMs = extractCbs60DatePublishedMs(storyRes.text);
          if (
            info.broadcastDateMs > 0 &&
            storyPubMs > 0 &&
            Math.abs(storyPubMs - info.broadcastDateMs) > 4.5 * 24 * 3600 * 1000
          ) {
            continue;
          }
          transcriptUrl = extractCbs60TranscriptUrlFromStoryHtml(storyRes.text);
          if (!transcriptUrl || usedTranscriptUrls.has(transcriptUrl)) continue;
        }

        const trRes = await fetchRemoteText(transcriptUrl, signal);
        if (!trRes.ok || !trRes.text) continue;
        const trPubMs = extractCbs60DatePublishedMs(trRes.text);
        if (
          info.broadcastDateMs > 0 &&
          trPubMs > 0 &&
          Math.abs(trPubMs - info.broadcastDateMs) > 4.5 * 24 * 3600 * 1000
        ) {
          continue;
        }

        const paras = extractCbs60TranscriptFromHtml(trRes.text);
        const joined = paras.join('\n\n');
        if (joined.length < 1200 || countSpokenWords(joined) < 200) {
          continue;
        }

        usedTranscriptUrls.add(transcriptUrl);
        matchedParas = paras;
        break;
      }

      if (matchedParas && matchedParas.length > 0) {
        if (info.segments.length > 1 && seg.title) {
          combinedParagraphs.push(seg.title);
        }
        for (const p of matchedParas) {
          combinedParagraphs.push(p);
        }
        resolvedSegmentCount++;
      }
    }

    // Require every segment of the full broadcast so the bound transcript matches the full 43-min audio
    if (resolvedSegmentCount < info.segments.length) {
      return {
        found: false,
        content: '',
        reason: resolvedSegmentCount > 0 ? 'incomplete' : 'not-found',
      };
    }

    const built = buildParagraphDocWithInlineTimestamps(header, combinedParagraphs);
    const accepted = acceptIfValid(built.content, 'official-transcript', {
      anchors: built.anchors,
      paragraphs: combinedParagraphs,
    });
    if (accepted) return accepted;

    return { found: false, content: '', reason: rejectedAsIncomplete ? 'incomplete' : 'not-found' };
  }

  if (podcast.strategy === 'guardian') {
    const triedUrls = new Set<string>();
    const tryGuardianArticleUrl = async (
      url: string
    ): Promise<ExtractedEpisodeTranscript | null> => {
      const cleanUrl = url.trim();
      if (!cleanUrl || triedUrls.has(cleanUrl) || !isGuardianWrittenArticleUrl(cleanUrl)) {
        return null;
      }
      triedUrls.add(cleanUrl);
      const pageRes = await fetchRemoteText(cleanUrl, signal);
      if (!pageRes.ok || !pageRes.text) return null;
      const extracted = extractGuardianArticleFromHtml(
        pageRes.text,
        pageRes.finalUrl || cleanUrl,
        episode.title || ''
      );
      if (extracted.paragraphs.length === 0) return null;
      const built = buildParagraphDocWithInlineTimestamps(header, extracted.paragraphs);
      return acceptIfValid(built.content, 'official-transcript', {
        anchors: built.anchors,
        paragraphs: extracted.paragraphs,
      });
    };

    // 1. Direct written article URL linked in RSS description (if any)
    for (const u of descLinks) {
      if (signal?.aborted) break;
      const hit = await tryGuardianArticleUrl(u);
      if (hit) return hit;
    }

    // 2. Episode audio page -> discover linked written Long Read article
    if (primaryLink && !signal?.aborted) {
      if (isGuardianWrittenArticleUrl(primaryLink)) {
        const hit = await tryGuardianArticleUrl(primaryLink);
        if (hit) return hit;
      } else if (/theguardian\.com/i.test(primaryLink)) {
        const epRes = await fetchRemoteText(primaryLink, signal);
        if (epRes.ok && epRes.text) {
          const epParsed = extractGuardianArticleFromHtml(
            epRes.text,
            epRes.finalUrl || primaryLink,
            episode.title || ''
          );
          for (const linkedUrl of epParsed.linkedArticleUrls) {
            if (signal?.aborted) break;
            const hit = await tryGuardianArticleUrl(linkedUrl);
            if (hit) return hit;
          }
        }
      }
    }

    // 3. Fallback: match episode title against Guardian's Long Read RSS (handles both direct article pages and `/news/audio/...` episode pages that link "Read the text version here")
    if (!signal?.aborted) {
      const matchedUrl = await findGuardianLongReadUrlFromSeriesRss(episode.title || '', signal);
      if (matchedUrl) {
        if (isGuardianWrittenArticleUrl(matchedUrl)) {
          const hit = await tryGuardianArticleUrl(matchedUrl);
          if (hit) return hit;
        } else if (isGuardianAudioEpisodeUrl(matchedUrl)) {
          const epRes = await fetchRemoteText(matchedUrl, signal);
          if (epRes.ok && epRes.text) {
            const epParsed = extractGuardianArticleFromHtml(
              epRes.text,
              epRes.finalUrl || matchedUrl,
              episode.title || ''
            );
            for (const linkedUrl of epParsed.linkedArticleUrls) {
              if (signal?.aborted) break;
              const hit = await tryGuardianArticleUrl(linkedUrl);
              if (hit) return hit;
            }
          }
        }
      }
    }

    return { found: false, content: '', reason: rejectedAsIncomplete ? 'incomplete' : 'not-found' };
  }

  // General official website transcript strategies: 99pi
  const preferredTranscriptLink = descLinks.find((u) => /transcript/i.test(u));
  if (preferredTranscriptLink) {
    const trRes = await fetchRemoteText(preferredTranscriptLink, signal);
    if (trRes.ok && trRes.text) {
      const extractedHtml = extractGenericTranscriptFromHtml(trRes.text, true);
      const built = buildParagraphDocWithInlineTimestamps(header, extractedHtml.paragraphs);
      const accepted = acceptIfValid(built.content, extractedHtml.sourceKind, {
        anchors: built.anchors,
        subtitleFileName: '官方文稿时间戳',
        paragraphs: extractedHtml.paragraphs,
      });
      if (accepted) return accepted;
    }
  }

  const domainHints: Partial<Record<PodcastTranscriptStrategy, RegExp>> = {
    '99pi': /99percentinvisible\.org/i,
  };
  const hintRe = domainHints[podcast.strategy];
  const pageUrl =
    (primaryLink && (!hintRe || hintRe.test(primaryLink)) ? primaryLink : '') ||
    (hintRe ? descLinks.find((u) => hintRe.test(u)) || '' : '') ||
    primaryLink;

  if (pageUrl) {
    const pageRes = await fetchRemoteText(pageUrl, signal);
    if (pageRes.ok && pageRes.text) {
      const subLink = findTranscriptSubpageLink(pageRes.text, pageRes.finalUrl || pageUrl);
      if (subLink) {
        const subRes = await fetchRemoteText(subLink, signal);
        if (subRes.ok && subRes.text) {
          const extractedHtml = extractGenericTranscriptFromHtml(subRes.text, true);
          const built = buildParagraphDocWithInlineTimestamps(header, extractedHtml.paragraphs);
          const accepted = acceptIfValid(built.content, extractedHtml.sourceKind, {
            anchors: built.anchors,
            subtitleFileName: '官方文稿时间戳',
            paragraphs: extractedHtml.paragraphs,
          });
          if (accepted) return accepted;
        }
      }
      const extractedHtml = extractGenericTranscriptFromHtml(pageRes.text, false);
      const built = buildParagraphDocWithInlineTimestamps(header, extractedHtml.paragraphs);
      const accepted = acceptIfValid(built.content, extractedHtml.sourceKind, {
        anchors: built.anchors,
        subtitleFileName: '官方文稿时间戳',
        paragraphs: extractedHtml.paragraphs,
      });
      if (accepted) return accepted;
    }
  }

  return { found: false, content: '', reason: rejectedAsIncomplete ? 'incomplete' : 'not-found' };
}

export function buildSubscribedEpisodeDocTitle(episode: NativeRssEpisodeItem): string {
  const cleanTitle = (episode.title || 'Untitled Episode')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const cbsDateMatch = cleanTitle.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s*:\s*(.+)$/);
  if (cbsDateMatch) {
    const mm = cbsDateMatch[1].padStart(2, '0');
    const dd = cbsDateMatch[2].padStart(2, '0');
    return `${mm}${dd}-${cbsDateMatch[4].trim()}`;
  }
  const pubMs = Date.parse(episode.pubDate || '');
  if (Number.isFinite(pubMs) && pubMs > 0) {
    const d = new Date(pubMs);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${mm}${dd}-${cleanTitle}`;
  }
  return cleanTitle;
}

export function buildSubscribedAudioFileName(
  podcastName: string,
  docTitle: string,
  mimeType = 'audio/mpeg'
): string {
  const cleanPrefix = podcastName
    .replace(/[\\/:*?"<>|\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 28);
  const cleanBase = docTitle
    .replace(/[\\/:*?"<>|\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 82);
  const lm = (mimeType || '').toLowerCase();
  let ext = '.mp3';
  if (lm.includes('mp4') || lm.includes('m4a')) ext = '.m4a';
  else if (lm.includes('ogg')) ext = '.ogg';
  else if (lm.includes('aac')) ext = '.aac';
  const combined = cleanPrefix ? `${cleanPrefix}-${cleanBase}` : cleanBase;
  return `${combined || 'podcast_episode'}${ext}`;
}
