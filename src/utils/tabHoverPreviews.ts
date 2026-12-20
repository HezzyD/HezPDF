import type { PDFDocumentProxy } from 'pdfjs-dist';
import { pageRenderCache, renderPageToImageBitmapViaPdfium } from './pageRenderCache';

export const TAB_PREVIEW_TARGET_WIDTH_PX = 260;
export const TAB_PREVIEW_RENDER_WIDTH_PX = 280;
export const TAB_PREVIEW_WEBP_QUALITY = 0.84;
export const TAB_PREVIEW_MIN_ASPECT = 1.15;
export const TAB_PREVIEW_MAX_ASPECT = 1.85;

export interface TabViewportMetrics {
  pageNumber: number;
  /** Normalized visible horizontal start on `pageNumber` in [0, 1] */
  vx0: number;
  /** Normalized visible vertical top on `pageNumber` in [0, 1] */
  vy0: number;
  /** Normalized visible horizontal end on `pageNumber` in [0, 1] */
  vx1: number;
  /** Normalized visible vertical bottom on `pageNumber` in [0, 1] */
  vy1: number;
  /** Sum of visible vertical page fractions across intersecting pages in the viewport */
  visiblePagesInViewport: number;
  /** Normalized height of the top-slice framing on `pageNumber`: min(1, pageAspect / R) */
  topSliceH: number;
}

export interface TabPreviewImage {
  url: string;
  width: number;
  height: number;
  pageNumber: number;
}

export interface TabViewportSnapshot {
  url: string;
  width: number;
  height: number;
  metrics: TabViewportMetrics;
  capturedAt: number;
}

export interface TabPreviewEntry {
  tabId: string;
  revision: number;
  page1Top: TabPreviewImage | null;
  currentPageTop: TabPreviewImage | null;
  viewportSnapshot: TabViewportSnapshot | null;
}

export interface EnsureTabPagePreviewParams {
  tabId: string;
  revision: number;
  pageNumber: number;
  slot: 'page1Top' | 'currentPageTop';
  viewportAspect: number;
  pdfDoc?: PDFDocumentProxy | null;
  pdfBytes?: Uint8Array | null;
  pageSizePt?: { width: number; height: number } | null;
  priority: 'idle' | 'immediate';
}

const previewStore = new Map<string, TabPreviewEntry>();
const inFlightRenders = new Map<string, Promise<TabPreviewImage | null>>();
const unavailableKeys = new Set<string>();
const subscribers = new Set<() => void>();
let storeVersion = 0;

function notifySubscribers(): void {
  storeVersion += 1;
  for (const fn of subscribers) {
    try {
      fn();
    } catch {
      // ignore subscriber errors
    }
  }
}

export function subscribeTabHoverPreviews(listener: () => void): () => void {
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
  };
}

export function getTabHoverPreviewVersion(): number {
  return storeVersion;
}

export function clampPreviewAspect(viewportWidth: number, viewportHeight: number): number {
  if (!Number.isFinite(viewportWidth) || !Number.isFinite(viewportHeight) || viewportWidth <= 0 || viewportHeight <= 0) {
    return 1.5;
  }
  const raw = viewportWidth / viewportHeight;
  return Math.max(TAB_PREVIEW_MIN_ASPECT, Math.min(TAB_PREVIEW_MAX_ASPECT, raw));
}

function clamp01(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(1, val));
}

/**
 * Returns true when the viewport framing already matches a standard full-width top-of-page view
 * so showing a duplicate preview card adds no extra information.
 */
export function isViewportRedundantWithTopSlice(
  metrics: TabViewportMetrics | null | undefined
): boolean {
  if (!metrics) return false;
  return (
    metrics.vx1 - metrics.vx0 >= 0.85 &&
    metrics.vy0 <= 0.12 &&
    metrics.visiblePagesInViewport <= 1.25 &&
    Math.abs(metrics.vy1 - metrics.topSliceH) <= 0.25
  );
}

function getOrCreateEntry(tabId: string, revision: number): TabPreviewEntry {
  const existing = previewStore.get(tabId);
  if (existing && existing.revision === revision) {
    return existing;
  }
  const fresh: TabPreviewEntry = {
    tabId,
    revision,
    page1Top: null,
    currentPageTop: null,
    viewportSnapshot: null,
  };
  previewStore.set(tabId, fresh);
  return fresh;
}

export function getTabPreviewEntry(tabId: string, revision: number): TabPreviewEntry | null {
  const entry = previewStore.get(tabId);
  if (!entry) return null;
  if (entry.revision !== revision) {
    previewStore.delete(tabId);
    return null;
  }
  return entry;
}

function clearUnavailableForTab(tabId: string): void {
  const prefix = `${tabId}::`;
  for (const k of Array.from(unavailableKeys)) {
    if (k.startsWith(prefix)) {
      unavailableKeys.delete(k);
    }
  }
}

export function evictTabPreviews(tabId: string): void {
  if (!tabId) return;
  clearUnavailableForTab(tabId);
  const deleted = previewStore.delete(tabId);
  if (deleted) {
    notifySubscribers();
  }
}

export function evictStaleTabPreviewRevision(tabId: string, currentRevision: number): void {
  if (!tabId) return;
  const existing = previewStore.get(tabId);
  if (existing && existing.revision !== currentRevision) {
    clearUnavailableForTab(tabId);
    previewStore.delete(tabId);
    notifySubscribers();
  }
}

const MAX_RETAINED_SCRATCH_DIM = 512;
let scratchCanvasA: HTMLCanvasElement | null = null;
let scratchCtxA: CanvasRenderingContext2D | null = null;
let scratchCanvasB: HTMLCanvasElement | null = null;
let scratchCtxB: CanvasRenderingContext2D | null = null;

function getTabPreviewBackingWidthPx(): number {
  const rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
  const dprScale = Math.min(2, Math.max(1.5, rawDpr));
  return Math.round(TAB_PREVIEW_TARGET_WIDTH_PX * dprScale);
}

function getScratchBuffer(
  index: 0 | 1,
  minW: number,
  minH: number
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  let canvas = index === 0 ? scratchCanvasA : scratchCanvasB;
  let ctx = index === 0 ? scratchCtxA : scratchCtxB;
  if (!canvas) {
    canvas = document.createElement('canvas');
    ctx = canvas.getContext('2d');
    if (index === 0) {
      scratchCanvasA = canvas;
      scratchCtxA = ctx;
    } else {
      scratchCanvasB = canvas;
      scratchCtxB = ctx;
    }
  }
  if (!ctx) return null;
  if (canvas.width < minW || canvas.height < minH) {
    canvas.width = Math.max(canvas.width, minW);
    canvas.height = Math.max(canvas.height, minH);
  }
  return { canvas, ctx };
}

function trimScratchCanvasesIfOversized(): void {
  if (
    scratchCanvasA &&
    (scratchCanvasA.width > MAX_RETAINED_SCRATCH_DIM ||
      scratchCanvasA.height > MAX_RETAINED_SCRATCH_DIM)
  ) {
    scratchCanvasA.width = 0;
    scratchCanvasA.height = 0;
  }
  if (
    scratchCanvasB &&
    (scratchCanvasB.width > MAX_RETAINED_SCRATCH_DIM ||
      scratchCanvasB.height > MAX_RETAINED_SCRATCH_DIM)
  ) {
    scratchCanvasB.width = 0;
    scratchCanvasB.height = 0;
  }
}

/**
 * Multi-step halving downscaler using reusable ping-pong scratch canvases so thin
 * body text on high-DPI / letter-size pages stays crisp when shrinking > 2x.
 * Falls back to a zero-overhead single-pass draw when sw <= dw * 2 && sh <= dh * 2.
 */
function drawDownscaledHighQuality(
  src: CanvasImageSource,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  dstCtx: CanvasRenderingContext2D,
  dx: number,
  dy: number,
  dw: number,
  dh: number
): void {
  if (sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0) return;

  // Zero-overhead fast path when downscale ratio is <= 2x on both axes
  if (sw <= dw * 2 && sh <= dh * 2) {
    dstCtx.imageSmoothingEnabled = true;
    dstCtx.imageSmoothingQuality = 'high';
    dstCtx.drawImage(src, sx, sy, sw, sh, dx, dy, dw, dh);
    return;
  }

  const targetMinW = Math.max(1, Math.ceil(dw));
  const targetMinH = Math.max(1, Math.ceil(dh));
  let curW = Math.max(targetMinW, Math.round(sw / 2));
  let curH = Math.max(targetMinH, Math.round(sh / 2));

  let readIdx: 0 | 1 = 0;
  const firstBuf = getScratchBuffer(readIdx, curW, curH);
  if (!firstBuf) {
    dstCtx.imageSmoothingEnabled = true;
    dstCtx.imageSmoothingQuality = 'high';
    dstCtx.drawImage(src, sx, sy, sw, sh, dx, dy, dw, dh);
    return;
  }

  firstBuf.ctx.clearRect(0, 0, curW, curH);
  firstBuf.ctx.imageSmoothingEnabled = true;
  firstBuf.ctx.imageSmoothingQuality = 'high';
  firstBuf.ctx.drawImage(src, sx, sy, sw, sh, 0, 0, curW, curH);

  while (curW > dw * 2 || curH > dh * 2) {
    const nextW = Math.max(targetMinW, Math.round(curW / 2));
    const nextH = Math.max(targetMinH, Math.round(curH / 2));
    if (nextW === curW && nextH === curH) break;

    const writeIdx: 0 | 1 = readIdx === 0 ? 1 : 0;
    const nextBuf = getScratchBuffer(writeIdx, nextW, nextH);
    const prevCanvas = readIdx === 0 ? scratchCanvasA : scratchCanvasB;
    if (!nextBuf || !prevCanvas) break;

    nextBuf.ctx.clearRect(0, 0, nextW, nextH);
    nextBuf.ctx.imageSmoothingEnabled = true;
    nextBuf.ctx.imageSmoothingQuality = 'high';
    nextBuf.ctx.drawImage(prevCanvas, 0, 0, curW, curH, 0, 0, nextW, nextH);

    curW = nextW;
    curH = nextH;
    readIdx = writeIdx;
  }

  const finalSrc = readIdx === 0 ? scratchCanvasA : scratchCanvasB;
  dstCtx.imageSmoothingEnabled = true;
  dstCtx.imageSmoothingQuality = 'high';
  if (finalSrc) {
    dstCtx.drawImage(finalSrc, 0, 0, curW, curH, dx, dy, dw, dh);
  } else {
    dstCtx.drawImage(src, sx, sy, sw, sh, dx, dy, dw, dh);
  }
}

function encodeCanvasToWebpDataUrl(canvas: HTMLCanvasElement): string | null {
  try {
    const webp = canvas.toDataURL('image/webp', TAB_PREVIEW_WEBP_QUALITY);
    if (webp && webp.startsWith('data:image/webp')) {
      return webp;
    }
    return canvas.toDataURL('image/jpeg', TAB_PREVIEW_WEBP_QUALITY);
  } catch {
    return null;
  }
}

/**
 * Crops the top slice of a full-page raster source (ImageBitmap or HTMLCanvasElement)
 * at full width to clamped viewport aspect ratio `R`, or fits the whole page if `pageAspect >= R`.
 */
export function cropTopSliceToWebp(
  source: ImageBitmap | HTMLCanvasElement,
  viewportAspect: number,
  pageNumber: number
): TabPreviewImage | null {
  const srcW = source.width;
  const srcH = source.height;
  if (srcW <= 0 || srcH <= 0) return null;

  const clampedR = Math.max(
    TAB_PREVIEW_MIN_ASPECT,
    Math.min(TAB_PREVIEW_MAX_ASPECT, Number.isFinite(viewportAspect) && viewportAspect > 0 ? viewportAspect : 1.5)
  );
  const pageAspect = srcW / srcH;

  const outW = getTabPreviewBackingWidthPx();
  const minOutH = Math.round(48 * (outW / TAB_PREVIEW_TARGET_WIDTH_PX));
  let srcCropH: number;
  let outH: number;

  if (pageAspect >= clampedR) {
    // Wide/landscape page: fit whole page without distortion
    srcCropH = srcH;
    outH = Math.max(minOutH, Math.round(outW / pageAspect));
  } else {
    // Tall/portrait page: full width, top slice matching clamped viewport aspect ratio R
    srcCropH = Math.min(srcH, Math.max(1, Math.round(srcW / clampedR)));
    outH = Math.max(minOutH, Math.round(outW / clampedR));
  }

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  try {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, outW, outH);
    drawDownscaledHighQuality(source, 0, 0, srcW, srcCropH, ctx, 0, 0, outW, outH);

    const url = encodeCanvasToWebpDataUrl(canvas);
    if (!url) return null;

    return {
      url,
      width: outW,
      height: outH,
      pageNumber,
    };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    trimScratchCanvasesIfOversized();
  }
}

/**
 * Computes normalized viewport metrics for the currently visible pages inside `viewportEl`.
 * Used both when capturing a tab's outgoing `viewportSnapshot` and when checking active-tab deduplication.
 */
export function measureLiveViewportMetrics(
  viewportEl: HTMLElement | null,
  preferredPageNumber: number
): {
  metrics: TabViewportMetrics;
  vpRect: DOMRect;
  intersectingPages: Array<{ el: HTMLElement; rect: DOMRect; pageNumber: number }>;
} | null {
  if (!viewportEl) return null;
  const vpRect = viewportEl.getBoundingClientRect();
  if (vpRect.width < 20 || vpRect.height < 20) return null;

  const pageNodes = viewportEl.querySelectorAll<HTMLElement>('[data-page-number]');
  const intersectingPages: Array<{ el: HTMLElement; rect: DOMRect; pageNumber: number }> = [];

  for (let i = 0; i < pageNodes.length; i++) {
    const el = pageNodes[i];
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const overlapW = Math.min(rect.right, vpRect.right) - Math.max(rect.left, vpRect.left);
    const overlapH = Math.min(rect.bottom, vpRect.bottom) - Math.max(rect.top, vpRect.top);
    if (overlapW > 2 && overlapH > 2) {
      const pNum = Number(el.getAttribute('data-page-number')) || 1;
      intersectingPages.push({ el, rect, pageNumber: pNum });
    }
  }

  if (intersectingPages.length === 0) return null;

  let primary = intersectingPages.find((p) => p.pageNumber === preferredPageNumber) ?? null;
  if (!primary) {
    let bestArea = -1;
    for (const p of intersectingPages) {
      const ow = Math.max(0, Math.min(p.rect.right, vpRect.right) - Math.max(p.rect.left, vpRect.left));
      const oh = Math.max(0, Math.min(p.rect.bottom, vpRect.bottom) - Math.max(p.rect.top, vpRect.top));
      const area = ow * oh;
      if (area > bestArea) {
        bestArea = area;
        primary = p;
      }
    }
  }
  if (!primary) return null;

  let visiblePagesInViewport = 0;
  for (const p of intersectingPages) {
    const oh = Math.max(0, Math.min(p.rect.bottom, vpRect.bottom) - Math.max(p.rect.top, vpRect.top));
    visiblePagesInViewport += oh / Math.max(1, p.rect.height);
  }

  const pageRect = primary.rect;
  const vx0 = clamp01((vpRect.left - pageRect.left) / pageRect.width);
  const vx1 = clamp01((vpRect.right - pageRect.left) / pageRect.width);
  const vy0 = clamp01((vpRect.top - pageRect.top) / pageRect.height);
  const vy1 = clamp01((vpRect.bottom - pageRect.top) / pageRect.height);

  const clampedR = clampPreviewAspect(vpRect.width, vpRect.height);
  const pageAspect = pageRect.width / Math.max(1, pageRect.height);
  const topSliceH = Math.min(1, pageAspect / clampedR);

  return {
    metrics: {
      pageNumber: primary.pageNumber,
      vx0,
      vy0,
      vx1,
      vy1,
      visiblePagesInViewport,
      topSliceH,
    },
    vpRect,
    intersectingPages,
  };
}

/**
 * Downscales the currently visible viewport canvas region onto a compact ~260px-wide WebP snapshot
 * right before switching away from a tab (while its page canvases are still mounted).
 */
export function captureLiveViewportSnapshot(params: {
  tabId: string;
  revision: number;
  viewportEl: HTMLElement | null;
  currentPage: number;
}): TabViewportSnapshot | null {
  const { tabId, revision, viewportEl, currentPage } = params;
  if (!tabId || !viewportEl) return null;

  const measured = measureLiveViewportMetrics(viewportEl, currentPage);
  if (!measured) return null;

  const { metrics, vpRect, intersectingPages } = measured;
  const clampedR = clampPreviewAspect(vpRect.width, vpRect.height);
  const outW = getTabPreviewBackingWidthPx();
  const dprRatio = outW / TAB_PREVIEW_TARGET_WIDTH_PX;
  const outH = Math.max(
    Math.round(80 * dprRatio),
    Math.min(Math.round(240 * dprRatio), Math.round(outW / clampedR))
  );

  // Preserve viewport center if the actual viewport is taller/wider than clampedR
  const actualAspect = vpRect.width / Math.max(1, vpRect.height);
  let sampleLeft = vpRect.left;
  let sampleTop = vpRect.top;
  let sampleW = vpRect.width;
  let sampleH = vpRect.height;
  if (actualAspect < clampedR) {
    // Viewport taller than clampedR: sample top-biased center slice
    const targetH = vpRect.width / clampedR;
    sampleH = Math.min(vpRect.height, targetH);
    sampleTop = vpRect.top;
  } else if (actualAspect > clampedR) {
    // Viewport wider than clampedR: sample centered horizontal region
    const targetW = vpRect.height * clampedR;
    sampleW = Math.min(vpRect.width, targetW);
    sampleLeft = vpRect.left + (vpRect.width - sampleW) * 0.5;
  }

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  let url: string | null = null;
  try {
    ctx.fillStyle = '#E2E8F0';
    ctx.fillRect(0, 0, outW, outH);

    const sx = outW / Math.max(1, sampleW);
    const sy = outH / Math.max(1, sampleH);
    let drewAnyCanvas = false;

    for (const page of intersectingPages) {
      const pRect = page.rect;
      // Fill paper sheet backing with solid white before drawing base PDF + annotation canvases
      const sheetX = (pRect.left - sampleLeft) * sx;
      const sheetY = (pRect.top - sampleTop) * sy;
      const sheetW = pRect.width * sx;
      const sheetH = pRect.height * sy;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(sheetX, sheetY, sheetW, sheetH);

      // Draw visible PDF raster + optional high-DPI tile / annotation canvases inside the page container
      const canvases = page.el.querySelectorAll<HTMLCanvasElement>('canvas');
      for (let cIdx = 0; cIdx < canvases.length; cIdx++) {
        const srcCanvas = canvases[cIdx];
        if (srcCanvas.width <= 0 || srcCanvas.height <= 0) continue;
        if (srcCanvas.style.display === 'none') continue;
        const cRect = srcCanvas.getBoundingClientRect();
        if (cRect.width <= 1 || cRect.height <= 1) continue;

        const interLeft = Math.max(cRect.left, sampleLeft);
        const interTop = Math.max(cRect.top, sampleTop);
        const interRight = Math.min(cRect.right, sampleLeft + sampleW);
        const interBottom = Math.min(cRect.bottom, sampleTop + sampleH);
        if (interRight <= interLeft || interBottom <= interTop) continue;

        const scaleX = srcCanvas.width / cRect.width;
        const scaleY = srcCanvas.height / cRect.height;
        const srcX = Math.max(0, (interLeft - cRect.left) * scaleX);
        const srcY = Math.max(0, (interTop - cRect.top) * scaleY);
        const srcW = Math.min(srcCanvas.width - srcX, (interRight - interLeft) * scaleX);
        const srcH = Math.min(srcCanvas.height - srcY, (interBottom - interTop) * scaleY);

        const dstX = (interLeft - sampleLeft) * sx;
        const dstY = (interTop - sampleTop) * sy;
        const dstW = (interRight - interLeft) * sx;
        const dstH = (interBottom - interTop) * sy;
        if (srcW <= 0 || srcH <= 0 || dstW <= 0 || dstH <= 0) continue;

        try {
          drawDownscaledHighQuality(srcCanvas, srcX, srcY, srcW, srcH, ctx, dstX, dstY, dstW, dstH);
          drewAnyCanvas = true;
        } catch {
          // Ignore tainted or zero-size canvases
        }
      }
    }

    if (!drewAnyCanvas) {
      return null;
    }

    url = encodeCanvasToWebpDataUrl(canvas);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    trimScratchCanvasesIfOversized();
  }

  if (!url) return null;

  const snapshot: TabViewportSnapshot = {
    url,
    width: outW,
    height: outH,
    metrics,
    capturedAt: Date.now(),
  };

  const entry = getOrCreateEntry(tabId, revision);
  entry.viewportSnapshot = snapshot;
  notifySubscribers();
  return snapshot;
}

/**
 * Synchronous fast-path: checks `pageRenderCache` for an existing full-page L1 bitmap
 * and crops the top slice in <1ms without any async rendering.
 */
export function tryPopulateTopSliceFromL1Sync(params: {
  tabId: string;
  revision: number;
  pageNumber: number;
  slot: 'page1Top' | 'currentPageTop';
  viewportAspect: number;
}): TabPreviewImage | null {
  const { tabId, revision, pageNumber, slot, viewportAspect } = params;
  if (!tabId || pageNumber < 1) return null;

  const existing = getTabPreviewEntry(tabId, revision);
  const existingImg = existing?.[slot];
  if (existingImg && existingImg.pageNumber === pageNumber) {
    return existingImg;
  }

  const l1 = pageRenderCache.getL1EntryAtLeastScale(tabId, revision, pageNumber, 0);
  if (!l1 || !l1.bitmap || l1.bitmap.width <= 0 || l1.bitmap.height <= 0) {
    return null;
  }

  const cropped = cropTopSliceToWebp(l1.bitmap, viewportAspect, pageNumber);
  if (!cropped) return null;

  const entry = getOrCreateEntry(tabId, revision);
  entry[slot] = cropped;
  notifySubscribers();
  return cropped;
}

/**
 * Ensures `page1Top` or `currentPageTop` is cached for `(tabId, revision, pageNumber)`:
 * 1. Fast path (<1ms): crops existing full-page L1 bitmap from `pageRenderCache`.
 * 2. Cached L2 blob path: decodes existing full-page L2 preview blob from `pageRenderCache`.
 * 3. Lightweight render (~280px wide): uses `renderPageToImageBitmapViaPdfium` on desktop
 *    or PDF.js fallback on web (never waking PDF.js when PDFium is active).
 */
export async function ensureTabPageTopPreview(
  params: EnsureTabPagePreviewParams
): Promise<TabPreviewImage | null> {
  const {
    tabId,
    revision,
    pageNumber,
    slot,
    viewportAspect,
    pdfDoc,
    pdfBytes,
    pageSizePt,
    priority,
  } = params;

  if (!tabId || pageNumber < 1) return null;

  // 1. Check already cached for this exact (tabId, revision, pageNumber)
  const existing = getTabPreviewEntry(tabId, revision);
  if (existing?.[slot] && existing[slot]!.pageNumber === pageNumber) {
    return existing[slot]!;
  }

  // 2. Fast path: synchronous L1 bitmap crop (<1ms)
  const fromL1 = tryPopulateTopSliceFromL1Sync({
    tabId,
    revision,
    pageNumber,
    slot,
    viewportAspect,
  });
  if (fromL1) return fromL1;

  const flightKey = `${tabId}::${revision}::${slot}::${pageNumber}`;
  const inFlight = inFlightRenders.get(flightKey);
  if (inFlight) return inFlight;

  const task = (async (): Promise<TabPreviewImage | null> => {
    try {
      // 3. Check full-page L2 preview blob from pageRenderCache (never title-block-only thumbnails)
      const l2Blob = pageRenderCache.getCachedPreviewBlobSync(tabId, revision, pageNumber);
      if (l2Blob && typeof createImageBitmap === 'function') {
        let bmp: ImageBitmap | null = null;
        try {
          bmp = await createImageBitmap(l2Blob);
          const cropped = cropTopSliceToWebp(bmp, viewportAspect, pageNumber);
          if (cropped) {
            const entry = getOrCreateEntry(tabId, revision);
            entry[slot] = cropped;
            notifySubscribers();
            return cropped;
          }
        } catch {
          // fall through to render
        } finally {
          try {
            bmp?.close();
          } catch {
            // ignore
          }
        }
      }

      // 4. Lightweight PDFium render at ~280px width on desktop
      if (pageRenderCache.isPdfiumAvailable()) {
        const pdfiumRev = pageRenderCache.getPdfiumDocRevision(tabId, revision);
        if (pageRenderCache.isPdfiumDocRegistered(tabId, pdfiumRev)) {
          const knownDim = pageSizePt || pageRenderCache.getKnownPageDimensions(tabId, pageNumber);
          const pageW = knownDim && knownDim.width > 0 ? knownDim.width : 612;
          const pageH = knownDim && knownDim.height > 0 ? knownDim.height : 792;
          const renderW = Math.max(TAB_PREVIEW_RENDER_WIDTH_PX, getTabPreviewBackingWidthPx());
          const renderH = Math.max(40, Math.min(1800, Math.round(renderW * (pageH / pageW))));

          let bmp: ImageBitmap | null = null;
          try {
            bmp = await renderPageToImageBitmapViaPdfium({
              docKey: tabId,
              revision: pdfiumRev,
              pageIndex: pageNumber - 1,
              widthPx: renderW,
              heightPx: renderH,
              tier: priority === 'immediate' ? 'l2' : 'prefetch-low',
            });
            const cropped = cropTopSliceToWebp(bmp, viewportAspect, pageNumber);
            if (cropped) {
              const entry = getOrCreateEntry(tabId, revision);
              entry[slot] = cropped;
              notifySubscribers();
              return cropped;
            }
          } catch {
            // fall through if PDFium failed transiently
          } finally {
            try {
              bmp?.close();
            } catch {
              // ignore
            }
          }
        }
        // Desktop PDFium active: do not wake up PDF.js just for a hover preview
        unavailableKeys.add(flightKey);
        notifySubscribers();
        return null;
      }

      // 5. Web fallback: PDF.js render at ~280px width
      let doc =
        pdfDoc ||
        (pdfBytes ? pageRenderCache.getCachedTabPdfDoc(tabId, pdfBytes) : null);
      if (!doc && priority === 'immediate' && pdfBytes) {
        try {
          doc = await pageRenderCache.getOrLoadTabPdfDoc(tabId, pdfBytes);
        } catch {
          doc = null;
        }
      }
      if (!doc || pageNumber > doc.numPages) {
        unavailableKeys.add(flightKey);
        notifySubscribers();
        return null;
      }

      const page = await doc.getPage(pageNumber);
      const baseVp = page.getViewport({ scale: 1 });
      if (baseVp.width <= 0 || baseVp.height <= 0) {
        unavailableKeys.add(flightKey);
        notifySubscribers();
        return null;
      }

      const renderW = Math.max(TAB_PREVIEW_RENDER_WIDTH_PX, getTabPreviewBackingWidthPx());
      const scale = renderW / baseVp.width;
      const vp = page.getViewport({ scale });
      const tmpCanvas = document.createElement('canvas');
      tmpCanvas.width = Math.max(1, Math.round(vp.width));
      tmpCanvas.height = Math.max(1, Math.round(vp.height));
      const tmpCtx = tmpCanvas.getContext('2d');
      if (!tmpCtx) {
        unavailableKeys.add(flightKey);
        notifySubscribers();
        return null;
      }

      tmpCtx.fillStyle = '#FFFFFF';
      tmpCtx.fillRect(0, 0, tmpCanvas.width, tmpCanvas.height);

      const renderTask = page.render({ canvas: tmpCanvas, canvasContext: tmpCtx, viewport: vp });
      await renderTask.promise;

      const cropped = cropTopSliceToWebp(tmpCanvas, viewportAspect, pageNumber);
      tmpCanvas.width = 0;
      tmpCanvas.height = 0;
      if (!cropped) {
        unavailableKeys.add(flightKey);
        notifySubscribers();
        return null;
      }

      unavailableKeys.delete(flightKey);
      const entry = getOrCreateEntry(tabId, revision);
      entry[slot] = cropped;
      notifySubscribers();
      return cropped;
    } catch {
      unavailableKeys.add(flightKey);
      notifySubscribers();
      return null;
    } finally {
      inFlightRenders.delete(flightKey);
    }
  })();

  inFlightRenders.set(flightKey, task);
  return task;
}

export function isTabPagePreviewInFlight(
  tabId: string,
  revision: number,
  slot: 'page1Top' | 'currentPageTop',
  pageNumber: number
): boolean {
  return inFlightRenders.has(`${tabId}::${revision}::${slot}::${pageNumber}`);
}

export function isTabPagePreviewUnavailable(
  tabId: string,
  revision: number,
  slot: 'page1Top' | 'currentPageTop',
  pageNumber: number
): boolean {
  return unavailableKeys.has(`${tabId}::${revision}::${slot}::${pageNumber}`);
}

/**
 * Schedules an idle callback using `requestIdleCallback` when available,
 * with a `setTimeout` fallback for environments without it.
 */
export function scheduleIdlePreviewCallback(
  callback: () => void,
  timeoutMs = 2500
): () => void {
  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  if (typeof win.requestIdleCallback === 'function') {
    const id = win.requestIdleCallback(callback, { timeout: timeoutMs });
    return () => {
      if (typeof win.cancelIdleCallback === 'function') {
        win.cancelIdleCallback(id);
      }
    };
  }
  const timerId = window.setTimeout(callback, Math.min(800, timeoutMs));
  return () => window.clearTimeout(timerId);
}
