import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  BOTTOM_VIEWPORT_MARGIN_PX,
  clampYToFitBottomViewport,
  clearUiSnapActiveDragSeams,
  computeDragSnapPosition,
  computeGentleOpenNudge,
  computeJoinedStateForTarget,
  computePreferredAnchorFromRect,
  computeTopCenterModalPosition,
  getViewportAndRibbonBounds,
  loadPreferredAnchor,
  registerUiSnapTarget,
  resolvePositionFromPreferredAnchor,
  savePreferredAnchor,
  setUiSnapActiveDragSeams,
  subscribeUiSnapRegistry,
  unregisterUiSnapTarget,
  type UiAxisSnapLock,
  type UiFlatCorners,
  type UiPreferredAnchor,
  type UiTouchingEdges,
} from '../utils/uiSnapRegistry';

export interface UseUiPanelSnapOptions {
  id: string;
  enabled: boolean;
  panelRef: React.RefObject<HTMLElement | null>;
  isModalWithBackdrop?: boolean;
  /**
   * Whether to persist `preferredAnchor` in `localStorage` across page reloads.
   * Default `true` for persistent floating widgets; pass `false` for modals/windows
   * that normally open centered or at a session-only position so they keep their
   * preferredPos vs. clamped renderedPos in-memory during window resizes.
   */
  persistAnchor?: boolean;
  defaultSize?: { width: number; height: number };
  /**
   * Optional controlled position (e.g., when parent holds x/y state).
   * If omitted, the hook manages position internally.
   */
  position?: { x: number; y: number } | null;
  /**
   * Initial placement mode:
   * - `'top-center'`: non-dockable modals open horizontally centered at `y = ribbonBottom + 12px`
   *   (or `y = ribbonBottom` when `isBottomDocked === true`).
   * - `'persisted'`: dockable workspace widgets restore their saved anchor/dock position.
   * - `'center'`: centered fallback.
   */
  initialPlacement?: 'top-center' | 'center' | 'persisted';
  /**
   * Whether the modal is currently in universal bottom-docked mode (>= 80% available viewport height).
   */
  isBottomDocked?: boolean;
  /**
   * Initial fallback position when no preferredAnchor exists in localStorage (or when persistAnchor is false).
   */
  defaultPosition?: () => { x: number; y: number };
  /**
   * Called whenever rendered position changes (via drag, gentle open nudge, or window resize).
   */
  onPositionChange?: (pos: { x: number; y: number }, source: 'drag' | 'resize' | 'open') => void;
}

export interface UseUiPanelSnapResult {
  renderedPos: { x: number; y: number } | null;
  setRenderedPos: React.Dispatch<React.SetStateAction<{ x: number; y: number } | null>>;
  touchingEdges: UiTouchingEdges;
  flatCorners: UiFlatCorners;
  beginDrag: (origX: number, origY: number) => void;
  applyDrag: (rawX: number, rawY: number, ctrlKey?: boolean) => { x: number; y: number };
  endDrag: (finalPos?: { x: number; y: number }) => void;
  commitCurrentAnchor: (overrideRect?: { x: number; y: number; width?: number; height?: number }) => void;
  joinedOutlineStyle: React.CSSProperties;
}

const EMPTY_TOUCHING: UiTouchingEdges = {
  top: false,
  right: false,
  bottom: false,
  left: false,
};

const EMPTY_CORNERS: UiFlatCorners = {
  tl: false,
  tr: false,
  br: false,
  bl: false,
};

export function useUiPanelSnap(options: UseUiPanelSnapOptions): UseUiPanelSnapResult {
  const {
    id,
    enabled,
    panelRef,
    isModalWithBackdrop = false,
    persistAnchor = true,
    initialPlacement = persistAnchor ? 'persisted' : 'top-center',
    isBottomDocked = false,
    defaultSize = { width: 312, height: 380 },
    position,
    defaultPosition,
    onPositionChange,
  } = options;

  const isBottomDockedRef = useRef(isBottomDocked);
  isBottomDockedRef.current = isBottomDocked;

  const onPositionChangeRef = useRef(onPositionChange);
  onPositionChangeRef.current = onPositionChange;

  const defaultPositionRef = useRef(defaultPosition);
  defaultPositionRef.current = defaultPosition;

  const preferredAnchorRef = useRef<UiPreferredAnchor | null>(null);
  const lockXRef = useRef<UiAxisSnapLock | null>(null);
  const lockYRef = useRef<UiAxisSnapLock | null>(null);
  const isDraggingRef = useRef(false);
  const prevEnabledRef = useRef(false);

  const [internalPos, setInternalPos] = useState<{ x: number; y: number } | null>(() => {
    if (persistAnchor && initialPlacement === 'persisted') {
      const saved = loadPreferredAnchor(id);
      if (saved) {
        preferredAnchorRef.current = saved;
        return resolvePositionFromPreferredAnchor(saved, defaultSize.width, defaultSize.height);
      }
    }
    if (defaultPosition) {
      return defaultPosition();
    }
    if (!persistAnchor && initialPlacement === 'top-center') {
      return computeTopCenterModalPosition(defaultSize.width, defaultSize.height, isBottomDocked);
    }
    return null;
  });

  const activePos = position !== undefined ? position : internalPos;
  const activePosRef = useRef(activePos);
  activePosRef.current = activePos;

  const [joinedState, setJoinedState] = useState<{
    touchingEdges: UiTouchingEdges;
    flatCorners: UiFlatCorners;
  }>({
    touchingEdges: EMPTY_TOUCHING,
    flatCorners: EMPTY_CORNERS,
  });

  const measureCurrentDimensions = useCallback(() => {
    const el = panelRef.current;
    if (el) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        return {
          x: r.left,
          y: r.top,
          width: r.width,
          height: r.height,
        };
      }
    }
    const pos = activePosRef.current ?? { x: 16, y: 84 };
    return {
      x: pos.x,
      y: pos.y,
      width: defaultSize.width,
      height: defaultSize.height,
    };
  }, [panelRef, defaultSize.width, defaultSize.height]);

  const syncRegistryTarget = useCallback(
    (overridePos?: { x: number; y: number }) => {
      if (!enabled) return;
      const el = panelRef.current;
      if (!el && !overridePos && !activePosRef.current) return;
      const r = el?.getBoundingClientRect();
      const width = r && r.width > 0 ? r.width : defaultSize.width;
      const height = r && r.height > 0 ? r.height : defaultSize.height;
      const x = overridePos?.x ?? activePosRef.current?.x ?? (r ? r.left : 0);
      const y = overridePos?.y ?? activePosRef.current?.y ?? (r ? r.top : 0);

      registerUiSnapTarget({
        id,
        isModalWithBackdrop,
        rect: { x, y, width, height },
      });
    },
    [id, enabled, isModalWithBackdrop, panelRef, defaultSize.width, defaultSize.height]
  );

  // Subscribe to registry updates to recompute persistent touching edges & flat corners
  useEffect(() => {
    if (!enabled) {
      setJoinedState((prev) =>
        !prev.touchingEdges.top &&
        !prev.touchingEdges.right &&
        !prev.touchingEdges.bottom &&
        !prev.touchingEdges.left
          ? prev
          : { touchingEdges: EMPTY_TOUCHING, flatCorners: EMPTY_CORNERS }
      );
      return;
    }

    const updateJoined = () => {
      const next = computeJoinedStateForTarget(id);
      setJoinedState((prev) => {
        const te = prev.touchingEdges;
        const fc = prev.flatCorners;
        const nte = next.touchingEdges;
        const nfc = next.flatCorners;
        if (
          te.top === nte.top &&
          te.right === nte.right &&
          te.bottom === nte.bottom &&
          te.left === nte.left &&
          fc.tl === nfc.tl &&
          fc.tr === nfc.tr &&
          fc.br === nfc.br &&
          fc.bl === nfc.bl
        ) {
          return prev;
        }
        return next;
      });
    };

    updateJoined();
    return subscribeUiSnapRegistry(updateJoined);
  }, [id, enabled]);

  // Register on mount / when enabled, and apply gentle snap on open
  useLayoutEffect(() => {
    const justOpened = enabled && !prevEnabledRef.current;
    prevEnabledRef.current = enabled;

    if (!enabled) {
      clearUiSnapActiveDragSeams(id);
      unregisterUiSnapTarget(id);
      return;
    }

    const dims = measureCurrentDimensions();
    if (justOpened) {
      const { vh } = getViewportAndRibbonBounds();
      let saved = persistAnchor ? loadPreferredAnchor(id) : null;
      let basePos: { x: number; y: number } | null = null;
      if (saved) {
        preferredAnchorRef.current = saved;
        basePos = resolvePositionFromPreferredAnchor(saved, dims.width, dims.height);
      } else if (activePosRef.current) {
        basePos = {
          x: activePosRef.current.x,
          y: clampYToFitBottomViewport(activePosRef.current.y, dims.height, vh),
        };
        saved = computePreferredAnchorFromRect({
          x: basePos.x,
          y: basePos.y,
          width: dims.width,
          height: dims.height,
        });
        preferredAnchorRef.current = saved;
      } else if (defaultPositionRef.current) {
        const defPos = defaultPositionRef.current();
        basePos = {
          x: defPos.x,
          y: clampYToFitBottomViewport(defPos.y, dims.height, vh),
        };
        saved = computePreferredAnchorFromRect({
          x: basePos.x,
          y: basePos.y,
          width: dims.width,
          height: dims.height,
        });
        preferredAnchorRef.current = saved;
      }

      if (basePos) {
        const rawNudged = computeGentleOpenNudge({
          id,
          x: basePos.x,
          y: basePos.y,
          width: dims.width,
          height: dims.height,
          isModalWithBackdrop,
        });
        const nudged = {
          x: rawNudged.x,
          y: clampYToFitBottomViewport(rawNudged.y, dims.height, vh),
        };
        registerUiSnapTarget({
          id,
          isModalWithBackdrop,
          rect: { x: nudged.x, y: nudged.y, width: dims.width, height: dims.height },
        });
        if (
          !activePosRef.current ||
          nudged.x !== activePosRef.current.x ||
          nudged.y !== activePosRef.current.y
        ) {
          setInternalPos(nudged);
          onPositionChangeRef.current?.(nudged, 'open');
        }
        return;
      }
    }

    syncRegistryTarget();
  }, [
    id,
    enabled,
    isModalWithBackdrop,
    persistAnchor,
    measureCurrentDimensions,
    syncRegistryTarget,
  ]);

  // Keep registered target rect synced when position or element dimensions change
  useLayoutEffect(() => {
    if (!enabled || isDraggingRef.current) return;
    syncRegistryTarget(activePos ?? undefined);
  }, [enabled, activePos?.x, activePos?.y, syncRegistryTarget]);

  useEffect(() => {
    if (!enabled) return;
    const el = panelRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (isDraggingRef.current) return;
      syncRegistryTarget();
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, [enabled, panelRef, syncRegistryTarget]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      clearUiSnapActiveDragSeams(id);
      unregisterUiSnapTarget(id);
    };
  }, [id]);

  // Window-Resize Anchor Memory ("Push In, Bounce Back Out"):
  // Compute renderedPos from preferredAnchor without overwriting preferredAnchor
  useEffect(() => {
    if (!enabled) return;
    const handleWindowResize = () => {
      if (isDraggingRef.current) return;
      const { vh } = getViewportAndRibbonBounds();
      const dims = measureCurrentDimensions();
      let anchor =
        preferredAnchorRef.current ?? (persistAnchor ? loadPreferredAnchor(id) : null);
      if (!anchor && activePosRef.current) {
        anchor = computePreferredAnchorFromRect({
          x: activePosRef.current.x,
          y: activePosRef.current.y,
          width: dims.width,
          height: dims.height,
        });
        preferredAnchorRef.current = anchor;
      }
      if (!anchor) return;

      const rawResolved = resolvePositionFromPreferredAnchor(anchor, dims.width, dims.height);
      const resolved = {
        x: rawResolved.x,
        y: clampYToFitBottomViewport(rawResolved.y, dims.height, vh),
      };
      registerUiSnapTarget({
        id,
        isModalWithBackdrop,
        rect: { x: resolved.x, y: resolved.y, width: dims.width, height: dims.height },
      });
      if (
        !activePosRef.current ||
        resolved.x !== activePosRef.current.x ||
        resolved.y !== activePosRef.current.y
      ) {
        setInternalPos(resolved);
        onPositionChangeRef.current?.(resolved, 'resize');
      }
    };

    window.addEventListener('resize', handleWindowResize);
    return () => window.removeEventListener('resize', handleWindowResize);
  }, [id, enabled, isModalWithBackdrop, persistAnchor, measureCurrentDimensions]);

  const beginDrag = useCallback(
    (origX: number, origY: number) => {
      isDraggingRef.current = true;
      lockXRef.current = null;
      lockYRef.current = null;
      syncRegistryTarget({ x: origX, y: origY });
    },
    [syncRegistryTarget]
  );

  const applyDrag = useCallback(
    (rawX: number, rawY: number, ctrlKey = false): { x: number; y: number } => {
      const dims = measureCurrentDimensions();
      const { vh } = getViewportAndRibbonBounds();
      const el = panelRef.current;
      let suppressViewportBottomSnap = Boolean(isBottomDockedRef.current);
      if (el) {
        const inlineMaxH = parseFloat(el.style.maxHeight);
        const computedMaxH = Number.isFinite(inlineMaxH)
          ? inlineMaxH
          : parseFloat(window.getComputedStyle(el).maxHeight);
        const dynamicBottomMaxH = vh - Math.max(0, dims.y) - BOTTOM_VIEWPORT_MARGIN_PX;
        const isAtComputedMaxHeight =
          Number.isFinite(computedMaxH) && Math.abs(dims.height - computedMaxH) <= 2;
        const isAtBottomMarginMaxHeight = Math.abs(dims.height - dynamicBottomMaxH) <= 2;
        const hasOverflow = el.scrollHeight > el.clientHeight + 2;
        suppressViewportBottomSnap =
          suppressViewportBottomSnap ||
          hasOverflow ||
          isAtComputedMaxHeight ||
          isAtBottomMarginMaxHeight;
      }

      const res = computeDragSnapPosition({
        id,
        rawX,
        rawY,
        width: dims.width,
        height: dims.height,
        isModalWithBackdrop,
        ctrlKey,
        prevLockX: lockXRef.current,
        prevLockY: lockYRef.current,
        suppressViewportBottomSnap,
      });
      lockXRef.current = res.lockX;
      lockYRef.current = res.lockY;

      const nextPos = { x: res.x, y: res.y };
      registerUiSnapTarget({
        id,
        isModalWithBackdrop,
        rect: { x: nextPos.x, y: nextPos.y, width: dims.width, height: dims.height },
      });
      setUiSnapActiveDragSeams(id, res.seams);
      setInternalPos(nextPos);
      onPositionChangeRef.current?.(nextPos, 'drag');
      return nextPos;
    },
    [id, isModalWithBackdrop, panelRef, measureCurrentDimensions]
  );

  const commitCurrentAnchor = useCallback(
    (overrideRect?: { x: number; y: number; width?: number; height?: number }) => {
      const dims = measureCurrentDimensions();
      const x = overrideRect?.x ?? activePosRef.current?.x ?? dims.x;
      const y = overrideRect?.y ?? activePosRef.current?.y ?? dims.y;
      const width = overrideRect?.width ?? dims.width;
      const height = overrideRect?.height ?? dims.height;

      const anchor = computePreferredAnchorFromRect({ x, y, width, height });
      preferredAnchorRef.current = anchor;
      if (persistAnchor) {
        savePreferredAnchor(id, anchor);
      }
      registerUiSnapTarget({
        id,
        isModalWithBackdrop,
        rect: { x, y, width, height },
      });
    },
    [id, isModalWithBackdrop, persistAnchor, measureCurrentDimensions]
  );

  const endDrag = useCallback(
    (finalPos?: { x: number; y: number }) => {
      isDraggingRef.current = false;
      lockXRef.current = null;
      lockYRef.current = null;
      clearUiSnapActiveDragSeams(id);

      const dims = measureCurrentDimensions();
      const x = finalPos?.x ?? activePosRef.current?.x ?? dims.x;
      const y = finalPos?.y ?? activePosRef.current?.y ?? dims.y;
      const anchor = computePreferredAnchorFromRect({
        x,
        y,
        width: dims.width,
        height: dims.height,
      });
      preferredAnchorRef.current = anchor;
      if (persistAnchor) {
        savePreferredAnchor(id, anchor);
      }
      registerUiSnapTarget({
        id,
        isModalWithBackdrop,
        rect: { x, y, width: dims.width, height: dims.height },
      });
    },
    [id, isModalWithBackdrop, persistAnchor, measureCurrentDimensions]
  );

  // Build inline style for flattening touching corners to 0px and painting subtle muted accent seam lines
  const { touchingEdges, flatCorners } = joinedState;
  const anyJoined =
    touchingEdges.top || touchingEdges.right || touchingEdges.bottom || touchingEdges.left;

  const seamShadows: string[] = [];
  if (touchingEdges.top) seamShadows.push('inset 0 1.5px 0 0 rgba(37, 99, 235, 0.55)');
  if (touchingEdges.bottom) seamShadows.push('inset 0 -1.5px 0 0 rgba(37, 99, 235, 0.55)');
  if (touchingEdges.left) seamShadows.push('inset 1.5px 0 0 0 rgba(37, 99, 235, 0.55)');
  if (touchingEdges.right) seamShadows.push('inset -1.5px 0 0 0 rgba(37, 99, 235, 0.55)');

  const joinedOutlineStyle: React.CSSProperties = anyJoined
    ? {
        ...(flatCorners.tl ? { borderTopLeftRadius: 0 } : {}),
        ...(flatCorners.tr ? { borderTopRightRadius: 0 } : {}),
        ...(flatCorners.br ? { borderBottomRightRadius: 0 } : {}),
        ...(flatCorners.bl ? { borderBottomLeftRadius: 0 } : {}),
        ...(seamShadows.length > 0 ? { boxShadow: seamShadows.join(', ') } : {}),
      }
    : {};

  return {
    renderedPos: activePos,
    setRenderedPos: setInternalPos,
    touchingEdges,
    flatCorners,
    beginDrag,
    applyDrag,
    endDrag,
    commitCurrentAnchor,
    joinedOutlineStyle,
  };
}
