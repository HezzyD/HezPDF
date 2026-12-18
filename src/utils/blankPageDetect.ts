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

/**
 * Checks whether a PDF page appears visually blank using a tiny PDFium
 * `renderPageRgba` whiteness check combined with `extractPageText` spacer/marker checks.
 * Strictly desktop-PDFium-only (never wakes PDF.js).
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

  const desktop = getDesktopBridge();
  if (!desktop?.renderPageRgba || !pageRenderCache.isPdfiumAvailable()) {
    return false;
  }

  try {
    let activeRev = pageRenderCache.getPdfiumDocRevision(tabId, revision);
    const registered =
      pageRenderCache.isPdfiumDocRegistered(tabId, activeRev) ||
      (await pageRenderCache.waitForPdfiumDocRegistered(tabId, activeRev));
    if (!registered || isStale?.()) return false;
    activeRev = pageRenderCache.getPdfiumDocRevision(tabId, revision);

    const dim = pageDimensions || fallbackDimensions || { width: 612, height: 792 };
    const maxPt = Math.max(1, dim.width, dim.height);
    const scale160 = 160 / maxPt;
    const widthPx = Math.max(8, Math.round(dim.width * scale160));
    const heightPx = Math.max(8, Math.round(dim.height * scale160));

    const [rawBuf, textData] = await Promise.all([
      desktop.renderPageRgba({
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
    if (isStale?.()) return false;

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
      return false;
    }
    if (byteLength < 8) return false;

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
      if (w <= 0 || h <= 0 || byteLength < 8 + totalPixels * 4) return false;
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

    if (nearWhiteRatio < 0.985) return false;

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

    return isBlankText && meetsPixelThreshold;
  } catch {
    return false;
  }
}
