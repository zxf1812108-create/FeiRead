import { Capacitor, registerPlugin } from '@capacitor/core';
import { DocAudioBinding } from './audioAlignment';
import { getWebAudioBlob } from './audioStorage';

export interface NativeAudioPickResult {
  cancelled: boolean;
  ok?: boolean;
  uri?: string;
  fileName?: string;
  mimeType?: string;
  fileSize?: number;
  durationSec?: number;
  error?: string;
}

export interface NativeAudioCheckResult {
  ok: boolean;
  readable: boolean;
  missing?: boolean;
  durationSec?: number;
  fileName?: string;
  error?: string;
}

export interface NativeDefaultAudioFile {
  uri: string;
  fileName: string;
  fileSize?: number;
}

export interface NativeAudioLoadResult {
  ok: boolean;
  durationSec?: number;
  currentTimeSec?: number;
  error?: string;
}

export interface NativeAudioStateResult {
  ok: boolean;
  loaded: boolean;
  isPlaying: boolean;
  currentTimeSec: number;
  durationSec: number;
  rate: number;
  uri?: string;
  error?: string;
}

export interface AudioProgressEvent {
  docId: string | null;
  isPlaying: boolean;
  currentTimeSec: number;
  durationSec: number;
  rate: number;
  ended?: boolean;
  error?: string;
}

export interface NativeAudioFolderPickResult {
  cancelled: boolean;
  ok?: boolean;
  treeUri?: string;
  folderLabel?: string;
  error?: string;
}

export interface NativeRssEpisodeItem {
  guid: string;
  title: string;
  pubDate: string;
  link?: string;
  audioUrl: string;
  mimeType?: string;
  fileSize?: number;
  durationSec?: number;
  episodeNumber?: string;
  transcriptUrl?: string;
  transcriptType?: string;
  description?: string;
}

export interface NativePodcastRssResult {
  ok: boolean;
  feedTitle?: string;
  episodes?: NativeRssEpisodeItem[];
  error?: string;
}

export interface NativeAudioDownloadResult {
  ok: boolean;
  alreadyExisted?: boolean;
  uri?: string;
  fileName?: string;
  fileSize?: number;
  durationSec?: number;
  mimeType?: string;
  error?: string;
}

export interface NativeAudioFolderScanFile {
  uri: string;
  fileName: string;
  relativePath?: string;
  mimeType?: string;
  fileSize?: number;
}

export interface NativeAudioFolderScanResult {
  ok: boolean;
  folderLabel?: string;
  scannedSubfolders?: boolean;
  truncated?: boolean;
  files?: NativeAudioFolderScanFile[];
  error?: string;
}

export interface NativeAudioDurationProbeResult {
  ok: boolean;
  durationSec: number;
}

interface AudioPlayerNativePlugin {
  pickAudioFile(options?: { allowAllTypes?: boolean }): Promise<NativeAudioPickResult>;
  pickAudioFolder(): Promise<NativeAudioFolderPickResult>;
  scanAudioFolder(options: { treeUri: string }): Promise<NativeAudioFolderScanResult>;
  probeAudioDuration(options: { uri: string }): Promise<NativeAudioDurationProbeResult>;
  fetchPodcastRss(options: {
    url: string;
    limit?: number;
    stopBeforeEpochMs?: number;
  }): Promise<NativePodcastRssResult>;
  fetchUrlText(options: { url: string }): Promise<{
    ok: boolean;
    status?: number;
    finalUrl?: string;
    contentType?: string;
    text?: string;
    error?: string;
  }>;
  getNetworkType(): Promise<{
    ok: boolean;
    online: boolean;
    isWifi: boolean;
  }>;
  downloadAudioToDefaultDir(options: {
    url: string;
    fileName: string;
    mimeType?: string;
  }): Promise<NativeAudioDownloadResult>;
  deleteAudioFile(options: { uri: string }): Promise<{ ok: boolean; deleted?: boolean }>;
  downloadAudioToFolder(options: {
    url: string;
    treeUri: string;
    fileName: string;
    mimeType?: string;
  }): Promise<NativeAudioDownloadResult>;
  checkAudioUri(options: { uri: string }): Promise<NativeAudioCheckResult>;
  listDefaultAudioFiles(): Promise<{ ok: boolean; files?: NativeDefaultAudioFile[] }>;
  load(options: { uri: string; startSec?: number; rate?: number }): Promise<NativeAudioLoadResult>;
  play(options?: { seekSec?: number; rate?: number }): Promise<NativeAudioStateResult>;
  pause(): Promise<NativeAudioStateResult>;
  seek(options: { timeSec: number }): Promise<NativeAudioStateResult>;
  setRate(options: { rate: number }): Promise<NativeAudioStateResult>;
  stop(): Promise<{ ok: boolean }>;
  getState(): Promise<NativeAudioStateResult>;
  showSystemVolumeUi(): Promise<{ ok: boolean; volume?: number }>;
  findNearestSilence(options: {
    uri: string;
    targetSec: number;
    windowSec?: number;
  }): Promise<{ ok: boolean; snapped: boolean; snappedSec: number; pauseDurSec?: number }>;
  scanSpeechBoundaries(options: {
    uri: string;
    centerSec: number;
    windowSec?: number;
  }): Promise<{
    ok: boolean;
    windowStartSec: number;
    windowEndSec: number;
    boundaries: Array<{ startSec: number; pauseDurSec: number }>;
  }>;
  transcribeAudio(options: {
    uri: string;
    endpoint: string;
    token?: string;
    model?: string;
    language?: string;
    responseFormat?: string;
    fileName?: string;
    mimeType?: string;
    startSec?: number;
    endSec?: number;
  }): Promise<{
    ok: boolean;
    status?: number;
    text?: string;
    segments?: Array<{ start: number; end: number; text: string }>;
    words?: Array<{ start: number; end: number; word: string }>;
    error?: string;
  }>;
  addListener(
    eventName: 'audioProgress',
    listenerFunc: (event: {
      isPlaying: boolean;
      currentTimeSec: number;
      durationSec: number;
      rate?: number;
      ended?: boolean;
      error?: string;
    }) => void
  ): Promise<{ remove: () => Promise<void> }>;
}

const AudioPlayerNative = registerPlugin<AudioPlayerNativePlugin>('AudioPlayerNative');

export function isNativeAudioAvailable(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('AudioPlayerNative');
  } catch {
    return false;
  }
}

export function probeWebAudioDuration(blob: Blob): Promise<number> {
  return new Promise((resolve) => {
    if (typeof document === 'undefined' || typeof URL === 'undefined') {
      resolve(0);
      return;
    }
    const audio = document.createElement('audio');
    const url = URL.createObjectURL(blob);
    let settled = false;
    const finish = (dur: number) => {
      if (settled) return;
      settled = true;
      audio.onloadedmetadata = null;
      audio.onerror = null;
      audio.src = '';
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(dur) && dur > 0 ? dur : 0);
    };
    const timer = window.setTimeout(() => finish(0), 6000);
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => {
      window.clearTimeout(timer);
      finish(audio.duration);
    };
    audio.onerror = () => {
      window.clearTimeout(timer);
      finish(0);
    };
    audio.src = url;
  });
}

export async function pickNativeAudioFile(allowAllTypes = false): Promise<NativeAudioPickResult> {
  if (!isNativeAudioAvailable()) {
    return { cancelled: true, ok: false, error: '当前环境不支持手机原生文件引用' };
  }
  try {
    return await AudioPlayerNative.pickAudioFile({ allowAllTypes });
  } catch (err) {
    return {
      cancelled: false,
      ok: false,
      error: err instanceof Error ? err.message : '选择音频文件失败',
    };
  }
}

export async function checkNativeAudioUri(uri: string): Promise<NativeAudioCheckResult> {
  if (!isNativeAudioAvailable() || !uri) {
    return { ok: false, readable: false };
  }
  try {
    return await AudioPlayerNative.checkAudioUri({ uri });
  } catch {
    return { ok: false, readable: false };
  }
}

export async function listNativeDefaultAudioFiles(): Promise<NativeDefaultAudioFile[]> {
  if (!isNativeAudioAvailable()) {
    return [];
  }
  try {
    const res = await AudioPlayerNative.listDefaultAudioFiles();
    return res?.ok && Array.isArray(res.files) ? res.files : [];
  } catch {
    return [];
  }
}

export async function pickNativeAudioFolder(): Promise<NativeAudioFolderPickResult> {
  if (!isNativeAudioAvailable()) {
    return { cancelled: true, ok: false, error: '仅在安卓端支持选择本地音频目录' };
  }
  try {
    return await AudioPlayerNative.pickAudioFolder();
  } catch (err) {
    return {
      cancelled: false,
      ok: false,
      error: err instanceof Error ? err.message : '选择音频目录失败',
    };
  }
}

export async function scanNativeAudioFolder(treeUri: string): Promise<NativeAudioFolderScanResult> {
  if (!isNativeAudioAvailable() || !treeUri) {
    return { ok: false, error: '仅在安卓端支持扫描本地音频文件夹' };
  }
  try {
    return await AudioPlayerNative.scanAudioFolder({ treeUri });
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : '扫描音频文件夹失败',
    };
  }
}

export async function probeNativeAudioDuration(uri: string): Promise<number> {
  if (!isNativeAudioAvailable() || !uri) {
    return 0;
  }
  try {
    const res = await AudioPlayerNative.probeAudioDuration({ uri });
    return res?.ok && typeof res.durationSec === 'number' && res.durationSec > 0
      ? res.durationSec
      : 0;
  } catch {
    return 0;
  }
}

export async function findNativeNearestSilence(
  uri: string,
  targetSec: number,
  windowSec = 2.5
): Promise<{ snapped: boolean; snappedSec: number }> {
  const safeTarget = Math.max(0, Number.isFinite(targetSec) ? targetSec : 0);
  if (!isNativeAudioAvailable() || !uri) {
    return { snapped: false, snappedSec: safeTarget };
  }
  try {
    const res = await AudioPlayerNative.findNearestSilence({
      uri,
      targetSec: safeTarget,
      windowSec,
    });
    if (
      res?.ok &&
      res.snapped &&
      typeof res.snappedSec === 'number' &&
      Number.isFinite(res.snappedSec) &&
      res.snappedSec >= 0
    ) {
      return { snapped: true, snappedSec: res.snappedSec };
    }
  } catch {
    // ignore and keep original estimate
  }
  return { snapped: false, snappedSec: safeTarget };
}

export interface SpeechBoundary {
  startSec: number;
  pauseDurSec: number;
}

interface CachedSpeechTrack {
  coveredRanges: Array<[number, number]>;
  boundaries: SpeechBoundary[];
  lastUsedAt: number;
}

const speechBoundaryCache = new Map<string, CachedSpeechTrack>();
const inFlightSpeechScans = new Map<string, Promise<void>>();
const MAX_CACHED_SPEECH_TRACKS = 4;

function pruneSpeechBoundaryCache(): void {
  if (speechBoundaryCache.size <= MAX_CACHED_SPEECH_TRACKS) return;
  let oldestKey: string | null = null;
  let oldestAt = Number.POSITIVE_INFINITY;
  for (const [k, v] of speechBoundaryCache.entries()) {
    if (v.lastUsedAt < oldestAt) {
      oldestAt = v.lastUsedAt;
      oldestKey = k;
    }
  }
  if (oldestKey) {
    speechBoundaryCache.delete(oldestKey);
  }
}

function mergeCoveredRanges(
  existing: Array<[number, number]>,
  nextStart: number,
  nextEnd: number
): Array<[number, number]> {
  if (nextEnd <= nextStart) return existing;
  const nextPair: [number, number] = [nextStart, nextEnd];
  const list: Array<[number, number]> = [...existing, nextPair].sort(
    (a, b) => a[0] - b[0]
  );
  const merged: Array<[number, number]> = [];
  for (const [s, e] of list) {
    const last = merged[merged.length - 1];
    if (!last || s > last[1] + 0.5) {
      merged.push([s, e]);
    } else if (e > last[1]) {
      last[1] = e;
    }
  }
  return merged;
}

function isRangeCovered(
  ranges: Array<[number, number]>,
  reqStart: number,
  reqEnd: number
): boolean {
  for (const [s, e] of ranges) {
    if (s <= reqStart + 0.3 && e >= reqEnd - 0.3) {
      return true;
    }
  }
  return false;
}

function mergeSpeechBoundaries(
  existing: SpeechBoundary[],
  incoming: SpeechBoundary[]
): SpeechBoundary[] {
  if (incoming.length === 0) return existing;
  const combined = [...existing, ...incoming]
    .filter(
      (b) =>
        Number.isFinite(b.startSec) &&
        b.startSec >= 0 &&
        Number.isFinite(b.pauseDurSec) &&
        b.pauseDurSec > 0
    )
    .sort((a, b) => a.startSec - b.startSec);

  const deduped: SpeechBoundary[] = [];
  for (const item of combined) {
    const prev = deduped[deduped.length - 1];
    if (!prev || item.startSec - prev.startSec >= 0.75) {
      deduped.push({ startSec: item.startSec, pauseDurSec: item.pauseDurSec });
    } else if (item.pauseDurSec > prev.pauseDurSec) {
      prev.startSec = item.startSec;
      prev.pauseDurSec = item.pauseDurSec;
    }
  }
  return deduped;
}

function extractSpeechBoundariesFromWebAudioBuffer(buffer: AudioBuffer): SpeechBoundary[] {
  const sampleRate = buffer.sampleRate || 44100;
  const totalSamples = buffer.length;
  if (totalSamples <= 0 || sampleRate <= 0) return [];

  const binSamples = Math.max(1, Math.round(sampleRate * 0.02));
  const numBins = Math.floor(totalSamples / binSamples);
  if (numBins < 50) return [];

  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;
  const stride = sampleRate >= 32000 ? 4 : 2;
  const rms = new Float64Array(numBins);
  const validList: number[] = [];

  for (let b = 0; b < numBins; b++) {
    const start = b * binSamples;
    const end = Math.min(totalSamples, start + binSamples);
    let sumSq = 0;
    let cnt = 0;
    for (let i = start; i < end; i += stride) {
      const s = ch1 ? (ch0[i] + ch1[i]) * 0.5 : ch0[i];
      sumSq += s * s;
      cnt++;
    }
    const v = cnt > 0 ? Math.sqrt(sumSq / cnt) : 0;
    rms[b] = v;
    validList.push(v);
  }

  validList.sort((a, b) => a - b);
  const noiseFloor = validList[Math.floor(validList.length * 0.1)] || 0;
  const speechLevel = validList[Math.floor(validList.length * 0.8)] || 0;
  if (speechLevel < 0.004 || speechLevel < noiseFloor * 1.55) {
    return [];
  }

  const smooth = new Float64Array(numBins);
  for (let b = 0; b < numBins; b++) {
    let sum = 0;
    let cnt = 0;
    for (let d = -1; d <= 1; d++) {
      const idx = b + d;
      if (idx >= 0 && idx < numBins) {
        sum += rms[idx];
        cnt++;
      }
    }
    smooth[b] = cnt > 0 ? sum / cnt : 0;
  }

  const range = speechLevel - noiseFloor;
  const silenceThresh = noiseFloor + range * 0.17;
  const bridgeSpikeThresh = noiseFloor + range * 0.28;
  const activeSpeechThresh = noiseFloor + range * 0.30;
  const minPauseBins = 11; // >= 220ms

  const isQuiet = new Uint8Array(numBins);
  for (let b = 0; b < numBins; b++) {
    if (smooth[b] <= silenceThresh) isQuiet[b] = 1;
  }
  for (let b = 1; b < numBins - 1; b++) {
    if (!isQuiet[b] && isQuiet[b - 1] && isQuiet[b + 1] && smooth[b] <= bridgeSpikeThresh) {
      isQuiet[b] = 1;
    }
  }

  const boundaries: SpeechBoundary[] = [];
  let b = 0;
  while (b < numBins) {
    if (isQuiet[b]) {
      const runStart = b;
      while (b < numBins && isQuiet[b]) b++;
      const runEnd = b - 1;
      const runLen = runEnd - runStart + 1;
      if (runLen >= minPauseBins && runEnd < numBins - 4) {
        let hasSpeechAfter = false;
        const lookLimit = Math.min(numBins, runEnd + 36);
        for (let k = runEnd + 1; k < lookLimit; k++) {
          if (smooth[k] >= activeSpeechThresh) {
            hasSpeechAfter = true;
            break;
          }
        }
        if (hasSpeechAfter) {
          const pauseDurSec = runLen * 0.02;
          const runStartSec = runStart * 0.02;
          const runEndSec = (runEnd + 1) * 0.02;
          const landingSec = Math.max(runStartSec, runEndSec - 0.08);
          const prev = boundaries[boundaries.length - 1];
          if (prev && landingSec - prev.startSec < 0.75) {
            if (pauseDurSec > prev.pauseDurSec) {
              prev.startSec = landingSec;
              prev.pauseDurSec = pauseDurSec;
            }
          } else {
            boundaries.push({ startSec: landingSec, pauseDurSec });
          }
        }
      }
    } else {
      b++;
    }
  }
  return boundaries;
}

function computeAdaptiveStrongPauseSec(
  boundaries: SpeechBoundary[],
  centerSec: number
): number {
  const localDurs: number[] = [];
  for (let i = 0; i < boundaries.length; i++) {
    const b = boundaries[i];
    if (Math.abs(b.startSec - centerSec) <= 26.0) {
      localDurs.push(b.pauseDurSec);
    }
  }
  const source =
    localDurs.length >= 4 ? localDurs : boundaries.map((b) => b.pauseDurSec);
  if (source.length < 4) {
    return 0.48;
  }
  source.sort((a, b) => a - b);
  const p70 = source[Math.min(source.length - 1, Math.floor(source.length * 0.7))];
  return Math.max(0.44, Math.min(0.75, p70));
}

interface AnnotatedBoundary extends SpeechBoundary {
  suppressedByStrongerNeighbor: boolean;
}

/**
 * Suppress weaker mid-sentence pauses (e.g., comma/hesitation pauses) that sit within ~1.85s
 * of a substantially stronger true sentence pause, preventing fragmented half-sentence landings.
 */
function annotateLocalBoundaries(
  boundaries: SpeechBoundary[],
  centerSec: number,
  adaptiveStrongSec: number
): AnnotatedBoundary[] {
  const local: AnnotatedBoundary[] = [];
  for (let i = 0; i < boundaries.length; i++) {
    const b = boundaries[i];
    if (Math.abs(b.startSec - centerSec) <= 24.0) {
      local.push({
        startSec: b.startSec,
        pauseDurSec: b.pauseDurSec,
        suppressedByStrongerNeighbor: false,
      });
    }
  }

  for (let i = 0; i < local.length; i++) {
    const cur = local[i];
    for (let j = 0; j < local.length; j++) {
      if (i === j) continue;
      const other = local[j];
      const gap = Math.abs(other.startSec - cur.startSec);
      if (gap > 1.85) continue;
      if (
        other.pauseDurSec >= cur.pauseDurSec * 1.38 &&
        other.pauseDurSec >= adaptiveStrongSec * 0.9
      ) {
        cur.suppressedByStrongerNeighbor = true;
        break;
      }
    }
  }

  return local;
}

function pickSentenceStepFromBoundaries(
  boundaries: SpeechBoundary[],
  baseSec: number,
  direction: -1 | 1,
  isBurst: boolean,
  trackDurationSec: number,
  typicalSentenceSec?: number
): { found: boolean; targetSec: number } {
  const safeDur = Math.max(0, Number.isFinite(trackDurationSec) ? trackDurationSec : 0);
  const safeBase = Math.max(0, Number.isFinite(baseSec) ? baseSec : 0);
  const typical =
    typeof typicalSentenceSec === 'number' && Number.isFinite(typicalSentenceSec)
      ? Math.max(2.6, Math.min(8.5, typicalSentenceSec))
      : 4.2;

  const adaptiveStrongSec = computeAdaptiveStrongPauseSec(boundaries, safeBase);
  const veryStrongSec = Math.max(0.82, adaptiveStrongSec * 1.45);
  const local = annotateLocalBoundaries(boundaries, safeBase, adaptiveStrongSec);

  const maxSearchSec = Math.max(14.0, Math.min(20.0, typical * 2.8));
  const primaryMaxSec = Math.max(10.5, Math.min(maxSearchSec, typical * 2.1));

  const minStep =
    direction === -1
      ? isBurst
        ? Math.max(1.55, Math.min(2.1, typical * 0.42))
        : Math.max(2.0, Math.min(2.6, typical * 0.52))
      : isBurst
        ? Math.max(1.55, Math.min(2.1, typical * 0.42))
        : Math.max(1.85, Math.min(2.4, typical * 0.48));

  const veryStrongMinStep =
    direction === -1 ? (isBurst ? 1.05 : 1.35) : isBurst ? 1.05 : 1.15;

  // Gather candidates ordered from nearest to farthest in the requested direction
  const directional: Array<AnnotatedBoundary & { dist: number }> = [];
  if (direction === -1) {
    for (let i = local.length - 1; i >= 0; i--) {
      const b = local[i];
      const dist = safeBase - b.startSec;
      if (dist < veryStrongMinStep) continue;
      if (dist > maxSearchSec) break;
      directional.push({ ...b, dist });
    }
  } else {
    const maxAllowedStart =
      safeDur > 0 ? Math.max(0, safeDur - 0.5) : Number.POSITIVE_INFINITY;
    for (let i = 0; i < local.length; i++) {
      const b = local[i];
      if (b.startSec > maxAllowedStart) break;
      const dist = b.startSec - safeBase;
      if (dist < veryStrongMinStep) continue;
      if (dist > maxSearchSec) break;
      directional.push({ ...b, dist });
    }
  }

  // Pass 1: True sentence breaks (unsuppressed & >= adaptiveStrongSec)
  const strongCands = directional.filter(
    (c) =>
      !c.suppressedByStrongerNeighbor &&
      ((c.pauseDurSec >= veryStrongSec && c.dist >= veryStrongMinStep) ||
        (c.pauseDurSec >= adaptiveStrongSec && c.dist >= minStep))
  );

  if (strongCands.length > 0) {
    const first = strongCands[0];
    // If the first strong pause is still quite close (< ~72% typical sentence length),
    // check just a little further (+2.2s) for a markedly stronger real sentence break.
    const shortUpgradeThreshold = Math.max(3.2, typical * 0.72);
    if (first.dist < shortUpgradeThreshold) {
      let upgraded = first;
      const upgradeCeiling = Math.min(primaryMaxSec, Math.max(7.5, typical * 1.45));
      for (let i = 1; i < strongCands.length; i++) {
        const alt = strongCands[i];
        if (alt.dist - first.dist > 2.2 || alt.dist > upgradeCeiling) break;
        if (
          alt.pauseDurSec >= upgraded.pauseDurSec * 1.45 &&
          alt.pauseDurSec >= adaptiveStrongSec * 1.25
        ) {
          upgraded = alt;
        }
      }
      return { found: true, targetSec: Math.max(0, upgraded.startSec) };
    }
    return { found: true, targetSec: Math.max(0, first.startSec) };
  }

  // Pass 2: Relaxed strong pauses (for brisk stretches with slightly shorter pauses)
  const relaxedThresh = Math.max(0.32, adaptiveStrongSec * 0.72);
  const relaxedCands = directional.filter(
    (c) =>
      !c.suppressedByStrongerNeighbor &&
      c.pauseDurSec >= relaxedThresh &&
      c.dist >= minStep
  );
  if (relaxedCands.length > 0) {
    const inPreferred = relaxedCands.filter(
      (c) => c.dist <= Math.max(9.0, typical * 1.8)
    );
    const pool = inPreferred.length > 0 ? inPreferred : relaxedCands;
    let best = pool[0];
    let bestScore = -Infinity;
    for (const c of pool) {
      // Favor clearly longer pauses near the natural sentence duration rather than tiny fragments
      const pauseScore = c.pauseDurSec * 3.2;
      const distPenalty = Math.abs(c.dist - typical * 0.95) * 0.18;
      const score = pauseScore - distPenalty;
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    return { found: true, targetSec: Math.max(0, best.startSec) };
  }

  // Pass 3: Longest remaining pause >= 0.24s beyond minStep (when speaker spoke long without full stops)
  const fallbackCands = directional.filter(
    (c) => c.pauseDurSec >= 0.24 && c.dist >= minStep
  );
  if (fallbackCands.length > 0) {
    let best = fallbackCands[0];
    for (const c of fallbackCands) {
      if (c.pauseDurSec > best.pauseDurSec + 0.04) {
        best = c;
      }
    }
    return { found: true, targetSec: Math.max(0, best.startSec) };
  }

  // Inside the very first sentence of the track: jump cleanly to track start
  if (direction === -1 && safeBase > 0.8 && safeBase <= 14.0 && boundaries.length > 0) {
    return { found: true, targetSec: 0 };
  }

  return { found: false, targetSec: safeBase };
}

/**
 * Step backward (-1) or forward (+1) by one real spoken sentence using actual audio waveform
 * speech-pause detection (Android native MediaCodec / Web AudioContext) with rolling window caching.
 */
export async function stepAudioSentenceBySpeechPause(options: {
  sourceKey: string;
  sourceType: 'android-saf' | 'web-idb';
  uri?: string;
  webBlob?: Blob | null;
  localSec: number;
  trackDurationSec: number;
  direction: -1 | 1;
  isBurst: boolean;
  typicalSentenceSec?: number;
}): Promise<{ found: boolean; targetLocalSec: number }> {
  const {
    sourceKey,
    sourceType,
    uri,
    webBlob,
    localSec,
    trackDurationSec,
    direction,
    isBurst,
    typicalSentenceSec,
  } = options;
  const safeLocal = Math.max(0, Number.isFinite(localSec) ? localSec : 0);
  const safeDur = Math.max(0, Number.isFinite(trackDurationSec) ? trackDurationSec : 0);

  let entry = speechBoundaryCache.get(sourceKey);
  const reqStart = direction === -1 ? Math.max(0, safeLocal - 18.0) : Math.max(0, safeLocal - 6.0);
  const reqEnd =
    direction === 1
      ? safeDur > 0
        ? Math.min(safeDur, safeLocal + 18.0)
        : safeLocal + 18.0
      : safeDur > 0
        ? Math.min(safeDur, safeLocal + 6.0)
        : safeLocal + 6.0;

  const needsScan = !entry || !isRangeCovered(entry.coveredRanges, reqStart, reqEnd);

  if (needsScan) {
    if (sourceType === 'android-saf' && uri && isNativeAudioAvailable()) {
      const scanKey = `${sourceKey}@${Math.round(safeLocal / 10)}`;
      let scanPromise = inFlightSpeechScans.get(scanKey);
      if (!scanPromise) {
        scanPromise = (async () => {
          try {
            const res = await AudioPlayerNative.scanSpeechBoundaries({
              uri,
              centerSec: safeLocal,
              windowSec: 26,
            });
            if (res?.ok && Array.isArray(res.boundaries)) {
              const cur = speechBoundaryCache.get(sourceKey) || {
                coveredRanges: [],
                boundaries: [],
                lastUsedAt: Date.now(),
              };
              cur.coveredRanges = mergeCoveredRanges(
                cur.coveredRanges,
                Math.max(0, res.windowStartSec ?? Math.max(0, safeLocal - 26)),
                Math.max(res.windowEndSec ?? safeLocal + 26, safeLocal)
              );
              cur.boundaries = mergeSpeechBoundaries(cur.boundaries, res.boundaries);
              cur.lastUsedAt = Date.now();
              speechBoundaryCache.set(sourceKey, cur);
              pruneSpeechBoundaryCache();
            }
          } catch {
            // Degrade gracefully to offline text-ratio stepping
          } finally {
            inFlightSpeechScans.delete(scanKey);
          }
        })();
        inFlightSpeechScans.set(scanKey, scanPromise);
      }
      await scanPromise;
    } else if (sourceType === 'web-idb' && webBlob && typeof window !== 'undefined') {
      // Only decode reasonable-size blobs (< 80MB) to keep browser memory safe
      if (webBlob.size > 0 && webBlob.size <= 80 * 1024 * 1024) {
        const scanKey = `${sourceKey}@web`;
        let scanPromise = inFlightSpeechScans.get(scanKey);
        if (!scanPromise) {
          scanPromise = (async () => {
            let ctx: AudioContext | null = null;
            try {
              const AudioCtx =
                window.AudioContext ||
                (window as unknown as { webkitAudioContext?: typeof AudioContext })
                  .webkitAudioContext;
              if (!AudioCtx) return;
              ctx = new AudioCtx();
              const arrayBuf = await webBlob.arrayBuffer();
              const decoded = await ctx.decodeAudioData(arrayBuf);
              const extracted = extractSpeechBoundariesFromWebAudioBuffer(decoded);
              const totalDur = decoded.duration || safeDur || 0;
              speechBoundaryCache.set(sourceKey, {
                coveredRanges: [[0, Math.max(totalDur, safeLocal + 30)]],
                boundaries: extracted,
                lastUsedAt: Date.now(),
              });
              pruneSpeechBoundaryCache();
            } catch {
              // Ignore Web decode errors and fall back to text-ratio stepping
            } finally {
              if (ctx) {
                void ctx.close().catch(() => {});
              }
              inFlightSpeechScans.delete(scanKey);
            }
          })();
          inFlightSpeechScans.set(scanKey, scanPromise);
        }
        await scanPromise;
      }
    }
    entry = speechBoundaryCache.get(sourceKey);
  }

  if (!entry || entry.boundaries.length === 0) {
    return { found: false, targetLocalSec: safeLocal };
  }

  entry.lastUsedAt = Date.now();
  const picked = pickSentenceStepFromBoundaries(
    entry.boundaries,
    safeLocal,
    direction,
    isBurst,
    safeDur,
    typicalSentenceSec
  );
  return { found: picked.found, targetLocalSec: picked.targetSec };
}

export interface NativeAudioTranscribeResult {
  ok: boolean;
  status?: number;
  text: string;
  segments: Array<{ start: number; end: number; text: string }>;
  words?: Array<{ start: number; end: number; word: string }>;
  error?: string;
}

export async function transcribeNativeAudio(options: {
  uri: string;
  endpoint: string;
  token?: string;
  model?: string;
  language?: string;
  responseFormat?: string;
  fileName?: string;
  mimeType?: string;
  startSec?: number;
  endSec?: number;
}): Promise<NativeAudioTranscribeResult> {
  if (!isNativeAudioAvailable() || !options.uri) {
    return { ok: false, text: '', segments: [], words: [], error: '当前环境不支持原生音频转写' };
  }
  try {
    const res = await AudioPlayerNative.transcribeAudio(options);
    return {
      ok: Boolean(res?.ok),
      status: res?.status,
      text: typeof res?.text === 'string' ? res.text : '',
      segments: Array.isArray(res?.segments) ? res.segments : [],
      words: Array.isArray(res?.words) ? res.words : [],
      error: res?.error,
    };
  } catch (err) {
    return {
      ok: false,
      text: '',
      segments: [],
      words: [],
      error: err instanceof Error ? err.message : '原生音频转写失败',
    };
  }
}

export async function fetchNativePodcastRss(
  url: string,
  limit = 250,
  stopBeforeEpochMs = 0
): Promise<NativePodcastRssResult> {
  if (!isNativeAudioAvailable()) {
    return { ok: false, error: '仅在安卓端支持原生拉取播客' };
  }
  try {
    return await AudioPlayerNative.fetchPodcastRss({
      url,
      limit,
      stopBeforeEpochMs: stopBeforeEpochMs > 0 ? stopBeforeEpochMs : 0,
    });
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : '拉取播客更新失败',
    };
  }
}

export interface NativeUrlTextResult {
  ok: boolean;
  status?: number;
  finalUrl?: string;
  contentType?: string;
  text: string;
  error?: string;
}

export async function fetchNativeUrlText(url: string): Promise<NativeUrlTextResult> {
  if (!isNativeAudioAvailable()) {
    return { ok: false, text: '', error: '当前环境不支持原生网页抓取' };
  }
  try {
    const res = await AudioPlayerNative.fetchUrlText({ url });
    return {
      ok: Boolean(res?.ok),
      status: res?.status,
      finalUrl: res?.finalUrl,
      contentType: res?.contentType,
      text: typeof res?.text === 'string' ? res.text : '',
      error: res?.error,
    };
  } catch (err) {
    return {
      ok: false,
      text: '',
      error: err instanceof Error ? err.message : '拉取网页失败',
    };
  }
}

export async function getDeviceNetworkStatus(): Promise<{ online: boolean; isWifi: boolean }> {
  if (isNativeAudioAvailable()) {
    try {
      const res = await AudioPlayerNative.getNetworkType();
      if (res?.ok) {
        return {
          online: res.online !== false,
          isWifi: res.isWifi !== false,
        };
      }
    } catch {
      // fall through
    }
  }
  const online = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
  let isWifi = true;
  if (typeof navigator !== 'undefined') {
    const conn = (navigator as Navigator & {
      connection?: { type?: string; saveData?: boolean };
    }).connection;
    if (conn) {
      if (conn.type === 'cellular') isWifi = false;
      else if (conn.saveData) isWifi = false;
    }
  }
  return { online, isWifi };
}

export async function downloadNativeAudioToDefaultDir(options: {
  url: string;
  fileName: string;
  mimeType?: string;
}): Promise<NativeAudioDownloadResult> {
  if (!isNativeAudioAvailable()) {
    return { ok: false, error: '仅在安卓端支持下载播客音频' };
  }
  try {
    return await AudioPlayerNative.downloadAudioToDefaultDir(options);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : '下载音频失败',
    };
  }
}

export async function deleteNativeAudioFile(uri: string): Promise<boolean> {
  if (!isNativeAudioAvailable() || !uri) {
    return false;
  }
  try {
    const res = await AudioPlayerNative.deleteAudioFile({ uri });
    return Boolean(res?.ok && res?.deleted);
  } catch {
    return false;
  }
}

export async function downloadNativeAudioToFolder(options: {
  url: string;
  treeUri: string;
  fileName: string;
  mimeType?: string;
}): Promise<NativeAudioDownloadResult> {
  if (!isNativeAudioAvailable()) {
    return { ok: false, error: '仅在安卓端支持下载播客音频' };
  }
  try {
    return await AudioPlayerNative.downloadAudioToFolder(options);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : '下载音频失败',
    };
  }
}

type AudioEventListener = (event: AudioProgressEvent) => void;

class UnifiedAudioPlayerController {
  private listeners = new Set<AudioEventListener>();
  private loadedDocId: string | null = null;
  private loadedSourceKey: string | null = null;
  private currentTimeSec = 0;
  private durationSec = 0;
  private isPlaying = false;
  private rate = 1.0;
  private webVolume = 1.0;

  // Web fallback state
  private webAudio: HTMLAudioElement | null = null;
  private webObjectUrl: string | null = null;
  private webTickTimer: number | null = null;

  // Native event & fallback poll state
  private nativeListenerBound = false;
  private nativeListenerPromise: Promise<void> | null = null;
  private lastNativeProgressAt = 0;
  private nativePollTimer: number | null = null;
  private nativePollInFlight = false;
  private lifecycleListenersBound = false;

  private ensureLifecycleListeners(): void {
    if (this.lifecycleListenersBound || typeof document === 'undefined' || typeof window === 'undefined') {
      return;
    }
    this.lifecycleListenersBound = true;
    const pauseImmediatelyIfHidden = () => {
      if (this.isPlaying || (this.webAudio && !this.webAudio.paused)) {
        // Pause Web audio synchronously before browser suspends timers
        if (this.webAudio && !this.webAudio.paused) {
          try {
            this.webAudio.pause();
          } catch {
            // ignore
          }
        }
        void this.pause();
      }
    };
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        pauseImmediatelyIfHidden();
      }
    });
    window.addEventListener('pagehide', pauseImmediatelyIfHidden);
  }

  private emit(extra?: { ended?: boolean; error?: string }): void {
    const payload: AudioProgressEvent = {
      docId: this.loadedDocId,
      isPlaying: this.isPlaying,
      currentTimeSec: this.currentTimeSec,
      durationSec: this.durationSec,
      rate: this.rate,
      ended: extra?.ended,
      error: extra?.error,
    };
    for (const fn of this.listeners) {
      try {
        fn(payload);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  private async ensureNativeListener(): Promise<void> {
    if (this.nativeListenerBound || !isNativeAudioAvailable()) return;
    if (this.nativeListenerPromise) {
      await this.nativeListenerPromise;
      return;
    }
    this.nativeListenerPromise = AudioPlayerNative.addListener('audioProgress', (ev) => {
      this.lastNativeProgressAt = Date.now();
      if (typeof ev.currentTimeSec === 'number' && Number.isFinite(ev.currentTimeSec)) {
        this.currentTimeSec = Math.max(0, ev.currentTimeSec);
      }
      if (typeof ev.durationSec === 'number' && Number.isFinite(ev.durationSec) && ev.durationSec > 0) {
        this.durationSec = ev.durationSec;
      }
      if (typeof ev.rate === 'number' && Number.isFinite(ev.rate) && ev.rate > 0) {
        this.rate = ev.rate;
      }
      this.isPlaying = Boolean(ev.isPlaying);
      if (!this.isPlaying || ev.ended || ev.error) {
        this.stopNativeFallbackPoll();
      }
      this.emit({ ended: ev.ended, error: ev.error });
    })
      .then(() => {
        this.nativeListenerBound = true;
      })
      .catch(() => {
        // Fall back to JS polling via getState() if event registration fails
      })
      .finally(() => {
        this.nativeListenerPromise = null;
      });
    await this.nativeListenerPromise;
  }

  private startNativeFallbackPoll(): void {
    if (this.nativePollTimer !== null || !isNativeAudioAvailable()) return;
    this.nativePollTimer = window.setInterval(() => {
      if (!this.isPlaying || !this.loadedSourceKey?.startsWith('saf:')) {
        this.stopNativeFallbackPoll();
        return;
      }
      // If native audioProgress events are arriving normally, avoid redundant bridge calls
      if (Date.now() - this.lastNativeProgressAt < 500) {
        return;
      }
      if (this.nativePollInFlight) return;
      this.nativePollInFlight = true;
      void AudioPlayerNative.getState()
        .then((res) => {
          if (!res || !res.ok) return;
          if (typeof res.currentTimeSec === 'number' && Number.isFinite(res.currentTimeSec)) {
            this.currentTimeSec = Math.max(0, res.currentTimeSec);
          }
          if (typeof res.durationSec === 'number' && Number.isFinite(res.durationSec) && res.durationSec > 0) {
            this.durationSec = res.durationSec;
          }
          if (typeof res.rate === 'number' && Number.isFinite(res.rate) && res.rate > 0) {
            this.rate = res.rate;
          }
          this.isPlaying = Boolean(res.isPlaying);
          const reachedEnd =
            !this.isPlaying && this.durationSec > 0 && this.currentTimeSec >= this.durationSec - 0.5;
          if (!this.isPlaying) {
            this.stopNativeFallbackPoll();
          }
          this.emit(reachedEnd ? { ended: true } : undefined);
        })
        .catch(() => {
          // ignore transient poll error
        })
        .finally(() => {
          this.nativePollInFlight = false;
        });
    }, 350);
  }

  private stopNativeFallbackPoll(): void {
    if (this.nativePollTimer !== null) {
      window.clearInterval(this.nativePollTimer);
      this.nativePollTimer = null;
    }
    this.nativePollInFlight = false;
  }

  private clearWebAudio(): void {
    if (this.webTickTimer !== null) {
      window.clearInterval(this.webTickTimer);
      this.webTickTimer = null;
    }
    if (this.webAudio) {
      this.webAudio.pause();
      this.webAudio.onloadedmetadata = null;
      this.webAudio.onplay = null;
      this.webAudio.onpause = null;
      this.webAudio.onended = null;
      this.webAudio.onerror = null;
      this.webAudio.src = '';
      this.webAudio = null;
    }
    if (this.webObjectUrl) {
      URL.revokeObjectURL(this.webObjectUrl);
      this.webObjectUrl = null;
    }
  }

  private startWebTick(): void {
    if (this.webTickTimer !== null) return;
    this.webTickTimer = window.setInterval(() => {
      const el = this.webAudio;
      if (!el) return;
      this.currentTimeSec = Number.isFinite(el.currentTime) ? el.currentTime : this.currentTimeSec;
      if (Number.isFinite(el.duration) && el.duration > 0) {
        this.durationSec = el.duration;
      }
      this.isPlaying = !el.paused && !el.ended;
      this.emit();
    }, 320);
  }

  private stopWebTick(): void {
    if (this.webTickTimer !== null) {
      window.clearInterval(this.webTickTimer);
      this.webTickTimer = null;
    }
  }

  subscribe(listener: AudioEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): AudioProgressEvent {
    return {
      docId: this.loadedDocId,
      isPlaying: this.isPlaying,
      currentTimeSec: this.currentTimeSec,
      durationSec: this.durationSec,
      rate: this.rate,
    };
  }

  isLoadedForDoc(docId: string): boolean {
    return this.loadedDocId === docId && this.loadedSourceKey !== null;
  }

  getLoadedSourceKey(): string | null {
    return this.loadedSourceKey;
  }

  async loadTrack(options: {
    docId: string;
    sourceType: 'android-saf' | 'web-idb';
    uri?: string;
    webBlobKey?: string;
    boundAt: number;
    fallbackDurationSec?: number;
    startSec?: number;
    rate?: number;
  }): Promise<{ ok: boolean; durationSec: number; error?: string }> {
    const rate = options.rate || 1.0;
    const safeStart = Math.max(0, Number.isFinite(options.startSec) ? options.startSec! : 0);
    const fallbackDur = options.fallbackDurationSec || 0;

    // Native Android SAF URI path
    if (options.sourceType === 'android-saf' && isNativeAudioAvailable()) {
      if (!options.uri) {
        return { ok: false, durationSec: 0, error: '未找到绑定的音频文件路径，请重新选择' };
      }
      await this.ensureNativeListener();
      this.clearWebAudio();
      const sourceKey = `saf:${options.uri}`;
      if (this.loadedDocId === options.docId && this.loadedSourceKey === sourceKey) {
        await this.seek(safeStart);
        await this.setRate(rate);
        return { ok: true, durationSec: this.durationSec || fallbackDur };
      }
      const res = await AudioPlayerNative.load({
        uri: options.uri,
        startSec: safeStart,
        rate,
      });
      if (!res.ok) {
        this.loadedDocId = null;
        this.loadedSourceKey = null;
        return {
          ok: false,
          durationSec: 0,
          error: res.error || '无法读取原音频文件，可能已被移动或删除，请重新绑定',
        };
      }
      this.loadedDocId = options.docId;
      this.loadedSourceKey = sourceKey;
      this.durationSec =
        typeof res.durationSec === 'number' && res.durationSec > 0 ? res.durationSec : fallbackDur;
      this.currentTimeSec =
        typeof res.currentTimeSec === 'number' ? res.currentTimeSec : safeStart;
      this.rate = rate;
      this.isPlaying = false;
      this.emit();
      return { ok: true, durationSec: this.durationSec };
    }

    // Web / Browser IndexedDB Blob fallback
    const blobKey = options.webBlobKey || options.docId;
    const sourceKey = `web:${blobKey}:${options.boundAt}`;
    if (
      this.loadedDocId === options.docId &&
      this.loadedSourceKey === sourceKey &&
      this.webAudio
    ) {
      await this.seek(safeStart);
      await this.setRate(rate);
      return { ok: true, durationSec: this.durationSec || fallbackDur };
    }

    const blob = await getWebAudioBlob(blobKey);
    if (!blob) {
      return {
        ok: false,
        durationSec: 0,
        error: '本地音频文件不可用，请重新选择并绑定音频文件',
      };
    }

    this.clearWebAudio();
    const url = URL.createObjectURL(blob);
    const audio = new Audio();
    audio.preload = 'auto';
    audio.src = url;
    audio.playbackRate = rate;
    audio.volume = this.webVolume;

    const loadedDur = await new Promise<number | null>((resolve) => {
      let done = false;
      const finish = (val: number | null) => {
        if (done) return;
        done = true;
        audio.onloadedmetadata = null;
        audio.onerror = null;
        resolve(val);
      };
      const timer = window.setTimeout(() => finish(fallbackDur), 8000);
      audio.onloadedmetadata = () => {
        window.clearTimeout(timer);
        finish(Number.isFinite(audio.duration) ? audio.duration : fallbackDur);
      };
      audio.onerror = () => {
        window.clearTimeout(timer);
        finish(null);
      };
    });

    if (loadedDur === null) {
      URL.revokeObjectURL(url);
      return { ok: false, durationSec: 0, error: '当前浏览器无法解码该音频格式' };
    }

    this.webAudio = audio;
    this.webObjectUrl = url;
    this.loadedDocId = options.docId;
    this.loadedSourceKey = sourceKey;
    this.durationSec = loadedDur > 0 ? loadedDur : fallbackDur;
    this.rate = rate;
    this.isPlaying = false;

    const clampedStart =
      this.durationSec > 0
        ? Math.min(Math.max(0, safeStart), Math.max(0, this.durationSec - 0.5))
        : safeStart;
    try {
      audio.currentTime = clampedStart;
      this.currentTimeSec = clampedStart;
    } catch {
      this.currentTimeSec = 0;
    }

    audio.onplay = () => {
      this.isPlaying = true;
      this.startWebTick();
      this.emit();
    };
    audio.onpause = () => {
      this.isPlaying = false;
      this.stopWebTick();
      this.currentTimeSec = Number.isFinite(audio.currentTime)
        ? audio.currentTime
        : this.currentTimeSec;
      this.emit();
    };
    audio.onended = () => {
      this.isPlaying = false;
      this.stopWebTick();
      this.currentTimeSec = this.durationSec;
      this.emit({ ended: true });
    };
    audio.onerror = () => {
      this.isPlaying = false;
      this.stopWebTick();
      this.emit({ error: '音频播放出现错误' });
    };

    this.emit();
    return { ok: true, durationSec: this.durationSec };
  }

  async loadBinding(
    binding: DocAudioBinding,
    startSec = 0
  ): Promise<{ ok: boolean; durationSec: number; error?: string }> {
    return this.loadTrack({
      docId: binding.docId,
      sourceType: binding.sourceType,
      uri: binding.uri,
      webBlobKey: binding.docId,
      boundAt: binding.boundAt,
      fallbackDurationSec: binding.durationSec,
      startSec,
      rate: binding.playbackRate || 1.0,
    });
  }

  async play(seekSec?: number, rate?: number): Promise<{ ok: boolean; error?: string }> {
    this.ensureLifecycleListeners();
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return { ok: false, error: '屏幕已关闭或页面不可见' };
    }
    if (isNativeAudioAvailable() && this.loadedSourceKey?.startsWith('saf:')) {
      await this.ensureNativeListener();
      const res = await AudioPlayerNative.play({
        ...(typeof seekSec === 'number' && Number.isFinite(seekSec) ? { seekSec } : {}),
        ...(typeof rate === 'number' && Number.isFinite(rate) ? { rate } : {}),
      });
      if (!res.ok) {
        return { ok: false, error: res.error || '音频播放失败' };
      }
      this.isPlaying = res.isPlaying;
      this.currentTimeSec = res.currentTimeSec;
      if (res.durationSec > 0) this.durationSec = res.durationSec;
      this.rate = res.rate || this.rate;
      if (this.isPlaying) {
        this.startNativeFallbackPoll();
      }
      this.emit();
      return { ok: true };
    }

    if (!this.webAudio) {
      return { ok: false, error: '尚未加载音频' };
    }
    try {
      if (typeof rate === 'number' && Number.isFinite(rate)) {
        this.webAudio.playbackRate = rate;
        this.rate = rate;
      }
      if (typeof seekSec === 'number' && Number.isFinite(seekSec)) {
        const clamped =
          this.durationSec > 0
            ? Math.min(Math.max(0, seekSec), Math.max(0, this.durationSec - 0.3))
            : Math.max(0, seekSec);
        this.webAudio.currentTime = clamped;
        this.currentTimeSec = clamped;
      }
      await this.webAudio.play();
      this.isPlaying = true;
      this.startWebTick();
      this.emit();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '音频播放失败' };
    }
  }

  async pause(): Promise<void> {
    if (isNativeAudioAvailable() && this.loadedSourceKey?.startsWith('saf:')) {
      this.stopNativeFallbackPoll();
      try {
        const res = await AudioPlayerNative.pause();
        this.isPlaying = false;
        if (typeof res.currentTimeSec === 'number') this.currentTimeSec = res.currentTimeSec;
        this.emit();
      } catch {
        this.isPlaying = false;
        this.emit();
      }
      return;
    }
    if (this.webAudio) {
      this.webAudio.pause();
      this.isPlaying = false;
      this.stopWebTick();
      this.currentTimeSec = Number.isFinite(this.webAudio.currentTime)
        ? this.webAudio.currentTime
        : this.currentTimeSec;
      this.emit();
    }
  }

  async seek(timeSec: number): Promise<void> {
    const safeTime = Math.max(
      0,
      this.durationSec > 0 ? Math.min(this.durationSec, timeSec) : timeSec
    );
    if (isNativeAudioAvailable() && this.loadedSourceKey?.startsWith('saf:')) {
      this.currentTimeSec = safeTime;
      try {
        const res = await AudioPlayerNative.seek({ timeSec: safeTime });
        if (typeof res.currentTimeSec === 'number') {
          this.currentTimeSec = res.currentTimeSec;
        }
        this.emit();
      } catch {
        // ignore seek error
      }
      return;
    }
    if (this.webAudio) {
      try {
        this.webAudio.currentTime = safeTime;
        this.currentTimeSec = safeTime;
        this.emit();
      } catch {
        // ignore
      }
    }
  }

  async setRate(rate: number): Promise<void> {
    const clamped = Math.min(2.0, Math.max(0.5, Math.round(rate * 100) / 100));
    this.rate = clamped;
    if (isNativeAudioAvailable() && this.loadedSourceKey?.startsWith('saf:')) {
      try {
        await AudioPlayerNative.setRate({ rate: clamped });
      } catch {
        // ignore
      }
      this.emit();
      return;
    }
    if (this.webAudio) {
      this.webAudio.playbackRate = clamped;
      this.emit();
    }
  }

  async showSystemVolumeUi(): Promise<boolean> {
    if (!isNativeAudioAvailable()) return false;
    try {
      const res = await AudioPlayerNative.showSystemVolumeUi();
      return Boolean(res?.ok);
    } catch {
      return false;
    }
  }

  getWebVolume(): number {
    return this.webVolume;
  }

  setWebVolume(nextVolume: number): number {
    const clamped = Math.min(1, Math.max(0, Number.isFinite(nextVolume) ? nextVolume : 1));
    this.webVolume = clamped;
    if (this.webAudio) {
      this.webAudio.volume = clamped;
    }
    return clamped;
  }

  async stop(): Promise<void> {
    this.stopNativeFallbackPoll();
    if (isNativeAudioAvailable() && this.loadedSourceKey?.startsWith('saf:')) {
      try {
        await AudioPlayerNative.stop();
      } catch {
        // ignore
      }
    }
    this.clearWebAudio();
    this.loadedDocId = null;
    this.loadedSourceKey = null;
    this.isPlaying = false;
    this.currentTimeSec = 0;
    this.durationSec = 0;
    this.emit();
  }
}

export const audioPlayerController = new UnifiedAudioPlayerController();
