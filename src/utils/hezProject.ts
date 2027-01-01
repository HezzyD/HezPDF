import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
  decodePDFRawStream,
  degrees,
} from 'pdf-lib';
import {
  DistanceScale,
  DocumentPrintMarginSettings,
  DocumentViewMode,
  ExportSanitizationSummary,
  FitMode,
  ImportedPageGroup,
  MeasureSettings,
  OcrPageState,
  OcrResultBlock,
  PageDimension,
  PageQueue,
  PageTabOrderMode,
  PdfAnnotation,
  PrintHistoryEntry,
  VectorLineSnapTarget,
  ZoomMode,
} from '../types/pdf';
import { isFormFieldType } from './styleCapabilities';
import { sanitizeDocumentPrintMarginSettings } from './printMarginSettings';
import { normalizeImportedPageGroups } from './pageGroups';
import { sanitizePageQueues } from './pageQueues';
import { ingestPdfAnnotations } from './pdfIngestion';
import { deduplicateIccProfiles, pruneUnreferencedObjects } from './pdfCompression';
import { applyFlattenedAnnotationsToDoc, writeAcroFormFieldsToPdf } from './pdfOperations';
import {
  createPdfJsLoadingTask,
  ensurePdfJsWorkerConfigured,
  wasPdfJsPasswordCancelled,
} from './pdfJsConfig';
import { getDesktopBridge } from './desktopBridge';
import { pageRenderCache } from './pageRenderCache';
import {
  PdfPasswordCancelledError,
  PdfPasswordPromptFn,
  SanitizedPdfResult,
  sanitizeAndNormalizePdf,
} from './pdfSanitizer';

export const HEZ_PROJECT_FILENAME = 'hezpdf-project.hez';
export const HEZ_ORIGINALS_PDF_FILENAME = 'hezpdf-originals.pdf';
export const HEZ_CATALOG_KEY = 'HezProject';
export const HEZ_OVERLAY_KEY = 'HezOverlay';
const HEZ_MAGIC = 'HEZPDF_PROJECT';
const HEZ_VERSION = 1;
const HEZ_SCHEMA_VERSION = 2;

const verifiedCleanBaseBytes = new WeakSet<Uint8Array>();

export interface HezOriginalPagesDelta {
  attachmentName: string | null;
  pageNumbers: number[];
}

export interface HezUserModifications {
  currentPage: number;
  scale: number;
  fitMode: FitMode;
  zoomMode: ZoomMode;
  scrollLeft: number;
  scrollTop: number;
  pageDimensions: Record<number, PageDimension>;
  distanceScale: DistanceScale;
  measureSettings: MeasureSettings;
  importedPageGroups?: ImportedPageGroup[];
  pageQueues?: PageQueue[];
  activePageQueueId?: string | null;
  printHistory?: PrintHistoryEntry[];
  printMarginSettings?: DocumentPrintMarginSettings;
  viewMode?: DocumentViewMode;
  viewModeUserOverridden?: boolean;
  previousViewMode?: 'default' | 'blueprint';
  modifiedAt: number;
}

export interface HezProjectPayload {
  magic: typeof HEZ_MAGIC;
  version: typeof HEZ_VERSION;
  schemaVersion?: number;
  storageFormat?: 'catalog-hez-overlay' | 'embedded-delta' | 'legacy-base64';
  exportedAt: number;
  fileName: string;
  originalPagesDelta?: HezOriginalPagesDelta;
  /** Legacy Base64 payloads kept optional for 100% backward compatibility on load */
  rawPdfBase64?: string;
  originalPdfBase64?: string;
  workingPdfBase64?: string;
  annotations: PdfAnnotation[];
  vectorLines: PdfAnnotation[];
  textLayers: Array<{
    id: string;
    type: string;
    pageNumber: number;
    text: string;
  }>;
  ocrBlocks: OcrResultBlock[];
  ocrPageMeta?: Record<number, OcrPageState>;
  detectedLinesByPage?: Record<number, VectorLineSnapTarget[]>;
  importedPageGroups?: ImportedPageGroup[];
  pageQueues?: PageQueue[];
  activePageQueueId?: string | null;
  printHistory?: PrintHistoryEntry[];
  printMarginSettings?: DocumentPrintMarginSettings;
  pageTabOrders?: Record<number, PageTabOrderMode>;
  calculationOrder?: string[];
  hasCustomFormJs?: boolean;
  userModifications: HezUserModifications;
}

export interface ExtractedHezProject {
  /** True when a valid .hez project payload was restored from /HezProject or legacy embedded files */
  hasHezProject: boolean;
  /** Alias for hasHezProject kept for backward compatibility */
  isHezProject: boolean;
  /** Clean base PDF bytes with any /HezOverlay streams stripped (or raw/cleaned PDF if non-.hez) */
  cleanPdfBytes: Uint8Array;
  /** Parsed .hez project payload when hasHezProject is true, otherwise null */
  project: HezProjectPayload | null;
  /** Number of /HezOverlay visual streams stripped during load */
  strippedOverlayCount?: number;
  originalRawPdfBytes: Uint8Array;
  workingPdfBytes: Uint8Array;
  pageCount: number;
  annotations: PdfAnnotation[];
  ocrBlocks: OcrResultBlock[];
  ocrPageMeta?: Record<number, OcrPageState>;
  detectedLinesByPage?: Record<number, VectorLineSnapTarget[]>;
  importedPageGroups?: ImportedPageGroup[];
  pageQueues?: PageQueue[];
  activePageQueueId?: string | null;
  printHistory?: PrintHistoryEntry[];
  printMarginSettings?: DocumentPrintMarginSettings;
  userModifications?: Partial<HezUserModifications>;
  sanitization?: SanitizedPdfResult;
  needsBackgroundSanitization?: boolean;
  hasXfaForm?: boolean;
  pageTabOrders?: Record<number, PageTabOrderMode>;
  calculationOrder?: string[];
  hasCustomFormJs?: boolean;
  timings?: {
    hezInspectMs: number;
    probePdfJsMs: number;
  };
}

const MAX_PRINT_HISTORY_ENTRIES = 100;

export function sanitizePrintHistory(raw: unknown): PrintHistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: PrintHistoryEntry[] = [];
  const seenIds = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<PrintHistoryEntry>;
    if (typeof rec.id !== 'string' || !rec.id.trim() || seenIds.has(rec.id)) continue;
    if (typeof rec.printedAt !== 'number' || !Number.isFinite(rec.printedAt)) continue;
    if (!Array.isArray(rec.pages)) continue;
    const cleanPages = rec.pages
      .filter((p): p is number => typeof p === 'number' && Number.isFinite(p) && p >= 1)
      .map((p) => Math.floor(p));
    if (cleanPages.length === 0) continue;
    if (!rec.settings || typeof rec.settings !== 'object') continue;
    const cleanSheets = Array.isArray(rec.sheetNumbers)
      ? rec.sheetNumbers.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      : undefined;
    seenIds.add(rec.id);
    out.push({
      id: rec.id,
      printedAt: rec.printedAt,
      pages: cleanPages,
      pageRangeLabel:
        typeof rec.pageRangeLabel === 'string' && rec.pageRangeLabel.trim()
          ? rec.pageRangeLabel
          : cleanPages.join(', '),
      ...(cleanSheets && cleanSheets.length > 0 ? { sheetNumbers: cleanSheets } : {}),
      sourceLabel:
        typeof rec.sourceLabel === 'string' && rec.sourceLabel.trim()
          ? rec.sourceLabel
          : 'Print',
      paperLabel:
        typeof rec.paperLabel === 'string' && rec.paperLabel.trim()
          ? rec.paperLabel
          : 'Letter',
      paperWidthIn:
        typeof rec.paperWidthIn === 'number' && Number.isFinite(rec.paperWidthIn) && rec.paperWidthIn > 0
          ? rec.paperWidthIn
          : 8.5,
      paperHeightIn:
        typeof rec.paperHeightIn === 'number' && Number.isFinite(rec.paperHeightIn) && rec.paperHeightIn > 0
          ? rec.paperHeightIn
          : 11,
      effectiveScalePct:
        typeof rec.effectiveScalePct === 'number' &&
        Number.isFinite(rec.effectiveScalePct) &&
        rec.effectiveScalePct > 0
          ? rec.effectiveScalePct
          : 100,
      settings: rec.settings,
    });
    if (out.length >= MAX_PRINT_HISTORY_ENTRIES) break;
  }
  return out;
}

export function uint8ToBase64(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x8000; // 32KB chunks prevent call-stack overflow
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, i + CHUNK_SIZE);
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

export function base64ToUint8(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function areBytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function resolvePdfObj(doc: PDFDocument, value: unknown): unknown {
  let curr = value;
  let guard = 0;
  while (curr instanceof PDFRef && guard < 8) {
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

function isHezFileName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return lower === HEZ_PROJECT_FILENAME || lower.endsWith('.hez');
}

function isHezOriginalsFileName(name: string): boolean {
  return name.trim().toLowerCase() === HEZ_ORIGINALS_PDF_FILENAME;
}

function isHezManagedAttachmentName(name: string): boolean {
  return isHezFileName(name) || isHezOriginalsFileName(name);
}

function getFileSpecName(doc: PDFDocument, fileSpec: PDFDict): string {
  const uf = decodePdfStringObj(resolvePdfObj(doc, fileSpec.get(PDFName.of('UF'))));
  if (uf) return uf;
  return decodePdfStringObj(resolvePdfObj(doc, fileSpec.get(PDFName.of('F'))));
}

function isHezOverlayStreamObj(doc: PDFDocument, obj: unknown): boolean {
  const resolved = resolvePdfObj(doc, obj);
  if (!(resolved instanceof PDFStream)) return false;
  const flag = resolvePdfObj(doc, resolved.dict.get(PDFName.of(HEZ_OVERLAY_KEY)));
  return flag === PDFBool.True || (flag instanceof PDFBool && flag.asBoolean());
}

/**
 * Inspects every page's `/Contents` array (and direct stream entry) and removes
 * any stream whose dictionary has `/HezOverlay true`, returning both whether
 * anything was stripped and the exact stream count removed.
 */
function stripHezOverlayStreamsWithCount(pdfDoc: PDFDocument): {
  stripped: boolean;
  count: number;
} {
  let count = 0;
  const pages = pdfDoc.getPages();
  for (let pageIdx = 0; pageIdx < pages.length; pageIdx++) {
    const page = pages[pageIdx];
    const rawContents = page.node.get(PDFName.of('Contents'));
    if (!rawContents) continue;

    const resolved = resolvePdfObj(pdfDoc, rawContents);
    if (resolved instanceof PDFArray) {
      const kept: Array<ReturnType<PDFArray['get']>> = [];
      let pageStripped = 0;
      for (let i = 0; i < resolved.size(); i++) {
        const entry = resolved.get(i);
        if (isHezOverlayStreamObj(pdfDoc, entry)) {
          pageStripped++;
          continue;
        }
        kept.push(entry);
      }
      if (pageStripped > 0) {
        count += pageStripped;
        if (kept.length === 0) {
          page.node.delete(PDFName.of('Contents'));
        } else {
          page.node.set(PDFName.of('Contents'), pdfDoc.context.obj(kept));
        }
      }
    } else if (isHezOverlayStreamObj(pdfDoc, rawContents)) {
      count++;
      page.node.delete(PDFName.of('Contents'));
    }
  }
  return { stripped: count > 0, count };
}

/**
 * Inspects every page's `/Contents` array, removes any stream whose dictionary
 * has `/HezOverlay === true`, and returns whether anything was stripped.
 */
export function stripHezOverlayStreams(pdfDoc: PDFDocument): boolean {
  return stripHezOverlayStreamsWithCount(pdfDoc).stripped;
}

function decodePdfStreamToBytes(streamObj: unknown): Uint8Array | null {
  if (!(streamObj instanceof PDFStream)) return null;
  if (streamObj instanceof PDFRawStream) {
    try {
      return decodePDFRawStream(streamObj).decode();
    } catch {
      return streamObj.getContents();
    }
  }
  return streamObj.getContents();
}

function stripExistingHezAttachments(doc: PDFDocument): void {
  const removedRefs = new Set<string>();

  const pruneNameTreeNode = (nodeObj: unknown) => {
    const node = resolvePdfObj(doc, nodeObj);
    if (!(node instanceof PDFDict)) return;

    const namesArr = resolvePdfObj(doc, node.get(PDFName.of('Names')));
    if (namesArr instanceof PDFArray) {
      const kept: Array<ReturnType<PDFArray['get']>> = [];
      for (let i = 0; i + 1 < namesArr.size(); i += 2) {
        const keyObj = namesArr.get(i);
        const valObj = namesArr.get(i + 1);
        const keyStr = decodePdfStringObj(resolvePdfObj(doc, keyObj));
        const valDict = resolvePdfObj(doc, valObj);
        const specName = valDict instanceof PDFDict ? getFileSpecName(doc, valDict) : '';
        if (isHezManagedAttachmentName(keyStr) || isHezManagedAttachmentName(specName)) {
          if (valObj instanceof PDFRef) {
            removedRefs.add(valObj.toString());
          }
          continue;
        }
        kept.push(keyObj, valObj);
      }
      if (kept.length !== namesArr.size()) {
        node.set(PDFName.of('Names'), doc.context.obj(kept));
      }
    }

    const kidsArr = resolvePdfObj(doc, node.get(PDFName.of('Kids')));
    if (kidsArr instanceof PDFArray) {
      for (let i = 0; i < kidsArr.size(); i++) {
        pruneNameTreeNode(kidsArr.get(i));
      }
    }
  };

  const namesDict = resolvePdfObj(doc, doc.catalog.get(PDFName.of('Names')));
  if (namesDict instanceof PDFDict) {
    const embeddedFiles = resolvePdfObj(doc, namesDict.get(PDFName.of('EmbeddedFiles')));
    if (embeddedFiles) {
      pruneNameTreeNode(embeddedFiles);
    }
  }

  const afArr = resolvePdfObj(doc, doc.catalog.get(PDFName.of('AF')));
  if (afArr instanceof PDFArray) {
    const keptAf: Array<ReturnType<PDFArray['get']>> = [];
    for (let i = 0; i < afArr.size(); i++) {
      const item = afArr.get(i);
      if (item instanceof PDFRef && removedRefs.has(item.toString())) {
        continue;
      }
      const resolvedItem = resolvePdfObj(doc, item);
      if (
        resolvedItem instanceof PDFDict &&
        isHezManagedAttachmentName(getFileSpecName(doc, resolvedItem))
      ) {
        continue;
      }
      keptAf.push(item);
    }
    if (keptAf.length !== afArr.size()) {
      doc.catalog.set(PDFName.of('AF'), doc.context.obj(keptAf));
    }
  }
}

async function reconstructCleanPdfFromDelta(
  outerBytes: Uint8Array,
  deltaPdfBytes: Uint8Array | null,
  pageNumbers: number[],
  passwordPrompt?: PdfPasswordPromptFn
): Promise<Uint8Array> {
  let outerDoc: PDFDocument;
  try {
    outerDoc = await PDFDocument.load(outerBytes, {
      ignoreEncryption: true,
      throwOnInvalidObject: false,
      updateMetadata: false,
    });
  } catch {
    const sanitized = await sanitizeAndNormalizePdf(outerBytes, passwordPrompt);
    outerDoc = await PDFDocument.load(sanitized.cleanPdfBytes, {
      ignoreEncryption: true,
      throwOnInvalidObject: false,
      updateMetadata: false,
    });
  }

  stripHezOverlayStreams(outerDoc);
  outerDoc.catalog.delete(PDFName.of(HEZ_CATALOG_KEY));
  stripExistingHezAttachments(outerDoc);

  if (pageNumbers.length > 0 && deltaPdfBytes && deltaPdfBytes.byteLength > 0) {
    const deltaDoc = await PDFDocument.load(deltaPdfBytes, {
      ignoreEncryption: true,
      throwOnInvalidObject: false,
      updateMetadata: false,
    });
    const outerCount = outerDoc.getPageCount();
    const deltaCount = deltaDoc.getPageCount();
    const validPairs: Array<{ targetIdx: number; deltaIdx: number }> = [];
    for (let i = 0; i < pageNumbers.length && i < deltaCount; i++) {
      const p = pageNumbers[i];
      if (Number.isInteger(p) && p >= 1 && p <= outerCount) {
        validPairs.push({ targetIdx: p - 1, deltaIdx: i });
      }
    }
    if (validPairs.length > 0) {
      const cleanPages = await outerDoc.copyPages(
        deltaDoc,
        validPairs.map((pair) => pair.deltaIdx)
      );
      for (let i = 0; i < validPairs.length; i++) {
        const targetIdx = validPairs[i].targetIdx;
        // Insert clean page before the flattened page, then remove the shifted flattened page
        // so the document page count never drops to zero (safe even for 1-page PDFs).
        outerDoc.insertPage(targetIdx, cleanPages[i]);
        outerDoc.removePage(targetIdx + 1);
      }
    }
  }

  return outerDoc.save({ useObjectStreams: false, updateFieldAppearances: false });
}

function isValidParsedHezPayload(parsed: unknown): parsed is Partial<HezProjectPayload> {
  if (!parsed || typeof parsed !== 'object') return false;
  const rec = parsed as Partial<HezProjectPayload>;
  if (rec.magic === HEZ_MAGIC) return true;
  if (
    typeof rec.schemaVersion === 'number' &&
    Array.isArray(rec.annotations)
  ) {
    return true;
  }
  return false;
}

function hydrateExtractedFieldsFromPayload(
  parsed: Partial<HezProjectPayload>,
  resolvedPageCount: number
) {
  const annotations = Array.isArray(parsed.annotations)
    ? (parsed.annotations as PdfAnnotation[])
    : [];
  const ocrBlocks = Array.isArray(parsed.ocrBlocks)
    ? (parsed.ocrBlocks as OcrResultBlock[])
    : [];
  const ocrPageMeta =
    parsed.ocrPageMeta && typeof parsed.ocrPageMeta === 'object'
      ? (parsed.ocrPageMeta as Record<number, OcrPageState>)
      : {};
  const detectedLinesByPage =
    parsed.detectedLinesByPage && typeof parsed.detectedLinesByPage === 'object'
      ? (parsed.detectedLinesByPage as Record<number, VectorLineSnapTarget[]>)
      : {};
  const rawImportedGroups = Array.isArray(parsed.importedPageGroups)
    ? (parsed.importedPageGroups as ImportedPageGroup[])
    : Array.isArray(parsed.userModifications?.importedPageGroups)
    ? (parsed.userModifications?.importedPageGroups as ImportedPageGroup[])
    : undefined;
  const importedPageGroups = normalizeImportedPageGroups(
    rawImportedGroups,
    resolvedPageCount,
    parsed.fileName || 'Document.pdf'
  );
  const rawQueues = Array.isArray(parsed.pageQueues)
    ? parsed.pageQueues
    : Array.isArray(parsed.userModifications?.pageQueues)
    ? parsed.userModifications.pageQueues
    : [];
  const pageQueues = sanitizePageQueues(rawQueues, resolvedPageCount);
  const rawActiveQId =
    typeof parsed.activePageQueueId === 'string'
      ? parsed.activePageQueueId
      : typeof parsed.userModifications?.activePageQueueId === 'string'
      ? parsed.userModifications.activePageQueueId
      : null;
  const activePageQueueId =
    rawActiveQId && pageQueues.some((q) => q.id === rawActiveQId)
      ? rawActiveQId
      : pageQueues[0]?.id ?? null;
  const rawPrintHistory = Array.isArray(parsed.printHistory)
    ? parsed.printHistory
    : Array.isArray(parsed.userModifications?.printHistory)
    ? parsed.userModifications.printHistory
    : [];
  const printHistory = sanitizePrintHistory(rawPrintHistory);
  const rawPrintMarginSettings =
    parsed.printMarginSettings ?? parsed.userModifications?.printMarginSettings;
  const printMarginSettings =
    rawPrintMarginSettings && typeof rawPrintMarginSettings === 'object'
      ? sanitizeDocumentPrintMarginSettings(rawPrintMarginSettings)
      : undefined;

  return {
    annotations,
    ocrBlocks,
    ocrPageMeta,
    detectedLinesByPage,
    importedPageGroups,
    pageQueues,
    activePageQueueId,
    printHistory,
    printMarginSettings,
    userModifications: parsed.userModifications,
  };
}

export function hydrateHezPayloadFromJson(
  payloadJson: string,
  resolvedPageCount: number
): ({ project: HezProjectPayload } & ReturnType<typeof hydrateExtractedFieldsFromPayload>) | null {
  if (!payloadJson || typeof payloadJson !== 'string') return null;
  try {
    const parsed = JSON.parse(payloadJson) as unknown;
    if (!isValidParsedHezPayload(parsed)) return null;
    const safePageCount = Math.max(1, Math.floor(resolvedPageCount || 1));
    return {
      project: parsed as HezProjectPayload,
      ...hydrateExtractedFieldsFromPayload(parsed, safePageCount),
    };
  } catch (err) {
    console.warn('[HezPDF] Failed to parse fast-extracted /HezProject JSON payload:', err);
    return null;
  }
}

async function mergeExternalAnnotations(
  basePdfBytes: Uint8Array,
  restoredAnnotations: PdfAnnotation[]
): Promise<{
  pdfBytes: Uint8Array;
  annotations: PdfAnnotation[];
  ingestedCount: number;
  hasXfaForm?: boolean;
  pageTabOrders?: Record<number, PageTabOrderMode>;
  calculationOrder?: string[];
  hasCustomFormJs?: boolean;
}> {
  let ingested: {
    cleanedBytes: Uint8Array;
    ingestedAnnotations: PdfAnnotation[];
    hasXfaForm?: boolean;
    pageTabOrders?: Record<number, PageTabOrderMode>;
    calculationOrder?: string[];
    hasCustomFormJs?: boolean;
  };
  try {
    ingested = await ingestPdfAnnotations(basePdfBytes);
  } catch (err) {
    console.warn('[HezPDF] Failed ingesting external PDF annotations on .hez restore:', err);
    ingested = {
      cleanedBytes: basePdfBytes,
      ingestedAnnotations: [],
      hasXfaForm: false,
      pageTabOrders: {},
    };
  }

  if (ingested.ingestedAnnotations.length === 0) {
    return {
      pdfBytes: basePdfBytes,
      annotations: restoredAnnotations,
      ingestedCount: 0,
      hasXfaForm: Boolean(ingested.hasXfaForm),
      pageTabOrders: ingested.pageTabOrders,
      calculationOrder: ingested.calculationOrder,
      hasCustomFormJs: Boolean(ingested.hasCustomFormJs),
    };
  }

  const existingIds = new Set(restoredAnnotations.map((a) => a.id));
  const merged = [
    ...restoredAnnotations,
    ...ingested.ingestedAnnotations.filter((a) => !existingIds.has(a.id)),
  ];

  return {
    pdfBytes: ingested.cleanedBytes,
    annotations: merged,
    ingestedCount: ingested.ingestedAnnotations.length,
    hasXfaForm: Boolean(ingested.hasXfaForm),
    pageTabOrders: ingested.pageTabOrders,
    calculationOrder: ingested.calculationOrder,
    hasCustomFormJs: Boolean(ingested.hasCustomFormJs),
  };
}

function matchAsciiMarkerAt(bytes: Uint8Array, start: number, lowerMarker: string): boolean {
  const len = lowerMarker.length;
  if (start < 0 || start + len > bytes.length) return false;
  for (let i = 0; i < len; i++) {
    const expected = lowerMarker.charCodeAt(i);
    const actual = bytes[start + i];
    if (expected >= 0x61 && expected <= 0x7a) {
      if ((actual | 0x20) !== expected) return false;
    } else if (actual !== expected) {
      return false;
    }
  }
  return true;
}

/**
 * Fast linear raw-byte pre-scan (<5 ms even on 135 MB PDFs) using native
 * Uint8Array.prototype.indexOf (SIMD memchr) anchored on 'z'/'Z', which appears
 * in all HezPDF markers (`/HezProject`, `/HezOverlay`, `hezpdf`, `.hez`).
 */
function hasPotentialHezMarker(bytes: Uint8Array): boolean {
  const len = bytes.length;
  if (len < 4) return false;

  const checkAtZ = (zIdx: number): boolean =>
    matchAsciiMarkerAt(bytes, zIdx - 3, '/hezproject') ||
    matchAsciiMarkerAt(bytes, zIdx - 3, '/hezoverlay') ||
    matchAsciiMarkerAt(bytes, zIdx - 2, 'hezpdf') ||
    matchAsciiMarkerAt(bytes, zIdx - 3, '.hez');

  // Primary pass: lowercase 'z' (0x7a) matches /HezProject, /HezOverlay, hezpdf, .hez
  let pos = 0;
  while (pos < len) {
    const idx = bytes.indexOf(0x7a, pos);
    if (idx === -1) break;
    if (checkAtZ(idx)) return true;
    pos = idx + 1;
  }

  // Fallback pass: uppercase 'Z' (0x5a) for case-insensitive markers (HEZPDF, .HEZ, etc.)
  pos = 0;
  while (pos < len) {
    const idx = bytes.indexOf(0x5a, pos);
    if (idx === -1) break;
    if (checkAtZ(idx)) return true;
    pos = idx + 1;
  }

  return false;
}

/**
 * Inspects opened PDF (or .hez) bytes for HezPDF project payloads without relying
 * on file extension:
 * 0. Fast raw-byte pre-scan for `/HezProject`, `/HezOverlay`, `hezpdf`, or `.hez`.
 *    Skips expensive `PDFDocument.load()` on normal PDFs with zero HezPDF markers.
 * 1. Checks `pdfDoc.catalog.get(PDFName.of('HezProject'))` first (FlateDecode stream).
 * 2. Falls back to legacy Catalog -> Names -> EmbeddedFiles (Names arrays + Kids nodes,
 *    matching both F and UF keys) and Catalog -> AF.
 * When a valid .hez payload is found, strips all `/HezOverlay true` streams so
 * HezPDF renders only the clean base PDF without ghost ink.
 */
async function inspectAndRestoreHezProject(
  incomingBytes: Uint8Array,
  passwordPrompt?: PdfPasswordPromptFn
): Promise<ExtractedHezProject | null> {
  if (!hasPotentialHezMarker(incomingBytes)) {
    return {
      hasHezProject: false,
      isHezProject: false,
      cleanPdfBytes: incomingBytes,
      project: null,
      originalRawPdfBytes: incomingBytes,
      workingPdfBytes: incomingBytes,
      pageCount: 0,
      annotations: [],
      ocrBlocks: [],
      ocrPageMeta: {},
      detectedLinesByPage: {},
      pageQueues: [],
      activePageQueueId: null,
      printHistory: [],
      needsBackgroundSanitization: true,
    };
  }

  let pdfDoc: PDFDocument;
  try {
    pdfDoc = await PDFDocument.load(incomingBytes, {
      ignoreEncryption: true,
      throwOnInvalidObject: false,
      updateMetadata: false,
    });
  } catch {
    return null;
  }

  // 1. Primary path: Direct PDF Catalog `/HezProject` compressed JSON stream
  try {
    const catalogHezEntry = resolvePdfObj(pdfDoc, pdfDoc.catalog.get(PDFName.of(HEZ_CATALOG_KEY)));
    const catalogHezBytes = decodePdfStreamToBytes(catalogHezEntry);
    if (catalogHezBytes && catalogHezBytes.byteLength > 0) {
      const jsonText = new TextDecoder('utf-8').decode(catalogHezBytes);
      const parsed = JSON.parse(jsonText) as unknown;
      if (isValidParsedHezPayload(parsed)) {
        const { count: strippedOverlayCount } = stripHezOverlayStreamsWithCount(pdfDoc);
        pdfDoc.catalog.delete(PDFName.of(HEZ_CATALOG_KEY));
        stripExistingHezAttachments(pdfDoc);
        const cleanBaseBytes = await pdfDoc.save({
          useObjectStreams: false,
          updateFieldAppearances: false,
        });
        const resolvedPageCount = Math.max(1, pdfDoc.getPageCount());
        const hydrated = hydrateExtractedFieldsFromPayload(parsed, resolvedPageCount);
        const externalMerged = await mergeExternalAnnotations(cleanBaseBytes, hydrated.annotations);
        const externalNote =
          externalMerged.ingestedCount > 0
            ? `, ingested ${externalMerged.ingestedCount} external annotation${
                externalMerged.ingestedCount === 1 ? '' : 's'
              }`
            : '';

        console.debug(
          `[HezPDF] Restored .hez project (${hydrated.annotations.length} annotations${externalNote}), stripped ${strippedOverlayCount} overlay stream${
            strippedOverlayCount === 1 ? '' : 's'
          }`
        );

        return {
          hasHezProject: true,
          isHezProject: true,
          cleanPdfBytes: externalMerged.pdfBytes,
          project: parsed as HezProjectPayload,
          strippedOverlayCount,
          originalRawPdfBytes: externalMerged.pdfBytes,
          workingPdfBytes: externalMerged.pdfBytes,
          pageCount: resolvedPageCount,
          ...hydrated,
          annotations: externalMerged.annotations,
          hasXfaForm: Boolean(externalMerged.hasXfaForm),
          pageTabOrders: {
            ...(externalMerged.pageTabOrders || {}),
            ...((parsed as HezProjectPayload).pageTabOrders || {}),
          },
          calculationOrder:
            (parsed as HezProjectPayload).calculationOrder?.length
              ? (parsed as HezProjectPayload).calculationOrder
              : externalMerged.calculationOrder,
          hasCustomFormJs: Boolean(
            (parsed as HezProjectPayload).hasCustomFormJs || externalMerged.hasCustomFormJs
          ),
          needsBackgroundSanitization: false,
        };
      }
    }
  } catch (err) {
    console.warn('[HezPDF] Failed reading /HezProject catalog stream; checking legacy embedded files:', err);
  }

  // 2. Legacy fallback: Catalog -> Names -> EmbeddedFiles (Names + Kids, matching F and UF) + Catalog -> AF
  const candidateSpecs: Array<{ name: string; spec: PDFDict }> = [];

  const collectFromNameTree = (nodeObj: unknown) => {
    const node = resolvePdfObj(pdfDoc, nodeObj);
    if (!(node instanceof PDFDict)) return;

    const namesArr = resolvePdfObj(pdfDoc, node.get(PDFName.of('Names')));
    if (namesArr instanceof PDFArray) {
      for (let i = 0; i + 1 < namesArr.size(); i += 2) {
        const nameKey = decodePdfStringObj(resolvePdfObj(pdfDoc, namesArr.get(i)));
        const spec = resolvePdfObj(pdfDoc, namesArr.get(i + 1));
        if (spec instanceof PDFDict) {
          candidateSpecs.push({
            name: nameKey || getFileSpecName(pdfDoc, spec),
            spec,
          });
        }
      }
    }

    const kidsArr = resolvePdfObj(pdfDoc, node.get(PDFName.of('Kids')));
    if (kidsArr instanceof PDFArray) {
      for (let i = 0; i < kidsArr.size(); i++) {
        collectFromNameTree(kidsArr.get(i));
      }
    }
  };

  const namesDict = resolvePdfObj(pdfDoc, pdfDoc.catalog.get(PDFName.of('Names')));
  if (namesDict instanceof PDFDict) {
    const embeddedFiles = resolvePdfObj(pdfDoc, namesDict.get(PDFName.of('EmbeddedFiles')));
    if (embeddedFiles) {
      collectFromNameTree(embeddedFiles);
    }
  }

  const afArr = resolvePdfObj(pdfDoc, pdfDoc.catalog.get(PDFName.of('AF')));
  if (afArr instanceof PDFArray) {
    for (let i = 0; i < afArr.size(); i++) {
      const spec = resolvePdfObj(pdfDoc, afArr.get(i));
      if (spec instanceof PDFDict) {
        candidateSpecs.push({
          name: getFileSpecName(pdfDoc, spec),
          spec,
        });
      }
    }
  }

  const readSpecBytes = (spec: PDFDict): Uint8Array | null => {
    const efDict = resolvePdfObj(pdfDoc, spec.get(PDFName.of('EF')));
    if (!(efDict instanceof PDFDict)) return null;
    const streamObj =
      resolvePdfObj(pdfDoc, efDict.get(PDFName.of('UF'))) ||
      resolvePdfObj(pdfDoc, efDict.get(PDFName.of('F')));
    return decodePdfStreamToBytes(streamObj);
  };

  const findCandidateBytesByName = (targetName: string): Uint8Array | null => {
    const want = targetName.trim().toLowerCase();
    for (const c of candidateSpecs) {
      const nm = (c.name || getFileSpecName(pdfDoc, c.spec)).trim().toLowerCase();
      if (nm === want) {
        const bytes = readSpecBytes(c.spec);
        if (bytes) return bytes;
      }
    }
    return null;
  };

  for (const candidate of candidateSpecs) {
    const specName = candidate.name || getFileSpecName(pdfDoc, candidate.spec);
    if (!isHezFileName(specName)) continue;

    const rawBytes = readSpecBytes(candidate.spec);
    if (!rawBytes) continue;

    let parsed: unknown;
    try {
      const jsonText = new TextDecoder('utf-8').decode(rawBytes);
      parsed = JSON.parse(jsonText);
    } catch {
      continue;
    }

    if (!isValidParsedHezPayload(parsed)) continue;

    const legacyBase64 =
      typeof parsed.rawPdfBase64 === 'string' && parsed.rawPdfBase64.length > 0
        ? parsed.rawPdfBase64
        : typeof parsed.originalPdfBase64 === 'string' && parsed.originalPdfBase64.length > 0
        ? parsed.originalPdfBase64
        : null;
    const hasDelta =
      Boolean(parsed.originalPagesDelta) && Array.isArray(parsed.originalPagesDelta?.pageNumbers);

    let originalRawPdfBytes: Uint8Array;
    let workingPdfBytes: Uint8Array;
    let strippedOverlayCount = 0;
    let sanitization: SanitizedPdfResult | undefined;

    if (hasDelta && parsed.originalPagesDelta) {
      const deltaPageNumbers = parsed.originalPagesDelta.pageNumbers.filter(
        (p): p is number => typeof p === 'number' && Number.isInteger(p) && p >= 1
      );
      if (deltaPageNumbers.length === 0) {
        const res = stripHezOverlayStreamsWithCount(pdfDoc);
        strippedOverlayCount = res.count;
        pdfDoc.catalog.delete(PDFName.of(HEZ_CATALOG_KEY));
        stripExistingHezAttachments(pdfDoc);
        const cleanBytes = await pdfDoc.save({
          useObjectStreams: false,
          updateFieldAppearances: false,
        });
        originalRawPdfBytes = cleanBytes;
        workingPdfBytes = cleanBytes;
      } else {
        const deltaAttName =
          parsed.originalPagesDelta.attachmentName || HEZ_ORIGINALS_PDF_FILENAME;
        const deltaBytes = findCandidateBytesByName(deltaAttName);
        const cleanBytes = await reconstructCleanPdfFromDelta(
          incomingBytes,
          deltaBytes,
          deltaPageNumbers,
          passwordPrompt
        );
        originalRawPdfBytes = cleanBytes;
        workingPdfBytes = cleanBytes;
      }
    } else if (legacyBase64) {
      originalRawPdfBytes = base64ToUint8(legacyBase64);
      workingPdfBytes =
        typeof parsed.workingPdfBase64 === 'string' && parsed.workingPdfBase64.length > 0
          ? base64ToUint8(parsed.workingPdfBase64)
          : originalRawPdfBytes;

      const rawWorkingSameAsOriginal = areBytesEqual(workingPdfBytes, originalRawPdfBytes);
      try {
        sanitization = await sanitizeAndNormalizePdf(workingPdfBytes, passwordPrompt);
        workingPdfBytes = sanitization.cleanPdfBytes;
        if (rawWorkingSameAsOriginal) {
          originalRawPdfBytes = sanitization.cleanPdfBytes;
        }
      } catch (sanErr) {
        if (sanErr instanceof PdfPasswordCancelledError) {
          throw sanErr;
        }
        console.warn('Could not normalize legacy .hez working PDF; using stored bytes.', sanErr);
      }
    } else {
      const res = stripHezOverlayStreamsWithCount(pdfDoc);
      strippedOverlayCount = res.count;
      pdfDoc.catalog.delete(PDFName.of(HEZ_CATALOG_KEY));
      stripExistingHezAttachments(pdfDoc);
      const cleanBytes = await pdfDoc.save({
        useObjectStreams: false,
        updateFieldAppearances: false,
      });
      originalRawPdfBytes = cleanBytes;
      workingPdfBytes = cleanBytes;
    }

    let resolvedPageCount = Math.max(1, pdfDoc.getPageCount());
    try {
      const workingDoc = await PDFDocument.load(workingPdfBytes, {
        ignoreEncryption: true,
        throwOnInvalidObject: false,
        updateMetadata: false,
      });
      if (workingDoc.getPageCount() > 0) {
        resolvedPageCount = workingDoc.getPageCount();
      }
    } catch {
      // keep outer pdfDoc count
    }

    const hydrated = hydrateExtractedFieldsFromPayload(parsed, resolvedPageCount);
    const wasOriginalSameAsWorking = originalRawPdfBytes === workingPdfBytes;
    const externalMerged = await mergeExternalAnnotations(workingPdfBytes, hydrated.annotations);
    const finalWorkingBytes = externalMerged.pdfBytes;
    const finalOriginalBytes = wasOriginalSameAsWorking
      ? externalMerged.pdfBytes
      : originalRawPdfBytes;
    const externalNote =
      externalMerged.ingestedCount > 0
        ? `, ingested ${externalMerged.ingestedCount} external annotation${
            externalMerged.ingestedCount === 1 ? '' : 's'
          }`
        : '';
    console.debug(
      `[HezPDF] Restored .hez project (${hydrated.annotations.length} annotations${externalNote}), stripped ${strippedOverlayCount} overlay stream${
        strippedOverlayCount === 1 ? '' : 's'
      } [legacy attachment]`
    );

    return {
      hasHezProject: true,
      isHezProject: true,
      cleanPdfBytes: finalWorkingBytes,
      project: parsed as HezProjectPayload,
      strippedOverlayCount,
      originalRawPdfBytes: finalOriginalBytes,
      workingPdfBytes: finalWorkingBytes,
      pageCount: resolvedPageCount,
      ...hydrated,
      annotations: externalMerged.annotations,
      hasXfaForm: Boolean(externalMerged.hasXfaForm),
      pageTabOrders: {
        ...(externalMerged.pageTabOrders || {}),
        ...((parsed as HezProjectPayload).pageTabOrders || {}),
      },
      calculationOrder:
        (parsed as HezProjectPayload).calculationOrder?.length
          ? (parsed as HezProjectPayload).calculationOrder
          : externalMerged.calculationOrder,
      hasCustomFormJs: Boolean(
        (parsed as HezProjectPayload).hasCustomFormJs || externalMerged.hasCustomFormJs
      ),
      sanitization,
      needsBackgroundSanitization: false,
    };
  }

  return null;
}

export async function exportPdfWithHezProject(params: {
  originalRawPdfBytes: Uint8Array;
  workingPdfBytes: Uint8Array;
  fileName: string;
  annotations: PdfAnnotation[];
  ocrBlocks: OcrResultBlock[];
  ocrPageMeta?: Record<number, OcrPageState>;
  detectedLinesByPage?: Record<number, VectorLineSnapTarget[]>;
  importedPageGroups?: ImportedPageGroup[];
  pageQueues?: PageQueue[];
  activePageQueueId?: string | null;
  printHistory?: PrintHistoryEntry[];
  printMarginSettings?: DocumentPrintMarginSettings;
  pageTabOrders?: Record<number, PageTabOrderMode>;
  calculationOrder?: string[];
  hasCustomFormJs?: boolean;
  userModifications: HezUserModifications;
  stepLogs?: string[];
  exportSanitizationOut?: ExportSanitizationSummary;
  flattenFormFields?: boolean;
}): Promise<Uint8Array> {
  const {
    originalRawPdfBytes,
    workingPdfBytes,
    fileName,
    annotations,
    ocrBlocks,
    ocrPageMeta,
    detectedLinesByPage,
    importedPageGroups,
    pageQueues,
    activePageQueueId,
    printHistory,
    printMarginSettings,
    pageTabOrders,
    calculationOrder,
    hasCustomFormJs,
    userModifications,
    stepLogs,
    exportSanitizationOut,
    flattenFormFields = true,
  } = params;

  const log = (msg: string) => {
    if (stepLogs) stepLogs.push(`[${new Date().toISOString()}] ${msg}`);
  };

  log(
    `Starting HezPDF export for "${fileName}" (${annotations.length} annotation(s), flattenFormFields=${flattenFormFields})`
  );

  // Load workingPdfBytes ONCE into outDoc (normalizing via 3-tier sanitization funnel only if needed)
  log(`Loading working PDF (${workingPdfBytes.byteLength} bytes) for single-pass HezPDF export`);
  let outDoc: PDFDocument;
  try {
    const loaded = await PDFDocument.load(workingPdfBytes, {
      ignoreEncryption: false,
      throwOnInvalidObject: false,
      updateMetadata: false,
    });
    if (loaded.isEncrypted || loaded.getPageCount() === 0) {
      throw new Error('Working PDF is encrypted or invalid during export.');
    }
    outDoc = loaded;
  } catch {
    log('Normalizing working PDF via 3-tier sanitization funnel before drawing overlay streams');
    const sanitized = await sanitizeAndNormalizePdf(workingPdfBytes);
    outDoc = await PDFDocument.load(sanitized.cleanPdfBytes, {
      ignoreEncryption: false,
      throwOnInvalidObject: false,
      updateMetadata: false,
    });
  }

  const annotationsToFlatten = flattenFormFields
    ? annotations
    : annotations.filter((a) => !isFormFieldType(a.type));

  // Draw reversible visual appearances directly into newly appended `/HezOverlay true` content streams
  if (annotationsToFlatten.length > 0) {
    await applyFlattenedAnnotationsToDoc(
      outDoc,
      annotationsToFlatten,
      userModifications.measureSettings,
      stepLogs,
      exportSanitizationOut,
      { tagAsHezOverlay: true }
    );
  } else {
    // Defensively strip any stale /HezOverlay streams when saving with zero flattened annotations
    stripHezOverlayStreams(outDoc);
  }

  // Cleanly remove any legacy embedded .hez / delta-originals attachments on re-save
  stripExistingHezAttachments(outDoc);
  void originalRawPdfBytes;

  const { sanitizedAnnotations, payload } = buildHezProjectPayloadData({
    fileName,
    numPages: outDoc.getPageCount(),
    annotations,
    ocrBlocks,
    ocrPageMeta,
    detectedLinesByPage,
    importedPageGroups,
    pageQueues,
    activePageQueueId,
    printHistory,
    printMarginSettings,
    pageTabOrders,
    calculationOrder,
    hasCustomFormJs,
    userModifications,
    flattenFormFields,
  });

  if (!flattenFormFields) {
    const formFieldAnnotations = sanitizedAnnotations.filter((a) => isFormFieldType(a.type));
    await writeAcroFormFieldsToPdf(
      outDoc,
      formFieldAnnotations,
      stepLogs,
      pageTabOrders,
      calculationOrder
    );
  } else {
    // Ensure any stale /AcroForm /Fields or widgets are cleared when saving flattened
    await writeAcroFormFieldsToPdf(outDoc, [], stepLogs, pageTabOrders, calculationOrder);
  }

  const jsonBytes = new TextEncoder().encode(JSON.stringify(payload));
  const hezStream = outDoc.context.flateStream(jsonBytes);
  // Mark the indirect stream dict itself so /HezProject stays visible in uncompressed
  // raw bytes even when outDoc.save({ useObjectStreams: true }) compresses the catalog.
  hezStream.dict.set(PDFName.of(HEZ_CATALOG_KEY), PDFBool.True);
  const hezStreamRef = outDoc.context.register(hezStream);
  outDoc.catalog.set(PDFName.of(HEZ_CATALOG_KEY), hezStreamRef);

  // Safe lossless cleanup on normal save: strip embedded page thumbnails and private app bloat
  // while preserving /HezProject, /HezOverlay, annotations/forms, outlines, tags, user attachments, and metadata/XMP.
  // Skip the full-object-graph scan on subsequent saves of a base PDF already verified clean.
  if (!verifiedCleanBaseBytes.has(workingPdfBytes)) {
    let hadBloat = false;
    if (outDoc.catalog.delete(PDFName.of('PieceInfo'))) hadBloat = true;
    if (outDoc.catalog.delete(PDFName.of('SpiderInfo'))) hadBloat = true;
    for (const page of outDoc.getPages()) {
      if (page.node.delete(PDFName.of('Thumb'))) hadBloat = true;
      if (page.node.delete(PDFName.of('PieceInfo'))) hadBloat = true;
      if (page.node.delete(PDFName.of('SpiderInfo'))) hadBloat = true;
    }
    for (const [, obj] of outDoc.context.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFStream)) continue;
      const subtype = resolvePdfObj(outDoc, obj.dict.get(PDFName.of('Subtype')));
      if (subtype instanceof PDFName && subtype.decodeText() === 'Form') {
        if (obj.dict.delete(PDFName.of('PieceInfo'))) hadBloat = true;
        if (obj.dict.delete(PDFName.of('SpiderInfo'))) hadBloat = true;
      }
    }
    const iccDedup = deduplicateIccProfiles(outDoc);
    if (iccDedup.removedCount > 0) hadBloat = true;
    const objCountBeforePrune = outDoc.context.enumerateIndirectObjects().length;
    pruneUnreferencedObjects(outDoc);
    const objCountAfterPrune = outDoc.context.enumerateIndirectObjects().length;
    if (objCountAfterPrune < objCountBeforePrune) hadBloat = true;
    if (!hadBloat) {
      verifiedCleanBaseBytes.add(workingPdfBytes);
    }
  }

  const finalBytes = await outDoc.save({
    useObjectStreams: true,
    updateFieldAppearances: false,
  });
  console.debug(`[HezPDF] Saved .hez project (${sanitizedAnnotations.length} annotations)`);
  return finalBytes;
}

interface BuildHezProjectPayloadInput {
  fileName: string;
  numPages: number;
  annotations: PdfAnnotation[];
  ocrBlocks: OcrResultBlock[];
  ocrPageMeta?: Record<number, OcrPageState>;
  detectedLinesByPage?: Record<number, VectorLineSnapTarget[]>;
  importedPageGroups?: ImportedPageGroup[];
  pageQueues?: PageQueue[];
  activePageQueueId?: string | null;
  printHistory?: PrintHistoryEntry[];
  printMarginSettings?: DocumentPrintMarginSettings;
  pageTabOrders?: Record<number, PageTabOrderMode>;
  calculationOrder?: string[];
  hasCustomFormJs?: boolean;
  userModifications: HezUserModifications;
  flattenFormFields?: boolean;
}

function buildHezProjectPayloadData(input: BuildHezProjectPayloadInput): {
  sanitizedAnnotations: PdfAnnotation[];
  payload: HezProjectPayload;
} {
  const {
    fileName,
    numPages,
    annotations,
    ocrBlocks,
    ocrPageMeta,
    detectedLinesByPage,
    importedPageGroups,
    pageQueues,
    activePageQueueId,
    printHistory,
    printMarginSettings,
    pageTabOrders,
    calculationOrder,
    hasCustomFormJs,
    userModifications,
    flattenFormFields = true,
  } = input;

  const normalizeUtf8ProjectText = (raw: string): string =>
    raw
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');

  const sanitizedAnnotations = annotations.map((a) => {
    if (!a.text && (!a.runs || a.runs.length === 0)) return a;
    let changed = false;
    let nextText = a.text;
    if (typeof a.text === 'string') {
      const normalized = normalizeUtf8ProjectText(a.text);
      if (normalized !== a.text) {
        nextText = normalized;
        changed = true;
      }
    }
    let nextRuns = a.runs;
    if (a.runs && a.runs.length > 0) {
      let runsChanged = false;
      const mappedRuns = a.runs.map((run) => {
        if (typeof run.text !== 'string') return run;
        const normalized = normalizeUtf8ProjectText(run.text);
        if (normalized !== run.text) {
          runsChanged = true;
          return { ...run, text: normalized };
        }
        return run;
      });
      if (runsChanged) {
        nextRuns = mappedRuns;
        changed = true;
      }
    }
    return changed ? { ...a, text: nextText, runs: nextRuns } : a;
  });

  const payloadAnnotations = flattenFormFields
    ? sanitizedAnnotations
    : sanitizedAnnotations.filter((a) => !isFormFieldType(a.type));

  const vectorLines = payloadAnnotations.filter(
    (a) => a.type === 'line' || a.type === 'arrow' || a.type === 'distance'
  );
  const textLayers = payloadAnnotations
    .filter((a) => typeof a.text === 'string' && a.text.length > 0)
    .map((a) => ({
      id: a.id,
      type: a.type,
      pageNumber: a.pageNumber,
      text: a.text || '',
    }));

  const origPageCount = Math.max(1, numPages);
  const resolvedPageQueues = sanitizePageQueues(
    pageQueues ?? userModifications.pageQueues ?? [],
    origPageCount
  );
  const rawActiveQueueId =
    activePageQueueId !== undefined
      ? activePageQueueId
      : userModifications.activePageQueueId ?? null;
  const resolvedActiveQueueId =
    rawActiveQueueId && resolvedPageQueues.some((q) => q.id === rawActiveQueueId)
      ? rawActiveQueueId
      : resolvedPageQueues[0]?.id ?? null;
  const resolvedPrintHistory = sanitizePrintHistory(
    printHistory ?? userModifications.printHistory ?? []
  );
  const rawResolvedMarginSettings =
    printMarginSettings ?? userModifications.printMarginSettings;
  const resolvedPrintMarginSettings = rawResolvedMarginSettings
    ? sanitizeDocumentPrintMarginSettings(rawResolvedMarginSettings)
    : undefined;

  const payload: HezProjectPayload = {
    magic: HEZ_MAGIC,
    version: HEZ_VERSION,
    schemaVersion: HEZ_SCHEMA_VERSION,
    storageFormat: 'catalog-hez-overlay',
    exportedAt: Date.now(),
    fileName,
    annotations: payloadAnnotations,
    vectorLines,
    textLayers,
    ocrBlocks,
    ocrPageMeta,
    detectedLinesByPage,
    importedPageGroups: importedPageGroups ?? userModifications.importedPageGroups,
    pageQueues: resolvedPageQueues,
    activePageQueueId: resolvedActiveQueueId,
    printHistory: resolvedPrintHistory,
    ...(resolvedPrintMarginSettings
      ? { printMarginSettings: resolvedPrintMarginSettings }
      : {}),
    ...(pageTabOrders && Object.keys(pageTabOrders).length > 0 ? { pageTabOrders } : {}),
    ...(calculationOrder && calculationOrder.length > 0 ? { calculationOrder } : {}),
    ...(hasCustomFormJs ? { hasCustomFormJs: true } : {}),
    userModifications: {
      ...userModifications,
      pageQueues: resolvedPageQueues,
      activePageQueueId: resolvedActiveQueueId,
      printHistory: resolvedPrintHistory,
      ...(resolvedPrintMarginSettings
        ? { printMarginSettings: resolvedPrintMarginSettings }
        : {}),
    },
  };

  return { sanitizedAnnotations, payload };
}

export interface IncrementalHezSavePayloadResult {
  donorPdfBytes: Uint8Array;
  donorPageMap: Array<{ targetPageNumber: number; donorPageIndex: number }>;
  hezProjectJson: string;
}

export async function buildIncrementalHezSavePayload(params: {
  dirtyPageNumbers: number[];
  pageDimensions: Record<number, { width: number; height: number; rotation?: number }>;
  annotations: PdfAnnotation[];
  ocrBlocks: OcrResultBlock[];
  ocrPageMeta?: Record<number, OcrPageState>;
  detectedLinesByPage?: Record<number, VectorLineSnapTarget[]>;
  importedPageGroups?: ImportedPageGroup[];
  pageQueues?: PageQueue[];
  activePageQueueId?: string | null;
  printHistory?: PrintHistoryEntry[];
  printMarginSettings?: DocumentPrintMarginSettings;
  pageTabOrders?: Record<number, PageTabOrderMode>;
  calculationOrder?: string[];
  hasCustomFormJs?: boolean;
  userModifications: HezUserModifications;
  fileName: string;
  numPages: number;
  stepLogs?: string[];
  exportSanitizationOut?: ExportSanitizationSummary;
}): Promise<IncrementalHezSavePayloadResult> {
  const {
    dirtyPageNumbers,
    pageDimensions,
    annotations,
    ocrBlocks,
    ocrPageMeta,
    detectedLinesByPage,
    importedPageGroups,
    pageQueues,
    activePageQueueId,
    printHistory,
    printMarginSettings,
    pageTabOrders,
    calculationOrder,
    hasCustomFormJs,
    userModifications,
    fileName,
    numPages,
    stepLogs,
    exportSanitizationOut,
  } = params;

  const { payload } = buildHezProjectPayloadData({
    fileName,
    numPages,
    annotations,
    ocrBlocks,
    ocrPageMeta,
    detectedLinesByPage,
    importedPageGroups,
    pageQueues,
    activePageQueueId,
    printHistory,
    printMarginSettings,
    pageTabOrders,
    calculationOrder,
    hasCustomFormJs,
    userModifications,
    flattenFormFields: true,
  });

  const hezProjectJson = JSON.stringify(payload);
  const safeNumPages = Math.max(1, numPages);
  const dirtyPageSet = new Set(
    dirtyPageNumbers
      .map((p) => Math.floor(p))
      .filter((p) => Number.isFinite(p) && p >= 1 && p <= safeNumPages)
  );

  const dirtyPagesWithAnnots = new Set<number>();
  for (const annot of annotations) {
    if (dirtyPageSet.has(annot.pageNumber)) {
      dirtyPagesWithAnnots.add(annot.pageNumber);
    }
  }
  const targetPages = Array.from(dirtyPagesWithAnnots).sort((a, b) => a - b);

  if (targetPages.length === 0) {
    return {
      donorPdfBytes: new Uint8Array(0),
      donorPageMap: [],
      hezProjectJson,
    };
  }

  const donorDoc = await PDFDocument.create();
  const donorPageMap: Array<{ targetPageNumber: number; donorPageIndex: number }> = [];
  const targetToDonorPageNumber = new Map<number, number>();

  for (let donorPageIndex = 0; donorPageIndex < targetPages.length; donorPageIndex++) {
    const targetPageNumber = targetPages[donorPageIndex];
    const dim = pageDimensions[targetPageNumber];
    const pageWidth = dim && Number.isFinite(dim.width) && dim.width > 0 ? dim.width : 612;
    const pageHeight = dim && Number.isFinite(dim.height) && dim.height > 0 ? dim.height : 792;
    const pageRotation =
      dim && typeof dim.rotation === 'number' && Number.isFinite(dim.rotation) ? dim.rotation : 0;
    const blankPage = donorDoc.addPage([pageWidth, pageHeight]);
    blankPage.setRotation(degrees(pageRotation));
    donorPageMap.push({ targetPageNumber, donorPageIndex });
    targetToDonorPageNumber.set(targetPageNumber, donorPageIndex + 1);
  }

  const remappedAnnotations: PdfAnnotation[] = [];
  for (const annot of annotations) {
    const mappedPageNumber = targetToDonorPageNumber.get(annot.pageNumber);
    if (mappedPageNumber !== undefined) {
      remappedAnnotations.push({
        ...annot,
        pageNumber: mappedPageNumber,
      });
    }
  }

  await applyFlattenedAnnotationsToDoc(
    donorDoc,
    remappedAnnotations,
    userModifications.measureSettings,
    stepLogs,
    exportSanitizationOut,
    { tagAsHezOverlay: true }
  );

  const donorPdfBytes = await donorDoc.save({
    useObjectStreams: false,
    updateFieldAppearances: false,
  });

  return {
    donorPdfBytes,
    donorPageMap,
    hezProjectJson,
  };
}

export async function loadPdfOrHezProject(
  incomingBytes: Uint8Array,
  options?: {
    onPasswordPrompt?: PdfPasswordPromptFn;
    deferSanitization?: boolean;
    knownPageCount?: number;
  }
): Promise<ExtractedHezProject> {
  let effectivePasswordPrompt: PdfPasswordPromptFn | undefined = options?.onPasswordPrompt;

  // ALWAYS inspect opened PDF/HEZ bytes directly with pdf-lib first (never skip based on extension or deferSanitization)
  const hezInspectStart = performance.now();
  const restoredHez = await inspectAndRestoreHezProject(incomingBytes, effectivePasswordPrompt);
  const hezInspectMs = Math.max(0, performance.now() - hezInspectStart);
  if (restoredHez && restoredHez.hasHezProject) {
    return {
      ...restoredHez,
      timings: {
        hezInspectMs,
        probePdfJsMs: 0,
      },
    };
  }

  let probePdfJsMs = 0;

  // Non-.hez PDF fast-open path: probe and defer sanitization + native /Annots ingestion to background
  if (options?.deferSanitization) {
    const desktop = getDesktopBridge();
    const isDesktopPdfium = Boolean(
      desktop &&
        (pageRenderCache.isPdfiumAvailable() ||
          desktop.openPdfDiskFast ||
          desktop.registerPdfDocBytes)
    );

    if (isDesktopPdfium) {
      let desktopPageCount =
        typeof options?.knownPageCount === 'number' && options.knownPageCount > 0
          ? options.knownPageCount
          : 0;
      if (desktopPageCount <= 0) {
        try {
          const probePdfLib = await PDFDocument.load(incomingBytes, {
            ignoreEncryption: false,
            throwOnInvalidObject: false,
            updateMetadata: false,
          });
          desktopPageCount = probePdfLib.getPageCount();
        } catch {
          desktopPageCount = 0;
        }
      }

      if (desktopPageCount > 0) {
        return {
          hasHezProject: false,
          isHezProject: false,
          cleanPdfBytes: incomingBytes,
          project: null,
          originalRawPdfBytes: incomingBytes,
          workingPdfBytes: incomingBytes,
          pageCount: desktopPageCount,
          annotations: [],
          ocrBlocks: [],
          ocrPageMeta: {},
          detectedLinesByPage: {},
          importedPageGroups: undefined,
          pageQueues: [],
          activePageQueueId: null,
          printHistory: [],
          userModifications: undefined,
          sanitization: undefined,
          needsBackgroundSanitization: true,
          timings: {
            hezInspectMs,
            probePdfJsMs: 0,
          },
        };
      }
    }

    let capturedPassword: string | null = null;
    let promptedForPassword = false;
    const probePasswordPrompt: PdfPasswordPromptFn | undefined = options?.onPasswordPrompt
      ? async (isRetry: boolean) => {
          promptedForPassword = true;
          const pw = await options.onPasswordPrompt!(isRetry);
          capturedPassword = pw;
          return pw;
        }
      : undefined;

    const probeStart = performance.now();
    await ensurePdfJsWorkerConfigured();
    const loadingTask = createPdfJsLoadingTask(incomingBytes, probePasswordPrompt);
    let probeDoc: Awaited<typeof loadingTask.promise> | null = null;
    let fallBackToSync = false;

    try {
      try {
        probeDoc = await loadingTask.promise;
      } catch {
        if (wasPdfJsPasswordCancelled(loadingTask)) {
          throw new PdfPasswordCancelledError();
        }
        fallBackToSync = true;
      }
      probePdfJsMs = Math.max(0, performance.now() - probeStart);

      if (!fallBackToSync && probeDoc) {
        if (probeDoc.isPureXfa || probeDoc.numPages <= 0) {
          fallBackToSync = true;
        } else if (promptedForPassword) {
          if (capturedPassword !== null && options?.onPasswordPrompt) {
            let usedCaptured = false;
            const origPrompt = options.onPasswordPrompt;
            const savedPw = capturedPassword;
            effectivePasswordPrompt = async (isRetry: boolean) => {
              if (!isRetry && !usedCaptured) {
                usedCaptured = true;
                return savedPw;
              }
              return origPrompt(isRetry);
            };
          }
          fallBackToSync = true;
        } else {
          return {
            hasHezProject: false,
            isHezProject: false,
            cleanPdfBytes: incomingBytes,
            project: null,
            originalRawPdfBytes: incomingBytes,
            workingPdfBytes: incomingBytes,
            pageCount: probeDoc.numPages,
            annotations: [],
            ocrBlocks: [],
            ocrPageMeta: {},
            detectedLinesByPage: {},
            importedPageGroups: undefined,
            pageQueues: [],
            activePageQueueId: null,
            printHistory: [],
            userModifications: undefined,
            sanitization: undefined,
            needsBackgroundSanitization: true,
            timings: {
              hezInspectMs,
              probePdfJsMs,
            },
          };
        }
      }
    } finally {
      try {
        await probeDoc?.cleanup();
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

  // Standard flat PDF (synchronous path): run 3-Tier Sanitization & Normalization Funnel first, then extract native /Annots
  const sanitized = await sanitizeAndNormalizePdf(incomingBytes, effectivePasswordPrompt);
  const {
    cleanedBytes,
    ingestedAnnotations,
    hasXfaForm,
    pageTabOrders,
    calculationOrder,
    hasCustomFormJs,
  } = await ingestPdfAnnotations(sanitized.cleanPdfBytes);
  let pageCount = 1;
  try {
    const cleanDoc = await PDFDocument.load(cleanedBytes, {
      ignoreEncryption: true,
      throwOnInvalidObject: false,
      updateMetadata: false,
    });
    pageCount = Math.max(1, cleanDoc.getPageCount());
  } catch {
    pageCount = 1;
  }
  return {
    hasHezProject: false,
    isHezProject: false,
    cleanPdfBytes: cleanedBytes,
    project: null,
    originalRawPdfBytes: sanitized.cleanPdfBytes,
    workingPdfBytes: cleanedBytes,
    pageCount,
    annotations: ingestedAnnotations,
    ocrBlocks: [],
    ocrPageMeta: {},
    detectedLinesByPage: {},
    pageQueues: [],
    activePageQueueId: null,
    printHistory: [],
    hasXfaForm: Boolean(hasXfaForm),
    pageTabOrders,
    calculationOrder,
    hasCustomFormJs: Boolean(hasCustomFormJs),
    sanitization: sanitized,
    needsBackgroundSanitization: false,
    timings: {
      hezInspectMs,
      probePdfJsMs,
    },
  };
}
