import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  BOTTOM_DOCKED_THRESHOLD_RATIO,
  BOTTOM_VIEWPORT_MARGIN_PX,
  computeTopCenterModalPosition,
  getViewportAndRibbonBounds,
  registerUiSnapTarget,
} from '../utils/uiSnapRegistry';

export type ModalResizeDir = 'e' | 's' | 'w' | 'n' | 'se' | 'sw' | 'ne' | 'nw';

export interface UseModalResizeOptions {
  id?: string;
  panelRef: React.RefObject<HTMLElement | null>;
  open?: boolean;
  disabled?: boolean;
  position: { x: number; y: number };
  setPosition?: (pos: { x: number; y: number }) => void;
  defaultSize: { width: number; height: number };
  /**
   * When true, `size.height` starts as `null` (auto-fitting modal content up to the
   * bottom-viewport `maxHeight` ceiling) until the user drags a vertical or corner resize handle.
   */
  initialAutoHeight?: boolean;
  /**
   * When true (default for non-persisted modals), evaluates the universal 80% height
   * bottom-docked rule and positions compact modals at `y = ribbonBottom + 12px` and
   * tall modals (`>= 80%` available height) spanning from `y = ribbonBottom` to `window.innerHeight - 8`.
   * Set to `false` for dockable workspace widgets that persist their own anchor position.
   */
  enableBottomDockRule?: boolean;
  minWidth?: number;
  minHeight?: number;
  maxWidth?: number;
  maxHeight?: number;
  commitCurrentAnchor?: (overrideRect?: {
    x: number;
    y: number;
    width?: number;
    height?: number;
  }) => void;
  onResize?: (next: { width: number; height: number; x: number; y: number }) => void;
}

export interface UseModalResizeResult {
  size: { width: number; height: number | null };
  setSize: React.Dispatch<React.SetStateAction<{ width: number; height: number | null }>>;
  isResizing: boolean;
  hasUserResized: boolean;
  hasUserResizedHeight: boolean;
  isBottomDocked: boolean;
  naturalHeight: number;
  handleResizePointerDown: (dir: ModalResizeDir, e: React.PointerEvent<HTMLDivElement>) => void;
  resetSize: () => void;
  modalSizeStyle: React.CSSProperties;
}

export function measureModalNaturalHeight(
  el: HTMLElement | null,
  fallbackHeight = 340,
  useFallbackFloor = false
): number {
  if (!el) return fallbackHeight;

  const savedScrolls: Array<[HTMLElement, number, number]> = [];
  if (el.scrollTop !== 0 || el.scrollLeft !== 0) {
    savedScrolls.push([el, el.scrollTop, el.scrollLeft]);
  }
  const nodes = el.querySelectorAll<HTMLElement>('*');
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.scrollTop !== 0 || node.scrollLeft !== 0) {
      savedScrolls.push([node, node.scrollTop, node.scrollLeft]);
    }
  }

  const prevHeight = el.style.height;
  const prevMaxHeight = el.style.maxHeight;
  let naturalH = 0;

  try {
    el.style.height = 'auto';
    el.style.maxHeight = 'none';

    const rect = el.getBoundingClientRect();
    naturalH = Math.max(rect.height, el.scrollHeight);

    let maxInnerOverflow = 0;
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      const overflow = node.scrollHeight - node.clientHeight;
      if (overflow > maxInnerOverflow) {
        const cs = window.getComputedStyle(node);
        if (
          (cs.overflowY === 'auto' || cs.overflowY === 'scroll') &&
          (cs.maxHeight === 'none' || cs.maxHeight === '')
        ) {
          maxInnerOverflow = overflow;
        }
      }
    }
    naturalH = Math.max(naturalH, rect.height + maxInnerOverflow);
  } finally {
    el.style.height = prevHeight;
    el.style.maxHeight = prevMaxHeight;
    for (let i = 0; i < savedScrolls.length; i++) {
      const [node, savedTop, savedLeft] = savedScrolls[i];
      node.scrollTop = savedTop;
      node.scrollLeft = savedLeft;
    }
  }

  if (useFallbackFloor) {
    return Math.ceil(Math.max(naturalH, fallbackHeight));
  }
  return Math.ceil(naturalH > 0 ? naturalH : fallbackHeight);
}

function clampInitialSize(
  defaultSize: { width: number; height: number },
  initialAutoHeight: boolean,
  minWidth: number,
  minHeight: number,
  maxWidth?: number,
  maxHeight?: number
): { width: number; height: number | null } {
  const { vw, vh } = getViewportAndRibbonBounds();
  const capW = Math.max(200, maxWidth !== undefined ? Math.min(maxWidth, vw - 16) : vw - 16);
  const capH = Math.max(180, maxHeight !== undefined ? Math.min(maxHeight, vh - 16) : vh - 16);
  const effMinW = Math.min(minWidth, capW);
  const effMinH = Math.min(minHeight, capH);
  const width = Math.round(Math.max(effMinW, Math.min(capW, defaultSize.width)));
  const height = initialAutoHeight
    ? null
    : Math.round(Math.max(effMinH, Math.min(capH, defaultSize.height)));
  return { width, height };
}

export function useModalResize(options: UseModalResizeOptions): UseModalResizeResult {
  const {
    id,
    panelRef,
    open = true,
    disabled = false,
    position,
    setPosition,
    defaultSize,
    initialAutoHeight = false,
    enableBottomDockRule = true,
    minWidth = 320,
    minHeight = 220,
    maxWidth,
    maxHeight,
    commitCurrentAnchor,
    onResize,
  } = options;

  const [size, setSize] = useState<{ width: number; height: number | null }>(() =>
    clampInitialSize(defaultSize, initialAutoHeight, minWidth, minHeight, maxWidth, maxHeight)
  );
  const sizeRef = useRef(size);
  sizeRef.current = size;

  const positionRef = useRef(position);
  positionRef.current = position;

  const setPositionRef = useRef(setPosition);
  setPositionRef.current = setPosition;

  const commitAnchorRef = useRef(commitCurrentAnchor);
  commitAnchorRef.current = commitCurrentAnchor;

  const onResizeRef = useRef(onResize);
  onResizeRef.current = onResize;

  const [isResizing, setIsResizing] = useState(false);
  const isResizingRef = useRef(false);
  const [hasUserResized, setHasUserResized] = useState(false);
  const hasUserResizedRef = useRef(false);
  const [hasUserResizedHeight, setHasUserResizedHeight] = useState(false);
  const hasUserResizedHeightRef = useRef(false);
  const [isBottomDocked, setIsBottomDocked] = useState(false);
  const isBottomDockedRef = useRef(false);
  const [naturalHeight, setNaturalHeight] = useState<number>(defaultSize.height);
  const naturalHeightRef = useRef<number>(defaultSize.height);

  const wasOpenRef = useRef(false);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const prevDefaultSizeRef = useRef({ width: defaultSize.width, height: defaultSize.height });

  const [, setViewportTick] = useState(0);

  // Sync when defaultSize changes programmatically (e.g. mode/drawer toggle)
  useEffect(() => {
    const prevDef = prevDefaultSizeRef.current;
    if (prevDef.width === defaultSize.width && prevDef.height === defaultSize.height) {
      return;
    }
    prevDefaultSizeRef.current = { width: defaultSize.width, height: defaultSize.height };
    const nextClamped = clampInitialSize(
      defaultSize,
      initialAutoHeight,
      minWidth,
      minHeight,
      maxWidth,
      maxHeight
    );
    setSize((prev) => ({
      width: nextClamped.width,
      height:
        hasUserResizedHeightRef.current && prev.height !== null ? prev.height : nextClamped.height,
    }));
  }, [
    defaultSize.width,
    defaultSize.height,
    initialAutoHeight,
    minWidth,
    minHeight,
    maxWidth,
    maxHeight,
  ]);

  // Evaluate universal bottom-docked rule and initial top-center placement on open
  useLayoutEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      hasUserResizedRef.current = false;
      hasUserResizedHeightRef.current = false;
      isBottomDockedRef.current = false;
      setHasUserResized(false);
      setHasUserResizedHeight(false);
      setIsBottomDocked(false);
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;

    hasUserResizedRef.current = false;
    hasUserResizedHeightRef.current = false;
    setHasUserResized(false);
    setHasUserResizedHeight(false);

    if (!enableBottomDockRule) {
      return;
    }

    const el = panelRef.current;
    const { vh, ribbonBottom } = getViewportAndRibbonBounds();
    const availableH = Math.max(240, vh - ribbonBottom - BOTTOM_VIEWPORT_MARGIN_PX);
    const measuredNaturalH = measureModalNaturalHeight(
      el,
      defaultSize.height,
      !initialAutoHeight
    );
    const shouldDock = measuredNaturalH >= availableH * BOTTOM_DOCKED_THRESHOLD_RATIO;

    naturalHeightRef.current = measuredNaturalH;
    setNaturalHeight(measuredNaturalH);
    isBottomDockedRef.current = shouldDock;
    setIsBottomDocked(shouldDock);

    const rect = el?.getBoundingClientRect();
    const effectiveW =
      rect && rect.width > 0 ? Math.round(rect.width) : sizeRef.current.width || defaultSize.width;
    const effectiveH = shouldDock ? availableH : measuredNaturalH;
    const openPos = computeTopCenterModalPosition(effectiveW, effectiveH, shouldDock);

    setPositionRef.current?.(openPos);
    commitAnchorRef.current?.({
      x: openPos.x,
      y: openPos.y,
      width: effectiveW,
      height: effectiveH,
    });
  }, [open, enableBottomDockRule, panelRef, defaultSize.width, defaultSize.height, initialAutoHeight]);

  // Keep naturalHeight & isBottomDocked updated when modal content changes dynamically while open
  useEffect(() => {
    if (!open || !enableBottomDockRule) return;
    const el = panelRef.current;
    if (!el || typeof MutationObserver === 'undefined') return;

    let rafId = 0;
    const observer = new MutationObserver(() => {
      if (isResizingRef.current || hasUserResizedHeightRef.current) return;
      if (rafId) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        if (!panelRef.current || isResizingRef.current || hasUserResizedHeightRef.current) return;
        const { vh, ribbonBottom } = getViewportAndRibbonBounds();
        const availableH = Math.max(240, vh - ribbonBottom - BOTTOM_VIEWPORT_MARGIN_PX);
        const measuredNaturalH = measureModalNaturalHeight(
          panelRef.current,
          defaultSize.height,
          !initialAutoHeight
        );
        if (Math.abs(measuredNaturalH - naturalHeightRef.current) > 2) {
          naturalHeightRef.current = measuredNaturalH;
          setNaturalHeight(measuredNaturalH);
        }
        const shouldDock = measuredNaturalH >= availableH * BOTTOM_DOCKED_THRESHOLD_RATIO;
        if (shouldDock !== isBottomDockedRef.current) {
          isBottomDockedRef.current = shouldDock;
          setIsBottomDocked(shouldDock);
          if (shouldDock && positionRef.current.y > ribbonBottom) {
            const nextPos = {
              x: positionRef.current.x,
              y: Math.round(Math.max(0, ribbonBottom)),
            };
            setPositionRef.current?.(nextPos);
          }
        }
      });
    });

    observer.observe(el, { childList: true, subtree: true });
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [open, enableBottomDockRule, panelRef, defaultSize.height, initialAutoHeight]);

  // Keep resized dimensions clamped inside viewport & re-evaluate bottom-dock rule on window resize
  useEffect(() => {
    if (!open) return;
    const handleWindowResize = () => {
      setViewportTick((n) => n + 1);
      const { vw, vh, ribbonBottom } = getViewportAndRibbonBounds();
      const capW = Math.max(200, maxWidth !== undefined ? Math.min(maxWidth, vw - 16) : vw - 16);
      const capH = Math.max(180, maxHeight !== undefined ? Math.min(maxHeight, vh - 16) : vh - 16);
      const effMinW = Math.min(minWidth, capW);
      const effMinH = Math.min(minHeight, capH);

      setSize((prev) => {
        const nextW = Math.round(Math.max(effMinW, Math.min(capW, prev.width)));
        const nextH =
          prev.height !== null
            ? Math.round(Math.max(effMinH, Math.min(capH, prev.height)))
            : null;
        if (nextW === prev.width && nextH === prev.height) return prev;
        return { width: nextW, height: nextH };
      });

      if (enableBottomDockRule && !hasUserResizedHeightRef.current) {
        const availableH = Math.max(240, vh - ribbonBottom - BOTTOM_VIEWPORT_MARGIN_PX);
        const measuredNaturalH = measureModalNaturalHeight(
          panelRef.current,
          defaultSize.height,
          !initialAutoHeight
        );
        naturalHeightRef.current = measuredNaturalH;
        setNaturalHeight(measuredNaturalH);

        const shouldDock = measuredNaturalH >= availableH * BOTTOM_DOCKED_THRESHOLD_RATIO;
        const wasDocked = isBottomDockedRef.current;
        isBottomDockedRef.current = shouldDock;
        setIsBottomDocked(shouldDock);

        if (shouldDock && (!wasDocked || positionRef.current.y > ribbonBottom)) {
          const nextPos = {
            x: positionRef.current.x,
            y: Math.round(Math.max(0, ribbonBottom)),
          };
          setPositionRef.current?.(nextPos);
        }
      }
    };
    window.addEventListener('resize', handleWindowResize);
    return () => window.removeEventListener('resize', handleWindowResize);
  }, [
    open,
    enableBottomDockRule,
    panelRef,
    defaultSize.height,
    initialAutoHeight,
    minWidth,
    minHeight,
    maxWidth,
    maxHeight,
  ]);

  // Cleanup active resize listeners on close/unmount
  useEffect(() => {
    if (!open) {
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
      isResizingRef.current = false;
      setIsResizing(false);
    }
    return () => {
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
      isResizingRef.current = false;
    };
  }, [open]);

  const resetSize = useCallback(() => {
    hasUserResizedRef.current = false;
    hasUserResizedHeightRef.current = false;
    setHasUserResized(false);
    setHasUserResizedHeight(false);
    const next = clampInitialSize(
      defaultSize,
      initialAutoHeight,
      minWidth,
      minHeight,
      maxWidth,
      maxHeight
    );
    setSize(next);

    if (enableBottomDockRule) {
      const { vh, ribbonBottom } = getViewportAndRibbonBounds();
      const availableH = Math.max(240, vh - ribbonBottom - BOTTOM_VIEWPORT_MARGIN_PX);
      const measuredNaturalH = measureModalNaturalHeight(
        panelRef.current,
        defaultSize.height,
        !initialAutoHeight
      );
      const shouldDock = measuredNaturalH >= availableH * BOTTOM_DOCKED_THRESHOLD_RATIO;
      naturalHeightRef.current = measuredNaturalH;
      setNaturalHeight(measuredNaturalH);
      isBottomDockedRef.current = shouldDock;
      setIsBottomDocked(shouldDock);
    }
  }, [
    defaultSize,
    initialAutoHeight,
    enableBottomDockRule,
    panelRef,
    minWidth,
    minHeight,
    maxWidth,
    maxHeight,
  ]);

  const handleResizePointerDown = useCallback(
    (dir: ModalResizeDir, e: React.PointerEvent<HTMLDivElement>) => {
      if (disabled) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      resizeCleanupRef.current?.();

      const el = panelRef.current;
      const rect = el?.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      const origW = rect && rect.width > 0 ? Math.round(rect.width) : sizeRef.current.width;
      const origH =
        rect && rect.height > 0
          ? Math.round(rect.height)
          : sizeRef.current.height ?? defaultSize.height;
      const origLeft = rect ? Math.round(rect.left) : positionRef.current.x;
      const origTop = rect ? Math.round(rect.top) : positionRef.current.y;

      const rightEdgeOrig = origLeft + origW;
      const bottomEdgeOrig = origTop + origH;

      let latestW = origW;
      let latestH = origH;
      let latestLeft = origLeft;
      let latestTop = origTop;

      const isVerticalResize = dir.includes('n') || dir.includes('s');
      hasUserResizedRef.current = true;
      setHasUserResized(true);
      if (isVerticalResize) {
        isBottomDockedRef.current = false;
        setIsBottomDocked(false);
        hasUserResizedHeightRef.current = true;
        setHasUserResizedHeight(true);
      }
      isResizingRef.current = true;
      setIsResizing(true);

      const onPointerMove = (moveEvent: PointerEvent) => {
        const dx = moveEvent.clientX - startX;
        const dy = moveEvent.clientY - startY;

        const { vw, vh } = getViewportAndRibbonBounds();
        const capW = Math.max(
          200,
          maxWidth !== undefined ? Math.min(maxWidth, vw - 16) : vw - 16
        );
        const capH = Math.max(
          180,
          maxHeight !== undefined ? Math.min(maxHeight, vh - 16) : vh - 16
        );
        const effMinW = Math.min(minWidth, capW);
        const effMinH = Math.min(minHeight, capH);

        let nextW = origW;
        let nextH = origH;
        let nextLeft = origLeft;
        let nextTop = origTop;

        if (dir.includes('e')) {
          const maxRightW = Math.max(effMinW, Math.min(capW, vw - origLeft - 8));
          nextW = Math.round(Math.max(effMinW, Math.min(maxRightW, origW + dx)));
        }
        if (dir.includes('w')) {
          const maxLeftW = Math.max(effMinW, Math.min(capW, rightEdgeOrig - 8));
          nextW = Math.round(Math.max(effMinW, Math.min(maxLeftW, origW - dx)));
          nextLeft = Math.round(rightEdgeOrig - nextW);
        }
        if (dir.includes('s')) {
          const maxBottomH = Math.max(
            effMinH,
            Math.min(capH, vh - origTop - BOTTOM_VIEWPORT_MARGIN_PX)
          );
          nextH = Math.round(Math.max(effMinH, Math.min(maxBottomH, origH + dy)));
        }
        if (dir.includes('n')) {
          const maxTopH = Math.max(effMinH, Math.min(capH, bottomEdgeOrig));
          nextH = Math.round(Math.max(effMinH, Math.min(maxTopH, origH - dy)));
          nextTop = Math.round(Math.max(0, bottomEdgeOrig - nextH));
        }

        latestW = nextW;
        latestH = nextH;
        latestLeft = nextLeft;
        latestTop = nextTop;

        const shouldSetExplicitHeight =
          isVerticalResize ||
          hasUserResizedHeightRef.current ||
          (!enableBottomDockRule && (sizeRef.current.height !== null || !initialAutoHeight));

        setSize((prev) => {
          const targetH = shouldSetExplicitHeight ? nextH : prev.height;
          if (prev.width === nextW && prev.height === targetH) return prev;
          return { width: nextW, height: targetH };
        });

        if (dir.includes('w') || dir.includes('n')) {
          setPositionRef.current?.({ x: nextLeft, y: nextTop });
        }

        onResizeRef.current?.({
          width: nextW,
          height: nextH,
          x: nextLeft,
          y: nextTop,
        });

        if (id) {
          registerUiSnapTarget({
            id,
            isModalWithBackdrop: false,
            rect: {
              x: nextLeft,
              y: nextTop,
              width: nextW,
              height: nextH,
            },
          });
        }
      };

      const stopResizing = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', stopResizing);
        window.removeEventListener('pointercancel', stopResizing);
        resizeCleanupRef.current = null;
        isResizingRef.current = false;
        setIsResizing(false);
        commitAnchorRef.current?.({
          x: latestLeft,
          y: latestTop,
          width: latestW,
          height: latestH,
        });
      };

      resizeCleanupRef.current = stopResizing;
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', stopResizing);
      window.addEventListener('pointercancel', stopResizing);
    },
    [
      id,
      disabled,
      panelRef,
      defaultSize.height,
      initialAutoHeight,
      enableBottomDockRule,
      minWidth,
      minHeight,
      maxWidth,
      maxHeight,
    ]
  );

  const { vh, ribbonBottom } = getViewportAndRibbonBounds();
  const availableH = Math.max(240, vh - ribbonBottom - BOTTOM_VIEWPORT_MARGIN_PX);
  const safeMaxHeight = Math.max(
    minHeight,
    vh - Math.max(0, position.y) - BOTTOM_VIEWPORT_MARGIN_PX
  );

  let computedHeightStyle: React.CSSProperties;
  if (enableBottomDockRule && isBottomDocked && !hasUserResizedHeight) {
    const ceilingH = !initialAutoHeight
      ? Math.max(naturalHeight, vh - BOTTOM_VIEWPORT_MARGIN_PX)
      : Math.max(naturalHeight, availableH);
    const dockedH = Math.round(Math.max(minHeight, Math.min(ceilingH, safeMaxHeight)));
    computedHeightStyle = {
      height: `${dockedH}px`,
      maxHeight: `${safeMaxHeight}px`,
    };
  } else if (size.height !== null) {
    computedHeightStyle = {
      height: `${Math.min(size.height, safeMaxHeight)}px`,
      maxHeight: `${safeMaxHeight}px`,
    };
  } else {
    computedHeightStyle = {
      maxHeight: `${safeMaxHeight}px`,
    };
  }

  const modalSizeStyle: React.CSSProperties = {
    width: `${size.width}px`,
    ...computedHeightStyle,
    maxWidth: 'calc(100vw - 16px)',
  };

  return {
    size,
    setSize,
    isResizing,
    hasUserResized,
    hasUserResizedHeight,
    isBottomDocked,
    naturalHeight,
    handleResizePointerDown,
    resetSize,
    modalSizeStyle,
  };
}

export interface ModalResizeHandlesProps {
  onResizePointerDown: (dir: ModalResizeDir, e: React.PointerEvent<HTMLDivElement>) => void;
  onDoubleClickReset?: (e: React.MouseEvent<HTMLDivElement>) => void;
  label?: string;
}

export const ModalResizeHandles: React.FC<ModalResizeHandlesProps> = ({
  onResizePointerDown,
  onDoubleClickReset,
  label = 'Resize window',
}) => {
  return React.createElement(
    React.Fragment,
    null,
    React.createElement('div', {
      'data-no-drag': 'true',
      'aria-hidden': 'true',
      onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => onResizePointerDown('e', e),
      className: 'absolute top-3 bottom-3 right-0 w-1.5 cursor-ew-resize z-30 touch-none',
    }),
    React.createElement('div', {
      'data-no-drag': 'true',
      'aria-hidden': 'true',
      onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => onResizePointerDown('w', e),
      className: 'absolute top-3 bottom-3 left-0 w-1.5 cursor-ew-resize z-30 touch-none',
    }),
    React.createElement('div', {
      'data-no-drag': 'true',
      'aria-hidden': 'true',
      onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => onResizePointerDown('s', e),
      className: 'absolute left-3 right-3 bottom-0 h-1.5 cursor-ns-resize z-30 touch-none',
    }),
    React.createElement('div', {
      'data-no-drag': 'true',
      'aria-hidden': 'true',
      onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => onResizePointerDown('n', e),
      className: 'absolute left-3 right-3 top-0 h-1.5 cursor-ns-resize z-30 touch-none',
    }),
    React.createElement('div', {
      'data-no-drag': 'true',
      'aria-hidden': 'true',
      onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => onResizePointerDown('nw', e),
      className: 'absolute top-0 left-0 w-3 h-3 cursor-nwse-resize z-30 touch-none',
    }),
    React.createElement('div', {
      'data-no-drag': 'true',
      'aria-hidden': 'true',
      onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => onResizePointerDown('ne', e),
      className: 'absolute top-0 right-0 w-3 h-3 cursor-nesw-resize z-30 touch-none',
    }),
    React.createElement('div', {
      'data-no-drag': 'true',
      'aria-hidden': 'true',
      onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => onResizePointerDown('sw', e),
      className: 'absolute bottom-0 left-0 w-3 h-3 cursor-nesw-resize z-30 touch-none',
    }),
    React.createElement(
      'div',
      {
        'data-no-drag': 'true',
        onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => onResizePointerDown('se', e),
        onDoubleClick: onDoubleClickReset,
        title: onDoubleClickReset ? `Drag to resize · Double-click to reset` : `Drag to resize`,
        'aria-label': label,
        className:
          'absolute bottom-0 right-0 w-3.5 h-3.5 cursor-nwse-resize z-30 touch-none flex items-end justify-end p-0.5 text-slate-400 hover:text-slate-600 transition-colors',
      },
      React.createElement(
        'svg',
        {
          width: '8',
          height: '8',
          viewBox: '0 0 8 8',
          fill: 'none',
          'aria-hidden': 'true',
          className: 'pointer-events-none',
        },
        React.createElement('path', {
          d: 'M7 1L1 7M7 4.5L4.5 7',
          stroke: 'currentColor',
          strokeWidth: '1.2',
          strokeLinecap: 'round',
        })
      )
    )
  );
};
