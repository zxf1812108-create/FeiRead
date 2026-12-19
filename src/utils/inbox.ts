import { sha256Hex } from './textParser';

export const INBOX_FOLDER_ID = '__inbox__';
export const INBOX_FOLDER_NAME = 'inbox';

export const DAILY_FOLDER_NAME = 'The Daily';
export const DAILY_FOLDER_DEFAULT_ID = 'folder_the_daily';

export function isReservedInboxName(name: string): boolean {
  return name.trim().toLowerCase() === INBOX_FOLDER_NAME;
}

export function isDailyFolderName(name: string | null | undefined): boolean {
  if (!name) return false;
  const normalized = name.trim().toLowerCase().replace(/[\s_-]+/g, ' ');
  return normalized === 'the daily' || normalized === 'thedaily';
}

export interface DuplicateCheckDoc {
  title: string;
  contentHash: string;
  folderId?: string | null;
  deleted?: boolean;
}

export type DuplicateResolveResult =
  | { action: 'skip'; contentHash: string }
  | { action: 'create'; title: string; contentHash: string };

function isSameOrNumberedTitle(docTitle: string, baseTitle: string): boolean {
  if (docTitle === baseTitle) return true;
  if (!docTitle.startsWith(`${baseTitle} (`) || !docTitle.endsWith(')')) return false;
  const numPart = docTitle.slice(baseTitle.length + 2, -1);
  return /^\d+$/.test(numPart);
}

/**
 * Minimalist duplicate handling:
 * - Same title (or numbered copy of same base title) + identical SHA-256 content hash => silently skip duplicate
 * - Same title + different content => never overwrite; auto-append " (2)", " (3)", ...
 * - When `scopeFolderId` is provided, duplicate & title collision checks are scoped to that target folder.
 */
export async function resolveDuplicateDocImport(
  rawTitle: string,
  content: string,
  existingDocs: DuplicateCheckDoc[],
  options?: { scopeFolderId?: string | null }
): Promise<DuplicateResolveResult> {
  const baseTitle = rawTitle.trim() || '导入文档';
  const contentHash = await sha256Hex(content);
  const liveDocs = existingDocs.filter((d) => {
    if (d.deleted) return false;
    if (options && 'scopeFolderId' in options) {
      return (d.folderId ?? null) === (options.scopeFolderId ?? null);
    }
    return true;
  });

  const hasExactDuplicate = liveDocs.some(
    (d) => d.contentHash === contentHash && isSameOrNumberedTitle(d.title, baseTitle)
  );

  if (hasExactDuplicate) {
    return { action: 'skip', contentHash };
  }

  const existingTitles = new Set(liveDocs.map((d) => d.title));
  if (!existingTitles.has(baseTitle)) {
    return { action: 'create', title: baseTitle, contentHash };
  }

  let index = 2;
  while (existingTitles.has(`${baseTitle} (${index})`)) {
    index++;
  }
  return { action: 'create', title: `${baseTitle} (${index})`, contentHash };
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function extractPathName(rawHref: string): string {
  const decodedXml = decodeXmlEntities(rawHref.trim());
  try {
    if (/^https?:\/\//i.test(decodedXml)) {
      return new URL(decodedXml).pathname;
    }
  } catch {
    // fall through
  }
  return decodedXml;
}

export interface RemoteInboxFile {
  name: string;
  relPath: string;
  /** Exact server-canonical pathname from <d:href> (e.g. /dav/FeiRead/The%20Daily/foo.txt) */
  hrefPath?: string;
  size?: number;
  /** Optional override baseUrl when discovered under Jianguoyun root /dav/ or 我的坚果云/FeiRead/ */
  baseUrl?: string;
}

export interface RemoteWebDavDir {
  name: string;
  relPath: string;
  /** Exact server-canonical pathname from <d:href> (always ending with '/') */
  hrefPath?: string;
}

export interface ParsedDropboxResult {
  files: RemoteInboxFile[];
  unsupportedCount: number;
  unsupportedNames: string[];
}

const SUPPORTED_TEXT_EXT_RE = /\.(txt|md|markdown|text)$/i;
const SUPPORTED_HTML_EXT_RE = /\.(html?|xhtml)$/i;
const KNOWN_UNSUPPORTED_EXT_RE =
  /\.(pdf|docx?|xlsx?|pptx?|epub|mobi|azw3?|rtf|odt|pages|numbers|key|xml|json|csv|zip|rar|7z|tar|gz|bz2|xz|mp3|m4a|wav|flac|ogg|aac|wma|mp4|mov|mkv|avi|webm|png|jpe?g|gif|webp|bmp|svg|ico|heic|tif?f|psd|ai|dmg|exe|msi|apk|ipa|db|sqlite|bin|dat)$/i;

export function isHtmlDropboxFileName(fileName: string): boolean {
  return SUPPORTED_HTML_EXT_RE.test(fileName.trim());
}

function safeDecodeUriPath(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    // Fallback: decode only valid %XX sequences so a stray literal '%' doesn't break decoding of %20 etc.
    return raw.replace(/%([0-9a-fA-F]{2})/g, (full) => {
      try {
        return decodeURIComponent(full);
      } catch {
        return full;
      }
    });
  }
}

/**
 * Encode a WebDAV path segment cleanly once (never double-encodes %20 -> %2520,
 * handles stray literal '%' safely, and always encodes spaces, ?, #, and non-ASCII chars).
 */
export function encodeWebDavPathSegment(rawSegment: string): string {
  const decoded = safeDecodeUriPath(rawSegment);
  return encodeURIComponent(decoded).replace(
    /%(21|24|26|27|28|29|2A|2B|2C|3B|3D|40)/gi,
    (_, hex: string) => String.fromCharCode(parseInt(hex, 16))
  );
}

/**
 * Sanitize a server-returned <d:href> pathname while preserving its exact existing %XX escapes.
 * Only escapes raw unencoded characters (whitespace, control chars, ?, #, non-ASCII, stray %)
 * so OkHttp & Jianguoyun receive the exact canonical URI the server advertised.
 */
export function sanitizeServerHrefPath(rawPath: string): string {
  const normalized = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  return normalized
    .split('/')
    .map((seg) => {
      if (!seg) return '';
      // Preserve valid %XX sequences verbatim; encode any unsafe/non-ASCII/space/stray-% chars
      // Iterate full Unicode code points (Array.from) so 4-byte emoji surrogate pairs never throw URIError
      const chars = Array.from(seg);
      let out = '';
      for (let i = 0; i < chars.length; i++) {
        const ch = chars[i];
        if (
          ch === '%' &&
          i + 2 < chars.length &&
          /^[0-9a-fA-F]$/.test(chars[i + 1]) &&
          /^[0-9a-fA-F]$/.test(chars[i + 2])
        ) {
          out += `%${chars[i + 1]}${chars[i + 2]}`;
          i += 2;
          continue;
        }
        const code = ch.codePointAt(0) ?? 0;
        if (
          code > 0x7e ||
          code <= 0x20 ||
          ch === '%' ||
          ch === '?' ||
          ch === '#' ||
          ch === '"' ||
          ch === '<' ||
          ch === '>' ||
          ch === '\\' ||
          ch === '^' ||
          ch === '`' ||
          ch === '{' ||
          ch === '|' ||
          ch === '}'
        ) {
          out += encodeURIComponent(ch);
        } else {
          out += ch;
        }
      }
      return out;
    })
    .join('/');
}

/**
 * Extract only successful (2xx) <propstat> content from a <response> block when <propstat> is present,
 * preventing echoed missing properties in a 404 <propstat> from polluting property matching.
 */
function extractOkPropstatContent(responseBlock: string): string {
  const propstatRe =
    /<(?:[a-zA-Z0-9_-]+:)?propstat\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?propstat>/gi;
  const okParts: string[] = [];
  let hasAnyPropstat = false;
  let m: RegExpExecArray | null;
  while ((m = propstatRe.exec(responseBlock)) !== null) {
    hasAnyPropstat = true;
    const ps = m[1];
    const statusMatch = ps.match(
      /<(?:[a-zA-Z0-9_-]+:)?status\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?status>/i
    );
    if (!statusMatch || /\b2\d\d\b/.test(statusMatch[1])) {
      okParts.push(ps);
    }
  }
  if (!hasAnyPropstat) return responseBlock;
  return okParts.length > 0 ? okParts.join('\n') : responseBlock;
}

function normalizeUrlPathname(url: string, fallback: string): string {
  try {
    return new URL(url).pathname.replace(/\/+$/, '');
  } catch {
    return (url || fallback).replace(/\/+$/, '');
  }
}

function isSupportedDropboxFileName(decodedName: string, contentType?: string): boolean {
  if (SUPPORTED_TEXT_EXT_RE.test(decodedName)) return true;
  if (SUPPORTED_HTML_EXT_RE.test(decodedName)) return true;
  if (KNOWN_UNSUPPORTED_EXT_RE.test(decodedName)) return false;

  // Reject any unrecognized short ASCII file extension (e.g. .log, .ini, .fb2, .py) unless MIME is text/plain or text/html
  const trailingExtMatch = decodedName.match(/\.([a-zA-Z0-9]{1,6})$/);
  const lowerMime = (contentType || '').trim().toLowerCase();
  if (trailingExtMatch) {
    return (
      lowerMime.startsWith('text/plain') ||
      lowerMime.startsWith('text/markdown') ||
      lowerMime.startsWith('text/html') ||
      lowerMime.startsWith('application/xhtml+xml')
    );
  }

  // Extensionless filename (e.g. "261204-The End of the Cybertruck"): accept unless MIME is clearly non-text binary
  if (
    lowerMime &&
    !lowerMime.startsWith('text/') &&
    lowerMime !== 'application/octet-stream' &&
    lowerMime !== 'binary/octet-stream'
  ) {
    return false;
  }
  return true;
}

/**
 * Parse WebDAV PROPFIND XML (Depth: 1) on a parent directory (e.g. `/dav/FeiRead/`)
 * to discover direct child collection directories while preserving their exact remote casing & encoding.
 */
export function parseWebDavChildDirsXml(xml: string, parentDirUrl: string): RemoteWebDavDir[] {
  if (!xml) return [];

  const parentPath = normalizeUrlPathname(parentDirUrl, '/dav/FeiRead');
  const normalizedParentPath = safeDecodeUriPath(parentPath).toLowerCase();

  const dirs: RemoteWebDavDir[] = [];
  const seenKeys = new Set<string>();
  const responseRe =
    /<(?:[a-zA-Z0-9_-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?response>/gi;
  let match: RegExpExecArray | null;

  while ((match = responseRe.exec(xml)) !== null) {
    const block = match[1];
    const hrefMatch = block.match(
      /<(?:[a-zA-Z0-9_-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?href>/i
    );
    if (!hrefMatch) continue;

    const okProps = extractOkPropstatContent(block);
    const rawPath = extractPathName(hrefMatch[1]);
    const isCollection =
      /<(?:[a-zA-Z0-9_-]+:)?collection\b/i.test(okProps) || rawPath.endsWith('/');
    if (!isCollection) continue;

    const trimmedPath = rawPath.replace(/\/+$/, '');
    if (
      !trimmedPath ||
      trimmedPath === parentPath ||
      safeDecodeUriPath(trimmedPath).toLowerCase() === normalizedParentPath
    ) {
      continue;
    }

    const lastSlash = trimmedPath.lastIndexOf('/');
    const rawSegment = lastSlash >= 0 ? trimmedPath.slice(lastSlash + 1) : trimmedPath;
    if (!rawSegment) continue;

    const decodedName = safeDecodeUriPath(rawSegment);
    if (!decodedName || decodedName.startsWith('.')) continue;

    const encodedSegment = encodeWebDavPathSegment(rawSegment);
    const relPath = `${encodedSegment}/`;
    const hrefPath = trimmedPath.startsWith('/') ? `${sanitizeServerHrefPath(trimmedPath)}/` : undefined;
    const dedupeKey = (hrefPath || relPath).toLowerCase();
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    dirs.push({ name: decodedName, relPath, hrefPath });
  }

  return dirs;
}

/**
 * Parse WebDAV PROPFIND XML (Depth: 1) for files inside a dropbox folder
 * (e.g., `inbox/` or `The Daily/`), returning both eligible text/html files and skipped non-text count.
 */
export function parseWebDavDropboxXmlDetailed(
  xml: string,
  dirUrl: string,
  encodedDirPrefix: string
): ParsedDropboxResult {
  if (!xml) return { files: [], unsupportedCount: 0, unsupportedNames: [] };

  const hasLeadingSlash = encodedDirPrefix.trim().startsWith('/');
  const cleanPrefix = encodedDirPrefix.replace(/^\/+|\/+$/g, '');
  const dirPath = normalizeUrlPathname(dirUrl, `/dav/FeiRead/${cleanPrefix}`);
  const normalizedDirPath = safeDecodeUriPath(dirPath).toLowerCase();

  const files: RemoteInboxFile[] = [];
  const unsupportedNames: string[] = [];
  const seenNames = new Set<string>();
  const responseRe =
    /<(?:[a-zA-Z0-9_-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?response>/gi;
  let match: RegExpExecArray | null;

  while ((match = responseRe.exec(xml)) !== null) {
    const block = match[1];
    const hrefMatch = block.match(
      /<(?:[a-zA-Z0-9_-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?href>/i
    );
    if (!hrefMatch) continue;

    const okProps = extractOkPropstatContent(block);
    const rawPath = extractPathName(hrefMatch[1]);
    const isCollection =
      /<(?:[a-zA-Z0-9_-]+:)?collection\b/i.test(okProps) || rawPath.endsWith('/');
    if (isCollection) continue;

    const trimmedPath = rawPath.replace(/\/+$/, '');
    if (
      !trimmedPath ||
      trimmedPath === dirPath ||
      safeDecodeUriPath(trimmedPath).toLowerCase() === normalizedDirPath
    ) {
      continue;
    }

    const lastSlash = trimmedPath.lastIndexOf('/');
    const rawSegment = lastSlash >= 0 ? trimmedPath.slice(lastSlash + 1) : trimmedPath;
    if (!rawSegment) continue;

    const decodedName = safeDecodeUriPath(rawSegment);

    if (!decodedName || decodedName.startsWith('.')) continue;
    if (seenNames.has(decodedName)) continue;
    seenNames.add(decodedName);

    const mimeMatch = okProps.match(
      /<(?:[a-zA-Z0-9_-]+:)?getcontenttype\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?getcontenttype>/i
    );
    const contentType = mimeMatch ? decodeXmlEntities(mimeMatch[1]).trim() : '';

    if (!isSupportedDropboxFileName(decodedName, contentType)) {
      unsupportedNames.push(decodedName);
      continue;
    }

    const lenMatch = okProps.match(
      /<(?:[a-zA-Z0-9_-]+:)?getcontentlength\b[^>]*>\s*(\d+)\s*<\/(?:[a-zA-Z0-9_-]+:)?getcontentlength>/i
    );
    const parsedSize = lenMatch ? Number.parseInt(lenMatch[1], 10) : undefined;

    const encodedPrefix = cleanPrefix
      .split('/')
      .filter(Boolean)
      .map((seg) => encodeWebDavPathSegment(seg))
      .join('/');
    const relPathPrefix = encodedPrefix
      ? hasLeadingSlash
        ? `/${encodedPrefix}`
        : encodedPrefix
      : '';
    const encodedSegment = encodeWebDavPathSegment(rawSegment);
    const hrefPath = trimmedPath.startsWith('/') ? sanitizeServerHrefPath(trimmedPath) : undefined;

    files.push({
      name: decodedName,
      relPath: relPathPrefix ? `${relPathPrefix}/${encodedSegment}` : encodedSegment,
      hrefPath,
      size: typeof parsedSize === 'number' && Number.isFinite(parsedSize) ? parsedSize : undefined,
    });
  }

  return {
    files,
    unsupportedCount: unsupportedNames.length,
    unsupportedNames,
  };
}

/**
 * Parse WebDAV PROPFIND XML (Depth: 1) for supported text/markdown/html files inside a dropbox folder.
 */
export function parseWebDavDropboxXml(
  xml: string,
  dirUrl: string,
  encodedDirPrefix: string
): RemoteInboxFile[] {
  return parseWebDavDropboxXmlDetailed(xml, dirUrl, encodedDirPrefix).files;
}

/**
 * Parse WebDAV PROPFIND XML (Depth: 1) for files inside the inbox/ folder.
 */
export function parseWebDavInboxXml(xml: string, inboxDirUrl: string): RemoteInboxFile[] {
  return parseWebDavDropboxXml(xml, inboxDirUrl, INBOX_FOLDER_NAME);
}
