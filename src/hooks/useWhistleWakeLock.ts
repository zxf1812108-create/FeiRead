import { useCallback, useEffect, useRef, useState } from 'react';
import { WhistleSensitivity } from '../types';
import { loadReaderSettings, saveReaderSettings } from '../utils/storage';
import { formatMicErrorMessage, WhistleDetector } from '../utils/whistleDetector';

interface UseWhistleWakeLockOptions {
  active: boolean;
  onTurnPageDown: () => void;
  onActivity?: () => void;
  onToast: (msg: string, durationMs?: number) => void;
}

/**
 * Manages whistle-to-turn-page detection.
 * Screen wake lock and inactivity timeout are owned centrally by useReaderWakeLock
 * so reading wake lock and whistle mode share one exact timeout clock.
 */
export function useWhistleWakeLock({
  active,
  onTurnPageDown,
  onActivity,
  onToast,
}: UseWhistleWakeLockOptions) {
  const [whistleSensitivity, setWhistleSensitivity] = useState<WhistleSensitivity>(() => {
    const raw = loadReaderSettings().whistleSensitivity;
    return raw === 'low' || raw === 'high' ? raw : 'medium';
  });
  const [whistleEnabled, setWhistleEnabled] = useState(false);
  const [whistleStarting, setWhistleStarting] = useState(false);

  const detectorRef = useRef<WhistleDetector | null>(null);

  const onTurnPageDownRef = useRef(onTurnPageDown);
  onTurnPageDownRef.current = onTurnPageDown;
  const onActivityRef = useRef(onActivity);
  onActivityRef.current = onActivity;
  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;

  const stopWhistleDetector = useCallback(() => {
    if (detectorRef.current) {
      detectorRef.current.stop();
      detectorRef.current = null;
    }
  }, []);

  const handleChangeWhistleSensitivity = useCallback((next: WhistleSensitivity) => {
    setWhistleSensitivity(next);
    const current = loadReaderSettings();
    saveReaderSettings({ ...current, whistleSensitivity: next });
  }, []);

  const handleToggleWhistlePageTurn = useCallback(async () => {
    if (whistleStarting) return;
    if (whistleEnabled) {
      stopWhistleDetector();
      setWhistleEnabled(false);
      onToastRef.current('已关闭', 1200);
      return;
    }

    setWhistleStarting(true);
    const detector = new WhistleDetector({
      sensitivity: whistleSensitivity,
      onWhistle: () => {
        onActivityRef.current?.();
        onTurnPageDownRef.current();
      },
    });
    detectorRef.current = detector;

    try {
      await detector.start();
      if (detectorRef.current === detector) {
        setWhistleEnabled(true);
        onActivityRef.current?.();
        onToastRef.current('口哨翻页已开', 1400);
      } else {
        detector.stop();
      }
    } catch (err) {
      if (detectorRef.current === detector) {
        detectorRef.current = null;
      }
      setWhistleEnabled(false);
      onToastRef.current(formatMicErrorMessage(err));
    } finally {
      setWhistleStarting(false);
    }
  }, [stopWhistleDetector, whistleEnabled, whistleSensitivity, whistleStarting]);

  const forceDisableWhistle = useCallback(
    (reasonToast?: string) => {
      const wasActive = Boolean(detectorRef.current);
      stopWhistleDetector();
      setWhistleEnabled(false);
      if (wasActive && reasonToast) {
        onToastRef.current(reasonToast);
      }
    },
    [stopWhistleDetector]
  );

  useEffect(() => {
    if (detectorRef.current) {
      detectorRef.current.setSensitivity(whistleSensitivity);
    }
  }, [whistleSensitivity]);

  // Auto-release microphone when leaving doc view, opening modals, or backgrounding/locking screen
  useEffect(() => {
    if (!whistleEnabled) {
      stopWhistleDetector();
      return;
    }
    if (!active) {
      stopWhistleDetector();
      setWhistleEnabled(false);
      return;
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        stopWhistleDetector();
        setWhistleEnabled(false);
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [whistleEnabled, active, stopWhistleDetector]);

  useEffect(() => {
    return () => {
      stopWhistleDetector();
    };
  }, [stopWhistleDetector]);

  return {
    whistleSensitivity,
    whistleEnabled,
    whistleStarting,
    handleChangeWhistleSensitivity,
    handleToggleWhistlePageTurn,
    forceDisableWhistle,
  };
}
