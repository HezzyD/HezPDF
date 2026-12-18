import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import {
  extractPageLinks,
  getDesktopBridge,
  type DesktopPageLink,
  type DesktopPageTextResult,
} from './desktopBridge';
import { pageRenderCache } from './pageRenderCache';
import {
  segmentAndOrderPageTextItems,
  type LayoutTextItemInput,
  type VerticalBarrierLine,
} from './ocrTextLayout';

/**
 * Plain-data universal text item extracted once per page and shared across
 * Ctrl+F search, Blueprint title-block indexing, OCR triage, snap targets,
 * and mounted PDF.js text layers. Designed as a clean single data boundary
 * ready to swap PDF.js for a future Tauri/C++ backend.
 */
export interface UniversalTextItem {
  str: string;
  strLower: string;
  /** Baseline X in top-left page points (scale = 1) */
  x: number;
  /** Baseline Y in top-left page points (scale = 1) */
  y: number;
  /** Visual advance width in page points (scale = 1) */
  width: number;
  /** Visual font height in page points (scale = 1) */
  height: number;
  fontSizePt: number;
  angleDeg: number;
  fontName: string;
  hasEOL: boolean;
  /** Raw PDF.js text item transform matrix [a, b, c, d, e, f] */
  transform: number[];
  /** Raw PDF.js item.width value (for exact text-layer scaleX & snapEngine fidelity) */
  rawWidth: number;
  fontFamily?: string;
  isBold?: boolean;
  isItalic?: boolean;
  /** Hex string like #DC2626; undefined when default black or not yet hydrated */
  color?: string;
  /** Original PDF content-stream index preserved when items are reordered into reading order */
  streamIndex?: number;
  /** Segmented layout block identifier assigned when reading-order segmentation runs */
  layoutBlockId?: number;
}

export interface UniversalTextStyle {
  fontFamily?: string;
  ascent?: number;
  descent?: number;
}

export interface PageUniversalData {
  pageNumber: number;
  width: number;
  height: number;
  rotation: number;
  nativeCharCount: number;
  hasNativeText: boolean;
  textItems: UniversalTextItem[];
  textStyles?: Record<string, UniversalTextStyle>;
  colorsHydrated?: boolean;
  isTitleBlockOnly?: boolean;
  layoutSegmented?: boolean;
  layoutVerticalFingerprint?: string;
}

export interface PageDataHubProgress {
  indexedCount: number;
  totalPages: number;
  isIndexing: boolean;
}

export interface StartUniversalIndexPassOptions {
  tabId: string;
  revision: number;
  pdfBytes?: Uint8Array | null;
  numPages: number;
  onBatchReady?: (batchPageNumbers: number[]) => void;
  onComplete?: () => void;
}

type PDFOperatorListResult = Awaited<ReturnType<PDFPageProxy['getOperatorList']>>;

const NATIVE_TEXT_CHAR_THRESHOLD = 12;
const WORKER2_BATCH_SIZE = 6;
const UI_NOTIFY_THROTTLE_MS = 100;

/** Keyed by `${tabId}:${revision}` -> Map<pageNumber, PageUniversalData> */
const pageCacheByDoc = new Map<string, Map<number, PageUniversalData>>();
/** Keyed by `${tabId}:${revision}` -> subscriber callbacks */
const subscribersByDoc = new Map<string, Set<() => void>>();
/** Keyed by `${tabId}:${revision}` -> indexing progress metadata */
const progressByDoc = new Map<string, { totalPages: number; isIndexing: boolean }>();
/** Keyed by `tabId` -> active Worker 2 pass AbortController + revision */
const activePassByTab = new Map<string, { revision: number; controller: AbortController }>();

/** Shared on-demand in-flight getOperatorList() promises keyed by `${tabId}:${revision}:${pageNumber}` */
const inFlightOpLists = new Map<string, Promise<PDFOperatorListResult | null>>();
/** Shared on-demand in-flight desktop extractPageText() promises keyed by `${tabId}:${revision}:${pageNumber}` */
const inFlightDesktopText = new Map<string, Promise<PageUniversalData | null>>();
/** Compact per-page image triage cache keyed by `${tabId}:${revision}:${pageNumber}` */
const hasImagesByPage = new Map<string, boolean>();
/** Cached vertical vector/raster barrier lines per page keyed by `${tabId}:${revision}:${pageNumber}` */
const verticalLinesByPage = new Map<string, VerticalBarrierLine[]>();
/** Cached internal PDF /Link annotations per page keyed by `${tabId}:${revision}:${pageNumber}` */
const pageLinksByPage = new Map<string, DesktopPageLink[]>();
/** Shared on-demand in-flight desktop extractPageLinks() promises keyed by `${tabId}:${revision}:${pageNumber}` */
const inFlightDesktopLinks = new Map<string, Promise<DesktopPageLink[] | null>>();

function computeVerticalLinesFingerprint(lines: VerticalBarrierLine[] | undefined): string {
  if (!lines || lines.length === 0) return '0';
  const first = lines[0];
  const last = lines[lines.length - 1];
  const mid = lines[lines.length >> 1];
  return `${lines.length}:${Math.round(first.x)},${Math.round(first.y1)},${Math.round(first.y2)}|${Math.round(mid.x)},${Math.round(mid.y1)}|${Math.round(last.x)},${Math.round(last.y2)}`;
}

function normalizePageTextItemsReadingOrder(
  items: UniversalTextItem[],
  pageW: number,
  pageH: number,
  verticalLines?: VerticalBarrierLine[]
): { items: UniversalTextItem[]; segmented: boolean } {
  for (let i = 0; i < items.length; i++) {
    if (items[i].streamIndex === undefined) {
      items[i].streamIndex = i;
    }
  }

  if (items.length <= 1 || pageW <= 0 || pageH <= 0) {
    return { items, segmented: false };
  }

  const hasBarriers = Boolean(verticalLines && verticalLines.length > 0);
  const isLargeFormatBlueprint = Math.max(pageW, pageH) > 1020;

  // Fast path: detect already-ordered simple single-column prose pages on standard paper sizes
  // so we skip segmentation overhead entirely when there is no out-of-order stream, multi-column gutter,
  // or vertical barrier splitting rows.
  if (!isLargeFormatBlueprint) {
    let backwardYJumps = 0;
    let backwardXJumps = 0;
    let wideIntraRowGaps = 0;
    let barrierSplits = 0;
    let hasRotatedMix = false;
    let sawHorizontal = false;
    let prevTop = -Infinity;
    let prevX = -Infinity;
    let prevRight = -Infinity;
    let prevH = 10;

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it.str || it.str.trim().length === 0) continue;
      const angleDeg = Number.isFinite(it.angleDeg) ? it.angleDeg : 0;
      const isRotated = Math.abs(angleDeg) > 25 && Math.abs(Math.abs(angleDeg) - 180) > 25;
      if (isRotated) {
        if (sawHorizontal) hasRotatedMix = true;
        continue;
      }
      sawHorizontal = true;

      const fontH = Math.max(4, it.height || it.fontSizePt || 10);
      const top = it.y - fontH * 0.85;
      const visualW = Math.max(
        1,
        it.rawWidth > 0 ? it.rawWidth : it.width > 0 ? it.width : it.str.length * fontH * 0.52
      );
      const refH = Math.max(prevH, fontH, 4);

      if (prevTop > -Infinity) {
        const dy = top - prevTop;
        if (dy < -refH * 1.5) {
          backwardYJumps++;
          if (backwardYJumps >= 2) break;
        } else if (Math.abs(dy) <= refH * 0.55) {
          if (it.x < prevX - refH * 1.5) {
            backwardXJumps++;
            if (backwardXJumps >= 2) break;
          } else {
            const gap = it.x - prevRight;
            if (gap > refH * 2.8) {
              wideIntraRowGaps++;
            }
            if (hasBarriers && verticalLines && gap >= -2) {
              const rowCy = top + fontH * 0.5;
              for (let b = 0; b < verticalLines.length; b++) {
                const vl = verticalLines[b];
                if (
                  vl.x >= prevRight - 2 &&
                  vl.x <= it.x + 2 &&
                  vl.x > prevX &&
                  vl.x < it.x + visualW &&
                  vl.y1 <= rowCy &&
                  vl.y2 >= rowCy
                ) {
                  barrierSplits++;
                  break;
                }
              }
            }
          }
        }
      }

      prevTop = top;
      prevX = it.x;
      prevRight = it.x + visualW;
      prevH = fontH;
    }

    const needsSegmentation =
      backwardYJumps >= 2 ||
      backwardXJumps >= 2 ||
      wideIntraRowGaps >= 2 ||
      barrierSplits >= 1 ||
      hasRotatedMix;

    if (!needsSegmentation) {
      return { items, segmented: false };
    }
  }

  const layoutInputs: LayoutTextItemInput<UniversalTextItem>[] = new Array(items.length);
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const angleDeg = Number.isFinite(it.angleDeg) ? it.angleDeg : 0;
    const isRotated = Math.abs(angleDeg) > 1;
    const fontH = Math.max(4, isRotated && it.fontSizePt > 0 ? it.fontSizePt : it.height || 10);
    const visualW = Math.max(
      1,
      it.rawWidth > 0 ? it.rawWidth : it.width > 0 ? it.width : it.str.length * fontH * 0.52
    );
    const isVertical = Math.abs(Math.abs(angleDeg) - 90) <= 45;

    let boxX: number;
    let boxY: number;
    let boxW: number;
    let boxH: number;
    if (isVertical) {
      boxX = angleDeg < 0 ? it.x - fontH : it.x;
      boxY = angleDeg < 0 ? it.y - visualW : it.y;
      boxW = fontH;
      boxH = visualW;
    } else {
      boxX = it.x;
      boxY = it.y - fontH * 0.85;
      boxW = visualW;
      boxH = fontH;
    }

    layoutInputs[i] = {
      x: boxX,
      y: boxY,
      width: boxW,
      height: boxH,
      text: it.str,
      angleDeg,
      data: it,
    };
  }

  const segmented = segmentAndOrderPageTextItems(layoutInputs, {
    pageWidthPt: pageW,
    pageHeightPt: pageH,
    verticalLines,
  });

  if (segmented.items.length !== items.length) {
    return { items, segmented: false };
  }

  const ordered: UniversalTextItem[] = new Array(segmented.items.length);
  for (let i = 0; i < segmented.items.length; i++) {
    const orig = segmented.items[i].data;
    ordered[i] = {
      ...orig,
      hasEOL: segmented.itemIsLineEnd[i],
      layoutBlockId: segmented.itemBlockIds[i],
    };
  }

  return { items: ordered, segmented: true };
}

/**
 * Registers vertical vector/raster barrier lines for a page and re-segments
 * cached PageUniversalData text items if needed so Text Select & Ctrl+F stay
 * aligned with vertical gridlines and table dividers.
 */
export function setPageVerticalBarrierLines(
  tabId: string,
  revision: number,
  pageNumber: number,
  verticalLines: VerticalBarrierLine[]
): boolean {
  if (!tabId || pageNumber < 1) return false;
  const normalized: VerticalBarrierLine[] = [];
  for (let i = 0; i < verticalLines.length; i++) {
    const vl = verticalLines[i];
    if (!vl || !Number.isFinite(vl.x) || !Number.isFinite(vl.y1) || !Number.isFinite(vl.y2)) {
      continue;
    }
    const y1 = Math.min(vl.y1, vl.y2);
    const y2 = Math.max(vl.y1, vl.y2);
    if (y2 - y1 < 8) continue;
    normalized.push({ x: vl.x, y1, y2 });
  }
  normalized.sort((a, b) => a.x - b.x || a.y1 - b.y1);

  const pageKey = makePageKey(tabId, revision, pageNumber);
  if (normalized.length > 0) {
    verticalLinesByPage.set(pageKey, normalized);
  } else {
    verticalLinesByPage.delete(pageKey);
  }

  const existing = getPageUniversalData(tabId, revision, pageNumber);
  if (!existing || existing.isTitleBlockOnly || existing.textItems.length <= 1) {
    return false;
  }

  const fp = computeVerticalLinesFingerprint(normalized);
  if (existing.layoutVerticalFingerprint === fp) {
    return false;
  }
  if (normalized.length === 0 && !existing.layoutVerticalFingerprint) {
    existing.layoutVerticalFingerprint = fp;
    return false;
  }

  // Restore original PDF stream order before re-segmenting with the new vertical barrier lines
  const baseOrder = [...existing.textItems].sort(
    (a, b) => (a.streamIndex ?? 0) - (b.streamIndex ?? 0)
  );
  const { items: nextItems, segmented } = normalizePageTextItemsReadingOrder(
    baseOrder,
    existing.width,
    existing.height,
    normalized
  );

  let changed = nextItems.length !== existing.textItems.length;
  if (!changed) {
    for (let i = 0; i < nextItems.length; i++) {
      if (
        nextItems[i].streamIndex !== existing.textItems[i].streamIndex ||
        nextItems[i].layoutBlockId !== existing.textItems[i].layoutBlockId ||
        nextItems[i].hasEOL !== existing.textItems[i].hasEOL
      ) {
        changed = true;
        break;
      }
    }
  }

  existing.layoutVerticalFingerprint = fp;
  if (changed) {
    existing.textItems = nextItems;
    existing.layoutSegmented = segmented;
    notifyDocSubscribers(tabId, revision);
    return true;
  }
  return false;
}

function makeDocKey(tabId: string, revision: number): string {
  return `${tabId}:${revision}`;
}

function makePageKey(tabId: string, revision: number, pageNumber: number): string {
  return `${tabId}:${revision}:${pageNumber}`;
}

function getOrCreateDocMap(tabId: string, revision: number): Map<number, PageUniversalData> {
  const key = makeDocKey(tabId, revision);
  let map = pageCacheByDoc.get(key);
  if (!map) {
    map = new Map<number, PageUniversalData>();
    pageCacheByDoc.set(key, map);
  }
  return map;
}

function notifyDocSubscribers(tabId: string, revision: number): void {
  const set = subscribersByDoc.get(makeDocKey(tabId, revision));
  if (!set || set.size === 0) return;
  for (const listener of set) {
    try {
      listener();
    } catch {
      // Isolate subscriber errors
    }
  }
}

export function storePageUniversalData(
  tabId: string,
  revision: number,
  data: PageUniversalData
): void {
  const map = getOrCreateDocMap(tabId, revision);
  map.set(data.pageNumber, data);
}

/**
 * Converts a native PDFium DesktopPageTextResult into PageUniversalData and
 * stores it in the Universal Page Data Hub for (tabId, revision).
 */
export function hydratePageUniversalDataFromDesktop(
  tabId: string,
  revision: number,
  raw: DesktopPageTextResult
): PageUniversalData {
  const rawItems = Array.isArray(raw.textItems) ? raw.textItems : [];
  const textItems: UniversalTextItem[] = new Array(rawItems.length);
  const pageH = Number(raw.height) || 0;

  for (let i = 0; i < rawItems.length; i++) {
    const it = rawItems[i];
    const fontSizePt =
      typeof it.fontSizePt === 'number' && Number.isFinite(it.fontSizePt) && it.fontSizePt > 0
        ? it.fontSizePt
        : 10;
    const x = Number(it.x) || 0;
    const y = Number(it.y) || 0;
    const angleDeg = Number.isFinite(it.angleDeg) ? it.angleDeg : 0;
    const rad = (-angleDeg * Math.PI) / 180;
    const cosA = Math.cos(rad) * fontSizePt;
    const sinA = Math.sin(rad) * fontSizePt;
    const itemWidth = Number(it.width) || 0;
    const itemRawWidth = Number(it.rawWidth) || itemWidth;

    textItems[i] = {
      str: it.str,
      strLower: it.str.toLowerCase(),
      x,
      y,
      width: itemWidth,
      height: Number(it.height) || fontSizePt,
      fontSizePt,
      angleDeg,
      fontName: it.fontName || '',
      hasEOL: Boolean(it.hasEOL),
      transform: [cosA, sinA, -sinA || 0, cosA, x, pageH - y],
      rawWidth: itemRawWidth,
      streamIndex: i,
      ...(it.fontFamily ? { fontFamily: it.fontFamily } : {}),
      ...(it.isBold !== undefined ? { isBold: Boolean(it.isBold) } : {}),
      ...(it.isItalic !== undefined ? { isItalic: Boolean(it.isItalic) } : {}),
      ...(it.color ? { color: it.color } : {}),
    };
  }

  const pageW = Number(raw.width) || 0;
  const cachedVerticalLines = tabId
    ? verticalLinesByPage.get(makePageKey(tabId, revision, raw.pageNumber))
    : undefined;
  const { items: orderedTextItems, segmented } = normalizePageTextItemsReadingOrder(
    textItems,
    pageW,
    pageH,
    cachedVerticalLines
  );

  const nativeCharCount =
    typeof raw.nativeCharCount === 'number' && Number.isFinite(raw.nativeCharCount)
      ? raw.nativeCharCount
      : orderedTextItems.reduce((sum, it) => sum + it.str.replace(/\s+/g, '').length, 0);

  const data: PageUniversalData = {
    pageNumber: raw.pageNumber,
    width: pageW,
    height: pageH,
    rotation: Number(raw.rotation) || 0,
    nativeCharCount,
    hasNativeText:
      typeof raw.hasNativeText === 'boolean'
        ? raw.hasNativeText
        : nativeCharCount >= NATIVE_TEXT_CHAR_THRESHOLD,
    textItems: orderedTextItems,
    colorsHydrated: Boolean(raw.colorsHydrated),
    layoutSegmented: segmented,
    layoutVerticalFingerprint: computeVerticalLinesFingerprint(cachedVerticalLines),
  };

  if (tabId) {
    storePageUniversalData(tabId, revision, data);
  }

  return data;
}

/**
 * Deduplicates concurrent on-demand desktop PDFium extractPageText requests for
 * (tabId, revision, pageNumber) and caches the resulting PageUniversalData in the hub.
 */
export function fetchPageUniversalDataViaDesktop(
  tabId: string,
  revision: number,
  pageNumber: number
): Promise<PageUniversalData | null> {
  const existingData = getPageUniversalData(tabId, revision, pageNumber);
  if (
    existingData &&
    !existingData.isTitleBlockOnly &&
    existingData.width > 0 &&
    existingData.height > 0
  ) {
    return Promise.resolve(existingData);
  }

  const desktop = getDesktopBridge();
  if (!desktop?.extractPageText) {
    return Promise.resolve(null);
  }

  const pdfiumRev = pageRenderCache.getPdfiumDocRevision(tabId, revision);
  const pageKey = makePageKey(tabId, pdfiumRev, pageNumber);
  const inFlight = inFlightDesktopText.get(pageKey);
  if (inFlight) {
    return inFlight;
  }

  const extractFn = desktop.extractPageText;
  const promise = (async () => {
    await pageRenderCache.waitForPdfiumDocRegistered(tabId, pdfiumRev);
    const activeRev = pageRenderCache.getPdfiumDocRevision(tabId, revision);
    const raw = await extractFn({
      docKey: tabId,
      revision: activeRev,
      pageIndex: Math.max(0, pageNumber - 1),
    });
    if (!raw) return null;
    const hydrated = hydratePageUniversalDataFromDesktop(tabId, revision, {
      ...raw,
      pageNumber: raw.pageNumber || pageNumber,
    });
    if (activeRev !== revision) {
      storePageUniversalData(tabId, activeRev, hydrated);
    }
    notifyDocSubscribers(tabId, revision);
    return hydrated;
  })()
    .catch(() => null)
    .finally(() => {
      if (inFlightDesktopText.get(pageKey) === promise) {
        inFlightDesktopText.delete(pageKey);
      }
    });

  inFlightDesktopText.set(pageKey, promise);
  return promise;
}

/**
 * Returns cached internal PDF /Link annotations for (tabId, revision, pageNumber) if already fetched.
 */
export function getCachedPageLinks(
  tabId: string,
  revision: number,
  pageNumber: number
): DesktopPageLink[] | undefined {
  if (!tabId || pageNumber < 1) return undefined;
  const direct = pageLinksByPage.get(makePageKey(tabId, revision, pageNumber));
  if (direct !== undefined) return direct;
  const pdfiumRev = pageRenderCache.getPdfiumDocRevision(tabId, revision);
  if (pdfiumRev !== revision) {
    return pageLinksByPage.get(makePageKey(tabId, pdfiumRev, pageNumber));
  }
  return undefined;
}

/**
 * Lazily fetches and caches internal PDF /Link annotations for (tabId, revision, pageNumber)
 * via desktop PDFium with in-flight deduplication. Never wakes PDF.js or hydrates pdfBytes.
 */
export function fetchPageLinksViaDesktop(
  tabId: string,
  revision: number,
  pageNumber: number
): Promise<DesktopPageLink[] | null> {
  if (!tabId || pageNumber < 1) {
    return Promise.resolve(null);
  }
  const cached = getCachedPageLinks(tabId, revision, pageNumber);
  if (cached !== undefined) {
    return Promise.resolve(cached);
  }

  const desktop = getDesktopBridge();
  if (!desktop || typeof desktop.extractPageLinks !== 'function') {
    return Promise.resolve(null);
  }
  if (!pageRenderCache.isPdfiumAvailable()) {
    return Promise.resolve(null);
  }

  const pdfiumRev = pageRenderCache.getPdfiumDocRevision(tabId, revision);
  const pageKey = makePageKey(tabId, pdfiumRev, pageNumber);
  const inFlight = inFlightDesktopLinks.get(pageKey);
  if (inFlight) {
    return inFlight;
  }

  const promise = (async (): Promise<DesktopPageLink[] | null> => {
    const registered = await pageRenderCache.waitForPdfiumDocRegistered(tabId, pdfiumRev);
    if (!registered) return null;
    const activeRev = pageRenderCache.getPdfiumDocRevision(tabId, revision);
    if (!pageRenderCache.isPdfiumDocRegistered(tabId, activeRev)) {
      return null;
    }
    const raw = await extractPageLinks({
      docKey: tabId,
      revision: activeRev,
      pageIndex: Math.max(0, pageNumber - 1),
    });
    if (!raw) return null;

    const sanitized: DesktopPageLink[] = [];
    for (let i = 0; i < raw.links.length; i++) {
      const link = raw.links[i];
      if (
        !link ||
        !Number.isFinite(link.x) ||
        !Number.isFinite(link.y) ||
        !Number.isFinite(link.width) ||
        !Number.isFinite(link.height) ||
        link.width <= 0 ||
        link.height <= 0
      ) {
        continue;
      }
      const clampedRect = {
        x: Math.max(0, Math.min(1, link.x)),
        y: Math.max(0, Math.min(1, link.y)),
        width: Math.max(0, Math.min(1, link.width)),
        height: Math.max(0, Math.min(1, link.height)),
      };
      if (link.kind === 'uri') {
        const trimmedUri = typeof link.uri === 'string' ? link.uri.trim() : '';
        if (!trimmedUri) continue;
        sanitized.push({
          ...clampedRect,
          kind: 'uri',
          uri: trimmedUri,
        });
        continue;
      }
      if (
        (link.kind !== undefined && link.kind !== 'goto') ||
        typeof link.targetPage !== 'number' ||
        !Number.isFinite(link.targetPage) ||
        link.targetPage < 1
      ) {
        continue;
      }
      const validTargetYNorm =
        typeof link.targetYNorm === 'number' &&
        Number.isFinite(link.targetYNorm) &&
        link.targetYNorm >= 0 &&
        link.targetYNorm <= 1
          ? link.targetYNorm
          : undefined;
      sanitized.push({
        ...clampedRect,
        kind: 'goto',
        targetPage: Math.floor(link.targetPage),
        ...(validTargetYNorm !== undefined ? { targetYNorm: validTargetYNorm } : {}),
      });
    }

    pageLinksByPage.set(makePageKey(tabId, revision, pageNumber), sanitized);
    if (activeRev !== revision) {
      pageLinksByPage.set(makePageKey(tabId, activeRev, pageNumber), sanitized);
    }
    return sanitized;
  })()
    .catch(() => null)
    .finally(() => {
      if (inFlightDesktopLinks.get(pageKey) === promise) {
        inFlightDesktopLinks.delete(pageKey);
      }
    });

  inFlightDesktopLinks.set(pageKey, promise);
  return promise;
}

interface ParsedPdfFontMeta {
  fontFamily?: string;
  isBold: boolean;
  isItalic: boolean;
}

function normalizeGenericFontFamily(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().replace(/^['"]+|['"]+$/g, '');
  if (!cleaned) return undefined;
  const lower = cleaned.toLowerCase();
  if (lower === 'monospace' || lower.includes('monospace')) return 'monospace';
  if (lower === 'sans-serif' || lower.includes('sans-serif') || lower === 'sans') {
    return 'sans-serif';
  }
  if (lower === 'serif' || lower.includes('serif')) return 'serif';
  return undefined;
}

interface LoadedFontObjMeta {
  name?: string;
  loadedName?: string;
  fallbackName?: string;
  isBold: boolean;
  isItalic: boolean;
}

function getLoadedFontObjMeta(
  pageProxy: PDFPageProxy,
  fontName: string
): LoadedFontObjMeta | undefined {
  if (!fontName) return undefined;
  try {
    const commonObjs = (pageProxy as unknown as {
      commonObjs?: {
        has?: (name: string) => boolean;
        get?: (name: string) => unknown;
      };
    }).commonObjs;
    if (commonObjs && typeof commonObjs.has === 'function' && commonObjs.has(fontName)) {
      const obj = commonObjs.get?.(fontName) as
        | {
            name?: unknown;
            loadedName?: unknown;
            fallbackName?: unknown;
            bold?: unknown;
            black?: unknown;
            italic?: unknown;
            weight?: unknown;
            fontWeight?: unknown;
            fontStyle?: unknown;
            fontDescriptor?: {
              fontWeight?: unknown;
              weight?: unknown;
              italicAngle?: unknown;
              fontStyle?: unknown;
            };
          }
        | null
        | undefined;
      if (obj && typeof obj === 'object') {
        const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : undefined;
        const loadedName =
          typeof obj.loadedName === 'string' && obj.loadedName.trim()
            ? obj.loadedName.trim()
            : undefined;
        const fallbackName =
          typeof obj.fallbackName === 'string' && obj.fallbackName.trim()
            ? obj.fallbackName.trim()
            : undefined;

        const rawWeight =
          obj.fontDescriptor?.fontWeight ??
          obj.fontDescriptor?.weight ??
          obj.fontWeight ??
          obj.weight;
        let weightBold = false;
        if (typeof rawWeight === 'number' && Number.isFinite(rawWeight)) {
          weightBold = rawWeight >= 600;
        } else if (typeof rawWeight === 'string') {
          const parsedW = Number.parseFloat(rawWeight);
          weightBold =
            (Number.isFinite(parsedW) && parsedW >= 600) || /bold|black|heavy|semi|demi/i.test(rawWeight);
        }

        const rawItalicAngle = obj.fontDescriptor?.italicAngle;
        const angleItalic =
          typeof rawItalicAngle === 'number' && Number.isFinite(rawItalicAngle) && Math.abs(rawItalicAngle) >= 1;
        const styleItalic =
          typeof obj.fontDescriptor?.fontStyle === 'string'
            ? /italic|oblique/i.test(obj.fontDescriptor.fontStyle)
            : typeof obj.fontStyle === 'string'
            ? /italic|oblique/i.test(obj.fontStyle)
            : false;

        return {
          name,
          loadedName,
          fallbackName,
          isBold: Boolean(obj.bold || obj.black || weightBold),
          isItalic: Boolean(obj.italic || angleItalic || styleItalic),
        };
      }
    }
  } catch {
    // Safe fallback if font object is not loaded
  }
  return undefined;
}

function parsePdfFontMetadata(
  fontName: string,
  styleFontFamily?: string,
  loadedMeta?: LoadedFontObjMeta
): ParsedPdfFontMeta {
  const combined = `${loadedMeta?.name || ''} ${loadedMeta?.loadedName || ''} ${
    loadedMeta?.fallbackName || ''
  } ${fontName || ''} ${styleFontFamily || ''}`;
  const isBold =
    Boolean(loadedMeta?.isBold) ||
    /(?:bold|black|heavy|semibold|semi-bold|demibold|demi|extrabold|ultrabold|[-_,]bd\b|[-_,]b\b|[-_,]bi\b|[-_,]w?700\b)/i.test(
      combined
    );
  const isItalic =
    Boolean(loadedMeta?.isItalic) ||
    /(?:italic|oblique|[-_,]it\b|[-_,]i\b|[-_,]bi\b)/i.test(combined);

  // Extract a clean named font family when available (skip PDF.js synthetic IDs like g_d0_f1)
  const candidates = [
    loadedMeta?.name,
    loadedMeta?.fallbackName,
    loadedMeta?.loadedName,
    fontName,
    styleFontFamily,
  ];
  let resolvedFamily: string | undefined;

  for (let i = 0; i < candidates.length; i++) {
    const raw = candidates[i];
    if (!raw || typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;

    // Ignore PDF.js internal synthetic font object identifiers
    if (/^(?:g_d\d+_f\d+|g_font_|f\d+|font_\d+)$/i.test(trimmed)) continue;

    // Strip 6-letter PDF subset prefix (e.g. "ABCDEE+Arial-BoldMT")
    const withoutSubset = trimmed.replace(/^[A-Z]{6}\+/, '');
    const lower = withoutSubset.toLowerCase();

    if (/courier|consolas|monaco|menlo|lucida\s*console|dejavu\s*sans\s*mono|mono/.test(lower)) {
      if (lower.includes('consolas')) {
        resolvedFamily = 'Consolas, monospace';
      } else if (lower.includes('courier')) {
        resolvedFamily = '"Courier New", Courier, monospace';
      } else {
        resolvedFamily = 'monospace';
      }
      break;
    }
    if (/times\s*new\s*roman|timesnewroman|\btimes\b/.test(lower)) {
      resolvedFamily = '"Times New Roman", Times, serif';
      break;
    }
    if (/cambria/.test(lower)) {
      resolvedFamily = 'Cambria, Georgia, serif';
      break;
    }
    if (/georgia/.test(lower)) {
      resolvedFamily = 'Georgia, serif';
      break;
    }
    if (/garamond/.test(lower)) {
      resolvedFamily = 'Garamond, serif';
      break;
    }
    if (/calibri/.test(lower)) {
      resolvedFamily = 'Calibri, Arial, sans-serif';
      break;
    }
    if (/arial/.test(lower)) {
      resolvedFamily = 'Arial, Helvetica, sans-serif';
      break;
    }
    if (/helvetica/.test(lower)) {
      resolvedFamily = 'Helvetica, Arial, sans-serif';
      break;
    }
    if (/verdana/.test(lower)) {
      resolvedFamily = 'Verdana, sans-serif';
      break;
    }
    if (/tahoma/.test(lower)) {
      resolvedFamily = 'Tahoma, sans-serif';
      break;
    }
    if (/segoe\s*ui|segoeui/.test(lower)) {
      resolvedFamily = '"Segoe UI", Arial, sans-serif';
      break;
    }
    if (/trebuchet/.test(lower)) {
      resolvedFamily = '"Trebuchet MS", sans-serif';
      break;
    }
    if (/roboto/.test(lower)) {
      resolvedFamily = 'Roboto, Arial, sans-serif';
      break;
    }
    if (/inter\b/.test(lower)) {
      resolvedFamily = 'Inter, Arial, sans-serif';
      break;
    }

    const generic = normalizeGenericFontFamily(withoutSubset);
    if (generic) {
      resolvedFamily = generic;
      break;
    }
  }

  if (!resolvedFamily) {
    resolvedFamily = normalizeGenericFontFamily(styleFontFamily);
  }

  return {
    fontFamily: resolvedFamily,
    isBold,
    isItalic,
  };
}

/**
 * Extracts viewport + text content from a PDFPageProxy into plain UniversalTextItem[]
 * and optionally stores it in the hub when (tabId, revision) are provided.
 */
export async function buildPageUniversalData(
  pageProxy: PDFPageProxy,
  pageNumber: number,
  tabId?: string,
  revision?: number
): Promise<PageUniversalData> {
  const baseVp = pageProxy.getViewport({ scale: 1 });
  const pageW = baseVp.width;
  const pageH = baseVp.height;
  const rotation = pageProxy.rotate || 0;

  let textContent: Awaited<ReturnType<PDFPageProxy['getTextContent']>> | null = null;
  try {
    textContent = await pageProxy.getTextContent();
  } catch {
    textContent = null;
  }

  let textStyles: Record<string, UniversalTextStyle> | undefined;
  if (textContent?.styles && typeof textContent.styles === 'object') {
    const compact: Record<string, UniversalTextStyle> = {};
    let hasAny = false;
    for (const [fontKey, styleVal] of Object.entries(textContent.styles)) {
      if (!styleVal || typeof styleVal !== 'object') continue;
      compact[fontKey] = {
        fontFamily: typeof styleVal.fontFamily === 'string' ? styleVal.fontFamily : undefined,
        ascent: typeof styleVal.ascent === 'number' ? styleVal.ascent : undefined,
        descent: typeof styleVal.descent === 'number' ? styleVal.descent : undefined,
      };
      hasAny = true;
    }
    if (hasAny) {
      textStyles = compact;
    }
  }

  const fontMetaCache = new Map<string, ParsedPdfFontMeta>();
  const getFontMeta = (fontName: string): ParsedPdfFontMeta => {
    const cached = fontMetaCache.get(fontName);
    if (cached) return cached;
    const styleFamily = textStyles?.[fontName]?.fontFamily;
    const loadedMeta = getLoadedFontObjMeta(pageProxy, fontName);
    const meta = parsePdfFontMetadata(fontName, styleFamily, loadedMeta);
    fontMetaCache.set(fontName, meta);
    return meta;
  };

  const textItems: UniversalTextItem[] = [];
  let nativeCharCount = 0;

  if (textContent && Array.isArray(textContent.items)) {
    for (let i = 0; i < textContent.items.length; i++) {
      const item = textContent.items[i];
      if (!item || typeof item !== 'object' || !('str' in item) || typeof item.str !== 'string') {
        continue;
      }
      const str = item.str;
      if (!str) continue;

      const rawTransform = Array.isArray(item.transform) && item.transform.length >= 6
        ? [
            Number(item.transform[0]) || 0,
            Number(item.transform[1]) || 0,
            Number(item.transform[2]) || 0,
            Number(item.transform[3]) || 0,
            Number(item.transform[4]) || 0,
            Number(item.transform[5]) || 0,
          ]
        : [1, 0, 0, 1, 0, 0];

      const tx = pdfjsLib.Util.transform(baseVp.transform, rawTransform);
      const x = tx[4];
      const y = tx[5];
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;

      const scaleX = Math.hypot(tx[0], tx[1]);
      const scaleY = Math.hypot(tx[2], tx[3]);
      const fontSizePt = scaleY > 0.2 ? scaleY : scaleX;
      const height = Math.max(4, scaleY || scaleX || 10);
      const angleDegRaw = (Math.atan2(tx[1], tx[0]) * 180) / Math.PI;
      const angleDeg = Number.isFinite(angleDegRaw) ? angleDegRaw : 0;

      const rawWidth =
        typeof item.width === 'number' && Number.isFinite(item.width) && item.width > 0
          ? item.width
          : 0;
      const origScaleX = Math.hypot(rawTransform[0], rawTransform[1]);
      const ratio = origScaleX > 0 ? scaleX / origScaleX : 1;
      const safeRatio = Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
      const width =
        rawWidth > 0 ? rawWidth * safeRatio : str.length * Math.max(4, fontSizePt) * 0.52;

      const trimmedLen = str.replace(/\s+/g, '').length;
      nativeCharCount += trimmedLen;

      const fontName = typeof item.fontName === 'string' ? item.fontName : '';
      const fontMeta = getFontMeta(fontName);

      textItems.push({
        str,
        strLower: str.toLowerCase(),
        x,
        y,
        width,
        height,
        fontSizePt: Number.isFinite(fontSizePt) ? fontSizePt : 10,
        angleDeg,
        fontName,
        hasEOL: Boolean('hasEOL' in item && item.hasEOL),
        transform: rawTransform,
        rawWidth,
        streamIndex: textItems.length,
        ...(fontMeta.fontFamily ? { fontFamily: fontMeta.fontFamily } : {}),
        isBold: fontMeta.isBold,
        isItalic: fontMeta.isItalic,
      });
    }
  }

  const cachedVerticalLines =
    tabId !== undefined && revision !== undefined
      ? verticalLinesByPage.get(makePageKey(tabId, revision, pageNumber))
      : undefined;
  const { items: orderedTextItems, segmented } = normalizePageTextItemsReadingOrder(
    textItems,
    pageW,
    pageH,
    cachedVerticalLines
  );

  const data: PageUniversalData = {
    pageNumber,
    width: pageW,
    height: pageH,
    rotation,
    nativeCharCount,
    hasNativeText: nativeCharCount >= NATIVE_TEXT_CHAR_THRESHOLD,
    textItems: orderedTextItems,
    textStyles,
    colorsHydrated: false,
    layoutSegmented: segmented,
    layoutVerticalFingerprint: computeVerticalLinesFingerprint(cachedVerticalLines),
  };

  if (tabId !== undefined && revision !== undefined) {
    storePageUniversalData(tabId, revision, data);
  }

  return data;
}

/**
 * Lightweight PDFDataRangeTransport backed directly by the existing in-memory
 * Uint8Array so PDF.js Worker 2 reads only the XRef and page streams it needs
 * without ever cloning a 100+ MB PDF buffer across threads.
 */
class Uint8ArrayRangeTransport extends pdfjsLib.PDFDataRangeTransport {
  private readonly bytes: Uint8Array;
  private aborted = false;

  constructor(pdfBytes: Uint8Array) {
    super(pdfBytes.byteLength, null);
    this.bytes = pdfBytes;
  }

  public override requestDataRange(begin: number, end: number): void {
    queueMicrotask(() => {
      if (this.aborted) return;
      const total = this.bytes.byteLength;
      const safeBegin = Math.max(0, Math.min(begin, total));
      const safeEnd = Math.max(safeBegin, Math.min(end, total));
      // Copy ONLY the requested byte range (typically ~64KB) so PDF.js can safely
      // transfer the chunk's ArrayBuffer without detaching the shared main pdfBytes.
      const chunk = this.bytes.slice(safeBegin, safeEnd);
      try {
        this.onDataRange(safeBegin, chunk);
      } catch {
        // Ignore if worker transport was closed concurrently
      }
    });
  }

  public override abort(): void {
    this.aborted = true;
  }
}

/**
 * Spawns an ephemeral, isolated PDF.js Worker 2 to index text & viewports for all
 * pages in parallel batches of 6, completely independent of Worker 1's canvas rendering.
 * Calls page.cleanup() on every page and destroys both the document and worker in a
 * finally block so Worker 2's RAM drops to 0 MB immediately upon completion or abort.
 */
export function startUniversalIndexPass(options: StartUniversalIndexPassOptions): () => void {
  const { tabId, revision, pdfBytes, numPages, onBatchReady, onComplete } = options;

  if (!tabId || numPages <= 0) {
    return () => {};
  }

  const docKey = makeDocKey(tabId, revision);
  const desktop = getDesktopBridge();
  if (
    desktop?.extractPageText &&
    (pageRenderCache.isPdfiumAvailable() ||
      pageRenderCache.isPdfiumDocRegistered(tabId, revision) ||
      Boolean(desktop.openPdfDiskFast || desktop.renderPageRgba))
  ) {
    const currentActive = activePassByTab.get(tabId);
    if (currentActive) {
      currentActive.controller.abort();
      activePassByTab.delete(tabId);
    }
    progressByDoc.set(docKey, { totalPages: numPages, isIndexing: false });
    notifyDocSubscribers(tabId, revision);
    onComplete?.();
    return () => {};
  }

  if (!pdfBytes || pdfBytes.byteLength === 0) {
    return () => {};
  }

  const existingMap = getOrCreateDocMap(tabId, revision);

  // If every page 1..numPages is already indexed for this (tabId, revision), finish immediately
  if (existingMap.size >= numPages) {
    let allPresent = true;
    for (let p = 1; p <= numPages; p++) {
      if (!existingMap.has(p)) {
        allPresent = false;
        break;
      }
    }
    if (allPresent) {
      progressByDoc.set(docKey, { totalPages: numPages, isIndexing: false });
      notifyDocSubscribers(tabId, revision);
      onComplete?.();
      return () => {};
    }
  }

  // If the exact same (tabId, revision) pass is already actively running, do not restart it
  const currentActive = activePassByTab.get(tabId);
  if (currentActive && currentActive.revision === revision && !currentActive.controller.signal.aborted) {
    return () => {
      if (activePassByTab.get(tabId)?.controller === currentActive.controller) {
        currentActive.controller.abort();
        activePassByTab.delete(tabId);
      }
    };
  }

  // Abort any previous Worker 2 pass for this tabId (e.g. stale revision)
  if (currentActive) {
    currentActive.controller.abort();
    activePassByTab.delete(tabId);
  }

  const controller = new AbortController();
  const { signal } = controller;
  activePassByTab.set(tabId, { revision, controller });
  progressByDoc.set(docKey, { totalPages: numPages, isIndexing: true });
  notifyDocSubscribers(tabId, revision);

  const runPass = async () => {
    let worker: pdfjsLib.PDFWorker | null = null;
    let workerDoc: PDFDocumentProxy | null = null;
    let loadingTask: ReturnType<typeof pdfjsLib.getDocument> | null = null;
    let transport: Uint8ArrayRangeTransport | null = null;

    const onAbort = () => {
      try {
        transport?.abort();
      } catch {
        // ignore
      }
      try {
        void loadingTask?.destroy();
      } catch {
        // ignore
      }
    };
    signal.addEventListener('abort', onAbort, { once: true });

    try {
      worker = pdfjsLib.PDFWorker.create({ name: 'hezpdf-text-indexer' });
      if (signal.aborted) return;

      // Primary path: zero-clone PDFDataRangeTransport over existing pdfBytes
      try {
        transport = new Uint8ArrayRangeTransport(pdfBytes);
        loadingTask = pdfjsLib.getDocument({
          range: transport,
          worker,
          disableAutoFetch: true,
          disableStream: true,
          isEvalSupported: false,
        } as Parameters<typeof pdfjsLib.getDocument>[0]);
        workerDoc = await loadingTask.promise;
      } catch (rangeErr) {
        if (signal.aborted) return;
        try {
          transport?.abort();
          await loadingTask?.destroy();
        } catch {
          // ignore cleanup errors before fallback
        }
        transport = null;
        loadingTask = null;

        // Fallback only for malformed PDFs whose XRef/stream rejects range transport
        if (rangeErr) {
          loadingTask = pdfjsLib.getDocument({
            data: pdfBytes.slice(),
            worker,
            disableAutoFetch: true,
            disableStream: true,
            isEvalSupported: false,
          } as Parameters<typeof pdfjsLib.getDocument>[0]);
          workerDoc = await loadingTask.promise;
        }
      }

      if (signal.aborted || !workerDoc) return;

      const total = Math.min(numPages, workerDoc.numPages);
      const docMap = getOrCreateDocMap(tabId, revision);
      let pendingBatchPages: number[] = [];
      let lastNotifyAt = 0;

      const flushNotifications = (force: boolean) => {
        if (signal.aborted) return;
        if (pendingBatchPages.length === 0 && !force) return;
        const now = performance.now();
        if (!force && now - lastNotifyAt < UI_NOTIFY_THROTTLE_MS) return;
        const batchToEmit = pendingBatchPages;
        pendingBatchPages = [];
        lastNotifyAt = now;
        notifyDocSubscribers(tabId, revision);
        if (batchToEmit.length > 0) {
          try {
            onBatchReady?.(batchToEmit);
          } catch {
            // Isolate callback errors
          }
        }
      };

      for (let start = 1; start <= total; start += WORKER2_BATCH_SIZE) {
        if (signal.aborted) break;

        const batchTargets: number[] = [];
        for (let p = start; p < start + WORKER2_BATCH_SIZE && p <= total; p++) {
          if (!docMap.has(p)) {
            batchTargets.push(p);
          }
        }

        if (batchTargets.length === 0) continue;

        const completedInBatch = await Promise.all(
          batchTargets.map(async (pageNum): Promise<number | null> => {
            if (signal.aborted || !workerDoc) return null;
            let page: PDFPageProxy | null = null;
            try {
              page = await workerDoc.getPage(pageNum);
              if (signal.aborted) return null;
              await buildPageUniversalData(page, pageNum, tabId, revision);
              return pageNum;
            } catch {
              return null;
            } finally {
              if (page) {
                try {
                  page.cleanup();
                } catch {
                  // ignore
                }
              }
            }
          })
        );

        if (signal.aborted) break;

        for (let i = 0; i < completedInBatch.length; i++) {
          const donePage = completedInBatch[i];
          if (donePage !== null) {
            pendingBatchPages.push(donePage);
          }
        }

        flushNotifications(false);
      }

      if (!signal.aborted) {
        flushNotifications(true);
      }
    } catch {
      // Non-fatal: individual consumers still fall back seamlessly to Worker 1 pdfDoc
    } finally {
      signal.removeEventListener('abort', onAbort);

      if (activePassByTab.get(tabId)?.controller === controller) {
        activePassByTab.delete(tabId);
      }

      const currentProgress = progressByDoc.get(docKey);
      if (currentProgress) {
        progressByDoc.set(docKey, { totalPages: currentProgress.totalPages, isIndexing: false });
      }

      try {
        transport?.abort();
      } catch {
        // ignore
      }
      try {
        const destroyableDoc = workerDoc as (PDFDocumentProxy & { destroy?: () => Promise<void> }) | null;
        if (destroyableDoc && typeof destroyableDoc.destroy === 'function') {
          await destroyableDoc.destroy();
        } else if (loadingTask) {
          await loadingTask.destroy();
        }
      } catch {
        // ignore
      }
      try {
        worker?.destroy();
      } catch {
        // ignore
      }

      notifyDocSubscribers(tabId, revision);
      if (!signal.aborted) {
        try {
          onComplete?.();
        } catch {
          // ignore
        }
      }
    }
  };

  void runPass();

  return () => {
    if (activePassByTab.get(tabId)?.controller === controller) {
      activePassByTab.delete(tabId);
    }
    controller.abort();
  };
}

function detectHasImagesInOperatorList(opList: PDFOperatorListResult | null): boolean {
  if (!opList || !Array.isArray(opList.fnArray)) return false;
  const { OPS } = pdfjsLib;
  const fnArray = opList.fnArray;
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    if (
      fn === OPS.paintImageXObject ||
      fn === OPS.paintImageXObjectRepeat ||
      fn === OPS.paintInlineImageXObject ||
      fn === OPS.paintImageMaskXObject ||
      fn === OPS.paintImageMaskXObjectGroup ||
      fn === OPS.paintImageMaskXObjectRepeat
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Deduplicates concurrent in-flight pageProxy.getOperatorList() calls for the same
 * (tabId, revision, pageNumber), records compact boolean `hasImages` in RAM, and
 * drops the raw operator list promise immediately upon resolution so giant
 * fnArray/argsArray buffers are never retained permanently in RAM.
 */
export function getSharedOperatorList(
  tabId: string,
  revision: number,
  pageNumber: number,
  pageProxy: PDFPageProxy
): Promise<PDFOperatorListResult | null> {
  const key = makePageKey(tabId, revision, pageNumber);
  const existing = inFlightOpLists.get(key);
  if (existing) {
    return existing;
  }

  const promise = pageProxy
    .getOperatorList()
    .then((opList) => {
      hasImagesByPage.set(key, detectHasImagesInOperatorList(opList));
      return opList;
    })
    .catch(() => null)
    .finally(() => {
      if (inFlightOpLists.get(key) === promise) {
        inFlightOpLists.delete(key);
      }
    });

  inFlightOpLists.set(key, promise);
  return promise;
}

export function getCachedPageHasImages(
  tabId: string,
  revision: number,
  pageNumber: number
): boolean | undefined {
  return hasImagesByPage.get(makePageKey(tabId, revision, pageNumber));
}

export function setCachedPageHasImages(
  tabId: string,
  revision: number,
  pageNumber: number,
  hasImages: boolean
): void {
  hasImagesByPage.set(makePageKey(tabId, revision, pageNumber), Boolean(hasImages));
}

function rgbBytesToHexOrUndefined(r: number, g: number, b: number): string | undefined {
  const cr = Math.max(0, Math.min(255, Math.round(r)));
  const cg = Math.max(0, Math.min(255, Math.round(g)));
  const cb = Math.max(0, Math.min(255, Math.round(b)));
  // Leave default black / near-black text as undefined
  if (cr <= 12 && cg <= 12 && cb <= 12) return undefined;
  const toHex = (v: number) => v.toString(16).padStart(2, '0').toUpperCase();
  return `#${toHex(cr)}${toHex(cg)}${toHex(cb)}`;
}

function parseColorStringOrUndefined(raw: string): string | undefined {
  const s = raw.trim();
  if (!s || s.toLowerCase() === 'transparent') return undefined;
  const hex6 = /^#([0-9a-f]{6})$/i.exec(s);
  if (hex6) {
    const num = parseInt(hex6[1], 16);
    return rgbBytesToHexOrUndefined((num >> 16) & 0xff, (num >> 8) & 0xff, num & 0xff);
  }
  const hex3 = /^#([0-9a-f]{3})$/i.exec(s);
  if (hex3) {
    const r = parseInt(hex3[1][0] + hex3[1][0], 16);
    const g = parseInt(hex3[1][1] + hex3[1][1], 16);
    const b = parseInt(hex3[1][2] + hex3[1][2], 16);
    return rgbBytesToHexOrUndefined(r, g, b);
  }
  const rgbMatch = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(s);
  if (rgbMatch) {
    return rgbBytesToHexOrUndefined(
      Number(rgbMatch[1]),
      Number(rgbMatch[2]),
      Number(rgbMatch[3])
    );
  }
  return undefined;
}

function parseFillRGBColorArgs(args: unknown): string | undefined {
  if (!args) return undefined;
  if (typeof args === 'string') return parseColorStringOrUndefined(args);
  if (!Array.isArray(args) || args.length === 0) return undefined;

  const first = args[0];
  if (typeof first === 'string') {
    return parseColorStringOrUndefined(first);
  }

  let r: number;
  let g: number;
  let b: number;
  if (
    first &&
    typeof first === 'object' &&
    'length' in first &&
    Number((first as ArrayLike<number>).length) >= 3
  ) {
    const arr = first as ArrayLike<number>;
    r = Number(arr[0]);
    g = Number(arr[1]);
    b = Number(arr[2]);
  } else if (args.length >= 3) {
    r = Number(args[0]);
    g = Number(args[1]);
    b = Number(args[2]);
  } else {
    return undefined;
  }

  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return undefined;
  // Detect 0..1 normalized floats vs 0..255 integers
  const maxVal = Math.max(r, g, b);
  const hasFraction =
    (r > 0 && r < 1) || (g > 0 && g < 1) || (b > 0 && b < 1);
  if (maxVal <= 1 && (hasFraction || maxVal === 1)) {
    return rgbBytesToHexOrUndefined(r * 255, g * 255, b * 255);
  }
  return rgbBytesToHexOrUndefined(r, g, b);
}

function parseFillGrayArgs(args: unknown): string | undefined {
  if (!Array.isArray(args) || args.length === 0) return undefined;
  const g = Number(args[0]);
  if (!Number.isFinite(g)) return undefined;
  const v = g <= 1 ? g * 255 : g;
  return rgbBytesToHexOrUndefined(v, v, v);
}

function parseFillCMYKArgs(args: unknown): string | undefined {
  if (!Array.isArray(args) || args.length < 4) return undefined;
  const c = Number(args[0]);
  const m = Number(args[1]);
  const y = Number(args[2]);
  const k = Number(args[3]);
  if (![c, m, y, k].every(Number.isFinite)) return undefined;
  const r = 255 * (1 - c) * (1 - k);
  const g = 255 * (1 - m) * (1 - k);
  const b = 255 * (1 - y) * (1 - k);
  return rgbBytesToHexOrUndefined(r, g, b);
}

function extractUnicodeFromShowTextArgs(args: unknown): string {
  if (!Array.isArray(args) || args.length === 0) return '';
  const glyphs = args[0];
  if (typeof glyphs === 'string') return glyphs;
  if (!Array.isArray(glyphs)) return '';
  let out = '';
  for (let i = 0; i < glyphs.length; i++) {
    const g = glyphs[i];
    if (!g) continue;
    if (typeof g === 'string') {
      out += g;
    } else if (typeof g === 'object' && 'unicode' in g && typeof (g as { unicode?: unknown }).unicode === 'string') {
      out += (g as { unicode: string }).unicode;
    }
  }
  return out;
}

/**
 * On-demand, cached text color (and loaded font metadata) hydrator for a page's
 * UniversalTextItem[] in pageDataHub. Inspects the page's operator list once per
 * (tabId, revision, pageNumber), tracks graphics-state fill colors across
 * OPS.save/restore and color-setting operators, matches colors onto cached
 * UniversalTextItem entries, and caches colorsHydrated = true.
 */
export async function ensurePageTextColors(
  page: PDFPageProxy,
  tabId: string,
  revision: number,
  pageNumber: number
): Promise<UniversalTextItem[]> {
  let pageData = getPageUniversalData(tabId, revision, pageNumber);
  if (pageData?.colorsHydrated) {
    return pageData.textItems;
  }

  if (!pageData) {
    pageData = await buildPageUniversalData(page, pageNumber, tabId, revision);
  }

  if (pageData.textItems.length === 0) {
    pageData.colorsHydrated = true;
    return pageData.textItems;
  }

  const opList = await getSharedOperatorList(tabId, revision, pageNumber, page);
  if (!opList || !Array.isArray(opList.fnArray)) {
    pageData.colorsHydrated = true;
    return pageData.textItems;
  }

  const { OPS } = pdfjsLib;
  const fnArray = opList.fnArray;
  const argsArray = Array.isArray(opList.argsArray) ? opList.argsArray : [];

  const colorStack: Array<string | undefined> = [];
  const renderingModeStack: number[] = [];
  let currentFillColor: string | undefined = undefined;
  let currentRenderingMode = 0;

  const opChars: Array<{ ch: string; color: string | undefined; isFauxBold: boolean }> = [];
  const textOpEntries: Array<{ color: string | undefined; isFauxBold: boolean }> = [];

  const setFillTransparentOp = (OPS as Record<string, number>).setFillTransparent;

  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i];

    if (fn === OPS.save) {
      colorStack.push(currentFillColor);
      renderingModeStack.push(currentRenderingMode);
    } else if (fn === OPS.restore) {
      if (colorStack.length > 0) {
        currentFillColor = colorStack.pop();
      }
      if (renderingModeStack.length > 0) {
        currentRenderingMode = renderingModeStack.pop() ?? 0;
      }
    } else if (fn === OPS.setFillRGBColor) {
      currentFillColor = parseFillRGBColorArgs(args);
    } else if (fn === OPS.setFillGray) {
      currentFillColor = parseFillGrayArgs(args);
    } else if (fn === OPS.setFillCMYKColor) {
      currentFillColor = parseFillCMYKArgs(args);
    } else if (setFillTransparentOp !== undefined && fn === setFillTransparentOp) {
      currentFillColor = undefined;
    } else if (fn === OPS.setTextRenderingMode) {
      if (Array.isArray(args) && args.length > 0) {
        const modeVal = Number(args[0]);
        if (Number.isFinite(modeVal)) {
          currentRenderingMode = modeVal;
        }
      }
    } else if (
      fn === OPS.showText ||
      fn === OPS.showSpacedText ||
      fn === OPS.nextLineShowText ||
      fn === OPS.nextLineSetSpacingShowText
    ) {
      const isFauxBold = currentRenderingMode === 2;
      textOpEntries.push({ color: currentFillColor, isFauxBold });
      const rawText = extractUnicodeFromShowTextArgs(args);
      if (rawText) {
        for (let c = 0; c < rawText.length; c++) {
          const ch = rawText[c];
          if (!/\s/.test(ch)) {
            opChars.push({ ch, color: currentFillColor, isFauxBold });
          }
        }
      }
    }
  }

  // Refresh fontFamily/isBold/isItalic from commonObjs now that getOperatorList() has loaded fonts
  const refreshedFontCache = new Map<string, ParsedPdfFontMeta>();
  const getRefreshedFontMeta = (fontName: string): ParsedPdfFontMeta | null => {
    if (!fontName) return null;
    if (refreshedFontCache.has(fontName)) {
      return refreshedFontCache.get(fontName) || null;
    }
    const loadedMeta = getLoadedFontObjMeta(page, fontName);
    if (!loadedMeta) {
      refreshedFontCache.set(fontName, { isBold: false, isItalic: false });
      return null;
    }
    const styleFamily = pageData?.textStyles?.[fontName]?.fontFamily;
    const meta = parsePdfFontMetadata(fontName, styleFamily, loadedMeta);
    refreshedFontCache.set(fontName, meta);
    return meta;
  };

  // Align operator-list colors & faux-bold rendering mode onto pageData.textItems
  // Always walk in original PDF content-stream order when items were reordered into reading order.
  let charCursor = 0;
  const useCharAlignment = opChars.length > 0;
  const streamOrderedItems = pageData.layoutSegmented
    ? [...pageData.textItems].sort((a, b) => (a.streamIndex ?? 0) - (b.streamIndex ?? 0))
    : pageData.textItems;

  for (let i = 0; i < streamOrderedItems.length; i++) {
    const item = streamOrderedItems[i];

    // Enrich font metadata now that commonObjs holds loaded font descriptors & flags
    if (item.fontName) {
      const refreshed = getRefreshedFontMeta(item.fontName);
      if (refreshed && (refreshed.fontFamily || refreshed.isBold || refreshed.isItalic)) {
        if (refreshed.fontFamily) item.fontFamily = refreshed.fontFamily;
        if (refreshed.isBold) item.isBold = true;
        if (refreshed.isItalic) item.isItalic = true;
      }
    }

    if (useCharAlignment) {
      const stripped = item.str.replace(/\s+/g, '');
      if (stripped.length === 0) continue;

      const colorCounts = new Map<string, number>();
      let blackCount = 0;
      let fauxBoldCount = 0;
      let matched = 0;

      for (let k = 0; k < stripped.length; k++) {
        const targetCh = stripped[k];
        const maxLookahead = Math.min(opChars.length, charCursor + 64);
        let foundIdx = -1;
        for (let probe = charCursor; probe < maxLookahead; probe++) {
          if (opChars[probe].ch === targetCh) {
            foundIdx = probe;
            break;
          }
        }
        if (foundIdx >= 0) {
          const entry = opChars[foundIdx];
          if (entry.color) {
            colorCounts.set(entry.color, (colorCounts.get(entry.color) || 0) + 1);
          } else {
            blackCount++;
          }
          if (entry.isFauxBold) {
            fauxBoldCount++;
          }
          charCursor = foundIdx + 1;
          matched++;
        }
      }

      if (matched > 0) {
        let bestColor: string | undefined = undefined;
        let bestCount = blackCount;
        for (const [col, cnt] of colorCounts.entries()) {
          if (cnt > bestCount) {
            bestCount = cnt;
            bestColor = col;
          }
        }
        item.color = bestColor;
        if (fauxBoldCount >= matched * 0.5) {
          item.isBold = true;
        }
      }
    } else if (i < textOpEntries.length) {
      item.color = textOpEntries[i].color;
      if (textOpEntries[i].isFauxBold) {
        item.isBold = true;
      }
    }
  }

  pageData.colorsHydrated = true;
  return pageData.textItems;
}

export function getPageUniversalData(
  tabId: string,
  revision: number,
  pageNumber: number
): PageUniversalData | undefined {
  return pageCacheByDoc.get(makeDocKey(tabId, revision))?.get(pageNumber);
}

export function getAllPageUniversalData(
  tabId: string,
  revision: number
): Map<number, PageUniversalData> | undefined {
  return pageCacheByDoc.get(makeDocKey(tabId, revision));
}

export function getPageDataHubProgress(tabId: string, revision: number): PageDataHubProgress {
  const docKey = makeDocKey(tabId, revision);
  const map = pageCacheByDoc.get(docKey);
  const prog = progressByDoc.get(docKey);
  return {
    indexedCount: map ? map.size : 0,
    totalPages: prog ? prog.totalPages : 0,
    isIndexing: Boolean(prog?.isIndexing),
  };
}

export function subscribePageDataHub(
  tabId: string,
  revision: number,
  listener: () => void
): () => void {
  const key = makeDocKey(tabId, revision);
  let set = subscribersByDoc.get(key);
  if (!set) {
    set = new Set<() => void>();
    subscribersByDoc.set(key, set);
  }
  set.add(listener);
  return () => {
    const cur = subscribersByDoc.get(key);
    if (!cur) return;
    cur.delete(listener);
    if (cur.size === 0) {
      subscribersByDoc.delete(key);
    }
  };
}

export function clearPageDataHubTab(tabId: string): void {
  const active = activePassByTab.get(tabId);
  if (active) {
    active.controller.abort();
    activePassByTab.delete(tabId);
  }

  const prefix = `${tabId}:`;
  for (const key of Array.from(pageCacheByDoc.keys())) {
    if (key.startsWith(prefix)) pageCacheByDoc.delete(key);
  }
  for (const key of Array.from(progressByDoc.keys())) {
    if (key.startsWith(prefix)) progressByDoc.delete(key);
  }
  for (const key of Array.from(subscribersByDoc.keys())) {
    if (key.startsWith(prefix)) subscribersByDoc.delete(key);
  }
  for (const key of Array.from(inFlightOpLists.keys())) {
    if (key.startsWith(prefix)) inFlightOpLists.delete(key);
  }
  for (const key of Array.from(inFlightDesktopText.keys())) {
    if (key.startsWith(prefix)) inFlightDesktopText.delete(key);
  }
  for (const key of Array.from(hasImagesByPage.keys())) {
    if (key.startsWith(prefix)) hasImagesByPage.delete(key);
  }
  for (const key of Array.from(verticalLinesByPage.keys())) {
    if (key.startsWith(prefix)) verticalLinesByPage.delete(key);
  }
  for (const key of Array.from(pageLinksByPage.keys())) {
    if (key.startsWith(prefix)) pageLinksByPage.delete(key);
  }
  for (const key of Array.from(inFlightDesktopLinks.keys())) {
    if (key.startsWith(prefix)) inFlightDesktopLinks.delete(key);
  }
}

export function clearPageDataHubRevision(tabId: string, keepRevision: number): void {
  const active = activePassByTab.get(tabId);
  if (active && active.revision !== keepRevision) {
    active.controller.abort();
    activePassByTab.delete(tabId);
  }

  const prefix = `${tabId}:`;
  const keepDocKey = makeDocKey(tabId, keepRevision);
  const keepPagePrefix = `${keepDocKey}:`;

  for (const key of Array.from(pageCacheByDoc.keys())) {
    if (key.startsWith(prefix) && key !== keepDocKey) pageCacheByDoc.delete(key);
  }
  for (const key of Array.from(progressByDoc.keys())) {
    if (key.startsWith(prefix) && key !== keepDocKey) progressByDoc.delete(key);
  }
  for (const key of Array.from(subscribersByDoc.keys())) {
    if (key.startsWith(prefix) && key !== keepDocKey) subscribersByDoc.delete(key);
  }
  for (const key of Array.from(inFlightOpLists.keys())) {
    if (key.startsWith(prefix) && !key.startsWith(keepPagePrefix)) inFlightOpLists.delete(key);
  }
  for (const key of Array.from(inFlightDesktopText.keys())) {
    if (key.startsWith(prefix) && !key.startsWith(keepPagePrefix)) inFlightDesktopText.delete(key);
  }
  for (const key of Array.from(hasImagesByPage.keys())) {
    if (key.startsWith(prefix) && !key.startsWith(keepPagePrefix)) hasImagesByPage.delete(key);
  }
  for (const key of Array.from(verticalLinesByPage.keys())) {
    if (key.startsWith(prefix) && !key.startsWith(keepPagePrefix)) verticalLinesByPage.delete(key);
  }
  for (const key of Array.from(pageLinksByPage.keys())) {
    if (key.startsWith(prefix) && !key.startsWith(keepPagePrefix)) pageLinksByPage.delete(key);
  }
  for (const key of Array.from(inFlightDesktopLinks.keys())) {
    if (key.startsWith(prefix) && !key.startsWith(keepPagePrefix)) inFlightDesktopLinks.delete(key);
  }
}

function estimatePageUniversalDataBytes(page: PageUniversalData): number {
  const stylesCount = page.textStyles ? Object.keys(page.textStyles).length : 0;
  return 256 + page.textItems.length * 240 + page.nativeCharCount * 4 + stylesCount * 96;
}

/**
 * Returns a fast approximate RAM byte estimate of all cached PageUniversalData
 * text items across all open tabs.
 */
export function getPageDataHubMemoryBytes(): number {
  let totalBytes = 0;
  for (const docMap of pageCacheByDoc.values()) {
    for (const page of docMap.values()) {
      totalBytes += estimatePageUniversalDataBytes(page);
    }
  }
  return totalBytes;
}

/**
 * Evicts cached PageUniversalData text items for all non-active tabs when total
 * tab RAM exceeds the user's target. Data is cleanly re-indexed on demand if the
 * user switches back to an evicted tab.
 */
export function evictInactivePageDataHubTabs(activeTabId: string | null): number {
  let freedBytes = 0;
  const activePrefix = activeTabId ? `${activeTabId}:` : null;

  for (const [docKey, docMap] of Array.from(pageCacheByDoc.entries())) {
    if (activePrefix && docKey.startsWith(activePrefix)) continue;
    for (const page of docMap.values()) {
      freedBytes += estimatePageUniversalDataBytes(page);
    }
    pageCacheByDoc.delete(docKey);
    progressByDoc.delete(docKey);

    const colonIdx = docKey.indexOf(':');
    const tabId = colonIdx > 0 ? docKey.slice(0, colonIdx) : docKey;
    const activePass = activePassByTab.get(tabId);
    if (activePass) {
      activePass.controller.abort();
      activePassByTab.delete(tabId);
    }

    const pagePrefix = `${docKey}:`;
    for (const key of Array.from(inFlightOpLists.keys())) {
      if (key.startsWith(pagePrefix)) inFlightOpLists.delete(key);
    }
    for (const key of Array.from(inFlightDesktopText.keys())) {
      if (key.startsWith(pagePrefix)) inFlightDesktopText.delete(key);
    }
    for (const key of Array.from(hasImagesByPage.keys())) {
      if (key.startsWith(pagePrefix)) hasImagesByPage.delete(key);
    }
    for (const key of Array.from(verticalLinesByPage.keys())) {
      if (key.startsWith(pagePrefix)) verticalLinesByPage.delete(key);
    }
  }

  for (const key of Array.from(pageLinksByPage.keys())) {
    if (!activePrefix || !key.startsWith(activePrefix)) pageLinksByPage.delete(key);
  }
  for (const key of Array.from(inFlightDesktopLinks.keys())) {
    if (!activePrefix || !key.startsWith(activePrefix)) inFlightDesktopLinks.delete(key);
  }

  return freedBytes;
}

