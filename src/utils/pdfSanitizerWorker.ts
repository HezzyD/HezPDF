import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFObjectCopier,
  PDFRef,
  PDFString,
} from 'pdf-lib';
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

const DANGEROUS_ACTION_SUBTYPES = new Set([
  'JavaScript',
  'Launch',
  'ImportData',
  'SubmitForm',
  'RichMediaExecute',
  'Rendition',
  'Sound',
  'Movie',
  'GoToE',
]);

const DANGEROUS_CATALOG_KEYS = [
  'OpenAction',
  'AA',
  'Collection',
  'NeedsRendering',
  'JavaScript',
  'EmbeddedFiles',
  'RichMedia',
] as const;

const DANGEROUS_NAMES_SUBTREES = [
  'JavaScript',
  'EmbeddedFiles',
  'Renditions',
  'AlternatePresentations',
] as const;

const DANGEROUS_ANNOT_SUBTYPES = new Set(['RichMedia']);

function isDangerousActionDict(
  doc: PDFDocument,
  actionObj: unknown,
  depth = 0,
  visited: Set<PDFDict> = new Set()
): boolean {
  if (depth > 8) return false;
  const dict = resolvePdfObj(doc, actionObj);
  if (!(dict instanceof PDFDict) || visited.has(dict)) return false;
  visited.add(dict);

  const sVal = resolvePdfObj(doc, dict.get(PDFName.of('S')));
  if (sVal instanceof PDFName) {
    const actionType = sVal.decodeText().replace(/^\//, '');
    if (DANGEROUS_ACTION_SUBTYPES.has(actionType)) {
      return true;
    }
  }
  if (dict.has(PDFName.of('JS'))) {
    return true;
  }

  // Prune /Next action chains containing dangerous triggers while keeping safe actions (e.g., /GoTo, /URI)
  const nextVal = resolvePdfObj(doc, dict.get(PDFName.of('Next')));
  if (nextVal instanceof PDFArray) {
    const kept: Array<ReturnType<PDFArray['get']>> = [];
    for (let i = 0; i < nextVal.size(); i++) {
      const entry = nextVal.get(i);
      if (!isDangerousActionDict(doc, entry, depth + 1, visited)) {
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
  } else if (nextVal && isDangerousActionDict(doc, nextVal, depth + 1, visited)) {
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

function scrubOutlinesInPlace(doc: PDFDocument): void {
  const outlinesRoot = resolvePdfObj(doc, doc.catalog.get(PDFName.of('Outlines')));
  if (!(outlinesRoot instanceof PDFDict)) return;

  const stack: PDFDict[] = [];
  const firstRoot = resolvePdfObj(doc, outlinesRoot.get(PDFName.of('First')));
  if (firstRoot instanceof PDFDict) {
    stack.push(firstRoot);
  }

  const visited = new Set<PDFDict>();
  const MAX_OUTLINE_NODES = 50000;

  while (stack.length > 0 && visited.size < MAX_OUTLINE_NODES) {
    const item = stack.pop()!;
    if (visited.has(item)) continue;
    visited.add(item);

    item.delete(PDFName.of('AA'));
    const action = item.get(PDFName.of('A'));
    if (action && isDangerousActionDict(doc, action)) {
      item.delete(PDFName.of('A'));
    }

    const nextSibling = resolvePdfObj(doc, item.get(PDFName.of('Next')));
    if (nextSibling instanceof PDFDict && !visited.has(nextSibling)) {
      stack.push(nextSibling);
    }
    const firstChild = resolvePdfObj(doc, item.get(PDFName.of('First')));
    if (firstChild instanceof PDFDict && !visited.has(firstChild)) {
      stack.push(firstChild);
    }
  }
}

function scrubCatalogInPlace(doc: PDFDocument): void {
  for (const key of DANGEROUS_CATALOG_KEYS) {
    doc.catalog.delete(PDFName.of(key));
  }

  // Scrub executable/embedded subtrees under /Names while explicitly preserving /Names -> /Dests
  const namesDict = resolvePdfObj(doc, doc.catalog.get(PDFName.of('Names')));
  if (namesDict instanceof PDFDict) {
    for (const subtree of DANGEROUS_NAMES_SUBTREES) {
      namesDict.delete(PDFName.of(subtree));
    }
    if (namesDict.entries().length === 0) {
      doc.catalog.delete(PDFName.of('Names'));
    }
  }

  // Scrub static /XFA packet and stale /SigFlags from /AcroForm while keeping form fields intact
  const acroForm = resolvePdfObj(doc, doc.catalog.get(PDFName.of('AcroForm')));
  if (acroForm instanceof PDFDict) {
    acroForm.delete(PDFName.of('XFA'));

    const fieldsArr = resolvePdfObj(doc, acroForm.get(PDFName.of('Fields')));
    let hasSigField = false;
    if (fieldsArr instanceof PDFArray) {
      const hasSigFieldInTree = (dict: PDFDict, visited: Set<PDFDict>, depth: number): boolean => {
        if (depth > 16 || visited.has(dict)) return false;
        visited.add(dict);
        if (getInheritableFieldType(doc, dict) === 'Sig') return true;
        const kids = resolvePdfObj(doc, dict.get(PDFName.of('Kids')));
        if (kids instanceof PDFArray) {
          for (let i = 0; i < kids.size(); i++) {
            const kidDict = resolvePdfObj(doc, kids.get(i));
            if (kidDict instanceof PDFDict && hasSigFieldInTree(kidDict, visited, depth + 1)) {
              return true;
            }
          }
        }
        return false;
      };

      const sigVisited = new Set<PDFDict>();
      for (let i = 0; i < fieldsArr.size(); i++) {
        const fieldDict = resolvePdfObj(doc, fieldsArr.get(i));
        if (fieldDict instanceof PDFDict && hasSigFieldInTree(fieldDict, sigVisited, 0)) {
          hasSigField = true;
          break;
        }
      }
    }
    if (!hasSigField) {
      acroForm.delete(PDFName.of('SigFlags'));
    }
  }

  // Preserve /Outlines bookmarks while scrubbing any dangerous /A or /AA actions on outline items
  scrubOutlinesInPlace(doc);
}

function stripPageDangerousActions(
  doc: PDFDocument,
  page: ReturnType<PDFDocument['getPages']>[number]
): void {
  page.node.delete(PDFName.of('AA'));

  const annotsArr = resolvePdfObj(doc, page.node.get(PDFName.of('Annots')));
  if (annotsArr instanceof PDFArray) {
    let removedAny = false;
    const keptEntries: Array<ReturnType<PDFArray['get']>> = [];

    for (let i = 0; i < annotsArr.size(); i++) {
      const entry = annotsArr.get(i);
      const annotDict = resolvePdfObj(doc, entry);
      if (annotDict instanceof PDFDict) {
        const subtype = resolvePdfObj(doc, annotDict.get(PDFName.of('Subtype')));
        const subtypeName =
          subtype instanceof PDFName ? subtype.decodeText().replace(/^\//, '') : '';

        if (DANGEROUS_ANNOT_SUBTYPES.has(subtypeName)) {
          removedAny = true;
          continue;
        }

        if (subtypeName !== 'Widget') {
          annotDict.delete(PDFName.of('AA'));
          const primaryAction = annotDict.get(PDFName.of('A'));
          if (primaryAction && isDangerousActionDict(doc, primaryAction)) {
            annotDict.delete(PDFName.of('A'));
          }
        }
      }
      keptEntries.push(entry);
    }

    if (removedAny) {
      if (keptEntries.length === 0) {
        page.node.delete(PDFName.of('Annots'));
      } else {
        page.node.set(PDFName.of('Annots'), doc.context.obj(keptEntries));
      }
    }
  }
}

function getFieldFullNameForSanitizer(doc: PDFDocument, dict: PDFDict): string {
  const parts: string[] = [];
  let curr: PDFDict | null = dict;
  const visited = new Set<PDFDict>();
  let depth = 0;
  while (curr && !visited.has(curr) && depth < 16) {
    visited.add(curr);
    const tObj = resolvePdfObj(doc, curr.get(PDFName.of('T')));
    if (tObj instanceof PDFString || tObj instanceof PDFHexString) {
      const name = tObj.decodeText().trim();
      if (name.length > 0) parts.push(name);
    }
    const parentObj = resolvePdfObj(doc, curr.get(PDFName.of('Parent')));
    curr = parentObj instanceof PDFDict ? parentObj : null;
    depth += 1;
  }
  return parts.reverse().join('.');
}

function reconcileCopiedAcroForm(srcDoc: PDFDocument, cleanDoc: PDFDocument): void {
  const rootRefs: PDFRef[] = [];
  const seenRootKeys = new Set<string>();

  const findRootFieldRef = (startRef: PDFRef, startDict: PDFDict): PDFRef => {
    let rootRef: PDFRef = startRef;
    let currDict: PDFDict = startDict;
    const visited = new Set<string>([startRef.toString()]);
    for (let depth = 0; depth < 16; depth++) {
      const parentRaw = currDict.get(PDFName.of('Parent'));
      if (!(parentRaw instanceof PDFRef)) break;
      const parentKey = parentRaw.toString();
      if (visited.has(parentKey)) break;
      const parentObj = resolvePdfObj(cleanDoc, parentRaw);
      if (!(parentObj instanceof PDFDict)) break;
      visited.add(parentKey);
      rootRef = parentRaw;
      currDict = parentObj;
    }
    return rootRef;
  };

  for (const page of cleanDoc.getPages()) {
    const annotsArr = resolvePdfObj(cleanDoc, page.node.get(PDFName.of('Annots')));
    if (!(annotsArr instanceof PDFArray)) continue;
    for (let i = 0; i < annotsArr.size(); i++) {
      const entry = annotsArr.get(i);
      const annotDict = resolvePdfObj(cleanDoc, entry);
      if (!(annotDict instanceof PDFDict)) continue;

      const existingP = annotDict.get(PDFName.of('P'));
      if (
        existingP !== undefined &&
        (!(existingP instanceof PDFRef) || existingP.toString() !== page.ref.toString())
      ) {
        annotDict.set(PDFName.of('P'), page.ref);
      }

      const subtype = resolvePdfObj(cleanDoc, annotDict.get(PDFName.of('Subtype')));
      if (!(subtype instanceof PDFName) || subtype.decodeText().replace(/^\//, '') !== 'Widget') {
        continue;
      }

      annotDict.set(PDFName.of('P'), page.ref);

      let rootRef: PDFRef | undefined;
      if (entry instanceof PDFRef) {
        rootRef = findRootFieldRef(entry, annotDict);
      } else {
        const parentRaw = annotDict.get(PDFName.of('Parent'));
        if (parentRaw instanceof PDFRef) {
          const parentObj = resolvePdfObj(cleanDoc, parentRaw);
          if (parentObj instanceof PDFDict) {
            rootRef = findRootFieldRef(parentRaw, parentObj);
          }
        }
      }
      if (!rootRef) continue;
      const key = rootRef.toString();
      if (!seenRootKeys.has(key)) {
        seenRootKeys.add(key);
        rootRefs.push(rootRef);
      }
    }
  }

  const existingCleanAcroForm = resolvePdfObj(cleanDoc, cleanDoc.catalog.get(PDFName.of('AcroForm')));
  if (rootRefs.length === 0 && !(existingCleanAcroForm instanceof PDFDict)) {
    return;
  }

  let acroForm: PDFDict;
  if (existingCleanAcroForm instanceof PDFDict) {
    acroForm = existingCleanAcroForm;
  } else {
    acroForm = cleanDoc.context.obj({});
    cleanDoc.catalog.set(PDFName.of('AcroForm'), acroForm);
  }

  const existingFields = resolvePdfObj(cleanDoc, acroForm.get(PDFName.of('Fields')));
  let fieldsArr: PDFArray;
  if (existingFields instanceof PDFArray) {
    fieldsArr = existingFields;
  } else {
    fieldsArr = cleanDoc.context.obj([]);
    acroForm.set(PDFName.of('Fields'), fieldsArr);
  }

  const existingKeys = new Set<string>();
  for (let i = 0; i < fieldsArr.size(); i++) {
    const item = fieldsArr.get(i);
    if (item instanceof PDFRef) {
      existingKeys.add(item.toString());
    }
  }
  for (const ref of rootRefs) {
    const key = ref.toString();
    if (!existingKeys.has(key)) {
      fieldsArr.push(ref);
      existingKeys.add(key);
    }
  }

  // Preserve /AcroForm /DA, /DR, /CO, /NeedAppearances, and /SigFlags from srcDoc when missing on cleanDoc
  const srcAcroForm = resolvePdfObj(srcDoc, srcDoc.catalog.get(PDFName.of('AcroForm')));
  if (srcAcroForm instanceof PDFDict) {
    if (!acroForm.get(PDFName.of('DA'))) {
      const srcDa = resolvePdfObj(srcDoc, srcAcroForm.get(PDFName.of('DA')));
      if (srcDa instanceof PDFString || srcDa instanceof PDFHexString) {
        acroForm.set(PDFName.of('DA'), srcDa.clone());
      }
    }
    if (!acroForm.get(PDFName.of('DR'))) {
      const srcDrRaw = srcAcroForm.get(PDFName.of('DR'));
      if (srcDrRaw !== undefined) {
        try {
          const copiedDr = PDFObjectCopier.for(srcDoc.context, cleanDoc.context).copy(srcDrRaw);
          acroForm.set(PDFName.of('DR'), copiedDr);
        } catch {
          // Ignore malformed source /DR
        }
      }
    }
    if (!acroForm.get(PDFName.of('NeedAppearances'))) {
      const srcNa = resolvePdfObj(srcDoc, srcAcroForm.get(PDFName.of('NeedAppearances')));
      if (srcNa instanceof PDFBool) {
        acroForm.set(PDFName.of('NeedAppearances'), srcNa);
      }
    }
    if (!acroForm.get(PDFName.of('CO'))) {
      const srcCo = resolvePdfObj(srcDoc, srcAcroForm.get(PDFName.of('CO')));
      if (srcCo instanceof PDFArray && srcCo.size() > 0) {
        const srcCoNames: string[] = [];
        for (let i = 0; i < srcCo.size(); i++) {
          const coField = resolvePdfObj(srcDoc, srcCo.get(i));
          if (coField instanceof PDFDict) {
            const fullName = getFieldFullNameForSanitizer(srcDoc, coField);
            if (fullName) srcCoNames.push(fullName);
          }
        }
        if (srcCoNames.length > 0) {
          const cleanRefByName = new Map<string, PDFRef>();
          const indexCleanTree = (arr: PDFArray, visited: Set<PDFDict>, depth: number) => {
            if (depth > 16) return;
            for (let i = 0; i < arr.size(); i++) {
              const entry = arr.get(i);
              const dict = resolvePdfObj(cleanDoc, entry);
              if (!(dict instanceof PDFDict) || visited.has(dict)) continue;
              visited.add(dict);
              if (entry instanceof PDFRef) {
                const fullName = getFieldFullNameForSanitizer(cleanDoc, dict);
                if (fullName && !cleanRefByName.has(fullName)) {
                  cleanRefByName.set(fullName, entry);
                }
              }
              const kids = resolvePdfObj(cleanDoc, dict.get(PDFName.of('Kids')));
              if (kids instanceof PDFArray) {
                indexCleanTree(kids, visited, depth + 1);
              }
            }
          };
          indexCleanTree(fieldsArr, new Set<PDFDict>(), 0);

          const mappedCoRefs: PDFRef[] = [];
          const seenCoRefs = new Set<string>();
          for (const name of srcCoNames) {
            const matchedRef = cleanRefByName.get(name);
            if (matchedRef && !seenCoRefs.has(matchedRef.toString())) {
              seenCoRefs.add(matchedRef.toString());
              mappedCoRefs.push(matchedRef);
            }
          }
          if (mappedCoRefs.length > 0) {
            acroForm.set(PDFName.of('CO'), cleanDoc.context.obj(mappedCoRefs));
          }
        }
      }
    }
  }

  const hasSigFieldInTree = (dict: PDFDict, visited: Set<PDFDict>, depth: number): boolean => {
    if (depth > 16 || visited.has(dict)) return false;
    visited.add(dict);
    if (getInheritableFieldType(cleanDoc, dict) === 'Sig') return true;
    const kids = resolvePdfObj(cleanDoc, dict.get(PDFName.of('Kids')));
    if (kids instanceof PDFArray) {
      for (let i = 0; i < kids.size(); i++) {
        const kidDict = resolvePdfObj(cleanDoc, kids.get(i));
        if (kidDict instanceof PDFDict && hasSigFieldInTree(kidDict, visited, depth + 1)) {
          return true;
        }
      }
    }
    return false;
  };

  let hasSigField = false;
  const sigVisited = new Set<PDFDict>();
  for (let i = 0; i < fieldsArr.size(); i++) {
    const fieldDict = resolvePdfObj(cleanDoc, fieldsArr.get(i));
    if (fieldDict instanceof PDFDict && hasSigFieldInTree(fieldDict, sigVisited, 0)) {
      hasSigField = true;
      break;
    }
  }

  if (hasSigField) {
    if (!acroForm.get(PDFName.of('SigFlags')) && srcAcroForm instanceof PDFDict) {
      const srcSigFlags = resolvePdfObj(srcDoc, srcAcroForm.get(PDFName.of('SigFlags')));
      if (srcSigFlags instanceof PDFNumber) {
        acroForm.set(PDFName.of('SigFlags'), PDFNumber.of(srcSigFlags.asNumber()));
      }
    }
  } else {
    acroForm.delete(PDFName.of('SigFlags'));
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

async function sanitizeInPlaceInWorker(
  srcDoc: PDFDocument,
  postProgress: (progress: Omit<BackgroundSanitizeProgress, 'startedAt' | 'finishedAt'>) => void
): Promise<{
  cleanPdfBytes: Uint8Array;
  specialFilterPages: WorkerSpecialFilterPageInfo[];
  hasIngestableAnnotations: boolean;
}> {
  const pages = srcDoc.getPages();
  const pageCount = pages.length;

  postProgress({
    status: 'running',
    tier: 1,
    stage: 'Cleaning document actions',
    completed: 0,
    total: pageCount,
    fraction: 0.15,
  });

  scrubCatalogInPlace(srcDoc);

  const PROGRESS_BATCH_SIZE = 64;
  for (let start = 0; start < pageCount; start += PROGRESS_BATCH_SIZE) {
    const end = Math.min(pageCount, start + PROGRESS_BATCH_SIZE);
    for (let idx = start; idx < end; idx++) {
      stripPageDangerousActions(srcDoc, pages[idx]);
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

  postProgress({
    status: 'running',
    tier: 1,
    stage: 'Finalizing PDF',
    completed: pageCount,
    total: pageCount,
    fraction: 0.8,
  });

  const specialFilterPages = findSpecialFilterImagePages(srcDoc);
  const hasIngestableAnnotations = detectIngestableAnnotations(srcDoc);
  const cleanPdfBytes = await srcDoc.save({
    useObjectStreams: false,
    updateFieldAppearances: false,
  });

  return {
    cleanPdfBytes,
    specialFilterPages,
    hasIngestableAnnotations,
  };
}

async function rebuildViaCopyPagesFallbackInWorker(
  rawBytes: Uint8Array,
  postProgress: (progress: Omit<BackgroundSanitizeProgress, 'startedAt' | 'finishedAt'>) => void
): Promise<{
  cleanPdfBytes: Uint8Array;
  specialFilterPages: WorkerSpecialFilterPageInfo[];
  hasIngestableAnnotations: boolean;
}> {
  const srcDoc = await PDFDocument.load(rawBytes, {
    ignoreEncryption: false,
    throwOnInvalidObject: false,
    updateMetadata: false,
  });
  const pageCount = srcDoc.getPageCount();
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

  reconcileCopiedAcroForm(srcDoc, cleanDoc);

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

  return {
    cleanPdfBytes,
    specialFilterPages,
    hasIngestableAnnotations,
  };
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

  let result: {
    cleanPdfBytes: Uint8Array;
    specialFilterPages: WorkerSpecialFilterPageInfo[];
    hasIngestableAnnotations: boolean;
  };

  try {
    result = await sanitizeInPlaceInWorker(srcDoc, postProgress);
  } catch (inPlaceErr) {
    console.warn(
      '[HezPDF Sanitizer Worker] In-place Tier 1 sanitization failed; falling back to copyPages() rebuild:',
      inPlaceErr
    );
    result = await rebuildViaCopyPagesFallbackInWorker(rawBytes, postProgress);
  }

  const { cleanPdfBytes, specialFilterPages, hasIngestableAnnotations } = result;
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
