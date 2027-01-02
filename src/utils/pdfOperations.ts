import {
  BlendMode,
  LineCapStyle as PdfLineCapStyle,
  LineJoinStyle as PdfLineJoinStyle,
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFFont,
  PDFHexString,
  PDFName,
  PDFNull,
  PDFNumber,
  PDFOperator,
  PDFOperatorNames,
  PDFPage,
  PDFRadioGroup,
  PDFRef,
  PDFStream,
  PDFString,
  PDFTextField,
  PDFCheckBox,
  PDFButton,
  PDFDropdown,
  PDFOptionList,
  StandardFonts,
  TextAlignment,
  adjustDimsForRotation,
  componentsToColor,
  defaultButtonAppearanceProvider,
  defaultCheckBoxAppearanceProvider,
  defaultDropdownAppearanceProvider,
  defaultOptionListAppearanceProvider,
  defaultTextFieldAppearanceProvider,
  degrees,
  drawLine,
  popGraphicsState,
  pushGraphicsState,
  reduceRotation,
  rgb,
  setCharacterSpacing,
  setGraphicsState,
  setLineJoin,
  setWordSpacing,
} from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { sanitizeAndNormalizePdf } from './pdfSanitizer';
import { getDesktopBridge } from './desktopBridge';
import {
  AnnotationStyle,
  AnnotationType,
  DistanceScale,
  DistanceUnit,
  ExportLayoutWarning,
  ExportSanitizationSummary,
  FormBorderStyle,
  FormButtonActionType,
  FormCheckMarkStyle,
  FormFieldConfig,
  FractionPrecision,
  LayerDirection,
  LineCapAlign,
  LineCapStyle,
  MeasureSettings,
  PageTabOrderMode,
  PdfAnnotation,
  PdfBlendMode,
  RichTextRun,
} from '../types/pdf';
import {
  formatFormFieldValue,
  generateAcrobatAaScripts,
} from './formFieldFormatters';
import {
  computeTypewriterFitScale,
  getTypewriterBaselineOffsetPt,
  getTypewriterBorderPt,
  getTypewriterDescenderBufferPt,
  getTypewriterPaddingPt,
  getTypewriterTopTrimPt,
  isTypewriterAutoShrinkEnabled,
} from './typewriterLayout';
import {
  extractPrimaryFontFamilyName,
  getPdfDashArray,
  isStandardPdfFontFamily,
  resolveStandardPdfUnicodeFallbackFamily,
} from './styleCapabilities';
import { mergeAnnotFlags, mergeFieldFlags } from './formFieldFlags';
import { sortFormFieldsByMode } from './formTabOrder';
import {
  DEFAULT_MEASURE_SETTINGS,
  computeClippedLineEndpoints,
  computeMeasureTextAngleDeg,
  getCapMetrics,
  resolveCapAlign,
} from './lineCaps';
import { computeFormFieldFontSizePt, wrapTextToWidthPt } from './formFieldFit';
import { computeInnerBoxSize, getCheckboxRadioMarkRatio } from './formFieldLayout';
import { getStampSymbolById, rasterizeStampSymbolToPngBytes } from './stampSymbols';
import {
  buildPdfDefaultStyleString,
  canEncodeWinAnsi,
  collectCustomFontFallbackChars,
  computeNextTabX,
  findWinAnsiUnsupportedChars,
  getAnnotationRuns,
  measureSingleLineWithTabs,
  runsToPlainText,
  sanitizeAnnotationContent,
  sanitizePdfWinAnsiText,
  sanitizeTextForCustomFontDetailed,
  sanitizeTextForWinAnsiDetailed,
  serializeRunsToPdfRichTextXhtml,
  splitRunsIntoLines,
} from './richText';
import {
  TEXTBOX_MIN_SIZE_PT,
  computeTextboxBoxMetrics,
  getPdfRotationBasis,
  getTextboxDescenderBufferPt,
  getTextboxTopTrimPt,
  localBoxPointToPdf,
  normalizeAngleDeg,
  resolveRotatedBoxGeometry,
  resolveTextboxEffectiveFontSizePt,
} from './textboxLayout';

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function measurePdfStyledTextPt(
  text: string,
  font: PDFFont,
  sizePt: number,
  style: AnnotationStyle,
  fitScale = 1,
  includeTrailingLetterSpace = false
): number {
  if (!text) return 0;
  const scaleX = Math.max(0.1, (style.charScaleX ?? 100) / 100);
  const letterSp = (style.letterSpacing ?? 0) * fitScale;
  const wordSp = (style.wordSpacing ?? 0) * fitScale;
  const rawW = font.widthOfTextAtSize(text, sizePt);
  const spaceCount = (text.match(/ /g) || []).length;
  const charCount = includeTrailingLetterSpace ? text.length : Math.max(0, text.length - 1);
  return Math.max(0, rawW * scaleX + charCount * letterSp + spaceCount * wordSp);
}

function drawStyledPdfText(
  page: PDFPage,
  text: string,
  opts: Parameters<PDFPage['drawText']>[1],
  style: AnnotationStyle,
  fitScale = 1
): void {
  if (!text) return;
  const scaleX = Math.max(0.1, (style.charScaleX ?? 100) / 100);
  const letterSp = (style.letterSpacing ?? 0) * fitScale;
  const wordSp = (style.wordSpacing ?? 0) * fitScale;
  const needsTextState =
    Math.abs(scaleX - 1) > 1e-4 || Math.abs(letterSp) > 1e-4 || Math.abs(wordSp) > 1e-4;
  if (!needsTextState) {
    page.drawText(text, opts);
    return;
  }
  page.pushOperators(
    pushGraphicsState(),
    setCharacterSpacing(letterSp / scaleX),
    setWordSpacing(wordSp / scaleX),
    PDFOperator.of(PDFOperatorNames.SetTextHorizontalScaling, [PDFNumber.of(scaleX * 100)])
  );
  page.drawText(text, opts);
  page.pushOperators(
    setCharacterSpacing(0),
    setWordSpacing(0),
    PDFOperator.of(PDFOperatorNames.SetTextHorizontalScaling, [PDFNumber.of(100)]),
    popGraphicsState()
  );
}

export class PdfFlattenError extends Error {
  failingAnnotationId?: string;
  failingAnnotationType?: string;
  failingAnnotationPage?: number;
  failingTextSample?: string;
  failingCharCodes?: Array<{ char: string; codeHex: string; index: number }>;
  stepLogs: string[];

  constructor(
    message: string,
    opts: {
      cause?: unknown;
      annot?: PdfAnnotation;
      failingCharCodes?: Array<{ char: string; codeHex: string; index: number }>;
      stepLogs?: string[];
    }
  ) {
    super(message);
    this.name = 'PdfFlattenError';
    if (opts.cause instanceof Error && opts.cause.stack) {
      this.stack = `${this.name}: ${message}\nCaused by: ${opts.cause.stack}`;
    }
    if (opts.annot) {
      this.failingAnnotationId = opts.annot.id;
      this.failingAnnotationType = opts.annot.type;
      this.failingAnnotationPage = opts.annot.pageNumber;
      if (opts.annot.text) {
        this.failingTextSample = opts.annot.text.slice(0, 160);
      }
    }
    this.failingCharCodes = opts.failingCharCodes;
    this.stepLogs = opts.stepLogs || [];
  }
}

export const DEFAULT_DISTANCE_SCALE: DistanceScale = {
  paperValue: 1,
  paperUnit: 'in',
  realValue: 1,
  realUnit: 'in',
};

/**
 * Reorders selected annotations in the unified z-order stack (array index 0 = bottommost above PDF canvas,
 * last index = topmost). Move Up / Move Down step across same-page neighbors so single-step clicks
 * always produce visible z-order changes on the active page.
 */
export function reorderAnnotations(
  annotations: PdfAnnotation[],
  selectedIds: string[],
  direction: LayerDirection
): PdfAnnotation[] {
  if (selectedIds.length === 0 || annotations.length <= 1) return annotations;
  const selSet = new Set(selectedIds);
  const selectedItems = annotations.filter((a) => selSet.has(a.id));
  if (selectedItems.length === 0) return annotations;

  if (direction === 'front') {
    const rest = annotations.filter((a) => !selSet.has(a.id));
    return [...rest, ...selectedItems];
  }

  if (direction === 'back') {
    const rest = annotations.filter((a) => !selSet.has(a.id));
    return [...selectedItems, ...rest];
  }

  const next = [...annotations];
  const targetPages = new Set(selectedItems.map((a) => a.pageNumber));

  for (const pageNum of targetPages) {
    const pageIndices: number[] = [];
    for (let i = 0; i < next.length; i++) {
      if (next[i].pageNumber === pageNum) pageIndices.push(i);
    }

    if (direction === 'forward') {
      for (let k = pageIndices.length - 2; k >= 0; k--) {
        const idxA = pageIndices[k];
        const idxB = pageIndices[k + 1];
        if (selSet.has(next[idxA].id) && !selSet.has(next[idxB].id)) {
          const tmp = next[idxA];
          next[idxA] = next[idxB];
          next[idxB] = tmp;
        }
      }
    } else if (direction === 'backward') {
      for (let k = 1; k < pageIndices.length; k++) {
        const idxPrev = pageIndices[k - 1];
        const idxCurr = pageIndices[k];
        if (selSet.has(next[idxCurr].id) && !selSet.has(next[idxPrev].id)) {
          const tmp = next[idxPrev];
          next[idxPrev] = next[idxCurr];
          next[idxCurr] = tmp;
        }
      }
    }
  }

  return next;
}

function gcdInt(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

function formatFractionQty(
  val: number,
  precision: FractionPrecision
): { whole: number; num: number; den: number } {
  const denom = Number(precision);
  const totalTicks = Math.round(val * denom);
  const whole = Math.floor(totalTicks / denom);
  const remTicks = totalTicks % denom;
  if (remTicks === 0) return { whole, num: 0, den: 1 };
  const g = gcdInt(remTicks, denom);
  return { whole, num: remTicks / g, den: denom / g };
}

/**
 * Computes formatted real-world distance between two PDF-point coordinates (72 pt = 1 in)
 * using the configured paper-to-real scale and Measure formatting settings.
 */
export function computeScaledDistanceLabel(
  x1Pt: number,
  y1Pt: number,
  x2Pt: number,
  y2Pt: number,
  scaleCfg?: DistanceScale,
  legacyUnit?: DistanceUnit,
  measureSettings?: MeasureSettings
): string {
  const distPt = Math.hypot(x2Pt - x1Pt, y2Pt - y1Pt);
  const cfg: DistanceScale = scaleCfg || {
    paperValue: 1,
    paperUnit: legacyUnit && legacyUnit !== 'ft' && legacyUnit !== 'm' ? legacyUnit : 'in',
    realValue: 1,
    realUnit: legacyUnit || 'in',
  };

  let distPaper = distPt / 72; // default inches
  if (cfg.paperUnit === 'pt') distPaper = distPt;
  else if (cfg.paperUnit === 'mm') distPaper = (distPt / 72) * 25.4;
  else if (cfg.paperUnit === 'cm') distPaper = (distPt / 72) * 2.54;

  const safePaperVal = cfg.paperValue > 0 ? cfg.paperValue : 1;
  const safeRealVal = cfg.realValue > 0 ? cfg.realValue : 1;
  const realDist = (distPaper / safePaperVal) * safeRealVal;

  if (measureSettings?.displayMode === 'fraction') {
    const precision = measureSettings.fractionPrecision || '16';
    if (cfg.realUnit === 'ft') {
      const totalInches = Math.max(0, realDist * 12);
      if (precision === 'none') {
        let feet = Math.floor(totalInches / 12 + 1e-9);
        let remIn = Math.max(0, totalInches - feet * 12);
        if (remIn >= 11.99995) {
          feet += 1;
          remIn = 0;
        }
        const remStr = Number(remIn.toFixed(3));
        return `${feet}' ${remStr}"`;
      }
      const denom = Number(precision);
      const totalTicks = Math.round(totalInches * denom);
      const wholeInches = Math.floor(totalTicks / denom);
      const remTicks = totalTicks % denom;
      const feet = Math.floor(wholeInches / 12);
      const inches = wholeInches % 12;
      if (remTicks === 0) {
        return `${feet}' ${inches}"`;
      }
      const g = gcdInt(remTicks, denom);
      return `${feet}' ${inches} ${remTicks / g}/${denom / g}"`;
    }

    if (precision === 'none') {
      return `${Number(realDist.toFixed(4))} ${cfg.realUnit}`;
    }
    const { whole, num, den } = formatFractionQty(Math.max(0, realDist), precision);
    if (num === 0) return `${whole} ${cfg.realUnit}`;
    if (whole === 0) return `${num}/${den} ${cfg.realUnit}`;
    return `${whole} ${num}/${den} ${cfg.realUnit}`;
  }

  const decimals = cfg.realUnit === 'pt' ? 0 : cfg.realUnit === 'mm' ? 1 : 2;
  return `${realDist.toFixed(decimals)} ${cfg.realUnit}`;
}

function normalizeDeg(deg: number): 0 | 90 | 180 | 270 {
  const m = (((Math.round(deg / 90) * 90) % 360) + 360) % 360;
  if (m === 90 || m === 180 || m === 270) return m;
  return 0;
}

export function rotateNormalizedPoint(
  px: number,
  py: number,
  deg: number
): { x: number; y: number } {
  const d = normalizeDeg(deg);
  if (d === 90) return { x: 1 - py, y: px };
  if (d === 180) return { x: 1 - px, y: 1 - py };
  if (d === 270) return { x: py, y: 1 - px };
  return { x: px, y: py };
}

export function rotateNormalizedBox(
  x: number,
  y: number,
  width: number,
  height: number,
  deg: number
): { x: number; y: number; width: number; height: number } {
  const d = normalizeDeg(deg);
  if (d === 90) {
    return {
      x: Math.max(0, 1 - y - height),
      y: Math.max(0, x),
      width: height,
      height: width,
    };
  }
  if (d === 180) {
    return {
      x: Math.max(0, 1 - x - width),
      y: Math.max(0, 1 - y - height),
      width,
      height,
    };
  }
  if (d === 270) {
    return {
      x: Math.max(0, y),
      y: Math.max(0, 1 - x - width),
      width: height,
      height: width,
    };
  }
  return { x, y, width, height };
}

/**
 * Transforms all annotations on targetPages to align with a page rotation of deltaDegrees.
 */
export function rotateAnnotationsForPages(
  annotations: PdfAnnotation[],
  targetPages: number[],
  deltaDegrees: number,
  options?: {
    recalculateMeasureText?: boolean;
    defaultMeasureSettings?: MeasureSettings;
    pageDimensions?: Record<number, { width: number; height: number }>;
  }
): PdfAnnotation[] {
  const d = normalizeDeg(deltaDegrees);
  if (d === 0) return annotations;
  const pageSet = new Set(targetPages);
  const recalcMeasure = options?.recalculateMeasureText ?? true;

  return annotations.map((annot) => {
    if (!pageSet.has(annot.pageNumber)) return annot;
    const nextRotation = normalizeAngleDeg((annot.rotation || 0) + d);

    if (annot.type === 'line' || annot.type === 'arrow' || annot.type === 'distance') {
      const p1 = rotateNormalizedPoint(annot.x, annot.y, d);
      const p2 = rotateNormalizedPoint(
        annot.x2 ?? annot.x + annot.width,
        annot.y2 ?? annot.y + annot.height,
        d
      );

      let nextLockedAngle = annot.lockedTextAngleDeg;
      if (annot.type === 'distance') {
        if (recalcMeasure) {
          nextLockedAngle = undefined;
        } else {
          const dim = options?.pageDimensions?.[annot.pageNumber] || { width: 612, height: 792 };
          const x1Pt = annot.x * dim.width;
          const y1Pt = annot.y * dim.height;
          const x2Pt = (annot.x2 ?? annot.x + annot.width) * dim.width;
          const y2Pt = (annot.y2 ?? annot.y + annot.height) * dim.height;
          const mode = (
            annot.measureSettings ||
            options?.defaultMeasureSettings ||
            DEFAULT_MEASURE_SETTINGS
          ).textRotationMode;
          const prevAngle = computeMeasureTextAngleDeg(
            x1Pt,
            y1Pt,
            x2Pt,
            y2Pt,
            mode,
            annot.lockedTextAngleDeg
          );
          const rawNext = prevAngle + deltaDegrees;
          const wrapped = ((((rawNext + 180) % 360) + 360) % 360) - 180;
          nextLockedAngle = wrapped === -180 ? 180 : wrapped;
        }
      }

      return {
        ...annot,
        x: p1.x,
        y: p1.y,
        x2: p2.x,
        y2: p2.y,
        width: Math.max(0.01, Math.abs(p2.x - p1.x)),
        height: Math.max(0.01, Math.abs(p2.y - p1.y)),
        lockedTextAngleDeg: nextLockedAngle,
        rotation: nextRotation,
      };
    }

    const box = rotateNormalizedBox(annot.x, annot.y, annot.width, annot.height, d);
    const rotatedRects = annot.rects
      ? annot.rects.map((r) => rotateNormalizedBox(r.x, r.y, r.width, r.height, d))
      : undefined;
    const rotatedInkPaths = annot.inkPaths
      ? annot.inkPaths.map((path) => path.map((pt) => rotateNormalizedPoint(pt.x, pt.y, d)))
      : undefined;

    if (annot.type === 'callout' && annot.pointerX !== undefined && annot.pointerY !== undefined) {
      const ptr = rotateNormalizedPoint(annot.pointerX, annot.pointerY, d);
      return {
        ...annot,
        ...box,
        rects: rotatedRects,
        inkPaths: rotatedInkPaths,
        pointerX: ptr.x,
        pointerY: ptr.y,
        rotation: nextRotation,
      };
    }

    return {
      ...annot,
      ...box,
      rects: rotatedRects,
      inkPaths: rotatedInkPaths,
      rotation: nextRotation,
    };
  });
}

function hexToRgb(hex: string) {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) return rgb(0.15, 0.39, 0.92);
  const r = ((num >> 16) & 255) / 255;
  const g = ((num >> 8) & 255) / 255;
  const b = (num & 255) / 255;
  return rgb(r, g, b);
}

async function loadNormalizedPdfDocument(pdfBytes: Uint8Array): Promise<PDFDocument> {
  try {
    const doc = await PDFDocument.load(pdfBytes, {
      ignoreEncryption: false,
      throwOnInvalidObject: false,
      updateMetadata: false,
    });
    if (!doc.isEncrypted && doc.getPageCount() > 0) {
      return doc;
    }
  } catch {
    // Fall through to 3-Tier Sanitization Funnel
  }
  const { cleanPdfBytes } = await sanitizeAndNormalizePdf(pdfBytes);
  return PDFDocument.load(cleanPdfBytes, {
    ignoreEncryption: false,
    throwOnInvalidObject: false,
    updateMetadata: false,
  });
}

/**
 * Rotates specified 1-indexed pages by deltaDegrees (e.g. 90, -90, 180).
 */
export async function rotatePdfPages(
  pdfBytes: Uint8Array,
  pageNumbers: number[],
  deltaDegrees: number
): Promise<Uint8Array> {
  if (pageNumbers.length === 0 || deltaDegrees % 360 === 0) {
    return pdfBytes;
  }

  const desktop = getDesktopBridge();
  if (desktop?.rotatePdfPagesNative) {
    try {
      const nativeBytes = await desktop.rotatePdfPagesNative(pdfBytes, pageNumbers, deltaDegrees);
      if (nativeBytes && nativeBytes.byteLength > 0) {
        return nativeBytes;
      }
    } catch (err) {
      console.warn('[HezPDF] Native rotatePdfPages failed; falling back to pdf-lib:', err);
    }
  }

  const pdfDoc = await loadNormalizedPdfDocument(pdfBytes);
  const pages = pdfDoc.getPages();
  pageNumbers.forEach((pNum) => {
    const page = pages[pNum - 1];
    if (page) {
      const current = page.getRotation().angle;
      const next = (((current + deltaDegrees) % 360) + 360) % 360;
      page.setRotation(degrees(next));
    }
  });
  return pdfDoc.save({
    useObjectStreams: false,
    addDefaultPage: false,
    updateFieldAppearances: false,
  });
}

/**
 * Creates a new 1-page blank PDF in memory (defaults to US Letter 612 × 792 pt).
 */
export async function createBlankPdfBytes(
  widthPt = 612,
  heightPt = 792
): Promise<Uint8Array> {
  const safeWidth = Number.isFinite(widthPt) && widthPt > 0 ? widthPt : 612;
  const safeHeight = Number.isFinite(heightPt) && heightPt > 0 ? heightPt : 792;
  const doc = await PDFDocument.create();
  doc.addPage([safeWidth, safeHeight]);
  return doc.save({ useObjectStreams: false, updateFieldAppearances: false });
}

/**
 * Resizes a 0-indexed page in an existing PDF by updating its MediaBox/CropBox
 * via pdf-lib's page.setSize(widthPt, heightPt) while preserving orientation and content.
 */
export async function resizePdfPage(
  pdfBytes: Uint8Array,
  pageIndex: number,
  widthPt: number,
  heightPt: number
): Promise<Uint8Array> {
  const pdfDoc = await loadNormalizedPdfDocument(pdfBytes);
  const pages = pdfDoc.getPages();
  const page = pages[pageIndex];
  if (page && Number.isFinite(widthPt) && Number.isFinite(heightPt) && widthPt > 0 && heightPt > 0) {
    page.setSize(widthPt, heightPt);
    if (page.node.CropBox()) {
      const mediaBox = page.getMediaBox();
      page.setCropBox(mediaBox.x, mediaBox.y, widthPt, heightPt);
    }
  }
  return pdfDoc.save({
    useObjectStreams: false,
    addDefaultPage: false,
    updateFieldAppearances: false,
  });
}

/**
 * Inserts a blank page before or after the specified 1-indexed page number.
 */
export async function insertBlankPdfPage(
  pdfBytes: Uint8Array,
  targetPageNumber: number,
  position: 'before' | 'after',
  width = 612,
  height = 792
): Promise<Uint8Array> {
  const pdfDoc = await loadNormalizedPdfDocument(pdfBytes);
  const insertIndex = position === 'before' ? Math.max(0, targetPageNumber - 1) : targetPageNumber;
  pdfDoc.insertPage(insertIndex, [width, height]);
  return pdfDoc.save({ useObjectStreams: false, updateFieldAppearances: false });
}

/**
 * Merges all pages from an external PDF file into the active document at targetPageNumber.
 */
export async function mergeExternalPdf(
  pdfBytes: Uint8Array,
  externalBytes: Uint8Array,
  targetPageNumber: number,
  position: 'before' | 'after'
): Promise<{ bytes: Uint8Array; insertedCount: number }> {
  const targetDoc = await loadNormalizedPdfDocument(pdfBytes);
  const sourceDoc = await loadNormalizedPdfDocument(externalBytes);
  const indices = sourceDoc.getPageIndices();
  const copiedPages = await targetDoc.copyPages(sourceDoc, indices);

  let insertIndex = position === 'before' ? Math.max(0, targetPageNumber - 1) : targetPageNumber;
  copiedPages.forEach((page) => {
    targetDoc.insertPage(insertIndex, page);
    insertIndex += 1;
  });
  reconcileUntouchedWidgetsIntoAcroForm(targetDoc);

  return {
    bytes: await targetDoc.save({ useObjectStreams: false, updateFieldAppearances: false }),
    insertedCount: copiedPages.length,
  };
}

/**
 * Returns the page count of a PDF byte buffer without modifying its contents.
 */
export async function getPdfPageCount(pdfBytes: Uint8Array): Promise<number> {
  const doc = await loadNormalizedPdfDocument(pdfBytes);
  return doc.getPageCount();
}

/**
 * Merges one or more external PDF buffers sequentially starting at `insertAtPage` (1-indexed;
 * pass `1` to insert at start, or `targetPageCount + 1` to append at end).
 */
export async function mergeExternalPdfsAtPosition(
  pdfBytes: Uint8Array,
  externalFilesBytes: Uint8Array[],
  insertAtPage: number
): Promise<{
  bytes: Uint8Array;
  insertedCounts: number[];
  totalInserted: number;
  targetTotalBefore: number;
}> {
  const targetDoc = await loadNormalizedPdfDocument(pdfBytes);
  const targetTotalBefore = targetDoc.getPageCount();
  let insertIndex = Math.max(0, Math.min(targetTotalBefore, Math.floor(insertAtPage) - 1));

  const insertedCounts: number[] = [];
  let totalInserted = 0;

  for (const extBytes of externalFilesBytes) {
    const sourceDoc = await loadNormalizedPdfDocument(extBytes);
    const indices = sourceDoc.getPageIndices();
    const copiedPages = await targetDoc.copyPages(sourceDoc, indices);
    copiedPages.forEach((page) => {
      targetDoc.insertPage(insertIndex, page);
      insertIndex += 1;
    });
    insertedCounts.push(copiedPages.length);
    totalInserted += copiedPages.length;
  }
  reconcileUntouchedWidgetsIntoAcroForm(targetDoc);

  return {
    bytes: await targetDoc.save({ useObjectStreams: false, updateFieldAppearances: false }),
    insertedCounts,
    totalInserted,
    targetTotalBefore,
  };
}

function decodePdfDestName(obj: unknown): string | null {
  if (obj instanceof PDFString || obj instanceof PDFHexString || obj instanceof PDFName) {
    return obj.decodeText();
  }
  return null;
}

function resolveExplicitDestArray(
  context: PDFDocument['context'],
  destRaw: unknown
): PDFArray | null {
  const dest = destRaw instanceof PDFRef ? context.lookup(destRaw) : destRaw;
  if (dest instanceof PDFArray) {
    return dest;
  }
  if (dest instanceof PDFDict) {
    const inner = dest.get(PDFName.of('D'));
    const resolved = inner instanceof PDFRef ? context.lookup(inner) : inner;
    if (resolved instanceof PDFArray) {
      return resolved;
    }
  }
  return null;
}

function extractDestTargetPageRef(
  context: PDFDocument['context'],
  destRaw: unknown
): PDFRef | null {
  const arr = resolveExplicitDestArray(context, destRaw);
  if (!arr || arr.size() === 0) return null;
  const first = arr.get(0);
  return first instanceof PDFRef ? first : null;
}

function extractDestNamedKey(
  context: PDFDocument['context'],
  destRaw: unknown
): string | null {
  const dest = destRaw instanceof PDFRef ? context.lookup(destRaw) : destRaw;
  return decodePdfDestName(dest);
}

function getGoToActionDict(
  context: PDFDocument['context'],
  actionRaw: unknown
): PDFDict | null {
  const action = actionRaw instanceof PDFRef ? context.lookup(actionRaw) : actionRaw;
  if (!(action instanceof PDFDict)) return null;
  const s = context.lookup(action.get(PDFName.of('S')));
  if (s instanceof PDFName && s.decodeText() === 'GoTo') {
    return action;
  }
  return null;
}

function isDestPointingToDeleted(
  context: PDFDocument['context'],
  destRaw: unknown,
  deletedRefKeys: Set<string>,
  removedDestNames: Set<string>
): boolean {
  const targetRef = extractDestTargetPageRef(context, destRaw);
  if (targetRef && deletedRefKeys.has(targetRef.toString())) {
    return true;
  }
  const destName = extractDestNamedKey(context, destRaw);
  if (destName !== null && removedDestNames.has(destName)) {
    return true;
  }
  return false;
}

function isEntryTargetDead(
  context: PDFDocument['context'],
  dict: PDFDict,
  deletedRefKeys: Set<string>,
  removedDestNames: Set<string>
): boolean {
  const destRaw = dict.get(PDFName.of('Dest'));
  if (
    destRaw !== undefined &&
    isDestPointingToDeleted(context, destRaw, deletedRefKeys, removedDestNames)
  ) {
    return true;
  }
  const actionRaw = dict.get(PDFName.of('A'));
  if (actionRaw !== undefined) {
    const goToAction = getGoToActionDict(context, actionRaw);
    if (goToAction) {
      const actionDest = goToAction.get(PDFName.of('D'));
      if (
        actionDest !== undefined &&
        isDestPointingToDeleted(context, actionDest, deletedRefKeys, removedDestNames)
      ) {
        return true;
      }
    }
  }
  return false;
}

function isPushButtonWidget(
  context: PDFDocument['context'],
  annotDict: PDFDict
): boolean {
  let curr: PDFDict | undefined = annotDict;
  let ftName: string | null = null;
  let ffVal: number | null = null;
  const visited = new Set<PDFDict>();
  for (let depth = 0; depth < 8 && curr && !visited.has(curr); depth++) {
    visited.add(curr);
    if (ftName === null) {
      const ft = context.lookup(curr.get(PDFName.of('FT')));
      if (ft instanceof PDFName) {
        ftName = ft.decodeText();
      }
    }
    if (ffVal === null) {
      const ff = context.lookup(curr.get(PDFName.of('Ff')));
      if (ff instanceof PDFNumber) {
        ffVal = ff.asNumber();
      }
    }
    if (ftName !== null && ffVal !== null) break;
    const parentObj: unknown = context.lookup(curr.get(PDFName.of('Parent')));
    curr = parentObj instanceof PDFDict ? parentObj : undefined;
  }
  if (ftName !== 'Btn') return false;
  // Bit 17 (1 << 16 = 65536) is the Pushbutton flag in ISO 32000-1 Table 226.
  // Also treat any /FT /Btn widget carrying a /Dest or /GoTo /A as a navigation push-button.
  if (ffVal !== null && (ffVal & (1 << 16)) !== 0) return true;
  return (
    annotDict.get(PDFName.of('Dest')) !== undefined ||
    getGoToActionDict(context, annotDict.get(PDFName.of('A'))) !== null
  );
}

/**
 * Best-effort cleanup of dangling page references after `pdfDoc.removePage(...)`:
 * prunes named destinations, surviving `/Link` & push-button `/Widget` annotations,
 * `/AcroForm /Fields` referencing deleted pages, and `/Outlines` bookmark nodes.
 */
function pruneDeletedPageReferences(
  pdfDoc: PDFDocument,
  deletedRefKeys: Set<string>
): void {
  if (deletedRefKeys.size === 0) return;
  const context = pdfDoc.context;
  const catalog = pdfDoc.catalog;
  const removedDestNames = new Set<string>();
  const removedWidgetRefKeys = new Set<string>();

  // 1. Prune /Catalog /Dests (PDF 1.1 dict) and /Catalog /Names /Dests (name tree)
  try {
    const legacyDestsObj = context.lookup(catalog.get(PDFName.of('Dests')));
    if (legacyDestsObj instanceof PDFDict) {
      const keysToDelete: PDFName[] = [];
      for (const [keyName, val] of legacyDestsObj.entries()) {
        const targetRef = extractDestTargetPageRef(context, val);
        if (targetRef && deletedRefKeys.has(targetRef.toString())) {
          keysToDelete.push(keyName);
          removedDestNames.add(keyName.decodeText());
        }
      }
      for (const keyName of keysToDelete) {
        legacyDestsObj.delete(keyName);
      }
      if (legacyDestsObj.entries().length === 0) {
        catalog.delete(PDFName.of('Dests'));
      }
    }
  } catch (err) {
    console.warn('[HezPDF] Failed pruning /Catalog /Dests on delete:', err);
  }

  try {
    const namesDict = context.lookup(catalog.get(PDFName.of('Names')));
    if (namesDict instanceof PDFDict) {
      const destsTree = context.lookup(namesDict.get(PDFName.of('Dests')));
      if (destsTree instanceof PDFDict) {
        const visitedTreeNodes = new Set<PDFDict>();
        const pruneNameTreeNode = (
          node: PDFDict,
          isRoot: boolean
        ): {
          firstKey: PDFString | PDFHexString | null;
          lastKey: PDFString | PDFHexString | null;
          isEmpty: boolean;
        } => {
          if (visitedTreeNodes.has(node)) {
            return { firstKey: null, lastKey: null, isEmpty: true };
          }
          visitedTreeNodes.add(node);

          let firstKey: PDFString | PDFHexString | null = null;
          let lastKey: PDFString | PDFHexString | null = null;
          let hasAny = false;

          const namesArr = context.lookup(node.get(PDFName.of('Names')));
          if (namesArr instanceof PDFArray) {
            const filtered = PDFArray.withContext(context);
            let changed = false;
            for (let i = 0; i + 1 < namesArr.size(); i += 2) {
              const keyRaw = namesArr.get(i);
              const valRaw = namesArr.get(i + 1);
              const targetRef = extractDestTargetPageRef(context, valRaw);
              if (targetRef && deletedRefKeys.has(targetRef.toString())) {
                const decoded = decodePdfDestName(context.lookup(keyRaw));
                if (decoded !== null) removedDestNames.add(decoded);
                changed = true;
                continue;
              }
              filtered.push(keyRaw);
              filtered.push(valRaw);
              const keyResolved = context.lookup(keyRaw);
              if (keyResolved instanceof PDFString || keyResolved instanceof PDFHexString) {
                if (!firstKey) firstKey = keyResolved;
                lastKey = keyResolved;
              }
              hasAny = true;
            }
            if (changed) {
              if (filtered.size() > 0) {
                node.set(PDFName.of('Names'), filtered);
              } else {
                node.delete(PDFName.of('Names'));
              }
            }
          }

          const kidsArr = context.lookup(node.get(PDFName.of('Kids')));
          if (kidsArr instanceof PDFArray) {
            const keptKids = PDFArray.withContext(context);
            let changed = false;
            for (let i = 0; i < kidsArr.size(); i++) {
              const kidRaw = kidsArr.get(i);
              const kidObj = context.lookup(kidRaw);
              if (!(kidObj instanceof PDFDict)) {
                keptKids.push(kidRaw);
                hasAny = true;
                continue;
              }
              const res = pruneNameTreeNode(kidObj, false);
              if (res.isEmpty) {
                changed = true;
                continue;
              }
              keptKids.push(kidRaw);
              if (!firstKey && res.firstKey) firstKey = res.firstKey;
              if (res.lastKey) lastKey = res.lastKey;
              hasAny = true;
            }
            if (changed) {
              if (keptKids.size() > 0) {
                node.set(PDFName.of('Kids'), keptKids);
              } else {
                node.delete(PDFName.of('Kids'));
              }
            }
          }

          if (!hasAny) {
            node.delete(PDFName.of('Limits'));
            return { firstKey: null, lastKey: null, isEmpty: true };
          }
          if (!isRoot && firstKey && lastKey) {
            const limits = PDFArray.withContext(context);
            limits.push(firstKey);
            limits.push(lastKey);
            node.set(PDFName.of('Limits'), limits);
          }
          return { firstKey, lastKey, isEmpty: false };
        };

        const rootRes = pruneNameTreeNode(destsTree, true);
        if (rootRes.isEmpty) {
          namesDict.delete(PDFName.of('Dests'));
        }
      }
    }
  } catch (err) {
    console.warn('[HezPDF] Failed pruning /Catalog /Names /Dests on delete:', err);
  }

  // 2. Prune surviving pages' /Annots (/Link and push-button /Widget targeting deleted pages)
  try {
    const survivingPages = pdfDoc.getPages();
    for (const page of survivingPages) {
      const annotsArr = page.node.Annots();
      if (!(annotsArr instanceof PDFArray)) continue;
      for (let i = annotsArr.size() - 1; i >= 0; i--) {
        const entry = annotsArr.get(i);
        const annotDict = context.lookup(entry);
        if (!(annotDict instanceof PDFDict)) continue;
        const subtype = context.lookup(annotDict.get(PDFName.of('Subtype')));
        const subtypeName = subtype instanceof PDFName ? subtype.decodeText() : '';
        if (subtypeName === 'Link') {
          if (isEntryTargetDead(context, annotDict, deletedRefKeys, removedDestNames)) {
            annotsArr.remove(i);
          }
        } else if (subtypeName === 'Widget') {
          if (
            isPushButtonWidget(context, annotDict) &&
            isEntryTargetDead(context, annotDict, deletedRefKeys, removedDestNames)
          ) {
            if (entry instanceof PDFRef) {
              removedWidgetRefKeys.add(entry.toString());
            }
            annotsArr.remove(i);
          }
        }
      }
      if (annotsArr.size() === 0) {
        page.node.delete(PDFName.of('Annots'));
      }
    }
  } catch (err) {
    console.warn('[HezPDF] Failed pruning page /Annots on delete:', err);
  }

  // 3. Prune /Catalog /AcroForm /Fields (and nested /Kids) whose /P points to a deleted page
  try {
    const acroForm = context.lookup(catalog.get(PDFName.of('AcroForm')));
    if (acroForm instanceof PDFDict) {
      const fieldsArr = context.lookup(acroForm.get(PDFName.of('Fields')));
      if (fieldsArr instanceof PDFArray) {
        const visitedFieldArrs = new Set<PDFArray>();
        const pruneFieldArray = (arr: PDFArray): void => {
          if (visitedFieldArrs.has(arr)) return;
          visitedFieldArrs.add(arr);
          for (let i = arr.size() - 1; i >= 0; i--) {
            const entry = arr.get(i);
            const entryKey = entry instanceof PDFRef ? entry.toString() : null;
            if (entryKey && removedWidgetRefKeys.has(entryKey)) {
              arr.remove(i);
              continue;
            }
            const fieldDict = context.lookup(entry);
            if (!(fieldDict instanceof PDFDict)) continue;
            const pRef = fieldDict.get(PDFName.of('P'));
            if (pRef instanceof PDFRef && deletedRefKeys.has(pRef.toString())) {
              arr.remove(i);
              continue;
            }
            const kidsArr = context.lookup(fieldDict.get(PDFName.of('Kids')));
            if (kidsArr instanceof PDFArray && kidsArr.size() > 0) {
              pruneFieldArray(kidsArr);
              if (kidsArr.size() === 0) {
                arr.remove(i);
              }
            }
          }
        };
        pruneFieldArray(fieldsArr);
      }
    }
  } catch (err) {
    console.warn('[HezPDF] Failed pruning /AcroForm /Fields on delete:', err);
  }

  // 4. Clean /Catalog /Outlines: unlink dead leaves, strip /Dest & /A on dead parents with
  // surviving children, and recompute /First, /Last, /Prev, /Next, /Count.
  try {
    const outlinesRaw = catalog.get(PDFName.of('Outlines'));
    const outlinesDict = context.lookup(outlinesRaw);
    if (outlinesDict instanceof PDFDict) {
      const visitedOutlineNodes = new Set<string>();

      const cleanOutlineChildren = (
        parentRef: PDFRef | undefined,
        parentDict: PDFDict
      ): { totalVisibleCount: number; survivingDirectChildren: number } => {
        const directChildren: Array<{ ref: PDFRef; dict: PDFDict }> = [];
        let cursorRaw = parentDict.get(PDFName.of('First'));
        while (cursorRaw instanceof PDFRef) {
          const key = cursorRaw.toString();
          if (visitedOutlineNodes.has(key)) break;
          visitedOutlineNodes.add(key);
          const nodeObj = context.lookup(cursorRaw);
          if (!(nodeObj instanceof PDFDict)) break;
          directChildren.push({ ref: cursorRaw, dict: nodeObj });
          cursorRaw = nodeObj.get(PDFName.of('Next'));
        }

        const surviving: Array<{
          ref: PDFRef;
          dict: PDFDict;
          visibleSubtreeCount: number;
        }> = [];

        for (const child of directChildren) {
          const childRes = cleanOutlineChildren(child.ref, child.dict);
          const targetDead = isEntryTargetDead(
            context,
            child.dict,
            deletedRefKeys,
            removedDestNames
          );
          if (targetDead) {
            if (childRes.survivingDirectChildren === 0) {
              // Dead leaf entry: unlink it completely
              continue;
            }
            // Parent entry with surviving descendants: strip dead destination/action
            child.dict.delete(PDFName.of('Dest'));
            child.dict.delete(PDFName.of('A'));
          }

          let visibleSubtreeCount = 1;
          if (childRes.survivingDirectChildren === 0) {
            child.dict.delete(PDFName.of('First'));
            child.dict.delete(PDFName.of('Last'));
            child.dict.delete(PDFName.of('Count'));
          } else {
            const origCountObj = context.lookup(child.dict.get(PDFName.of('Count')));
            const origCount = origCountObj instanceof PDFNumber ? origCountObj.asNumber() : 0;
            const isClosed = origCount < 0;
            const nextCount = isClosed
              ? -childRes.totalVisibleCount
              : childRes.totalVisibleCount;
            child.dict.set(PDFName.of('Count'), PDFNumber.of(nextCount));
            visibleSubtreeCount = 1 + (isClosed ? 0 : childRes.totalVisibleCount);
          }

          surviving.push({
            ref: child.ref,
            dict: child.dict,
            visibleSubtreeCount,
          });
        }

        if (surviving.length === 0) {
          parentDict.delete(PDFName.of('First'));
          parentDict.delete(PDFName.of('Last'));
          parentDict.delete(PDFName.of('Count'));
          return { totalVisibleCount: 0, survivingDirectChildren: 0 };
        }

        parentDict.set(PDFName.of('First'), surviving[0].ref);
        parentDict.set(PDFName.of('Last'), surviving[surviving.length - 1].ref);
        for (let i = 0; i < surviving.length; i++) {
          const item = surviving[i];
          if (i === 0) {
            item.dict.delete(PDFName.of('Prev'));
          } else {
            item.dict.set(PDFName.of('Prev'), surviving[i - 1].ref);
          }
          if (i === surviving.length - 1) {
            item.dict.delete(PDFName.of('Next'));
          } else {
            item.dict.set(PDFName.of('Next'), surviving[i + 1].ref);
          }
          if (parentRef) {
            item.dict.set(PDFName.of('Parent'), parentRef);
          }
        }

        const totalVisibleCount = surviving.reduce((sum, s) => sum + s.visibleSubtreeCount, 0);
        return { totalVisibleCount, survivingDirectChildren: surviving.length };
      };

      const rootRes = cleanOutlineChildren(
        outlinesRaw instanceof PDFRef ? outlinesRaw : undefined,
        outlinesDict
      );
      if (rootRes.survivingDirectChildren === 0) {
        catalog.delete(PDFName.of('Outlines'));
      } else {
        outlinesDict.set(PDFName.of('Count'), PDFNumber.of(rootRes.totalVisibleCount));
      }
    }
  } catch (err) {
    console.warn('[HezPDF] Failed cleaning /Catalog /Outlines on delete:', err);
  }
}

function collectSourceNamedDests(sourceDoc: PDFDocument): Map<string, PDFArray> {
  const result = new Map<string, PDFArray>();
  const context = sourceDoc.context;
  const catalog = sourceDoc.catalog;

  try {
    const legacyDests = context.lookup(catalog.get(PDFName.of('Dests')));
    if (legacyDests instanceof PDFDict) {
      for (const [keyName, val] of legacyDests.entries()) {
        const arr = resolveExplicitDestArray(context, val);
        if (arr) {
          result.set(keyName.decodeText(), arr);
        }
      }
    }
  } catch {
    // ignore malformed legacy /Dests
  }

  try {
    const namesDict = context.lookup(catalog.get(PDFName.of('Names')));
    if (namesDict instanceof PDFDict) {
      const destsTree = context.lookup(namesDict.get(PDFName.of('Dests')));
      if (destsTree instanceof PDFDict) {
        const visited = new Set<PDFDict>();
        const walk = (node: PDFDict) => {
          if (visited.has(node)) return;
          visited.add(node);
          const namesArr = context.lookup(node.get(PDFName.of('Names')));
          if (namesArr instanceof PDFArray) {
            for (let i = 0; i + 1 < namesArr.size(); i += 2) {
              const nameStr = decodePdfDestName(context.lookup(namesArr.get(i)));
              const arr = resolveExplicitDestArray(context, namesArr.get(i + 1));
              if (nameStr !== null && arr) {
                result.set(nameStr, arr);
              }
            }
          }
          const kidsArr = context.lookup(node.get(PDFName.of('Kids')));
          if (kidsArr instanceof PDFArray) {
            for (let i = 0; i < kidsArr.size(); i++) {
              const kid = context.lookup(kidsArr.get(i));
              if (kid instanceof PDFDict) walk(kid);
            }
          }
        };
        walk(destsTree);
      }
    }
  } catch {
    // ignore malformed /Names /Dests
  }

  return result;
}

function cloneDestArrayWithTargetRef(
  destContext: PDFDocument['context'],
  srcContext: PDFDocument['context'],
  srcDestArr: PDFArray,
  newPageRef: PDFRef
): PDFArray {
  const outArr = PDFArray.withContext(destContext);
  outArr.push(newPageRef);
  for (let i = 1; i < srcDestArr.size(); i++) {
    const item = srcContext.lookup(srcDestArr.get(i));
    if (item instanceof PDFName) {
      outArr.push(PDFName.of(item.decodeText()));
    } else if (item instanceof PDFNumber) {
      outArr.push(PDFNumber.of(item.asNumber()));
    } else if (item === PDFNull) {
      outArr.push(PDFNull);
    } else if (item instanceof PDFBool) {
      outArr.push(item.asBoolean() ? PDFBool.True : PDFBool.False);
    } else if (item instanceof PDFString) {
      outArr.push(PDFString.of(item.decodeText()));
    } else if (item instanceof PDFHexString) {
      outArr.push(PDFHexString.of(item.asString()));
    } else {
      outArr.push(PDFNull);
    }
  }
  return outArr;
}

function remapExtractedPageLinks(
  sourceDoc: PDFDocument,
  outDoc: PDFDocument,
  validIndices: number[],
  copiedPages: PDFPage[]
): void {
  const srcPages = sourceDoc.getPages();
  const srcRefKeyToDestRef = new Map<string, PDFRef>();
  for (let k = 0; k < validIndices.length; k++) {
    const srcPage = srcPages[validIndices[k]];
    const destPage = copiedPages[k];
    if (srcPage?.ref && destPage?.ref) {
      srcRefKeyToDestRef.set(srcPage.ref.toString(), destPage.ref);
    }
  }
  if (srcRefKeyToDestRef.size === 0) return;

  const sourceNamedDests = collectSourceNamedDests(sourceDoc);
  const srcContext = sourceDoc.context;
  const destContext = outDoc.context;

  const resolveSourceDestToArray = (destRaw: unknown): PDFArray | null => {
    const explicit = resolveExplicitDestArray(srcContext, destRaw);
    if (explicit) return explicit;
    const named = extractDestNamedKey(srcContext, destRaw);
    if (named !== null) {
      return sourceNamedDests.get(named) ?? null;
    }
    return null;
  };

  for (let k = 0; k < validIndices.length; k++) {
    const srcPage = srcPages[validIndices[k]];
    const destPage = copiedPages[k];
    if (!srcPage || !destPage) continue;
    const srcAnnots = srcPage.node.Annots();
    const destAnnots = destPage.node.Annots();
    if (
      !(srcAnnots instanceof PDFArray) ||
      !(destAnnots instanceof PDFArray) ||
      srcAnnots.size() !== destAnnots.size()
    ) {
      continue;
    }

    for (let j = destAnnots.size() - 1; j >= 0; j--) {
      const srcAnnot = srcContext.lookup(srcAnnots.get(j));
      const destAnnot = destContext.lookup(destAnnots.get(j));
      if (!(srcAnnot instanceof PDFDict) || !(destAnnot instanceof PDFDict)) continue;
      const subtype = srcContext.lookup(srcAnnot.get(PDFName.of('Subtype')));
      if (!(subtype instanceof PDFName) || subtype.decodeText() !== 'Link') continue;

      const srcDestRaw = srcAnnot.get(PDFName.of('Dest'));
      const srcActionRaw = srcAnnot.get(PDFName.of('A'));
      const srcGoTo = srcActionRaw !== undefined ? getGoToActionDict(srcContext, srcActionRaw) : null;

      if (srcDestRaw !== undefined) {
        const resolvedArr = resolveSourceDestToArray(srcDestRaw);
        const targetRef = resolvedArr && resolvedArr.size() > 0 ? resolvedArr.get(0) : null;
        const newTargetRef =
          targetRef instanceof PDFRef ? srcRefKeyToDestRef.get(targetRef.toString()) : undefined;
        if (resolvedArr && newTargetRef) {
          const remappedDest = cloneDestArrayWithTargetRef(
            destContext,
            srcContext,
            resolvedArr,
            newTargetRef
          );
          destAnnot.set(PDFName.of('Dest'), remappedDest);
        } else {
          destAnnots.remove(j);
        }
      } else if (srcGoTo) {
        const srcGoToDest = srcGoTo.get(PDFName.of('D'));
        const resolvedArr =
          srcGoToDest !== undefined ? resolveSourceDestToArray(srcGoToDest) : null;
        const targetRef = resolvedArr && resolvedArr.size() > 0 ? resolvedArr.get(0) : null;
        const newTargetRef =
          targetRef instanceof PDFRef ? srcRefKeyToDestRef.get(targetRef.toString()) : undefined;
        if (resolvedArr && newTargetRef) {
          const remappedDest = cloneDestArrayWithTargetRef(
            destContext,
            srcContext,
            resolvedArr,
            newTargetRef
          );
          const freshAction = destContext.obj({
            Type: PDFName.of('Action'),
            S: PDFName.of('GoTo'),
            D: remappedDest,
          });
          destAnnot.set(PDFName.of('A'), freshAction);
        } else {
          destAnnots.remove(j);
        }
      }
    }

    if (destAnnots.size() === 0) {
      destPage.node.delete(PDFName.of('Annots'));
    }
  }
}

const INHERITABLE_PAGE_ATTR_NAMES = ['Resources', 'MediaBox', 'CropBox', 'Rotate'] as const;

function reorderPdfPagesInPlace(
  sourceDoc: PDFDocument,
  zeroIndices: number[]
): boolean {
  const context = sourceDoc.context;
  const pagesRootRef = sourceDoc.catalog.get(PDFName.of('Pages'));
  if (!(pagesRootRef instanceof PDFRef)) return false;
  const pagesRootDict = context.lookup(pagesRootRef);
  if (!(pagesRootDict instanceof PDFDict)) return false;

  const existingPages = sourceDoc.getPages();
  if (existingPages.length !== zeroIndices.length) return false;
  const pagesRootKey = pagesRootRef.toString();

  // Validate all pages have indirect PDFRefs before mutating anything
  for (let i = 0; i < zeroIndices.length; i++) {
    const page = existingPages[zeroIndices[i]];
    if (!page || !(page.ref instanceof PDFRef)) return false;
  }

  // If any page currently sits beneath an intermediate /Pages node, propagate inheritable
  // attributes (/Resources, /MediaBox, /CropBox, /Rotate) from intermediate ancestors before
  // reparenting the page directly under the root /Pages node.
  for (let i = 0; i < zeroIndices.length; i++) {
    const page = existingPages[zeroIndices[i]];
    const directParent = page.node.get(PDFName.of('Parent'));
    if (directParent instanceof PDFRef && directParent.toString() !== pagesRootKey) {
      const missingKeys = INHERITABLE_PAGE_ATTR_NAMES.filter(
        (k) => page.node.get(PDFName.of(k)) === undefined
      );
      if (missingKeys.length > 0) {
        const remaining = new Set<string>(missingKeys);
        let ancestorRaw: unknown = directParent;
        const visited = new Set<string>();
        while (ancestorRaw instanceof PDFRef && remaining.size > 0) {
          const key = ancestorRaw.toString();
          if (key === pagesRootKey || visited.has(key)) break;
          visited.add(key);
          const ancestorDict = context.lookup(ancestorRaw);
          if (!(ancestorDict instanceof PDFDict)) break;
          for (const attr of Array.from(remaining)) {
            const inheritedVal = ancestorDict.get(PDFName.of(attr));
            if (inheritedVal !== undefined) {
              page.node.set(PDFName.of(attr), inheritedVal);
              remaining.delete(attr);
            }
          }
          ancestorRaw = ancestorDict.get(PDFName.of('Parent'));
        }
      }
    }
  }

  const newKids = PDFArray.withContext(context);
  for (let i = 0; i < zeroIndices.length; i++) {
    const page = existingPages[zeroIndices[i]];
    page.node.set(PDFName.of('Parent'), pagesRootRef);
    newKids.push(page.ref);
  }

  pagesRootDict.set(PDFName.of('Kids'), newKids);
  pagesRootDict.set(PDFName.of('Count'), PDFNumber.of(zeroIndices.length));
  return true;
}

/**
 * Deletes specified 1-indexed pages from the document.
 */
export async function deletePdfPages(pdfBytes: Uint8Array, pageNumbers: number[]): Promise<Uint8Array> {
  const uniqueSortedDesc = Array.from(
    new Set(pageNumbers.map((n) => Math.floor(n)).filter((n) => Number.isFinite(n) && n >= 1))
  ).sort((a, b) => b - a);
  if (uniqueSortedDesc.length === 0) {
    return pdfBytes;
  }

  const desktop = getDesktopBridge();
  if (desktop?.deletePdfPagesNative) {
    try {
      const nativeBytes = await desktop.deletePdfPagesNative(pdfBytes, uniqueSortedDesc);
      if (nativeBytes && nativeBytes.byteLength > 0) {
        return nativeBytes;
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (/cannot delete all pages/i.test(errMsg)) {
        throw err;
      }
      console.warn('[HezPDF] Native deletePdfPages failed; falling back to pdf-lib:', err);
    }
  }

  const pdfDoc = await loadNormalizedPdfDocument(pdfBytes);
  const total = pdfDoc.getPageCount();
  const validSortedDesc = uniqueSortedDesc.filter((n) => n >= 1 && n <= total);

  if (validSortedDesc.length >= total) {
    throw new Error('Cannot delete all pages from the document.');
  }

  // Capture deleted page PDFRefs before removing them from the page tree
  const pagesBefore = pdfDoc.getPages();
  const deletedRefKeys = new Set<string>();
  for (const pNum of validSortedDesc) {
    const page = pagesBefore[pNum - 1];
    if (page?.ref) {
      deletedRefKeys.add(page.ref.toString());
    }
  }

  validSortedDesc.forEach((pNum) => {
    pdfDoc.removePage(pNum - 1);
  });

  pruneDeletedPageReferences(pdfDoc, deletedRefKeys);

  return pdfDoc.save({ useObjectStreams: false, updateFieldAppearances: false });
}

/**
 * Extracts specified 1-indexed pages into a standalone PDF document.
 */
export async function extractPdfPages(pdfBytes: Uint8Array, pageNumbers: number[]): Promise<Uint8Array> {
  const sourceDoc = await loadNormalizedPdfDocument(pdfBytes);
  const total = sourceDoc.getPageCount();
  const validIndices = Array.from(new Set(pageNumbers))
    .filter((n) => n >= 1 && n <= total)
    .sort((a, b) => a - b)
    .map((n) => n - 1);

  if (validIndices.length === 0) {
    throw new Error('No valid pages selected for extraction.');
  }

  const outDoc = await PDFDocument.create({ updateMetadata: false });
  const copied = await outDoc.copyPages(sourceDoc, validIndices);
  copied.forEach((p) => outDoc.addPage(p));
  try {
    remapExtractedPageLinks(sourceDoc, outDoc, validIndices, copied);
  } catch (err) {
    console.warn('[HezPDF] Failed remapping extracted page links; continuing with copied pages:', err);
  }
  reconcileUntouchedWidgetsIntoAcroForm(outDoc);
  return outDoc.save({ useObjectStreams: true, updateFieldAppearances: false });
}

/**
 * Reorders pages of a PDF document according to a complete 1-indexed permutation
 * (`newOrderOldPages[newIdx] = oldPageNumber`).
 */
export async function reorderPdfPages(
  pdfBytes: Uint8Array,
  newOrderOldPages: number[]
): Promise<Uint8Array> {
  if (newOrderOldPages.length === 0) {
    throw new Error('Invalid page permutation length.');
  }
  const seenFast = new Set<number>();
  const normalizedOrder: number[] = [];
  for (const oldPage of newOrderOldPages) {
    const p = Math.floor(oldPage);
    if (!Number.isFinite(p) || p < 1 || p > newOrderOldPages.length || seenFast.has(p)) {
      throw new Error('Invalid page permutation indices.');
    }
    seenFast.add(p);
    normalizedOrder.push(p);
  }

  const desktop = getDesktopBridge();
  if (desktop?.reorderPdfPagesNative) {
    try {
      const nativeBytes = await desktop.reorderPdfPagesNative(pdfBytes, normalizedOrder);
      if (nativeBytes && nativeBytes.byteLength > 0) {
        return nativeBytes;
      }
    } catch (err) {
      console.warn('[HezPDF] Native reorderPdfPages failed; falling back to pdf-lib:', err);
    }
  }

  const sourceDoc = await loadNormalizedPdfDocument(pdfBytes);
  const total = sourceDoc.getPageCount();
  if (newOrderOldPages.length !== total) {
    throw new Error('Invalid page permutation length.');
  }
  const seen = new Set<number>();
  const zeroIndices: number[] = [];
  for (const oldPage of newOrderOldPages) {
    const p = Math.floor(oldPage);
    if (p < 1 || p > total || seen.has(p)) {
      throw new Error('Invalid page permutation indices.');
    }
    seen.add(p);
    zeroIndices.push(p - 1);
  }

  // Prefer in-place /Pages /Kids reorder so /Outlines, /Names /Dests, and cross-page /Link
  // references remain intact in the web/pdf-lib fallback path.
  try {
    if (reorderPdfPagesInPlace(sourceDoc, zeroIndices)) {
      return await sourceDoc.save({ useObjectStreams: false, updateFieldAppearances: false });
    }
  } catch (err) {
    console.warn('[HezPDF] In-place reorderPdfPages failed; falling back to copyPages:', err);
  }

  const fallbackSource = await loadNormalizedPdfDocument(pdfBytes);
  const outDoc = await PDFDocument.create({ updateMetadata: false });
  const copied = await outDoc.copyPages(fallbackSource, zeroIndices);
  copied.forEach((p) => outDoc.addPage(p));
  reconcileUntouchedWidgetsIntoAcroForm(outDoc);
  return outDoc.save({ useObjectStreams: false, updateFieldAppearances: false });
}

function drawPdfLineCap(
  page: PDFPage,
  px: number,
  py: number,
  outwardAngle: number,
  cap: LineCapStyle | undefined,
  align: LineCapAlign | undefined,
  color: ReturnType<typeof rgb>,
  strokeWidth: number,
  opacity: number,
  pageRot = 0
) {
  if (!cap || cap === 'none') return;
  const resolvedAlign = resolveCapAlign(cap, align);
  const m = getCapMetrics(strokeWidth);
  const size = m.arrowLen;
  const cos = Math.cos(outwardAngle);
  const sin = Math.sin(outwardAngle);
  const toWorld = (lx: number, ly: number) => ({
    x: px + lx * cos - ly * sin,
    y: py + lx * sin + ly * cos,
  });

  switch (cap) {
    case 'closed-arrow': {
      const shiftX = resolvedAlign === 'center' ? size / 2 : 0;
      const tip = toWorld(shiftX, 0);
      const p1 = toWorld(-size + shiftX, -m.arrowHalfW);
      const p2 = toWorld(-size + shiftX, m.arrowHalfW);
      page.drawSvgPath(`M ${tip.x} ${tip.y} L ${p1.x} ${p1.y} L ${p2.x} ${p2.y} Z`, {
        color,
        opacity,
      });
      break;
    }
    case 'open-arrow': {
      const shiftX = resolvedAlign === 'center' ? size / 2 : 0;
      const tip = toWorld(shiftX, 0);
      const p1 = toWorld(-size + shiftX, -m.arrowHalfW);
      const p2 = toWorld(-size + shiftX, m.arrowHalfW);
      page.drawLine({ start: p1, end: tip, thickness: m.capSw, color, opacity });
      page.drawLine({ start: tip, end: p2, thickness: m.capSw, color, opacity });
      break;
    }
    case 'stealth-arrow': {
      const shiftX = resolvedAlign === 'center' ? size * 0.575 : 0;
      const tip = toWorld(shiftX, 0);
      const p1 = toWorld(-size * 1.15 + shiftX, -size * 0.5);
      const p2 = toWorld(-size * 0.72 + shiftX, 0);
      const p3 = toWorld(-size * 1.15 + shiftX, size * 0.5);
      page.drawSvgPath(`M ${tip.x} ${tip.y} L ${p1.x} ${p1.y} L ${p2.x} ${p2.y} L ${p3.x} ${p3.y} Z`, {
        color,
        opacity,
      });
      break;
    }
    case 'reverse-closed-arrow': {
      const shiftX = resolvedAlign === 'center' ? size / 2 : 0;
      const tip = toWorld(-size + shiftX, 0);
      const p1 = toWorld(shiftX, -m.arrowHalfW);
      const p2 = toWorld(shiftX, m.arrowHalfW);
      page.drawSvgPath(`M ${tip.x} ${tip.y} L ${p1.x} ${p1.y} L ${p2.x} ${p2.y} Z`, {
        color,
        opacity,
      });
      break;
    }
    case 'reverse-open-arrow': {
      const shiftX = resolvedAlign === 'center' ? size / 2 : 0;
      const tip = toWorld(-size + shiftX, 0);
      const p1 = toWorld(shiftX, -m.arrowHalfW);
      const p2 = toWorld(shiftX, m.arrowHalfW);
      page.drawLine({ start: p1, end: tip, thickness: m.capSw, color, opacity });
      page.drawLine({ start: tip, end: p2, thickness: m.capSw, color, opacity });
      break;
    }
    case 'reverse-stealth-arrow': {
      const shiftX = resolvedAlign === 'center' ? size * 0.575 : 0;
      const tip = toWorld(-size * 1.15 + shiftX, 0);
      const p1 = toWorld(shiftX, -size * 0.5);
      const p2 = toWorld(-size * 0.43 + shiftX, 0);
      const p3 = toWorld(shiftX, size * 0.5);
      page.drawSvgPath(`M ${tip.x} ${tip.y} L ${p1.x} ${p1.y} L ${p2.x} ${p2.y} L ${p3.x} ${p3.y} Z`, {
        color,
        opacity,
      });
      break;
    }
    case 'dot': {
      const cxOff = resolvedAlign === 'edge' ? -m.dotR : 0;
      const c = toWorld(cxOff, 0);
      page.drawCircle({
        x: c.x,
        y: c.y,
        size: m.dotR,
        color,
        opacity,
      });
      break;
    }
    case 'open-dot': {
      const cxOff = resolvedAlign === 'edge' ? -(m.openDotR + m.openDotSw / 2) : 0;
      const c = toWorld(cxOff, 0);
      page.drawCircle({
        x: c.x,
        y: c.y,
        size: m.openDotR,
        color: rgb(1, 1, 1),
        borderColor: color,
        borderWidth: m.openDotSw,
        opacity,
        borderOpacity: opacity,
      });
      break;
    }
    case 'square': {
      const s = m.squareSide / 2;
      const shiftX = resolvedAlign === 'edge' ? -s : 0;
      const p1 = toWorld(-s + shiftX, -s);
      const p2 = toWorld(s + shiftX, -s);
      const p3 = toWorld(s + shiftX, s);
      const p4 = toWorld(-s + shiftX, s);
      page.drawSvgPath(`M ${p1.x} ${p1.y} L ${p2.x} ${p2.y} L ${p3.x} ${p3.y} L ${p4.x} ${p4.y} Z`, {
        color,
        opacity,
      });
      break;
    }
    case 'diamond': {
      const d = m.diamondHalfLen;
      const w = m.diamondHalfW;
      const shiftX = resolvedAlign === 'edge' ? -d : 0;
      const p1 = toWorld(d + shiftX, 0);
      const p2 = toWorld(shiftX, w);
      const p3 = toWorld(-d + shiftX, 0);
      const p4 = toWorld(shiftX, -w);
      page.drawSvgPath(`M ${p1.x} ${p1.y} L ${p2.x} ${p2.y} L ${p3.x} ${p3.y} L ${p4.x} ${p4.y} Z`, {
        color,
        opacity,
      });
      break;
    }
    case 'tick': {
      const t = m.tickHalfLen;
      const shiftX = resolvedAlign === 'edge' ? -m.capSw / 2 : 0;
      const p1 = toWorld(shiftX, -t);
      const p2 = toWorld(shiftX, t);
      page.drawLine({
        start: p1,
        end: p2,
        thickness: m.capSw,
        color,
        opacity,
      });
      break;
    }
    case 'arch-slash': {
      const d = m.archHalfSpan;
      const shiftX = resolvedAlign === 'edge' ? -(m.capSw * Math.sqrt(2)) / 2 : 0;
      const p1 = toWorld(-d + shiftX, -d);
      const p2 = toWorld(d + shiftX, d);
      page.drawLine({
        start: p1,
        end: p2,
        thickness: m.capSw,
        color,
        opacity,
      });
      break;
    }
    case 'half-stroke': {
      const d = m.archHalfSpan;
      const shiftX = resolvedAlign === 'edge' ? -m.capSw / 2 : 0;
      const viewAngle = outwardAngle - (pageRot * Math.PI) / 180;
      const cosV = Math.cos(viewAngle);
      const flipSide = cosV > 1e-6 || (Math.abs(cosV) <= 1e-6 && Math.sin(viewAngle) > 0);
      const tailY = flipSide ? d : -d;
      const tip = toWorld(shiftX, 0);
      const tail = toWorld(-d + shiftX, tailY);
      page.drawLine({
        start: tail,
        end: tip,
        thickness: m.capSw,
        color,
        opacity,
        lineCap: PdfLineCapStyle.Round,
      });
      break;
    }
  }
}

/**
 * Draws flattened interactive annotations, drawings, textboxes, measurements,
 * checkmarks, form fields, and signatures directly onto an already-loaded PDFDocument
 * without performing extra PDFDocument.load() or pdfDoc.save() round-trips.
 */
export async function applyFlattenedAnnotationsToDoc(
  pdfDoc: PDFDocument,
  annotations: PdfAnnotation[],
  defaultMeasureSettings?: MeasureSettings,
  stepLogs?: string[],
  exportSanitizationOut?: ExportSanitizationSummary,
  options?: { tagAsHezOverlay?: boolean; defaultDistanceScale?: DistanceScale }
): Promise<void> {
  const log = (msg: string) => {
    if (stepLogs) stepLogs.push(`[${new Date().toISOString()}] ${msg}`);
  };

  log(`Flattening ${annotations.length} annotation(s) onto loaded PDFDocument`);
  const tagAsHezOverlay = Boolean(options?.tagAsHezOverlay);
  const defaultDistanceScale = options?.defaultDistanceScale;

  const helvetica = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const helveticaBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const helveticaOblique = await pdfDoc.embedFont(StandardFonts.HelveticaOblique);
  const helveticaBoldOblique = await pdfDoc.embedFont(StandardFonts.HelveticaBoldOblique);

  const times = await pdfDoc.embedFont(StandardFonts.TimesRoman);
  const timesBold = await pdfDoc.embedFont(StandardFonts.TimesRomanBold);
  const timesItalic = await pdfDoc.embedFont(StandardFonts.TimesRomanItalic);
  const timesBoldItalic = await pdfDoc.embedFont(StandardFonts.TimesRomanBoldItalic);

  const courier = await pdfDoc.embedFont(StandardFonts.Courier);
  const courierBold = await pdfDoc.embedFont(StandardFonts.CourierBold);
  const courierOblique = await pdfDoc.embedFont(StandardFonts.CourierOblique);
  const courierBoldOblique = await pdfDoc.embedFont(StandardFonts.CourierBoldOblique);

  log('Embedded standard PDF font families (Helvetica, Times, Courier)');

  // Embed custom / system TrueType & OpenType font subsets for flattened annotations via @pdf-lib/fontkit
  interface EmbeddedCustomFontMeta {
    font: PDFFont;
    missingChars: ReadonlySet<string>;
    isSubset: boolean;
    subsetChars: ReadonlySet<string>;
  }
  const customEmbeddedFonts = new Map<string, EmbeddedCustomFontMeta>();
  const customFontMetaByPdfFont = new WeakMap<
    PDFFont,
    { missingChars: ReadonlySet<string>; isSubset: boolean; subsetChars: ReadonlySet<string> }
  >();

  const canResolveDesktopFontSubset = Boolean(getDesktopBridge()?.resolveAnnotationFontSubset);

  const makeCustomFontFaceKey = (
    fontFamily?: string,
    fontWeight?: 'normal' | 'bold',
    fontStyle?: 'normal' | 'italic'
  ): string | null => {
    if (!fontFamily || isStandardPdfFontFamily(fontFamily)) return null;
    const primary = extractPrimaryFontFamilyName(fontFamily);
    if (!primary) return null;
    return `${primary.toLowerCase()}|${fontWeight === 'bold' ? '1' : '0'}|${
      fontStyle === 'italic' ? '1' : '0'
    }`;
  };

  const makeStandardUnicodeUpgradeKey = (
    fontFamily?: string,
    fontWeight?: 'normal' | 'bold',
    fontStyle?: 'normal' | 'italic'
  ): string | null => {
    if (!isStandardPdfFontFamily(fontFamily)) return null;
    const mapped = resolveStandardPdfUnicodeFallbackFamily(fontFamily);
    return `__std_unicode__|${mapped.toLowerCase()}|${fontWeight === 'bold' ? '1' : '0'}|${
      fontStyle === 'italic' ? '1' : '0'
    }`;
  };

  interface PendingCustomFontFace {
    family: string;
    bold: boolean;
    italic: boolean;
    chars: Set<string>;
  }
  const pendingCustomFaces = new Map<string, PendingCustomFontFace>();

  const recordCustomFaceChars = (
    style: Partial<AnnotationStyle>,
    rawText: string | null | undefined
  ) => {
    if (!rawText) return;
    let faceKey = makeCustomFontFaceKey(style.fontFamily, style.fontWeight, style.fontStyle);
    let primary = faceKey ? extractPrimaryFontFamilyName(style.fontFamily) : '';
    if (
      !faceKey &&
      isStandardPdfFontFamily(style.fontFamily) &&
      canResolveDesktopFontSubset &&
      !canEncodeWinAnsi(rawText)
    ) {
      faceKey = makeStandardUnicodeUpgradeKey(style.fontFamily, style.fontWeight, style.fontStyle);
      primary = resolveStandardPdfUnicodeFallbackFamily(style.fontFamily);
    }
    if (!faceKey || !primary) return;
    let entry = pendingCustomFaces.get(faceKey);
    if (!entry) {
      entry = {
        family: primary,
        bold: style.fontWeight === 'bold',
        italic: style.fontStyle === 'italic',
        chars: new Set<string>([' ']),
      };
      pendingCustomFaces.set(faceKey, entry);
    }
    const normalizedText = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').normalize('NFC');
    for (const ch of Array.from(normalizedText)) {
      if (ch === '\n' || ch === '\t') continue;
      entry.chars.add(ch);
    }
    for (const fbCh of collectCustomFontFallbackChars(normalizedText)) {
      entry.chars.add(fbCh);
    }
  };

  for (const a of annotations) {
    if (a.type === 'typewriter' || a.type === 'textbox' || a.type === 'callout') {
      if (a.runs && a.runs.length > 0 && runsToPlainText(a.runs) === (a.text || '')) {
        for (const run of a.runs) {
          recordCustomFaceChars({ ...a.style, ...(run.style || {}) }, run.text);
        }
      } else {
        recordCustomFaceChars(a.style, a.text);
      }
    } else if (a.type === 'form-textfield') {
      const hasRichTextRunsToFlatten =
        Boolean(a.formField?.richText) &&
        Array.isArray(a.runs) &&
        a.runs.some((r) => r.text.length > 0) &&
        !a.formField?.password &&
        !(
          Boolean(a.formField?.comb) &&
          (a.formField?.maxLength ?? 0) > 0 &&
          !a.formField?.multiline
        ) &&
        !(a.formField?.formatRule && a.formField.formatRule.kind !== 'none');
      if (hasRichTextRunsToFlatten && a.runs) {
        for (const run of a.runs) {
          recordCustomFaceChars({ ...a.style, ...(run.style || {}) }, run.text);
        }
      } else {
        const rawVal = a.text || a.formField?.defaultValue || '';
        recordCustomFaceChars(a.style, rawVal);
        if (a.formField?.password && rawVal) {
          recordCustomFaceChars(a.style, '*');
        } else if (rawVal && a.formField?.formatRule && a.formField.formatRule.kind !== 'none') {
          recordCustomFaceChars(a.style, formatFormFieldValue(rawVal, a.formField.formatRule));
        }
      }
    } else if (a.type === 'form-dropdown') {
      const rawVal = a.text || a.formField?.defaultValue || '';
      const opts = a.formField?.options || [];
      const matched = opts.find(
        (o) => (o.exportValue ?? o.label) === rawVal || o.label === rawVal
      );
      recordCustomFaceChars(a.style, matched ? matched.label : rawVal);
    } else if (a.type === 'form-listbox') {
      for (const opt of a.formField?.options || []) {
        recordCustomFaceChars(a.style, opt.label || opt.exportValue || '');
      }
    } else if (a.type === 'form-button') {
      recordCustomFaceChars(a.style, a.formField?.buttonCaption);
    }
  }

  if (pendingCustomFaces.size > 0) {
    const desktop = getDesktopBridge();
    if (desktop?.resolveAnnotationFontSubset) {
      pdfDoc.registerFontkit(fontkit);
      for (const [faceKey, face] of pendingCustomFaces.entries()) {
        const dedupedText = Array.from(face.chars).join('');
        if (!dedupedText) continue;
        try {
          const subsetRes = await desktop.resolveAnnotationFontSubset({
            family: face.family,
            bold: face.bold,
            italic: face.italic,
            text: dedupedText,
            allowPartial: true,
          });
          if (
            subsetRes &&
            Array.isArray(subsetRes.fontBytes) &&
            subsetRes.fontBytes.length > 0
          ) {
            const bytes = new Uint8Array(subsetRes.fontBytes);
            const embeddedFont = await pdfDoc.embedFont(bytes, { subset: false });
            const missingSet = new Set<string>(subsetRes.missingChars || []);
            const subsetChars = new Set<string>();
            for (const ch of face.chars) {
              if (!missingSet.has(ch)) {
                subsetChars.add(ch);
              }
            }
            const isSubset = Boolean(subsetRes.isSubset);
            customEmbeddedFonts.set(faceKey, {
              font: embeddedFont,
              missingChars: missingSet,
              isSubset,
              subsetChars,
            });
            customFontMetaByPdfFont.set(embeddedFont, {
              missingChars: missingSet,
              isSubset,
              subsetChars,
            });
            log(
              `Embedded custom annotation font: ${subsetRes.resolvedFamily} (${subsetRes.postScriptName}, ${bytes.length} bytes, subset=${subsetRes.isSubset})`
            );
          }
        } catch (fontErr) {
          log(
            `Custom font subset fallback to Standard 14 for "${face.family}" (bold=${face.bold}, italic=${face.italic}): ${
              fontErr instanceof Error ? fontErr.message : String(fontErr)
            }`
          );
        }
      }
    }
  }

  const pickPdfFont = (
    fontFamily?: string,
    fontWeight?: 'normal' | 'bold',
    fontStyle?: 'normal' | 'italic',
    textForRun?: string
  ): PDFFont => {
    const customKey = makeCustomFontFaceKey(fontFamily, fontWeight, fontStyle);
    if (customKey) {
      const customEntry = customEmbeddedFonts.get(customKey);
      if (customEntry) {
        return customEntry.font;
      }
    }

    if (
      textForRun &&
      isStandardPdfFontFamily(fontFamily) &&
      !canEncodeWinAnsi(textForRun)
    ) {
      const upgradeKey = makeStandardUnicodeUpgradeKey(fontFamily, fontWeight, fontStyle);
      if (upgradeKey) {
        const upgradeEntry = customEmbeddedFonts.get(upgradeKey);
        if (upgradeEntry) {
          return upgradeEntry.font;
        }
      }
    }

    const fam = (fontFamily || '').toLowerCase();
    const isBold = fontWeight === 'bold';
    const isItalic = fontStyle === 'italic';

    if (fam.includes('courier') || fam.includes('mono') || fam.includes('jetbrains')) {
      if (isBold && isItalic) return courierBoldOblique;
      if (isBold) return courierBold;
      if (isItalic) return courierOblique;
      return courier;
    }
    if (
      fam.includes('sans-serif') ||
      fam.includes('helvetica') ||
      fam.includes('arial') ||
      fam.includes('inter')
    ) {
      if (isBold && isItalic) return helveticaBoldOblique;
      if (isBold) return helveticaBold;
      if (isItalic) return helveticaOblique;
      return helvetica;
    }
    if (fam.includes('times') || fam.includes('georgia') || fam.includes('serif')) {
      if (isBold && isItalic) return timesBoldItalic;
      if (isBold) return timesBold;
      if (isItalic) return timesItalic;
      return times;
    }
    if (isBold && isItalic) return helveticaBoldOblique;
    if (isBold) return helveticaBold;
    if (isItalic) return helveticaOblique;
    return helvetica;
  };

  const getCustomFontMeta = (
    style: AnnotationStyle,
    textForRun?: string
  ): EmbeddedCustomFontMeta | null => {
    const key = makeCustomFontFaceKey(style.fontFamily, style.fontWeight, style.fontStyle);
    if (key) {
      return customEmbeddedFonts.get(key) ?? null;
    }
    if (
      textForRun &&
      isStandardPdfFontFamily(style.fontFamily) &&
      !canEncodeWinAnsi(textForRun)
    ) {
      const upgradeKey = makeStandardUnicodeUpgradeKey(
        style.fontFamily,
        style.fontWeight,
        style.fontStyle
      );
      if (upgradeKey) {
        return customEmbeddedFonts.get(upgradeKey) ?? null;
      }
    }
    return null;
  };

  const sanitizeFlattenedText = (
    input: string,
    font: PDFFont,
    expandTabs: boolean
  ): string => {
    const customMeta = customFontMetaByPdfFont.get(font);
    if (customMeta) {
      return sanitizeTextForCustomFontDetailed(input, {
        font,
        missingChars: customMeta.missingChars,
        isSubset: customMeta.isSubset,
        subsetChars: customMeta.subsetChars,
        preserveTabs: !expandTabs,
      }).text;
    }
    return sanitizePdfWinAnsiText(input, font, expandTabs);
  };

  const pages = pdfDoc.getPages();
  log(`PDF loaded successfully (${pages.length} page(s))`);

  const origContentRefsByPage = new Map<number, Set<string>>();
  if (tagAsHezOverlay) {
    const resolveObj = (v: unknown): unknown => {
      let curr = v;
      let guard = 0;
      while (curr instanceof PDFRef && guard < 8) {
        curr = pdfDoc.context.lookup(curr);
        guard++;
      }
      return curr;
    };
    const isHezOverlayObj = (v: unknown): boolean => {
      const resolved = resolveObj(v);
      if (!(resolved instanceof PDFStream)) return false;
      const flag = resolveObj(resolved.dict.get(PDFName.of('HezOverlay')));
      return flag === PDFBool.True || (flag instanceof PDFBool && flag.asBoolean());
    };

    // 1. Strip any previously written /HezOverlay streams across all pages so re-saving never stacks markups
    for (let pageIdx = 0; pageIdx < pages.length; pageIdx++) {
      const page = pages[pageIdx];
      const rawContents = page.node.get(PDFName.of('Contents'));
      if (!rawContents) continue;
      const resolvedContents = resolveObj(rawContents);
      if (resolvedContents instanceof PDFArray) {
        const kept: Array<ReturnType<PDFArray['get']>> = [];
        let strippedAny = false;
        for (let i = 0; i < resolvedContents.size(); i++) {
          const item = resolvedContents.get(i);
          if (isHezOverlayObj(item)) {
            strippedAny = true;
            continue;
          }
          kept.push(item);
        }
        if (strippedAny) {
          if (kept.length === 0) {
            page.node.delete(PDFName.of('Contents'));
          } else {
            page.node.set(PDFName.of('Contents'), pdfDoc.context.obj(kept));
          }
        }
      } else if (isHezOverlayObj(rawContents)) {
        page.node.delete(PDFName.of('Contents'));
      }
    }

    // 2. Normalize targeted pages' /Contents to a PDFArray of PDFRefs and record pre-existing refs
    const targetedPageIndices = new Set<number>();
    for (const a of annotations) {
      const idx = a.pageNumber - 1;
      if (idx >= 0 && idx < pages.length) targetedPageIndices.add(idx);
    }
    for (const pageIdx of targetedPageIndices) {
      const page = pages[pageIdx];
      const rawContents = page.node.get(PDFName.of('Contents'));
      if (rawContents instanceof PDFStream) {
        const registered = pdfDoc.context.register(rawContents);
        page.node.set(PDFName.of('Contents'), pdfDoc.context.obj([registered]));
      }
      page.node.normalize();
      const origRefs = new Set<string>();
      const normalizedContents = page.node.Contents();
      if (normalizedContents instanceof PDFArray) {
        for (let i = 0; i < normalizedContents.size(); i++) {
          const item = normalizedContents.get(i);
          if (item instanceof PDFRef) {
            origRefs.add(item.toString());
          }
        }
      }
      origContentRefsByPage.set(pageIdx, origRefs);
    }
  }

  for (let annotIdx = 0; annotIdx < annotations.length; annotIdx++) {
    const rawAnnot = annotations[annotIdx];
    const page = pages[rawAnnot.pageNumber - 1];
    if (!page) {
      log(`Skipping annotation ${rawAnnot.id} (${rawAnnot.type}): page ${rawAnnot.pageNumber} out of range`);
      continue;
    }

    try {
      const mediaBox = page.getMediaBox();
      const fallbackSize = page.getSize();
      const mediaX = Number.isFinite(mediaBox.x) ? mediaBox.x : 0;
      const mediaY = Number.isFinite(mediaBox.y) ? mediaBox.y : 0;
      const mediaW =
        Number.isFinite(mediaBox.width) && mediaBox.width > 0
          ? mediaBox.width
          : fallbackSize.width;
      const mediaH =
        Number.isFinite(mediaBox.height) && mediaBox.height > 0
          ? mediaBox.height
          : fallbackSize.height;
      let cropX = mediaX;
      let cropY = mediaY;
      let pw = mediaW;
      let ph = mediaH;
      try {
        const rawCrop = page.getCropBox();
        if (
          rawCrop &&
          Number.isFinite(rawCrop.x) &&
          Number.isFinite(rawCrop.y) &&
          Number.isFinite(rawCrop.width) &&
          Number.isFinite(rawCrop.height) &&
          rawCrop.width > 0 &&
          rawCrop.height > 0
        ) {
          const cMinX = Math.max(mediaX, rawCrop.x);
          const cMinY = Math.max(mediaY, rawCrop.y);
          const cMaxX = Math.min(mediaX + mediaW, rawCrop.x + rawCrop.width);
          const cMaxY = Math.min(mediaY + mediaH, rawCrop.y + rawCrop.height);
          if (cMaxX - cMinX > 0.5 && cMaxY - cMinY > 0.5) {
            cropX = cMinX;
            cropY = cMinY;
            pw = cMaxX - cMinX;
            ph = cMaxY - cMinY;
          }
        }
      } catch {
        // Fall back safely to MediaBox when CropBox is missing/invalid
      }
      const pageRot = normalizeDeg(page.getRotation().angle);
      const rawCwRot = normalizeAngleDeg(rawAnnot.rotation || 0);
      // Relative CW rotation vs raw CropBox/MediaBox, converted to pdf-lib CCW degrees
      const relCw = normalizeAngleDeg(rawCwRot - pageRot);
      const ccwDeg = normalizeAngleDeg(-relCw);

      // Map displayed rotated-viewport normalized coords back to raw unrotated CropBox coords if rotated
      let annot =
        pageRot === 0
          ? rawAnnot
          : rotateAnnotationsForPages([rawAnnot], [rawAnnot.pageNumber], -pageRot)[0];

      // Stage 3 Export Safety Net: ensure annotation text, runs, and default values are valid for their target PDF font
      if (annot.text || (annot.runs && annot.runs.length > 0) || annot.formField?.defaultValue) {
        const origPreview = (annot.text || annot.formField?.defaultValue || '').slice(0, 120);
        const contentSan = sanitizeAnnotationContent(
          annot,
          (st, txt) => pickPdfFont(st.fontFamily, st.fontWeight, st.fontStyle, txt),
          getCustomFontMeta
        );
        let defaultValSanReport: ReturnType<typeof sanitizeTextForWinAnsiDetailed> | null = null;
        let nextDefaultVal = annot.formField?.defaultValue;
        if (
          (annot.type === 'form-textfield' ||
            annot.type === 'form-dropdown' ||
            annot.type === 'form-listbox') &&
          !annot.text &&
          annot.formField?.defaultValue
        ) {
          const baseCustomMeta = getCustomFontMeta(annot.style, annot.formField.defaultValue);
          if (baseCustomMeta) {
            defaultValSanReport = sanitizeTextForCustomFontDetailed(annot.formField.defaultValue, {
              font: baseCustomMeta.font,
              missingChars: baseCustomMeta.missingChars,
              isSubset: baseCustomMeta.isSubset,
              subsetChars: baseCustomMeta.subsetChars,
              preserveTabs: true,
            });
          } else {
            const baseFont = pickPdfFont(
              annot.style.fontFamily,
              annot.style.fontWeight,
              annot.style.fontStyle,
              annot.formField.defaultValue
            );
            defaultValSanReport = sanitizeTextForWinAnsiDetailed(annot.formField.defaultValue, {
              font: baseFont,
              preserveTabs: true,
            });
          }
          if (defaultValSanReport.changed) {
            nextDefaultVal = defaultValSanReport.text;
          }
        }

        if (contentSan.changed || (defaultValSanReport && defaultValSanReport.changed)) {
          annot = {
            ...annot,
            text: contentSan.text,
            runs: contentSan.runs,
            ...(annot.formField && nextDefaultVal !== annot.formField.defaultValue
              ? { formField: { ...annot.formField, defaultValue: nextDefaultVal } }
              : {}),
          };
        }

        const outliers = [
          ...contentSan.report.strippedOutliers,
          ...(defaultValSanReport?.strippedOutliers || []),
        ];
        const fallbacks = [
          ...contentSan.report.diacriticFallbacks,
          ...(defaultValSanReport?.diacriticFallbacks || []),
        ];
        const ctrlCount =
          contentSan.report.strippedControlCount + (defaultValSanReport?.strippedControlCount || 0);
        const typoCount =
          contentSan.report.typographicNormalizedCount +
          (defaultValSanReport?.typographicNormalizedCount || 0);

        if (exportSanitizationOut) {
          exportSanitizationOut.totalTypographicNormalized += typoCount;
          if (outliers.length > 0 || fallbacks.length > 0 || ctrlCount > 0) {
            exportSanitizationOut.totalAffectedAnnotations += 1;
            exportSanitizationOut.totalStrippedControls += ctrlCount;
            for (const o of outliers) {
              if (!exportSanitizationOut.allStrippedOutliers.includes(o)) {
                exportSanitizationOut.allStrippedOutliers.push(o);
              }
            }
            for (const f of fallbacks) {
              if (
                !exportSanitizationOut.allDiacriticFallbacks.some(
                  (x) => x.from === f.from && x.to === f.to
                )
              ) {
                exportSanitizationOut.allDiacriticFallbacks.push(f);
              }
            }
            const uniqueEntryOutliers = Array.from(new Set(outliers));
            const uniqueEntryFallbacks = fallbacks.filter(
              (f, idx, arr) =>
                arr.findIndex((x) => x.from === f.from && x.to === f.to) === idx
            );
            exportSanitizationOut.entries.push({
              annotationId: rawAnnot.id,
              annotationType: rawAnnot.type,
              pageNumber: rawAnnot.pageNumber,
              originalSample: origPreview,
              cleanedSample: (contentSan.text || nextDefaultVal || '').slice(0, 120),
              strippedOutliers: uniqueEntryOutliers,
              diacriticFallbacks: uniqueEntryFallbacks,
              strippedControlCount: ctrlCount,
              typographicNormalizedCount: typoCount,
            });
            log(
              `Stage 3 export sanitization on ${rawAnnot.type} (p.${rawAnnot.pageNumber}): stripped=[${uniqueEntryOutliers.join(', ')}] fallbacks=[${uniqueEntryFallbacks.map((f) => `${f.from}->${f.to}`).join(', ')}] controls=${ctrlCount}`
            );
          }
        }
      }

      const x = cropX + annot.x * pw;
      const w = annot.width * pw;
      const h = annot.height * ph;
      // Top-left normalized y -> PDF bottom-left y inside visible CropBox
      const topY = cropY + ph - annot.y * ph;
      const bottomY = topY - h;

    const hasStroke = Boolean(annot.style.strokeColor && annot.style.strokeColor !== 'transparent');
    const strokeColor = hexToRgb(hasStroke ? annot.style.strokeColor : '#2563EB');
    const hasFill = Boolean(annot.style.fillColor && annot.style.fillColor !== 'transparent');
    const fillColor = hexToRgb(hasFill ? annot.style.fillColor : '#FFF300');
    const textColor = hexToRgb(annot.style.textColor || '#0F172A');
    const opacity = annot.style.opacity ?? 1;
    const borderOp = (annot.style.borderOpacity ?? 1) * opacity;
    const defaultFillOp =
      annot.type === 'rect'
        ? 1
        : annot.type === 'oval' || annot.type === 'cloud'
        ? 0.35
        : annot.type === 'textbox'
        ? 1
        : annot.type === 'callout'
        ? 0.95
        : annot.type === 'form-textfield'
        ? 0.88
        : annot.type === 'image-stamp'
        ? 1
        : annot.type === 'area-highlight' || annot.type === 'highlight'
        ? 1
        : 0;
    const fillOp = (annot.style.fillOpacity ?? defaultFillOp) * opacity;
    const textOp = (annot.style.textOpacity ?? 1) * opacity;
    const strokeWidth = annot.style.strokeWidth ?? 2;
    const borderDashArray = getPdfDashArray(annot.style.lineStyle, strokeWidth);
    const baseFontSize = annot.style.fontSize || 12;
    const isSupOrSub =
      annot.style.textScript === 'superscript' || annot.style.textScript === 'subscript';
    const fontSize = isSupOrSub ? Math.max(4, baseFontSize * 0.72) : baseFontSize;
    const activePdfFont = pickPdfFont(
      annot.style.fontFamily,
      annot.style.fontWeight,
      annot.style.fontStyle
    );

    switch (annot.type) {
      case 'highlight':
      case 'area-highlight': {
        const bgOp = Math.max(0, Math.min(1, fillOp));
        const textOverlayOp = Math.max(
          0,
          Math.min(1, (annot.style.highlightTextOpacity ?? 0) * opacity)
        );
        const drawHighlightRect = (rx: number, ry: number, rw: number, rh: number) => {
          if (bgOp > 0.001) {
            page.drawRectangle({
              x: rx,
              y: ry,
              width: Math.max(4, rw),
              height: Math.max(4, rh),
              color: fillColor,
              opacity: bgOp,
              blendMode: BlendMode.Multiply,
            });
          }
          if (textOverlayOp > 0.001) {
            page.drawRectangle({
              x: rx,
              y: ry,
              width: Math.max(4, rw),
              height: Math.max(4, rh),
              color: fillColor,
              opacity: textOverlayOp,
              blendMode: BlendMode.Normal,
            });
          }
        };
        if (annot.rects && annot.rects.length > 0) {
          annot.rects.forEach((r) => {
            const rx = cropX + r.x * pw;
            const rw = r.width * pw;
            const rh = r.height * ph;
            const rBottomY = cropY + ph - r.y * ph - rh;
            drawHighlightRect(rx, rBottomY, rw, rh);
          });
        } else {
          drawHighlightRect(x, bottomY, w, h);
        }
        break;
      }

      case 'rect':
      case 'cloud': {
        page.drawRectangle({
          x,
          y: bottomY,
          width: Math.max(4, w),
          height: Math.max(4, h),
          borderColor: hasStroke && borderOp > 0 && strokeWidth > 0 ? strokeColor : undefined,
          borderWidth: hasStroke && borderOp > 0 ? strokeWidth : 0,
          borderDashArray,
          borderOpacity: hasStroke ? borderOp : 0,
          color: hasFill && fillOp > 0 ? fillColor : undefined,
          opacity: hasFill && fillOp > 0 ? fillOp : undefined,
        });
        break;
      }

      case 'oval': {
        page.drawEllipse({
          x: x + w / 2,
          y: bottomY + h / 2,
          xScale: Math.max(2, w / 2),
          yScale: Math.max(2, h / 2),
          borderColor: hasStroke && borderOp > 0 && strokeWidth > 0 ? strokeColor : undefined,
          borderWidth: hasStroke && borderOp > 0 ? strokeWidth : 0,
          borderDashArray,
          borderOpacity: hasStroke ? borderOp : 0,
          color: hasFill && fillOp > 0 ? fillColor : undefined,
          opacity: hasFill && fillOp > 0 ? fillOp : undefined,
        });
        break;
      }

      case 'line':
      case 'arrow':
      case 'distance': {
        const x1 = cropX + annot.x * pw;
        const y1 = cropY + ph - annot.y * ph;
        const x2 = cropX + (annot.x2 ?? annot.x + annot.width) * pw;
        const y2 = cropY + ph - (annot.y2 ?? annot.y + annot.height) * ph;

        const startCap: LineCapStyle = annot.style.lineStartCap || (annot.type === 'distance' ? 'half-stroke' : 'none');
        const endCap: LineCapStyle =
          annot.style.lineEndCap ||
          (annot.type === 'arrow' ? 'closed-arrow' : annot.type === 'distance' ? 'half-stroke' : 'none');
        const startAlign = annot.style.lineStartCapAlign;
        const endAlign = annot.style.lineEndCapAlign;

        const clipped = computeClippedLineEndpoints(
          x1,
          y1,
          x2,
          y2,
          startCap,
          startAlign,
          endCap,
          endAlign,
          strokeWidth
        );

        page.drawLine({
          start: { x: clipped.sx1, y: clipped.sy1 },
          end: { x: clipped.sx2, y: clipped.sy2 },
          thickness: strokeWidth,
          dashArray: borderDashArray,
          color: strokeColor,
          opacity: borderOp,
        });

        const forwardAngle = Math.atan2(y2 - y1, x2 - x1);
        drawPdfLineCap(page, x1, y1, forwardAngle + Math.PI, startCap, startAlign, strokeColor, strokeWidth, borderOp, pageRot);
        drawPdfLineCap(page, x2, y2, forwardAngle, endCap, endAlign, strokeColor, strokeWidth, borderOp, pageRot);

        if (annot.type === 'distance') {
          const mSettings = annot.measureSettings || defaultMeasureSettings || DEFAULT_MEASURE_SETTINGS;
          const rawLabel = computeScaledDistanceLabel(
            x1,
            y1,
            x2,
            y2,
            annot.distanceScale || defaultDistanceScale,
            annot.distanceUnit,
            mSettings
          );
          const label = sanitizePdfWinAnsiText(rawLabel, courierBold, true);
          const midX = (x1 + x2) / 2;
          const midY = (y1 + y2) / 2;

          // Compute exact screen-space text angle (using displayed viewport coords)
          const rawPw = pageRot === 90 || pageRot === 270 ? ph : pw;
          const rawPh = pageRot === 90 || pageRot === 270 ? pw : ph;
          const svgDeg = computeMeasureTextAngleDeg(
            rawAnnot.x * rawPw,
            rawAnnot.y * rawPh,
            (rawAnnot.x2 ?? rawAnnot.x + rawAnnot.width) * rawPw,
            (rawAnnot.y2 ?? rawAnnot.y + rawAnnot.height) * rawPh,
            mSettings.textRotationMode,
            rawAnnot.lockedTextAngleDeg
          );
          const pdfCcwDeg = pageRot - svgDeg;
          const rad = (pdfCcwDeg * Math.PI) / 180;
          const cosR = Math.cos(rad);
          const sinR = Math.sin(rad);

          const labelFontSize = Math.max(4, mSettings.fontSize || annot.style.fontSize || 12);
          const textW = courierBold.widthOfTextAtSize(label, labelFontSize);
          const padX = Math.max(4, labelFontSize * 0.45);
          const boxW = Math.max(labelFontSize * 3, textW + padX * 2);
          const boxH = Math.max(12, labelFontSize * 1.45);

          const bx = midX + (-boxW / 2) * cosR - (-boxH / 2) * sinR;
          const by = midY + (-boxW / 2) * sinR + (-boxH / 2) * cosR;
          page.drawRectangle({
            x: bx,
            y: by,
            width: boxW,
            height: boxH,
            color: rgb(1, 1, 1),
            borderColor: strokeColor,
            borderWidth: 0.75,
            rotate: degrees(pdfCcwDeg),
          });

          const tx = midX + (-textW / 2) * cosR - (-labelFontSize * 0.32) * sinR;
          const ty = midY + (-textW / 2) * sinR + (-labelFontSize * 0.32) * cosR;
          page.drawText(label, {
            x: tx,
            y: ty,
            size: labelFontSize,
            font: courierBold,
            color: strokeColor,
            rotate: degrees(pdfCcwDeg),
          });
        }
        break;
      }

      case 'typewriter': {
        const recordTwLayoutWarning = (
          reason: ExportLayoutWarning['reason'],
          message: string
        ) => {
          log(`Layout notice (${rawAnnot.type}, p.${rawAnnot.pageNumber}, id=${rawAnnot.id}): ${message}`);
          if (!exportSanitizationOut) return;
          if (!exportSanitizationOut.layoutWarnings) {
            exportSanitizationOut.layoutWarnings = [];
          }
          if (
            !exportSanitizationOut.layoutWarnings.some(
              (lw) => lw.annotationId === rawAnnot.id && lw.reason === reason
            )
          ) {
            exportSanitizationOut.layoutWarnings.push({
              annotationId: rawAnnot.id,
              annotationType: rawAnnot.type,
              pageNumber: rawAnnot.pageNumber,
              reason,
              message,
            });
          }
        };

        const twBorderPt =
          hasStroke && borderOp > 0 && strokeWidth > 0 ? getTypewriterBorderPt(annot.style) : 0;
        const twPadPt = getTypewriterPaddingPt(annot.style);
        const padX = twBorderPt + twPadPt;
        const padY = twBorderPt + twPadPt;
        const outerSpanW = ccwDeg === 90 || ccwDeg === 270 ? h : w;
        const outerSpanH = ccwDeg === 90 || ccwDeg === 270 ? w : h;

        const twAutoShrink = isTypewriterAutoShrinkEnabled(annot);
        const fitScale = computeTypewriterFitScale(annot, outerSpanW, outerSpanH);
        const effFontSize = fontSize * fitScale;
        const rawRuns = getAnnotationRuns(annot);
        const align = annot.style.textAlign || annot.textAlign || 'left';
        const vAlign = annot.style.verticalAlign || 'top';
        const lhRatio = Math.max(0.8, annot.style.lineHeight ?? 1);
        const indentPt = (annot.style.textIndentLevel ?? 0) * 14 * fitScale;
        const spaceBeforePt = (annot.style.spaceBefore ?? 0) * fitScale;
        const spaceAfterPt = (annot.style.spaceAfter ?? 0) * fitScale;
        const runLines = splitRunsIntoLines(rawRuns);

        const tabStopWidth = Math.max(
          1,
          measurePdfStyledTextPt(' ', activePdfFont, effFontSize, annot.style, fitScale) * 4
        );

        interface PreparedTabSubSeg {
          isTab: boolean;
          text: string;
          segStyle: AnnotationStyle;
          segPdfFont: PDFFont;
          segBaseSize: number;
          segSize: number;
          segW: number;
        }

        interface PreparedTypewriterLine {
          segs: PreparedTabSubSeg[];
          totalLineW: number;
          lineH: number;
          baselineOff: number;
          lineMaxBasePt: number;
          lineFontFam?: string;
          lineFontWeight?: 'normal' | 'bold';
          lineFontStyle?: 'normal' | 'italic';
        }

        const buildTypewriterLineSegs = (
          lineRuns: ReturnType<typeof getAnnotationRuns>
        ): PreparedTypewriterLine => {
          const segs: PreparedTabSubSeg[] = [];
          let relX = 0;
          let lineMaxMetricPt = effFontSize;
          let lineMaxBasePt = fontSize;
          let lineFontFam = annot.style.fontFamily;
          let lineFontWeight = annot.style.fontWeight;
          let lineFontStyle = annot.style.fontStyle;

          for (const seg of lineRuns) {
            const segStyle = { ...annot.style, ...(seg.style || {}) };
            const segPdfFont = pickPdfFont(
              segStyle.fontFamily,
              segStyle.fontWeight,
              segStyle.fontStyle,
              seg.text
            );
            const segBaseUnscaled = segStyle.fontSize || 12;
            const segBaseSize = segBaseUnscaled * fitScale;
            const segSupOrSub =
              segStyle.textScript === 'superscript' || segStyle.textScript === 'subscript';
            const segSize = segSupOrSub ? Math.max(2, segBaseSize * 0.72) : segBaseSize;
            const safeTxt = sanitizeFlattenedText(seg.text, segPdfFont, false);
            if (!safeTxt) continue;
            if (segSize > lineMaxMetricPt) {
              lineMaxMetricPt = segSize;
              lineMaxBasePt = segSupOrSub ? Math.max(2, segBaseUnscaled * 0.72) : segBaseUnscaled;
              lineFontFam = segStyle.fontFamily;
              lineFontWeight = segStyle.fontWeight;
              lineFontStyle = segStyle.fontStyle;
            }
            const parts = safeTxt.split(/(\t)/g);
            for (const part of parts) {
              if (!part) continue;
              if (part === '\t') {
                const nextRelX = computeNextTabX(0, relX, tabStopWidth);
                const tabW = Math.max(0, nextRelX - relX);
                segs.push({
                  isTab: true,
                  text: '',
                  segStyle,
                  segPdfFont,
                  segBaseSize,
                  segSize,
                  segW: tabW,
                });
                relX = nextRelX;
              } else {
                const subW = measurePdfStyledTextPt(
                  part,
                  segPdfFont,
                  segSize,
                  segStyle,
                  fitScale,
                  true
                );
                segs.push({
                  isTab: false,
                  text: part,
                  segStyle,
                  segPdfFont,
                  segBaseSize,
                  segSize,
                  segW: subW,
                });
                relX += subW;
              }
            }
          }

          let totalLineW = relX;
          if (segs.length > 0) {
            let lastNonTabIdx = -1;
            for (let i = 0; i < segs.length; i++) {
              if (!segs[i].isTab) lastNonTabIdx = i;
            }
            if (lastNonTabIdx >= 0) {
              const lastSeg = segs[lastNonTabIdx];
              lastSeg.segW = measurePdfStyledTextPt(
                lastSeg.text,
                lastSeg.segPdfFont,
                lastSeg.segSize,
                lastSeg.segStyle,
                fitScale,
                false
              );
            }
            let rx = 0;
            for (const s of segs) {
              if (s.isTab) {
                const nextRx = computeNextTabX(0, rx, tabStopWidth);
                s.segW = Math.max(0, nextRx - rx);
                rx = nextRx;
              } else {
                rx += s.segW;
              }
            }
            totalLineW = rx;
          }

          return {
            segs,
            totalLineW,
            lineH: lineMaxMetricPt * lhRatio,
            baselineOff: getTypewriterBaselineOffsetPt(
              lineMaxMetricPt,
              lhRatio,
              lineFontFam,
              lineFontWeight,
              lineFontStyle
            ),
            lineMaxBasePt,
            lineFontFam,
            lineFontWeight,
            lineFontStyle,
          };
        };

        const preparedLines = runLines.map(buildTypewriterLineSegs);
        const firstPrepLine = preparedLines[0];
        const lastPrepLine = preparedLines[preparedLines.length - 1];
        const topTrimPt = firstPrepLine
          ? getTypewriterTopTrimPt(
              firstPrepLine.lineMaxBasePt,
              lhRatio,
              firstPrepLine.lineFontFam,
              firstPrepLine.lineFontWeight,
              firstPrepLine.lineFontStyle
            ) * fitScale
          : getTypewriterTopTrimPt(
              fontSize,
              lhRatio,
              annot.style.fontFamily,
              annot.style.fontWeight,
              annot.style.fontStyle
            ) * fitScale;
        const descenderPadPt = lastPrepLine
          ? getTypewriterDescenderBufferPt(
              lastPrepLine.lineMaxBasePt,
              lhRatio,
              lastPrepLine.lineFontFam,
              lastPrepLine.lineFontWeight,
              lastPrepLine.lineFontStyle
            ) * fitScale
          : getTypewriterDescenderBufferPt(
              fontSize,
              lhRatio,
              annot.style.fontFamily,
              annot.style.fontWeight,
              annot.style.fontStyle
            ) * fitScale;
        const totalLinesH = preparedLines.reduce((acc, l) => acc + l.lineH, 0);
        const totalBlockH = Math.max(
          0,
          totalLinesH +
            preparedLines.length * (spaceBeforePt + spaceAfterPt) +
            descenderPadPt -
            topTrimPt
        );
        const maxLineW = preparedLines.reduce((acc, l) => Math.max(acc, l.totalLineW), 0);

        const drawnSpanH =
          twAutoShrink && !annot.typewriterShrinkToFit
            ? Math.max(4, outerSpanH, totalBlockH + padY * 2)
            : Math.max(4, outerSpanH);

        if ((hasStroke && borderOp > 0 && strokeWidth > 0) || (hasFill && fillOp > 0)) {
          let rectX = x;
          let rectY = topY - drawnSpanH;
          let rectW = Math.max(8, outerSpanW);
          let rectH = drawnSpanH;
          if (ccwDeg === 90) {
            rectX = x;
            rectY = bottomY;
            rectW = drawnSpanH;
            rectH = Math.max(8, outerSpanW);
          } else if (ccwDeg === 180) {
            rectX = x;
            rectY = bottomY;
            rectW = Math.max(8, outerSpanW);
            rectH = drawnSpanH;
          } else if (ccwDeg === 270) {
            rectX = x + w - drawnSpanH;
            rectY = bottomY;
            rectW = drawnSpanH;
            rectH = Math.max(8, outerSpanW);
          }
          const twBorderInset =
            twBorderPt > 0 ? Math.min(twBorderPt / 2, Math.min(rectW, rectH) / 4) : 0;
          page.drawRectangle({
            x: rectX + twBorderInset,
            y: rectY + twBorderInset,
            width: Math.max(2, rectW - twBorderInset * 2),
            height: Math.max(2, rectH - twBorderInset * 2),
            color: hasFill && fillOp > 0 ? fillColor : undefined,
            opacity: hasFill && fillOp > 0 ? fillOp : undefined,
            borderColor: twBorderPt > 0 ? strokeColor : undefined,
            borderWidth: twBorderPt > 0 ? twBorderPt : 0,
            borderDashArray,
            borderOpacity: twBorderPt > 0 ? borderOp : 0,
          });
        }

        const innerW = Math.max(2, outerSpanW - padX * 2);
        const innerH = Math.max(0, drawnSpanH - padY * 2);
        const vShiftPt =
          vAlign === 'middle'
            ? Math.max(0, (innerH - totalBlockH) / 2)
            : vAlign === 'bottom'
            ? Math.max(0, innerH - totalBlockH)
            : 0;

        let anyPageOverflow = false;
        let cursorFromTop = padY + vShiftPt - topTrimPt;

        if (ccwDeg === 0) {
          for (const prepLine of preparedLines) {
            const { segs: preparedSegs, totalLineW, lineH, baselineOff } = prepLine;
            let localOffsetX = padX + indentPt;
            if (align === 'center') {
              localOffsetX = padX + indentPt + Math.max(0, (innerW - indentPt - totalLineW) / 2);
            } else if (align === 'right') {
              localOffsetX = Math.max(padX + indentPt, outerSpanW - padX - totalLineW);
            }

            cursorFromTop += spaceBeforePt;
            const baseX = x + localOffsetX;
            let curX = baseX;
            const baseLineY = topY - cursorFromTop - baselineOff;
            cursorFromTop += lineH + spaceAfterPt;

            if (
              baseLineY < cropY ||
              baseLineY > cropY + ph ||
              baseX < cropX - 1 ||
              baseX + totalLineW > cropX + pw + 1
            ) {
              anyPageOverflow = true;
            }

            for (const s of preparedSegs) {
              const scriptShiftPt =
                s.segStyle.textScript === 'superscript'
                  ? s.segBaseSize * 0.28
                  : s.segStyle.textScript === 'subscript'
                  ? -s.segBaseSize * 0.24
                  : 0;
              const ty = baseLineY + scriptShiftPt;
              const segColor = hexToRgb(s.segStyle.textColor || annot.style.textColor || '#0F172A');
              const segOpacity = (s.segStyle.textOpacity ?? 1) * opacity;
              const segBg =
                s.segStyle.textHighlightColor && s.segStyle.textHighlightColor !== 'transparent'
                  ? hexToRgb(s.segStyle.textHighlightColor)
                  : undefined;

              if (s.isTab) {
                const nextTabX = computeNextTabX(baseX, curX, tabStopWidth);
                const tabW = Math.max(0, nextTabX - curX);
                if (segBg && tabW > 0) {
                  page.drawRectangle({
                    x: curX - 0.5,
                    y: ty - s.segSize * 0.22,
                    width: tabW + 1,
                    height: s.segSize * 1.12,
                    color: segBg,
                    opacity: opacity * 0.85,
                  });
                }
                if (tabW > 0) {
                  if (s.segStyle.underline) {
                    page.drawLine({
                      start: { x: curX, y: ty - Math.max(1.2, s.segSize * 0.1) },
                      end: { x: nextTabX, y: ty - Math.max(1.2, s.segSize * 0.1) },
                      thickness: Math.max(0.75, s.segSize * 0.06),
                      color: segColor,
                      opacity: segOpacity,
                    });
                  }
                  if (s.segStyle.strikethrough) {
                    page.drawLine({
                      start: { x: curX, y: ty + s.segSize * 0.32 },
                      end: { x: nextTabX, y: ty + s.segSize * 0.32 },
                      thickness: Math.max(0.75, s.segSize * 0.06),
                      color: segColor,
                      opacity: segOpacity,
                    });
                  }
                }
                curX = nextTabX;
                continue;
              }

              if (segBg && s.segW > 0) {
                page.drawRectangle({
                  x: curX - 0.5,
                  y: ty - s.segSize * 0.22,
                  width: s.segW + 1,
                  height: s.segSize * 1.12,
                  color: segBg,
                  opacity: opacity * 0.85,
                });
              }
              if (s.text) {
                drawStyledPdfText(
                  page,
                  s.text,
                  {
                    x: curX,
                    y: ty,
                    size: s.segSize,
                    font: s.segPdfFont,
                    color: segColor,
                    opacity: segOpacity,
                  },
                  s.segStyle,
                  fitScale
                );
              }
              if (s.segW > 0) {
                if (s.segStyle.underline) {
                  page.drawLine({
                    start: { x: curX, y: ty - Math.max(1.2, s.segSize * 0.1) },
                    end: { x: curX + s.segW, y: ty - Math.max(1.2, s.segSize * 0.1) },
                    thickness: Math.max(0.75, s.segSize * 0.06),
                    color: segColor,
                    opacity: segOpacity,
                  });
                }
                if (s.segStyle.strikethrough) {
                  page.drawLine({
                    start: { x: curX, y: ty + s.segSize * 0.32 },
                    end: { x: curX + s.segW, y: ty + s.segSize * 0.32 },
                    thickness: Math.max(0.75, s.segSize * 0.06),
                    color: segColor,
                    opacity: segOpacity,
                  });
                }
              }
              curX += s.segW;
            }
          }
        } else {
          const ux =
            ccwDeg === 90
              ? 0
              : ccwDeg === 180
              ? -1
              : ccwDeg === 270
              ? 0
              : Math.cos((ccwDeg * Math.PI) / 180);
          const uy =
            ccwDeg === 90
              ? 1
              : ccwDeg === 180
              ? 0
              : ccwDeg === 270
              ? -1
              : Math.sin((ccwDeg * Math.PI) / 180);
          const upX = -uy;
          const upY = ux;
          for (const prepLine of preparedLines) {
            const { segs: preparedSegs, totalLineW, lineH, baselineOff } = prepLine;
            let localOffsetX = padX + indentPt;
            if (align === 'center') {
              localOffsetX = padX + indentPt + Math.max(0, (innerW - indentPt - totalLineW) / 2);
            } else if (align === 'right') {
              localOffsetX = Math.max(padX + indentPt, outerSpanW - padX - totalLineW);
            }
            cursorFromTop += spaceBeforePt;
            const distFromTop = cursorFromTop + baselineOff;
            cursorFromTop += lineH + spaceAfterPt;

            let tx0 = x + localOffsetX;
            let ty0 = topY - distFromTop;
            if (ccwDeg === 90) {
              tx0 = x + distFromTop;
              ty0 = bottomY + localOffsetX;
            } else if (ccwDeg === 180) {
              tx0 = x + w - localOffsetX;
              ty0 = bottomY + distFromTop;
            } else if (ccwDeg === 270) {
              tx0 = x + w - distFromTop;
              ty0 = topY - localOffsetX;
            }

            const txEnd = tx0 + ux * totalLineW;
            const tyEnd = ty0 + uy * totalLineW;
            if (
              tx0 < cropX - 1 ||
              tx0 > cropX + pw + 1 ||
              ty0 < cropY - 1 ||
              ty0 > cropY + ph + 1 ||
              txEnd < cropX - 1 ||
              txEnd > cropX + pw + 1 ||
              tyEnd < cropY - 1 ||
              tyEnd > cropY + ph + 1
            ) {
              anyPageOverflow = true;
            }

            let relAlong = 0;
            for (const s of preparedSegs) {
              const scriptShiftPt =
                s.segStyle.textScript === 'superscript'
                  ? s.segBaseSize * 0.28
                  : s.segStyle.textScript === 'subscript'
                  ? -s.segBaseSize * 0.24
                  : 0;
              const segColor = hexToRgb(s.segStyle.textColor || annot.style.textColor || '#0F172A');
              const segOpacity = (s.segStyle.textOpacity ?? 1) * opacity;
              const segBg =
                s.segStyle.textHighlightColor && s.segStyle.textHighlightColor !== 'transparent'
                  ? hexToRgb(s.segStyle.textHighlightColor)
                  : undefined;

              if (s.isTab) {
                const nextAlong = computeNextTabX(0, relAlong, tabStopWidth);
                const tabW = Math.max(0, nextAlong - relAlong);
                if (segBg && tabW > 0) {
                  page.drawRectangle({
                    x: tx0 + ux * (relAlong - 0.5) + upX * (scriptShiftPt - s.segSize * 0.22),
                    y: ty0 + uy * (relAlong - 0.5) + upY * (scriptShiftPt - s.segSize * 0.22),
                    width: tabW + 1,
                    height: s.segSize * 1.12,
                    color: segBg,
                    rotate: degrees(ccwDeg),
                    opacity: opacity * 0.85,
                  });
                }
                if (tabW > 0) {
                  if (s.segStyle.underline) {
                    const uOff = scriptShiftPt - Math.max(1.2, s.segSize * 0.1);
                    page.drawLine({
                      start: { x: tx0 + ux * relAlong + upX * uOff, y: ty0 + uy * relAlong + upY * uOff },
                      end: { x: tx0 + ux * nextAlong + upX * uOff, y: ty0 + uy * nextAlong + upY * uOff },
                      thickness: Math.max(0.75, s.segSize * 0.06),
                      color: segColor,
                      opacity: segOpacity,
                    });
                  }
                  if (s.segStyle.strikethrough) {
                    const stOff = scriptShiftPt + s.segSize * 0.32;
                    page.drawLine({
                      start: { x: tx0 + ux * relAlong + upX * stOff, y: ty0 + uy * relAlong + upY * stOff },
                      end: { x: tx0 + ux * nextAlong + upX * stOff, y: ty0 + uy * nextAlong + upY * stOff },
                      thickness: Math.max(0.75, s.segSize * 0.06),
                      color: segColor,
                      opacity: segOpacity,
                    });
                  }
                }
                relAlong = nextAlong;
                continue;
              }

              if (segBg && s.segW > 0) {
                page.drawRectangle({
                  x: tx0 + ux * (relAlong - 0.5) + upX * (scriptShiftPt - s.segSize * 0.22),
                  y: ty0 + uy * (relAlong - 0.5) + upY * (scriptShiftPt - s.segSize * 0.22),
                  width: s.segW + 1,
                  height: s.segSize * 1.12,
                  color: segBg,
                  rotate: degrees(ccwDeg),
                  opacity: opacity * 0.85,
                });
              }
              if (s.text) {
                drawStyledPdfText(
                  page,
                  s.text,
                  {
                    x: tx0 + ux * relAlong + upX * scriptShiftPt,
                    y: ty0 + uy * relAlong + upY * scriptShiftPt,
                    size: s.segSize,
                    font: s.segPdfFont,
                    color: segColor,
                    rotate: degrees(ccwDeg),
                    opacity: segOpacity,
                  },
                  s.segStyle,
                  fitScale
                );
              }
              if (s.segW > 0) {
                if (s.segStyle.underline) {
                  const uOff = scriptShiftPt - Math.max(1.2, s.segSize * 0.1);
                  page.drawLine({
                    start: { x: tx0 + ux * relAlong + upX * uOff, y: ty0 + uy * relAlong + upY * uOff },
                    end: { x: tx0 + ux * (relAlong + s.segW) + upX * uOff, y: ty0 + uy * (relAlong + s.segW) + upY * uOff },
                    thickness: Math.max(0.75, s.segSize * 0.06),
                    color: segColor,
                    opacity: segOpacity,
                  });
                }
                if (s.segStyle.strikethrough) {
                  const stOff = scriptShiftPt + s.segSize * 0.32;
                  page.drawLine({
                    start: { x: tx0 + ux * relAlong + upX * stOff, y: ty0 + uy * relAlong + upY * stOff },
                    end: { x: tx0 + ux * (relAlong + s.segW) + upX * stOff, y: ty0 + uy * (relAlong + s.segW) + upY * stOff },
                    thickness: Math.max(0.75, s.segSize * 0.06),
                    color: segColor,
                    opacity: segOpacity,
                  });
                }
              }
              relAlong += s.segW;
            }
          }
        }

        const minFloorFontPt = Math.min(3, Math.max(4, baseFontSize));
        if (
          twAutoShrink &&
          annot.typewriterShrinkToFit &&
          effFontSize <= minFloorFontPt + 0.05 &&
          (indentPt + maxLineW > innerW + 1 || totalBlockH > outerSpanH - padY * 2 + 1)
        ) {
          recordTwLayoutWarning(
            'min-font-floor',
            `Typewriter hit minimum ${minFloorFontPt}pt font floor on page ${rawAnnot.pageNumber}; all text was exported without truncation.`
          );
        } else if (twAutoShrink && !annot.typewriterShrinkToFit && indentPt + maxLineW > innerW + 1) {
          recordTwLayoutWarning(
            'box-overflow',
            `Typewriter text exceeded its box width on page ${rawAnnot.pageNumber}; all text was exported without truncation.`
          );
        }
        if (anyPageOverflow) {
          recordTwLayoutWarning(
            'page-overflow',
            `Typewriter text extended beyond page ${rawAnnot.pageNumber} bounds; all text was still written without truncation.`
          );
        }
        break;
      }

      case 'textbox':
      case 'callout': {
        const rawBoxGeom = resolveRotatedBoxGeometry(annot, pw, ph, relCw);
        const drawBoxW = Math.max(TEXTBOX_MIN_SIZE_PT, rawBoxGeom.localWidthPt);
        const drawBoxH = Math.max(TEXTBOX_MIN_SIZE_PT, rawBoxGeom.localHeightPt);
        const boxGeom = {
          ...rawBoxGeom,
          localWidthPt: drawBoxW,
          localHeightPt: drawBoxH,
        };
        const boxMetrics = computeTextboxBoxMetrics(annot, drawBoxW, drawBoxH);
        const boxBorderPt =
          hasStroke && borderOp > 0 && strokeWidth > 0 ? boxMetrics.borderPt : 0;
        const borderInset =
          boxBorderPt > 0
            ? Math.min(boxBorderPt / 2, Math.min(drawBoxW, drawBoxH) / 4)
            : 0;
        if (
          annot.type === 'callout' &&
          rawAnnot.pointerX !== undefined &&
          rawAnnot.pointerY !== undefined
        ) {
          // Match canvas/screen 3-point bent leader geometry (nearest box edge midpoint -> 14pt horizontal knee -> pointer tip + closed arrowhead)
          // and draw it BEFORE the box fill/border so the leader never cuts across the box fill or text.
          const visW = pageRot === 90 || pageRot === 270 ? ph : pw;
          const visH = pageRot === 90 || pageRot === 270 ? pw : ph;
          const visBoxX = rawAnnot.x * visW;
          const visBoxY = rawAnnot.y * visH;
          const visBoxW = rawAnnot.width * visW;
          const visBoxH = rawAnnot.height * visH;
          const visPx = rawAnnot.pointerX * visW;
          const visPy = rawAnnot.pointerY * visH;
          const visMidX = visBoxX + visBoxW / 2;
          const visMidY = visBoxY + visBoxH / 2;
          const visAnchorX = visPx < visMidX ? visBoxX : visBoxX + visBoxW;
          const visAnchorY = visMidY;
          const visKneeX = visAnchorX + (visPx < visMidX ? -14 : 14);
          const visKneeY = visAnchorY;

          const visPtToPdf = (vx: number, vy: number): { x: number; y: number } => {
            const normX = visW > 0 ? vx / visW : 0;
            const normY = visH > 0 ? vy / visH : 0;
            const unrot =
              pageRot === 0
                ? { x: normX, y: normY }
                : rotateNormalizedPoint(normX, normY, -pageRot);
            return {
              x: cropX + unrot.x * pw,
              y: cropY + ph - unrot.y * ph,
            };
          };

          const anchorPt = visPtToPdf(visAnchorX, visAnchorY);
          const kneePt = visPtToPdf(visKneeX, visKneeY);
          const ptrPt = visPtToPdf(visPx, visPy);
          const leaderColor = hasStroke ? strokeColor : hexToRgb('#DC2626');
          const leaderSw = Math.max(0.25, annot.style.strokeWidth ?? 1.5);
          const leaderOp = Math.max(0, Math.min(1, borderOp));

          page.drawLine({
            start: anchorPt,
            end: kneePt,
            thickness: leaderSw,
            dashArray: borderDashArray,
            color: leaderColor,
            opacity: leaderOp,
          });

          const clippedLeg = computeClippedLineEndpoints(
            kneePt.x,
            kneePt.y,
            ptrPt.x,
            ptrPt.y,
            'none',
            undefined,
            'closed-arrow',
            'edge',
            leaderSw
          );
          page.drawLine({
            start: { x: clippedLeg.sx1, y: clippedLeg.sy1 },
            end: { x: clippedLeg.sx2, y: clippedLeg.sy2 },
            thickness: leaderSw,
            dashArray: borderDashArray,
            color: leaderColor,
            opacity: leaderOp,
          });

          const leaderAngle = Math.atan2(ptrPt.y - kneePt.y, ptrPt.x - kneePt.x);
          drawPdfLineCap(
            page,
            ptrPt.x,
            ptrPt.y,
            leaderAngle,
            'closed-arrow',
            'edge',
            leaderColor,
            leaderSw,
            leaderOp,
            pageRot
          );
        }

        const rawRectOrigin = localBoxPointToPdf(
          borderInset,
          drawBoxH - borderInset,
          boxGeom,
          ccwDeg,
          ph
        );
        const rectOrigin = {
          x: cropX + rawRectOrigin.x,
          y: cropY + rawRectOrigin.y,
        };

        page.drawRectangle({
          x: rectOrigin.x,
          y: rectOrigin.y,
          width: Math.max(2, drawBoxW - borderInset * 2),
          height: Math.max(2, drawBoxH - borderInset * 2),
          rotate: ccwDeg !== 0 ? degrees(ccwDeg) : undefined,
          color: hasFill && fillOp > 0 ? fillColor : undefined,
          opacity: hasFill && fillOp > 0 ? fillOp : undefined,
          borderColor: boxBorderPt > 0 ? strokeColor : undefined,
          borderWidth: boxBorderPt,
          borderDashArray,
          borderOpacity: boxBorderPt > 0 ? borderOp : 0,
        });

        const content = annot.text || '';
        if (content) {
          const recordBoxLayoutWarning = (
            reason: ExportLayoutWarning['reason'],
            message: string
          ) => {
            log(`Layout notice (${rawAnnot.type}, p.${rawAnnot.pageNumber}, id=${rawAnnot.id}): ${message}`);
            if (!exportSanitizationOut) return;
            if (!exportSanitizationOut.layoutWarnings) {
              exportSanitizationOut.layoutWarnings = [];
            }
            if (
              !exportSanitizationOut.layoutWarnings.some(
                (lw) => lw.annotationId === rawAnnot.id && lw.reason === reason
              )
            ) {
              exportSanitizationOut.layoutWarnings.push({
                annotationId: rawAnnot.id,
                annotationType: rawAnnot.type,
                pageNumber: rawAnnot.pageNumber,
                reason,
                message,
              });
            }
          };

          const chromePad = boxMetrics.innerPaddingPt + boxBorderPt;
          const effectiveFontSize = boxMetrics.baseFontPt;
          const align = annot.style.textAlign || annot.textAlign || 'left';
          const vAlign = annot.style.verticalAlign || 'top';
          const indentPt = boxMetrics.indentPt;
          const spaceBeforePt = boxMetrics.spaceBeforePt;
          const spaceAfterPt = boxMetrics.spaceAfterPt;
          const lhRatio = boxMetrics.lineHeight;
          const innerW = Math.max(2, drawBoxW - chromePad * 2);
          const innerH = Math.max(0, drawBoxH - chromePad * 2);
          const boxAvailW = Math.max(4, innerW - indentPt);

          const measureBoxTokenPt = (
            tokText: string,
            tokFont: PDFFont,
            tokSize: number,
            tokStyle: AnnotationStyle,
            includeTrailingLetterSpace = true
          ): number => {
            if (!tokText) return 0;
            const scaleX = Math.max(0.1, (tokStyle.charScaleX ?? 100) / 100);
            const letterSp = tokStyle.letterSpacing ?? 0;
            const wordSp = tokStyle.wordSpacing ?? 0;
            const rawW = tokFont.widthOfTextAtSize(tokText, tokSize);
            const spaceCount = (tokText.match(/ /g) || []).length;
            const charCount = includeTrailingLetterSpace
              ? tokText.length
              : Math.max(0, tokText.length - 1);
            return Math.max(0, rawW * scaleX + charCount * letterSp + spaceCount * wordSp);
          };

          const tabStopWidth = Math.max(
            1,
            measurePdfStyledTextPt(' ', activePdfFont, effectiveFontSize, annot.style, 1) * 4
          );
          const rawRuns = getAnnotationRuns(annot);
          const hardLines = splitRunsIntoLines(rawRuns);

          interface PreparedWordSeg {
            isTab: boolean;
            text: string;
            font: PDFFont;
            size: number;
            baseSize: number;
            style: AnnotationStyle;
            width: number;
          }

          interface PreparedVisualLine {
            segs: PreparedWordSeg[];
            isSoftWrapped: boolean;
            isParaStart: boolean;
            isParaEnd: boolean;
            totalLineW: number;
            lineH: number;
            baselineOff: number;
          }

          const rawVisualLines: Array<{
            segs: PreparedWordSeg[];
            isSoftWrapped: boolean;
            isParaStart: boolean;
            isParaEnd: boolean;
          }> = [];
          type WordPiece = {
            text: string;
            font: PDFFont;
            size: number;
            baseSize: number;
            style: AnnotationStyle;
          };

          for (const lineRuns of hardLines) {
            const paraStartIdx = rawVisualLines.length;
            if (lineRuns.length === 0) {
              rawVisualLines.push({
                segs: [],
                isSoftWrapped: false,
                isParaStart: true,
                isParaEnd: true,
              });
              continue;
            }
            let currentLine: PreparedWordSeg[] = [];
            let currentW = 0;
            let pendingWordPieces: WordPiece[] = [];

            const splitWordIntoHyphenUnits = (pieces: WordPiece[]): WordPiece[][] => {
              const allChars: Array<{ ch: string; pieceIdx: number }> = [];
              pieces.forEach((p, pieceIdx) => {
                for (const ch of Array.from(p.text)) {
                  allChars.push({ ch, pieceIdx });
                }
              });
              if (allChars.length === 0) return [];

              const units: WordPiece[][] = [];
              let curUnitMap = new Map<number, string>();
              const flushUnit = () => {
                if (curUnitMap.size === 0) return;
                const unitPieces: WordPiece[] = [];
                pieces.forEach((p, idx) => {
                  const txt = curUnitMap.get(idx);
                  if (txt) {
                    unitPieces.push({ ...p, text: txt });
                  }
                });
                if (unitPieces.length > 0) units.push(unitPieces);
                curUnitMap = new Map<number, string>();
              };

              for (let i = 0; i < allChars.length; i++) {
                const { ch, pieceIdx } = allChars[i];
                curUnitMap.set(pieceIdx, (curUnitMap.get(pieceIdx) || '') + ch);
                const nextCh = i + 1 < allChars.length ? allChars[i + 1].ch : undefined;
                if (ch === '-' && nextCh !== undefined && nextCh !== '-') {
                  flushUnit();
                }
              }
              flushUnit();
              return units;
            };

            const pushAtomicWordUnit = (unitPieces: WordPiece[]) => {
              if (unitPieces.length === 0) return;
              const pieceAdvanceWidths = unitPieces.map((p) =>
                measureBoxTokenPt(p.text, p.font, p.size, p.style, true)
              );
              const lastPiece = unitPieces[unitPieces.length - 1];
              const lastEndW = measureBoxTokenPt(
                lastPiece.text,
                lastPiece.font,
                lastPiece.size,
                lastPiece.style,
                false
              );
              let unitEndW = lastEndW;
              for (let i = 0; i < pieceAdvanceWidths.length - 1; i++) {
                unitEndW += pieceAdvanceWidths[i];
              }

              if (Number.isFinite(boxAvailW)) {
                if (currentW > 0 && currentW + unitEndW > boxAvailW + 0.01) {
                  rawVisualLines.push({
                    segs: currentLine,
                    isSoftWrapped: true,
                    isParaStart: false,
                    isParaEnd: false,
                  });
                  currentLine = [];
                  currentW = 0;
                }
                if (currentW + unitEndW > boxAvailW + 0.01 && unitEndW > boxAvailW + 0.01) {
                  // CSS overflowWrap / wordBreak: break-word character-level wrap across styled pieces
                  for (const p of unitPieces) {
                    const chars = Array.from(p.text);
                    let chunk = '';
                    for (const ch of chars) {
                      const nextChunk = chunk + ch;
                      const nextChunkEndW = measureBoxTokenPt(
                        nextChunk,
                        p.font,
                        p.size,
                        p.style,
                        false
                      );
                      if (
                        (chunk.length > 0 || currentW > 0) &&
                        currentW + nextChunkEndW > boxAvailW + 0.01
                      ) {
                        if (chunk.length > 0) {
                          const chunkW = measureBoxTokenPt(chunk, p.font, p.size, p.style, true);
                          currentLine.push({
                            isTab: false,
                            text: chunk,
                            font: p.font,
                            size: p.size,
                            baseSize: p.baseSize,
                            style: p.style,
                            width: chunkW,
                          });
                        }
                        rawVisualLines.push({
                          segs: currentLine,
                          isSoftWrapped: true,
                          isParaStart: false,
                          isParaEnd: false,
                        });
                        currentLine = [];
                        currentW = 0;
                        chunk = ch;
                      } else {
                        chunk = nextChunk;
                      }
                    }
                    if (chunk.length > 0) {
                      const chunkW = measureBoxTokenPt(chunk, p.font, p.size, p.style, true);
                      currentLine.push({
                        isTab: false,
                        text: chunk,
                        font: p.font,
                        size: p.size,
                        baseSize: p.baseSize,
                        style: p.style,
                        width: chunkW,
                      });
                      currentW += chunkW;
                    }
                  }
                  return;
                }
              }

              unitPieces.forEach((p, idx) => {
                const w = pieceAdvanceWidths[idx];
                currentLine.push({
                  isTab: false,
                  text: p.text,
                  font: p.font,
                  size: p.size,
                  baseSize: p.baseSize,
                  style: p.style,
                  width: w,
                });
                currentW += w;
              });
            };

            const flushPendingWord = () => {
              if (pendingWordPieces.length === 0) return;
              const units = splitWordIntoHyphenUnits(pendingWordPieces);
              pendingWordPieces = [];
              for (const unit of units) {
                pushAtomicWordUnit(unit);
              }
            };

            for (const seg of lineRuns) {
              const segStyle = { ...annot.style, ...(seg.style || {}) };
              const segFont = pickPdfFont(
                segStyle.fontFamily,
                segStyle.fontWeight,
                segStyle.fontStyle,
                seg.text
              );
              const segBaseSize = segStyle.fontSize || 12;
              const segSize = resolveTextboxEffectiveFontSizePt(
                segStyle.fontSize,
                segStyle.textScript
              );
              const safeStr = sanitizeFlattenedText(seg.text, segFont, false);
              if (!safeStr) continue;
              const tokens = safeStr.split(/(\t|[ ]+)/).filter((t) => t.length > 0);
              for (const tok of tokens) {
                if (tok === '\t') {
                  flushPendingWord();
                  const nextRelX = computeNextTabX(0, currentW, tabStopWidth);
                  currentLine.push({
                    isTab: true,
                    text: '',
                    font: segFont,
                    size: segSize,
                    baseSize: segBaseSize,
                    style: segStyle,
                    width: Math.max(0, nextRelX - currentW),
                  });
                  currentW = nextRelX;
                  continue;
                }
                if (/^[ ]+$/.test(tok)) {
                  flushPendingWord();
                  const spW = measureBoxTokenPt(tok, segFont, segSize, segStyle, true);
                  currentLine.push({
                    isTab: false,
                    text: tok,
                    font: segFont,
                    size: segSize,
                    baseSize: segBaseSize,
                    style: segStyle,
                    width: spW,
                  });
                  currentW += spW;
                  continue;
                }
                pendingWordPieces.push({
                  text: tok,
                  font: segFont,
                  size: segSize,
                  baseSize: segBaseSize,
                  style: segStyle,
                });
              }
            }
            flushPendingWord();
            rawVisualLines.push({
              segs: currentLine,
              isSoftWrapped: false,
              isParaStart: false,
              isParaEnd: false,
            });
            const paraEndIdx = rawVisualLines.length - 1;
            if (paraStartIdx <= paraEndIdx) {
              rawVisualLines[paraStartIdx].isParaStart = true;
              rawVisualLines[paraEndIdx].isParaEnd = true;
            }
          }

          const getEffectiveSegCount = (
            lineSegs: PreparedWordSeg[],
            isSoftWrapped: boolean
          ): number => {
            let effectiveLen = lineSegs.length;
            if (isSoftWrapped) {
              while (
                effectiveLen > 0 &&
                !lineSegs[effectiveLen - 1].isTab &&
                /^[ ]+$/.test(lineSegs[effectiveLen - 1].text)
              ) {
                effectiveLen -= 1;
              }
            }
            return effectiveLen;
          };

          const measureVisualLineW = (lineSegs: PreparedWordSeg[], isSoftWrapped: boolean): number => {
            const effectiveLen = getEffectiveSegCount(lineSegs, isSoftWrapped);
            let relX = 0;
            let lastNonTabIdx = -1;
            for (let i = 0; i < effectiveLen; i++) {
              if (!lineSegs[i].isTab) lastNonTabIdx = i;
            }
            for (let i = 0; i < effectiveLen; i++) {
              const s = lineSegs[i];
              if (s.isTab) {
                relX = computeNextTabX(0, relX, tabStopWidth);
              } else if (i === lastNonTabIdx) {
                relX += measureBoxTokenPt(s.text, s.font, s.size, s.style, false);
              } else {
                relX += s.width;
              }
            }
            return relX;
          };

          const visualLines: PreparedVisualLine[] = rawVisualLines.map(
            ({ segs, isSoftWrapped, isParaStart, isParaEnd }) => {
              const effectiveLen = getEffectiveSegCount(segs, isSoftWrapped);
              let lineMaxMetricPt = effectiveFontSize;
              let lineFontFam = annot.style.fontFamily;
              let lineFontWeight = annot.style.fontWeight;
              let lineFontStyle = annot.style.fontStyle;
              for (let i = 0; i < effectiveLen; i++) {
                const s = segs[i];
                if (!s.isTab && s.size > lineMaxMetricPt) {
                  lineMaxMetricPt = s.size;
                  lineFontFam = s.style.fontFamily;
                  lineFontWeight = s.style.fontWeight;
                  lineFontStyle = s.style.fontStyle;
                }
              }
              return {
                segs,
                isSoftWrapped,
                isParaStart,
                isParaEnd,
                totalLineW: measureVisualLineW(segs, isSoftWrapped),
                lineH: lineMaxMetricPt * lhRatio,
                baselineOff: getTypewriterBaselineOffsetPt(
                  lineMaxMetricPt,
                  lhRatio,
                  lineFontFam,
                  lineFontWeight,
                  lineFontStyle
                ),
              };
            }
          );

          const tbTopTrimPt = getTextboxTopTrimPt(annot.style);
          const tbDescenderPadPt = getTextboxDescenderBufferPt(annot.style);
          const totalLinesH = visualLines.reduce(
            (acc, l) =>
              acc +
              (l.isParaStart ? spaceBeforePt : 0) +
              l.lineH +
              (l.isParaEnd ? spaceAfterPt : 0),
            0
          );
          const totalBlockH = Math.max(0, totalLinesH + tbDescenderPadPt - tbTopTrimPt);
          const vShiftPt =
            vAlign === 'middle'
              ? Math.max(0, (innerH - totalBlockH) / 2)
              : vAlign === 'bottom'
              ? Math.max(0, innerH - totalBlockH)
              : 0;

          let anyBoxOverflow = totalBlockH > innerH + 1;
          let anyPageOverflow = false;
          let cursorFromTop = chromePad + vShiftPt - tbTopTrimPt;
          const { ux, uy, upX, upY } = getPdfRotationBasis(ccwDeg);
          const rotArg = ccwDeg !== 0 ? degrees(ccwDeg) : undefined;

          for (const prepLine of visualLines) {
            const {
              segs: lineSegs,
              isSoftWrapped,
              isParaStart,
              isParaEnd,
              totalLineW,
              lineH,
              baselineOff,
            } = prepLine;
            if (isParaStart) {
              cursorFromTop += spaceBeforePt;
            }
            if (Number.isFinite(boxAvailW) && totalLineW > Math.max(2, innerW - indentPt) + 1) {
              anyBoxOverflow = true;
            }
            let offsetX = chromePad + indentPt;
            if (align === 'center') {
              offsetX = chromePad + indentPt + Math.max(0, (innerW - indentPt - totalLineW) / 2);
            } else if (align === 'right') {
              offsetX = Math.max(chromePad + indentPt, drawBoxW - chromePad - totalLineW);
            }

            const effectiveLen = getEffectiveSegCount(lineSegs, isSoftWrapped);
            let justifyExtraPerSpace = 0;
            let justifyStartSegIdx = 0;
            if (align === 'justify' && isSoftWrapped && effectiveLen > 0) {
              for (let i = 0; i < effectiveLen; i++) {
                if (lineSegs[i].isTab) justifyStartSegIdx = i + 1;
              }
              let spaceCount = 0;
              for (let i = justifyStartSegIdx; i < effectiveLen; i++) {
                const s = lineSegs[i];
                if (!s.isTab) {
                  spaceCount += (s.text.match(/ /g) || []).length;
                }
              }
              const targetAvailW = Math.max(0, innerW - indentPt);
              if (spaceCount > 0 && targetAvailW > totalLineW + 0.25) {
                justifyExtraPerSpace = (targetAvailW - totalLineW) / spaceCount;
              }
            }

            const distFromTop = cursorFromTop + baselineOff;
            cursorFromTop += lineH + (isParaEnd ? spaceAfterPt : 0);

            const rawLineOrigin = localBoxPointToPdf(offsetX, distFromTop, boxGeom, ccwDeg, ph);
            const lineOrigin = {
              x: cropX + rawLineOrigin.x,
              y: cropY + rawLineOrigin.y,
            };
            const drawnLineW =
              justifyExtraPerSpace > 0 ? Math.max(totalLineW, innerW - indentPt) : totalLineW;
            const lineEnd = {
              x: lineOrigin.x + ux * drawnLineW,
              y: lineOrigin.y + uy * drawnLineW,
            };

            if (
              lineOrigin.x < cropX - 1 ||
              lineOrigin.x > cropX + pw + 1 ||
              lineOrigin.y < cropY - 1 ||
              lineOrigin.y > cropY + ph + 1 ||
              lineEnd.x < cropX - 1 ||
              lineEnd.x > cropX + pw + 1 ||
              lineEnd.y < cropY - 1 ||
              lineEnd.y > cropY + ph + 1
            ) {
              anyPageOverflow = true;
            }

            const maxTabAlong = Math.max(0, drawBoxW - chromePad - offsetX);
            let relAlong = 0;

            for (let sIdx = 0; sIdx < effectiveLen; sIdx++) {
              const s = lineSegs[sIdx];
              const scriptShiftPt =
                s.style.textScript === 'superscript'
                  ? s.baseSize * 0.28
                  : s.style.textScript === 'subscript'
                  ? -s.baseSize * 0.24
                  : 0;
              const segColor = hexToRgb(s.style.textColor || annot.style.textColor || '#0F172A');
              const segOpacity = (s.style.textOpacity ?? 1) * opacity;
              const segBg =
                s.style.textHighlightColor && s.style.textHighlightColor !== 'transparent'
                  ? hexToRgb(s.style.textHighlightColor)
                  : undefined;

              if (s.isTab) {
                const nextAlong = computeNextTabX(0, relAlong, tabStopWidth);
                const tabW = Math.max(0, nextAlong - relAlong);
                const clampedTabEnd = Math.min(maxTabAlong, nextAlong);
                const clampedTabW = Math.max(0, clampedTabEnd - relAlong);
                if (segBg && tabW > 0 && clampedTabW > 0) {
                  page.drawRectangle({
                    x:
                      lineOrigin.x +
                      ux * (relAlong - 0.5) +
                      upX * (scriptShiftPt - s.size * 0.22),
                    y:
                      lineOrigin.y +
                      uy * (relAlong - 0.5) +
                      upY * (scriptShiftPt - s.size * 0.22),
                    width: clampedTabW + 1,
                    height: s.size * 1.12,
                    color: segBg,
                    rotate: rotArg,
                    opacity: opacity * 0.85,
                  });
                }
                if (tabW > 0 && clampedTabW > 0) {
                  if (s.style.underline) {
                    const uOff = scriptShiftPt - Math.max(1.2, s.size * 0.1);
                    page.drawLine({
                      start: {
                        x: lineOrigin.x + ux * relAlong + upX * uOff,
                        y: lineOrigin.y + uy * relAlong + upY * uOff,
                      },
                      end: {
                        x: lineOrigin.x + ux * clampedTabEnd + upX * uOff,
                        y: lineOrigin.y + uy * clampedTabEnd + upY * uOff,
                      },
                      thickness: Math.max(0.75, s.size * 0.06),
                      color: segColor,
                      opacity: segOpacity,
                    });
                  }
                  if (s.style.strikethrough) {
                    const stOff = scriptShiftPt + s.size * 0.32;
                    page.drawLine({
                      start: {
                        x: lineOrigin.x + ux * relAlong + upX * stOff,
                        y: lineOrigin.y + uy * relAlong + upY * stOff,
                      },
                      end: {
                        x: lineOrigin.x + ux * clampedTabEnd + upX * stOff,
                        y: lineOrigin.y + uy * clampedTabEnd + upY * stOff,
                      },
                      thickness: Math.max(0.75, s.size * 0.06),
                      color: segColor,
                      opacity: segOpacity,
                    });
                  }
                }
                relAlong = nextAlong;
                continue;
              }

              const spaceMatches = s.text.match(/ /g);
              const segExtraJustify =
                justifyExtraPerSpace > 0 && sIdx >= justifyStartSegIdx && spaceMatches
                  ? spaceMatches.length * justifyExtraPerSpace
                  : 0;
              const segDrawStyle =
                justifyExtraPerSpace > 0 && sIdx >= justifyStartSegIdx && spaceMatches
                  ? { ...s.style, wordSpacing: (s.style.wordSpacing ?? 0) + justifyExtraPerSpace }
                  : s.style;
              const segSpanW = s.width + segExtraJustify;

              if (segBg && segSpanW > 0) {
                page.drawRectangle({
                  x:
                    lineOrigin.x +
                    ux * (relAlong - 0.5) +
                    upX * (scriptShiftPt - s.size * 0.22),
                  y:
                    lineOrigin.y +
                    uy * (relAlong - 0.5) +
                    upY * (scriptShiftPt - s.size * 0.22),
                  width: segSpanW + 1,
                  height: s.size * 1.12,
                  color: segBg,
                  rotate: rotArg,
                  opacity: opacity * 0.85,
                });
              }
              if (s.text) {
                drawStyledPdfText(
                  page,
                  s.text,
                  {
                    x: lineOrigin.x + ux * relAlong + upX * scriptShiftPt,
                    y: lineOrigin.y + uy * relAlong + upY * scriptShiftPt,
                    size: s.size,
                    font: s.font,
                    color: segColor,
                    rotate: rotArg,
                    opacity: segOpacity,
                  },
                  segDrawStyle,
                  1
                );
              }
              if (segSpanW > 0) {
                if (s.style.underline) {
                  const uOff = scriptShiftPt - Math.max(1.2, s.size * 0.1);
                  page.drawLine({
                    start: {
                      x: lineOrigin.x + ux * relAlong + upX * uOff,
                      y: lineOrigin.y + uy * relAlong + upY * uOff,
                    },
                    end: {
                      x: lineOrigin.x + ux * (relAlong + segSpanW) + upX * uOff,
                      y: lineOrigin.y + uy * (relAlong + segSpanW) + upY * uOff,
                    },
                    thickness: Math.max(0.75, s.size * 0.06),
                    color: segColor,
                    opacity: segOpacity,
                  });
                }
                if (s.style.strikethrough) {
                  const stOff = scriptShiftPt + s.size * 0.32;
                  page.drawLine({
                    start: {
                      x: lineOrigin.x + ux * relAlong + upX * stOff,
                      y: lineOrigin.y + uy * relAlong + upY * stOff,
                    },
                    end: {
                      x: lineOrigin.x + ux * (relAlong + segSpanW) + upX * stOff,
                      y: lineOrigin.y + uy * (relAlong + segSpanW) + upY * stOff,
                    },
                    thickness: Math.max(0.75, s.size * 0.06),
                    color: segColor,
                    opacity: segOpacity,
                  });
                }
              }
              relAlong += segSpanW;
            }
          }

          if (anyBoxOverflow) {
            recordBoxLayoutWarning(
              'box-overflow',
              `${annot.type === 'callout' ? 'Callout' : 'Text box'} text overflowed its box bounds on page ${rawAnnot.pageNumber}; all lines were preserved in export.`
            );
          }
          if (anyPageOverflow) {
            recordBoxLayoutWarning(
              'page-overflow',
              `${annot.type === 'callout' ? 'Callout' : 'Text box'} text extended beyond page ${rawAnnot.pageNumber} boundaries; all text was still exported.`
            );
          }
        }
        break;
      }

      case 'form-textfield': {
        if (annot.formField?.hidden || annot.formField?.noPrint) {
          break;
        }
        const formBorderWidth = Math.max(
          0,
          annot.formField?.borderWidth ?? annot.style.strokeWidth ?? 0
        );
        const formBorderStyle: FormBorderStyle =
          annot.formField?.borderStyle ??
          annot.style.formBorderStyle ??
          (annot.style.lineStyle === 'dashed' ? 'dashed' : 'solid');
        const hasAuthorBorder =
          hasStroke && formBorderWidth > 0 && borderOp > 0;
        const formFillOp = (annot.style.fillOpacity ?? 1) * opacity;
        const hasAuthorFill = hasFill && formFillOp > 0;

        if (hasAuthorFill) {
          page.drawRectangle({
            x,
            y: bottomY,
            width: w,
            height: h,
            color: fillColor,
            opacity: formFillOp,
          });
        }
        if (hasAuthorBorder) {
          const bw = Math.max(0.5, formBorderWidth);
          if (formBorderStyle === 'underline') {
            page.drawLine({
              start: { x, y: bottomY + bw / 2 },
              end: { x: x + w, y: bottomY + bw / 2 },
              thickness: bw,
              color: strokeColor,
              opacity: borderOp,
            });
          } else if (formBorderStyle === 'dashed') {
            page.drawRectangle({
              x,
              y: bottomY,
              width: w,
              height: h,
              borderColor: strokeColor,
              borderWidth: bw,
              borderDashArray: [Math.max(2, bw * 2.5), Math.max(1.5, bw * 1.5)],
              borderOpacity: borderOp,
            });
          } else {
            page.drawRectangle({
              x,
              y: bottomY,
              width: w,
              height: h,
              borderColor: strokeColor,
              borderWidth: bw,
              borderOpacity: borderOp,
            });
            if (formBorderStyle === 'beveled' || formBorderStyle === 'inset') {
              const lightRgb = rgb(1, 1, 1);
              const darkRgb = rgb(0.06, 0.09, 0.16);
              const tlColor = formBorderStyle === 'beveled' ? lightRgb : darkRgb;
              const brColor = formBorderStyle === 'beveled' ? darkRgb : lightRgb;
              const shadeThick = Math.max(0.75, Math.min(2, bw));
              const inset = bw + shadeThick / 2;
              if (w > inset * 2 && h > inset * 2) {
                page.drawLine({
                  start: { x: x + bw, y: topY - inset },
                  end: { x: x + w - bw, y: topY - inset },
                  thickness: shadeThick,
                  color: tlColor,
                  opacity: 0.45 * borderOp,
                });
                page.drawLine({
                  start: { x: x + inset, y: bottomY + bw },
                  end: { x: x + inset, y: topY - bw },
                  thickness: shadeThick,
                  color: tlColor,
                  opacity: 0.45 * borderOp,
                });
                page.drawLine({
                  start: { x: x + bw, y: bottomY + inset },
                  end: { x: x + w - bw, y: bottomY + inset },
                  thickness: shadeThick,
                  color: brColor,
                  opacity: 0.3 * borderOp,
                });
                page.drawLine({
                  start: { x: x + w - inset, y: bottomY + bw },
                  end: { x: x + w - inset, y: topY - bw },
                  thickness: shadeThick,
                  color: brColor,
                  opacity: 0.3 * borderOp,
                });
              }
            }
          }
        }

        const hasRichTextRunsToFlatten =
          Boolean(annot.formField?.richText) &&
          Array.isArray(annot.runs) &&
          annot.runs.some((r) => r.text.length > 0) &&
          !annot.formField?.password &&
          !(
            Boolean(annot.formField?.comb) &&
            (annot.formField?.maxLength ?? 0) > 0 &&
            !annot.formField?.multiline
          ) &&
          !(annot.formField?.formatRule && annot.formField.formatRule.kind !== 'none');

        if (hasRichTextRunsToFlatten && annot.runs) {
          const maxLenLimit =
            annot.formField?.maxLength && annot.formField.maxLength > 0
              ? Math.floor(annot.formField.maxLength)
              : 0;
          const isMultilineRich = Boolean(annot.formField?.multiline);
          const trimmedRuns: RichTextRun[] = [];
          let remChars = maxLenLimit > 0 ? maxLenLimit : Number.POSITIVE_INFINITY;
          for (const run of annot.runs) {
            if (remChars <= 0) break;
            let rawRunText = run.text || '';
            if (!isMultilineRich) {
              rawRunText = rawRunText.replace(/\r?\n/g, ' ');
            }
            if (rawRunText.length === 0) continue;
            if (rawRunText.length > remChars) {
              rawRunText = rawRunText.slice(0, remChars);
            }
            remChars -= rawRunText.length;
            const segFont = pickPdfFont(
              run.style?.fontFamily ?? annot.style.fontFamily,
              run.style?.fontWeight ?? annot.style.fontWeight,
              run.style?.fontStyle ?? annot.style.fontStyle,
              rawRunText
            );
            const cleanText = sanitizeFlattenedText(rawRunText, segFont, true);
            if (cleanText.length > 0) {
              trimmedRuns.push({ ...run, text: cleanText });
            }
          }

          if (trimmedRuns.length > 0) {
            const lhRatio = 1.15;
            const baseFormFontSize = Math.max(4, annot.style.fontSize ?? 12);
            const hardRunLinesForFit = isMultilineRich
              ? splitRunsIntoLines(trimmedRuns)
              : [trimmedRuns];
            const resolvedFitLines = hardRunLinesForFit.map((lineRuns) =>
              lineRuns.map((run) => ({
                text: run.text,
                font: pickPdfFont(
                  run.style?.fontFamily ?? annot.style.fontFamily,
                  run.style?.fontWeight ?? annot.style.fontWeight,
                  run.style?.fontStyle ?? annot.style.fontStyle,
                  run.text
                ),
                baseSize: run.style?.fontSize ?? baseFormFontSize,
              }))
            );
            const fitsRichRunsAtBaseSize = (
              sz: number,
              availW: number,
              availH: number
            ): boolean => {
              const scale = baseFormFontSize > 0 ? sz / baseFormFontSize : 1;
              const tWidth = Math.max(1, activePdfFont.widthOfTextAtSize(' ', sz) * 4);
              if (!isMultilineRich) {
                let accW = 0;
                for (const r of resolvedFitLines[0] || []) {
                  const rSize = Math.max(4, r.baseSize * scale);
                  const parts = r.text.split('\t');
                  for (let pi = 0; pi < parts.length; pi++) {
                    if (pi > 0) {
                      accW = computeNextTabX(0, accW, tWidth);
                    }
                    if (parts[pi].length > 0) {
                      accW += r.font.widthOfTextAtSize(parts[pi], rSize);
                    }
                  }
                }
                return accW <= availW;
              }
              let totalH = 0;
              for (const lineRuns of resolvedFitLines) {
                if (lineRuns.length === 0) {
                  totalH += sz * lhRatio;
                  if (totalH > availH) return false;
                  continue;
                }
                let curW = 0;
                let curLineMaxSz = sz;
                let pendingWord: Array<{ text: string; font: PDFFont; size: number; width: number }> = [];
                const pushVisualLine = () => {
                  totalH += curLineMaxSz * lhRatio;
                  curW = 0;
                  curLineMaxSz = sz;
                };
                const flushWord = () => {
                  if (pendingWord.length === 0) return;
                  const wordW = pendingWord.reduce((sum, p) => sum + p.width, 0);
                  if (curW > 0 && curW + wordW > availW + 0.01) {
                    pushVisualLine();
                  }
                  if (curW + wordW > availW + 0.01 && wordW > availW + 0.01) {
                    for (const piece of pendingWord) {
                      let chunk = '';
                      for (const ch of Array.from(piece.text)) {
                        const nextChunk = chunk + ch;
                        const nextW = piece.font.widthOfTextAtSize(nextChunk, piece.size);
                        if (chunk.length > 0 && curW + nextW > availW + 0.01) {
                          if (piece.size > curLineMaxSz) curLineMaxSz = piece.size;
                          pushVisualLine();
                          chunk = ch;
                        } else {
                          chunk = nextChunk;
                        }
                      }
                      if (chunk.length > 0) {
                        curW += piece.font.widthOfTextAtSize(chunk, piece.size);
                        if (piece.size > curLineMaxSz) curLineMaxSz = piece.size;
                      }
                    }
                  } else {
                    for (const piece of pendingWord) {
                      curW += piece.width;
                      if (piece.size > curLineMaxSz) curLineMaxSz = piece.size;
                    }
                  }
                  pendingWord = [];
                };
                for (const r of lineRuns) {
                  const rSize = Math.max(4, r.baseSize * scale);
                  const tokens = r.text.match(/\t| +|[^ \t]+/g) || [];
                  for (const tok of tokens) {
                    if (tok === '\t') {
                      flushWord();
                      curW = computeNextTabX(0, curW, tWidth);
                    } else if (/^ +$/.test(tok)) {
                      flushWord();
                      const spW = r.font.widthOfTextAtSize(tok, rSize);
                      if (curW > 0 && curW + spW > availW + 0.01) {
                        pushVisualLine();
                      } else {
                        curW += spW;
                        if (rSize > curLineMaxSz) curLineMaxSz = rSize;
                      }
                    } else {
                      pendingWord.push({
                        text: tok,
                        font: r.font,
                        size: rSize,
                        width: r.font.widthOfTextAtSize(tok, rSize),
                      });
                    }
                  }
                }
                flushWord();
                pushVisualLine();
                if (totalH > availH) return false;
              }
              return totalH <= availH;
            };
            const plainRichContent = runsToPlainText(trimmedRuns);
            const effectiveBaseFontSize = computeFormFieldFontSizePt({
              text: plainRichContent,
              boxWidthPt: w,
              boxHeightPt: h,
              maxFontSizePt: baseFormFontSize,
              shrinkToFit: Boolean(annot.formField?.shrinkToFit),
              multiline: isMultilineRich,
              lineHeight: lhRatio,
              customFits: fitsRichRunsAtBaseSize,
            });
            const fontScale = baseFormFontSize > 0 ? effectiveBaseFontSize / baseFormFontSize : 1;
            const formTabStopWidth = Math.max(
              1,
              activePdfFont.widthOfTextAtSize(' ', effectiveBaseFontSize) * 4
            );
            const align =
              annot.style.textAlign === 'center' || annot.style.textAlign === 'right'
                ? annot.style.textAlign
                : 'left';
            const padXPt = 2;
            const padYPt = 1.5;
            const maxLineW =
              ccwDeg === 0
                ? Math.max(8, w - padXPt * 2)
                : ccwDeg === 90 || ccwDeg === 270
                ? Math.max(24, h - 8)
                : Math.max(24, w - 8);

            interface FormRichSeg {
              isTab: boolean;
              text: string;
              font: PDFFont;
              size: number;
              color: ReturnType<typeof hexToRgb>;
              underline: boolean;
              strikethrough: boolean;
              width: number;
            }
            interface FormRichVisualLine {
              segs: FormRichSeg[];
              lineW: number;
              lineMaxSize: number;
              lineH: number;
            }

            const measureVisualSegsWidth = (segs: FormRichSeg[], trimTrailingSpace: boolean): number => {
              let endIdx = segs.length;
              if (trimTrailingSpace) {
                while (endIdx > 0 && !segs[endIdx - 1].isTab && /^ +$/.test(segs[endIdx - 1].text)) {
                  endIdx -= 1;
                }
              }
              let acc = 0;
              for (let i = 0; i < endIdx; i++) {
                const seg = segs[i];
                if (seg.isTab) {
                  acc = computeNextTabX(0, acc, formTabStopWidth);
                } else {
                  acc += seg.width;
                }
              }
              return acc;
            };

            const hardRunLines = isMultilineRich
              ? splitRunsIntoLines(trimmedRuns)
              : [trimmedRuns];
            const richVisualLines: FormRichVisualLine[] = [];

            const pushRichVisualLine = (segs: FormRichSeg[], trimTrailingSpace: boolean) => {
              let endIdx = segs.length;
              if (trimTrailingSpace) {
                while (endIdx > 0 && !segs[endIdx - 1].isTab && /^ +$/.test(segs[endIdx - 1].text)) {
                  endIdx -= 1;
                }
              }
              const finalSegs = endIdx === segs.length ? segs : segs.slice(0, endIdx);
              let lineMaxSize = effectiveBaseFontSize;
              for (const seg of finalSegs) {
                if (!seg.isTab && seg.size > lineMaxSize) {
                  lineMaxSize = seg.size;
                }
              }
              richVisualLines.push({
                segs: finalSegs,
                lineW: measureVisualSegsWidth(finalSegs, false),
                lineMaxSize,
                lineH: lineMaxSize * lhRatio,
              });
            };

            for (const lineRuns of hardRunLines) {
              if (lineRuns.length === 0) {
                pushRichVisualLine([], false);
                continue;
              }
              let currentSegs: FormRichSeg[] = [];
              let currentW = 0;
              let pendingWord: FormRichSeg[] = [];

              const flushPendingWord = () => {
                if (pendingWord.length === 0) return;
                const wordW = pendingWord.reduce((sum, s) => sum + s.width, 0);
                if (isMultilineRich && currentW > 0 && currentW + wordW > maxLineW + 0.01) {
                  pushRichVisualLine(currentSegs, true);
                  currentSegs = [];
                  currentW = 0;
                }
                if (isMultilineRich && currentW + wordW > maxLineW + 0.01 && wordW > maxLineW + 0.01) {
                  for (const piece of pendingWord) {
                    let chunk = '';
                    for (const ch of Array.from(piece.text)) {
                      const nextChunk = chunk + ch;
                      const nextW = piece.font.widthOfTextAtSize(nextChunk, piece.size);
                      if (chunk.length > 0 && currentW + nextW > maxLineW + 0.01) {
                        const cW = piece.font.widthOfTextAtSize(chunk, piece.size);
                        currentSegs.push({ ...piece, text: chunk, width: cW });
                        pushRichVisualLine(currentSegs, false);
                        currentSegs = [];
                        currentW = 0;
                        chunk = ch;
                      } else {
                        chunk = nextChunk;
                      }
                    }
                    if (chunk.length > 0) {
                      const cW = piece.font.widthOfTextAtSize(chunk, piece.size);
                      currentSegs.push({ ...piece, text: chunk, width: cW });
                      currentW += cW;
                    }
                  }
                } else {
                  for (const piece of pendingWord) {
                    currentSegs.push(piece);
                    currentW += piece.width;
                  }
                }
                pendingWord = [];
              };

              for (const run of lineRuns) {
                const segFont = pickPdfFont(
                  run.style?.fontFamily ?? annot.style.fontFamily,
                  run.style?.fontWeight ?? annot.style.fontWeight,
                  run.style?.fontStyle ?? annot.style.fontStyle,
                  run.text
                );
                const segSize = Math.max(4, (run.style?.fontSize ?? baseFormFontSize) * fontScale);
                const segColor = hexToRgb(run.style?.textColor ?? annot.style.textColor ?? '#000000');
                const segUnderline = Boolean(run.style?.underline ?? annot.style.underline);
                const segStrike = Boolean(run.style?.strikethrough ?? annot.style.strikethrough);
                const tokens = run.text.split(/(\t| +)/g);
                for (const tok of tokens) {
                  if (!tok) continue;
                  if (tok === '\t') {
                    flushPendingWord();
                    const nextW = computeNextTabX(0, currentW, formTabStopWidth);
                    currentSegs.push({
                      isTab: true,
                      text: '\t',
                      font: segFont,
                      size: segSize,
                      color: segColor,
                      underline: segUnderline,
                      strikethrough: segStrike,
                      width: Math.max(0, nextW - currentW),
                    });
                    currentW = nextW;
                  } else if (/^ +$/.test(tok)) {
                    flushPendingWord();
                    const spW = segFont.widthOfTextAtSize(tok, segSize);
                    if (isMultilineRich && currentW > 0 && currentW + spW > maxLineW + 0.01) {
                      pushRichVisualLine(currentSegs, true);
                      currentSegs = [];
                      currentW = 0;
                    } else {
                      currentSegs.push({
                        isTab: false,
                        text: tok,
                        font: segFont,
                        size: segSize,
                        color: segColor,
                        underline: segUnderline,
                        strikethrough: segStrike,
                        width: spW,
                      });
                      currentW += spW;
                    }
                  } else {
                    const tokW = segFont.widthOfTextAtSize(tok, segSize);
                    pendingWord.push({
                      isTab: false,
                      text: tok,
                      font: segFont,
                      size: segSize,
                      color: segColor,
                      underline: segUnderline,
                      strikethrough: segStrike,
                      width: tokW,
                    });
                  }
                }
              }
              flushPendingWord();
              pushRichVisualLine(currentSegs, false);
            }

            if (ccwDeg === 0) {
              let cursorFromTop = padYPt;
              richVisualLines.forEach((vLine) => {
                const baselineY = !isMultilineRich
                  ? bottomY + Math.max(1, (h - vLine.lineMaxSize * 0.72) / 2)
                  : topY - (cursorFromTop + vLine.lineMaxSize * 0.85);
                cursorFromTop += vLine.lineH;
                if (baselineY < bottomY + 1) return;

                let offsetX = padXPt;
                if (align === 'center') offsetX = Math.max(padXPt, (w - vLine.lineW) / 2);
                else if (align === 'right') offsetX = Math.max(padXPt, w - vLine.lineW - padXPt);
                const tx = x + offsetX;
                let curX = tx;
                for (const seg of vLine.segs) {
                  if (seg.isTab) {
                    curX = computeNextTabX(tx, curX, formTabStopWidth);
                    continue;
                  }
                  page.drawText(seg.text, {
                    x: curX,
                    y: baselineY,
                    size: seg.size,
                    font: seg.font,
                    color: seg.color,
                    opacity,
                  });
                  if (seg.underline && seg.width > 0) {
                    const uY = baselineY - Math.max(1, seg.size * 0.12);
                    page.drawLine({
                      start: { x: curX, y: uY },
                      end: { x: curX + seg.width, y: uY },
                      thickness: Math.max(0.6, seg.size * 0.06),
                      color: seg.color,
                      opacity,
                    });
                  }
                  if (seg.strikethrough && seg.width > 0) {
                    const sY = baselineY + seg.size * 0.3;
                    page.drawLine({
                      start: { x: curX, y: sY },
                      end: { x: curX + seg.width, y: sY },
                      thickness: Math.max(0.6, seg.size * 0.06),
                      color: seg.color,
                      opacity,
                    });
                  }
                  curX += seg.width;
                }
              });
            } else {
              const ux =
                ccwDeg === 90
                  ? 0
                  : ccwDeg === 180
                  ? -1
                  : ccwDeg === 270
                  ? 0
                  : Math.cos((ccwDeg * Math.PI) / 180);
              const uy =
                ccwDeg === 90
                  ? 1
                  : ccwDeg === 180
                  ? 0
                  : ccwDeg === 270
                  ? -1
                  : Math.sin((ccwDeg * Math.PI) / 180);
              const upX = -uy;
              const upY = ux;
              let lineOffsetAcc = 0;
              richVisualLines.forEach((vLine) => {
                let tx0 = x + 4;
                let ty0 = topY - vLine.lineMaxSize - 3 - lineOffsetAcc;
                if (ccwDeg === 90) {
                  tx0 = x + vLine.lineMaxSize + 3 + lineOffsetAcc;
                  ty0 = bottomY + 4;
                } else if (ccwDeg === 180) {
                  tx0 = x + w - 4;
                  ty0 = bottomY + vLine.lineMaxSize + 3 + lineOffsetAcc;
                } else if (ccwDeg === 270) {
                  tx0 = x + w - vLine.lineMaxSize - 3 - lineOffsetAcc;
                  ty0 = topY - 4;
                }
                lineOffsetAcc += vLine.lineH;
                let relAlong = 0;
                for (const seg of vLine.segs) {
                  if (seg.isTab) {
                    relAlong = computeNextTabX(0, relAlong, formTabStopWidth);
                    continue;
                  }
                  page.drawText(seg.text, {
                    x: tx0 + ux * relAlong,
                    y: ty0 + uy * relAlong,
                    size: seg.size,
                    font: seg.font,
                    color: seg.color,
                    rotate: degrees(ccwDeg),
                    opacity,
                  });
                  if (seg.underline && seg.width > 0) {
                    const uOff = -Math.max(1, seg.size * 0.12);
                    page.drawLine({
                      start: {
                        x: tx0 + ux * relAlong + upX * uOff,
                        y: ty0 + uy * relAlong + upY * uOff,
                      },
                      end: {
                        x: tx0 + ux * (relAlong + seg.width) + upX * uOff,
                        y: ty0 + uy * (relAlong + seg.width) + upY * uOff,
                      },
                      thickness: Math.max(0.6, seg.size * 0.06),
                      color: seg.color,
                      opacity,
                    });
                  }
                  if (seg.strikethrough && seg.width > 0) {
                    const sOff = seg.size * 0.3;
                    page.drawLine({
                      start: {
                        x: tx0 + ux * relAlong + upX * sOff,
                        y: ty0 + uy * relAlong + upY * sOff,
                      },
                      end: {
                        x: tx0 + ux * (relAlong + seg.width) + upX * sOff,
                        y: ty0 + uy * (relAlong + seg.width) + upY * sOff,
                      },
                      thickness: Math.max(0.6, seg.size * 0.06),
                      color: seg.color,
                      opacity,
                    });
                  }
                  relAlong += seg.width;
                }
              });
            }
          }
          break;
        }

        let content = annot.text || annot.formField?.defaultValue || '';
        if (annot.formField?.maxLength && annot.formField.maxLength > 0) {
          content = content.slice(0, annot.formField.maxLength);
        }
        if (annot.formField?.password) {
          content = content.replace(/[^\n]/g, '*');
        } else if (
          content &&
          annot.formField?.formatRule &&
          annot.formField.formatRule.kind !== 'none'
        ) {
          content = formatFormFieldValue(content, annot.formField.formatRule);
        }
        const fieldPdfFont = pickPdfFont(
          annot.style.fontFamily,
          annot.style.fontWeight,
          annot.style.fontStyle,
          content
        );
        content = sanitizeFlattenedText(content, fieldPdfFont, false);
        if (content) {
          const measureFormStr = (s: string, sz: number): number => {
            const tWidth = Math.max(1, fieldPdfFont.widthOfTextAtSize(' ', sz) * 4);
            return measureSingleLineWithTabs(s, tWidth, (chunk) =>
              fieldPdfFont.widthOfTextAtSize(chunk, sz)
            );
          };
          const maxFormFontSize = annot.style.fontSize ?? 12;
          const lhRatio = 1.15;
          const effectiveFontSize = computeFormFieldFontSizePt({
            text: content,
            boxWidthPt: w,
            boxHeightPt: h,
            maxFontSizePt: maxFormFontSize,
            shrinkToFit: Boolean(annot.formField?.shrinkToFit),
            multiline: Boolean(annot.formField?.multiline),
            lineHeight: lhRatio,
            customMeasureWidth: measureFormStr,
          });
          const formTabStopWidth = Math.max(
            1,
            fieldPdfFont.widthOfTextAtSize(' ', effectiveFontSize) * 4
          );
          const align =
            annot.style.textAlign === 'center' || annot.style.textAlign === 'right'
              ? annot.style.textAlign
              : 'left';
          const lineH = effectiveFontSize * lhRatio;
          const isCombField =
            Boolean(annot.formField?.comb) &&
            (annot.formField?.maxLength ?? 0) > 0 &&
            !annot.formField?.multiline;

          if (ccwDeg === 0) {
            if (isCombField && annot.formField?.maxLength && annot.formField.maxLength > 0) {
              const combMaxLen = annot.formField.maxLength;
              const cellW = w / combMaxLen;
              const singleContent = content.replace(/\r?\n/g, ' ').slice(0, combMaxLen);
              const singleBaselineY = bottomY + Math.max(1, (h - effectiveFontSize * 0.72) / 2);

              for (let idx = 0; idx < singleContent.length; idx++) {
                const ch = singleContent[idx];
                if (!ch || ch === ' ') continue;
                const chW = fieldPdfFont.widthOfTextAtSize(ch, effectiveFontSize);
                const cellX = x + idx * cellW;
                const tx = cellX + Math.max(0, (cellW - chW) / 2);
                page.drawText(ch, {
                  x: tx,
                  y: singleBaselineY,
                  size: effectiveFontSize,
                  font: fieldPdfFont,
                  color: textColor,
                  opacity,
                });
              }
            } else {
              const padXPt = 2;
              const padYPt = 1.5;
              const lines = annot.formField?.multiline
                ? wrapTextToWidthPt(
                    content,
                    Math.max(8, w - padXPt * 2),
                    effectiveFontSize,
                    measureFormStr
                  )
                : [content.replace(/\r?\n/g, ' ')];
              const singleBaselineY = bottomY + Math.max(1, (h - effectiveFontSize * 0.72) / 2);
              lines.forEach((line, idx) => {
                const lineW = line ? measureFormStr(line, effectiveFontSize) : 0;
                let offsetX = padXPt;
                if (align === 'center') offsetX = Math.max(padXPt, (w - lineW) / 2);
                else if (align === 'right') offsetX = Math.max(padXPt, w - lineW - padXPt);
                const tx = x + offsetX;
                const finalTy = !annot.formField?.multiline
                  ? singleBaselineY
                  : topY - (padYPt + effectiveFontSize * 0.85 + idx * lineH);
                if (finalTy < bottomY + 1) return;
                if (line) {
                  const parts = line.split(/(\t)/g);
                  let curX = tx;
                  for (const part of parts) {
                    if (!part) continue;
                    if (part === '\t') {
                      curX = computeNextTabX(tx, curX, formTabStopWidth);
                    } else {
                      page.drawText(part, {
                        x: curX,
                        y: finalTy,
                        size: effectiveFontSize,
                        font: fieldPdfFont,
                        color: textColor,
                        opacity,
                      });
                      curX += fieldPdfFont.widthOfTextAtSize(part, effectiveFontSize);
                    }
                  }
                }
              });
            }
          } else {
            const textMaxW =
              ccwDeg === 90 || ccwDeg === 270
                ? Math.max(24, h - 8)
                : Math.max(24, w - 8);
            const lines = annot.formField?.multiline
              ? wrapTextToWidthPt(content, textMaxW, effectiveFontSize, measureFormStr)
              : [content.replace(/\r?\n/g, ' ')];
            const ux =
              ccwDeg === 90
                ? 0
                : ccwDeg === 180
                ? -1
                : ccwDeg === 270
                ? 0
                : Math.cos((ccwDeg * Math.PI) / 180);
            const uy =
              ccwDeg === 90
                ? 1
                : ccwDeg === 180
                ? 0
                : ccwDeg === 270
                ? -1
                : Math.sin((ccwDeg * Math.PI) / 180);
            lines.forEach((line, idx) => {
              let tx0 = x + 4;
              let ty0 = topY - effectiveFontSize - 3 - idx * lineH;
              if (ccwDeg === 90) {
                tx0 = x + effectiveFontSize + 3 + idx * lineH;
                ty0 = bottomY + 4;
              } else if (ccwDeg === 180) {
                tx0 = x + w - 4;
                ty0 = bottomY + effectiveFontSize + 3 + idx * lineH;
              } else if (ccwDeg === 270) {
                tx0 = x + w - effectiveFontSize - 3 - idx * lineH;
                ty0 = topY - 4;
              }
              const parts = line.split(/(\t)/g);
              let relAlong = 0;
              for (const part of parts) {
                if (!part) continue;
                if (part === '\t') {
                  relAlong = computeNextTabX(0, relAlong, formTabStopWidth);
                } else {
                  page.drawText(part, {
                    x: tx0 + ux * relAlong,
                    y: ty0 + uy * relAlong,
                    size: effectiveFontSize,
                    font: fieldPdfFont,
                    color: textColor,
                    rotate: degrees(ccwDeg),
                    opacity,
                  });
                  relAlong += fieldPdfFont.widthOfTextAtSize(part, effectiveFontSize);
                }
              }
            });
          }
        }
        break;
      }

      case 'form-checkbox':
      case 'form-radio': {
        if (annot.formField?.hidden || annot.formField?.noPrint) {
          break;
        }
        const isRadio = annot.type === 'form-radio';
        const formBorderWidth = Math.max(
          0,
          annot.formField?.borderWidth ?? annot.style.strokeWidth ?? 0
        );
        const formBorderStyle: FormBorderStyle =
          annot.formField?.borderStyle ??
          annot.style.formBorderStyle ??
          (annot.style.lineStyle === 'dashed' ? 'dashed' : 'solid');
        const hasAuthorBorder =
          hasStroke && formBorderWidth > 0 && borderOp > 0;
        const formFillOp = (annot.style.fillOpacity ?? 1) * opacity;
        const hasAuthorFill = hasFill && formFillOp > 0;

        if (hasAuthorFill || hasAuthorBorder) {
          const bw = Math.max(0.5, formBorderWidth);
          if (isRadio) {
            const cx = x + w / 2;
            const cy = bottomY + h / 2;
            const r = Math.max(2, Math.min(w, h) / 2);
            page.drawCircle({
              x: cx,
              y: cy,
              size: r,
              color: hasAuthorFill ? fillColor : undefined,
              opacity: hasAuthorFill ? formFillOp : undefined,
              borderColor: hasAuthorBorder ? strokeColor : undefined,
              borderWidth: hasAuthorBorder ? bw : 0,
              borderOpacity: hasAuthorBorder ? borderOp : 0,
            });
          } else {
            if (hasAuthorFill) {
              page.drawRectangle({
                x,
                y: bottomY,
                width: w,
                height: h,
                color: fillColor,
                opacity: formFillOp,
              });
            }
            if (hasAuthorBorder) {
              if (formBorderStyle === 'underline') {
                page.drawLine({
                  start: { x, y: bottomY + bw / 2 },
                  end: { x: x + w, y: bottomY + bw / 2 },
                  thickness: bw,
                  color: strokeColor,
                  opacity: borderOp,
                });
              } else if (formBorderStyle === 'dashed') {
                page.drawRectangle({
                  x,
                  y: bottomY,
                  width: w,
                  height: h,
                  borderColor: strokeColor,
                  borderWidth: bw,
                  borderDashArray: [Math.max(2, bw * 2.5), Math.max(1.5, bw * 1.5)],
                  borderOpacity: borderOp,
                });
              } else {
                page.drawRectangle({
                  x,
                  y: bottomY,
                  width: w,
                  height: h,
                  borderColor: strokeColor,
                  borderWidth: bw,
                  borderOpacity: borderOp,
                });
                if (formBorderStyle === 'beveled' || formBorderStyle === 'inset') {
                  const lightRgb = rgb(1, 1, 1);
                  const darkRgb = rgb(0.06, 0.09, 0.16);
                  const tlColor = formBorderStyle === 'beveled' ? lightRgb : darkRgb;
                  const brColor = formBorderStyle === 'beveled' ? darkRgb : lightRgb;
                  const shadeThick = Math.max(0.75, Math.min(2, bw));
                  const inset = bw + shadeThick / 2;
                  if (w > inset * 2 && h > inset * 2) {
                    page.drawLine({
                      start: { x: x + bw, y: topY - inset },
                      end: { x: x + w - bw, y: topY - inset },
                      thickness: shadeThick,
                      color: tlColor,
                      opacity: 0.45 * borderOp,
                    });
                    page.drawLine({
                      start: { x: x + inset, y: bottomY + bw },
                      end: { x: x + inset, y: topY - bw },
                      thickness: shadeThick,
                      color: tlColor,
                      opacity: 0.45 * borderOp,
                    });
                    page.drawLine({
                      start: { x: x + bw, y: bottomY + inset },
                      end: { x: x + w - bw, y: bottomY + inset },
                      thickness: shadeThick,
                      color: brColor,
                      opacity: 0.3 * borderOp,
                    });
                    page.drawLine({
                      start: { x: x + w - inset, y: bottomY + bw },
                      end: { x: x + w - inset, y: topY - bw },
                      thickness: shadeThick,
                      color: brColor,
                      opacity: 0.3 * borderOp,
                    });
                  }
                }
              }
            }
          }
        }

        if (annot.formField?.checked) {
          const markStyle: FormCheckMarkStyle =
            annot.formField.markStyle || (isRadio ? 'circle' : 'check');
          const effBorderPt =
            hasAuthorBorder && formBorderStyle !== 'underline'
              ? Math.max(0.5, formBorderWidth)
              : 0;
          const innerSize = computeInnerBoxSize(w, h, effBorderPt, 4);
          const markSize = innerSize * getCheckboxRadioMarkRatio(isRadio, markStyle);
          const cx = x + w / 2;
          const cy = bottomY + h / 2;
          const markThickness = Math.max(1, markSize * 0.16);
          const mx = (vx: number) => cx + ((vx - 50) / 100) * markSize;
          const my = (vy: number) => cy + ((50 - vy) / 100) * markSize;

          if (markStyle === 'check') {
            const x1 = mx(9);
            const y1 = my(55);
            const x2 = mx(38);
            const y2 = my(86);
            const x3 = mx(91);
            const y3 = my(14);
            page.drawLine({
              start: { x: x1, y: y1 },
              end: { x: x2, y: y2 },
              thickness: markThickness,
              color: textColor,
              opacity,
              lineCap: PdfLineCapStyle.Round,
            });
            page.drawLine({
              start: { x: x2, y: y2 },
              end: { x: x3, y: y3 },
              thickness: markThickness,
              color: textColor,
              opacity,
              lineCap: PdfLineCapStyle.Round,
            });
          } else if (markStyle === 'cross') {
            page.drawLine({
              start: { x: mx(10), y: my(10) },
              end: { x: mx(90), y: my(90) },
              thickness: markThickness,
              color: textColor,
              opacity,
              lineCap: PdfLineCapStyle.Round,
            });
            page.drawLine({
              start: { x: mx(10), y: my(90) },
              end: { x: mx(90), y: my(10) },
              thickness: markThickness,
              color: textColor,
              opacity,
              lineCap: PdfLineCapStyle.Round,
            });
          } else if (markStyle === 'circle') {
            page.drawCircle({
              x: cx,
              y: cy,
              size: Math.max(1.2, markSize * 0.5),
              color: textColor,
              opacity,
            });
          } else if (markStyle === 'square') {
            const sq = Math.max(2, markSize);
            page.drawRectangle({
              x: cx - sq / 2,
              y: cy - sq / 2,
              width: sq,
              height: sq,
              color: textColor,
              opacity,
            });
          } else if (markStyle === 'diamond') {
            const r = markSize * 0.5;
            const dPath = `M 0 ${-r} L ${r} 0 L 0 ${r} L ${-r} 0 Z`;
            page.drawSvgPath(dPath, {
              x: cx,
              y: cy,
              color: textColor,
              opacity,
            });
          } else if (markStyle === 'star') {
            const rOut = markSize * 0.5;
            const rIn = rOut * 0.42;
            const pts: string[] = [];
            for (let i = 0; i < 10; i++) {
              const rad = -Math.PI / 2 + (i * Math.PI) / 5;
              const r = i % 2 === 0 ? rOut : rIn;
              const px = Number((Math.cos(rad) * r).toFixed(3));
              const py = Number((Math.sin(rad) * r).toFixed(3));
              pts.push(`${i === 0 ? 'M' : 'L'} ${px} ${py}`);
            }
            pts.push('Z');
            page.drawSvgPath(pts.join(' '), {
              x: cx,
              y: cy - markSize * 0.02,
              color: textColor,
              opacity,
            });
          }
        }
        break;
      }

      case 'form-dropdown': {
        if (annot.formField?.hidden || annot.formField?.noPrint) {
          break;
        }
        const formBorderWidth = Math.max(
          0,
          annot.formField?.borderWidth ?? annot.style.strokeWidth ?? 0
        );
        const formBorderStyle: FormBorderStyle =
          annot.formField?.borderStyle ??
          annot.style.formBorderStyle ??
          (annot.style.lineStyle === 'dashed' ? 'dashed' : 'solid');
        const hasAuthorBorder =
          hasStroke && formBorderWidth > 0 && borderOp > 0;
        const formFillOp = (annot.style.fillOpacity ?? 1) * opacity;
        const hasAuthorFill = hasFill && formFillOp > 0;

        if (hasAuthorFill) {
          page.drawRectangle({
            x,
            y: bottomY,
            width: w,
            height: h,
            color: fillColor,
            opacity: formFillOp,
          });
        }
        if (hasAuthorBorder) {
          const bw = Math.max(0.5, formBorderWidth);
          if (formBorderStyle === 'underline') {
            page.drawLine({
              start: { x, y: bottomY + bw / 2 },
              end: { x: x + w, y: bottomY + bw / 2 },
              thickness: bw,
              color: strokeColor,
              opacity: borderOp,
            });
          } else if (formBorderStyle === 'dashed') {
            page.drawRectangle({
              x,
              y: bottomY,
              width: w,
              height: h,
              borderColor: strokeColor,
              borderWidth: bw,
              borderDashArray: [Math.max(2, bw * 2.5), Math.max(1.5, bw * 1.5)],
              borderOpacity: borderOp,
            });
          } else {
            page.drawRectangle({
              x,
              y: bottomY,
              width: w,
              height: h,
              borderColor: strokeColor,
              borderWidth: bw,
              borderOpacity: borderOp,
            });
            if (formBorderStyle === 'beveled' || formBorderStyle === 'inset') {
              const lightRgb = rgb(1, 1, 1);
              const darkRgb = rgb(0.06, 0.09, 0.16);
              const tlColor = formBorderStyle === 'beveled' ? lightRgb : darkRgb;
              const brColor = formBorderStyle === 'beveled' ? darkRgb : lightRgb;
              const shadeThick = Math.max(0.75, Math.min(2, bw));
              const inset = bw + shadeThick / 2;
              if (w > inset * 2 && h > inset * 2) {
                page.drawLine({
                  start: { x: x + bw, y: topY - inset },
                  end: { x: x + w - bw, y: topY - inset },
                  thickness: shadeThick,
                  color: tlColor,
                  opacity: 0.45 * borderOp,
                });
                page.drawLine({
                  start: { x: x + inset, y: bottomY + bw },
                  end: { x: x + inset, y: topY - bw },
                  thickness: shadeThick,
                  color: tlColor,
                  opacity: 0.45 * borderOp,
                });
                page.drawLine({
                  start: { x: x + bw, y: bottomY + inset },
                  end: { x: x + w - bw, y: bottomY + inset },
                  thickness: shadeThick,
                  color: brColor,
                  opacity: 0.3 * borderOp,
                });
                page.drawLine({
                  start: { x: x + w - inset, y: bottomY + bw },
                  end: { x: x + w - inset, y: topY - bw },
                  thickness: shadeThick,
                  color: brColor,
                  opacity: 0.3 * borderOp,
                });
              }
            }
          }
        }

        const rawVal = annot.text || annot.formField?.defaultValue || '';
        const options = annot.formField?.options || [];
        const matchedOpt = options.find(
          (o) => (o.exportValue ?? o.label) === rawVal || o.label === rawVal
        );
        let content = matchedOpt ? matchedOpt.label : rawVal;
        const dropdownFont = pickPdfFont(
          annot.style.fontFamily,
          annot.style.fontWeight,
          annot.style.fontStyle,
          content
        );
        content = sanitizeFlattenedText(content.replace(/\r?\n/g, ' '), dropdownFont, false);
        if (content) {
          const maxFormFontSize = annot.style.fontSize ?? 11;
          const effectiveFontSize = computeFormFieldFontSizePt({
            text: content,
            boxWidthPt: w,
            boxHeightPt: h,
            maxFontSizePt: maxFormFontSize,
            shrinkToFit: Boolean(annot.formField?.shrinkToFit) || annot.style.fontSize === 0,
            multiline: false,
            lineHeight: 1.15,
            customMeasureWidth: (s, sz) => dropdownFont.widthOfTextAtSize(s, sz),
          });
          const padXPt = 2;
          const align =
            annot.style.textAlign === 'center' || annot.style.textAlign === 'right'
              ? annot.style.textAlign
              : 'left';
          const lineW = dropdownFont.widthOfTextAtSize(content, effectiveFontSize);
          let offsetX = padXPt;
          if (align === 'center') offsetX = Math.max(padXPt, (w - lineW) / 2);
          else if (align === 'right') offsetX = Math.max(padXPt, w - lineW - padXPt);
          const singleBaselineY = bottomY + Math.max(1, (h - effectiveFontSize * 0.72) / 2);
          page.drawText(content, {
            x: x + offsetX,
            y: singleBaselineY,
            size: effectiveFontSize,
            font: dropdownFont,
            color: textColor,
            opacity,
          });
        }
        break;
      }

      case 'form-listbox': {
        if (annot.formField?.hidden || annot.formField?.noPrint) {
          break;
        }
        const formBorderWidth = Math.max(
          0,
          annot.formField?.borderWidth ?? annot.style.strokeWidth ?? 0
        );
        const formBorderStyle: FormBorderStyle =
          annot.formField?.borderStyle ??
          annot.style.formBorderStyle ??
          (annot.style.lineStyle === 'dashed' ? 'dashed' : 'solid');
        const hasAuthorBorder =
          hasStroke && formBorderWidth > 0 && borderOp > 0;
        const formFillOp = (annot.style.fillOpacity ?? 1) * opacity;
        const hasAuthorFill = hasFill && formFillOp > 0;

        if (hasAuthorFill) {
          page.drawRectangle({
            x,
            y: bottomY,
            width: w,
            height: h,
            color: fillColor,
            opacity: formFillOp,
          });
        }
        if (hasAuthorBorder) {
          const bw = Math.max(0.5, formBorderWidth);
          if (formBorderStyle === 'underline') {
            page.drawLine({
              start: { x, y: bottomY + bw / 2 },
              end: { x: x + w, y: bottomY + bw / 2 },
              thickness: bw,
              color: strokeColor,
              opacity: borderOp,
            });
          } else if (formBorderStyle === 'dashed') {
            page.drawRectangle({
              x,
              y: bottomY,
              width: w,
              height: h,
              borderColor: strokeColor,
              borderWidth: bw,
              borderDashArray: [Math.max(2, bw * 2.5), Math.max(1.5, bw * 1.5)],
              borderOpacity: borderOp,
            });
          } else {
            page.drawRectangle({
              x,
              y: bottomY,
              width: w,
              height: h,
              borderColor: strokeColor,
              borderWidth: bw,
              borderOpacity: borderOp,
            });
            if (formBorderStyle === 'beveled' || formBorderStyle === 'inset') {
              const lightRgb = rgb(1, 1, 1);
              const darkRgb = rgb(0.06, 0.09, 0.16);
              const tlColor = formBorderStyle === 'beveled' ? lightRgb : darkRgb;
              const brColor = formBorderStyle === 'beveled' ? darkRgb : lightRgb;
              const shadeThick = Math.max(0.75, Math.min(2, bw));
              const inset = bw + shadeThick / 2;
              if (w > inset * 2 && h > inset * 2) {
                page.drawLine({
                  start: { x: x + bw, y: topY - inset },
                  end: { x: x + w - bw, y: topY - inset },
                  thickness: shadeThick,
                  color: tlColor,
                  opacity: 0.45 * borderOp,
                });
                page.drawLine({
                  start: { x: x + inset, y: bottomY + bw },
                  end: { x: x + inset, y: topY - bw },
                  thickness: shadeThick,
                  color: tlColor,
                  opacity: 0.45 * borderOp,
                });
                page.drawLine({
                  start: { x: x + bw, y: bottomY + inset },
                  end: { x: x + w - bw, y: bottomY + inset },
                  thickness: shadeThick,
                  color: brColor,
                  opacity: 0.3 * borderOp,
                });
                page.drawLine({
                  start: { x: x + w - inset, y: bottomY + bw },
                  end: { x: x + w - inset, y: topY - bw },
                  thickness: shadeThick,
                  color: brColor,
                  opacity: 0.3 * borderOp,
                });
              }
            }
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

          const isAutoSz = Boolean(annot.formField?.shrinkToFit) || !annot.style.fontSize;
          const effectiveFontSize = isAutoSz
            ? Math.max(6, Math.min(11, (h - 4) / Math.max(1, options.length * 1.25)))
            : Math.max(4, Math.min(72, annot.style.fontSize));
          const rowH = effectiveFontSize * 1.25;
          const padXPt = 2;
          const padYPt = 1.5;
          const align =
            annot.style.textAlign === 'center' || annot.style.textAlign === 'right'
              ? annot.style.textAlign
              : 'left';

          for (let idx = 0; idx < options.length; idx++) {
            const opt = options[idx];
            const rowTopY = topY - padYPt - idx * rowH;
            const rowBottomY = rowTopY - rowH;
            if (rowBottomY < bottomY) break;

            const optVal = opt.exportValue ?? opt.label;
            const isRowSelected = selectedSet.has(optVal) || selectedSet.has(opt.label);
            if (isRowSelected) {
              page.drawRectangle({
                x: x + 1,
                y: Math.max(bottomY + 1, rowBottomY),
                width: Math.max(2, w - 2),
                height: rowH,
                color: rgb(0.23, 0.51, 0.96),
                opacity: 0.16,
              });
            }

            const rawOptLabel = (opt.label || optVal).replace(/\r?\n/g, ' ');
            const optFont = pickPdfFont(
              annot.style.fontFamily,
              annot.style.fontWeight,
              annot.style.fontStyle,
              rawOptLabel
            );
            const cleanLabel = sanitizeFlattenedText(
              rawOptLabel,
              optFont,
              false
            );
            if (!cleanLabel) continue;
            const lineW = optFont.widthOfTextAtSize(cleanLabel, effectiveFontSize);
            let offsetX = padXPt;
            if (align === 'center') offsetX = Math.max(padXPt, (w - lineW) / 2);
            else if (align === 'right') offsetX = Math.max(padXPt, w - lineW - padXPt);
            const baselineY = rowBottomY + Math.max(1, (rowH - effectiveFontSize * 0.72) / 2);
            page.drawText(cleanLabel, {
              x: x + offsetX,
              y: baselineY,
              size: effectiveFontSize,
              font: optFont,
              color: textColor,
              opacity,
            });
          }
        }
        break;
      }

      case 'form-button': {
        if (annot.formField?.hidden || annot.formField?.noPrint) {
          break;
        }
        const formBorderWidth = Math.max(
          0,
          annot.formField?.borderWidth ?? annot.style.strokeWidth ?? 0
        );
        const formBorderStyle: FormBorderStyle =
          annot.formField?.borderStyle ??
          annot.style.formBorderStyle ??
          (annot.style.lineStyle === 'dashed' ? 'dashed' : 'solid');
        const hasAuthorBorder = hasStroke && formBorderWidth > 0 && borderOp > 0;
        const formFillOp = (annot.style.fillOpacity ?? 1) * opacity;
        const hasAuthorFill = hasFill && formFillOp > 0;

        if (hasAuthorFill) {
          page.drawRectangle({
            x,
            y: bottomY,
            width: w,
            height: h,
            color: fillColor,
            opacity: formFillOp,
          });
        }
        if (hasAuthorBorder) {
          const bw = Math.max(0.5, formBorderWidth);
          if (formBorderStyle === 'underline') {
            page.drawLine({
              start: { x, y: bottomY + bw / 2 },
              end: { x: x + w, y: bottomY + bw / 2 },
              thickness: bw,
              color: strokeColor,
              opacity: borderOp,
            });
          } else if (formBorderStyle === 'dashed') {
            page.drawRectangle({
              x,
              y: bottomY,
              width: w,
              height: h,
              borderColor: strokeColor,
              borderWidth: bw,
              borderDashArray: [Math.max(2, bw * 2.5), Math.max(1.5, bw * 1.5)],
              borderOpacity: borderOp,
            });
          } else {
            page.drawRectangle({
              x,
              y: bottomY,
              width: w,
              height: h,
              borderColor: strokeColor,
              borderWidth: bw,
              borderOpacity: borderOp,
            });
            if (formBorderStyle === 'beveled' || formBorderStyle === 'inset') {
              const lightRgb = rgb(1, 1, 1);
              const darkRgb = rgb(0.06, 0.09, 0.16);
              const tlColor = formBorderStyle === 'beveled' ? lightRgb : darkRgb;
              const brColor = formBorderStyle === 'beveled' ? darkRgb : lightRgb;
              const shadeThick = Math.max(0.75, Math.min(2, bw));
              const inset = bw + shadeThick / 2;
              if (w > inset * 2 && h > inset * 2) {
                page.drawLine({
                  start: { x: x + bw, y: topY - inset },
                  end: { x: x + w - bw, y: topY - inset },
                  thickness: shadeThick,
                  color: tlColor,
                  opacity: 0.45 * borderOp,
                });
                page.drawLine({
                  start: { x: x + inset, y: bottomY + bw },
                  end: { x: x + inset, y: topY - bw },
                  thickness: shadeThick,
                  color: tlColor,
                  opacity: 0.45 * borderOp,
                });
                page.drawLine({
                  start: { x: x + bw, y: bottomY + inset },
                  end: { x: x + w - bw, y: bottomY + inset },
                  thickness: shadeThick,
                  color: brColor,
                  opacity: 0.3 * borderOp,
                });
                page.drawLine({
                  start: { x: x + w - inset, y: bottomY + bw },
                  end: { x: x + w - inset, y: topY - bw },
                  thickness: shadeThick,
                  color: brColor,
                  opacity: 0.3 * borderOp,
                });
              }
            }
          }
        }

        const rawCaption = (annot.formField?.buttonCaption ?? '').replace(/\r?\n/g, ' ').trim();
        const btnFont = pickPdfFont(
          annot.style.fontFamily,
          annot.style.fontWeight,
          annot.style.fontStyle,
          rawCaption
        );
        const caption = sanitizeFlattenedText(rawCaption, btnFont, false);
        if (caption.length > 0) {
          const padXPt = 2;
          const availW = Math.max(4, w - padXPt * 2);
          const availH = Math.max(4, h - 4);
          const requestedSize =
            annot.style.fontSize && annot.style.fontSize > 0 ? annot.style.fontSize : 11;
          const isAutoSize = Boolean(annot.formField?.shrinkToFit) || annot.style.fontSize === 0;
          let effectiveFontSize = requestedSize;
          if (isAutoSize) {
            effectiveFontSize = Math.min(requestedSize, Math.max(6, availH * 0.65));
            const measured = btnFont.widthOfTextAtSize(caption, effectiveFontSize);
            if (measured > availW && measured > 0) {
              effectiveFontSize = Math.max(6, effectiveFontSize * (availW / measured));
            }
          }
          const lineW = btnFont.widthOfTextAtSize(caption, effectiveFontSize);
          const align =
            annot.style.textAlign === 'left' || annot.style.textAlign === 'right'
              ? annot.style.textAlign
              : 'center';
          let offsetX = (w - lineW) / 2;
          if (align === 'left') offsetX = padXPt;
          else if (align === 'right') offsetX = Math.max(padXPt, w - lineW - padXPt);
          const baselineY = bottomY + Math.max(1, (h - effectiveFontSize * 0.72) / 2);
          page.drawText(caption, {
            x: x + Math.max(2, offsetX),
            y: baselineY,
            size: effectiveFontSize,
            font: btnFont,
            color: textColor,
            opacity,
          });
        }
        break;
      }

      case 'form-signature': {
        // Do not draw "Sign here" placeholder or blue tint when flattening —
        // only stamped ink `signature` annotations are flattened onto the page.
        break;
      }

      case 'signature':
      case 'image-stamp': {
        const symbolDef = annot.stampSymbolId ? getStampSymbolById(annot.stampSymbolId) : undefined;
        if (symbolDef) {
          const symColor =
            annot.style.textColor ||
            (annot.style.strokeColor && annot.style.strokeColor !== 'transparent'
              ? annot.style.strokeColor
              : '#0F172A');
          const resolvedColor = symColor === 'transparent' ? '#0F172A' : symColor;

          // Primary export path: render exact vector SVG <path> geometry directly into the PDF
          // content stream via pdf-lib drawSvgPath so Wingdings / Wingdings 2 / Webdings stamps
          // stay crisp and authentic in Foxit, Adobe Acrobat, and all cross-platform viewers.
          let drewVector = false;
          try {
            const symScale = Math.max(4, Math.min(w, h)) / 24;
            const symRgb = hexToRgb(resolvedColor);
            const cx = x + w / 2;
            const cy = bottomY + h / 2;
            const rad = (ccwDeg * Math.PI) / 180;
            const ox = cx - symScale * (12 * Math.cos(rad) + 12 * Math.sin(rad));
            const oy = cy - symScale * (12 * Math.sin(rad) - 12 * Math.cos(rad));
            page.pushOperators(pushGraphicsState(), setLineJoin(PdfLineJoinStyle.Round));
            try {
              for (const p of symbolDef.paths) {
                page.drawSvgPath(p.d, {
                  x: ox,
                  y: oy,
                  scale: symScale,
                  rotate: degrees(ccwDeg),
                  color: p.fill ? symRgb : undefined,
                  opacity: p.fill ? textOp : undefined,
                  borderColor: p.stroke ? symRgb : undefined,
                  // drawSvgPath applies the scale matrix before emitting borderWidth,
                  // so borderWidth must stay in the unscaled 24x24 symbol coordinate space.
                  borderWidth: p.stroke ? (p.strokeWidth ?? 2) : undefined,
                  borderOpacity: p.stroke ? textOp : undefined,
                  borderLineCap: PdfLineCapStyle.Round,
                });
              }
            } finally {
              page.pushOperators(popGraphicsState());
            }
            drewVector = true;
          } catch {
            drewVector = false;
          }

          if (drewVector) {
            break;
          }

          // Secondary fallback: high-res PNG rasterization via Canvas 2D Path2D / SVG
          const pngBytes = await rasterizeStampSymbolToPngBytes(symbolDef, resolvedColor, 512);
          if (pngBytes) {
            const embedded = await pdfDoc.embedPng(pngBytes);
            let ax = x;
            let ay = bottomY;
            let drawW = w;
            let drawH = h;
            if (ccwDeg === 90) {
              ax = x + w;
              ay = bottomY;
              drawW = h;
              drawH = w;
            } else if (ccwDeg === 180) {
              ax = x + w;
              ay = bottomY + h;
            } else if (ccwDeg === 270) {
              ax = x;
              ay = bottomY + h;
              drawW = h;
              drawH = w;
            }
            page.drawImage(embedded, {
              x: ax,
              y: ay,
              width: Math.max(8, drawW),
              height: Math.max(8, drawH),
              rotate: degrees(ccwDeg),
              opacity: textOp,
            });
          }
          break;
        }
        let drewAppearancePdf = false;
        if (annot.appearancePdfBase64) {
          try {
            const apBytes = base64ToUint8Array(annot.appearancePdfBase64);
            const apDoc = await PDFDocument.load(apBytes, {
              ignoreEncryption: false,
              throwOnInvalidObject: false,
              updateMetadata: false,
            });
            const apPages = apDoc.getPages();
            if (apPages.length > 0) {
              const embeddedPage = await pdfDoc.embedPage(apPages[0]);
              let ax = x;
              let ay = bottomY;
              let drawW = w;
              let drawH = h;
              if (ccwDeg === 90) {
                ax = x + w;
                ay = bottomY;
                drawW = h;
                drawH = w;
              } else if (ccwDeg === 180) {
                ax = x + w;
                ay = bottomY + h;
              } else if (ccwDeg === 270) {
                ax = x;
                ay = bottomY + h;
                drawW = h;
                drawH = w;
              } else if (ccwDeg !== 0) {
                const cx = x + w / 2;
                const cy = bottomY + h / 2;
                const rad = (ccwDeg * Math.PI) / 180;
                ax = cx - (w / 2) * Math.cos(rad) + (h / 2) * Math.sin(rad);
                ay = cy - (w / 2) * Math.sin(rad) - (h / 2) * Math.cos(rad);
              }
              const effOp = Math.max(0, Math.min(1, opacity));
              const blendModeName: PdfBlendMode = annot.style.blendMode || 'Normal';
              const gsDict = pdfDoc.context.obj({
                Type: PDFName.of('ExtGState'),
                ca: effOp,
                CA: effOp,
                BM: PDFName.of(blendModeName),
              });
              const gsKey = page.node.newExtGState('GS', gsDict);
              page.pushOperators(pushGraphicsState(), setGraphicsState(gsKey));
              try {
                page.drawPage(embeddedPage, {
                  x: ax,
                  y: ay,
                  width: Math.max(1, drawW),
                  height: Math.max(1, drawH),
                  rotate: degrees(ccwDeg),
                });
              } finally {
                page.pushOperators(popGraphicsState());
              }
              drewAppearancePdf = true;
            }
          } catch (apErr) {
            log(
              `Warning: failed embedding appearancePdfBase64 for ${rawAnnot.id}; falling back to imageDataUrl: ${
                apErr instanceof Error ? apErr.message : String(apErr)
              }`
            );
            drewAppearancePdf = false;
          }
        }
        if (drewAppearancePdf) {
          break;
        }
        const isPngDataUrl = Boolean(annot.imageDataUrl?.startsWith('data:image/png'));
        const isJpegDataUrl = Boolean(
          annot.imageDataUrl?.startsWith('data:image/jpeg') ||
            annot.imageDataUrl?.startsWith('data:image/jpg')
        );
        if (annot.imageDataUrl && (isPngDataUrl || isJpegDataUrl)) {
          try {
            const base64 = annot.imageDataUrl.split(',')[1];
            const imgBytes = base64ToUint8Array(base64);
            const embedded = isJpegDataUrl
              ? await pdfDoc.embedJpg(imgBytes)
              : await pdfDoc.embedPng(imgBytes);
            let ax = x;
            let ay = bottomY;
            let drawW = w;
            let drawH = h;
            if (ccwDeg === 90) {
              ax = x + w;
              ay = bottomY;
              drawW = h;
              drawH = w;
            } else if (ccwDeg === 180) {
              ax = x + w;
              ay = bottomY + h;
            } else if (ccwDeg === 270) {
              ax = x;
              ay = bottomY + h;
              drawW = h;
              drawH = w;
            } else if (ccwDeg !== 0) {
              const cx = x + w / 2;
              const cy = bottomY + h / 2;
              const rad = (ccwDeg * Math.PI) / 180;
              ax = cx - (w / 2) * Math.cos(rad) + (h / 2) * Math.sin(rad);
              ay = cy - (w / 2) * Math.sin(rad) - (h / 2) * Math.cos(rad);
            }
            const effOp = Math.max(0, Math.min(1, opacity));
            if (annot.style.blendMode && annot.style.blendMode !== 'Normal') {
              const gsDict = pdfDoc.context.obj({
                Type: PDFName.of('ExtGState'),
                ca: effOp,
                CA: effOp,
                BM: PDFName.of(annot.style.blendMode),
              });
              const gsKey = page.node.newExtGState('GS', gsDict);
              page.pushOperators(pushGraphicsState(), setGraphicsState(gsKey));
              try {
                page.drawImage(embedded, {
                  x: ax,
                  y: ay,
                  width: Math.max(12, drawW),
                  height: Math.max(12, drawH),
                  rotate: degrees(ccwDeg),
                });
              } finally {
                page.pushOperators(popGraphicsState());
              }
            } else {
              page.drawImage(embedded, {
                x: ax,
                y: ay,
                width: Math.max(12, drawW),
                height: Math.max(12, drawH),
                rotate: degrees(ccwDeg),
                opacity: effOp,
              });
            }
          } catch {
            // Fallback text stamp if image embedding fails
            if (annot.text) {
              const safeFallback = sanitizePdfWinAnsiText(annot.text, helveticaBold, true);
              if (safeFallback) {
                page.drawText(safeFallback, {
                  x,
                  y: bottomY + 6,
                  size: fontSize,
                  font: helveticaBold,
                  color: textColor,
                  opacity: textOp,
                });
              }
            }
          }
        } else if (annot.text) {
          const stampFillColor =
            annot.style.fillColor && annot.style.fillColor !== 'transparent'
              ? hexToRgb(annot.style.fillColor)
              : undefined;
          const stampFillOp = (annot.style.fillOpacity ?? 1) * opacity;
          const stampBorderOp = (annot.style.borderOpacity ?? 1) * opacity;
          const stampBorderW = strokeWidth;
          page.drawRectangle({
            x,
            y: bottomY,
            width: Math.max(24, w),
            height: Math.max(20, h),
            color: stampFillColor && stampFillOp > 0 ? stampFillColor : undefined,
            opacity: stampFillColor && stampFillOp > 0 ? stampFillOp : undefined,
            borderColor: hasStroke && stampBorderOp > 0 && stampBorderW > 0 ? strokeColor : undefined,
            borderWidth: hasStroke && stampBorderOp > 0 ? stampBorderW : 0,
            borderOpacity: hasStroke ? stampBorderOp : 0,
          });
          const stampLabel = sanitizePdfWinAnsiText(annot.text.toUpperCase(), helveticaBold, true);
          const stampTextW = stampLabel ? helveticaBold.widthOfTextAtSize(stampLabel, fontSize) : 0;
          let tx = x + Math.max(6, (w - stampTextW) / 2);
          let ty = bottomY + h / 2 - fontSize * 0.34;
          if (ccwDeg === 90) {
            tx = x + w / 2 + fontSize / 3;
            ty = bottomY + 8;
          } else if (ccwDeg === 180) {
            tx = x + w - 8;
            ty = bottomY + h / 2 + fontSize / 3;
          } else if (ccwDeg === 270) {
            tx = x + w / 2 - fontSize / 3;
            ty = topY - 8;
          }
          if (stampLabel) {
            page.drawText(stampLabel, {
              x: tx,
              y: ty,
              size: fontSize,
              font: helveticaBold,
              color: annot.style.textColor ? textColor : strokeColor,
              rotate: degrees(ccwDeg),
              opacity: textOp,
            });
          }
        }
        break;
      }

      case 'ink': {
        if (annot.inkPaths && annot.inkPaths.length > 0) {
          for (const path of annot.inkPaths) {
            for (let i = 0; i < path.length - 1; i++) {
              const p1 = path[i];
              const p2 = path[i + 1];
              page.drawLine({
                start: { x: cropX + p1.x * pw, y: cropY + ph - p1.y * ph },
                end: { x: cropX + p2.x * pw, y: cropY + ph - p2.y * ph },
                thickness: strokeWidth,
                dashArray: borderDashArray,
                color: strokeColor,
                opacity: borderOp,
              });
            }
          }
        }
        break;
      }
    }
    } catch (annotErr) {
      const charIssues = rawAnnot.text
        ? findWinAnsiUnsupportedChars(rawAnnot.text, helvetica)
        : undefined;
      const errMsg =
        annotErr instanceof Error ? annotErr.message : String(annotErr || 'Unknown flatten error');
      log(
        `FAILED on annotation #${annotIdx + 1} id=${rawAnnot.id} type=${rawAnnot.type} page=${rawAnnot.pageNumber}: ${errMsg}`
      );
      throw new PdfFlattenError(
        `Failed flattening ${rawAnnot.type} on page ${rawAnnot.pageNumber}: ${errMsg}`,
        {
          cause: annotErr,
          annot: rawAnnot,
          failingCharCodes: charIssues,
          stepLogs,
        }
      );
    }
  }

  if (tagAsHezOverlay && origContentRefsByPage.size > 0) {
    for (const [pageIdx, origRefs] of origContentRefsByPage.entries()) {
      const page = pages[pageIdx];
      if (!page) continue;
      const contents = page.node.Contents();
      if (contents instanceof PDFArray) {
        for (let i = 0; i < contents.size(); i++) {
          const item = contents.get(i);
          if (item instanceof PDFRef && origRefs.has(item.toString())) continue;
          const streamObj = item instanceof PDFRef ? pdfDoc.context.lookup(item) : item;
          if (streamObj instanceof PDFStream) {
            streamObj.dict.set(PDFName.of('HezOverlay'), PDFBool.True);
          }
        }
      } else if (contents instanceof PDFStream) {
        contents.dict.set(PDFName.of('HezOverlay'), PDFBool.True);
      }
    }
  }

  log('All annotations flattened onto PDFDocument');
}

/**
 * Flattens all interactive annotations, drawings, textboxes, measurements,
 * checkmarks, form fields, and signatures permanently into the PDF pages.
 */
export async function flattenAnnotationsToPdf(
  pdfBytes: Uint8Array,
  annotations: PdfAnnotation[],
  defaultMeasureSettings?: MeasureSettings,
  stepLogs?: string[],
  exportSanitizationOut?: ExportSanitizationSummary,
  options?: { tagAsHezOverlay?: boolean; defaultDistanceScale?: DistanceScale }
): Promise<Uint8Array> {
  const log = (msg: string) => {
    if (stepLogs) stepLogs.push(`[${new Date().toISOString()}] ${msg}`);
  };

  log(`Loading working PDF (${pdfBytes.byteLength} bytes) for flattening ${annotations.length} annotation(s)`);
  const pdfDoc = await loadNormalizedPdfDocument(pdfBytes);
  await applyFlattenedAnnotationsToDoc(
    pdfDoc,
    annotations,
    defaultMeasureSettings,
    stepLogs,
    exportSanitizationOut,
    options
  );
  log('All annotations flattened; serializing output PDF bytes');
  return pdfDoc.save({ useObjectStreams: false, updateFieldAppearances: false });
}

export interface InspectedPdfPushbutton {
  managed: boolean;
  actionType: FormButtonActionType;
  url?: string;
  page?: number;
  resetFields?: string[];
  resetExclude?: boolean;
}

/**
 * Inspects a PDF Pushbutton widget/field dictionary (`/FT /Btn`, bit 17) to determine whether
 * HezPDF can safely ingest and round-trip it without losing custom icons or complex JS.
 * Returns `{ managed: true, ... }` ONLY when there is no custom icon (`/MK /I`, `/RI`, `/IX`)
 * and the action (`/A` or `/AA /U`) is empty or a supported standard action
 * (`ResetForm`, `Named /Print`, simple `this.print(...)` JS, `URI`, or `GoTo` to a valid page).
 */
export function inspectManagedPdfPushbutton(
  dict: PDFDict,
  pdfDoc: PDFDocument,
  pages: PDFPage[]
): InspectedPdfPushbutton {
  const resolve = (val: unknown): unknown => {
    let curr = val;
    for (let depth = 0; depth < 6; depth++) {
      if (curr instanceof PDFRef) {
        curr = pdfDoc.context.lookup(curr);
      } else {
        break;
      }
    }
    return curr;
  };

  const decodeText = (val: unknown): string => {
    const resolved = resolve(val);
    if (resolved instanceof PDFString || resolved instanceof PDFHexString) {
      return resolved.decodeText();
    }
    if (resolved instanceof PDFStream) {
      try {
        const bytes = resolved.getContents();
        return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
      } catch {
        return '';
      }
    }
    return '';
  };

  const decodeName = (val: unknown): string => {
    const resolved = resolve(val);
    if (resolved instanceof PDFName) {
      return resolved.decodeText();
    }
    return '';
  };

  const getFullFieldName = (fieldDict: PDFDict): string => {
    const parts: string[] = [];
    let curr: PDFDict | undefined = fieldDict;
    const visited = new Set<PDFDict>();
    while (curr && !visited.has(curr)) {
      visited.add(curr);
      const t = decodeText(curr.get(PDFName.of('T'))).trim();
      if (t) parts.unshift(t);
      const p = resolve(curr.get(PDFName.of('Parent')));
      curr = p instanceof PDFDict ? p : undefined;
    }
    return parts.join('.');
  };

  // Reject custom icon pushbuttons (/MK /I, /RI, /IX) and capture /MK /CA caption text
  const mkObj = resolve(dict.get(PDFName.of('MK')));
  let mkCaption = '';
  if (mkObj instanceof PDFDict) {
    if (
      mkObj.get(PDFName.of('I')) !== undefined ||
      mkObj.get(PDFName.of('RI')) !== undefined ||
      mkObj.get(PDFName.of('IX')) !== undefined
    ) {
      return { managed: false, actionType: 'none' };
    }
    mkCaption = decodeText(mkObj.get(PDFName.of('CA'))).trim();
  }

  // Reject /AP-only decorative/icon/vector pushbuttons (has /AP appearance with NO /MK /CA caption)
  // so their baked appearance streams remain 100% untouched in the base PDF.
  const apObj = resolve(dict.get(PDFName.of('AP')));
  const hasAppearanceStream =
    apObj instanceof PDFStream || (apObj instanceof PDFDict && apObj.entries().length > 0);
  if (hasAppearanceStream && !mkCaption) {
    return { managed: false, actionType: 'none' };
  }

  // Inspect /A and /AA (only allow empty or single supported /A or /AA /U Mouse Up action)
  const mainActionRaw = dict.get(PDFName.of('A'));
  const mainAction = resolve(mainActionRaw);
  const aaObj = resolve(dict.get(PDFName.of('AA')));
  let aaUpAction: unknown;
  if (aaObj instanceof PDFDict) {
    const entries = aaObj.entries();
    for (const [k, v] of entries) {
      const kName = decodeName(k);
      if (kName !== 'U') {
        return { managed: false, actionType: 'none' };
      }
      aaUpAction = resolve(v);
    }
  } else if (dict.get(PDFName.of('AA')) !== undefined) {
    return { managed: false, actionType: 'none' };
  }

  if (mainActionRaw !== undefined && aaUpAction !== undefined) {
    return { managed: false, actionType: 'none' };
  }

  const actionObj = mainActionRaw !== undefined ? mainAction : aaUpAction;
  if (actionObj === undefined) {
    return { managed: true, actionType: 'none' };
  }
  if (!(actionObj instanceof PDFDict)) {
    return { managed: false, actionType: 'none' };
  }
  if (actionObj.get(PDFName.of('Next')) !== undefined) {
    return { managed: false, actionType: 'none' };
  }

  const sName = decodeName(actionObj.get(PDFName.of('S')));
  if (sName === 'ResetForm') {
    const fieldsArr = resolve(actionObj.get(PDFName.of('Fields')));
    let resetFields: string[] | undefined;
    if (fieldsArr instanceof PDFArray && fieldsArr.size() > 0) {
      const names: string[] = [];
      for (let i = 0; i < fieldsArr.size(); i++) {
        const item = resolve(fieldsArr.get(i));
        if (item instanceof PDFString || item instanceof PDFHexString) {
          const s = item.decodeText().trim();
          if (s) names.push(s);
        } else if (item instanceof PDFDict) {
          const fn = getFullFieldName(item);
          if (fn) names.push(fn);
        }
      }
      if (names.length > 0) resetFields = names;
    }
    const flagsObj = resolve(actionObj.get(PDFName.of('Flags')));
    const flagsNum = flagsObj instanceof PDFNumber ? flagsObj.asNumber() : 0;
    const resetExclude = Boolean(flagsNum & 1);
    return {
      managed: true,
      actionType: 'reset',
      ...(resetFields ? { resetFields } : {}),
      ...(resetExclude ? { resetExclude: true } : {}),
    };
  }

  if (sName === 'Named') {
    const nName = decodeName(actionObj.get(PDFName.of('N')));
    if (nName === 'Print') {
      return { managed: true, actionType: 'print' };
    }
    return { managed: false, actionType: 'none' };
  }

  if (sName === 'JavaScript') {
    const jsText = decodeText(actionObj.get(PDFName.of('JS'))).trim();
    if (/^this\.print\s*\([^;{}]*\)\s*;?$/i.test(jsText)) {
      return { managed: true, actionType: 'print' };
    }
    return { managed: false, actionType: 'none' };
  }

  if (sName === 'URI') {
    const uri = decodeText(actionObj.get(PDFName.of('URI'))).trim();
    return {
      managed: true,
      actionType: 'uri',
      url: uri,
    };
  }

  if (sName === 'GoTo') {
    const dest = resolve(actionObj.get(PDFName.of('D')));
    if (dest instanceof PDFArray && dest.size() > 0) {
      const firstRaw = dest.get(0);
      let resolvedPageIdx = -1;
      if (firstRaw instanceof PDFRef) {
        resolvedPageIdx = pages.findIndex((p) => p.ref === firstRaw);
      }
      if (resolvedPageIdx < 0) {
        const firstResolved = resolve(firstRaw);
        if (firstResolved instanceof PDFDict) {
          resolvedPageIdx = pages.findIndex((p) => p.node === firstResolved);
        } else if (firstResolved instanceof PDFNumber) {
          const idx = Math.floor(firstResolved.asNumber());
          if (idx >= 0 && idx < pages.length) {
            resolvedPageIdx = idx;
          }
        }
      }
      if (resolvedPageIdx >= 0 && resolvedPageIdx < pages.length) {
        return {
          managed: true,
          actionType: 'goto',
          page: resolvedPageIdx + 1,
        };
      }
    }
    return { managed: false, actionType: 'none' };
  }

  return { managed: false, actionType: 'none' };
}

/**
 * Scans every page's `/Annots` array, repairs stale `/P` page back-pointers on annotations
 * (and always sets `/P` to `page.ref` on `/Subtype /Widget` dicts), walks up `/Parent`
 * (with a max-depth 16 cycle guard) to find each widget's root field `PDFRef` while keeping
 * `/Parent` ↔ `/Kids` links consistent, and ensures every unique root field ref is
 * registered in `/Catalog /AcroForm /Fields`.
 * Leaves `/SigFlags` intact (and sets `SignaturesExist` if absent) whenever any field or kid
 * in `/AcroForm /Fields` has `/FT /Sig`.
 */
export function reconcileUntouchedWidgetsIntoAcroForm(pdfDoc: PDFDocument): void {
  const rootRefs: PDFRef[] = [];
  const seenRootKeys = new Set<string>();

  const findRootFieldRef = (startRef: PDFRef, startDict: PDFDict): PDFRef => {
    let currRef: PDFRef = startRef;
    let currDict: PDFDict = startDict;
    const visited = new Set<string>([startRef.toString()]);
    for (let depth = 0; depth < 16; depth++) {
      const parentRaw = currDict.get(PDFName.of('Parent'));
      if (!(parentRaw instanceof PDFRef)) break;
      const parentKey = parentRaw.toString();
      if (visited.has(parentKey)) break;
      const parentObj = pdfDoc.context.lookup(parentRaw);
      if (!(parentObj instanceof PDFDict)) break;

      const kidsObj = pdfDoc.context.lookup(parentObj.get(PDFName.of('Kids')));
      if (kidsObj instanceof PDFArray) {
        const currKey = currRef.toString();
        let hasChild = false;
        for (let k = 0; k < kidsObj.size(); k++) {
          const kid = kidsObj.get(k);
          if (kid instanceof PDFRef && kid.toString() === currKey) {
            hasChild = true;
            break;
          }
        }
        if (!hasChild) {
          kidsObj.push(currRef);
        }
      }

      visited.add(parentKey);
      currRef = parentRaw;
      currDict = parentObj;
    }
    return currRef;
  };

  const pages = pdfDoc.getPages();
  for (const page of pages) {
    const annotsArr = page.node.Annots();
    if (!(annotsArr instanceof PDFArray)) continue;
    for (let i = 0; i < annotsArr.size(); i++) {
      const entry = annotsArr.get(i);
      let annotDict: PDFDict | undefined;
      let rootRef: PDFRef | undefined;
      if (entry instanceof PDFRef) {
        const looked = pdfDoc.context.lookup(entry);
        if (looked instanceof PDFDict) {
          annotDict = looked;
        }
      } else if (entry instanceof PDFDict) {
        annotDict = entry;
      }
      if (!annotDict) continue;

      const existingP = annotDict.get(PDFName.of('P'));
      if (
        existingP !== undefined &&
        (!(existingP instanceof PDFRef) || existingP.toString() !== page.ref.toString())
      ) {
        annotDict.set(PDFName.of('P'), page.ref);
      }

      const subtype = pdfDoc.context.lookup(annotDict.get(PDFName.of('Subtype')));
      if (!(subtype instanceof PDFName) || subtype.decodeText() !== 'Widget') continue;

      annotDict.set(PDFName.of('P'), page.ref);

      if (entry instanceof PDFRef) {
        rootRef = findRootFieldRef(entry, annotDict);
      } else {
        const parentRaw = annotDict.get(PDFName.of('Parent'));
        if (parentRaw instanceof PDFRef) {
          const parentObj = pdfDoc.context.lookup(parentRaw);
          if (parentObj instanceof PDFDict) {
            rootRef = findRootFieldRef(parentRaw, parentObj);
          }
        }
      }
      if (!rootRef) continue;
      const key = rootRef.toString();
      if (!seenRootKeys.has(key)) {
        seenRootKeys.add(key);
        rootRefs.push(rootRef);
      }
    }
  }

  if (rootRefs.length === 0) return;

  const existingAcroForm = pdfDoc.context.lookup(pdfDoc.catalog.get(PDFName.of('AcroForm')));
  let acroFormDict: PDFDict;
  if (existingAcroForm instanceof PDFDict) {
    acroFormDict = existingAcroForm;
  } else {
    acroFormDict = pdfDoc.context.obj({});
    pdfDoc.catalog.set(PDFName.of('AcroForm'), acroFormDict);
  }

  const existingFields = pdfDoc.context.lookup(acroFormDict.get(PDFName.of('Fields')));
  let fieldsArr: PDFArray;
  if (existingFields instanceof PDFArray) {
    fieldsArr = existingFields;
  } else {
    fieldsArr = pdfDoc.context.obj([]);
    acroFormDict.set(PDFName.of('Fields'), fieldsArr);
  }

  const existingFieldKeys = new Set<string>();
  for (let i = 0; i < fieldsArr.size(); i++) {
    const item = fieldsArr.get(i);
    if (item instanceof PDFRef) {
      existingFieldKeys.add(item.toString());
    }
  }

  for (const ref of rootRefs) {
    const key = ref.toString();
    if (!existingFieldKeys.has(key)) {
      fieldsArr.push(ref);
      existingFieldKeys.add(key);
    }
  }

  const hasSigInFieldTree = (dict: PDFDict, visited: Set<PDFDict>, depth: number): boolean => {
    if (depth > 16 || visited.has(dict)) return false;
    visited.add(dict);
    const ftObj = pdfDoc.context.lookup(dict.get(PDFName.of('FT')));
    if (ftObj instanceof PDFName && ftObj.decodeText() === 'Sig') return true;
    const kidsObj = pdfDoc.context.lookup(dict.get(PDFName.of('Kids')));
    if (kidsObj instanceof PDFArray) {
      for (let i = 0; i < kidsObj.size(); i++) {
        const kidObj = pdfDoc.context.lookup(kidsObj.get(i));
        if (kidObj instanceof PDFDict && hasSigInFieldTree(kidObj, visited, depth + 1)) {
          return true;
        }
      }
    }
    return false;
  };

  let hasSigField = false;
  const sigVisited = new Set<PDFDict>();
  for (let i = 0; i < fieldsArr.size(); i++) {
    const fieldObj = pdfDoc.context.lookup(fieldsArr.get(i));
    if (fieldObj instanceof PDFDict && hasSigInFieldTree(fieldObj, sigVisited, 0)) {
      hasSigField = true;
      break;
    }
  }
  if (hasSigField && !acroFormDict.get(PDFName.of('SigFlags'))) {
    acroFormDict.set(PDFName.of('SigFlags'), PDFNumber.of(1));
  }
}

/**
 * Writes interactive form field annotations (`form-textfield`, `form-checkbox`, `form-radio`,
 * `form-dropdown`, `form-listbox`, `form-button`) as native interactive PDF AcroForm widget fields,
 * preserving widget `/Annots` order and per-page `/Tabs` order.
 */
export async function writeAcroFormFieldsToPdf(
  pdfDoc: PDFDocument,
  formAnnotations: PdfAnnotation[],
  stepLogs?: string[],
  pageTabOrders?: Record<number, PageTabOrderMode>,
  calculationOrder?: string[]
): Promise<void> {
  const log = (msg: string) => {
    if (stepLogs) stepLogs.push(msg);
  };

  const pages = pdfDoc.getPages();
  const form = pdfDoc.getForm();

  // Helper to resolve inheritable /FT, /Ff, and /V walking /Parent with cycle guard
  const resolveInheritableFieldProp = (
    dict: PDFDict,
    key: 'FT' | 'Ff' | 'V'
  ): unknown => {
    let curr: PDFDict | undefined = dict;
    const visited = new Set<PDFDict>();
    while (curr && !visited.has(curr)) {
      visited.add(curr);
      const raw = curr.get(PDFName.of(key));
      if (raw !== undefined) {
        return pdfDoc.context.lookup(raw);
      }
      const parentRaw = curr.get(PDFName.of('Parent'));
      const parent: unknown = parentRaw ? pdfDoc.context.lookup(parentRaw) : undefined;
      curr = parent instanceof PDFDict ? parent : undefined;
    }
    return undefined;
  };

  const STRUCTURAL_FF_MASK = (1 << 16) | (1 << 15) | (1 << 17);
  const resolveResolvedFieldFlags = (
    dict: PDFDict,
    inheritedFf?: number
  ): number => {
    let baseFlags: number | undefined;
    let structuralBits = inheritedFf !== undefined ? inheritedFf & STRUCTURAL_FF_MASK : 0;
    let curr: PDFDict | undefined = dict;
    const visited = new Set<PDFDict>();
    let depth = 0;
    while (curr && !visited.has(curr) && depth < 16) {
      visited.add(curr);
      const raw = curr.get(PDFName.of('Ff'));
      if (raw !== undefined) {
        const lookedUp = pdfDoc.context.lookup(raw);
        if (lookedUp instanceof PDFNumber) {
          const numVal = lookedUp.asNumber();
          if (baseFlags === undefined) {
            baseFlags = numVal;
          }
          structuralBits |= numVal & STRUCTURAL_FF_MASK;
        }
      }
      const parentRaw = curr.get(PDFName.of('Parent'));
      const parent: unknown = parentRaw ? pdfDoc.context.lookup(parentRaw) : undefined;
      curr = parent instanceof PDFDict ? parent : undefined;
      depth++;
    }
    return (baseFlags ?? inheritedFf ?? 0) | structuralBits;
  };

  // Returns true ONLY for HezPDF-managed AcroForm field types:
  // Tx, Ch, non-Pushbutton Btn, and managed Pushbuttons (no custom icon /MK /I & empty/supported action).
  // Returns false for Sig, icon/complex-JS Pushbutton Btn, or unknown types.
  const isManagedAcroFormField = (
    fieldOrWidgetDict: PDFDict,
    inheritedFt?: string,
    inheritedFf?: number
  ): boolean => {
    const ftObj = resolveInheritableFieldProp(fieldOrWidgetDict, 'FT');
    const ft = ftObj instanceof PDFName ? ftObj.decodeText() : inheritedFt;
    if (ft === 'Tx' || ft === 'Ch') return true;
    if (ft === 'Btn') {
      const ff = resolveResolvedFieldFlags(fieldOrWidgetDict, inheritedFf);
      if (Boolean(ff & (1 << 16))) {
        return inspectManagedPdfPushbutton(fieldOrWidgetDict, pdfDoc, pages).managed;
      }
      return true;
    }
    if (ft === 'Sig') {
      // Treat unsigned /FT /Sig widgets (no /V dictionary) as managed so re-saving doesn't duplicate them;
      // leave already-signed /FT /Sig widgets untouched on the base PDF.
      const vObj = resolveInheritableFieldProp(fieldOrWidgetDict, 'V');
      return vObj === undefined || vObj === PDFNull;
    }
    return false;
  };

  // Recursively prune ONLY managed leaf fields from /AcroForm /Fields; keep Sig, Pushbutton,
  // unknown fields, and any shared parent container that still holds untouched kids intact.
  const pruneManagedFieldsArray = (
    arr: PDFArray,
    visited: Set<PDFDict>,
    inheritedFt?: string,
    inheritedFf?: number
  ): boolean => {
    let keptAny = false;
    for (let i = arr.size() - 1; i >= 0; i--) {
      const ref = arr.get(i);
      const obj = pdfDoc.context.lookup(ref);
      if (!(obj instanceof PDFDict)) {
        keptAny = true;
        continue;
      }
      if (visited.has(obj)) {
        keptAny = true;
        continue;
      }
      visited.add(obj);

      const directFtObj = pdfDoc.context.lookup(obj.get(PDFName.of('FT')));
      const effectiveFt =
        directFtObj instanceof PDFName ? directFtObj.decodeText() : inheritedFt;
      const directFfObj = pdfDoc.context.lookup(obj.get(PDFName.of('Ff')));
      const effectiveFf =
        directFfObj instanceof PDFNumber
          ? directFfObj.asNumber() | ((inheritedFf ?? 0) & STRUCTURAL_FF_MASK)
          : inheritedFf;

      const kidsObj = pdfDoc.context.lookup(obj.get(PDFName.of('Kids')));
      if (kidsObj instanceof PDFArray && kidsObj.size() > 0) {
        const anyKidKept = pruneManagedFieldsArray(
          kidsObj,
          visited,
          effectiveFt,
          effectiveFf
        );
        if (!anyKidKept) {
          arr.remove(i);
        } else {
          keptAny = true;
        }
      } else {
        if (isManagedAcroFormField(obj, effectiveFt, effectiveFf)) {
          arr.remove(i);
        } else {
          keptAny = true;
        }
      }
    }
    return keptAny;
  };

  // Selectively prune managed fields in /AcroForm /Fields and managed /Subtype /Widget page annotations
  // so re-saving never collides with previously ingested fields while leaving /Sig & Pushbutton widgets untouched.
  const existingFieldsArr = pdfDoc.context.lookup(form.acroForm.dict.get(PDFName.of('Fields')));
  if (existingFieldsArr instanceof PDFArray) {
    pruneManagedFieldsArray(existingFieldsArr, new Set<PDFDict>());
  } else {
    form.acroForm.dict.set(PDFName.of('Fields'), pdfDoc.context.obj([]));
  }

  for (const page of pages) {
    const annotsArr = page.node.Annots();
    if (annotsArr instanceof PDFArray) {
      for (let i = annotsArr.size() - 1; i >= 0; i--) {
        const ref = annotsArr.get(i);
        const obj = pdfDoc.context.lookup(ref);
        if (obj instanceof PDFDict) {
          const subtype = obj.get(PDFName.of('Subtype'));
          if (
            subtype instanceof PDFName &&
            subtype.decodeText() === 'Widget' &&
            isManagedAcroFormField(obj)
          ) {
            annotsArr.remove(i);
          }
        }
      }
    }
  }

  const textFields = formAnnotations.filter((a) => a.type === 'form-textfield');
  const checkboxFields = formAnnotations.filter((a) => a.type === 'form-checkbox');
  const radioFields = formAnnotations.filter((a) => a.type === 'form-radio');
  const dropdownFields = formAnnotations.filter((a) => a.type === 'form-dropdown');
  const listboxFields = formAnnotations.filter((a) => a.type === 'form-listbox');
  const buttonFields = formAnnotations.filter((a) => a.type === 'form-button');
  const signatureFields = formAnnotations.filter(
    (a) => a.type === 'form-signature' && !a.formField?.isSigned
  );
  const totalFormFields =
    textFields.length +
    checkboxFields.length +
    radioFields.length +
    dropdownFields.length +
    listboxFields.length +
    buttonFields.length +
    signatureFields.length;
  if (totalFormFields === 0) {
    reconcileUntouchedWidgetsIntoAcroForm(pdfDoc);
    log('No form field annotations to write to AcroForm');
    return;
  }

  const newWidgetRefByAnnotId = new Map<string, PDFRef>();
  const newWidgetRefSet = new Set<PDFRef>();
  const recordLatestPageWidgetRef = (page: PDFPage, annotId: string) => {
    const annotsArr = page.node.Annots();
    if (annotsArr instanceof PDFArray && annotsArr.size() > 0) {
      const lastRef = annotsArr.get(annotsArr.size() - 1);
      if (lastRef instanceof PDFRef) {
        newWidgetRefByAnnotId.set(annotId, lastRef);
        newWidgetRefSet.add(lastRef);
      }
    }
  };

  log(`Embedding standard fonts for ${totalFormFields} AcroForm field widget(s)`);
  const helvetica = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const helveticaBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const helveticaOblique = await pdfDoc.embedFont(StandardFonts.HelveticaOblique);
  const helveticaBoldOblique = await pdfDoc.embedFont(StandardFonts.HelveticaBoldOblique);
  const times = await pdfDoc.embedFont(StandardFonts.TimesRoman);
  const timesBold = await pdfDoc.embedFont(StandardFonts.TimesRomanBold);
  const timesItalic = await pdfDoc.embedFont(StandardFonts.TimesRomanItalic);
  const timesBoldItalic = await pdfDoc.embedFont(StandardFonts.TimesRomanBoldItalic);
  const courier = await pdfDoc.embedFont(StandardFonts.Courier);
  const courierBold = await pdfDoc.embedFont(StandardFonts.CourierBold);
  const courierOblique = await pdfDoc.embedFont(StandardFonts.CourierOblique);
  const courierBoldOblique = await pdfDoc.embedFont(StandardFonts.CourierBoldOblique);
  const zapfDingbats =
    checkboxFields.length > 0 || radioFields.length > 0
      ? await pdfDoc.embedFont(StandardFonts.ZapfDingbats)
      : null;

  const pickPdfFont = (family?: string, weight?: string, style?: string): PDFFont => {
    const f = (family || '').toLowerCase();
    const isBold = weight === 'bold';
    const isItalic = style === 'italic';
    if (f.includes('times') || f.includes('georgia') || f.includes('serif')) {
      if (isBold && isItalic) return timesBoldItalic;
      if (isBold) return timesBold;
      if (isItalic) return timesItalic;
      return times;
    }
    if (f.includes('courier') || f.includes('mono') || f.includes('consolas')) {
      if (isBold && isItalic) return courierBoldOblique;
      if (isBold) return courierBold;
      if (isItalic) return courierOblique;
      return courier;
    }
    if (isBold && isItalic) return helveticaBoldOblique;
    if (isBold) return helveticaBold;
    if (isItalic) return helveticaOblique;
    return helvetica;
  };

  // Collect all explicit field names to avoid fallback collisions
  const usedNames = new Set<string>();
  for (const annot of formAnnotations) {
    const trimmed = (annot.fieldName || '').trim();
    if (trimmed) usedNames.add(trimmed);
  }
  let fallbackCounter = 1;
  const nextFallbackFieldName = (): string => {
    while (usedNames.has(`Field_${fallbackCounter}`)) {
      fallbackCounter++;
    }
    const generated = `Field_${fallbackCounter}`;
    usedNames.add(generated);
    fallbackCounter++;
    return generated;
  };

  const applyWidgetFlagsAndBorderStyle = (
    widgetDict: PDFDict,
    annot: PdfAnnotation,
    hasExplicitBorder: boolean,
    hasExplicitFill: boolean
  ) => {
    const mergedF = mergeAnnotFlags(annot.formField?.originalAnnotFlags, annot.formField);
    widgetDict.set(PDFName.of('F'), PDFNumber.of(mergedF));

    const resolvedBw = annot.formField?.borderWidth ?? annot.style.strokeWidth ?? 0;
    const effectiveBorderWidth = hasExplicitBorder ? Math.max(0.5, resolvedBw || 1) : 0;
    const rawStyle: FormBorderStyle =
      annot.formField?.borderStyle ??
      annot.style.formBorderStyle ??
      (annot.style.lineStyle === 'dashed' ? 'dashed' : 'solid');
    const styleCode =
      rawStyle === 'dashed'
        ? 'D'
        : rawStyle === 'beveled'
          ? 'B'
          : rawStyle === 'inset'
            ? 'I'
            : rawStyle === 'underline'
              ? 'U'
              : 'S';
    const bsDict = pdfDoc.context.obj({
      W: PDFNumber.of(effectiveBorderWidth),
      S: PDFName.of(styleCode),
      ...(styleCode === 'D' && effectiveBorderWidth > 0
        ? { D: pdfDoc.context.obj([3]) }
        : {}),
    });
    widgetDict.set(PDFName.of('BS'), bsDict);

    const mkObj = pdfDoc.context.lookup(widgetDict.get(PDFName.of('MK')));
    if (mkObj instanceof PDFDict) {
      if (!hasExplicitBorder) {
        mkObj.delete(PDFName.of('BC'));
      }
      if (!hasExplicitFill) {
        mkObj.delete(PDFName.of('BG'));
      }
    }
  };

  type PdfLibWidget = ReturnType<PDFCheckBox['acroField']['getWidgets']>[number];

  const withUnderlineAppearanceSuppression = <T>(
    widget: PdfLibWidget,
    produce: () => T
  ): { result: T; underlineOps: PDFOperator[] | null } => {
    const bsObj = pdfDoc.context.lookup(widget.dict.get(PDFName.of('BS')));
    const bsDict = bsObj instanceof PDFDict ? bsObj : null;
    const isUnderline =
      bsDict !== null && bsDict.get(PDFName.of('S')) === PDFName.of('U');
    const bs = widget.getBorderStyle();
    const bw = bs?.getWidth() ?? 0;
    const ap = widget.getAppearanceCharacteristics();
    const bcColor = componentsToColor(ap?.getBorderColor());
    if (!isUnderline || !bsDict || bw <= 0 || !bcColor) {
      return { result: produce(), underlineOps: null };
    }

    const origW = bsDict.get(PDFName.of('W'));
    const mkObj = pdfDoc.context.lookup(widget.dict.get(PDFName.of('MK')));
    const mkDict = mkObj instanceof PDFDict ? mkObj : null;
    const origBC = mkDict ? mkDict.get(PDFName.of('BC')) : undefined;

    bsDict.set(PDFName.of('W'), PDFNumber.of(0));
    if (mkDict) {
      mkDict.delete(PDFName.of('BC'));
    }

    let result: T;
    try {
      result = produce();
    } finally {
      if (origW !== undefined) {
        bsDict.set(PDFName.of('W'), origW);
      } else {
        bsDict.set(PDFName.of('W'), PDFNumber.of(bw));
      }
      if (mkDict && origBC !== undefined) {
        mkDict.set(PDFName.of('BC'), origBC);
      }
    }

    const rect = widget.getRectangle();
    const rotation = reduceRotation(ap?.getRotation());
    const { width: adjW } = adjustDimsForRotation(rect, rotation);
    const underlineOps = drawLine({
      start: { x: 0, y: bw / 2 },
      end: { x: adjW, y: bw / 2 },
      thickness: bw,
      color: bcColor,
    });
    return { result, underlineOps };
  };

  const appendUnderlineToOpsAppearance = (
    appearance:
      | PDFOperator[]
      | { normal: PDFOperator[]; rollover?: PDFOperator[]; down?: PDFOperator[] },
    underlineOps: PDFOperator[] | null
  ) => {
    if (!underlineOps) return appearance;
    if (Array.isArray(appearance)) return [...appearance, ...underlineOps];
    return {
      ...appearance,
      normal: [...appearance.normal, ...underlineOps],
      ...(appearance.rollover
        ? { rollover: [...appearance.rollover, ...underlineOps] }
        : {}),
      ...(appearance.down ? { down: [...appearance.down, ...underlineOps] } : {}),
    };
  };

  const fieldByName = new Map<
    string,
    {
      textField: PDFTextField;
      daString: string;
      font: PDFFont;
      primaryConfig?: FormFieldConfig;
      primaryRawText: string;
      sanitizedRawText: string;
    }
  >();

  for (const rawAnnot of textFields) {
    const pageIndex = rawAnnot.pageNumber - 1;
    if (pageIndex < 0 || pageIndex >= pages.length) continue;
    const page = pages[pageIndex];

    const pageRot = normalizeDeg(page.getRotation().angle);
    const rawCwRot = normalizeAngleDeg(rawAnnot.rotation || 0);
    const relCw = normalizeAngleDeg(rawCwRot - pageRot);
    const ccwDeg = normalizeAngleDeg(-relCw);

    const annot =
      pageRot !== 0
        ? rotateAnnotationsForPages([rawAnnot], [rawAnnot.pageNumber], -pageRot)[0]
        : rawAnnot;

    const { width: pw, height: ph } = page.getSize();
    const x = annot.x * pw;
    const w = Math.max(4, annot.width * pw);
    const h = Math.max(4, annot.height * ph);
    const topY = ph - annot.y * ph;
    const bottomY = topY - h;
    const y = bottomY;

    const rawName = (annot.fieldName || '').trim();
    const resolvedName = rawName || nextFallbackFieldName();

    const activePdfFont = pickPdfFont(
      annot.style.fontFamily,
      annot.style.fontWeight,
      annot.style.fontStyle
    );
    const textColorRgb = hexToRgb(annot.style.textColor || '#000000');

    const isAutoFontSize =
      Boolean(annot.formField?.shrinkToFit) || annot.style.fontSize === 0;
    const daFontSize = isAutoFontSize
      ? 0
      : Math.max(4, Math.min(144, Number(annot.style.fontSize ?? 12)));
    const fmtNum = (n: number) => Number(n.toFixed(4)).toString();
    const daString = `${fmtNum(textColorRgb.red)} ${fmtNum(textColorRgb.green)} ${fmtNum(textColorRgb.blue)} rg /${activePdfFont.name} ${fmtNum(daFontSize)} Tf`;

    let entry = fieldByName.get(resolvedName);
    const isFirstWidgetForField = !entry;
    if (!entry) {
      let textField: PDFTextField;
      try {
        textField = form.createTextField(resolvedName);
      } catch {
        const safeName = resolvedName.replace(/\./g, '_');
        const uniqueSafeName = usedNames.has(safeName) ? nextFallbackFieldName() : safeName;
        usedNames.add(uniqueSafeName);
        textField = form.createTextField(uniqueSafeName);
      }
      entry = {
        textField,
        daString,
        font: activePdfFont,
        primaryConfig: annot.formField,
        primaryRawText: '',
        sanitizedRawText: '',
      };
      fieldByName.set(resolvedName, entry);
    }

    const { textField } = entry;

    if (isFirstWidgetForField) {
      const multiline = Boolean(annot.formField?.multiline);
      const password = Boolean(annot.formField?.password);
      const readOnly = Boolean(annot.formField?.readOnly);
      const required = Boolean(annot.formField?.required);
      const scrollLongText = annot.formField?.scrollLongText !== false;
      const maxLen =
        typeof annot.formField?.maxLength === 'number' && annot.formField.maxLength > 0
          ? Math.floor(annot.formField.maxLength)
          : 0;
      const comb =
        Boolean(annot.formField?.comb) && !multiline && !password && maxLen > 0;

      if (multiline) textField.enableMultiline();
      else textField.disableMultiline();

      if (password) textField.enablePassword();
      else textField.disablePassword();

      if (readOnly) textField.enableReadOnly();
      else textField.disableReadOnly();

      if (required) textField.enableRequired();
      else textField.disableRequired();

      if (!scrollLongText) textField.disableScrolling();
      else textField.enableScrolling();

      if (maxLen > 0) {
        textField.setMaxLength(maxLen);
      }

      if (comb) textField.enableCombing();
      else textField.disableCombing();

      const align =
        annot.style.textAlign === 'center' || annot.style.textAlign === 'right'
          ? annot.style.textAlign
          : 'left';
      textField.setAlignment(
        align === 'center'
          ? TextAlignment.Center
          : align === 'right'
          ? TextAlignment.Right
          : TextAlignment.Left
      );

      let rawVal = annot.text ?? (annot.runs ? runsToPlainText(annot.runs) : '');
      if (!multiline) {
        rawVal = rawVal.replace(/\r?\n/g, ' ');
      }
      let sanitizedVal = sanitizePdfWinAnsiText(rawVal, activePdfFont, false);
      if (maxLen > 0 && sanitizedVal.length > maxLen) {
        sanitizedVal = sanitizedVal.slice(0, maxLen);
      }
      entry.primaryRawText = rawVal;
      entry.sanitizedRawText = sanitizedVal;
      if (sanitizedVal.length > 0) {
        try {
          textField.setText(sanitizedVal);
        } catch {
          textField.acroField.dict.set(PDFName.of('V'), PDFHexString.fromText(sanitizedVal));
        }
      } else {
        textField.acroField.dict.delete(PDFName.of('V'));
      }

      const rawDv = annot.formField?.defaultValue ?? '';
      if (rawDv.length > 0) {
        const sanitizedDv = sanitizePdfWinAnsiText(
          multiline ? rawDv : rawDv.replace(/\r?\n/g, ' '),
          activePdfFont,
          false
        );
        textField.acroField.dict.set(
          PDFName.of('DV'),
          PDFHexString.fromText(maxLen > 0 ? sanitizedDv.slice(0, maxLen) : sanitizedDv)
        );
      } else {
        textField.acroField.dict.delete(PDFName.of('DV'));
      }

      const rawTooltip = (annot.formField?.tooltip || '').trim();
      if (rawTooltip.length > 0) {
        textField.acroField.dict.set(PDFName.of('TU'), PDFHexString.fromText(rawTooltip));
      } else {
        textField.acroField.dict.delete(PDFName.of('TU'));
      }

      const rawMappingName = (annot.formField?.mappingName || '').trim();
      if (rawMappingName.length > 0) {
        textField.acroField.dict.set(PDFName.of('TM'), PDFHexString.fromText(rawMappingName));
      } else {
        textField.acroField.dict.delete(PDFName.of('TM'));
      }

      const isRichTextField = Boolean(annot.formField?.richText);
      const resolvedDs =
        annot.formField?.defaultStyle && annot.formField.defaultStyle.trim().length > 0
          ? annot.formField.defaultStyle
          : isRichTextField
          ? buildPdfDefaultStyleString(annot.style)
          : '';
      if (resolvedDs.length > 0) {
        textField.acroField.dict.set(PDFName.of('DS'), PDFHexString.fromText(resolvedDs));
      } else {
        textField.acroField.dict.delete(PDFName.of('DS'));
      }

      if (isRichTextField) {
        if (
          annot.formField?.richTextValue &&
          annot.formField.richTextValue.length > 0 &&
          !annot.formField.richTextDirty
        ) {
          textField.acroField.dict.set(
            PDFName.of('RV'),
            PDFHexString.fromText(annot.formField.richTextValue)
          );
        } else if (sanitizedVal.length > 0) {
          let runsForRv: RichTextRun[];
          if (Array.isArray(annot.runs) && annot.runs.length > 0) {
            const preparedRuns: RichTextRun[] = [];
            let rem = maxLen > 0 ? maxLen : Number.POSITIVE_INFINITY;
            for (const run of annot.runs) {
              if (rem <= 0) break;
              let txt = run.text || '';
              if (!multiline) {
                txt = txt.replace(/\r?\n/g, ' ');
              }
              if (txt.length === 0) continue;
              if (txt.length > rem) {
                txt = txt.slice(0, rem);
              }
              rem -= txt.length;
              preparedRuns.push({ ...run, text: txt });
            }
            runsForRv = preparedRuns.length > 0 ? preparedRuns : [{ text: sanitizedVal }];
          } else {
            runsForRv = [{ text: sanitizedVal }];
          }
          const rvXhtml = serializeRunsToPdfRichTextXhtml(runsForRv, annot.style, align);
          textField.acroField.dict.set(PDFName.of('RV'), PDFHexString.fromText(rvXhtml));
        } else {
          textField.acroField.dict.delete(PDFName.of('RV'));
        }
      } else if (
        annot.formField?.richTextValue &&
        annot.formField.richTextValue.length > 0 &&
        !annot.formField.richTextDirty
      ) {
        textField.acroField.dict.set(
          PDFName.of('RV'),
          PDFHexString.fromText(annot.formField.richTextValue)
        );
      } else {
        textField.acroField.dict.delete(PDFName.of('RV'));
      }
    }

    const resolvedBorderW = annot.formField?.borderWidth ?? annot.style.strokeWidth ?? 0;
    const hasExplicitBorder =
      Boolean(annot.style.strokeColor) &&
      annot.style.strokeColor !== 'transparent' &&
      resolvedBorderW > 0 &&
      (annot.style.borderOpacity ?? 1) > 0;
    const hasExplicitFill =
      Boolean(annot.style.fillColor) &&
      annot.style.fillColor !== 'transparent' &&
      (annot.style.fillOpacity ?? 0) > 0;

    textField.addToPage(page, {
      x,
      y,
      width: w,
      height: h,
      textColor: textColorRgb,
      backgroundColor: hasExplicitFill ? hexToRgb(annot.style.fillColor) : undefined,
      borderColor: hasExplicitBorder ? hexToRgb(annot.style.strokeColor) : undefined,
      borderWidth: hasExplicitBorder ? Math.max(0.5, resolvedBorderW || 1) : 0,
      rotate: degrees(ccwDeg),
      font: activePdfFont,
    });
    recordLatestPageWidgetRef(page, rawAnnot.id);

    // Write /F visibility/print flags, /BS border width/style, and strip /BC /BG when transparent
    const widgets = textField.acroField.getWidgets();
    const latestWidget = widgets[widgets.length - 1];
    if (latestWidget) {
      applyWidgetFlagsAndBorderStyle(latestWidget.dict, annot, hasExplicitBorder, hasExplicitFill);
    }
  }

  const markStyleToCaChar = (
    style: FormCheckMarkStyle | undefined,
    isRadio: boolean
  ): string => {
    const resolved = style || (isRadio ? 'circle' : 'check');
    if (resolved === 'cross') return '8';
    if (resolved === 'circle') return 'l';
    if (resolved === 'square') return 'n';
    if (resolved === 'diamond') return 'u';
    if (resolved === 'star') return 'H';
    return '4';
  };

  // --- Checkboxes (PDFCheckBox) ---
  const checkBoxByName = new Map<
    string,
    {
      checkBox: PDFCheckBox;
      widgetsMeta: Array<{
        annot: PdfAnnotation;
        hasExplicitBorder: boolean;
        hasExplicitFill: boolean;
        exportVal: string;
      }>;
    }
  >();

  for (const rawAnnot of checkboxFields) {
    const pageIndex = rawAnnot.pageNumber - 1;
    if (pageIndex < 0 || pageIndex >= pages.length) continue;
    const page = pages[pageIndex];

    const pageRot = normalizeDeg(page.getRotation().angle);
    const rawCwRot = normalizeAngleDeg(rawAnnot.rotation || 0);
    const relCw = normalizeAngleDeg(rawCwRot - pageRot);
    const ccwDeg = normalizeAngleDeg(-relCw);

    const annot =
      pageRot !== 0
        ? rotateAnnotationsForPages([rawAnnot], [rawAnnot.pageNumber], -pageRot)[0]
        : rawAnnot;

    const { width: pw, height: ph } = page.getSize();
    const x = annot.x * pw;
    const w = Math.max(4, annot.width * pw);
    const h = Math.max(4, annot.height * ph);
    const topY = ph - annot.y * ph;
    const bottomY = topY - h;
    const y = bottomY;

    const rawName = (annot.fieldName || '').trim();
    const resolvedName = rawName || nextFallbackFieldName();
    const exportVal = (annot.formField?.exportValue || '').trim() || 'Yes';

    let cbEntry = checkBoxByName.get(resolvedName);
    const isFirstCbWidget = !cbEntry;
    if (!cbEntry) {
      let checkBox: PDFCheckBox;
      try {
        checkBox = form.createCheckBox(resolvedName);
      } catch {
        const safeName = resolvedName.replace(/\./g, '_');
        const uniqueSafeName = usedNames.has(safeName) ? nextFallbackFieldName() : safeName;
        usedNames.add(uniqueSafeName);
        checkBox = form.createCheckBox(uniqueSafeName);
      }
      cbEntry = { checkBox, widgetsMeta: [] };
      checkBoxByName.set(resolvedName, cbEntry);
    }

    const { checkBox } = cbEntry;

    if (isFirstCbWidget) {
      if (annot.formField?.readOnly) checkBox.enableReadOnly();
      else checkBox.disableReadOnly();

      if (annot.formField?.required) checkBox.enableRequired();
      else checkBox.disableRequired();

      const rawTooltip = (annot.formField?.tooltip || '').trim();
      if (rawTooltip.length > 0) {
        checkBox.acroField.dict.set(PDFName.of('TU'), PDFHexString.fromText(rawTooltip));
      } else {
        checkBox.acroField.dict.delete(PDFName.of('TU'));
      }

      const rawMappingName = (annot.formField?.mappingName || '').trim();
      if (rawMappingName.length > 0) {
        checkBox.acroField.dict.set(PDFName.of('TM'), PDFHexString.fromText(rawMappingName));
      } else {
        checkBox.acroField.dict.delete(PDFName.of('TM'));
      }
    }

    const resolvedBorderW = annot.formField?.borderWidth ?? annot.style.strokeWidth ?? 0;
    const hasExplicitBorder =
      Boolean(annot.style.strokeColor) &&
      annot.style.strokeColor !== 'transparent' &&
      resolvedBorderW > 0 &&
      (annot.style.borderOpacity ?? 1) > 0;
    const hasExplicitFill =
      Boolean(annot.style.fillColor) &&
      annot.style.fillColor !== 'transparent' &&
      (annot.style.fillOpacity ?? 0) > 0;
    const textColorRgb = hexToRgb(annot.style.textColor || '#0F172A');

    checkBox.addToPage(page, {
      x,
      y,
      width: w,
      height: h,
      textColor: textColorRgb,
      backgroundColor: hasExplicitFill ? hexToRgb(annot.style.fillColor) : undefined,
      borderColor: hasExplicitBorder ? hexToRgb(annot.style.strokeColor) : undefined,
      borderWidth: hasExplicitBorder ? Math.max(0.5, resolvedBorderW || 1) : 0,
      rotate: degrees(ccwDeg),
    });
    recordLatestPageWidgetRef(page, rawAnnot.id);

    if (annot.formField?.checked) {
      checkBox.check();
    }

    cbEntry.widgetsMeta.push({
      annot,
      hasExplicitBorder,
      hasExplicitFill,
      exportVal,
    });
  }

  // --- Radio Buttons (PDFRadioGroup) ---
  const radioGroupByName = new Map<
    string,
    {
      radioGroup: PDFRadioGroup;
      usedOptions: Set<string>;
      selectedOption?: string;
      defaultOption?: string;
      widgetsMeta: Array<{
        annot: PdfAnnotation;
        hasExplicitBorder: boolean;
        hasExplicitFill: boolean;
        optionName: string;
      }>;
    }
  >();

  for (const rawAnnot of radioFields) {
    const pageIndex = rawAnnot.pageNumber - 1;
    if (pageIndex < 0 || pageIndex >= pages.length) continue;
    const page = pages[pageIndex];

    const pageRot = normalizeDeg(page.getRotation().angle);
    const rawCwRot = normalizeAngleDeg(rawAnnot.rotation || 0);
    const relCw = normalizeAngleDeg(rawCwRot - pageRot);
    const ccwDeg = normalizeAngleDeg(-relCw);

    const annot =
      pageRot !== 0
        ? rotateAnnotationsForPages([rawAnnot], [rawAnnot.pageNumber], -pageRot)[0]
        : rawAnnot;

    const { width: pw, height: ph } = page.getSize();
    const x = annot.x * pw;
    const w = Math.max(4, annot.width * pw);
    const h = Math.max(4, annot.height * ph);
    const topY = ph - annot.y * ph;
    const bottomY = topY - h;
    const y = bottomY;

    const rawName = (annot.fieldName || '').trim();
    const resolvedName = rawName || 'RadioGroup_1';

    let rgEntry = radioGroupByName.get(resolvedName);
    const isFirstRgWidget = !rgEntry;
    if (!rgEntry) {
      let radioGroup: PDFRadioGroup;
      try {
        radioGroup = form.createRadioGroup(resolvedName);
      } catch {
        const safeName = resolvedName.replace(/\./g, '_');
        const uniqueSafeName = usedNames.has(safeName) ? nextFallbackFieldName() : safeName;
        usedNames.add(uniqueSafeName);
        radioGroup = form.createRadioGroup(uniqueSafeName);
      }
      rgEntry = {
        radioGroup,
        usedOptions: new Set<string>(),
        widgetsMeta: [],
      };
      radioGroupByName.set(resolvedName, rgEntry);
    }

    const { radioGroup } = rgEntry;

    if (isFirstRgWidget) {
      if (annot.formField?.readOnly) radioGroup.enableReadOnly();
      else radioGroup.disableReadOnly();

      if (annot.formField?.required) radioGroup.enableRequired();
      else radioGroup.disableRequired();

      const rawTooltip = (annot.formField?.tooltip || '').trim();
      if (rawTooltip.length > 0) {
        radioGroup.acroField.dict.set(PDFName.of('TU'), PDFHexString.fromText(rawTooltip));
      } else {
        radioGroup.acroField.dict.delete(PDFName.of('TU'));
      }

      const rawMappingName = (annot.formField?.mappingName || '').trim();
      if (rawMappingName.length > 0) {
        radioGroup.acroField.dict.set(PDFName.of('TM'), PDFHexString.fromText(rawMappingName));
      } else {
        radioGroup.acroField.dict.delete(PDFName.of('TM'));
      }
    }

    let baseOptName = (annot.formField?.exportValue || '').trim();
    if (!baseOptName || baseOptName === 'Off') {
      baseOptName = `Option_${rgEntry.widgetsMeta.length + 1}`;
    }
    const radiosInUnison = Boolean(
      rgEntry.widgetsMeta[0]?.annot.formField?.radiosInUnison ?? annot.formField?.radiosInUnison
    );
    let optionName = baseOptName;
    if (!radiosInUnison) {
      let optSuffix = 2;
      while (rgEntry.usedOptions.has(optionName)) {
        optionName = `${baseOptName}_${optSuffix}`;
        optSuffix++;
      }
    }
    rgEntry.usedOptions.add(optionName);

    const resolvedBorderW = annot.formField?.borderWidth ?? annot.style.strokeWidth ?? 0;
    const hasExplicitBorder =
      Boolean(annot.style.strokeColor) &&
      annot.style.strokeColor !== 'transparent' &&
      resolvedBorderW > 0 &&
      (annot.style.borderOpacity ?? 1) > 0;
    const hasExplicitFill =
      Boolean(annot.style.fillColor) &&
      annot.style.fillColor !== 'transparent' &&
      (annot.style.fillOpacity ?? 0) > 0;
    const textColorRgb = hexToRgb(annot.style.textColor || '#0F172A');

    radioGroup.addOptionToPage(optionName, page, {
      x,
      y,
      width: w,
      height: h,
      textColor: textColorRgb,
      backgroundColor: hasExplicitFill ? hexToRgb(annot.style.fillColor) : undefined,
      borderColor: hasExplicitBorder ? hexToRgb(annot.style.strokeColor) : undefined,
      borderWidth: hasExplicitBorder ? Math.max(0.5, resolvedBorderW || 1) : 0,
      rotate: degrees(ccwDeg),
    });
    recordLatestPageWidgetRef(page, rawAnnot.id);

    if (annot.formField?.checked) {
      rgEntry.selectedOption = optionName;
    }
    if (annot.formField?.defaultChecked) {
      rgEntry.defaultOption = optionName;
    }

    rgEntry.widgetsMeta.push({
      annot,
      hasExplicitBorder,
      hasExplicitFill,
      optionName,
    });
  }

  for (const rgEntry of radioGroupByName.values()) {
    if (rgEntry.selectedOption) {
      try {
        rgEntry.radioGroup.select(rgEntry.selectedOption);
      } catch {
        // Fallback applied below
      }
    }
  }

  // Pre-apply /BS on checkboxes so /AP appearance generation honors /BS /S /U (underline)
  for (const { checkBox, widgetsMeta } of checkBoxByName.values()) {
    const widgets = checkBox.acroField.getWidgets();
    const primaryMeta = widgetsMeta[0];
    for (let idx = 0; idx < widgets.length; idx++) {
      const wWidget = widgets[idx];
      const meta = widgetsMeta[idx] || primaryMeta;
      if (!wWidget || !meta) continue;
      applyWidgetFlagsAndBorderStyle(
        wWidget.dict,
        meta.annot,
        meta.hasExplicitBorder,
        meta.hasExplicitFill
      );
    }
  }

  // Generate appearances strictly for managed checkboxes and radio groups BEFORE post-processing
  // custom exportValue, /MK /CA markStyle, transparent /BC /BG, and /BS borders — never touch
  // unmanaged fields remaining in form.getFields() (such as /FT /Sig or /AP-only buttons).
  for (const [fName, { checkBox }] of checkBoxByName.entries()) {
    try {
      checkBox.updateAppearances((cb, widget) => {
        const { result, underlineOps } = withUnderlineAppearanceSuppression(widget, () =>
          defaultCheckBoxAppearanceProvider(cb, widget)
        );
        if (!underlineOps) return result;
        if ('normal' in result) {
          return {
            ...result,
            normal: {
              on: [...result.normal.on, ...underlineOps],
              off: [...result.normal.off, ...underlineOps],
            },
            ...(result.rollover
              ? {
                  rollover: {
                    on: [...result.rollover.on, ...underlineOps],
                    off: [...result.rollover.off, ...underlineOps],
                  },
                }
              : {}),
            ...(result.down
              ? {
                  down: {
                    on: [...result.down.on, ...underlineOps],
                    off: [...result.down.off, ...underlineOps],
                  },
                }
              : {}),
          };
        }
        return {
          on: [...result.on, ...underlineOps],
          off: [...result.off, ...underlineOps],
        };
      });
    } catch (err) {
      log(`Warning: checkbox appearance fallback for "${fName}" (${String(err)})`);
    }
  }
  for (const [fName, { radioGroup }] of radioGroupByName.entries()) {
    try {
      radioGroup.defaultUpdateAppearances();
    } catch (err) {
      log(`Warning: radio group appearance fallback for "${fName}" (${String(err)})`);
    }
  }

  const buildZapfDingbatsDa = (hexColor?: string): string => {
    const col = hexToRgb(hexColor || '#0F172A');
    const fmt = (n: number) => Number(n.toFixed(4)).toString();
    return `${fmt(col.red)} ${fmt(col.green)} ${fmt(col.blue)} rg /ZaDb 0 Tf`;
  };

  // Post-process checkbox and radio widgets to apply custom exportValue, /DV, /DA (/ZaDb 0 Tf), /MK /CA markStyle, and strip default /BC /BG when transparent
  for (const { checkBox, widgetsMeta } of checkBoxByName.values()) {
    const widgets = checkBox.acroField.getWidgets();
    const primaryMeta = widgetsMeta[0];
    const anyChecked = widgetsMeta.some((m) => Boolean(m.annot.formField?.checked));
    const anyDefaultChecked = widgetsMeta.some((m) => Boolean(m.annot.formField?.defaultChecked));
    const primaryExportVal = primaryMeta?.exportVal || 'Yes';

    for (let idx = 0; idx < widgets.length; idx++) {
      const wWidget = widgets[idx];
      const meta = widgetsMeta[idx] || primaryMeta;
      if (!wWidget || !meta) continue;

      const expVal = meta.exportVal || 'Yes';
      if (expVal !== 'Yes') {
        const apObj = pdfDoc.context.lookup(wWidget.dict.get(PDFName.of('AP')));
        if (apObj instanceof PDFDict) {
          const nObj = pdfDoc.context.lookup(apObj.get(PDFName.of('N')));
          if (nObj instanceof PDFDict) {
            const yesStream = nObj.get(PDFName.of('Yes'));
            if (yesStream) {
              nObj.set(PDFName.of(expVal), yesStream);
              nObj.delete(PDFName.of('Yes'));
            }
          }
        }
      }

      const isWidgetChecked = Boolean(meta.annot.formField?.checked) || anyChecked;
      wWidget.dict.set(PDFName.of('AS'), PDFName.of(isWidgetChecked ? expVal : 'Off'));
      wWidget.dict.set(PDFName.of('DA'), PDFString.of(buildZapfDingbatsDa(meta.annot.style.textColor)));

      const rawMk = pdfDoc.context.lookup(wWidget.dict.get(PDFName.of('MK')));
      let mkDict: PDFDict;
      if (rawMk instanceof PDFDict) {
        mkDict = rawMk;
      } else {
        mkDict = pdfDoc.context.obj({});
        wWidget.dict.set(PDFName.of('MK'), mkDict);
      }
      mkDict.set(
        PDFName.of('CA'),
        PDFString.of(markStyleToCaChar(meta.annot.formField?.markStyle, false))
      );
      applyWidgetFlagsAndBorderStyle(
        wWidget.dict,
        meta.annot,
        meta.hasExplicitBorder,
        meta.hasExplicitFill
      );
    }

    checkBox.acroField.dict.set(
      PDFName.of('DA'),
      PDFString.of(buildZapfDingbatsDa(primaryMeta?.annot.style.textColor))
    );
    checkBox.acroField.dict.set(
      PDFName.of('V'),
      PDFName.of(anyChecked ? primaryExportVal : 'Off')
    );
    if (anyDefaultChecked) {
      checkBox.acroField.dict.set(PDFName.of('DV'), PDFName.of(primaryExportVal));
    } else {
      checkBox.acroField.dict.delete(PDFName.of('DV'));
    }
  }

  for (const { radioGroup, selectedOption, defaultOption, widgetsMeta } of radioGroupByName.values()) {
    const widgets = radioGroup.acroField.getWidgets();
    for (let idx = 0; idx < widgets.length; idx++) {
      const wWidget = widgets[idx];
      const meta = widgetsMeta[idx];
      if (!wWidget || !meta) continue;

      wWidget.dict.set(PDFName.of('DA'), PDFString.of(buildZapfDingbatsDa(meta.annot.style.textColor)));

      const rawMk = pdfDoc.context.lookup(wWidget.dict.get(PDFName.of('MK')));
      let mkDict: PDFDict;
      if (rawMk instanceof PDFDict) {
        mkDict = rawMk;
      } else {
        mkDict = pdfDoc.context.obj({});
        wWidget.dict.set(PDFName.of('MK'), mkDict);
      }
      mkDict.set(
        PDFName.of('CA'),
        PDFString.of(markStyleToCaChar(meta.annot.formField?.markStyle, true))
      );
      applyWidgetFlagsAndBorderStyle(
        wWidget.dict,
        meta.annot,
        meta.hasExplicitBorder,
        meta.hasExplicitFill
      );
    }

    radioGroup.acroField.dict.set(
      PDFName.of('DA'),
      PDFString.of(buildZapfDingbatsDa(widgetsMeta[0]?.annot.style.textColor))
    );
    if (selectedOption) {
      radioGroup.acroField.dict.set(PDFName.of('V'), PDFName.of(selectedOption));
    } else {
      radioGroup.acroField.dict.set(PDFName.of('V'), PDFName.of('Off'));
    }
    if (defaultOption) {
      radioGroup.acroField.dict.set(PDFName.of('DV'), PDFName.of(defaultOption));
    } else {
      radioGroup.acroField.dict.delete(PDFName.of('DV'));
    }
  }

  // --- Dropdowns (PDFDropdown) & List Boxes (PDFOptionList) ---
  const choiceFields = [...dropdownFields, ...listboxFields];
  const choiceByName = new Map<
    string,
    {
      field: PDFDropdown | PDFOptionList;
      fieldType: AnnotationType;
      daString: string;
      font: PDFFont;
      primaryConfig?: FormFieldConfig;
    }
  >();

  for (const rawAnnot of choiceFields) {
    const isDropdown = rawAnnot.type === 'form-dropdown';
    const pageIndex = rawAnnot.pageNumber - 1;
    if (pageIndex < 0 || pageIndex >= pages.length) continue;
    const page = pages[pageIndex];

    const pageRot = normalizeDeg(page.getRotation().angle);
    const rawCwRot = normalizeAngleDeg(rawAnnot.rotation || 0);
    const relCw = normalizeAngleDeg(rawCwRot - pageRot);
    const ccwDeg = normalizeAngleDeg(-relCw);

    const annot =
      pageRot !== 0
        ? rotateAnnotationsForPages([rawAnnot], [rawAnnot.pageNumber], -pageRot)[0]
        : rawAnnot;

    const { width: pw, height: ph } = page.getSize();
    const x = annot.x * pw;
    const w = Math.max(4, annot.width * pw);
    const h = Math.max(4, annot.height * ph);
    const topY = ph - annot.y * ph;
    const bottomY = topY - h;
    const y = bottomY;

    const rawName = (annot.fieldName || '').trim();
    const resolvedName = rawName || nextFallbackFieldName();

    const activePdfFont = pickPdfFont(
      annot.style.fontFamily,
      annot.style.fontWeight,
      annot.style.fontStyle
    );
    const textColorRgb = hexToRgb(annot.style.textColor || '#000000');

    const isAutoFontSize =
      Boolean(annot.formField?.shrinkToFit) || annot.style.fontSize === 0;
    const daFontSize = isAutoFontSize
      ? 0
      : Math.max(4, Math.min(144, Number(annot.style.fontSize ?? 11)));
    const fmtNum = (n: number) => Number(n.toFixed(4)).toString();
    const daString = `${fmtNum(textColorRgb.red)} ${fmtNum(textColorRgb.green)} ${fmtNum(textColorRgb.blue)} rg /${activePdfFont.name} ${fmtNum(daFontSize)} Tf`;

    const mapKey = `${isDropdown ? 'dd' : 'lb'}:${resolvedName}`;
    let entry = choiceByName.get(mapKey);
    const isFirstWidgetForField = !entry;
    if (!entry) {
      let field: PDFDropdown | PDFOptionList;
      try {
        field = isDropdown
          ? form.createDropdown(resolvedName)
          : form.createOptionList(resolvedName);
      } catch {
        const safeName = resolvedName.replace(/\./g, '_');
        const uniqueSafeName = usedNames.has(safeName) ? nextFallbackFieldName() : safeName;
        usedNames.add(uniqueSafeName);
        field = isDropdown
          ? form.createDropdown(uniqueSafeName)
          : form.createOptionList(uniqueSafeName);
      }
      entry = {
        field,
        fieldType: isDropdown ? 'form-dropdown' : 'form-listbox',
        daString,
        font: activePdfFont,
        primaryConfig: annot.formField,
      };
      choiceByName.set(mapKey, entry);
    }

    const { field } = entry;

    if (isFirstWidgetForField) {
      const readOnly = Boolean(annot.formField?.readOnly);
      const required = Boolean(annot.formField?.required);
      const allowCustomText = isDropdown && Boolean(annot.formField?.allowCustomText);
      const multiSelect = !isDropdown && Boolean(annot.formField?.multiSelect);

      if (readOnly) field.enableReadOnly();
      else field.disableReadOnly();

      if (required) field.enableRequired();
      else field.disableRequired();

      if (isDropdown) {
        const dd = field as PDFDropdown;
        if (allowCustomText) dd.enableEditing();
        else dd.disableEditing();
      } else {
        const lb = field as PDFOptionList;
        if (multiSelect) lb.enableMultiselect();
        else lb.disableMultiselect();
      }

      const align =
        annot.style.textAlign === 'center'
          ? 1
          : annot.style.textAlign === 'right'
          ? 2
          : 0;
      field.acroField.dict.set(PDFName.of('Q'), PDFNumber.of(align));

      const rawOptions = annot.formField?.options || [];
      if (rawOptions.length > 0) {
        const optArray = pdfDoc.context.obj(
          rawOptions.map((opt) => {
            const lbl = sanitizePdfWinAnsiText(opt.label || '', activePdfFont, false);
            if (opt.exportValue !== undefined && opt.exportValue !== opt.label) {
              const exp = sanitizePdfWinAnsiText(opt.exportValue, activePdfFont, false);
              return pdfDoc.context.obj([
                PDFHexString.fromText(exp),
                PDFHexString.fromText(lbl),
              ]);
            }
            return PDFHexString.fromText(lbl);
          })
        );
        field.acroField.dict.set(PDFName.of('Opt'), optArray);
      } else {
        field.acroField.dict.delete(PDFName.of('Opt'));
      }

      const writeChoiceValueOrArray = (key: 'V' | 'DV', values: string[]) => {
        const cleanVals = values
          .map((v) => sanitizePdfWinAnsiText(v.replace(/\r?\n/g, ' '), activePdfFont, false))
          .filter((v) => v.length > 0);
        if (cleanVals.length === 0) {
          field.acroField.dict.delete(PDFName.of(key));
        } else if (!isDropdown && multiSelect && cleanVals.length > 1) {
          field.acroField.dict.set(
            PDFName.of(key),
            pdfDoc.context.obj(cleanVals.map((v) => PDFHexString.fromText(v)))
          );
        } else {
          field.acroField.dict.set(PDFName.of(key), PDFHexString.fromText(cleanVals[0]));
        }
      };

      const vValues =
        !isDropdown &&
        Boolean(annot.formField?.multiSelect) &&
        Array.isArray(annot.formField?.selectedValues)
          ? annot.formField.selectedValues
          : annot.text
          ? [annot.text]
          : [];
      writeChoiceValueOrArray('V', vValues);

      const dvValues =
        !isDropdown &&
        Boolean(annot.formField?.multiSelect) &&
        Array.isArray(annot.formField?.defaultSelectedValues)
          ? annot.formField.defaultSelectedValues
          : annot.formField?.defaultValue
          ? [annot.formField.defaultValue]
          : [];
      writeChoiceValueOrArray('DV', dvValues);

      const rawTooltip = (annot.formField?.tooltip || '').trim();
      if (rawTooltip.length > 0) {
        field.acroField.dict.set(PDFName.of('TU'), PDFHexString.fromText(rawTooltip));
      } else {
        field.acroField.dict.delete(PDFName.of('TU'));
      }

      const rawMappingName = (annot.formField?.mappingName || '').trim();
      if (rawMappingName.length > 0) {
        field.acroField.dict.set(PDFName.of('TM'), PDFHexString.fromText(rawMappingName));
      } else {
        field.acroField.dict.delete(PDFName.of('TM'));
      }

      if (!isDropdown) {
        const matchedIndices: number[] = [];
        if (vValues.length > 0 && rawOptions.length > 0) {
          const valSet = new Set(vValues);
          rawOptions.forEach((opt, idx) => {
            const optVal = opt.exportValue ?? opt.label;
            if (valSet.has(optVal) || valSet.has(opt.label)) {
              matchedIndices.push(idx);
            }
          });
        }
        const finalIndices =
          matchedIndices.length > 0
            ? matchedIndices
            : vValues.length > 0 && Array.isArray(annot.formField?.selectedIndices)
            ? annot.formField.selectedIndices.filter(
                (n) => Number.isInteger(n) && n >= 0 && n < rawOptions.length
              )
            : [];
        if (finalIndices.length > 0) {
          field.acroField.dict.set(
            PDFName.of('I'),
            pdfDoc.context.obj(finalIndices.map((idx) => PDFNumber.of(idx)))
          );
        } else {
          field.acroField.dict.delete(PDFName.of('I'));
        }

        if (
          typeof annot.formField?.listTopIndex === 'number' &&
          Number.isFinite(annot.formField.listTopIndex) &&
          annot.formField.listTopIndex >= 0
        ) {
          field.acroField.dict.set(
            PDFName.of('TI'),
            PDFNumber.of(Math.floor(annot.formField.listTopIndex))
          );
        } else {
          field.acroField.dict.delete(PDFName.of('TI'));
        }
      }
    }

    const resolvedBorderW = annot.formField?.borderWidth ?? annot.style.strokeWidth ?? 0;
    const hasExplicitBorder =
      Boolean(annot.style.strokeColor) &&
      annot.style.strokeColor !== 'transparent' &&
      resolvedBorderW > 0 &&
      (annot.style.borderOpacity ?? 1) > 0;
    const hasExplicitFill =
      Boolean(annot.style.fillColor) &&
      annot.style.fillColor !== 'transparent' &&
      (annot.style.fillOpacity ?? 0) > 0;

    field.addToPage(page, {
      x,
      y,
      width: w,
      height: h,
      textColor: textColorRgb,
      backgroundColor: hasExplicitFill ? hexToRgb(annot.style.fillColor) : undefined,
      borderColor: hasExplicitBorder ? hexToRgb(annot.style.strokeColor) : undefined,
      borderWidth: hasExplicitBorder ? Math.max(0.5, resolvedBorderW || 1) : 0,
      rotate: degrees(ccwDeg),
      font: activePdfFont,
    });
    recordLatestPageWidgetRef(page, rawAnnot.id);

    const widgets = field.acroField.getWidgets();
    const latestWidget = widgets[widgets.length - 1];
    if (latestWidget) {
      applyWidgetFlagsAndBorderStyle(latestWidget.dict, annot, hasExplicitBorder, hasExplicitFill);
    }
  }

  // Write Clickable Pushbuttons (/FT /Btn, bit 17)
  const buttonByName = new Map<
    string,
    {
      button: PDFButton;
      daString: string;
      font: PDFFont;
      primaryConfig?: FormFieldConfig;
    }
  >();

  for (const rawAnnot of buttonFields) {
    const pageIndex = rawAnnot.pageNumber - 1;
    if (pageIndex < 0 || pageIndex >= pages.length) continue;
    const page = pages[pageIndex];

    const pageRot = normalizeDeg(page.getRotation().angle);
    const rawCwRot = normalizeAngleDeg(rawAnnot.rotation || 0);
    const relCw = normalizeAngleDeg(rawCwRot - pageRot);
    const ccwDeg = normalizeAngleDeg(-relCw);

    const annot =
      pageRot !== 0
        ? rotateAnnotationsForPages([rawAnnot], [rawAnnot.pageNumber], -pageRot)[0]
        : rawAnnot;

    const { width: pw, height: ph } = page.getSize();
    const x = annot.x * pw;
    const w = Math.max(4, annot.width * pw);
    const h = Math.max(4, annot.height * ph);
    const topY = ph - annot.y * ph;
    const bottomY = topY - h;
    const y = bottomY;

    const rawName = (annot.fieldName || '').trim();
    const resolvedName = rawName || nextFallbackFieldName();

    const activePdfFont = pickPdfFont(
      annot.style.fontFamily,
      annot.style.fontWeight,
      annot.style.fontStyle
    );
    const textColorRgb = hexToRgb(annot.style.textColor || '#0F172A');
    const isAutoFontSize =
      Boolean(annot.formField?.shrinkToFit) || annot.style.fontSize === 0;
    const daFontSize = isAutoFontSize
      ? 0
      : Math.max(4, Math.min(144, Number(annot.style.fontSize ?? 11)));
    const fmtNum = (n: number) => Number(n.toFixed(4)).toString();
    const daString = `${fmtNum(textColorRgb.red)} ${fmtNum(textColorRgb.green)} ${fmtNum(textColorRgb.blue)} rg /${activePdfFont.name} ${fmtNum(daFontSize)} Tf`;

    let entry = buttonByName.get(resolvedName);
    const isFirstWidgetForField = !entry;
    if (!entry) {
      let button: PDFButton;
      try {
        button = form.createButton(resolvedName);
      } catch {
        const safeName = resolvedName.replace(/\./g, '_');
        const uniqueSafeName = usedNames.has(safeName) ? nextFallbackFieldName() : safeName;
        usedNames.add(uniqueSafeName);
        button = form.createButton(uniqueSafeName);
      }
      entry = {
        button,
        daString,
        font: activePdfFont,
        primaryConfig: annot.formField,
      };
      buttonByName.set(resolvedName, entry);
    }

    const { button } = entry;

    if (isFirstWidgetForField) {
      if (annot.formField?.readOnly) button.enableReadOnly();
      else button.disableReadOnly();
      if (annot.formField?.required) button.enableRequired();
      else button.disableRequired();

      const align =
        annot.style.textAlign === 'left'
          ? 0
          : annot.style.textAlign === 'right'
          ? 2
          : 1;
      button.acroField.dict.set(PDFName.of('Q'), PDFNumber.of(align));

      const rawTooltip = (annot.formField?.tooltip || '').trim();
      if (rawTooltip.length > 0) {
        button.acroField.dict.set(PDFName.of('TU'), PDFHexString.fromText(rawTooltip));
      } else {
        button.acroField.dict.delete(PDFName.of('TU'));
      }

      const rawMappingName = (annot.formField?.mappingName || '').trim();
      if (rawMappingName.length > 0) {
        button.acroField.dict.set(PDFName.of('TM'), PDFHexString.fromText(rawMappingName));
      } else {
        button.acroField.dict.delete(PDFName.of('TM'));
      }
    }

    const resolvedBorderW = annot.formField?.borderWidth ?? annot.style.strokeWidth ?? 0;
    const hasExplicitBorder =
      Boolean(annot.style.strokeColor) &&
      annot.style.strokeColor !== 'transparent' &&
      resolvedBorderW > 0 &&
      (annot.style.borderOpacity ?? 1) > 0;
    const hasExplicitFill =
      Boolean(annot.style.fillColor) &&
      annot.style.fillColor !== 'transparent' &&
      (annot.style.fillOpacity ?? 0) > 0;

    const rawCaption = (annot.formField?.buttonCaption ?? '').replace(/\r?\n/g, ' ');
    const safeCaption = sanitizePdfWinAnsiText(rawCaption, activePdfFont, false);

    button.addToPage(safeCaption, page, {
      x,
      y,
      width: w,
      height: h,
      textColor: textColorRgb,
      backgroundColor: hasExplicitFill ? hexToRgb(annot.style.fillColor) : undefined,
      borderColor: hasExplicitBorder ? hexToRgb(annot.style.strokeColor) : undefined,
      borderWidth: hasExplicitBorder ? Math.max(0.5, resolvedBorderW || 1) : 0,
      rotate: degrees(ccwDeg),
      font: activePdfFont,
    });
    recordLatestPageWidgetRef(page, rawAnnot.id);

    const widgets = button.acroField.getWidgets();
    const latestWidget = widgets[widgets.length - 1];
    if (latestWidget) {
      applyWidgetFlagsAndBorderStyle(latestWidget.dict, annot, hasExplicitBorder, hasExplicitFill);
      const mkObj = pdfDoc.context.lookup(latestWidget.dict.get(PDFName.of('MK')));
      const mkDict = mkObj instanceof PDFDict ? mkObj : pdfDoc.context.obj({});
      mkDict.set(PDFName.of('CA'), PDFHexString.fromText(safeCaption));
      latestWidget.dict.set(PDFName.of('MK'), mkDict);

      // Write /A action dictionary on the widget
      const actionType = annot.formField?.buttonActionType ?? 'none';
      if (actionType === 'reset') {
        const resetDict = pdfDoc.context.obj({
          S: PDFName.of('ResetForm'),
        });
        if (
          Array.isArray(annot.formField?.buttonResetFields) &&
          annot.formField.buttonResetFields.length > 0
        ) {
          resetDict.set(
            PDFName.of('Fields'),
            pdfDoc.context.obj(
              annot.formField.buttonResetFields.map((fn) => PDFHexString.fromText(fn))
            )
          );
        }
        if (annot.formField?.buttonResetExclude) {
          resetDict.set(PDFName.of('Flags'), PDFNumber.of(1));
        }
        latestWidget.dict.set(PDFName.of('A'), resetDict);
      } else if (actionType === 'print') {
        latestWidget.dict.set(
          PDFName.of('A'),
          pdfDoc.context.obj({
            S: PDFName.of('Named'),
            N: PDFName.of('Print'),
          })
        );
      } else if (actionType === 'uri') {
        const uri = (annot.formField?.buttonActionUrl || '').trim();
        if (uri.length > 0) {
          latestWidget.dict.set(
            PDFName.of('A'),
            pdfDoc.context.obj({
              S: PDFName.of('URI'),
              URI: PDFString.of(uri),
            })
          );
        } else {
          latestWidget.dict.delete(PDFName.of('A'));
        }
      } else if (actionType === 'goto') {
        const targetPageNum = Math.floor(Number(annot.formField?.buttonActionPage || 0));
        if (targetPageNum >= 1 && targetPageNum <= pages.length) {
          const targetPage = pages[targetPageNum - 1];
          latestWidget.dict.set(
            PDFName.of('A'),
            pdfDoc.context.obj({
              S: PDFName.of('GoTo'),
              D: pdfDoc.context.obj([targetPage.ref, PDFName.of('Fit')]),
            })
          );
        } else {
          latestWidget.dict.delete(PDFName.of('A'));
        }
      } else {
        latestWidget.dict.delete(PDFName.of('A'));
      }
    }
  }

  // Write Unsigned Digital Signature Fields (/FT /Sig)
  const signatureFieldNamesWritten = new Set<string>();
  if (signatureFields.length > 0) {
    const existingAcroFields = pdfDoc.context.lookup(form.acroForm.dict.get(PDFName.of('Fields')));
    const acroFieldsArr =
      existingAcroFields instanceof PDFArray
        ? existingAcroFields
        : PDFArray.withContext(pdfDoc.context);
    if (!(existingAcroFields instanceof PDFArray)) {
      form.acroForm.dict.set(PDFName.of('Fields'), acroFieldsArr);
    }

    for (const rawAnnot of signatureFields) {
      const pageIndex = rawAnnot.pageNumber - 1;
      if (pageIndex < 0 || pageIndex >= pages.length) continue;
      const page = pages[pageIndex];

      const pageRot = normalizeDeg(page.getRotation().angle);
      const rawCwRot = normalizeAngleDeg(rawAnnot.rotation || 0);
      const relCw = normalizeAngleDeg(rawCwRot - pageRot);
      const ccwDeg = normalizeAngleDeg(-relCw);

      const annot =
        pageRot !== 0
          ? rotateAnnotationsForPages([rawAnnot], [rawAnnot.pageNumber], -pageRot)[0]
          : rawAnnot;

      const { width: pw, height: ph } = page.getSize();
      const x = annot.x * pw;
      const w = Math.max(4, annot.width * pw);
      const h = Math.max(4, annot.height * ph);
      const topY = ph - annot.y * ph;
      const bottomY = topY - h;

      const rawName = (annot.fieldName || '').trim();
      let resolvedName = rawName || nextFallbackFieldName();
      if (signatureFieldNamesWritten.has(resolvedName)) {
        let suffix = 2;
        while (signatureFieldNamesWritten.has(`${resolvedName}_${suffix}`)) {
          suffix++;
        }
        resolvedName = `${resolvedName}_${suffix}`;
      }
      signatureFieldNamesWritten.add(resolvedName);
      usedNames.add(resolvedName);

      const resolvedBorderW = annot.formField?.borderWidth ?? annot.style.strokeWidth ?? 0;
      const hasExplicitBorder =
        Boolean(annot.style.strokeColor) &&
        annot.style.strokeColor !== 'transparent' &&
        resolvedBorderW > 0 &&
        (annot.style.borderOpacity ?? 1) > 0;
      const hasExplicitFill =
        Boolean(annot.style.fillColor) &&
        annot.style.fillColor !== 'transparent' &&
        (annot.style.fillOpacity ?? 0) > 0;

      let ffBits = 0;
      if (annot.formField?.readOnly) ffBits |= 1 << 0;
      if (annot.formField?.required) ffBits |= 1 << 1;
      if (annot.formField?.noExport) ffBits |= 1 << 2;

      const sigWidgetDict = pdfDoc.context.obj({
        Type: PDFName.of('Annot'),
        Subtype: PDFName.of('Widget'),
        FT: PDFName.of('Sig'),
        T: PDFHexString.fromText(resolvedName),
        Rect: pdfDoc.context.obj([
          PDFNumber.of(x),
          PDFNumber.of(bottomY),
          PDFNumber.of(x + w),
          PDFNumber.of(bottomY + h),
        ]),
        P: page.ref,
        Ff: PDFNumber.of(ffBits),
      });

      const rawTooltip = (annot.formField?.tooltip || '').trim();
      if (rawTooltip.length > 0) {
        sigWidgetDict.set(PDFName.of('TU'), PDFHexString.fromText(rawTooltip));
      }
      const rawMappingName = (annot.formField?.mappingName || '').trim();
      if (rawMappingName.length > 0) {
        sigWidgetDict.set(PDFName.of('TM'), PDFHexString.fromText(rawMappingName));
      }

      const mkDict = pdfDoc.context.obj({});
      if (ccwDeg !== 0) {
        mkDict.set(PDFName.of('R'), PDFNumber.of(ccwDeg));
      }
      if (hasExplicitBorder) {
        const bc = hexToRgb(annot.style.strokeColor);
        mkDict.set(
          PDFName.of('BC'),
          pdfDoc.context.obj([PDFNumber.of(bc.red), PDFNumber.of(bc.green), PDFNumber.of(bc.blue)])
        );
      }
      if (hasExplicitFill) {
        const bg = hexToRgb(annot.style.fillColor);
        mkDict.set(
          PDFName.of('BG'),
          pdfDoc.context.obj([PDFNumber.of(bg.red), PDFNumber.of(bg.green), PDFNumber.of(bg.blue)])
        );
      }
      if (mkDict.keys().length > 0) {
        sigWidgetDict.set(PDFName.of('MK'), mkDict);
      }

      applyWidgetFlagsAndBorderStyle(sigWidgetDict, annot, hasExplicitBorder, hasExplicitFill);

      const widgetRef = pdfDoc.context.register(sigWidgetDict);
      const pageAnnots = page.node.Annots();
      if (pageAnnots instanceof PDFArray) {
        pageAnnots.push(widgetRef);
      } else {
        page.node.set(PDFName.of('Annots'), pdfDoc.context.obj([widgetRef]));
      }
      acroFieldsArr.push(widgetRef);
      newWidgetRefByAnnotId.set(rawAnnot.id, widgetRef);
      newWidgetRefSet.add(widgetRef);
    }

    if (!form.acroForm.dict.get(PDFName.of('SigFlags'))) {
      form.acroForm.dict.set(PDFName.of('SigFlags'), PDFNumber.of(1));
    }
  }

  // Register used fonts in /AcroForm /DR /Font and write exact /DA strings (preserving `0 Tf` for Auto-size)
  const existingDr = pdfDoc.context.lookup(form.acroForm.dict.get(PDFName.of('DR')));
  let drDict: PDFDict;
  if (existingDr instanceof PDFDict) {
    drDict = existingDr;
  } else {
    drDict = pdfDoc.context.obj({});
    form.acroForm.dict.set(PDFName.of('DR'), drDict);
  }
  const existingFontDict = pdfDoc.context.lookup(drDict.get(PDFName.of('Font')));
  let fontDict: PDFDict;
  if (existingFontDict instanceof PDFDict) {
    fontDict = existingFontDict;
  } else {
    fontDict = pdfDoc.context.obj({});
    drDict.set(PDFName.of('Font'), fontDict);
  }
  fontDict.set(PDFName.of(helvetica.name), helvetica.ref);
  fontDict.set(PDFName.of('Helv'), helvetica.ref);
  if (zapfDingbats) {
    fontDict.set(PDFName.of(zapfDingbats.name), zapfDingbats.ref);
    fontDict.set(PDFName.of('ZaDb'), zapfDingbats.ref);
  }

  const readCurrentFf = (dict: PDFDict): number => {
    const raw = pdfDoc.context.lookup(dict.get(PDFName.of('Ff')));
    return raw instanceof PDFNumber ? raw.asNumber() : 0;
  };

  const exportedFieldRefByName = new Map<string, PDFRef>();
  const calculatedFieldNames: string[] = [];
  const calculatedFieldNameSet = new Set<string>();

  const applyFieldAaScripts = (
    fieldNameKey: string,
    fieldRef: PDFRef,
    fieldDict: PDFDict,
    config?: FormFieldConfig
  ) => {
    exportedFieldRefByName.set(fieldNameKey, fieldRef);
    const scripts = generateAcrobatAaScripts(config);
    const keys: Array<'F' | 'K' | 'V' | 'C'> = ['F', 'K', 'V', 'C'];
    const entries: Array<['F' | 'K' | 'V' | 'C', string]> = [];
    for (const k of keys) {
      const s = scripts[k];
      if (s && s.trim().length > 0) {
        entries.push([k, s]);
      }
    }
    if (entries.length > 0) {
      const aaDict = pdfDoc.context.obj({});
      for (const [k, jsStr] of entries) {
        aaDict.set(
          PDFName.of(k),
          pdfDoc.context.obj({
            S: PDFName.of('JavaScript'),
            JS: PDFHexString.fromText(jsStr),
          })
        );
      }
      fieldDict.set(PDFName.of('AA'), aaDict);
      if (scripts.C && scripts.C.trim().length > 0 && !calculatedFieldNameSet.has(fieldNameKey)) {
        calculatedFieldNameSet.add(fieldNameKey);
        calculatedFieldNames.push(fieldNameKey);
      }
    } else {
      fieldDict.delete(PDFName.of('AA'));
    }
  };

  for (const [
    fName,
    { textField, daString, font, primaryConfig, primaryRawText, sanitizedRawText },
  ] of fieldByName.entries()) {
    fontDict.set(PDFName.of(font.name), font.ref);
    textField.acroField.dict.set(PDFName.of('DA'), PDFString.of(daString));
    const mergedFf = mergeFieldFlags(
      readCurrentFf(textField.acroField.dict),
      'form-textfield',
      primaryConfig
    );
    textField.acroField.dict.set(PDFName.of('Ff'), PDFNumber.of(mergedFf));
    applyFieldAaScripts(fName, textField.ref, textField.acroField.dict, primaryConfig);

    // Generate /AP strictly for this managed text field. When a formatRule is active, temporarily
    // bake the formatted display string into /AP while restoring the clean raw /V value afterwards.
    try {
      const formatRule = primaryConfig?.formatRule;
      const canFormat =
        Boolean(formatRule && formatRule.kind !== 'none') &&
        !primaryConfig?.password &&
        primaryRawText.trim().length > 0;
      const formattedDisplay = canFormat
        ? formatFormFieldValue(primaryRawText, formatRule)
        : '';
      const sanitizedFormatted =
        formattedDisplay.length > 0
          ? sanitizePdfWinAnsiText(
              primaryConfig?.multiline
                ? formattedDisplay
                : formattedDisplay.replace(/\r?\n/g, ' '),
              font,
              false
            )
          : '';
      const shouldTempFormat =
        sanitizedFormatted.length > 0 && sanitizedFormatted !== sanitizedRawText;
      const prevV = shouldTempFormat
        ? textField.acroField.dict.get(PDFName.of('V'))
        : undefined;
      if (shouldTempFormat) {
        textField.acroField.dict.set(
          PDFName.of('V'),
          PDFHexString.fromText(sanitizedFormatted)
        );
      }
      try {
        textField.updateAppearances(font, (tf, widget, usedFont) => {
          const { result, underlineOps } = withUnderlineAppearanceSuppression(widget, () =>
            defaultTextFieldAppearanceProvider(tf, widget, usedFont)
          );
          return appendUnderlineToOpsAppearance(result, underlineOps);
        });
      } finally {
        if (shouldTempFormat) {
          if (prevV !== undefined) {
            textField.acroField.dict.set(PDFName.of('V'), prevV);
          } else {
            textField.acroField.dict.delete(PDFName.of('V'));
          }
        }
      }
    } catch (err) {
      log(`Warning: text field appearance fallback for "${fName}" (${String(err)})`);
    }
  }
  for (const [fName, { checkBox, widgetsMeta }] of checkBoxByName.entries()) {
    const primaryConfig = widgetsMeta[0]?.annot.formField;
    const mergedFf = mergeFieldFlags(
      readCurrentFf(checkBox.acroField.dict),
      'form-checkbox',
      primaryConfig
    );
    checkBox.acroField.dict.set(PDFName.of('Ff'), PDFNumber.of(mergedFf));
    applyFieldAaScripts(fName, checkBox.ref, checkBox.acroField.dict, primaryConfig);
  }
  for (const [fName, { radioGroup, widgetsMeta }] of radioGroupByName.entries()) {
    const primaryConfig = widgetsMeta[0]?.annot.formField;
    const mergedFf = mergeFieldFlags(
      readCurrentFf(radioGroup.acroField.dict),
      'form-radio',
      primaryConfig
    );
    radioGroup.acroField.dict.set(PDFName.of('Ff'), PDFNumber.of(mergedFf));
    applyFieldAaScripts(fName, radioGroup.ref, radioGroup.acroField.dict, primaryConfig);
  }
  for (const [fName, { field, fieldType, daString, font, primaryConfig }] of choiceByName.entries()) {
    fontDict.set(PDFName.of(font.name), font.ref);
    field.acroField.dict.set(PDFName.of('DA'), PDFString.of(daString));
    const mergedFf = mergeFieldFlags(
      readCurrentFf(field.acroField.dict),
      fieldType,
      primaryConfig
    );
    field.acroField.dict.set(PDFName.of('Ff'), PDFNumber.of(mergedFf));
    applyFieldAaScripts(fName, field.ref, field.acroField.dict, primaryConfig);
    try {
      if (field instanceof PDFDropdown) {
        field.updateAppearances(font, (dd, widget, usedFont) => {
          const { result, underlineOps } = withUnderlineAppearanceSuppression(widget, () =>
            defaultDropdownAppearanceProvider(dd, widget, usedFont)
          );
          return appendUnderlineToOpsAppearance(result, underlineOps);
        });
      } else {
        field.updateAppearances(font, (ol, widget, usedFont) => {
          const { result, underlineOps } = withUnderlineAppearanceSuppression(widget, () =>
            defaultOptionListAppearanceProvider(ol, widget, usedFont)
          );
          return appendUnderlineToOpsAppearance(result, underlineOps);
        });
      }
    } catch (err) {
      log(`Warning: choice field appearance fallback for "${fName}" (${String(err)})`);
    }
  }
  for (const [fName, { button, daString, font, primaryConfig }] of buttonByName.entries()) {
    fontDict.set(PDFName.of(font.name), font.ref);
    button.acroField.dict.set(PDFName.of('DA'), PDFString.of(daString));
    const mergedFf = mergeFieldFlags(
      readCurrentFf(button.acroField.dict),
      'form-button',
      primaryConfig
    );
    button.acroField.dict.set(PDFName.of('Ff'), PDFNumber.of(mergedFf));
    applyFieldAaScripts(fName, button.ref, button.acroField.dict, primaryConfig);
    try {
      button.updateAppearances(font, (btn, widget, usedFont) => {
        const { result, underlineOps } = withUnderlineAppearanceSuppression(widget, () =>
          defaultButtonAppearanceProvider(btn, widget, usedFont)
        );
        return appendUnderlineToOpsAppearance(result, underlineOps);
      });
    } catch (err) {
      log(`Warning: button appearance fallback for "${fName}" (${String(err)})`);
    }
  }

  // Rebuild /AcroForm /CO calculation order array
  const coRefs: PDFRef[] = [];
  const seenCoNames = new Set<string>();
  if (Array.isArray(calculationOrder)) {
    for (const rawCoName of calculationOrder) {
      const coName = rawCoName.trim();
      if (!coName || seenCoNames.has(coName)) continue;
      const ref = exportedFieldRefByName.get(coName);
      if (ref) {
        seenCoNames.add(coName);
        coRefs.push(ref);
      }
    }
  }
  for (const calcName of calculatedFieldNames) {
    if (seenCoNames.has(calcName)) continue;
    const ref = exportedFieldRefByName.get(calcName);
    if (ref) {
      seenCoNames.add(calcName);
      coRefs.push(ref);
    }
  }
  if (coRefs.length > 0) {
    form.acroForm.dict.set(PDFName.of('CO'), pdfDoc.context.obj(coRefs));
  } else {
    form.acroForm.dict.delete(PDFName.of('CO'));
  }

  // Order each page's newly written form widget references strictly by sortFormFieldsByMode
  // and write each page's /Tabs entry (/R, /C, or deleted for 'manual' so viewers follow /Annots order)
  const formAnnotsByPage = new Map<number, PdfAnnotation[]>();
  for (const annot of formAnnotations) {
    if (!newWidgetRefByAnnotId.has(annot.id)) continue;
    const arr = formAnnotsByPage.get(annot.pageNumber) || [];
    arr.push(annot);
    formAnnotsByPage.set(annot.pageNumber, arr);
  }

  pages.forEach((page, pIdx) => {
    const pageNumber = pIdx + 1;
    const pageFields = formAnnotsByPage.get(pageNumber) || [];
    const tabMode: PageTabOrderMode = pageTabOrders?.[pageNumber] ?? 'R';

    if (pageFields.length > 0) {
      const annotsArr = page.node.Annots();
      const nextAnnotsArr = PDFArray.withContext(pdfDoc.context);
      if (annotsArr instanceof PDFArray) {
        for (let i = 0; i < annotsArr.size(); i++) {
          const entry = annotsArr.get(i);
          if (!(entry instanceof PDFRef && newWidgetRefSet.has(entry))) {
            nextAnnotsArr.push(entry);
          }
        }
      }
      const orderedPageFields = sortFormFieldsByMode(pageFields, tabMode);
      for (const field of orderedPageFields) {
        const ref = newWidgetRefByAnnotId.get(field.id);
        if (ref) nextAnnotsArr.push(ref);
      }
      page.node.set(PDFName.of('Annots'), nextAnnotsArr);
    }

    if (pageFields.length > 0 || pageTabOrders?.[pageNumber] !== undefined) {
      if (tabMode === 'R') {
        page.node.set(PDFName.of('Tabs'), PDFName.of('R'));
      } else if (tabMode === 'C') {
        page.node.set(PDFName.of('Tabs'), PDFName.of('C'));
      } else {
        page.node.delete(PDFName.of('Tabs'));
      }
    }
  });

  reconcileUntouchedWidgetsIntoAcroForm(pdfDoc);
  // Managed fields already have fresh /AP streams generated above; setting /NeedAppearances true
  // causes Foxit and PDFium to regenerate (and blank out) untouched /AP-only widgets such as
  // icon/artwork pushbuttons that have no /MK dictionary.
  form.acroForm.dict.delete(PDFName.of('NeedAppearances'));
  const totalDistinctFields =
    fieldByName.size +
    checkBoxByName.size +
    radioGroupByName.size +
    choiceByName.size +
    buttonByName.size +
    signatureFieldNamesWritten.size;
  log(`Wrote ${totalDistinctFields} AcroForm field(s) across ${totalFormFields} widget(s)`);
}

/**
 * Parses a page range string like "1, 3-5" into sorted unique 1-indexed page numbers.
 */
export function parsePageRange(input: string, maxPages: number): number[] {
  const result = new Set<number>();
  const parts = input.split(',').map((s) => s.trim()).filter(Boolean);
  for (const part of parts) {
    if (part.includes('-')) {
      const [startStr, endStr] = part.split('-').map((s) => s.trim());
      const start = parseInt(startStr, 10);
      const end = parseInt(endStr, 10);
      if (!Number.isNaN(start) && !Number.isNaN(end)) {
        const lo = Math.max(1, Math.min(start, end));
        const hi = Math.min(maxPages, Math.max(start, end));
        for (let i = lo; i <= hi; i++) result.add(i);
      }
    } else {
      const n = parseInt(part, 10);
      if (!Number.isNaN(n) && n >= 1 && n <= maxPages) {
        result.add(n);
      }
    }
  }
  return Array.from(result).sort((a, b) => a - b);
}
