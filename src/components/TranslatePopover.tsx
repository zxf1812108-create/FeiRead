import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, Copy, Eye, EyeOff, Languages, Loader2, RotateCcw, Settings, X } from 'lucide-react';
import {
  clearStoredTranslateToken,
  hasStoredAsrToken,
  hasStoredTranslateToken,
  saveStoredTranslateToken,
} from '../utils/secureSecret';
import { loadAsrConfig } from '../utils/audioTranscription';
import {
  listAvailableTranslateModels,
  loadDefaultTranslatePrompt,
  loadTranslateConfig,
  saveDefaultTranslatePrompt,
  saveTranslateConfig,
  TRANSLATE_PRESET_ORDER,
  TRANSLATE_PRESETS,
  TranslatePresetId,
  TranslateServiceConfig,
  translateSelectedText,
} from '../utils/textTranslation';
import { isPureLatinQuotedBlock, splitLatinQuoteSegments } from '../utils/quoteTypography';
import {
  collectPopupVisualLines,
  computePopupEdgeClips,
  computePopupPageDownScrollTop,
  computePopupPageUpScrollTop,
} from '../utils/popupLinePagination';

function renderQuoteTypographyText(text: string): React.ReactNode {
  const segments = splitLatinQuoteSegments(text);
  if (!segments) return text;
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

interface TranslatePopoverProps {
  sourceText: string;
  fontSize?: number;
  onClose: () => void;
  renderMarkdown?: (markdown: string) => React.ReactNode;
}

export const TranslatePopover: React.FC<TranslatePopoverProps> = ({
  sourceText,
  fontSize = 16,
  onClose,
  renderMarkdown,
}) => {
  const popupFontSize = Math.max(12, Math.round(fontSize - 2));
  const [config, setConfig] = useState<TranslateServiceConfig>(() => loadTranslateConfig());
  const [showSettings, setShowSettings] = useState(false);
  const [loading, setLoading] = useState(true);
  const [translation, setTranslation] = useState('');
  const [sourceLabel, setSourceLabel] = useState('');
  const [error, setError] = useState('');
  const [needsConfig, setNeedsConfig] = useState(false);
  const [copied, setCopied] = useState(false);
  const [promptCopied, setPromptCopied] = useState(false);
  const [promptDefaultSaved, setPromptDefaultSaved] = useState(false);
  const [confirmClearPrompt, setConfirmClearPrompt] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [hasAutoExpandedOnce, setHasAutoExpandedOnce] = useState(false);
  const [topClipPx, setTopClipPx] = useState(0);
  const [bottomClipPx, setBottomClipPx] = useState(0);
  const [overlayInset, setOverlayInset] = useState(0);

  const [hasOwnToken, setHasOwnToken] = useState(false);
  const [hasAsrToken, setHasAsrToken] = useState(false);
  const [tokenDraft, setTokenDraft] = useState('');
  const [showTokenText, setShowTokenText] = useState(false);
  const [detectedModels, setDetectedModels] = useState<string[]>([]);
  const [detectingModels, setDetectingModels] = useState(false);
  const [detectError, setDetectError] = useState('');

  const abortRef = useRef<AbortController | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const bodyScrollRef = useRef<HTMLDivElement>(null);
  const bodyContentRef = useRef<HTMLDivElement>(null);
  const bottomSpacerRef = useRef<HTMLDivElement>(null);
  const bottomSpacerHeightRef = useRef(0);
  const topClipPxRef = useRef(0);
  const bottomClipPxRef = useRef(0);
  const clipRafRef = useRef<number | null>(null);
  const promptTextareaRef = useRef<HTMLTextAreaElement>(null);
  const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null);
  const isExpandedRef = useRef(isExpanded);
  isExpandedRef.current = isExpanded;
  const showSettingsRef = useRef(showSettings);
  showSettingsRef.current = showSettings;

  const asrPreset = loadAsrConfig().preset;

  const setSpacerHeightSync = useCallback((px: number) => {
    const clamped = Math.max(0, Math.round(px));
    if (bottomSpacerHeightRef.current === clamped) return;
    bottomSpacerHeightRef.current = clamped;
    if (bottomSpacerRef.current) {
      bottomSpacerRef.current.style.height = `${clamped}px`;
    }
  }, []);

  const getNaturalMaxScroll = useCallback((el: HTMLElement): number => {
    const currentSpacer = bottomSpacerHeightRef.current;
    const naturalScrollHeight = Math.max(el.clientHeight, el.scrollHeight - currentSpacer);
    return Math.max(0, naturalScrollHeight - el.clientHeight);
  }, []);

  const resetClipsAndSpacer = useCallback(() => {
    topClipPxRef.current = 0;
    bottomClipPxRef.current = 0;
    setTopClipPx((prev) => (prev === 0 ? prev : 0));
    setBottomClipPx((prev) => (prev === 0 ? prev : 0));
    setSpacerHeightSync(0);
  }, [setSpacerHeightSync]);

  const updatePopupEdgeClips = useCallback(() => {
    const el = bodyScrollRef.current;
    const contentEl = bodyContentRef.current;
    if (!el || !contentEl || showSettingsRef.current) {
      resetClipsAndSpacer();
      return;
    }

    const viewHeight = el.clientHeight;
    if (viewHeight <= 0) return;

    const lines = collectPopupVisualLines(el, contentEl, null);
    const { overflows, topClipPx: nextTop, bottomClipPx: nextBottom } = computePopupEdgeClips(
      el,
      lines
    );

    const naturalScrollHeight = Math.max(el.clientHeight, el.scrollHeight - bottomSpacerHeightRef.current);
    const containerOverflows = naturalScrollHeight > viewHeight + 1;

    // Auto-expand from compact height to match MdictLookupPopup max height once content overflows
    if (!isExpandedRef.current && (overflows || containerOverflows)) {
      isExpandedRef.current = true;
      setHasAutoExpandedOnce(true);
      setIsExpanded(true);
      return;
    }

    if (!overflows) {
      resetClipsAndSpacer();
      return;
    }

    if (bottomSpacerHeightRef.current > 0) {
      const naturalMax = getNaturalMaxScroll(el);
      const needed = Math.max(0, Math.ceil(el.scrollTop - naturalMax));
      if (needed < bottomSpacerHeightRef.current) {
        setSpacerHeightSync(needed);
      }
    }

    topClipPxRef.current = nextTop;
    bottomClipPxRef.current = nextBottom;
    setTopClipPx((prev) => (prev === nextTop ? prev : nextTop));
    setBottomClipPx((prev) => (prev === nextBottom ? prev : nextBottom));
  }, [getNaturalMaxScroll, resetClipsAndSpacer, setSpacerHeightSync]);

  const scheduleEdgeClipUpdate = useCallback(() => {
    if (clipRafRef.current !== null) {
      window.cancelAnimationFrame(clipRafRef.current);
    }
    clipRafRef.current = window.requestAnimationFrame(() => {
      clipRafRef.current = null;
      updatePopupEdgeClips();
    });
  }, [updatePopupEdgeClips]);

  const refreshTokenFlags = useCallback(async () => {
    const [own, asr] = await Promise.all([hasStoredTranslateToken(), hasStoredAsrToken()]);
    setHasOwnToken(own);
    setHasAsrToken(asr);
  }, []);

  const runTranslate = useCallback(
    async (cfgToUse: TranslateServiceConfig) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setLoading(true);
      setError('');
      setNeedsConfig(false);
      setTranslation('');
      isExpandedRef.current = false;
      setIsExpanded(false);
      resetClipsAndSpacer();
      if (bodyScrollRef.current) {
        bodyScrollRef.current.scrollTop = 0;
      }

      const res = await translateSelectedText({
        text: sourceText,
        config: cfgToUse,
        signal: controller.signal,
      });

      if (controller.signal.aborted) return;
      setLoading(false);
      if (res.sourceLabel) {
        setSourceLabel(res.sourceLabel);
      }
      if (res.ok) {
        setTranslation(res.translation);
        if (res.switchedModel && res.model) {
          const updated: TranslateServiceConfig = { ...cfgToUse, model: res.model };
          saveTranslateConfig(updated);
          setConfig(updated);
        }
      } else {
        setError(res.error || '翻译失败');
        setNeedsConfig(Boolean(res.needsConfig));
        if (res.needsConfig) {
          setShowSettings(true);
        }
      }
    },
    [resetClipsAndSpacer, sourceText]
  );

  useEffect(() => {
    void refreshTokenFlags();
    void runTranslate(loadTranslateConfig());
    return () => {
      abortRef.current?.abort();
      if (clipRafRef.current !== null) {
        window.cancelAnimationFrame(clipRafRef.current);
      }
    };
  }, [refreshTokenFlags, runTranslate]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const updateViewport = () => {
      const vv = window.visualViewport;
      const innerH = window.innerHeight;
      const rawOverlayInset = vv ? Math.max(0, Math.round(innerH - (vv.height + vv.offsetTop))) : 0;
      const nextInset = rawOverlayInset >= 80 ? rawOverlayInset : 0;
      setOverlayInset((prev) => (prev === nextInset ? prev : nextInset));
    };
    updateViewport();
    const vv = window.visualViewport;
    vv?.addEventListener('resize', updateViewport);
    vv?.addEventListener('scroll', updateViewport);
    window.addEventListener('resize', updateViewport);
    return () => {
      vv?.removeEventListener('resize', updateViewport);
      vv?.removeEventListener('scroll', updateViewport);
      window.removeEventListener('resize', updateViewport);
    };
  }, []);

  useLayoutEffect(() => {
    if (showSettings) {
      resetClipsAndSpacer();
      return;
    }
    scheduleEdgeClipUpdate();
  }, [loading, translation, error, showSettings, isExpanded, popupFontSize, sourceText, resetClipsAndSpacer, scheduleEdgeClipUpdate]);

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const scrollEl = bodyScrollRef.current;
    const contentEl = bodyContentRef.current;
    if (!scrollEl && !contentEl) return;
    const ro = new ResizeObserver(() => {
      scheduleEdgeClipUpdate();
    });
    if (scrollEl) ro.observe(scrollEl);
    if (contentEl) ro.observe(contentEl);
    return () => ro.disconnect();
  }, [scheduleEdgeClipUpdate]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleSelectPreset = (presetId: TranslatePresetId) => {
    const def = TRANSLATE_PRESETS[presetId];
    setConfig((prev) => ({
      ...prev,
      preset: presetId,
      endpoint:
        presetId === 'custom' && prev.preset === 'custom' ? prev.endpoint : def.endpoint,
      model: def.model,
    }));
    setDetectedModels([]);
    setDetectError('');
  };

  const handleDetectModels = async () => {
    const trimmedToken = tokenDraft.trim();
    if (trimmedToken) {
      await saveStoredTranslateToken(trimmedToken);
      setTokenDraft('');
      setHasOwnToken(true);
    }
    setDetectingModels(true);
    setDetectError('');
    const res = await listAvailableTranslateModels(config);
    setDetectingModels(false);
    if (res.ok && res.models.length > 0) {
      setDetectedModels(res.models.slice(0, 12));
    } else {
      setDetectedModels([]);
      setDetectError(res.error || '未检测到可用文本模型');
    }
  };

  const handleSaveAndTranslate = async () => {
    const trimmedToken = tokenDraft.trim();
    if (trimmedToken) {
      await saveStoredTranslateToken(trimmedToken);
      setTokenDraft('');
      setHasOwnToken(true);
    }
    const nextCfg: TranslateServiceConfig = {
      preset: config.preset,
      endpoint: config.endpoint.trim(),
      model: config.model.trim(),
      prompt: config.prompt.trim() || loadDefaultTranslatePrompt(),
    };
    saveTranslateConfig(nextCfg);
    setConfig(nextCfg);
    setConfirmClearPrompt(false);
    setShowSettings(false);
    void runTranslate(nextCfg);
  };

  const handleClearOwnToken = async () => {
    await clearStoredTranslateToken();
    setHasOwnToken(false);
    setTokenDraft('');
  };

  const handleCopyTranslation = async () => {
    if (!translation) return;
    try {
      await navigator.clipboard.writeText(translation);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleCopyPrompt = async () => {
    if (!config.prompt) return;
    let ok = false;
    try {
      await navigator.clipboard.writeText(config.prompt);
      ok = true;
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = config.prompt;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        ok = false;
      }
    }
    if (ok) {
      setPromptCopied(true);
      window.setTimeout(() => setPromptCopied(false), 1600);
    }
  };

  const handleConfirmClearPrompt = () => {
    setConfig((prev) => ({ ...prev, prompt: '' }));
    setPromptDefaultSaved(false);
    setConfirmClearPrompt(false);
    window.requestAnimationFrame(() => {
      promptTextareaRef.current?.focus();
    });
  };

  const handleDefaultPromptAction = () => {
    setConfirmClearPrompt(false);
    const trimmed = config.prompt.trim();
    if (trimmed) {
      const saved = saveDefaultTranslatePrompt(trimmed);
      setConfig((prev) => ({ ...prev, prompt: saved }));
      setPromptDefaultSaved(true);
      window.setTimeout(() => setPromptDefaultSaved(false), 1600);
    } else {
      setPromptDefaultSaved(false);
      setConfig((prev) => ({ ...prev, prompt: loadDefaultTranslatePrompt() }));
    }
  };

  const handleBodyScroll = useCallback(() => {
    const el = bodyScrollRef.current;
    if (el && bottomSpacerHeightRef.current > 0) {
      const naturalMax = getNaturalMaxScroll(el);
      const neededForCurrentPos = Math.max(0, Math.ceil(el.scrollTop - naturalMax));
      if (neededForCurrentPos < bottomSpacerHeightRef.current) {
        setSpacerHeightSync(neededForCurrentPos);
      }
    }
    scheduleEdgeClipUpdate();
  }, [getNaturalMaxScroll, scheduleEdgeClipUpdate, setSpacerHeightSync]);

  const handleBodyPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    pointerDownPosRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleBodyClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const down = pointerDownPosRef.current;
    pointerDownPosRef.current = null;
    if (showSettings) return;
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 10) {
      return;
    }

    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, textarea, select, label, summary, [role="button"]')) {
      return;
    }

    const scrollEl = bodyScrollRef.current;
    const contentEl = bodyContentRef.current;
    if (!scrollEl || !contentEl) return;

    const sel = window.getSelection();
    if (
      sel &&
      !sel.isCollapsed &&
      sel.toString().length > 0 &&
      sel.anchorNode &&
      scrollEl.contains(sel.anchorNode)
    ) {
      return;
    }

    const rect = scrollEl.getBoundingClientRect();
    if (rect.width <= 0) return;
    const xRatio = (e.clientX - rect.left) / rect.width;

    if (xRatio < 1 / 3) {
      const lines = collectPopupVisualLines(scrollEl, contentEl, null);
      const targetScrollTop = computePopupPageUpScrollTop(
        scrollEl,
        lines,
        topClipPxRef.current,
        popupFontSize
      );
      if (targetScrollTop !== null) {
        const naturalMax = getNaturalMaxScroll(scrollEl);
        const neededSpacer = Math.max(0, Math.ceil(targetScrollTop - naturalMax));
        scrollEl.scrollTop = targetScrollTop;
        setSpacerHeightSync(neededSpacer);
        updatePopupEdgeClips();
      }
    } else if (xRatio >= 2 / 3) {
      const naturalMax = getNaturalMaxScroll(scrollEl);
      const lines = collectPopupVisualLines(scrollEl, contentEl, null);
      const targetScrollTop = computePopupPageDownScrollTop(
        scrollEl,
        lines,
        bottomClipPxRef.current,
        naturalMax,
        popupFontSize
      );
      if (targetScrollTop !== null) {
        const neededSpacer = Math.max(0, Math.ceil(targetScrollTop - naturalMax));
        setSpacerHeightSync(neededSpacer);
        scrollEl.scrollTop = targetScrollTop;
        updatePopupEdgeClips();
      }
    } else {
      e.stopPropagation();
      onClose();
    }
  };

  const activePresetDef = TRANSLATE_PRESETS[config.preset];
  const canAutoReuseAsr =
    hasAsrToken &&
    (config.preset === 'reuse-asr' ||
      (config.preset === 'siliconflow' && asrPreset === 'siliconflow') ||
      (config.preset === 'groq' && asrPreset === 'groq'));

  const modelPlaceholder =
    config.preset === 'reuse-asr'
      ? asrPreset === 'siliconflow'
        ? TRANSLATE_PRESETS.siliconflow.model
        : asrPreset === 'groq'
          ? TRANSLATE_PRESETS.groq.model
          : '输入模型名称'
      : activePresetDef.model || '输入模型名称';

  const trimmedSource = sourceText.trim();
  const sourcePureLatin = isPureLatinQuotedBlock(trimmedSource);
  const translationPureLatin = !renderMarkdown && isPureLatinQuotedBlock(translation);

  const isTallLayout = isExpanded || showSettings;
  const popupContainerStyle: React.CSSProperties | undefined =
    overlayInset > 0 ? { bottom: `${overlayInset + 8}px` } : undefined;

  return (
    <div
      data-translate-popover="true"
      onClick={onClose}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed inset-0 z-50 bg-transparent"
    >
      <div
        style={popupContainerStyle}
        className={`fixed left-3 right-3 flex justify-center pointer-events-none ${
          isTallLayout
            ? 'top-[max(0.75rem,env(safe-area-inset-top))] bottom-[64px] items-end'
            : `bottom-[64px] items-end ${hasAutoExpandedOnce ? '' : 'animate-mdict-up'}`
        }`}
      >
        <div
          ref={cardRef}
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          className={`pointer-events-auto w-full max-w-[720px] flex flex-col bg-[var(--fei-popup-bg)] border-[1.5px] border-[var(--fei-popup-border)] rounded-2xl shadow-[0_12px_32px_-6px_rgba(0,0,0,0.14)] dark:ring-1 dark:ring-white/10 dark:shadow-[0_14px_36px_-4px_rgba(0,0,0,0.75)] eink:shadow-none overflow-hidden text-[var(--fei-text-primary)] ${
            isTallLayout ? 'max-h-full' : 'max-h-[min(40vh,340px)]'
          }`}
        >
          {/* Top Title Bar */}
          <div className="relative px-3.5 py-1.5 bg-[var(--fei-popup-header-bg)] border-b border-[var(--fei-popup-divider)] flex items-center justify-between gap-2 shrink-0 select-none">
            <div className="min-w-0 flex items-center gap-1.5 text-[13px] font-medium text-[var(--fei-text-primary)]">
              <Languages
                className="w-4 h-4 text-[var(--fei-text-muted)] shrink-0"
                strokeWidth={1.75}
              />
              <span>译文</span>
              {sourceLabel && (
                <span className="text-[11.5px] font-normal text-[var(--fei-text-muted)] truncate">
                  · {sourceLabel}
                </span>
              )}
            </div>
            <div className="flex items-center gap-0.5 shrink-0">
              {translation && !showSettings && (
                <button
                  type="button"
                  onClick={handleCopyTranslation}
                  title="复制译文"
                  className="h-7 px-2 inline-flex items-center gap-1 rounded-lg text-[12px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] transition-colors cursor-pointer"
                >
                  {copied ? (
                    <Check className="w-3.5 h-3.5" strokeWidth={2} />
                  ) : (
                    <Copy className="w-3.5 h-3.5" strokeWidth={1.8} />
                  )}
                  <span>{copied ? '已复制' : '复制'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowSettings((prev) => !prev)}
                title="翻译设置"
                className={`w-7 h-7 inline-flex items-center justify-center rounded-lg transition-colors cursor-pointer ${
                  showSettings
                    ? 'bg-[var(--fei-bg-selected)] text-[var(--fei-text-primary)]'
                    : 'text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)]'
                }`}
              >
                <Settings className="w-3.5 h-3.5" strokeWidth={1.85} />
              </button>
              <button
                type="button"
                onClick={onClose}
                title="关闭"
                className="w-7 h-7 -mr-1 shrink-0 inline-flex items-center justify-center rounded-lg text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" strokeWidth={1.9} />
              </button>
            </div>
          </div>

          {/* Body with solid edge masks to hide partially clipped lines */}
          <div className="relative flex-auto min-h-0 flex flex-col overflow-hidden">
            <div
              ref={bodyScrollRef}
              onPointerDown={handleBodyPointerDown}
              onClick={handleBodyClick}
              onScroll={handleBodyScroll}
              className="flex-auto min-h-0 overflow-y-auto overscroll-contain px-3.5 py-2.5 bg-[var(--fei-popup-bg)] cursor-pointer"
            >
              <div ref={bodyContentRef} className="space-y-3">
          {showSettings ? (
            <div className="space-y-3 text-[13px]">
              <div className="space-y-1.5">
                <div className="text-[12px] text-[var(--fei-text-muted)]">翻译接口</div>
                <div className="flex flex-wrap gap-1.5">
                  {TRANSLATE_PRESET_ORDER.map((pid) => {
                    const p = TRANSLATE_PRESETS[pid];
                    const active = config.preset === pid;
                    return (
                      <button
                        key={pid}
                        type="button"
                        onClick={() => handleSelectPreset(pid)}
                        className={`h-7 px-2.5 rounded-lg text-[12px] border transition-colors cursor-pointer ${
                          active
                            ? 'bg-[var(--fei-bg-selected)] border-[var(--fei-text-primary)] text-[var(--fei-text-primary)] font-medium'
                            : 'bg-transparent border-[var(--fei-border)] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)]'
                        }`}
                      >
                        {p.shortLabel}
                      </button>
                    );
                  })}
                </div>
                <div className="text-[11.5px] text-[var(--fei-text-muted)] leading-snug">
                  {activePresetDef.hint}
                  {config.preset === 'reuse-asr' && (
                    <span>
                      （当前导入预设：
                      {asrPreset === 'siliconflow'
                        ? '硅基流动'
                        : asrPreset === 'groq'
                          ? 'Groq'
                          : '自定义'}
                      {hasAsrToken ? '，已检测到 Key' : '，未检测到 Key'}）
                    </span>
                  )}
                </div>
              </div>

              {config.preset === 'custom' && (
                <div className="space-y-1">
                  <label className="block text-[12px] text-[var(--fei-text-muted)]">
                    接口地址（OpenAI 兼容）
                  </label>
                  <input
                    type="text"
                    value={config.endpoint}
                    onChange={(e) => setConfig((prev) => ({ ...prev, endpoint: e.target.value }))}
                    placeholder="https://.../v1/chat/completions"
                    className="w-full h-9 px-2.5 rounded-lg bg-[var(--fei-bg)] border border-[var(--fei-border)] text-[12.5px] text-[var(--fei-text-primary)] focus:outline-none focus:border-[var(--fei-text-primary)]"
                  />
                </div>
              )}

              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[12px] text-[var(--fei-text-muted)]">模型名称</label>
                  <button
                    type="button"
                    disabled={detectingModels}
                    onClick={() => void handleDetectModels()}
                    className="text-[11.5px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] disabled:opacity-50 cursor-pointer"
                  >
                    {detectingModels ? '检测中…' : '检测可用模型'}
                  </button>
                </div>
                <input
                  type="text"
                  value={config.model}
                  onChange={(e) => setConfig((prev) => ({ ...prev, model: e.target.value }))}
                  placeholder={modelPlaceholder}
                  className="w-full h-9 px-2.5 rounded-lg bg-[var(--fei-bg)] border border-[var(--fei-border)] text-[12.5px] text-[var(--fei-text-primary)] focus:outline-none focus:border-[var(--fei-text-primary)]"
                />
                {detectError && (
                  <div className="text-[11.5px] text-[var(--fei-text-muted)]">{detectError}</div>
                )}
                {detectedModels.length === 0 && config.preset === 'gemini' && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {['gemini-2.5-flash', 'gemini-2.5-flash-lite'].map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setConfig((prev) => ({ ...prev, model: m }))}
                        className={`px-2 py-0.5 rounded-md text-[11px] border transition-colors cursor-pointer ${
                          config.model === m
                            ? 'bg-[var(--fei-bg-selected)] border-[var(--fei-text-primary)] text-[var(--fei-text-primary)]'
                            : 'border-[var(--fei-border)] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)]'
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                )}
                {detectedModels.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {detectedModels.map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setConfig((prev) => ({ ...prev, model: m }))}
                        className={`px-2 py-0.5 rounded-md text-[11px] border transition-colors cursor-pointer ${
                          config.model === m
                            ? 'bg-[var(--fei-bg-selected)] border-[var(--fei-text-primary)] text-[var(--fei-text-primary)]'
                            : 'border-[var(--fei-border)] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)]'
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[12px] text-[var(--fei-text-muted)]">
                    API Key（可选，留空自动复用）
                  </label>
                  {hasOwnToken ? (
                    <button
                      type="button"
                      onClick={() => void handleClearOwnToken()}
                      className="text-[11.5px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] underline cursor-pointer"
                    >
                      清除单独保存的 Key
                    </button>
                  ) : canAutoReuseAsr ? (
                    <span className="text-[11.5px] text-[var(--fei-text-muted)]">
                      将复用导入 Key
                    </span>
                  ) : null}
                </div>
                <div className="relative flex items-center">
                  <input
                    type={showTokenText ? 'text' : 'password'}
                    value={tokenDraft}
                    onChange={(e) => setTokenDraft(e.target.value)}
                    placeholder={
                      hasOwnToken
                        ? '已单独保存，留空保持不变'
                        : canAutoReuseAsr
                          ? '留空即自动复用「导入」中的 Key'
                          : '粘贴 API Key'
                    }
                    className="w-full h-9 pl-2.5 pr-9 rounded-lg bg-[var(--fei-bg)] border border-[var(--fei-border)] text-[12.5px] text-[var(--fei-text-primary)] focus:outline-none focus:border-[var(--fei-text-primary)]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowTokenText((v) => !v)}
                    className="absolute right-1.5 w-7 h-7 inline-flex items-center justify-center rounded text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] cursor-pointer"
                    aria-label={showTokenText ? '隐藏 Key' : '显示 Key'}
                  >
                    {showTokenText ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[12px] text-[var(--fei-text-muted)] shrink-0">翻译提示词</label>
                  {confirmClearPrompt ? (
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-[11.5px] text-[var(--fei-text-muted)]">确认清空？</span>
                      <button
                        type="button"
                        onClick={() => setConfirmClearPrompt(false)}
                        className="text-[11.5px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] cursor-pointer"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        onClick={handleConfirmClearPrompt}
                        className="text-[11.5px] font-medium text-[var(--fei-text-primary)] underline underline-offset-2 hover:opacity-80 cursor-pointer"
                      >
                        确认清空
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2.5 shrink-0">
                      <button
                        type="button"
                        disabled={!config.prompt}
                        onClick={() => void handleCopyPrompt()}
                        className="text-[11.5px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                      >
                        {promptCopied ? '已复制' : '复制'}
                      </button>
                      <button
                        type="button"
                        disabled={!config.prompt}
                        onClick={() => setConfirmClearPrompt(true)}
                        className="text-[11.5px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                      >
                        清空
                      </button>
                      <button
                        type="button"
                        onClick={handleDefaultPromptAction}
                        className="text-[11.5px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] cursor-pointer"
                      >
                        {config.prompt.trim()
                          ? promptDefaultSaved
                            ? '已设为默认'
                            : '设为默认'
                          : '恢复默认'}
                      </button>
                    </div>
                  )}
                </div>
                <textarea
                  ref={promptTextareaRef}
                  rows={2}
                  value={config.prompt}
                  onChange={(e) => {
                    if (confirmClearPrompt) setConfirmClearPrompt(false);
                    if (promptDefaultSaved) setPromptDefaultSaved(false);
                    setConfig((prev) => ({ ...prev, prompt: e.target.value }));
                  }}
                  className="w-full p-2.5 rounded-lg bg-[var(--fei-bg)] border border-[var(--fei-border)] text-[12.5px] leading-relaxed text-[var(--fei-text-primary)] resize-none focus:outline-none focus:border-[var(--fei-text-primary)]"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setConfirmClearPrompt(false);
                    setShowSettings(false);
                  }}
                  className="h-8 px-3 rounded-lg text-[12.5px] text-[var(--fei-text-muted)] hover:bg-[var(--fei-bg-hover)] cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveAndTranslate()}
                  className="h-8 px-3.5 rounded-lg bg-[var(--fei-text-primary)] text-[var(--fei-bg)] text-[12.5px] font-medium hover:opacity-90 transition-opacity cursor-pointer"
                >
                  保存并翻译
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Full quoted source text */}
              <div
                className={`text-[12.5px] leading-snug text-[var(--fei-text-muted)] whitespace-pre-wrap break-words border-l-2 border-[var(--fei-border)] pl-2.5 ${sourcePureLatin ? 'font-latin-punct' : ''}`}
              >
                {sourcePureLatin ? trimmedSource : renderQuoteTypographyText(trimmedSource)}
              </div>

              {loading ? (
                <div className="py-5 flex items-center justify-center gap-2 text-[13.5px] text-[var(--fei-text-muted)]">
                  <Loader2 className="w-4 h-4 animate-spin" strokeWidth={1.9} />
                  <span>翻译中…</span>
                </div>
              ) : error ? (
                <div className="py-2 space-y-2.5">
                  <div className="text-[13px] leading-relaxed text-[var(--fei-text-primary)]">
                    {error}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowSettings(true)}
                      className="h-8 px-3 rounded-lg border border-[var(--fei-popup-border)] text-[12.5px] text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] cursor-pointer"
                    >
                      {needsConfig ? '配置接口 / Key' : '调整设置'}
                    </button>
                    {!needsConfig && (
                      <button
                        type="button"
                        onClick={() => void runTranslate(config)}
                        className="h-8 px-3 rounded-lg inline-flex items-center gap-1 text-[12.5px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.85} />
                        <span>重试</span>
                      </button>
                    )}
                  </div>
                </div>
              ) : renderMarkdown ? (
                <div
                  style={{ fontSize: `${popupFontSize}px` }}
                  className="font-doc-body leading-[1.6] text-[var(--fei-text-primary)] break-words select-text"
                >
                  {renderMarkdown(translation)}
                </div>
              ) : (
                <div
                  style={{ fontSize: `${popupFontSize}px` }}
                  className={`font-doc-body leading-[1.6] text-[var(--fei-text-primary)] whitespace-pre-wrap break-words select-text ${translationPureLatin ? 'font-latin-punct' : ''}`}
                >
                  {translationPureLatin ? translation : renderQuoteTypographyText(translation)}
                </div>
              )}
            </>
          )}
              </div>

              <div ref={bottomSpacerRef} aria-hidden="true" style={{ height: '0px' }} />
            </div>

            {!showSettings && topClipPx > 0 && (
              <div
                aria-hidden="true"
                style={{ height: `${topClipPx}px` }}
                className="pointer-events-none absolute left-0 right-1.5 top-0 bg-[var(--fei-popup-bg)] z-10"
              />
            )}

            {!showSettings && bottomClipPx > 0 && (
              <div
                aria-hidden="true"
                style={{ height: `${bottomClipPx}px` }}
                className="pointer-events-none absolute left-0 right-1.5 bottom-0 bg-[var(--fei-popup-bg)] z-10"
              />
            )}
          </div>

          {/* Subtle bottom handle bar when in compact height */}
          {!isTallLayout && (
            <div className="flex justify-center pt-0.5 pb-1.5 bg-[var(--fei-popup-bg)] shrink-0">
              <span className="w-7 h-[3px] rounded-full bg-[var(--fei-popup-handle)]" />
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
