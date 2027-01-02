import { AnnotationStyle, PageDimension, PdfAnnotation } from '../types/pdf';
import { getAnnotationRuns, splitRunsIntoLines } from './richText';
import { resolveAnnotationCssFontFamily } from './styleCapabilities';

export type TypewriterResizeHandle =
  | 'nw'
  | 'n'
  | 'ne'
  | 'e'
  | 'se'
  | 's'
  | 'sw'
  | 'w'
  | 'p1'
  | 'p2'
  | 'ptr';

const PAGE_CLAMP_EPS = 0.002;

let twMeasureHost: HTMLDivElement | null = null;
let twCanvasCtx: CanvasRenderingContext2D | null = null;

function getTwCanvasCtx(): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  if (!twCanvasCtx) {
    const canvas = document.createElement('canvas');
    twCanvasCtx = canvas.getContext('2d');
    if (twCanvasCtx) {
      (twCanvasCtx as CanvasRenderingContext2D & { fontKerning?: string }).fontKerning = 'none';
    }
  }
  return twCanvasCtx;
}

function getTwMeasureHost(): HTMLDivElement | null {
  if (typeof document === 'undefined' || !document.body) return null;
  if (!twMeasureHost || !twMeasureHost.isConnected) {
    const el = document.createElement('div');
    el.setAttribute('aria-hidden', 'true');
    el.style.position = 'fixed';
    el.style.left = '-99999px';
    el.style.top = '-99999px';
    el.style.visibility = 'hidden';
    el.style.pointerEvents = 'none';
    el.style.boxSizing = 'border-box';
    el.style.margin = '0';
    el.style.padding = '0';
    el.style.border = 'none';
    el.style.overflow = 'visible';
    document.body.appendChild(el);
    twMeasureHost = el;
  }
  return twMeasureHost;
}

/**
 * Dynamically computes the exact vertical distance (in PDF pt) from the top edge
 * of a CSS Typewriter text box down to its rendered font baseline,
 * ensuring exact alignment between DOM display, snap preview, and PDF export.
 */
export function getTypewriterBaselineOffsetPt(
  fontSizePt: number,
  lineHeight = 1,
  fontFamily?: string,
  fontWeight?: 'normal' | 'bold',
  fontStyle?: 'normal' | 'italic'
): number {
  const lh = Math.max(0.8, lineHeight || 1);
  const ctx = getTwCanvasCtx();
  if (ctx) {
    const resolvedFam = fontFamily
      ? resolveAnnotationCssFontFamily(fontFamily)
      : 'Helvetica, Arial, sans-serif';
    const fStyle = fontStyle === 'italic' ? 'italic ' : '';
    const fWeight = fontWeight === 'bold' ? 'bold ' : '';
    ctx.font = `${fStyle}${fWeight}100px ${resolvedFam}`;
    const m = ctx.measureText('Hg');
    if (
      typeof m.fontBoundingBoxAscent === 'number' &&
      typeof m.fontBoundingBoxDescent === 'number' &&
      Number.isFinite(m.fontBoundingBoxAscent) &&
      Number.isFinite(m.fontBoundingBoxDescent) &&
      m.fontBoundingBoxAscent > 0
    ) {
      const ratio = lh / 2 + (m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 200;
      return fontSizePt * Math.max(0.65, Math.min(lh + 0.15, ratio));
    }
  }
  return fontSizePt * (0.97 + (lh - 1.25) / 2);
}

export function getTypewriterBorderPt(style: AnnotationStyle): number {
  const hasBorder =
    Boolean(style.strokeColor && style.strokeColor !== 'transparent') &&
    (style.borderOpacity ?? 1) > 0 &&
    (style.strokeWidth ?? 0) > 0;
  return hasBorder ? Math.max(1, style.strokeWidth ?? 1.5) : 0;
}

export function hasTypewriterBoxBackgroundOrBorder(style: AnnotationStyle): boolean {
  const hasBorder = getTypewriterBorderPt(style) > 0;
  const hasFill =
    Boolean(style.fillColor && style.fillColor !== 'transparent' && style.fillColor !== 'none') &&
    (style.fillOpacity ?? 0) > 0;
  return hasBorder || hasFill;
}

export const hasTypewriterBoxChrome = hasTypewriterBoxBackgroundOrBorder;

/**
 * Symmetric 4-sided inner padding (in PDF pt at scale 1, strictly inside border) for Typewriter boxes:
 * defaults to 2pt (clamped -12..72, max 3 decimal places) when a visible border or background fill is present,
 * and 0pt when borderless & transparent so the box hugs the text tightly.
 */
export function getTypewriterPaddingPt(style: AnnotationStyle): number {
  if (!hasTypewriterBoxBackgroundOrBorder(style)) return 0;
  const raw = style.paddingPt ?? 2;
  const clamped = Math.max(-12, Math.min(72, Number.isFinite(raw) ? raw : 2));
  const rounded = Math.round(clamped * 1000) / 1000;
  return rounded === 0 ? 0 : rounded;
}

export function getTypewriterPadSidePt(style: AnnotationStyle): number {
  return getTypewriterPaddingPt(style);
}

/**
 * Effective Auto-Shrink state for a Typewriter annotation with full `.hez` backwards compatibility.
 */
export function isTypewriterAutoShrinkEnabled(
  annot: Pick<PdfAnnotation, 'style' | 'typewriterShrinkToFit'>
): boolean {
  return annot.style.autoShrink ?? (annot.typewriterShrinkToFit ?? true);
}

/**
 * Returns true when Typewriter text is empty or a lone phantom newline (`"\n"`) left behind
 * by contentEditable deletion. Intentional multi-line content (`"abc\n"`, `"\n\n"`, etc.)
 * returns false so multi-line Enter behavior is preserved.
 */
export function isTypewriterEmptyOrPhantomNewline(text?: string): boolean {
  if (!text) return true;
  const cleaned = text.replace(/[\u200B\uFEFF]/g, '');
  return cleaned.length === 0 || cleaned === '\n';
}

/**
 * Minimal bottom vertical clearance (in PDF pt at scale 1) below the last line computed from
 * actual canvas font metrics (`fontBoundingBoxAscent` + `fontBoundingBoxDescent`).
 * Adds only the exact overhang needed when `lineHeight` is tighter than actual glyph ascent + descent.
 */
export function getTypewriterDescenderBufferPt(
  fontSizePt: number,
  lineHeight = 1,
  fontFamily?: string,
  fontWeight?: 'normal' | 'bold',
  fontStyle?: 'normal' | 'italic'
): number {
  const safeFont = Math.max(4, fontSizePt || 12);
  const lh = Math.max(0.8, lineHeight || 1);
  const ctx = getTwCanvasCtx();
  if (ctx) {
    const resolvedFam = fontFamily
      ? resolveAnnotationCssFontFamily(fontFamily)
      : 'Helvetica, Arial, sans-serif';
    const fStyle = fontStyle === 'italic' ? 'italic ' : '';
    const fWeight = fontWeight === 'bold' ? 'bold ' : '';
    ctx.font = `${fStyle}${fWeight}100px ${resolvedFam}`;
    const m = ctx.measureText('Hg');
    if (
      typeof m.fontBoundingBoxAscent === 'number' &&
      typeof m.fontBoundingBoxDescent === 'number' &&
      Number.isFinite(m.fontBoundingBoxAscent) &&
      Number.isFinite(m.fontBoundingBoxDescent) &&
      m.fontBoundingBoxAscent > 0
    ) {
      const fontBoxRatio = (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent) / 100;
      const overhangRatio = Math.max(0, (fontBoxRatio - lh) / 2);
      return overhangRatio > 0 ? safeFont * overhangRatio + 0.25 : 0;
    }
  }
  const fallbackOverhangRatio = Math.max(0, (1.14 - lh) / 2);
  return fallbackOverhangRatio > 0 ? safeFont * fallbackOverhangRatio + 0.25 : 0;
}

const twCapHeightRatioCache = new Map<string, number>();

export function clearTypewriterCapHeightCache(): void {
  twCapHeightRatioCache.clear();
}

/**
 * Cached top trim (in PDF pt at scale 1) that removes excess top accent air above
 * capital letters on line 1, leaving ~0.25pt symmetric clearance above cap height
 * (matching the ~0.25pt bottom descender clearance). Applied once to the top of the text block.
 */
export function getTypewriterTopTrimPt(
  fontSizePt: number,
  lineHeight = 1,
  fontFamily?: string,
  fontWeight?: 'normal' | 'bold',
  fontStyle?: 'normal' | 'italic'
): number {
  const safeFont = Math.max(4, fontSizePt || 12);
  const lh = Math.max(0.8, lineHeight || 1);
  const resolvedFam = fontFamily
    ? resolveAnnotationCssFontFamily(fontFamily)
    : 'Helvetica, Arial, sans-serif';
  const fStyle = fontStyle === 'italic' ? 'italic ' : '';
  const fWeight = fontWeight === 'bold' ? 'bold ' : '';
  const cacheKey = `${fStyle}|${fWeight}|${resolvedFam}`;

  let capRatio = twCapHeightRatioCache.get(cacheKey);
  if (capRatio === undefined) {
    capRatio = 0.718;
    const ctx = getTwCanvasCtx();
    if (ctx) {
      ctx.font = `${fStyle}${fWeight}100px ${resolvedFam}`;
      const m = ctx.measureText('H');
      if (
        typeof m.actualBoundingBoxAscent === 'number' &&
        Number.isFinite(m.actualBoundingBoxAscent) &&
        m.actualBoundingBoxAscent > 0
      ) {
        capRatio = m.actualBoundingBoxAscent / 100;
      }
    }
    twCapHeightRatioCache.set(cacheKey, capRatio);
  }

  const capHeightPt = safeFont * capRatio;
  const baselineOff = getTypewriterBaselineOffsetPt(
    safeFont,
    lh,
    fontFamily,
    fontWeight,
    fontStyle
  );
  return Math.max(0, baselineOff - capHeightPt - 0.25);
}

export function computeTypewriterInitialHeightPt(
  style: AnnotationStyle,
  text?: string
): number {
  const fontSizePt = Math.max(4, style.fontSize || 12);
  const lh = Math.max(0.8, style.lineHeight ?? 1);
  const borderPt = getTypewriterBorderPt(style);
  const padPt = getTypewriterPaddingPt(style);
  const descenderPadPt = getTypewriterDescenderBufferPt(
    fontSizePt,
    lh,
    style.fontFamily,
    style.fontWeight,
    style.fontStyle
  );
  const topTrimPt = getTypewriterTopTrimPt(
    fontSizePt,
    lh,
    style.fontFamily,
    style.fontWeight,
    style.fontStyle
  );
  const lineCount = isTypewriterEmptyOrPhantomNewline(text)
    ? 1
    : Math.max(1, (text || '').split('\n').length);
  return Math.max(
    6,
    lineCount * (fontSizePt * lh + (style.spaceBefore ?? 0) + (style.spaceAfter ?? 0)) +
      descenderPadPt -
      topTrimPt +
      padPt * 2 +
      borderPt * 2
  );
}

function measureContentWidthCanvasPt(annot: PdfAnnotation): number {
  const ctx = getTwCanvasCtx();
  const runs = getAnnotationRuns(annot);
  const lines = splitRunsIntoLines(runs);
  const style = annot.style;

  let maxLineW = 0;
  for (const line of lines) {
    let curW = 0;
    for (const seg of line) {
      const eff = { ...style, ...(seg.style || {}) };
      const baseSz = eff.fontSize || 12;
      const isSup = eff.textScript === 'superscript';
      const isSub = eff.textScript === 'subscript';
      const effSz = isSup || isSub ? Math.max(4, baseSz * 0.72) : baseSz;
      const scaleX = (eff.charScaleX ?? 100) / 100;
      const letterSp = eff.letterSpacing ?? 0;
      const wordSp = eff.wordSpacing ?? 0;
      const fontFam = resolveAnnotationCssFontFamily(eff.fontFamily);
      const fontSpec = `${eff.fontStyle === 'italic' ? 'italic ' : ''}${eff.fontWeight === 'bold' ? 'bold ' : ''}${effSz}px ${fontFam}`;

      const parts = seg.text.split(/(\t)/);
      for (const p of parts) {
        if (p === '\t') {
          let spaceW = effSz * 0.28;
          if (ctx) {
            ctx.font = fontSpec;
            spaceW = Math.max(2, ctx.measureText(' ').width);
          }
          const tabStop = Math.max(8, spaceW * 4);
          curW = Math.ceil((curW + 0.01) / tabStop) * tabStop;
        } else if (p.length > 0) {
          let w = p.length * effSz * 0.55;
          if (ctx) {
            ctx.font = fontSpec;
            w = ctx.measureText(p).width;
          }
          const spaceCount = (p.match(/ /g) || []).length;
          w = w * scaleX + Math.max(0, p.length - 1) * letterSp + spaceCount * wordSp;
          curW += Math.max(0, w);
        }
      }
    }
    if (curW > maxLineW) maxLineW = curW;
  }

  const indentPt = (style.textIndentLevel ?? 0) * 14;
  return maxLineW + indentPt;
}

function measureContentWidthDomPt(annot: PdfAnnotation): number | null {
  const host = getTwMeasureHost();
  if (!host) return null;

  const style = annot.style;
  const lh = Math.max(0.8, style.lineHeight ?? 1);
  const indentPt = (style.textIndentLevel ?? 0) * 14;
  const baseFontPt = Math.max(4, style.fontSize || 12);
  const isBaseSupOrSub =
    style.textScript === 'superscript' || style.textScript === 'subscript';
  const effBasePt = isBaseSupOrSub ? Math.max(2, baseFontPt * 0.72) : baseFontPt;

  host.replaceChildren();
  host.style.width = 'max-content';
  host.style.height = 'auto';

  const inner = document.createElement('div');
  inner.style.boxSizing = 'border-box';
  inner.style.fontFamily = resolveAnnotationCssFontFamily(style.fontFamily);
  inner.style.fontSize = `${effBasePt}px`;
  inner.style.fontWeight = style.fontWeight || 'normal';
  inner.style.fontStyle = style.fontStyle || 'normal';
  inner.style.fontKerning = 'none';
  inner.style.fontVariantLigatures = 'none';
  inner.style.lineHeight = String(lh);
  inner.style.paddingLeft = `${indentPt}px`;
  inner.style.whiteSpace = 'pre';
  inner.style.wordBreak = 'normal';
  inner.style.overflowWrap = 'normal';
  inner.style.tabSize = '4';

  const runs = getAnnotationRuns(annot);
  const runLines = splitRunsIntoLines(runs);

  for (const line of runLines) {
    const lineEl = document.createElement('div');
    lineEl.style.boxSizing = 'content-box';
    lineEl.style.width = 'max-content';
    lineEl.style.minHeight = `${baseFontPt * lh}px`;
    if (line.length === 0) {
      lineEl.textContent = '\u200B';
    } else {
      for (const seg of line) {
        const eff = { ...style, ...(seg.style || {}) };
        const span = document.createElement('span');
        const baseSz = eff.fontSize || 12;
        const isSup = eff.textScript === 'superscript';
        const isSub = eff.textScript === 'subscript';
        const effSz = isSup || isSub ? Math.max(4, baseSz * 0.72) : baseSz;
        const scaleX = eff.charScaleX && eff.charScaleX !== 100 ? eff.charScaleX / 100 : 1;

        span.style.fontFamily = resolveAnnotationCssFontFamily(eff.fontFamily);
        span.style.fontSize = `${effSz}px`;
        span.style.fontWeight = eff.fontWeight || 'normal';
        span.style.fontStyle = eff.fontStyle || 'normal';
        span.style.fontKerning = 'none';
        span.style.fontVariantLigatures = 'none';
        if (eff.letterSpacing) {
          span.style.letterSpacing = `${eff.letterSpacing}px`;
        }
        if (eff.wordSpacing) {
          span.style.wordSpacing = `${eff.wordSpacing}px`;
        }
        if (scaleX !== 1) {
          span.style.display = 'inline-block';
          span.style.transform = `scaleX(${scaleX})`;
          span.style.transformOrigin = 'left center';
        }
        span.textContent = seg.text;
        lineEl.appendChild(span);
      }
    }
    inner.appendChild(lineEl);
  }

  host.appendChild(inner);

  let maxW = host.getBoundingClientRect().width;
  let maxScaledW = 0;
  for (const lineEl of Array.from(inner.children) as HTMLElement[]) {
    let lineW = 0;
    for (const span of Array.from(lineEl.children) as HTMLElement[]) {
      lineW += span.getBoundingClientRect().width;
    }
    if (lineW > maxScaledW) maxScaledW = lineW;
  }
  maxW = Math.max(maxW, maxScaledW + indentPt);
  return maxW;
}

export function measureTypewriterContentAtScale1Pt(annot: PdfAnnotation): {
  contentW: number;
  contentH: number;
  lineCount: number;
} {
  const style = annot.style;
  const baseFontPt = Math.max(4, style.fontSize || 12);
  const isBaseSupOrSub =
    style.textScript === 'superscript' || style.textScript === 'subscript';
  const effBaseFontPt = isBaseSupOrSub ? Math.max(2, baseFontPt * 0.72) : baseFontPt;
  const lh = Math.max(0.8, style.lineHeight ?? 1);
  const indentPt = (style.textIndentLevel ?? 0) * 14;
  const spaceBeforePt = style.spaceBefore ?? 0;
  const spaceAfterPt = style.spaceAfter ?? 0;

  if (isTypewriterEmptyOrPhantomNewline(annot.text)) {
    const descenderPadPt = getTypewriterDescenderBufferPt(
      effBaseFontPt,
      lh,
      style.fontFamily,
      style.fontWeight,
      style.fontStyle
    );
    const topTrimPt = getTypewriterTopTrimPt(
      effBaseFontPt,
      lh,
      style.fontFamily,
      style.fontWeight,
      style.fontStyle
    );
    const singleLineH = Math.max(
      4,
      effBaseFontPt * lh + spaceBeforePt + spaceAfterPt + descenderPadPt - topTrimPt
    );
    return { contentW: indentPt, contentH: singleLineH, lineCount: 1 };
  }

  const runs = getAnnotationRuns(annot);
  const runLines = splitRunsIntoLines(runs);
  const lineCount = Math.max(1, runLines.length);

  let totalLinesH = 0;
  let firstLineMaxFontPt = effBaseFontPt;
  let firstLineFontFam = style.fontFamily;
  let firstLineFontWeight = style.fontWeight;
  let firstLineFontStyle = style.fontStyle;
  let lastLineMaxFontPt = effBaseFontPt;
  let lastLineFontFam = style.fontFamily;
  let lastLineFontWeight = style.fontWeight;
  let lastLineFontStyle = style.fontStyle;
  for (let lIdx = 0; lIdx < runLines.length; lIdx++) {
    const line = runLines[lIdx];
    let maxLineFontPt = effBaseFontPt;
    let lineFontFam = style.fontFamily;
    let lineFontWeight = style.fontWeight;
    let lineFontStyle = style.fontStyle;
    for (const seg of line) {
      const eff = { ...style, ...(seg.style || {}) };
      const segBase = eff.fontSize || 12;
      const segSupOrSub =
        eff.textScript === 'superscript' || eff.textScript === 'subscript';
      const segSz = segSupOrSub ? Math.max(2, segBase * 0.72) : segBase;
      if (segSz > maxLineFontPt) {
        maxLineFontPt = segSz;
        lineFontFam = eff.fontFamily;
        lineFontWeight = eff.fontWeight;
        lineFontStyle = eff.fontStyle;
      }
    }
    totalLinesH += maxLineFontPt * lh;
    if (lIdx === 0) {
      firstLineMaxFontPt = maxLineFontPt;
      firstLineFontFam = lineFontFam;
      firstLineFontWeight = lineFontWeight;
      firstLineFontStyle = lineFontStyle;
    }
    lastLineMaxFontPt = maxLineFontPt;
    lastLineFontFam = lineFontFam;
    lastLineFontWeight = lineFontWeight;
    lastLineFontStyle = lineFontStyle;
  }
  const descenderPadPt = getTypewriterDescenderBufferPt(
    lastLineMaxFontPt,
    lh,
    lastLineFontFam,
    lastLineFontWeight,
    lastLineFontStyle
  );
  const topTrimPt = getTypewriterTopTrimPt(
    firstLineMaxFontPt,
    lh,
    firstLineFontFam,
    firstLineFontWeight,
    firstLineFontStyle
  );
  const contentH = Math.max(
    4,
    totalLinesH + lineCount * (spaceBeforePt + spaceAfterPt) + descenderPadPt - topTrimPt
  );

  const domW = measureContentWidthDomPt(annot);
  const canvasW = measureContentWidthCanvasPt(annot);
  const contentW = domW !== null ? Math.max(domW, canvasW) : canvasW;

  return { contentW, contentH, lineCount };
}

export function measureTypewriterNaturalOuterWidthPt(annot: PdfAnnotation): number {
  const borderPt = getTypewriterBorderPt(annot.style);
  const padPt = getTypewriterPaddingPt(annot.style);
  const { contentW } = measureTypewriterContentAtScale1Pt(annot);
  return Math.max(4, contentW + padPt * 2 + borderPt * 2);
}

export function getTypewriterScaledOuterHeightPt(
  annot: PdfAnnotation,
  fitScale = 1
): number {
  const borderPt = getTypewriterBorderPt(annot.style);
  const padPt = getTypewriterPaddingPt(annot.style);
  const { contentH } = measureTypewriterContentAtScale1Pt(annot);
  return Math.max(4, contentH * fitScale + padPt * 2 + borderPt * 2);
}

export function getTypewriterBaselineOffsetFromTopPt(
  annot: PdfAnnotation,
  fitScale = 1
): number {
  const borderPt = getTypewriterBorderPt(annot.style);
  const padPt = getTypewriterPaddingPt(annot.style);
  const style = annot.style;
  const baseFontPt = style.fontSize || 12;
  const isBaseSupOrSub =
    style.textScript === 'superscript' || style.textScript === 'subscript';
  let line1MetricPt = isBaseSupOrSub ? Math.max(2, baseFontPt * 0.72) : baseFontPt;
  let line1FontFam = style.fontFamily;
  let line1FontWeight = style.fontWeight;
  let line1FontStyle = style.fontStyle;

  const firstLine = splitRunsIntoLines(getAnnotationRuns(annot))[0] || [];
  for (const seg of firstLine) {
    const eff = { ...style, ...(seg.style || {}) };
    const segBase = eff.fontSize || 12;
    const segSupOrSub =
      eff.textScript === 'superscript' || eff.textScript === 'subscript';
    const segSz = segSupOrSub ? Math.max(2, segBase * 0.72) : segBase;
    if (segSz > line1MetricPt) {
      line1MetricPt = segSz;
      line1FontFam = eff.fontFamily;
      line1FontWeight = eff.fontWeight;
      line1FontStyle = eff.fontStyle;
    }
  }

  const effFontPt = Math.max(2, line1MetricPt * fitScale);
  const lh = Math.max(0.8, style.lineHeight ?? 1);
  const spaceBeforePt = (style.spaceBefore ?? 0) * fitScale;
  const topTrimPt =
    getTypewriterTopTrimPt(
      line1MetricPt,
      lh,
      line1FontFam,
      line1FontWeight,
      line1FontStyle
    ) * fitScale;
  return (
    borderPt +
    padPt +
    spaceBeforePt +
    getTypewriterBaselineOffsetPt(
      effFontPt,
      lh,
      line1FontFam,
      line1FontWeight,
      line1FontStyle
    ) -
    topTrimPt
  );
}

/**
 * Computes the uniform font down-scale factor in (0, 1] when a Typewriter box
 * has been resized smaller than its text content (`typewriterShrinkToFit`).
 * Strictly capped at 1.0 so font size never scales larger than the configured base size.
 */
export function computeTypewriterFitScale(
  annot: PdfAnnotation,
  boxWidthPt: number,
  boxHeightPt: number,
  options?: { ignoreWidth?: boolean; ignoreHeight?: boolean }
): number {
  if (
    annot.type !== 'typewriter' ||
    !isTypewriterAutoShrinkEnabled(annot) ||
    !annot.typewriterShrinkToFit
  ) {
    return 1;
  }
  const baseFontPt = Math.max(4, annot.style.fontSize || 12);
  const minFontPt = Math.min(3, baseFontPt);
  const minScale = minFontPt / baseFontPt;

  const borderPt = getTypewriterBorderPt(annot.style);
  const padPt = getTypewriterPaddingPt(annot.style);
  const { contentW, contentH } = measureTypewriterContentAtScale1Pt(annot);

  let wScale = 1;
  if (!options?.ignoreWidth && (annot.text || '').length > 0 && contentW > 0) {
    const exactAvailW = Math.max(2, boxWidthPt - padPt * 2 - borderPt * 2);
    const adjAvailW = exactAvailW < contentW ? Math.max(2, exactAvailW - 0.5) : exactAvailW;
    wScale = adjAvailW / contentW;
  }

  let hScale = 1;
  if (!options?.ignoreHeight && contentH > 0) {
    const availH = Math.max(2, boxHeightPt - padPt * 2 - borderPt * 2);
    hScale = availH / contentH;
  }

  const raw = Math.min(1, wScale, hScale);
  return Math.max(minScale, Math.min(1, raw));
}

function measurePlaceholderFloorWidthPt(annot: PdfAnnotation): number {
  const fontPt = Math.max(4, annot.style.fontSize || 12);
  const borderPt = getTypewriterBorderPt(annot.style);
  const padPt = getTypewriterPaddingPt(annot.style);
  const ctx = getTwCanvasCtx();
  let sampleW = fontPt * 3.4;
  if (ctx) {
    const fStyle = annot.style.fontStyle === 'italic' ? 'italic ' : '';
    const fWeight = annot.style.fontWeight === 'bold' ? 'bold ' : '';
    ctx.font = `${fStyle}${fWeight}${fontPt}px ${resolveAnnotationCssFontFamily(annot.style.fontFamily)}`;
    sampleW = ctx.measureText('Sample').width;
  }
  return Math.max(24, Math.ceil(sampleW) + 8 + padPt * 2 + borderPt * 2);
}

export function normalizeTypewriterRotationDeg(deg?: number): 0 | 90 | 180 | 270 {
  if (!deg || !Number.isFinite(deg)) return 0;
  const m = (((Math.round(deg / 90) * 90) % 360) + 360) % 360;
  if (m === 90 || m === 180 || m === 270) return m;
  return 0;
}

export function resolveTypewriterLocalSizePt(
  annot: Pick<PdfAnnotation, 'width' | 'height' | 'rotation'>,
  pageWidthPt: number,
  pageHeightPt: number
): {
  rotDeg: 0 | 90 | 180 | 270;
  aabbWidthPt: number;
  aabbHeightPt: number;
  localWidthPt: number;
  localHeightPt: number;
} {
  const pw = Math.max(1, pageWidthPt || 612);
  const ph = Math.max(1, pageHeightPt || 792);
  const rotDeg = normalizeTypewriterRotationDeg(annot.rotation);
  const aabbWidthPt = annot.width * pw;
  const aabbHeightPt = annot.height * ph;
  const isQuarter = rotDeg === 90 || rotDeg === 270;
  return {
    rotDeg,
    aabbWidthPt,
    aabbHeightPt,
    localWidthPt: isQuarter ? aabbHeightPt : aabbWidthPt,
    localHeightPt: isQuarter ? aabbWidthPt : aabbHeightPt,
  };
}

interface LocalTypewriterFrame {
  rotDeg: 0 | 90 | 180 | 270;
  pw: number;
  ph: number;
  localPageW: number;
  localPageH: number;
  lx: number;
  ly: number;
  lw: number;
  lh: number;
}

function viewportBoxToLocalFrame(
  annot: Pick<PdfAnnotation, 'x' | 'y' | 'width' | 'height' | 'rotation'>,
  pageWidthPt: number,
  pageHeightPt: number
): LocalTypewriterFrame {
  const pw = Math.max(1, pageWidthPt || 612);
  const ph = Math.max(1, pageHeightPt || 792);
  const rotDeg = normalizeTypewriterRotationDeg(annot.rotation);
  const x = annot.x * pw;
  const y = annot.y * ph;
  const w = annot.width * pw;
  const h = annot.height * ph;

  if (rotDeg === 90) {
    return {
      rotDeg,
      pw,
      ph,
      localPageW: ph,
      localPageH: pw,
      lx: y,
      ly: pw - (x + w),
      lw: h,
      lh: w,
    };
  }
  if (rotDeg === 180) {
    return {
      rotDeg,
      pw,
      ph,
      localPageW: pw,
      localPageH: ph,
      lx: pw - (x + w),
      ly: ph - (y + h),
      lw: w,
      lh: h,
    };
  }
  if (rotDeg === 270) {
    return {
      rotDeg,
      pw,
      ph,
      localPageW: ph,
      localPageH: pw,
      lx: ph - (y + h),
      ly: x,
      lw: h,
      lh: w,
    };
  }
  return {
    rotDeg,
    pw,
    ph,
    localPageW: pw,
    localPageH: ph,
    lx: x,
    ly: y,
    lw: w,
    lh: h,
  };
}

function localFrameBoxToViewport(
  frame: Pick<LocalTypewriterFrame, 'rotDeg' | 'pw' | 'ph'>,
  lx: number,
  ly: number,
  lw: number,
  lh: number
): { xPt: number; yPt: number; wPt: number; hPt: number } {
  const { rotDeg, pw, ph } = frame;
  if (rotDeg === 90) {
    return { xPt: pw - (ly + lh), yPt: lx, wPt: lh, hPt: lw };
  }
  if (rotDeg === 180) {
    return { xPt: pw - (lx + lw), yPt: ph - (ly + lh), wPt: lw, hPt: lh };
  }
  if (rotDeg === 270) {
    return { xPt: ly, yPt: ph - (lx + lw), wPt: lh, hPt: lw };
  }
  return { xPt: lx, yPt: ly, wPt: lw, hPt: lh };
}

function mapViewportHandleToLocal(
  handle: TypewriterResizeHandle,
  rotDeg: 0 | 90 | 180 | 270
): TypewriterResizeHandle {
  if (rotDeg === 0) return handle;
  if (handle === 'p1' || handle === 'p2' || handle === 'ptr') return handle;
  const mapEdge = (ch: string): string => {
    if (rotDeg === 90) {
      return ch === 'n' ? 'w' : ch === 'e' ? 'n' : ch === 's' ? 'e' : ch === 'w' ? 's' : ch;
    }
    if (rotDeg === 180) {
      return ch === 'n' ? 's' : ch === 's' ? 'n' : ch === 'e' ? 'w' : ch === 'w' ? 'e' : ch;
    }
    return ch === 'n' ? 'e' : ch === 'e' ? 's' : ch === 's' ? 'w' : ch === 'w' ? 'n' : ch;
  };
  let hasN = false;
  let hasS = false;
  let hasW = false;
  let hasE = false;
  for (const ch of handle) {
    const mapped = mapEdge(ch);
    if (mapped === 'n') hasN = true;
    else if (mapped === 's') hasS = true;
    else if (mapped === 'w') hasW = true;
    else if (mapped === 'e') hasE = true;
  }
  return `${hasN ? 'n' : hasS ? 's' : ''}${hasW ? 'w' : hasE ? 'e' : ''}` as TypewriterResizeHandle;
}

/**
 * Live growth/shrink while typing inside a Typewriter box:
 * Expands width horizontally (along the rotated reading axis) as characters grow
 * and height vertically (along the rotated line-stacking axis) as newlines are added,
 * keeping horizontal alignment and line-1 baseline anchored across 0/90/180/270 rotations.
 */
export function computeTypewriterTypingPatch(
  prevAnnot: PdfAnnotation,
  nextAnnot: PdfAnnotation,
  pageWidthPt: number,
  pageHeightPt: number
): Partial<Pick<PdfAnnotation, 'x' | 'y' | 'width' | 'height'>> | null {
  if (prevAnnot.type !== 'typewriter' || nextAnnot.type !== 'typewriter') return null;

  const frame = viewportBoxToLocalFrame(prevAnnot, pageWidthPt, pageHeightPt);
  const { pw, ph, localPageW, localPageH, lx: curXPt, ly: curYPt, lw: curWPt, lh: curHPt } = frame;

  const prevFitScale = computeTypewriterFitScale(prevAnnot, curWPt, curHPt);
  const activeScale =
    isTypewriterAutoShrinkEnabled(prevAnnot) && prevAnnot.typewriterShrinkToFit ? prevFitScale : 1;

  const borderPt = getTypewriterBorderPt(nextAnnot.style);
  const padPt = getTypewriterPaddingPt(nextAnnot.style);
  const padXPt = padPt * 2;

  const prevContent = measureTypewriterContentAtScale1Pt(prevAnnot);
  const nextContent = measureTypewriterContentAtScale1Pt(nextAnnot);

  const prevIsEmpty = isTypewriterEmptyOrPhantomNewline(prevAnnot.text);
  const nextIsEmpty = isTypewriterEmptyOrPhantomNewline(nextAnnot.text);

  const prevTightWPt = Math.max(
    6,
    borderPt * 2 + 4,
    borderPt * 2 + padXPt + 4,
    prevContent.contentW * activeScale + padXPt + borderPt * 2
  );
  const prevNeededWPt = prevIsEmpty
    ? measurePlaceholderFloorWidthPt(prevAnnot) * activeScale
    : prevTightWPt;
  const nextTightWPt = Math.max(
    6,
    borderPt * 2 + 4,
    borderPt * 2 + padXPt + 4,
    nextContent.contentW * activeScale + padXPt + borderPt * 2
  );
  const nextNeededWPt = nextIsEmpty
    ? measurePlaceholderFloorWidthPt(nextAnnot) * activeScale
    : nextTightWPt;

  const hasManualExtraW =
    !prevIsEmpty && curWPt > prevNeededWPt + 4 && !prevAnnot.typewriterShrinkToFit;
  const targetWPt = hasManualExtraW
    ? Math.max(curWPt, nextNeededWPt)
    : nextNeededWPt;

  const prevNeededHPt = prevContent.contentH * activeScale + padPt * 2 + borderPt * 2;
  const nextNeededHPt = nextContent.contentH * activeScale + padPt * 2 + borderPt * 2;
  const hasManualExtraH =
    curHPt > prevNeededHPt + 4 && !prevAnnot.typewriterShrinkToFit;
  const targetHPt = hasManualExtraH
    ? Math.max(curHPt, nextNeededHPt)
    : Math.max(6, nextNeededHPt);

  const align = nextAnnot.style.textAlign || nextAnnot.textAlign || 'left';
  let nextXPt = curXPt;
  let clampedWPt = targetWPt;

  if (align === 'center') {
    const centerPt = curXPt + curWPt / 2;
    clampedWPt = Math.min(localPageW, targetWPt);
    nextXPt = Math.max(0, Math.min(localPageW - clampedWPt, centerPt - clampedWPt / 2));
  } else if (align === 'right') {
    const rightPt = curXPt + curWPt;
    clampedWPt = Math.min(rightPt, targetWPt);
    nextXPt = Math.max(0, rightPt - clampedWPt);
  } else {
    clampedWPt = Math.min(localPageW - curXPt, targetWPt);
  }

  const clampedHPt = Math.min(localPageH - curYPt, targetHPt);

  const xChanged = Math.abs(nextXPt - curXPt) > 0.05;
  const wChanged = Math.abs(clampedWPt - curWPt) > 0.05;
  const hChanged = Math.abs(clampedHPt - curHPt) > 0.05;
  if (!xChanged && !wChanged && !hChanged) return null;

  const vp = localFrameBoxToViewport(
    frame,
    xChanged ? nextXPt : curXPt,
    curYPt,
    wChanged ? clampedWPt : curWPt,
    hChanged ? clampedHPt : curHPt
  );
  if (prevAnnot.horizontalCenterLocked) {
    vp.xPt = Math.max(0, (pw - vp.wPt) / 2);
  }

  const origXPt = prevAnnot.x * pw;
  const origYPt = prevAnnot.y * ph;
  const origWPt = prevAnnot.width * pw;
  const origHPt = prevAnnot.height * ph;

  const patch: Partial<Pick<PdfAnnotation, 'x' | 'y' | 'width' | 'height'>> = {};
  if (Math.abs(vp.xPt - origXPt) > 0.05) {
    patch.x = Math.max(0, Math.min(1 - PAGE_CLAMP_EPS, vp.xPt / pw));
  }
  if (Math.abs(vp.yPt - origYPt) > 0.05) {
    patch.y = Math.max(0, Math.min(1 - PAGE_CLAMP_EPS, vp.yPt / ph));
  }
  if (Math.abs(vp.wPt - origWPt) > 0.05) {
    const effX = patch.x ?? prevAnnot.x;
    patch.width = Math.max(0.005, Math.min(1 - effX, vp.wPt / pw));
  }
  if (Math.abs(vp.hPt - origHPt) > 0.05) {
    const effY = patch.y ?? prevAnnot.y;
    patch.height = Math.max(0.005, Math.min(1 - effY, vp.hPt / ph));
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

/**
 * On edit commit / blur: trims excess live-editing `caretBufferPt` right padding so the
 * committed box hugs the text tightly (retaining symmetric padding when bordered or filled).
 * Never shrinks a box that the user manually widened beyond the live-editing width.
 */
export function computeTypewriterBlurTrimPatch(
  annot: PdfAnnotation,
  pageWidthPt: number,
  pageHeightPt: number
): Partial<Pick<PdfAnnotation, 'x' | 'y' | 'width' | 'height'>> | null {
  if (
    annot.type !== 'typewriter' ||
    annot.typewriterShrinkToFit ||
    isTypewriterEmptyOrPhantomNewline(annot.text)
  ) {
    return null;
  }

  const frame = viewportBoxToLocalFrame(annot, pageWidthPt, pageHeightPt);
  const { pw, ph, localPageW, localPageH, lx: curXPt, ly: curYPt, lw: curWPt, lh: curHPt } = frame;

  const borderPt = getTypewriterBorderPt(annot.style);
  const padPt = getTypewriterPaddingPt(annot.style);
  const padXPt = padPt * 2;
  const content = measureTypewriterContentAtScale1Pt(annot);

  const tightWPt = Math.max(
    6,
    borderPt * 2 + 4,
    borderPt * 2 + padXPt + 4,
    content.contentW + padXPt + borderPt * 2
  );
  const placeholderWPt = measurePlaceholderFloorWidthPt(annot);

  const tightHPt = Math.max(6, content.contentH + padPt * 2 + borderPt * 2);

  // Trim minor residual excess or leftover placeholder width for short text without shrinking manually widened boxes
  const shouldTrimW =
    curWPt > tightWPt + 0.05 &&
    (curWPt <= tightWPt + 4 || Math.abs(curWPt - placeholderWPt) <= 3);
  const shouldTrimH = curHPt > tightHPt + 0.05 && curHPt <= tightHPt + 4;
  if (!shouldTrimW && !shouldTrimH) return null;

  const targetWPt = shouldTrimW ? tightWPt : curWPt;
  const targetHPt = shouldTrimH ? tightHPt : curHPt;

  const align = annot.style.textAlign || annot.textAlign || 'left';
  let nextXPt = curXPt;
  let clampedWPt = targetWPt;

  if (align === 'center') {
    const centerPt = curXPt + curWPt / 2;
    clampedWPt = Math.min(localPageW, targetWPt);
    nextXPt = Math.max(0, Math.min(localPageW - clampedWPt, centerPt - clampedWPt / 2));
  } else if (align === 'right') {
    const rightPt = curXPt + curWPt;
    clampedWPt = Math.min(rightPt, targetWPt);
    nextXPt = Math.max(0, rightPt - clampedWPt);
  } else {
    clampedWPt = Math.min(localPageW - curXPt, targetWPt);
  }

  const clampedHPt = Math.min(localPageH - curYPt, targetHPt);

  const vp = localFrameBoxToViewport(frame, nextXPt, curYPt, clampedWPt, clampedHPt);
  if (annot.horizontalCenterLocked) {
    vp.xPt = Math.max(0, (pw - vp.wPt) / 2);
  }

  const origXPt = annot.x * pw;
  const origYPt = annot.y * ph;
  const origWPt = annot.width * pw;
  const origHPt = annot.height * ph;

  const patch: Partial<Pick<PdfAnnotation, 'x' | 'y' | 'width' | 'height'>> = {};
  if (Math.abs(vp.xPt - origXPt) > 0.05) {
    patch.x = Math.max(0, Math.min(1 - PAGE_CLAMP_EPS, vp.xPt / pw));
  }
  if (Math.abs(vp.yPt - origYPt) > 0.05) {
    patch.y = Math.max(0, Math.min(1 - PAGE_CLAMP_EPS, vp.yPt / ph));
  }
  if (Math.abs(vp.wPt - origWPt) > 0.05) {
    const effX = patch.x ?? annot.x;
    patch.width = Math.max(0.005, Math.min(1 - effX, vp.wPt / pw));
  }
  if (Math.abs(vp.hPt - origHPt) > 0.05) {
    const effY = patch.y ?? annot.y;
    patch.height = Math.max(0.005, Math.min(1 - effY, vp.hPt / ph));
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

/**
 * Computes Typewriter box geometry during resize handle drag:
 * - When `autoShrink` is OFF: resizes box bounds freely at text scale 1.0 without shrinking font.
 * - When `autoShrink` is ON: scaling box smaller than text content scales the font down so text fits
 *   inside (never > base fontSize), anchoring line-1 baseline across 0/90/180/270 rotations, and
 *   cleanly unlatching `typewriterShrinkToFit` when resized back to or larger than natural size.
 */
export function computeTypewriterResizePatch(
  orig: PdfAnnotation,
  params: {
    handle: TypewriterResizeHandle;
    dxPt: number;
    dyPt: number;
    snappedXPt: number | null;
    snappedYPt?: number | null;
    pageWidthPt: number;
    pageHeightPt: number;
  }
): Partial<PdfAnnotation> {
  const { handle: rawHandle, dxPt: vpDxPt, dyPt: vpDyPt, snappedXPt, snappedYPt, pageWidthPt, pageHeightPt } = params;
  const frame = viewportBoxToLocalFrame(orig, pageWidthPt, pageHeightPt);
  const { rotDeg, pw, ph, localPageW, localPageH, lx: origLeft, ly: origTop, lw: origW, lh: origH } = frame;
  const origRight = origLeft + origW;
  const origBottom = origTop + origH;

  const handle = mapViewportHandleToLocal(rawHandle, rotDeg);
  const dxPt =
    rotDeg === 90
      ? vpDyPt
      : rotDeg === 180
      ? -vpDxPt
      : rotDeg === 270
      ? -vpDyPt
      : vpDxPt;
  const dyPt =
    rotDeg === 90
      ? -vpDxPt
      : rotDeg === 180
      ? -vpDyPt
      : rotDeg === 270
      ? vpDxPt
      : vpDyPt;
  const localSnappedX =
    rotDeg === 90
      ? (snappedYPt ?? null)
      : rotDeg === 180
      ? (snappedXPt !== null ? pw - snappedXPt : null)
      : rotDeg === 270
      ? (snappedYPt !== undefined && snappedYPt !== null ? ph - snappedYPt : null)
      : snappedXPt;

  const borderPt = getTypewriterBorderPt(orig.style);
  const padPt = getTypewriterPaddingPt(orig.style);
  const minBoxW = Math.max(10, borderPt * 2 + padPt * 2 + 6);

  let candLeft = origLeft;
  let candRight = origRight;
  if (orig.horizontalCenterLocked && rotDeg !== 90 && rotDeg !== 270) {
    if (handle.includes('w')) {
      const rawLeft = localSnappedX !== null ? localSnappedX : origLeft + dxPt;
      const halfW = Math.max(minBoxW / 2, Math.min(localPageW / 2, localPageW / 2 - rawLeft));
      candLeft = localPageW / 2 - halfW;
      candRight = localPageW / 2 + halfW;
    } else if (handle.includes('e')) {
      const rawRight = localSnappedX !== null ? localSnappedX : origRight + dxPt;
      const halfW = Math.max(minBoxW / 2, Math.min(localPageW / 2, rawRight - localPageW / 2));
      candLeft = localPageW / 2 - halfW;
      candRight = localPageW / 2 + halfW;
    }
  } else {
    if (handle.includes('w')) {
      const rawLeft = localSnappedX !== null ? localSnappedX : origLeft + dxPt;
      candLeft = Math.max(0, Math.min(origRight - minBoxW, rawLeft));
    }
    if (handle.includes('e')) {
      const rawRight = localSnappedX !== null ? localSnappedX : origRight + dxPt;
      candRight = Math.min(localPageW, Math.max(origLeft + minBoxW, rawRight));
    }
  }
  const candW = Math.max(minBoxW, candRight - candLeft);

  const autoShrink = isTypewriterAutoShrinkEnabled(orig);
  const hasVertical = handle.includes('n') || handle.includes('s');

  if (!autoShrink) {
    const minFreeH = Math.max(6, borderPt * 2 + padPt * 2 + 4);
    let nextTop = origTop;
    let nextH = origH;
    if (handle.includes('n')) {
      nextTop = Math.max(0, Math.min(origBottom - minFreeH, origTop + dyPt));
      nextH = Math.max(minFreeH, origBottom - nextTop);
    } else if (handle.includes('s')) {
      nextH = Math.max(minFreeH, Math.min(localPageH - origTop, origH + dyPt));
    }
    const clampedTop = Math.max(0, Math.min(localPageH - minFreeH, nextTop));
    const clampedH = Math.max(minFreeH, Math.min(localPageH - clampedTop, nextH));
    const vp = localFrameBoxToViewport(frame, candLeft, clampedTop, candW, clampedH);
    if (orig.horizontalCenterLocked) {
      vp.xPt = Math.max(0, (pw - vp.wPt) / 2);
    }
    return {
      x: Math.max(0, vp.xPt / pw),
      y: Math.max(0, vp.yPt / ph),
      width: Math.min(1, vp.wPt / pw),
      height: Math.min(1, vp.hPt / ph),
      typewriterShrinkToFit: false,
    };
  }

  const origFitScale = computeTypewriterFitScale(orig, origW, origH);
  const origBaselineY = origTop + getTypewriterBaselineOffsetFromTopPt(orig, origFitScale);

  const natural1W = measureTypewriterNaturalOuterWidthPt(orig);
  const natural1H = getTypewriterScaledOuterHeightPt(orig, 1);

  const baseFontPt = Math.max(4, orig.style.fontSize || 12);
  const minScale = Math.min(3, baseFontPt) / baseFontPt;
  const minBoxH = Math.max(4, getTypewriterScaledOuterHeightPt(orig, minScale));

  const candidateShrinkAnnot: PdfAnnotation = {
    ...orig,
    style: { ...orig.style, autoShrink: true },
    typewriterShrinkToFit: true,
  };

  let fitScale = 1;
  let nextTop = origTop;
  let nextH = origH;

  if (!hasVertical) {
    fitScale = computeTypewriterFitScale(candidateShrinkAnnot, candW, Math.max(origH, natural1H), {
      ignoreHeight: origH <= natural1H + 0.5,
    });
    const baselineOff = getTypewriterBaselineOffsetFromTopPt(orig, fitScale);
    const scaledH = getTypewriterScaledOuterHeightPt(orig, fitScale);
    nextH = origH <= natural1H + 0.5 ? Math.max(minBoxH, scaledH) : origH;
    nextTop = origBaselineY - baselineOff;
  } else {
    const candH = handle.includes('s')
      ? Math.max(minBoxH, origH + dyPt)
      : Math.max(minBoxH, origH - dyPt);

    fitScale = computeTypewriterFitScale(candidateShrinkAnnot, candW, candH);
    const baselineOff = getTypewriterBaselineOffsetFromTopPt(orig, fitScale);
    const scaledH = getTypewriterScaledOuterHeightPt(orig, fitScale);

    if (candH <= natural1H + 0.5 || !handle.includes('n')) {
      nextTop = origBaselineY - baselineOff;
      nextH =
        candH <= natural1H + 0.5
          ? Math.max(minBoxH, scaledH, Math.min(candH, natural1H))
          : Math.max(minBoxH, candH);
    } else {
      const below1 = natural1H - getTypewriterBaselineOffsetFromTopPt(orig, 1);
      nextH = Math.max(minBoxH, candH);
      nextTop = origBaselineY + below1 - nextH;
    }
  }

  const clampedTop = Math.max(0, Math.min(localPageH - minBoxH, nextTop));
  const clampedH = Math.max(minBoxH, Math.min(localPageH - clampedTop, nextH));
  const shouldShrinkMode = candW < natural1W - 0.5 || clampedH < natural1H - 0.5;

  const vp = localFrameBoxToViewport(frame, candLeft, clampedTop, candW, clampedH);
  if (orig.horizontalCenterLocked) {
    vp.xPt = Math.max(0, (pw - vp.wPt) / 2);
  }

  return {
    x: Math.max(0, vp.xPt / pw),
    y: Math.max(0, vp.yPt / ph),
    width: Math.min(1, vp.wPt / pw),
    height: Math.min(1, vp.hPt / ph),
    typewriterShrinkToFit: shouldShrinkMode,
  };
}

const STYLE_KEYS_AFFECTING_TW_LAYOUT = new Set<string>([
  'fontSize',
  'fontFamily',
  'fontWeight',
  'fontStyle',
  'textScript',
  'charScaleX',
  'letterSpacing',
  'wordSpacing',
  'lineHeight',
  'spaceBefore',
  'spaceAfter',
  'textIndentLevel',
  'strokeWidth',
  'borderOpacity',
  'strokeColor',
  'fillColor',
  'fillOpacity',
  'paddingPt',
  'listType',
]);

const CHROME_ONLY_TW_STYLE_KEYS = new Set<string>([
  'paddingPt',
  'fillColor',
  'fillOpacity',
  'strokeColor',
  'strokeWidth',
  'borderOpacity',
  'lineStyle',
  'opacity',
  'blendMode',
]);

export function applyTypewriterLayoutAfterStyleChange(
  prevAnnot: PdfAnnotation,
  nextAnnot: PdfAnnotation,
  dim: Pick<PageDimension, 'width' | 'height'> | undefined,
  changedStyleKeys: string[]
): PdfAnnotation {
  if (nextAnnot.type !== 'typewriter') return nextAnnot;
  const prevBorderPt = getTypewriterBorderPt(prevAnnot.style);
  const prevPadPt = getTypewriterPaddingPt(prevAnnot.style);
  const nextBorderPt = getTypewriterBorderPt(nextAnnot.style);
  const nextPadPt = getTypewriterPaddingPt(nextAnnot.style);
  const deltaChrome = nextBorderPt + nextPadPt - (prevBorderPt + prevPadPt);

  const chromeFlipped =
    !prevAnnot.typewriterShrinkToFit &&
    hasTypewriterBoxBackgroundOrBorder(prevAnnot.style) !==
      hasTypewriterBoxBackgroundOrBorder(nextAnnot.style);
  const affectsLayout =
    chromeFlipped ||
    Math.abs(deltaChrome) >= 1e-4 ||
    changedStyleKeys.some((k) => STYLE_KEYS_AFFECTING_TW_LAYOUT.has(k));
  if (!affectsLayout) return nextAnnot;

  const frame = viewportBoxToLocalFrame(
    prevAnnot,
    dim?.width || 612,
    dim?.height || 792
  );
  const { pw, ph, localPageW, localPageH, lx: prevXPt, ly: prevYPt, lw: prevWPt, lh: prevHPt } = frame;

  const prevFitScale = computeTypewriterFitScale(prevAnnot, prevWPt, prevHPt);
  const prevBaselineY = prevYPt + getTypewriterBaselineOffsetFromTopPt(prevAnnot, prevFitScale);
  const align = nextAnnot.style.textAlign || nextAnnot.textAlign || 'left';

  // When ONLY box chrome changes (padding, border, fill), adjust box edges symmetrically by
  // deltaChrome so the text remains completely stationary and custom/auto-shrunk dimensions are preserved.
  const isChromeOnlyChange =
    changedStyleKeys.length > 0 && changedStyleKeys.every((k) => CHROME_ONLY_TW_STYLE_KEYS.has(k));
  if (isChromeOnlyChange) {
    if (Math.abs(deltaChrome) < 1e-4) {
      return nextAnnot;
    }
    const minLocalW = Math.max(4, nextBorderPt * 2 + 2);
    const minLocalH = Math.max(4, nextBorderPt * 2 + 2);
    const targetWPt = Math.max(minLocalW, prevWPt + deltaChrome * 2);
    const targetHPt = Math.max(minLocalH, prevHPt + deltaChrome * 2);

    let nextXPt = prevXPt;
    let clampedWPt = targetWPt;
    if (align === 'center') {
      const centerPt = prevXPt + prevWPt / 2;
      clampedWPt = Math.min(localPageW, targetWPt);
      nextXPt = Math.max(0, Math.min(localPageW - clampedWPt, centerPt - clampedWPt / 2));
    } else if (align === 'right') {
      const targetRightPt = prevXPt + prevWPt + deltaChrome;
      clampedWPt = Math.min(Math.max(minLocalW, targetRightPt), targetWPt);
      nextXPt = Math.max(0, Math.min(localPageW - clampedWPt, targetRightPt - clampedWPt));
    } else {
      nextXPt = Math.max(0, Math.min(localPageW - minLocalW, prevXPt - deltaChrome));
      clampedWPt = Math.min(localPageW - nextXPt, targetWPt);
    }

    const clampedHPt = Math.min(localPageH, targetHPt);
    const vAlign = nextAnnot.style.verticalAlign || 'top';
    const nextBaselineOff = getTypewriterBaselineOffsetFromTopPt(nextAnnot, prevFitScale);
    const idealTopPt =
      vAlign === 'middle' || vAlign === 'bottom'
        ? prevYPt - (clampedHPt - prevHPt) / 2
        : prevBaselineY - nextBaselineOff;
    const nextTopPt = Math.max(0, Math.min(localPageH - clampedHPt, idealTopPt));

    const vp = localFrameBoxToViewport(frame, nextXPt, nextTopPt, clampedWPt, clampedHPt);
    if (nextAnnot.horizontalCenterLocked) {
      vp.xPt = Math.max(0, (pw - vp.wPt) / 2);
    }

    return {
      ...nextAnnot,
      x: Math.max(0, vp.xPt / pw),
      y: Math.max(0, vp.yPt / ph),
      width: Math.max(0.002, Math.min(1, vp.wPt / pw)),
      height: Math.max(0.002, Math.min(1, vp.hPt / ph)),
    };
  }

  const resetShrinkAnnot: PdfAnnotation = {
    ...nextAnnot,
    typewriterShrinkToFit: false,
  };
  const borderPt = nextBorderPt;
  const padPt = nextPadPt;
  const padXPt = padPt * 2;
  const content = measureTypewriterContentAtScale1Pt(resetShrinkAnnot);
  const isEmpty = isTypewriterEmptyOrPhantomNewline(resetShrinkAnnot.text);

  const targetWPt = isEmpty
    ? measurePlaceholderFloorWidthPt(resetShrinkAnnot)
    : Math.max(
        6,
        borderPt * 2 + 4,
        borderPt * 2 + padXPt + 4,
        content.contentW + padXPt + borderPt * 2
      );
  const targetHPt = Math.max(6, content.contentH + padPt * 2 + borderPt * 2);

  let nextXPt = prevXPt;
  let clampedWPt = targetWPt;

  if (align === 'center') {
    const centerPt = prevXPt + prevWPt / 2;
    clampedWPt = Math.min(localPageW, targetWPt);
    nextXPt = Math.max(0, Math.min(localPageW - clampedWPt, centerPt - clampedWPt / 2));
  } else if (align === 'right') {
    const targetRightPt = prevXPt + prevWPt + deltaChrome;
    clampedWPt = Math.min(Math.max(6, targetRightPt), targetWPt);
    nextXPt = Math.max(0, Math.min(localPageW - clampedWPt, targetRightPt - clampedWPt));
  } else {
    nextXPt = Math.max(0, Math.min(localPageW - 6, prevXPt - deltaChrome));
    clampedWPt = Math.min(localPageW - nextXPt, targetWPt);
  }

  const nextBaselineOff = getTypewriterBaselineOffsetFromTopPt(resetShrinkAnnot, 1);
  const nextTopPt = Math.max(0, Math.min(localPageH - targetHPt, prevBaselineY - nextBaselineOff));
  const clampedHPt = Math.max(6, Math.min(localPageH - nextTopPt, targetHPt));

  const vp = localFrameBoxToViewport(frame, nextXPt, nextTopPt, clampedWPt, clampedHPt);
  if (resetShrinkAnnot.horizontalCenterLocked) {
    vp.xPt = Math.max(0, (pw - vp.wPt) / 2);
  }

  return {
    ...resetShrinkAnnot,
    x: Math.max(0, vp.xPt / pw),
    y: Math.max(0, vp.yPt / ph),
    width: Math.max(0.005, Math.min(1, vp.wPt / pw)),
    height: Math.max(0.005, Math.min(1, vp.hPt / ph)),
  };
}

export function applyTypewriterTextLayout(
  prevAnnot: PdfAnnotation,
  nextAnnot: PdfAnnotation,
  dim?: Pick<PageDimension, 'width' | 'height'>
): PdfAnnotation {
  if (nextAnnot.type !== 'typewriter') return nextAnnot;
  const pw = dim?.width || 612;
  const ph = dim?.height || 792;
  const patch = computeTypewriterTypingPatch(prevAnnot, nextAnnot, pw, ph);
  if (!patch) return nextAnnot;
  return { ...nextAnnot, ...patch };
}

/**
 * Ensures an imported or newly entered-for-edit Typewriter box is large enough
 * in its local rotated frame (0/90/180/270) to hold its tight text content without
 * jumping wider up front with `caretBufferPt` or shrinking an already-sized box.
 */
export function computeTypewriterFitBoxPatch(
  annot: PdfAnnotation,
  pageWidthPt: number,
  pageHeightPt: number
): Partial<Pick<PdfAnnotation, 'x' | 'y' | 'width' | 'height'>> | null {
  if (
    annot.type !== 'typewriter' ||
    annot.typewriterShrinkToFit ||
    !isTypewriterAutoShrinkEnabled(annot)
  ) {
    return null;
  }

  const frame = viewportBoxToLocalFrame(annot, pageWidthPt, pageHeightPt);
  const { pw, ph, localPageW, localPageH, lx: curXPt, ly: curYPt, lw: curWPt, lh: curHPt } = frame;

  const borderPt = getTypewriterBorderPt(annot.style);
  const padPt = getTypewriterPaddingPt(annot.style);
  const padXPt = padPt * 2;
  const content = measureTypewriterContentAtScale1Pt(annot);
  const isEmpty = isTypewriterEmptyOrPhantomNewline(annot.text);

  const requiredWPt = isEmpty
    ? measurePlaceholderFloorWidthPt(annot)
    : Math.max(
        6,
        borderPt * 2 + 4,
        borderPt * 2 + padXPt + 4,
        content.contentW + padXPt + borderPt * 2
      );
  const requiredHPt = Math.max(6, content.contentH + padPt * 2 + borderPt * 2);

  const needsW = curWPt < requiredWPt - 0.5;
  const needsH = curHPt < requiredHPt - 0.5;
  if (!needsW && !needsH) return null;

  const align = annot.style.textAlign || annot.textAlign || 'left';
  let nextXPt = curXPt;
  let nextWPt = curWPt;

  if (needsW) {
    const desiredWPt = Math.max(curWPt, requiredWPt);
    if (align === 'center') {
      const centerPt = curXPt + curWPt / 2;
      nextWPt = Math.min(localPageW, desiredWPt);
      nextXPt = Math.max(0, Math.min(localPageW - nextWPt, centerPt - nextWPt / 2));
    } else if (align === 'right') {
      const rightPt = curXPt + curWPt;
      nextWPt = Math.min(rightPt, desiredWPt);
      nextXPt = Math.max(0, rightPt - nextWPt);
    } else {
      const availRight = Math.max(curWPt, localPageW - curXPt);
      if (desiredWPt <= availRight) {
        nextWPt = desiredWPt;
      } else {
        // Keep left anchor whenever possible; only shift left if the box would clip at page edge
        nextWPt = Math.min(localPageW, desiredWPt);
        nextXPt = Math.max(0, Math.min(curXPt, localPageW - nextWPt));
      }
    }
  }

  let nextYPt = curYPt;
  let nextHPt = curHPt;
  if (needsH) {
    const desiredHPt = Math.min(localPageH, Math.max(curHPt, requiredHPt));
    if (curYPt + desiredHPt <= localPageH) {
      nextHPt = desiredHPt;
    } else {
      nextYPt = Math.max(0, localPageH - desiredHPt);
      nextHPt = Math.min(localPageH - nextYPt, desiredHPt);
    }
  }

  const vp = localFrameBoxToViewport(frame, nextXPt, nextYPt, nextWPt, nextHPt);
  if (annot.horizontalCenterLocked) {
    vp.xPt = Math.max(0, (pw - vp.wPt) / 2);
  }

  const origXPt = annot.x * pw;
  const origYPt = annot.y * ph;
  const origWPt = annot.width * pw;
  const origHPt = annot.height * ph;

  const patch: Partial<Pick<PdfAnnotation, 'x' | 'y' | 'width' | 'height'>> = {};
  if (Math.abs(vp.xPt - origXPt) > 0.25) {
    patch.x = Math.max(0, Math.min(1 - PAGE_CLAMP_EPS, vp.xPt / pw));
  }
  if (Math.abs(vp.yPt - origYPt) > 0.25) {
    patch.y = Math.max(0, Math.min(1 - PAGE_CLAMP_EPS, vp.yPt / ph));
  }
  if (Math.abs(vp.wPt - origWPt) > 0.25) {
    const effX = patch.x ?? annot.x;
    patch.width = Math.max(0.005, Math.min(1 - effX, vp.wPt / pw));
  }
  if (Math.abs(vp.hPt - origHPt) > 0.25) {
    const effY = patch.y ?? annot.y;
    patch.height = Math.max(0.005, Math.min(1 - effY, vp.hPt / ph));
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

export function fitImportedTypewriterBox(
  annot: PdfAnnotation,
  pageWidthPt: number,
  pageHeightPt: number
): PdfAnnotation {
  const patch = computeTypewriterFitBoxPatch(annot, pageWidthPt, pageHeightPt);
  return patch ? { ...annot, ...patch } : annot;
}

