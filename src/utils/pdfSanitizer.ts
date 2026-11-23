import * as pdfjsLib from 'pdfjs-dist';
import { PDFArray, PDFBool, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRef } from 'pdf-lib';
import {
  createPdfJsLoadingTask,
  ensurePdfJsWorkerConfigured,
  isCanvasCompletelyBlankWhite,
  wasPdfJsPasswordCancelled,
} from './pdfJsConfig';

export interface SanitizedPdfResult {
  cleanPdfBytes: Uint8Array;
  tierUsed: 1 | 2 | 3;
  wasRepairedOrUnlocked: boolean;
  warnings: string[];
}

export class PdfPasswordCancelledError extends Error {
  constructor(message = 'PDF password entry was cancelled by the user.') {
    super(message);
    this.name = 'PdfPasswordCancelledError';
  }
}

export type PdfPasswordPromptFn = (isRetry: boolean) => Promise<string | null>;

const MAX_TIER3_CANVAS_DIM = 3500;
const TARGET_TIER3_SCALE = 2.5;
const IMAGE_VERIFY_MAX_PAGES = 25;
const IMAGE_VERIFY_TARGET_DIM = 360;

function resolvePdfObj(doc: PDFDocument, value: unknown): unknown {
  let curr = value;
  let guard = 0;
  while (curr instanceof PDFRef && guard < 8) {
    curr = doc.context.lookup(curr);
    guard += 1;
  }
  return curr;
}

function isJavaScriptActionDict(doc: PDFDocument, actionObj: unknown, depth = 0): boolean {
  if (depth > 8) return false;
  const dict = resolvePdfObj(doc, actionObj);
  if (!(dict instanceof PDFDict)) return false;

  const sVal = resolvePdfObj(doc, dict.get(PDFName.of('S')));
  if (sVal instanceof PDFName && sVal.decodeText() === 'JavaScript') {
    return true;
  }
  if (dict.has(PDFName.of('JS'))) {
    return true;
  }

  // Prune /Next action chains containing JavaScript triggers
  const nextVal = resolvePdfObj(doc, dict.get(PDFName.of('Next')));
  if (nextVal instanceof PDFArray) {
    const kept: Array<ReturnType<PDFArray['get']>> = [];
    for (let i = 0; i < nextVal.size(); i++) {
      const entry = nextVal.get(i);
      if (!isJavaScriptActionDict(doc, entry, depth + 1)) {
        kept.push(entry);
      }
    }
    if (kept.length !== nextVal.size()) {
      if (kept.length === 0) {
        dict.delete(PDFName.of('Next'));
      } else {
        dict.set(PDFName.of('Next'), doc.context.obj(kept));
      }
    }
  } else if (nextVal && isJavaScriptActionDict(doc, nextVal, depth + 1)) {
    dict.delete(PDFName.of('Next'));
  }

  return false;
}

function hasDynamicXfaPlaceholder(doc: PDFDocument): boolean {
  const needsRendering = resolvePdfObj(doc, doc.catalog.get(PDFName.of('NeedsRendering')));
  const isNeedsRendering =
    needsRendering === PDFBool.True ||
    (needsRendering instanceof PDFBool && needsRendering.asBoolean());
  if (!isNeedsRendering) return false;

  const acroForm = resolvePdfObj(doc, doc.catalog.get(PDFName.of('AcroForm')));
  if (acroForm instanceof PDFDict && acroForm.has(PDFName.of('XFA'))) {
    return true;
  }
  return false;
}

function getInheritableFieldType(doc: PDFDocument, dict: PDFDict): string | null {
  let curr: PDFDict | undefined = dict;
  const visited = new Set<PDFDict>();
  let depth = 0;
  while (curr && depth < 6 && !visited.has(curr)) {
    visited.add(curr);
    const ftVal = resolvePdfObj(doc, curr.get(PDFName.of('FT')));
    if (ftVal instanceof PDFName) {
      return ftVal.decodeText().replace(/^\//, '');
    }
    const parentVal = resolvePdfObj(doc, curr.get(PDFName.of('Parent')));
    curr = parentVal instanceof PDFDict ? parentVal : undefined;
    depth += 1;
  }
  return null;
}

function isSignatureWidgetDict(doc: PDFDocument, dict: PDFDict): boolean {
  const subtype = resolvePdfObj(doc, dict.get(PDFName.of('Subtype')));
  if (!(subtype instanceof PDFName) || subtype.decodeText().replace(/^\//, '') !== 'Widget') {
    return false;
  }
  return getInheritableFieldType(doc, dict) === 'Sig';
}

function stripPageDangerousActions(doc: PDFDocument, page: ReturnType<PDFDocument['getPages']>[number]): void {
  // Strip page-level Additional Actions (/AA) that can carry JavaScript triggers
  page.node.delete(PDFName.of('AA'));

  // Strip digital signature widgets (/Subtype /Widget with /FT /Sig) plus /AA and /A /JavaScript actions on /Annots
  const annotsArr = resolvePdfObj(doc, page.node.get(PDFName.of('Annots')));
  if (annotsArr instanceof PDFArray) {
    const keptAnnots: Array<ReturnType<PDFArray['get']>> = [];
    let removedAny = false;

    for (let i = 0; i < annotsArr.size(); i++) {
      const entry = annotsArr.get(i);
      const annotDict = resolvePdfObj(doc, entry);
      if (annotDict instanceof PDFDict) {
        if (isSignatureWidgetDict(doc, annotDict)) {
          removedAny = true;
          continue;
        }
        annotDict.delete(PDFName.of('AA'));
        const primaryAction = annotDict.get(PDFName.of('A'));
        if (primaryAction && isJavaScriptActionDict(doc, primaryAction)) {
          annotDict.delete(PDFName.of('A'));
        }
      }
      keptAnnots.push(entry);
    }

    if (removedAny) {
      if (keptAnnots.length === 0) {
        page.node.delete(PDFName.of('Annots'));
      } else {
        page.node.set(PDFName.of('Annots'), doc.context.obj(keptAnnots));
      }
    }
  }
}

interface PageImageXObjectInfo {
  pageNumber: number;
  hasSpecialFilter: boolean;
  hasJbig2Globals: boolean;
}

function getStreamOrDict(doc: PDFDocument, value: unknown): PDFDict | null {
  const resolved = resolvePdfObj(doc, value);
  if (resolved instanceof PDFDict) return resolved;
  if (
    resolved &&
    typeof resolved === 'object' &&
    'dict' in resolved &&
    (resolved as { dict?: unknown }).dict instanceof PDFDict
  ) {
    return (resolved as { dict: PDFDict }).dict;
  }
  return null;
}

function inspectFilterNames(doc: PDFDocument, filterVal: unknown): string[] {
  const resolved = resolvePdfObj(doc, filterVal);
  if (resolved instanceof PDFName) {
    return [resolved.decodeText()];
  }
  if (resolved instanceof PDFArray) {
    const names: string[] = [];
    for (let i = 0; i < resolved.size(); i++) {
      const item = resolvePdfObj(doc, resolved.get(i));
      if (item instanceof PDFName) {
        names.push(item.decodeText());
      }
    }
    return names;
  }
  return [];
}

function findImageXObjectPages(doc: PDFDocument): PageImageXObjectInfo[] {
  const results: PageImageXObjectInfo[] = [];
  const pages = doc.getPages();

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    let hasImage = false;
    let hasSpecialFilter = false;
    let hasJbig2Globals = false;
    const visited = new Set<unknown>();

    const scanResources = (resObj: unknown, depth: number) => {
      if (depth > 6) return;
      const resDict = resolvePdfObj(doc, resObj);
      if (!(resDict instanceof PDFDict)) return;

      const xObjDict = resolvePdfObj(doc, resDict.get(PDFName.of('XObject')));
      if (!(xObjDict instanceof PDFDict)) return;

      for (const [, rawRef] of xObjDict.entries()) {
        if (visited.has(rawRef)) continue;
        visited.add(rawRef);

        const xDict = getStreamOrDict(doc, rawRef);
        if (!xDict) continue;

        const subtype = resolvePdfObj(doc, xDict.get(PDFName.of('Subtype')));
        if (!(subtype instanceof PDFName)) continue;
        const subtypeName = subtype.decodeText();

        if (subtypeName === 'Image') {
          const wObj = resolvePdfObj(doc, xDict.get(PDFName.of('Width')));
          const hObj = resolvePdfObj(doc, xDict.get(PDFName.of('Height')));
          const width = wObj instanceof PDFNumber ? wObj.asNumber() : 0;
          const height = hObj instanceof PDFNumber ? hObj.asNumber() : 0;
          if ((width === 0 || width > 32) && (height === 0 || height > 32)) {
            hasImage = true;
            const filters = inspectFilterNames(doc, xDict.get(PDFName.of('Filter')));
            if (
              filters.some(
                (f) => f === 'JBIG2Decode' || f === 'JPXDecode' || f === 'CCITTFaxDecode'
              )
            ) {
              hasSpecialFilter = true;
            }
            const decodeParms = resolvePdfObj(doc, xDict.get(PDFName.of('DecodeParms')));
            const checkParms = (pObj: unknown) => {
              const pDict = resolvePdfObj(doc, pObj);
              if (pDict instanceof PDFDict && pDict.has(PDFName.of('JBIG2Globals'))) {
                hasJbig2Globals = true;
              }
            };
            if (decodeParms instanceof PDFArray) {
              for (let p = 0; p < decodeParms.size(); p++) {
                checkParms(decodeParms.get(p));
              }
            } else if (decodeParms) {
              checkParms(decodeParms);
            }
          }
        } else if (subtypeName === 'Form') {
          scanResources(xDict.get(PDFName.of('Resources')), depth + 1);
        }
      }
    };

    scanResources(page.node.get(PDFName.of('Resources')), 0);
    if (hasImage) {
      results.push({
        pageNumber: i + 1,
        hasSpecialFilter,
        hasJbig2Globals,
      });
    }
  }

  return results;
}

async function verifySanitizedImagesWithPdfJs(
  cleanPdfBytes: Uint8Array,
  doc: PDFDocument,
  tierLabel: 'Tier 1' | 'Tier 2'
): Promise<void> {
  if (typeof document === 'undefined') return;

  const imagePages = findImageXObjectPages(doc);
  if (imagePages.length === 0) return;

  // Prioritize JBIG2 / CCITT / JPX / JBIG2Globals pages first
  const orderedPages = [...imagePages]
    .sort((a, b) => Number(b.hasSpecialFilter || b.hasJbig2Globals) - Number(a.hasSpecialFilter || a.hasJbig2Globals))
    .slice(0, IMAGE_VERIFY_MAX_PAGES);

  await ensurePdfJsWorkerConfigured();
  const loadingTask = createPdfJsLoadingTask(cleanPdfBytes);
  let pdfDoc: pdfjsLib.PDFDocumentProxy | null = null;

  try {
    pdfDoc = await loadingTask.promise;

    for (const imgInfo of orderedPages) {
      if (imgInfo.pageNumber > pdfDoc.numPages) {
        throw new Error(`${tierLabel} verification: missing page ${imgInfo.pageNumber}.`);
      }
      const page = await pdfDoc.getPage(imgInfo.pageNumber);
      const canvas = document.createElement('canvas');
      try {
        const opList = await page.getOperatorList();
        const hasImagePaintOp = opList.fnArray.some(
          (fn) =>
            fn === pdfjsLib.OPS.paintImageXObject ||
            fn === pdfjsLib.OPS.paintImageXObjectRepeat ||
            fn === pdfjsLib.OPS.paintImageMaskXObject ||
            fn === pdfjsLib.OPS.paintImageMaskXObjectGroup ||
            fn === pdfjsLib.OPS.paintImageMaskXObjectRepeat
        );

        if (!hasImagePaintOp && imgInfo.hasSpecialFilter) {
          throw new Error(
            `${tierLabel} page ${imgInfo.pageNumber} lost image XObject paint operator during normalization.`
          );
        }

        const baseVp = page.getViewport({ scale: 1 });
        const maxDim = Math.max(1, baseVp.width, baseVp.height);
        const verifyScale = Math.min(1, IMAGE_VERIFY_TARGET_DIM / maxDim);
        const vp = page.getViewport({ scale: verifyScale });

        canvas.width = Math.max(1, Math.round(vp.width));
        canvas.height = Math.max(1, Math.round(vp.height));
        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) continue;

        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        await page.render({
          canvas,
          canvasContext: ctx,
          viewport: vp,
        }).promise;

        if (hasImagePaintOp && isCanvasCompletelyBlankWhite(ctx, canvas.width, canvas.height)) {
          throw new Error(
            `${tierLabel} page ${imgInfo.pageNumber} decoded image XObject${
              imgInfo.hasSpecialFilter ? ' (JBIG2/JPX/CCITT)' : ''
            } as blank white.`
          );
        }
      } finally {
        canvas.width = 0;
        canvas.height = 0;
        try {
          page.cleanup();
        } catch {
          // ignore
        }
      }
    }
  } finally {
    try {
      await pdfDoc?.cleanup();
    } catch {
      // ignore
    }
    try {
      await loadingTask.destroy();
    } catch {
      // ignore
    }
  }
}

async function rebuildCleanPdfWithPdfLib(srcDoc: PDFDocument): Promise<{
  cleanPdfBytes: Uint8Array;
  cleanDoc: PDFDocument;
}> {
  const pageCount = srcDoc.getPageCount();
  if (pageCount <= 0) {
    throw new Error('PDF document contains zero pages.');
  }
  if (hasDynamicXfaPlaceholder(srcDoc)) {
    throw new Error('Dynamic XFA form requires Tier 3 visual sanitization.');
  }
  const cleanDoc = await PDFDocument.create({ updateMetadata: false });
  const copiedPages = await cleanDoc.copyPages(srcDoc, srcDoc.getPageIndices());
  for (const page of copiedPages) {
    cleanDoc.addPage(page);
    stripPageDangerousActions(cleanDoc, page);
  }

  const acroForm = resolvePdfObj(cleanDoc, cleanDoc.catalog.get(PDFName.of('AcroForm')));
  if (acroForm instanceof PDFDict) {
    acroForm.delete(PDFName.of('SigFlags'));
    const fieldsArr = resolvePdfObj(cleanDoc, acroForm.get(PDFName.of('Fields')));
    if (fieldsArr instanceof PDFArray) {
      const keptFields: Array<ReturnType<PDFArray['get']>> = [];
      let strippedSigField = false;
      for (let i = 0; i < fieldsArr.size(); i++) {
        const fieldEntry = fieldsArr.get(i);
        const fieldDict = resolvePdfObj(cleanDoc, fieldEntry);
        if (fieldDict instanceof PDFDict && getInheritableFieldType(cleanDoc, fieldDict) === 'Sig') {
          strippedSigField = true;
          continue;
        }
        keptFields.push(fieldEntry);
      }
      if (strippedSigField) {
        acroForm.set(PDFName.of('Fields'), cleanDoc.context.obj(keptFields));
      }
    }
  }

  const cleanPdfBytes = await cleanDoc.save({ useObjectStreams: false });
  return { cleanPdfBytes, cleanDoc };
}

function isMonochromeLineArtCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
): boolean {
  try {
    const imgData = ctx.getImageData(0, 0, width, height).data;
    const totalPixels = width * height;
    const step = Math.max(1, Math.floor(Math.sqrt(totalPixels / 25000)));
    let sampled = 0;
    let extremeBwCount = 0;

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const idx = (y * width + x) * 4;
        const r = imgData[idx];
        const g = imgData[idx + 1];
        const b = imgData[idx + 2];
        const maxCh = Math.max(r, g, b);
        const minCh = Math.min(r, g, b);
        if (maxCh - minCh > 12) {
          return false;
        }
        if (maxCh >= 238 || minCh <= 42) {
          extremeBwCount += 1;
        }
        sampled += 1;
      }
    }

    if (sampled === 0) return false;
    return extremeBwCount / sampled >= 0.9;
  } catch {
    return false;
  }
}

async function canvasToEncodedBytes(
  canvas: HTMLCanvasElement,
  mimeType: 'image/png' | 'image/jpeg',
  quality?: number
): Promise<Uint8Array> {
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => {
        if (b) resolve(b);
        else reject(new Error(`Failed to encode canvas as ${mimeType}`));
      },
      mimeType,
      quality
    );
  });
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Tier 1: Fast Native Vector Sanitization (pdf-lib)
 */
async function runTier1VectorSanitization(rawBytes: Uint8Array): Promise<SanitizedPdfResult> {
  const srcDoc = await PDFDocument.load(rawBytes, {
    ignoreEncryption: false,
    throwOnInvalidObject: false,
    updateMetadata: false,
  });

  if (srcDoc.isEncrypted) {
    throw new Error('PDF is encrypted; escalating to Tier 2.');
  }
  if (srcDoc.getPageCount() <= 0) {
    throw new Error('PDF has no pages; escalating to Tier 2.');
  }

  const { cleanPdfBytes, cleanDoc } = await rebuildCleanPdfWithPdfLib(srcDoc);
  await verifySanitizedImagesWithPdfJs(cleanPdfBytes, cleanDoc, 'Tier 1');

  return {
    cleanPdfBytes,
    tierUsed: 1,
    wasRepairedOrUnlocked: false,
    warnings: [],
  };
}

/**
 * Tier 2: Structural Repair & Decryption (@arshad-shah/qpdf-wasm — Lazy-Loaded)
 */
async function runTier2QpdfSanitization(
  rawBytes: Uint8Array,
  onPasswordPrompt?: PdfPasswordPromptFn,
  onDecryptedBytes?: (bytes: Uint8Array) => void
): Promise<SanitizedPdfResult> {
  const qpdf = await import('@arshad-shah/qpdf-wasm');
  try {
    const wasmMod = await import('@arshad-shah/qpdf-wasm/qpdf.wasm?url');
    if (typeof wasmMod?.default === 'string' && wasmMod.default.length > 0) {
      qpdf.configure({ wasmUrl: wasmMod.default });
    }
  } catch {
    // Non-Vite runtime: qpdf-wasm resolves its adjacent dist/qpdf.wasm automatically
  }

  const collectedWarnings: string[] = [];
  const pushWarnings = (list: string[] | undefined) => {
    if (!list) return;
    for (const w of list) {
      const trimmed = w.trim();
      if (trimmed && !collectedWarnings.includes(trimmed)) {
        collectedWarnings.push(trimmed);
      }
    }
  };

  let decryptedBytes: Uint8Array;

  const isWrongPasswordErr = (err: unknown): boolean => {
    if (err instanceof qpdf.QpdfError && err.code === 'WRONG_PASSWORD') return true;
    const msg = err instanceof Error ? err.message : String(err);
    return /invalid password|incorrect password/i.test(msg);
  };

  try {
    const res = await qpdf.decrypt(rawBytes, '');
    decryptedBytes = res.bytes;
    pushWarnings(res.warnings);
  } catch (err) {
    if (!isWrongPasswordErr(err) || !onPasswordPrompt) {
      throw err;
    }

    let isRetry = false;
    while (true) {
      const password = await onPasswordPrompt(isRetry);
      if (password === null) {
        throw new PdfPasswordCancelledError();
      }
      try {
        const res = await qpdf.decrypt(rawBytes, password);
        decryptedBytes = res.bytes;
        pushWarnings(res.warnings);
        break;
      } catch (retryErr) {
        if (isWrongPasswordErr(retryErr)) {
          isRetry = true;
          continue;
        }
        throw retryErr;
      }
    }
  }

  onDecryptedBytes?.(decryptedBytes);

  let normalizedBytes = decryptedBytes;
  try {
    const optRes = await qpdf.optimize(decryptedBytes, {
      objectStreams: 'disable',
      removeUnreferenced: true,
    });
    normalizedBytes = optRes.bytes;
    pushWarnings(optRes.warnings);
  } catch (optErr) {
    // Retry optimize without stream recompression in case of malformed flate filters
    try {
      const safeOptRes = await qpdf.optimize(decryptedBytes, {
        objectStreams: 'disable',
        compressStreams: false,
        recompressFlate: false,
        removeUnreferenced: true,
      });
      normalizedBytes = safeOptRes.bytes;
      pushWarnings(safeOptRes.warnings);
    } catch {
      if (optErr instanceof Error && optErr.message) {
        pushWarnings([`qpdf optimize fallback used decrypted output: ${optErr.message}`]);
      }
    }
  }

  onDecryptedBytes?.(normalizedBytes);

  const repairedDoc = await PDFDocument.load(normalizedBytes, {
    ignoreEncryption: false,
    throwOnInvalidObject: false,
    updateMetadata: false,
  });

  if (repairedDoc.isEncrypted || repairedDoc.getPageCount() <= 0) {
    throw new Error('Repaired PDF remains encrypted or has zero pages.');
  }

  const { cleanPdfBytes, cleanDoc } = await rebuildCleanPdfWithPdfLib(repairedDoc);
  await verifySanitizedImagesWithPdfJs(cleanPdfBytes, cleanDoc, 'Tier 2');

  return {
    cleanPdfBytes,
    tierUsed: 2,
    wasRepairedOrUnlocked: true,
    warnings: collectedWarnings,
  };
}

/**
 * Tier 3: Visual Sanitization Fallback (pdfjs-dist Canvas Rebuild)
 */
async function runTier3VisualSanitization(
  rawBytes: Uint8Array,
  onPasswordPrompt?: PdfPasswordPromptFn
): Promise<SanitizedPdfResult> {
  if (typeof document === 'undefined') {
    throw new Error('Tier 3 visual sanitization requires a browser DOM canvas.');
  }

  await ensurePdfJsWorkerConfigured();

  const loadingTask = createPdfJsLoadingTask(rawBytes, onPasswordPrompt);

  let pdfDoc: pdfjsLib.PDFDocumentProxy | null = null;
  try {
    try {
      pdfDoc = await loadingTask.promise;
    } catch (loadErr) {
      if (wasPdfJsPasswordCancelled(loadingTask)) {
        throw new PdfPasswordCancelledError();
      }
      throw loadErr;
    }

    if (pdfDoc.numPages <= 0) {
      throw new Error('PDF contains zero renderable pages.');
    }

    const rebuiltDoc = await PDFDocument.create({ updateMetadata: false });

    for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
      const page = await pdfDoc.getPage(pageNum);
      const baseViewport = page.getViewport({ scale: 1 });
      const maxBaseDim = Math.max(1, baseViewport.width, baseViewport.height);
      const renderScale =
        maxBaseDim * TARGET_TIER3_SCALE > MAX_TIER3_CANVAS_DIM
          ? MAX_TIER3_CANVAS_DIM / maxBaseDim
          : TARGET_TIER3_SCALE;

      const viewport = page.getViewport({ scale: renderScale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));

      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) {
        throw new Error('Failed to acquire 2D canvas context during Tier 3 rebuild.');
      }

      try {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        await page.render({
          canvas,
          canvasContext: ctx,
          viewport,
        }).promise;

        const isMono = isMonochromeLineArtCanvas(ctx, canvas.width, canvas.height);
        const embeddedImage = isMono
          ? await rebuiltDoc.embedPng(await canvasToEncodedBytes(canvas, 'image/png'))
          : await rebuiltDoc.embedJpg(await canvasToEncodedBytes(canvas, 'image/jpeg', 0.92));

        const pointWidth = viewport.width / renderScale;
        const pointHeight = viewport.height / renderScale;
        const rebuiltPage = rebuiltDoc.addPage([pointWidth, pointHeight]);
        rebuiltPage.drawImage(embeddedImage, {
          x: 0,
          y: 0,
          width: pointWidth,
          height: pointHeight,
        });
      } finally {
        canvas.width = 0;
        canvas.height = 0;
        try {
          page.cleanup();
        } catch {
          // ignore
        }
      }
    }

    const cleanPdfBytes = await rebuiltDoc.save({ useObjectStreams: false });
    return {
      cleanPdfBytes,
      tierUsed: 3,
      wasRepairedOrUnlocked: true,
      warnings: ['Document was visually flattened to remove unsupported PDF structures.'],
    };
  } finally {
    try {
      await pdfDoc?.cleanup();
    } catch {
      // ignore
    }
    try {
      await loadingTask.destroy();
    } catch {
      // ignore
    }
  }
}

/**
 * 3-Tier PDF Sanitization & Normalization Funnel:
 * - Tier 1: Fast native vector sanitization (pdf-lib)
 * - Tier 2: Structural repair & decryption (@arshad-shah/qpdf-wasm, lazy-loaded)
 * - Tier 3: Visual sanitization fallback (pdfjs-dist canvas rebuild)
 */
export async function sanitizeAndNormalizePdf(
  rawBytes: Uint8Array,
  onPasswordPrompt?: PdfPasswordPromptFn
): Promise<SanitizedPdfResult> {
  const logResult = (result: SanitizedPdfResult): SanitizedPdfResult => {
    console.info(
      `[HezPDF Sanitizer] Document normalized via Tier ${result.tierUsed}` +
        (result.wasRepairedOrUnlocked ? ' (repaired/unlocked)' : '') +
        (result.warnings.length ? ` — Warnings: ${result.warnings.join('; ')}` : '')
    );
    return result;
  };

  try {
    return logResult(await runTier1VectorSanitization(rawBytes));
  } catch (tier1Err) {
    console.info('Tier 1 PDF sanitization escalated to Tier 2:', tier1Err);
  }

  let tier2DecryptedBytes: Uint8Array | null = null;
  try {
    return logResult(
      await runTier2QpdfSanitization(rawBytes, onPasswordPrompt, (bytes) => {
        tier2DecryptedBytes = bytes;
      })
    );
  } catch (tier2Err) {
    if (tier2Err instanceof PdfPasswordCancelledError) {
      throw tier2Err;
    }
    console.warn('Tier 2 qpdf sanitization escalated to Tier 3:', tier2Err);
  }

  if (tier2DecryptedBytes) {
    try {
      return logResult(await runTier3VisualSanitization(tier2DecryptedBytes, onPasswordPrompt));
    } catch (decryptedTier3Err) {
      if (decryptedTier3Err instanceof PdfPasswordCancelledError) {
        throw decryptedTier3Err;
      }
      console.warn('Tier 3 on Tier-2 output escalated to Tier 3 on raw bytes:', decryptedTier3Err);
    }
  }

  return logResult(await runTier3VisualSanitization(rawBytes, onPasswordPrompt));
}
