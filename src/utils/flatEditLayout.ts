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

export interface FlatHorizontalInkMetrics {
  leadingSpacePx: number;
  lsbPx: number;
  rsbPx: number;
}

export interface FlatInlineHorizontalLayoutParams {
  origLeftPx: number;
  origWidthPx: number;
  pageWidthPx: number;
  align: 'left' | 'center' | 'right';
  fontSizePx: number;
  leftSideBearingPx: number;
  inkMetrics?: FlatHorizontalInkMetrics;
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
let cachedMeasureCtx: CanvasRenderingContext2D | null = null;
const MAX_FONT_METRICS_CACHE = 256;
const cssFontMetricsCache = new Map<string, FlatCssFontMetrics>();
const horizontalInkMetricsCache = new Map<string, FlatHorizontalInkMetrics>();

/**
 * Clears cached Canvas 2D font box and horizontal ink metrics so newly registered
 * embedded PDF FontFace instances are re-measured immediately.
 */
export function clearFlatFontMetricsCache(): void {
  cssFontMetricsCache.clear();
  horizontalInkMetricsCache.clear();
}

function getMeasureCtx(): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  if (!cachedMeasureCanvas) {
    cachedMeasureCanvas = document.createElement('canvas');
    cachedMeasureCtx = cachedMeasureCanvas.getContext('2d');
    if (cachedMeasureCtx) {
      // PDFium's Tj text rendering applies no OpenType kerning pairs; disable Canvas 2D
      // kerning once on context creation so all TextMetrics measurements match unkerned PDF ink.
      (cachedMeasureCtx as CanvasRenderingContext2D & { fontKerning?: string }).fontKerning = 'none';
    }
  }
  return cachedMeasureCtx;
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
  const maxBearingPx = Math.max(0, fontSizePx * 0.45);
  const fallbackLeftBearing = Math.min(maxBearingPx, Math.max(0, fontSizePx * 0.06));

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
    ctx.textAlign = 'left';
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
    const hasLeftBearing =
      typeof mLeft.actualBoundingBoxLeft === 'number' &&
      Number.isFinite(mLeft.actualBoundingBoxLeft);
    const rawLeftBearing = hasLeftBearing
      ? Math.max(0, -mLeft.actualBoundingBoxLeft)
      : fallbackLeftBearing;
    const leftSideBearingPx = Math.max(0, Math.min(maxBearingPx, rawLeftBearing));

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
 * Measures actual leading whitespace advance and real first/last non-whitespace glyph
 * side-bearings from the frozen original PDF text (supporting single-line and multi-line
 * paragraph blocks) so horizontal ink anchoring matches PDFium ink 1:1 without jitter.
 * Preserves signed italic/serif overhangs (negative LSB/RSB) rather than clamping to 0.
 */
export function measureFlatHorizontalInkMetrics(
  originalText: string,
  cssFont: string,
  fontSizePx: number,
  align: 'left' | 'center' | 'right' = 'left'
): FlatHorizontalInkMetrics {
  const rawLines = originalText.split('\n');
  const visibleLines = rawLines.filter((l) => l.trim().length > 0);
  const linesToMeasure = visibleLines.length > 0 ? visibleLines : [rawLines[0] ?? ''];

  const lineKeySig =
    linesToMeasure.length === 1
      ? (() => {
          const l = linesToMeasure[0];
          const ws = l.match(/^[\t ]+/)?.[0] ?? '';
          const first = Array.from(l.trimStart())[0] ?? '';
          const endChars = Array.from(l.trimEnd());
          const last = endChars.length > 0 ? endChars[endChars.length - 1] : '';
          return `1:${ws.length}:${first}:${last}`;
        })()
      : `${linesToMeasure.length}:${align}:${originalText.slice(0, 240)}`;

  const cacheKey = `${cssFont}|${Math.round(fontSizePx * 4) / 4}|${lineKeySig}`;
  const cached = horizontalInkMetricsCache.get(cacheKey);
  if (cached) return cached;

  const minBearingPx = -Math.max(0, fontSizePx * 0.25);
  const maxBearingPx = Math.max(0, fontSizePx * 0.45);
  const fallbackBearing = Math.min(maxBearingPx, Math.max(0, fontSizePx * 0.06));

  let result: FlatHorizontalInkMetrics = {
    leadingSpacePx: 0,
    lsbPx: linesToMeasure[0]?.trim().length ? fallbackBearing : 0,
    rsbPx: linesToMeasure[0]?.trim().length ? fallbackBearing : 0,
  };

  const ctx = getMeasureCtx();
  if (ctx) {
    ctx.font = cssFont;
    ctx.textAlign = 'left';

    const measuredLines = linesToMeasure.map((lineText) => {
      const leadingWs = lineText.match(/^[\t ]+/)?.[0] ?? '';
      const trimmedStart = lineText.trimStart();
      const trimmedEnd = lineText.trimEnd();
      const firstChar = Array.from(trimmedStart)[0] ?? '';
      const endChars = Array.from(trimmedEnd);
      const lastChar = endChars.length > 0 ? endChars[endChars.length - 1] : '';

      const leadingSpacePx =
        leadingWs.length > 0 ? Math.max(0, ctx.measureText(leadingWs).width) : 0;

      let lsbPx = 0;
      if (firstChar) {
        const mFirst = ctx.measureText(firstChar);
        if (
          typeof mFirst.actualBoundingBoxLeft === 'number' &&
          Number.isFinite(mFirst.actualBoundingBoxLeft)
        ) {
          // For textAlign = 'left': actualBoundingBoxLeft is negative when ink starts right
          // of origin (positive LSB) and positive when italic/serif ink overhangs left (negative LSB).
          const rawLsb = -mFirst.actualBoundingBoxLeft;
          lsbPx = Math.max(minBearingPx, Math.min(maxBearingPx, rawLsb));
        } else {
          lsbPx = fallbackBearing;
        }
      }

      let rsbPx = 0;
      if (lastChar) {
        const mLast = ctx.measureText(lastChar);
        if (
          typeof mLast.actualBoundingBoxRight === 'number' &&
          Number.isFinite(mLast.actualBoundingBoxRight)
        ) {
          const rawRsb = mLast.width - mLast.actualBoundingBoxRight;
          rsbPx = Math.max(minBearingPx, Math.min(maxBearingPx, rawRsb));
        } else {
          rsbPx = fallbackBearing;
        }
      }

      const advanceWidthPx = linesToMeasure.length > 1 ? ctx.measureText(trimmedEnd).width : 0;
      return { leadingSpacePx, lsbPx, rsbPx, advanceWidthPx };
    });

    if (measuredLines.length === 1) {
      result = {
        leadingSpacePx: measuredLines[0].leadingSpacePx,
        lsbPx: measuredLines[0].lsbPx,
        rsbPx: measuredLines[0].rsbPx,
      };
    } else {
      let maxAdvancePx = 0;
      for (const m of measuredLines) {
        if (m.advanceWidthPx > maxAdvancePx) maxAdvancePx = m.advanceWidthPx;
      }
      const widestThreshold = Math.max(0, maxAdvancePx - 2);
      const widestLines = measuredLines.filter((m) => m.advanceWidthPx >= widestThreshold);
      const edgeCandidatesForWidest = widestLines.length > 0 ? widestLines : measuredLines;

      // Leftmost edge: for left-aligned blocks every line flushes left, so the minimum
      // effective (leadingSpacePx + lsbPx) across all lines defines the block's left ink edge;
      // for center/right-aligned blocks, the widest line(s) define the leftmost edge.
      const leftPool = align === 'left' ? measuredLines : edgeCandidatesForWidest;
      let bestLeft = leftPool[0];
      for (let i = 1; i < leftPool.length; i++) {
        if (
          leftPool[i].leadingSpacePx + leftPool[i].lsbPx <
          bestLeft.leadingSpacePx + bestLeft.lsbPx
        ) {
          bestLeft = leftPool[i];
        }
      }

      // Rightmost edge: for right-aligned blocks every line flushes right, so the minimum
      // rsbPx across all lines defines the block's right ink edge;
      // for left/center-aligned blocks, the widest line(s) define the rightmost edge.
      const rightPool = align === 'right' ? measuredLines : edgeCandidatesForWidest;
      let bestRsbPx = rightPool[0].rsbPx;
      for (let i = 1; i < rightPool.length; i++) {
        if (rightPool[i].rsbPx < bestRsbPx) {
          bestRsbPx = rightPool[i].rsbPx;
        }
      }

      result = {
        leadingSpacePx: bestLeft.leadingSpacePx,
        lsbPx: bestLeft.lsbPx,
        rsbPx: bestRsbPx,
      };
    }
  }

  if (horizontalInkMetricsCache.size >= MAX_FONT_METRICS_CACHE) {
    const firstKey = horizontalInkMetricsCache.keys().next().value;
    if (firstKey !== undefined) horizontalInkMetricsCache.delete(firstKey);
  }
  horizontalInkMetricsCache.set(cacheKey, result);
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
 * - Uses tight ink width (`actualBoundingBoxLeft + actualBoundingBoxRight`) and a `>= 0.96` snap-to-1.0
 *   deadzone so normal matching fonts render crisp at `1.0` while slightly wider fallback fonts
 *   (`0.92..0.95`) and condensed embedded fonts (`0.65..0.91`) scale cleanly without rightward drift.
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

  if (rawRatio >= 0.96) {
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
 * Unified horizontal ink-edge anchor solver (mirroring `computeFlatInlineTopPx` vertically).
 * Pins visual PDF ink edges 1:1 across Left, Center, and Right alignments by compensating for
 * actual leading whitespace, first-glyph LSB, last-glyph RSB, and CSS trailing `letter-spacing`.
 */
export function computeFlatInlineHorizontalLayout(
  params: FlatInlineHorizontalLayoutParams
): FlatInlineHorizontalLayoutResult {
  const borderLeftPx = params.borderLeftPx ?? 0;
  const borderRightPx = params.borderRightPx ?? 0;
  const paddingLeftPx = params.paddingLeftPx ?? 0;
  const paddingRightPx = params.paddingRightPx ?? 0;

  const lsbPx = params.inkMetrics ? params.inkMetrics.lsbPx : params.leftSideBearingPx;
  const leadingSpacePx = params.inkMetrics ? params.inkMetrics.leadingSpacePx : 0;
  const rsbPx = params.inkMetrics ? params.inkMetrics.rsbPx : 0;
  const trailingCssLetterSpacingPx = Math.max(0, params.cssLetterSpacingPx);

  const lsbTotalVisualPx = (lsbPx + leadingSpacePx) * params.previewScaleX;
  const rsbTotalVisualPx = (rsbPx + trailingCssLetterSpacingPx) * params.previewScaleX;

  const anchorLeftPx = params.origLeftPx;
  const anchorRightPx = params.origLeftPx + params.origWidthPx;
  const anchorCenterX = (anchorLeftPx + anchorRightPx) * 0.5;

  let finalLeftPx = anchorLeftPx - lsbTotalVisualPx;
  let finalWidthPx = params.origWidthPx;
  const compensatedCenterX = anchorCenterX + (rsbTotalVisualPx - lsbTotalVisualPx) * 0.5;

  if (params.align === 'right') {
    // Pin last-glyph ink right edge to anchorRightPx by shifting box right edge outward by RSB + trailing letter-spacing
    const visualRightPx = anchorRightPx + rsbTotalVisualPx;
    const maxAvail = Math.max(params.origWidthPx + rsbTotalVisualPx, visualRightPx);
    finalWidthPx = Math.min(params.desiredVisualWidthPx, maxAvail);
    finalLeftPx = visualRightPx - finalWidthPx;
  } else if (params.align === 'center') {
    // Pin visual ink midpoint to anchorCenterX; shrink symmetrically near edges rather than clamping left to 0
    const minHalfWidth = Math.max(
      params.origWidthPx * 0.5,
      (params.origWidthPx + Math.abs(rsbTotalVisualPx - lsbTotalVisualPx)) * 0.5
    );
    const availHalf = Math.min(compensatedCenterX, params.pageWidthPx - compensatedCenterX);
    const maxHalf = Math.max(minHalfWidth, availHalf);
    finalWidthPx = Math.min(params.desiredVisualWidthPx, maxHalf * 2);
    finalLeftPx = compensatedCenterX - finalWidthPx * 0.5;
  } else {
    // Pin first-glyph ink left edge to anchorLeftPx
    const lockedLeftPx = anchorLeftPx - lsbTotalVisualPx;
    const maxAvail = Math.max(
      params.origWidthPx + lsbTotalVisualPx,
      params.pageWidthPx - lockedLeftPx
    );
    finalWidthPx = Math.min(params.desiredVisualWidthPx, maxAvail);
    finalLeftPx = lockedLeftPx;
  }

  const horizontalChromePx = borderLeftPx + borderRightPx + paddingLeftPx + paddingRightPx;
  // Avoid double-counting trailingCssLetterSpacingPx when finalWidthPx already includes
  // metricTolerancePx / trailing tracking, while still guaranteeing enough unscaled width
  // so heavily tracked headings never wrap onto a second line.
  const minUnscaledWidthForTrackingPx =
    params.origWidthPx / params.previewScaleX + trailingCssLetterSpacingPx;
  const layoutWidthPx =
    Math.max(finalWidthPx / params.previewScaleX, minUnscaledWidthForTrackingPx) +
    horizontalChromePx;
  const layoutLeftPx =
    params.align === 'right'
      ? finalLeftPx + finalWidthPx - layoutWidthPx
      : params.align === 'center'
      ? compensatedCenterX - layoutWidthPx * 0.5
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
