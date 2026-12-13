import * as pdfjsLib from 'pdfjs-dist';
import type { PDFPageProxy } from 'pdfjs-dist';
import type {
  AnnotationStyle,
  OcrResultBlock,
  PdfAnnotation,
  VectorLineSnapTarget,
} from '../types/pdf';
import {
  deduplicateVectorLineSnapTargets,
  extractPageSnapTargets,
  isLineEquivalentTextItem,
  segmentPdfTextItem,
} from './snapEngine';
import { isFormFieldType, toExcelSafeMappingName } from './styleCapabilities';

export interface FormRecognitionOptions {
  detectTextFields: boolean;
  detectCheckboxesAndRadios: boolean;
  detectTableCells: boolean;
  borderlessOversizePct?: number;
}

export const DEFAULT_FORM_RECOGNITION_OPTIONS: FormRecognitionOptions = {
  detectTextFields: true,
  detectCheckboxesAndRadios: true,
  detectTableCells: true,
  borderlessOversizePct: 20,
};

export type FormRecognitionPageScope = 'current' | 'all' | 'following' | 'custom';

export interface FormRecognitionRequest {
  pageScope?: FormRecognitionPageScope;
  customRange?: string;
  options?: Partial<FormRecognitionOptions>;
}

export interface FormRecognitionToolStyles {
  textFieldStyle: AnnotationStyle;
  checkboxStyle: AnnotationStyle;
  radioStyle: AnnotationStyle;
}

export interface RecognizeFormFieldsParams {
  page: PDFPageProxy;
  pageNumber: number;
  existingPageAnnotations: PdfAnnotation[];
  /** Shared case-insensitive set of already-used field names across the document (mutated in place as names are allocated). */
  usedFieldNames?: Set<string>;
  /** Shared case-insensitive set of already-used mapping names across the document (mutated in place). */
  usedMappingNames?: Set<string>;
  ocrBlocks?: OcrResultBlock[];
  rasterLines?: VectorLineSnapTarget[];
  toolStyles: FormRecognitionToolStyles;
  options?: Partial<FormRecognitionOptions>;
}

interface RectPt {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface PrintedToken {
  text: string;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  baselineY: number;
  fontSize: number;
  isUnderscoreRun: boolean;
}

interface PrintedLabel {
  text: string;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  baselineY: number;
  fontSize: number;
}

interface MarkCandidate {
  kind: 'checkbox' | 'radio';
  sourceShape: 'square' | 'circle';
  sourceOrigin: 'vector' | 'inline';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  cx: number;
  cy: number;
  w: number;
  h: number;
  label?: string;
  labelSide?: 'right' | 'left';
  labelBox?: PrintedLabel;
}

let _proportionalMeasureCtx: CanvasRenderingContext2D | null | undefined;
const _proportionalWidthCache = new Map<string, number>();

function getFallbackProportionalCharWeight(ch: string): number {
  if (ch === ' ') return 0.28;
  if (/[ilI1|!.,;:'`[\]()]/.test(ch)) return 0.3;
  if (/[fjrt]/.test(ch)) return 0.38;
  if (/[MW@#%&]/.test(ch)) return 0.88;
  if (/[A-Z0-9☐□▢◻⬜○◯⚪]/.test(ch)) return 0.72;
  if (/[mw]/.test(ch)) return 0.78;
  return 0.54;
}

function measureProportionalTextWidth(text: string): number {
  if (!text) return 0;
  const cached = _proportionalWidthCache.get(text);
  if (cached !== undefined) return cached;

  if (_proportionalMeasureCtx === undefined) {
    try {
      if (typeof document !== 'undefined') {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.font = '16px Helvetica, Arial, sans-serif';
        }
        _proportionalMeasureCtx = ctx;
      } else {
        _proportionalMeasureCtx = null;
      }
    } catch {
      _proportionalMeasureCtx = null;
    }
  }

  let width = 0;
  if (_proportionalMeasureCtx) {
    width = _proportionalMeasureCtx.measureText(text).width;
  }
  if (!Number.isFinite(width) || width <= 0) {
    for (let i = 0; i < text.length; i++) {
      width += getFallbackProportionalCharWeight(text[i]) * 16;
    }
  }

  if (_proportionalWidthCache.size > 4000) {
    _proportionalWidthCache.clear();
  }
  _proportionalWidthCache.set(text, width);
  return width;
}

interface TableCellCandidate {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  w: number;
  h: number;
  tokensInside: PrintedToken[];
}

const CHECKBOX_GLYPH_RE = /[☐□▢◻⬜]/;
const RADIO_GLYPH_RE = /[○◯⚪]/;
const INLINE_BRACKET_CHECK_RE = /\[\s{0,3}\]/g;
const INLINE_PAREN_RADIO_RE = /\(\s{1,3}\)/g;

const RADIO_PAIR_SETS: Array<[RegExp, RegExp]> = [
  [/^yes$/i, /^no$/i],
  [/^true$/i, /^false$/i],
  [/^male$/i, /^female$/i],
  [/^m$/i, /^f$/i],
  [/^agree$/i, /^disagree$/i],
  [/^approve(?:d)?$/i, /^deny|denied|reject(?:ed)?$/i],
  [/^pass$/i, /^fail$/i],
];

function applyMatrix(m: number[], x: number, y: number): { x: number; y: number } {
  return {
    x: m[0] * x + m[2] * y + m[4],
    y: m[1] * x + m[3] * y + m[5],
  };
}

function rectArea(r: RectPt): number {
  return Math.max(0, r.x2 - r.x1) * Math.max(0, r.y2 - r.y1);
}

function rectIntersectionArea(a: RectPt, b: RectPt): number {
  const ix1 = Math.max(a.x1, b.x1);
  const iy1 = Math.max(a.y1, b.y1);
  const ix2 = Math.min(a.x2, b.x2);
  const iy2 = Math.min(a.y2, b.y2);
  if (ix2 <= ix1 || iy2 <= iy1) return 0;
  return (ix2 - ix1) * (iy2 - iy1);
}

function rectsCollide(a: RectPt, b: RectPt, minOverlapRatio = 0.25): boolean {
  const inter = rectIntersectionArea(a, b);
  if (inter <= 0) return false;
  const minArea = Math.min(rectArea(a), rectArea(b));
  if (minArea <= 0) return false;
  if (inter / minArea >= minOverlapRatio) return true;
  const acx = (a.x1 + a.x2) * 0.5;
  const acy = (a.y1 + a.y2) * 0.5;
  const bcx = (b.x1 + b.x2) * 0.5;
  const bcy = (b.y1 + b.y2) * 0.5;
  const aCenterInB = acx >= b.x1 && acx <= b.x2 && acy >= b.y1 && acy <= b.y2;
  const bCenterInA = bcx >= a.x1 && bcx <= a.x2 && bcy >= a.y1 && bcy <= a.y2;
  return aCenterInB || bCenterInA;
}

function cleanLabelToBaseName(raw: string | undefined): string {
  if (!raw) return '';
  let s = raw
    .replace(/[☐□▢◻⬜○◯⚪]/g, ' ')
    .replace(/\[\s*\]/g, ' ')
    .replace(/\(\s*\)/g, ' ')
    .replace(/[_•·▪■□●○*]+/g, ' ')
    .replace(/^\s*\d{1,2}[.)]\s*/, '')
    .replace(/[:;,\-–—]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length > 42) {
    s = s.slice(0, 42).trim();
  }
  return s;
}

function toFriendlyFieldName(rawLabel: string | undefined, fallback: string): string {
  const cleaned = cleanLabelToBaseName(rawLabel);
  if (!cleaned) return fallback;
  const compact = cleaned
    .replace(/[^A-Za-z0-9\s_-]/g, '')
    .trim()
    .replace(/\s+/g, '_');
  return compact || fallback;
}

function allocateUniqueName(
  rawLabel: string | undefined,
  fallbackPrefix: string,
  usedFieldNames: Set<string>,
  usedMappingNames: Set<string>
): { fieldName: string; mappingName: string } {
  const base = toFriendlyFieldName(rawLabel, fallbackPrefix);
  let candidate = base;
  let suffix = 2;
  while (usedFieldNames.has(candidate.toLowerCase())) {
    candidate = `${base}_${suffix}`;
    suffix += 1;
  }
  usedFieldNames.add(candidate.toLowerCase());

  const baseMapping = toExcelSafeMappingName(candidate) || toExcelSafeMappingName(fallbackPrefix) || 'Field';
  let mappingCandidate = baseMapping;
  let mapSuffix = 2;
  while (usedMappingNames.has(mappingCandidate.toLowerCase())) {
    mappingCandidate = `${baseMapping}_${mapSuffix}`;
    mapSuffix += 1;
  }
  usedMappingNames.add(mappingCandidate.toLowerCase());

  return { fieldName: candidate, mappingName: mappingCandidate };
}

/**
 * Extract small closed Bezier-curve circles (7–24 pt) from a PDF page's operator list
 * for vector radio button detection.
 */
async function extractSmallVectorCircles(
  page: PDFPageProxy,
  vpTransform: number[],
  pageW: number,
  pageH: number
): Promise<RectPt[]> {
  const circles: RectPt[] = [];
  try {
    const opList = await page.getOperatorList();
    const { OPS } = pdfjsLib;
    const ctmStack: number[][] = [];
    let ctm: number[] = [1, 0, 0, 1, 0, 0];

    interface PendingCurveLoop {
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
      curveCount: number;
      lineCount: number;
      startX: number;
      startY: number;
      endX: number;
      endY: number;
      closed: boolean;
    }

    const maybeRecordLoop = (loop: PendingCurveLoop | null) => {
      if (!loop) return;
      if (loop.curveCount < 2 || loop.curveCount > 12) return;
      if (loop.lineCount > 2) return;
      const distClose = Math.hypot(loop.endX - loop.startX, loop.endY - loop.startY);
      if (!loop.closed && distClose > 2.5) return;
      const w = loop.maxX - loop.minX;
      const h = loop.maxY - loop.minY;
      if (w < 6.5 || w > 24.5 || h < 6.5 || h > 24.5) return;
      const ratio = w / h;
      if (ratio < 0.72 || ratio > 1.38) return;
      if (loop.minX < 1 || loop.maxX > pageW - 1 || loop.minY < 1 || loop.maxY > pageH - 1) return;
      circles.push({ x1: loop.minX, y1: loop.minY, x2: loop.maxX, y2: loop.maxY });
    };

    const addPt = (loop: PendingCurveLoop, p: { x: number; y: number }) => {
      if (p.x < loop.minX) loop.minX = p.x;
      if (p.x > loop.maxX) loop.maxX = p.x;
      if (p.y < loop.minY) loop.minY = p.y;
      if (p.y > loop.maxY) loop.maxY = p.y;
    };

    let activeLoop: PendingCurveLoop | null = null;
    let pendingLoops: PendingCurveLoop[] = [];
    let curX = 0;
    let curY = 0;

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];

      if (fn === OPS.save) {
        ctmStack.push([...ctm]);
      } else if (fn === OPS.restore) {
        ctm = ctmStack.pop() || [1, 0, 0, 1, 0, 0];
      } else if (fn === OPS.paintFormXObjectBegin) {
        ctmStack.push([...ctm]);
        if (Array.isArray(args) && Array.isArray(args[0]) && args[0].length >= 6) {
          ctm = pdfjsLib.Util.transform(ctm, args[0] as number[]);
        }
      } else if (fn === OPS.paintFormXObjectEnd) {
        ctm = ctmStack.pop() || [1, 0, 0, 1, 0, 0];
      } else if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
        ctm = pdfjsLib.Util.transform(ctm, args as number[]);
      } else if (fn === OPS.constructPath && Array.isArray(args) && args.length >= 2) {
        const paintOp = Number(args[0]);
        const isPainted =
          paintOp === OPS.stroke ||
          paintOp === OPS.closeStroke ||
          paintOp === OPS.fill ||
          paintOp === OPS.eoFill ||
          paintOp === OPS.fillStroke ||
          paintOp === OPS.eoFillStroke ||
          paintOp === OPS.closeFillStroke ||
          paintOp === OPS.closeEOFillStroke;
        if (!isPainted) continue;

        const rawData = Array.isArray(args[1]) ? args[1][0] : args[1];
        if (!rawData || typeof rawData.length !== 'number') continue;

        const combined = pdfjsLib.Util.transform(vpTransform, ctm);
        let loop: PendingCurveLoop | null = null;
        let idx = 0;
        while (idx < rawData.length) {
          const subOp = rawData[idx++];
          if (subOp === 0) {
            if (loop) maybeRecordLoop(loop);
            const p = applyMatrix(combined, rawData[idx++], rawData[idx++]);
            loop = {
              minX: p.x,
              minY: p.y,
              maxX: p.x,
              maxY: p.y,
              curveCount: 0,
              lineCount: 0,
              startX: p.x,
              startY: p.y,
              endX: p.x,
              endY: p.y,
              closed: false,
            };
          } else if (subOp === 1) {
            const p = applyMatrix(combined, rawData[idx++], rawData[idx++]);
            if (loop) {
              addPt(loop, p);
              loop.endX = p.x;
              loop.endY = p.y;
              loop.lineCount += 1;
            }
          } else if (subOp === 2) {
            const c1 = applyMatrix(combined, rawData[idx++], rawData[idx++]);
            const c2 = applyMatrix(combined, rawData[idx++], rawData[idx++]);
            const p = applyMatrix(combined, rawData[idx++], rawData[idx++]);
            if (loop) {
              // Bezier hull bounds (weighted toward endpoints for circle tightness)
              addPt(loop, p);
              addPt(loop, { x: (loop.endX + c1.x + c2.x + p.x) * 0.25, y: (loop.endY + c1.y + c2.y + p.y) * 0.25 });
              loop.endX = p.x;
              loop.endY = p.y;
              loop.curveCount += 1;
            }
          } else if (subOp === 3) {
            const c1 = applyMatrix(combined, rawData[idx++], rawData[idx++]);
            const p = applyMatrix(combined, rawData[idx++], rawData[idx++]);
            if (loop) {
              addPt(loop, p);
              addPt(loop, { x: (loop.endX + 2 * c1.x + p.x) * 0.25, y: (loop.endY + 2 * c1.y + p.y) * 0.25 });
              loop.endX = p.x;
              loop.endY = p.y;
              loop.curveCount += 1;
            }
          } else if (subOp === 4) {
            if (loop) {
              loop.closed = true;
              loop.endX = loop.startX;
              loop.endY = loop.startY;
            }
          } else {
            break;
          }
        }
        if (loop) maybeRecordLoop(loop);
      } else if (fn === OPS.moveTo && Array.isArray(args) && args.length >= 2) {
        const combined = pdfjsLib.Util.transform(vpTransform, ctm);
        const p = applyMatrix(combined, args[0], args[1]);
        curX = p.x;
        curY = p.y;
        activeLoop = {
          minX: p.x,
          minY: p.y,
          maxX: p.x,
          maxY: p.y,
          curveCount: 0,
          lineCount: 0,
          startX: p.x,
          startY: p.y,
          endX: p.x,
          endY: p.y,
          closed: false,
        };
        pendingLoops.push(activeLoop);
      } else if (fn === OPS.lineTo && Array.isArray(args) && args.length >= 2) {
        const combined = pdfjsLib.Util.transform(vpTransform, ctm);
        const p = applyMatrix(combined, args[0], args[1]);
        if (activeLoop) {
          addPt(activeLoop, p);
          activeLoop.endX = p.x;
          activeLoop.endY = p.y;
          activeLoop.lineCount += 1;
        }
        curX = p.x;
        curY = p.y;
      } else if (fn === OPS.curveTo && Array.isArray(args) && args.length >= 6) {
        const combined = pdfjsLib.Util.transform(vpTransform, ctm);
        const c1 = applyMatrix(combined, args[0], args[1]);
        const c2 = applyMatrix(combined, args[2], args[3]);
        const p = applyMatrix(combined, args[4], args[5]);
        if (activeLoop) {
          addPt(activeLoop, p);
          addPt(activeLoop, { x: (curX + c1.x + c2.x + p.x) * 0.25, y: (curY + c1.y + c2.y + p.y) * 0.25 });
          activeLoop.endX = p.x;
          activeLoop.endY = p.y;
          activeLoop.curveCount += 1;
        }
        curX = p.x;
        curY = p.y;
      } else if (
        (fn === OPS.curveTo2 || fn === OPS.curveTo3) &&
        Array.isArray(args) &&
        args.length >= 4
      ) {
        const combined = pdfjsLib.Util.transform(vpTransform, ctm);
        const c = applyMatrix(combined, args[0], args[1]);
        const p = applyMatrix(combined, args[2], args[3]);
        if (activeLoop) {
          addPt(activeLoop, p);
          addPt(activeLoop, { x: (curX + 2 * c.x + p.x) * 0.25, y: (curY + 2 * c.y + p.y) * 0.25 });
          activeLoop.endX = p.x;
          activeLoop.endY = p.y;
          activeLoop.curveCount += 1;
        }
        curX = p.x;
        curY = p.y;
      } else if (fn === OPS.closePath) {
        if (activeLoop) {
          activeLoop.closed = true;
          activeLoop.endX = activeLoop.startX;
          activeLoop.endY = activeLoop.startY;
        }
      } else if (fn === OPS.endPath) {
        pendingLoops = [];
        activeLoop = null;
      } else if (
        fn === OPS.stroke ||
        fn === OPS.closeStroke ||
        fn === OPS.fill ||
        fn === OPS.eoFill ||
        fn === OPS.fillStroke ||
        fn === OPS.eoFillStroke ||
        fn === OPS.closeFillStroke ||
        fn === OPS.closeEOFillStroke
      ) {
        for (const l of pendingLoops) maybeRecordLoop(l);
        pendingLoops = [];
        activeLoop = null;
      }
    }
  } catch {
    // Graceful fallback if operator stream cannot be inspected
  }

  // Deduplicate concentric or double-stroked circles (e.g. outer ring + inner ring)
  const deduped: RectPt[] = [];
  for (const c of circles) {
    const cx = (c.x1 + c.x2) * 0.5;
    const cy = (c.y1 + c.y2) * 0.5;
    const existingIdx = deduped.findIndex((d) => {
      const dcx = (d.x1 + d.x2) * 0.5;
      const dcy = (d.y1 + d.y2) * 0.5;
      return Math.hypot(cx - dcx, cy - dcy) <= 4;
    });
    if (existingIdx === -1) {
      deduped.push(c);
    } else {
      // Keep the outer (larger) circle bounds
      const prev = deduped[existingIdx];
      if (rectArea(c) > rectArea(prev)) {
        deduped[existingIdx] = c;
      }
    }
  }
  return deduped;
}

/**
 * Extract printed tokens (native PDF text segmented via snapEngine.ts + OCR fallback)
 * and inline Unicode / bracket checkbox & radio marks.
 */
async function extractPrintedTokensAndInlineMarks(
  page: PDFPageProxy,
  vpTransform: number[],
  pageW: number,
  pageH: number,
  ocrBlocks?: OcrResultBlock[]
): Promise<{
  tokens: PrintedToken[];
  inlineMarks: MarkCandidate[];
  inlineUnderlineSegments: VectorLineSnapTarget[];
}> {
  const tokens: PrintedToken[] = [];
  const inlineMarks: MarkCandidate[] = [];
  const inlineUnderlineSegments: VectorLineSnapTarget[] = [];

  try {
    const textContent = await page.getTextContent();
    for (const item of textContent.items) {
      if (!('str' in item) || !item.str || !item.str.trim()) continue;
      const tx = pdfjsLib.Util.transform(vpTransform, item.transform);
      const fontSize = Math.hypot(tx[2], tx[3]);
      if (!Number.isFinite(fontSize) || fontSize < 3 || fontSize > 160) continue;
      const x = tx[4];
      const baselineY = tx[5];
      if (!Number.isFinite(x) || !Number.isFinite(baselineY)) continue;
      if (x < -10 || x > pageW + 10 || baselineY < -10 || baselineY > pageH + 10) continue;

      const xScale = Math.hypot(item.transform[0], item.transform[1]);
      const ratio = xScale > 0 ? Math.hypot(tx[0], tx[1]) / xScale : 1;
      const rawW =
        typeof item.width === 'number' && Number.isFinite(item.width) && item.width > 0
          ? item.width * (Number.isFinite(ratio) && ratio > 0 ? ratio : 1)
          : Math.max(fontSize * 0.5, item.str.length * fontSize * 0.5);

      const yMin = baselineY - fontSize * 0.85;
      const yMax = baselineY + fontSize * 0.22;

      // Scan for inline Unicode checkbox/radio glyphs or bracket patterns like "[ ]" / "( )"
      const fullStr = item.str;
      let cachedTotalW: number | null = null;
      const measureInlineGlyphSpan = (
        startIdx: number,
        matchStr: string
      ): { mx1: number; actualGlyphW: number } => {
        if (cachedTotalW === null) {
          cachedTotalW = measureProportionalTextWidth(fullStr);
        }
        if (cachedTotalW > 0 && fullStr.length > 0) {
          const prefixW =
            startIdx > 0 ? measureProportionalTextWidth(fullStr.slice(0, startIdx)) : 0;
          const glyphW = measureProportionalTextWidth(matchStr);
          const mx1 = x + (prefixW / cachedTotalW) * rawW;
          const actualGlyphW = Math.max(2, (glyphW / cachedTotalW) * rawW);
          return { mx1, actualGlyphW };
        }
        const fallbackCharW = fullStr.length > 0 ? rawW / fullStr.length : fontSize * 0.55;
        return {
          mx1: x + startIdx * fallbackCharW,
          actualGlyphW: Math.max(2, matchStr.length * fallbackCharW),
        };
      };

      for (let ci = 0; ci < fullStr.length; ci++) {
        const ch = fullStr[ci];
        const isBoxGlyph = CHECKBOX_GLYPH_RE.test(ch);
        const isRadioGlyph = RADIO_GLYPH_RE.test(ch);
        if (isBoxGlyph || isRadioGlyph) {
          const { mx1, actualGlyphW } = measureInlineGlyphSpan(ci, ch);
          const centerX = mx1 + actualGlyphW * 0.5;
          const mw = Math.max(8, Math.min(20, Math.max(actualGlyphW, fontSize * 0.85)));
          const mh = mw;
          const bx1 = centerX - mw * 0.5;
          const my2 = baselineY + fontSize * 0.08;
          const my1 = my2 - mh;
          inlineMarks.push({
            kind: isRadioGlyph ? 'radio' : 'checkbox',
            sourceShape: isRadioGlyph ? 'circle' : 'square',
            sourceOrigin: 'inline',
            x1: bx1,
            y1: my1,
            x2: bx1 + mw,
            y2: my2,
            cx: centerX,
            cy: my1 + mh * 0.5,
            w: mw,
            h: mh,
          });
        }
      }

      const scanInlinePattern = (
        re: RegExp,
        kind: 'checkbox' | 'radio',
        sourceShape: 'square' | 'circle'
      ) => {
        re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(fullStr)) !== null) {
          const { mx1, actualGlyphW } = measureInlineGlyphSpan(m.index, m[0]);
          const centerX = mx1 + actualGlyphW * 0.5;
          const mw = Math.max(8, Math.min(20, actualGlyphW));
          const mh = Math.max(8, Math.min(20, fontSize * 0.92));
          const bx1 = centerX - mw * 0.5;
          const my2 = baselineY + fontSize * 0.1;
          const my1 = my2 - mh;
          inlineMarks.push({
            kind,
            sourceShape,
            sourceOrigin: 'inline',
            x1: bx1,
            y1: my1,
            x2: bx1 + mw,
            y2: my2,
            cx: centerX,
            cy: my1 + mh * 0.5,
            w: mw,
            h: mh,
          });
        }
      };
      scanInlinePattern(INLINE_BRACKET_CHECK_RE, 'checkbox', 'square');
      scanInlinePattern(INLINE_PAREN_RADIO_RE, 'radio', 'circle');

      // Segment mixed runs (e.g. "Date: _________") using snapEngine's segmentPdfTextItem
      const pieces = segmentPdfTextItem(fullStr, x, x + rawW);
      for (const piece of pieces) {
        const trimmed = piece.text.trim();
        if (!trimmed) continue;
        const txMin = Math.min(piece.xMin, piece.xMax);
        const txMax = Math.max(piece.xMin, piece.xMax);
        const isUnderscore =
          piece.classification === 'line-equivalent' || isLineEquivalentTextItem(trimmed);
        if (isUnderscore && txMax - txMin >= 18) {
          inlineUnderlineSegments.push({
            orientation: 'h',
            posPt: baselineY + fontSize * 0.12,
            startPt: txMin,
            endPt: txMax,
            source: 'text-grid',
            origin: 'line-equiv-text',
            baselineYPt: baselineY,
            fontSizePt: fontSize,
            thicknessPt: 1,
          });
        }
        tokens.push({
          text: trimmed,
          xMin: txMin,
          xMax: txMax,
          yMin,
          yMax,
          baselineY,
          fontSize,
          isUnderscoreRun: isUnderscore,
        });
      }
    }
  } catch {
    // Graceful fallback if getTextContent fails
  }

  // Merge OCR blocks for scanned pages (skip OCR tokens that overlap native text)
  if (ocrBlocks && ocrBlocks.length > 0) {
    for (const blk of ocrBlocks) {
      const trimmed = (blk.text || '').trim();
      if (!trimmed) continue;
      const bx1 = blk.x * pageW;
      const by1 = blk.y * pageH;
      const bx2 = (blk.x + blk.width) * pageW;
      const by2 = (blk.y + blk.height) * pageH;
      const bh = Math.max(6, by2 - by1);
      const rect: RectPt = { x1: bx1, y1: by1, x2: bx2, y2: by2 };

      const overlapsNative = tokens.some((t) =>
        rectsCollide(rect, { x1: t.xMin, y1: t.yMin, x2: t.xMax, y2: t.yMax }, 0.35)
      );
      if (overlapsNative) continue;

      const isUnderscore = isLineEquivalentTextItem(trimmed);
      const baselineY = by2 - bh * 0.16;
      const fontSize = Math.max(7, Math.min(28, bh * 0.88));
      tokens.push({
        text: trimmed,
        xMin: bx1,
        xMax: bx2,
        yMin: by1,
        yMax: by2,
        baselineY,
        fontSize,
        isUnderscoreRun: isUnderscore,
      });

      if (isUnderscore && bx2 - bx1 >= 24) {
        inlineUnderlineSegments.push({
          orientation: 'h',
          posPt: by2,
          startPt: bx1,
          endPt: bx2,
          source: 'text-grid',
          origin: 'line-equiv-text',
          baselineYPt: baselineY,
          fontSizePt: fontSize,
          thicknessPt: 1,
        });
      }
    }
  }

  return { tokens, inlineMarks, inlineUnderlineSegments };
}

/**
 * Group adjacent non-underscore text tokens on the same baseline into clean label phrases.
 */
function buildPrintedLabels(tokens: PrintedToken[]): PrintedLabel[] {
  const usable = tokens
    .filter((t) => !t.isUnderscoreRun && cleanLabelToBaseName(t.text).length > 0)
    .sort((a, b) => a.baselineY - b.baselineY || a.xMin - b.xMin);

  const labels: PrintedLabel[] = [];
  for (const tok of usable) {
    // Strip embedded glyph-only tokens
    const textWithoutMarks = tok.text
      .replace(/[☐□▢◻⬜○◯⚪]/g, ' ')
      .replace(/\[\s*\]/g, ' ')
      .replace(/\(\s*\)/g, ' ')
      .trim();
    if (!textWithoutMarks) continue;

    // Check if we can merge with the last label on the same baseline
    const prev = labels[labels.length - 1];
    if (
      prev &&
      Math.abs(prev.baselineY - tok.baselineY) <= Math.max(3, Math.min(prev.fontSize, tok.fontSize) * 0.45) &&
      tok.xMin >= prev.xMax - 2 &&
      tok.xMin - prev.xMax <= Math.max(8, Math.max(prev.fontSize, tok.fontSize) * 0.95) &&
      !prev.text.endsWith(':') &&
      prev.text.length + textWithoutMarks.length <= 54
    ) {
      prev.text = `${prev.text} ${textWithoutMarks}`.replace(/\s+/g, ' ').trim();
      prev.xMax = Math.max(prev.xMax, tok.xMax);
      prev.yMin = Math.min(prev.yMin, tok.yMin);
      prev.yMax = Math.max(prev.yMax, tok.yMax);
      prev.fontSize = (prev.fontSize + tok.fontSize) * 0.5;
    } else {
      labels.push({
        text: textWithoutMarks,
        xMin: tok.xMin,
        xMax: tok.xMax,
        yMin: tok.yMin,
        yMax: tok.yMax,
        baselineY: tok.baselineY,
        fontSize: tok.fontSize,
      });
    }
  }
  return labels;
}

/**
 * Extract atomic enclosed rectangles formed by axis-aligned horizontal and vertical vector/raster lines.
 * Used both for small vector checkboxes (7–24 pt) and table cells / boxed form regions.
 */
function extractAtomicEnclosedRects(
  hLines: VectorLineSnapTarget[],
  vLines: VectorLineSnapTarget[],
  pageW: number,
  pageH: number
): RectPt[] {
  const tol = 3.2;
  // Filter to reasonable line counts (skip extreme CAD hatching if any)
  if (hLines.length < 2 || vLines.length < 2) return [];
  const sortedH = [...hLines].sort((a, b) => a.posPt - b.posPt || a.startPt - b.startPt);
  const sortedV = [...vLines].sort((a, b) => a.posPt - b.posPt || a.startPt - b.startPt);

  // Cluster unique Y coordinates from horizontal lines and X coordinates from vertical lines
  const clusterCoords = (vals: number[], eps: number): number[] => {
    const out: number[] = [];
    for (const v of vals) {
      if (out.length === 0 || Math.abs(v - out[out.length - 1]) > eps) {
        out.push(v);
      }
    }
    return out;
  };

  const hasHSegment = (y: number, x1: number, x2: number): boolean => {
    for (const h of sortedH) {
      if (h.posPt < y - tol) continue;
      if (h.posPt > y + tol) break;
      if (h.startPt <= x1 + tol && h.endPt >= x2 - tol) return true;
    }
    return false;
  };

  const hasVSegment = (x: number, y1: number, y2: number): boolean => {
    for (const v of sortedV) {
      if (v.posPt < x - tol) continue;
      if (v.posPt > x + tol) break;
      if (v.startPt <= y1 + tol && v.endPt >= y2 - tol) return true;
    }
    return false;
  };

  const rects: RectPt[] = [];

  // Guard complexity on ultra-dense pages
  const hLimit = sortedH.slice(0, 600);
  const vLimit = sortedV.slice(0, 600);

  // For each horizontal line as potential top edge, find vertical edges intersecting it
  const xsAll = clusterCoords(
    vLimit.map((v) => v.posPt).sort((a, b) => a - b),
    2.0
  );
  const ysAll = clusterCoords(
    hLimit.map((h) => h.posPt).sort((a, b) => a - b),
    2.0
  );

  // Fast grid-based atomic cell discovery:
  // For each (yTopIdx, xLeftIdx), find the nearest xRight that has a vertical line going down from yTop
  // and nearest yBot that closes the rectangle with no interior divider.
  for (let yi = 0; yi < ysAll.length; yi++) {
    const y1 = ysAll[yi];
    // Collect X coordinates where a vertical line crosses/starts near y1
    const activeXs: number[] = [];
    for (const x of xsAll) {
      if (
        vLimit.some(
          (v) => Math.abs(v.posPt - x) <= tol && v.startPt <= y1 + tol && v.endPt >= y1 + 5
        )
      ) {
        activeXs.push(x);
      }
    }
    if (activeXs.length < 2) continue;

    for (let xi = 0; xi < activeXs.length - 1; xi++) {
      const x1 = activeXs[xi];
      // Find the nearest x2 > x1 connected along y1 by a horizontal segment
      let x2: number | null = null;
      for (let xj = xi + 1; xj < activeXs.length; xj++) {
        const candX2 = activeXs[xj];
        if (candX2 - x1 < 6.5) continue;
        if (hasHSegment(y1, x1, candX2)) {
          x2 = candX2;
          break;
        }
      }
      if (x2 === null) continue;

      // Find the nearest y2 > y1 where both vertical edges exist down to y2 and a horizontal line connects x1..x2
      for (let yj = yi + 1; yj < ysAll.length; yj++) {
        const y2 = ysAll[yj];
        if (y2 - y1 < 6.5) continue;
        if (!hasVSegment(x1, y1, y2) || !hasVSegment(x2, y1, y2)) {
          // If left or right vertical stops before y2, we can't go further down for this (x1, x2)
          if (
            !vLimit.some((v) => Math.abs(v.posPt - x1) <= tol && v.startPt <= y1 + tol && v.endPt >= y2 - tol) ||
            !vLimit.some((v) => Math.abs(v.posPt - x2) <= tol && v.startPt <= y1 + tol && v.endPt >= y2 - tol)
          ) {
            break;
          }
          continue;
        }
        if (hasHSegment(y2, x1, x2)) {
          // Reject giant page frames
          const w = x2 - x1;
          const h = y2 - y1;
          if (!(w > pageW * 0.94 && h > pageH * 0.9)) {
            rects.push({ x1, y1, x2, y2 });
          }
          break; // Atomic minimal cell found
        }
      }
    }
  }

  return rects;
}

function isRadioPairLabels(a?: string, b?: string): boolean {
  if (!a || !b) return false;
  const ca = cleanLabelToBaseName(a);
  const cb = cleanLabelToBaseName(b);
  if (!ca || !cb) return false;
  return RADIO_PAIR_SETS.some(
    ([r1, r2]) => (r1.test(ca) && r2.test(cb)) || (r1.test(cb) && r2.test(ca))
  );
}

function computeMedianFontSize(labels: PrintedLabel[], fallbackPt: number): number {
  if (labels.length === 0) return fallbackPt;
  const sizes = labels
    .map((l) => l.fontSize)
    .filter((s) => Number.isFinite(s) && s >= 6 && s <= 24)
    .sort((a, b) => a - b);
  if (sizes.length === 0) return fallbackPt;
  return sizes[Math.floor(sizes.length / 2)];
}

/**
 * Find the nearest printed label for a checkbox or radio mark (prefer right, fallback left).
 */
function findNearestMarkLabel(
  mark: { x1: number; y1: number; x2: number; y2: number; cy: number; h: number },
  labels: PrintedLabel[]
): { label: PrintedLabel; side: 'right' | 'left' } | null {
  let bestRight: { label: PrintedLabel; dist: number } | null = null;
  let bestLeft: { label: PrintedLabel; dist: number } | null = null;

  for (const lbl of labels) {
    const lblMidY = (lbl.yMin + lbl.yMax) * 0.5;
    if (Math.abs(lblMidY - mark.cy) > Math.max(9, mark.h * 0.85, lbl.fontSize * 0.9)) continue;

    // Right of mark
    if (lbl.xMin >= mark.x2 - 3 && lbl.xMin - mark.x2 <= 32) {
      const dist = Math.max(0, lbl.xMin - mark.x2);
      if (!bestRight || dist < bestRight.dist) {
        bestRight = { label: lbl, dist };
      }
    }
    // Left of mark
    if (lbl.xMax <= mark.x1 + 3 && mark.x1 - lbl.xMax <= 24) {
      const dist = Math.max(0, mark.x1 - lbl.xMax);
      if (!bestLeft || dist < bestLeft.dist) {
        bestLeft = { label: lbl, dist };
      }
    }
  }

  if (bestRight) return { label: bestRight.label, side: 'right' };
  if (bestLeft) return { label: bestLeft.label, side: 'left' };
  return null;
}

/**
 * Re-center deduplicated checkbox/radio marks (both inline glyph and vector) against actual
 * rendered canvas ink pixels so slightly offset marks align tightly on the printed symbol.
 * Skips rendering if there are no marks or if canvas is unavailable.
 */
async function recenterMarksWithCanvasInk(
  page: PDFPageProxy,
  vp: { width: number; height: number },
  marks: MarkCandidate[]
): Promise<void> {
  if (marks.length === 0) return;
  if (typeof document === 'undefined' || vp.width <= 0 || vp.height <= 0) return;

  const scale = 2;
  const renderVp = page.getViewport({ scale });
  const canvasW = Math.max(1, Math.ceil(renderVp.width));
  const canvasH = Math.max(1, Math.ceil(renderVp.height));

  let canvas: HTMLCanvasElement | null = null;
  try {
    canvas = document.createElement('canvas');
    canvas.width = canvasW;
    canvas.height = canvasH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvasW, canvasH);
    await page.render({
      canvas,
      canvasContext: ctx,
      viewport: renderVp,
    }).promise;

    const padXPt = 6;
    const padYPt = 4;

    for (const mark of marks) {
      const winX1 = Math.max(0, Math.floor((mark.x1 - padXPt) * scale));
      const winY1 = Math.max(0, Math.floor((mark.y1 - padYPt) * scale));
      const winX2 = Math.min(canvasW, Math.ceil((mark.x2 + padXPt) * scale));
      const winY2 = Math.min(canvasH, Math.ceil((mark.y2 + padYPt) * scale));
      const winW = winX2 - winX1;
      const winH = winY2 - winY1;
      if (winW < 6 || winH < 6) continue;

      const img = ctx.getImageData(winX1, winY1, winW, winH).data;
      const mask = new Uint8Array(winW * winH);
      for (let i = 0, p = 0; i < img.length; i += 4, p++) {
        const a = img[i + 3];
        if (a < 40) continue;
        const lum = 0.299 * img[i] + 0.587 * img[i + 1] + 0.114 * img[i + 2];
        if (lum < 185) {
          mask[p] = 1;
        }
      }

      // Strip thin table border lines running along the outer 2px edges of the search window
      const rowEdgeStrip = Math.min(2, Math.floor(winH / 4));
      for (let ly = 0; ly < winH; ly++) {
        if (ly >= rowEdgeStrip && ly < winH - rowEdgeStrip) continue;
        let darkCount = 0;
        const rowOff = ly * winW;
        for (let lx = 0; lx < winW; lx++) {
          if (mask[rowOff + lx]) darkCount++;
        }
        if (darkCount >= winW * 0.72) {
          for (let lx = 0; lx < winW; lx++) mask[rowOff + lx] = 0;
        }
      }
      const colEdgeStrip = Math.min(2, Math.floor(winW / 4));
      for (let lx = 0; lx < winW; lx++) {
        if (lx >= colEdgeStrip && lx < winW - colEdgeStrip) continue;
        let darkCount = 0;
        for (let ly = 0; ly < winH; ly++) {
          if (mask[ly * winW + lx]) darkCount++;
        }
        if (darkCount >= winH * 0.72) {
          for (let ly = 0; ly < winH; ly++) mask[ly * winW + lx] = 0;
        }
      }

      const estCxLocal = mark.cx * scale - winX1;
      const estCyLocal = mark.cy * scale - winY1;
      const minW = Math.max(6, mark.w * 0.55);
      const maxW = Math.min(24, mark.w * 1.45);
      const minH = Math.max(6, mark.h * 0.55);
      const maxH = Math.min(24, mark.h * 1.45);
      const maxCenterDxPx = 5 * scale;
      const maxCenterDyPx = 4 * scale;

      const matchesMarkInkGuard = (
        minX: number,
        minY: number,
        maxX: number,
        maxY: number
      ): boolean => {
        const inkX1 = (winX1 + minX) / scale;
        const inkY1 = (winY1 + minY) / scale;
        const inkX2 = (winX1 + maxX + 1) / scale;
        const inkY2 = (winY1 + maxY + 1) / scale;
        const inkW = inkX2 - inkX1;
        const inkH = inkY2 - inkY1;
        if (inkW < minW || inkW > maxW || inkH < minH || inkH > maxH) return false;
        const aspect = inkW / inkH;
        if (aspect < 0.7 || aspect > 1.42) return false;
        const inkCx = (inkX1 + inkX2) * 0.5;
        const inkCy = (inkY1 + inkY2) * 0.5;
        if (Math.abs(inkCx - mark.cx) > 5 || Math.abs(inkCy - mark.cy) > 4) return false;
        return true;
      };

      // Connected-component labeling (8-connected BFS) to isolate the printed glyph cleanly
      const visited = new Uint8Array(winW * winH);
      interface InkComp {
        minX: number;
        minY: number;
        maxX: number;
        maxY: number;
        count: number;
        cx: number;
        cy: number;
        wPt: number;
        hPt: number;
      }
      const components: InkComp[] = [];
      const queue = new Int32Array(winW * winH);

      for (let ly = 0; ly < winH; ly++) {
        for (let lx = 0; lx < winW; lx++) {
          const startIdx = ly * winW + lx;
          if (!mask[startIdx] || visited[startIdx]) continue;

          let head = 0;
          let tail = 0;
          queue[tail++] = startIdx;
          visited[startIdx] = 1;

          let minX = lx;
          let maxX = lx;
          let minY = ly;
          let maxY = ly;
          let count = 0;

          while (head < tail) {
            const idx = queue[head++];
            const cy = Math.floor(idx / winW);
            const cx = idx - cy * winW;
            count++;
            if (cx < minX) minX = cx;
            if (cx > maxX) maxX = cx;
            if (cy < minY) minY = cy;
            if (cy > maxY) maxY = cy;

            for (let dy = -1; dy <= 1; dy++) {
              const ny = cy + dy;
              if (ny < 0 || ny >= winH) continue;
              const nyOff = ny * winW;
              for (let dx = -1; dx <= 1; dx++) {
                if (dx === 0 && dy === 0) continue;
                const nx = cx + dx;
                if (nx < 0 || nx >= winW) continue;
                const nIdx = nyOff + nx;
                if (mask[nIdx] && !visited[nIdx]) {
                  visited[nIdx] = 1;
                  queue[tail++] = nIdx;
                }
              }
            }
          }

          if (count < 8) continue;
          const wPt = (maxX - minX + 1) / scale;
          const hPt = (maxY - minY + 1) / scale;
          components.push({
            minX,
            minY,
            maxX,
            maxY,
            count,
            cx: (minX + maxX + 1) * 0.5,
            cy: (minY + maxY + 1) * 0.5,
            wPt,
            hPt,
          });
        }
      }

      let bestBox: { minX: number; minY: number; maxX: number; maxY: number; score: number } | null =
        null;

      for (const comp of components) {
        if (!matchesMarkInkGuard(comp.minX, comp.minY, comp.maxX, comp.maxY)) continue;
        const dx = Math.abs(comp.cx - estCxLocal);
        const dy = Math.abs(comp.cy - estCyLocal);
        if (dx > maxCenterDxPx || dy > maxCenterDyPx) continue;

        const dist = Math.hypot(dx, dy);
        if (!bestBox || dist < bestBox.score) {
          bestBox = {
            minX: comp.minX,
            minY: comp.minY,
            maxX: comp.maxX,
            maxY: comp.maxY,
            score: dist,
          };
        }
      }

      // Secondary fallback for split glyphs like "[ ]" or "( )" whose left/right brackets are two nearby components
      if (!bestBox && components.length >= 2) {
        const bracketSearchDxPx = (mark.w * 0.65 + 5) * scale;
        const bracketSearchDyPx = 4.5 * scale;
        const bracketCands = components.filter(
          (c) =>
            c.hPt >= 5.5 &&
            c.hPt <= 24 &&
            c.wPt <= 10 &&
            Math.abs(c.cy - estCyLocal) <= bracketSearchDyPx &&
            Math.abs(c.cx - estCxLocal) <= bracketSearchDxPx
        );
        for (let i = 0; i < bracketCands.length; i++) {
          for (let j = i + 1; j < bracketCands.length; j++) {
            const a = bracketCands[i];
            const b = bracketCands[j];
            if (Math.abs(a.cy - b.cy) > 3 * scale) continue;
            const minX = Math.min(a.minX, b.minX);
            const maxX = Math.max(a.maxX, b.maxX);
            const minY = Math.min(a.minY, b.minY);
            const maxY = Math.max(a.maxY, b.maxY);
            if (!matchesMarkInkGuard(minX, minY, maxX, maxY)) continue;
            const dist = Math.hypot(
              (minX + maxX + 1) * 0.5 - estCxLocal,
              (minY + maxY + 1) * 0.5 - estCyLocal
            );
            if (!bestBox || dist < bestBox.score) {
              bestBox = { minX, minY, maxX, maxY, score: dist };
            }
          }
        }
      }

      if (bestBox && matchesMarkInkGuard(bestBox.minX, bestBox.minY, bestBox.maxX, bestBox.maxY)) {
        const inkX1 = (winX1 + bestBox.minX) / scale;
        const inkY1 = (winY1 + bestBox.minY) / scale;
        const inkX2 = (winX1 + bestBox.maxX + 1) / scale;
        const inkY2 = (winY1 + bestBox.maxY + 1) / scale;
        const inkW = inkX2 - inkX1;
        const inkH = inkY2 - inkY1;
        mark.x1 = inkX1;
        mark.y1 = inkY1;
        mark.x2 = inkX2;
        mark.y2 = inkY2;
        mark.cx = (inkX1 + inkX2) * 0.5;
        mark.cy = (inkY1 + inkY2) * 0.5;
        mark.w = inkW;
        mark.h = inkH;
      }
    }
  } catch (err) {
    console.warn('Form recognition ink recenter skipped:', err);
  } finally {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}

/**
 * Find the nearest printed label for a horizontal writing line or underscore run.
 * Checks: (1) immediately to the left on same baseline, (2) directly below (signature/date captions),
 * (3) directly above left-aligned or horizontally overlapping, (4) immediately to the right (unit/suffix labels).
 */
function findLabelForWritingLine(
  lineStartX: number,
  lineEndX: number,
  lineY: number,
  labels: PrintedLabel[]
): PrintedLabel | null {
  // 1. Immediately left on same baseline (highest priority)
  let bestLeft: { label: PrintedLabel; dist: number } | null = null;
  for (const lbl of labels) {
    if (Math.abs(lbl.baselineY - lineY) > Math.max(9, lbl.fontSize * 0.9)) continue;
    const gap = lineStartX - lbl.xMax;
    if (gap >= -6 && gap <= 42) {
      const dist = Math.max(0, gap);
      if (!bestLeft || dist < bestLeft.dist) {
        bestLeft = { label: lbl, dist };
      }
    }
  }
  if (bestLeft) return bestLeft.label;

  // 2. Directly below the line (e.g. "Signature" / "Date" printed under a blank line)
  let bestBelow: { label: PrintedLabel; dist: number } | null = null;
  for (const lbl of labels) {
    const vertGap = lbl.yMin - lineY;
    if (vertGap < -1 || vertGap > 14) continue;
    const overlapX = Math.min(lineEndX, lbl.xMax) - Math.max(lineStartX, lbl.xMin);
    if (overlapX <= 4) continue;
    const alignDist = Math.abs(lbl.xMin - lineStartX) * 0.05 + vertGap;
    if (!bestBelow || alignDist < bestBelow.dist) {
      bestBelow = { label: lbl, dist: alignDist };
    }
  }
  if (bestBelow) return bestBelow.label;

  // 3. Directly above the line
  let bestAbove: { label: PrintedLabel; dist: number } | null = null;
  for (const lbl of labels) {
    const vertGap = lineY - lbl.yMax;
    if (vertGap < 2 || vertGap > 24) continue;
    const overlapX = Math.min(lineEndX, lbl.xMax) - Math.max(lineStartX, lbl.xMin);
    if (overlapX <= 4 && Math.abs(lbl.xMin - lineStartX) > 12) continue;
    const score = vertGap + Math.abs(lbl.xMin - lineStartX) * 0.1;
    if (!bestAbove || score < bestAbove.dist) {
      bestAbove = { label: lbl, dist: score };
    }
  }
  if (bestAbove) return bestAbove.label;

  // 4. Right-side suffix / unit label on same row (e.g. "_____ psid (A)" or "_____ psi")
  let bestRight: { label: PrintedLabel; dist: number } | null = null;
  for (const lbl of labels) {
    const lblMidY = (lbl.yMin + lbl.yMax) * 0.5;
    if (Math.abs(lblMidY - (lineY - 4)) > 10) continue;
    if (lbl.xMin < lineEndX - 2) continue;
    const gap = lbl.xMin - lineEndX;
    if (gap > 32) continue;
    const dist = Math.max(0, gap);
    if (!bestRight || dist < bestRight.dist) {
      bestRight = { label: lbl, dist };
    }
  }
  return bestRight ? bestRight.label : null;
}

/**
 * Pure async geometry-aware Form Recognition engine for a single PDF page.
 * Reuses snapEngine.ts vector/text/underscore extraction plus OCR blocks and raster lines.
 */
export async function recognizeFormFieldsOnPage(
  params: RecognizeFormFieldsParams
): Promise<PdfAnnotation[]> {
  const {
    page,
    pageNumber,
    existingPageAnnotations,
    ocrBlocks,
    rasterLines,
    toolStyles,
  } = params;

  const options: Required<FormRecognitionOptions> = {
    detectTextFields: params.options?.detectTextFields ?? DEFAULT_FORM_RECOGNITION_OPTIONS.detectTextFields,
    detectCheckboxesAndRadios:
      params.options?.detectCheckboxesAndRadios ??
      DEFAULT_FORM_RECOGNITION_OPTIONS.detectCheckboxesAndRadios,
    detectTableCells: params.options?.detectTableCells ?? DEFAULT_FORM_RECOGNITION_OPTIONS.detectTableCells,
    borderlessOversizePct:
      params.options?.borderlessOversizePct ??
      DEFAULT_FORM_RECOGNITION_OPTIONS.borderlessOversizePct ??
      20,
  };

  if (!options.detectTextFields && !options.detectCheckboxesAndRadios && !options.detectTableCells) {
    return [];
  }

  const vp = page.getViewport({ scale: 1 });
  const pageW = vp.width;
  const pageH = vp.height;
  if (pageW <= 0 || pageH <= 0) return [];

  const usedFieldNames = params.usedFieldNames ?? new Set<string>();
  const usedMappingNames = params.usedMappingNames ?? new Set<string>();

  // Seed existing page form fields into collision rects & used name sets
  const occupiedRects: RectPt[] = [];
  for (const a of existingPageAnnotations) {
    if (!isFormFieldType(a.type)) continue;
    occupiedRects.push({
      x1: a.x * pageW,
      y1: a.y * pageH,
      x2: (a.x + a.width) * pageW,
      y2: (a.y + a.height) * pageH,
    });
    if (a.fieldName?.trim()) {
      usedFieldNames.add(a.fieldName.trim().toLowerCase());
    }
    if (a.formField?.mappingName?.trim()) {
      usedMappingNames.add(a.formField.mappingName.trim().toLowerCase());
    }
  }

  // =========================================================================
  // STAGE 1: Geometry & Text Extraction (reusing snapEngine.ts)
  // =========================================================================
  const snapTargets = await extractPageSnapTargets(page);
  const { tokens, inlineMarks, inlineUnderlineSegments } = await extractPrintedTokensAndInlineMarks(
    page,
    vp.transform,
    pageW,
    pageH,
    ocrBlocks
  );
  const labels = buildPrintedLabels(tokens);
  const nonUnderscoreTokens = tokens.filter((t) => !t.isUnderscoreRun);
  const medianFontPt = computeMedianFontSize(labels, toolStyles.textFieldStyle.fontSize || 11);

  const combinedLines = deduplicateVectorLineSnapTargets([
    ...snapTargets.vectorLines,
    ...inlineUnderlineSegments,
    ...(rasterLines || []),
  ]);

  // Axis-aligned structural lines (vector + raster) for rectangles/boxes/cells/writing lines
  const structuralHLines = combinedLines.filter(
    (l) =>
      l.orientation === 'h' &&
      (l.origin === 'vector' || l.origin === 'raster-line' || l.source === 'vector') &&
      l.origin !== 'text-grid' &&
      l.origin !== 'line-equiv-text' &&
      l.origin !== 'print-margin' &&
      l.origin !== 'annotation'
  );
  const structuralVLines = combinedLines.filter(
    (l) =>
      l.orientation === 'v' &&
      (l.origin === 'vector' || l.origin === 'raster-line' || l.source === 'vector') &&
      l.origin !== 'text-grid' &&
      l.origin !== 'line-equiv-text' &&
      l.origin !== 'print-margin' &&
      l.origin !== 'annotation'
  );
  const underscoreLines = combinedLines.filter(
    (l) => l.orientation === 'h' && l.origin === 'line-equiv-text'
  );

  const enclosedRects = extractAtomicEnclosedRects(structuralHLines, structuralVLines, pageW, pageH);
  const vectorCircles = options.detectCheckboxesAndRadios
    ? await extractSmallVectorCircles(page, vp.transform, pageW, pageH)
    : [];

  const created: PdfAnnotation[] = [];
  const createdAtBase = Date.now();
  let seqId = 1;

  const canPlaceRect = (r: RectPt, minOverlap = 0.25): boolean => {
    if (r.x2 - r.x1 < 5 || r.y2 - r.y1 < 5) return false;
    for (const occ of occupiedRects) {
      if (rectsCollide(r, occ, minOverlap)) return false;
    }
    return true;
  };

  const reserveRect = (r: RectPt) => {
    occupiedRects.push(r);
  };

  // Track rects claimed by checkboxes/radios and table cells so later stages don't double-detect their edges
  const claimedStructuralRects: RectPt[] = [];

  // =========================================================================
  // STAGE 4 (run early so small box borders aren't misread as table cells/lines):
  // Checkboxes & Radio Buttons
  // =========================================================================
  if (options.detectCheckboxesAndRadios) {
    const rawMarks: MarkCandidate[] = [];

    // 1. Small vector squares (7–24 pt, near 1:1)
    for (const r of enclosedRects) {
      const w = r.x2 - r.x1;
      const h = r.y2 - r.y1;
      if (w < 6.8 || w > 24.5 || h < 6.8 || h > 24.5) continue;
      const ratio = w / h;
      if (ratio < 0.72 || ratio > 1.38) continue;
      // Skip if meaningful printed text fills the square (e.g. a boxed number or letter)
      const hasTextInside = nonUnderscoreTokens.some((t) => {
        const cleaned = t.text.replace(/[☐□▢◻⬜○◯⚪\s]/g, '');
        if (!cleaned) return false;
        const tcx = (t.xMin + t.xMax) * 0.5;
        const tcy = (t.yMin + t.yMax) * 0.5;
        return tcx >= r.x1 + 1 && tcx <= r.x2 - 1 && tcy >= r.y1 + 1 && tcy <= r.y2 - 1;
      });
      if (hasTextInside) continue;
      rawMarks.push({
        kind: 'checkbox',
        sourceShape: 'square',
        sourceOrigin: 'vector',
        x1: r.x1,
        y1: r.y1,
        x2: r.x2,
        y2: r.y2,
        cx: (r.x1 + r.x2) * 0.5,
        cy: (r.y1 + r.y2) * 0.5,
        w,
        h,
      });
      claimedStructuralRects.push(r);
    }

    // 2. Small vector circles (7–24 pt)
    for (const c of vectorCircles) {
      const w = c.x2 - c.x1;
      const h = c.y2 - c.y1;
      const hasTextInside = nonUnderscoreTokens.some((t) => {
        const cleaned = t.text.replace(/[○◯⚪\s]/g, '');
        if (!cleaned) return false;
        const tcx = (t.xMin + t.xMax) * 0.5;
        const tcy = (t.yMin + t.yMax) * 0.5;
        return tcx >= c.x1 + 1 && tcx <= c.x2 - 1 && tcy >= c.y1 + 1 && tcy <= c.y2 - 1;
      });
      if (hasTextInside) continue;
      rawMarks.push({
        kind: 'radio',
        sourceShape: 'circle',
        sourceOrigin: 'vector',
        x1: c.x1,
        y1: c.y1,
        x2: c.x2,
        y2: c.y2,
        cx: (c.x1 + c.x2) * 0.5,
        cy: (c.y1 + c.y2) * 0.5,
        w,
        h,
      });
    }

    // 3. Inline Unicode glyphs & bracket patterns
    for (const im of inlineMarks) {
      rawMarks.push(im);
    }

    // Deduplicate overlapping mark candidates:
    // Always prefer exact vector square/circle coordinates over inline text-run estimates;
    // between same-origin overlapping candidates, prefer radio circle if concentric.
    const marksOverlap = (a: MarkCandidate, b: MarkCandidate): boolean => {
      if (Math.hypot(a.cx - b.cx, a.cy - b.cy) <= Math.max(6, Math.min(a.w, b.w) * 0.75)) {
        return true;
      }
      return rectsCollide(
        { x1: a.x1, y1: a.y1, x2: a.x2, y2: a.y2 },
        { x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2 },
        0.25
      );
    };
    const marks: MarkCandidate[] = [];
    for (const m of rawMarks) {
      const existingIdx = marks.findIndex((ex) => marksOverlap(ex, m));
      if (existingIdx === -1) {
        marks.push(m);
      } else {
        const existing = marks[existingIdx];
        if (m.sourceOrigin === 'vector' && existing.sourceOrigin !== 'vector') {
          marks[existingIdx] = m;
        } else if (
          m.sourceOrigin === existing.sourceOrigin &&
          m.kind === 'radio' &&
          existing.kind !== 'radio'
        ) {
          marks[existingIdx] = m;
        }
      }
    }

    // Refine deduplicated checkbox/radio marks against rendered canvas ink pixels
    await recenterMarksWithCanvasInk(page, vp, marks);

    // Pair each mark with its nearest label
    for (const m of marks) {
      const found = findNearestMarkLabel(m, labels);
      if (found) {
        m.label = cleanLabelToBaseName(found.label.text);
        m.labelSide = found.side;
        m.labelBox = found.label;
      }
    }

    // Cluster radio groups:
    // (a) Aligned nearby radio circles
    // (b) Aligned Yes/No (or True/False, etc.) checkbox pairs
    const visited = new Set<number>();
    const radioGroups: MarkCandidate[][] = [];
    const standaloneMarks: MarkCandidate[] = [];

    const areRadioClusterNeighbors = (a: MarkCandidate, b: MarkCandidate): boolean => {
      const sameRow = Math.abs(a.cy - b.cy) <= 10 && Math.abs(a.cx - b.cx) <= 175;
      const sameCol = Math.abs(a.cx - b.cx) <= 10 && Math.abs(a.cy - b.cy) <= 34;
      if (!sameRow && !sameCol) return false;
      if (a.kind === 'radio' && b.kind === 'radio') return true;
      return isRadioPairLabels(a.label, b.label);
    };

    for (let i = 0; i < marks.length; i++) {
      if (visited.has(i)) continue;
      // BFS cluster
      const queue = [i];
      const clusterIndices: number[] = [];
      visited.add(i);
      while (queue.length > 0) {
        const cur = queue.shift()!;
        clusterIndices.push(cur);
        for (let j = 0; j < marks.length; j++) {
          if (visited.has(j)) continue;
          if (areRadioClusterNeighbors(marks[cur], marks[j])) {
            visited.add(j);
            queue.push(j);
          }
        }
      }

      if (clusterIndices.length >= 2) {
        const group = clusterIndices
          .map((idx) => marks[idx])
          .sort((a, b) => a.cy - b.cy || a.cx - b.cx);
        radioGroups.push(group);
      } else {
        standaloneMarks.push(marks[i]);
      }
    }

    const oversizeFactor = 1 + Math.max(0, options.borderlessOversizePct) / 100;

    const buildMarkRect = (m: MarkCandidate): RectPt => {
      const side = Math.max(m.w, m.h) * oversizeFactor;
      const clampedSide = Math.max(9, Math.min(34, side));
      const x1 = Math.max(1, Math.min(pageW - clampedSide - 1, m.cx - clampedSide * 0.5));
      const y1 = Math.max(1, Math.min(pageH - clampedSide - 1, m.cy - clampedSide * 0.5));
      return { x1, y1, x2: x1 + clampedSide, y2: y1 + clampedSide };
    };

    // Emit grouped radio buttons
    for (const group of radioGroups) {
      // Infer group question label (to the left of the first option or just above it)
      const first = group[0];
      let groupPromptLabel: string | undefined;
      for (const lbl of labels) {
        const isOptionLbl = group.some((g) => g.labelBox === lbl);
        if (isOptionLbl) continue;
        // Left of first option on same row
        const lblMidY = (lbl.yMin + lbl.yMax) * 0.5;
        if (
          Math.abs(lblMidY - first.cy) <= 12 &&
          lbl.xMax <= first.x1 + 2 &&
          first.x1 - lbl.xMax <= 140
        ) {
          groupPromptLabel = lbl.text;
          break;
        }
        // Directly above first option
        if (
          first.y1 - lbl.yMax >= 1 &&
          first.y1 - lbl.yMax <= 22 &&
          Math.abs(lbl.xMin - first.x1) <= 45
        ) {
          groupPromptLabel = lbl.text;
        }
      }

      const validMembers = group
        .map((m) => ({ mark: m, rect: buildMarkRect(m) }))
        .filter(({ rect }) => canPlaceRect(rect, 0.25));
      if (validMembers.length === 0) continue;

      const { fieldName, mappingName } = allocateUniqueName(
        groupPromptLabel,
        'RadioGroup',
        usedFieldNames,
        usedMappingNames
      );

      const usedExportValues = new Set<string>();
      validMembers.forEach(({ mark, rect }, idx) => {
        const rawExport = toFriendlyFieldName(mark.label, `Option_${idx + 1}`);
        let exportVal = rawExport;
        let expSuffix = 2;
        while (usedExportValues.has(exportVal.toLowerCase())) {
          exportVal = `${rawExport}_${expSuffix}`;
          expSuffix += 1;
        }
        usedExportValues.add(exportVal.toLowerCase());

        reserveRect(rect);
        created.push({
          id: `form-rec-${createdAtBase}-${pageNumber}-rad-${seqId++}`,
          type: 'form-radio',
          pageNumber,
          x: rect.x1 / pageW,
          y: rect.y1 / pageH,
          width: (rect.x2 - rect.x1) / pageW,
          height: (rect.y2 - rect.y1) / pageH,
          fieldName,
          text: '',
          style: { ...toolStyles.radioStyle },
          formField: {
            mappingName,
            mappingNameAutoSync: true,
            exportValue: exportVal,
            checked: false,
            defaultChecked: false,
            markStyle: mark.sourceShape === 'square' ? 'check' : 'circle',
            tooltip: groupPromptLabel
              ? `${cleanLabelToBaseName(groupPromptLabel)}: ${mark.label || exportVal}`
              : mark.label || undefined,
          },
          createdAt: createdAtBase + seqId,
        });
      });
    }

    // Emit standalone checkboxes (and standalone single circles as checkboxes/radios)
    for (const m of standaloneMarks) {
      const rect = buildMarkRect(m);
      if (!canPlaceRect(rect, 0.25)) continue;
      reserveRect(rect);

      const isRadio = m.kind === 'radio';
      const { fieldName, mappingName } = allocateUniqueName(
        m.label,
        isRadio ? 'Radio' : 'CheckBox',
        usedFieldNames,
        usedMappingNames
      );

      created.push({
        id: `form-rec-${createdAtBase}-${pageNumber}-${isRadio ? 'rad' : 'chk'}-${seqId++}`,
        type: isRadio ? 'form-radio' : 'form-checkbox',
        pageNumber,
        x: rect.x1 / pageW,
        y: rect.y1 / pageH,
        width: (rect.x2 - rect.x1) / pageW,
        height: (rect.y2 - rect.y1) / pageH,
        fieldName,
        text: '',
        style: isRadio ? { ...toolStyles.radioStyle } : { ...toolStyles.checkboxStyle },
        formField: {
          mappingName,
          mappingNameAutoSync: true,
          exportValue: isRadio ? toFriendlyFieldName(m.label, 'Option_1') : 'Yes',
          checked: false,
          defaultChecked: false,
          markStyle: isRadio && m.sourceShape === 'circle' ? 'circle' : 'check',
          tooltip: m.label || undefined,
        },
        createdAt: createdAtBase + seqId,
      });
    }
  }

  // =========================================================================
  // STAGE 3: Table Cells & Boxed Regions → Inset form-textfield (with Multiline)
  // =========================================================================
  if (options.detectTableCells) {
    const cellCandidates: TableCellCandidate[] = [];

    for (const r of enclosedRects) {
      const w = r.x2 - r.x1;
      const h = r.y2 - r.y1;
      // Skip tiny squares (checkboxes) or overly skinny decorative boxes
      if (w < 26 || h < 12) continue;
      if (w <= 24.5 && h <= 24.5) continue;
      // Skip huge page borders/frames that contain lots of other cells
      if (w > pageW * 0.92 && h > pageH * 0.5) continue;
      if (claimedStructuralRects.some((cr) => rectsCollide(r, cr, 0.5))) continue;

      // Skip outer container rects that strictly enclose smaller enclosed rects
      const enclosesSmallerRect = enclosedRects.some(
        (inner) =>
          inner !== r &&
          inner.x1 >= r.x1 - 2 &&
          inner.x2 <= r.x2 + 2 &&
          inner.y1 >= r.y1 - 2 &&
          inner.y2 <= r.y2 + 2 &&
          rectArea(inner) < rectArea(r) * 0.85 &&
          inner.x2 - inner.x1 >= 18 &&
          inner.y2 - inner.y1 >= 10
      );
      if (enclosesSmallerRect) continue;

      // Bounding-box overlap test (catches spanning or edge-aligned printed tokens missed by midpoint checks)
      const innerX1 = r.x1 + 1;
      const innerX2 = r.x2 - 1;
      const innerY1 = r.y1 + 1;
      const innerY2 = r.y2 - 1;
      const tokensInside = nonUnderscoreTokens.filter((t) => {
        const tokenW = Math.max(0.5, t.xMax - t.xMin);
        const tokenH = Math.max(0.5, t.yMax - t.yMin);
        const overlapX = Math.min(innerX2, t.xMax) - Math.max(innerX1, t.xMin);
        const overlapY = Math.min(innerY2, t.yMax) - Math.max(innerY1, t.yMin);
        if (overlapX <= 0 || overlapY <= 0) return false;
        return (overlapX >= 3 || overlapX >= tokenW * 0.35) && overlapY >= tokenH * 0.35;
      });

      cellCandidates.push({ x1: r.x1, y1: r.y1, x2: r.x2, y2: r.y2, w, h, tokensInside });
    }

    const cellHasInternalBlank = (cell: TableCellCandidate): boolean => {
      const yTop = cell.y1 + 4;
      const yBot = cell.y2 - 2;
      if (yBot <= yTop) return false;
      const cLeft = cell.x1 + 1;
      const cRight = cell.x2 - 1;
      for (const h of structuralHLines) {
        if (h.posPt <= yTop || h.posPt >= yBot) continue;
        const spanInside = Math.min(cRight, h.endPt) - Math.max(cLeft, h.startPt);
        if (spanInside >= 18) return true;
      }
      for (const u of underscoreLines) {
        const uY =
          u.baselineYPt !== undefined ? u.baselineYPt + (u.fontSizePt || 10) * 0.12 : u.posPt;
        if (uY <= yTop || uY >= yBot) continue;
        const spanInside = Math.min(cRight, u.endPt) - Math.max(cLeft, u.startPt);
        if (spanInside >= 18) return true;
      }
      return false;
    };

    const rectOverlapsPrintedTokens = (rect: RectPt, list: PrintedToken[]): boolean =>
      list.some((t) => {
        const tokenW = Math.max(0.5, t.xMax - t.xMin);
        const tokenH = Math.max(0.5, t.yMax - t.yMin);
        const ovX = Math.min(rect.x2, t.xMax) - Math.max(rect.x1, t.xMin);
        const ovY = Math.min(rect.y2, t.yMax) - Math.max(rect.y1, t.yMin);
        return ovX > 0 && ovY > 0 && (ovX >= 2 || ovX >= tokenW * 0.25) && ovY >= tokenH * 0.25;
      });

    // Classify filled header/label cells vs fillable cells (empty or top-left corner-labeled)
    const filledLabelCells: Array<TableCellCandidate & { text: string }> = [];
    const fillableCells: Array<{
      cell: TableCellCandidate;
      cornerLabel?: string;
      openRect: RectPt;
      fontSizePt: number;
    }> = [];

    for (const cell of cellCandidates) {
      if (cell.tokensInside.length === 0) {
        const padX = Math.min(2.5, cell.w * 0.06);
        const padY = Math.min(2, cell.h * 0.08);
        const openRect: RectPt = {
          x1: cell.x1 + padX,
          y1: cell.y1 + padY,
          x2: cell.x2 - padX,
          y2: cell.y2 - padY,
        };
        if (rectOverlapsPrintedTokens(openRect, nonUnderscoreTokens)) continue;
        fillableCells.push({
          cell,
          openRect,
          fontSizePt: Math.max(8, Math.min(12, medianFontPt)),
        });
        continue;
      }

      // If a cell contains both printed text AND an internal writing line/underscore
      // (e.g. "Opened at / _____ psid (B)"), leave it unclaimed so Stage 2 places a tight
      // baseline-snapped field directly on the internal blank.
      if (cellHasInternalBlank(cell)) {
        continue;
      }

      // Check for top-left corner-labeled box (small printed label in top strip with open space below)
      const labelText = cell.tokensInside
        .slice()
        .sort((a, b) => a.yMin - b.yMin || a.xMin - b.xMin)
        .map((t) => t.text)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      const maxTokenY = Math.max(...cell.tokensInside.map((t) => t.yMax));
      const minTokenX = Math.min(...cell.tokensInside.map((t) => t.xMin));
      const avgTokenFont =
        cell.tokensInside.reduce((acc, t) => acc + t.fontSize, 0) / cell.tokensInside.length;
      const topBandLimit = cell.y1 + Math.min(20, cell.h * 0.48);
      const remainingH = cell.y2 - maxTokenY;

      const isTopLeftCornerLabeled =
        cell.h >= 22 &&
        maxTokenY <= topBandLimit &&
        remainingH >= 12 &&
        minTokenX <= cell.x1 + Math.max(24, cell.w * 0.35) &&
        labelText.length <= 64;

      if (isTopLeftCornerLabeled) {
        const padX = Math.min(2.5, cell.w * 0.06);
        const padBottom = Math.min(2, remainingH * 0.08);
        const openRect: RectPt = {
          x1: cell.x1 + padX,
          y1: maxTokenY + 1.2,
          x2: cell.x2 - padX,
          y2: cell.y2 - padBottom,
        };
        if (
          !rectOverlapsPrintedTokens(openRect, cell.tokensInside) &&
          !rectOverlapsPrintedTokens(openRect, nonUnderscoreTokens)
        ) {
          fillableCells.push({
            cell,
            cornerLabel: cleanLabelToBaseName(labelText),
            openRect,
            fontSizePt: Math.max(8, Math.min(12, Math.max(avgTokenFont + 1, medianFontPt))),
          });
        } else {
          filledLabelCells.push({ ...cell, text: cleanLabelToBaseName(labelText) });
        }
      } else {
        // Header or static label cell
        filledLabelCells.push({ ...cell, text: cleanLabelToBaseName(labelText) });
      }
    }

    // Track row numbering per column header for multi-row tables (Row1_Date, Row2_Date, ...)
    const columnKey = (c: { x1: number; x2: number }) =>
      `${Math.round(c.x1 / 4)}_${Math.round(c.x2 / 4)}`;
    const fillableByColumn = new Map<string, typeof fillableCells>();
    for (const item of fillableCells) {
      const key = columnKey(item.cell);
      const list = fillableByColumn.get(key) || [];
      list.push(item);
      fillableByColumn.set(key, list);
    }
    fillableByColumn.forEach((list) => list.sort((a, b) => a.cell.y1 - b.cell.y1));

    for (const item of fillableCells) {
      const { cell, cornerLabel, openRect, fontSizePt } = item;
      claimedStructuralRects.push({ x1: cell.x1, y1: cell.y1, x2: cell.x2, y2: cell.y2 });

      if (!canPlaceRect(openRect, 0.25)) continue;

      let inferredLabel = cornerLabel;
      if (!inferredLabel) {
        // 1. Column header cell above in the same column
        const colHeader = filledLabelCells
          .filter(
            (hdr) =>
              hdr.text.length > 0 &&
              hdr.y2 <= cell.y1 + 4 &&
              Math.abs(hdr.x1 - cell.x1) <= 5 &&
              Math.abs(hdr.x2 - cell.x2) <= 5
          )
          .sort((a, b) => b.y2 - a.y2)[0];

        if (colHeader) {
          const colList = fillableByColumn.get(columnKey(cell)) || [];
          const rowIdx = colList.indexOf(item) + 1;
          inferredLabel = colList.length > 1 ? `Row${rowIdx}_${colHeader.text}` : colHeader.text;
        }
      }
      if (!inferredLabel) {
        // 2. Row label cell directly to the left
        const leftLabelCell = filledLabelCells
          .filter(
            (lc) =>
              lc.text.length > 0 &&
              Math.abs(lc.x2 - cell.x1) <= 6 &&
              Math.abs(lc.y1 - cell.y1) <= 5 &&
              Math.abs(lc.y2 - cell.y2) <= 5
          )[0];
        if (leftLabelCell) {
          inferredLabel = leftLabelCell.text;
        }
      }
      if (!inferredLabel) {
        // 3. Nearest printed label outside the box (left or just above)
        const outsideLbl = findLabelForWritingLine(cell.x1, cell.x2, cell.y2, labels);
        if (outsideLbl) {
          inferredLabel = cleanLabelToBaseName(outsideLbl.text);
        }
      }

      const openH = openRect.y2 - openRect.y1;
      const isMultiline = openH >= 32;
      const { fieldName, mappingName } = allocateUniqueName(
        inferredLabel,
        'Cell',
        usedFieldNames,
        usedMappingNames
      );

      reserveRect(openRect);
      created.push({
        id: `form-rec-${createdAtBase}-${pageNumber}-cell-${seqId++}`,
        type: 'form-textfield',
        pageNumber,
        x: openRect.x1 / pageW,
        y: openRect.y1 / pageH,
        width: (openRect.x2 - openRect.x1) / pageW,
        height: openH / pageH,
        fieldName,
        text: '',
        style: {
          ...toolStyles.textFieldStyle,
          fontSize: Math.round(fontSizePt),
        },
        formField: {
          mappingName,
          mappingNameAutoSync: true,
          multiline: isMultiline,
          scrollLongText: true,
          tooltip: inferredLabel || undefined,
        },
        createdAt: createdAtBase + seqId,
      });
    }
  }

  // =========================================================================
  // STAGE 2: Writing Lines & Underscore Runs → Baseline-Snapped form-textfield
  // =========================================================================
  if (options.detectTextFields) {
    interface LineCandidate {
      startPt: number;
      endPt: number;
      posPt: number;
      isUnderscore: boolean;
      sourceFontPt?: number;
    }

    const lineCandidates: LineCandidate[] = [];

    for (const h of structuralHLines) {
      const len = h.endPt - h.startPt;
      if (len < 18) continue;
      // Skip lines that are top/bottom borders of an already-claimed table cell or checkbox
      // (Internal writing lines sitting inside a cell, not within 3.5 pt of r.y1/r.y2, are kept)
      const isCellEdge = claimedStructuralRects.some((r) => {
        const onTopOrBottomBorder =
          Math.abs(h.posPt - r.y1) <= 3.5 || Math.abs(h.posPt - r.y2) <= 3.5;
        if (!onTopOrBottomBorder) return false;
        const overlapX = Math.min(h.endPt, r.x2) - Math.max(h.startPt, r.x1);
        return overlapX >= Math.min(len, r.x2 - r.x1) * 0.65;
      });
      if (isCellEdge) continue;
      lineCandidates.push({
        startPt: h.startPt,
        endPt: h.endPt,
        posPt: h.posPt,
        isUnderscore: false,
      });
    }

    for (const u of underscoreLines) {
      const len = u.endPt - u.startPt;
      if (len < 18) continue;
      lineCandidates.push({
        startPt: u.startPt,
        endPt: u.endPt,
        posPt: u.baselineYPt !== undefined ? u.baselineYPt + (u.fontSizePt || 10) * 0.12 : u.posPt,
        isUnderscore: true,
        sourceFontPt: u.fontSizePt,
      });
    }

    // Sort top-to-bottom, left-to-right
    lineCandidates.sort((a, b) => a.posPt - b.posPt || a.startPt - b.startPt);

    for (const cand of lineCandidates) {
      const normY = cand.posPt / pageH;
      // Filter decorative header/footer divider bars
      if (normY < 0.06 || normY > 0.94) continue;

      let lineStart = cand.startPt;
      const lineEnd = cand.endPt;

      // Check for printed text sitting directly ON TOP of this horizontal line (underlined heading / inline label)
      const tokensOnLine = nonUnderscoreTokens.filter((t) => {
        const baselineDelta = cand.posPt - t.baselineY;
        const onThisBaseline = baselineDelta >= -4 && baselineDelta <= 6;
        if (!onThisBaseline) return false;
        const overlap = Math.min(lineEnd, t.xMax) - Math.max(lineStart, t.xMin);
        return overlap > 2;
      });

      let inlinePrefixLabel: string | undefined;
      if (tokensOnLine.length > 0) {
        let coveredSpan = 0;
        let maxTokenXOnLeft = lineStart;
        for (const t of tokensOnLine) {
          const ovStart = Math.max(lineStart, t.xMin);
          const ovEnd = Math.min(lineEnd, t.xMax);
          if (ovEnd > ovStart) {
            coveredSpan += ovEnd - ovStart;
            if (ovEnd > maxTokenXOnLeft) maxTokenXOnLeft = ovEnd;
          }
        }
        const totalLen = lineEnd - lineStart;
        const remainingRightSpan = lineEnd - (maxTokenXOnLeft + 4);
        // If text covers >= 45% of line OR leaves < 18pt blank tail, it's an underlined heading -> skip!
        if (coveredSpan / totalLen >= 0.45 || remainingRightSpan < 18) {
          continue;
        }
        // Otherwise, printed label sits on the left of a continuous line -> trim field to blank right portion!
        inlinePrefixLabel = tokensOnLine
          .slice()
          .sort((a, b) => a.xMin - b.xMin)
          .map((t) => t.text)
          .join(' ');
        lineStart = maxTokenXOnLeft + 4;
      }

      const finalWidthPt = lineEnd - lineStart;
      if (finalWidthPt < 18) continue;

      // Pair with nearest label (left, below, above, or right-side unit/suffix)
      const pairedLabel = findLabelForWritingLine(lineStart, lineEnd, cand.posPt, labels);
      const resolvedLabelText = cleanLabelToBaseName(inlinePrefixLabel || pairedLabel?.text);

      // Skip decorative full-width horizontal divider bars (>85% page width with no adjacent label)
      if (!cand.isUnderscore && finalWidthPt / pageW > 0.85 && !resolvedLabelText) {
        continue;
      }
      // Allow short lines & underscore runs (18–35 pt) only when paired with an adjacent label;
      // keep requiring >= 36 pt for unlabeled standalone lines.
      if (finalWidthPt < 36 && !resolvedLabelText) {
        continue;
      }

      const nearbyFontPt = Math.max(
        8,
        Math.min(13, pairedLabel?.fontSize || cand.sourceFontPt || medianFontPt)
      );
      const fieldHeightPt = Math.max(12, Math.min(24, nearbyFontPt * 1.32));
      const descentPadPt = Math.max(1.5, nearbyFontPt * 0.16);
      const fieldY2 = Math.min(pageH - 2, cand.posPt + descentPadPt);
      const fieldY1 = Math.max(2, fieldY2 - fieldHeightPt);

      const fieldRect: RectPt = {
        x1: Math.max(2, lineStart),
        y1: fieldY1,
        x2: Math.min(pageW - 2, lineEnd),
        y2: fieldY2,
      };

      if (!canPlaceRect(fieldRect, 0.25)) continue;

      const { fieldName, mappingName } = allocateUniqueName(
        resolvedLabelText,
        'TextField',
        usedFieldNames,
        usedMappingNames
      );

      reserveRect(fieldRect);
      created.push({
        id: `form-rec-${createdAtBase}-${pageNumber}-txt-${seqId++}`,
        type: 'form-textfield',
        pageNumber,
        x: fieldRect.x1 / pageW,
        y: fieldRect.y1 / pageH,
        width: (fieldRect.x2 - fieldRect.x1) / pageW,
        height: (fieldRect.y2 - fieldRect.y1) / pageH,
        fieldName,
        text: '',
        style: {
          ...toolStyles.textFieldStyle,
          fontSize: Math.round(nearbyFontPt),
        },
        formField: {
          mappingName,
          mappingNameAutoSync: true,
          multiline: false,
          scrollLongText: true,
          tooltip: resolvedLabelText || undefined,
        },
        createdAt: createdAtBase + seqId,
      });
    }
  }

  // Sort created fields cleanly in reading order (top-to-bottom, left-to-right)
  created.sort((a, b) => {
    const dy = (a.y - b.y) * pageH;
    if (Math.abs(dy) > 8) return dy;
    return a.x - b.x;
  });

  return created;
}
