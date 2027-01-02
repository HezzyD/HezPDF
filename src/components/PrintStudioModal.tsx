import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import {
  AlertTriangle,
  ArrowLeft,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Crop,
  FileText,
  FlipHorizontal2,
  History,
  Info,
  Loader2,
  Maximize2,
  Minus,
  MoveHorizontal,
  Pencil,
  Plus,
  Printer,
  RotateCcw,
  Scan,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  DistanceScale,
  DocumentPrintMarginSettings,
  MeasureSettings,
  NamedPrintPreset,
  PageDimension,
  PageQueue,
  PdfAnnotation,
  PrintCustomPaperSize,
  PrintHistoryEntry,
  PrintMarginSidesIn,
  PrintOrientationMode,
  PrintPagePlacement,
  PrintRegionNorm,
  PrintScanPageClass,
  PrintSettings,
  PrintSubsetMode,
  PrintWhatMode,
} from '../types/pdf';
import {
  type ActivePrinterMarginInfo,
  DEFAULT_DOCUMENT_PRINT_MARGIN_SETTINGS,
  DEFAULT_PRINTABLE_MARGIN_IN,
  formatPrintMarginsSummary,
  resolveCustomMarginsForSwitch,
  resolveEffectivePrintMarginsIn,
  resolvePrinterDetectedMarginsIn,
  saveCachedPrinterMarginInfo,
} from '../utils/printMarginSettings';
import { PrintMarginInputsGrid } from './PrintMarginInputsGrid';
import {
  BUILTIN_PRINT_PAPER_SIZES,
  type PrintAsImageRememberScope,
  getEffectivePrintAsImagePreference,
  loadCustomPrintPaperSizes,
  loadLastUsedPrintSettings,
  loadNamedPrintPresets,
  loadPrintDefaults,
  saveCustomPrintPaperSizes,
  saveNamedPrintPresets,
  savePrintDefaults,
  updatePrintAsImagePreference,
} from '../utils/settingsPersistence';
import { formatPageRange, normalizeQueuePages } from '../utils/pageQueues';
import { parsePageRange } from '../utils/pdfOperations';
import { pageRenderCache } from '../utils/pageRenderCache';
import { drawAnnotationsOnThumbnailCanvas } from '../utils/thumbnailAnnotations';
import { isFormFieldType } from '../utils/styleCapabilities';
import { OverlayPortal } from '../utils/uiStacking';
import { spotlightUiTarget } from '../utils/uiSpotlight';
import {
  computeCenteredBelowRibbonPosition,
  useDraggableModalWindow,
} from '../hooks/useDraggableModalWindow';
import { ModalResizeHandles } from '../hooks/useModalResize';
import { getViewportAndRibbonBounds } from '../utils/uiSnapRegistry';
import { UiSnapTouchSeams } from './UiSnapSeamOverlay';
import {
  type DesktopPrinterInfo,
  fetchDesktopPrinters,
  getCachedDesktopPrinters,
  getDesktopBridge,
} from '../utils/desktopBridge';
import { fetchPageUniversalDataViaDesktop, getPageUniversalData } from '../utils/pageDataHub';
import { ensurePdfJsDoc, isDesktopPdfiumActiveForDoc } from '../utils/pdfJsLazyLoader';
import { renderPrintPageViaPdfiumToCanvas } from '../utils/printPdfiumRender';

async function tryResolvePdfiumPageDimsPt(
  tabId: string,
  docRevision: number,
  pageNumber: number
): Promise<{ width: number; height: number } | null> {
  if (!tabId || pageNumber < 1) return null;
  const known = pageRenderCache.getKnownPageDimensions(tabId, pageNumber);
  if (known && known.width > 0 && known.height > 0) {
    return known;
  }
  const hubCached = getPageUniversalData(tabId, docRevision, pageNumber);
  if (hubCached && hubCached.width > 0 && hubCached.height > 0) {
    return { width: hubCached.width, height: hubCached.height };
  }
  if (!pageRenderCache.isPdfiumAvailable()) return null;
  const desktopData = await fetchPageUniversalDataViaDesktop(tabId, docRevision, pageNumber);
  if (desktopData && desktopData.width > 0 && desktopData.height > 0) {
    return { width: desktopData.width, height: desktopData.height };
  }
  return null;
}

export const PRINTABLE_MARGIN_IN = 0.18;
const FALLBACK_DOC_W_IN = 8.5;
const FALLBACK_DOC_H_IN = 11;
const INK_WHITE_THRESHOLD = 245;

const PRINT_STUDIO_MIN_WIDTH = 360;
const PRINT_STUDIO_MIN_HEIGHT = 420;
const PRINT_STUDIO_DEFAULT_WIDTH = 860;
const PRINT_STUDIO_DEFAULT_HEIGHT = 680;
const PRINT_STUDIO_STACK_BREAKPOINT = 780;

type PrintStudioResizeDir = 'e' | 's' | 'w' | 'n' | 'se' | 'sw' | 'ne' | 'nw';

function computePrintStudioViewportMetrics(): {
  vw: number;
  vh: number;
  topBound: number;
  maxWidth: number;
  maxHeight: number;
  initialWidth: number;
  initialHeight: number;
} {
  const { vw, vh, ribbonBottom } = getViewportAndRibbonBounds();
  const topBound = ribbonBottom > 0 ? ribbonBottom : 32;
  const maxWidth = Math.max(280, vw - 16);
  const maxHeight = Math.max(300, vh - 16);
  const targetW = Math.min(PRINT_STUDIO_DEFAULT_WIDTH, Math.round(vw * 0.94));
  const targetH = Math.min(PRINT_STUDIO_DEFAULT_HEIGHT, Math.round((vh - topBound) * 0.92));
  const initialWidth = Math.max(
    Math.min(PRINT_STUDIO_MIN_WIDTH, maxWidth),
    Math.min(maxWidth, targetW)
  );
  const initialHeight = Math.max(
    Math.min(PRINT_STUDIO_MIN_HEIGHT, maxHeight),
    Math.min(maxHeight, targetH)
  );
  return { vw, vh, topBound, maxWidth, maxHeight, initialWidth, initialHeight };
}

export function getSafePrinterMarginIn(marginIn: number | undefined | null): number {
  if (typeof marginIn !== 'number' || !Number.isFinite(marginIn)) {
    return PRINTABLE_MARGIN_IN;
  }
  return Math.max(0, Math.min(2, Math.round(marginIn * 1000) / 1000));
}

export interface NormRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TileGridInfo {
  cols: number;
  rows: number;
  totalTiles: number;
  printableW: number;
  printableH: number;
  stepW: number;
  stepH: number;
  overlap: number;
}

export function getPaperSpecById(
  paperSizeId: string,
  customPaperSizes: PrintCustomPaperSize[]
): { widthIn: number | null; heightIn: number | null; label: string; shortLabel: string } {
  const builtin = BUILTIN_PRINT_PAPER_SIZES.find((p) => p.id === paperSizeId);
  if (builtin) {
    return {
      widthIn: builtin.widthIn,
      heightIn: builtin.heightIn,
      label: builtin.label,
      shortLabel: builtin.shortLabel,
    };
  }
  const custom = customPaperSizes.find((p) => p.id === paperSizeId);
  if (custom && custom.widthIn > 0 && custom.heightIn > 0) {
    return {
      widthIn: custom.widthIn,
      heightIn: custom.heightIn,
      label: custom.label,
      shortLabel: custom.label,
    };
  }
  return {
    widthIn: 8.5,
    heightIn: 11,
    label: 'Letter (8.5 × 11")',
    shortLabel: '8.5×11"',
  };
}

export function resolvePrintPaperDimensionsIn(
  docWIn: number,
  docHIn: number,
  paperSizeId: string,
  customPaperSizes: PrintCustomPaperSize[],
  orientation: PrintOrientationMode,
  autoRotate: boolean
): { paperWIn: number; paperHIn: number } {
  const safeDocW = Number.isFinite(docWIn) && docWIn > 0 ? docWIn : FALLBACK_DOC_W_IN;
  const safeDocH = Number.isFinite(docHIn) && docHIn > 0 ? docHIn : FALLBACK_DOC_H_IN;

  let rawW = safeDocW;
  let rawH = safeDocH;

  if (paperSizeId !== 'match-pdf') {
    const spec = getPaperSpecById(paperSizeId, customPaperSizes);
    if (spec.widthIn && spec.heightIn) {
      rawW = spec.widthIn;
      rawH = spec.heightIn;
    } else {
      rawW = FALLBACK_DOC_W_IN;
      rawH = FALLBACK_DOC_H_IN;
    }
  }

  const shortSide = Math.min(rawW, rawH);
  const longSide = Math.max(rawW, rawH);

  if (orientation === 'portrait') {
    return { paperWIn: shortSide, paperHIn: longSide };
  }
  if (orientation === 'landscape') {
    return { paperWIn: longSide, paperHIn: shortSide };
  }
  // orientation === 'auto'
  if (autoRotate) {
    return safeDocW > safeDocH
      ? { paperWIn: longSide, paperHIn: shortSide }
      : { paperWIn: shortSide, paperHIn: longSide };
  }
  return { paperWIn: rawW, paperHIn: rawH };
}

export function applyPrintSubsetAndReverse(
  pages: number[],
  subset: PrintSubsetMode,
  reversePages: boolean
): number[] {
  let next = pages;
  if (subset === 'odd') {
    next = next.filter((p) => p % 2 === 1);
  } else if (subset === 'even') {
    next = next.filter((p) => p % 2 === 0);
  }
  if (reversePages) {
    return [...next].reverse();
  }
  return next;
}

export function filterAnnotationsForPrintWhat(
  pageAnnotations: PdfAnnotation[],
  printWhat: PrintWhatMode
): { shouldRenderPdfPage: boolean; filteredAnnotations: PdfAnnotation[] } {
  switch (printWhat) {
    case 'document-only':
      return { shouldRenderPdfPage: true, filteredAnnotations: [] };
    case 'annotations-only':
      return { shouldRenderPdfPage: false, filteredAnnotations: pageAnnotations };
    case 'document-and-stamps':
      return {
        shouldRenderPdfPage: true,
        filteredAnnotations: pageAnnotations.filter(
          (a) => a.type === 'signature' || a.type === 'image-stamp'
        ),
      };
    case 'form-fields-only':
      return {
        shouldRenderPdfPage: false,
        filteredAnnotations: pageAnnotations.filter((a) => isFormFieldType(a.type)),
      };
    case 'document-and-markups':
    default:
      return { shouldRenderPdfPage: true, filteredAnnotations: pageAnnotations };
  }
}

export function resolveEffectivePagePlacement(
  settings: Pick<PrintSettings, 'pagePlacement' | 'autoCenter'>
): PrintPagePlacement {
  if (settings.pagePlacement) return settings.pagePlacement;
  return settings.autoCenter === false ? 'top-left' : 'center';
}

export function computePagePlacementOffsetIn(
  contentWIn: number,
  contentHIn: number,
  paperWIn: number,
  paperHIn: number,
  placement: PrintPagePlacement,
  marginsIn?: PrintMarginSidesIn
): { leftIn: number; topIn: number } {
  const m = marginsIn
    ? normalizeMarginSidesIn(marginsIn)
    : { top: 0, right: 0, bottom: 0, left: 0 };
  const printableW = Math.max(0, paperWIn - (m.left + m.right));
  const printableH = Math.max(0, paperHIn - (m.top + m.bottom));

  let leftIn = m.left;
  if (placement === 'top-center' || placement === 'center' || placement === 'bottom-center') {
    leftIn = m.left + (printableW - contentWIn) / 2;
  } else if (
    placement === 'top-right' ||
    placement === 'middle-right' ||
    placement === 'bottom-right'
  ) {
    leftIn = m.left + printableW - contentWIn;
  }

  let topIn = m.top;
  if (placement === 'middle-left' || placement === 'center' || placement === 'middle-right') {
    topIn = m.top + (printableH - contentHIn) / 2;
  } else if (
    placement === 'bottom-left' ||
    placement === 'bottom-center' ||
    placement === 'bottom-right'
  ) {
    topIn = m.top + printableH - contentHIn;
  }

  return { leftIn, topIn };
}

export function computeLargestRangePageSizeIn(
  pages: Array<{ widthIn: number; heightIn: number }>,
  orientation: PrintOrientationMode,
  autoRotate: boolean
): { widthIn: number; heightIn: number } {
  if (pages.length === 0) {
    return { widthIn: FALLBACK_DOC_W_IN, heightIn: FALLBACK_DOC_H_IN };
  }
  if (orientation === 'auto' && !autoRotate) {
    let maxW = 0;
    let maxH = 0;
    for (const p of pages) {
      if (Number.isFinite(p.widthIn) && p.widthIn > maxW) maxW = p.widthIn;
      if (Number.isFinite(p.heightIn) && p.heightIn > maxH) maxH = p.heightIn;
    }
    return {
      widthIn: Math.max(0.1, maxW || FALLBACK_DOC_W_IN),
      heightIn: Math.max(0.1, maxH || FALLBACK_DOC_H_IN),
    };
  }
  let maxShort = 0;
  let maxLong = 0;
  let largestArea = -1;
  let largestIsLandscape = false;
  for (const p of pages) {
    const w = Number.isFinite(p.widthIn) && p.widthIn > 0 ? p.widthIn : FALLBACK_DOC_W_IN;
    const h = Number.isFinite(p.heightIn) && p.heightIn > 0 ? p.heightIn : FALLBACK_DOC_H_IN;
    const shortSide = Math.min(w, h);
    const longSide = Math.max(w, h);
    if (shortSide > maxShort) maxShort = shortSide;
    if (longSide > maxLong) maxLong = longSide;
    const area = w * h;
    if (area > largestArea) {
      largestArea = area;
      largestIsLandscape = w > h;
    }
  }
  const safeShort = Math.max(0.1, maxShort || FALLBACK_DOC_W_IN);
  const safeLong = Math.max(0.1, maxLong || FALLBACK_DOC_H_IN);
  if (orientation === 'portrait') {
    return { widthIn: safeShort, heightIn: safeLong };
  }
  if (orientation === 'landscape') {
    return { widthIn: safeLong, heightIn: safeShort };
  }
  return largestIsLandscape
    ? { widthIn: safeLong, heightIn: safeShort }
    : { widthIn: safeShort, heightIn: safeLong };
}

export function resolveSheetDimensionsForPageIn(
  docWIn: number,
  docHIn: number,
  settings: Pick<
    PrintSettings,
    'paperSizeId' | 'choosePaperSourceByPdfSize' | 'orientation' | 'autoRotate' | 'scope'
  >,
  customPaperSizes: PrintCustomPaperSize[],
  largestRangePageSizeIn?: { widthIn: number; heightIn: number } | null
): { paperWIn: number; paperHIn: number } {
  const safeDocW = Number.isFinite(docWIn) && docWIn > 0 ? docWIn : FALLBACK_DOC_W_IN;
  const safeDocH = Number.isFinite(docHIn) && docHIn > 0 ? docHIn : FALLBACK_DOC_H_IN;

  if (settings.choosePaperSourceByPdfSize && settings.scope !== 'region') {
    return resolvePrintPaperDimensionsIn(
      safeDocW,
      safeDocH,
      'match-pdf',
      customPaperSizes,
      settings.orientation,
      settings.autoRotate
    );
  }

  if (settings.paperSizeId === 'match-pdf' && settings.scope !== 'region' && largestRangePageSizeIn) {
    const rawW =
      Number.isFinite(largestRangePageSizeIn.widthIn) && largestRangePageSizeIn.widthIn > 0
        ? largestRangePageSizeIn.widthIn
        : safeDocW;
    const rawH =
      Number.isFinite(largestRangePageSizeIn.heightIn) && largestRangePageSizeIn.heightIn > 0
        ? largestRangePageSizeIn.heightIn
        : safeDocH;
    const shortSide = Math.min(rawW, rawH);
    const longSide = Math.max(rawW, rawH);
    if (settings.orientation === 'portrait') {
      return { paperWIn: shortSide, paperHIn: longSide };
    }
    if (settings.orientation === 'landscape') {
      return { paperWIn: longSide, paperHIn: shortSide };
    }
    if (settings.autoRotate) {
      return safeDocW > safeDocH
        ? { paperWIn: longSide, paperHIn: shortSide }
        : { paperWIn: shortSide, paperHIn: longSide };
    }
    return { paperWIn: rawW, paperHIn: rawH };
  }

  return resolvePrintPaperDimensionsIn(
    safeDocW,
    safeDocH,
    settings.paperSizeId,
    customPaperSizes,
    settings.orientation,
    settings.autoRotate
  );
}

function normalizeMarginSidesIn(
  marginIn: number | PrintMarginSidesIn | undefined | null
): PrintMarginSidesIn {
  if (marginIn && typeof marginIn === 'object') {
    return {
      top: getSafePrinterMarginIn(marginIn.top),
      right: getSafePrinterMarginIn(marginIn.right),
      bottom: getSafePrinterMarginIn(marginIn.bottom),
      left: getSafePrinterMarginIn(marginIn.left),
    };
  }
  const uniform = getSafePrinterMarginIn(marginIn);
  return { top: uniform, right: uniform, bottom: uniform, left: uniform };
}

export function computeSinglePageFitScalePct(
  docWIn: number,
  docHIn: number,
  paperWIn: number,
  paperHIn: number,
  marginIn: number | PrintMarginSidesIn,
  clampTo100: boolean
): number {
  const m = normalizeMarginSidesIn(marginIn);
  const availW = Math.max(0.5, paperWIn - (m.left + m.right));
  const availH = Math.max(0.5, paperHIn - (m.top + m.bottom));
  const rawPct =
    Math.min(availW / Math.max(0.05, docWIn), availH / Math.max(0.05, docHIn)) * 100;
  const floored3 = Math.floor(rawPct * 1000) / 1000;
  const capped = clampTo100 ? Math.min(100, floored3) : Math.min(1000, floored3);
  return Number(Math.max(1, capped).toFixed(3));
}

export function computeUniformFitScalePct(
  pageEntries: Array<{ docWIn: number; docHIn: number; paperWIn: number; paperHIn: number }>,
  marginIn: number | PrintMarginSidesIn,
  clampTo100: boolean
): number {
  if (pageEntries.length === 0) return 100;
  let minPct = Infinity;
  for (const entry of pageEntries) {
    const pct = computeSinglePageFitScalePct(
      entry.docWIn,
      entry.docHIn,
      entry.paperWIn,
      entry.paperHIn,
      marginIn,
      clampTo100
    );
    if (pct < minPct) {
      minPct = pct;
    }
  }
  return Number.isFinite(minPct) ? minPct : 100;
}

export function resolvePageEffectiveScalePct(
  docWIn: number,
  docHIn: number,
  paperWIn: number,
  paperHIn: number,
  settings: Pick<PrintSettings, 'scaleMode' | 'customScalePct' | 'consistentScaleAcrossPages'>,
  marginIn: number | PrintMarginSidesIn,
  uniformFitScalePct?: number | null
): number {
  if (settings.scaleMode === 'original') return 100;
  if (
    settings.scaleMode === 'reduce-to-fit' ||
    settings.scaleMode === 'expand-to-fill' ||
    settings.scaleMode === 'fit'
  ) {
    if (
      settings.scaleMode !== 'fit' &&
      settings.consistentScaleAcrossPages &&
      typeof uniformFitScalePct === 'number' &&
      Number.isFinite(uniformFitScalePct) &&
      uniformFitScalePct > 0
    ) {
      return uniformFitScalePct;
    }
    return computeSinglePageFitScalePct(
      docWIn,
      docHIn,
      paperWIn,
      paperHIn,
      marginIn,
      settings.scaleMode === 'reduce-to-fit'
    );
  }
  if (!Number.isFinite(settings.customScalePct) || settings.customScalePct <= 0) return 100;
  return Math.max(1, Math.min(1000, Math.round(settings.customScalePct * 1000) / 1000));
}

export function computeEffectiveScalePct(settings: PrintSettings): number {
  if (settings.scaleMode === 'original') return 100;
  if (!Number.isFinite(settings.customScalePct) || settings.customScalePct <= 0) return 100;
  return Math.max(1, Math.min(1000, Math.round(settings.customScalePct * 1000) / 1000));
}

export function formatScaleNumber(val: number): string {
  if (!Number.isFinite(val)) return '100';
  const rounded = Math.round(val * 1000) / 1000;
  return String(Number(rounded.toFixed(3)));
}

export function computeTileGrid(
  scaledDocWIn: number,
  scaledDocHIn: number,
  paperWIn: number,
  paperHIn: number,
  tileOverlapIn: number,
  marginIn: number | PrintMarginSidesIn = PRINTABLE_MARGIN_IN
): TileGridInfo {
  const m = normalizeMarginSidesIn(marginIn);
  const printableW = Math.max(0.5, paperWIn - (m.left + m.right));
  const printableH = Math.max(0.5, paperHIn - (m.top + m.bottom));
  const safeOverlap = Number.isFinite(tileOverlapIn) ? Math.max(0, tileOverlapIn) : 0.25;
  const overlap = Math.min(safeOverlap, Math.min(printableW, printableH) * 0.45);
  const stepW = Math.max(0.25, printableW - overlap);
  const stepH = Math.max(0.25, printableH - overlap);

  const cols =
    scaledDocWIn <= printableW + 0.02
      ? 1
      : Math.max(1, 1 + Math.ceil((scaledDocWIn - printableW - 0.005) / stepW));
  const rows =
    scaledDocHIn <= printableH + 0.02
      ? 1
      : Math.max(1, 1 + Math.ceil((scaledDocHIn - printableH - 0.005) / stepH));

  return {
    cols,
    rows,
    totalTiles: cols * rows,
    printableW,
    printableH,
    stepW,
    stepH,
    overlap,
  };
}

export function detectInkBoundingBoxNorm(
  canvas: HTMLCanvasElement,
  _docWIn?: number,
  _docHIn?: number
): NormRect | null {
  const w = canvas.width;
  const h = canvas.height;
  if (w <= 0 || h <= 0) return null;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  let data: Uint8ClampedArray;
  try {
    data = ctx.getImageData(0, 0, w, h).data;
  } catch {
    return null;
  }

  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < h; y++) {
    const rowOffset = y * w * 4;
    for (let x = 0; x < w; x++) {
      const idx = rowOffset + x * 4;
      const a = data[idx + 3];
      if (a <= 20) continue;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      if (r < INK_WHITE_THRESHOLD || g < INK_WHITE_THRESHOLD || b < INK_WHITE_THRESHOLD) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;

  // Add a 4 px safety margin pad around detected ink bounds (clamped to [0, 1])
  // so thin anti-aliased CAD hairlines and blueprint borders are not shaved off.
  const padPx = 4;
  const paddedMinX = Math.max(0, minX - padPx);
  const paddedMinY = Math.max(0, minY - padPx);
  const paddedMaxX = Math.min(w, maxX + 1 + padPx);
  const paddedMaxY = Math.min(h, maxY + 1 + padPx);

  const nx1 = Math.max(0, Math.min(1, paddedMinX / w));
  const ny1 = Math.max(0, Math.min(1, paddedMinY / h));
  const nx2 = Math.max(nx1, Math.min(1, paddedMaxX / w));
  const ny2 = Math.max(ny1, Math.min(1, paddedMaxY / h));

  return {
    x: nx1,
    y: ny1,
    width: Math.max(0.01, Math.min(1 - nx1, nx2 - nx1)),
    height: Math.max(0.01, Math.min(1 - ny1, ny2 - ny1)),
  };
}

export function applyHighContrastBlackAndWhitePass(
  canvas: HTMLCanvasElement,
  threshold = 228
): void {
  const w = canvas.width;
  const h = canvas.height;
  if (w <= 0 || h <= 0) return;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;

  let imgData: ImageData;
  try {
    imgData = ctx.getImageData(0, 0, w, h);
  } catch {
    return;
  }

  const data = imgData.data;
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a < 20) {
      data[i] = 255;
      data[i + 1] = 255;
      data[i + 2] = 255;
      data[i + 3] = 255;
      continue;
    }
    const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    const v = lum < threshold ? 0 : 255;
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
    data[i + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);
}

function parseColorRgbForLuminance(color: string | undefined): [number, number, number] | null {
  if (!color) return null;
  const raw = color.trim().toLowerCase();
  if (!raw || raw === 'transparent' || raw === 'none') return null;
  if (raw === 'white') return [255, 255, 255];
  if (raw.startsWith('#')) {
    const hex = raw.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) : 255;
      if (a === 0 || Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
      return [r, g, b];
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) : 255;
      if (a === 0 || Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
      return [r, g, b];
    }
    return null;
  }
  const rgbMatch = raw.match(
    /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/
  );
  if (rgbMatch) {
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    if (rgbMatch[4] !== undefined) {
      const aRaw = rgbMatch[4];
      const a = aRaw.endsWith('%') ? parseFloat(aRaw) / 100 : parseFloat(aRaw);
      if (!Number.isFinite(a) || a <= 0) return null;
    }
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return null;
    return [r, g, b];
  }
  return null;
}

function hasNearWhiteVisibleFill(annot: PdfAnnotation): boolean {
  const style = annot.style;
  if (!style) return false;
  if ((style.opacity ?? 1) <= 0) return false;
  const defaultFillOpacity =
    annot.type === 'textbox' ? 1 : annot.type === 'callout' ? 0.95 : 0;
  const fillOpacity = style.fillOpacity ?? defaultFillOpacity;
  if (fillOpacity <= 0) return false;
  const rgb = parseColorRgbForLuminance(style.fillColor);
  if (!rgb) return false;
  const lum = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
  return lum >= 245;
}

export function evaluateRegionFitOnPaper(
  regWIn: number,
  regHIn: number,
  paperSizeId: string,
  customPaperSizes: PrintCustomPaperSize[],
  orientation: PrintOrientationMode,
  autoRotate: boolean
): {
  fitsAt100: boolean;
  fitScalePct: number;
  paperWIn: number;
  paperHIn: number;
  paperShortLabel: string;
} {
  const spec = getPaperSpecById(paperSizeId, customPaperSizes);
  if (paperSizeId === 'match-pdf') {
    return {
      fitsAt100: true,
      fitScalePct: 100,
      paperWIn: regWIn,
      paperHIn: regHIn,
      paperShortLabel: spec.shortLabel,
    };
  }

  const { paperWIn, paperHIn } = resolvePrintPaperDimensionsIn(
    regWIn,
    regHIn,
    paperSizeId,
    customPaperSizes,
    orientation,
    autoRotate
  );

  const checkOrientation = (pw: number, ph: number) => {
    // Evaluate Print Region against FULL physical paper dimensions (e.g. 8.5" x 11")
    const fullW = Math.max(0.5, pw);
    const fullH = Math.max(0.5, ph);
    const fits = regWIn <= fullW + 0.01 && regHIn <= fullH + 0.01;
    const rawPct = Math.min(fullW / Math.max(0.05, regWIn), fullH / Math.max(0.05, regHIn)) * 100;
    const fitPct = Math.max(1, Math.min(100, Math.floor(rawPct * 1000) / 1000));
    return { fits, fitPct, pw, ph };
  };

  let best = checkOrientation(paperWIn, paperHIn);
  if (orientation === 'auto' && autoRotate && Math.abs(paperWIn - paperHIn) > 0.01) {
    const alt = checkOrientation(paperHIn, paperWIn);
    if ((alt.fits && !best.fits) || alt.fitPct > best.fitPct) {
      best = alt;
    }
  }

  return {
    fitsAt100: best.fits,
    fitScalePct: best.fits ? 100 : best.fitPct,
    paperWIn: best.pw,
    paperHIn: best.ph,
    paperShortLabel: spec.shortLabel.replace(/\s+/g, ''),
  };
}

interface PaperPreviewSurfaceProps {
  previewUrl: string | null;
  isLoading: boolean;
  docWIn: number;
  docHIn: number;
  paperWIn: number;
  paperHIn: number;
  printerMarginIn: number;
  marginsIn?: PrintMarginSidesIn;
  effectiveScalePct: number;
  pagePlacement: PrintPagePlacement;
  grayscale: boolean;
  blackAndWhite: boolean;
  bleedMarks: boolean;
  tileLargePages: boolean;
  tileGrid: TileGridInfo | null;
  zoom: number;
  darkStage?: boolean;
  emptyMessage?: string;
}

const PaperPreviewSurface: React.FC<PaperPreviewSurfaceProps> = ({
  previewUrl,
  isLoading,
  docWIn,
  docHIn,
  paperWIn,
  paperHIn,
  printerMarginIn,
  marginsIn,
  effectiveScalePct,
  pagePlacement,
  grayscale,
  blackAndWhite,
  bleedMarks,
  tileLargePages,
  tileGrid,
  zoom,
  darkStage = false,
  emptyMessage,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 360, h: 360 });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      setStageSize({
        w: Math.max(120, el.clientWidth - 28),
        h: Math.max(120, el.clientHeight - 28),
      });
    };
    update();
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  const scaledDocWIn = docWIn * (effectiveScalePct / 100);
  const scaledDocHIn = docHIn * (effectiveScalePct / 100);
  const showTiledPoster = Boolean(tileLargePages && tileGrid && tileGrid.totalTiles > 1);

  const surfaceWIn = showTiledPoster && tileGrid
    ? Math.max(scaledDocWIn, (tileGrid.cols - 1) * tileGrid.stepW + tileGrid.printableW)
    : paperWIn;
  const surfaceHIn = showTiledPoster && tileGrid
    ? Math.max(scaledDocHIn, (tileGrid.rows - 1) * tileGrid.stepH + tileGrid.printableH)
    : paperHIn;

  const surfaceAspect = Math.max(0.1, surfaceWIn / Math.max(0.1, surfaceHIn));
  const stageAspect = stageSize.w / Math.max(1, stageSize.h);
  let basePaperW = stageSize.w;
  let basePaperH = stageSize.h;
  if (surfaceAspect > stageAspect) {
    basePaperW = stageSize.w;
    basePaperH = basePaperW / surfaceAspect;
  } else {
    basePaperH = stageSize.h;
    basePaperW = basePaperH * surfaceAspect;
  }

  const displayPaperW = Math.max(48, Math.round(basePaperW * zoom));
  const displayPaperH = Math.max(48, Math.round(basePaperH * zoom));

  const imgWidthPct = (scaledDocWIn / Math.max(0.1, surfaceWIn)) * 100;
  const imgHeightPct = (scaledDocHIn / Math.max(0.1, surfaceHIn)) * 100;

  const effectiveMargins = normalizeMarginSidesIn(marginsIn ?? printerMarginIn);
  const { leftIn: placementLeftIn, topIn: placementTopIn } = computePagePlacementOffsetIn(
    scaledDocWIn,
    scaledDocHIn,
    surfaceWIn,
    surfaceHIn,
    pagePlacement,
    showTiledPoster ? undefined : effectiveMargins
  );
  const imgLeftPct = showTiledPoster ? 0 : (placementLeftIn / Math.max(0.1, surfaceWIn)) * 100;
  const imgTopPct = showTiledPoster ? 0 : (placementTopIn / Math.max(0.1, surfaceHIn)) * 100;

  const cropLeftPct = Math.max(2, Math.min(96, imgLeftPct));
  const cropRightPct = Math.max(2, Math.min(96, 100 - (imgLeftPct + imgWidthPct)));
  const cropTopPct = Math.max(2, Math.min(96, imgTopPct));
  const cropBottomPct = Math.max(2, Math.min(96, 100 - (imgTopPct + imgHeightPct)));

  const cssFilter = blackAndWhite
    ? 'url(#hezpdf-bw-preview-filter)'
    : grayscale
    ? 'grayscale(1)'
    : 'none';

  return (
    <div
      ref={containerRef}
      className={`flex-1 min-h-0 overflow-auto flex p-3.5 ${
        darkStage ? 'bg-slate-900' : 'bg-slate-200/75'
      }`}
    >
      <div className="m-auto flex items-center justify-center">
        {emptyMessage ? (
          <div className="px-4 py-3 rounded-lg bg-white/90 border border-slate-200 text-xs text-slate-500">
            {emptyMessage}
          </div>
        ) : (
          <div
            data-pdf-paper="true"
            style={{
              width: `${displayPaperW}px`,
              height: `${displayPaperH}px`,
            }}
            className="relative bg-white shadow-md border border-slate-300 overflow-hidden shrink-0 select-none"
          >
            {/* Rendered Page Image positioned at exact physical scale on paper */}
            {previewUrl ? (
              <img
                src={previewUrl}
                alt="Print page preview"
                draggable={false}
                style={{
                  position: 'absolute',
                  width: `${imgWidthPct}%`,
                  height: `${imgHeightPct}%`,
                  maxWidth: 'none',
                  maxHeight: 'none',
                  left: `${imgLeftPct}%`,
                  top: `${imgTopPct}%`,
                  filter: cssFilter,
                }}
              />
            ) : (
              <div className="absolute inset-0 bg-white flex items-center justify-center">
                {isLoading && <Loader2 className="w-5 h-5 animate-spin text-slate-400" />}
              </div>
            )}

            {/* Dashed tile grid lines when Tile Large Pages (Poster) is active */}
            {showTiledPoster && tileGrid ? (
              <div aria-hidden="true" className="absolute inset-0 pointer-events-none">
                {Array.from({ length: tileGrid.cols - 1 }, (_, i) => {
                  const xIn = (i + 1) * tileGrid.stepW;
                  const leftPct = (xIn / Math.max(0.1, surfaceWIn)) * 100;
                  return (
                    <div
                      key={`v-${i}`}
                      style={{ left: `${leftPct}%` }}
                      className="absolute top-0 bottom-0 border-l border-dashed border-blue-600/75"
                    />
                  );
                })}
                {Array.from({ length: tileGrid.rows - 1 }, (_, i) => {
                  const yIn = (i + 1) * tileGrid.stepH;
                  const topPct = (yIn / Math.max(0.1, surfaceHIn)) * 100;
                  return (
                    <div
                      key={`h-${i}`}
                      style={{ top: `${topPct}%` }}
                      className="absolute left-0 right-0 border-t border-dashed border-blue-600/75"
                    />
                  );
                })}
                {Array.from({ length: tileGrid.rows }, (_, r) =>
                  Array.from({ length: tileGrid.cols }, (_, c) => {
                    const tileNum = r * tileGrid.cols + c + 1;
                    const leftPct = ((c * tileGrid.stepW) / Math.max(0.1, surfaceWIn)) * 100;
                    const topPct = ((r * tileGrid.stepH) / Math.max(0.1, surfaceHIn)) * 100;
                    return (
                      <div
                        key={`lbl-${r}-${c}`}
                        style={{ left: `calc(${leftPct}% + 4px)`, top: `calc(${topPct}% + 4px)` }}
                        className="absolute px-1 py-0.5 rounded bg-blue-600/80 text-white text-[9px] font-mono leading-none shadow-xs"
                      >
                        {tileNum}
                      </div>
                    );
                  })
                )}
              </div>
            ) : null}

            {/* Optional Bleed / Crop Marks (single-sheet preview) */}
            {bleedMarks && !showTiledPoster && (
              <div aria-hidden="true" className="absolute inset-0 pointer-events-none">
                <div
                  style={{ left: `${cropLeftPct}%`, top: `${cropTopPct}%` }}
                  className="absolute w-3 h-3 border-t border-l border-slate-900"
                />
                <div
                  style={{ right: `${cropRightPct}%`, top: `${cropTopPct}%` }}
                  className="absolute w-3 h-3 border-t border-r border-slate-900"
                />
                <div
                  style={{ left: `${cropLeftPct}%`, bottom: `${cropBottomPct}%` }}
                  className="absolute w-3 h-3 border-b border-l border-slate-900"
                />
                <div
                  style={{ right: `${cropRightPct}%`, bottom: `${cropBottomPct}%` }}
                  className="absolute w-3 h-3 border-b border-r border-slate-900"
                />
              </div>
            )}

            {/* Subtle loading spinner overlay while refreshing preview */}
            {isLoading && previewUrl && (
              <div className="absolute top-2 right-2 p-1 rounded bg-white/85 border border-slate-200 shadow-xs">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

// Interactive Print Region Picker Overlay
type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
type RegionZoomMode = 'actual' | 'fit-page' | 'fit-width' | 'fit-visible' | 'custom';

export interface MainViewportSnapshot {
  pageNumber: number;
  scale: number;
  centerXNorm: number;
  centerYNorm: number;
}

const REGION_MIN_SCALE = 0.15;
const REGION_MAX_SCALE = 32;
const REGION_STAGE_PAD_PX = 48;
const REGION_ZOOM_STOPS = [
  0.15, 0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1.0, 1.15, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0, 4.0, 5.0,
  6.0, 8.0, 12.0, 16.0, 24.0, 32.0,
];
const REGION_ZOOM_PRESETS = [50, 75, 100, 125, 150, 200, 400, 800, 1600, 3200];

interface PendingZoomAnchor {
  targetScale: number;
  pdfX: number;
  pdfY: number;
  /** Viewport offset in px from stageContainer left/top; null means center of stage viewport */
  cursorViewportX: number | null;
  cursorViewportY: number | null;
}

interface HiResSliceNorm {
  nx: number;
  ny: number;
  nw: number;
  nh: number;
}

interface PrintRegionPickerOverlayProps {
  open: boolean;
  pdfDoc: PDFDocumentProxy | null;
  tabId: string;
  docRevision: number;
  pageNumber: number;
  pageWIn: number;
  pageHIn: number;
  virtualWindow: { start: number; end: number };
  pageAnnotations: PdfAnnotation[];
  printWhat: PrintWhatMode;
  measureSettings: MeasureSettings;
  distanceScale: DistanceScale;
  paperSizeId: string;
  customPaperSizes: PrintCustomPaperSize[];
  driverPaperSizes: PrintCustomPaperSize[];
  printerMarginIn: number;
  marginsIn?: PrintMarginSidesIn;
  orientation: PrintOrientationMode;
  autoRotate: boolean;
  initialRegion: PrintRegionNorm | null;
  getMainViewportSnapshot?: () => MainViewportSnapshot | null;
  onChangePaperSizeId: (paperSizeId: string) => void;
  onAddCustomPaperSize: (entry: { label: string; widthIn: number; heightIn: number }) => void;
  onDeleteCustomPaperSize: (paperId: string) => void;
  onChangePrinterMarginIn: (marginIn: number) => void;
  onCancel: () => void;
  onCommit: (region: PrintRegionNorm, fitInfo: ReturnType<typeof evaluateRegionFitOnPaper>) => void;
}

const REGION_MARGIN_PRESETS: Array<{ value: number; label: string }> = [
  { value: 0, label: '0" (Borderless)' },
  { value: 0.17, label: '0.17"' },
  { value: 0.25, label: '0.25"' },
];

const PrintRegionPickerOverlay: React.FC<PrintRegionPickerOverlayProps> = ({
  open,
  pdfDoc,
  tabId,
  docRevision,
  pageNumber,
  pageWIn,
  pageHIn,
  virtualWindow,
  pageAnnotations,
  printWhat,
  measureSettings,
  distanceScale,
  paperSizeId,
  customPaperSizes,
  driverPaperSizes,
  printerMarginIn,
  marginsIn,
  orientation,
  autoRotate,
  initialRegion,
  getMainViewportSnapshot,
  onChangePaperSizeId,
  onAddCustomPaperSize,
  onDeleteCustomPaperSize,
  onChangePrinterMarginIn,
  onCancel,
  onCommit,
}) => {
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const pageSurfaceRef = useRef<HTMLDivElement | null>(null);
  const hiResCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const baseImgRef = useRef<HTMLImageElement | null>(null);
  const zoomWrapRef = useRef<HTMLDivElement | null>(null);
  const zoomMenuRef = useRef<HTMLDivElement | null>(null);
  const marginChipRef = useRef<HTMLButtonElement | null>(null);
  const marginPopoverRef = useRef<HTMLDivElement | null>(null);
  const marginInputRef = useRef<HTMLInputElement | null>(null);
  const customPaperBtnRef = useRef<HTMLButtonElement | null>(null);
  const customPaperPopoverRef = useRef<HTMLDivElement | null>(null);
  const customPaperLabelInputRef = useRef<HTMLInputElement | null>(null);

  const [pageBlobUrl, setPageBlobUrl] = useState<string | null>(null);
  const [loadingPage, setLoadingPage] = useState<boolean>(false);
  const blobUrlRef = useRef<string | null>(null);
  const baseImgNaturalWRef = useRef<number>(0);
  const inkBoundsCacheRef = useRef<{ key: string; bounds: NormRect | null } | null>(null);

  // Ref-backed props so parent re-renders NEVER re-trigger overlay initialization or zoom resets
  const virtualWindowRef = useRef(virtualWindow);
  virtualWindowRef.current = virtualWindow;
  const getMainViewportSnapshotRef = useRef(getMainViewportSnapshot);
  getMainViewportSnapshotRef.current = getMainViewportSnapshot;
  const initialRegionRef = useRef(initialRegion);
  initialRegionRef.current = initialRegion;
  const onChangePrinterMarginInRef = useRef(onChangePrinterMarginIn);
  onChangePrinterMarginInRef.current = onChangePrinterMarginIn;

  const pageWidthPt = Math.max(1, pageWIn * 72);
  const pageHeightPt = Math.max(1, pageHIn * 72);
  const pageWidthPtRef = useRef(pageWidthPt);
  pageWidthPtRef.current = pageWidthPt;
  const pageHeightPtRef = useRef(pageHeightPt);
  pageHeightPtRef.current = pageHeightPt;

  // One-shot init guard: stores `${pageNumber}` once initialized; resets ONLY on close or page change
  const regionInitDoneRef = useRef<string | null>(null);

  // Nullable selection box: starts null when opening fresh without a saved region for this page
  const [draftRegion, setDraftRegion] = useState<NormRect | null>(null);

  // Zoom & scroll state (mirrors App.tsx main viewport mechanics)
  const [regionScale, setRegionScale] = useState<number>(1);
  const regionScaleRef = useRef<number>(1);
  const [regionZoomMode, setRegionZoomMode] = useState<RegionZoomMode>('fit-page');
  const [anchorCommitNonce, setAnchorCommitNonce] = useState<number>(0);
  const [zoomMenuOpen, setZoomMenuOpen] = useState<boolean>(false);
  const zoomMenuOpenRef = useRef<boolean>(false);
  zoomMenuOpenRef.current = zoomMenuOpen;
  const [zoomMenuPos, setZoomMenuPos] = useState<{ top: number; left: number }>({
    top: 56,
    left: 200,
  });

  // Inline editable printer margin popover state
  const [marginEditorOpen, setMarginEditorOpen] = useState<boolean>(false);
  const marginEditorOpenRef = useRef<boolean>(false);
  marginEditorOpenRef.current = marginEditorOpen;
  const [marginEditorPos, setMarginEditorPos] = useState<{ top: number; left: number }>({
    top: 56,
    left: 200,
  });
  const [marginInputDraft, setMarginInputDraft] = useState<string>(() =>
    formatScaleNumber(getSafePrinterMarginIn(printerMarginIn))
  );
  const marginBeforeEditRef = useRef<number>(getSafePrinterMarginIn(printerMarginIn));

  // Inline dark-themed "+ Custom" paper size popover state
  const [customPaperOpen, setCustomPaperOpen] = useState<boolean>(false);
  const customPaperOpenRef = useRef<boolean>(false);
  customPaperOpenRef.current = customPaperOpen;
  const [customPaperPos, setCustomPaperPos] = useState<{ top: number; left: number }>({
    top: 56,
    left: 200,
  });
  const [customPaperLabel, setCustomPaperLabel] = useState<string>('');
  const [customPaperW, setCustomPaperW] = useState<string>('');
  const [customPaperH, setCustomPaperH] = useState<string>('');
  const [customPaperError, setCustomPaperError] = useState<string | null>(null);

  const allOverlayPaperSizes = useMemo<PrintCustomPaperSize[]>(
    () =>
      driverPaperSizes.length > 0
        ? [...customPaperSizes, ...driverPaperSizes]
        : customPaperSizes,
    [customPaperSizes, driverPaperSizes]
  );

  // Panning state (Space+Drag or Middle-Click Drag)
  const [spacePressed, setSpacePressed] = useState<boolean>(false);
  const spacePressedRef = useRef<boolean>(false);
  const [isPanning, setIsPanning] = useState<boolean>(false);
  const panRef = useRef<{
    startClientX: number;
    startClientY: number;
    startScrollLeft: number;
    startScrollTop: number;
  } | null>(null);

  // Pending scroll anchor consumed strictly ONCE in useLayoutEffect([open, regionScale, anchorCommitNonce])
  const pendingZoomAnchorRef = useRef<PendingZoomAnchor | null>(null);

  // High-res visible-slice canvas state
  const [hiResSliceNorm, setHiResSliceNorm] = useState<HiResSliceNorm | null>(null);
  const [sliceTrigger, setSliceTrigger] = useState<number>(0);
  const activeHiResTaskRef = useRef<{ cancel: () => void } | null>(null);

  const clampRegionScale = useCallback((val: number) => {
    if (!Number.isFinite(val)) return 1;
    return Math.max(REGION_MIN_SCALE, Math.min(REGION_MAX_SCALE, val));
  }, []);

  const getPageScrollOffsets = useCallback((stage: HTMLDivElement, pageEl: HTMLDivElement) => {
    const stageRect = stage.getBoundingClientRect();
    const pageRect = pageEl.getBoundingClientRect();
    return {
      stageRect,
      pageRect,
      pageOffsetLeft: stage.scrollLeft + (pageRect.left - stageRect.left),
      pageOffsetTop: stage.scrollTop + (pageRect.top - stageRect.top),
    };
  }, []);

  const computeFitPageScaleFromEl = useCallback(
    (el: HTMLDivElement | null): number => {
      const availW = Math.max(
        200,
        (el && el.clientWidth > 0 ? el.clientWidth : Math.max(320, window.innerWidth - 48)) -
          REGION_STAGE_PAD_PX * 2
      );
      const availH = Math.max(
        200,
        (el && el.clientHeight > 0 ? el.clientHeight : Math.max(320, window.innerHeight - 140)) -
          REGION_STAGE_PAD_PX * 2
      );
      return Number(
        clampRegionScale(
          Math.min(availW / pageWidthPtRef.current, availH / pageHeightPtRef.current)
        ).toFixed(3)
      );
    },
    [clampRegionScale]
  );

  const computeFitWidthScaleFromEl = useCallback(
    (el: HTMLDivElement | null): number => {
      const availW = Math.max(
        200,
        (el && el.clientWidth > 0 ? el.clientWidth : Math.max(320, window.innerWidth - 48)) -
          REGION_STAGE_PAD_PX * 2
      );
      return Number(clampRegionScale(availW / pageWidthPtRef.current).toFixed(3));
    },
    [clampRegionScale]
  );

  // Sync margin input draft when printerMarginIn changes externally while editor is closed
  useEffect(() => {
    if (!marginEditorOpen) {
      setMarginInputDraft(formatScaleNumber(getSafePrinterMarginIn(printerMarginIn)));
    }
  }, [printerMarginIn, marginEditorOpen]);

  // One-shot initialization guarded strictly by regionInitDoneRef:
  // resets ONLY when the overlay closes or pageNumber changes; NEVER resets zoom/scroll on re-renders or setting edits.
  useLayoutEffect(() => {
    if (!open) {
      regionInitDoneRef.current = null;
      pendingZoomAnchorRef.current = null;
      setZoomMenuOpen(false);
      setMarginEditorOpen(false);
      setCustomPaperOpen(false);
      setCustomPaperError(null);
      setSpacePressed(false);
      spacePressedRef.current = false;
      setIsPanning(false);
      panRef.current = null;
      setHiResSliceNorm(null);
      if (activeHiResTaskRef.current) {
        try {
          activeHiResTaskRef.current.cancel();
        } catch {
          // ignore
        }
        activeHiResTaskRef.current = null;
      }
      if (hiResCanvasRef.current) {
        hiResCanvasRef.current.width = 0;
        hiResCanvasRef.current.height = 0;
      }
      return;
    }

    const initKey = `${pageNumber}`;
    if (regionInitDoneRef.current === initKey) return;
    regionInitDoneRef.current = initKey;

    // Load saved region for this exact page if present; otherwise start fresh with NO selection box
    const saved = initialRegionRef.current;
    if (saved && saved.pageNumber === pageNumber) {
      setDraftRegion({
        x: saved.x,
        y: saved.y,
        width: saved.width,
        height: saved.height,
      });
    } else {
      setDraftRegion(null);
    }

    // Read main viewport snapshot ONCE
    const snapshot = getMainViewportSnapshotRef.current?.() ?? null;
    if (snapshot && snapshot.pageNumber === pageNumber) {
      const initScale = Number(clampRegionScale(snapshot.scale).toFixed(3));
      regionScaleRef.current = initScale;
      setRegionScale(initScale);
      setRegionZoomMode('custom');
      pendingZoomAnchorRef.current = {
        targetScale: initScale,
        pdfX: snapshot.centerXNorm * pageWidthPtRef.current,
        pdfY: snapshot.centerYNorm * pageHeightPtRef.current,
        cursorViewportX: null,
        cursorViewportY: null,
      };
    } else {
      const fitScale = computeFitPageScaleFromEl(stageContainerRef.current);
      regionScaleRef.current = fitScale;
      setRegionScale(fitScale);
      setRegionZoomMode('fit-page');
      pendingZoomAnchorRef.current = {
        targetScale: fitScale,
        pdfX: 0.5 * pageWidthPtRef.current,
        pdfY: 0.5 * pageHeightPtRef.current,
        cursorViewportX: null,
        cursorViewportY: null,
      };
    }
    setAnchorCommitNonce((n) => n + 1);
  }, [open, pageNumber, clampRegionScale, computeFitPageScaleFromEl]);

  // Synchronize scrollLeft/scrollTop AFTER React has committed the new scaled page wrapper dimensions
  useLayoutEffect(() => {
    if (!open) return;
    const anchor = pendingZoomAnchorRef.current;
    const stage = stageContainerRef.current;
    const pageEl = pageSurfaceRef.current;
    if (!anchor || !stage || !pageEl) return;
    if (stage.clientWidth <= 0 || stage.clientHeight <= 0) return;
    if (Math.abs(regionScale - anchor.targetScale) > 0.0005) return;

    pendingZoomAnchorRef.current = null;
    const { pageOffsetLeft, pageOffsetTop } = getPageScrollOffsets(stage, pageEl);
    const targetVpX = anchor.cursorViewportX ?? stage.clientWidth / 2;
    const targetVpY = anchor.cursorViewportY ?? stage.clientHeight / 2;
    stage.scrollLeft = Math.max(0, pageOffsetLeft + anchor.pdfX * regionScale - targetVpX);
    stage.scrollTop = Math.max(0, pageOffsetTop + anchor.pdfY * regionScale - targetVpY);
  }, [open, regionScale, anchorCommitNonce, getPageScrollOffsets]);

  // Capture current viewport center in PDF points & normalized coords
  const getCurrentCenterPdfPoint = useCallback((): {
    pdfX: number;
    pdfY: number;
    nx: number;
    ny: number;
  } => {
    const stage = stageContainerRef.current;
    const pageEl = pageSurfaceRef.current;
    const wPt = pageWidthPtRef.current;
    const hPt = pageHeightPtRef.current;
    if (!stage || !pageEl) {
      return { pdfX: wPt * 0.5, pdfY: hPt * 0.5, nx: 0.5, ny: 0.5 };
    }
    const { pageRect, pageOffsetLeft, pageOffsetTop } = getPageScrollOffsets(stage, pageEl);
    const domScale = Math.max(0.01, pageRect.width / wPt);
    const pdfX = Math.max(
      0,
      Math.min(wPt, (stage.scrollLeft + stage.clientWidth / 2 - pageOffsetLeft) / domScale)
    );
    const pdfY = Math.max(
      0,
      Math.min(hPt, (stage.scrollTop + stage.clientHeight / 2 - pageOffsetTop) / domScale)
    );
    return {
      pdfX,
      pdfY,
      nx: Math.max(0, Math.min(1, pdfX / wPt)),
      ny: Math.max(0, Math.min(1, pdfY / hPt)),
    };
  }, [getPageScrollOffsets]);

  const applyCenteredZoom = useCallback(
    (nextScaleRaw: number, mode: RegionZoomMode, overrideCenterNorm?: { nx: number; ny: number }) => {
      const nextScale = Number(clampRegionScale(nextScaleRaw).toFixed(3));
      const curCenter = getCurrentCenterPdfPoint();
      const pdfX = overrideCenterNorm
        ? overrideCenterNorm.nx * pageWidthPtRef.current
        : curCenter.pdfX;
      const pdfY = overrideCenterNorm
        ? overrideCenterNorm.ny * pageHeightPtRef.current
        : curCenter.pdfY;

      pendingZoomAnchorRef.current = {
        targetScale: nextScale,
        pdfX,
        pdfY,
        cursorViewportX: null,
        cursorViewportY: null,
      };
      regionScaleRef.current = nextScale;
      setRegionScale(nextScale);
      setRegionZoomMode(mode);
      setAnchorCommitNonce((n) => n + 1);
    },
    [clampRegionScale, getCurrentCenterPdfPoint]
  );

  const handleZoomStep = useCallback(
    (direction: 'in' | 'out') => {
      const cur = regionScaleRef.current;
      let target: number;
      if (direction === 'in') {
        const nextStop = REGION_ZOOM_STOPS.find((s) => s > cur * 1.03);
        target = nextStop ?? REGION_MAX_SCALE;
      } else {
        const prevStops = REGION_ZOOM_STOPS.filter((s) => s < cur / 1.03);
        target = prevStops.length > 0 ? prevStops[prevStops.length - 1] : REGION_MIN_SCALE;
      }
      applyCenteredZoom(target, 'custom');
    },
    [applyCenteredZoom]
  );

  const handleFitVisible = useCallback(() => {
    const stage = stageContainerRef.current;
    const availW = Math.max(
      200,
      (stage && stage.clientWidth > 0 ? stage.clientWidth : Math.max(320, window.innerWidth - 48)) -
        REGION_STAGE_PAD_PX * 2
    );
    const availH = Math.max(
      200,
      (stage && stage.clientHeight > 0
        ? stage.clientHeight
        : Math.max(320, window.innerHeight - 140)) -
        REGION_STAGE_PAD_PX * 2
    );
    const cacheKey = `${tabId}:${docRevision}:${pageNumber}:${printWhat}`;
    let inkBounds: NormRect | null = null;

    if (inkBoundsCacheRef.current?.key === cacheKey) {
      inkBounds = inkBoundsCacheRef.current.bounds;
    } else if (baseImgRef.current && baseImgRef.current.naturalWidth > 0) {
      const img = baseImgRef.current;
      const detectCanvas = document.createElement('canvas');
      try {
        const maxDim = 800;
        const factor = Math.min(1, maxDim / Math.max(1, img.naturalWidth, img.naturalHeight));
        detectCanvas.width = Math.max(1, Math.round(img.naturalWidth * factor));
        detectCanvas.height = Math.max(1, Math.round(img.naturalHeight * factor));
        const dCtx = detectCanvas.getContext('2d', { willReadFrequently: true });
        if (dCtx) {
          dCtx.fillStyle = '#ffffff';
          dCtx.fillRect(0, 0, detectCanvas.width, detectCanvas.height);
          dCtx.drawImage(img, 0, 0, detectCanvas.width, detectCanvas.height);
          inkBounds = detectInkBoundingBoxNorm(detectCanvas, pageWIn, pageHIn);
          inkBoundsCacheRef.current = { key: cacheKey, bounds: inkBounds };
        }
      } finally {
        detectCanvas.width = 0;
        detectCanvas.height = 0;
      }
    }

    if (inkBounds && inkBounds.width > 0.02 && inkBounds.height > 0.02) {
      const contentWPt = Math.max(1, inkBounds.width * pageWidthPt);
      const contentHPt = Math.max(1, inkBounds.height * pageHeightPt);
      const fitScale = clampRegionScale(
        Math.min((availW * 0.96) / contentWPt, (availH * 0.96) / contentHPt)
      );
      applyCenteredZoom(fitScale, 'fit-visible', {
        nx: inkBounds.x + inkBounds.width / 2,
        ny: inkBounds.y + inkBounds.height / 2,
      });
    } else {
      applyCenteredZoom(computeFitWidthScaleFromEl(stage), 'fit-visible', { nx: 0.5, ny: 0.5 });
    }
  }, [
    tabId,
    docRevision,
    pageNumber,
    printWhat,
    pageWIn,
    pageHIn,
    pageWidthPt,
    pageHeightPt,
    clampRegionScale,
    applyCenteredZoom,
    computeFitWidthScaleFromEl,
  ]);

  const handleRegionZoomAction = useCallback(
    (action: 'actual' | 'fit-page' | 'fit-width' | 'fit-visible') => {
      const stage = stageContainerRef.current;
      if (action === 'actual') {
        applyCenteredZoom(1.0, 'actual');
      } else if (action === 'fit-page') {
        applyCenteredZoom(computeFitPageScaleFromEl(stage), 'fit-page', { nx: 0.5, ny: 0.5 });
      } else if (action === 'fit-width') {
        const cur = getCurrentCenterPdfPoint();
        applyCenteredZoom(computeFitWidthScaleFromEl(stage), 'fit-width', { nx: 0.5, ny: cur.ny });
      } else {
        handleFitVisible();
      }
    },
    [
      applyCenteredZoom,
      computeFitPageScaleFromEl,
      computeFitWidthScaleFromEl,
      getCurrentCenterPdfPoint,
      handleFitVisible,
    ]
  );

  // Commit or cancel inline printer margin edit
  const commitMarginDraft = useCallback(
    (rawDraft: string, closeAfter: boolean) => {
      const parsed = parseFloat(rawDraft);
      if (Number.isFinite(parsed)) {
        const clamped = getSafePrinterMarginIn(parsed);
        onChangePrinterMarginInRef.current(clamped);
        setMarginInputDraft(formatScaleNumber(clamped));
      } else {
        setMarginInputDraft(formatScaleNumber(getSafePrinterMarginIn(printerMarginIn)));
      }
      if (closeAfter) {
        setMarginEditorOpen(false);
      }
    },
    [printerMarginIn]
  );

  const cancelMarginEdit = useCallback(() => {
    const prev = marginBeforeEditRef.current;
    onChangePrinterMarginInRef.current(prev);
    setMarginInputDraft(formatScaleNumber(prev));
    setMarginEditorOpen(false);
  }, []);

  // Auto-focus numeric input when margin editor opens
  useEffect(() => {
    if (!open || !marginEditorOpen) return;
    const raf = window.requestAnimationFrame(() => {
      marginInputRef.current?.focus();
      marginInputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, marginEditorOpen]);

  // Close margin editor on outside pointerdown (committing draft)
  useEffect(() => {
    if (!open || !marginEditorOpen) return;
    const handleOutside = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (marginPopoverRef.current?.contains(target) || marginChipRef.current?.contains(target)) {
        return;
      }
      commitMarginDraft(marginInputRef.current?.value ?? marginInputDraft, true);
    };
    window.addEventListener('pointerdown', handleOutside, true);
    return () => window.removeEventListener('pointerdown', handleOutside, true);
  }, [open, marginEditorOpen, marginInputDraft, commitMarginDraft]);

  // Auto-focus label input when "+ Custom" paper popover opens
  useEffect(() => {
    if (!open || !customPaperOpen) return;
    const raf = window.requestAnimationFrame(() => {
      customPaperLabelInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, customPaperOpen]);

  // Close "+ Custom" paper popover on outside pointerdown
  useEffect(() => {
    if (!open || !customPaperOpen) return;
    const handleOutside = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (
        customPaperPopoverRef.current?.contains(target) ||
        customPaperBtnRef.current?.contains(target)
      ) {
        return;
      }
      setCustomPaperOpen(false);
      setCustomPaperError(null);
    };
    window.addEventListener('pointerdown', handleOutside, true);
    return () => window.removeEventListener('pointerdown', handleOutside, true);
  }, [open, customPaperOpen]);

  const handleSubmitOverlayCustomPaper = () => {
    const w = parseFloat(customPaperW);
    const h = parseFloat(customPaperH);
    if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(h) || h <= 0) {
      setCustomPaperError('Enter valid positive width and height in inches.');
      return;
    }
    if (w > 200 || h > 200) {
      setCustomPaperError('Dimensions must be 200" or less.');
      return;
    }
    onAddCustomPaperSize({ label: customPaperLabel, widthIn: w, heightIn: h });
    setCustomPaperLabel('');
    setCustomPaperW('');
    setCustomPaperH('');
    setCustomPaperError(null);
    setCustomPaperOpen(false);
  };

  // ResizeObserver so container resizes trigger crisp slice updates
  useEffect(() => {
    if (!open) return;
    const el = stageContainerRef.current;
    if (!el) return;
    const onResize = () => setSliceTrigger((n) => n + 1);
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(onResize);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [open]);

  // Close zoom popover menu on outside pointerdown
  useEffect(() => {
    if (!open || !zoomMenuOpen) return;
    const handleOutside = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (zoomMenuRef.current?.contains(target) || zoomWrapRef.current?.contains(target)) {
        return;
      }
      setZoomMenuOpen(false);
    };
    window.addEventListener('pointerdown', handleOutside, true);
    return () => window.removeEventListener('pointerdown', handleOutside, true);
  }, [open, zoomMenuOpen]);

  // Non-passive Ctrl/Meta + Wheel cursor-anchored zoom matching App.tsx main viewport exactly
  useEffect(() => {
    if (!open) return;
    const stage = stageContainerRef.current;
    if (!stage) return;

    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();

      const pageEl = pageSurfaceRef.current;
      if (!pageEl) return;

      const oldScale = regionScaleRef.current;
      const rawFactor = Math.exp(-e.deltaY * 0.0022);
      const factor = Math.max(0.75, Math.min(1.35, rawFactor));
      const nextScale = Number(clampRegionScale(oldScale * factor).toFixed(3));
      if (Math.abs(nextScale - oldScale) < 0.0005) return;

      const { stageRect, pageRect, pageOffsetLeft, pageOffsetTop } = getPageScrollOffsets(
        stage,
        pageEl
      );
      if (pageRect.width <= 0 || pageRect.height <= 0) return;

      // Compute exact PDF point under cursor using the DOM's currently rendered scale
      const domScale = Math.max(0.01, pageRect.width / pageWidthPtRef.current);
      const cursorViewportX = e.clientX - stageRect.left;
      const cursorViewportY = e.clientY - stageRect.top;
      const pdfX = (stage.scrollLeft + cursorViewportX - pageOffsetLeft) / domScale;
      const pdfY = (stage.scrollTop + cursorViewportY - pageOffsetTop) / domScale;

      pendingZoomAnchorRef.current = {
        targetScale: nextScale,
        pdfX,
        pdfY,
        cursorViewportX,
        cursorViewportY,
      };
      regionScaleRef.current = nextScale;
      setRegionScale(nextScale);
      setRegionZoomMode('custom');
    };

    stage.addEventListener('wheel', handleWheel, { passive: false });
    return () => stage.removeEventListener('wheel', handleWheel);
  }, [open, clampRegionScale, getPageScrollOffsets]);

  // Spacebar hold tracking for hand panning + Escape handling
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (marginEditorOpenRef.current) {
          cancelMarginEdit();
        } else if (customPaperOpenRef.current) {
          setCustomPaperOpen(false);
          setCustomPaperError(null);
        } else if (zoomMenuOpenRef.current) {
          setZoomMenuOpen(false);
        } else {
          onCancel();
        }
        return;
      }
      if (e.code === 'Space' || e.key === ' ') {
        const tag = (document.activeElement as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        e.preventDefault();
        if (!spacePressedRef.current) {
          spacePressedRef.current = true;
          setSpacePressed(true);
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.key === ' ') {
        spacePressedRef.current = false;
        setSpacePressed(false);
      }
    };
    const onBlur = () => {
      spacePressedRef.current = false;
      setSpacePressed(false);
      panRef.current = null;
      setIsPanning(false);
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [open, onCancel, cancelMarginEdit]);

  // Render fast base page image for instant 60 FPS CSS zoom & pan
  useEffect(() => {
    const canRender = Boolean(pdfDoc || isDesktopPdfiumActiveForDoc(tabId, docRevision));
    if (!open || !canRender || pageNumber < 1) return;
    let cancelled = false;
    let baseRenderTask: { cancel: () => void; promise: Promise<void> } | null = null;
    setLoadingPage(true);
    inkBoundsCacheRef.current = null;

    const setNextUrl = (nextUrl: string | null) => {
      const prev = blobUrlRef.current;
      blobUrlRef.current = nextUrl;
      setPageBlobUrl(nextUrl);
      if (prev && prev !== nextUrl) {
        try {
          URL.revokeObjectURL(prev);
        } catch {
          // ignore
        }
      }
    };

    const run = async () => {
      const { shouldRenderPdfPage, filteredAnnotations } = filterAnnotationsForPrintWhat(
        pageAnnotations,
        printWhat
      );
      let page: PDFPageProxy | null = null;
      let decodedBitmap: ImageBitmap | null = null;
      const canvas = document.createElement('canvas');

      try {
        let baseWidthPt = pageWIn * 72;
        let baseHeightPt = pageHIn * 72;

        let cachedBlob: Blob | null = null;
        if (shouldRenderPdfPage) {
          cachedBlob = await pageRenderCache.getPreviewBlob(tabId, docRevision, pageNumber);
          if (cancelled) return;
        }

        if (shouldRenderPdfPage && cachedBlob && filteredAnnotations.length === 0) {
          const url = URL.createObjectURL(cachedBlob);
          if (cancelled) {
            URL.revokeObjectURL(url);
            return;
          }
          setNextUrl(url);
          return;
        }

        if (shouldRenderPdfPage && cachedBlob && typeof createImageBitmap === 'function') {
          try {
            decodedBitmap = await createImageBitmap(cachedBlob);
            if (cancelled) return;
            canvas.width = Math.max(1, decodedBitmap.width);
            canvas.height = Math.max(1, decodedBitmap.height);
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.fillStyle = '#ffffff';
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              ctx.drawImage(decodedBitmap, 0, 0, canvas.width, canvas.height);
              if (filteredAnnotations.length > 0) {
                await drawAnnotationsOnThumbnailCanvas({
                  ctx,
                  pageAnnotations: filteredAnnotations,
                  canvasWidth: canvas.width,
                  canvasHeight: canvas.height,
                  baseWidthPt,
                  baseHeightPt,
                  measureSettings,
                  distanceScale,
                  forPrint: true,
                });
              }
            }
          } catch {
            decodedBitmap = null;
          }
        }

        if (!decodedBitmap) {
          if (baseWidthPt <= 0 || baseHeightPt <= 0) {
            const pdfiumDims = await tryResolvePdfiumPageDimsPt(tabId, docRevision, pageNumber);
            if (cancelled) return;
            if (pdfiumDims) {
              baseWidthPt = pdfiumDims.width;
              baseHeightPt = pdfiumDims.height;
            }
          }

          let renderedRegionBase = false;
          if (baseWidthPt > 0 && baseHeightPt > 0) {
            const maxSide = 1800;
            const renderScale = Math.min(2.2, maxSide / Math.max(1, baseWidthPt, baseHeightPt));
            const targetW = Math.max(1, Math.round(baseWidthPt * renderScale));
            const targetH = Math.max(1, Math.round(baseHeightPt * renderScale));

            if (shouldRenderPdfPage) {
              canvas.width = targetW;
              canvas.height = targetH;
              const ctx = canvas.getContext('2d');
              if (!ctx) return;
              ctx.fillStyle = '#ffffff';
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              renderedRegionBase = Boolean(
                await renderPrintPageViaPdfiumToCanvas({
                  docKey: tabId,
                  docRevision,
                  pageNumber,
                  fullWidthPx: targetW,
                  fullHeightPx: targetH,
                  targetCanvas: canvas,
                  targetCtx: ctx,
                  canvasW: canvas.width,
                  canvasH: canvas.height,
                  tier: 'fg',
                  isCancelled: () => cancelled,
                })
              );
              if (cancelled) return;
              if (renderedRegionBase && filteredAnnotations.length > 0) {
                await drawAnnotationsOnThumbnailCanvas({
                  ctx,
                  pageAnnotations: filteredAnnotations,
                  canvasWidth: canvas.width,
                  canvasHeight: canvas.height,
                  baseWidthPt,
                  baseHeightPt,
                  measureSettings,
                  distanceScale,
                  forPrint: true,
                });
              }
            } else {
              canvas.width = targetW;
              canvas.height = targetH;
              const ctx = canvas.getContext('2d');
              if (!ctx) return;
              ctx.fillStyle = '#ffffff';
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              if (filteredAnnotations.length > 0) {
                await drawAnnotationsOnThumbnailCanvas({
                  ctx,
                  pageAnnotations: filteredAnnotations,
                  canvasWidth: canvas.width,
                  canvasHeight: canvas.height,
                  baseWidthPt,
                  baseHeightPt,
                  measureSettings,
                  distanceScale,
                  forPrint: true,
                });
              }
              renderedRegionBase = true;
            }
          }

          if (!renderedRegionBase) {
            const doc = pdfDoc ?? (await ensurePdfJsDoc(tabId, 'print-studio-region-preview'));
            if (cancelled || !doc) return;
            page = await doc.getPage(pageNumber);
            if (cancelled) return;
            const vp1 = page.getViewport({ scale: 1 });
            baseWidthPt = vp1.width;
            baseHeightPt = vp1.height;
            const maxSide = 1800;
            const renderScale = Math.min(2.2, maxSide / Math.max(1, baseWidthPt, baseHeightPt));

            if (shouldRenderPdfPage) {
              const vp = page.getViewport({ scale: renderScale });
              canvas.width = Math.max(1, Math.round(vp.width));
              canvas.height = Math.max(1, Math.round(vp.height));
              const ctx = canvas.getContext('2d');
              if (!ctx) return;
              ctx.fillStyle = '#ffffff';
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              baseRenderTask = page.render({
                canvas,
                canvasContext: ctx,
                viewport: vp,
                intent: 'print',
              });
              await baseRenderTask.promise;
              baseRenderTask = null;
              if (cancelled) return;
              if (filteredAnnotations.length > 0) {
                await drawAnnotationsOnThumbnailCanvas({
                  ctx,
                  pageAnnotations: filteredAnnotations,
                  canvasWidth: canvas.width,
                  canvasHeight: canvas.height,
                  baseWidthPt,
                  baseHeightPt,
                  measureSettings,
                  distanceScale,
                  forPrint: true,
                });
              }
            } else {
              canvas.width = Math.max(1, Math.round(baseWidthPt * renderScale));
              canvas.height = Math.max(1, Math.round(baseHeightPt * renderScale));
              const ctx = canvas.getContext('2d');
              if (!ctx) return;
              ctx.fillStyle = '#ffffff';
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              if (filteredAnnotations.length > 0) {
                await drawAnnotationsOnThumbnailCanvas({
                  ctx,
                  pageAnnotations: filteredAnnotations,
                  canvasWidth: canvas.width,
                  canvasHeight: canvas.height,
                  baseWidthPt,
                  baseHeightPt,
                  measureSettings,
                  distanceScale,
                  forPrint: true,
                });
              }
            }
          }
        }

        if (cancelled) return;
        baseImgNaturalWRef.current = canvas.width;
        const outBlob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'));
        if (cancelled || !outBlob) return;
        const url = URL.createObjectURL(outBlob);
        if (cancelled) {
          URL.revokeObjectURL(url);
          return;
        }
        setNextUrl(url);
      } catch (err) {
        if (
          !cancelled &&
          !(err instanceof Error && err.name === 'RenderingCancelledException')
        ) {
          console.error('Region picker page render failed:', err);
        }
      } finally {
        if (decodedBitmap) {
          try {
            decodedBitmap.close();
          } catch {
            // ignore
          }
        }
        canvas.width = 0;
        canvas.height = 0;
        if (page) {
          const win = virtualWindowRef.current;
          if (pageNumber < win.start || pageNumber > win.end) {
            try {
              page.cleanup();
            } catch {
              // ignore
            }
          }
        }
        if (!cancelled) setLoadingPage(false);
      }
    };

    void run();
    return () => {
      cancelled = true;
      if (baseRenderTask) {
        try {
          baseRenderTask.cancel();
        } catch {
          // ignore
        }
      }
    };
  }, [
    open,
    pdfDoc,
    tabId,
    docRevision,
    pageNumber,
    pageWIn,
    pageHIn,
    pageAnnotations,
    printWhat,
    measureSettings,
    distanceScale,
  ]);

  // Debounced crisp visible-slice canvas render (~120ms after zoom/scroll settles, matching main viewport sharpness from 25% to 3200%)
  useEffect(() => {
    const canRender = Boolean(pdfDoc || isDesktopPdfiumActiveForDoc(tabId, docRevision));
    if (!open || !canRender || pageNumber < 1) return;
    let cancelled = false;

    const timerId = window.setTimeout(() => {
      if (cancelled) return;
      const stage = stageContainerRef.current;
      const pageEl = pageSurfaceRef.current;
      if (!stage || !pageEl) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const curScale = regionScaleRef.current;
      const dispWNow = Math.max(1, pageWidthPt * curScale);
      const dispHNow = Math.max(1, pageHeightPt * curScale);
      const targetEffectiveScale = curScale * dpr;
      const baseNaturalW = baseImgNaturalWRef.current || baseImgRef.current?.naturalWidth || 0;
      const baseEffectiveScale = baseNaturalW > 0 ? baseNaturalW / pageWidthPt : 0;

      // Only render high-res slice when zoomed past the base image's native sharpness
      if (baseEffectiveScale > 0 && targetEffectiveScale <= baseEffectiveScale * 1.05) {
        setHiResSliceNorm(null);
        if (hiResCanvasRef.current) {
          hiResCanvasRef.current.width = 0;
          hiResCanvasRef.current.height = 0;
        }
        return;
      }

      const stageRect = stage.getBoundingClientRect();
      const pageRect = pageEl.getBoundingClientRect();
      const overscanPx = 120;
      const visLeft = Math.max(0, stageRect.left - pageRect.left - overscanPx);
      const visTop = Math.max(0, stageRect.top - pageRect.top - overscanPx);
      const visRight = Math.min(dispWNow, stageRect.right - pageRect.left + overscanPx);
      const visBottom = Math.min(dispHNow, stageRect.bottom - pageRect.top + overscanPx);
      const sliceCssW = visRight - visLeft;
      const sliceCssH = visBottom - visTop;
      if (sliceCssW < 4 || sliceCssH < 4) return;

      // Cancel any previous in-flight visible-slice render task
      if (activeHiResTaskRef.current) {
        try {
          activeHiResTaskRef.current.cancel();
        } catch {
          // ignore
        }
        activeHiResTaskRef.current = null;
      }

      const runSliceRender = async () => {
        const { shouldRenderPdfPage, filteredAnnotations } = filterAnnotationsForPrintWhat(
          pageAnnotations,
          printWhat
        );
        let page: PDFPageProxy | null = null;
        const tempCanvas = document.createElement('canvas');

        try {
          const maxSidePx = 4096;
          const maxPixels = 16_000_000;
          const desiredW = sliceCssW * dpr;
          const desiredH = sliceCssH * dpr;
          const capFactor = Math.min(
            1,
            maxSidePx / Math.max(1, desiredW),
            maxSidePx / Math.max(1, desiredH),
            Math.sqrt(maxPixels / Math.max(1, desiredW * desiredH))
          );
          const renderScale = targetEffectiveScale * capFactor;
          const originPtX = visLeft / curScale;
          const originPtY = visTop / curScale;
          const slicePtW = sliceCssW / curScale;
          const slicePtH = sliceCssH / curScale;

          const canvasW = Math.max(1, Math.round(slicePtW * renderScale));
          const canvasH = Math.max(1, Math.round(slicePtH * renderScale));
          tempCanvas.width = canvasW;
          tempCanvas.height = canvasH;
          const ctx = tempCanvas.getContext('2d');
          if (!ctx) return;

          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvasW, canvasH);

          let baseW = pageWidthPt;
          let baseH = pageHeightPt;

          if (shouldRenderPdfPage) {
            const fullW = Math.max(1, Math.round(baseW * renderScale));
            const fullH = Math.max(1, Math.round(baseH * renderScale));
            const clipX = Math.max(0, Math.min(fullW - 1, Math.floor(originPtX * renderScale)));
            const clipY = Math.max(0, Math.min(fullH - 1, Math.floor(originPtY * renderScale)));
            const clipRight = Math.min(fullW, Math.ceil((originPtX + slicePtW) * renderScale));
            const clipBottom = Math.min(fullH, Math.ceil((originPtY + slicePtH) * renderScale));
            const clipW = Math.max(1, clipRight - clipX);
            const clipH = Math.max(1, clipBottom - clipY);

            const renderedViaPdfium = Boolean(
              await renderPrintPageViaPdfiumToCanvas({
                docKey: tabId,
                docRevision,
                pageNumber,
                fullWidthPx: fullW,
                fullHeightPx: fullH,
                clip: {
                  x: clipX,
                  y: clipY,
                  w: clipW,
                  h: clipH,
                  dstX: clipX - originPtX * renderScale,
                  dstY: clipY - originPtY * renderScale,
                  dstW: clipW,
                  dstH: clipH,
                },
                targetCanvas: tempCanvas,
                targetCtx: ctx,
                canvasW,
                canvasH,
                tier: 'fg',
                isCancelled: () => cancelled,
              })
            );
            if (cancelled) return;

            if (!renderedViaPdfium) {
              const doc = pdfDoc ?? (await ensurePdfJsDoc(tabId, 'print-studio-tiled-preview'));
              if (cancelled || !doc) return;
              page = await doc.getPage(pageNumber);
              if (cancelled) return;
              const baseVp = page.getViewport({ scale: 1 });
              baseW = baseVp.width;
              baseH = baseVp.height;

              const vp = page.getViewport({
                scale: renderScale,
                offsetX: -originPtX * renderScale,
                offsetY: -originPtY * renderScale,
              });
              const task = page.render({
                canvas: tempCanvas,
                canvasContext: ctx,
                viewport: vp,
                intent: 'print',
              });
              activeHiResTaskRef.current = task;
              await task.promise;
              if (activeHiResTaskRef.current === task) {
                activeHiResTaskRef.current = null;
              }
              if (cancelled) return;
            }
          }

          if (filteredAnnotations.length > 0) {
            ctx.save();
            ctx.translate(-originPtX * renderScale, -originPtY * renderScale);
            await drawAnnotationsOnThumbnailCanvas({
              ctx,
              pageAnnotations: filteredAnnotations,
              canvasWidth: baseW * renderScale,
              canvasHeight: baseH * renderScale,
              baseWidthPt: baseW,
              baseHeightPt: baseH,
              measureSettings,
              distanceScale,
              forPrint: true,
            });
            ctx.restore();
            if (cancelled) return;
          }

          const targetCanvas = hiResCanvasRef.current;
          if (!targetCanvas || cancelled) return;
          targetCanvas.width = canvasW;
          targetCanvas.height = canvasH;
          const targetCtx = targetCanvas.getContext('2d');
          if (targetCtx) {
            targetCtx.clearRect(0, 0, canvasW, canvasH);
            targetCtx.drawImage(tempCanvas, 0, 0);
            setHiResSliceNorm({
              nx: visLeft / dispWNow,
              ny: visTop / dispHNow,
              nw: sliceCssW / dispWNow,
              nh: sliceCssH / dispHNow,
            });
          }
        } catch (err) {
          if (
            !cancelled &&
            !(err instanceof Error && err.name === 'RenderingCancelledException')
          ) {
            console.error('Region picker high-zoom slice render failed:', err);
          }
        } finally {
          tempCanvas.width = 0;
          tempCanvas.height = 0;
          if (page) {
            const win = virtualWindowRef.current;
            if (pageNumber < win.start || pageNumber > win.end) {
              try {
                page.cleanup();
              } catch {
                // ignore
              }
            }
          }
        }
      };

      void runSliceRender();
    }, 120);

    return () => {
      cancelled = true;
      window.clearTimeout(timerId);
      if (activeHiResTaskRef.current) {
        try {
          activeHiResTaskRef.current.cancel();
        } catch {
          // ignore
        }
        activeHiResTaskRef.current = null;
      }
    };
  }, [
    open,
    pdfDoc,
    pageNumber,
    pageWidthPt,
    pageHeightPt,
    regionScale,
    sliceTrigger,
    pageBlobUrl,
    pageAnnotations,
    printWhat,
    measureSettings,
    distanceScale,
  ]);

  useEffect(() => {
    const hiResCanvas = hiResCanvasRef.current;
    return () => {
      if (blobUrlRef.current) {
        try {
          URL.revokeObjectURL(blobUrlRef.current);
        } catch {
          // ignore
        }
        blobUrlRef.current = null;
      }
      if (activeHiResTaskRef.current) {
        try {
          activeHiResTaskRef.current.cancel();
        } catch {
          // ignore
        }
        activeHiResTaskRef.current = null;
      }
      if (hiResCanvas) {
        hiResCanvas.width = 0;
        hiResCanvas.height = 0;
      }
    };
  }, []);

  // Pointer drag state (draw / move / resize)
  const dragRef = useRef<
    | {
        mode: 'draw';
        startX: number;
        startY: number;
        startClientX: number;
        startClientY: number;
        hasDragged: boolean;
      }
    | {
        mode: 'move';
        startX: number;
        startY: number;
        orig: NormRect;
      }
    | {
        mode: 'resize';
        handle: ResizeHandle;
        startX: number;
        startY: number;
        orig: NormRect;
      }
    | null
  >(null);

  const clientToNorm = (clientX: number, clientY: number): { nx: number; ny: number } | null => {
    const el = pageSurfaceRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      nx: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
      ny: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
    };
  };

  useEffect(() => {
    if (!open) return;
    const MIN_NORM = 0.015;

    const handlePointerMove = (e: PointerEvent) => {
      const pan = panRef.current;
      if (pan) {
        const stage = stageContainerRef.current;
        if (stage) {
          stage.scrollLeft = pan.startScrollLeft - (e.clientX - pan.startClientX);
          stage.scrollTop = pan.startScrollTop - (e.clientY - pan.startClientY);
        }
        return;
      }

      const drag = dragRef.current;
      if (!drag) return;
      const pt = clientToNorm(e.clientX, e.clientY);
      if (!pt) return;

      if (drag.mode === 'draw') {
        if (!drag.hasDragged) {
          const distPx = Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY);
          if (distPx < 4) return;
          drag.hasDragged = true;
        }
        const x1 = Math.min(drag.startX, pt.nx);
        const y1 = Math.min(drag.startY, pt.ny);
        const x2 = Math.max(drag.startX, pt.nx);
        const y2 = Math.max(drag.startY, pt.ny);
        setDraftRegion({
          x: x1,
          y: y1,
          width: Math.max(MIN_NORM, Math.min(1 - x1, x2 - x1)),
          height: Math.max(MIN_NORM, Math.min(1 - y1, y2 - y1)),
        });
      } else if (drag.mode === 'move') {
        const dx = pt.nx - drag.startX;
        const dy = pt.ny - drag.startY;
        const nextX = Math.max(0, Math.min(1 - drag.orig.width, drag.orig.x + dx));
        const nextY = Math.max(0, Math.min(1 - drag.orig.height, drag.orig.y + dy));
        setDraftRegion({
          x: nextX,
          y: nextY,
          width: drag.orig.width,
          height: drag.orig.height,
        });
      } else if (drag.mode === 'resize') {
        const { orig, handle } = drag;
        let left = orig.x;
        let top = orig.y;
        let right = orig.x + orig.width;
        let bottom = orig.y + orig.height;
        const dx = pt.nx - drag.startX;
        const dy = pt.ny - drag.startY;

        if (handle.includes('w')) {
          left = Math.max(0, Math.min(right - MIN_NORM, orig.x + dx));
        }
        if (handle.includes('e')) {
          right = Math.min(1, Math.max(left + MIN_NORM, orig.x + orig.width + dx));
        }
        if (handle.includes('n')) {
          top = Math.max(0, Math.min(bottom - MIN_NORM, orig.y + dy));
        }
        if (handle.includes('s')) {
          bottom = Math.min(1, Math.max(top + MIN_NORM, orig.y + orig.height + dy));
        }
        setDraftRegion({
          x: left,
          y: top,
          width: Math.max(MIN_NORM, right - left),
          height: Math.max(MIN_NORM, bottom - top),
        });
      }
    };

    const handlePointerUp = () => {
      if (panRef.current) {
        panRef.current = null;
        setIsPanning(false);
        setSliceTrigger((n) => n + 1);
      }
      dragRef.current = null;
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [open]);

  if (!open) return null;

  const dispW = Math.max(1, Math.round(pageWidthPt * regionScale));
  const dispH = Math.max(1, Math.round(pageHeightPt * regionScale));

  const regWIn = draftRegion ? draftRegion.width * pageWIn : 0;
  const regHIn = draftRegion ? draftRegion.height * pageHIn : 0;
  const fitInfo = draftRegion
    ? evaluateRegionFitOnPaper(
        regWIn,
        regHIn,
        paperSizeId,
        allOverlayPaperSizes,
        orientation,
        autoRotate
      )
    : null;

  const paperSpec = getPaperSpecById(paperSizeId, allOverlayPaperSizes);
  const snapPaperShortLabel =
    paperSizeId === 'match-pdf' ? '8.5×11"' : paperSpec.shortLabel.replace(/\s+/g, '');

  const handleSnapToPaper = () => {
    // Snap to FULL physical paper dimensions (e.g. 8.5" x 11")
    const rawW = paperSpec.widthIn ?? 8.5;
    const rawH = paperSpec.heightIn ?? 11;
    const shortSide = Math.min(rawW, rawH);
    const longSide = Math.max(rawW, rawH);
    const naturalLandscape = draftRegion ? regWIn >= regHIn : pageWIn >= pageHIn;
    const wantLandscape =
      orientation === 'landscape'
        ? true
        : orientation === 'portrait'
        ? false
        : naturalLandscape;
    const targetWIn = Math.min(pageWIn, wantLandscape ? longSide : shortSide);
    const targetHIn = Math.min(pageHIn, wantLandscape ? shortSide : longSide);
    const nextW = Math.max(0.02, Math.min(1, targetWIn / Math.max(0.1, pageWIn)));
    const nextH = Math.max(0.02, Math.min(1, targetHIn / Math.max(0.1, pageHIn)));

    // Center on existing box if present, otherwise center in the currently visible viewport
    let cx: number;
    let cy: number;
    if (draftRegion) {
      cx = draftRegion.x + draftRegion.width / 2;
      cy = draftRegion.y + draftRegion.height / 2;
    } else {
      const vpCenter = getCurrentCenterPdfPoint();
      cx = vpCenter.nx;
      cy = vpCenter.ny;
    }
    const nextX = Math.max(0, Math.min(1 - nextW, cx - nextW / 2));
    const nextY = Math.max(0, Math.min(1 - nextH, cy - nextH / 2));
    setDraftRegion({ x: nextX, y: nextY, width: nextW, height: nextH });
  };

  const handleFlipOrientation = () => {
    if (!draftRegion) return;
    const nextWIn = Math.min(pageWIn, regHIn);
    const nextHIn = Math.min(pageHIn, regWIn);
    const nextW = Math.max(0.02, Math.min(1, nextWIn / Math.max(0.1, pageWIn)));
    const nextH = Math.max(0.02, Math.min(1, nextHIn / Math.max(0.1, pageHIn)));
    const cx = draftRegion.x + draftRegion.width / 2;
    const cy = draftRegion.y + draftRegion.height / 2;
    const nextX = Math.max(0, Math.min(1 - nextW, cx - nextW / 2));
    const nextY = Math.max(0, Math.min(1 - nextH, cy - nextH / 2));
    setDraftRegion({ x: nextX, y: nextY, width: nextW, height: nextH });
  };

  const handles: Array<{ id: ResizeHandle; className: string; cursor: string }> = [
    { id: 'nw', className: '-top-1.5 -left-1.5', cursor: 'nwse-resize' },
    { id: 'n', className: '-top-1.5 left-1/2 -translate-x-1/2', cursor: 'ns-resize' },
    { id: 'ne', className: '-top-1.5 -right-1.5', cursor: 'nesw-resize' },
    { id: 'e', className: 'top-1/2 -right-1.5 -translate-y-1/2', cursor: 'ew-resize' },
    { id: 'se', className: '-bottom-1.5 -right-1.5', cursor: 'nwse-resize' },
    { id: 's', className: '-bottom-1.5 left-1/2 -translate-x-1/2', cursor: 'ns-resize' },
    { id: 'sw', className: '-bottom-1.5 -left-1.5', cursor: 'nesw-resize' },
    { id: 'w', className: 'top-1/2 -left-1.5 -translate-y-1/2', cursor: 'ew-resize' },
  ];

  const safeMarginIn = getSafePrinterMarginIn(printerMarginIn);
  const resolvedRegionM = normalizeMarginSidesIn(marginsIn ?? safeMarginIn);
  const boxWidthPx = draftRegion ? draftRegion.width * dispW : 0;
  const boxHeightPx = draftRegion ? draftRegion.height * dispH : 0;
  const badgeAbove = draftRegion ? draftRegion.y * dispH > 38 : true;
  const clampedMarginLeft = Math.min(
    resolvedRegionM.left * 72 * regionScale,
    Math.max(0, boxWidthPx / 2 - 0.5)
  );
  const clampedMarginRight = Math.min(
    resolvedRegionM.right * 72 * regionScale,
    Math.max(0, boxWidthPx / 2 - 0.5)
  );
  const clampedMarginTop = Math.min(
    resolvedRegionM.top * 72 * regionScale,
    Math.max(0, boxHeightPx / 2 - 0.5)
  );
  const clampedMarginBottom = Math.min(
    resolvedRegionM.bottom * 72 * regionScale,
    Math.max(0, boxHeightPx / 2 - 0.5)
  );
  const showAmberMarginBand =
    Boolean(draftRegion) &&
    (resolvedRegionM.top > 0 ||
      resolvedRegionM.right > 0 ||
      resolvedRegionM.bottom > 0 ||
      resolvedRegionM.left > 0) &&
    boxWidthPx > 4 &&
    boxHeightPx > 4 &&
    (clampedMarginLeft > 0.5 ||
      clampedMarginRight > 0.5 ||
      clampedMarginTop > 0.5 ||
      clampedMarginBottom > 0.5);

  const physicalBuiltinPapers = BUILTIN_PRINT_PAPER_SIZES.filter((p) => p.id !== 'match-pdf');
  const panCursorClass = isPanning
    ? 'cursor-grabbing'
    : spacePressed
    ? 'cursor-grab'
    : '';

  const openZoomDropdown = (anchorEl: HTMLElement | null) => {
    setMarginEditorOpen(false);
    setCustomPaperOpen(false);
    setCustomPaperError(null);
    if (!zoomMenuOpen && anchorEl) {
      const r = anchorEl.getBoundingClientRect();
      const menuW = 192;
      const left = Math.max(8, Math.min(window.innerWidth - menuW - 8, r.right - menuW));
      const top = Math.min(window.innerHeight - 280, r.bottom + 6);
      setZoomMenuPos({ top: Math.max(8, top), left });
    }
    setZoomMenuOpen((v) => !v);
  };

  const toggleMarginEditor = (anchorEl: HTMLElement | null) => {
    setZoomMenuOpen(false);
    setCustomPaperOpen(false);
    setCustomPaperError(null);
    if (!marginEditorOpen) {
      marginBeforeEditRef.current = safeMarginIn;
      setMarginInputDraft(formatScaleNumber(safeMarginIn));
      if (anchorEl) {
        const r = anchorEl.getBoundingClientRect();
        const popW = 248;
        const left = Math.max(8, Math.min(window.innerWidth - popW - 8, r.left));
        const top = Math.min(window.innerHeight - 160, r.bottom + 6);
        setMarginEditorPos({ top: Math.max(8, top), left });
      }
      setMarginEditorOpen(true);
    } else {
      commitMarginDraft(marginInputDraft, true);
    }
  };

  const toggleCustomPaperEditor = (anchorEl: HTMLElement | null) => {
    setZoomMenuOpen(false);
    setMarginEditorOpen(false);
    setCustomPaperError(null);
    if (!customPaperOpen) {
      if (anchorEl) {
        const r = anchorEl.getBoundingClientRect();
        const popW = 276;
        const left = Math.max(8, Math.min(window.innerWidth - popW - 8, r.left));
        const top = Math.min(window.innerHeight - 180, r.bottom + 6);
        setCustomPaperPos({ top: Math.max(8, top), left });
      }
      setCustomPaperOpen(true);
    } else {
      setCustomPaperOpen(false);
    }
  };

  return (
    <>
      <OverlayPortal id="print-studio-region-picker" open={open}>
        {({ zIndex, bringToFront }) => (
          <div
            onPointerDownCapture={bringToFront}
            style={{ zIndex: zIndex + 20 }}
            className="fixed inset-x-0 bottom-0 top-[32px] bg-slate-950/85 backdrop-blur-xs flex flex-col p-3"
          >
            <div className="flex-1 min-h-0 max-h-full bg-slate-900 rounded-xl border border-slate-700 shadow-2xl flex flex-col overflow-hidden">
              {/* Header Toolbar */}
              <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-slate-700 bg-slate-900 text-slate-100">
                <div className="flex flex-wrap items-center gap-2 min-w-0 text-xs">
                  <Crop className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span className="font-semibold text-white whitespace-nowrap">
                    Select Print Region
                  </span>
                  <span aria-hidden="true" className="text-slate-600">
                    ·
                  </span>
                  <span className="font-mono tabular-nums text-slate-300 whitespace-nowrap">
                    Page {pageNumber} ({pageWIn.toFixed(1)}×{pageHIn.toFixed(1)}&quot;)
                  </span>

                  {/* Compact in-overlay Paper Size selector (mirrors main Print Studio modal) */}
                  <div className="w-px h-4 bg-slate-700 mx-0.5 hidden sm:block" aria-hidden="true" />
                  <div className="flex items-center gap-1 flex-wrap" role="group" aria-label="Paper size">
                    <span className="text-[11px] text-slate-400 mr-0.5">Paper:</span>
                    {physicalBuiltinPapers.map((p) => {
                      const active = paperSizeId === p.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          title={p.label}
                          onClick={() => onChangePaperSizeId(p.id)}
                          className={`px-2 py-0.5 rounded text-[11px] font-medium border transition-colors whitespace-nowrap cursor-pointer ${
                            active
                              ? 'bg-blue-600 border-blue-400 text-white'
                              : 'bg-slate-800 border-slate-600 text-slate-300 hover:bg-slate-700 hover:text-white'
                          }`}
                        >
                          {p.shortLabel.replace(/\s+/g, '')}
                        </button>
                      );
                    })}
                    {customPaperSizes.map((p) => {
                      const active = paperSizeId === p.id;
                      return (
                        <div
                          key={p.id}
                          className={`inline-flex items-center rounded text-[11px] font-medium border transition-colors overflow-hidden ${
                            active
                              ? 'bg-blue-600 border-blue-400 text-white'
                              : 'bg-slate-800 border-slate-600 text-slate-300 hover:bg-slate-700 hover:text-white'
                          }`}
                        >
                          <button
                            type="button"
                            title={`${p.label} (${p.widthIn} × ${p.heightIn}")`}
                            onClick={() => onChangePaperSizeId(p.id)}
                            className="pl-2 pr-1 py-0.5 whitespace-nowrap cursor-pointer"
                          >
                            {p.label}
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteCustomPaperSize(p.id)}
                            title={`Remove ${p.label}`}
                            aria-label={`Remove ${p.label}`}
                            className={`px-1 py-0.5 transition-colors cursor-pointer ${
                              active
                                ? 'text-blue-100 hover:text-white hover:bg-blue-700/80'
                                : 'text-slate-400 hover:text-rose-300 hover:bg-slate-700'
                            }`}
                          >
                            <X className="w-2.5 h-2.5" />
                          </button>
                        </div>
                      );
                    })}
                    <button
                      ref={customPaperBtnRef}
                      type="button"
                      onClick={(e) => toggleCustomPaperEditor(e.currentTarget)}
                      title="Add a custom paper size"
                      className={`inline-flex items-center gap-0.5 px-2 py-0.5 rounded text-[11px] font-medium border transition-colors whitespace-nowrap cursor-pointer ${
                        customPaperOpen
                          ? 'bg-blue-600/30 border-blue-400 text-blue-100 ring-1 ring-blue-400/50'
                          : 'bg-slate-800/80 border-dashed border-slate-500 text-slate-300 hover:bg-slate-700 hover:border-slate-400 hover:text-white'
                      }`}
                    >
                      <Plus className="w-3 h-3" />
                      <span>Custom</span>
                    </button>
                    {driverPaperSizes.length > 0 && (
                      <select
                        aria-label="Additional printer driver paper sizes"
                        value={
                          driverPaperSizes.some((p) => p.id === paperSizeId) ? paperSizeId : ''
                        }
                        onChange={(e) => {
                          if (e.target.value) {
                            onChangePaperSizeId(e.target.value);
                          }
                        }}
                        className={`max-w-[145px] px-1.5 py-0.5 rounded border text-[11px] font-medium transition-colors focus:outline-none focus:border-blue-400 cursor-pointer ${
                          driverPaperSizes.some((p) => p.id === paperSizeId)
                            ? 'bg-blue-600 border-blue-400 text-white'
                            : 'bg-slate-800 border-slate-600 text-slate-300 hover:bg-slate-700 hover:text-white'
                        }`}
                      >
                        <option value="" className="bg-slate-900 text-slate-200">
                          + Printer sizes
                        </option>
                        {driverPaperSizes.map((ps) => (
                          <option key={ps.id} value={ps.id} className="bg-slate-900 text-slate-100">
                            {ps.label}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  {/* Clickable inline-editable Amber Print Margin chip (always visible even at 0") */}
                  <button
                    ref={marginChipRef}
                    type="button"
                    onClick={(e) => toggleMarginEditor(e.currentTarget)}
                    title="Click to change printer margin"
                    className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                      marginEditorOpen
                        ? 'bg-amber-500/30 border-amber-400 text-amber-100 ring-1 ring-amber-400/50'
                        : safeMarginIn > 0
                        ? 'bg-amber-500/15 border-amber-500/40 text-amber-200 hover:bg-amber-500/25 hover:border-amber-400/70'
                        : 'bg-slate-800/90 border-amber-500/30 text-amber-200/80 hover:bg-amber-500/15 hover:text-amber-100'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`w-2.5 h-2.5 rounded-[2px] border border-dashed shrink-0 ${
                        safeMarginIn > 0
                          ? 'border-amber-400 bg-amber-400/35'
                          : 'border-amber-400/50 bg-transparent'
                      }`}
                    />
                    <span className="font-mono tabular-nums">
                      {safeMarginIn > 0
                        ? `Margin: ${formatScaleNumber(safeMarginIn)}"`
                        : 'Margin: 0" (Borderless)'}
                    </span>
                    <Pencil className="w-2.5 h-2.5 opacity-70 shrink-0" />
                  </button>

                  {/* Non-blocking draw hint while no selection box exists */}
                  {!draftRegion && (
                    <span className="text-[11px] text-slate-400 italic whitespace-nowrap">
                      Drag on the page to draw a region, or click Snap to {snapPaperShortLabel}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  {/* Full Viewport Zoom Control Bar (matching RibbonToolbar) */}
                  <div ref={zoomWrapRef} className="relative">
                    <div className="flex items-center gap-0.5 font-mono tabular-nums bg-slate-800 border border-slate-600 rounded-md px-1 h-7">
                      <button
                        type="button"
                        disabled={regionScale <= REGION_MIN_SCALE + 0.001}
                        onClick={() => handleZoomStep('out')}
                        title="Zoom Out (or Ctrl+Scroll)"
                        className="p-1 rounded hover:bg-slate-700 text-slate-200 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                      >
                        <ZoomOut className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => openZoomDropdown(zoomWrapRef.current || e.currentTarget)}
                        onDoubleClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setZoomMenuOpen(false);
                          handleRegionZoomAction('fit-width');
                        }}
                        title="Zoom & Fit Options (Double-click for Fit Width · Space+Drag or Middle-Click to pan)"
                        className={`flex items-center gap-0.5 px-1.5 py-0.5 text-[11px] font-semibold rounded min-w-[60px] justify-center transition-colors cursor-pointer ${
                          zoomMenuOpen
                            ? 'bg-blue-600 text-white'
                            : 'hover:bg-slate-700 text-slate-100'
                        }`}
                      >
                        <span className="font-mono tabular-nums">
                          {Math.round(regionScale * 100)}%
                        </span>
                        <ChevronDown className="w-3 h-3 opacity-75" />
                      </button>
                      <button
                        type="button"
                        disabled={regionScale >= REGION_MAX_SCALE - 0.001}
                        onClick={() => handleZoomStep('in')}
                        title="Zoom In (up to 3200% · or Ctrl+Scroll)"
                        className="p-1 rounded hover:bg-slate-700 text-slate-200 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                      >
                        <ZoomIn className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="w-px h-5 bg-slate-700 mx-0.5" aria-hidden="true" />

                  <button
                    type="button"
                    onClick={handleSnapToPaper}
                    title={`Drop or snap box to full ${snapPaperShortLabel} sheet dimensions so you can drag it over a detail at 100% true scale`}
                    className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-emerald-100 bg-emerald-700/80 hover:bg-emerald-600 border border-emerald-500/50 rounded-md whitespace-nowrap cursor-pointer transition-colors"
                  >
                    <Scan className="w-3.5 h-3.5" />
                    <span>Snap to {snapPaperShortLabel}</span>
                  </button>

                  <button
                    type="button"
                    disabled={!draftRegion}
                    onClick={handleFlipOrientation}
                    title="Swap box width and height (portrait ↔ landscape)"
                    className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-600 rounded-md whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-slate-800 transition-colors"
                  >
                    <FlipHorizontal2 className="w-3.5 h-3.5" />
                    <span>Flip Orientation</span>
                  </button>

                  {draftRegion && (
                    <button
                      type="button"
                      onClick={() => setDraftRegion(null)}
                      title="Clear selection box and draw a new region from scratch"
                      className="flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-slate-300 hover:text-rose-200 bg-slate-800 hover:bg-slate-700 border border-slate-600 rounded-md whitespace-nowrap cursor-pointer transition-colors"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Clear</span>
                    </button>
                  )}

                  <div className="w-px h-5 bg-slate-700 mx-0.5" aria-hidden="true" />

                  <button
                    type="button"
                    onClick={onCancel}
                    className="px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white hover:bg-slate-800 rounded-md cursor-pointer"
                  >
                    Cancel
                  </button>

                  <button
                    type="button"
                    disabled={!draftRegion || !fitInfo}
                    onClick={() => {
                      if (!draftRegion || !fitInfo) return;
                      onCommit(
                        {
                          pageNumber,
                          x: draftRegion.x,
                          y: draftRegion.y,
                          width: draftRegion.width,
                          height: draftRegion.height,
                        },
                        fitInfo
                      );
                    }}
                    className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-blue-600 rounded-md shadow-xs whitespace-nowrap cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Use Region</span>
                  </button>
                </div>
              </div>

              {/* Scrollable Interactive Page Stage (mirrors main PDF viewport sizing & overflow) */}
              <div
                ref={stageContainerRef}
                onScroll={() => setSliceTrigger((n) => n + 1)}
                onPointerDown={(e) => {
                  if (e.button === 1 || (e.button === 0 && spacePressedRef.current)) {
                    const stage = stageContainerRef.current;
                    if (!stage) return;
                    e.preventDefault();
                    e.stopPropagation();
                    panRef.current = {
                      startClientX: e.clientX,
                      startClientY: e.clientY,
                      startScrollLeft: stage.scrollLeft,
                      startScrollTop: stage.scrollTop,
                    };
                    setIsPanning(true);
                  }
                }}
                onAuxClick={(e) => {
                  if (e.button === 1) e.preventDefault();
                }}
                className={`flex-1 min-h-0 overflow-auto bg-slate-950 select-none relative ${panCursorClass}`}
              >
                <div
                  style={{
                    minWidth: '100%',
                    minHeight: '100%',
                    width: `${dispW + REGION_STAGE_PAD_PX * 2}px`,
                    height: `${dispH + REGION_STAGE_PAD_PX * 2}px`,
                    padding: `${REGION_STAGE_PAD_PX}px`,
                    boxSizing: 'border-box',
                  }}
                  className="flex items-center justify-center"
                >
                  <div
                    ref={pageSurfaceRef}
                    style={{
                      width: `${dispW}px`,
                      height: `${dispH}px`,
                      maxWidth: 'none',
                      maxHeight: 'none',
                      transformOrigin: 'top left',
                    }}
                    onPointerDown={(e) => {
                      if (e.button !== 0 || spacePressedRef.current) return;
                      const pt = clientToNorm(e.clientX, e.clientY);
                      if (!pt) return;
                      e.preventDefault();
                      dragRef.current = {
                        mode: 'draw',
                        startX: pt.nx,
                        startY: pt.ny,
                        startClientX: e.clientX,
                        startClientY: e.clientY,
                        hasDragged: false,
                      };
                    }}
                    data-pdf-paper="true"
                    className={`relative bg-white shadow-2xl border border-slate-600 shrink-0 ${
                      panCursorClass || 'cursor-crosshair'
                    }`}
                  >
                    {/* Base page image (instant 60 FPS CSS scaling during active zoom/pan) */}
                    {pageBlobUrl ? (
                      <img
                        ref={baseImgRef}
                        src={pageBlobUrl}
                        alt="Page for region selection"
                        draggable={false}
                        onLoad={(e) => {
                          baseImgNaturalWRef.current = e.currentTarget.naturalWidth;
                          setSliceTrigger((n) => n + 1);
                        }}
                        className="w-full h-full object-fill pointer-events-none select-none"
                      />
                    ) : (
                      <div className="absolute inset-0 flex items-center justify-center bg-white">
                        {loadingPage && <Loader2 className="w-6 h-6 animate-spin text-slate-400" />}
                      </div>
                    )}

                    {/* Debounced high-res visible-slice canvas overlay for crisp detail from 25% to 3200% */}
                    <canvas
                      ref={hiResCanvasRef}
                      aria-hidden="true"
                      style={
                        hiResSliceNorm
                          ? {
                              left: `${hiResSliceNorm.nx * 100}%`,
                              top: `${hiResSliceNorm.ny * 100}%`,
                              width: `${hiResSliceNorm.nw * 100}%`,
                              height: `${hiResSliceNorm.nh * 100}%`,
                            }
                          : { display: 'none' }
                      }
                      className="absolute pointer-events-none select-none"
                    />

                    {/* Subtle non-print scrim panels & interactive selection box (rendered only once a region exists) */}
                    {draftRegion && fitInfo && (
                      <>
                        {/* Very subtle light gray scrim outside the selected region */}
                        <div
                          aria-hidden="true"
                          style={{ left: 0, top: 0, right: 0, height: `${draftRegion.y * 100}%` }}
                          className="absolute bg-slate-900/15 pointer-events-none"
                        />
                        <div
                          aria-hidden="true"
                          style={{
                            left: 0,
                            top: `${(draftRegion.y + draftRegion.height) * 100}%`,
                            right: 0,
                            bottom: 0,
                          }}
                          className="absolute bg-slate-900/15 pointer-events-none"
                        />
                        <div
                          aria-hidden="true"
                          style={{
                            left: 0,
                            top: `${draftRegion.y * 100}%`,
                            width: `${draftRegion.x * 100}%`,
                            height: `${draftRegion.height * 100}%`,
                          }}
                          className="absolute bg-slate-900/15 pointer-events-none"
                        />
                        <div
                          aria-hidden="true"
                          style={{
                            left: `${(draftRegion.x + draftRegion.width) * 100}%`,
                            top: `${draftRegion.y * 100}%`,
                            right: 0,
                            height: `${draftRegion.height * 100}%`,
                          }}
                          className="absolute bg-slate-900/15 pointer-events-none"
                        />

                        {/* Active Draggable & Resizable Selection Frame */}
                        <div
                          style={{
                            left: `${draftRegion.x * 100}%`,
                            top: `${draftRegion.y * 100}%`,
                            width: `${draftRegion.width * 100}%`,
                            height: `${draftRegion.height * 100}%`,
                          }}
                          onPointerDown={(e) => {
                            if (e.button !== 0 || spacePressedRef.current) return;
                            e.stopPropagation();
                            const pt = clientToNorm(e.clientX, e.clientY);
                            if (!pt) return;
                            e.preventDefault();
                            dragRef.current = {
                              mode: 'move',
                              startX: pt.nx,
                              startY: pt.ny,
                              orig: { ...draftRegion },
                            };
                          }}
                          className={`absolute border-2 ${
                            panCursorClass || 'cursor-move'
                          } ${
                            fitInfo.fitsAt100
                              ? 'border-emerald-500 shadow-[0_0_0_1px_rgba(16,185,129,0.5)]'
                              : 'border-amber-500 shadow-[0_0_0_1px_rgba(245,158,11,0.5)]'
                          }`}
                        >
                          {/* Translucent amber unprintable margin perimeter band + crisp dashed inner border */}
                          {showAmberMarginBand && (
                            <svg
                              aria-hidden="true"
                              viewBox={`0 0 ${boxWidthPx} ${boxHeightPx}`}
                              preserveAspectRatio="none"
                              className="absolute inset-0 w-full h-full pointer-events-none overflow-visible"
                            >
                              <path
                                d={`M 0 0 H ${boxWidthPx} V ${boxHeightPx} H 0 Z M ${clampedMarginLeft} ${clampedMarginTop} H ${Math.max(
                                  clampedMarginLeft,
                                  boxWidthPx - clampedMarginRight
                                )} V ${Math.max(
                                  clampedMarginTop,
                                  boxHeightPx - clampedMarginBottom
                                )} H ${clampedMarginLeft} Z`}
                                fill="rgba(245, 158, 11, 0.18)"
                                fillRule="evenodd"
                              />
                              <rect
                                x={clampedMarginLeft}
                                y={clampedMarginTop}
                                width={Math.max(
                                  0,
                                  boxWidthPx - clampedMarginLeft - clampedMarginRight
                                )}
                                height={Math.max(
                                  0,
                                  boxHeightPx - clampedMarginTop - clampedMarginBottom
                                )}
                                fill="none"
                                stroke="rgba(217, 119, 6, 0.85)"
                                strokeWidth={1.25}
                                strokeDasharray="5 3"
                              />
                            </svg>
                          )}

                          {/* Live Floating Dimension & Fit Badge */}
                          <div
                            className={`absolute left-1/2 -translate-x-1/2 ${
                              badgeAbove ? '-top-8' : 'top-2'
                            } pointer-events-none z-10 px-2.5 py-1 rounded-md shadow-lg text-[11px] font-semibold font-mono tabular-nums whitespace-nowrap flex items-center gap-1.5 ${
                              fitInfo.fitsAt100
                                ? 'bg-emerald-600 text-white'
                                : 'bg-amber-600 text-white'
                            }`}
                          >
                            {fitInfo.fitsAt100 ? (
                              <Check className="w-3 h-3 shrink-0" />
                            ) : (
                              <AlertTriangle className="w-3 h-3 shrink-0" />
                            )}
                            <span>
                              {regWIn.toFixed(2)}&quot; × {regHIn.toFixed(2)}&quot;
                            </span>
                            <span className="opacity-75">·</span>
                            <span className="font-sans font-medium">
                              {fitInfo.fitsAt100
                                ? `Fits ${fitInfo.paperShortLabel} @ 100%`
                                : `Exceeds ${fitInfo.paperShortLabel} — will shrink to ${formatScaleNumber(
                                    fitInfo.fitScalePct
                                  )}%`}
                            </span>
                          </div>

                          {/* 8 Corner & Edge Resize Handles */}
                          {handles.map((h) => (
                            <div
                              key={h.id}
                              style={{ cursor: panCursorClass ? undefined : h.cursor }}
                              onPointerDown={(e) => {
                                if (e.button !== 0 || spacePressedRef.current) return;
                                e.stopPropagation();
                                const pt = clientToNorm(e.clientX, e.clientY);
                                if (!pt) return;
                                e.preventDefault();
                                dragRef.current = {
                                  mode: 'resize',
                                  handle: h.id,
                                  startX: pt.nx,
                                  startY: pt.ny,
                                  orig: { ...draftRegion },
                                };
                              }}
                              className={`absolute w-3 h-3 rounded-xs bg-white border-2 shadow-xs ${
                                fitInfo.fitsAt100 ? 'border-emerald-600' : 'border-amber-600'
                              } ${h.className}`}
                            />
                          ))}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </OverlayPortal>

      {/* Inline Printer Margin Editor Popover */}
      <OverlayPortal id="print-region-margin-editor" open={open && marginEditorOpen}>
        {({ zIndex, bringToFront }) => (
          <div
            ref={marginPopoverRef}
            onPointerDownCapture={bringToFront}
            style={{ top: marginEditorPos.top, left: marginEditorPos.left, zIndex: zIndex + 40 }}
            className="fixed w-62 bg-slate-900 border border-slate-700 rounded-lg shadow-2xl p-3 text-xs text-slate-100"
          >
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="text-[11px] font-semibold text-amber-200">
                Printer Margin (in)
              </span>
              <span className="text-[10px] text-slate-400">0–2 in</span>
            </div>

            <div className="flex items-center gap-1.5 mb-2.5">
              <div className="relative flex-1">
                <input
                  ref={marginInputRef}
                  type="number"
                  step="any"
                  min={0}
                  max={2}
                  value={marginInputDraft}
                  onChange={(e) => {
                    const val = e.target.value;
                    setMarginInputDraft(val);
                    const parsed = parseFloat(val);
                    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 2) {
                      onChangePrinterMarginInRef.current(getSafePrinterMarginIn(parsed));
                    }
                  }}
                  onBlur={() => commitMarginDraft(marginInputDraft, false)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.stopPropagation();
                      commitMarginDraft(marginInputDraft, true);
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      cancelMarginEdit();
                    }
                  }}
                  aria-label="Printer margin in inches"
                  className="w-full pl-2.5 pr-7 py-1 text-xs font-mono tabular-nums bg-slate-800 border border-slate-600 focus:border-amber-400 focus:outline-none rounded text-white [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                />
                <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-mono text-slate-400 pointer-events-none">
                  in
                </span>
              </div>
              <button
                type="button"
                onClick={() => commitMarginDraft(marginInputDraft, true)}
                className="px-2.5 py-1 text-[11px] font-semibold bg-amber-600 hover:bg-amber-500 text-white rounded cursor-pointer whitespace-nowrap"
              >
                Done
              </button>
            </div>

            <div className="flex items-center gap-1 flex-wrap">
              {REGION_MARGIN_PRESETS.map((preset) => {
                const active = Math.abs(safeMarginIn - preset.value) < 0.001;
                return (
                  <button
                    key={preset.value}
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      onChangePrinterMarginInRef.current(preset.value);
                      setMarginInputDraft(formatScaleNumber(preset.value));
                      setMarginEditorOpen(false);
                    }}
                    className={`px-2 py-0.5 rounded text-[11px] font-mono tabular-nums border transition-colors cursor-pointer whitespace-nowrap ${
                      active
                        ? 'bg-amber-500/25 border-amber-400 text-amber-100 font-semibold'
                        : 'bg-slate-800 border-slate-600 text-slate-300 hover:bg-slate-700 hover:text-white'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </OverlayPortal>

      {/* Inline Dark-Themed Custom Paper Size Popover */}
      <OverlayPortal id="print-region-custom-paper-editor" open={open && customPaperOpen}>
        {({ zIndex, bringToFront }) => (
          <div
            ref={customPaperPopoverRef}
            onPointerDownCapture={bringToFront}
            style={{ top: customPaperPos.top, left: customPaperPos.left, zIndex: zIndex + 40 }}
            className="fixed w-[276px] bg-slate-900 border border-slate-700 rounded-lg shadow-2xl p-3 text-xs text-slate-100 space-y-2"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-blue-200">
                Add Custom Paper Size
              </span>
              <span className="text-[10px] text-slate-400">inches</span>
            </div>
            <div className="grid grid-cols-12 gap-1.5">
              <input
                ref={customPaperLabelInputRef}
                type="text"
                value={customPaperLabel}
                onChange={(e) => setCustomPaperLabel(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    handleSubmitOverlayCustomPaper();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setCustomPaperOpen(false);
                    setCustomPaperError(null);
                  }
                }}
                placeholder="Label (e.g. Tabloid)"
                className="col-span-6 px-2 py-1 text-xs bg-slate-800 border border-slate-600 focus:border-blue-400 focus:outline-none rounded text-white placeholder:text-slate-400"
              />
              <input
                type="number"
                step="any"
                min="0.5"
                value={customPaperW}
                onChange={(e) => {
                  setCustomPaperW(e.target.value);
                  setCustomPaperError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    handleSubmitOverlayCustomPaper();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setCustomPaperOpen(false);
                    setCustomPaperError(null);
                  }
                }}
                placeholder="W (in)"
                className="col-span-3 px-2 py-1 text-xs font-mono tabular-nums bg-slate-800 border border-slate-600 focus:border-blue-400 focus:outline-none rounded text-white placeholder:text-slate-400 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
              />
              <input
                type="number"
                step="any"
                min="0.5"
                value={customPaperH}
                onChange={(e) => {
                  setCustomPaperH(e.target.value);
                  setCustomPaperError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    handleSubmitOverlayCustomPaper();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setCustomPaperOpen(false);
                    setCustomPaperError(null);
                  }
                }}
                placeholder="H (in)"
                className="col-span-3 px-2 py-1 text-xs font-mono tabular-nums bg-slate-800 border border-slate-600 focus:border-blue-400 focus:outline-none rounded text-white placeholder:text-slate-400 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
              />
            </div>
            {customPaperError && (
              <div className="text-[11px] text-rose-400">{customPaperError}</div>
            )}
            <div className="flex items-center justify-end gap-1.5 pt-0.5">
              <button
                type="button"
                onClick={() => {
                  setCustomPaperOpen(false);
                  setCustomPaperError(null);
                }}
                className="px-2 py-1 text-[11px] font-medium text-slate-300 hover:text-white hover:bg-slate-800 rounded cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSubmitOverlayCustomPaper}
                className="px-2.5 py-1 text-[11px] font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded cursor-pointer"
              >
                Add
              </button>
            </div>
          </div>
        )}
      </OverlayPortal>

      {/* Zoom Dropdown Popover Menu (matching RibbonToolbar) */}
      <OverlayPortal id="print-region-zoom-menu" open={open && zoomMenuOpen}>
        {({ zIndex, bringToFront }) => (
          <div
            ref={zoomMenuRef}
            onPointerDownCapture={bringToFront}
            style={{ top: zoomMenuPos.top, left: zoomMenuPos.left, zIndex: zIndex + 40 }}
            className="fixed w-48 bg-white border border-slate-200 rounded-md shadow-xl py-1 text-left text-xs text-slate-700"
          >
            <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
              Page Fit
            </div>
            <button
              type="button"
              onClick={() => {
                handleRegionZoomAction('actual');
                setZoomMenuOpen(false);
              }}
              className={`w-full px-2.5 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 cursor-pointer ${
                regionZoomMode === 'actual' ? 'bg-blue-50/70 text-blue-700 font-semibold' : ''
              }`}
            >
              <Maximize2 className="w-3.5 h-3.5 shrink-0" />
              <span>Actual Size</span>
              <span className="ml-auto font-mono text-[10px] text-slate-400">100%</span>
            </button>
            <button
              type="button"
              onClick={() => {
                handleRegionZoomAction('fit-page');
                setZoomMenuOpen(false);
              }}
              className={`w-full px-2.5 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 cursor-pointer ${
                regionZoomMode === 'fit-page' ? 'bg-blue-50/70 text-blue-700 font-semibold' : ''
              }`}
            >
              <FileText className="w-3.5 h-3.5 shrink-0" />
              <span>Fit Page</span>
            </button>
            <button
              type="button"
              onClick={() => {
                handleRegionZoomAction('fit-width');
                setZoomMenuOpen(false);
              }}
              className={`w-full px-2.5 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 cursor-pointer ${
                regionZoomMode === 'fit-width' ? 'bg-blue-50/70 text-blue-700 font-semibold' : ''
              }`}
            >
              <MoveHorizontal className="w-3.5 h-3.5 shrink-0" />
              <span>Fit Width</span>
            </button>
            <button
              type="button"
              onClick={() => {
                handleRegionZoomAction('fit-visible');
                setZoomMenuOpen(false);
              }}
              className={`w-full px-2.5 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 cursor-pointer ${
                regionZoomMode === 'fit-visible' ? 'bg-blue-50/70 text-blue-700 font-semibold' : ''
              }`}
            >
              <Scan className="w-3.5 h-3.5 shrink-0" />
              <span>Fit Visible</span>
            </button>

            <div className="my-1 border-t border-slate-100" />
            <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
              Presets (up to 3200%)
            </div>
            <div className="grid grid-cols-2 gap-1 px-2 pb-1">
              {REGION_ZOOM_PRESETS.map((pct) => (
                <button
                  key={pct}
                  type="button"
                  onClick={() => {
                    applyCenteredZoom(pct / 100, 'custom');
                    setZoomMenuOpen(false);
                  }}
                  className={`px-2 py-1 rounded text-[11px] font-mono tabular-nums text-left hover:bg-blue-50 hover:text-blue-700 cursor-pointer ${
                    Math.round(regionScale * 100) === pct
                      ? 'bg-blue-50 text-blue-700 font-semibold'
                      : 'text-slate-700'
                  }`}
                >
                  {pct}%
                </button>
              ))}
            </div>
          </div>
        )}
      </OverlayPortal>
    </>
  );
};

export interface PrintStudioModalProps {
  open: boolean;
  pdfDoc: PDFDocumentProxy | null;
  tabId: string;
  docRevision: number;
  currentPage: number;
  numPages: number;
  isBlueprintMode: boolean;
  virtualWindow: { start: number; end: number };
  pageDimensions: Record<number, PageDimension>;
  annotations: PdfAnnotation[];
  measureSettings: MeasureSettings;
  distanceScale: DistanceScale;
  pageQueues: PageQueue[];
  activePageQueueId: string | null;
  printHistory: PrintHistoryEntry[];
  onDeletePrintHistoryEntry: (entryId: string) => void;
  onClearPrintHistory?: () => void;
  onSetQueuePages: (queueId: string, pages: number[]) => void;
  onCreateQueueWithPages: (name: string, pages: number[]) => string | null;
  settings: PrintSettings;
  onChangeSettings: (next: PrintSettings) => void;
  printMarginSettings?: DocumentPrintMarginSettings;
  onChangePrintMarginSettings?: (next: DocumentPrintMarginSettings) => void;
  usePrintMarginsAsDefault?: boolean;
  onToggleUsePrintMarginsAsDefault?: (enabled: boolean) => void;
  onActivePrinterMarginInfoChange?: (info: ActivePrinterMarginInfo) => void;
  openAdvancedNonce?: number;
  initialFocusSection?: 'margins' | 'advanced' | 'presets' | 'custom-paper' | null;
  isPreparing: boolean;
  isCancelling?: boolean;
  progress: {
    current: number;
    total: number;
    stage?: 'preparing' | 'waiting-printer' | 'spooling';
  } | null;
  onCancelPrepare: () => void;
  getMainViewportSnapshot?: () => MainViewportSnapshot | null;
  onPrint: (params: {
    pages: number[];
    settings: PrintSettings;
    customPaperSizes: PrintCustomPaperSize[];
    marginsIn: PrintMarginSidesIn;
    marginSource?: 'printer' | 'custom';
  }) => void;
  onClose: () => void;
}

function formatPrintHistoryTimestamp(ts: number): string {
  const d = new Date(ts);
  const datePart = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const timePart = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `${datePart} · ${timePart}`;
}

function formatPrintWhatShortTag(mode: PrintWhatMode): string | null {
  switch (mode) {
    case 'document-only':
      return 'Doc Only';
    case 'annotations-only':
      return 'Markups Only';
    case 'document-and-stamps':
      return 'Doc + Stamps';
    case 'form-fields-only':
      return 'Form Fields';
    default:
      return null;
  }
}

export const PrintStudioModal: React.FC<PrintStudioModalProps> = ({
  open,
  pdfDoc,
  tabId,
  docRevision,
  currentPage,
  numPages,
  isBlueprintMode,
  virtualWindow,
  pageDimensions,
  annotations,
  measureSettings,
  distanceScale,
  pageQueues,
  activePageQueueId,
  printHistory,
  onDeletePrintHistoryEntry,
  onClearPrintHistory,
  onSetQueuePages,
  onCreateQueueWithPages,
  settings,
  onChangeSettings,
  printMarginSettings: printMarginSettingsProp,
  onChangePrintMarginSettings,
  usePrintMarginsAsDefault = true,
  onToggleUsePrintMarginsAsDefault,
  onActivePrinterMarginInfoChange,
  openAdvancedNonce = 0,
  initialFocusSection = null,
  isPreparing,
  isCancelling = false,
  progress,
  onCancelPrepare,
  getMainViewportSnapshot,
  onPrint,
  onClose,
}) => {
  const printMarginSettings = printMarginSettingsProp ?? DEFAULT_DOCUMENT_PRINT_MARGIN_SETTINGS;
  const advancedMarginSectionRef = useRef<HTMLDivElement | null>(null);
  const presetsSectionRef = useRef<HTMLElement | null>(null);
  const narrowScrollContainerRef = useRef<HTMLDivElement | null>(null);
  const leftSettingsScrollRef = useRef<HTMLDivElement | null>(null);
  const savedScrollTopRef = useRef<{ narrow: number; leftPane: number }>({
    narrow: 0,
    leftPane: 0,
  });
  const suppressScrollSaveRef = useRef<boolean>(false);
  const handledAdvancedNonceRef = useRef<number>(openAdvancedNonce);
  const modeKey = isBlueprintMode ? 'blueprint' : 'default';

  const initialMetricsRef = useRef(computePrintStudioViewportMetrics());
  const [isNarrowLayout, setIsNarrowLayout] = useState<boolean>(
    () => initialMetricsRef.current.initialWidth < PRINT_STUDIO_STACK_BREAKPOINT
  );

  const {
    panelRef: modalPanelRef,
    touchingEdges: modalTouchingEdges,
    handleHeaderPointerDown,
    handleResizePointerDown,
    resetSize,
    panelPositionStyle,
  } = useDraggableModalWindow({
    id: 'print-studio-modal',
    open,
    defaultSize: {
      width: initialMetricsRef.current.initialWidth,
      height: PRINT_STUDIO_DEFAULT_HEIGHT,
    },
    initialAutoHeight: false,
    minWidth: PRINT_STUDIO_MIN_WIDTH,
    minHeight: PRINT_STUDIO_MIN_HEIGHT,
    persistAnchor: false,
  });

  // Observe rendered modal width (both window narrow & manual resize) to switch 2-col <-> 1-col stack
  useEffect(() => {
    if (!open) return;
    const el = modalPanelRef.current;
    if (!el) return;
    const syncWidth = (widthPx: number) => {
      if (widthPx <= 0) return;
      const narrow = widthPx < PRINT_STUDIO_STACK_BREAKPOINT;
      setIsNarrowLayout((prev) => (prev === narrow ? prev : narrow));
    };
    syncWidth(el.getBoundingClientRect().width);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width ?? el.getBoundingClientRect().width;
      syncWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, modalPanelRef]);

  const snapshotModalScrollPositions = useCallback(() => {
    if (narrowScrollContainerRef.current) {
      savedScrollTopRef.current.narrow = narrowScrollContainerRef.current.scrollTop;
    }
    if (leftSettingsScrollRef.current) {
      savedScrollTopRef.current.leftPane = leftSettingsScrollRef.current.scrollTop;
    }
    (document.activeElement as HTMLElement | null)?.blur?.();
    suppressScrollSaveRef.current = true;
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    const restoreScroll = () => {
      if (isNarrowLayout && narrowScrollContainerRef.current) {
        narrowScrollContainerRef.current.scrollTop = savedScrollTopRef.current.narrow;
      } else if (!isNarrowLayout && leftSettingsScrollRef.current) {
        leftSettingsScrollRef.current.scrollTop = savedScrollTopRef.current.leftPane;
      }
    };
    restoreScroll();
    const rafId = requestAnimationFrame(() => {
      restoreScroll();
      suppressScrollSaveRef.current = false;
    });
    return () => {
      cancelAnimationFrame(rafId);
    };
  }, [isPreparing, isCancelling]);

  const queuesWithPages = useMemo(
    () => pageQueues.filter((q) => q.pages.length > 0),
    [pageQueues]
  );

  // Persistent presets & custom paper sizes
  const [namedPresets, setNamedPresets] = useState<NamedPrintPreset[]>(() =>
    loadNamedPrintPresets()
  );
  const [lastUsedSettings, setLastUsedSettings] = useState<PrintSettings | null>(() =>
    loadLastUsedPrintSettings(modeKey)
  );
  const [defaultBaselineVersion, setDefaultBaselineVersion] = useState<number>(0);
  const [selectedPresetId, setSelectedPresetId] = useState<string>('__default__');
  const [savingPresetOpen, setSavingPresetOpen] = useState<boolean>(false);
  const [presetNameDraft, setPresetNameDraft] = useState<string>('');
  const [defaultSavedToast, setDefaultSavedToast] = useState<boolean>(false);

  const [customPaperSizes, setCustomPaperSizes] = useState<PrintCustomPaperSize[]>(() =>
    loadCustomPrintPaperSizes()
  );
  const [customPaperOpen, setCustomPaperOpen] = useState<boolean>(false);
  const [customPaperLabel, setCustomPaperLabel] = useState<string>('');
  const [customPaperW, setCustomPaperW] = useState<string>('');
  const [customPaperH, setCustomPaperH] = useState<string>('');
  const [customPaperError, setCustomPaperError] = useState<string | null>(null);

  // Free-typing local draft for Custom Scale % (supports up to 3 decimal places)
  const [scaleDraft, setScaleDraft] = useState<string>(() =>
    formatScaleNumber(settings.customScalePct)
  );
  const scaleInputFocusedRef = useRef<boolean>(false);
  const [scaleFromPrintRegion, setScaleFromPrintRegion] = useState<boolean>(false);

  // Legacy uniform margin fallback value (kept synced with unified 4-margin state)
  const marginIn = getSafePrinterMarginIn(settings.printerMarginIn);

  // Native desktop printer discovery state (progressive enhancement; empty in browser mode)
  const desktopBridge = getDesktopBridge();
  const hasDesktopNativePrint = Boolean(desktopBridge?.printPdfNative);
  const [desktopPrinters, setDesktopPrinters] = useState<DesktopPrinterInfo[]>(
    () => getCachedDesktopPrinters() ?? []
  );
  const [loadingDesktopPrinters, setLoadingDesktopPrinters] = useState<boolean>(false);
  const lastSyncedPrinterRef = useRef<string>('');
  const [printAsImageRememberScope, setPrintAsImageRememberScope] =
    useState<PrintAsImageRememberScope>('job');
  const [probedPageDims, setProbedPageDims] = useState<
    Record<number, { width: number; height: number }>
  >({});
  const [scanPageClasses, setScanPageClasses] = useState<PrintScanPageClass[] | null>(null);
  const scanPageClassesCacheRef = useRef<{
    key: string;
    classes: PrintScanPageClass[] | null;
  } | null>(null);
  const [copiesDraft, setCopiesDraft] = useState<string>(() =>
    String(Math.max(1, Math.min(999, Math.round(settings.copies ?? 1))))
  );
  const copiesInputFocusedRef = useRef<boolean>(false);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const onChangeSettingsRef = useRef(onChangeSettings);
  onChangeSettingsRef.current = onChangeSettings;

  // Fit-to-content detection state
  const [detectingInk, setDetectingInk] = useState<boolean>(false);
  const [detectedInkBox, setDetectedInkBox] = useState<{
    page: number;
    printWhat: PrintWhatMode;
    box: NormRect;
  } | null>(null);

  // Interactive Region Picker overlay
  const [regionPickerOpen, setRegionPickerOpen] = useState<boolean>(false);

  // Collapsible accordions (collapsed by default) & left-pane Print History view
  const [presetsOpen, setPresetsOpen] = useState<boolean>(false);
  const [advancedOpen, setAdvancedOpen] = useState<boolean>(false);
  const [leftPaneView, setLeftPaneView] = useState<'settings' | 'history'>('settings');

  // Editable Page Queue range draft & inline Save-as-New state
  const [queueRangeDraft, setQueueRangeDraft] = useState<string>('');
  const [savingNewQueueOpen, setSavingNewQueueOpen] = useState<boolean>(false);
  const [newQueueNameDraft, setNewQueueNameDraft] = useState<string>('');
  const lastSyncedQueueIdRef = useRef<string>('');
  const lastSyncedQueueRangeRef = useRef<string>('');
  const pendingLoadedQueueDraftRef = useRef<string | null>(null);

  // Right-pane preview controls
  const [previewIdx, setPreviewIdx] = useState<number>(0);
  const [previewZoom, setPreviewZoom] = useState<number>(1);
  const [enlargedOpen, setEnlargedOpen] = useState<boolean>(false);
  const [enlargedZoom, setEnlargedZoom] = useState<number>(1);
  const [previewOverprint, setPreviewOverprint] = useState<boolean>(false);

  // Rendered preview Blob URL + actual active page dimensions
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState<boolean>(false);
  const [liveDocDimsIn, setLiveDocDimsIn] = useState<{
    page: number;
    w: number;
    h: number;
  } | null>(null);
  const previewBlobUrlRef = useRef<string | null>(null);
  const virtualWindowRef = useRef(virtualWindow);
  virtualWindowRef.current = virtualWindow;

  const wasOpenRef = useRef<boolean>(false);

  // Refresh stored presets/custom papers & reset transient UI state when modal opens
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      suppressScrollSaveRef.current = false;
      savedScrollTopRef.current = { narrow: 0, leftPane: 0 };
      setEnlargedOpen(false);
      setRegionPickerOpen(false);
      setSavingPresetOpen(false);
      setCustomPaperOpen(false);
      setCustomPaperError(null);
      setLeftPaneView('settings');
      setSavingNewQueueOpen(false);
      setNewQueueNameDraft('');
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;

    setNamedPresets(loadNamedPrintPresets());
    setLastUsedSettings(loadLastUsedPrintSettings(modeKey));
    setDefaultBaselineVersion((v) => v + 1);
    setCustomPaperSizes(loadCustomPrintPaperSizes());
    setSelectedPresetId('__default__');
    setPresetsOpen(false);
    setPreviewIdx(0);
    setPreviewZoom(1);
    setEnlargedZoom(1);

    const metrics = computePrintStudioViewportMetrics();
    setIsNarrowLayout(metrics.initialWidth < PRINT_STUDIO_STACK_BREAKPOINT);

    const triggeredByNonce = openAdvancedNonce > handledAdvancedNonceRef.current;
    if (triggeredByNonce) {
      handledAdvancedNonceRef.current = openAdvancedNonce;
    }
    const shouldFocusMargins = initialFocusSection === 'margins' || (triggeredByNonce && !initialFocusSection);
    const shouldOpenAdvanced = shouldFocusMargins || initialFocusSection === 'advanced';
    const shouldOpenPresets = initialFocusSection === 'presets';
    const shouldOpenCustomPaper = initialFocusSection === 'custom-paper';
    setPresetsOpen(shouldOpenPresets);
    setCustomPaperOpen(shouldOpenCustomPaper);
    setAdvancedOpen(shouldOpenAdvanced);
    if (shouldFocusMargins) {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          advancedMarginSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
      });
    }
    setLeftPaneView('settings');
    setSavingNewQueueOpen(false);
    setNewQueueNameDraft('');
    lastSyncedQueueIdRef.current = '';
    lastSyncedQueueRangeRef.current = '';
    setScaleDraft(formatScaleNumber(settings.customScalePct));

    const initialRasterPref = getEffectivePrintAsImagePreference(settings.printerName);
    setPrintAsImageRememberScope(initialRasterPref.scope);
    if (initialRasterPref.enabled && !settings.printAsImage) {
      onChangeSettingsRef.current({ ...settingsRef.current, printAsImage: true });
    }
  }, [
    open,
    openAdvancedNonce,
    initialFocusSection,
    settings.customScalePct,
    settings.printerName,
    settings.printAsImage,
  ]);

  // If Print Studio is already open and a focus request arrives, expand the requested section
  useEffect(() => {
    if (!open) return;
    const triggeredByNonce = openAdvancedNonce > handledAdvancedNonceRef.current;
    if (!triggeredByNonce && !initialFocusSection) return;
    if (triggeredByNonce) {
      handledAdvancedNonceRef.current = openAdvancedNonce;
    }
    setLeftPaneView('settings');
    if (initialFocusSection === 'presets') {
      setPresetsOpen(true);
      return;
    }
    if (initialFocusSection === 'custom-paper') {
      setCustomPaperOpen(true);
      return;
    }
    if (initialFocusSection === 'advanced' || initialFocusSection === 'margins' || triggeredByNonce) {
      setAdvancedOpen(true);
      if (initialFocusSection === 'margins' || (!initialFocusSection && triggeredByNonce)) {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            advancedMarginSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          });
        });
      }
    }
  }, [open, openAdvancedNonce, initialFocusSection]);

  // (scaleDraft sync moved below effectiveScalePct declaration so scaleMode === 'fit' tracks dynamic scale)

  // Sync copiesDraft when copies changes externally
  useEffect(() => {
    if (!copiesInputFocusedRef.current) {
      setCopiesDraft(String(Math.max(1, Math.min(999, Math.round(settings.copies ?? 1)))));
    }
  }, [settings.copies]);

  // Fetch native desktop printers when Print Studio opens (stale-while-revalidate over module cache)
  useEffect(() => {
    if (!open) {
      lastSyncedPrinterRef.current = '';
      setLoadingDesktopPrinters(false);
      return;
    }
    lastSyncedPrinterRef.current = '';
    const desktop = getDesktopBridge();
    if (!desktop?.listPrinters) {
      setDesktopPrinters([]);
      setLoadingDesktopPrinters(false);
      return;
    }

    const arePrinterListsEqual = (
      a: DesktopPrinterInfo[],
      b: DesktopPrinterInfo[]
    ): boolean => {
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) {
        const pa = a[i];
        const pb = b[i];
        if (
          pa.name !== pb.name ||
          pa.isDefault !== pb.isDefault ||
          pa.supportsDuplex !== pb.supportsDuplex ||
          JSON.stringify(pa.hardwareMarginIn ?? null) !==
            JSON.stringify(pb.hardwareMarginIn ?? null) ||
          JSON.stringify(pa.trays ?? null) !== JSON.stringify(pb.trays ?? null) ||
          JSON.stringify(pa.paperSizes ?? null) !== JSON.stringify(pb.paperSizes ?? null)
        ) {
          return false;
        }
      }
      return true;
    };

    let cancelled = false;
    const cached = getCachedDesktopPrinters();
    if (cached && cached.length > 0) {
      setDesktopPrinters((prev) => (arePrinterListsEqual(prev, cached) ? prev : cached));
      setLoadingDesktopPrinters(false);
      void (async () => {
        const fresh = await fetchDesktopPrinters({ forceRefresh: true });
        if (cancelled) return;
        setDesktopPrinters((prev) => (arePrinterListsEqual(prev, fresh) ? prev : fresh));
      })();
    } else {
      setLoadingDesktopPrinters(true);
      void (async () => {
        try {
          const list = await fetchDesktopPrinters(cached ? { forceRefresh: true } : undefined);
          if (cancelled) return;
          setDesktopPrinters((prev) => (arePrinterListsEqual(prev, list) ? prev : list));
        } finally {
          if (!cancelled) {
            setLoadingDesktopPrinters(false);
          }
        }
      })();
    }
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Asynchronously inspect scanned pages for true-black cleanup when modal opens or docKey/revision changes
  useEffect(() => {
    if (!open || !tabId) return;
    const cacheKey = `${tabId}:${docRevision}`;
    if (scanPageClassesCacheRef.current?.key === cacheKey) {
      setScanPageClasses(scanPageClassesCacheRef.current.classes);
    } else {
      setScanPageClasses(null);
    }
    const desktop = getDesktopBridge();
    if (!desktop?.inspectPrintScanPages) {
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const result = await desktop.inspectPrintScanPages!({
          docKey: tabId,
          revision: docRevision,
        });
        if (cancelled) return;
        const normalized = Array.isArray(result) ? result : null;
        scanPageClassesCacheRef.current = { key: cacheKey, classes: normalized };
        setScanPageClasses(normalized);
      } catch {
        // ignore inspection failures
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, tabId, docRevision]);

  const selectedDesktopPrinter = useMemo<DesktopPrinterInfo | null>(() => {
    if (desktopPrinters.length === 0) return null;
    if (settings.printerName) {
      const matched = desktopPrinters.find((p) => p.name === settings.printerName);
      if (matched) return matched;
    }
    return desktopPrinters.find((p) => p.isDefault) ?? desktopPrinters[0] ?? null;
  }, [desktopPrinters, settings.printerName]);

  useEffect(() => {
    if (!open) return;
    setLastUsedSettings(loadLastUsedPrintSettings(modeKey));
  }, [open, modeKey, isPreparing]);

  const savedDefaultBaseline = useMemo<PrintSettings>(() => {
    void defaultBaselineVersion;
    void open;
    return loadPrintDefaults(modeKey);
  }, [modeKey, open, defaultBaselineVersion]);

  const systemDefaultPrinterName = useMemo<string>(() => {
    if (desktopPrinters.length === 0) return '';
    return (desktopPrinters.find((p) => p.isDefault) ?? desktopPrinters[0])?.name ?? '';
  }, [desktopPrinters]);

  const isDefaultModified = useMemo<boolean>(() => {
    if (selectedPresetId !== '__default__') return false;
    const base = savedDefaultBaseline;
    const cur = settings;

    if (cur.scope !== base.scope) return true;
    if (
      cur.scope === 'custom' &&
      base.scope === 'custom' &&
      (cur.customRange || '').trim() !== (base.customRange || '').trim()
    ) {
      return true;
    }
    if (cur.paperSizeId !== base.paperSizeId) return true;
    if (Boolean(cur.choosePaperSourceByPdfSize) !== Boolean(base.choosePaperSourceByPdfSize)) {
      return true;
    }
    const curPlacement = cur.pagePlacement ?? (cur.autoCenter ? 'center' : 'top-left');
    const basePlacement = base.pagePlacement ?? (base.autoCenter ? 'center' : 'top-left');
    if (curPlacement !== basePlacement) return true;
    if (cur.scaleMode !== base.scaleMode) return true;
    if (Math.abs((cur.customScalePct ?? 100) - (base.customScalePct ?? 100)) > 0.0005) {
      return true;
    }
    if (Boolean(cur.consistentScaleAcrossPages) !== Boolean(base.consistentScaleAcrossPages)) {
      return true;
    }
    if (cur.printWhat !== base.printWhat) return true;
    if (cur.subset !== base.subset) return true;
    if (Boolean(cur.reversePages) !== Boolean(base.reversePages)) return true;
    if (Boolean(cur.grayscale) !== Boolean(base.grayscale)) return true;
    if (Boolean(cur.blackAndWhite) !== Boolean(base.blackAndWhite)) return true;
    if (Boolean(cur.trueBlackScannedText) !== Boolean(base.trueBlackScannedText)) return true;
    if (Boolean(cur.trueBlackIncludeBlueprints) !== Boolean(base.trueBlackIncludeBlueprints)) {
      return true;
    }
    if (Boolean(cur.fitToContent) !== Boolean(base.fitToContent)) return true;
    if (Boolean(cur.tileLargePages) !== Boolean(base.tileLargePages)) return true;
    if (Math.abs((cur.tileOverlapIn ?? 0.25) - (base.tileOverlapIn ?? 0.25)) > 0.0005) {
      return true;
    }
    if (
      printMarginSettings.source === 'custom' &&
      Math.abs((cur.printerMarginIn ?? 0.18) - (base.printerMarginIn ?? 0.18)) > 0.0005
    ) {
      return true;
    }
    if (Boolean(cur.autoRotate) !== Boolean(base.autoRotate)) return true;
    if (cur.orientation !== base.orientation) return true;
    if (Boolean(cur.bleedMarks) !== Boolean(base.bleedMarks)) return true;
    if (cur.printAsImageDpi !== base.printAsImageDpi) return true;
    if ((cur.copies ?? 1) !== (base.copies ?? 1)) return true;
    if ((cur.collate ?? true) !== (base.collate ?? true)) return true;
    if ((cur.duplex ?? 'none') !== (base.duplex ?? 'none')) return true;
    if ((cur.paperTray ?? '') !== (base.paperTray ?? '')) return true;

    const effectivePrinterName = cur.printerName?.trim() || selectedDesktopPrinter?.name || '';
    const basePrinterName = base.printerName?.trim() || '';
    const isPrinterInstalled = (name: string) =>
      desktopPrinters.length === 0 || desktopPrinters.some((p) => p.name === name);
    if (basePrinterName && isPrinterInstalled(basePrinterName)) {
      if (effectivePrinterName && effectivePrinterName !== basePrinterName) {
        return true;
      }
    } else {
      const lastUsedPrinter = lastUsedSettings?.printerName?.trim() || '';
      const initialAutoPrinter =
        (lastUsedPrinter && isPrinterInstalled(lastUsedPrinter) ? lastUsedPrinter : '') ||
        systemDefaultPrinterName ||
        '';
      if (
        effectivePrinterName &&
        initialAutoPrinter &&
        effectivePrinterName !== initialAutoPrinter
      ) {
        return true;
      }
    }

    const expectedPrintAsImage =
      typeof base.printAsImage === 'boolean'
        ? base.printAsImage
        : getEffectivePrintAsImagePreference(effectivePrinterName || undefined).enabled;
    if (Boolean(cur.printAsImage) !== expectedPrintAsImage) return true;

    return false;
  }, [
    selectedPresetId,
    savedDefaultBaseline,
    settings,
    desktopPrinters,
    selectedDesktopPrinter,
    lastUsedSettings,
    systemDefaultPrinterName,
    printMarginSettings.source,
  ]);

  // Dynamically sync hardware margins, paper tray validity, and duplex whenever the active printer changes
  useEffect(() => {
    if (!open || desktopPrinters.length === 0 || !selectedDesktopPrinter) {
      return;
    }
    const targetName = selectedDesktopPrinter.name;
    if (lastSyncedPrinterRef.current === targetName) {
      return;
    }
    lastSyncedPrinterRef.current = targetName;

    const cur = settingsRef.current;
    const patch: Partial<PrintSettings> = {};
    if (cur.printerName !== targetName) {
      patch.printerName = targetName;
    }
    if (selectedDesktopPrinter.supportsDuplex === false && cur.duplex && cur.duplex !== 'none') {
      patch.duplex = 'none';
    }
    if (
      cur.paperTray &&
      (!selectedDesktopPrinter.trays || !selectedDesktopPrinter.trays.includes(cur.paperTray))
    ) {
      patch.paperTray = '';
    }
    const rasterPref = getEffectivePrintAsImagePreference(targetName);
    setPrintAsImageRememberScope(rasterPref.scope);
    if (Boolean(cur.printAsImage) !== rasterPref.enabled) {
      patch.printAsImage = rasterPref.enabled;
    }
    if (Object.keys(patch).length > 0) {
      onChangeSettingsRef.current({ ...cur, ...patch });
    }
  }, [open, desktopPrinters, selectedDesktopPrinter, settings.printerName]);

  const detectedHardwareMarginIn = useMemo<number | null>(() => {
    const m = selectedDesktopPrinter?.hardwareMarginIn;
    if (!m) return null;
    const vals = [m.top, m.right, m.bottom, m.left].filter(
      (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0
    );
    if (vals.length === 0) return null;
    return getSafePrinterMarginIn(Number(Math.max(...vals).toFixed(3)));
  }, [selectedDesktopPrinter]);

  const activePrinterMarginInfo = useMemo<ActivePrinterMarginInfo>(
    () => ({
      printerName: selectedDesktopPrinter?.name || settings.printerName || null,
      hardwareMarginIn: selectedDesktopPrinter?.hardwareMarginIn ?? null,
      printerMarginIn: detectedHardwareMarginIn ?? DEFAULT_PRINTABLE_MARGIN_IN,
      userOverrodePrinterMargin: false,
    }),
    [selectedDesktopPrinter, settings.printerName, detectedHardwareMarginIn]
  );

  useEffect(() => {
    if (!open) return;
    saveCachedPrinterMarginInfo(activePrinterMarginInfo);
    onActivePrinterMarginInfoChange?.(activePrinterMarginInfo);
  }, [open, activePrinterMarginInfo, onActivePrinterMarginInfoChange]);

  const printerDetectedMarginsIn = useMemo<PrintMarginSidesIn>(
    () => resolvePrinterDetectedMarginsIn(activePrinterMarginInfo),
    [activePrinterMarginInfo]
  );

  const resolvedMarginsIn = useMemo<PrintMarginSidesIn>(
    () => resolveEffectivePrintMarginsIn(printMarginSettings, activePrinterMarginInfo),
    [printMarginSettings, activePrinterMarginInfo]
  );

  const effectiveUniformMarginIn = useMemo<number>(
    () =>
      getSafePrinterMarginIn(
        Math.max(
          resolvedMarginsIn.top,
          resolvedMarginsIn.right,
          resolvedMarginsIn.bottom,
          resolvedMarginsIn.left
        )
      ),
    [resolvedMarginsIn]
  );

  // Keep PrintSettings.printerMarginIn synced with the unified resolved margins for printing & Print Region
  useEffect(() => {
    if (!open) return;
    if (Math.abs(marginIn - effectiveUniformMarginIn) > 0.0005) {
      onChangeSettingsRef.current({
        ...settingsRef.current,
        printerMarginIn: effectiveUniformMarginIn,
      });
    }
  }, [open, marginIn, effectiveUniformMarginIn]);

  const driverPaperSizes = useMemo<PrintCustomPaperSize[]>(() => {
    const raw = selectedDesktopPrinter?.paperSizes;
    if (!Array.isArray(raw) || raw.length === 0) return [];
    const seen = new Set<string>([
      ...BUILTIN_PRINT_PAPER_SIZES.map((p) => p.id),
      ...customPaperSizes.map((p) => p.id),
    ]);
    const list: PrintCustomPaperSize[] = [];
    for (const ps of raw) {
      if (
        !ps ||
        !ps.id ||
        !Number.isFinite(ps.widthIn) ||
        ps.widthIn <= 0 ||
        !Number.isFinite(ps.heightIn) ||
        ps.heightIn <= 0
      ) {
        continue;
      }
      const safeId = seen.has(ps.id) ? `driver:${ps.id}` : ps.id;
      if (seen.has(safeId)) continue;
      seen.add(safeId);
      list.push({
        id: safeId,
        label: ps.label || `${ps.widthIn} × ${ps.heightIn}"`,
        widthIn: Number(ps.widthIn.toFixed(3)),
        heightIn: Number(ps.heightIn.toFixed(3)),
      });
    }
    return list;
  }, [selectedDesktopPrinter, customPaperSizes]);

  const allPaperSizesForCalc = useMemo<PrintCustomPaperSize[]>(
    () =>
      driverPaperSizes.length > 0
        ? [...customPaperSizes, ...driverPaperSizes]
        : customPaperSizes,
    [customPaperSizes, driverPaperSizes]
  );

  // Revoke preview blob URL on unmount
  useEffect(() => {
    return () => {
      if (previewBlobUrlRef.current) {
        try {
          URL.revokeObjectURL(previewBlobUrlRef.current);
        } catch {
          // ignore
        }
        previewBlobUrlRef.current = null;
      }
    };
  }, []);

  const updateSettings = useCallback(
    (patch: Partial<PrintSettings>) => {
      onChangeSettings({ ...settings, ...patch });
    },
    [settings, onChangeSettings]
  );

  // Keep selectedQueueId valid if queues change while open
  useEffect(() => {
    if (!open) return;
    if (queuesWithPages.length === 0) {
      if (settings.scope === 'queue') {
        updateSettings({
          scope: isBlueprintMode ? 'current' : 'all',
          selectedQueueId: '',
        });
      }
      return;
    }
    if (!queuesWithPages.some((q) => q.id === settings.selectedQueueId)) {
      const preferred =
        activePageQueueId && queuesWithPages.some((q) => q.id === activePageQueueId)
          ? activePageQueueId
          : queuesWithPages[0].id;
      updateSettings({ selectedQueueId: preferred });
    }
  }, [
    open,
    queuesWithPages,
    settings.scope,
    settings.selectedQueueId,
    activePageQueueId,
    isBlueprintMode,
    updateSettings,
  ]);

  // Keep paperSizeId valid if a custom paper size was deleted externally (never select match-pdf during region scope)
  useEffect(() => {
    if (!open) return;
    const isBuiltin = BUILTIN_PRINT_PAPER_SIZES.some((p) => p.id === settings.paperSizeId);
    const isCustomOrDriver = allPaperSizesForCalc.some((p) => p.id === settings.paperSizeId);
    if (!isBuiltin && !isCustomOrDriver) {
      updateSettings({
        paperSizeId: settings.scope === 'region' ? 'letter' : isBlueprintMode ? 'match-pdf' : 'letter',
      });
    } else if (settings.scope === 'region' && settings.paperSizeId === 'match-pdf') {
      updateSettings({ paperSizeId: 'letter' });
    }
  }, [
    open,
    settings.scope,
    settings.paperSizeId,
    allPaperSizesForCalc,
    isBlueprintMode,
    updateSettings,
  ]);

  const selectedQueue = useMemo(
    () =>
      queuesWithPages.find((q) => q.id === settings.selectedQueueId) ??
      queuesWithPages[0] ??
      null,
    [queuesWithPages, settings.selectedQueueId]
  );

  const savedSelectedQueuePages = useMemo(
    () =>
      selectedQueue && numPages > 0
        ? normalizeQueuePages(selectedQueue.pages, numPages)
        : [],
    [selectedQueue, numPages]
  );

  const savedSelectedQueueRange = useMemo(
    () => formatPageRange(savedSelectedQueuePages),
    [savedSelectedQueuePages]
  );

  // Sync editable queue draft when switching queues or when saved queue updates while unmodified
  useEffect(() => {
    if (!open) return;
    if (!selectedQueue) {
      lastSyncedQueueIdRef.current = '';
      lastSyncedQueueRangeRef.current = '';
      setQueueRangeDraft('');
      setSavingNewQueueOpen(false);
      return;
    }
    if (pendingLoadedQueueDraftRef.current !== null) {
      const overrideDraft = pendingLoadedQueueDraftRef.current;
      pendingLoadedQueueDraftRef.current = null;
      lastSyncedQueueIdRef.current = selectedQueue.id;
      lastSyncedQueueRangeRef.current = savedSelectedQueueRange;
      setQueueRangeDraft(overrideDraft);
      setSavingNewQueueOpen(false);
      return;
    }
    const switchedQueue = lastSyncedQueueIdRef.current !== selectedQueue.id;
    const savedChanged = lastSyncedQueueRangeRef.current !== savedSelectedQueueRange;
    if (switchedQueue) {
      lastSyncedQueueIdRef.current = selectedQueue.id;
      lastSyncedQueueRangeRef.current = savedSelectedQueueRange;
      setQueueRangeDraft(savedSelectedQueueRange);
      setSavingNewQueueOpen(false);
    } else if (savedChanged) {
      const prevSaved = lastSyncedQueueRangeRef.current;
      lastSyncedQueueRangeRef.current = savedSelectedQueueRange;
      setQueueRangeDraft((curr) => (curr === prevSaved ? savedSelectedQueueRange : curr));
    }
  }, [open, selectedQueue, savedSelectedQueueRange]);

  const parsedQueueDraftPages = useMemo(() => {
    if (!selectedQueue || numPages <= 0) return [];
    const trimmed = queueRangeDraft.trim();
    if (!trimmed) return [];
    return normalizeQueuePages(parsePageRange(trimmed, numPages), numPages);
  }, [selectedQueue, queueRangeDraft, numPages]);

  const isQueueDraftSynced =
    !selectedQueue ||
    lastSyncedQueueIdRef.current !== selectedQueue.id ||
    queueRangeDraft.trim() === savedSelectedQueueRange;

  const effectiveQueuePages = useMemo(() => {
    if (!selectedQueue) return [];
    if (isQueueDraftSynced) return savedSelectedQueuePages;
    return parsedQueueDraftPages;
  }, [selectedQueue, isQueueDraftSynced, savedSelectedQueuePages, parsedQueueDraftPages]);

  const isQueueModified = useMemo(() => {
    if (!selectedQueue || lastSyncedQueueIdRef.current !== selectedQueue.id) return false;
    if (parsedQueueDraftPages.length === 0) return false;
    if (parsedQueueDraftPages.length !== savedSelectedQueuePages.length) return true;
    for (let i = 0; i < parsedQueueDraftPages.length; i++) {
      if (parsedQueueDraftPages[i] !== savedSelectedQueuePages[i]) return true;
    }
    return false;
  }, [selectedQueue, parsedQueueDraftPages, savedSelectedQueuePages]);

  const selectedRegionQueue = useMemo(
    () =>
      queuesWithPages.find((q) => q.id === (settings.regionQueueId || settings.selectedQueueId)) ??
      queuesWithPages[0] ??
      null,
    [queuesWithPages, settings.regionQueueId, settings.selectedQueueId]
  );

  const customRangePages = useMemo(
    () => (numPages > 0 ? parsePageRange(settings.customRange, numPages) : []),
    [settings.customRange, numPages]
  );

  const regionCustomRangePages = useMemo(
    () => (numPages > 0 ? parsePageRange(settings.regionCustomRange ?? '', numPages) : []),
    [settings.regionCustomRange, numPages]
  );

  const activeRegion: PrintRegionNorm | null =
    settings.scope === 'region' &&
    settings.printRegion &&
    settings.printRegion.pageNumber >= 1 &&
    settings.printRegion.pageNumber <= Math.max(1, numPages)
      ? settings.printRegion
      : null;

  const regionPageScope = settings.regionPageScope ?? 'current';

  // Raw pages from Print Range (before subset/reverse; passed to onPrint so App applies subset/reverse once)
  const rawRangePages = useMemo(() => {
    if (numPages <= 0) return [];
    if (settings.scope === 'region') {
      if (!activeRegion) return [];
      if (regionPageScope === 'queue') {
        if (!selectedRegionQueue) return [];
        return Array.from(
          new Set(selectedRegionQueue.pages.filter((p) => p >= 1 && p <= numPages))
        ).sort((a, b) => a - b);
      }
      if (regionPageScope === 'custom') {
        return regionCustomRangePages;
      }
      return [Math.min(Math.max(1, activeRegion.pageNumber), numPages)];
    }
    if (settings.scope === 'current') {
      const p = Math.min(Math.max(1, currentPage), numPages);
      return [p];
    }
    if (settings.scope === 'all') {
      return Array.from({ length: numPages }, (_, i) => i + 1);
    }
    if (settings.scope === 'queue') {
      if (!selectedQueue) return [];
      return effectiveQueuePages;
    }
    return customRangePages;
  }, [
    settings.scope,
    activeRegion,
    regionPageScope,
    selectedRegionQueue,
    regionCustomRangePages,
    currentPage,
    numPages,
    selectedQueue,
    effectiveQueuePages,
    customRangePages,
  ]);

  // Final ordered pages after Subset + Reverse (single-page region always prints its drawn page; multi-page region honors subset/reverse)
  const resolvedPages = useMemo(() => {
    if (settings.scope === 'region' && regionPageScope === 'current') return rawRangePages;
    return applyPrintSubsetAndReverse(rawRangePages, settings.subset, settings.reversePages);
  }, [settings.scope, regionPageScope, rawRangePages, settings.subset, settings.reversePages]);

  const scanPageClassByNumber = useMemo<Map<number, PrintScanPageClass>>(() => {
    const map = new Map<number, PrintScanPageClass>();
    if (!scanPageClasses) return map;
    for (const entry of scanPageClasses) {
      if (entry && typeof entry.pageNumber === 'number') {
        map.set(entry.pageNumber, entry);
      }
    }
    return map;
  }, [scanPageClasses]);

  const { cleanedScanCount, excludedBlueprintCount } = useMemo(() => {
    if (scanPageClassByNumber.size === 0 || resolvedPages.length === 0) {
      return { cleanedScanCount: 0, excludedBlueprintCount: 0 };
    }
    let cleaned = 0;
    let excluded = 0;
    const includeBlueprints = Boolean(settings.trueBlackIncludeBlueprints);
    const seen = new Set<number>();
    for (const pageNum of resolvedPages) {
      if (seen.has(pageNum)) continue;
      seen.add(pageNum);
      const cls = scanPageClassByNumber.get(pageNum);
      if (!cls || cls.kind !== 'cleanableScan') continue;
      if (!cls.isLargeFormat || includeBlueprints) {
        cleaned += 1;
      } else {
        excluded += 1;
      }
    }
    return { cleanedScanCount: cleaned, excludedBlueprintCount: excluded };
  }, [scanPageClassByNumber, resolvedPages, settings.trueBlackIncludeBlueprints]);

  const isTrueBlackColorModeActive = !settings.blackAndWhite && !settings.grayscale;
  const isTrueBlackDisabled = !hasDesktopNativePrint || !isTrueBlackColorModeActive;

  const trueBlackPreviewNotice = useMemo<string | null>(() => {
    if (
      !hasDesktopNativePrint ||
      !settings.trueBlackScannedText ||
      !isTrueBlackColorModeActive ||
      (cleanedScanCount === 0 && excludedBlueprintCount === 0)
    ) {
      return null;
    }
    if (cleanedScanCount > 0) {
      const base = `True-black scan text cleanup active for ${cleanedScanCount} scanned ${
        cleanedScanCount === 1 ? 'page' : 'pages'
      }`;
      if (excludedBlueprintCount > 0) {
        return `${base} · ${excludedBlueprintCount} large-format ${
          excludedBlueprintCount === 1 ? 'blueprint' : 'blueprints'
        } excluded`;
      }
      return base;
    }
    return `${excludedBlueprintCount} large-format scanned ${
      excludedBlueprintCount === 1 ? 'blueprint' : 'blueprints'
    } excluded (enable in Advanced to include)`;
  }, [
    hasDesktopNativePrint,
    settings.trueBlackScannedText,
    isTrueBlackColorModeActive,
    cleanedScanCount,
    excludedBlueprintCount,
  ]);

  const hasAnnotationsOnlyWhiteFill = useMemo<boolean>(() => {
    if (settings.printWhat !== 'annotations-only' || resolvedPages.length === 0) return false;
    const targetPageSet = new Set<number>(resolvedPages);
    const targetAnnots = annotations.filter((a) => targetPageSet.has(a.pageNumber));
    const { filteredAnnotations } = filterAnnotationsForPrintWhat(targetAnnots, 'annotations-only');
    return filteredAnnotations.some((a) => hasNearWhiteVisibleFill(a));
  }, [settings.printWhat, resolvedPages, annotations]);

  // Clamp previewIdx whenever resolvedPages changes
  const safePreviewIdx =
    resolvedPages.length > 0 ? Math.min(previewIdx, resolvedPages.length - 1) : 0;
  useEffect(() => {
    if (safePreviewIdx !== previewIdx) {
      setPreviewIdx(safePreviewIdx);
    }
  }, [safePreviewIdx, previewIdx]);

  const activePreviewPage =
    resolvedPages.length > 0
      ? resolvedPages[safePreviewIdx]
      : Math.min(Math.max(1, currentPage), Math.max(1, numPages));

  // Reset probed page dimensions when document tab or revision changes
  useEffect(() => {
    setProbedPageDims({});
  }, [tabId, docRevision]);

  // Asynchronously probe any pages in resolvedPages whose dimensions aren't yet in pageDimensions
  useEffect(() => {
    if (!open || !pdfDoc || resolvedPages.length === 0) return;
    const missingPages = resolvedPages.filter((p) => {
      const cached = pageDimensions[p];
      if (cached && cached.width > 0 && cached.height > 0) return false;
      const probed = probedPageDims[p];
      if (probed && probed.width > 0 && probed.height > 0) return false;
      return true;
    });
    if (missingPages.length === 0) return;

    let cancelled = false;
    void (async () => {
      const batch: Record<number, { width: number; height: number }> = {};
      for (let i = 0; i < missingPages.length; i++) {
        if (cancelled) return;
        const pNum = missingPages[i];
        let page: PDFPageProxy | null = null;
        try {
          page = await pdfDoc.getPage(pNum);
          if (cancelled) return;
          const vp = page.getViewport({ scale: 1 });
          if (vp.width > 0 && vp.height > 0) {
            batch[pNum] = { width: vp.width, height: vp.height };
          }
        } catch {
          // ignore individual probe failures
        } finally {
          if (page) {
            const win = virtualWindowRef.current;
            if (pNum < win.start || pNum > win.end) {
              try {
                page.cleanup();
              } catch {
                // ignore
              }
            }
          }
        }
      }
      if (!cancelled && Object.keys(batch).length > 0) {
        setProbedPageDims((prev) => ({ ...prev, ...batch }));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, pdfDoc, resolvedPages, pageDimensions, probedPageDims]);

  const effectivePagePlacement = resolveEffectivePagePlacement(settings);

  // Full page dimensions in inches for active preview page
  const cachedPageDim = pageDimensions[activePreviewPage] ?? probedPageDims[activePreviewPage];
  const matchingLiveDims =
    liveDocDimsIn && liveDocDimsIn.page === activePreviewPage ? liveDocDimsIn : null;
  const fullDocWIn = matchingLiveDims
    ? matchingLiveDims.w
    : cachedPageDim && cachedPageDim.width > 0
    ? cachedPageDim.width / 72
    : FALLBACK_DOC_W_IN;
  const fullDocHIn = matchingLiveDims
    ? matchingLiveDims.h
    : cachedPageDim && cachedPageDim.height > 0
    ? cachedPageDim.height / 72
    : FALLBACK_DOC_H_IN;

  const activeInkBox =
    settings.fitToContent &&
    settings.scope !== 'region' &&
    detectedInkBox &&
    detectedInkBox.page === activePreviewPage &&
    detectedInkBox.printWhat === settings.printWhat
      ? detectedInkBox.box
      : null;

  // Effective cropped content dimensions (region crop, fit-to-content ink trim, or full page)
  const effectiveCropNorm: NormRect | null = activeRegion
    ? {
        x: activeRegion.x,
        y: activeRegion.y,
        width: activeRegion.width,
        height: activeRegion.height,
      }
    : activeInkBox;

  const docWIn = effectiveCropNorm ? fullDocWIn * effectiveCropNorm.width : fullDocWIn;
  const docHIn = effectiveCropNorm ? fullDocHIn * effectiveCropNorm.height : fullDocHIn;

  // Resolve dimensions for EVERY page in resolvedPages
  const rangePageEntries = useMemo(() => {
    return resolvedPages.map((pNum) => {
      const live = liveDocDimsIn && liveDocDimsIn.page === pNum ? liveDocDimsIn : null;
      const dim = pageDimensions[pNum] ?? probedPageDims[pNum];
      const baseWIn = live
        ? live.w
        : dim && dim.width > 0
        ? dim.width / 72
        : FALLBACK_DOC_W_IN;
      const baseHIn = live
        ? live.h
        : dim && dim.height > 0
        ? dim.height / 72
        : FALLBACK_DOC_H_IN;
      const crop = activeRegion
        ? activeRegion
        : pNum === activePreviewPage && activeInkBox
        ? activeInkBox
        : null;
      return {
        pageNumber: pNum,
        fullWIn: baseWIn,
        fullHIn: baseHIn,
        docWIn: crop ? Math.max(0.05, baseWIn * crop.width) : baseWIn,
        docHIn: crop ? Math.max(0.05, baseHIn * crop.height) : baseHIn,
      };
    });
  }, [
    resolvedPages,
    liveDocDimsIn,
    pageDimensions,
    probedPageDims,
    activeRegion,
    activePreviewPage,
    activeInkBox,
  ]);

  // Largest page dimensions across all pages in resolvedPages (used when Match PDF + Choose paper source OFF)
  const largestRangePageSizeIn = useMemo(() => {
    const sourcePages =
      rangePageEntries.length > 0
        ? rangePageEntries.map((e) => ({ widthIn: e.docWIn, heightIn: e.docHIn }))
        : [{ widthIn: docWIn, heightIn: docHIn }];
    return computeLargestRangePageSizeIn(sourcePages, settings.orientation, settings.autoRotate);
  }, [rangePageEntries, docWIn, docHIn, settings.orientation, settings.autoRotate]);

  // Evaluate paper sheet size, per-page / uniform scale, and clip status for ALL pages in resolvedPages
  const rangeEvaluation = useMemo(() => {
    const withPaper = rangePageEntries.map((entry) => {
      const { paperWIn: pPaperW, paperHIn: pPaperH } = resolveSheetDimensionsForPageIn(
        entry.docWIn,
        entry.docHIn,
        settings,
        allPaperSizesForCalc,
        largestRangePageSizeIn
      );
      return { ...entry, paperWIn: pPaperW, paperHIn: pPaperH };
    });

    const isFitMode =
      settings.scaleMode === 'reduce-to-fit' || settings.scaleMode === 'expand-to-fill';
    const uniformReducePct =
      withPaper.length > 0 ? computeUniformFitScalePct(withPaper, resolvedMarginsIn, true) : 100;
    const uniformExpandPct =
      withPaper.length > 0 ? computeUniformFitScalePct(withPaper, resolvedMarginsIn, false) : 100;
    const activeUniformFitPct =
      isFitMode && settings.consistentScaleAcrossPages && withPaper.length > 1
        ? settings.scaleMode === 'reduce-to-fit'
          ? uniformReducePct
          : uniformExpandPct
        : null;

    const evaluated = withPaper.map((entry) => {
      const scalePct = resolvePageEffectiveScalePct(
        entry.docWIn,
        entry.docHIn,
        entry.paperWIn,
        entry.paperHIn,
        settings,
        resolvedMarginsIn,
        activeUniformFitPct
      );
      const scaledWIn = entry.docWIn * (scalePct / 100);
      const scaledHIn = entry.docHIn * (scalePct / 100);
      const willClip =
        !settings.tileLargePages &&
        (scaledWIn > entry.paperWIn + 0.05 || scaledHIn > entry.paperHIn + 0.05);
      return {
        ...entry,
        scalePct,
        scaledWIn,
        scaledHIn,
        willClip,
      };
    });

    let hasMixedPageSizes = false;
    let hasMixedFullPageSizes = false;
    let minArea = Infinity;
    let maxArea = -1;
    let minDim = { w: docWIn, h: docHIn };
    let maxDim = { w: docWIn, h: docHIn };
    let fullMinArea = Infinity;
    let fullMaxArea = -1;
    let fullMinDim =
      evaluated.length > 0 ? { w: evaluated[0].fullWIn, h: evaluated[0].fullHIn } : { w: 0, h: 0 };
    let fullMaxDim =
      evaluated.length > 0 ? { w: evaluated[0].fullWIn, h: evaluated[0].fullHIn } : { w: 0, h: 0 };
    let firstShort = 0;
    let firstLong = 0;
    let firstFullShort = 0;
    let firstFullLong = 0;
    let firstFullW = 0;
    let firstFullH = 0;
    let hasMixedSizesForMatchPdf = false;
    const clippingPages: number[] = [];
    let minScalePct = Infinity;
    let maxScalePct = -1;
    let allPagesTrueScale = evaluated.length > 0;
    let allPagesLetterDoc = evaluated.length > 0;
    let allPaperSheetsLetter = evaluated.length > 0;
    let paperMismatchCount = 0;

    const isLetterDimensionsIn = (wIn: number, hIn: number): boolean => {
      const shortSide = Math.min(wIn, hIn);
      const longSide = Math.max(wIn, hIn);
      return Math.abs(shortSide - 8.5) <= 0.15 && Math.abs(longSide - 11) <= 0.15;
    };

    const shouldCheckFixedPaperMismatch =
      settings.paperSizeId !== 'match-pdf' &&
      settings.scope !== 'region' &&
      evaluated.length > 0;
    const selectedPaperSpec = shouldCheckFixedPaperMismatch
      ? getPaperSpecById(settings.paperSizeId, allPaperSizesForCalc)
      : null;
    const rawPaperW =
      selectedPaperSpec?.widthIn && selectedPaperSpec.widthIn > 0
        ? selectedPaperSpec.widthIn
        : FALLBACK_DOC_W_IN;
    const rawPaperH =
      selectedPaperSpec?.heightIn && selectedPaperSpec.heightIn > 0
        ? selectedPaperSpec.heightIn
        : FALLBACK_DOC_H_IN;
    const paperShort = Math.min(rawPaperW, rawPaperH);
    const paperLong = Math.max(rawPaperW, rawPaperH);
    const isAutoRotatePaperMatch = settings.orientation === 'auto' && settings.autoRotate;

    for (let i = 0; i < evaluated.length; i++) {
      const e = evaluated[i];
      const s = Math.min(e.docWIn, e.docHIn);
      const l = Math.max(e.docWIn, e.docHIn);
      if (i === 0) {
        firstShort = s;
        firstLong = l;
      } else if (Math.abs(s - firstShort) > 0.15 || Math.abs(l - firstLong) > 0.15) {
        hasMixedPageSizes = true;
      }
      const area = e.docWIn * e.docHIn;
      if (area < minArea) {
        minArea = area;
        minDim = { w: e.docWIn, h: e.docHIn };
      }
      if (area > maxArea) {
        maxArea = area;
        maxDim = { w: e.docWIn, h: e.docHIn };
      }

      const fullShort = Math.min(e.fullWIn, e.fullHIn);
      const fullLong = Math.max(e.fullWIn, e.fullHIn);
      if (i === 0) {
        firstFullShort = fullShort;
        firstFullLong = fullLong;
        firstFullW = e.fullWIn;
        firstFullH = e.fullHIn;
      } else {
        const differsOrientationAgnostic =
          Math.abs(fullShort - firstFullShort) > 0.15 ||
          Math.abs(fullLong - firstFullLong) > 0.15;
        if (differsOrientationAgnostic) {
          hasMixedFullPageSizes = true;
        }
        const differsForMatchPdf = isAutoRotatePaperMatch
          ? differsOrientationAgnostic
          : Math.abs(e.fullWIn - firstFullW) > 0.15 ||
            Math.abs(e.fullHIn - firstFullH) > 0.15;
        if (differsForMatchPdf) {
          hasMixedSizesForMatchPdf = true;
        }
      }
      const fullArea = e.fullWIn * e.fullHIn;
      if (fullArea < fullMinArea) {
        fullMinArea = fullArea;
        fullMinDim = { w: e.fullWIn, h: e.fullHIn };
      }
      if (fullArea > fullMaxArea) {
        fullMaxArea = fullArea;
        fullMaxDim = { w: e.fullWIn, h: e.fullHIn };
      }

      if (e.willClip) {
        clippingPages.push(e.pageNumber);
      }
      if (shouldCheckFixedPaperMismatch) {
        const matchesSelectedPaper = isAutoRotatePaperMatch
          ? Math.abs(fullShort - paperShort) <= 0.15 && Math.abs(fullLong - paperLong) <= 0.15
          : settings.orientation === 'portrait'
          ? Math.abs(e.fullWIn - paperShort) <= 0.15 && Math.abs(e.fullHIn - paperLong) <= 0.15
          : settings.orientation === 'landscape'
          ? Math.abs(e.fullWIn - paperLong) <= 0.15 && Math.abs(e.fullHIn - paperShort) <= 0.15
          : Math.abs(e.fullWIn - rawPaperW) <= 0.15 && Math.abs(e.fullHIn - rawPaperH) <= 0.15;
        if (!matchesSelectedPaper) {
          paperMismatchCount += 1;
        }
      }
      if (e.scalePct < minScalePct) minScalePct = e.scalePct;
      if (e.scalePct > maxScalePct) maxScalePct = e.scalePct;
      if (Math.abs(e.scalePct - 100) >= 0.005) {
        allPagesTrueScale = false;
      }
      if (!isLetterDimensionsIn(e.fullWIn, e.fullHIn)) {
        allPagesLetterDoc = false;
      }
      if (!isLetterDimensionsIn(e.paperWIn, e.paperHIn)) {
        allPaperSheetsLetter = false;
      }
    }

    let paperMismatchNotice: string | null = null;
    if (shouldCheckFixedPaperMismatch && selectedPaperSpec && paperMismatchCount > 0) {
      const fmtCompact = (v: number) => {
        const r = Math.round(v * 10) / 10;
        return Number.isInteger(r) ? `${r}` : r.toFixed(1);
      };
      const targetPaperLabel =
        selectedPaperSpec.widthIn && selectedPaperSpec.heightIn
          ? `${fmtCompact(selectedPaperSpec.widthIn)}×${fmtCompact(selectedPaperSpec.heightIn)}"`
          : selectedPaperSpec.shortLabel;
      if (hasMixedFullPageSizes) {
        paperMismatchNotice = `Note: ${paperMismatchCount} of ${evaluated.length} pages don't match ${targetPaperLabel} (pages range from ${fmtCompact(fullMinDim.w)}×${fmtCompact(fullMinDim.h)}" to ${fullMaxDim.w.toFixed(1)}×${fullMaxDim.h.toFixed(1)}").`;
      } else if (paperMismatchCount === evaluated.length) {
        paperMismatchNotice = `Note: Selected ${evaluated.length === 1 ? 'page is' : 'pages are'} ${evaluated[0].fullWIn.toFixed(1)}×${evaluated[0].fullHIn.toFixed(1)}", which differs from ${targetPaperLabel}.`;
      } else {
        paperMismatchNotice = `Note: ${paperMismatchCount} of ${evaluated.length} pages don't match ${targetPaperLabel} in the current orientation.`;
      }
    }

    return {
      pages: evaluated,
      activeUniformFitPct,
      uniformReducePct,
      uniformExpandPct,
      hasMixedPageSizes,
      hasMixedSizesForMatchPdf,
      minDim,
      maxDim,
      clippingPages,
      paperMismatchCount,
      paperMismatchNotice,
      minScalePct: Number.isFinite(minScalePct) ? minScalePct : 100,
      maxScalePct: maxScalePct >= 0 ? maxScalePct : 100,
      hasVaryingScale:
        Number.isFinite(minScalePct) && maxScalePct >= 0 && maxScalePct - minScalePct > 0.05,
      allPagesTrueScale,
      allPagesLetterDoc,
      allPaperSheetsLetter,
    };
  }, [
    rangePageEntries,
    settings,
    allPaperSizesForCalc,
    largestRangePageSizeIn,
    resolvedMarginsIn,
    docWIn,
    docHIn,
  ]);

  const { paperWIn, paperHIn } = useMemo(
    () =>
      resolveSheetDimensionsForPageIn(
        docWIn,
        docHIn,
        settings,
        allPaperSizesForCalc,
        largestRangePageSizeIn
      ),
    [docWIn, docHIn, settings, allPaperSizesForCalc, largestRangePageSizeIn]
  );

  const effectiveScalePct = useMemo(
    () =>
      resolvePageEffectiveScalePct(
        docWIn,
        docHIn,
        paperWIn,
        paperHIn,
        settings,
        resolvedMarginsIn,
        rangeEvaluation.activeUniformFitPct
      ),
    [
      docWIn,
      docHIn,
      paperWIn,
      paperHIn,
      settings,
      resolvedMarginsIn,
      rangeEvaluation.activeUniformFitPct,
    ]
  );

  // Sync scaleDraft when customScalePct or dynamic 'fit' scale changes externally
  useEffect(() => {
    if (!scaleInputFocusedRef.current) {
      setScaleDraft(
        formatScaleNumber(
          settings.scaleMode === 'fit' ? effectiveScalePct : settings.customScalePct
        )
      );
    }
  }, [settings.scaleMode, settings.customScalePct, effectiveScalePct]);

  const activePageReducePct = useMemo(
    () => computeSinglePageFitScalePct(docWIn, docHIn, paperWIn, paperHIn, resolvedMarginsIn, true),
    [docWIn, docHIn, paperWIn, paperHIn, resolvedMarginsIn]
  );
  const activePageExpandPct = useMemo(
    () =>
      computeSinglePageFitScalePct(docWIn, docHIn, paperWIn, paperHIn, resolvedMarginsIn, false),
    [docWIn, docHIn, paperWIn, paperHIn, resolvedMarginsIn]
  );

  const isTrueScale =
    rangeEvaluation.pages.length > 0
      ? rangeEvaluation.allPagesTrueScale
      : Math.abs(effectiveScalePct - 100) < 0.0005;

  const activeTileGrid = useMemo(() => {
    if (!settings.tileLargePages) return null;
    const scaledW = docWIn * (effectiveScalePct / 100);
    const scaledH = docHIn * (effectiveScalePct / 100);
    return computeTileGrid(
      scaledW,
      scaledH,
      paperWIn,
      paperHIn,
      settings.tileOverlapIn,
      resolvedMarginsIn
    );
  }, [
    settings.tileLargePages,
    docWIn,
    docHIn,
    effectiveScalePct,
    paperWIn,
    paperHIn,
    settings.tileOverlapIn,
    resolvedMarginsIn,
  ]);

  // Total tiled sheets across all pages in job
  const totalOutputSheets = useMemo(() => {
    if (!settings.tileLargePages) return resolvedPages.length;
    if (resolvedPages.length === 0) return 0;
    if (resolvedPages.length === 1 && activeTileGrid) {
      return activeTileGrid.totalTiles;
    }
    let total = 0;
    for (let i = 0; i < rangeEvaluation.pages.length; i++) {
      const p = rangeEvaluation.pages[i];
      const grid = computeTileGrid(
        p.scaledWIn,
        p.scaledHIn,
        p.paperWIn,
        p.paperHIn,
        settings.tileOverlapIn,
        resolvedMarginsIn
      );
      total += grid.totalTiles;
    }
    return total;
  }, [
    settings.tileLargePages,
    resolvedPages.length,
    activeTileGrid,
    rangeEvaluation.pages,
    settings.tileOverlapIn,
    resolvedMarginsIn,
  ]);

  const isLargeJob = totalOutputSheets > 25;

  // Render live preview for activePreviewPage + settings.printWhat (+ region crop or fitToContent ink trim)
  const activePageAnnotations = useMemo(
    () => annotations.filter((a) => a.pageNumber === activePreviewPage),
    [annotations, activePreviewPage]
  );

  // Fast ink bounding-box sampler for a given page
  const sampleInkBoundingBoxForPage = useCallback(
    async (
      targetPageNum: number,
      targetPrintWhat: PrintWhatMode
    ): Promise<{ box: NormRect | null; pageWIn: number; pageHIn: number }> => {
      const canRender = Boolean(pdfDoc || isDesktopPdfiumActiveForDoc(tabId, docRevision));
      if (!canRender || targetPageNum < 1 || targetPageNum > numPages) {
        return { box: null, pageWIn: fullDocWIn, pageHIn: fullDocHIn };
      }
      const pAnnots = annotations.filter((a) => a.pageNumber === targetPageNum);
      const { shouldRenderPdfPage, filteredAnnotations } = filterAnnotationsForPrintWhat(
        pAnnots,
        targetPrintWhat
      );

      let page: PDFPageProxy | null = null;
      let decodedBitmap: ImageBitmap | null = null;
      const canvas = document.createElement('canvas');

      try {
        const cachedDim = pageDimensions[targetPageNum];
        let baseWidthPt = cachedDim?.width ?? 0;
        let baseHeightPt = cachedDim?.height ?? 0;

        let cachedBlob: Blob | null = null;
        if (shouldRenderPdfPage) {
          cachedBlob = await pageRenderCache.getPreviewBlob(tabId, docRevision, targetPageNum);
        }

        if (baseWidthPt <= 0 || baseHeightPt <= 0) {
          const pdfiumDims = await tryResolvePdfiumPageDimsPt(tabId, docRevision, targetPageNum);
          if (pdfiumDims) {
            baseWidthPt = pdfiumDims.width;
            baseHeightPt = pdfiumDims.height;
          }
        }

        if (baseWidthPt <= 0 || baseHeightPt <= 0) {
          const doc = pdfDoc ?? (await ensurePdfJsDoc(tabId, 'print-studio-ink-bounds-dims'));
          if (!doc) {
            return { box: null, pageWIn: fullDocWIn, pageHIn: fullDocHIn };
          }
          page = await doc.getPage(targetPageNum);
          const vp1 = page.getViewport({ scale: 1 });
          baseWidthPt = vp1.width;
          baseHeightPt = vp1.height;
        }

        const pWIn = Math.max(0.1, baseWidthPt / 72);
        const pHIn = Math.max(0.1, baseHeightPt / 72);
        const maxSampleSide = 1600;
        const sampleScale = Math.min(2.0, maxSampleSide / Math.max(1, baseWidthPt, baseHeightPt));
        const targetW = Math.max(1, Math.round(baseWidthPt * sampleScale));
        const targetH = Math.max(1, Math.round(baseHeightPt * sampleScale));

        if (shouldRenderPdfPage && cachedBlob && typeof createImageBitmap === 'function') {
          try {
            decodedBitmap = await createImageBitmap(cachedBlob);
            const cachedMaxSide = Math.max(decodedBitmap.width, decodedBitmap.height);
            const targetMaxSide = Math.max(targetW, targetH);
            if (cachedMaxSide < targetMaxSide * 0.85) {
              // Cached preview is too low-resolution for thin CAD hairlines; re-render at 1600px cap
              try {
                decodedBitmap.close();
              } catch {
                // ignore
              }
              decodedBitmap = null;
            } else {
              const scaleDown = Math.min(1, maxSampleSide / Math.max(1, cachedMaxSide));
              canvas.width = Math.max(1, Math.round(decodedBitmap.width * scaleDown));
              canvas.height = Math.max(1, Math.round(decodedBitmap.height * scaleDown));
              const ctx = canvas.getContext('2d', { willReadFrequently: true });
              if (ctx) {
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                ctx.drawImage(decodedBitmap, 0, 0, canvas.width, canvas.height);
                if (filteredAnnotations.length > 0) {
                  await drawAnnotationsOnThumbnailCanvas({
                    ctx,
                    pageAnnotations: filteredAnnotations,
                    canvasWidth: canvas.width,
                    canvasHeight: canvas.height,
                    baseWidthPt,
                    baseHeightPt,
                    measureSettings,
                    distanceScale,
                    forPrint: true,
                  });
                }
              }
            }
          } catch {
            decodedBitmap = null;
          }
        }

        if (!decodedBitmap) {
          if (shouldRenderPdfPage) {
            canvas.width = targetW;
            canvas.height = targetH;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (!ctx) return { box: null, pageWIn: pWIn, pageHIn: pHIn };
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);

            const renderedViaPdfium = Boolean(
              await renderPrintPageViaPdfiumToCanvas({
                docKey: tabId,
                docRevision,
                pageNumber: targetPageNum,
                fullWidthPx: targetW,
                fullHeightPx: targetH,
                targetCanvas: canvas,
                targetCtx: ctx,
                canvasW: canvas.width,
                canvasH: canvas.height,
                willReadFrequently: true,
                tier: 'l2',
              })
            );

            if (!renderedViaPdfium) {
              if (!page) {
                const doc = pdfDoc ?? (await ensurePdfJsDoc(tabId, 'print-studio-ink-bounds-render'));
                if (!doc) return { box: null, pageWIn: pWIn, pageHIn: pHIn };
                page = await doc.getPage(targetPageNum);
              }
              const vp = page.getViewport({ scale: sampleScale });
              canvas.width = Math.max(1, Math.round(vp.width));
              canvas.height = Math.max(1, Math.round(vp.height));
              ctx.fillStyle = '#ffffff';
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              await page.render({
                canvas,
                canvasContext: ctx,
                viewport: vp,
                intent: 'print',
              }).promise;
            }
            if (filteredAnnotations.length > 0) {
              await drawAnnotationsOnThumbnailCanvas({
                ctx,
                pageAnnotations: filteredAnnotations,
                canvasWidth: canvas.width,
                canvasHeight: canvas.height,
                baseWidthPt,
                baseHeightPt,
                measureSettings,
                distanceScale,
                forPrint: true,
              });
            }
          } else {
            canvas.width = targetW;
            canvas.height = targetH;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (!ctx) return { box: null, pageWIn: pWIn, pageHIn: pHIn };
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            if (filteredAnnotations.length > 0) {
              await drawAnnotationsOnThumbnailCanvas({
                ctx,
                pageAnnotations: filteredAnnotations,
                canvasWidth: canvas.width,
                canvasHeight: canvas.height,
                baseWidthPt,
                baseHeightPt,
                measureSettings,
                distanceScale,
                forPrint: true,
              });
            }
          }
        }

        const box = detectInkBoundingBoxNorm(canvas, pWIn, pHIn);
        return { box, pageWIn: pWIn, pageHIn: pHIn };
      } finally {
        if (decodedBitmap) {
          try {
            decodedBitmap.close();
          } catch {
            // ignore
          }
        }
        canvas.width = 0;
        canvas.height = 0;
        if (page) {
          const win = virtualWindowRef.current;
          if (targetPageNum < win.start || targetPageNum > win.end) {
            try {
              page.cleanup();
            } catch {
              // ignore
            }
          }
        }
      }
    },
    [
      pdfDoc,
      numPages,
      fullDocWIn,
      fullDocHIn,
      annotations,
      pageDimensions,
      tabId,
      docRevision,
      measureSettings,
      distanceScale,
    ]
  );

  // Auto-detect ink box for active preview page whenever fitToContent is enabled
  useEffect(() => {
    const canRender = Boolean(pdfDoc || isDesktopPdfiumActiveForDoc(tabId, docRevision));
    if (!open || !settings.fitToContent || settings.scope === 'region' || !canRender) return;
    if (
      detectedInkBox &&
      detectedInkBox.page === activePreviewPage &&
      detectedInkBox.printWhat === settings.printWhat
    ) {
      return;
    }
    let cancelled = false;
    void sampleInkBoundingBoxForPage(activePreviewPage, settings.printWhat).then(({ box }) => {
      if (!cancelled && box) {
        setDetectedInkBox({ page: activePreviewPage, printWhat: settings.printWhat, box });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    open,
    settings.fitToContent,
    settings.scope,
    settings.printWhat,
    pdfDoc,
    tabId,
    docRevision,
    activePreviewPage,
    detectedInkBox,
    sampleInkBoundingBoxForPage,
  ]);

  useEffect(() => {
    const canRender = Boolean(pdfDoc || isDesktopPdfiumActiveForDoc(tabId, docRevision));
    if (!open || !canRender || activePreviewPage < 1 || activePreviewPage > numPages) {
      return;
    }

    let cancelled = false;
    setPreviewLoading(true);

    const setNextUrl = (nextUrl: string | null) => {
      const prev = previewBlobUrlRef.current;
      previewBlobUrlRef.current = nextUrl;
      setPreviewBlobUrl(nextUrl);
      if (prev && prev !== nextUrl) {
        try {
          URL.revokeObjectURL(prev);
        } catch {
          // ignore
        }
      }
    };

    const run = async () => {
      const { shouldRenderPdfPage, filteredAnnotations } = filterAnnotationsForPrintWhat(
        activePageAnnotations,
        settings.printWhat
      );
      const simulateOverprint = settings.printWhat === 'annotations-only' && previewOverprint;
      const shouldRenderPreviewPdfPage = shouldRenderPdfPage || simulateOverprint;

      let page: PDFPageProxy | null = null;
      const canvas = document.createElement('canvas');
      let decodedBitmap: ImageBitmap | null = null;

      const drawPreviewAnnotations = async (
        targetCtx: CanvasRenderingContext2D,
        targetW: number,
        targetH: number,
        drawOpts: {
          canvasWidth: number;
          canvasHeight: number;
          baseWidthPt: number;
          baseHeightPt: number;
          offsetX?: number;
          offsetY?: number;
        }
      ) => {
        if (filteredAnnotations.length === 0) return;
        if (simulateOverprint) {
          const annotCanvas = document.createElement('canvas');
          annotCanvas.width = targetW;
          annotCanvas.height = targetH;
          const annotCtx = annotCanvas.getContext('2d');
          if (!annotCtx) return;
          try {
            if (drawOpts.offsetX || drawOpts.offsetY) {
              annotCtx.save();
              annotCtx.translate(drawOpts.offsetX ?? 0, drawOpts.offsetY ?? 0);
            }
            await drawAnnotationsOnThumbnailCanvas({
              ctx: annotCtx,
              pageAnnotations: filteredAnnotations,
              canvasWidth: drawOpts.canvasWidth,
              canvasHeight: drawOpts.canvasHeight,
              baseWidthPt: drawOpts.baseWidthPt,
              baseHeightPt: drawOpts.baseHeightPt,
              measureSettings,
              distanceScale,
              forPrint: true,
            });
            if (drawOpts.offsetX || drawOpts.offsetY) {
              annotCtx.restore();
            }
            if (cancelled) return;
            targetCtx.save();
            targetCtx.globalCompositeOperation = 'multiply';
            targetCtx.drawImage(annotCanvas, 0, 0);
            targetCtx.restore();
          } finally {
            annotCanvas.width = 0;
            annotCanvas.height = 0;
          }
          return;
        }
        if (drawOpts.offsetX || drawOpts.offsetY) {
          targetCtx.save();
          targetCtx.translate(drawOpts.offsetX ?? 0, drawOpts.offsetY ?? 0);
        }
        await drawAnnotationsOnThumbnailCanvas({
          ctx: targetCtx,
          pageAnnotations: filteredAnnotations,
          canvasWidth: drawOpts.canvasWidth,
          canvasHeight: drawOpts.canvasHeight,
          baseWidthPt: drawOpts.baseWidthPt,
          baseHeightPt: drawOpts.baseHeightPt,
          measureSettings,
          distanceScale,
          forPrint: true,
        });
        if (drawOpts.offsetX || drawOpts.offsetY) {
          targetCtx.restore();
        }
      };

      try {
        let baseWidthPt = cachedPageDim?.width ?? 0;
        let baseHeightPt = cachedPageDim?.height ?? 0;

        let cachedBlob: Blob | null = null;
        if (shouldRenderPreviewPdfPage) {
          cachedBlob = await pageRenderCache.getPreviewBlob(
            tabId,
            docRevision,
            activePreviewPage
          );
          if (cancelled) return;
        }

        if (baseWidthPt <= 0 || baseHeightPt <= 0) {
          const pdfiumDims = await tryResolvePdfiumPageDimsPt(tabId, docRevision, activePreviewPage);
          if (cancelled) return;
          if (pdfiumDims) {
            baseWidthPt = pdfiumDims.width;
            baseHeightPt = pdfiumDims.height;
          }
        }

        if (baseWidthPt <= 0 || baseHeightPt <= 0) {
          const doc = pdfDoc ?? (await ensurePdfJsDoc(tabId, 'print-studio-preview-dims'));
          if (cancelled || !doc) return;
          page = await doc.getPage(activePreviewPage);
          if (cancelled) return;
          const vp1 = page.getViewport({ scale: 1 });
          baseWidthPt = vp1.width;
          baseHeightPt = vp1.height;
        }

        if (!cancelled && baseWidthPt > 0 && baseHeightPt > 0) {
          setLiveDocDimsIn({
            page: activePreviewPage,
            w: baseWidthPt / 72,
            h: baseHeightPt / 72,
          });
        }

        const crop = effectiveCropNorm;
        const needsCrop = Boolean(
          crop &&
            (crop.x > 0.001 || crop.y > 0.001 || crop.width < 0.999 || crop.height < 0.999)
        );

        // Ultra-fast zero-canvas path: cached PDF preview + no annotations + no crop
        if (shouldRenderPreviewPdfPage && cachedBlob && filteredAnnotations.length === 0 && !needsCrop) {
          const url = URL.createObjectURL(cachedBlob);
          if (cancelled) {
            URL.revokeObjectURL(url);
            return;
          }
          setNextUrl(url);
          return;
        }

        const maxPreviewSide = enlargedOpen ? 1800 : 1400;

        // High-res sub-region direct render when region/ink crop is active and small
        if (needsCrop && crop) {
          const cropWidthPt = Math.max(1, baseWidthPt * crop.width);
          const cropHeightPt = Math.max(1, baseHeightPt * crop.height);
          const cropScale = Math.min(3.0, maxPreviewSide / Math.max(1, cropWidthPt, cropHeightPt));
          const fullScaledW = baseWidthPt * cropScale;
          const fullScaledH = baseHeightPt * cropScale;
          const originXPx = crop.x * fullScaledW;
          const originYPx = crop.y * fullScaledH;

          canvas.width = Math.max(1, Math.round(cropWidthPt * cropScale));
          canvas.height = Math.max(1, Math.round(cropHeightPt * cropScale));
          const ctx = canvas.getContext('2d');
          if (!ctx) return;
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);

          if (shouldRenderPreviewPdfPage) {
            const fullW = Math.max(1, Math.round(fullScaledW));
            const fullH = Math.max(1, Math.round(fullScaledH));
            const clipX = Math.max(0, Math.min(fullW - 1, Math.floor(originXPx)));
            const clipY = Math.max(0, Math.min(fullH - 1, Math.floor(originYPx)));
            const clipRight = Math.min(fullW, Math.ceil(originXPx + canvas.width));
            const clipBottom = Math.min(fullH, Math.ceil(originYPx + canvas.height));
            const clipW = Math.max(1, clipRight - clipX);
            const clipH = Math.max(1, clipBottom - clipY);

            const renderedViaPdfium = Boolean(
              await renderPrintPageViaPdfiumToCanvas({
                docKey: tabId,
                docRevision,
                pageNumber: activePreviewPage,
                fullWidthPx: fullW,
                fullHeightPx: fullH,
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
                targetCanvas: canvas,
                targetCtx: ctx,
                canvasW: canvas.width,
                canvasH: canvas.height,
                tier: 'fg',
                isCancelled: () => cancelled,
              })
            );
            if (cancelled) return;

            if (!renderedViaPdfium) {
              if (!page) {
                const doc = pdfDoc ?? (await ensurePdfJsDoc(tabId, 'print-studio-preview-crop'));
                if (cancelled || !doc) return;
                page = await doc.getPage(activePreviewPage);
                if (cancelled) return;
              }
              const vp = page.getViewport({
                scale: cropScale,
                offsetX: -originXPx,
                offsetY: -originYPx,
              });
              const renderTask = page.render({
                canvas,
                canvasContext: ctx,
                viewport: vp,
                intent: 'print',
              });
              try {
                await renderTask.promise;
              } catch (err: unknown) {
                if (
                  cancelled ||
                  (err instanceof Error && err.name === 'RenderingCancelledException')
                ) {
                  return;
                }
                throw err;
              }
              if (cancelled) return;
            }
          }

          await drawPreviewAnnotations(ctx, canvas.width, canvas.height, {
            canvasWidth: fullScaledW,
            canvasHeight: fullScaledH,
            baseWidthPt,
            baseHeightPt,
            offsetX: -originXPx,
            offsetY: -originYPx,
          });

          if (cancelled) return;
          const outBlob = await new Promise<Blob | null>((res) =>
            canvas.toBlob((b) => res(b), 'image/png')
          );
          if (cancelled || !outBlob) return;
          const url = URL.createObjectURL(outBlob);
          if (cancelled) {
            URL.revokeObjectURL(url);
            return;
          }
          setNextUrl(url);
          return;
        }

        const maxBaseSide = Math.max(1, baseWidthPt, baseHeightPt);
        const renderScale = Math.min(2.2, maxPreviewSide / maxBaseSide);

        if (shouldRenderPreviewPdfPage && cachedBlob && typeof createImageBitmap === 'function') {
          try {
            decodedBitmap = await createImageBitmap(cachedBlob);
            if (cancelled) return;
            canvas.width = Math.max(1, decodedBitmap.width);
            canvas.height = Math.max(1, decodedBitmap.height);
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.fillStyle = '#ffffff';
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              ctx.drawImage(decodedBitmap, 0, 0, canvas.width, canvas.height);
              await drawPreviewAnnotations(ctx, canvas.width, canvas.height, {
                canvasWidth: canvas.width,
                canvasHeight: canvas.height,
                baseWidthPt,
                baseHeightPt,
              });
            }
          } catch {
            decodedBitmap = null;
          }
        }

        if (!decodedBitmap) {
          if (shouldRenderPreviewPdfPage) {
            const targetW = Math.max(1, Math.round(baseWidthPt * renderScale));
            const targetH = Math.max(1, Math.round(baseHeightPt * renderScale));
            canvas.width = targetW;
            canvas.height = targetH;
            const ctx = canvas.getContext('2d');
            if (!ctx) return;
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);

            const renderedViaPdfium = Boolean(
              await renderPrintPageViaPdfiumToCanvas({
                docKey: tabId,
                docRevision,
                pageNumber: activePreviewPage,
                fullWidthPx: targetW,
                fullHeightPx: targetH,
                targetCanvas: canvas,
                targetCtx: ctx,
                canvasW: canvas.width,
                canvasH: canvas.height,
                tier: 'fg',
                isCancelled: () => cancelled,
              })
            );
            if (cancelled) return;

            if (!renderedViaPdfium) {
              if (!page) {
                const doc = pdfDoc ?? (await ensurePdfJsDoc(tabId, 'print-studio-preview-render'));
                if (cancelled || !doc) return;
                page = await doc.getPage(activePreviewPage);
                if (cancelled) return;
              }
              const vp = page.getViewport({ scale: renderScale });
              canvas.width = Math.max(1, Math.round(vp.width));
              canvas.height = Math.max(1, Math.round(vp.height));
              ctx.fillStyle = '#ffffff';
              ctx.fillRect(0, 0, canvas.width, canvas.height);

              const renderTask = page.render({
                canvas,
                canvasContext: ctx,
                viewport: vp,
                intent: 'print',
              });
              try {
                await renderTask.promise;
              } catch (err: unknown) {
                if (
                  cancelled ||
                  (err instanceof Error && err.name === 'RenderingCancelledException')
                ) {
                  return;
                }
                throw err;
              }
              if (cancelled) return;
            }

            await drawPreviewAnnotations(ctx, canvas.width, canvas.height, {
              canvasWidth: canvas.width,
              canvasHeight: canvas.height,
              baseWidthPt,
              baseHeightPt,
            });
          } else {
            canvas.width = Math.max(1, Math.round(baseWidthPt * renderScale));
            canvas.height = Math.max(1, Math.round(baseHeightPt * renderScale));
            const ctx = canvas.getContext('2d');
            if (!ctx) return;
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            await drawPreviewAnnotations(ctx, canvas.width, canvas.height, {
              canvasWidth: canvas.width,
              canvasHeight: canvas.height,
              baseWidthPt,
              baseHeightPt,
            });
          }
        }

        if (cancelled) return;

        const outBlob = await new Promise<Blob | null>((res) =>
          canvas.toBlob((b) => res(b), 'image/png')
        );
        if (cancelled || !outBlob) return;

        const url = URL.createObjectURL(outBlob);
        if (cancelled) {
          URL.revokeObjectURL(url);
          return;
        }
        setNextUrl(url);
      } catch (err) {
        if (!cancelled) {
          console.error('Print preview render failed:', err);
        }
      } finally {
        if (decodedBitmap) {
          try {
            decodedBitmap.close();
          } catch {
            // ignore
          }
        }
        canvas.width = 0;
        canvas.height = 0;
        if (page) {
          const win = virtualWindowRef.current;
          if (activePreviewPage < win.start || activePreviewPage > win.end) {
            try {
              page.cleanup();
            } catch {
              // ignore
            }
          }
        }
        if (!cancelled) {
          setPreviewLoading(false);
        }
      }
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [
    open,
    pdfDoc,
    tabId,
    docRevision,
    activePreviewPage,
    numPages,
    settings.printWhat,
    previewOverprint,
    activePageAnnotations,
    cachedPageDim?.width,
    cachedPageDim?.height,
    measureSettings,
    distanceScale,
    enlargedOpen,
    effectiveCropNorm?.x,
    effectiveCropNorm?.y,
    effectiveCropNorm?.width,
    effectiveCropNorm?.height,
  ]);

  // Escape in enlarged overlay closes ONLY the enlarged overlay
  useEffect(() => {
    if (!enlargedOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setEnlargedOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [enlargedOpen]);

  // Press Enter to print when idle and not inside a button/select/link or inline form/overlay
  useEffect(() => {
    if (
      !open ||
      isPreparing ||
      enlargedOpen ||
      regionPickerOpen ||
      savingPresetOpen ||
      customPaperOpen
    ) {
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.key !== 'Enter' ||
        e.defaultPrevented ||
        e.shiftKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey
      ) {
        return;
      }
      if (resolvedPages.length === 0) return;
      const activeEl = document.activeElement as HTMLElement | null;
      const tag = activeEl?.tagName;
      if (tag === 'BUTTON' || tag === 'A' || tag === 'SELECT') return;
      e.preventDefault();
      e.stopPropagation();
      const effectiveSettings =
        selectedDesktopPrinter && !settings.printerName
          ? { ...settings, printerName: selectedDesktopPrinter.name }
          : settings;
      snapshotModalScrollPositions();
      onPrint({
        pages: rawRangePages,
        settings: effectiveSettings,
        customPaperSizes: allPaperSizesForCalc,
        marginsIn: resolvedMarginsIn,
        marginSource: printMarginSettings.source,
      });
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    open,
    isPreparing,
    enlargedOpen,
    regionPickerOpen,
    savingPresetOpen,
    customPaperOpen,
    resolvedPages.length,
    rawRangePages,
    settings,
    selectedDesktopPrinter,
    allPaperSizesForCalc,
    resolvedMarginsIn,
    printMarginSettings.source,
    snapshotModalScrollPositions,
    onPrint,
  ]);

  // Scale helper actions (exact to 3 decimal places using editable printerMarginIn)
  const computeFitScalePct = useCallback(
    (clampTo100: boolean, targetWIn = docWIn, targetHIn = docHIn): number => {
      const { paperWIn: pW, paperHIn: pH } = resolveSheetDimensionsForPageIn(
        targetWIn,
        targetHIn,
        settings,
        allPaperSizesForCalc,
        largestRangePageSizeIn
      );
      return computeSinglePageFitScalePct(
        targetWIn,
        targetHIn,
        pW,
        pH,
        resolvedMarginsIn,
        clampTo100
      );
    },
    [docWIn, docHIn, settings, allPaperSizesForCalc, largestRangePageSizeIn, resolvedMarginsIn]
  );

  const handleReduceToFit = () => {
    setScaleFromPrintRegion(false);
    updateSettings({ scaleMode: 'reduce-to-fit', fitToContent: false });
  };

  const handleExpandToFill = () => {
    setScaleFromPrintRegion(false);
    updateSettings({ scaleMode: 'expand-to-fill', fitToContent: false });
  };

  const handleFitToContent = async () => {
    if (detectingInk || settings.scope === 'region') return;
    setScaleFromPrintRegion(false);
    setDetectingInk(true);
    try {
      const { box } = await sampleInkBoundingBoxForPage(activePreviewPage, settings.printWhat);
      const chosenBox: NormRect = box ?? { x: 0, y: 0, width: 1, height: 1 };
      setDetectedInkBox({
        page: activePreviewPage,
        printWhat: settings.printWhat,
        box: chosenBox,
      });
      updateSettings({
        scaleMode: 'fit',
        fitToContent: true,
        autoCenter: true,
        pagePlacement: 'center',
      });
    } finally {
      setDetectingInk(false);
    }
  };

  // Switch paper size cleanly (clears "(from print region)" badge and disables per-page paper source when picking a fixed physical size)
  const handleSelectPaperSize = (paperId: string) => {
    if (settings.scope === 'region' && paperId === 'match-pdf') return;
    setScaleFromPrintRegion(false);
    updateSettings({
      paperSizeId: paperId,
      ...(paperId !== 'match-pdf' ? { choosePaperSourceByPdfSize: false } : {}),
    });
  };

  // Update margin in real time from Print Region inline chip (synced with unified 4-margin state)
  const handleChangePrinterMarginIn = (nextMargin: number) => {
    const clamped = getSafePrinterMarginIn(nextMargin);
    updateSettings({ printerMarginIn: clamped });
    onChangePrintMarginSettings?.({
      ...printMarginSettings,
      source: 'custom',
      customMarginsIn: {
        top: clamped,
        right: clamped,
        bottom: clamped,
        left: clamped,
      },
      linkTopBottom: true,
      linkLeftRight: true,
      linkAll: true,
      customLinked: true,
    });
  };

  // Switch active native desktop printer (margin, tray & duplex sync automatically via lastSyncedPrinterRef effect)
  const handleSelectDesktopPrinter = (printerName: string) => {
    updateSettings({ printerName });
  };

  // Switch scope away from region without wiping printRegion in memory
  const handleSelectNonRegionScope = (
    nextScope: 'current' | 'all' | 'queue' | 'custom',
    extraPatch?: Partial<PrintSettings>
  ) => {
    if (settings.scope === 'region') {
      setScaleFromPrintRegion(false);
    }
    updateSettings({ scope: nextScope, ...extraPatch });
  };

  // Switch into Print Region scope: ONLY switch 'match-pdf' -> 'letter'; preserve any physical paper size already chosen & preserve existing printRegion
  const handleSelectRegionScope = (openPickerIfEmpty: boolean) => {
    const nextPaperId = settings.paperSizeId === 'match-pdf' ? 'letter' : settings.paperSizeId;
    updateSettings({
      scope: 'region',
      paperSizeId: nextPaperId,
      fitToContent: false,
    });
    if (openPickerIfEmpty && !settings.printRegion) {
      setRegionPickerOpen(true);
    }
  };

  const handleOpenRegionPicker = () => {
    const nextPaperId = settings.paperSizeId === 'match-pdf' ? 'letter' : settings.paperSizeId;
    if (settings.scope !== 'region' || settings.paperSizeId === 'match-pdf') {
      updateSettings({
        scope: 'region',
        paperSizeId: nextPaperId,
        fitToContent: false,
      });
    }
    setRegionPickerOpen(true);
  };

  const handleCommitRegion = (
    region: PrintRegionNorm,
    fitInfo: ReturnType<typeof evaluateRegionFitOnPaper>
  ) => {
    setRegionPickerOpen(false);
    if (fitInfo.fitsAt100) {
      setScaleFromPrintRegion(false);
      setScaleDraft('100');
      updateSettings({
        scope: 'region',
        printRegion: region,
        fitToContent: false,
        scaleMode: 'original',
        customScalePct: 100,
      });
    } else {
      const pct = Number(fitInfo.fitScalePct.toFixed(3));
      setScaleFromPrintRegion(true);
      setScaleDraft(formatScaleNumber(pct));
      updateSettings({
        scope: 'region',
        printRegion: region,
        fitToContent: false,
        scaleMode: 'custom',
        customScalePct: pct,
      });
    }
  };

  // Presets & Defaults handlers
  const handleSelectPreset = (presetId: string) => {
    setSelectedPresetId(presetId);
    setScaleFromPrintRegion(false);
    if (presetId === '__default__') {
      const defaults = loadPrintDefaults(modeKey);
      const fallbackPrinterName = !defaults.printerName?.trim()
        ? loadLastUsedPrintSettings(modeKey)?.printerName?.trim() || undefined
        : undefined;
      onChangeSettings({
        ...defaults,
        ...(fallbackPrinterName ? { printerName: fallbackPrinterName } : {}),
        printRegion: settings.printRegion ?? defaults.printRegion ?? null,
        selectedQueueId:
          defaults.selectedQueueId ||
          (activePageQueueId && queuesWithPages.some((q) => q.id === activePageQueueId)
            ? activePageQueueId
            : queuesWithPages[0]?.id ?? ''),
      });
      return;
    }
    if (presetId === '__last_used__') {
      const lastUsed = loadLastUsedPrintSettings(modeKey);
      if (!lastUsed) {
        setSelectedPresetId('__default__');
        return;
      }
      setLastUsedSettings(lastUsed);
      onChangeSettings({
        ...lastUsed,
        printRegion: lastUsed.printRegion ?? settings.printRegion ?? null,
        selectedQueueId:
          lastUsed.selectedQueueId && queuesWithPages.some((q) => q.id === lastUsed.selectedQueueId)
            ? lastUsed.selectedQueueId
            : activePageQueueId && queuesWithPages.some((q) => q.id === activePageQueueId)
            ? activePageQueueId
            : queuesWithPages[0]?.id ?? '',
      });
      return;
    }
    const found = namedPresets.find((p) => p.id === presetId);
    if (found) {
      onChangeSettings({
        ...found.settings,
        printRegion: found.settings.printRegion ?? settings.printRegion ?? null,
      });
    }
  };

  const sanitizeSettingsForPersistence = (sourceSettings: PrintSettings): PrintSettings => ({
    ...sourceSettings,
    ...(printMarginSettings.source === 'printer'
      ? { printerMarginIn: DEFAULT_PRINTABLE_MARGIN_IN }
      : {}),
  });

  const handleConfirmSavePreset = () => {
    const trimmed = presetNameDraft.trim();
    if (!trimmed) return;
    const newPreset: NamedPrintPreset = {
      id: `preset-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: trimmed,
      settings: sanitizeSettingsForPersistence(settings),
    };
    const next = [...namedPresets, newPreset];
    setNamedPresets(next);
    saveNamedPrintPresets(next);
    setSelectedPresetId(newPreset.id);
    setPresetNameDraft('');
    setSavingPresetOpen(false);
  };

  const handleDeleteSelectedPreset = () => {
    if (selectedPresetId === '__default__' || selectedPresetId === '__last_used__') return;
    const next = namedPresets.filter((p) => p.id !== selectedPresetId);
    setNamedPresets(next);
    saveNamedPrintPresets(next);
    setSelectedPresetId('__default__');
  };

  const handleSetAsDefault = () => {
    const effectiveSettings =
      selectedDesktopPrinter && !settings.printerName
        ? { ...settings, printerName: selectedDesktopPrinter.name }
        : settings;
    savePrintDefaults(modeKey, sanitizeSettingsForPersistence(effectiveSettings));
    setDefaultBaselineVersion((v) => v + 1);
    setDefaultSavedToast(true);
    window.setTimeout(() => setDefaultSavedToast(false), 1800);
  };

  const handleOpenSavePresetFromFooter = () => {
    setLeftPaneView('settings');
    setPresetsOpen(true);
    setSavingPresetOpen(true);
    setPresetNameDraft('');
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        presetsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    });
  };

  // Custom Paper Size handlers (shared between main Print Studio modal and PrintRegionPickerOverlay)
  const addCustomPaperEntry = (labelInput: string, widthIn: number, heightIn: number) => {
    const roundedW = Math.round(widthIn * 1000) / 1000;
    const roundedH = Math.round(heightIn * 1000) / 1000;
    const label = labelInput.trim() || `${roundedW} × ${roundedH}"`;
    const entry: PrintCustomPaperSize = {
      id: `paper-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      label,
      widthIn: roundedW,
      heightIn: roundedH,
    };
    const next = [...customPaperSizes, entry];
    setCustomPaperSizes(next);
    saveCustomPrintPaperSizes(next);
    setScaleFromPrintRegion(false);
    updateSettings({
      paperSizeId: entry.id,
      choosePaperSourceByPdfSize: false,
    });
  };

  const handleAddCustomPaper = () => {
    const w = parseFloat(customPaperW);
    const h = parseFloat(customPaperH);
    if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(h) || h <= 0) {
      setCustomPaperError('Enter valid positive width and height in inches.');
      return;
    }
    if (w > 200 || h > 200) {
      setCustomPaperError('Dimensions must be 200" or less.');
      return;
    }
    addCustomPaperEntry(customPaperLabel, w, h);
    setCustomPaperLabel('');
    setCustomPaperW('');
    setCustomPaperH('');
    setCustomPaperError(null);
    setCustomPaperOpen(false);
  };

  const handleDeleteCustomPaper = (paperId: string) => {
    const next = customPaperSizes.filter((p) => p.id !== paperId);
    setCustomPaperSizes(next);
    saveCustomPrintPaperSizes(next);
    if (settings.paperSizeId === paperId) {
      setScaleFromPrintRegion(false);
      updateSettings({
        paperSizeId: settings.scope === 'region' ? 'letter' : isBlueprintMode ? 'match-pdf' : 'letter',
      });
    }
  };

  const handleShowPageQueueSpotlight = useCallback(() => {
    const queueBtn = document.querySelector<HTMLElement>(
      '[data-search-target="ribbon-page-queue"]'
    );
    const panelEl = modalPanelRef.current;
    if (queueBtn && panelEl) {
      const targetRect = queueBtn.getBoundingClientRect();
      const panelRect = panelEl.getBoundingClientRect();
      const overlapsSpotlight =
        panelRect.left < targetRect.right + 16 &&
        panelRect.right > targetRect.left - 16 &&
        panelRect.top < targetRect.bottom + 40 &&
        panelRect.bottom > targetRect.top - 16;
      if (overlapsSpotlight) {
        onClose();
      }
    }
    spotlightUiTarget('ribbon-page-queue', {
      label: 'Page Queue',
      durationMs: 2800,
    });
  }, [onClose]);

  if (!open) return null;

  const progressCurrent = progress?.current ?? 0;
  const progressTotal = progress?.total ?? Math.max(1, resolvedPages.length);
  const progressPct =
    progressTotal > 0 ? Math.min(100, Math.round((progressCurrent / progressTotal) * 100)) : 0;

  const regionTargetPage = Math.min(
    Math.max(1, settings.printRegion?.pageNumber ?? currentPage),
    Math.max(1, numPages)
  );
  const regionTargetDim = pageDimensions[regionTargetPage];
  const regionPageWIn =
    regionTargetDim && regionTargetDim.width > 0 ? regionTargetDim.width / 72 : fullDocWIn;
  const regionPageHIn =
    regionTargetDim && regionTargetDim.height > 0 ? regionTargetDim.height / 72 : fullDocHIn;
  const regionPageAnnotations = annotations.filter((a) => a.pageNumber === regionTargetPage);

  const isTiledOutput = Boolean(settings.tileLargePages && totalOutputSheets > resolvedPages.length);
  const pagesBadgeText = isTiledOutput
    ? activeTileGrid && resolvedPages.length === 1
      ? `${totalOutputSheets} sheets (${activeTileGrid.cols}×${activeTileGrid.rows} tiles)`
      : `${totalOutputSheets} sheets (${resolvedPages.length} ${
          resolvedPages.length === 1 ? 'page' : 'pages'
        } tiled)`
    : `${resolvedPages.length} ${resolvedPages.length === 1 ? 'page' : 'pages'}`;

  const docSizePrefix = activeRegion ? 'Region' : activeInkBox ? 'Content' : 'Doc';

  return (
    <>
      <svg
        aria-hidden="true"
        width="0"
        height="0"
        style={{
          position: 'absolute',
          width: 0,
          height: 0,
          overflow: 'hidden',
          pointerEvents: 'none',
        }}
      >
        <defs>
          <filter id="hezpdf-bw-preview-filter" colorInterpolationFilters="sRGB">
            <feColorMatrix type="saturate" values="0" />
            <feComponentTransfer>
              <feFuncR type="linear" slope={16} intercept={-13.806} />
              <feFuncG type="linear" slope={16} intercept={-13.806} />
              <feFuncB type="linear" slope={16} intercept={-13.806} />
            </feComponentTransfer>
          </filter>
        </defs>
      </svg>
      <OverlayPortal id="print-studio-modal" open={open}>
        {({ zIndex, bringToFront }) => (
          <div
            ref={modalPanelRef}
            role="dialog"
            aria-modal="false"
            aria-labelledby="hez-print-studio-title"
            data-overlay-floating="true"
            onPointerDownCapture={bringToFront}
            style={{
              ...panelPositionStyle,
              zIndex,
            }}
            className="fixed pointer-events-auto bg-white rounded-xl border border-slate-200/90 shadow-2xl ring-1 ring-slate-900/15 flex flex-col overflow-hidden"
          >
            {/* Modal Top Bar */}
            <div
              onPointerDown={handleHeaderPointerDown}
              className="shrink-0 flex items-center justify-between gap-3 px-4 py-2.5 border-b border-slate-200 bg-slate-50 cursor-grab active:cursor-grabbing select-none"
            >
                <div className="flex items-center gap-2 min-w-0">
                  <Printer className="w-4 h-4 text-blue-600 shrink-0" />
                  <h2
                    id="hez-print-studio-title"
                    className="text-sm font-semibold text-slate-900 whitespace-nowrap"
                  >
                    Print Studio
                  </h2>
                  <span aria-hidden="true" className="text-slate-300">
                    ·
                  </span>
                  <span className="text-xs text-slate-500 truncate">
                    {isBlueprintMode ? 'Blueprint Mode' : 'Standard Mode'}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={isPreparing && isCancelling}
                  onClick={() => {
                    if (isPreparing) {
                      snapshotModalScrollPositions();
                      onCancelPrepare();
                    } else {
                      onClose();
                    }
                  }}
                  aria-label="Close Print Studio"
                  className="p-1 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-200/70 transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Main Responsive Split (2-column >= 780px, single continuous scrollable column < 780px) */}
              <div
                ref={narrowScrollContainerRef}
                onScroll={(e) => {
                  if (suppressScrollSaveRef.current) return;
                  if (isNarrowLayout) {
                    savedScrollTopRef.current.narrow = e.currentTarget.scrollTop;
                  }
                }}
                className={
                  isNarrowLayout
                    ? 'flex-1 min-h-0 overflow-y-auto flex flex-col bg-white'
                    : 'flex-1 min-h-0 flex flex-row overflow-hidden'
                }
              >
                {/* LEFT PANE: Guided 1-Column Settings Stack OR Print History (~380px in 2-col mode) */}
                <div
                  ref={leftSettingsScrollRef}
                  onScroll={(e) => {
                    if (suppressScrollSaveRef.current) return;
                    if (!isNarrowLayout) {
                      savedScrollTopRef.current.leftPane = e.currentTarget.scrollTop;
                    }
                  }}
                  className={`${
                    isNarrowLayout
                      ? 'w-full shrink-0 border-b border-slate-200 px-4 py-3.5 space-y-4 bg-white'
                      : 'w-[380px] shrink-0 border-r border-slate-200 overflow-y-auto px-4 py-3.5 space-y-4 bg-white'
                  } ${isPreparing ? 'opacity-60 pointer-events-none select-none' : ''}`}
                >
                  {leftPaneView === 'history' ? (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-200">
                        <button
                          type="button"
                          onClick={() => setLeftPaneView('settings')}
                          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 hover:text-blue-700 transition-colors cursor-pointer"
                        >
                          <ArrowLeft className="w-3.5 h-3.5" />
                          <span>Back to Print Settings</span>
                        </button>
                        {printHistory.length > 0 && onClearPrintHistory && (
                          <button
                            type="button"
                            onClick={onClearPrintHistory}
                            className="text-[11px] font-medium text-slate-500 hover:text-red-600 transition-colors cursor-pointer"
                          >
                            Clear All
                          </button>
                        )}
                      </div>

                      {printHistory.length === 0 ? (
                        <div className="py-10 text-center text-xs text-slate-500">
                          No print jobs recorded for this PDF yet.
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {printHistory.map((entry) => {
                            const tags: string[] = [];
                            if (entry.settings.blackAndWhite) tags.push('B&W');
                            else if (entry.settings.grayscale) tags.push('Grayscale');
                            if (entry.settings.fitToContent) tags.push('Fit to Content');
                            if (entry.settings.scope === 'region') tags.push('Region');
                            if (entry.settings.tileLargePages) tags.push('Tiled');
                            const whatTag = formatPrintWhatShortTag(entry.settings.printWhat);
                            if (whatTag) tags.push(whatTag);

                            const sheetSummary =
                              entry.sheetNumbers && entry.sheetNumbers.length > 0
                                ? entry.sheetNumbers.join(', ')
                                : null;

                            const handleLoadHistoryEntry = () => {
                              const cloned: PrintSettings = {
                                ...entry.settings,
                                printRegion: entry.settings.printRegion
                                  ? { ...entry.settings.printRegion }
                                  : entry.settings.printRegion,
                              };
                              if (cloned.scope === 'queue') {
                                const matchedQ = queuesWithPages.find(
                                  (q) => q.id === cloned.selectedQueueId
                                );
                                if (!matchedQ) {
                                  cloned.scope = 'custom';
                                  cloned.customRange = entry.pageRangeLabel;
                                } else {
                                  const matchedQRange = formatPageRange(
                                    normalizeQueuePages(matchedQ.pages, numPages > 0 ? numPages : undefined)
                                  );
                                  if (entry.pageRangeLabel && entry.pageRangeLabel !== matchedQRange) {
                                    pendingLoadedQueueDraftRef.current = entry.pageRangeLabel;
                                    setQueueRangeDraft(entry.pageRangeLabel);
                                  }
                                }
                              }
                              setScaleFromPrintRegion(false);
                              setScaleDraft(formatScaleNumber(cloned.customScalePct));
                              onChangeSettings(cloned);
                              setLeftPaneView('settings');
                            };

                            return (
                              <div
                                key={entry.id}
                                className="rounded-lg border border-slate-200 bg-slate-50/60 hover:border-slate-300 p-2.5 space-y-1.5 transition-colors"
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <div className="text-[11px] font-semibold text-slate-800 truncate">
                                      {formatPrintHistoryTimestamp(entry.printedAt)}
                                    </div>
                                    <div
                                      title={entry.sourceLabel}
                                      className="text-[11px] text-slate-600 truncate"
                                    >
                                      {entry.sourceLabel}
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-1 shrink-0">
                                    <button
                                      type="button"
                                      onClick={handleLoadHistoryEntry}
                                      className="px-2 py-0.5 text-[11px] font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded transition-colors cursor-pointer"
                                    >
                                      Load
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => onDeletePrintHistoryEntry(entry.id)}
                                      title="Delete print history entry"
                                      aria-label="Delete print history entry"
                                      className="p-1 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded transition-colors cursor-pointer"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                </div>

                                <div className="text-[11px] font-mono tabular-nums text-slate-800 break-words">
                                  {entry.pages.length}{' '}
                                  {entry.pages.length === 1 ? 'page' : 'pages'} ({entry.pageRangeLabel})
                                </div>

                                {sheetSummary && (
                                  <div
                                    title={sheetSummary}
                                    className="text-[10px] font-mono text-sky-800 truncate"
                                  >
                                    Sheets: {sheetSummary}
                                  </div>
                                )}

                                <div className="flex flex-wrap items-center gap-1 text-[10px] text-slate-600">
                                  <span className="font-medium text-slate-700">
                                    {entry.paperLabel}
                                  </span>
                                  <span aria-hidden="true" className="text-slate-300">
                                    ·
                                  </span>
                                  <span className="font-mono tabular-nums">
                                    {formatScaleNumber(entry.effectiveScalePct)}%
                                  </span>
                                  {tags.map((tag) => (
                                    <React.Fragment key={tag}>
                                      <span aria-hidden="true" className="text-slate-300">
                                        ·
                                      </span>
                                      <span className="text-slate-700 font-medium">{tag}</span>
                                    </React.Fragment>
                                  ))}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  ) : (
                    <>
                  {/* 0. Native Desktop Printer Section (rendered immediately on desktop to avoid layout shift) */}
                  {(hasDesktopNativePrint || desktopPrinters.length > 0) && (
                    <section className="space-y-2 pb-3.5 border-b border-slate-100">
                      <div className="text-xs font-semibold text-slate-800">Printer</div>
                      {/* Row 1: Printer selector + Properties... */}
                      <div className="flex items-center gap-1.5">
                        <select
                          value={
                            desktopPrinters.length > 0
                              ? selectedDesktopPrinter?.name ?? ''
                              : '__placeholder__'
                          }
                          disabled={isPreparing || desktopPrinters.length === 0}
                          onChange={(e) => handleSelectDesktopPrinter(e.target.value)}
                          aria-label="Printer"
                          className="flex-1 min-w-0 px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-md text-slate-800 focus:outline-none focus:border-blue-500 disabled:bg-slate-50 disabled:text-slate-500"
                        >
                          {desktopPrinters.length > 0 ? (
                            desktopPrinters.map((printer) => (
                              <option key={printer.name} value={printer.name}>
                                {printer.isDefault ? `${printer.name} (Default)` : printer.name}
                              </option>
                            ))
                          ) : (
                            <option value="__placeholder__">
                              {loadingDesktopPrinters
                                ? settings.printerName
                                  ? `${settings.printerName} (Loading...)`
                                  : 'Loading printers...'
                                : 'No printers found'}
                            </option>
                          )}
                        </select>
                        <button
                          type="button"
                          disabled={
                            isPreparing ||
                            !desktopBridge?.openPrinterProperties ||
                            !selectedDesktopPrinter
                          }
                          onClick={() => {
                            if (selectedDesktopPrinter && desktopBridge?.openPrinterProperties) {
                              void desktopBridge.openPrinterProperties(selectedDesktopPrinter.name);
                            }
                          }}
                          className="px-2.5 py-1.5 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200/80 border border-slate-200 rounded-md transition-colors whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0"
                        >
                          Properties...
                        </button>
                      </div>

                      {/* Row 2: Copies input + Duplex selector */}
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-slate-700">
                        <div data-search-target="print-copies" className="inline-flex items-center gap-1.5">
                          <label
                            htmlFor="hez-studio-copies"
                            className="text-[11px] font-medium text-slate-600"
                          >
                            Copies
                          </label>
                          <input
                            id="hez-studio-copies"
                            type="number"
                            min={1}
                            max={999}
                            step={1}
                            disabled={isPreparing}
                            value={copiesDraft}
                            onFocus={() => {
                              copiesInputFocusedRef.current = true;
                            }}
                            onChange={(e) => {
                              const raw = e.target.value;
                              setCopiesDraft(raw);
                              const parsed = parseInt(raw, 10);
                              if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 999) {
                                updateSettings({ copies: parsed });
                              }
                            }}
                            onBlur={() => {
                              copiesInputFocusedRef.current = false;
                              const parsed = parseInt(copiesDraft, 10);
                              const clamped = Number.isFinite(parsed)
                                ? Math.max(1, Math.min(999, parsed))
                                : Math.max(1, Math.min(999, Math.round(settings.copies ?? 1)));
                              setCopiesDraft(String(clamped));
                              updateSettings({ copies: clamped });
                            }}
                            className="w-14 px-1.5 py-1 text-right text-xs font-mono tabular-nums bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-500 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                          />
                        </div>

                        <div data-search-target="print-duplex" className="inline-flex items-center gap-1.5 flex-1 min-w-0">
                          <label
                            htmlFor="hez-studio-duplex"
                            className="text-[11px] font-medium text-slate-600 shrink-0"
                          >
                            Duplex
                          </label>
                          <select
                            id="hez-studio-duplex"
                            disabled={
                              isPreparing || selectedDesktopPrinter?.supportsDuplex === false
                            }
                            value={
                              selectedDesktopPrinter?.supportsDuplex === false
                                ? 'none'
                                : settings.duplex ?? 'none'
                            }
                            onChange={(e) =>
                              updateSettings({
                                duplex: e.target.value as 'none' | 'long-edge' | 'short-edge',
                              })
                            }
                            className="flex-1 min-w-0 px-2 py-1 text-[11px] bg-white border border-slate-300 rounded-md text-slate-800 focus:outline-none focus:border-blue-500 disabled:bg-slate-50 disabled:text-slate-400"
                          >
                            <option value="none">Off</option>
                            <option value="long-edge">Long Edge</option>
                            <option value="short-edge">Short Edge</option>
                          </select>
                        </div>
                      </div>
                    </section>
                  )}

                  {/* 1. Presets (Collapsed by default, matching Advanced accordion style) */}
                  <section
                    ref={presetsSectionRef}
                    data-search-target="print-presets"
                    className="space-y-2 pb-3 border-b border-slate-100"
                  >
                    <button
                      type="button"
                      onClick={() => setPresetsOpen((v) => !v)}
                      aria-expanded={presetsOpen}
                      className="w-full flex items-center justify-between py-1 text-xs font-semibold text-slate-700 hover:text-slate-900 cursor-pointer"
                    >
                      <span>Presets</span>
                      {presetsOpen ? (
                        <ChevronDown className="w-4 h-4 text-slate-400" />
                      ) : (
                        <ChevronRight className="w-4 h-4 text-slate-400" />
                      )}
                    </button>

                    {presetsOpen && (
                      <div className="space-y-2 pt-1">
                        <div className="flex items-center gap-1.5">
                          <select
                            value={selectedPresetId}
                            disabled={isPreparing}
                            onChange={(e) => handleSelectPreset(e.target.value)}
                            aria-label="Print preset"
                            className="flex-1 min-w-0 px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-md text-slate-800 focus:outline-none focus:border-blue-500"
                          >
                            <option value="__default__">
                              Default ({isBlueprintMode ? 'Blueprint' : 'Standard'})
                            </option>
                            <option value="__last_used__" disabled={!lastUsedSettings}>
                              {lastUsedSettings
                                ? 'Last Used Settings'
                                : 'Last Used Settings (none yet)'}
                            </option>
                            {namedPresets.map((preset) => (
                              <option key={preset.id} value={preset.id}>
                                {preset.name}
                              </option>
                            ))}
                          </select>
                          {selectedPresetId !== '__default__' &&
                            selectedPresetId !== '__last_used__' && (
                              <button
                                type="button"
                                onClick={handleDeleteSelectedPreset}
                                title="Delete selected preset"
                                aria-label="Delete selected preset"
                                className="p-1.5 rounded-md border border-slate-200 text-slate-500 hover:text-red-600 hover:border-red-200 hover:bg-red-50 transition-colors cursor-pointer shrink-0"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setSavingPresetOpen((v) => !v);
                              setPresetNameDraft('');
                            }}
                            className="flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200/80 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                          >
                            <BookmarkPlus className="w-3.5 h-3.5 text-slate-600" />
                            <span>Save Preset</span>
                          </button>

                          <button
                            type="button"
                            onClick={handleSetAsDefault}
                            className="flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200/80 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                          >
                            {defaultSavedToast ? (
                              <>
                                <Check className="w-3.5 h-3.5 text-emerald-600" />
                                <span className="text-emerald-700 font-semibold">Saved!</span>
                              </>
                            ) : (
                              <span>Set as Default</span>
                            )}
                          </button>
                        </div>

                        {savingPresetOpen && (
                          <div className="flex items-center gap-1.5 pt-1">
                            <input
                              type="text"
                              value={presetNameDraft}
                              autoFocus
                              onChange={(e) => setPresetNameDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  handleConfirmSavePreset();
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setSavingPresetOpen(false);
                                }
                              }}
                              placeholder="Preset name (e.g. Half-Size Plan)"
                              className="flex-1 min-w-0 px-2.5 py-1 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-500"
                            />
                            <button
                              type="button"
                              disabled={!presetNameDraft.trim()}
                              onClick={handleConfirmSavePreset}
                              className="px-2.5 py-1 text-[11px] font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md disabled:opacity-40 whitespace-nowrap cursor-pointer"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setSavingPresetOpen(false)}
                              className="px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-100 rounded-md cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </section>

                  {/* 2. Print Range (positioned ABOVE Paper Size) */}
                  <section className="space-y-2 pb-3.5 border-b border-slate-100">
                    <div className="text-xs font-semibold text-slate-800">Print Range</div>
                    <div className="space-y-1.5 text-xs text-slate-800">
                      <label className="flex items-center justify-between gap-2 py-1 px-2 rounded-md hover:bg-slate-50 cursor-pointer">
                        <span className="flex items-center gap-2">
                          <input
                            type="radio"
                            name="hez-studio-scope"
                            checked={settings.scope === 'current'}
                            onChange={() => handleSelectNonRegionScope('current')}
                            className="accent-blue-600"
                          />
                          <span>Current page</span>
                        </span>
                        <span className="text-[11px] font-mono tabular-nums text-slate-500">
                          Page {currentPage}
                        </span>
                      </label>

                      <label className="flex items-center justify-between gap-2 py-1 px-2 rounded-md hover:bg-slate-50 cursor-pointer">
                        <span className="flex items-center gap-2">
                          <input
                            type="radio"
                            name="hez-studio-scope"
                            checked={settings.scope === 'all'}
                            onChange={() => handleSelectNonRegionScope('all')}
                            className="accent-blue-600"
                          />
                          <span>All pages</span>
                        </span>
                        <span className="text-[11px] font-mono tabular-nums text-slate-500">
                          1–{numPages}
                        </span>
                      </label>

                      <div
                        className={`px-2 py-1 space-y-1.5 rounded-md ${
                          queuesWithPages.length === 0 ? '' : 'hover:bg-slate-50/70'
                        }`}
                      >
                        <div data-search-target="print-page-queue" className="flex items-center justify-between gap-2">
                          <label
                            className={`flex items-center gap-2 ${
                              queuesWithPages.length === 0
                                ? 'opacity-55 cursor-not-allowed'
                                : 'cursor-pointer'
                            }`}
                          >
                            <input
                              type="radio"
                              name="hez-studio-scope"
                              checked={settings.scope === 'queue'}
                              disabled={queuesWithPages.length === 0}
                              onChange={() => handleSelectNonRegionScope('queue')}
                              className="accent-blue-600"
                            />
                            <span>Page Queue</span>
                          </label>
                          {queuesWithPages.length === 0 ? (
                            <span className="inline-flex items-center gap-1.5 text-[11px]">
                              <span className="text-slate-400">Empty</span>
                              <span aria-hidden="true" className="text-slate-300">
                                ·
                              </span>
                              <button
                                type="button"
                                onClick={handleShowPageQueueSpotlight}
                                title="Highlight the Page Queue button on the toolbar"
                                className="text-blue-600 hover:text-blue-700 hover:underline font-medium transition-colors cursor-pointer"
                              >
                                Show Page Queue
                              </button>
                            </span>
                          ) : queuesWithPages.length === 1 ? (
                            <span className="text-[11px] font-mono tabular-nums text-slate-500 truncate max-w-[170px]">
                              {queuesWithPages[0].name} ({queuesWithPages[0].pages.length})
                            </span>
                          ) : (
                            <select
                              value={selectedQueue?.id ?? ''}
                              onChange={(e) =>
                                handleSelectNonRegionScope('queue', {
                                  selectedQueueId: e.target.value,
                                })
                              }
                              aria-label="Select Page Queue"
                              className="max-w-[175px] px-2 py-0.5 text-[11px] bg-white border border-slate-300 rounded text-slate-800 focus:outline-none focus:border-blue-500"
                            >
                              {queuesWithPages.map((q) => (
                                <option key={q.id} value={q.id}>
                                  {q.name} ({q.pages.length})
                                </option>
                              ))}
                            </select>
                          )}
                        </div>

                        {settings.scope === 'queue' && selectedQueue && (
                          <div className="pl-5 space-y-1.5">
                            <div className="flex items-center gap-1.5">
                              <input
                                type="text"
                                value={queueRangeDraft}
                                onChange={(e) => setQueueRangeDraft(e.target.value)}
                                placeholder="e.g. 1-5, 8, 12"
                                aria-label="Edit queue pages to print"
                                className="flex-1 min-w-0 px-2.5 py-1 text-xs font-mono bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
                              />
                              <span
                                className={`text-[11px] font-mono tabular-nums shrink-0 ${
                                  effectiveQueuePages.length > 0 ? 'text-blue-700' : 'text-amber-700'
                                }`}
                              >
                                {effectiveQueuePages.length}p
                              </span>
                            </div>

                            {isQueueModified && (
                              <div className="bg-blue-50 border border-blue-200 rounded px-2 py-1.5 text-[11px] space-y-1.5">
                                {!savingNewQueueOpen ? (
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="font-medium text-blue-900">
                                      Queue modified:
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const normalizedStr = formatPageRange(parsedQueueDraftPages);
                                        onSetQueuePages(selectedQueue.id, parsedQueueDraftPages);
                                        lastSyncedQueueRangeRef.current = normalizedStr;
                                        setQueueRangeDraft(normalizedStr);
                                      }}
                                      className="px-1.5 py-0.5 rounded bg-blue-600 hover:bg-blue-700 text-white font-semibold transition-colors cursor-pointer max-w-full truncate"
                                    >
                                      Update &ldquo;{selectedQueue.name}&rdquo;
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setNewQueueNameDraft(`${selectedQueue.name} (2)`);
                                        setSavingNewQueueOpen(true);
                                      }}
                                      className="px-1.5 py-0.5 rounded bg-white hover:bg-blue-100/70 text-blue-800 border border-blue-300 font-medium transition-colors cursor-pointer"
                                    >
                                      Save as New...
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setQueueRangeDraft(savedSelectedQueueRange);
                                        setSavingNewQueueOpen(false);
                                      }}
                                      className="px-1.5 py-0.5 rounded text-slate-600 hover:text-slate-900 hover:bg-blue-100/60 font-medium transition-colors cursor-pointer"
                                    >
                                      Reset
                                    </button>
                                  </div>
                                ) : (
                                  <div className="flex items-center gap-1.5">
                                    <input
                                      type="text"
                                      value={newQueueNameDraft}
                                      autoFocus
                                      onChange={(e) => setNewQueueNameDraft(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          e.stopPropagation();
                                          const trimmed = newQueueNameDraft.trim();
                                          if (!trimmed || parsedQueueDraftPages.length === 0) return;
                                          const createdId = onCreateQueueWithPages(
                                            trimmed,
                                            parsedQueueDraftPages
                                          );
                                          setSavingNewQueueOpen(false);
                                          if (createdId) {
                                            updateSettings({ selectedQueueId: createdId });
                                          }
                                        } else if (e.key === 'Escape') {
                                          e.preventDefault();
                                          e.stopPropagation();
                                          setSavingNewQueueOpen(false);
                                        }
                                      }}
                                      placeholder="New queue name"
                                      aria-label="New queue name"
                                      className="flex-1 min-w-0 px-2 py-0.5 text-[11px] bg-white border border-blue-300 rounded text-slate-900 focus:outline-none focus:border-blue-500"
                                    />
                                    <button
                                      type="button"
                                      disabled={!newQueueNameDraft.trim() || parsedQueueDraftPages.length === 0}
                                      onClick={() => {
                                        const trimmed = newQueueNameDraft.trim();
                                        if (!trimmed || parsedQueueDraftPages.length === 0) return;
                                        const createdId = onCreateQueueWithPages(
                                          trimmed,
                                          parsedQueueDraftPages
                                        );
                                        setSavingNewQueueOpen(false);
                                        if (createdId) {
                                          updateSettings({ selectedQueueId: createdId });
                                        }
                                      }}
                                      className="px-2 py-0.5 rounded bg-blue-600 hover:bg-blue-700 text-white font-semibold disabled:opacity-40 cursor-pointer shrink-0"
                                    >
                                      Save
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setSavingNewQueueOpen(false)}
                                      className="px-1.5 py-0.5 rounded text-slate-600 hover:bg-blue-100/60 font-medium cursor-pointer shrink-0"
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="px-2 py-1 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="radio"
                              name="hez-studio-scope"
                              checked={settings.scope === 'custom'}
                              onChange={() => handleSelectNonRegionScope('custom')}
                              className="accent-blue-600"
                            />
                            <span>Custom pages</span>
                          </label>
                          {settings.scope === 'custom' && (
                            <span
                              className={`text-[11px] font-mono tabular-nums ${
                                customRangePages.length > 0 ? 'text-blue-700' : 'text-slate-400'
                              }`}
                            >
                              {customRangePages.length}{' '}
                              {customRangePages.length === 1 ? 'page' : 'pages'} matched
                            </span>
                          )}
                        </div>
                        <input
                          type="text"
                          value={settings.customRange}
                          onFocus={() => {
                            if (settings.scope !== 'custom') handleSelectNonRegionScope('custom');
                          }}
                          onChange={(e) =>
                            handleSelectNonRegionScope('custom', { customRange: e.target.value })
                          }
                          placeholder="e.g. 1-5, 12, 18-20"
                          className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
                        />
                      </div>

                      {/* Print Region (Draw on PDF) */}
                      <div className="px-2 py-1 space-y-1 rounded-md hover:bg-slate-50">
                        <div className="flex items-center justify-between gap-2">
                          <label className="flex items-center gap-2 cursor-pointer min-w-0">
                            <input
                              type="radio"
                              name="hez-studio-scope"
                              checked={settings.scope === 'region'}
                              onChange={() => handleSelectRegionScope(true)}
                              className="accent-blue-600 shrink-0"
                            />
                            <span className="truncate">Print region (draw on PDF)</span>
                          </label>
                          <button
                            type="button"
                            onClick={handleOpenRegionPicker}
                            className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            <Crop className="w-3 h-3" />
                            <span>Draw / Adjust Region...</span>
                          </button>
                        </div>
                        {settings.scope === 'region' && (
                          <div className="pl-5 text-[11px] font-mono tabular-nums text-slate-500">
                            {activeRegion ? (
                              <span>
                                {regionPageScope === 'current'
                                  ? `Page ${activeRegion.pageNumber}`
                                  : `${resolvedPages.length} ${
                                      resolvedPages.length === 1 ? 'page' : 'pages'
                                    }`}{' '}
                                · {(activeRegion.width * regionPageWIn).toFixed(2)}&quot; ×{' '}
                                {(activeRegion.height * regionPageHIn).toFixed(2)}&quot;
                              </span>
                            ) : (
                              <span className="font-sans text-amber-700">
                                Click &ldquo;Draw / Adjust Region...&rdquo; to select an area.
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </section>

                  {/* 3. Paper Size (positioned BELOW Print Range) */}
                  <section data-search-target="print-paper-size" className="space-y-2 pb-3.5 border-b border-slate-100">
                    <div className="text-xs font-semibold text-slate-800">Paper Size</div>
                    <div className="flex flex-wrap gap-1.5">
                      {BUILTIN_PRINT_PAPER_SIZES.map((paper) => {
                        const active = settings.paperSizeId === paper.id;
                        const isMatchPdfDisabled =
                          paper.id === 'match-pdf' && settings.scope === 'region';
                        return (
                          <button
                            key={paper.id}
                            type="button"
                            disabled={isMatchPdfDisabled}
                            title={
                              isMatchPdfDisabled
                                ? 'Disabled while Print Region is active — pick a physical paper size'
                                : paper.label
                            }
                            onClick={() => handleSelectPaperSize(paper.id)}
                            className={`px-2.5 py-1 rounded-md border text-[11px] font-medium transition-colors whitespace-nowrap ${
                              isMatchPdfDisabled
                                ? 'bg-slate-50 border-slate-200 text-slate-400 opacity-50 cursor-not-allowed'
                                : active
                                ? 'bg-blue-50 border-blue-500 text-blue-800 cursor-pointer'
                                : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer'
                            }`}
                          >
                            {paper.shortLabel}
                          </button>
                        );
                      })}

                      {customPaperSizes.map((paper) => {
                        const active = settings.paperSizeId === paper.id;
                        return (
                          <div
                            key={paper.id}
                            className={`inline-flex items-center rounded-md border text-[11px] font-medium transition-colors overflow-hidden ${
                              active
                                ? 'bg-blue-50 border-blue-500 text-blue-800'
                                : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            <button
                              type="button"
                              title={`${paper.label} (${paper.widthIn} × ${paper.heightIn}")`}
                              onClick={() => handleSelectPaperSize(paper.id)}
                              className="pl-2.5 pr-1 py-1 whitespace-nowrap cursor-pointer"
                            >
                              {paper.label}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteCustomPaper(paper.id)}
                              title={`Remove ${paper.label}`}
                              aria-label={`Remove ${paper.label}`}
                              className="px-1.5 py-1 text-slate-400 hover:text-red-600 transition-colors cursor-pointer"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        );
                      })}

                      <button
                        type="button"
                        data-search-target="print-custom-paper"
                        onClick={() => {
                          setCustomPaperOpen((v) => !v);
                          setCustomPaperError(null);
                        }}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                          customPaperOpen
                            ? 'bg-slate-100 border-slate-400 text-slate-900'
                            : 'bg-white border-dashed border-slate-300 text-slate-600 hover:border-slate-400 hover:text-slate-900'
                        }`}
                      >
                        <Plus className="w-3 h-3" />
                        <span>Custom</span>
                      </button>

                      {driverPaperSizes.length > 0 && (
                        <select
                          aria-label="Additional printer driver paper sizes"
                          value={
                            driverPaperSizes.some((p) => p.id === settings.paperSizeId)
                              ? settings.paperSizeId
                              : ''
                          }
                          onChange={(e) => {
                            if (e.target.value) {
                              handleSelectPaperSize(e.target.value);
                            }
                          }}
                          className={`max-w-[155px] px-2 py-1 rounded-md border text-[11px] font-medium transition-colors focus:outline-none focus:border-blue-500 cursor-pointer ${
                            driverPaperSizes.some((p) => p.id === settings.paperSizeId)
                              ? 'bg-blue-50 border-blue-500 text-blue-800'
                              : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300'
                          }`}
                        >
                          <option value="">+ Printer sizes</option>
                          {driverPaperSizes.map((ps) => (
                            <option key={ps.id} value={ps.id}>
                              {ps.label}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    {customPaperOpen && (
                      <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
                        <div className="grid grid-cols-12 gap-1.5">
                          <input
                            type="text"
                            value={customPaperLabel}
                            onChange={(e) => setCustomPaperLabel(e.target.value)}
                            placeholder="Label (e.g. Tabloid)"
                            className="col-span-6 px-2 py-1 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                          />
                          <input
                            type="number"
                            step="any"
                            min="0.5"
                            value={customPaperW}
                            onChange={(e) => {
                              setCustomPaperW(e.target.value);
                              setCustomPaperError(null);
                            }}
                            placeholder="W (in)"
                            className="col-span-3 px-2 py-1 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                          />
                          <input
                            type="number"
                            step="any"
                            min="0.5"
                            value={customPaperH}
                            onChange={(e) => {
                              setCustomPaperH(e.target.value);
                              setCustomPaperError(null);
                            }}
                            placeholder="H (in)"
                            className="col-span-3 px-2 py-1 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                          />
                        </div>
                        {customPaperError && (
                          <div className="text-[11px] text-red-600">{customPaperError}</div>
                        )}
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setCustomPaperOpen(false);
                              setCustomPaperError(null);
                            }}
                            className="px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-200/60 rounded cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={handleAddCustomPaper}
                            className="px-2.5 py-1 text-[11px] font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded cursor-pointer"
                          >
                            Add
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Fixed-paper size mismatch notice */}
                    {rangeEvaluation.paperMismatchNotice && (
                      <div className="flex items-start gap-1.5 px-2.5 py-1.5 rounded-md bg-amber-50 border border-amber-200 text-[11px] text-amber-800 leading-snug">
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                        <span>{rangeEvaluation.paperMismatchNotice}</span>
                      </div>
                    )}

                    {/* Match PDF sheet-sizing radio group (visible ONLY when Match PDF is selected AND range has mixed page sizes) */}
                    {settings.paperSizeId === 'match-pdf' &&
                      settings.scope !== 'region' &&
                      rangeEvaluation.hasMixedSizesForMatchPdf && (
                      <div className="pt-1 space-y-1.5">
                        <label className="flex items-start gap-2 px-2 py-1.5 rounded-md hover:bg-slate-50 cursor-pointer text-xs text-slate-800">
                          <input
                            type="radio"
                            name="hez-studio-match-pdf-mode"
                            checked={Boolean(settings.choosePaperSourceByPdfSize)}
                            onChange={() =>
                              updateSettings({ choosePaperSourceByPdfSize: true })
                            }
                            className="accent-blue-600 mt-0.5 shrink-0"
                          />
                          <span className="min-w-0 leading-snug">
                            <span className="block font-medium text-slate-800">
                              Change printer page size for each page of the PDF
                            </span>
                            <span className="block text-[11px] text-slate-500 mt-0.5">
                              The printer will need to use multiple page sizes.
                            </span>
                          </span>
                        </label>

                        <label className="flex items-start gap-2 px-2 py-1.5 rounded-md hover:bg-slate-50 cursor-pointer text-xs text-slate-800">
                          <input
                            type="radio"
                            name="hez-studio-match-pdf-mode"
                            checked={!settings.choosePaperSourceByPdfSize}
                            onChange={() =>
                              updateSettings({ choosePaperSourceByPdfSize: false })
                            }
                            className="accent-blue-600 mt-0.5 shrink-0"
                          />
                          <span className="min-w-0 leading-snug">
                            <span className="font-medium text-slate-800">
                              Print all pages on the largest page size in the PDF (
                              <span className="font-mono tabular-nums text-slate-900">
                                {largestRangePageSizeIn.widthIn.toFixed(1)}×
                                {largestRangePageSizeIn.heightIn.toFixed(1)}&quot;
                              </span>
                              )
                            </span>
                            <span className="ml-1.5 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200 align-middle">
                              Recommended
                            </span>
                          </span>
                        </label>

                        {/* Compact 3x3 Page Placement Picker (visible ONLY when Match PDF Option 2 is active) */}
                        {!settings.choosePaperSourceByPdfSize && (
                          <div data-search-target="print-page-placement" className="pt-1 pl-6 space-y-1.5">
                            <div className="flex items-start gap-3">
                              <div
                                role="group"
                                aria-label="Page placement on paper"
                                className="grid grid-cols-3 gap-0.5 p-1 rounded-md bg-slate-100 border border-slate-200 shrink-0"
                              >
                                {(
                                  [
                                    { id: 'top-left', label: 'Top Left' },
                                    { id: 'top-center', label: 'Top Center' },
                                    { id: 'top-right', label: 'Top Right' },
                                    { id: 'middle-left', label: 'Middle Left' },
                                    { id: 'center', label: 'Center' },
                                    { id: 'middle-right', label: 'Middle Right' },
                                    { id: 'bottom-left', label: 'Bottom Left' },
                                    { id: 'bottom-center', label: 'Bottom Center' },
                                    { id: 'bottom-right', label: 'Bottom Right' },
                                  ] as ReadonlyArray<{ id: PrintPagePlacement; label: string }>
                                ).map((pos) => {
                                  const isActive = effectivePagePlacement === pos.id;
                                  return (
                                    <button
                                      key={pos.id}
                                      type="button"
                                      title={pos.label}
                                      aria-label={`Align page ${pos.label}`}
                                      aria-pressed={isActive}
                                      onClick={() =>
                                        updateSettings({
                                          pagePlacement: pos.id,
                                          autoCenter: pos.id === 'center',
                                        })
                                      }
                                      className={`w-5 h-4 rounded-[3px] flex items-center justify-center transition-colors cursor-pointer ${
                                        isActive
                                          ? 'bg-blue-600 text-white shadow-2xs'
                                          : 'bg-white text-slate-400 hover:bg-blue-50 hover:text-blue-600 border border-slate-200/80'
                                      }`}
                                    >
                                      <span
                                        className={`w-1.5 h-1.5 rounded-[1px] ${
                                          isActive ? 'bg-white' : 'bg-current'
                                        }`}
                                      />
                                    </button>
                                  );
                                })}
                              </div>
                              <div className="min-w-0 space-y-0.5 pt-0.5">
                                <div className="text-[11px] font-medium text-slate-700">
                                  Page Placement:{' '}
                                  <span className="font-semibold text-slate-900">
                                    {effectivePagePlacement
                                      .split('-')
                                      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
                                      .join(' ')}
                                  </span>
                                </div>
                                <p className="text-[11px] text-slate-500 leading-snug">
                                  Want smaller pages scaled up? Use Scale → Expand to fill.
                                </p>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </section>

                  {/* 4. Scale (Original, Per-Page Reduce/Expand + Consistent Scale, Custom + Fit to Content) */}
                  <section data-search-target="print-scale" className="space-y-2 pb-3.5 border-b border-slate-100">
                    <div className="text-xs font-semibold text-slate-800">Scale</div>
                    <div className="space-y-1.5 text-xs text-slate-800">
                      <label className="flex items-center justify-between gap-2 px-2 py-1 rounded-md hover:bg-slate-50 cursor-pointer">
                        <span className="flex items-center gap-2">
                          <input
                            type="radio"
                            name="hez-studio-scale"
                            checked={settings.scaleMode === 'original'}
                            onChange={() => {
                              setScaleFromPrintRegion(false);
                              updateSettings({ scaleMode: 'original', fitToContent: false });
                            }}
                            className="accent-blue-600"
                          />
                          <span className="font-medium">Original Size (100%)</span>
                        </span>
                      </label>

                      <label
                        title={`Scale each page down to fit within ${formatPrintMarginsSummary(
                          resolvedMarginsIn
                        )} margins (never exceeds 100%)`}
                        className="flex items-center justify-between gap-2 px-2 py-1 rounded-md hover:bg-slate-50 cursor-pointer"
                      >
                        <span className="flex items-center gap-2">
                          <input
                            type="radio"
                            name="hez-studio-scale"
                            checked={settings.scaleMode === 'reduce-to-fit'}
                            onChange={handleReduceToFit}
                            className="accent-blue-600"
                          />
                          <span className="font-medium">Reduce to fit</span>
                        </span>
                        <span className="text-[11px] font-mono tabular-nums text-slate-500">
                          {settings.consistentScaleAcrossPages && resolvedPages.length > 1
                            ? `${formatScaleNumber(rangeEvaluation.uniformReducePct)}%`
                            : `${formatScaleNumber(activePageReducePct)}%`}
                        </span>
                      </label>

                      <label
                        title={`Scale each page up or down to fill paper within ${formatPrintMarginsSummary(
                          resolvedMarginsIn
                        )} margins`}
                        className="flex items-center justify-between gap-2 px-2 py-1 rounded-md hover:bg-slate-50 cursor-pointer"
                      >
                        <span className="flex items-center gap-2">
                          <input
                            type="radio"
                            name="hez-studio-scale"
                            checked={settings.scaleMode === 'expand-to-fill'}
                            onChange={handleExpandToFill}
                            className="accent-blue-600"
                          />
                          <span className="font-medium">Expand to fill</span>
                        </span>
                        <span className="text-[11px] font-mono tabular-nums text-slate-500">
                          {settings.consistentScaleAcrossPages && resolvedPages.length > 1
                            ? `${formatScaleNumber(rangeEvaluation.uniformExpandPct)}%`
                            : `${formatScaleNumber(activePageExpandPct)}%`}
                        </span>
                      </label>

                      {(settings.scaleMode === 'reduce-to-fit' ||
                        settings.scaleMode === 'expand-to-fill') &&
                        resolvedPages.length > 1 && (
                          <div className="pl-7 pr-2 py-0.5 space-y-0.5">
                            <label className="flex items-center gap-2 text-[11px] text-slate-700 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={Boolean(settings.consistentScaleAcrossPages)}
                                onChange={(e) =>
                                  updateSettings({
                                    consistentScaleAcrossPages: e.target.checked,
                                  })
                                }
                                className="accent-blue-600"
                              />
                              <span>Use consistent scale across all pages</span>
                            </label>
                            {settings.consistentScaleAcrossPages &&
                              rangeEvaluation.activeUniformFitPct !== null && (
                                <p className="pl-5 text-[10px] text-slate-500 leading-snug">
                                  Uniform{' '}
                                  <span className="font-mono tabular-nums text-slate-700">
                                    {formatScaleNumber(rangeEvaluation.activeUniformFitPct)}%
                                  </span>{' '}
                                  so the largest page fits without clipping
                                </p>
                              )}
                          </div>
                        )}

                      <div data-search-target="print-custom-scale" className="px-2 py-1 space-y-2">
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="radio"
                            name="hez-studio-scale"
                            checked={settings.scaleMode === 'custom'}
                            onChange={() =>
                              updateSettings({
                                scaleMode: 'custom',
                                ...(settings.scaleMode === 'fit'
                                  ? { customScalePct: effectiveScalePct }
                                  : {}),
                              })
                            }
                            className="accent-blue-600"
                          />
                          <span className="font-medium">Custom Scale</span>
                          {scaleFromPrintRegion && settings.scaleMode === 'custom' && (
                            <span className="text-[10px] font-medium text-blue-600 ml-1.5">
                              (from print region)
                            </span>
                          )}
                        </label>

                        <div className="flex items-center gap-1.5 pl-5 flex-wrap">
                          <div className="relative flex items-center">
                            <input
                              type="number"
                              step="any"
                              min="1"
                              max="1000"
                              value={scaleDraft}
                              onFocus={() => {
                                scaleInputFocusedRef.current = true;
                                if (settings.scaleMode !== 'custom') {
                                  const seedPct = effectiveScalePct;
                                  setScaleDraft(formatScaleNumber(seedPct));
                                  updateSettings({
                                    scaleMode: 'custom',
                                    customScalePct: seedPct,
                                  });
                                }
                              }}
                              onChange={(e) => {
                                const raw = e.target.value;
                                setScaleFromPrintRegion(false);
                                setScaleDraft(raw);
                                const parsed = parseFloat(raw);
                                if (Number.isFinite(parsed) && parsed > 0 && parsed <= 1000) {
                                  updateSettings({
                                    scaleMode: 'custom',
                                    customScalePct: Math.round(parsed * 1000) / 1000,
                                  });
                                } else if (settings.scaleMode !== 'custom') {
                                  updateSettings({ scaleMode: 'custom' });
                                }
                              }}
                              onBlur={() => {
                                scaleInputFocusedRef.current = false;
                                const parsed = parseFloat(scaleDraft);
                                if (Number.isFinite(parsed) && parsed > 0) {
                                  const clamped = Math.max(
                                    1,
                                    Math.min(1000, Math.round(parsed * 1000) / 1000)
                                  );
                                  setScaleDraft(formatScaleNumber(clamped));
                                  updateSettings({ customScalePct: clamped });
                                } else {
                                  setScaleDraft(formatScaleNumber(settings.customScalePct));
                                }
                              }}
                              aria-label="Custom scale percentage"
                              className="w-[82px] pl-2 pr-5 py-1 text-right text-xs font-mono tabular-nums bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-500 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                            />
                            <span className="absolute right-2 text-[11px] text-slate-400 pointer-events-none">
                              %
                            </span>
                          </div>

                          <button
                            type="button"
                            disabled={detectingInk || settings.scope === 'region'}
                            onClick={() => void handleFitToContent()}
                            title={
                              settings.scope === 'region'
                                ? 'Fit to content is unavailable while Print Region is active'
                                : 'Detect tight non-white ink bounds (zero buffer), trim blank margins, center content, and compute max scale'
                            }
                            className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                              settings.fitToContent && settings.scope !== 'region'
                                ? 'bg-blue-50 border-blue-400 text-blue-800'
                                : 'text-slate-700 bg-slate-100 hover:bg-slate-200/80 border-slate-200'
                            }`}
                          >
                            {detectingInk && <Loader2 className="w-3 h-3 animate-spin" />}
                            <span>Fit to content</span>
                          </button>
                        </div>

                        {settings.fitToContent && settings.scope !== 'region' && (
                          <div className="pl-5 flex items-center gap-1.5 text-[11px] text-blue-700">
                            <span>Blank margins trimmed</span>
                            <span aria-hidden="true" className="text-slate-300">
                              ·
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                updateSettings({
                                  fitToContent: false,
                                  ...(settings.scaleMode === 'fit'
                                    ? { scaleMode: 'reduce-to-fit' }
                                    : {}),
                                })
                              }
                              className="underline hover:text-blue-900 font-medium cursor-pointer"
                            >
                              Reset
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </section>

                  {/* 5. Print What */}
                  <section data-search-target="print-what" className="space-y-1.5 pb-3.5 border-b border-slate-100">
                    <label
                      htmlFor="hez-studio-print-what"
                      className="block text-xs font-semibold text-slate-800"
                    >
                      Print What
                    </label>
                    <select
                      id="hez-studio-print-what"
                      value={settings.printWhat}
                      onChange={(e) =>
                        updateSettings({ printWhat: e.target.value as PrintWhatMode })
                      }
                      className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md text-slate-800 focus:outline-none focus:border-blue-500"
                    >
                      <option value="document-and-markups">Document and Markups</option>
                      <option value="annotations-only">Annotations Only</option>
                      <option value="document-only">Document Only</option>
                      <optgroup label="More">
                        <option value="document-and-stamps">Document and Stamps</option>
                        <option value="form-fields-only">Form Fields Only</option>
                      </optgroup>
                    </select>
                  </section>

                  {/* 6. Advanced (Collapsed Single-Column Vertical List in exact required order) */}
                  <section data-search-target="print-advanced" className="space-y-2.5 pb-2">
                    <button
                      type="button"
                      onClick={() => setAdvancedOpen((v) => !v)}
                      aria-expanded={advancedOpen}
                      className="w-full flex items-center justify-between py-1 text-xs font-semibold text-slate-700 hover:text-slate-900 cursor-pointer"
                    >
                      <span>Advanced</span>
                      {advancedOpen ? (
                        <ChevronDown className="w-4 h-4 text-slate-400" />
                      ) : (
                        <ChevronRight className="w-4 h-4 text-slate-400" />
                      )}
                    </button>

                    {advancedOpen && (
                      <div className="space-y-2.5 pt-1 text-xs text-slate-800">
                        {/* 1. Orientation */}
                        <div data-search-target="print-orientation" className="space-y-1">
                          <label className="block text-[11px] font-medium text-slate-600">
                            Orientation
                          </label>
                          <select
                            value={settings.orientation}
                            onChange={(e) =>
                              updateSettings({
                                orientation: e.target.value as PrintOrientationMode,
                              })
                            }
                            className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-500"
                          >
                            <option value="auto">Auto</option>
                            <option value="portrait">Portrait</option>
                            <option value="landscape">Landscape</option>
                          </select>
                        </div>

                        {/* 2. Auto-Rotate */}
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={settings.autoRotate}
                            onChange={(e) => updateSettings({ autoRotate: e.target.checked })}
                            className="accent-blue-600"
                          />
                          <span>Auto-Rotate</span>
                        </label>

                        {/* Print Margins Grouped Card (matching Settings modal grouping style) */}
                        <div
                          ref={advancedMarginSectionRef}
                          data-print-margins-section="true"
                          className="space-y-1.5 pt-1"
                        >
                          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 px-0.5">
                            Print Margins
                          </div>
                          <div className="p-3 rounded-md border border-slate-200 bg-slate-50/70 space-y-2.5">
                            {/* Margin Source Selector: From Printer vs Custom */}
                            <div className="space-y-1.5">
                              <div className="grid grid-cols-2 gap-1 p-0.5 rounded-md bg-white border border-slate-200">
                                <button
                                  type="button"
                                  onClick={() =>
                                    onChangePrintMarginSettings?.({
                                      ...printMarginSettings,
                                      source: 'printer',
                                    })
                                  }
                                  className={`py-1 px-2 text-[11px] font-medium rounded transition-colors cursor-pointer ${
                                    printMarginSettings.source === 'printer'
                                      ? 'bg-blue-50 text-blue-700 shadow-2xs border border-blue-200/80'
                                      : 'text-slate-600 hover:text-slate-900'
                                  }`}
                                >
                                  From Printer
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    onChangePrintMarginSettings?.({
                                      ...printMarginSettings,
                                      source: 'custom',
                                      customMarginsIn:
                                        resolveCustomMarginsForSwitch(printMarginSettings),
                                    })
                                  }
                                  className={`py-1 px-2 text-[11px] font-medium rounded transition-colors cursor-pointer ${
                                    printMarginSettings.source === 'custom'
                                      ? 'bg-blue-50 text-blue-700 shadow-2xs border border-blue-200/80'
                                      : 'text-slate-600 hover:text-slate-900'
                                  }`}
                                >
                                  Custom
                                </button>
                              </div>

                              <p className="text-[11px] text-blue-700/90 leading-snug tabular-nums">
                                Margin detected from printer:{' '}
                                {formatPrintMarginsSummary(printerDetectedMarginsIn)}
                              </p>
                            </div>

                            {/* Unified 3-Chain-Link 4-Margin Grid (always visible under From Printer & Custom) */}
                            <div className="p-2 rounded-md bg-white border border-slate-200">
                              <PrintMarginInputsGrid
                                margins={
                                  printMarginSettings.source === 'custom'
                                    ? printMarginSettings.customMarginsIn
                                    : printerDetectedMarginsIn
                                }
                                linkTopBottom={printMarginSettings.linkTopBottom}
                                linkLeftRight={printMarginSettings.linkLeftRight}
                                linkAll={printMarginSettings.linkAll}
                                onChangeMargins={(nextMargins) =>
                                  onChangePrintMarginSettings?.({
                                    ...printMarginSettings,
                                    source: 'custom',
                                    customMarginsIn: nextMargins,
                                  })
                                }
                                onChangeLinks={(nextLinks, syncedMargins) =>
                                  onChangePrintMarginSettings?.({
                                    ...printMarginSettings,
                                    ...(syncedMargins
                                      ? {
                                          source: 'custom',
                                          customMarginsIn: syncedMargins,
                                        }
                                      : {}),
                                    linkTopBottom: nextLinks.linkTopBottom,
                                    linkLeftRight: nextLinks.linkLeftRight,
                                    linkAll: nextLinks.linkAll,
                                    customLinked: nextLinks.linkAll,
                                  })
                                }
                              />
                            </div>

                            {/* Print Margin Checkboxes */}
                            <div data-search-target="print-margins" className="space-y-1.5 pt-2 border-t border-slate-200/80">
                              <label className="flex items-center gap-2 cursor-pointer select-none">
                                <input
                                  type="checkbox"
                                  checked={printMarginSettings.alwaysShowMargins}
                                  onChange={(e) =>
                                    onChangePrintMarginSettings?.({
                                      ...printMarginSettings,
                                      alwaysShowMargins: e.target.checked,
                                    })
                                  }
                                  className="accent-blue-600"
                                />
                                <span className="text-[11px] font-medium text-slate-700">
                                  Always show margins
                                </span>
                              </label>

                              <label className="flex items-center gap-2 cursor-pointer select-none">
                                <input
                                  type="checkbox"
                                  checked={usePrintMarginsAsDefault}
                                  onChange={(e) =>
                                    onToggleUsePrintMarginsAsDefault?.(e.target.checked)
                                  }
                                  className="accent-blue-600"
                                />
                                <span className="text-[11px] font-medium text-slate-700">
                                  Use as default for new documents
                                </span>
                              </label>
                            </div>
                          </div>
                        </div>

                        {/* Native Desktop Collate & Paper Tray (shown only when desktop printers exist) */}
                        {desktopPrinters.length > 0 && (
                          <div className="space-y-2 pt-0.5">
                            <label className="flex items-center gap-2 cursor-pointer">
                              <input
                                type="checkbox"
                                disabled={isPreparing}
                                checked={settings.collate ?? true}
                                onChange={(e) => updateSettings({ collate: e.target.checked })}
                                className="accent-blue-600"
                              />
                              <span>Collate</span>
                              {(settings.copies ?? 1) <= 1 && (
                                <span className="text-[11px] text-slate-400">
                                  (applies when Copies &gt; 1)
                                </span>
                              )}
                            </label>

                            {selectedDesktopPrinter?.trays &&
                              selectedDesktopPrinter.trays.length > 0 && (
                                <div data-search-target="print-paper-tray" className="space-y-1">
                                  <label
                                    htmlFor="hez-studio-paper-tray"
                                    className="block text-[11px] font-medium text-slate-600"
                                  >
                                    Paper Tray
                                  </label>
                                  <select
                                    id="hez-studio-paper-tray"
                                    disabled={isPreparing}
                                    value={settings.paperTray ?? ''}
                                    onChange={(e) =>
                                      updateSettings({ paperTray: e.target.value })
                                    }
                                    className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-500"
                                  >
                                    <option value="">Printer Default (Auto)</option>
                                    {selectedDesktopPrinter.trays.map((tray) => (
                                      <option key={tray} value={tray}>
                                        {tray}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              )}
                          </div>
                        )}

                        {/* 4. Print as Grayscale */}
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={settings.grayscale}
                            onChange={(e) =>
                              updateSettings({
                                grayscale: e.target.checked,
                                ...(e.target.checked ? { blackAndWhite: false } : {}),
                              })
                            }
                            className="accent-blue-600"
                          />
                          <span>Print as Grayscale</span>
                        </label>

                        {/* 5. Print as Black & White */}
                        <div className="space-y-0.5">
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={settings.blackAndWhite}
                              onChange={(e) =>
                                updateSettings({
                                  blackAndWhite: e.target.checked,
                                  ...(e.target.checked ? { grayscale: false } : {}),
                                })
                              }
                              className="accent-blue-600"
                            />
                            <span>Print as Black &amp; White</span>
                          </label>
                          <p className="pl-5 text-[11px] text-slate-500 leading-snug">
                            High-contrast monochrome — darkens faint colored CAD lines to crisp black
                          </p>
                        </div>

                        {/* 5b. Print scanned text as true black */}
                        <div className="space-y-1.5">
                          <div className="space-y-0.5">
                            <label
                              className={`flex items-center gap-2 ${
                                isTrueBlackDisabled
                                  ? 'opacity-50 cursor-not-allowed'
                                  : 'cursor-pointer'
                              }`}
                            >
                              <input
                                type="checkbox"
                                disabled={isTrueBlackDisabled}
                                checked={Boolean(settings.trueBlackScannedText)}
                                onChange={(e) =>
                                  updateSettings({ trueBlackScannedText: e.target.checked })
                                }
                                className="accent-blue-600 disabled:cursor-not-allowed"
                              />
                              <span>Print scanned text as true black</span>
                            </label>
                            <p
                              className={`pl-5 text-[11px] text-slate-500 leading-snug ${
                                isTrueBlackDisabled ? 'opacity-60' : ''
                              }`}
                            >
                              Cleans scanned pages so dark text uses pure black (K) toner while
                              keeping colored logos and markups intact.
                            </p>
                          </div>

                          <div className="pl-5 space-y-0.5">
                            <label
                              className={`flex items-center gap-2 ${
                                isTrueBlackDisabled || !settings.trueBlackScannedText
                                  ? 'opacity-50 cursor-not-allowed'
                                  : 'cursor-pointer'
                              }`}
                            >
                              <input
                                type="checkbox"
                                disabled={isTrueBlackDisabled || !settings.trueBlackScannedText}
                                checked={Boolean(settings.trueBlackIncludeBlueprints)}
                                onChange={(e) =>
                                  updateSettings({ trueBlackIncludeBlueprints: e.target.checked })
                                }
                                className="accent-blue-600 disabled:cursor-not-allowed"
                              />
                              <span>Include large-format blueprints</span>
                            </label>
                            <p
                              className={`pl-5 text-[11px] text-slate-500 leading-snug ${
                                isTrueBlackDisabled || !settings.trueBlackScannedText
                                  ? 'opacity-60'
                                  : ''
                              }`}
                            >
                              Not needed if you print blueprints on a black-and-white large-format
                              laser printer.
                            </p>
                          </div>
                        </div>

                        {/* 6. Subset */}
                        <div className="space-y-1">
                          <label className="block text-[11px] font-medium text-slate-600">
                            Subset
                          </label>
                          <select
                            value={settings.subset}
                            onChange={(e) =>
                              updateSettings({ subset: e.target.value as PrintSubsetMode })
                            }
                            className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-500"
                          >
                            <option value="all">All pages in range</option>
                            <option value="odd">Odd pages only</option>
                            <option value="even">Even pages only</option>
                          </select>
                        </div>

                        {/* 7. Reverse pages */}
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={settings.reversePages}
                            onChange={(e) => updateSettings({ reversePages: e.target.checked })}
                            className="accent-blue-600"
                          />
                          <span>Reverse pages</span>
                        </label>

                        {/* 8. Bleed / crop marks */}
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={settings.bleedMarks}
                            onChange={(e) => updateSettings({ bleedMarks: e.target.checked })}
                            className="accent-blue-600"
                          />
                          <span>Bleed / crop marks</span>
                        </label>

                        {/* 9. Tile large pages (Poster) */}
                        <div data-search-target="print-tile-poster" className="space-y-1.5">
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={settings.tileLargePages}
                              onChange={(e) => updateSettings({ tileLargePages: e.target.checked })}
                              className="accent-blue-600"
                            />
                            <span>Tile large pages (Poster)</span>
                          </label>
                          {settings.tileLargePages && (
                            <div className="pl-5 flex items-center gap-2">
                              <label className="text-[11px] text-slate-600 whitespace-nowrap">
                                Overlap (in)
                              </label>
                              <input
                                type="number"
                                step="0.05"
                                min="0"
                                max="4"
                                value={settings.tileOverlapIn}
                                onChange={(e) => {
                                  const parsed = parseFloat(e.target.value);
                                  if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 4) {
                                    updateSettings({
                                      tileOverlapIn: Math.round(parsed * 1000) / 1000,
                                    });
                                  }
                                }}
                                aria-label="Tile overlap in inches"
                                className="w-16 px-2 py-1 text-right text-xs font-mono tabular-nums bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-500 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                              />
                              {activeTileGrid && activeTileGrid.totalTiles > 1 && (
                                <span className="text-[11px] font-mono tabular-nums text-blue-700">
                                  {activeTileGrid.cols}×{activeTileGrid.rows} tiles
                                </span>
                              )}
                            </div>
                          )}
                        </div>

                        {/* Apply Print Region to Pages (shown whenever Print Region scope is active) */}
                        {settings.scope === 'region' && (
                          <div className="space-y-1.5 pt-1 border-t border-slate-100">
                            <label
                              htmlFor="hez-studio-region-pages"
                              className="block text-[11px] font-medium text-slate-600"
                            >
                              Apply print region to
                            </label>
                            <select
                              id="hez-studio-region-pages"
                              value={regionPageScope}
                              onChange={(e) => {
                                const nextMode = e.target.value as 'current' | 'queue' | 'custom';
                                updateSettings({
                                  regionPageScope: nextMode,
                                  ...(nextMode === 'queue' &&
                                  !settings.regionQueueId &&
                                  selectedRegionQueue
                                    ? { regionQueueId: selectedRegionQueue.id }
                                    : {}),
                                  ...(nextMode === 'custom' && !(settings.regionCustomRange ?? '').trim()
                                    ? { regionCustomRange: String(regionTargetPage) }
                                    : {}),
                                });
                              }}
                              className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-500"
                            >
                              <option value="current">
                                Current page only (p. {regionTargetPage})
                              </option>
                              <option value="queue" disabled={queuesWithPages.length === 0}>
                                {queuesWithPages.length === 0
                                  ? 'Page Queue (empty)'
                                  : 'Page Queue'}
                              </option>
                              <option value="custom">Custom pages</option>
                            </select>

                            {regionPageScope === 'queue' && queuesWithPages.length > 0 && (
                              <select
                                value={selectedRegionQueue?.id ?? ''}
                                onChange={(e) =>
                                  updateSettings({ regionQueueId: e.target.value })
                                }
                                aria-label="Select Page Queue for Print Region"
                                className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-500"
                              >
                                {queuesWithPages.map((q) => (
                                  <option key={q.id} value={q.id}>
                                    {q.name} ({q.pages.length}{' '}
                                    {q.pages.length === 1 ? 'page' : 'pages'})
                                  </option>
                                ))}
                              </select>
                            )}

                            {regionPageScope === 'custom' && (
                              <div className="space-y-1">
                                <input
                                  type="text"
                                  value={settings.regionCustomRange ?? ''}
                                  onChange={(e) =>
                                    updateSettings({ regionCustomRange: e.target.value })
                                  }
                                  placeholder="e.g. 1-5, 8, 10-12"
                                  className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
                                />
                                <div className="text-[11px] font-mono tabular-nums text-slate-500">
                                  {regionCustomRangePages.length}{' '}
                                  {regionCustomRangePages.length === 1 ? 'page' : 'pages'} matched
                                </div>
                              </div>
                            )}
                          </div>
                        )}

                        {/* 10. Print as Image (Raster) & Raster DPI */}
                        {hasDesktopNativePrint ? (
                          <div data-search-target="print-raster-dpi" className="space-y-1.5">
                            <label className="flex items-center gap-2 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={Boolean(settings.printAsImage)}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  updateSettings({ printAsImage: checked });
                                  if (!checked) {
                                    setPrintAsImageRememberScope('job');
                                    updatePrintAsImagePreference(
                                      selectedDesktopPrinter?.name ?? settings.printerName,
                                      false,
                                      'job'
                                    );
                                  } else {
                                    const pref = getEffectivePrintAsImagePreference(
                                      selectedDesktopPrinter?.name ?? settings.printerName
                                    );
                                    setPrintAsImageRememberScope(pref.enabled ? pref.scope : 'job');
                                  }
                                }}
                                className="accent-blue-600"
                              />
                              <span>Print as Image (Raster)</span>
                            </label>
                            {Boolean(settings.printAsImage) && (
                              <div className="pl-5 flex items-center gap-2">
                                <label
                                  htmlFor="hez-studio-raster-remember"
                                  className="text-[11px] font-medium text-slate-600 whitespace-nowrap"
                                >
                                  Remember:
                                </label>
                                <select
                                  id="hez-studio-raster-remember"
                                  value={printAsImageRememberScope}
                                  onChange={(e) => {
                                    const nextScope = e.target.value as PrintAsImageRememberScope;
                                    setPrintAsImageRememberScope(nextScope);
                                    updatePrintAsImagePreference(
                                      selectedDesktopPrinter?.name ?? settings.printerName,
                                      true,
                                      nextScope
                                    );
                                  }}
                                  className="flex-1 min-w-0 px-2 py-1 text-[11px] bg-white border border-slate-300 rounded-md text-slate-800 focus:outline-none focus:border-blue-500"
                                >
                                  <option value="job">This job only</option>
                                  <option
                                    value="printer"
                                    disabled={!(selectedDesktopPrinter?.name ?? settings.printerName)}
                                  >
                                    Always for this printer
                                  </option>
                                  <option value="all">Always for all printers</option>
                                </select>
                              </div>
                            )}
                            {!settings.printAsImage && !settings.blackAndWhite ? (
                              <p className="pl-5 text-[11px] text-slate-500 leading-snug">
                                Vector mode — prints at printer&apos;s native resolution
                              </p>
                            ) : (
                              <div className="pl-5 space-y-1">
                                <label className="block text-[11px] font-medium text-slate-600">
                                  Raster DPI
                                </label>
                                <select
                                  value={String(settings.printAsImageDpi)}
                                  onChange={(e) => {
                                    const raw = e.target.value;
                                    const nextDpi =
                                      raw === '150'
                                        ? 150
                                        : raw === '240'
                                        ? 240
                                        : raw === '300'
                                        ? 300
                                        : raw === '600'
                                        ? 600
                                        : 'auto';
                                    updateSettings({ printAsImageDpi: nextDpi });
                                  }}
                                  className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-500"
                                >
                                  <option value="auto">Auto (Recommended)</option>
                                  <option value="150">150 DPI</option>
                                  <option value="240">240 DPI</option>
                                  <option value="300">300 DPI</option>
                                  <option value="600">600 DPI</option>
                                </select>
                              </div>
                            )}
                          </div>
                        ) : (
                          <div data-search-target="print-raster-dpi" className="space-y-1">
                            <label className="block text-[11px] font-medium text-slate-600">
                              Raster DPI (Print as Image)
                            </label>
                            <select
                              value={String(settings.printAsImageDpi)}
                              onChange={(e) => {
                                const raw = e.target.value;
                                const nextDpi =
                                  raw === '150'
                                    ? 150
                                    : raw === '240'
                                    ? 240
                                    : raw === '300'
                                    ? 300
                                    : 'auto';
                                updateSettings({ printAsImageDpi: nextDpi });
                              }}
                              className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-500"
                            >
                              <option value="auto">Auto (Recommended)</option>
                              <option value="150">150 DPI</option>
                              <option value="240">240 DPI</option>
                              <option value="300">300 DPI</option>
                            </select>
                          </div>
                        )}

                        {/* 11. Print History (inside collapsible Advanced menu) */}
                        <div className="pt-2 border-t border-slate-100">
                          <button
                            type="button"
                            onClick={() => setLeftPaneView('history')}
                            className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 hover:border-slate-300 text-xs font-medium text-slate-700 hover:text-slate-900 transition-colors cursor-pointer"
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              <History className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                              <span className="truncate">
                                Print History ({printHistory.length})
                              </span>
                            </span>
                            <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          </button>
                        </div>
                      </div>
                    )}
                  </section>

                  {/* Subtle OS Dialog Note (hidden on desktop native print or when desktop printers are available) */}
                  {!hasDesktopNativePrint && desktopPrinters.length === 0 && (
                    <p className="text-[11px] text-slate-500 leading-relaxed pt-1">
                      Printer, copies, and duplex are selected in the system print dialog.
                    </p>
                  )}
                    </>
                  )}
                </div>

                {/* RIGHT PANE: Sticky Preview + Key Info Check Strip + Print Footer (stacks underneath Advanced when narrow) */}
                <div
                  className={
                    isNarrowLayout
                      ? 'w-full shrink-0 flex flex-col bg-slate-100/80'
                      : 'flex-1 min-w-0 flex flex-col bg-slate-100/80 min-h-0'
                  }
                >
                  {/* Preview Header & Controls */}
                  <div className="shrink-0 flex items-center justify-between gap-2 px-3.5 py-2 border-b border-slate-200 bg-white">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-xs font-semibold text-slate-800">Preview</span>
                      {resolvedPages.length > 0 && (
                        <span className="text-[11px] font-mono tabular-nums text-slate-500 truncate">
                          PDF p. {activePreviewPage}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          setPreviewZoom((z) => Math.max(0.5, Math.round((z - 0.25) * 100) / 100))
                        }
                        title="Zoom out preview"
                        aria-label="Zoom out preview"
                        className="p-1 rounded text-slate-600 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreviewZoom(1)}
                        title="Reset preview zoom to fit"
                        className="px-1.5 py-0.5 text-[11px] font-mono tabular-nums text-slate-700 hover:bg-slate-100 rounded whitespace-nowrap cursor-pointer"
                      >
                        {Math.abs(previewZoom - 1) < 0.01
                          ? 'Fit'
                          : `${Math.round(previewZoom * 100)}%`}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setPreviewZoom((z) => Math.min(3, Math.round((z + 0.25) * 100) / 100))
                        }
                        title="Zoom in preview"
                        aria-label="Zoom in preview"
                        className="p-1 rounded text-slate-600 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>

                      <div className="w-px h-4 bg-slate-200 mx-1" aria-hidden="true" />

                      <button
                        type="button"
                        disabled={resolvedPages.length === 0}
                        onClick={() => {
                          setEnlargedZoom(1);
                          setEnlargedOpen(true);
                        }}
                        className="flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200/80 rounded-md disabled:opacity-40 whitespace-nowrap cursor-pointer"
                      >
                        <Maximize2 className="w-3 h-3" />
                        <span>Enlarge</span>
                      </button>
                    </div>
                  </div>

                  {/* Preview-only Overprint Simulation Toggle (Annotations Only) */}
                  {settings.printWhat === 'annotations-only' && (
                    <div className="shrink-0 flex items-center justify-between gap-2 px-3.5 py-1.5 border-b border-slate-200 bg-slate-50/90">
                      <label
                        title="Preview how annotations will align on a pre-printed page. White fills appear transparent just as they will on paper. Still prints annotations only."
                        className="inline-flex items-center gap-2 text-[11px] font-medium text-slate-700 cursor-pointer select-none"
                      >
                        <input
                          type="checkbox"
                          checked={previewOverprint}
                          onChange={(e) => setPreviewOverprint(e.target.checked)}
                          className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500/30 cursor-pointer"
                        />
                        <span>Preview over document (simulate overprint)</span>
                      </label>
                    </div>
                  )}

                  {/* White-Fill Overprint Notice Bar (Annotations Only) */}
                  {hasAnnotationsOnlyWhiteFill && (
                    <div className="shrink-0 flex items-center gap-2 px-3.5 py-1.5 border-b border-amber-200 bg-amber-50 text-[11px] text-amber-900 leading-snug">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      <span className="min-w-0">
                        White annotation backgrounds won&apos;t cover pre-printed ink (standard printers don&apos;t print white toner).
                      </span>
                    </div>
                  )}

                  {/* True-Black Scanned Text Notice Bar */}
                  {trueBlackPreviewNotice && (
                    <div className="shrink-0 flex items-center gap-2 px-3.5 py-1.5 border-b border-blue-200 bg-blue-50 text-[11px] text-blue-800 leading-snug">
                      <Info className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                      <span className="min-w-0">{trueBlackPreviewNotice}</span>
                    </div>
                  )}

                  {/* Live Page-on-Paper Preview Stage */}
                  <div
                    className={
                      isNarrowLayout
                        ? 'h-[340px] shrink-0 flex flex-col min-h-0'
                        : 'flex-1 min-h-0 flex flex-col'
                    }
                  >
                    <PaperPreviewSurface
                      previewUrl={previewBlobUrl}
                      isLoading={previewLoading}
                      docWIn={docWIn}
                      docHIn={docHIn}
                      paperWIn={paperWIn}
                      paperHIn={paperHIn}
                      printerMarginIn={effectiveUniformMarginIn}
                      marginsIn={resolvedMarginsIn}
                      effectiveScalePct={effectiveScalePct}
                      pagePlacement={effectivePagePlacement}
                      grayscale={settings.grayscale}
                      blackAndWhite={settings.blackAndWhite}
                      bleedMarks={settings.bleedMarks}
                      tileLargePages={settings.tileLargePages}
                      tileGrid={activeTileGrid}
                      zoom={previewZoom}
                      emptyMessage={
                        settings.scope === 'region' && !activeRegion
                          ? 'Draw a print region on the PDF to preview it here.'
                          : resolvedPages.length === 0
                          ? 'No pages match the selected range and subset.'
                          : undefined
                      }
                    />
                  </div>

                  {/* Page Scrubber */}
                  <div className="shrink-0 flex items-center gap-2 px-3.5 py-2 border-t border-slate-200 bg-white">
                    <button
                      type="button"
                      disabled={safePreviewIdx <= 0}
                      onClick={() => setPreviewIdx((i) => Math.max(0, i - 1))}
                      aria-label="Previous preview page"
                      className="p-1 rounded border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-35 cursor-pointer"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>

                    <input
                      type="range"
                      min={0}
                      max={Math.max(0, resolvedPages.length - 1)}
                      value={safePreviewIdx}
                      disabled={resolvedPages.length <= 1}
                      onChange={(e) => setPreviewIdx(parseInt(e.target.value, 10) || 0)}
                      aria-label="Preview page slider"
                      className="flex-1 accent-blue-600 cursor-pointer disabled:opacity-40"
                    />

                    <button
                      type="button"
                      disabled={safePreviewIdx >= resolvedPages.length - 1}
                      onClick={() =>
                        setPreviewIdx((i) => Math.min(Math.max(0, resolvedPages.length - 1), i + 1))
                      }
                      aria-label="Next preview page"
                      className="p-1 rounded border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-35 cursor-pointer"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>

                    <span className="text-[11px] font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      {resolvedPages.length > 0
                        ? `Page ${safePreviewIdx + 1} of ${resolvedPages.length} (PDF p. ${activePreviewPage})`
                        : '0 pages'}
                    </span>
                  </div>

                  {/* Key Info Check Strip (Pinned directly above Print Footer) */}
                  <div className="shrink-0 px-3.5 py-2.5 border-t border-slate-200 bg-slate-50">
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      {/* 1. Pages / tiled sheets count (soft amber if > 25) */}
                      <div
                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border font-medium tabular-nums whitespace-nowrap ${
                          isLargeJob
                            ? 'bg-amber-50 border-amber-200 text-amber-800'
                            : 'bg-white border-slate-200 text-slate-700'
                        }`}
                      >
                        {isLargeJob && (
                          <AlertTriangle className="w-3 h-3 text-amber-600 shrink-0" />
                        )}
                        <span>
                          {pagesBadgeText}
                          {isLargeJob ? ' · Large job' : ''}
                        </span>
                      </div>

                      {/* 2. Size comparison */}
                      <div className="inline-flex items-center px-2 py-1 rounded-md border border-slate-200 bg-white font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        {docSizePrefix} {docWIn.toFixed(1)}×{docHIn.toFixed(1)}&quot; → Paper{' '}
                        {paperWIn.toFixed(1)}×{paperHIn.toFixed(1)}&quot;
                      </div>

                      {/* 3. Mixed page sizes indicator across all resolvedPages */}
                      {rangeEvaluation.hasMixedPageSizes && (
                        <div className="inline-flex items-center px-2 py-1 rounded-md border border-slate-200 bg-white font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          Mixed sizes · {rangeEvaluation.minDim.w.toFixed(1)}×
                          {rangeEvaluation.minDim.h.toFixed(1)}&quot;–
                          {rangeEvaluation.maxDim.w.toFixed(1)}×
                          {rangeEvaluation.maxDim.h.toFixed(1)}&quot;
                        </div>
                      )}

                      {/* 4. Cut-off / clipping warning across ALL resolvedPages */}
                      {!settings.tileLargePages && rangeEvaluation.clippingPages.length > 0 && (
                        <div
                          title={`Pages exceeding target paper: ${rangeEvaluation.clippingPages
                            .slice(0, 12)
                            .map((p) => `p. ${p}`)
                            .join(', ')}${
                            rangeEvaluation.clippingPages.length > 12 ? '…' : ''
                          } — use Reduce to fit or Tile large pages`}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-red-200 bg-red-50 text-red-700 font-medium tabular-nums whitespace-nowrap"
                        >
                          <AlertTriangle className="w-3 h-3 text-red-600 shrink-0" />
                          <span>
                            {resolvedPages.length === 1
                              ? 'Page will be cut off'
                              : rangeEvaluation.clippingPages.length === 1
                              ? '1 page will be cut off'
                              : `${rangeEvaluation.clippingPages.length} pages will be cut off`}
                          </span>
                        </div>
                      )}

                      {/* 5. Scale / Standard Print status (STRICTLY Green or Amber — NO blue) */}
                      {(() => {
                        const isStandardPrintClean =
                          !isBlueprintMode &&
                          resolvedPages.length > 0 &&
                          rangeEvaluation.allPagesLetterDoc &&
                          rangeEvaluation.allPaperSheetsLetter &&
                          isTrueScale &&
                          rangeEvaluation.allPagesTrueScale &&
                          !rangeEvaluation.hasVaryingScale &&
                          !isLargeJob &&
                          rangeEvaluation.clippingPages.length === 0 &&
                          !rangeEvaluation.hasMixedPageSizes &&
                          !rangeEvaluation.hasMixedSizesForMatchPdf &&
                          !rangeEvaluation.paperMismatchNotice &&
                          !settings.tileLargePages &&
                          !isTiledOutput &&
                          settings.scope !== 'region' &&
                          !activeRegion;

                        if (isBlueprintMode) {
                          return (
                            <div
                              title={
                                rangeEvaluation.hasVaryingScale
                                  ? `Active preview p. ${activePreviewPage}: ${formatScaleNumber(
                                      effectiveScalePct
                                    )}%`
                                  : undefined
                              }
                              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border font-medium tabular-nums whitespace-nowrap ${
                                isTrueScale
                                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                  : 'bg-amber-50 border-amber-200 text-amber-800'
                              }`}
                            >
                              {isTrueScale ? (
                                <>
                                  <Check className="w-3 h-3 text-emerald-600 shrink-0" />
                                  <span>100% · True scale</span>
                                </>
                              ) : rangeEvaluation.hasVaryingScale ? (
                                <>
                                  <AlertTriangle className="w-3 h-3 text-amber-600 shrink-0" />
                                  <span>
                                    {formatScaleNumber(rangeEvaluation.minScalePct)}–
                                    {formatScaleNumber(rangeEvaluation.maxScalePct)}% · Per-page scale
                                  </span>
                                </>
                              ) : (
                                <>
                                  <AlertTriangle className="w-3 h-3 text-amber-600 shrink-0" />
                                  <span>{formatScaleNumber(effectiveScalePct)}% · Not to scale</span>
                                </>
                              )}
                            </div>
                          );
                        }

                        if (isTrueScale) {
                          if (!isStandardPrintClean) return null;
                          return (
                            <div className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-emerald-200 bg-emerald-50 text-emerald-800 font-medium tabular-nums whitespace-nowrap">
                              <Check className="w-3 h-3 text-emerald-600 shrink-0" />
                              <span>Standard Print</span>
                            </div>
                          );
                        }

                        return (
                          <div
                            title={
                              rangeEvaluation.hasVaryingScale
                                ? `Active preview p. ${activePreviewPage}: ${formatScaleNumber(
                                    effectiveScalePct
                                  )}%`
                                : undefined
                            }
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-amber-200 bg-amber-50 text-amber-800 font-medium tabular-nums whitespace-nowrap"
                          >
                            {rangeEvaluation.hasVaryingScale ? (
                              <>
                                <AlertTriangle className="w-3 h-3 text-amber-600 shrink-0" />
                                <span>
                                  {formatScaleNumber(rangeEvaluation.minScalePct)}–
                                  {formatScaleNumber(rangeEvaluation.maxScalePct)}% · Per-page scale
                                </span>
                              </>
                            ) : (
                              <>
                                <AlertTriangle className="w-3 h-3 text-amber-600 shrink-0" />
                                <span>{formatScaleNumber(effectiveScalePct)}% · Not to scale</span>
                              </>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  </div>

                  {/* Footer Actions / Progress State */}
                  <div className="shrink-0 px-3.5 py-3 border-t border-slate-200 bg-white">
                    {isPreparing ? (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between text-xs text-slate-700">
                          <span className="flex items-center gap-1.5 font-medium">
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                            <span>
                              {isCancelling
                                ? 'Cancelling print job...'
                                : progress?.stage === 'waiting-printer'
                                ? 'Waiting for printer...'
                                : progress?.stage === 'spooling'
                                ? `Sending page ${progressCurrent} / ${progressTotal} to printer...`
                                : `Preparing page ${progressCurrent} / ${progressTotal}...`}
                            </span>
                          </span>
                          <span className="font-mono tabular-nums text-[11px] text-slate-500">
                            {progressPct}%
                          </span>
                        </div>
                        <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-blue-600 rounded-full transition-all duration-150"
                            style={{ width: `${progressPct}%` }}
                          />
                        </div>
                        <div className="flex justify-end">
                          <button
                            type="button"
                            disabled={isCancelling}
                            onClick={() => {
                              snapshotModalScrollPositions();
                              onCancelPrepare();
                            }}
                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-60 disabled:cursor-not-allowed rounded-md cursor-pointer"
                          >
                            {isCancelling ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                <span>Cancelling...</span>
                              </>
                            ) : (
                              'Cancel'
                            )}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {isDefaultModified ? (
                            <>
                              <button
                                type="button"
                                onClick={handleOpenSavePresetFromFooter}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200/80 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                              >
                                <BookmarkPlus className="w-3.5 h-3.5 text-slate-600" />
                                <span>Save Preset</span>
                              </button>
                              <button
                                type="button"
                                onClick={handleSetAsDefault}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200/80 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                              >
                                <span>Set as Default</span>
                              </button>
                            </>
                          ) : defaultSavedToast ? (
                            <span className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold text-emerald-700 whitespace-nowrap">
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                              <span>Saved!</span>
                            </span>
                          ) : null}
                        </div>

                        <div className="flex items-center justify-end gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={onClose}
                            className="px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={resolvedPages.length === 0}
                            onClick={() => {
                              snapshotModalScrollPositions();
                              const effectiveSettings =
                                selectedDesktopPrinter && !settings.printerName
                                  ? { ...settings, printerName: selectedDesktopPrinter.name }
                                  : settings;
                              onPrint({
                                pages: rawRangePages,
                                settings: effectiveSettings,
                                customPaperSizes: allPaperSizesForCalc,
                                marginsIn: resolvedMarginsIn,
                                marginSource: printMarginSettings.source,
                              });
                            }}
                            className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md shadow-xs disabled:opacity-40 whitespace-nowrap cursor-pointer"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            <span>
                              Print (
                              {isTiledOutput
                                ? `${totalOutputSheets} sheets`
                                : `${resolvedPages.length} ${
                                    resolvedPages.length === 1 ? 'page' : 'pages'
                                  }`}
                              )
                            </span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            <UiSnapTouchSeams touchingEdges={modalTouchingEdges} />

            <ModalResizeHandles
              onResizePointerDown={handleResizePointerDown}
              onDoubleClickReset={resetSize}
              label="Resize Print Studio"
            />
          </div>
        )}
      </OverlayPortal>

      {/* Enlarged Full-Viewport Live Preview Overlay */}
      <OverlayPortal id="print-studio-enlarged-preview" open={open && enlargedOpen}>
        {({ zIndex, bringToFront }) => (
          <div
            onPointerDownCapture={bringToFront}
            style={{ zIndex: zIndex + 10 }}
            className="fixed inset-x-0 bottom-0 top-[32px] bg-slate-950/85 backdrop-blur-xs flex flex-col p-3"
          >
            <div className="flex-1 min-h-0 max-h-full bg-slate-900 rounded-xl border border-slate-700 shadow-2xl flex flex-col overflow-hidden">
              <div className="shrink-0 flex items-center justify-between gap-3 px-4 py-2.5 border-b border-slate-700 bg-slate-900 text-slate-100">
                <div className="flex items-center gap-2 min-w-0 text-xs">
                  <span className="font-semibold text-white whitespace-nowrap">
                    Enlarged Print Preview
                  </span>
                  <span aria-hidden="true" className="text-slate-600">
                    ·
                  </span>
                  <span className="font-mono tabular-nums text-slate-300 truncate">
                    Page {safePreviewIdx + 1} of {resolvedPages.length} (PDF p. {activePreviewPage})
                  </span>
                  <span aria-hidden="true" className="text-slate-600 hidden sm:inline">
                    ·
                  </span>
                  <span className="font-mono tabular-nums text-slate-400 hidden sm:inline whitespace-nowrap">
                    {docSizePrefix} {docWIn.toFixed(1)}×{docHIn.toFixed(1)}&quot; → Paper{' '}
                    {paperWIn.toFixed(1)}×{paperHIn.toFixed(1)}&quot; (
                    {formatScaleNumber(effectiveScalePct)}%)
                  </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      setEnlargedZoom((z) => Math.max(0.5, Math.round((z - 0.25) * 100) / 100))
                    }
                    aria-label="Zoom out enlarged preview"
                    className="p-1.5 rounded text-slate-300 hover:bg-slate-800 hover:text-white cursor-pointer"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setEnlargedZoom(1)}
                    className="px-2 py-1 text-xs font-mono tabular-nums text-slate-200 hover:bg-slate-800 rounded whitespace-nowrap cursor-pointer"
                  >
                    {Math.abs(enlargedZoom - 1) < 0.01
                      ? 'Fit'
                      : `${Math.round(enlargedZoom * 100)}%`}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setEnlargedZoom((z) => Math.min(4, Math.round((z + 0.25) * 100) / 100))
                    }
                    aria-label="Zoom in enlarged preview"
                    className="p-1.5 rounded text-slate-300 hover:bg-slate-800 hover:text-white cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setEnlargedZoom(1)}
                    title="Reset zoom"
                    aria-label="Reset zoom"
                    className="p-1.5 rounded text-slate-300 hover:bg-slate-800 hover:text-white cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                  <div className="w-px h-4 bg-slate-700 mx-1" aria-hidden="true" />
                  <button
                    type="button"
                    onClick={() => setEnlargedOpen(false)}
                    className="flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-md whitespace-nowrap cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>Close</span>
                  </button>
                </div>
              </div>

              {settings.printWhat === 'annotations-only' && (
                <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-1.5 border-b border-slate-700 bg-slate-800/80">
                  <label
                    title="Preview how annotations will align on a pre-printed page. White fills appear transparent just as they will on paper. Still prints annotations only."
                    className="inline-flex items-center gap-2 text-xs font-medium text-slate-200 cursor-pointer select-none"
                  >
                    <input
                      type="checkbox"
                      checked={previewOverprint}
                      onChange={(e) => setPreviewOverprint(e.target.checked)}
                      className="w-3.5 h-3.5 rounded border-slate-600 text-blue-500 focus:ring-blue-500/40 cursor-pointer"
                    />
                    <span>Preview over document (simulate overprint)</span>
                  </label>
                </div>
              )}

              {hasAnnotationsOnlyWhiteFill && (
                <div className="shrink-0 flex items-center gap-2 px-4 py-1.5 border-b border-amber-800/60 bg-amber-950/60 text-xs text-amber-200 leading-snug">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span className="min-w-0">
                    White annotation backgrounds won&apos;t cover pre-printed ink (standard printers don&apos;t print white toner).
                  </span>
                </div>
              )}

              <PaperPreviewSurface
                previewUrl={previewBlobUrl}
                isLoading={previewLoading}
                docWIn={docWIn}
                docHIn={docHIn}
                paperWIn={paperWIn}
                paperHIn={paperHIn}
                printerMarginIn={effectiveUniformMarginIn}
                marginsIn={resolvedMarginsIn}
                effectiveScalePct={effectiveScalePct}
                pagePlacement={effectivePagePlacement}
                grayscale={settings.grayscale}
                blackAndWhite={settings.blackAndWhite}
                bleedMarks={settings.bleedMarks}
                tileLargePages={settings.tileLargePages}
                tileGrid={activeTileGrid}
                zoom={enlargedZoom}
                darkStage
              />

              {resolvedPages.length > 1 && (
                <div className="shrink-0 flex items-center gap-2.5 px-4 py-2 border-t border-slate-700 bg-slate-900">
                  <button
                    type="button"
                    disabled={safePreviewIdx <= 0}
                    onClick={() => setPreviewIdx((i) => Math.max(0, i - 1))}
                    aria-label="Previous page"
                    className="p-1 rounded border border-slate-700 text-slate-200 hover:bg-slate-800 disabled:opacity-35 cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={Math.max(0, resolvedPages.length - 1)}
                    value={safePreviewIdx}
                    onChange={(e) => setPreviewIdx(parseInt(e.target.value, 10) || 0)}
                    aria-label="Enlarged preview page slider"
                    className="flex-1 accent-blue-500 cursor-pointer"
                  />
                  <button
                    type="button"
                    disabled={safePreviewIdx >= resolvedPages.length - 1}
                    onClick={() =>
                      setPreviewIdx((i) => Math.min(Math.max(0, resolvedPages.length - 1), i + 1))
                    }
                    aria-label="Next page"
                    className="p-1 rounded border border-slate-700 text-slate-200 hover:bg-slate-800 disabled:opacity-35 cursor-pointer"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                  <span className="text-xs font-mono tabular-nums text-slate-300 whitespace-nowrap">
                    Page {safePreviewIdx + 1} / {resolvedPages.length} (PDF p. {activePreviewPage})
                  </span>
                </div>
              )}
            </div>
          </div>
        )}
      </OverlayPortal>

      {/* Interactive Print Region Picker Overlay */}
      <PrintRegionPickerOverlay
        open={open && regionPickerOpen}
        pdfDoc={pdfDoc}
        tabId={tabId}
        docRevision={docRevision}
        pageNumber={regionTargetPage}
        pageWIn={regionPageWIn}
        pageHIn={regionPageHIn}
        virtualWindow={virtualWindow}
        pageAnnotations={regionPageAnnotations}
        printWhat={settings.printWhat}
        measureSettings={measureSettings}
        distanceScale={distanceScale}
        paperSizeId={settings.paperSizeId}
        customPaperSizes={customPaperSizes}
        driverPaperSizes={driverPaperSizes}
        printerMarginIn={effectiveUniformMarginIn}
        marginsIn={resolvedMarginsIn}
        orientation={settings.orientation}
        autoRotate={settings.autoRotate}
        initialRegion={settings.printRegion ?? null}
        getMainViewportSnapshot={getMainViewportSnapshot}
        onChangePaperSizeId={handleSelectPaperSize}
        onAddCustomPaperSize={({ label, widthIn, heightIn }) =>
          addCustomPaperEntry(label, widthIn, heightIn)
        }
        onDeleteCustomPaperSize={handleDeleteCustomPaper}
        onChangePrinterMarginIn={handleChangePrinterMarginIn}
        onCancel={() => setRegionPickerOpen(false)}
        onCommit={handleCommitRegion}
      />
    </>
  );
};
