import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  decodePDFRawStream,
} from 'pdf-lib';
import type { MeasureSettings, PdfAnnotation } from '../types/pdf';
import { getDesktopBridge, type CompressPdfNativeResult } from './desktopBridge';
import { flattenAnnotationsToPdf } from './pdfOperations';
import { sanitizeAndNormalizePdf } from './pdfSanitizer';
import type {
  CompressionWorkerRequest,
  CompressionWorkerResponse,
} from './pdfCompressionWorker';
import {
  applyPdfPredictorDecode,
  buildCompressedSmaskStream,
  collectImageUsageAndMasks,
  computePdfSizeBreakdown,
  decodePdfStringObj,
  deduplicateIccProfiles,
  flattenNativeFormsAndAnnotations,
  getFileSpecEmbeddedSize,
  getFileSpecName,
  getFilterList,
  hasCustomDecodeArray,
  inspectDocAttachmentsAndHez,
  inspectPairedSmask,
  isHezManagedAttachmentName,
  isSupportedImageFilterList,
  pruneUnreferencedObjects,
  resolvePdfObj,
  resolveSimpleColorSpaceComponents,
  stripEmbeddedAttachments,
  stripHezProjectMetadata,
  stripRgbAndGrayIccColorSpaces,
  stripStructuralBloat,
  type PdfCompressionLevel,
  type PdfSizeBreakdown,
} from './pdfCompressionCore';

export { deduplicateIccProfiles, pruneUnreferencedObjects };
export type { PdfCompressionLevel, PdfSizeBreakdown };

export interface PdfAttachmentInspection {
  count: number;
  totalBytes: number;
}

export interface PdfCompressionProgress {
  current: number;
  total: number;
  stage: string;
}

export interface CompressPdfParams {
  pdfBytes: Uint8Array;
  docKey?: string | null;
  resolveFallbackBytes?: () => Promise<Uint8Array | null>;
  level: PdfCompressionLevel;
  annotations?: PdfAnnotation[];
  defaultMeasureSettings?: MeasureSettings;
  grayscale?: boolean;
  removeAttachments?: boolean;
  onProgress?: (progress: PdfCompressionProgress) => void;
  signal?: AbortSignal;
}

export interface CompressPdfResult {
  compressedBytes: Uint8Array;
  originalSize: number;
  compressedSize: number;
  maxInputPpi: number;
  targetPpi: number | null;
  jpegQuality: number | null;
  grayscaleApplied: boolean;
  imagesEvaluated: number;
  imagesCompressed: number;
  hezProjectBytesRemoved: number;
  metadataRemoved: string[];
  attachmentsCountBefore: number;
  attachmentsBytesBefore: number;
  attachmentsRemovedCount: number;
  attachmentsRemovedBytes: number;
  sizeBreakdown: PdfSizeBreakdown;
}

export interface CompressStandaloneImageParams {
  bytes: Uint8Array;
  fileName: string;
  level: PdfCompressionLevel;
  grayscale?: boolean;
  signal?: AbortSignal;
}

export interface CompressStandaloneImageResult {
  compressedBytes: Uint8Array;
  outputFileName: string;
  originalSize: number;
  compressedSize: number;
  wasCompressed: boolean;
  originalWidth: number;
  originalHeight: number;
  outputWidth: number;
  outputHeight: number;
}

export type PdfCompressionResult = CompressPdfResult;

export class PdfCompressionCancelledError extends Error {
  constructor(message = 'PDF compression cancelled.') {
    super(message);
    this.name = 'AbortError';
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new PdfCompressionCancelledError();
  }
}

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function toSafeNonNegNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function normalizeNativeSizeBreakdown(
  raw: unknown,
  compressedSize: number
): PdfSizeBreakdown {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const vectorAndContentBytes = toSafeNonNegNumber(
    b.vectorAndContentBytes ??
      b.vector_and_content_bytes ??
      b.contentStreams ??
      b.content_streams ??
      b.contentBytes ??
      b.content_bytes,
    0
  );
  const imageBytesTotal = toSafeNonNegNumber(
    b.imageBytesTotal ??
      b.image_bytes_total ??
      b.images ??
      b.imageBytes ??
      b.image_bytes,
    0
  );
  const skippedImageCount = toSafeNonNegNumber(
    b.skippedImageCount ?? b.skipped_image_count,
    0
  );
  const skippedImageBytes = toSafeNonNegNumber(
    b.skippedImageBytes ?? b.skipped_image_bytes,
    0
  );
  const fontBytes = toSafeNonNegNumber(b.fontBytes ?? b.font_bytes ?? b.fonts, 0);
  const attachmentsBytes = toSafeNonNegNumber(
    b.attachments ?? b.attachmentBytes ?? b.attachment_bytes,
    0
  );
  const metadataBytes = toSafeNonNegNumber(
    b.metadata ?? b.metadataBytes ?? b.metadata_bytes,
    0
  );

  const rawTargetOther = b.otherBytes ?? b.other_bytes;
  const rawRustOther = b.other;
  const accounted = vectorAndContentBytes + imageBytesTotal + fontBytes;
  const remainderBytes = Math.max(0, compressedSize - accounted);
  let otherBytes: number;
  if (
    typeof rawTargetOther === 'number' &&
    Number.isFinite(rawTargetOther) &&
    rawTargetOther >= 0
  ) {
    otherBytes = rawTargetOther;
  } else if (
    (typeof rawRustOther === 'number' && Number.isFinite(rawRustOther) && rawRustOther >= 0) ||
    attachmentsBytes > 0 ||
    metadataBytes > 0
  ) {
    const rustOtherSum =
      toSafeNonNegNumber(rawRustOther, 0) + attachmentsBytes + metadataBytes;
    otherBytes = Math.max(rustOtherSum, remainderBytes);
  } else {
    otherBytes = remainderBytes;
  }

  const skippedImageReasons: Record<string, { count: number; bytes: number }> = {};
  const rawReasons = b.skippedImageReasons ?? b.skipped_image_reasons;
  if (rawReasons && typeof rawReasons === 'object' && !Array.isArray(rawReasons)) {
    for (const [reason, stats] of Object.entries(rawReasons as Record<string, unknown>)) {
      if (!stats || typeof stats !== 'object') continue;
      const s = stats as Record<string, unknown>;
      skippedImageReasons[reason] = {
        count: toSafeNonNegNumber(s.count, 0),
        bytes: toSafeNonNegNumber(s.bytes, 0),
      };
    }
  }

  const otherTopCategories: Array<{ label: string; count: number; bytes: number }> = [];
  const rawCats = b.otherTopCategories ?? b.other_top_categories;
  if (Array.isArray(rawCats)) {
    for (const item of rawCats) {
      if (!item || typeof item !== 'object') continue;
      const c = item as Record<string, unknown>;
      if (typeof c.label !== 'string' || !c.label) continue;
      otherTopCategories.push({
        label: c.label,
        count: toSafeNonNegNumber(c.count, 0),
        bytes: toSafeNonNegNumber(c.bytes, 0),
      });
    }
  }

  return {
    vectorAndContentBytes,
    imageBytesTotal,
    skippedImageCount,
    skippedImageBytes,
    skippedImageReasons,
    fontBytes,
    otherBytes,
    otherTopCategories,
  };
}

function normalizeNativeCompressResult(
  nativeRes: CompressPdfNativeResult,
  opts: {
    level: PdfCompressionLevel;
    grayscale: boolean;
    fallbackOriginalSize: number;
  }
): CompressPdfResult {
  const compressedBytes =
    nativeRes.compressedBytes instanceof Uint8Array
      ? nativeRes.compressedBytes
      : new Uint8Array(nativeRes.compressedBytes);
  const compressedSize =
    toSafeNonNegNumber(nativeRes.compressedSize, compressedBytes.byteLength) ||
    compressedBytes.byteLength;
  const originalSize =
    toSafeNonNegNumber(nativeRes.originalSize, opts.fallbackOriginalSize) ||
    opts.fallbackOriginalSize;
  const rawMaxInputPpi = Number(nativeRes.maxInputPpi || 0);
  const maxInputPpi =
    Number.isFinite(rawMaxInputPpi) && rawMaxInputPpi > 0 ? Math.round(rawMaxInputPpi) : 0;
  const defaultTargetPpi = opts.level === 'basic' ? 175 : opts.level === 'strong' ? 125 : null;
  const defaultJpegQuality = opts.level === 'basic' ? 0.82 : opts.level === 'strong' ? 0.7 : null;

  return {
    compressedBytes,
    originalSize,
    compressedSize,
    maxInputPpi,
    targetPpi:
      typeof nativeRes.targetPpi === 'number' && Number.isFinite(nativeRes.targetPpi)
        ? nativeRes.targetPpi
        : defaultTargetPpi,
    jpegQuality:
      typeof nativeRes.jpegQuality === 'number' && Number.isFinite(nativeRes.jpegQuality)
        ? nativeRes.jpegQuality
        : defaultJpegQuality,
    grayscaleApplied:
      typeof nativeRes.grayscaleApplied === 'boolean'
        ? nativeRes.grayscaleApplied
        : opts.level === 'strong' && Boolean(opts.grayscale),
    imagesEvaluated: toSafeNonNegNumber(nativeRes.imagesEvaluated, 0),
    imagesCompressed: toSafeNonNegNumber(nativeRes.imagesCompressed, 0),
    hezProjectBytesRemoved: toSafeNonNegNumber(nativeRes.hezProjectBytesRemoved, 0),
    metadataRemoved: Array.isArray(nativeRes.metadataRemoved)
      ? nativeRes.metadataRemoved.filter((entry): entry is string => typeof entry === 'string')
      : [],
    attachmentsCountBefore: toSafeNonNegNumber(nativeRes.attachmentsCountBefore, 0),
    attachmentsBytesBefore: toSafeNonNegNumber(nativeRes.attachmentsBytesBefore, 0),
    attachmentsRemovedCount: toSafeNonNegNumber(nativeRes.attachmentsRemovedCount, 0),
    attachmentsRemovedBytes: toSafeNonNegNumber(nativeRes.attachmentsRemovedBytes, 0),
    sizeBreakdown: normalizeNativeSizeBreakdown(nativeRes.sizeBreakdown, compressedSize),
  };
}

/**
 * Inspects `/Names/EmbeddedFiles` (and `/AF`, deduplicated) for non-`.hez` embedded file attachments
 * so the Compress PDF modal knows whether to show the attachment removal option.
 */
export async function inspectPdfAttachments(
  pdfBytes: Uint8Array
): Promise<PdfAttachmentInspection> {
  try {
    const doc = await PDFDocument.load(pdfBytes, {
      ignoreEncryption: true,
      throwOnInvalidObject: false,
      updateMetadata: false,
    });

    const seenSpecRefs = new Set<string>();
    const seenSpecDicts = new Set<PDFDict>();
    let count = 0;
    let totalBytes = 0;

    const registerCandidate = (keyName: string, rawVal: unknown) => {
      const refKey = rawVal instanceof PDFRef ? rawVal.toString() : null;
      if (refKey && seenSpecRefs.has(refKey)) return;

      const spec = resolvePdfObj(doc, rawVal);
      if (!(spec instanceof PDFDict)) return;
      if (seenSpecDicts.has(spec)) return;

      const specName = getFileSpecName(doc, spec);
      if (isHezManagedAttachmentName(keyName) || isHezManagedAttachmentName(specName)) {
        return;
      }

      if (refKey) seenSpecRefs.add(refKey);
      seenSpecDicts.add(spec);
      count += 1;
      totalBytes += getFileSpecEmbeddedSize(doc, spec);
    };

    const walkNameTree = (nodeObj: unknown) => {
      const node = resolvePdfObj(doc, nodeObj);
      if (!(node instanceof PDFDict)) return;

      const namesArr = resolvePdfObj(doc, node.get(PDFName.of('Names')));
      if (namesArr instanceof PDFArray) {
        for (let i = 0; i + 1 < namesArr.size(); i += 2) {
          const keyStr = decodePdfStringObj(resolvePdfObj(doc, namesArr.get(i)));
          registerCandidate(keyStr, namesArr.get(i + 1));
        }
      }

      const kidsArr = resolvePdfObj(doc, node.get(PDFName.of('Kids')));
      if (kidsArr instanceof PDFArray) {
        for (let i = 0; i < kidsArr.size(); i++) {
          walkNameTree(kidsArr.get(i));
        }
      }
    };

    const namesDict = resolvePdfObj(doc, doc.catalog.get(PDFName.of('Names')));
    if (namesDict instanceof PDFDict) {
      const embeddedFiles = namesDict.get(PDFName.of('EmbeddedFiles'));
      if (embeddedFiles) {
        walkNameTree(embeddedFiles);
      }
    }

    const afArr = resolvePdfObj(doc, doc.catalog.get(PDFName.of('AF')));
    if (afArr instanceof PDFArray) {
      for (let i = 0; i < afArr.size(); i++) {
        registerCandidate('', afArr.get(i));
      }
    }

    return { count, totalBytes };
  } catch {
    return { count: 0, totalBytes: 0 };
  }
}

// =========================================================================
// MAIN-THREAD CANVAS DECODING & RESAMPLING FALLBACKS
// =========================================================================

async function decodeJpegBytesToCanvas(
  jpegBytes: Uint8Array,
  expectedWidth: number,
  expectedHeight: number
): Promise<HTMLCanvasElement | null> {
  const safeCopy = new Uint8Array(jpegBytes.byteLength);
  safeCopy.set(jpegBytes);
  const blob = new Blob([safeCopy], { type: 'image/jpeg' });

  if (typeof createImageBitmap === 'function') {
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(blob);
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width || expectedWidth;
      canvas.height = bitmap.height || expectedHeight;
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) {
        canvas.width = 0;
        canvas.height = 0;
        return null;
      }
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0);
      return canvas;
    } catch {
      return null;
    } finally {
      bitmap?.close();
    }
  }

  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to decode JPEG image stream'));
      el.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || expectedWidth;
    canvas.height = img.naturalHeight || expectedHeight;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) {
      canvas.width = 0;
      canvas.height = 0;
      return null;
    }
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0);
    return canvas;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function decodeImageStreamToCanvas(
  doc: PDFDocument,
  stream: PDFRawStream,
  width: number,
  height: number,
  components: 1 | 3,
  filters: string[]
): Promise<HTMLCanvasElement | null> {
  if (filters.length === 1 && (filters[0] === 'DCTDecode' || filters[0] === 'DCT')) {
    return decodeJpegBytesToCanvas(stream.getContents(), width, height);
  }

  if (
    filters.length === 2 &&
    (filters[0] === 'FlateDecode' || filters[0] === 'Fl') &&
    (filters[1] === 'DCTDecode' || filters[1] === 'DCT')
  ) {
    try {
      const fakeFlateDict = doc.context.obj({ Filter: PDFName.of('FlateDecode') });
      const tempStream = PDFRawStream.of(fakeFlateDict, stream.getContents());
      const jpegBytes = decodePDFRawStream(tempStream).decode();
      return decodeJpegBytesToCanvas(jpegBytes, width, height);
    } catch {
      return null;
    }
  }

  const allowedRawFilters = new Set([
    'FlateDecode',
    'LZWDecode',
    'RunLengthDecode',
    'ASCII85Decode',
    'ASCIIHexDecode',
  ]);
  if (filters.length > 0 && !filters.every((f) => allowedRawFilters.has(f))) {
    return null;
  }

  let rawPixels: Uint8Array;
  try {
    rawPixels = filters.length === 0 ? stream.getContents() : decodePDFRawStream(stream).decode();
  } catch {
    return null;
  }

  let predictor = 1;
  const decodeParms = resolvePdfObj(doc, stream.dict.get(PDFName.of('DecodeParms')));
  const firstParms =
    decodeParms instanceof PDFDict
      ? decodeParms
      : decodeParms instanceof PDFArray && decodeParms.size() > 0
      ? resolvePdfObj(doc, decodeParms.get(0))
      : null;
  if (firstParms instanceof PDFDict) {
    const predObj = resolvePdfObj(doc, firstParms.get(PDFName.of('Predictor')));
    if (predObj instanceof PDFNumber) {
      predictor = predObj.asNumber();
    }
  }

  const pixels = applyPdfPredictorDecode(rawPixels, width, height, components, predictor);
  if (!pixels || pixels.byteLength !== width * height * components) {
    return null;
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    return null;
  }

  const imgData = ctx.createImageData(width, height);
  const rgba = imgData.data;
  const pxCount = width * height;

  if (components === 3) {
    for (let i = 0, s = 0, d = 0; i < pxCount; i++, s += 3, d += 4) {
      rgba[d] = pixels[s];
      rgba[d + 1] = pixels[s + 1];
      rgba[d + 2] = pixels[s + 2];
      rgba[d + 3] = 255;
    }
  } else {
    for (let i = 0, d = 0; i < pxCount; i++, d += 4) {
      const g = pixels[i];
      rgba[d] = g;
      rgba[d + 1] = g;
      rgba[d + 2] = g;
      rgba[d + 3] = 255;
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

async function resampleAndEncodeJpeg(
  srcCanvas: HTMLCanvasElement,
  targetWidth: number,
  targetHeight: number,
  jpegQuality: number,
  grayscale: boolean
): Promise<Uint8Array | null> {
  const dstCanvas = document.createElement('canvas');
  dstCanvas.width = targetWidth;
  dstCanvas.height = targetHeight;

  try {
    const dstCtx = dstCanvas.getContext('2d', { alpha: false });
    if (!dstCtx) return null;

    dstCtx.fillStyle = '#FFFFFF';
    dstCtx.fillRect(0, 0, targetWidth, targetHeight);
    dstCtx.imageSmoothingEnabled = true;
    dstCtx.imageSmoothingQuality = 'high';
    dstCtx.drawImage(srcCanvas, 0, 0, targetWidth, targetHeight);

    if (grayscale) {
      const imgData = dstCtx.getImageData(0, 0, targetWidth, targetHeight);
      const data = imgData.data;
      for (let i = 0; i < data.length; i += 4) {
        const y = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
        data[i] = y;
        data[i + 1] = y;
        data[i + 2] = y;
      }
      dstCtx.putImageData(imgData, 0, 0);
    }

    const blob = await new Promise<Blob | null>((resolve) => {
      dstCanvas.toBlob((b) => resolve(b), 'image/jpeg', jpegQuality);
    });
    if (!blob) return null;
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    dstCanvas.width = 0;
    dstCanvas.height = 0;
  }
}

function resampleCanvasToGrayscaleBytes(
  srcCanvas: HTMLCanvasElement,
  targetWidth: number,
  targetHeight: number
): Uint8Array | null {
  const dstCanvas = document.createElement('canvas');
  dstCanvas.width = targetWidth;
  dstCanvas.height = targetHeight;
  try {
    const dstCtx = dstCanvas.getContext('2d', { alpha: false });
    if (!dstCtx) return null;

    dstCtx.fillStyle = '#FFFFFF';
    dstCtx.fillRect(0, 0, targetWidth, targetHeight);
    dstCtx.imageSmoothingEnabled = true;
    dstCtx.imageSmoothingQuality = 'high';
    dstCtx.drawImage(srcCanvas, 0, 0, targetWidth, targetHeight);

    const rgba = dstCtx.getImageData(0, 0, targetWidth, targetHeight).data;
    const out = new Uint8Array(targetWidth * targetHeight);
    for (let i = 0, s = 0; i < out.length; i++, s += 4) {
      out[i] = Math.round(0.299 * rgba[s] + 0.587 * rgba[s + 1] + 0.114 * rgba[s + 2]);
    }
    return out;
  } finally {
    dstCanvas.width = 0;
    dstCanvas.height = 0;
  }
}

// =========================================================================
// OFF-THREAD WEB WORKER DISPATCH (WITH INSTANT ABORT & FALLBACK)
// =========================================================================

let nextCompressionWorkerJobId = 1;

function canUseCompressionWorker(): boolean {
  return (
    typeof Worker === 'function' &&
    typeof OffscreenCanvas === 'function' &&
    typeof OffscreenCanvas.prototype?.convertToBlob === 'function' &&
    typeof createImageBitmap === 'function'
  );
}

type WorkerPdfRunOutcome =
  | { status: 'done'; result: CompressPdfResult }
  | { status: 'needs-sanitize'; message: string };

function runPdfCompressionInWorker(params: {
  workingBytes: Uint8Array;
  originalSize: number;
  level: PdfCompressionLevel;
  grayscale: boolean;
  removeAttachments: boolean;
  hadFlattenedAnnotations: boolean;
  onProgress?: (progress: PdfCompressionProgress) => void;
  signal?: AbortSignal;
}): Promise<WorkerPdfRunOutcome> {
  const {
    workingBytes,
    originalSize,
    level,
    grayscale,
    removeAttachments,
    hadFlattenedAnnotations,
    onProgress,
    signal,
  } = params;

  return new Promise<WorkerPdfRunOutcome>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new PdfCompressionCancelledError());
      return;
    }

    let worker: Worker;
    try {
      worker = new Worker(new URL('./pdfCompressionWorker.ts', import.meta.url), {
        type: 'module',
      });
    } catch (err) {
      reject(err);
      return;
    }

    const jobId = nextCompressionWorkerJobId++;
    let settled = false;

    const cleanup = () => {
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
      try {
        worker.terminate();
      } catch {
        // ignore
      }
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new PdfCompressionCancelledError());
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    worker.onmessage = (event: MessageEvent<CompressionWorkerResponse>) => {
      const msg = event.data;
      if (!msg || msg.id !== jobId) return;
      if (msg.type === 'progress') {
        onProgress?.(msg.progress);
        return;
      }
      if (settled) return;
      settled = true;
      cleanup();

      if (msg.type === 'pdf-done') {
        resolve({
          status: 'done',
          result: {
            ...msg.result,
            compressedBytes: new Uint8Array(msg.compressedBuffer),
          },
        });
      } else if (msg.type === 'pdf-needs-sanitize') {
        resolve({ status: 'needs-sanitize', message: msg.message });
      } else if (msg.type === 'error') {
        reject(new Error(msg.message));
      } else {
        reject(new Error('Unexpected worker response for PDF compression.'));
      }
    };

    worker.onerror = (event: ErrorEvent) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(event.message || 'PDF compression worker crashed.'));
    };

    const transferCopy = new Uint8Array(workingBytes.byteLength);
    transferCopy.set(workingBytes);

    const request: CompressionWorkerRequest = {
      id: jobId,
      kind: 'pdf',
      pdfBuffer: transferCopy.buffer,
      originalSize,
      level,
      grayscale,
      removeAttachments,
      hadFlattenedAnnotations,
    };
    worker.postMessage(request, [transferCopy.buffer]);
  });
}

function runStandaloneImageCompressionInWorker(params: {
  bytes: Uint8Array;
  fileName: string;
  level: PdfCompressionLevel;
  grayscale: boolean;
  signal?: AbortSignal;
}): Promise<CompressStandaloneImageResult> {
  const { bytes, fileName, level, grayscale, signal } = params;

  return new Promise<CompressStandaloneImageResult>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new PdfCompressionCancelledError());
      return;
    }

    let worker: Worker;
    try {
      worker = new Worker(new URL('./pdfCompressionWorker.ts', import.meta.url), {
        type: 'module',
      });
    } catch (err) {
      reject(err);
      return;
    }

    const jobId = nextCompressionWorkerJobId++;
    let settled = false;

    const cleanup = () => {
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
      try {
        worker.terminate();
      } catch {
        // ignore
      }
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new PdfCompressionCancelledError());
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    worker.onmessage = (event: MessageEvent<CompressionWorkerResponse>) => {
      const msg = event.data;
      if (!msg || msg.id !== jobId) return;
      if (settled) return;
      settled = true;
      cleanup();

      if (msg.type === 'image-done') {
        resolve({
          ...msg.result,
          compressedBytes: new Uint8Array(msg.compressedBuffer),
        });
      } else if (msg.type === 'error') {
        reject(new Error(msg.message));
      } else {
        reject(new Error('Unexpected worker response for image compression.'));
      }
    };

    worker.onerror = (event: ErrorEvent) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(event.message || 'Image compression worker crashed.'));
    };

    const transferCopy = new Uint8Array(bytes.byteLength);
    transferCopy.set(bytes);

    const request: CompressionWorkerRequest = {
      id: jobId,
      kind: 'image',
      imageBuffer: transferCopy.buffer,
      fileName,
      level,
      grayscale,
    };
    worker.postMessage(request, [transferCopy.buffer]);
  });
}

/**
 * Compresses a PDF document from its original working bytes according to the selected level:
 * - `'lossless'`: Flattens annotations & form fields, strips `.hez` project data, deduplicates ICC
 *   profiles, strips embedded page thumbnails & private app data, optionally removes embedded
 *   attachments, and saves with `useObjectStreams: true` (0% visual quality loss).
 * - `'basic'`: Everything in `'lossless'` + replaces RGB/Gray ICCBased profiles with DeviceRGB/DeviceGray,
 *   downsamples raster image XObjects (including paired 8-bit `/SMask` transparency) above 190 ppi to
 *   175 ppi and re-encodes as High-quality JPEG (`0.82`).
 * - `'strong'`: Everything in `'lossless'` + replaces RGB/Gray ICCBased profiles with DeviceRGB/DeviceGray,
 *   downsamples raster image XObjects (including paired 8-bit `/SMask` transparency) above 150 ppi to
 *   125 ppi and re-encodes as Medium JPEG (`0.70`), optional grayscale pass, plus strips bookmarks,
 *   document tags, and metadata.
 */
export async function compressPdfDocument(
  params: CompressPdfParams
): Promise<CompressPdfResult> {
  const {
    pdfBytes,
    level,
    annotations = [],
    defaultMeasureSettings,
    grayscale = false,
    removeAttachments = true,
    onProgress,
    signal,
  } = params;

  throwIfAborted(signal);
  const originalSize = pdfBytes.byteLength;

  onProgress?.({ current: 0, total: 100, stage: 'Preparing document...' });

  // 1. Keep flattenAnnotationsToPdf on the main thread ONLY when annotations.length > 0
  let workingBytes = pdfBytes;
  if (annotations.length > 0) {
    onProgress?.({ current: 8, total: 100, stage: 'Flattening annotations & markups...' });
    await yieldToMainThread();
    throwIfAborted(signal);

    workingBytes = await flattenAnnotationsToPdf(
      workingBytes,
      annotations,
      defaultMeasureSettings,
      undefined,
      undefined,
      { tagAsHezOverlay: false }
    );
  }

  let effectiveOriginalSize = originalSize;
  let fellBackFromDocNative = false;

  const desktop = getDesktopBridge();
  if (annotations.length === 0 && params.docKey && desktop?.compressPdfDocNative) {
    onProgress?.({ current: 25, total: 100, stage: 'Compressing PDF in native engine...' });
    try {
      const nativeRes = await desktop.compressPdfDocNative({
        docKey: params.docKey,
        level,
        grayscale,
        removeAttachments,
        originalSize: originalSize > 0 ? originalSize : undefined,
      });
      throwIfAborted(signal);
      if (nativeRes?.compressedBytes?.byteLength > 0) {
        onProgress?.({ current: 100, total: 100, stage: 'Complete' });
        return normalizeNativeCompressResult(nativeRes, {
          level,
          grayscale,
          fallbackOriginalSize: originalSize,
        });
      }
      fellBackFromDocNative = true;
    } catch (err) {
      if (
        err instanceof PdfCompressionCancelledError ||
        (err instanceof Error && err.name === 'AbortError')
      ) {
        throw err;
      }
      console.warn('[HezPDF] Native compressPdfDocNative fallback:', err);
      fellBackFromDocNative = true;
    }
  } else if (desktop?.compressPdfBytesNative) {
    onProgress?.({ current: 25, total: 100, stage: 'Compressing PDF in native engine...' });
    try {
      const nativeRes = await desktop.compressPdfBytesNative(workingBytes, {
        level,
        grayscale,
        removeAttachments,
        originalSize,
      });
      throwIfAborted(signal);
      if (nativeRes?.compressedBytes?.byteLength > 0) {
        onProgress?.({ current: 100, total: 100, stage: 'Complete' });
        return normalizeNativeCompressResult(nativeRes, {
          level,
          grayscale,
          fallbackOriginalSize: originalSize,
        });
      }
    } catch (err) {
      if (
        err instanceof PdfCompressionCancelledError ||
        (err instanceof Error && err.name === 'AbortError')
      ) {
        throw err;
      }
      console.warn('[HezPDF] Native compressPdfBytesNative fallback:', err);
    }
  }

  throwIfAborted(signal);

  if (fellBackFromDocNative && params.resolveFallbackBytes) {
    try {
      const syncedBytes = await params.resolveFallbackBytes();
      throwIfAborted(signal);
      if (syncedBytes && syncedBytes.byteLength > 0) {
        workingBytes = syncedBytes;
        effectiveOriginalSize = syncedBytes.byteLength;
      }
    } catch (err) {
      if (
        err instanceof PdfCompressionCancelledError ||
        (err instanceof Error && err.name === 'AbortError')
      ) {
        throw err;
      }
      console.warn('[HezPDF] Fallback byte sync failed:', err);
    }
  }

  // 2. Dispatch heavy PDF load -> ICC dedup/cleanup -> image/SMask downsample -> prune -> save off the main UI thread
  if (canUseCompressionWorker()) {
    try {
      const outcome = await runPdfCompressionInWorker({
        workingBytes,
        originalSize: effectiveOriginalSize,
        level,
        grayscale,
        removeAttachments,
        hadFlattenedAnnotations: annotations.length > 0,
        onProgress,
        signal,
      });

      if (outcome.status === 'done') {
        return outcome.result;
      }

      // Encrypted / malformed PDF requires main-thread sanitizer before re-dispatching to worker
      throwIfAborted(signal);
      const sanitized = await sanitizeAndNormalizePdf(workingBytes);
      throwIfAborted(signal);

      const retryOutcome = await runPdfCompressionInWorker({
        workingBytes: sanitized.cleanPdfBytes,
        originalSize: effectiveOriginalSize,
        level,
        grayscale,
        removeAttachments,
        hadFlattenedAnnotations: annotations.length > 0,
        onProgress,
        signal,
      });

      if (retryOutcome.status === 'done') {
        return retryOutcome.result;
      }
    } catch (err) {
      if (err instanceof PdfCompressionCancelledError || (err instanceof Error && err.name === 'AbortError')) {
        throw err;
      }
      // Fall through cleanly to main-thread fallback if worker cannot run in this environment
      console.warn('PDF compression worker fallback to main thread:', err);
    }
  }

  // Main-thread fallback when Worker or OffscreenCanvas is unavailable
  throwIfAborted(signal);
  onProgress?.({ current: 16, total: 100, stage: 'Loading PDF structure...' });
  await yieldToMainThread();

  let pdfDoc: PDFDocument;
  try {
    pdfDoc = await PDFDocument.load(workingBytes, {
      ignoreEncryption: false,
      throwOnInvalidObject: false,
      updateMetadata: false,
    });
    if (pdfDoc.isEncrypted || pdfDoc.getPageCount() === 0) {
      throw new Error('Encrypted or empty PDF');
    }
  } catch {
    const sanitized = await sanitizeAndNormalizePdf(workingBytes);
    throwIfAborted(signal);
    pdfDoc = await PDFDocument.load(sanitized.cleanPdfBytes, {
      ignoreEncryption: false,
      throwOnInvalidObject: false,
      updateMetadata: false,
    });
  }

  throwIfAborted(signal);
  onProgress?.({ current: 24, total: 100, stage: 'Flattening forms & stripping project data...' });
  await yieldToMainThread();

  // Audit embedded attachments & .hez payload before stripping
  const preAudit = inspectDocAttachmentsAndHez(pdfDoc);
  const metadataRemoved: string[] = [];

  const flattenedNativeForms = flattenNativeFormsAndAnnotations(pdfDoc, removeAttachments);
  if (annotations.length > 0 || flattenedNativeForms) {
    metadataRemoved.push('Editable annotations & forms');
  }
  const strippedHezMeta = stripHezProjectMetadata(pdfDoc);
  if (preAudit.hasHezData || strippedHezMeta) {
    metadataRemoved.push('HezPDF project data');
  }
  stripEmbeddedAttachments(pdfDoc, removeAttachments);
  const bloatRemoved = stripStructuralBloat(pdfDoc, level);
  for (const category of bloatRemoved) {
    metadataRemoved.push(category);
  }

  // Deduplicate identical ICC profiles on ALL compression levels (0% visual loss)
  const iccDedup = deduplicateIccProfiles(pdfDoc);
  // In 'basic' and 'strong', replace RGB (/N 3) and Gray (/N 1) ICCBased color spaces with DeviceRGB / DeviceGray (leaving CMYK untouched)
  const iccStrip =
    level === 'basic' || level === 'strong'
      ? stripRgbAndGrayIccColorSpaces(pdfDoc)
      : { replacedCount: 0, strippedProfileCount: 0 };

  if (iccStrip.strippedProfileCount > 0 || iccStrip.replacedCount > 0) {
    metadataRemoved.push('ICC color profiles');
  } else if (iccDedup.removedCount > 0) {
    metadataRemoved.push('Duplicate ICC profiles');
  }

  const attachmentsCountBefore = preAudit.userAttachmentsCount;
  const attachmentsBytesBefore = preAudit.userAttachmentsBytes;
  const attachmentsRemovedCount = removeAttachments ? attachmentsCountBefore : 0;
  const attachmentsRemovedBytes = removeAttachments ? attachmentsBytesBefore : 0;
  const hezProjectBytesRemoved = preAudit.hezProjectBytes;

  throwIfAborted(signal);

  const targetPpi: number | null = level === 'basic' ? 175 : level === 'strong' ? 125 : null;
  const jpegQuality: number | null = level === 'basic' ? 0.82 : level === 'strong' ? 0.7 : null;
  const grayscaleApplied = level === 'strong' && Boolean(grayscale);

  let maxInputPpi = 0;
  let imagesEvaluated = 0;
  let imagesCompressed = 0;

  // Raster image downsampling & re-encoding for 'basic' and 'strong'
  if (level === 'basic' || level === 'strong') {
    const ppiThreshold = level === 'basic' ? 190 : 150;
    const effectiveTargetPpi = targetPpi ?? 175;
    const effectiveJpegQuality = jpegQuality ?? 0.82;
    const applyGrayscale = grayscaleApplied;

    onProgress?.({ current: 30, total: 100, stage: 'Scanning embedded images...' });
    await yieldToMainThread();
    throwIfAborted(signal);

    const { usageByRef, imageRefs, maskRefs } = collectImageUsageAndMasks(pdfDoc);
    const candidates = Array.from(imageRefs.values());
    const totalCandidates = candidates.length;

    for (let idx = 0; idx < totalCandidates; idx++) {
      throwIfAborted(signal);

      const { ref, stream, fallbackPageWIn, fallbackPageHIn } = candidates[idx];
      const refKey = ref.toString();

      const progressPct = 30 + Math.round(((idx + 1) / Math.max(1, totalCandidates)) * 58);
      onProgress?.({
        current: progressPct,
        total: 100,
        stage: `Analyzing image ${idx + 1} of ${totalCandidates}...`,
      });

      // Skip standalone mask streams, explicit /Mask arrays/streams, SMaskInData, and 1-bit ImageMask
      if (maskRefs.has(refKey)) continue;
      if (stream.dict.has(PDFName.of('Mask'))) {
        continue;
      }
      const smaskInData = resolvePdfObj(pdfDoc, stream.dict.get(PDFName.of('SMaskInData')));
      if (smaskInData instanceof PDFNumber && smaskInData.asNumber() > 0) {
        continue;
      }
      const imageMask = resolvePdfObj(pdfDoc, stream.dict.get(PDFName.of('ImageMask')));
      if (imageMask === PDFBool.True || (imageMask instanceof PDFBool && imageMask.asBoolean())) {
        continue;
      }

      const smaskInfo = inspectPairedSmask(pdfDoc, stream);
      if (smaskInfo === 'ineligible') continue;

      const wObj = resolvePdfObj(pdfDoc, stream.dict.get(PDFName.of('Width')));
      const hObj = resolvePdfObj(pdfDoc, stream.dict.get(PDFName.of('Height')));
      if (!(wObj instanceof PDFNumber) || !(hObj instanceof PDFNumber)) continue;
      const width = Math.floor(wObj.asNumber());
      const height = Math.floor(hObj.asNumber());
      if (width < 32 || height < 32) continue;

      const bpcObj = resolvePdfObj(pdfDoc, stream.dict.get(PDFName.of('BitsPerComponent')));
      const bpc = bpcObj instanceof PDFNumber ? bpcObj.asNumber() : 8;
      if (bpc !== 8) continue;

      const origByteLength = stream.getContents().byteLength;
      const origCombinedBytes = origByteLength + (smaskInfo ? smaskInfo.origBytes : 0);
      if (origCombinedBytes < 2048) continue;

      const components = resolveSimpleColorSpaceComponents(pdfDoc, stream.dict);
      if (!components) continue;
      if (hasCustomDecodeArray(pdfDoc, stream.dict, components)) continue;

      const filters = getFilterList(pdfDoc, stream.dict);
      if (!isSupportedImageFilterList(filters)) continue;
      const isAlreadyJpeg =
        filters.length === 1 && (filters[0] === 'DCTDecode' || filters[0] === 'DCT');

      const usage = usageByRef.get(refKey);
      const drawnWIn = Math.max(0.05, usage ? usage.maxDrawnWidthIn : fallbackPageWIn);
      const drawnHIn = Math.max(0.05, usage ? usage.maxDrawnHeightIn : fallbackPageHIn);
      const ppiX = width / drawnWIn;
      const ppiY = height / drawnHIn;
      const effectivePpi = Math.min(ppiX, ppiY);
      if (Number.isFinite(effectivePpi) && effectivePpi > maxInputPpi) {
        maxInputPpi = Math.round(effectivePpi);
      }

      const needsDownsample = effectivePpi > ppiThreshold;
      const isLosslessPhoto = !isAlreadyJpeg && width >= 100 && height >= 100;
      const shouldReencodeForGrayscale = applyGrayscale && components === 3;
      const shouldReencodeStrongJpeg =
        level === 'strong' && isAlreadyJpeg && origCombinedBytes >= 65536;
      const smaskIsLargeLossless =
        Boolean(smaskInfo) &&
        smaskInfo!.origBytes >= 8192 &&
        !(
          smaskInfo!.filters.length === 1 &&
          (smaskInfo!.filters[0] === 'DCTDecode' || smaskInfo!.filters[0] === 'DCT')
        );

      imagesEvaluated += 1;

      if (
        !needsDownsample &&
        !isLosslessPhoto &&
        !shouldReencodeForGrayscale &&
        !shouldReencodeStrongJpeg &&
        !smaskIsLargeLossless
      ) {
        continue;
      }

      let targetW = width;
      let targetH = height;
      if (needsDownsample) {
        const scaleRatio = Math.min(1, effectiveTargetPpi / effectivePpi);
        targetW = Math.max(16, Math.min(width, Math.round(width * scaleRatio)));
        targetH = Math.max(16, Math.min(height, Math.round(height * scaleRatio)));
      }

      const srcCanvas = await decodeImageStreamToCanvas(
        pdfDoc,
        stream,
        width,
        height,
        components,
        filters
      );
      if (!srcCanvas) {
        await yieldToMainThread();
        continue;
      }

      let reencodedJpeg: Uint8Array | null = null;
      try {
        reencodedJpeg = await resampleAndEncodeJpeg(
          srcCanvas,
          targetW,
          targetH,
          effectiveJpegQuality,
          applyGrayscale
        );
      } finally {
        srcCanvas.width = 0;
        srcCanvas.height = 0;
      }

      throwIfAborted(signal);
      if (!reencodedJpeg) {
        await yieldToMainThread();
        continue;
      }

      if (smaskInfo) {
        const maskCanvas = await decodeImageStreamToCanvas(
          pdfDoc,
          smaskInfo.stream,
          smaskInfo.width,
          smaskInfo.height,
          1,
          smaskInfo.filters
        );
        if (!maskCanvas) {
          await yieldToMainThread();
          continue;
        }

        let resampledMaskGray: Uint8Array | null = null;
        try {
          resampledMaskGray = resampleCanvasToGrayscaleBytes(maskCanvas, targetW, targetH);
        } finally {
          maskCanvas.width = 0;
          maskCanvas.height = 0;
        }

        throwIfAborted(signal);
        if (!resampledMaskGray) {
          await yieldToMainThread();
          continue;
        }

        const builtMask = buildCompressedSmaskStream(
          pdfDoc,
          smaskInfo.stream,
          resampledMaskGray,
          targetW,
          targetH,
          effectiveJpegQuality,
          applyGrayscale
        );

        const newCombinedBytes = reencodedJpeg.byteLength + builtMask.byteLength;
        if (newCombinedBytes <= origCombinedBytes * 0.9) {
          const newMaskRef = pdfDoc.context.register(builtMask.stream);
          const newDict = pdfDoc.context.obj({
            Type: PDFName.of('XObject'),
            Subtype: PDFName.of('Image'),
            Width: PDFNumber.of(targetW),
            Height: PDFNumber.of(targetH),
            ColorSpace: PDFName.of('DeviceRGB'),
            BitsPerComponent: PDFNumber.of(8),
            Filter: PDFName.of('DCTDecode'),
            Length: PDFNumber.of(reencodedJpeg.byteLength),
            SMask: newMaskRef,
          });

          const interpolate = stream.dict.get(PDFName.of('Interpolate'));
          if (interpolate) {
            newDict.set(PDFName.of('Interpolate'), interpolate);
          }

          const replacementStream = PDFRawStream.of(newDict, reencodedJpeg);
          pdfDoc.context.assign(ref, replacementStream);
          imagesCompressed += 1;
        }
      } else if (reencodedJpeg.byteLength <= origByteLength * 0.9) {
        const newDict = pdfDoc.context.obj({
          Type: PDFName.of('XObject'),
          Subtype: PDFName.of('Image'),
          Width: PDFNumber.of(targetW),
          Height: PDFNumber.of(targetH),
          ColorSpace: PDFName.of('DeviceRGB'),
          BitsPerComponent: PDFNumber.of(8),
          Filter: PDFName.of('DCTDecode'),
          Length: PDFNumber.of(reencodedJpeg.byteLength),
        });

        const interpolate = stream.dict.get(PDFName.of('Interpolate'));
        if (interpolate) {
          newDict.set(PDFName.of('Interpolate'), interpolate);
        }

        const replacementStream = PDFRawStream.of(newDict, reencodedJpeg);
        pdfDoc.context.assign(ref, replacementStream);
        imagesCompressed += 1;
      }

      await yieldToMainThread();
    }
  }

  throwIfAborted(signal);
  onProgress?.({ current: 90, total: 100, stage: 'Reclaiming unused PDF objects...' });
  await yieldToMainThread();

  // Garbage-collect orphaned indirect objects before writing object streams
  pruneUnreferencedObjects(pdfDoc);

  throwIfAborted(signal);
  onProgress?.({ current: 95, total: 100, stage: 'Saving optimized PDF object streams...' });
  await yieldToMainThread();

  const compressedBytes = await pdfDoc.save({
    useObjectStreams: true,
    updateFieldAppearances: false,
  });

  const sizeBreakdown = computePdfSizeBreakdown(pdfDoc, compressedBytes.byteLength);

  throwIfAborted(signal);
  onProgress?.({ current: 100, total: 100, stage: 'Compression complete' });

  return {
    compressedBytes,
    originalSize: effectiveOriginalSize,
    compressedSize: compressedBytes.byteLength,
    maxInputPpi,
    targetPpi,
    jpegQuality,
    grayscaleApplied,
    imagesEvaluated,
    imagesCompressed,
    hezProjectBytesRemoved,
    metadataRemoved,
    attachmentsCountBefore,
    attachmentsBytesBefore,
    attachmentsRemovedCount,
    attachmentsRemovedBytes,
    sizeBreakdown,
  };
}

// =========================================================================
// STANDALONE PICTURE COMPRESSION (JPG / PNG / WEBP / BMP)
// =========================================================================

export function isCompressibleImageFileName(name: string): boolean {
  return /\.(jpe?g|png|webp|bmp)$/i.test((name || '').trim());
}

function guessImageMimeFromFileName(fileName: string): string {
  const lower = (fileName || '').trim().toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  return 'application/octet-stream';
}

function toJpegOutputFileName(fileName: string): string {
  const trimmed = (fileName || 'image.jpg').trim() || 'image.jpg';
  if (/\.(png|webp|bmp)$/i.test(trimmed)) {
    return trimmed.replace(/\.(png|webp|bmp)$/i, '.jpg');
  }
  return trimmed;
}

async function decodeStandaloneImageBytesToCanvas(
  bytes: Uint8Array,
  mimeType: string
): Promise<HTMLCanvasElement | null> {
  const safeCopy = new Uint8Array(bytes.byteLength);
  safeCopy.set(bytes);
  const blob = new Blob([safeCopy], { type: mimeType });

  if (typeof createImageBitmap === 'function') {
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(blob);
      if (bitmap.width <= 0 || bitmap.height <= 0) return null;
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) {
        canvas.width = 0;
        canvas.height = 0;
        return null;
      }
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0);
      return canvas;
    } catch {
      // Fall through to HTMLImageElement decoder
    } finally {
      bitmap?.close();
    }
  }

  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to decode standalone image'));
      el.src = url;
    });
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (width <= 0 || height <= 0) return null;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) {
      canvas.width = 0;
      canvas.height = 0;
      return null;
    }
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0);
    return canvas;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function compressStandaloneImage(
  params: CompressStandaloneImageParams
): Promise<CompressStandaloneImageResult> {
  const { bytes, fileName, level, grayscale = false, signal } = params;
  throwIfAborted(signal);

  const originalSize = bytes.byteLength;
  const unchanged = (w = 0, h = 0): CompressStandaloneImageResult => ({
    compressedBytes: bytes,
    outputFileName: fileName,
    originalSize,
    compressedSize: originalSize,
    wasCompressed: false,
    originalWidth: w,
    originalHeight: h,
    outputWidth: w,
    outputHeight: h,
  });

  if (level === 'lossless' || originalSize === 0) {
    return unchanged();
  }

  if (canUseCompressionWorker()) {
    try {
      return await runStandaloneImageCompressionInWorker({
        bytes,
        fileName,
        level,
        grayscale,
        signal,
      });
    } catch (err) {
      if (err instanceof PdfCompressionCancelledError || (err instanceof Error && err.name === 'AbortError')) {
        throw err;
      }
      console.warn('Standalone image compression worker fallback to main thread:', err);
    }
  }

  await yieldToMainThread();
  throwIfAborted(signal);

  const mimeType = guessImageMimeFromFileName(fileName);
  const srcCanvas = await decodeStandaloneImageBytesToCanvas(bytes, mimeType);
  if (!srcCanvas) {
    return unchanged();
  }

  const originalWidth = srcCanvas.width;
  const originalHeight = srcCanvas.height;
  const longestEdge = Math.max(originalWidth, originalHeight);

  const edgeThreshold = level === 'basic' ? 2000 : 1400;
  const maxTargetEdge = level === 'basic' ? 1920 : 1280;
  const jpegQuality = level === 'basic' ? 0.82 : 0.7;
  const applyGrayscale = level === 'strong' && Boolean(grayscale);

  let outputWidth = originalWidth;
  let outputHeight = originalHeight;
  if (longestEdge > edgeThreshold) {
    const scale = maxTargetEdge / longestEdge;
    outputWidth = Math.max(1, Math.round(originalWidth * scale));
    outputHeight = Math.max(1, Math.round(originalHeight * scale));
  }

  let encodedBytes: Uint8Array | null = null;
  try {
    throwIfAborted(signal);
    encodedBytes = await resampleAndEncodeJpeg(
      srcCanvas,
      outputWidth,
      outputHeight,
      jpegQuality,
      applyGrayscale
    );
  } finally {
    srcCanvas.width = 0;
    srcCanvas.height = 0;
  }

  throwIfAborted(signal);

  // 10% Safeguard: only keep compressed output if at least 10% smaller than original
  if (encodedBytes && encodedBytes.byteLength <= originalSize * 0.9) {
    return {
      compressedBytes: encodedBytes,
      outputFileName: toJpegOutputFileName(fileName),
      originalSize,
      compressedSize: encodedBytes.byteLength,
      wasCompressed: true,
      originalWidth,
      originalHeight,
      outputWidth,
      outputHeight,
    };
  }

  return unchanged(originalWidth, originalHeight);
}
