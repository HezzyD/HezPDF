import { AnnotationStyle, PdfAnnotation, RichTextRun } from '../types/pdf';
import { FlatTextLineObject } from './desktopBridge';
import {
  LineBoxMetric,
  NormalizedLineJoinInput,
  computeLocalLineContext,
  evaluateLineBoundary,
  joinNormalizedOcrLines,
} from './ocrTextLayout';
import { normalizeRuns } from './richText';
import {
  DEFAULT_STYLE,
  INITIAL_TOOL_STYLES,
  normalizeToStandardPdfFontFamily,
} from './styleCapabilities';

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function normalizeColorHex(color: string | null | undefined): string {
  const raw = (color || '').trim();
  if (!raw) return '#0F172A';
  return raw.toUpperCase();
}

function normalizeFontKey(line: FlatTextLineObject): string {
  return (line.fontName || line.rawFontName || '').trim().toLowerCase();
}

function snapRotationQuarterTurn(rotationDeg: number): 0 | 90 | 180 | 270 {
  if (!Number.isFinite(rotationDeg)) return 0;
  const snapped = (((Math.round(rotationDeg / 90) * 90) % 360) + 360) % 360;
  if (snapped === 90 || snapped === 180 || snapped === 270) {
    return snapped;
  }
  return 0;
}

export function sortFlatTextLinesTopToBottom(lines: FlatTextLineObject[]): FlatTextLineObject[] {
  return [...lines].sort((a, b) => {
    const dy = a.boundsNorm.y - b.boundsNorm.y;
    if (Math.abs(dy) > 1e-4) return dy;
    return a.boundsNorm.x - b.boundsNorm.x;
  });
}

function buildNormalizedJoinInputsForFlatLines(
  sortedLines: FlatTextLineObject[],
  pageNumber: number,
  pageWidthPt: number,
  pageHeightPt: number
): { inputs: NormalizedLineJoinInput[]; metrics: LineBoxMetric[] } {
  const safePageW = Number.isFinite(pageWidthPt) && pageWidthPt > 0 ? pageWidthPt : 612;
  const safePageH = Number.isFinite(pageHeightPt) && pageHeightPt > 0 ? pageHeightPt : 792;

  const inputs: NormalizedLineJoinInput[] = [];
  const metrics: LineBoxMetric[] = [];

  for (const line of sortedLines) {
    const b = line.boundsNorm;
    const leftX = b.x * safePageW;
    const endX = (b.x + b.width) * safePageW;
    const avgH = Math.max(1, b.height * safePageH);
    const avgY = (b.y + b.height * 0.5) * safePageH;

    inputs.push({
      text: line.text,
      pageNumber,
      leftX,
      endX,
      avgY,
      avgH,
    });
    metrics.push({ leftX, endX, avgY, avgH });
  }

  return { inputs, metrics };
}

/**
 * Joins sorted flat PDF text lines using HezPDF's smart OCR/text line-break
 * heuristics (soft-hyphen stripping, attached-hyphen joins, vertical-gap, indent,
 * bullet, and heading detection).
 */
export function buildSmartJoinedTextFromFlatLines(
  lines: FlatTextLineObject[],
  pageNumber: number,
  pageWidthPt: number,
  pageHeightPt: number
): string {
  if (lines.length === 0) return '';
  const sorted = sortFlatTextLinesTopToBottom(lines);
  const { inputs } = buildNormalizedJoinInputsForFlatLines(
    sorted,
    pageNumber,
    pageWidthPt,
    pageHeightPt
  );
  return joinNormalizedOcrLines(inputs);
}

/**
 * Returns true if 2+ flat PDF text lines differ in fontName, isBold, isItalic,
 * fillColorHex, or fontSizePt (tolerance > 0.5pt).
 */
export function hasMixedFlatTextStyles(lines: FlatTextLineObject[]): boolean {
  if (lines.length < 2) return false;
  const base = lines[0];
  const baseFont = normalizeFontKey(base);
  const baseColor = normalizeColorHex(base.fillColorHex);
  const baseSize = Number.isFinite(base.fontSizePt) ? base.fontSizePt : 12;

  for (let i = 1; i < lines.length; i += 1) {
    const cur = lines[i];
    if (normalizeFontKey(cur) !== baseFont) return true;
    if (Boolean(cur.isBold) !== Boolean(base.isBold)) return true;
    if (Boolean(cur.isItalic) !== Boolean(base.isItalic)) return true;
    if (normalizeColorHex(cur.fillColorHex) !== baseColor) return true;
    const curSize = Number.isFinite(cur.fontSizePt) ? cur.fontSizePt : 12;
    if (Math.abs(curSize - baseSize) > 0.5) return true;
  }
  return false;
}

/**
 * Computes the median vertical baseline step in PDF points for 2+ sorted lines.
 */
export function computeMedianFlatLineStepPt(
  sortedLines: FlatTextLineObject[],
  pageHeightPt: number
): number | null {
  if (sortedLines.length < 2) return null;
  const safePageH = Number.isFinite(pageHeightPt) && pageHeightPt > 0 ? pageHeightPt : 792;
  const steps: number[] = [];

  for (let i = 0; i < sortedLines.length - 1; i += 1) {
    const lineA = sortedLines[i];
    const lineB = sortedLines[i + 1];
    const a = lineA.boundsNorm;
    const b = lineB.boundsNorm;
    const hasExactBaselines =
      typeof lineA.baselineYNorm === 'number' &&
      Number.isFinite(lineA.baselineYNorm) &&
      typeof lineB.baselineYNorm === 'number' &&
      Number.isFinite(lineB.baselineYNorm);
    const stepPt = hasExactBaselines
      ? (lineB.baselineYNorm! - lineA.baselineYNorm!) * safePageH
      : (b.y + b.height * 0.82 - (a.y + a.height * 0.82)) * safePageH;
    if (Number.isFinite(stepPt) && stepPt > 1) {
      steps.push(stepPt);
    } else {
      const topStepPt = (b.y - a.y) * safePageH;
      if (Number.isFinite(topStepPt) && topStepPt > 1) {
        steps.push(topStepPt);
      }
    }
  }

  if (steps.length === 0) return null;
  steps.sort((a, b) => a - b);
  const mid = Math.floor(steps.length / 2);
  return steps.length % 2 === 1 ? steps[mid] : (steps[mid - 1] + steps[mid]) / 2;
}

/**
 * Pure helper converting 1+ FlatTextLineObject items into a complete Typewriter or Textbox
 * PdfAnnotation, accurately preserving geometry, smart line-break unwrapping, base style,
 * and properly nested mixed-style RichTextRun[].
 */
export function buildAnnotationFromFlatTextLines(
  targetType: 'typewriter' | 'textbox',
  pageNumber: number,
  lines: FlatTextLineObject[],
  pageHeightPt: number,
  pageWidthPt = 612
): PdfAnnotation {
  if (lines.length === 0) {
    throw new Error('Cannot convert empty flat text line list to annotation');
  }

  const sorted = sortFlatTextLinesTopToBottom(lines);
  const primary = sorted[0];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const line of sorted) {
    const b = line.boundsNorm;
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.x + b.width > maxX) maxX = b.x + b.width;
    if (b.y + b.height > maxY) maxY = b.y + b.height;
  }

  const x = clamp01(minX);
  const y = clamp01(minY);
  const clampedMaxX = clamp01(maxX);
  const clampedMaxY = clamp01(maxY);
  const width = Math.max(0.002, Math.min(1 - x, clampedMaxX - x));
  const height = Math.max(0.002, Math.min(1 - y, clampedMaxY - y));

  const primaryFontSize = Math.max(6, Math.round((primary.fontSizePt || 12) * 10) / 10);

  let lineHeight = 1.15;
  if (sorted.length >= 2) {
    const medianStepPt = computeMedianFlatLineStepPt(sorted, pageHeightPt);
    if (medianStepPt !== null && primaryFontSize > 0) {
      const ratio = medianStepPt / primaryFontSize;
      lineHeight = Math.round(Math.max(0.9, Math.min(2.5, ratio)) * 100) / 100;
    }
  }

  const toolPreset = INITIAL_TOOL_STYLES[targetType] ?? DEFAULT_STYLE;
  const baseStyle: AnnotationStyle = {
    ...DEFAULT_STYLE,
    ...toolPreset,
    borderOpacity: 0,
    fillOpacity: 0,
    paddingPt: 1,
    baselinePaddingPct: 0,
    ...(targetType === 'textbox' ? { strokeWidth: 0 } : {}),
    fontFamily: normalizeToStandardPdfFontFamily(primary.fontName || primary.rawFontName),
    fontSize: primaryFontSize,
    fontWeight: primary.isBold ? 'bold' : 'normal',
    fontStyle: primary.isItalic ? 'italic' : 'normal',
    textColor: normalizeColorHex(primary.fillColorHex),
    textOpacity: 1,
    underline: false,
    strikethrough: false,
    textScript: 'normal',
    charScaleX: 100,
    letterSpacing: 0,
    wordSpacing: 0,
    textHighlightColor: 'transparent',
    textAlign: primary.detectedAlign,
    verticalAlign: 'top',
    lineHeight,
    autoGrowRight: false,
    autoGrowDown: false,
    autoShrink: targetType === 'typewriter',
  };

  // Evaluate smart boundaries between consecutive lines so soft-wrapped PDF lines
  // flow naturally while paragraph breaks, bullets, and headings stay newlines.
  const { inputs, metrics } = buildNormalizedJoinInputsForFlatLines(
    sorted,
    pageNumber,
    pageWidthPt,
    pageHeightPt
  );
  const rawRuns: RichTextRun[] = [];
  let prevTrimNextStart = false;

  for (let i = 0; i < sorted.length; i += 1) {
    const line = sorted[i];
    let segmentText = prevTrimNextStart ? line.text.trimStart() : line.text;
    prevTrimNextStart = false;

    if (i < sorted.length - 1) {
      const ctx = computeLocalLineContext(metrics, i);
      const curEnriched: NormalizedLineJoinInput = {
        ...inputs[i],
        medianStep: ctx.medianStep,
        colLeftX: ctx.colLeftX,
        colRightX: ctx.colRightX,
      };
      const { mode } = evaluateLineBoundary(curEnriched, inputs[i + 1]);

      if (mode === 'soft-hyphen-strip') {
        segmentText = segmentText.trimEnd().replace(/[-\u2010]$/, '');
        prevTrimNextStart = true;
      } else if (mode === 'attached-hyphen-join') {
        segmentText = segmentText.trimEnd();
        prevTrimNextStart = true;
      } else if (mode === 'newline') {
        segmentText = `${segmentText.trimEnd()}\n`;
      } else {
        segmentText = `${segmentText.trimEnd()} `;
        prevTrimNextStart = true;
      }
    }

    rawRuns.push({
      text: segmentText,
      style: {
        fontFamily: normalizeToStandardPdfFontFamily(line.fontName || line.rawFontName),
        fontSize: Math.max(6, Math.round((line.fontSizePt || 12) * 10) / 10),
        fontWeight: line.isBold ? 'bold' : 'normal',
        fontStyle: line.isItalic ? 'italic' : 'normal',
        textColor: normalizeColorHex(line.fillColorHex),
      },
    });
  }

  const text = rawRuns.map((r) => r.text).join('');
  let runs: RichTextRun[] | undefined;
  if (sorted.length >= 2 || hasMixedFlatTextStyles(sorted)) {
    runs = normalizeRuns(rawRuns, baseStyle);
  }

  const prefix = targetType === 'typewriter' ? 'tw-' : 'tb-';
  const id = `${prefix}${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  return {
    id,
    type: targetType,
    pageNumber,
    x,
    y,
    width,
    height,
    text,
    ...(runs ? { runs } : {}),
    textAlign: primary.detectedAlign,
    snapAnchorAlign: primary.detectedAlign,
    rotation: snapRotationQuarterTurn(primary.rotationDeg),
    style: baseStyle,
    createdAt: Date.now(),
  };
}
