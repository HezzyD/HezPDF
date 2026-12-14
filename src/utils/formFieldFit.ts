import { STANDARD_PDF_FONT_COURIER, STANDARD_PDF_FONT_HELVETICA, STANDARD_PDF_FONT_TIMES } from './styleCapabilities';

let measureCtx: CanvasRenderingContext2D | null = null;

function getMeasureCtx(): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  if (!measureCtx) {
    const c = document.createElement('canvas');
    measureCtx = c.getContext('2d');
  }
  return measureCtx;
}

export function resolveCanvasFontFamily(fontFamily?: string): string {
  const fam = (fontFamily || '').toLowerCase();
  if (fam.includes('times') || fam.includes('georgia') || fam.includes('serif')) {
    if (!fam.includes('sans-serif') && !fam.includes('sans serif')) {
      return 'Times New Roman, Times, serif';
    }
  }
  if (fam.includes('courier') || fam.includes('mono')) {
    return 'Courier New, Courier, monospace';
  }
  return 'Helvetica, Arial, sans-serif';
}

export function measureTextWidthPt(
  text: string,
  fontSizePt: number,
  fontFamily?: string,
  fontWeight?: 'normal' | 'bold',
  fontStyle?: 'normal' | 'italic'
): number {
  const ctx = getMeasureCtx();
  if (!ctx) {
    return text.length * fontSizePt * 0.56;
  }
  const fam = resolveCanvasFontFamily(fontFamily);
  ctx.font = `${fontStyle || 'normal'} ${fontWeight || 'normal'} ${fontSizePt}px ${fam}`;
  return ctx.measureText(text).width;
}

export function wrapTextToWidthPt(
  text: string,
  maxWidthPt: number,
  fontSizePt: number,
  measureFn: (s: string, sz: number) => number
): string[] {
  const safeMaxW = Math.max(8, maxWidthPt);
  const paragraphs = text.split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    if (!para) {
      lines.push('');
      continue;
    }
    const words = para.split(/(\s+)/);
    let current = '';
    for (const part of words) {
      const candidate = current + part;
      if (!current || measureFn(candidate, fontSizePt) <= safeMaxW) {
        current = candidate;
      } else if (measureFn(part, fontSizePt) > safeMaxW) {
        if (current.trimEnd()) lines.push(current.trimEnd());
        current = '';
        let chunk = '';
        for (const ch of part) {
          if (!chunk || measureFn(chunk + ch, fontSizePt) <= safeMaxW) {
            chunk += ch;
          } else {
            lines.push(chunk);
            chunk = ch;
          }
        }
        current = chunk;
      } else {
        lines.push(current.trimEnd());
        current = part.trimStart();
      }
    }
    lines.push(current.trimEnd());
  }

  return lines;
}

export const AUTO_FONT_LINE_RATIO = 1.116;
export const AUTO_MULTILINE_MAX_PT = 12;
export const AUTO_MIN_FONT_PT = 4;
export const AUTO_BASELINE_FROM_BOTTOM_RATIO = 0.215;

const knownPageSizesPt = new Map<number, { width: number; height: number }>();

export function registerKnownPageSizePt(
  pageNumber: number,
  widthPt: number,
  heightPt: number
): void {
  if (
    Number.isInteger(pageNumber) &&
    pageNumber >= 1 &&
    Number.isFinite(widthPt) &&
    widthPt > 0 &&
    Number.isFinite(heightPt) &&
    heightPt > 0
  ) {
    knownPageSizesPt.set(pageNumber, { width: widthPt, height: heightPt });
  }
}

export function getKnownPageSizePt(pageNumber: number): { width: number; height: number } {
  return knownPageSizesPt.get(pageNumber) || { width: 612, height: 792 };
}

export function getEffectiveFieldBorderWidthPt(
  style?: { strokeColor?: string; strokeWidth?: number } | null
): number {
  return style && style.strokeColor && style.strokeColor !== 'transparent'
    ? Math.max(0, Number(style.strokeWidth ?? 0))
    : 0;
}

export function deriveAutoMaxFontSizePt(
  boxHeightPt: number,
  borderWidthPt = 0,
  multiline = false
): number {
  const safeBorder = Number.isFinite(borderWidthPt) ? Math.max(0, borderWidthPt) : 0;
  const innerH = Math.max(AUTO_MIN_FONT_PT, boxHeightPt - 2 * safeBorder);
  const rawMax = innerH / AUTO_FONT_LINE_RATIO;
  if (multiline) {
    return Math.max(
      AUTO_MIN_FONT_PT,
      Math.min(AUTO_MULTILINE_MAX_PT, Math.round(rawMax * 10) / 10)
    );
  }
  return Math.max(AUTO_MIN_FONT_PT, Math.round(rawMax * 10) / 10);
}

export function computeBoxHeightPtForAutoMaxFont(
  targetMaxFontPt: number,
  borderWidthPt = 0
): number {
  const safeBorder = Number.isFinite(borderWidthPt) ? Math.max(0, borderWidthPt) : 0;
  const clamped = Math.max(AUTO_MIN_FONT_PT, Math.min(144, targetMaxFontPt));
  return Math.round((clamped * AUTO_FONT_LINE_RATIO + 2 * safeBorder) * 100) / 100;
}

export function getSingleLineBaselineOffsetFromBottomPt(
  boxHeightPt: number,
  borderWidthPt = 0
): number {
  const safeBorder = Number.isFinite(borderWidthPt) ? Math.max(0, borderWidthPt) : 0;
  const innerH = Math.max(0, boxHeightPt - 2 * safeBorder);
  return safeBorder + innerH * AUTO_BASELINE_FROM_BOTTOM_RATIO;
}

export function resizeSingleLineBoxAroundBaselinePt(
  oldTopPt: number,
  oldHeightPt: number,
  newHeightPt: number,
  borderWidthPt = 0,
  pageHeightPt?: number
): { topPt: number; heightPt: number } {
  const safeNewH = Math.max(AUTO_MIN_FONT_PT, newHeightPt);
  const baselinePt =
    oldTopPt + oldHeightPt - getSingleLineBaselineOffsetFromBottomPt(oldHeightPt, borderWidthPt);
  const newBottomPt = baselinePt + getSingleLineBaselineOffsetFromBottomPt(safeNewH, borderWidthPt);
  let newTopPt = newBottomPt - safeNewH;
  if (typeof pageHeightPt === 'number' && Number.isFinite(pageHeightPt) && pageHeightPt > 0) {
    const clampedH = Math.min(safeNewH, pageHeightPt);
    newTopPt = Math.max(0, Math.min(pageHeightPt - clampedH, newTopPt));
    return {
      topPt: Math.round(newTopPt * 1000) / 1000,
      heightPt: Math.round(clampedH * 1000) / 1000,
    };
  }
  newTopPt = Math.max(0, newTopPt);
  return {
    topPt: Math.round(newTopPt * 1000) / 1000,
    heightPt: Math.round(safeNewH * 1000) / 1000,
  };
}

export interface ComputeFormFieldFontSizeParams {
  text: string;
  boxWidthPt: number;
  boxHeightPt: number;
  maxFontSizePt: number;
  minFontSizePt?: number;
  shrinkToFit?: boolean;
  multiline?: boolean;
  borderWidthPt?: number;
  lineHeight?: number;
  fontFamily?: string;
  fontWeight?: 'normal' | 'bold';
  fontStyle?: 'normal' | 'italic';
  customMeasureWidth?: (str: string, fontSizePt: number) => number;
}

export interface CheckFormFieldTextFitParams {
  text: string;
  boxWidthPt: number;
  boxHeightPt: number;
  fontSizePt: number;
  multiline?: boolean;
  lineHeight?: number;
  fontFamily?: string;
  fontWeight?: 'normal' | 'bold';
  fontStyle?: 'normal' | 'italic';
}

export function doesFormFieldTextFitPt({
  text,
  boxWidthPt,
  boxHeightPt,
  fontSizePt,
  multiline = false,
  lineHeight = 1.15,
  fontFamily = STANDARD_PDF_FONT_HELVETICA || STANDARD_PDF_FONT_TIMES || STANDARD_PDF_FONT_COURIER,
  fontWeight = 'normal',
  fontStyle = 'normal',
}: CheckFormFieldTextFitParams): boolean {
  if (!text) return true;
  const availW = Math.max(8, boxWidthPt - 8);
  const availH = Math.max(6, boxHeightPt - (multiline ? 6 : 2));
  const measure = (s: string, sz: number) =>
    measureTextWidthPt(s, sz, fontFamily, fontWeight, fontStyle);

  if (!multiline) {
    const single = text.replace(/\r?\n/g, ' ');
    return measure(single, fontSizePt) <= availW;
  }

  const wrapped = wrapTextToWidthPt(text, availW, fontSizePt, measure);
  return wrapped.length * fontSizePt * lineHeight <= availH;
}

/**
 * Computes the effective font size in PDF points for a form text field.
 * When `shrinkToFit` is enabled, uses calibrated Foxit/Chrome `0 Tf` ceilings
 * (derived from box height & border width for single-line, capped at 12 pt for multiline)
 * and binary search to keep text cleanly inside `boxWidthPt × boxHeightPt`.
 */
export function computeFormFieldFontSizePt({
  text,
  boxWidthPt,
  boxHeightPt,
  maxFontSizePt,
  minFontSizePt = AUTO_MIN_FONT_PT,
  shrinkToFit = false,
  multiline = false,
  borderWidthPt = 0,
  lineHeight,
  fontFamily = STANDARD_PDF_FONT_HELVETICA || STANDARD_PDF_FONT_TIMES || STANDARD_PDF_FONT_COURIER,
  fontWeight = 'normal',
  fontStyle = 'normal',
  customMeasureWidth,
}: ComputeFormFieldFontSizeParams): number {
  const safeBorder = Number.isFinite(borderWidthPt) ? Math.max(0, borderWidthPt) : 0;
  const safeMax = maxFontSizePt > 0 ? maxFontSizePt : 0;
  if (!shrinkToFit) {
    const fixedSize = safeMax > 0 ? safeMax : deriveAutoMaxFontSizePt(boxHeightPt, safeBorder, multiline);
    return Math.max(minFontSizePt, fixedSize);
  }

  const effectiveMin = Math.max(AUTO_MIN_FONT_PT, minFontSizePt);
  const effectiveLineHeight =
    lineHeight !== undefined ? lineHeight : multiline ? 1.12 : 1;

  const measure =
    customMeasureWidth ||
    ((s: string, sz: number) => measureTextWidthPt(s, sz, fontFamily, fontWeight, fontStyle));

  const availW = Math.max(8, boxWidthPt - 2 * safeBorder - 6);
  const availH = Math.max(6, boxHeightPt - 2 * safeBorder - (multiline ? 4 : 2));

  const autoCeiling = multiline
    ? Math.max(
        effectiveMin,
        Math.min(
          AUTO_MULTILINE_MAX_PT,
          safeMax > 0 ? safeMax : AUTO_MULTILINE_MAX_PT
        )
      )
    : Math.max(
        effectiveMin,
        deriveAutoMaxFontSizePt(boxHeightPt, safeBorder, false)
      );

  if (!text) {
    return Math.round(Math.max(effectiveMin, autoCeiling) * 10) / 10;
  }

  const fits = (sz: number): boolean => {
    if (!multiline) {
      const single = text.replace(/\r?\n/g, ' ');
      return measure(single, sz) <= availW && sz <= autoCeiling;
    }
    const wrapped = wrapTextToWidthPt(text, availW, sz, measure);
    return wrapped.length * sz * effectiveLineHeight <= availH;
  };

  if (fits(autoCeiling)) {
    return Math.round(autoCeiling * 10) / 10;
  }

  let lo = effectiveMin;
  let hi = Math.max(effectiveMin, autoCeiling);
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return Math.round(Math.max(effectiveMin, lo) * 10) / 10;
}
