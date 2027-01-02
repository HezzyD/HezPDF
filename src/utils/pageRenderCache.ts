import type { PDFDocumentProxy } from 'pdfjs-dist';
import type * as pdfjsLib from 'pdfjs-dist';
import type {
  BackgroundPageCacheProgress,
  LastOpenedPdfTiming,
  MemoryBreakdownSnapshot,
  PerformanceDiagnosticsSnapshot,
  RuntimeMemoryLimitsOverride,
  StructuralCacheOp,
} from '../types/pdf';
import { createPdfJsLoadingTask, ensurePdfJsWorkerConfigured } from './pdfJsConfig';
import { getDesktopBridge, type DesktopRenderEngineStatus } from './desktopBridge';
import { getPageUniversalData } from './pageDataHub';
import {
  BLUEPRINT_CACHE_OTHER_KEY,
  DEFAULT_BLUEPRINT_CACHE_SORT_ORDER,
  extractDisciplinePrefix,
  getCachedBlueprintSheetMeta,
  subscribeBlueprintSheetMeta,
} from './blueprintSheetIndex';

export interface PdfiumRenderPageParams {
  docKey: string;
  revision: number;
  pageIndex: number;
  widthPx: number;
  heightPx: number;
  clipX?: number;
  clipY?: number;
  clipW?: number;
  clipH?: number;
  tier: 'fg' | 'l2' | 'prefetch' | 'prefetch-low';
  printing?: boolean;
}

export interface PdfiumPrefetchRegionParams {
  docKey: string;
  revision: number;
  pageIndex: number;
  widthPx: number;
  heightPx: number;
  clipX?: number;
  clipY?: number;
  clipW?: number;
  clipH?: number;
  priority?: number;
}

const DEFAULT_BUDGET_MB = 1024;
const ALLOWED_BUDGET_MB_MIN = 256;
const ALLOWED_BUDGET_MB_MAX = 3072;
const DEFAULT_L2_MAX_DIMENSION_PX = 2048;
const L2_MAX_SCALE = 2.0;
const L2_WEBP_QUALITY = 0.85;
const WARM_TILE_WEBP_QUALITY = 0.88;
const BASE_APP_OVERHEAD_BYTES = 60 * 1024 * 1024;
const WORKER_DOC_OVERHEAD_BYTES = 45 * 1024 * 1024;
const MIN_REMAINING_CACHE_BUDGET_BYTES = 96 * 1024 * 1024;
const GPU_POOL_HIGH_MEM_BYTES = 224 * 1024 * 1024;
const GPU_POOL_STD_MEM_BYTES = 144 * 1024 * 1024;
const GPU_POOL_MIN_BYTES = 96 * 1024 * 1024;
const GPU_COMPOSITOR_RESERVE_BYTES = 32 * 1024 * 1024;
const GPU_USABLE_FLOOR_BYTES = 64 * 1024 * 1024;
const GPU_ZOOM_TILE_FLOOR_BYTES = 48 * 1024 * 1024;
const GPU_ZOOM_TILE_HEADROOM_BYTES = 16 * 1024 * 1024;
const GPU_L1_CAP_FLOOR_BYTES = 24 * 1024 * 1024;
const L1_PRELOAD_BUDGET_RATIO = 0.85;
const L1_PRELOAD_PAGE_RADIUS = 3;
const L1_PRELOAD_MAX_ACTIVE_SCALE = 2.2;
const MAX_CANVAS_DIM_PX = 2400;
const PDFIUM_SINGLE_PASS_MAX_DIM_PX = 4096;
const PDFIUM_SINGLE_PASS_MAX_PIXELS = 16_777_216;
const PDFIUM_SINGLE_PASS_MIN_GPU_BUDGET_BYTES = 512 * 1024 * 1024;
const PURE_SCAN_MAX_SCALE = 2.5;
const OPFS_DIR_NAME = 'hezpdf-page-cache';
const MAX_PENDING_WARM_TILE_ENCODES = 16;

function computeInitialGpuPoolCapBytes(): number {
  const devMem =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8
      : 8;
  return devMem >= 8 ? GPU_POOL_HIGH_MEM_BYTES : GPU_POOL_STD_MEM_BYTES;
}

interface LiveTabDocEntry {
  tabId: string;
  doc: PDFDocumentProxy;
  loadingTask: ReturnType<typeof createPdfJsLoadingTask>;
  bytes: Uint8Array;
  lastUsedAt: number;
}

interface L1BitmapEntry {
  key: string;
  tabId: string;
  revision: number;
  pageNumber: number;
  bitmap: ImageBitmap;
  width: number;
  height: number;
  scale: number;
  cappedAtMaxDim?: boolean;
  targetActiveScale?: number;
  byteSize: number;
  lastUsedAt: number;
}

interface L2PreviewEntry {
  key: string;
  tabId: string;
  revision: number;
  pageNumber: number;
  blob: Blob;
  width: number;
  height: number;
  byteSize: number;
  lastUsedAt: number;
}

interface WarmZoomTileEntry {
  key: string;
  tabId: string;
  revision: number;
  pageNumber: number;
  blob: Blob;
  width: number;
  height: number;
  byteSize: number;
  lastUsedAt: number;
}

export interface CachedGpuZoomTileEntry {
  key: string;
  gx: number;
  gy: number;
  bitmap: ImageBitmap;
  xPt: number;
  yPt: number;
  wPt: number;
  hPt: number;
  tileScale: number;
  byteSize: number;
  lastUsedAt: number;
  isInspectPin?: boolean;
}

interface GpuZoomTilePoolEntry {
  poolKey: string;
  tabId: string;
  revision: number;
  pageNumber: number;
  scale: number;
  scaleKey: string;
  isInspect: boolean;
  tile: CachedGpuZoomTileEntry;
}

export interface ExternalRamStats {
  textHubBytes: number;
  snapBytes: number;
  snapCachedPages: number;
  snapSpilledPages: number;
}

export interface BackgroundPrerenderConfig {
  tabId: string;
  revision: number;
  pdfDoc: PDFDocumentProxy | null;
  numPages: number;
  currentPage: number;
  activeScale: number;
  paused: boolean;
  isBlueprintMode?: boolean;
  protectedPages?: number[];
  pageDimensions?: Record<number, { width: number; height: number }>;
}

type ProgressListener = (progress: BackgroundPageCacheProgress) => void;

function makePageKey(tabId: string, revision: number, pageNumber: number): string {
  return `${tabId}::${revision}::${pageNumber}`;
}

function makeOpfsFileName(tabId: string, revision: number, pageNumber: number): string {
  const safeTab = tabId.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${safeTab}__r${revision}__p${pageNumber}.webp`;
}

function makeWarmTileOpfsFileName(key: string): string {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const safe = key.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 72);
  return `tile__${safe}_${(hash >>> 0).toString(16)}.webp`;
}

function buildOutwardOrder(numPages: number, currentPage: number): number[] {
  if (numPages <= 0) return [];
  const center = Math.max(1, Math.min(numPages, Math.round(currentPage || 1)));
  const order: number[] = [center];
  for (let delta = 1; order.length < numPages; delta++) {
    const after = center + delta;
    if (after <= numPages) order.push(after);
    const before = center - delta;
    if (before >= 1) order.push(before);
  }
  return order;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function waitForIdleSlot(timeoutMs = 200): Promise<void> {
  return new Promise((resolve) => {
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    };
    if (typeof win.requestIdleCallback === 'function') {
      win.requestIdleCallback(() => resolve(), { timeout: timeoutMs });
    } else {
      window.setTimeout(resolve, 16);
    }
  });
}

async function yieldAdaptiveBetweenPages(elapsedMs: number): Promise<void> {
  const cooldownMs = Math.max(85, Math.min(350, Math.round(elapsedMs * 0.75)));
  await sleepMs(cooldownMs);
  await waitForIdleSlot(200);
}

async function offscreenCanvasToPreviewBlob(canvas: OffscreenCanvas): Promise<Blob | null> {
  try {
    const webpBlob = await canvas.convertToBlob({
      type: 'image/webp',
      quality: L2_WEBP_QUALITY,
    });
    if (webpBlob && webpBlob.size > 0) {
      return webpBlob;
    }
  } catch {
    // fall back to PNG
  }
  try {
    const pngBlob = await canvas.convertToBlob({ type: 'image/png' });
    return pngBlob && pngBlob.size > 0 ? pngBlob : null;
  } catch {
    return null;
  }
}

function canvasToPreviewBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob(
        (webpBlob) => {
          if (webpBlob && webpBlob.size > 0) {
            resolve(webpBlob);
            return;
          }
          try {
            canvas.toBlob((pngBlob) => resolve(pngBlob), 'image/png');
          } catch {
            resolve(null);
          }
        },
        'image/webp',
        L2_WEBP_QUALITY
      );
    } catch {
      try {
        canvas.toBlob((pngBlob) => resolve(pngBlob), 'image/png');
      } catch {
        resolve(null);
      }
    }
  });
}

class PageRenderCacheManager {
  // Live PDFDocumentProxy pool across open tabs
  private tabDocs = new Map<string, LiveTabDocEntry>();
  private inFlightDocLoads = new Map<
    string,
    { bytes: Uint8Array; promise: Promise<PDFDocumentProxy> }
  >();
  private tabRevisionById = new Map<string, number>();

  // 3-Tier Page Cache + Warm Zoom Tile Cache (CPU WebP + OPFS spill)
  private l1Map = new Map<string, L1BitmapEntry>();
  private l2Map = new Map<string, L2PreviewEntry>();
  private l3Keys = new Map<string, { tabId: string; revision: number; pageNumber: number; fileName: string }>();
  private warmTileMap = new Map<string, WarmZoomTileEntry>();
  private warmTileL3Keys = new Map<
    string,
    { tabId: string; revision: number; pageNumber: number; fileName: string }
  >();
  private gpuZoomTilePool = new Map<string, GpuZoomTilePoolEntry>();
  private pureScanByKey = new Map<string, boolean>();
  private l1BytesTotal = 0;
  private l2BytesTotal = 0;
  private warmTileBytesTotal = 0;
  private gpuZoomTileBytesTotal = 0;
  private budgetBytes = DEFAULT_BUDGET_MB * 1024 * 1024;

  // Tauri-ready VRAM & L2 Resolution limits + Adaptive GPU pool
  private runtimeMemoryMode: 'browser-cap' | 'tauri-auto' = 'browser-cap';
  private baseGpuPoolCapBytes = computeInitialGpuPoolCapBytes();
  private gpuPoolCapBytes = this.baseGpuPoolCapBytes;
  private gpuCrashCutCount = 0;
  private l2MaxDimensionPx = DEFAULT_L2_MAX_DIMENSION_PX;
  private externalGpuBytesByBucket = new Map<string, number>();

  // Total-Tab RAM accounting & external hooks (pageDataHub + snapTargetQueue)
  private tabDocumentBytesById = new Map<string, number>();
  private activeTabIdForBudget: string | null = null;
  private externalRamStatsProvider: (() => ExternalRamStats) | null = null;
  private externalOverBudgetEvictor: ((activeTabId: string | null) => void) | null = null;

  // Serialized warm zoom tile WebP encoder
  private warmTileEncodeQueue: Promise<void> = Promise.resolve();
  private pendingWarmTileEncodes = 0;
  private warmTileOffscreenCanvas: OffscreenCanvas | null = null;
  private warmTileFallbackCanvas: HTMLCanvasElement | null = null;

  private invalidationEpoch = 0;

  // OPFS lazy handle
  private opfsDirPromise: Promise<FileSystemDirectoryHandle | null> | null = null;
  private opfsAvailable = true;

  // Progressive Background Pre-Render Queue
  private prerenderConfig: BackgroundPrerenderConfig | null = null;
  private blueprintCacheSortEnabled = false;
  private blueprintCacheSortOrder: string[] = [...DEFAULT_BLUEPRINT_CACHE_SORT_ORDER];
  private l2OrderVersion = 0;
  private sheetMetaUnsub: (() => void) | null = null;
  private sheetMetaSubKey: string | null = null;
  private protectedKeys = new Set<string>();
  private userActivityUntil = 0;
  private activeForegroundRenders = 0;
  private foregroundSlotBusy = false;
  private foregroundWaitQueue: Array<{
    isPrimary: boolean;
    signal?: { cancelled: boolean };
    resolve: (release: () => void) => void;
  }> = [];
  private prerenderRunning = false;
  private prerenderStage: 'idle' | 'l2-previews' | 'l1-preload' = 'idle';
  private activeRenderTask: pdfjsLib.RenderTask | null = null;
  private activeRenderTabId: string | null = null;
  private activeRenderPage: number | null = null;
  private wakeTimer: number | null = null;

  // Telemetry & Subscriptions
  private listeners = new Set<ProgressListener>();
  private lastEmitAt = 0;
  private pendingEmitTabId: string | null = null;
  private pendingEmitTimer: number | null = null;

  // Multi-process C++ PDFium engine status & document registration
  private renderEngineStatus: DesktopRenderEngineStatus | null = null;
  private pdfiumAvailable = false;
  private engineStatusInitPromise: Promise<DesktopRenderEngineStatus | null> | null = null;
  private pdfiumRegisteredDocs = new Map<
    string,
    {
      revision: number;
      mode: 'path' | 'bytes' | 'external';
      path?: string;
      bytesRef?: Uint8Array;
      ready: boolean;
      promise: Promise<boolean>;
    }
  >();
  private pdfiumDocReadyListeners = new Map<string, Set<(revision: number) => void>>();

  // Adaptive wheel-zoom debounce render timing tracker
  private pageRenderDurationMsByKey = new Map<string, number>();
  private lastTabRenderDurationMs = new Map<string, number>();

  // Real import & zoom/pan tile diagnostics
  private lastOpenedPdfTiming: LastOpenedPdfTiming | null = null;
  private pendingOpenTimingsByTab = new Map<
    string,
    {
      openStartAt: number;
      fileName: string;
      fileSizeBytes: number;
      pageCount: number;
      diskReadMs: number;
      hezInspectMs: number;
      hezRestored: boolean;
      probePdfJsMs: number;
      pdfJsLoadMs: number;
      pdfJsLoadEndAt: number | null;
      openedAt: number;
    }
  >();
  private firstPagePaintWaiters = new Map<string, Set<() => void>>();
  private tileDiagGpuHits = 0;
  private tileDiagWarmRecoveries = 0;
  private tileDiagRenders = 0;
  private tileDiagEvictions = 0;
  private tileDiagTotalRenderMs = 0;
  private pdfiumRenders = 0;
  private pdfJsFallbacks = 0;
  private pdfiumNotRegisteredWarnAt = new Map<string, number>();

  constructor() {
    if (typeof window !== 'undefined') {
      void this.initRenderEngineStatus();
    }
  }

  // ---------------------------------------------------------------------------
  // Multi-process C++ PDFium Engine Status, Registration & Pixel Producer
  // ---------------------------------------------------------------------------

  public initRenderEngineStatus(): Promise<DesktopRenderEngineStatus | null> {
    if (!this.engineStatusInitPromise) {
      this.engineStatusInitPromise = this.refreshRenderEngineStatus();
    }
    return this.engineStatusInitPromise;
  }

  public async refreshRenderEngineStatus(): Promise<DesktopRenderEngineStatus | null> {
    const desktop = getDesktopBridge();
    if (!desktop?.getRenderEngineStatus) {
      this.renderEngineStatus = null;
      this.pdfiumAvailable = false;
      return null;
    }
    try {
      const status = await desktop.getRenderEngineStatus();
      this.renderEngineStatus = status ?? null;
      this.pdfiumAvailable = Boolean(
        status?.pdfiumAvailable && typeof desktop.renderPageRgba === 'function'
      );
      return this.renderEngineStatus;
    } catch (err) {
      console.warn('[HezPDF] Failed to query PDFium render engine status:', err);
      this.pdfiumAvailable = false;
      return this.renderEngineStatus;
    }
  }

  public getRenderEngineStatus(): DesktopRenderEngineStatus | null {
    return this.renderEngineStatus;
  }

  public isPdfiumAvailable(): boolean {
    return this.pdfiumAvailable;
  }

  public subscribePdfiumDocReady(
    docKey: string,
    cb: (revision: number) => void
  ): () => void {
    if (!docKey) return () => {};
    let set = this.pdfiumDocReadyListeners.get(docKey);
    if (!set) {
      set = new Set();
      this.pdfiumDocReadyListeners.set(docKey, set);
    }
    set.add(cb);
    return () => {
      const cur = this.pdfiumDocReadyListeners.get(docKey);
      if (!cur) return;
      cur.delete(cb);
      if (cur.size === 0) {
        this.pdfiumDocReadyListeners.delete(docKey);
      }
    };
  }

  public notifyPdfiumDocReady(docKey: string, revision: number): void {
    if (!docKey) return;
    const set = this.pdfiumDocReadyListeners.get(docKey);
    if (!set || set.size === 0) return;
    for (const cb of Array.from(set)) {
      try {
        cb(revision);
      } catch {
        // ignore subscriber errors
      }
    }
  }

  public async registerPdfiumDocument(params: {
    docKey: string;
    revision: number;
    filePath?: string | null;
    bytes?: Uint8Array | null;
    useDiskPath: boolean;
  }): Promise<boolean> {
    const { docKey, revision, filePath, bytes, useDiskPath } = params;
    if (!docKey) return false;

    const desktopSync = getDesktopBridge();
    if (!desktopSync) return false;

    const trimmedPath = filePath?.trim() || '';
    const wantsPath = Boolean(useDiskPath && trimmedPath && desktopSync.registerPdfDocPath);
    const mode: 'path' | 'bytes' = wantsPath ? 'path' : 'bytes';

    if (mode === 'bytes' && (!bytes || bytes.byteLength === 0 || !desktopSync.registerPdfDocBytes)) {
      return false;
    }

    const existing = this.pdfiumRegisteredDocs.get(docKey);
    if (existing && existing.revision > revision) {
      return existing.ready ? true : existing.promise;
    }
    if (
      existing &&
      existing.revision === revision &&
      existing.mode === mode &&
      ((mode === 'path' && existing.path === trimmedPath) ||
        (mode === 'bytes' && existing.bytesRef === bytes))
    ) {
      return existing.ready ? true : existing.promise;
    }

    // Record the pending entry synchronously BEFORE awaiting initRenderEngineStatus() so
    // concurrent callers of waitForPdfiumDocRegistered(docKey, revision) never observe a stale
    // prior-revision { ready: true } entry.
    const entry = {
      revision,
      mode,
      path: mode === 'path' ? trimmedPath : undefined,
      bytesRef: mode === 'bytes' ? bytes ?? undefined : undefined,
      ready: false,
      promise: Promise.resolve(false),
    };

    const regPromise = (async () => {
      try {
        await this.initRenderEngineStatus();
        const desktop = getDesktopBridge();
        if (!this.pdfiumAvailable || !desktop) {
          if (this.pdfiumRegisteredDocs.get(docKey) === entry) {
            this.pdfiumRegisteredDocs.delete(docKey);
          }
          return false;
        }
        if (this.pdfiumRegisteredDocs.get(docKey) !== entry) {
          return false;
        }

        if (mode === 'path' && desktop.registerPdfDocPath) {
          try {
            await desktop.registerPdfDocPath(docKey, revision, trimmedPath);
          } catch (pathErr) {
            if (bytes && bytes.byteLength > 0 && desktop.registerPdfDocBytes) {
              await desktop.registerPdfDocBytes(docKey, revision, bytes);
            } else {
              throw pathErr;
            }
          }
        } else if (bytes && bytes.byteLength > 0 && desktop.registerPdfDocBytes) {
          await desktop.registerPdfDocBytes(docKey, revision, bytes);
        } else {
          if (this.pdfiumRegisteredDocs.get(docKey) === entry) {
            this.pdfiumRegisteredDocs.delete(docKey);
          }
          return false;
        }
        if (this.pdfiumRegisteredDocs.get(docKey) === entry) {
          entry.ready = true;
          this.notifyPdfiumDocReady(docKey, revision);
          return true;
        }
        return false;
      } catch (err) {
        console.warn(`[HezPDF] PDFium document registration failed for ${docKey} r${revision}:`, err);
        if (this.pdfiumRegisteredDocs.get(docKey) === entry) {
          this.pdfiumRegisteredDocs.delete(docKey);
        }
        return false;
      }
    })();

    entry.promise = regPromise;
    this.pdfiumRegisteredDocs.set(docKey, entry);
    return regPromise;
  }

  public markPdfiumDocRegisteredFromDisk(docKey: string, revision: number, path: string): void {
    if (!docKey) return;
    const trimmedPath = path?.trim() || '';
    if (!trimmedPath) return;
    this.pdfiumAvailable = true;
    const currentRev = this.tabRevisionById.get(docKey) ?? 0;
    if (revision >= currentRev) {
      this.tabRevisionById.set(docKey, revision);
    }
    this.pdfiumRegisteredDocs.set(docKey, {
      revision,
      mode: 'path',
      path: trimmedPath,
      ready: true,
      promise: Promise.resolve(true),
    });
    this.notifyPdfiumDocReady(docKey, revision);
  }

  public markPdfiumDocRegisteredExternally(docKey: string, revision: number): void {
    if (!docKey || !Number.isFinite(revision) || revision <= 0) return;
    const normalizedRev = Math.round(revision);
    this.pdfiumAvailable = true;
    const currentRev = this.tabRevisionById.get(docKey) ?? 0;
    if (normalizedRev !== currentRev) {
      this.tabRevisionById.set(docKey, normalizedRev);
    }
    this.pdfiumRegisteredDocs.set(docKey, {
      revision: normalizedRev,
      mode: 'external',
      ready: true,
      promise: Promise.resolve(true),
    });
    this.notifyPdfiumDocReady(docKey, normalizedRev);
  }

  public unregisterPdfiumDocument(docKey: string): void {
    if (!docKey) return;
    void this.cancelPdfiumPrefetch(docKey);
    this.pdfiumRegisteredDocs.delete(docKey);
    this.lastTabRenderDurationMs.delete(docKey);
    const prefix = `${docKey}::`;
    for (const key of Array.from(this.pageRenderDurationMsByKey.keys())) {
      if (key.startsWith(prefix)) {
        this.pageRenderDurationMsByKey.delete(key);
      }
    }
    const desktop = getDesktopBridge();
    if (desktop?.unregisterPdfDoc) {
      void desktop.unregisterPdfDoc(docKey).catch(() => {
        // ignore unregister errors on shutdown/close
      });
    }
  }

  public getPdfiumDocRevision(docKey: string, fallbackRevision: number): number {
    const entry = this.pdfiumRegisteredDocs.get(docKey);
    if (entry && entry.revision > 0) {
      return entry.revision;
    }
    const tabRev = this.tabRevisionById.get(docKey);
    if (typeof tabRev === 'number' && tabRev > 0) {
      return tabRev;
    }
    return fallbackRevision > 0 ? fallbackRevision : 1;
  }

  public isPdfiumDocRegistered(docKey: string, revision: number): boolean {
    if (!this.pdfiumAvailable) return false;
    const entry = this.pdfiumRegisteredDocs.get(docKey);
    return Boolean(entry && entry.revision === revision && entry.ready);
  }

  public async waitForPdfiumDocRegistered(docKey: string, revision: number): Promise<boolean> {
    const matchesRevision = (entryRev: number) =>
      revision <= 0 ? entryRev > 0 : entryRev >= revision;

    const immediateEntry = this.pdfiumRegisteredDocs.get(docKey);
    if (
      this.pdfiumAvailable &&
      immediateEntry &&
      immediateEntry.ready &&
      matchesRevision(immediateEntry.revision)
    ) {
      return true;
    }
    if (this.engineStatusInitPromise) {
      await this.engineStatusInitPromise;
    }
    if (!this.pdfiumAvailable) return false;

    let guard = 0;
    while (guard < 8) {
      guard += 1;
      const entry = this.pdfiumRegisteredDocs.get(docKey);
      if (!entry) return false;
      if (entry.ready) {
        return matchesRevision(entry.revision);
      }
      const ok = await entry.promise;
      const latest = this.pdfiumRegisteredDocs.get(docKey);
      if (!latest) return false;
      if (latest !== entry) {
        // A newer pending registration superseded `entry` while awaiting; verify/await it too.
        continue;
      }
      return Boolean(ok && latest.ready && matchesRevision(latest.revision));
    }
    const finalEntry = this.pdfiumRegisteredDocs.get(docKey);
    return Boolean(finalEntry && finalEntry.ready && matchesRevision(finalEntry.revision));
  }

  public async renderPageToImageBitmapViaPdfium(
    params: PdfiumRenderPageParams
  ): Promise<ImageBitmap> {
    const desktop = getDesktopBridge();
    if (!this.pdfiumAvailable || !desktop?.renderPageRgba) {
      throw new Error('PDFium desktop renderer is not available');
    }
    if (typeof createImageBitmap !== 'function') {
      throw new Error('createImageBitmap is not supported in this runtime');
    }

    const widthPx = Math.max(1, Math.round(params.widthPx));
    const heightPx = Math.max(1, Math.round(params.heightPx));
    const req: Parameters<NonNullable<typeof desktop.renderPageRgba>>[0] = {
      docKey: params.docKey,
      revision: params.revision,
      pageIndex: Math.max(0, Math.round(params.pageIndex)),
      widthPx,
      heightPx,
      tier: params.tier,
      ...(params.printing ? { printing: true } : {}),
    };
    if (
      params.clipX !== undefined &&
      params.clipY !== undefined &&
      params.clipW !== undefined &&
      params.clipH !== undefined
    ) {
      req.clipX = Math.max(0, Math.round(params.clipX));
      req.clipY = Math.max(0, Math.round(params.clipY));
      req.clipW = Math.max(1, Math.round(params.clipW));
      req.clipH = Math.max(1, Math.round(params.clipH));
    }

    const rawBuf = await desktop.renderPageRgba(req);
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
      throw new Error('PDFium returned an invalid RGBA buffer');
    }

    if (byteLength < 8) {
      throw new Error(`PDFium RGBA buffer too small (${byteLength} bytes)`);
    }

    // Fast path for Rust's 12-byte solid-white clipped-tile sentinel (8-byte w/h header + "WHIT" magic)
    if (
      byteLength === 12 &&
      new DataView(buf, byteOffset, 12).getUint32(8, true) === 0x54494857
    ) {
      return await createImageBitmap(
        new ImageData(new Uint8ClampedArray([255, 255, 255, 255]), 1, 1)
      );
    }

    const header = new DataView(buf, byteOffset, 8);
    const w = header.getUint32(0, true);
    const h = header.getUint32(4, true);
    const expectedPixelBytes = w * h * 4;
    if (w <= 0 || h <= 0 || byteLength < 8 + expectedPixelBytes) {
      throw new Error(`Invalid PDFium RGBA dimensions (${w}x${h} in ${byteLength} bytes)`);
    }

    const pixels = new Uint8ClampedArray(buf, byteOffset + 8, expectedPixelBytes);
    const imageData = new ImageData(pixels, w, h);
    return await createImageBitmap(imageData);
  }

  public async prefetchPdfiumRegion(params: PdfiumPrefetchRegionParams): Promise<void> {
    if (!params.docKey || !this.pdfiumAvailable) return;
    if (!this.isPdfiumDocRegistered(params.docKey, params.revision)) return;
    const desktop = getDesktopBridge();
    if (!desktop?.prefetchPageRegion) return;

    const widthPx = Math.max(1, Math.round(params.widthPx));
    const heightPx = Math.max(1, Math.round(params.heightPx));
    const req: Parameters<NonNullable<typeof desktop.prefetchPageRegion>>[0] = {
      docKey: params.docKey,
      revision: params.revision,
      pageIndex: Math.max(0, Math.round(params.pageIndex)),
      widthPx,
      heightPx,
    };
    if (
      params.clipX !== undefined &&
      params.clipY !== undefined &&
      params.clipW !== undefined &&
      params.clipH !== undefined
    ) {
      req.clipX = Math.max(0, Math.round(params.clipX));
      req.clipY = Math.max(0, Math.round(params.clipY));
      req.clipW = Math.max(1, Math.round(params.clipW));
      req.clipH = Math.max(1, Math.round(params.clipH));
    }
    if (params.priority !== undefined) {
      req.priority = params.priority;
    }

    try {
      await desktop.prefetchPageRegion(req);
    } catch {
      // No-op cleanly on background prefetch cancellation or error
    }
  }

  public async cancelPdfiumPrefetch(docKey: string): Promise<void> {
    if (!docKey || !this.pdfiumAvailable) return;
    if (!this.pdfiumRegisteredDocs.has(docKey)) return;
    const desktop = getDesktopBridge();
    if (!desktop?.cancelRenderPrefetch) return;

    try {
      await desktop.cancelRenderPrefetch(docKey);
    } catch {
      // No-op cleanly on cancellation error
    }
  }

  public canUseHighSinglePassCap(): boolean {
    return (
      this.pdfiumAvailable &&
      this.runtimeMemoryMode === 'tauri-auto' &&
      this.getEffectiveGpuPoolCapBytes() >= PDFIUM_SINGLE_PASS_MIN_GPU_BUDGET_BYTES
    );
  }

  public resolveSinglePassMaxDimPx(
    baseWidthPt: number,
    baseHeightPt: number,
    rawRenderScale: number,
    defaultMaxDimPx = MAX_CANVAS_DIM_PX
  ): number {
    if (!this.canUseHighSinglePassCap()) {
      return defaultMaxDimPx;
    }
    const safeW = Math.max(1, baseWidthPt);
    const safeH = Math.max(1, baseHeightPt);
    const widthPx = Math.max(1, Math.round(safeW * rawRenderScale));
    const heightPx = Math.max(1, Math.round(safeH * rawRenderScale));
    if (widthPx * heightPx <= PDFIUM_SINGLE_PASS_MAX_PIXELS) {
      return Math.max(defaultMaxDimPx, PDFIUM_SINGLE_PASS_MAX_DIM_PX);
    }
    return defaultMaxDimPx;
  }

  // ---------------------------------------------------------------------------
  // Adaptive Wheel-Zoom Settle Timing
  // ---------------------------------------------------------------------------

  public recordPageRenderDuration(tabId: string, pageNumber: number, elapsedMs: number): void {
    if (!tabId || !Number.isFinite(elapsedMs) || elapsedMs < 0) return;
    const clamped = Math.min(10000, elapsedMs);
    const key = `${tabId}::${pageNumber}`;
    const prev = this.pageRenderDurationMsByKey.get(key);
    const smoothed = prev !== undefined ? prev * 0.4 + clamped * 0.6 : clamped;
    this.pageRenderDurationMsByKey.set(key, smoothed);
    this.lastTabRenderDurationMs.set(tabId, smoothed);
    if (this.pageRenderDurationMsByKey.size > 256) {
      const oldestKey = this.pageRenderDurationMsByKey.keys().next().value;
      if (oldestKey !== undefined) {
        this.pageRenderDurationMsByKey.delete(oldestKey);
      }
    }
  }

  public getAdaptiveWheelZoomDebounceMs(tabId?: string | null, pageNumber?: number): number {
    let ms: number | undefined;
    if (tabId && pageNumber !== undefined) {
      ms = this.pageRenderDurationMsByKey.get(`${tabId}::${pageNumber}`);
    }
    if (ms === undefined && tabId) {
      ms = this.lastTabRenderDurationMs.get(tabId);
    }
    if (ms === undefined || ms < 100) {
      return 35;
    }
    if (ms > 250) {
      // Heavy page (>250ms): step up into the 120-150ms settle window
      const extra = Math.min(30, Math.round(((ms - 250) / 350) * 30));
      return 120 + extra;
    }
    // Moderate page (100-250ms): interpolate smoothly from 35ms -> 120ms
    const t = (ms - 100) / 150;
    return Math.round(35 + t * 85);
  }

  // ---------------------------------------------------------------------------
  // Live Tab PDFDocumentProxy Cache
  // ---------------------------------------------------------------------------

  public getTabRevision(tabId: string): number {
    let rev = this.tabRevisionById.get(tabId);
    if (rev === undefined) {
      rev = 1;
      this.tabRevisionById.set(tabId, rev);
    }
    return rev;
  }

  public getCachedTabPdfDoc(tabId: string, bytes: Uint8Array): PDFDocumentProxy | null {
    const existing = this.tabDocs.get(tabId);
    if (existing && existing.bytes === bytes) {
      existing.lastUsedAt = Date.now();
      return existing.doc;
    }
    return null;
  }

  public async getOrLoadTabPdfDoc(tabId: string, bytes: Uint8Array): Promise<PDFDocumentProxy> {
    const existing = this.tabDocs.get(tabId);
    if (existing && existing.bytes === bytes) {
      existing.lastUsedAt = Date.now();
      return existing.doc;
    }

    const inFlight = this.inFlightDocLoads.get(tabId);
    if (inFlight && inFlight.bytes === bytes) {
      return inFlight.promise;
    }

    await ensurePdfJsWorkerConfigured();

    const existingAfterWorker = this.tabDocs.get(tabId);
    if (existingAfterWorker && existingAfterWorker.bytes === bytes) {
      existingAfterWorker.lastUsedAt = Date.now();
      return existingAfterWorker.doc;
    }

    const inFlightAfterWorker = this.inFlightDocLoads.get(tabId);
    if (inFlightAfterWorker && inFlightAfterWorker.bytes === bytes) {
      return inFlightAfterWorker.promise;
    }

    const loadingTask = createPdfJsLoadingTask(bytes);
    const loadPromise = loadingTask.promise
      .then((doc) => {
        const currentInFlight = this.inFlightDocLoads.get(tabId);
        if (currentInFlight && currentInFlight.promise === loadPromise) {
          this.inFlightDocLoads.delete(tabId);
        } else {
          // Superseded by a newer load for the same tab
          try {
            void loadingTask.destroy();
          } catch {
            // ignore
          }
          return doc;
        }

        const prev = this.tabDocs.get(tabId);
        if (prev && prev.doc !== doc) {
          try {
            void prev.loadingTask.destroy();
          } catch {
            // ignore
          }
        }

        this.tabDocs.set(tabId, {
          tabId,
          doc,
          loadingTask,
          bytes,
          lastUsedAt: Date.now(),
        });
        this.getTabRevision(tabId);
        this.evictExcessTabDocs(tabId);
        return doc;
      })
      .catch((err) => {
        const currentInFlight = this.inFlightDocLoads.get(tabId);
        if (currentInFlight && currentInFlight.promise === loadPromise) {
          this.inFlightDocLoads.delete(tabId);
        }
        try {
          void loadingTask.destroy();
        } catch {
          // ignore
        }
        throw err;
      });

    this.inFlightDocLoads.set(tabId, { bytes, promise: loadPromise });
    return loadPromise;
  }

  public updateTabBytesRefSilently(tabId: string, newBytes: Uint8Array): void {
    const existing = this.tabDocs.get(tabId);
    if (existing) {
      existing.bytes = newBytes;
      existing.lastUsedAt = Date.now();
    }
  }

  public destroyTabPdfDoc(tabId: string): void {
    this.inFlightDocLoads.delete(tabId);
    const existing = this.tabDocs.get(tabId);
    if (existing) {
      this.tabDocs.delete(tabId);
      try {
        void existing.loadingTask.destroy();
      } catch {
        // ignore
      }
    }
    // Keep warm & GPU zoom tiles across tab switches / PDF.js worker eviction;
    // they are cleared on tab close/invalidation, document mutation, or global LRU eviction.
  }

  private getDocumentsAndEngineBytes(): number {
    let tabBinaryBytes = 0;
    for (const bytes of this.tabDocumentBytesById.values()) {
      tabBinaryBytes += bytes;
    }
    return (
      tabBinaryBytes +
      this.tabDocs.size * WORKER_DOC_OVERHEAD_BYTES +
      BASE_APP_OVERHEAD_BYTES
    );
  }

  private getDynamicMaxLiveTabDocs(): number {
    const fixedBaseline = this.getDocumentsAndEngineBytes();
    const remainingCacheBudget = Math.max(
      MIN_REMAINING_CACHE_BUDGET_BYTES,
      this.budgetBytes - fixedBaseline
    );
    if (this.budgetBytes <= 512 * 1024 * 1024 || remainingCacheBudget < 200 * 1024 * 1024) {
      return 2;
    }
    if (this.budgetBytes <= 1024 * 1024 * 1024 || remainingCacheBudget < 450 * 1024 * 1024) {
      return 4;
    }
    if (this.budgetBytes < 2048 * 1024 * 1024) {
      return 6;
    }
    return 8;
  }

  private evictExcessTabDocs(protectedTabId: string): void {
    const maxLiveTabs = this.getDynamicMaxLiveTabDocs();
    while (this.tabDocs.size > maxLiveTabs) {
      let oldestTabId: string | null = null;
      let oldestTime = Infinity;
      for (const [id, entry] of this.tabDocs.entries()) {
        if (id === protectedTabId) continue;
        if (entry.lastUsedAt < oldestTime) {
          oldestTime = entry.lastUsedAt;
          oldestTabId = id;
        }
      }
      if (!oldestTabId) break;
      this.destroyTabPdfDoc(oldestTabId);
    }
  }

  // ---------------------------------------------------------------------------
  // Total-Tab RAM Target, Tauri-Ready VRAM/L2 Hook & Eviction
  // ---------------------------------------------------------------------------

  public registerExternalRamHooks(hooks: {
    getStats: () => ExternalRamStats;
    evictInactive: (activeTabId: string | null) => void;
  }): void {
    this.externalRamStatsProvider = hooks.getStats;
    this.externalOverBudgetEvictor = hooks.evictInactive;
  }

  public reportTabDocumentBytes(
    tabBytesMap: Record<string, number>,
    activeTabId: string | null
  ): void {
    this.tabDocumentBytesById.clear();
    for (const [id, bytes] of Object.entries(tabBytesMap)) {
      if (Number.isFinite(bytes) && bytes > 0) {
        this.tabDocumentBytesById.set(id, Math.round(bytes));
      }
    }
    this.activeTabIdForBudget = activeTabId;
    this.evictExcessTabDocs(activeTabId || '');
    this.enforceBudget();
    if (this.prerenderConfig) {
      this.emitProgress(this.prerenderConfig.tabId, false);
    }
  }

  public configureRuntimeMemoryLimits(override: RuntimeMemoryLimitsOverride | null): void {
    if (!override || override.mode === 'browser-cap' || !override.vramCapBytes) {
      this.runtimeMemoryMode = 'browser-cap';
      this.baseGpuPoolCapBytes = computeInitialGpuPoolCapBytes();
      this.l2MaxDimensionPx = override?.l2MaxDimensionPx
        ? Math.max(1024, Math.min(4096, Math.round(override.l2MaxDimensionPx)))
        : DEFAULT_L2_MAX_DIMENSION_PX;
    } else {
      const suppliedVram = Math.max(GPU_POOL_MIN_BYTES, Math.round(override.vramCapBytes));
      this.runtimeMemoryMode = override.mode ?? 'tauri-auto';
      // Reserve 10% VRAM safety margin when real OS VRAM is supplied by Tauri
      this.baseGpuPoolCapBytes = Math.max(GPU_POOL_MIN_BYTES, Math.round(suppliedVram * 0.9));
      this.l2MaxDimensionPx = override.l2MaxDimensionPx
        ? Math.max(1024, Math.min(4096, Math.round(override.l2MaxDimensionPx)))
        : suppliedVram >= 1024 * 1024 * 1024
        ? 3840
        : suppliedVram >= 512 * 1024 * 1024
        ? 2400
        : DEFAULT_L2_MAX_DIMENSION_PX;
    }

    this.gpuPoolCapBytes = Math.max(
      GPU_POOL_MIN_BYTES,
      Math.round(this.baseGpuPoolCapBytes * Math.pow(0.75, this.gpuCrashCutCount))
    );
    this.enforceBudget();
    if (this.prerenderConfig) {
      this.emitProgress(this.prerenderConfig.tabId, true);
    }
  }

  public setBudgetMb(mb: number): void {
    const clamped = Math.max(
      ALLOWED_BUDGET_MB_MIN,
      Math.min(ALLOWED_BUDGET_MB_MAX, Math.round(mb || DEFAULT_BUDGET_MB))
    );
    this.budgetBytes = clamped * 1024 * 1024;
    const desktop = getDesktopBridge();
    if (desktop?.setRenderCacheBudgetMb) {
      const rustBudgetMb = Math.round(Math.max(128, Math.min(4096, clamped * 0.5)));
      void desktop.setRenderCacheBudgetMb(rustBudgetMb);
      if (this.renderEngineStatus) {
        this.renderEngineStatus = {
          ...this.renderEngineStatus,
          rustCacheMaxBytes: rustBudgetMb * 1024 * 1024,
        };
      }
    }
    this.evictExcessTabDocs(this.activeTabIdForBudget || '');
    this.enforceBudget();
    if (this.prerenderConfig) {
      this.emitProgress(this.prerenderConfig.tabId, true);
      this.schedulePrerenderLoop(50);
    }
  }

  public getRamUsedBytes(): number {
    const ext = this.externalRamStatsProvider?.() ?? {
      textHubBytes: 0,
      snapBytes: 0,
      snapCachedPages: 0,
      snapSpilledPages: 0,
    };
    return (
      this.getDocumentsAndEngineBytes() +
      this.l2BytesTotal +
      this.warmTileBytesTotal +
      ext.textHubBytes +
      ext.snapBytes
    );
  }

  public setPagePureScan(tabId: string, revision: number, pageNumber: number, isPureScan: boolean): void {
    const key = makePageKey(tabId, revision, pageNumber);
    const prev = this.pureScanByKey.get(key);
    this.pureScanByKey.set(key, isPureScan);
    if (prev === true && !isPureScan) {
      const existingL1 = this.l1Map.get(key);
      if (existingL1) {
        this.l1Map.delete(key);
        this.l1BytesTotal = Math.max(0, this.l1BytesTotal - existingL1.byteSize);
        try {
          existingL1.bitmap.close();
        } catch {
          // ignore
        }
      }
    }
  }

  private getEffectiveGpuPoolCapBytes(): number {
    if (this.runtimeMemoryMode === 'tauri-auto') {
      return this.gpuPoolCapBytes;
    }
    return Math.min(this.gpuPoolCapBytes, Math.round(this.budgetBytes * 0.5));
  }

  private getUsableGpuBytes(): number {
    return Math.max(
      GPU_USABLE_FLOOR_BYTES,
      this.getEffectiveGpuPoolCapBytes() - GPU_COMPOSITOR_RESERVE_BYTES
    );
  }

  private getExternalGpuBytesTotal(excludeBucketId?: string): number {
    let total = 0;
    for (const [bucketId, bytes] of this.externalGpuBytesByBucket.entries()) {
      if (excludeBucketId && bucketId === excludeBucketId) continue;
      total += bytes;
    }
    return total;
  }

  public reportExternalGpuBytes(bucketId: string, bytes: number): void {
    const safeBytes = Math.max(0, Math.round(Number.isFinite(bytes) ? bytes : 0));
    const prev = this.externalGpuBytesByBucket.get(bucketId) ?? 0;
    if (safeBytes === 0) {
      if (prev === 0) return;
      this.externalGpuBytesByBucket.delete(bucketId);
    } else {
      if (prev === safeBytes) return;
      this.externalGpuBytesByBucket.set(bucketId, safeBytes);
    }
    this.enforceBudget();
  }

  public getAvailableZoomTileBudgetBytes(): number {
    const usableGpuBytes = this.getUsableGpuBytes();
    const liveDisplayAndScratchBytes = this.getExternalGpuBytesTotal('zoom-tiles');
    return Math.max(
      GPU_ZOOM_TILE_FLOOR_BYTES,
      usableGpuBytes - liveDisplayAndScratchBytes - GPU_ZOOM_TILE_HEADROOM_BYTES
    );
  }

  public notifyGpuContextLost(): void {
    this.gpuCrashCutCount += 1;
    const nextCap = Math.max(GPU_POOL_MIN_BYTES, Math.round(this.gpuPoolCapBytes * 0.75));
    if (nextCap !== this.gpuPoolCapBytes) {
      this.gpuPoolCapBytes = nextCap;
    }
    this.enforceBudget();
    if (this.prerenderConfig) {
      this.emitProgress(this.prerenderConfig.tabId, true);
    }
  }

  public resetGpuCrashCap(): void {
    this.gpuCrashCutCount = 0;
    this.gpuPoolCapBytes = this.baseGpuPoolCapBytes;
    this.enforceBudget();
    if (this.prerenderConfig) {
      this.emitProgress(this.prerenderConfig.tabId, true);
      this.schedulePrerenderLoop(50);
    }
  }

  public hasQueuedForegroundRender(): boolean {
    return this.foregroundWaitQueue.length > 0;
  }

  private getEffectiveL1CapBytes(): number {
    const usableGpuBytes = this.getUsableGpuBytes();
    const totalExternalGpuBytes = this.getExternalGpuBytesTotal();
    return Math.max(GPU_L1_CAP_FLOOR_BYTES, usableGpuBytes - totalExternalGpuBytes);
  }

  private getEffectiveProtectedKeys(extraProtectedKeys?: Set<string>): Set<string> {
    if (!extraProtectedKeys || extraProtectedKeys.size === 0) {
      return this.protectedKeys;
    }
    const merged = new Set<string>(this.protectedKeys);
    for (const k of extraProtectedKeys) merged.add(k);
    return merged;
  }

  public enforceBudget(extraProtectedKeys?: Set<string>): void {
    const protectedSet = this.getEffectiveProtectedKeys(extraProtectedKeys);
    const effectiveL1CapBytes = this.getEffectiveL1CapBytes();

    // 1. Enforce GPU pool ceiling independently (Display + Scratch + Active/Stashed Zoom Tiles + L1 <= usableGpuBytes)
    while (this.l1BytesTotal + this.gpuZoomTileBytesTotal > effectiveL1CapBytes) {
      // 1a. First consider oldest unprotected stashed GPU zoom tile (preferring inactive tabs),
      // spilling it to the warm CPU WebP cache so switching back remains fast even under VRAM pressure.
      let oldestPoolKey: string | null = null;
      let oldestPoolTime = Infinity;
      for (const [k, entry] of this.gpuZoomTilePool.entries()) {
        const pageKey = makePageKey(entry.tabId, entry.revision, entry.pageNumber);
        if (protectedSet.has(pageKey)) continue;
        // Slightly prioritize evicting inactive-tab stashed tiles before active-tab tiles
        const effectiveTs =
          entry.tabId === this.activeTabIdForBudget
            ? entry.tile.lastUsedAt + 60_000
            : entry.tile.lastUsedAt;
        if (effectiveTs < oldestPoolTime) {
          oldestPoolTime = effectiveTs;
          oldestPoolKey = k;
        }
      }

      let oldestL1Key: string | null = null;
      let oldestL1Time = Infinity;
      for (const [k, entry] of this.l1Map.entries()) {
        if (protectedSet.has(k)) continue;
        if (entry.lastUsedAt < oldestL1Time) {
          oldestL1Time = entry.lastUsedAt;
          oldestL1Key = k;
        }
      }

      if (!oldestPoolKey && !oldestL1Key) break;

      if (oldestPoolKey && (!oldestL1Key || oldestPoolTime <= oldestL1Time)) {
        const poolEntry = this.gpuZoomTilePool.get(oldestPoolKey);
        if (!poolEntry) break;
        this.gpuZoomTilePool.delete(oldestPoolKey);
        this.gpuZoomTileBytesTotal = Math.max(
          0,
          this.gpuZoomTileBytesTotal - poolEntry.tile.byteSize
        );
        if (poolEntry.tile.bitmap.width > 0 && poolEntry.tile.bitmap.height > 0) {
          const warmKey = `${poolEntry.tabId}::${poolEntry.revision}::${poolEntry.pageNumber}::${poolEntry.scaleKey}::${poolEntry.tile.gx}:${poolEntry.tile.gy}`;
          void this.putWarmZoomTileFromBitmap(
            warmKey,
            poolEntry.tabId,
            poolEntry.revision,
            poolEntry.pageNumber,
            poolEntry.tile.bitmap
          );
        } else {
          try {
            poolEntry.tile.bitmap.close();
          } catch {
            // ignore
          }
        }
        continue;
      }

      if (!oldestL1Key) break;
      const entry = this.l1Map.get(oldestL1Key);
      if (!entry) break;
      this.l1Map.delete(oldestL1Key);
      this.l1BytesTotal = Math.max(0, this.l1BytesTotal - entry.byteSize);
      try {
        entry.bitmap.close();
      } catch {
        // ignore
      }
    }

    // 2. Enforce Total Tab RAM Target across all CPU caches:
    //    warm zoom tiles -> OPFS, then L2 previews -> OPFS, then inactive text hub / snap targets, then inactive worker docs
    let extStats = this.externalRamStatsProvider?.() ?? {
      textHubBytes: 0,
      snapBytes: 0,
      snapCachedPages: 0,
      snapSpilledPages: 0,
    };
    let ranExternalEvictor = false;

    const getCurrentEstimatedRam = () =>
      this.getDocumentsAndEngineBytes() +
      this.l2BytesTotal +
      this.warmTileBytesTotal +
      extStats.textHubBytes +
      extStats.snapBytes;

    while (getCurrentEstimatedRam() > this.budgetBytes) {
      // 2a. Spill oldest unprotected warm zoom tile WebP blob to OPFS first
      let oldestWarmKey: string | null = null;
      let oldestWarmTime = Infinity;
      for (const [k, entry] of this.warmTileMap.entries()) {
        const pageKey = makePageKey(entry.tabId, entry.revision, entry.pageNumber);
        if (protectedSet.has(pageKey) && this.warmTileMap.size <= 8) continue;
        if (entry.lastUsedAt < oldestWarmTime) {
          oldestWarmTime = entry.lastUsedAt;
          oldestWarmKey = k;
        }
      }
      if (oldestWarmKey) {
        const entry = this.warmTileMap.get(oldestWarmKey);
        if (entry) {
          this.warmTileMap.delete(oldestWarmKey);
          this.warmTileBytesTotal = Math.max(0, this.warmTileBytesTotal - entry.byteSize);
          void this.spillWarmTileToOpfs(entry);
          continue;
        }
      }

      // 2b. Spill oldest unprotected L2 WebP preview to OPFS
      let oldestL2Key: string | null = null;
      let oldestL2Time = Infinity;
      for (const [k, entry] of this.l2Map.entries()) {
        if (protectedSet.has(k)) continue;
        if (entry.lastUsedAt < oldestL2Time) {
          oldestL2Time = entry.lastUsedAt;
          oldestL2Key = k;
        }
      }
      if (oldestL2Key) {
        const entry = this.l2Map.get(oldestL2Key);
        if (entry) {
          this.l2Map.delete(oldestL2Key);
          this.l2BytesTotal = Math.max(0, this.l2BytesTotal - entry.byteSize);
          void this.spillBlobToOpfs(entry);
          continue;
        }
      }

      // 2c. Evict inactive-tab text hub & spill excess snap targets via registered callbacks
      if (!ranExternalEvictor && this.externalOverBudgetEvictor) {
        ranExternalEvictor = true;
        try {
          this.externalOverBudgetEvictor(this.activeTabIdForBudget);
        } catch {
          // ignore
        }
        extStats = this.externalRamStatsProvider?.() ?? extStats;
        continue;
      }

      // 2d. Evict oldest inactive PDF.js worker doc if > 1 live doc remains
      if (this.tabDocs.size > 1) {
        let oldestInactiveTab: string | null = null;
        let oldestTime = Infinity;
        for (const [id, entry] of this.tabDocs.entries()) {
          if (id === this.activeTabIdForBudget) continue;
          if (entry.lastUsedAt < oldestTime) {
            oldestTime = entry.lastUsedAt;
            oldestInactiveTab = id;
          }
        }
        if (oldestInactiveTab) {
          this.destroyTabPdfDoc(oldestInactiveTab);
          continue;
        }
      }

      // Only protected active-tab baseline remains
      break;
    }
  }

  // ---------------------------------------------------------------------------
  // OPFS Cold Storage (L3) — Graceful fallback when unavailable
  // ---------------------------------------------------------------------------

  private async getOpfsDir(): Promise<FileSystemDirectoryHandle | null> {
    if (!this.opfsAvailable) return null;
    if (this.opfsDirPromise) return this.opfsDirPromise;

    this.opfsDirPromise = (async () => {
      try {
        if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) {
          this.opfsAvailable = false;
          return null;
        }
        const root = await navigator.storage.getDirectory();
        return await root.getDirectoryHandle(OPFS_DIR_NAME, { create: true });
      } catch {
        this.opfsAvailable = false;
        return null;
      }
    })();

    return this.opfsDirPromise;
  }

  private async spillBlobToOpfs(entry: L2PreviewEntry): Promise<void> {
    const epochAtStart = this.invalidationEpoch;
    const dir = await this.getOpfsDir();
    if (!dir || this.invalidationEpoch !== epochAtStart) return;
    const fileName = makeOpfsFileName(entry.tabId, entry.revision, entry.pageNumber);
    try {
      const fileHandle = await dir.getFileHandle(fileName, { create: true });
      const writable = await fileHandle.createWritable();
      await writable.write(entry.blob);
      await writable.close();
      if (this.invalidationEpoch === epochAtStart) {
        this.l3Keys.set(entry.key, {
          tabId: entry.tabId,
          revision: entry.revision,
          pageNumber: entry.pageNumber,
          fileName,
        });
        this.emitProgress(entry.tabId, false);
      } else {
        try {
          await dir.removeEntry(fileName);
        } catch {
          // ignore
        }
      }
    } catch {
      // OPFS unavailable or quota exceeded — degrade silently to RAM-only eviction
    }
  }

  private async readBlobFromOpfs(key: string): Promise<Blob | null> {
    const meta = this.l3Keys.get(key);
    if (!meta) return null;
    const dir = await this.getOpfsDir();
    if (!dir) {
      this.l3Keys.delete(key);
      return null;
    }
    try {
      const fileHandle = await dir.getFileHandle(meta.fileName);
      const file = await fileHandle.getFile();
      if (!file || file.size === 0) {
        this.l3Keys.delete(key);
        return null;
      }
      return file;
    } catch {
      this.l3Keys.delete(key);
      return null;
    }
  }

  private async deleteOpfsFiles(fileNames: string[]): Promise<void> {
    if (fileNames.length === 0) return;
    const dir = await this.getOpfsDir();
    if (!dir) return;
    await Promise.all(
      fileNames.map(async (name) => {
        try {
          await dir.removeEntry(name);
        } catch {
          // ignore missing file
        }
      })
    );
  }

  // ---------------------------------------------------------------------------
  // L1 / L2 / L3 Public Read & Write APIs
  // ---------------------------------------------------------------------------

  public getL1Bitmap(
    tabId: string,
    revision: number,
    pageNumber: number,
    desiredScale: number,
    tolerance = 0.04
  ): ImageBitmap | null {
    const key = makePageKey(tabId, revision, pageNumber);
    const entry = this.l1Map.get(key);
    if (!entry) return null;
    const relDiff = Math.abs(entry.scale - desiredScale) / Math.max(0.01, desiredScale);
    if (relDiff > tolerance) return null;
    entry.lastUsedAt = Date.now();
    return entry.bitmap;
  }

  public getL1EntryAtLeastScale(
    tabId: string,
    revision: number,
    pageNumber: number,
    minScale: number,
    tolerance = 0.04
  ): { bitmap: ImageBitmap; scale: number; width: number; height: number } | null {
    const key = makePageKey(tabId, revision, pageNumber);
    const entry = this.l1Map.get(key);
    if (!entry) return null;
    if (entry.scale < minScale * (1 - tolerance)) return null;
    entry.lastUsedAt = Date.now();
    return {
      bitmap: entry.bitmap,
      scale: entry.scale,
      width: entry.width,
      height: entry.height,
    };
  }

  public putL1Bitmap(
    tabId: string,
    revision: number,
    pageNumber: number,
    bitmap: ImageBitmap,
    renderScale: number,
    protectedKeys?: Set<string>,
    meta?: { cappedAtMaxDim?: boolean; targetActiveScale?: number; epochAtStart?: number }
  ): void {
    if (!bitmap || bitmap.width <= 0 || bitmap.height <= 0) {
      try {
        bitmap?.close();
      } catch {
        // ignore
      }
      return;
    }
    if (meta?.epochAtStart !== undefined && this.invalidationEpoch !== meta.epochAtStart) {
      try {
        bitmap.close();
      } catch {
        // ignore
      }
      return;
    }

    const key = makePageKey(tabId, revision, pageNumber);
    const prev = this.l1Map.get(key);
    if (prev) {
      this.l1BytesTotal = Math.max(0, this.l1BytesTotal - prev.byteSize);
      try {
        prev.bitmap.close();
      } catch {
        // ignore
      }
    }

    const byteSize = bitmap.width * bitmap.height * 4;
    const effectiveCapDimPx =
      this.canUseHighSinglePassCap() &&
      bitmap.width * bitmap.height <= PDFIUM_SINGLE_PASS_MAX_PIXELS
        ? PDFIUM_SINGLE_PASS_MAX_DIM_PX
        : MAX_CANVAS_DIM_PX;
    const inferredCapped =
      meta?.cappedAtMaxDim ?? Math.max(bitmap.width, bitmap.height) >= effectiveCapDimPx - 2;
    this.l1Map.set(key, {
      key,
      tabId,
      revision,
      pageNumber,
      bitmap,
      width: bitmap.width,
      height: bitmap.height,
      scale: renderScale,
      cappedAtMaxDim: inferredCapped,
      targetActiveScale: meta?.targetActiveScale,
      byteSize,
      lastUsedAt: Date.now(),
    });
    this.l1BytesTotal += byteSize;

    const localProtected = new Set<string>(protectedKeys);
    localProtected.add(key);
    this.enforceBudget(localProtected);
    this.emitProgress(tabId, false);
  }

  public async putL1FromCanvas(
    tabId: string,
    revision: number,
    pageNumber: number,
    canvas: HTMLCanvasElement | OffscreenCanvas,
    renderScale: number,
    protectedKeys?: Set<string>,
    meta?: { cappedAtMaxDim?: boolean; targetActiveScale?: number }
  ): Promise<void> {
    if (canvas.width <= 0 || canvas.height <= 0 || typeof createImageBitmap !== 'function') {
      return;
    }
    const epochAtStart = this.invalidationEpoch;
    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(canvas);
    } catch {
      return;
    }

    this.putL1Bitmap(tabId, revision, pageNumber, bitmap, renderScale, protectedKeys, {
      ...meta,
      epochAtStart,
    });
  }

  public getL2PreviewDimensions(
    tabId: string,
    revision: number,
    pageNumber: number
  ): { width: number; height: number } | null {
    const entry = this.l2Map.get(makePageKey(tabId, revision, pageNumber));
    if (!entry || entry.width <= 0 || entry.height <= 0) return null;
    return { width: entry.width, height: entry.height };
  }

  public getCachedPreviewBlobSync(
    tabId: string,
    revision: number,
    pageNumber: number
  ): Blob | null {
    const key = makePageKey(tabId, revision, pageNumber);
    const entry = this.l2Map.get(key);
    if (!entry) return null;
    entry.lastUsedAt = Date.now();
    return entry.blob;
  }

  public async getPreviewBlob(
    tabId: string,
    revision: number,
    pageNumber: number
  ): Promise<Blob | null> {
    const key = makePageKey(tabId, revision, pageNumber);
    const l2 = this.l2Map.get(key);
    if (l2) {
      l2.lastUsedAt = Date.now();
      return l2.blob;
    }

    if (this.l3Keys.has(key)) {
      const epochAtStart = this.invalidationEpoch;
      const blob = await this.readBlobFromOpfs(key);
      if (blob && this.invalidationEpoch === epochAtStart) {
        this.putL2BlobInternal(tabId, revision, pageNumber, blob, 0, 0);
        return blob;
      }
    }

    return null;
  }

  private putL2BlobInternal(
    tabId: string,
    revision: number,
    pageNumber: number,
    blob: Blob,
    width: number,
    height: number
  ): void {
    const key = makePageKey(tabId, revision, pageNumber);
    const prev = this.l2Map.get(key);
    if (prev) {
      this.l2BytesTotal = Math.max(0, this.l2BytesTotal - prev.byteSize);
    }
    const byteSize = Math.max(1, blob.size);
    this.l2Map.set(key, {
      key,
      tabId,
      revision,
      pageNumber,
      blob,
      width,
      height,
      byteSize,
      lastUsedAt: Date.now(),
    });
    this.l2BytesTotal += byteSize;
    this.enforceBudget();
  }

  // ---------------------------------------------------------------------------
  // Warm CPU WebP + OPFS Zoom Tile Cache (~3-5ms Pan-Back Recovery)
  // ---------------------------------------------------------------------------

  private async spillWarmTileToOpfs(entry: WarmZoomTileEntry): Promise<void> {
    const epochAtStart = this.invalidationEpoch;
    const dir = await this.getOpfsDir();
    if (!dir || this.invalidationEpoch !== epochAtStart) return;
    const fileName = makeWarmTileOpfsFileName(entry.key);
    try {
      const fileHandle = await dir.getFileHandle(fileName, { create: true });
      const writable = await fileHandle.createWritable();
      await writable.write(entry.blob);
      await writable.close();
      if (this.invalidationEpoch === epochAtStart) {
        this.warmTileL3Keys.set(entry.key, {
          tabId: entry.tabId,
          revision: entry.revision,
          pageNumber: entry.pageNumber,
          fileName,
        });
      } else {
        try {
          await dir.removeEntry(fileName);
        } catch {
          // ignore
        }
      }
    } catch {
      // OPFS unavailable or quota exceeded — degrade silently
    }
  }

  private async readWarmTileBlobFromOpfs(key: string): Promise<Blob | null> {
    const meta = this.warmTileL3Keys.get(key);
    if (!meta) return null;
    const dir = await this.getOpfsDir();
    if (!dir) {
      this.warmTileL3Keys.delete(key);
      return null;
    }
    try {
      const fileHandle = await dir.getFileHandle(meta.fileName);
      const file = await fileHandle.getFile();
      if (!file || file.size === 0) {
        this.warmTileL3Keys.delete(key);
        return null;
      }
      return file;
    } catch {
      this.warmTileL3Keys.delete(key);
      return null;
    }
  }

  private async encodeBitmapToWarmWebp(bitmap: ImageBitmap): Promise<Blob | null> {
    const w = bitmap.width;
    const h = bitmap.height;
    if (w <= 0 || h <= 0) return null;

    if (typeof OffscreenCanvas !== 'undefined') {
      try {
        if (!this.warmTileOffscreenCanvas) {
          this.warmTileOffscreenCanvas = new OffscreenCanvas(w, h);
        } else {
          this.warmTileOffscreenCanvas.width = w;
          this.warmTileOffscreenCanvas.height = h;
        }
        const ctx = this.warmTileOffscreenCanvas.getContext('2d', { alpha: false });
        if (ctx) {
          ctx.drawImage(bitmap, 0, 0);
          try {
            const webp = await this.warmTileOffscreenCanvas.convertToBlob({
              type: 'image/webp',
              quality: WARM_TILE_WEBP_QUALITY,
            });
            if (webp && webp.size > 0) return webp;
          } catch {
            // fall back to PNG below
          }
          const png = await this.warmTileOffscreenCanvas.convertToBlob({ type: 'image/png' });
          if (png && png.size > 0) return png;
        }
      } catch {
        // fall through to HTMLCanvasElement
      }
    }

    if (typeof document === 'undefined') return null;
    try {
      if (!this.warmTileFallbackCanvas) {
        this.warmTileFallbackCanvas = document.createElement('canvas');
      }
      this.warmTileFallbackCanvas.width = w;
      this.warmTileFallbackCanvas.height = h;
      const ctx = this.warmTileFallbackCanvas.getContext('2d', { alpha: false });
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0);
      return await new Promise<Blob | null>((resolve) => {
        try {
          this.warmTileFallbackCanvas!.toBlob(
            (b) => resolve(b && b.size > 0 ? b : null),
            'image/webp',
            WARM_TILE_WEBP_QUALITY
          );
        } catch {
          resolve(null);
        }
      });
    } catch {
      return null;
    }
  }

  /**
   * Encodes an evicted GPU zoom tile ImageBitmap into a compact WebP Blob stored in
   * CPU RAM (spilling to OPFS if Total RAM exceeds target), then ALWAYS closes the bitmap.
   */
  public putWarmZoomTileFromBitmap(
    key: string,
    tabId: string,
    revision: number,
    pageNumber: number,
    bitmap: ImageBitmap
  ): Promise<void> {
    if (
      !bitmap ||
      bitmap.width <= 0 ||
      bitmap.height <= 0 ||
      this.pendingWarmTileEncodes >= MAX_PENDING_WARM_TILE_ENCODES
    ) {
      try {
        bitmap?.close();
      } catch {
        // ignore
      }
      return Promise.resolve();
    }

    const epochAtStart = this.invalidationEpoch;
    const width = bitmap.width;
    const height = bitmap.height;
    this.pendingWarmTileEncodes += 1;

    const job = this.warmTileEncodeQueue.then(async () => {
      try {
        if (this.invalidationEpoch !== epochAtStart) return;
        const blob = await this.encodeBitmapToWarmWebp(bitmap);
        if (!blob || blob.size === 0 || this.invalidationEpoch !== epochAtStart) return;

        const prev = this.warmTileMap.get(key);
        if (prev) {
          this.warmTileBytesTotal = Math.max(0, this.warmTileBytesTotal - prev.byteSize);
        }
        const byteSize = Math.max(1, blob.size);
        this.warmTileMap.set(key, {
          key,
          tabId,
          revision,
          pageNumber,
          blob,
          width,
          height,
          byteSize,
          lastUsedAt: Date.now(),
        });
        this.warmTileBytesTotal += byteSize;
        this.enforceBudget();
      } catch {
        // Ignore transient encode errors
      } finally {
        this.pendingWarmTileEncodes = Math.max(0, this.pendingWarmTileEncodes - 1);
        try {
          bitmap.close();
        } catch {
          // ignore
        }
      }
    });

    this.warmTileEncodeQueue = job.catch(() => {});
    return job;
  }

  public hasWarmZoomTile(key: string): boolean {
    return this.warmTileMap.has(key) || this.warmTileL3Keys.has(key);
  }

  public async getWarmZoomTileBitmap(key: string): Promise<ImageBitmap | null> {
    if (typeof createImageBitmap !== 'function') return null;

    const warm = this.warmTileMap.get(key);
    if (warm) {
      warm.lastUsedAt = Date.now();
      try {
        const bmp = await createImageBitmap(warm.blob);
        this.tileDiagWarmRecoveries += 1;
        return bmp;
      } catch {
        return null;
      }
    }

    const spilledMeta = this.warmTileL3Keys.get(key);
    if (!spilledMeta) return null;

    const epochAtStart = this.invalidationEpoch;
    const blob = await this.readWarmTileBlobFromOpfs(key);
    if (!blob || this.invalidationEpoch !== epochAtStart) return null;

    try {
      const bitmap = await createImageBitmap(blob);
      if (this.invalidationEpoch !== epochAtStart) {
        try {
          bitmap.close();
        } catch {
          // ignore
        }
        return null;
      }
      // Re-promote recovered tile into warm CPU map
      const prev = this.warmTileMap.get(key);
      if (prev) {
        this.warmTileBytesTotal = Math.max(0, this.warmTileBytesTotal - prev.byteSize);
      }
      const byteSize = Math.max(1, blob.size);
      this.warmTileMap.set(key, {
        key,
        tabId: spilledMeta.tabId,
        revision: spilledMeta.revision,
        pageNumber: spilledMeta.pageNumber,
        blob,
        width: bitmap.width,
        height: bitmap.height,
        byteSize,
        lastUsedAt: Date.now(),
      });
      this.warmTileBytesTotal += byteSize;
      this.enforceBudget();
      this.tileDiagWarmRecoveries += 1;
      return bitmap;
    } catch {
      return null;
    }
  }

  /**
   * Stashes live GPU zoom/inspect tiles into the cross-tab LRU pool (transferring bitmap ownership)
   * so switching away from a zoomed tab and switching back restores sharp tiles synchronously at 0ms.
   */
  public stashGpuZoomTiles(
    tabId: string,
    revision: number,
    pageNumber: number,
    scale: number,
    tiles: Iterable<CachedGpuZoomTileEntry>,
    isInspect = false
  ): void {
    if (!tabId || pageNumber < 1 || scale <= 0) return;
    if (this.getTabRevision(tabId) !== revision) {
      for (const tile of tiles) {
        try {
          tile.bitmap.close();
        } catch {
          // ignore
        }
      }
      return;
    }
    const scaleKey = scale.toFixed(4);
    const kind = isInspect ? 'inspect' : 'zoom';
    const now = Date.now();
    let addedAny = false;
    for (const tile of tiles) {
      if (!tile || !tile.bitmap || tile.bitmap.width <= 0 || tile.bitmap.height <= 0) {
        try {
          tile?.bitmap?.close();
        } catch {
          // ignore
        }
        continue;
      }
      const poolKey = `${tabId}::${revision}::${pageNumber}::${scaleKey}::${kind}::${tile.gx}:${tile.gy}`;
      const existing = this.gpuZoomTilePool.get(poolKey);
      if (existing) {
        this.gpuZoomTileBytesTotal = Math.max(
          0,
          this.gpuZoomTileBytesTotal - existing.tile.byteSize
        );
        if (existing.tile.bitmap !== tile.bitmap) {
          try {
            existing.tile.bitmap.close();
          } catch {
            // ignore
          }
        }
      }
      const byteSize = Math.max(
        1,
        tile.byteSize || tile.bitmap.width * tile.bitmap.height * 4
      );
      this.gpuZoomTilePool.set(poolKey, {
        poolKey,
        tabId,
        revision,
        pageNumber,
        scale,
        scaleKey,
        isInspect,
        tile: {
          ...tile,
          byteSize,
          lastUsedAt: now,
        },
      });
      this.gpuZoomTileBytesTotal += byteSize;
      addedAny = true;
    }
    if (addedAny) {
      this.enforceBudget();
    }
  }

  /**
   * Synchronously transfers all matching stashed GPU zoom/inspect tiles back to a mounting
   * PdfPageCanvas for instant 0ms composite paint on tab switch.
   */
  public takeGpuZoomTiles(
    tabId: string,
    revision: number,
    pageNumber: number,
    scale: number,
    isInspect = false
  ): CachedGpuZoomTileEntry[] {
    if (!tabId || pageNumber < 1 || scale <= 0 || this.gpuZoomTilePool.size === 0) {
      return [];
    }
    const now = performance.now();
    const taken: CachedGpuZoomTileEntry[] = [];
    for (const [poolKey, entry] of this.gpuZoomTilePool.entries()) {
      if (
        entry.tabId === tabId &&
        entry.revision === revision &&
        entry.pageNumber === pageNumber &&
        entry.isInspect === isInspect &&
        Math.abs(entry.scale - scale) <= 0.005
      ) {
        this.gpuZoomTilePool.delete(poolKey);
        this.gpuZoomTileBytesTotal = Math.max(
          0,
          this.gpuZoomTileBytesTotal - entry.tile.byteSize
        );
        if (entry.tile.bitmap.width > 0 && entry.tile.bitmap.height > 0) {
          taken.push({
            ...entry.tile,
            lastUsedAt: now,
          });
        }
      }
    }
    return taken;
  }

  private clearGpuZoomTilesForTab(tabId: string): void {
    for (const [k, entry] of this.gpuZoomTilePool.entries()) {
      if (entry.tabId === tabId) {
        this.gpuZoomTilePool.delete(k);
        this.gpuZoomTileBytesTotal = Math.max(
          0,
          this.gpuZoomTileBytesTotal - entry.tile.byteSize
        );
        try {
          entry.tile.bitmap.close();
        } catch {
          // ignore
        }
      }
    }
  }

  private clearGpuZoomTilesForPages(tabId: string, pageSet: Set<number>): void {
    for (const [k, entry] of this.gpuZoomTilePool.entries()) {
      if (entry.tabId === tabId && pageSet.has(entry.pageNumber)) {
        this.gpuZoomTilePool.delete(k);
        this.gpuZoomTileBytesTotal = Math.max(
          0,
          this.gpuZoomTileBytesTotal - entry.tile.byteSize
        );
        try {
          entry.tile.bitmap.close();
        } catch {
          // ignore
        }
      }
    }
  }

  private clearWarmTilesForTab(tabId: string): void {
    for (const [k, entry] of this.warmTileMap.entries()) {
      if (entry.tabId === tabId) {
        this.warmTileMap.delete(k);
        this.warmTileBytesTotal = Math.max(0, this.warmTileBytesTotal - entry.byteSize);
      }
    }
    const opfsToDelete: string[] = [];
    for (const [k, meta] of this.warmTileL3Keys.entries()) {
      if (meta.tabId === tabId) {
        this.warmTileL3Keys.delete(k);
        opfsToDelete.push(meta.fileName);
      }
    }
    if (opfsToDelete.length > 0) {
      void this.deleteOpfsFiles(opfsToDelete);
    }
  }

  private clearWarmTilesForPages(tabId: string, pageSet: Set<number>): void {
    for (const [k, entry] of this.warmTileMap.entries()) {
      if (entry.tabId === tabId && pageSet.has(entry.pageNumber)) {
        this.warmTileMap.delete(k);
        this.warmTileBytesTotal = Math.max(0, this.warmTileBytesTotal - entry.byteSize);
      }
    }
    const opfsToDelete: string[] = [];
    for (const [k, meta] of this.warmTileL3Keys.entries()) {
      if (meta.tabId === tabId && pageSet.has(meta.pageNumber)) {
        this.warmTileL3Keys.delete(k);
        opfsToDelete.push(meta.fileName);
      }
    }
    if (opfsToDelete.length > 0) {
      void this.deleteOpfsFiles(opfsToDelete);
    }
  }

  // ---------------------------------------------------------------------------
  // Invalidation
  // ---------------------------------------------------------------------------

  public invalidateTab(tabId: string): void {
    this.invalidationEpoch += 1;
    const nextRev = this.getTabRevision(tabId) + 1;
    this.tabRevisionById.set(tabId, nextRev);
    void this.cancelPdfiumPrefetch(tabId);

    if (this.activeRenderTabId === tabId) {
      this.cancelActiveBackgroundRender();
    }

    for (const [k, entry] of this.l1Map.entries()) {
      if (entry.tabId === tabId) {
        this.l1Map.delete(k);
        this.l1BytesTotal = Math.max(0, this.l1BytesTotal - entry.byteSize);
        try {
          entry.bitmap.close();
        } catch {
          // ignore
        }
      }
    }

    for (const [k, entry] of this.l2Map.entries()) {
      if (entry.tabId === tabId) {
        this.l2Map.delete(k);
        this.l2BytesTotal = Math.max(0, this.l2BytesTotal - entry.byteSize);
      }
    }

    const opfsToDelete: string[] = [];
    for (const [k, meta] of this.l3Keys.entries()) {
      if (meta.tabId === tabId) {
        this.l3Keys.delete(k);
        opfsToDelete.push(meta.fileName);
      }
    }
    if (opfsToDelete.length > 0) {
      void this.deleteOpfsFiles(opfsToDelete);
    }

    this.clearGpuZoomTilesForTab(tabId);
    this.clearWarmTilesForTab(tabId);

    for (const k of this.pureScanByKey.keys()) {
      if (k.startsWith(`${tabId}::`)) {
        this.pureScanByKey.delete(k);
      }
    }

    if (this.prerenderConfig?.tabId === tabId) {
      this.prerenderStage = 'idle';
      this.emitProgress(tabId, true);
    }
  }

  private rekeyTabCache(
    tabId: string,
    mapPage: (oldPage: number) => number | null,
    options?: { deferOpfsDelete?: boolean; targetRevision?: number }
  ): string[] {
    this.invalidationEpoch += 1;
    const oldRev = this.getTabRevision(tabId);
    const requestedTarget = options?.targetRevision;
    const nextRev =
      typeof requestedTarget === 'number' &&
      Number.isFinite(requestedTarget) &&
      requestedTarget > 0 &&
      Math.round(requestedTarget) !== oldRev
        ? Math.round(requestedTarget)
        : oldRev + 1;
    this.tabRevisionById.set(tabId, nextRev);

    if (this.activeRenderTabId === tabId) {
      this.cancelActiveBackgroundRender();
    }

    const opfsToDelete: string[] = [];

    // 1. Re-key L1 GPU ImageBitmaps (atomic two-phase staging in descending page order)
    const l1Entries = Array.from(this.l1Map.entries())
      .filter(([, entry]) => entry.tabId === tabId)
      .sort((a, b) => b[1].pageNumber - a[1].pageNumber);
    const l1Staged: Array<[string, L1BitmapEntry]> = [];
    for (let i = 0; i < l1Entries.length; i++) {
      const [k, entry] = l1Entries[i];
      this.l1Map.delete(k);
      const newPage = entry.revision === oldRev ? mapPage(entry.pageNumber) : null;
      if (newPage === null) {
        this.l1BytesTotal = Math.max(0, this.l1BytesTotal - entry.byteSize);
        try {
          entry.bitmap.close();
        } catch {
          // ignore
        }
      } else {
        const newKey = makePageKey(tabId, nextRev, newPage);
        l1Staged.push([
          newKey,
          {
            ...entry,
            key: newKey,
            revision: nextRev,
            pageNumber: newPage,
          },
        ]);
      }
    }
    for (let i = 0; i < l1Staged.length; i++) {
      this.l1Map.set(l1Staged[i][0], l1Staged[i][1]);
    }

    // 2. Re-key L2 CPU preview blobs (atomic two-phase staging in descending page order)
    const l2Entries = Array.from(this.l2Map.entries())
      .filter(([, entry]) => entry.tabId === tabId)
      .sort((a, b) => b[1].pageNumber - a[1].pageNumber);
    const l2Staged: Array<[string, L2PreviewEntry]> = [];
    for (let i = 0; i < l2Entries.length; i++) {
      const [k, entry] = l2Entries[i];
      this.l2Map.delete(k);
      const newPage = entry.revision === oldRev ? mapPage(entry.pageNumber) : null;
      if (newPage === null) {
        this.l2BytesTotal = Math.max(0, this.l2BytesTotal - entry.byteSize);
      } else {
        const newKey = makePageKey(tabId, nextRev, newPage);
        l2Staged.push([
          newKey,
          {
            ...entry,
            key: newKey,
            revision: nextRev,
            pageNumber: newPage,
          },
        ]);
      }
    }
    for (let i = 0; i < l2Staged.length; i++) {
      this.l2Map.set(l2Staged[i][0], l2Staged[i][1]);
    }

    // 3. Re-key L3 OPFS spill pointers (reuse existing disk fileName with zero disk rewrites)
    const l3Entries = Array.from(this.l3Keys.entries())
      .filter(([, meta]) => meta.tabId === tabId)
      .sort((a, b) => b[1].pageNumber - a[1].pageNumber);
    const l3Staged: Array<
      [string, { tabId: string; revision: number; pageNumber: number; fileName: string }]
    > = [];
    for (let i = 0; i < l3Entries.length; i++) {
      const [k, meta] = l3Entries[i];
      this.l3Keys.delete(k);
      const newPage = meta.revision === oldRev ? mapPage(meta.pageNumber) : null;
      if (newPage === null) {
        opfsToDelete.push(meta.fileName);
      } else {
        const newKey = makePageKey(tabId, nextRev, newPage);
        l3Staged.push([
          newKey,
          {
            ...meta,
            revision: nextRev,
            pageNumber: newPage,
          },
        ]);
      }
    }
    for (let i = 0; i < l3Staged.length; i++) {
      this.l3Keys.set(l3Staged[i][0], l3Staged[i][1]);
    }

    // 3b. Re-key stashed GPU zoom tiles via two-phase staging
    const gpuTileEntries = Array.from(this.gpuZoomTilePool.entries())
      .filter(([, entry]) => entry.tabId === tabId)
      .sort((a, b) => b[1].pageNumber - a[1].pageNumber);
    const gpuTileStaged: Array<[string, GpuZoomTilePoolEntry]> = [];
    for (let i = 0; i < gpuTileEntries.length; i++) {
      const [k, entry] = gpuTileEntries[i];
      this.gpuZoomTilePool.delete(k);
      const newPage = entry.revision === oldRev ? mapPage(entry.pageNumber) : null;
      if (newPage === null) {
        this.gpuZoomTileBytesTotal = Math.max(
          0,
          this.gpuZoomTileBytesTotal - entry.tile.byteSize
        );
        try {
          entry.tile.bitmap.close();
        } catch {
          // ignore
        }
      } else {
        const kind = entry.isInspect ? 'inspect' : 'zoom';
        const newKey = `${tabId}::${nextRev}::${newPage}::${entry.scaleKey}::${kind}::${entry.tile.gx}:${entry.tile.gy}`;
        gpuTileStaged.push([
          newKey,
          {
            ...entry,
            poolKey: newKey,
            revision: nextRev,
            pageNumber: newPage,
          },
        ]);
      }
    }
    for (let i = 0; i < gpuTileStaged.length; i++) {
      this.gpuZoomTilePool.set(gpuTileStaged[i][0], gpuTileStaged[i][1]);
    }

    // 4. Re-key warm zoom tiles (RAM + OPFS spilled) via two-phase staging
    const warmEntries = Array.from(this.warmTileMap.entries())
      .filter(([, entry]) => entry.tabId === tabId)
      .sort((a, b) => b[1].pageNumber - a[1].pageNumber);
    const warmStaged: Array<[string, WarmZoomTileEntry]> = [];
    for (let i = 0; i < warmEntries.length; i++) {
      const [k, entry] = warmEntries[i];
      this.warmTileMap.delete(k);
      const newPage = entry.revision === oldRev ? mapPage(entry.pageNumber) : null;
      if (newPage === null) {
        this.warmTileBytesTotal = Math.max(0, this.warmTileBytesTotal - entry.byteSize);
      } else {
        const oldPrefix = `${tabId}::${entry.revision}::${entry.pageNumber}::`;
        const newPrefix = `${tabId}::${nextRev}::${newPage}::`;
        const newKey = k.startsWith(oldPrefix)
          ? `${newPrefix}${k.slice(oldPrefix.length)}`
          : `${newPrefix}${k}`;
        warmStaged.push([
          newKey,
          {
            ...entry,
            key: newKey,
            revision: nextRev,
            pageNumber: newPage,
          },
        ]);
      }
    }
    for (let i = 0; i < warmStaged.length; i++) {
      this.warmTileMap.set(warmStaged[i][0], warmStaged[i][1]);
    }

    const warmL3Entries = Array.from(this.warmTileL3Keys.entries())
      .filter(([, meta]) => meta.tabId === tabId)
      .sort((a, b) => b[1].pageNumber - a[1].pageNumber);
    const warmL3Staged: Array<
      [string, { tabId: string; revision: number; pageNumber: number; fileName: string }]
    > = [];
    for (let i = 0; i < warmL3Entries.length; i++) {
      const [k, meta] = warmL3Entries[i];
      this.warmTileL3Keys.delete(k);
      const newPage = meta.revision === oldRev ? mapPage(meta.pageNumber) : null;
      if (newPage === null) {
        opfsToDelete.push(meta.fileName);
      } else {
        const oldPrefix = `${tabId}::${meta.revision}::${meta.pageNumber}::`;
        const newPrefix = `${tabId}::${nextRev}::${newPage}::`;
        const newKey = k.startsWith(oldPrefix)
          ? `${newPrefix}${k.slice(oldPrefix.length)}`
          : `${newPrefix}${k}`;
        warmL3Staged.push([
          newKey,
          {
            ...meta,
            revision: nextRev,
            pageNumber: newPage,
          },
        ]);
      }
    }
    for (let i = 0; i < warmL3Staged.length; i++) {
      this.warmTileL3Keys.set(warmL3Staged[i][0], warmL3Staged[i][1]);
    }

    // 5. Re-key pure-scan classifications
    const tabPrefix = `${tabId}::`;
    const pureScanEntries = Array.from(this.pureScanByKey.entries()).filter(([k]) =>
      k.startsWith(tabPrefix)
    );
    const pureScanStaged: Array<[string, boolean]> = [];
    for (let i = 0; i < pureScanEntries.length; i++) {
      const [k, isPureScan] = pureScanEntries[i];
      this.pureScanByKey.delete(k);
      const rest = k.slice(tabPrefix.length);
      const sepIdx = rest.indexOf('::');
      if (sepIdx < 0) continue;
      const parsedRev = Number(rest.slice(0, sepIdx));
      const oldPage = Number(rest.slice(sepIdx + 2));
      if (parsedRev !== oldRev || !Number.isFinite(oldPage)) continue;
      const newPage = mapPage(oldPage);
      if (newPage !== null) {
        pureScanStaged.push([makePageKey(tabId, nextRev, newPage), isPureScan]);
      }
    }
    for (let i = 0; i < pureScanStaged.length; i++) {
      this.pureScanByKey.set(pureScanStaged[i][0], pureScanStaged[i][1]);
    }

    if (!options?.deferOpfsDelete && opfsToDelete.length > 0) {
      void this.deleteOpfsFiles(opfsToDelete);
    }

    if (this.prerenderConfig?.tabId === tabId) {
      this.prerenderStage = 'idle';
    }
    this.emitProgress(tabId, true);
    return opfsToDelete;
  }

  public shiftTabCacheOnDelete(tabId: string, deletedPages: number[]): void {
    const sorted = Array.from(
      new Set(deletedPages.filter((p) => Number.isInteger(p) && p >= 1))
    ).sort((a, b) => a - b);
    if (sorted.length === 0) return;

    const deletedSet = new Set(sorted);
    const mapPage = (oldPage: number): number | null => {
      if (deletedSet.has(oldPage)) return null;
      let removedBefore = 0;
      for (let i = 0; i < sorted.length; i++) {
        if (sorted[i] < oldPage) {
          removedBefore += 1;
        } else {
          break;
        }
      }
      const next = oldPage - removedBefore;
      return next >= 1 ? next : null;
    };

    this.rekeyTabCache(tabId, mapPage);
  }

  public shiftTabCacheOnInsert(tabId: string, shiftFromPage: number, insertedCount: number): void {
    if (!Number.isFinite(insertedCount) || insertedCount <= 0) return;
    const count = Math.round(insertedCount);
    const mapPage = (oldPage: number): number =>
      oldPage >= shiftFromPage ? oldPage + count : oldPage;
    this.rekeyTabCache(tabId, mapPage);
  }

  /**
   * Reversible, zero-rebuild cache transform across L1 (GPU bitmaps), L2 (CPU WebP previews),
   * L3 (OPFS spill pointers), and warm zoom tiles for structural undo/redo operations.
   */
  public async applyStructuralCacheTransform(
    docCacheKey: string,
    op: StructuralCacheOp,
    direction: 'forward' | 'reverse',
    targetRevision?: number
  ): Promise<void> {
    if (!docCacheKey) return;

    const rekeyIdentityIfTargetProvided = async () => {
      if (
        typeof targetRevision === 'number' &&
        Number.isFinite(targetRevision) &&
        targetRevision > 0 &&
        Math.round(targetRevision) !== this.getTabRevision(docCacheKey)
      ) {
        const opfsToDelete = this.rekeyTabCache(
          docCacheKey,
          (oldPage) => oldPage,
          { deferOpfsDelete: true, targetRevision }
        );
        if (opfsToDelete.length > 0) {
          await this.deleteOpfsFiles(opfsToDelete);
        }
      }
    };

    if (op.kind === 'delete') {
      const sortedDeleted = Array.from(
        new Set(op.deletedPages.filter((p) => Number.isInteger(p) && p >= 1))
      ).sort((a, b) => a - b);
      if (sortedDeleted.length === 0) {
        await rekeyIdentityIfTargetProvided();
        return;
      }

      if (direction === 'forward') {
        const deletedSet = new Set(sortedDeleted);
        const opfsToDelete = this.rekeyTabCache(
          docCacheKey,
          (oldPage) => {
            if (deletedSet.has(oldPage)) return null;
            let removedBefore = 0;
            for (let i = 0; i < sortedDeleted.length; i++) {
              if (sortedDeleted[i] < oldPage) {
                removedBefore += 1;
              } else {
                break;
              }
            }
            const next = oldPage - removedBefore;
            return next >= 1 ? next : null;
          },
          { deferOpfsDelete: true, targetRevision }
        );
        if (opfsToDelete.length > 0) {
          await this.deleteOpfsFiles(opfsToDelete);
        }
      } else {
        // Reverse delete (undo delete): shift existing page numbers UP to re-open exact slots
        // for sortedDeleted while keeping every other page's L1/L2/L3 cache intact.
        const opfsToDelete = this.rekeyTabCache(
          docCacheKey,
          (curPage) => {
            let restored = curPage;
            for (let i = 0; i < sortedDeleted.length; i++) {
              if (sortedDeleted[i] <= restored) {
                restored += 1;
              } else {
                break;
              }
            }
            return restored;
          },
          { deferOpfsDelete: true, targetRevision }
        );
        if (opfsToDelete.length > 0) {
          await this.deleteOpfsFiles(opfsToDelete);
        }
      }
      return;
    }

    if (op.kind === 'insert') {
      if (!Number.isFinite(op.insertedCount) || op.insertedCount <= 0) {
        await rekeyIdentityIfTargetProvided();
        return;
      }
      const insertAt = Math.max(1, Math.round(op.insertAtPage));
      const count = Math.round(op.insertedCount);

      if (direction === 'forward') {
        const opfsToDelete = this.rekeyTabCache(
          docCacheKey,
          (oldPage) => (oldPage >= insertAt ? oldPage + count : oldPage),
          { deferOpfsDelete: true, targetRevision }
        );
        if (opfsToDelete.length > 0) {
          await this.deleteOpfsFiles(opfsToDelete);
        }
      } else {
        // Reverse insert (undo insert): drop inserted range [insertAt .. insertAt + count - 1]
        // and shift all pages above DOWN by count.
        const endExclusive = insertAt + count;
        const opfsToDelete = this.rekeyTabCache(
          docCacheKey,
          (curPage) => {
            if (curPage >= insertAt && curPage < endExclusive) return null;
            if (curPage >= endExclusive) return curPage - count;
            return curPage;
          },
          { deferOpfsDelete: true, targetRevision }
        );
        if (opfsToDelete.length > 0) {
          await this.deleteOpfsFiles(opfsToDelete);
        }
      }
      return;
    }

    if (op.kind === 'reorder') {
      const order = op.newOrderFromOld;
      if (!Array.isArray(order) || order.length === 0) {
        await rekeyIdentityIfTargetProvided();
        return;
      }
      const pageMap = new Map<number, number>();
      if (direction === 'forward') {
        for (let i = 0; i < order.length; i++) {
          pageMap.set(order[i], i + 1);
        }
      } else {
        for (let i = 0; i < order.length; i++) {
          pageMap.set(i + 1, order[i]);
        }
      }
      const opfsToDelete = this.rekeyTabCache(
        docCacheKey,
        (page) => pageMap.get(page) ?? null,
        { deferOpfsDelete: true, targetRevision }
      );
      if (opfsToDelete.length > 0) {
        await this.deleteOpfsFiles(opfsToDelete);
      }
      return;
    }

    if (op.kind === 'rotate' || op.kind === 'deskew' || op.kind === 'flat-edit') {
      const affectedSet = new Set(
        op.pages.filter((p) => Number.isInteger(p) && p >= 1)
      );
      if (affectedSet.size === 0) {
        await rekeyIdentityIfTargetProvided();
        return;
      }

      // Re-key untouched pages directly to the target/next revision (zero redraw / zero disk rewrites)
      // while completely evicting L1, L2, L3 OPFS, and warm zoom tiles for affected pages
      // and updating tabRevisionById so PageDataHub, thumbnails, and mounted canvases refresh.
      const opfsToDelete = this.rekeyTabCache(
        docCacheKey,
        (oldPage) => (affectedSet.has(oldPage) ? null : oldPage),
        { deferOpfsDelete: true, targetRevision }
      );
      if (opfsToDelete.length > 0) {
        await this.deleteOpfsFiles(opfsToDelete);
      }
      if (this.prerenderConfig?.tabId === docCacheKey && !this.prerenderConfig.paused) {
        this.schedulePrerenderLoop(50);
      }
    }
  }

  public invalidatePageL1(tabId: string, revision: number, pageNumber: number): void {
    const key = makePageKey(tabId, revision, pageNumber);
    const existing = this.l1Map.get(key);
    if (existing) {
      this.l1Map.delete(key);
      this.l1BytesTotal = Math.max(0, this.l1BytesTotal - existing.byteSize);
      try {
        existing.bitmap.close();
      } catch {
        // ignore
      }
      this.emitProgress(tabId, false);
    }
  }

  private invalidatePagesInternal(
    tabId: string,
    pageNumbers: number[],
    deferOpfsDelete = false
  ): string[] {
    if (pageNumbers.length === 0) return [];
    this.invalidationEpoch += 1;
    const pageSet = new Set(pageNumbers);

    if (
      this.activeRenderTabId === tabId &&
      this.activeRenderPage !== null &&
      pageSet.has(this.activeRenderPage)
    ) {
      this.cancelActiveBackgroundRender();
    }

    for (const [k, entry] of this.l1Map.entries()) {
      if (entry.tabId === tabId && pageSet.has(entry.pageNumber)) {
        this.l1Map.delete(k);
        this.l1BytesTotal = Math.max(0, this.l1BytesTotal - entry.byteSize);
        try {
          entry.bitmap.close();
        } catch {
          // ignore
        }
      }
    }

    for (const [k, entry] of this.l2Map.entries()) {
      if (entry.tabId === tabId && pageSet.has(entry.pageNumber)) {
        this.l2Map.delete(k);
        this.l2BytesTotal = Math.max(0, this.l2BytesTotal - entry.byteSize);
      }
    }

    const opfsToDelete: string[] = [];
    for (const [k, meta] of this.l3Keys.entries()) {
      if (meta.tabId === tabId && pageSet.has(meta.pageNumber)) {
        this.l3Keys.delete(k);
        opfsToDelete.push(meta.fileName);
      }
    }

    this.clearGpuZoomTilesForPages(tabId, pageSet);
    for (const [k, entry] of this.warmTileMap.entries()) {
      if (entry.tabId === tabId && pageSet.has(entry.pageNumber)) {
        this.warmTileMap.delete(k);
        this.warmTileBytesTotal = Math.max(0, this.warmTileBytesTotal - entry.byteSize);
      }
    }
    for (const [k, meta] of this.warmTileL3Keys.entries()) {
      if (meta.tabId === tabId && pageSet.has(meta.pageNumber)) {
        this.warmTileL3Keys.delete(k);
        opfsToDelete.push(meta.fileName);
      }
    }

    const tabPrefix = `${tabId}::`;
    for (const k of Array.from(this.pureScanByKey.keys())) {
      if (!k.startsWith(tabPrefix)) continue;
      const rest = k.slice(tabPrefix.length);
      const sepIdx = rest.indexOf('::');
      if (sepIdx < 0) continue;
      const pageNum = Number(rest.slice(sepIdx + 2));
      if (pageSet.has(pageNum)) {
        this.pureScanByKey.delete(k);
      }
    }

    if (!deferOpfsDelete && opfsToDelete.length > 0) {
      void this.deleteOpfsFiles(opfsToDelete);
    }

    this.emitProgress(tabId, true);
    if (this.prerenderConfig?.tabId === tabId && !this.prerenderConfig.paused) {
      this.schedulePrerenderLoop(50);
    }
    return opfsToDelete;
  }

  public invalidatePages(tabId: string, pageNumbers: number[]): void {
    this.invalidatePagesInternal(tabId, pageNumbers, false);
  }

  // ---------------------------------------------------------------------------
  // Progressive Background Pre-Render Queue
  // ---------------------------------------------------------------------------

  public notifyUserActivity(pauseMs = 1200): void {
    const until = Date.now() + Math.max(50, pauseMs);
    if (until > this.userActivityUntil) {
      this.userActivityUntil = until;
    }
    if (
      !this.prerenderConfig ||
      this.prerenderConfig.paused ||
      (this.prerenderStage === 'idle' && !this.activeRenderTask && this.wakeTimer === null)
    ) {
      return;
    }
    if (this.activeRenderTask) {
      this.cancelActiveBackgroundRender();
    }
    this.schedulePrerenderLoop(Math.max(50, pauseMs) + 20);
  }

  private syncSheetMetaSubscription(config: BackgroundPrerenderConfig | null): void {
    const shouldSubscribe = Boolean(
      config && config.isBlueprintMode && this.blueprintCacheSortEnabled
    );
    if (!shouldSubscribe || !config) {
      if (this.sheetMetaUnsub) {
        try {
          this.sheetMetaUnsub();
        } catch {
          // ignore
        }
        this.sheetMetaUnsub = null;
      }
      this.sheetMetaSubKey = null;
      return;
    }

    const desiredKey = `${config.tabId}:${config.revision}`;
    if (this.sheetMetaUnsub && this.sheetMetaSubKey === desiredKey) {
      return;
    }
    if (this.sheetMetaUnsub) {
      try {
        this.sheetMetaUnsub();
      } catch {
        // ignore
      }
      this.sheetMetaUnsub = null;
    }
    this.sheetMetaSubKey = desiredKey;
    this.sheetMetaUnsub = subscribeBlueprintSheetMeta(config.tabId, config.revision, () => {
      this.l2OrderVersion += 1;
    });
  }

  public setBlueprintCacheSortConfig(enabled: boolean, order: string[]): void {
    const nextEnabled = Boolean(enabled);
    const seen = new Set<string>();
    const normalizedOrder: string[] = [];
    if (Array.isArray(order)) {
      for (const raw of order) {
        if (typeof raw !== 'string') continue;
        const norm = raw.trim().toUpperCase();
        if (!norm || seen.has(norm)) continue;
        seen.add(norm);
        normalizedOrder.push(norm);
      }
    }
    for (const defKey of DEFAULT_BLUEPRINT_CACHE_SORT_ORDER) {
      if (!seen.has(defKey)) {
        seen.add(defKey);
        normalizedOrder.push(defKey);
      }
    }
    if (!seen.has(BLUEPRINT_CACHE_OTHER_KEY)) {
      normalizedOrder.push(BLUEPRINT_CACHE_OTHER_KEY);
    }

    const orderChanged =
      normalizedOrder.length !== this.blueprintCacheSortOrder.length ||
      normalizedOrder.some((val, idx) => val !== this.blueprintCacheSortOrder[idx]);
    const enabledChanged = nextEnabled !== this.blueprintCacheSortEnabled;

    if (!enabledChanged && !orderChanged) {
      return;
    }

    this.blueprintCacheSortEnabled = nextEnabled;
    this.blueprintCacheSortOrder = normalizedOrder;
    this.l2OrderVersion += 1;
    this.syncSheetMetaSubscription(this.prerenderConfig);

    if (
      this.prerenderConfig &&
      !this.prerenderConfig.paused &&
      this.prerenderConfig.numPages > 0 &&
      this.activeForegroundRenders === 0
    ) {
      this.schedulePrerenderLoop(40);
    }
  }

  private buildL2CacheOrder(cfg: BackgroundPrerenderConfig): number[] {
    const numPages = cfg.numPages;
    if (numPages <= 0) return [];
    const center = Math.max(1, Math.min(numPages, Math.round(cfg.currentPage || 1)));

    const result: number[] = [];
    const visited = new Set<number>();
    const addPage = (p: number) => {
      if (p >= 1 && p <= numPages && !visited.has(p)) {
        visited.add(p);
        result.push(p);
      }
    };

    // 1. Non-overridable local window: [N, N+1, N-1, N+2, N-2]
    const localWindow = [center, center + 1, center - 1, center + 2, center - 2];
    for (let i = 0; i < localWindow.length; i++) {
      addPage(localWindow[i]);
    }

    const outward = buildOutwardOrder(numPages, center);
    if (!cfg.isBlueprintMode || !this.blueprintCacheSortEnabled) {
      for (let i = 0; i < outward.length; i++) {
        addPage(outward[i]);
      }
      return result;
    }

    const metaMap = getCachedBlueprintSheetMeta(cfg.tabId, cfg.revision);
    const listedPrefixes = new Set(
      this.blueprintCacheSortOrder.filter((k) => k !== BLUEPRINT_CACHE_OTHER_KEY)
    );

    for (let b = 0; b < this.blueprintCacheSortOrder.length; b++) {
      const bucket = this.blueprintCacheSortOrder[b];
      if (bucket === BLUEPRINT_CACHE_OTHER_KEY) {
        // Append all remaining unvisited pages in outward order whose prefix is null or unlisted
        for (let i = 0; i < outward.length; i++) {
          const p = outward[i];
          if (visited.has(p)) continue;
          const prefix = extractDisciplinePrefix(metaMap.get(p)?.sheetNumber);
          if (prefix === null || !listedPrefixes.has(prefix)) {
            addPage(p);
          }
        }
      } else {
        // Append all remaining unvisited pages whose extracted prefix equals bucket, sorted ascending by page number
        for (let p = 1; p <= numPages; p++) {
          if (visited.has(p)) continue;
          const prefix = extractDisciplinePrefix(metaMap.get(p)?.sheetNumber);
          if (prefix === bucket) {
            addPage(p);
          }
        }
      }
    }

    // Safety net: append any remaining unvisited pages in outward order
    for (let i = 0; i < outward.length; i++) {
      addPage(outward[i]);
    }

    return result;
  }

  public configureBackgroundPrerender(config: BackgroundPrerenderConfig | null): void {
    const prev = this.prerenderConfig;
    const tabOrRevisionChanged =
      !config ||
      !prev ||
      prev.tabId !== config.tabId ||
      prev.revision !== config.revision;
    this.prerenderConfig = config;
    if (tabOrRevisionChanged) {
      this.prerenderStage = 'idle';
    }

    if (
      prev &&
      config &&
      prev.tabId === config.tabId &&
      prev.revision === config.revision &&
      Boolean(prev.isBlueprintMode) !== Boolean(config.isBlueprintMode)
    ) {
      this.l2OrderVersion += 1;
    }
    this.syncSheetMetaSubscription(config);

    // Update protected keys for visible ±2 window
    this.protectedKeys.clear();
    if (config) {
      if (config.protectedPages && config.protectedPages.length > 0) {
        for (const p of config.protectedPages) {
          this.protectedKeys.add(makePageKey(config.tabId, config.revision, p));
        }
      } else {
        const minP = Math.max(1, config.currentPage - 2);
        const maxP = Math.min(config.numPages, config.currentPage + 2);
        for (let p = minP; p <= maxP; p++) {
          this.protectedKeys.add(makePageKey(config.tabId, config.revision, p));
        }
      }
    }

    const docChanged =
      tabOrRevisionChanged ||
      prev.pdfDoc !== config.pdfDoc;

    if (!config || config.paused || docChanged) {
      this.cancelActiveBackgroundRender();
    }

    if (!config || config.paused || config.numPages <= 0) {
      this.prerenderStage = 'idle';
      if (prev && (!config || prev.tabId !== config.tabId)) {
        this.emitProgress(prev.tabId, true);
      }
      if (config) {
        this.emitProgress(config.tabId, true);
      }
      return;
    }

    if (tabOrRevisionChanged) {
      if (prev && prev.tabId !== config.tabId) {
        this.emitProgress(prev.tabId, true);
      }
      this.emitProgress(config.tabId, true);
    }

    if (this.activeForegroundRenders === 0) {
      this.schedulePrerenderLoop(40);
    }
  }

  public getKnownPageDimensions(
    tabId: string,
    pageNumber: number
  ): { width: number; height: number } | null {
    return this.prerenderConfig?.tabId === tabId
      ? this.prerenderConfig.pageDimensions?.[pageNumber] ?? null
      : null;
  }

  public beginForegroundRender(): void {
    this.activeForegroundRenders += 1;
    this.cancelActiveBackgroundRender();
  }

  public endForegroundRender(): void {
    this.activeForegroundRenders = Math.max(0, this.activeForegroundRenders - 1);
    if (
      this.activeForegroundRenders === 0 &&
      !this.foregroundSlotBusy &&
      this.foregroundWaitQueue.length === 0 &&
      this.prerenderConfig &&
      !this.prerenderConfig.paused &&
      this.prerenderConfig.numPages > 0
    ) {
      this.schedulePrerenderLoop(450);
    }
  }

  private createForegroundSlotRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeForegroundRenders = Math.max(0, this.activeForegroundRenders - 1);
      this.foregroundSlotBusy = false;
      this.pumpForegroundQueue();
    };
  }

  private pumpForegroundQueue(): void {
    while (!this.foregroundSlotBusy && this.foregroundWaitQueue.length > 0) {
      const next = this.foregroundWaitQueue.shift()!;
      if (next.signal?.cancelled) {
        this.activeForegroundRenders = Math.max(0, this.activeForegroundRenders - 1);
        next.resolve(() => {});
        continue;
      }
      this.foregroundSlotBusy = true;
      next.resolve(this.createForegroundSlotRelease());
      return;
    }

    if (
      !this.foregroundSlotBusy &&
      this.foregroundWaitQueue.length === 0 &&
      this.activeForegroundRenders === 0 &&
      this.prerenderConfig &&
      !this.prerenderConfig.paused &&
      this.prerenderConfig.numPages > 0
    ) {
      this.schedulePrerenderLoop(450);
    }
  }

  /**
   * Serialized foreground render lock so only 1 visible page runs page.render() at a time.
   * Primary page requests jump to the front of the queue ahead of ±2 neighbor pages.
   * While any foreground slot is held or queued, background L2/L1 caching stays paused.
   */
  public acquireForegroundRenderSlot(
    isPrimary: boolean,
    signal?: { cancelled: boolean }
  ): Promise<() => void> {
    if (signal?.cancelled) {
      return Promise.resolve(() => {});
    }
    this.activeForegroundRenders += 1;
    this.cancelActiveBackgroundRender();

    if (!this.foregroundSlotBusy) {
      this.foregroundSlotBusy = true;
      return Promise.resolve(this.createForegroundSlotRelease());
    }

    return new Promise<() => void>((resolve) => {
      const waiter = { isPrimary, signal, resolve };
      if (isPrimary) {
        let insertIdx = 0;
        while (
          insertIdx < this.foregroundWaitQueue.length &&
          this.foregroundWaitQueue[insertIdx].isPrimary
        ) {
          insertIdx += 1;
        }
        this.foregroundWaitQueue.splice(insertIdx, 0, waiter);
      } else {
        this.foregroundWaitQueue.push(waiter);
      }
    });
  }

  private cancelActiveBackgroundRender(): void {
    if (this.activeRenderTask) {
      try {
        this.activeRenderTask.cancel();
      } catch {
        // ignore
      }
      this.activeRenderTask = null;
      this.activeRenderTabId = null;
      this.activeRenderPage = null;
    }
  }

  private schedulePrerenderLoop(delayMs: number): void {
    if (this.wakeTimer !== null) {
      window.clearTimeout(this.wakeTimer);
      this.wakeTimer = null;
    }
    this.wakeTimer = window.setTimeout(() => {
      this.wakeTimer = null;
      void this.runPrerenderLoop();
    }, delayMs);
  }

  private async runPrerenderLoop(): Promise<void> {
    if (this.prerenderRunning) return;
    this.prerenderRunning = true;

    try {
      while (true) {
        const cfg = this.prerenderConfig;
        if (!cfg || cfg.paused || cfg.numPages <= 0) {
          this.prerenderStage = 'idle';
          if (cfg) this.emitProgress(cfg.tabId, true);
          return;
        }

        if (this.activeForegroundRenders > 0) {
          this.schedulePrerenderLoop(450);
          return;
        }

        const now = Date.now();
        if (now < this.userActivityUntil) {
          const wait = this.userActivityUntil - now + 16;
          this.schedulePrerenderLoop(wait);
          return;
        }

        const outward = buildOutwardOrder(cfg.numPages, cfg.currentPage);
        const l2Order = this.buildL2CacheOrder(cfg);

        // Stage 2: L2 crisp JPEG/WebP previews for ALL pages (local ±2 window first, then blueprint discipline order or outward order)
        const pdfiumReadyForL2 = await this.waitForPdfiumDocRegistered(cfg.tabId, cfg.revision);
        if (
          !this.prerenderConfig ||
          this.prerenderConfig.paused ||
          this.prerenderConfig.tabId !== cfg.tabId ||
          this.prerenderConfig.revision !== cfg.revision ||
          this.prerenderConfig.pdfDoc !== cfg.pdfDoc
        ) {
          continue;
        }
        const l2ParallelCount = pdfiumReadyForL2
          ? Math.max(1, Math.min(4, this.renderEngineStatus?.backgroundWorkers ?? 1))
          : 1;
        const uncachedL2Pages: number[] = [];
        for (const p of l2Order) {
          const key = makePageKey(cfg.tabId, cfg.revision, p);
          if (!this.l2Map.has(key) && !this.l3Keys.has(key)) {
            uncachedL2Pages.push(p);
          }
        }

        if (
          uncachedL2Pages.length > 0 &&
          this.prerenderConfig.tabId === cfg.tabId &&
          this.prerenderConfig.revision === cfg.revision
        ) {
          this.prerenderStage = 'l2-previews';
          this.emitProgress(cfg.tabId, false);
          if (pdfiumReadyForL2 && l2ParallelCount > 1) {
            const epochAtPoolStart = this.invalidationEpoch;
            const orderVersionAtPoolStart = this.l2OrderVersion;
            let queueIdx = 0;
            const workerCount = Math.min(l2ParallelCount, uncachedL2Pages.length);
            const runL2PoolWorker = async (): Promise<void> => {
              while (queueIdx < uncachedL2Pages.length) {
                if (
                  this.activeForegroundRenders > 0 ||
                  Date.now() < this.userActivityUntil ||
                  !this.isConfigStillMatching(cfg, epochAtPoolStart) ||
                  this.prerenderConfig?.currentPage !== cfg.currentPage ||
                  this.l2OrderVersion !== orderVersionAtPoolStart
                ) {
                  return;
                }
                const pageNumber = uncachedL2Pages[queueIdx++];
                if (pageNumber === undefined) return;
                const key = makePageKey(cfg.tabId, cfg.revision, pageNumber);
                if (this.l2Map.has(key) || this.l3Keys.has(key)) {
                  continue;
                }
                const knownDim = cfg.pageDimensions?.[pageNumber] ?? null;
                await this.renderSingleL2Page(cfg, pageNumber, knownDim);
                if (
                  queueIdx < uncachedL2Pages.length &&
                  this.activeForegroundRenders === 0 &&
                  Date.now() >= this.userActivityUntil &&
                  this.isConfigStillMatching(cfg, epochAtPoolStart) &&
                  this.prerenderConfig?.currentPage === cfg.currentPage &&
                  this.l2OrderVersion === orderVersionAtPoolStart
                ) {
                  await sleepMs(2);
                }
              }
            };
            await Promise.all(Array.from({ length: workerCount }, () => runL2PoolWorker()));
            continue;
          }

          const nextPage = uncachedL2Pages[0];
          const t0 = performance.now();
          await this.renderSingleL2Page(cfg, nextPage, cfg.pageDimensions?.[nextPage] ?? null);
          const elapsedMs = performance.now() - t0;
          if (pdfiumReadyForL2) {
            await sleepMs(2);
          } else {
            await yieldAdaptiveBetweenPages(elapsedMs);
          }
          continue;
        }

        // Stage 3: Pre-render L1 bitmaps ONLY within ±3 of currentPage, skip when zoomed > 2.2x,
        // and stop once L1 reaches 85% of effectiveL1CapBytes so the PDF.js worker stays free.
        if (cfg.activeScale > L1_PRELOAD_MAX_ACTIVE_SCALE) {
          this.prerenderStage = 'idle';
          this.emitProgress(cfg.tabId, true);
          return;
        }

        const l1PreloadLimit = this.getEffectiveL1CapBytes() * L1_PRELOAD_BUDGET_RATIO;
        if (this.l1BytesTotal >= l1PreloadLimit) {
          this.prerenderStage = 'idle';
          this.emitProgress(cfg.tabId, true);
          return;
        }

        const dpr = Math.min(2.5, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
        const satisfiedInPass = new Set<string>();

        while (true) {
          const curCfg = this.prerenderConfig;
          if (!curCfg || curCfg.paused || curCfg.numPages <= 0 || this.activeForegroundRenders > 0) {
            break;
          }
          if (curCfg.tabId !== cfg.tabId || curCfg.revision !== cfg.revision || curCfg.pdfDoc !== cfg.pdfDoc) {
            break;
          }
          if (Date.now() < this.userActivityUntil) {
            break;
          }

          const desiredApprox = curCfg.activeScale * dpr;
          const activeL1Limit = this.getEffectiveL1CapBytes() * L1_PRELOAD_BUDGET_RATIO;
          if (this.l1BytesTotal >= activeL1Limit) {
            break;
          }

          let nextL1Page: number | null = null;
          for (const p of outward) {
            if (Math.abs(p - curCfg.currentPage) > L1_PRELOAD_PAGE_RADIUS) continue;
            const key = makePageKey(curCfg.tabId, curCfg.revision, p);
            if (satisfiedInPass.has(key)) continue;
            const existing = this.l1Map.get(key);
            if (existing) {
              // Skip if already capped at MAX_CANVAS_DIM_PX (prevents infinite loop on large 42x30 blueprints)
              if (existing.cappedAtMaxDim && desiredApprox >= existing.scale * 0.92) {
                continue;
              }
              if (
                existing.targetActiveScale !== undefined &&
                Math.abs(existing.targetActiveScale - curCfg.activeScale) /
                  Math.max(0.01, curCfg.activeScale) <=
                  0.08
              ) {
                continue;
              }
              const relDiff = Math.abs(existing.scale - desiredApprox) / Math.max(0.01, desiredApprox);
              if (relDiff <= 0.08) continue;
            }
            nextL1Page = p;
            break;
          }

          if (nextL1Page === null) {
            break;
          }

          const pageKey = makePageKey(curCfg.tabId, curCfg.revision, nextL1Page);
          this.prerenderStage = 'l1-preload';
          this.emitProgress(curCfg.tabId, false);
          const t0 = performance.now();
          const outcome = await this.renderSingleL1Page(curCfg, nextL1Page, dpr, activeL1Limit);
          const elapsedMs = performance.now() - t0;
          satisfiedInPass.add(pageKey);
          if (outcome === 'budget-full' || outcome === 'aborted') {
            break;
          }
          if (outcome === 'rendered') {
            await yieldAdaptiveBetweenPages(elapsedMs);
          }
        }

        // Everything ready
        this.prerenderStage = 'idle';
        this.emitProgress(cfg.tabId, true);
        return;
      }
    } finally {
      this.prerenderRunning = false;
      this.activeRenderTask = null;
      this.activeRenderTabId = null;
      this.activeRenderPage = null;
    }
  }

  private async renderSingleL2Page(
    cfg: BackgroundPrerenderConfig,
    pageNumber: number,
    knownPageDim?: { width: number; height: number } | null
  ): Promise<void> {
    const epochAtStart = this.invalidationEpoch;
    const key = makePageKey(cfg.tabId, cfg.revision, pageNumber);
    let page: pdfjsLib.PDFPageProxy | null = null;
    let localCanvas: OffscreenCanvas | HTMLCanvasElement | null = null;
    let pdfiumBitmap: ImageBitmap | null = null;

    try {
      const pdfiumReady =
        this.isPdfiumAvailable() && (await this.waitForPdfiumDocRegistered(cfg.tabId, cfg.revision));
      if (!this.isConfigStillMatching(cfg, epochAtStart)) return;

      const hubData = getPageUniversalData(cfg.tabId, cfg.revision, pageNumber);
      const cfgDim = cfg.pageDimensions?.[pageNumber];
      const knownWidth =
        knownPageDim && knownPageDim.width > 0
          ? knownPageDim.width
          : hubData && hubData.width > 0
            ? hubData.width
            : cfgDim && cfgDim.width > 0
              ? cfgDim.width
              : 0;
      const knownHeight =
        knownPageDim && knownPageDim.height > 0
          ? knownPageDim.height
          : hubData && hubData.height > 0
            ? hubData.height
            : cfgDim && cfgDim.height > 0
              ? cfgDim.height
              : 0;

      let baseWidth = knownWidth;
      let baseHeight = knownHeight;
      let vp: pdfjsLib.PageViewport | null = null;

      if (!pdfiumReady || baseWidth <= 0 || baseHeight <= 0) {
        if (cfg.pdfDoc) {
          page = await cfg.pdfDoc.getPage(pageNumber);
          if (!this.isConfigStillMatching(cfg, epochAtStart)) return;
          const baseVp = page.getViewport({ scale: 1 });
          baseWidth = baseVp.width;
          baseHeight = baseVp.height;
        } else if (pdfiumReady) {
          const fallbackDim = cfg.pageDimensions?.[1] || { width: 612, height: 792 };
          baseWidth = baseWidth > 0 ? baseWidth : fallbackDim.width;
          baseHeight = baseHeight > 0 ? baseHeight : fallbackDim.height;
        } else {
          return;
        }
      }

      const maxDim = Math.max(1, baseWidth, baseHeight);
      const l2Scale = Math.min(L2_MAX_SCALE, this.l2MaxDimensionPx / maxDim);
      if (page) {
        vp = page.getViewport({ scale: l2Scale });
      }
      const targetW = Math.max(1, Math.round(vp ? vp.width : baseWidth * l2Scale));
      const targetH = Math.max(1, Math.round(vp ? vp.height : baseHeight * l2Scale));

      let blob: Blob | null = null;

      // Primary desktop pixel producer: multi-process C++ PDFium ('l2' background worker tier)
      if (pdfiumReady) {
        if (!this.isConfigStillMatching(cfg, epochAtStart)) return;
        const desktop = getDesktopBridge();
        if (typeof desktop?.renderPagePreviewJpeg === 'function') {
          try {
            const rawJpeg = await desktop.renderPagePreviewJpeg({
              docKey: cfg.tabId,
              revision: cfg.revision,
              pageIndex: pageNumber - 1,
              widthPx: targetW,
              heightPx: targetH,
            });
            let jpegPart: BlobPart | null = null;
            let jpegByteLen = 0;
            if (rawJpeg instanceof ArrayBuffer) {
              jpegPart = rawJpeg;
              jpegByteLen = rawJpeg.byteLength;
            } else if (ArrayBuffer.isView(rawJpeg)) {
              const view = rawJpeg as ArrayBufferView;
              jpegPart = new Uint8Array(
                view.buffer as ArrayBuffer,
                view.byteOffset,
                view.byteLength
              );
              jpegByteLen = view.byteLength;
            }
            if (jpegPart && jpegByteLen > 0) {
              blob = new Blob([jpegPart], { type: 'image/jpeg' });
              this.recordPdfiumRender();
            }
          } catch (jpegErr) {
            if (isPdfiumRevisionMismatchError(jpegErr) || isPdfiumDocNotRegisteredError(jpegErr)) {
              return;
            }
            console.warn(
              `[HezPDF][PDFium JPEG fallback] L2 page ${pageNumber} (${cfg.tabId} r${cfg.revision}):`,
              jpegErr
            );
            blob = null;
          }
        }

        if (!blob && typeof desktop?.renderPageWebp === 'function' && this.isConfigStillMatching(cfg, epochAtStart)) {
          try {
            const rawWebp = await desktop.renderPageWebp({
              docKey: cfg.tabId,
              revision: cfg.revision,
              pageIndex: pageNumber - 1,
              widthPx: targetW,
              heightPx: targetH,
            });
            let webpPart: BlobPart | null = null;
            let webpByteLen = 0;
            if (rawWebp instanceof ArrayBuffer) {
              webpPart = rawWebp;
              webpByteLen = rawWebp.byteLength;
            } else if (ArrayBuffer.isView(rawWebp)) {
              const view = rawWebp as ArrayBufferView;
              webpPart = new Uint8Array(
                view.buffer as ArrayBuffer,
                view.byteOffset,
                view.byteLength
              );
              webpByteLen = view.byteLength;
            }
            if (webpPart && webpByteLen > 0) {
              blob = new Blob([webpPart], { type: 'image/webp' });
              this.recordPdfiumRender();
            }
          } catch (webpErr) {
            if (isPdfiumRevisionMismatchError(webpErr) || isPdfiumDocNotRegisteredError(webpErr)) {
              return;
            }
            console.warn(
              `[HezPDF][PDFium WebP fallback] L2 page ${pageNumber} (${cfg.tabId} r${cfg.revision}):`,
              webpErr
            );
            blob = null;
          }
        }

        if (!blob && this.isConfigStillMatching(cfg, epochAtStart)) {
          try {
            pdfiumBitmap = await this.renderPageToImageBitmapViaPdfium({
              docKey: cfg.tabId,
              revision: cfg.revision,
              pageIndex: pageNumber - 1,
              widthPx: targetW,
              heightPx: targetH,
              tier: 'l2',
            });
            this.recordPdfiumRender();
            if (!this.isConfigStillMatching(cfg, epochAtStart)) return;

            if (typeof OffscreenCanvas !== 'undefined') {
              const offscreen = new OffscreenCanvas(pdfiumBitmap.width, pdfiumBitmap.height);
              localCanvas = offscreen;
              const offCtx = offscreen.getContext('2d', { alpha: false });
              if (offCtx) {
                offCtx.drawImage(pdfiumBitmap, 0, 0);
                blob = await offscreenCanvasToPreviewBlob(offscreen);
              }
            } else if (typeof document !== 'undefined') {
              const canvas = document.createElement('canvas');
              canvas.width = pdfiumBitmap.width;
              canvas.height = pdfiumBitmap.height;
              localCanvas = canvas;
              const ctx = canvas.getContext('2d', { alpha: false });
              if (ctx) {
                ctx.drawImage(pdfiumBitmap, 0, 0);
                blob = await canvasToPreviewBlob(canvas);
              }
            }
            if (localCanvas) {
              localCanvas.width = 0;
              localCanvas.height = 0;
              localCanvas = null;
            }
          } catch (err) {
            if (isPdfiumRevisionMismatchError(err) || isPdfiumDocNotRegisteredError(err)) {
              return;
            }
            const context = `L2 page ${pageNumber} (${cfg.tabId} r${cfg.revision})`;
            console.warn('[HezPDF][PDFium fallback]', context, err);
            this.recordPdfJsFallback(context, err);
            // Seamless fallback to PDF.js below
            blob = null;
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
      } else if (this.isPdfiumAvailable() && this.isConfigStillMatching(cfg, epochAtStart)) {
        const context = `L2 page ${pageNumber}`;
        this.warnPdfiumDocNotRegistered(cfg.tabId, cfg.revision, context);
        this.recordPdfJsFallback(`PDFium skipped - doc not registered (${context})`);
      }

      if (!blob) {
        if (!this.isConfigStillMatching(cfg, epochAtStart)) return;
        if (!page) {
          if (!cfg.pdfDoc) return;
          page = await cfg.pdfDoc.getPage(pageNumber);
          if (!this.isConfigStillMatching(cfg, epochAtStart)) return;
        }
        if (!vp) {
          vp = page.getViewport({ scale: l2Scale });
        }
        let offscreen: OffscreenCanvas | null = null;
        let offCtx: OffscreenCanvasRenderingContext2D | null = null;
        if (typeof OffscreenCanvas !== 'undefined') {
          try {
            offscreen = new OffscreenCanvas(targetW, targetH);
            offCtx = offscreen.getContext('2d', { alpha: false, willReadFrequently: true });
            if (!offCtx) {
              offscreen.width = 0;
              offscreen.height = 0;
              offscreen = null;
            }
          } catch {
            offscreen = null;
            offCtx = null;
          }
        }

        if (offscreen && offCtx) {
          localCanvas = offscreen;
          (offCtx as OffscreenCanvasRenderingContext2D & { reset?: () => void }).reset?.();
          offCtx.setTransform(1, 0, 0, 1, 0, 0);
          offCtx.fillStyle = '#FFFFFF';
          offCtx.fillRect(0, 0, targetW, targetH);

          const task = page.render({
            canvas: offscreen as unknown as HTMLCanvasElement,
            canvasContext: offCtx as unknown as CanvasRenderingContext2D,
            viewport: vp,
          });
          this.activeRenderTask = task;
          this.activeRenderTabId = cfg.tabId;
          this.activeRenderPage = pageNumber;
          await task.promise;
          this.activeRenderTask = null;
          this.activeRenderTabId = null;
          this.activeRenderPage = null;

          if (!this.isConfigStillMatching(cfg, epochAtStart)) return;
          blob = await offscreenCanvasToPreviewBlob(offscreen);
        } else {
          if (typeof document === 'undefined') return;
          const canvas = document.createElement('canvas');
          canvas.width = targetW;
          canvas.height = targetH;
          localCanvas = canvas;
          const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
          if (!ctx) return;
          (ctx as CanvasRenderingContext2D & { reset?: () => void }).reset?.();
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, targetW, targetH);

          const task = page.render({ canvas, canvasContext: ctx, viewport: vp });
          this.activeRenderTask = task;
          this.activeRenderTabId = cfg.tabId;
          this.activeRenderPage = pageNumber;
          await task.promise;
          this.activeRenderTask = null;
          this.activeRenderTabId = null;
          this.activeRenderPage = null;

          if (!this.isConfigStillMatching(cfg, epochAtStart)) return;
          blob = await canvasToPreviewBlob(canvas);
        }
      }

      if (blob && this.isConfigStillMatching(cfg, epochAtStart)) {
        this.putL2BlobInternal(cfg.tabId, cfg.revision, pageNumber, blob, targetW, targetH);
        this.emitProgress(cfg.tabId, false);
      }
    } catch {
      // Cancelled or transient page render error — skip silently
    } finally {
      this.activeRenderTask = null;
      this.activeRenderTabId = null;
      this.activeRenderPage = null;
      if (localCanvas) {
        localCanvas.width = 0;
        localCanvas.height = 0;
        localCanvas = null;
      }
      if (page && !this.protectedKeys.has(key)) {
        try {
          page.cleanup();
        } catch {
          // ignore
        }
      }
    }
  }

  private async renderSingleL1Page(
    cfg: BackgroundPrerenderConfig,
    pageNumber: number,
    dpr: number,
    l1PreloadLimit: number
  ): Promise<'rendered' | 'satisfied' | 'budget-full' | 'aborted'> {
    if (typeof OffscreenCanvas === 'undefined' && typeof document === 'undefined') {
      return 'budget-full';
    }
    const epochAtStart = this.invalidationEpoch;
    const key = makePageKey(cfg.tabId, cfg.revision, pageNumber);
    let page: pdfjsLib.PDFPageProxy | null = null;
    let localCanvas: OffscreenCanvas | HTMLCanvasElement | null = null;
    let pdfiumBitmap: ImageBitmap | null = null;

    try {
      const pdfiumReady =
        this.isPdfiumAvailable() && (await this.waitForPdfiumDocRegistered(cfg.tabId, cfg.revision));
      if (!this.isConfigStillMatching(cfg, epochAtStart)) return 'aborted';

      const hubData = getPageUniversalData(cfg.tabId, cfg.revision, pageNumber);
      const cfgDim = cfg.pageDimensions?.[pageNumber];
      let baseWidth =
        cfgDim && cfgDim.width > 0
          ? cfgDim.width
          : hubData && hubData.width > 0
            ? hubData.width
            : 0;
      let baseHeight =
        cfgDim && cfgDim.height > 0
          ? cfgDim.height
          : hubData && hubData.height > 0
            ? hubData.height
            : 0;

      if (!pdfiumReady || baseWidth <= 0 || baseHeight <= 0) {
        if (cfg.pdfDoc) {
          page = await cfg.pdfDoc.getPage(pageNumber);
          if (!this.isConfigStillMatching(cfg, epochAtStart)) return 'aborted';
          const baseVp = page.getViewport({ scale: 1 });
          baseWidth = baseVp.width;
          baseHeight = baseVp.height;
        } else if (pdfiumReady) {
          const fallbackDim = cfg.pageDimensions?.[1] || { width: 612, height: 792 };
          baseWidth = baseWidth > 0 ? baseWidth : fallbackDim.width;
          baseHeight = baseHeight > 0 ? baseHeight : fallbackDim.height;
        } else {
          return 'aborted';
        }
      }

      const maxDim = Math.max(1, baseWidth, baseHeight);
      const rawRenderScale = cfg.activeScale * dpr;
      const singlePassMaxDimPx = this.resolveSinglePassMaxDimPx(
        baseWidth,
        baseHeight,
        rawRenderScale,
        MAX_CANVAS_DIM_PX
      );
      let cappedAtMaxDim = maxDim * rawRenderScale > singlePassMaxDimPx;
      let safeRenderScale = cappedAtMaxDim ? singlePassMaxDimPx / maxDim : rawRenderScale;
      const checkW = Math.max(1, Math.round(baseWidth * safeRenderScale));
      const checkH = Math.max(1, Math.round(baseHeight * safeRenderScale));
      if (checkW * checkH > PDFIUM_SINGLE_PASS_MAX_PIXELS) {
        cappedAtMaxDim = maxDim * rawRenderScale > MAX_CANVAS_DIM_PX;
        safeRenderScale = cappedAtMaxDim ? MAX_CANVAS_DIM_PX / maxDim : rawRenderScale;
      }
      if (this.pureScanByKey.get(key) && safeRenderScale > PURE_SCAN_MAX_SCALE) {
        safeRenderScale = PURE_SCAN_MAX_SCALE;
        cappedAtMaxDim = true;
      }

      const existing = this.l1Map.get(key);
      if (existing) {
        const relDiff = Math.abs(existing.scale - safeRenderScale) / Math.max(0.01, safeRenderScale);
        if (relDiff <= 0.04) {
          existing.cappedAtMaxDim = existing.cappedAtMaxDim || cappedAtMaxDim;
          existing.targetActiveScale = cfg.activeScale;
          return 'satisfied';
        }
      }

      let vp: pdfjsLib.PageViewport | null = page ? page.getViewport({ scale: safeRenderScale }) : null;
      const targetW = Math.max(1, Math.round(vp ? vp.width : baseWidth * safeRenderScale));
      const targetH = Math.max(1, Math.round(vp ? vp.height : baseHeight * safeRenderScale));
      const estimatedBytes = targetW * targetH * 4;
      const existingBytes = existing ? existing.byteSize : 0;

      // Stop Stage 3 once adding the next bitmap would push L1 GPU usage past 85% of effectiveL1CapBytes
      if (this.l1BytesTotal - existingBytes + estimatedBytes > l1PreloadLimit) {
        return 'budget-full';
      }

      // Primary desktop pixel producer: multi-process C++ PDFium ('fg' tier)
      if (pdfiumReady) {
        if (!this.isConfigStillMatching(cfg, epochAtStart)) return 'aborted';
        try {
          pdfiumBitmap = await this.renderPageToImageBitmapViaPdfium({
            docKey: cfg.tabId,
            revision: cfg.revision,
            pageIndex: pageNumber - 1,
            widthPx: targetW,
            heightPx: targetH,
            tier: 'fg',
          });
          this.recordPdfiumRender();
          if (!this.isConfigStillMatching(cfg, epochAtStart)) {
            return 'aborted';
          }
          const bmpToStore = pdfiumBitmap;
          pdfiumBitmap = null;
          this.putL1Bitmap(cfg.tabId, cfg.revision, pageNumber, bmpToStore, safeRenderScale, undefined, {
            cappedAtMaxDim,
            targetActiveScale: cfg.activeScale,
            epochAtStart,
          });
          return 'rendered';
        } catch (err) {
          if (pdfiumBitmap) {
            try {
              pdfiumBitmap.close();
            } catch {
              // ignore
            }
            pdfiumBitmap = null;
          }
          if (isPdfiumRevisionMismatchError(err)) {
            return 'aborted';
          }
          const context = `L1 page ${pageNumber} (${cfg.tabId} r${cfg.revision})`;
          console.warn('[HezPDF][PDFium fallback]', context, err);
          this.recordPdfJsFallback(context, err);
          // Seamless fallback to PDF.js below
        }
      } else if (this.isPdfiumAvailable() && this.isConfigStillMatching(cfg, epochAtStart)) {
        const context = `L1 page ${pageNumber}`;
        this.warnPdfiumDocNotRegistered(cfg.tabId, cfg.revision, context);
        this.recordPdfJsFallback(`PDFium skipped - doc not registered (${context})`);
      }

      if (!this.isConfigStillMatching(cfg, epochAtStart)) return 'aborted';
      if (!page) {
        if (!cfg.pdfDoc) return 'aborted';
        page = await cfg.pdfDoc.getPage(pageNumber);
        if (!this.isConfigStillMatching(cfg, epochAtStart)) return 'aborted';
      }
      if (!vp) {
        vp = page.getViewport({ scale: safeRenderScale });
      }

      let offscreen: OffscreenCanvas | null = null;
      let offCtx: OffscreenCanvasRenderingContext2D | null = null;
      if (typeof OffscreenCanvas !== 'undefined') {
        try {
          offscreen = new OffscreenCanvas(targetW, targetH);
          offCtx = offscreen.getContext('2d', { alpha: false, willReadFrequently: true });
          if (!offCtx) {
            offscreen.width = 0;
            offscreen.height = 0;
            offscreen = null;
          }
        } catch {
          offscreen = null;
          offCtx = null;
        }
      }

      if (offscreen && offCtx) {
        localCanvas = offscreen;
        (offCtx as OffscreenCanvasRenderingContext2D & { reset?: () => void }).reset?.();
        offCtx.setTransform(1, 0, 0, 1, 0, 0);
        offCtx.fillStyle = '#FFFFFF';
        offCtx.fillRect(0, 0, targetW, targetH);

        const task = page.render({
          canvas: offscreen as unknown as HTMLCanvasElement,
          canvasContext: offCtx as unknown as CanvasRenderingContext2D,
          viewport: vp,
        });
        this.activeRenderTask = task;
        this.activeRenderTabId = cfg.tabId;
        this.activeRenderPage = pageNumber;
        await task.promise;
        this.activeRenderTask = null;
        this.activeRenderTabId = null;
        this.activeRenderPage = null;
      } else {
        if (typeof document === 'undefined') return 'budget-full';
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        localCanvas = canvas;
        const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
        if (!ctx) return 'budget-full';
        (ctx as CanvasRenderingContext2D & { reset?: () => void }).reset?.();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, targetW, targetH);

        const task = page.render({ canvas, canvasContext: ctx, viewport: vp });
        this.activeRenderTask = task;
        this.activeRenderTabId = cfg.tabId;
        this.activeRenderPage = pageNumber;
        await task.promise;
        this.activeRenderTask = null;
        this.activeRenderTabId = null;
        this.activeRenderPage = null;
      }

      if (!this.isConfigStillMatching(cfg, epochAtStart)) return 'aborted';

      await this.putL1FromCanvas(cfg.tabId, cfg.revision, pageNumber, localCanvas, safeRenderScale, undefined, {
        cappedAtMaxDim,
        targetActiveScale: cfg.activeScale,
      });
      return 'rendered';
    } catch {
      return 'satisfied';
    } finally {
      this.activeRenderTask = null;
      this.activeRenderTabId = null;
      this.activeRenderPage = null;
      if (pdfiumBitmap) {
        try {
          pdfiumBitmap.close();
        } catch {
          // ignore
        }
        pdfiumBitmap = null;
      }
      if (localCanvas) {
        localCanvas.width = 0;
        localCanvas.height = 0;
        localCanvas = null;
      }
      if (page && !this.protectedKeys.has(key)) {
        try {
          page.cleanup();
        } catch {
          // ignore
        }
      }
    }
  }

  private isConfigStillMatching(cfg: BackgroundPrerenderConfig, epochAtStart: number): boolean {
    if (this.invalidationEpoch !== epochAtStart) return false;
    if (this.activeForegroundRenders > 0) return false;
    const cur = this.prerenderConfig;
    if (!cur || cur.paused) return false;
    if (cur.tabId !== cfg.tabId || cur.revision !== cfg.revision || cur.pdfDoc !== cfg.pdfDoc) {
      return false;
    }
    if (Date.now() < this.userActivityUntil) return false;
    return true;
  }

  // ---------------------------------------------------------------------------
  // Telemetry & Subscriptions (consumed by Settings & BackgroundActivityPill UI)
  // ---------------------------------------------------------------------------

  public getMemoryBreakdown(externalStats?: ExternalRamStats): MemoryBreakdownSnapshot {
    const ext = externalStats ??
      this.externalRamStatsProvider?.() ?? {
        textHubBytes: 0,
        snapBytes: 0,
        snapCachedPages: 0,
        snapSpilledPages: 0,
      };
    const documentsAndEngineBytes = this.getDocumentsAndEngineBytes();
    const l2PreviewsBytes = this.l2BytesTotal;
    const warmZoomTilesBytes = this.warmTileBytesTotal;
    const textAndSnapBytes = Math.max(0, ext.textHubBytes) + Math.max(0, ext.snapBytes);
    const estimatedTotalRamBytes =
      documentsAndEngineBytes + l2PreviewsBytes + warmZoomTilesBytes + textAndSnapBytes;

    const displayAndScratchBytes = this.getExternalGpuBytesTotal('zoom-tiles');
    const activeZoomTilesBytes =
      (this.externalGpuBytesByBucket.get('zoom-tiles') ?? 0) + this.gpuZoomTileBytesTotal;
    const l1BitmapsBytes = this.l1BytesTotal;
    const gpuUsedBytes = displayAndScratchBytes + activeZoomTilesBytes + l1BitmapsBytes;

    return {
      targetTotalRamBytes: this.budgetBytes,
      estimatedTotalRamBytes,
      overBudgetWarning: estimatedTotalRamBytes > this.budgetBytes,
      buckets: {
        documentsAndEngineBytes,
        l2PreviewsBytes,
        l2SpilledCount: this.l3Keys.size,
        warmZoomTilesBytes,
        warmZoomTilesCount: this.warmTileMap.size,
        warmZoomTilesSpilledCount: this.warmTileL3Keys.size,
        textAndSnapBytes,
        snapCachedPages: ext.snapCachedPages,
        snapSpilledPages: ext.snapSpilledPages,
      },
      gpu: {
        mode: this.runtimeMemoryMode,
        capBytes: this.getEffectiveGpuPoolCapBytes(),
        baseCapBytes: this.baseGpuPoolCapBytes,
        usedBytes: gpuUsedBytes,
        displayAndScratchBytes,
        activeZoomTilesBytes,
        l1BitmapsBytes,
        crashCutActive: this.gpuCrashCutCount > 0,
        crashCutCount: this.gpuCrashCutCount,
        l2MaxDimensionPx: this.l2MaxDimensionPx,
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Real Import & Zoom/Pan Tile Timing Diagnostics
  // ---------------------------------------------------------------------------

  public beginPdfOpenTiming(params: {
    tabId: string;
    openStartAt: number;
    fileName: string;
    fileSizeBytes: number;
    pageCount: number;
    diskReadMs: number;
    hezInspectMs: number;
    hezRestored?: boolean;
    probePdfJsMs: number;
  }): void {
    const openedAt = Date.now();
    const safeDiskRead = Math.max(0, Math.round(params.diskReadMs));
    const safeHezInspect = Math.max(0, Math.round(params.hezInspectMs));
    const safeProbePdfJs = Math.max(0, Math.round(params.probePdfJsMs));
    const hezRestored = Boolean(params.hezRestored);
    const nowPerf = performance.now();

    this.pendingOpenTimingsByTab.set(params.tabId, {
      openStartAt: params.openStartAt,
      fileName: params.fileName,
      fileSizeBytes: Math.max(0, Math.round(params.fileSizeBytes)),
      pageCount: Math.max(0, Math.round(params.pageCount)),
      diskReadMs: safeDiskRead,
      hezInspectMs: safeHezInspect,
      hezRestored,
      probePdfJsMs: safeProbePdfJs,
      pdfJsLoadMs: safeProbePdfJs,
      pdfJsLoadEndAt: null,
      openedAt,
    });

    this.lastOpenedPdfTiming = {
      tabId: params.tabId,
      fileName: params.fileName,
      fileSizeBytes: Math.max(0, Math.round(params.fileSizeBytes)),
      pageCount: Math.max(0, Math.round(params.pageCount)),
      totalMs: Math.max(0, Math.round(nowPerf - params.openStartAt)),
      diskReadMs: safeDiskRead,
      hezInspectMs: safeHezInspect,
      hezRestored,
      pdfJsLoadMs: safeProbePdfJs,
      firstPagePaintMs: null,
      openedAt,
    };
  }

  public recordPdfOpenHezStatus(
    tabId: string,
    hezRestored: boolean,
    hezInspectMs?: number
  ): void {
    const safeHezInspect =
      typeof hezInspectMs === 'number' && Number.isFinite(hezInspectMs)
        ? Math.max(0, Math.round(hezInspectMs))
        : undefined;
    const pending = this.pendingOpenTimingsByTab.get(tabId);
    if (pending) {
      pending.hezRestored = Boolean(hezRestored);
      if (safeHezInspect !== undefined) {
        pending.hezInspectMs = safeHezInspect;
      }
    }
    if (this.lastOpenedPdfTiming && this.lastOpenedPdfTiming.tabId === tabId) {
      this.lastOpenedPdfTiming = {
        ...this.lastOpenedPdfTiming,
        hezRestored: Boolean(hezRestored),
        ...(safeHezInspect !== undefined ? { hezInspectMs: safeHezInspect } : {}),
      };
    }
  }

  public recordPdfJsLoadComplete(tabId: string, mainPdfJsMs: number): void {
    const safeMainMs = Math.max(0, Math.round(mainPdfJsMs));
    const pending = this.pendingOpenTimingsByTab.get(tabId);
    if (pending && pending.pdfJsLoadEndAt === null) {
      const nowPerf = performance.now();
      pending.pdfJsLoadMs = pending.probePdfJsMs + safeMainMs;
      pending.pdfJsLoadEndAt = nowPerf;
      this.lastOpenedPdfTiming = {
        tabId,
        fileName: pending.fileName,
        fileSizeBytes: pending.fileSizeBytes,
        pageCount: pending.pageCount,
        totalMs: Math.max(0, Math.round(nowPerf - pending.openStartAt)),
        diskReadMs: pending.diskReadMs,
        hezInspectMs: pending.hezInspectMs,
        hezRestored: pending.hezRestored,
        pdfJsLoadMs: pending.pdfJsLoadMs,
        firstPagePaintMs:
          this.lastOpenedPdfTiming?.tabId === tabId
            ? this.lastOpenedPdfTiming.firstPagePaintMs
            : null,
        openedAt: pending.openedAt,
      };
      return;
    }
    if (this.lastOpenedPdfTiming && this.lastOpenedPdfTiming.tabId === tabId) {
      this.lastOpenedPdfTiming = {
        ...this.lastOpenedPdfTiming,
        pdfJsLoadMs: this.lastOpenedPdfTiming.pdfJsLoadMs + safeMainMs,
      };
    }
  }

  public recordFirstPagePaint(tabId: string): void {
    const waiters = this.firstPagePaintWaiters.get(tabId);
    if (waiters) {
      this.firstPagePaintWaiters.delete(tabId);
      for (const resolve of waiters) {
        try {
          resolve();
        } catch {
          // ignore waiter errors
        }
      }
    }

    const pending = this.pendingOpenTimingsByTab.get(tabId);
    if (!pending) return;
    const nowPerf = performance.now();
    const paintMs =
      pending.pdfJsLoadEndAt !== null
        ? Math.max(0, Math.round(nowPerf - pending.pdfJsLoadEndAt))
        : Math.max(0, Math.round(nowPerf - pending.openStartAt - pending.diskReadMs));
    const totalMs = Math.max(0, Math.round(nowPerf - pending.openStartAt));
    this.lastOpenedPdfTiming = {
      tabId,
      fileName: pending.fileName,
      fileSizeBytes: pending.fileSizeBytes,
      pageCount: pending.pageCount,
      totalMs,
      diskReadMs: pending.diskReadMs,
      hezInspectMs: pending.hezInspectMs,
      hezRestored: pending.hezRestored,
      pdfJsLoadMs: pending.pdfJsLoadMs,
      firstPagePaintMs: paintMs,
      openedAt: pending.openedAt,
    };
    this.pendingOpenTimingsByTab.delete(tabId);
  }

  public waitForFirstPagePaintOrTimeout(tabId: string, timeoutMs = 180): Promise<void> {
    if (!tabId || !this.pendingOpenTimingsByTab.has(tabId)) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        const set = this.firstPagePaintWaiters.get(tabId);
        if (set) {
          set.delete(finish);
          if (set.size === 0) {
            this.firstPagePaintWaiters.delete(tabId);
          }
        }
        resolve();
      };
      const timer = window.setTimeout(finish, Math.max(16, timeoutMs));
      let set = this.firstPagePaintWaiters.get(tabId);
      if (!set) {
        set = new Set();
        this.firstPagePaintWaiters.set(tabId, set);
      }
      set.add(finish);
    });
  }

  public recordZoomTileGpuHit(count = 1): void {
    if (count > 0) {
      this.tileDiagGpuHits += Math.round(count);
    }
  }

  public recordZoomTileWarmRecovery(count = 1): void {
    if (count > 0) {
      this.tileDiagWarmRecoveries += Math.round(count);
    }
  }

  public recordZoomTileRender(elapsedMs: number): void {
    if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return;
    this.tileDiagRenders += 1;
    this.tileDiagTotalRenderMs += elapsedMs;
  }

  public recordZoomTileEviction(count = 1): void {
    if (count > 0) {
      this.tileDiagEvictions += Math.round(count);
    }
  }

  public recordPdfiumRender(): void {
    this.pdfiumRenders += 1;
  }

  public recordPdfJsFallback(context: string, err?: unknown): void {
    void context;
    void err;
    this.pdfJsFallbacks += 1;
  }

  public warnPdfiumDocNotRegistered(docKey: string, revision: number, context: string): void {
    const warnKey = `${docKey}::${revision}::${context}`;
    const now = Date.now();
    const lastWarnAt = this.pdfiumNotRegisteredWarnAt.get(warnKey) ?? 0;
    if (now - lastWarnAt < 5000) return;
    this.pdfiumNotRegisteredWarnAt.set(warnKey, now);
    if (this.pdfiumNotRegisteredWarnAt.size > 128) {
      const oldestKey = this.pdfiumNotRegisteredWarnAt.keys().next().value;
      if (oldestKey !== undefined) {
        this.pdfiumNotRegisteredWarnAt.delete(oldestKey);
      }
    }
    console.warn('[HezPDF][PDFium skipped - doc not registered]', {
      docKey,
      revision,
      context,
    });
  }

  public resetZoomTileDiagnostics(): void {
    this.tileDiagGpuHits = 0;
    this.tileDiagWarmRecoveries = 0;
    this.tileDiagRenders = 0;
    this.tileDiagEvictions = 0;
    this.tileDiagTotalRenderMs = 0;
    this.pdfiumRenders = 0;
    this.pdfJsFallbacks = 0;
  }

  public getPerformanceDiagnostics(): PerformanceDiagnosticsSnapshot {
    return {
      lastOpenedPdf: this.lastOpenedPdfTiming ? { ...this.lastOpenedPdfTiming } : null,
      tiles: {
        gpuTileHits: this.tileDiagGpuHits,
        warmTileRecoveries: this.tileDiagWarmRecoveries,
        tileRenders: this.tileDiagRenders,
        tileEvictions: this.tileDiagEvictions,
        avgTileRenderMs:
          this.tileDiagRenders > 0
            ? Math.round((this.tileDiagTotalRenderMs / this.tileDiagRenders) * 10) / 10
            : 0,
      },
      renderers: {
        pdfiumRenders: this.pdfiumRenders,
        pdfJsFallbacks: this.pdfJsFallbacks,
      },
    };
  }

  public getProgress(tabId: string): BackgroundPageCacheProgress {
    const cfg = this.prerenderConfig?.tabId === tabId ? this.prerenderConfig : null;
    const docEntry = this.tabDocs.get(tabId);
    const totalPages = cfg?.numPages ?? docEntry?.doc.numPages ?? 0;
    const rev = cfg?.revision ?? this.getTabRevision(tabId);

    const l2OrL3Pages = new Set<number>();
    let l1ReadyPages = 0;
    let l3SpilledPages = 0;

    for (const entry of this.l1Map.values()) {
      if (entry.tabId === tabId && entry.revision === rev) {
        l1ReadyPages += 1;
      }
    }
    for (const entry of this.l2Map.values()) {
      if (entry.tabId === tabId && entry.revision === rev) {
        l2OrL3Pages.add(entry.pageNumber);
      }
    }
    for (const meta of this.l3Keys.values()) {
      if (meta.tabId === tabId && meta.revision === rev) {
        l3SpilledPages += 1;
        l2OrL3Pages.add(meta.pageNumber);
      }
    }

    const isActiveTab = this.prerenderConfig?.tabId === tabId;
    const l2FullyCached = totalPages > 0 && l2OrL3Pages.size >= totalPages;
    const effectiveStage =
      !isActiveTab ||
      this.prerenderConfig?.paused ||
      (this.prerenderStage === 'l2-previews' && l2FullyCached)
        ? 'idle'
        : this.prerenderStage;
    const isRunning = Boolean(
      isActiveTab && !this.prerenderConfig?.paused && effectiveStage !== 'idle'
    );

    return {
      tabId,
      totalPages,
      l2ReadyPages: l2OrL3Pages.size,
      l1ReadyPages,
      l3SpilledPages,
      ramUsedBytes: this.getRamUsedBytes(),
      ramBudgetBytes: this.budgetBytes,
      stage: effectiveStage,
      isRunning,
    };
  }

  public subscribeCacheProgress(listener: ProgressListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitProgress(tabId: string, immediate: boolean): void {
    if (this.listeners.size === 0) return;
    const now = Date.now();
    if (!immediate && now - this.lastEmitAt < 100) {
      this.pendingEmitTabId = tabId;
      if (this.pendingEmitTimer === null) {
        this.pendingEmitTimer = window.setTimeout(() => {
          this.pendingEmitTimer = null;
          const targetTab = this.pendingEmitTabId;
          this.pendingEmitTabId = null;
          if (targetTab) {
            this.emitProgress(targetTab, true);
          }
        }, 100);
      }
      return;
    }

    this.lastEmitAt = now;
    const snapshot = this.getProgress(tabId);
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        // ignore subscriber errors
      }
    }
  }
}

export const pageRenderCache = new PageRenderCacheManager();

export function isPdfiumRevisionMismatchError(err: unknown): boolean {
  return String(err).toLowerCase().includes('revision mismatch');
}

export function isPdfiumDocNotRegisteredError(err: unknown): boolean {
  return String(err).toLowerCase().includes('is not registered');
}

export function renderPageToImageBitmapViaPdfium(
  params: PdfiumRenderPageParams
): Promise<ImageBitmap> {
  return pageRenderCache.renderPageToImageBitmapViaPdfium(params);
}

export function prefetchPdfiumRegion(params: PdfiumPrefetchRegionParams): Promise<void> {
  return pageRenderCache.prefetchPdfiumRegion(params);
}

export function cancelPdfiumPrefetch(docKey: string): Promise<void> {
  return pageRenderCache.cancelPdfiumPrefetch(docKey);
}

export function computeInspectZoomScale(target12ptPx: number): number {
  const clamped = Math.max(
    12,
    Math.min(48, Number.isFinite(target12ptPx) ? target12ptPx : 24)
  );
  return Math.round((clamped / 12) * 10000) / 10000;
}

export function resolveInspectBackingScale(
  inspectScale: number,
  pageWidthPt: number,
  pageHeightPt: number,
  dpr: number
): number {
  const safeInspect = Number.isFinite(inspectScale) && inspectScale > 0 ? inspectScale : 2;
  const safeDpr = Math.max(1, Number.isFinite(dpr) ? dpr : 1);
  const maxEdgeScale = 8192 / (Math.max(1, pageWidthPt, pageHeightPt) * safeDpr);
  return Math.round(Math.min(safeInspect, maxEdgeScale) * 10000) / 10000;
}

