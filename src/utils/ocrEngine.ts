import * as pdfjsLib from 'pdfjs-dist';
import type { PDFPageProxy } from 'pdfjs-dist';
import type {
  OcrResultBlock,
  OcrRunDiagnostics,
  OcrSpeedMode,
  PageOrientationEstimate,
  PageTriageInfo,
  SkewEstimateResult,
  SkewLineCandidate,
  VectorLineSnapTarget,
} from '../types/pdf';
import type { WorkerOcrDiagnostics } from '../workers/ocrGeometry.worker';
import { inspectOcrAssetCache } from './ocrModelConfig';
import { estimateSkewFromLines, getOcrTierConfig } from './scanDeskew';
import {
  getCachedPageHasImages,
  getPageUniversalData,
  getSharedOperatorList,
  setCachedPageHasImages,
} from './pageDataHub';
import { getDesktopBridge } from './desktopBridge';
import { pageRenderCache } from './pageRenderCache';

// Orientation-independent 9" x 14.5" size threshold in PDF points (72 pt/in)
export const AUTO_LINE_DETECT_MAX_SHORT_PT = 9 * 72; // 648 pt
export const AUTO_LINE_DETECT_MAX_LONG_PT = 14.5 * 72; // 1044 pt

export function isAutoLineDetectEligibleSize(widthPt: number, heightPt: number): boolean {
  const shortSide = Math.min(widthPt, heightPt);
  const longSide = Math.max(widthPt, heightPt);
  return shortSide <= AUTO_LINE_DETECT_MAX_SHORT_PT + 1 && longSide <= AUTO_LINE_DETECT_MAX_LONG_PT + 1;
}

export interface PageTriageContext {
  tabId?: string;
  revision?: number;
}

async function resolveDesktopPageHasImages(
  tabId: string,
  revision: number,
  pageNumber: number
): Promise<boolean | undefined> {
  const desktop = getDesktopBridge();
  if (
    !desktop?.extractPageVectorLines ||
    !(
      pageRenderCache.isPdfiumAvailable() ||
      pageRenderCache.isPdfiumDocRegistered(tabId, revision) ||
      Boolean(desktop.openPdfDiskFast || desktop.renderPageRgba)
    )
  ) {
    return undefined;
  }
  try {
    let activeRev = pageRenderCache.getPdfiumDocRevision(tabId, revision);
    await pageRenderCache.waitForPdfiumDocRegistered(tabId, activeRev);
    activeRev = pageRenderCache.getPdfiumDocRevision(tabId, revision);
    const vecRes = await desktop.extractPageVectorLines({
      docKey: tabId,
      revision: activeRev,
      pageIndex: Math.max(0, pageNumber - 1),
      priority: 'high',
    });
    if (!vecRes) return undefined;
    const hasImages = Boolean(vecRes.hasImages);
    setCachedPageHasImages(tabId, revision, pageNumber, hasImages);
    if (activeRev !== revision) {
      setCachedPageHasImages(tabId, activeRev, pageNumber, hasImages);
    }
    return hasImages;
  } catch {
    return undefined;
  }
}

export async function computePageTriage(
  page: PDFPageProxy,
  context?: PageTriageContext
): Promise<PageTriageInfo> {
  const tabId = context?.tabId;
  const revision = context?.revision;
  const hasHubKey = typeof tabId === 'string' && tabId.length > 0 && typeof revision === 'number';

  if (hasHubKey) {
    const hubData = getPageUniversalData(tabId, revision, page.pageNumber);
    if (hubData) {
      // Fast path: native text page already indexed — skip both getTextContent() and getOperatorList()!
      if (hubData.hasNativeText) {
        return {
          pageNumber: page.pageNumber,
          widthPt: hubData.width,
          heightPt: hubData.height,
          hasNativeText: true,
          nativeTextCharCount: hubData.nativeCharCount,
          hasImages: getCachedPageHasImages(tabId, revision, page.pageNumber) ?? false,
          autoLineDetectEligible: isAutoLineDetectEligibleSize(hubData.width, hubData.height),
        };
      }

      // Non-native-text page: reuse hub dimensions/charCount and check desktop vector-lines or cached/shared operator list for images
      let hasImages = getCachedPageHasImages(tabId, revision, page.pageNumber);
      if (hasImages === undefined) {
        hasImages = await resolveDesktopPageHasImages(tabId, revision, page.pageNumber);
      }
      if (hasImages === undefined) {
        await getSharedOperatorList(tabId, revision, page.pageNumber, page);
        hasImages = getCachedPageHasImages(tabId, revision, page.pageNumber) ?? false;
      }

      return {
        pageNumber: page.pageNumber,
        widthPt: hubData.width,
        heightPt: hubData.height,
        hasNativeText: hubData.nativeCharCount >= 8,
        nativeTextCharCount: hubData.nativeCharCount,
        hasImages,
        autoLineDetectEligible: isAutoLineDetectEligibleSize(hubData.width, hubData.height),
      };
    }
  }

  const vp = page.getViewport({ scale: 1 });
  let cachedHasImages = hasHubKey
    ? getCachedPageHasImages(tabId, revision, page.pageNumber)
    : undefined;
  if (hasHubKey && cachedHasImages === undefined) {
    cachedHasImages = await resolveDesktopPageHasImages(tabId, revision, page.pageNumber);
  }

  const [textContent, opList] = await Promise.all([
    page.getTextContent().catch(() => ({ items: [] as unknown[] })),
    cachedHasImages !== undefined
      ? Promise.resolve(null)
      : hasHubKey
      ? getSharedOperatorList(tabId, revision, page.pageNumber, page)
      : page.getOperatorList().catch(() => null),
  ]);

  let charCount = 0;
  for (const item of textContent.items) {
    if (item && typeof item === 'object' && 'str' in item && typeof item.str === 'string') {
      const trimmed = item.str.replace(/\s+/g, '');
      charCount += trimmed.length;
    }
  }

  const hasImages =
    cachedHasImages !== undefined
      ? cachedHasImages
      : hasHubKey
      ? getCachedPageHasImages(tabId, revision, page.pageNumber) ?? false
      : Boolean(
          opList?.fnArray.some(
            (fn) =>
              fn === pdfjsLib.OPS.paintImageXObject ||
              fn === pdfjsLib.OPS.paintImageXObjectRepeat ||
              fn === pdfjsLib.OPS.paintInlineImageXObject ||
              fn === pdfjsLib.OPS.paintImageMaskXObject ||
              fn === pdfjsLib.OPS.paintImageMaskXObjectGroup ||
              fn === pdfjsLib.OPS.paintImageMaskXObjectRepeat
          )
        );

  return {
    pageNumber: page.pageNumber,
    widthPt: vp.width,
    heightPt: vp.height,
    hasNativeText: charCount >= 8,
    nativeTextCharCount: charCount,
    hasImages,
    autoLineDetectEligible: isAutoLineDetectEligibleSize(vp.width, vp.height),
  };
}

export async function renderCanvasToImageData(
  sourceCanvas: HTMLCanvasElement,
  pageWidthPt: number,
  pageHeightPt: number,
  targetDpi: number,
  signal?: AbortSignal,
  maxDimPxOverride?: number
): Promise<{
  rgbaBuffer: ArrayBuffer;
  width: number;
  height: number;
  pageWidthPt: number;
  pageHeightPt: number;
  targetDpi: number;
  effectiveDpi: number;
  renderScale: number;
  maxDimPxCap: number;
  rasterMs: number;
}> {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  const tStart = performance.now();
  const rawScale = targetDpi / 72;
  const maxDimPx = maxDimPxOverride ?? (targetDpi >= 200 ? 2800 : targetDpi >= 135 ? 1700 : 1280);
  const maxPageDim = Math.max(pageWidthPt, pageHeightPt, 1);
  const safeScale = maxPageDim * rawScale > maxDimPx ? maxDimPx / maxPageDim : rawScale;
  const width = Math.max(8, Math.round(pageWidthPt * safeScale));
  const height = Math.max(8, Math.round(pageHeightPt * safeScale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  if (!ctx) {
    throw new Error('Could not create offscreen 2D canvas for canvas downsampling.');
  }
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'medium';
  ctx.drawImage(sourceCanvas, 0, 0, width, height);

  const imgData = ctx.getImageData(0, 0, width, height);
  const copy = new Uint8ClampedArray(imgData.data.length);
  copy.set(imgData.data);
  canvas.width = 0;
  canvas.height = 0;

  return {
    rgbaBuffer: copy.buffer,
    width,
    height,
    pageWidthPt,
    pageHeightPt,
    targetDpi,
    effectiveDpi: Number((safeScale * 72).toFixed(2)),
    renderScale: Number(safeScale.toFixed(4)),
    maxDimPxCap: maxDimPx,
    rasterMs: Math.round(performance.now() - tStart),
  };
}

async function renderPdfPageToCanvasAndImageData(
  page: PDFPageProxy,
  targetDpi: number,
  signal?: AbortSignal,
  maxDimPxOverride?: number
): Promise<{
  canvas: HTMLCanvasElement;
  rgbaBuffer: ArrayBuffer;
  width: number;
  height: number;
  pageWidthPt: number;
  pageHeightPt: number;
  targetDpi: number;
  effectiveDpi: number;
  renderScale: number;
  maxDimPxCap: number;
  rasterMs: number;
}> {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  const tStart = performance.now();
  const baseVp = page.getViewport({ scale: 1 });
  const rawScale = targetDpi / 72;
  const maxDimPx = maxDimPxOverride ?? (targetDpi >= 200 ? 2800 : targetDpi >= 135 ? 1700 : 1280);
  const maxPageDim = Math.max(baseVp.width, baseVp.height, 1);
  const safeScale =
    maxPageDim * rawScale > maxDimPx ? maxDimPx / maxPageDim : rawScale;

  const vp = page.getViewport({ scale: safeScale });
  const width = Math.max(8, Math.round(vp.width));
  const height = Math.max(8, Math.round(vp.height));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  if (!ctx) {
    throw new Error('Could not create offscreen 2D canvas for page rasterization.');
  }

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);

  const renderTask = page.render({
    canvas,
    canvasContext: ctx,
    viewport: vp,
  });

  const abortListener = () => {
    try {
      renderTask.cancel();
    } catch {
      // ignore
    }
  };
  signal?.addEventListener('abort', abortListener, { once: true });

  try {
    await renderTask.promise;
  } finally {
    signal?.removeEventListener('abort', abortListener);
  }

  if (signal?.aborted) {
    canvas.width = 0;
    canvas.height = 0;
    throw new DOMException('Aborted', 'AbortError');
  }

  const imgData = ctx.getImageData(0, 0, width, height);
  // Copy into a dedicated transferable buffer
  const copy = new Uint8ClampedArray(imgData.data.length);
  copy.set(imgData.data);
  return {
    canvas,
    rgbaBuffer: copy.buffer,
    width,
    height,
    pageWidthPt: baseVp.width,
    pageHeightPt: baseVp.height,
    targetDpi,
    effectiveDpi: Number((safeScale * 72).toFixed(2)),
    renderScale: Number(safeScale.toFixed(4)),
    maxDimPxCap: maxDimPx,
    rasterMs: Math.round(performance.now() - tStart),
  };
}

export async function renderPdfPageToImageData(
  page: PDFPageProxy,
  targetDpi: number,
  signal?: AbortSignal,
  maxDimPxOverride?: number
): Promise<{
  rgbaBuffer: ArrayBuffer;
  width: number;
  height: number;
  pageWidthPt: number;
  pageHeightPt: number;
  targetDpi: number;
  effectiveDpi: number;
  renderScale: number;
  maxDimPxCap: number;
  rasterMs: number;
}> {
  const { canvas, ...rest } = await renderPdfPageToCanvasAndImageData(
    page,
    targetDpi,
    signal,
    maxDimPxOverride
  );
  canvas.width = 0;
  canvas.height = 0;
  return rest;
}

// =========================================================================
// ENGINE INTERFACE (Browser ONNX Worker + Future Windows/Linux Tauri IPC)
// =========================================================================
export interface OcrRecognizePageRequest {
  docKey: string;
  jobId: string;
  page: PDFPageProxy;
  speedMode: OcrSpeedMode;
  spaceGapMultiplier?: number;
  force?: boolean;
  signal?: AbortSignal;
}

export interface DetectLinesPageRequest {
  docKey: string;
  jobId?: string;
  page: PDFPageProxy;
  pageNumber?: number;
  sourceCanvas?: HTMLCanvasElement;
  sourcePageSizePt?: { width: number; height: number };
  reuseCachedRaster?: boolean;
  force?: boolean;
  signal?: AbortSignal;
}

export interface DetectLinesWithSkewResult {
  lines: VectorLineSnapTarget[];
  skewCandidates: SkewLineCandidate[];
  skewEstimate: SkewEstimateResult;
  rasterMs?: number;
  workerMs?: number;
}

export interface DetectTextSkewResult {
  skewEstimate: SkewEstimateResult;
  rawBoxCount: number;
  detMs: number;
  rasterMs?: number;
  workerMs?: number;
}

export interface RecognizeCanvasCropRequest {
  canvas: HTMLCanvasElement;
  signal?: AbortSignal;
}

export interface RecognizeCanvasCropResult {
  text: string;
  lines: Array<{ text: string; confidence: number }>;
  avgConfidence: number;
}

export interface RecognizePdfRegionRequest {
  page: PDFPageProxy;
  pageNumber: number;
  rectPt: { left: number; top: number; right: number; bottom: number };
  signal?: AbortSignal;
}

export interface OcrGeometryEngine {
  readonly runtimeId: 'browser-onnx' | 'tauri-native';
  triagePage(page: PDFPageProxy, context?: PageTriageContext): Promise<PageTriageInfo>;
  detectLines(req: DetectLinesPageRequest): Promise<VectorLineSnapTarget[]>;
  detectLinesWithSkew?(req: DetectLinesPageRequest): Promise<DetectLinesWithSkewResult>;
  detectTextSkew?(req: DetectLinesPageRequest): Promise<DetectTextSkewResult>;
  detectPageOrientation?(page: PDFPageProxy, signal?: AbortSignal): Promise<PageOrientationEstimate>;
  recognizePage(req: OcrRecognizePageRequest): Promise<OcrResultBlock[]>;
  recognizeCanvasCrop(req: RecognizeCanvasCropRequest): Promise<RecognizeCanvasCropResult>;
  recognizePdfRegion(req: RecognizePdfRegionRequest): Promise<OcrResultBlock[]>;
  redecodePageWithTuning?(
    docKey: string,
    pageNumber: number,
    spaceGapMultiplier: number
  ): Promise<{ blocks: OcrResultBlock[]; diagnostics: OcrRunDiagnostics | null } | null>;
  getLastRunDiagnostics?(docKey: string, pageNumber?: number): OcrRunDiagnostics | null;
  warmupIfCached?(): Promise<boolean>;
  cancelJob(jobId: string): void;
  clearDocCache(docKey: string): void;
  dispose(): void;
}

interface PendingWorkerRequest {
  resolve: (data: {
    blocks?: OcrResultBlock[];
    lines?: VectorLineSnapTarget[];
    skewCandidates?: SkewLineCandidate[];
    skewEstimate?: SkewEstimateResult;
    orientationEstimate?: PageOrientationEstimate;
    rawBoxCount?: number;
    detMs?: number;
    cancelled?: boolean;
    diagnostics?: WorkerOcrDiagnostics;
  }) => void;
  reject: (err: Error) => void;
}

const SPEED_TIER_RANK: Record<OcrSpeedMode, number> = {
  fast: 1,
  accurate: 2,
};

export class BrowserOnnxOcrEngine implements OcrGeometryEngine {
  public readonly runtimeId = 'browser-onnx' as const;
  private worker: Worker | null = null;
  private pending = new Map<string, PendingWorkerRequest>();
  private reqCounter = 0;
  private linesCache = new Map<string, VectorLineSnapTarget[]>();
  private skewCache = new Map<string, DetectLinesWithSkewResult>();
  private ocrCache = new Map<
    string,
    { speedMode: OcrSpeedMode; blocks: OcrResultBlock[]; diagnostics?: OcrRunDiagnostics }
  >();
  private lastDiagnosticsByPage = new Map<string, OcrRunDiagnostics>();
  private lastRunByDoc = new Map<string, OcrRunDiagnostics>();
  private warmupPromise: Promise<boolean> | null = null;
  private lastPageRaster: {
    cacheKey: string;
    canvas: HTMLCanvasElement;
    pageWidthPt: number;
    pageHeightPt: number;
    ownsCanvas: boolean;
  } | null = null;

  private releaseLastPageRaster(): void {
    if (this.lastPageRaster) {
      if (this.lastPageRaster.ownsCanvas) {
        this.lastPageRaster.canvas.width = 0;
        this.lastPageRaster.canvas.height = 0;
      }
      this.lastPageRaster = null;
    }
  }

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(new URL('../workers/ocrGeometry.worker.ts', import.meta.url), {
        type: 'module',
      });
      this.worker.onmessage = (e: MessageEvent<{
        id: string;
        ok: boolean;
        error?: string;
        cancelled?: boolean;
        blocks?: OcrResultBlock[];
        lines?: VectorLineSnapTarget[];
        skewCandidates?: SkewLineCandidate[];
        skewEstimate?: SkewEstimateResult;
        orientationEstimate?: PageOrientationEstimate;
        rawBoxCount?: number;
        detMs?: number;
        diagnostics?: WorkerOcrDiagnostics;
      }>) => {
        const msg = e.data;
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (!msg.ok) {
          entry.reject(new Error(msg.error || 'OCR worker operation failed.'));
        } else {
          entry.resolve({
            blocks: msg.blocks,
            lines: msg.lines,
            skewCandidates: msg.skewCandidates,
            skewEstimate: msg.skewEstimate,
            orientationEstimate: msg.orientationEstimate,
            rawBoxCount: msg.rawBoxCount,
            detMs: msg.detMs,
            cancelled: msg.cancelled,
            diagnostics: msg.diagnostics,
          });
        }
      };
      this.worker.onerror = (ev) => {
        const err = new Error(ev.message || 'OCR Web Worker crashed.');
        this.pending.forEach((p) => p.reject(err));
        this.pending.clear();
        this.worker?.terminate();
        this.worker = null;
      };
      if (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
        this.worker.postMessage({
          id: `init-${++this.reqCounter}`,
          type: 'setOrigin',
          origin: window.location.origin,
        });
      }
    }
    return this.worker;
  }

  private postToWorker(
    payload: Record<string, unknown>,
    transferables: Transferable[] = []
  ): Promise<{
    blocks?: OcrResultBlock[];
    lines?: VectorLineSnapTarget[];
    skewCandidates?: SkewLineCandidate[];
    skewEstimate?: SkewEstimateResult;
    orientationEstimate?: PageOrientationEstimate;
    rawBoxCount?: number;
    detMs?: number;
    cancelled?: boolean;
    diagnostics?: WorkerOcrDiagnostics;
  }> {
    const worker = this.ensureWorker();
    const id = `req-${++this.reqCounter}-${Date.now()}`;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ ...payload, id }, transferables);
    });
  }

  public async triagePage(
    page: PDFPageProxy,
    context?: PageTriageContext
  ): Promise<PageTriageInfo> {
    return computePageTriage(page, context);
  }

  public async detectLinesWithSkew(req: DetectLinesPageRequest): Promise<DetectLinesWithSkewResult> {
    const resolvedPageNum = req.pageNumber ?? req.page.pageNumber;
    const cacheKey = `${req.docKey}:p${resolvedPageNum}`;
    if (!req.force) {
      const cachedSkew = this.skewCache.get(cacheKey);
      if (cachedSkew) return cachedSkew;
    }
    if (req.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    let raster: {
      rgbaBuffer: ArrayBuffer;
      width: number;
      height: number;
      pageWidthPt: number;
      pageHeightPt: number;
      rasterMs: number;
    };

    if (req.sourceCanvas) {
      const baseVp = req.sourcePageSizePt ?? req.page.getViewport({ scale: 1 });
      const downsampled = await renderCanvasToImageData(
        req.sourceCanvas,
        baseVp.width,
        baseVp.height,
        144,
        req.signal,
        1600
      );
      this.releaseLastPageRaster();
      this.lastPageRaster = {
        cacheKey,
        canvas: req.sourceCanvas,
        pageWidthPt: baseVp.width,
        pageHeightPt: baseVp.height,
        ownsCanvas: false,
      };
      raster = downsampled;
    } else {
      const rendered = await renderPdfPageToCanvasAndImageData(req.page, 144, req.signal, 1600);
      this.releaseLastPageRaster();
      this.lastPageRaster = {
        cacheKey,
        canvas: rendered.canvas,
        pageWidthPt: rendered.pageWidthPt,
        pageHeightPt: rendered.pageHeightPt,
        ownsCanvas: true,
      };
      raster = rendered;
    }

    const tWorkerStart = performance.now();
    const res = await this.postToWorker(
      {
        type: 'detectLines',
        jobId: req.jobId,
        pageNumber: resolvedPageNum,
        width: raster.width,
        height: raster.height,
        pageWidthPt: raster.pageWidthPt,
        pageHeightPt: raster.pageHeightPt,
        rgbaBuffer: raster.rgbaBuffer,
      },
      [raster.rgbaBuffer]
    );
    const workerMs = Math.round(performance.now() - tWorkerStart);
    if (res.cancelled || req.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const lines = res.lines || [];
    const skewCandidates = res.skewCandidates || [];
    const skewEstimate = res.skewEstimate || estimateSkewFromLines(skewCandidates);
    const result: DetectLinesWithSkewResult = {
      lines,
      skewCandidates,
      skewEstimate,
      rasterMs: raster.rasterMs,
      workerMs,
    };
    this.linesCache.set(cacheKey, lines);
    this.skewCache.set(cacheKey, result);
    return result;
  }

  public async detectLines(req: DetectLinesPageRequest): Promise<VectorLineSnapTarget[]> {
    const resolvedPageNum = req.pageNumber ?? req.page.pageNumber;
    const cacheKey = `${req.docKey}:p${resolvedPageNum}`;
    if (!req.force) {
      const cached = this.linesCache.get(cacheKey);
      if (cached) return cached;
    }
    const res = await this.detectLinesWithSkew(req);
    return res.lines;
  }

  public async detectTextSkew(req: DetectLinesPageRequest): Promise<DetectTextSkewResult> {
    if (req.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const resolvedPageNum = req.pageNumber ?? req.page.pageNumber;
    const cacheKey = `${req.docKey}:p${resolvedPageNum}`;

    let raster: {
      rgbaBuffer: ArrayBuffer;
      width: number;
      height: number;
      pageWidthPt: number;
      pageHeightPt: number;
      rasterMs: number;
    };

    if (req.sourceCanvas) {
      const baseVp = req.sourcePageSizePt ?? req.page.getViewport({ scale: 1 });
      raster = await renderCanvasToImageData(
        req.sourceCanvas,
        baseVp.width,
        baseVp.height,
        120,
        req.signal,
        1280
      );
    } else if (req.reuseCachedRaster && this.lastPageRaster?.cacheKey === cacheKey) {
      raster = await renderCanvasToImageData(
        this.lastPageRaster.canvas,
        this.lastPageRaster.pageWidthPt,
        this.lastPageRaster.pageHeightPt,
        120,
        req.signal,
        1280
      );
    } else {
      raster = await renderPdfPageToImageData(req.page, 120, req.signal, 1280);
    }

    const tWorkerStart = performance.now();
    const res = await this.postToWorker(
      {
        type: 'detectTextSkew',
        jobId: req.jobId,
        pageNumber: resolvedPageNum,
        width: raster.width,
        height: raster.height,
        pageWidthPt: raster.pageWidthPt,
        pageHeightPt: raster.pageHeightPt,
        rgbaBuffer: raster.rgbaBuffer,
      },
      [raster.rgbaBuffer]
    );
    const workerMs = Math.round(performance.now() - tWorkerStart);
    if (res.cancelled || req.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    return {
      skewEstimate: res.skewEstimate || {
        angleDeg: 0,
        absAngleDeg: 0,
        confidence: 0,
        source: 'none',
        classification: 'none',
        isSparseLines: true,
        lineCountUsed: 0,
        ocrBlockCountUsed: 0,
      },
      rawBoxCount: res.rawBoxCount ?? 0,
      detMs: res.detMs ?? 0,
      rasterMs: raster.rasterMs,
      workerMs,
    };
  }

  public async detectPageOrientation(
    page: PDFPageProxy,
    signal?: AbortSignal
  ): Promise<PageOrientationEstimate> {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const ORIENTATION_RASTER_DPI = 96;
    const ORIENTATION_RASTER_MAX_DIM_PX = 1120;
    const raster = await renderPdfPageToImageData(
      page,
      ORIENTATION_RASTER_DPI,
      signal,
      ORIENTATION_RASTER_MAX_DIM_PX
    );
    const res = await this.postToWorker(
      {
        type: 'detectOrientation',
        pageNumber: page.pageNumber,
        width: raster.width,
        height: raster.height,
        rgbaBuffer: raster.rgbaBuffer,
      },
      [raster.rgbaBuffer]
    );
    return (
      res.orientationEstimate || {
        recommendedDeltaDeg: 0,
        confidence: 0,
        reason: 'Could not determine orientation; keeping upright.',
        checkedOrientations: [],
      }
    );
  }

  public async recognizePage(req: OcrRecognizePageRequest): Promise<OcrResultBlock[]> {
    const cacheKey = `${req.docKey}:p${req.page.pageNumber}`;
    const reqMultiplier =
      typeof req.spaceGapMultiplier === 'number' && Number.isFinite(req.spaceGapMultiplier)
        ? Math.max(0.5, Math.min(1.8, Number(req.spaceGapMultiplier.toFixed(2))))
        : 0.75;

    if (!req.force) {
      const cached = this.ocrCache.get(cacheKey);
      const cachedMult = cached?.diagnostics?.spaceGapMultiplier ?? 0.75;
      if (
        cached &&
        cachedMult === reqMultiplier &&
        SPEED_TIER_RANK[cached.speedMode] >= SPEED_TIER_RANK[req.speedMode]
      ) {
        if (cached.diagnostics) {
          const hitDiag: OcrRunDiagnostics = {
            ...cached.diagnostics,
            cacheHit: true,
            timestamp: Date.now(),
          };
          this.lastDiagnosticsByPage.set(cacheKey, hitDiag);
          this.lastRunByDoc.set(req.docKey, hitDiag);
        }
        return cached.blocks;
      }
    }
    if (req.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const tTotalStart = performance.now();
    const tier = getOcrTierConfig(req.speedMode);
    const raster = await renderPdfPageToImageData(
      req.page,
      tier.targetDpi,
      req.signal,
      tier.maxDimPx
    );

    const abortHandler = () => {
      this.cancelJob(req.jobId);
    };
    req.signal?.addEventListener('abort', abortHandler, { once: true });

    try {
      const res = await this.postToWorker(
        {
          type: 'recognizePage',
          docKey: req.docKey,
          jobId: req.jobId,
          pageNumber: req.page.pageNumber,
          width: raster.width,
          height: raster.height,
          pageWidthPt: raster.pageWidthPt,
          pageHeightPt: raster.pageHeightPt,
          speedMode: req.speedMode,
          spaceGapMultiplier: reqMultiplier,
          rgbaBuffer: raster.rgbaBuffer,
        },
        [raster.rgbaBuffer]
      );
      if (res.cancelled || req.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const blocks = res.blocks || [];
      const totalMs = Math.round(performance.now() - tTotalStart);
      let combinedDiag: OcrRunDiagnostics | undefined;
      if (res.diagnostics) {
        combinedDiag = {
          pageNumber: req.page.pageNumber,
          requestedMode: req.speedMode,
          targetDpi: raster.targetDpi,
          effectiveDpi: raster.effectiveDpi,
          renderScale: raster.renderScale,
          maxDimPxCap: raster.maxDimPxCap,
          pageWidthPt: raster.pageWidthPt,
          pageHeightPt: raster.pageHeightPt,
          renderedWidthPx: raster.width,
          renderedHeightPx: raster.height,
          ...res.diagnostics,
          rasterMs: raster.rasterMs,
          totalMs,
          engineRuntimeId: this.runtimeId,
          cacheHit: false,
          timestamp: Date.now(),
        };
        this.lastDiagnosticsByPage.set(cacheKey, combinedDiag);
        this.lastRunByDoc.set(req.docKey, combinedDiag);
      }
      this.ocrCache.set(cacheKey, {
        speedMode: req.speedMode,
        blocks,
        diagnostics: combinedDiag,
      });
      return blocks;
    } finally {
      req.signal?.removeEventListener('abort', abortHandler);
    }
  }

  public async recognizeCanvasCrop(
    req: RecognizeCanvasCropRequest
  ): Promise<RecognizeCanvasCropResult> {
    const empty: RecognizeCanvasCropResult = { text: '', lines: [], avgConfidence: 0 };
    if (req.signal?.aborted) return empty;
    const srcCanvas = req.canvas;
    if (!srcCanvas || srcCanvas.width <= 0 || srcCanvas.height <= 0) return empty;

    let paddedCanvas: HTMLCanvasElement | null = null;
    const jobId = `crop-${++this.reqCounter}-${Date.now()}`;
    const abortHandler = () => {
      this.cancelJob(jobId);
    };
    req.signal?.addEventListener('abort', abortHandler, { once: true });

    try {
      // Add a small clean white border so DBNet has receptive-field margin around edge glyphs
      const padPx = 20;
      const maxDimPx = 1280;
      const rawW = srcCanvas.width + padPx * 2;
      const rawH = srcCanvas.height + padPx * 2;
      const maxSide = Math.max(rawW, rawH, 1);
      const downscale = maxSide > maxDimPx ? maxDimPx / maxSide : 1;
      const dstW = Math.max(16, Math.round(rawW * downscale));
      const dstH = Math.max(16, Math.round(rawH * downscale));
      const drawPad = Math.round(padPx * downscale);
      const drawW = Math.max(1, dstW - drawPad * 2);
      const drawH = Math.max(1, dstH - drawPad * 2);

      paddedCanvas = document.createElement('canvas');
      paddedCanvas.width = dstW;
      paddedCanvas.height = dstH;
      const ctx = paddedCanvas.getContext('2d', { alpha: false, willReadFrequently: true });
      if (!ctx) return empty;

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, dstW, dstH);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(srcCanvas, drawPad, drawPad, drawW, drawH);

      if (req.signal?.aborted) return empty;

      const imgData = ctx.getImageData(0, 0, dstW, dstH);
      const copy = new Uint8ClampedArray(imgData.data.length);
      copy.set(imgData.data);

      // Release temporary canvas immediately before awaiting ONNX worker
      paddedCanvas.width = 0;
      paddedCanvas.height = 0;
      paddedCanvas = null;

      // Omit docKey so worker never caches temporary crop decode buffers
      const res = await this.postToWorker(
        {
          type: 'recognizePage',
          jobId,
          pageNumber: 0,
          width: dstW,
          height: dstH,
          pageWidthPt: dstW,
          pageHeightPt: dstH,
          speedMode: 'fast',
          spaceGapMultiplier: 0.75,
          rgbaBuffer: copy.buffer,
        },
        [copy.buffer]
      );

      if (res.cancelled || req.signal?.aborted) return empty;
      const blocks = (res.blocks || [])
        .map((b) => ({
          text: typeof b.text === 'string' ? b.text.trim().replace(/\s+/g, ' ') : '',
          x: Number.isFinite(b.x) ? b.x : 0,
          y: Number.isFinite(b.y) ? b.y : 0,
          width: Number.isFinite(b.width) ? b.width : 0,
          height: Number.isFinite(b.height) ? b.height : 0,
          confidence: Number.isFinite(b.confidence) ? Math.max(0, Math.min(1, b.confidence)) : 0,
        }))
        .filter((b) => b.text.length > 0);

      if (blocks.length === 0) return empty;

      // Sort top-to-bottom, then left-to-right and cluster blocks sitting on the same visual line
      blocks.sort((a, b) => a.y + a.height * 0.5 - (b.y + b.height * 0.5) || a.x - b.x);
      const rowClusters: Array<{ centerY: number; maxH: number; members: typeof blocks }> = [];
      for (const b of blocks) {
        const cy = b.y + b.height * 0.5;
        let placed = false;
        for (let i = rowClusters.length - 1; i >= 0; i--) {
          const cluster = rowClusters[i];
          const tol = Math.max(cluster.maxH, b.height) * 0.55;
          if (Math.abs(cy - cluster.centerY) <= tol) {
            cluster.members.push(b);
            if (b.height > cluster.maxH) cluster.maxH = b.height;
            placed = true;
            break;
          }
        }
        if (!placed) {
          rowClusters.push({ centerY: cy, maxH: Math.max(0.01, b.height), members: [b] });
        }
      }

      const lines: Array<{ text: string; confidence: number }> = [];
      let totalWeightedConf = 0;
      let totalWeight = 0;

      for (const cluster of rowClusters) {
        cluster.members.sort((a, b) => a.x - b.x);
        const lineText = cluster.members
          .map((m) => m.text)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (!lineText) continue;

        let lineWeighted = 0;
        let lineWeight = 0;
        for (const m of cluster.members) {
          const w = Math.max(1, m.text.length);
          lineWeighted += m.confidence * w;
          lineWeight += w;
        }
        const lineConf = lineWeight > 0 ? Math.max(0, Math.min(1, lineWeighted / lineWeight)) : 0;
        lines.push({ text: lineText, confidence: lineConf });
        totalWeightedConf += lineWeighted;
        totalWeight += lineWeight;
      }

      if (lines.length === 0) return empty;

      const avgConfidence =
        totalWeight > 0 ? Math.max(0, Math.min(1, totalWeightedConf / totalWeight)) : 0;
      return {
        text: lines.map((l) => l.text).join('\n'),
        lines,
        avgConfidence,
      };
    } catch {
      return empty;
    } finally {
      req.signal?.removeEventListener('abort', abortHandler);
      if (paddedCanvas) {
        paddedCanvas.width = 0;
        paddedCanvas.height = 0;
      }
    }
  }

  /**
   * High-accuracy cropped-region OCR for Column Select:
   * Renders ONLY the selected PDF rectangle (+ small margin) at ~300–350 DPI with a safe
   * pixel cap, applies mild grayscale contrast & sharpening for faint scanned digits, runs
   * the ONNX worker in `'accurate'` mode, and converts word boxes back to page-normalized
   * `OcrResultBlock[]` coordinates.
   */
  public async recognizePdfRegion(req: RecognizePdfRegionRequest): Promise<OcrResultBlock[]> {
    if (req.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const baseVp = req.page.getViewport({ scale: 1 });
    const pageW = Math.max(1, baseVp.width);
    const pageH = Math.max(1, baseVp.height);

    const rLeft = Math.max(0, Math.min(req.rectPt.left, req.rectPt.right));
    const rTop = Math.max(0, Math.min(req.rectPt.top, req.rectPt.bottom));
    const rRight = Math.min(pageW, Math.max(req.rectPt.left, req.rectPt.right));
    const rBottom = Math.min(pageH, Math.max(req.rectPt.top, req.rectPt.bottom));
    if (rRight - rLeft < 2 || rBottom - rTop < 2) return [];

    // Expand slightly around the selection border so edge glyphs aren't clipped
    const padPt = 6;
    const cropLeftPt = Math.max(0, rLeft - padPt);
    const cropTopPt = Math.max(0, rTop - padPt);
    const cropRightPt = Math.min(pageW, rRight + padPt);
    const cropBottomPt = Math.min(pageH, rBottom + padPt);
    const cropWPt = Math.max(4, cropRightPt - cropLeftPt);
    const cropHPt = Math.max(4, cropBottomPt - cropTopPt);

    // High-resolution crop scale (~300-350 DPI) with safe dimension & pixel caps
    const desiredScale = Math.min(4.5, Math.max(3.5, 300 / 72));
    const maxDimPx = 2400;
    const maxPixels = 3_200_000;
    const scaleByDim = maxDimPx / Math.max(cropWPt, cropHPt, 1);
    const scaleByArea = Math.sqrt(maxPixels / Math.max(1, cropWPt * cropHPt));
    const cropScale = Math.max(1.5, Math.min(desiredScale, scaleByDim, scaleByArea));

    const borderPx = 24;
    const renderW = Math.max(16, Math.round(cropWPt * cropScale));
    const renderH = Math.max(16, Math.round(cropHPt * cropScale));
    const canvasW = renderW + borderPx * 2;
    const canvasH = renderH + borderPx * 2;

    let canvas: HTMLCanvasElement | null = document.createElement('canvas');
    canvas.width = canvasW;
    canvas.height = canvasH;
    const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    if (!ctx) {
      canvas.width = 0;
      canvas.height = 0;
      throw new Error('Could not create offscreen 2D canvas for cropped column OCR.');
    }

    const jobId = `region-ocr-${++this.reqCounter}-${Date.now()}`;
    let renderTask: ReturnType<PDFPageProxy['render']> | null = null;
    const abortHandler = () => {
      try {
        renderTask?.cancel();
      } catch {
        // ignore
      }
      this.cancelJob(jobId);
    };
    req.signal?.addEventListener('abort', abortHandler, { once: true });

    try {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvasW, canvasH);

      // Clip to the inner crop window so the 24px white border stays spotless for DBNet
      ctx.save();
      ctx.beginPath();
      ctx.rect(borderPx, borderPx, renderW, renderH);
      ctx.clip();

      const offsetX = borderPx - cropLeftPt * cropScale;
      const offsetY = borderPx - cropTopPt * cropScale;
      const vp = req.page.getViewport({
        scale: cropScale,
        offsetX,
        offsetY,
      });

      renderTask = req.page.render({
        canvas,
        canvasContext: ctx,
        viewport: vp,
      });
      await renderTask.promise;
      ctx.restore();

      if (req.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      const imgData = ctx.getImageData(0, 0, canvasW, canvasH);
      const src = imgData.data;
      const totalPx = canvasW * canvasH;

      // Mild grayscale + gentle contrast stretch & 3x3 unsharp sharpening for faint scanned digits
      const gray = new Uint8Array(totalPx);
      let minLum = 255;
      let maxLum = 0;
      for (let p = 0, o = 0; p < totalPx; p++, o += 4) {
        const lum = Math.round(src[o] * 0.299 + src[o + 1] * 0.587 + src[o + 2] * 0.114);
        gray[p] = lum;
        if (lum < minLum) minLum = lum;
        if (lum > maxLum) maxLum = lum;
      }

      // Compute mild contrast curve only when the crop actually contains ink
      const range = Math.max(1, maxLum - minLum);
      const lowCut = range > 20 ? minLum + range * 0.04 : 0;
      const highCut = range > 20 ? Math.min(255, maxLum - range * 0.03) : 255;
      const invSpan = 255 / Math.max(16, highCut - lowCut);

      const stretched = new Uint8Array(totalPx);
      for (let p = 0; p < totalPx; p++) {
        let v = (gray[p] - lowCut) * invSpan;
        // Mild contrast boost around 195 so light-gray digits darken cleanly while paper stays white
        v = 195 + (v - 195) * 1.18;
        stretched[p] = v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
      }

      const outRgba = new Uint8ClampedArray(src.length);
      for (let y = 0; y < canvasH; y++) {
        const rowOff = y * canvasW;
        const isEdgeY = y === 0 || y === canvasH - 1;
        for (let x = 0; x < canvasW; x++) {
          const idx = rowOff + x;
          let v = stretched[idx];
          if (!isEdgeY && x > 0 && x < canvasW - 1) {
            // Mild 3x3 unsharp mask (amount 0.35) to clarify decimal periods and thin strokes
            const blur =
              (stretched[idx - canvasW - 1] +
                stretched[idx - canvasW] +
                stretched[idx - canvasW + 1] +
                stretched[idx - 1] +
                v +
                stretched[idx + 1] +
                stretched[idx + canvasW - 1] +
                stretched[idx + canvasW] +
                stretched[idx + canvasW + 1]) /
              9;
            v = Math.max(0, Math.min(255, Math.round(v + (v - blur) * 0.35)));
          }
          const o = idx * 4;
          outRgba[o] = v;
          outRgba[o + 1] = v;
          outRgba[o + 2] = v;
          outRgba[o + 3] = 255;
        }
      }

      // Release offscreen canvas before awaiting ONNX worker
      canvas.width = 0;
      canvas.height = 0;
      canvas = null;

      const res = await this.postToWorker(
        {
          type: 'recognizePage',
          jobId,
          pageNumber: req.pageNumber,
          width: canvasW,
          height: canvasH,
          pageWidthPt: canvasW,
          pageHeightPt: canvasH,
          speedMode: 'accurate',
          spaceGapMultiplier: 0.72,
          rgbaBuffer: outRgba.buffer,
        },
        [outRgba.buffer]
      );

      if (res.cancelled || req.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      const mapped: OcrResultBlock[] = [];
      const rawBlocks = res.blocks || [];
      for (let i = 0; i < rawBlocks.length; i++) {
        const b = rawBlocks[i];
        const text = typeof b.text === 'string' ? b.text.trim() : '';
        if (!text) continue;

        const pxLeft = b.x * canvasW;
        const pxTop = b.y * canvasH;
        const pxRight = (b.x + b.width) * canvasW;
        const pxBottom = (b.y + b.height) * canvasH;

        const ptLeft = Math.max(0, Math.min(pageW, cropLeftPt + (pxLeft - borderPx) / cropScale));
        const ptTop = Math.max(0, Math.min(pageH, cropTopPt + (pxTop - borderPx) / cropScale));
        const ptRight = Math.max(
          ptLeft + 0.5,
          Math.min(pageW, cropLeftPt + (pxRight - borderPx) / cropScale)
        );
        const ptBottom = Math.max(
          ptTop + 0.5,
          Math.min(pageH, cropTopPt + (pxBottom - borderPx) / cropScale)
        );

        mapped.push({
          id: `col-ocr-${req.pageNumber}-${Date.now()}-${i}`,
          pageNumber: req.pageNumber,
          text,
          x: ptLeft / pageW,
          y: ptTop / pageH,
          width: Math.max(0.001, (ptRight - ptLeft) / pageW),
          height: Math.max(0.001, (ptBottom - ptTop) / pageH),
          confidence: Number.isFinite(b.confidence) ? Math.max(0, Math.min(1, b.confidence)) : 0,
          angleDeg: b.angleDeg,
        });
      }

      return mapped;
    } finally {
      req.signal?.removeEventListener('abort', abortHandler);
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    }
  }

  public async redecodePageWithTuning(
    docKey: string,
    pageNumber: number,
    spaceGapMultiplier: number
  ): Promise<{ blocks: OcrResultBlock[]; diagnostics: OcrRunDiagnostics | null } | null> {
    const cacheKey = `${docKey}:p${pageNumber}`;
    const safeMult = Math.max(0.5, Math.min(1.8, Number(spaceGapMultiplier.toFixed(2))));
    const res = await this.postToWorker({
      type: 'redecodePage',
      docKey,
      pageNumber,
      spaceGapMultiplier: safeMult,
    });
    if (!res.blocks || !res.diagnostics) {
      return null;
    }

    const prevDiag =
      this.lastDiagnosticsByPage.get(cacheKey) ?? this.ocrCache.get(cacheKey)?.diagnostics;
    const prevSpeed = this.ocrCache.get(cacheKey)?.speedMode ?? prevDiag?.requestedMode ?? 'accurate';
    const prevTier = getOcrTierConfig(prevSpeed);
    const nextDiag: OcrRunDiagnostics = {
      pageNumber,
      requestedMode: prevSpeed,
      targetDpi: prevDiag?.targetDpi ?? prevTier.targetDpi,
      effectiveDpi: prevDiag?.effectiveDpi ?? prevTier.targetDpi,
      renderScale: prevDiag?.renderScale ?? 1,
      maxDimPxCap: prevDiag?.maxDimPxCap ?? prevTier.maxDimPx,
      pageWidthPt: prevDiag?.pageWidthPt ?? 612,
      pageHeightPt: prevDiag?.pageHeightPt ?? 792,
      renderedWidthPx: prevDiag?.renderedWidthPx ?? 0,
      renderedHeightPx: prevDiag?.renderedHeightPx ?? 0,
      ...res.diagnostics,
      rasterMs: prevDiag?.rasterMs ?? 0,
      totalMs: prevDiag?.totalMs ?? res.diagnostics.workerTotalMs,
      engineRuntimeId: this.runtimeId,
      cacheHit: true,
      timestamp: Date.now(),
    };

    this.ocrCache.set(cacheKey, {
      speedMode: prevSpeed,
      blocks: res.blocks,
      diagnostics: nextDiag,
    });
    this.lastDiagnosticsByPage.set(cacheKey, nextDiag);
    this.lastRunByDoc.set(docKey, nextDiag);

    return {
      blocks: res.blocks,
      diagnostics: nextDiag,
    };
  }

  public getLastRunDiagnostics(docKey: string, pageNumber?: number): OcrRunDiagnostics | null {
    if (typeof pageNumber === 'number') {
      return this.lastDiagnosticsByPage.get(`${docKey}:p${pageNumber}`) ?? null;
    }
    return this.lastRunByDoc.get(docKey) ?? null;
  }

  public async warmupIfCached(): Promise<boolean> {
    if (this.warmupPromise) return this.warmupPromise;
    this.warmupPromise = (async () => {
      try {
        const statuses = await inspectOcrAssetCache();
        const allCached = statuses.length === 3 && statuses.every((s) => s.cachedInIndexedDb);
        if (!allCached) {
          this.warmupPromise = null;
          return false;
        }
        await this.postToWorker({ type: 'warmup' });
        return true;
      } catch {
        this.warmupPromise = null;
        return false;
      }
    })();
    return this.warmupPromise;
  }

  public cancelJob(jobId: string): void {
    if (!this.worker) return;
    const id = `cancel-${++this.reqCounter}`;
    this.worker.postMessage({ id, type: 'cancelJob', jobId });
  }

  public clearDocCache(docKey: string): void {
    const prefix = `${docKey}:`;
    if (this.lastPageRaster?.cacheKey.startsWith(prefix)) {
      this.releaseLastPageRaster();
    }
    for (const k of this.linesCache.keys()) {
      if (k.startsWith(prefix)) this.linesCache.delete(k);
    }
    for (const k of this.skewCache.keys()) {
      if (k.startsWith(prefix)) this.skewCache.delete(k);
    }
    for (const k of this.ocrCache.keys()) {
      if (k.startsWith(prefix)) this.ocrCache.delete(k);
    }
    for (const k of this.lastDiagnosticsByPage.keys()) {
      if (k.startsWith(prefix)) this.lastDiagnosticsByPage.delete(k);
    }
    this.lastRunByDoc.delete(docKey);
  }

  public dispose(): void {
    this.releaseLastPageRaster();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.pending.clear();
    this.linesCache.clear();
    this.skewCache.clear();
    this.ocrCache.clear();
    this.lastDiagnosticsByPage.clear();
    this.lastRunByDoc.clear();
    this.warmupPromise = null;
  }
}

let sharedEngineInstance: OcrGeometryEngine | null = null;

export function getOcrGeometryEngine(): OcrGeometryEngine {
  if (!sharedEngineInstance) {
    // Future Windows + Linux Tauri builds can return a Tauri IPC implementation here
    sharedEngineInstance = new BrowserOnnxOcrEngine();
  }
  return sharedEngineInstance;
}
