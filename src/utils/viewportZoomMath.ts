/**
 * Shared pure zoom math helpers used by both the main PDF viewport (`useViewportZoomAndPan`)
 * and independent modal PDF viewports (`RevisionDateModal`) so wheel zoom sensitivity and
 * cursor-anchored zoom stay strictly in sync.
 */

export function computeWheelZoomScale(
  oldScale: number,
  deltaY: number,
  minScale: number,
  maxScale = 32.0
): number {
  const rawFactor = Math.exp(-deltaY * 0.0022);
  const factor = Math.max(0.75, Math.min(1.35, rawFactor));
  return Number(Math.max(minScale, Math.min(maxScale, oldScale * factor)).toFixed(3));
}

export interface CursorAnchoredNormalizedViewParams {
  curZoom: number;
  nextZoom: number;
  curNormCenterX: number;
  curNormCenterY: number;
  pageWidth: number;
  pageHeight: number;
  cursorOffsetX: number;
  cursorOffsetY: number;
}

export interface CursorAnchoredNormalizedViewResult {
  zoom: number;
  normCenterX: number;
  normCenterY: number;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.max(0, Math.min(1, value));
}

/**
 * Keeps the normalized page point directly beneath `(cursorOffsetX, cursorOffsetY)`
 * (in CSS pixels relative to the viewport center) anchored when zooming from `curZoom`
 * to `nextZoom`, clamping `normCenterX` and `normCenterY` to `[0, 1]`.
 */
export function computeCursorAnchoredNormalizedView(
  params: CursorAnchoredNormalizedViewParams
): CursorAnchoredNormalizedViewResult {
  const {
    curZoom,
    nextZoom,
    curNormCenterX,
    curNormCenterY,
    pageWidth,
    pageHeight,
    cursorOffsetX,
    cursorOffsetY,
  } = params;

  const oldW = Math.max(1, pageWidth * curZoom);
  const oldH = Math.max(1, pageHeight * curZoom);
  const newW = Math.max(1, pageWidth * nextZoom);
  const newH = Math.max(1, pageHeight * nextZoom);

  const pagePtNormX = curNormCenterX + cursorOffsetX / oldW;
  const pagePtNormY = curNormCenterY + cursorOffsetY / oldH;

  return {
    zoom: nextZoom,
    normCenterX: clamp01(pagePtNormX - cursorOffsetX / newW),
    normCenterY: clamp01(pagePtNormY - cursorOffsetY / newH),
  };
}
