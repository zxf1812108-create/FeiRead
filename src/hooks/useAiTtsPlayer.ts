import { useCallback, useEffect, useRef, useState } from 'react';
import {
  buildTtsSegmentsFromRange,
  cleanTextForTts,
  detectTextLang,
  isSystemSpeechSupported,
  synthesizeTtsClip,
  TTS_RATE_OPTIONS,
  TtsConfig,
  TtsSegment,
} from '../utils/ttsService';

export type AiTtsStatus = 'idle' | 'loading' | 'playing' | 'paused';
export type AiTtsMode = 'selection' | 'page' | null;

interface UseAiTtsPlayerOptions {
  config: TtsConfig;
  onRateChange?: (nextRate: number) => void;
  onBeforeStart?: () => void;
  onEnsureCharOffsetVisible?: (charOffset: number) => void;
  onNotify?: (message: string) => void;
}

export interface AiTtsPlayerState {
  status: AiTtsStatus;
  mode: AiTtsMode;
  isActive: boolean;
  currentIndex: number;
  totalSegments: number;
  activeRate: number;
  usingSystemFallback: boolean;
  activeRange: { start: number; end: number } | null;
  pausedRange: { start: number; end: number } | null;
  startFromText: (text: string) => void;
  startFromDoc: (rawContent: string, startOffset: number) => void;
  togglePlayPause: () => void;
  stepSegment: (delta: -1 | 1) => void;
  cycleRate: () => void;
  stop: () => void;
  playSample: (overrideCfg: TtsConfig, sampleText?: string) => Promise<void>;
}

const DEFAULT_ZH_SAMPLE = '你好，这是飞读 AI 朗读试听效果。长文连读会自动按句切分并提前缓冲。';
const DEFAULT_EN_SAMPLE = 'Hello, this is a voice preview for FeiRead. Smooth pacing makes long reading sessions effortless.';

export function useAiTtsPlayer({
  config,
  onRateChange,
  onBeforeStart,
  onEnsureCharOffsetVisible,
  onNotify,
}: UseAiTtsPlayerOptions): AiTtsPlayerState {
  const [status, setStatus] = useState<AiTtsStatus>('idle');
  const [mode, setMode] = useState<AiTtsMode>(null);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [totalSegments, setTotalSegments] = useState(0);
  const [activeRate, setActiveRate] = useState(config.rate);
  const [usingSystemFallback, setUsingSystemFallback] = useState(false);

  const configRef = useRef(config);
  configRef.current = config;

  const onRateChangeRef = useRef(onRateChange);
  onRateChangeRef.current = onRateChange;

  const onBeforeStartRef = useRef(onBeforeStart);
  onBeforeStartRef.current = onBeforeStart;

  const onEnsureCharOffsetVisibleRef = useRef(onEnsureCharOffsetVisible);
  onEnsureCharOffsetVisibleRef.current = onEnsureCharOffsetVisible;

  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;

  const sessionIdRef = useRef(0);
  const segmentsRef = useRef<TtsSegment[]>([]);
  const currentIndexRef = useRef(0);
  const modeRef = useRef<AiTtsMode>(null);
  const statusRef = useRef<AiTtsStatus>('idle');
  const activeRateRef = useRef(config.rate);
  const usingSystemRef = useRef(false);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const currentObjectUrlRef = useRef<string | null>(null);
  const activeAbortRef = useRef<AbortController | null>(null);
  const prefetchAbortRef = useRef<AbortController | null>(null);
  const prefetchedIndexRef = useRef<number>(-1);
  const prefetchedBufferRef = useRef<ArrayBuffer | null>(null);
  const systemUtteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const pausedAtRef = useRef<number>(0);
  const loadingDelayTimerRef = useRef<number | null>(null);

  const clearLoadingDelayTimer = useCallback(() => {
    if (loadingDelayTimerRef.current !== null) {
      window.clearTimeout(loadingDelayTimerRef.current);
      loadingDelayTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    setActiveRate(config.rate);
    activeRateRef.current = config.rate;
  }, [config.rate]);

  const setStatusSynced = useCallback((next: AiTtsStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const revokeObjectUrl = useCallback(() => {
    if (currentObjectUrlRef.current) {
      URL.revokeObjectURL(currentObjectUrlRef.current);
      currentObjectUrlRef.current = null;
    }
  }, []);

  const cleanupPlaybackOnly = useCallback(() => {
    clearLoadingDelayTimer();
    if (activeAbortRef.current) {
      activeAbortRef.current.abort();
      activeAbortRef.current = null;
    }
    if (audioElRef.current) {
      audioElRef.current.onended = null;
      audioElRef.current.onerror = null;
      try {
        audioElRef.current.pause();
        audioElRef.current.removeAttribute('src');
        audioElRef.current.load();
      } catch {
        // ignore audio reset error
      }
    }
    revokeObjectUrl();
    if (isSystemSpeechSupported()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    systemUtteranceRef.current = null;
  }, [clearLoadingDelayTimer, revokeObjectUrl]);

  const stop = useCallback(() => {
    sessionIdRef.current += 1;
    if (prefetchAbortRef.current) {
      prefetchAbortRef.current.abort();
      prefetchAbortRef.current = null;
    }
    prefetchedIndexRef.current = -1;
    prefetchedBufferRef.current = null;
    cleanupPlaybackOnly();
    segmentsRef.current = [];
    currentIndexRef.current = 0;
    modeRef.current = null;
    usingSystemRef.current = false;
    pausedAtRef.current = 0;
    setUsingSystemFallback(false);
    setCurrentIndex(0);
    setTotalSegments(0);
    setMode(null);
    setStatusSynced('idle');
  }, [cleanupPlaybackOnly, setStatusSynced]);

  useEffect(() => {
    return () => {
      stop();
    };
  }, [stop]);

  const getOrCreateAudioEl = useCallback(() => {
    if (!audioElRef.current) {
      audioElRef.current = new Audio();
      audioElRef.current.preload = 'auto';
    }
    return audioElRef.current;
  }, []);

  const prefetchNextSegment = useCallback(
    (nextIdx: number, sessionId: number, activeCfg: TtsConfig) => {
      if (activeCfg.engine === 'system' || usingSystemRef.current) return;
      const list = segmentsRef.current;
      if (nextIdx < 0 || nextIdx >= list.length) return;
      if (prefetchedIndexRef.current === nextIdx && prefetchedBufferRef.current) return;

      if (prefetchAbortRef.current) {
        prefetchAbortRef.current.abort();
        prefetchAbortRef.current = null;
      }
      const abort = new AbortController();
      prefetchAbortRef.current = abort;
      const seg = list[nextIdx];
      void synthesizeTtsClip({
        text: seg.text,
        lang: seg.lang,
        config: activeCfg,
        rateOverride: activeRateRef.current,
        signal: abort.signal,
      }).then((res) => {
        if (sessionIdRef.current !== sessionId || abort.signal.aborted) return;
        if (res.ok) {
          prefetchedIndexRef.current = nextIdx;
          prefetchedBufferRef.current = res.audioBuffer;
        }
      });
    },
    []
  );

  const playSegmentAtRef = useRef<
    (idx: number, sessionId: number, cfgOverride?: TtsConfig) => Promise<void>
  >(async () => {});

  const playWithSystemSpeech = useCallback(
    (seg: TtsSegment, idx: number, sessionId: number): boolean => {
      if (!isSystemSpeechSupported()) {
        onNotifyRef.current?.('当前设备不支持系统离线语音。');
        return false;
      }
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(seg.text);
        utter.lang = seg.lang === 'zh' ? 'zh-CN' : 'en-US';
        utter.rate = Math.min(2.0, Math.max(0.5, activeRateRef.current));
        utter.onstart = () => {
          if (sessionIdRef.current !== sessionId) return;
          setStatusSynced('playing');
        };
        utter.onend = () => {
          if (sessionIdRef.current !== sessionId) return;
          systemUtteranceRef.current = null;
          const nextIdx = idx + 1;
          if (nextIdx < segmentsRef.current.length) {
            void playSegmentAtRef.current(nextIdx, sessionId);
          } else {
            stop();
          }
        };
        utter.onerror = (ev) => {
          if (sessionIdRef.current !== sessionId) return;
          if (ev.error === 'interrupted' || ev.error === 'canceled') return;
          onNotifyRef.current?.('系统离线语音播放失败。');
          stop();
        };
        systemUtteranceRef.current = utter;
        setStatusSynced('playing');
        window.speechSynthesis.speak(utter);
        return true;
      } catch {
        onNotifyRef.current?.('系统离线语音启动失败。');
        return false;
      }
    },
    [setStatusSynced, stop]
  );

  const playSegmentAt = useCallback(
    async (idx: number, sessionId: number, cfgOverride?: TtsConfig) => {
      const list = segmentsRef.current;
      if (idx < 0 || idx >= list.length) {
        stop();
        return;
      }
      const seg = list[idx];
      const activeCfg = cfgOverride ?? configRef.current;
      const wasPlaying = statusRef.current === 'playing';
      const hasPrefetch = prefetchedIndexRef.current === idx && Boolean(prefetchedBufferRef.current);
      cleanupPlaybackOnly();

      currentIndexRef.current = idx;
      setCurrentIndex(idx);
      if (activeCfg.engine === 'system' || usingSystemRef.current) {
        if (!wasPlaying) setStatusSynced('loading');
      } else if (hasPrefetch) {
        // Keep current playing state seamlessly with zero "缓冲中" flicker on prefetched clips
        if (!wasPlaying) setStatusSynced('playing');
      } else if (wasPlaying) {
        // Delay loading indicator during mid-session transitions so fast network/cache hits don't flash
        loadingDelayTimerRef.current = window.setTimeout(() => {
          loadingDelayTimerRef.current = null;
          if (sessionIdRef.current === sessionId && statusRef.current !== 'paused' && statusRef.current !== 'idle') {
            setStatusSynced('loading');
          }
        }, 280);
      } else {
        setStatusSynced('loading');
      }

      if (modeRef.current === 'page' && activeCfg.autoTurnPage && seg.startOffset >= 0) {
        onEnsureCharOffsetVisibleRef.current?.(seg.startOffset);
      }

      if (activeCfg.engine === 'system' || usingSystemRef.current) {
        usingSystemRef.current = true;
        setUsingSystemFallback(true);
        const ok = playWithSystemSpeech(seg, idx, sessionId);
        if (!ok && sessionIdRef.current === sessionId) stop();
        return;
      }

      let audioBuffer: ArrayBuffer | null = null;
      if (hasPrefetch) {
        audioBuffer = prefetchedBufferRef.current;
        prefetchedIndexRef.current = -1;
        prefetchedBufferRef.current = null;
      } else {
        const abort = new AbortController();
        activeAbortRef.current = abort;
        const synthRes = await synthesizeTtsClip({
          text: seg.text,
          lang: seg.lang,
          config: activeCfg,
          rateOverride: activeRateRef.current,
          signal: abort.signal,
        });
        if (sessionIdRef.current !== sessionId || abort.signal.aborted) return;
        activeAbortRef.current = null;

        if (!synthRes.ok) {
          if (activeCfg.fallbackToSystem && isSystemSpeechSupported()) {
            onNotifyRef.current?.(`${synthRes.error} 已自动改用系统语音。`);
            usingSystemRef.current = true;
            setUsingSystemFallback(true);
            const ok = playWithSystemSpeech(seg, idx, sessionId);
            if (!ok) stop();
            return;
          }
          onNotifyRef.current?.(synthRes.error);
          stop();
          return;
        }
        audioBuffer = synthRes.audioBuffer;
      }

      if (sessionIdRef.current !== sessionId || !audioBuffer) return;

      const blob = new Blob([audioBuffer], { type: 'audio/mpeg' });
      const url = URL.createObjectURL(blob);
      currentObjectUrlRef.current = url;

      const audio = getOrCreateAudioEl();
      audio.src = url;
      // Cloud engines already synthesize at target speed; keep playbackRate=1.0 unless user cycled mid-clip
      audio.playbackRate = 1.0;

      audio.onended = () => {
        if (sessionIdRef.current !== sessionId) return;
        const nextIdx = idx + 1;
        if (nextIdx < segmentsRef.current.length) {
          void playSegmentAtRef.current(nextIdx, sessionId);
        } else {
          stop();
        }
      };

      audio.onerror = () => {
        if (sessionIdRef.current !== sessionId) return;
        onNotifyRef.current?.('朗读音频解码失败。');
        stop();
      };

      try {
        await audio.play();
        if (sessionIdRef.current !== sessionId) return;
        clearLoadingDelayTimer();
        setStatusSynced('playing');
        // Prefetch the next sentence immediately for gapless reading
        if (idx + 1 < segmentsRef.current.length) {
          prefetchNextSegment(idx + 1, sessionId, activeCfg);
        }
      } catch (err) {
        if (sessionIdRef.current !== sessionId) return;
        const msg = err instanceof Error ? err.message : '音频播放失败';
        onNotifyRef.current?.(`无法播放语音：${msg}`);
        stop();
      }
    },
    [
      cleanupPlaybackOnly,
      clearLoadingDelayTimer,
      getOrCreateAudioEl,
      playWithSystemSpeech,
      prefetchNextSegment,
      setStatusSynced,
      stop,
    ]
  );

  playSegmentAtRef.current = playSegmentAt;

  const startSegments = useCallback(
    (segments: TtsSegment[], nextMode: AiTtsMode, cfgOverride?: TtsConfig) => {
      if (segments.length === 0) {
        onNotifyRef.current?.('当前位置没有可朗读的文字。');
        return;
      }
      onBeforeStartRef.current?.();
      sessionIdRef.current += 1;
      const sessionId = sessionIdRef.current;

      if (prefetchAbortRef.current) {
        prefetchAbortRef.current.abort();
        prefetchAbortRef.current = null;
      }
      prefetchedIndexRef.current = -1;
      prefetchedBufferRef.current = null;
      usingSystemRef.current = false;
      setUsingSystemFallback(false);

      const useCfg = cfgOverride ?? configRef.current;
      activeRateRef.current = useCfg.rate;
      setActiveRate(useCfg.rate);
      segmentsRef.current = segments;
      currentIndexRef.current = 0;
      modeRef.current = nextMode;
      setTotalSegments(segments.length);
      setCurrentIndex(0);
      setMode(nextMode);
      void playSegmentAt(0, sessionId, useCfg);
    },
    [playSegmentAt]
  );

  const startFromText = useCallback(
    (rawText: string) => {
      const cleaned = cleanTextForTts(rawText);
      if (!cleaned) {
        onNotifyRef.current?.('选中的内容不包含可朗读文字。');
        return;
      }
      const segs = buildTtsSegmentsFromRange(cleaned, 0, cleaned.length);
      if (segs.length === 0) {
        segs.push({
          text: cleaned.slice(0, 320),
          startOffset: -1,
          endOffset: -1,
          lang: detectTextLang(cleaned),
        });
      } else {
        for (const s of segs) {
          s.startOffset = -1;
          s.endOffset = -1;
        }
      }
      startSegments(segs, 'selection');
    },
    [startSegments]
  );

  const startFromDoc = useCallback(
    (rawContent: string, startOffset: number) => {
      if (!rawContent || !rawContent.trim()) {
        onNotifyRef.current?.('当前文档为空。');
        return;
      }
      const segs = buildTtsSegmentsFromRange(rawContent, Math.max(0, startOffset));
      startSegments(segs, 'page');
    },
    [startSegments]
  );

  const togglePlayPause = useCallback(() => {
    const curStatus = statusRef.current;
    if (curStatus === 'idle') return;
    if (curStatus === 'loading') {
      stop();
      return;
    }

    // Selection playback does not keep a resume breakpoint after collapsing the toolbar
    if (curStatus === 'playing' && modeRef.current === 'selection') {
      stop();
      return;
    }

    if (usingSystemRef.current && isSystemSpeechSupported()) {
      if (curStatus === 'playing') {
        try {
          pausedAtRef.current = Date.now();
          window.speechSynthesis.pause();
          setStatusSynced('paused');
        } catch {
          stop();
        }
      } else if (curStatus === 'paused') {
        const pausedMs = pausedAtRef.current > 0 ? Date.now() - pausedAtRef.current : 0;
        pausedAtRef.current = 0;
        if (pausedMs >= 5000) {
          void playSegmentAt(currentIndexRef.current, sessionIdRef.current);
          return;
        }
        try {
          window.speechSynthesis.resume();
          setStatusSynced('playing');
        } catch {
          void playSegmentAt(currentIndexRef.current, sessionIdRef.current);
        }
      }
      return;
    }

    const audio = audioElRef.current;
    if (!audio) return;
    if (curStatus === 'playing') {
      pausedAtRef.current = Date.now();
      audio.pause();
      setStatusSynced('paused');
    } else if (curStatus === 'paused') {
      pausedAtRef.current = 0;
      void audio
        .play()
        .then(() => {
          setStatusSynced('playing');
        })
        .catch(() => {
          void playSegmentAt(currentIndexRef.current, sessionIdRef.current);
        });
    }
  }, [playSegmentAt, setStatusSynced, stop]);

  const stepSegment = useCallback(
    (delta: -1 | 1) => {
      if (statusRef.current === 'idle' || segmentsRef.current.length === 0) return;
      const target = currentIndexRef.current + delta;
      if (target < 0) {
        void playSegmentAt(0, sessionIdRef.current);
        return;
      }
      if (target >= segmentsRef.current.length) {
        stop();
        return;
      }
      void playSegmentAt(target, sessionIdRef.current);
    },
    [playSegmentAt, stop]
  );

  const cycleRate = useCallback(() => {
    const cur = activeRateRef.current;
    const idx = TTS_RATE_OPTIONS.findIndex((r) => Math.abs(r - cur) < 0.05);
    const nextRate = TTS_RATE_OPTIONS[(idx + 1) % TTS_RATE_OPTIONS.length];
    activeRateRef.current = nextRate;
    setActiveRate(nextRate);
    onRateChangeRef.current?.(nextRate);

    // Clear prefetch since cached speed changed
    if (prefetchAbortRef.current) {
      prefetchAbortRef.current.abort();
      prefetchAbortRef.current = null;
    }
    prefetchedIndexRef.current = -1;
    prefetchedBufferRef.current = null;

    if (statusRef.current === 'playing' || statusRef.current === 'paused') {
      if (usingSystemRef.current && isSystemSpeechSupported()) {
        void playSegmentAt(currentIndexRef.current, sessionIdRef.current);
      } else if (audioElRef.current) {
        // Apply immediate speed change without re-synthesizing current clip
        const ratio = nextRate / (configRef.current.rate || 1.0);
        audioElRef.current.playbackRate = Math.min(2.0, Math.max(0.5, ratio));
      }
    }
  }, [playSegmentAt]);

  const playSample = useCallback(
    async (overrideCfg: TtsConfig, sampleText?: string) => {
      const text = sampleText || (overrideCfg.engine === 'siliconflow' ? DEFAULT_ZH_SAMPLE : DEFAULT_ZH_SAMPLE);
      const segments: TtsSegment[] =
        overrideCfg.engine === 'azure'
          ? [
              { text, startOffset: -1, endOffset: -1, lang: 'zh' },
              { text: DEFAULT_EN_SAMPLE, startOffset: -1, endOffset: -1, lang: 'en' },
            ]
          : [{ text, startOffset: -1, endOffset: -1, lang: detectTextLang(text) }];
      startSegments(segments, 'selection', overrideCfg);
    },
    [startSegments]
  );

  const currentPageSeg =
    mode === 'page' && status !== 'idle' ? segmentsRef.current[currentIndex] : undefined;
  const currentSegRange =
    currentPageSeg &&
    currentPageSeg.startOffset >= 0 &&
    currentPageSeg.endOffset > currentPageSeg.startOffset
      ? { start: currentPageSeg.startOffset, end: currentPageSeg.endOffset }
      : null;
  const activeRange =
    status === 'playing' || status === 'loading' ? currentSegRange : null;
  const pausedRange = status === 'paused' ? currentSegRange : null;

  return {
    status,
    mode,
    isActive: status !== 'idle',
    currentIndex,
    totalSegments,
    activeRate,
    usingSystemFallback,
    activeRange,
    pausedRange,
    startFromText,
    startFromDoc,
    togglePlayPause,
    stepSegment,
    cycleRate,
    stop,
    playSample,
  };
}
