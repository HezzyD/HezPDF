import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  clampYToFitBottomViewport,
  computeTopCenterModalPosition,
  getOffscreenGrabberBounds,
  getViewportAndRibbonBounds,
  type UiFlatCorners,
  type UiTouchingEdges,
} from '../utils/uiSnapRegistry';
import { useModalResize, type ModalResizeDir } from './useModalResize';
import { useUiPanelSnap } from './useUiPanelSnap';

const INTERACTIVE_HEADER_SELECTOR =
  'button, a, input, select, textarea, label, [role="button"], [data-no-drag="true"]';

/**
 * Computes an initial top-center position below the top ribbon (`[data-ui-snap-ribbon]`):
 * - For compact modals (`isBottomDocked === false`): `y = ribbonBottom + 12px`, horizontally centered.
 * - For tall bottom-docked modals (`isBottomDocked === true`): `y = ribbonBottom`, horizontally centered.
 * Shifts `y` upward (down to y = 0) whenever needed so that `y + height <= viewportHeight - 8`.
 */
export function computeCenteredBelowRibbonPosition(
  width: number,
  height: number,
  isBottomDocked = false
): { x: number; y: number } {
  return computeTopCenterModalPosition(width, height, isBottomDocked);
}

export interface UseDraggableModalWindowOptions {
  id: string;
  open?: boolean;
  defaultSize: { width: number; height: number };
  initialAutoHeight?: boolean;
  minWidth?: number;
  minHeight?: number;
  maxWidth?: number;
  maxHeight?: number;
  persistAnchor?: boolean;
  disabled?: boolean;
}

export interface UseDraggableModalWindowResult {
  panelRef: React.RefObject<HTMLDivElement | null>;
  position: { x: number; y: number };
  size: { width: number; height: number | null };
  setSize: React.Dispatch<React.SetStateAction<{ width: number; height: number | null }>>;
  isDragging: boolean;
  isResizing: boolean;
  isBottomDocked: boolean;
  touchingEdges: UiTouchingEdges;
  flatCorners: UiFlatCorners;
  handleHeaderPointerDown: (e: React.PointerEvent<HTMLElement>) => void;
  handleResizePointerDown: (dir: ModalResizeDir, e: React.PointerEvent<HTMLDivElement>) => void;
  resetSize: () => void;
  panelPositionStyle: React.CSSProperties;
  commitCurrentAnchor: (overrideRect?: {
    x: number;
    y: number;
    width?: number;
    height?: number;
  }) => void;
  setPosition: React.Dispatch<React.SetStateAction<{ x: number; y: number }>>;
  recenter: () => void;
}

/**
 * Shared hook that turns any workspace modal into a modeless, non-dimming floating window
 * wired to `useUiPanelSnap` (`isModalWithBackdrop: false`) and `useModalResize` with
 * top-center (`ribbonBottom + 12px`) or bottom-docked (`ribbonBottom` to `vh - 8`) open placement,
 * 8-way edge/corner resizing, Ctrl bypass, seam glow, flattened touching corners, and anchor memory.
 */
export function useDraggableModalWindow(
  options: UseDraggableModalWindowOptions
): UseDraggableModalWindowResult {
  const {
    id,
    open = true,
    defaultSize,
    initialAutoHeight = true,
    minWidth = 320,
    minHeight = 220,
    maxWidth,
    maxHeight,
    persistAnchor = false,
    disabled = false,
  } = options;

  const panelRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState<{ x: number; y: number }>(() =>
    computeTopCenterModalPosition(defaultSize.width, defaultSize.height, false)
  );
  const positionRef = useRef(position);
  positionRef.current = position;

  const [isDragging, setIsDragging] = useState(false);
  const isDraggingRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const lastMeasuredHeightRef = useRef<number>(0);

  const commitAnchorBridgeRef = useRef<
    ((overrideRect?: { x: number; y: number; width?: number; height?: number }) => void) | undefined
  >(undefined);

  const {
    size,
    setSize,
    isResizing,
    isBottomDocked,
    handleResizePointerDown,
    resetSize,
    modalSizeStyle,
  } = useModalResize({
    id,
    panelRef,
    open,
    disabled,
    position,
    setPosition,
    defaultSize,
    initialAutoHeight,
    enableBottomDockRule: !persistAnchor,
    minWidth,
    minHeight,
    maxWidth,
    maxHeight,
    commitCurrentAnchor: (overrideRect) => commitAnchorBridgeRef.current?.(overrideRect),
  });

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
    initialPlacement: persistAnchor ? 'persisted' : 'top-center',
    isBottomDocked,
    defaultSize,
    position,
    onPositionChange: (pos) => {
      setPosition((prev) => (prev.x === pos.x && prev.y === pos.y ? prev : pos));
    },
  });

  commitAnchorBridgeRef.current = commitCurrentAnchor;

  const isResizingRef = useRef(isResizing);
  isResizingRef.current = isResizing;

  const recenter = useCallback(() => {
    const rect = panelRef.current?.getBoundingClientRect();
    const w = rect && rect.width > 0 ? rect.width : size.width;
    const h = rect && rect.height > 0 ? rect.height : (size.height ?? defaultSize.height);
    const centered = computeTopCenterModalPosition(w, h, isBottomDocked);
    setPosition(centered);
    commitCurrentAnchor({ x: centered.x, y: centered.y, width: w, height: h });
  }, [size.width, size.height, defaultSize.height, isBottomDocked, commitCurrentAnchor]);

  // Reset drag state when modal closes
  useLayoutEffect(() => {
    if (!open) {
      lastMeasuredHeightRef.current = 0;
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
      isDraggingRef.current = false;
      setIsDragging(false);
    }
  }, [open]);

  // Keep dynamic-size modals (e.g. expanded override drawers or multi-step wizards) inside viewport
  useEffect(() => {
    if (!open) return;
    const el = panelRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      if (isDraggingRef.current || isResizingRef.current) {
        lastMeasuredHeightRef.current = rect.height;
        return;
      }
      const { vh } = getViewportAndRibbonBounds();
      const { minX, maxX, minY, maxY } = getOffscreenGrabberBounds(rect.width, rect.height);
      const cur = positionRef.current;
      const heightChanged = Math.abs(rect.height - lastMeasuredHeightRef.current) > 0.5;
      lastMeasuredHeightRef.current = rect.height;

      const nextX = Math.round(Math.max(minX, Math.min(maxX, cur.x)));
      const nextY = heightChanged
        ? clampYToFitBottomViewport(Math.round(Math.max(minY, cur.y)), rect.height, vh)
        : Math.round(Math.max(minY, Math.min(maxY, cur.y)));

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
    ...modalSizeStyle,
    ...(flatCorners.tl ? { borderTopLeftRadius: 0 } : {}),
    ...(flatCorners.tr ? { borderTopRightRadius: 0 } : {}),
    ...(flatCorners.br ? { borderBottomRightRadius: 0 } : {}),
    ...(flatCorners.bl ? { borderBottomLeftRadius: 0 } : {}),
  };

  return {
    panelRef,
    position,
    size,
    setSize,
    isDragging,
    isResizing,
    isBottomDocked,
    touchingEdges,
    flatCorners,
    handleHeaderPointerDown,
    handleResizePointerDown,
    resetSize,
    panelPositionStyle,
    commitCurrentAnchor,
    setPosition,
    recenter,
  };
}
