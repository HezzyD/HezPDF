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

export interface ComputeFormFieldFontSizeParams {
  text: string;
  boxWidthPt: number;
  boxHeightPt: number;
  maxFontSizePt: number;
  minFontSizePt?: number;
  shrinkToFit?: boolean;
  multiline?: boolean;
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
 * When `shrinkToFit` is enabled, uses binary search to find the largest font size
 * (up to `maxFontSizePt`, or auto height ceiling when maxFontSizePt is 0) that
 * keeps the text cleanly inside `boxWidthPt × boxHeightPt`.
 */
export function computeFormFieldFontSizePt({
  text,
  boxWidthPt,
  boxHeightPt,
  maxFontSizePt,
  minFontSizePt = 4,
  shrinkToFit = false,
  multiline = false,
  lineHeight = 1,
  fontFamily = STANDARD_PDF_FONT_HELVETICA || STANDARD_PDF_FONT_TIMES || STANDARD_PDF_FONT_COURIER,
  fontWeight = 'normal',
  fontStyle = 'normal',
  customMeasureWidth,
}: ComputeFormFieldFontSizeParams): number {
  const safeMax = maxFontSizePt > 0 ? maxFontSizePt : Math.max(8, Math.min(24, boxHeightPt * 0.72));
  if (!shrinkToFit) {
    return Math.max(minFontSizePt, safeMax);
  }

  const measure =
    customMeasureWidth ||
    ((s: string, sz: number) => measureTextWidthPt(s, sz, fontFamily, fontWeight, fontStyle));

  const availW = Math.max(8, boxWidthPt - 8);
  const availH = Math.max(6, boxHeightPt - (multiline ? 6 : 4));

  const singleLineHeightCeiling = multiline
    ? safeMax
    : Math.min(safeMax, Math.max(minFontSizePt, availH * 0.85));

  if (!text) {
    return Math.round(Math.max(minFontSizePt, singleLineHeightCeiling) * 10) / 10;
  }

  const fits = (sz: number): boolean => {
    if (!multiline) {
      const single = text.replace(/\r?\n/g, ' ');
      return measure(single, sz) <= availW && sz <= availH * 0.92;
    }
    const wrapped = wrapTextToWidthPt(text, availW, sz, measure);
    return wrapped.length * sz * lineHeight <= availH;
  };

  if (fits(singleLineHeightCeiling)) {
    return Math.round(singleLineHeightCeiling * 10) / 10;
  }

  let lo = minFontSizePt;
  let hi = Math.max(minFontSizePt, singleLineHeightCeiling);
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return Math.round(Math.max(minFontSizePt, lo) * 10) / 10;
}
