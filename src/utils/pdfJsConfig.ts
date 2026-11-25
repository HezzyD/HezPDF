import * as pdfjsLib from 'pdfjs-dist';

export const PDFJS_WASM_URL = '/pdfjs/wasm/';
export const PDFJS_CMAP_URL = '/pdfjs/cmaps/';
export const PDFJS_STANDARD_FONT_URL = '/pdfjs/standard_fonts/';

export type PdfJsPasswordPromptFn = (isRetry: boolean) => Promise<string | null>;

export type PdfJsPasswordCallback =
  | PdfJsPasswordPromptFn
  | ((updatePassword: (password: string) => void, reason: number) => void);

const cancelledLoadingTasks = new WeakSet<object>();

export function resolvePdfJsAssetUrl(assetPath: string): string {
  if (typeof window !== 'undefined' && window.location?.origin && /^https?:/i.test(window.location.origin)) {
    return `${window.location.origin}${assetPath}`;
  }
  return assetPath;
}

export async function ensurePdfJsWorkerConfigured(): Promise<void> {
  if (pdfjsLib.GlobalWorkerOptions.workerSrc) return;
  try {
    const workerMod = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
    if (typeof workerMod?.default === 'string' && workerMod.default.length > 0) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = workerMod.default;
    }
  } catch {
    // Non-Vite environments (e.g. Node tsx) may omit ?url imports
  }
}

export function wasPdfJsPasswordCancelled(task: object | null | undefined): boolean {
  return Boolean(task && cancelledLoadingTasks.has(task));
}

/**
 * Shared factory for all PDF.js getDocument() calls across HezPDF Studio.
 * Guarantees local WASM decoders (JBIG2, OpenJPEG/JPX, QCMS2), CMaps,
 * standard fonts, and XFA support are always configured.
 */
export function createPdfJsLoadingTask(
  data: Uint8Array,
  onPassword?: PdfJsPasswordCallback,
  loadOptions?: { skipSlice?: boolean }
): pdfjsLib.PDFDocumentLoadingTask {
  const options = {
    data: loadOptions?.skipSlice ? data : data.slice(),
    wasmUrl: resolvePdfJsAssetUrl(PDFJS_WASM_URL),
    cMapUrl: resolvePdfJsAssetUrl(PDFJS_CMAP_URL),
    cMapPacked: true,
    standardFontDataUrl: resolvePdfJsAssetUrl(PDFJS_STANDARD_FONT_URL),
    enableXfa: true,
    isEvalSupported: false,
  } as Parameters<typeof pdfjsLib.getDocument>[0];

  const loadingTask = pdfjsLib.getDocument(options);

  if (onPassword) {
    if (onPassword.length >= 2) {
      loadingTask.onPassword = onPassword as (
        updatePassword: (password: string) => void,
        reason: number
      ) => void;
    } else {
      const promptFn = onPassword as PdfJsPasswordPromptFn;
      loadingTask.onPassword = (updatePassword: (password: string) => void, reason: number) => {
        const isRetry = reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD;
        void promptFn(isRetry)
          .then((pwd) => {
            if (pwd === null) {
              cancelledLoadingTasks.add(loadingTask);
              void loadingTask.destroy();
            } else {
              updatePassword(pwd);
            }
          })
          .catch(() => {
            cancelledLoadingTasks.add(loadingTask);
            void loadingTask.destroy();
          });
      };
    }
  }

  return loadingTask;
}

/**
 * Samples a rendered opaque canvas (pre-filled with #FFFFFF) to determine whether
 * every sampled pixel is pure/near white (RGB >= 252).
 */
export function isCanvasCompletelyBlankWhite(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
): boolean {
  if (width <= 0 || height <= 0) return true;
  try {
    const imgData = ctx.getImageData(0, 0, width, height).data;
    const totalPixels = width * height;
    // Sample densely enough (~30k points) to catch thin scanned lines/text
    const step = Math.max(1, Math.floor(Math.sqrt(totalPixels / 30000)));
    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const idx = (y * width + x) * 4;
        if (imgData[idx] < 252 || imgData[idx + 1] < 252 || imgData[idx + 2] < 252) {
          return false;
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}
