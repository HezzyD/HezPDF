import {
  AnnotationStyle,
  PageDimension,
  PdfAnnotation,
  PrintMarginEdge,
  PrintMarginSidesIn,
} from '../types/pdf';
import { getAnnotationRuns, splitRunsIntoLines } from './richText';
import { resolveAnnotationCssFontFamily } from './styleCapabilities';
import {
  getTypewriterDescenderBufferPt,
  getTypewriterTopTrimPt,
} from './typewriterLayout';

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
  return resolveAnnotationCssFontFamily(fontFamily);
}

export function normalizeAngleDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  const m = ((deg % 360) + 360) % 360;
  return Math.abs(m - 360) < 1e-6 || Math.abs(m) < 1e-6 ? 0 : m;
}

export function getTextboxBorderPt(style: AnnotationStyle): number {
  const hasBorder =
    Boolean(
      style.strokeColor &&
        style.strokeColor !== 'transparent' &&
        style.strokeColor !== 'none'
    ) &&
    (style.borderOpacity ?? 1) > 0 &&
    (style.strokeWidth ?? 0) > 0;
  return hasBorder ? Math.max(0.25, style.strokeWidth ?? 1.5) : 0;
}

export function hasTextboxBoxBackgroundOrBorder(
  style: AnnotationStyle,
  isCallout = false
): boolean {
  const hasBorder = getTextboxBorderPt(style) > 0;
  const fillOp = style.fillOpacity ?? (isCallout ? 0.95 : 1);
  const hasFill =
    Boolean(
      style.fillColor && style.fillColor !== 'transparent' && style.fillColor !== 'none'
    ) && fillOp > 0;
  return hasBorder || hasFill;
}

export function getTextboxInnerPaddingPt(
  style: AnnotationStyle,
  isCallout = false
): number {
  if (!hasTextboxBoxBackgroundOrBorder(style, isCallout)) return 0;
  const raw = style.paddingPt ?? TEXTBOX_INNER_PADDING_PT;
  const clamped = Math.max(
    -12,
    Math.min(72, Number.isFinite(raw) ? raw : TEXTBOX_INNER_PADDING_PT)
  );
  const rounded = Math.round(clamped * 1000) / 1000;
  return rounded === 0 ? 0 : rounded;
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

export function getTextboxTopTrimPt(style: AnnotationStyle): number {
  const baseFontPt = resolveTextboxEffectiveFontSizePt(style.fontSize, style.textScript);
  const lh = resolveTextboxLineHeight(style);
  return getTypewriterTopTrimPt(
    baseFontPt,
    lh,
    style.fontFamily,
    style.fontWeight,
    style.fontStyle
  );
}

export function getTextboxDescenderBufferPt(style: AnnotationStyle): number {
  const baseFontPt = resolveTextboxEffectiveFontSizePt(style.fontSize, style.textScript);
  const lh = resolveTextboxLineHeight(style);
  return getTypewriterDescenderBufferPt(
    baseFontPt,
    lh,
    style.fontFamily,
    style.fontWeight,
    style.fontStyle
  );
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
  const innerPaddingPt = getTextboxInnerPaddingPt(style, annot.type === 'callout');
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
    if (sharedCanvasCtx) {
      (sharedCanvasCtx as CanvasRenderingContext2D & { fontKerning?: string }).fontKerning = 'none';
    }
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
    targetOuterWidthPt?: number;
    whiteSpace: 'pre' | 'pre-wrap';
    wordBreak: 'normal' | 'break-word';
  }
): void {
  const style = annot.style;
  const borderPt = getTextboxBorderPt(style);
  const padPt = getTextboxInnerPaddingPt(style, annot.type === 'callout');
  const indentPt = (style.textIndentLevel ?? 0) * TEXTBOX_INDENT_STEP_PT;
  const spaceBeforePt = style.spaceBefore ?? 0;
  const spaceAfterPt = style.spaceAfter ?? 0;
  const lh = resolveTextboxLineHeight(style);
  const baseStrutPt = resolveTextboxEffectiveFontSizePt(style.fontSize, style.textScript);

  host.replaceChildren();
  host.style.boxSizing = 'border-box';
  host.style.height = 'auto';
  host.style.minWidth = '0';
  host.style.minHeight = '0';
  host.style.border = borderPt > 0 ? `${borderPt}px solid transparent` : '0px solid transparent';

  const inner = document.createElement('div');
  inner.style.boxSizing = 'border-box';

  // CSS ignores negative padding, so emulate negative inner padding by setting host padding to 0
  // and expanding inner's layout width by |padPt| * 2 when wrapping at a target outer width.
  if (padPt < 0) {
    host.style.padding = '0px';
    if (opts.widthPx === 'max-content') {
      host.style.width = 'max-content';
      inner.style.width = 'max-content';
    } else {
      const targetOuterW = opts.targetOuterWidthPt ?? parseFloat(opts.widthPx);
      const safeOuterW = Number.isFinite(targetOuterW) ? targetOuterW : TEXTBOX_MIN_SIZE_PT;
      const innerAvailW = Math.max(2, safeOuterW - (borderPt + padPt) * 2);
      host.style.width = 'auto';
      inner.style.width = `${innerAvailW}px`;
    }
  } else {
    host.style.width = opts.widthPx;
    host.style.padding = `${padPt}px`;
    inner.style.width = opts.widthPx === 'max-content' ? 'max-content' : 'auto';
  }

  inner.style.textAlign = style.textAlign || annot.textAlign || 'left';
  inner.style.fontFamily = resolveLayoutFontFamily(style.fontFamily);
  inner.style.fontSize = `${baseStrutPt}px`;
  inner.style.fontWeight = style.fontWeight || 'normal';
  inner.style.fontStyle = style.fontStyle || 'normal';
  inner.style.fontKerning = 'none';
  inner.style.fontVariantLigatures = 'none';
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
        span.style.fontKerning = 'none';
        span.style.fontVariantLigatures = 'none';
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

function measureUnwrappedContentWidthCanvas(
  annot: PdfAnnotation,
  _includeApproachBuffer = false
): number {
  const ctx = getSharedCanvasCtx();
  const runs = getAnnotationRuns(annot);
  const lines = splitRunsIntoLines(runs);
  const style = annot.style;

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
  const innerPadPt = getTextboxInnerPaddingPt(style, annot.type === 'callout');
  const indentPt = (style.textIndentLevel ?? 0) * TEXTBOX_INDENT_STEP_PT;
  return Math.max(
    TEXTBOX_MIN_SIZE_PT,
    maxLineW +
      indentPt +
      (borderPt + innerPadPt) * 2 +
      0.35
  );
}

function measureUnwrappedOuterWidthPt(
  annot: PdfAnnotation,
  _includeApproachBuffer = false
): number {
  const style = annot.style;
  const borderPt = getTextboxBorderPt(style);
  const innerPadPt = getTextboxInnerPaddingPt(style, annot.type === 'callout');
  const indentPt = (style.textIndentLevel ?? 0) * TEXTBOX_INDENT_STEP_PT;

  const host = getSharedMeasureHost();
  if (!host) {
    return measureUnwrappedContentWidthCanvas(annot, false);
  }

  populateMeasureDom(host, annot, {
    widthPx: 'max-content',
    whiteSpace: 'pre',
    wordBreak: 'normal',
  });

  const inner = host.firstElementChild as HTMLElement | null;
  let contentW = inner
    ? inner.getBoundingClientRect().width
    : Math.max(0, host.getBoundingClientRect().width - borderPt * 2 - Math.max(0, innerPadPt) * 2);

  // Only run per-span offsetWidth fallback when a span actually applies charScaleX !== 100
  // (since CSS transform doesn't push parent layout width); otherwise keep exact subpixel inner width.
  const hasScaledSpan = Boolean(
    inner &&
      Array.from(inner.querySelectorAll('span')).some((s) =>
        Boolean((s as HTMLElement).style.transform)
      )
  );
  if (inner && hasScaledSpan) {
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
    const minFromScaled = maxLineScaledW + indentPt;
    if (minFromScaled > contentW) {
      contentW = minFromScaled;
    }
  }

  return Math.max(
    TEXTBOX_MIN_SIZE_PT,
    contentW + (borderPt + innerPadPt) * 2 + 0.35
  );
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
  const innerPadPt = getTextboxInnerPaddingPt(style, annot.type === 'callout');
  const chromePt = innerPadPt + borderPt;
  const spaceBeforePt = style.spaceBefore ?? 0;
  const spaceAfterPt = style.spaceAfter ?? 0;
  const allowWrap =
    allowWrapOverride !== undefined ? allowWrapOverride : !resolveTextboxNoWrap(annot);

  const host = getSharedMeasureHost();
  if (!host) {
    const lineCount = Math.max(1, (annot.text || '').split('\n').length);
    return lineCount * (baseStrutPt * lh + spaceBeforePt + spaceAfterPt);
  }

  const safeOuterW = Math.max(TEXTBOX_MIN_SIZE_PT, targetOuterWidthPt);
  populateMeasureDom(host, annot, {
    widthPx: `${safeOuterW}px`,
    targetOuterWidthPt: safeOuterW,
    whiteSpace: allowWrap ? 'pre-wrap' : 'pre',
    wordBreak: allowWrap ? 'break-word' : 'normal',
  });

  const inner = host.firstElementChild as HTMLElement | null;
  const innerH = inner
    ? inner.getBoundingClientRect().height
    : host.getBoundingClientRect().height - chromePt * 2;
  return Math.max(baseStrutPt * lh + spaceBeforePt + spaceAfterPt, innerH);
}

function measureWrappedOuterHeightPt(
  annot: PdfAnnotation,
  targetWidthPt: number,
  allowWrap: boolean
): number {
  const style = annot.style;
  const lh = resolveTextboxLineHeight(style);
  const baseStrutPt = resolveTextboxEffectiveFontSizePt(style.fontSize, style.textScript);
  const borderPt = getTextboxBorderPt(style);
  const innerPadPt = getTextboxInnerPaddingPt(style, annot.type === 'callout');
  const spaceBeforePt = style.spaceBefore ?? 0;
  const spaceAfterPt = style.spaceAfter ?? 0;
  const topTrimPt = getTextboxTopTrimPt(style);
  const descenderPadPt = getTextboxDescenderBufferPt(style);

  const host = getSharedMeasureHost();
  if (!host) {
    const lineCount = Math.max(1, (annot.text || '').split('\n').length);
    return Math.max(
      TEXTBOX_MIN_SIZE_PT,
      lineCount * (baseStrutPt * lh + spaceBeforePt + spaceAfterPt) +
        descenderPadPt -
        topTrimPt +
        (borderPt + innerPadPt) * 2
    );
  }

  const safeTargetW = Math.max(TEXTBOX_MIN_SIZE_PT, targetWidthPt);
  populateMeasureDom(host, annot, {
    widthPx: `${safeTargetW}px`,
    targetOuterWidthPt: safeTargetW,
    whiteSpace: allowWrap ? 'pre-wrap' : 'pre',
    wordBreak: allowWrap ? 'break-word' : 'normal',
  });

  const inner = host.firstElementChild as HTMLElement | null;
  const innerH = inner
    ? inner.getBoundingClientRect().height
    : host.getBoundingClientRect().height - (borderPt + innerPadPt) * 2;
  return Math.max(
    TEXTBOX_MIN_SIZE_PT,
    innerH + descenderPadPt - topTrimPt + (borderPt + innerPadPt) * 2
  );
}

export function isTextboxAutoGrowRightClamped(annot: PdfAnnotation): boolean {
  if (annot.type !== 'textbox' || !annot.style.autoGrowRight) return false;
  const rot = Math.round(normalizeAngleDeg(annot.rotation || 0) / 90) * 90;
  const modRot = ((rot % 360) + 360) % 360;
  const hAlign = annot.style.textAlign || annot.textAlign || 'left';

  let inlineStartClamped = false;
  let inlineEndClamped = false;
  if (modRot === 90) {
    inlineStartClamped = annot.y <= PAGE_LEFT_CLAMP_NORM;
    inlineEndClamped = annot.y + annot.height >= PAGE_RIGHT_CLAMP_NORM;
  } else if (modRot === 180) {
    inlineStartClamped = annot.x + annot.width >= PAGE_RIGHT_CLAMP_NORM;
    inlineEndClamped = annot.x <= PAGE_LEFT_CLAMP_NORM;
  } else if (modRot === 270) {
    inlineStartClamped = annot.y + annot.height >= PAGE_RIGHT_CLAMP_NORM;
    inlineEndClamped = annot.y <= PAGE_LEFT_CLAMP_NORM;
  } else {
    inlineStartClamped = annot.x <= PAGE_LEFT_CLAMP_NORM;
    inlineEndClamped = annot.x + annot.width >= PAGE_RIGHT_CLAMP_NORM;
  }

  if (hAlign === 'right') return inlineStartClamped;
  if (hAlign === 'center') return inlineStartClamped || inlineEndClamped;
  return inlineEndClamped;
}

export function resolveTextboxNoWrap(annot: PdfAnnotation, keepSquare = false): boolean {
  if (keepSquare || Boolean(annot.squareWrap)) return false;
  // Only Typewriter annotations suppress soft-wrapping; Text Box and Callout annotations
  // must always wrap strictly inside their saved box width regardless of page position.
  return annot.type === 'typewriter';
}

const STYLE_KEYS_AFFECTING_TEXTBOX_AUTOGROW = new Set<string>([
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
  'strokeColor',
  'strokeWidth',
  'borderOpacity',
  'fillColor',
  'fillOpacity',
  'paddingPt',
  'listType',
  'autoGrowRight',
  'autoGrowDown',
]);

const CHROME_ONLY_TEXTBOX_STYLE_KEYS = new Set<string>([
  'paddingPt',
  'strokeColor',
  'strokeWidth',
  'borderOpacity',
  'fillColor',
  'fillOpacity',
  'lineStyle',
  'opacity',
  'blendMode',
]);

export function isTextboxChromeOnlyStyleChange(changedKeys: string[]): boolean {
  return changedKeys.length > 0 && changedKeys.every((k) => CHROME_ONLY_TEXTBOX_STYLE_KEYS.has(k));
}

export function shouldStyleChangeTriggerTextboxAutoGrow(changedKeys: string[]): boolean {
  return changedKeys.some((k) => STYLE_KEYS_AFFECTING_TEXTBOX_AUTOGROW.has(k));
}

/**
 * Adjusts an existing Textbox/Callout symmetrically around stationary text when
 * effective box chrome (`borderPt + innerPaddingPt`) changes (e.g. changing `paddingPt`
 * or toggling border/fill visibility).
 */
export function applyTextboxChromeDeltaAfterStyleChange(
  prevAnnot: PdfAnnotation,
  nextAnnot: PdfAnnotation,
  dim?: Pick<PageDimension, 'width' | 'height'>
): PdfAnnotation {
  if (nextAnnot.type !== 'textbox' && nextAnnot.type !== 'callout') return nextAnnot;
  const isCallout = nextAnnot.type === 'callout';
  const prevChromePt =
    getTextboxBorderPt(prevAnnot.style) + getTextboxInnerPaddingPt(prevAnnot.style, isCallout);
  const nextChromePt =
    getTextboxBorderPt(nextAnnot.style) + getTextboxInnerPaddingPt(nextAnnot.style, isCallout);
  const deltaChrome = nextChromePt - prevChromePt;
  if (Math.abs(deltaChrome) < 1e-4) return nextAnnot;

  const safePw = Math.max(1, dim?.width || 612);
  const safePh = Math.max(1, dim?.height || 792);
  const prevX = Math.max(0, Math.min(1, nextAnnot.x)) * safePw;
  const prevY = Math.max(0, Math.min(1, nextAnnot.y)) * safePh;
  const prevW = Math.max(0.005, nextAnnot.width) * safePw;
  const prevH = Math.max(0.005, nextAnnot.height) * safePh;

  const nextW = Math.min(safePw, Math.max(TEXTBOX_MIN_SIZE_PT, prevW + deltaChrome * 2));
  const nextH = Math.min(safePh, Math.max(TEXTBOX_MIN_SIZE_PT, prevH + deltaChrome * 2));
  const nextX = Math.max(0, Math.min(safePw - nextW, prevX - (nextW - prevW) / 2));
  const nextY = Math.max(0, Math.min(safePh - nextH, prevY - (nextH - prevH) / 2));

  return {
    ...nextAnnot,
    x: nextX / safePw,
    y: nextY / safePh,
    width: nextW / safePw,
    height: nextH / safePh,
  };
}

export interface TextboxPrintMarginClampOptions {
  enabled: boolean;
  marginsPt: PrintMarginSidesIn;
}

export interface TextboxPrintMarginBump {
  edge: PrintMarginEdge;
  startPt: number;
  endPt: number;
}

export function computeTextboxAutoGrowPatch(
  annot: PdfAnnotation,
  pageWidthPt: number,
  pageHeightPt: number,
  keepSquare = false,
  printMarginClamp?: TextboxPrintMarginClampOptions
): Partial<Pick<PdfAnnotation, 'x' | 'y' | 'width' | 'height'>> | null {
  if (annot.type !== 'textbox') return null;
  const growSides = Boolean(annot.style.autoGrowRight);
  const growHeight = Boolean(annot.style.autoGrowDown);
  if (!growSides && !growHeight) return null;

  const safePw = Math.max(1, pageWidthPt || 612);
  const safePh = Math.max(1, pageHeightPt || 792);
  const xNorm = Math.max(0, Math.min(1, annot.x));
  const yNorm = Math.max(0, Math.min(1, annot.y));
  const wNorm = Math.max(0.005, Math.min(1 - xNorm, annot.width));
  const hNorm = Math.max(0.005, Math.min(1 - yNorm, annot.height));

  const rot = Math.round(normalizeAngleDeg(annot.rotation || 0) / 90) * 90;
  const modRot = ((rot % 360) + 360) % 360;

  const xPt = xNorm * safePw;
  const yPt = yNorm * safePh;
  const curAabbWPt = wNorm * safePw;
  const curAabbHPt = hNorm * safePh;
  const curLocalWPt = modRot === 90 || modRot === 270 ? curAabbHPt : curAabbWPt;
  const curLocalHPt = modRot === 90 || modRot === 270 ? curAabbWPt : curAabbHPt;

  const hasVisibleBorder =
    Boolean(annot.style.strokeColor) &&
    annot.style.strokeColor !== 'transparent' &&
    annot.style.strokeColor !== 'none' &&
    (annot.style.borderOpacity ?? 1) > 0 &&
    (annot.style.strokeWidth ?? 0) > 0;
  const halfStrokePt = hasVisibleBorder ? Math.max(0, annot.style.strokeWidth || 0) / 2 : 0;

  const clampMargins = printMarginClamp?.enabled ? printMarginClamp.marginsPt : null;
  const minXBound = clampMargins
    ? Math.max(
        0,
        Math.min(safePw, Math.max(0, clampMargins.left) + (clampMargins.left > 0 ? halfStrokePt : 0))
      )
    : 0;
  const maxXBound = clampMargins
    ? Math.max(
        minXBound,
        safePw - Math.max(0, clampMargins.right) - (clampMargins.right > 0 ? halfStrokePt : 0)
      )
    : safePw;
  const minYBound = clampMargins
    ? Math.max(
        0,
        Math.min(safePh, Math.max(0, clampMargins.top) + (clampMargins.top > 0 ? halfStrokePt : 0))
      )
    : 0;
  const maxYBound = clampMargins
    ? Math.max(
        minYBound,
        safePh - Math.max(0, clampMargins.bottom) - (clampMargins.bottom > 0 ? halfStrokePt : 0)
      )
    : safePh;

  // Available page/print-margin room in all 4 local directions mapped for 0 / 90 / 180 / 270 deg CW rotations.
  // Using Math.max(0, ...) guarantees boxes already placed outside a margin never jump backward.
  let availLeft = 0;
  let availRight = 0;
  let availTop = 0;
  let availBottom = 0;
  if (modRot === 90) {
    availLeft = Math.max(0, yPt - minYBound);
    availRight = Math.max(0, maxYBound - (yPt + curAabbHPt));
    availTop = Math.max(0, maxXBound - (xPt + curAabbWPt));
    availBottom = Math.max(0, xPt - minXBound);
  } else if (modRot === 180) {
    availLeft = Math.max(0, maxXBound - (xPt + curAabbWPt));
    availRight = Math.max(0, xPt - minXBound);
    availTop = Math.max(0, maxYBound - (yPt + curAabbHPt));
    availBottom = Math.max(0, yPt - minYBound);
  } else if (modRot === 270) {
    availLeft = Math.max(0, maxYBound - (yPt + curAabbHPt));
    availRight = Math.max(0, yPt - minYBound);
    availTop = Math.max(0, xPt - minXBound);
    availBottom = Math.max(0, maxXBound - (xPt + curAabbWPt));
  } else {
    availLeft = Math.max(0, xPt - minXBound);
    availRight = Math.max(0, maxXBound - (xPt + curAabbWPt));
    availTop = Math.max(0, yPt - minYBound);
    availBottom = Math.max(0, maxYBound - (yPt + curAabbHPt));
  }

  const hAlign = annot.style.textAlign || annot.textAlign || 'left';
  const vAlign = annot.style.verticalAlign || 'top';

  const distributeHorizontal = (addW: number): { dLeft: number; dRight: number } => {
    const safeAdd = Math.max(0, addW);
    if (hAlign === 'right') {
      return { dLeft: Math.min(safeAdd, availLeft), dRight: 0 };
    }
    if (hAlign === 'center') {
      const half = Math.min(safeAdd / 2, availLeft, availRight);
      return { dLeft: half, dRight: half };
    }
    return { dLeft: 0, dRight: Math.min(safeAdd, availRight) };
  };

  const distributeVertical = (addH: number): { dTop: number; dBottom: number } => {
    const safeAdd = Math.max(0, addH);
    if (vAlign === 'bottom') {
      return { dTop: Math.min(safeAdd, availTop), dBottom: 0 };
    }
    if (vAlign === 'middle') {
      const half = Math.min(safeAdd / 2, availTop, availBottom);
      return { dTop: half, dBottom: half };
    }
    return { dTop: 0, dBottom: Math.min(safeAdd, availBottom) };
  };

  let dLeft = 0;
  let dRight = 0;
  let dTop = 0;
  let dBottom = 0;

  if (keepSquare) {
    // Branch A — Square Mode: text always wraps; only expand if wrapped text overflows current box
    const neededHAtCur = measureWrappedOuterHeightPt(annot, curLocalWPt, true);
    if (neededHAtCur <= curLocalHPt + 0.25) {
      return null;
    }

    const maxAddW =
      hAlign === 'right'
        ? availLeft
        : hAlign === 'center'
        ? 2 * Math.min(availLeft, availRight)
        : availRight;
    const maxAddH =
      vAlign === 'bottom'
        ? availTop
        : vAlign === 'middle'
        ? 2 * Math.min(availTop, availBottom)
        : availBottom;

    const minSide = Math.max(curLocalWPt, curLocalHPt);
    const maxSide = Math.max(minSide, Math.min(curLocalWPt + maxAddW, curLocalHPt + maxAddH));

    let targetSide = maxSide;
    if (measureWrappedOuterHeightPt(annot, minSide, true) <= minSide) {
      targetSide = minSide;
    } else if (measureWrappedOuterHeightPt(annot, maxSide, true) <= maxSide) {
      let lo = minSide;
      let hi = maxSide;
      for (let i = 0; i < 10; i++) {
        const mid = (lo + hi) / 2;
        if (measureWrappedOuterHeightPt(annot, mid, true) <= mid) {
          hi = mid;
        } else {
          lo = mid;
        }
      }
      targetSide = hi;
    }

    const addW = Math.max(0, targetSide - curLocalWPt);
    const addH = Math.max(0, targetSide - curLocalHPt);
    ({ dLeft, dRight } = distributeHorizontal(addW));
    ({ dTop, dBottom } = distributeVertical(addH));
  } else {
    // Branch B — Normal Mode: alignment-aware directional growth
    let neededUnwrappedW = curLocalWPt;
    let nextLocalW = curLocalWPt;

    if (growSides) {
      neededUnwrappedW = measureUnwrappedOuterWidthPt(annot);
      const addW = Math.max(0, neededUnwrappedW - curLocalWPt);
      ({ dLeft, dRight } = distributeHorizontal(addW));
      nextLocalW = curLocalWPt + dLeft + dRight;
    }

    if (growHeight) {
      const clampedHorizontally = growSides && neededUnwrappedW > nextLocalW + 0.5;
      const allowWrap = !growSides || clampedHorizontally;
      const neededH = measureWrappedOuterHeightPt(annot, nextLocalW, allowWrap);
      const addH = Math.max(0, neededH - curLocalHPt);
      ({ dTop, dBottom } = distributeVertical(addH));
    }
  }

  if (dLeft <= 0.25 && dRight <= 0.25 && dTop <= 0.25 && dBottom <= 0.25) {
    return null;
  }

  // Map local edge deltas back into page AABB coordinates
  let nextXPt = xPt;
  let nextYPt = yPt;
  let nextAabbWPt = curAabbWPt;
  let nextAabbHPt = curAabbHPt;

  if (modRot === 90) {
    nextXPt = xPt - dBottom;
    nextAabbWPt = curAabbWPt + dBottom + dTop;
    nextYPt = yPt - dLeft;
    nextAabbHPt = curAabbHPt + dLeft + dRight;
  } else if (modRot === 180) {
    nextXPt = xPt - dRight;
    nextAabbWPt = curAabbWPt + dRight + dLeft;
    nextYPt = yPt - dBottom;
    nextAabbHPt = curAabbHPt + dBottom + dTop;
  } else if (modRot === 270) {
    nextXPt = xPt - dTop;
    nextAabbWPt = curAabbWPt + dTop + dBottom;
    nextYPt = yPt - dRight;
    nextAabbHPt = curAabbHPt + dRight + dLeft;
  } else {
    nextXPt = xPt - dLeft;
    nextAabbWPt = curAabbWPt + dLeft + dRight;
    nextYPt = yPt - dTop;
    nextAabbHPt = curAabbHPt + dTop + dBottom;
  }

  const finalXNorm = Math.max(0, Math.min(1, nextXPt / safePw));
  const finalYNorm = Math.max(0, Math.min(1, nextYPt / safePh));
  const finalWNorm = Math.max(0.005, Math.min(1 - finalXNorm, nextAabbWPt / safePw));
  const finalHNorm = Math.max(0.005, Math.min(1 - finalYNorm, nextAabbHPt / safePh));

  return {
    x: finalXNorm,
    y: finalYNorm,
    width: finalWNorm,
    height: finalHNorm,
  };
}

export function applyTextboxAutoGrow(
  annot: PdfAnnotation,
  dim?: Pick<PageDimension, 'width' | 'height'>,
  keepSquare = false,
  printMarginClamp?: TextboxPrintMarginClampOptions
): PdfAnnotation {
  if (annot.type !== 'textbox') return annot;
  const pw = dim?.width || 612;
  const ph = dim?.height || 792;
  const patch = computeTextboxAutoGrowPatch(annot, pw, ph, keepSquare, printMarginClamp);
  if (!patch) return annot;
  return {
    ...annot,
    ...patch,
    ...(keepSquare ? { squareWrap: true } : {}),
  };
}

/**
 * On edit commit / blur: trims excess live-editing `approachBufferPt` horizontal padding
 * added by `autoGrowRight` back to tight unwrapped content width, respecting alignment and
 * 0/90/180/270 rotations. Never shrinks a manually widened box.
 */
export function computeTextboxAutoGrowBlurTrimPatch(
  annot: PdfAnnotation,
  pageWidthPt: number,
  pageHeightPt: number
): Partial<Pick<PdfAnnotation, 'x' | 'y' | 'width' | 'height'>> | null {
  if (
    annot.type !== 'textbox' ||
    !annot.style.autoGrowRight ||
    annot.squareWrap ||
    !(annot.text || '').trim()
  ) {
    return null;
  }

  const safePw = Math.max(1, pageWidthPt || 612);
  const safePh = Math.max(1, pageHeightPt || 792);
  const xNorm = Math.max(0, Math.min(1, annot.x));
  const yNorm = Math.max(0, Math.min(1, annot.y));
  const wNorm = Math.max(0.005, Math.min(1 - xNorm, annot.width));
  const hNorm = Math.max(0.005, Math.min(1 - yNorm, annot.height));

  const rot = Math.round(normalizeAngleDeg(annot.rotation || 0) / 90) * 90;
  const modRot = ((rot % 360) + 360) % 360;
  const isQuarter = modRot === 90 || modRot === 270;

  const xPt = xNorm * safePw;
  const yPt = yNorm * safePh;
  const curAabbWPt = wNorm * safePw;
  const curAabbHPt = hNorm * safePh;
  const curLocalWPt = isQuarter ? curAabbHPt : curAabbWPt;

  const tightWPt = measureUnwrappedOuterWidthPt(annot, false);
  const liveWPt = measureUnwrappedOuterWidthPt(annot, true);

  // Only trim width when sitting in the temporary autoGrowRight approach-buffer zone
  // so manually widened boxes are never shrunk.
  if (!(curLocalWPt > tightWPt + 0.5 && curLocalWPt <= liveWPt + 2.5)) {
    return null;
  }

  const shrinkW = curLocalWPt - tightWPt;
  const hAlign = annot.style.textAlign || annot.textAlign || 'left';
  let trimLeft = 0;
  let trimRight = 0;
  if (hAlign === 'right') {
    trimLeft = shrinkW;
  } else if (hAlign === 'center') {
    trimLeft = shrinkW / 2;
    trimRight = shrinkW / 2;
  } else {
    trimRight = shrinkW;
  }

  let nextXPt = xPt;
  let nextYPt = yPt;
  let nextAabbWPt = curAabbWPt;
  let nextAabbHPt = curAabbHPt;

  if (modRot === 90) {
    nextYPt = yPt + trimLeft;
    nextAabbHPt = Math.max(TEXTBOX_MIN_SIZE_PT, curAabbHPt - shrinkW);
  } else if (modRot === 180) {
    nextXPt = xPt + trimRight;
    nextAabbWPt = Math.max(TEXTBOX_MIN_SIZE_PT, curAabbWPt - shrinkW);
  } else if (modRot === 270) {
    nextYPt = yPt + trimRight;
    nextAabbHPt = Math.max(TEXTBOX_MIN_SIZE_PT, curAabbHPt - shrinkW);
  } else {
    nextXPt = xPt + trimLeft;
    nextAabbWPt = Math.max(TEXTBOX_MIN_SIZE_PT, curAabbWPt - shrinkW);
  }

  const finalXNorm = Math.max(0, Math.min(1, nextXPt / safePw));
  const finalYNorm = Math.max(0, Math.min(1, nextYPt / safePh));
  const finalWNorm = Math.max(0.005, Math.min(1 - finalXNorm, nextAabbWPt / safePw));
  const finalHNorm = Math.max(0.005, Math.min(1 - finalYNorm, nextAabbHPt / safePh));

  return {
    x: finalXNorm,
    y: finalYNorm,
    width: finalWNorm,
    height: finalHNorm,
  };
}

/**
 * Detects which print margin edges an actively edited Auto-Grow Text Box is currently
 * bumping against (within `tolerancePt`, default 1.5pt) AND whose text actually presses
 * against that bound (so shrinking text back inside releases the bump).
 */
export function detectTextboxPrintMarginBumps(
  annot: PdfAnnotation,
  pageWidthPt: number,
  pageHeightPt: number,
  marginsPt: PrintMarginSidesIn,
  tolerancePt = 1.5
): TextboxPrintMarginBump[] {
  if (annot.type !== 'textbox') return [];
  const growSides = Boolean(annot.style.autoGrowRight);
  const growHeight = Boolean(annot.style.autoGrowDown);
  if (!growSides && !growHeight) return [];

  const safePw = Math.max(1, pageWidthPt || 612);
  const safePh = Math.max(1, pageHeightPt || 792);
  const xPt = Math.max(0, Math.min(1, annot.x)) * safePw;
  const yPt = Math.max(0, Math.min(1, annot.y)) * safePh;
  const wPt = Math.max(0.005, annot.width) * safePw;
  const hPt = Math.max(0.005, annot.height) * safePh;

  const rot = Math.round(normalizeAngleDeg(annot.rotation || 0) / 90) * 90;
  const modRot = ((rot % 360) + 360) % 360;
  const isQuarter = modRot === 90 || modRot === 270;
  const localW = isQuarter ? hPt : wPt;
  const localH = isQuarter ? wPt : hPt;

  const hasVisibleBorder =
    Boolean(annot.style.strokeColor) &&
    annot.style.strokeColor !== 'transparent' &&
    annot.style.strokeColor !== 'none' &&
    (annot.style.borderOpacity ?? 1) > 0 &&
    (annot.style.strokeWidth ?? 0) > 0;
  const halfStrokePt = hasVisibleBorder ? Math.max(0, annot.style.strokeWidth || 0) / 2 : 0;

  const mLeft = Math.max(0, marginsPt.left);
  const mRight = Math.max(0, marginsPt.right);
  const mTop = Math.max(0, marginsPt.top);
  const mBottom = Math.max(0, marginsPt.bottom);

  const leftBound = mLeft > 0 ? mLeft + halfStrokePt : 0;
  const rightBound = safePw - mRight - (mRight > 0 ? halfStrokePt : 0);
  const topBound = mTop > 0 ? mTop + halfStrokePt : 0;
  const bottomBound = safePh - mBottom - (mBottom > 0 ? halfStrokePt : 0);

  const hAlign = annot.style.textAlign || annot.textAlign || 'left';
  const vAlign = annot.style.verticalAlign || 'top';

  const pressingSides =
    growSides && measureUnwrappedOuterWidthPt(annot) >= Math.max(0, localW - 2);
  const pressingHeight =
    growHeight && measureWrappedOuterHeightPt(annot, localW, true) >= Math.max(0, localH - 2);

  const bumps: TextboxPrintMarginBump[] = [];
  const pushBump = (edge: PrintMarginEdge) => {
    if (bumps.some((b) => b.edge === edge)) return;
    if (edge === 'left' || edge === 'right') {
      bumps.push({ edge, startPt: yPt, endPt: yPt + hPt });
    } else {
      bumps.push({ edge, startPt: xPt, endPt: xPt + wPt });
    }
  };

  if (modRot === 0) {
    if (pressingSides) {
      if (
        mRight > 0 &&
        (hAlign === 'left' || hAlign === 'center' || hAlign === 'justify') &&
        Math.abs(xPt + wPt - rightBound) <= tolerancePt
      ) {
        pushBump('right');
      }
      if (
        mLeft > 0 &&
        (hAlign === 'right' || hAlign === 'center') &&
        Math.abs(xPt - leftBound) <= tolerancePt
      ) {
        pushBump('left');
      }
    }
    if (pressingHeight) {
      if (
        mBottom > 0 &&
        (vAlign === 'top' || vAlign === 'middle') &&
        Math.abs(yPt + hPt - bottomBound) <= tolerancePt
      ) {
        pushBump('bottom');
      }
      if (
        mTop > 0 &&
        (vAlign === 'bottom' || vAlign === 'middle') &&
        Math.abs(yPt - topBound) <= tolerancePt
      ) {
        pushBump('top');
      }
    }
  } else {
    // Rotated textbox fallback: check any page margin edge touched while pressing
    if (pressingSides || pressingHeight) {
      if (mLeft > 0 && Math.abs(xPt - leftBound) <= tolerancePt) pushBump('left');
      if (mRight > 0 && Math.abs(xPt + wPt - rightBound) <= tolerancePt) pushBump('right');
      if (mTop > 0 && Math.abs(yPt - topBound) <= tolerancePt) pushBump('top');
      if (mBottom > 0 && Math.abs(yPt + hPt - bottomBound) <= tolerancePt) pushBump('bottom');
    }
  }

  return bumps;
}

