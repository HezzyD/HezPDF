import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  decodePDFRawStream,
} from 'pdf-lib';
import type {
  CompressPdfResult,
  CompressStandaloneImageResult,
  PdfCompressionLevel,
  PdfCompressionProgress,
} from './pdfCompression';
import {
  applyPdfPredictorDecode,
  buildCompressedSmaskStream,
  collectImageUsageAndMasks,
  computePdfSizeBreakdown,
  deduplicateIccProfiles,
  flattenNativeFormsAndAnnotations,
  getFilterList,
  hasCustomDecodeArray,
  inspectDocAttachmentsAndHez,
  inspectPairedSmask,
  isSupportedImageFilterList,
  pruneUnreferencedObjects,
  resolvePdfObj,
  resolveSimpleColorSpaceComponents,
  stripEmbeddedAttachments,
  stripHezProjectMetadata,
  stripRgbAndGrayIccColorSpaces,
  stripStructuralBloat,
} from './pdfCompressionCore';

export type CompressionWorkerRequest =
  | {
      id: number;
      kind: 'pdf';
      pdfBuffer: ArrayBuffer;
      originalSize: number;
      level: PdfCompressionLevel;
      grayscale: boolean;
      removeAttachments: boolean;
      hadFlattenedAnnotations: boolean;
    }
  | {
      id: number;
      kind: 'image';
      imageBuffer: ArrayBuffer;
      fileName: string;
      level: PdfCompressionLevel;
      grayscale: boolean;
    };

export type CompressionWorkerResponse =
  | {
      id: number;
      type: 'progress';
      progress: PdfCompressionProgress;
    }
  | {
      id: number;
      type: 'pdf-done';
      result: Omit<CompressPdfResult, 'compressedBytes'>;
      compressedBuffer: ArrayBuffer;
    }
  | {
      id: number;
      type: 'image-done';
      result: Omit<CompressStandaloneImageResult, 'compressedBytes'>;
      compressedBuffer: ArrayBuffer;
    }
  | {
      id: number;
      type: 'pdf-needs-sanitize';
      message: string;
    }
  | {
      id: number;
      type: 'error';
      message: string;
    };

interface WorkerGlobalScopeLike {
  onmessage: ((event: MessageEvent<CompressionWorkerRequest>) => void) | null;
  postMessage: (message: CompressionWorkerResponse, transfer?: Transferable[]) => void;
}

const workerScope = self as unknown as WorkerGlobalScopeLike;

async function decodeImageBlobToOffscreenCanvas(
  bytes: Uint8Array,
  mimeType: string,
  expectedWidth?: number,
  expectedHeight?: number
): Promise<OffscreenCanvas | null> {
  const safeCopy = new Uint8Array(bytes.byteLength);
  safeCopy.set(bytes);
  const blob = new Blob([safeCopy], { type: mimeType });

  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(blob);
    const w = bitmap.width || expectedWidth || 0;
    const h = bitmap.height || expectedHeight || 0;
    if (w <= 0 || h <= 0) return null;
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return null;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bitmap, 0, 0);
    return canvas;
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

async function decodeImageStreamToOffscreenCanvas(
  doc: PDFDocument,
  stream: PDFRawStream,
  width: number,
  height: number,
  components: 1 | 3,
  filters: string[]
): Promise<OffscreenCanvas | null> {
  if (filters.length === 1 && (filters[0] === 'DCTDecode' || filters[0] === 'DCT')) {
    return decodeImageBlobToOffscreenCanvas(stream.getContents(), 'image/jpeg', width, height);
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
      return decodeImageBlobToOffscreenCanvas(jpegBytes, 'image/jpeg', width, height);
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

  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return null;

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

async function resampleAndEncodeJpegOffscreen(
  srcCanvas: OffscreenCanvas,
  targetWidth: number,
  targetHeight: number,
  jpegQuality: number,
  grayscale: boolean
): Promise<Uint8Array | null> {
  const dstCanvas = new OffscreenCanvas(targetWidth, targetHeight);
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

    const blob = await dstCanvas.convertToBlob({ type: 'image/jpeg', quality: jpegQuality });
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    dstCanvas.width = 0;
    dstCanvas.height = 0;
  }
}

function resampleCanvasToGrayscaleBytesOffscreen(
  srcCanvas: OffscreenCanvas,
  targetWidth: number,
  targetHeight: number
): Uint8Array | null {
  const dstCanvas = new OffscreenCanvas(targetWidth, targetHeight);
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

async function handlePdfCompressionInWorker(
  req: Extract<CompressionWorkerRequest, { kind: 'pdf' }>
): Promise<void> {
  const { id, pdfBuffer, originalSize, level, grayscale, removeAttachments, hadFlattenedAnnotations } = req;
  const emitProgress = (current: number, stage: string) => {
    workerScope.postMessage({ id, type: 'progress', progress: { current, total: 100, stage } });
  };

  emitProgress(16, 'Loading PDF structure...');
  const workingBytes = new Uint8Array(pdfBuffer);

  let pdfDoc: PDFDocument;
  try {
    pdfDoc = await PDFDocument.load(workingBytes, {
      ignoreEncryption: false,
      throwOnInvalidObject: false,
      updateMetadata: false,
    });
    if (pdfDoc.isEncrypted || pdfDoc.getPageCount() === 0) {
      workerScope.postMessage({ id, type: 'pdf-needs-sanitize', message: 'Encrypted or empty PDF' });
      return;
    }
  } catch (err) {
    workerScope.postMessage({
      id,
      type: 'pdf-needs-sanitize',
      message: err instanceof Error ? err.message : 'PDF load failed',
    });
    return;
  }

  emitProgress(24, 'Flattening forms & stripping project data...');

  const preAudit = inspectDocAttachmentsAndHez(pdfDoc);
  const metadataRemoved: string[] = [];

  const flattenedNativeForms = flattenNativeFormsAndAnnotations(pdfDoc, removeAttachments);
  if (hadFlattenedAnnotations || flattenedNativeForms) {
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

  const targetPpi: number | null = level === 'basic' ? 175 : level === 'strong' ? 125 : null;
  const jpegQuality: number | null = level === 'basic' ? 0.82 : level === 'strong' ? 0.7 : null;
  const grayscaleApplied = level === 'strong' && Boolean(grayscale);

  let maxInputPpi = 0;
  let imagesEvaluated = 0;
  let imagesCompressed = 0;

  if (level === 'basic' || level === 'strong') {
    const ppiThreshold = level === 'basic' ? 190 : 150;
    const effectiveTargetPpi = targetPpi ?? 175;
    const effectiveJpegQuality = jpegQuality ?? 0.82;
    const applyGrayscale = grayscaleApplied;

    emitProgress(30, 'Scanning embedded images...');
    const { usageByRef, imageRefs, maskRefs } = collectImageUsageAndMasks(pdfDoc);
    const candidates = Array.from(imageRefs.values());
    const totalCandidates = candidates.length;

    for (let idx = 0; idx < totalCandidates; idx++) {
      const { ref, stream, fallbackPageWIn, fallbackPageHIn } = candidates[idx];
      const refKey = ref.toString();

      const progressPct = 30 + Math.round(((idx + 1) / Math.max(1, totalCandidates)) * 58);
      emitProgress(progressPct, `Analyzing image ${idx + 1} of ${totalCandidates}...`);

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

      // Inspect optional paired /SMask: allow eligible 8-bit DeviceGray soft masks, skip ineligible ones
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

      const srcCanvas = await decodeImageStreamToOffscreenCanvas(
        pdfDoc,
        stream,
        width,
        height,
        components,
        filters
      );
      if (!srcCanvas) continue;

      let reencodedJpeg: Uint8Array | null = null;
      try {
        reencodedJpeg = await resampleAndEncodeJpegOffscreen(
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
      if (!reencodedJpeg) continue;

      if (smaskInfo) {
        const maskCanvas = await decodeImageStreamToOffscreenCanvas(
          pdfDoc,
          smaskInfo.stream,
          smaskInfo.width,
          smaskInfo.height,
          1,
          smaskInfo.filters
        );
        if (!maskCanvas) continue;

        let resampledMaskGray: Uint8Array | null = null;
        try {
          resampledMaskGray = resampleCanvasToGrayscaleBytesOffscreen(
            maskCanvas,
            targetW,
            targetH
          );
        } finally {
          maskCanvas.width = 0;
          maskCanvas.height = 0;
        }
        if (!resampledMaskGray) continue;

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
    }
  }

  emitProgress(90, 'Reclaiming unused PDF objects...');
  pruneUnreferencedObjects(pdfDoc);

  emitProgress(95, 'Saving optimized PDF object streams...');
  const compressedBytes = await pdfDoc.save({
    useObjectStreams: true,
    updateFieldAppearances: false,
  });

  const sizeBreakdown = computePdfSizeBreakdown(pdfDoc, compressedBytes.byteLength);
  emitProgress(100, 'Compression complete');

  const outCopy = new Uint8Array(compressedBytes.byteLength);
  outCopy.set(compressedBytes);

  workerScope.postMessage(
    {
      id,
      type: 'pdf-done',
      compressedBuffer: outCopy.buffer,
      result: {
        originalSize,
        compressedSize: outCopy.byteLength,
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
      },
    },
    [outCopy.buffer]
  );
}

async function handleImageCompressionInWorker(
  req: Extract<CompressionWorkerRequest, { kind: 'image' }>
): Promise<void> {
  const { id, imageBuffer, fileName, level, grayscale } = req;
  const bytes = new Uint8Array(imageBuffer);
  const originalSize = bytes.byteLength;

  const sendUnchanged = (w = 0, h = 0) => {
    workerScope.postMessage(
      {
        id,
        type: 'image-done',
        compressedBuffer: bytes.buffer,
        result: {
          outputFileName: fileName,
          originalSize,
          compressedSize: originalSize,
          wasCompressed: false,
          originalWidth: w,
          originalHeight: h,
          outputWidth: w,
          outputHeight: h,
        },
      },
      [bytes.buffer]
    );
  };

  if (level === 'lossless' || originalSize === 0) {
    sendUnchanged();
    return;
  }

  const mimeType = guessImageMimeFromFileName(fileName);
  const srcCanvas = await decodeImageBlobToOffscreenCanvas(bytes, mimeType);
  if (!srcCanvas) {
    sendUnchanged();
    return;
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
    encodedBytes = await resampleAndEncodeJpegOffscreen(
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

  if (encodedBytes && encodedBytes.byteLength <= originalSize * 0.9) {
    const outCopy = new Uint8Array(encodedBytes.byteLength);
    outCopy.set(encodedBytes);
    workerScope.postMessage(
      {
        id,
        type: 'image-done',
        compressedBuffer: outCopy.buffer,
        result: {
          outputFileName: toJpegOutputFileName(fileName),
          originalSize,
          compressedSize: outCopy.byteLength,
          wasCompressed: true,
          originalWidth,
          originalHeight,
          outputWidth,
          outputHeight,
        },
      },
      [outCopy.buffer]
    );
    return;
  }

  sendUnchanged(originalWidth, originalHeight);
}

workerScope.onmessage = (event: MessageEvent<CompressionWorkerRequest>) => {
  const req = event.data;
  if (!req) return;
  void (async () => {
    try {
      if (req.kind === 'pdf') {
        await handlePdfCompressionInWorker(req);
      } else if (req.kind === 'image') {
        await handleImageCompressionInWorker(req);
      }
    } catch (err) {
      workerScope.postMessage({
        id: req.id,
        type: 'error',
        message: err instanceof Error ? err.message : 'Compression worker failed.',
      });
    }
  })();
};
