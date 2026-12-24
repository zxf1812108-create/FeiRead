import { Capacitor, CapacitorHttp, registerPlugin } from '@capacitor/core';
import {
  ArticleDoc,
  FolderNode,
  ManifestDocEntry,
  PurgedSyncRecords,
  QuotaStats,
  RemoteManifest,
  SyncedFetchSubscriptions,
  SyncedTreeState,
  WebDavConfig,
} from '../types';
import {
  computeOrderedInsertOrder,
  getFrontOrderStart,
  parseDropboxDocDateMs,
} from './docOrdering';
import { mergeSyncedFetchSubscriptions } from './fetchSubscriptionSync';
import {
  decodeManifestPayload,
  decryptText,
  encodeManifestPayload,
  encryptText,
  isEncryptedPayload,
} from './crypto';
import { getRuntimeEncryptionPassword } from './secureSecret';
import {
  DAILY_FOLDER_DEFAULT_ID,
  DAILY_FOLDER_NAME,
  INBOX_FOLDER_ID,
  INBOX_FOLDER_NAME,
  isDailyFolderName,
  isHtmlDropboxFileName,
  isReservedInboxName,
  parseWebDavChildDirsXml,
  parseWebDavDropboxXmlDetailed,
  RemoteInboxFile,
  RemoteWebDavDir,
  resolveDuplicateDocImport,
} from './inbox';
import { convertHtmlToMarkdown } from './epubParser';
import {
  DEFAULT_CLOUD_SYNC_MAX_SIZE_KB,
  getEffectiveCloudSyncMaxSizeKb,
  normalizeCloudSyncMaxSizeKb,
} from './storage';
import { extractExcerpt, getByteSize, sha256Hex } from './textParser';
import { isTrashExpired, purgeExpiredTrash } from './trash';
import {
  mergeReadingNotes,
  notesEqual,
  notesSignature,
  relocateNotesAfterContentEdit,
  sanitizeNotesList,
} from './notes';
import {
  extractBackupAnchorText,
  extractReadAnchorText,
  isProgressMeaningfullyDifferent,
  reconcileReadingProgress,
  relocateCharOffsetByAnchor,
  relocateOffsetAfterContentEdit,
} from './progressSync';
import { extractSyncedAudioFields, mergeSyncedAudioState } from './audioSync';

interface ProxyResponse {
  ok: boolean;
  status: number;
  statusText?: string;
  etag?: string;
  lastModified?: string;
  body?: string;
  bytesTransferred?: number;
  error?: string;
}

interface WebDavNativePlugin {
  request(options: {
    url: string;
    method: string;
    headers?: Record<string, string>;
    body?: string;
    contentType?: string;
  }): Promise<{
    status: number;
    statusText?: string;
    finalUrl?: string;
    body?: string;
    etag?: string;
    lastModified?: string;
    error?: string;
  }>;
}

const WebDavNative = registerPlugin<WebDavNativePlugin>('WebDavNative');

export const DEFAULT_JIANGUOYUN_URL = 'https://dav.jianguoyun.com/dav/FeiRead/';
export const CLOUD_SHORT_DOC_MAX_BYTES = 200 * 1024; // Default 200 KB limit

const MANIFEST_PATH = '_manifest.json';
const DOCS_DIR = 'docs/';
const INBOX_DIR = `${INBOX_FOLDER_NAME}/`;
const DAILY_WEBDAV_PREFIX = encodeURIComponent(DAILY_FOLDER_NAME);
const DAILY_WEBDAV_DIR = `${DAILY_WEBDAV_PREFIX}/`;
const ensuredInboxBaseUrls = new Set<string>();
const ensuredDailyBaseUrls = new Set<string>();
const ALT_DROPBOX_CACHE_TTL_MS = 10 * 60 * 1000;
const altDropboxDiscoveryCache = new Map<
  string,
  {
    checkedAt: number;
    inboxDirs: Array<{ baseUrl: string; hrefPath: string; label: string }>;
    dailyDirs: Array<{ baseUrl: string; hrefPath: string; label: string }>;
  }
>();
const EMPTY_CONTENT_SHA256 =
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

export function isDocBodyMissing(doc: ArticleDoc): boolean {
  if (doc.deleted) return false;
  if (doc.syncStatus === 'remote-only') return true;
  if (doc.content.length > 0) return false;
  return (
    doc.byteSize > 0 ||
    (Boolean(doc.contentHash) && doc.contentHash !== EMPTY_CONTENT_SHA256)
  );
}

function trimManifestExcerpt(excerpt: string): string {
  const clean = (excerpt || '').trim();
  if (clean.length <= 48) return clean;
  return `${clean.slice(0, 48).trim()}…`;
}

/**
 * Normalize user-entered WebDAV URL:
 * - Trims whitespace & auto-prepends https:// if protocol is omitted
 * - Percent-encodes non-ASCII folder names cleanly via URL()
 * - For Jianguoyun bare root (https://dav.jianguoyun.com/dav/), automatically appends FeiRead/
 *   because Jianguoyun forbids uploading files directly into /dav/ root.
 */
export function normalizeWebDavBaseUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return DEFAULT_JIANGUOYUN_URL;

  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    const host = parsed.hostname.toLowerCase();
    let pathname = parsed.pathname || '/';

    if (host === 'dav.jianguoyun.com') {
      const cleanedPath = pathname.replace(/\/+$/, '');
      if (cleanedPath === '' || cleanedPath === '/dav') {
        pathname = '/dav/FeiRead/';
      }
    }

    if (!pathname.endsWith('/')) {
      pathname = `${pathname}/`;
    }
    parsed.pathname = pathname;
    return parsed.toString();
  } catch {
    return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
  }
}

function encodeBasicAuthUtf8(username: string, password: string): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return `Basic ${btoa(binary)}`;
}

function getHeaderCaseInsensitive(
  headers: Record<string, string> | undefined,
  name: string
): string {
  if (!headers) return '';
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return v;
  }
  return '';
}

function isSuccessHttpStatus(status: number): boolean {
  return (status >= 200 && status < 300) || status === 304;
}

const PROPFIND_MINIMAL_XML =
  '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:getcontenttype/><d:getetag/><d:getlastmodified/></d:prop></d:propfind>';
const PROPFIND_ALLPROP_XML =
  '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:allprop/></d:propfind>';

function hasWebDavResponseXml(body: string | undefined): boolean {
  if (!body) return false;
  return /<(?:[a-zA-Z0-9_-]+:)?(?:response|multistatus)\b/i.test(body);
}

function getJianguoyunDavRootUrl(baseUrl: string): string | null {
  try {
    const parsed = new URL(baseUrl);
    if (parsed.hostname.toLowerCase() !== 'dav.jianguoyun.com') return null;
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length >= 2 && segments[0].toLowerCase() === 'dav') {
      return `${parsed.origin}/dav/`;
    }
    return null;
  } catch {
    return null;
  }
}

function getBaseFolderName(baseUrl: string): string {
  try {
    const segments = new URL(baseUrl).pathname.split('/').filter(Boolean);
    if (segments.length === 0) return 'FeiRead';
    return safeDecodeLabel(segments[segments.length - 1]);
  } catch {
    return 'FeiRead';
  }
}

function safeDecodeLabel(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function resolveWebDavEndpoint(
  baseUrl: string,
  relativeOrAbsPath: string
): { proxyBaseUrl: string; proxyRelPath: string; fullUrl: string } {
  const cleanBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  if (relativeOrAbsPath.startsWith('/')) {
    try {
      const origin = new URL(cleanBase).origin;
      const proxyRelPath = relativeOrAbsPath.replace(/^\/+/, '');
      return {
        proxyBaseUrl: `${origin}/`,
        proxyRelPath,
        fullUrl: `${origin}/${proxyRelPath}`,
      };
    } catch {
      // fall through
    }
  }
  const cleanRel = relativeOrAbsPath.replace(/^\/+/, '');
  return {
    proxyBaseUrl: cleanBase,
    proxyRelPath: cleanRel,
    fullUrl: `${cleanBase}${cleanRel}`,
  };
}

async function callWebDavUrlNative(
  url: string,
  username: string,
  password: string,
  method: 'GET' | 'PUT' | 'MKCOL' | 'DELETE' | 'PROPFIND' | 'HEAD',
  options?: { body?: string; ifNoneMatch?: string; ifMatch?: string; depth?: '0' | '1' }
): Promise<ProxyResponse> {
  const sendOnce = async (propfindMode: 'minimal' | 'allprop' | 'empty'): Promise<ProxyResponse> => {
    const headers: Record<string, string> = {
      Authorization: encodeBasicAuthUtf8(username, password),
      'User-Agent': 'FeiRead-Android/1.0',
    };
    if (options?.ifNoneMatch) headers['If-None-Match'] = options.ifNoneMatch;
    if (options?.ifMatch) headers['If-Match'] = options.ifMatch;
    if (options?.depth) headers['Depth'] = options.depth;

    const propfindBody =
      propfindMode === 'empty'
        ? ''
        : propfindMode === 'allprop'
          ? PROPFIND_ALLPROP_XML
          : options?.body !== undefined
            ? options.body
            : PROPFIND_MINIMAL_XML;

    const contentType =
      method === 'PUT'
        ? url.endsWith('.json')
          ? 'application/json; charset=utf-8'
          : 'text/plain; charset=utf-8'
        : method === 'PROPFIND'
          ? 'application/xml; charset=utf-8'
          : 'text/plain; charset=utf-8';

    if (method === 'PUT' || (method === 'PROPFIND' && propfindBody !== '')) {
      headers['Content-Type'] = contentType;
    }

    if (Capacitor.isPluginAvailable('WebDavNative')) {
      try {
        const res = await WebDavNative.request({
          url,
          method,
          headers,
          body:
            method === 'PUT'
              ? (options?.body ?? '')
              : method === 'PROPFIND'
                ? propfindBody
                : undefined,
          contentType,
        });

        const status = res.status || 0;
        if (status === 0 && res.error) {
          return { ok: false, status: 0, error: res.error };
        }

        const rawBody = typeof res.body === 'string' ? res.body : '';
        return {
          ok: isSuccessHttpStatus(status),
          status,
          statusText: res.statusText,
          etag: res.etag,
          lastModified: res.lastModified,
          body: status === 304 ? '' : rawBody,
          bytesTransferred: status === 304 ? 0 : getByteSize(rawBody),
        };
      } catch (err) {
        return {
          ok: false,
          status: 0,
          error: err instanceof Error ? err.message : '坚果云网络请求失败',
        };
      }
    }

    try {
      const res = await CapacitorHttp.request({
        url,
        method,
        headers,
        data:
          method === 'PUT'
            ? (options?.body ?? '')
            : method === 'PROPFIND' && propfindBody !== ''
              ? propfindBody
              : undefined,
        responseType: 'text',
      });

      const status = res.status || 0;
      const rawBody =
        typeof res.data === 'string'
          ? res.data
          : res.data != null
            ? JSON.stringify(res.data)
            : '';
      const etag = getHeaderCaseInsensitive(res.headers, 'etag');
      const lastModified = getHeaderCaseInsensitive(res.headers, 'last-modified');

      return {
        ok: isSuccessHttpStatus(status),
        status,
        etag,
        lastModified,
        body: status === 304 ? '' : rawBody,
        bytesTransferred: status === 304 ? 0 : getByteSize(rawBody),
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        error: err instanceof Error ? err.message : '坚果云网络请求失败',
      };
    }
  };

  const firstRes = await sendOnce('minimal');
  if (method !== 'PROPFIND') {
    return firstRes;
  }
  const needsFallback = (res: ProxyResponse) =>
    res.status === 400 ||
    res.status === 403 ||
    res.status === 500 ||
    res.status === 501 ||
    (res.ok && !hasWebDavResponseXml(res.body));
  if (!needsFallback(firstRes)) {
    return firstRes;
  }
  const secondRes = await sendOnce('allprop');
  if (!needsFallback(secondRes)) {
    return secondRes;
  }
  const thirdRes = await sendOnce('empty');
  if (thirdRes.ok && hasWebDavResponseXml(thirdRes.body)) {
    return thirdRes;
  }
  return secondRes.ok ? secondRes : firstRes.ok ? firstRes : thirdRes;
}

async function callWebDavUrl(
  baseUrl: string,
  username: string,
  password: string,
  method: 'GET' | 'PUT' | 'MKCOL' | 'DELETE' | 'PROPFIND' | 'HEAD',
  relativePath: string,
  options?: { body?: string; ifNoneMatch?: string; ifMatch?: string; depth?: '0' | '1' }
): Promise<ProxyResponse> {
  const endpoint = resolveWebDavEndpoint(baseUrl, relativePath);

  if (Capacitor.isNativePlatform()) {
    return callWebDavUrlNative(endpoint.fullUrl, username, password, method, options);
  }

  try {
    const res = await fetch('/api/webdav/proxy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        baseUrl: endpoint.proxyBaseUrl,
        username,
        password,
        method,
        relativePath: endpoint.proxyRelPath,
        body: options?.body,
        ifNoneMatch: options?.ifNoneMatch,
        ifMatch: options?.ifMatch,
        depth: options?.depth,
      }),
    });

    const text = await res.text();
    try {
      const parsed = JSON.parse(text) as ProxyResponse;
      return {
        ok: Boolean(parsed.ok),
        status: typeof parsed.status === 'number' ? parsed.status : res.status,
        statusText: parsed.statusText,
        etag: parsed.etag,
        lastModified: parsed.lastModified,
        body: parsed.body,
        bytesTransferred: parsed.bytesTransferred,
        error: parsed.error,
      };
    } catch {
      return {
        ok: false,
        status: res.status || 0,
        error: `同步代理返回异常（HTTP ${res.status}）`,
      };
    }
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : '网络请求失败，请检查网络连接',
    };
  }
}

async function callWebDav(
  config: WebDavConfig,
  method: 'GET' | 'PUT' | 'MKCOL' | 'DELETE' | 'PROPFIND' | 'HEAD',
  relativePath: string,
  options?: { body?: string; ifNoneMatch?: string; ifMatch?: string; depth?: '0' | '1' }
): Promise<ProxyResponse> {
  const normalizedBase = normalizeWebDavBaseUrl(config.baseUrl);
  return callWebDavUrl(
    normalizedBase,
    config.username.trim(),
    config.password.trim(),
    method,
    relativePath,
    options
  );
}

/**
 * Recursively create missing collection folders on WebDAV (e.g. /dav/FeiRead/ and optionally docs/).
 * Note: Jianguoyun often returns 403 or 405 when MKCOL is called on a sync folder that ALREADY exists;
 * verify with PROPFIND Depth: 0 before treating 403 as an authentication error.
 */
async function ensureRemoteDirectories(
  config: WebDavConfig,
  includeDocsDir = false
): Promise<{ requests: number; authFailedStatus?: number; docsReady: boolean }> {
  const normalizedBase = normalizeWebDavBaseUrl(config.baseUrl);
  const username = config.username.trim();
  const password = config.password.trim();
  let requests = 0;

  const ensureSingleDirUrl = async (
    targetDirUrl: string
  ): Promise<{ ready: boolean; authFailedStatus?: number }> => {
    requests++;
    const res = await callWebDavUrl(targetDirUrl, username, password, 'MKCOL', '');
    if (res.ok || res.status === 201 || res.status === 405 || res.status === 301 || res.status === 302) {
      return { ready: true };
    }
    if (res.status === 401) {
      return { ready: false, authFailedStatus: 401 };
    }
    if (res.status === 403) {
      // Jianguoyun returns 403 on MKCOL for existing top-level sync folders; verify via PROPFIND
      requests++;
      const probe = await callWebDavUrl(targetDirUrl, username, password, 'PROPFIND', '', {
        depth: '0',
      });
      if (probe.ok) {
        return { ready: true };
      }
      if (probe.status === 401 || probe.status === 403) {
        return { ready: false, authFailedStatus: probe.status };
      }
      return { ready: false };
    }
    return { ready: false };
  };

  try {
    const parsed = new URL(normalizedBase);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const isJianguoyun = parsed.hostname.toLowerCase() === 'dav.jianguoyun.com';
    const startIdx = isJianguoyun && segments[0]?.toLowerCase() === 'dav' ? 1 : 0;

    let currentPath = startIdx > 0 ? `/${segments.slice(0, startIdx).join('/')}/` : '/';
    for (let i = startIdx; i < segments.length; i++) {
      currentPath = `${currentPath}${segments[i]}/`;
      const targetDir = `${parsed.origin}${currentPath}`;
      const step = await ensureSingleDirUrl(targetDir);
      if (step.authFailedStatus) {
        return { requests, authFailedStatus: step.authFailedStatus, docsReady: false };
      }
    }
  } catch {
    const step = await ensureSingleDirUrl(normalizedBase);
    if (step.authFailedStatus) {
      return { requests, authFailedStatus: step.authFailedStatus, docsReady: false };
    }
  }

  let docsReady = true;
  if (includeDocsDir) {
    const docsStep = await ensureSingleDirUrl(`${normalizedBase}${DOCS_DIR}`);
    if (docsStep.authFailedStatus) {
      return { requests, authFailedStatus: docsStep.authFailedStatus, docsReady: false };
    }
    docsReady = docsStep.ready;

    // Dropbox folders are best-effort conveniences — never fail docsReady on existing/403 responses
    if (!ensuredInboxBaseUrls.has(normalizedBase)) {
      const inboxStep = await ensureSingleDirUrl(`${normalizedBase}${INBOX_DIR}`);
      if (inboxStep.ready) {
        ensuredInboxBaseUrls.add(normalizedBase);
      }
    }

    if (!ensuredDailyBaseUrls.has(normalizedBase)) {
      const dailyStep = await ensureSingleDirUrl(`${normalizedBase}${DAILY_WEBDAV_DIR}`);
      if (dailyStep.ready) {
        ensuredDailyBaseUrls.add(normalizedBase);
      }
    }
  }

  return { requests, docsReady };
}

function formatSyncHttpError(prefix: string, res: ProxyResponse): string {
  if (res.status === 401 || res.status === 403) {
    return `坚果云认证失败（HTTP ${res.status}），请确认填写的是坚果云「应用密码」而非登录密码`;
  }
  if (res.status === 503 || res.status === 429) {
    return `坚果云请求过于频繁（HTTP ${res.status}），请稍后再试`;
  }
  if (res.status === 409) {
    return `${prefix}（HTTP 409）：远端目录不存在，请先在坚果云中创建对应文件夹或检查同步地址`;
  }
  if (res.status === 0) {
    return res.error || `${prefix}：无法连接服务器，请检查网络或同步地址`;
  }
  return res.error || `${prefix}（HTTP ${res.status}）`;
}

export async function testWebDavConnection(
  rawConfig: WebDavConfig,
  options?: { candidateEncryptionPassword?: string }
): Promise<{ ok: boolean; message: string }> {
  const config: WebDavConfig = {
    ...rawConfig,
    baseUrl: normalizeWebDavBaseUrl(rawConfig.baseUrl),
    username: rawConfig.username.trim(),
    password: rawConfig.password.trim(),
  };
  if (!config.username || !config.password) {
    return { ok: false, message: '请先填写坚果云账号和应用密码。' };
  }

  const maxKb = getEffectiveCloudSyncMaxSizeKb(config);
  const maxBytes = (maxKb > 0 ? maxKb : DEFAULT_CLOUD_SYNC_MAX_SIZE_KB) * 1024;
  const result = await callWebDav(config, 'PROPFIND', '', { depth: '1' });

  if (result.status === 401 || result.status === 403) {
    return {
      ok: false,
      message: `鉴权失败（HTTP ${result.status}）：请确认填写的是坚果云「应用密码」，而非登录密码。`,
    };
  }
  if (result.status === 429 || result.status === 503) {
    return {
      ok: false,
      message: `坚果云请求过于频繁（HTTP ${result.status}），请稍候再试。`,
    };
  }

  const baseLabel = getBaseFolderName(config.baseUrl);
  let baseFolderMissingNote = '';
  let baseFolderAutoCreated = false;
  let baseExists = result.ok;

  if (result.status === 404 || result.status === 409) {
    const ensured = await ensureRemoteDirectories(config, true);
    if (ensured.authFailedStatus && ensured.authFailedStatus === 401) {
      return {
        ok: false,
        message: '鉴权失败（HTTP 401）：请确认填写的是坚果云「应用密码」，而非登录密码。',
      };
    }
    if (ensured.docsReady) {
      baseFolderAutoCreated = true;
    } else {
      baseFolderMissingNote = `未找到根目录 ${baseLabel}/`;
    }
  } else if (!result.ok) {
    return { ok: false, message: formatSyncHttpError('连接异常', result) };
  }

  const childDirs =
    baseExists && result.body ? parseWebDavChildDirsXml(result.body, config.baseUrl) : [];
  const inboxDirs = childDirs.filter((d) => isReservedInboxName(d.name));
  const dailyDirs = childDirs.filter((d) => isDailyFolderName(d.name));

  const inspectDir = async (dirHrefOrRel: string, dirPrefix: string, baseUrl = config.baseUrl) => {
    const res = await callWebDavUrl(
      baseUrl,
      config.username,
      config.password,
      'PROPFIND',
      dirHrefOrRel,
      { depth: '1' }
    );
    if (!res.ok || !res.body) {
      return {
        ok: false,
        status: res.status,
        eligible: 0,
        oversized: 0,
        unsupported: 0,
        unsupportedNames: [] as string[],
      };
    }
    const dirUrl = resolveWebDavEndpoint(baseUrl, dirHrefOrRel).fullUrl;
    const parsed = parseWebDavDropboxXmlDetailed(res.body, dirUrl, dirPrefix);
    const eligible = parsed.files.filter((f) => f.size === undefined || f.size <= maxBytes).length;
    return {
      ok: true,
      status: res.status,
      eligible,
      oversized: parsed.files.length - eligible,
      unsupported: parsed.unsupportedCount,
      unsupportedNames: parsed.unsupportedNames,
    };
  };

  let dailyEligible = 0;
  let dailyOversized = 0;
  let dailyUnsupported = 0;
  let dailyUnsupportedSample = '';
  let inboxEligible = 0;
  let inboxOversized = 0;
  let inboxUnsupported = 0;

  for (const d of dailyDirs) {
    const stats = await inspectDir(d.hrefPath || d.relPath, d.relPath);
    dailyEligible += stats.eligible;
    dailyOversized += stats.oversized;
    dailyUnsupported += stats.unsupported;
    if (!dailyUnsupportedSample && stats.unsupportedNames[0]) {
      dailyUnsupportedSample = stats.unsupportedNames[0];
    }
  }
  for (const d of inboxDirs) {
    const stats = await inspectDir(d.hrefPath || d.relPath, d.relPath);
    inboxEligible += stats.eligible;
    inboxOversized += stats.oversized;
    inboxUnsupported += stats.unsupported;
  }

  // Also check if user put files in `我的坚果云/FeiRead/The Daily` or `/dav/The Daily`
  let altNote = '';
  const davRootUrl = getJianguoyunDavRootUrl(config.baseUrl);
  if (davRootUrl && dailyEligible === 0 && inboxEligible === 0) {
    const davRootRes = await callWebDavUrl(
      davRootUrl,
      config.username,
      config.password,
      'PROPFIND',
      '',
      { depth: '1' }
    );
    if (davRootRes.ok && davRootRes.body) {
      const topDirs = parseWebDavChildDirsXml(davRootRes.body, davRootUrl);
      const altTargets: Array<{ label: string; hrefPath: string; prefix: string }> = [];
      for (const td of topDirs) {
        if (isDailyFolderName(td.name) || isReservedInboxName(td.name)) {
          altTargets.push({
            label: td.name,
            hrefPath: td.hrefPath || td.relPath,
            prefix: td.relPath,
          });
        } else if (td.name === '我的坚果云') {
          const myRes = await callWebDavUrl(
            davRootUrl,
            config.username,
            config.password,
            'PROPFIND',
            td.hrefPath || td.relPath,
            { depth: '1' }
          );
          if (myRes.ok && myRes.body) {
            const myUrl = resolveWebDavEndpoint(davRootUrl, td.hrefPath || td.relPath).fullUrl;
            const myChildren = parseWebDavChildDirsXml(myRes.body, myUrl);
            for (const mc of myChildren) {
              if (isDailyFolderName(mc.name) || isReservedInboxName(mc.name)) {
                altTargets.push({
                  label: `我的坚果云/${mc.name}`,
                  hrefPath: mc.hrefPath || mc.relPath,
                  prefix: mc.relPath,
                });
              } else if (mc.name.toLowerCase() === baseLabel.toLowerCase()) {
                const nestedRes = await callWebDavUrl(
                  davRootUrl,
                  config.username,
                  config.password,
                  'PROPFIND',
                  mc.hrefPath || mc.relPath,
                  { depth: '1' }
                );
                if (nestedRes.ok && nestedRes.body) {
                  const nestedUrl = resolveWebDavEndpoint(
                    davRootUrl,
                    mc.hrefPath || mc.relPath
                  ).fullUrl;
                  const nestedChildren = parseWebDavChildDirsXml(nestedRes.body, nestedUrl);
                  for (const nc of nestedChildren) {
                    if (isDailyFolderName(nc.name) || isReservedInboxName(nc.name)) {
                      altTargets.push({
                        label: `我的坚果云/${mc.name}/${nc.name}`,
                        hrefPath: nc.hrefPath || nc.relPath,
                        prefix: nc.relPath,
                      });
                    }
                  }
                }
              }
            }
          }
        }
      }
      for (const alt of altTargets) {
        const stats = await inspectDir(alt.hrefPath, alt.prefix, davRootUrl);
        if (stats.eligible > 0 || stats.oversized > 0 || stats.unsupported > 0) {
          const total = stats.eligible + stats.oversized + stats.unsupported;
          altNote = `；在「${alt.label}」发现 ${total} 个文件（可同步 ${stats.eligible} 个）`;
          break;
        }
      }
    }
  }

  if (baseFolderAutoCreated) {
    return {
      ok: true,
      message: `连接成功，已创建 ${baseLabel}/ 目录${altNote}`,
    };
  }

  if (baseFolderMissingNote) {
    if (altNote) {
      return {
        ok: true,
        message: `连接成功（${baseFolderMissingNote}${altNote}）`,
      };
    }
    return {
      ok: false,
      message: `${baseFolderMissingNote}且无法自动创建，请先在坚果云新建 ${baseLabel} 同步文件夹。`,
    };
  }

  const parts: string[] = [];
  if (dailyDirs.length > 0) {
    const dDetails: string[] = [`${dailyEligible} 个可同步`];
    if (dailyOversized > 0) dDetails.push(`${dailyOversized} 个超上限`);
    if (dailyUnsupported > 0) {
      dDetails.push(
        `${dailyUnsupported} 个不支持格式${dailyUnsupportedSample ? `（如 ${dailyUnsupportedSample}）` : ''}`
      );
    }
    parts.push(`The Daily（${dDetails.join('，')}）`);
  } else {
    parts.push(`未发现 ${baseLabel}/The Daily`);
  }

  if (inboxDirs.length > 0) {
    const iDetails: string[] = [`${inboxEligible} 个可同步`];
    if (inboxOversized > 0) iDetails.push(`${inboxOversized} 个超上限`);
    if (inboxUnsupported > 0) iDetails.push(`${inboxUnsupported} 个不支持格式`);
    parts.push(`inbox（${iDetails.join('，')}）`);
  }

  let manifestNote = '';
  if (baseExists) {
    const manifestProbe = await callWebDav(config, 'GET', MANIFEST_PATH);
    if (manifestProbe.ok && manifestProbe.body) {
      const trimmedBody = manifestProbe.body.trim();
      const candidatePwd = (options?.candidateEncryptionPassword || '').trim();
      const usingCandidate = Boolean(candidatePwd);
      if (isEncryptedPayload(trimmedBody)) {
        const currentEncPwd =
          candidatePwd || (config.encryptionPassword || getRuntimeEncryptionPassword()).trim();
        if (!currentEncPwd) {
          manifestNote = '；云端索引已加密，但本机未设置加密密码';
        } else {
          const decoded = await decodeManifestPayload(trimmedBody, currentEncPwd);
          if (decoded.ok) {
            manifestNote = usingCandidate ? '；输入密码与云端索引匹配' : '；云端索引解密正常';
          } else {
            manifestNote = usingCandidate
              ? '；输入密码与云端旧索引不一致（保存时可选择重建云端索引）'
              : '；云端索引解密失败（密码与云端旧索引不一致，请点击「重设」处理）';
          }
        }
      } else {
        manifestNote = '；云端索引当前为明文状态';
      }
    }
  }

  return {
    ok: true,
    message: `连接成功 · ${parts.join('，')}${altNote}${manifestNote}`,
  };
}

export interface RemoteManifestProbeResult {
  status:
    | 'no-manifest'
    | 'plaintext'
    | 'decrypted'
    | 'wrong-password'
    | 'auth-error'
    | 'network-error';
  message?: string;
}

/**
 * Probe remote `_manifest.json` against a candidate encryption password before committing
 * first-time setup, password reset, or forced password clear.
 */
export async function probeRemoteManifestPassword(
  rawConfig: WebDavConfig,
  candidatePassword: string
): Promise<RemoteManifestProbeResult> {
  const config: WebDavConfig = {
    ...rawConfig,
    baseUrl: normalizeWebDavBaseUrl(rawConfig.baseUrl),
    username: rawConfig.username.trim(),
    password: rawConfig.password.trim(),
  };
  if (!config.username || !config.password) {
    return { status: 'no-manifest' };
  }
  const res = await callWebDav(config, 'GET', MANIFEST_PATH);
  if (res.status === 404 || res.status === 409) {
    return { status: 'no-manifest' };
  }
  if (res.status === 401) {
    return { status: 'auth-error', message: '坚果云账号或应用密码错误' };
  }
  if (res.status === 403) {
    // 403 on non-existent base folder on Jianguoyun -> treat as no manifest unless root auth fails
    const baseProbe = await callWebDav(config, 'PROPFIND', '', { depth: '0' });
    if (baseProbe.status === 401) {
      return { status: 'auth-error', message: '坚果云账号或应用密码错误' };
    }
    return { status: 'no-manifest' };
  }
  if (!res.ok) {
    return { status: 'network-error', message: formatSyncHttpError('检测云端索引失败', res) };
  }
  const trimmedBody = (res.body || '').trim();
  if (!trimmedBody) {
    return { status: 'no-manifest' };
  }
  if (!isEncryptedPayload(trimmedBody)) {
    return { status: 'plaintext' };
  }
  const pwd = candidatePassword.trim();
  if (!pwd) {
    return { status: 'wrong-password', message: '云端目录索引已加密' };
  }
  const decoded = await decodeManifestPayload(trimmedBody, pwd);
  if (decoded.ok) {
    return { status: 'decrypted' };
  }
  return { status: 'wrong-password', message: decoded.message };
}

/**
 * Safely remove only the remote `_manifest.json` index when it cannot be decrypted
 * (e.g. encrypted earlier with a forgotten password) so the next sync cleanly uploads
 * a fresh manifest using the current local library & encryption password.
 * Never touches `The Daily/`, `inbox/`, or `docs/`.
 */
export async function resetRemoteManifestOnWebDav(
  rawConfig: WebDavConfig
): Promise<{ ok: boolean; message: string }> {
  const config: WebDavConfig = {
    ...rawConfig,
    baseUrl: normalizeWebDavBaseUrl(rawConfig.baseUrl),
    username: rawConfig.username.trim(),
    password: rawConfig.password.trim(),
  };
  if (!config.username || !config.password) {
    return { ok: false, message: '请先填写坚果云账号和应用密码' };
  }
  const delRes = await callWebDav(config, 'DELETE', MANIFEST_PATH);
  if (delRes.ok || delRes.status === 200 || delRes.status === 204 || delRes.status === 404) {
    return { ok: true, message: '已清理云端旧目录索引，正在使用当前密码重新同步' };
  }
  return {
    ok: false,
    message: formatSyncHttpError('清理云端旧目录索引失败', delRes),
  };
}

function toManifestDocEntry(doc: ArticleDoc, cloudBodySynced?: boolean): ManifestDocEntry {
  return {
    id: doc.id,
    title: doc.title,
    folderId: doc.folderId,
    order: doc.order,
    contentHash: doc.contentHash,
    excerpt: doc.encrypted ? '' : trimManifestExcerpt(doc.excerpt),
    tags: doc.tags,
    starred: doc.starred,
    readProgress: doc.readProgress,
    lastReadAt: doc.lastReadAt,
    lastMode: doc.lastMode ?? 'read',
    lastScrollTop: doc.lastScrollTop ?? 0,
    lastCharOffset: doc.lastCharOffset ?? 0,
    readAnchorText: doc.encrypted
      ? undefined
      : doc.readAnchorText ||
        (doc.content ? extractReadAnchorText(doc.content, doc.lastCharOffset ?? 0) : undefined) ||
        undefined,
    readBackupAnchorText: doc.encrypted
      ? undefined
      : doc.readBackupAnchorText ||
        (doc.content ? extractBackupAnchorText(doc.content, doc.lastCharOffset ?? 0) : undefined) ||
        undefined,
    progressOverrideAt: doc.progressOverrideAt || undefined,
    encrypted: Boolean(doc.encrypted),
    format: doc.format ?? 'txt',
    cloudBodySynced: Boolean(cloudBodySynced ?? doc.cloudBodySynced),
    updatedAt: doc.updatedAt,
    createdAt: doc.createdAt,
    deleted: doc.deleted,
    deletedAt: doc.deletedAt,
    deletedByFolderId: doc.deletedByFolderId,
    notes: (() => {
      const clean = sanitizeNotesList(doc.notes);
      if (clean.length === 0) return undefined;
      return doc.encrypted ? clean.map((n) => ({ ...n, anchorText: '' })) : clean;
    })(),
    ...extractSyncedAudioFields(doc, Boolean(doc.encrypted)),
    byteSize: doc.byteSize,
  };
}

export interface AutoSyncOutcome {
  folders: FolderNode[];
  docs: ArticleDoc[];
  treeState: SyncedTreeState;
  fetchSubscriptions?: SyncedFetchSubscriptions;
  config: WebDavConfig;
  quotaDelta: {
    uploadBytes: number;
    downloadBytes: number;
    requestCount: number;
    skippedByEtag304: number;
    skippedByHashMatch: number;
  };
  pulledProgressDocIds: Record<string, number>;
  didPush: boolean;
  didPull: boolean;
  purgedSynced?: boolean;
  wasRateLimited?: boolean;
  authFailed?: boolean;
  manifestDecryptError?: string;
  oversizedInboxCount?: number;
  unsupportedInboxCount?: number;
  skippedDuplicateInboxCount?: number;
  dropboxError?: string;
  ingestedFolderIds?: string[];
}

function pendingRemoteProgressEqual(
  a?: ArticleDoc['pendingRemoteProgress'],
  b?: ArticleDoc['pendingRemoteProgress']
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    Math.round(a.lastCharOffset) === Math.round(b.lastCharOffset) &&
    Math.round(a.readProgress * 1000) === Math.round(b.readProgress * 1000) &&
    a.lastReadAt === b.lastReadAt &&
    (a.anchorText || '') === (b.anchorText || '') &&
    a.source === b.source
  );
}

function tagsEqual(a?: string[], b?: string[]): boolean {
  const arrA = a || [];
  const arrB = b || [];
  if (arrA.length !== arrB.length) return false;
  for (let i = 0; i < arrA.length; i++) {
    if (arrA[i] !== arrB[i]) return false;
  }
  return true;
}

function catalogFieldsDiffer(localDoc: ArticleDoc, remoteEntry: ManifestDocEntry): boolean {
  return (
    localDoc.title !== remoteEntry.title ||
    (localDoc.folderId ?? null) !== (remoteEntry.folderId ?? null) ||
    localDoc.order !== remoteEntry.order ||
    Boolean(localDoc.starred) !== Boolean(remoteEntry.starred) ||
    Boolean(localDoc.deleted) !== Boolean(remoteEntry.deleted) ||
    (localDoc.deletedAt ?? undefined) !== (remoteEntry.deletedAt ?? undefined) ||
    (localDoc.deletedByFolderId ?? undefined) !== (remoteEntry.deletedByFolderId ?? undefined) ||
    Boolean(localDoc.encrypted) !== Boolean(remoteEntry.encrypted) ||
    !tagsEqual(localDoc.tags, remoteEntry.tags) ||
    !notesEqual(localDoc.notes, remoteEntry.notes)
  );
}

function folderFieldsDiffer(a: FolderNode, b: FolderNode): boolean {
  return (
    a.name !== b.name ||
    a.order !== b.order ||
    Boolean(a.deleted) !== Boolean(b.deleted) ||
    (a.deletedAt ?? undefined) !== (b.deletedAt ?? undefined)
  );
}

/**
 * Dual-track Jianguoyun cloud sync (catalog + reading progress + optional <= 200 KB short-doc & inbox fallback):
 * - Always syncs directory structure, catalog metadata (Option A: remote new books appear as stubs pending Wi-Fi sync),
 *   and per-book reading progress via lightweight `_manifest.json`.
 * - Never uploads/downloads large docs (> 200 KB) or images to Jianguoyun.
 * - Optional lightweight fallback: when `syncShortDocsViaCloud` is enabled, non-deleted docs <= 200 KB sync
 *   their bodies through Jianguoyun `docs/{id}.{ext}` (`cloudBodySynced: true`), AND short text/markdown files
 *   (<= 200 KB) dropped into Jianguoyun `inbox/` are ingested into the `inbox` folder and synced automatically.
 */
export async function runAutoMetadataProgressSync(
  rawConfig: WebDavConfig,
  localFolders: FolderNode[],
  localDocs: ArticleDoc[],
  localTreeState: SyncedTreeState,
  hasLocalChanges: boolean,
  purgedRecords?: PurgedSyncRecords,
  retryOnPreconditionFailed: boolean | number = 3,
  options?: {
    skipInboxCheck?: boolean;
    forceDiscoverAlternates?: boolean;
    previousEncryptionPassword?: string;
    forceDisableEncryption?: boolean;
    fetchSubscriptions?: SyncedFetchSubscriptions;
  }
): Promise<AutoSyncOutcome> {
  const shouldCheckInbox = !options?.skipInboxCheck;
  const forceDiscoverAlternates = Boolean(options?.forceDiscoverAlternates);
  const previousEncPassword = (options?.previousEncryptionPassword || '').trim();
  const forceDisableEncryption = Boolean(options?.forceDisableEncryption);
  const syncNow = Date.now();
  const config: WebDavConfig = {
    ...rawConfig,
    baseUrl: normalizeWebDavBaseUrl(rawConfig.baseUrl),
    username: rawConfig.username.trim(),
    password: rawConfig.password.trim(),
  };

  let uploadBytes = 0;
  let downloadBytes = 0;
  let requestCount = 0;
  let skippedByEtag304 = 0;
  let skippedByHashMatch = 0;
  let dirsEnsured = false;
  let docsDirEnsured = false;
  let oversizedInboxCount = 0;
  let unsupportedInboxCount = 0;
  let skippedDuplicateInboxCount = 0;
  let dropboxError: string | undefined;
  let manifestReadSucceeded = false;

  const initialMaxSizeKb = getEffectiveCloudSyncMaxSizeKb(config);
  const initialMaxDocBytes = initialMaxSizeKb * 1024;
  const initialDropboxMaxBytes =
    initialMaxDocBytes > 0 ? initialMaxDocBytes : CLOUD_SHORT_DOC_MAX_BYTES;

  const listEligibleDropboxDirAtBase = async (
    targetConfig: WebDavConfig,
    scanBaseUrl: string,
    dirPath: string,
    ensuredCache: Set<string> | null,
    maxBytes: number,
    createIfMissing: boolean,
    attachBaseUrl?: string
  ): Promise<{
    rateLimited: boolean;
    files: RemoteInboxFile[];
    oversizedCount: number;
    unsupportedCount: number;
    error?: string;
  }> => {
    const cleanBase = scanBaseUrl.endsWith('/') ? scanBaseUrl : `${scanBaseUrl}/`;
    const isAbsPath = dirPath.startsWith('/');
    const dirRel = isAbsPath
      ? dirPath.endsWith('/')
        ? dirPath
        : `${dirPath}/`
      : `${dirPath.replace(/^\/+/, '').replace(/\/+$/, '')}/`;
    const strippedDirRel = dirRel.replace(/^\/+/, '').replace(/\/+$/, '');
    const dirPrefixForRel = isAbsPath ? `/${strippedDirRel}` : strippedDirRel;
    requestCount++;
    const dirRes = await callWebDavUrl(
      cleanBase,
      targetConfig.username,
      targetConfig.password,
      'PROPFIND',
      dirRel,
      { depth: '1' }
    );
    if (dirRes.status === 429 || dirRes.status === 503) {
      return { rateLimited: true, files: [], oversizedCount: 0, unsupportedCount: 0 };
    }
    if (dirRes.status === 404 || dirRes.status === 409) {
      if (createIfMissing && ensuredCache && !ensuredCache.has(cleanBase)) {
        requestCount++;
        const mkRes = await callWebDavUrl(
          cleanBase,
          targetConfig.username,
          targetConfig.password,
          'MKCOL',
          dirRel
        );
        if (mkRes.status === 429 || mkRes.status === 503) {
          return { rateLimited: true, files: [], oversizedCount: 0, unsupportedCount: 0 };
        }
        if (mkRes.ok || mkRes.status === 201 || mkRes.status === 405 || mkRes.status === 301) {
          ensuredCache.add(cleanBase);
        }
      }
      return { rateLimited: false, files: [], oversizedCount: 0, unsupportedCount: 0 };
    }
    if (!dirRes.ok || !dirRes.body) {
      return {
        rateLimited: false,
        files: [],
        oversizedCount: 0,
        unsupportedCount: 0,
        error: formatSyncHttpError(`读取云端 ${safeDecodeLabel(dirPrefixForRel)} 目录失败`, dirRes),
      };
    }
    if (ensuredCache) ensuredCache.add(cleanBase);
    downloadBytes += dirRes.bytesTransferred || getByteSize(dirRes.body);
    const resolvedDirUrl = resolveWebDavEndpoint(cleanBase, dirRel).fullUrl;
    const parsed = parseWebDavDropboxXmlDetailed(dirRes.body, resolvedDirUrl, dirPrefixForRel);
    const eligible = parsed.files
      .filter((f) => f.size === undefined || f.size <= maxBytes)
      .map((f) => (attachBaseUrl ? { ...f, baseUrl: attachBaseUrl } : f));
    const oversizedCount = parsed.files.length - eligible.length;
    return {
      rateLimited: false,
      files: eligible,
      oversizedCount,
      unsupportedCount: parsed.unsupportedCount,
    };
  };

  const listAllEligibleDropboxes = async (
    targetConfig: WebDavConfig,
    maxBytes: number
  ): Promise<{
    rateLimited: boolean;
    inboxFiles: RemoteInboxFile[];
    dailyFiles: RemoteInboxFile[];
    oversizedCount: number;
    unsupportedCount: number;
    error?: string;
  }> => {
    const inboxDirsToScan: string[] = [];
    const dailyDirsToScan: string[] = [];
    let rootProbeOk = false;
    let firstError: string | undefined;

    // Discover child folders under config.baseUrl case-insensitively (handles "inbox"/"Inbox", "The Daily"/"the daily")
    requestCount++;
    const rootRes = await callWebDav(targetConfig, 'PROPFIND', '', { depth: '1' });
    if (rootRes.status === 429 || rootRes.status === 503) {
      return {
        rateLimited: true,
        inboxFiles: [],
        dailyFiles: [],
        oversizedCount: 0,
        unsupportedCount: 0,
      };
    }

    if (rootRes.ok && rootRes.body) {
      rootProbeOk = true;
      manifestReadSucceeded = true;
      downloadBytes += rootRes.bytesTransferred || getByteSize(rootRes.body);
      const childDirs: RemoteWebDavDir[] = parseWebDavChildDirsXml(
        rootRes.body,
        targetConfig.baseUrl
      );
      for (const dir of childDirs) {
        if (isReservedInboxName(dir.name)) {
          inboxDirsToScan.push(dir.hrefPath || dir.relPath);
        } else if (isDailyFolderName(dir.name)) {
          dailyDirsToScan.push(dir.hrefPath || dir.relPath);
        }
      }
      if (inboxDirsToScan.length === 0 && !ensuredInboxBaseUrls.has(targetConfig.baseUrl)) {
        requestCount++;
        const mkInbox = await callWebDav(targetConfig, 'MKCOL', INBOX_DIR);
        if (mkInbox.status === 429 || mkInbox.status === 503) {
          return {
            rateLimited: true,
            inboxFiles: [],
            dailyFiles: [],
            oversizedCount: 0,
            unsupportedCount: 0,
          };
        }
        if (mkInbox.ok || mkInbox.status === 201 || mkInbox.status === 405 || mkInbox.status === 301) {
          ensuredInboxBaseUrls.add(targetConfig.baseUrl);
        }
      }
      if (dailyDirsToScan.length === 0 && !ensuredDailyBaseUrls.has(targetConfig.baseUrl)) {
        requestCount++;
        const mkDaily = await callWebDav(targetConfig, 'MKCOL', DAILY_WEBDAV_DIR);
        if (mkDaily.status === 429 || mkDaily.status === 503) {
          return {
            rateLimited: true,
            inboxFiles: [],
            dailyFiles: [],
            oversizedCount: 0,
            unsupportedCount: 0,
          };
        }
        if (mkDaily.ok || mkDaily.status === 201 || mkDaily.status === 405 || mkDaily.status === 301) {
          ensuredDailyBaseUrls.add(targetConfig.baseUrl);
        }
      }
    } else if (rootRes.status === 404 || rootRes.status === 409) {
      // Base folder doesn't exist yet on Jianguoyun; fallback to standard names (which creates them)
      inboxDirsToScan.push(INBOX_DIR);
      dailyDirsToScan.push(DAILY_WEBDAV_DIR);
    } else {
      firstError = formatSyncHttpError('读取云端同步目录失败', rootRes);
      inboxDirsToScan.push(INBOX_DIR);
      dailyDirsToScan.push(DAILY_WEBDAV_DIR);
    }

    const inboxFiles: RemoteInboxFile[] = [];
    const dailyFiles: RemoteInboxFile[] = [];
    const seenInboxHrefs = new Set<string>();
    const seenDailyHrefs = new Set<string>();
    let totalOversized = 0;
    let totalUnsupported = 0;
    let scanError: string | undefined;

    const pushUniqueFiles = (
      target: RemoteInboxFile[],
      seen: Set<string>,
      incoming: RemoteInboxFile[]
    ) => {
      for (const f of incoming) {
        const key = (f.hrefPath || `${f.baseUrl || ''}|${f.relPath}`).toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        target.push(f);
      }
    };

    for (const dirRel of inboxDirsToScan) {
      const res = await listEligibleDropboxDirAtBase(
        targetConfig,
        targetConfig.baseUrl,
        dirRel,
        ensuredInboxBaseUrls,
        maxBytes,
        !rootProbeOk
      );
      if (res.rateLimited) {
        return {
          rateLimited: true,
          inboxFiles: [],
          dailyFiles: [],
          oversizedCount: 0,
          unsupportedCount: 0,
        };
      }
      pushUniqueFiles(inboxFiles, seenInboxHrefs, res.files);
      totalOversized += res.oversizedCount;
      totalUnsupported += res.unsupportedCount;
      if (res.error && !scanError) scanError = res.error;
    }

    for (const dirRel of dailyDirsToScan) {
      const res = await listEligibleDropboxDirAtBase(
        targetConfig,
        targetConfig.baseUrl,
        dirRel,
        ensuredDailyBaseUrls,
        maxBytes,
        !rootProbeOk
      );
      if (res.rateLimited) {
        return {
          rateLimited: true,
          inboxFiles: [],
          dailyFiles: [],
          oversizedCount: 0,
          unsupportedCount: 0,
        };
      }
      pushUniqueFiles(dailyFiles, seenDailyHrefs, res.files);
      totalOversized += res.oversizedCount;
      totalUnsupported += res.unsupportedCount;
      if (res.error && !scanError) scanError = res.error;
    }

    // Alternate Jianguoyun discovery: covers users who placed `FeiRead/The Daily` or `The Daily` / `inbox`
    // inside Jianguoyun's default `我的坚果云` folder (e.g. `/dav/我的坚果云/FeiRead/The Daily/`) or top-level `/dav/`.
    // Cached per baseUrl for 10 min (bypassed on manual pull-to-refresh) to protect Jianguoyun's 30-min rate limit.
    const davRootUrl = getJianguoyunDavRootUrl(targetConfig.baseUrl);
    if (davRootUrl) {
      const cacheKey = `${targetConfig.username}|${targetConfig.baseUrl}`;
      const cached = altDropboxDiscoveryCache.get(cacheKey);
      const cacheFresh =
        Boolean(cached) &&
        !forceDiscoverAlternates &&
        Date.now() - (cached?.checkedAt ?? 0) < ALT_DROPBOX_CACHE_TTL_MS;

      let altInboxDirs = cached?.inboxDirs ?? [];
      let altDailyDirs = cached?.dailyDirs ?? [];

      if (!cacheFresh) {
        const discoveredInbox: Array<{ baseUrl: string; hrefPath: string; label: string }> = [];
        const discoveredDaily: Array<{ baseUrl: string; hrefPath: string; label: string }> = [];
        const basePathLower = (() => {
          try {
            return decodeURIComponent(new URL(targetConfig.baseUrl).pathname)
              .replace(/\/+$/, '')
              .toLowerCase();
          } catch {
            return '';
          }
        })();
        const baseFolderNameLower = getBaseFolderName(targetConfig.baseUrl).toLowerCase();

        requestCount++;
        const davRootRes = await callWebDavUrl(
          davRootUrl,
          targetConfig.username,
          targetConfig.password,
          'PROPFIND',
          '',
          { depth: '1' }
        );
        if (davRootRes.status === 429 || davRootRes.status === 503) {
          return {
            rateLimited: true,
            inboxFiles: [],
            dailyFiles: [],
            oversizedCount: 0,
            unsupportedCount: 0,
          };
        }
        if (davRootRes.ok && davRootRes.body) {
          downloadBytes += davRootRes.bytesTransferred || getByteSize(davRootRes.body);
          const topDirs = parseWebDavChildDirsXml(davRootRes.body, davRootUrl);

          const inspectFolderForDropboxes = async (folderHrefPath: string, labelPrefix: string) => {
            requestCount++;
            const subRes = await callWebDavUrl(
              davRootUrl,
              targetConfig.username,
              targetConfig.password,
              'PROPFIND',
              folderHrefPath,
              { depth: '1' }
            );
            if (subRes.status === 429 || subRes.status === 503) {
              return { rateLimited: true, children: [] as RemoteWebDavDir[] };
            }
            if (!subRes.ok || !subRes.body) {
              return { rateLimited: false, children: [] as RemoteWebDavDir[] };
            }
            downloadBytes += subRes.bytesTransferred || getByteSize(subRes.body);
            const subUrl = resolveWebDavEndpoint(davRootUrl, folderHrefPath).fullUrl;
            const children = parseWebDavChildDirsXml(subRes.body, subUrl);
            for (const c of children) {
              if (isReservedInboxName(c.name)) {
                discoveredInbox.push({
                  baseUrl: davRootUrl,
                  hrefPath: c.hrefPath || c.relPath,
                  label: `${labelPrefix}/${c.name}`,
                });
              } else if (isDailyFolderName(c.name)) {
                discoveredDaily.push({
                  baseUrl: davRootUrl,
                  hrefPath: c.hrefPath || c.relPath,
                  label: `${labelPrefix}/${c.name}`,
                });
              }
            }
            return { rateLimited: false, children };
          };

          for (const dir of topDirs) {
            const dirHref = dir.hrefPath || dir.relPath;
            const dirDecodedPathLower = safeDecodeLabel(dirHref).replace(/\/+$/, '').toLowerCase();
            if (dirDecodedPathLower === basePathLower) {
              continue; // Already scanned as primary config.baseUrl
            }
            if (isReservedInboxName(dir.name)) {
              discoveredInbox.push({ baseUrl: davRootUrl, hrefPath: dirHref, label: dir.name });
            } else if (isDailyFolderName(dir.name)) {
              discoveredDaily.push({ baseUrl: davRootUrl, hrefPath: dirHref, label: dir.name });
            } else if (dir.name === '我的坚果云') {
              const myResult = await inspectFolderForDropboxes(dirHref, '我的坚果云');
              if (myResult.rateLimited) {
                return {
                  rateLimited: true,
                  inboxFiles: [],
                  dailyFiles: [],
                  oversizedCount: 0,
                  unsupportedCount: 0,
                };
              }
              // Check `我的坚果云/FeiRead/` (case-insensitive) where Jianguoyun UI creates folders by default!
              for (const mc of myResult.children) {
                if (mc.name.toLowerCase() === baseFolderNameLower) {
                  const nestedHref = mc.hrefPath || mc.relPath;
                  const nestedDecodedLower = safeDecodeLabel(nestedHref)
                    .replace(/\/+$/, '')
                    .toLowerCase();
                  if (nestedDecodedLower !== basePathLower) {
                    const nestedRes = await inspectFolderForDropboxes(
                      nestedHref,
                      `我的坚果云/${mc.name}`
                    );
                    if (nestedRes.rateLimited) {
                      return {
                        rateLimited: true,
                        inboxFiles: [],
                        dailyFiles: [],
                        oversizedCount: 0,
                        unsupportedCount: 0,
                      };
                    }
                  }
                }
              }
            } else if (dir.name.toLowerCase() === baseFolderNameLower) {
              // Case-variant top-level folder (e.g. `/dav/feiread/` when baseUrl is `/dav/FeiRead/`)
              const variantRes = await inspectFolderForDropboxes(dirHref, dir.name);
              if (variantRes.rateLimited) {
                return {
                  rateLimited: true,
                  inboxFiles: [],
                  dailyFiles: [],
                  oversizedCount: 0,
                  unsupportedCount: 0,
                };
              }
            }
          }

          altInboxDirs = discoveredInbox;
          altDailyDirs = discoveredDaily;
          altDropboxDiscoveryCache.set(cacheKey, {
            checkedAt: Date.now(),
            inboxDirs: discoveredInbox,
            dailyDirs: discoveredDaily,
          });
        }
      }

      for (const alt of altInboxDirs) {
        const res = await listEligibleDropboxDirAtBase(
          targetConfig,
          alt.baseUrl,
          alt.hrefPath,
          null,
          maxBytes,
          false,
          alt.baseUrl
        );
        if (res.rateLimited) {
          return {
            rateLimited: true,
            inboxFiles: [],
            dailyFiles: [],
            oversizedCount: 0,
            unsupportedCount: 0,
          };
        }
        pushUniqueFiles(inboxFiles, seenInboxHrefs, res.files);
        totalOversized += res.oversizedCount;
        totalUnsupported += res.unsupportedCount;
      }

      for (const alt of altDailyDirs) {
        const res = await listEligibleDropboxDirAtBase(
          targetConfig,
          alt.baseUrl,
          alt.hrefPath,
          null,
          maxBytes,
          false,
          alt.baseUrl
        );
        if (res.rateLimited) {
          return {
            rateLimited: true,
            inboxFiles: [],
            dailyFiles: [],
            oversizedCount: 0,
            unsupportedCount: 0,
          };
        }
        pushUniqueFiles(dailyFiles, seenDailyHrefs, res.files);
        totalOversized += res.oversizedCount;
        totalUnsupported += res.unsupportedCount;
      }
    }

    return {
      rateLimited: false,
      inboxFiles,
      dailyFiles,
      oversizedCount: totalOversized,
      unsupportedCount: totalUnsupported,
      error: scanError ?? (inboxFiles.length === 0 && dailyFiles.length === 0 ? firstError : undefined),
    };
  };

  const hasPendingPurges = Boolean(
    purgedRecords &&
      (Object.keys(purgedRecords.docs).length > 0 ||
        Object.keys(purgedRecords.folders).length > 0)
  );
  const hasEligibleUnbackedShortDoc = Boolean(
    initialMaxDocBytes > 0 &&
      localDocs.some(
        (d) =>
          !d.deleted &&
          !isDocBodyMissing(d) &&
          d.byteSize <= initialMaxDocBytes &&
          !d.cloudBodySynced
      )
  );
  const hasRemoteShortDocToAutoPull = Boolean(
    initialMaxDocBytes > 0 &&
      localDocs.some(
        (d) =>
          !d.deleted &&
          isDocBodyMissing(d) &&
          Boolean(d.cloudBodySynced) &&
          d.byteSize <= initialMaxDocBytes
      )
  );

  const hasUnpushedLocalProgress = localDocs.some(
    (d) =>
      !d.deleted &&
      !d.pendingRemoteProgress &&
      typeof d.lastSyncedCharOffset === 'number' &&
      isProgressMeaningfullyDifferent(
        d.lastCharOffset ?? 0,
        d.readProgress ?? 0,
        d.lastSyncedCharOffset,
        d.lastSyncedProgress ?? 0
      )
  );
  const hasUnpushedProgressOverride = localDocs.some(
    (d) =>
      !d.deleted &&
      !d.pendingRemoteProgress &&
      typeof d.progressOverrideAt === 'number' &&
      d.progressOverrideAt > (d.lastSyncedReadAt ?? 0)
  );
  const hasUnpushedLocalNotes = localDocs.some((d) => {
    if (d.deleted) return false;
    const currSig = notesSignature(d.notes);
    if (typeof d.lastSyncedNotesSig === 'string') {
      return currSig !== d.lastSyncedNotesSig;
    }
    return currSig.length > 0;
  });
  const hasUnpushedLocalAudio = localDocs.some((d) => {
    if (d.deleted) return false;
    const audioTs = d.audioUpdatedAt ?? 0;
    if (audioTs <= 0) return false;
    return audioTs > (d.lastSyncedAudioUpdatedAt ?? 0);
  });

  const shouldBypass304 =
    hasLocalChanges ||
    hasPendingPurges ||
    hasEligibleUnbackedShortDoc ||
    hasRemoteShortDocToAutoPull ||
    hasUnpushedLocalProgress ||
    hasUnpushedProgressOverride ||
    hasUnpushedLocalNotes ||
    hasUnpushedLocalAudio ||
    Boolean(previousEncPassword) ||
    forceDisableEncryption;

  // Step 1: Conditional fetch _manifest.json (304 = 0 bytes when unchanged)
  requestCount++;
  let manifestRes = await callWebDav(config, 'GET', MANIFEST_PATH, {
    ifNoneMatch: shouldBypass304 ? undefined : config.lastAutoManifestEtag,
  });

  let manifestReadRestricted = false;
  if (manifestRes.status === 401) {
    return {
      folders: localFolders,
      docs: localDocs,
      treeState: localTreeState,
      config,
      quotaDelta: {
        uploadBytes: 0,
        downloadBytes: 0,
        requestCount,
        skippedByEtag304: 0,
        skippedByHashMatch: 0,
      },
      pulledProgressDocIds: {},
      didPush: false,
      didPull: false,
      authFailed: true,
    };
  }
  if (manifestRes.status === 403) {
    // Jianguoyun may return 403 on GET _manifest.json when the configured base folder does not exist yet
    // or is read-restricted while alternate dropboxes (e.g. 我的坚果云/FeiRead/The Daily) are still readable.
    // Probe PROPFIND to distinguish true credential failure from path/permission restriction.
    requestCount++;
    const baseProbe = await callWebDav(config, 'PROPFIND', '', { depth: '0' });
    if (baseProbe.status === 401) {
      return {
        folders: localFolders,
        docs: localDocs,
        treeState: localTreeState,
        config,
        quotaDelta: {
          uploadBytes: 0,
          downloadBytes: 0,
          requestCount,
          skippedByEtag304: 0,
          skippedByHashMatch: 0,
        },
        pulledProgressDocIds: {},
        didPush: false,
        didPull: false,
        authFailed: true,
      };
    }
    if (!baseProbe.ok) {
      const davRootUrl = getJianguoyunDavRootUrl(config.baseUrl);
      if (davRootUrl) {
        requestCount++;
        const rootProbe = await callWebDavUrl(
          davRootUrl,
          config.username,
          config.password,
          'PROPFIND',
          '',
          { depth: '0' }
        );
        if (rootProbe.status === 401 || rootProbe.status === 403) {
          return {
            folders: localFolders,
            docs: localDocs,
            treeState: localTreeState,
            config,
            quotaDelta: {
              uploadBytes: 0,
              downloadBytes: 0,
              requestCount,
              skippedByEtag304: 0,
              skippedByHashMatch: 0,
            },
            pulledProgressDocIds: {},
            didPush: false,
            didPull: false,
            authFailed: true,
          };
        }
        if (rootProbe.ok) {
          manifestReadSucceeded = true;
        }
      } else if (baseProbe.status === 403) {
        return {
          folders: localFolders,
          docs: localDocs,
          treeState: localTreeState,
          config,
          quotaDelta: {
            uploadBytes: 0,
            downloadBytes: 0,
            requestCount,
            skippedByEtag304: 0,
            skippedByHashMatch: 0,
          },
          pulledProgressDocIds: {},
          didPush: false,
          didPull: false,
          authFailed: true,
        };
      }
    } else {
      manifestReadSucceeded = true;
    }
    manifestReadRestricted = true;
  }

  if (manifestRes.status === 429 || manifestRes.status === 503) {
    return {
      folders: localFolders,
      docs: localDocs,
      treeState: localTreeState,
      config,
      quotaDelta: {
        uploadBytes: 0,
        downloadBytes: 0,
        requestCount,
        skippedByEtag304: 0,
        skippedByHashMatch: 0,
      },
      pulledProgressDocIds: {},
      didPush: false,
      didPull: false,
      wasRateLimited: true,
    };
  }

  let precheckedDropboxes: {
    inboxFiles: RemoteInboxFile[];
    dailyFiles: RemoteInboxFile[];
  } | null = null;
  if (manifestRes.status === 304 && !shouldBypass304) {
    if (shouldCheckInbox) {
      const dropboxCheck = await listAllEligibleDropboxes(config, initialDropboxMaxBytes);
      if (dropboxCheck.rateLimited) {
        return {
          folders: localFolders,
          docs: localDocs,
          treeState: localTreeState,
          config,
          quotaDelta: {
            uploadBytes: 0,
            downloadBytes,
            requestCount,
            skippedByEtag304: 0,
            skippedByHashMatch: 0,
          },
          pulledProgressDocIds: {},
          didPush: false,
          didPull: false,
          wasRateLimited: true,
        };
      }
      precheckedDropboxes = {
        inboxFiles: dropboxCheck.inboxFiles,
        dailyFiles: dropboxCheck.dailyFiles,
      };
      oversizedInboxCount += dropboxCheck.oversizedCount;
      unsupportedInboxCount += dropboxCheck.unsupportedCount;
      if (dropboxCheck.error && !dropboxError) {
        dropboxError = dropboxCheck.error;
      }
    }

    if (
      !precheckedDropboxes ||
      (precheckedDropboxes.inboxFiles.length === 0 && precheckedDropboxes.dailyFiles.length === 0)
    ) {
      skippedByEtag304++;
      return {
        folders: localFolders,
        docs: localDocs,
        treeState: localTreeState,
        config: {
          ...config,
          lastSyncedAt: Date.now(),
        },
        quotaDelta: {
          uploadBytes: 0,
          downloadBytes,
          requestCount,
          skippedByEtag304,
          skippedByHashMatch: localDocs.length,
        },
        pulledProgressDocIds: {},
        didPush: false,
        didPull: false,
        oversizedInboxCount: oversizedInboxCount > 0 ? oversizedInboxCount : undefined,
        unsupportedInboxCount: unsupportedInboxCount > 0 ? unsupportedInboxCount : undefined,
        dropboxError,
      };
    }

    // Eligible short files were dropped into inbox/ while manifest was 304 -> fetch full manifest to merge cleanly
    requestCount++;
    manifestRes = await callWebDav(config, 'GET', MANIFEST_PATH);
    if (manifestRes.status === 401) {
      return {
        folders: localFolders,
        docs: localDocs,
        treeState: localTreeState,
        config,
        quotaDelta: {
          uploadBytes: 0,
          downloadBytes,
          requestCount,
          skippedByEtag304: 0,
          skippedByHashMatch: 0,
        },
        pulledProgressDocIds: {},
        didPush: false,
        didPull: false,
        authFailed: true,
      };
    }
    if (manifestRes.status === 403) {
      manifestReadSucceeded = true;
      manifestReadRestricted = true;
    }
    if (manifestRes.status === 429 || manifestRes.status === 503) {
      return {
        folders: localFolders,
        docs: localDocs,
        treeState: localTreeState,
        config,
        quotaDelta: {
          uploadBytes: 0,
          downloadBytes,
          requestCount,
          skippedByEtag304: 0,
          skippedByHashMatch: 0,
        },
        pulledProgressDocIds: {},
        didPush: false,
        didPull: false,
        wasRateLimited: true,
      };
    }
  }

  let remoteManifest: RemoteManifest | null = null;
  let nextAutoEtag = config.lastAutoManifestEtag;
  let fetchedManifestEtag: string | undefined;
  let needManifestFormatUpgrade = false;

  if (manifestRes.status === 404 || manifestRes.status === 409) {
    const hasAnythingLocal =
      localFolders.length > 0 || localDocs.length > 0 || localTreeState.updatedAt > 0;
    if (!shouldBypass304 && !hasAnythingLocal) {
      if (shouldCheckInbox && precheckedDropboxes === null) {
        const dropboxCheck = await listAllEligibleDropboxes(config, initialDropboxMaxBytes);
        if (dropboxCheck.rateLimited) {
          return {
            folders: localFolders,
            docs: localDocs,
            treeState: localTreeState,
            config,
            quotaDelta: {
              uploadBytes: 0,
              downloadBytes,
              requestCount,
              skippedByEtag304: 0,
              skippedByHashMatch: 0,
            },
            pulledProgressDocIds: {},
            didPush: false,
            didPull: false,
            wasRateLimited: true,
          };
        }
        precheckedDropboxes = {
          inboxFiles: dropboxCheck.inboxFiles,
          dailyFiles: dropboxCheck.dailyFiles,
        };
        oversizedInboxCount += dropboxCheck.oversizedCount;
        unsupportedInboxCount += dropboxCheck.unsupportedCount;
        if (dropboxCheck.error && !dropboxError) {
          dropboxError = dropboxCheck.error;
        }
      }
      if (
        !precheckedDropboxes ||
        (precheckedDropboxes.inboxFiles.length === 0 && precheckedDropboxes.dailyFiles.length === 0)
      ) {
        return {
          folders: localFolders,
          docs: localDocs,
          treeState: localTreeState,
          config,
          quotaDelta: {
            uploadBytes: 0,
            downloadBytes,
            requestCount,
            skippedByEtag304: 0,
            skippedByHashMatch: 0,
          },
          pulledProgressDocIds: {},
          didPush: false,
          didPull: false,
          oversizedInboxCount: oversizedInboxCount > 0 ? oversizedInboxCount : undefined,
          unsupportedInboxCount: unsupportedInboxCount > 0 ? unsupportedInboxCount : undefined,
          dropboxError,
        };
      }
    }
    const ensured = await ensureRemoteDirectories(config, initialMaxDocBytes > 0);
    requestCount += ensured.requests;
    dirsEnsured = ensured.authFailedStatus !== 403;
    docsDirEnsured = Boolean(initialMaxDocBytes > 0 && ensured.docsReady);
    if (ensured.authFailedStatus === 401) {
      return {
        folders: localFolders,
        docs: localDocs,
        treeState: localTreeState,
        config,
        quotaDelta: {
          uploadBytes: 0,
          downloadBytes,
          requestCount,
          skippedByEtag304: 0,
          skippedByHashMatch: 0,
        },
        pulledProgressDocIds: {},
        didPush: false,
        didPull: false,
        authFailed: true,
      };
    }
    if (ensured.authFailedStatus && ensured.authFailedStatus !== 403) {
      throw new Error(
        formatSyncHttpError('创建远端目录失败', {
          ok: false,
          status: ensured.authFailedStatus,
        })
      );
    }
  } else if (manifestReadRestricted) {
    // Allow sync to proceed with remoteManifest = null so dropboxes (inbox / The Daily) still get pulled locally
    remoteManifest = null;
  } else if (manifestRes.ok && manifestRes.body) {
    manifestReadSucceeded = true;
    downloadBytes += manifestRes.bytesTransferred || getByteSize(manifestRes.body);
    nextAutoEtag = manifestRes.etag || nextAutoEtag;
    fetchedManifestEtag = manifestRes.etag || undefined;
    const resolvedConfigEncPwd = (config.encryptionPassword || getRuntimeEncryptionPassword()).trim();
    let decoded = await decodeManifestPayload(manifestRes.body, resolvedConfigEncPwd);
    let decryptedWithPreviousManifestPwd = false;
    if (
      !decoded.ok &&
      previousEncPassword &&
      previousEncPassword !== resolvedConfigEncPwd
    ) {
      const prevDecoded = await decodeManifestPayload(manifestRes.body, previousEncPassword);
      if (prevDecoded.ok) {
        decoded = prevDecoded;
        decryptedWithPreviousManifestPwd = true;
      }
    }
    if (!decoded.ok) {
      // Never overwrite remote _manifest.json when password is missing/wrong or payload cannot be decoded
      return {
        folders: localFolders,
        docs: localDocs,
        treeState: localTreeState,
        config,
        quotaDelta: {
          uploadBytes: 0,
          downloadBytes,
          requestCount,
          skippedByEtag304: 0,
          skippedByHashMatch: 0,
        },
        pulledProgressDocIds: {},
        didPush: false,
        didPull: false,
        manifestDecryptError: decoded.message,
      };
    }
    const wantsEncryption = Boolean(resolvedConfigEncPwd);
    if (
      decryptedWithPreviousManifestPwd ||
      !decoded.wasCompressed ||
      decoded.wasEncrypted !== wantsEncryption
    ) {
      needManifestFormatUpgrade = true;
    }
    try {
      remoteManifest = JSON.parse(decoded.jsonText) as RemoteManifest;
    } catch {
      return {
        folders: localFolders,
        docs: localDocs,
        treeState: localTreeState,
        config,
        quotaDelta: {
          uploadBytes: 0,
          downloadBytes,
          requestCount,
          skippedByEtag304: 0,
          skippedByHashMatch: 0,
        },
        pulledProgressDocIds: {},
        didPush: false,
        didPull: false,
        manifestDecryptError: '云端目录索引格式异常，已中止同步以保护数据',
      };
    }
  } else if (!manifestRes.ok) {
    throw new Error(formatSyncHttpError('拉取目录索引失败', manifestRes));
  }

  let mergedConfig: WebDavConfig = { ...config };
  let needManifestPush = remoteManifest === null || needManifestFormatUpgrade;
  let didPull = false;
  let didPush = false;
  const pulledProgressDocIds: Record<string, number> = {};

  // Step 2: Merge non-sensitive sync settings only (credentials & encryptionPassword stay strictly local)
  const remoteSettings = remoteManifest?.syncSettings as
    | (Record<string, unknown> & {
        syncShortDocsViaCloud?: boolean;
        cloudSyncMaxSizeKb?: number;
        updatedAt?: number;
      })
    | undefined;
  const hasLegacySensitiveFields = Boolean(
    remoteSettings &&
      ('encryptionPassword' in remoteSettings ||
        'password' in remoteSettings ||
        'username' in remoteSettings ||
        'baseUrl' in remoteSettings)
  );
  if (hasLegacySensitiveFields) {
    // Automatically scrub legacy plaintext credentials from remote _manifest.json on push
    needManifestPush = true;
  }

  const localSettingsTs = config.settingsUpdatedAt || 0;
  const remoteSettingsTs =
    typeof remoteSettings?.updatedAt === 'number' ? remoteSettings.updatedAt : 0;
  if (remoteSettings && remoteSettingsTs > localSettingsTs) {
    if (
      typeof remoteSettings.cloudSyncMaxSizeKb === 'number' &&
      Number.isFinite(remoteSettings.cloudSyncMaxSizeKb)
    ) {
      const nextMaxSizeKb = normalizeCloudSyncMaxSizeKb(remoteSettings.cloudSyncMaxSizeKb);
      mergedConfig = {
        ...mergedConfig,
        cloudSyncMaxSizeKb: nextMaxSizeKb,
        syncShortDocsViaCloud: nextMaxSizeKb > 0,
        settingsUpdatedAt: remoteSettingsTs,
      };
      didPull = true;
    } else if (typeof remoteSettings.syncShortDocsViaCloud === 'boolean' && localSettingsTs > 0) {
      const nextMaxSizeKb = remoteSettings.syncShortDocsViaCloud
        ? DEFAULT_CLOUD_SYNC_MAX_SIZE_KB
        : 0;
      mergedConfig = {
        ...mergedConfig,
        cloudSyncMaxSizeKb: nextMaxSizeKb,
        syncShortDocsViaCloud: nextMaxSizeKb > 0,
        settingsUpdatedAt: remoteSettingsTs,
      };
      didPull = true;
    } else {
      // Legacy manifest without cloudSyncMaxSizeKb: preserve local upgraded default (200 KB) and upgrade manifest
      needManifestPush = true;
    }
  } else if (localSettingsTs > remoteSettingsTs) {
    needManifestPush = true;
  }

  const effectiveEncPassword = (
    mergedConfig.encryptionPassword || getRuntimeEncryptionPassword()
  ).trim();
  const effectiveMaxSizeKb = getEffectiveCloudSyncMaxSizeKb(mergedConfig);
  const cloudMaxDocBytes = effectiveMaxSizeKb * 1024;
  const shortDocFallback = cloudMaxDocBytes > 0;
  const dropboxMaxDocBytes =
    cloudMaxDocBytes > 0 ? cloudMaxDocBytes : CLOUD_SHORT_DOC_MAX_BYTES;

  let lastShortDocUploadError: string | undefined;

  const uploadShortDocBody = async (doc: ArticleDoc): Promise<boolean> => {
    if (doc.deleted || isDocBodyMissing(doc) || !shortDocFallback || doc.byteSize > cloudMaxDocBytes) {
      return false;
    }
    let uploadBody = doc.content;
    if (doc.encrypted) {
      if (!effectiveEncPassword) {
        lastShortDocUploadError = '缺少加密密码，无法上传加密正文';
        return false;
      }
      uploadBody = await encryptText(doc.content, effectiveEncPassword);
    }

    const docExt = doc.format === 'md' ? 'md' : 'txt';
    const docRelPath = `${DOCS_DIR}${doc.id}.${docExt}`;

    // Try PUT directly first — avoids unnecessary MKCOL on existing Jianguoyun root sync folders
    requestCount++;
    let putRes = await callWebDav(mergedConfig, 'PUT', docRelPath, {
      body: uploadBody,
    });
    if (!putRes.ok && (putRes.status === 404 || putRes.status === 409)) {
      if (!docsDirEnsured) {
        requestCount++;
        const mkDocs = await callWebDav(mergedConfig, 'MKCOL', DOCS_DIR);
        if (mkDocs.status === 409 || mkDocs.status === 404) {
          const ensured = await ensureRemoteDirectories(mergedConfig, true);
          requestCount += ensured.requests;
          dirsEnsured = true;
          docsDirEnsured = ensured.docsReady;
        } else if (
          mkDocs.ok ||
          mkDocs.status === 201 ||
          mkDocs.status === 405 ||
          mkDocs.status === 301
        ) {
          docsDirEnsured = true;
        }
      }
      requestCount++;
      putRes = await callWebDav(mergedConfig, 'PUT', docRelPath, {
        body: uploadBody,
      });
    }
    if (!putRes.ok) {
      lastShortDocUploadError = formatSyncHttpError('上传云端正文失败', putRes);
      return false;
    }
    docsDirEnsured = true;
    uploadBytes += getByteSize(uploadBody);
    return true;
  };

  const downloadShortDocBody = async (
    rEntry: ManifestDocEntry
  ): Promise<{
    content: string;
    contentHash: string;
    byteSize: number;
    decryptedWithPrevious?: boolean;
  } | null> => {
    if (rEntry.deleted || !shortDocFallback || rEntry.byteSize > cloudMaxDocBytes) {
      return null;
    }
    const primaryExt = rEntry.format === 'md' ? 'md' : 'txt';
    const fallbackExt = primaryExt === 'txt' ? 'md' : 'txt';
    requestCount++;
    let getDoc = await callWebDav(mergedConfig, 'GET', `${DOCS_DIR}${rEntry.id}.${primaryExt}`);
    if (!getDoc.ok && (getDoc.status === 404 || getDoc.status === 409)) {
      requestCount++;
      getDoc = await callWebDav(mergedConfig, 'GET', `${DOCS_DIR}${rEntry.id}.${fallbackExt}`);
    }
    if (!getDoc.ok && (getDoc.status === 404 || getDoc.status === 409)) {
      requestCount++;
      getDoc = await callWebDav(mergedConfig, 'GET', `${rEntry.id}.${primaryExt}`);
    }
    if (!getDoc.ok || typeof getDoc.body !== 'string') {
      return null;
    }
    downloadBytes += getDoc.bytesTransferred || getByteSize(getDoc.body);
    const rawBody = getDoc.body;
    let plainContent = rawBody;
    let decryptedWithPrevious = false;
    if (rEntry.encrypted || isEncryptedPayload(rawBody)) {
      let decrypted = false;
      if (effectiveEncPassword) {
        try {
          plainContent = await decryptText(rawBody, effectiveEncPassword);
          decrypted = true;
        } catch {
          // Will try previousEncPassword fallback below when rotating or clearing password
        }
      }
      if (!decrypted && previousEncPassword && previousEncPassword !== effectiveEncPassword) {
        try {
          plainContent = await decryptText(rawBody, previousEncPassword);
          decrypted = true;
          decryptedWithPrevious = true;
        } catch {
          return null;
        }
      }
      if (!decrypted) return null;
    }
    return {
      content: plainContent,
      contentHash: await sha256Hex(plainContent),
      byteSize: getByteSize(plainContent),
      decryptedWithPrevious,
    };
  };

  // Step 3: Merge folders (LWW by updatedAt)
  const remoteFolderMap = new Map<string, FolderNode>();
  if (remoteManifest?.folders) {
    for (const rf of remoteManifest.folders) {
      remoteFolderMap.set(rf.id, rf);
    }
  }
  const folderMap = new Map<string, FolderNode>();
  for (const lf of localFolders) {
    folderMap.set(lf.id, lf);
    const rf = remoteFolderMap.get(lf.id);
    if (!rf) {
      needManifestPush = true;
    } else if (lf.updatedAt > rf.updatedAt && folderFieldsDiffer(lf, rf)) {
      needManifestPush = true;
    }
  }
  if (remoteManifest?.folders) {
    for (const rf of remoteManifest.folders) {
      const purgedAt = purgedRecords?.folders?.[rf.id];
      if ((purgedAt && purgedAt >= rf.updatedAt) || isTrashExpired(rf, syncNow)) {
        needManifestPush = true;
        continue;
      }
      const lf = folderMap.get(rf.id);
      if (!lf) {
        folderMap.set(rf.id, { ...rf, parentId: null });
        didPull = true;
      } else if (rf.updatedAt > lf.updatedAt) {
        if (folderFieldsDiffer(lf, rf)) {
          didPull = true;
        }
        folderMap.set(rf.id, { ...rf, parentId: null });
      }
    }
  }
  const mergedFoldersRaw = Array.from(folderMap.values());

  // Step 4: Merge directory tree state (LWW by updatedAt)
  let mergedTreeState: SyncedTreeState = localTreeState;
  const remoteTree = remoteManifest?.treeState;
  if (remoteTree && remoteTree.updatedAt > localTreeState.updatedAt) {
    mergedTreeState = {
      collapsedIds: Array.isArray(remoteTree.collapsedIds) ? remoteTree.collapsedIds : [],
      activeTarget: remoteTree.activeTarget ?? null,
      scrollTop: typeof remoteTree.scrollTop === 'number' ? remoteTree.scrollTop : 0,
      updatedAt: remoteTree.updatedAt,
    };
    didPull = true;
  } else if (localTreeState.updatedAt > (remoteTree?.updatedAt || 0)) {
    needManifestPush = true;
  }

  // Step 4b: Merge RSS & Podcast subscription configs (LWW per domain)
  const subMerge = mergeSyncedFetchSubscriptions(
    options?.fetchSubscriptions,
    remoteManifest?.fetchSubscriptions
  );
  const mergedFetchSubscriptions = subMerge.merged;
  if (subMerge.pulledRss || subMerge.pulledPodcast) {
    didPull = true;
  }
  if (subMerge.needPush) {
    needManifestPush = true;
  }

  // Step 5: Merge ALL documents (Option A: remote books appear in catalog immediately as pending-Wi-Fi or cloud-short-doc)
  const mergedDocsMap = new Map<string, ArticleDoc>();
  const nextRemoteDocs: Record<string, ManifestDocEntry> = {};
  const remotePurgedDocsToDelete: Array<{ id: string; format: 'txt' | 'md' }> = [];

  for (const localDoc of localDocs) {
    const remoteEntry = remoteManifest?.docs?.[localDoc.id];
    const localMissingBody = isDocBodyMissing(localDoc);

    // 5a. Brand new local doc not yet in cloud manifest -> publish catalog immediately (Option A)
    if (!remoteEntry) {
      let cloudSynced = Boolean(localDoc.cloudBodySynced);
      if (shortDocFallback && !localDoc.deleted && !localMissingBody && localDoc.byteSize <= cloudMaxDocBytes) {
        const uploaded = await uploadShortDocBody(localDoc);
        if (uploaded) {
          cloudSynced = true;
        }
      }
      const localOffset = Math.max(0, Math.round(localDoc.lastCharOffset ?? 0));
      const hasActiveWifiConflict = localDoc.pendingRemoteProgress?.source === 'wifi';
      const nextLocal: ArticleDoc = {
        ...localDoc,
        cloudBodySynced: cloudSynced,
        syncStatus: localMissingBody ? 'remote-only' : 'synced',
        lastSyncedContentHash: localMissingBody ? localDoc.lastSyncedContentHash : localDoc.contentHash,
        lastSyncedCharOffset: localOffset,
        lastSyncedProgress: localDoc.readProgress ?? 0,
        lastSyncedReadAt: localDoc.lastReadAt ?? 0,
        lastSyncedAudioUpdatedAt: localDoc.audioUpdatedAt ?? 0,
        pendingRemoteProgress: hasActiveWifiConflict ? localDoc.pendingRemoteProgress : null,
      };
      mergedDocsMap.set(localDoc.id, nextLocal);
      nextRemoteDocs[localDoc.id] = toManifestDocEntry(nextLocal, cloudSynced);
      needManifestPush = true;
      continue;
    }

    // 5b. Existing doc present in both local and remote manifest
    skippedByHashMatch++;
    const sameBody =
      !localMissingBody &&
      remoteEntry.contentHash === localDoc.contentHash &&
      Boolean(remoteEntry.encrypted) === Boolean(localDoc.encrypted);

    let nextLocal: ArticleDoc = { ...localDoc };
    const nextRemoteEntry: ManifestDocEntry = { ...remoteEntry };
    let cloudSynced = Boolean(remoteEntry.cloudBodySynced);

    // Reading progress merge (Plan B open-book confirmation + last-synced baseline + text anchor guard)
    // Never overwrite or clear an active Wi-Fi progress conflict waiting for user resolution in Directory Mode
    if (localDoc.pendingRemoteProgress?.source !== 'wifi') {
      const localOverrideAt = localDoc.progressOverrideAt ?? 0;
      const remoteOverrideAt = remoteEntry.progressOverrideAt ?? 0;
      const remoteReadTs = Math.max(remoteEntry.lastReadAt ?? 0, remoteOverrideAt);
      const localReadTs = Math.max(localDoc.lastReadAt ?? 0, localOverrideAt);
      const localAuthoritativeOverride =
        localOverrideAt > remoteOverrideAt && localOverrideAt > remoteReadTs;
      const remoteAuthoritativeOverride =
        remoteOverrideAt > localOverrideAt && remoteOverrideAt > localReadTs;

      if (localAuthoritativeOverride) {
        // Explicit user conflict resolution (e.g. from Wi-Fi sync) directly overrides older cloud progress
        const localOffset = Math.max(0, Math.round(localDoc.lastCharOffset ?? 0));
        const localAnchor = localDoc.encrypted
          ? undefined
          : localDoc.readAnchorText ||
            (localDoc.content ? extractReadAnchorText(localDoc.content, localOffset) : undefined) ||
            undefined;
        const localBackupAnchor = localDoc.encrypted
          ? undefined
          : localDoc.readBackupAnchorText ||
            (localDoc.content ? extractBackupAnchorText(localDoc.content, localOffset) : undefined) ||
            undefined;
        const syncedTs = Math.max(localDoc.lastReadAt ?? 0, localOverrideAt);
        nextRemoteEntry.readProgress = localDoc.readProgress;
        nextRemoteEntry.lastCharOffset = localOffset;
        nextRemoteEntry.lastScrollTop = Math.max(0, Math.round(localDoc.lastScrollTop ?? 0));
        nextRemoteEntry.lastMode = localDoc.lastMode ?? 'read';
        nextRemoteEntry.lastReadAt = localDoc.lastReadAt ?? localOverrideAt;
        nextRemoteEntry.readAnchorText = localAnchor;
        nextRemoteEntry.readBackupAnchorText = localBackupAnchor;
        nextRemoteEntry.progressOverrideAt = localOverrideAt;
        nextLocal = {
          ...nextLocal,
          readAnchorText: localDoc.readAnchorText || localAnchor,
          readBackupAnchorText: localDoc.readBackupAnchorText || localBackupAnchor,
          lastSyncedCharOffset: localOffset,
          lastSyncedProgress: localDoc.readProgress,
          lastSyncedReadAt: syncedTs,
          pendingRemoteProgress: null,
        };
        needManifestPush = true;
      } else if (remoteAuthoritativeOverride) {
        // Another device explicitly resolved a conflict and pushed to cloud; adopt cleanly without re-prompting
        const rawRemoteOffset = Math.max(0, Math.round(remoteEntry.lastCharOffset ?? 0));
        const relocated =
          nextLocal.content && (remoteEntry.readAnchorText || remoteEntry.readBackupAnchorText)
            ? relocateCharOffsetByAnchor(
                nextLocal.content,
                rawRemoteOffset,
                remoteEntry.readAnchorText,
                remoteEntry.readBackupAnchorText
              )
            : null;
        const pulledOffset = relocated?.matched ? relocated.offset : rawRemoteOffset;
        const pulledProgress =
          relocated?.matched && Math.abs(relocated.offset - rawRemoteOffset) >= 60
            ? relocated.progress
            : (remoteEntry.readProgress ?? 0);
        const syncedTs = Math.max(remoteEntry.lastReadAt ?? 0, remoteOverrideAt);
        nextLocal = {
          ...nextLocal,
          readProgress: pulledProgress,
          lastCharOffset: pulledOffset,
          lastScrollTop: relocated?.matched ? 0 : Math.max(0, Math.round(remoteEntry.lastScrollTop ?? 0)),
          lastMode: remoteEntry.lastMode ?? nextLocal.lastMode ?? 'read',
          lastReadAt: remoteEntry.lastReadAt ?? remoteOverrideAt,
          readAnchorText:
            remoteEntry.readAnchorText ||
            (nextLocal.content && !nextLocal.encrypted
              ? extractReadAnchorText(nextLocal.content, pulledOffset)
              : nextLocal.readAnchorText),
          readBackupAnchorText:
            remoteEntry.readBackupAnchorText ||
            (nextLocal.content && !nextLocal.encrypted
              ? extractBackupAnchorText(nextLocal.content, pulledOffset) || undefined
              : nextLocal.readBackupAnchorText),
          lastSyncedCharOffset: pulledOffset,
          lastSyncedProgress: pulledProgress,
          lastSyncedReadAt: syncedTs,
          progressOverrideAt: remoteOverrideAt,
          pendingRemoteProgress: null,
        };
        pulledProgressDocIds[localDoc.id] = pulledOffset;
        didPull = true;
      } else {
        const progMerge = reconcileReadingProgress(localDoc, remoteEntry, 'cloud');
        if (progMerge.action === 'pull') {
          const pulledOffset = progMerge.resolvedRemoteOffset;
          nextLocal = {
            ...nextLocal,
            readProgress: progMerge.resolvedRemoteProgress,
            lastCharOffset: pulledOffset,
            lastScrollTop: Math.max(0, Math.round(remoteEntry.lastScrollTop ?? 0)),
            lastMode: remoteEntry.lastMode ?? nextLocal.lastMode ?? 'read',
            lastReadAt: remoteEntry.lastReadAt ?? progMerge.resolvedRemoteReadAt,
            readAnchorText:
              progMerge.resolvedRemoteAnchor ||
              (nextLocal.content ? extractReadAnchorText(nextLocal.content, pulledOffset) : nextLocal.readAnchorText),
            readBackupAnchorText:
              progMerge.resolvedRemoteBackupAnchor ||
              (nextLocal.content && !nextLocal.encrypted
                ? extractBackupAnchorText(nextLocal.content, pulledOffset) || undefined
                : nextLocal.readBackupAnchorText),
            lastSyncedCharOffset: progMerge.nextBaseline?.charOffset ?? pulledOffset,
            lastSyncedProgress: progMerge.nextBaseline?.progress ?? progMerge.resolvedRemoteProgress,
            lastSyncedReadAt: progMerge.nextBaseline?.readAt ?? progMerge.resolvedRemoteReadAt,
            progressOverrideAt:
              remoteOverrideAt > localOverrideAt ? remoteOverrideAt : nextLocal.progressOverrideAt,
            pendingRemoteProgress: null,
          };
          pulledProgressDocIds[localDoc.id] = pulledOffset;
          didPull = true;
        } else if (progMerge.action === 'push') {
          const localOffset = Math.max(0, Math.round(localDoc.lastCharOffset ?? 0));
          const localAnchor = localDoc.encrypted
            ? undefined
            : localDoc.readAnchorText ||
              (localDoc.content ? extractReadAnchorText(localDoc.content, localOffset) : undefined) ||
              undefined;
          const localBackupAnchor = localDoc.encrypted
            ? undefined
            : localDoc.readBackupAnchorText ||
              (localDoc.content ? extractBackupAnchorText(localDoc.content, localOffset) : undefined) ||
              undefined;
          nextRemoteEntry.readProgress = localDoc.readProgress;
          nextRemoteEntry.lastCharOffset = localOffset;
          nextRemoteEntry.lastScrollTop = Math.max(0, Math.round(localDoc.lastScrollTop ?? 0));
          nextRemoteEntry.lastMode = localDoc.lastMode ?? 'read';
          nextRemoteEntry.lastReadAt = localDoc.lastReadAt ?? Date.now();
          nextRemoteEntry.readAnchorText = localAnchor;
          nextRemoteEntry.readBackupAnchorText = localBackupAnchor;
          if (localOverrideAt > remoteOverrideAt) {
            nextRemoteEntry.progressOverrideAt = localOverrideAt;
          }
          nextLocal = {
            ...nextLocal,
            readAnchorText: localDoc.readAnchorText || localAnchor,
            readBackupAnchorText: localDoc.readBackupAnchorText || localBackupAnchor,
            lastSyncedCharOffset: progMerge.nextBaseline?.charOffset ?? localOffset,
            lastSyncedProgress: progMerge.nextBaseline?.progress ?? localDoc.readProgress,
            lastSyncedReadAt: Math.max(
              progMerge.nextBaseline?.readAt ?? (localDoc.lastReadAt ?? 0),
              localOverrideAt
            ),
            pendingRemoteProgress: null,
          };
          needManifestPush = true;
        } else if (progMerge.action === 'prompt' && progMerge.pendingRemoteProgress) {
          // Protect both local and cloud — stash remote progress for explicit user choice on book open
          if (!pendingRemoteProgressEqual(localDoc.pendingRemoteProgress, progMerge.pendingRemoteProgress)) {
            nextLocal = {
              ...nextLocal,
              pendingRemoteProgress: progMerge.pendingRemoteProgress,
            };
            didPull = true;
          }
        } else {
          // action === 'noop': progress within tolerance; align baseline & clear stale pending prompt
          const baselineChanged =
            progMerge.nextBaseline &&
            (localDoc.lastSyncedCharOffset !== progMerge.nextBaseline.charOffset ||
              localDoc.lastSyncedProgress !== progMerge.nextBaseline.progress ||
              Boolean(localDoc.pendingRemoteProgress) ||
              remoteOverrideAt > localOverrideAt);
          if (baselineChanged && progMerge.nextBaseline) {
            nextLocal = {
              ...nextLocal,
              lastSyncedCharOffset: progMerge.nextBaseline.charOffset,
              lastSyncedProgress: progMerge.nextBaseline.progress,
              lastSyncedReadAt: Math.max(
                progMerge.nextBaseline.readAt,
                localOverrideAt,
                remoteOverrideAt
              ),
              progressOverrideAt:
                remoteOverrideAt > localOverrideAt ? remoteOverrideAt : nextLocal.progressOverrideAt,
              pendingRemoteProgress: null,
            };
            didPull = true;
          }
          if (localOverrideAt > remoteOverrideAt) {
            nextRemoteEntry.progressOverrideAt = localOverrideAt;
            needManifestPush = true;
          }
          if (progMerge.silentMinorAlign === 'local-to-remote') {
            const localOffset = Math.max(0, Math.round(localDoc.lastCharOffset ?? 0));
            nextRemoteEntry.readProgress = localDoc.readProgress;
            nextRemoteEntry.lastCharOffset = localOffset;
            nextRemoteEntry.lastScrollTop = Math.max(0, Math.round(localDoc.lastScrollTop ?? 0));
            nextRemoteEntry.lastMode = localDoc.lastMode ?? 'read';
            nextRemoteEntry.lastReadAt = localDoc.lastReadAt ?? nextRemoteEntry.lastReadAt;
            if (!localDoc.encrypted) {
              nextRemoteEntry.readAnchorText =
                localDoc.readAnchorText ||
                (localDoc.content ? extractReadAnchorText(localDoc.content, localOffset) : nextRemoteEntry.readAnchorText);
              nextRemoteEntry.readBackupAnchorText =
                localDoc.readBackupAnchorText ||
                (localDoc.content
                  ? extractBackupAnchorText(localDoc.content, localOffset) || nextRemoteEntry.readBackupAnchorText
                  : nextRemoteEntry.readBackupAnchorText);
            }
            needManifestPush = true;
          }
        }
      }
    }

    // Catalog metadata merge (title, folderId, order, starred, tags, soft-delete, encrypted)
    // Protect soft-delete tombstones explicitly by comparing delete/restore decision timestamps
    if (catalogFieldsDiffer(localDoc, remoteEntry)) {
      const localDeleteDecisionTs = localDoc.deleted
        ? Math.max(localDoc.deletedAt ?? 0, localDoc.updatedAt)
        : localDoc.updatedAt;
      const remoteDeleteDecisionTs = remoteEntry.deleted
        ? Math.max(remoteEntry.deletedAt ?? 0, remoteEntry.updatedAt)
        : remoteEntry.updatedAt;
      const deleteDiffers = Boolean(localDoc.deleted) !== Boolean(remoteEntry.deleted);

      if (remoteEntry.updatedAt > localDoc.updatedAt) {
        const keepLocalDelete = deleteDiffers && localDeleteDecisionTs > remoteDeleteDecisionTs;
        nextLocal = {
          ...nextLocal,
          title: remoteEntry.title,
          folderId: remoteEntry.folderId,
          order: remoteEntry.order,
          starred: remoteEntry.starred,
          tags: remoteEntry.tags,
          deleted: keepLocalDelete ? localDoc.deleted : remoteEntry.deleted,
          deletedAt: keepLocalDelete ? localDoc.deletedAt : remoteEntry.deletedAt,
          deletedByFolderId: keepLocalDelete
            ? localDoc.deletedByFolderId
            : remoteEntry.deletedByFolderId,
          encrypted: Boolean(remoteEntry.encrypted),
          updatedAt: keepLocalDelete ? Math.max(remoteEntry.updatedAt, localDeleteDecisionTs) : remoteEntry.updatedAt,
        };
        if (keepLocalDelete) {
          nextRemoteEntry.deleted = localDoc.deleted;
          nextRemoteEntry.deletedAt = localDoc.deletedAt;
          nextRemoteEntry.deletedByFolderId = localDoc.deletedByFolderId;
          nextRemoteEntry.updatedAt = nextLocal.updatedAt;
          needManifestPush = true;
        }
        didPull = true;
      } else if (localDoc.updatedAt > remoteEntry.updatedAt) {
        const keepRemoteDelete = deleteDiffers && remoteDeleteDecisionTs > localDeleteDecisionTs;
        nextRemoteEntry.title = localDoc.title;
        nextRemoteEntry.folderId = localDoc.folderId;
        nextRemoteEntry.order = localDoc.order;
        nextRemoteEntry.starred = localDoc.starred;
        nextRemoteEntry.tags = localDoc.tags;
        nextRemoteEntry.deleted = keepRemoteDelete ? remoteEntry.deleted : localDoc.deleted;
        nextRemoteEntry.deletedAt = keepRemoteDelete ? remoteEntry.deletedAt : localDoc.deletedAt;
        nextRemoteEntry.deletedByFolderId = keepRemoteDelete
          ? remoteEntry.deletedByFolderId
          : localDoc.deletedByFolderId;
        nextRemoteEntry.encrypted = Boolean(localDoc.encrypted);
        nextRemoteEntry.updatedAt = keepRemoteDelete
          ? Math.max(localDoc.updatedAt, remoteDeleteDecisionTs)
          : localDoc.updatedAt;
        if (keepRemoteDelete) {
          nextLocal = {
            ...nextLocal,
            deleted: remoteEntry.deleted,
            deletedAt: remoteEntry.deletedAt,
            deletedByFolderId: remoteEntry.deletedByFolderId,
            updatedAt: nextRemoteEntry.updatedAt,
          };
          didPull = true;
        }
        needManifestPush = true;
      } else if (deleteDiffers) {
        // Same updatedAt tie-breaker: prefer newer delete tombstone
        if (remoteDeleteDecisionTs >= localDeleteDecisionTs) {
          nextLocal = {
            ...nextLocal,
            deleted: remoteEntry.deleted,
            deletedAt: remoteEntry.deletedAt,
            deletedByFolderId: remoteEntry.deletedByFolderId,
          };
          didPull = true;
        } else {
          nextRemoteEntry.deleted = localDoc.deleted;
          nextRemoteEntry.deletedAt = localDoc.deletedAt;
          nextRemoteEntry.deletedByFolderId = localDoc.deletedByFolderId;
          needManifestPush = true;
        }
      }
    }

    // Short-doc <= 200 KB optional cloud fallback body sync
    if (!localMissingBody) {
      const localBodyNewer = localDoc.updatedAt >= remoteEntry.updatedAt;
      const forceReuploadBody = Boolean(
        shortDocFallback &&
          !nextLocal.deleted &&
          localDoc.byteSize <= cloudMaxDocBytes &&
          !localDoc.cloudBodySynced &&
          localDoc.syncStatus === 'dirty'
      );
      const bothSidesEditedBody = Boolean(
        !sameBody &&
          localDoc.lastSyncedContentHash &&
          localDoc.contentHash !== localDoc.lastSyncedContentHash &&
          remoteEntry.contentHash !== localDoc.lastSyncedContentHash
      );

      if (
        bothSidesEditedBody &&
        shortDocFallback &&
        remoteEntry.cloudBodySynced &&
        !remoteEntry.deleted &&
        remoteEntry.byteSize <= cloudMaxDocBytes
      ) {
        // Two-way offline body edit detected: keep newer version on original doc & save older as conflict copy
        const downloaded = await downloadShortDocBody(remoteEntry);
        if (downloaded && downloaded.contentHash !== nextLocal.contentHash) {
          const copyTs = Date.now();
          const conflictContent = localBodyNewer ? downloaded.content : nextLocal.content;
          const conflictHash = localBodyNewer ? downloaded.contentHash : nextLocal.contentHash;
          const conflictBytes = localBodyNewer ? downloaded.byteSize : nextLocal.byteSize;
          const baseTitle = (nextLocal.title || '无标题文档').replace(/\s*\(冲突副本\)$/, '');
          const conflictDoc: ArticleDoc = {
            id: `doc_${copyTs}_${Math.random().toString(36).slice(2, 6)}`,
            title: `${baseTitle} (冲突副本)`,
            folderId: nextLocal.folderId,
            order: nextLocal.order + 0.5,
            content: conflictContent,
            contentHash: conflictHash,
            excerpt: nextLocal.encrypted ? '' : extractExcerpt(conflictContent),
            tags: nextLocal.tags || [],
            starred: false,
            readProgress: 0,
            lastReadAt: null,
            lastMode: 'read',
            lastScrollTop: 0,
            lastCharOffset: 0,
            encrypted: Boolean(nextLocal.encrypted),
            format: nextLocal.format ?? 'txt',
            cloudBodySynced: false,
            createdAt: copyTs,
            updatedAt: copyTs,
            syncStatus: 'synced',
            lastSyncedContentHash: conflictHash,
            byteSize: conflictBytes,
          };
          if (conflictBytes <= cloudMaxDocBytes) {
            const conflictUploaded = await uploadShortDocBody(conflictDoc);
            if (conflictUploaded) {
              conflictDoc.cloudBodySynced = true;
            }
          }
          mergedDocsMap.set(conflictDoc.id, conflictDoc);
          nextRemoteDocs[conflictDoc.id] = toManifestDocEntry(conflictDoc, Boolean(conflictDoc.cloudBodySynced));
          needManifestPush = true;
          didPull = true;

          if (localBodyNewer) {
            if (!nextLocal.deleted && nextLocal.byteSize <= cloudMaxDocBytes) {
              const uploaded = await uploadShortDocBody(nextLocal);
              if (uploaded) {
                cloudSynced = true;
                nextRemoteEntry.contentHash = nextLocal.contentHash;
                nextRemoteEntry.byteSize = nextLocal.byteSize;
                nextRemoteEntry.excerpt = nextLocal.encrypted ? '' : trimManifestExcerpt(nextLocal.excerpt);
                nextRemoteEntry.encrypted = Boolean(nextLocal.encrypted);
                nextRemoteEntry.cloudBodySynced = true;
                nextRemoteEntry.updatedAt = Math.max(nextRemoteEntry.updatedAt, nextLocal.updatedAt);
              }
            }
            nextLocal = { ...nextLocal, lastSyncedContentHash: nextLocal.contentHash };
          } else {
            const prevBody = nextLocal.content;
            const anchor = nextLocal.readAnchorText || remoteEntry.readAnchorText;
            const backupAnchor =
              nextLocal.readBackupAnchorText || remoteEntry.readBackupAnchorText;
            const relocated =
              (anchor || backupAnchor || prevBody) && (nextLocal.lastCharOffset ?? 0) > 0
                ? relocateOffsetAfterContentEdit(
                    downloaded.content,
                    nextLocal.lastCharOffset ?? 0,
                    {
                      prevContent: prevBody || undefined,
                      primaryAnchor: anchor,
                      backupAnchor,
                      fallbackToBoundaryOnDelete: true,
                    }
                  )
                : null;
            const relocatedNotes = relocateNotesAfterContentEdit(nextLocal.notes, downloaded.content, {
              prevContent: prevBody,
            });
            nextLocal = {
              ...nextLocal,
              content: downloaded.content,
              contentHash: downloaded.contentHash,
              lastSyncedContentHash: downloaded.contentHash,
              byteSize: downloaded.byteSize,
              excerpt: remoteEntry.encrypted ? '' : extractExcerpt(downloaded.content),
              updatedAt: remoteEntry.updatedAt,
              syncStatus: 'synced',
              cloudBodySynced: true,
              notes: relocatedNotes,
              ...(relocated?.matched
                ? {
                    lastCharOffset: relocated.offset,
                    readProgress: relocated.progress,
                    lastScrollTop: 0,
                    readAnchorText: extractReadAnchorText(downloaded.content, relocated.offset) || anchor,
                    readBackupAnchorText:
                      extractBackupAnchorText(downloaded.content, relocated.offset) ||
                      backupAnchor ||
                      undefined,
                  }
                : {}),
            };
            cloudSynced = true;
          }
        }
      } else if (forceReuploadBody || (localBodyNewer && (!sameBody || !cloudSynced))) {
        if (shortDocFallback && !nextLocal.deleted && localDoc.byteSize <= cloudMaxDocBytes) {
          const uploaded = await uploadShortDocBody(nextLocal);
          if (uploaded) {
            cloudSynced = true;
            nextRemoteEntry.contentHash = nextLocal.contentHash;
            nextRemoteEntry.byteSize = nextLocal.byteSize;
            nextRemoteEntry.excerpt = nextLocal.encrypted ? '' : trimManifestExcerpt(nextLocal.excerpt);
            nextRemoteEntry.encrypted = Boolean(nextLocal.encrypted);
            nextRemoteEntry.cloudBodySynced = true;
            nextRemoteEntry.updatedAt = Math.max(nextRemoteEntry.updatedAt, nextLocal.updatedAt);
            nextLocal = { ...nextLocal, lastSyncedContentHash: nextLocal.contentHash };
            needManifestPush = true;
          }
        } else if (!sameBody) {
          // Body updated locally (above configured cloud size limit or cloud body sync off)
          cloudSynced = false;
          nextRemoteEntry.contentHash = nextLocal.contentHash;
          nextRemoteEntry.byteSize = nextLocal.byteSize;
          nextRemoteEntry.excerpt = nextLocal.encrypted ? '' : trimManifestExcerpt(nextLocal.excerpt);
          nextRemoteEntry.cloudBodySynced = false;
          nextRemoteEntry.updatedAt = Math.max(nextRemoteEntry.updatedAt, nextLocal.updatedAt);
          nextLocal = { ...nextLocal, lastSyncedContentHash: nextLocal.contentHash };
          needManifestPush = true;
        }
      } else if (
        !localBodyNewer &&
        !sameBody &&
        shortDocFallback &&
        remoteEntry.cloudBodySynced &&
        !remoteEntry.deleted &&
        remoteEntry.byteSize <= cloudMaxDocBytes
      ) {
        const downloaded = await downloadShortDocBody(remoteEntry);
        if (downloaded) {
          const prevBody = nextLocal.content;
          const anchor = nextLocal.readAnchorText || remoteEntry.readAnchorText;
          const backupAnchor =
            nextLocal.readBackupAnchorText || remoteEntry.readBackupAnchorText;
          const relocated =
            (anchor || backupAnchor || prevBody) && (nextLocal.lastCharOffset ?? 0) > 0
              ? relocateOffsetAfterContentEdit(downloaded.content, nextLocal.lastCharOffset ?? 0, {
                  prevContent: prevBody || undefined,
                  primaryAnchor: anchor,
                  backupAnchor,
                  fallbackToBoundaryOnDelete: true,
                })
              : null;
          const relocatedNotes = relocateNotesAfterContentEdit(nextLocal.notes, downloaded.content, {
            prevContent: prevBody,
          });
          nextLocal = {
            ...nextLocal,
            content: downloaded.content,
            contentHash: downloaded.contentHash,
            lastSyncedContentHash: downloaded.contentHash,
            byteSize: downloaded.byteSize,
            excerpt: remoteEntry.encrypted ? '' : extractExcerpt(downloaded.content),
            updatedAt: remoteEntry.updatedAt,
            syncStatus: 'synced',
            cloudBodySynced: true,
            notes: relocatedNotes,
            ...(relocated?.matched
              ? {
                  lastCharOffset: relocated.offset,
                  readProgress: relocated.progress,
                  lastScrollTop: 0,
                  readAnchorText: extractReadAnchorText(downloaded.content, relocated.offset) || anchor,
                  readBackupAnchorText:
                    extractBackupAnchorText(downloaded.content, relocated.offset) ||
                    backupAnchor ||
                    undefined,
                }
              : {}),
          };
          cloudSynced = true;
          didPull = true;
        }
      } else if (sameBody && nextLocal.lastSyncedContentHash !== nextLocal.contentHash) {
        nextLocal = { ...nextLocal, lastSyncedContentHash: nextLocal.contentHash };
      }
      nextLocal = {
        ...nextLocal,
        cloudBodySynced: cloudSynced,
        syncStatus: 'synced',
      };
    } else {
      // Local doc is currently a remote-only stub (no body yet)
      if (
        shortDocFallback &&
        remoteEntry.cloudBodySynced &&
        !remoteEntry.deleted &&
        remoteEntry.byteSize <= cloudMaxDocBytes
      ) {
        const downloaded = await downloadShortDocBody(remoteEntry);
        if (downloaded) {
          const anchor = nextLocal.readAnchorText || remoteEntry.readAnchorText;
          const backupAnchor =
            nextLocal.readBackupAnchorText || remoteEntry.readBackupAnchorText;
          const relocated =
            (anchor || backupAnchor) && (nextLocal.lastCharOffset ?? 0) > 0
              ? relocateCharOffsetByAnchor(
                  downloaded.content,
                  nextLocal.lastCharOffset ?? 0,
                  anchor,
                  backupAnchor
                )
              : null;
          const relocatedNotes = relocateNotesAfterContentEdit(nextLocal.notes, downloaded.content);
          const finalEncrypted = forceDisableEncryption ? false : Boolean(nextLocal.encrypted);
          nextLocal = {
            ...nextLocal,
            content: downloaded.content,
            contentHash: downloaded.contentHash,
            lastSyncedContentHash: downloaded.contentHash,
            byteSize: downloaded.byteSize,
            encrypted: finalEncrypted,
            excerpt: finalEncrypted ? '' : extractExcerpt(downloaded.content),
            updatedAt: Math.max(nextLocal.updatedAt, remoteEntry.updatedAt),
            syncStatus: 'synced',
            cloudBodySynced: true,
            notes: relocatedNotes,
            ...(relocated?.matched
              ? {
                  lastCharOffset: relocated.offset,
                  readProgress: relocated.progress,
                  lastScrollTop: 0,
                  readAnchorText: extractReadAnchorText(downloaded.content, relocated.offset) || anchor,
                  readBackupAnchorText:
                    extractBackupAnchorText(downloaded.content, relocated.offset) ||
                    backupAnchor ||
                    undefined,
                }
              : {}),
          };
          if (downloaded.decryptedWithPrevious || (forceDisableEncryption && remoteEntry.encrypted)) {
            const reuploaded = await uploadShortDocBody(nextLocal);
            if (reuploaded) {
              nextRemoteEntry.encrypted = finalEncrypted;
              nextRemoteEntry.excerpt = finalEncrypted ? '' : trimManifestExcerpt(nextLocal.excerpt);
              nextRemoteEntry.updatedAt = Math.max(nextRemoteEntry.updatedAt, syncNow);
              nextLocal = { ...nextLocal, updatedAt: nextRemoteEntry.updatedAt };
              needManifestPush = true;
            }
          }
          cloudSynced = true;
          didPull = true;
        } else {
          const finalEncrypted = forceDisableEncryption ? false : Boolean(nextLocal.encrypted);
          nextLocal = {
            ...nextLocal,
            contentHash: remoteEntry.contentHash,
            byteSize: remoteEntry.byteSize,
            encrypted: finalEncrypted,
            cloudBodySynced: Boolean(remoteEntry.cloudBodySynced),
            syncStatus: 'remote-only',
          };
          if (forceDisableEncryption && nextRemoteEntry.encrypted) {
            nextRemoteEntry.encrypted = false;
            nextRemoteEntry.updatedAt = Math.max(nextRemoteEntry.updatedAt, syncNow);
            needManifestPush = true;
          }
        }
      } else {
        const finalEncrypted = forceDisableEncryption ? false : Boolean(nextLocal.encrypted);
        if (
          nextLocal.cloudBodySynced !== Boolean(remoteEntry.cloudBodySynced) ||
          nextLocal.byteSize !== remoteEntry.byteSize ||
          nextLocal.contentHash !== remoteEntry.contentHash ||
          Boolean(nextLocal.encrypted) !== finalEncrypted
        ) {
          didPull = true;
        }
        nextLocal = {
          ...nextLocal,
          contentHash: remoteEntry.contentHash,
          byteSize: remoteEntry.byteSize,
          encrypted: finalEncrypted,
          cloudBodySynced: Boolean(remoteEntry.cloudBodySynced),
          syncStatus: 'remote-only',
        };
        if (forceDisableEncryption && nextRemoteEntry.encrypted) {
          nextRemoteEntry.encrypted = false;
          nextRemoteEntry.updatedAt = Math.max(nextRemoteEntry.updatedAt, syncNow);
          needManifestPush = true;
        }
      }
    }

    nextRemoteEntry.cloudBodySynced = cloudSynced;
    nextRemoteEntry.excerpt = nextRemoteEntry.encrypted
      ? ''
      : trimManifestExcerpt(nextRemoteEntry.excerpt);

    const rawMergedNotes = mergeReadingNotes(nextLocal.notes, remoteEntry.notes, syncNow);
    const mergedNotes =
      nextLocal.content && rawMergedNotes.length > 0
        ? (relocateNotesAfterContentEdit(rawMergedNotes, nextLocal.content) ?? rawMergedNotes)
        : rawMergedNotes;
    if (!notesEqual(nextLocal.notes, mergedNotes)) {
      nextLocal = {
        ...nextLocal,
        notes: mergedNotes.length > 0 ? mergedNotes : undefined,
      };
      didPull = true;
    }
    const nextRemoteNotes =
      mergedNotes.length > 0
        ? nextRemoteEntry.encrypted
          ? mergedNotes.map((n) => ({ ...n, anchorText: '' }))
          : mergedNotes
        : undefined;
    if (!notesEqual(remoteEntry.notes, nextRemoteNotes)) {
      nextRemoteEntry.notes = nextRemoteNotes;
      needManifestPush = true;
    }

    // Audio playback progress & calibration merge (latest audioUpdatedAt wins)
    const audioMerge = mergeSyncedAudioState(
      nextLocal,
      remoteEntry,
      Boolean(nextLocal.encrypted || nextRemoteEntry.encrypted)
    );
    if (audioMerge.winner === 'remote') {
      nextLocal = {
        ...nextLocal,
        audioTimeSec: audioMerge.merged.audioTimeSec,
        audioTrackIndex: audioMerge.merged.audioTrackIndex,
        audioTrackTimeSec: audioMerge.merged.audioTrackTimeSec,
        audioPlaybackRate: audioMerge.merged.audioPlaybackRate,
        audioCalibrationAnchors: audioMerge.merged.audioCalibrationAnchors,
        audioUpdatedAt: audioMerge.merged.audioUpdatedAt,
        lastSyncedAudioUpdatedAt: audioMerge.merged.audioUpdatedAt ?? nextLocal.lastSyncedAudioUpdatedAt,
      };
      didPull = true;
    } else if (audioMerge.winner === 'local') {
      nextRemoteEntry.audioTimeSec = audioMerge.merged.audioTimeSec;
      nextRemoteEntry.audioTrackIndex = audioMerge.merged.audioTrackIndex;
      nextRemoteEntry.audioTrackTimeSec = audioMerge.merged.audioTrackTimeSec;
      nextRemoteEntry.audioPlaybackRate = audioMerge.merged.audioPlaybackRate;
      nextRemoteEntry.audioCalibrationAnchors = audioMerge.merged.audioCalibrationAnchors;
      nextRemoteEntry.audioUpdatedAt = audioMerge.merged.audioUpdatedAt;
      nextLocal = {
        ...nextLocal,
        lastSyncedAudioUpdatedAt: audioMerge.merged.audioUpdatedAt ?? nextLocal.lastSyncedAudioUpdatedAt,
      };
      needManifestPush = true;
    } else if (
      nextLocal.audioUpdatedAt &&
      nextLocal.lastSyncedAudioUpdatedAt !== nextLocal.audioUpdatedAt
    ) {
      nextLocal = {
        ...nextLocal,
        lastSyncedAudioUpdatedAt: nextLocal.audioUpdatedAt,
      };
    }

    mergedDocsMap.set(localDoc.id, nextLocal);
    nextRemoteDocs[localDoc.id] = nextRemoteEntry;
  }

  // 5c. Remote docs not yet on this device -> Option A (create local catalog stub or auto-pull <= 200 KB fallback)
  if (remoteManifest?.docs) {
    for (const [id, rEntry] of Object.entries(remoteManifest.docs)) {
      if (mergedDocsMap.has(id)) continue;

      const purgedAt = purgedRecords?.docs?.[id];
      if ((purgedAt && purgedAt >= rEntry.updatedAt) || isTrashExpired(rEntry, syncNow)) {
        if (rEntry.cloudBodySynced) {
          remotePurgedDocsToDelete.push({ id, format: rEntry.format === 'md' ? 'md' : 'txt' });
        }
        needManifestPush = true;
        continue;
      }

      if (
        shortDocFallback &&
        rEntry.cloudBodySynced &&
        !rEntry.deleted &&
        rEntry.byteSize <= cloudMaxDocBytes
      ) {
        const downloaded = await downloadShortDocBody(rEntry);
        if (downloaded) {
          const initialOffset = Math.max(0, Math.round(rEntry.lastCharOffset ?? 0));
          const relocated =
            (rEntry.readAnchorText || rEntry.readBackupAnchorText) && initialOffset > 0
              ? relocateCharOffsetByAnchor(
                  downloaded.content,
                  initialOffset,
                  rEntry.readAnchorText,
                  rEntry.readBackupAnchorText
                )
              : null;
          const finalOffset = relocated?.matched ? relocated.offset : initialOffset;
          const finalProgress = relocated?.matched ? relocated.progress : (rEntry.readProgress ?? 0);
          const finalPulledEncrypted = forceDisableEncryption ? false : Boolean(rEntry.encrypted);
          const pulledExcerpt = finalPulledEncrypted ? '' : extractExcerpt(downloaded.content);
          const pulledDoc: ArticleDoc = {
            id: rEntry.id,
            title: rEntry.title,
            folderId: rEntry.folderId,
            order: rEntry.order,
            content: downloaded.content,
            contentHash: downloaded.contentHash,
            excerpt: pulledExcerpt,
            tags: rEntry.tags || [],
            starred: Boolean(rEntry.starred),
            readProgress: finalProgress,
            lastReadAt: rEntry.lastReadAt ?? null,
            lastMode: rEntry.lastMode ?? 'read',
            lastScrollTop: relocated?.matched ? 0 : (rEntry.lastScrollTop ?? 0),
            lastCharOffset: finalOffset,
            readAnchorText:
              rEntry.readAnchorText ||
              (finalPulledEncrypted ? undefined : extractReadAnchorText(downloaded.content, finalOffset) || undefined),
            readBackupAnchorText:
              rEntry.readBackupAnchorText ||
              (finalPulledEncrypted
                ? undefined
                : extractBackupAnchorText(downloaded.content, finalOffset) || undefined),
            lastSyncedCharOffset: finalOffset,
            lastSyncedProgress: finalProgress,
            lastSyncedReadAt: Math.max(rEntry.lastReadAt ?? 0, rEntry.progressOverrideAt ?? 0),
            progressOverrideAt: rEntry.progressOverrideAt || undefined,
            pendingRemoteProgress: null,
            encrypted: finalPulledEncrypted,
            format: rEntry.format ?? 'txt',
            cloudBodySynced: true,
            createdAt: rEntry.createdAt,
            updatedAt: rEntry.updatedAt,
            deleted: rEntry.deleted,
            deletedAt: rEntry.deletedAt,
            deletedByFolderId: rEntry.deletedByFolderId,
            notes: (() => {
              const sanitized = sanitizeNotesList(rEntry.notes, syncNow);
              if (sanitized.length === 0) return undefined;
              return relocateNotesAfterContentEdit(sanitized, downloaded.content) ?? sanitized;
            })(),
            ...extractSyncedAudioFields(rEntry, finalPulledEncrypted),
            lastSyncedAudioUpdatedAt: rEntry.audioUpdatedAt ?? 0,
            byteSize: downloaded.byteSize,
            syncStatus: 'synced',
            lastSyncedContentHash: downloaded.contentHash,
          };
          if (downloaded.decryptedWithPrevious || (forceDisableEncryption && rEntry.encrypted)) {
            const reuploaded = await uploadShortDocBody(pulledDoc);
            if (reuploaded) {
              pulledDoc.updatedAt = Math.max(pulledDoc.updatedAt, syncNow);
              needManifestPush = true;
            }
          }
          mergedDocsMap.set(id, pulledDoc);
          nextRemoteDocs[id] = {
            ...rEntry,
            encrypted: finalPulledEncrypted,
            updatedAt: pulledDoc.updatedAt,
            excerpt: finalPulledEncrypted ? '' : trimManifestExcerpt(pulledDoc.excerpt),
          };
          didPull = true;
          continue;
        }
      }

      // Option A: show catalog entry immediately on this device with remote-only status
      const finalStubEncrypted = forceDisableEncryption ? false : Boolean(rEntry.encrypted);
      const stubNotes = sanitizeNotesList(rEntry.notes, syncNow);
      const stubDoc: ArticleDoc = {
        id: rEntry.id,
        title: rEntry.title,
        folderId: rEntry.folderId,
        order: rEntry.order,
        content: '',
        contentHash: rEntry.contentHash,
        excerpt: finalStubEncrypted ? '' : rEntry.excerpt || '',
        tags: rEntry.tags || [],
        starred: Boolean(rEntry.starred),
        readProgress: rEntry.readProgress ?? 0,
        lastReadAt: rEntry.lastReadAt ?? null,
        lastMode: rEntry.lastMode ?? 'read',
        lastScrollTop: rEntry.lastScrollTop ?? 0,
        lastCharOffset: rEntry.lastCharOffset ?? 0,
        readAnchorText: finalStubEncrypted ? undefined : rEntry.readAnchorText,
        readBackupAnchorText: finalStubEncrypted ? undefined : rEntry.readBackupAnchorText,
        lastSyncedCharOffset: Math.max(0, Math.round(rEntry.lastCharOffset ?? 0)),
        lastSyncedProgress: rEntry.readProgress ?? 0,
        lastSyncedReadAt: Math.max(rEntry.lastReadAt ?? 0, rEntry.progressOverrideAt ?? 0),
        progressOverrideAt: rEntry.progressOverrideAt || undefined,
        pendingRemoteProgress: null,
        encrypted: finalStubEncrypted,
        format: rEntry.format ?? 'txt',
        cloudBodySynced: Boolean(rEntry.cloudBodySynced),
        createdAt: rEntry.createdAt,
        updatedAt: forceDisableEncryption && rEntry.encrypted ? Math.max(rEntry.updatedAt, syncNow) : rEntry.updatedAt,
        deleted: rEntry.deleted,
        deletedAt: rEntry.deletedAt,
        deletedByFolderId: rEntry.deletedByFolderId,
        notes: stubNotes.length > 0 ? stubNotes : undefined,
        ...extractSyncedAudioFields(rEntry, finalStubEncrypted),
        lastSyncedAudioUpdatedAt: rEntry.audioUpdatedAt ?? 0,
        byteSize: rEntry.byteSize ?? 0,
        syncStatus: rEntry.deleted ? 'synced' : 'remote-only',
      };
      if (forceDisableEncryption && rEntry.encrypted) {
        needManifestPush = true;
      }
      mergedDocsMap.set(id, stubDoc);
      nextRemoteDocs[id] = {
        ...rEntry,
        encrypted: finalStubEncrypted,
        updatedAt: stubDoc.updatedAt,
      };
      didPull = true;
    }
  }

  // 5d. Jianguoyun dropbox ingestion: inbox/ -> inbox folder, The Daily/ -> The Daily dedicated folder
  const inboxFilesToDelete: Array<{ baseUrl?: string; relPath: string; hrefPath?: string }> = [];
  const ingestedFolderIdSet = new Set<string>();
  if (shouldCheckInbox) {
    let inboxCandidates: RemoteInboxFile[] = [];
    let dailyCandidates: RemoteInboxFile[] = [];
    if (precheckedDropboxes !== null) {
      inboxCandidates = precheckedDropboxes.inboxFiles;
      dailyCandidates = precheckedDropboxes.dailyFiles;
    } else {
      const dropboxCheck = await listAllEligibleDropboxes(mergedConfig, dropboxMaxDocBytes);
      if (dropboxCheck.rateLimited) {
        return {
          folders: mergedFoldersRaw,
          docs: Array.from(mergedDocsMap.values()),
          treeState: mergedTreeState,
          fetchSubscriptions: mergedFetchSubscriptions,
          config: {
            ...mergedConfig,
            lastAutoManifestEtag: nextAutoEtag,
          },
          quotaDelta: {
            uploadBytes,
            downloadBytes,
            requestCount,
            skippedByEtag304,
            skippedByHashMatch,
          },
          pulledProgressDocIds,
          didPush: false,
          didPull,
          wasRateLimited: true,
        };
      }
      inboxCandidates = dropboxCheck.inboxFiles;
      dailyCandidates = dropboxCheck.dailyFiles;
      oversizedInboxCount += dropboxCheck.oversizedCount;
      unsupportedInboxCount += dropboxCheck.unsupportedCount;
      if (dropboxCheck.error && !dropboxError) {
        dropboxError = dropboxCheck.error;
      }
    }

    const ensureDailyFolderId = (): string => {
      const liveDaily = mergedFoldersRaw.find((f) => !f.deleted && isDailyFolderName(f.name));
      if (liveDaily) return liveDaily.id;

      const deletedDaily = mergedFoldersRaw.find((f) => f.deleted && isDailyFolderName(f.name));
      if (deletedDaily) {
        deletedDaily.deleted = false;
        deletedDaily.deletedAt = undefined;
        deletedDaily.updatedAt = Date.now();
        needManifestPush = true;
        return deletedDaily.id;
      }

      const usedIds = new Set(mergedFoldersRaw.map((f) => f.id));
      const newId = usedIds.has(DAILY_FOLDER_DEFAULT_ID)
        ? `folder_${Date.now()}_daily`
        : DAILY_FOLDER_DEFAULT_ID;
      const maxOrder = mergedFoldersRaw
        .filter((f) => !f.deleted)
        .reduce((m, f) => Math.max(m, f.order), -1);
      const nowTs = Date.now();
      mergedFoldersRaw.push({
        id: newId,
        name: DAILY_FOLDER_NAME,
        parentId: null,
        order: maxOrder + 1,
        updatedAt: nowTs,
      });
      needManifestPush = true;
      return newId;
    };

    const ingestDropboxBatch = async (
      candidates: RemoteInboxFile[],
      resolveTargetFolderId: () => string,
      fallbackTitle: string,
      sortByDate = false
    ) => {
      if (candidates.length === 0) return;
      const targetFolderId = resolveTargetFolderId();
      const undatedIngested: ArticleDoc[] = [];

      for (let i = 0; i < candidates.length; i++) {
        const file = candidates[i];
        const fetchTargetPath = file.hrefPath || file.relPath;
        requestCount++;
        let getRes = file.baseUrl
          ? await callWebDavUrl(
              file.baseUrl,
              mergedConfig.username,
              mergedConfig.password,
              'GET',
              fetchTargetPath
            )
          : await callWebDav(mergedConfig, 'GET', fetchTargetPath);
        if (
          !getRes.ok &&
          (getRes.status === 400 || getRes.status === 404 || getRes.status === 409) &&
          file.hrefPath &&
          file.relPath &&
          file.hrefPath !== file.relPath
        ) {
          requestCount++;
          getRes = file.baseUrl
            ? await callWebDavUrl(
                file.baseUrl,
                mergedConfig.username,
                mergedConfig.password,
                'GET',
                file.relPath
              )
            : await callWebDav(mergedConfig, 'GET', file.relPath);
        }
        if (getRes.status === 429 || getRes.status === 503) {
          break;
        }
        if (!getRes.ok || typeof getRes.body !== 'string') {
          if (!dropboxError) {
            dropboxError = formatSyncHttpError(`下载投递文件失败`, getRes);
          }
          continue;
        }
        manifestReadSucceeded = true;
        const downloadedText = getRes.body;
        if (downloadedText.includes('\u0000')) {
          unsupportedInboxCount += 1;
          continue;
        }
        const rawBytes = getByteSize(downloadedText);
        downloadBytes += getRes.bytesTransferred || rawBytes;

        // Enforce configured size limit (skip larger files safely without deleting from dropbox)
        if (rawBytes > dropboxMaxDocBytes) {
          oversizedInboxCount += 1;
          continue;
        }

        const isHtmlFile = isHtmlDropboxFileName(file.name);
        let processedText = downloadedText;
        if (isHtmlFile) {
          try {
            processedText = convertHtmlToMarkdown(downloadedText).trim() || downloadedText;
          } catch {
            processedText =
              downloadedText
                .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
                .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
                .replace(/<\/(?:p|div|h[1-6]|li|br|tr)>/gi, '\n')
                .replace(/<[^>]+>/g, '')
                .replace(/\n{3,}/g, '\n\n')
                .trim() || downloadedText;
          }
        }
        const byteSize = getByteSize(processedText);

        const rawTitle =
          file.name.replace(/\.(txt|md|markdown|text|html?|xhtml)$/i, '').trim() || fallbackTitle;
        const format: 'txt' | 'md' =
          isHtmlFile || /\.(md|markdown)$/i.test(file.name) ? 'md' : 'txt';
        const dupRes = await resolveDuplicateDocImport(
          rawTitle,
          processedText,
          Array.from(mergedDocsMap.values()),
          { scopeFolderId: targetFolderId }
        );

        if (dupRes.action === 'skip') {
          skippedDuplicateInboxCount += 1;
          inboxFilesToDelete.push({
            baseUrl: file.baseUrl,
            relPath: file.relPath,
            hrefPath: file.hrefPath,
          });
          continue;
        }

        const docTs = Date.now() + i;
        const parsedDateMs = sortByDate ? parseDropboxDocDateMs(dupRes.title) : undefined;
        let docOrder = 0;
        if (parsedDateMs !== undefined) {
          const docTitleMap = new Map<string, string>();
          for (const existingDoc of mergedDocsMap.values()) {
            docTitleMap.set(existingDoc.id, existingDoc.title);
          }
          const ordered = computeOrderedInsertOrder(
            Array.from(mergedDocsMap.values()),
            targetFolderId,
            parsedDateMs,
            (docId) => parseDropboxDocDateMs(docTitleMap.get(docId) || '')
          );
          docOrder = ordered.order;
          for (const upd of ordered.siblingOrderUpdates) {
            const sib = mergedDocsMap.get(upd.id);
            if (!sib) continue;
            const updatedSib: ArticleDoc = { ...sib, order: upd.order, updatedAt: docTs };
            mergedDocsMap.set(upd.id, updatedSib);
            nextRemoteDocs[upd.id] = toManifestDocEntry(
              updatedSib,
              Boolean(updatedSib.cloudBodySynced)
            );
          }
        }
        const ingestedDoc: ArticleDoc = {
          id: `doc_${docTs}_${Math.random().toString(36).slice(2, 6)}`,
          title: dupRes.title,
          folderId: targetFolderId,
          order: docOrder,
          content: processedText,
          contentHash: dupRes.contentHash,
          excerpt: extractExcerpt(processedText),
          tags: [],
          starred: false,
          readProgress: 0,
          lastReadAt: null,
          lastMode: 'read',
          lastScrollTop: 0,
          lastCharOffset: 0,
          encrypted: false,
          format,
          cloudBodySynced: false,
          createdAt: docTs,
          updatedAt: docTs,
          syncStatus: 'synced',
          byteSize,
        };

        if (shortDocFallback && byteSize <= cloudMaxDocBytes) {
          lastShortDocUploadError = undefined;
          const uploaded = await uploadShortDocBody(ingestedDoc);
          if (uploaded) {
            ingestedDoc.cloudBodySynced = true;
          } else if (lastShortDocUploadError && !dropboxError) {
            // Still ingest the document locally so it appears immediately; cloud body will retry on next sync
            dropboxError = lastShortDocUploadError;
          }
        }

        mergedDocsMap.set(ingestedDoc.id, ingestedDoc);
        if (parsedDateMs !== undefined) {
          nextRemoteDocs[ingestedDoc.id] = toManifestDocEntry(
            ingestedDoc,
            Boolean(ingestedDoc.cloudBodySynced)
          );
        } else {
          undatedIngested.push(ingestedDoc);
        }
        ingestedFolderIdSet.add(targetFolderId);
        inboxFilesToDelete.push({
          baseUrl: file.baseUrl,
          relPath: file.relPath,
          hrefPath: file.hrefPath,
        });
        needManifestPush = true;
        didPull = true;
      }

      if (undatedIngested.length > 0) {
        const undatedIdSet = new Set(undatedIngested.map((d) => d.id));
        const startOrder = getFrontOrderStart(
          Array.from(mergedDocsMap.values()),
          targetFolderId,
          undatedIngested.length,
          undatedIdSet
        );
        undatedIngested.forEach((doc, idx) => {
          const orderedDoc: ArticleDoc = { ...doc, order: startOrder + idx };
          mergedDocsMap.set(orderedDoc.id, orderedDoc);
          nextRemoteDocs[orderedDoc.id] = toManifestDocEntry(
            orderedDoc,
            Boolean(orderedDoc.cloudBodySynced)
          );
        });
      }
    };

    await ingestDropboxBatch(inboxCandidates, () => INBOX_FOLDER_ID, '投递短文', false);
    await ingestDropboxBatch(dailyCandidates, ensureDailyFolderId, 'The Daily', true);
  }

  // Purge 30-day expired trash cleanly
  const purgedMerge = purgeExpiredTrash(
    mergedFoldersRaw,
    Array.from(mergedDocsMap.values()),
    syncNow
  );
  const mergedFolders = purgedMerge.folders;
  const mergedDocs = purgedMerge.docs;
  if (purgedMerge.changed || hasPendingPurges) {
    needManifestPush = true;
    for (const d of purgedMerge.expiredDocs) {
      delete nextRemoteDocs[d.id];
      if (d.cloudBodySynced) {
        remotePurgedDocsToDelete.push({ id: d.id, format: d.format === 'md' ? 'md' : 'txt' });
      }
    }
    if (purgedRecords?.docs) {
      for (const purgedId of Object.keys(purgedRecords.docs)) {
        const existingRemote = remoteManifest?.docs?.[purgedId];
        delete nextRemoteDocs[purgedId];
        if (existingRemote?.cloudBodySynced) {
          const fmt = purgedRecords.docFormats?.[purgedId] ?? existingRemote.format ?? 'txt';
          remotePurgedDocsToDelete.push({ id: purgedId, format: fmt === 'md' ? 'md' : 'txt' });
        }
      }
    }
  }

  const deleteRemoteDropboxItem = async (item: {
    baseUrl?: string;
    relPath: string;
    hrefPath?: string;
  }) => {
    const deletePath = item.hrefPath || item.relPath;
    requestCount++;
    const delRes = item.baseUrl
      ? await callWebDavUrl(
          item.baseUrl,
          mergedConfig.username,
          mergedConfig.password,
          'DELETE',
          deletePath
        )
      : await callWebDav(mergedConfig, 'DELETE', deletePath);
    if (
      !delRes.ok &&
      (delRes.status === 400 || delRes.status === 404 || delRes.status === 409) &&
      item.hrefPath &&
      item.relPath &&
      item.hrefPath !== item.relPath
    ) {
      requestCount++;
      if (item.baseUrl) {
        await callWebDavUrl(
          item.baseUrl,
          mergedConfig.username,
          mergedConfig.password,
          'DELETE',
          item.relPath
        );
      } else {
        await callWebDav(mergedConfig, 'DELETE', item.relPath);
      }
    }
  };

  // Step 6: Push updated _manifest.json ONLY when metadata/folders/progress actually changed
  let purgedSynced = false;
  if (needManifestPush) {
    const nextManifest: RemoteManifest = {
      version: 3,
      updatedAt: Date.now(),
      folders: mergedFolders,
      docs: nextRemoteDocs,
      treeState: mergedTreeState,
      syncSettings: {
        syncShortDocsViaCloud: effectiveMaxSizeKb > 0,
        cloudSyncMaxSizeKb: effectiveMaxSizeKb,
        updatedAt: mergedConfig.settingsUpdatedAt || 0,
      },
      ...(mergedFetchSubscriptions.rss || mergedFetchSubscriptions.podcast
        ? { fetchSubscriptions: mergedFetchSubscriptions }
        : {}),
    };
    const manifestJson = JSON.stringify(nextManifest);
    const manifestPayload = await encodeManifestPayload(
      manifestJson,
      effectiveEncPassword
    );
    // RFC 7232: Never send weak ETag (W/"...") in If-Match — strong comparison always fails with 412!
    const isStrongEtag =
      typeof fetchedManifestEtag === 'string' &&
      fetchedManifestEtag.trim().length > 0 &&
      !/^W\//i.test(fetchedManifestEtag.trim());
    const useIfMatch = Boolean(remoteManifest !== null && isStrongEtag);
    requestCount++;
    let putManifest = await callWebDav(mergedConfig, 'PUT', MANIFEST_PATH, {
      body: manifestPayload,
      ifMatch: useIfMatch ? fetchedManifestEtag : undefined,
    });
    // Optimistic concurrency: another device updated _manifest.json concurrently -> jittered re-fetch & merge (up to 3 retries)
    const retriesRemaining =
      typeof retryOnPreconditionFailed === 'number'
        ? Math.max(0, Math.floor(retryOnPreconditionFailed))
        : retryOnPreconditionFailed
          ? 2
          : 0;
    if (putManifest.status === 412 && retriesRemaining > 0) {
      const jitterMs = 240 + Math.floor(Math.random() * 520);
      await new Promise((resolve) => setTimeout(resolve, jitterMs));
      return runAutoMetadataProgressSync(
        { ...mergedConfig, lastAutoManifestEtag: undefined },
        localFolders,
        localDocs,
        localTreeState,
        true,
        purgedRecords,
        retriesRemaining - 1,
        options
      );
    }
    if (putManifest.status === 412) {
      // Never blindly overwrite concurrent remote writes after exhausting retries; retry cleanly on next cycle
      return {
        folders: mergedFolders,
        docs: mergedDocs,
        treeState: mergedTreeState,
        fetchSubscriptions: mergedFetchSubscriptions,
        config: {
          ...mergedConfig,
          lastAutoManifestEtag: undefined,
        },
        quotaDelta: {
          uploadBytes,
          downloadBytes,
          requestCount,
          skippedByEtag304,
          skippedByHashMatch,
        },
        pulledProgressDocIds,
        didPush: false,
        didPull,
        wasRateLimited: true,
      };
    }
    // Graceful fallback ONLY when WebDAV server rejects If-Match header itself (400 / 403 / 501)
    if (
      useIfMatch &&
      !putManifest.ok &&
      (putManifest.status === 400 ||
        putManifest.status === 403 ||
        putManifest.status === 501)
    ) {
      requestCount++;
      putManifest = await callWebDav(mergedConfig, 'PUT', MANIFEST_PATH, { body: manifestPayload });
    }
    const buildPreservedLocalOutcome = (reasonMessage: string): AutoSyncOutcome => {
      const stampedLocalDocs = mergedDocs.map((doc) => {
        const sig = notesSignature(doc.notes);
        return doc.lastSyncedNotesSig === sig ? doc : { ...doc, lastSyncedNotesSig: sig };
      });
      return {
        folders: mergedFolders,
        docs: stampedLocalDocs,
        treeState: mergedTreeState,
        fetchSubscriptions: mergedFetchSubscriptions,
        config: {
          ...mergedConfig,
          lastAutoManifestEtag: nextAutoEtag,
          lastSyncedAt: Date.now(),
        },
        quotaDelta: {
          uploadBytes,
          downloadBytes,
          requestCount,
          skippedByEtag304,
          skippedByHashMatch,
        },
        pulledProgressDocIds,
        didPush: false,
        didPull,
        oversizedInboxCount: oversizedInboxCount > 0 ? oversizedInboxCount : undefined,
        unsupportedInboxCount: unsupportedInboxCount > 0 ? unsupportedInboxCount : undefined,
        skippedDuplicateInboxCount:
          skippedDuplicateInboxCount > 0 ? skippedDuplicateInboxCount : undefined,
        dropboxError: reasonMessage,
        ingestedFolderIds: ingestedFolderIdSet.size > 0 ? Array.from(ingestedFolderIdSet) : undefined,
      };
    };

    if (putManifest.status === 401 || (putManifest.status === 403 && !manifestReadSucceeded)) {
      return {
        folders: mergedFolders,
        docs: mergedDocs,
        treeState: mergedTreeState,
        config: {
          ...mergedConfig,
          lastAutoManifestEtag: nextAutoEtag,
        },
        quotaDelta: {
          uploadBytes,
          downloadBytes,
          requestCount,
          skippedByEtag304,
          skippedByHashMatch,
        },
        pulledProgressDocIds,
        didPush: false,
        didPull,
        authFailed: true,
      };
    }
    if (putManifest.status === 403 && manifestReadSucceeded) {
      // Reads succeeded so credentials are valid; 403 on PUT means Jianguoyun upload quota exhausted or read-only folder.
      // Never throw away newly pulled / ingested local docs — keep them locally and report clearly!
      return buildPreservedLocalOutcome(
        '坚果云写入受限（HTTP 403，可能本月上传流量已满或目录只读），已先保留拉取的文档在本机'
      );
    }
    if (putManifest.status === 429 || putManifest.status === 503) {
      if (didPull || ingestedFolderIdSet.size > 0) {
        return buildPreservedLocalOutcome(
          '已保留拉取的文档在本机，但云端请求频繁暂未更新目录索引'
        );
      }
      return {
        folders: mergedFolders,
        docs: mergedDocs,
        treeState: mergedTreeState,
        config: {
          ...mergedConfig,
          lastAutoManifestEtag: nextAutoEtag,
        },
        quotaDelta: {
          uploadBytes,
          downloadBytes,
          requestCount,
          skippedByEtag304,
          skippedByHashMatch,
        },
        pulledProgressDocIds,
        didPush: false,
        didPull,
        wasRateLimited: true,
      };
    }
    if (!putManifest.ok && (putManifest.status === 404 || putManifest.status === 409)) {
      if (!dirsEnsured) {
        const ensured = await ensureRemoteDirectories(mergedConfig, false);
        requestCount += ensured.requests;
        dirsEnsured = true;
      }
      requestCount++;
      putManifest = await callWebDav(mergedConfig, 'PUT', MANIFEST_PATH, { body: manifestPayload });
    }
    if (!putManifest.ok) {
      if (didPull || ingestedFolderIdSet.size > 0) {
        return buildPreservedLocalOutcome(
          formatSyncHttpError('已保留拉取的文档在本机，但更新云端索引失败', putManifest)
        );
      }
      throw new Error(formatSyncHttpError('更新目录索引失败', putManifest));
    }
    uploadBytes += getByteSize(manifestPayload);
    nextAutoEtag = putManifest.etag || nextAutoEtag;
    didPush = true;
    purgedSynced = hasPendingPurges;

    // Clean up cloud bodies of permanently purged short docs ONLY AFTER manifest PUT succeeds
    const seenPurgeIds = new Set<string>();
    for (const item of remotePurgedDocsToDelete) {
      if (seenPurgeIds.has(item.id)) continue;
      seenPurgeIds.add(item.id);
      requestCount++;
      await callWebDav(mergedConfig, 'DELETE', `${DOCS_DIR}${item.id}.${item.format}`);
    }

    // Remove ingested short files from Jianguoyun dropboxes ONLY AFTER manifest PUT succeeds
    for (const item of inboxFilesToDelete) {
      await deleteRemoteDropboxItem(item);
    }
  } else if (inboxFilesToDelete.length > 0) {
    // Only duplicate inbox files were encountered (already present in library): clean up dropbox
    for (const item of inboxFilesToDelete) {
      await deleteRemoteDropboxItem(item);
    }
  }

  // Stamp synced note & audio baselines on every doc once manifest sync/push succeeded
  const stampedDocs = mergedDocs.map((doc) => {
    const sig = notesSignature(doc.notes);
    const audioTs = doc.audioUpdatedAt ?? doc.lastSyncedAudioUpdatedAt ?? 0;
    const notesMatch = doc.lastSyncedNotesSig === sig;
    const audioMatch = (doc.lastSyncedAudioUpdatedAt ?? 0) === audioTs;
    if (notesMatch && audioMatch) return doc;
    return {
      ...doc,
      lastSyncedNotesSig: sig,
      ...(audioTs > 0 ? { lastSyncedAudioUpdatedAt: audioTs } : {}),
    };
  });

  return {
    folders: mergedFolders,
    docs: stampedDocs,
    treeState: mergedTreeState,
    fetchSubscriptions: mergedFetchSubscriptions,
    config: {
      ...mergedConfig,
      lastAutoManifestEtag: nextAutoEtag,
      lastSyncedAt: Date.now(),
    },
    quotaDelta: {
      uploadBytes,
      downloadBytes,
      requestCount,
      skippedByEtag304,
      skippedByHashMatch,
    },
    pulledProgressDocIds,
    didPush,
    didPull,
    purgedSynced,
    oversizedInboxCount: oversizedInboxCount > 0 ? oversizedInboxCount : undefined,
    unsupportedInboxCount: unsupportedInboxCount > 0 ? unsupportedInboxCount : undefined,
    skippedDuplicateInboxCount:
      skippedDuplicateInboxCount > 0 ? skippedDuplicateInboxCount : undefined,
    dropboxError,
    ingestedFolderIds: ingestedFolderIdSet.size > 0 ? Array.from(ingestedFolderIdSet) : undefined,
  };
}

/**
 * Fetch a single cloud-backed document body on-demand (automatically decrypts if encrypted)
 */
export async function fetchRemoteDocBody(
  config: WebDavConfig,
  docId: string,
  encrypted = false,
  format: 'txt' | 'md' = 'txt'
): Promise<{ content: string; bytes: number }> {
  const primaryExt = format === 'md' ? 'md' : 'txt';
  const fallbackExt = primaryExt === 'txt' ? 'md' : 'txt';
  let res = await callWebDav(config, 'GET', `${DOCS_DIR}${docId}.${primaryExt}`);
  if (!res.ok && (res.status === 404 || res.status === 409)) {
    res = await callWebDav(config, 'GET', `${DOCS_DIR}${docId}.${fallbackExt}`);
  }
  if (!res.ok && (res.status === 404 || res.status === 409)) {
    res = await callWebDav(config, 'GET', `${docId}.${primaryExt}`);
  }
  if (!res.ok || typeof res.body !== 'string') {
    throw new Error(formatSyncHttpError('拉取云端正文失败', res));
  }
  const bytes = res.bytesTransferred || getByteSize(res.body);
  const encPwd = (config.encryptionPassword || getRuntimeEncryptionPassword()).trim();
  const content =
    encrypted || isEncryptedPayload(res.body)
      ? await decryptText(res.body, encPwd)
      : res.body;
  return { content, bytes };
}

export function getCurrentMonthKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

export function createInitialQuotaStats(): QuotaStats {
  return {
    monthKey: getCurrentMonthKey(),
    uploadBytes: 0,
    downloadBytes: 0,
    requestCount: 0,
    skippedByEtag304: 0,
    skippedByHashMatch: 0,
  };
}
