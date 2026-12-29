import {
  AudioSubtitleAnchor,
  formatAudioTime,
  formatTrackShortTitle,
} from './audioAlignment';
import {
  findNativeNearestSilence,
  isNativeAudioAvailable,
  probeNativeAudioDuration,
  probeWebAudioDuration,
  transcribeNativeAudio,
} from './audioPlayer';
import { getStoredAsrToken } from './secureSecret';

export type AsrPresetId = 'groq' | 'siliconflow' | 'custom';
export type AsrLanguageOption = 'auto' | 'zh' | 'en';
export type AsrResponseFormat = 'verbose_json' | 'json';

export interface AsrServiceConfig {
  preset: AsrPresetId;
  endpoint: string;
  model: string;
  language: AsrLanguageOption;
  responseFormat: AsrResponseFormat;
}

export interface AsrPresetDefinition {
  id: AsrPresetId;
  label: string;
  shortLabel: string;
  endpoint: string;
  model: string;
  responseFormat: AsrResponseFormat;
  requiresToken: boolean;
  hint: string;
}

export const ASR_PRESETS: Record<AsrPresetId, AsrPresetDefinition> = {
  groq: {
    id: 'groq',
    label: 'Groq (Whisper)',
    shortLabel: 'Groq',
    endpoint: 'https://api.groq.com/openai/v1/audio/transcriptions',
    model: 'whisper-large-v3-turbo',
    responseFormat: 'verbose_json',
    requiresToken: true,
    hint: '免费额度高、中英文准确、自带逐句时间戳（国内网络需代理）',
  },
  siliconflow: {
    id: 'siliconflow',
    label: '硅基流动',
    shortLabel: '硅基流动',
    endpoint: 'https://api.siliconflow.cn/v1/audio/transcriptions',
    model: 'FunAudioLLM/SenseVoiceSmall',
    responseFormat: 'json',
    requiresToken: true,
    hint: '国内直连免代理，中文效果好（无逐句时间戳，约 60 秒粗切；精确对齐建议 Groq 或自定义 Whisper）',
  },
  custom: {
    id: 'custom',
    label: '自定义接口',
    shortLabel: '自定义',
    endpoint: '',
    model: 'whisper-1',
    responseFormat: 'verbose_json',
    requiresToken: false,
    hint: '兼容 OpenAI / faster-whisper / 局域网自建转写服务',
  },
};

const ASR_CONFIG_STORAGE_KEY = 'feiread_asr_config_v1';

export function loadAsrConfig(): AsrServiceConfig {
  try {
    const raw = localStorage.getItem(ASR_CONFIG_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AsrServiceConfig>;
      const preset: AsrPresetId =
        parsed.preset === 'groq' || parsed.preset === 'siliconflow' || parsed.preset === 'custom'
          ? parsed.preset
          : 'groq';
      const def = ASR_PRESETS[preset];
      return {
        preset,
        endpoint:
          typeof parsed.endpoint === 'string' && parsed.endpoint.trim()
            ? parsed.endpoint.trim()
            : def.endpoint,
        model:
          typeof parsed.model === 'string' && parsed.model.trim()
            ? parsed.model.trim()
            : def.model,
        language:
          parsed.language === 'zh' || parsed.language === 'en' || parsed.language === 'auto'
            ? parsed.language
            : 'auto',
        responseFormat:
          parsed.responseFormat === 'json' || parsed.responseFormat === 'verbose_json'
            ? parsed.responseFormat
            : def.responseFormat,
      };
    }
  } catch {
    // ignore
  }
  const def = ASR_PRESETS.groq;
  return {
    preset: def.id,
    endpoint: def.endpoint,
    model: def.model,
    language: 'auto',
    responseFormat: def.responseFormat,
  };
}

export function saveAsrConfig(cfg: AsrServiceConfig): void {
  try {
    localStorage.setItem(ASR_CONFIG_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore
  }
}

export interface TranscribedSegment {
  startSec: number;
  endSec: number;
  text: string;
}

export interface TranscribedAudioDocResult {
  title: string;
  content: string;
  durationSec: number;
  subtitleAnchors: AudioSubtitleAnchor[];
  cueCount: number;
}

export interface NativeAudioSource {
  kind: 'android-saf';
  uri: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  durationSec: number;
}

export interface WebAudioSource {
  kind: 'web-file';
  file: File;
  fileName: string;
  mimeType: string;
  fileSize: number;
  durationSec: number;
}

export type AudioImportSource = NativeAudioSource | WebAudioSource;

function isCjkChar(ch: string): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x3000 && code <= 0x303f) ||
    (code >= 0xff00 && code <= 0xffef)
  );
}

function estimateDisplayUnits(text: string): number {
  let u = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) u += 1;
    else if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 48 && code <= 57)) {
      u += 0.4;
    }
  }
  return u;
}

function cleanSegmentText(raw: string): string {
  const trimmed = (raw || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\[(?:BLANK_AUDIO|NO_SPEECH|SILENCE)\]/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return trimmed;
}

function joinSegmentText(existing: string, addition: string): string {
  if (!existing) return addition;
  if (!addition) return existing;
  const lastCh = existing[existing.length - 1];
  const firstCh = addition[0];
  if (isCjkChar(lastCh) || isCjkChar(firstCh)) {
    return existing + addition;
  }
  if (/^[,.;:!?'"’”)\]]/.test(firstCh)) {
    return existing + addition;
  }
  return `${existing} ${addition}`;
}

interface RawTimedWord {
  start: number;
  end: number;
  word: string;
}

/**
 * Group optional word-level timestamps into fine 2–6s short-sentence segments
 * based on natural pauses (>= 0.45s), sentence/clause punctuation, and length limits.
 */
function buildSegmentsFromWords(
  words: RawTimedWord[],
  offsetSec = 0
): TranscribedSegment[] {
  const valid = words
    .map((w) => ({
      start: offsetSec + Math.max(0, Number.isFinite(w.start) ? w.start : 0),
      end: offsetSec + Math.max(0, Number.isFinite(w.end) ? w.end : 0),
      word: (w.word || '').trim(),
    }))
    .filter((w) => w.word.length > 0)
    .sort((a, b) => a.start - b.start);

  if (valid.length === 0) return [];

  const result: TranscribedSegment[] = [];
  let bufText = '';
  let bufStart = valid[0].start;
  let bufEnd = Math.max(valid[0].start, valid[0].end);
  let bufUnits = 0;

  const flush = () => {
    const cleaned = cleanSegmentText(bufText);
    if (cleaned) {
      result.push({
        startSec: bufStart,
        endSec: Math.max(bufStart, bufEnd),
        text: cleaned,
      });
    }
    bufText = '';
    bufUnits = 0;
  };

  for (let i = 0; i < valid.length; i++) {
    const w = valid[i];
    const gap = bufText ? w.start - bufEnd : 0;
    const durBefore = bufText ? bufEnd - bufStart : 0;

    if (bufText && (gap >= 0.45 || durBefore >= 6.0 || bufUnits >= 42)) {
      flush();
    }

    if (!bufText) {
      bufStart = w.start;
      bufText = w.word;
    } else {
      bufText = joinSegmentText(bufText, w.word);
    }
    bufEnd = Math.max(w.start, w.end, bufEnd);
    bufUnits += estimateDisplayUnits(w.word);

    const durNow = bufEnd - bufStart;
    const endsSentence = /[。！？!?…]["'”’」』）)]?$/.test(w.word) || (/\.$/.test(w.word) && !/\.\.\.$/.test(w.word) && !/\d\.$/.test(w.word));
    const endsClause = /[，；：、,;:]["'”’」』）)]?$/.test(w.word);
    if ((endsSentence && durNow >= 1.4) || (endsClause && (durNow >= 3.2 || bufUnits >= 22))) {
      flush();
    }
  }
  flush();
  return result;
}

/**
 * Split an overly long timed segment (> 6.5s or > 38 display units) into balanced
 * 2–6s sub-segments along sentence/clause punctuation using spoken-character weight.
 */
function splitLongSegment(seg: TranscribedSegment): TranscribedSegment[] {
  const text = cleanSegmentText(seg.text);
  const startSec = Math.max(0, Number.isFinite(seg.startSec) ? seg.startSec : 0);
  const endSec = Math.max(startSec, Number.isFinite(seg.endSec) ? seg.endSec : startSec);
  const dur = endSec - startSec;
  const totalUnits = estimateDisplayUnits(text);

  if (!text || (dur <= 6.5 && totalUnits <= 38)) {
    return text ? [{ startSec, endSec, text }] : [];
  }

  // Pass 1: split on sentence terminators
  const pieces: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const isSentEnd =
      ch === '。' ||
      ch === '！' ||
      ch === '？' ||
      ch === '…' ||
      ch === '!' ||
      ch === '?' ||
      (ch === '.' &&
        !(i > 0 && /\d/.test(text[i - 1]) && i + 1 < text.length && /\d/.test(text[i + 1])) &&
        text[i + 1] !== '.' &&
        (i + 1 >= text.length || /[\s"'”’」』）)]/.test(text[i + 1])));
    if (isSentEnd) {
      let endIdx = i + 1;
      while (endIdx < text.length && /["'”’」』）)]/.test(text[endIdx])) endIdx++;
      const chunk = text.slice(start, endIdx).trim();
      if (chunk) pieces.push(chunk);
      i = endIdx - 1;
      start = endIdx;
    }
  }
  if (start < text.length) {
    const tail = text.slice(start).trim();
    if (tail) pieces.push(tail);
  }

  // Pass 2: break long sentence pieces further on clause punctuation
  const finePieces: string[] = [];
  for (const p of pieces) {
    if (estimateDisplayUnits(p) <= 28) {
      finePieces.push(p);
      continue;
    }
    let s = 0;
    for (let i = 0; i < p.length; i++) {
      if ('，；：、,;:'.includes(p[i]) && i - s >= 6) {
        let e = i + 1;
        while (e < p.length && /["'”’」』）)]/.test(p[e])) e++;
        const sub = p.slice(s, e).trim();
        if (sub) finePieces.push(sub);
        i = e - 1;
        s = e;
      }
    }
    if (s < p.length) {
      const tail = p.slice(s).trim();
      if (tail) finePieces.push(tail);
    }
  }

  // Merge adjacent pieces up to ~2–6s / <= 34 units so anchors aren't overly fragmented
  const targetChunkUnits =
    dur > 0 ? Math.max(12, Math.min(34, (totalUnits / dur) * 4.2)) : 26;
  const grouped: string[] = [];
  for (const p of finePieces) {
    if (grouped.length === 0) {
      grouped.push(p);
      continue;
    }
    const prev = grouped[grouped.length - 1];
    const combinedUnits = estimateDisplayUnits(prev) + estimateDisplayUnits(p);
    if (estimateDisplayUnits(prev) < 8 || combinedUnits <= targetChunkUnits) {
      grouped[grouped.length - 1] = joinSegmentText(prev, p);
    } else {
      grouped.push(p);
    }
  }

  if (grouped.length < 2) {
    return [{ startSec, endSec, text }];
  }

  const weights = grouped.map((g) => Math.max(0.5, estimateDisplayUnits(g)));
  const weightSum = weights.reduce((a, b) => a + b, 0);
  const out: TranscribedSegment[] = [];
  let cursorTime = startSec;
  for (let i = 0; i < grouped.length; i++) {
    const segDur = dur > 0 ? (weights[i] / weightSum) * dur : 0;
    const segEnd = i === grouped.length - 1 ? endSec : Math.min(endSec, cursorTime + segDur);
    out.push({
      startSec: cursorTime,
      endSec: Math.max(cursorTime, segEnd),
      text: grouped[i],
    });
    cursorTime = segEnd;
  }
  return out;
}

/**
 * Format timed transcription segments into readable paragraphs while preserving
 * exact (charOffset, timeSec) anchors for sub-second audio alignment.
 */
export function buildTranscribedDocument(
  segments: TranscribedSegment[]
): { content: string; subtitleAnchors: AudioSubtitleAnchor[]; cueCount: number } {
  const cleaned = segments
    .map((s) => ({
      startSec: Math.max(0, Number.isFinite(s.startSec) ? s.startSec : 0),
      endSec: Math.max(0, Number.isFinite(s.endSec) ? s.endSec : 0),
      text: cleanSegmentText(s.text),
    }))
    .filter((s) => s.text.length > 0)
    .sort((a, b) => a.startSec - b.startSec);

  if (cleaned.length === 0) {
    return { content: '', subtitleAnchors: [], cueCount: 0 };
  }

  let content = '';
  let currentPara = '';
  let currentParaUnits = 0;
  let prevEndSec = cleaned[0].startSec;
  const anchors: AudioSubtitleAnchor[] = [];
  let lastAnchorTime = -1;
  let lastAnchorOffset = -1;

  for (let i = 0; i < cleaned.length; i++) {
    const seg = cleaned[i];
    const gapSec = i > 0 ? seg.startSec - prevEndSec : 0;
    const prevEndsSentence =
      currentPara.length > 0 && /[。！？.!?…]["'”’」』）)]?$/.test(currentPara);

    const shouldBreakPara =
      currentPara.length > 0 &&
      (gapSec >= 1.35 ||
        (currentParaUnits >= 180 && prevEndsSentence) ||
        currentParaUnits >= 320);

    if (shouldBreakPara) {
      content += (content ? '\n\n' : '') + currentPara;
      currentPara = '';
      currentParaUnits = 0;
    }

    const paraPrefixOffset = content ? content.length + 2 : 0;
    let segOffset: number;
    if (!currentPara) {
      segOffset = paraPrefixOffset;
      currentPara = seg.text;
    } else {
      const merged = joinSegmentText(currentPara, seg.text);
      const addedStartInPara = merged.length - seg.text.length;
      segOffset = paraPrefixOffset + Math.max(0, addedStartInPara);
      currentPara = merged;
    }
    currentParaUnits += estimateDisplayUnits(seg.text);
    prevEndSec = Math.max(seg.endSec, seg.startSec);

    if (
      anchors.length === 0 ||
      (seg.startSec >= lastAnchorTime + 0.45 && segOffset > lastAnchorOffset)
    ) {
      anchors.push({
        charOffset: segOffset,
        timeSec: Math.round(seg.startSec * 100) / 100,
      });
      lastAnchorTime = seg.startSec;
      lastAnchorOffset = segOffset;
    }
  }

  if (currentPara) {
    content += (content ? '\n\n' : '') + currentPara;
  }

  return {
    content: content.trim(),
    subtitleAnchors: anchors,
    cueCount: cleaned.length,
  };
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    parts.push(String.fromCharCode(...sub));
  }
  return btoa(parts.join(''));
}

function isLocalOrLanHttpUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:') return false;
    const h = u.hostname.toLowerCase();
    return (
      h === 'localhost' ||
      h === '127.0.0.1' ||
      h.startsWith('10.') ||
      h.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(h) ||
      h.endsWith('.local')
    );
  } catch {
    return false;
  }
}

async function uploadWebAudioChunk(options: {
  blob: Blob;
  fileName: string;
  mimeType: string;
  config: AsrServiceConfig;
  token: string;
  signal?: AbortSignal;
}): Promise<{
  ok: boolean;
  text: string;
  segments: Array<{ start: number; end: number; text: string }>;
  words: RawTimedWord[];
  error?: string;
}> {
  const { blob, fileName, mimeType, config, token, signal } = options;

  // For local LAN HTTP Whisper servers on Web, send direct FormData fetch (cloud proxy cannot reach LAN)
  if (isLocalOrLanHttpUrl(config.endpoint)) {
    try {
      const form = new FormData();
      form.append('file', blob, fileName);
      if (config.model.trim()) form.append('model', config.model.trim());
      if (config.responseFormat) form.append('response_format', config.responseFormat);
      if (config.language !== 'auto') form.append('language', config.language);
      const headers: Record<string, string> = {};
      if (token) headers.Authorization = `Bearer ${token}`;

      const resp = await fetch(config.endpoint, {
        method: 'POST',
        headers,
        body: form,
        signal,
      });
      const raw = await resp.text();
      if (!resp.ok) {
        return { ok: false, text: '', segments: [], words: [], error: `局域网转写服务返回 HTTP ${resp.status}` };
      }
      try {
        const parsed = JSON.parse(raw) as {
          text?: string;
          segments?: Array<{ start?: number; end?: number; text?: string }>;
          words?: Array<{ start?: number; end?: number; word?: string }>;
        };
        return {
          ok: true,
          text: typeof parsed?.text === 'string' ? parsed.text : '',
          segments: Array.isArray(parsed?.segments)
            ? parsed.segments
                .filter((s) => s && typeof s.text === 'string' && s.text.trim())
                .map((s) => ({
                  start: typeof s.start === 'number' ? s.start : 0,
                  end: typeof s.end === 'number' ? s.end : 0,
                  text: (s.text || '').trim(),
                }))
            : [],
          words: Array.isArray(parsed?.words)
            ? parsed.words
                .filter((w) => w && typeof w.word === 'string' && w.word.trim())
                .map((w) => ({
                  start: typeof w.start === 'number' ? w.start : 0,
                  end: typeof w.end === 'number' ? w.end : 0,
                  word: (w.word || '').trim(),
                }))
            : [],
        };
      } catch {
        return { ok: true, text: raw.trim(), segments: [], words: [] };
      }
    } catch (err) {
      return {
        ok: false,
        text: '',
        segments: [],
        words: [],
        error: err instanceof Error ? err.message : '直连局域网转写服务失败',
      };
    }
  }

  // Public HTTPS endpoints go through server-side /api/transcribe/proxy to avoid browser CORS errors
  const arrayBuf = await blob.arrayBuffer();
  const audioBase64 = arrayBufferToBase64(arrayBuf);
  const resp = await fetch('/api/transcribe/proxy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      endpoint: config.endpoint,
      token,
      model: config.model,
      language: config.language,
      responseFormat: config.responseFormat,
      fileName,
      mimeType,
      audioBase64,
    }),
    signal,
  });
  const data = (await resp.json()) as {
    ok?: boolean;
    text?: string;
    segments?: Array<{ start: number; end: number; text: string }>;
    words?: RawTimedWord[];
    error?: string;
  };
  return {
    ok: Boolean(data?.ok),
    text: typeof data?.text === 'string' ? data.text : '',
    segments: Array.isArray(data?.segments) ? data.segments : [],
    words: Array.isArray(data?.words) ? data.words : [],
    error: data?.error,
  };
}

function encodeMono16kWavFromAudioBuffer(
  audioBuffer: AudioBuffer,
  startSec: number,
  endSec: number
): Blob {
  const srcRate = audioBuffer.sampleRate;
  const targetRate = 16000;
  const startSample = Math.max(0, Math.floor(startSec * srcRate));
  const endSample = Math.min(audioBuffer.length, Math.ceil(endSec * srcRate));
  const srcLen = Math.max(1, endSample - startSample);
  const numChannels = audioBuffer.numberOfChannels;

  const chData: Float32Array[] = [];
  for (let c = 0; c < numChannels; c++) {
    chData.push(audioBuffer.getChannelData(c));
  }

  const outLen = Math.max(1, Math.floor((srcLen * targetRate) / srcRate));
  const dataBytes = outLen * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, targetRate, true);
  view.setUint32(28, targetRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);

  const step = srcRate / targetRate;
  let offset = 44;
  for (let i = 0; i < outLen; i++) {
    const srcPos = startSample + i * step;
    const idx0 = Math.min(endSample - 1, Math.floor(srcPos));
    const idx1 = Math.min(endSample - 1, idx0 + 1);
    const frac = srcPos - idx0;
    let mono = 0;
    for (let c = 0; c < numChannels; c++) {
      const s0 = chData[c][idx0] || 0;
      const s1 = chData[c][idx1] || 0;
      mono += s0 * (1 - frac) + s1 * frac;
    }
    mono /= Math.max(1, numChannels);
    const clamped = Math.max(-1, Math.min(1, mono));
    view.setInt16(offset, clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767), true);
    offset += 2;
  }

  return new Blob([buf], { type: 'audio/wav' });
}

function findWebAudioSilenceSplit(
  audioBuffer: AudioBuffer,
  targetSec: number,
  windowSec = 3.0
): number {
  const sr = audioBuffer.sampleRate;
  const ch0 = audioBuffer.getChannelData(0);
  const startSec = Math.max(0, targetSec - windowSec);
  const endSec = Math.min(audioBuffer.duration, targetSec + windowSec);
  const binSamples = Math.max(1, Math.floor(sr * 0.04)); // 40ms energy bins
  const startIdx = Math.floor(startSec * sr);
  const endIdx = Math.min(ch0.length, Math.floor(endSec * sr));

  let bestSec = targetSec;
  let bestEnergy = Number.POSITIVE_INFINITY;
  for (let pos = startIdx; pos + binSamples <= endIdx; pos += binSamples) {
    let sumSq = 0;
    for (let k = 0; k < binSamples; k += 2) {
      const v = ch0[pos + k];
      sumSq += v * v;
    }
    if (sumSq < bestEnergy) {
      bestEnergy = sumSq;
      bestSec = (pos + binSamples * 0.5) / sr;
    }
  }
  return bestSec;
}

/**
 * Transcribe a selected local audio file (Android SAF or Web File) using the configured
 * OpenAI-compatible transcription service, with automatic silence-aligned chunking for long audio
 * and exact timestamp anchor generation.
 */
export async function transcribeImportedAudio(options: {
  source: AudioImportSource;
  config: AsrServiceConfig;
  tokenOverride?: string;
  onProgress?: (statusText: string) => void;
  signal?: AbortSignal;
}): Promise<TranscribedAudioDocResult> {
  const { source, config, onProgress, signal } = options;
  const endpoint = config.endpoint.trim();
  if (!endpoint || (!endpoint.startsWith('https://') && !endpoint.startsWith('http://'))) {
    throw new Error('请先配置有效的转写服务地址（https:// 或 http://）。');
  }

  const token =
    typeof options.tokenOverride === 'string'
      ? options.tokenOverride.trim()
      : await getStoredAsrToken();

  if (ASR_PRESETS[config.preset]?.requiresToken && !token) {
    throw new Error(`请先填写 ${ASR_PRESETS[config.preset].shortLabel} 的 API Key。`);
  }

  const checkCancelled = () => {
    if (signal?.aborted) {
      throw new Error('已取消音频转写');
    }
  };

  let durationSec = source.durationSec || 0;
  if (durationSec <= 0) {
    onProgress?.('正在读取音频时长…');
    if (source.kind === 'android-saf') {
      durationSec = await probeNativeAudioDuration(source.uri);
    } else {
      durationSec = await probeWebAudioDuration(source.file);
    }
  }
  checkCancelled();

  const wantsVerboseSegments = config.responseFormat === 'verbose_json';
  const maxDirectBytes = 18 * 1024 * 1024;
  const needsChunking =
    durationSec > 0 &&
    ((wantsVerboseSegments && (source.fileSize > maxDirectBytes || durationSec > 1200)) ||
      (!wantsVerboseSegments && (durationSec > 75 || source.fileSize > 15 * 1024 * 1024)));

  const collectedSegments: TranscribedSegment[] = [];

  if (!needsChunking) {
    onProgress?.('正在上传并转写音频…');
    const res =
      source.kind === 'android-saf' && isNativeAudioAvailable()
        ? await transcribeNativeAudio({
            uri: source.uri,
            endpoint,
            token,
            model: config.model,
            language: config.language,
            responseFormat: config.responseFormat,
            fileName: source.fileName,
            mimeType: source.mimeType,
          })
        : source.kind === 'web-file'
          ? await uploadWebAudioChunk({
              blob: source.file,
              fileName: source.fileName,
              mimeType: source.mimeType || 'audio/mpeg',
              config,
              token,
              signal,
            })
          : { ok: false, text: '', segments: [], error: '当前环境不支持读取该音频' };

    checkCancelled();
    if (!res.ok) {
      throw new Error(res.error || '音频转写失败，请检查服务地址、Key 与网络。');
    }

    if (res.words && res.words.length >= 2) {
      collectedSegments.push(...buildSegmentsFromWords(res.words, 0));
    } else if (res.segments.length > 0) {
      for (const seg of res.segments) {
        collectedSegments.push(
          ...splitLongSegment({
            startSec: seg.start,
            endSec: seg.end,
            text: seg.text,
          })
        );
      }
    } else if (res.text.trim()) {
      collectedSegments.push(
        ...splitLongSegment({
          startSec: 0,
          endSec: durationSec || 0,
          text: res.text.trim(),
        })
      );
    }
  } else {
    // Long audio or non-timestamp model: split along natural speech pauses
    const targetChunkSec = wantsVerboseSegments ? 300 : 60;
    const splitPoints: number[] = [0];
    let webDecodedBuffer: AudioBuffer | null = null;

    if (source.kind === 'web-file') {
      onProgress?.('正在解码音频以准备分段转写…');
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) {
        throw new Error('当前浏览器不支持长音频切片，请缩短音频或使用 Android 客户端。');
      }
      const ctx = new AudioCtx();
      try {
        const rawBuf = await source.file.arrayBuffer();
        webDecodedBuffer = await ctx.decodeAudioData(rawBuf);
        if (durationSec <= 0 && webDecodedBuffer.duration > 0) {
          durationSec = webDecodedBuffer.duration;
        }
      } finally {
        void ctx.close().catch(() => {});
      }
    }
    checkCancelled();

    let cursor = targetChunkSec;
    while (cursor < durationSec - 12) {
      checkCancelled();
      let splitSec = cursor;
      if (source.kind === 'android-saf' && isNativeAudioAvailable()) {
        const snap = await findNativeNearestSilence(source.uri, cursor, 3.0);
        if (snap.snapped && snap.snappedSec > splitPoints[splitPoints.length - 1] + 15) {
          splitSec = snap.snappedSec;
        }
      } else if (webDecodedBuffer) {
        const snapSec = findWebAudioSilenceSplit(webDecodedBuffer, cursor, 3.0);
        if (snapSec > splitPoints[splitPoints.length - 1] + 15) {
          splitSec = snapSec;
        }
      }
      splitPoints.push(splitSec);
      cursor = splitSec + targetChunkSec;
    }
    splitPoints.push(durationSec);

    const totalChunks = splitPoints.length - 1;
    for (let idx = 0; idx < totalChunks; idx++) {
      checkCancelled();
      const startSec = splitPoints[idx];
      const endSec = splitPoints[idx + 1];
      onProgress?.(
        `正在转写第 ${idx + 1}/${totalChunks} 段（${formatAudioTime(startSec)} – ${formatAudioTime(endSec)}）…`
      );

      let res: {
        ok: boolean;
        text: string;
        segments: Array<{ start: number; end: number; text: string }>;
        words?: RawTimedWord[];
        error?: string;
      };

      if (source.kind === 'android-saf' && isNativeAudioAvailable()) {
        res = await transcribeNativeAudio({
          uri: source.uri,
          endpoint,
          token,
          model: config.model,
          language: config.language,
          responseFormat: config.responseFormat,
          fileName: `chunk_${idx + 1}.wav`,
          mimeType: 'audio/wav',
          startSec,
          endSec,
        });
      } else if (webDecodedBuffer) {
        const wavBlob = encodeMono16kWavFromAudioBuffer(webDecodedBuffer, startSec, endSec);
        res = await uploadWebAudioChunk({
          blob: wavBlob,
          fileName: `chunk_${idx + 1}.wav`,
          mimeType: 'audio/wav',
          config,
          token,
          signal,
        });
      } else {
        throw new Error('无法切分音频文件');
      }

      checkCancelled();
      if (!res.ok) {
        throw new Error(
          `第 ${idx + 1}/${totalChunks} 段转写失败：${res.error || '请检查网络与服务配置'}`
        );
      }

      if (res.words && res.words.length >= 2) {
        collectedSegments.push(...buildSegmentsFromWords(res.words, startSec));
      } else if (res.segments.length > 0) {
        for (const seg of res.segments) {
          collectedSegments.push(
            ...splitLongSegment({
              startSec: startSec + Math.max(0, seg.start),
              endSec: startSec + Math.max(seg.start, seg.end),
              text: seg.text,
            })
          );
        }
      } else if (res.text.trim()) {
        collectedSegments.push(
          ...splitLongSegment({
            startSec,
            endSec,
            text: res.text.trim(),
          })
        );
      }
    }
  }

  onProgress?.('正在整理排版并生成对齐时间戳…');
  const built = buildTranscribedDocument(collectedSegments);
  if (!built.content) {
    throw new Error('转写结果为空，请确认音频中包含清晰语音。');
  }

  return {
    title: formatTrackShortTitle(source.fileName),
    content: built.content,
    durationSec,
    subtitleAnchors: built.subtitleAnchors,
    cueCount: built.cueCount,
  };
}
