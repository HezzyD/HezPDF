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

export type PdfCompressionLevel = 'lossless' | 'basic' | 'strong';

export interface PdfSizeBreakdown {
  vectorAndContentBytes: number;
  imageBytesTotal: number;
  skippedImageCount: number;
  skippedImageBytes: number;
  skippedImageReasons: Record<string, { count: number; bytes: number }>;
  fontBytes: number;
  otherBytes: number;
  otherTopCategories: Array<{ label: string; count: number; bytes: number }>;
}

// Keep in sync with src/utils/hezProject.ts (defined here to avoid circular imports & keep worker self-contained)
export const CORE_HEZ_CATALOG_KEY = 'HezProject';
export const CORE_HEZ_OVERLAY_KEY = 'HezOverlay';
export const CORE_HEZ_PROJECT_FILENAME = 'hezpdf-project.hez';
export const CORE_HEZ_ORIGINALS_PDF_FILENAME = 'hezpdf-originals.pdf';

export function resolvePdfObj(doc: PDFDocument, value: unknown): unknown {
  let curr = value;
  let guard = 0;
  while (curr instanceof PDFRef && guard < 12) {
    curr = doc.context.lookup(curr);
    guard++;
  }
  return curr;
}

export function decodePdfStringObj(obj: unknown): string {
  if (obj instanceof PDFString || obj instanceof PDFHexString) {
    return obj.decodeText();
  }
  if (obj instanceof PDFName) {
    return obj.decodeText();
  }
  return '';
}

export function isHezManagedAttachmentName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return (
    lower === CORE_HEZ_PROJECT_FILENAME ||
    lower === 'project.hez' ||
    lower.endsWith('.hez') ||
    lower === CORE_HEZ_ORIGINALS_PDF_FILENAME ||
    lower === 'hez_originals.pdf'
  );
}

export function getFileSpecName(doc: PDFDocument, fileSpec: PDFDict): string {
  const uf = decodePdfStringObj(resolvePdfObj(doc, fileSpec.get(PDFName.of('UF'))));
  if (uf) return uf;
  return decodePdfStringObj(resolvePdfObj(doc, fileSpec.get(PDFName.of('F'))));
}

export function getFileSpecEmbeddedSize(doc: PDFDocument, fileSpec: PDFDict): number {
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

export function stripEmbeddedAttachments(doc: PDFDocument, removeUserAttachments: boolean): void {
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
        if (resolvedItem instanceof PDFDict && shouldRemove('', resolvedItem)) {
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

export interface DocAttachmentAndHezAudit {
  hezProjectBytes: number;
  hasHezData: boolean;
  userAttachmentsCount: number;
  userAttachmentsBytes: number;
}

export function inspectDocAttachmentsAndHez(doc: PDFDocument): DocAttachmentAndHezAudit {
  const seenSpecRefs = new Set<string>();
  const seenSpecDicts = new Set<PDFDict>();
  let hezProjectBytes = 0;
  let hasHezData = doc.catalog.has(PDFName.of(CORE_HEZ_CATALOG_KEY));
  let userAttachmentsCount = 0;
  let userAttachmentsBytes = 0;

  // Measure the /HezProject catalog stream byte length directly (not just legacy embedded .hez files)
  const catalogHezRaw = doc.catalog.get(PDFName.of(CORE_HEZ_CATALOG_KEY));
  if (catalogHezRaw) {
    hasHezData = true;
    const catalogHezObj = resolvePdfObj(doc, catalogHezRaw);
    if (catalogHezObj instanceof PDFStream) {
      hezProjectBytes += catalogHezObj.getContents().byteLength;
    }
  }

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

export function stripHezProjectMetadata(doc: PDFDocument): boolean {
  let strippedAny = false;
  if (doc.catalog.has(PDFName.of(CORE_HEZ_CATALOG_KEY))) {
    doc.catalog.delete(PDFName.of(CORE_HEZ_CATALOG_KEY));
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
        if (stream instanceof PDFStream && stream.dict.has(PDFName.of(CORE_HEZ_OVERLAY_KEY))) {
          stream.dict.delete(PDFName.of(CORE_HEZ_OVERLAY_KEY));
          strippedAny = true;
        }
      }
    } else if (resolved instanceof PDFStream && resolved.dict.has(PDFName.of(CORE_HEZ_OVERLAY_KEY))) {
      resolved.dict.delete(PDFName.of(CORE_HEZ_OVERLAY_KEY));
      strippedAny = true;
    }
  }
  return strippedAny;
}

export function flattenNativeFormsAndAnnotations(doc: PDFDocument, removeAttachments: boolean): boolean {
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

export function stripStructuralBloat(doc: PDFDocument, level: PdfCompressionLevel): string[] {
  let strippedThumbnails = false;
  let strippedPrivateAppData = false;
  let strippedBookmarks = false;
  let strippedTags = false;
  let strippedDocInfoXmp = false;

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
    if (doc.catalog.has(PDFName.of('Outlines'))) {
      doc.catalog.delete(PDFName.of('Outlines'));
      strippedBookmarks = true;
    }
    const pageMode = resolvePdfObj(doc, doc.catalog.get(PDFName.of('PageMode')));
    if (pageMode instanceof PDFName && pageMode.decodeText() === 'UseOutlines') {
      doc.catalog.delete(PDFName.of('PageMode'));
      strippedBookmarks = true;
    }

    if (doc.catalog.has(PDFName.of('StructTreeRoot'))) {
      doc.catalog.delete(PDFName.of('StructTreeRoot'));
      strippedTags = true;
    }
    if (doc.catalog.has(PDFName.of('MarkInfo'))) {
      doc.catalog.delete(PDFName.of('MarkInfo'));
      strippedTags = true;
    }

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

// =========================================================================
// ICC PROFILE DEDUPLICATION (LOSSLESS) & RGB/GRAY ICC STRIPPING (BASIC/STRONG)
// =========================================================================

function hashByteArrayFast(bytes: Uint8Array): string {
  // Dual 32-bit FNV-1a + DJB2 hash combined with byteLength (always verified byte-for-byte)
  let h1 = 0x811c9dc5;
  let h2 = 5381;
  for (let i = 0; i < bytes.byteLength; i++) {
    const b = bytes[i];
    h1 ^= b;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 = (((h2 << 5) + h2) ^ b) >>> 0;
  }
  return `${bytes.byteLength}:${h1.toString(16)}:${h2.toString(16)}`;
}

function areBytesIdentical(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Scans all `ICCBased` color space arrays across the PDF, hashes each ICC profile stream's
 * raw bytes, and rewrites duplicate `ICCBased` references to point to a single canonical `PDFRef`
 * so `pruneUnreferencedObjects(doc)` reclaims every duplicate copy with 0% visual loss.
 */
export function deduplicateIccProfiles(doc: PDFDocument): {
  removedCount: number;
  savedBytes: number;
} {
  const canonicalBuckets = new Map<string, Array<{ ref: PDFRef; bytes: Uint8Array }>>();
  const duplicateBytesByOldRef = new Map<string, number>();
  const visitedContainers = new Set<PDFObject>();

  const processIccBasedArray = (arr: PDFArray) => {
    if (arr.size() < 2) return;
    const first = resolvePdfObj(doc, arr.get(0));
    if (!(first instanceof PDFName) || first.decodeText() !== 'ICCBased') return;

    const second = arr.get(1);
    if (!(second instanceof PDFRef)) return;

    const stream = doc.context.lookup(second);
    if (!(stream instanceof PDFStream)) return;

    const rawBytes = stream.getContents();
    if (rawBytes.byteLength === 0) return;

    const hashKey = hashByteArrayFast(rawBytes);
    let bucket = canonicalBuckets.get(hashKey);
    if (!bucket) {
      bucket = [];
      canonicalBuckets.set(hashKey, bucket);
    }

    let canonicalRef: PDFRef | null = null;
    for (const entry of bucket) {
      if (areBytesIdentical(entry.bytes, rawBytes)) {
        canonicalRef = entry.ref;
        break;
      }
    }

    if (!canonicalRef) {
      bucket.push({ ref: second, bytes: rawBytes });
      return;
    }

    const oldKey = second.toString();
    if (oldKey !== canonicalRef.toString()) {
      arr.set(1, canonicalRef);
      if (!duplicateBytesByOldRef.has(oldKey)) {
        duplicateBytesByOldRef.set(oldKey, rawBytes.byteLength);
      }
    }
  };

  const walkObj = (obj: unknown) => {
    if (!obj || obj instanceof PDFRef) return;
    if (obj instanceof PDFArray) {
      if (visitedContainers.has(obj)) return;
      visitedContainers.add(obj);
      processIccBasedArray(obj);
      for (let i = 0; i < obj.size(); i++) {
        walkObj(obj.get(i));
      }
    } else if (obj instanceof PDFDict) {
      if (visitedContainers.has(obj)) return;
      visitedContainers.add(obj);
      for (const [, val] of obj.entries()) {
        walkObj(val);
      }
    } else if (obj instanceof PDFStream) {
      if (visitedContainers.has(obj)) return;
      visitedContainers.add(obj);
      walkObj(obj.dict);
    }
  };

  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    walkObj(obj);
  }

  let savedBytes = 0;
  for (const bytes of duplicateBytesByOldRef.values()) {
    savedBytes += bytes;
  }

  return {
    removedCount: duplicateBytesByOldRef.size,
    savedBytes,
  };
}

/**
 * In `'basic'` and `'strong'` compression modes, replaces `ICCBased` color spaces whose profile
 * stream has `/N 3` or `/N 1` with `DeviceRGB` or `DeviceGray` (leaving 4-channel CMYK profiles untouched).
 */
export function stripRgbAndGrayIccColorSpaces(doc: PDFDocument): {
  replacedCount: number;
  strippedProfileCount: number;
} {
  const getSimpleIccReplacement = (val: unknown): PDFName | null => {
    const resolved = resolvePdfObj(doc, val);
    if (!(resolved instanceof PDFArray) || resolved.size() < 2) return null;
    const first = resolvePdfObj(doc, resolved.get(0));
    if (!(first instanceof PDFName) || first.decodeText() !== 'ICCBased') return null;

    const profileStream = resolvePdfObj(doc, resolved.get(1));
    if (!(profileStream instanceof PDFStream)) return null;
    const nObj = resolvePdfObj(doc, profileStream.dict.get(PDFName.of('N')));
    if (!(nObj instanceof PDFNumber)) return null;
    const n = nObj.asNumber();
    if (n === 3) return PDFName.of('DeviceRGB');
    if (n === 1) return PDFName.of('DeviceGray');
    // Leave 4-channel CMYK and any other profiles untouched
    return null;
  };

  const getIccProfileRefKey = (val: unknown): string | null => {
    const resolved = resolvePdfObj(doc, val);
    if (!(resolved instanceof PDFArray) || resolved.size() < 2) return null;
    const second = resolved.get(1);
    return second instanceof PDFRef ? second.toString() : null;
  };

  const visited = new Set<PDFObject>();
  const strippedProfileRefs = new Set<string>();
  let replacedCount = 0;

  const walk = (obj: unknown) => {
    if (!obj || obj instanceof PDFRef) return;
    if (obj instanceof PDFStream) {
      if (visited.has(obj)) return;
      visited.add(obj);
      walk(obj.dict);
      return;
    }
    if (obj instanceof PDFDict) {
      if (visited.has(obj)) return;
      visited.add(obj);
      const entries = obj.entries();
      for (const [key, val] of entries) {
        const replacement = getSimpleIccReplacement(val);
        if (replacement) {
          const refKey = getIccProfileRefKey(val);
          if (refKey) strippedProfileRefs.add(refKey);
          const keyName = key.decodeText();
          // PDF spec forbids DefaultRGB -> DeviceRGB / DefaultGray -> DeviceGray; delete default alias cleanly
          if (keyName === 'DefaultRGB' || keyName === 'DefaultGray') {
            obj.delete(key);
          } else {
            obj.set(key, replacement);
          }
          replacedCount += 1;
        } else {
          walk(val);
        }
      }
      return;
    }
    if (obj instanceof PDFArray) {
      if (visited.has(obj)) return;
      visited.add(obj);
      for (let i = 0; i < obj.size(); i++) {
        const elem = obj.get(i);
        const replacement = getSimpleIccReplacement(elem);
        if (replacement) {
          const refKey = getIccProfileRefKey(elem);
          if (refKey) strippedProfileRefs.add(refKey);
          obj.set(i, replacement);
          replacedCount += 1;
        } else {
          walk(elem);
        }
      }
    }
  };

  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    walk(obj);
  }

  return {
    replacedCount,
    strippedProfileCount: strippedProfileRefs.size,
  };
}

/**
 * Traverses all indirect objects reachable from the PDF trailer (`Root`, `Info`, `Encrypt`, `ID`)
 * and deletes any unreachable orphaned objects from `pdfDoc.context`.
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
// RASTER IMAGE XOBJECT INSPECTION, CTM PPI COMPUTATION & SMASK HELPERS
// =========================================================================

type Matrix2D = [number, number, number, number, number, number];

function multiplyMatrix(m1: Matrix2D, m2: Matrix2D): Matrix2D {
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
    if (ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 12 || ch === 0) {
      i++;
      continue;
    }
    if (ch === 37) {
      while (i < len && text.charCodeAt(i) !== 10 && text.charCodeAt(i) !== 13) i++;
      continue;
    }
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
    if (ch === 91 || ch === 93) {
      tokens.push(text[i]);
      i++;
      continue;
    }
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

export interface ImageUsageBounds {
  maxDrawnWidthIn: number;
  maxDrawnHeightIn: number;
}

export function collectImageUsageAndMasks(doc: PDFDocument): {
  usageByRef: Map<string, ImageUsageBounds>;
  imageRefs: Map<
    string,
    { ref: PDFRef; stream: PDFRawStream; fallbackPageWIn: number; fallbackPageHIn: number }
  >;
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

export function getFilterList(doc: PDFDocument, dict: PDFDict): string[] {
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

export function isSupportedImageFilterList(filters: string[]): boolean {
  const isPureJpeg = filters.length === 1 && (filters[0] === 'DCTDecode' || filters[0] === 'DCT');
  const isFlateJpeg =
    filters.length === 2 &&
    (filters[0] === 'FlateDecode' || filters[0] === 'Fl') &&
    (filters[1] === 'DCTDecode' || filters[1] === 'DCT');
  const allowedRawFilters = new Set([
    'FlateDecode',
    'LZWDecode',
    'RunLengthDecode',
    'ASCII85Decode',
    'ASCIIHexDecode',
  ]);
  const isSupportedRaw = filters.length === 0 || filters.every((f) => allowedRawFilters.has(f));
  return isPureJpeg || isFlateJpeg || isSupportedRaw;
}

export function resolveSimpleColorSpaceComponents(doc: PDFDocument, dict: PDFDict): 1 | 3 | null {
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

export function hasCustomDecodeArray(doc: PDFDocument, dict: PDFDict, components: number): boolean {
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

export interface EligibleSmaskInfo {
  ref: PDFRef | null;
  stream: PDFRawStream;
  width: number;
  height: number;
  filters: string[];
  origBytes: number;
}

/**
 * Inspects an image's `/SMask` entry. Returns `null` if no `/SMask` exists, `'ineligible'` if the
 * `/SMask` cannot be safely resampled (e.g. non-8-bit, custom Decode, JPXDecode), or `EligibleSmaskInfo`
 * when it is an eligible 8-bit `DeviceGray` soft mask.
 */
export function inspectPairedSmask(
  doc: PDFDocument,
  imageStream: PDFStream
): EligibleSmaskInfo | 'ineligible' | null {
  const rawSmask = imageStream.dict.get(PDFName.of('SMask'));
  if (!rawSmask) return null;

  const resolved = resolvePdfObj(doc, rawSmask);
  if (!(resolved instanceof PDFRawStream)) return 'ineligible';

  const wObj = resolvePdfObj(doc, resolved.dict.get(PDFName.of('Width')));
  const hObj = resolvePdfObj(doc, resolved.dict.get(PDFName.of('Height')));
  if (!(wObj instanceof PDFNumber) || !(hObj instanceof PDFNumber)) return 'ineligible';
  const width = Math.floor(wObj.asNumber());
  const height = Math.floor(hObj.asNumber());
  if (width < 1 || height < 1) return 'ineligible';

  const bpcObj = resolvePdfObj(doc, resolved.dict.get(PDFName.of('BitsPerComponent')));
  const bpc = bpcObj instanceof PDFNumber ? bpcObj.asNumber() : 8;
  if (bpc !== 8) return 'ineligible';

  // Per PDF spec SMask ColorSpace is DeviceGray (if omitted, treat as DeviceGray; if present, verify 1-component)
  if (resolved.dict.has(PDFName.of('ColorSpace'))) {
    const comps = resolveSimpleColorSpaceComponents(doc, resolved.dict);
    if (comps !== 1) return 'ineligible';
  }

  if (hasCustomDecodeArray(doc, resolved.dict, 1)) return 'ineligible';

  const filters = getFilterList(doc, resolved.dict);
  if (
    filters.some(
      (f) => f === 'JPXDecode' || f === 'JBIG2Decode' || f === 'CCITTFaxDecode' || f === 'CCF'
    )
  ) {
    return 'ineligible';
  }
  if (!isSupportedImageFilterList(filters)) return 'ineligible';

  return {
    ref: rawSmask instanceof PDFRef ? rawSmask : null,
    stream: resolved,
    width,
    height,
    filters,
    origBytes: resolved.getContents().byteLength,
  };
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

export function applyPdfPredictorDecode(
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

// =========================================================================
// PURE-TS 1-CHANNEL BASELINE GRAYSCALE JPEG ENCODER (SPEC-COMPLIANT DeviceGray /SMask)
// =========================================================================

const JPEG_ZIGZAG = new Uint8Array([
  0, 1, 8, 16, 9, 2, 3, 10,
  17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34,
  27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36,
  29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46,
  53, 60, 61, 54, 47, 55, 62, 63,
]);

const STD_LUMA_QUANT = new Uint8Array([
  16, 11, 10, 16, 24, 40, 51, 61,
  12, 12, 14, 19, 26, 58, 60, 55,
  14, 13, 16, 24, 40, 57, 69, 56,
  14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77,
  24, 35, 55, 64, 81, 104, 113, 92,
  49, 64, 78, 87, 103, 121, 120, 101,
  72, 92, 95, 98, 112, 100, 103, 99,
]);

const STD_DC_LUMA_NRCODES = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const STD_DC_LUMA_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

const STD_AC_LUMA_NRCODES = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 125];
const STD_AC_LUMA_VALUES = [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
  0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
  0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
  0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
  0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
  0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
  0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
  0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
  0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
  0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa,
];

function buildHuffmanTable(
  nrCodes: number[],
  values: number[]
): { codes: Uint32Array; lengths: Uint8Array } {
  const codes = new Uint32Array(256);
  const lengths = new Uint8Array(256);
  let code = 0;
  let valIdx = 0;
  for (let bitLen = 1; bitLen <= 16; bitLen++) {
    const count = nrCodes[bitLen - 1];
    for (let j = 0; j < count; j++) {
      const sym = values[valIdx++];
      codes[sym] = code;
      lengths[sym] = bitLen;
      code++;
    }
    code <<= 1;
  }
  return { codes, lengths };
}

const DC_LUMA_HUFF = buildHuffmanTable(STD_DC_LUMA_NRCODES, STD_DC_LUMA_VALUES);
const AC_LUMA_HUFF = buildHuffmanTable(STD_AC_LUMA_NRCODES, STD_AC_LUMA_VALUES);

const DCT_COS = (() => {
  const table = new Float64Array(64);
  const invSqrt2 = 1 / Math.SQRT2;
  for (let u = 0; u < 8; u++) {
    const alpha = u === 0 ? invSqrt2 * 0.5 : 0.5;
    for (let x = 0; x < 8; x++) {
      table[u * 8 + x] = alpha * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
    }
  }
  return table;
})();

/**
 * Encodes an 8-bit single-channel grayscale image (`width * height` bytes) into a genuine
 * 1-component baseline JPEG (`SOF0 Nf=1`) suitable for PDF `/ColorSpace /DeviceGray /Filter /DCTDecode`.
 */
export function encodeGrayscaleJpeg(
  grayPixels: Uint8Array,
  width: number,
  height: number,
  quality01: number
): Uint8Array {
  const q = Math.max(1, Math.min(100, Math.round(quality01 * 100)));
  const scale = q < 50 ? Math.floor(5000 / q) : 200 - q * 2;

  const qNatural = new Uint8Array(64);
  for (let i = 0; i < 64; i++) {
    qNatural[i] = Math.max(1, Math.min(255, Math.floor((STD_LUMA_QUANT[i] * scale + 50) / 100)));
  }

  let capacity = Math.max(1024, Math.floor(width * height * 0.6) + 512);
  let out = new Uint8Array(capacity);
  let pos = 0;

  const ensureCapacity = (extra: number) => {
    if (pos + extra <= capacity) return;
    while (pos + extra > capacity) capacity *= 2;
    const grown = new Uint8Array(capacity);
    grown.set(out.subarray(0, pos));
    out = grown;
  };

  const writeByte = (b: number) => {
    if (pos >= capacity) ensureCapacity(256);
    out[pos++] = b & 0xff;
  };
  const writeWord = (w: number) => {
    writeByte((w >> 8) & 0xff);
    writeByte(w & 0xff);
  };

  // SOI
  writeWord(0xffd8);

  // DQT (table 0, 8-bit precision, values in zigzag order)
  writeWord(0xffdb);
  writeWord(67);
  writeByte(0x00);
  for (let k = 0; k < 64; k++) {
    writeByte(qNatural[JPEG_ZIGZAG[k]]);
  }

  // SOF0 (Baseline DCT, 8-bit, 1 component grayscale)
  writeWord(0xffc0);
  writeWord(11);
  writeByte(8);
  writeWord(height);
  writeWord(width);
  writeByte(1); // Nf = 1
  writeByte(1); // Component ID 1
  writeByte(0x11); // 1x1 sampling
  writeByte(0); // Quantization table 0

  // DHT DC Luminance (class 0, id 0)
  writeWord(0xffc4);
  writeWord(2 + 1 + 16 + STD_DC_LUMA_VALUES.length);
  writeByte(0x00);
  for (let i = 0; i < 16; i++) writeByte(STD_DC_LUMA_NRCODES[i]);
  for (let i = 0; i < STD_DC_LUMA_VALUES.length; i++) writeByte(STD_DC_LUMA_VALUES[i]);

  // DHT AC Luminance (class 1, id 0)
  writeWord(0xffc4);
  writeWord(2 + 1 + 16 + STD_AC_LUMA_VALUES.length);
  writeByte(0x10);
  for (let i = 0; i < 16; i++) writeByte(STD_AC_LUMA_NRCODES[i]);
  for (let i = 0; i < STD_AC_LUMA_VALUES.length; i++) writeByte(STD_AC_LUMA_VALUES[i]);

  // SOS (1 component)
  writeWord(0xffda);
  writeWord(8);
  writeByte(1); // Ns = 1
  writeByte(1); // Component ID 1
  writeByte(0x00); // DC table 0, AC table 0
  writeByte(0); // Ss
  writeByte(63); // Se
  writeByte(0); // Ah/Al

  let bitBuf = 0;
  let bitCount = 0;

  const writeBits = (bits: number, len: number) => {
    bitBuf = (bitBuf << len) | (bits & ((1 << len) - 1));
    bitCount += len;
    while (bitCount >= 8) {
      bitCount -= 8;
      const byteVal = (bitBuf >> bitCount) & 0xff;
      writeByte(byteVal);
      if (byteVal === 0xff) {
        writeByte(0x00); // JPEG byte stuffing
      }
    }
  };

  const categoryAndBits = (val: number): [number, number] => {
    const absVal = val < 0 ? -val : val;
    let cat = 0;
    let tmp = absVal;
    while (tmp > 0) {
      cat++;
      tmp >>= 1;
    }
    const bits = val < 0 ? val + ((1 << cat) - 1) : val;
    return [cat, bits];
  };

  const block = new Float64Array(64);
  const tmpRow = new Float64Array(64);
  const dct = new Float64Array(64);
  const zz = new Int32Array(64);

  let prevDc = 0;

  for (let by = 0; by < height; by += 8) {
    for (let bx = 0; bx < width; bx += 8) {
      // Load 8x8 block (clamp border pixels) and level-shift by -128
      for (let r = 0; r < 8; r++) {
        const sy = by + r < height ? by + r : height - 1;
        const rowOff = sy * width;
        const dstOff = r * 8;
        for (let c = 0; c < 8; c++) {
          const sx = bx + c < width ? bx + c : width - 1;
          block[dstOff + c] = grayPixels[rowOff + sx] - 128;
        }
      }

      // 1D DCT along rows
      for (let r = 0; r < 8; r++) {
        const rOff = r * 8;
        for (let u = 0; u < 8; u++) {
          const cOff = u * 8;
          let sum = 0;
          for (let x = 0; x < 8; x++) {
            sum += block[rOff + x] * DCT_COS[cOff + x];
          }
          tmpRow[rOff + u] = sum;
        }
      }

      // 1D DCT along columns
      for (let u = 0; u < 8; u++) {
        for (let v = 0; v < 8; v++) {
          const cOff = v * 8;
          let sum = 0;
          for (let y = 0; y < 8; y++) {
            sum += tmpRow[y * 8 + u] * DCT_COS[cOff + y];
          }
          dct[v * 8 + u] = sum;
        }
      }

      // Quantize in zigzag order
      for (let k = 0; k < 64; k++) {
        const idx = JPEG_ZIGZAG[k];
        zz[k] = Math.round(dct[idx] / qNatural[idx]);
      }

      // Encode DC difference
      const dcDiff = zz[0] - prevDc;
      prevDc = zz[0];
      if (dcDiff === 0) {
        writeBits(DC_LUMA_HUFF.codes[0], DC_LUMA_HUFF.lengths[0]);
      } else {
        const [cat, bits] = categoryAndBits(dcDiff);
        writeBits(DC_LUMA_HUFF.codes[cat], DC_LUMA_HUFF.lengths[cat]);
        writeBits(bits, cat);
      }

      // Encode AC coefficients (k = 1..63)
      let lastNonZero = 63;
      while (lastNonZero > 0 && zz[lastNonZero] === 0) {
        lastNonZero--;
      }

      if (lastNonZero === 0) {
        writeBits(AC_LUMA_HUFF.codes[0x00], AC_LUMA_HUFF.lengths[0x00]); // EOB
      } else {
        let zeroRun = 0;
        for (let k = 1; k <= lastNonZero; k++) {
          const val = zz[k];
          if (val === 0) {
            zeroRun++;
            if (zeroRun === 16) {
              writeBits(AC_LUMA_HUFF.codes[0xf0], AC_LUMA_HUFF.lengths[0xf0]); // ZRL
              zeroRun = 0;
            }
          } else {
            const [cat, bits] = categoryAndBits(val);
            const sym = (zeroRun << 4) | cat;
            writeBits(AC_LUMA_HUFF.codes[sym], AC_LUMA_HUFF.lengths[sym]);
            writeBits(bits, cat);
            zeroRun = 0;
          }
        }
        if (lastNonZero < 63) {
          writeBits(AC_LUMA_HUFF.codes[0x00], AC_LUMA_HUFF.lengths[0x00]); // EOB
        }
      }
    }
  }

  // Pad remaining bits with 1s
  if (bitCount > 0) {
    const pad = 8 - bitCount;
    writeBits((1 << pad) - 1, pad);
  }

  // EOI
  writeWord(0xffd9);

  return out.slice(0, pos);
}

/**
 * Builds the best replacement `/SMask` stream (`FlateDecode` if smaller than or within 10% of
 * `DeviceGray` JPEG, otherwise `DeviceGray` `DCTDecode`) while preserving `/Matte` and `/Interpolate`.
 */
export function buildCompressedSmaskStream(
  doc: PDFDocument,
  origMaskStream: PDFRawStream,
  grayPixels: Uint8Array,
  targetW: number,
  targetH: number,
  jpegQuality: number,
  grayscale = false
): { stream: PDFRawStream; byteLength: number } {
  const flateStream = doc.context.flateStream(grayPixels, {
    Type: PDFName.of('XObject'),
    Subtype: PDFName.of('Image'),
    Width: PDFNumber.of(targetW),
    Height: PDFNumber.of(targetH),
    ColorSpace: PDFName.of('DeviceGray'),
    BitsPerComponent: PDFNumber.of(8),
  });

  const flateByteLength = flateStream.getContents().byteLength;
  const jpegBytes = encodeGrayscaleJpeg(grayPixels, targetW, targetH, jpegQuality);

  let chosenStream: PDFRawStream;
  if (flateByteLength <= jpegBytes.byteLength * 1.1) {
    chosenStream = flateStream;
  } else {
    const jpegDict = doc.context.obj({
      Type: PDFName.of('XObject'),
      Subtype: PDFName.of('Image'),
      Width: PDFNumber.of(targetW),
      Height: PDFNumber.of(targetH),
      ColorSpace: PDFName.of('DeviceGray'),
      BitsPerComponent: PDFNumber.of(8),
      Filter: PDFName.of('DCTDecode'),
      Length: PDFNumber.of(jpegBytes.byteLength),
    });
    chosenStream = PDFRawStream.of(jpegDict, jpegBytes);
  }

  const matteRaw = origMaskStream.dict.get(PDFName.of('Matte'));
  if (matteRaw) {
    const matteResolved = resolvePdfObj(doc, matteRaw);
    if (matteResolved instanceof PDFArray) {
      if (matteResolved.size() === 1) {
        const m0 = resolvePdfObj(doc, matteResolved.get(0));
        if (m0 instanceof PDFNumber) {
          const v = m0.asNumber();
          chosenStream.dict.set(PDFName.of('Matte'), doc.context.obj([v, v, v]));
        }
      } else if (matteResolved.size() === 3) {
        if (grayscale) {
          const rObj = resolvePdfObj(doc, matteResolved.get(0));
          const gObj = resolvePdfObj(doc, matteResolved.get(1));
          const bObj = resolvePdfObj(doc, matteResolved.get(2));
          if (rObj instanceof PDFNumber && gObj instanceof PDFNumber && bObj instanceof PDFNumber) {
            const y = 0.299 * rObj.asNumber() + 0.587 * gObj.asNumber() + 0.114 * bObj.asNumber();
            chosenStream.dict.set(PDFName.of('Matte'), doc.context.obj([y, y, y]));
          } else {
            chosenStream.dict.set(PDFName.of('Matte'), matteRaw);
          }
        } else {
          chosenStream.dict.set(PDFName.of('Matte'), matteRaw);
        }
      }
    }
  }
  const interpolate = origMaskStream.dict.get(PDFName.of('Interpolate'));
  if (interpolate) {
    chosenStream.dict.set(PDFName.of('Interpolate'), interpolate);
  }

  return {
    stream: chosenStream,
    byteLength: chosenStream.getContents().byteLength,
  };
}

// =========================================================================
// SIZE BREAKDOWN DIAGNOSTICS
// =========================================================================

function classifySkippedImageReason(
  doc: PDFDocument,
  refKey: string,
  stream: PDFStream,
  streamLen: number,
  skippedMaskRefs: Set<string>,
  eligibleSmaskRefs: Set<string>
): string | null {
  // Paired eligible /SMask streams are compressed alongside their base image, not skipped
  if (eligibleSmaskRefs.has(refKey)) {
    return null;
  }

  const smaskInData = resolvePdfObj(doc, stream.dict.get(PDFName.of('SMaskInData')));
  const imageMask = resolvePdfObj(doc, stream.dict.get(PDFName.of('ImageMask')));
  const smaskCheck = inspectPairedSmask(doc, stream);

  const isUnsupportedMaskOrTransparent =
    skippedMaskRefs.has(refKey) ||
    smaskCheck === 'ineligible' ||
    stream.dict.has(PDFName.of('Mask')) ||
    (smaskInData instanceof PDFNumber && smaskInData.asNumber() > 0) ||
    imageMask === PDFBool.True ||
    (imageMask instanceof PDFBool && imageMask.asBoolean());
  if (isUnsupportedMaskOrTransparent) {
    return 'Transparency (SMask/Mask)';
  }

  const filters = getFilterList(doc, stream.dict);
  if (filters.some((f) => f === 'JPXDecode')) {
    return 'JPEG2000 (JPX)';
  }

  const bpcObj = resolvePdfObj(doc, stream.dict.get(PDFName.of('BitsPerComponent')));
  const bpc = bpcObj instanceof PDFNumber ? bpcObj.asNumber() : 8;
  if (
    bpc !== 8 ||
    filters.some((f) => f === 'JBIG2Decode' || f === 'CCITTFaxDecode' || f === 'CCF')
  ) {
    return bpc === 1 || filters.some((f) => f === 'JBIG2Decode' || f === 'CCITTFaxDecode' || f === 'CCF')
      ? '1-bit / Monochrome'
      : `${bpc}-bit Color`;
  }

  const csObj = resolvePdfObj(doc, stream.dict.get(PDFName.of('ColorSpace')));
  let csName = '';
  let iccN: number | null = null;
  if (csObj instanceof PDFName) {
    csName = csObj.decodeText();
  } else if (csObj instanceof PDFArray && csObj.size() > 0) {
    const first = resolvePdfObj(doc, csObj.get(0));
    if (first instanceof PDFName) {
      csName = first.decodeText();
      if (csName === 'ICCBased' && csObj.size() >= 2) {
        const iccStream = resolvePdfObj(doc, csObj.get(1));
        if (iccStream instanceof PDFStream) {
          const nObj = resolvePdfObj(doc, iccStream.dict.get(PDFName.of('N')));
          if (nObj instanceof PDFNumber) iccN = nObj.asNumber();
        }
      }
    }
  }

  if (csName === 'DeviceCMYK' || csName === 'CMYK' || iccN === 4) {
    return 'CMYK';
  }
  if (csName === 'Indexed' || csName === 'I') {
    return 'Indexed palette';
  }

  const components = resolveSimpleColorSpaceComponents(doc, stream.dict);
  if (!components) {
    return csName ? `Unsupported ColorSpace (${csName})` : 'Unsupported ColorSpace';
  }

  if (hasCustomDecodeArray(doc, stream.dict, components)) {
    return 'Custom Decode';
  }

  if (!isSupportedImageFilterList(filters)) {
    return 'Unsupported filter';
  }

  const wObj = resolvePdfObj(doc, stream.dict.get(PDFName.of('Width')));
  const hObj = resolvePdfObj(doc, stream.dict.get(PDFName.of('Height')));
  const width = wObj instanceof PDFNumber ? Math.floor(wObj.asNumber()) : 0;
  const height = hObj instanceof PDFNumber ? Math.floor(hObj.asNumber()) : 0;
  if (width < 32 || height < 32 || streamLen < 2048) {
    return 'Small (<2 KB or <32 px)';
  }

  return null;
}

function classifyOtherStreamLabel(
  doc: PDFDocument,
  refKey: string,
  stream: PDFStream,
  iccStreamRefs: Set<string>
): string {
  const typeObj = resolvePdfObj(doc, stream.dict.get(PDFName.of('Type')));
  const typeName = typeObj instanceof PDFName ? typeObj.decodeText() : '';
  const subtypeObj = resolvePdfObj(doc, stream.dict.get(PDFName.of('Subtype')));
  const subtypeName = subtypeObj instanceof PDFName ? subtypeObj.decodeText() : '';

  if (
    iccStreamRefs.has(refKey) ||
    (!typeName &&
      !subtypeName &&
      stream.dict.has(PDFName.of('N')) &&
      (stream.dict.has(PDFName.of('Alternate')) || stream.dict.has(PDFName.of('Range'))))
  ) {
    return 'ICC Profile';
  }
  if (typeName === 'Metadata' || subtypeName === 'XML') {
    return 'Metadata / XMP';
  }
  if (typeName === 'ObjStm') {
    return 'Object Stream';
  }
  if (typeName === 'XRef') {
    return 'Cross-Reference Stream';
  }
  if (typeName === 'EmbeddedFile') {
    return 'Embedded File';
  }
  if (typeName === 'Shading' || stream.dict.has(PDFName.of('ShadingType'))) {
    return 'Shading';
  }
  if (typeName === 'Pattern' || stream.dict.has(PDFName.of('PatternType'))) {
    return 'Pattern';
  }
  if (typeName === 'CMap' || stream.dict.has(PDFName.of('CMapName'))) {
    return 'Font CMap / ToUnicode';
  }
  if (subtypeName) {
    return `${subtypeName} Stream`;
  }
  if (typeName) {
    return `${typeName} Stream`;
  }

  const filters = getFilterList(doc, stream.dict);
  if (filters.length > 0) {
    return `Other Stream (${filters.join(', ')})`;
  }
  return 'Other Stream (Uncompressed)';
}

export function computePdfSizeBreakdown(
  doc: PDFDocument,
  totalSavedBytes?: number
): PdfSizeBreakdown {
  const pageContentRefs = new Set<string>();
  const fontStreamRefs = new Set<string>();
  const skippedMaskRefs = new Set<string>();
  const eligibleSmaskRefs = new Set<string>();
  const iccStreamRefs = new Set<string>();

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

  const fontKeys = [PDFName.of('FontFile'), PDFName.of('FontFile2'), PDFName.of('FontFile3')];
  const allObjects = doc.context.enumerateIndirectObjects();

  const scanDictRefs = (dict: PDFDict) => {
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
    const destProfile = dict.get(PDFName.of('DestOutputProfile'));
    if (destProfile instanceof PDFRef) {
      iccStreamRefs.add(destProfile.toString());
    }
    const csVal = resolvePdfObj(doc, dict.get(PDFName.of('ColorSpace')));
    if (csVal instanceof PDFArray && csVal.size() >= 2) {
      const first = resolvePdfObj(doc, csVal.get(0));
      if (first instanceof PDFName && first.decodeText() === 'ICCBased') {
        const second = csVal.get(1);
        if (second instanceof PDFRef) iccStreamRefs.add(second.toString());
      }
    }
  };

  for (const [, obj] of allObjects) {
    if (obj instanceof PDFDict) {
      scanDictRefs(obj);
    } else if (obj instanceof PDFArray && obj.size() >= 2) {
      const first = resolvePdfObj(doc, obj.get(0));
      if (first instanceof PDFName && first.decodeText() === 'ICCBased') {
        const second = obj.get(1);
        if (second instanceof PDFRef) iccStreamRefs.add(second.toString());
      }
    } else if (obj instanceof PDFStream) {
      scanDictRefs(obj.dict);
      const subtype = resolvePdfObj(doc, obj.dict.get(PDFName.of('Subtype')));
      if (subtype instanceof PDFName && subtype.decodeText() === 'Image') {
        const smaskRaw = obj.dict.get(PDFName.of('SMask'));
        if (smaskRaw instanceof PDFRef) {
          const check = inspectPairedSmask(doc, obj);
          if (check && check !== 'ineligible') {
            eligibleSmaskRefs.add(smaskRaw.toString());
          } else {
            skippedMaskRefs.add(smaskRaw.toString());
          }
        }
        const mask = obj.dict.get(PDFName.of('Mask'));
        if (mask instanceof PDFRef) skippedMaskRefs.add(mask.toString());
      }
    }
  }

  let vectorAndContentBytes = 0;
  let imageBytesTotal = 0;
  let skippedImageCount = 0;
  let skippedImageBytes = 0;
  const skippedImageReasons: Record<string, { count: number; bytes: number }> = {};
  let fontBytes = 0;
  let otherStreamBytes = 0;
  const otherCategoryMap = new Map<string, { count: number; bytes: number }>();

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
      const skipReason = classifySkippedImageReason(
        doc,
        refKey,
        obj,
        streamLen,
        skippedMaskRefs,
        eligibleSmaskRefs
      );
      if (skipReason) {
        skippedImageCount += 1;
        skippedImageBytes += streamLen;
        const prev = skippedImageReasons[skipReason];
        if (prev) {
          prev.count += 1;
          prev.bytes += streamLen;
        } else {
          skippedImageReasons[skipReason] = { count: 1, bytes: streamLen };
        }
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
    const label = classifyOtherStreamLabel(doc, refKey, obj, iccStreamRefs);
    const prevCat = otherCategoryMap.get(label);
    if (prevCat) {
      prevCat.count += 1;
      prevCat.bytes += streamLen;
    } else {
      otherCategoryMap.set(label, { count: 1, bytes: streamLen });
    }
  }

  const accountedBytes = vectorAndContentBytes + imageBytesTotal + fontBytes;
  const otherBytes =
    typeof totalSavedBytes === 'number'
      ? Math.max(otherStreamBytes, totalSavedBytes - accountedBytes)
      : otherStreamBytes;

  const otherTopCategories = Array.from(otherCategoryMap.entries())
    .map(([label, stats]) => ({ label, count: stats.count, bytes: stats.bytes }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 5);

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
