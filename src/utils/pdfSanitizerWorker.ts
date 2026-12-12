import { PDFArray, PDFBool, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRef } from 'pdf-lib';
import type { BackgroundSanitizeProgress } from '../types/pdf';

export interface WorkerSpecialFilterPageInfo {
  pageNumber: number;
  hasSpecialFilter: boolean;
  hasJbig2Globals: boolean;
}

export interface SanitizerWorkerRequest {
  id: number;
  rawBuffer: ArrayBuffer;
}

export type SanitizerWorkerResponse =
  | {
      id: number;
      type: 'progress';
      progress: Omit<BackgroundSanitizeProgress, 'startedAt' | 'finishedAt'>;
    }
  | {
      id: number;
      type: 'done';
      cleanBuffer: ArrayBuffer;
      specialFilterPages: WorkerSpecialFilterPageInfo[];
      hasIngestableAnnotations: boolean;
    }
  | {
      id: number;
      type: 'error';
      message: string;
    };

interface WorkerGlobalScopeLike {
  onmessage: ((event: MessageEvent<SanitizerWorkerRequest>) => void) | null;
  postMessage: (message: SanitizerWorkerResponse, transfer?: Transferable[]) => void;
}

const workerScope = self as unknown as WorkerGlobalScopeLike;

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

function stripPageDangerousActions(
  doc: PDFDocument,
  page: ReturnType<PDFDocument['getPages']>[number]
): void {
  page.node.delete(PDFName.of('AA'));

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
        const subtype = resolvePdfObj(doc, annotDict.get(PDFName.of('Subtype')));
        const isWidget =
          subtype instanceof PDFName && subtype.decodeText().replace(/^\//, '') === 'Widget';
        if (!isWidget) {
          annotDict.delete(PDFName.of('AA'));
          const primaryAction = annotDict.get(PDFName.of('A'));
          if (primaryAction && isJavaScriptActionDict(doc, primaryAction)) {
            annotDict.delete(PDFName.of('A'));
          }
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

function findSpecialFilterImagePages(doc: PDFDocument): WorkerSpecialFilterPageInfo[] {
  const results: WorkerSpecialFilterPageInfo[] = [];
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
    if (hasImage && (hasSpecialFilter || hasJbig2Globals)) {
      results.push({
        pageNumber: i + 1,
        hasSpecialFilter,
        hasJbig2Globals,
      });
    }
  }

  return results;
}

function detectIngestableAnnotations(doc: PDFDocument): boolean {
  const pages = doc.getPages();
  for (let i = 0; i < pages.length; i++) {
    const annotsArr = resolvePdfObj(doc, pages[i].node.get(PDFName.of('Annots')));
    if (!(annotsArr instanceof PDFArray) || annotsArr.size() === 0) continue;
    for (let j = 0; j < annotsArr.size(); j++) {
      const annotDict = resolvePdfObj(doc, annotsArr.get(j));
      if (!(annotDict instanceof PDFDict)) continue;
      const subtypeVal = resolvePdfObj(doc, annotDict.get(PDFName.of('Subtype')));
      const subtype =
        subtypeVal instanceof PDFName ? subtypeVal.decodeText().replace(/^\//, '') : '';
      if (subtype !== 'Link' && subtype !== 'Popup' && subtype !== 'PrinterMark' && subtype !== 'TrapNet') {
        return true;
      }
    }
  }
  return false;
}

async function runTier1Job(id: number, rawBytes: Uint8Array): Promise<void> {
  const postProgress = (
    progress: Omit<BackgroundSanitizeProgress, 'startedAt' | 'finishedAt'>
  ) => {
    workerScope.postMessage({ id, type: 'progress', progress });
  };

  postProgress({
    status: 'running',
    tier: 1,
    stage: 'Loading PDF structure',
    completed: 0,
    total: 1,
    fraction: 0.05,
  });

  const srcDoc = await PDFDocument.load(rawBytes, {
    ignoreEncryption: false,
    throwOnInvalidObject: false,
    updateMetadata: false,
  });

  if (srcDoc.isEncrypted) {
    throw new Error('PDF is encrypted; escalating to Tier 2.');
  }

  const pageCount = srcDoc.getPageCount();
  if (pageCount <= 0) {
    throw new Error('PDF has no pages; escalating to Tier 2.');
  }

  if (hasDynamicXfaPlaceholder(srcDoc)) {
    throw new Error('Dynamic XFA form requires Tier 3 visual sanitization.');
  }

  postProgress({
    status: 'running',
    tier: 1,
    stage: 'Loading PDF structure',
    completed: 0,
    total: pageCount,
    fraction: 0.15,
  });

  const cleanDoc = await PDFDocument.create({ updateMetadata: false });
  const BATCH_SIZE = 8;

  for (let start = 0; start < pageCount; start += BATCH_SIZE) {
    const end = Math.min(pageCount, start + BATCH_SIZE);
    const batchIndices: number[] = [];
    for (let idx = start; idx < end; idx++) {
      batchIndices.push(idx);
    }
    const copiedPages = await cleanDoc.copyPages(srcDoc, batchIndices);
    for (let j = 0; j < copiedPages.length; j++) {
      const page = copiedPages[j];
      cleanDoc.addPage(page);
      stripPageDangerousActions(cleanDoc, page);
    }
    postProgress({
      status: 'running',
      tier: 1,
      stage: 'Cleaning page actions',
      completed: end,
      total: pageCount,
      fraction: 0.2 + 0.55 * (end / pageCount),
    });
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

  postProgress({
    status: 'running',
    tier: 1,
    stage: 'Finalizing PDF',
    completed: pageCount,
    total: pageCount,
    fraction: 0.8,
  });

  const specialFilterPages = findSpecialFilterImagePages(cleanDoc);
  const hasIngestableAnnotations = detectIngestableAnnotations(cleanDoc);
  const cleanPdfBytes = await cleanDoc.save({
    useObjectStreams: false,
    updateFieldAppearances: false,
  });

  const cleanBuffer: ArrayBuffer =
    cleanPdfBytes.buffer instanceof ArrayBuffer &&
    cleanPdfBytes.byteOffset === 0 &&
    cleanPdfBytes.byteLength === cleanPdfBytes.buffer.byteLength
      ? cleanPdfBytes.buffer
      : cleanPdfBytes.slice().buffer;

  workerScope.postMessage(
    {
      id,
      type: 'done',
      cleanBuffer,
      specialFilterPages,
      hasIngestableAnnotations,
    },
    [cleanBuffer]
  );
}

workerScope.onmessage = (event: MessageEvent<SanitizerWorkerRequest>) => {
  const { id, rawBuffer } = event.data;
  void runTier1Job(id, new Uint8Array(rawBuffer)).catch((err) => {
    const message = err instanceof Error ? err.message : String(err);
    workerScope.postMessage({ id, type: 'error', message });
  });
};
