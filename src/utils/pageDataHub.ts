import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';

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
}

export interface PageDataHubProgress {
  indexedCount: number;
  totalPages: number;
  isIndexing: boolean;
}

export interface StartUniversalIndexPassOptions {
  tabId: string;
  revision: number;
  pdfBytes: Uint8Array;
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
/** Compact per-page image triage cache keyed by `${tabId}:${revision}:${pageNumber}` */
const hasImagesByPage = new Map<string, boolean>();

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

      textItems.push({
        str,
        strLower: str.toLowerCase(),
        x,
        y,
        width,
        height,
        fontSizePt: Number.isFinite(fontSizePt) ? fontSizePt : 10,
        angleDeg,
        fontName: typeof item.fontName === 'string' ? item.fontName : '',
        hasEOL: Boolean('hasEOL' in item && item.hasEOL),
        transform: rawTransform,
        rawWidth,
      });
    }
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

  const data: PageUniversalData = {
    pageNumber,
    width: pageW,
    height: pageH,
    rotation,
    nativeCharCount,
    hasNativeText: nativeCharCount >= NATIVE_TEXT_CHAR_THRESHOLD,
    textItems,
    textStyles,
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

  if (!tabId || !pdfBytes || pdfBytes.byteLength === 0 || numPages <= 0) {
    return () => {};
  }

  const docKey = makeDocKey(tabId, revision);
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
  for (const key of Array.from(hasImagesByPage.keys())) {
    if (key.startsWith(prefix)) hasImagesByPage.delete(key);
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
  for (const key of Array.from(hasImagesByPage.keys())) {
    if (key.startsWith(prefix) && !key.startsWith(keepPagePrefix)) hasImagesByPage.delete(key);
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
    for (const key of Array.from(hasImagesByPage.keys())) {
      if (key.startsWith(pagePrefix)) hasImagesByPage.delete(key);
    }
  }

  return freedBytes;
}

