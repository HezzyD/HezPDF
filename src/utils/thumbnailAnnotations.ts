import {
  DistanceScale,
  FormCheckMarkStyle,
  LineCapAlign,
  LineCapStyle,
  MeasureSettings,
  PdfAnnotation,
  PdfBlendMode,
} from '../types/pdf';
import { computeScaledDistanceLabel } from './pdfOperations';
import { getStrokeDashArray, isFormFieldType } from './styleCapabilities';
import {
  computeClippedLineEndpoints,
  computeMeasureTextAngleDeg,
  getCapMetrics,
  getEffectiveAnnotEndCap,
  getEffectiveAnnotStartCap,
  resolveCapAlign,
} from './lineCaps';
import { getStampSymbolById, stampColorToRgba } from './stampSymbols';
import { loadImageElement } from './signatureCleanup';
import { getAnnotationRuns } from './richText';
import { computeFormFieldFontSizePt, resolveCanvasFontFamily, wrapTextToWidthPt } from './formFieldFit';
import { computeInnerBoxSize, getCheckboxRadioMarkRatio } from './formFieldLayout';
import {
  computeTextboxBoxMetrics,
  getTextboxDescenderBufferPt,
  getTextboxTopTrimPt,
  resolveRotatedBoxGeometry,
  resolveTextboxEffectiveFontSizePt,
} from './textboxLayout';
import {
  computeTypewriterFitScale,
  getTypewriterBaselineOffsetPt,
  getTypewriterBorderPt,
  getTypewriterDescenderBufferPt,
  getTypewriterPaddingPt,
  getTypewriterTopTrimPt,
  isTypewriterAutoShrinkEnabled,
  resolveTypewriterLocalSizePt,
} from './typewriterLayout';
import { loadTempFormFieldColor } from './settingsPersistence';

/**
 * Produces a deterministic digest string for a single page's annotations + measurement display config
 * so cached group thumbnails automatically invalidate whenever annotations or visual styles change.
 */
export function computePageAnnotationsSignature(
  pageAnnotations: PdfAnnotation[],
  measureSettings: MeasureSettings,
  distanceScale: DistanceScale
): string {
  if (pageAnnotations.length === 0) return 'empty';
  const hasDistance = pageAnnotations.some((a) => a.type === 'distance');
  const hasFormField = pageAnnotations.some((a) => isFormFieldType(a.type));
  const payload = {
    ...(hasFormField ? { fc: loadTempFormFieldColor() } : {}),
    annots: pageAnnotations.map((a) => ({
      id: a.id,
      t: a.type,
      x: Math.round(a.x * 10000),
      y: Math.round(a.y * 10000),
      w: Math.round(a.width * 10000),
      h: Math.round(a.height * 10000),
      x2: a.x2 !== undefined ? Math.round(a.x2 * 10000) : null,
      y2: a.y2 !== undefined ? Math.round(a.y2 * 10000) : null,
      px: a.pointerX !== undefined ? Math.round(a.pointerX * 10000) : null,
      py: a.pointerY !== undefined ? Math.round(a.pointerY * 10000) : null,
      r: a.rotation ?? 0,
      txt: a.text ?? '',
      runs: a.runs ?? null,
      s: a.style,
      rects: a.rects
        ? a.rects.map((rc) => [
            Math.round(rc.x * 1000),
            Math.round(rc.y * 1000),
            Math.round(rc.width * 1000),
            Math.round(rc.height * 1000),
          ])
        : null,
      ink: a.inkPaths
        ? a.inkPaths.map((p) => [p.length, p[0] ? Math.round(p[0].x * 1000) : 0, p[p.length - 1] ? Math.round(p[p.length - 1].y * 1000) : 0])
        : null,
      sym: a.stampSymbolId ?? null,
      img: a.imageDataUrl ? `${a.imageDataUrl.length}:${a.imageDataUrl.slice(-24)}` : null,
      ap: a.appearancePdfBase64 ? a.appearancePdfBase64.length : null,
      twFit: Boolean(a.typewriterShrinkToFit),
      twAutoShrink: a.type === 'typewriter' ? isTypewriterAutoShrinkEnabled(a) : null,
      du: a.distanceUnit ?? null,
      ds: a.distanceScale ?? null,
      ms: a.measureSettings ?? null,
      la: a.lockedTextAngleDeg ?? null,
      ff: a.formField ?? null,
      fn: a.fieldName ?? null,
    })),
    ...(hasDistance
      ? {
          m: `${measureSettings.displayMode}:${measureSettings.fractionPrecision}:${measureSettings.fontSize}:${measureSettings.scaleWithZoom}:${measureSettings.textRotationMode}`,
          d: `${distanceScale.paperValue}:${distanceScale.paperUnit}:${distanceScale.realValue}:${distanceScale.realUnit}`,
        }
      : {}),
  };
  const str = JSON.stringify(payload);
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${pageAnnotations.length}_${(hash >>> 0).toString(36)}`;
}

function pdfBlendModeToCanvasComposite(blendMode?: PdfBlendMode): GlobalCompositeOperation {
  if (!blendMode || blendMode === 'Normal') return 'source-over';
  switch (blendMode) {
    case 'Multiply':
      return 'multiply';
    case 'Screen':
      return 'screen';
    case 'Overlay':
      return 'overlay';
    case 'Darken':
      return 'darken';
    case 'Lighten':
      return 'lighten';
    case 'ColorDodge':
      return 'color-dodge';
    case 'ColorBurn':
      return 'color-burn';
    case 'HardLight':
      return 'hard-light';
    case 'SoftLight':
      return 'soft-light';
    case 'Difference':
      return 'difference';
    case 'Exclusion':
      return 'exclusion';
    default:
      return 'source-over';
  }
}

function parseDashArray(dashStr: string | undefined): number[] {
  if (!dashStr) return [];
  return dashStr
    .split(/[\s,]+/)
    .map((n) => parseFloat(n))
    .filter((n) => Number.isFinite(n) && n > 0);
}

function drawCanvasCloudPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number
): void {
  const safeW = Math.max(8, w);
  const safeH = Math.max(8, h);
  const arcSize = Math.max(6, Math.min(18, Math.min(safeW, safeH) / 3));
  const cols = Math.max(2, Math.round(safeW / arcSize));
  const rows = Math.max(2, Math.round(safeH / arcSize));
  const stepX = safeW / cols;
  const stepY = safeH / rows;

  ctx.beginPath();
  ctx.moveTo(x, y);
  for (let i = 0; i < cols; i++) {
    const sx = x + i * stepX;
    const ex = sx + stepX;
    ctx.quadraticCurveTo((sx + ex) / 2, y - stepX * 0.42, ex, y);
  }
  for (let i = 0; i < rows; i++) {
    const sy = y + i * stepY;
    const ey = sy + stepY;
    ctx.quadraticCurveTo(x + safeW + stepY * 0.42, (sy + ey) / 2, x + safeW, ey);
  }
  for (let i = cols - 1; i >= 0; i--) {
    const sx = x + (i + 1) * stepX;
    const ex = x + i * stepX;
    ctx.quadraticCurveTo((sx + ex) / 2, y + safeH + stepX * 0.42, ex, y + safeH);
  }
  for (let i = rows - 1; i >= 0; i--) {
    const sy = y + (i + 1) * stepY;
    const ey = y + i * stepY;
    ctx.quadraticCurveTo(x - stepY * 0.42, (sy + ey) / 2, x, ey);
  }
  ctx.closePath();
}

function drawCanvasLineCap(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  outwardAngleRad: number,
  cap: LineCapStyle,
  align: LineCapAlign | undefined,
  color: string,
  strokeWidthPt: number,
  scale: number,
  opacity: number
): void {
  if (cap === 'none' || opacity <= 0) return;
  const m = getCapMetrics(strokeWidthPt, scale);
  const resolvedAlign = resolveCapAlign(cap, align);
  const isEdge = resolvedAlign === 'edge';
  const deg = (outwardAngleRad * 180) / Math.PI;

  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.translate(px, py);
  ctx.rotate((deg * Math.PI) / 180);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = m.capSw;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  switch (cap) {
    case 'closed-arrow': {
      const tipX = isEdge ? 0 : m.arrowLen / 2;
      const baseX = tipX - m.arrowLen;
      ctx.beginPath();
      ctx.moveTo(tipX, 0);
      ctx.lineTo(baseX, -m.arrowHalfW);
      ctx.lineTo(baseX, m.arrowHalfW);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'open-arrow': {
      const tipX = isEdge ? -m.capSw * 0.5 : m.arrowLen / 2;
      const baseX = tipX - m.arrowLen;
      ctx.beginPath();
      ctx.moveTo(baseX, -m.arrowHalfW);
      ctx.lineTo(tipX, 0);
      ctx.lineTo(baseX, m.arrowHalfW);
      ctx.stroke();
      break;
    }
    case 'stealth-arrow': {
      const tipX = isEdge ? 0 : m.arrowLen / 2;
      const backX = tipX - m.arrowLen;
      const notchX = tipX - m.arrowLen * 0.72;
      ctx.beginPath();
      ctx.moveTo(tipX, 0);
      ctx.lineTo(backX, -m.arrowHalfW);
      ctx.lineTo(notchX, 0);
      ctx.lineTo(backX, m.arrowHalfW);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'reverse-closed-arrow': {
      const tipX = isEdge ? -m.arrowLen : -m.arrowLen / 2;
      const baseX = isEdge ? 0 : m.arrowLen / 2;
      ctx.beginPath();
      ctx.moveTo(tipX, 0);
      ctx.lineTo(baseX, -m.arrowHalfW);
      ctx.lineTo(baseX, m.arrowHalfW);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'reverse-open-arrow': {
      const tipX = isEdge ? -m.arrowLen + m.capSw * 0.35 : -m.arrowLen / 2;
      const baseX = tipX + m.arrowLen;
      ctx.beginPath();
      ctx.moveTo(baseX, -m.arrowHalfW);
      ctx.lineTo(tipX, 0);
      ctx.lineTo(baseX, m.arrowHalfW);
      ctx.stroke();
      break;
    }
    case 'reverse-stealth-arrow': {
      const tipX = isEdge ? -m.arrowLen * 1.12 : -m.arrowLen * 0.56;
      const backX = tipX + m.arrowLen;
      const notchX = tipX + m.arrowLen * 0.72;
      ctx.beginPath();
      ctx.moveTo(tipX, 0);
      ctx.lineTo(backX, -m.arrowHalfW);
      ctx.lineTo(notchX, 0);
      ctx.lineTo(backX, m.arrowHalfW);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'dot': {
      const cx = isEdge ? -m.dotR : 0;
      ctx.beginPath();
      ctx.arc(cx, 0, m.dotR, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'open-dot': {
      const cx = isEdge ? -m.openDotR - m.openDotSw / 2 : 0;
      ctx.fillStyle = '#FFFFFF';
      ctx.lineWidth = m.openDotSw;
      ctx.beginPath();
      ctx.arc(cx, 0, m.openDotR, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      break;
    }
    case 'square': {
      const half = m.squareSide / 2;
      const sx = isEdge ? -m.squareSide : -half;
      ctx.fillRect(sx, -half, m.squareSide, m.squareSide);
      break;
    }
    case 'diamond': {
      const cx = isEdge ? -m.diamondHalfLen : 0;
      ctx.beginPath();
      ctx.moveTo(cx + m.diamondHalfLen, 0);
      ctx.lineTo(cx, -m.diamondHalfW);
      ctx.lineTo(cx - m.diamondHalfLen, 0);
      ctx.lineTo(cx, m.diamondHalfW);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'tick': {
      const tx = isEdge ? -m.capSw / 2 : 0;
      ctx.beginPath();
      ctx.moveTo(tx, -m.tickHalfLen);
      ctx.lineTo(tx, m.tickHalfLen);
      ctx.stroke();
      break;
    }
    case 'arch-slash': {
      const half = m.archHalfSpan;
      const cx = isEdge ? -m.capSw * 0.707 : 0;
      ctx.beginPath();
      ctx.moveTo(cx - half, half);
      ctx.lineTo(cx + half, -half);
      ctx.stroke();
      break;
    }
    case 'half-stroke': {
      const tx = isEdge ? -m.capSw / 2 : 0;
      ctx.beginPath();
      ctx.moveTo(tx, -m.tickHalfLen);
      ctx.lineTo(tx, 0);
      ctx.stroke();
      break;
    }
  }
  ctx.restore();
}

function drawTextLinesOnCanvas(
  ctx: CanvasRenderingContext2D,
  annot: PdfAnnotation,
  leftPx: number,
  topPx: number,
  widthPx: number,
  heightPx: number,
  paddingPx: number,
  scale: number,
  fitScale: number,
  customFontSizePt?: number,
  verticalPaddingPx?: number,
  options?: { disableWrap?: boolean; noClip?: boolean }
): void {
  const runs = getAnnotationRuns(annot);
  const fullText = runs.map((r) => r.text).join('');
  if (!fullText) return;

  const isTypewriter = annot.type === 'typewriter';
  const isUnifiedBox = annot.type === 'textbox' || annot.type === 'callout';
  const isTrimmedTextAnnot = isTypewriter || isUnifiedBox;
  const baseFsPt =
    customFontSizePt ??
    (isUnifiedBox
      ? resolveTextboxEffectiveFontSizePt(annot.style.fontSize, annot.style.textScript)
      : annot.style.fontSize || 12);
  const fontSizePx = Math.max(2, baseFsPt * scale * fitScale);
  const lineHeightRatio = Math.max(isTrimmedTextAnnot ? 0.8 : 0.85, annot.style.lineHeight ?? 1);
  const lineStepPx = fontSizePx * lineHeightRatio;
  const availW = Math.max(4, widthPx - paddingPx * 2);

  const fontFam = resolveCanvasFontFamily(annot.style.fontFamily);
  const fontWeight = annot.style.fontWeight === 'bold' ? 'bold' : 'normal';
  const fontStyle = annot.style.fontStyle === 'italic' ? 'italic' : 'normal';
  const textColor = annot.style.textColor || '#0F172A';
  const textOpacity = (annot.style.textOpacity ?? 1) * (annot.style.opacity ?? 1);
  if (textOpacity <= 0) return;

  ctx.save();
  (ctx as CanvasRenderingContext2D & { fontKerning?: string }).fontKerning = 'none';
  if (!options?.noClip) {
    ctx.beginPath();
    ctx.rect(leftPx, topPx, widthPx, Math.max(4, heightPx));
    ctx.clip();
  }

  ctx.font = `${fontStyle} ${fontWeight} ${fontSizePx}px ${fontFam}`;
  ctx.fillStyle = textColor;
  ctx.globalAlpha = Math.max(0, Math.min(1, textOpacity));
  ctx.textBaseline = isTrimmedTextAnnot ? 'alphabetic' : 'top';

  const align = annot.style.textAlign || 'left';
  ctx.textAlign = align === 'center' ? 'center' : align === 'right' ? 'right' : 'left';

  const wrappedLines = options?.disableWrap
    ? fullText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
    : wrapTextToWidthPt(fullText, availW, fontSizePx, (str, sz) => {
        ctx.font = `${fontStyle} ${fontWeight} ${sz}px ${fontFam}`;
        return ctx.measureText(str).width;
      });

  const drawX =
    align === 'center'
      ? leftPx + widthPx / 2
      : align === 'right'
      ? leftPx + widthPx - paddingPx
      : leftPx + paddingPx;
  const vPadPx = verticalPaddingPx ?? paddingPx;
  const vAlign = annot.style.verticalAlign || 'top';
  const spaceBeforePx = isTypewriter ? (annot.style.spaceBefore ?? 0) * fitScale * scale : 0;
  const spaceAfterPx = isTypewriter ? (annot.style.spaceAfter ?? 0) * fitScale * scale : 0;
  const baselineOffPt = isTrimmedTextAnnot
    ? getTypewriterBaselineOffsetPt(
        baseFsPt * fitScale,
        lineHeightRatio,
        annot.style.fontFamily,
        fontWeight,
        fontStyle
      )
    : 0;
  const topTrimPt = isTypewriter
    ? getTypewriterTopTrimPt(
        baseFsPt,
        lineHeightRatio,
        annot.style.fontFamily,
        fontWeight,
        fontStyle
      ) * fitScale
    : isUnifiedBox
    ? getTextboxTopTrimPt(annot.style)
    : 0;
  const descenderPadPt = isTypewriter
    ? getTypewriterDescenderBufferPt(
        baseFsPt,
        lineHeightRatio,
        annot.style.fontFamily,
        fontWeight,
        fontStyle
      ) * fitScale
    : isUnifiedBox
    ? getTextboxDescenderBufferPt(annot.style)
    : 0;
  const totalTextH = isTrimmedTextAnnot
    ? Math.max(
        0,
        wrappedLines.length * (lineStepPx + spaceBeforePx + spaceAfterPx) +
          (descenderPadPt - topTrimPt) * scale
      )
    : wrappedLines.length * lineStepPx;
  const innerH = Math.max(0, heightPx - vPadPx * 2);
  const vShiftPx =
    vAlign === 'middle'
      ? Math.max(0, (innerH - totalTextH) / 2)
      : vAlign === 'bottom'
      ? Math.max(0, innerH - totalTextH)
      : 0;
  let curY = topPx + vPadPx + vShiftPx;

  for (const line of wrappedLines) {
    if (!options?.noClip && curY > topPx + heightPx) break;
    if (isTrimmedTextAnnot) {
      curY += spaceBeforePx;
      if (line) {
        ctx.fillText(line, drawX, curY + (baselineOffPt - topTrimPt) * scale);
      }
      curY += lineStepPx + spaceAfterPx;
    } else {
      if (line) {
        ctx.fillText(line, drawX, curY);
      }
      curY += lineStepPx;
    }
  }

  ctx.restore();
}

/**
 * Composites a page's annotations onto a rendered PDF.js thumbnail canvas so group previews
 * reflect how the page currently looks (including markups, shapes, stamps, and text).
 */
export async function drawAnnotationsOnThumbnailCanvas(params: {
  ctx: CanvasRenderingContext2D;
  pageAnnotations: PdfAnnotation[];
  canvasWidth: number;
  canvasHeight: number;
  baseWidthPt: number;
  baseHeightPt: number;
  measureSettings: MeasureSettings;
  distanceScale: DistanceScale;
  tempFormFieldColor?: string;
  forPrint?: boolean;
}): Promise<void> {
  const {
    ctx,
    pageAnnotations,
    canvasWidth,
    canvasHeight,
    baseWidthPt,
    baseHeightPt,
    measureSettings,
    distanceScale,
    tempFormFieldColor,
    forPrint = false,
  } = params;
  const resolvedTempFormFieldColor = tempFormFieldColor || loadTempFormFieldColor();

  if (pageAnnotations.length === 0) return;

  const safeW = Math.max(1, canvasWidth);
  const safeH = Math.max(1, canvasHeight);
  const safeBaseW = Math.max(1, baseWidthPt || 612);
  const safeBaseH = Math.max(1, baseHeightPt || 792);
  const scale = safeW / safeBaseW;

  // Preload any image-based signatures/stamps so draw order matches z-order cleanly
  const loadedImages = new Map<string, HTMLImageElement>();
  const uniqueImgUrls = new Set<string>();
  for (const a of pageAnnotations) {
    if ((a.type === 'signature' || a.type === 'image-stamp') && a.imageDataUrl && !a.stampSymbolId) {
      uniqueImgUrls.add(a.imageDataUrl);
    }
  }
  await Promise.all(
    Array.from(uniqueImgUrls).map(async (url) => {
      try {
        const img = await loadImageElement(url);
        loadedImages.set(url, img);
      } catch {
        // Ignore broken image data URLs in thumbnail render
      }
    })
  );

  for (const annot of pageAnnotations) {
    const x = annot.x * safeW;
    const y = annot.y * safeH;
    const w = Math.max(1, annot.width * safeW);
    const h = Math.max(1, annot.height * safeH);
    const opacity = annot.style.opacity ?? 1;
    const borderOp = (annot.style.borderOpacity ?? 1) * opacity;
    const stroke =
      annot.style.strokeColor && annot.style.strokeColor !== 'transparent'
        ? annot.style.strokeColor
        : 'none';
    const fill =
      annot.style.fillColor && annot.style.fillColor !== 'transparent'
        ? annot.style.fillColor
        : 'none';
    const sw = Math.max(0.5, (annot.style.strokeWidth ?? 2) * scale);
    const dashArr = parseDashArray(getStrokeDashArray(annot.style.lineStyle, sw));

    if (annot.type === 'highlight' || annot.type === 'area-highlight') {
      const hlFill = fill !== 'none' ? fill : '#FFF300';
      const bgOp = Math.max(0, Math.min(1, (annot.style.fillOpacity ?? 1) * opacity));
      const textOverlayOp = Math.max(
        0,
        Math.min(1, (annot.style.highlightTextOpacity ?? 0) * opacity)
      );
      if (bgOp <= 0.001 && textOverlayOp <= 0.001) continue;

      const drawHighlightRects = () => {
        if (annot.rects && annot.rects.length > 0) {
          for (const r of annot.rects) {
            ctx.fillRect(
              r.x * safeW,
              r.y * safeH,
              Math.max(1, r.width * safeW),
              Math.max(1, r.height * safeH)
            );
          }
        } else {
          ctx.fillRect(x, y, Math.max(1, w), Math.max(1, h));
        }
      };

      ctx.save();
      ctx.fillStyle = hlFill;
      if (bgOp > 0.001) {
        ctx.globalCompositeOperation = 'multiply';
        ctx.globalAlpha = bgOp;
        drawHighlightRects();
      }
      if (textOverlayOp > 0.001) {
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = textOverlayOp;
        drawHighlightRects();
      }
      ctx.globalCompositeOperation = 'source-over';
      ctx.restore();
      continue;
    }

    if (annot.type === 'rect') {
      const fillOp = (annot.style.fillOpacity ?? 1) * opacity;
      const hasVisibleStroke = borderOp > 0 && (annot.style.strokeWidth ?? 2) > 0 && stroke !== 'none';
      ctx.save();
      if (fill !== 'none' && fillOp > 0) {
        ctx.fillStyle = fill;
        ctx.globalAlpha = Math.max(0, Math.min(1, fillOp));
        ctx.fillRect(x, y, w, h);
      }
      if (hasVisibleStroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = sw;
        ctx.setLineDash(dashArr);
        ctx.globalAlpha = Math.max(0, Math.min(1, borderOp));
        ctx.strokeRect(x, y, w, h);
      }
      ctx.restore();
      continue;
    }

    if (annot.type === 'oval') {
      const fillOp = (annot.style.fillOpacity ?? 0.35) * opacity;
      const hasVisibleStroke = borderOp > 0 && (annot.style.strokeWidth ?? 2) > 0 && stroke !== 'none';
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(x + w / 2, y + h / 2, Math.max(0.5, w / 2), Math.max(0.5, h / 2), 0, 0, Math.PI * 2);
      if (fill !== 'none' && fillOp > 0) {
        ctx.fillStyle = fill;
        ctx.globalAlpha = Math.max(0, Math.min(1, fillOp));
        ctx.fill();
      }
      if (hasVisibleStroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = sw;
        ctx.setLineDash(dashArr);
        ctx.globalAlpha = Math.max(0, Math.min(1, borderOp));
        ctx.stroke();
      }
      ctx.restore();
      continue;
    }

    if (annot.type === 'cloud') {
      const fillOp = (annot.style.fillOpacity ?? 0.35) * opacity;
      const hasVisibleStroke = borderOp > 0 && (annot.style.strokeWidth ?? 2) > 0 && stroke !== 'none';
      ctx.save();
      drawCanvasCloudPath(ctx, x, y, w, h);
      if (fill !== 'none' && fillOp > 0) {
        ctx.fillStyle = fill;
        ctx.globalAlpha = Math.max(0, Math.min(1, fillOp));
        ctx.fill();
      }
      if (hasVisibleStroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = sw;
        ctx.setLineDash(dashArr);
        ctx.lineJoin = 'round';
        ctx.globalAlpha = Math.max(0, Math.min(1, borderOp));
        ctx.stroke();
      }
      ctx.restore();
      continue;
    }

    if (annot.type === 'line' || annot.type === 'arrow' || annot.type === 'distance') {
      const x1 = annot.x * safeW;
      const y1 = annot.y * safeH;
      const x2 = (annot.x2 ?? annot.x + annot.width) * safeW;
      const y2 = (annot.y2 ?? annot.y + annot.height) * safeH;
      const startCap = getEffectiveAnnotStartCap(annot);
      const endCap = getEffectiveAnnotEndCap(annot);
      const strokeColor = stroke === 'none' ? '#2563EB' : stroke;
      const linearSwPt = annot.style.strokeWidth ?? 2;
      const clipped = computeClippedLineEndpoints(
        x1,
        y1,
        x2,
        y2,
        startCap,
        annot.style.lineStartCapAlign,
        endCap,
        annot.style.lineEndCapAlign,
        linearSwPt,
        scale
      );
      const angle = Math.atan2(y2 - y1, x2 - x1);

      ctx.save();
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = sw;
      ctx.setLineDash(dashArr);
      ctx.globalAlpha = Math.max(0, Math.min(1, borderOp));
      ctx.beginPath();
      ctx.moveTo(clipped.sx1, clipped.sy1);
      ctx.lineTo(clipped.sx2, clipped.sy2);
      ctx.stroke();
      ctx.restore();

      drawCanvasLineCap(
        ctx,
        x1,
        y1,
        angle + Math.PI,
        startCap,
        annot.style.lineStartCapAlign,
        strokeColor,
        linearSwPt,
        scale,
        borderOp
      );
      drawCanvasLineCap(
        ctx,
        x2,
        y2,
        angle,
        endCap,
        annot.style.lineEndCapAlign,
        strokeColor,
        linearSwPt,
        scale,
        borderOp
      );

      if (annot.type === 'distance') {
        const mCfg = annot.measureSettings || measureSettings;
        const label = computeScaledDistanceLabel(
          annot.x * safeBaseW,
          annot.y * safeBaseH,
          (annot.x2 ?? annot.x + annot.width) * safeBaseW,
          (annot.y2 ?? annot.y + annot.height) * safeBaseH,
          annot.distanceScale || distanceScale,
          annot.distanceUnit,
          mCfg
        );
        const midX = (x1 + x2) / 2;
        const midY = (y1 + y2) / 2;
        const rotDeg = computeMeasureTextAngleDeg(
          x1,
          y1,
          x2,
          y2,
          mCfg.textRotationMode,
          annot.lockedTextAngleDeg
        );
        const labelFs = Math.max(4, (mCfg.fontSize || 12) * scale);
        const boxW = Math.max(labelFs * 3, label.length * labelFs * 0.64 + 4);
        const boxH = labelFs * 1.45;

        ctx.save();
        ctx.translate(midX, midY);
        ctx.rotate((rotDeg * Math.PI) / 180);
        ctx.fillStyle = '#FFFFFF';
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = 0.75;
        ctx.fillRect(-boxW / 2, -boxH / 2, boxW, boxH);
        ctx.strokeRect(-boxW / 2, -boxH / 2, boxW, boxH);
        ctx.fillStyle = strokeColor;
        (ctx as CanvasRenderingContext2D & { fontKerning?: string }).fontKerning = 'none';
        ctx.font = `bold ${labelFs}px monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, 0, 0.5);
        ctx.restore();
      }
      continue;
    }

    if (annot.type === 'ink' && annot.inkPaths) {
      const strokeColor = stroke === 'none' ? '#2563EB' : stroke;
      ctx.save();
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = sw;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.globalAlpha = Math.max(0, Math.min(1, borderOp));
      for (const path of annot.inkPaths) {
        if (path.length === 0) continue;
        ctx.beginPath();
        ctx.moveTo(path[0].x * safeW, path[0].y * safeH);
        for (let i = 1; i < path.length; i++) {
          ctx.lineTo(path[i].x * safeW, path[i].y * safeH);
        }
        ctx.stroke();
      }
      ctx.restore();
      continue;
    }

    if (annot.type === 'callout' || annot.type === 'textbox') {
      if (annot.type === 'callout' && annot.pointerX !== undefined && annot.pointerY !== undefined) {
        const px = annot.pointerX * safeW;
        const py = annot.pointerY * safeH;
        const boxMidX = x + w / 2;
        const boxMidY = y + h / 2;
        const anchorX = px < boxMidX ? x : x + w;
        const anchorY = boxMidY;
        const kneeX = anchorX + (px < boxMidX ? -14 * scale : 14 * scale);
        const leaderColor = stroke === 'none' ? '#DC2626' : stroke;
        const angle = Math.atan2(py - anchorY, px - kneeX);
        ctx.save();
        ctx.strokeStyle = leaderColor;
        ctx.lineWidth = sw;
        ctx.globalAlpha = Math.max(0, Math.min(1, borderOp));
        ctx.beginPath();
        ctx.moveTo(anchorX, anchorY);
        ctx.lineTo(kneeX, anchorY);
        ctx.lineTo(px, py);
        ctx.stroke();
        ctx.restore();
        drawCanvasLineCap(
          ctx,
          px,
          py,
          angle,
          'closed-arrow',
          'edge',
          leaderColor,
          annot.style.strokeWidth ?? 1.5,
          scale,
          borderOp
        );
      }

      const geom = resolveRotatedBoxGeometry(annot, safeBaseW, safeBaseH);
      const boxM = computeTextboxBoxMetrics(annot, geom.localWidthPt, geom.localHeightPt);
      const localW = Math.max(4, geom.localWidthPt * scale);
      const localH = Math.max(4, geom.localHeightPt * scale);
      const cx = geom.centerXPt * scale;
      const cy = geom.centerYPt * scale;
      const fillOp =
        (annot.style.fillOpacity ?? (annot.type === 'callout' ? 0.95 : 1)) * opacity;
      const hasFill = fill !== 'none' && fillOp > 0;
      const hasBorder = stroke !== 'none' && boxM.borderPt > 0 && borderOp > 0;

      ctx.save();
      ctx.translate(cx, cy);
      if (geom.rotationCwDeg) {
        ctx.rotate((geom.rotationCwDeg * Math.PI) / 180);
      }
      if (hasFill) {
        ctx.fillStyle = fill;
        ctx.globalAlpha = Math.max(0, Math.min(1, fillOp));
        ctx.fillRect(-localW / 2, -localH / 2, localW, localH);
      }
      if (hasBorder) {
        const bPx = Math.max(0.5, boxM.borderPt * scale);
        ctx.strokeStyle = stroke;
        ctx.lineWidth = bPx;
        ctx.setLineDash(parseDashArray(getStrokeDashArray(annot.style.lineStyle, bPx)));
        ctx.globalAlpha = Math.max(0, Math.min(1, borderOp));
        ctx.strokeRect(-localW / 2 + bPx / 2, -localH / 2 + bPx / 2, Math.max(1, localW - bPx), Math.max(1, localH - bPx));
      }
      ctx.globalAlpha = 1;
      drawTextLinesOnCanvas(
        ctx,
        annot,
        -localW / 2,
        -localH / 2,
        localW,
        localH,
        boxM.chromePt * scale,
        scale,
        1,
        undefined,
        undefined,
        { noClip: boxM.innerPaddingPt < 0 }
      );
      ctx.restore();
      continue;
    }

    if (annot.type === 'typewriter') {
      const twLocal = resolveTypewriterLocalSizePt(annot, safeBaseW, safeBaseH);
      const twAutoShrink = isTypewriterAutoShrinkEnabled(annot);
      const twBorderPt = getTypewriterBorderPt(annot.style);
      const twPadPt = getTypewriterPaddingPt(annot.style);
      const fitScale = computeTypewriterFitScale(annot, twLocal.localWidthPt, twLocal.localHeightPt);
      const localW = Math.max(4, twLocal.localWidthPt * scale);
      const localH = Math.max(4, twLocal.localHeightPt * scale);
      const cx = (annot.x + annot.width / 2) * safeW;
      const cy = (annot.y + annot.height / 2) * safeH;
      const fillOp = (annot.style.fillOpacity ?? 0) * opacity;
      const hasFill = fill !== 'none' && fillOp > 0;
      const hasBorder = stroke !== 'none' && (annot.style.strokeWidth ?? 0) > 0 && borderOp > 0;

      ctx.save();
      ctx.translate(cx, cy);
      if (twLocal.rotDeg) {
        ctx.rotate((twLocal.rotDeg * Math.PI) / 180);
      }
      if (hasFill) {
        ctx.fillStyle = fill;
        ctx.globalAlpha = Math.max(0, Math.min(1, fillOp));
        ctx.fillRect(-localW / 2, -localH / 2, localW, localH);
      }
      if (hasBorder) {
        const bPx = Math.max(0.5, twBorderPt * scale);
        ctx.strokeStyle = stroke;
        ctx.lineWidth = bPx;
        ctx.setLineDash(parseDashArray(getStrokeDashArray(annot.style.lineStyle, bPx)));
        ctx.globalAlpha = Math.max(0, Math.min(1, borderOp));
        ctx.strokeRect(
          -localW / 2 + bPx / 2,
          -localH / 2 + bPx / 2,
          Math.max(1, localW - bPx),
          Math.max(1, localH - bPx)
        );
      }
      ctx.globalAlpha = 1;
      drawTextLinesOnCanvas(
        ctx,
        annot,
        -localW / 2,
        -localH / 2,
        localW,
        localH,
        (twBorderPt + twPadPt) * scale,
        scale,
        fitScale,
        undefined,
        (twBorderPt + twPadPt) * scale,
        { disableWrap: true, noClip: !twAutoShrink || twPadPt < 0 }
      );
      ctx.restore();
      continue;
    }

    if (isFormFieldType(annot.type)) {
      if (
        forPrint &&
        (annot.formField?.hidden || annot.formField?.noPrint || annot.type === 'form-signature')
      ) {
        continue;
      }

      const borderColor = stampColorToRgba(
        resolvedTempFormFieldColor,
        0.72 * opacity,
        'rgba(59, 130, 246, 0.72)'
      );
      const fillBg = stampColorToRgba(
        resolvedTempFormFieldColor,
        0.14 * opacity,
        'rgba(59, 130, 246, 0.14)'
      );
      const effBorderW = annot.formField?.borderWidth ?? annot.style.strokeWidth ?? 0;
      const borderOp = (annot.style.borderOpacity ?? 1) * opacity;
      const hasAuthorBorder =
        Boolean(annot.style.strokeColor) &&
        annot.style.strokeColor !== 'transparent' &&
        effBorderW > 0 &&
        borderOp > 0;
      const fillOp = (annot.style.fillOpacity ?? 0) * opacity;
      const hasAuthorFill =
        Boolean(annot.style.fillColor) &&
        annot.style.fillColor !== 'transparent' &&
        fillOp > 0;
      const resolvedBorderStyle =
        annot.formField?.borderStyle ??
        annot.style.formBorderStyle ??
        (annot.style.lineStyle === 'dashed' ? 'dashed' : 'solid');
      const resolvedFillStyle = hasAuthorFill
        ? stampColorToRgba(annot.style.fillColor, fillOp, fillBg)
        : forPrint
        ? null
        : fillBg;
      const resolvedStrokeStyle = hasAuthorBorder
        ? stampColorToRgba(annot.style.strokeColor, borderOp, borderColor)
        : forPrint
        ? null
        : borderColor;
      const resolvedLineWidth = hasAuthorBorder
        ? Math.max(0.75, effBorderW * scale)
        : 0.75;
      const applyBorderDash = () => {
        if (hasAuthorBorder && resolvedBorderStyle === 'dashed') {
          ctx.setLineDash([Math.max(2, resolvedLineWidth * 2.5), Math.max(1.5, resolvedLineWidth * 1.5)]);
        } else {
          ctx.setLineDash([]);
        }
      };

      ctx.save();
      if (resolvedFillStyle) {
        ctx.fillStyle = resolvedFillStyle;
      }
      ctx.globalAlpha = 1;
      const drawThumbCheckOrRadioMark = (isRadio: boolean) => {
        const markStyle: FormCheckMarkStyle =
          annot.formField?.markStyle || (isRadio ? 'circle' : 'check');
        const effBorderPx =
          hasAuthorBorder && resolvedBorderStyle !== 'underline' ? resolvedLineWidth : 0;
        const innerSize = computeInnerBoxSize(w, h, effBorderPx, 2);
        const markSize = innerSize * getCheckboxRadioMarkRatio(isRadio, markStyle);
        const cx = x + w / 2;
        const cy = y + h / 2;
        const markColor = annot.style.textColor || '#0F172A';
        const mx = (vx: number) => cx + ((vx - 50) / 100) * markSize;
        const my = (vy: number) => cy + ((vy - 50) / 100) * markSize;

        if (markStyle === 'check') {
          ctx.strokeStyle = markColor;
          ctx.lineWidth = Math.max(0.8, markSize * 0.16);
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.beginPath();
          ctx.moveTo(mx(9), my(55));
          ctx.lineTo(mx(38), my(86));
          ctx.lineTo(mx(91), my(14));
          ctx.stroke();
        } else if (markStyle === 'cross') {
          ctx.strokeStyle = markColor;
          ctx.lineWidth = Math.max(0.8, markSize * 0.16);
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.beginPath();
          ctx.moveTo(mx(10), my(10));
          ctx.lineTo(mx(90), my(90));
          ctx.moveTo(mx(90), my(10));
          ctx.lineTo(mx(10), my(90));
          ctx.stroke();
        } else if (markStyle === 'circle') {
          ctx.fillStyle = markColor;
          ctx.beginPath();
          ctx.arc(cx, cy, Math.max(0.8, markSize * 0.5), 0, Math.PI * 2);
          ctx.fill();
        } else if (markStyle === 'square') {
          const sq = Math.max(1.5, markSize);
          ctx.fillStyle = markColor;
          ctx.fillRect(cx - sq / 2, cy - sq / 2, sq, sq);
        } else if (markStyle === 'diamond') {
          const half = markSize * 0.5;
          ctx.fillStyle = markColor;
          ctx.beginPath();
          ctx.moveTo(cx, cy - half);
          ctx.lineTo(cx + half, cy);
          ctx.lineTo(cx, cy + half);
          ctx.lineTo(cx - half, cy);
          ctx.closePath();
          ctx.fill();
        } else if (markStyle === 'star') {
          const rOut = markSize * 0.5;
          const rIn = rOut * 0.42;
          const starCy = cy + markSize * 0.02;
          ctx.fillStyle = markColor;
          ctx.beginPath();
          for (let i = 0; i < 10; i++) {
            const rad = -Math.PI / 2 + (i * Math.PI) / 5;
            const rr = i % 2 === 0 ? rOut : rIn;
            const px = cx + Math.cos(rad) * rr;
            const py = starCy + Math.sin(rad) * rr;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
          ctx.fill();
        }
      };

      if (annot.type === 'form-radio') {
        const cx = x + w / 2;
        const cy = y + h / 2;
        const r = Math.max(1, Math.min(w, h) / 2);
        if (resolvedFillStyle || resolvedStrokeStyle) {
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          if (resolvedFillStyle) {
            ctx.fill();
          }
          if (resolvedStrokeStyle) {
            ctx.strokeStyle = resolvedStrokeStyle;
            ctx.lineWidth = resolvedLineWidth;
            applyBorderDash();
            ctx.stroke();
            ctx.setLineDash([]);
          }
        }
        if (annot.formField?.checked) {
          drawThumbCheckOrRadioMark(true);
        }
      } else if (annot.type === 'form-checkbox') {
        if (resolvedFillStyle) {
          ctx.fillRect(x, y, w, h);
        }
        if (resolvedStrokeStyle) {
          ctx.strokeStyle = resolvedStrokeStyle;
          ctx.lineWidth = resolvedLineWidth;
          if (hasAuthorBorder && resolvedBorderStyle === 'underline') {
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.moveTo(x, y + h - resolvedLineWidth / 2);
            ctx.lineTo(x + w, y + h - resolvedLineWidth / 2);
            ctx.stroke();
          } else {
            applyBorderDash();
            ctx.strokeRect(x, y, w, h);
            ctx.setLineDash([]);
          }
        }
        if (annot.formField?.checked) {
          drawThumbCheckOrRadioMark(false);
        }
      } else if (annot.type === 'form-listbox') {
        if (resolvedFillStyle) {
          ctx.fillRect(x, y, w, h);
        }
        if (resolvedStrokeStyle) {
          ctx.strokeStyle = resolvedStrokeStyle;
          ctx.lineWidth = resolvedLineWidth;
          if (hasAuthorBorder && resolvedBorderStyle === 'underline') {
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.moveTo(x, y + h - resolvedLineWidth / 2);
            ctx.lineTo(x + w, y + h - resolvedLineWidth / 2);
            ctx.stroke();
          } else {
            applyBorderDash();
            ctx.strokeRect(x, y, w, h);
            ctx.setLineDash([]);
          }
        }
        const options = annot.formField?.options || [];
        if (options.length > 0) {
          const isMulti = Boolean(annot.formField?.multiSelect);
          const selectedList =
            isMulti &&
            Array.isArray(annot.formField?.selectedValues) &&
            annot.formField.selectedValues.length > 0
              ? annot.formField.selectedValues
              : isMulti &&
                Array.isArray(annot.formField?.defaultSelectedValues) &&
                annot.formField.defaultSelectedValues.length > 0
              ? annot.formField.defaultSelectedValues
              : annot.text || annot.formField?.defaultValue
              ? [annot.text || annot.formField?.defaultValue || '']
              : [];
          const selectedSet = new Set(selectedList);

          const boxHPt = annot.height * safeBaseH;
          const isAutoSz = Boolean(annot.formField?.shrinkToFit) || !annot.style.fontSize;
          const effectiveFontPt = isAutoSz
            ? Math.max(6, Math.min(11, (boxHPt - 4) / Math.max(1, options.length * 1.25)))
            : Math.max(4, Math.min(72, annot.style.fontSize));
          const fontPx = Math.max(2, effectiveFontPt * scale);
          const rowHPx = fontPx * 1.25;
          const padXPx = 2 * scale;
          const padYPx = 1.5 * scale;
          const align =
            annot.style.textAlign === 'center' || annot.style.textAlign === 'right'
              ? annot.style.textAlign
              : 'left';
          const fontWeight = annot.style.fontWeight === 'bold' ? '700' : '400';
          const fontStyle = annot.style.fontStyle === 'italic' ? 'italic' : 'normal';
          const cssFont = resolveCanvasFontFamily(annot.style.fontFamily);

          ctx.save();
          (ctx as CanvasRenderingContext2D & { fontKerning?: string }).fontKerning = 'none';
          ctx.beginPath();
          ctx.rect(x, y, w, h);
          ctx.clip();
          ctx.font = `${fontStyle} ${fontWeight} ${fontPx}px ${cssFont}`;
          ctx.textBaseline = 'middle';
          ctx.textAlign = align;
          const textX =
            align === 'center' ? x + w / 2 : align === 'right' ? x + w - padXPx : x + padXPx;

          for (let idx = 0; idx < options.length; idx++) {
            const opt = options[idx];
            const rowTopY = y + padYPx + idx * rowHPx;
            if (rowTopY + rowHPx > y + h + 0.5) break;
            const optVal = opt.exportValue ?? opt.label;
            const isRowSelected = selectedSet.has(optVal) || selectedSet.has(opt.label);
            if (isRowSelected) {
              ctx.fillStyle = 'rgba(59, 130, 246, 0.16)';
              ctx.globalAlpha = 1;
              ctx.fillRect(x + 1, rowTopY, Math.max(1, w - 2), rowHPx);
            }
            const cleanLabel = (opt.label || optVal || '').replace(/\r?\n/g, ' ');
            if (cleanLabel) {
              ctx.fillStyle = annot.style.textColor || '#0F172A';
              ctx.globalAlpha = Math.max(0, Math.min(1, opacity));
              ctx.fillText(cleanLabel, textX, rowTopY + rowHPx / 2);
            }
          }
          ctx.restore();
        }
      } else {
        if (resolvedFillStyle) {
          ctx.fillRect(x, y, w, h);
        }
        if (resolvedStrokeStyle) {
          ctx.strokeStyle = resolvedStrokeStyle;
          ctx.lineWidth = resolvedLineWidth;
          if (hasAuthorBorder && resolvedBorderStyle === 'underline') {
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.moveTo(x, y + h - resolvedLineWidth / 2);
            ctx.lineTo(x + w, y + h - resolvedLineWidth / 2);
            ctx.stroke();
          } else {
            applyBorderDash();
            ctx.strokeRect(x, y, w, h);
            ctx.setLineDash([]);
          }
        }
        const previewText =
          annot.type === 'form-button'
            ? annot.formField?.buttonCaption || (forPrint ? '' : 'Button')
            : annot.type === 'form-dropdown'
            ? (() => {
                const rawVal = annot.text || annot.formField?.defaultValue || '';
                const matched = (annot.formField?.options || []).find(
                  (o) => (o.exportValue ?? o.label) === rawVal || o.label === rawVal
                );
                return matched ? matched.label : rawVal;
              })()
            : (() => {
                let rawVal = annot.text || annot.formField?.defaultValue || '';
                if (annot.formField?.maxLength && annot.formField.maxLength > 0) {
                  rawVal = rawVal.slice(0, annot.formField.maxLength);
                }
                if (annot.formField?.password) {
                  rawVal = rawVal.replace(/[^\n]/g, '*');
                }
                return rawVal;
              })();
        const isMultilineForm = Boolean(annot.formField?.multiline);
        if (previewText) {
          const ffFontPt = computeFormFieldFontSizePt({
            text: previewText,
            boxWidthPt: annot.width * safeBaseW,
            boxHeightPt: annot.height * safeBaseH,
            maxFontSizePt: annot.style.fontSize ?? 12,
            shrinkToFit: Boolean(annot.formField?.shrinkToFit) || annot.style.fontSize === 0,
            multiline: isMultilineForm,
            lineHeight: annot.style.lineHeight ?? 1,
          });
          drawTextLinesOnCanvas(
            ctx,
            {
              ...annot,
              text: previewText,
              runs: annot.formField?.password ? undefined : annot.runs,
            },
            x,
            y,
            w,
            h,
            2 * scale,
            scale,
            1,
            ffFontPt,
            isMultilineForm ? 1.5 * scale : Math.max(0, (h - Math.max(2, ffFontPt * scale)) / 2)
          );
        }
      }
      ctx.restore();
      continue;
    }

    if (annot.type === 'signature' || annot.type === 'image-stamp') {
      const symbolDef = annot.stampSymbolId ? getStampSymbolById(annot.stampSymbolId) : undefined;
      ctx.save();
      if (annot.style.blendMode && annot.style.blendMode !== 'Normal') {
        ctx.globalCompositeOperation = pdfBlendModeToCanvasComposite(annot.style.blendMode);
      }
      if (annot.rotation) {
        ctx.translate(x + w / 2, y + h / 2);
        ctx.rotate((annot.rotation * Math.PI) / 180);
        ctx.translate(-(x + w / 2), -(y + h / 2));
      }

      if (symbolDef && typeof Path2D !== 'undefined') {
        const symColor = annot.style.textColor || annot.style.strokeColor || '#0F172A';
        const symOp = (annot.style.textOpacity ?? opacity) * opacity;
        const side = Math.min(w, h);
        const ox = x + (w - side) / 2;
        const oy = y + (h - side) / 2;
        const pathScale = side / 24;
        ctx.translate(ox, oy);
        ctx.scale(pathScale, pathScale);
        ctx.globalAlpha = Math.max(0, Math.min(1, symOp));
        for (const sp of symbolDef.paths) {
          const p2d = new Path2D(sp.d);
          if (sp.fill) {
            ctx.fillStyle = symColor;
            ctx.fill(p2d, sp.fillRule === 'evenodd' ? 'evenodd' : 'nonzero');
          }
          if (sp.stroke) {
            ctx.strokeStyle = symColor;
            ctx.lineWidth = sp.strokeWidth ?? 2;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.stroke(p2d);
          }
        }
      } else if (annot.imageDataUrl && loadedImages.has(annot.imageDataUrl)) {
        const img = loadedImages.get(annot.imageDataUrl)!;
        ctx.globalAlpha = Math.max(0, Math.min(1, opacity));
        if (annot.appearancePdfBase64) {
          const rotNorm = ((Math.round(annot.rotation || 0) % 360) + 360) % 360;
          const swapDims = rotNorm === 90 || rotNorm === 270;
          const dw = swapDims ? h : w;
          const dh = swapDims ? w : h;
          const dx = x + (w - dw) / 2;
          const dy = y + (h - dh) / 2;
          ctx.drawImage(img, dx, dy, dw, dh);
        } else {
          const iw = Math.max(1, img.naturalWidth || img.width);
          const ih = Math.max(1, img.naturalHeight || img.height);
          const ratio = Math.min(w / iw, h / ih);
          const dw = iw * ratio;
          const dh = ih * ratio;
          const dx = x + (w - dw) / 2;
          const dy = y + (h - dh) / 2;
          ctx.drawImage(img, dx, dy, dw, dh);
        }
      } else if (!annot.appearancePdfBase64) {
        const bCol = annot.style.strokeColor;
        const fCol = annot.style.fillColor;
        const tCol = annot.style.textColor || annot.style.strokeColor || '#DC2626';
        const borderRgba = stampColorToRgba(bCol, annot.style.borderOpacity ?? 1, '#DC2626');
        const fillRgba = stampColorToRgba(fCol, annot.style.fillOpacity ?? 1, 'transparent');
        const textRgba = stampColorToRgba(tCol, annot.style.textOpacity ?? 1, '#DC2626');
        if (fCol && fCol !== 'transparent') {
          ctx.fillStyle = fillRgba;
          ctx.fillRect(x, y, w, h);
        }
        if (bCol && bCol !== 'transparent' && (annot.style.strokeWidth ?? 2) > 0) {
          ctx.strokeStyle = borderRgba;
          ctx.lineWidth = Math.max(0.75, (annot.style.strokeWidth ?? 2) * scale);
          ctx.strokeRect(x, y, w, h);
        }
        const label = (annot.text || 'STAMP').toUpperCase();
        const fs = Math.max(3.5, (annot.style.fontSize || 12) * scale);
        ctx.fillStyle = textRgba;
        (ctx as CanvasRenderingContext2D & { fontKerning?: string }).fontKerning = 'none';
        ctx.font = `bold ${fs}px Helvetica, Arial, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, x + w / 2, y + h / 2, Math.max(4, w - 4));
      }
      ctx.restore();
    }
  }
}
