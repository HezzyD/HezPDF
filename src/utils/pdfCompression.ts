import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFObject,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
  decodePDFRawStream,
} from 'pdf-lib';
import type { MeasureSettings, PdfAnnotation } from '../types/pdf';
import {
  HEZ_CATALOG_KEY,
  HEZ_ORIGINALS_PDF_FILENAME,
  HEZ_OVERLAY_KEY,
  HEZ_PROJECT_FILENAME,
} from './hezProject';
import { flattenAnnotationsToPdf } from './pdfOperations';
import { sanitizeAndNormalizePdf } from './pdfSanitizer';

export type PdfCompressionLevel = 'lossless' | 'basic' | 'strong';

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
  level: PdfCompressionLevel;
  annotations?: PdfAnnotation[];
  defaultMeasureSettings?: MeasureSettings;
  grayscale?: boolean;
  removeAttachments?: boolean;
  onProgress?: (progress: PdfCompressionProgress) => void;
  signal?: AbortSignal;
}

export interface PdfSizeBreakdown {
  vectorAndContentBytes: number;
  imageBytesTotal: number;
  skippedImageCount: number;
  skippedImageBytes: number;
  fontBytes: number;
  otherBytes: number;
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

function resolvePdfObj(doc: PDFDocument, value: unknown): unknown {
  let curr = value;
  let guard = 0;
  while (curr instanceof PDFRef && guard < 12) {
    curr = doc.context.lookup(curr);
    guard++;
  }
  return curr;
}

function decodePdfStringObj(obj: unknown): string {
  if (obj instanceof PDFString || obj instanceof PDFHexString) {
    return obj.decodeText();
  }
  if (obj instanceof PDFName) {
    return obj.decodeText();
  }
  return '';
}

function isHezManagedAttachmentName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return (
    lower === HEZ_PROJECT_FILENAME ||
    lower.endsWith('.hez') ||
    lower === HEZ_ORIGINALS_PDF_FILENAME
  );
}

function getFileSpecName(doc: PDFDocument, fileSpec: PDFDict): string {
  const uf = decodePdfStringObj(resolvePdfObj(doc, fileSpec.get(PDFName.of('UF'))));
  if (uf) return uf;
  return decodePdfStringObj(resolvePdfObj(doc, fileSpec.get(PDFName.of('F'))));
}

function getFileSpecEmbeddedSize(doc: PDFDocument, fileSpec: PDFDict): number {
  const efDict = resolvePdfObj(doc, fileSpec.get(PDFName.of('EF')));
  if (!(efDict instanceof PDFDict)) return 0;

  const streamObj =
    resolvePdfObj(doc, efDict.get(PDFName.of('UF'))) ||
    resolvePdfObj(doc, efDict.get(PDFName.of('F')));

  if (streamObj instanceof PDFStream) {
    const rawLen = streamObj.getContents().byteLength;
    if (rawLen > 0) return rawLen;

    const paramsDict = resolvePdfObj(doc, streamObj.dict.get(PDFName.of('Params')));
    if (paramsDict instanceof PDFDict) {
      const sizeObj = resolvePdfObj(doc, paramsDict.get(PDFName.of('Size')));
      if (sizeObj instanceof PDFNumber && sizeObj.asNumber() > 0) {
        return sizeObj.asNumber();
      }
    }
  }
  return 0;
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

/**
 * Strips `.hez` project attachments (always) and optionally strips all remaining embedded
 * file attachments from `/Names/EmbeddedFiles` and `/AF`.
 */
function stripEmbeddedAttachments(doc: PDFDocument, removeUserAttachments: boolean): void {
  const removedRefs = new Set<string>();

  const shouldRemove = (keyName: string, spec: PDFDict | null): boolean => {
    const specName = spec ? getFileSpecName(doc, spec) : '';
    if (isHezManagedAttachmentName(keyName) || isHezManagedAttachmentName(specName)) {
      return true;
    }
    return removeUserAttachments;
  };

  const namesDict = resolvePdfObj(doc, doc.catalog.get(PDFName.of('Names')));
  if (namesDict instanceof PDFDict) {
    if (removeUserAttachments) {
      namesDict.delete(PDFName.of('EmbeddedFiles'));
      if (namesDict.keys().length === 0) {
        doc.catalog.delete(PDFName.of('Names'));
      }
    } else {
      const pruneNode = (nodeObj: unknown): number => {
        const node = resolvePdfObj(doc, nodeObj);
        if (!(node instanceof PDFDict)) return 0;

        let keptCount = 0;
        const namesArr = resolvePdfObj(doc, node.get(PDFName.of('Names')));
        if (namesArr instanceof PDFArray) {
          const kept: Array<ReturnType<PDFArray['get']>> = [];
          for (let i = 0; i + 1 < namesArr.size(); i += 2) {
            const keyObj = namesArr.get(i);
            const valObj = namesArr.get(i + 1);
            const keyStr = decodePdfStringObj(resolvePdfObj(doc, keyObj));
            const valDict = resolvePdfObj(doc, valObj);
            const spec = valDict instanceof PDFDict ? valDict : null;
            if (shouldRemove(keyStr, spec)) {
              if (valObj instanceof PDFRef) {
                removedRefs.add(valObj.toString());
              }
              continue;
            }
            kept.push(keyObj, valObj);
            keptCount += 1;
          }
          if (kept.length !== namesArr.size()) {
            node.set(PDFName.of('Names'), doc.context.obj(kept));
          }
        }

        const kidsArr = resolvePdfObj(doc, node.get(PDFName.of('Kids')));
        if (kidsArr instanceof PDFArray) {
          const keptKids: Array<ReturnType<PDFArray['get']>> = [];
          for (let i = 0; i < kidsArr.size(); i++) {
            const kid = kidsArr.get(i);
            const subCount = pruneNode(kid);
            if (subCount > 0) {
              keptKids.push(kid);
              keptCount += subCount;
            }
          }
          if (keptKids.length !== kidsArr.size()) {
            if (keptKids.length === 0) {
              node.delete(PDFName.of('Kids'));
            } else {
              node.set(PDFName.of('Kids'), doc.context.obj(keptKids));
            }
          }
        }
        return keptCount;
      };

      const embeddedFiles = namesDict.get(PDFName.of('EmbeddedFiles'));
      if (embeddedFiles) {
        const remaining = pruneNode(embeddedFiles);
        if (remaining === 0) {
          namesDict.delete(PDFName.of('EmbeddedFiles'));
          if (namesDict.keys().length === 0) {
            doc.catalog.delete(PDFName.of('Names'));
          }
        }
      }
    }
  }

  const afArr = resolvePdfObj(doc, doc.catalog.get(PDFName.of('AF')));
  if (afArr instanceof PDFArray) {
    if (removeUserAttachments) {
      doc.catalog.delete(PDFName.of('AF'));
    } else {
      const keptAf: Array<ReturnType<PDFArray['get']>> = [];
      for (let i = 0; i < afArr.size(); i++) {
        const item = afArr.get(i);
        if (item instanceof PDFRef && removedRefs.has(item.toString())) {
          continue;
        }
        const resolvedItem = resolvePdfObj(doc, item);
        if (
          resolvedItem instanceof PDFDict &&
          shouldRemove('', resolvedItem)
        ) {
          continue;
        }
        keptAf.push(item);
      }
      if (keptAf.length === 0) {
        doc.catalog.delete(PDFName.of('AF'));
      } else if (keptAf.length !== afArr.size()) {
        doc.catalog.set(PDFName.of('AF'), doc.context.obj(keptAf));
      }
    }
  }
}

interface DocAttachmentAndHezAudit {
  hezProjectBytes: number;
  hasHezData: boolean;
  userAttachmentsCount: number;
  userAttachmentsBytes: number;
}

function inspectDocAttachmentsAndHez(doc: PDFDocument): DocAttachmentAndHezAudit {
  const seenSpecRefs = new Set<string>();
  const seenSpecDicts = new Set<PDFDict>();
  let hezProjectBytes = 0;
  let hasHezData = doc.catalog.has(PDFName.of(HEZ_CATALOG_KEY));
  let userAttachmentsCount = 0;
  let userAttachmentsBytes = 0;

  const registerCandidate = (keyName: string, rawVal: unknown) => {
    const refKey = rawVal instanceof PDFRef ? rawVal.toString() : null;
    if (refKey && seenSpecRefs.has(refKey)) return;

    const spec = resolvePdfObj(doc, rawVal);
    if (!(spec instanceof PDFDict)) return;
    if (seenSpecDicts.has(spec)) return;

    if (refKey) seenSpecRefs.add(refKey);
    seenSpecDicts.add(spec);

    const specName = getFileSpecName(doc, spec);
    const embeddedSize = getFileSpecEmbeddedSize(doc, spec);
    if (isHezManagedAttachmentName(keyName) || isHezManagedAttachmentName(specName)) {
      hasHezData = true;
      hezProjectBytes += embeddedSize;
      return;
    }

    userAttachmentsCount += 1;
    userAttachmentsBytes += embeddedSize;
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

  // Also check FileAttachment page annotations not already registered in EmbeddedFiles
  const pages = doc.getPages();
  for (const page of pages) {
    const annotsObj = resolvePdfObj(doc, page.node.get(PDFName.of('Annots')));
    if (!(annotsObj instanceof PDFArray)) continue;
    for (let i = 0; i < annotsObj.size(); i++) {
      const annotDict = resolvePdfObj(doc, annotsObj.get(i));
      if (!(annotDict instanceof PDFDict)) continue;
      const subtype = resolvePdfObj(doc, annotDict.get(PDFName.of('Subtype')));
      if (subtype instanceof PDFName && subtype.decodeText() === 'FileAttachment') {
        const fsRaw = annotDict.get(PDFName.of('FS'));
        if (fsRaw) {
          registerCandidate('', fsRaw);
        }
      }
    }
  }

  return {
    hezProjectBytes,
    hasHezData,
    userAttachmentsCount,
    userAttachmentsBytes,
  };
}

/**
 * Strips `/HezOverlay` tags from content stream dicts while keeping their rendered visual content,
 * and deletes `/HezProject` from the catalog so the exported file is a standalone uneditable copy.
 */
function stripHezProjectMetadata(doc: PDFDocument): boolean {
  let strippedAny = false;
  if (doc.catalog.has(PDFName.of(HEZ_CATALOG_KEY))) {
    doc.catalog.delete(PDFName.of(HEZ_CATALOG_KEY));
    strippedAny = true;
  }

  const pages = doc.getPages();
  for (const page of pages) {
    const rawContents = page.node.get(PDFName.of('Contents'));
    if (!rawContents) continue;
    const resolved = resolvePdfObj(doc, rawContents);
    if (resolved instanceof PDFArray) {
      for (let i = 0; i < resolved.size(); i++) {
        const stream = resolvePdfObj(doc, resolved.get(i));
        if (stream instanceof PDFStream && stream.dict.has(PDFName.of(HEZ_OVERLAY_KEY))) {
          stream.dict.delete(PDFName.of(HEZ_OVERLAY_KEY));
          strippedAny = true;
        }
      }
    } else if (resolved instanceof PDFStream && resolved.dict.has(PDFName.of(HEZ_OVERLAY_KEY))) {
      resolved.dict.delete(PDFName.of(HEZ_OVERLAY_KEY));
      strippedAny = true;
    }
  }
  return strippedAny;
}

/**
 * Flattens AcroForm fields and strips interactive/non-Link native annotations cleanly
 * (preserving hyperlinks while ensuring form fields and markups are non-editable).
 */
function flattenNativeFormsAndAnnotations(doc: PDFDocument, removeAttachments: boolean): boolean {
  let removedAny = false;
  try {
    const form = doc.getForm();
    if (form.getFields().length > 0) {
      form.flatten();
      removedAny = true;
    }
  } catch {
    // Some PDFs carry malformed AcroForms; continue cleanly and strip AcroForm below.
  }

  if (doc.catalog.has(PDFName.of('AcroForm'))) {
    doc.catalog.delete(PDFName.of('AcroForm'));
    removedAny = true;
  }

  const pages = doc.getPages();
  for (const page of pages) {
    const annotsObj = resolvePdfObj(doc, page.node.get(PDFName.of('Annots')));
    if (!(annotsObj instanceof PDFArray)) continue;

    const keptAnnots: Array<ReturnType<PDFArray['get']>> = [];
    for (let i = 0; i < annotsObj.size(); i++) {
      const entry = annotsObj.get(i);
      const annotDict = resolvePdfObj(doc, entry);
      if (!(annotDict instanceof PDFDict)) continue;
      const subtype = resolvePdfObj(doc, annotDict.get(PDFName.of('Subtype')));
      const subtypeName = subtype instanceof PDFName ? subtype.decodeText() : '';

      // Keep benign hyperlink annotations; remove Widget / Markup / FileAttachment interactive annotations
      if (subtypeName === 'Link') {
        keptAnnots.push(entry);
      } else if (subtypeName === 'FileAttachment' && !removeAttachments) {
        keptAnnots.push(entry);
      } else {
        removedAny = true;
      }
    }

    if (keptAnnots.length === 0) {
      page.node.delete(PDFName.of('Annots'));
    } else if (keptAnnots.length !== annotsObj.size()) {
      page.node.set(PDFName.of('Annots'), doc.context.obj(keptAnnots));
    }
  }
  return removedAny;
}

/**
 * Strips embedded page thumbnails, private application data (`/PieceInfo`, `/SpiderInfo`),
 * and in `'strong'` mode also strips bookmarks (`/Outlines`), document tags (`/StructTreeRoot`),
 * and XMP / Info metadata. Returns the list of stripped categories.
 */
function stripStructuralBloat(doc: PDFDocument, level: PdfCompressionLevel): string[] {
  let strippedThumbnails = false;
  let strippedPrivateAppData = false;
  let strippedBookmarks = false;
  let strippedTags = false;
  let strippedDocInfoXmp = false;

  // Always strip document-level private app data & additional actions
  if (doc.catalog.has(PDFName.of('PieceInfo'))) {
    doc.catalog.delete(PDFName.of('PieceInfo'));
    strippedPrivateAppData = true;
  }
  if (doc.catalog.has(PDFName.of('SpiderInfo'))) {
    doc.catalog.delete(PDFName.of('SpiderInfo'));
    strippedPrivateAppData = true;
  }
  if (doc.catalog.has(PDFName.of('AA'))) {
    doc.catalog.delete(PDFName.of('AA'));
    strippedPrivateAppData = true;
  }

  const pages = doc.getPages();
  for (const page of pages) {
    // Strip embedded page thumbnails & private app data
    if (page.node.has(PDFName.of('Thumb'))) {
      page.node.delete(PDFName.of('Thumb'));
      strippedThumbnails = true;
    }
    if (page.node.has(PDFName.of('PieceInfo'))) {
      page.node.delete(PDFName.of('PieceInfo'));
      strippedPrivateAppData = true;
    }
    if (page.node.has(PDFName.of('LastModified'))) {
      page.node.delete(PDFName.of('LastModified'));
      strippedPrivateAppData = true;
    }
    if (page.node.has(PDFName.of('AA'))) {
      page.node.delete(PDFName.of('AA'));
      strippedPrivateAppData = true;
    }

    if (level === 'strong') {
      if (page.node.has(PDFName.of('StructParents'))) {
        page.node.delete(PDFName.of('StructParents'));
        strippedTags = true;
      }
      if (page.node.has(PDFName.of('Metadata'))) {
        page.node.delete(PDFName.of('Metadata'));
        strippedDocInfoXmp = true;
      }
    }
  }

  // Also strip `/PieceInfo` (and `/Metadata` in strong mode) from Form XObjects
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFStream) {
      if (obj.dict.has(PDFName.of('PieceInfo'))) {
        obj.dict.delete(PDFName.of('PieceInfo'));
        strippedPrivateAppData = true;
      }
      if (level === 'strong' && obj.dict.has(PDFName.of('Metadata'))) {
        obj.dict.delete(PDFName.of('Metadata'));
        strippedDocInfoXmp = true;
      }
    }
  }

  if (level === 'strong') {
    // Strip bookmarks (Outlines)
    if (doc.catalog.has(PDFName.of('Outlines'))) {
      doc.catalog.delete(PDFName.of('Outlines'));
      strippedBookmarks = true;
    }
    const pageMode = resolvePdfObj(doc, doc.catalog.get(PDFName.of('PageMode')));
    if (pageMode instanceof PDFName && pageMode.decodeText() === 'UseOutlines') {
      doc.catalog.delete(PDFName.of('PageMode'));
      strippedBookmarks = true;
    }

    // Strip document tags / logical structure tree
    if (doc.catalog.has(PDFName.of('StructTreeRoot'))) {
      doc.catalog.delete(PDFName.of('StructTreeRoot'));
      strippedTags = true;
    }
    if (doc.catalog.has(PDFName.of('MarkInfo'))) {
      doc.catalog.delete(PDFName.of('MarkInfo'));
      strippedTags = true;
    }

    // Strip document XMP metadata and Info dictionary
    if (doc.catalog.has(PDFName.of('Metadata'))) {
      doc.catalog.delete(PDFName.of('Metadata'));
      strippedDocInfoXmp = true;
    }
    if (doc.context.trailerInfo.Info !== undefined) {
      doc.context.trailerInfo.Info = undefined;
      strippedDocInfoXmp = true;
    }
  }

  const removed: string[] = [];
  if (strippedThumbnails) removed.push('Page thumbnails');
  if (strippedPrivateAppData) removed.push('Private app data');
  if (strippedBookmarks) removed.push('Bookmarks');
  if (strippedTags) removed.push('Document tags');
  if (strippedDocInfoXmp) removed.push('Document info & XMP');
  return removed;
}

/**
 * Traverses all indirect objects reachable from the PDF trailer (`Root`, `Info`, `Encrypt`, `ID`)
 * and deletes any unreachable orphaned objects from `pdfDoc.context` so stripped attachments,
 * thumbnails, `.hez` streams, `PieceInfo`, bookmarks, and tags are genuinely reclaimed from disk.
 */
export function pruneUnreferencedObjects(doc: PDFDocument): void {
  const visited = new Set<string>();
  const stack: PDFObject[] = [];

  const pushObj = (obj: unknown) => {
    if (!obj) return;
    if (obj instanceof PDFRef) {
      const key = obj.toString();
      if (visited.has(key)) return;
      visited.add(key);
      const target = doc.context.lookup(obj);
      if (target) stack.push(target);
      return;
    }
    if (obj instanceof PDFDict || obj instanceof PDFArray || obj instanceof PDFStream) {
      stack.push(obj);
    }
  };

  pushObj(doc.context.trailerInfo.Root);
  pushObj(doc.context.trailerInfo.Info);
  pushObj(doc.context.trailerInfo.Encrypt);
  pushObj(doc.context.trailerInfo.ID);

  const catalogRef = doc.context.getObjectRef(doc.catalog);
  if (catalogRef) {
    pushObj(catalogRef);
  } else {
    pushObj(doc.catalog);
  }

  while (stack.length > 0) {
    const curr = stack.pop()!;
    if (curr instanceof PDFStream) {
      for (const [, val] of curr.dict.entries()) {
        pushObj(val);
      }
    } else if (curr instanceof PDFDict) {
      for (const [, val] of curr.entries()) {
        pushObj(val);
      }
    } else if (curr instanceof PDFArray) {
      for (let i = 0; i < curr.size(); i++) {
        pushObj(curr.get(i));
      }
    }
  }

  const allEntries = doc.context.enumerateIndirectObjects();
  for (const [ref] of allEntries) {
    if (!visited.has(ref.toString())) {
      doc.context.delete(ref);
    }
  }
}

// =========================================================================
// RASTER IMAGE XOBJECT INSPECTION, CTM PPI COMPUTATION & RE-ENCODING
// =========================================================================

type Matrix2D = [number, number, number, number, number, number];

function multiplyMatrix(m1: Matrix2D, m2: Matrix2D): Matrix2D {
  // PDF cm concatenates M_new = M_op * M_curr
  const [a1, b1, c1, d1, e1, f1] = m1;
  const [a2, b2, c2, d2, e2, f2] = m2;
  return [
    a1 * a2 + b1 * c2,
    a1 * b2 + b1 * d2,
    c1 * a2 + d1 * c2,
    c1 * b2 + d1 * d2,
    e1 * a2 + f1 * c2 + e2,
    e1 * b2 + f1 * d2 + f2,
  ];
}

function decodeContentStreamText(doc: PDFDocument, streamObj: unknown): string {
  const resolved = resolvePdfObj(doc, streamObj);
  if (!(resolved instanceof PDFStream)) return '';
  let bytes: Uint8Array;
  if (resolved instanceof PDFRawStream) {
    try {
      bytes = decodePDFRawStream(resolved).decode();
    } catch {
      bytes = resolved.getContents();
    }
  } else {
    bytes = resolved.getContents();
  }
  // Latin-1 decode preserves PDF ASCII operators & name tokens fast without UTF-8 errors
  const CHUNK = 0x8000;
  let out = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + CHUNK));
    out += String.fromCharCode(...slice);
  }
  return out;
}

function tokenizePdfContentOps(text: string): string[] {
  const tokens: string[] = [];
  const len = text.length;
  let i = 0;

  while (i < len) {
    const ch = text.charCodeAt(i);
    // Whitespace
    if (ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 12 || ch === 0) {
      i++;
      continue;
    }
    // Comment
    if (ch === 37) {
      while (i < len && text.charCodeAt(i) !== 10 && text.charCodeAt(i) !== 13) i++;
      continue;
    }
    // Literal string (...)
    if (ch === 40) {
      let depth = 1;
      i++;
      while (i < len && depth > 0) {
        const c = text.charCodeAt(i);
        if (c === 92) {
          i += 2;
          continue;
        }
        if (c === 40) depth++;
        else if (c === 41) depth--;
        i++;
      }
      tokens.push('()');
      continue;
    }
    // Hex string <...> or dict <<...>>
    if (ch === 60) {
      if (i + 1 < len && text.charCodeAt(i + 1) === 60) {
        tokens.push('<<');
        i += 2;
      } else {
        i++;
        while (i < len && text.charCodeAt(i) !== 62) i++;
        if (i < len) i++;
        tokens.push('<>');
      }
      continue;
    }
    if (ch === 62) {
      if (i + 1 < len && text.charCodeAt(i + 1) === 62) {
        tokens.push('>>');
        i += 2;
      } else {
        i++;
      }
      continue;
    }
    // Array brackets
    if (ch === 91 || ch === 93) {
      tokens.push(text[i]);
      i++;
      continue;
    }
    // Name /Foo
    if (ch === 47) {
      const start = i;
      i++;
      while (i < len) {
        const c = text.charCodeAt(i);
        if (
          c === 32 ||
          c === 9 ||
          c === 10 ||
          c === 13 ||
          c === 12 ||
          c === 0 ||
          c === 47 ||
          c === 40 ||
          c === 41 ||
          c === 60 ||
          c === 62 ||
          c === 91 ||
          c === 93 ||
          c === 123 ||
          c === 125 ||
          c === 37
        ) {
          break;
        }
        i++;
      }
      tokens.push(text.slice(start, i));
      continue;
    }
    // Regular token (number or operator)
    const start = i;
    while (i < len) {
      const c = text.charCodeAt(i);
      if (
        c === 32 ||
        c === 9 ||
        c === 10 ||
        c === 13 ||
        c === 12 ||
        c === 0 ||
        c === 47 ||
        c === 40 ||
        c === 41 ||
        c === 60 ||
        c === 62 ||
        c === 91 ||
        c === 93 ||
        c === 123 ||
        c === 125 ||
        c === 37
      ) {
        break;
      }
      i++;
    }
    const tok = text.slice(start, i);
    // Skip inline images (BI ... ID ... EI) quickly so binary payload isn't tokenized
    if (tok === 'ID') {
      const eiIdx = text.indexOf('EI', i);
      if (eiIdx >= 0) {
        i = eiIdx + 2;
      } else {
        break;
      }
      continue;
    }
    tokens.push(tok);
  }
  return tokens;
}

interface ImageUsageBounds {
  maxDrawnWidthIn: number;
  maxDrawnHeightIn: number;
}

/**
 * Walks all pages and nested Form XObjects to measure the maximum drawn physical size (in inches)
 * of every Image XObject `PDFRef`, plus collects all XObject refs used as `SMask` / `Mask`.
 */
function collectImageUsageAndMasks(doc: PDFDocument): {
  usageByRef: Map<string, ImageUsageBounds>;
  imageRefs: Map<string, { ref: PDFRef; stream: PDFRawStream; fallbackPageWIn: number; fallbackPageHIn: number }>;
  maskRefs: Set<string>;
} {
  const usageByRef = new Map<string, ImageUsageBounds>();
  const imageRefs = new Map<
    string,
    { ref: PDFRef; stream: PDFRawStream; fallbackPageWIn: number; fallbackPageHIn: number }
  >();
  const maskRefs = new Set<string>();

  const recordUsage = (refKey: string, widthIn: number, heightIn: number) => {
    if (!Number.isFinite(widthIn) || !Number.isFinite(heightIn) || widthIn <= 0 || heightIn <= 0) {
      return;
    }
    const prev = usageByRef.get(refKey);
    if (!prev) {
      usageByRef.set(refKey, { maxDrawnWidthIn: widthIn, maxDrawnHeightIn: heightIn });
    } else {
      if (widthIn > prev.maxDrawnWidthIn) prev.maxDrawnWidthIn = widthIn;
      if (heightIn > prev.maxDrawnHeightIn) prev.maxDrawnHeightIn = heightIn;
    }
  };

  const registerXObjectImage = (
    ref: PDFRef,
    stream: PDFRawStream,
    fallbackPageWIn: number,
    fallbackPageHIn: number
  ) => {
    const key = ref.toString();
    const smask = stream.dict.get(PDFName.of('SMask'));
    if (smask instanceof PDFRef) maskRefs.add(smask.toString());
    const mask = stream.dict.get(PDFName.of('Mask'));
    if (mask instanceof PDFRef) maskRefs.add(mask.toString());

    const existing = imageRefs.get(key);
    if (!existing) {
      imageRefs.set(key, { ref, stream, fallbackPageWIn, fallbackPageHIn });
    } else {
      if (fallbackPageWIn > existing.fallbackPageWIn) existing.fallbackPageWIn = fallbackPageWIn;
      if (fallbackPageHIn > existing.fallbackPageHIn) existing.fallbackPageHIn = fallbackPageHIn;
    }
  };

  const walkResourcesAndStream = (
    contentText: string,
    resourcesDict: PDFDict | null,
    initialCtm: Matrix2D,
    userUnit: number,
    pageWIn: number,
    pageHIn: number,
    visitedForms: Set<string>,
    depth: number
  ) => {
    if (depth > 8) return;

    const xobjDict =
      resourcesDict instanceof PDFDict
        ? resolvePdfObj(doc, resourcesDict.get(PDFName.of('XObject')))
        : null;
    const xobjMap = new Map<string, PDFRef>();

    if (xobjDict instanceof PDFDict) {
      for (const [k, v] of xobjDict.entries()) {
        if (!(v instanceof PDFRef)) continue;
        const nameKey = k.decodeText();
        xobjMap.set(nameKey, v);
        const resolved = resolvePdfObj(doc, v);
        if (resolved instanceof PDFRawStream) {
          const subtype = resolvePdfObj(doc, resolved.dict.get(PDFName.of('Subtype')));
          if (subtype instanceof PDFName && subtype.decodeText() === 'Image') {
            registerXObjectImage(v, resolved, pageWIn, pageHIn);
          }
        }
      }
    }

    if (!contentText || xobjMap.size === 0) return;

    const tokens = tokenizePdfContentOps(contentText);
    const ctmStack: Matrix2D[] = [];
    let ctm: Matrix2D = [...initialCtm];
    const operands: string[] = [];

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok === 'q') {
        if (ctmStack.length < 64) {
          ctmStack.push([...ctm]);
        }
        operands.length = 0;
      } else if (tok === 'Q') {
        const popped = ctmStack.pop();
        if (popped) ctm = popped;
        operands.length = 0;
      } else if (tok === 'cm') {
        if (operands.length >= 6) {
          const n = operands.length;
          const a = parseFloat(operands[n - 6]);
          const b = parseFloat(operands[n - 5]);
          const c = parseFloat(operands[n - 4]);
          const d = parseFloat(operands[n - 3]);
          const e = parseFloat(operands[n - 2]);
          const f = parseFloat(operands[n - 1]);
          if (
            Number.isFinite(a) &&
            Number.isFinite(b) &&
            Number.isFinite(c) &&
            Number.isFinite(d) &&
            Number.isFinite(e) &&
            Number.isFinite(f)
          ) {
            ctm = multiplyMatrix([a, b, c, d, e, f], ctm);
          }
        }
        operands.length = 0;
      } else if (tok === 'Do') {
        const rawName = operands.length > 0 ? operands[operands.length - 1] : '';
        operands.length = 0;
        if (!rawName.startsWith('/')) continue;
        const xName = rawName.slice(1);
        const targetRef = xobjMap.get(xName);
        if (!targetRef) continue;

        const resolved = resolvePdfObj(doc, targetRef);
        if (!(resolved instanceof PDFStream)) continue;
        const subtype = resolvePdfObj(doc, resolved.dict.get(PDFName.of('Subtype')));
        const subtypeName = subtype instanceof PDFName ? subtype.decodeText() : '';

        if (subtypeName === 'Image') {
          const drawnWIn = (Math.hypot(ctm[0], ctm[1]) * userUnit) / 72;
          const drawnHIn = (Math.hypot(ctm[2], ctm[3]) * userUnit) / 72;
          recordUsage(targetRef.toString(), drawnWIn, drawnHIn);
        } else if (subtypeName === 'Form') {
          const formKey = targetRef.toString();
          if (visitedForms.has(formKey)) continue;
          visitedForms.add(formKey);

          let formCtm = ctm;
          const matArr = resolvePdfObj(doc, resolved.dict.get(PDFName.of('Matrix')));
          if (matArr instanceof PDFArray && matArr.size() === 6) {
            const vals: number[] = [];
            for (let m = 0; m < 6; m++) {
              const numObj = resolvePdfObj(doc, matArr.get(m));
              vals.push(numObj instanceof PDFNumber ? numObj.asNumber() : m === 0 || m === 3 ? 1 : 0);
            }
            formCtm = multiplyMatrix(
              [vals[0], vals[1], vals[2], vals[3], vals[4], vals[5]],
              ctm
            );
          }

          const formResObj = resolvePdfObj(doc, resolved.dict.get(PDFName.of('Resources')));
          const formRes = formResObj instanceof PDFDict ? formResObj : resourcesDict;
          const formText = decodeContentStreamText(doc, resolved);
          walkResourcesAndStream(
            formText,
            formRes,
            formCtm,
            userUnit,
            pageWIn,
            pageHIn,
            visitedForms,
            depth + 1
          );
          visitedForms.delete(formKey);
        }
      } else if (
        tok.startsWith('/') ||
        tok === '()' ||
        tok === '<>' ||
        tok === '[' ||
        tok === ']' ||
        tok === '<<' ||
        tok === '>>' ||
        tok === 'true' ||
        tok === 'false' ||
        tok === 'null' ||
        /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(tok)
      ) {
        if (operands.length < 32) {
          operands.push(tok);
        }
      } else {
        // Any other PDF operator clears operand stack
        operands.length = 0;
      }
    }
  };

  const pages = doc.getPages();
  for (const page of pages) {
    const { width: pw, height: ph } = page.getSize();
    const userUnitObj = resolvePdfObj(doc, page.node.get(PDFName.of('UserUnit')));
    const userUnit =
      userUnitObj instanceof PDFNumber && userUnitObj.asNumber() > 0 ? userUnitObj.asNumber() : 1;
    const pageWIn = Math.max(0.5, (pw * userUnit) / 72);
    const pageHIn = Math.max(0.5, (ph * userUnit) / 72);

    const resObj = resolvePdfObj(doc, page.node.get(PDFName.of('Resources')));
    const resDict = resObj instanceof PDFDict ? resObj : null;

    let combinedContent = '';
    const rawContents = page.node.get(PDFName.of('Contents'));
    if (rawContents) {
      const resolvedContents = resolvePdfObj(doc, rawContents);
      if (resolvedContents instanceof PDFArray) {
        const parts: string[] = [];
        for (let i = 0; i < resolvedContents.size(); i++) {
          parts.push(decodeContentStreamText(doc, resolvedContents.get(i)));
        }
        combinedContent = parts.join('\n');
      } else {
        combinedContent = decodeContentStreamText(doc, resolvedContents);
      }
    }

    walkResourcesAndStream(
      combinedContent,
      resDict,
      [1, 0, 0, 1, 0, 0],
      userUnit,
      pageWIn,
      pageHIn,
      new Set<string>(),
      0
    );
  }

  // Also scan any SMask/Mask refs across ALL indirect image objects (even inside nested forms)
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFStream)) continue;
    const subtype = resolvePdfObj(doc, obj.dict.get(PDFName.of('Subtype')));
    if (!(subtype instanceof PDFName) || subtype.decodeText() !== 'Image') continue;
    const smask = obj.dict.get(PDFName.of('SMask'));
    if (smask instanceof PDFRef) maskRefs.add(smask.toString());
    const mask = obj.dict.get(PDFName.of('Mask'));
    if (mask instanceof PDFRef) maskRefs.add(mask.toString());
  }

  return { usageByRef, imageRefs, maskRefs };
}

function getFilterList(doc: PDFDocument, dict: PDFDict): string[] {
  const filterObj = resolvePdfObj(doc, dict.get(PDFName.of('Filter')));
  if (filterObj instanceof PDFName) {
    return [filterObj.decodeText()];
  }
  if (filterObj instanceof PDFArray) {
    const out: string[] = [];
    for (let i = 0; i < filterObj.size(); i++) {
      const item = resolvePdfObj(doc, filterObj.get(i));
      if (item instanceof PDFName) {
        out.push(item.decodeText());
      }
    }
    return out;
  }
  return [];
}

function resolveSimpleColorSpaceComponents(doc: PDFDocument, dict: PDFDict): 1 | 3 | null {
  const csObj = resolvePdfObj(doc, dict.get(PDFName.of('ColorSpace')));
  if (csObj instanceof PDFName) {
    const name = csObj.decodeText();
    if (name === 'DeviceRGB' || name === 'RGB') return 3;
    if (name === 'DeviceGray' || name === 'G') return 1;
    return null;
  }
  if (csObj instanceof PDFArray && csObj.size() >= 1) {
    const first = resolvePdfObj(doc, csObj.get(0));
    if (first instanceof PDFName) {
      const csType = first.decodeText();
      if (csType === 'DeviceRGB') return 3;
      if (csType === 'DeviceGray') return 1;
      if (csType === 'CalRGB') return 3;
      if (csType === 'CalGray') return 1;
      if (csType === 'ICCBased' && csObj.size() >= 2) {
        const iccStream = resolvePdfObj(doc, csObj.get(1));
        if (iccStream instanceof PDFStream) {
          const nObj = resolvePdfObj(doc, iccStream.dict.get(PDFName.of('N')));
          if (nObj instanceof PDFNumber) {
            const n = nObj.asNumber();
            if (n === 1 || n === 3) return n;
          }
        }
      }
    }
  }
  return null;
}

function hasCustomDecodeArray(doc: PDFDocument, dict: PDFDict, components: number): boolean {
  const decodeObj = resolvePdfObj(doc, dict.get(PDFName.of('Decode')));
  if (!(decodeObj instanceof PDFArray)) return false;
  if (decodeObj.size() !== components * 2) return true;
  for (let i = 0; i < components; i++) {
    const lo = resolvePdfObj(doc, decodeObj.get(i * 2));
    const hi = resolvePdfObj(doc, decodeObj.get(i * 2 + 1));
    if (
      !(lo instanceof PDFNumber) ||
      !(hi instanceof PDFNumber) ||
      lo.asNumber() !== 0 ||
      hi.asNumber() !== 1
    ) {
      return true;
    }
  }
  return false;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function applyPdfPredictorDecode(
  raw: Uint8Array,
  width: number,
  height: number,
  colors: number,
  predictor: number
): Uint8Array | null {
  const rowBytes = width * colors;
  if (predictor <= 1) {
    return raw.byteLength === rowBytes * height ? raw : null;
  }

  // TIFF Predictor 2 (horizontal differencing, 8 bpc)
  if (predictor === 2) {
    if (raw.byteLength !== rowBytes * height) return null;
    const out = new Uint8Array(raw.byteLength);
    for (let y = 0; y < height; y++) {
      const rowOff = y * rowBytes;
      for (let x = 0; x < rowBytes; x++) {
        const left = x >= colors ? out[rowOff + x - colors] : 0;
        out[rowOff + x] = (raw[rowOff + x] + left) & 0xff;
      }
    }
    return out;
  }

  // PNG Predictors 10..15 (1 filter byte + rowBytes per scanline)
  if (predictor >= 10 && predictor <= 15) {
    const stride = rowBytes + 1;
    if (raw.byteLength < stride * height) return null;
    const out = new Uint8Array(rowBytes * height);
    for (let y = 0; y < height; y++) {
      const inOff = y * stride;
      const filterType = raw[inOff];
      const outOff = y * rowBytes;
      const prevOff = (y - 1) * rowBytes;

      for (let x = 0; x < rowBytes; x++) {
        const val = raw[inOff + 1 + x];
        const a = x >= colors ? out[outOff + x - colors] : 0;
        const b = y > 0 ? out[prevOff + x] : 0;
        const c = y > 0 && x >= colors ? out[prevOff + x - colors] : 0;

        let decoded: number;
        switch (filterType) {
          case 0:
            decoded = val;
            break;
          case 1:
            decoded = (val + a) & 0xff;
            break;
          case 2:
            decoded = (val + b) & 0xff;
            break;
          case 3:
            decoded = (val + ((a + b) >> 1)) & 0xff;
            break;
          case 4:
            decoded = (val + paethPredictor(a, b, c)) & 0xff;
            break;
          default:
            return null;
        }
        out[outOff + x] = decoded;
      }
    }
    return out;
  }

  return null;
}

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
  // Case 1: Pure JPEG (/DCTDecode)
  if (filters.length === 1 && (filters[0] === 'DCTDecode' || filters[0] === 'DCT')) {
    return decodeJpegBytesToCanvas(stream.getContents(), width, height);
  }

  // Case 2: Flate-wrapped JPEG ([/FlateDecode /DCTDecode])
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

  // Case 3: Uncompressed or FlateDecode / LZWDecode / RunLengthDecode raw pixel buffer
  const allowedRawFilters = new Set(['FlateDecode', 'LZWDecode', 'RunLengthDecode', 'ASCII85Decode', 'ASCIIHexDecode']);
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

function computePdfSizeBreakdown(
  doc: PDFDocument,
  totalSavedBytes?: number
): PdfSizeBreakdown {
  const pageContentRefs = new Set<string>();
  const fontStreamRefs = new Set<string>();
  const maskRefs = new Set<string>();

  // 1. Collect all page /Contents stream refs
  const pages = doc.getPages();
  for (const page of pages) {
    const rawContents = page.node.get(PDFName.of('Contents'));
    if (!rawContents) continue;
    if (rawContents instanceof PDFRef) {
      const resolved = doc.context.lookup(rawContents);
      if (resolved instanceof PDFArray) {
        for (let i = 0; i < resolved.size(); i++) {
          const entry = resolved.get(i);
          if (entry instanceof PDFRef) pageContentRefs.add(entry.toString());
        }
      } else {
        pageContentRefs.add(rawContents.toString());
      }
    } else if (rawContents instanceof PDFArray) {
      for (let i = 0; i < rawContents.size(); i++) {
        const entry = rawContents.get(i);
        if (entry instanceof PDFRef) pageContentRefs.add(entry.toString());
      }
    }
  }

  // 2. Collect embedded font stream refs (/FontFile, /FontFile2, /FontFile3) and image mask refs
  const fontKeys = [PDFName.of('FontFile'), PDFName.of('FontFile2'), PDFName.of('FontFile3')];
  const allObjects = doc.context.enumerateIndirectObjects();

  const scanDictForFontRefs = (dict: PDFDict) => {
    for (const key of fontKeys) {
      const val = dict.get(key);
      if (val instanceof PDFRef) {
        fontStreamRefs.add(val.toString());
      }
    }
    const fontDesc = dict.get(PDFName.of('FontDescriptor'));
    if (fontDesc instanceof PDFDict) {
      for (const key of fontKeys) {
        const val = fontDesc.get(key);
        if (val instanceof PDFRef) {
          fontStreamRefs.add(val.toString());
        }
      }
    }
  };

  for (const [, obj] of allObjects) {
    if (obj instanceof PDFDict) {
      scanDictForFontRefs(obj);
    } else if (obj instanceof PDFStream) {
      scanDictForFontRefs(obj.dict);
      const subtype = resolvePdfObj(doc, obj.dict.get(PDFName.of('Subtype')));
      if (subtype instanceof PDFName && subtype.decodeText() === 'Image') {
        const smask = obj.dict.get(PDFName.of('SMask'));
        if (smask instanceof PDFRef) maskRefs.add(smask.toString());
        const mask = obj.dict.get(PDFName.of('Mask'));
        if (mask instanceof PDFRef) maskRefs.add(mask.toString());
      }
    }
  }

  // 3. Sum stream byte sizes by category across all remaining indirect objects
  let vectorAndContentBytes = 0;
  let imageBytesTotal = 0;
  let skippedImageCount = 0;
  let skippedImageBytes = 0;
  let fontBytes = 0;
  let otherStreamBytes = 0;

  for (const [ref, obj] of allObjects) {
    if (!(obj instanceof PDFStream)) continue;
    const streamLen = obj.getContents().byteLength;
    const refKey = ref.toString();

    if (pageContentRefs.has(refKey)) {
      vectorAndContentBytes += streamLen;
      continue;
    }

    const subtype = resolvePdfObj(doc, obj.dict.get(PDFName.of('Subtype')));
    const subtypeName = subtype instanceof PDFName ? subtype.decodeText() : '';

    if (subtypeName === 'Form') {
      vectorAndContentBytes += streamLen;
      continue;
    }

    if (subtypeName === 'Image') {
      imageBytesTotal += streamLen;

      const smaskInData = resolvePdfObj(doc, obj.dict.get(PDFName.of('SMaskInData')));
      const imageMask = resolvePdfObj(doc, obj.dict.get(PDFName.of('ImageMask')));
      const isMaskOrTransparent =
        maskRefs.has(refKey) ||
        obj.dict.has(PDFName.of('SMask')) ||
        obj.dict.has(PDFName.of('Mask')) ||
        (smaskInData instanceof PDFNumber && smaskInData.asNumber() > 0) ||
        imageMask === PDFBool.True ||
        (imageMask instanceof PDFBool && imageMask.asBoolean());

      const bpcObj = resolvePdfObj(doc, obj.dict.get(PDFName.of('BitsPerComponent')));
      const bpc = bpcObj instanceof PDFNumber ? bpcObj.asNumber() : 8;
      const isNon8Bit = bpc !== 8;

      const csObj = resolvePdfObj(doc, obj.dict.get(PDFName.of('ColorSpace')));
      const csName =
        csObj instanceof PDFName
          ? csObj.decodeText()
          : csObj instanceof PDFArray && csObj.size() > 0
          ? (() => {
              const first = resolvePdfObj(doc, csObj.get(0));
              return first instanceof PDFName ? first.decodeText() : '';
            })()
          : '';
      const isUnsupportedColorSpace =
        csName === 'DeviceCMYK' ||
        csName === 'CMYK' ||
        csName === 'Indexed' ||
        csName === 'I' ||
        resolveSimpleColorSpaceComponents(doc, obj.dict) === null;

      const filters = getFilterList(doc, obj.dict);
      const hasJpxDecode = filters.some(
        (f) => f === 'JPXDecode' || f === 'JBIG2Decode' || f === 'CCITTFaxDecode' || f === 'CCF'
      );

      if (isMaskOrTransparent || isNon8Bit || isUnsupportedColorSpace || hasJpxDecode) {
        skippedImageCount += 1;
        skippedImageBytes += streamLen;
      }
      continue;
    }

    if (
      fontStreamRefs.has(refKey) ||
      subtypeName === 'Type1C' ||
      subtypeName === 'CIDFontType0C' ||
      subtypeName === 'OpenType'
    ) {
      fontBytes += streamLen;
      continue;
    }

    otherStreamBytes += streamLen;
  }

  const accountedBytes = vectorAndContentBytes + imageBytesTotal + fontBytes;
  const otherBytes =
    typeof totalSavedBytes === 'number'
      ? Math.max(otherStreamBytes, totalSavedBytes - accountedBytes)
      : otherStreamBytes;

  return {
    vectorAndContentBytes,
    imageBytesTotal,
    skippedImageCount,
    skippedImageBytes,
    fontBytes,
    otherBytes,
  };
}

/**
 * Compresses a PDF document from its original working bytes according to the selected level:
 * - `'lossless'`: Flattens annotations & form fields, strips `.hez` project data, strips embedded
 *   page thumbnails & private app data, optionally removes embedded attachments, and saves with
 *   `useObjectStreams: true` (0% visual quality loss).
 * - `'basic'`: Everything in `'lossless'` + downsamples raster image XObjects above 190 ppi to 175 ppi
 *   and re-encodes as High-quality JPEG (`0.82`).
 * - `'strong'`: Everything in `'lossless'` + downsamples raster image XObjects above 150 ppi to 125 ppi
 *   and re-encodes as Medium JPEG (`0.70`), optional grayscale pass, plus strips bookmarks,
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
  await yieldToMainThread();
  throwIfAborted(signal);

  // 1. Ensure base bytes are loadable and flatten any editable HezPDF annotations permanently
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

  // 2. Audit embedded attachments & .hez payload before stripping
  const preAudit = inspectDocAttachmentsAndHez(pdfDoc);
  const metadataRemoved: string[] = [];

  // Flatten native forms & interactive annotations, strip .hez project data, attachments & bloat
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

  // 3. Raster image downsampling & re-encoding for 'basic' and 'strong'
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

      // Mandatory Safeguard: Never touch alpha masks or images with transparency (SMask / Mask / ImageMask)
      if (maskRefs.has(refKey)) continue;
      if (stream.dict.has(PDFName.of('SMask')) || stream.dict.has(PDFName.of('Mask'))) {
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

      const wObj = resolvePdfObj(pdfDoc, stream.dict.get(PDFName.of('Width')));
      const hObj = resolvePdfObj(pdfDoc, stream.dict.get(PDFName.of('Height')));
      if (!(wObj instanceof PDFNumber) || !(hObj instanceof PDFNumber)) continue;
      const width = Math.floor(wObj.asNumber());
      const height = Math.floor(hObj.asNumber());
      if (width < 32 || height < 32) continue;

      const bpcObj = resolvePdfObj(pdfDoc, stream.dict.get(PDFName.of('BitsPerComponent')));
      const bpc = bpcObj instanceof PDFNumber ? bpcObj.asNumber() : 8;
      // Skip 1-bit monochrome (CCITT/JBIG2) & sub-8-bit images
      if (bpc !== 8) continue;

      const origByteLength = stream.getContents().byteLength;
      if (origByteLength < 2048) continue;

      const components = resolveSimpleColorSpaceComponents(pdfDoc, stream.dict);
      if (!components) continue;
      if (hasCustomDecodeArray(pdfDoc, stream.dict, components)) continue;

      const filters = getFilterList(pdfDoc, stream.dict);
      const isAlreadyJpeg =
        filters.length === 1 && (filters[0] === 'DCTDecode' || filters[0] === 'DCT');

      // Compute effective PPI using maximum drawn size across all page/form placements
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
        level === 'strong' && isAlreadyJpeg && origByteLength >= 65536;

      imagesEvaluated += 1;

      if (
        !needsDownsample &&
        !isLosslessPhoto &&
        !shouldReencodeForGrayscale &&
        !shouldReencodeStrongJpeg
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

      // Mandatory Safeguard: Only replace image stream if re-encoded bytes are at least 10% smaller
      if (reencodedJpeg && reencodedJpeg.byteLength <= origByteLength * 0.9) {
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

  // 4. Garbage-collect orphaned indirect objects before writing object streams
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
    originalSize,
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
