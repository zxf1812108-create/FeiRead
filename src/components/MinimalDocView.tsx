import React, {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { CloudDownload, Copy, Languages, Play, Volume2, Wifi } from 'lucide-react';
import { ArticleDoc, ReadingNote } from '../types';
import { extractLookupWord } from '../utils/mdict';
import { extractNoteAnchorText, getActiveNotes } from '../utils/notes';
import { isPureLatinQuotedBlock, splitLatinQuoteSegments } from '../utils/quoteTypography';
import { DocImageBlock, DocImagePreviewPayload } from './DocImageBlock';
import { DocImagePreviewModal } from './DocImagePreviewModal';
import { DocOutlineModal } from './DocOutlineModal';
import { TranslatePopover } from './TranslatePopover';
import { BlockNode, formatBytes, parseDocumentBlocks, TocItem } from '../utils/textParser';
import { PlaybackHighlightStyle } from '../utils/ttsService';
import { StorageDirectoryConfig } from '../utils/storage';
import {
  extractExactVisualLineText,
  findBlocksInClientYRange,
  findScrollTopForCharOffset,
  findTextHighlightBoxesForCharRange,
  findVisualLineBoxForCharOffset,
  resolveReadViewportCharOffset,
  TextHighlightBox,
} from '../utils/docAnchor';
import {
  hasNativeTouchTracking,
  NativeTouchPoint,
  setNativeVolumeKeyIntercept,
  subscribeNativeTouchMove,
  subscribeNativeTouchState,
  subscribeNativeVolumeKeys,
  VolumeKeyDirection,
} from '../utils/readerNative';
import { hyphenateEnglishWords } from '../utils/hyphenate';
import {
  compareDomPoints,
  DomRangePoints,
  domRangePointsEqual,
  expandRangeToFullSentences,
  getDragWordUnitAtViewportPoint,
  getSentenceRangeAtPoint,
  getSentenceRangeAtViewportPoint,
  getWordRangeAtViewportPoint,
  rangeToDomRangePoints,
  unionDomRanges,
} from '../utils/sentenceSelection';

export interface DocViewStateSnapshot {
  mode: 'read';
  scrollTop: number;
  charOffset: number;
  readProgress: number;
}

export interface DocReadMetrics {
  progress: number;
  progressDecimals: number;
  currentPage: number;
  totalPages: number;
}

export interface ScreenNoteAnchorContext {
  defaultAnchor: {
    charOffset: number;
    anchorText: string;
  };
  screenNoteIds: string[];
  defaultAnchorHasNote: boolean;
  defaultAnchorNoteId: string | null;
}

export interface MinimalDocViewHandle {
  captureTypographyAnchor: () => void;
  flushAndCaptureViewState: (options?: { finalizeCompletion?: boolean }) => DocViewStateSnapshot;
  turnPageDown: () => boolean;
  jumpToCharOffset: (charOffset: number) => void;
  getCurrentVisibleCharOffset: () => number;
  getVisibleCharOffsetRange: () => { start: number; end: number; isAtBottom: boolean };
  ensureCharOffsetVisible: (charOffset: number) => void;
  captureNoteAnchorContext: () => ScreenNoteAnchorContext | null;
  clearPopupsAndSelection: () => void;
  closeTopModal: () => boolean;
  clearSelectionIfActive: () => boolean;
  isOutlineOpen: () => boolean;
  openOutline: () => void;
  openSearch: () => void;
  getActiveSelectedText: () => string;
  getActiveSelectionRange: () => { text: string; startOffset: number } | null;
}

export type MdictPhraseProbeOutcome = 'hit' | 'prefix' | 'miss' | 'cancelled';

interface MinimalDocViewProps {
  doc: ArticleDoc;
  storageDir: StorageDirectoryConfig;
  docFolderName?: string | null;
  fontSize?: number;
  autoHyphenate?: boolean;
  hasActiveMdict?: boolean;
  isMdictPopupOpen?: boolean;
  isMdictLookupPending?: boolean;
  disableVolumeKeyPageTurn?: boolean;
  pendingBookmarkCharOffset?: number | null;
  onEnglishWordSelected?: (payload: { word: string; placement: 'top' | 'bottom' }) => void;
  onProbeMdictPhrase?: (payload: {
    phrase: string;
    placement: 'top' | 'bottom';
    isFinalRelease?: boolean;
  }) => Promise<MdictPhraseProbeOutcome>;
  onClearMdictLookup?: () => void;
  onMdictPopupReleased?: () => void;
  onCopyFeedback?: (copied: boolean) => void;
  onMdictPopupVolumeKey?: (direction: VolumeKeyDirection) => void;
  onViewStateChange: (state: DocViewStateSnapshot) => void;
  onReadProgressChange?: (progress: number) => void;
  onReadMetricsChange?: (metrics: DocReadMetrics) => void;
  onDocCompleted?: (docId: string) => void;
  onVisibleNotesChange?: (visibleNoteIds: string[]) => void;
  onOpenNoteFromMargin?: (noteId: string) => void;
  onQuickBookmarkTap?: () => void;
  onCenterTapAudioToggle?: () => void;
  onOutlineNavigate?: (origin: { charOffset: number; readProgress: number }) => void;
  onOverlayOpenChange?: (open: boolean) => void;
  onManualPageDown?: (payload: {
    prevPageStartOffset: number;
    newPageStartOffset: number;
  }) => void;
  onFetchRemoteBody: () => Promise<void>;
  onReturnToTree: () => void;
  showSpeakButton?: boolean;
  speakButtonLabel?: string;
  onSpeakSelectedText?: (text: string, startOffset?: number) => void;
  activeHighlightRange?: { start: number; end: number } | null;
  highlightStyle?: PlaybackHighlightStyle;
  followActiveHighlight?: boolean;
  forceFollowNonce?: number;
  onUserViewportNavigated?: (payload: {
    reason: 'page-up' | 'page-down' | 'scroll' | 'jump';
    visibleStartOffset: number;
    visibleEndOffset: number;
  }) => void;
}

interface CopyPopoverState {
  left: number;
  top: number;
  placement: 'above' | 'below';
  text: string;
}

interface VisualLine {
  top: number;
  bottom: number;
  text: string;
  isMedia?: boolean;
}

const DOC_LINE_HEIGHT = '1.62';
const DOC_LINE_HEIGHT_NUM = 1.62;
const VIRTUAL_THRESHOLD_BLOCKS = 200;
const CHUNK_SIZE = 40;
const OVERSCAN_CHUNKS = 3;

// Small LRU cache so reopening a large document from directory mode is instantaneous (0ms)
interface ParsedDocCacheEntry {
  docId: string;
  content: string;
  parsed: { blocks: BlockNode[]; toc: TocItem[] };
}
const parsedDocCache: ParsedDocCacheEntry[] = [];
const MAX_PARSED_CACHE = 4;

function getParsedDocumentCached(
  docId: string,
  content: string
): { blocks: BlockNode[]; toc: TocItem[] } {
  for (let i = 0; i < parsedDocCache.length; i++) {
    const entry = parsedDocCache[i];
    if (entry.docId === docId && entry.content === content) {
      if (i > 0) {
        parsedDocCache.splice(i, 1);
        parsedDocCache.unshift(entry);
      }
      return entry.parsed;
    }
  }
  const parsed = parseDocumentBlocks(content);
  parsedDocCache.unshift({ docId, content, parsed });
  if (parsedDocCache.length > MAX_PARSED_CACHE) {
    parsedDocCache.pop();
  }
  return parsed;
}

function findBlockIndexByCharOffset(blocks: BlockNode[], charOffset: number): number {
  const len = blocks.length;
  if (len === 0 || charOffset <= 0) return 0;
  let lo = 0;
  let hi = len - 1;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const b = blocks[mid];
    if (charOffset >= b.startOffset && charOffset <= b.endOffset) {
      return mid;
    }
    if (b.startOffset <= charOffset) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

function estimateWrappedLines(text: string, fontSize: number, availWidth: number): number {
  const safeWidth = Math.max(180, availWidth);
  const emPerLine = Math.max(10, safeWidth / Math.max(10, fontSize));
  const hardLines = text.split('\n');
  let total = 0;
  for (let i = 0; i < hardLines.length; i++) {
    const line = hardLines[i];
    if (!line) {
      total += 1;
      continue;
    }
    let visualEms = 0;
    for (let j = 0; j < line.length; j++) {
      visualEms += line.charCodeAt(j) > 255 ? 1.0 : 0.56;
    }
    total += Math.max(1, Math.ceil(visualEms / emPerLine));
  }
  return Math.max(1, total);
}

function estimateBlockHeight(block: BlockNode, fontSize: number, contentWidth: number): number {
  const linePx = fontSize * DOC_LINE_HEIGHT_NUM;
  const safeWidth = Math.max(240, contentWidth);
  switch (block.type) {
    case 'heading': {
      const lines = estimateWrappedLines(block.text, fontSize * 1.08, safeWidth);
      return Math.round(lines * linePx * 1.1 + 26);
    }
    case 'paragraph': {
      const lines = estimateWrappedLines(block.text, fontSize, safeWidth);
      return Math.round(lines * linePx + 12);
    }
    case 'blockquote': {
      const lines = estimateWrappedLines(block.text, fontSize * 0.94, safeWidth - 32);
      return Math.round(lines * linePx + 36);
    }
    case 'code': {
      const lineCount = Math.max(1, block.code.split('\n').length);
      return Math.round(lineCount * fontSize * 1.32 + 48);
    }
    case 'list': {
      let total = 16;
      for (const item of block.items) {
        total += estimateWrappedLines(item, fontSize, safeWidth - 24) * linePx + 6;
      }
      return Math.round(total);
    }
    case 'table':
      return Math.round((block.rows.length + 1) * (fontSize * 1.8 + 16) + 28);
    case 'image':
      return 260;
    case 'hr':
      return 48;
  }
}

function estimateChunkHeight(
  blocks: BlockNode[],
  startIdx: number,
  endIdx: number,
  fontSize: number,
  contentWidth: number
): number {
  let sum = 0;
  for (let i = startIdx; i < endIdx; i++) {
    sum += estimateBlockHeight(blocks[i], fontSize, contentWidth);
  }
  return Math.max(40, Math.round(sum));
}

/**
 * Measure rendered visual lines ONLY within [minScrollY, maxScrollY] in scroll-content coordinates,
 * using binary search over rendered block elements so page turns take < 2ms on huge books.
 */
function collectVisualLinesInBand(
  scrollEl: HTMLElement,
  articleEl: HTMLElement,
  minScrollY: number,
  maxScrollY: number
): VisualLine[] {
  const containerRect = scrollEl.getBoundingClientRect();
  const baseOffset = scrollEl.scrollTop - containerRect.top;
  const minClientY = minScrollY - baseOffset;
  const maxClientY = maxScrollY - baseOffset;

  const candidateBlocks = findBlocksInClientYRange(articleEl, minClientY, maxClientY);
  if (candidateBlocks.length === 0) return [];

  const rawRects: VisualLine[] = [];
  const range = document.createRange();

  for (let b = 0; b < candidateBlocks.length; b++) {
    const blockEl = candidateBlocks[b];
    if (blockEl.tagName === 'HR') {
      const r = blockEl.getBoundingClientRect();
      if (r.height > 0) {
        rawRects.push({
          top: r.top + baseOffset,
          bottom: r.bottom + baseOffset,
          text: '',
        });
      }
      continue;
    }

    if (blockEl.getAttribute('data-image-block') === 'true') {
      const r = blockEl.getBoundingClientRect();
      if (r.height > 1 && r.width > 0 && r.bottom >= minClientY && r.top <= maxClientY) {
        rawRects.push({
          top: r.top + baseOffset,
          bottom: r.bottom + baseOffset,
          text: '',
          isMedia: true,
        });
      }
      continue;
    }

    const walker = document.createTreeWalker(blockEl, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      const val = node.nodeValue || '';
      if (val.trim().length > 0) {
        range.selectNodeContents(node);
        const clientRects = range.getClientRects();
        for (let i = 0; i < clientRects.length; i++) {
          const r = clientRects[i];
          if (r.height > 1 && r.width > 0 && r.bottom >= minClientY && r.top <= maxClientY) {
            rawRects.push({
              top: r.top + baseOffset,
              bottom: r.bottom + baseOffset,
              text: val.trim(),
            });
          }
        }
      }
      node = walker.nextNode();
    }
  }

  if (rawRects.length === 0) return [];

  rawRects.sort((a, b) => a.top - b.top);

  const merged: VisualLine[] = [rawRects[0]];
  for (let i = 1; i < rawRects.length; i++) {
    const curr = rawRects[i];
    const last = merged[merged.length - 1];
    const overlap = Math.min(last.bottom, curr.bottom) - Math.max(last.top, curr.top);
    const minHeight = Math.min(last.bottom - last.top, curr.bottom - curr.top);
    if (overlap > minHeight * 0.4) {
      last.top = Math.min(last.top, curr.top);
      last.bottom = Math.max(last.bottom, curr.bottom);
      if (curr.text && !last.text.includes(curr.text)) {
        last.text = `${last.text} ${curr.text}`.trim();
      }
    } else {
      merged.push(curr);
    }
  }

  return merged;
}

function renderTextWithQuoteTypography(
  text: string,
  autoHyphenate = false,
  blockIsPureLatin = false
): React.ReactNode {
  const processed = autoHyphenate ? hyphenateEnglishWords(text) : text;
  if (blockIsPureLatin) return processed;
  const segments = splitLatinQuoteSegments(processed);
  if (!segments) return processed;
  if (segments.length === 1) {
    return segments[0].latin ? (
      <span className="font-latin-punct">{segments[0].text}</span>
    ) : (
      segments[0].text
    );
  }
  return segments.map((seg, i) =>
    seg.latin ? (
      <span key={i} className="font-latin-punct">
        {seg.text}
      </span>
    ) : (
      <React.Fragment key={i}>{seg.text}</React.Fragment>
    )
  );
}

function renderInline(raw: string, autoHyphenate = false, blockIsPureLatin = false) {
  const renderText = (s: string) =>
    renderTextWithQuoteTypography(s, autoHyphenate, blockIsPureLatin);
  // Fast path: plain text without markdown inline markers skips regex loop entirely
  if (!raw.includes('`') && !raw.includes('*')) {
    return renderText(raw);
  }
  const tokens: Array<{ type: 'text' | 'code' | 'bold' | 'italic'; value: string }> = [];
  const regex = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: 'text', value: raw.slice(lastIndex, match.index) });
    }
    const m = match[0];
    if (m.startsWith('`')) tokens.push({ type: 'code', value: m.slice(1, -1) });
    else if (m.startsWith('**')) tokens.push({ type: 'bold', value: m.slice(2, -2) });
    else tokens.push({ type: 'italic', value: m.slice(1, -1) });
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < raw.length) {
    tokens.push({ type: 'text', value: raw.slice(lastIndex) });
  }

  return tokens.map((token, idx) => {
    if (token.type === 'code') {
      return (
        <code
          key={idx}
          className="font-code text-[0.88em] px-1.5 py-0.5 rounded bg-[var(--fei-bg-subtle)] border border-transparent eink:border-[var(--fei-border)] text-[var(--fei-text-primary)] hyphens-none"
        >
          {token.value}
        </code>
      );
    }
    if (token.type === 'bold') {
      return (
        <strong key={idx} className="font-semibold text-[var(--fei-text-primary)]">
          {renderText(token.value)}
        </strong>
      );
    }
    if (token.type === 'italic') {
      return <em key={idx}>{renderText(token.value)}</em>;
    }
    return <React.Fragment key={idx}>{renderText(token.value)}</React.Fragment>;
  });
}

interface BlockRenderContext {
  storageDir: StorageDirectoryConfig;
  docFolderName?: string | null;
  onImageLoaded: () => void;
  onPreviewImage: (payload: DocImagePreviewPayload) => void;
  isPointMasked?: (clientY: number) => boolean;
  notesByBlockIdx?: Map<number, ReadingNote[]>;
  pendingBookmarkBlockIdx?: number | null;
  onOpenNoteFromMargin?: (noteId: string) => void;
}

function getBlockPlainText(block: BlockNode): string {
  switch (block.type) {
    case 'paragraph':
    case 'heading':
    case 'blockquote':
      return block.text;
    case 'list':
      return block.items.join(' ');
    case 'code':
      return block.code;
    case 'table':
      return [...block.headers, ...block.rows.flat()].join(' ');
    case 'image':
      return block.alt || '';
    case 'hr':
      return '';
  }
}

const MarginBookmarkRibbon: React.FC<{ className?: string }> = ({ className = '' }) => (
  <svg
    viewBox="0 0 8 13"
    width="8"
    height="13"
    fill="currentColor"
    aria-hidden="true"
    className={`shrink-0 ${className}`}
  >
    <path d="M1.4 0.5H6.6C7.1 0.5 7.5 0.9 7.5 1.4V12.1C7.5 12.45 7.1 12.65 6.82 12.43L4 10.15L1.18 12.43C0.9 12.65 0.5 12.45 0.5 12.1V1.4C0.5 0.9 0.9 0.5 1.4 0.5Z" />
  </svg>
);

interface MarginBookmarkMarker {
  key: string;
  noteId: string | null;
  isPending: boolean;
  top: number;
  height: number;
}

function renderBlock(
  block: BlockNode,
  idx: number,
  isFirstOverall: boolean,
  autoHyphenate = false,
  renderCtx?: BlockRenderContext
) {
  const offsetAttrs = {
    'data-block-idx': idx,
    'data-start-offset': block.startOffset,
    'data-end-offset': block.endOffset,
  };
  const topZero = isFirstOverall ? 'mt-0' : '';
  const justifyCls = autoHyphenate ? 'text-justify' : '';
  const noteMarker: React.ReactNode = null;
  const relativeCls = '';

  switch (block.type) {
    case 'heading': {
      const pureLatin = isPureLatinQuotedBlock(block.text);
      const latinCls = pureLatin ? 'font-latin-punct' : '';
      if (block.level === 1) {
        return (
          <h1
            key={idx}
            data-toc-id={block.id}
            {...offsetAttrs}
            className={`${relativeCls} ${latinCls} text-[1.15em] font-semibold leading-snug ${topZero || 'mt-5'} mb-2 text-[var(--fei-text-primary)] text-balance`}
          >
            {noteMarker}
            {renderTextWithQuoteTypography(block.text, autoHyphenate, pureLatin)}
          </h1>
        );
      }
      if (block.level === 2) {
        return (
          <h2
            key={idx}
            data-toc-id={block.id}
            {...offsetAttrs}
            className={`${relativeCls} ${latinCls} text-[1.03em] font-semibold leading-snug ${topZero || 'mt-4'} mb-1.5 text-[var(--fei-text-primary)]`}
          >
            {noteMarker}
            {renderTextWithQuoteTypography(block.text, autoHyphenate, pureLatin)}
          </h2>
        );
      }
      return (
        <h3
          key={idx}
          data-toc-id={block.id}
          {...offsetAttrs}
          className={`${relativeCls} ${latinCls} text-[1em] font-semibold leading-snug ${topZero || 'mt-3.5'} mb-1.5 text-[var(--fei-text-primary)]`}
        >
          {noteMarker}
          {renderTextWithQuoteTypography(block.text, autoHyphenate, pureLatin)}
        </h3>
      );
    }
    case 'paragraph': {
      const pureLatin = isPureLatinQuotedBlock(block.text);
      const latinCls = pureLatin ? 'font-latin-punct' : '';
      return (
        <p
          key={idx}
          {...offsetAttrs}
          className={`${relativeCls} ${latinCls} ${topZero || 'mt-3'} mb-3 whitespace-pre-line ${justifyCls}`}
        >
          {noteMarker}
          {renderInline(block.text, autoHyphenate, pureLatin)}
        </p>
      );
    }
    case 'blockquote': {
      const pureLatin = isPureLatinQuotedBlock(block.text);
      const latinCls = pureLatin ? 'font-latin-punct' : '';
      return (
        <blockquote
          key={idx}
          {...offsetAttrs}
          className={`${relativeCls} ${latinCls} ${topZero || 'mt-4'} mb-4 px-4 py-3 rounded-lg bg-[var(--fei-bg-subtle)] border border-transparent eink:border-[var(--fei-border)] text-[var(--fei-text-primary)] text-[0.94em] ${justifyCls}`}
        >
          {noteMarker}
          <span className="whitespace-pre-line">
            {renderInline(block.text, autoHyphenate, pureLatin)}
          </span>
        </blockquote>
      );
    }
    case 'code': {
      const preNode = (
        <pre
          key={noteMarker ? undefined : idx}
          {...(noteMarker ? {} : offsetAttrs)}
          className={`${noteMarker ? '' : `${topZero || 'mt-4'} mb-4`} p-4 max-w-full rounded-lg bg-[var(--fei-bg-subtle)] border border-transparent eink:border-[var(--fei-border)] overflow-x-auto text-[0.8125em] leading-relaxed font-code text-[var(--fei-text-primary)] hyphens-none text-left`}
        >
          <code>{block.code}</code>
        </pre>
      );
      if (noteMarker) {
        return (
          <div key={idx} {...offsetAttrs} className={`relative ${topZero || 'mt-4'} mb-4`}>
            {noteMarker}
            {preNode}
          </div>
        );
      }
      return preNode;
    }
    case 'list':
      if (block.ordered) {
        return (
          <ol
            key={idx}
            {...offsetAttrs}
            className={`${relativeCls} ${topZero || 'mt-3'} mb-3 pl-5 list-decimal space-y-1.5 marker:text-[var(--fei-text-muted)] ${justifyCls}`}
          >
            {noteMarker}
            {block.items.map((item, i) => {
              const pureLatin = isPureLatinQuotedBlock(item);
              return (
                <li key={i} className={pureLatin ? 'font-latin-punct' : undefined}>
                  {renderInline(item, autoHyphenate, pureLatin)}
                </li>
              );
            })}
          </ol>
        );
      }
      return (
        <ul
          key={idx}
          {...offsetAttrs}
          className={`${relativeCls} ${topZero || 'mt-3'} mb-3 pl-5 list-disc space-y-1.5 marker:text-[var(--fei-text-muted)] ${justifyCls}`}
        >
          {noteMarker}
          {block.items.map((item, i) => {
            const pureLatin = isPureLatinQuotedBlock(item);
            return (
              <li key={i} className={pureLatin ? 'font-latin-punct' : undefined}>
                {renderInline(item, autoHyphenate, pureLatin)}
              </li>
            );
          })}
        </ul>
      );
    case 'table':
      return (
        <div
          key={idx}
          {...offsetAttrs}
          className={`${topZero || 'mt-4'} mb-4 max-w-full w-full overflow-x-auto rounded-lg border border-[var(--fei-border)]`}
        >
          <table className="w-full border-collapse text-[0.9em] leading-relaxed text-[var(--fei-text-primary)]">
            <thead>
              <tr className="bg-[var(--fei-bg-subtle)] border-b border-[var(--fei-border)]">
                {block.headers.map((header, colIdx) => {
                  const align = block.alignments[colIdx] || 'left';
                  const alignCls =
                    align === 'center'
                      ? 'text-center'
                      : align === 'right'
                        ? 'text-right'
                        : 'text-left';
                  const pureLatin = isPureLatinQuotedBlock(header);
                  return (
                    <th
                      key={colIdx}
                      className={`px-3 py-2 font-semibold border-r last:border-r-0 border-[var(--fei-border)] ${alignCls} ${pureLatin ? 'font-latin-punct' : ''}`}
                    >
                      {renderInline(header, autoHyphenate, pureLatin)}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIdx) => (
                <tr key={rowIdx} className="border-b last:border-b-0 border-[var(--fei-border)]">
                  {row.map((cell, colIdx) => {
                    const align = block.alignments[colIdx] || 'left';
                    const alignCls =
                      align === 'center'
                        ? 'text-center'
                        : align === 'right'
                          ? 'text-right'
                          : 'text-left';
                    const pureLatin = isPureLatinQuotedBlock(cell);
                    return (
                      <td
                        key={colIdx}
                        className={`px-3 py-2 border-r last:border-r-0 border-[var(--fei-border)] align-middle ${alignCls} ${pureLatin ? 'font-latin-punct' : ''}`}
                      >
                        {renderInline(cell, autoHyphenate, pureLatin)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'image':
      return renderCtx ? (
        <DocImageBlock
          key={idx}
          src={block.src}
          alt={block.alt}
          storageDir={renderCtx.storageDir}
          docFolderName={renderCtx.docFolderName}
          topZero={isFirstOverall}
          offsetAttrs={offsetAttrs}
          onImageLoaded={renderCtx.onImageLoaded}
          onPreview={renderCtx.onPreviewImage}
          isPointMasked={renderCtx.isPointMasked}
        />
      ) : null;
    case 'hr':
      return (
        <hr
          key={idx}
          {...offsetAttrs}
          className={`${topZero || 'mt-6'} mb-6 border-t border-[var(--fei-border)]`}
        />
      );
  }
}

// Memoized chunk prevents already-mounted chunks from re-rendering while sliding the virtual window
const DocBlockChunk = memo(function DocBlockChunk({
  blocks,
  startIdx,
  endIdx,
  autoHyphenate,
  storageDir,
  docFolderName,
  onImageLoaded,
  onPreviewImage,
  isPointMasked,
  notesByBlockIdx,
  pendingBookmarkBlockIdx,
  onOpenNoteFromMargin,
}: {
  blocks: BlockNode[];
  startIdx: number;
  endIdx: number;
  autoHyphenate: boolean;
  storageDir: StorageDirectoryConfig;
  docFolderName?: string | null;
  onImageLoaded: () => void;
  onPreviewImage: (payload: DocImagePreviewPayload) => void;
  isPointMasked?: (clientY: number) => boolean;
  notesByBlockIdx?: Map<number, ReadingNote[]>;
  pendingBookmarkBlockIdx?: number | null;
  onOpenNoteFromMargin?: (noteId: string) => void;
}) {
  const renderCtx: BlockRenderContext = {
    storageDir,
    docFolderName,
    onImageLoaded,
    onPreviewImage,
    isPointMasked,
    notesByBlockIdx,
    pendingBookmarkBlockIdx,
    onOpenNoteFromMargin,
  };
  const nodes: React.ReactNode[] = [];
  for (let i = startIdx; i < endIdx; i++) {
    nodes.push(renderBlock(blocks[i], i, i === 0, autoHyphenate, renderCtx));
  }
  return <>{nodes}</>;
});

type PendingTypographyAnchor = { kind: 'top' } | { kind: 'read'; charOffset: number };

type PendingJumpTarget =
  | { kind: 'charOffset'; charOffset: number }
  | { kind: 'tocId'; tocId: string; blockIndex: number };

export const MinimalDocView = forwardRef<MinimalDocViewHandle, MinimalDocViewProps>(
  function MinimalDocView(
    {
      doc,
      storageDir,
      docFolderName = null,
      fontSize = 16,
      autoHyphenate = true,
      hasActiveMdict = false,
      isMdictPopupOpen = false,
      isMdictLookupPending = false,
      disableVolumeKeyPageTurn = false,
      pendingBookmarkCharOffset = null,
      onEnglishWordSelected,
      onProbeMdictPhrase,
      onClearMdictLookup,
      onMdictPopupReleased,
      onCopyFeedback,
      onMdictPopupVolumeKey,
      onViewStateChange,
      onReadProgressChange,
      onReadMetricsChange,
      onDocCompleted,
      onVisibleNotesChange,
      onOpenNoteFromMargin,
      onQuickBookmarkTap,
      onCenterTapAudioToggle,
      onOutlineNavigate,
      onOverlayOpenChange,
      onManualPageDown,
      onFetchRemoteBody,
      onReturnToTree,
      showSpeakButton = false,
      speakButtonLabel = '朗读',
      onSpeakSelectedText,
      activeHighlightRange = null,
      highlightStyle = 'highlight',
      followActiveHighlight = true,
      forceFollowNonce = 0,
      onUserViewportNavigated,
    },
    ref
  ) {
    const scrollRef = useRef<HTMLDivElement>(null);
    const articleRef = useRef<HTMLElement>(null);

    const content = doc.content;
    const [fetching, setFetching] = useState(false);
    const [fetchError, setFetchError] = useState<string | null>(null);
    const [articleOverflow, setArticleOverflow] = useState(false);
    const articleOverflowRef = useRef(false);
    articleOverflowRef.current = articleOverflow;
    const [showOutline, setShowOutline] = useState(false);
    const showOutlineRef = useRef(false);
    showOutlineRef.current = showOutline;
    const [previewImage, setPreviewImage] = useState<DocImagePreviewPayload | null>(null);
    const previewImageRef = useRef<DocImagePreviewPayload | null>(null);
    previewImageRef.current = previewImage;
    const onOverlayOpenChangeRef = useRef(onOverlayOpenChange);
    onOverlayOpenChangeRef.current = onOverlayOpenChange;
    const [translateText, setTranslateText] = useState<string | null>(null);
    useEffect(() => {
      onOverlayOpenChangeRef.current?.(
        showOutline || Boolean(previewImage) || Boolean(translateText)
      );
      return () => {
        onOverlayOpenChangeRef.current?.(false);
      };
    }, [showOutline, previewImage, translateText]);
    const [copyPopover, setCopyPopover] = useState<CopyPopoverState | null>(null);
    const copyPopoverRef = useRef<CopyPopoverState | null>(null);
    copyPopoverRef.current = copyPopover;
    const useWebCustomTouchSelection = useMemo(() => {
      if (typeof window === 'undefined') return false;
      if (hasNativeTouchTracking()) return false;
      const hasTouch =
        'ontouchstart' in window ||
        (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0);
      const isCoarse =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(pointer: coarse)').matches;
      return hasTouch && isCoarse;
    }, []);
    const [webCustomSelection, setWebCustomSelection] = useState<{
      points: DomRangePoints;
      text: string;
      isSentence: boolean;
      rects: Array<{ left: number; top: number; width: number; height: number }>;
    } | null>(null);
    const webCustomSelectionRef = useRef<{
      points: DomRangePoints;
      text: string;
      isSentence: boolean;
      rects: Array<{ left: number; top: number; width: number; height: number }>;
    } | null>(null);
    webCustomSelectionRef.current = webCustomSelection;
    const webLongPressTimerRef = useRef<number | null>(null);
    const webLongPressStartRef = useRef<NativeTouchPoint | null>(null);
    const webLongPressActiveRef = useRef(false);
    const lastWebLongPressEndAtRef = useRef(0);
    const [topClipPx, setTopClipPx] = useState(0);
    const [bottomClipPx, setBottomClipPx] = useState(0);
    const topClipPxRef = useRef(0);
    const bottomClipPxRef = useRef(0);
    const clipRafRef = useRef<number | null>(null);
    const endPageSpacerRef = useRef<HTMLDivElement>(null);
    const endPageSpacerHeightRef = useRef(0);
    const [contentWidth, setContentWidth] = useState<number>(() =>
      typeof window !== 'undefined' ? Math.min(680, Math.max(280, window.innerWidth - 40)) : 360
    );

    const contentRef = useRef(content);
    contentRef.current = content;
    const docRef = useRef(doc);
    docRef.current = doc;

    const debounceScrollRef = useRef<number | null>(null);
    const pendingTypographyAnchorRef = useRef<PendingTypographyAnchor | null>(null);
    const typographyLockUntilRef = useRef(0);
    const lastProgrammaticScrollAtRef = useRef(0);
    const lastProgrammaticScrollTopRef = useRef(0);
    const contentVersionRef = useRef(0);
    const prevDocIdentityRef = useRef<{ id: string; content: string }>({
      id: doc.id,
      content: doc.content,
    });
    const restoredDocKeyRef = useRef<string | null>(null);
    const hadSelectionOnDownRef = useRef(false);
    const lastPointerDownAtRef = useRef(0);
    const lastTouchStartAtRef = useRef(0);
    const nativeTouchActiveRef = useRef(false);
    const domTouchActiveRef = useRef(false);
    const domMouseActiveRef = useRef(false);
    const pressStartedInsidePopupRef = useRef(false);
    const popupWasOpenOnPressRef = useRef(false);
    const didTriggerLookupInGestureRef = useRef(false);
    const lastPopupOpenedAtRef = useRef(0);
    const lastPopupClosedAtRef = useRef(0);
    const lastSelectionClearedOnReleaseAtRef = useRef(0);
    const selectionCheckTimerRef = useRef<number | null>(null);
    const clearSelectionTimerRef = useRef<number | null>(null);
    const lastReportedProgressRef = useRef<number>(-1);
    const lastReportedPageKeyRef = useRef<string>('');
    const gestureActiveRef = useRef(false);
    const gestureHadSelectionOnPressRef = useRef(false);
    const gesturePressStartRangeRef = useRef<{
      startContainer: Node;
      startOffset: number;
      endContainer: Node;
      endOffset: number;
    } | null>(null);
    const gestureInitialRangeRef = useRef<{
      startContainer: Node;
      startOffset: number;
      endContainer: Node;
      endOffset: number;
    } | null>(null);
    const anchorSentenceRangeRef = useRef<DomRangePoints | null>(null);
    const anchorWordRangeRef = useRef<DomRangePoints | null>(null);
    const handleFixedSentenceRef = useRef<DomRangePoints | null>(null);
    const pressDownPointRef = useRef<NativeTouchPoint | null>(null);
    const latestDragPointRef = useRef<NativeTouchPoint | null>(null);
    const sentenceSnapActiveRef = useRef(false);
    const phraseDragActiveRef = useRef(false);
    const activePhraseTextRef = useRef<string | null>(null);
    const activePhrasePlacementRef = useRef<'top' | 'bottom'>('bottom');
    const lastProbedPhraseRef = useRef<string | null>(null);
    const scheduledPhraseRef = useRef<string | null>(null);
    const lastPhraseProbeOutcomeRef = useRef<MdictPhraseProbeOutcome | null>(null);
    const phraseProbeTimerRef = useRef<number | null>(null);
    const phraseProbeSeqRef = useRef(0);
    const phraseProbeInFlightRef = useRef(false);
    const finalReleasePhraseProbeActiveRef = useRef(false);
    const lastSnappedRangeRef = useRef<DomRangePoints | null>(null);
    const isApplyingSentenceSnapRef = useRef(false);

    const hasActiveMdictRef = useRef(hasActiveMdict);
    hasActiveMdictRef.current = hasActiveMdict;
    const isMdictPopupOpenRef = useRef(isMdictPopupOpen);
    if (isMdictPopupOpenRef.current && !isMdictPopupOpen) {
      lastPopupClosedAtRef.current = performance.now();
    }
    isMdictPopupOpenRef.current = isMdictPopupOpen;
    const isMdictLookupPendingRef = useRef(isMdictLookupPending);
    isMdictLookupPendingRef.current = isMdictLookupPending;
    const onEnglishWordSelectedRef = useRef(onEnglishWordSelected);
    onEnglishWordSelectedRef.current = onEnglishWordSelected;
    const onProbeMdictPhraseRef = useRef(onProbeMdictPhrase);
    onProbeMdictPhraseRef.current = onProbeMdictPhrase;
    const onClearMdictLookupRef = useRef(onClearMdictLookup);
    onClearMdictLookupRef.current = onClearMdictLookup;
    const onMdictPopupReleasedRef = useRef(onMdictPopupReleased);
    onMdictPopupReleasedRef.current = onMdictPopupReleased;
    const onCopyFeedbackRef = useRef(onCopyFeedback);
    onCopyFeedbackRef.current = onCopyFeedback;
    const onMdictPopupVolumeKeyRef = useRef(onMdictPopupVolumeKey);
    onMdictPopupVolumeKeyRef.current = onMdictPopupVolumeKey;
    const onViewStateChangeRef = useRef(onViewStateChange);
    onViewStateChangeRef.current = onViewStateChange;
    const onReadProgressChangeRef = useRef(onReadProgressChange);
    onReadProgressChangeRef.current = onReadProgressChange;
    const onReadMetricsChangeRef = useRef(onReadMetricsChange);
    onReadMetricsChangeRef.current = onReadMetricsChange;
    const onDocCompletedRef = useRef(onDocCompleted);
    onDocCompletedRef.current = onDocCompleted;
    const completionTimerRef = useRef<number | null>(null);
    const completionTimerModeRef = useRef<'single' | 'end' | null>(null);
    const completedFiredDocIdRef = useRef<string | null>(null);
    const docCompletedAtRef = useRef<number | undefined>(doc.completedAt);
    docCompletedAtRef.current = doc.completedAt;
    const docIdRef = useRef(doc.id);
    docIdRef.current = doc.id;
    const docOpenedAtRef = useRef<number>(Date.now());

    useEffect(() => {
      docOpenedAtRef.current = Date.now();
      completedFiredDocIdRef.current = null;
      completionTimerModeRef.current = null;
      if (completionTimerRef.current !== null) {
        window.clearTimeout(completionTimerRef.current);
        completionTimerRef.current = null;
      }
      return () => {
        if (completionTimerRef.current !== null) {
          window.clearTimeout(completionTimerRef.current);
          completionTimerRef.current = null;
        }
        completionTimerModeRef.current = null;
      };
    }, [doc.id]);
    const onVisibleNotesChangeRef = useRef(onVisibleNotesChange);
    onVisibleNotesChangeRef.current = onVisibleNotesChange;
    const onOpenNoteFromMarginRef = useRef(onOpenNoteFromMargin);
    onOpenNoteFromMarginRef.current = onOpenNoteFromMargin;
    const onOutlineNavigateRef = useRef(onOutlineNavigate);
    onOutlineNavigateRef.current = onOutlineNavigate;
    const onManualPageDownRef = useRef(onManualPageDown);
    onManualPageDownRef.current = onManualPageDown;
    const lastReportedVisibleNotesKeyRef = useRef<string>('');

    const { blocks, toc } = useMemo(
      () => getParsedDocumentCached(doc.id, content),
      [doc.id, content]
    );

    const activeNotes = useMemo(() => getActiveNotes(doc.notes), [doc.notes]);
    const activeNotesRef = useRef(activeNotes);
    activeNotesRef.current = activeNotes;
    const pendingBookmarkCharOffsetRef = useRef<number | null>(pendingBookmarkCharOffset);
    pendingBookmarkCharOffsetRef.current = pendingBookmarkCharOffset;
    const [marginMarkers, setMarginMarkers] = useState<MarginBookmarkMarker[]>([]);
    const [highlightBoxes, setHighlightBoxes] = useState<TextHighlightBox[]>([]);
    const activeHighlightRangeRef = useRef<{ start: number; end: number } | null>(
      activeHighlightRange
    );
    activeHighlightRangeRef.current = activeHighlightRange;
    const followActiveHighlightRef = useRef<boolean>(followActiveHighlight);
    followActiveHighlightRef.current = followActiveHighlight;
    const lastManualScrollAtRef = useRef<number>(0);
    const lastFollowedHighlightStartRef = useRef<number | null>(null);
    const onUserViewportNavigatedRef = useRef(onUserViewportNavigated);
    onUserViewportNavigatedRef.current = onUserViewportNavigated;
    const userNavTimerRef = useRef<number | null>(null);
    const prevForceFollowNonceRef = useRef<number>(forceFollowNonce);

    const notesByBlockIdx = useMemo(() => {
      const map = new Map<number, ReadingNote[]>();
      if (blocks.length === 0 || activeNotes.length === 0) return map;
      for (const note of activeNotes) {
        const idx = findBlockIndexByCharOffset(blocks, note.charOffset);
        const list = map.get(idx);
        if (list) {
          list.push(note);
        } else {
          map.set(idx, [note]);
        }
      }
      return map;
    }, [blocks, activeNotes]);

    const notesByBlockIdxRef = useRef(notesByBlockIdx);
    notesByBlockIdxRef.current = notesByBlockIdx;

    const recomputeMarginMarkers = useCallback(() => {
      const el = scrollRef.current;
      const articleEl = articleRef.current;
      const raw = contentRef.current;
      const notes = activeNotesRef.current;
      const pendingOffset = pendingBookmarkCharOffsetRef.current;
      if (!el || !articleEl || !raw || (notes.length === 0 && pendingOffset === null)) {
        setMarginMarkers((prev) => (prev.length === 0 ? prev : []));
        return;
      }

      const containerRect = el.getBoundingClientRect();
      const articleRect = articleEl.getBoundingClientRect();
      const articleTopInScroll = articleRect.top - containerRect.top + el.scrollTop;

      const next: MarginBookmarkMarker[] = [];
      const seenLineTops: number[] = [];

      for (const note of notes) {
        const box = findVisualLineBoxForCharOffset(el, articleEl, raw, note.charOffset);
        if (!box) continue;
        const relTop = Math.round(box.top - articleTopInScroll);
        const height = Math.max(18, Math.round(box.height));
        if (seenLineTops.some((t) => Math.abs(t - relTop) <= Math.max(6, height * 0.45))) {
          continue;
        }
        seenLineTops.push(relTop);
        next.push({
          key: note.id,
          noteId: note.id,
          isPending: false,
          top: relTop,
          height,
        });
      }

      if (pendingOffset !== null) {
        const box = findVisualLineBoxForCharOffset(el, articleEl, raw, pendingOffset);
        if (box) {
          const relTop = Math.round(box.top - articleTopInScroll);
          const height = Math.max(18, Math.round(box.height));
          if (!seenLineTops.some((t) => Math.abs(t - relTop) <= Math.max(6, height * 0.45))) {
            next.push({
              key: '__pending_bookmark__',
              noteId: null,
              isPending: true,
              top: relTop,
              height,
            });
          }
        }
      }

      setMarginMarkers((prev) => {
        if (
          prev.length === next.length &&
          prev.every(
            (p, i) =>
              p.key === next[i].key &&
              p.isPending === next[i].isPending &&
              Math.abs(p.top - next[i].top) <= 1 &&
              Math.abs(p.height - next[i].height) <= 1
          )
        ) {
          return prev;
        }
        return next;
      });
    }, []);

    const recomputeMarginMarkersRef = useRef(recomputeMarginMarkers);
    recomputeMarginMarkersRef.current = recomputeMarginMarkers;

    const handleOpenNoteFromMarginStable = useCallback((noteId: string) => {
      onOpenNoteFromMarginRef.current?.(noteId);
    }, []);

    const isVirtualized = blocks.length > VIRTUAL_THRESHOLD_BLOCKS;
    const chunkCount = isVirtualized ? Math.ceil(blocks.length / CHUNK_SIZE) : 0;

    // Estimated + measured chunk heights for large-doc virtualization
    const chunkEstimatedHeights = useMemo(() => {
      if (!isVirtualized) return [] as number[];
      const arr = new Array<number>(chunkCount);
      for (let c = 0; c < chunkCount; c++) {
        const start = c * CHUNK_SIZE;
        const end = Math.min(blocks.length, start + CHUNK_SIZE);
        arr[c] = estimateChunkHeight(blocks, start, end, fontSize, contentWidth);
      }
      return arr;
    }, [isVirtualized, chunkCount, blocks, fontSize, contentWidth]);

    const measuredChunkHeightsRef = useRef<number[]>([]);
    const chunkElMapRef = useRef<Map<number, HTMLDivElement>>(new Map());
    const pendingJumpRef = useRef<PendingJumpTarget | null>(null);
    const pendingWindowAnchorRef = useRef<{ chunkIdx: number; prevClientOffset: number } | null>(null);
    const prevLayoutMountedRangeRef = useRef<{ start: number; end: number } | null>(null);

    // Synchronously invalidate restoration state on doc switch OR external content edit
    // so zero stale frames or old scrollTop timers can corrupt the relocated offset.
    if (
      prevDocIdentityRef.current.id !== doc.id ||
      prevDocIdentityRef.current.content !== doc.content
    ) {
      prevDocIdentityRef.current = { id: doc.id, content: doc.content };
      contentVersionRef.current += 1;
      restoredDocKeyRef.current = null;
      pendingJumpRef.current = null;
      pendingWindowAnchorRef.current = null;
      prevLayoutMountedRangeRef.current = null;
      measuredChunkHeightsRef.current = [];
      pendingTypographyAnchorRef.current = null;
      typographyLockUntilRef.current = 0;
      if (debounceScrollRef.current) {
        window.clearTimeout(debounceScrollRef.current);
        debounceScrollRef.current = null;
      }
    }
    const restoreKey = `${doc.id}|${contentVersionRef.current}`;
    const restoreKeyRef = useRef(restoreKey);
    restoreKeyRef.current = restoreKey;
    const isRestoringViewport = () =>
      restoredDocKeyRef.current !== restoreKeyRef.current || pendingJumpRef.current !== null;

    // Reset measured heights when document/typography/width changes
    const layoutKey = `${doc.id}|${content.length}|${fontSize}|${autoHyphenate ? '1' : '0'}|${Math.round(contentWidth)}`;
    const prevLayoutKeyRef = useRef(layoutKey);
    if (prevLayoutKeyRef.current !== layoutKey) {
      prevLayoutKeyRef.current = layoutKey;
      measuredChunkHeightsRef.current = [];
    }

    const computeInitialWindow = (): { start: number; end: number } => {
      if (!isVirtualized || chunkCount === 0) return { start: 0, end: 0 };
      const savedOffset =
        typeof doc.lastCharOffset === 'number' && Number.isFinite(doc.lastCharOffset)
          ? Math.max(0, Math.min(content.length, Math.round(doc.lastCharOffset)))
          : 0;
      const targetBlockIdx = findBlockIndexByCharOffset(blocks, savedOffset);
      const targetChunk = Math.floor(targetBlockIdx / CHUNK_SIZE);
      return {
        start: Math.max(0, targetChunk - OVERSCAN_CHUNKS),
        end: Math.min(chunkCount - 1, targetChunk + OVERSCAN_CHUNKS),
      };
    };

    const [mountedRange, setMountedRange] = useState<{ start: number; end: number }>(() =>
      computeInitialWindow()
    );
    const mountedRangeRef = useRef(mountedRange);
    mountedRangeRef.current = mountedRange;
    const prevChunkCountRef = useRef(chunkCount);
    const prevRestoreKeyForWindowRef = useRef(restoreKey);

    useLayoutEffect(() => {
      const prev = prevChunkCountRef.current;
      prevChunkCountRef.current = chunkCount;
      const restoreKeyChanged = prevRestoreKeyForWindowRef.current !== restoreKey;
      prevRestoreKeyForWindowRef.current = restoreKey;
      if (!isVirtualized || chunkCount === 0) return;
      if (restoreKeyChanged || prev === 0 || mountedRangeRef.current.start >= chunkCount) {
        const next = computeInitialWindow();
        if (next.start !== mountedRange.start || next.end !== mountedRange.end) {
          mountedRangeRef.current = next;
          setMountedRange(next);
        }
      } else if (mountedRangeRef.current.end >= chunkCount) {
        const clamped = {
          start: Math.max(0, Math.min(mountedRangeRef.current.start, chunkCount - 1)),
          end: chunkCount - 1,
        };
        if (clamped.start !== mountedRange.start || clamped.end !== mountedRange.end) {
          mountedRangeRef.current = clamped;
          setMountedRange(clamped);
        }
      }
    }, [isVirtualized, chunkCount, restoreKey]);

    const getChunkHeight = (chunkIdx: number): number => {
      const measured = measuredChunkHeightsRef.current[chunkIdx];
      if (measured && measured > 0) return measured;
      return chunkEstimatedHeights[chunkIdx] ?? 1200;
    };

    const getChunkTopOffset = (chunkIdx: number): number => {
      let y = 0;
      for (let i = 0; i < chunkIdx; i++) {
        y += getChunkHeight(i);
      }
      return y;
    };

    const findChunkIndexAtY = (y: number): number => {
      if (chunkCount <= 0) return 0;
      let acc = 0;
      for (let i = 0; i < chunkCount; i++) {
        const h = getChunkHeight(i);
        if (y < acc + h) return i;
        acc += h;
      }
      return chunkCount - 1;
    };

    const measureMountedChunksNow = (): void => {
      if (!isVirtualized || chunkCount === 0) return;
      const cur = mountedRangeRef.current;
      const safeStart = Math.max(0, cur.start);
      const safeEnd = Math.min(chunkCount - 1, cur.end);
      for (let c = safeStart; c <= safeEnd; c++) {
        const node = chunkElMapRef.current.get(c);
        if (!node) continue;
        const measured = Math.round(node.offsetHeight);
        if (measured > 0) {
          measuredChunkHeightsRef.current[c] = measured;
        }
      }
    };
    const measureMountedChunksNowRef = useRef(measureMountedChunksNow);
    measureMountedChunksNowRef.current = measureMountedChunksNow;

    const syncMountedWindowToScroll = (scrollTop: number, viewHeight: number) => {
      if (!isVirtualized || chunkCount === 0) return;
      // Always sync live DOM chunk heights before computing window boundaries or unmounting top chunks
      measureMountedChunksNow();

      const cur = mountedRangeRef.current;
      const el = scrollRef.current;
      const safeViewHeight = Math.max(200, viewHeight);
      const safeStart = Math.max(0, Math.min(chunkCount - 1, cur.start));
      const safeEnd = Math.max(safeStart, Math.min(chunkCount - 1, cur.end));

      let firstVis = -1;
      let lastVis = -1;
      let needBottomExpand = false;
      let needTopExpand = false;
      let elRectTop = 0;

      let outBelowMounted = false;
      let outAboveMounted = false;

      // Primary path: inspect REAL DOM bounding rects of currently mounted chunks so stale estimates
      // or font/image reflows can NEVER strand the viewport inside an empty top/bottom spacer
      if (el) {
        elRectTop = el.getBoundingClientRect().top;
        const firstNode = chunkElMapRef.current.get(safeStart);
        const lastNode = chunkElMapRef.current.get(safeEnd);
        if (firstNode && lastNode) {
          const mountedTopClient = firstNode.getBoundingClientRect().top - elRectTop;
          const mountedBottomClient = lastNode.getBoundingClientRect().bottom - elRectTop;
          const overlapsViewport = mountedBottomClient >= -4 && mountedTopClient <= safeViewHeight + 4;

          if (overlapsViewport) {
            for (let c = safeStart; c <= safeEnd; c++) {
              const node = chunkElMapRef.current.get(c);
              if (!node) continue;
              const r = node.getBoundingClientRect();
              const topC = r.top - elRectTop;
              const bottomC = r.bottom - elRectTop;
              if (bottomC >= 0 && topC <= safeViewHeight) {
                if (firstVis === -1) firstVis = c;
                lastVis = c;
              }
            }
            if (firstVis === -1) {
              firstVis = mountedTopClient > safeViewHeight ? safeStart : safeEnd;
              lastVis = firstVis;
            }
            // Keep at least ~1.2 full screens of real DOM buffered both below and above viewport
            needBottomExpand = safeEnd < chunkCount - 1 && mountedBottomClient < safeViewHeight * 2.2;
            needTopExpand = safeStart > 0 && mountedTopClient > -safeViewHeight * 1.2;
          } else if (mountedBottomClient < -4) {
            outBelowMounted = true;
          } else if (mountedTopClient > safeViewHeight + 4) {
            outAboveMounted = true;
          }
        }
      }

      // Fallback path when viewport jumped completely outside the currently mounted DOM range
      if (firstVis === -1 || lastVis === -1) {
        firstVis = findChunkIndexAtY(Math.max(0, scrollTop));
        lastVis = findChunkIndexAtY(Math.max(0, scrollTop + safeViewHeight));
        if (outBelowMounted && safeEnd < chunkCount - 1) {
          firstVis = Math.max(firstVis, Math.min(chunkCount - 1, safeEnd + 1));
          lastVis = Math.max(lastVis, firstVis);
          needBottomExpand = true;
        } else if (outAboveMounted && safeStart > 0) {
          lastVis = Math.min(lastVis, Math.max(0, safeStart - 1));
          firstVis = Math.min(firstVis, lastVis);
          needTopExpand = true;
        }
      }

      const nearTop = firstVis <= safeStart && safeStart > 0;
      const nearBottom = lastVis >= safeEnd && safeEnd < chunkCount - 1;
      const outOfRange = firstVis > safeEnd || lastVis < safeStart;

      if (nearTop || nearBottom || outOfRange || needTopExpand || needBottomExpand) {
        let nextStart = Math.max(0, firstVis - OVERSCAN_CHUNKS);
        let nextEnd = Math.min(chunkCount - 1, lastVis + OVERSCAN_CHUNKS);

        // If DOM chunks are short and pixel buffer is still low even at OVERSCAN_CHUNKS, grow window further
        if (needBottomExpand && nextEnd <= safeEnd) {
          nextEnd = Math.min(chunkCount - 1, safeEnd + OVERSCAN_CHUNKS);
        }
        if (needTopExpand && nextStart >= safeStart) {
          nextStart = Math.max(0, safeStart - OVERSCAN_CHUNKS);
        }

        if (nextStart !== cur.start || nextEnd !== cur.end) {
          // Record a live DOM anchor chunk in the overlap so scroll position stays pixel-locked across window slides
          if (el && !pendingJumpRef.current) {
            const overlapStart = Math.max(safeStart, nextStart);
            const overlapEnd = Math.min(safeEnd, nextEnd);
            if (overlapStart <= overlapEnd) {
              const anchorIdx = Math.min(overlapEnd, Math.max(overlapStart, firstVis));
              const anchorNode = chunkElMapRef.current.get(anchorIdx);
              if (anchorNode) {
                pendingWindowAnchorRef.current = {
                  chunkIdx: anchorIdx,
                  prevClientOffset: anchorNode.getBoundingClientRect().top - elRectTop,
                };
              }
            }
          }
          mountedRangeRef.current = { start: nextStart, end: nextEnd };
          setMountedRange({ start: nextStart, end: nextEnd });
        }
      }
    };

    const clearTypographyLock = () => {
      pendingTypographyAnchorRef.current = null;
      typographyLockUntilRef.current = 0;
    };

    const estimateViewportTopCharOffset = (
      el: HTMLElement,
      articleEl: HTMLElement,
      rawLen: number
    ): number | null => {
      if (rawLen <= 0) return 0;
      const containerRect = el.getBoundingClientRect();
      const effectiveClientTop = containerRect.top + topClipPxRef.current;
      const nearBlocks = findBlocksInClientYRange(
        articleEl,
        effectiveClientTop - 8,
        containerRect.bottom + 8
      );
      if (nearBlocks.length === 0) return null;

      let chosen: HTMLElement | null = null;
      for (let i = 0; i < nearBlocks.length; i++) {
        const b = nearBlocks[i];
        const r = b.getBoundingClientRect();
        if (r.bottom > effectiveClientTop + 2) {
          chosen = b;
          break;
        }
      }
      if (!chosen) chosen = nearBlocks[nearBlocks.length - 1];

      const start = Number(chosen.getAttribute('data-start-offset'));
      const end = Number(chosen.getAttribute('data-end-offset'));
      if (!Number.isFinite(start) || !Number.isFinite(end)) return null;

      const rect = chosen.getBoundingClientRect();
      if (rect.top >= effectiveClientTop - 2 || rect.height <= 1) {
        return Math.min(rawLen, Math.max(0, start));
      }
      const intraRatio = Math.min(1, Math.max(0, (effectiveClientTop - rect.top) / rect.height));
      return Math.min(rawLen, Math.max(0, start + intraRatio * Math.max(0, end - start)));
    };

    const computeReadMetrics = (exactCharOffset?: number): DocReadMetrics => {
      const raw = contentRef.current;
      if (!raw.trim()) {
        return { progress: 0, progressDecimals: 0, currentPage: 1, totalPages: 1 };
      }
      const el = scrollRef.current;
      const articleEl = articleRef.current;
      if (!el || !articleEl) {
        return { progress: doc.readProgress ?? 0, progressDecimals: 0, currentPage: 1, totalPages: 1 };
      }

      const viewHeight = el.clientHeight;
      if (viewHeight <= 0) {
        return { progress: doc.readProgress ?? 0, progressDecimals: 0, currentPage: 1, totalPages: 1 };
      }

      const containerRect = el.getBoundingClientRect();
      const articleRect = articleEl.getBoundingClientRect();
      const baseOffset = el.scrollTop - containerRect.top;
      const articleBottom = articleRect.bottom + baseOffset;
      const effectiveMax = Math.max(0, articleBottom - viewHeight);

      if (effectiveMax <= 4) {
        return { progress: 100, progressDecimals: 0, currentPage: 1, totalPages: 1 };
      }

      // Effective height advanced per screen turn (accounting for edge-line alignment)
      const effectivePageStep = Math.max(100, viewHeight - Math.round(fontSize * 1.0));
      const totalPages = Math.max(2, 1 + Math.ceil(effectiveMax / effectivePageStep));

      // Minimum decimal places (0..3) such that 2 consecutive page turns ALWAYS change the displayed value
      const conservativePageStep = Math.max(80, viewHeight - Math.round(fontSize * 2.5));
      const twoPageDeltaPct = ((2 * conservativePageStep) / effectiveMax) * 100;
      let progressDecimals = 0;
      if (twoPageDeltaPct < 1) {
        if (twoPageDeltaPct >= 0.1) {
          progressDecimals = 1;
        } else if (twoPageDeltaPct >= 0.01) {
          progressDecimals = 2;
        } else {
          progressDecimals = 3;
        }
      }

      if (el.scrollTop <= 2) {
        return { progress: 0, progressDecimals, currentPage: 1, totalPages };
      }

      if (el.scrollTop >= effectiveMax - 4) {
        return { progress: 100, progressDecimals, currentPage: totalPages, totalPages };
      }

      // Use device-independent character position ratio so the same sentence produces the exact
      // same percentage across phones, e-readers, desktops, font sizes, and virtualized chunks
      const resolvedCharPos =
        typeof exactCharOffset === 'number' && Number.isFinite(exactCharOffset)
          ? Math.min(raw.length, Math.max(0, exactCharOffset))
          : estimateViewportTopCharOffset(el, articleEl, raw.length);
      const rawPct =
        resolvedCharPos !== null && raw.length > 0
          ? Math.min(99.999, Math.max(0, (resolvedCharPos / raw.length) * 100))
          : Math.min(100, Math.max(0, (el.scrollTop / effectiveMax) * 100));
      const progress = Math.round(rawPct * 1000) / 1000;
      const currentPage = Math.min(
        totalPages,
        Math.max(1, 1 + Math.round(el.scrollTop / effectivePageStep))
      );

      return { progress, progressDecimals, currentPage, totalPages };
    };

    const computeReadProgress = (exactCharOffset?: number): number =>
      computeReadMetrics(exactCharOffset).progress;

    const cancelCompletionTimer = () => {
      if (completionTimerRef.current !== null) {
        window.clearTimeout(completionTimerRef.current);
        completionTimerRef.current = null;
      }
      completionTimerModeRef.current = null;
    };

    const evaluateCompletion = (metrics: DocReadMetrics) => {
      const currentDocId = docIdRef.current;
      if (docCompletedAtRef.current || completedFiredDocIdRef.current === currentDocId) {
        cancelCompletionTimer();
        return;
      }
      const raw = contentRef.current;
      const el = scrollRef.current;
      const articleEl = articleRef.current;
      if (!raw.trim() || !el || !articleEl || el.clientHeight <= 0) {
        cancelCompletionTimer();
        return;
      }
      const containerRect = el.getBoundingClientRect();
      const articleRect = articleEl.getBoundingClientRect();
      const baseOffset = el.scrollTop - containerRect.top;
      const articleBottom = articleRect.bottom + baseOffset;
      const effectiveMax = Math.max(0, articleBottom - el.clientHeight);
      const isSingleScreen = metrics.totalPages === 1 && effectiveMax <= 4;
      const isAtEnd =
        !isSingleScreen && (el.scrollTop >= effectiveMax - 24 || metrics.progress >= 98);

      if (!isSingleScreen && !isAtEnd) {
        cancelCompletionTimer();
        return;
      }

      const mode: 'single' | 'end' = isSingleScreen ? 'single' : 'end';
      if (completionTimerModeRef.current === mode && completionTimerRef.current !== null) {
        return;
      }
      cancelCompletionTimer();
      completionTimerModeRef.current = mode;
      const dwellMs = mode === 'single' ? 5000 : 2000;
      completionTimerRef.current = window.setTimeout(() => {
        completionTimerRef.current = null;
        completionTimerModeRef.current = null;
        if (docIdRef.current !== currentDocId) return;
        if (docCompletedAtRef.current || completedFiredDocIdRef.current === currentDocId) return;
        completedFiredDocIdRef.current = currentDocId;
        onDocCompletedRef.current?.(currentDocId);
      }, dwellMs);
    };

    const reportReadProgress = (exactCharOffset?: number): number => {
      const metrics = computeReadMetrics(exactCharOffset);
      if (metrics.progress !== lastReportedProgressRef.current) {
        lastReportedProgressRef.current = metrics.progress;
        onReadProgressChangeRef.current?.(metrics.progress);
      }
      const pageKey = `${metrics.progress}|${metrics.progressDecimals}|${metrics.currentPage}/${metrics.totalPages}`;
      if (pageKey !== lastReportedPageKeyRef.current) {
        lastReportedPageKeyRef.current = pageKey;
        onReadMetricsChangeRef.current?.(metrics);
      }
      evaluateCompletion(metrics);
      return metrics.progress;
    };

    const captureCurrentCharOffset = (): number => {
      const raw = contentRef.current;
      if (!raw) return 0;

      const el = scrollRef.current;
      const articleEl = articleRef.current;
      if (!el || !articleEl) return 0;
      if (el.scrollTop <= 10) {
        return blocks[0]?.startOffset ?? 0;
      }

      const viewTop = el.scrollTop;
      const viewHeight = el.clientHeight;
      const lines = collectVisualLinesInBand(
        el,
        articleEl,
        Math.max(0, viewTop - 24),
        viewTop + Math.min(viewHeight, 260)
      );
      const effectiveViewTop = viewTop + topClipPxRef.current;
      let targetIdx = lines.findIndex((line) => {
        if (!line.text.trim()) return false;
        const lineHeight = Math.max(12, line.bottom - line.top);
        const minKeep = Math.min(10, Math.max(4, lineHeight * 0.45));
        return line.bottom > effectiveViewTop + minKeep;
      });
      if (targetIdx === -1) {
        for (let idx = lines.length - 1; idx >= 0; idx--) {
          if (lines[idx].text.trim()) {
            targetIdx = idx;
            break;
          }
        }
        if (targetIdx === -1) {
          // Fallback ratio when scrolled into bottom spacer
          const pct = computeReadProgress();
          return Math.round((pct / 100) * raw.length);
        }
      }

      const firstLine = lines[targetIdx];
      const exactText =
        extractExactVisualLineText(el, articleEl, firstLine.top, firstLine.bottom) ||
        firstLine.text;

      return resolveReadViewportCharOffset(
        el,
        articleEl,
        raw,
        firstLine.top,
        firstLine.bottom,
        exactText
      );
    };

    const emitCurrentViewState = () => {
      if (isRestoringViewport()) return;
      const el = scrollRef.current;
      const scrollTop = el?.scrollTop ?? 0;
      const charOffset = captureCurrentCharOffset();
      const readProgress = reportReadProgress(charOffset);
      onViewStateChangeRef.current({ mode: 'read', scrollTop, charOffset, readProgress });
    };

    const scheduleEmitViewState = (delayMs = 380) => {
      if (isRestoringViewport()) return;
      if (debounceScrollRef.current) {
        window.clearTimeout(debounceScrollRef.current);
      }
      debounceScrollRef.current = window.setTimeout(() => {
        debounceScrollRef.current = null;
        emitCurrentViewState();
      }, delayMs);
    };

    // Reset transient UI state when switching documents
    useEffect(() => {
      hadSelectionOnDownRef.current = false;
      lastReportedProgressRef.current = -1;
      lastReportedPageKeyRef.current = '';
      lastReportedVisibleNotesKeyRef.current = '';
      setFetchError(null);
      setArticleOverflow(false);
      setShowOutline(false);
      setCopyPopover(null);
      topClipPxRef.current = 0;
      bottomClipPxRef.current = 0;
      setTopClipPx(0);
      setBottomClipPx(0);
      setEndPageSpacerHeightSync(0);
    }, [doc.id]);

    const setEndPageSpacerHeightSync = (px: number) => {
      const clamped = Math.max(0, Math.round(px));
      if (endPageSpacerHeightRef.current === clamped) return;
      endPageSpacerHeightRef.current = clamped;
      if (endPageSpacerRef.current) {
        endPageSpacerRef.current.style.height = `${clamped}px`;
      }
    };

    const getNaturalMaxScroll = (el: HTMLElement): number => {
      const currentSpacer = endPageSpacerHeightRef.current;
      const naturalScrollHeight = Math.max(el.clientHeight, el.scrollHeight - currentSpacer);
      return Math.max(0, naturalScrollHeight - el.clientHeight);
    };

    // Measure whether rendered document overflows the reading viewport
    const measureReadOverflow = () => {
      const el = scrollRef.current;
      const articleEl = articleRef.current;
      if (!el || !articleEl) return false;
      const needed = isVirtualized || articleEl.offsetHeight > el.clientHeight + 4;
      if (needed !== articleOverflowRef.current) {
        articleOverflowRef.current = needed;
        setArticleOverflow(needed);
        return true;
      }
      return false;
    };

    // Mask partially clipped lines at both top and bottom edges of Browse viewport (fast edge-only scan)
    const updateEdgeClips = () => {
      const el = scrollRef.current;
      const articleEl = articleRef.current;
      if (!el || !articleEl) {
        topClipPxRef.current = 0;
        bottomClipPxRef.current = 0;
        setTopClipPx((prev) => (prev === 0 ? prev : 0));
        setBottomClipPx((prev) => (prev === 0 ? prev : 0));
        return;
      }
      if (endPageSpacerHeightRef.current > 0) {
        const naturalMax = getNaturalMaxScroll(el);
        const neededSpacer = Math.max(0, Math.ceil(el.scrollTop - naturalMax));
        if (neededSpacer < endPageSpacerHeightRef.current) {
          setEndPageSpacerHeightSync(neededSpacer);
        }
      }
      const viewTop = el.scrollTop;
      const viewHeight = el.clientHeight;
      const maxScroll = Math.max(0, el.scrollHeight - viewHeight);
      if (viewHeight <= 0 || maxScroll <= 2) {
        topClipPxRef.current = 0;
        bottomClipPxRef.current = 0;
        setTopClipPx((prev) => (prev === 0 ? prev : 0));
        setBottomClipPx((prev) => (prev === 0 ? prev : 0));
        reportVisibleNotesRef.current();
        return;
      }

      const rawViewBottom = viewTop + viewHeight;
      const mediaBand = Math.max(72, Math.round(viewHeight * 0.78));

      // Top edge clip: scan lines/media touching the top edge
      let nextTop = 0;
      if (viewTop > 1.5) {
        const topLines = collectVisualLinesInBand(
          el,
          articleEl,
          Math.max(0, viewTop - mediaBand),
          viewTop + mediaBand
        );
        const topCutIdx = topLines.findIndex(
          (line) => line.top < viewTop - 0.5 && line.bottom > viewTop + 0.5
        );
        if (topCutIdx !== -1) {
          const topCutLine = topLines[topCutIdx];
          if (topCutLine.bottom < rawViewBottom - 4) {
            const nextLineTop =
              topCutIdx + 1 < topLines.length ? topLines[topCutIdx + 1].top : rawViewBottom;
            const safeTopCutY = Math.min(nextLineTop - 0.5, topCutLine.bottom + 1);
            const maxMask = topCutLine.isMedia ? Math.max(56, Math.floor(viewHeight * 0.5)) : 56;
            nextTop = Math.max(0, Math.min(maxMask, Math.ceil(safeTopCutY - viewTop)));
          }
        }
      }

      // Bottom edge clip: scan lines/media touching the bottom edge
      let nextBottom = 0;
      if (viewTop < maxScroll - 1.5) {
        const bottomLines = collectVisualLinesInBand(
          el,
          articleEl,
          Math.max(0, rawViewBottom - mediaBand),
          rawViewBottom + mediaBand
        );
        const bottomCutIdx = bottomLines.findIndex(
          (line) => line.top < rawViewBottom - 0.5 && line.bottom > rawViewBottom + 0.5
        );
        if (bottomCutIdx !== -1) {
          const bottomCutLine = bottomLines[bottomCutIdx];
          const minRemainingVisible = bottomCutLine.isMedia ? 64 : 4;
          if (bottomCutLine.top > viewTop + nextTop + minRemainingVisible) {
            const prevLineBottom =
              bottomCutIdx > 0 ? bottomLines[bottomCutIdx - 1].bottom : viewTop;
            const safeBottomCutY = Math.max(prevLineBottom + 0.5, bottomCutLine.top - 1);
            const maxMask = bottomCutLine.isMedia
              ? Math.max(56, viewHeight - minRemainingVisible)
              : 56;
            nextBottom = Math.max(0, Math.min(maxMask, Math.ceil(rawViewBottom - safeBottomCutY)));
          }
        }
      }

      topClipPxRef.current = nextTop;
      bottomClipPxRef.current = nextBottom;
      setTopClipPx((prev) => (prev === nextTop ? prev : nextTop));
      setBottomClipPx((prev) => (prev === nextBottom ? prev : nextBottom));
      reportVisibleNotesRef.current();
    };

    const computeScreenNoteAnchorContext = (): ScreenNoteAnchorContext | null => {
      const el = scrollRef.current;
      const articleEl = articleRef.current;
      const raw = contentRef.current;
      if (!el || !articleEl || blocks.length === 0) return null;

      // Anchor bookmark directly to the start of the first visible visual line on screen
      const firstLineOffset = captureCurrentCharOffset();
      const viewTop = el.scrollTop;
      const lines = collectVisualLinesInBand(
        el,
        articleEl,
        Math.max(0, viewTop - 24),
        viewTop + Math.min(el.clientHeight, 260)
      );
      const effectiveViewTop = viewTop + topClipPxRef.current;
      const firstVisLine = lines.find((line) => {
        if (!line.text.trim()) return false;
        const lh = Math.max(12, line.bottom - line.top);
        const minKeep = Math.min(10, Math.max(4, lh * 0.45));
        return line.bottom > effectiveViewTop + minKeep;
      });
      const fallbackBlock = blocks[findBlockIndexByCharOffset(blocks, firstLineOffset)] ?? blocks[0];
      const anchorText = extractNoteAnchorText(
        raw,
        firstLineOffset,
        firstVisLine?.text || getBlockPlainText(fallbackBlock)
      );

      // Check whether an existing bookmark already sits on this exact first visible line
      let existingNoteOnFirstLine: ReadingNote | null = null;
      const targetBox = findVisualLineBoxForCharOffset(el, articleEl, raw, firstLineOffset);
      for (const note of activeNotesRef.current) {
        if (Math.abs(note.charOffset - firstLineOffset) <= 2) {
          existingNoteOnFirstLine = note;
          break;
        }
        if (targetBox) {
          const noteBox = findVisualLineBoxForCharOffset(el, articleEl, raw, note.charOffset);
          if (noteBox && Math.abs(noteBox.top - targetBox.top) <= Math.max(6, targetBox.height * 0.45)) {
            existingNoteOnFirstLine = note;
            break;
          }
        }
      }

      return {
        defaultAnchor: {
          charOffset: firstLineOffset,
          anchorText,
        },
        screenNoteIds: existingNoteOnFirstLine ? [existingNoteOnFirstLine.id] : [],
        defaultAnchorHasNote: Boolean(existingNoteOnFirstLine),
        defaultAnchorNoteId: existingNoteOnFirstLine?.id ?? null,
      };
    };

    const reportVisibleNotes = () => {
      if (!onVisibleNotesChangeRef.current) return;
      const ctx = computeScreenNoteAnchorContext();
      const ids = ctx?.screenNoteIds ?? [];
      const key = ids.join(',');
      if (key !== lastReportedVisibleNotesKeyRef.current) {
        lastReportedVisibleNotesKeyRef.current = key;
        onVisibleNotesChangeRef.current?.(ids);
      }
    };

    const reportVisibleNotesRef = useRef(reportVisibleNotes);
    reportVisibleNotesRef.current = reportVisibleNotes;

    useEffect(() => {
      const raf = window.requestAnimationFrame(() => {
        reportVisibleNotesRef.current();
      });
      return () => window.cancelAnimationFrame(raf);
    }, [doc.id, activeNotes, blocks]);

    // Synchronously align margin bookmark ribbons to exact visual lines on layout/content/bookmark changes
    useLayoutEffect(() => {
      recomputeMarginMarkers();
    }, [
      doc.id,
      content,
      activeNotes,
      pendingBookmarkCharOffset,
      fontSize,
      autoHyphenate,
      contentWidth,
      mountedRange.start,
      mountedRange.end,
      recomputeMarginMarkers,
    ]);

    const recomputeHighlightOverlay = useCallback(
      (allowAutoFollow: boolean, isForceFollow = false) => {
        const range = activeHighlightRangeRef.current;
        const el = scrollRef.current;
        const articleEl = articleRef.current;
        const raw = contentRef.current;
        if (!range || !el || !articleEl || !raw || range.end <= range.start) {
          lastFollowedHighlightStartRef.current = null;
          setHighlightBoxes((prev) => (prev.length === 0 ? prev : []));
          return;
        }

        const safeStart = Math.max(0, Math.min(raw.length, range.start));
        const safeEnd = Math.max(safeStart, Math.min(raw.length, range.end));
        if (safeEnd <= safeStart) {
          setHighlightBoxes((prev) => (prev.length === 0 ? prev : []));
          return;
        }

        const boxes = findTextHighlightBoxesForCharRange(articleEl, raw, safeStart, safeEnd);

        const canAutoFollow =
          allowAutoFollow &&
          followActiveHighlightRef.current &&
          lastFollowedHighlightStartRef.current !== safeStart &&
          !isUserPressing() &&
          performance.now() - lastManualScrollAtRef.current > 3500 &&
          !isMdictPopupOpenRef.current &&
          !showOutlineRef.current &&
          !previewImageRef.current &&
          !copyPopoverRef.current &&
          !webCustomSelectionRef.current &&
          !(window.getSelection()?.toString()?.trim());

        if (canAutoFollow) {
          let shouldJump = false;
          if (boxes.length === 0) {
            shouldJump = true;
          } else {
            const containerRect = el.getBoundingClientRect();
            const articleRect = articleEl.getBoundingClientRect();
            const articleTopInScroll = articleRect.top - containerRect.top + el.scrollTop;
            const effectiveTop = el.scrollTop + topClipPxRef.current;
            const effectiveBottom = el.scrollTop + el.clientHeight - bottomClipPxRef.current;
            let minTop = Infinity;
            let maxBottom = -Infinity;
            for (const b of boxes) {
              const t = b.top + articleTopInScroll;
              const bot = t + b.height;
              if (t < minTop) minTop = t;
              if (bot > maxBottom) maxBottom = bot;
            }
            const fitsInViewport = maxBottom - minTop <= el.clientHeight * 0.75;
            if (isForceFollow) {
              shouldJump = fitsInViewport
                ? minTop < effectiveTop - 4 || maxBottom > effectiveBottom - 2
                : minTop < effectiveTop - 4 || minTop > effectiveBottom - 28;
            } else if (fitsInViewport) {
              const tailStillVisibleOnCurrentPage =
                minTop < effectiveTop - 4 &&
                maxBottom > effectiveTop + 6 &&
                maxBottom <= effectiveBottom - 2;
              const startsInUpperPageAndCrossesFold =
                minTop >= effectiveTop - 4 &&
                minTop <= effectiveTop + el.clientHeight * 0.35 &&
                maxBottom > effectiveBottom - 2;
              shouldJump =
                !tailStillVisibleOnCurrentPage &&
                !startsInUpperPageAndCrossesFold &&
                (minTop < effectiveTop - 4 || maxBottom > effectiveBottom - 2);
            } else {
              const bodyVisibleOnCurrentPage =
                minTop < effectiveTop - 4 && maxBottom > effectiveTop + 24;
              shouldJump =
                !bodyVisibleOnCurrentPage &&
                (minTop < effectiveTop - 4 || minTop > effectiveBottom - 28);
            }
          }

          if (shouldJump) {
            lastFollowedHighlightStartRef.current = safeStart;
            jumpToCharOffsetInternal(safeStart, true);
            window.requestAnimationFrame(() => {
              const curRange = activeHighlightRangeRef.current;
              const curArt = articleRef.current;
              const curRaw = contentRef.current;
              if (!curRange || !curArt || !curRaw) return;
              const nextBoxes = findTextHighlightBoxesForCharRange(
                curArt,
                curRaw,
                curRange.start,
                curRange.end
              );
              setHighlightBoxes(nextBoxes);
            });
            return;
          }
        }

        setHighlightBoxes((prev) => {
          if (
            prev.length === boxes.length &&
            prev.every(
              (p, i) =>
                Math.abs(p.top - boxes[i].top) <= 1 &&
                Math.abs(p.left - boxes[i].left) <= 1 &&
                Math.abs(p.width - boxes[i].width) <= 1 &&
                Math.abs(p.height - boxes[i].height) <= 1
            )
          ) {
            return prev;
          }
          return boxes;
        });
      },
      // eslint-disable-next-line react-hooks/exhaustive-deps
      []
    );

    const recomputeHighlightOverlayRef = useRef(recomputeHighlightOverlay);
    recomputeHighlightOverlayRef.current = recomputeHighlightOverlay;

    const cancelUserViewportNavigatedTimer = () => {
      if (userNavTimerRef.current !== null) {
        window.clearTimeout(userNavTimerRef.current);
        userNavTimerRef.current = null;
      }
    };

    const scheduleUserViewportNavigated = (
      reason: 'page-up' | 'page-down' | 'scroll' | 'jump',
      delayMs: number
    ) => {
      if (!onUserViewportNavigatedRef.current) return;
      cancelUserViewportNavigatedTimer();
      const fire = () => {
        userNavTimerRef.current = null;
        if (!onUserViewportNavigatedRef.current) return;
        if (isRestoringViewport()) return;
        if (
          isMdictPopupOpenRef.current ||
          showOutlineRef.current ||
          previewImageRef.current ||
          copyPopoverRef.current ||
          webCustomSelectionRef.current ||
          Boolean(window.getSelection()?.toString()?.trim())
        ) {
          return;
        }
        const vis = computeVisibleCharOffsetRange();
        onUserViewportNavigatedRef.current({
          reason,
          visibleStartOffset: vis.start,
          visibleEndOffset: vis.end,
        });
      };
      if (delayMs <= 0) {
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(fire);
        });
      } else {
        userNavTimerRef.current = window.setTimeout(fire, delayMs);
      }
    };

    useEffect(() => {
      return () => {
        cancelUserViewportNavigatedTimer();
      };
    }, []);

    useLayoutEffect(() => {
      let isForceFollow = false;
      if (forceFollowNonce !== prevForceFollowNonceRef.current) {
        prevForceFollowNonceRef.current = forceFollowNonce;
        isForceFollow = true;
        cancelUserViewportNavigatedTimer();
        lastManualScrollAtRef.current = 0;
        lastFollowedHighlightStartRef.current = null;
      }
      recomputeHighlightOverlay(true, isForceFollow);
    }, [
      activeHighlightRange?.start,
      activeHighlightRange?.end,
      followActiveHighlight,
      forceFollowNonce,
      doc.id,
      content,
      fontSize,
      autoHyphenate,
      contentWidth,
      mountedRange.start,
      mountedRange.end,
      recomputeHighlightOverlay,
    ]);

    useEffect(() => {
      let cancelled = false;
      document.fonts?.ready
        ?.then(() => {
          if (!cancelled) {
            recomputeMarginMarkersRef.current();
          }
        })
        .catch(() => {
          // ignore
        });
      return () => {
        cancelled = true;
      };
    }, [doc.id, fontSize]);

    const scheduleEdgeClipUpdate = () => {
      if (clipRafRef.current !== null) {
        window.cancelAnimationFrame(clipRafRef.current);
      }
      clipRafRef.current = window.requestAnimationFrame(() => {
        clipRafRef.current = null;
        updateEdgeClips();
        reportReadProgress();
        reportVisibleNotes();
      });
    };

    const scheduleEdgeClipUpdateRef = useRef(scheduleEdgeClipUpdate);
    scheduleEdgeClipUpdateRef.current = scheduleEdgeClipUpdate;

    const handleDocImageLoaded = useCallback(() => {
      measureMountedChunksNowRef.current();
      scheduleEdgeClipUpdateRef.current();
      recomputeMarginMarkersRef.current();
      recomputeHighlightOverlayRef.current(false);
    }, []);

    const handleDocImagePreview = useCallback((payload: DocImagePreviewPayload) => {
      setPreviewImage(payload);
    }, []);

    const isPointInEdgeClipMask = useCallback((clientY: number): boolean => {
      const el = scrollRef.current;
      if (!el) return false;
      const topMask = topClipPxRef.current;
      const bottomMask = bottomClipPxRef.current;
      if (topMask <= 0 && bottomMask <= 0) return false;
      const rect = el.getBoundingClientRect();
      const yPx = clientY - rect.top;
      return (
        (topMask > 0 && yPx < topMask) ||
        (bottomMask > 0 && yPx > rect.height - bottomMask)
      );
    }, []);

    const ensureChunkMountedForBlock = (blockIdx: number): boolean => {
      if (!isVirtualized || chunkCount === 0) return false;
      const targetChunk = Math.min(
        chunkCount - 1,
        Math.max(0, Math.floor(blockIdx / CHUNK_SIZE))
      );
      const cur = mountedRangeRef.current;
      if (targetChunk >= cur.start && targetChunk <= cur.end) {
        return false;
      }
      const nextStart = Math.max(0, targetChunk - OVERSCAN_CHUNKS);
      const nextEnd = Math.min(chunkCount - 1, targetChunk + OVERSCAN_CHUNKS);
      mountedRangeRef.current = { start: nextStart, end: nextEnd };
      setMountedRange({ start: nextStart, end: nextEnd });
      return true;
    };

    const scrollReadToCharOffset = (charOffset: number): number => {
      const el = scrollRef.current;
      const articleEl = articleRef.current;
      if (!el || !articleEl) return 0;

      if (isVirtualized && charOffset > 0) {
        const blockIdx = findBlockIndexByCharOffset(blocks, charOffset);
        if (ensureChunkMountedForBlock(blockIdx)) {
          pendingJumpRef.current = { kind: 'charOffset', charOffset };
          const estTop = getChunkTopOffset(Math.floor(blockIdx / CHUNK_SIZE));
          lastProgrammaticScrollAtRef.current = performance.now();
          el.scrollTop = estTop;
          lastProgrammaticScrollTopRef.current = el.scrollTop;
          return el.scrollTop;
        }
      }

      const naturalMax = getNaturalMaxScroll(el);
      let targetTop = 0;
      if (charOffset > 0) {
        const matchedTop = findScrollTopForCharOffset(el, articleEl, contentRef.current, charOffset);
        if (matchedTop !== null) {
          targetTop = Math.max(0, Math.floor(matchedTop) - 4);
        } else {
          const ratio = charOffset / Math.max(1, contentRef.current.length);
          targetTop = Math.round(ratio * naturalMax);
        }
      }

      const neededSpacer = Math.max(0, Math.ceil(targetTop - naturalMax));
      setEndPageSpacerHeightSync(neededSpacer);
      lastProgrammaticScrollAtRef.current = performance.now();
      el.scrollTop = targetTop;
      lastProgrammaticScrollTopRef.current = el.scrollTop;
      updateEdgeClips();
      return el.scrollTop;
    };

    const applyTypographyAnchorIfLocked = () => {
      const anchor = pendingTypographyAnchorRef.current;
      if (!anchor) return false;
      if (Date.now() > typographyLockUntilRef.current) {
        clearTypographyLock();
        return false;
      }

      const el = scrollRef.current;
      const articleEl = articleRef.current;
      if (!el || !articleEl) return false;
      if (measureReadOverflow()) return true;

      const targetOffset = anchor.kind === 'top' ? 0 : anchor.charOffset;
      const nextTop = scrollReadToCharOffset(targetOffset);
      const readProgress = reportReadProgress(targetOffset);
      onViewStateChangeRef.current({
        mode: 'read',
        scrollTop: nextTop,
        charOffset: targetOffset,
        readProgress,
      });
      return true;
    };

    // Measure mounted virtual chunks synchronously & keep viewport pixel-locked across window slides
    useLayoutEffect(() => {
      if (!isVirtualized) {
        prevLayoutMountedRangeRef.current = null;
        return;
      }
      const el = scrollRef.current;
      if (!el) return;

      const prevRange = prevLayoutMountedRangeRef.current;
      const rangeChanged =
        prevRange !== null &&
        (prevRange.start !== mountedRange.start || prevRange.end !== mountedRange.end);
      prevLayoutMountedRangeRef.current = { start: mountedRange.start, end: mountedRange.end };

      const viewTop = el.scrollTop;
      const firstVisChunk = findChunkIndexAtY(Math.max(0, viewTop));
      let aboveDelta = 0;

      for (let c = mountedRange.start; c <= mountedRange.end; c++) {
        const node = chunkElMapRef.current.get(c);
        if (!node) continue;
        const measured = Math.round(node.offsetHeight);
        if (measured <= 0) continue;
        const prev = measuredChunkHeightsRef.current[c] || chunkEstimatedHeights[c] || 0;
        if (measured !== prev) {
          measuredChunkHeightsRef.current[c] = measured;
          // Only accumulate fallback aboveDelta for chunks that newly entered the mounted window above viewport
          const wasMounted = prevRange !== null && c >= prevRange.start && c <= prevRange.end;
          if (rangeChanged && !wasMounted && c < firstVisChunk && !pendingJumpRef.current) {
            aboveDelta += measured - prev;
          }
        }
      }

      // Prefer exact live DOM anchor compensation over estimated aboveDelta to prevent any drift/blank gap
      const winAnchor = pendingWindowAnchorRef.current;
      pendingWindowAnchorRef.current = null;
      if (winAnchor && !pendingJumpRef.current) {
        const anchorNode = chunkElMapRef.current.get(winAnchor.chunkIdx);
        if (anchorNode) {
          const elRectTop = el.getBoundingClientRect().top;
          const newClientOffset = anchorNode.getBoundingClientRect().top - elRectTop;
          const delta = Math.round(newClientOffset - winAnchor.prevClientOffset);
          if (Math.abs(delta) >= 1) {
            lastProgrammaticScrollAtRef.current = performance.now();
            el.scrollTop = Math.max(0, el.scrollTop + delta);
            lastProgrammaticScrollTopRef.current = el.scrollTop;
          }
        }
      } else if (aboveDelta !== 0 && !pendingJumpRef.current) {
        lastProgrammaticScrollAtRef.current = performance.now();
        el.scrollTop = Math.max(0, el.scrollTop + aboveDelta);
        lastProgrammaticScrollTopRef.current = el.scrollTop;
      }

      // Complete any deferred jump now that the target chunk is mounted in the DOM
      const jump = pendingJumpRef.current;
      if (jump && articleRef.current) {
        pendingJumpRef.current = null;
        if (jump.kind === 'tocId') {
          const targetEl = articleRef.current.querySelector<HTMLElement>(
            `[data-toc-id="${jump.tocId}"]`
          );
          if (targetEl) {
            const containerRect = el.getBoundingClientRect();
            const elRect = targetEl.getBoundingClientRect();
            const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
            const rawTop = elRect.top - containerRect.top + el.scrollTop - 4;
            lastProgrammaticScrollAtRef.current = performance.now();
            el.scrollTop = Math.min(maxScroll, Math.max(0, Math.round(rawTop)));
            lastProgrammaticScrollTopRef.current = el.scrollTop;
          }
        } else {
          scrollReadToCharOffset(jump.charOffset);
        }
        updateEdgeClips();
        reportReadProgress();
        return;
      }

      // Self-healing guard: if viewport is still not covered by real mounted DOM (e.g. ultra-short chunks),
      // immediately expand/re-center the window so a blank spacer page can never persist
      if (restoredDocKeyRef.current === restoreKey && el.clientHeight > 0) {
        const firstNode = chunkElMapRef.current.get(mountedRange.start);
        const lastNode = chunkElMapRef.current.get(mountedRange.end);
        if (firstNode && lastNode) {
          const elRectTop = el.getBoundingClientRect().top;
          const mountedTopClient = firstNode.getBoundingClientRect().top - elRectTop;
          const mountedBottomClient = lastNode.getBoundingClientRect().bottom - elRectTop;
          const uncoveredBottom =
            mountedRange.end < chunkCount - 1 && mountedBottomClient < el.clientHeight + 40;
          const uncoveredTop = mountedRange.start > 0 && mountedTopClient > -40;
          if (uncoveredBottom || uncoveredTop) {
            syncMountedWindowToScroll(el.scrollTop, el.clientHeight);
          }
        }
        updateEdgeClips();
        reportReadProgress();
      }
    }, [isVirtualized, mountedRange, fontSize, autoHyphenate, contentWidth, doc.id, content, restoreKey]);

    useLayoutEffect(() => {
      measureReadOverflow();
      if (!applyTypographyAnchorIfLocked()) {
        updateEdgeClips();
        reportReadProgress();
      }
    }, [content, doc.id, fontSize, autoHyphenate, articleOverflow]);

    useEffect(() => {
      if (typeof ResizeObserver === 'undefined') return;
      const el = scrollRef.current;
      const articleEl = articleRef.current;
      if (!el || !articleEl) return;
      const ro = new ResizeObserver(() => {
        const nextW = Math.round(articleEl.clientWidth);
        if (nextW > 120) {
          setContentWidth((prev) => {
            if (Math.abs(prev - nextW) <= 6) return prev;
            // Capture reading anchor before contentWidth resets virtual chunk heights so scroll never drifts
            if (
              restoredDocKeyRef.current === restoreKeyRef.current &&
              !pendingTypographyAnchorRef.current &&
              el.scrollTop > 10
            ) {
              const anchorOffset = captureCurrentCharOffset();
              pendingTypographyAnchorRef.current = { kind: 'read', charOffset: anchorOffset };
              typographyLockUntilRef.current = Date.now() + 1200;
            }
            return nextW;
          });
        }
        const needed = isVirtualized || articleEl.offsetHeight > el.clientHeight + 4;
        setArticleOverflow((prev) => (prev === needed ? prev : needed));
        if (pendingTypographyAnchorRef.current && Date.now() <= typographyLockUntilRef.current) {
          applyTypographyAnchorIfLocked();
        } else {
          measureMountedChunksNowRef.current();
          scheduleEdgeClipUpdate();
        }
      });
      ro.observe(el);
      ro.observe(articleEl);
      return () => ro.disconnect();
    }, [doc.id, fontSize, isVirtualized]);

    // Re-anchor & refresh edge clips when bundled @fontsource woff2 unicode-range subsets finish swapping in
    useEffect(() => {
      if (typeof document === 'undefined' || !('fonts' in document)) return;
      let cancelled = false;
      let rafId: number | null = null;
      const onFontSwap = () => {
        if (cancelled) return;
        if (rafId !== null) window.cancelAnimationFrame(rafId);
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          if (cancelled) return;
          measureMountedChunksNowRef.current();
          if (pendingTypographyAnchorRef.current && Date.now() <= typographyLockUntilRef.current) {
            applyTypographyAnchorIfLocked();
          } else {
            measureReadOverflow();
            updateEdgeClips();
            reportReadProgress();
          }
        });
      };

      const fontSet = document.fonts;
      fontSet.addEventListener('loadingdone', onFontSwap);
      fontSet.ready.then(onFontSwap).catch(() => {});
      return () => {
        cancelled = true;
        fontSet.removeEventListener('loadingdone', onFontSwap);
        if (rafId !== null) window.cancelAnimationFrame(rafId);
      };
    }, [fontSize, doc.id]);

    // Restore saved reading progress (preferring canonical synced charOffset over raw scrollTop)
    useLayoutEffect(() => {
      if (restoredDocKeyRef.current === restoreKey) return;
      if (
        isVirtualized &&
        (mountedRange.start !== mountedRangeRef.current.start ||
          mountedRange.end !== mountedRangeRef.current.end)
      ) {
        return;
      }
      if (measureReadOverflow()) return;
      restoredDocKeyRef.current = restoreKey;

      const savedCharOffset =
        typeof doc.lastCharOffset === 'number' && Number.isFinite(doc.lastCharOffset)
          ? Math.max(0, Math.min(contentRef.current.length, Math.round(doc.lastCharOffset)))
          : null;

      if (savedCharOffset !== null && savedCharOffset > 0) {
        scrollReadToCharOffset(savedCharOffset);
        pendingTypographyAnchorRef.current = { kind: 'read', charOffset: savedCharOffset };
        typographyLockUntilRef.current = Date.now() + 1800;
        reportReadProgress(savedCharOffset);
        return;
      }

      const targetEl = scrollRef.current;
      if (!targetEl) return;
      lastProgrammaticScrollAtRef.current = performance.now();
      targetEl.scrollTop = savedCharOffset === 0 ? 0 : (doc.lastScrollTop ?? 0);
      lastProgrammaticScrollTopRef.current = targetEl.scrollTop;
      if (isVirtualized) {
        syncMountedWindowToScroll(targetEl.scrollTop, targetEl.clientHeight);
      }
      updateEdgeClips();
      reportReadProgress();
    }, [
      restoreKey,
      doc.id,
      doc.lastCharOffset,
      doc.lastScrollTop,
      articleOverflow,
      isVirtualized,
      mountedRange.start,
      mountedRange.end,
    ]);

    // Persist reading progress immediately when app is backgrounded or closed
    useEffect(() => {
      const persistNow = () => {
        if (debounceScrollRef.current) {
          window.clearTimeout(debounceScrollRef.current);
          debounceScrollRef.current = null;
        }
        emitCurrentViewState();
      };
      const onVisChange = () => {
        if (document.visibilityState === 'hidden') {
          persistNow();
        }
      };
      document.addEventListener('visibilitychange', onVisChange);
      window.addEventListener('pagehide', persistNow);
      return () => {
        document.removeEventListener('visibilitychange', onVisChange);
        window.removeEventListener('pagehide', persistNow);
      };
    }, []);

    useEffect(() => {
      return () => {
        if (debounceScrollRef.current) window.clearTimeout(debounceScrollRef.current);
        if (clipRafRef.current !== null) window.cancelAnimationFrame(clipRafRef.current);
      };
    }, []);

    useImperativeHandle(ref, () => ({
      captureTypographyAnchor() {
        const now = Date.now();
        if (pendingTypographyAnchorRef.current && now <= typographyLockUntilRef.current) {
          typographyLockUntilRef.current = now + 2500;
          return;
        }
        const activeEl = scrollRef.current;
        if (!activeEl) return;

        if (activeEl.scrollTop <= 10 || !articleOverflowRef.current) {
          pendingTypographyAnchorRef.current = { kind: 'top' };
          typographyLockUntilRef.current = now + 2500;
          return;
        }

        const charOffset = captureCurrentCharOffset();
        pendingTypographyAnchorRef.current = {
          kind: 'read',
          charOffset,
        };
        typographyLockUntilRef.current = now + 2500;
      },
      flushAndCaptureViewState(options?: { finalizeCompletion?: boolean }) {
        if (debounceScrollRef.current) {
          window.clearTimeout(debounceScrollRef.current);
          debounceScrollRef.current = null;
        }
        if (isRestoringViewport()) {
          const curDoc = docRef.current;
          const safeOffset = Math.max(
            0,
            Math.min(contentRef.current.length, Math.round(curDoc.lastCharOffset ?? 0))
          );
          return {
            mode: 'read',
            scrollTop: Math.max(0, Math.round(curDoc.lastScrollTop ?? 0)),
            charOffset: safeOffset,
            readProgress: curDoc.readProgress ?? computeReadProgress(safeOffset),
          };
        }
        const activeEl = scrollRef.current;
        const charOffset = captureCurrentCharOffset();
        const metrics = computeReadMetrics(charOffset);
        if (options?.finalizeCompletion) {
          const currentDocId = docIdRef.current;
          const raw = contentRef.current;
          const articleEl = articleRef.current;
          if (
            raw.trim() &&
            activeEl &&
            articleEl &&
            activeEl.clientHeight > 0 &&
            !docCompletedAtRef.current &&
            completedFiredDocIdRef.current !== currentDocId
          ) {
            const containerRect = activeEl.getBoundingClientRect();
            const articleRect = articleEl.getBoundingClientRect();
            const baseOffset = activeEl.scrollTop - containerRect.top;
            const articleBottom = articleRect.bottom + baseOffset;
            const effectiveMax = Math.max(0, articleBottom - activeEl.clientHeight);
            const isSingleScreen = metrics.totalPages === 1 && effectiveMax <= 4;
            const isAtEnd =
              !isSingleScreen && (activeEl.scrollTop >= effectiveMax - 24 || metrics.progress >= 98);
            const stayedMs = Date.now() - docOpenedAtRef.current;
            if (isAtEnd || (isSingleScreen && stayedMs >= 2000)) {
              cancelCompletionTimer();
              completedFiredDocIdRef.current = currentDocId;
              onDocCompletedRef.current?.(currentDocId);
            }
          }
        }
        return {
          mode: 'read',
          scrollTop: activeEl?.scrollTop ?? 0,
          charOffset,
          readProgress: metrics.progress,
        };
      },
      turnPageDown() {
        if (
          showOutlineRef.current ||
          isMdictPopupOpenRef.current ||
          document.querySelector('[role="dialog"], [data-note-popover="true"], [data-notes-list-modal="true"]')
        ) {
          return false;
        }
        const el = scrollRef.current;
        const beforeTop = el ? el.scrollTop : 0;
        performPageDownRef.current();
        const afterTop = el ? el.scrollTop : 0;
        return afterTop > beforeTop + 1;
      },
      clearPopupsAndSelection() {
        if (selectionCheckTimerRef.current) {
          window.clearTimeout(selectionCheckTimerRef.current);
          selectionCheckTimerRef.current = null;
        }
        cancelPendingSelectionClear();
        setCopyPopover(null);
        clearWebCustomSelection();
        setShowOutline(false);
        setPreviewImage(null);
        try {
          window.getSelection()?.removeAllRanges();
          lastSelectionClearedOnReleaseAtRef.current = performance.now();
        } catch {
          // ignore
        }
        // Follow-up pass in case mobile WebView restores selection handles while dismissing soft keyboard
        clearSelectionTimerRef.current = window.setTimeout(() => {
          clearSelectionTimerRef.current = null;
          const activeTag = document.activeElement?.tagName;
          if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;
          try {
            window.getSelection()?.removeAllRanges();
          } catch {
            // ignore
          }
        }, 50);
      },
      closeTopModal() {
        if (previewImageRef.current) {
          setPreviewImage(null);
          return true;
        }
        if (showOutlineRef.current) {
          setOutlineInitialSearch(false);
          setShowOutline(false);
          return true;
        }
        return false;
      },
      clearSelectionIfActive() {
        let hasDomSelection = false;
        try {
          const sel = window.getSelection();
          hasDomSelection = Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0);
        } catch {
          hasDomSelection = false;
        }
        if (!copyPopoverRef.current && !webCustomSelectionRef.current && !hasDomSelection) {
          return false;
        }
        if (selectionCheckTimerRef.current) {
          window.clearTimeout(selectionCheckTimerRef.current);
          selectionCheckTimerRef.current = null;
        }
        cancelPendingSelectionClear();
        setCopyPopover(null);
        clearWebCustomSelection();
        try {
          window.getSelection()?.removeAllRanges();
          lastSelectionClearedOnReleaseAtRef.current = performance.now();
        } catch {
          // ignore
        }
        return true;
      },
      isOutlineOpen() {
        return showOutlineRef.current;
      },
      openOutline() {
        if (blocks.length > 0) {
          setOutlineInitialSearch(false);
          setShowOutline(true);
        }
      },
      openSearch() {
        if (contentRef.current.length > 0) {
          setOutlineInitialSearch(true);
          setShowOutline(true);
        }
      },
      jumpToCharOffset(charOffset: number) {
        jumpToCharOffsetInternal(charOffset, true);
      },
      getCurrentVisibleCharOffset() {
        return captureCurrentCharOffset();
      },
      getActiveSelectedText() {
        const liveSel = window.getSelection()?.toString() || '';
        return (
          liveSel ||
          webCustomSelectionRef.current?.text ||
          copyPopoverRef.current?.text ||
          ''
        )
          .replace(/\u00AD/g, '')
          .trim();
      },
      getActiveSelectionRange() {
        const liveSelObj = window.getSelection();
        const text = (
          liveSelObj?.toString() ||
          webCustomSelectionRef.current?.text ||
          copyPopoverRef.current?.text ||
          ''
        )
          .replace(/\u00AD/g, '')
          .trim();
        if (!text) return null;
        const startOffset = resolveSelectionStartOffset(text, liveSelObj);
        return { text, startOffset };
      },
      getVisibleCharOffsetRange() {
        return computeVisibleCharOffsetRange();
      },
      ensureCharOffsetVisible(charOffset: number) {
        const el = scrollRef.current;
        const articleEl = articleRef.current;
        const raw = contentRef.current;
        if (!el || !articleEl || blocks.length === 0) {
          jumpToCharOffsetInternal(charOffset, true);
          return;
        }
        // Check the exact line box of `charOffset` first so mid-paragraph starts or tall
        // paragraphs extending past the fold don't trigger premature page turns.
        if (raw && charOffset >= 0 && charOffset < raw.length) {
          const probeEnd = Math.min(raw.length, charOffset + 12);
          const boxes = findTextHighlightBoxesForCharRange(articleEl, raw, charOffset, probeEnd);
          if (boxes.length > 0) {
            const containerRect = el.getBoundingClientRect();
            const articleRect = articleEl.getBoundingClientRect();
            const articleTopInScroll = articleRect.top - containerRect.top + el.scrollTop;
            const effectiveTop = el.scrollTop + topClipPxRef.current;
            const effectiveBottom = el.scrollTop + el.clientHeight - bottomClipPxRef.current;
            const lineTop = boxes[0].top + articleTopInScroll;
            if (lineTop >= effectiveTop - 4 && lineTop <= effectiveBottom - 28) {
              reportReadProgress(charOffset);
              return;
            }
          }
        }
        const blockIdx = findBlockIndexByCharOffset(blocks, charOffset);
        const blockEl = articleEl.querySelector<HTMLElement>(`[data-block-idx="${blockIdx}"]`);
        if (blockEl) {
          const scrollRect = el.getBoundingClientRect();
          const blockRect = blockEl.getBoundingClientRect();
          const fitsFully =
            blockRect.top >= scrollRect.top + 8 && blockRect.bottom <= scrollRect.bottom - 44;
          const tallBlockTopVisible =
            blockRect.height > scrollRect.height * 0.72 &&
            blockRect.top >= scrollRect.top - 12 &&
            blockRect.top <= scrollRect.bottom - 96;
          if (fitsFully || tallBlockTopVisible) {
            reportReadProgress(charOffset);
            return;
          }
        }
        jumpToCharOffsetInternal(charOffset, true);
      },
      captureNoteAnchorContext() {
        return computeScreenNoteAnchorContext();
      },
    }));

    const handleScroll = () => {
      const el = scrollRef.current;
      if (!el) return;
      if (isRestoringViewport()) {
        return;
      }
      if (endPageSpacerHeightRef.current > 0) {
        const naturalMax = getNaturalMaxScroll(el);
        const neededSpacer = Math.max(0, Math.ceil(el.scrollTop - naturalMax));
        if (neededSpacer < endPageSpacerHeightRef.current) {
          setEndPageSpacerHeightSync(neededSpacer);
        }
      }
      if (isVirtualized) {
        syncMountedWindowToScroll(el.scrollTop, el.clientHeight);
      }
      scheduleEdgeClipUpdate();
      if (copyPopoverRef.current) {
        syncCopyPopover();
      }
      const isRecentProgrammatic = performance.now() - lastProgrammaticScrollAtRef.current < 140;
      if (isRecentProgrammatic) {
        return;
      }
      lastManualScrollAtRef.current = performance.now();
      scheduleUserViewportNavigated('scroll', 420);
      if (pendingTypographyAnchorRef.current) {
        if (Math.abs(el.scrollTop - lastProgrammaticScrollTopRef.current) > 8) {
          clearTypographyLock();
        } else if (Date.now() <= typographyLockUntilRef.current) {
          return;
        }
      }
      scheduleEmitViewState(260);
    };

    function computeVisibleCharOffsetRange(): { start: number; end: number; isAtBottom: boolean } {
      const raw = contentRef.current;
      const start = captureCurrentCharOffset();
      if (!raw) return { start: 0, end: 0, isAtBottom: true };
      const el = scrollRef.current;
      const articleEl = articleRef.current;
      if (!el || !articleEl) return { start, end: raw.length, isAtBottom: true };

      const viewTop = el.scrollTop;
      const viewHeight = el.clientHeight;
      const maxScroll = Math.max(0, el.scrollHeight - viewHeight);
      if (viewHeight <= 0 || viewTop >= maxScroll - 8) {
        return { start, end: raw.length, isAtBottom: true };
      }

      const effectiveBottom = viewTop + viewHeight - bottomClipPxRef.current;
      const scanSpan = Math.max(220, Math.round(viewHeight * 0.85));
      const lines = collectVisualLinesInBand(
        el,
        articleEl,
        Math.max(0, effectiveBottom - scanSpan),
        effectiveBottom + scanSpan
      );

      const firstIncompleteIdx = lines.findIndex((line) => line.bottom > effectiveBottom + 0.5);
      if (firstIncompleteIdx !== -1) {
        for (let idx = firstIncompleteIdx; idx < lines.length; idx++) {
          const nextLine = lines[idx];
          if (!nextLine.text.trim()) continue;
          const exactText =
            extractExactVisualLineText(el, articleEl, nextLine.top, nextLine.bottom) ||
            nextLine.text.slice(0, 48);
          const nextStart = resolveReadViewportCharOffset(
            el,
            articleEl,
            raw,
            nextLine.top,
            nextLine.bottom,
            exactText
          );
          if (nextStart > start && nextStart < raw.length) {
            return {
              start,
              end: nextStart,
              isAtBottom: false,
            };
          }
        }
      }

      const containerRect = el.getBoundingClientRect();
      const baseOffset = viewTop - containerRect.top;
      const effectiveBottomClient = effectiveBottom - baseOffset;
      const visibleBlocks = findBlocksInClientYRange(
        articleEl,
        containerRect.top,
        effectiveBottomClient + 48
      );
      if (visibleBlocks.length > 0) {
        for (let i = visibleBlocks.length - 1; i >= 0; i--) {
          const b = visibleBlocks[i];
          const bStart = Number(b.getAttribute('data-start-offset'));
          const bEnd = Number(b.getAttribute('data-end-offset'));
          if (!Number.isFinite(bStart) || !Number.isFinite(bEnd) || bEnd <= bStart) continue;
          const rect = b.getBoundingClientRect();
          const bTop = rect.top + baseOffset;
          const bBottom = rect.bottom + baseOffset;
          if (bTop <= effectiveBottom + 2) {
            if (bBottom > effectiveBottom + 2 && bBottom > bTop) {
              const ratio = Math.min(1, Math.max(0, (effectiveBottom - bTop) / (bBottom - bTop)));
              const estEnd = Math.round(bStart + ratio * (bEnd - bStart));
              if (estEnd > start) {
                return { start, end: Math.min(raw.length, estEnd), isAtBottom: false };
              }
            }
            if (bEnd > start) {
              return { start, end: Math.min(raw.length, bEnd), isAtBottom: false };
            }
          }
        }
      }

      const estRatio = Math.min(1, Math.max(0, (viewTop + viewHeight) / Math.max(1, el.scrollHeight)));
      const estOffset = Math.max(start + 1, Math.round(estRatio * raw.length));
      return { start, end: Math.min(raw.length, estOffset), isAtBottom: false };
    }

    const isUserPressing = () =>
      nativeTouchActiveRef.current || domTouchActiveRef.current || domMouseActiveRef.current;

    const clearWebCustomSelection = () => {
      webCustomSelectionRef.current = null;
      setWebCustomSelection((prev) => (prev === null ? prev : null));
    };

    const buildRangeFromDomPoints = (points: DomRangePoints): Range | null => {
      try {
        const r = document.createRange();
        r.setStart(points.start.node, points.start.offset);
        r.setEnd(points.end.node, points.end.offset);
        return r;
      } catch {
        return null;
      }
    };

    const applyWebCustomSelection = (
      articleEl: HTMLElement,
      points: DomRangePoints,
      rawText: string,
      isSentence: boolean
    ): boolean => {
      const range = buildRangeFromDomPoints(points);
      if (!range) return false;
      const articleRect = articleEl.getBoundingClientRect();
      const rawRects = Array.from(range.getClientRects()).filter(
        (r) => r.width > 0.5 && r.height > 0.5
      );
      const rects = rawRects.map((r) => ({
        left: r.left - articleRect.left,
        top: r.top - articleRect.top,
        width: r.width,
        height: r.height,
      }));
      const cleanText = rawText.replace(/\u00AD/g, '');
      const next = { points, text: cleanText, isSentence, rects };
      webCustomSelectionRef.current = next;
      setWebCustomSelection(next);
      return true;
    };

    useEffect(() => {
      clearWebCustomSelection();
    }, [doc.id, content, fontSize]);

    const computeSelectionCopyPopover = (): CopyPopoverState | null => {
      const articleEl = articleRef.current;
      const scrollEl = scrollRef.current;
      if (!articleEl || !scrollEl) return null;

      let cleanText = '';
      let range: Range | null = null;
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
        const candidateRange = sel.getRangeAt(0);
        if (articleEl.contains(candidateRange.commonAncestorContainer)) {
          cleanText = sel.toString().replace(/\u00AD/g, '');
          range = candidateRange;
        }
      }
      if (!range && webCustomSelectionRef.current) {
        const custom = webCustomSelectionRef.current;
        const customRange = buildRangeFromDomPoints(custom.points);
        if (customRange && articleEl.contains(customRange.commonAncestorContainer)) {
          cleanText = custom.text.replace(/\u00AD/g, '');
          range = customRange;
        }
      }
      if (!range || !cleanText.trim()) {
        return null;
      }

      const clientRects = Array.from(range.getClientRects()).filter(
        (r) => r.width > 0.5 && r.height > 0.5
      );
      const boundingRect = range.getBoundingClientRect();
      const rects =
        clientRects.length > 0 ? clientRects : boundingRect.height > 0 ? [boundingRect] : [];
      if (rects.length === 0) return null;

      const containerRect = scrollEl.getBoundingClientRect();
      let minTop = Infinity;
      let maxBottom = -Infinity;
      for (const r of rects) {
        if (r.top < minTop) minTop = r.top;
        if (r.bottom > maxBottom) maxBottom = r.bottom;
      }

      if (maxBottom < containerRect.top || minTop > containerRect.bottom) {
        return null;
      }

      let firstLineLeft = Infinity;
      let firstLineRight = -Infinity;
      for (const r of rects) {
        if (r.top <= minTop + 6) {
          if (r.left < firstLineLeft) firstLineLeft = r.left;
          if (r.right > firstLineRight) firstLineRight = r.right;
        }
      }

      const rawCenterX =
        firstLineLeft < firstLineRight
          ? (firstLineLeft + firstLineRight) / 2
          : (boundingRect.left + boundingRect.right) / 2;
      const vw = window.innerWidth || 360;
      const halfPopupWidth = 88;
      const left = Math.min(
        vw - halfPopupWidth - 12,
        Math.max(halfPopupWidth + 12, Math.round(rawCenterX))
      );

      const visibleTopAnchor = Math.max(minTop, containerRect.top);
      const minClearTop = Math.max(12, containerRect.top - 12) + 46;
      if (visibleTopAnchor >= minClearTop) {
        return {
          left,
          top: Math.round(visibleTopAnchor - 10),
          placement: 'above',
          text: cleanText,
        };
      }

      const vh = window.innerHeight || 800;
      const belowTop = Math.min(
        vh - 110,
        Math.round(Math.min(maxBottom, containerRect.bottom) + 10)
      );
      return {
        left,
        top: belowTop,
        placement: 'below',
        text: cleanText,
      };
    };

    const syncCopyPopover = () => {
      if (
        isUserPressing() ||
        isMdictPopupOpenRef.current ||
        isMdictLookupPendingRef.current ||
        showOutlineRef.current
      ) {
        setCopyPopover((prev) => (prev === null ? prev : null));
        return;
      }
      const next = computeSelectionCopyPopover();
      setCopyPopover((prev) => {
        if (prev === null && next === null) return prev;
        if (
          prev &&
          next &&
          prev.left === next.left &&
          prev.top === next.top &&
          prev.placement === next.placement &&
          prev.text === next.text
        ) {
          return prev;
        }
        return next;
      });
    };

    const handleCopyPopoverClick = async (e: React.MouseEvent<HTMLButtonElement>) => {
      e.preventDefault();
      e.stopPropagation();

      const liveSel = window.getSelection()?.toString() || '';
      const textToCopy = (
        liveSel ||
        webCustomSelectionRef.current?.text ||
        copyPopoverRef.current?.text ||
        ''
      ).replace(/\u00AD/g, '');
      setCopyPopover(null);

      let copied = false;
      if (textToCopy.trim()) {
        try {
          if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(textToCopy);
            copied = true;
          }
        } catch {
          copied = false;
        }

        if (!copied) {
          try {
            const ta = document.createElement('textarea');
            ta.value = textToCopy;
            ta.setAttribute('readonly', 'true');
            ta.style.position = 'fixed';
            ta.style.top = '-9999px';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            ta.setSelectionRange(0, textToCopy.length);
            copied = document.execCommand('copy');
            document.body.removeChild(ta);
          } catch {
            copied = false;
          }
        }
      }

      clearWebCustomSelection();
      try {
        window.getSelection()?.removeAllRanges();
      } catch {
        // ignore
      }
      lastSelectionClearedOnReleaseAtRef.current = performance.now();
      onCopyFeedbackRef.current?.(copied);
    };

    const handleTranslatePopoverClick = (e: React.MouseEvent<HTMLButtonElement>) => {
      e.preventDefault();
      e.stopPropagation();

      const liveSel = window.getSelection()?.toString() || '';
      const textToTranslate = (
        liveSel ||
        webCustomSelectionRef.current?.text ||
        copyPopoverRef.current?.text ||
        ''
      )
        .replace(/\u00AD/g, '')
        .trim();
      setCopyPopover(null);
      clearWebCustomSelection();
      try {
        window.getSelection()?.removeAllRanges();
      } catch {
        // ignore
      }
      lastSelectionClearedOnReleaseAtRef.current = performance.now();
      if (textToTranslate) {
        setTranslateText(textToTranslate);
      }
    };

    const resolveSelectionStartOffset = (
      selectedText: string,
      liveSelObj: Selection | null
    ): number => {
      const raw = contentRef.current;
      const articleEl = articleRef.current;
      if (!raw || !selectedText) return -1;

      const needle = selectedText.slice(0, 48).trim();
      const approxBase = captureCurrentCharOffset();

      // 1. Prefer the exact DOM block containing the live selection start
      if (liveSelObj && liveSelObj.rangeCount > 0 && articleEl) {
        try {
          const range = liveSelObj.getRangeAt(0);
          const startNode = range.startContainer;
          if (articleEl.contains(startNode)) {
            const startEl =
              startNode.nodeType === Node.ELEMENT_NODE
                ? (startNode as HTMLElement)
                : startNode.parentElement;
            const blockEl = startEl?.closest<HTMLElement>('[data-start-offset][data-end-offset]');
            if (blockEl) {
              const bStart = Number(blockEl.getAttribute('data-start-offset'));
              const bEnd = Number(blockEl.getAttribute('data-end-offset'));
              if (Number.isFinite(bStart) && Number.isFinite(bEnd) && bEnd > bStart) {
                const blockRaw = raw.slice(bStart, bEnd);
                const exactIdx = needle ? blockRaw.indexOf(needle) : -1;
                if (exactIdx !== -1) {
                  return bStart + exactIdx;
                }
                const shortNeedle = needle.slice(0, 16);
                if (shortNeedle.length >= 2) {
                  const shortIdx = blockRaw.indexOf(shortNeedle);
                  if (shortIdx !== -1) {
                    return bStart + shortIdx;
                  }
                }
                // Fallback: proportional position inside the block
                const preRange = document.createRange();
                preRange.selectNodeContents(blockEl);
                preRange.setEnd(range.startContainer, range.startOffset);
                const preLen = preRange.toString().replace(/\u00AD/g, '').length;
                const fullLen = (blockEl.textContent || '').replace(/\u00AD/g, '').length;
                if (fullLen > 0) {
                  return Math.min(
                    bEnd,
                    bStart + Math.round((preLen / fullLen) * (bEnd - bStart))
                  );
                }
                return bStart;
              }
            }
          }
        } catch {
          // fall through to text search
        }
      }

      // 2. Fallback for web custom selection / popover: find closest exact occurrence near viewport
      const searchSnippet = needle.slice(0, 28);
      if (searchSnippet.length >= 2) {
        let bestIdx = -1;
        let bestDist = Infinity;
        let fromIdx = 0;
        while (fromIdx < raw.length) {
          const found = raw.indexOf(searchSnippet, fromIdx);
          if (found === -1) break;
          const dist = Math.abs(found - approxBase);
          if (dist < bestDist) {
            bestDist = dist;
            bestIdx = found;
          }
          fromIdx = found + 1;
        }
        if (bestIdx !== -1) return bestIdx;
      }

      return -1;
    };

    const handleSpeakPopoverClick = (e: React.MouseEvent<HTMLButtonElement>) => {
      e.preventDefault();
      e.stopPropagation();

      const liveSelObj = window.getSelection();
      const liveSel = liveSelObj?.toString() || '';
      const textToSpeak = (
        liveSel ||
        webCustomSelectionRef.current?.text ||
        copyPopoverRef.current?.text ||
        ''
      )
        .replace(/\u00AD/g, '')
        .trim();
      const startOffset = textToSpeak ? resolveSelectionStartOffset(textToSpeak, liveSelObj) : -1;
      setCopyPopover(null);
      clearWebCustomSelection();
      try {
        window.getSelection()?.removeAllRanges();
      } catch {
        // ignore
      }
      lastSelectionClearedOnReleaseAtRef.current = performance.now();
      if (textToSpeak) {
        onSpeakSelectedText?.(textToSpeak, startOffset >= 0 ? startOffset : undefined);
      }
    };

    const cancelPendingSelectionClear = () => {
      if (clearSelectionTimerRef.current) {
        window.clearTimeout(clearSelectionTimerRef.current);
        clearSelectionTimerRef.current = null;
      }
    };

    const clearDocumentSelectionIfEligible = () => {
      if (!isMdictPopupOpenRef.current) return;
      if (sentenceSnapActiveRef.current) return;
      if (finalReleasePhraseProbeActiveRef.current) return;
      if (isUserPressing()) return;

      if (webCustomSelectionRef.current) {
        if (webCustomSelectionRef.current.isSentence || !extractLookupWord(webCustomSelectionRef.current.text)) {
          onClearMdictLookupRef.current?.();
          return;
        }
        clearWebCustomSelection();
        lastSelectionClearedOnReleaseAtRef.current = performance.now();
      }

      const articleEl = articleRef.current;
      const sel = window.getSelection();
      if (!sel || (sel.isCollapsed && sel.rangeCount === 0)) return;
      if (articleEl && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        if (!articleEl.contains(range.commonAncestorContainer)) {
          return;
        }
        // If selection expanded beyond a single lookup word before release, keep it and close popup
        const word = extractLookupWord(sel.toString());
        if (!word) {
          onClearMdictLookupRef.current?.();
          return;
        }
      }
      try {
        sel.removeAllRanges();
        lastSelectionClearedOnReleaseAtRef.current = performance.now();
      } catch {
        // ignore
      }
    };

    const scheduleClearSelectionIfPopupOpen = (delayMs = 0) => {
      cancelPendingSelectionClear();
      const runWithFollowUps = () => {
        clearDocumentSelectionIfEligible();
        // Follow-up passes in case Android WebView restores native long-press selection handles 1–3 frames later
        clearSelectionTimerRef.current = window.setTimeout(() => {
          clearDocumentSelectionIfEligible();
          clearSelectionTimerRef.current = window.setTimeout(() => {
            clearSelectionTimerRef.current = null;
            clearDocumentSelectionIfEligible();
          }, 120);
        }, 60);
      };
      if (delayMs <= 0) {
        runWithFollowUps();
        return;
      }
      clearSelectionTimerRef.current = window.setTimeout(() => {
        clearSelectionTimerRef.current = null;
        runWithFollowUps();
      }, delayMs);
    };

    const evaluateSelectionForMdict = () => {
      if (!hasActiveMdictRef.current) return;
      if (pressStartedInsidePopupRef.current) return;
      if (finalReleasePhraseProbeActiveRef.current) return;
      const articleEl = articleRef.current;
      if (!articleEl) return;

      let range: Range | null = null;
      let rawSelectedText = '';

      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
        const candidateRange = sel.getRangeAt(0);
        if (articleEl.contains(candidateRange.commonAncestorContainer)) {
          range = candidateRange;
          rawSelectedText = sel.toString();
        }
      }

      if (!range && webCustomSelectionRef.current) {
        const custom = webCustomSelectionRef.current;
        if (custom.isSentence) {
          if (isMdictPopupOpenRef.current) {
            onClearMdictLookupRef.current?.();
          }
          return;
        }
        const customRange = buildRangeFromDomPoints(custom.points);
        if (customRange && articleEl.contains(customRange.commonAncestorContainer)) {
          range = customRange;
          rawSelectedText = custom.text;
        }
      }

      if (!range) return;

      const word = extractLookupWord(rawSelectedText);
      if (!word) {
        // User expanded selection into a sentence / non-lookup text (e.g., to copy); dismiss lookup popup and keep selection
        if (isMdictPopupOpenRef.current) {
          onClearMdictLookupRef.current?.();
        }
        return;
      }

      const rect = range.getBoundingClientRect();
      const viewportHeight = window.innerHeight || 800;
      const wordMidY = rect.height > 0 ? rect.top + rect.height / 2 : viewportHeight / 2;
      const placement: 'top' | 'bottom' = wordMidY < viewportHeight * 0.5 ? 'bottom' : 'top';

      lastPopupOpenedAtRef.current = performance.now();
      didTriggerLookupInGestureRef.current = true;
      onEnglishWordSelectedRef.current?.({ word, placement });

      if (!isUserPressing()) {
        if (isMdictPopupOpenRef.current) {
          scheduleClearSelectionIfPopupOpen(0);
        }
        onMdictPopupReleasedRef.current?.();
      }
    };

    const scheduleMdictSelectionCheck = (delayMs: number) => {
      if (selectionCheckTimerRef.current) {
        window.clearTimeout(selectionCheckTimerRef.current);
      }
      selectionCheckTimerRef.current = window.setTimeout(() => {
        selectionCheckTimerRef.current = null;
        evaluateSelectionForMdict();
      }, delayMs);
    };

    // Sync selection clearing / floating Copy popover whenever lookup popup or pending lookup state settles
    useEffect(() => {
      if (isMdictPopupOpen) {
        setCopyPopover(null);
        if (!isUserPressing() && !finalReleasePhraseProbeActiveRef.current) {
          scheduleClearSelectionIfPopupOpen(0);
        }
        return;
      }
      if (isMdictLookupPending) {
        setCopyPopover(null);
        return;
      }
      if (!isUserPressing()) {
        syncCopyPopover();
      }
    }, [isMdictPopupOpen, isMdictLookupPending, showOutline]);

    useEffect(() => {
      const captureRangeSnap = (range: Range) => ({
        startContainer: range.startContainer,
        startOffset: range.startOffset,
        endContainer: range.endContainer,
        endOffset: range.endOffset,
      });

      const rangeMatchesSnap = (
        range: Range,
        snap: {
          startContainer: Node;
          startOffset: number;
          endContainer: Node;
          endOffset: number;
        } | null
      ): boolean =>
        Boolean(
          snap &&
            range.startContainer === snap.startContainer &&
            range.startOffset === snap.startOffset &&
            range.endContainer === snap.endContainer &&
            range.endOffset === snap.endOffset
        );

      const rangeMatchesDomPoints = (range: Range, pts: DomRangePoints | null): boolean =>
        Boolean(
          pts &&
            range.startContainer === pts.start.node &&
            range.startOffset === pts.start.offset &&
            range.endContainer === pts.end.node &&
            range.endOffset === pts.end.offset
        );

      const isSelectionBackward = (sel: Selection): boolean => {
        if (!sel.anchorNode || !sel.focusNode) return false;
        if (sel.anchorNode === sel.focusNode) {
          return sel.anchorOffset > sel.focusOffset;
        }
        return Boolean(
          sel.anchorNode.compareDocumentPosition(sel.focusNode) &
            Node.DOCUMENT_POSITION_PRECEDING
        );
      };

      const applySnappedSelection = (
        sel: Selection,
        target: DomRangePoints,
        backward: boolean
      ): boolean => {
        if (sel.rangeCount > 0 && rangeMatchesDomPoints(sel.getRangeAt(0), target)) {
          lastSnappedRangeRef.current = target;
          return false;
        }
        isApplyingSentenceSnapRef.current = true;
        lastSnappedRangeRef.current = target;
        try {
          if (typeof sel.setBaseAndExtent === 'function') {
            const base = backward ? target.end : target.start;
            const extent = backward ? target.start : target.end;
            sel.setBaseAndExtent(base.node, base.offset, extent.node, extent.offset);
          } else {
            const nextRange = document.createRange();
            nextRange.setStart(target.start.node, target.start.offset);
            nextRange.setEnd(target.end.node, target.end.offset);
            sel.removeAllRanges();
            sel.addRange(nextRange);
          }
          return true;
        } catch {
          return false;
        } finally {
          isApplyingSentenceSnapRef.current = false;
        }
      };

      const computeHandleFixedSentence = (
        articleEl: HTMLElement,
        range: Range,
        point: NativeTouchPoint | null
      ): DomRangePoints | null => {
        if (!point) return null;
        const rects = range.getClientRects();
        if (rects.length === 0) return null;
        const firstRect = rects[0];
        const lastRect = rects[rects.length - 1];
        const distStart = Math.hypot(point.x - firstRect.left, point.y - firstRect.bottom);
        const distEnd = Math.hypot(point.x - lastRect.right, point.y - lastRect.bottom);
        if (Math.min(distStart, distEnd) > 60) return null;
        if (distStart < distEnd) {
          // User grabbed the start handle -> end sentence stays fixed
          return getSentenceRangeAtPoint(articleEl, range.endContainer, range.endOffset, 'prev');
        }
        // User grabbed the end handle -> start sentence stays fixed
        return getSentenceRangeAtPoint(articleEl, range.startContainer, range.startOffset, 'next');
      };

      const clearPhraseProbeState = (invalidateSeq = true) => {
        if (phraseProbeTimerRef.current !== null) {
          window.clearTimeout(phraseProbeTimerRef.current);
          phraseProbeTimerRef.current = null;
        }
        if (invalidateSeq) {
          phraseProbeSeqRef.current++;
        }
        phraseDragActiveRef.current = false;
        activePhraseTextRef.current = null;
        lastProbedPhraseRef.current = null;
        scheduledPhraseRef.current = null;
        lastPhraseProbeOutcomeRef.current = null;
        phraseProbeInFlightRef.current = false;
      };

      const getPlacementForRange = (range: Range): 'top' | 'bottom' => {
        const rect = range.getBoundingClientRect();
        const viewportHeight = window.innerHeight || 800;
        const wordMidY = rect.height > 0 ? rect.top + rect.height / 2 : viewportHeight / 2;
        return wordMidY < viewportHeight * 0.5 ? 'bottom' : 'top';
      };

      const beginSelectionGestureIfIdle = (point?: NativeTouchPoint) => {
        if (gestureActiveRef.current) {
          if (point && !pressDownPointRef.current) {
            pressDownPointRef.current = point;
            latestDragPointRef.current = point;
            const articleEl = articleRef.current;
            const sel = window.getSelection();
            if (
              gestureHadSelectionOnPressRef.current &&
              !handleFixedSentenceRef.current &&
              articleEl &&
              sel &&
              !sel.isCollapsed &&
              sel.rangeCount > 0 &&
              articleEl.contains(sel.getRangeAt(0).commonAncestorContainer)
            ) {
              handleFixedSentenceRef.current = computeHandleFixedSentence(
                articleEl,
                sel.getRangeAt(0),
                point
              );
            }
          }
          return;
        }
        // Any new physical touch/click cancels an in-flight final-release phrase probe
        finalReleasePhraseProbeActiveRef.current = false;
        clearPhraseProbeState(true);

        gestureActiveRef.current = true;
        popupWasOpenOnPressRef.current = isMdictPopupOpenRef.current;
        didTriggerLookupInGestureRef.current = false;
        pressDownPointRef.current = point ?? null;
        latestDragPointRef.current = point ?? null;
        gestureInitialRangeRef.current = null;
        anchorSentenceRangeRef.current = null;
        anchorWordRangeRef.current = null;
        handleFixedSentenceRef.current = null;
        sentenceSnapActiveRef.current = false;

        const articleEl = articleRef.current;
        const sel = window.getSelection();
        if (
          articleEl &&
          sel &&
          !sel.isCollapsed &&
          sel.rangeCount > 0 &&
          articleEl.contains(sel.getRangeAt(0).commonAncestorContainer)
        ) {
          const existingRange = sel.getRangeAt(0);
          gestureHadSelectionOnPressRef.current = true;
          gesturePressStartRangeRef.current = captureRangeSnap(existingRange);
          handleFixedSentenceRef.current = computeHandleFixedSentence(
            articleEl,
            existingRange,
            point ?? null
          );
        } else {
          gestureHadSelectionOnPressRef.current = false;
          gesturePressStartRangeRef.current = null;
        }
      };

      const resetSelectionGesture = () => {
        clearPhraseProbeState(true);
        gestureActiveRef.current = false;
        pressDownPointRef.current = null;
        latestDragPointRef.current = null;
        gestureHadSelectionOnPressRef.current = false;
        gesturePressStartRangeRef.current = null;
        gestureInitialRangeRef.current = null;
        anchorSentenceRangeRef.current = null;
        anchorWordRangeRef.current = null;
        handleFixedSentenceRef.current = null;
        sentenceSnapActiveRef.current = false;
        popupWasOpenOnPressRef.current = false;
        didTriggerLookupInGestureRef.current = false;
      };

      const dismissMdictForSentenceDrag = () => {
        if (selectionCheckTimerRef.current) {
          window.clearTimeout(selectionCheckTimerRef.current);
          selectionCheckTimerRef.current = null;
        }
        if (phraseProbeTimerRef.current !== null) {
          window.clearTimeout(phraseProbeTimerRef.current);
          phraseProbeTimerRef.current = null;
        }
        if (isMdictPopupOpenRef.current || isMdictLookupPendingRef.current) {
          onClearMdictLookupRef.current?.();
        }
        setCopyPopover((prev) => (prev === null ? prev : null));
      };

      const applySentenceTargetSelection = (
        articleEl: HTMLElement,
        baseSentence: DomRangePoints,
        point: NativeTouchPoint | null | undefined,
        isWebCustom: boolean
      ) => {
        const focusSentence = point
          ? getSentenceRangeAtViewportPoint(articleEl, point.x, point.y)
          : null;
        const target = focusSentence ? unionDomRanges(baseSentence, focusSentence) : baseSentence;
        if (isWebCustom) {
          const targetRange = buildRangeFromDomPoints(target);
          if (targetRange) {
            applyWebCustomSelection(articleEl, target, targetRange.toString(), true);
          }
        } else {
          const sel = window.getSelection();
          if (sel) {
            const backward = focusSentence
              ? compareDomPoints(focusSentence.start, baseSentence.start) < 0
              : false;
            applySnappedSelection(sel, target, backward);
          }
        }
      };

      const enterSentenceSnapMode = (
        clientX?: number,
        clientY?: number,
        isWebCustom = false
      ) => {
        sentenceSnapActiveRef.current = true;
        clearPhraseProbeState(true);
        dismissMdictForSentenceDrag();
        const articleEl = articleRef.current;
        const anchorSentence = anchorSentenceRangeRef.current;
        if (!articleEl || !anchorSentence) return;
        const pt =
          clientX !== undefined && clientY !== undefined
            ? { x: clientX, y: clientY }
            : latestDragPointRef.current;
        applySentenceTargetSelection(articleEl, anchorSentence, pt, isWebCustom);
      };

      const schedulePhraseProbe = (
        phrase: string,
        placement: 'top' | 'bottom',
        _isWebCustom: boolean
      ) => {
        activePhraseTextRef.current = phrase;
        activePhrasePlacementRef.current = placement;

        if (selectionCheckTimerRef.current) {
          window.clearTimeout(selectionCheckTimerRef.current);
          selectionCheckTimerRef.current = null;
        }

        if (
          phrase === lastProbedPhraseRef.current &&
          (phraseProbeInFlightRef.current || lastPhraseProbeOutcomeRef.current !== null)
        ) {
          if (phraseProbeTimerRef.current !== null) {
            window.clearTimeout(phraseProbeTimerRef.current);
            phraseProbeTimerRef.current = null;
            scheduledPhraseRef.current = null;
          }
          return;
        }

        if (phraseProbeTimerRef.current !== null && scheduledPhraseRef.current === phrase) {
          return;
        }

        if (phraseProbeTimerRef.current !== null) {
          window.clearTimeout(phraseProbeTimerRef.current);
          phraseProbeTimerRef.current = null;
          scheduledPhraseRef.current = null;
        }

        const probeFn = onProbeMdictPhraseRef.current;
        if (!probeFn) return;

        scheduledPhraseRef.current = phrase;
        phraseProbeTimerRef.current = window.setTimeout(() => {
          phraseProbeTimerRef.current = null;
          scheduledPhraseRef.current = null;
          if (!isUserPressing() || sentenceSnapActiveRef.current || !phraseDragActiveRef.current) {
            return;
          }
          const seq = ++phraseProbeSeqRef.current;
          lastProbedPhraseRef.current = phrase;
          lastPhraseProbeOutcomeRef.current = null;
          phraseProbeInFlightRef.current = true;
          lastPopupOpenedAtRef.current = performance.now();

          void probeFn({ phrase, placement, isFinalRelease: false })
            .then((outcome) => {
              if (phraseProbeSeqRef.current !== seq || sentenceSnapActiveRef.current) {
                return;
              }
              phraseProbeInFlightRef.current = false;
              if (outcome === 'cancelled') {
                lastPhraseProbeOutcomeRef.current = null;
                return;
              }
              if (outcome === 'hit') {
                didTriggerLookupInGestureRef.current = true;
              }
              lastPhraseProbeOutcomeRef.current = outcome;
              // Never hijack into full-sentence mode on a mid-drag dictionary miss:
              // let the user finish dragging word-by-word and decide on finger release.
            })
            .catch(() => {
              if (phraseProbeSeqRef.current !== seq || sentenceSnapActiveRef.current) {
                return;
              }
              phraseProbeInFlightRef.current = false;
              lastPhraseProbeOutcomeRef.current = 'miss';
            });
        }, 110);
      };

      const handleWordByWordPhraseDrag = (
        articleEl: HTMLElement,
        clientX: number,
        clientY: number,
        downPt: NativeTouchPoint | null,
        isWebCustom: boolean
      ) => {
        latestDragPointRef.current = { x: clientX, y: clientY };
        const anchorSentence = anchorSentenceRangeRef.current;
        if (!anchorSentence) return;

        const dragDist = downPt ? Math.hypot(clientX - downPt.x, clientY - downPt.y) : 0;
        if (!sentenceSnapActiveRef.current && !phraseDragActiveRef.current && (!downPt || dragDist < 10)) {
          return;
        }

        const anchorWord = anchorWordRangeRef.current;
        if (!hasActiveMdictRef.current || !onProbeMdictPhraseRef.current || !anchorWord) {
          if (!sentenceSnapActiveRef.current) {
            enterSentenceSnapMode(clientX, clientY, isWebCustom);
          } else {
            dismissMdictForSentenceDrag();
            applySentenceTargetSelection(articleEl, anchorSentence, { x: clientX, y: clientY }, isWebCustom);
          }
          return;
        }

        // Crossed into another sentence or block -> sentence-snap mode
        const curSentence = getSentenceRangeAtViewportPoint(articleEl, clientX, clientY);
        if (curSentence && !domRangePointsEqual(curSentence, anchorSentence)) {
          if (!sentenceSnapActiveRef.current) {
            enterSentenceSnapMode(clientX, clientY, isWebCustom);
          } else {
            dismissMdictForSentenceDrag();
            applySentenceTargetSelection(articleEl, anchorSentence, { x: clientX, y: clientY }, isWebCustom);
          }
          return;
        }

        const unit = getDragWordUnitAtViewportPoint(articleEl, clientX, clientY);
        if (!unit) {
          // Whitespace or hyphen gap: keep current mode steady
          if (sentenceSnapActiveRef.current) {
            dismissMdictForSentenceDrag();
            applySentenceTargetSelection(articleEl, anchorSentence, { x: clientX, y: clientY }, isWebCustom);
          }
          return;
        }

        if (unit.kind === 'boundary') {
          // Pointer dragged clearly onto clause/sentence punctuation -> sentence-snap mode
          if (sentenceSnapActiveRef.current) {
            dismissMdictForSentenceDrag();
            applySentenceTargetSelection(articleEl, anchorSentence, { x: clientX, y: clientY }, isWebCustom);
          } else if (dragDist >= 24) {
            enterSentenceSnapMode(clientX, clientY, isWebCustom);
          }
          return;
        }

        const targetPhrase = unionDomRanges(anchorWord, unit.points);

        // User dragged back onto the original anchor word (reversible even from sentence-snap wobble)
        if (domRangePointsEqual(targetPhrase, anchorWord)) {
          if (phraseDragActiveRef.current || sentenceSnapActiveRef.current) {
            sentenceSnapActiveRef.current = false;
            clearPhraseProbeState(true);
            const anchorRange = buildRangeFromDomPoints(anchorWord);
            if (anchorRange) {
              if (isWebCustom) {
                applyWebCustomSelection(articleEl, anchorWord, anchorRange.toString(), false);
              } else {
                const sel = window.getSelection();
                if (sel) {
                  applySnappedSelection(sel, anchorWord, false);
                }
              }
              scheduleMdictSelectionCheck(45);
            }
          }
          return;
        }

        const phraseRange = buildRangeFromDomPoints(targetPhrase);
        if (!phraseRange) return;

        const cleanedPhrase = extractLookupWord(phraseRange.toString());
        if (!cleanedPhrase) {
          // Exceeded 4 English words / 8 CJK chars or crossed punctuation/newline -> sentence-snap mode
          if (!sentenceSnapActiveRef.current) {
            enterSentenceSnapMode(clientX, clientY, isWebCustom);
          } else {
            dismissMdictForSentenceDrag();
            applySentenceTargetSelection(articleEl, anchorSentence, { x: clientX, y: clientY }, isWebCustom);
          }
          return;
        }

        // Valid phrase within same sentence & length limit: stay in (or cleanly return to) word-by-word phrase selection
        sentenceSnapActiveRef.current = false;
        const backward = compareDomPoints(unit.points.start, anchorWord.start) < 0;
        if (isWebCustom) {
          applyWebCustomSelection(articleEl, targetPhrase, phraseRange.toString(), false);
        } else {
          const sel = window.getSelection();
          if (sel) {
            applySnappedSelection(sel, targetPhrase, backward);
          }
        }
        setCopyPopover((prev) => (prev === null ? prev : null));
        phraseDragActiveRef.current = true;
        schedulePhraseProbe(cleanedPhrase, getPlacementForRange(phraseRange), isWebCustom);
      };

      const updateSentenceSelectionFromCoords = (clientX: number, clientY: number) => {
        if (!isUserPressing() || pressStartedInsidePopupRef.current) return;
        const articleEl = articleRef.current;
        const sel = window.getSelection();
        if (!articleEl || !sel) return;

        // Case 1: Fresh long-press-and-drag (word-by-word phrase lookup -> sentence snap fallback)
        if (!gestureHadSelectionOnPressRef.current) {
          handleWordByWordPhraseDrag(
            articleEl,
            clientX,
            clientY,
            pressDownPointRef.current,
            false
          );
          return;
        }

        // Case 2: Dragging a selection handle on an existing selection -> sentence-snapped expansion
        const fixedSentence = handleFixedSentenceRef.current;
        if (!fixedSentence) return;

        if (!sentenceSnapActiveRef.current) {
          const downPt = pressDownPointRef.current;
          if (downPt && Math.hypot(clientX - downPt.x, clientY - downPt.y) < 8) {
            return;
          }
          sentenceSnapActiveRef.current = true;
        }

        dismissMdictForSentenceDrag();
        const focusSentence = getSentenceRangeAtViewportPoint(articleEl, clientX, clientY);
        if (!focusSentence) return;
        const target = unionDomRanges(fixedSentence, focusSentence);
        const backward = compareDomPoints(focusSentence.start, fixedSentence.start) < 0;
        applySnappedSelection(sel, target, backward);
      };

      const cancelWebLongPressTimer = () => {
        if (webLongPressTimerRef.current !== null) {
          window.clearTimeout(webLongPressTimerRef.current);
          webLongPressTimerRef.current = null;
        }
      };

      const updateWebCustomSentenceDrag = (clientX: number, clientY: number) => {
        const articleEl = articleRef.current;
        if (!articleEl) return;
        handleWordByWordPhraseDrag(
          articleEl,
          clientX,
          clientY,
          webLongPressStartRef.current,
          true
        );
      };

      const handleUserReleased = (releasePoint?: NativeTouchPoint) => {
        if (isUserPressing()) return;
        if (!gestureActiveRef.current && !webLongPressActiveRef.current) return;

        const wasSentenceSnapping = sentenceSnapActiveRef.current;
        const wasWebCustomLongPress = webLongPressActiveRef.current;
        const wasPhraseDragging = phraseDragActiveRef.current;
        const wasPopupOpenOnPress = popupWasOpenOnPressRef.current;
        const didTriggerLookupInGesture = didTriggerLookupInGestureRef.current;
        const savedPhrase = activePhraseTextRef.current;
        const savedPhrasePlacement = activePhrasePlacementRef.current;
        const savedAnchorSentence = anchorSentenceRangeRef.current;
        const savedLastDragPoint = releasePoint ?? latestDragPointRef.current;
        const phraseAlreadyHit =
          wasPhraseDragging &&
          Boolean(savedPhrase) &&
          lastProbedPhraseRef.current === savedPhrase &&
          !phraseProbeInFlightRef.current &&
          phraseProbeTimerRef.current === null &&
          lastPhraseProbeOutcomeRef.current === 'hit';
        const phraseAlreadyMissed =
          wasPhraseDragging &&
          !wasSentenceSnapping &&
          Boolean(savedPhrase) &&
          lastProbedPhraseRef.current === savedPhrase &&
          !phraseProbeInFlightRef.current &&
          phraseProbeTimerRef.current === null &&
          lastPhraseProbeOutcomeRef.current === 'miss';
        const needsFinalPhraseCheck =
          wasPhraseDragging &&
          !wasSentenceSnapping &&
          Boolean(savedPhrase) &&
          !phraseAlreadyHit &&
          !phraseAlreadyMissed &&
          Boolean(hasActiveMdictRef.current && onProbeMdictPhraseRef.current);

        webLongPressActiveRef.current = false;
        webLongPressStartRef.current = null;
        cancelWebLongPressTimer();

        const articleEl = articleRef.current;
        const sel = window.getSelection();

        // Released on a phrase that already finished probing with no dictionary match ->
        // immediately expand to full sentence and show Copy/Note popover.
        if (phraseAlreadyMissed) {
          pressStartedInsidePopupRef.current = false;
          if (selectionCheckTimerRef.current) {
            window.clearTimeout(selectionCheckTimerRef.current);
            selectionCheckTimerRef.current = null;
          }
          if (wasWebCustomLongPress) {
            lastWebLongPressEndAtRef.current = performance.now();
          }
          resetSelectionGesture();
          if (articleEl && savedAnchorSentence) {
            applySentenceTargetSelection(
              articleEl,
              savedAnchorSentence,
              savedLastDragPoint,
              wasWebCustomLongPress
            );
          }
          if (isMdictPopupOpenRef.current || isMdictLookupPendingRef.current) {
            onClearMdictLookupRef.current?.();
          }
          syncCopyPopover();
          if (!wasWebCustomLongPress) {
            cancelPendingSelectionClear();
            clearSelectionTimerRef.current = window.setTimeout(() => {
              clearSelectionTimerRef.current = null;
              syncCopyPopover();
            }, 60);
          }
          return;
        }

        // If user stopped dragging on a phrase whose probe is still debounced or in-flight,
        // flush an immediate exact lookup right now: hit -> expand popup; miss -> snap to full sentence!
        if (needsFinalPhraseCheck && savedPhrase && onProbeMdictPhraseRef.current) {
          const startedInsidePopup = pressStartedInsidePopupRef.current;
          pressStartedInsidePopupRef.current = false;
          if (selectionCheckTimerRef.current) {
            window.clearTimeout(selectionCheckTimerRef.current);
            selectionCheckTimerRef.current = null;
          }
          if (wasWebCustomLongPress) {
            lastWebLongPressEndAtRef.current = performance.now();
          }
          resetSelectionGesture();
          const releaseSeq = ++phraseProbeSeqRef.current;
          finalReleasePhraseProbeActiveRef.current = true;
          lastPopupOpenedAtRef.current = performance.now();

          void onProbeMdictPhraseRef.current({
            phrase: savedPhrase,
            placement: savedPhrasePlacement,
            isFinalRelease: true,
          })
            .then((outcome) => {
              if (phraseProbeSeqRef.current !== releaseSeq) return;
              finalReleasePhraseProbeActiveRef.current = false;
              if (outcome === 'cancelled') {
                return;
              }
              if (outcome === 'hit') {
                setCopyPopover(null);
                scheduleClearSelectionIfPopupOpen(0);
                if (!startedInsidePopup) {
                  onMdictPopupReleasedRef.current?.();
                }
                return;
              }
              const curArticle = articleRef.current;
              if (curArticle && savedAnchorSentence) {
                applySentenceTargetSelection(
                  curArticle,
                  savedAnchorSentence,
                  savedLastDragPoint,
                  wasWebCustomLongPress
                );
              }
              if (isMdictPopupOpenRef.current || isMdictLookupPendingRef.current) {
                onClearMdictLookupRef.current?.();
              }
              syncCopyPopover();
              if (!wasWebCustomLongPress) {
                cancelPendingSelectionClear();
                clearSelectionTimerRef.current = window.setTimeout(() => {
                  clearSelectionTimerRef.current = null;
                  syncCopyPopover();
                }, 60);
              }
            })
            .catch(() => {
              if (phraseProbeSeqRef.current !== releaseSeq) return;
              finalReleasePhraseProbeActiveRef.current = false;
              const curArticle = articleRef.current;
              if (curArticle && savedAnchorSentence) {
                applySentenceTargetSelection(
                  curArticle,
                  savedAnchorSentence,
                  savedLastDragPoint,
                  wasWebCustomLongPress
                );
              }
              if (isMdictPopupOpenRef.current || isMdictLookupPendingRef.current) {
                onClearMdictLookupRef.current?.();
              }
              syncCopyPopover();
            });
          return;
        }

        if (wasWebCustomLongPress) {
          lastWebLongPressEndAtRef.current = performance.now();
          if (wasSentenceSnapping && articleEl && releasePoint && anchorSentenceRangeRef.current) {
            const focusSentence = getSentenceRangeAtViewportPoint(
              articleEl,
              releasePoint.x,
              releasePoint.y
            );
            if (focusSentence) {
              const target = unionDomRanges(anchorSentenceRangeRef.current, focusSentence);
              const targetRange = buildRangeFromDomPoints(target);
              if (targetRange) {
                applyWebCustomSelection(articleEl, target, targetRange.toString(), true);
              }
            }
          }
          resetSelectionGesture();

          const custom = webCustomSelectionRef.current;
          if (!custom || wasSentenceSnapping || custom.isSentence || !extractLookupWord(custom.text)) {
            if (selectionCheckTimerRef.current) {
              window.clearTimeout(selectionCheckTimerRef.current);
              selectionCheckTimerRef.current = null;
            }
            if (isMdictPopupOpenRef.current || isMdictLookupPendingRef.current) {
              onClearMdictLookupRef.current?.();
            }
            syncCopyPopover();
            return;
          }

          const startedInsidePopup = pressStartedInsidePopupRef.current;
          pressStartedInsidePopupRef.current = false;

          if (isMdictPopupOpenRef.current) {
            setCopyPopover(null);
            scheduleClearSelectionIfPopupOpen(0);
            if (!startedInsidePopup) {
              onMdictPopupReleasedRef.current?.();
            }
          } else if (hasActiveMdictRef.current) {
            if (selectionCheckTimerRef.current) {
              window.clearTimeout(selectionCheckTimerRef.current);
              selectionCheckTimerRef.current = null;
              evaluateSelectionForMdict();
              if (!startedInsidePopup) {
                onMdictPopupReleasedRef.current?.();
              }
            } else if (isMdictLookupPendingRef.current) {
              if (!startedInsidePopup) {
                onMdictPopupReleasedRef.current?.();
              }
            } else {
              syncCopyPopover();
            }
          } else {
            syncCopyPopover();
          }
          return;
        }

        // Final safeguard snap on finger lift using the exact release point or current selection
        if (wasSentenceSnapping && articleEl && sel) {
          const fixedBase = gestureHadSelectionOnPressRef.current
            ? handleFixedSentenceRef.current
            : anchorSentenceRangeRef.current;
          if (releasePoint && fixedBase) {
            const focusSentence = getSentenceRangeAtViewportPoint(
              articleEl,
              releasePoint.x,
              releasePoint.y
            );
            if (focusSentence) {
              const target = unionDomRanges(fixedBase, focusSentence);
              const backward = compareDomPoints(focusSentence.start, fixedBase.start) < 0;
              applySnappedSelection(sel, target, backward);
            }
          } else if (
            !sel.isCollapsed &&
            sel.rangeCount > 0 &&
            articleEl.contains(sel.getRangeAt(0).commonAncestorContainer)
          ) {
            const finalRange = sel.getRangeAt(0);
            if (!rangeMatchesDomPoints(finalRange, lastSnappedRangeRef.current)) {
              const snapped = expandRangeToFullSentences(articleEl, finalRange);
              if (snapped) {
                applySnappedSelection(sel, snapped, isSelectionBackward(sel));
              }
            }
          }
        }

        resetSelectionGesture();

        // Immediately inspect current selection in case user expanded into a sentence / multi-word phrase right before lifting
        if (articleEl && sel && !sel.isCollapsed && sel.rangeCount > 0) {
          const range = sel.getRangeAt(0);
          if (articleEl.contains(range.commonAncestorContainer)) {
            const word = wasSentenceSnapping ? null : extractLookupWord(sel.toString());
            if (!word) {
              if (selectionCheckTimerRef.current) {
                window.clearTimeout(selectionCheckTimerRef.current);
                selectionCheckTimerRef.current = null;
              }
              if (isMdictPopupOpenRef.current || isMdictLookupPendingRef.current) {
                onClearMdictLookupRef.current?.();
              }
              syncCopyPopover();
              // Follow-up pass in case WebView snaps selection rect 1–2 frames after finger lift
              cancelPendingSelectionClear();
              clearSelectionTimerRef.current = window.setTimeout(() => {
                clearSelectionTimerRef.current = null;
                syncCopyPopover();
              }, 60);
              return;
            }
          }
        }

        const startedInsidePopup = pressStartedInsidePopupRef.current;
        pressStartedInsidePopupRef.current = false;
        const shouldAutoExpandOnRelease =
          !startedInsidePopup && (!wasPopupOpenOnPress || didTriggerLookupInGesture);

        if (isMdictPopupOpenRef.current) {
          setCopyPopover(null);
          scheduleClearSelectionIfPopupOpen(0);
          if (shouldAutoExpandOnRelease) {
            onMdictPopupReleasedRef.current?.();
          }
        } else if (hasActiveMdictRef.current) {
          if (selectionCheckTimerRef.current) {
            window.clearTimeout(selectionCheckTimerRef.current);
            selectionCheckTimerRef.current = null;
            if (!startedInsidePopup) {
              evaluateSelectionForMdict();
              onMdictPopupReleasedRef.current?.();
            }
          } else if (isMdictLookupPendingRef.current) {
            if (!startedInsidePopup) {
              onMdictPopupReleasedRef.current?.();
            }
          } else {
            syncCopyPopover();
            cancelPendingSelectionClear();
            clearSelectionTimerRef.current = window.setTimeout(() => {
              clearSelectionTimerRef.current = null;
              syncCopyPopover();
            }, 60);
          }
        } else {
          syncCopyPopover();
          cancelPendingSelectionClear();
          clearSelectionTimerRef.current = window.setTimeout(() => {
            clearSelectionTimerRef.current = null;
            syncCopyPopover();
          }, 60);
        }
      };

      const unsubscribeNativeTouch = subscribeNativeTouchState((pressed, point) => {
        nativeTouchActiveRef.current = pressed;
        if (pressed) {
          beginSelectionGestureIfIdle(point);
          cancelPendingSelectionClear();
        } else {
          // Physical finger lifted (ACTION_UP/ACTION_CANCEL); also clear any stale DOM touch/pointer flag
          domTouchActiveRef.current = false;
          domMouseActiveRef.current = false;
          handleUserReleased(point);
        }
      });

      // Live Android native touchMove coordinates keep expanding selection across words & sentences
      // even after WebView fires touchcancel or aborts native long-press-drag on programmatic selection snap
      const unsubscribeNativeTouchMove = subscribeNativeTouchMove((point) => {
        if (!nativeTouchActiveRef.current) return;
        updateSentenceSelectionFromCoords(point.x, point.y);
      });

      const onTouchStartGlobal = (e: TouchEvent) => {
        pressStartedInsidePopupRef.current =
          e.target instanceof Element && Boolean(e.target.closest('[data-mdict-popup="true"]'));
        domTouchActiveRef.current = e.touches.length > 0;
        if (domTouchActiveRef.current) {
          const t = e.touches[0];
          beginSelectionGestureIfIdle(t ? { x: t.clientX, y: t.clientY } : undefined);
          cancelPendingSelectionClear();

          if (useWebCustomTouchSelection && e.touches.length === 1 && t) {
            cancelWebLongPressTimer();
            webLongPressActiveRef.current = false;
            webLongPressStartRef.current = null;
            const targetEl = e.target instanceof Element ? e.target : null;
            const articleEl = articleRef.current;
            const blockedInteractive = Boolean(
              targetEl?.closest(
                'button, a, img, input, textarea, select, [data-mdict-popup="true"], [data-copy-popover="true"], [data-note-marker="true"], [data-image-block="true"], [data-image-preview="true"], [data-outline-modal="true"]'
              )
            );
            if (articleEl && targetEl && articleEl.contains(targetEl) && !blockedInteractive) {
              const startPt = { x: t.clientX, y: t.clientY };
              webLongPressStartRef.current = startPt;
              webLongPressTimerRef.current = window.setTimeout(() => {
                webLongPressTimerRef.current = null;
                if (!domTouchActiveRef.current) return;
                const currentArticle = articleRef.current;
                if (!currentArticle) return;
                const hit = getWordRangeAtViewportPoint(currentArticle, startPt.x, startPt.y, {
                  splitHyphen: true,
                });
                if (!hit) return;
                webLongPressActiveRef.current = true;
                sentenceSnapActiveRef.current = false;
                setCopyPopover(null);
                applyWebCustomSelection(currentArticle, hit.points, hit.text, false);
                anchorWordRangeRef.current = hit.points;
                anchorSentenceRangeRef.current = getSentenceRangeAtPoint(
                  currentArticle,
                  hit.points.start.node,
                  hit.points.start.offset,
                  'next'
                );
                if (hasActiveMdictRef.current && extractLookupWord(hit.text)) {
                  scheduleMdictSelectionCheck(45);
                }
              }, 380);
            }
          } else {
            cancelWebLongPressTimer();
          }
        }
      };

      const onTouchMoveGlobal = (e: TouchEvent) => {
        if (!domTouchActiveRef.current || e.touches.length !== 1) return;
        const t = e.touches[0];
        if (!t) return;

        if (useWebCustomTouchSelection) {
          if (webLongPressActiveRef.current) {
            if (e.cancelable) {
              e.preventDefault();
            }
            updateWebCustomSentenceDrag(t.clientX, t.clientY);
            return;
          }
          const startPt = webLongPressStartRef.current;
          if (startPt && Math.hypot(t.clientX - startPt.x, t.clientY - startPt.y) >= 10) {
            cancelWebLongPressTimer();
            webLongPressStartRef.current = null;
          }
          return;
        }

        updateSentenceSelectionFromCoords(t.clientX, t.clientY);
      };

      // IMPORTANT: Do NOT listen to touchcancel/pointercancel as "finger lifted" on native WebView.
      // On Android WebView, long-press text selection fires touchcancel WHILE the finger is still down,
      // and ReaderNative delivers the true physical ACTION_UP event.
      // For mobile web browsers using custom touch selection (`useWebCustomTouchSelection`),
      // <article> uses select-none so touchcancel never fires for long-press; clean up if OS interrupts touch.
      const onTouchCancelGlobal = () => {
        if (!useWebCustomTouchSelection) return;
        cancelWebLongPressTimer();
        webLongPressStartRef.current = null;
        if (domTouchActiveRef.current) {
          domTouchActiveRef.current = false;
          handleUserReleased();
        }
      };

      const onTouchEndGlobal = (e: TouchEvent) => {
        cancelWebLongPressTimer();
        domTouchActiveRef.current = e.touches.length > 0;
        if (!domTouchActiveRef.current) {
          nativeTouchActiveRef.current = false;
          const t = e.changedTouches[0];
          handleUserReleased(t ? { x: t.clientX, y: t.clientY } : undefined);
        }
      };

      const onPointerDownGlobal = (e: PointerEvent) => {
        if (e.pointerType === 'touch') return;
        pressStartedInsidePopupRef.current =
          e.target instanceof Element && Boolean(e.target.closest('[data-mdict-popup="true"]'));
        domMouseActiveRef.current = true;
        beginSelectionGestureIfIdle({ x: e.clientX, y: e.clientY });
        cancelPendingSelectionClear();
      };

      const onPointerMoveGlobal = (e: PointerEvent) => {
        if (e.pointerType === 'touch' || !domMouseActiveRef.current) return;
        updateSentenceSelectionFromCoords(e.clientX, e.clientY);
      };

      const onPointerUpGlobal = (e: PointerEvent) => {
        if (e.pointerType === 'touch') return;
        domMouseActiveRef.current = false;
        handleUserReleased({ x: e.clientX, y: e.clientY });
      };

      const onPointerCancelGlobal = (e: PointerEvent) => {
        if (e.pointerType === 'touch') return;
        domMouseActiveRef.current = false;
        handleUserReleased();
      };

      const onWindowBlur = () => {
        cancelWebLongPressTimer();
        webLongPressActiveRef.current = false;
        webLongPressStartRef.current = null;
        nativeTouchActiveRef.current = false;
        domTouchActiveRef.current = false;
        domMouseActiveRef.current = false;
        pressStartedInsidePopupRef.current = false;
        finalReleasePhraseProbeActiveRef.current = false;
        resetSelectionGesture();
      };

      const handleSelectionChange = () => {
        if (isApplyingSentenceSnapRef.current) return;

        const activeEl = document.activeElement as HTMLElement | null;
        if (activeEl?.closest('[data-mdict-popup="true"]')) return;

        if (pressStartedInsidePopupRef.current) {
          if (selectionCheckTimerRef.current) {
            window.clearTimeout(selectionCheckTimerRef.current);
            selectionCheckTimerRef.current = null;
          }
          clearPhraseProbeState(true);
          const straySel = window.getSelection();
          if (straySel && !straySel.isCollapsed && straySel.rangeCount > 0) {
            try {
              straySel.removeAllRanges();
            } catch {
              // ignore
            }
          }
          setCopyPopover((prev) => (prev === null ? prev : null));
          return;
        }

        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !sel.toString().trim()) {
          lastSnappedRangeRef.current = null;
          gestureInitialRangeRef.current = null;
          if (!isMdictPopupOpenRef.current || !isUserPressing()) {
            anchorSentenceRangeRef.current = null;
            anchorWordRangeRef.current = null;
          }
          sentenceSnapActiveRef.current = false;
          clearPhraseProbeState(true);
          if (selectionCheckTimerRef.current) {
            window.clearTimeout(selectionCheckTimerRef.current);
            selectionCheckTimerRef.current = null;
          }
          setCopyPopover((prev) => (prev === null ? prev : null));
          return;
        }

        const articleEl = articleRef.current;
        const range = sel.getRangeAt(0);
        const insideArticle = Boolean(
          articleEl &&
            articleEl.contains(range.startContainer) &&
            articleEl.contains(range.endContainer)
        );

        // Word-by-word phrase lookup / sentence-level expansion when user drags finger/pointer or handles
        if (
          insideArticle &&
          articleEl &&
          isUserPressing() &&
          !pressStartedInsidePopupRef.current &&
          !rangeMatchesDomPoints(range, lastSnappedRangeRef.current)
        ) {
          if (!gestureHadSelectionOnPressRef.current) {
            // Fresh press: capture initial word & sentence anchors for single-word lookup and phrase drag.
            if (!gestureInitialRangeRef.current) {
              gestureInitialRangeRef.current = captureRangeSnap(range);
              anchorWordRangeRef.current = rangeToDomRangePoints(articleEl, range);
              anchorSentenceRangeRef.current = expandRangeToFullSentences(articleEl, range);
            } else if (!rangeMatchesSnap(range, gestureInitialRangeRef.current)) {
              const rawSelected = sel.toString();
              const cleanedPhrase = extractLookupWord(rawSelected);
              const trimmedEdgeHyphen = rawSelected
                .replace(/\u00AD/g, '')
                .trim()
                .replace(/^[-\u2010\u2011]+|[-\u2010\u2011]+$/g, '')
                .trim();

              if (
                hasActiveMdictRef.current &&
                onProbeMdictPhraseRef.current &&
                (cleanedPhrase || (trimmedEdgeHyphen && extractLookupWord(trimmedEdgeHyphen)))
              ) {
                sentenceSnapActiveRef.current = false;
                setCopyPopover((prev) => (prev === null ? prev : null));
                if (cleanedPhrase) {
                  phraseDragActiveRef.current = true;
                  schedulePhraseProbe(cleanedPhrase, getPlacementForRange(range), false);
                }
                return;
              }

              sentenceSnapActiveRef.current = true;
              clearPhraseProbeState(true);
              const backward = isSelectionBackward(sel);
              let target: DomRangePoints | null = null;
              if (
                anchorSentenceRangeRef.current &&
                sel.focusNode &&
                articleEl.contains(sel.focusNode)
              ) {
                const focusSentence = getSentenceRangeAtPoint(
                  articleEl,
                  sel.focusNode,
                  sel.focusOffset,
                  backward ? 'next' : 'prev'
                );
                if (focusSentence) {
                  target = unionDomRanges(anchorSentenceRangeRef.current, focusSentence);
                }
              }
              if (!target) {
                target = expandRangeToFullSentences(articleEl, range);
              }
              if (target) {
                applySnappedSelection(sel, target, backward);
              }
            }
          } else if (
            !gesturePressStartRangeRef.current ||
            !rangeMatchesSnap(range, gesturePressStartRangeRef.current)
          ) {
            // Existing selection adjusted via handles: lock fixed opposite sentence and snap to full sentences
            sentenceSnapActiveRef.current = true;
            clearPhraseProbeState(true);
            if (!handleFixedSentenceRef.current && gesturePressStartRangeRef.current) {
              const prev = gesturePressStartRangeRef.current;
              const startUnchanged =
                range.startContainer === prev.startContainer &&
                range.startOffset === prev.startOffset;
              const endUnchanged =
                range.endContainer === prev.endContainer &&
                range.endOffset === prev.endOffset;
              if (startUnchanged && !endUnchanged) {
                handleFixedSentenceRef.current = getSentenceRangeAtPoint(
                  articleEl,
                  range.startContainer,
                  range.startOffset,
                  'next'
                );
              } else if (endUnchanged && !startUnchanged) {
                handleFixedSentenceRef.current = getSentenceRangeAtPoint(
                  articleEl,
                  range.endContainer,
                  range.endOffset,
                  'prev'
                );
              }
            }
            const backward = isSelectionBackward(sel);
            const target = expandRangeToFullSentences(articleEl, range);
            if (target) {
              applySnappedSelection(sel, target, backward);
            }
          }
        }

        // Hide floating Copy popover while actively dragging/adjusting selection handles
        if (isUserPressing()) {
          setCopyPopover((prev) => (prev === null ? prev : null));
        }

        if (!hasActiveMdictRef.current) {
          if (!isUserPressing()) {
            syncCopyPopover();
          }
          return;
        }

        // When phrase drag mode or final-release phrase verification owns probing,
        // do not let default single-word timer clobber/cancel it
        if (finalReleasePhraseProbeActiveRef.current || (phraseDragActiveRef.current && isUserPressing())) {
          return;
        }

        // If user dragged selection into a sentence / non-lookup text, immediately close popup and keep selection
        if (insideArticle) {
          if (sentenceSnapActiveRef.current || !extractLookupWord(sel.toString())) {
            if (selectionCheckTimerRef.current) {
              window.clearTimeout(selectionCheckTimerRef.current);
              selectionCheckTimerRef.current = null;
            }
            if (isMdictPopupOpenRef.current || isMdictLookupPendingRef.current) {
              onClearMdictLookupRef.current?.();
            }
            if (!isUserPressing()) {
              syncCopyPopover();
            }
            return;
          }
        }

        scheduleMdictSelectionCheck(isUserPressing() ? 65 : 25);
      };

      window.addEventListener('touchstart', onTouchStartGlobal, { capture: true, passive: true });
      window.addEventListener('touchmove', onTouchMoveGlobal, {
        capture: true,
        passive: !useWebCustomTouchSelection,
      });
      window.addEventListener('touchcancel', onTouchCancelGlobal, { capture: true, passive: true });
      window.addEventListener('touchend', onTouchEndGlobal, { capture: true, passive: true });
      window.addEventListener('pointerdown', onPointerDownGlobal, true);
      window.addEventListener('pointermove', onPointerMoveGlobal, true);
      window.addEventListener('pointerup', onPointerUpGlobal, true);
      window.addEventListener('pointercancel', onPointerCancelGlobal, true);
      window.addEventListener('blur', onWindowBlur);
      document.addEventListener('selectionchange', handleSelectionChange);
      return () => {
        unsubscribeNativeTouch();
        unsubscribeNativeTouchMove();
        window.removeEventListener('touchstart', onTouchStartGlobal, true);
        window.removeEventListener('touchmove', onTouchMoveGlobal, true);
        window.removeEventListener('touchcancel', onTouchCancelGlobal, true);
        window.removeEventListener('touchend', onTouchEndGlobal, true);
        window.removeEventListener('pointerdown', onPointerDownGlobal, true);
        window.removeEventListener('pointermove', onPointerMoveGlobal, true);
        window.removeEventListener('pointerup', onPointerUpGlobal, true);
        window.removeEventListener('pointercancel', onPointerCancelGlobal, true);
        window.removeEventListener('blur', onWindowBlur);
        document.removeEventListener('selectionchange', handleSelectionChange);
        if (selectionCheckTimerRef.current) {
          window.clearTimeout(selectionCheckTimerRef.current);
          selectionCheckTimerRef.current = null;
        }
        clearPhraseProbeState(true);
        finalReleasePhraseProbeActiveRef.current = false;
        cancelWebLongPressTimer();
        cancelPendingSelectionClear();
      };
    }, [useWebCustomTouchSelection]);

    const hasActiveSelection = () => {
      if (webCustomSelectionRef.current) return true;
      const sel = window.getSelection();
      return Boolean(sel && !sel.isCollapsed && sel.toString().length > 0);
    };

    const handleReadPointerDownCapture = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType !== 'touch') {
        domMouseActiveRef.current = true;
      }
      const now = performance.now();
      const active = hasActiveSelection() || isMdictPopupOpenRef.current;
      if (now - lastTouchStartAtRef.current < 40) {
        if (active) hadSelectionOnDownRef.current = true;
      } else {
        hadSelectionOnDownRef.current = active;
      }
      lastPointerDownAtRef.current = now;
    };

    const handleReadTouchStartCapture = () => {
      domTouchActiveRef.current = true;
      const now = performance.now();
      const active = hasActiveSelection() || isMdictPopupOpenRef.current;
      if (now - lastPointerDownAtRef.current < 40) {
        if (active) hadSelectionOnDownRef.current = true;
      } else {
        hadSelectionOnDownRef.current = active;
      }
      lastTouchStartAtRef.current = now;
    };

    const performPageUp = () => {
      const el = scrollRef.current;
      const articleEl = articleRef.current;
      if (!el || !articleEl) return;

      const viewHeight = el.clientHeight;
      const currentTop = el.scrollTop;
      if (currentTop <= 0 || viewHeight <= 0) return;

      const currentBottom = currentTop + viewHeight;
      const effectiveTop = currentTop + topClipPxRef.current;
      const scanSpan = Math.max(260, Math.round(viewHeight * 0.85));
      // Scan lines & media blocks around the top edge — O(log K) & < 1ms
      const lines = collectVisualLinesInBand(
        el,
        articleEl,
        Math.max(0, currentTop - scanSpan),
        Math.min(currentBottom + 40, currentTop + scanSpan)
      );
      const EPS = 0.5;

      const firstCompleteIdx = lines.findIndex(
        (line) => line.top >= effectiveTop - EPS && line.bottom <= currentBottom + EPS
      );

      let targetScrollTop = Math.max(0, currentTop - viewHeight);

      if (firstCompleteIdx > 0) {
        const firstComplete = lines[firstCompleteIdx];
        const prevLine = lines[firstCompleteIdx - 1];
        const maxAllowedBottom = Math.floor(firstComplete.top);
        const minNeededBottom = Math.ceil(prevLine.bottom);
        const desiredBottom =
          minNeededBottom <= maxAllowedBottom
            ? Math.min(maxAllowedBottom, minNeededBottom + 2)
            : maxAllowedBottom;
        targetScrollTop = Math.max(0, desiredBottom - viewHeight);
      } else if (firstCompleteIdx === 0 && currentTop <= 160) {
        targetScrollTop = 0;
      }

      if (targetScrollTop >= currentTop) {
        targetScrollTop = Math.max(0, currentTop - viewHeight);
      }

      const naturalMax = getNaturalMaxScroll(el);
      const neededSpacer = Math.max(0, Math.ceil(targetScrollTop - naturalMax));
      clearTypographyLock();
      lastProgrammaticScrollAtRef.current = performance.now();
      el.scrollTop = targetScrollTop;
      lastProgrammaticScrollTopRef.current = el.scrollTop;
      setEndPageSpacerHeightSync(neededSpacer);
      if (isVirtualized) {
        syncMountedWindowToScroll(el.scrollTop, viewHeight);
      }
      updateEdgeClips();
      reportReadProgress();
      lastManualScrollAtRef.current = performance.now();
      scheduleUserViewportNavigated('page-up', 280);
      // Defer heavier charOffset + storage persistence off the tap frame for instant zero-lag turns
      scheduleEmitViewState(420);
    };

    const performPageDown = () => {
      const el = scrollRef.current;
      const articleEl = articleRef.current;
      if (!el || !articleEl) return;

      const viewHeight = el.clientHeight;
      if (viewHeight <= 0) return;

      const containerRect = el.getBoundingClientRect();
      const articleRect = articleEl.getBoundingClientRect();
      const currentTop = el.scrollTop;
      const articleBottom = articleRect.bottom + (currentTop - containerRect.top);
      const naturalMax = getNaturalMaxScroll(el);

      const prevPageStartOffset = captureCurrentCharOffset();
      const effectiveBottom = currentTop + viewHeight - bottomClipPxRef.current;
      const scanSpan = Math.max(220, Math.round(viewHeight * 0.85));
      // Scan lines & media blocks around the bottom edge — O(log K) & < 1ms
      const lines = collectVisualLinesInBand(
        el,
        articleEl,
        Math.max(0, effectiveBottom - scanSpan),
        effectiveBottom + scanSpan
      );
      const EPS = 0.5;

      const firstIncompleteIdx = lines.findIndex((line) => line.bottom > effectiveBottom + EPS);
      let targetScrollTop: number;

      if (firstIncompleteIdx === -1) {
        // Once the band covers the end of the article and every line is fully visible, stop here
        // instead of partially scrolling into trailing padding / blank space.
        if (effectiveBottom + scanSpan >= articleBottom - 4) {
          return;
        }
        const fallbackMax = Math.max(naturalMax, Math.ceil(articleBottom - 40));
        targetScrollTop = Math.min(fallbackMax, currentTop + viewHeight);
      } else {
        const firstIncomplete = lines[firstIncompleteIdx];
        const prevComplete = firstIncompleteIdx > 0 ? lines[firstIncompleteIdx - 1] : null;
        const minSafeTop = prevComplete ? Math.ceil(prevComplete.bottom) : 0;
        const desiredTop = Math.floor(firstIncomplete.top) - 4;
        // Do NOT clamp to articleBottom - viewHeight: expand the trailing spacer instead so the
        // last page always flips a full page with zero repeated lines from the previous page.
        targetScrollTop = Math.max(minSafeTop, desiredTop);
      }

      if (targetScrollTop <= currentTop + 0.5) {
        return;
      }

      const neededSpacer = Math.max(0, Math.ceil(targetScrollTop - naturalMax));
      setEndPageSpacerHeightSync(neededSpacer);

      clearTypographyLock();
      lastProgrammaticScrollAtRef.current = performance.now();
      el.scrollTop = targetScrollTop;
      lastProgrammaticScrollTopRef.current = el.scrollTop;
      if (isVirtualized) {
        syncMountedWindowToScroll(el.scrollTop, viewHeight);
      }
      updateEdgeClips();
      reportReadProgress();
      if (el.scrollTop > currentTop + 1 && onManualPageDownRef.current) {
        const newPageStartOffset = captureCurrentCharOffset();
        onManualPageDownRef.current({ prevPageStartOffset, newPageStartOffset });
      }
      if (el.scrollTop > currentTop + 1) {
        lastManualScrollAtRef.current = performance.now();
        scheduleUserViewportNavigated('page-down', 280);
      }
      // Defer heavier charOffset + storage persistence off the tap frame for instant zero-lag turns
      scheduleEmitViewState(420);
    };

    const performPageUpRef = useRef(performPageUp);
    performPageUpRef.current = performPageUp;
    const performPageDownRef = useRef(performPageDown);
    performPageDownRef.current = performPageDown;

    const onCenterTapAudioToggleRef = useRef(onCenterTapAudioToggle);
    onCenterTapAudioToggleRef.current = onCenterTapAudioToggle;
    const lastCenterAudioToggleAtRef = useRef<number>(0);

    // Hardware volume keys: silently adjust system media volume (no OS slider UI) when audio is playing;
    // otherwise page dictionary popup when open, or turn document pages
    useEffect(() => {
      if (showOutline) {
        void setNativeVolumeKeyIntercept(false, { silentVolume: disableVolumeKeyPageTurn });
        return () => {
          void setNativeVolumeKeyIntercept(false);
        };
      }

      let unsubscribeNative: (() => void) | null = null;
      if (disableVolumeKeyPageTurn) {
        void setNativeVolumeKeyIntercept(false, { silentVolume: true });
      } else {
        void setNativeVolumeKeyIntercept(true);
        unsubscribeNative = subscribeNativeVolumeKeys((direction) => {
          if (
            document.querySelector(
              '[role="dialog"], [data-note-popover="true"], [data-notes-list-modal="true"]'
            )
          ) {
            return;
          }
          if (isMdictPopupOpenRef.current) {
            onMdictPopupVolumeKeyRef.current?.(direction);
            return;
          }
          if (direction === 'up') {
            performPageUpRef.current();
          } else {
            performPageDownRef.current();
          }
        });
      }

      const handleKeyDown = (e: KeyboardEvent) => {
        if (
          document.querySelector(
            '[role="dialog"], [data-note-popover="true"], [data-notes-list-modal="true"]'
          )
        ) {
          return;
        }
        const activeTag = (document.activeElement as HTMLElement | null)?.tagName;
        if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') return;

        const isVolUp = e.key === 'AudioVolumeUp' || e.key === 'VolumeUp';
        const isVolDown = e.key === 'AudioVolumeDown' || e.key === 'VolumeDown';

        if ((!disableVolumeKeyPageTurn && isVolUp) || e.key === 'PageUp') {
          e.preventDefault();
          if (isMdictPopupOpenRef.current) {
            onMdictPopupVolumeKeyRef.current?.('up');
            return;
          }
          performPageUpRef.current();
        } else if ((!disableVolumeKeyPageTurn && isVolDown) || e.key === 'PageDown') {
          e.preventDefault();
          if (isMdictPopupOpenRef.current) {
            onMdictPopupVolumeKeyRef.current?.('down');
            return;
          }
          performPageDownRef.current();
        }
      };

      window.addEventListener('keydown', handleKeyDown);
      return () => {
        window.removeEventListener('keydown', handleKeyDown);
        unsubscribeNative?.();
        void setNativeVolumeKeyIntercept(false);
      };
    }, [showOutline, disableVolumeKeyPageTurn]);

    // Tap interaction in Read mode:
    // Top-left corner (left 25% / >=88px, vertical ~3 lines tall) => Insert/edit bookmark at screen first line
    // Remaining area: Left 1/3 => Page Up, Center 1/3 => Toggle audio play/pause (when bound), Right 1/3 => Page Down
    const handleContainerClick = (e: React.MouseEvent<HTMLDivElement>) => {
      const hadSelectionOnDown = hadSelectionOnDownRef.current;
      hadSelectionOnDownRef.current = false;

      const inEdgeClipMask = isPointInEdgeClipMask(e.clientY);
      const target = e.target as HTMLElement | null;
      if (
        !inEdgeClipMask &&
        target?.closest(
          'button, a, img, input, textarea, select, [data-note-marker="true"], [data-image-block="true"], [data-image-preview="true"], [data-outline-modal="true"], [data-copy-popover="true"]'
        )
      ) {
        return;
      }

      if (
        performance.now() - lastPopupOpenedAtRef.current < 350 ||
        performance.now() - lastWebLongPressEndAtRef.current < 350
      ) {
        return;
      }

      const lastDownAt = Math.max(lastPointerDownAtRef.current, lastTouchStartAtRef.current);
      const now = performance.now();
      if (
        (lastDownAt < lastSelectionClearedOnReleaseAtRef.current &&
          now - lastSelectionClearedOnReleaseAtRef.current < 300) ||
        (lastDownAt < lastPopupClosedAtRef.current &&
          now - lastPopupClosedAtRef.current < 450)
      ) {
        return;
      }

      if (hadSelectionOnDown || hasActiveSelection() || isMdictPopupOpenRef.current) {
        if (isMdictPopupOpenRef.current) {
          onClearMdictLookupRef.current?.();
        }
        clearWebCustomSelection();
        if (hasActiveSelection()) {
          try {
            window.getSelection()?.removeAllRanges();
          } catch {
            // ignore
          }
        }
        setCopyPopover(null);
        return;
      }

      const el = scrollRef.current;
      const articleEl = articleRef.current;
      if (!el || !articleEl) return;

      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const xPx = e.clientX - rect.left;
      const yPx = e.clientY - rect.top;
      const xRatio = xPx / rect.width;

      const topLeftWidth = Math.min(rect.width * 0.35, Math.max(88, rect.width * 0.25));
      const approxThreeLinesHeight = Math.min(
        rect.height * 0.34,
        Math.max(96, Math.round(topClipPxRef.current + fontSize * DOC_LINE_HEIGHT_NUM * 3 + 12))
      );

      if (
        xPx <= topLeftWidth &&
        yPx <= approxThreeLinesHeight &&
        blocks.length > 0 &&
        onQuickBookmarkTap
      ) {
        onQuickBookmarkTap();
        return;
      }

      if (xRatio < 1 / 3) {
        performPageUp();
      } else if (xRatio >= 2 / 3) {
        performPageDown();
      } else if (onCenterTapAudioToggleRef.current) {
        const now = performance.now();
        if (now - lastCenterAudioToggleAtRef.current < 300) {
          return;
        }
        lastCenterAudioToggleAtRef.current = now;
        onCenterTapAudioToggleRef.current();
      }
    };

    const getActiveTocId = (): string | null => {
      if (toc.length === 0) return null;
      const scrollEl = scrollRef.current;
      const articleEl = articleRef.current;
      if (!scrollEl || !articleEl) return toc[0]?.id ?? null;

      // Fast offset-based binary search works for both virtualized and non-virtualized docs
      const curOffset = captureCurrentCharOffset();
      let lo = 0;
      let hi = toc.length - 1;
      let active: string | null = null;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const itemOffset = toc[mid].startOffset ?? 0;
        if (itemOffset <= curOffset + 64) {
          active = toc[mid].id;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      return active ?? toc[0]?.id ?? null;
    };

    const jumpToElement = (el: HTMLElement | null) => {
      const scrollEl = scrollRef.current;
      if (!scrollEl || !el) return;
      clearTypographyLock();
      const containerRect = scrollEl.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
      const rawTop = elRect.top - containerRect.top + scrollEl.scrollTop - 4;
      const targetScrollTop = Math.min(maxScroll, Math.max(0, Math.round(rawTop)));
      lastProgrammaticScrollAtRef.current = performance.now();
      scrollEl.scrollTop = targetScrollTop;
      lastProgrammaticScrollTopRef.current = scrollEl.scrollTop;
      updateEdgeClips();
      emitCurrentViewState();
      setShowOutline(false);
      lastManualScrollAtRef.current = performance.now();
      scheduleUserViewportNavigated('jump', 0);
    };

    function jumpToCharOffsetInternal(charOffset: number, shouldEmitState = false) {
      const clamped = Math.max(0, Math.min(contentRef.current.length, Math.round(charOffset)));
      if (clamped > 0) {
        scrollReadToCharOffset(clamped);
        pendingTypographyAnchorRef.current = { kind: 'read', charOffset: clamped };
        typographyLockUntilRef.current = Date.now() + 1500;
      } else {
        clearTypographyLock();
        const targetEl = scrollRef.current;
        if (targetEl) {
          lastProgrammaticScrollAtRef.current = performance.now();
          targetEl.scrollTop = 0;
          lastProgrammaticScrollTopRef.current = 0;
          if (isVirtualized) {
            syncMountedWindowToScroll(0, targetEl.clientHeight);
          }
          updateEdgeClips();
        }
      }
      reportReadProgress();
      if (shouldEmitState) {
        emitCurrentViewState();
      }
      window.requestAnimationFrame(() => {
        reportVisibleNotesRef.current();
      });
    }

    const notifyOutlineOrigin = () => {
      const originOffset = captureCurrentCharOffset();
      onOutlineNavigateRef.current?.({
        charOffset: originOffset,
        readProgress: computeReadProgress(originOffset),
      });
    };

    const handleJumpToHeading = (tocId: string) => {
      notifyOutlineOrigin();
      const item = toc.find((t) => t.id === tocId);
      if (isVirtualized && item && typeof item.blockIndex === 'number') {
        const didSlide = ensureChunkMountedForBlock(item.blockIndex);
        if (didSlide) {
          pendingJumpRef.current = { kind: 'tocId', tocId, blockIndex: item.blockIndex };
          const scrollEl = scrollRef.current;
          if (scrollEl) {
            lastProgrammaticScrollAtRef.current = performance.now();
            scrollEl.scrollTop = getChunkTopOffset(Math.floor(item.blockIndex / CHUNK_SIZE));
            lastProgrammaticScrollTopRef.current = scrollEl.scrollTop;
          }
          setShowOutline(false);
          return;
        }
      }
      const el = articleRef.current?.querySelector<HTMLElement>(`[data-toc-id="${tocId}"]`) ?? null;
      jumpToElement(el);
    };

    const [outlineInitialSearch, setOutlineInitialSearch] = useState(false);

    useEffect(() => {
      const onKeyDown = (e: KeyboardEvent) => {
        if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'f') {
          if (contentRef.current.length === 0) return;
          e.preventDefault();
          setOutlineInitialSearch(true);
          setShowOutline(true);
        }
      };
      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }, []);

    const handleJumpToBookmark = (bookmark: ReadingNote) => {
      notifyOutlineOrigin();
      setOutlineInitialSearch(false);
      setShowOutline(false);
      jumpToCharOffsetInternal(bookmark.charOffset, true);
      lastManualScrollAtRef.current = performance.now();
      scheduleUserViewportNavigated('jump', 0);
    };

    const handleJumpToCharOffsetFromOutline = (charOffset: number) => {
      notifyOutlineOrigin();
      setOutlineInitialSearch(false);
      setShowOutline(false);
      jumpToCharOffsetInternal(charOffset, true);
      lastManualScrollAtRef.current = performance.now();
      scheduleUserViewportNavigated('jump', 0);
    };

    const handleJumpToProgressPercent = (percent: number) => {
      notifyOutlineOrigin();
      setOutlineInitialSearch(false);
      setShowOutline(false);
      const clamped = Math.min(100, Math.max(0, percent));
      const totalLen = contentRef.current.length;
      if (clamped <= 0) {
        jumpToCharOffsetInternal(0, true);
      } else if (clamped >= 100) {
        jumpToCharOffsetInternal(Math.max(0, totalLen - 1), true);
      } else {
        const targetOffset = Math.round((clamped / 100) * totalLen);
        jumpToCharOffsetInternal(targetOffset, true);
      }
      lastManualScrollAtRef.current = performance.now();
      scheduleUserViewportNavigated('jump', 0);
    };

    const handleFetch = async () => {
      setFetching(true);
      setFetchError(null);
      try {
        await onFetchRemoteBody();
      } catch (err) {
        setFetchError(err instanceof Error ? err.message : '拉取正文失败');
      } finally {
        setFetching(false);
      }
    };

    // Precompute top/bottom spacer heights for virtualized chunks
    let topSpacerHeight = 0;
    let bottomSpacerHeight = 0;
    if (isVirtualized && chunkCount > 0) {
      for (let i = 0; i < mountedRange.start; i++) {
        topSpacerHeight += getChunkHeight(i);
      }
      for (let i = mountedRange.end + 1; i < chunkCount; i++) {
        bottomSpacerHeight += getChunkHeight(i);
      }
    }

    const mountedChunkIndices: number[] = [];
    if (isVirtualized && chunkCount > 0) {
      const safeEnd = Math.min(chunkCount - 1, mountedRange.end);
      for (let c = Math.max(0, mountedRange.start); c <= safeEnd; c++) {
        mountedChunkIndices.push(c);
      }
    }

    return (
      <div className="relative w-full h-full flex flex-col bg-[var(--fei-bg)] pt-6 overflow-x-hidden">
        <div className="relative flex-1 min-h-0 w-full flex flex-col">
          <div
            ref={scrollRef}
            onPointerDownCapture={handleReadPointerDownCapture}
            onTouchStartCapture={handleReadTouchStartCapture}
            onTouchMove={clearTypographyLock}
            onWheel={clearTypographyLock}
            onClick={handleContainerClick}
            onScroll={handleScroll}
            className="flex-1 min-h-0 w-full overflow-y-auto overflow-x-hidden overscroll-x-none"
          >
            <div
              className={`max-w-[720px] w-full min-w-0 mx-auto px-5 sm:px-8 min-h-full flex flex-col pt-1 ${
                articleOverflow ? 'pb-24' : 'pb-12'
              }`}
            >
              <article
                ref={articleRef}
                className={`relative w-full min-w-0 font-doc-body ${
                  useWebCustomTouchSelection ? 'select-none' : ''
                }`}
              >
                {highlightBoxes.length > 0 && highlightStyle === 'highlight' && (
                  <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-[1]">
                    {highlightBoxes.map((b, idx) => (
                      <span
                        key={idx}
                        style={{
                          left: `${b.left}px`,
                          top: `${b.top}px`,
                          width: `${b.width}px`,
                          height: `${b.height}px`,
                        }}
                        className="absolute rounded-[3px] bg-[var(--fei-text-primary)]/[0.09] eink:bg-transparent eink:rounded-none eink:border-b-[1.5px] eink:border-[var(--fei-text-primary)]"
                      />
                    ))}
                  </div>
                )}
                {highlightBoxes.length > 0 && highlightStyle === 'bar' && (() => {
                  const sorted = [...highlightBoxes].sort((a, b) => a.top - b.top);
                  const segments: Array<{ top: number; bottom: number; maxH: number }> = [];
                  for (const b of sorted) {
                    const top = Math.round(b.top + 3);
                    const bottom = Math.max(top + 10, Math.round(b.top + b.height - 3));
                    const prev = segments[segments.length - 1];
                    const maxGap = Math.max((prev ? Math.max(prev.maxH, b.height) : b.height) * 1.6, 48);
                    if (prev && top - prev.bottom <= maxGap) {
                      prev.bottom = Math.max(prev.bottom, bottom);
                      prev.maxH = Math.max(prev.maxH, b.height);
                    } else {
                      segments.push({ top, bottom, maxH: b.height });
                    }
                  }
                  return (
                    <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-[1]">
                      {segments.map((seg, idx) => {
                        const barHeight = Math.max(10, seg.bottom - seg.top);
                        const hasBookmarkOnSegment = marginMarkers.some(
                          (m) => m.top < seg.bottom && m.top + m.height > seg.top
                        );
                        return (
                          <span
                            key={idx}
                            style={{
                              top: `${seg.top}px`,
                              height: `${barHeight}px`,
                            }}
                            className={`absolute w-[2px] rounded-full eink:rounded-none bg-[var(--fei-text-muted)]/80 eink:bg-[var(--fei-text-primary)] ${
                              hasBookmarkOnSegment
                                ? '-left-[4px] sm:-left-[5px]'
                                : '-left-[11px] sm:-left-[12px]'
                            }`}
                          />
                        );
                      })}
                    </div>
                  );
                })()}
                {webCustomSelection && webCustomSelection.rects.length > 0 && (
                  <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-[1]">
                    {webCustomSelection.rects.map((r, idx) => (
                      <span
                        key={idx}
                        style={{
                          left: `${r.left}px`,
                          top: `${r.top}px`,
                          width: `${r.width}px`,
                          height: `${r.height}px`,
                        }}
                        className="absolute rounded-[2px] bg-[#2563EB]/20 dark:bg-[#60A5FA]/30 eink:bg-black/20"
                      />
                    ))}
                  </div>
                )}
                {doc.syncStatus === 'remote-only' && !content ? (
                  <div className="py-12 text-center space-y-3">
                    {doc.cloudBodySynced ? (
                      <>
                        <p className="text-[14px] text-[var(--fei-text-muted)]">
                          正文已存云端（约 {formatBytes(doc.byteSize)}），点击拉取后将缓存在本机。
                        </p>
                        {fetchError && (
                          <p className="text-[13px] text-[var(--fei-text-muted)]">{fetchError}</p>
                        )}
                        <button
                          type="button"
                          onClick={handleFetch}
                          disabled={fetching}
                          className={`h-9 px-4 inline-flex items-center gap-1.5 rounded-lg bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] text-[13px] transition-colors ${
                            fetching
                              ? 'text-[var(--fei-text-muted)]/65 cursor-wait'
                              : 'text-[var(--fei-text-primary)] font-medium hover:bg-[var(--fei-bg-selected)] active:bg-[var(--fei-bg-selected)] cursor-pointer'
                          }`}
                        >
                          <CloudDownload className="w-4 h-4" />
                          <span>{fetching ? '拉取中…' : '从云端拉取正文'}</span>
                        </button>
                      </>
                    ) : (
                      <>
                        <p className="text-[14px] text-[var(--fei-text-muted)]">
                          本机暂无此文档正文（约 {formatBytes(doc.byteSize)}），两台设备同 Wi-Fi 停留在目录界面即可自动同步。
                        </p>
                        <button
                          type="button"
                          onClick={onReturnToTree}
                          className="h-9 px-4 inline-flex items-center gap-1.5 rounded-lg bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] text-[13px] text-[var(--fei-text-primary)] font-medium hover:bg-[var(--fei-bg-selected)] active:bg-[var(--fei-bg-selected)] transition-colors cursor-pointer"
                        >
                          <Wifi className="w-4 h-4" />
                          <span>返回目录自动同步</span>
                        </button>
                      </>
                    )}
                  </div>
                ) : (
                  <div
                    lang={autoHyphenate ? 'en' : undefined}
                    style={{
                      fontSize: `${fontSize}px`,
                      lineHeight: DOC_LINE_HEIGHT,
                      hyphens: autoHyphenate ? 'auto' : 'none',
                      WebkitHyphens: autoHyphenate ? 'auto' : 'none',
                    }}
                    className="text-[var(--fei-text-primary)] break-words"
                  >
                    {blocks.length === 0 ? (
                      <p className="text-[var(--fei-text-muted)]">暂无内容</p>
                    ) : isVirtualized ? (
                      <>
                        {topSpacerHeight > 0 && (
                          <div aria-hidden="true" style={{ height: `${topSpacerHeight}px` }} />
                        )}
                        {mountedChunkIndices.map((chunkIdx) => {
                          const startIdx = chunkIdx * CHUNK_SIZE;
                          const endIdx = Math.min(blocks.length, startIdx + CHUNK_SIZE);
                          return (
                            <div
                              key={chunkIdx}
                              data-chunk-idx={chunkIdx}
                              ref={(node) => {
                                if (node) {
                                  chunkElMapRef.current.set(chunkIdx, node);
                                } else {
                                  chunkElMapRef.current.delete(chunkIdx);
                                }
                              }}
                              className="flow-root"
                            >
                              <DocBlockChunk
                                blocks={blocks}
                                startIdx={startIdx}
                                endIdx={endIdx}
                                autoHyphenate={autoHyphenate}
                                storageDir={storageDir}
                                docFolderName={docFolderName}
                                onImageLoaded={handleDocImageLoaded}
                                onPreviewImage={handleDocImagePreview}
                                isPointMasked={isPointInEdgeClipMask}
                              />
                            </div>
                          );
                        })}
                        {bottomSpacerHeight > 0 && (
                          <div aria-hidden="true" style={{ height: `${bottomSpacerHeight}px` }} />
                        )}
                      </>
                    ) : (
                      blocks.map((b, i) =>
                        renderBlock(b, i, i === 0, autoHyphenate, {
                          storageDir,
                          docFolderName,
                          onImageLoaded: handleDocImageLoaded,
                          onPreviewImage: handleDocImagePreview,
                          isPointMasked: isPointInEdgeClipMask,
                        })
                      )
                    )}
                  </div>
                )}

                {marginMarkers.map((marker) =>
                  marker.isPending || !marker.noteId ? (
                    <span
                      key={marker.key}
                      aria-hidden="true"
                      data-note-marker="true"
                      style={{ top: `${marker.top}px`, height: `${marker.height}px` }}
                      className="pointer-events-none absolute -left-[20px] sm:-left-[22px] w-[20px] sm:w-[22px] flex items-center justify-center select-none text-[var(--fei-text-muted)]/80 eink:text-[var(--fei-text-primary)]"
                    >
                      <MarginBookmarkRibbon />
                    </span>
                  ) : (
                    <button
                      key={marker.key}
                      type="button"
                      data-note-marker="true"
                      aria-label="查看或编辑此处书签"
                      title="查看或编辑此处书签"
                      style={{ top: `${marker.top}px`, height: `${marker.height}px` }}
                      onPointerDown={(e) => e.stopPropagation()}
                      onTouchStart={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenNoteFromMarginStable(marker.noteId!);
                      }}
                      className="absolute -left-[20px] sm:-left-[22px] w-[20px] sm:w-[22px] flex items-center justify-center select-none cursor-pointer group/note text-[var(--fei-text-muted)]/80 hover:text-[var(--fei-text-primary)] eink:text-[var(--fei-text-primary)] transition-colors"
                    >
                      <MarginBookmarkRibbon />
                    </button>
                  )
                )}
              </article>
              <div
                ref={endPageSpacerRef}
                aria-hidden="true"
                className="shrink-0"
                style={{ height: '0px' }}
              />
            </div>
          </div>

          {topClipPx > 0 && (
            <div
              aria-hidden="true"
              style={{ height: `${topClipPx}px` }}
              className="pointer-events-none absolute left-0 right-1.5 top-0 bg-[var(--fei-bg)] z-10"
            />
          )}

          {bottomClipPx > 0 && (
            <div
              aria-hidden="true"
              style={{ height: `${bottomClipPx}px` }}
              className="pointer-events-none absolute left-0 right-1.5 bottom-0 bg-[var(--fei-bg)] z-10"
            />
          )}
        </div>

        {copyPopover && !isMdictPopupOpen && !showOutline && (
          <div
            data-copy-popover="true"
            style={{
              left: `${copyPopover.left}px`,
              top: `${copyPopover.top}px`,
              transform:
                copyPopover.placement === 'above'
                  ? 'translate(-50%, -100%)'
                  : 'translate(-50%, 0)',
            }}
            onContextMenu={(e) => e.preventDefault()}
            className="fixed z-40 select-none inline-flex items-center p-[2px] rounded-[10px] bg-[var(--fei-selbar-bg)] border border-[var(--fei-selbar-border)] border-[length:var(--fei-selbar-border-width)] shadow-[var(--fei-selbar-shadow)] eink:shadow-none"
          >
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onPointerDown={(e) => {
                e.stopPropagation();
              }}
              onTouchStart={(e) => {
                e.stopPropagation();
              }}
              onClick={handleCopyPopoverClick}
              aria-label="复制选中内容"
              className="rounded-[7px] px-3 py-2 inline-flex items-center gap-1.5 text-[13px] font-medium leading-none text-[var(--fei-selbar-text)] hover:bg-black/5 dark:hover:bg-white/10 active:bg-black/10 dark:active:bg-white/15 eink:hover:bg-transparent eink:active:bg-transparent eink:[-webkit-tap-highlight-color:transparent] transition-colors eink:transition-none whitespace-nowrap select-none cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5 shrink-0 opacity-80 eink:opacity-100" strokeWidth={1.9} />
              <span>复制</span>
            </button>
            <span
              aria-hidden="true"
              className="w-[0.5px] h-4 bg-[var(--fei-selbar-divider)] shrink-0"
            />
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onPointerDown={(e) => {
                e.stopPropagation();
              }}
              onTouchStart={(e) => {
                e.stopPropagation();
              }}
              onClick={handleTranslatePopoverClick}
              aria-label="翻译选中内容"
              className="rounded-[7px] px-3 py-2 inline-flex items-center gap-1.5 text-[13px] font-medium leading-none text-[var(--fei-selbar-text)] hover:bg-black/5 dark:hover:bg-white/10 active:bg-black/10 dark:active:bg-white/15 eink:hover:bg-transparent eink:active:bg-transparent eink:[-webkit-tap-highlight-color:transparent] transition-colors eink:transition-none whitespace-nowrap select-none cursor-pointer"
            >
              <Languages className="w-3.5 h-3.5 shrink-0 opacity-80 eink:opacity-100" strokeWidth={1.9} />
              <span>翻译</span>
            </button>
            {showSpeakButton && onSpeakSelectedText && (
              <>
                <span
                  aria-hidden="true"
                  className="w-[0.5px] h-4 bg-[var(--fei-selbar-divider)] shrink-0"
                />
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                  }}
                  onTouchStart={(e) => {
                    e.stopPropagation();
                  }}
                  onClick={handleSpeakPopoverClick}
                  aria-label={speakButtonLabel === '播放' ? '从此处播放音频' : '朗读选中内容'}
                  className="rounded-[7px] px-3 py-2 inline-flex items-center gap-1.5 text-[13px] font-medium leading-none text-[var(--fei-selbar-text)] hover:bg-black/5 dark:hover:bg-white/10 active:bg-black/10 dark:active:bg-white/15 eink:hover:bg-transparent eink:active:bg-transparent eink:[-webkit-tap-highlight-color:transparent] transition-colors eink:transition-none whitespace-nowrap select-none cursor-pointer"
                >
                  {speakButtonLabel === '播放' ? (
                    <Play className="w-3.5 h-3.5 shrink-0 opacity-80 eink:opacity-100" strokeWidth={1.9} />
                  ) : (
                    <Volume2 className="w-3.5 h-3.5 shrink-0 opacity-80 eink:opacity-100" strokeWidth={1.9} />
                  )}
                  <span>{speakButtonLabel}</span>
                </button>
              </>
            )}
          </div>
        )}

        {translateText && (
          <TranslatePopover
            sourceText={translateText}
            fontSize={fontSize}
            onClose={() => setTranslateText(null)}
            renderMarkdown={(md) => {
              const normalized = md.replace(/^[ \t]*•[ \t]+/gm, '- ');
              const { blocks } = parseDocumentBlocks(normalized);
              return blocks.map((block, idx) => renderBlock(block, idx, idx === 0, false));
            }}
          />
        )}

        {showOutline && (
          <DocOutlineModal
            toc={toc}
            bookmarks={activeNotes}
            activeTocId={getActiveTocId()}
            docContent={content}
            currentProgress={computeReadProgress(captureCurrentCharOffset())}
            initialSearchOpen={outlineInitialSearch}
            onJumpToHeading={(tocId) => {
              setOutlineInitialSearch(false);
              handleJumpToHeading(tocId);
            }}
            onJumpToBookmark={handleJumpToBookmark}
            onJumpToCharOffset={handleJumpToCharOffsetFromOutline}
            onJumpToProgressPercent={handleJumpToProgressPercent}
            onClose={() => {
              setOutlineInitialSearch(false);
              setShowOutline(false);
            }}
          />
        )}

        {previewImage && (
          <DocImagePreviewModal
            image={previewImage}
            onClose={() => setPreviewImage(null)}
          />
        )}
      </div>
    );
  }
);
