import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { getDesktopBridge } from './desktopBridge';
import { getOcrGeometryEngine } from './ocrEngine';
import { pageRenderCache } from './pageRenderCache';
import { ensurePdfJsDoc, isPdfDocDestroyed } from './pdfJsLazyLoader';
import { getCachedSnapTargets } from './snapTargetQueue';
import {
  fetchPageUniversalDataViaDesktop,
  getAllPageUniversalData,
  getPageUniversalData,
  getSharedOperatorList,
  hydratePageUniversalDataFromDesktop,
  type PageUniversalData,
} from './pageDataHub';

export interface BlueprintSheetMeta {
  pageNumber: number;
  sheetNumber: string | null;
  description: string | null;
  source: 'outline' | 'titleblock' | 'none';
}

export const BLUEPRINT_CACHE_OTHER_KEY = 'OTHER';

export const DEFAULT_BLUEPRINT_CACHE_SORT_ORDER: readonly string[] = [
  'T',
  'G',
  'C',
  'D',
  'A',
  'S',
  'M',
  'E',
  'P',
  'K',
  'FS',
  'FP',
  'FA',
  'L',
  'ID',
  'LS',
  BLUEPRINT_CACHE_OTHER_KEY,
];

export const DISCIPLINE_TRADE_LABELS: Record<string, string> = {
  T: 'Title',
  G: 'General',
  C: 'Civil',
  D: 'Demolition',
  A: 'Architectural',
  S: 'Structural',
  M: 'Mechanical',
  E: 'Electrical',
  P: 'Plumbing',
  K: 'Kitchen',
  FS: 'Food Service / Kitchen',
  L: 'Landscape',
  FP: 'Fire Protection',
  FA: 'Fire Alarm',
  ID: 'Interiors',
  I: 'Interiors',
  LS: 'Life Safety',
  CS: 'Cover Sheet',
  V: 'Survey',
  Q: 'Equipment',
  QF: 'Food Service',
  F: 'Fire Protection',
  H: 'Hazardous Materials',
  B: 'Geotechnical',
};

export function getDisciplineTradeName(prefix: string): string {
  return DISCIPLINE_TRADE_LABELS[prefix] ?? `Sheet ${prefix}`;
}

export function extractDisciplinePrefix(
  sheetNumber: string | null | undefined
): string | null {
  if (!sheetNumber) return null;
  const norm = sheetNumber.trim().toUpperCase();
  if (!norm) return null;

  // Check known 2-letter prefixes first (only when followed by digit, dash, dot, or space)
  const twoLetterMatch = norm.match(/^(CS|FP|FA|FS|ID|LS|QF)(?=[-\s.\d])/);
  if (twoLetterMatch) {
    return twoLetterMatch[1];
  }

  // Standard single-letter discipline prefix followed by separator or digit
  const singleLetterMatch = norm.match(/^([A-Z])(?=[-\s.\d])/);
  if (singleLetterMatch) {
    return singleLetterMatch[1];
  }

  // Fallback for valid multi-letter discipline sheet codes (e.g. AD101, EL101, MP101)
  const multiLetterCodeMatch = norm.match(/^([A-Z])[A-Z]{1,2}[-.\s]?\d/);
  if (multiLetterCodeMatch) {
    return multiLetterCodeMatch[1];
  }

  return null;
}

export interface LoadBlueprintOutlineAndSidebarOptions {
  pdfDoc: PDFDocumentProxy | null;
  tabId: string;
  revision: number;
  numPages: number;
  signal?: AbortSignal;
  isPageProtected?: (pageNumber: number) => boolean;
  ensurePdfJsDoc?: () => Promise<PDFDocumentProxy | null>;
}

export interface RunNeighborGuidedTitleBlockOcrOptions {
  pdfDoc: PDFDocumentProxy | null;
  tabId: string;
  revision: number;
  numPages: number;
  signal?: AbortSignal;
  isPageProtected?: (pageNumber: number) => boolean;
  ensurePdfJsDoc?: () => Promise<PDFDocumentProxy | null>;
}

export interface TitleBlockRegionBox {
  xPt: number;
  yPt: number;
  wPt: number;
  hPt: number;
  angleDeg: number;
  fontSizePt?: number;
}

interface PageTitleBlockRegions {
  pageWidthPt: number;
  pageHeightPt: number;
  sheetNumberBox?: TitleBlockRegionBox;
  titleBox?: TitleBlockRegionBox;
  titleText?: string;
}

interface SheetConsensusAnchor {
  centerX: number;
  centerY: number;
  fontSizePt: number;
  sampleCount: number;
}

interface TitleConsensusAnchor {
  centerX: number;
  centerY: number;
  sampleCount: number;
}

interface DocSheetIndexEntry {
  revision: number;
  metaByPage: Map<number, BlueprintSheetMeta>;
  hydratedPages: Set<number>;
  fallbackResolvedPages: Set<number>;
  fallbackOcrCompletedPages: Set<number>;
  fallbackOcrRunning: boolean;
  outlineLoaded: boolean;
  outlineSuspiciousDescPages: Set<number>;
  pageLabelsLoaded: boolean;
  pageLabelFallbacks: Map<number, { sheetNumber: string | null; description: string | null }>;
  titleBlockRegionsByPage: Map<number, PageTitleBlockRegions>;
  sidebarSampled: boolean;
  sidebarDividerCandidatesBySize: Map<string, number[]>;
  sheetConsensusBySize: Map<string, SheetConsensusAnchor>;
  titleConsensusBySize: Map<string, TitleConsensusAnchor>;
  sampledSizeKeys: Set<string>;
  boilerplateSampleCount: number;
  boilerplateStrings: Set<string>;
  disciplineRepeatedStrings: Set<string>;
  boilerplateRightOffsetPt: number | null;
  desktopTitleBlockBatchDone: boolean;
  desktopPassPromise: Promise<boolean> | null;
}

interface RawTransformedTextItem {
  str: string;
  x: number;
  y: number;
  widthPt: number;
  fontSizePt: number;
  angleDeg: number;
}

interface GroupedTextLine {
  text: string;
  orientation: 'h' | 'v';
  readingDir: 1 | -1; // h: 1 (L->R); v: -1 (bottom->top when angleDeg < 0), 1 (top->bottom when angleDeg > 0)
  x: number; // anchor x (baseline x for vertical, minX for horizontal)
  y: number; // anchor y (baseline y for horizontal, minY for vertical)
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  centerX: number;
  centerY: number;
  fontSizePt: number;
}

const docCache = new Map<string, DocSheetIndexEntry>();
const subscribersByDoc = new Map<string, Set<() => void>>();

function makeSubKey(tabId: string, revision: number): string {
  return `${tabId}:${revision}`;
}

function makeSizeKey(width: number, height: number): string {
  return `${Math.round(width)}x${Math.round(height)}`;
}

function notifyBlueprintSubscribers(tabId: string, revision: number): void {
  const subs = subscribersByDoc.get(makeSubKey(tabId, revision));
  if (!subs || subs.size === 0) return;
  for (const listener of subs) {
    try {
      listener();
    } catch {
      // Isolate listener errors
    }
  }
}

const SHEET_NUMBER_STRICT_RE = /^[A-Z]{1,3}[-.\s]?\d{1,4}(?:\.\d{1,3})?[A-Z]?$/i;
const SHEET_NUMBER_LABELED_RE =
  /^(?:SHEET\s*(?:NO\.?|NUMBER|#)?|DWG\.?\s*(?:NO\.?|#)?)\s*[:.]?\s*([A-Z]{1,3}[-.\s]?\d{1,4}(?:\.\d{1,3})?[A-Z]?)$/i;
const OUTLINE_SPLIT_RE =
  /^([A-Z]{1,3}[-.\s]?\d{1,4}(?:\.\d{1,3})?[A-Z]?)\s*(?:[-–—:|/]+|\s+)\s*(.+)$/i;
const EXPLICIT_TITLE_LABEL_ONLY_RE =
  /^(?:SHEET\s*TITLE|DRAWING\s*TITLE|SHEET\s*NAME|DRAWING\s*NAME|TITLE)\s*:?$/i;
const EXPLICIT_TITLE_INLINE_RE =
  /^(?:SHEET\s*TITLE|DRAWING\s*TITLE|SHEET\s*NAME|DRAWING\s*NAME|TITLE)\s*:\s*(.+)$/i;

const NON_SHEET_PREFIXES = new Set([
  'REV',
  'NO',
  'FIG',
  'TYP',
  'MAX',
  'MIN',
  'JOB',
  'PRJ',
  'ZIP',
  'TEL',
  'FAX',
  'EXT',
  'PG',
  'PP',
  'VOL',
  'VER',
  'QTY',
  'REF',
  'SEC',
  'DET',
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
]);

const FIELD_HEADER_LABELS = new Set([
  'SHEET',
  'SHEET NO',
  'SHEET NO.',
  'SHEET NUMBER',
  'SHEET #',
  'SHEET TITLE',
  'SHEET NAME',
  'DRAWING TITLE',
  'DRAWING NAME',
  'DRAWING NO',
  'DRAWING NO.',
  'DWG NO',
  'DWG NO.',
  'TITLE',
  'SCALE',
  'DATE',
  'PLOT DATE',
  'ISSUE DATE',
  'DRAWN BY',
  'CHECKED BY',
  'DESIGNED BY',
  'APPROVED BY',
  'PROJECT NO',
  'PROJECT NO.',
  'PROJECT NUMBER',
  'PROJECT NAME',
  'PROJECT',
  'JOB NO',
  'JOB NO.',
  'JOB NUMBER',
  'REVISION',
  'REVISIONS',
  'REV',
  'REV.',
  'NO.',
  'DESCRIPTION',
  'CLIENT',
  'OWNER',
  'ARCHITECT',
  'ENGINEER',
  'CONSULTANT',
  'KEY PLAN',
  'NORTH',
  'FILE NAME',
  'CAD FILE',
  'GENERAL NOTES',
  'NOTES',
  'SEAL',
  'STAMP',
  'COPYRIGHT',
  'AS NOTED',
  'NTS',
  'N.T.S.',
  'NOT TO SCALE',
  'VARIES',
  'NONE',
  'N/A',
]);

function getOrCreateEntry(tabId: string, revision: number): DocSheetIndexEntry {
  const existing = docCache.get(tabId);
  if (existing && existing.revision === revision) {
    return existing;
  }

  const carriedMetaByPage = new Map<number, BlueprintSheetMeta>();
  const carriedHydratedPages = new Set<number>();
  const carriedFallbackResolvedPages = new Set<number>();
  const carriedTitleBlockRegions = new Map<number, PageTitleBlockRegions>();

  // Preserve existing sheet metadata across non-structural revision bumps (e.g. background
  // sanitization) as soft-hydrated entries so the UI & discipline buttons never flash empty
  // while the new revision silently refreshes in place.
  if (existing && existing.metaByPage.size > 0) {
    for (const [pageNum, meta] of existing.metaByPage.entries()) {
      carriedMetaByPage.set(pageNum, { ...meta });
      carriedHydratedPages.add(pageNum);
    }
    for (const pageNum of existing.hydratedPages) {
      carriedHydratedPages.add(pageNum);
    }
    for (const pageNum of existing.fallbackResolvedPages) {
      carriedFallbackResolvedPages.add(pageNum);
    }
    for (const [pageNum, region] of existing.titleBlockRegionsByPage.entries()) {
      carriedTitleBlockRegions.set(pageNum, {
        ...region,
        sheetNumberBox: region.sheetNumberBox ? { ...region.sheetNumberBox } : undefined,
        titleBox: region.titleBox ? { ...region.titleBox } : undefined,
      });
    }
  }

  const fresh: DocSheetIndexEntry = {
    revision,
    metaByPage: carriedMetaByPage,
    hydratedPages: carriedHydratedPages,
    fallbackResolvedPages: carriedFallbackResolvedPages,
    fallbackOcrCompletedPages: new Set<number>(),
    fallbackOcrRunning: false,
    outlineLoaded: false,
    outlineSuspiciousDescPages: new Set<number>(),
    pageLabelsLoaded: false,
    pageLabelFallbacks: new Map<number, { sheetNumber: string | null; description: string | null }>(),
    titleBlockRegionsByPage: carriedTitleBlockRegions,
    sidebarSampled: false,
    sidebarDividerCandidatesBySize: new Map<string, number[]>(),
    sheetConsensusBySize: new Map<string, SheetConsensusAnchor>(),
    titleConsensusBySize: new Map<string, TitleConsensusAnchor>(),
    sampledSizeKeys: new Set<string>(),
    boilerplateSampleCount: 0,
    boilerplateStrings: new Set<string>(),
    disciplineRepeatedStrings: new Set<string>(),
    boilerplateRightOffsetPt: null,
    desktopTitleBlockBatchDone: false,
    desktopPassPromise: null,
  };
  docCache.set(tabId, fresh);
  return fresh;
}

export function getCachedBlueprintSheetMeta(
  tabId: string,
  revision: number
): Map<number, BlueprintSheetMeta> {
  return getOrCreateEntry(tabId, revision).metaByPage;
}

export function subscribeBlueprintSheetMeta(
  tabId: string,
  revision: number,
  listener: () => void
): () => void {
  const key = makeSubKey(tabId, revision);
  let set = subscribersByDoc.get(key);
  if (!set) {
    set = new Set<() => void>();
    subscribersByDoc.set(key, set);
  }
  set.add(listener);
  return () => {
    const cur = subscribersByDoc.get(key);
    if (!cur) return;
    cur.delete(listener);
    if (cur.size === 0) {
      subscribersByDoc.delete(key);
    }
  };
}

export function hydrateBlueprintSheetMeta(
  tabId: string,
  revision: number,
  items: BlueprintSheetMeta[]
): void {
  if (!tabId || !Array.isArray(items) || items.length === 0) return;
  const entry = getOrCreateEntry(tabId, revision);
  let changed = false;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it || typeof it.pageNumber !== 'number' || !Number.isFinite(it.pageNumber) || it.pageNumber < 1) {
      continue;
    }
    const existing = entry.metaByPage.get(it.pageNumber);
    if (
      existing &&
      existing.sheetNumber === it.sheetNumber &&
      existing.description === it.description &&
      existing.source === it.source
    ) {
      continue;
    }
    const pageNum = Math.floor(it.pageNumber);
    entry.metaByPage.set(pageNum, {
      pageNumber: pageNum,
      sheetNumber: typeof it.sheetNumber === 'string' && it.sheetNumber.trim() ? it.sheetNumber : null,
      description: typeof it.description === 'string' && it.description.trim() ? it.description : null,
      source: it.source === 'outline' || it.source === 'titleblock' ? it.source : 'none',
    });
    entry.hydratedPages.add(pageNum);
    changed = true;
  }
  if (changed) {
    notifyBlueprintSubscribers(tabId, revision);
  }
}

export function serializeBlueprintSheetMeta(
  tabId: string,
  revision: number
): BlueprintSheetMeta[] {
  const existing = docCache.get(tabId);
  if (!existing || existing.revision !== revision || existing.metaByPage.size === 0) {
    return [];
  }
  return Array.from(existing.metaByPage.values()).sort((a, b) => a.pageNumber - b.pageNumber);
}

export function getLatestSerializedBlueprintSheetMeta(tabId: string): BlueprintSheetMeta[] {
  const existing = docCache.get(tabId);
  if (!existing || existing.metaByPage.size === 0) {
    return [];
  }
  return Array.from(existing.metaByPage.values()).sort((a, b) => a.pageNumber - b.pageNumber);
}

export function clearBlueprintSheetMetaCache(tabId: string): void {
  docCache.delete(tabId);
  const prefix = `${tabId}:`;
  for (const key of Array.from(subscribersByDoc.keys())) {
    if (key.startsWith(prefix)) {
      subscribersByDoc.delete(key);
    }
  }
}

function normalizeUpper(str: string): string {
  return str.trim().replace(/\s+/g, ' ').toUpperCase();
}

function normalizeSheetNumber(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').toUpperCase();
}

function cleanDescription(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/^[-–—:|/•·]+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length < 2) return null;
  return cleaned;
}

function isValidSheetNumber(raw: string): boolean {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (trimmed.length < 2 || trimmed.length > 12) return false;
  if (/[/"'\\:]/.test(trimmed)) return false;
  if (!SHEET_NUMBER_STRICT_RE.test(trimmed)) return false;

  const upper = trimmed.toUpperCase();
  const prefixMatch = upper.match(/^([A-Z]{1,3})/);
  if (!prefixMatch) return false;
  const prefix = prefixMatch[1];
  if (NON_SHEET_PREFIXES.has(prefix)) return false;

  // Reject patterns like "CA 9210" or "YR 2025" (letters + space + 4-digit year/code)
  if (/^[A-Z]{2,3}\s+\d{4}$/.test(upper)) return false;

  // Reject pure 4-digit years even if prefixed strangely
  const digitsOnly = upper.replace(/[^0-9]/g, '');
  if (digitsOnly.length === 4 && upper.includes(' ')) {
    const yr = Number(digitsOnly);
    if (yr >= 1950 && yr <= 2099) return false;
  }

  return true;
}

function isPureDateOrScaleOrRevision(norm: string): boolean {
  // Dates: 01/15/2025, 2025-01-15, 03.12.24, JAN 15 2025
  if (/^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}$/.test(norm)) return true;
  if (
    /^(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)[A-Z.]*\s+\d{1,2}(?:,?\s*\d{2,4})?$/.test(
      norm
    )
  ) {
    return true;
  }
  // Scales: 1/4" = 1'-0", 1/8"=1', 1" = 20', 1:100, SCALE: 1/4" = 1'-0"
  if (/(?:\d+\/\d+\s*["']|\d+\s*["']\s*=\s*\d+|\b1\s*:\s*\d+\b)/.test(norm)) return true;
  if (/^SCALE\b/.test(norm)) return true;
  // Pure numbers / page counts / revisions
  if (/^[\d\s.,#/-]+$/.test(norm)) return true;
  if (/^(?:PAGE|SHEET)\s+\d+(?:\s*(?:OF|\/)\s*\d+)?$/.test(norm)) return true;
  if (/^\d+\s*(?:OF|\/)\s*\d+$/.test(norm)) return true;
  if (/^REV\.?\s*[A-Z0-9]{1,3}$/.test(norm)) return true;
  return false;
}

function isNoiseOrBoilerplate(
  text: string,
  sheetNumber: string | null,
  boilerplateSet: Set<string>
): boolean {
  const norm = normalizeUpper(text);
  if (norm.length < 2) return true;

  // Must contain at least 2 alphabetic characters (rejects single-letter tokens & punctuation)
  const alphaOnly = norm.replace(/[^A-Z]/g, '');
  if (alphaOnly.length < 2) return true;

  if (boilerplateSet.has(norm)) return true;
  if (FIELD_HEADER_LABELS.has(norm)) return true;
  if (isPureDateOrScaleOrRevision(norm)) return true;

  if (sheetNumber) {
    const normSheet = normalizeUpper(sheetNumber);
    if (norm === normSheet) return true;
    const compactText = norm.replace(/[-.\s]/g, '');
    const compactSheet = normSheet.replace(/[-.\s]/g, '');
    if (compactText === compactSheet) return true;
  }

  return false;
}

function parseOutlineTitle(rawTitle: string): {
  sheetNumber: string | null;
  description: string | null;
} | null {
  const title = rawTitle.trim().replace(/\s+/g, ' ');
  if (!title) return null;

  // Ignore generic auto-generated "Page 1" / "Page 12" bookmarks
  if (/^(?:PAGE|P\.?)\s*\d+$/i.test(title)) return null;

  const splitMatch = title.match(OUTLINE_SPLIT_RE);
  if (splitMatch && isValidSheetNumber(splitMatch[1])) {
    return {
      sheetNumber: normalizeSheetNumber(splitMatch[1]),
      description: cleanDescription(splitMatch[2]),
    };
  }

  if (isValidSheetNumber(title)) {
    return {
      sheetNumber: normalizeSheetNumber(title),
      description: null,
    };
  }

  const desc = cleanDescription(title);
  if (desc && /[A-Z]{2,}/i.test(desc)) {
    return {
      sheetNumber: null,
      description: desc,
    };
  }

  return null;
}

async function resolveOutlinePageNumber(
  pdfDoc: PDFDocumentProxy,
  dest: unknown
): Promise<number | null> {
  try {
    let resolved = dest;
    if (typeof resolved === 'string') {
      resolved = await pdfDoc.getDestination(resolved);
    }
    if (!Array.isArray(resolved) || resolved.length === 0) return null;
    const ref = resolved[0];
    if (typeof ref === 'number' && Number.isFinite(ref)) {
      return ref + 1;
    }
    if (ref && typeof ref === 'object') {
      const idx = await pdfDoc.getPageIndex(ref as Parameters<PDFDocumentProxy['getPageIndex']>[0]);
      if (Number.isFinite(idx) && idx >= 0) {
        return idx + 1;
      }
    }
  } catch {
    // Ignore unresolvable bookmark destinations
  }
  return null;
}

async function loadDocumentOutlines(
  pdfDoc: PDFDocumentProxy,
  entry: DocSheetIndexEntry,
  numPages: number,
  signal?: AbortSignal
): Promise<boolean> {
  if (entry.outlineLoaded) return false;
  entry.outlineLoaded = true;

  let outline: Awaited<ReturnType<PDFDocumentProxy['getOutline']>> | null = null;
  try {
    outline = await pdfDoc.getOutline();
  } catch {
    return false;
  }
  if (!outline || outline.length === 0 || signal?.aborted) return false;

  const flatItems: Array<{ title: string; dest: unknown }> = [];
  const walk = (nodes: typeof outline) => {
    if (!nodes) return;
    for (const node of nodes) {
      if (node.title && node.dest) {
        flatItems.push({ title: node.title, dest: node.dest });
      }
      if (Array.isArray(node.items) && node.items.length > 0) {
        walk(node.items);
      }
    }
  };
  walk(outline);

  let updatedAny = false;
  for (let i = 0; i < flatItems.length; i++) {
    if (signal?.aborted) break;
    const item = flatItems[i];
    const parsed = parseOutlineTitle(item.title);
    if (!parsed) continue;
    const pageNumber = await resolveOutlinePageNumber(pdfDoc, item.dest);
    if (!pageNumber || pageNumber < 1 || pageNumber > numPages) continue;

    const existing = entry.metaByPage.get(pageNumber);
    const existingScore =
      (existing?.sheetNumber ? 2 : 0) + (existing?.description ? 1 : 0);
    const candidateScore =
      (parsed.sheetNumber ? 2 : 0) + (parsed.description ? 1 : 0);

    if (!existing || candidateScore > existingScore) {
      entry.metaByPage.set(pageNumber, {
        pageNumber,
        sheetNumber: parsed.sheetNumber,
        description: parsed.description,
        source: 'outline',
      });
      updatedAny = true;
    }
  }

  return updatedAny;
}

async function loadDocumentPageLabels(
  pdfDoc: PDFDocumentProxy,
  entry: DocSheetIndexEntry,
  numPages: number,
  signal?: AbortSignal
): Promise<boolean> {
  if (entry.pageLabelsLoaded) return false;
  entry.pageLabelsLoaded = true;

  let labels: string[] | null = null;
  try {
    labels = await pdfDoc.getPageLabels().catch(() => null);
  } catch {
    return false;
  }
  if (!Array.isArray(labels) || labels.length === 0 || signal?.aborted) return false;

  let updatedAny = false;
  const limit = Math.min(labels.length, numPages);
  for (let i = 0; i < limit; i++) {
    if (signal?.aborted) break;
    const pageNumber = i + 1;
    const raw = typeof labels[i] === 'string' ? labels[i].trim().replace(/\s+/g, ' ') : '';
    if (!raw) continue;
    // Skip plain sequential integer labels ("1", "2", ..., or zero-padded equal to pageNumber)
    if (raw === String(pageNumber)) continue;
    if (/^\d+$/.test(raw) && Number(raw) === pageNumber) continue;

    const parsed = parseOutlineTitle(raw);
    if (!parsed || (!parsed.sheetNumber && !parsed.description)) continue;

    entry.pageLabelFallbacks.set(pageNumber, parsed);

    // Seed immediately as low-priority fallback for any field still missing
    const existing = entry.metaByPage.get(pageNumber);
    const nextSheet = existing?.sheetNumber ?? parsed.sheetNumber;
    const nextDesc = existing?.description ?? parsed.description;
    if (
      !existing ||
      existing.sheetNumber !== nextSheet ||
      existing.description !== nextDesc
    ) {
      entry.metaByPage.set(pageNumber, {
        pageNumber,
        sheetNumber: nextSheet,
        description: nextDesc,
        source: existing?.source === 'outline' ? 'outline' : nextSheet || nextDesc ? 'titleblock' : 'none',
      });
      updatedAny = true;
    }
  }

  return updatedAny;
}

function applyMatrix(m: number[], x: number, y: number): { x: number; y: number } {
  return {
    x: m[0] * x + m[2] * y + m[4],
    y: m[1] * x + m[3] * y + m[5],
  };
}

function findTallVerticalDividersFromSegments(
  segments: Array<{ posPt: number; startPt: number; endPt: number }>,
  pageW: number,
  pageH: number
): number[] {
  const minDividerX = Math.max(0, pageW - 360);
  const maxDividerX = Math.max(0, pageW - 54);
  if (maxDividerX <= minDividerX) return [];

  const minSpanH = pageH * 0.4;
  // Bucket collinear vertical segments within 2pt of x so split dividers still merge cleanly
  const buckets = new Map<
    number,
    { minPos: number; minY: number; maxY: number; intervals: Array<[number, number]> }
  >();

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg.posPt < minDividerX || seg.posPt > maxDividerX) continue;
    const s = Math.max(0, Math.min(seg.startPt, seg.endPt));
    const e = Math.min(pageH, Math.max(seg.startPt, seg.endPt));
    if (e - s < 6) continue;

    const key = Math.round(seg.posPt / 2);
    let b = buckets.get(key);
    if (!b) {
      b = { minPos: seg.posPt, minY: s, maxY: e, intervals: [[s, e]] };
      buckets.set(key, b);
    } else {
      if (seg.posPt < b.minPos) b.minPos = seg.posPt;
      if (s < b.minY) b.minY = s;
      if (e > b.maxY) b.maxY = e;
      b.intervals.push([s, e]);
    }
  }

  const qualifying: number[] = [];
  for (const b of buckets.values()) {
    if (b.maxY - b.minY < minSpanH) continue;
    // Compute merged non-overlapping vertical coverage so scattered short ticks don't masquerade as a divider
    b.intervals.sort((a, c) => a[0] - c[0]);
    let covered = 0;
    let curStart = b.intervals[0][0];
    let curEnd = b.intervals[0][1];
    for (let i = 1; i < b.intervals.length; i++) {
      const [s, e] = b.intervals[i];
      if (s <= curEnd + 8) {
        if (e > curEnd) curEnd = e;
      } else {
        covered += curEnd - curStart;
        curStart = s;
        curEnd = e;
      }
    }
    covered += curEnd - curStart;
    if (covered >= minSpanH) {
      qualifying.push(b.minPos);
    }
  }

  if (qualifying.length <= 1) return qualifying;

  qualifying.sort((a, b) => a - b);
  const deduped: number[] = [qualifying[0]];
  for (let i = 1; i < qualifying.length; i++) {
    if (qualifying[i] - deduped[deduped.length - 1] > 4) {
      deduped.push(qualifying[i]);
    }
  }
  return deduped;
}

async function detectVerticalDividersFromSharedOperatorList(
  tabId: string,
  revision: number,
  pageNumber: number,
  page: PDFPageProxy,
  baseVp: ReturnType<PDFPageProxy['getViewport']>,
  pageW: number,
  pageH: number
): Promise<number[]> {
  const minDividerX = Math.max(0, pageW - 360);
  const maxDividerX = Math.max(0, pageW - 54);
  if (maxDividerX <= minDividerX) return [];

  try {
    const opList = await getSharedOperatorList(tabId, revision, pageNumber, page);
    if (!opList) return [];
    const { OPS } = pdfjsLib;
    const ctmStack: number[][] = [];
    let ctm: number[] = [1, 0, 0, 1, 0, 0];
    const vSegs: Array<{ posPt: number; startPt: number; endPt: number }> = [];

    const maybeRecordVertical = (x1: number, y1: number, x2: number, y2: number) => {
      if (!Number.isFinite(x1 + y1 + x2 + y2)) return;
      const dx = Math.abs(x2 - x1);
      const dy = Math.abs(y2 - y1);
      if (dx <= 1.2 && dy >= 10) {
        const posPt = (x1 + x2) * 0.5;
        if (posPt >= minDividerX && posPt <= maxDividerX) {
          vSegs.push({
            posPt,
            startPt: Math.min(y1, y2),
            endPt: Math.max(y1, y2),
          });
        }
      }
    };

    let curX = 0;
    let curY = 0;
    let startX = 0;
    let startY = 0;

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];

      if (fn === OPS.save) {
        ctmStack.push([...ctm]);
      } else if (fn === OPS.restore) {
        ctm = ctmStack.pop() || [1, 0, 0, 1, 0, 0];
      } else if (fn === OPS.paintFormXObjectBegin) {
        ctmStack.push([...ctm]);
        if (Array.isArray(args) && Array.isArray(args[0]) && args[0].length >= 6) {
          ctm = pdfjsLib.Util.transform(ctm, args[0] as number[]);
        }
      } else if (fn === OPS.paintFormXObjectEnd) {
        ctm = ctmStack.pop() || [1, 0, 0, 1, 0, 0];
      } else if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
        ctm = pdfjsLib.Util.transform(ctm, args as number[]);
      } else if (fn === OPS.constructPath && Array.isArray(args) && args.length >= 2) {
        const rawData = Array.isArray(args[1]) ? args[1][0] : args[1];
        if (!rawData || typeof rawData.length !== 'number') continue;
        const combined = pdfjsLib.Util.transform(baseVp.transform, ctm);
        let sx = 0;
        let sy = 0;
        let lx = 0;
        let ly = 0;
        let idx = 0;

        while (idx < rawData.length) {
          const subOp = rawData[idx++];
          if (subOp === 0) {
            const p = applyMatrix(combined, rawData[idx++], rawData[idx++]);
            sx = p.x;
            sy = p.y;
            lx = p.x;
            ly = p.y;
          } else if (subOp === 1) {
            const p = applyMatrix(combined, rawData[idx++], rawData[idx++]);
            maybeRecordVertical(lx, ly, p.x, p.y);
            lx = p.x;
            ly = p.y;
          } else if (subOp === 2) {
            idx += 4;
            const p = applyMatrix(combined, rawData[idx++], rawData[idx++]);
            lx = p.x;
            ly = p.y;
          } else if (subOp === 3) {
            idx += 2;
            const p = applyMatrix(combined, rawData[idx++], rawData[idx++]);
            lx = p.x;
            ly = p.y;
          } else if (subOp === 4) {
            maybeRecordVertical(lx, ly, sx, sy);
            lx = sx;
            ly = sy;
          } else {
            break;
          }
        }
      } else if (fn === OPS.moveTo && Array.isArray(args) && args.length >= 2) {
        const combined = pdfjsLib.Util.transform(baseVp.transform, ctm);
        const p = applyMatrix(combined, args[0], args[1]);
        curX = p.x;
        curY = p.y;
        startX = p.x;
        startY = p.y;
      } else if (fn === OPS.lineTo && Array.isArray(args) && args.length >= 2) {
        const combined = pdfjsLib.Util.transform(baseVp.transform, ctm);
        const p = applyMatrix(combined, args[0], args[1]);
        maybeRecordVertical(curX, curY, p.x, p.y);
        curX = p.x;
        curY = p.y;
      } else if (fn === OPS.closePath) {
        maybeRecordVertical(curX, curY, startX, startY);
        curX = startX;
        curY = startY;
      } else if (fn === OPS.rectangle && Array.isArray(args) && args.length >= 4) {
        const combined = pdfjsLib.Util.transform(baseVp.transform, ctm);
        const rx = args[0];
        const ry = args[1];
        const rw = args[2];
        const rh = args[3];
        const p1 = applyMatrix(combined, rx, ry);
        const p2 = applyMatrix(combined, rx + rw, ry);
        const p3 = applyMatrix(combined, rx + rw, ry + rh);
        const p4 = applyMatrix(combined, rx, ry + rh);
        maybeRecordVertical(p1.x, p1.y, p2.x, p2.y);
        maybeRecordVertical(p2.x, p2.y, p3.x, p3.y);
        maybeRecordVertical(p3.x, p3.y, p4.x, p4.y);
        maybeRecordVertical(p4.x, p4.y, p1.x, p1.y);
      }
    }

    return findTallVerticalDividersFromSegments(vSegs, pageW, pageH);
  } catch {
    return [];
  }
}

function selectSidebarDividerFromCandidates(
  candidates: number[],
  pageW: number,
  boilerplateRightOffsetPt: number | null
): number {
  // 1. Anchor to cross-page boilerplate boundary when available: prefer divider in [boilerplateLeftX - 48, boilerplateLeftX + 12] closest to boilerplateLeftX - 8
  if (boilerplateRightOffsetPt !== null) {
    const boilerplateLeftX = pageW - boilerplateRightOffsetPt;
    const minNear = boilerplateLeftX - 48;
    const maxNear = boilerplateLeftX + 12;
    const targetX = boilerplateLeftX - 8;
    let bestAnchored: number | null = null;
    let bestDist = Infinity;
    for (let i = 0; i < candidates.length; i++) {
      const x = candidates[i];
      if (x >= minNear && x <= maxNear) {
        const dist = Math.abs(x - targetX);
        if (dist < bestDist) {
          bestDist = dist;
          bestAnchored = x;
        }
      }
    }
    if (bestAnchored !== null) {
      return bestAnchored;
    }
  }

  // 2. Before boilerplate is ready (or if no divider sits near boilerplateLeftX):
  // prefer the leftmost divider inside the tighter 270pt (3.75") right-edge band
  const tightMinX = pageW - 270;
  for (let i = 0; i < candidates.length; i++) {
    if (candidates[i] >= tightMinX) {
      return candidates[i];
    }
  }

  // 3. Fall back to leftmost divider within the wider 360pt band
  return candidates[0];
}

type SidebarBoundarySource = 'divider' | 'boilerplate' | 'fallback';

function resolveCachedSidebarLeftBoundaryInfo(
  tabId: string,
  revision: number,
  pageNumber: number,
  pageW: number,
  pageH: number,
  entry: DocSheetIndexEntry
): { leftPt: number; fromVectorDivider: boolean; source: SidebarBoundarySource } {
  const sizeKey = makeSizeKey(pageW, pageH);

  // 1. Per-page-size cached vector sidebar divider candidates (detected once from 1-2 sample pages)
  let candidates = entry.sidebarDividerCandidatesBySize.get(sizeKey);

  // 2. Opportunistic check of already-cached snap targets (zero extra operatorList work)
  if ((!candidates || candidates.length === 0) && pageNumber > 0) {
    const cachedSnap = getCachedSnapTargets(tabId, revision, pageNumber);
    if (cachedSnap) {
      const vSegs = cachedSnap.vectorLines
        .filter((vl) => vl.orientation === 'v')
        .map((vl) => ({ posPt: vl.posPt, startPt: vl.startPt, endPt: vl.endPt }));
      const found = findTallVerticalDividersFromSegments(vSegs, pageW, pageH);
      if (found.length > 0) {
        entry.sidebarDividerCandidatesBySize.set(sizeKey, found);
        candidates = found;
      }
    }
  }

  if (candidates && candidates.length > 0) {
    return {
      leftPt: selectSidebarDividerFromCandidates(candidates, pageW, entry.boilerplateRightOffsetPt),
      fromVectorDivider: true,
      source: 'divider',
    };
  }

  // 3. Fallback to minimum x of repeated cross-page boilerplate text in right 18% (clamped to [pageW - 324, pageW - 108])
  if (entry.boilerplateRightOffsetPt !== null) {
    const candidateX = pageW - entry.boilerplateRightOffsetPt;
    return {
      leftPt: Math.max(pageW - 324, Math.min(pageW - 108, candidateX)),
      fromVectorDivider: false,
      source: 'boilerplate',
    };
  }

  // 4. Final fallback: ~3.5" max (or 14% of width on narrower sheets)
  return {
    leftPt: pageW - Math.min(252, pageW * 0.14),
    fromVectorDivider: false,
    source: 'fallback',
  };
}

function resolveCachedSidebarLeftBoundary(
  tabId: string,
  revision: number,
  pageNumber: number,
  pageW: number,
  pageH: number,
  entry: DocSheetIndexEntry
): number {
  return resolveCachedSidebarLeftBoundaryInfo(
    tabId,
    revision,
    pageNumber,
    pageW,
    pageH,
    entry
  ).leftPt;
}

/**
 * Pure in-memory helper returning the detected right-edge title-block width fraction
 * (clamped to [0.06, 0.22]) so Pages widget thumbnails frame the real title-block column.
 */
export function getBlueprintSidebarCropFraction(
  tabId: string,
  revision: number,
  pageW: number,
  pageH: number
): number {
  const safeW = Math.max(1, pageW);
  const safeH = Math.max(1, pageH);
  const entry = getOrCreateEntry(tabId, revision);
  const sidebarLeftPt = resolveCachedSidebarLeftBoundary(
    tabId,
    revision,
    0,
    safeW,
    safeH,
    entry
  );
  const frac = (safeW - sidebarLeftPt) / safeW;
  return Math.max(0.06, Math.min(0.22, frac));
}

/**
 * Pure in-memory lookup returning the cached `sheetNumberBox` (if available for this page)
 * along with the detected right-edge title-block sidebar left boundary in PDF points.
 */
export function getCachedBlueprintSheetNumberBox(
  tabId: string,
  revision: number,
  pageNumber: number,
  pageW: number,
  pageH: number
): {
  sheetNumberBox: TitleBlockRegionBox | null;
  sidebarLeftPt: number;
} {
  const safeW = Math.max(1, pageW);
  const safeH = Math.max(1, pageH);
  const entry = getOrCreateEntry(tabId, revision);
  const region = entry.titleBlockRegionsByPage.get(pageNumber);
  const sidebarLeftPt = resolveCachedSidebarLeftBoundary(
    tabId,
    revision,
    0,
    safeW,
    safeH,
    entry
  );
  return {
    sheetNumberBox: region?.sheetNumberBox ?? null,
    sidebarLeftPt,
  };
}

function convertHubItemsToRawTextItems(pageData: PageUniversalData): RawTransformedTextItem[] {
  const { width: pageW, height: pageH, textItems } = pageData;
  const out: RawTransformedTextItem[] = [];
  for (let i = 0; i < textItems.length; i++) {
    const item = textItems[i];
    if (!item.str || !item.str.trim()) continue;
    if (!Number.isFinite(item.x) || !Number.isFinite(item.y)) continue;
    if (item.x < -16 || item.x > pageW + 16 || item.y < -16 || item.y > pageH + 16) continue;
    if (!Number.isFinite(item.fontSizePt) || item.fontSizePt < 1 || item.fontSizePt > 400) continue;

    out.push({
      str: item.str,
      x: item.x,
      y: item.y,
      widthPt: item.width,
      fontSizePt: item.fontSizePt,
      angleDeg: item.angleDeg,
    });
  }
  return out;
}

function groupSidebarTextLines(items: RawTransformedTextItem[]): GroupedTextLine[] {
  const horizItems: RawTransformedTextItem[] = [];
  const vertNegItems: RawTransformedTextItem[] = []; // angleDeg ~ -90 (bottom-to-top)
  const vertPosItems: RawTransformedTextItem[] = []; // angleDeg ~ +90 (top-to-bottom)

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (Math.abs(it.angleDeg) <= 15) {
      horizItems.push(it);
    } else if (Math.abs(Math.abs(it.angleDeg) - 90) <= 15) {
      if (it.angleDeg < 0) {
        vertNegItems.push(it);
      } else {
        vertPosItems.push(it);
      }
    }
  }

  const lines: GroupedTextLine[] = [];

  const MAX_CLUSTER_FONT_RATIO = 2.2;
  const STACKED_BASELINE_MIN_FONT_FACTOR = 0.75;
  const STACKED_INLINE_OVERLAP_PT = 2;
  const NEGATIVE_GAP_SPLIT_FONT_FACTOR = 0.35;

  // 1. Horizontal lines: cluster by y within fontSizePt * 0.55, sort L->R by x
  if (horizItems.length > 0) {
    horizItems.sort((a, b) => a.y - b.y || a.x - b.x);
    const clusters: Array<{
      anchorY: number;
      minFont: number;
      maxFont: number;
      members: RawTransformedTextItem[];
    }> = [];

    for (const it of horizItems) {
      let matched = false;
      const itMinX = it.x;
      const itMaxX = it.x + Math.max(0, it.widthPt);

      for (let k = clusters.length - 1; k >= 0; k--) {
        const c = clusters[k];
        if (it.y - c.anchorY > Math.max(20, c.maxFont * 2, it.fontSizePt * 2)) break;

        const tol = Math.max(c.maxFont, it.fontSizePt) * 0.55;
        if (Math.abs(it.y - c.anchorY) > tol) continue;

        // Guard 1: Reject large font-size mismatches (e.g. 50pt sheet number + 9.6pt "SHEET" caption)
        const nextMinFont = Math.min(c.minFont, it.fontSizePt);
        const nextMaxFont = Math.max(c.maxFont, it.fontSizePt);
        if (nextMaxFont / Math.max(1, nextMinFont) > MAX_CLUSTER_FONT_RATIO) {
          continue;
        }

        // Guard 2: Reject vertically stacked items that overlap horizontally on different baselines
        let hasStackedOverlap = false;
        for (let mIdx = 0; mIdx < c.members.length; mIdx++) {
          const m = c.members[mIdx];
          const pairMinFont = Math.min(m.fontSizePt, it.fontSizePt);
          const mMinX = m.x;
          const mMaxX = m.x + Math.max(0, m.widthPt);
          const horizOverlap =
            Math.min(mMaxX, itMaxX) > Math.max(mMinX, itMinX) + STACKED_INLINE_OVERLAP_PT;
          if (
            Math.abs(it.y - m.y) > pairMinFont * STACKED_BASELINE_MIN_FONT_FACTOR &&
            horizOverlap
          ) {
            hasStackedOverlap = true;
            break;
          }
        }
        if (hasStackedOverlap) continue;

        c.members.push(it);
        c.minFont = nextMinFont;
        c.maxFont = nextMaxFont;
        matched = true;
        break;
      }
      if (!matched) {
        clusters.push({
          anchorY: it.y,
          minFont: it.fontSizePt,
          maxFont: it.fontSizePt,
          members: [it],
        });
      }
    }

    for (const c of clusters) {
      c.members.sort((a, b) => a.x - b.x);
      // Split into sub-lines if a wide horizontal gap separates distinct cells OR if items overlap/stack negatively
      const subRuns: RawTransformedTextItem[][] = [[c.members[0]]];
      for (let i = 1; i < c.members.length; i++) {
        const prev = c.members[i - 1];
        const cur = c.members[i];
        const prevRight = prev.x + Math.max(0, prev.widthPt);
        const gap = cur.x - prevRight;
        const splitTol = Math.max(20, Math.max(prev.fontSizePt, cur.fontSizePt) * 2.5);
        const isNegativeOverlap =
          cur.x < prevRight - prev.fontSizePt * NEGATIVE_GAP_SPLIT_FONT_FACTOR;
        if (gap > splitTol || isNegativeOverlap) {
          subRuns.push([cur]);
        } else {
          subRuns[subRuns.length - 1].push(cur);
        }
      }

      for (const run of subRuns) {
        let text = '';
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        let maxFont = 0;

        for (let i = 0; i < run.length; i++) {
          const it = run[i];
          if (i > 0) {
            const prev = run[i - 1];
            const gap = it.x - (prev.x + prev.widthPt);
            const spaceTol = Math.max(prev.fontSizePt, it.fontSizePt) * 0.18;
            if (gap > spaceTol && !text.endsWith(' ') && !it.str.startsWith(' ')) {
              text += ' ';
            }
          }
          text += it.str;
          if (it.x < minX) minX = it.x;
          if (it.x + it.widthPt > maxX) maxX = it.x + it.widthPt;
          if (it.y - it.fontSizePt < minY) minY = it.y - it.fontSizePt;
          if (it.y > maxY) maxY = it.y;
          if (it.fontSizePt > maxFont) maxFont = it.fontSizePt;
        }

        const trimmed = text.trim().replace(/\s+/g, ' ');
        if (!trimmed) continue;
        lines.push({
          text: trimmed,
          orientation: 'h',
          readingDir: 1,
          x: minX,
          y: maxY,
          minX,
          maxX,
          minY,
          maxY,
          centerX: (minX + maxX) * 0.5,
          centerY: (minY + maxY) * 0.5,
          fontSizePt: maxFont,
        });
      }
    }
  }

  // 2. Vertical lines (±90°): cluster by x within fontSizePt * 0.55, sort in reading order
  const processVertical = (vItems: RawTransformedTextItem[], readingDir: -1 | 1) => {
    if (vItems.length === 0) return;
    vItems.sort((a, b) => a.x - b.x || (readingDir < 0 ? b.y - a.y : a.y - b.y));
    const clusters: Array<{
      anchorX: number;
      minFont: number;
      maxFont: number;
      members: RawTransformedTextItem[];
    }> = [];

    for (const it of vItems) {
      let matched = false;
      const itSpan = Math.max(0, it.widthPt);
      const itMinY = readingDir < 0 ? it.y - itSpan : it.y;
      const itMaxY = readingDir < 0 ? it.y : it.y + itSpan;

      for (let k = clusters.length - 1; k >= 0; k--) {
        const c = clusters[k];
        if (it.x - c.anchorX > Math.max(20, c.maxFont * 2, it.fontSizePt * 2)) break;

        const tol = Math.max(c.maxFont, it.fontSizePt) * 0.55;
        if (Math.abs(it.x - c.anchorX) > tol) continue;

        // Guard 1: Reject large font-size mismatches for rotated title blocks
        const nextMinFont = Math.min(c.minFont, it.fontSizePt);
        const nextMaxFont = Math.max(c.maxFont, it.fontSizePt);
        if (nextMaxFont / Math.max(1, nextMinFont) > MAX_CLUSTER_FONT_RATIO) {
          continue;
        }

        // Guard 2: Reject perpendicularly stacked rotated items whose Y spans overlap on different X baselines
        let hasStackedOverlap = false;
        for (let mIdx = 0; mIdx < c.members.length; mIdx++) {
          const m = c.members[mIdx];
          const pairMinFont = Math.min(m.fontSizePt, it.fontSizePt);
          const mSpan = Math.max(0, m.widthPt);
          const mMinY = readingDir < 0 ? m.y - mSpan : m.y;
          const mMaxY = readingDir < 0 ? m.y : m.y + mSpan;
          const vertOverlap =
            Math.min(mMaxY, itMaxY) > Math.max(mMinY, itMinY) + STACKED_INLINE_OVERLAP_PT;
          if (
            Math.abs(it.x - m.x) > pairMinFont * STACKED_BASELINE_MIN_FONT_FACTOR &&
            vertOverlap
          ) {
            hasStackedOverlap = true;
            break;
          }
        }
        if (hasStackedOverlap) continue;

        c.members.push(it);
        c.minFont = nextMinFont;
        c.maxFont = nextMaxFont;
        matched = true;
        break;
      }
      if (!matched) {
        clusters.push({
          anchorX: it.x,
          minFont: it.fontSizePt,
          maxFont: it.fontSizePt,
          members: [it],
        });
      }
    }

    for (const c of clusters) {
      // readingDir < 0 (angleDeg ~ -90): descending y (bottom-to-top)
      // readingDir > 0 (angleDeg ~ +90): ascending y (top-to-bottom)
      c.members.sort((a, b) => (readingDir < 0 ? b.y - a.y : a.y - b.y));

      const subRuns: RawTransformedTextItem[][] = [[c.members[0]]];
      for (let i = 1; i < c.members.length; i++) {
        const prev = c.members[i - 1];
        const cur = c.members[i];
        const prevSpan = Math.max(0, prev.widthPt);
        const gap =
          readingDir < 0
            ? prev.y - prevSpan - cur.y
            : cur.y - (prev.y + prevSpan);
        const splitTol = Math.max(22, Math.max(prev.fontSizePt, cur.fontSizePt) * 2.8);
        const isNegativeOverlap = gap < -prev.fontSizePt * NEGATIVE_GAP_SPLIT_FONT_FACTOR;
        if (gap > splitTol || isNegativeOverlap) {
          subRuns.push([cur]);
        } else {
          subRuns[subRuns.length - 1].push(cur);
        }
      }

      for (const run of subRuns) {
        let text = '';
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        let maxFont = 0;

        for (let i = 0; i < run.length; i++) {
          const it = run[i];
          if (i > 0) {
            const prev = run[i - 1];
            const gap =
              readingDir < 0
                ? prev.y - prev.widthPt - it.y
                : it.y - (prev.y + prev.widthPt);
            const spaceTol = Math.max(prev.fontSizePt, it.fontSizePt) * 0.18;
            if (gap > spaceTol && !text.endsWith(' ') && !it.str.startsWith(' ')) {
              text += ' ';
            }
          }
          text += it.str;
          const itemMinX = readingDir < 0 ? it.x - it.fontSizePt : it.x;
          const itemMaxX = readingDir < 0 ? it.x : it.x + it.fontSizePt;
          const itemMinY = readingDir < 0 ? it.y - it.widthPt : it.y;
          const itemMaxY = readingDir < 0 ? it.y : it.y + it.widthPt;
          if (itemMinX < minX) minX = itemMinX;
          if (itemMaxX > maxX) maxX = itemMaxX;
          if (itemMinY < minY) minY = itemMinY;
          if (itemMaxY > maxY) maxY = itemMaxY;
          if (it.fontSizePt > maxFont) maxFont = it.fontSizePt;
        }

        const trimmed = text.trim().replace(/\s+/g, ' ');
        if (!trimmed) continue;
        lines.push({
          text: trimmed,
          orientation: 'v',
          readingDir,
          x: c.anchorX,
          y: minY,
          minX,
          maxX,
          minY,
          maxY,
          centerX: (minX + maxX) * 0.5,
          centerY: (minY + maxY) * 0.5,
          fontSizePt: maxFont,
        });
      }
    }
  };

  processVertical(vertNegItems, -1);
  processVertical(vertPosItems, 1);

  return lines;
}

/**
 * Builds/refines cross-page global boilerplate, short/cryptic repeated CAD/logo glyphs,
 * and discipline-level repeated strings purely in memory across ALL pages currently
 * present in the Universal Page Data Hub (zero PDF.js calls).
 */
function buildBoilerplateFromHub(
  entry: DocSheetIndexEntry,
  hubMap: Map<number, PageUniversalData>,
  forceRefine: boolean
): boolean {
  const availablePages = Array.from(hubMap.keys()).sort((a, b) => a - b);
  const count = availablePages.length;
  if (count < 3) return false;

  // Compute as soon as 6+ pages are indexed, periodically during large streams, or on final refine pass
  const shouldBuild =
    (entry.boilerplateSampleCount === 0 && (count >= 6 || forceRefine)) ||
    (forceRefine && count > entry.boilerplateSampleCount) ||
    (entry.boilerplateSampleCount > 0 && count >= entry.boilerplateSampleCount + 24);
  if (!shouldBuild) return false;

  const stringPageCounts = new Map<string, number>();
  const stringMaxRightOffset = new Map<string, number>();

  for (let s = 0; s < count; s++) {
    const pageData = hubMap.get(availablePages[s]);
    if (!pageData || pageData.textItems.length === 0) continue;

    const pageW = pageData.width;
    const pageH = pageData.height;
    const allItems = convertHubItemsToRawTextItems(pageData);
    const right18Threshold = pageW * 0.82;
    const sidebarCandidates = allItems.filter(
      (it) =>
        it.x >= right18Threshold || (it.y >= pageH - 180 && it.x >= pageW - 360)
    );
    const grouped = groupSidebarTextLines(sidebarCandidates);

    const seenOnPage = new Set<string>();
    for (let j = 0; j < grouped.length; j++) {
      const line = grouped[j];
      const norm = normalizeUpper(line.text);
      if (norm.length < 1) continue;
      if (!seenOnPage.has(norm)) {
        seenOnPage.add(norm);
        stringPageCounts.set(norm, (stringPageCounts.get(norm) || 0) + 1);
      }
      if (norm.length >= 2 && line.minX >= right18Threshold) {
        const rightOffset = pageW - line.minX;
        const prevOffset = stringMaxRightOffset.get(norm) ?? 0;
        if (rightOffset > prevOffset) {
          stringMaxRightOffset.set(norm, rightOffset);
        }
      }
    }
  }

  const nextBoilerplate = new Set<string>();
  const nextDisciplineRepeated = new Set<string>();
  let widestRepeatedOffset: number | null = null;
  const globalThreshold = count >= 4 ? Math.max(3, Math.ceil(count * 0.3)) : 2;

  for (const [norm, hitCount] of stringPageCounts.entries()) {
    const nonSpaceLen = norm.replace(/\s+/g, '').length;
    if (hitCount >= globalThreshold) {
      nextBoilerplate.add(norm);
      if (norm.length >= 2) {
        const offset = stringMaxRightOffset.get(norm);
        if (offset !== undefined && offset >= 60 && offset <= 360) {
          if (widestRepeatedOffset === null || offset > widestRepeatedOffset) {
            widestRepeatedOffset = offset;
          }
        }
      }
    } else if (nonSpaceLen <= 5 && hitCount >= 3) {
      // Short/cryptic repeated noise (e.g. "N AI", "NAI", "N", "AI", "NTS") is always boilerplate
      nextBoilerplate.add(norm);
    } else if (hitCount >= 4) {
      // Discipline-level repeated strings (e.g. structural consultant logos/headers on a subset of sheets)
      nextDisciplineRepeated.add(norm);
    }
  }

  entry.boilerplateSampleCount = count;
  entry.boilerplateStrings = nextBoilerplate;
  entry.disciplineRepeatedStrings = nextDisciplineRepeated;
  if (widestRepeatedOffset !== null) {
    entry.boilerplateRightOffsetPt = Math.max(108, Math.min(324, widestRepeatedOffset));
  }
  return true;
}

function joinStackedTitleLines(
  seed: GroupedTextLine,
  candidates: GroupedTextLine[]
): { text: string; lines: GroupedTextLine[] } {
  const chosen: GroupedTextLine[] = [seed];
  const used = new Set<GroupedTextLine>([seed]);

  const isSimilarFont = (a: number, b: number) =>
    Math.max(a, b) / Math.max(0.5, Math.min(a, b)) <= 1.32;

  const overlapRatio = (aMin: number, aMax: number, bMin: number, bMax: number) => {
    const overlap = Math.min(aMax, bMax) - Math.max(aMin, bMin);
    const shorter = Math.min(aMax - aMin, bMax - bMin);
    return shorter > 0 ? overlap / shorter : 0;
  };

  // Expand up to 2 total adjacent lines (max 3 lines total, favoring immediate neighbor above/below or left/right)
  for (let step = 0; step < 2; step++) {
    let bestNeighbor: GroupedTextLine | null = null;
    let bestDist = Infinity;

    for (const cand of candidates) {
      if (used.has(cand)) continue;
      if (cand.orientation !== seed.orientation) continue;
      if (cand.orientation === 'v' && cand.readingDir !== seed.readingDir) continue;
      if (!isSimilarFont(cand.fontSizePt, seed.fontSizePt)) continue;

      for (const anchor of chosen) {
        if (seed.orientation === 'h') {
          const dy = Math.abs(cand.centerY - anchor.centerY);
          const maxDy = Math.max(anchor.fontSizePt, cand.fontSizePt) * 2.15;
          if (dy <= 0.5 || dy > maxDy) continue;
          if (overlapRatio(anchor.minX, anchor.maxX, cand.minX, cand.maxX) < 0.2) continue;
          if (dy < bestDist) {
            bestDist = dy;
            bestNeighbor = cand;
          }
        } else {
          const dx = Math.abs(cand.x - anchor.x);
          const maxDx = Math.max(anchor.fontSizePt, cand.fontSizePt) * 2.15;
          if (dx <= 0.5 || dx > maxDx) continue;
          if (overlapRatio(anchor.minY, anchor.maxY, cand.minY, cand.maxY) < 0.2) continue;
          if (dx < bestDist) {
            bestDist = dx;
            bestNeighbor = cand;
          }
        }
      }
    }

    if (!bestNeighbor) break;
    chosen.push(bestNeighbor);
    used.add(bestNeighbor);
  }

  if (seed.orientation === 'h') {
    chosen.sort((a, b) => a.centerY - b.centerY);
  } else if (seed.readingDir < 0) {
    // Bottom-to-top vertical text stacks left-to-right across adjacent columns
    chosen.sort((a, b) => a.x - b.x);
  } else {
    // Top-to-bottom vertical text stacks right-to-left across adjacent columns
    chosen.sort((a, b) => b.x - a.x);
  }

  return {
    text: chosen.map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim(),
    lines: chosen,
  };
}

function buildRegionBoxFromLines(
  lines: GroupedTextLine[],
  pageW: number,
  pageH: number
): TitleBlockRegionBox | undefined {
  if (!lines || lines.length === 0) return undefined;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.minX < minX) minX = l.minX;
    if (l.maxX > maxX) maxX = l.maxX;
    if (l.minY < minY) minY = l.minY;
    if (l.maxY > maxY) maxY = l.maxY;
  }

  if (!Number.isFinite(minX + maxX + minY + maxY)) return undefined;
  const clampedMinX = Math.max(0, Math.min(pageW, minX));
  const clampedMaxX = Math.max(clampedMinX + 4, Math.min(pageW, maxX));
  const clampedMinY = Math.max(0, Math.min(pageH, minY));
  const clampedMaxY = Math.max(clampedMinY + 4, Math.min(pageH, maxY));

  const primary = lines[0];
  const angleDeg =
    primary.orientation === 'h' ? 0 : primary.readingDir < 0 ? -90 : 90;

  return {
    xPt: clampedMinX,
    yPt: clampedMinY,
    wPt: Math.max(4, clampedMaxX - clampedMinX),
    hPt: Math.max(4, clampedMaxY - clampedMinY),
    angleDeg,
    fontSizePt: primary.fontSizePt,
  };
}

const ISO_PAPER_OR_DETAIL_TAG_RE = /^[A-D][0-4]$/i;

function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

/**
 * Computes pure in-memory cross-page median sheet-number coordinates per page size
 * (requires >= 4 samples). Returns the set of sizeKeys where consensus newly formed
 * or shifted by > 12pt so callers can immediately re-evaluate affected pages.
 */
function computeSheetConsensusBySize(entry: DocSheetIndexEntry): Set<string> {
  const grouped = new Map<string, TitleBlockRegionBox[]>();
  for (const reg of entry.titleBlockRegionsByPage.values()) {
    if (!reg.sheetNumberBox) continue;
    const sizeKey = makeSizeKey(reg.pageWidthPt, reg.pageHeightPt);
    let list = grouped.get(sizeKey);
    if (!list) {
      list = [];
      grouped.set(sizeKey, list);
    }
    list.push(reg.sheetNumberBox);
  }

  const changedSizeKeys = new Set<string>();
  for (const [sizeKey, boxes] of grouped.entries()) {
    if (boxes.length < 4) continue;
    const centerX = computeMedian(boxes.map((b) => b.xPt + b.wPt * 0.5));
    const centerY = computeMedian(boxes.map((b) => b.yPt + b.hPt * 0.5));
    const fontSizePt = computeMedian(boxes.map((b) => b.fontSizePt ?? Math.min(b.wPt, b.hPt)));

    const prev = entry.sheetConsensusBySize.get(sizeKey);
    const newlyFormed = !prev;
    const shifted =
      prev !== undefined &&
      Math.hypot(centerX - prev.centerX, centerY - prev.centerY) > 12;

    entry.sheetConsensusBySize.set(sizeKey, {
      centerX,
      centerY,
      fontSizePt,
      sampleCount: boxes.length,
    });

    if (newlyFormed || shifted) {
      changedSizeKeys.add(sizeKey);
    }
  }

  return changedSizeKeys;
}

/**
 * Computes pure in-memory cross-page median sheet-title coordinates per page size
 * (requires >= 4 samples, prioritizing pages with clean descriptions >= 6 letters
 * that are not discipline-level repeated strings). Returns sizeKeys where consensus
 * newly formed or shifted by > 12pt so callers can immediately re-evaluate affected pages.
 */
function computeTitleConsensusBySize(entry: DocSheetIndexEntry): Set<string> {
  const grouped = new Map<
    string,
    Array<{ box: TitleBlockRegionBox; titleText: string | null }>
  >();

  for (const [pageNumber, reg] of entry.titleBlockRegionsByPage.entries()) {
    if (!reg.titleBox) continue;
    const sizeKey = makeSizeKey(reg.pageWidthPt, reg.pageHeightPt);
    let list = grouped.get(sizeKey);
    if (!list) {
      list = [];
      grouped.set(sizeKey, list);
    }
    const titleText =
      reg.titleText ?? entry.metaByPage.get(pageNumber)?.description ?? null;
    list.push({ box: reg.titleBox, titleText });
  }

  const changedSizeKeys = new Set<string>();
  for (const [sizeKey, samples] of grouped.entries()) {
    if (samples.length < 4) continue;

    const preferredBoxes: TitleBlockRegionBox[] = [];
    for (let i = 0; i < samples.length; i++) {
      const text = samples[i].titleText;
      if (!text) continue;
      const alphaCount = text.replace(/[^A-Za-z]/g, '').length;
      const normText = normalizeUpper(text);
      if (
        alphaCount >= 6 &&
        !entry.boilerplateStrings.has(normText) &&
        !entry.disciplineRepeatedStrings.has(normText)
      ) {
        preferredBoxes.push(samples[i].box);
      }
    }

    const boxes =
      preferredBoxes.length >= 3
        ? preferredBoxes
        : samples.map((s) => s.box);

    const centerX = computeMedian(boxes.map((b) => b.xPt + b.wPt * 0.5));
    const centerY = computeMedian(boxes.map((b) => b.yPt + b.hPt * 0.5));

    const prev = entry.titleConsensusBySize.get(sizeKey);
    const newlyFormed = !prev;
    const shifted =
      prev !== undefined &&
      Math.hypot(centerX - prev.centerX, centerY - prev.centerY) > 12;

    entry.titleConsensusBySize.set(sizeKey, {
      centerX,
      centerY,
      sampleCount: boxes.length,
    });

    if (newlyFormed || shifted) {
      changedSizeKeys.add(sizeKey);
    }
  }

  return changedSizeKeys;
}

const SUBTOKEN_DISQUALIFYING_PREV_RE =
  /^(?:SCALE|DATE|ISSUED|PLOT|REV\.?|REVISION|JOB|PROJECT|PROJ\.?|CLIENT|TEL\.?|FAX|ZIP|SUITE|STE\.?|BLDG\.?|FLOOR|FLR\.?|ROOM|RM\.?)$/i;
const SUBTOKEN_SHEET_LABEL_RE = /^(?:SHEET|DWG\.?|DRAWING)$/i;
const SUBTOKEN_LABEL_BRIDGE_RE = /^(?:NO\.?|NUMBER|#|ID|CODE|:)$/i;
const SUBTOKEN_INLINE_SHEET_LABEL_RE = /^(?:SHEET|DWG\.?|DRAWING)\s*[:#]\s*(.+)$/i;
const SUBTOKEN_DATE_SCALE_DIM_RE =
  /(?:[/'"=×]|^\d+(?:\.\d+)?(?:MM|CM|IN|FT|M|YD|SF|SQ|CF|LB|LBS|PSI|CFM|GPM|KW|KVA|AMP|HZ|DEG)$|\b\d+:\d+\b)/i;

function resolveSheetNumberCandidateFromLine(
  rawText: string,
  boilerplateStrings: Set<string>
): { code: string; penalty: number } | null {
  const trimmed = rawText.trim().replace(/\s+/g, ' ');
  if (!trimmed) return null;

  const norm = normalizeUpper(trimmed);
  if (boilerplateStrings.has(norm)) return null;

  // Priority 0 (top priority): exact strict whole-line or labeled match
  if (isValidSheetNumber(trimmed)) {
    const code = normalizeSheetNumber(trimmed);
    if (!boilerplateStrings.has(code)) {
      return { code, penalty: 0 };
    }
  } else {
    const labeled = trimmed.match(SHEET_NUMBER_LABELED_RE);
    if (labeled && isValidSheetNumber(labeled[1])) {
      const code = normalizeSheetNumber(labeled[1]);
      if (!boilerplateStrings.has(code)) {
        return { code, penalty: 0 };
      }
    }
  }

  // Fallback 1: Spaced CAD-glyph compaction (e.g. "A - 1 0 1", "S 1 . 0 2") -> -5 tiebreaker penalty
  if (
    trimmed.length <= 18 &&
    trimmed.includes(' ') &&
    !isPureDateOrScaleOrRevision(norm) &&
    (/\s+[-.]|[-.]\s+/.test(trimmed) ||
      /(?:^|\s)[A-Za-z0-9]\s+[A-Za-z0-9](?:\s|$)/.test(trimmed))
  ) {
    const compacted = trimmed.replace(/\s+/g, '');
    if (isValidSheetNumber(compacted)) {
      const code = normalizeSheetNumber(compacted);
      if (!boilerplateStrings.has(code)) {
        return { code, penalty: 5 };
      }
    }
  }

  // Fallback 2: Same-Y merged sub-token fallback -> -10 tiebreaker penalty
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length >= 2 || SUBTOKEN_INLINE_SHEET_LABEL_RE.test(trimmed)) {
    let bestLabeledCode: string | null = null;
    let bestRightmostCode: string | null = null;

    for (let i = 0; i < tokens.length; i++) {
      const rawTok = tokens[i];
      let candidateRaw = rawTok;
      let afterSheetLabel = false;

      const inlineSheetMatch = rawTok.match(SUBTOKEN_INLINE_SHEET_LABEL_RE);
      if (inlineSheetMatch) {
        candidateRaw = inlineSheetMatch[1];
        afterSheetLabel = true;
      } else {
        // Inspect nearest non-bridge preceding token (e.g. "SHEET NO. A1.01" vs "PROJECT NO. P2401")
        let prevIdx = i - 1;
        while (prevIdx >= 0 && SUBTOKEN_LABEL_BRIDGE_RE.test(tokens[prevIdx])) {
          prevIdx--;
        }
        if (prevIdx >= 0) {
          const prevClean = tokens[prevIdx].replace(/[:#]+$/, '');
          if (SUBTOKEN_DISQUALIFYING_PREV_RE.test(prevClean)) {
            continue;
          }
          if (SUBTOKEN_SHEET_LABEL_RE.test(prevClean)) {
            afterSheetLabel = true;
          }
        }
      }

      if (SUBTOKEN_DATE_SCALE_DIM_RE.test(candidateRaw)) continue;
      if (isPureDateOrScaleOrRevision(normalizeUpper(candidateRaw))) continue;

      const cleanedTok = candidateRaw.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
      if (!cleanedTok || !isValidSheetNumber(cleanedTok)) continue;

      const code = normalizeSheetNumber(cleanedTok);
      if (boilerplateStrings.has(code)) continue;

      if (afterSheetLabel) {
        bestLabeledCode = code;
      } else {
        bestRightmostCode = code;
      }
    }

    const chosen = bestLabeledCode ?? bestRightmostCode;
    if (chosen) {
      return { code: chosen, penalty: 10 };
    }
  }

  return null;
}

function extractSheetMetaFromLines(
  pageNumber: number,
  lines: GroupedTextLine[],
  pageW: number,
  pageH: number,
  boilerplateStrings: Set<string>,
  sheetConsensus?: SheetConsensusAnchor,
  titleConsensus?: TitleConsensusAnchor,
  disciplineRepeatedStrings?: Set<string>,
  options?: {
    sheetCandidateLines?: GroupedTextLine[];
    bottomThresholdY?: number;
  }
): {
  meta: BlueprintSheetMeta;
  sheetNumberBox?: TitleBlockRegionBox;
  titleBox?: TitleBlockRegionBox;
} {
  const sheetLines = options?.sheetCandidateLines ?? lines;
  if (lines.length === 0 && sheetLines.length === 0) {
    return {
      meta: { pageNumber, sheetNumber: null, description: null, source: 'none' },
    };
  }

  // 1. Sheet Number: largest-font valid sheet code in the bottom 3.5" (252pt) of the sidebar / bottom-right corner
  const bottomThresholdY = options?.bottomThresholdY ?? pageH - 252;
  let bestSheetNumber: string | null = null;
  let bestSheetScore = -Infinity;
  let bestSheetLine: GroupedTextLine | null = null;

  for (const line of sheetLines) {
    if (line.maxY < bottomThresholdY && line.centerY < bottomThresholdY) continue;

    const resolved = resolveSheetNumberCandidateFromLine(line.text, boilerplateStrings);
    if (!resolved) continue;
    const candidateCode = resolved.code;

    // Prefer largest font size; break ties by closer to bottom-right corner
    const cornerBonus =
      (line.centerY / Math.max(1, pageH)) * 1.5 + (line.centerX / Math.max(1, pageW)) * 0.5;
    let score = line.fontSizePt * 10 + cornerBonus - resolved.penalty;

    // Cross-page consensus anchor prevents stray left-of-titleblock callouts (e.g. "A1") from winning
    if (sheetConsensus) {
      const inConsensusBox =
        Math.abs(line.centerX - sheetConsensus.centerX) <= 48 &&
        Math.abs(line.centerY - sheetConsensus.centerY) <= 48;
      if (inConsensusBox) {
        score += 120;
      }
      if (line.centerX < sheetConsensus.centerX - 54) {
        score -= 90;
      }
      if (!inConsensusBox && ISO_PAPER_OR_DETAIL_TAG_RE.test(candidateCode)) {
        score -= 60;
      }
    }

    if (score > bestSheetScore) {
      bestSheetScore = score;
      bestSheetNumber = candidateCode;
      bestSheetLine = line;
    }
  }

  // 2. Description ("Page Name"):
  const validDescCandidates = lines.filter(
    (line) =>
      line !== bestSheetLine &&
      !isNoiseOrBoilerplate(line.text, bestSheetNumber, boilerplateStrings)
  );

  let description: string | null = null;
  let titleLines: GroupedTextLine[] = [];

  // Priority A: Explicit label (SHEET TITLE / DRAWING TITLE / SHEET NAME / TITLE)
  for (const line of lines) {
    const inlineMatch = line.text.match(EXPLICIT_TITLE_INLINE_RE);
    if (inlineMatch) {
      const val = cleanDescription(inlineMatch[1]);
      if (val && !isNoiseOrBoilerplate(val, bestSheetNumber, boilerplateStrings)) {
        description = val;
        titleLines = [line];
        break;
      }
    }

    if (EXPLICIT_TITLE_LABEL_ONLY_RE.test(line.text.trim())) {
      const maxReach = Math.max(54, line.fontSizePt * 6);
      let bestAdj: GroupedTextLine | null = null;
      let bestDist = Infinity;

      for (const cand of validDescCandidates) {
        if (cand.orientation !== line.orientation) continue;
        if (line.orientation === 'h') {
          const dy = cand.centerY - line.centerY;
          if (dy <= 0 || dy > maxReach) continue;
          const xOverlap =
            Math.min(line.maxX, cand.maxX) - Math.max(line.minX, cand.minX);
          if (xOverlap < -24) continue;
          if (dy < bestDist) {
            bestDist = dy;
            bestAdj = cand;
          }
        } else {
          const dx =
            line.readingDir < 0 ? cand.x - line.x : line.x - cand.x;
          if (dx <= 0 || dx > maxReach) continue;
          const yOverlap =
            Math.min(line.maxY, cand.maxY) - Math.max(line.minY, cand.minY);
          if (yOverlap < -24) continue;
          if (dx < bestDist) {
            bestDist = dx;
            bestAdj = cand;
          }
        }
      }

      if (bestAdj) {
        const joined = joinStackedTitleLines(bestAdj, validDescCandidates);
        description = cleanDescription(joined.text);
        if (description) {
          titleLines = joined.lines;
          break;
        }
      }
    }
  }

  // Priority B: Largest-font remaining alphabetic non-boilerplate line (+ stacked multi-line join)
  if (!description && validDescCandidates.length > 0) {
    let bestDescLine: GroupedTextLine | null = null;
    let bestDescScore = -Infinity;

    for (const cand of validDescCandidates) {
      // Slight preference for lower portion of sidebar when font sizes tie
      const lowerBonus = cand.centerY >= pageH * 0.35 ? 0.4 : 0;
      const lengthBonus = Math.min(1.2, cand.text.length * 0.04);
      let score = cand.fontSizePt * 10 + lowerBonus + lengthBonus;

      // Cross-page title-box consensus anchor keeps real titles ahead of consultant logos/glyphs
      const inTitleConsensus = titleConsensus
        ? Math.abs(cand.centerX - titleConsensus.centerX) <= 60 &&
          Math.abs(cand.centerY - titleConsensus.centerY) <= 60
        : false;
      if (inTitleConsensus) {
        score += 90;
      }

      // Strongly penalize short/cryptic logo fragments (e.g. "N AI", "NAI", "SE")
      const nonSpaceLen = cand.text.replace(/\s+/g, '').length;
      const alphaCount = cand.text.replace(/[^A-Za-z]/g, '').length;
      const hasSingleLetterFragment = /(?:^|\s)[A-Za-z](?:\s|$)/.test(cand.text.trim());
      if (nonSpaceLen <= 4 || (hasSingleLetterFragment && alphaCount < 5)) {
        score -= 110;
      }

      // Penalize discipline-level repeated strings when they appear outside the learned title box
      if (
        !inTitleConsensus &&
        disciplineRepeatedStrings &&
        disciplineRepeatedStrings.has(normalizeUpper(cand.text))
      ) {
        score -= 75;
      }

      if (score > bestDescScore) {
        bestDescScore = score;
        bestDescLine = cand;
      }
    }

    if (bestDescLine) {
      const joined = joinStackedTitleLines(bestDescLine, validDescCandidates);
      description = cleanDescription(joined.text);
      if (description) {
        titleLines = joined.lines;
      }
    }
  }

  const sheetNumberBox = bestSheetLine
    ? buildRegionBoxFromLines([bestSheetLine], pageW, pageH)
    : undefined;
  const titleBox =
    titleLines.length > 0 ? buildRegionBoxFromLines(titleLines, pageW, pageH) : undefined;

  if (!bestSheetNumber && !description) {
    return {
      meta: { pageNumber, sheetNumber: null, description: null, source: 'none' },
      sheetNumberBox,
      titleBox,
    };
  }

  return {
    meta: {
      pageNumber,
      sheetNumber: bestSheetNumber,
      description,
      source: 'titleblock',
    },
    sheetNumberBox,
    titleBox,
  };
}

function extractSheetMetaFromRawItemsCore(params: {
  pageNumber: number;
  allItems: RawTransformedTextItem[];
  pageW: number;
  pageH: number;
  sidebarLeftPt: number;
  leftSlackPt: number;
  boilerplateStrings: Set<string>;
  disciplineRepeatedStrings?: Set<string>;
  sheetConsensus?: SheetConsensusAnchor;
  titleConsensus?: TitleConsensusAnchor;
}): {
  meta: BlueprintSheetMeta;
  sheetNumberBox?: TitleBlockRegionBox;
  titleBox?: TitleBlockRegionBox;
} {
  const {
    pageNumber,
    allItems,
    pageW,
    pageH,
    sidebarLeftPt,
    leftSlackPt,
    boilerplateStrings,
    disciplineRepeatedStrings,
    sheetConsensus,
    titleConsensus,
  } = params;

  if (allItems.length === 0) {
    return {
      meta: { pageNumber, sheetNumber: null, description: null, source: 'none' },
    };
  }

  let sidebarItems: RawTransformedTextItem[] = [];
  const bottomRightItems: RawTransformedTextItem[] = [];
  const sheetPoolItems: RawTransformedTextItem[] = [];

  for (let i = 0; i < allItems.length; i++) {
    const it = allItems[i];
    const itemWidth = Math.max(0, it.widthPt || 0);
    const itemRight = it.x + itemWidth;
    const itemCenterX = it.x + itemWidth * 0.5;

    const inSidebar =
      it.x >= sidebarLeftPt - leftSlackPt || itemCenterX >= sidebarLeftPt - 4;
    const inBottomRight = it.y >= pageH - 252 && itemRight >= pageW - 360;

    if (inSidebar) {
      sidebarItems.push(it);
    }
    if (inBottomRight) {
      bottomRightItems.push(it);
    }
    if (inSidebar || inBottomRight) {
      sheetPoolItems.push(it);
    }
  }

  if (sidebarItems.length === 0) {
    // Fallback for bottom-edge title blocks
    sidebarItems = bottomRightItems;
  }

  const groupedLines = groupSidebarTextLines(sidebarItems);
  const sheetCandidateLines =
    sheetPoolItems.length === sidebarItems.length
      ? groupedLines
      : groupSidebarTextLines(sheetPoolItems);

  let extracted = extractSheetMetaFromLines(
    pageNumber,
    groupedLines,
    pageW,
    pageH,
    boilerplateStrings,
    sheetConsensus,
    titleConsensus,
    disciplineRepeatedStrings,
    { sheetCandidateLines }
  );

  // Per-page widening retry (Plan B): if primary pass missed sheetNumber, run ONE lightweight retry
  // with widened bottom-right bounds and consensus penalties disabled before falling back to OCR.
  if (!extracted.meta.sheetNumber && allItems.length > 0) {
    const widenedLeftX = Math.min(pageW * 0.65, pageW - 360);
    const widenedItems = allItems.filter((it) => {
      const itemRight = it.x + Math.max(0, it.widthPt || 0);
      return it.y >= pageH - 320 && itemRight >= widenedLeftX;
    });
    if (widenedItems.length > 0) {
      const widenedLines = groupSidebarTextLines(widenedItems);
      const retryExtracted = extractSheetMetaFromLines(
        pageNumber,
        groupedLines.length > 0 ? groupedLines : widenedLines,
        pageW,
        pageH,
        boilerplateStrings,
        undefined,
        titleConsensus,
        disciplineRepeatedStrings,
        {
          sheetCandidateLines: widenedLines,
          bottomThresholdY: pageH - 320,
        }
      );
      if (retryExtracted.meta.sheetNumber) {
        const mergedDescription =
          extracted.meta.description ?? retryExtracted.meta.description;
        extracted = {
          meta: {
            pageNumber,
            sheetNumber: retryExtracted.meta.sheetNumber,
            description: mergedDescription,
            source: 'titleblock',
          },
          sheetNumberBox: retryExtracted.sheetNumberBox,
          titleBox: extracted.titleBox ?? retryExtracted.titleBox,
        };
      }
    }
  }

  return extracted;
}

function extractInsetEmbeddedSheetMeta(params: {
  pageNumber: number;
  fullPageData: PageUniversalData;
  cLeft: number;
  cTop: number;
  cW: number;
  cH: number;
  fullPageW: number;
  fullPageH: number;
  entry: DocSheetIndexEntry;
}): {
  meta: BlueprintSheetMeta;
  sheetNumberBox?: TitleBlockRegionBox;
  titleBox?: TitleBlockRegionBox;
} | null {
  const {
    pageNumber,
    fullPageData,
    cLeft,
    cTop,
    cW,
    cH,
    fullPageW,
    fullPageH,
    entry,
  } = params;

  const rawItems = fullPageData.textItems;
  if (!Array.isArray(rawItems) || rawItems.length === 0) return null;

  const INSET_TOL_PT = 8;
  const minAllowedX = cLeft - INSET_TOL_PT;
  const maxAllowedX = cLeft + cW + INSET_TOL_PT;
  const minAllowedY = cTop - INSET_TOL_PT;
  const maxAllowedY = cTop + cH + INSET_TOL_PT;

  const localItems: RawTransformedTextItem[] = [];
  for (let i = 0; i < rawItems.length; i++) {
    const it = rawItems[i];
    if (!it.str || !it.str.trim()) continue;
    if (!Number.isFinite(it.x) || !Number.isFinite(it.y)) continue;
    if (!Number.isFinite(it.fontSizePt) || it.fontSizePt < 1 || it.fontSizePt > 400) continue;

    const itemWidth = Math.max(0, it.width || 0);
    const itemHeight = Math.max(0, it.height || it.fontSizePt || 0);
    let itemMinX: number;
    let itemMaxX: number;
    let itemMinY: number;
    let itemMaxY: number;

    if (Math.abs(it.angleDeg) <= 15) {
      itemMinX = it.x;
      itemMaxX = it.x + itemWidth;
      itemMinY = it.y - itemHeight;
      itemMaxY = it.y;
    } else if (it.angleDeg < 0) {
      itemMinX = it.x - itemHeight;
      itemMaxX = it.x;
      itemMinY = it.y - itemWidth;
      itemMaxY = it.y;
    } else {
      itemMinX = it.x;
      itemMaxX = it.x + itemHeight;
      itemMinY = it.y;
      itemMaxY = it.y + itemWidth;
    }

    if (
      itemMaxX < minAllowedX ||
      itemMinX > maxAllowedX ||
      itemMaxY < minAllowedY ||
      itemMinY > maxAllowedY
    ) {
      continue;
    }

    // Shift into the inset box's local [0..cW, 0..cH] coordinate space
    localItems.push({
      str: it.str,
      x: it.x - cLeft,
      y: it.y - cTop,
      widthPt: itemWidth,
      fontSizePt: it.fontSizePt,
      angleDeg: it.angleDeg,
    });
  }

  if (localItems.length === 0) return null;

  // Use inset-local sidebar boundary and disable outer-page consensus so full-page
  // coordinates never clip or penalize the centered/inset sheet.
  const insetSidebarLeftPt = cW - Math.min(252, cW * 0.14);
  const extracted = extractSheetMetaFromRawItemsCore({
    pageNumber,
    allItems: localItems,
    pageW: cW,
    pageH: cH,
    sidebarLeftPt: insetSidebarLeftPt,
    leftSlackPt: 20,
    boilerplateStrings: entry.boilerplateStrings,
    disciplineRepeatedStrings: entry.disciplineRepeatedStrings,
    sheetConsensus: undefined,
    titleConsensus: undefined,
  });

  if (!extracted.meta.sheetNumber) {
    return null;
  }

  const translateToFullPage = (
    box: TitleBlockRegionBox | undefined
  ): TitleBlockRegionBox | undefined => {
    if (!box) return undefined;
    const xPt = Math.max(0, Math.min(fullPageW - 4, box.xPt + cLeft));
    const yPt = Math.max(0, Math.min(fullPageH - 4, box.yPt + cTop));
    const maxW = Math.max(4, fullPageW - xPt);
    const maxH = Math.max(4, fullPageH - yPt);
    return {
      ...box,
      xPt,
      yPt,
      wPt: Math.max(4, Math.min(maxW, box.wPt)),
      hPt: Math.max(4, Math.min(maxH, box.hPt)),
    };
  };

  return {
    meta: extracted.meta,
    sheetNumberBox: translateToFullPage(extracted.sheetNumberBox),
    titleBox: translateToFullPage(extracted.titleBox),
  };
}

function extractSinglePageMetaFromHubData(
  tabId: string,
  revision: number,
  pageData: PageUniversalData,
  entry: DocSheetIndexEntry
): BlueprintSheetMeta {
  const { pageNumber, width: pageW, height: pageH } = pageData;
  const allItems = convertHubItemsToRawTextItems(pageData);
  if (allItems.length === 0) {
    return { pageNumber, sheetNumber: null, description: null, source: 'none' };
  }

  const { leftPt: sidebarLeftPt, fromVectorDivider } = resolveCachedSidebarLeftBoundaryInfo(
    tabId,
    revision,
    pageNumber,
    pageW,
    pageH,
    entry
  );
  // Use 4pt slack for verified vector dividers, 20pt slack for boilerplate/percentage fallback boundaries
  const leftSlackPt = fromVectorDivider ? 4 : 20;

  const sizeKey = makeSizeKey(pageW, pageH);
  const sheetConsensus = entry.sheetConsensusBySize.get(sizeKey);
  const titleConsensus = entry.titleConsensusBySize.get(sizeKey);
  const extracted = extractSheetMetaFromRawItemsCore({
    pageNumber,
    allItems,
    pageW,
    pageH,
    sidebarLeftPt,
    leftSlackPt,
    boilerplateStrings: entry.boilerplateStrings,
    disciplineRepeatedStrings: entry.disciplineRepeatedStrings,
    sheetConsensus,
    titleConsensus,
  });

  // Record learned title-block bounding boxes strictly in memory for consensus & neighbor-guided OCR
  if (extracted.sheetNumberBox || extracted.titleBox) {
    const prevRegion = entry.titleBlockRegionsByPage.get(pageNumber);
    entry.titleBlockRegionsByPage.set(pageNumber, {
      pageWidthPt: pageW,
      pageHeightPt: pageH,
      sheetNumberBox: extracted.sheetNumberBox ?? prevRegion?.sheetNumberBox,
      titleBox: extracted.titleBox ?? prevRegion?.titleBox,
      titleText: extracted.titleBox
        ? extracted.meta.description ?? undefined
        : prevRegion?.titleText,
    });
  }

  return extracted.meta;
}

/**
 * Detects junk/auto-generated PDF outline descriptions (e.g. "N AI", "NAI", or
 * cryptic <= 6-char strings repeating across >= 3 outline entries) so clean
 * title-block descriptions can override them without losing the outline sheet number.
 */
function isSuspiciousOutlineDescription(
  desc: string | null | undefined,
  outlineDescCounts: Map<string, number>
): boolean {
  if (!desc) return false;
  const trimmed = desc.trim();
  if (!trimmed) return false;
  const nonSpaceLen = trimmed.replace(/\s+/g, '').length;
  if (nonSpaceLen <= 4) return true;
  if (nonSpaceLen <= 6) {
    const repeatCount = outlineDescCounts.get(normalizeUpper(trimmed)) ?? 0;
    if (repeatCount >= 3) return true;
  }
  return false;
}

/**
 * Pure in-memory Blueprint sheet metadata extractor fed directly by the Universal
 * Page Data Hub (zero PDF.js calls). Builds/refines cross-page boilerplate once 6+
 * pages are available, builds per-size sheet-number & title-box consensus once >= 4
 * samples exist, and notifies subscribers whenever any sheet number, description, or
 * detected sidebar boundary changes.
 */
export function extractBlueprintSheetMetaFromHub(
  tabId: string,
  revision: number,
  pageNumbers?: number[],
  options?: { forceRefine?: boolean }
): boolean {
  const hubMap = getAllPageUniversalData(tabId, revision);
  if (!hubMap || hubMap.size === 0) return false;

  const entry = getOrCreateEntry(tabId, revision);
  const forceRefine = Boolean(options?.forceRefine);
  const prevBoilerplateOffset = entry.boilerplateRightOffsetPt;
  const boilerplateUpdated = buildBoilerplateFromHub(entry, hubMap, forceRefine);
  const boilerplateBoundaryChanged = entry.boilerplateRightOffsetPt !== prevBoilerplateOffset;

  // Count normalized outline descriptions and flag all pages with suspicious outline descriptions up front
  const outlineDescCounts = new Map<string, number>();
  for (const meta of entry.metaByPage.values()) {
    if (meta.source === 'outline' && meta.description) {
      const norm = normalizeUpper(meta.description);
      outlineDescCounts.set(norm, (outlineDescCounts.get(norm) || 0) + 1);
    }
  }
  for (const [pageNum, meta] of entry.metaByPage.entries()) {
    if (
      meta.source === 'outline' &&
      isSuspiciousOutlineDescription(meta.description, outlineDescCounts)
    ) {
      entry.outlineSuspiciousDescPages.add(pageNum);
    }
  }

  const preSheetConsensusChanged = computeSheetConsensusBySize(entry);
  const preTitleConsensusChanged = computeTitleConsensusBySize(entry);
  const preConsensusChanged = new Set<string>([
    ...preSheetConsensusChanged,
    ...preTitleConsensusChanged,
  ]);

  const runExtractionPass = (pagesToProcess: number[]): boolean => {
    let passChanged = false;
    for (let i = 0; i < pagesToProcess.length; i++) {
      const p = pagesToProcess[i];
      const pageData = getPageUniversalData(tabId, revision, p);
      if (!pageData) continue;

      const existing = entry.metaByPage.get(p);
      const outlineDescSuspicious = Boolean(
        existing &&
          existing.source === 'outline' &&
          (entry.outlineSuspiciousDescPages.has(p) ||
            isSuspiciousOutlineDescription(existing.description, outlineDescCounts))
      );
      if (outlineDescSuspicious) {
        entry.outlineSuspiciousDescPages.add(p);
      }

      // Preserve complete non-suspicious outline-sourced metadata, but still learn in-memory title-block boxes for neighbors
      if (
        existing &&
        existing.source === 'outline' &&
        existing.sheetNumber &&
        existing.description &&
        !outlineDescSuspicious
      ) {
        if (!entry.titleBlockRegionsByPage.has(p)) {
          extractSinglePageMetaFromHubData(tabId, revision, pageData, entry);
        }
        continue;
      }
      // Preserve IndexedDB-hydrated metadata until cross-page boilerplate is ready or final refinement runs
      if (
        existing &&
        entry.hydratedPages.has(p) &&
        entry.boilerplateSampleCount === 0 &&
        !forceRefine
      ) {
        if (!entry.titleBlockRegionsByPage.has(p)) {
          extractSinglePageMetaFromHubData(tabId, revision, pageData, entry);
        }
        continue;
      }

      const extracted = extractSinglePageMetaFromHubData(tabId, revision, pageData, entry);
      const labelFallback = entry.pageLabelFallbacks.get(p);
      const preservedBackup =
        existing && (entry.hydratedPages.has(p) || entry.fallbackResolvedPages.has(p))
          ? existing
          : undefined;
      // Never downgrade a previously extracted non-null sheetNumber to null during mid-stream
      // boilerplate or consensus re-extraction (only replace with another valid non-null code).
      const preservedSheetNumber =
        existing?.sheetNumber && existing.sheetNumber.trim() ? existing.sheetNumber : null;

      let finalMeta: BlueprintSheetMeta;
      if (existing && existing.source === 'outline') {
        const extractedAlphaCount = extracted.description
          ? extracted.description.replace(/[^A-Za-z]/g, '').length
          : 0;
        const extractedDescIsClean =
          Boolean(extracted.description) &&
          extractedAlphaCount >= 5 &&
          !isSuspiciousOutlineDescription(extracted.description, outlineDescCounts);

        finalMeta = {
          pageNumber: p,
          sheetNumber:
            existing.sheetNumber ??
            extracted.sheetNumber ??
            preservedBackup?.sheetNumber ??
            labelFallback?.sheetNumber ??
            null,
          description:
            outlineDescSuspicious && extractedDescIsClean
              ? extracted.description
              : existing.description ??
                extracted.description ??
                preservedBackup?.description ??
                labelFallback?.description ??
                null,
          source: 'outline',
        };
      } else {
        const sheetNumber =
          extracted.sheetNumber ??
          preservedSheetNumber ??
          preservedBackup?.sheetNumber ??
          labelFallback?.sheetNumber ??
          null;
        const description =
          extracted.description ??
          preservedBackup?.description ??
          labelFallback?.description ??
          null;
        finalMeta = {
          pageNumber: p,
          sheetNumber,
          description,
          source: sheetNumber || description ? 'titleblock' : 'none',
        };
      }

      if (
        !existing ||
        existing.sheetNumber !== finalMeta.sheetNumber ||
        existing.description !== finalMeta.description ||
        existing.source !== finalMeta.source
      ) {
        entry.metaByPage.set(p, finalMeta);
        passChanged = true;
      }
    }
    return passChanged;
  };

  // Determine initial pages to extract (expanding to all pages of any size whose consensus changed)
  let targetPages: number[];
  if (boilerplateUpdated || forceRefine || !pageNumbers || pageNumbers.length === 0) {
    targetPages = Array.from(hubMap.keys()).sort((a, b) => a - b);
  } else if (preConsensusChanged.size > 0) {
    const pageSet = new Set<number>(pageNumbers);
    for (const [p, pd] of hubMap.entries()) {
      if (preConsensusChanged.has(makeSizeKey(pd.width, pd.height))) {
        pageSet.add(p);
      }
    }
    targetPages = Array.from(pageSet).sort((a, b) => a - b);
  } else {
    targetPages = pageNumbers;
  }

  let changed = runExtractionPass(targetPages);

  // Recompute sheet & title consensus after pass; if either newly formed or shifted > 12pt, re-evaluate all pages of those sizes
  const postSheetConsensusChanged = computeSheetConsensusBySize(entry);
  const postTitleConsensusChanged = computeTitleConsensusBySize(entry);
  const postConsensusChanged = new Set<string>([
    ...postSheetConsensusChanged,
    ...postTitleConsensusChanged,
  ]);
  if (postConsensusChanged.size > 0) {
    const reEvalPages: number[] = [];
    for (const [p, pd] of hubMap.entries()) {
      if (postConsensusChanged.has(makeSizeKey(pd.width, pd.height))) {
        reEvalPages.push(p);
      }
    }
    reEvalPages.sort((a, b) => a - b);
    if (reEvalPages.length > 0 && runExtractionPass(reEvalPages)) {
      changed = true;
    }
  }

  if (changed || boilerplateBoundaryChanged) {
    notifyBlueprintSubscribers(tabId, revision);
  }

  return changed || boilerplateBoundaryChanged;
}

const DESKTOP_TITLEBLOCK_BATCH_SIZE = 10;

function applyDesktopOutlineAndLabelsToEntry(
  entry: DocSheetIndexEntry,
  outlines: Array<{ title: string; pageNumber: number }>,
  pageLabels: Array<string | null>,
  numPages: number
): boolean {
  let updatedAny = false;

  if (!entry.outlineLoaded) {
    entry.outlineLoaded = true;
    for (let i = 0; i < outlines.length; i++) {
      const item = outlines[i];
      if (!item || typeof item.title !== 'string') continue;
      const parsed = parseOutlineTitle(item.title);
      if (!parsed) continue;
      const pageNumber = Number(item.pageNumber);
      if (!Number.isFinite(pageNumber) || pageNumber < 1 || pageNumber > numPages) continue;

      const existing = entry.metaByPage.get(pageNumber);
      const existingScore =
        (existing?.sheetNumber ? 2 : 0) + (existing?.description ? 1 : 0);
      const candidateScore =
        (parsed.sheetNumber ? 2 : 0) + (parsed.description ? 1 : 0);

      if (!existing || candidateScore > existingScore) {
        entry.metaByPage.set(pageNumber, {
          pageNumber,
          sheetNumber: parsed.sheetNumber,
          description: parsed.description,
          source: 'outline',
        });
        updatedAny = true;
      }
    }
  }

  if (!entry.pageLabelsLoaded) {
    entry.pageLabelsLoaded = true;
    const limit = Math.min(pageLabels.length, numPages);
    for (let i = 0; i < limit; i++) {
      const pageNumber = i + 1;
      const rawLabel = pageLabels[i];
      const raw = typeof rawLabel === 'string' ? rawLabel.trim().replace(/\s+/g, ' ') : '';
      if (!raw) continue;
      if (raw === String(pageNumber)) continue;
      if (/^\d+$/.test(raw) && Number(raw) === pageNumber) continue;

      const parsed = parseOutlineTitle(raw);
      if (!parsed || (!parsed.sheetNumber && !parsed.description)) continue;

      entry.pageLabelFallbacks.set(pageNumber, parsed);

      const existing = entry.metaByPage.get(pageNumber);
      const nextSheet = existing?.sheetNumber ?? parsed.sheetNumber;
      const nextDesc = existing?.description ?? parsed.description;
      if (
        !existing ||
        existing.sheetNumber !== nextSheet ||
        existing.description !== nextDesc
      ) {
        entry.metaByPage.set(pageNumber, {
          pageNumber,
          sheetNumber: nextSheet,
          description: nextDesc,
          source:
            existing?.source === 'outline'
              ? 'outline'
              : nextSheet || nextDesc
              ? 'titleblock'
              : 'none',
        });
        updatedAny = true;
      }
    }
  }

  return updatedAny;
}

async function runDesktopOutlineAndTitleBlockPass(
  tabId: string,
  revision: number,
  numPages: number,
  entry: DocSheetIndexEntry,
  signal?: AbortSignal
): Promise<boolean> {
  if (entry.desktopPassPromise) {
    return entry.desktopPassPromise;
  }

  const run = async (): Promise<boolean> => {
    const desktop = getDesktopBridge();
    if (!desktop?.getDocOutlineAndLabels) {
      return false;
    }

    const initialPdfiumRev = pageRenderCache.getPdfiumDocRevision(tabId, revision);
    await pageRenderCache.waitForPdfiumDocRegistered(tabId, initialPdfiumRev);
    if (signal?.aborted) return false;
    const pdfiumRev = pageRenderCache.getPdfiumDocRevision(tabId, revision);

    let updated = false;

    if (!entry.outlineLoaded || !entry.pageLabelsLoaded) {
      const res = await desktop.getDocOutlineAndLabels({ docKey: tabId, revision: pdfiumRev });
      if (signal?.aborted) return false;
      const outlines = Array.isArray(res?.outlines) ? res.outlines : [];
      const pageLabels = Array.isArray(res?.pageLabels) ? res.pageLabels : [];
      if (applyDesktopOutlineAndLabelsToEntry(entry, outlines, pageLabels, numPages)) {
        updated = true;
        notifyBlueprintSubscribers(tabId, revision);
      }
    }

    // Check whether outlines already cover all pages with both sheetNumber and description
    let allTitledByOutline = true;
    for (let p = 1; p <= numPages; p++) {
      const m = entry.metaByPage.get(p);
      if (
        !m ||
        m.source !== 'outline' ||
        !m.sheetNumber ||
        !m.description ||
        entry.outlineSuspiciousDescPages.has(p)
      ) {
        allTitledByOutline = false;
        break;
      }
    }

    if (
      !allTitledByOutline &&
      !entry.desktopTitleBlockBatchDone &&
      desktop.extractTitleBlockTextBatch
    ) {
      const missingPages: number[] = [];
      for (let p = 1; p <= numPages; p++) {
        const m = entry.metaByPage.get(p);
        const completeOutline =
          m &&
          m.source === 'outline' &&
          m.sheetNumber &&
          m.description &&
          !entry.outlineSuspiciousDescPages.has(p);
        if (!completeOutline && !getPageUniversalData(tabId, revision, p)) {
          missingPages.push(p);
        }
      }

      for (let start = 0; start < missingPages.length; start += DESKTOP_TITLEBLOCK_BATCH_SIZE) {
        if (signal?.aborted) break;
        const batchPages = missingPages.slice(start, start + DESKTOP_TITLEBLOCK_BATCH_SIZE);
        const pageIndices = batchPages.map((p) => Math.max(0, p - 1));
        const activeBatchRev = pageRenderCache.getPdfiumDocRevision(tabId, revision);

        const batchResults = await desktop.extractTitleBlockTextBatch({
          docKey: tabId,
          revision: activeBatchRev,
          pageIndices,
        });
        if (signal?.aborted) break;

        const hydratedPageNums: number[] = [];
        if (Array.isArray(batchResults)) {
          for (let i = 0; i < batchResults.length; i++) {
            const raw = batchResults[i];
            if (!raw) continue;
            const resolvedPageNum =
              typeof raw.pageNumber === 'number' && raw.pageNumber >= 1
                ? raw.pageNumber
                : batchPages[i] ?? 0;
            if (resolvedPageNum < 1 || resolvedPageNum > numPages) continue;

            const existingHub = getPageUniversalData(tabId, revision, resolvedPageNum);
            if (!existingHub || existingHub.isTitleBlockOnly) {
              const hydrated = hydratePageUniversalDataFromDesktop(tabId, revision, {
                ...raw,
                pageNumber: resolvedPageNum,
              });
              hydrated.isTitleBlockOnly = true;
            }
            hydratedPageNums.push(resolvedPageNum);
          }
        }

        if (hydratedPageNums.length > 0) {
          const batchChanged = extractBlueprintSheetMetaFromHub(
            tabId,
            revision,
            hydratedPageNums,
            { forceRefine: false }
          );
          if (!batchChanged) {
            notifyBlueprintSubscribers(tabId, revision);
          }
          updated = true;
        }
      }

      if (!signal?.aborted) {
        entry.desktopTitleBlockBatchDone = true;
        const refined = extractBlueprintSheetMetaFromHub(tabId, revision, undefined, {
          forceRefine: true,
        });
        if (refined) {
          updated = true;
        }
      }
    }

    return updated;
  };

  const p = run().finally(() => {
    if (entry.desktopPassPromise === p) {
      entry.desktopPassPromise = null;
    }
  });
  entry.desktopPassPromise = p;
  return p;
}

/**
 * Step 1: Loads PDF bookmarks/outlines immediately (~10ms).
 * Step 2: Samples at most 1-2 pages per unique page size via getSharedOperatorList()
 * to cache the vertical title-block sidebar boundary (skipping completely if outlines
 * already titled every page or if a size bucket was already sampled).
 */
export async function loadBlueprintOutlineAndSampleSidebar(
  options: LoadBlueprintOutlineAndSidebarOptions
): Promise<boolean> {
  const { pdfDoc, tabId, revision, numPages, signal, isPageProtected } = options;
  if (numPages <= 0 || signal?.aborted) return false;

  const entry = getOrCreateEntry(tabId, revision);
  const desktop = getDesktopBridge();

  // Native PDFium desktop path: non-blocking outlines, page labels, and 10-page title-block batch streaming (zero PDF.js calls)
  if (desktop?.getDocOutlineAndLabels) {
    try {
      return await runDesktopOutlineAndTitleBlockPass(tabId, revision, numPages, entry, signal);
    } catch {
      // Never wake PDF.js in the background on desktop when PDFium is active
      if (signal?.aborted || pageRenderCache.isPdfiumAvailable()) return false;
    }
  }

  if (pageRenderCache.isPdfiumAvailable() && (!pdfDoc || isPdfDocDestroyed(pdfDoc))) {
    return false;
  }

  const activePdfDoc =
    (pdfDoc && !isPdfDocDestroyed(pdfDoc) ? pdfDoc : null) ??
    (options.ensurePdfJsDoc
      ? await options.ensurePdfJsDoc()
      : await ensurePdfJsDoc(tabId, 'blueprint-outline-fallback'));
  if (!activePdfDoc || isPdfDocDestroyed(activePdfDoc) || signal?.aborted) {
    return false;
  }

  let updated = false;

  // Step 1: Fast PDF bookmarks / outlines + Tier 1 PDF Page Labels (~10ms)
  const [outlineUpdated, labelsUpdated] = await Promise.all([
    loadDocumentOutlines(activePdfDoc, entry, numPages, signal),
    loadDocumentPageLabels(activePdfDoc, entry, numPages, signal),
  ]);
  if (signal?.aborted) return false;
  if (outlineUpdated || labelsUpdated) {
    updated = true;
    notifyBlueprintSubscribers(tabId, revision);
  }

  // Skip operator-list sidebar sampling if outlines already titled every page
  let allTitledByOutline = true;
  for (let p = 1; p <= numPages; p++) {
    const m = entry.metaByPage.get(p);
    if (!m || m.source !== 'outline' || (!m.sheetNumber && !m.description)) {
      allTitledByOutline = false;
      break;
    }
  }
  if (allTitledByOutline || entry.sidebarSampled) {
    return updated;
  }
  entry.sidebarSampled = true;

  // Sample at most 1-2 representative pages (never scanning every page's operator list)
  const candidateSamples: number[] = [1];
  if (numPages >= 3) {
    candidateSamples.push(Math.min(numPages, Math.max(2, Math.ceil(numPages / 2))));
  } else if (numPages === 2) {
    candidateSamples.push(2);
  }

  let sidebarFound = false;
  for (let i = 0; i < candidateSamples.length; i++) {
    if (signal?.aborted) break;
    const samplePageNum = candidateSamples[i];
    let page: PDFPageProxy | null = null;
    try {
      if (isPdfDocDestroyed(activePdfDoc)) break;
      page = await activePdfDoc.getPage(samplePageNum);
      if (signal?.aborted) break;
      const baseVp = page.getViewport({ scale: 1 });
      const sizeKey = makeSizeKey(baseVp.width, baseVp.height);
      if (entry.sampledSizeKeys.has(sizeKey)) {
        continue;
      }
      entry.sampledSizeKeys.add(sizeKey);

      const cachedSnap = getCachedSnapTargets(tabId, revision, samplePageNum);
      let dividers: number[] = [];
      if (cachedSnap) {
        const vSegs = cachedSnap.vectorLines
          .filter((vl) => vl.orientation === 'v')
          .map((vl) => ({ posPt: vl.posPt, startPt: vl.startPt, endPt: vl.endPt }));
        dividers = findTallVerticalDividersFromSegments(vSegs, baseVp.width, baseVp.height);
      }
      if (dividers.length === 0) {
        dividers = await detectVerticalDividersFromSharedOperatorList(
          tabId,
          revision,
          samplePageNum,
          page,
          baseVp,
          baseVp.width,
          baseVp.height
        );
      }
      if (signal?.aborted) break;

      if (dividers.length > 0) {
        entry.sidebarDividerCandidatesBySize.set(sizeKey, dividers);
        sidebarFound = true;
      }
    } catch {
      // Non-fatal; boilerplate and 3.5" fallbacks remain active
    } finally {
      if (page && (!isPageProtected || !isPageProtected(samplePageNum))) {
        try {
          page.cleanup();
        } catch {
          // ignore
        }
      }
    }
  }

  if (sidebarFound && !signal?.aborted) {
    // Re-run in-memory extraction over any hub pages that already arrived and notify Pages widget crops
    const metaChanged = extractBlueprintSheetMetaFromHub(tabId, revision, undefined, {
      forceRefine: false,
    });
    if (!metaChanged) {
      notifyBlueprintSubscribers(tabId, revision);
    }
    updated = true;
  }

  return updated;
}

// =========================================================================
// Tier 2 (Page Annotations) & Tier 3 (Neighbor-Guided Cropped Title-Block OCR)
// =========================================================================

function computeBoxOverlapRatio(a: TitleBlockRegionBox, b: TitleBlockRegionBox): number {
  const x0 = Math.max(a.xPt, b.xPt);
  const y0 = Math.max(a.yPt, b.yPt);
  const x1 = Math.min(a.xPt + a.wPt, b.xPt + b.wPt);
  const y1 = Math.min(a.yPt + a.hPt, b.yPt + b.hPt);
  if (x1 <= x0 || y1 <= y0) return 0;
  const inter = (x1 - x0) * (y1 - y0);
  const areaA = Math.max(1, a.wPt * a.hPt);
  const areaB = Math.max(1, b.wPt * b.hPt);
  return inter / Math.min(areaA, areaB);
}

function findNeighborCandidateBoxes(
  entry: DocSheetIndexEntry,
  pageNumber: number,
  pageW: number,
  pageH: number,
  field: 'sheetNumberBox' | 'titleBox'
): TitleBlockRegionBox[] {
  const DIM_TOL_PT = 15;
  let prevBox: TitleBlockRegionBox | null = null;
  let prevDist = Infinity;
  let nextBox: TitleBlockRegionBox | null = null;
  let nextDist = Infinity;

  for (const [p, reg] of entry.titleBlockRegionsByPage.entries()) {
    if (p === pageNumber) continue;
    const candidate = reg[field];
    if (!candidate) continue;
    if (
      Math.abs(reg.pageWidthPt - pageW) > DIM_TOL_PT ||
      Math.abs(reg.pageHeightPt - pageH) > DIM_TOL_PT
    ) {
      continue;
    }
    if (p < pageNumber) {
      const dist = pageNumber - p;
      if (dist < prevDist) {
        prevDist = dist;
        prevBox = candidate;
      }
    } else {
      const dist = p - pageNumber;
      if (dist < nextDist) {
        nextDist = dist;
        nextBox = candidate;
      }
    }
  }

  const results: TitleBlockRegionBox[] = [];
  if (prevBox) results.push(prevBox);
  if (nextBox) {
    if (!prevBox) {
      results.push(nextBox);
    } else {
      const sameAngle = Math.abs(prevBox.angleDeg - nextBox.angleDeg) <= 20;
      const overlap = computeBoxOverlapRatio(prevBox, nextBox);
      if (!sameAngle || overlap <= 0.7) {
        results.push(nextBox);
      }
    }
  }
  return results;
}

function expandTitleBlockCropBox(
  box: TitleBlockRegionBox,
  pageW: number,
  pageH: number,
  sidebarLeftPt: number,
  kind: 'sheetNumber' | 'title'
): { xPt: number; yPt: number; wPt: number; hPt: number; angleDeg: number } {
  const padX = Math.max(18, box.wPt * (kind === 'title' ? 0.35 : 0.3));
  const padY = Math.max(14, box.hPt * (kind === 'title' ? 0.4 : 0.35));

  // Softly prevent left padding from spilling out of the title-block sidebar into drawing linework
  const minAllowedX = box.xPt >= sidebarLeftPt - 8 ? Math.max(0, sidebarLeftPt - 6) : 0;
  const x0 = Math.max(minAllowedX, Math.min(pageW - 8, box.xPt - padX));
  const y0 = Math.max(0, Math.min(pageH - 8, box.yPt - padY));
  const x1 = Math.max(x0 + 8, Math.min(pageW, box.xPt + box.wPt + padX));
  const y1 = Math.max(y0 + 8, Math.min(pageH, box.yPt + box.hPt + padY));

  return {
    xPt: x0,
    yPt: y0,
    wPt: x1 - x0,
    hPt: y1 - y0,
    angleDeg: box.angleDeg,
  };
}

async function extractSheetMetaFromPageAnnotations(
  page: PDFPageProxy,
  pageNumber: number,
  baseVp: ReturnType<PDFPageProxy['getViewport']>,
  pageW: number,
  pageH: number,
  sidebarLeftPt: number,
  boilerplateStrings: Set<string>,
  signal?: AbortSignal
): Promise<{ sheetNumber: string | null; description: string | null }> {
  let annots: unknown[] = [];
  try {
    annots = (await page.getAnnotations().catch(() => [])) as unknown[];
  } catch {
    return { sheetNumber: null, description: null };
  }
  if (!Array.isArray(annots) || annots.length === 0 || signal?.aborted) {
    return { sheetNumber: null, description: null };
  }

  const lines: GroupedTextLine[] = [];
  let directSheetNumber: string | null = null;
  let directDescription: string | null = null;

  for (let i = 0; i < annots.length; i++) {
    const raw = annots[i] as Record<string, unknown> | null;
    if (!raw || typeof raw !== 'object') continue;
    const subtype = typeof raw.subtype === 'string' ? raw.subtype : '';
    if (subtype !== 'FreeText' && subtype !== 'Widget') continue;

    const contentsObj = raw.contentsObj as { str?: unknown } | undefined;
    let textVal = '';
    if (typeof contentsObj?.str === 'string' && contentsObj.str.trim()) {
      textVal = contentsObj.str;
    } else if (typeof raw.contents === 'string' && raw.contents.trim()) {
      textVal = raw.contents;
    } else if (typeof raw.fieldValue === 'string' && raw.fieldValue.trim()) {
      textVal = raw.fieldValue;
    } else if (Array.isArray(raw.fieldValue)) {
      textVal = raw.fieldValue.filter((v): v is string => typeof v === 'string').join(' ');
    }
    textVal = textVal.trim();
    if (!textVal) continue;

    const rect = raw.rect;
    if (!Array.isArray(rect) || rect.length < 4) continue;
    const rx1 = Number(rect[0]);
    const ry1 = Number(rect[1]);
    const rx2 = Number(rect[2]);
    const ry2 = Number(rect[3]);
    if (!Number.isFinite(rx1 + ry1 + rx2 + ry2)) continue;

    const c1 = applyMatrix(baseVp.transform, rx1, ry1);
    const c2 = applyMatrix(baseVp.transform, rx2, ry1);
    const c3 = applyMatrix(baseVp.transform, rx2, ry2);
    const c4 = applyMatrix(baseVp.transform, rx1, ry2);

    const minX = Math.min(c1.x, c2.x, c3.x, c4.x);
    const maxX = Math.max(c1.x, c2.x, c3.x, c4.x);
    const minY = Math.min(c1.y, c2.y, c3.y, c4.y);
    const maxY = Math.max(c1.y, c2.y, c3.y, c4.y);
    const boxH = Math.max(4, maxY - minY);

    const inSidebar =
      maxX >= sidebarLeftPt - 12 || (maxY >= pageH - 190 && maxX >= pageW - 380);
    if (!inSidebar) continue;

    const splitLines = textVal
      .split(/\r?\n/)
      .map((s) => s.trim().replace(/\s+/g, ' '))
      .filter(Boolean);

    // Check explicit combined "A1.01 - FLOOR PLAN" annotation text first
    if (splitLines.length === 1) {
      const parsed = parseOutlineTitle(splitLines[0]);
      if (parsed?.sheetNumber && parsed.description) {
        if (!directSheetNumber) directSheetNumber = parsed.sheetNumber;
        if (!directDescription) directDescription = parsed.description;
      }
    }

    const lineStepH = boxH / Math.max(1, splitLines.length);
    const estFontSize = Math.max(8, Math.min(36, lineStepH * 0.72));
    for (let li = 0; li < splitLines.length; li++) {
      const lMinY = minY + li * lineStepH;
      const lMaxY = lMinY + lineStepH;
      lines.push({
        text: splitLines[li],
        orientation: 'h',
        readingDir: 1,
        x: minX,
        y: lMaxY,
        minX,
        maxX,
        minY: lMinY,
        maxY: lMaxY,
        centerX: (minX + maxX) * 0.5,
        centerY: (lMinY + lMaxY) * 0.5,
        fontSizePt: estFontSize,
      });
    }
  }

  if (lines.length === 0) {
    return { sheetNumber: directSheetNumber, description: directDescription };
  }

  const parsedLines = extractSheetMetaFromLines(
    pageNumber,
    lines,
    pageW,
    pageH,
    boilerplateStrings
  ).meta;

  return {
    sheetNumber: parsedLines.sheetNumber ?? directSheetNumber,
    description: parsedLines.description ?? directDescription,
  };
}

function parseOcrSheetNumberCandidate(
  lines: Array<{ text: string; confidence: number }>,
  boilerplateStrings: Set<string>
): string | null {
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].text.trim().replace(/\s+/g, ' ');
    if (!raw) continue;
    const norm = normalizeUpper(raw);
    if (boilerplateStrings.has(norm)) continue;

    const labeled = raw.match(SHEET_NUMBER_LABELED_RE);
    if (labeled && isValidSheetNumber(labeled[1])) {
      return normalizeSheetNumber(labeled[1]);
    }

    if (isValidSheetNumber(raw)) {
      return normalizeSheetNumber(raw);
    }

    // Handle minor OCR spacing around dashes/dots or CAD-spaced glyphs (e.g. "A 1.01", "A - 1 0 1")
    const compacted = raw
      .replace(/\s*([-./])\s*/g, '$1')
      .replace(/^[^A-Z0-9]+|[^A-Z0-9]+$/gi, '');
    if (isValidSheetNumber(compacted) && !boilerplateStrings.has(normalizeUpper(compacted))) {
      return normalizeSheetNumber(compacted);
    }
    if (
      raw.length <= 18 &&
      raw.includes(' ') &&
      !isPureDateOrScaleOrRevision(norm) &&
      (/\s+[-.]|[-.]\s+/.test(raw) || /(?:^|\s)[A-Za-z0-9]\s+[A-Za-z0-9](?:\s|$)/.test(raw))
    ) {
      const cadCompacted = raw.replace(/\s+/g, '').replace(/^[^A-Z0-9]+|[^A-Z0-9]+$/gi, '');
      if (isValidSheetNumber(cadCompacted) && !boilerplateStrings.has(normalizeUpper(cadCompacted))) {
        return normalizeSheetNumber(cadCompacted);
      }
    }

    const parsedCombined = parseOutlineTitle(raw);
    if (parsedCombined?.sheetNumber && isValidSheetNumber(parsedCombined.sheetNumber)) {
      return normalizeSheetNumber(parsedCombined.sheetNumber);
    }

    // Scan individual tokens in case a header like "SHEET A1.01" appeared on one line
    const tokens = raw.split(/\s+/);
    for (let t = 0; t < tokens.length; t++) {
      const tok = tokens[t].replace(/^[^A-Z0-9]+|[^A-Z0-9]+$/gi, '');
      if (isValidSheetNumber(tok) && !boilerplateStrings.has(normalizeUpper(tok))) {
        return normalizeSheetNumber(tok);
      }
    }
  }
  return null;
}

function parseOcrDescriptionCandidate(
  lines: Array<{ text: string; confidence: number }>,
  sheetNumber: string | null,
  boilerplateStrings: Set<string>
): string | null {
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    let text = lines[i].text.trim().replace(/\s+/g, ' ');
    if (!text) continue;
    if (EXPLICIT_TITLE_LABEL_ONLY_RE.test(text)) continue;
    const inlineMatch = text.match(EXPLICIT_TITLE_INLINE_RE);
    if (inlineMatch) {
      text = inlineMatch[1].trim();
    }
    if (!text) continue;
    if (isNoiseOrBoilerplate(text, sheetNumber, boilerplateStrings)) continue;
    kept.push(text);
  }
  if (kept.length === 0) return null;
  return cleanDescription(kept.join(' '));
}

const CROP_INK_RATIO_THRESHOLD = 0.004;

function hasEnoughCropInk(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): boolean {
  const totalPixels = width * height;
  if (totalPixels <= 0 || rgba.length < totalPixels * 4) return false;
  let sampled = 0;
  let inkCount = 0;
  const maxByte = totalPixels * 4;
  // Stride every 2nd pixel (step = 8 bytes) across the crop RGBA buffer
  for (let i = 0; i < maxByte; i += 8) {
    sampled += 1;
    const a = rgba[i + 3];
    if (a > 20 && (rgba[i] < 235 || rgba[i + 1] < 235 || rgba[i + 2] < 235)) {
      inkCount += 1;
    }
  }
  return sampled > 0 && inkCount / sampled >= CROP_INK_RATIO_THRESHOLD;
}

interface InsetContentBounds {
  contentMinX: number;
  contentMaxX: number;
  contentMinY: number;
  contentMaxY: number;
}

function scanInsetContentBoundsFromRgba(
  pixels: Uint8ClampedArray,
  width: number,
  height: number
): InsetContentBounds | null {
  if (width < 4 || height < 4 || pixels.length < width * height * 4) return null;

  const rowCounts = new Uint32Array(height);
  const colCounts = new Uint32Array(width);

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width * 4;
    let rowInk = 0;
    for (let x = 0; x < width; x++) {
      const idx = rowOffset + x * 4;
      const a = pixels[idx + 3];
      if (a > 20 && (pixels[idx] < 225 || pixels[idx + 1] < 225 || pixels[idx + 2] < 225)) {
        rowInk += 1;
        colCounts[x] += 1;
      }
    }
    rowCounts[y] = rowInk;
  }

  // Require >= 3 ink pixels per row/column to ignore isolated 1-2px scan dust
  const MIN_EDGE_INK_PX = 3;

  let minX = -1;
  for (let x = 0; x < width; x++) {
    if (colCounts[x] >= MIN_EDGE_INK_PX) {
      minX = x;
      break;
    }
  }
  if (minX < 0) return null;

  let maxX = -1;
  for (let x = width - 1; x >= minX; x--) {
    if (colCounts[x] >= MIN_EDGE_INK_PX) {
      maxX = x;
      break;
    }
  }

  let minY = -1;
  for (let y = 0; y < height; y++) {
    if (rowCounts[y] >= MIN_EDGE_INK_PX) {
      minY = y;
      break;
    }
  }
  if (minY < 0) return null;

  let maxY = -1;
  for (let y = height - 1; y >= minY; y--) {
    if (rowCounts[y] >= MIN_EDGE_INK_PX) {
      maxY = y;
      break;
    }
  }

  const contentMinX = minX / width;
  const contentMaxX = (maxX + 1) / width;
  const contentMinY = minY / height;
  const contentMaxY = (maxY + 1) / height;

  if (contentMaxX <= contentMinX || contentMaxY <= contentMinY) {
    return null;
  }

  const contentAreaRatio = (contentMaxX - contentMinX) * (contentMaxY - contentMinY);
  if (contentAreaRatio < 0.04) {
    return null;
  }

  // Inset gate: only proceed when large empty margins exist on the right or bottom
  if (contentMaxX >= 0.86 && contentMaxY >= 0.86) {
    return null;
  }

  return {
    contentMinX,
    contentMaxX,
    contentMinY,
    contentMaxY,
  };
}

/**
 * Plan D: Renders a tiny ~200px-wide thumbnail (desktop PDFium via `renderPageRgba` with
 * `tier: 'prefetch-low'`, never waking PDF.js on desktop) and scans ink bounds to locate
 * smaller sheets centered/inset on larger pages (e.g., 11x17 scanned onto 24x36).
 */
async function detectInsetContentBounds(params: {
  page?: PDFPageProxy | null;
  tabId: string;
  revision: number;
  pageNumber: number;
  pageW: number;
  pageH: number;
  signal?: AbortSignal;
}): Promise<InsetContentBounds | null> {
  const { page, tabId, revision, pageNumber, pageW, pageH, signal } = params;
  const isStale = () => Boolean(signal?.aborted || docCache.get(tabId)?.revision !== revision);
  if (isStale() || !(pageW > 0 && pageH > 0)) return null;

  const targetW = 200;
  const targetH = Math.max(16, Math.min(800, Math.round((targetW * pageH) / pageW)));

  // Desktop-safe PDFium path (zero PDF.js wake-up)
  const desktop = getDesktopBridge();
  if (pageRenderCache.isPdfiumAvailable()) {
    const renderPageRgba = desktop?.renderPageRgba;
    if (!renderPageRgba) return null;

    let pdfiumRev = pageRenderCache.getPdfiumDocRevision(tabId, revision);
    if (!pageRenderCache.isPdfiumDocRegistered(tabId, pdfiumRev)) {
      const registered = await pageRenderCache.waitForPdfiumDocRegistered(tabId, pdfiumRev);
      if (!registered || isStale()) return null;
      pdfiumRev = pageRenderCache.getPdfiumDocRevision(tabId, revision);
      if (!pageRenderCache.isPdfiumDocRegistered(tabId, pdfiumRev)) return null;
    }

    try {
      const rawBuf = await renderPageRgba({
        docKey: tabId,
        revision: pdfiumRev,
        pageIndex: Math.max(0, pageNumber - 1),
        widthPx: targetW,
        heightPx: targetH,
        tier: 'prefetch-low',
      });
      if (isStale()) return null;

      let buf: ArrayBuffer;
      let byteOffset = 0;
      let byteLength = 0;
      if (rawBuf instanceof ArrayBuffer) {
        buf = rawBuf;
        byteLength = rawBuf.byteLength;
      } else if (ArrayBuffer.isView(rawBuf)) {
        const viewBuf = rawBuf as ArrayBufferView;
        buf = viewBuf.buffer as ArrayBuffer;
        byteOffset = viewBuf.byteOffset;
        byteLength = viewBuf.byteLength;
      } else {
        return null;
      }
      if (byteLength < 8) return null;

      // Fast path for Rust's 12-byte solid-white sentinel ("WHIT")
      if (
        byteLength === 12 &&
        new DataView(buf, byteOffset, 12).getUint32(8, true) === 0x54494857
      ) {
        return null;
      }

      const header = new DataView(buf, byteOffset, 8);
      const w = header.getUint32(0, true);
      const h = header.getUint32(4, true);
      const totalBytes = w * h * 4;
      if (w <= 0 || h <= 0 || byteLength < 8 + totalBytes) {
        return null;
      }

      const pixels = new Uint8ClampedArray(buf, byteOffset + 8, totalBytes);
      return scanInsetContentBoundsFromRgba(pixels, w, h);
    } catch {
      return null;
    }
  }

  // Web/PDF.js fallback only when a PDFPageProxy is already open (never wakes PDF.js)
  if (!page) return null;
  let thumbCanvas: HTMLCanvasElement | null = null;
  try {
    const scale = targetW / pageW;
    const vp = page.getViewport({ scale });
    const canvasW = Math.max(4, Math.round(vp.width));
    const canvasH = Math.max(4, Math.round(vp.height));

    thumbCanvas = document.createElement('canvas');
    thumbCanvas.width = canvasW;
    thumbCanvas.height = canvasH;
    const ctx = thumbCanvas.getContext('2d', { alpha: false, willReadFrequently: true });
    if (!ctx) return null;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvasW, canvasH);

    const renderTask = page.render({
      canvas: thumbCanvas,
      canvasContext: ctx,
      viewport: vp,
    });
    const onAbort = () => {
      try {
        renderTask.cancel();
      } catch {
        // ignore
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      await renderTask.promise;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }

    if (isStale()) return null;

    const imageData = ctx.getImageData(0, 0, canvasW, canvasH);
    return scanInsetContentBoundsFromRgba(imageData.data, canvasW, canvasH);
  } catch {
    return null;
  } finally {
    if (thumbCanvas) {
      thumbCanvas.width = 0;
      thumbCanvas.height = 0;
      thumbCanvas = null;
    }
  }
}

async function renderAndOcrTitleBlockBox(params: {
  page?: PDFPageProxy | null;
  tabId: string;
  revision: number;
  pageNumber: number;
  pageW: number;
  pageH: number;
  cropBox: { xPt: number; yPt: number; wPt: number; hPt: number; angleDeg: number };
  signal?: AbortSignal;
}): Promise<{
  text: string;
  lines: Array<{ text: string; confidence: number }>;
  avgConfidence: number;
  wasBlankCrop: boolean;
}> {
  const { page, tabId, revision, pageNumber, pageW, pageH, cropBox, signal } = params;
  const empty = { text: '', lines: [], avgConfidence: 0, wasBlankCrop: false };
  if (signal?.aborted) return empty;
  if (!(cropBox.wPt > 0 && cropBox.hPt > 0)) return empty;

  const QUIET_ZONE_PX = 18; // 16-20 px solid white quiet-zone padding around crop edges
  const maxSidePx = 1200;

  let cropCanvas: HTMLCanvasElement | null = null;
  let paddedCanvas: HTMLCanvasElement | null = null;
  let pdfiumBitmap: ImageBitmap | null = null;

  const buildPaddedCanvas = (
    source: HTMLCanvasElement | ImageBitmap,
    srcX: number,
    srcY: number,
    srcW: number,
    srcH: number
  ): HTMLCanvasElement | null => {
    const safeW = Math.max(1, Math.round(srcW));
    const safeH = Math.max(1, Math.round(srcH));
    const absAngle = Math.abs(cropBox.angleDeg);
    const rotateVertical = absAngle >= 45 && absAngle <= 135;
    const innerW = rotateVertical ? safeH : safeW;
    const innerH = rotateVertical ? safeW : safeH;
    const outW = innerW + QUIET_ZONE_PX * 2;
    const outH = innerH + QUIET_ZONE_PX * 2;

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const outCtx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    if (!outCtx) {
      canvas.width = 0;
      canvas.height = 0;
      return null;
    }

    outCtx.fillStyle = '#FFFFFF';
    outCtx.fillRect(0, 0, outW, outH);

    if (rotateVertical) {
      // Rotate vertical title-block crop upright inside the quiet-zone border:
      // angleDeg < 0 (bottom-to-top) -> +90 deg CW; angleDeg > 0 (top-to-bottom) -> -90 deg CCW
      outCtx.save();
      if (cropBox.angleDeg < 0) {
        outCtx.translate(QUIET_ZONE_PX + safeH, QUIET_ZONE_PX);
        outCtx.rotate(Math.PI / 2);
      } else {
        outCtx.translate(QUIET_ZONE_PX, QUIET_ZONE_PX + safeW);
        outCtx.rotate(-Math.PI / 2);
      }
      outCtx.drawImage(source, srcX, srcY, safeW, safeH, 0, 0, safeW, safeH);
      outCtx.restore();
    } else {
      outCtx.drawImage(
        source,
        srcX,
        srcY,
        safeW,
        safeH,
        QUIET_ZONE_PX,
        QUIET_ZONE_PX,
        safeW,
        safeH
      );
    }
    return canvas;
  };

  try {
    if (page) {
      const rawScale = 3.75; // ~270 DPI (within crisp 3.5x-4.0x target)
      const scale = Math.min(
        rawScale,
        maxSidePx / Math.max(1, cropBox.wPt),
        maxSidePx / Math.max(1, cropBox.hPt)
      );
      const canvasW = Math.max(16, Math.round(cropBox.wPt * scale));
      const canvasH = Math.max(16, Math.round(cropBox.hPt * scale));

      cropCanvas = document.createElement('canvas');
      cropCanvas.width = canvasW;
      cropCanvas.height = canvasH;
      const ctx = cropCanvas.getContext('2d', { alpha: false, willReadFrequently: true });
      if (!ctx) return empty;

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvasW, canvasH);

      const vp = page.getViewport({
        scale,
        offsetX: -cropBox.xPt * scale,
        offsetY: -cropBox.yPt * scale,
      });

      const renderTask = page.render({
        canvas: cropCanvas,
        canvasContext: ctx,
        viewport: vp,
      });

      const onAbort = () => {
        try {
          renderTask.cancel();
        } catch {
          // ignore
        }
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        await renderTask.promise;
      } finally {
        signal?.removeEventListener('abort', onAbort);
      }

      if (signal?.aborted) return empty;

      paddedCanvas = buildPaddedCanvas(cropCanvas, 0, 0, canvasW, canvasH);
      cropCanvas.width = 0;
      cropCanvas.height = 0;
      cropCanvas = null;
    } else if (pageRenderCache.isPdfiumAvailable()) {
      if (!(pageW > 0 && pageH > 0)) return empty;

      let pdfiumRev = pageRenderCache.getPdfiumDocRevision(tabId, revision);
      const registered =
        pageRenderCache.isPdfiumDocRegistered(tabId, pdfiumRev) ||
        (await pageRenderCache.waitForPdfiumDocRegistered(tabId, pdfiumRev));
      if (!registered || signal?.aborted) return empty;
      pdfiumRev = pageRenderCache.getPdfiumDocRevision(tabId, revision);

      // Target ~230 DPI (within crisp 200-240 DPI target), capped safely so memory stays low
      const targetScale = 3.2;
      const maxFullPageDimPx = 16384;
      const scale = Math.min(
        targetScale,
        maxSidePx / Math.max(1, cropBox.wPt),
        maxSidePx / Math.max(1, cropBox.hPt),
        maxFullPageDimPx / Math.max(1, pageW, pageH)
      );
      if (!(scale > 0)) return empty;

      const fullPageW = Math.max(1, Math.round(pageW * scale));
      const fullPageH = Math.max(1, Math.round(pageH * scale));
      const clipX = Math.max(0, Math.min(fullPageW - 1, Math.floor(cropBox.xPt * scale)));
      const clipY = Math.max(0, Math.min(fullPageH - 1, Math.floor(cropBox.yPt * scale)));
      const clipRight = Math.min(fullPageW, Math.ceil((cropBox.xPt + cropBox.wPt) * scale));
      const clipBottom = Math.min(fullPageH, Math.ceil((cropBox.yPt + cropBox.hPt) * scale));
      const clipW = Math.max(1, clipRight - clipX);
      const clipH = Math.max(1, clipBottom - clipY);

      pdfiumBitmap = await pageRenderCache.renderPageToImageBitmapViaPdfium({
        docKey: tabId,
        revision: pdfiumRev,
        pageIndex: Math.max(0, pageNumber - 1),
        widthPx: fullPageW,
        heightPx: fullPageH,
        clipX,
        clipY,
        clipW,
        clipH,
        tier: 'l2',
      });
      pageRenderCache.recordPdfiumRender();

      if (signal?.aborted) return empty;

      // Skip OCR when Rust returns its 1x1 solid-white clipped-tile sentinel
      if (pdfiumBitmap.width <= 1 && pdfiumBitmap.height <= 1 && (clipW > 2 || clipH > 2)) {
        return { ...empty, wasBlankCrop: true };
      }

      const isFullPageBitmap =
        pdfiumBitmap.width >= fullPageW - 2 &&
        pdfiumBitmap.height >= fullPageH - 2 &&
        (clipW < fullPageW - 2 || clipH < fullPageH - 2);
      const srcX = isFullPageBitmap ? clipX : 0;
      const srcY = isFullPageBitmap ? clipY : 0;
      const srcW = isFullPageBitmap
        ? Math.max(1, Math.min(clipW, pdfiumBitmap.width - srcX))
        : Math.max(1, pdfiumBitmap.width);
      const srcH = isFullPageBitmap
        ? Math.max(1, Math.min(clipH, pdfiumBitmap.height - srcY))
        : Math.max(1, pdfiumBitmap.height);

      paddedCanvas = buildPaddedCanvas(pdfiumBitmap, srcX, srcY, srcW, srcH);

      try {
        pdfiumBitmap.close();
      } catch {
        // ignore
      }
      pdfiumBitmap = null;
    } else {
      return empty;
    }

    if (!paddedCanvas || signal?.aborted) return empty;

    // Fast blank-crop short-circuit before OCR: check the inner crop region (excluding quiet-zone padding)
    const innerW = Math.max(1, paddedCanvas.width - QUIET_ZONE_PX * 2);
    const innerH = Math.max(1, paddedCanvas.height - QUIET_ZONE_PX * 2);
    const paddedCtx = paddedCanvas.getContext('2d', { alpha: false, willReadFrequently: true });
    if (paddedCtx) {
      const innerImageData = paddedCtx.getImageData(
        QUIET_ZONE_PX,
        QUIET_ZONE_PX,
        innerW,
        innerH
      );
      if (!hasEnoughCropInk(innerImageData.data, innerW, innerH)) {
        return { ...empty, wasBlankCrop: true };
      }
    }

    const ocrEngine = getOcrGeometryEngine();
    const ocrResult = await ocrEngine.recognizeCanvasCrop({ canvas: paddedCanvas, signal });
    return { ...ocrResult, wasBlankCrop: false };
  } catch {
    return empty;
  } finally {
    if (pdfiumBitmap) {
      try {
        pdfiumBitmap.close();
      } catch {
        // ignore
      }
      pdfiumBitmap = null;
    }
    if (cropCanvas) {
      cropCanvas.width = 0;
      cropCanvas.height = 0;
      cropCanvas = null;
    }
    if (paddedCanvas) {
      paddedCanvas.width = 0;
      paddedCanvas.height = 0;
      paddedCanvas = null;
    }
  }
}

function yieldToMainThread(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const id = window.setTimeout(resolve, 16);
    if (signal) {
      const onAbort = () => {
        window.clearTimeout(id);
        resolve();
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/**
 * Runs Tier 2 (Page Annotations) + Tier 3 (Neighbor-Guided Cropped Title-Block OCR)
 * sequentially for pages still missing a Sheet Number or Description after native
 * Worker 2 extraction & Tier 1 PDF Page Labels.
 */
export async function runNeighborGuidedTitleBlockOcr(
  options: RunNeighborGuidedTitleBlockOcrOptions
): Promise<boolean> {
  const { pdfDoc, tabId, revision, numPages, signal, isPageProtected } = options;
  if (numPages <= 0 || signal?.aborted) return false;

  const entry = getOrCreateEntry(tabId, revision);
  if (entry.fallbackOcrRunning) return false;
  entry.fallbackOcrRunning = true;

  let anyUpdated = false;
  let pendingNotifyCount = 0;
  let hasNotifiedInLoop = false;
  let lastNotifyAt = performance.now();

  const flushBatchedNotifications = (force: boolean) => {
    if (pendingNotifyCount <= 0) return;
    const now = performance.now();
    if (force || !hasNotifiedInLoop || pendingNotifyCount >= 4 || now - lastNotifyAt >= 250) {
      pendingNotifyCount = 0;
      hasNotifiedInLoop = true;
      lastNotifyAt = now;
      notifyBlueprintSubscribers(tabId, revision);
    }
  };

  const resolveCachedPageDimensions = (
    pageNum: number
  ): { width: number; height: number } | null => {
    const hubData = getPageUniversalData(tabId, revision, pageNum);
    if (hubData && hubData.width > 0 && hubData.height > 0) {
      return { width: hubData.width, height: hubData.height };
    }
    const cachedRegion = entry.titleBlockRegionsByPage.get(pageNum);
    if (cachedRegion && cachedRegion.pageWidthPt > 0 && cachedRegion.pageHeightPt > 0) {
      return { width: cachedRegion.pageWidthPt, height: cachedRegion.pageHeightPt };
    }
    const knownDim = pageRenderCache.getKnownPageDimensions(tabId, pageNum);
    if (knownDim && knownDim.width > 0 && knownDim.height > 0) {
      return { width: knownDim.width, height: knownDim.height };
    }
    return null;
  };

  try {
    const desktop = getDesktopBridge();
    if (
      desktop?.getDocOutlineAndLabels &&
      (!entry.outlineLoaded ||
        !entry.pageLabelsLoaded ||
        (!entry.desktopTitleBlockBatchDone && Boolean(desktop.extractTitleBlockTextBatch)))
    ) {
      try {
        const desktopUpdated = await runDesktopOutlineAndTitleBlockPass(
          tabId,
          revision,
          numPages,
          entry,
          signal
        );
        if (desktopUpdated) {
          anyUpdated = true;
        }
        if (signal?.aborted) return anyUpdated;
      } catch {
        // Fall back to PDF.js / PDFium OCR path below
      }
    }

    // Collect pages still missing sheetNumber or description (skipping already-completed pages)
    let missingPages: number[] = [];
    for (let p = 1; p <= numPages; p++) {
      if (entry.fallbackOcrCompletedPages.has(p)) continue;
      const meta = entry.metaByPage.get(p);
      if (meta && meta.sheetNumber && meta.description) {
        entry.fallbackOcrCompletedPages.add(p);
        continue;
      }
      missingPages.push(p);
    }

    if (missingPages.length === 0 && entry.pageLabelsLoaded) {
      return anyUpdated;
    }

    const pdfiumAvailable = pageRenderCache.isPdfiumAvailable();
    let activePdfDoc: PDFDocumentProxy | null =
      pdfDoc && !isPdfDocDestroyed(pdfDoc) ? pdfDoc : null;

    // On desktop with PDFium active, do NOT lazily wake PDF.js when pdfDoc is null/destroyed.
    if (!activePdfDoc && !pdfiumAvailable) {
      activePdfDoc = options.ensurePdfJsDoc
        ? await options.ensurePdfJsDoc()
        : await ensurePdfJsDoc(tabId, 'blueprint-titleblock-ocr-fallback');
      if (!activePdfDoc || isPdfDocDestroyed(activePdfDoc) || signal?.aborted) {
        return anyUpdated;
      }
    }

    if (!activePdfDoc && pdfiumAvailable) {
      const initialRev = pageRenderCache.getPdfiumDocRevision(tabId, revision);
      const registered =
        pageRenderCache.isPdfiumDocRegistered(tabId, initialRev) ||
        (await pageRenderCache.waitForPdfiumDocRegistered(tabId, initialRev));
      if (!registered || signal?.aborted) {
        return anyUpdated;
      }
    }

    // Tier 1 Page Labels via PDF.js only when activePdfDoc is non-null
    // (desktop already ran runDesktopOutlineAndTitleBlockPass)
    if (activePdfDoc && !isPdfDocDestroyed(activePdfDoc) && !entry.pageLabelsLoaded) {
      const labelsUpdated = await loadDocumentPageLabels(activePdfDoc, entry, numPages, signal);
      if (labelsUpdated) {
        anyUpdated = true;
        notifyBlueprintSubscribers(tabId, revision);
        missingPages = missingPages.filter((p) => {
          const meta = entry.metaByPage.get(p);
          if (meta && meta.sheetNumber && meta.description) {
            entry.fallbackOcrCompletedPages.add(p);
            return false;
          }
          return true;
        });
      }
      if (signal?.aborted) return anyUpdated;
    }

    if (missingPages.length === 0) return anyUpdated;

    for (let idx = 0; idx < missingPages.length; idx++) {
      if (signal?.aborted) break;
      const pageNum = missingPages[idx];

      // Re-check live metadata in case an earlier pass or hydration filled it in
      const currentMeta = entry.metaByPage.get(pageNum);
      let resolvedSheetNumber = currentMeta?.sheetNumber ?? null;
      let resolvedDescription = currentMeta?.description ?? null;
      if (resolvedSheetNumber && resolvedDescription) {
        entry.fallbackOcrCompletedPages.add(pageNum);
        continue;
      }

      let page: PDFPageProxy | null = null;
      try {
        let baseVp: ReturnType<PDFPageProxy['getViewport']> | null = null;
        let pageW = 0;
        let pageH = 0;

        if (activePdfDoc) {
          if (isPdfDocDestroyed(activePdfDoc)) {
            activePdfDoc = null;
            if (!pdfiumAvailable) break;
          } else {
            page = await activePdfDoc.getPage(pageNum);
            if (signal?.aborted) break;
            baseVp = page.getViewport({ scale: 1 });
            pageW = baseVp.width;
            pageH = baseVp.height;
          }
        }

        if (!page) {
          if (!pdfiumAvailable) break;
          const cachedDim = resolveCachedPageDimensions(pageNum);
          if (!cachedDim) {
            continue;
          }
          pageW = cachedDim.width;
          pageH = cachedDim.height;
        }

        const sidebarLeftPt = resolveCachedSidebarLeftBoundary(
          tabId,
          revision,
          pageNum,
          pageW,
          pageH,
          entry
        );

        let pageChanged = false;

        // Tier 2: Page Annotations (FreeText / Widget inside title-block region) — PDF.js only
        if (page && baseVp) {
          const annotMeta = await extractSheetMetaFromPageAnnotations(
            page,
            pageNum,
            baseVp,
            pageW,
            pageH,
            sidebarLeftPt,
            entry.boilerplateStrings,
            signal
          );
          if (signal?.aborted) break;

          if (!resolvedSheetNumber && annotMeta.sheetNumber) {
            resolvedSheetNumber = annotMeta.sheetNumber;
            pageChanged = true;
          }
          if (!resolvedDescription && annotMeta.description) {
            resolvedDescription = annotMeta.description;
            pageChanged = true;
          }
        }

        // Tier 3: Neighbor-Guided Cropped Title-Block OCR (with standalone bottom-right corner fallback)
        if (!resolvedSheetNumber && !signal?.aborted) {
          const sheetBoxes = findNeighborCandidateBoxes(
            entry,
            pageNum,
            pageW,
            pageH,
            'sheetNumberBox'
          );
          const cropBoxesToOcr: Array<{
            xPt: number;
            yPt: number;
            wPt: number;
            hPt: number;
            angleDeg: number;
          }> =
            sheetBoxes.length > 0
              ? sheetBoxes.map((box) =>
                  expandTitleBlockCropBox(box, pageW, pageH, sidebarLeftPt, 'sheetNumber')
                )
              : [
                  // Standalone bottom-right corner fallback (rightmost 22% width x bottom 18% height)
                  // when no same-size neighbor has a known sheetNumberBox.
                  {
                    xPt: Math.max(0, pageW - Math.max(16, pageW * 0.22)),
                    yPt: Math.max(0, pageH - Math.max(16, pageH * 0.18)),
                    wPt: Math.min(pageW, Math.max(16, pageW * 0.22)),
                    hPt: Math.min(pageH, Math.max(16, pageH * 0.18)),
                    angleDeg: 0,
                  },
                ];

          let bestSheet: { value: string; confidence: number } | null = null;
          for (let bIdx = 0; bIdx < cropBoxesToOcr.length; bIdx++) {
            if (signal?.aborted) break;
            const ocrRes = await renderAndOcrTitleBlockBox({
              page,
              tabId,
              revision,
              pageNumber: pageNum,
              pageW,
              pageH,
              cropBox: cropBoxesToOcr[bIdx],
              signal,
            });
            if (signal?.aborted) break;
            if (ocrRes.lines.length > 0 && ocrRes.avgConfidence >= 0.3) {
              const parsedCode = parseOcrSheetNumberCandidate(
                ocrRes.lines,
                entry.boilerplateStrings
              );
              if (parsedCode && (!bestSheet || ocrRes.avgConfidence > bestSheet.confidence)) {
                bestSheet = { value: parsedCode, confidence: ocrRes.avgConfidence };
              }
            }
          }
          if (bestSheet) {
            resolvedSheetNumber = bestSheet.value;
            pageChanged = true;
          }

          // Plan D (strictly gated): if sheetNumber is STILL null after embedded text (Plans A & B)
          // and primary neighbor-guided / outer-corner OCR (Plan C), run a tiny ~200px thumbnail
          // ink-bounds scan to catch smaller sheets inset on larger pages (e.g. 11x17 on 24x36).
          if (!resolvedSheetNumber && !signal?.aborted) {
            const insetBounds = await detectInsetContentBounds({
              page,
              tabId,
              revision,
              pageNumber: pageNum,
              pageW,
              pageH,
              signal,
            });
            if (insetBounds && !signal?.aborted) {
              const cLeft = Math.max(0, Math.min(pageW, insetBounds.contentMinX * pageW));
              const cTop = Math.max(0, Math.min(pageH, insetBounds.contentMinY * pageH));
              const cRight = Math.max(cLeft, Math.min(pageW, insetBounds.contentMaxX * pageW));
              const cBottom = Math.max(cTop, Math.min(pageH, insetBounds.contentMaxY * pageH));
              const cW = cRight - cLeft;
              const cH = cBottom - cTop;

              if (cW > 16 && cH > 16) {
                // Step D1: Full-page embedded text check on the virtual inset page BEFORE OCR.
                // Earlier desktop extractTitleBlockTextBatch used title_block_only=true, which
                // omitted text inside centered inset sheets. fetchPageUniversalDataViaDesktop
                // bypasses any isTitleBlockOnly cache entry and fetches full-page PDFium text.
                let fullPageData: PageUniversalData | null | undefined =
                  getPageUniversalData(tabId, revision, pageNum);
                if (!fullPageData || fullPageData.isTitleBlockOnly) {
                  if (pdfiumAvailable) {
                    if (signal?.aborted || docCache.get(tabId)?.revision !== revision) break;
                    fullPageData = await fetchPageUniversalDataViaDesktop(
                      tabId,
                      revision,
                      pageNum
                    );
                    if (signal?.aborted || docCache.get(tabId)?.revision !== revision) break;
                  } else {
                    fullPageData = null;
                  }
                }

                if (
                  fullPageData &&
                  !fullPageData.isTitleBlockOnly &&
                  fullPageData.textItems.length > 0
                ) {
                  const insetEmbedded = extractInsetEmbeddedSheetMeta({
                    pageNumber: pageNum,
                    fullPageData,
                    cLeft,
                    cTop,
                    cW,
                    cH,
                    fullPageW: pageW,
                    fullPageH: pageH,
                    entry,
                  });
                  if (insetEmbedded?.meta.sheetNumber) {
                    resolvedSheetNumber = insetEmbedded.meta.sheetNumber;
                    if (!resolvedDescription && insetEmbedded.meta.description) {
                      resolvedDescription = insetEmbedded.meta.description;
                    }
                    pageChanged = true;

                    // Propagate translated full-page inset boxes to titleBlockRegionsByPage
                    // so subsequent pages in a full inset set reuse the exact inset location.
                    if (insetEmbedded.sheetNumberBox || insetEmbedded.titleBox) {
                      const prevRegion = entry.titleBlockRegionsByPage.get(pageNum);
                      entry.titleBlockRegionsByPage.set(pageNum, {
                        pageWidthPt: pageW,
                        pageHeightPt: pageH,
                        sheetNumberBox:
                          insetEmbedded.sheetNumberBox ?? prevRegion?.sheetNumberBox,
                        titleBox: insetEmbedded.titleBox ?? prevRegion?.titleBox,
                        titleText: insetEmbedded.titleBox
                          ? insetEmbedded.meta.description ?? undefined
                          : prevRegion?.titleText,
                      });
                    }
                  }
                }

                // Step D2: Fall through to snapped inset bottom-right corner OCR only when
                // embedded text inside the inset box had 0 items or still yielded null.
                if (!resolvedSheetNumber && !signal?.aborted) {
                  // Bottom-right corner of the detected content box: rightmost 24% of cW x bottom 20% of cH
                  const cropW = Math.max(16, cW * 0.24);
                  const cropH = Math.max(16, cH * 0.2);
                  const x0 = Math.max(0, Math.min(pageW - 8, cRight - cropW));
                  const y0 = Math.max(0, Math.min(pageH - 8, cBottom - cropH));
                  const x1 = Math.max(x0 + 8, Math.min(pageW, cRight));
                  const y1 = Math.max(y0 + 8, Math.min(pageH, cBottom));

                  const snappedInsetBox: TitleBlockRegionBox = {
                    xPt: x0,
                    yPt: y0,
                    wPt: x1 - x0,
                    hPt: y1 - y0,
                    angleDeg: 0,
                  };

                  // renderAndOcrTitleBlockBox checks hasEnoughCropInk before invoking OCR
                  const insetOcrRes = await renderAndOcrTitleBlockBox({
                    page,
                    tabId,
                    revision,
                    pageNumber: pageNum,
                    pageW,
                    pageH,
                    cropBox: snappedInsetBox,
                    signal,
                  });
                  if (
                    !signal?.aborted &&
                    !insetOcrRes.wasBlankCrop &&
                    insetOcrRes.lines.length > 0 &&
                    insetOcrRes.avgConfidence >= 0.3
                  ) {
                    const parsedInsetCode = parseOcrSheetNumberCandidate(
                      insetOcrRes.lines,
                      entry.boilerplateStrings
                    );
                    if (parsedInsetCode) {
                      resolvedSheetNumber = parsedInsetCode;
                      pageChanged = true;
                      // Propagate resolved inset sheetNumberBox into titleBlockRegionsByPage so
                      // subsequent pages in a full inset set hit this box directly via Plan C.
                      const prevRegion = entry.titleBlockRegionsByPage.get(pageNum);
                      entry.titleBlockRegionsByPage.set(pageNum, {
                        pageWidthPt: pageW,
                        pageHeightPt: pageH,
                        sheetNumberBox: snappedInsetBox,
                        titleBox: prevRegion?.titleBox,
                        titleText: prevRegion?.titleText,
                      });
                    }
                  }
                }
              }
            }
          }
        }

        if (!resolvedDescription && !signal?.aborted) {
          const titleBoxes = findNeighborCandidateBoxes(
            entry,
            pageNum,
            pageW,
            pageH,
            'titleBox'
          );
          let bestTitle: { value: string; confidence: number } | null = null;
          for (let bIdx = 0; bIdx < titleBoxes.length; bIdx++) {
            if (signal?.aborted) break;
            const expanded = expandTitleBlockCropBox(
              titleBoxes[bIdx],
              pageW,
              pageH,
              sidebarLeftPt,
              'title'
            );
            const ocrRes = await renderAndOcrTitleBlockBox({
              page,
              tabId,
              revision,
              pageNumber: pageNum,
              pageW,
              pageH,
              cropBox: expanded,
              signal,
            });
            if (signal?.aborted) break;
            if (ocrRes.lines.length > 0 && ocrRes.avgConfidence >= 0.32) {
              const parsedTitle = parseOcrDescriptionCandidate(
                ocrRes.lines,
                resolvedSheetNumber,
                entry.boilerplateStrings
              );
              if (parsedTitle && (!bestTitle || ocrRes.avgConfidence > bestTitle.confidence)) {
                bestTitle = { value: parsedTitle, confidence: ocrRes.avgConfidence };
              }
            }
          }
          if (bestTitle) {
            resolvedDescription = bestTitle.value;
            pageChanged = true;
          }
        }

        if (!signal?.aborted) {
          entry.fallbackOcrCompletedPages.add(pageNum);
          const gainedSheetNumber = Boolean(!currentMeta?.sheetNumber && resolvedSheetNumber);
          const gainedDescription = Boolean(!currentMeta?.description && resolvedDescription);
          if (pageChanged && (gainedSheetNumber || gainedDescription)) {
            entry.fallbackResolvedPages.add(pageNum);
            entry.metaByPage.set(pageNum, {
              pageNumber: pageNum,
              sheetNumber: resolvedSheetNumber,
              description: resolvedDescription,
              source:
                currentMeta?.source === 'outline'
                  ? 'outline'
                  : resolvedSheetNumber || resolvedDescription
                  ? 'titleblock'
                  : 'none',
            });
            anyUpdated = true;
            pendingNotifyCount += 1;
            flushBatchedNotifications(false);
          }
        }
      } catch {
        // Isolate per-page errors so remaining sheets still complete
      } finally {
        if (page && (!isPageProtected || !isPageProtected(pageNum))) {
          try {
            page.cleanup();
          } catch {
            // ignore
          }
        }
      }

      // Yield briefly between pages so scrolling/panning stays 60 FPS
      if (idx + 1 < missingPages.length && !signal?.aborted) {
        await yieldToMainThread(signal);
      }
    }
  } finally {
    flushBatchedNotifications(true);
    entry.fallbackOcrRunning = false;
  }

  return anyUpdated;
}

export interface DebugBlueprintSheetLineInspection {
  text: string;
  minX: number;
  maxX: number;
  centerY: number;
  maxFontSizePt: number;
  isBoilerplate: boolean;
  belowBottomThreshold: boolean;
  regexMatch: 'strict' | 'labeled' | 'cadCompacted' | 'subToken' | null;
  matchedCode: string | null;
  isValidSheetNumber: boolean;
  score: number | null;
  accepted: boolean;
  rejectReason: 'accepted' | 'belowBottomThreshold' | 'boilerplate' | 'noValidSheetCode' | 'outranked';
}

export interface DebugBlueprintSheetPageReport {
  tabId: string;
  revision: number;
  cacheRevision: number | null;
  pageNumber: number;
  cachedMeta: {
    pageNumber: number;
    sheetNumber: string | null;
    description: string | null;
    source: 'outline' | 'titleblock' | 'ocr' | 'pageLabel' | 'none';
    rawSource: BlueprintSheetMeta['source'];
    inFallbackResolvedPages: boolean;
    inFallbackOcrCompletedPages: boolean;
    inHydratedPages: boolean;
  } | null;
  hasOutlineEntry: boolean;
  outlineValue: {
    sheetNumber: string | null;
    description: string | null;
    suspiciousDescription: boolean;
  } | null;
  pageLabelValue: {
    sheetNumber: string | null;
    description: string | null;
  } | null;
  pageSize: { width: number; height: number } | null;
  hubDataPresent: boolean;
  hubIsTitleBlockOnly: boolean;
  sidebarLeftPt: number | null;
  sidebarBoundarySource: SidebarBoundarySource | null;
  leftSlackPt: number | null;
  sheetConsensus: {
    centerX: number;
    centerY: number;
    fontSizePt: number;
    sampleCount: number;
  } | null;
  cachedTitleBlockRegion: PageTitleBlockRegions | null;
  rawTitleBlockItems: Array<{
    str: string;
    x: number;
    y: number;
    widthPt: number;
    fontSizePt: number;
    angleDeg: number;
  }>;
  groupedLines: {
    primary: DebugBlueprintSheetLineInspection[];
    widenedRetry: DebugBlueprintSheetLineInspection[] | null;
  };
}

/**
 * Pure read-only DevTools diagnostic inspector for a single blueprint page.
 * Performs zero logging during normal execution and never mutates caches.
 */
export function debugInspectBlueprintSheetPage(
  tabId: string,
  revision: number,
  pageNumber: number
): DebugBlueprintSheetPageReport {
  const safePageNum = Math.floor(Number(pageNumber));
  const entry = docCache.get(tabId);
  const rawCached = entry?.metaByPage.get(safePageNum) ?? null;
  const pageLabelEntry = entry?.pageLabelFallbacks.get(safePageNum) ?? null;
  const inFallbackResolved = Boolean(entry?.fallbackResolvedPages.has(safePageNum));
  const inFallbackOcrCompleted = Boolean(entry?.fallbackOcrCompletedPages.has(safePageNum));
  const inHydrated = Boolean(entry?.hydratedPages.has(safePageNum));
  const hasOutlineEntry = Boolean(rawCached && rawCached.source === 'outline');

  let inferredSource: 'outline' | 'titleblock' | 'ocr' | 'pageLabel' | 'none' = 'none';
  if (rawCached) {
    if (rawCached.source === 'outline') {
      inferredSource = 'outline';
    } else if (inFallbackResolved) {
      inferredSource = 'ocr';
    } else if (
      pageLabelEntry &&
      rawCached.sheetNumber &&
      pageLabelEntry.sheetNumber === rawCached.sheetNumber &&
      !entry?.titleBlockRegionsByPage.get(safePageNum)?.sheetNumberBox
    ) {
      inferredSource = 'pageLabel';
    } else {
      inferredSource = rawCached.source;
    }
  }

  const cachedMeta = rawCached
    ? {
        pageNumber: rawCached.pageNumber,
        sheetNumber: rawCached.sheetNumber,
        description: rawCached.description,
        source: inferredSource,
        rawSource: rawCached.source,
        inFallbackResolvedPages: inFallbackResolved,
        inFallbackOcrCompletedPages: inFallbackOcrCompleted,
        inHydratedPages: inHydrated,
      }
    : null;

  const outlineValue = hasOutlineEntry && rawCached
    ? {
        sheetNumber: rawCached.sheetNumber,
        description: rawCached.description,
        suspiciousDescription: Boolean(entry?.outlineSuspiciousDescPages.has(safePageNum)),
      }
    : null;

  const pageLabelValue = pageLabelEntry
    ? {
        sheetNumber: pageLabelEntry.sheetNumber,
        description: pageLabelEntry.description,
      }
    : null;

  const pageData = getPageUniversalData(tabId, revision, safePageNum);
  const cachedRegion = entry?.titleBlockRegionsByPage.get(safePageNum) ?? null;
  const knownDim = pageRenderCache.getKnownPageDimensions(tabId, safePageNum);

  let pageSize: { width: number; height: number } | null = null;
  if (pageData && pageData.width > 0 && pageData.height > 0) {
    pageSize = { width: pageData.width, height: pageData.height };
  } else if (cachedRegion && cachedRegion.pageWidthPt > 0 && cachedRegion.pageHeightPt > 0) {
    pageSize = { width: cachedRegion.pageWidthPt, height: cachedRegion.pageHeightPt };
  } else if (knownDim && knownDim.width > 0 && knownDim.height > 0) {
    pageSize = { width: knownDim.width, height: knownDim.height };
  }

  let sidebarLeftPt: number | null = null;
  let sidebarBoundarySource: SidebarBoundarySource | null = null;
  let leftSlackPt: number | null = null;
  let sheetConsensus: DebugBlueprintSheetPageReport['sheetConsensus'] = null;

  if (pageSize) {
    const { width: pageW, height: pageH } = pageSize;
    const sizeKey = makeSizeKey(pageW, pageH);
    const consensus = entry?.sheetConsensusBySize.get(sizeKey);
    if (consensus) {
      sheetConsensus = {
        centerX: consensus.centerX,
        centerY: consensus.centerY,
        fontSizePt: consensus.fontSizePt,
        sampleCount: consensus.sampleCount,
      };
    }

    // Pure read-only mirror of resolveCachedSidebarLeftBoundaryInfo (never mutates entry)
    let candidates = entry?.sidebarDividerCandidatesBySize.get(sizeKey);
    if ((!candidates || candidates.length === 0) && safePageNum > 0) {
      const cachedSnap = getCachedSnapTargets(tabId, revision, safePageNum);
      if (cachedSnap) {
        const vSegs = cachedSnap.vectorLines
          .filter((vl) => vl.orientation === 'v')
          .map((vl) => ({ posPt: vl.posPt, startPt: vl.startPt, endPt: vl.endPt }));
        const found = findTallVerticalDividersFromSegments(vSegs, pageW, pageH);
        if (found.length > 0) {
          candidates = found;
        }
      }
    }

    if (candidates && candidates.length > 0) {
      sidebarLeftPt = selectSidebarDividerFromCandidates(
        candidates,
        pageW,
        entry?.boilerplateRightOffsetPt ?? null
      );
      sidebarBoundarySource = 'divider';
      leftSlackPt = 4;
    } else if (entry && entry.boilerplateRightOffsetPt !== null) {
      const candidateX = pageW - entry.boilerplateRightOffsetPt;
      sidebarLeftPt = Math.max(pageW - 324, Math.min(pageW - 108, candidateX));
      sidebarBoundarySource = 'boilerplate';
      leftSlackPt = 20;
    } else {
      sidebarLeftPt = pageW - Math.min(252, pageW * 0.14);
      sidebarBoundarySource = 'fallback';
      leftSlackPt = 20;
    }
  }

  const round2 = (n: number) => Math.round(n * 100) / 100;
  const boilerplateStrings = entry?.boilerplateStrings ?? new Set<string>();

  const inspectGroupedLines = (
    lines: GroupedTextLine[],
    pageW: number,
    pageH: number,
    bottomThresholdY: number,
    consensus: SheetConsensusAnchor | undefined
  ): {
    inspected: DebugBlueprintSheetLineInspection[];
    winnerCode: string | null;
  } => {
    let bestScore = -Infinity;
    let bestIdx = -1;
    let winnerCode: string | null = null;

    const inspected: DebugBlueprintSheetLineInspection[] = lines.map((line, idx) => {
      const trimmed = line.text.trim().replace(/\s+/g, ' ');
      const norm = normalizeUpper(trimmed);
      const isBoilerplate = boilerplateStrings.has(norm);
      const belowBottomThreshold =
        line.maxY < bottomThresholdY && line.centerY < bottomThresholdY;

      let regexMatch: DebugBlueprintSheetLineInspection['regexMatch'] = null;
      let matchedCode: string | null = null;
      let penalty = 0;

      if (!isBoilerplate && trimmed) {
        if (isValidSheetNumber(trimmed)) {
          const code = normalizeSheetNumber(trimmed);
          if (!boilerplateStrings.has(code)) {
            regexMatch = 'strict';
            matchedCode = code;
          }
        } else {
          const labeled = trimmed.match(SHEET_NUMBER_LABELED_RE);
          if (labeled && isValidSheetNumber(labeled[1])) {
            const code = normalizeSheetNumber(labeled[1]);
            if (!boilerplateStrings.has(code)) {
              regexMatch = 'labeled';
              matchedCode = code;
            }
          }
        }

        if (!matchedCode) {
          const resolved = resolveSheetNumberCandidateFromLine(line.text, boilerplateStrings);
          if (resolved) {
            matchedCode = resolved.code;
            penalty = resolved.penalty;
            regexMatch = resolved.penalty === 5 ? 'cadCompacted' : 'subToken';
          }
        }
      }

      const validWholeOrMatched = isValidSheetNumber(trimmed) || Boolean(matchedCode);
      let score: number | null = null;
      let rejectReason: DebugBlueprintSheetLineInspection['rejectReason'] = 'noValidSheetCode';

      if (belowBottomThreshold) {
        rejectReason = 'belowBottomThreshold';
      } else if (isBoilerplate) {
        rejectReason = 'boilerplate';
      } else if (matchedCode) {
        const cornerBonus =
          (line.centerY / Math.max(1, pageH)) * 1.5 +
          (line.centerX / Math.max(1, pageW)) * 0.5;
        let s = line.fontSizePt * 10 + cornerBonus - penalty;
        if (consensus) {
          const inConsensusBox =
            Math.abs(line.centerX - consensus.centerX) <= 48 &&
            Math.abs(line.centerY - consensus.centerY) <= 48;
          if (inConsensusBox) {
            s += 120;
          }
          if (line.centerX < consensus.centerX - 54) {
            s -= 90;
          }
          if (!inConsensusBox && ISO_PAPER_OR_DETAIL_TAG_RE.test(matchedCode)) {
            s -= 60;
          }
        }
        score = round2(s);
        rejectReason = 'outranked';
        if (s > bestScore) {
          bestScore = s;
          bestIdx = idx;
          winnerCode = matchedCode;
        }
      }

      return {
        text: line.text,
        minX: round2(line.minX),
        maxX: round2(line.maxX),
        centerY: round2(line.centerY),
        maxFontSizePt: round2(line.fontSizePt),
        isBoilerplate,
        belowBottomThreshold,
        regexMatch,
        matchedCode,
        isValidSheetNumber: validWholeOrMatched,
        score,
        accepted: false,
        rejectReason,
      };
    });

    if (bestIdx >= 0) {
      inspected[bestIdx].accepted = true;
      inspected[bestIdx].rejectReason = 'accepted';
    }

    return { inspected, winnerCode };
  };

  let rawTitleBlockItems: DebugBlueprintSheetPageReport['rawTitleBlockItems'] = [];
  let primaryLines: DebugBlueprintSheetLineInspection[] = [];
  let widenedRetryLines: DebugBlueprintSheetLineInspection[] | null = null;

  if (pageData && pageSize && sidebarLeftPt !== null && leftSlackPt !== null) {
    const { width: pageW, height: pageH } = pageSize;
    const allItems = convertHubItemsToRawTextItems(pageData);

    // Filter raw items to rightmost 40% OR bottom 35% to keep DevTools output readable
    rawTitleBlockItems = allItems
      .filter((it) => {
        const itemRight = it.x + Math.max(0, it.widthPt || 0);
        return itemRight >= pageW * 0.6 || it.y >= pageH * 0.65;
      })
      .map((it) => ({
        str: it.str,
        x: round2(it.x),
        y: round2(it.y),
        widthPt: round2(it.widthPt),
        fontSizePt: round2(it.fontSizePt),
        angleDeg: round2(it.angleDeg),
      }));

    let sidebarItems: RawTransformedTextItem[] = [];
    const bottomRightItems: RawTransformedTextItem[] = [];
    const sheetPoolItems: RawTransformedTextItem[] = [];

    for (let i = 0; i < allItems.length; i++) {
      const it = allItems[i];
      const itemWidth = Math.max(0, it.widthPt || 0);
      const itemRight = it.x + itemWidth;
      const itemCenterX = it.x + itemWidth * 0.5;

      const inSidebar =
        it.x >= sidebarLeftPt - leftSlackPt || itemCenterX >= sidebarLeftPt - 4;
      const inBottomRight = it.y >= pageH - 252 && itemRight >= pageW - 360;

      if (inSidebar) sidebarItems.push(it);
      if (inBottomRight) bottomRightItems.push(it);
      if (inSidebar || inBottomRight) sheetPoolItems.push(it);
    }
    if (sidebarItems.length === 0) {
      sidebarItems = bottomRightItems;
    }

    const groupedPrimary = groupSidebarTextLines(
      sheetPoolItems.length === sidebarItems.length ? sidebarItems : sheetPoolItems
    );
    const primaryRes = inspectGroupedLines(
      groupedPrimary,
      pageW,
      pageH,
      pageH - 252,
      sheetConsensus ?? undefined
    );
    primaryLines = primaryRes.inspected;

    // Mirror Plan B widened retry whenever primary pass yields no sheetNumber
    if (!primaryRes.winnerCode && allItems.length > 0) {
      const widenedLeftX = Math.min(pageW * 0.65, pageW - 360);
      const widenedItems = allItems.filter((it) => {
        const itemRight = it.x + Math.max(0, it.widthPt || 0);
        return it.y >= pageH - 320 && itemRight >= widenedLeftX;
      });
      if (widenedItems.length > 0) {
        const groupedWidened = groupSidebarTextLines(widenedItems);
        widenedRetryLines = inspectGroupedLines(
          groupedWidened,
          pageW,
          pageH,
          pageH - 320,
          undefined
        ).inspected;
      }
    }
  }

  return {
    tabId,
    revision,
    cacheRevision: entry?.revision ?? null,
    pageNumber: safePageNum,
    cachedMeta,
    hasOutlineEntry,
    outlineValue,
    pageLabelValue,
    pageSize,
    hubDataPresent: Boolean(pageData),
    hubIsTitleBlockOnly: Boolean(pageData?.isTitleBlockOnly),
    sidebarLeftPt: sidebarLeftPt !== null ? round2(sidebarLeftPt) : null,
    sidebarBoundarySource,
    leftSlackPt,
    sheetConsensus,
    cachedTitleBlockRegion: cachedRegion
      ? {
          pageWidthPt: cachedRegion.pageWidthPt,
          pageHeightPt: cachedRegion.pageHeightPt,
          sheetNumberBox: cachedRegion.sheetNumberBox
            ? { ...cachedRegion.sheetNumberBox }
            : undefined,
          titleBox: cachedRegion.titleBox ? { ...cachedRegion.titleBox } : undefined,
          titleText: cachedRegion.titleText,
        }
      : null,
    rawTitleBlockItems,
    groupedLines: {
      primary: primaryLines,
      widenedRetry: widenedRetryLines,
    },
  };
}

