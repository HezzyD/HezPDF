import { AnnotationStyle, PageDimension, PdfAnnotation } from '../types/pdf';
import { getAnnotationRuns, splitRunsIntoLines } from './richText';
import { normalizeToStandardPdfFontFamily } from './styleCapabilities';

const PAGE_RIGHT_CLAMP_NORM = 0.996;
const PAGE_LEFT_CLAMP_NORM = 0.004;

export const TEXTBOX_MIN_SIZE_PT = 12;
export const TEXTBOX_INNER_PADDING_PT = 4;
export const TEXTBOX_INDENT_STEP_PT = 14;
export const TEXTBOX_DEFAULT_LINE_HEIGHT = 1;
export const TEXTBOX_MIN_LINE_HEIGHT = 0.8;
export const TEXTBOX_SUP_SUB_SCALE = 0.72;
export const TEXTBOX_MIN_SUP_SUB_FONT_PT = 2;

let sharedMeasureHost: HTMLDivElement | null = null;
let sharedCanvasCtx: CanvasRenderingContext2D | null = null;

function resolveLayoutFontFamily(fontFamily?: string): string {
  return normalizeToStandardPdfFontFamily(fontFamily);
}

export function normalizeAngleDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  const m = ((deg % 360) + 360) % 360;
  return Math.abs(m - 360) < 1e-6 || Math.abs(m) < 1e-6 ? 0 : m;
}

export function getTextboxBorderPt(style: AnnotationStyle): number {
  const hasBorder =
    Boolean(style.strokeColor && style.strokeColor !== 'transparent') &&
    (style.borderOpacity ?? 1) > 0 &&
    (style.strokeWidth ?? 0) > 0;
  return hasBorder ? Math.max(1, style.strokeWidth ?? 1.5) : 0;
}

export function resolveTextboxLineHeight(style: AnnotationStyle): number {
  return Math.max(TEXTBOX_MIN_LINE_HEIGHT, style.lineHeight ?? TEXTBOX_DEFAULT_LINE_HEIGHT);
}

export function resolveTextboxEffectiveFontSizePt(
  fontSizePt: number | undefined,
  textScript?: AnnotationStyle['textScript']
): number {
  const base = fontSizePt || 12;
  const isSupOrSub = textScript === 'superscript' || textScript === 'subscript';
  return isSupOrSub
    ? Math.max(TEXTBOX_MIN_SUP_SUB_FONT_PT, base * TEXTBOX_SUP_SUB_SCALE)
    : base;
}

export interface TextboxBoxMetrics {
  borderPt: number;
  innerPaddingPt: number;
  chromePt: number;
  indentPt: number;
  spaceBeforePt: number;
  spaceAfterPt: number;
  lineHeight: number;
  baseFontPt: number;
  innerWidthPt: number;
  innerHeightPt: number;
  availTextWidthPt: number;
}

export function computeTextboxBoxMetrics(
  annot: PdfAnnotation,
  outerLocalWidthPt: number,
  outerLocalHeightPt: number
): TextboxBoxMetrics {
  const style = annot.style;
  const borderPt = getTextboxBorderPt(style);
  const innerPaddingPt = TEXTBOX_INNER_PADDING_PT;
  const chromePt = innerPaddingPt + borderPt;
  const indentPt = (style.textIndentLevel ?? 0) * TEXTBOX_INDENT_STEP_PT;
  const spaceBeforePt = style.spaceBefore ?? 0;
  const spaceAfterPt = style.spaceAfter ?? 0;
  const lineHeight = resolveTextboxLineHeight(style);
  const baseFontPt = resolveTextboxEffectiveFontSizePt(style.fontSize, style.textScript);
  const safeOuterW = Math.max(TEXTBOX_MIN_SIZE_PT, outerLocalWidthPt);
  const safeOuterH = Math.max(TEXTBOX_MIN_SIZE_PT, outerLocalHeightPt);
  const innerWidthPt = Math.max(2, safeOuterW - chromePt * 2);
  const innerHeightPt = Math.max(0, safeOuterH - chromePt * 2);
  const noWrap = resolveTextboxNoWrap(annot);
  const availTextWidthPt = noWrap
    ? Number.POSITIVE_INFINITY
    : Math.max(4, innerWidthPt - indentPt);

  return {
    borderPt,
    innerPaddingPt,
    chromePt,
    indentPt,
    spaceBeforePt,
    spaceAfterPt,
    lineHeight,
    baseFontPt,
    innerWidthPt,
    innerHeightPt,
    availTextWidthPt,
  };
}

export interface RotatedBoxGeometry {
  centerXPt: number;
  centerYPt: number; // Y-down page points (from top)
  aabbWidthPt: number;
  aabbHeightPt: number;
  localWidthPt: number;
  localHeightPt: number;
  rotationCwDeg: number;
}

/**
 * Resolves a box annotation's center, viewport AABB, and pre-rotation (local) width/height
 * around its center. Works cleanly for orthogonal 0/90/180/270 rotations and preserves
 * center-based geometry so future arbitrary-angle free rotation plugs in cleanly.
 */
export function resolveRotatedBoxGeometry(
  annot: Pick<PdfAnnotation, 'x' | 'y' | 'width' | 'height' | 'rotation'>,
  pageWidthPt: number,
  pageHeightPt: number,
  overrideRotationCwDeg?: number
): RotatedBoxGeometry {
  const safePw = Math.max(1, pageWidthPt || 612);
  const safePh = Math.max(1, pageHeightPt || 792);
  const aabbWidthPt = annot.width * safePw;
  const aabbHeightPt = annot.height * safePh;
  const centerXPt = (annot.x + annot.width / 2) * safePw;
  const centerYPt = (annot.y + annot.height / 2) * safePh;
  const rotationCwDeg = normalizeAngleDeg(
    overrideRotationCwDeg !== undefined ? overrideRotationCwDeg : annot.rotation || 0
  );

  // At 90 / 270 deg, viewport width/height are swapped relative to local text box axes.
  const mod180 = normalizeAngleDeg(rotationCwDeg % 180);
  const isQuarterTurn = Math.abs(mod180 - 90) < 1e-4;
  const localWidthPt = isQuarterTurn ? aabbHeightPt : aabbWidthPt;
  const localHeightPt = isQuarterTurn ? aabbWidthPt : aabbHeightPt;

  return {
    centerXPt,
    centerYPt,
    aabbWidthPt,
    aabbHeightPt,
    localWidthPt,
    localHeightPt,
    rotationCwDeg,
  };
}

export function getPdfRotationBasis(pdfCcwDeg: number): {
  ux: number;
  uy: number;
  upX: number;
  upY: number;
} {
  const norm = normalizeAngleDeg(pdfCcwDeg);
  if (Math.abs(norm) < 1e-4) return { ux: 1, uy: 0, upX: 0, upY: 1 };
  if (Math.abs(norm - 90) < 1e-4) return { ux: 0, uy: 1, upX: -1, upY: 0 };
  if (Math.abs(norm - 180) < 1e-4) return { ux: -1, uy: 0, upX: 0, upY: -1 };
  if (Math.abs(norm - 270) < 1e-4) return { ux: 0, uy: -1, upX: 1, upY: 0 };
  const rad = (norm * Math.PI) / 180;
  const ux = Math.cos(rad);
  const uy = Math.sin(rad);
  return { ux, uy, upX: -uy, upY: ux };
}

/**
 * Maps a point in local unrotated box coordinates (origin at local top-left, +X right, +Y down)
 * into PDF page coordinates (origin at page bottom-left, +X right, +Y up), rotated CCW
 * by `pdfCcwDeg` around the box center.
 */
export function localBoxPointToPdf(
  localXFromLeftPt: number,
  localYFromTopPt: number,
  geom: Pick<RotatedBoxGeometry, 'centerXPt' | 'centerYPt' | 'localWidthPt' | 'localHeightPt'>,
  pdfCcwDeg: number,
  pageHeightPt: number
): { x: number; y: number } {
  const { ux, uy, upX, upY } = getPdfRotationBasis(pdfCcwDeg);
  const centerPdfX = geom.centerXPt;
  const centerPdfY = pageHeightPt - geom.centerYPt;
  const lx = -geom.localWidthPt / 2 + localXFromLeftPt;
  const ly = geom.localHeightPt / 2 - localYFromTopPt;
  return {
    x: centerPdfX + lx * ux + ly * upX,
    y: centerPdfY + lx * uy + ly * upY,
  };
}

function getSharedCanvasCtx(): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  if (!sharedCanvasCtx) {
    const canvas = document.createElement('canvas');
    sharedCanvasCtx = canvas.getContext('2d');
  }
  return sharedCanvasCtx;
}

function getSharedMeasureHost(): HTMLDivElement | null {
  if (typeof document === 'undefined' || !document.body) return null;
  if (!sharedMeasureHost || !sharedMeasureHost.isConnected) {
    const el = document.createElement('div');
    el.setAttribute('aria-hidden', 'true');
    el.style.position = 'fixed';
    el.style.left = '-99999px';
    el.style.top = '-99999px';
    el.style.visibility = 'hidden';
    el.style.pointerEvents = 'none';
    el.style.boxSizing = 'border-box';
    el.style.margin = '0';
    el.style.overflow = 'visible';
    document.body.appendChild(el);
    sharedMeasureHost = el;
  }
  return sharedMeasureHost;
}

function populateMeasureDom(
  host: HTMLDivElement,
  annot: PdfAnnotation,
  opts: {
    widthPx: string;
    whiteSpace: 'pre' | 'pre-wrap';
    wordBreak: 'normal' | 'break-word';
  }
): void {
  const style = annot.style;
  const borderPt = getTextboxBorderPt(style);
  const padPt = TEXTBOX_INNER_PADDING_PT;
  const indentPt = (style.textIndentLevel ?? 0) * TEXTBOX_INDENT_STEP_PT;
  const spaceBeforePt = style.spaceBefore ?? 0;
  const spaceAfterPt = style.spaceAfter ?? 0;
  const lh = resolveTextboxLineHeight(style);
  const baseStrutPt = resolveTextboxEffectiveFontSizePt(style.fontSize, style.textScript);

  host.replaceChildren();
  host.style.boxSizing = 'border-box';
  host.style.width = opts.widthPx;
  host.style.height = 'auto';
  host.style.minWidth = '0';
  host.style.minHeight = '0';
  host.style.padding = `${padPt}px`;
  host.style.border = borderPt > 0 ? `${borderPt}px solid transparent` : '0px solid transparent';

  const inner = document.createElement('div');
  inner.style.boxSizing = 'border-box';
  inner.style.textAlign = style.textAlign || annot.textAlign || 'left';
  inner.style.fontFamily = resolveLayoutFontFamily(style.fontFamily);
  inner.style.fontSize = `${baseStrutPt}px`;
  inner.style.fontWeight = style.fontWeight || 'normal';
  inner.style.fontStyle = style.fontStyle || 'normal';
  inner.style.lineHeight = String(lh);
  inner.style.paddingLeft = `${indentPt}px`;
  inner.style.paddingRight = '0px';
  inner.style.paddingTop = '0px';
  inner.style.paddingBottom = '0px';
  inner.style.whiteSpace = opts.whiteSpace;
  inner.style.wordBreak = opts.wordBreak;
  inner.style.overflowWrap = opts.wordBreak === 'break-word' ? 'break-word' : 'normal';
  inner.style.tabSize = '4';

  const runs = getAnnotationRuns(annot);
  const runLines = splitRunsIntoLines(runs);

  for (const line of runLines) {
    const lineEl = document.createElement('div');
    lineEl.style.boxSizing = 'content-box';
    lineEl.style.minHeight = `${baseStrutPt * lh}px`;
    if (spaceBeforePt > 0) {
      lineEl.style.paddingTop = `${spaceBeforePt}px`;
    }
    if (spaceAfterPt > 0) {
      lineEl.style.paddingBottom = `${spaceAfterPt}px`;
    }
    if (opts.whiteSpace === 'pre') {
      lineEl.style.width = 'max-content';
    }
    if (line.length === 0) {
      lineEl.textContent = '\u200B';
    } else {
      for (const seg of line) {
        const eff = { ...style, ...(seg.style || {}) };
        const span = document.createElement('span');
        const effSz = resolveTextboxEffectiveFontSizePt(eff.fontSize, eff.textScript);
        const scaleX = eff.charScaleX && eff.charScaleX !== 100 ? eff.charScaleX / 100 : 1;

        span.style.fontFamily = resolveLayoutFontFamily(eff.fontFamily);
        span.style.fontSize = `${effSz}px`;
        span.style.fontWeight = eff.fontWeight || 'normal';
        span.style.fontStyle = eff.fontStyle || 'normal';
        if (eff.letterSpacing) {
          span.style.letterSpacing = `${eff.letterSpacing}px`;
        }
        if (eff.wordSpacing) {
          span.style.wordSpacing = `${eff.wordSpacing}px`;
        }
        if (scaleX !== 1) {
          // Use inline-block + canvas-like width scaling when horizontal scale > 100%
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
}

function measureUnwrappedContentWidthCanvas(annot: PdfAnnotation): number {
  const ctx = getSharedCanvasCtx();
  const runs = getAnnotationRuns(annot);
  const lines = splitRunsIntoLines(runs);
  const style = annot.style;
  const baseFontPt = style.fontSize || 12;

  let maxLineW = 0;
  for (const line of lines) {
    let curW = 0;
    for (const seg of line) {
      const eff = { ...style, ...(seg.style || {}) };
      const effSz = resolveTextboxEffectiveFontSizePt(eff.fontSize, eff.textScript);
      const scaleX = (eff.charScaleX ?? 100) / 100;
      const letterSp = eff.letterSpacing ?? 0;
      const wordSp = eff.wordSpacing ?? 0;
      const fontFam = resolveLayoutFontFamily(eff.fontFamily);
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
          w = w * scaleX + p.length * letterSp + spaceCount * wordSp;
          curW += Math.max(0, w);
        }
      }
    }
    if (curW > maxLineW) maxLineW = curW;
  }

  const borderPt = getTextboxBorderPt(style);
  const indentPt = (style.textIndentLevel ?? 0) * TEXTBOX_INDENT_STEP_PT;
  return (
    maxLineW +
    indentPt +
    TEXTBOX_INNER_PADDING_PT * 2 +
    borderPt * 2 +
    0.5 +
    Math.max(8, baseFontPt * 0.65)
  );
}

function measureUnwrappedOuterWidthPt(annot: PdfAnnotation): number {
  const style = annot.style;
  const baseFontPt = style.fontSize || 12;
  const borderPt = getTextboxBorderPt(style);
  const indentPt = (style.textIndentLevel ?? 0) * TEXTBOX_INDENT_STEP_PT;
  // Trigger buffer lets Auto Grow Right expand smoothly as text approaches the inline end edge
  // and ensures PDF export never prematurely wraps.
  const approachBufferPt = Math.max(8, baseFontPt * 0.65);

  const host = getSharedMeasureHost();
  if (!host) {
    return measureUnwrappedContentWidthCanvas(annot);
  }

  populateMeasureDom(host, annot, {
    widthPx: 'max-content',
    whiteSpace: 'pre',
    wordBreak: 'normal',
  });

  let domOuterW = host.getBoundingClientRect().width;

  // Adjust for any inline-block charScaleX > 100% since CSS transform doesn't push parent layout width
  const inner = host.firstElementChild as HTMLElement | null;
  if (inner) {
    let maxLineScaledW = 0;
    for (const lineEl of Array.from(inner.children) as HTMLElement[]) {
      let lineW = 0;
      for (const span of Array.from(lineEl.children) as HTMLElement[]) {
        const rectW = span.getBoundingClientRect().width;
        const layoutW = span.offsetWidth;
        lineW += Math.max(rectW, layoutW);
      }
      if (lineW > maxLineScaledW) maxLineScaledW = lineW;
    }
    const minFromScaled = maxLineScaledW + indentPt + TEXTBOX_INNER_PADDING_PT * 2 + borderPt * 2;
    if (minFromScaled > domOuterW) {
      domOuterW = minFromScaled;
    }
  }

  return domOuterW + 0.5 + approachBufferPt;
}

/**
 * Measures the inner text block height (lines + spaceBefore + spaceAfter) in PDF points
 * inside a container of outer local width `targetOuterWidthPt`, matching DOM & PDF chrome.
 */
export function measureTextboxTextBlockHeightPt(
  annot: PdfAnnotation,
  targetOuterWidthPt: number,
  allowWrapOverride?: boolean
): number {
  const style = annot.style;
  const lh = resolveTextboxLineHeight(style);
  const baseStrutPt = resolveTextboxEffectiveFontSizePt(style.fontSize, style.textScript);
  const borderPt = getTextboxBorderPt(style);
  const chromePt = TEXTBOX_INNER_PADDING_PT + borderPt;
  const spaceBeforePt = style.spaceBefore ?? 0;
  const spaceAfterPt = style.spaceAfter ?? 0;
  const allowWrap =
    allowWrapOverride !== undefined ? allowWrapOverride : !resolveTextboxNoWrap(annot);

  const host = getSharedMeasureHost();
  if (!host) {
    const lineCount = Math.max(1, (annot.text || '').split('\n').length);
    return lineCount * (baseStrutPt * lh + spaceBeforePt + spaceAfterPt);
  }

  populateMeasureDom(host, annot, {
    widthPx: `${Math.max(TEXTBOX_MIN_SIZE_PT, targetOuterWidthPt)}px`,
    whiteSpace: allowWrap ? 'pre-wrap' : 'pre',
    wordBreak: allowWrap ? 'break-word' : 'normal',
  });

  const domOuterH = host.getBoundingClientRect().height;
  return Math.max(baseStrutPt * lh + spaceBeforePt + spaceAfterPt, domOuterH - chromePt * 2);
}

function measureWrappedOuterHeightPt(
  annot: PdfAnnotation,
  targetWidthPt: number,
  allowWrap: boolean
): number {
  const style = annot.style;
  const baseFontPt = style.fontSize || 12;
  const lh = resolveTextboxLineHeight(style);
  const baseStrutPt = resolveTextboxEffectiveFontSizePt(style.fontSize, style.textScript);
  const borderPt = getTextboxBorderPt(style);
  const spaceBeforePt = style.spaceBefore ?? 0;
  const spaceAfterPt = style.spaceAfter ?? 0;
  const bottomBufferPt = Math.max(3, baseFontPt * 0.2);

  const host = getSharedMeasureHost();
  if (!host) {
    const lineCount = Math.max(1, (annot.text || '').split('\n').length);
    return (
      lineCount * (baseStrutPt * lh + spaceBeforePt + spaceAfterPt) +
      TEXTBOX_INNER_PADDING_PT * 2 +
      borderPt * 2 +
      bottomBufferPt
    );
  }

  populateMeasureDom(host, annot, {
    widthPx: `${Math.max(TEXTBOX_MIN_SIZE_PT, targetWidthPt)}px`,
    whiteSpace: allowWrap ? 'pre-wrap' : 'pre',
    wordBreak: allowWrap ? 'break-word' : 'normal',
  });

  const domOuterH = host.getBoundingClientRect().height;
  return domOuterH + bottomBufferPt;
}

export function isTextboxAutoGrowRightClamped(annot: PdfAnnotation): boolean {
  if (annot.type !== 'textbox' || !annot.style.autoGrowRight) return false;
  const rot = Math.round(normalizeAngleDeg(annot.rotation || 0) / 90) * 90;
  const modRot = ((rot % 360) + 360) % 360;
  if (modRot === 90) {
    return annot.y + annot.height >= PAGE_RIGHT_CLAMP_NORM;
  }
  if (modRot === 180) {
    return annot.x <= PAGE_LEFT_CLAMP_NORM;
  }
  if (modRot === 270) {
    return annot.y <= PAGE_LEFT_CLAMP_NORM;
  }
  return annot.x + annot.width >= PAGE_RIGHT_CLAMP_NORM;
}

export function resolveTextboxNoWrap(annot: PdfAnnotation): boolean {
  if (annot.type === 'typewriter') return true;
  if (annot.type !== 'textbox') return false;
  if (!annot.style.autoGrowRight) return false;
  return !isTextboxAutoGrowRightClamped(annot);
}

export function computeTextboxAutoGrowPatch(
  annot: PdfAnnotation,
  pageWidthPt: number,
  pageHeightPt: number
): Partial<Pick<PdfAnnotation, 'x' | 'y' | 'width' | 'height'>> | null {
  if (annot.type !== 'textbox') return null;
  const growRight = Boolean(annot.style.autoGrowRight);
  const growDown = Boolean(annot.style.autoGrowDown);
  if (!growRight && !growDown) return null;

  const safePw = Math.max(1, pageWidthPt || 612);
  const safePh = Math.max(1, pageHeightPt || 792);
  const xNorm = Math.max(0, Math.min(1, annot.x));
  const yNorm = Math.max(0, Math.min(1, annot.y));
  const wNorm = Math.max(0.005, Math.min(1 - xNorm, annot.width));
  const hNorm = Math.max(0.005, Math.min(1 - yNorm, annot.height));

  const rot = Math.round(normalizeAngleDeg(annot.rotation || 0) / 90) * 90;
  const modRot = ((rot % 360) + 360) % 360;

  const curAabbWPt = wNorm * safePw;
  const curAabbHPt = hNorm * safePh;
  const curLocalWPt = modRot === 90 || modRot === 270 ? curAabbHPt : curAabbWPt;
  const curLocalHPt = modRot === 90 || modRot === 270 ? curAabbWPt : curAabbHPt;

  const maxLocalWPt =
    modRot === 90
      ? Math.max(TEXTBOX_MIN_SIZE_PT, (1 - yNorm) * safePh)
      : modRot === 180
      ? Math.max(TEXTBOX_MIN_SIZE_PT, (xNorm + wNorm) * safePw)
      : modRot === 270
      ? Math.max(TEXTBOX_MIN_SIZE_PT, (yNorm + hNorm) * safePh)
      : Math.max(TEXTBOX_MIN_SIZE_PT, (1 - xNorm) * safePw);

  const maxLocalHPt =
    modRot === 90
      ? Math.max(TEXTBOX_MIN_SIZE_PT, (xNorm + wNorm) * safePw)
      : modRot === 180
      ? Math.max(TEXTBOX_MIN_SIZE_PT, (yNorm + hNorm) * safePh)
      : modRot === 270
      ? Math.max(TEXTBOX_MIN_SIZE_PT, (1 - xNorm) * safePw)
      : Math.max(TEXTBOX_MIN_SIZE_PT, (1 - yNorm) * safePh);

  let nextLocalWPt = curLocalWPt;
  let nextLocalHPt = curLocalHPt;
  let neededUnwrappedWPt = curLocalWPt;

  if (growRight) {
    neededUnwrappedWPt = measureUnwrappedOuterWidthPt(annot);
    nextLocalWPt = Math.min(maxLocalWPt, Math.max(curLocalWPt, neededUnwrappedWPt));
  }

  if (growDown) {
    const allowWrap = !growRight || neededUnwrappedWPt > maxLocalWPt - 0.5;
    const neededHPt = measureWrappedOuterHeightPt(annot, nextLocalWPt, allowWrap);
    nextLocalHPt = Math.min(maxLocalHPt, Math.max(curLocalHPt, neededHPt));
  }

  const localWChanged = Math.abs(nextLocalWPt - curLocalWPt) > 0.25;
  const localHChanged = Math.abs(nextLocalHPt - curLocalHPt) > 0.25;
  if (!localWChanged && !localHChanged) return null;

  const patch: Partial<Pick<PdfAnnotation, 'x' | 'y' | 'width' | 'height'>> = {};
  if (modRot === 90) {
    if (localWChanged) {
      patch.height = Math.max(0.005, Math.min(1 - yNorm, nextLocalWPt / safePh));
    }
    if (localHChanged) {
      const rightEdgePt = (xNorm + wNorm) * safePw;
      const nextWidthPt = Math.min(rightEdgePt, nextLocalHPt);
      patch.x = Math.max(0, (rightEdgePt - nextWidthPt) / safePw);
      patch.width = Math.max(0.005, nextWidthPt / safePw);
    }
  } else if (modRot === 180) {
    if (localWChanged) {
      const rightEdgePt = (xNorm + wNorm) * safePw;
      const nextWidthPt = Math.min(rightEdgePt, nextLocalWPt);
      patch.x = Math.max(0, (rightEdgePt - nextWidthPt) / safePw);
      patch.width = Math.max(0.005, nextWidthPt / safePw);
    }
    if (localHChanged) {
      const bottomEdgePt = (yNorm + hNorm) * safePh;
      const nextHeightPt = Math.min(bottomEdgePt, nextLocalHPt);
      patch.y = Math.max(0, (bottomEdgePt - nextHeightPt) / safePh);
      patch.height = Math.max(0.005, nextHeightPt / safePh);
    }
  } else if (modRot === 270) {
    if (localWChanged) {
      const bottomEdgePt = (yNorm + hNorm) * safePh;
      const nextHeightPt = Math.min(bottomEdgePt, nextLocalWPt);
      patch.y = Math.max(0, (bottomEdgePt - nextHeightPt) / safePh);
      patch.height = Math.max(0.005, nextHeightPt / safePh);
    }
    if (localHChanged) {
      patch.width = Math.max(0.005, Math.min(1 - xNorm, nextLocalHPt / safePw));
    }
  } else {
    if (localWChanged) {
      patch.width = Math.max(0.005, Math.min(1 - xNorm, nextLocalWPt / safePw));
    }
    if (localHChanged) {
      patch.height = Math.max(0.005, Math.min(1 - yNorm, nextLocalHPt / safePh));
    }
  }

  return patch;
}

export function applyTextboxAutoGrow(
  annot: PdfAnnotation,
  dim?: Pick<PageDimension, 'width' | 'height'>
): PdfAnnotation {
  if (annot.type !== 'textbox') return annot;
  const pw = dim?.width || 612;
  const ph = dim?.height || 792;
  const patch = computeTextboxAutoGrowPatch(annot, pw, ph);
  if (!patch) return annot;
  return { ...annot, ...patch };
}
