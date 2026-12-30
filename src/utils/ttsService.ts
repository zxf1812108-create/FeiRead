import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { loadAsrConfig } from './audioTranscription';
import { loadTranslateConfig } from './textTranslation';
import {
  getStoredAsrToken,
  getStoredTranslateToken,
  getStoredTtsAzureKey,
  getStoredTtsSiliconFlowKey,
} from './secureSecret';

export type TtsEngineId = 'azure' | 'siliconflow' | 'system';

export interface TtsConfig {
  enabled: boolean;
  engine: TtsEngineId;
  azureRegion: string;
  azureZhVoice: string;
  azureEnVoice: string;
  sfZhVoice: string;
  sfEnVoice: string;
  rate: number;
  autoTurnPage: boolean;
  fallbackToSystem: boolean;
}

export interface TtsVoiceOption {
  id: string;
  label: string;
}

export interface TtsSegment {
  text: string;
  startOffset: number;
  endOffset: number;
  lang: 'zh' | 'en';
}

export const AZURE_ZH_VOICES: TtsVoiceOption[] = [
  { id: 'zh-CN-XiaoxiaoNeural', label: '晓晓（自然温润 · 女）' },
  { id: 'zh-CN-YunxiNeural', label: '云希（清爽叙事 · 男）' },
  { id: 'zh-CN-XiaochenNeural', label: '晓辰（口语聊天 · 女）' },
  { id: 'zh-CN-YunjianNeural', label: '云健（播客讲解 · 男）' },
  { id: 'zh-CN-XiaoyiNeural', label: '晓伊（轻快柔和 · 女）' },
  { id: 'zh-CN-YunyangNeural', label: '云扬（新闻播报 · 男）' },
];

export const AZURE_EN_VOICES: TtsVoiceOption[] = [
  { id: 'en-US-AvaMultilingualNeural', label: 'Ava（多语言自然 · 女）' },
  { id: 'en-US-AndrewMultilingualNeural', label: 'Andrew（多语言自然 · 男）' },
  { id: 'en-US-AriaNeural', label: 'Aria（讲解清晰 · 女）' },
  { id: 'en-US-GuyNeural', label: 'Guy（沉稳叙事 · 男）' },
  { id: 'en-GB-SoniaNeural', label: 'Sonia（英式自然 · 女）' },
  { id: 'en-GB-RyanNeural', label: 'Ryan（英式沉稳 · 男）' },
];

export const SF_COSYVOICE_VOICES: TtsVoiceOption[] = [
  { id: 'FunAudioLLM/CosyVoice2-0.5B:anna', label: 'Anna（温柔 · 女）' },
  { id: 'FunAudioLLM/CosyVoice2-0.5B:bella', label: 'Bella（知性 · 女）' },
  { id: 'FunAudioLLM/CosyVoice2-0.5B:claire', label: 'Claire（明朗 · 女）' },
  { id: 'FunAudioLLM/CosyVoice2-0.5B:diana', label: 'Diana（沉稳 · 女）' },
  { id: 'FunAudioLLM/CosyVoice2-0.5B:alex', label: 'Alex（清爽 · 男）' },
  { id: 'FunAudioLLM/CosyVoice2-0.5B:benjamin', label: 'Benjamin（磁性 · 男）' },
  { id: 'FunAudioLLM/CosyVoice2-0.5B:charles', label: 'Charles（稳重 · 男）' },
  { id: 'FunAudioLLM/CosyVoice2-0.5B:david', label: 'David（青年 · 男）' },
];

export const TTS_RATE_OPTIONS = [0.8, 1.0, 1.25, 1.5] as const;

export const DEFAULT_TTS_CONFIG: TtsConfig = {
  enabled: true,
  engine: 'azure',
  azureRegion: 'eastasia',
  azureZhVoice: 'zh-CN-XiaoxiaoNeural',
  azureEnVoice: 'en-US-AvaMultilingualNeural',
  sfZhVoice: 'FunAudioLLM/CosyVoice2-0.5B:anna',
  sfEnVoice: 'FunAudioLLM/CosyVoice2-0.5B:alex',
  rate: 1.0,
  autoTurnPage: true,
  fallbackToSystem: true,
};

const TTS_CONFIG_STORAGE_KEY = 'feiread_tts_config_v1';

export type PlaybackHighlightStyle = 'highlight' | 'bar' | 'none';
const PLAYBACK_HIGHLIGHT_STYLE_KEY = 'feiread_playback_highlight_style_v1';

export function loadPlaybackHighlightStyle(): PlaybackHighlightStyle {
  try {
    const raw = localStorage.getItem(PLAYBACK_HIGHLIGHT_STYLE_KEY);
    if (raw === 'highlight' || raw === 'bar' || raw === 'none') {
      return raw;
    }
  } catch {
    // ignore
  }
  return 'highlight';
}

export function savePlaybackHighlightStyle(style: PlaybackHighlightStyle): void {
  try {
    localStorage.setItem(PLAYBACK_HIGHLIGHT_STYLE_KEY, style);
  } catch {
    // ignore
  }
}

export function loadTtsConfig(): TtsConfig {
  try {
    const raw = localStorage.getItem(TTS_CONFIG_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_TTS_CONFIG };
    const parsed = JSON.parse(raw) as Partial<TtsConfig>;
    const engine: TtsEngineId =
      parsed.engine === 'azure' || parsed.engine === 'siliconflow' || parsed.engine === 'system'
        ? parsed.engine
        : DEFAULT_TTS_CONFIG.engine;
    const rawRate = typeof parsed.rate === 'number' && Number.isFinite(parsed.rate) ? parsed.rate : 1.0;
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_TTS_CONFIG.enabled,
      engine,
      azureRegion:
        typeof parsed.azureRegion === 'string' && parsed.azureRegion.trim()
          ? parsed.azureRegion.trim().toLowerCase()
          : DEFAULT_TTS_CONFIG.azureRegion,
      azureZhVoice:
        typeof parsed.azureZhVoice === 'string' && parsed.azureZhVoice.trim()
          ? parsed.azureZhVoice.trim()
          : DEFAULT_TTS_CONFIG.azureZhVoice,
      azureEnVoice:
        typeof parsed.azureEnVoice === 'string' && parsed.azureEnVoice.trim()
          ? parsed.azureEnVoice.trim()
          : DEFAULT_TTS_CONFIG.azureEnVoice,
      sfZhVoice:
        typeof parsed.sfZhVoice === 'string' && parsed.sfZhVoice.trim()
          ? parsed.sfZhVoice.trim()
          : DEFAULT_TTS_CONFIG.sfZhVoice,
      sfEnVoice:
        typeof parsed.sfEnVoice === 'string' && parsed.sfEnVoice.trim()
          ? parsed.sfEnVoice.trim()
          : DEFAULT_TTS_CONFIG.sfEnVoice,
      rate: Math.min(2.0, Math.max(0.5, rawRate)),
      autoTurnPage:
        typeof parsed.autoTurnPage === 'boolean'
          ? parsed.autoTurnPage
          : DEFAULT_TTS_CONFIG.autoTurnPage,
      fallbackToSystem:
        typeof parsed.fallbackToSystem === 'boolean'
          ? parsed.fallbackToSystem
          : DEFAULT_TTS_CONFIG.fallbackToSystem,
    };
  } catch {
    return { ...DEFAULT_TTS_CONFIG };
  }
}

export function saveTtsConfig(cfg: TtsConfig): void {
  try {
    localStorage.setItem(TTS_CONFIG_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore storage errors
  }
}

export async function resolveSiliconFlowTtsKey(): Promise<{
  key: string;
  source: 'tts' | 'translate' | 'asr' | 'none';
}> {
  const own = await getStoredTtsSiliconFlowKey();
  if (own) return { key: own, source: 'tts' };

  const transCfg = loadTranslateConfig();
  if (transCfg.preset === 'siliconflow') {
    const transKey = await getStoredTranslateToken();
    if (transKey) return { key: transKey, source: 'translate' };
  }

  const asrCfg = loadAsrConfig();
  if (asrCfg.preset === 'siliconflow') {
    const asrKey = await getStoredAsrToken();
    if (asrKey) return { key: asrKey, source: 'asr' };
  }

  return { key: '', source: 'none' };
}

export function detectTextLang(text: string): 'zh' | 'en' {
  let cjkCount = 0;
  let latinCount = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) {
      cjkCount++;
    } else if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
      latinCount++;
    }
  }
  if (cjkCount === 0) return 'en';
  if (latinCount === 0) return 'zh';
  return cjkCount * 2 >= latinCount ? 'zh' : 'en';
}

export function cleanTextForTts(raw: string): string {
  if (!raw) return '';
  let s = raw.replace(/\u00AD/g, '').replace(/\r\n/g, '\n');
  // Strip YAML front-matter at start
  s = s.replace(/^---\n[\s\S]*?\n---\n?/, '');
  // Strip fenced code blocks
  s = s.replace(/```[\s\S]*?```/g, ' ');
  // Strip markdown images
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  // Keep markdown link visible text, drop URL
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  // Strip bare URLs
  s = s.replace(/https?:\/\/[^\s<>)\]]+/gi, ' ');
  // Strip markdown table divider lines
  s = s.replace(/^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/gm, ' ');
  // Strip heading/blockquote/bullet/numbered prefixes line by line
  s = s
    .split('\n')
    .map((line) =>
      line
        .replace(/^\s{0,3}#{1,6}\s+/, '')
        .replace(/^\s*>\s?/, '')
        .replace(/^\s*[-*+]\s+/, '')
        .replace(/^\s*\|\s*/, '')
        .replace(/\s*\|\s*$/g, '')
        .replace(/\s*\|\s*/g, '，')
    )
    .join('\n');
  // Strip inline formatting symbols
  s = s
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/`([^`]+)`/g, '$1');
  // Remove simple horizontal rules
  s = s.replace(/^\s*[-*_]{3,}\s*$/gm, ' ');
  // Collapse whitespace
  s = s.replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').trim();
  return s;
}

const MAX_SEGMENT_CHARS = 280;
const TARGET_SEGMENT_CHARS = 120;
const MIN_MERGE_CHARS = 24;

function splitLongUnit(text: string, baseOffset: number): Array<{ text: string; startOffset: number; endOffset: number }> {
  const results: Array<{ text: string; startOffset: number; endOffset: number }> = [];
  let cursor = 0;
  while (cursor < text.length) {
    if (text.length - cursor <= MAX_SEGMENT_CHARS) {
      const piece = text.slice(cursor).trim();
      if (piece) {
        results.push({ text: piece, startOffset: baseOffset + cursor, endOffset: baseOffset + text.length });
      }
      break;
    }
    const slice = text.slice(cursor, cursor + MAX_SEGMENT_CHARS);
    let breakAt = -1;
    // Prefer natural pause punctuation or whitespace in the back half
    for (let i = slice.length - 1; i >= Math.floor(MAX_SEGMENT_CHARS * 0.45); i--) {
      const ch = slice[i];
      if ('，,；;、:： '.includes(ch)) {
        breakAt = i + 1;
        break;
      }
    }
    if (breakAt <= 0) breakAt = slice.length;
    const piece = slice.slice(0, breakAt).trim();
    if (piece) {
      results.push({ text: piece, startOffset: baseOffset + cursor, endOffset: baseOffset + cursor + breakAt });
    }
    cursor += breakAt;
  }
  return results;
}

/**
 * Split document content starting at `startOffset` into speakable sentence-aligned segments
 * while retaining approximate character offsets for auto-page-turning.
 */
export function buildTtsSegmentsFromRange(
  rawContent: string,
  startOffset = 0,
  endOffset?: number
): TtsSegment[] {
  const safeStart = Math.max(0, Math.min(startOffset, rawContent.length));
  const safeEnd =
    typeof endOffset === 'number'
      ? Math.max(safeStart, Math.min(endOffset, rawContent.length))
      : rawContent.length;

  // Back up slightly to avoid cutting mid-word? Only if inside a word; keep top visible boundary intact.
  const slice = rawContent.slice(safeStart, safeEnd);
  if (!slice.trim()) return [];

  const rawUnits: Array<{ text: string; startOffset: number; endOffset: number }> = [];
  // Split by paragraph breaks or sentence endings while keeping original offsets in slice
  const boundaryRe = /[^。！？!?\n]+(?:[。！？!?]+["”’」』)]*|\n+|$)/g;
  let match: RegExpExecArray | null;
  while ((match = boundaryRe.exec(slice)) !== null) {
    const rawPart = match[0];
    if (!rawPart.trim()) continue;
    const unitStart = safeStart + match.index;
    const unitEnd = unitStart + rawPart.length;
    const cleaned = cleanTextForTts(rawPart);
    if (!cleaned || !/[\p{L}\p{N}]/u.test(cleaned)) continue;

    if (cleaned.length > MAX_SEGMENT_CHARS) {
      rawUnits.push(...splitLongUnit(cleaned, unitStart));
    } else {
      rawUnits.push({ text: cleaned, startOffset: unitStart, endOffset: unitEnd });
    }
  }

  if (rawUnits.length === 0) {
    const cleanedAll = cleanTextForTts(slice);
    if (!cleanedAll) return [];
    return splitLongUnit(cleanedAll, safeStart).map((u) => ({
      ...u,
      lang: detectTextLang(u.text),
    }));
  }

  // Merge very short adjacent sentences so prosody feels natural and fewer requests are sent
  const merged: TtsSegment[] = [];
  for (const unit of rawUnits) {
    const unitLang = detectTextLang(unit.text);
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.lang === unitLang &&
      (prev.text.length < MIN_MERGE_CHARS || unit.text.length < 12) &&
      prev.text.length + unit.text.length + 1 <= TARGET_SEGMENT_CHARS
    ) {
      prev.text = `${prev.text} ${unit.text}`;
      prev.endOffset = unit.endOffset;
    } else {
      merged.push({
        text: unit.text,
        startOffset: unit.startOffset,
        endOffset: unit.endOffset,
        lang: unitLang,
      });
    }
  }

  return merged;
}

// ---------- IndexedDB Audio Cache (LRU, max 30 MB / 200 clips) ----------

const CACHE_DB_NAME = 'feiread_tts_cache_v1';
const CACHE_STORE_NAME = 'clips';
const MAX_CACHE_BYTES = 30 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 200;

interface CachedClipRecord {
  key: string;
  audio: ArrayBuffer;
  mimeType: string;
  size: number;
  lastUsedAt: number;
}

let cacheDbPromise: Promise<IDBDatabase | null> | null = null;

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (cacheDbPromise) return cacheDbPromise;
  cacheDbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(CACHE_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(CACHE_STORE_NAME)) {
          db.createObjectStore(CACHE_STORE_NAME, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return cacheDbPromise;
}

function fastHashKey(input: string): string {
  // Two-lane FNV-1a 64-bit style hex key (fast, sync, zero WebCrypto dependency)
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}_${input.length}`;
}

async function getCachedClip(key: string): Promise<ArrayBuffer | null> {
  const db = await openCacheDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(CACHE_STORE_NAME);
      const getReq = store.get(key);
      getReq.onsuccess = () => {
        const rec = getReq.result as CachedClipRecord | undefined;
        if (!rec || !(rec.audio instanceof ArrayBuffer)) {
          resolve(null);
          return;
        }
        rec.lastUsedAt = Date.now();
        store.put(rec);
        resolve(rec.audio.slice(0));
      };
      getReq.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function putCachedClip(key: string, audio: ArrayBuffer): Promise<void> {
  if (audio.byteLength === 0 || audio.byteLength > 4 * 1024 * 1024) return;
  const db = await openCacheDb();
  if (!db) return;
  const record: CachedClipRecord = {
    key,
    audio: audio.slice(0),
    mimeType: 'audio/mpeg',
    size: audio.byteLength,
    lastUsedAt: Date.now(),
  };
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(CACHE_STORE_NAME);
      store.put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
  void pruneTtsCache();
}

async function pruneTtsCache(): Promise<void> {
  const db = await openCacheDb();
  if (!db) return;
  try {
    const records = await new Promise<CachedClipRecord[]>((resolve) => {
      const tx = db.transaction(CACHE_STORE_NAME, 'readonly');
      const req = tx.objectStore(CACHE_STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as CachedClipRecord[]) || []);
      req.onerror = () => resolve([]);
    });
    let totalBytes = records.reduce((acc, r) => acc + (r.size || 0), 0);
    if (totalBytes <= MAX_CACHE_BYTES && records.length <= MAX_CACHE_ENTRIES) return;
    records.sort((a, b) => (a.lastUsedAt || 0) - (b.lastUsedAt || 0));
    const toDelete: string[] = [];
    for (const rec of records) {
      if (totalBytes <= MAX_CACHE_BYTES && records.length - toDelete.length <= MAX_CACHE_ENTRIES) {
        break;
      }
      toDelete.push(rec.key);
      totalBytes -= rec.size || 0;
    }
    if (toDelete.length === 0) return;
    await new Promise<void>((resolve) => {
      const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(CACHE_STORE_NAME);
      for (const k of toDelete) store.delete(k);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore prune failures
  }
}

export async function getTtsCacheStats(): Promise<{ count: number; totalBytes: number }> {
  const db = await openCacheDb();
  if (!db) return { count: 0, totalBytes: 0 };
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(CACHE_STORE_NAME, 'readonly');
      const req = tx.objectStore(CACHE_STORE_NAME).getAll();
      req.onsuccess = () => {
        const list = (req.result as CachedClipRecord[]) || [];
        resolve({
          count: list.length,
          totalBytes: list.reduce((sum, r) => sum + (r.size || 0), 0),
        });
      };
      req.onerror = () => resolve({ count: 0, totalBytes: 0 });
    } catch {
      resolve({ count: 0, totalBytes: 0 });
    }
  });
}

export async function clearTtsCache(): Promise<void> {
  const db = await openCacheDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
      tx.objectStore(CACHE_STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

// ---------- Cloud TTS Synthesis ----------

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const cleaned = b64.replace(/^data:[^;]+;base64,/, '');
  const bin = atob(cleaned);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
}

function escapeXmlForSsml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function getSsmlLangFromVoice(voice: string): string {
  const m = voice.match(/^([a-z]{2,3}-[A-Z]{2})-/);
  return m ? m[1] : 'zh-CN';
}

export interface SynthesizeResult {
  ok: true;
  audioBuffer: ArrayBuffer;
  fromCache: boolean;
  engine: 'azure' | 'siliconflow';
}

export interface SynthesizeError {
  ok: false;
  error: string;
}

export async function synthesizeTtsClip(options: {
  text: string;
  lang: 'zh' | 'en';
  config: TtsConfig;
  rateOverride?: number;
  signal?: AbortSignal;
}): Promise<SynthesizeResult | SynthesizeError> {
  const { config, lang, signal } = options;
  const text = options.text.trim();
  if (!text) return { ok: false, error: '没有可朗读的文本。' };
  if (config.engine === 'system') {
    return { ok: false, error: '当前选择的是系统离线语音。' };
  }

  const rate = Math.min(2.0, Math.max(0.5, options.rateOverride ?? config.rate));
  const engine = config.engine;
  const voice =
    engine === 'azure'
      ? lang === 'zh'
        ? config.azureZhVoice
        : config.azureEnVoice
      : lang === 'zh'
        ? config.sfZhVoice
        : config.sfEnVoice;

  const cacheKey = fastHashKey(`${engine}|${voice}|${rate.toFixed(2)}|${text}`);
  const cached = await getCachedClip(cacheKey);
  if (cached) {
    return { ok: true, audioBuffer: cached, fromCache: true, engine };
  }

  let token = '';
  if (engine === 'azure') {
    token = await getStoredTtsAzureKey();
    if (!token) {
      return { ok: false, error: '请先在「设置 → 工具 → AI 朗读」填写 Azure API Key。' };
    }
    if (!/^[a-z0-9-]{2,32}$/i.test(config.azureRegion)) {
      return { ok: false, error: 'Azure Region 格式不正确（例如 eastasia、southeastasia、eastus）。' };
    }
  } else {
    const resolved = await resolveSiliconFlowTtsKey();
    token = resolved.key;
    if (!token) {
      return { ok: false, error: '请先在「设置 → 工具 → AI 朗读」填写硅基流动 API Key。' };
    }
  }

  if (signal?.aborted) {
    return { ok: false, error: '已取消朗读。' };
  }

  // Android APK: call Azure / SiliconFlow directly via CapacitorHttp (no server.ts needed)
  if (Capacitor.isNativePlatform()) {
    try {
      let res;
      if (engine === 'azure') {
        const ratePct = Math.round((rate - 1) * 100);
        const rateAttr = ratePct >= 0 ? `+${ratePct}%` : `${ratePct}%`;
        const ssml =
          `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${getSsmlLangFromVoice(voice)}">` +
          `<voice name="${escapeXmlForSsml(voice)}">` +
          `<prosody rate="${rateAttr}">${escapeXmlForSsml(text)}</prosody>` +
          `</voice></speak>`;
        res = await CapacitorHttp.request({
          method: 'POST',
          url: `https://${config.azureRegion.toLowerCase()}.tts.speech.microsoft.com/cognitiveservices/v1`,
          headers: {
            'Ocp-Apim-Subscription-Key': token,
            'Content-Type': 'application/ssml+xml',
            'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
          },
          data: ssml,
          responseType: 'arraybuffer',
        });
      } else {
        res = await CapacitorHttp.request({
          method: 'POST',
          url: 'https://api.siliconflow.cn/v1/audio/speech',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          data: JSON.stringify({
            model: 'FunAudioLLM/CosyVoice2-0.5B',
            input: text,
            voice,
            response_format: 'mp3',
            speed: rate,
          }),
          responseType: 'arraybuffer',
        });
      }

      if (signal?.aborted) return { ok: false, error: '已取消朗读。' };

      if (res.status < 200 || res.status >= 300) {
        if (res.status === 401 || res.status === 403) {
          return {
            ok: false,
            error:
              engine === 'azure'
                ? 'Azure API Key 或 Region 无效，请检查设置。'
                : '硅基流动 API Key 无效，请检查设置。',
          };
        }
        if (res.status === 429) {
          return { ok: false, error: '请求过于频繁或免费额度已用完，请稍后重试。' };
        }
        return { ok: false, error: `语音服务返回 HTTP ${res.status}` };
      }

      let audioBuffer: ArrayBuffer | null = null;
      if (typeof res.data === 'string' && res.data.length > 0) {
        audioBuffer = base64ToArrayBuffer(res.data);
      } else if (res.data instanceof ArrayBuffer) {
        audioBuffer = res.data;
      }

      if (!audioBuffer || audioBuffer.byteLength === 0) {
        return { ok: false, error: '语音服务返回了空音频。' };
      }

      void putCachedClip(cacheKey, audioBuffer);
      return { ok: true, audioBuffer, fromCache: false, engine };
    } catch (err) {
      const msg = err instanceof Error ? err.message : '网络请求失败';
      return { ok: false, error: `语音合成失败：${msg}` };
    }
  }

  // Web / preview: route through Express /api/tts/proxy to avoid CORS
  try {
    const resp = await fetch('/api/tts/proxy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: engine,
        text,
        voice,
        rate,
        region: config.azureRegion,
        token,
      }),
      signal,
    });
    const data = (await resp.json()) as {
      ok?: boolean;
      audioBase64?: string;
      error?: string;
    };
    if (!data?.ok || !data.audioBase64) {
      return { ok: false, error: data?.error || '语音合成失败。' };
    }
    const audioBuffer = base64ToArrayBuffer(data.audioBase64);
    if (audioBuffer.byteLength === 0) {
      return { ok: false, error: '语音服务返回了空音频。' };
    }
    void putCachedClip(cacheKey, audioBuffer);
    return { ok: true, audioBuffer, fromCache: false, engine };
  } catch (err) {
    if (signal?.aborted) return { ok: false, error: '已取消朗读。' };
    const msg = err instanceof Error ? err.message : '网络请求失败';
    return { ok: false, error: `语音合成失败：${msg}` };
  }
}

export function isSystemSpeechSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
}
