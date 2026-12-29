import { AudioSubtitleAnchor, DocAudioBinding, isMultiTrackBinding } from './audioAlignment';
import { getWebAudioBlob } from './audioStorage';
import {
  ASR_PRESETS,
  AudioImportSource,
  loadAsrConfig,
  transcribeImportedAudio,
} from './audioTranscription';
import { getStoredAsrToken } from './secureSecret';

export interface NormalizedAlignmentText {
  norm: string;
  rawIndices: number[];
}

export interface AlignTranscriptResult {
  anchors: AudioSubtitleAnchor[];
  matchedCount: number;
  totalCount: number;
  coverage: number;
}

export interface RunAiAudioAlignmentResult extends AlignTranscriptResult {
  subtitleFileName: string;
  durationSec: number;
  modelLabel: string;
}

export const AI_ALIGN_SUBTITLE_LABEL = 'AI对齐时间戳';

/**
 * Normalize text for robust transcript-to-document alignment:
 * - Drops markdown image/link URLs while preserving visible text
 * - Strips punctuation, whitespace, and markdown symbols
 * - Converts full-width ASCII/digits to half-width and lowercases letters
 * - Keeps an exact mapping from every normalized character back to its raw string index
 */
export function normalizeForAlignment(raw: string): NormalizedAlignmentText {
  if (!raw) return { norm: '', rawIndices: [] };
  const chars: string[] = [];
  const rawIndices: number[] = [];

  let i = 0;
  const len = raw.length;
  while (i < len) {
    // Skip markdown image syntax entirely: ![alt](url)
    if (raw[i] === '!' && raw[i + 1] === '[') {
      const closeBracket = raw.indexOf(']', i + 2);
      if (closeBracket !== -1 && raw[closeBracket + 1] === '(') {
        const closeParen = raw.indexOf(')', closeBracket + 2);
        if (closeParen !== -1 && closeParen - i < 400) {
          i = closeParen + 1;
          continue;
        }
      }
    }
    // Skip markdown link URL destination while keeping visible label: [label](url)
    if (raw[i] === ']' && raw[i + 1] === '(') {
      const closeParen = raw.indexOf(')', i + 2);
      if (closeParen !== -1 && closeParen - i < 400) {
        i = closeParen + 1;
        continue;
      }
    }
    // Skip raw HTML tags
    if (raw[i] === '<') {
      const closeAngle = raw.indexOf('>', i + 1);
      if (closeAngle !== -1 && closeAngle - i < 120) {
        const inner = raw.slice(i + 1, closeAngle);
        if (/^\/?[a-zA-Z][\w:-]*(\s|$)/.test(inner)) {
          i = closeAngle + 1;
          continue;
        }
      }
    }

    let code = raw.charCodeAt(i);
    // Normalize full-width ASCII (0xFF01..0xFF5E) to half-width
    if (code >= 0xff01 && code <= 0xff5e) {
      code -= 0xfee0;
    }

    const ch = String.fromCharCode(code);
    // Keep CJK Unified Ideographs, Hiragana, Katakana, Hangul, ASCII letters & digits
    const isCjk =
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af);
    const isAsciiAlnum =
      (code >= 0x30 && code <= 0x39) ||
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a);

    if (isCjk || isAsciiAlnum) {
      chars.push(ch === '〇' ? '0' : isAsciiAlnum ? ch.toLowerCase() : ch);
      rawIndices.push(i);
    }
    i++;
  }

  return { norm: chars.join(''), rawIndices };
}

function buildRawToNormIndex(rawIndices: number[], rawLen: number): Int32Array {
  const map = new Int32Array(rawLen + 1);
  let normIdx = 0;
  for (let r = 0; r <= rawLen; r++) {
    while (normIdx < rawIndices.length && rawIndices[normIdx] < r) {
      normIdx++;
    }
    map[r] = Math.min(normIdx, Math.max(0, rawIndices.length - 1));
  }
  return map;
}

function buildNgramIndex(text: string, n: number, maxPositions = 18): Map<string, number[]> {
  const idx = new Map<string, number[]>();
  const limit = text.length - n;
  for (let i = 0; i <= limit; i++) {
    const gram = text.slice(i, i + n);
    const list = idx.get(gram);
    if (!list) {
      idx.set(gram, [i]);
    } else if (list.length < maxPositions) {
      list.push(i);
    }
  }
  return idx;
}

function measureCommonPrefix(
  a: string,
  aStart: number,
  b: string,
  bStart: number,
  maxLen: number
): number {
  let matched = 0;
  let mismatches = 0;
  const limit = Math.min(maxLen, a.length - aStart, b.length - bStart);
  for (let k = 0; k < limit; k++) {
    if (a[aStart + k] === b[bStart + k]) {
      matched++;
    } else {
      mismatches++;
      if (mismatches > 1 && k < 6) break;
      if (mismatches > 2) break;
    }
  }
  return matched;
}

interface MatchCandidate {
  anchorIdx: number;
  timeSec: number;
  docNormPos: number;
  score: number;
}

/**
 * Align timed transcript anchors onto an existing document's characters using:
 * 1. Inverted n-gram probing with homophone-tolerant offset shifts
 * 2. Weighted monotonic chain DP
 * 3. Bounded local gap filling
 * 4. Speaking-speed outlier pruning
 */
export function alignTranscriptAnchorsToDoc(
  docContent: string,
  transcriptContent: string,
  transcriptAnchors: AudioSubtitleAnchor[],
  audioDurationSec = 0
): AlignTranscriptResult {
  const totalCount = transcriptAnchors.length;
  if (!docContent || !transcriptContent || totalCount < 2) {
    return { anchors: [], matchedCount: 0, totalCount, coverage: 0 };
  }

  const docNorm = normalizeForAlignment(docContent);
  const trNorm = normalizeForAlignment(transcriptContent);
  if (docNorm.norm.length < 4 || trNorm.norm.length < 4) {
    return { anchors: [], matchedCount: 0, totalCount, coverage: 0 };
  }

  const trRawToNorm = buildRawToNormIndex(trNorm.rawIndices, transcriptContent.length);
  const anchorNormPos = transcriptAnchors.map((a) => {
    const safeRaw = Math.max(0, Math.min(transcriptContent.length, Math.round(a.charOffset)));
    return trRawToNorm[safeRaw];
  });

  const gramN = docNorm.norm.length >= 24 ? 6 : 4;
  const ngramIndex = buildNgramIndex(docNorm.norm, gramN, 18);

  const candidatesByAnchor: MatchCandidate[][] = new Array(totalCount);
  const maxProbeLen = 18;
  const globalRatio = docNorm.norm.length / Math.max(1, trNorm.norm.length);

  for (let i = 0; i < totalCount; i++) {
    const tPos = anchorNormPos[i];
    const timeSec = transcriptAnchors[i].timeSec;
    const list: MatchCandidate[] = [];
    const seenDocPos = new Set<number>();

    // Probe at shift 0, +2, +4 in case the opening 1-2 chars were misrecognized homophones
    for (const shift of [0, 2, 4]) {
      const probeStart = tPos + shift;
      if (probeStart + gramN > trNorm.norm.length) continue;
      const gram = trNorm.norm.slice(probeStart, probeStart + gramN);
      const hits = ngramIndex.get(gram);
      if (!hits || hits.length === 0) continue;

      for (const hitPos of hits) {
        const docPos = hitPos - shift;
        if (docPos < 0 || docPos >= docNorm.norm.length) continue;
        // Deduplicate nearly identical positions
        const bucket = Math.round(docPos / 2);
        if (seenDocPos.has(bucket)) continue;

        const matchLen = measureCommonPrefix(trNorm.norm, tPos, docNorm.norm, docPos, maxProbeLen);
        if (matchLen < Math.min(gramN, 5)) continue;

        seenDocPos.add(bucket);
        list.push({
          anchorIdx: i,
          timeSec,
          docNormPos: docPos,
          score: matchLen + (shift === 0 ? 1.5 : 0),
        });
      }
    }

    // Keep top candidates closest to expected proportional position
    if (list.length > 6) {
      const estDoc = tPos * globalRatio;
      list.sort(
        (a, b) =>
          b.score - a.score ||
          Math.abs(a.docNormPos - estDoc) - Math.abs(b.docNormPos - estDoc)
      );
      candidatesByAnchor[i] = list.slice(0, 6);
    } else {
      candidatesByAnchor[i] = list;
    }
  }

  // Flatten candidates in ascending anchorIdx order for weighted monotonic DP
  const flat: MatchCandidate[] = [];
  for (let i = 0; i < totalCount; i++) {
    for (const c of candidatesByAnchor[i]) {
      flat.push(c);
    }
  }

  if (flat.length < 2) {
    return { anchors: [], matchedCount: 0, totalCount, coverage: 0 };
  }

  const dp = new Float64Array(flat.length);
  const parent = new Int32Array(flat.length);
  parent.fill(-1);

  const lookbackWindow = 160;
  let bestEnd = 0;
  let bestScore = -1;

  for (let i = 0; i < flat.length; i++) {
    const cur = flat[i];
    dp[i] = cur.score;
    const minJ = Math.max(0, i - lookbackWindow);

    for (let j = i - 1; j >= minJ; j--) {
      const prev = flat[j];
      if (prev.anchorIdx >= cur.anchorIdx) continue;
      if (prev.docNormPos >= cur.docNormPos) continue;
      if (prev.timeSec >= cur.timeSec + 0.01) continue;

      const dDoc = cur.docNormPos - prev.docNormPos;
      const dTr = Math.max(1, anchorNormPos[cur.anchorIdx] - anchorNormPos[prev.anchorIdx]);
      const dTime = Math.max(0.1, cur.timeSec - prev.timeSec);
      const localSpeed = dDoc / dTime;

      // Reject physically impossible jumps (> 45 chars/sec or huge doc gap for tiny speech)
      if (localSpeed > 48 && dDoc > 40) continue;
      if (dDoc > dTr * 5.5 + 800 && cur.anchorIdx - prev.anchorIdx <= 2) continue;

      const ratioPenalty =
        dTr >= 20 ? Math.min(4, Math.abs(Math.log(Math.max(0.1, dDoc / dTr))) * 1.4) : 0;
      const candScore = dp[j] + cur.score - ratioPenalty;
      if (candScore > dp[i]) {
        dp[i] = candScore;
        parent[i] = j;
      }
    }

    if (dp[i] > bestScore) {
      bestScore = dp[i];
      bestEnd = i;
    }
  }

  const chain: MatchCandidate[] = [];
  let cursor = bestEnd;
  while (cursor !== -1) {
    chain.push(flat[cursor]);
    cursor = parent[cursor];
  }
  chain.reverse();

  // Secondary gap fill using shorter 4-grams strictly inside matched neighbor windows
  const chainMap = new Map<number, MatchCandidate>();
  for (const c of chain) chainMap.set(c.anchorIdx, c);

  const filled: MatchCandidate[] = [];
  for (let idx = 0; idx < chain.length; idx++) {
    filled.push(chain[idx]);
    if (idx + 1 >= chain.length) break;

    const left = chain[idx];
    const right = chain[idx + 1];
    if (right.anchorIdx - left.anchorIdx <= 1) continue;

    const winStart = left.docNormPos + 1;
    const winEnd = right.docNormPos;
    const winLen = winEnd - winStart;
    if (winLen < 4 || winLen > 8000) continue;

    let lastDoc = left.docNormPos;
    for (let k = left.anchorIdx + 1; k < right.anchorIdx; k++) {
      const tPos = anchorNormPos[k];
      const searchStart = Math.max(winStart, lastDoc + 1);
      if (searchStart >= winEnd) break;
      const remainWin = winEnd - searchStart;
      const allowShort3 = remainWin <= 120;
      const minNeed = allowShort3 ? 3 : 4;
      let matchedDocPos = -1;
      let matchedLen = 0;

      // Try homophone/filler-tolerant shifts near the start of each unmatched cue
      for (const shift of [0, 1, 2, 4]) {
        const probeStart = tPos + shift;
        if (probeStart + minNeed > trNorm.norm.length) continue;
        const nLen = Math.min(probeStart + 5 <= trNorm.norm.length ? 5 : 4, trNorm.norm.length - probeStart);
        const needles: string[] = [];
        if (nLen >= 4) needles.push(trNorm.norm.slice(probeStart, probeStart + nLen));
        if (allowShort3 && trNorm.norm.length - probeStart >= 3) {
          needles.push(trNorm.norm.slice(probeStart, probeStart + 3));
        }
        for (const needle of needles) {
          const found = docNorm.norm.indexOf(needle, searchStart);
          if (found === -1 || found >= winEnd) continue;
          const docPos = Math.max(searchStart, found - shift);
          if (docPos >= winEnd) continue;
          const mLen = measureCommonPrefix(trNorm.norm, tPos, docNorm.norm, docPos, 14);
          if (mLen >= minNeed && mLen > matchedLen) {
            matchedLen = mLen;
            matchedDocPos = docPos;
          }
          // Exact shift=0 strong hit can stop early
          if (shift === 0 && mLen >= 5) break;
        }
        if (shift === 0 && matchedLen >= 5) break;
      }

      if (matchedDocPos !== -1) {
        // Sanity check: keep monotonic local speed inside the window
        const dt = Math.max(0.1, transcriptAnchors[k].timeSec - left.timeSec);
        const dd = matchedDocPos - left.docNormPos;
        if (dd / dt <= 52) {
          filled.push({
            anchorIdx: k,
            timeSec: transcriptAnchors[k].timeSec,
            docNormPos: matchedDocPos,
            score: matchedLen,
          });
          lastDoc = matchedDocPos;
        }
      }
    }
  }

  // Outlier pruning based on median speaking speed (norm chars / sec)
  const speeds: number[] = [];
  for (let i = 1; i < filled.length; i++) {
    const dt = filled[i].timeSec - filled[i - 1].timeSec;
    const dd = filled[i].docNormPos - filled[i - 1].docNormPos;
    if (dt >= 0.4 && dd >= 1) {
      speeds.push(dd / dt);
    }
  }
  let cleaned = filled;
  if (speeds.length >= 6) {
    speeds.sort((a, b) => a - b);
    const median = speeds[speeds.length >> 1];
    const minSpeed = Math.max(0.1, median * 0.1);
    const maxSpeed = Math.min(65, median * 6.5);
    cleaned = filled.filter((pt, idx) => {
      if (idx === 0 || idx === filled.length - 1) return true;
      const prev = filled[idx - 1];
      const next = filled[idx + 1];
      const dtPrev = Math.max(0.1, pt.timeSec - prev.timeSec);
      const dtNext = Math.max(0.1, next.timeSec - pt.timeSec);
      const sPrev = (pt.docNormPos - prev.docNormPos) / dtPrev;
      const sNext = (next.docNormPos - pt.docNormPos) / dtNext;
      const badPrev = sPrev < minSpeed || sPrev > maxSpeed;
      const badNext = sNext < minSpeed || sNext > maxSpeed;
      return !(badPrev && badNext);
    });
  }

  // Convert back to raw document offsets with strict monotonicity and >=0.45s spacing
  const result: AudioSubtitleAnchor[] = [];
  let lastOffset = -1;
  let lastTime = -1;
  for (const pt of cleaned) {
    const rawOffset = docNorm.rawIndices[Math.max(0, Math.min(docNorm.rawIndices.length - 1, pt.docNormPos))];
    const roundedTime = Math.round(
      Math.max(0, audioDurationSec > 0 ? Math.min(audioDurationSec, pt.timeSec) : pt.timeSec) * 100
    ) / 100;
    if (result.length === 0 || (rawOffset > lastOffset && roundedTime >= lastTime + 0.45)) {
      result.push({ charOffset: rawOffset, timeSec: roundedTime });
      lastOffset = rawOffset;
      lastTime = roundedTime;
    }
  }

  const matchedCount = result.length;
  const coverage = matchedCount / Math.max(1, totalCount);
  return { anchors: result, matchedCount, totalCount, coverage };
}

/**
 * In-memory AI alignment pipeline:
 * Transcribes the bound single-track audio (never creates any temporary document),
 * forces verbose_json timestamps, and aligns the transcript onto `docContent`.
 */
export async function runAiAudioAlignmentForBinding(options: {
  docContent: string;
  binding: DocAudioBinding;
  onProgress?: (statusText: string) => void;
  signal?: AbortSignal;
}): Promise<RunAiAudioAlignmentResult> {
  const { docContent, binding, onProgress, signal } = options;

  if (!docContent || docContent.trim().length < 2) {
    throw new Error('当前文档正文为空，无法执行 AI 对齐。');
  }
  if (isMultiTrackBinding(binding)) {
    throw new Error('多轨音频暂不支持 AI 对齐。');
  }

  const config = loadAsrConfig();
  const preset = ASR_PRESETS[config.preset];
  const token = await getStoredAsrToken();
  if (!config.endpoint.trim()) {
    throw new Error('请先在设置中配置语音转写服务。');
  }
  if (preset?.requiresToken && !token) {
    throw new Error(`请先在设置中填写 ${preset.shortLabel} 的 API Key。`);
  }

  let source: AudioImportSource;
  if (binding.sourceType === 'android-saf') {
    if (!binding.uri) {
      throw new Error('无法读取本地音频文件，请重新绑定音频。');
    }
    source = {
      kind: 'android-saf',
      uri: binding.uri,
      fileName: binding.fileName || 'audio.mp3',
      mimeType: binding.mimeType || 'audio/mpeg',
      fileSize: binding.fileSize || 0,
      durationSec: binding.durationSec || 0,
    };
  } else {
    onProgress?.('正在读取已绑定的音频…');
    const blob = await getWebAudioBlob(binding.docId);
    if (!blob) {
      throw new Error('找不到已缓存的本地音频，请重新绑定音频后再试。');
    }
    const file = new File([blob], binding.fileName || 'audio.mp3', {
      type: binding.mimeType || blob.type || 'audio/mpeg',
    });
    source = {
      kind: 'web-file',
      file,
      fileName: file.name,
      mimeType: file.type,
      fileSize: file.size,
      durationSec: binding.durationSec || 0,
    };
  }

  // Force verbose_json so the service returns timed segments
  const alignConfig = {
    ...config,
    responseFormat: 'verbose_json' as const,
  };

  const transcribed = await transcribeImportedAudio({
    source,
    config: alignConfig,
    tokenOverride: token,
    onProgress,
    signal,
  });

  if (signal?.aborted) {
    throw new Error('已取消 AI 对齐');
  }

  if (transcribed.subtitleAnchors.length < 2) {
    throw new Error('转写服务未返回足够的时间戳片段，请检查转写服务是否支持 verbose_json。');
  }

  onProgress?.('正在将时间戳与当前文档匹配…');
  const aligned = alignTranscriptAnchorsToDoc(
    docContent,
    transcribed.content,
    transcribed.subtitleAnchors,
    transcribed.durationSec || binding.durationSec || 0
  );

  const minOk =
    aligned.totalCount < 8
      ? aligned.matchedCount >= 2 && aligned.coverage >= 0.4
      : aligned.matchedCount >= 4 && aligned.coverage >= 0.25;

  if (!minOk) {
    throw new Error(
      `匹配率过低（${aligned.matchedCount}/${aligned.totalCount}），可能绑定的音频与当前文档不一致，未修改原有绑定。`
    );
  }

  return {
    ...aligned,
    subtitleFileName: AI_ALIGN_SUBTITLE_LABEL,
    durationSec: transcribed.durationSec || binding.durationSec || 0,
    modelLabel: preset ? `${preset.shortLabel} · ${config.model}` : config.model,
  };
}
