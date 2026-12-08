import type { PDFDocumentProxy } from 'pdfjs-dist';
import { getDesktopBridge } from './desktopBridge';
import { pageRenderCache } from './pageRenderCache';

export function isPdfDocDestroyed(doc: PDFDocumentProxy | null | undefined): boolean {
  if (!doc) return true;
  const internal = doc as unknown as {
    destroyed?: boolean;
    _transport?: { destroyed?: boolean } | null;
  };
  return Boolean(internal.destroyed || internal._transport?.destroyed);
}

export function isDesktopPdfiumActiveForDoc(
  tabId?: string | null,
  revision?: number
): boolean {
  const desktop = getDesktopBridge();
  if (!desktop) return false;
  if (pageRenderCache.isPdfiumAvailable()) return true;
  if (tabId && typeof revision === 'number') {
    return pageRenderCache.isPdfiumDocRegistered(tabId, revision);
  }
  return false;
}

export function hasActiveDocument(params: {
  pdfDoc?: PDFDocumentProxy | null;
  numPages: number;
  tabId?: string | null;
  revision?: number;
  isDesktopPdfiumActive?: boolean;
}): boolean {
  const { pdfDoc, numPages, tabId, revision, isDesktopPdfiumActive } = params;
  if (pdfDoc && !isPdfDocDestroyed(pdfDoc)) {
    return true;
  }
  const desktopActive =
    typeof isDesktopPdfiumActive === 'boolean'
      ? isDesktopPdfiumActive
      : isDesktopPdfiumActiveForDoc(tabId, revision);
  return Boolean(desktopActive && numPages > 0);
}

interface CachedTabRevDoc {
  tabId: string;
  revision: number;
  doc: PDFDocumentProxy;
  bytes: Uint8Array;
}

const cachedDocByTabId = new Map<string, CachedTabRevDoc>();
const inFlightByTabRevKey = new Map<string, Promise<PDFDocumentProxy | null>>();

function makeTabRevKey(tabId: string, revision: number): string {
  return `${tabId}::${revision}`;
}

async function readDiskPdfBytesViaDesktop(filePath: string): Promise<Uint8Array | null> {
  const trimmed = filePath.trim();
  if (!trimmed) return null;
  const desktop = getDesktopBridge();
  if (!desktop) return null;

  if (typeof desktop.readPdfFile === 'function') {
    try {
      const loaded = await desktop.readPdfFile(trimmed);
      if (loaded instanceof Uint8Array && loaded.byteLength > 0) {
        return loaded;
      }
      if (loaded instanceof ArrayBuffer && loaded.byteLength > 0) {
        return new Uint8Array(loaded);
      }
      if (ArrayBuffer.isView(loaded) && loaded.byteLength > 0) {
        return new Uint8Array(loaded.buffer, loaded.byteOffset, loaded.byteLength);
      }
      if (
        loaded &&
        typeof loaded === 'object' &&
        'bytes' in loaded &&
        (loaded as { bytes?: Uint8Array }).bytes &&
        (loaded as { bytes: Uint8Array }).bytes.byteLength > 0
      ) {
        return (loaded as { bytes: Uint8Array }).bytes;
      }
    } catch {
      // Fall back to readFileFromPath below
    }
  }

  if (typeof desktop.readFileFromPath === 'function') {
    try {
      const loaded = await desktop.readFileFromPath(trimmed);
      if (loaded?.bytes && loaded.bytes.byteLength > 0) {
        return loaded.bytes;
      }
    } catch {
      // Ignore disk read error
    }
  }

  return null;
}

export interface EnsurePdfJsDocForTabParams {
  tabId: string | null | undefined;
  docRevision: number;
  currentPdfDoc?: PDFDocumentProxy | null;
  getPdfBytes: () => Uint8Array | null | undefined;
  getFilePath?: () => string | null | undefined;
  onDocLoaded?: (doc: PDFDocumentProxy, bytes: Uint8Array, revision: number) => void;
  reason?: string;
}

/**
 * Deduplicated on-demand PDF.js document loader for a given (tabId, docRevision).
 * - Returns `currentPdfDoc` immediately if already loaded and not destroyed.
 * - Deduplicates concurrent calls for the same `(tabId, docRevision)`.
 * - Reads bytes from JS RAM (`getPdfBytes()`) or lazily from disk via desktop bridge (`getFilePath()`).
 * - Caches the resulting `PDFDocumentProxy` and cleanly destroys superseded instances when
 *   the tab closes or `docRevision` advances.
 */
export async function ensurePdfJsDocForTab(
  params: EnsurePdfJsDocForTabParams
): Promise<PDFDocumentProxy | null> {
  const { tabId, docRevision, currentPdfDoc, getPdfBytes, getFilePath, onDocLoaded, reason } = params;

  if (currentPdfDoc && !isPdfDocDestroyed(currentPdfDoc)) {
    const existingBytes = getPdfBytes();
    if (tabId && existingBytes && existingBytes.byteLength > 0) {
      cachedDocByTabId.set(tabId, {
        tabId,
        revision: docRevision,
        doc: currentPdfDoc,
        bytes: existingBytes,
      });
    }
    return currentPdfDoc;
  }

  if (!tabId) {
    return null;
  }

  const cachedForTab = cachedDocByTabId.get(tabId);
  if (cachedForTab) {
    if (cachedForTab.revision === docRevision && !isPdfDocDestroyed(cachedForTab.doc)) {
      onDocLoaded?.(cachedForTab.doc, cachedForTab.bytes, docRevision);
      return cachedForTab.doc;
    }
    if (cachedForTab.revision !== docRevision) {
      releaseLazyPdfJsDocForTab(tabId, { nextRevision: docRevision });
    }
  }

  const ramBytesNow = getPdfBytes();
  if (ramBytesNow && ramBytesNow.byteLength > 0) {
    const cacheHit = pageRenderCache.getCachedTabPdfDoc(tabId, ramBytesNow);
    if (cacheHit && !isPdfDocDestroyed(cacheHit)) {
      cachedDocByTabId.set(tabId, {
        tabId,
        revision: docRevision,
        doc: cacheHit,
        bytes: ramBytesNow,
      });
      onDocLoaded?.(cacheHit, ramBytesNow, docRevision);
      return cacheHit;
    }
  }

  const tabRevKey = makeTabRevKey(tabId, docRevision);
  const existingInFlight = inFlightByTabRevKey.get(tabRevKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const effectiveReason = reason?.trim() || 'on-demand';
  let genericCallerSnippet = '';
  if (!reason || effectiveReason === 'on-demand') {
    const rawStack = new Error().stack;
    if (rawStack) {
      const frames = rawStack
        .split('\n')
        .slice(1)
        .map((line) => line.trim())
        .filter(
          (line) =>
            line.length > 0 &&
            !line.includes('pdfJsLazyLoader') &&
            !line.includes('ensurePdfJsDoc') &&
            !line.includes('activePdfJsDocLoaderProxy')
        )
        .slice(0, 2);
      if (frames.length > 0) {
        genericCallerSnippet = `\n  ${frames.join('\n  ')}`;
      }
    }
  }

  let loadPromise: Promise<PDFDocumentProxy | null> | null = null;
  loadPromise = (async (): Promise<PDFDocumentProxy | null> => {
    try {
      let targetBytes = getPdfBytes() ?? null;
      if (!targetBytes || targetBytes.byteLength === 0) {
        const filePath = getFilePath?.();
        if (filePath) {
          targetBytes = await readDiskPdfBytesViaDesktop(filePath);
        }
      }
      if (!targetBytes || targetBytes.byteLength === 0) {
        return null;
      }

      if (getDesktopBridge()) {
        if (genericCallerSnippet) {
          console.info(
            `[Stage9B-2] Lazy-loaded PDF.js on demand for: ${effectiveReason}${genericCallerSnippet}`
          );
        } else {
          console.info('[Stage9B-2] Lazy-loaded PDF.js on demand for:', effectiveReason);
        }
      }

      const loadStart = performance.now();
      const doc = await pageRenderCache.getOrLoadTabPdfDoc(tabId, targetBytes);
      pageRenderCache.recordPdfJsLoadComplete(tabId, performance.now() - loadStart);

      if (isPdfDocDestroyed(doc)) {
        return null;
      }

      const prevCached = cachedDocByTabId.get(tabId);
      if (prevCached && prevCached.doc !== doc && prevCached.revision !== docRevision) {
        try {
          void (prevCached.doc as unknown as { destroy?: () => Promise<void> }).destroy?.();
        } catch {
          // ignore
        }
      }

      cachedDocByTabId.set(tabId, {
        tabId,
        revision: docRevision,
        doc,
        bytes: targetBytes,
      });

      onDocLoaded?.(doc, targetBytes, docRevision);
      return doc;
    } catch (err) {
      console.warn(`[pdfJsLazyLoader] Failed on-demand PDF.js load for (${tabId}, r${docRevision}):`, err);
      return null;
    } finally {
      if (inFlightByTabRevKey.get(tabRevKey) === loadPromise) {
        inFlightByTabRevKey.delete(tabRevKey);
      }
    }
  })();

  inFlightByTabRevKey.set(tabRevKey, loadPromise);
  return loadPromise;
}

/**
 * Cleanly releases and destroys any cached lazy PDF.js document when a tab closes
 * or when its `docRevision` advances.
 */
export function releaseLazyPdfJsDocForTab(
  tabId: string,
  options?: { destroyInCache?: boolean; nextRevision?: number }
): void {
  const cached = cachedDocByTabId.get(tabId);
  if (cached) {
    const shouldRelease =
      options?.destroyInCache ||
      options?.nextRevision === undefined ||
      cached.revision !== options.nextRevision;
    if (shouldRelease) {
      cachedDocByTabId.delete(tabId);
      if (options?.destroyInCache) {
        pageRenderCache.destroyTabPdfDoc(tabId);
      } else {
        const currentCacheDoc = pageRenderCache.getCachedTabPdfDoc(tabId, cached.bytes);
        if (!currentCacheDoc || currentCacheDoc !== cached.doc) {
          try {
            void (cached.doc as unknown as { destroy?: () => Promise<void> }).destroy?.();
          } catch {
            // ignore
          }
        }
      }
    }
  } else if (options?.destroyInCache) {
    pageRenderCache.destroyTabPdfDoc(tabId);
  }

  if (options?.destroyInCache) {
    for (const key of inFlightByTabRevKey.keys()) {
      if (key.startsWith(`${tabId}::`)) {
        inFlightByTabRevKey.delete(key);
      }
    }
  }
}

let activeTabPdfJsDocLoader:
  | ((targetTabId?: string | null, reason?: string) => Promise<PDFDocumentProxy | null>)
  | null = null;

export function registerActivePdfJsDocLoader(
  loader: ((targetTabId?: string | null, reason?: string) => Promise<PDFDocumentProxy | null>) | null
): void {
  activeTabPdfJsDocLoader = loader;
}

export async function ensurePdfJsDoc(
  targetTabId?: string | null,
  reason?: string
): Promise<PDFDocumentProxy | null> {
  if (!activeTabPdfJsDocLoader) {
    return null;
  }
  return activeTabPdfJsDocLoader(targetTabId, reason);
}
