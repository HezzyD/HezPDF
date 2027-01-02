import { getDesktopBridge } from './desktopBridge';
import { pageRenderCache } from './pageRenderCache';
import { isDesktopPdfiumActiveForDoc } from './pdfJsLazyLoader';

export interface PrintPdfiumClipRect {
  x: number;
  y: number;
  w: number;
  h: number;
  dstX?: number;
  dstY?: number;
  dstW?: number;
  dstH?: number;
}

export interface RenderPrintPageViaPdfiumParams {
  docKey: string;
  docRevision?: number;
  pageNumber: number;
  fullWidthPx: number;
  fullHeightPx: number;
  clip?: PrintPdfiumClipRect;
  targetCanvas?: HTMLCanvasElement;
  targetCtx?: CanvasRenderingContext2D;
  canvasW?: number;
  canvasH?: number;
  willReadFrequently?: boolean;
  tier?: 'fg' | 'l2';
  printing?: boolean;
  isCancelled?: () => boolean;
}

/**
 * Returns true when desktop native PDFium rendering (`desktop.renderPageRgba`)
 * is available and registered/active for `docKey`.
 */
export function canUseDesktopPdfiumForPrint(
  docKey?: string | null,
  docRevision?: number
): boolean {
  if (!docKey || !pageRenderCache.isPdfiumAvailable()) return false;
  if (!getDesktopBridge()?.renderPageRgba) return false;
  const fallbackRev = typeof docRevision === 'number' ? docRevision : 0;
  const activeRev = pageRenderCache.getPdfiumDocRevision(docKey, fallbackRev);
  return (
    isDesktopPdfiumActiveForDoc(docKey, docRevision) ||
    pageRenderCache.isPdfiumDocRegistered(docKey, activeRev)
  );
}

/**
 * Shared Print Studio / native-print helper that renders a full page or clip rect
 * to an HTMLCanvasElement via native `desktop.renderPageRgba` (PDFium renders
 * upright with `/Rotate` applied and uses top-left pixel clip coordinates).
 *
 * Returns the populated `HTMLCanvasElement` on success, or `null` when running in
 * browser mode, when PDFium is unavailable/unregistered, or if rendering fails
 * (so callers can fall back cleanly to `ensurePdfJsDoc`).
 */
export async function renderPrintPageViaPdfiumToCanvas(
  params: RenderPrintPageViaPdfiumParams
): Promise<HTMLCanvasElement | null> {
  const { docKey, docRevision, pageNumber } = params;
  if (!docKey || pageNumber < 1 || !pageRenderCache.isPdfiumAvailable()) {
    return null;
  }
  const desktop = getDesktopBridge();
  if (!desktop?.renderPageRgba) {
    return null;
  }

  let bmp: ImageBitmap | null = null;
  try {
    const fallbackRev = typeof docRevision === 'number' ? docRevision : 0;
    let activeRev = pageRenderCache.getPdfiumDocRevision(docKey, fallbackRev);
    const registered =
      pageRenderCache.isPdfiumDocRegistered(docKey, activeRev) ||
      (await pageRenderCache.waitForPdfiumDocRegistered(docKey, activeRev));
    if (!registered || params.isCancelled?.()) {
      return null;
    }
    activeRev = pageRenderCache.getPdfiumDocRevision(docKey, fallbackRev);

    const fullW = Math.max(1, Math.round(params.fullWidthPx));
    const fullH = Math.max(1, Math.round(params.fullHeightPx));
    const clip = params.clip;
    const clipX = clip ? Math.max(0, Math.min(fullW - 1, Math.floor(clip.x))) : undefined;
    const clipY = clip ? Math.max(0, Math.min(fullH - 1, Math.floor(clip.y))) : undefined;
    const clipW =
      clip && clipX !== undefined
        ? Math.max(1, Math.min(fullW - clipX, Math.round(clip.w)))
        : undefined;
    const clipH =
      clip && clipY !== undefined
        ? Math.max(1, Math.min(fullH - clipY, Math.round(clip.h)))
        : undefined;

    bmp = await pageRenderCache.renderPageToImageBitmapViaPdfium({
      docKey,
      revision: activeRev,
      pageIndex: Math.max(0, pageNumber - 1),
      widthPx: fullW,
      heightPx: fullH,
      ...(clipX !== undefined && clipY !== undefined && clipW !== undefined && clipH !== undefined
        ? { clipX, clipY, clipW, clipH }
        : {}),
      tier: params.tier ?? 'fg',
      printing: params.printing ?? true,
    });
    pageRenderCache.recordPdfiumRender();

    const outCanvas = params.targetCanvas ?? document.createElement('canvas');
    const targetW = Math.max(
      1,
      Math.round(params.canvasW ?? (clip ? clip.dstW ?? clipW ?? fullW : fullW))
    );
    const targetH = Math.max(
      1,
      Math.round(params.canvasH ?? (clip ? clip.dstH ?? clipH ?? fullH : fullH))
    );

    if (params.isCancelled?.()) {
      return outCanvas;
    }

    if (!params.targetCanvas) {
      outCanvas.width = targetW;
      outCanvas.height = targetH;
    }

    const ctx =
      params.targetCtx ??
      outCanvas.getContext('2d', {
        willReadFrequently: Boolean(params.willReadFrequently),
      });
    if (!ctx) {
      if (!params.targetCanvas) {
        outCanvas.width = 0;
        outCanvas.height = 0;
      }
      return null;
    }

    if (!params.targetCanvas) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, outCanvas.width, outCanvas.height);
    }

    // Rust returns a 1x1 solid-white sentinel for completely blank clipped regions
    const isWhiteSentinel = Boolean(
      bmp.width <= 1 &&
        bmp.height <= 1 &&
        ((clipW !== undefined && clipH !== undefined && (clipW > 2 || clipH > 2)) ||
          (clipW === undefined && (fullW > 2 || fullH > 2)))
    );

    if (!isWhiteSentinel) {
      const isFullPageBitmap = Boolean(
        clipX !== undefined &&
          clipY !== undefined &&
          clipW !== undefined &&
          clipH !== undefined &&
          bmp.width >= fullW - 2 &&
          bmp.height >= fullH - 2 &&
          (clipW < fullW - 2 || clipH < fullH - 2)
      );
      const srcX = isFullPageBitmap && clipX !== undefined ? clipX : 0;
      const srcY = isFullPageBitmap && clipY !== undefined ? clipY : 0;
      const srcW =
        isFullPageBitmap && clipW !== undefined
          ? Math.max(1, Math.min(clipW, bmp.width - srcX))
          : Math.max(1, bmp.width);
      const srcH =
        isFullPageBitmap && clipH !== undefined
          ? Math.max(1, Math.min(clipH, bmp.height - srcY))
          : Math.max(1, bmp.height);
      const dstX = clip?.dstX ?? 0;
      const dstY = clip?.dstY ?? 0;
      const dstW = clip?.dstW ?? targetW;
      const dstH = clip?.dstH ?? targetH;
      ctx.drawImage(bmp, srcX, srcY, srcW, srcH, dstX, dstY, dstW, dstH);
    }

    return outCanvas;
  } catch {
    return null;
  } finally {
    if (bmp) {
      try {
        bmp.close();
      } catch {
        // ignore
      }
    }
  }
}
