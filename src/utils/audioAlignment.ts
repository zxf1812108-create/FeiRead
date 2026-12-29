import { extractReadAnchorText, relocateCharOffsetByAnchor } from './progressSync';

export interface AudioCalibrationAnchor {
  id: string;
  charOffset: number;
  timeSec: number;
  anchorText?: string;
  createdAt: number;
}

export interface AudioSubtitleCue {
  startSec: number;
  endSec: number;
  text: string;
}

export interface AudioSubtitleAnchor {
  charOffset: number;
  timeSec: number;
}

export interface AudioTrackItem {
  id: string;
  /** Android SAF content:// or file:// URI (native) */
  uri?: string;
  /** IndexedDB blob key for Web multi-track playback */
  webBlobKey?: string;
  fileName: string;
  /** Relative path within folder when scanned from subfolder (e.g. "CD1/01.mp3") */
  relativePath?: string;
  mimeType: string;
  fileSize: number;
  /** Probed duration in seconds (0 = not yet probed, estimated from fileSize until probed) */
  durationSec: number;
  /** True once real duration was probed or loaded by player */
  durationProbed?: boolean;
}

export interface DocAudioBinding {
  docId: string;
  sourceType: 'android-saf' | 'web-idb';
  /** Android SAF persistable content:// URI (zero-copy reference to phone file; single-track) */
  uri?: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  durationSec: number;
  /** Optional multi-track playlist when bound to a local audiobook folder */
  tracks?: AudioTrackItem[];
  /** Android SAF persistable tree URI when bound to a folder (supports one-tap rescan) */
  folderTreeUri?: string;
  /** Display name of the bound audiobook folder */
  folderName?: string;
  /** Active 0-based track index for multi-track bindings */
  activeTrackIndex?: number;
  /** Last known playback time inside active track (seconds) */
  activeTrackTimeSec?: number;
  /** True ONLY for FeiRead auto-downloaded managed podcast audio (e.g. The Daily). User-picked audio is never deleted from disk. */
  managedByApp?: boolean;
  /** Optional subtitle/transcript (.srt / .vtt / .lrc) aligned offline against doc */
  subtitleFileName?: string;
  subtitleAnchors?: AudioSubtitleAnchor[];
  subtitleCueCount?: number;
  /** User-marked multi-point calibration anchors ("对齐此处") */
  calibrationAnchors: AudioCalibrationAnchor[];
  /** Auto-turn page when audio passes the bottom of current screen */
  autoFollowPage: boolean;
  /** True only if user explicitly disabled auto-follow inside AudioBindModal */
  autoFollowExplicitlyDisabled?: boolean;
  /** Preferred playback speed (0.75 - 2.0) */
  playbackRate: number;
  /** Last known virtual timeline playback time on this device */
  lastAudioTimeSec?: number;
  boundAt: number;
  updatedAt: number;
}

export interface SpokenWeightProfile {
  contentLength: number;
  step: number;
  /** Cumulative spoken weight at index i * step (and final entry at contentLength) */
  prefixWeights: Float32Array;
  totalWeight: number;
}

const PROFILE_STEP = 32;

const profileCache: Array<{ content: string; profile: SpokenWeightProfile }> = [];
const MAX_PROFILE_CACHE = 4;

function isCjkCode(code: number): boolean {
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0x3040 && code <= 0x30ff) ||
    (code >= 0xac00 && code <= 0xd7af)
  );
}

function isLatinOrDigitCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 0x00c0 && code <= 0x024f)
  );
}

function isSentencePauseChar(ch: string): boolean {
  return (
    ch === '。' ||
    ch === '！' ||
    ch === '？' ||
    ch === '.' ||
    ch === '!' ||
    ch === '?' ||
    ch === ';' ||
    ch === '；' ||
    ch === '\n'
  );
}

function isMinorPauseChar(ch: string): boolean {
  return ch === '，' || ch === ',' || ch === '、' || ch === '：' || ch === ':';
}

const STAGE_DIRECTION_RE =
  /(?:music|applause|laughter|inaudible|crosstalk|cheering|sighs?|chuckles?|giggles?|pause|silence|sfx|sound\s*effect|theme|intro|outro|archived\s*recording|tape\s*plays?|fade|bleep|音乐|掌声|笑声?|停顿|背景音|音效|片头|片尾|鼓掌)/i;

const SPEAKER_ROLE_PREFIX_RE =
  /^(?:主持人|旁白|记者|嘉宾|画外音|解说|播音|朗读|男声?|女声?|Host|Narrator|Interviewer|Guest|Announcer|Speaker\s*\d*|Voice\s*\d*)\s*[:：](?:\s|$)/i;

const LINE_TIMESTAMP_PREFIX_RE =
  /^\s*[\[(]?\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?[\])]?\s*/;

const FRONT_MATTER_HEADING_RE =
  /^(?:#{1,4}\s*)?(?:版权信息|版权声明|版权页|图书在版编目|CIP|目录|总目录|内容简介|作者简介|Contents|Table of Contents|Copyright|Cover|封面)\s*$/i;

const BACK_MATTER_HEADING_RE =
  /^(?:#{1,4}\s*)?(?:参考文献|参考书目|引用文献|References|Bibliography|Index|索引|注释|尾注|脚注|Endnotes|Footnotes|致谢|Acknowledgements?)\s*$/i;

const MD_TABLE_SEP_RE = /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/;

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 0x00c0 && code <= 0x024f);
}

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isVowelChar(ch: string): boolean {
  return (
    ch === 'a' ||
    ch === 'e' ||
    ch === 'i' ||
    ch === 'o' ||
    ch === 'u' ||
    ch === 'y'
  );
}

/**
 * Estimate spoken duration weight (in CJK-equivalent units) for a single Latin word.
 * Calibrated to match natural English audiobook/podcast cadence (~1.33 units per average word).
 */
function estimateEnglishWordWeight(rawWord: string): number {
  const len = rawWord.length;
  if (len === 0) return 0;

  // Check for all-uppercase acronyms (e.g. "AI", "US", "FBI", "GDP", "CEO")
  let allUpper = len >= 2 && len <= 5;
  if (allUpper) {
    for (let k = 0; k < len; k++) {
      const c = rawWord.charCodeAt(k);
      if (c < 65 || c > 90) {
        allUpper = false;
        break;
      }
    }
  }
  const lower = rawWord.toLowerCase();
  let vowelGroups = 0;
  let inVowel = false;
  for (let k = 0; k < lower.length; k++) {
    const v = isVowelChar(lower[k]);
    if (v && !inVowel) {
      vowelGroups += 1;
    }
    inVowel = v;
  }

  if (allUpper && (len <= 3 || vowelGroups === 0)) {
    // Letter-by-letter spoken acronym (e.g. AI -> "A-I", FBI -> "F-B-I")
    return len * 0.88 + 0.08;
  }

  let syllables = vowelGroups;
  // Adjust silent trailing 'e' unless preceded by consonant + 'l' (e.g. "table", "little")
  if (
    syllables > 1 &&
    lower.endsWith('e') &&
    !(lower.endsWith('le') && lower.length >= 3 && !isVowelChar(lower[lower.length - 3]))
  ) {
    syllables -= 1;
  }
  if (syllables < 1) syllables = 1;

  return syllables * 0.85 + 0.12;
}

/**
 * Estimate spoken weight for numeric tokens (years, decimals, quantities, percentages).
 */
function estimateNumberWeight(token: string): number {
  const digitsOnly = token.replace(/[^0-9]/g, '');
  const d = digitsOnly.length;
  if (d === 0) return 0;

  // Spoken 4-digit year (e.g. "2026" -> "twenty twenty-six" / "二零二六")
  if (d === 4 && !token.includes('.') && !token.includes(',')) {
    const yr = Number(digitsOnly);
    if (yr >= 1800 && yr <= 2099) {
      return 2.45;
    }
  }

  let w = Math.min(10, d * 0.62 + (d > 3 ? 0.45 : 0.25));
  if (token.includes('.')) w += 0.5;
  if (token.includes('%')) w += 0.85;
  return w;
}

function matchLineStartNonSpokenPrefix(content: string, lineStart: number, lineEnd: number): number {
  let pos = lineStart;
  while (pos < lineEnd && (content[pos] === ' ' || content[pos] === '\t')) {
    pos++;
  }
  if (pos >= lineEnd) return lineStart;

  const head = content.slice(pos, Math.min(lineEnd, pos + 44));

  // Leading timestamp e.g. "[00:12:34] " or "12:34 "
  const tsMatch = LINE_TIMESTAMP_PREFIX_RE.exec(head);
  if (tsMatch && tsMatch[0].length > 0 && /\d{1,2}:\d{2}/.test(tsMatch[0])) {
    pos += tsMatch[0].length;
    const restHead = content.slice(pos, Math.min(lineEnd, pos + 44));
    const roleAfterTs = matchSpeakerLabelOnly(restHead);
    if (roleAfterTs > 0) pos += roleAfterTs;
    return pos;
  }

  const speakerLen = matchSpeakerLabelOnly(head);
  if (speakerLen > 0) {
    return pos + speakerLen;
  }

  return lineStart;
}

function matchSpeakerLabelOnly(head: string): number {
  const roleMatch = SPEAKER_ROLE_PREFIX_RE.exec(head);
  if (roleMatch) {
    return roleMatch[0].length;
  }
  // All-caps podcast speaker label e.g. "MICHAEL BARBARO: ", "ARCHIVED RECORDING: "
  const colonIdx = head.indexOf(':');
  if (colonIdx >= 2 && colonIdx <= 30) {
    const before = head.slice(0, colonIdx).trim();
    const afterCh = head[colonIdx + 1] ?? '';
    if (
      before.length >= 2 &&
      (afterCh === '' || afterCh === ' ' || afterCh === '\t') &&
      /^[A-Z][A-Z0-9 .'\-]{1,28}$/.test(before) &&
      /[A-Z]{2,}/.test(before)
    ) {
      return colonIdx + 1 + (afterCh === ' ' || afterCh === '\t' ? 1 : 0);
    }
  }
  return 0;
}

/**
 * Compute a lightweight cumulative spoken-duration weight profile for a document.
 * Filters out non-spoken markdown links/images/URLs/code fences, YAML front-matter,
 * podcast speaker labels, stage directions, footnote markers, and book front/back matter,
 * and weights CJK, English syllables, acronyms, and numbers proportionally to natural speech cadence.
 */
export function buildSpokenWeightProfile(content: string): SpokenWeightProfile {
  for (let i = 0; i < profileCache.length; i++) {
    if (profileCache[i].content === content) {
      const hit = profileCache[i];
      if (i > 0) {
        profileCache.splice(i, 1);
        profileCache.unshift(hit);
      }
      return hit.profile;
    }
  }

  const len = content.length;
  const bucketCount = Math.ceil(len / PROFILE_STEP) + 1;
  const prefixWeights = new Float32Array(bucketCount);

  let acc = 0;
  let i = 0;
  let inCodeFence = false;
  let atLineStart = true;
  let sectionWeightScale = 1.0;
  let nextSampleIdx = 1;
  let nextSamplePos = PROFILE_STEP;
  let prevWasPause = true;

  const commitSamplesUpTo = (pos: number) => {
    while (nextSamplePos <= pos && nextSampleIdx < bucketCount) {
      prefixWeights[nextSampleIdx] = acc;
      nextSampleIdx += 1;
      nextSamplePos += PROFILE_STEP;
    }
  };

  // Skip leading YAML front-matter block (--- ... ---)
  if (content.startsWith('---\n') || content.startsWith('---\r\n')) {
    const closeIdx = content.indexOf('\n---', 3);
    if (closeIdx !== -1 && closeIdx < 2500) {
      const afterClose = content.indexOf('\n', closeIdx + 4);
      i = afterClose === -1 ? len : afterClose + 1;
      commitSamplesUpTo(i);
    }
  }

  while (i < len) {
    // Handle fenced code blocks (rarely read aloud verbatim in audiobooks)
    if (atLineStart && content.startsWith('```', i)) {
      inCodeFence = !inCodeFence;
      const nl = content.indexOf('\n', i);
      i = nl === -1 ? len : nl + 1;
      atLineStart = true;
      commitSamplesUpTo(i);
      continue;
    }

    if (atLineStart && !inCodeFence) {
      const nl = content.indexOf('\n', i);
      const lineEnd = nl === -1 ? len : nl;
      const lineText = content.slice(i, Math.min(lineEnd, i + 120)).trim();

      // Skip markdown table separator rows "| --- | :---: |"
      if (lineText.length >= 3 && MD_TABLE_SEP_RE.test(lineText)) {
        i = nl === -1 ? len : nl + 1;
        atLineStart = true;
        commitSamplesUpTo(i);
        continue;
      }

      // Detect front-matter / back-matter structural headings in longer books
      if (len > 8000 && lineText.length > 0 && lineText.length <= 60) {
        const isHeadingLine =
          content[i] === '#' ||
          FRONT_MATTER_HEADING_RE.test(lineText) ||
          BACK_MATTER_HEADING_RE.test(lineText);
        if (isHeadingLine) {
          const posRatio = i / len;
          if (posRatio < 0.12 && FRONT_MATTER_HEADING_RE.test(lineText)) {
            sectionWeightScale = 0.08;
          } else if (posRatio > 0.85 && BACK_MATTER_HEADING_RE.test(lineText)) {
            sectionWeightScale = 0.08;
          } else if (content[i] === '#' || /^(?:第[零〇一二两三四五六七八九十百千万\d]+[章节回篇卷部]|Chapter\s+)/i.test(lineText)) {
            sectionWeightScale = 1.0;
          }
        }
      }

      // Skip leading markdown heading/list/quote markers
      const ch0 = content[i];
      if (ch0 === '#' || ch0 === '>') {
        while (i < len && (content[i] === '#' || content[i] === '>' || content[i] === ' ')) {
          i++;
        }
        atLineStart = false;
        commitSamplesUpTo(i);
        continue;
      }

      // Skip podcast speaker labels & line-start timestamps (e.g. "MICHAEL BARBARO: ", "[00:12:34]")
      const skippedPrefixEnd = matchLineStartNonSpokenPrefix(content, i, lineEnd);
      if (skippedPrefixEnd > i) {
        i = skippedPrefixEnd;
        atLineStart = false;
        commitSamplesUpTo(i);
        continue;
      }
    }

    // Skip markdown image syntax ![alt](url)
    if (!inCodeFence && content[i] === '!' && content[i + 1] === '[') {
      const closeBracket = content.indexOf(']', i + 2);
      if (closeBracket !== -1 && content[closeBracket + 1] === '(') {
        const closeParen = content.indexOf(')', closeBracket + 2);
        if (closeParen !== -1 && closeParen - i < 512) {
          i = closeParen + 1;
          commitSamplesUpTo(i);
          continue;
        }
      }
    }

    // Skip markdown link target ](url) while keeping visible link text
    if (!inCodeFence && content[i] === ']' && content[i + 1] === '(') {
      const closeParen = content.indexOf(')', i + 2);
      if (closeParen !== -1 && closeParen - i < 512) {
        i = closeParen + 1;
        commitSamplesUpTo(i);
        continue;
      }
    }

    // Skip footnote references [1], [^note], and bracketed stage directions [MUSIC PLAYING] / 【音乐】
    if (!inCodeFence && (content[i] === '[' || content[i] === '【')) {
      const closeChar = content[i] === '[' ? ']' : '】';
      const closeIdx = content.indexOf(closeChar, i + 1);
      if (closeIdx !== -1 && closeIdx - i <= 48 && content[closeIdx + 1] !== '(') {
        const inner = content.slice(i + 1, closeIdx).trim();
        const isFootnote = /^(?:\^?[\w-]{1,18}|\d{1,3})$/.test(inner);
        const isAllCapsTag =
          content[i] === '[' &&
          inner.length >= 3 &&
          /^[A-Z0-9\s\-:,/.]+$/.test(inner) &&
          /[A-Z]{2,}/.test(inner);
        if (isFootnote || isAllCapsTag || STAGE_DIRECTION_RE.test(inner)) {
          i = closeIdx + 1;
          if (content[i] === ':') i += 1;
          atLineStart = false;
          commitSamplesUpTo(i);
          continue;
        }
      }
    }

    // Skip parenthetical stage directions like "(laughter)", "（掌声）"
    if (!inCodeFence && (content[i] === '(' || content[i] === '（')) {
      const closeChar = content[i] === '(' ? ')' : '）';
      const closeIdx = content.indexOf(closeChar, i + 1);
      if (closeIdx !== -1 && closeIdx - i <= 36) {
        const inner = content.slice(i + 1, closeIdx).trim();
        if (STAGE_DIRECTION_RE.test(inner)) {
          i = closeIdx + 1;
          atLineStart = false;
          commitSamplesUpTo(i);
          continue;
        }
      }
    }

    // Skip bare URLs http:// or https://
    if (
      !inCodeFence &&
      (content.startsWith('http://', i) || content.startsWith('https://', i))
    ) {
      let end = i + 7;
      while (end < len && !/\s|[)\]>'"，。！？]/.test(content[end])) {
        end++;
      }
      i = end;
      commitSamplesUpTo(i);
      continue;
    }

    const ch = content[i];
    const code = content.charCodeAt(i);
    if (ch === '\n' || ch === '\r') {
      if (!prevWasPause) {
        acc += 0.65 * sectionWeightScale;
        prevWasPause = true;
      }
      atLineStart = true;
      i += 1;
      commitSamplesUpTo(i);
      continue;
    }

    atLineStart = false;

    if (isCjkCode(code)) {
      acc += (inCodeFence ? 0.2 : 1.0) * sectionWeightScale;
      prevWasPause = false;
      i += 1;
      commitSamplesUpTo(i);
      continue;
    }

    // Numeric token (e.g. "2026", "1,500.5", "50%")
    if (isAsciiDigit(code)) {
      let end = i + 1;
      while (
        end < len &&
        (isAsciiDigit(content.charCodeAt(end)) ||
          ((content[end] === '.' || content[end] === ',') &&
            end + 1 < len &&
            isAsciiDigit(content.charCodeAt(end + 1))))
      ) {
        end++;
      }
      if (end < len && content[end] === '%') {
        end++;
      }
      const token = content.slice(i, end);
      acc += (inCodeFence ? token.length * 0.12 : estimateNumberWeight(token)) * sectionWeightScale;
      prevWasPause = false;
      i = end;
      commitSamplesUpTo(i);
      continue;
    }

    // Latin word token (syllable & acronym aware)
    if (isAsciiLetter(code)) {
      let end = i + 1;
      while (
        end < len &&
        (isAsciiLetter(content.charCodeAt(end)) ||
          (content[end] === "'" && end + 1 < len && isAsciiLetter(content.charCodeAt(end + 1))))
      ) {
        end++;
      }
      const word = content.slice(i, end);
      acc += (inCodeFence ? word.length * 0.12 : estimateEnglishWordWeight(word)) * sectionWeightScale;
      prevWasPause = false;
      i = end;
      commitSamplesUpTo(i);
      continue;
    }

    if (isSentencePauseChar(ch)) {
      if (!prevWasPause) {
        acc += 0.6 * sectionWeightScale;
        prevWasPause = true;
      }
    } else if (isMinorPauseChar(ch)) {
      if (!prevWasPause) {
        acc += 0.25 * sectionWeightScale;
        prevWasPause = true;
      }
    }

    i += 1;
    commitSamplesUpTo(i);
  }

  while (nextSampleIdx < bucketCount) {
    prefixWeights[nextSampleIdx] = acc;
    nextSampleIdx += 1;
  }

  const profile: SpokenWeightProfile = {
    contentLength: len,
    step: PROFILE_STEP,
    prefixWeights,
    totalWeight: acc,
  };

  profileCache.unshift({ content, profile });
  if (profileCache.length > MAX_PROFILE_CACHE) {
    profileCache.pop();
  }
  return profile;
}

export function charOffsetToSpokenWeight(
  profile: SpokenWeightProfile,
  charOffset: number
): number {
  if (profile.contentLength <= 0 || profile.totalWeight <= 0) return 0;
  const clamped = Math.max(0, Math.min(profile.contentLength, charOffset));
  if (clamped === 0) return 0;
  if (clamped >= profile.contentLength) return profile.totalWeight;

  const exactBucket = clamped / profile.step;
  const lo = Math.floor(exactBucket);
  const hi = Math.min(profile.prefixWeights.length - 1, lo + 1);
  const frac = exactBucket - lo;
  return profile.prefixWeights[lo] + (profile.prefixWeights[hi] - profile.prefixWeights[lo]) * frac;
}

export function spokenWeightToCharOffset(
  profile: SpokenWeightProfile,
  targetWeight: number
): number {
  if (profile.contentLength <= 0 || profile.totalWeight <= 0) return 0;
  if (targetWeight <= 0) return 0;
  if (targetWeight >= profile.totalWeight) return profile.contentLength;

  const arr = profile.prefixWeights;
  let lo = 0;
  let hi = arr.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= targetWeight) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const w0 = arr[lo];
  const w1 = arr[hi];
  const frac = w1 > w0 ? (targetWeight - w0) / (w1 - w0) : 0;
  const startChar = lo * profile.step;
  const endChar = Math.min(profile.contentLength, hi * profile.step);
  return Math.max(
    0,
    Math.min(profile.contentLength, Math.round(startChar + (endChar - startChar) * frac))
  );
}

// ============================================================================
// Offline Subtitle / Transcript Parser (.srt / .vtt / .lrc)
// ============================================================================

function parseSrtOrVttTimestamp(raw: string): number | null {
  const cleaned = raw.trim().replace(',', '.');
  const parts = cleaned.split(':');
  if (parts.length === 3) {
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    const s = Number(parts[2]);
    if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s)) {
      return Math.max(0, h * 3600 + m * 60 + s);
    }
  } else if (parts.length === 2) {
    const m = Number(parts[0]);
    const s = Number(parts[1]);
    if (Number.isFinite(m) && Number.isFinite(s)) {
      return Math.max(0, m * 60 + s);
    }
  }
  return null;
}

function cleanCueText(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/\{[^}]+\}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseSubtitleText(rawText: string): AudioSubtitleCue[] {
  const normalized = rawText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!normalized.trim()) return [];

  // Detect LRC format: lines with [mm:ss.xx] or [hh:mm:ss.xx]
  const lrcTagRegex = /\[(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)\]/g;
  const lrcMatches = normalized.match(lrcTagRegex);
  if (lrcMatches && lrcMatches.length >= 2 && !normalized.includes('-->')) {
    const lrcCues: AudioSubtitleCue[] = [];
    const lines = normalized.split('\n');
    for (const line of lines) {
      const timestamps: number[] = [];
      let m: RegExpExecArray | null;
      lrcTagRegex.lastIndex = 0;
      while ((m = lrcTagRegex.exec(line)) !== null) {
        const sec = parseSrtOrVttTimestamp(m[1]);
        if (sec !== null) timestamps.push(sec);
      }
      if (timestamps.length === 0) continue;
      const text = cleanCueText(line.replace(lrcTagRegex, ''));
      if (!text) continue;
      for (const t of timestamps) {
        lrcCues.push({ startSec: t, endSec: t + 4, text });
      }
    }
    lrcCues.sort((a, b) => a.startSec - b.startSec);
    for (let i = 0; i + 1 < lrcCues.length; i++) {
      lrcCues[i].endSec = Math.max(lrcCues[i].startSec + 0.2, lrcCues[i + 1].startSec);
    }
    return lrcCues;
  }

  // SRT / WebVTT format
  const blocks = normalized.split(/\n{2,}/);
  const cues: AudioSubtitleCue[] = [];
  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;
    if (
      lines[0].startsWith('WEBVTT') ||
      lines[0].startsWith('NOTE') ||
      lines[0].startsWith('STYLE')
    ) {
      continue;
    }

    const timeLineIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeLineIdx === -1) continue;
    const arrowParts = lines[timeLineIdx].split('-->');
    if (arrowParts.length < 2) continue;

    const startSec = parseSrtOrVttTimestamp(arrowParts[0]);
    const endRaw = arrowParts[1].trim().split(/\s+/)[0];
    const endSec = parseSrtOrVttTimestamp(endRaw);
    if (startSec === null) continue;

    const text = cleanCueText(lines.slice(timeLineIdx + 1).join(' '));
    if (!text) continue;
    cues.push({
      startSec,
      endSec: endSec !== null && endSec >= startSec ? endSec : startSec + 3,
      text,
    });
  }

  cues.sort((a, b) => a.startSec - b.startSec);
  return cues;
}

// ============================================================================
// Offline Fuzzy Monotonic Cue-to-Document Alignment
// ============================================================================

interface NormDocMap {
  norm: string;
  rawOffsets: Int32Array;
}

function normalizeForAlignment(text: string): NormDocMap {
  const chars: string[] = [];
  const offsets: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const code = text.charCodeAt(i);
    if (isCjkCode(code) || isLatinOrDigitCode(code)) {
      chars.push(ch.toLowerCase());
      offsets.push(i);
    }
  }
  return {
    norm: chars.join(''),
    rawOffsets: Int32Array.from(offsets),
  };
}

function normalizeCueQuery(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (isCjkCode(code) || isLatinOrDigitCode(code)) {
      out += text[i].toLowerCase();
    }
  }
  return out;
}

/**
 * Align parsed subtitle cues against document plaintext completely offline.
 * Produces a strictly monotonic list of (charOffset, timeSec) anchors.
 */
export function alignSubtitleCuesToDoc(
  docContent: string,
  cues: AudioSubtitleCue[],
  durationSec = 0
): AudioSubtitleAnchor[] {
  if (!docContent.trim() || cues.length === 0) return [];

  const { norm, rawOffsets } = normalizeForAlignment(docContent);
  const normLen = norm.length;
  if (normLen < 8) return [];

  const effectiveDuration =
    durationSec > 0 ? durationSec : Math.max(1, cues[cues.length - 1].endSec);

  // Sample up to ~600 cues evenly if transcript has thousands of micro-cues
  const stride = cues.length > 600 ? Math.ceil(cues.length / 600) : 1;
  const rawMatches: Array<{ normIdx: number; charOffset: number; timeSec: number }> = [];

  let cursorNorm = 0;

  for (let i = 0; i < cues.length; i += stride) {
    const cue = cues[i];
    // Combine with next cue if very short so we have a unique fingerprint
    let query = normalizeCueQuery(cue.text);
    if (query.length < 10 && i + 1 < cues.length) {
      query += normalizeCueQuery(cues[i + 1].text);
    }
    if (query.length < 6) continue;

    const probe = query.slice(0, Math.min(24, query.length));
    const shortProbe = query.slice(0, Math.min(12, query.length));
    const tailProbe =
      query.length >= 16 ? query.slice(Math.max(0, query.length - 14)) : '';

    const expectedNorm = Math.round((cue.startSec / effectiveDuration) * normLen);
    const localWindow = Math.max(2500, Math.round(normLen * 0.14));
    const searchStart = Math.max(cursorNorm, Math.max(0, expectedNorm - localWindow));
    const searchEnd = Math.min(normLen, Math.max(cursorNorm + localWindow * 2, expectedNorm + localWindow));

    const tryFind = (needle: string, start: number, end: number): number => {
      if (needle.length < 6 || start >= end) return -1;
      const idx = norm.indexOf(needle, start);
      return idx !== -1 && idx < end ? idx : -1;
    };

    let matchedNormIdx = tryFind(probe, searchStart, searchEnd);
    if (matchedNormIdx === -1 && shortProbe.length >= 8) {
      matchedNormIdx = tryFind(shortProbe, searchStart, searchEnd);
    }
    if (matchedNormIdx === -1 && tailProbe.length >= 10) {
      const tailHit = tryFind(tailProbe, searchStart, searchEnd);
      if (tailHit !== -1) {
        matchedNormIdx = Math.max(cursorNorm, tailHit - (query.length - tailProbe.length));
      }
    }

    // Wider fallback search forward from cursor if intro/outro shifted expectedNorm
    if (matchedNormIdx === -1 && probe.length >= 10) {
      const wideEnd = Math.min(normLen, cursorNorm + Math.max(8000, Math.round(normLen * 0.35)));
      matchedNormIdx = tryFind(probe, cursorNorm, wideEnd);
    }

    if (matchedNormIdx !== -1) {
      const charOffset = rawOffsets[Math.min(matchedNormIdx, rawOffsets.length - 1)] ?? 0;
      rawMatches.push({
        normIdx: matchedNormIdx,
        charOffset,
        timeSec: cue.startSec,
      });
      cursorNorm = matchedNormIdx + Math.min(6, shortProbe.length);
    }
  }

  if (rawMatches.length < 2) {
    return rawMatches.map((m) => ({ charOffset: m.charOffset, timeSec: m.timeSec }));
  }

  // Outlier filter: reject sudden absurdly fast jumps that violate overall speaking cadence
  const cleaned: AudioSubtitleAnchor[] = [];
  for (let i = 0; i < rawMatches.length; i++) {
    const curr = rawMatches[i];
    if (cleaned.length === 0) {
      cleaned.push({ charOffset: curr.charOffset, timeSec: curr.timeSec });
      continue;
    }
    const prev = cleaned[cleaned.length - 1];
    if (curr.charOffset <= prev.charOffset || curr.timeSec <= prev.timeSec) {
      continue;
    }
    cleaned.push({ charOffset: curr.charOffset, timeSec: curr.timeSec });
  }

  return cleaned;
}

// ============================================================================
// Automatic Multi-Track Chapter-to-Heading Anchoring (Offline, Zero-Cost)
// ============================================================================

export type AlignmentBindingInput = Pick<
  DocAudioBinding,
  'subtitleAnchors' | 'calibrationAnchors'
> &
  Partial<Pick<DocAudioBinding, 'tracks' | 'durationSec' | 'fileName'>>;

interface DocChapterHeading {
  charOffset: number;
  rawTitle: string;
  normTitle: string;
  chapterNum: number | null;
}

const ENGLISH_NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
};

function parseRomanNumeral(raw: string): number | null {
  const s = raw.toUpperCase().trim();
  if (!s || !/^[IVXLCDM]+$/.test(s)) return null;
  const map: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  let total = 0;
  for (let i = 0; i < s.length; i++) {
    const cur = map[s[i]];
    const next = i + 1 < s.length ? map[s[i + 1]] : 0;
    total += cur < next ? -cur : cur;
  }
  return total > 0 && total <= 500 ? total : null;
}

function extractExplicitChapterNumber(label: string): number | null {
  const cnMatch = /(?:第|卷|部|集|回|章|节|篇)\s*([零〇一二两三四五六七八九十百千万\d]+)\s*(?:章|回|节|篇|集|部|卷)?/.exec(
    label
  );
  if (cnMatch) {
    const raw = cnMatch[1];
    if (/^\d+$/.test(raw)) {
      const n = Number(raw);
      return Number.isFinite(n) && n > 0 && n <= 2000 ? n : null;
    }
    const parsed = parseChineseNumeral(raw);
    if (parsed !== null && parsed > 0 && parsed <= 2000) return parsed;
  }

  const enMatch = /\b(?:chapter|chap|ch|part|section|episode|ep)\.?\s*(\d+|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\b/i.exec(
    label
  );
  if (enMatch) {
    const tok = enMatch[1].toLowerCase();
    if (/^\d+$/.test(tok)) {
      const n = Number(tok);
      return Number.isFinite(n) && n > 0 && n <= 2000 ? n : null;
    }
    if (tok in ENGLISH_NUMBER_WORDS) return ENGLISH_NUMBER_WORDS[tok];
    return parseRomanNumeral(tok);
  }
  return null;
}

function normalizeChapterLabel(raw: string): string {
  // Strip file extension, leading track index like "01 - " or "003_", and generic chapter markers
  let s = raw
    .replace(/\.[^./\\]{1,6}$/, '')
    .replace(/^\s*(?:cd\s*\d+\s*[-_.\s]*)?\d{1,4}\s*[-_.\s]+/i, '')
    .replace(/^(?:第[零〇一二两三四五六七八九十百千万\d]+[章节回篇卷部集话]\s*[:：\-—–.\s]*)/, '')
    .replace(/^(?:chapter|chap|ch|part)\s*\.?\s*(?:\d+|[ivxlcdm]+)\s*[:：\-—–.\s]*/i, '');
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (isCjkCode(code) || isLatinOrDigitCode(code)) {
      out += s[i].toLowerCase();
    }
  }
  return out;
}

function bigramDiceSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length >= 3 && b.length >= 3 && (a.includes(b) || b.includes(a))) {
    const shorter = Math.min(a.length, b.length);
    const longer = Math.max(a.length, b.length);
    return 0.72 + 0.28 * (shorter / longer);
  }
  if (a.length < 2 || b.length < 2) return 0;
  const counts = new Map<string, number>();
  for (let i = 0; i + 1 < a.length; i++) {
    const bg = a.slice(i, i + 2);
    counts.set(bg, (counts.get(bg) || 0) + 1);
  }
  let inter = 0;
  for (let i = 0; i + 1 < b.length; i++) {
    const bg = b.slice(i, i + 2);
    const c = counts.get(bg) || 0;
    if (c > 0) {
      inter += 1;
      counts.set(bg, c - 1);
    }
  }
  return (2 * inter) / (a.length - 1 + (b.length - 1));
}

function extractDocumentChapterHeadings(content: string): DocChapterHeading[] {
  const headings: DocChapterHeading[] = [];
  const len = content.length;
  let i = 0;
  let inCodeFence = false;

  while (i < len) {
    const nl = content.indexOf('\n', i);
    const lineEnd = nl === -1 ? len : nl;
    const rawLine = content.slice(i, lineEnd);
    const trimmed = rawLine.trim();

    if (trimmed.startsWith('```')) {
      inCodeFence = !inCodeFence;
    } else if (!inCodeFence && trimmed.length >= 2 && trimmed.length <= 100) {
      let title: string | null = null;
      if (/^#{1,4}\s+\S/.test(trimmed)) {
        title = trimmed.replace(/^#{1,4}\s+/, '').trim();
      } else if (
        /^(?:第[零〇一二两三四五六七八九十百千万\d]+[章节回篇卷部集话](?:[\s:：—–-].{0,56})?|(?:Chapter|Part)\s+(?:\d+|[IVXLCDM]+|One|Two|Three|Four|Five|Six|Seven|Eight|Nine|Ten)\b(?:[\s:：—–-].{0,56})?|序章|序言|楔子|前言|尾声|后记|番外|Prologue|Epilogue|Introduction)$/i.test(
          trimmed
        )
      ) {
        title = trimmed;
      }

      if (title && !FRONT_MATTER_HEADING_RE.test(title) && !BACK_MATTER_HEADING_RE.test(title)) {
        headings.push({
          charOffset: i,
          rawTitle: title,
          normTitle: normalizeChapterLabel(title),
          chapterNum: extractExplicitChapterNumber(title),
        });
      }
    }

    i = nl === -1 ? len : nl + 1;
  }

  return headings;
}

const autoChapterCache: Array<{
  content: string;
  tracksSig: string;
  anchors: AudioSubtitleAnchor[];
}> = [];
const MAX_AUTO_CHAPTER_CACHE = 4;

/**
 * Automatically align multi-track audiobook files to document chapter headings
 * using title similarity, explicit chapter numbers, or verified 1-to-1 chapter-to-track count matching.
 * Returns strictly monotonic, rate-validated (charOffset, timeSec) anchors.
 */
export function extractAutoChapterAnchors(
  docContent: string,
  profile: SpokenWeightProfile,
  binding?: AlignmentBindingInput | null
): AudioSubtitleAnchor[] {
  if (!docContent || !binding?.tracks || binding.tracks.length < 2 || profile.totalWeight <= 10) {
    return [];
  }

  const tl = getVirtualTimeline(binding as DocAudioBinding);
  if (tl.totalDurationSec <= 10 || tl.trackStarts.length < 2) return [];

  const tracksSig = binding.tracks
    .map((t, idx) => `${idx}:${t.fileName}:${Math.round(tl.trackStarts[idx] || 0)}:${Math.round(tl.trackDurations[idx] || 0)}`)
    .join('|');

  for (let c = 0; c < autoChapterCache.length; c++) {
    if (autoChapterCache[c].content === docContent && autoChapterCache[c].tracksSig === tracksSig) {
      const hit = autoChapterCache[c];
      if (c > 0) {
        autoChapterCache.splice(c, 1);
        autoChapterCache.unshift(hit);
      }
      return hit.anchors;
    }
  }

  const headings = extractDocumentChapterHeadings(docContent);
  if (headings.length < 2) {
    autoChapterCache.unshift({ content: docContent, tracksSig, anchors: [] });
    if (autoChapterCache.length > MAX_AUTO_CHAPTER_CACHE) autoChapterCache.pop();
    return [];
  }

  const globalRate = tl.totalDurationSec / Math.max(1, profile.totalWeight);
  const tracks = binding.tracks;

  // Count how many times each explicit chapter number appears in headings (only trust unique numbers)
  const headingNumCounts = new Map<number, number>();
  for (const h of headings) {
    if (h.chapterNum !== null) {
      headingNumCounts.set(h.chapterNum, (headingNumCounts.get(h.chapterNum) || 0) + 1);
    }
  }

  const rawMatched: Array<{ charOffset: number; weight: number; timeSec: number; score: number }> = [];
  let minHeadingIdx = 0;

  for (let ti = 0; ti < tracks.length; ti++) {
    const trackTimeSec = tl.trackStarts[ti] || 0;
    const expectedRatio = trackTimeSec / tl.totalDurationSec;
    const rawName = tracks[ti].fileName || '';
    const trackNum = extractExplicitChapterNumber(rawName);
    const trackNorm = normalizeChapterLabel(rawName);

    let bestIdx = -1;
    let bestScore = 0;

    for (let hi = minHeadingIdx; hi < headings.length; hi++) {
      const h = headings[hi];
      const hWeight = charOffsetToSpokenWeight(profile, h.charOffset);
      const hRatio = hWeight / profile.totalWeight;
      // Reject absurdly distant matches (> 32% of entire book away from virtual track position)
      if (Math.abs(hRatio - expectedRatio) > 0.32) continue;

      let score = 0;
      if (trackNorm.length >= 2 && h.normTitle.length >= 2) {
        const sim = bigramDiceSimilarity(trackNorm, h.normTitle);
        if (sim >= 0.68) {
          score = Math.max(score, sim + 0.25);
        }
      }
      if (
        trackNum !== null &&
        h.chapterNum !== null &&
        trackNum === h.chapterNum &&
        (headingNumCounts.get(h.chapterNum) || 0) === 1
      ) {
        score = Math.max(score, 0.95);
      }

      if (score > 0) {
        // Gentle proximity bonus to break ties in favor of expected timeline position
        const proximity = Math.max(0, 0.15 - Math.abs(hRatio - expectedRatio) * 0.45);
        const totalScore = score + proximity;
        if (totalScore > bestScore) {
          bestScore = totalScore;
          bestIdx = hi;
        }
      }
    }

    if (bestIdx !== -1 && bestScore >= 0.85) {
      const h = headings[bestIdx];
      const w = charOffsetToSpokenWeight(profile, h.charOffset);
      rawMatched.push({
        charOffset: h.charOffset,
        weight: w,
        timeSec: trackTimeSec,
        score: bestScore,
      });
      minHeadingIdx = bestIdx + 1;
    }
  }

  // Fallback Strategy: exact 1-to-1 chapter-to-track count match when heading & track counts match cleanly
  // and implied per-chapter speaking rates are tightly consistent with global book speaking rate.
  if (rawMatched.length < Math.min(3, Math.floor(tracks.length * 0.4))) {
    const isIntroTrack = (name: string) =>
      /^(?:0*0[\s._-]|intro|opening|cover|credits|title|序|前言|导读|片头)/i.test(name.trim());
    const isOutroTrack = (name: string) =>
      /(?:outro|ending|credits|epilogue|尾声|后记|片尾|结束)/i.test(name.trim());

    let trackOffset = 0;
    let pairCount = 0;
    if (headings.length === tracks.length) {
      trackOffset = 0;
      pairCount = headings.length;
    } else if (tracks.length === headings.length + 1 && isIntroTrack(tracks[0].fileName)) {
      trackOffset = 1;
      pairCount = headings.length;
    } else if (
      tracks.length === headings.length + 1 &&
      isOutroTrack(tracks[tracks.length - 1].fileName)
    ) {
      trackOffset = 0;
      pairCount = headings.length;
    }

    if (pairCount >= 3) {
      const candidateAnchors: Array<{ charOffset: number; weight: number; timeSec: number }> = [];
      let consistentPairs = 0;
      let checkedPairs = 0;

      for (let k = 0; k < pairCount; k++) {
        const h = headings[k];
        const w = charOffsetToSpokenWeight(profile, h.charOffset);
        const t = tl.trackStarts[k + trackOffset] || 0;
        candidateAnchors.push({ charOffset: h.charOffset, weight: w, timeSec: t });

        if (k > 0) {
          const dw = w - candidateAnchors[k - 1].weight;
          const dt = t - candidateAnchors[k - 1].timeSec;
          if (dw > 30 && dt > 5) {
            checkedPairs += 1;
            const segRate = dt / dw;
            if (segRate >= globalRate * 0.45 && segRate <= globalRate * 2.2) {
              consistentPairs += 1;
            }
          }
        }
      }

      if (checkedPairs >= 2 && consistentPairs / checkedPairs >= 0.75) {
        rawMatched.length = 0;
        for (const c of candidateAnchors) {
          rawMatched.push({ ...c, score: 0.9 });
        }
      }
    }
  }

  // Final monotonic + speaking-rate sanity pass so a false match can NEVER skew alignment
  const validated: AudioSubtitleAnchor[] = [];
  let prevW = -1;
  let prevT = -1;
  for (const item of rawMatched) {
    if (prevW >= 0) {
      const dw = item.weight - prevW;
      const dt = item.timeSec - prevT;
      if (dw <= 5 || dt <= 1.0) continue;
      const segRate = dt / dw;
      if (segRate < globalRate * 0.35 || segRate > globalRate * 2.8) {
        continue;
      }
    }
    validated.push({ charOffset: item.charOffset, timeSec: item.timeSec });
    prevW = item.weight;
    prevT = item.timeSec;
  }

  autoChapterCache.unshift({ content: docContent, tracksSig, anchors: validated });
  if (autoChapterCache.length > MAX_AUTO_CHAPTER_CACHE) {
    autoChapterCache.pop();
  }
  return validated;
}

// ============================================================================
// Unified Piecewise-Linear Bidirectional Mapping (Tier 1 -> Tier 2 -> Tier 3)
// ============================================================================

interface WeightTimePoint {
  weight: number;
  timeSec: number;
}

function computeMedianNumber(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function buildEffectivePoints(
  profile: SpokenWeightProfile,
  durationSec: number,
  binding?: AlignmentBindingInput | null,
  docContent?: string
): WeightTimePoint[] {
  const safeDuration = Math.max(0, Number.isFinite(durationSec) ? durationSec : 0);
  const totalW = Math.max(1, profile.totalWeight);

  // Merge available anchors by priority:
  // Priority 3: User explicit / implicit calibration anchors
  // Priority 2: Subtitle / transcript anchors
  // Priority 1: Auto-matched multi-track chapter anchors
  const rawAnchors: Array<{ weight: number; timeSec: number; priority: number }> = [];

  if (docContent && binding?.tracks && binding.tracks.length >= 2) {
    const chapterAnchors = extractAutoChapterAnchors(docContent, profile, binding);
    for (const a of chapterAnchors) {
      if (!Number.isFinite(a.charOffset) || !Number.isFinite(a.timeSec)) continue;
      rawAnchors.push({
        weight: charOffsetToSpokenWeight(profile, a.charOffset),
        timeSec: Math.max(0, safeDuration > 0 ? Math.min(safeDuration, a.timeSec) : a.timeSec),
        priority: 1,
      });
    }
  }

  const hasExactSubAnchors = Boolean(
    binding?.subtitleAnchors && binding.subtitleAnchors.length >= 2
  );

  if (binding?.subtitleAnchors && binding.subtitleAnchors.length > 0) {
    for (const a of binding.subtitleAnchors) {
      if (!Number.isFinite(a.charOffset) || !Number.isFinite(a.timeSec)) continue;
      rawAnchors.push({
        weight: charOffsetToSpokenWeight(profile, a.charOffset),
        timeSec: Math.max(0, safeDuration > 0 ? Math.min(safeDuration, a.timeSec) : a.timeSec),
        priority: 4,
      });
    }
  }

  // Exact subtitle/transcription timestamps are ground truth; ignore manual calibration anchors
  // when they exist so manual page turns cannot pollute alignment.
  if (!hasExactSubAnchors && binding?.calibrationAnchors && binding.calibrationAnchors.length > 0) {
    for (const a of binding.calibrationAnchors) {
      if (!Number.isFinite(a.charOffset) || !Number.isFinite(a.timeSec)) continue;
      rawAnchors.push({
        weight: charOffsetToSpokenWeight(profile, a.charOffset),
        timeSec: Math.max(0, safeDuration > 0 ? Math.min(safeDuration, a.timeSec) : a.timeSec),
        priority: 3,
      });
    }
  }

  if (rawAnchors.length === 0) {
    return [
      { weight: 0, timeSec: 0 },
      { weight: totalW, timeSec: safeDuration },
    ];
  }

  rawAnchors.sort((a, b) => a.weight - b.weight || b.priority - a.priority);

  // Deduplicate close weights (keep higher priority anchors) and enforce strict monotonicity
  const merged: Array<{ weight: number; timeSec: number; priority: number }> = [];
  const minWeightGap = Math.max(8, totalW * 0.0015);
  for (const pt of rawAnchors) {
    if (merged.length === 0) {
      merged.push(pt);
      continue;
    }
    const last = merged[merged.length - 1];
    if (Math.abs(pt.weight - last.weight) < minWeightGap) {
      if (pt.priority >= last.priority) {
        merged[merged.length - 1] = pt;
      }
      continue;
    }
    if (pt.timeSec <= last.timeSec) {
      // Higher-priority anchor (e.g. user calibration) overrides conflicting lower-priority anchors
      if (pt.priority > last.priority) {
        while (
          merged.length > 0 &&
          merged[merged.length - 1].priority < pt.priority &&
          merged[merged.length - 1].timeSec >= pt.timeSec
        ) {
          merged.pop();
        }
        if (merged.length === 0 || pt.timeSec > merged[merged.length - 1].timeSec) {
          merged.push(pt);
        }
      }
      continue;
    }
    merged.push(pt);
  }

  const pts: WeightTimePoint[] = merged.map((m) => ({ weight: m.weight, timeSec: m.timeSec }));
  const nominalRate = safeDuration > 0 ? safeDuration / totalW : 0;

  // Estimate robust speaking rate (seconds per weight unit) from observed anchor segments
  let robustRate = nominalRate;
  if (pts.length >= 2 && nominalRate > 0) {
    const segRates: number[] = [];
    const minSegWeight = Math.max(16, totalW * 0.004);
    for (let k = 1; k < pts.length; k++) {
      const dw = pts[k].weight - pts[k - 1].weight;
      const dt = pts[k].timeSec - pts[k - 1].timeSec;
      if (dw >= minSegWeight && dt >= 1.5) {
        const r = dt / dw;
        if (r >= nominalRate * 0.3 && r <= nominalRate * 3.2) {
          segRates.push(r);
        }
      }
    }
    const med = computeMedianNumber(segRates);
    if (med !== null && med > 0) {
      robustRate = med;
    }
  }

  // Handle start boundary (weight = 0) using learned rate / intro-offset extrapolation
  if (pts[0].weight > 0) {
    let startSec = 0;
    if (pts.length >= 2 && robustRate > 0) {
      const extrapRate =
        pts[0].weight <= totalW * 0.35
          ? robustRate
          : robustRate * 0.6 + nominalRate * 0.4;
      const projected = pts[0].timeSec - extrapRate * pts[0].weight;
      startSec = Math.max(0, Math.min(pts[0].timeSec, projected));
    } else if (pts.length === 1 && nominalRate > 0) {
      // Single anchor: preserve nominal speaking rate to accurately absorb podcast intro music/ads
      const projected = pts[0].timeSec - nominalRate * pts[0].weight;
      const maxIntroOffset = Math.min(pts[0].timeSec, safeDuration * 0.3);
      startSec = Math.max(0, Math.min(maxIntroOffset, projected));
    }
    pts.unshift({ weight: 0, timeSec: startSec });
  }

  // Handle end boundary (weight = totalW) using learned rate / outro-offset extrapolation
  const last = pts[pts.length - 1];
  if (last.weight < totalW && safeDuration > 0) {
    let endSec = Math.max(last.timeSec, safeDuration);
    if (pts.length >= 2 && robustRate > 0) {
      const extrapRate =
        last.weight >= totalW * 0.65
          ? robustRate
          : robustRate * 0.6 + nominalRate * 0.4;
      const projected = last.timeSec + extrapRate * (totalW - last.weight);
      endSec = Math.max(last.timeSec, Math.min(safeDuration, projected));
    } else if (pts.length === 1 && nominalRate > 0) {
      const projected = last.timeSec + nominalRate * (totalW - last.weight);
      endSec = Math.max(last.timeSec, Math.min(safeDuration, projected));
    }
    pts.push({ weight: totalW, timeSec: endSec });
  }

  return pts;
}

interface CharTimePoint {
  charOffset: number;
  timeSec: number;
}

/**
 * Advance `offset` past any leading whitespace/newlines so exact page-start alignment
 * lands on the first visible character of the page.
 */
export function skipLeadingWhitespaceOffset(docContent: string, offset: number): number {
  const len = docContent.length;
  let i = Math.max(0, Math.min(len, Math.round(offset)));
  while (i < len && /\s/.test(docContent[i])) {
    i++;
  }
  return i;
}

/**
 * Build a strictly monotonic list of `(charOffset, timeSec)` points directly from
 * exact `subtitleAnchors` without applying the heuristic `minWeightGap` thinning
 * used for coarse manual calibration anchors.
 */
function buildExactSubtitlePoints(
  docContent: string,
  durationSec: number,
  subAnchors: AudioSubtitleAnchor[]
): CharTimePoint[] {
  const maxLen = docContent.length;
  const safeDuration = Math.max(0, Number.isFinite(durationSec) ? durationSec : 0);
  const valid: CharTimePoint[] = [];
  for (const a of subAnchors) {
    if (!Number.isFinite(a.charOffset) || !Number.isFinite(a.timeSec)) continue;
    const offset = Math.max(0, Math.min(maxLen, Math.round(a.charOffset)));
    const timeSec = Math.max(0, safeDuration > 0 ? Math.min(safeDuration, a.timeSec) : a.timeSec);
    valid.push({ charOffset: offset, timeSec });
  }
  if (valid.length === 0) return [];
  valid.sort((a, b) => a.charOffset - b.charOffset || a.timeSec - b.timeSec);

  const pts: CharTimePoint[] = [];
  for (const pt of valid) {
    if (pts.length === 0) {
      pts.push(pt);
      continue;
    }
    const last = pts[pts.length - 1];
    if (pt.charOffset === last.charOffset) {
      // Keep the earliest valid timestamp at the same charOffset if strictly monotonic with prior
      continue;
    }
    if (pt.timeSec <= last.timeSec) {
      continue;
    }
    pts.push(pt);
  }

  if (pts.length === 0) return [];
  if (pts[0].charOffset > 0) {
    pts.unshift({ charOffset: 0, timeSec: 0 });
  }
  const last = pts[pts.length - 1];
  if (last.charOffset < maxLen && safeDuration > last.timeSec) {
    pts.push({ charOffset: maxLen, timeSec: safeDuration });
  }
  return pts;
}

/**
 * Map a document character offset (e.g. top visible line of reading screen) to audio time in seconds.
 */
export function charOffsetToAudioTime(
  docContent: string,
  charOffset: number,
  durationSec: number,
  binding?: AlignmentBindingInput | null
): number {
  const safeDuration = Math.max(0, Number.isFinite(durationSec) ? durationSec : 0);
  if (!docContent || safeDuration <= 0) return 0;

  // Exact timestamp anchors: map directly on the un-thinned charOffset<->timeSec anchors
  const subAnchors = binding?.subtitleAnchors;
  if (subAnchors && subAnchors.length >= 2) {
    const exactPts = buildExactSubtitlePoints(docContent, safeDuration, subAnchors);
    if (exactPts.length >= 2) {
      const targetChar = Math.max(0, Math.min(docContent.length, charOffset));
      if (targetChar <= exactPts[0].charOffset) return exactPts[0].timeSec;
      if (targetChar >= exactPts[exactPts.length - 1].charOffset) {
        return exactPts[exactPts.length - 1].timeSec;
      }
      let lo = 0;
      let hi = exactPts.length - 1;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        if (exactPts[mid].charOffset <= targetChar) lo = mid;
        else hi = mid;
      }
      const p0 = exactPts[lo];
      const p1 = exactPts[hi];
      const frac =
        p1.charOffset > p0.charOffset
          ? (targetChar - p0.charOffset) / (p1.charOffset - p0.charOffset)
          : 0;
      return Math.max(0, Math.min(safeDuration, p0.timeSec + (p1.timeSec - p0.timeSec) * frac));
    }
  }

  const profile = buildSpokenWeightProfile(docContent);
  if (profile.totalWeight <= 0) {
    const ratio = Math.max(0, Math.min(1, charOffset / Math.max(1, docContent.length)));
    return ratio * safeDuration;
  }

  const w = charOffsetToSpokenWeight(profile, charOffset);
  const pts = buildEffectivePoints(profile, safeDuration, binding, docContent);
  if (pts.length === 0) return 0;
  if (w <= pts[0].weight) return pts[0].timeSec;
  if (w >= pts[pts.length - 1].weight) return pts[pts.length - 1].timeSec;

  // Binary search segment containing w
  let lo = 0;
  let hi = pts.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].weight <= w) lo = mid;
    else hi = mid;
  }

  const p0 = pts[lo];
  const p1 = pts[hi];
  const frac = p1.weight > p0.weight ? (w - p0.weight) / (p1.weight - p0.weight) : 0;
  return Math.max(0, Math.min(safeDuration, p0.timeSec + (p1.timeSec - p0.timeSec) * frac));
}

/**
 * Inverse mapper: convert current audio playback timestamp (seconds) back to document charOffset.
 * Used for automatic page-turn linkage ("翻页联动").
 */
export function audioTimeToCharOffset(
  docContent: string,
  timeSec: number,
  durationSec: number,
  binding?: AlignmentBindingInput | null
): number {
  const safeDuration = Math.max(0, Number.isFinite(durationSec) ? durationSec : 0);
  if (!docContent || safeDuration <= 0) return 0;

  const t = Math.max(0, Math.min(safeDuration, Number.isFinite(timeSec) ? timeSec : 0));

  // Exact timestamp anchors: invert directly on the un-thinned charOffset<->timeSec anchors
  const subAnchors = binding?.subtitleAnchors;
  if (subAnchors && subAnchors.length >= 2) {
    const exactPts = buildExactSubtitlePoints(docContent, safeDuration, subAnchors);
    if (exactPts.length >= 2) {
      if (t <= exactPts[0].timeSec) return exactPts[0].charOffset;
      if (t >= exactPts[exactPts.length - 1].timeSec) {
        return exactPts[exactPts.length - 1].charOffset;
      }
      let lo = 0;
      let hi = exactPts.length - 1;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        if (exactPts[mid].timeSec <= t) lo = mid;
        else hi = mid;
      }
      const p0 = exactPts[lo];
      const p1 = exactPts[hi];
      const frac = p1.timeSec > p0.timeSec ? (t - p0.timeSec) / (p1.timeSec - p0.timeSec) : 0;
      return Math.round(p0.charOffset + (p1.charOffset - p0.charOffset) * frac);
    }
  }

  const profile = buildSpokenWeightProfile(docContent);
  if (profile.totalWeight <= 0) {
    return Math.round((t / safeDuration) * docContent.length);
  }

  const pts = buildEffectivePoints(profile, safeDuration, binding, docContent);
  if (pts.length === 0) return 0;
  if (t <= pts[0].timeSec) return spokenWeightToCharOffset(profile, pts[0].weight);
  if (t >= pts[pts.length - 1].timeSec) {
    return spokenWeightToCharOffset(profile, pts[pts.length - 1].weight);
  }

  let lo = 0;
  let hi = pts.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].timeSec <= t) lo = mid;
    else hi = mid;
  }

  const p0 = pts[lo];
  const p1 = pts[hi];
  const frac = p1.timeSec > p0.timeSec ? (t - p0.timeSec) / (p1.timeSec - p0.timeSec) : 0;
  const targetWeight = p0.weight + (p1.weight - p0.weight) * frac;
  return spokenWeightToCharOffset(profile, targetWeight);
}

/**
 * Snap a screen-top visible character offset to the cleanest sentence start for "对齐":
 * - If already very near the start of the current sentence (<= 12 spoken units), snap slightly back to sentence start.
 * - Otherwise, if the next sentence starts near the top of the visible page, snap forward to that first complete sentence.
 */
export function resolveAlignTargetCharOffset(
  docContent: string,
  visibleStartOffset: number,
  visibleEndOffset?: number
): number {
  if (!docContent) return Math.max(0, visibleStartOffset);
  const clampedStart = Math.max(0, Math.min(docContent.length, Math.round(visibleStartOffset)));
  if (clampedStart <= 0) return 0;

  const starts = getDocSentenceStarts(docContent);
  if (starts.length === 0) return clampedStart;

  let lo = 0;
  let hi = starts.length - 1;
  let curIdx = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= clampedStart) {
      curIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  const prevStart = starts[curIdx];
  if (clampedStart === prevStart) {
    return clampedStart;
  }

  const unitsFromPrev = countSpokenUnits(docContent.slice(prevStart, clampedStart));
  if (unitsFromPrev <= 12) {
    return prevStart;
  }

  const nextStart = curIdx + 1 < starts.length ? starts[curIdx + 1] : undefined;
  if (nextStart !== undefined && nextStart > clampedStart) {
    const withinTopLines = nextStart - clampedStart <= 140;
    const withinVisibleScreen =
      typeof visibleEndOffset !== 'number' ||
      visibleEndOffset <= clampedStart ||
      nextStart < visibleEndOffset - 20;
    if (withinTopLines && withinVisibleScreen) {
      return nextStart;
    }
  }

  return clampedStart;
}

/**
 * Insert or update a user calibration anchor ("对齐此处"), replacing any conflicting or nearby anchor
 * so anchors always stay strictly monotonic.
 */
export function upsertCalibrationAnchor(
  existing: AudioCalibrationAnchor[],
  docContent: string,
  charOffset: number,
  timeSec: number
): AudioCalibrationAnchor[] {
  const safeOffset = Math.max(0, Math.min(docContent.length, Math.round(charOffset)));
  const safeTime = Math.max(0, Number.isFinite(timeSec) ? timeSec : 0);
  const nearCharThreshold = Math.max(120, Math.round(docContent.length * 0.008));

  const kept = existing.filter((a) => {
    // Replace nearby offset or time
    if (Math.abs(a.charOffset - safeOffset) <= nearCharThreshold) return false;
    if (Math.abs(a.timeSec - safeTime) <= 3) return false;
    // Remove anchors that violate monotonic order relative to the fresh user calibration
    if (a.charOffset < safeOffset && a.timeSec >= safeTime) return false;
    if (a.charOffset > safeOffset && a.timeSec <= safeTime) return false;
    return true;
  });

  const anchorText = docContent ? extractReadAnchorText(docContent, safeOffset, 32) : '';
  const next: AudioCalibrationAnchor = {
    id: `cal_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    charOffset: safeOffset,
    timeSec: Math.round(safeTime * 10) / 10,
    anchorText: anchorText || undefined,
    createdAt: Date.now(),
  };

  return [...kept, next].sort((a, b) => a.charOffset - b.charOffset);
}

export interface PageTurnCalibrationContext {
  prevPageStartOffset?: number;
  elapsedSec?: number;
}

export interface PageTurnCalibrationResult {
  accepted: boolean;
  anchors: AudioCalibrationAnchor[];
}

/**
 * Safely append an automatic calibration anchor triggered when the reader finishes a page
 * and turns to the next page while audio is playing.
 * The anchor maps the boundary (end of finished page === start of new page) to current audio time.
 * Includes strict anti-pollution guards (monotonicity, single-page delta speed, and global speed bounds).
 */
export function tryAppendPageTurnCalibration(
  existing: AudioCalibrationAnchor[],
  docContent: string,
  newPageStartOffset: number,
  timeSec: number,
  durationSec: number,
  playbackRate = 1.0,
  context?: PageTurnCalibrationContext
): PageTurnCalibrationResult {
  if (!docContent || durationSec <= 1) {
    return { accepted: false, anchors: existing };
  }
  const safeOffset = Math.round(newPageStartOffset);
  const safeTime = Number.isFinite(timeSec) ? timeSec : 0;
  if (
    safeOffset <= 0 ||
    safeOffset >= docContent.length ||
    safeTime <= 0.5 ||
    safeTime >= durationSec - 0.5
  ) {
    return { accepted: false, anchors: existing };
  }

  const profile = buildSpokenWeightProfile(docContent);
  if (profile.totalWeight <= 10) {
    return { accepted: false, anchors: existing };
  }

  const rate = Math.min(2.0, Math.max(0.5, Number.isFinite(playbackRate) ? playbackRate : 1.0));
  const minLocalSpeed = 0.4 * rate;
  const maxLocalSpeed = 16.0 * rate;

  const wNew = charOffsetToSpokenWeight(profile, safeOffset);
  if (wNew <= 5 || wNew >= profile.totalWeight - 5) {
    return { accepted: false, anchors: existing };
  }

  // Guard 1: Single-page elapsed dwell & reading speed sanity (rejects rapid skimming / empty jumps)
  if (context && typeof context.elapsedSec === 'number') {
    if (context.elapsedSec < 3.0) {
      return { accepted: false, anchors: existing };
    }
    if (
      typeof context.prevPageStartOffset === 'number' &&
      context.prevPageStartOffset >= 0 &&
      context.prevPageStartOffset < safeOffset
    ) {
      const wPrevPage = charOffsetToSpokenWeight(profile, context.prevPageStartOffset);
      const dwPage = wNew - wPrevPage;
      const pageSpeed = dwPage / Math.max(1, context.elapsedSec);
      if (dwPage > 20 && (pageSpeed < 0.25 * rate || pageSpeed > 18.0 * rate)) {
        return { accepted: false, anchors: existing };
      }
    }
  }

  // Guard 2: Check against nearest existing lower/upper calibration anchors (excluding very close points to be replaced)
  const nearCharThreshold = Math.max(120, Math.round(docContent.length * 0.008));
  const sorted = [...existing]
    .filter((a) => Math.abs(a.charOffset - safeOffset) > nearCharThreshold && Math.abs(a.timeSec - safeTime) > 3)
    .sort((a, b) => a.charOffset - b.charOffset);

  let lower: AudioCalibrationAnchor | null = null;
  let upper: AudioCalibrationAnchor | null = null;
  for (const a of sorted) {
    if (a.charOffset < safeOffset) lower = a;
    else if (a.charOffset > safeOffset && !upper) upper = a;
  }

  if (lower) {
    const dt = safeTime - lower.timeSec;
    const dw = wNew - charOffsetToSpokenWeight(profile, lower.charOffset);
    if (dt <= 0.8 || dw <= 0) {
      return { accepted: false, anchors: existing };
    }
    const speed = dw / dt;
    if (speed < minLocalSpeed || speed > maxLocalSpeed) {
      return { accepted: false, anchors: existing };
    }
  } else {
    // No earlier anchor yet: tolerate podcast/audiobook intros while rejecting huge wrong-page jumps
    const speedFromStart = wNew / safeTime;
    if (speedFromStart > maxLocalSpeed) {
      return { accepted: false, anchors: existing };
    }
    const linearExpectedSec = (wNew / profile.totalWeight) * durationSec;
    const maxAllowedDriftSec = Math.max(240, durationSec * 0.25);
    if (Math.abs(safeTime - linearExpectedSec) > maxAllowedDriftSec) {
      return { accepted: false, anchors: existing };
    }
  }

  if (upper) {
    const dt = upper.timeSec - safeTime;
    const dw = charOffsetToSpokenWeight(profile, upper.charOffset) - wNew;
    if (dt <= 0.8 || dw <= 0) {
      return { accepted: false, anchors: existing };
    }
    const speed = dw / dt;
    if (speed < minLocalSpeed || speed > maxLocalSpeed) {
      return { accepted: false, anchors: existing };
    }
  } else {
    const remTime = durationSec - safeTime;
    const remWeight = profile.totalWeight - wNew;
    if (remTime > 1 && remWeight / remTime > maxLocalSpeed) {
      return { accepted: false, anchors: existing };
    }
  }

  const nextAnchors = upsertCalibrationAnchor(existing, docContent, safeOffset, safeTime);
  return { accepted: true, anchors: nextAnchors };
}

/**
 * Relocate saved calibration anchors if the document text was edited.
 */
export function relocateAudioAnchorsAfterEdit(
  anchors: AudioCalibrationAnchor[],
  newContent: string
): AudioCalibrationAnchor[] {
  if (!newContent || anchors.length === 0) return anchors;
  return anchors
    .map((a) => {
      if (!a.anchorText) {
        return { ...a, charOffset: Math.min(newContent.length, Math.max(0, a.charOffset)) };
      }
      const res = relocateCharOffsetByAnchor(newContent, a.charOffset, a.anchorText);
      return {
        ...a,
        charOffset: res.matched
          ? res.offset
          : Math.min(newContent.length, Math.max(0, a.charOffset)),
      };
    })
    .sort((a, b) => a.charOffset - b.charOffset);
}

export function formatAudioTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? Math.floor(seconds) : 0);
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (h > 0) {
    return `${h}:${pad(m)}:${pad(s)}`;
  }
  return `${pad(m)}:${pad(s)}`;
}

export function getAlignmentModeLabel(binding: DocAudioBinding | null): string {
  if (!binding) return '未绑定';
  const hasSub = Boolean(binding.subtitleAnchors && binding.subtitleAnchors.length >= 2);
  const calCount = binding.calibrationAnchors?.length ?? 0;
  if (hasSub && calCount > 0) return `字幕 + ${calCount} 处校准`;
  if (hasSub) return `字幕精准对齐`;
  if (calCount > 0) return `已校准 ${calCount} 处`;
  return '字数估算（可点「对齐此处」校准）';
}

// ============================================================================
// Offline Sentence Boundary Extraction & Sentence-Level Step Navigation
// ============================================================================

const sentenceCache: Array<{ content: string; starts: number[] }> = [];
const MAX_SENTENCE_CACHE = 4;

const ENGLISH_ABBREV_RE =
  /(?:^|[\s([{"'“‘])(mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|eg|ie|e\.g|i\.e|fig|no|vol|ch|pp|inc|ltd|co|u\.s|u\.k)$/i;

function isClosingPunct(ch: string): boolean {
  return (
    ch === '"' ||
    ch === "'" ||
    ch === '”' ||
    ch === '’' ||
    ch === '」' ||
    ch === '』' ||
    ch === '）' ||
    ch === ')' ||
    ch === '》' ||
    ch === '】' ||
    ch === ']'
  );
}

function skipLeadingNonSpoken(content: string, pos: number): number {
  const len = content.length;
  let i = pos;
  while (i < len) {
    const ch = content[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\u3000') {
      i++;
      continue;
    }
    // Skip markdown heading/blockquote/bullet prefixes at line start
    if (i === 0 || content[i - 1] === '\n') {
      if (ch === '#' || ch === '>') {
        while (i < len && (content[i] === '#' || content[i] === '>' || content[i] === ' ')) {
          i++;
        }
        continue;
      }
      if ((ch === '-' || ch === '*' || ch === '+') && content[i + 1] === ' ') {
        i += 2;
        continue;
      }
    }
    break;
  }
  return i;
}

function countSpokenUnits(slice: string): number {
  let count = 0;
  for (let i = 0; i < slice.length; i++) {
    const code = slice.charCodeAt(i);
    if (isCjkCode(code)) count += 1;
    else if (isLatinOrDigitCode(code)) count += 0.35;
  }
  return count;
}

/**
 * Extract sorted character start offsets of spoken sentences in a document (CJK + English + Markdown).
 */
export function getDocSentenceStarts(content: string): number[] {
  if (!content) return [0];
  for (let i = 0; i < sentenceCache.length; i++) {
    if (sentenceCache[i].content === content) {
      const hit = sentenceCache[i];
      if (i > 0) {
        sentenceCache.splice(i, 1);
        sentenceCache.unshift(hit);
      }
      return hit.starts;
    }
  }

  const len = content.length;
  const rawStarts: number[] = [];
  const firstStart = skipLeadingNonSpoken(content, 0);
  if (firstStart < len) {
    rawStarts.push(firstStart);
  } else {
    return [0];
  }

  let i = firstStart;
  let inCodeFence = false;

  while (i < len) {
    if ((i === 0 || content[i - 1] === '\n') && content.startsWith('```', i)) {
      inCodeFence = !inCodeFence;
      const nl = content.indexOf('\n', i);
      i = nl === -1 ? len : nl + 1;
      continue;
    }
    if (inCodeFence) {
      i++;
      continue;
    }

    // Skip markdown image syntax ![alt](url)
    if (content[i] === '!' && content[i + 1] === '[') {
      const cb = content.indexOf(']', i + 2);
      if (cb !== -1 && content[cb + 1] === '(') {
        const cp = content.indexOf(')', cb + 2);
        if (cp !== -1 && cp - i < 512) {
          i = cp + 1;
          continue;
        }
      }
    }

    const ch = content[i];
    let isBoundary = false;

    if (ch === '\n') {
      isBoundary = true;
    } else if (ch === '。' || ch === '！' || ch === '？' || ch === '…') {
      // Consume repeated terminators (e.g. ……, ？！) and closing quotes
      while (
        i + 1 < len &&
        (content[i + 1] === '。' ||
          content[i + 1] === '！' ||
          content[i + 1] === '？' ||
          content[i + 1] === '…' ||
          isClosingPunct(content[i + 1]))
      ) {
        i++;
      }
      isBoundary = true;
    } else if (ch === '.' || ch === '!' || ch === '?') {
      const nextCh = content[i + 1] ?? '';
      const prevCh = i > 0 ? content[i - 1] : '';
      const isDecimal = ch === '.' && /\d/.test(prevCh) && /\d/.test(nextCh);
      const isEllipsis = ch === '.' && nextCh === '.';
      if (!isDecimal && !isEllipsis) {
        const lookback = content.slice(Math.max(0, i - 16), i);
        const isAbbrev = ch === '.' && ENGLISH_ABBREV_RE.test(lookback);
        if (!isAbbrev) {
          let j = i;
          while (j + 1 < len && (content[j + 1] === '!' || content[j + 1] === '?' || isClosingPunct(content[j + 1]))) {
            j++;
          }
          const after = content[j + 1] ?? '';
          if (
            j + 1 >= len ||
            after === ' ' ||
            after === '\t' ||
            after === '\n' ||
            after === '\r' ||
            isCjkCode(after.charCodeAt(0))
          ) {
            i = j;
            isBoundary = true;
          }
        }
      }
    }

    if (isBoundary) {
      const nextStart = skipLeadingNonSpoken(content, i + 1);
      if (nextStart < len) {
        const prevStart = rawStarts[rawStarts.length - 1];
        // Merge ultra-tiny non-sentence fragments (< 3 spoken units) so every click steps a real sentence
        if (countSpokenUnits(content.slice(prevStart, nextStart)) >= 3) {
          rawStarts.push(nextStart);
        }
      }
      i = Math.max(i + 1, nextStart);
      continue;
    }

    i++;
  }

  const starts = rawStarts.length > 0 ? rawStarts : [0];
  sentenceCache.unshift({ content, starts });
  if (sentenceCache.length > MAX_SENTENCE_CACHE) {
    sentenceCache.pop();
  }
  return starts;
}

export interface SentenceStepResult {
  targetTimeSec: number;
  targetCharOffset: number;
  sentenceIndex?: number;
}

export interface ActiveSubtitleAnchorRange {
  startOffset: number;
  endOffset: number;
  cueIndex: number;
}

/**
 * Given exact subtitle/transcription timestamp anchors, find the document character range
 * currently being spoken at `currentTimeSec` in O(log n). Returns null when fewer than 2
 * exact timestamp anchors are available.
 */
export function getActiveSubtitleAnchorRange(
  docContent: string,
  currentTimeSec: number,
  binding?: AlignmentBindingInput | null
): ActiveSubtitleAnchorRange | null {
  const subAnchors = binding?.subtitleAnchors;
  if (!docContent || !subAnchors || subAnchors.length < 2) return null;
  const safeNow = Math.max(0, Number.isFinite(currentTimeSec) ? currentTimeSec : 0);

  let lo = 0;
  let hi = subAnchors.length - 1;
  let curIdx = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (subAnchors[mid].timeSec <= safeNow + 0.08) {
      curIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  const maxLen = docContent.length;
  let rawStart = Math.max(0, Math.min(maxLen, subAnchors[curIdx].charOffset));
  const isLastAnchor = curIdx + 1 >= subAnchors.length;
  let rawEnd = !isLastAnchor
    ? Math.max(rawStart, Math.min(maxLen, subAnchors[curIdx + 1].charOffset))
    : maxLen;

  // Estimate median raw chars/sec from nearby anchors to safely bound the final anchor tail
  // and provide a realistic duration when subdividing an abnormally long trailing span.
  const estimateMedianCharsPerSec = (): number => {
    const rates: number[] = [];
    const startI = Math.max(1, subAnchors.length - 40);
    for (let i = startI; i < subAnchors.length; i++) {
      const dt = subAnchors[i].timeSec - subAnchors[i - 1].timeSec;
      const dc = subAnchors[i].charOffset - subAnchors[i - 1].charOffset;
      if (dt >= 0.4 && dc >= 2) {
        const r = dc / dt;
        if (r >= 1.2 && r <= 24) rates.push(r);
      }
    }
    if (rates.length === 0) return 4.5;
    rates.sort((a, b) => a - b);
    return Math.max(1.8, Math.min(16, rates[rates.length >> 1]));
  };

  const isTermAt = (text: string, idx: number): boolean => {
    const ch = text[idx];
    if (ch === '。' || ch === '！' || ch === '？' || ch === '…' || ch === '!' || ch === '?') {
      return true;
    }
    if (ch === '.') {
      const prev = idx > 0 ? text[idx - 1] : '';
      const next = idx + 1 < text.length ? text[idx + 1] : '';
      if (/\d/.test(prev) && /\d/.test(next)) return false;
      if (next === '.') return false;
      if (!next || /[\s"'”’」』）)]/.test(next)) return true;
    }
    return false;
  };
  const isClosingCh = (ch: string): boolean => /["'”’」』）)]/.test(ch);

  // Prevent the final anchor from lighting up entire unmatched trailing paragraphs/appendices
  if (isLastAnchor && rawEnd > rawStart) {
    const medianRate = estimateMedianCharsPerSec();
    const maxTailChars = Math.min(220, Math.max(48, Math.round(medianRate * 12)));
    const blankLineMatch = /\r?\n[ \t]*\r?\n/.exec(docContent.slice(rawStart, Math.min(maxLen, rawStart + maxTailChars + 40)));
    if (blankLineMatch && blankLineMatch.index > 0) {
      rawEnd = Math.min(rawEnd, rawStart + blankLineMatch.index);
    }
    if (rawEnd - rawStart > maxTailChars) {
      let cap = rawStart + maxTailChars;
      // Prefer snapping forward up to 36 chars to end cleanly on sentence punctuation
      const searchLim = Math.min(rawEnd, cap + 36);
      let snapped = -1;
      for (let k = cap; k < searchLim; k++) {
        if (docContent[k] === '\n' || docContent[k] === '\r') {
          snapped = k;
          break;
        }
        if (isTermAt(docContent, k)) {
          snapped = k + 1;
          while (snapped < searchLim && isClosingCh(docContent[snapped])) snapped++;
          break;
        }
      }
      rawEnd = snapped > rawStart ? snapped : cap;
    }
  }

  // Strictly preserve the exact timestamp-to-text span; trim leading/trailing whitespace & newlines.
  while (rawStart < rawEnd && /\s/.test(docContent[rawStart])) {
    rawStart++;
  }
  while (rawEnd > rawStart && /\s/.test(docContent[rawEnd - 1])) {
    rawEnd--;
  }

  // Fallback for degenerate/duplicate anchor offsets
  if (rawEnd <= rawStart) {
    const fallbackStart = skipLeadingWhitespaceOffset(docContent, subAnchors[curIdx].charOffset);
    if (fallbackStart >= maxLen) return null;
    rawStart = fallbackStart;
    rawEnd = Math.min(maxLen, fallbackStart + 1);
  }

  const cueStartSec = Math.max(0, subAnchors[curIdx].timeSec);
  const cueEndSec = !isLastAnchor
    ? Math.max(cueStartSec, subAnchors[curIdx + 1].timeSec)
    : cueStartSec + Math.max(2.0, (rawEnd - rawStart) / estimateMedianCharsPerSec());
  const cueDurSec = Math.max(0, cueEndSec - cueStartSec);
  const spanLen = rawEnd - rawStart;

  // Normal short anchors remain 100% untouched (strict exact timestamp-to-text mapping).
  if (spanLen <= 55 && cueDurSec <= 8.0) {
    return { startOffset: rawStart, endOffset: rawEnd, cueIndex: curIdx };
  }

  // Abnormally long cue (e.g. merged ASR segment or unmatched gap): dynamically subdivide
  // at runtime using spoken-character weight and natural punctuation/newline boundaries.
  // Stored real anchors are never mutated, and drift resets completely at the next real anchor.
  const sliceText = docContent.slice(rawStart, rawEnd);
  const clauses: Array<{ start: number; end: number; weight: number }> = [];

  const pushClause = (s: number, e: number) => {
    let cs = s;
    let ce = e;
    while (cs < ce && /\s/.test(sliceText[cs])) cs++;
    while (ce > cs && /\s/.test(sliceText[ce - 1])) ce--;
    if (ce <= cs) return;
    let w = 0;
    for (let k = cs; k < ce; k++) {
      const code = sliceText.charCodeAt(k);
      if (
        (code >= 0x4e00 && code <= 0x9fff) ||
        (code >= 0x3400 && code <= 0x4dbf) ||
        (code >= 0x3040 && code <= 0x30ff) ||
        (code >= 0xac00 && code <= 0xd7af)
      ) {
        w += 1;
      } else if (
        (code >= 48 && code <= 57) ||
        (code >= 65 && code <= 90) ||
        (code >= 97 && code <= 122)
      ) {
        w += 0.42;
      }
    }
    clauses.push({ start: rawStart + cs, end: rawStart + ce, weight: Math.max(0.5, w) });
  };

  // Pass 1: split on newlines and sentence terminators
  const rawSentParts: Array<{ s: number; e: number }> = [];
  let partStart = 0;
  for (let i = 0; i < sliceText.length; i++) {
    const ch = sliceText[i];
    if (ch === '\n' || ch === '\r') {
      rawSentParts.push({ s: partStart, e: i });
      partStart = i + 1;
      continue;
    }
    if (isTermAt(sliceText, i)) {
      let endIdx = i + 1;
      while (endIdx < sliceText.length && isClosingCh(sliceText[endIdx])) {
        endIdx++;
      }
      rawSentParts.push({ s: partStart, e: endIdx });
      i = endIdx - 1;
      partStart = endIdx;
    }
  }
  if (partStart < sliceText.length) {
    rawSentParts.push({ s: partStart, e: sliceText.length });
  }

  // Pass 2: split overly long sentence parts further at clause punctuation (，；：、,;:)
  for (const part of rawSentParts) {
    if (part.e - part.s <= 42) {
      pushClause(part.s, part.e);
      continue;
    }
    let subStart = part.s;
    for (let i = part.s; i < part.e; i++) {
      const ch = sliceText[i];
      if ('，；：、,;:'.includes(ch) && i - subStart >= 8) {
        let endIdx = i + 1;
        while (endIdx < part.e && isClosingCh(sliceText[endIdx])) endIdx++;
        pushClause(subStart, endIdx);
        i = endIdx - 1;
        subStart = endIdx;
      }
    }
    if (subStart < part.e) {
      pushClause(subStart, part.e);
    }
  }

  // Merge tiny fragment (< 6 chars) with neighbor so highlights don't flicker on 1-2 chars
  const mergedClauses: Array<{ start: number; end: number; weight: number }> = [];
  for (const c of clauses) {
    const len = c.end - c.start;
    if (mergedClauses.length > 0 && len < 6) {
      const prev = mergedClauses[mergedClauses.length - 1];
      if (c.start - prev.end <= 4 && c.end - prev.start <= 58) {
        prev.end = c.end;
        prev.weight += c.weight;
        continue;
      }
    }
    mergedClauses.push({ ...c });
  }

  if (mergedClauses.length >= 2) {
    const totalWeight = mergedClauses.reduce((acc, c) => acc + c.weight, 0);
    const frac = cueDurSec > 0.1 ? Math.max(0, Math.min(0.9999, (safeNow - cueStartSec) / cueDurSec)) : 0;
    const targetWeight = totalWeight * frac;
    let acc = 0;
    let chosen = mergedClauses[mergedClauses.length - 1];
    for (const c of mergedClauses) {
      acc += c.weight;
      if (targetWeight <= acc) {
        chosen = c;
        break;
      }
    }
    return { startOffset: chosen.start, endOffset: chosen.end, cueIndex: curIdx };
  }

  // Fallback for huge unpunctuated spans (>120 chars): moving ~42-char window snapped to word boundaries
  if (spanLen > 120 && cueDurSec > 0.1) {
    const winChars = 42;
    const frac = Math.max(0, Math.min(1, (safeNow - cueStartSec) / cueDurSec));
    const maxStart = Math.max(rawStart, rawEnd - winChars);
    let winStart = Math.round(rawStart + (maxStart - rawStart) * frac);
    let winEnd = Math.min(rawEnd, winStart + winChars);
    // Avoid slicing ASCII words in half
    while (winStart > rawStart && /[a-zA-Z0-9]/.test(docContent[winStart]) && /[a-zA-Z0-9]/.test(docContent[winStart - 1])) {
      winStart--;
    }
    while (winEnd < rawEnd && /[a-zA-Z0-9]/.test(docContent[winEnd - 1]) && /[a-zA-Z0-9]/.test(docContent[winEnd])) {
      winEnd++;
    }
    while (winStart < winEnd && /\s/.test(docContent[winStart])) winStart++;
    while (winEnd > winStart && /\s/.test(docContent[winEnd - 1])) winEnd--;
    if (winEnd > winStart) {
      return { startOffset: winStart, endOffset: winEnd, cueIndex: curIdx };
    }
  }

  return { startOffset: rawStart, endOffset: rawEnd, cueIndex: curIdx };
}

/**
 * Compute the start timestamp (seconds) of the sentence currently being spoken at `currentTimeSec`.
 * Never advances forward past `currentTimeSec`.
 */
export function getCurrentSentenceStartTime(
  docContent: string,
  currentTimeSec: number,
  durationSec: number,
  binding?: AlignmentBindingInput | null
): number {
  const safeDuration = Math.max(0, Number.isFinite(durationSec) ? durationSec : 0);
  const safeNow = Math.max(0, Number.isFinite(currentTimeSec) ? currentTimeSec : 0);
  if (safeNow <= 0.1) return 0;

  // Tier 1: Subtitle anchors give exact sentence cue start times
  const subAnchors = binding?.subtitleAnchors;
  if (subAnchors && subAnchors.length >= 2) {
    let curIdx = 0;
    for (let i = 0; i < subAnchors.length; i++) {
      if (subAnchors[i].timeSec <= safeNow + 0.15) {
        curIdx = i;
      } else {
        break;
      }
    }
    return Math.max(0, Math.min(safeNow, subAnchors[curIdx].timeSec));
  }

  // Tier 2 & 3: Document sentence boundaries mapped through spoken-weight & calibration anchors
  if (!docContent || safeDuration <= 0) {
    return safeNow;
  }

  const starts = getDocSentenceStarts(docContent);
  const curCharOffset = audioTimeToCharOffset(docContent, safeNow, safeDuration, binding);

  let lo = 0;
  let hi = starts.length - 1;
  let curIdx = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= curCharOffset) {
      curIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  const startSec = charOffsetToAudioTime(docContent, starts[curIdx], safeDuration, binding);
  return Math.max(0, Math.min(safeNow, startSec));
}

/**
 * Relative seek (e.g. -10s / +30s) with guarded snapping to sentence start:
 * - Rewind (deltaSec < 0): snaps back to the start of the sentence containing `rawTarget`,
 *   only if extra rewind <= 8s (bounded within [|delta|, |delta|+8]s) and strictly earlier than `currentTimeSec - 1s`.
 * - Forward (deltaSec > 0): snaps to the nearest sentence start around `rawTarget` (either start of
 *   the sentence containing `rawTarget` or the next sentence start), only if within ±8s of `rawTarget`,
 *   strictly advancing meaningfully forward, and within playable audio bounds.
 * - Falls back cleanly to exact `rawTarget` whenever no sentence start satisfies the guards
 *   (preventing stalls, reverse jumps, or excessive jumps on long/unpunctuated paragraphs).
 */
export function seekRelativeSnappedToSentenceStart(
  docContent: string,
  currentTimeSec: number,
  durationSec: number,
  deltaSec: number,
  binding?: AlignmentBindingInput | null
): number {
  const safeDuration = Math.max(0, Number.isFinite(durationSec) ? durationSec : 0);
  const safeNow = Math.max(0, Number.isFinite(currentTimeSec) ? currentTimeSec : 0);
  if (!Number.isFinite(deltaSec) || deltaSec === 0) {
    return safeNow;
  }

  const maxPlayableSec =
    safeDuration > 0 ? Math.max(0, safeDuration - 1.0) : Number.POSITIVE_INFINITY;
  const rawTarget = Math.max(0, Math.min(maxPlayableSec, safeNow + deltaSec));

  if (rawTarget <= 0.1) {
    return 0;
  }

  const MAX_SNAP_WINDOW_SEC = 8.0;
  let prevStartSec: number | null = null;
  let nextStartSec: number | null = null;

  // Tier 1: Subtitle anchors give exact cue start times
  const subAnchors = binding?.subtitleAnchors;
  if (subAnchors && subAnchors.length >= 2) {
    let curIdx = 0;
    for (let i = 0; i < subAnchors.length; i++) {
      if (subAnchors[i].timeSec <= rawTarget + 0.15) {
        curIdx = i;
      } else {
        break;
      }
    }
    prevStartSec = Math.max(0, Math.min(rawTarget, subAnchors[curIdx].timeSec));
    if (curIdx + 1 < subAnchors.length) {
      nextStartSec = subAnchors[curIdx + 1].timeSec;
    }
  } else if (docContent && safeDuration > 0) {
    // Tier 2 & 3: Document sentence boundaries mapped via spoken-weight & calibration anchors
    const starts = getDocSentenceStarts(docContent);
    const targetCharOffset = audioTimeToCharOffset(docContent, rawTarget, safeDuration, binding);

    let lo = 0;
    let hi = starts.length - 1;
    let curIdx = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (starts[mid] <= targetCharOffset) {
        curIdx = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    prevStartSec = Math.max(
      0,
      Math.min(rawTarget, charOffsetToAudioTime(docContent, starts[curIdx], safeDuration, binding))
    );

    let nextIdx = curIdx + 1;
    while (nextIdx < starts.length) {
      const candidateSec = charOffsetToAudioTime(docContent, starts[nextIdx], safeDuration, binding);
      if (candidateSec > rawTarget + 0.05) {
        nextStartSec = candidateSec;
        break;
      }
      nextIdx++;
    }
  } else {
    return rawTarget;
  }

  if (deltaSec < 0) {
    if (
      prevStartSec !== null &&
      rawTarget - prevStartSec <= MAX_SNAP_WINDOW_SEC &&
      prevStartSec < safeNow - 1.0
    ) {
      return Math.max(0, Math.min(maxPlayableSec, prevStartSec));
    }
    return rawTarget;
  }

  // deltaSec > 0: pick closest sentence start around rawTarget that moves meaningfully forward
  const minForwardTarget = safeNow + Math.min(5.0, deltaSec * 0.5);
  const candidates: number[] = [];
  if (prevStartSec !== null) candidates.push(prevStartSec);
  if (nextStartSec !== null) candidates.push(nextStartSec);

  let best: number | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const cand of candidates) {
    if (cand <= minForwardTarget) continue;
    if (cand > maxPlayableSec) continue;
    const dist = Math.abs(cand - rawTarget);
    if (dist > MAX_SNAP_WINDOW_SEC) continue;
    if (dist < bestDist) {
      bestDist = dist;
      best = cand;
    }
  }

  return best !== null ? best : rawTarget;
}

/**
 * Estimate the typical (median) spoken sentence duration in audio-timeline seconds for a document.
 * Even when podcast ads shift absolute timestamps, a document's median sentence duration remains
 * a reliable soft reference to distinguish full sentence breaks from brief mid-sentence pauses.
 */
export function estimateTypicalSentenceDurationSec(
  docContent: string,
  durationSec: number
): number {
  const DEFAULT_SEC = 4.2;
  const safeDur = Math.max(0, Number.isFinite(durationSec) ? durationSec : 0);
  if (!docContent || docContent.length < 40 || safeDur < 10) {
    return DEFAULT_SEC;
  }

  const starts = getDocSentenceStarts(docContent);
  if (starts.length < 3) {
    return DEFAULT_SEC;
  }

  const totalSentences = starts.length;
  const stride = Math.max(1, Math.floor(totalSentences / 200));
  const lengths: number[] = [];

  for (let i = 0; i < totalSentences; i += stride) {
    const start = starts[i];
    const end = i + 1 < totalSentences ? starts[i + 1] : docContent.length;
    const len = end - start;
    if (len >= 10) {
      lengths.push(len);
    }
  }

  if (lengths.length < 3) {
    return DEFAULT_SEC;
  }

  lengths.sort((a, b) => a - b);
  const medianChars = lengths[Math.floor(lengths.length * 0.5)];
  const estSec = (medianChars / Math.max(1, docContent.length)) * safeDur;
  if (!Number.isFinite(estSec) || estSec <= 0) {
    return DEFAULT_SEC;
  }
  return Math.max(2.6, Math.min(8.5, estSec));
}

/**
 * Step playback backward (-1 = previous sentence) or forward (+1 = next sentence).
 * Uses aligned subtitle cue boundaries directly when available, otherwise uses offline
 * document sentence boundaries mapped through the spoken-weight & calibration engine.
 */
export function stepAudioBySentence(
  docContent: string,
  currentTimeSec: number,
  durationSec: number,
  direction: -1 | 1,
  binding?: AlignmentBindingInput | null,
  options?: { anchorSentenceIndex?: number }
): SentenceStepResult {
  const safeDuration = Math.max(0, Number.isFinite(durationSec) ? durationSec : 0);
  const safeNow = Math.max(0, Number.isFinite(currentTimeSec) ? currentTimeSec : 0);
  const hasBurstAnchor = typeof options?.anchorSentenceIndex === 'number';

  // Tier 1: If subtitle anchors exist, step directly between aligned subtitle sentences
  const subAnchors = binding?.subtitleAnchors;
  if (subAnchors && subAnchors.length >= 2) {
    let curIdx = 0;
    if (hasBurstAnchor) {
      curIdx = Math.max(0, Math.min(subAnchors.length - 1, options!.anchorSentenceIndex!));
    } else {
      // Only use forward lookahead when stepping forward; when stepping backward, strictly locate current sentence
      const lookupTolerance = direction === 1 ? 0.35 : 0;
      for (let i = 0; i < subAnchors.length; i++) {
        if (subAnchors[i].timeSec <= safeNow + lookupTolerance) {
          curIdx = i;
        } else {
          break;
        }
      }
    }

    if (direction === 1) {
      let nextIdx = Math.min(subAnchors.length - 1, curIdx + 1);
      if (!hasBurstAnchor) {
        while (
          nextIdx + 1 < subAnchors.length &&
          subAnchors[nextIdx].timeSec - safeNow < 0.45
        ) {
          nextIdx++;
        }
      }
      const target = subAnchors[nextIdx];
      return {
        targetTimeSec: Math.min(safeDuration > 0 ? safeDuration : target.timeSec, target.timeSec),
        targetCharOffset: target.charOffset,
        sentenceIndex: nextIdx,
      };
    } else {
      let prevIdx = Math.max(0, curIdx - 1);
      if (!hasBurstAnchor) {
        while (prevIdx > 0 && safeNow - subAnchors[prevIdx].timeSec < 1.2) {
          prevIdx--;
        }
      }
      const target = subAnchors[prevIdx];
      return {
        targetTimeSec: Math.max(0, target.timeSec),
        targetCharOffset: target.charOffset,
        sentenceIndex: prevIdx,
      };
    }
  }

  // Tier 2 & 3: Use document sentence boundaries mapped through spoken-weight & calibration anchors
  if (!docContent || safeDuration <= 0) {
    const fallbackSec = Math.max(0, Math.min(safeDuration, safeNow + direction * 5));
    return { targetTimeSec: fallbackSec, targetCharOffset: 0 };
  }

  const starts = getDocSentenceStarts(docContent);
  let curIdx = 0;

  if (hasBurstAnchor) {
    curIdx = Math.max(0, Math.min(starts.length - 1, options!.anchorSentenceIndex!));
  } else {
    const curCharOffset = audioTimeToCharOffset(docContent, safeNow, safeDuration, binding);

    // Binary search current sentence index
    let lo = 0;
    let hi = starts.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (starts[mid] <= curCharOffset) {
        curIdx = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    // Only snap forward to the next sentence when stepping forward; never shift forward when stepping backward
    if (
      direction === 1 &&
      curIdx + 1 < starts.length &&
      starts[curIdx + 1] - curCharOffset <= PROFILE_STEP
    ) {
      const nextStartTime = charOffsetToAudioTime(
        docContent,
        starts[curIdx + 1],
        safeDuration,
        binding
      );
      if (Math.abs(nextStartTime - safeNow) <= 0.45) {
        curIdx += 1;
      }
    }
  }

  if (direction === 1) {
    let nextIdx = Math.min(starts.length - 1, curIdx + 1);
    let targetOffset = starts[nextIdx];
    let targetSec = charOffsetToAudioTime(docContent, targetOffset, safeDuration, binding);
    if (!hasBurstAnchor) {
      while (nextIdx + 1 < starts.length && targetSec - safeNow < 0.5) {
        nextIdx++;
        targetOffset = starts[nextIdx];
        targetSec = charOffsetToAudioTime(docContent, targetOffset, safeDuration, binding);
      }
    }
    return {
      targetTimeSec: Math.min(safeDuration, targetSec),
      targetCharOffset: targetOffset,
      sentenceIndex: nextIdx,
    };
  } else {
    let prevIdx = Math.max(0, curIdx - 1);
    let targetOffset = starts[prevIdx];
    let targetSec = charOffsetToAudioTime(docContent, targetOffset, safeDuration, binding);
    if (!hasBurstAnchor) {
      // Guarantee moving cleanly into the previous sentence instead of replaying the current sentence's start
      while (prevIdx > 0 && safeNow - targetSec < 1.2) {
        prevIdx--;
        targetOffset = starts[prevIdx];
        targetSec = charOffsetToAudioTime(docContent, targetOffset, safeDuration, binding);
      }
    }
    // Slight 0.3s pre-roll buffer in offline estimation prevents clipping the first syllable of the previous sentence
    const bufferedSec = prevIdx === 0 ? 0 : Math.max(0, targetSec - 0.3);
    return {
      targetTimeSec: bufferedSec,
      targetCharOffset: targetOffset,
      sentenceIndex: prevIdx,
    };
  }
}

// ============================================================================
// Multi-Track Audiobook Sorting & Unified Virtual Timeline Utilities
// ============================================================================

const SUPPORTED_AUDIO_EXTENSIONS = new Set([
  '.mp3',
  '.m4a',
  '.m4b',
  '.ogg',
  '.opus',
  '.aac',
  '.flac',
  '.wav',
  '.wma',
  '.webm',
  '.amr',
  '.3gp',
]);

export function isSupportedAudioFileName(fileName: string, mimeType?: string): boolean {
  const trimmed = (fileName || '').trim();
  if (!trimmed || trimmed.startsWith('.')) return false;
  const dot = trimmed.lastIndexOf('.');
  if (dot >= 0) {
    const ext = trimmed.slice(dot).toLowerCase();
    if (SUPPORTED_AUDIO_EXTENSIONS.has(ext)) return true;
  }
  const lm = (mimeType || '').toLowerCase();
  return lm.startsWith('audio/') || lm === 'application/ogg';
}

const CN_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const CN_UNITS: Record<string, number> = {
  十: 10,
  百: 100,
  千: 1000,
  万: 10000,
};

function parseChineseNumeral(raw: string): number | null {
  if (!raw) return null;
  let total = 0;
  let section = 0;
  let current = 0;
  let hasAny = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch in CN_DIGITS) {
      current = CN_DIGITS[ch];
      hasAny = true;
    } else if (ch in CN_UNITS) {
      const unit = CN_UNITS[ch];
      hasAny = true;
      if (unit === 10000) {
        section = (section + current) * unit;
        total += section;
        section = 0;
        current = 0;
      } else {
        if (current === 0 && unit === 10 && section === 0) {
          current = 1;
        }
        section += current * unit;
        current = 0;
      }
    } else {
      return null;
    }
  }
  if (!hasAny) return null;
  return total + section + current;
}

const CN_CHAPTER_PATTERN = /(第|卷|部|集|回|章|节|篇|册|辑|话)\s*([零〇一二两三四五六七八九十百千万]+)/g;

function normalizeForNaturalSort(raw: string): string {
  return (raw || '').replace(CN_CHAPTER_PATTERN, (match, prefix: string, numStr: string) => {
    const n = parseChineseNumeral(numStr);
    if (n === null || !Number.isFinite(n)) return match;
    return `${prefix}${n}`;
  });
}

const naturalCollator =
  typeof Intl !== 'undefined' && typeof Intl.Collator === 'function'
    ? new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' })
    : null;

export function compareAudioTrackNames(a: string, b: string): number {
  const na = normalizeForNaturalSort(a);
  const nb = normalizeForNaturalSort(b);
  if (naturalCollator) {
    const cmp = naturalCollator.compare(na, nb);
    if (cmp !== 0) return cmp;
  }
  return na.localeCompare(nb);
}

export function sortAudioTracksNaturally<T extends { fileName: string; relativePath?: string }>(
  items: T[]
): T[] {
  return [...items].sort((a, b) =>
    compareAudioTrackNames(a.relativePath || a.fileName, b.relativePath || b.fileName)
  );
}

export function formatTrackShortTitle(fileName: string): string {
  const base = (fileName || '').trim().replace(/\.[^./\\]{1,6}$/, '');
  return base || fileName || '未命名曲目';
}

export function isMultiTrackBinding(binding: DocAudioBinding | null | undefined): boolean {
  return Boolean(binding?.tracks && binding.tracks.length > 1);
}

export function isFolderAudioBinding(binding: DocAudioBinding | null | undefined): boolean {
  return Boolean(binding?.folderTreeUri || binding?.folderName || (binding?.tracks && binding.tracks.length > 1));
}

export function getBindingTracks(binding: DocAudioBinding | null | undefined): AudioTrackItem[] {
  if (!binding) return [];
  if (Array.isArray(binding.tracks) && binding.tracks.length > 0) {
    return binding.tracks;
  }
  return [
    {
      id: 'single',
      uri: binding.uri,
      webBlobKey: binding.sourceType === 'web-idb' ? binding.docId : undefined,
      fileName: binding.fileName,
      mimeType: binding.mimeType,
      fileSize: binding.fileSize || 0,
      durationSec: binding.durationSec || 0,
      durationProbed: (binding.durationSec || 0) > 0,
    },
  ];
}

export interface VirtualAudioTimeline {
  totalDurationSec: number;
  trackStarts: number[];
  trackDurations: number[];
  allProbed: boolean;
}

const DEFAULT_BYTES_PER_SEC = 16000; // ~128 kbps fallback when estimating unprobed audiobook tracks

export function getVirtualTimeline(binding: DocAudioBinding | null | undefined): VirtualAudioTimeline {
  const tracks = getBindingTracks(binding);
  if (tracks.length === 0) {
    return { totalDurationSec: 0, trackStarts: [], trackDurations: [], allProbed: true };
  }

  // Compute observed average bitrate from already-probed tracks so unprobed estimates match the same audiobook
  let probedBytes = 0;
  let probedSec = 0;
  let allProbed = true;
  for (const t of tracks) {
    if (t.durationSec > 0) {
      if (t.fileSize > 0) {
        probedBytes += t.fileSize;
        probedSec += t.durationSec;
      }
    } else {
      allProbed = false;
    }
  }
  const bytesPerSec =
    probedBytes > 0 && probedSec > 10
      ? Math.max(4000, Math.min(256000, probedBytes / probedSec))
      : DEFAULT_BYTES_PER_SEC;

  const trackStarts: number[] = [];
  const trackDurations: number[] = [];
  let acc = 0;

  for (const t of tracks) {
    trackStarts.push(acc);
    let dur = t.durationSec > 0 ? t.durationSec : 0;
    if (dur <= 0) {
      if (t.fileSize > 0) {
        dur = Math.max(10, Math.round(t.fileSize / bytesPerSec));
      } else {
        dur = 60;
      }
    }
    trackDurations.push(dur);
    acc += dur;
  }

  // Preserve explicit single-track binding.durationSec if single track had 0 fileSize & 0 durationSec
  if (tracks.length === 1 && tracks[0].durationSec <= 0 && (!binding || binding.durationSec <= 0)) {
    return {
      totalDurationSec: 0,
      trackStarts: [0],
      trackDurations: [0],
      allProbed: false,
    };
  }

  return {
    totalDurationSec: acc,
    trackStarts,
    trackDurations,
    allProbed,
  };
}

export function trackPosToVirtualTime(
  binding: DocAudioBinding | null | undefined,
  trackIndex: number,
  trackTimeSec: number
): number {
  const tl = getVirtualTimeline(binding);
  if (tl.trackStarts.length === 0) return 0;
  const idx = Math.max(0, Math.min(tl.trackStarts.length - 1, Math.floor(trackIndex)));
  const safeLocal = Math.max(0, Number.isFinite(trackTimeSec) ? trackTimeSec : 0);
  const trackDur = tl.trackDurations[idx] || 0;
  const clampedLocal = trackDur > 0 ? Math.min(trackDur, safeLocal) : safeLocal;
  return tl.trackStarts[idx] + clampedLocal;
}

export function virtualTimeToTrackPos(
  binding: DocAudioBinding | null | undefined,
  virtualTimeSec: number
): { trackIndex: number; trackTimeSec: number } {
  const tl = getVirtualTimeline(binding);
  if (tl.trackStarts.length === 0) {
    return { trackIndex: 0, trackTimeSec: 0 };
  }
  const safeV = Math.max(
    0,
    tl.totalDurationSec > 0
      ? Math.min(tl.totalDurationSec, Number.isFinite(virtualTimeSec) ? virtualTimeSec : 0)
      : Math.max(0, Number.isFinite(virtualTimeSec) ? virtualTimeSec : 0)
  );
  for (let i = tl.trackStarts.length - 1; i >= 0; i--) {
    if (safeV >= tl.trackStarts[i]) {
      const local = Math.max(0, safeV - tl.trackStarts[i]);
      const dur = tl.trackDurations[i] || 0;
      return {
        trackIndex: i,
        trackTimeSec: dur > 0 ? Math.min(Math.max(0, dur - 0.5), local) : local,
      };
    }
  }
  return { trackIndex: 0, trackTimeSec: 0 };
}

