import * as pdfjsLib from 'pdfjs-dist';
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
import {
  createPdfJsLoadingTask,
  ensurePdfJsWorkerConfigured,
  isCanvasCompletelyBlankWhite,
  wasPdfJsPasswordCancelled,
} from './pdfJsConfig';
import { getDesktopBridge } from './desktopBridge';
import { pageRenderCache } from './pageRenderCache';

import type {
  SanitizerWorkerRequest,
  SanitizerWorkerResponse,
  WorkerSpecialFilterPageInfo,
} from './pdfSanitizerWorker';

export type SanitizeProgressCallback = (
  p: Omit<BackgroundSanitizeProgress, 'startedAt' | 'finishedAt'>
) => void;

const yieldToMain = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

export interface SanitizedPdfResult {
  cleanPdfBytes: Uint8Array;
  tierUsed: 1 | 2 | 3;
  wasRepairedOrUnlocked: boolean;
  warnings: string[];
  hasIngestableAnnotations?: boolean;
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

function stripPageDangerousActions(doc: PDFDocument, page: ReturnType<PDFDocument['getPages']>[number]): void {
  // Strip page-level Additional Actions (/AA) that can carry JavaScript triggers
  page.node.delete(PDFName.of('AA'));

  // Strip /AA, dangerous /A actions, and /RichMedia on non-widget /Annots while preserving all /Subtype /Widget
  // annotations (including /FT /Sig digital signatures, icon pushbuttons, and AF* format/calc scripts),
  // as well as /Link annotations, internal /GoTo actions, /Dest targets, and /URI actions.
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

function detectIngestableAnnotations(doc: PDFDocument): boolean {
  const acroForm = resolvePdfObj(doc, doc.catalog.get(PDFName.of('AcroForm')));
  if (acroForm instanceof PDFDict && acroForm.get(PDFName.of('XFA'))) {
    return true;
  }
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

async function verifySanitizedImagesWithPdfJs(
  cleanPdfBytes: Uint8Array,
  specialFilterPages: WorkerSpecialFilterPageInfo[],
  tierLabel: 'Tier 1' | 'Tier 2',
  onProgress?: SanitizeProgressCallback
): Promise<void> {
  if (typeof document === 'undefined') return;
  const desktop = getDesktopBridge();
  if (
    desktop &&
    (pageRenderCache.isPdfiumAvailable() || desktop.renderPageRgba || desktop.openPdfDiskFast)
  ) {
    return;
  }

  // Only verify pages carrying special compression streams (JBIG2 / JPX / CCITT / JBIG2Globals);
  // standard JPEG/PNG photos on blueprints and documents skip offscreen canvas verification.
  const imagePages = specialFilterPages.filter(
    (p) => p.hasSpecialFilter || p.hasJbig2Globals
  );
  if (imagePages.length === 0) return;

  const orderedPages = imagePages.slice(0, IMAGE_VERIFY_MAX_PAGES);
  const tier: 1 | 2 = tierLabel === 'Tier 1' ? 1 : 2;
  const total = orderedPages.length;

  onProgress?.({
    status: 'running',
    tier,
    stage: 'Verifying scanned images',
    completed: 0,
    total,
    fraction: 0.82,
  });

  await ensurePdfJsWorkerConfigured();
  const loadingTask = createPdfJsLoadingTask(cleanPdfBytes);
  let pdfDoc: pdfjsLib.PDFDocumentProxy | null = null;

  try {
    pdfDoc = await loadingTask.promise;

    for (let idx = 0; idx < orderedPages.length; idx++) {
      const imgInfo = orderedPages[idx];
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

      const completed = idx + 1;
      onProgress?.({
        status: 'running',
        tier,
        stage: 'Verifying scanned images',
        completed,
        total,
        fraction: 0.82 + 0.16 * (completed / total),
      });
      if (completed < total) {
        await yieldToMain();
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

async function sanitizePdfInPlaceWithPdfLib(
  srcDoc: PDFDocument,
  tier: 1 | 2,
  onProgress?: SanitizeProgressCallback
): Promise<{
  cleanPdfBytes: Uint8Array;
  cleanDoc: PDFDocument;
}> {
  const pages = srcDoc.getPages();
  const pageCount = pages.length;

  onProgress?.({
    status: 'running',
    tier,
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
    onProgress?.({
      status: 'running',
      tier,
      stage: 'Cleaning page actions',
      completed: end,
      total: pageCount,
      fraction: 0.2 + 0.55 * (end / pageCount),
    });
    if (end < pageCount) {
      await yieldToMain();
    }
  }

  onProgress?.({
    status: 'running',
    tier,
    stage: 'Finalizing PDF',
    completed: pageCount,
    total: pageCount,
    fraction: 0.8,
  });
  await yieldToMain();

  const cleanPdfBytes = await srcDoc.save({
    useObjectStreams: false,
    updateFieldAppearances: false,
  });
  return { cleanPdfBytes, cleanDoc: srcDoc };
}

async function rebuildCleanPdfWithPdfLib(
  srcDoc: PDFDocument,
  tier: 1 | 2,
  onProgress?: SanitizeProgressCallback
): Promise<{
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

  onProgress?.({
    status: 'running',
    tier,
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
    const lastIdx = end - 1;
    onProgress?.({
      status: 'running',
      tier,
      stage: 'Cleaning page actions',
      completed: lastIdx + 1,
      total: pageCount,
      fraction: 0.2 + 0.55 * ((lastIdx + 1) / pageCount),
    });
    if (end < pageCount) {
      await yieldToMain();
    }
  }

  reconcileCopiedAcroForm(srcDoc, cleanDoc);

  onProgress?.({
    status: 'running',
    tier,
    stage: 'Finalizing PDF',
    completed: pageCount,
    total: pageCount,
    fraction: 0.8,
  });
  await yieldToMain();

  const cleanPdfBytes = await cleanDoc.save({
    useObjectStreams: false,
    updateFieldAppearances: false,
  });
  return { cleanPdfBytes, cleanDoc };
}

async function sanitizeOrRebuildPdfWithPdfLib(
  srcDoc: PDFDocument,
  sourceBytes: Uint8Array,
  tier: 1 | 2,
  onProgress?: SanitizeProgressCallback
): Promise<{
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

  try {
    return await sanitizePdfInPlaceWithPdfLib(srcDoc, tier, onProgress);
  } catch (inPlaceErr) {
    console.warn(
      `[HezPDF Sanitizer] In-place Tier ${tier} sanitization failed; falling back to copyPages() rebuild:`,
      inPlaceErr
    );
    const fallbackSrcDoc = await PDFDocument.load(sourceBytes, {
      ignoreEncryption: false,
      throwOnInvalidObject: false,
      updateMetadata: false,
    });
    return rebuildCleanPdfWithPdfLib(fallbackSrcDoc, tier, onProgress);
  }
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

let nextSanitizerWorkerJobId = 1;

interface Tier1WorkerResult {
  cleanPdfBytes: Uint8Array;
  specialFilterPages: WorkerSpecialFilterPageInfo[];
  hasIngestableAnnotations: boolean;
}

class SanitizerWorkerUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SanitizerWorkerUnavailableError';
  }
}

function runTier1InWebWorker(
  rawBytes: Uint8Array,
  onProgress?: SanitizeProgressCallback
): Promise<Tier1WorkerResult> {
  if (typeof Worker === 'undefined') {
    return Promise.reject(new SanitizerWorkerUnavailableError('Web Worker API unavailable'));
  }

  return new Promise<Tier1WorkerResult>((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./pdfSanitizerWorker.ts', import.meta.url), {
        type: 'module',
      });
    } catch (spawnErr) {
      reject(
        new SanitizerWorkerUnavailableError(
          spawnErr instanceof Error ? spawnErr.message : String(spawnErr)
        )
      );
      return;
    }

    const jobId = nextSanitizerWorkerJobId++;
    let settled = false;
    let receivedAnyMessage = false;

    const cleanup = () => {
      try {
        worker.terminate();
      } catch {
        // ignore
      }
    };

    worker.onmessage = (event: MessageEvent<SanitizerWorkerResponse>) => {
      const msg = event.data;
      if (!msg || msg.id !== jobId) return;
      receivedAnyMessage = true;

      if (msg.type === 'progress') {
        onProgress?.(msg.progress);
        return;
      }

      if (settled) return;
      settled = true;
      cleanup();

      if (msg.type === 'done') {
        resolve({
          cleanPdfBytes: new Uint8Array(msg.cleanBuffer),
          specialFilterPages: msg.specialFilterPages,
          hasIngestableAnnotations: msg.hasIngestableAnnotations,
        });
      } else {
        reject(new Error(msg.message || 'Tier 1 worker sanitization failed.'));
      }
    };

    worker.onerror = (errEvent) => {
      if (settled) return;
      settled = true;
      cleanup();
      const errMsg = errEvent.message || 'Tier 1 sanitizer worker crashed';
      if (!receivedAnyMessage) {
        reject(new SanitizerWorkerUnavailableError(errMsg));
      } else {
        reject(new Error(errMsg));
      }
    };

    worker.onmessageerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new SanitizerWorkerUnavailableError('Tier 1 sanitizer worker message serialization error'));
    };

    try {
      // Transfer a cloned ArrayBuffer so the main thread retains its original bytes untouched
      const rawBuffer = rawBytes.slice().buffer;
      const req: SanitizerWorkerRequest = { id: jobId, rawBuffer };
      worker.postMessage(req, [rawBuffer]);
    } catch (postErr) {
      if (!settled) {
        settled = true;
        cleanup();
        reject(
          new SanitizerWorkerUnavailableError(
            postErr instanceof Error ? postErr.message : String(postErr)
          )
        );
      }
    }
  });
}

async function runTier1OnMainThread(
  rawBytes: Uint8Array,
  onProgress?: SanitizeProgressCallback
): Promise<SanitizedPdfResult> {
  onProgress?.({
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
  if (srcDoc.getPageCount() <= 0) {
    throw new Error('PDF has no pages; escalating to Tier 2.');
  }

  const { cleanPdfBytes, cleanDoc } = await sanitizeOrRebuildPdfWithPdfLib(
    srcDoc,
    rawBytes,
    1,
    onProgress
  );
  const specialFilterPages = findImageXObjectPages(cleanDoc).filter(
    (p) => p.hasSpecialFilter || p.hasJbig2Globals
  );
  const hasIngestableAnnotations = detectIngestableAnnotations(cleanDoc);
  await verifySanitizedImagesWithPdfJs(cleanPdfBytes, specialFilterPages, 'Tier 1', onProgress);

  return {
    cleanPdfBytes,
    tierUsed: 1,
    wasRepairedOrUnlocked: false,
    warnings: [],
    hasIngestableAnnotations,
  };
}

/**
 * Tier 1: Fast Native Vector Sanitization (pdf-lib, offloaded to a Web Worker)
 */
async function runTier1VectorSanitization(
  rawBytes: Uint8Array,
  onProgress?: SanitizeProgressCallback
): Promise<SanitizedPdfResult> {
  if (typeof Worker !== 'undefined') {
    try {
      const workerResult = await runTier1InWebWorker(rawBytes, onProgress);
      if (workerResult.specialFilterPages.length > 0) {
        await verifySanitizedImagesWithPdfJs(
          workerResult.cleanPdfBytes,
          workerResult.specialFilterPages,
          'Tier 1',
          onProgress
        );
      }
      return {
        cleanPdfBytes: workerResult.cleanPdfBytes,
        tierUsed: 1,
        wasRepairedOrUnlocked: false,
        warnings: [],
        hasIngestableAnnotations: workerResult.hasIngestableAnnotations,
      };
    } catch (workerErr) {
      if (!(workerErr instanceof SanitizerWorkerUnavailableError)) {
        throw workerErr;
      }
      console.warn('Sanitizer Web Worker unavailable; falling back to main-thread Tier 1:', workerErr);
    }
  }

  return runTier1OnMainThread(rawBytes, onProgress);
}

/**
 * Tier 2: Structural Repair & Decryption (@arshad-shah/qpdf-wasm — Lazy-Loaded)
 */
async function runTier2QpdfSanitization(
  rawBytes: Uint8Array,
  onPasswordPrompt?: PdfPasswordPromptFn,
  onDecryptedBytes?: (bytes: Uint8Array) => void,
  onProgress?: SanitizeProgressCallback
): Promise<SanitizedPdfResult> {
  onProgress?.({
    status: 'running',
    tier: 2,
    stage: 'Repairing & unlocking PDF',
    completed: 0,
    total: 1,
    fraction: 0.05,
  });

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

  onProgress?.({
    status: 'running',
    tier: 2,
    stage: 'Repairing & unlocking PDF',
    completed: 0,
    total: 1,
    fraction: 0.1,
  });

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

  onProgress?.({
    status: 'running',
    tier: 2,
    stage: 'Repairing & unlocking PDF',
    completed: 0,
    total: 1,
    fraction: 0.13,
  });

  const repairedDoc = await PDFDocument.load(normalizedBytes, {
    ignoreEncryption: false,
    throwOnInvalidObject: false,
    updateMetadata: false,
  });

  if (repairedDoc.isEncrypted || repairedDoc.getPageCount() <= 0) {
    throw new Error('Repaired PDF remains encrypted or has zero pages.');
  }

  const { cleanPdfBytes, cleanDoc } = await sanitizeOrRebuildPdfWithPdfLib(
    repairedDoc,
    normalizedBytes,
    2,
    onProgress
  );
  const specialFilterPages = findImageXObjectPages(cleanDoc).filter(
    (p) => p.hasSpecialFilter || p.hasJbig2Globals
  );
  const hasIngestableAnnotations = detectIngestableAnnotations(cleanDoc);
  await verifySanitizedImagesWithPdfJs(cleanPdfBytes, specialFilterPages, 'Tier 2', onProgress);

  return {
    cleanPdfBytes,
    tierUsed: 2,
    wasRepairedOrUnlocked: true,
    warnings: collectedWarnings,
    hasIngestableAnnotations,
  };
}

/**
 * Tier 3: Visual Sanitization Fallback (pdfjs-dist Canvas Rebuild)
 */
async function runTier3VisualSanitization(
  rawBytes: Uint8Array,
  onPasswordPrompt?: PdfPasswordPromptFn,
  onProgress?: SanitizeProgressCallback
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

    const totalPages = pdfDoc.numPages;
    onProgress?.({
      status: 'running',
      tier: 3,
      stage: 'Rebuilding pages visually',
      completed: 0,
      total: totalPages,
      fraction: 0,
    });

    const rebuiltDoc = await PDFDocument.create({ updateMetadata: false });

    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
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

      onProgress?.({
        status: 'running',
        tier: 3,
        stage: 'Rebuilding pages visually',
        completed: pageNum,
        total: totalPages,
        fraction: pageNum / totalPages,
      });
      if (pageNum < totalPages) {
        await yieldToMain();
      }
    }

    const cleanPdfBytes = await rebuiltDoc.save({
      useObjectStreams: false,
      updateFieldAppearances: false,
    });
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
  onPasswordPrompt?: PdfPasswordPromptFn,
  onProgress?: SanitizeProgressCallback
): Promise<SanitizedPdfResult> {
  let lastTotal = 1;
  const emitProgress: SanitizeProgressCallback | undefined = onProgress
    ? (p) => {
        if (p.total > 0) lastTotal = p.total;
        onProgress(p);
      }
    : undefined;

  const logResult = (result: SanitizedPdfResult): SanitizedPdfResult => {
    emitProgress?.({
      status: 'done',
      tier: result.tierUsed,
      stage: 'Complete',
      completed: lastTotal,
      total: lastTotal,
      fraction: 1,
    });
    console.info(
      `[HezPDF Sanitizer] Document normalized via Tier ${result.tierUsed}` +
        (result.wasRepairedOrUnlocked ? ' (repaired/unlocked)' : '') +
        (result.warnings.length ? ` — Warnings: ${result.warnings.join('; ')}` : '')
    );
    return result;
  };

  try {
    return logResult(await runTier1VectorSanitization(rawBytes, emitProgress));
  } catch (tier1Err) {
    console.info('Tier 1 PDF sanitization escalated to Tier 2:', tier1Err);
  }

  let tier2DecryptedBytes: Uint8Array | null = null;
  try {
    return logResult(
      await runTier2QpdfSanitization(
        rawBytes,
        onPasswordPrompt,
        (bytes) => {
          tier2DecryptedBytes = bytes;
        },
        emitProgress
      )
    );
  } catch (tier2Err) {
    if (tier2Err instanceof PdfPasswordCancelledError) {
      throw tier2Err;
    }
    console.warn('Tier 2 qpdf sanitization escalated to Tier 3:', tier2Err);
  }

  if (tier2DecryptedBytes) {
    try {
      return logResult(
        await runTier3VisualSanitization(tier2DecryptedBytes, onPasswordPrompt, emitProgress)
      );
    } catch (decryptedTier3Err) {
      if (decryptedTier3Err instanceof PdfPasswordCancelledError) {
        throw decryptedTier3Err;
      }
      console.warn('Tier 3 on Tier-2 output escalated to Tier 3 on raw bytes:', decryptedTier3Err);
    }
  }

  return logResult(await runTier3VisualSanitization(rawBytes, onPasswordPrompt, emitProgress));
}
