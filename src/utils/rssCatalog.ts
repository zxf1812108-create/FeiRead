import * as OpenCC from 'opencc-js';
import { fetchNativeUrlText, isNativeAudioAvailable } from './audioPlayer';

export type RssFeedLang = 'zh' | 'en';

export type RssFeedStrategy =
  | 'zaobao'
  | 'nytimes'
  | 'bbc'
  | 'dw'
  | 'twreporter'
  | 'feed-fulltext'
  | 'thepaper'
  | 'sspai'
  | 'aeon'
  | 'quanta'
  | 'restofworld'
  | 'time'
  | 'guardian'
  | 'generic';

export interface RssFeedSource {
  id: string;
  lang: RssFeedLang;
  name: string;
  subtitle: string;
  frequencyHint: string;
  feedUrl: string;
  extraUrls?: string[];
  strategy: RssFeedStrategy;
  isTraditional?: boolean;
  isCustom?: boolean;
}

export interface RssFeedEntry {
  guid: string;
  title: string;
  link: string;
  pubDateMs: number;
  author?: string;
  contentHtml?: string;
  summaryText?: string;
}

export interface RssRemoteTextResponse {
  ok: boolean;
  status?: number;
  finalUrl?: string;
  contentType?: string;
  text: string;
  error?: string;
}

export const CURATED_RSS_FEEDS: RssFeedSource[] = [
  // 中文 RSS
  {
    id: 'zaobao',
    lang: 'zh',
    name: '联合早报',
    subtitle: '新加坡华文时政与国际新闻（免费板块）',
    frequencyHint: '日更',
    feedUrl: 'https://www.zaobao.com.sg/realtime/china',
    extraUrls: ['https://www.zaobao.com.sg/realtime/world'],
    strategy: 'zaobao',
  },
  // 英文 RSS（免费无付费墙全文源）
  {
    id: 'en-time-ideas',
    lang: 'en',
    name: 'TIME Ideas',
    subtitle: '《时代周刊》深度观点与思想评论',
    frequencyHint: '日更',
    feedUrl: 'https://time.com/section/ideas/',
    extraUrls: ['https://time.com/tag/ideas/', 'https://time.com/ideas/'],
    strategy: 'time',
  },
  {
    id: 'en-guardian-opinion',
    lang: 'en',
    name: 'Guardian Opinion',
    subtitle: '《卫报》社会热点与时事评论（免费无付费墙）',
    frequencyHint: '日更',
    feedUrl: 'https://www.theguardian.com/uk/commentisfree/rss',
    strategy: 'guardian',
  },
];

export function getCuratedRssFeedById(id: string): RssFeedSource | undefined {
  return CURATED_RSS_FEEDS.find((f) => f.id === id);
}

// ============================================================================
// Traditional -> Simplified Chinese Converter (Lazy Offline OpenCC)
// ============================================================================

let cachedT2SConverter: ((text: string) => string) | null = null;

function getT2SConverter(): (text: string) => string {
  if (!cachedT2SConverter) {
    try {
      const OpenCCAny = OpenCC as unknown as {
        Converter?: (opts: { from: string; to: string }) => (text: string) => string;
        default?: { Converter?: (opts: { from: string; to: string }) => (text: string) => string };
      };
      const factory = OpenCCAny.Converter || OpenCCAny.default?.Converter;
      if (typeof factory === 'function') {
        cachedT2SConverter = factory({ from: 't', to: 'cn' });
      } else {
        cachedT2SConverter = (s: string) => s;
      }
    } catch {
      cachedT2SConverter = (s: string) => s;
    }
  }
  return cachedT2SConverter;
}

export function convertTraditionalToSimplified(text: string): string {
  if (!text) return '';
  try {
    return getT2SConverter()(text);
  } catch {
    return text;
  }
}

// ============================================================================
// Dual-Platform Network Fetching (Android Native + Web Proxy)
// ============================================================================

export async function fetchRssRemoteText(
  url: string,
  signal?: AbortSignal,
  lang: RssFeedLang = 'zh'
): Promise<RssRemoteTextResponse> {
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
    const acceptLanguage = lang === 'en' ? 'en-US,en;q=0.9' : 'zh-CN,zh;q=0.9,en;q=0.8';
    const resp = await fetch('/api/podcast/fetch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, acceptLanguage }),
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

// ============================================================================
// Text & HTML Cleaning Helpers
// ============================================================================

function decodeHtmlEntities(input: string): string {
  if (!input) return '';
  let text = input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&hellip;/gi, '…')
    .replace(/&ldquo;/gi, '“')
    .replace(/&rdquo;/gi, '”')
    .replace(/&lsquo;/gi, '‘')
    .replace(/&rsquo;/gi, '’');
  text = text.replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
    const code = parseInt(hex, 16);
    if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return '';
    try {
      return String.fromCodePoint(code);
    } catch {
      return '';
    }
  });
  text = text.replace(/&#(\d+);/g, (_m, dec: string) => {
    const code = parseInt(dec, 10);
    if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return '';
    try {
      return String.fromCodePoint(code);
    } catch {
      return '';
    }
  });
  return text;
}

function cleanPlainLine(raw: string): string {
  return decodeHtmlEntities(raw || '')
    .replace(/\u200B|\u200C|\u200D|\uFEFF/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t\r\n]+/g, ' ')
    .trim();
}

const BOILERPLATE_PATTERNS: RegExp[] = [
  /^第三方公司可能在早报网站宣传/,
  /^早报网站不对第三方/,
  /^延伸阅读[:：]?$/,
  /^相关报道[:：]?$/,
  /^相关阅读[:：]?$/,
  /^更多报道[:：]?$/,
  /^推荐阅读[:：]?$/,
  /^点击此处订阅/,
  /^订阅.*简报/,
  /^订阅纽约时报/,
  /^欢迎关注/,
  /^版权声明[:：]?/,
  /^未经授权.*禁止转载/,
  /^责任编辑[:：]/,
  /^校对[:：]/,
  /^图像来源[,，]?$/,
  /^图像加注文字[,，]?$/,
  /^跳過.*并继续阅读/,
  /^跳过.*并继续阅读/,
  /^结束推荐内容/,
  /^相關報導[:：]?$/,
  /^延伸閱讀[:：]?$/,
  /^成為.*會員/,
  /^成为.*会员/,
  /^贊助報導者/,
  /^赞助报道者/,
  /^支持報導者/,
  /^支持报道者/,
  /^©\s*\d{4}/,
  /^Copyright\s+©/i,
  /^分享到/,
  /^分享此文/,
  /^複製連結/,
  /^复制链接/,
  /^Get the latest news delivered to your inbox/i,
  /^Sign up for (?:our|the) .* newsletter/i,
  /^Subscribe to (?:our|the) .* newsletter/i,
  /^Support (?:Aeon|Psyche|ProPublica|Quanta|Rest of World)/i,
  /^Donate to /i,
  /^This post is for paid subscribers/i,
  /^Already a paid subscriber/i,
  /^Share this (?:article|story|post|essay)/i,
  /^Follow us on /i,
  /^Republish this article/i,
  /^Read more from /i,
  /^The post .* appeared first on /i,
  /^Advertisement$/i,
  /^Contact us at letters@time\.com\.?$/i,
  /^More Must-Reads from TIME/i,
  /^Write to .* at .*@time\.com\.?$/i,
  /^Skip past newsletter promotion/i,
  /^after newsletter promotion/i,
  /^Privacy Notice: Newsletters may contain/i,
  /^Follow (?:Guardian|us on)/i,
  /^Explore more on these topics/i,
  /^This article was amended on /i,
  /^Most viewed$/i,
  /^Do you have an opinion on the issues raised/i,
  /^\[?Listen to (?:our|this) .*podcast/i,
];

function isBoilerplateParagraph(line: string): boolean {
  const s = line.trim();
  if (!s) return true;
  if (s.length <= 2 && !/[\u4e00-\u9fff]/.test(s)) return true;
  for (const re of BOILERPLATE_PATTERNS) {
    if (re.test(s)) return true;
  }
  return false;
}

function parseHtmlDocument(html: string): Document | null {
  if (typeof DOMParser === 'undefined' || !html.trim()) return null;
  try {
    return new DOMParser().parseFromString(html, 'text/html');
  } catch {
    return null;
  }
}

const NOISE_SELECTORS = [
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
  '[role="navigation"]',
  '[role="banner"]',
  '[role="complementary"]',
  '[aria-hidden="true"]',
  '.ad',
  '.ads',
  '.advertisement',
  '.share',
  '.social-share',
  '.related',
  '.related-articles',
  '.recommend',
  '.newsletter',
  '.subscribe',
  '.subscription',
  '.paywall',
  '.comments',
  '#comments',
  '.copyright',
  '.author-card',
  '.donate',
  '.donation',
  '[data-testid="marfeel-article-header-newsletter-wrapper"]',
  '[data-testid="time-article-actions-newsletter-slot"]',
  '[data-testid="marfeel-inline-recirc-wrapper"]',
  '[data-testid="time-inline-recommended-stories"]',
  '[data-testid="marfeel-bytes-slot-wrapper"]',
  '[data-testid="time-inline-bytes-player"]',
  '[data-component="rich-link"]',
  '[data-spacefinder-role="richLink"]',
  '[data-gu-name="lines"]',
  '[data-gu-name="media"]',
  '[data-gu-name="meta"]',
  '.element-embed',
  '.element-rich-link',
  '.submeta',
].join(', ');

function extractParagraphsFromContainer(root: Element): string[] {
  const clone = root.cloneNode(true) as Element;
  clone.querySelectorAll(NOISE_SELECTORS).forEach((el) => el.remove());

  // Replace <br> with newline tokens so multi-line blocks preserve paragraph breaks
  clone.querySelectorAll('br').forEach((br) => {
    br.replaceWith('\n');
  });

  const blocks = Array.from(clone.querySelectorAll('h2, h3, h4, p, li, blockquote'));
  const lines: string[] = [];
  const seen = new Set<string>();

  const pushText = (raw: string, isHeading = false) => {
    const parts = raw.split(/\n+/);
    for (const part of parts) {
      const cleaned = cleanPlainLine(part);
      if (!cleaned) continue;
      if (isBoilerplateParagraph(cleaned)) continue;
      if (!isHeading && cleaned.length < 4 && !/[\u4e00-\u9fff]{2,}/.test(cleaned)) continue;
      if (seen.has(cleaned) && cleaned.length < 40) continue;
      seen.add(cleaned);
      lines.push(cleaned);
    }
  };

  if (blocks.length > 0) {
    for (const el of blocks) {
      // Avoid double-counting nested <p> inside <blockquote> or <li>
      if (el.tagName !== 'P' && el.querySelector('p')) {
        continue;
      }
      const tag = el.tagName.toUpperCase();
      const isHeading = tag === 'H2' || tag === 'H3' || tag === 'H4';
      pushText(el.textContent || '', isHeading);
    }
  }

  const blockChars = lines.reduce((sum, l) => sum + l.length, 0);
  if (blockChars < 120) {
    // Fallback to raw text split by newlines when content is in bare <div>s
    const rawText = (clone.textContent || '').trim();
    if (rawText.length > blockChars + 80) {
      lines.length = 0;
      seen.clear();
      pushText(rawText, false);
    }
  }

  return lines;
}

function extractParagraphsFromHtmlFragment(html: string): string[] {
  const doc = parseHtmlDocument(`<div>${html}</div>`);
  if (!doc || !doc.body.firstElementChild) return [];
  return extractParagraphsFromContainer(doc.body.firstElementChild);
}

// ============================================================================
// RSS 2.0 & Atom Feed Parser (Browser DOM + Regex fallback)
// ============================================================================

function parseDateMs(raw: string | number | undefined): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw > 1e12 ? raw : raw * 1000;
  }
  if (typeof raw !== 'string') return 0;
  const s = raw.trim();
  if (!s) return 0;
  const parsed = Date.parse(s);
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  // Handle YYYY-MM-DD HH:mm:ss
  const normalized = s.replace(/\//g, '-').replace(' ', 'T');
  const retry = Date.parse(normalized);
  return Number.isFinite(retry) && retry > 0 ? retry : 0;
}

export function parseRssOrAtomXml(xmlText: string): {
  feedTitle: string;
  entries: RssFeedEntry[];
} {
  if (typeof DOMParser === 'undefined' || !xmlText.trim()) {
    return { feedTitle: '', entries: [] };
  }
  const parser = new DOMParser();
  let doc = parser.parseFromString(xmlText, 'text/xml');
  if (doc.querySelector('parsererror')) {
    // Strip leading junk/BOM or invalid control chars and retry
    const cleaned = xmlText
      .replace(/^[\uFEFF\s]+/, '')
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
    doc = parser.parseFromString(cleaned, 'text/xml');
  }

  const entries: RssFeedEntry[] = [];
  let feedTitle = '';

  const items = Array.from(doc.getElementsByTagName('item'));
  if (items.length > 0) {
    const channel = doc.getElementsByTagName('channel')[0];
    if (channel) {
      for (const ch of Array.from(channel.children)) {
        if ((ch.localName || ch.nodeName).toLowerCase() === 'title') {
          feedTitle = cleanPlainLine(ch.textContent || '');
          break;
        }
      }
    }

    for (const item of items) {
      let title = '';
      let guid = '';
      let link = '';
      let pubDateRaw = '';
      let author = '';
      let contentHtml = '';
      let descriptionHtml = '';

      for (const child of Array.from(item.children)) {
        const local = (child.localName || child.nodeName || '').toLowerCase();
        const text = (child.textContent || '').trim();
        if (local === 'title' && !title) {
          title = cleanPlainLine(text);
        } else if (local === 'guid' && !guid) {
          guid = text;
        } else if (local === 'link' && !link) {
          link = text || child.getAttribute('href')?.trim() || '';
        } else if ((local === 'pubdate' || local === 'date' || local === 'published' || local === 'updated') && !pubDateRaw) {
          pubDateRaw = text;
        } else if ((local === 'author' || local === 'creator') && !author) {
          author = cleanPlainLine(text);
        } else if (local === 'encoded' && text) {
          if (text.length > contentHtml.length) contentHtml = text;
        } else if (local === 'description' && text) {
          if (text.length > descriptionHtml.length) descriptionHtml = text;
        }
      }

      const bestHtml = contentHtml.length >= descriptionHtml.length ? contentHtml : descriptionHtml;
      const resolvedGuid = guid || link || title;
      if (!title && !link) continue;
      entries.push({
        guid: resolvedGuid,
        title: title || '无标题文章',
        link,
        pubDateMs: parseDateMs(pubDateRaw),
        author,
        contentHtml: bestHtml,
        summaryText: cleanPlainLine(descriptionHtml.replace(/<[^>]+>/g, ' ')),
      });
    }
    return { feedTitle, entries };
  }

  // Atom <entry> format
  const atomEntries = Array.from(doc.getElementsByTagName('entry'));
  if (atomEntries.length > 0) {
    const feedEl = doc.getElementsByTagName('feed')[0];
    if (feedEl) {
      for (const ch of Array.from(feedEl.children)) {
        if ((ch.localName || ch.nodeName).toLowerCase() === 'title') {
          feedTitle = cleanPlainLine(ch.textContent || '');
          break;
        }
      }
    }

    for (const entry of atomEntries) {
      let title = '';
      let guid = '';
      let link = '';
      let pubDateRaw = '';
      let updatedRaw = '';
      let author = '';
      let contentHtml = '';
      let summaryHtml = '';

      for (const child of Array.from(entry.children)) {
        const local = (child.localName || child.nodeName || '').toLowerCase();
        const text = (child.textContent || '').trim();
        if (local === 'title' && !title) {
          title = cleanPlainLine(text);
        } else if (local === 'id' && !guid) {
          guid = text;
        } else if (local === 'link') {
          const href = child.getAttribute('href')?.trim() || text;
          const rel = (child.getAttribute('rel') || 'alternate').toLowerCase();
          if (href && (!link || rel === 'alternate')) {
            link = href;
          }
        } else if (local === 'published' && !pubDateRaw) {
          pubDateRaw = text;
        } else if (local === 'updated' && !updatedRaw) {
          updatedRaw = text;
        } else if (local === 'author' && !author) {
          const nameEl = child.getElementsByTagName('name')[0];
          author = cleanPlainLine(nameEl?.textContent || text);
        } else if (local === 'content' && text) {
          if (text.length > contentHtml.length) contentHtml = text;
        } else if (local === 'summary' && text) {
          if (text.length > summaryHtml.length) summaryHtml = text;
        }
      }

      const bestHtml = contentHtml.length >= summaryHtml.length ? contentHtml : summaryHtml;
      const resolvedGuid = guid || link || title;
      if (!title && !link) continue;
      entries.push({
        guid: resolvedGuid,
        title: title || '无标题文章',
        link,
        pubDateMs: parseDateMs(pubDateRaw || updatedRaw),
        author,
        contentHtml: bestHtml,
        summaryText: cleanPlainLine(summaryHtml.replace(/<[^>]+>/g, ' ')),
      });
    }
  }

  return { feedTitle, entries };
}

// ============================================================================
// Site-Specific Listing Fetchers (ThePaper & Zaobao)
// ============================================================================

function parseDateFromZaobaoUrl(url: string): number {
  const m = url.match(/story(\d{4})(\d{2})(\d{2})-/i);
  if (!m) return 0;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  // Zaobao stories use Singapore/Beijing time (UTC+8); anchor to local midday of that calendar date
  const d = new Date(year, month, day, 12, 0, 0, 0);
  return Number.isFinite(d.getTime()) ? d.getTime() : 0;
}

async function fetchThePaperEntries(
  feed: RssFeedSource,
  signal?: AbortSignal
): Promise<{ ok: boolean; entries: RssFeedEntry[]; error?: string }> {
  const res = await fetchRssRemoteText(feed.feedUrl, signal);
  if (!res.ok || !res.text) {
    return { ok: false, entries: [], error: res.error || '无法读取澎湃栏目页' };
  }
  const entries: RssFeedEntry[] = [];
  const nextMatch = res.text.match(/<script\s+id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
  if (nextMatch?.[1]) {
    try {
      const json = JSON.parse(nextMatch[1]) as {
        props?: {
          pageProps?: {
            data?: {
              list?: Array<{
                contId?: string | number;
                name?: string;
                pubTimeLong?: number;
                pubTimeNew?: string;
                author?: string;
              }>;
            };
          };
        };
      };
      const list = json?.props?.pageProps?.data?.list || [];
      for (const item of list) {
        const contId = String(item.contId || '').trim();
        const title = cleanPlainLine(item.name || '');
        if (!contId || !title) continue;
        const link = `https://www.thepaper.cn/newsDetail_forward_${contId}`;
        entries.push({
          guid: `thepaper:${contId}`,
          title,
          link,
          pubDateMs: parseDateMs(item.pubTimeLong),
          author: item.author ? cleanPlainLine(item.author) : undefined,
        });
      }
    } catch {
      // fall through to regex fallback
    }
  }

  if (entries.length === 0) {
    const doc = parseHtmlDocument(res.text);
    if (doc) {
      const seen = new Set<string>();
      const anchors = Array.from(doc.querySelectorAll('a[href*="newsDetail_forward_"]'));
      for (const a of anchors) {
        const href = a.getAttribute('href') || '';
        const idMatch = href.match(/newsDetail_forward_(\d+)/);
        if (!idMatch) continue;
        const contId = idMatch[1];
        if (seen.has(contId)) continue;
        const title = cleanPlainLine(a.textContent || '');
        if (title.length < 4) continue;
        seen.add(contId);
        entries.push({
          guid: `thepaper:${contId}`,
          title,
          link: `https://www.thepaper.cn/newsDetail_forward_${contId}`,
          pubDateMs: 0,
        });
      }
    }
  }

  return { ok: entries.length > 0, entries };
}

async function fetchZaobaoEntries(
  feed: RssFeedSource,
  signal?: AbortSignal
): Promise<{ ok: boolean; entries: RssFeedEntry[]; error?: string }> {
  const urls = [feed.feedUrl, ...(feed.extraUrls || [])];
  const seenPaths = new Set<string>();
  const entries: RssFeedEntry[] = [];
  let anyOk = false;

  for (const listUrl of urls) {
    if (signal?.aborted) break;
    const res = await fetchRssRemoteText(listUrl, signal);
    if (!res.ok || !res.text) continue;
    anyOk = true;
    const baseOrigin = 'https://www.zaobao.com.sg';
    const matches = res.text.matchAll(/["'](\/(?:realtime|news)\/[a-z-]+\/story\d{8}-\d+)["']/gi);
    for (const m of matches) {
      const relPath = m[1];
      if (!relPath || seenPaths.has(relPath)) continue;
      seenPaths.add(relPath);
      const pubDateMs = parseDateFromZaobaoUrl(relPath);
      entries.push({
        guid: `zaobao:${relPath}`,
        title: '', // populated from article page JSON-LD / h1
        link: `${baseOrigin}${relPath}`,
        pubDateMs,
      });
    }
  }

  // Sort newest first by URL date + numeric story ID
  entries.sort((a, b) => {
    if (b.pubDateMs !== a.pubDateMs) return b.pubDateMs - a.pubDateMs;
    const idA = Number((a.link.match(/-(\d+)$/) || [])[1] || 0);
    const idB = Number((b.link.match(/-(\d+)$/) || [])[1] || 0);
    return idB - idA;
  });

  return { ok: anyOk && entries.length > 0, entries };
}

function parseDateFromTimeUrl(url: string): number {
  const m = url.match(/\/article\/(\d{4})\/(\d{2})\/(\d{2})\//i);
  if (!m) return 0;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  const d = new Date(year, month, day, 12, 0, 0, 0);
  return Number.isFinite(d.getTime()) ? d.getTime() : 0;
}

function isTimeArticlePathname(pathname: string): boolean {
  return (
    /^\/article\/\d{4}\/\d{2}\/\d{2}\/[a-z0-9-]+\/?$/i.test(pathname) ||
    /^\/\d{6,9}\/[a-z0-9-]+\/?$/i.test(pathname)
  );
}

function isLikelyBotChallengeHtml(html: string): boolean {
  const sample = html.slice(0, 6000);
  if (/<title[^>]*>\s*(just a moment|attention required|access denied)/i.test(sample)) {
    return true;
  }
  return /cf-challenge|__cf_chl_opt|verify you are human|enable javascript and cookies/i.test(
    sample
  );
}

function parseTimeEntriesFromHtml(html: string): RssFeedEntry[] {
  const seenPaths = new Set<string>();
  const entries: RssFeedEntry[] = [];

  const pushTimeArticleUrl = (rawHref: string, rawTitle?: string, rawDateMs = 0) => {
    const trimmed = (rawHref || '').trim();
    if (!trimmed) return;
    let resolvedUrl = trimmed;
    if (resolvedUrl.startsWith('/')) {
      resolvedUrl = `https://time.com${resolvedUrl}`;
    }
    let u: URL;
    try {
      u = new URL(resolvedUrl);
    } catch {
      return;
    }
    if (!/(^|\.)time\.com$/i.test(u.hostname)) return;
    if (!isTimeArticlePathname(u.pathname)) return;
    const normalizedPath = u.pathname.endsWith('/') ? u.pathname : `${u.pathname}/`;
    if (seenPaths.has(normalizedPath)) return;
    seenPaths.add(normalizedPath);
    const canonicalLink = `https://time.com${normalizedPath}`;
    const cleanedTitle = rawTitle ? cleanPlainLine(rawTitle) : '';
    const pubDateMs = rawDateMs > 0 ? rawDateMs : parseDateFromTimeUrl(canonicalLink);
    entries.push({
      guid: `time:${normalizedPath}`,
      title: cleanedTitle.length >= 6 ? cleanedTitle : '',
      link: canonicalLink,
      pubDateMs,
    });
  };

  const collectFromRoot = (root: ParentNode, skipNav = false) => {
    const anchors = Array.from(root.querySelectorAll('a[href]'));
    for (const a of anchors) {
      if (skipNav && a.closest('nav, header, footer')) continue;
      const href = a.getAttribute('href') || '';
      const heading = a.querySelector('h1, h2, h3, h4');
      let dateMs = 0;
      const timeEl =
        a.querySelector('time[datetime]') ||
        a.closest('article, li')?.querySelector('time[datetime]');
      if (timeEl) {
        dateMs = parseDateMs(timeEl.getAttribute('datetime') || '');
      }
      pushTimeArticleUrl(href, heading?.textContent || a.textContent || '', dateMs);
    }
  };

  // Prefer <main> so global nav/trending articles from other TIME sections are excluded
  const doc = parseHtmlDocument(html);
  if (doc) {
    const mainEl = doc.querySelector('main');
    if (mainEl) {
      collectFromRoot(mainEl, false);
    }
    if (entries.length === 0) {
      collectFromRoot(doc.body || doc, true);
    }
  }

  if (entries.length === 0) {
    const mainHtmlMatch = html.match(/<main[^>]*>([\s\S]*?)<\/main>/i);
    const scopeHtml = mainHtmlMatch ? mainHtmlMatch[1] : html;
    const datedMatches = scopeHtml.matchAll(
      /https:\/\/time\.com\/article\/\d{4}\/\d{2}\/\d{2}\/[a-z0-9-]+\/?/gi
    );
    for (const m of datedMatches) {
      pushTimeArticleUrl(m[0]);
    }
    const numericMatches = scopeHtml.matchAll(
      /https:\/\/time\.com\/\d{6,9}\/[a-z0-9-]+\/?/gi
    );
    for (const m of numericMatches) {
      pushTimeArticleUrl(m[0]);
    }
  }

  // Sort newest first by parsed date while preserving page order for ties / undated entries
  entries.sort((a, b) => (b.pubDateMs || 0) - (a.pubDateMs || 0));
  return entries;
}

async function fetchTimeSectionEntries(
  feed: RssFeedSource,
  signal?: AbortSignal
): Promise<{ ok: boolean; entries: RssFeedEntry[]; error?: string }> {
  const candidateUrls = [feed.feedUrl, ...(feed.extraUrls || [])];
  let lastError = '无法读取 TIME 栏目页';

  for (const url of candidateUrls) {
    if (signal?.aborted) {
      return { ok: false, entries: [], error: '已取消' };
    }
    const res = await fetchRssRemoteText(url, signal, feed.lang);
    if (!res.ok || !res.text) {
      lastError = res.status
        ? `TIME 返回 HTTP ${res.status}`
        : res.error || '无法读取 TIME 栏目页';
      continue;
    }

    const entries = parseTimeEntriesFromHtml(res.text);
    if (entries.length > 0) {
      return { ok: true, entries };
    }

    if (isLikelyBotChallengeHtml(res.text)) {
      lastError = 'TIME 触发反爬验证，暂时无法读取';
    } else {
      lastError = '未解析到 TIME Ideas 文章列表';
    }
  }

  return {
    ok: false,
    entries: [],
    error: lastError,
  };
}

export async function fetchRssFeedEntries(
  feed: RssFeedSource,
  signal?: AbortSignal
): Promise<{ ok: boolean; feedTitle?: string; entries: RssFeedEntry[]; error?: string }> {
  if (feed.strategy === 'thepaper') {
    return await fetchThePaperEntries(feed, signal);
  }
  if (feed.strategy === 'zaobao') {
    return await fetchZaobaoEntries(feed, signal);
  }
  if (feed.strategy === 'time') {
    return await fetchTimeSectionEntries(feed, signal);
  }

  const res = await fetchRssRemoteText(feed.feedUrl, signal, feed.lang);
  if (!res.ok || !res.text) {
    return { ok: false, entries: [], error: res.error || '无法读取 RSS 订阅源' };
  }
  const parsed = parseRssOrAtomXml(res.text);
  const rawEntries =
    feed.strategy === 'guardian'
      ? parsed.entries.filter(
          (entry) => !/\/(?:audio|video|picture)\//i.test(entry.link || '')
        )
      : parsed.entries;
  // Sort newest first if dates are present
  const sorted = [...rawEntries].sort((a, b) => (b.pubDateMs || 0) - (a.pubDateMs || 0));
  return {
    ok: sorted.length > 0,
    feedTitle: parsed.feedTitle,
    entries: sorted,
    error: sorted.length === 0 ? '未解析到文章列表（请确认是否为有效的 RSS/Atom 地址）' : undefined,
  };
}

export async function probeCustomRssFeed(
  rawUrl: string,
  signal?: AbortSignal,
  lang: RssFeedLang = 'zh'
): Promise<{ ok: boolean; feedTitle: string; itemCount: number; error?: string }> {
  const url = rawUrl.trim();
  if (!/^https?:\/\/\S+/i.test(url)) {
    return { ok: false, feedTitle: '', itemCount: 0, error: '请输入有效的 https:// RSS 地址' };
  }
  const res = await fetchRssRemoteText(url, signal, lang);
  if (!res.ok || !res.text) {
    return { ok: false, feedTitle: '', itemCount: 0, error: res.error || '无法连接该 RSS 地址' };
  }
  const parsed = parseRssOrAtomXml(res.text);
  if (parsed.entries.length === 0) {
    return {
      ok: false,
      feedTitle: parsed.feedTitle,
      itemCount: 0,
      error: '该地址未返回有效的 RSS/Atom 文章条目',
    };
  }
  let fallbackHost = '';
  try {
    fallbackHost = new URL(url).hostname.replace(/^www\./, '');
  } catch {
    fallbackHost = '自定义 RSS';
  }
  return {
    ok: true,
    feedTitle: parsed.feedTitle || fallbackHost,
    itemCount: parsed.entries.length,
  };
}

// ============================================================================
// Full-Text Article Extraction
// ============================================================================

export interface ExtractedRssArticle {
  ok: boolean;
  title: string;
  content: string;
  pubDateMs: number;
  skippedReason?: 'paywall' | 'too-short' | 'fetch-failed';
}

function parseNewsArticleJsonLd(html: string): {
  headline?: string;
  datePublishedMs?: number;
  isAccessibleForFree?: boolean;
  articleBody?: string;
} | null {
  const scripts = html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
  for (const m of scripts) {
    const raw = (m[1] || '').trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : (parsed as { '@graph'?: unknown[] })?.['@graph']
          ? ((parsed as { '@graph': unknown[] })['@graph'] as unknown[])
          : [parsed];
      for (const obj of list) {
        if (!obj || typeof obj !== 'object') continue;
        const rec = obj as Record<string, unknown>;
        const t = rec['@type'];
        const newsTypes = new Set([
          'NewsArticle',
          'Article',
          'ReportageNewsArticle',
          'OpinionNewsArticle',
          'AnalysisNewsArticle',
        ]);
        const isNews =
          (typeof t === 'string' && newsTypes.has(t)) ||
          (Array.isArray(t) && t.some((item) => typeof item === 'string' && newsTypes.has(item)));
        if (!isNews) continue;
        const isFreeVal = rec.isAccessibleForFree;
        const isAccessibleForFree =
          typeof isFreeVal === 'boolean'
            ? isFreeVal
            : typeof isFreeVal === 'string'
              ? isFreeVal.toLowerCase() !== 'false'
              : undefined;
        return {
          headline: typeof rec.headline === 'string' ? cleanPlainLine(rec.headline) : undefined,
          datePublishedMs:
            typeof rec.datePublished === 'string' ? parseDateMs(rec.datePublished) : undefined,
          isAccessibleForFree,
          articleBody: typeof rec.articleBody === 'string' ? rec.articleBody : undefined,
        };
      }
    } catch {
      // ignore malformed JSON-LD
    }
  }
  return null;
}

function findBestContentContainer(doc: Document, preferredSelectors: string[]): Element | null {
  for (const sel of preferredSelectors) {
    const el = doc.querySelector(sel);
    if (el && (el.textContent || '').trim().length >= 160) {
      return el;
    }
  }
  // Heuristic fallback: pick the <article>, <main>, or <div> with highest paragraph text length
  const candidates = Array.from(doc.querySelectorAll('article, main, section, div'));
  let bestEl: Element | null = null;
  let bestScore = 0;
  for (const el of candidates) {
    const ps = Array.from(el.querySelectorAll(':scope > p, :scope > div > p'));
    if (ps.length < 2) continue;
    const score = ps.reduce((sum, p) => sum + cleanPlainLine(p.textContent || '').length, 0);
    if (score > bestScore) {
      bestScore = score;
      bestEl = el;
    }
  }
  return bestEl || doc.body;
}

function formatArticleDocument(
  title: string,
  sourceName: string,
  pubDateMs: number,
  paragraphs: string[],
  link?: string,
  lang: RssFeedLang = 'zh'
): string {
  const dateStr =
    pubDateMs > 0
      ? (() => {
          const d = new Date(pubDateMs);
          return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
            d.getDate()
          ).padStart(2, '0')}`;
        })()
      : '';
  const metaLine = [sourceName, dateStr].filter(Boolean).join(' · ');
  const parts: string[] = [title];
  if (metaLine) parts.push(metaLine);
  parts.push(...paragraphs);
  if (link) {
    parts.push(lang === 'en' ? `Source: ${link}` : `原文：${link}`);
  }
  return parts.join('\n\n');
}

function cleanArticleUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    u.searchParams.delete('utm_source');
    u.searchParams.delete('utm_medium');
    u.searchParams.delete('utm_campaign');
    u.searchParams.delete('at_medium');
    u.searchParams.delete('at_campaign');
    u.searchParams.delete('maca');
    return u.toString();
  } catch {
    return rawUrl;
  }
}

export async function extractRssArticleFullText(
  feed: RssFeedSource,
  entry: RssFeedEntry,
  options: { autoConvertSimplified: boolean },
  signal?: AbortSignal
): Promise<ExtractedRssArticle> {
  let title = cleanPlainLine(entry.title || '');
  let pubDateMs = entry.pubDateMs || 0;
  let paragraphs: string[] = [];
  const cleanLink = cleanArticleUrl(entry.link || '');

  // Strategy 1: Feed already embeds full text (Voicettank, Ruanyifeng, Sspai, or full-text custom feeds)
  if (
    (feed.strategy === 'feed-fulltext' || feed.strategy === 'sspai' || feed.strategy === 'generic') &&
    entry.contentHtml
  ) {
    const embedded = extractParagraphsFromHtmlFragment(entry.contentHtml);
    const totalChars = embedded.reduce((s, p) => s + p.length, 0);
    const looksTruncated =
      /阅读全文|查看原文|继续阅读|read more|\[…\]|\[\.\.\.\]/i.test(
        embedded[embedded.length - 1] || ''
      );
    const minEmbeddedChars = feed.strategy === 'feed-fulltext' ? 180 : 320;
    if (totalChars >= minEmbeddedChars && !looksTruncated) {
      paragraphs = embedded;
    }
  }

  // Strategy 2: Fetch article webpage if we don't have full text yet
  if (paragraphs.length === 0 && cleanLink) {
    let targetUrl = cleanLink;
    // For BBC Chinese, switch /trad -> /simp when Simplified Chinese is enabled
    if (feed.strategy === 'bbc' && options.autoConvertSimplified && /\/trad(?:$|\?)/i.test(targetUrl)) {
      targetUrl = targetUrl.replace(/\/trad(?=$|\?)/i, '/simp');
    }

    const res = await fetchRssRemoteText(targetUrl, signal, feed.lang);
    if (!res.ok || !res.text) {
      // Fallback to embedded summary if available and substantial
      if (entry.contentHtml) {
        paragraphs = extractParagraphsFromHtmlFragment(entry.contentHtml);
      }
      if (paragraphs.reduce((s, p) => s + p.length, 0) < 120) {
        return { ok: false, title, content: '', pubDateMs, skippedReason: 'fetch-failed' };
      }
    } else {
      const html = res.text;
      const ld = parseNewsArticleJsonLd(html);
      if (ld?.headline && (!title || feed.strategy === 'time' || feed.strategy === 'guardian')) {
        title = ld.headline;
      }
      if (
        ld?.datePublishedMs &&
        (!pubDateMs || feed.strategy === 'zaobao' || feed.strategy === 'time' || feed.strategy === 'guardian')
      ) {
        pubDateMs = ld.datePublishedMs;
      }

      // Skip strict paywalled articles on Zaobao (订户专享)
      if (feed.strategy === 'zaobao' && ld?.isAccessibleForFree === false) {
        return { ok: false, title, content: '', pubDateMs, skippedReason: 'paywall' };
      }

      if (feed.strategy === 'thepaper') {
        const nextMatch = html.match(/<script\s+id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
        if (nextMatch?.[1]) {
          try {
            const json = JSON.parse(nextMatch[1]) as {
              props?: {
                pageProps?: {
                  detailData?: {
                    contentDetail?: {
                      name?: string;
                      content?: string;
                      pubTimeLong?: number;
                    };
                  };
                };
              };
            };
            const detail = json?.props?.pageProps?.detailData?.contentDetail;
            if (detail?.name && !title) title = cleanPlainLine(detail.name);
            if (detail?.pubTimeLong && !pubDateMs) pubDateMs = parseDateMs(detail.pubTimeLong);
            if (detail?.content) {
              paragraphs = extractParagraphsFromHtmlFragment(detail.content);
            }
          } catch {
            // fallback to DOM
          }
        }
      }

      if (paragraphs.length === 0) {
        const doc = parseHtmlDocument(html);
        if (doc) {
          if (!title) {
            const h1 = doc.querySelector('h1');
            title = cleanPlainLine(h1?.textContent || doc.title || '');
          }

          if (feed.strategy === 'nytimes') {
            const nytEls = Array.from(doc.querySelectorAll('.article-paragraph'));
            if (nytEls.length > 0) {
              paragraphs = nytEls
                .map((el) => cleanPlainLine(el.textContent || ''))
                .filter((p) => p.length > 0 && !isBoilerplateParagraph(p));
            }
          } else if (feed.strategy === 'bbc') {
            const bbcBlocks = Array.from(
              doc.querySelectorAll('main [data-component="text-block"] p, main [data-component="subheadline-block"] h2, article p')
            );
            if (bbcBlocks.length > 0) {
              paragraphs = bbcBlocks
                .map((el) => cleanPlainLine(el.textContent || ''))
                .filter((p) => p.length > 0 && !isBoilerplateParagraph(p));
            }
          }

          if (paragraphs.length === 0) {
            const preferredByStrategy: Record<RssFeedStrategy, string[]> = {
              zaobao: ['article .article-content-rawhtml', 'article .article-body', '#article-body', 'article', 'main'],
              nytimes: ['section.article-body', '.article-body', 'article', 'main'],
              bbc: ['main article', 'main', 'article'],
              dw: ['article .rich-text', 'article', 'main'],
              twreporter: ['article', 'main'],
              thepaper: ['[class*="cententWrap"]', '[class*="contentWrap"]', 'article', 'main'],
              sspai: ['.article-body', '.content', 'article', 'main'],
              aeon: ['article .article__body', 'article .essay-body', '.article__body', 'article', 'main'],
              quanta: ['article .post__content', '.post__content', '#postBody', 'article', 'main'],
              restofworld: ['article .post-content', '.post-content', '.article-body', 'article', 'main'],
              time: [
                'article#article-body',
                '#article-body',
                '[data-testid="article-body"]',
                '[class*="article-body"]',
                'article',
                'main',
              ],
              guardian: [
                '#maincontent [data-gu-name="body"]',
                '[data-gu-name="body"]',
                '.article-body-commercial-selector',
                '#maincontent',
                'article',
                'main',
              ],
              'feed-fulltext': ['.available-content', '.body.markup', '.entry-content', '.post-content', 'article', 'main'],
              generic: [
                '.available-content',
                'article .entry-content',
                'article .post-content',
                '.entry-content',
                '.post-content',
                '.article-content',
                '.article-body',
                'article',
                'main',
              ],
            };
            const container = findBestContentContainer(doc, preferredByStrategy[feed.strategy] || ['article', 'main']);
            if (container) {
              paragraphs = extractParagraphsFromContainer(container);
            }
          }
        }
      }

      if (paragraphs.reduce((s, p) => s + p.length, 0) < 80 && ld?.articleBody) {
        const bodyLines = ld.articleBody
          .split(/\n{2,}|\r\n|\n/)
          .map((line) => cleanPlainLine(line))
          .filter((p) => p.length > 0 && !isBoilerplateParagraph(p));
        if (bodyLines.reduce((s, p) => s + p.length, 0) >= 80) {
          paragraphs = bodyLines;
        }
      }

      // Skip SSPai member-only stubs if almost empty and paywall text detected
      if (feed.strategy === 'sspai') {
        const totalChars = paragraphs.reduce((s, p) => s + p.length, 0);
        if (totalChars < 240 && /少数派\s*Prime|付费栏目|购买后阅读全文/i.test(html)) {
          return { ok: false, title, content: '', pubDateMs, skippedReason: 'paywall' };
        }
      }

      // Skip Substack / English subscriber-only paywall stubs cleanly
      if (feed.lang === 'en') {
        const totalChars = paragraphs.reduce((s, p) => s + p.length, 0);
        if (
          totalChars < 240 &&
          /This post is for paid subscribers|Subscribe to .* to keep reading/i.test(html)
        ) {
          return { ok: false, title, content: '', pubDateMs, skippedReason: 'paywall' };
        }
      }
    }
  }

  // Deduplicate adjacent identical paragraphs & remove title if repeated as first line
  const deduped: string[] = [];
  for (const p of paragraphs) {
    if (!p) continue;
    if (deduped.length === 0 && title && p === title) continue;
    if (deduped[deduped.length - 1] === p) continue;
    deduped.push(p);
  }

  const totalBodyChars = deduped.reduce((s, p) => s + p.length, 0);
  if (!title || totalBodyChars < 80) {
    return { ok: false, title, content: '', pubDateMs, skippedReason: 'too-short' };
  }

  let finalTitle = title;
  let finalBody = formatArticleDocument(title, feed.name, pubDateMs, deduped, cleanLink, feed.lang);

  if (options.autoConvertSimplified && feed.lang === 'zh') {
    finalTitle = convertTraditionalToSimplified(finalTitle);
    finalBody = convertTraditionalToSimplified(finalBody);
  }

  return {
    ok: true,
    title: finalTitle,
    content: finalBody,
    pubDateMs: pubDateMs || Date.now(),
  };
}

export function buildRssArticleDocTitle(title: string, pubDateMs?: number): string {
  const cleanTitle = (title || '无标题文章')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (typeof pubDateMs === 'number' && Number.isFinite(pubDateMs) && pubDateMs > 0) {
    const d = new Date(pubDateMs);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${mm}${dd}-${cleanTitle}`;
  }
  return cleanTitle;
}

export function getLocalDateKey(ts = Date.now()): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

/**
 * Returns local midnight of yesterday (start of the 2-day window: yesterday + today).
 */
export function getStartOfYesterdayMs(now = Date.now()): number {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1, 0, 0, 0, 0).getTime();
}

/**
 * Returns local midnight of (days - 1) days ago so `days = 3` covers today + previous 2 days.
 * Returns 0 when `days <= 0` (unlimited range).
 */
export function getStartOfDaysAgoMs(days: number, now = Date.now()): number {
  if (!Number.isFinite(days) || days <= 0) return 0;
  const d = new Date(now);
  const offset = Math.max(0, Math.round(days) - 1);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - offset, 0, 0, 0, 0).getTime();
}
