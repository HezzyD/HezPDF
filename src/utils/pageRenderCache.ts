import type { PDFDocumentProxy } from 'pdfjs-dist';
import type * as pdfjsLib from 'pdfjs-dist';
import type { BackgroundPageCacheProgress } from '../types/pdf';
import { createPdfJsLoadingTask } from './pdfJsConfig';

const MAX_LIVE_TAB_DOCS = 8;
const DEFAULT_BUDGET_MB = 512;
const ALLOWED_BUDGET_MB_MIN = 256;
const ALLOWED_BUDGET_MB_MAX = 2048;
const L2_MAX_DIMENSION_PX = 1600;
const L2_MAX_SCALE = 2.0;
const L2_WEBP_QUALITY = 0.85;
const MAX_L1_GPU_BYTES = 192 * 1024 * 1024;
const L1_PRELOAD_BUDGET_RATIO = 0.85;
const L1_PRELOAD_PAGE_RADIUS = 3;
const L1_PRELOAD_MAX_ACTIVE_SCALE = 2.2;
const MAX_CANVAS_DIM_PX = 4800;
const PURE_SCAN_MAX_SCALE = 2.5;
const OPFS_DIR_NAME = 'hezpdf-page-cache';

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

export interface BackgroundPrerenderConfig {
  tabId: string;
  revision: number;
  pdfDoc: PDFDocumentProxy;
  numPages: number;
  currentPage: number;
  activeScale: number;
  paused: boolean;
  protectedPages?: number[];
}

type ProgressListener = (progress: BackgroundPageCacheProgress) => void;

function makePageKey(tabId: string, revision: number, pageNumber: number): string {
  return `${tabId}::${revision}::${pageNumber}`;
}

function makeOpfsFileName(tabId: string, revision: number, pageNumber: number): string {
  const safeTab = tabId.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${safeTab}__r${revision}__p${pageNumber}.webp`;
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

  // 3-Tier Page Cache
  private l1Map = new Map<string, L1BitmapEntry>();
  private l2Map = new Map<string, L2PreviewEntry>();
  private l3Keys = new Map<string, { tabId: string; revision: number; pageNumber: number; fileName: string }>();
  private pureScanByKey = new Map<string, boolean>();
  private l1BytesTotal = 0;
  private l2BytesTotal = 0;
  private budgetBytes = DEFAULT_BUDGET_MB * 1024 * 1024;
  private invalidationEpoch = 0;

  // OPFS lazy handle
  private opfsDirPromise: Promise<FileSystemDirectoryHandle | null> | null = null;
  private opfsAvailable = true;

  // Progressive Background Pre-Render Queue
  private prerenderConfig: BackgroundPrerenderConfig | null = null;
  private protectedKeys = new Set<string>();
  private userActivityUntil = 0;
  private prerenderRunning = false;
  private prerenderStage: 'idle' | 'l2-previews' | 'l1-preload' = 'idle';
  private activeRenderTask: pdfjsLib.RenderTask | null = null;
  private activeRenderTabId: string | null = null;
  private activeRenderPage: number | null = null;
  private wakeTimer: number | null = null;
  private reusableCanvas: HTMLCanvasElement | null = null;
  private reusableOffscreenCanvas: OffscreenCanvas | null = null;

  // Telemetry & Subscriptions
  private listeners = new Set<ProgressListener>();
  private lastEmitAt = 0;
  private pendingEmitTabId: string | null = null;
  private pendingEmitTimer: number | null = null;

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
  }

  private evictExcessTabDocs(protectedTabId: string): void {
    while (this.tabDocs.size > MAX_LIVE_TAB_DOCS) {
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
  // Budget & Eviction (L1 -> L2 -> L3 OPFS)
  // ---------------------------------------------------------------------------

  public setBudgetMb(mb: number): void {
    const clamped = Math.max(ALLOWED_BUDGET_MB_MIN, Math.min(ALLOWED_BUDGET_MB_MAX, Math.round(mb || DEFAULT_BUDGET_MB)));
    this.budgetBytes = clamped * 1024 * 1024;
    this.enforceBudget();
    if (this.prerenderConfig) {
      this.emitProgress(this.prerenderConfig.tabId, true);
      this.schedulePrerenderLoop(50);
    }
  }

  public getRamUsedBytes(): number {
    return this.l1BytesTotal + this.l2BytesTotal;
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

  private getEffectiveL1CapBytes(): number {
    return Math.min(MAX_L1_GPU_BYTES, Math.round(this.budgetBytes * 0.5));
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

    // 1. Cap GPU-backed L1 ImageBitmaps to effectiveL1CapBytes (max 192 MB or 50% of budget)
    while (this.l1BytesTotal > effectiveL1CapBytes) {
      let oldestL1Key: string | null = null;
      let oldestL1Time = Infinity;
      for (const [k, entry] of this.l1Map.entries()) {
        if (protectedSet.has(k)) continue;
        if (entry.lastUsedAt < oldestL1Time) {
          oldestL1Time = entry.lastUsedAt;
          oldestL1Key = k;
        }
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

    // 2. Enforce total (L1 + L2) <= budgetBytes by spilling oldest unprotected L2 WebP blobs to L3 OPFS
    while (this.l1BytesTotal + this.l2BytesTotal > this.budgetBytes) {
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

      // Fallback if only protected L2 entries remain: evict oldest unprotected L1 bitmap if any
      let oldestL1Key: string | null = null;
      let oldestL1Time = Infinity;
      for (const [k, entry] of this.l1Map.entries()) {
        if (protectedSet.has(k)) continue;
        if (entry.lastUsedAt < oldestL1Time) {
          oldestL1Time = entry.lastUsedAt;
          oldestL1Key = k;
        }
      }

      if (oldestL1Key) {
        const entry = this.l1Map.get(oldestL1Key);
        if (entry) {
          this.l1Map.delete(oldestL1Key);
          this.l1BytesTotal = Math.max(0, this.l1BytesTotal - entry.byteSize);
          try {
            entry.bitmap.close();
          } catch {
            // ignore
          }
          continue;
        }
      }

      // Only protected entries remain in RAM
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

  public async putL1FromCanvas(
    tabId: string,
    revision: number,
    pageNumber: number,
    canvas: HTMLCanvasElement,
    renderScale: number,
    protectedKeys?: Set<string>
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

    if (this.invalidationEpoch !== epochAtStart) {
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
    this.l1Map.set(key, {
      key,
      tabId,
      revision,
      pageNumber,
      bitmap,
      width: bitmap.width,
      height: bitmap.height,
      scale: renderScale,
      byteSize,
      lastUsedAt: Date.now(),
    });
    this.l1BytesTotal += byteSize;

    const localProtected = new Set<string>(protectedKeys);
    localProtected.add(key);
    this.enforceBudget(localProtected);
    this.emitProgress(tabId, false);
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
  // Invalidation
  // ---------------------------------------------------------------------------

  public invalidateTab(tabId: string): void {
    this.invalidationEpoch += 1;
    const nextRev = this.getTabRevision(tabId) + 1;
    this.tabRevisionById.set(tabId, nextRev);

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

  public invalidatePages(tabId: string, pageNumbers: number[]): void {
    if (pageNumbers.length === 0) return;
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
    if (opfsToDelete.length > 0) {
      void this.deleteOpfsFiles(opfsToDelete);
    }

    this.emitProgress(tabId, true);
    if (this.prerenderConfig?.tabId === tabId && !this.prerenderConfig.paused) {
      this.schedulePrerenderLoop(50);
    }
  }

  // ---------------------------------------------------------------------------
  // Progressive Background Pre-Render Queue
  // ---------------------------------------------------------------------------

  public notifyUserActivity(pauseMs = 1200): void {
    const until = Date.now() + Math.max(50, pauseMs);
    if (until > this.userActivityUntil) {
      this.userActivityUntil = until;
    }
    if (this.activeRenderTask) {
      this.cancelActiveBackgroundRender();
    }
    if (this.prerenderConfig && !this.prerenderConfig.paused) {
      this.schedulePrerenderLoop(Math.max(50, pauseMs) + 20);
    }
  }

  public configureBackgroundPrerender(config: BackgroundPrerenderConfig | null): void {
    const prev = this.prerenderConfig;
    this.prerenderConfig = config;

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
      !config ||
      !prev ||
      prev.tabId !== config.tabId ||
      prev.revision !== config.revision ||
      prev.pdfDoc !== config.pdfDoc;

    if (!config || config.paused || docChanged) {
      this.cancelActiveBackgroundRender();
    }

    if (!config || config.paused || config.numPages <= 0) {
      this.prerenderStage = 'idle';
      if (config) {
        this.emitProgress(config.tabId, true);
      }
      return;
    }

    this.schedulePrerenderLoop(40);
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

  private getReusableCanvas(): HTMLCanvasElement | null {
    if (typeof document === 'undefined') return null;
    if (!this.reusableCanvas) {
      this.reusableCanvas = document.createElement('canvas');
    }
    return this.reusableCanvas;
  }

  private getReusableOffscreenCanvas(width: number, height: number): OffscreenCanvas | null {
    if (typeof OffscreenCanvas === 'undefined') return null;
    try {
      if (!this.reusableOffscreenCanvas) {
        this.reusableOffscreenCanvas = new OffscreenCanvas(width, height);
      } else {
        this.reusableOffscreenCanvas.width = width;
        this.reusableOffscreenCanvas.height = height;
      }
      return this.reusableOffscreenCanvas;
    } catch {
      return null;
    }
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

        const now = Date.now();
        if (now < this.userActivityUntil) {
          const wait = this.userActivityUntil - now + 16;
          this.schedulePrerenderLoop(wait);
          return;
        }

        const outward = buildOutwardOrder(cfg.numPages, cfg.currentPage);

        // Stage 2: L2 crisp WebP previews for ALL pages outward from currentPage
        let nextL2Page: number | null = null;
        for (const p of outward) {
          const key = makePageKey(cfg.tabId, cfg.revision, p);
          if (!this.l2Map.has(key) && !this.l3Keys.has(key)) {
            nextL2Page = p;
            break;
          }
        }

        if (nextL2Page !== null) {
          this.prerenderStage = 'l2-previews';
          this.emitProgress(cfg.tabId, false);
          const t0 = performance.now();
          await this.renderSingleL2Page(cfg, nextL2Page);
          const elapsedMs = performance.now() - t0;
          await yieldAdaptiveBetweenPages(elapsedMs);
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
        let nextL1Page: number | null = null;
        for (const p of outward) {
          if (Math.abs(p - cfg.currentPage) > L1_PRELOAD_PAGE_RADIUS) continue;
          const key = makePageKey(cfg.tabId, cfg.revision, p);
          const existing = this.l1Map.get(key);
          // Skip pages that already have a valid L1 bitmap near the active scale
          if (existing) {
            const desiredApprox = cfg.activeScale * dpr;
            const relDiff = Math.abs(existing.scale - desiredApprox) / Math.max(0.01, desiredApprox);
            if (relDiff <= 0.08) continue;
          }
          nextL1Page = p;
          break;
        }

        if (nextL1Page !== null) {
          this.prerenderStage = 'l1-preload';
          this.emitProgress(cfg.tabId, false);
          const t0 = performance.now();
          const continued = await this.renderSingleL1Page(cfg, nextL1Page, dpr, l1PreloadLimit);
          const elapsedMs = performance.now() - t0;
          if (!continued) {
            this.prerenderStage = 'idle';
            this.emitProgress(cfg.tabId, true);
            return;
          }
          await yieldAdaptiveBetweenPages(elapsedMs);
          continue;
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

  private async renderSingleL2Page(cfg: BackgroundPrerenderConfig, pageNumber: number): Promise<void> {
    const epochAtStart = this.invalidationEpoch;
    const key = makePageKey(cfg.tabId, cfg.revision, pageNumber);
    let page: pdfjsLib.PDFPageProxy | null = null;

    try {
      page = await cfg.pdfDoc.getPage(pageNumber);
      if (!this.isConfigStillMatching(cfg, epochAtStart)) return;

      const baseVp = page.getViewport({ scale: 1 });
      const maxDim = Math.max(1, baseVp.width, baseVp.height);
      const l2Scale = Math.min(L2_MAX_SCALE, L2_MAX_DIMENSION_PX / maxDim);
      const vp = page.getViewport({ scale: l2Scale });
      const targetW = Math.max(1, Math.round(vp.width));
      const targetH = Math.max(1, Math.round(vp.height));

      let blob: Blob | null = null;
      const offscreen = this.getReusableOffscreenCanvas(targetW, targetH);
      const offCtx = offscreen ? offscreen.getContext('2d', { alpha: false }) : null;

      if (offscreen && offCtx) {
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
        const canvas = this.getReusableCanvas();
        if (!canvas) return;
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) return;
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
  ): Promise<boolean> {
    const canvas = this.getReusableCanvas();
    if (!canvas) return false;
    const epochAtStart = this.invalidationEpoch;
    const key = makePageKey(cfg.tabId, cfg.revision, pageNumber);
    let page: pdfjsLib.PDFPageProxy | null = null;

    try {
      page = await cfg.pdfDoc.getPage(pageNumber);
      if (!this.isConfigStillMatching(cfg, epochAtStart)) return true;

      const baseVp = page.getViewport({ scale: 1 });
      const maxDim = Math.max(1, baseVp.width, baseVp.height);
      const rawRenderScale = cfg.activeScale * dpr;
      let safeRenderScale =
        maxDim * rawRenderScale > MAX_CANVAS_DIM_PX ? MAX_CANVAS_DIM_PX / maxDim : rawRenderScale;
      if (this.pureScanByKey.get(key)) {
        safeRenderScale = Math.min(safeRenderScale, PURE_SCAN_MAX_SCALE);
      }

      const existing = this.l1Map.get(key);
      if (existing) {
        const relDiff = Math.abs(existing.scale - safeRenderScale) / Math.max(0.01, safeRenderScale);
        if (relDiff <= 0.04) return true;
      }

      const vp = page.getViewport({ scale: safeRenderScale });
      const targetW = Math.max(1, Math.round(vp.width));
      const targetH = Math.max(1, Math.round(vp.height));
      const estimatedBytes = targetW * targetH * 4;
      const existingBytes = existing ? existing.byteSize : 0;

      // Stop Stage 3 once adding the next bitmap would push L1 GPU usage past 85% of effectiveL1CapBytes
      if (this.l1BytesTotal - existingBytes + estimatedBytes > l1PreloadLimit) {
        return false;
      }

      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) return false;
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

      if (!this.isConfigStillMatching(cfg, epochAtStart)) return true;

      await this.putL1FromCanvas(cfg.tabId, cfg.revision, pageNumber, canvas, safeRenderScale);
      return true;
    } catch {
      return true;
    } finally {
      this.activeRenderTask = null;
      this.activeRenderTabId = null;
      this.activeRenderPage = null;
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
    const cur = this.prerenderConfig;
    if (!cur || cur.paused) return false;
    if (cur.tabId !== cfg.tabId || cur.revision !== cfg.revision || cur.pdfDoc !== cfg.pdfDoc) {
      return false;
    }
    if (Date.now() < this.userActivityUntil) return false;
    return true;
  }

  // ---------------------------------------------------------------------------
  // Telemetry & Subscriptions (consumed by Phase 1C pill UI)
  // ---------------------------------------------------------------------------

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
    const isRunning = Boolean(
      isActiveTab && this.prerenderStage !== 'idle' && !this.prerenderConfig?.paused
    );

    return {
      tabId,
      totalPages,
      l2ReadyPages: l2OrL3Pages.size,
      l1ReadyPages,
      l3SpilledPages,
      ramUsedBytes: this.getRamUsedBytes(),
      ramBudgetBytes: this.budgetBytes,
      stage: isActiveTab ? this.prerenderStage : 'idle',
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
