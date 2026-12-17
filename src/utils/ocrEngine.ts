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

const PDFIUM_WHITE_SENTINEL_MAGIC = 0x54494857; // "WHIT" little-endian

async function renderPdfiumPageToCanvasAndImageData(
  source: PdfiumPageRasterSource,
  pageNumber: number,
  targetDpi: number,
  signal?: AbortSignal,
  maxDimPxOverride?: number
): Promise<
  | {
      isBlankWhite: true;
      canvas: null;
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
    }
  | {
      isBlankWhite: false;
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
    }
  | null
> {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  const desktop = getDesktopBridge();
  if (
    !source.docKey ||
    !(source.pageWidthPt > 0) ||
    !(source.pageHeightPt > 0) ||
    !pageRenderCache.isPdfiumAvailable() ||
    !desktop?.renderPageRgba
  ) {
    return null;
  }

  try {
    const requestedRev = source.revision;
    if (!pageRenderCache.isPdfiumDocRegistered(source.docKey, requestedRev)) {
      const waited = await pageRenderCache.waitForPdfiumDocRegistered(
        source.docKey,
        requestedRev
      );
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      if (!waited || !pageRenderCache.isPdfiumDocRegistered(source.docKey, requestedRev)) {
        return null;
      }
    }

    const tStart = performance.now();
    const pageWidthPt = source.pageWidthPt;
    const pageHeightPt = source.pageHeightPt;
    const rawScale = targetDpi / 72;
    const maxDimPx = maxDimPxOverride ?? (targetDpi >= 200 ? 2800 : targetDpi >= 135 ? 1700 : 1280);
    const maxPageDim = Math.max(pageWidthPt, pageHeightPt, 1);
    const safeScale = maxPageDim * rawScale > maxDimPx ? maxDimPx / maxPageDim : rawScale;

    const width = Math.max(8, Math.round(pageWidthPt * safeScale));
    const height = Math.max(8, Math.round(pageHeightPt * safeScale));
    const pageIndex =
      typeof source.pageIndex === 'number' && Number.isFinite(source.pageIndex)
        ? Math.max(0, Math.round(source.pageIndex))
        : Math.max(0, pageNumber - 1);

    const rawBuf = await desktop.renderPageRgba({
      docKey: source.docKey,
      revision: requestedRev,
      pageIndex,
      widthPx: width,
      heightPx: height,
      tier: source.tier ?? 'l2',
    });

    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    let buf: ArrayBuffer;
    let byteOffset = 0;
    let byteLength = 0;
    if (rawBuf instanceof ArrayBuffer) {
      buf = rawBuf;
      byteOffset = 0;
      byteLength = rawBuf.byteLength;
    } else if (ArrayBuffer.isView(rawBuf)) {
      const viewBuf = rawBuf as ArrayBufferView;
      buf = viewBuf.buffer as ArrayBuffer;
      byteOffset = viewBuf.byteOffset;
      byteLength = viewBuf.byteLength;
    } else {
      return null;
    }

    if (byteLength < 8) {
      return null;
    }

    // Fast path for Rust's 12-byte solid-white sentinel (8-byte w/h header + "WHIT" magic)
    if (
      byteLength === 12 &&
      new DataView(buf, byteOffset, 12).getUint32(8, true) === PDFIUM_WHITE_SENTINEL_MAGIC
    ) {
      pageRenderCache.recordPdfiumRender();
      return {
        isBlankWhite: true,
        canvas: null,
        rgbaBuffer: new ArrayBuffer(0),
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

    const header = new DataView(buf, byteOffset, 8);
    const outW = header.getUint32(0, true);
    const outH = header.getUint32(4, true);
    const expectedPixelBytes = outW * outH * 4;
    if (outW <= 0 || outH <= 0 || byteLength < 8 + expectedPixelBytes) {
      return null;
    }

    const pixels = new Uint8ClampedArray(buf, byteOffset + 8, expectedPixelBytes);
    const copy = new Uint8ClampedArray(expectedPixelBytes);
    copy.set(pixels);

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    if (!ctx) {
      canvas.width = 0;
      canvas.height = 0;
      return null;
    }
    ctx.putImageData(new ImageData(copy, outW, outH), 0, 0);
    pageRenderCache.recordPdfiumRender();

    return {
      isBlankWhite: false,
      canvas,
      rgbaBuffer: copy.buffer,
      width: outW,
      height: outH,
      pageWidthPt,
      pageHeightPt,
      targetDpi,
      effectiveDpi: Number((safeScale * 72).toFixed(2)),
      renderScale: Number(safeScale.toFixed(4)),
      maxDimPxCap: maxDimPx,
      rasterMs: Math.round(performance.now() - tStart),
    };
  } catch (err) {
    if (signal?.aborted || (err as { name?: string })?.name === 'AbortError') {
      throw err;
    }
    return null;
  }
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

export interface PdfiumPageRasterSource {
  docKey: string;
  revision: number;
  pageIndex?: number;
  pageWidthPt: number;
  pageHeightPt: number;
  tier?: 'l2' | 'prefetch';
}

export interface DetectLinesPageRequest {
  docKey: string;
  jobId?: string;
  page?: PDFPageProxy | null;
  pageNumber?: number;
  pdfiumSource?: PdfiumPageRasterSource;
  resolveFallbackPage?: () => Promise<PDFPageProxy | null>;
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
  page?: PDFPageProxy | null;
  pageNumber: number;
  rectPt: { left: number; top: number; right: number; bottom: number };
  signal?: AbortSignal;
  pdfiumSource?: {
    docKey: string;
    revision: number;
    pageWidthPt: number;
    pageHeightPt: number;
  };
  resolveFallbackPage?: () => Promise<PDFPageProxy | null>;
}

const NATIVE_WINRT_DEFAULT_CONFIDENCE = 0.92;

interface NativeWinRtOcrMappedWord {
  text: string;
  xPx: number;
  yPx: number;
  widthPx: number;
  heightPx: number;
  xPt: number;
  yPt: number;
  widthPt: number;
  heightPt: number;
}

interface NativeWinRtOcrMappedLine {
  text: string;
  xPx: number;
  yPx: number;
  widthPx: number;
  heightPx: number;
  xPt: number;
  yPt: number;
  widthPt: number;
  heightPt: number;
  confidence: number;
  lineIndex: number;
  words: NativeWinRtOcrMappedWord[];
}

interface NativeWinRtOcrResult {
  engine: 'windows-winrt';
  languageTag?: string;
  elapsedMs: number;
  lines: NativeWinRtOcrMappedLine[];
  blocks: OcrResultBlock[];
}

async function tryRunNativeWinRtOcr(params: {
  context: 'canvas-crop' | 'page-fast' | 'page-fast-tile' | 'pdf-region';
  rgba: Uint8Array;
  width: number;
  height: number;
  pageNumber: number;
  pageWidthPt: number;
  pageHeightPt: number;
  padPx?: number;
  upscaleFactor?: number;
  languageTag?: string;
  signal?: AbortSignal;
}): Promise<NativeWinRtOcrResult | null> {
  const {
    context,
    rgba,
    width,
    height,
    pageNumber,
    pageWidthPt,
    pageHeightPt,
    padPx,
    upscaleFactor,
    languageTag,
    signal,
  } = params;
  if (signal?.aborted) return null;

  const desktop = getDesktopBridge();
  if (!desktop?.ocrRgbaNative) {
    console.info(
      '[OCR] Falling back to PaddleOCR (ONNX) (' +
        context +
        '): desktop.ocrRgbaNative bridge unavailable'
    );
    return null;
  }

  let res: Awaited<ReturnType<NonNullable<typeof desktop.ocrRgbaNative>>>;
  try {
    res = await desktop.ocrRgbaNative({
      rgba,
      width,
      height,
      languageTag,
      padPx,
      upscaleFactor,
    });
  } catch (err) {
    console.warn('[OCR] Falling back to PaddleOCR (ONNX) (' + context + '): WinRT error', err);
    return null;
  }

  if (signal?.aborted) return null;

  if (!res || !res.available) {
    console.info(
      '[OCR] Falling back to PaddleOCR (ONNX) (' +
        context +
        '): WinRT unavailable (engine=' +
        (res?.engine ?? 'none') +
        ')'
    );
    return null;
  }

  const rawLines = Array.isArray(res.lines) ? res.lines : [];
  if (rawLines.length === 0) {
    console.info(
      '[OCR] Falling back to PaddleOCR (ONNX) (' +
        context +
        '): WinRT returned 0 lines in ' +
        res.elapsedMs +
        'ms'
    );
    return null;
  }

  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const safePageW = Math.max(1, pageWidthPt);
  const safePageH = Math.max(1, pageHeightPt);
  const scaleX = safePageW / safeW;
  const scaleY = safePageH / safeH;

  const mappedLines: NativeWinRtOcrMappedLine[] = [];
  const blocks: OcrResultBlock[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const cleanText =
      typeof line?.text === 'string' ? line.text.trim().replace(/\s+/g, ' ') : '';
    if (!cleanText) continue;

    const xPx = Math.max(0, Math.min(safeW, Number.isFinite(line.x) ? line.x : 0));
    const yPx = Math.max(0, Math.min(safeH, Number.isFinite(line.y) ? line.y : 0));
    const widthPx = Math.max(
      1,
      Math.min(safeW - xPx, Number.isFinite(line.width) ? line.width : 1)
    );
    const heightPx = Math.max(
      1,
      Math.min(safeH - yPx, Number.isFinite(line.height) ? line.height : 1)
    );

    const mappedWords: NativeWinRtOcrMappedWord[] = [];
    if (Array.isArray(line.words)) {
      for (let wIdx = 0; wIdx < line.words.length; wIdx++) {
        const w = line.words[wIdx];
        const wText = typeof w?.text === 'string' ? w.text.trim() : '';
        if (!wText) continue;
        const wxPx = Math.max(0, Math.min(safeW, Number.isFinite(w.x) ? w.x : xPx));
        const wyPx = Math.max(0, Math.min(safeH, Number.isFinite(w.y) ? w.y : yPx));
        const wwPx = Math.max(
          1,
          Math.min(safeW - wxPx, Number.isFinite(w.width) ? w.width : 1)
        );
        const whPx = Math.max(
          1,
          Math.min(safeH - wyPx, Number.isFinite(w.height) ? w.height : 1)
        );
        const wxPt = Math.max(0, Math.min(safePageW, wxPx * scaleX));
        const wyPt = Math.max(0, Math.min(safePageH, wyPx * scaleY));
        const wwPt = Math.max(0.5, Math.min(safePageW - wxPt, wwPx * scaleX));
        const whPt = Math.max(0.5, Math.min(safePageH - wyPt, whPx * scaleY));
        mappedWords.push({
          text: wText,
          xPx: wxPx,
          yPx: wyPx,
          widthPx: wwPx,
          heightPx: whPx,
          xPt: wxPt,
          yPt: wyPt,
          widthPt: wwPt,
          heightPt: whPt,
        });
      }
    }

    const wordSegments: NativeWinRtOcrMappedWord[][] = [];
    if (mappedWords.length > 1) {
      const sortedWords = [...mappedWords].sort((a, b) => a.xPx - b.xPx || a.yPx - b.yPx);
      const wordMinX = sortedWords[0].xPx;
      const wordMaxX = sortedWords.reduce((mx, w) => Math.max(mx, w.xPx + w.widthPx), 0);
      const wordMinY = sortedWords.reduce((mn, w) => Math.min(mn, w.yPx), Infinity);
      const wordMaxY = sortedWords.reduce((mx, w) => Math.max(mx, w.yPx + w.heightPx), 0);
      const horizontalSpan = Math.max(1, wordMaxX - wordMinX);
      const verticalSpan = Math.max(1, wordMaxY - wordMinY);

      if (horizontalSpan >= verticalSpan * 0.7) {
        const heights = sortedWords.map((w) => w.heightPx).sort((a, b) => a - b);
        const medianWordH = heights[Math.floor(heights.length * 0.5)] || heightPx;
        const splitRefH = Math.max(4, Math.min(heightPx, medianWordH * 1.25));
        const wordGapThresholdPx = splitRefH * 2.5;
        const majorColumnBreakPx = Math.max(splitRefH * 2.1, safeW * 0.08);

        let currentSeg: NativeWinRtOcrMappedWord[] = [sortedWords[0]];
        for (let wIdx = 1; wIdx < sortedWords.length; wIdx++) {
          const prevW = sortedWords[wIdx - 1];
          const curW = sortedWords[wIdx];
          const gapPx = curW.xPx - (prevW.xPx + prevW.widthPx);
          const prevCy = prevW.yPx + prevW.heightPx * 0.5;
          const curCy = curW.yPx + curW.heightPx * 0.5;
          const isColumnBreak =
            gapPx > wordGapThresholdPx ||
            (widthPx > splitRefH * 8 && gapPx > majorColumnBreakPx) ||
            (Math.abs(curCy - prevCy) > splitRefH * 1.15 && gapPx > splitRefH * 1.5);

          if (isColumnBreak) {
            wordSegments.push(currentSeg);
            currentSeg = [curW];
          } else {
            currentSeg.push(curW);
          }
        }
        wordSegments.push(currentSeg);
      } else {
        wordSegments.push(mappedWords);
      }
    } else if (mappedWords.length === 1) {
      wordSegments.push(mappedWords);
    }

    const emitSegment = (
      segText: string,
      segXPx: number,
      segYPx: number,
      segWPx: number,
      segHPx: number,
      segWords: NativeWinRtOcrMappedWord[]
    ) => {
      const trimmedSegText = segText.trim().replace(/\s+/g, ' ');
      if (!trimmedSegText) return;

      const segXPt = Math.max(0, Math.min(safePageW, segXPx * scaleX));
      const segYPt = Math.max(0, Math.min(safePageH, segYPx * scaleY));
      const segWPt = Math.max(0.5, Math.min(safePageW - segXPt, segWPx * scaleX));
      const segHPt = Math.max(0.5, Math.min(safePageH - segYPt, segHPx * scaleY));

      const lineIndex = mappedLines.length;
      mappedLines.push({
        text: trimmedSegText,
        xPx: segXPx,
        yPx: segYPx,
        widthPx: segWPx,
        heightPx: segHPx,
        xPt: segXPt,
        yPt: segYPt,
        widthPt: segWPt,
        heightPt: segHPt,
        confidence: NATIVE_WINRT_DEFAULT_CONFIDENCE,
        lineIndex,
        words: segWords,
      });

      const normX = Math.max(0, Math.min(1, segXPt / safePageW));
      const normY = Math.max(0, Math.min(1, segYPt / safePageH));
      const normW = Math.max(0.002, Math.min(1 - normX, segWPt / safePageW));
      const normH = Math.max(0.004, Math.min(1 - normY, segHPt / safePageH));

      blocks.push({
        id: `winrt-${pageNumber}-${lineIndex}-${Math.random().toString(36).slice(2, 6)}`,
        pageNumber,
        text: trimmedSegText,
        x: normX,
        y: normY,
        width: normW,
        height: normH,
        confidence: NATIVE_WINRT_DEFAULT_CONFIDENCE,
        angleDeg: 0,
        source: 'tauri-native',
        lineIndex,
      });
    };

    if (wordSegments.length > 1) {
      for (let sIdx = 0; sIdx < wordSegments.length; sIdx++) {
        const seg = wordSegments[sIdx];
        let segMinX = Infinity;
        let segMinY = Infinity;
        let segMaxX = -Infinity;
        let segMaxY = -Infinity;
        const parts: string[] = [];
        for (let wIdx = 0; wIdx < seg.length; wIdx++) {
          const w = seg[wIdx];
          if (w.xPx < segMinX) segMinX = w.xPx;
          if (w.yPx < segMinY) segMinY = w.yPx;
          if (w.xPx + w.widthPx > segMaxX) segMaxX = w.xPx + w.widthPx;
          if (w.yPx + w.heightPx > segMaxY) segMaxY = w.yPx + w.heightPx;
          parts.push(w.text);
        }
        const segXPx = Math.max(0, Math.min(safeW, Number.isFinite(segMinX) ? segMinX : xPx));
        const segYPx = Math.max(0, Math.min(safeH, Number.isFinite(segMinY) ? segMinY : yPx));
        const segWPx = Math.max(
          1,
          Math.min(safeW - segXPx, Number.isFinite(segMaxX) ? segMaxX - segXPx : widthPx)
        );
        const segHPx = Math.max(
          1,
          Math.min(safeH - segYPx, Number.isFinite(segMaxY) ? segMaxY - segYPx : heightPx)
        );
        emitSegment(parts.join(' '), segXPx, segYPx, segWPx, segHPx, seg);
      }
    } else {
      emitSegment(cleanText, xPx, yPx, widthPx, heightPx, mappedWords);
    }
  }

  if (mappedLines.length === 0) {
    console.info(
      '[OCR] Falling back to PaddleOCR (ONNX) (' +
        context +
        '): WinRT returned 0 lines in ' +
        res.elapsedMs +
        'ms'
    );
    return null;
  }

  console.info(
    '[OCR] Windows Native OCR (WinRT) succeeded (' +
      context +
      '): ' +
      mappedLines.length +
      ' lines in ' +
      res.elapsedMs +
      'ms'
  );

  return {
    engine: 'windows-winrt',
    languageTag: res.languageTag,
    elapsedMs: res.elapsedMs,
    lines: mappedLines,
    blocks,
  };
}

const LARGE_FORMAT_MIN_LONG_EDGE_PT = 1224; // > 17 inches triggers tiled-OCR eligibility check
const TILED_OCR_OVERLAP_PT = 48;
const TILED_OCR_MAX_TILES = 12;

interface BlueprintTileSpec {
  index: number;
  row: number;
  col: number;
  tileXPt: number;
  tileYPt: number;
  tileWPt: number;
  tileHPt: number;
}

interface BlueprintTileGridPlan {
  cols: number;
  rows: number;
  targetTileDpi: number;
  maxTileDimPx: number;
  tileScale: number;
  achievedDpi: number;
  tiles: BlueprintTileSpec[];
}

function planBlueprintOcrTileGrid(
  pageWidthPt: number,
  pageHeightPt: number,
  speedMode: OcrSpeedMode
): BlueprintTileGridPlan {
  const targetTileDpi = speedMode === 'fast' ? 150 : 190;
  const maxTileDimPx = speedMode === 'fast' ? 2200 : 2400;
  const targetScale = targetTileDpi / 72;

  const tileSpanPt = (pageSpanPt: number, count: number): number => {
    if (count <= 1) return pageSpanPt;
    const base = pageSpanPt / count;
    const extra = count === 2 ? TILED_OCR_OVERLAP_PT : TILED_OCR_OVERLAP_PT * 2;
    return Math.min(pageSpanPt, base + extra);
  };

  let cols = Math.max(1, Math.ceil((pageWidthPt * targetScale) / maxTileDimPx));
  let rows = Math.max(1, Math.ceil((pageHeightPt * targetScale) / maxTileDimPx));

  // Expand grid if overlap margin pushes a tile past maxTileDimPx (within 12-tile cap)
  while (cols * rows < TILED_OCR_MAX_TILES) {
    const wPx = tileSpanPt(pageWidthPt, cols) * targetScale;
    const hPx = tileSpanPt(pageHeightPt, rows) * targetScale;
    const needCols = wPx > maxTileDimPx && (cols + 1) * rows <= TILED_OCR_MAX_TILES;
    const needRows = hPx > maxTileDimPx && cols * (rows + 1) <= TILED_OCR_MAX_TILES;
    if (!needCols && !needRows) break;
    if (needCols && (!needRows || wPx >= hPx)) {
      cols += 1;
    } else if (needRows) {
      rows += 1;
    } else {
      break;
    }
  }

  // Enforce maximum total tiles cap (12) for extreme sheet sizes while keeping tiles balanced
  while (cols * rows > TILED_OCR_MAX_TILES) {
    if (cols > 1 && rows > 1) {
      const nextWPxIfDropCol = tileSpanPt(pageWidthPt, cols - 1) * targetScale;
      const nextHPxIfDropRow = tileSpanPt(pageHeightPt, rows - 1) * targetScale;
      if (nextWPxIfDropCol <= nextHPxIfDropRow) {
        cols -= 1;
      } else {
        rows -= 1;
      }
    } else if (cols > 1) {
      cols -= 1;
    } else if (rows > 1) {
      rows -= 1;
    } else {
      break;
    }
  }

  const maxTileWPt = Math.max(1, tileSpanPt(pageWidthPt, cols));
  const maxTileHPt = Math.max(1, tileSpanPt(pageHeightPt, rows));
  const tileScale = Math.min(
    targetScale,
    maxTileDimPx / maxTileWPt,
    maxTileDimPx / maxTileHPt
  );
  const achievedDpi = Number((tileScale * 72).toFixed(2));

  const tiles: BlueprintTileSpec[] = [];
  let idx = 0;
  for (let row = 0; row < rows; row++) {
    const baseTop = (row * pageHeightPt) / rows;
    const baseBottom = ((row + 1) * pageHeightPt) / rows;
    const tileYPt = row > 0 ? Math.max(0, baseTop - TILED_OCR_OVERLAP_PT) : 0;
    const tileBottomPt =
      row + 1 < rows ? Math.min(pageHeightPt, baseBottom + TILED_OCR_OVERLAP_PT) : pageHeightPt;
    const tileHPt = Math.max(1, tileBottomPt - tileYPt);

    for (let col = 0; col < cols; col++) {
      const baseLeft = (col * pageWidthPt) / cols;
      const baseRight = ((col + 1) * pageWidthPt) / cols;
      const tileXPt = col > 0 ? Math.max(0, baseLeft - TILED_OCR_OVERLAP_PT) : 0;
      const tileRightPt =
        col + 1 < cols ? Math.min(pageWidthPt, baseRight + TILED_OCR_OVERLAP_PT) : pageWidthPt;
      const tileWPt = Math.max(1, tileRightPt - tileXPt);

      tiles.push({
        index: idx++,
        row,
        col,
        tileXPt,
        tileYPt,
        tileWPt,
        tileHPt,
      });
    }
  }

  return {
    cols,
    rows,
    targetTileDpi,
    maxTileDimPx,
    tileScale,
    achievedDpi,
    tiles,
  };
}

interface RenderedTileRgbaResult {
  blank: boolean;
  rgbaBuffer: ArrayBuffer;
  width: number;
  height: number;
  tileXPt: number;
  tileYPt: number;
  tileWPt: number;
  tileHPt: number;
  rasterMs: number;
}

async function renderPdfTileToImageData(params: {
  docKey: string;
  page: PDFPageProxy;
  pageWidthPt: number;
  pageHeightPt: number;
  tile: BlueprintTileSpec;
  tileScale: number;
  signal?: AbortSignal;
}): Promise<RenderedTileRgbaResult> {
  const { docKey, page, pageWidthPt, pageHeightPt, tile, tileScale, signal } = params;
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const tStart = performance.now();
  let scratchCanvas: HTMLCanvasElement | null = null;
  let pdfiumBitmap: ImageBitmap | null = null;

  try {
    // Fast path: desktop PDFium clipped region rendering (zero full-sheet allocation)
    if (pageRenderCache.isPdfiumAvailable()) {
      const pdfiumRev = pageRenderCache.getPdfiumDocRevision(docKey, 1);
      const isRegistered = pageRenderCache.isPdfiumDocRegistered(docKey, pdfiumRev);
      const knownDim = pageRenderCache.getKnownPageDimensions(docKey, page.pageNumber);
      const dimsMatch =
        !knownDim ||
        (Math.abs(knownDim.width - pageWidthPt) <= 2 &&
          Math.abs(knownDim.height - pageHeightPt) <= 2);

      if (isRegistered && dimsMatch) {
        try {
          const fullPageW = Math.max(1, Math.round(pageWidthPt * tileScale));
          const fullPageH = Math.max(1, Math.round(pageHeightPt * tileScale));
          const clipX = Math.max(0, Math.min(fullPageW - 1, Math.floor(tile.tileXPt * tileScale)));
          const clipY = Math.max(0, Math.min(fullPageH - 1, Math.floor(tile.tileYPt * tileScale)));
          const clipRight = Math.min(
            fullPageW,
            Math.ceil((tile.tileXPt + tile.tileWPt) * tileScale)
          );
          const clipBottom = Math.min(
            fullPageH,
            Math.ceil((tile.tileYPt + tile.tileHPt) * tileScale)
          );
          const clipW = Math.max(1, clipRight - clipX);
          const clipH = Math.max(1, clipBottom - clipY);

          pdfiumBitmap = await pageRenderCache.renderPageToImageBitmapViaPdfium({
            docKey,
            revision: pdfiumRev,
            pageIndex: Math.max(0, page.pageNumber - 1),
            widthPx: fullPageW,
            heightPx: fullPageH,
            clipX,
            clipY,
            clipW,
            clipH,
            tier: 'l2',
          });
          pageRenderCache.recordPdfiumRender();

          if (signal?.aborted) {
            throw new DOMException('Aborted', 'AbortError');
          }

          // Rust 1x1 solid-white sentinel for completely blank clipped tiles
          if (pdfiumBitmap.width <= 1 && pdfiumBitmap.height <= 1 && (clipW > 2 || clipH > 2)) {
            return {
              blank: true,
              rgbaBuffer: new ArrayBuffer(0),
              width: clipW,
              height: clipH,
              tileXPt: clipX / tileScale,
              tileYPt: clipY / tileScale,
              tileWPt: clipW / tileScale,
              tileHPt: clipH / tileScale,
              rasterMs: Math.round(performance.now() - tStart),
            };
          }

          const isFullPageBitmap =
            pdfiumBitmap.width >= fullPageW - 2 &&
            pdfiumBitmap.height >= fullPageH - 2 &&
            (clipW < fullPageW - 2 || clipH < fullPageH - 2);
          const srcX = isFullPageBitmap ? clipX : 0;
          const srcY = isFullPageBitmap ? clipY : 0;
          const outW = isFullPageBitmap
            ? Math.max(1, Math.min(clipW, pdfiumBitmap.width - srcX))
            : Math.max(1, pdfiumBitmap.width);
          const outH = isFullPageBitmap
            ? Math.max(1, Math.min(clipH, pdfiumBitmap.height - srcY))
            : Math.max(1, pdfiumBitmap.height);

          scratchCanvas = document.createElement('canvas');
          scratchCanvas.width = outW;
          scratchCanvas.height = outH;
          const ctx = scratchCanvas.getContext('2d', { alpha: false, willReadFrequently: true });
          if (ctx) {
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, outW, outH);
            ctx.drawImage(pdfiumBitmap, srcX, srcY, outW, outH, 0, 0, outW, outH);
            const imgData = ctx.getImageData(0, 0, outW, outH);
            const copy = new Uint8ClampedArray(imgData.data.length);
            copy.set(imgData.data);
            return {
              blank: false,
              rgbaBuffer: copy.buffer,
              width: outW,
              height: outH,
              tileXPt: clipX / tileScale,
              tileYPt: clipY / tileScale,
              tileWPt: outW / tileScale,
              tileHPt: outH / tileScale,
              rasterMs: Math.round(performance.now() - tStart),
            };
          }
        } catch (err) {
          if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
            throw err;
          }
          // Fall through to PDF.js clipped viewport transform
          if (pdfiumBitmap) {
            try {
              pdfiumBitmap.close();
            } catch {
              // ignore
            }
            pdfiumBitmap = null;
          }
          if (scratchCanvas) {
            scratchCanvas.width = 0;
            scratchCanvas.height = 0;
            scratchCanvas = null;
          }
        }
      }
    }

    // Fallback / web path: PDF.js clipped viewport translation (allocates only this tile)
    const tileW = Math.max(16, Math.round(tile.tileWPt * tileScale));
    const tileH = Math.max(16, Math.round(tile.tileHPt * tileScale));
    scratchCanvas = document.createElement('canvas');
    scratchCanvas.width = tileW;
    scratchCanvas.height = tileH;
    const ctx = scratchCanvas.getContext('2d', { alpha: false, willReadFrequently: true });
    if (!ctx) {
      throw new Error('Could not create offscreen 2D canvas for tiled blueprint OCR.');
    }

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, tileW, tileH);

    const vp = page.getViewport({
      scale: tileScale,
      offsetX: -tile.tileXPt * tileScale,
      offsetY: -tile.tileYPt * tileScale,
    });
    const renderTask = page.render({
      canvas: scratchCanvas,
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
      throw new DOMException('Aborted', 'AbortError');
    }

    const imgData = ctx.getImageData(0, 0, tileW, tileH);
    const copy = new Uint8ClampedArray(imgData.data.length);
    copy.set(imgData.data);
    return {
      blank: false,
      rgbaBuffer: copy.buffer,
      width: tileW,
      height: tileH,
      tileXPt: tile.tileXPt,
      tileYPt: tile.tileYPt,
      tileWPt: tileW / tileScale,
      tileHPt: tileH / tileScale,
      rasterMs: Math.round(performance.now() - tStart),
    };
  } finally {
    if (pdfiumBitmap) {
      try {
        pdfiumBitmap.close();
      } catch {
        // ignore
      }
      pdfiumBitmap = null;
    }
    if (scratchCanvas) {
      scratchCanvas.width = 0;
      scratchCanvas.height = 0;
      scratchCanvas = null;
    }
  }
}

interface TiledOcrCandidateBlock {
  tileIndex: number;
  block: OcrResultBlock;
  leftPt: number;
  topPt: number;
  rightPt: number;
  bottomPt: number;
  areaPt: number;
  normText: string;
  compactText: string;
}

function computeCharSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  const s1 = a.length > 160 ? a.slice(0, 160) : a;
  const s2 = b.length > 160 ? b.slice(0, 160) : b;
  const m = s1.length;
  const n = s2.length;
  // Quick length-ratio prune before DP
  if (Math.abs(m - n) / Math.max(m, n) > 0.35) {
    return 0;
  }
  const prev = new Uint16Array(n + 1);
  const curr = new Uint16Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const c1 = s1.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = c1 === s2.charCodeAt(j - 1) ? 0 : 1;
      const del = prev[j] + 1;
      const ins = curr[j - 1] + 1;
      const sub = prev[j - 1] + cost;
      curr[j] = del < ins ? (del < sub ? del : sub) : ins < sub ? ins : sub;
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return 1 - prev[n] / Math.max(m, n);
}

function areTiledSeamBlocksDuplicate(
  kept: TiledOcrCandidateBlock,
  cand: TiledOcrCandidateBlock
): boolean {
  if (kept.tileIndex === cand.tileIndex) return false;

  const interW = Math.min(kept.rightPt, cand.rightPt) - Math.max(kept.leftPt, cand.leftPt);
  if (interW <= 0) return false;
  const interH = Math.min(kept.bottomPt, cand.bottomPt) - Math.max(kept.topPt, cand.topPt);
  if (interH <= 0) return false;

  const interArea = interW * interH;
  const minArea = Math.max(1e-6, Math.min(kept.areaPt, cand.areaPt));
  const unionArea = Math.max(1e-6, kept.areaPt + cand.areaPt - interArea);
  const iou = interArea / unionArea;
  const minAreaRatio = interArea / minArea;

  if (iou < 0.45 && minAreaRatio < 0.65) {
    return false;
  }

  // Normalized text match: exact, substring, or high character similarity
  if (kept.normText === cand.normText) return true;
  if (kept.compactText.length > 0 && kept.compactText === cand.compactText) return true;

  const shorterNormLen = Math.min(kept.normText.length, cand.normText.length);
  if (
    shorterNormLen >= 2 &&
    (kept.normText.includes(cand.normText) || cand.normText.includes(kept.normText))
  ) {
    return true;
  }

  const shorterCompactLen = Math.min(kept.compactText.length, cand.compactText.length);
  if (
    shorterCompactLen >= 2 &&
    (kept.compactText.includes(cand.compactText) || cand.compactText.includes(kept.compactText))
  ) {
    return true;
  }

  if (shorterCompactLen === 1 && minAreaRatio >= 0.75) {
    if (kept.compactText.includes(cand.compactText) || cand.compactText.includes(kept.compactText)) {
      return true;
    }
  }

  const sim =
    kept.compactText.length > 0 && cand.compactText.length > 0
      ? computeCharSimilarity(kept.compactText, cand.compactText)
      : computeCharSimilarity(kept.normText, cand.normText);
  return sim >= 0.72;
}

function deduplicateTiledOcrBlocks(candidates: TiledOcrCandidateBlock[]): OcrResultBlock[] {
  if (candidates.length === 0) return [];

  // Prefer longer complete text first, then higher confidence, then larger area
  const priority = [...candidates].sort((a, b) => {
    const lenDiff = b.normText.length - a.normText.length;
    if (lenDiff !== 0) return lenDiff;
    const confDiff = b.block.confidence - a.block.confidence;
    if (Math.abs(confDiff) > 1e-4) return confDiff;
    return b.areaPt - a.areaPt;
  });

  const kept: TiledOcrCandidateBlock[] = [];
  for (let i = 0; i < priority.length; i++) {
    const cand = priority[i];
    let isDup = false;
    for (let j = 0; j < kept.length; j++) {
      if (areTiledSeamBlocksDuplicate(kept[j], cand)) {
        isDup = true;
        break;
      }
    }
    if (!isDup) {
      kept.push(cand);
    }
  }

  // Re-order merged blocks into natural top-to-bottom, left-to-right reading order
  kept.sort((a, b) => {
    const cyA = (a.topPt + a.bottomPt) * 0.5;
    const cyB = (b.topPt + b.bottomPt) * 0.5;
    const rowTol = Math.max(4, Math.min(a.bottomPt - a.topPt, b.bottomPt - b.topPt) * 0.5);
    if (Math.abs(cyA - cyB) <= rowTol) {
      return a.leftPt - b.leftPt;
    }
    return cyA - cyB;
  });

  return kept.map((item, idx) => ({
    ...item.block,
    lineIndex: idx,
  }));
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
    const resolvedPageNum =
      req.pageNumber ??
      (typeof req.pdfiumSource?.pageIndex === 'number'
        ? req.pdfiumSource.pageIndex + 1
        : undefined) ??
      req.page?.pageNumber ??
      1;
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
    } | null = null;

    if (req.sourceCanvas) {
      let baseVp: { width: number; height: number } | null =
        req.sourcePageSizePt ??
        (req.pdfiumSource &&
        req.pdfiumSource.pageWidthPt > 0 &&
        req.pdfiumSource.pageHeightPt > 0
          ? { width: req.pdfiumSource.pageWidthPt, height: req.pdfiumSource.pageHeightPt }
          : null);
      if (!baseVp) {
        const fallbackPage = req.page ?? (await req.resolveFallbackPage?.()) ?? null;
        if (req.signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        if (!fallbackPage) {
          throw new Error('Could not resolve page dimensions for canvas line detection.');
        }
        const vp = fallbackPage.getViewport({ scale: 1 });
        baseVp = { width: vp.width, height: vp.height };
      }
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
      if (req.pdfiumSource) {
        const pdfiumRendered = await renderPdfiumPageToCanvasAndImageData(
          req.pdfiumSource,
          resolvedPageNum,
          144,
          req.signal,
          1600
        );
        if (pdfiumRendered) {
          if (pdfiumRendered.isBlankWhite) {
            this.releaseLastPageRaster();
            const emptyResult: DetectLinesWithSkewResult = {
              lines: [],
              skewCandidates: [],
              skewEstimate: estimateSkewFromLines([]),
              rasterMs: pdfiumRendered.rasterMs,
              workerMs: 0,
            };
            this.linesCache.set(cacheKey, emptyResult.lines);
            this.skewCache.set(cacheKey, emptyResult);
            return emptyResult;
          }
          this.releaseLastPageRaster();
          this.lastPageRaster = {
            cacheKey,
            canvas: pdfiumRendered.canvas,
            pageWidthPt: pdfiumRendered.pageWidthPt,
            pageHeightPt: pdfiumRendered.pageHeightPt,
            ownsCanvas: true,
          };
          raster = pdfiumRendered;
        }
      }

      if (!raster) {
        const fallbackPage = req.page ?? (await req.resolveFallbackPage?.()) ?? null;
        if (req.signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        if (!fallbackPage) {
          throw new Error('Could not resolve PDF page for line detection.');
        }
        const rendered = await renderPdfPageToCanvasAndImageData(
          fallbackPage,
          144,
          req.signal,
          1600
        );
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
    const resolvedPageNum =
      req.pageNumber ??
      (typeof req.pdfiumSource?.pageIndex === 'number'
        ? req.pdfiumSource.pageIndex + 1
        : undefined) ??
      req.page?.pageNumber ??
      1;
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
    const resolvedPageNum =
      req.pageNumber ??
      (typeof req.pdfiumSource?.pageIndex === 'number'
        ? req.pdfiumSource.pageIndex + 1
        : undefined) ??
      req.page?.pageNumber ??
      1;
    const cacheKey = `${req.docKey}:p${resolvedPageNum}`;

    let raster: {
      rgbaBuffer: ArrayBuffer;
      width: number;
      height: number;
      pageWidthPt: number;
      pageHeightPt: number;
      rasterMs: number;
    } | null = null;

    if (req.sourceCanvas) {
      let baseVp: { width: number; height: number } | null =
        req.sourcePageSizePt ??
        (req.pdfiumSource &&
        req.pdfiumSource.pageWidthPt > 0 &&
        req.pdfiumSource.pageHeightPt > 0
          ? { width: req.pdfiumSource.pageWidthPt, height: req.pdfiumSource.pageHeightPt }
          : null);
      if (!baseVp) {
        const fallbackPage = req.page ?? (await req.resolveFallbackPage?.()) ?? null;
        if (req.signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        if (!fallbackPage) {
          throw new Error('Could not resolve page dimensions for text skew detection.');
        }
        const vp = fallbackPage.getViewport({ scale: 1 });
        baseVp = { width: vp.width, height: vp.height };
      }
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
      if (req.pdfiumSource) {
        const pdfiumRendered = await renderPdfiumPageToCanvasAndImageData(
          req.pdfiumSource,
          resolvedPageNum,
          120,
          req.signal,
          1280
        );
        if (pdfiumRendered) {
          if (pdfiumRendered.isBlankWhite) {
            return {
              skewEstimate: {
                angleDeg: 0,
                absAngleDeg: 0,
                confidence: 0,
                source: 'none',
                classification: 'none',
                isSparseLines: true,
                lineCountUsed: 0,
                ocrBlockCountUsed: 0,
              },
              rawBoxCount: 0,
              detMs: 0,
              rasterMs: pdfiumRendered.rasterMs,
              workerMs: 0,
            };
          }
          pdfiumRendered.canvas.width = 0;
          pdfiumRendered.canvas.height = 0;
          raster = pdfiumRendered;
        }
      }
      if (!raster) {
        const fallbackPage = req.page ?? (await req.resolveFallbackPage?.()) ?? null;
        if (req.signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        if (!fallbackPage) {
          throw new Error('Could not resolve PDF page for text skew detection.');
        }
        raster = await renderPdfPageToImageData(fallbackPage, 120, req.signal, 1280);
      }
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

    // Detect large-format blueprint pages (> 17") whose effective DPI would be crushed by single-pass cap
    const baseVp = req.page.getViewport({ scale: 1 });
    const pageWidthPt = Math.max(1, baseVp.width);
    const pageHeightPt = Math.max(1, baseVp.height);
    const maxPageDimPt = Math.max(pageWidthPt, pageHeightPt);
    if (maxPageDimPt > LARGE_FORMAT_MIN_LONG_EDGE_PT) {
      const targetTileDpi = req.speedMode === 'fast' ? 150 : 190;
      const singlePassRawScale = tier.targetDpi / 72;
      const singlePassScale =
        maxPageDimPt * singlePassRawScale > tier.maxDimPx
          ? tier.maxDimPx / maxPageDimPt
          : singlePassRawScale;
      const singlePassEffectiveDpi = singlePassScale * 72;
      if (singlePassEffectiveDpi < targetTileDpi * 0.85) {
        return await this.recognizeLargePageTiled({
          req,
          cacheKey,
          reqMultiplier,
          pageWidthPt,
          pageHeightPt,
          tTotalStart,
        });
      }
    }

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
      // Fast mode: try Windows Native OCR (WinRT) first; keep Accurate mode strictly on PaddleOCR (ONNX)
      if (req.speedMode === 'fast') {
        const nativeRes = await tryRunNativeWinRtOcr({
          context: 'page-fast',
          rgba: new Uint8Array(raster.rgbaBuffer),
          width: raster.width,
          height: raster.height,
          pageNumber: req.page.pageNumber,
          pageWidthPt: raster.pageWidthPt,
          pageHeightPt: raster.pageHeightPt,
          signal: req.signal,
        });
        if (req.signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        if (nativeRes && nativeRes.blocks.length > 0) {
          const totalMs = Math.round(performance.now() - tTotalStart);
          const nativeElapsedMs = Math.round(nativeRes.elapsedMs);
          const nativeDiag: OcrRunDiagnostics = {
            pageNumber: req.page.pageNumber,
            requestedMode: 'fast',
            targetDpi: raster.targetDpi,
            effectiveDpi: raster.effectiveDpi,
            renderScale: raster.renderScale,
            maxDimPxCap: raster.maxDimPxCap,
            pageWidthPt: raster.pageWidthPt,
            pageHeightPt: raster.pageHeightPt,
            renderedWidthPx: raster.width,
            renderedHeightPx: raster.height,
            detMaxSide: Math.max(raster.width, raster.height),
            detWidthPx: raster.width,
            detHeightPx: raster.height,
            detProbMapWidth: 0,
            detProbMapHeight: 0,
            rawBoxCount: nativeRes.lines.length,
            recognizedBlockCount: nativeRes.blocks.length,
            recTargetH: 0,
            recMaxW: 0,
            recMinTensorW: null,
            recMaxTensorW: null,
            recAvgTensorW: null,
            recMinCropPx: null,
            recMaxCropPx: null,
            rasterMs: raster.rasterMs,
            modelLoadMs: 0,
            detMs: 0,
            recMs: nativeElapsedMs,
            workerTotalMs: nativeElapsedMs,
            totalMs,
            engineRuntimeId: 'tauri-native',
            backendProvider: 'windows-winrt',
            wasmUrl: '',
            wasmNumThreads: 0,
            wasmSimd: false,
            wasmProxy: false,
            assetVersion: 'windows-winrt',
            dictLength: 0,
            recVocabSize: null,
            hasTrailingSpaceToken: null,
            spaceTokenIndex: null,
            blocksWithSpacesCount: nativeRes.blocks.filter((b) => b.text.includes(' ')).length,
            spaceGapMultiplier: reqMultiplier,
            spaceBaseRatioThreshold: 0.45,
            spaceEffectiveRatioThreshold: Number((0.45 * reqMultiplier).toFixed(3)),
            spaceEstimatedCharWidthPx: null,
            spaceAvgGlyphHeightPx: null,
            spaceOverSplitMergedCount: 0,
            modelAssets: [],
            cacheHit: false,
            timestamp: Date.now(),
          };
          this.lastDiagnosticsByPage.set(cacheKey, nativeDiag);
          this.lastRunByDoc.set(req.docKey, nativeDiag);
          this.ocrCache.set(cacheKey, {
            speedMode: 'fast',
            blocks: nativeRes.blocks,
            diagnostics: nativeDiag,
          });
          return nativeRes.blocks;
        }
      }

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

  private async recognizeLargePageTiled(params: {
    req: OcrRecognizePageRequest;
    cacheKey: string;
    reqMultiplier: number;
    pageWidthPt: number;
    pageHeightPt: number;
    tTotalStart: number;
  }): Promise<OcrResultBlock[]> {
    const { req, cacheKey, reqMultiplier, pageWidthPt, pageHeightPt, tTotalStart } = params;
    const plan = planBlueprintOcrTileGrid(pageWidthPt, pageHeightPt, req.speedMode);

    let activeTileJobId: string | null = null;
    const abortHandler = () => {
      this.cancelJob(req.jobId);
      if (activeTileJobId) {
        this.cancelJob(activeTileJobId);
      }
    };
    req.signal?.addEventListener('abort', abortHandler, { once: true });

    const allCandidates: TiledOcrCandidateBlock[] = [];
    let totalRasterMs = 0;
    let totalDetMs = 0;
    let totalRecMs = 0;
    let totalWorkerMs = 0;
    let totalRawBoxCount = 0;
    let winRtTileCount = 0;
    let onnxTileCount = 0;
    let lastOnnxDiag: WorkerOcrDiagnostics | undefined;

    try {
      for (let tIdx = 0; tIdx < plan.tiles.length; tIdx++) {
        if (req.signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }

        const tile = plan.tiles[tIdx];
        const rendered = await renderPdfTileToImageData({
          docKey: req.docKey,
          page: req.page,
          pageWidthPt,
          pageHeightPt,
          tile,
          tileScale: plan.tileScale,
          signal: req.signal,
        });
        totalRasterMs += rendered.rasterMs;

        if (req.signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        if (rendered.blank || rendered.rgbaBuffer.byteLength === 0) {
          continue;
        }

        let tileBlocks: OcrResultBlock[] | null = null;

        if (req.speedMode === 'fast') {
          const nativeRes = await tryRunNativeWinRtOcr({
            context: 'page-fast-tile',
            rgba: new Uint8Array(rendered.rgbaBuffer),
            width: rendered.width,
            height: rendered.height,
            pageNumber: req.page.pageNumber,
            pageWidthPt: rendered.tileWPt,
            pageHeightPt: rendered.tileHPt,
            padPx: 12,
            signal: req.signal,
          });
          if (req.signal?.aborted) {
            throw new DOMException('Aborted', 'AbortError');
          }
          if (nativeRes && nativeRes.blocks.length > 0) {
            tileBlocks = nativeRes.blocks;
            winRtTileCount += 1;
            const elapsed = Math.round(nativeRes.elapsedMs);
            totalRecMs += elapsed;
            totalWorkerMs += elapsed;
            totalRawBoxCount += nativeRes.lines.length;
          }
        }

        if (!tileBlocks) {
          const tileJobId = `${req.jobId}-tile-${tIdx}`;
          activeTileJobId = tileJobId;
          try {
            const res = await this.postToWorker(
              {
                type: 'recognizePage',
                jobId: tileJobId,
                pageNumber: req.page.pageNumber,
                width: rendered.width,
                height: rendered.height,
                pageWidthPt: rendered.tileWPt,
                pageHeightPt: rendered.tileHPt,
                speedMode: req.speedMode,
                spaceGapMultiplier: reqMultiplier,
                rgbaBuffer: rendered.rgbaBuffer,
              },
              [rendered.rgbaBuffer]
            );
            if (res.cancelled || req.signal?.aborted) {
              throw new DOMException('Aborted', 'AbortError');
            }
            tileBlocks = res.blocks || [];
            onnxTileCount += 1;
            if (res.diagnostics) {
              lastOnnxDiag = res.diagnostics;
              totalDetMs += res.diagnostics.detMs || 0;
              totalRecMs += res.diagnostics.recMs || 0;
              totalWorkerMs += res.diagnostics.workerTotalMs || 0;
              totalRawBoxCount += res.diagnostics.rawBoxCount || tileBlocks.length;
            } else {
              totalRawBoxCount += tileBlocks.length;
            }
          } finally {
            if (activeTileJobId === tileJobId) {
              activeTileJobId = null;
            }
          }
        }

        for (let bIdx = 0; bIdx < tileBlocks.length; bIdx++) {
          const b = tileBlocks[bIdx];
          const text = typeof b.text === 'string' ? b.text.trim().replace(/\s+/g, ' ') : '';
          if (!text) continue;

          // Offset tile-local PDF points by (+tileXPt, +tileYPt) into full-page PDF point coords
          const localLeftPt = b.x * rendered.tileWPt;
          const localTopPt = b.y * rendered.tileHPt;
          const localWidthPt = b.width * rendered.tileWPt;
          const localHeightPt = b.height * rendered.tileHPt;

          const fullLeftPt = Math.max(0, Math.min(pageWidthPt, rendered.tileXPt + localLeftPt));
          const fullTopPt = Math.max(0, Math.min(pageHeightPt, rendered.tileYPt + localTopPt));
          const fullRightPt = Math.max(
            fullLeftPt + 0.5,
            Math.min(pageWidthPt, rendered.tileXPt + localLeftPt + localWidthPt)
          );
          const fullBottomPt = Math.max(
            fullTopPt + 0.5,
            Math.min(pageHeightPt, rendered.tileYPt + localTopPt + localHeightPt)
          );

          const normX = Math.max(0, Math.min(1, fullLeftPt / pageWidthPt));
          const normY = Math.max(0, Math.min(1, fullTopPt / pageHeightPt));
          const normW = Math.max(
            0.001,
            Math.min(1 - normX, (fullRightPt - fullLeftPt) / pageWidthPt)
          );
          const normH = Math.max(
            0.001,
            Math.min(1 - normY, (fullBottomPt - fullTopPt) / pageHeightPt)
          );

          const normText = text.toUpperCase();
          const compactText = normText.replace(/[^A-Z0-9]/g, '');

          allCandidates.push({
            tileIndex: tIdx,
            leftPt: fullLeftPt,
            topPt: fullTopPt,
            rightPt: fullRightPt,
            bottomPt: fullBottomPt,
            areaPt: Math.max(0.25, (fullRightPt - fullLeftPt) * (fullBottomPt - fullTopPt)),
            normText,
            compactText,
            block: {
              ...b,
              id: `tile-${req.page.pageNumber}-${tIdx}-${bIdx}-${Math.random().toString(36).slice(2, 6)}`,
              pageNumber: req.page.pageNumber,
              text,
              x: normX,
              y: normY,
              width: normW,
              height: normH,
              confidence: Number.isFinite(b.confidence) ? Math.max(0, Math.min(1, b.confidence)) : 0,
            },
          });
        }
      }

      if (req.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      const mergedBlocks = deduplicateTiledOcrBlocks(allCandidates);
      const elapsedMs = Math.round(performance.now() - tTotalStart);
      const usedWinRtOnly = winRtTileCount > 0 && onnxTileCount === 0;
      const backendProvider = usedWinRtOnly
        ? 'windows-winrt-tiled'
        : winRtTileCount > 0 && onnxTileCount > 0
        ? 'hybrid-winrt-onnx-tiled'
        : lastOnnxDiag?.backendProvider
        ? `${lastOnnxDiag.backendProvider}-tiled`
        : 'onnx-tiled';

      const tiledDiag: OcrRunDiagnostics = {
        pageNumber: req.page.pageNumber,
        requestedMode: req.speedMode,
        targetDpi: plan.targetTileDpi,
        effectiveDpi: plan.achievedDpi,
        renderScale: Number(plan.tileScale.toFixed(4)),
        maxDimPxCap: plan.maxTileDimPx,
        pageWidthPt,
        pageHeightPt,
        renderedWidthPx: Math.round(pageWidthPt * plan.tileScale),
        renderedHeightPx: Math.round(pageHeightPt * plan.tileScale),
        detMaxSide: lastOnnxDiag?.detMaxSide ?? plan.maxTileDimPx,
        detWidthPx: lastOnnxDiag?.detWidthPx ?? Math.round(pageWidthPt * plan.tileScale),
        detHeightPx: lastOnnxDiag?.detHeightPx ?? Math.round(pageHeightPt * plan.tileScale),
        detProbMapWidth: lastOnnxDiag?.detProbMapWidth ?? 0,
        detProbMapHeight: lastOnnxDiag?.detProbMapHeight ?? 0,
        rawBoxCount: totalRawBoxCount,
        recognizedBlockCount: mergedBlocks.length,
        recTargetH: lastOnnxDiag?.recTargetH ?? 0,
        recMaxW: lastOnnxDiag?.recMaxW ?? 0,
        recMinTensorW: lastOnnxDiag?.recMinTensorW ?? null,
        recMaxTensorW: lastOnnxDiag?.recMaxTensorW ?? null,
        recAvgTensorW: lastOnnxDiag?.recAvgTensorW ?? null,
        recMinCropPx: lastOnnxDiag?.recMinCropPx ?? null,
        recMaxCropPx: lastOnnxDiag?.recMaxCropPx ?? null,
        rasterMs: totalRasterMs,
        modelLoadMs: lastOnnxDiag?.modelLoadMs ?? 0,
        detMs: totalDetMs,
        recMs: totalRecMs,
        workerTotalMs: totalWorkerMs,
        totalMs: elapsedMs,
        engineRuntimeId: usedWinRtOnly ? 'tauri-native' : this.runtimeId,
        backendProvider,
        wasmUrl: lastOnnxDiag?.wasmUrl ?? '',
        wasmNumThreads: lastOnnxDiag?.wasmNumThreads ?? 0,
        wasmSimd: lastOnnxDiag?.wasmSimd ?? false,
        wasmProxy: lastOnnxDiag?.wasmProxy ?? false,
        assetVersion: usedWinRtOnly ? 'windows-winrt' : lastOnnxDiag?.assetVersion ?? 'onnx-tiled',
        dictLength: lastOnnxDiag?.dictLength ?? 0,
        recVocabSize: lastOnnxDiag?.recVocabSize ?? null,
        hasTrailingSpaceToken: lastOnnxDiag?.hasTrailingSpaceToken ?? null,
        spaceTokenIndex: lastOnnxDiag?.spaceTokenIndex ?? null,
        blocksWithSpacesCount: mergedBlocks.filter((b) => b.text.includes(' ')).length,
        spaceGapMultiplier: reqMultiplier,
        spaceBaseRatioThreshold: lastOnnxDiag?.spaceBaseRatioThreshold ?? 0.45,
        spaceEffectiveRatioThreshold:
          lastOnnxDiag?.spaceEffectiveRatioThreshold ?? Number((0.45 * reqMultiplier).toFixed(3)),
        spaceEstimatedCharWidthPx: lastOnnxDiag?.spaceEstimatedCharWidthPx ?? null,
        spaceAvgGlyphHeightPx: lastOnnxDiag?.spaceAvgGlyphHeightPx ?? null,
        spaceOverSplitMergedCount: lastOnnxDiag?.spaceOverSplitMergedCount ?? 0,
        modelAssets: lastOnnxDiag?.modelAssets ?? [],
        cacheHit: false,
        timestamp: Date.now(),
      };

      this.lastDiagnosticsByPage.set(cacheKey, tiledDiag);
      this.lastRunByDoc.set(req.docKey, tiledDiag);
      this.ocrCache.set(cacheKey, {
        speedMode: req.speedMode,
        blocks: mergedBlocks,
        diagnostics: tiledDiag,
      });

      console.info(
        '[OCR] Tiled blueprint OCR (' +
          req.speedMode +
          '): ' +
          plan.cols +
          'x' +
          plan.rows +
          ' tiles at ' +
          Math.round(plan.achievedDpi) +
          ' DPI -> ' +
          mergedBlocks.length +
          ' blocks in ' +
          elapsedMs +
          'ms'
      );

      return mergedBlocks;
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
      // Try Windows Native OCR (WinRT) first with 24px padding and auto-upscale before waking ONNX worker
      const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
      let nativeRgba: Uint8Array | null = null;
      if (srcCtx) {
        const srcImg = srcCtx.getImageData(0, 0, srcCanvas.width, srcCanvas.height);
        nativeRgba = new Uint8Array(srcImg.data.buffer, srcImg.data.byteOffset, srcImg.data.byteLength);
      }
      if (nativeRgba) {
        const nativeRes = await tryRunNativeWinRtOcr({
          context: 'canvas-crop',
          rgba: nativeRgba,
          width: srcCanvas.width,
          height: srcCanvas.height,
          pageNumber: 0,
          pageWidthPt: srcCanvas.width,
          pageHeightPt: srcCanvas.height,
          padPx: 24,
          signal: req.signal,
        });
        if (req.signal?.aborted) return empty;
        if (nativeRes && nativeRes.lines.length > 0) {
          const sortedLines = [...nativeRes.lines].sort(
            (a, b) => a.yPx + a.heightPx * 0.5 - (b.yPx + b.heightPx * 0.5) || a.xPx - b.xPx
          );
          const outLines = sortedLines.map((l) => ({
            text: l.text,
            confidence: l.confidence,
          }));
          return {
            text: outLines.map((l) => l.text).join('\n'),
            lines: outLines,
            avgConfidence: NATIVE_WINRT_DEFAULT_CONFIDENCE,
          };
        }
      }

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

    let resolvedPage: PDFPageProxy | null = req.page ?? null;
    let pageW =
      req.pdfiumSource && req.pdfiumSource.pageWidthPt > 0 ? req.pdfiumSource.pageWidthPt : 0;
    let pageH =
      req.pdfiumSource && req.pdfiumSource.pageHeightPt > 0 ? req.pdfiumSource.pageHeightPt : 0;

    if (pageW <= 0 || pageH <= 0) {
      if (!resolvedPage && req.resolveFallbackPage) {
        resolvedPage = await req.resolveFallbackPage();
        if (req.signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
      }
      if (!resolvedPage) return [];
      const baseVp = resolvedPage.getViewport({ scale: 1 });
      pageW = Math.max(1, baseVp.width);
      pageH = Math.max(1, baseVp.height);
    }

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
    let pdfiumBitmap: ImageBitmap | null = null;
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

      let renderedViaPdfium = false;
      const pdfiumSrc = req.pdfiumSource;
      if (
        pdfiumSrc &&
        pdfiumSrc.docKey &&
        pageRenderCache.isPdfiumAvailable() &&
        Boolean(getDesktopBridge()?.renderPageRgba)
      ) {
        try {
          let activeRev = pageRenderCache.getPdfiumDocRevision(
            pdfiumSrc.docKey,
            pdfiumSrc.revision
          );
          const registered =
            pageRenderCache.isPdfiumDocRegistered(pdfiumSrc.docKey, activeRev) ||
            (await pageRenderCache.waitForPdfiumDocRegistered(pdfiumSrc.docKey, activeRev));
          if (req.signal?.aborted) {
            throw new DOMException('Aborted', 'AbortError');
          }
          if (registered) {
            activeRev = pageRenderCache.getPdfiumDocRevision(pdfiumSrc.docKey, pdfiumSrc.revision);
            const fullPageW = Math.max(1, Math.round(pageW * cropScale));
            const fullPageH = Math.max(1, Math.round(pageH * cropScale));
            const clipX = Math.max(0, Math.min(fullPageW - 1, Math.floor(cropLeftPt * cropScale)));
            const clipY = Math.max(0, Math.min(fullPageH - 1, Math.floor(cropTopPt * cropScale)));
            const clipRight = Math.min(fullPageW, Math.ceil(cropRightPt * cropScale));
            const clipBottom = Math.min(fullPageH, Math.ceil(cropBottomPt * cropScale));
            const clipW = Math.max(1, clipRight - clipX);
            const clipH = Math.max(1, clipBottom - clipY);

            pdfiumBitmap = await pageRenderCache.renderPageToImageBitmapViaPdfium({
              docKey: pdfiumSrc.docKey,
              revision: activeRev,
              pageIndex: Math.max(0, req.pageNumber - 1),
              widthPx: fullPageW,
              heightPx: fullPageH,
              clipX,
              clipY,
              clipW,
              clipH,
              tier: 'l2',
            });
            pageRenderCache.recordPdfiumRender();

            if (req.signal?.aborted) {
              throw new DOMException('Aborted', 'AbortError');
            }

            // Rust 1x1 solid-white clipped-tile sentinel => completely blank region
            if (pdfiumBitmap.width <= 1 && pdfiumBitmap.height <= 1 && (clipW > 2 || clipH > 2)) {
              ctx.restore();
              return [];
            }

            const isFullPageBitmap =
              pdfiumBitmap.width >= fullPageW - 2 &&
              pdfiumBitmap.height >= fullPageH - 2 &&
              (clipW < fullPageW - 2 || clipH < fullPageH - 2);
            const srcX = isFullPageBitmap ? clipX : 0;
            const srcY = isFullPageBitmap ? clipY : 0;
            const srcW = isFullPageBitmap
              ? Math.max(1, Math.min(clipW, pdfiumBitmap.width - srcX))
              : Math.max(1, pdfiumBitmap.width);
            const srcH = isFullPageBitmap
              ? Math.max(1, Math.min(clipH, pdfiumBitmap.height - srcY))
              : Math.max(1, pdfiumBitmap.height);
            const dstX = borderPx + (clipX - cropLeftPt * cropScale);
            const dstY = borderPx + (clipY - cropTopPt * cropScale);
            ctx.drawImage(pdfiumBitmap, srcX, srcY, srcW, srcH, dstX, dstY, clipW, clipH);
            renderedViaPdfium = true;
          }
        } catch (pdfiumErr) {
          if (req.signal?.aborted || (pdfiumErr as { name?: string })?.name === 'AbortError') {
            throw pdfiumErr;
          }
          renderedViaPdfium = false;
        } finally {
          if (pdfiumBitmap) {
            try {
              pdfiumBitmap.close();
            } catch {
              // ignore
            }
            pdfiumBitmap = null;
          }
        }
      }

      if (!renderedViaPdfium) {
        if (!resolvedPage && req.resolveFallbackPage) {
          resolvedPage = await req.resolveFallbackPage();
          if (req.signal?.aborted) {
            throw new DOMException('Aborted', 'AbortError');
          }
        }
        if (!resolvedPage) {
          ctx.restore();
          return [];
        }

        const offsetX = borderPx - cropLeftPt * cropScale;
        const offsetY = borderPx - cropTopPt * cropScale;
        const vp = resolvedPage.getViewport({
          scale: cropScale,
          offsetX,
          offsetY,
        });

        renderTask = resolvedPage.render({
          canvas,
          canvasContext: ctx,
          viewport: vp,
        });
        await renderTask.promise;
      }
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

      // Release offscreen canvas before awaiting OCR
      canvas.width = 0;
      canvas.height = 0;
      canvas = null;

      let rawBlocks: OcrResultBlock[] | null = null;
      const nativeRes = await tryRunNativeWinRtOcr({
        context: 'pdf-region',
        rgba: new Uint8Array(outRgba.buffer, outRgba.byteOffset, outRgba.byteLength),
        width: canvasW,
        height: canvasH,
        pageNumber: req.pageNumber,
        pageWidthPt: canvasW,
        pageHeightPt: canvasH,
        padPx: 24,
        signal: req.signal,
      });
      if (req.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      if (nativeRes && nativeRes.blocks.length > 0) {
        rawBlocks = nativeRes.blocks;
      }

      if (!rawBlocks) {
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
        rawBlocks = res.blocks || [];
      }

      const mapped: OcrResultBlock[] = [];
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
          source: b.source,
          lineIndex: b.lineIndex,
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
