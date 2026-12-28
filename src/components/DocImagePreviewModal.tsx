import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Minus, Plus, RotateCcw, X } from 'lucide-react';
import type { DocImagePreviewPayload } from './DocImageBlock';

interface DocImagePreviewModalProps {
  image: DocImagePreviewPayload;
  onClose: () => void;
}

interface ViewTransform {
  scale: number;
  x: number;
  y: number;
}

const MIN_SCALE = 1;
const MAX_SCALE = 5;
const DOUBLE_TAP_SCALE = 2.5;
const DOUBLE_TAP_DELAY_MS = 280;
const DOUBLE_TAP_MAX_DIST = 32;
const WHEEL_ZOOM_SENSITIVITY = 0.0022;
const STEP_ZOOM_FACTOR = 1.4;
const TAP_MOVE_THRESHOLD = 8;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function getTouchDistance(t1: Touch, t2: Touch): number {
  return Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
}

function getTouchMidpoint(t1: Touch, t2: Touch): { x: number; y: number } {
  return {
    x: (t1.clientX + t2.clientX) / 2,
    y: (t1.clientY + t2.clientY) / 2,
  };
}

export const DocImagePreviewModal: React.FC<DocImagePreviewModalProps> = ({ image, onClose }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const [transform, setTransform] = useState<ViewTransform>({ scale: 1, x: 0, y: 0 });
  const [isInteracting, setIsInteracting] = useState(false);

  const transformRef = useRef<ViewTransform>(transform);
  transformRef.current = transform;

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Touch gesture tracking
  const pinchRef = useRef<{
    startDist: number;
    startScale: number;
    startTx: number;
    startTy: number;
    startMidX: number;
    startMidY: number;
  } | null>(null);
  const touchDragRef = useRef<{
    startX: number;
    startY: number;
    startTx: number;
    startTy: number;
    moved: boolean;
    startedOnBackdrop: boolean;
    hadPinch: boolean;
  } | null>(null);
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);
  const lastTouchEndAtRef = useRef(0);

  // Mouse drag tracking
  const mouseDragRef = useRef<{
    startX: number;
    startY: number;
    startTx: number;
    startTy: number;
    moved: boolean;
    startedOnBackdrop: boolean;
  } | null>(null);

  // Reset transform when image changes
  useEffect(() => {
    const reset: ViewTransform = { scale: 1, x: 0, y: 0 };
    transformRef.current = reset;
    setTransform(reset);
    setIsInteracting(false);
  }, [image.url]);

  const clampTransform = useCallback((nextScale: number, rawX: number, rawY: number): ViewTransform => {
    const scale = clamp(nextScale, MIN_SCALE, MAX_SCALE);
    if (scale <= MIN_SCALE + 0.001) {
      return { scale: 1, x: 0, y: 0 };
    }
    const container = containerRef.current;
    const img = imgRef.current;
    if (!container || !img) {
      return { scale, x: 0, y: 0 };
    }
    const vw = container.clientWidth;
    const vh = container.clientHeight;
    // offsetWidth/offsetHeight reflect unscaled layout size regardless of CSS transform
    const baseW = img.offsetWidth;
    const baseH = img.offsetHeight;
    const maxX = Math.max(0, (baseW * scale - vw) / 2);
    const maxY = Math.max(0, (baseH * scale - vh) / 2);
    return {
      scale,
      x: clamp(rawX, -maxX, maxX),
      y: clamp(rawY, -maxY, maxY),
    };
  }, []);

  const applyTransform = useCallback((next: ViewTransform) => {
    transformRef.current = next;
    setTransform(next);
  }, []);

  const zoomAtPoint = useCallback(
    (targetScale: number, clientX: number, clientY: number) => {
      const container = containerRef.current;
      const cur = transformRef.current;
      const nextScale = clamp(targetScale, MIN_SCALE, MAX_SCALE);
      if (!container || nextScale <= MIN_SCALE + 0.001) {
        applyTransform({ scale: 1, x: 0, y: 0 });
        return;
      }
      const rect = container.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const dx = clientX - cx;
      const dy = clientY - cy;
      const ratio = nextScale / cur.scale;
      const rawX = dx - (dx - cur.x) * ratio;
      const rawY = dy - (dy - cur.y) * ratio;
      applyTransform(clampTransform(nextScale, rawX, rawY));
    },
    [applyTransform, clampTransform]
  );

  const toggleDoubleTapZoom = useCallback(
    (clientX: number, clientY: number) => {
      setIsInteracting(false);
      if (transformRef.current.scale > 1.05) {
        applyTransform({ scale: 1, x: 0, y: 0 });
      } else {
        zoomAtPoint(DOUBLE_TAP_SCALE, clientX, clientY);
      }
    },
    [applyTransform, zoomAtPoint]
  );

  const handleZoomStep = useCallback(
    (direction: 'in' | 'out' | 'reset') => {
      setIsInteracting(false);
      if (direction === 'reset') {
        applyTransform({ scale: 1, x: 0, y: 0 });
        return;
      }
      const container = containerRef.current;
      const cur = transformRef.current;
      const nextScale =
        direction === 'in' ? cur.scale * STEP_ZOOM_FACTOR : cur.scale / STEP_ZOOM_FACTOR;
      if (container) {
        const rect = container.getBoundingClientRect();
        zoomAtPoint(nextScale, rect.left + rect.width / 2, rect.top + rect.height / 2);
      } else {
        applyTransform(clampTransform(nextScale, cur.x, cur.y));
      }
    },
    [applyTransform, clampTransform, zoomAtPoint]
  );

  // Re-clamp on window resize / orientation change
  useEffect(() => {
    const onResize = () => {
      const cur = transformRef.current;
      if (cur.scale > 1) {
        applyTransform(clampTransform(cur.scale, cur.x, cur.y));
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [applyTransform, clampTransform]);

  // Keyboard shortcuts: Escape closes, +/- zooms, 0 resets
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        handleZoomStep('in');
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        handleZoomStep('out');
      } else if (e.key === '0') {
        e.preventDefault();
        handleZoomStep('reset');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleZoomStep]);

  // Non-passive touch & wheel listeners for reliable WebView pinch-zoom and panning
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const isControlTarget = (target: EventTarget | null): boolean =>
      target instanceof Element && Boolean(target.closest('[data-preview-control="true"]'));

    const onWheel = (e: WheelEvent) => {
      if (isControlTarget(e.target)) return;
      e.preventDefault();
      setIsInteracting(true);
      const cur = transformRef.current;
      const factor = Math.exp(-e.deltaY * WHEEL_ZOOM_SENSITIVITY);
      zoomAtPoint(cur.scale * factor, e.clientX, e.clientY);
    };

    const onTouchStart = (e: TouchEvent) => {
      if (isControlTarget(e.target)) return;
      const cur = transformRef.current;

      if (e.touches.length === 2) {
        const dist = getTouchDistance(e.touches[0], e.touches[1]);
        const mid = getTouchMidpoint(e.touches[0], e.touches[1]);
        pinchRef.current = {
          startDist: Math.max(dist, 1),
          startScale: cur.scale,
          startTx: cur.x,
          startTy: cur.y,
          startMidX: mid.x,
          startMidY: mid.y,
        };
        if (touchDragRef.current) {
          touchDragRef.current.hadPinch = true;
          touchDragRef.current.moved = true;
        }
        setIsInteracting(true);
      } else if (e.touches.length === 1) {
        const t = e.touches[0];
        pinchRef.current = null;
        touchDragRef.current = {
          startX: t.clientX,
          startY: t.clientY,
          startTx: cur.x,
          startTy: cur.y,
          moved: false,
          startedOnBackdrop: e.target === el,
          hadPinch: false,
        };
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (isControlTarget(e.target)) return;
      if (e.touches.length === 2 && pinchRef.current) {
        e.preventDefault();
        const p = pinchRef.current;
        const dist = getTouchDistance(e.touches[0], e.touches[1]);
        const mid = getTouchMidpoint(e.touches[0], e.touches[1]);
        const nextScale = clamp(p.startScale * (dist / p.startDist), MIN_SCALE, MAX_SCALE);
        const rect = el.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const ratio = nextScale / p.startScale;
        const rawX = mid.x - cx - (p.startMidX - cx - p.startTx) * ratio;
        const rawY = mid.y - cy - (p.startMidY - cy - p.startTy) * ratio;
        applyTransform(clampTransform(nextScale, rawX, rawY));
        return;
      }

      if (e.touches.length === 1 && touchDragRef.current) {
        const d = touchDragRef.current;
        const t = e.touches[0];
        const dx = t.clientX - d.startX;
        const dy = t.clientY - d.startY;
        if (!d.moved && Math.hypot(dx, dy) > TAP_MOVE_THRESHOLD) {
          d.moved = true;
        }
        if (transformRef.current.scale > 1.001) {
          e.preventDefault();
          setIsInteracting(true);
          applyTransform(clampTransform(transformRef.current.scale, d.startTx + dx, d.startTy + dy));
        } else {
          // Prevent WebView pull-to-refresh / background page bounce
          e.preventDefault();
        }
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (isControlTarget(e.target)) return;
      lastTouchEndAtRef.current = performance.now();

      if (e.touches.length === 1) {
        // Smooth transition from 2-finger pinch back to 1-finger pan without jumping
        const t = e.touches[0];
        const cur = transformRef.current;
        pinchRef.current = null;
        touchDragRef.current = {
          startX: t.clientX,
          startY: t.clientY,
          startTx: cur.x,
          startTy: cur.y,
          moved: true,
          startedOnBackdrop: false,
          hadPinch: true,
        };
        return;
      }

      if (e.touches.length === 0) {
        pinchRef.current = null;
        setIsInteracting(false);
        const d = touchDragRef.current;
        touchDragRef.current = null;
        if (!d) return;

        // Re-clamp neatly in case user pinched below 1 or slightly out of bounds
        const cur = transformRef.current;
        const clamped = clampTransform(cur.scale, cur.x, cur.y);
        if (clamped.scale !== cur.scale || clamped.x !== cur.x || clamped.y !== cur.y) {
          applyTransform(clamped);
        }

        if (d.moved || d.hadPinch) {
          lastTapRef.current = null;
          return;
        }

        // Clean single tap on dark backdrop closes immediately
        if (d.startedOnBackdrop) {
          lastTapRef.current = null;
          onCloseRef.current();
          return;
        }

        // Double-tap on image toggles zoom anchored at tap point
        const now = performance.now();
        const prevTap = lastTapRef.current;
        if (
          prevTap &&
          now - prevTap.time <= DOUBLE_TAP_DELAY_MS &&
          Math.hypot(d.startX - prevTap.x, d.startY - prevTap.y) <= DOUBLE_TAP_MAX_DIST
        ) {
          lastTapRef.current = null;
          toggleDoubleTapZoom(d.startX, d.startY);
        } else {
          lastTapRef.current = { time: now, x: d.startX, y: d.startY };
        }
      }
    };

    const onTouchCancel = () => {
      pinchRef.current = null;
      touchDragRef.current = null;
      setIsInteracting(false);
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd);
    el.addEventListener('touchcancel', onTouchCancel);
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchCancel);
    };
  }, [applyTransform, clampTransform, toggleDoubleTapZoom, zoomAtPoint]);

  // Desktop mouse drag & backdrop click
  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (e.target instanceof Element && e.target.closest('[data-preview-control="true"]')) return;
    if (performance.now() - lastTouchEndAtRef.current < 500) return;
    e.preventDefault();
    const cur = transformRef.current;
    mouseDragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      startTx: cur.x,
      startTy: cur.y,
      moved: false,
      startedOnBackdrop: e.target === containerRef.current,
    };
    if (cur.scale > 1.001) {
      setIsInteracting(true);
    }
  };

  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      const d = mouseDragRef.current;
      if (!d) return;
      const dx = e.clientX - d.startX;
      const dy = e.clientY - d.startY;
      if (!d.moved && Math.hypot(dx, dy) > TAP_MOVE_THRESHOLD) {
        d.moved = true;
      }
      if (transformRef.current.scale > 1.001) {
        applyTransform(clampTransform(transformRef.current.scale, d.startTx + dx, d.startTy + dy));
      }
    };

    const onMouseUp = () => {
      const d = mouseDragRef.current;
      if (!d) return;
      mouseDragRef.current = null;
      setIsInteracting(false);
      if (!d.moved && d.startedOnBackdrop) {
        onCloseRef.current();
      }
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, [applyTransform, clampTransform]);

  const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target instanceof Element && e.target.closest('[data-preview-control="true"]')) return;
    if (performance.now() - lastTouchEndAtRef.current < 500) return;
    toggleDoubleTapZoom(e.clientX, e.clientY);
  };

  const isZoomed = transform.scale > 1.01;
  const zoomPercent = Math.round(transform.scale * 100);

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label="图片预览"
      data-image-preview="true"
      onMouseDown={handleMouseDown}
      onDoubleClick={handleDoubleClick}
      className={`fixed inset-0 z-50 bg-black/90 eink:bg-[var(--fei-bg)] flex items-center justify-center overflow-hidden select-none touch-none ${
        isZoomed ? (isInteracting ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-default'
      }`}
    >
      <button
        type="button"
        data-preview-control="true"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
        aria-label="关闭图片预览"
        className="fixed top-[max(1rem,env(safe-area-inset-top))] right-4 z-20 w-10 h-10 rounded-full bg-black/55 hover:bg-black/75 eink:bg-[var(--fei-bg-surface)] eink:border eink:border-[var(--fei-border-strong)] text-white eink:text-[var(--fei-text-primary)] inline-flex items-center justify-center cursor-pointer transition-colors eink:transition-none"
      >
        <X className="w-5 h-5" />
      </button>

      <img
        ref={imgRef}
        src={image.url}
        alt={image.alt || ''}
        draggable={false}
        style={{
          transform: `translate3d(${transform.x}px, ${transform.y}px, 0) scale(${transform.scale})`,
          transformOrigin: 'center center',
        }}
        className={`max-w-[96vw] max-h-[90vh] w-auto h-auto object-contain select-none will-change-transform ${
          isZoomed ? 'rounded-none' : 'rounded-lg eink:rounded-none'
        } ${
          isInteracting ? 'transition-none' : 'transition-transform duration-150 ease-out eink:transition-none'
        }`}
      />

      {image.alt && !isZoomed && (
        <div
          data-preview-control="true"
          className="fixed bottom-[calc(max(1rem,env(safe-area-inset-bottom))+52px)] left-4 right-4 z-10 text-[13px] text-white/85 eink:text-[var(--fei-text-primary)] text-center truncate pointer-events-none"
        >
          {image.alt}
        </div>
      )}

      <div
        data-preview-control="true"
        onClick={(e) => e.stopPropagation()}
        className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 z-20 inline-flex items-center gap-1 px-1.5 py-1 rounded-full bg-black/55 eink:bg-[var(--fei-bg-surface)] border border-white/15 eink:border-[var(--fei-border-strong)] text-white eink:text-[var(--fei-text-primary)] backdrop-blur-sm eink:backdrop-blur-none"
      >
        <button
          type="button"
          onClick={() => handleZoomStep('out')}
          disabled={transform.scale <= MIN_SCALE + 0.01}
          aria-label="缩小"
          className="w-8 h-8 rounded-full inline-flex items-center justify-center hover:bg-white/15 eink:hover:bg-[var(--fei-bg-hover)] disabled:opacity-35 cursor-pointer disabled:cursor-default transition-colors eink:transition-none"
        >
          <Minus className="w-4 h-4" strokeWidth={2} />
        </button>

        <button
          type="button"
          onClick={() => handleZoomStep('reset')}
          aria-label="重置缩放"
          className="min-w-[54px] h-8 px-2 rounded-full inline-flex items-center justify-center gap-1 text-[12.5px] font-medium tabular-nums hover:bg-white/15 eink:hover:bg-[var(--fei-bg-hover)] cursor-pointer transition-colors eink:transition-none"
        >
          {isZoomed ? <RotateCcw className="w-3 h-3 opacity-80" strokeWidth={2} /> : null}
          <span>{zoomPercent}%</span>
        </button>

        <button
          type="button"
          onClick={() => handleZoomStep('in')}
          disabled={transform.scale >= MAX_SCALE - 0.01}
          aria-label="放大"
          className="w-8 h-8 rounded-full inline-flex items-center justify-center hover:bg-white/15 eink:hover:bg-[var(--fei-bg-hover)] disabled:opacity-35 cursor-pointer disabled:cursor-default transition-colors eink:transition-none"
        >
          <Plus className="w-4 h-4" strokeWidth={2} />
        </button>
      </div>
    </div>
  );
};
