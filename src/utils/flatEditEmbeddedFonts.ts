import { getDesktopBridge } from './desktopBridge';
import { clearFlatFontMetricsCache } from './flatEditLayout';

export interface EmbeddedFlatFontLookupParams {
  docKey: string;
  docRevision: number;
  pageIndex: number;
  fontKey?: string | null;
  rawFontName: string;
  isBold: boolean;
  isItalic: boolean;
}

export interface EmbeddedFlatFontLoadParams extends EmbeddedFlatFontLookupParams {
  objectPath: number[];
  isEmbedded?: boolean;
}

interface EmbeddedFlatFontCacheEntry {
  cssFamily: string;
  face: FontFace;
  docKey: string;
  docRevision: number;
}

const MAX_LOADED_EMBEDDED_FONT_FACES = 48;
const MAX_NEGATIVE_CACHE_ENTRIES = 256;

const embeddedFontCache = new Map<string, EmbeddedFlatFontCacheEntry | null>();
const cacheKeyMeta = new Map<string, { docKey: string; docRevision: number }>();
const inFlightEmbeddedFontLoads = new Map<
  string,
  { promise: Promise<string | null>; token: symbol }
>();
const listeners = new Set<() => void>();

let embeddedFaceCounter = 0;
let embeddedFontVersion = 0;
let loadedFaceCount = 0;
let negativeCacheCount = 0;

function makeEmbeddedFontCacheKey(params: EmbeddedFlatFontLookupParams): string {
  const fontIdent = (params.fontKey && params.fontKey.trim()) || params.rawFontName || '';
  return `${params.docKey}|${params.docRevision}|${params.pageIndex}|${fontIdent}|${
    params.isBold ? 1 : 0
  }|${params.isItalic ? 1 : 0}`;
}

function notifyListeners(): void {
  embeddedFontVersion += 1;
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors
    }
  }
}

function deleteFontFaceSafe(face: FontFace): void {
  if (typeof document === 'undefined' || !document.fonts) return;
  try {
    document.fonts.delete(face);
  } catch {
    // Ignore FontFaceSet deletion failures
  }
}

function touchCacheEntry(key: string, value: EmbeddedFlatFontCacheEntry | null): void {
  embeddedFontCache.delete(key);
  embeddedFontCache.set(key, value);
}

function removeCacheEntry(key: string): boolean {
  if (!embeddedFontCache.has(key)) return false;
  const existing = embeddedFontCache.get(key) ?? null;
  embeddedFontCache.delete(key);
  cacheKeyMeta.delete(key);
  if (existing) {
    loadedFaceCount = Math.max(0, loadedFaceCount - 1);
    deleteFontFaceSafe(existing.face);
    return true;
  }
  negativeCacheCount = Math.max(0, negativeCacheCount - 1);
  return false;
}

function setCacheEntry(
  key: string,
  meta: { docKey: string; docRevision: number },
  value: EmbeddedFlatFontCacheEntry | null
): void {
  if (embeddedFontCache.has(key)) {
    removeCacheEntry(key);
  }

  if (value !== null) {
    while (loadedFaceCount >= MAX_LOADED_EMBEDDED_FONT_FACES) {
      let oldestLoadedKey: string | null = null;
      for (const [k, v] of embeddedFontCache.entries()) {
        if (v !== null) {
          oldestLoadedKey = k;
          break;
        }
      }
      if (!oldestLoadedKey) break;
      removeCacheEntry(oldestLoadedKey);
    }
    embeddedFontCache.set(key, value);
    cacheKeyMeta.set(key, meta);
    loadedFaceCount += 1;
  } else {
    while (negativeCacheCount >= MAX_NEGATIVE_CACHE_ENTRIES) {
      let oldestNullKey: string | null = null;
      for (const [k, v] of embeddedFontCache.entries()) {
        if (v === null) {
          oldestNullKey = k;
          break;
        }
      }
      if (!oldestNullKey) break;
      removeCacheEntry(oldestNullKey);
    }
    embeddedFontCache.set(key, null);
    cacheKeyMeta.set(key, meta);
    negativeCacheCount += 1;
  }
}

/**
 * Returns the current version counter incremented whenever embedded PDF FontFaces
 * are registered or evicted.
 */
export function getEmbeddedFlatFontsVersion(): number {
  return embeddedFontVersion;
}

/**
 * Subscribes a listener invoked whenever an embedded PDF FontFace finishes loading
 * or is evicted from `document.fonts`.
 */
export function subscribeEmbeddedFlatFonts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Synchronous LRU lookup for an already-loaded embedded PDF CSS font-family name.
 * Returns `null` if not yet loaded, unembedded, or previously rejected by Chromium OTS.
 */
export function getLoadedEmbeddedFlatFontFamily(
  params: EmbeddedFlatFontLookupParams
): string | null {
  if (!params.docKey) return null;
  const key = makeEmbeddedFontCacheKey(params);
  if (!embeddedFontCache.has(key)) return null;
  const entry = embeddedFontCache.get(key) ?? null;
  touchCacheEntry(key, entry);
  return entry ? entry.cssFamily : null;
}

/**
 * Extracts and registers a PDF's embedded SFNT font into `document.fonts` via the WebView2
 * FontFace API, deduplicating concurrent requests and caching failures as `null`.
 */
export async function ensureEmbeddedFlatFontLoaded(
  params: EmbeddedFlatFontLoadParams
): Promise<string | null> {
  if (!params.docKey || !params.objectPath || params.objectPath.length === 0) {
    return null;
  }
  if (params.isEmbedded === false) {
    return null;
  }
  if (typeof window === 'undefined' || typeof FontFace === 'undefined' || !document?.fonts) {
    return null;
  }

  const key = makeEmbeddedFontCacheKey(params);
  if (embeddedFontCache.has(key)) {
    const cached = embeddedFontCache.get(key) ?? null;
    touchCacheEntry(key, cached);
    return cached ? cached.cssFamily : null;
  }

  const inFlight = inFlightEmbeddedFontLoads.get(key);
  if (inFlight) {
    return inFlight.promise;
  }

  const desktop = getDesktopBridge();
  if (!desktop?.flatEditExtractEmbeddedFont) {
    setCacheEntry(key, { docKey: params.docKey, docRevision: params.docRevision }, null);
    return null;
  }

  const meta = { docKey: params.docKey, docRevision: params.docRevision };
  const extractFn = desktop.flatEditExtractEmbeddedFont;
  const objectPathCopy = [...params.objectPath];
  const loadToken = Symbol('embedded-font-load');

  const isStillCurrent = (): boolean =>
    inFlightEmbeddedFontLoads.get(key)?.token === loadToken;

  const loadPromise: Promise<string | null> = (async () => {
    try {
      const bytes = await extractFn(params.docKey, params.pageIndex, objectPathCopy);
      // Bail if evicted while IPC was in flight
      if (!isStillCurrent()) {
        return null;
      }
      if (!bytes || bytes.byteLength === 0) {
        setCacheEntry(key, meta, null);
        return null;
      }

      const cssFamily = `__hezpdf_emb_${++embeddedFaceCounter}`;
      const fontBuffer = new Uint8Array(bytes.byteLength);
      fontBuffer.set(bytes);

      // Match weight & style descriptors to the PDF font so Chromium/WebView2 never
      // synthesizes double faux-bold or double faux-italic on top of already-styled glyphs.
      const face = new FontFace(cssFamily, fontBuffer, {
        weight: params.isBold ? '700' : '400',
        style: params.isItalic ? 'italic' : 'normal',
      });

      await face.load();

      // Bail if evicted while FontFace.load() was in flight
      if (!isStillCurrent()) {
        return null;
      }

      document.fonts.add(face);
      setCacheEntry(key, meta, {
        cssFamily,
        face,
        docKey: params.docKey,
        docRevision: params.docRevision,
      });
      clearFlatFontMetricsCache();
      notifyListeners();
      return cssFamily;
    } catch {
      // Silently cache null when Chromium OTS rejects a malformed PDF font or IPC fails
      if (isStillCurrent()) {
        setCacheEntry(key, meta, null);
      }
      return null;
    } finally {
      if (isStillCurrent()) {
        inFlightEmbeddedFontLoads.delete(key);
      }
    }
  })();

  inFlightEmbeddedFontLoads.set(key, { promise: loadPromise, token: loadToken });
  return loadPromise;
}

/**
 * Evicts cached embedded PDF FontFaces for a closed document or stale revisions,
 * removing each evicted FontFace from `document.fonts` and clearing layout metric caches.
 */
export function evictEmbeddedFlatFontsForDoc(docKey: string, keepRevision?: number): void {
  if (!docKey) return;

  const keysToEvict: string[] = [];
  for (const [key, meta] of cacheKeyMeta.entries()) {
    if (meta.docKey !== docKey) continue;
    if (keepRevision !== undefined && meta.docRevision === keepRevision) continue;
    keysToEvict.push(key);
  }

  let removedAnyLoadedFace = false;
  for (const key of keysToEvict) {
    if (removeCacheEntry(key)) {
      removedAnyLoadedFace = true;
    }
  }

  // Cancel any in-flight loads belonging to evicted doc/revisions so they won't register late
  const prefix = `${docKey}|`;
  const keepPrefix = keepRevision !== undefined ? `${docKey}|${keepRevision}|` : null;
  for (const key of Array.from(inFlightEmbeddedFontLoads.keys())) {
    if (!key.startsWith(prefix)) continue;
    if (keepPrefix && key.startsWith(keepPrefix)) continue;
    inFlightEmbeddedFontLoads.delete(key);
  }

  if (removedAnyLoadedFace) {
    clearFlatFontMetricsCache();
    notifyListeners();
  }
}
