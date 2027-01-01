/**
 * Pure WYSIWYG geometry and CSS line-box layout helpers for Flat PDF inline text editing.
 * Single source of truth mirroring src/utils/typewriterLayout.ts so single-line and
 * joined-paragraph inline <textarea> editors align 1:1 with PDF ink vertically and horizontally.
 */

export interface FlatCssFontMetrics {
  fontBoundingBoxAscent: number;
  fontBoundingBoxDescent: number;
  actualBoundingBoxAscent: number;
  topLeadingPx: number;
  leftSideBearingPx: number;
}

export interface FlatTextLineMeasurement {
  maxGlyphWidthPx: number;
  maxInkWidthPx: number;
  maxLineCharCount: number;
}

export interface FlatInlineTopParams {
  baselineYNorm?: number | null;
  origTopPx: number;
  heightPx: number;
  lineHeightPx: number;
  metrics: FlatCssFontMetrics;
  borderTopPx?: number;
  paddingTopPx?: number;
}

export interface FlatPreviewScaleParams {
  originalText: string;
  origWidthPx: number;
  cssFontSpec: string;
  letterSpacingPx: number;
  availableVisualWidthPx?: number;
  resetScaleX?: boolean;
}

export interface FlatInlineHorizontalLayoutParams {
  origLeftPx: number;
  origWidthPx: number;
  pageWidthPx: number;
  align: 'left' | 'center' | 'right';
  fontSizePx: number;
  leftSideBearingPx: number;
  previewScaleX: number;
  cssLetterSpacingPx: number;
  desiredVisualWidthPx: number;
  borderLeftPx?: number;
  borderRightPx?: number;
  paddingLeftPx?: number;
  paddingRightPx?: number;
}

export interface FlatInlineHorizontalLayoutResult {
  finalLeftPx: number;
  finalWidthPx: number;
  layoutLeftPx: number;
  layoutWidthPx: number;
  transformOrigin: 'left top' | 'center top' | 'right top';
}

let cachedMeasureCanvas: HTMLCanvasElement | null = null;
const MAX_FONT_METRICS_CACHE = 256;
const cssFontMetricsCache = new Map<string, FlatCssFontMetrics>();

function getMeasureCtx(): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  if (!cachedMeasureCanvas) {
    cachedMeasureCanvas = document.createElement('canvas');
  }
  return cachedMeasureCanvas.getContext('2d');
}

function countGraphemeUnits(line: string): number {
  return Array.from(line).length;
}

/**
 * Measures CSS font box ascent, descent, actual ink ascent, top leading, and left side-bearing
 * for a given CSS font spec using HTML5 Canvas 2D TextMetrics.
 */
export function measureFlatCssFontMetrics(
  cssFont: string,
  fontSizePx: number
): FlatCssFontMetrics {
  const cacheKey = `${cssFont}|${Math.round(fontSizePx * 4) / 4}`;
  const cached = cssFontMetricsCache.get(cacheKey);
  if (cached) return cached;

  const fallbackFontAscent = fontSizePx * 0.9;
  const fallbackFontDescent = fontSizePx * 0.25;
  const fallbackActualAscent = fontSizePx * 0.68;
  const fallbackTopLeading = fontSizePx * 0.22;
  const fallbackLeftBearing = Math.max(1, Math.min(2, fontSizePx * 0.08));

  let result: FlatCssFontMetrics = {
    fontBoundingBoxAscent: fallbackFontAscent,
    fontBoundingBoxDescent: fallbackFontDescent,
    actualBoundingBoxAscent: fallbackActualAscent,
    topLeadingPx: fallbackTopLeading,
    leftSideBearingPx: fallbackLeftBearing,
  };

  const ctx = getMeasureCtx();
  if (ctx) {
    ctx.font = cssFont;
    const m = ctx.measureText('Hg');
    const hasFontAscent =
      typeof m.fontBoundingBoxAscent === 'number' &&
      Number.isFinite(m.fontBoundingBoxAscent) &&
      m.fontBoundingBoxAscent > 0;
    const hasFontDescent =
      typeof m.fontBoundingBoxDescent === 'number' &&
      Number.isFinite(m.fontBoundingBoxDescent) &&
      m.fontBoundingBoxDescent >= 0;
    const hasActualAscent =
      typeof m.actualBoundingBoxAscent === 'number' &&
      Number.isFinite(m.actualBoundingBoxAscent) &&
      m.actualBoundingBoxAscent > 0;

    const fontBoundingBoxAscent = hasFontAscent ? m.fontBoundingBoxAscent : fallbackFontAscent;
    const fontBoundingBoxDescent = hasFontDescent ? m.fontBoundingBoxDescent : fallbackFontDescent;
    const actualBoundingBoxAscent = hasActualAscent
      ? m.actualBoundingBoxAscent
      : fallbackActualAscent;
    const topLeadingPx =
      hasFontAscent && hasActualAscent
        ? Math.max(0, fontBoundingBoxAscent - actualBoundingBoxAscent)
        : fallbackTopLeading;

    const mLeft = ctx.measureText('H');
    const rawLeftBearing =
      typeof mLeft.actualBoundingBoxLeft === 'number' &&
      Number.isFinite(mLeft.actualBoundingBoxLeft)
        ? -mLeft.actualBoundingBoxLeft
        : fallbackLeftBearing;
    const leftSideBearingPx = Math.max(
      1,
      Math.min(2.5, rawLeftBearing > 0 ? rawLeftBearing : fallbackLeftBearing)
    );

    result = {
      fontBoundingBoxAscent,
      fontBoundingBoxDescent,
      actualBoundingBoxAscent,
      topLeadingPx,
      leftSideBearingPx,
    };
  }

  if (cssFontMetricsCache.size >= MAX_FONT_METRICS_CACHE) {
    const firstKey = cssFontMetricsCache.keys().next().value;
    if (firstKey !== undefined) cssFontMetricsCache.delete(firstKey);
  }
  cssFontMetricsCache.set(cacheKey, result);
  return result;
}

/**
 * Exact vertical distance from the top edge of a CSS line box (content top of <textarea>)
 * down to the rendered font baseline. Matches getTypewriterBaselineOffsetPt in typewriterLayout.ts
 * by honoring both fontBoundingBoxAscent + fontBoundingBoxDescent and signed half-leading.
 */
export function computeFlatBaselineFromContentTopPx(
  lineHeightPx: number,
  metrics: FlatCssFontMetrics
): number {
  return (lineHeightPx + metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent) / 2;
}

/**
 * Computes the exact CSS `top` coordinate (in page overlay px) for a flat-edit inline <textarea>
 * so its rendered baseline aligns 1:1 with the PDF text baseline with zero vertical jump.
 */
export function computeFlatInlineTopPx(params: FlatInlineTopParams): number {
  const borderTopPx = params.borderTopPx ?? 0;
  const paddingTopPx = params.paddingTopPx ?? 0;
  if (typeof params.baselineYNorm === 'number' && Number.isFinite(params.baselineYNorm)) {
    const baselineFromContentTopPx = computeFlatBaselineFromContentTopPx(
      params.lineHeightPx,
      params.metrics
    );
    return (
      params.baselineYNorm * params.heightPx -
      baselineFromContentTopPx -
      borderTopPx -
      paddingTopPx
    );
  }
  const halfLeadingPx =
    (params.lineHeightPx -
      (params.metrics.fontBoundingBoxAscent + params.metrics.fontBoundingBoxDescent)) /
    2;
  return (
    params.origTopPx -
    params.metrics.topLeadingPx -
    halfLeadingPx -
    borderTopPx -
    paddingTopPx
  );
}

/**
 * Measures the widest line in `text` (splitting on `\n`), optionally adding PDF-style
 * inter-character tracking `(N - 1) * letterSpacingPx`.
 */
export function measureMaxTextLineWidthPx(
  text: string,
  cssFont: string,
  letterSpacingPx = 0
): number {
  const ctx = getMeasureCtx();
  if (!ctx) return 0;
  ctx.font = cssFont;
  const lines = text.split('\n');
  let maxW = 0;
  for (const line of lines) {
    const measured = ctx.measureText(line || ' ').width;
    const charCount = countGraphemeUnits(line);
    const extraSpacing =
      letterSpacingPx !== 0 && charCount > 1 ? (charCount - 1) * letterSpacingPx : 0;
    const total = measured + extraSpacing;
    if (total > maxW) maxW = total;
  }
  return maxW;
}

/**
 * Measures the widest line's untracked advance & tight ink widths and character count so glyph
 * scaling (`previewScaleX`) can be solved independently from PDF `Tc` tracking (`letterSpacingPx`)
 * without canvas side-bearings falsely triggering horizontal squeezing.
 */
export function measureWidestUntrackedLine(
  text: string,
  cssFont: string,
  letterSpacingPx = 0
): FlatTextLineMeasurement {
  const ctx = getMeasureCtx();
  if (!ctx) return { maxGlyphWidthPx: 0, maxInkWidthPx: 0, maxLineCharCount: 0 };
  ctx.font = cssFont;
  const lines = text.split('\n');
  let bestScore = -Infinity;
  let maxGlyphWidthPx = 0;
  let maxInkWidthPx = 0;
  let maxLineCharCount = 0;
  for (const line of lines) {
    const m = ctx.measureText(line || ' ');
    const glyphW = m.width;
    const rawInkW =
      typeof m.actualBoundingBoxLeft === 'number' &&
      typeof m.actualBoundingBoxRight === 'number' &&
      Number.isFinite(m.actualBoundingBoxLeft) &&
      Number.isFinite(m.actualBoundingBoxRight)
        ? m.actualBoundingBoxLeft + m.actualBoundingBoxRight
        : 0;
    const inkW = rawInkW > 0 ? rawInkW : glyphW;
    const charCount = countGraphemeUnits(line);
    const score = glyphW + (charCount > 1 ? (charCount - 1) * letterSpacingPx : 0);
    if (score > bestScore) {
      bestScore = score;
      maxGlyphWidthPx = glyphW;
      maxInkWidthPx = inkW;
      maxLineCharCount = charCount;
    }
  }
  return { maxGlyphWidthPx, maxInkWidthPx, maxLineCharCount };
}

/**
 * Measures the rendered visual width of `text` after applying `scaleX(previewScaleX)` to glyphs
 * while keeping inter-character tracking at exact `letterSpacingPx` (because CSS `letterSpacing`
 * is pre-divided by `previewScaleX`).
 */
export function measureTrackedTextVisualWidthPx(
  text: string,
  cssFont: string,
  previewScaleX: number,
  letterSpacingPx: number
): number {
  const ctx = getMeasureCtx();
  if (!ctx) return 0;
  ctx.font = cssFont;
  const lines = text.split('\n');
  let maxW = 0;
  for (const line of lines) {
    const glyphW = ctx.measureText(line || ' ').width;
    const charCount = countGraphemeUnits(line);
    const visualGlyphW = glyphW * previewScaleX;
    const visualTrackingW =
      letterSpacingPx !== 0 && charCount > 1 ? (charCount - 1) * letterSpacingPx : 0;
    const total = visualGlyphW + visualTrackingW;
    if (total > maxW) maxW = total;
  }
  return maxW;
}

/**
 * Computes exact fallback CSS `scaleX` by separating untracked tight ink width from PDF `Tc` tracking.
 * - Capped strictly at `1.0` maximum (`[0.65, 1.0]`) so merged column rows never stretch glyphs wider.
 * - Uses tight ink width (`actualBoundingBoxLeft + actualBoundingBoxRight`) and a `>= 0.92` snap-to-1.0
 *   deadzone so normal fonts (`Helvetica`/`Arial`) render at exact `1.0` with zero visual shrinking,
 *   while genuinely condensed embedded fonts (`0.65..0.91`) still squeeze cleanly.
 */
export function computeFlatPreviewScaleX(params: FlatPreviewScaleParams): number {
  if (params.resetScaleX) return 1;
  if (!params.originalText.trim() || params.origWidthPx <= 4) return 1;

  const { maxInkWidthPx: origGlyphCanvasW, maxLineCharCount } = measureWidestUntrackedLine(
    params.originalText,
    params.cssFontSpec,
    params.letterSpacingPx
  );
  if (origGlyphCanvasW <= 4) return 1;

  const interCharTrackingW = Math.max(0, maxLineCharCount - 1) * params.letterSpacingPx;
  const origPdfGlyphW = Math.max(4, params.origWidthPx - interCharTrackingW);
  const rawRatio = origPdfGlyphW / origGlyphCanvasW;

  if (rawRatio >= 0.92) {
    return 1;
  }

  return Math.max(0.65, Math.min(1.0, rawRatio));
}

/**
 * Pre-compensates CSS `letter-spacing` by `previewScaleX` so after `transform: scaleX(previewScaleX)`
 * the rendered gap between glyphs equals `letterSpacingPx` 1:1.
 */
export function computeFlatCssLetterSpacingPx(
  letterSpacingPx: number,
  previewScaleX: number
): number {
  if (letterSpacingPx === 0) return 0;
  return previewScaleX !== 1 ? letterSpacingPx / previewScaleX : letterSpacingPx;
}

/**
 * Computes aligned visual & unscaled CSS layout horizontal geometry for a flat-edit inline <textarea>.
 * Explicitly adds trailing CSS `letter-spacing` (because CSS applies `letter-spacing` after the last
 * character too) and any horizontal border/padding to `layoutWidthPx` so tracked text never falsely
 * wraps its last word onto line 2 on initial open.
 */
export function computeFlatInlineHorizontalLayout(
  params: FlatInlineHorizontalLayoutParams
): FlatInlineHorizontalLayoutResult {
  const borderLeftPx = params.borderLeftPx ?? 0;
  const borderRightPx = params.borderRightPx ?? 0;
  const paddingLeftPx = params.paddingLeftPx ?? 0;
  const paddingRightPx = params.paddingRightPx ?? 0;

  const leftCompPx = params.align === 'left' ? params.leftSideBearingPx : 0;
  const baseLeftPx = Math.max(0, params.origLeftPx - leftCompPx);

  let finalLeftPx = baseLeftPx;
  let finalWidthPx = params.origWidthPx;

  if (params.align === 'right') {
    const origRightPx = params.origLeftPx + params.origWidthPx;
    finalWidthPx = Math.min(
      params.desiredVisualWidthPx,
      Math.max(params.origWidthPx, origRightPx)
    );
    finalLeftPx = Math.max(0, origRightPx - finalWidthPx);
  } else if (params.align === 'center') {
    const origCenterX = params.origLeftPx + params.origWidthPx * 0.5;
    const maxHalf = Math.max(
      params.origWidthPx * 0.5,
      Math.min(origCenterX, params.pageWidthPx - origCenterX)
    );
    finalWidthPx = Math.min(params.desiredVisualWidthPx, maxHalf * 2);
    finalLeftPx = Math.max(0, origCenterX - finalWidthPx * 0.5);
  } else {
    const maxAvail = Math.max(params.origWidthPx + leftCompPx, params.pageWidthPx - baseLeftPx);
    finalWidthPx = Math.min(params.desiredVisualWidthPx, maxAvail);
    finalLeftPx = baseLeftPx;
  }

  const trailingCssLetterSpacingPx = Math.max(0, params.cssLetterSpacingPx);
  const horizontalChromePx = borderLeftPx + borderRightPx + paddingLeftPx + paddingRightPx;
  const layoutWidthPx =
    finalWidthPx / params.previewScaleX + trailingCssLetterSpacingPx + horizontalChromePx;
  const layoutLeftPx =
    params.align === 'right'
      ? finalLeftPx + finalWidthPx - layoutWidthPx
      : params.align === 'center'
      ? finalLeftPx + (finalWidthPx - layoutWidthPx) * 0.5
      : finalLeftPx;

  const transformOrigin: 'left top' | 'center top' | 'right top' =
    params.align === 'right'
      ? 'right top'
      : params.align === 'center'
      ? 'center top'
      : 'left top';

  return {
    finalLeftPx,
    finalWidthPx,
    layoutLeftPx,
    layoutWidthPx,
    transformOrigin,
  };
}
