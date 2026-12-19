import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Bookmark, Search, X } from 'lucide-react';
import { ReadingNote } from '../types';
import { TocItem } from '../utils/textParser';
import { searchInDocumentContent } from '../utils/docSearch';

interface DocOutlineModalProps {
  toc: TocItem[];
  bookmarks: ReadingNote[];
  activeTocId: string | null;
  docContent: string;
  currentProgress: number;
  initialSearchOpen?: boolean;
  onJumpToHeading: (tocId: string) => void;
  onJumpToBookmark: (bookmark: ReadingNote) => void;
  onJumpToCharOffset: (charOffset: number) => void;
  onJumpToProgressPercent: (percent: number) => void;
  onClose: () => void;
}

function formatPctLabel(pct: number): string {
  const clamped = Math.min(100, Math.max(0, pct));
  if (clamped === 0 || clamped === 100) return `${Math.round(clamped)}%`;
  return `${clamped.toFixed(1)}%`;
}

export const DocOutlineModal: React.FC<DocOutlineModalProps> = ({
  toc,
  bookmarks,
  activeTocId,
  docContent,
  currentProgress,
  initialSearchOpen = false,
  onJumpToHeading,
  onJumpToBookmark,
  onJumpToCharOffset,
  onJumpToProgressPercent,
  onClose,
}) => {
  const activeItemRef = useRef<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const percentInputRef = useRef<HTMLInputElement | null>(null);

  const [searchOpen, setSearchOpen] = useState(initialSearchOpen);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');

  const initialPct = Math.round(Math.min(100, Math.max(0, currentProgress)) * 10) / 10;
  const [sliderPct, setSliderPct] = useState<number>(initialPct);
  const [editingPct, setEditingPct] = useState(false);
  const [pctInputText, setPctInputText] = useState('');

  useEffect(() => {
    if (!searchOpen) {
      activeItemRef.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [searchOpen]);

  useEffect(() => {
    if (searchOpen) {
      searchInputRef.current?.focus();
    }
  }, [searchOpen]);

  useEffect(() => {
    if (editingPct) {
      percentInputRef.current?.focus();
      percentInputRef.current?.select();
    }
  }, [editingPct]);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setDebouncedQuery('');
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedQuery(trimmed);
    }, 140);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  const sortedBookmarks = useMemo(
    () =>
      [...bookmarks]
        .filter((b) => !b.deleted && b.content.trim().length > 0)
        .sort((a, b) => a.charOffset - b.charOffset || a.createdAt - b.createdAt),
    [bookmarks]
  );

  // Group bookmarks into leading (before first chapter) and per-chapter buckets by charOffset
  const { leadingBookmarks, bookmarksBySection } = useMemo(() => {
    const leading: ReadingNote[] = [];
    const bySection = new Map<number, ReadingNote[]>();

    if (toc.length === 0) {
      return { leadingBookmarks: sortedBookmarks, bookmarksBySection: bySection };
    }

    const firstHeadingOffset = toc[0].startOffset ?? 0;
    for (const bm of sortedBookmarks) {
      if (bm.charOffset < firstHeadingOffset) {
        leading.push(bm);
        continue;
      }
      // Binary search for the last heading whose startOffset <= bm.charOffset
      let lo = 0;
      let hi = toc.length - 1;
      let sectionIdx = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const offset = toc[mid].startOffset ?? 0;
        if (offset <= bm.charOffset) {
          sectionIdx = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      const list = bySection.get(sectionIdx);
      if (list) {
        list.push(bm);
      } else {
        bySection.set(sectionIdx, [bm]);
      }
    }

    return { leadingBookmarks: leading, bookmarksBySection: bySection };
  }, [toc, sortedBookmarks]);

  const searchResult = useMemo(() => {
    if (!debouncedQuery) return null;
    return searchInDocumentContent(docContent, debouncedQuery, 120);
  }, [docContent, debouncedQuery]);

  const hasOutlineContent = toc.length > 0 || sortedBookmarks.length > 0;
  const hasDocContent = docContent.length > 0;
  const sliderDirty = Math.abs(sliderPct - initialPct) >= 0.1;

  const commitPercentInput = () => {
    setEditingPct(false);
    const cleaned = pctInputText.replace(/%/g, '').trim();
    if (!cleaned) return;
    const parsed = Number.parseFloat(cleaned);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.min(100, Math.max(0, parsed));
    setSliderPct(Math.round(clamped * 10) / 10);
    onJumpToProgressPercent(clamped);
  };

  const renderBookmarkRow = (bm: ReadingNote, wrapperCls: string, sizeCls: string) => {
    const label = bm.content.replace(/[\r\n]+/g, ' ').trim();
    return (
      <div key={`bm-${bm.id}`} className={`py-[1px] ${wrapperCls}`}>
        <button
          type="button"
          onClick={() => onJumpToBookmark(bm)}
          className={`w-full text-left px-2.5 py-2 rounded-xl transition-colors flex items-center gap-2 border border-transparent text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] eink:text-[var(--fei-text-primary)] ${sizeCls}`}
        >
          <Bookmark
            className="w-3.5 h-3.5 shrink-0 text-[var(--fei-text-muted)] eink:text-[var(--fei-text-primary)]"
            strokeWidth={1.9}
          />
          <span className="truncate leading-snug">{label}</span>
        </button>
      </div>
    );
  };

  return (
    <div
      data-outline-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/20 dark:bg-black/45 eink:bg-transparent p-4"
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[400px] max-h-[78vh] flex flex-col bg-[var(--fei-bg-surface)] border-[1.5px] border-[var(--fei-modal-border)] rounded-2xl shadow-xl eink:shadow-none overflow-hidden text-[var(--fei-text-primary)]"
      >
        {/* Header */}
        <div className="px-4 py-2.5 border-b border-[var(--fei-border)] flex items-center justify-between gap-2 shrink-0">
          {searchOpen ? (
            <div className="flex-1 min-w-0 flex items-center gap-2">
              <Search
                className="w-4 h-4 text-[var(--fei-text-muted)] shrink-0"
                strokeWidth={1.85}
              />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    if (searchQuery) {
                      setSearchQuery('');
                      setDebouncedQuery('');
                    } else if (initialSearchOpen) {
                      onClose();
                    } else {
                      setSearchOpen(false);
                    }
                  } else if (e.key === 'Enter' && searchResult && searchResult.hits.length > 0) {
                    onJumpToCharOffset(searchResult.hits[0].charOffset);
                  }
                }}
                placeholder="查找文内关键词…"
                className="flex-1 min-w-0 h-8 bg-transparent text-[13.5px] text-[var(--fei-text-primary)] placeholder:text-[var(--fei-text-muted)] outline-none select-text"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setDebouncedQuery('');
                    searchInputRef.current?.focus();
                  }}
                  aria-label="清空查找词"
                  className="w-7 h-7 inline-flex items-center justify-center rounded-lg text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] transition-colors shrink-0 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  if (initialSearchOpen) {
                    onClose();
                    return;
                  }
                  setSearchOpen(false);
                  setSearchQuery('');
                  setDebouncedQuery('');
                }}
                className="px-2 h-7 rounded-lg text-[12.5px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] transition-colors shrink-0 cursor-pointer"
              >
                取消
              </button>
            </div>
          ) : (
            <>
              <div className="text-[13.5px] font-medium text-[var(--fei-text-primary)] leading-tight">
                文档结构
              </div>

              <div className="flex items-center gap-0.5 shrink-0">
                {hasDocContent && (
                  <button
                    type="button"
                    onClick={() => setSearchOpen(true)}
                    aria-label="文内查找"
                    title="文内查找"
                    className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] transition-colors shrink-0 cursor-pointer"
                  >
                    <Search className="w-[15px] h-[15px]" strokeWidth={1.9} />
                  </button>
                )}

                <button
                  type="button"
                  onClick={onClose}
                  aria-label="关闭文档结构"
                  className="w-8 h-8 -mr-1 inline-flex items-center justify-center rounded-lg text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] transition-colors shrink-0 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </>
          )}
        </div>

        {/* Body: Search Results OR Outline + Bookmarks */}
        <div className="flex-1 overflow-y-auto px-2 py-2">
          {searchOpen && debouncedQuery ? (
            searchResult && searchResult.hits.length > 0 ? (
              <div className="space-y-0.5">
                <div className="px-3 py-1 text-[11.5px] text-[var(--fei-text-muted)] tabular-nums">
                  {searchResult.truncated
                    ? `共找到 ${searchResult.totalCount} 处，显示前 ${searchResult.hits.length} 处`
                    : `共找到 ${searchResult.totalCount} 处`}
                </div>
                {searchResult.hits.map((hit) => (
                  <button
                    key={hit.charOffset}
                    type="button"
                    onClick={() => onJumpToCharOffset(hit.charOffset)}
                    className="w-full text-left px-3 py-2 rounded-xl border border-transparent hover:bg-[var(--fei-bg-hover)] active:bg-[var(--fei-bg-selected)] transition-colors flex items-baseline justify-between gap-2.5 cursor-pointer"
                  >
                    <span className="flex-1 min-w-0 text-[13px] leading-snug text-[var(--fei-text-muted)] break-words line-clamp-2">
                      {hit.before}
                      <span className="font-semibold text-[var(--fei-text-primary)] underline decoration-[var(--fei-text-muted)]/60 underline-offset-2">
                        {hit.match}
                      </span>
                      {hit.after}
                    </span>
                    <span className="text-[11.5px] tabular-nums text-[var(--fei-text-muted)] shrink-0">
                      {formatPctLabel(hit.percent)}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="py-10 px-4 text-center text-[13px] text-[var(--fei-text-muted)]">
                未找到包含“{debouncedQuery}”的内容
              </div>
            )
          ) : searchOpen ? (
            <div className="py-10 px-4 text-center text-[13px] text-[var(--fei-text-muted)]">
              输入关键词即可检索全文，点击结果直接跳转
            </div>
          ) : hasOutlineContent ? (
            <div>
              {leadingBookmarks.map((bm) => renderBookmarkRow(bm, 'pl-0.5', 'text-[14px]'))}
              {toc.map((item, idx) => {
                const isActive = item.id === activeTocId;
                const isH1 = item.level === 1;
                const isH2 = item.level === 2;
                const sizeCls = isH1
                  ? 'text-[14px]'
                  : isH2
                    ? 'text-[13.5px]'
                    : 'text-[13px]';
                const addTopGap = isH1 && (idx > 0 || leadingBookmarks.length > 0);
                const rowWrapperCls = isH1
                  ? addTopGap
                    ? 'mt-2.5 py-[1px]'
                    : 'py-[1px]'
                  : isH2
                    ? 'pl-[22px] py-[1px]'
                    : 'pl-[38px] py-[1px]';
                const buttonPaddingCls = isH1 ? 'px-3 py-2' : 'px-2.5 py-1.5';
                const toneAndWeightCls = isActive
                  ? isH1
                    ? 'bg-[var(--fei-bg-selected)] border-transparent eink:border-[var(--fei-border-strong)] text-[var(--fei-text-primary)] font-semibold'
                    : 'bg-[var(--fei-bg-selected)] border-transparent eink:border-[var(--fei-border-strong)] text-[var(--fei-text-primary)] font-medium'
                  : isH1
                    ? 'border-transparent text-[var(--fei-text-primary)] font-semibold hover:bg-[var(--fei-bg-hover)]'
                    : isH2
                      ? 'border-transparent text-[var(--fei-text-primary)]/75 font-normal hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)]'
                      : 'border-transparent text-[var(--fei-text-muted)] font-normal hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)]';
                const bmWrapperCls = isH1
                  ? 'pl-[22px]'
                  : isH2
                    ? 'pl-[38px]'
                    : 'pl-[50px]';
                const sectionBookmarks = bookmarksBySection.get(idx);

                return (
                  <React.Fragment key={item.id}>
                    <div className={rowWrapperCls}>
                      <button
                        ref={isActive ? activeItemRef : undefined}
                        type="button"
                        onClick={() => onJumpToHeading(item.id)}
                        className={`w-full text-left rounded-xl transition-colors flex items-center gap-2 border ${buttonPaddingCls} ${sizeCls} ${toneAndWeightCls}`}
                      >
                        <span className="truncate leading-snug">{item.text}</span>
                      </button>
                    </div>
                    {isH1 && (
                      <div
                        aria-hidden="true"
                        className="mx-3 mt-0.5 mb-1.5 h-px bg-[var(--fei-text-muted)]/55 dark:bg-[var(--fei-text-muted)]/65 eink:bg-[var(--fei-border-strong)]"
                      />
                    )}
                    {sectionBookmarks &&
                      sectionBookmarks.map((bm) =>
                        renderBookmarkRow(bm, bmWrapperCls, 'text-[13px]')
                      )}
                  </React.Fragment>
                );
              })}
            </div>
          ) : (
            <div className="py-10 px-4 text-center text-[13px] text-[var(--fei-text-muted)]">
              当前文档暂无章节标题或书签
            </div>
          )}
        </div>

        {/* Footer: Quick Progress Jump (works even when TOC is empty) */}
        {hasDocContent && !searchOpen && (
          <div className="px-4 py-2.5 border-t border-[var(--fei-border)] flex items-center gap-3 shrink-0 select-none">
            <input
              type="range"
              min={0}
              max={100}
              step={0.5}
              value={sliderPct}
              onChange={(e) => setSliderPct(Number.parseFloat(e.target.value))}
              onPointerUp={() => {
                if (sliderDirty) {
                  onJumpToProgressPercent(sliderPct);
                }
              }}
              onTouchEnd={() => {
                if (sliderDirty) {
                  onJumpToProgressPercent(sliderPct);
                }
              }}
              onKeyUp={(e) => {
                if (
                  e.key === 'ArrowLeft' ||
                  e.key === 'ArrowRight' ||
                  e.key === 'Home' ||
                  e.key === 'End' ||
                  e.key === 'Enter'
                ) {
                  onJumpToProgressPercent(sliderPct);
                }
              }}
              aria-label="快速跳转阅读进度"
              className="flex-1 min-w-0 h-1.5 accent-[var(--fei-text-primary)] cursor-pointer"
            />

            {editingPct ? (
              <div className="flex items-center gap-0.5 shrink-0">
                <input
                  ref={percentInputRef}
                  type="text"
                  inputMode="decimal"
                  value={pctInputText}
                  onChange={(e) => setPctInputText(e.target.value)}
                  onBlur={commitPercentInput}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      commitPercentInput();
                    } else if (e.key === 'Escape') {
                      setEditingPct(false);
                    }
                  }}
                  aria-label="输入目标进度百分比"
                  className="w-14 h-7 px-1.5 rounded-md bg-[var(--fei-bg-subtle)] border border-[var(--fei-border-strong)] text-right text-[12.5px] font-code tabular-nums text-[var(--fei-text-primary)] outline-none select-text"
                />
                <span className="text-[12px] text-[var(--fei-text-muted)]">%</span>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setPctInputText(String(sliderPct));
                  setEditingPct(true);
                }}
                title="点击输入目标百分比跳转"
                aria-label={`当前进度 ${formatPctLabel(sliderPct)}，点击输入百分比直接跳转`}
                className="min-w-[50px] h-7 px-1.5 rounded-md text-right text-[12.5px] font-code tabular-nums text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] transition-colors shrink-0 cursor-pointer"
              >
                {formatPctLabel(sliderPct)}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
