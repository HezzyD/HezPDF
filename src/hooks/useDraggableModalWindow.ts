import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  getViewportAndRibbonBounds,
  type UiFlatCorners,
  type UiTouchingEdges,
} from '../utils/uiSnapRegistry';
import { useUiPanelSnap } from './useUiPanelSnap';

const INTERACTIVE_HEADER_SELECTOR =
  'button, a, input, select, textarea, label, [role="button"], [data-no-drag="true"]';

/**
 * Computes an initial centered position within the workspace area below the top ribbon
 * (`[data-ui-snap-ribbon]`), falling back to the 36px tab strip if the ribbon is not mounted.
 */
export function computeCenteredBelowRibbonPosition(
  width: number,
  height: number
): { x: number; y: number } {
  const { vw, vh, ribbonBottom } = getViewportAndRibbonBounds();
  const topBound = ribbonBottom > 0 ? ribbonBottom : 36;
  const availH = Math.max(120, vh - topBound);
  const rawX = Math.round((vw - width) / 2);
  const rawY = Math.round(topBound + (availH - height) / 2);
  const maxX = Math.max(0, vw - width);
  const minY = Math.min(topBound, Math.max(0, vh - height));
  const maxY = Math.max(minY, vh - height);
  return {
    x: Math.round(Math.max(0, Math.min(maxX, rawX))),
    y: Math.round(Math.max(minY, Math.min(maxY, rawY))),
  };
}

export interface UseDraggableModalWindowOptions {
  id: string;
  open?: boolean;
  defaultSize: { width: number; height: number };
  persistAnchor?: boolean;
  disabled?: boolean;
}

export interface UseDraggableModalWindowResult {
  panelRef: React.RefObject<HTMLDivElement | null>;
  position: { x: number; y: number };
  isDragging: boolean;
  touchingEdges: UiTouchingEdges;
  flatCorners: UiFlatCorners;
  handleHeaderPointerDown: (e: React.PointerEvent<HTMLElement>) => void;
  panelPositionStyle: React.CSSProperties;
  commitCurrentAnchor: (overrideRect?: {
    x: number;
    y: number;
    width?: number;
    height?: number;
  }) => void;
  recenter: () => void;
}

/**
 * Shared hook that turns any workspace modal into a modeless, non-dimming floating window
 * wired to `useUiPanelSnap` (`isModalWithBackdrop: false`) with centered-below-ribbon open
 * placement, Ctrl bypass, seam glow, flattened touching corners, and push-in/bounce-out
 * window-resize anchor memory.
 */
export function useDraggableModalWindow(
  options: UseDraggableModalWindowOptions
): UseDraggableModalWindowResult {
  const { id, open = true, defaultSize, persistAnchor = false, disabled = false } = options;

  const panelRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState<{ x: number; y: number }>(() =>
    computeCenteredBelowRibbonPosition(defaultSize.width, defaultSize.height)
  );
  const positionRef = useRef(position);
  positionRef.current = position;

  const [isDragging, setIsDragging] = useState(false);
  const isDraggingRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const wasOpenRef = useRef(false);

  const {
    touchingEdges,
    flatCorners,
    beginDrag,
    applyDrag,
    endDrag,
    commitCurrentAnchor,
  } = useUiPanelSnap({
    id,
    enabled: open,
    panelRef,
    isModalWithBackdrop: false,
    persistAnchor,
    defaultSize,
    position,
    onPositionChange: (pos) => {
      setPosition((prev) => (prev.x === pos.x && prev.y === pos.y ? prev : pos));
    },
  });

  const recenter = useCallback(() => {
    const rect = panelRef.current?.getBoundingClientRect();
    const w = rect && rect.width > 0 ? rect.width : defaultSize.width;
    const h = rect && rect.height > 0 ? rect.height : defaultSize.height;
    const centered = computeCenteredBelowRibbonPosition(w, h);
    setPosition(centered);
    commitCurrentAnchor({ x: centered.x, y: centered.y, width: w, height: h });
  }, [defaultSize.width, defaultSize.height, commitCurrentAnchor]);

  // Center cleanly below the top ribbon on every false -> true open transition (unless persisting anchor)
  useLayoutEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
      isDraggingRef.current = false;
      setIsDragging(false);
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;

    if (!persistAnchor) {
      const rect = panelRef.current?.getBoundingClientRect();
      const w = rect && rect.width > 0 ? rect.width : defaultSize.width;
      const h = rect && rect.height > 0 ? rect.height : defaultSize.height;
      const centered = computeCenteredBelowRibbonPosition(w, h);
      setPosition(centered);
      commitCurrentAnchor({ x: centered.x, y: centered.y, width: w, height: h });
    }
  }, [open, persistAnchor, defaultSize.width, defaultSize.height, commitCurrentAnchor]);

  // Keep dynamic-size modals (e.g. expanded override drawers or multi-step wizards) inside viewport
  useEffect(() => {
    if (!open) return;
    const el = panelRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (isDraggingRef.current) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const { vw, vh, ribbonBottom } = getViewportAndRibbonBounds();
      const cur = positionRef.current;
      const maxX = Math.max(0, vw - rect.width);
      const minY = Math.min(ribbonBottom > 0 ? ribbonBottom : 36, Math.max(0, vh - rect.height));
      const maxY = Math.max(minY, vh - rect.height);
      const nextX = Math.round(Math.max(0, Math.min(maxX, cur.x)));
      const nextY = Math.round(Math.max(0, Math.min(maxY, cur.y)));
      if (nextX !== cur.x || nextY !== cur.y) {
        setPosition({ x: nextX, y: nextY });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [open]);

  // Cleanup active drag listeners on unmount
  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  const handleHeaderPointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (disabled) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest(INTERACTIVE_HEADER_SELECTOR)) {
        return;
      }
      const el = panelRef.current;
      if (!el) return;

      e.preventDefault();
      dragCleanupRef.current?.();

      const startX = e.clientX;
      const startY = e.clientY;
      const rect = el.getBoundingClientRect();
      const origLeft = rect.left;
      const origTop = rect.top;
      isDraggingRef.current = true;
      setIsDragging(true);
      beginDrag(origLeft, origTop);

      const onPointerMove = (moveEvent: PointerEvent) => {
        const rawX = origLeft + (moveEvent.clientX - startX);
        const rawY = origTop + (moveEvent.clientY - startY);
        const snapped = applyDrag(rawX, rawY, moveEvent.ctrlKey);
        setPosition(snapped);
      };

      const stopDragging = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', stopDragging);
        window.removeEventListener('pointercancel', stopDragging);
        dragCleanupRef.current = null;
        isDraggingRef.current = false;
        endDrag();
        setIsDragging(false);
      };

      dragCleanupRef.current = stopDragging;
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', stopDragging);
      window.addEventListener('pointercancel', stopDragging);
    },
    [disabled, beginDrag, applyDrag, endDrag]
  );

  const panelPositionStyle: React.CSSProperties = {
    left: `${position.x}px`,
    top: `${position.y}px`,
    ...(flatCorners.tl ? { borderTopLeftRadius: 0 } : {}),
    ...(flatCorners.tr ? { borderTopRightRadius: 0 } : {}),
    ...(flatCorners.br ? { borderBottomRightRadius: 0 } : {}),
    ...(flatCorners.bl ? { borderBottomLeftRadius: 0 } : {}),
  };

  return {
    panelRef,
    position,
    isDragging,
    touchingEdges,
    flatCorners,
    handleHeaderPointerDown,
    panelPositionStyle,
    commitCurrentAnchor,
    recenter,
  };
}
