export interface UiSnapSettings {
  uiSnapEnabled: boolean;
  uiSnapRadiusPx: number;
}

export const UI_SNAP_SETTINGS_STORAGE_KEY = 'hezpdf_ui_snap_settings';
export const UI_SNAP_ANCHORS_STORAGE_KEY = 'hezpdf_ui_snap_anchors_v1';

export const DEFAULT_UI_SNAP_SETTINGS: UiSnapSettings = {
  uiSnapEnabled: true,
  uiSnapRadiusPx: 10,
};

export interface UiSnapRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface UiSnapRegisteredTarget {
  id: string;
  rect: UiSnapRect;
  isModalWithBackdrop: boolean;
}

export interface UiSnapSeamSegment {
  orientation: 'v' | 'h';
  pos: number;
  start: number;
  end: number;
}

export interface UiTouchingEdges {
  top: boolean;
  right: boolean;
  bottom: boolean;
  left: boolean;
}

export interface UiFlatCorners {
  tl: boolean;
  tr: boolean;
  br: boolean;
  bl: boolean;
}

export interface UiPreferredAnchor {
  anchorX: 'left' | 'right';
  anchorY: 'top' | 'bottom';
  offsetX: number;
  offsetY: number;
}

export interface UiAxisSnapLock {
  snappedPos: number;
  targetEdge: 'min' | 'max';
  targetLinePos: number;
  perpStart: number;
  perpEnd: number;
}

const TOUCH_TOLERANCE_PX = 1;
const PERP_NEAR_TOUCH_TOLERANCE_PX = 8;
const HYSTERESIS_EXTRA_PX = 8;

const targets = new Map<string, UiSnapRegisteredTarget>();
let activeDragState: {
  id: string;
  seams: UiSnapSeamSegment[];
} | null = null;

const listeners = new Set<() => void>();
const settingsListeners = new Set<(settings: UiSnapSettings) => void>();

let cachedSettings: UiSnapSettings | null = null;

function clampRadius(val: unknown): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    return DEFAULT_UI_SNAP_SETTINGS.uiSnapRadiusPx;
  }
  return Math.round(Math.max(4, Math.min(24, val)));
}

export function loadUiSnapSettings(): UiSnapSettings {
  if (cachedSettings) return cachedSettings;
  if (typeof window === 'undefined' || !window.localStorage) {
    cachedSettings = { ...DEFAULT_UI_SNAP_SETTINGS };
    return cachedSettings;
  }
  try {
    const raw = window.localStorage.getItem(UI_SNAP_SETTINGS_STORAGE_KEY);
    if (!raw) {
      cachedSettings = { ...DEFAULT_UI_SNAP_SETTINGS };
      return cachedSettings;
    }
    const parsed = JSON.parse(raw) as Partial<UiSnapSettings>;
    cachedSettings = {
      uiSnapEnabled:
        typeof parsed.uiSnapEnabled === 'boolean'
          ? parsed.uiSnapEnabled
          : DEFAULT_UI_SNAP_SETTINGS.uiSnapEnabled,
      uiSnapRadiusPx: clampRadius(parsed.uiSnapRadiusPx),
    };
    return cachedSettings;
  } catch {
    cachedSettings = { ...DEFAULT_UI_SNAP_SETTINGS };
    return cachedSettings;
  }
}

export function saveUiSnapSettings(next: Partial<UiSnapSettings>): UiSnapSettings {
  const current = loadUiSnapSettings();
  const updated: UiSnapSettings = {
    uiSnapEnabled:
      typeof next.uiSnapEnabled === 'boolean' ? next.uiSnapEnabled : current.uiSnapEnabled,
    uiSnapRadiusPx:
      next.uiSnapRadiusPx !== undefined ? clampRadius(next.uiSnapRadiusPx) : current.uiSnapRadiusPx,
  };
  cachedSettings = updated;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(UI_SNAP_SETTINGS_STORAGE_KEY, JSON.stringify(updated));
    }
  } catch {
    // ignore storage quota errors
  }
  for (const fn of settingsListeners) {
    fn(updated);
  }
  notifyListeners();
  return updated;
}

export function subscribeUiSnapSettings(fn: (settings: UiSnapSettings) => void): () => void {
  settingsListeners.add(fn);
  return () => {
    settingsListeners.delete(fn);
  };
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === UI_SNAP_SETTINGS_STORAGE_KEY || e.key === null) {
      cachedSettings = null;
      const fresh = loadUiSnapSettings();
      for (const fn of settingsListeners) {
        fn(fresh);
      }
      notifyListeners();
    }
  });
}

function notifyListeners(): void {
  for (const fn of listeners) {
    fn();
  }
}

export function subscribeUiSnapRegistry(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function getViewportAndRibbonBounds(): {
  vw: number;
  vh: number;
  ribbonBottom: number;
} {
  if (typeof window === 'undefined') {
    return { vw: 1280, vh: 800, ribbonBottom: 0 };
  }
  const vw = Math.max(1, window.innerWidth);
  const vh = Math.max(1, window.innerHeight);
  let ribbonBottom = 0;
  if (typeof document !== 'undefined') {
    const ribbonEl = document.querySelector<HTMLElement>('[data-ui-snap-ribbon]');
    if (ribbonEl) {
      const rect = ribbonEl.getBoundingClientRect();
      if (rect.height > 0 && rect.bottom > 0 && rect.bottom < vh) {
        ribbonBottom = Math.round(rect.bottom);
      }
    }
  }
  return { vw, vh, ribbonBottom };
}

export const OFFSCREEN_GRABBER_MIN_X_PX = 80;
export const OFFSCREEN_GRABBER_MIN_TOP_PX = 44;
export const BOTTOM_VIEWPORT_MARGIN_PX = 8;

export const COMPACT_MODAL_RIBBON_GAP_PX = 12;
export const BOTTOM_DOCKED_THRESHOLD_RATIO = 0.8;

export function clampYToFitBottomViewport(
  y: number,
  height: number,
  vh = typeof window !== 'undefined' ? window.innerHeight : 800
): number {
  const safeH = Math.max(1, height);
  if (y + safeH > vh - BOTTOM_VIEWPORT_MARGIN_PX) {
    return Math.round(Math.max(0, vh - safeH - BOTTOM_VIEWPORT_MARGIN_PX));
  }
  return Math.round(Math.max(0, y));
}

export function computeTopCenterModalPosition(
  width: number,
  height: number,
  isBottomDocked = false
): { x: number; y: number } {
  const { vw, vh, ribbonBottom } = getViewportAndRibbonBounds();
  const rawX = Math.round((vw - width) / 2);
  const maxX = Math.max(8, vw - width - 8);
  const x = Math.round(Math.max(8, Math.min(maxX, rawX)));
  if (isBottomDocked) {
    return {
      x,
      y: Math.round(Math.max(0, ribbonBottom)),
    };
  }
  const targetY = Math.round(ribbonBottom + COMPACT_MODAL_RIBBON_GAP_PX);
  return {
    x,
    y: clampYToFitBottomViewport(targetY, height, vh),
  };
}

export function getOffscreenGrabberBounds(
  width: number,
  height: number
): { minX: number; maxX: number; minY: number; maxY: number } {
  const { vw, vh } = getViewportAndRibbonBounds();
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const visibleGrabX = Math.min(safeW, OFFSCREEN_GRABBER_MIN_X_PX);
  const minX = -(safeW - visibleGrabX);
  const maxX = Math.max(minX, vw - visibleGrabX);
  const minY = 0;
  const visibleGrabTop = Math.min(safeH, OFFSCREEN_GRABBER_MIN_TOP_PX);
  const maxY = Math.max(minY, vh - visibleGrabTop);
  return { minX, maxX, minY, maxY };
}

export function registerUiSnapTarget(target: UiSnapRegisteredTarget): void {
  const existing = targets.get(target.id);
  const r = target.rect;
  if (
    existing &&
    existing.isModalWithBackdrop === target.isModalWithBackdrop &&
    Math.abs(existing.rect.x - r.x) < 0.25 &&
    Math.abs(existing.rect.y - r.y) < 0.25 &&
    Math.abs(existing.rect.width - r.width) < 0.25 &&
    Math.abs(existing.rect.height - r.height) < 0.25
  ) {
    return;
  }
  targets.set(target.id, {
    id: target.id,
    isModalWithBackdrop: target.isModalWithBackdrop,
    rect: {
      x: Math.round(r.x),
      y: Math.round(r.y),
      width: Math.max(1, Math.round(r.width)),
      height: Math.max(1, Math.round(r.height)),
    },
  });
  notifyListeners();
}

export function unregisterUiSnapTarget(id: string): void {
  const removed = targets.delete(id);
  if (activeDragState?.id === id) {
    activeDragState = null;
    notifyListeners();
    return;
  }
  if (removed) {
    notifyListeners();
  }
}

export function setUiSnapActiveDragSeams(id: string, seams: UiSnapSeamSegment[]): void {
  activeDragState = { id, seams };
  notifyListeners();
}

export function clearUiSnapActiveDragSeams(id?: string): void {
  if (!activeDragState) return;
  if (id && activeDragState.id !== id) return;
  activeDragState = null;
  notifyListeners();
}

export function getUiSnapActiveDragSeams(): UiSnapSeamSegment[] {
  return activeDragState ? activeDragState.seams : [];
}

export function getRegisteredUiSnapTargets(): UiSnapRegisteredTarget[] {
  return Array.from(targets.values());
}

interface CandidateLine {
  linePos: number;
  draggedEdge: 'min' | 'max'; // 'min' = left/top, 'max' = right/bottom
  snappedOrigin: number;
  perpStart: number;
  perpEnd: number;
  distance: number;
}

function buildXCandidateLines(params: {
  id: string;
  rawX: number;
  rawY: number;
  width: number;
  height: number;
  isModalWithBackdrop: boolean;
  vw: number;
  vh: number;
  ribbonBottom: number;
}): CandidateLine[] {
  const { id, rawX, rawY, width, height, isModalWithBackdrop, vw, vh, ribbonBottom } = params;
  const out: CandidateLine[] = [];
  const rawLeft = rawX;
  const rawRight = rawX + width;
  const dragTop = rawY;
  const dragBottom = rawY + height;

  // Viewport left & right edges
  out.push({
    linePos: 0,
    draggedEdge: 'min',
    snappedOrigin: 0,
    perpStart: 0,
    perpEnd: vh,
    distance: Math.abs(rawLeft - 0),
  });
  out.push({
    linePos: vw,
    draggedEdge: 'max',
    snappedOrigin: vw - width,
    perpStart: 0,
    perpEnd: vh,
    distance: Math.abs(rawRight - vw),
  });

  if (isModalWithBackdrop) {
    return out;
  }

  for (const peer of targets.values()) {
    if (peer.id === id) continue;
    const pLeft = peer.rect.x;
    const pRight = peer.rect.x + peer.rect.width;
    const pTop = peer.rect.y;
    const pBottom = peer.rect.y + peer.rect.height;

    const overlapStart = Math.max(dragTop, pTop);
    const overlapEnd = Math.min(dragBottom, pBottom);
    const perpOverlapsOrNearlyTouches = overlapEnd >= overlapStart - PERP_NEAR_TOUCH_TOLERANCE_PX;

    if (perpOverlapsOrNearlyTouches) {
      // Opposite edges flush at 0px gap: dragged left <-> peer right, dragged right <-> peer left
      out.push({
        linePos: pRight,
        draggedEdge: 'min',
        snappedOrigin: pRight,
        perpStart: pTop,
        perpEnd: pBottom,
        distance: Math.abs(rawLeft - pRight),
      });
      out.push({
        linePos: pLeft,
        draggedEdge: 'max',
        snappedOrigin: pLeft - width,
        perpStart: pTop,
        perpEnd: pBottom,
        distance: Math.abs(rawRight - pLeft),
      });
    }

    // Matching edges flush (left <-> left, right <-> right) when vertically adjacent or overlapping
    const verticalGap = Math.max(0, overlapStart - overlapEnd);
    if (verticalGap <= 24) {
      const spanStart = Math.min(dragTop, pTop);
      const spanEnd = Math.max(dragBottom, pBottom);
      out.push({
        linePos: pLeft,
        draggedEdge: 'min',
        snappedOrigin: pLeft,
        perpStart: spanStart,
        perpEnd: spanEnd,
        distance: Math.abs(rawLeft - pLeft),
      });
      out.push({
        linePos: pRight,
        draggedEdge: 'max',
        snappedOrigin: pRight - width,
        perpStart: spanStart,
        perpEnd: spanEnd,
        distance: Math.abs(rawRight - pRight),
      });
    }
  }

  return out;
}

function buildYCandidateLines(params: {
  id: string;
  rawX: number;
  rawY: number;
  width: number;
  height: number;
  isModalWithBackdrop: boolean;
  vw: number;
  vh: number;
  ribbonBottom: number;
  suppressViewportBottomSnap?: boolean;
}): CandidateLine[] {
  const {
    id,
    rawX,
    rawY,
    width,
    height,
    isModalWithBackdrop,
    vw,
    vh,
    ribbonBottom,
    suppressViewportBottomSnap = false,
  } = params;
  const out: CandidateLine[] = [];
  const rawTop = rawY;
  const rawBottom = rawY + height;
  const dragLeft = rawX;
  const dragRight = rawX + width;

  // Top ribbon bottom edge (soft magnetic snap line), viewport top=0, & viewport bottom edge
  out.push({
    linePos: ribbonBottom,
    draggedEdge: 'min',
    snappedOrigin: ribbonBottom,
    perpStart: 0,
    perpEnd: vw,
    distance: Math.abs(rawTop - ribbonBottom),
  });
  if (ribbonBottom > 0) {
    out.push({
      linePos: 0,
      draggedEdge: 'min',
      snappedOrigin: 0,
      perpStart: 0,
      perpEnd: vw,
      distance: Math.abs(rawTop - 0),
    });
  }
  if (!suppressViewportBottomSnap) {
    out.push({
      linePos: vh,
      draggedEdge: 'max',
      snappedOrigin: vh - height,
      perpStart: 0,
      perpEnd: vw,
      distance: Math.abs(rawBottom - vh),
    });
  }

  if (isModalWithBackdrop) {
    return out;
  }

  for (const peer of targets.values()) {
    if (peer.id === id) continue;
    const pLeft = peer.rect.x;
    const pRight = peer.rect.x + peer.rect.width;
    const pTop = peer.rect.y;
    const pBottom = peer.rect.y + peer.rect.height;

    const overlapStart = Math.max(dragLeft, pLeft);
    const overlapEnd = Math.min(dragRight, pRight);
    const perpOverlapsOrNearlyTouches = overlapEnd >= overlapStart - PERP_NEAR_TOUCH_TOLERANCE_PX;

    if (perpOverlapsOrNearlyTouches) {
      // Opposite edges flush at 0px gap: dragged top <-> peer bottom, dragged bottom <-> peer top
      out.push({
        linePos: pBottom,
        draggedEdge: 'min',
        snappedOrigin: pBottom,
        perpStart: pLeft,
        perpEnd: pRight,
        distance: Math.abs(rawTop - pBottom),
      });
      out.push({
        linePos: pTop,
        draggedEdge: 'max',
        snappedOrigin: pTop - height,
        perpStart: pLeft,
        perpEnd: pRight,
        distance: Math.abs(rawBottom - pTop),
      });
    }

    // Matching edges flush (top <-> top, bottom <-> bottom) when horizontally adjacent or overlapping
    const horizontalGap = Math.max(0, overlapStart - overlapEnd);
    if (horizontalGap <= 24) {
      const spanStart = Math.min(dragLeft, pLeft);
      const spanEnd = Math.max(dragRight, pRight);
      out.push({
        linePos: pTop,
        draggedEdge: 'min',
        snappedOrigin: pTop,
        perpStart: spanStart,
        perpEnd: spanEnd,
        distance: Math.abs(rawTop - pTop),
      });
      out.push({
        linePos: pBottom,
        draggedEdge: 'max',
        snappedOrigin: pBottom - height,
        perpStart: spanStart,
        perpEnd: spanEnd,
        distance: Math.abs(rawBottom - pBottom),
      });
    }
  }

  return out;
}

export function computeActiveSeamsForRect(
  id: string,
  rect: UiSnapRect,
  isModalWithBackdrop: boolean
): UiSnapSeamSegment[] {
  const { vw, vh, ribbonBottom } = getViewportAndRibbonBounds();
  const seams: UiSnapSeamSegment[] = [];
  const left = rect.x;
  const right = rect.x + rect.width;
  const top = rect.y;
  const bottom = rect.y + rect.height;

  // Viewport seams
  if (Math.abs(left - 0) <= TOUCH_TOLERANCE_PX) {
    seams.push({ orientation: 'v', pos: 0, start: top, end: bottom });
  }
  if (Math.abs(right - vw) <= TOUCH_TOLERANCE_PX) {
    seams.push({ orientation: 'v', pos: vw, start: top, end: bottom });
  }
  if (Math.abs(top - ribbonBottom) <= TOUCH_TOLERANCE_PX) {
    seams.push({ orientation: 'h', pos: ribbonBottom, start: left, end: right });
  } else if (ribbonBottom > 0 && Math.abs(top - 0) <= TOUCH_TOLERANCE_PX) {
    seams.push({ orientation: 'h', pos: 0, start: left, end: right });
  }
  if (Math.abs(bottom - vh) <= TOUCH_TOLERANCE_PX) {
    seams.push({ orientation: 'h', pos: vh, start: left, end: right });
  }

  if (isModalWithBackdrop) {
    return seams;
  }

  for (const peer of targets.values()) {
    if (peer.id === id) continue;
    const pLeft = peer.rect.x;
    const pRight = peer.rect.x + peer.rect.width;
    const pTop = peer.rect.y;
    const pBottom = peer.rect.y + peer.rect.height;

    // Vertical seam (dragged left == peer right OR dragged right == peer left OR matching left/right when touching vertically)
    const vOverlapStart = Math.max(top, pTop);
    const vOverlapEnd = Math.min(bottom, pBottom);
    if (vOverlapEnd > vOverlapStart) {
      if (Math.abs(left - pRight) <= TOUCH_TOLERANCE_PX) {
        seams.push({
          orientation: 'v',
          pos: pRight,
          start: vOverlapStart,
          end: vOverlapEnd,
        });
      }
      if (Math.abs(right - pLeft) <= TOUCH_TOLERANCE_PX) {
        seams.push({
          orientation: 'v',
          pos: pLeft,
          start: vOverlapStart,
          end: vOverlapEnd,
        });
      }
    }

    // Horizontal seam (dragged top == peer bottom OR dragged bottom == peer top)
    const hOverlapStart = Math.max(left, pLeft);
    const hOverlapEnd = Math.min(right, pRight);
    if (hOverlapEnd > hOverlapStart) {
      if (Math.abs(top - pBottom) <= TOUCH_TOLERANCE_PX) {
        seams.push({
          orientation: 'h',
          pos: pBottom,
          start: hOverlapStart,
          end: hOverlapEnd,
        });
      }
      if (Math.abs(bottom - pTop) <= TOUCH_TOLERANCE_PX) {
        seams.push({
          orientation: 'h',
          pos: pTop,
          start: hOverlapStart,
          end: hOverlapEnd,
        });
      }
    }
  }

  return seams;
}

export function computeDragSnapPosition(params: {
  id: string;
  rawX: number;
  rawY: number;
  width: number;
  height: number;
  isModalWithBackdrop: boolean;
  ctrlKey: boolean;
  prevLockX: UiAxisSnapLock | null;
  prevLockY: UiAxisSnapLock | null;
  suppressViewportBottomSnap?: boolean;
}): {
  x: number;
  y: number;
  lockX: UiAxisSnapLock | null;
  lockY: UiAxisSnapLock | null;
  seams: UiSnapSeamSegment[];
} {
  const {
    id,
    rawX,
    rawY,
    width,
    height,
    isModalWithBackdrop,
    ctrlKey,
    prevLockX,
    prevLockY,
    suppressViewportBottomSnap = false,
  } = params;

  const settings = loadUiSnapSettings();
  const { vw, vh, ribbonBottom } = getViewportAndRibbonBounds();
  const { minX, maxX, minY, maxY } = getOffscreenGrabberBounds(width, height);

  // Windows off-screen grabber rule: edge snap locks flush first; pushing past breakaway
  // hysteresis allows partial off-screen placement while keeping a reachable grabber.
  const clampX = (xVal: number) => Math.round(Math.max(minX, Math.min(maxX, xVal)));
  const clampY = (yVal: number) => Math.round(Math.max(minY, Math.min(maxY, yVal)));

  if (!settings.uiSnapEnabled || ctrlKey) {
    return {
      x: clampX(rawX),
      y: clampY(rawY),
      lockX: null,
      lockY: null,
      seams: [],
    };
  }

  const radius = settings.uiSnapRadiusPx;
  const releaseRadius = radius + HYSTERESIS_EXTRA_PX;

  // 1. Evaluate X axis with hysteresis
  let nextLockX: UiAxisSnapLock | null = null;
  let snappedX = rawX;

  if (prevLockX) {
    const rawEdgePos = prevLockX.targetEdge === 'min' ? rawX : rawX + width;
    const distFromLockedLine = Math.abs(rawEdgePos - prevLockX.targetLinePos);
    const perpStillValid =
      rawY + height >= prevLockX.perpStart - PERP_NEAR_TOUCH_TOLERANCE_PX &&
      rawY <= prevLockX.perpEnd + PERP_NEAR_TOUCH_TOLERANCE_PX;
    if (distFromLockedLine <= releaseRadius && perpStillValid) {
      nextLockX = prevLockX;
      snappedX = prevLockX.snappedPos;
    }
  }

  if (!nextLockX) {
    const xCandidates = buildXCandidateLines({
      id,
      rawX,
      rawY,
      width,
      height,
      isModalWithBackdrop,
      vw,
      vh,
      ribbonBottom,
    });
    let best: CandidateLine | null = null;
    for (const c of xCandidates) {
      if (c.distance <= radius && (!best || c.distance < best.distance)) {
        best = c;
      }
    }
    if (best) {
      snappedX = best.snappedOrigin;
      nextLockX = {
        snappedPos: best.snappedOrigin,
        targetEdge: best.draggedEdge,
        targetLinePos: best.linePos,
        perpStart: best.perpStart,
        perpEnd: best.perpEnd,
      };
    }
  }

  // 2. Evaluate Y axis (using snappedX for accurate horizontal overlap) with hysteresis
  let nextLockY: UiAxisSnapLock | null = null;
  let snappedY = rawY;

  if (
    prevLockY &&
    !(suppressViewportBottomSnap && prevLockY.targetEdge === 'max' && prevLockY.targetLinePos === vh)
  ) {
    const rawEdgePos = prevLockY.targetEdge === 'min' ? rawY : rawY + height;
    const distFromLockedLine = Math.abs(rawEdgePos - prevLockY.targetLinePos);
    const perpStillValid =
      snappedX + width >= prevLockY.perpStart - PERP_NEAR_TOUCH_TOLERANCE_PX &&
      snappedX <= prevLockY.perpEnd + PERP_NEAR_TOUCH_TOLERANCE_PX;
    if (distFromLockedLine <= releaseRadius && perpStillValid) {
      nextLockY = prevLockY;
      snappedY = prevLockY.snappedPos;
    }
  }

  if (!nextLockY) {
    const yCandidates = buildYCandidateLines({
      id,
      rawX: snappedX,
      rawY,
      width,
      height,
      isModalWithBackdrop,
      vw,
      vh,
      ribbonBottom,
      suppressViewportBottomSnap,
    });
    let best: CandidateLine | null = null;
    for (const c of yCandidates) {
      if (c.distance <= radius && (!best || c.distance < best.distance)) {
        best = c;
      }
    }
    if (best) {
      snappedY = best.snappedOrigin;
      nextLockY = {
        snappedPos: best.snappedOrigin,
        targetEdge: best.draggedEdge,
        targetLinePos: best.linePos,
        perpStart: best.perpStart,
        perpEnd: best.perpEnd,
      };
    }
  }

  const finalX = clampX(snappedX);
  const finalY = clampY(snappedY);
  const finalRect: UiSnapRect = { x: finalX, y: finalY, width, height };
  const seams =
    nextLockX || nextLockY
      ? computeActiveSeamsForRect(id, finalRect, isModalWithBackdrop)
      : [];

  return {
    x: finalX,
    y: finalY,
    lockX: nextLockX,
    lockY: nextLockY,
    seams,
  };
}

/**
 * Gentle snap on open: if an already-open peer is within `uiSnapRadiusPx`,
 * nudge the rendered position flush to 0px without flying across the screen.
 */
export function computeGentleOpenNudge(params: {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  isModalWithBackdrop: boolean;
}): { x: number; y: number } {
  const { id, x, y, width, height, isModalWithBackdrop } = params;
  const settings = loadUiSnapSettings();
  if (!settings.uiSnapEnabled || isModalWithBackdrop) {
    return { x, y };
  }

  const radius = settings.uiSnapRadiusPx;
  let nextX = x;
  let nextY = y;

  let bestXDist = radius + 0.001;
  let bestYDist = radius + 0.001;

  for (const peer of targets.values()) {
    if (peer.id === id) continue;
    const pLeft = peer.rect.x;
    const pRight = peer.rect.x + peer.rect.width;
    const pTop = peer.rect.y;
    const pBottom = peer.rect.y + peer.rect.height;

    const vOverlapStart = Math.max(y, pTop);
    const vOverlapEnd = Math.min(y + height, pBottom);
    if (vOverlapEnd >= vOverlapStart - PERP_NEAR_TOUCH_TOLERANCE_PX) {
      const distLeftToRight = Math.abs(x - pRight);
      if (distLeftToRight < bestXDist) {
        bestXDist = distLeftToRight;
        nextX = pRight;
      }
      const distRightToLeft = Math.abs(x + width - pLeft);
      if (distRightToLeft < bestXDist) {
        bestXDist = distRightToLeft;
        nextX = pLeft - width;
      }
    }

    const hOverlapStart = Math.max(nextX, pLeft);
    const hOverlapEnd = Math.min(nextX + width, pRight);
    if (hOverlapEnd >= hOverlapStart - PERP_NEAR_TOUCH_TOLERANCE_PX) {
      const distTopToBottom = Math.abs(y - pBottom);
      if (distTopToBottom < bestYDist) {
        bestYDist = distTopToBottom;
        nextY = pBottom;
      }
      const distBottomToTop = Math.abs(y + height - pTop);
      if (distBottomToTop < bestYDist) {
        bestYDist = distBottomToTop;
        nextY = pTop - height;
      }
    }
  }

  const { vh } = getViewportAndRibbonBounds();
  const { minX, maxX, minY, maxY } = getOffscreenGrabberBounds(width, height);
  const clampedY = Math.round(Math.max(minY, Math.min(maxY, nextY)));
  return {
    x: Math.round(Math.max(minX, Math.min(maxX, nextX))),
    y: clampYToFitBottomViewport(clampedY, height, vh),
  };
}

/**
 * Persistent joined cue after drop: returns which edges & corners of panel `id`
 * are currently within <= 1px of a flush 0px seam with another mounted panel.
 */
export function computeJoinedStateForTarget(id: string): {
  touchingEdges: UiTouchingEdges;
  flatCorners: UiFlatCorners;
} {
  const empty = {
    touchingEdges: { top: false, right: false, bottom: false, left: false },
    flatCorners: { tl: false, tr: false, br: false, bl: false },
  };
  const settings = loadUiSnapSettings();
  if (!settings.uiSnapEnabled) return empty;

  const self = targets.get(id);
  if (!self || self.isModalWithBackdrop) return empty;

  const left = self.rect.x;
  const right = self.rect.x + self.rect.width;
  const top = self.rect.y;
  const bottom = self.rect.y + self.rect.height;

  const touchingEdges: UiTouchingEdges = {
    top: false,
    right: false,
    bottom: false,
    left: false,
  };
  const flatCorners: UiFlatCorners = {
    tl: false,
    tr: false,
    br: false,
    bl: false,
  };

  for (const peer of targets.values()) {
    if (peer.id === id || peer.isModalWithBackdrop) continue;
    const pLeft = peer.rect.x;
    const pRight = peer.rect.x + peer.rect.width;
    const pTop = peer.rect.y;
    const pBottom = peer.rect.y + peer.rect.height;

    const vOverlapStart = Math.max(top, pTop);
    const vOverlapEnd = Math.min(bottom, pBottom);
    if (vOverlapEnd - vOverlapStart > 2) {
      // Self left touches peer right
      if (Math.abs(left - pRight) <= TOUCH_TOLERANCE_PX) {
        touchingEdges.left = true;
        if (top >= pTop - TOUCH_TOLERANCE_PX && top <= pBottom + TOUCH_TOLERANCE_PX) {
          flatCorners.tl = true;
        }
        if (bottom >= pTop - TOUCH_TOLERANCE_PX && bottom <= pBottom + TOUCH_TOLERANCE_PX) {
          flatCorners.bl = true;
        }
      }
      // Self right touches peer left
      if (Math.abs(right - pLeft) <= TOUCH_TOLERANCE_PX) {
        touchingEdges.right = true;
        if (top >= pTop - TOUCH_TOLERANCE_PX && top <= pBottom + TOUCH_TOLERANCE_PX) {
          flatCorners.tr = true;
        }
        if (bottom >= pTop - TOUCH_TOLERANCE_PX && bottom <= pBottom + TOUCH_TOLERANCE_PX) {
          flatCorners.br = true;
        }
      }
    }

    const hOverlapStart = Math.max(left, pLeft);
    const hOverlapEnd = Math.min(right, pRight);
    if (hOverlapEnd - hOverlapStart > 2) {
      // Self top touches peer bottom
      if (Math.abs(top - pBottom) <= TOUCH_TOLERANCE_PX) {
        touchingEdges.top = true;
        if (left >= pLeft - TOUCH_TOLERANCE_PX && left <= pRight + TOUCH_TOLERANCE_PX) {
          flatCorners.tl = true;
        }
        if (right >= pLeft - TOUCH_TOLERANCE_PX && right <= pRight + TOUCH_TOLERANCE_PX) {
          flatCorners.tr = true;
        }
      }
      // Self bottom touches peer top
      if (Math.abs(bottom - pTop) <= TOUCH_TOLERANCE_PX) {
        touchingEdges.bottom = true;
        if (left >= pLeft - TOUCH_TOLERANCE_PX && left <= pRight + TOUCH_TOLERANCE_PX) {
          flatCorners.bl = true;
        }
        if (right >= pLeft - TOUCH_TOLERANCE_PX && right <= pRight + TOUCH_TOLERANCE_PX) {
          flatCorners.br = true;
        }
      }
    }
  }

  return { touchingEdges, flatCorners };
}

// Window-Resize Anchor Memory persistence ("Push In, Bounce Back Out")
function readAllSavedAnchors(): Record<string, UiPreferredAnchor> {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(UI_SNAP_ANCHORS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, UiPreferredAnchor>) : {};
  } catch {
    return {};
  }
}

export function loadPreferredAnchor(id: string): UiPreferredAnchor | null {
  const all = readAllSavedAnchors();
  const entry = all[id];
  if (
    !entry ||
    (entry.anchorX !== 'left' && entry.anchorX !== 'right') ||
    (entry.anchorY !== 'top' && entry.anchorY !== 'bottom') ||
    typeof entry.offsetX !== 'number' ||
    !Number.isFinite(entry.offsetX) ||
    typeof entry.offsetY !== 'number' ||
    !Number.isFinite(entry.offsetY)
  ) {
    return null;
  }
  return entry;
}

export function savePreferredAnchor(id: string, anchor: UiPreferredAnchor): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const all = readAllSavedAnchors();
    all[id] = {
      anchorX: anchor.anchorX,
      anchorY: anchor.anchorY,
      offsetX: Math.round(anchor.offsetX),
      offsetY: Math.round(anchor.offsetY),
    };
    window.localStorage.setItem(UI_SNAP_ANCHORS_STORAGE_KEY, JSON.stringify(all));
  } catch {
    // ignore storage errors
  }
}

export function computePreferredAnchorFromRect(rect: UiSnapRect): UiPreferredAnchor {
  const { vw, vh } = getViewportAndRibbonBounds();
  const distLeft = rect.x;
  const distRight = vw - (rect.x + rect.width);
  const anchorX: 'left' | 'right' = distRight < distLeft ? 'right' : 'left';
  const offsetX = anchorX === 'left' ? distLeft : distRight;

  const distTop = rect.y;
  const distBottom = vh - (rect.y + rect.height);
  const anchorY: 'top' | 'bottom' = distBottom < distTop ? 'bottom' : 'top';
  const offsetY = anchorY === 'top' ? distTop : distBottom;

  return {
    anchorX,
    anchorY,
    offsetX: Math.round(offsetX),
    offsetY: Math.round(offsetY),
  };
}

export function resolvePositionFromPreferredAnchor(
  anchor: UiPreferredAnchor,
  width: number,
  height: number
): { x: number; y: number } {
  const { vw, vh } = getViewportAndRibbonBounds();
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const { minX, maxX, minY, maxY } = getOffscreenGrabberBounds(safeW, safeH);

  const rawX = anchor.anchorX === 'left' ? anchor.offsetX : vw - safeW - anchor.offsetX;
  const rawY = anchor.anchorY === 'top' ? anchor.offsetY : vh - safeH - anchor.offsetY;

  // Push panels inward when the window shrinks so they never become unreachable,
  // and bounce back out to preferredAnchor when expanded. Preserve intentional
  // partial off-screen placement (negative offset) within grabber bounds.
  const maxFitY = Math.max(minY, vh - safeH - BOTTOM_VIEWPORT_MARGIN_PX);
  const clampedX =
    anchor.offsetX >= 0 && vw >= safeW
      ? Math.max(0, Math.min(vw - safeW, rawX))
      : Math.max(minX, Math.min(maxX, rawX));
  const clampedY =
    anchor.offsetY >= 0
      ? Math.max(minY, Math.min(maxFitY, rawY))
      : Math.max(minY, Math.min(maxY, rawY));

  return {
    x: Math.round(clampedX),
    y: clampYToFitBottomViewport(Math.round(clampedY), safeH, vh),
  };
}
