import { useCallback, useEffect, useRef, useState } from 'react';
import { ReaderKeepScreenOnMinutes } from '../types';
import { setNativeKeepScreenOn } from '../utils/readerNative';

interface WebWakeLockSentinel {
  released?: boolean;
  release: () => Promise<void>;
}

type NavigatorWithWakeLock = {
  wakeLock?: {
    request: (type: 'screen') => Promise<WebWakeLockSentinel>;
  };
};

interface UseReaderWakeLockOptions {
  /** True only when in reading mode, foreground, and no blocking overlays/modals are open */
  readingActive: boolean;
  /** Configured inactivity timeout in minutes (3 / 5 / 10 / 15) */
  keepScreenOnMinutes: ReaderKeepScreenOnMinutes;
  /** Optional callback fired when the unified inactivity timer expires */
  onIdleTimeout?: () => void;
}

let keepScreenOnHoldCount = 0;
const keepScreenOnListeners = new Set<() => void>();

function notifyKeepScreenOnHolders() {
  keepScreenOnListeners.forEach((listener) => listener());
}

/**
 * Prevents the screen from auto-locking while a foreground task (such as AI audio
 * alignment or audio import/transcription) is active. Shares the single wake-lock
 * owner in `useReaderWakeLock` via reference counting so locks never conflict.
 */
export function useKeepScreenOnWhile(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    keepScreenOnHoldCount += 1;
    notifyKeepScreenOnHolders();
    return () => {
      keepScreenOnHoldCount = Math.max(0, keepScreenOnHoldCount - 1);
      notifyKeepScreenOnHolders();
    };
  }, [active]);
}

/**
 * Unified screen wake lock & inactivity controller for reading mode (audio playback,
 * pure text reading, and whistle page-turn) plus temporary foreground task holds.
 * - Single owner of native `FLAG_KEEP_SCREEN_ON`, Web Screen Wake Lock API, and the
 *   unified inactivity timer so all modes stay strictly consistent.
 * - Releases immediately when leaving reading mode (and no task hold is active),
 *   backgrounding/screen-off, or exceeding the configured inactivity timeout.
 */
export function useReaderWakeLock({
  readingActive,
  keepScreenOnMinutes,
  onIdleTimeout,
}: UseReaderWakeLockOptions) {
  const [idleExpired, setIdleExpired] = useState(false);
  const [holdCount, setHoldCount] = useState(() => keepScreenOnHoldCount);

  useEffect(() => {
    const sync = () => setHoldCount(keepScreenOnHoldCount);
    keepScreenOnListeners.add(sync);
    sync();
    return () => {
      keepScreenOnListeners.delete(sync);
    };
  }, []);

  const wakeLockSentinelRef = useRef<WebWakeLockSentinel | null>(null);
  const keepOnActiveRef = useRef(false);
  const idleTimerRef = useRef<number | null>(null);
  const lastActivityAtRef = useRef(0);

  const readingActiveRef = useRef(readingActive);
  readingActiveRef.current = readingActive;
  const keepMinutesRef = useRef(keepScreenOnMinutes);
  keepMinutesRef.current = keepScreenOnMinutes;
  const onIdleTimeoutRef = useRef(onIdleTimeout);
  onIdleTimeoutRef.current = onIdleTimeout;

  const clearIdleTimer = useCallback(() => {
    if (idleTimerRef.current !== null) {
      window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
  }, []);

  const releaseWakeLockHardware = useCallback(() => {
    keepOnActiveRef.current = false;
    setNativeKeepScreenOn(false);
    const sentinel = wakeLockSentinelRef.current;
    wakeLockSentinelRef.current = null;
    if (sentinel) {
      void sentinel.release().catch(() => {
        // Ignore already-released wake lock errors
      });
    }
  }, []);

  const acquireWakeLockHardware = useCallback(() => {
    keepOnActiveRef.current = true;
    setNativeKeepScreenOn(true);
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return;
    }
    const existing = wakeLockSentinelRef.current;
    if (existing && !existing.released) return;
    const nav =
      typeof navigator !== 'undefined' ? (navigator as unknown as NavigatorWithWakeLock) : null;
    if (nav?.wakeLock && typeof nav.wakeLock.request === 'function') {
      void nav.wakeLock
        .request('screen')
        .then((sentinel) => {
          if (!keepOnActiveRef.current) {
            void sentinel.release().catch(() => {});
            return;
          }
          wakeLockSentinelRef.current = sentinel;
        })
        .catch(() => {
          // Ignore unsupported/permission-denied Web Wake Lock (Android native flag still applies)
        });
    }
  }, []);

  const armIdleTimer = useCallback(() => {
    clearIdleTimer();
    const mins = Math.max(1, keepMinutesRef.current);
    if (!readingActiveRef.current) return;
    idleTimerRef.current = window.setTimeout(() => {
      idleTimerRef.current = null;
      setIdleExpired(true);
      onIdleTimeoutRef.current?.();
    }, mins * 60 * 1000);
  }, [clearIdleTimer]);

  const notifyReadingActivity = useCallback(() => {
    const now = Date.now();
    // Throttle high-frequency pointer/scroll events to avoid resetting timers every millisecond
    if (now - lastActivityAtRef.current < 800 && !idleExpired) {
      return;
    }
    lastActivityAtRef.current = now;
    setIdleExpired(false);
    if (readingActiveRef.current) {
      armIdleTimer();
    }
  }, [armIdleTimer, idleExpired]);

  // Reset timers whenever entering reading mode or changing keepScreenOnMinutes
  useEffect(() => {
    if (!readingActive) {
      clearIdleTimer();
      setIdleExpired(false);
      return;
    }
    setIdleExpired(false);
    lastActivityAtRef.current = Date.now();
    armIdleTimer();
    return () => {
      clearIdleTimer();
    };
  }, [readingActive, keepScreenOnMinutes, armIdleTimer, clearIdleTimer]);

  // Listen to global reading interactions to refresh inactivity countdown
  useEffect(() => {
    if (!readingActive) return;

    const onInteraction = () => {
      notifyReadingActivity();
    };

    window.addEventListener('pointerdown', onInteraction, { passive: true });
    window.addEventListener('wheel', onInteraction, { passive: true });
    window.addEventListener('keydown', onInteraction, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', onInteraction);
      window.removeEventListener('wheel', onInteraction);
      window.removeEventListener('keydown', onInteraction);
    };
  }, [readingActive, notifyReadingActivity]);

  // Single source of truth for hardware wake lock state
  const shouldKeepScreenOn = Boolean(holdCount > 0 || (readingActive && !idleExpired));

  useEffect(() => {
    if (shouldKeepScreenOn) {
      acquireWakeLockHardware();
    } else {
      releaseWakeLockHardware();
    }
  }, [shouldKeepScreenOn, acquireWakeLockHardware, releaseWakeLockHardware]);

  // Re-acquire Web WakeLock if returning to foreground while still active; release immediately when hidden
  useEffect(() => {
    const onVisChange = () => {
      if (document.visibilityState === 'hidden') {
        clearIdleTimer();
        releaseWakeLockHardware();
      } else if (shouldKeepScreenOn) {
        acquireWakeLockHardware();
        armIdleTimer();
      }
    };
    document.addEventListener('visibilitychange', onVisChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisChange);
    };
  }, [
    shouldKeepScreenOn,
    acquireWakeLockHardware,
    releaseWakeLockHardware,
    clearIdleTimer,
    armIdleTimer,
  ]);

  useEffect(() => {
    return () => {
      clearIdleTimer();
      releaseWakeLockHardware();
    };
  }, [clearIdleTimer, releaseWakeLockHardware]);

  return {
    isKeepScreenOnActive: shouldKeepScreenOn,
    notifyReadingActivity,
  };
}
