import { getDesktopBridge } from './desktopBridge';
import { fetchPageUniversalDataViaDesktop } from './pageDataHub';
import { pageRenderCache } from './pageRenderCache';

export interface DetectBlankPageParams {
  tabId: string;
  revision: number;
  pageNumber: number;
  pageDimensions?: { width: number; height: number } | null;
  fallbackDimensions?: { width: number; height: number } | null;
  isStale?: () => boolean;
}

const MAX_BLANK_PAGE_CACHE_ENTRIES = 4000;

interface BlankPageWorkOutcome {
  resolved: boolean;
  isBlank: boolean;
}

const blankPageResultCache = new Map<string, boolean>();
const blankPageInFlight = new Map<string, Promise<BlankPageWorkOutcome>>();

function makeBlankPageCacheKey(tabId: string, revision: number, pageNumber: number): string {
  return `${tabId}:${revision}:${pageNumber}`;
}

export function getCachedBlankPageResult(
  tabId: string,
  revision: number,
  pageNumber: number
): boolean | undefined {
  if (!tabId || pageNumber < 1) return undefined;
  return blankPageResultCache.get(makeBlankPageCacheKey(tabId, revision, pageNumber));
}

export function clearBlankPageCacheForTab(tabId: string): void {
  if (!tabId) return;
  const prefix = `${tabId}:`;
  for (const key of Array.from(blankPageResultCache.keys())) {
    if (key.startsWith(prefix)) {
      blankPageResultCache.delete(key);
    }
  }
  for (const key of Array.from(blankPageInFlight.keys())) {
    if (key.startsWith(prefix)) {
      blankPageInFlight.delete(key);
    }
  }
}

function writeBlankPageCache(key: string, isBlank: boolean): void {
  if (blankPageResultCache.has(key)) {
    blankPageResultCache.delete(key);
  } else if (blankPageResultCache.size >= MAX_BLANK_PAGE_CACHE_ENTRIES) {
    const oldestKey = blankPageResultCache.keys().next().value;
    if (oldestKey !== undefined) {
      blankPageResultCache.delete(oldestKey);
    }
  }
  blankPageResultCache.set(key, isBlank);
}

/**
 * Checks whether a PDF page appears visually blank using a tiny PDFium
 * `renderPageRgba` whiteness check combined with `extractPageText` spacer/marker checks.
 * Strictly desktop-PDFium-only (never wakes PDF.js).
 * Results are cached per `${tabId}:${revision}:${pageNumber}` with in-flight deduplication.
 */
export async function detectBlankPageViaPdfium({
  tabId,
  revision,
  pageNumber,
  pageDimensions,
  fallbackDimensions,
  isStale,
}: DetectBlankPageParams): Promise<boolean> {
  if (!tabId || pageNumber < 1) return false;
  if (isStale?.()) return false;

  const cacheKey = makeBlankPageCacheKey(tabId, revision, pageNumber);
  if (blankPageResultCache.has(cacheKey)) {
    return blankPageResultCache.get(cacheKey) === true;
  }

  const desktop = getDesktopBridge();
  const renderPageRgba = desktop?.renderPageRgba;
  if (!renderPageRgba || !pageRenderCache.isPdfiumAvailable()) {
    return false;
  }

  const existingInFlight = blankPageInFlight.get(cacheKey);
  if (existingInFlight) {
    const outcome = await existingInFlight;
    if (isStale?.()) return false;
    return outcome.isBlank;
  }

  let workPromise!: Promise<BlankPageWorkOutcome>;
  workPromise = (async () => {
    try {
      let activeRev = pageRenderCache.getPdfiumDocRevision(tabId, revision);
      const registered =
        pageRenderCache.isPdfiumDocRegistered(tabId, activeRev) ||
        (await pageRenderCache.waitForPdfiumDocRegistered(tabId, activeRev));
      if (!registered) return { resolved: false, isBlank: false };
      activeRev = pageRenderCache.getPdfiumDocRevision(tabId, revision);

      const dim = pageDimensions || fallbackDimensions || { width: 612, height: 792 };
      const maxPt = Math.max(1, dim.width, dim.height);
      const scale160 = 160 / maxPt;
      const widthPx = Math.max(8, Math.round(dim.width * scale160));
      const heightPx = Math.max(8, Math.round(dim.height * scale160));

      const [rawBuf, textData] = await Promise.all([
        renderPageRgba({
          docKey: tabId,
          revision: activeRev,
          pageIndex: pageNumber - 1,
          widthPx,
          heightPx,
          tier: 'prefetch-low',
        }),
        desktop.extractPageText
          ? fetchPageUniversalDataViaDesktop(tabId, revision, pageNumber)
          : Promise.resolve(null),
      ]);

      let buf: ArrayBuffer;
      let byteOffset = 0;
      let byteLength = 0;
      if (rawBuf instanceof ArrayBuffer) {
        buf = rawBuf;
        byteLength = rawBuf.byteLength;
      } else if (ArrayBuffer.isView(rawBuf)) {
        const viewBuf = rawBuf as ArrayBufferView;
        buf = viewBuf.buffer as ArrayBuffer;
        byteOffset = viewBuf.byteOffset;
        byteLength = viewBuf.byteLength;
      } else {
        return { resolved: false, isBlank: false };
      }
      if (byteLength < 8) return { resolved: false, isBlank: false };

      let nearWhiteRatio = 0;
      if (
        byteLength === 12 &&
        new DataView(buf, byteOffset, 12).getUint32(8, true) === 0x54494857
      ) {
        nearWhiteRatio = 1;
      } else {
        const header = new DataView(buf, byteOffset, 8);
        const w = header.getUint32(0, true);
        const h = header.getUint32(4, true);
        const totalPixels = w * h;
        if (w <= 0 || h <= 0 || byteLength < 8 + totalPixels * 4) {
          return { resolved: false, isBlank: false };
        }
        const pixels = new Uint8ClampedArray(buf, byteOffset + 8, totalPixels * 4);
        let nearWhiteCount = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          const a = pixels[i + 3];
          if (a < 10 || (pixels[i] >= 245 && pixels[i + 1] >= 245 && pixels[i + 2] >= 245)) {
            nearWhiteCount += 1;
          }
        }
        nearWhiteRatio = nearWhiteCount / totalPixels;
      }

      if (nearWhiteRatio < 0.985) {
        writeBlankPageCache(cacheKey, false);
        return { resolved: true, isBlank: false };
      }

      const combinedText = (textData?.textItems ?? [])
        .map((item) => item.str)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();

      const isExplicitIntentionallyBlank =
        /^(this\s+)?page\s+(is\s+)?intentionally\s+(left\s+)?blank\.?$/i.test(combinedText);
      const isBarePageNumber =
        /^\d{1,4}$/.test(combinedText) ||
        (combinedText.length > 0 &&
          combinedText.length <= 7 &&
          /^(?:m{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3}))$/i.test(
            combinedText
          ));

      const isBlankText =
        combinedText.length === 0 || isBarePageNumber || isExplicitIntentionallyBlank;
      const meetsPixelThreshold = isExplicitIntentionallyBlank
        ? nearWhiteRatio >= 0.985
        : nearWhiteRatio >= 0.998;

      const isBlank = isBlankText && meetsPixelThreshold;
      writeBlankPageCache(cacheKey, isBlank);
      return { resolved: true, isBlank };
    } catch {
      return { resolved: false, isBlank: false };
    } finally {
      if (blankPageInFlight.get(cacheKey) === workPromise) {
        blankPageInFlight.delete(cacheKey);
      }
    }
  })();

  blankPageInFlight.set(cacheKey, workPromise);
  const outcome = await workPromise;
  if (isStale?.()) return false;
  return outcome.isBlank;
}
