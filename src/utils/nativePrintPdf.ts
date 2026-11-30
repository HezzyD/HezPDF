import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { degrees, PDFDict, PDFDocument, PDFName, rgb, StandardFonts } from 'pdf-lib';
import type {
  DistanceScale,
  MeasureSettings,
  PdfAnnotation,
  PrintCustomPaperSize,
  PrintSettings,
} from '../types/pdf';
import { flattenAnnotationsToPdf } from './pdfOperations';
import { drawAnnotationsOnThumbnailCanvas } from './thumbnailAnnotations';
import {
  applyHighContrastBlackAndWhitePass,
  computeEffectiveScalePct,
  computeTileGrid,
  detectInkBoundingBoxNorm,
  filterAnnotationsForPrintWhat,
  getSafePrinterMarginIn,
  resolvePrintPaperDimensionsIn,
  type NormRect,
} from '../components/PrintStudioModal';

const MAX_SIDE_PX = 12288;
const MAX_CANVAS_PIXELS = 200_000_000;

const HELVETICA_TO_ARIAL_FONT_MAP: Record<string, string> = {
  Helvetica: 'Arial',
  'Helvetica-Bold': 'Arial-BoldMT',
  'Helvetica-Oblique': 'Arial-ItalicMT',
  'Helvetica-BoldOblique': 'Arial-BoldItalicMT',
};

/**
 * Replaces unembedded Standard-14 Helvetica /Font dictionaries with metric-identical
 * Arial TrueType names so Windows GDI printer drivers render crisp Arial instead of
 * substituting Courier. Leaves embedded font subsets untouched.
 */
function remapUnembeddedHelveticaToArial(pdfDoc: PDFDocument): number {
  const { context } = pdfDoc;
  const typeKey = PDFName.of('Type');
  const fontVal = PDFName.of('Font');
  const subtypeKey = PDFName.of('Subtype');
  const type1Val = PDFName.of('Type1');
  const trueTypeVal = PDFName.of('TrueType');
  const baseFontKey = PDFName.of('BaseFont');
  const fontDescKey = PDFName.of('FontDescriptor');
  const fontNameKey = PDFName.of('FontName');
  const fontFileKeys = [
    PDFName.of('FontFile'),
    PDFName.of('FontFile2'),
    PDFName.of('FontFile3'),
  ];
  const visited = new Set<PDFDict>();
  let remappedCount = 0;

  const inspectDict = (dict: PDFDict) => {
    if (visited.has(dict)) return;
    visited.add(dict);

    const typeObj = context.lookup(dict.get(typeKey));
    const subtypeObj = context.lookup(dict.get(subtypeKey));
    const baseFontObj = context.lookup(dict.get(baseFontKey));

    const isFontDict =
      typeObj === fontVal ||
      (baseFontObj instanceof PDFName &&
        (subtypeObj === type1Val || subtypeObj === trueTypeVal));

    if (isFontDict && baseFontObj instanceof PDFName) {
      const baseFontName = baseFontObj.decodeText();
      const mappedArial = HELVETICA_TO_ARIAL_FONT_MAP[baseFontName];
      if (mappedArial && (subtypeObj === type1Val || subtypeObj === trueTypeVal || !subtypeObj)) {
        const descObj = context.lookup(dict.get(fontDescKey));
        const descDict = descObj instanceof PDFDict ? descObj : null;
        const isEmbedded = Boolean(
          descDict && fontFileKeys.some((k) => descDict.has(k))
        );
        if (!isEmbedded) {
          dict.set(baseFontKey, PDFName.of(mappedArial));
          if (subtypeObj === type1Val) {
            dict.set(subtypeKey, trueTypeVal);
          }
          if (descDict) {
            const descFontName = context.lookup(descDict.get(fontNameKey));
            if (
              descFontName instanceof PDFName &&
              descFontName.decodeText() === baseFontName
            ) {
              descDict.set(fontNameKey, PDFName.of(mappedArial));
            }
          }
          remappedCount += 1;
        }
      }
    }

    // Also inspect any inline child PDFDicts (e.g. inline /Resources -> /Font dicts)
    for (const [, val] of dict.entries()) {
      if (val instanceof PDFDict) {
        inspectDict(val);
      }
    }
  };

  for (const [, obj] of context.enumerateIndirectObjects()) {
    if (obj instanceof PDFDict) {
      inspectDict(obj);
    }
  }

  return remappedCount;
}

export interface BuildNativePrintPdfOptions {
  pdfDoc: PDFDocumentProxy;
  workingPdfBytes: Uint8Array;
  targetPages: number[];
  settings: PrintSettings;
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
  marginIn: number,
  isTile: boolean
): void {
  const markLen = 0.18 * 72;
  const paperWPt = paperWIn * 72;
  const paperHPt = paperHIn * 72;
  const color = isTile ? rgb(0.2, 0.255, 0.333) : rgb(0, 0, 0);
  const thickness = isTile ? 0.6 : 0.75;
  const x0 = isTile
    ? marginIn * 72
    : Math.max(0.15 * 72, Math.min(paperWPt - markLen, drawXPt));
  const x1 = isTile
    ? Math.min(paperWPt - marginIn * 72, drawXPt + drawWPt)
    : Math.min(paperWPt - 0.15 * 72, Math.max(markLen, drawXPt + drawWPt));
  const y0 = isTile
    ? Math.max(marginIn * 72, drawYPt)
    : Math.max(0.15 * 72, Math.min(paperHPt - markLen, drawYPt));
  const y1 = isTile
    ? paperHPt - marginIn * 72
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
    targetPages,
    settings,
    customPaperSizes,
    annotations,
    measureSettings,
    distanceScale,
    virtualWindow,
    signal,
    onProgress,
  } = options;

  const isRegionMode = Boolean(settings.scope === 'region' && settings.printRegion);
  const effectiveScalePct = computeEffectiveScalePct(settings);
  const marginIn = getSafePrinterMarginIn(settings.printerMarginIn);

  const resolvedNumericDpi =
    settings.printAsImageDpi === 'auto'
      ? targetPages.length <= 10
        ? 300
        : targetPages.length <= 30
        ? 240
        : 150
      : settings.printAsImageDpi;

  const useRasterPipeline = Boolean(settings.blackAndWhite || settings.grayscale);

  const detectNormCropForPage = async (
    page: PDFPageProxy,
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
    try {
      const detectScale = Math.min(1.5, 900 / Math.max(1, baseVp.width, baseVp.height));
      const detectVp = page.getViewport({ scale: detectScale });
      detectCanvas.width = Math.max(1, Math.round(detectVp.width));
      detectCanvas.height = Math.max(1, Math.round(detectVp.height));
      const dCtx = detectCanvas.getContext('2d', { willReadFrequently: true });
      if (dCtx) {
        dCtx.fillStyle = '#ffffff';
        dCtx.fillRect(0, 0, detectCanvas.width, detectCanvas.height);
        if (shouldRenderPdfPage) {
          const dTask = page.render({
            canvas: detectCanvas,
            canvasContext: dCtx,
            viewport: detectVp,
          });
          await dTask.promise;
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
    }
    return { x: 0, y: 0, width: 1, height: 1 };
  };

  let firstPaperWIn = 8.5;
  let firstPaperHIn = 11;
  let producedSheetCount = 0;

  if (!useRasterPipeline) {
    // TRUE VECTOR PIPELINE
    const baseSrcPdf = await PDFDocument.load(workingPdfBytes, { ignoreEncryption: true });
    const subsetPdf = await PDFDocument.create();
    const remappedAnnots: PdfAnnotation[] = [];

    for (let idx = 0; idx < targetPages.length; idx++) {
      if (signal.aborted) return null;
      const pageNum = targetPages[idx];
      const pageAnnots = annotations.filter((a) => a.pageNumber === pageNum);
      const { shouldRenderPdfPage, filteredAnnotations } = filterAnnotationsForPrintWhat(
        pageAnnots,
        settings.printWhat
      );

      if (shouldRenderPdfPage) {
        const [copiedPage] = await subsetPdf.copyPages(baseSrcPdf, [pageNum - 1]);
        subsetPdf.addPage(copiedPage);
      } else {
        const srcP = baseSrcPdf.getPage(pageNum - 1);
        const { visW, visH } = getPageCropAndVisualSize(srcP);
        const blankPage = subsetPdf.addPage([visW, visH]);
        // Draw explicit white page background so pdf-lib always has a valid Contents stream for embedPage
        blankPage.drawRectangle({ x: 0, y: 0, width: visW, height: visH, color: rgb(1, 1, 1) });
      }

      for (const ann of filteredAnnotations) {
        remappedAnnots.push({ ...ann, pageNumber: idx + 1 });
      }
    }

    if (signal.aborted) return null;

    let vectorSourceBytes = await subsetPdf.save();
    if (remappedAnnots.length > 0) {
      vectorSourceBytes = await flattenAnnotationsToPdf(
        vectorSourceBytes,
        remappedAnnots,
        measureSettings
      );
    }

    if (signal.aborted) return null;

    const isDirectPassThrough =
      !isRegionMode &&
      !settings.fitToContent &&
      settings.paperSizeId === 'match-pdf' &&
      Math.abs(effectiveScalePct - 100) < 0.0005 &&
      !settings.tileLargePages &&
      !settings.bleedMarks &&
      settings.orientation === 'auto';

    const readySrcPdf = await PDFDocument.load(vectorSourceBytes, { ignoreEncryption: true });
    const remappedSourceFonts = remapUnembeddedHelveticaToArial(readySrcPdf);

    if (isDirectPassThrough) {
      const firstPageObj = readySrcPdf.getPage(0);
      const { visW, visH } = getPageCropAndVisualSize(firstPageObj);
      firstPaperWIn = Math.max(0.1, visW / 72);
      firstPaperHIn = Math.max(0.1, visH / 72);
      const finalDirectBytes =
        remappedSourceFonts > 0 ? await readySrcPdf.save() : vectorSourceBytes;
      onProgress?.({ current: targetPages.length, total: targetPages.length });
      return {
        pdfBytes: finalDirectBytes,
        firstPaperWIn,
        firstPaperHIn,
        sheetCount: targetPages.length,
        resolvedNumericDpi,
        usedRaster: false,
      };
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
      const { cropX, cropY, rawW, rawH, rot, visW, visH, hasNonZeroCropOffset } =
        getPageCropAndVisualSize(srcPage);
      const fullDocWIn = visW / 72;
      const fullDocHIn = visH / 72;

      let normCrop: NormRect = { x: 0, y: 0, width: 1, height: 1 };
      if (isRegionMode && settings.printRegion) {
        normCrop = {
          x: settings.printRegion.x,
          y: settings.printRegion.y,
          width: settings.printRegion.width,
          height: settings.printRegion.height,
        };
      } else if (settings.fitToContent) {
        let pageProxy: PDFPageProxy | null = null;
        try {
          pageProxy = await pdfDoc.getPage(pageNum);
          const baseVp = pageProxy.getViewport({ scale: 1 });
          const pageAnnots = annotations.filter((a) => a.pageNumber === pageNum);
          const { shouldRenderPdfPage, filteredAnnotations } = filterAnnotationsForPrintWhat(
            pageAnnots,
            settings.printWhat
          );
          normCrop = await detectNormCropForPage(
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

      if (signal.aborted) return null;

      const isCropped =
        normCrop.x > 0.001 ||
        normCrop.y > 0.001 ||
        normCrop.width < 0.999 ||
        normCrop.height < 0.999;

      const cropWIn = Math.max(0.05, fullDocWIn * normCrop.width);
      const cropHIn = Math.max(0.05, fullDocHIn * normCrop.height);
      const { paperWIn, paperHIn } = resolvePrintPaperDimensionsIn(
        cropWIn,
        cropHIn,
        settings.paperSizeId,
        customPaperSizes,
        settings.orientation,
        settings.autoRotate
      );

      if (producedSheetCount === 0) {
        firstPaperWIn = paperWIn;
        firstPaperHIn = paperHIn;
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
        const normBytes = await normDoc.save();
        const reloadedNorm = await PDFDocument.load(normBytes, { ignoreEncryption: true });
        uprightSourcePage = reloadedNorm.getPage(0);
      }

      const scaledDocWIn = cropWIn * (effectiveScalePct / 100);
      const scaledDocHIn = cropHIn * (effectiveScalePct / 100);
      const tileGrid = settings.tileLargePages
        ? computeTileGrid(
            scaledDocWIn,
            scaledDocHIn,
            paperWIn,
            paperHIn,
            settings.tileOverlapIn,
            marginIn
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
            const drawXPt = marginIn * 72;
            const drawYPt = paperHPt - marginIn * 72 - drawHPt;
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
              marginIn,
              true
            );
            if (tileLabelFont) {
              const tileIndex = r * tileGrid.cols + c + 1;
              sheet.drawText(
                `Page ${pageNum} - Tile ${tileIndex}/${tileGrid.totalTiles} (R${r + 1}/C${c + 1})`,
                {
                  x: Math.max(0.12, marginIn) * 72,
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
        const drawXPt = settings.autoCenter ? (paperWPt - drawWPt) / 2 : 0;
        const drawYPt = settings.autoCenter ? (paperHPt - drawHPt) / 2 : paperHPt - drawHPt;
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
            marginIn,
            false
          );
        }
        producedSheetCount += 1;
      }

      await new Promise<void>((r) => window.setTimeout(r, 0));
    }

    if (signal.aborted) return null;
    remapUnembeddedHelveticaToArial(outPdf);
    const pdfBytes = await outPdf.save();
    return {
      pdfBytes,
      firstPaperWIn,
      firstPaperHIn,
      sheetCount: producedSheetCount,
      resolvedNumericDpi,
      usedRaster: false,
    };
  }

  // RASTER NATIVE PRINT PIPELINE (Black & White or Grayscale pixel-filtered output)
  const rasterDesiredScale = resolvedNumericDpi / 72;
  const outPdf = await PDFDocument.create();
  const tileLabelFont = settings.tileLargePages
    ? await outPdf.embedFont(StandardFonts.Courier)
    : null;

  for (let i = 0; i < targetPages.length; i++) {
    if (signal.aborted) return null;
    const pageNum = targetPages[i];
    onProgress?.({ current: i + 1, total: targetPages.length });

    let page: PDFPageProxy | null = null;
    const canvas = document.createElement('canvas');
    try {
      page = await pdfDoc.getPage(pageNum);
      if (signal.aborted) return null;

      const baseVp = page.getViewport({ scale: 1 });
      const fullDocWIn = Math.max(0.1, baseVp.width / 72);
      const fullDocHIn = Math.max(0.1, baseVp.height / 72);

      const pageAnnots = annotations.filter((a) => a.pageNumber === pageNum);
      const { shouldRenderPdfPage, filteredAnnotations } = filterAnnotationsForPrintWhat(
        pageAnnots,
        settings.printWhat
      );

      const normCrop = await detectNormCropForPage(
        page,
        baseVp,
        fullDocWIn,
        fullDocHIn,
        shouldRenderPdfPage,
        filteredAnnotations
      );
      if (signal.aborted) return null;

      const isCropped =
        normCrop.x > 0.001 ||
        normCrop.y > 0.001 ||
        normCrop.width < 0.999 ||
        normCrop.height < 0.999;

      const cropWIn = Math.max(0.05, fullDocWIn * normCrop.width);
      const cropHIn = Math.max(0.05, fullDocHIn * normCrop.height);
      const cropWidthPt = Math.max(1, baseVp.width * normCrop.width);
      const cropHeightPt = Math.max(1, baseVp.height * normCrop.height);

      const { paperWIn, paperHIn } = resolvePrintPaperDimensionsIn(
        cropWIn,
        cropHIn,
        settings.paperSizeId,
        customPaperSizes,
        settings.orientation,
        settings.autoRotate
      );

      if (producedSheetCount === 0) {
        firstPaperWIn = paperWIn;
        firstPaperHIn = paperHIn;
      }

      const maxCropSidePt = Math.max(1, cropWidthPt, cropHeightPt);
      const cropAreaPt = Math.max(1, cropWidthPt * cropHeightPt);
      const renderScale = Math.min(
        rasterDesiredScale,
        MAX_SIDE_PX / maxCropSidePt,
        Math.sqrt(MAX_CANVAS_PIXELS / cropAreaPt)
      );

      const fullScaledW = baseVp.width * renderScale;
      const fullScaledH = baseVp.height * renderScale;
      const originXPx = isCropped ? normCrop.x * fullScaledW : 0;
      const originYPx = isCropped ? normCrop.y * fullScaledH : 0;

      const vp = isCropped
        ? page.getViewport({
            scale: renderScale,
            offsetX: -originXPx,
            offsetY: -originYPx,
          })
        : page.getViewport({ scale: renderScale });

      canvas.width = Math.max(1, Math.round(isCropped ? cropWidthPt * renderScale : vp.width));
      canvas.height = Math.max(1, Math.round(isCropped ? cropHeightPt * renderScale : vp.height));
      const ctx = canvas.getContext('2d', { willReadFrequently: settings.blackAndWhite });
      if (!ctx) continue;

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      if (shouldRenderPdfPage) {
        const renderTask = page.render({ canvas, canvasContext: ctx, viewport: vp });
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

      if (filteredAnnotations.length > 0) {
        if (isCropped) {
          ctx.save();
          ctx.translate(-originXPx, -originYPx);
          await drawAnnotationsOnThumbnailCanvas({
            ctx,
            pageAnnotations: filteredAnnotations,
            canvasWidth: fullScaledW,
            canvasHeight: fullScaledH,
            baseWidthPt: baseVp.width,
            baseHeightPt: baseVp.height,
            measureSettings,
            distanceScale,
          });
          ctx.restore();
        } else {
          await drawAnnotationsOnThumbnailCanvas({
            ctx,
            pageAnnotations: filteredAnnotations,
            canvasWidth: canvas.width,
            canvasHeight: canvas.height,
            baseWidthPt: baseVp.width,
            baseHeightPt: baseVp.height,
            measureSettings,
            distanceScale,
          });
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

      const scaledDocWIn = cropWIn * (effectiveScalePct / 100);
      const scaledDocHIn = cropHIn * (effectiveScalePct / 100);
      const tileGrid = settings.tileLargePages
        ? computeTileGrid(
            scaledDocWIn,
            scaledDocHIn,
            paperWIn,
            paperHIn,
            settings.tileOverlapIn,
            marginIn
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
              const drawXPt = marginIn * 72;
              const drawYPt = paperHPt - marginIn * 72 - drawHPt;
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
                marginIn,
                true
              );
              if (tileLabelFont) {
                const tileIndex = r * tileGrid.cols + c + 1;
                sheet.drawText(
                  `Page ${pageNum} - Tile ${tileIndex}/${tileGrid.totalTiles} (R${r + 1}/C${c + 1})`,
                  {
                    x: Math.max(0.12, marginIn) * 72,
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
        const drawXPt = settings.autoCenter ? (paperWPt - drawWPt) / 2 : 0;
        const drawYPt = settings.autoCenter ? (paperHPt - drawHPt) / 2 : paperHPt - drawHPt;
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
            marginIn,
            false
          );
        }
        producedSheetCount += 1;
      }
    } finally {
      canvas.width = 0;
      canvas.height = 0;
      if (page && (pageNum < virtualWindow.start || pageNum > virtualWindow.end)) {
        try {
          page.cleanup();
        } catch {
          // ignore cleanup errors
        }
      }
    }

    if (signal.aborted) return null;
    await new Promise<void>((r) => window.setTimeout(r, 0));
  }

  if (signal.aborted) return null;
  const pdfBytes = await outPdf.save();
  return {
    pdfBytes,
    firstPaperWIn,
    firstPaperHIn,
    sheetCount: producedSheetCount,
    resolvedNumericDpi,
    usedRaster: true,
  };
}
