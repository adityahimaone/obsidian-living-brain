import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';

export interface ViewportZoomGuardOptions {
  /** Called with multiplicative scale delta (>1 zooms in, <1 zooms out) and pointer coords. */
  onZoom: (factor: number, clientX: number, clientY: number) => void;
  /** Optional pan callback (dx, dy in CSS px) for horizontal/two-finger trackpad scroll. */
  onPan?: (dx: number, dy: number) => void;
  /** Zoom sensitivity for ctrl+wheel / trackpad pinch. Default 0.01. */
  pinchSensitivity?: number;
  /** Zoom sensitivity for standard mouse wheel. Default 0.0022. */
  wheelSensitivity?: number;
}

interface SafariGestureEvent extends Event {
  scale: number;
  clientX?: number;
  clientY?: number;
}

/**
 * Isolates trackpad pinch-to-zoom, mouse wheel zoom, and Safari gesture events strictly
 * inside an interactive spatial viewport (Graph, JSON Canvas, D3 Tree).
 *
 * Uses native `{ passive: false }` listeners that unconditionally call `preventDefault()`
 * and `stopPropagation()` so macOS/Windows trackpad pinch (`wheel` with `ctrlKey === true`)
 * NEVER triggers browser-level page zoom (`window.visualViewport.scale` remains 1).
 */
export function useViewportZoomGuard(
  containerRef: RefObject<HTMLElement | SVGElement | null>,
  options: ViewportZoomGuardOptions,
): void {
  const optsRef = useRef(options);
  optsRef.current = options;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();

      const {
        onZoom,
        onPan,
        pinchSensitivity = 0.01,
        wheelSensitivity = 0.0022,
      } = optsRef.current;

      // Trackpad pinch (Chromium/Firefox/macOS/Windows sets ctrlKey=true)
      if (e.ctrlKey || e.metaKey) {
        const clampedDelta = Math.max(-120, Math.min(120, e.deltaY));
        const factor = Math.exp(-clampedDelta * pinchSensitivity);
        onZoom(factor, e.clientX, e.clientY);
        return;
      }

      // Two-finger horizontal scroll or Shift+wheel pan if caller supports panning
      if (onPan && e.deltaMode === 0 && (Math.abs(e.deltaX) > Math.abs(e.deltaY) * 0.45 || e.shiftKey)) {
        const dx = e.shiftKey && e.deltaX === 0 ? -e.deltaY : -e.deltaX;
        const dy = e.shiftKey && e.deltaX === 0 ? 0 : -e.deltaY;
        onPan(dx, dy);
        return;
      }

      // Standard scroll wheel -> smooth zoom around cursor
      const normalizedDelta =
        e.deltaMode === 1 ? e.deltaY * 18 : e.deltaMode === 2 ? e.deltaY * 120 : e.deltaY;
      const clampedDelta = Math.max(-240, Math.min(240, normalizedDelta));
      const factor = Math.exp(-clampedDelta * wheelSensitivity);
      onZoom(factor, e.clientX, e.clientY);
    };

    let lastGestureScale = 1;

    const handleGestureStart = (raw: Event) => {
      raw.preventDefault();
      raw.stopPropagation();
      const e = raw as SafariGestureEvent;
      lastGestureScale = e.scale || 1;
    };

    const handleGestureChange = (raw: Event) => {
      raw.preventDefault();
      raw.stopPropagation();
      const e = raw as SafariGestureEvent;
      const nextScale = e.scale || 1;
      const factor = lastGestureScale > 0 ? nextScale / lastGestureScale : 1;
      lastGestureScale = nextScale;
      const rect = el.getBoundingClientRect();
      const cx = typeof e.clientX === 'number' && e.clientX > 0 ? e.clientX : rect.left + rect.width / 2;
      const cy = typeof e.clientY === 'number' && e.clientY > 0 ? e.clientY : rect.top + rect.height / 2;
      optsRef.current.onZoom(Math.max(0.5, Math.min(2, factor)), cx, cy);
    };

    const handleGestureEnd = (raw: Event) => {
      raw.preventDefault();
      raw.stopPropagation();
      lastGestureScale = 1;
    };

    el.addEventListener('wheel', handleWheel as EventListener, { passive: false });
    el.addEventListener('gesturestart', handleGestureStart, { passive: false });
    el.addEventListener('gesturechange', handleGestureChange, { passive: false });
    el.addEventListener('gestureend', handleGestureEnd, { passive: false });

    return () => {
      el.removeEventListener('wheel', handleWheel as EventListener);
      el.removeEventListener('gesturestart', handleGestureStart);
      el.removeEventListener('gesturechange', handleGestureChange);
      el.removeEventListener('gestureend', handleGestureEnd);
    };
  }, [containerRef]);
}
