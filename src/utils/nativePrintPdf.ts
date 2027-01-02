import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { degrees, PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import type {
  DistanceScale,
  MeasureSettings,
  PageDimension,
  PdfAnnotation,
  PrintCustomPaperSize,
  PrintMarginSidesIn,
  PrintSettings,
} from '../types/pdf';
import { getDesktopBridge } from './desktopBridge';
import { pageRenderCache } from './pageRenderCache';
import { createPdfJsLoadingTask } from './pdfJsConfig';
import { ensurePdfJsDoc } from './pdfJsLazyLoader';
import { flattenAnnotationsToPdf } from './pdfOperations';
import { normalizePrintMarginSidesIn } from './printMarginSettings';
import {
  canUseDesktopPdfiumForPrint,
  renderPrintPageViaPdfiumToCanvas,
} from './printPdfiumRender';
import { drawAnnotationsOnThumbnailCanvas } from './thumbnailAnnotations';
import {
  applyHighContrastBlackAndWhitePass,
  computeEffectiveScalePct,
  computeLargestRangePageSizeIn,
  computePagePlacementOffsetIn,
  computeTileGrid,
  computeUniformFitScalePct,
  detectInkBoundingBoxNorm,
  filterAnnotationsForPrintWhat,
  resolveEffectivePagePlacement,
  resolvePageEffectiveScalePct,
  resolveSheetDimensionsForPageIn,
  type NormRect,
} from '../components/PrintStudioModal';

const MAX_SIDE_PX = 12288;
const MAX_CANVAS_PIXELS = 200_000_000;

export interface BuildNativePrintPdfOptions {
  pdfDoc?: PDFDocumentProxy | null;
  workingPdfBytes?: Uint8Array | null;
  docKey?: string | null;
  docRevision?: number;
  hasPendingSanitize?: boolean;
  pageDimensions?: Record<number, PageDimension>;
  getWorkingPdfBytes?: () => Promise<Uint8Array | null>;
  targetPages: number[];
  settings: PrintSettings;
  marginsIn?: PrintMarginSidesIn;
  customPaperSizes: PrintCustomPaperSize[];
  annotations: PdfAnnotation[];
  measureSettings: MeasureSettings;
  distanceScale: DistanceScale;
  virtualWindow: { start: number; end: number };
  signal: AbortSignal;
  onProgress?: (progress: { current: number; total: number }) => void;
}

export interface BuildNativePrintPdfResult {
  pdfBytes: Uint8Array;
  firstPaperWIn: number;
  firstPaperHIn: number;
  firstPageScalePct: number;
  sheetCount: number;
  resolvedNumericDpi: number;
  usedRaster: boolean;
}

function getPageCropAndVisualSize(page: ReturnType<PDFDocument['getPage']>): {
  cropX: number;
  cropY: number;
  rawW: number;
  rawH: number;
  rot: number;
  visW: number;
  visH: number;
  hasNonZeroCropOffset: boolean;
} {
  const mediaSize = page.getSize();
  let cropBox = { x: 0, y: 0, width: mediaSize.width, height: mediaSize.height };
  try {
    const cb = page.getCropBox();
    if (
      cb &&
      Number.isFinite(cb.width) &&
      Number.isFinite(cb.height) &&
      cb.width > 1 &&
      cb.height > 1
    ) {
      cropBox = cb;
    }
  } catch {
    // fallback to mediaBox
  }
  const rot = ((page.getRotation().angle % 360) + 360) % 360;
  const rawW = Math.max(1, cropBox.width);
  const rawH = Math.max(1, cropBox.height);
  const visW = rot === 90 || rot === 270 ? rawH : rawW;
  const visH = rot === 90 || rot === 270 ? rawW : rawH;
  const hasNonZeroCropOffset =
    Math.abs(cropBox.x) > 0.01 ||
    Math.abs(cropBox.y) > 0.01 ||
    Math.abs(cropBox.width - mediaSize.width) > 0.5 ||
    Math.abs(cropBox.height - mediaSize.height) > 0.5;
  return {
    cropX: cropBox.x,
    cropY: cropBox.y,
    rawW,
    rawH,
    rot,
    visW,
    visH,
    hasNonZeroCropOffset,
  };
}

function drawCornerMarksOnPdfPage(
  pdfPage: ReturnType<PDFDocument['addPage']>,
  paperWIn: number,
  paperHIn: number,
  drawXPt: number,
  drawYPt: number,
  drawWPt: number,
  drawHPt: number,
  marginsIn: PrintMarginSidesIn,
  isTile: boolean
): void {
  const markLen = 0.18 * 72;
  const paperWPt = paperWIn * 72;
  const paperHPt = paperHIn * 72;
  const color = isTile ? rgb(0.2, 0.255, 0.333) : rgb(0, 0, 0);
  const thickness = isTile ? 0.6 : 0.75;
  const x0 = isTile
    ? marginsIn.left * 72
    : Math.max(0.15 * 72, Math.min(paperWPt - markLen, drawXPt));
  const x1 = isTile
    ? Math.min(paperWPt - marginsIn.right * 72, drawXPt + drawWPt)
    : Math.min(paperWPt - 0.15 * 72, Math.max(markLen, drawXPt + drawWPt));
  const y0 = isTile
    ? Math.max(marginsIn.bottom * 72, drawYPt)
    : Math.max(0.15 * 72, Math.min(paperHPt - markLen, drawYPt));
  const y1 = isTile
    ? paperHPt - marginsIn.top * 72
    : Math.min(paperHPt - 0.15 * 72, Math.max(markLen, drawYPt + drawHPt));

  // Top-left
  pdfPage.drawLine({ start: { x: x0, y: y1 }, end: { x: x0 + markLen, y: y1 }, thickness, color });
  pdfPage.drawLine({ start: { x: x0, y: y1 }, end: { x: x0, y: y1 - markLen }, thickness, color });
  // Top-right
  pdfPage.drawLine({ start: { x: x1, y: y1 }, end: { x: x1 - markLen, y: y1 }, thickness, color });
  pdfPage.drawLine({ start: { x: x1, y: y1 }, end: { x: x1, y: y1 - markLen }, thickness, color });
  // Bottom-left
  pdfPage.drawLine({ start: { x: x0, y: y0 }, end: { x: x0 + markLen, y: y0 }, thickness, color });
  pdfPage.drawLine({ start: { x: x0, y: y0 }, end: { x: x0, y: y0 + markLen }, thickness, color });
  // Bottom-right
  pdfPage.drawLine({ start: { x: x1, y: y0 }, end: { x: x1 - markLen, y: y0 }, thickness, color });
  pdfPage.drawLine({ start: { x: x1, y: y0 }, end: { x: x1, y: y0 + markLen }, thickness, color });
}

/**
 * Builds a complete, print-ready PDF byte stream for native desktop printing
 * (`window.__HEZPDF_DESKTOP__.printPdfNative`).
 *
 * Uses true vector imposition & flattened vector annotations by default (including
 * Print as Image mode so the native PDFium driver rasterizes once at full requested
 * DPI without double-rasterization), and uses the high-DPI canvas raster pipeline
 * only when Black & White or Grayscale pixel filtering is requested.
 */
export async function buildNativePrintPdfBytes(
  options: BuildNativePrintPdfOptions
): Promise<BuildNativePrintPdfResult | null> {
  const {
    pdfDoc,
    workingPdfBytes,
    docKey,
    docRevision,
    hasPendingSanitize,
    pageDimensions,
    getWorkingPdfBytes,
    targetPages,
    settings,
    marginsIn,
    customPaperSizes,
    annotations,
    measureSettings,
    distanceScale,
    virtualWindow,
    signal,
    onProgress,
  } = options;

  const isRegionMode = Boolean(settings.scope === 'region' && settings.printRegion);
  const effectiveMarginsIn = normalizePrintMarginSidesIn(
    marginsIn ?? settings.printerMarginIn,
    settings.printerMarginIn
  );
  const pagePlacement = resolveEffectivePagePlacement(settings);
  const isFitScaleMode =
    settings.scaleMode === 'reduce-to-fit' || settings.scaleMode === 'expand-to-fill';
  const canUsePdfium = canUseDesktopPdfiumForPrint(docKey, docRevision);

  const resolvedNumericDpi =
    settings.printAsImageDpi === 'auto'
      ? targetPages.length <= 10
        ? 300
        : targetPages.length <= 30
        ? 240
        : 150
      : settings.printAsImageDpi;

  const useRasterPipeline = Boolean(settings.blackAndWhite || settings.grayscale);

  let lazyFallbackPdfDoc: PDFDocumentProxy | null = pdfDoc ?? null;
  const ensureFallbackPdfDoc = async (): Promise<PDFDocumentProxy | null> => {
    if (lazyFallbackPdfDoc) return lazyFallbackPdfDoc;
    if (!docKey) return null;
    lazyFallbackPdfDoc = await ensurePdfJsDoc(docKey, 'native-print-fit-to-content');
    return lazyFallbackPdfDoc;
  };

  const detectNormCropForPage = async (
    pageNum: number,
    page: PDFPageProxy | null,
    baseVp: { width: number; height: number },
    fullDocWIn: number,
    fullDocHIn: number,
    shouldRenderPdfPage: boolean,
    filteredAnnotations: PdfAnnotation[]
  ): Promise<NormRect> => {
    if (isRegionMode && settings.printRegion) {
      return {
        x: settings.printRegion.x,
        y: settings.printRegion.y,
        width: settings.printRegion.width,
        height: settings.printRegion.height,
      };
    }
    if (!settings.fitToContent) {
      return { x: 0, y: 0, width: 1, height: 1 };
    }
    const detectCanvas = document.createElement('canvas');
    let ownedFallbackPage: PDFPageProxy | null = null;
    try {
      const detectScale = Math.min(2.0, 1600 / Math.max(1, baseVp.width, baseVp.height));
      const targetW = Math.max(1, Math.round(baseVp.width * detectScale));
      const targetH = Math.max(1, Math.round(baseVp.height * detectScale));
      detectCanvas.width = targetW;
      detectCanvas.height = targetH;
      const dCtx = detectCanvas.getContext('2d', { willReadFrequently: true });
      if (dCtx) {
        dCtx.fillStyle = '#ffffff';
        dCtx.fillRect(0, 0, detectCanvas.width, detectCanvas.height);
        if (shouldRenderPdfPage) {
          const renderedViaPdfium = docKey
            ? Boolean(
                await renderPrintPageViaPdfiumToCanvas({
                  docKey,
                  docRevision,
                  pageNumber: pageNum,
                  fullWidthPx: targetW,
                  fullHeightPx: targetH,
                  targetCanvas: detectCanvas,
                  targetCtx: dCtx,
                  canvasW: detectCanvas.width,
                  canvasH: detectCanvas.height,
                  willReadFrequently: true,
                  tier: 'l2',
                  isCancelled: () => signal.aborted,
                })
              )
            : false;

          if (!renderedViaPdfium && !signal.aborted) {
            let fallbackPage = page;
            if (!fallbackPage) {
              const fallbackDoc = await ensureFallbackPdfDoc();
              if (fallbackDoc && !signal.aborted) {
                ownedFallbackPage = await fallbackDoc.getPage(pageNum);
                fallbackPage = ownedFallbackPage;
              }
            }
            if (fallbackPage && !signal.aborted) {
              const detectVp = fallbackPage.getViewport({ scale: detectScale });
              detectCanvas.width = Math.max(1, Math.round(detectVp.width));
              detectCanvas.height = Math.max(1, Math.round(detectVp.height));
              dCtx.fillStyle = '#ffffff';
              dCtx.fillRect(0, 0, detectCanvas.width, detectCanvas.height);
              const dTask = fallbackPage.render({
                canvas: detectCanvas,
                canvasContext: dCtx,
                viewport: detectVp,
                intent: 'print',
              });
              await dTask.promise;
            }
          }
        }
        if (!signal.aborted && filteredAnnotations.length > 0) {
          await drawAnnotationsOnThumbnailCanvas({
            ctx: dCtx,
            pageAnnotations: filteredAnnotations,
            canvasWidth: detectCanvas.width,
            canvasHeight: detectCanvas.height,
            baseWidthPt: baseVp.width,
            baseHeightPt: baseVp.height,
            measureSettings,
            distanceScale,
            forPrint: true,
          });
        }
        if (!signal.aborted) {
          const detected = detectInkBoundingBoxNorm(detectCanvas, fullDocWIn, fullDocHIn);
          if (detected) {
            return detected;
          }
        }
      }
    } finally {
      detectCanvas.width = 0;
      detectCanvas.height = 0;
      if (ownedFallbackPage && (pageNum < virtualWindow.start || pageNum > virtualWindow.end)) {
        try {
          ownedFallbackPage.cleanup();
        } catch {
          // ignore cleanup errors
        }
      }
    }
    return { x: 0, y: 0, width: 1, height: 1 };
  };

  let firstPaperWIn = 8.5;
  let firstPaperHIn = 11;
  let firstPageScalePct = computeEffectiveScalePct(settings);
  let producedSheetCount = 0;

  const desktop = getDesktopBridge();

  const buildFlattenedSubsetPdfBytes = async (): Promise<Uint8Array | null> => {
    const remappedAnnots: PdfAnnotation[] = [];
    const perPageFlags: boolean[] = [];

    for (let idx = 0; idx < targetPages.length; idx++) {
      if (signal.aborted) return null;
      const pageNum = targetPages[idx];
      const pageAnnots = annotations.filter((a) => a.pageNumber === pageNum);
      const { shouldRenderPdfPage, filteredAnnotations } = filterAnnotationsForPrintWhat(
        pageAnnots,
        settings.printWhat
      );
      perPageFlags.push(shouldRenderPdfPage);
      for (const ann of filteredAnnotations) {
        remappedAnnots.push({ ...ann, pageNumber: idx + 1 });
      }
    }

    if (signal.aborted) return null;

    const allRenderPdf = perPageFlags.every(Boolean);
    const noneRenderPdf = perPageFlags.every((v) => !v);
    const hasUniquePages = new Set(targetPages).size === targetPages.length;

    let subsetBytes: Uint8Array | null = null;

    // Fast Path A: Rust-resident subset extraction (zero 101 MB IPC, zero PDFDocument.load)
    if (
      allRenderPdf &&
      hasUniquePages &&
      docKey &&
      !hasPendingSanitize &&
      pageRenderCache.isPdfiumAvailable() &&
      desktop?.structuralExtractDoc
    ) {
      try {
        const extracted = await desktop.structuralExtractDoc({
          docKey,
          pageNumbers: targetPages,
        });
        if (signal.aborted) return null;
        if (extracted && extracted.byteLength > 0) {
          subsetBytes = extracted;
        }
      } catch (err) {
        console.warn('[HezPDF] Native print structuralExtractDoc fallback:', err);
      }
    }

    // Fast Path B: annotations-only / form-fields-only without loading the full PDF
    if (
      !subsetBytes &&
      noneRenderPdf &&
      pageDimensions &&
      targetPages.every((p) => {
        const dim = pageDimensions[p];
        return Boolean(
          dim &&
            Number.isFinite(dim.width) &&
            Number.isFinite(dim.height) &&
            dim.width > 0 &&
            dim.height > 0
        );
      })
    ) {
      const subsetPdf = await PDFDocument.create();
      for (let idx = 0; idx < targetPages.length; idx++) {
        if (signal.aborted) return null;
        const dim = pageDimensions[targetPages[idx]];
        const blankPage = subsetPdf.addPage([dim.width, dim.height]);
        // Draw explicit white page background so pdf-lib always has a valid Contents stream for embedPage
        blankPage.drawRectangle({
          x: 0,
          y: 0,
          width: dim.width,
          height: dim.height,
          color: rgb(1, 1, 1),
        });
      }
      if (signal.aborted) return null;
      subsetBytes = await subsetPdf.save({ updateFieldAppearances: false });
    }

    // Fallback Path: load full working PDF in pdf-lib and copy requested pages
    if (!subsetBytes) {
      const resolvedWorkingBytes = workingPdfBytes ?? (await getWorkingPdfBytes?.()) ?? null;
      if (!resolvedWorkingBytes || signal.aborted) return null;

      const baseSrcPdf = await PDFDocument.load(resolvedWorkingBytes, { ignoreEncryption: true });
      const subsetPdf = await PDFDocument.create();

      for (let idx = 0; idx < targetPages.length; idx++) {
        if (signal.aborted) return null;
        const pageNum = targetPages[idx];
        if (perPageFlags[idx]) {
          const [copiedPage] = await subsetPdf.copyPages(baseSrcPdf, [pageNum - 1]);
          subsetPdf.addPage(copiedPage);
        } else {
          const srcP = baseSrcPdf.getPage(pageNum - 1);
          const { visW, visH } = getPageCropAndVisualSize(srcP);
          const blankPage = subsetPdf.addPage([visW, visH]);
          // Draw explicit white page background so pdf-lib always has a valid Contents stream for embedPage
          blankPage.drawRectangle({ x: 0, y: 0, width: visW, height: visH, color: rgb(1, 1, 1) });
        }
      }

      if (signal.aborted) return null;
      subsetBytes = await subsetPdf.save({ updateFieldAppearances: false });
    }

    if (signal.aborted) return null;

    if (remappedAnnots.length > 0) {
      subsetBytes = await flattenAnnotationsToPdf(
        subsetBytes,
        remappedAnnots,
        measureSettings,
        undefined,
        undefined,
        { defaultDistanceScale: distanceScale }
      );
    }

    if (signal.aborted) return null;
    return subsetBytes;
  };

  if (!useRasterPipeline) {
    // TRUE VECTOR PIPELINE
    let vectorSourceBytes = await buildFlattenedSubsetPdfBytes();
    if (!vectorSourceBytes || signal.aborted) return null;

    let readySrcPdf = await PDFDocument.load(vectorSourceBytes, { ignoreEncryption: true });

    const vectorPageMetas = targetPages.map((_, idx) => {
      const srcPage = readySrcPdf.getPage(idx);
      const info = getPageCropAndVisualSize(srcPage);
      return {
        ...info,
        fullDocWIn: Math.max(0.1, info.visW / 72),
        fullDocHIn: Math.max(0.1, info.visH / 72),
      };
    });

    const anyPageNeedsNormalization = vectorPageMetas.some(
      (m) => m.rot !== 0 || m.hasNonZeroCropOffset
    );
    const hasMixedPageSizes =
      vectorPageMetas.length > 1 &&
      vectorPageMetas.some(
        (m) =>
          Math.abs(m.fullDocWIn - vectorPageMetas[0].fullDocWIn) > 0.05 ||
          Math.abs(m.fullDocHIn - vectorPageMetas[0].fullDocHIn) > 0.05
      );
    const isFixed100Scale =
      settings.scaleMode === 'original' ||
      (settings.scaleMode === 'custom' &&
        Math.abs(computeEffectiveScalePct(settings) - 100) < 0.0005);

    const isCenterWithSymmetricMargins =
      pagePlacement === 'center' &&
      Math.abs(effectiveMarginsIn.left - effectiveMarginsIn.right) < 0.0005 &&
      Math.abs(effectiveMarginsIn.top - effectiveMarginsIn.bottom) < 0.0005;

    // Never bypass imposition when any page has /Rotate !== 0 or a non-zero CropBox offset,
    // when printing mixed-size pages onto a unified largest-page sheet (choosePaperSourceByPdfSize OFF),
    // or when asymmetric margins / non-center placement shift the page inside the printable box.
    const isDirectPassThrough =
      !isRegionMode &&
      !settings.fitToContent &&
      !anyPageNeedsNormalization &&
      isCenterWithSymmetricMargins &&
      (settings.paperSizeId === 'match-pdf' || Boolean(settings.choosePaperSourceByPdfSize)) &&
      (!hasMixedPageSizes || Boolean(settings.choosePaperSourceByPdfSize)) &&
      isFixed100Scale &&
      !settings.tileLargePages &&
      !settings.bleedMarks &&
      settings.orientation === 'auto';

    if (isDirectPassThrough) {
      const firstMeta = vectorPageMetas[0];
      firstPaperWIn = firstMeta ? firstMeta.fullDocWIn : 8.5;
      firstPaperHIn = firstMeta ? firstMeta.fullDocHIn : 11;
      onProgress?.({ current: targetPages.length, total: targetPages.length });
      return {
        pdfBytes: vectorSourceBytes,
        firstPaperWIn,
        firstPaperHIn,
        firstPageScalePct: 100,
        sheetCount: targetPages.length,
        resolvedNumericDpi,
        usedRaster: false,
      };
    }

    // Imposition will run via pdf-lib's embedPage(), which drops surviving native /Annots
    // (signed digital signatures, print-only watermarks, unmanaged AcroForm widgets).
    // Bake printable native /Annots into page contents via PDFium before embedPage().
    if (desktop?.flattenNativeAnnotsForPrint) {
      try {
        const bakedBytes = await desktop.flattenNativeAnnotsForPrint(vectorSourceBytes);
        if (signal.aborted) return null;
        if (bakedBytes && bakedBytes.byteLength > 0 && bakedBytes !== vectorSourceBytes) {
          const reloadedBaked = await PDFDocument.load(bakedBytes, { ignoreEncryption: true });
          if (reloadedBaked.getPageCount() === targetPages.length) {
            vectorSourceBytes = bakedBytes;
            readySrcPdf = reloadedBaked;
          }
        }
      } catch (err) {
        console.warn('[HezPDF] flattenNativeAnnotsForPrint before imposition failed:', err);
      }
    }

    const vectorRangeSamples = vectorPageMetas.map((m) => ({
      widthIn:
        isRegionMode && settings.printRegion
          ? Math.max(0.05, m.fullDocWIn * settings.printRegion.width)
          : m.fullDocWIn,
      heightIn:
        isRegionMode && settings.printRegion
          ? Math.max(0.05, m.fullDocHIn * settings.printRegion.height)
          : m.fullDocHIn,
    }));
    const largestRangePageSizeIn = computeLargestRangePageSizeIn(
      vectorRangeSamples,
      settings.orientation,
      settings.autoRotate
    );
    let uniformFitScalePct: number | null = null;
    if (isFitScaleMode && settings.consistentScaleAcrossPages && targetPages.length > 1) {
      const uniformEntries = vectorRangeSamples.map((sample) => {
        const sheet = resolveSheetDimensionsForPageIn(
          sample.widthIn,
          sample.heightIn,
          settings,
          customPaperSizes,
          largestRangePageSizeIn
        );
        return {
          docWIn: sample.widthIn,
          docHIn: sample.heightIn,
          paperWIn: sheet.paperWIn,
          paperHIn: sheet.paperHIn,
        };
      });
      uniformFitScalePct = computeUniformFitScalePct(
        uniformEntries,
        effectiveMarginsIn,
        settings.scaleMode === 'reduce-to-fit'
      );
    }

    const outPdf = await PDFDocument.create();
    const tileLabelFont = settings.tileLargePages
      ? await outPdf.embedFont(StandardFonts.Courier)
      : null;

    for (let idx = 0; idx < targetPages.length; idx++) {
      if (signal.aborted) return null;
      const pageNum = targetPages[idx];
      onProgress?.({ current: idx + 1, total: targetPages.length });

      const srcPage = readySrcPdf.getPage(idx);
      const {
        cropX,
        cropY,
        rawW,
        rawH,
        rot,
        visW,
        visH,
        hasNonZeroCropOffset,
        fullDocWIn,
        fullDocHIn,
      } = vectorPageMetas[idx];

      let normCrop: NormRect = { x: 0, y: 0, width: 1, height: 1 };
      if (isRegionMode && settings.printRegion) {
        normCrop = {
          x: settings.printRegion.x,
          y: settings.printRegion.y,
          width: settings.printRegion.width,
          height: settings.printRegion.height,
        };
      } else if (settings.fitToContent) {
        const pageAnnots = annotations.filter((a) => a.pageNumber === pageNum);
        const { shouldRenderPdfPage, filteredAnnotations } = filterAnnotationsForPrintWhat(
          pageAnnots,
          settings.printWhat
        );
        if (!shouldRenderPdfPage || canUsePdfium) {
          normCrop = await detectNormCropForPage(
            pageNum,
            null,
            { width: visW, height: visH },
            fullDocWIn,
            fullDocHIn,
            shouldRenderPdfPage,
            filteredAnnotations
          );
        } else {
          const fallbackDoc = await ensureFallbackPdfDoc();
          if (fallbackDoc && !signal.aborted) {
            let pageProxy: PDFPageProxy | null = null;
            try {
              pageProxy = await fallbackDoc.getPage(pageNum);
              const baseVp = pageProxy.getViewport({ scale: 1 });
              normCrop = await detectNormCropForPage(
                pageNum,
                pageProxy,
                baseVp,
                fullDocWIn,
                fullDocHIn,
                shouldRenderPdfPage,
                filteredAnnotations
              );
            } finally {
              if (pageProxy && (pageNum < virtualWindow.start || pageNum > virtualWindow.end)) {
                try {
                  pageProxy.cleanup();
                } catch {
                  // ignore cleanup errors
                }
              }
            }
          }
        }
      }

      if (signal.aborted) return null;

      const isCropped =
        normCrop.x > 0.001 ||
        normCrop.y > 0.001 ||
        normCrop.width < 0.999 ||
        normCrop.height < 0.999;

      const cropWIn = Math.max(0.05, fullDocWIn * normCrop.width);
      const cropHIn = Math.max(0.05, fullDocHIn * normCrop.height);
      const { paperWIn, paperHIn } = resolveSheetDimensionsForPageIn(
        cropWIn,
        cropHIn,
        settings,
        customPaperSizes,
        largestRangePageSizeIn
      );
      const pageScalePct = resolvePageEffectiveScalePct(
        cropWIn,
        cropHIn,
        paperWIn,
        paperHIn,
        settings,
        effectiveMarginsIn,
        uniformFitScalePct
      );

      if (producedSheetCount === 0) {
        firstPaperWIn = paperWIn;
        firstPaperHIn = paperHIn;
        firstPageScalePct = pageScalePct;
      }

      // Normalize rotated or CropBox-offset pages onto an upright [0, 0, visW, visH] page
      // so clip boxes and placement math align identically with PDF.js viewport coordinates.
      let uprightSourcePage = srcPage;
      if (rot !== 0 || hasNonZeroCropOffset) {
        const normDoc = await PDFDocument.create();
        const normPage = normDoc.addPage([visW, visH]);
        const embeddedRaw = await normDoc.embedPage(srcPage, {
          left: cropX,
          bottom: cropY,
          right: cropX + rawW,
          top: cropY + rawH,
        });
        if (rot === 0) {
          normPage.drawPage(embeddedRaw, { x: 0, y: 0, width: rawW, height: rawH });
        } else if (rot === 90) {
          normPage.drawPage(embeddedRaw, {
            x: 0,
            y: visH,
            width: rawW,
            height: rawH,
            rotate: degrees(-90),
          });
        } else if (rot === 180) {
          normPage.drawPage(embeddedRaw, {
            x: visW,
            y: visH,
            width: rawW,
            height: rawH,
            rotate: degrees(180),
          });
        } else if (rot === 270) {
          normPage.drawPage(embeddedRaw, {
            x: visW,
            y: 0,
            width: rawW,
            height: rawH,
            rotate: degrees(90),
          });
        }
        const normBytes = await normDoc.save({ updateFieldAppearances: false });
        const reloadedNorm = await PDFDocument.load(normBytes, { ignoreEncryption: true });
        uprightSourcePage = reloadedNorm.getPage(0);
      }

      const scaledDocWIn = cropWIn * (pageScalePct / 100);
      const scaledDocHIn = cropHIn * (pageScalePct / 100);
      const tileGrid = settings.tileLargePages
        ? computeTileGrid(
            scaledDocWIn,
            scaledDocHIn,
            paperWIn,
            paperHIn,
            settings.tileOverlapIn,
            effectiveMarginsIn
          )
        : null;

      const paperWPt = paperWIn * 72;
      const paperHPt = paperHIn * 72;

      if (tileGrid && tileGrid.totalTiles > 1) {
        const cropLeftPt = normCrop.x * visW;
        const cropTopYNorm = normCrop.y;
        const cropSpanWPt = normCrop.width * visW;
        const cropSpanHPt = normCrop.height * visH;
        for (let r = 0; r < tileGrid.rows; r++) {
          if (signal.aborted) return null;
          for (let c = 0; c < tileGrid.cols; c++) {
            if (signal.aborted) return null;
            const tileOriginXIn = c * tileGrid.stepW;
            const tileOriginYIn = r * tileGrid.stepH;
            const tileSliceWIn = Math.min(
              tileGrid.printableW,
              Math.max(0.01, scaledDocWIn - tileOriginXIn)
            );
            const tileSliceHIn = Math.min(
              tileGrid.printableH,
              Math.max(0.01, scaledDocHIn - tileOriginYIn)
            );

            const fracX0 = tileOriginXIn / Math.max(0.0001, scaledDocWIn);
            const fracX1 = (tileOriginXIn + tileSliceWIn) / Math.max(0.0001, scaledDocWIn);
            const fracY0 = tileOriginYIn / Math.max(0.0001, scaledDocHIn);
            const fracY1 = (tileOriginYIn + tileSliceHIn) / Math.max(0.0001, scaledDocHIn);

            const clipLeft = cropLeftPt + fracX0 * cropSpanWPt;
            const clipRight = cropLeftPt + fracX1 * cropSpanWPt;
            const topDistFromTop = cropTopYNorm * visH + fracY0 * cropSpanHPt;
            const bottomDistFromTop = cropTopYNorm * visH + fracY1 * cropSpanHPt;
            const clipTop = Math.max(0, visH - topDistFromTop);
            const clipBottom = Math.max(0, visH - bottomDistFromTop);

            const embeddedTile = await outPdf.embedPage(uprightSourcePage, {
              left: clipLeft,
              right: Math.max(clipLeft + 0.5, clipRight),
              bottom: clipBottom,
              top: Math.max(clipBottom + 0.5, clipTop),
            });

            const sheet = outPdf.addPage([paperWPt, paperHPt]);
            const drawWPt = tileSliceWIn * 72;
            const drawHPt = tileSliceHIn * 72;
            const drawXPt = effectiveMarginsIn.left * 72;
            const drawYPt = paperHPt - effectiveMarginsIn.top * 72 - drawHPt;
            sheet.drawPage(embeddedTile, {
              x: drawXPt,
              y: drawYPt,
              width: drawWPt,
              height: drawHPt,
            });
            drawCornerMarksOnPdfPage(
              sheet,
              paperWIn,
              paperHIn,
              drawXPt,
              drawYPt,
              drawWPt,
              drawHPt,
              effectiveMarginsIn,
              true
            );
            if (tileLabelFont) {
              const tileIndex = r * tileGrid.cols + c + 1;
              sheet.drawText(
                `Page ${pageNum} - Tile ${tileIndex}/${tileGrid.totalTiles} (R${r + 1}/C${c + 1})`,
                {
                  x: Math.max(0.12, effectiveMarginsIn.left) * 72,
                  y: Math.max(4, paperHPt - 0.14 * 72),
                  size: 7,
                  font: tileLabelFont,
                  color: rgb(0.39, 0.455, 0.545),
                }
              );
            }
            producedSheetCount += 1;
          }
        }
      } else {
        const embeddedPage = isCropped
          ? await outPdf.embedPage(uprightSourcePage, {
              left: normCrop.x * visW,
              right: Math.max(normCrop.x * visW + 0.5, (normCrop.x + normCrop.width) * visW),
              bottom: Math.max(0, (1 - (normCrop.y + normCrop.height)) * visH),
              top: Math.max(0.5, (1 - normCrop.y) * visH),
            })
          : await outPdf.embedPage(uprightSourcePage);

        const sheet = outPdf.addPage([paperWPt, paperHPt]);
        const drawWPt = scaledDocWIn * 72;
        const drawHPt = scaledDocHIn * 72;
        const { leftIn, topIn } = computePagePlacementOffsetIn(
          scaledDocWIn,
          scaledDocHIn,
          paperWIn,
          paperHIn,
          pagePlacement,
          effectiveMarginsIn
        );
        const drawXPt = leftIn * 72;
        // pdf-lib origin is bottom-left; topIn is measured downward from the top physical edge,
        // so drawYPt = paperHPt - topIn*72 - drawHPt preserves asymmetric top vs. bottom margins.
        const drawYPt = paperHPt - topIn * 72 - drawHPt;
        sheet.drawPage(embeddedPage, {
          x: drawXPt,
          y: drawYPt,
          width: drawWPt,
          height: drawHPt,
        });
        if (settings.bleedMarks) {
          drawCornerMarksOnPdfPage(
            sheet,
            paperWIn,
            paperHIn,
            drawXPt,
            drawYPt,
            drawWPt,
            drawHPt,
            effectiveMarginsIn,
            false
          );
        }
        producedSheetCount += 1;
      }

      await new Promise<void>((r) => window.setTimeout(r, 0));
    }

    if (signal.aborted) return null;
    const pdfBytes = await outPdf.save({ updateFieldAppearances: false });
    return {
      pdfBytes,
      firstPaperWIn,
      firstPaperHIn,
      firstPageScalePct,
      sheetCount: producedSheetCount,
      resolvedNumericDpi,
      usedRaster: false,
    };
  }

  // RASTER NATIVE PRINT PIPELINE (Black & White or Grayscale pixel-filtered output)
  // Flatten annotations (+ printable native /Annots) into the subset PDF first, then render
  // that flattened PDF via PDFium (printing: true) or PDF.js (intent: 'print') before applying
  // the B&W/Grayscale pixel filter — guaranteeing 100% rich-text, superscript/subscript, vector
  // callout, embedded Unicode font, and FPDF_PRINTING parity with vector prints.
  let flattenedRasterSourceBytes = await buildFlattenedSubsetPdfBytes();
  if (!flattenedRasterSourceBytes || signal.aborted) return null;

  if (desktop?.flattenNativeAnnotsForPrint) {
    try {
      const bakedBytes = await desktop.flattenNativeAnnotsForPrint(flattenedRasterSourceBytes);
      if (signal.aborted) return null;
      if (bakedBytes && bakedBytes.byteLength > 0 && bakedBytes !== flattenedRasterSourceBytes) {
        const probeBaked = await PDFDocument.load(bakedBytes, { ignoreEncryption: true });
        if (probeBaked.getPageCount() === targetPages.length) {
          flattenedRasterSourceBytes = bakedBytes;
        }
      }
    } catch (err) {
      console.warn('[HezPDF] flattenNativeAnnotsForPrint in raster pipeline failed:', err);
    }
  }

  const flattenedMetaPdf = await PDFDocument.load(flattenedRasterSourceBytes, {
    ignoreEncryption: true,
  });
  const rasterPageMetas = targetPages.map((_, idx) => {
    const srcPage = flattenedMetaPdf.getPage(idx);
    const info = getPageCropAndVisualSize(srcPage);
    return {
      ...info,
      fullDocWIn: Math.max(0.1, info.visW / 72),
      fullDocHIn: Math.max(0.1, info.visH / 72),
    };
  });

  const rasterRangeSamples = rasterPageMetas.map((m) => ({
    widthIn:
      isRegionMode && settings.printRegion
        ? Math.max(0.05, m.fullDocWIn * settings.printRegion.width)
        : m.fullDocWIn,
    heightIn:
      isRegionMode && settings.printRegion
        ? Math.max(0.05, m.fullDocHIn * settings.printRegion.height)
        : m.fullDocHIn,
  }));
  const rasterLargestRangePageSizeIn = computeLargestRangePageSizeIn(
    rasterRangeSamples,
    settings.orientation,
    settings.autoRotate
  );
  let rasterUniformFitScalePct: number | null = null;
  if (isFitScaleMode && settings.consistentScaleAcrossPages && targetPages.length > 1) {
    const uniformEntries = rasterRangeSamples.map((sample) => {
      const sheet = resolveSheetDimensionsForPageIn(
        sample.widthIn,
        sample.heightIn,
        settings,
        customPaperSizes,
        rasterLargestRangePageSizeIn
      );
      return {
        docWIn: sample.widthIn,
        docHIn: sample.heightIn,
        paperWIn: sheet.paperWIn,
        paperHIn: sheet.paperHIn,
      };
    });
    rasterUniformFitScalePct = computeUniformFitScalePct(
      uniformEntries,
      effectiveMarginsIn,
      settings.scaleMode === 'reduce-to-fit'
    );
  }

  const tempFlatDocKey = `__hez_print_flat_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  let flatPdfiumRegistered = false;
  let tempFlatPdfJsTask: ReturnType<typeof createPdfJsLoadingTask> | null = null;
  let tempFlatPdfJsDoc: PDFDocumentProxy | null = null;

  const ensureTempFlatPdfJsDoc = async (): Promise<PDFDocumentProxy | null> => {
    if (tempFlatPdfJsDoc) return tempFlatPdfJsDoc;
    if (signal.aborted) return null;
    tempFlatPdfJsTask = createPdfJsLoadingTask(flattenedRasterSourceBytes);
    tempFlatPdfJsDoc = await tempFlatPdfJsTask.promise;
    return tempFlatPdfJsDoc;
  };

  const detectNormCropForFlattenedPage = async (
    flatPageNum: number,
    visW: number,
    visH: number,
    fullDocWIn: number,
    fullDocHIn: number
  ): Promise<NormRect> => {
    if (isRegionMode && settings.printRegion) {
      return {
        x: settings.printRegion.x,
        y: settings.printRegion.y,
        width: settings.printRegion.width,
        height: settings.printRegion.height,
      };
    }
    if (!settings.fitToContent) {
      return { x: 0, y: 0, width: 1, height: 1 };
    }
    const detectCanvas = document.createElement('canvas');
    let ownedFlatPage: PDFPageProxy | null = null;
    try {
      const detectScale = Math.min(2.0, 1600 / Math.max(1, visW, visH));
      const targetW = Math.max(1, Math.round(visW * detectScale));
      const targetH = Math.max(1, Math.round(visH * detectScale));
      detectCanvas.width = targetW;
      detectCanvas.height = targetH;
      const dCtx = detectCanvas.getContext('2d', { willReadFrequently: true });
      if (dCtx) {
        dCtx.fillStyle = '#ffffff';
        dCtx.fillRect(0, 0, detectCanvas.width, detectCanvas.height);

        const renderedViaPdfium = flatPdfiumRegistered
          ? Boolean(
              await renderPrintPageViaPdfiumToCanvas({
                docKey: tempFlatDocKey,
                docRevision: 1,
                pageNumber: flatPageNum,
                fullWidthPx: targetW,
                fullHeightPx: targetH,
                targetCanvas: detectCanvas,
                targetCtx: dCtx,
                canvasW: detectCanvas.width,
                canvasH: detectCanvas.height,
                willReadFrequently: true,
                tier: 'l2',
                printing: true,
                isCancelled: () => signal.aborted,
              })
            )
          : false;

        if (!renderedViaPdfium && !signal.aborted) {
          const fallbackDoc = await ensureTempFlatPdfJsDoc();
          if (fallbackDoc && !signal.aborted) {
            ownedFlatPage = await fallbackDoc.getPage(flatPageNum);
            if (!signal.aborted) {
              const detectVp = ownedFlatPage.getViewport({ scale: detectScale });
              detectCanvas.width = Math.max(1, Math.round(detectVp.width));
              detectCanvas.height = Math.max(1, Math.round(detectVp.height));
              dCtx.fillStyle = '#ffffff';
              dCtx.fillRect(0, 0, detectCanvas.width, detectCanvas.height);
              const dTask = ownedFlatPage.render({
                canvas: detectCanvas,
                canvasContext: dCtx,
                viewport: detectVp,
                intent: 'print',
              });
              await dTask.promise;
            }
          }
        }

        if (!signal.aborted) {
          const detected = detectInkBoundingBoxNorm(detectCanvas, fullDocWIn, fullDocHIn);
          if (detected) {
            return detected;
          }
        }
      }
    } finally {
      detectCanvas.width = 0;
      detectCanvas.height = 0;
      if (ownedFlatPage) {
        try {
          ownedFlatPage.cleanup();
        } catch {
          // ignore cleanup errors
        }
      }
    }
    return { x: 0, y: 0, width: 1, height: 1 };
  };

  const rasterDesiredScale = resolvedNumericDpi / 72;
  const outPdf = await PDFDocument.create();
  const tileLabelFont = settings.tileLargePages
    ? await outPdf.embedFont(StandardFonts.Courier)
    : null;

  try {
    if (pageRenderCache.isPdfiumAvailable() && desktop?.registerPdfDocBytes) {
      flatPdfiumRegistered = await pageRenderCache.registerPdfiumDocument({
        docKey: tempFlatDocKey,
        revision: 1,
        bytes: flattenedRasterSourceBytes,
        useDiskPath: false,
      });
    }

    for (let i = 0; i < targetPages.length; i++) {
      if (signal.aborted) return null;
      const pageNum = targetPages[i];
      const flatPageNum = i + 1;
      onProgress?.({ current: i + 1, total: targetPages.length });

      const { visW, visH, fullDocWIn, fullDocHIn } = rasterPageMetas[i];
      let flatPdfJsPage: PDFPageProxy | null = null;
      const canvas = document.createElement('canvas');
      try {
        const normCrop = await detectNormCropForFlattenedPage(
          flatPageNum,
          visW,
          visH,
          fullDocWIn,
          fullDocHIn
        );
        if (signal.aborted) return null;

        const isCropped =
          normCrop.x > 0.001 ||
          normCrop.y > 0.001 ||
          normCrop.width < 0.999 ||
          normCrop.height < 0.999;

        const cropWIn = Math.max(0.05, fullDocWIn * normCrop.width);
        const cropHIn = Math.max(0.05, fullDocHIn * normCrop.height);
        const cropWidthPt = Math.max(1, visW * normCrop.width);
        const cropHeightPt = Math.max(1, visH * normCrop.height);

        const { paperWIn, paperHIn } = resolveSheetDimensionsForPageIn(
          cropWIn,
          cropHIn,
          settings,
          customPaperSizes,
          rasterLargestRangePageSizeIn
        );
        const pageScalePct = resolvePageEffectiveScalePct(
          cropWIn,
          cropHIn,
          paperWIn,
          paperHIn,
          settings,
          effectiveMarginsIn,
          rasterUniformFitScalePct
        );

        if (producedSheetCount === 0) {
          firstPaperWIn = paperWIn;
          firstPaperHIn = paperHIn;
          firstPageScalePct = pageScalePct;
        }

        const maxCropSidePt = Math.max(1, cropWidthPt, cropHeightPt);
        const cropAreaPt = Math.max(1, cropWidthPt * cropHeightPt);
        const renderScale = Math.min(
          rasterDesiredScale,
          MAX_SIDE_PX / maxCropSidePt,
          Math.sqrt(MAX_CANVAS_PIXELS / cropAreaPt)
        );

        const fullScaledW = visW * renderScale;
        const fullScaledH = visH * renderScale;
        const originXPx = isCropped ? normCrop.x * fullScaledW : 0;
        const originYPx = isCropped ? normCrop.y * fullScaledH : 0;

        canvas.width = Math.max(1, Math.round(isCropped ? cropWidthPt * renderScale : fullScaledW));
        canvas.height = Math.max(1, Math.round(isCropped ? cropHeightPt * renderScale : fullScaledH));
        const ctx = canvas.getContext('2d', { willReadFrequently: settings.blackAndWhite });
        if (!ctx) continue;

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        let renderedFlattenedPage = false;
        if (flatPdfiumRegistered) {
          const fullW = Math.max(1, Math.round(fullScaledW));
          const fullH = Math.max(1, Math.round(fullScaledH));
          const clipX = isCropped ? Math.max(0, Math.min(fullW - 1, Math.floor(originXPx))) : 0;
          const clipY = isCropped ? Math.max(0, Math.min(fullH - 1, Math.floor(originYPx))) : 0;
          const clipRight = isCropped ? Math.min(fullW, Math.ceil(originXPx + canvas.width)) : fullW;
          const clipBottom = isCropped
            ? Math.min(fullH, Math.ceil(originYPx + canvas.height))
            : fullH;
          const clipW = Math.max(1, clipRight - clipX);
          const clipH = Math.max(1, clipBottom - clipY);

          renderedFlattenedPage = Boolean(
            await renderPrintPageViaPdfiumToCanvas({
              docKey: tempFlatDocKey,
              docRevision: 1,
              pageNumber: flatPageNum,
              fullWidthPx: fullW,
              fullHeightPx: fullH,
              ...(isCropped
                ? {
                    clip: {
                      x: clipX,
                      y: clipY,
                      w: clipW,
                      h: clipH,
                      dstX: clipX - originXPx,
                      dstY: clipY - originYPx,
                      dstW: clipW,
                      dstH: clipH,
                    },
                  }
                : {}),
              targetCanvas: canvas,
              targetCtx: ctx,
              canvasW: canvas.width,
              canvasH: canvas.height,
              willReadFrequently: settings.blackAndWhite,
              tier: 'fg',
              printing: true,
              isCancelled: () => signal.aborted,
            })
          );
        }

        if (!renderedFlattenedPage && !signal.aborted) {
          const fallbackDoc = await ensureTempFlatPdfJsDoc();
          if (!fallbackDoc || signal.aborted) return null;
          flatPdfJsPage = await fallbackDoc.getPage(flatPageNum);
          if (signal.aborted) return null;

          const vp = isCropped
            ? flatPdfJsPage.getViewport({
                scale: renderScale,
                offsetX: -originXPx,
                offsetY: -originYPx,
              })
            : flatPdfJsPage.getViewport({ scale: renderScale });

          if (!isCropped) {
            canvas.width = Math.max(1, Math.round(vp.width));
            canvas.height = Math.max(1, Math.round(vp.height));
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
          }

          const renderTask = flatPdfJsPage.render({
            canvas,
            canvasContext: ctx,
            viewport: vp,
            intent: 'print',
          });
          const onAbortRender = () => {
            try {
              renderTask.cancel();
            } catch {
              // ignore
            }
          };
          signal.addEventListener('abort', onAbortRender, { once: true });
          try {
            await renderTask.promise;
          } catch (renderErr: unknown) {
            if (
              signal.aborted ||
              (renderErr instanceof Error && renderErr.name === 'RenderingCancelledException')
            ) {
              return null;
            }
            throw renderErr;
          } finally {
            signal.removeEventListener('abort', onAbortRender);
          }
        }

        if (signal.aborted) return null;

        if (settings.blackAndWhite) {
          applyHighContrastBlackAndWhitePass(canvas, 228);
        } else if (settings.grayscale) {
          ctx.save();
          ctx.globalCompositeOperation = 'saturation';
          ctx.fillStyle = '#808080';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.restore();
        }

        const scaledDocWIn = cropWIn * (pageScalePct / 100);
        const scaledDocHIn = cropHIn * (pageScalePct / 100);
        const tileGrid = settings.tileLargePages
          ? computeTileGrid(
              scaledDocWIn,
              scaledDocHIn,
              paperWIn,
              paperHIn,
              settings.tileOverlapIn,
              effectiveMarginsIn
            )
          : null;
        const paperWPt = paperWIn * 72;
        const paperHPt = paperHIn * 72;

        if (tileGrid && tileGrid.totalTiles > 1) {
          for (let r = 0; r < tileGrid.rows; r++) {
            if (signal.aborted) return null;
            for (let c = 0; c < tileGrid.cols; c++) {
              if (signal.aborted) return null;
              const tileOriginXIn = c * tileGrid.stepW;
              const tileOriginYIn = r * tileGrid.stepH;
              const tileSliceWIn = Math.min(
                tileGrid.printableW,
                Math.max(0.01, scaledDocWIn - tileOriginXIn)
              );
              const tileSliceHIn = Math.min(
                tileGrid.printableH,
                Math.max(0.01, scaledDocHIn - tileOriginYIn)
              );
              const sx = Math.max(
                0,
                Math.min(
                  canvas.width - 1,
                  Math.round((tileOriginXIn / scaledDocWIn) * canvas.width)
                )
              );
              const sy = Math.max(
                0,
                Math.min(
                  canvas.height - 1,
                  Math.round((tileOriginYIn / scaledDocHIn) * canvas.height)
                )
              );
              const sw = Math.max(
                1,
                Math.min(
                  canvas.width - sx,
                  Math.round((tileSliceWIn / scaledDocWIn) * canvas.width)
                )
              );
              const sh = Math.max(
                1,
                Math.min(
                  canvas.height - sy,
                  Math.round((tileSliceHIn / scaledDocHIn) * canvas.height)
                )
              );

              const tileCanvas = document.createElement('canvas');
              try {
                tileCanvas.width = sw;
                tileCanvas.height = sh;
                const tCtx = tileCanvas.getContext('2d');
                if (!tCtx) continue;
                tCtx.fillStyle = '#ffffff';
                tCtx.fillRect(0, 0, sw, sh);
                tCtx.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);

                const tileBlob = await new Promise<Blob | null>((res) =>
                  tileCanvas.toBlob(res, 'image/png')
                );
                if (signal.aborted || !tileBlob) return null;
                const pngBytes = new Uint8Array(await tileBlob.arrayBuffer());
                const embeddedPng = await outPdf.embedPng(pngBytes);
                const sheet = outPdf.addPage([paperWPt, paperHPt]);
                const drawWPt = tileSliceWIn * 72;
                const drawHPt = tileSliceHIn * 72;
                const drawXPt = effectiveMarginsIn.left * 72;
                const drawYPt = paperHPt - effectiveMarginsIn.top * 72 - drawHPt;
                sheet.drawImage(embeddedPng, {
                  x: drawXPt,
                  y: drawYPt,
                  width: drawWPt,
                  height: drawHPt,
                });
                drawCornerMarksOnPdfPage(
                  sheet,
                  paperWIn,
                  paperHIn,
                  drawXPt,
                  drawYPt,
                  drawWPt,
                  drawHPt,
                  effectiveMarginsIn,
                  true
                );
                if (tileLabelFont) {
                  const tileIndex = r * tileGrid.cols + c + 1;
                  sheet.drawText(
                    `Page ${pageNum} - Tile ${tileIndex}/${tileGrid.totalTiles} (R${r + 1}/C${c + 1})`,
                    {
                      x: Math.max(0.12, effectiveMarginsIn.left) * 72,
                      y: Math.max(4, paperHPt - 0.14 * 72),
                      size: 7,
                      font: tileLabelFont,
                      color: rgb(0.39, 0.455, 0.545),
                    }
                  );
                }
                producedSheetCount += 1;
              } finally {
                tileCanvas.width = 0;
                tileCanvas.height = 0;
              }
            }
          }
        } else {
          const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'));
          if (signal.aborted || !blob) return null;
          const pngBytes = new Uint8Array(await blob.arrayBuffer());
          const embeddedPng = await outPdf.embedPng(pngBytes);
          const sheet = outPdf.addPage([paperWPt, paperHPt]);
          const drawWPt = scaledDocWIn * 72;
          const drawHPt = scaledDocHIn * 72;
          const { leftIn, topIn } = computePagePlacementOffsetIn(
            scaledDocWIn,
            scaledDocHIn,
            paperWIn,
            paperHIn,
            pagePlacement,
            effectiveMarginsIn
          );
          const drawXPt = leftIn * 72;
          const drawYPt = paperHPt - topIn * 72 - drawHPt;
          sheet.drawImage(embeddedPng, {
            x: drawXPt,
            y: drawYPt,
            width: drawWPt,
            height: drawHPt,
          });
          if (settings.bleedMarks) {
            drawCornerMarksOnPdfPage(
              sheet,
              paperWIn,
              paperHIn,
              drawXPt,
              drawYPt,
              drawWPt,
              drawHPt,
              effectiveMarginsIn,
              false
            );
          }
          producedSheetCount += 1;
        }
      } finally {
        canvas.width = 0;
        canvas.height = 0;
        if (flatPdfJsPage) {
          try {
            flatPdfJsPage.cleanup();
          } catch {
            // ignore cleanup errors
          }
        }
      }

      if (signal.aborted) return null;
      await new Promise<void>((r) => window.setTimeout(r, 0));
    }
  } finally {
    if (flatPdfiumRegistered) {
      pageRenderCache.unregisterPdfiumDocument(tempFlatDocKey);
    }
    if (tempFlatPdfJsDoc) {
      try {
        await tempFlatPdfJsDoc.destroy();
      } catch {
        // ignore
      }
    }
    if (tempFlatPdfJsTask) {
      try {
        await tempFlatPdfJsTask.destroy();
      } catch {
        // ignore
      }
    }
  }

  if (signal.aborted) return null;
  const pdfBytes = await outPdf.save({ updateFieldAppearances: false });
  return {
    pdfBytes,
    firstPaperWIn,
    firstPaperHIn,
    firstPageScalePct,
    sheetCount: producedSheetCount,
    resolvedNumericDpi,
    usedRaster: true,
  };
}
