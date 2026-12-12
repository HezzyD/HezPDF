import { PDFDocument } from 'pdf-lib';
import {
  DistanceScale,
  MeasureSettings,
  OcrPageState,
  OcrResultBlock,
  PageDimension,
  PdfAnnotation,
  VectorLineSnapTarget,
} from '../types/pdf';
import type { BlueprintSheetMeta } from './blueprintSheetIndex';
import { exportPdfWithHezProject } from './hezProject';
import { getPageUniversalData } from './pageDataHub';
import { extractPdfPages } from './pdfOperations';

export type SplitOutputMode = 'per-page' | 'per-group';
export type SplitNamingMode = 'page-order' | 'sheet-number' | 'smart';
export type SplitReviewReason = 'untitled' | 'duplicate' | null;
export type SplitExportDeliveryMode = 'tauri' | 'directory' | 'zip';

export interface SplitPageGroup {
  id: string;
  pages: number[];
  rawToken: string;
  isRange: boolean;
}

export interface SplitRangeParseResult {
  groups: SplitPageGroup[];
  errors: string[];
  warnings: string[];
  totalPageRefs: number;
  uniquePageCount: number;
}

export interface SplitExportEntry {
  entryKey: string;
  pageNumber: number;
  pages: number[];
  pageLabel: string;
  baseName: string;
  fileName: string;
  isCustomEdited: boolean;
  needsReview: boolean;
  reviewReason: SplitReviewReason;
}

export interface SplitExportProgress {
  current: number;
  total: number;
  fileName: string;
  pageNumber: number;
}

export interface SplitExportResult {
  cancelled: boolean;
  exportedCount: number;
  mode: SplitExportDeliveryMode | 'none';
  folderName?: string;
  zipFileName?: string;
  usedZipFallback?: boolean;
  zipFallbackReason?: 'iframe-blocked' | 'unsupported-browser';
}

interface BrowserDirectoryHandle {
  name?: string;
  getFileHandle: (
    name: string,
    options?: { create?: boolean }
  ) => Promise<{
    createWritable: () => Promise<{
      write: (data: Blob | Uint8Array | ArrayBuffer) => Promise<void>;
      close: () => Promise<void>;
    }>;
  }>;
}

export interface HezPdfTauriSplitBridge {
  pickAndWriteSplitPdfs?: (options: {
    defaultDir?: string;
    totalFiles: number;
    generateFiles: (
      writeFile: (fileName: string, bytes: Uint8Array) => Promise<void>
    ) => Promise<{ cancelled: boolean; exportedCount: number }>;
  }) => Promise<{ cancelled: boolean; exportedCount: number; folderName?: string }>;
}

interface WindowWithSplitExport extends Window {
  showDirectoryPicker?: (options?: {
    mode?: 'read' | 'readwrite';
    id?: string;
  }) => Promise<BrowserDirectoryHandle>;
  __HEZPDF_TAURI__?: HezPdfTauriSplitBridge;
}

export const DEFAULT_SPLIT_FILLER_WORDS: string[] = [
  'full',
  'all',
  'complete',
  'entire',
  'whole',
  'merged',
  'combined',
  'master',
  'compiled',
  'final',
  'draft',
  'revised',
  'edited',
  'copy',
  'document',
  'doc',
  'pages',
  'page',
  'scan',
  'scanned',
  'export',
  'exported',
];

const SPLIT_FILLER_WORDS_STORAGE_KEY = 'hezpdf_split_filler_words';

/**
 * Loads user-configured split/extract filler words from localStorage,
 * falling back to `DEFAULT_SPLIT_FILLER_WORDS` when unset or unavailable.
 */
export function loadSavedSplitFillerWords(): string[] {
  if (typeof window === 'undefined') {
    return [...DEFAULT_SPLIT_FILLER_WORDS];
  }
  try {
    const saved = window.localStorage.getItem(SPLIT_FILLER_WORDS_STORAGE_KEY);
    if (typeof saved === 'string') {
      return saved
        .split(/[,\n]+/)
        .map((w) => w.trim())
        .filter((w) => w.length > 0);
    }
  } catch {
    // Ignore storage errors
  }
  return [...DEFAULT_SPLIT_FILLER_WORDS];
}

const WINDOWS_RESERVED_NAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
const PAGE_STAMP_RE = /^(?:page|pg\.?|p\.?)\s*\d+(?:\s*(?:of|\/)\s*\d+)?$/i;
const FRACTION_PAGE_RE = /^\d+\s*(?:of|\/)\s*\d+$/i;
const NUMERIC_DATE_RE = /^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}$/;
const MONTH_DATE_RE =
  /^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z.]*\s+\d{1,2}(?:,?\s*\d{2,4})?$/i;

export function isLikelyCrossOriginIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.self === window.top) return false;
    const topHref = window.top?.location?.href;
    return !topHref;
  } catch {
    return true;
  }
}

export function getSplitExportDeliveryMode(): SplitExportDeliveryMode {
  if (typeof window === 'undefined') return 'zip';
  const win = window as WindowWithSplitExport;
  if (typeof win.__HEZPDF_TAURI__?.pickAndWriteSplitPdfs === 'function') {
    return 'tauri';
  }
  if (typeof win.showDirectoryPicker === 'function') {
    return 'directory';
  }
  return 'zip';
}

/**
 * Strips illegal filesystem characters, control chars, collapses whitespace,
 * trims trailing spaces/dots, guards Windows reserved names, and caps length.
 */
export function sanitizeSplitFileBaseName(raw: string, maxLength = 120): string {
  if (!raw) return '';
  // Strip / \ : * ? " < > | and ASCII control chars 0x00-0x1F, 0x7F
  let cleaned = raw
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/[/\\:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Trim trailing dots and spaces (illegal on Windows)
  cleaned = cleaned.replace(/[. ]+$/g, '').trim();

  if (maxLength > 0 && cleaned.length > maxLength) {
    cleaned = cleaned.slice(0, maxLength).replace(/[. ]+$/g, '').trim();
  }

  if (cleaned && WINDOWS_RESERVED_NAME_RE.test(cleaned)) {
    cleaned = `_${cleaned}`;
  }

  return cleaned;
}

export function formatPageTag(pages: number[]): string {
  if (pages.length === 0) return 'P0';
  if (pages.length === 1) return `P${pages[0]}`;
  return `P${pages[0]}-${pages[pages.length - 1]}`;
}

export function formatPageLabel(pages: number[]): string {
  if (pages.length === 0) return 'P0';
  if (pages.length === 1) return `P${pages[0]}`;
  return `P${pages[0]}-${pages[pages.length - 1]}`;
}

function formatCompactPageList(sortedPages: number[]): string {
  if (sortedPages.length === 0) return '';
  const parts: string[] = [];
  let start = sortedPages[0];
  let prev = sortedPages[0];
  for (let i = 1; i < sortedPages.length; i++) {
    const cur = sortedPages[i];
    if (cur === prev + 1) {
      prev = cur;
    } else {
      parts.push(start === prev ? `${start}` : `${start}-${prev}`);
      start = cur;
      prev = cur;
    }
  }
  parts.push(start === prev ? `${start}` : `${start}-${prev}`);
  return parts.join(', ');
}

/**
 * Smart Range Group Parser & Validator.
 * - Silently ignores extra whitespace and trailing commas (e.g. "1, 2-5, ").
 * - Emits hard errors for invalid syntax, incomplete ranges, out-of-bounds pages,
 *   single-page ranges ("4-4"), and reversed ranges ("5-2").
 * - Emits non-blocking warnings for overlapping/repeated pages across groups.
 */
export function parseSplitPageGroups(
  input: string,
  totalPages: number
): SplitRangeParseResult {
  const groups: SplitPageGroup[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!input || !input.trim() || totalPages <= 0) {
    return {
      groups,
      errors,
      warnings,
      totalPageRefs: 0,
      uniquePageCount: 0,
    };
  }

  const rawTokens = input.split(',');
  const seenCounts = new Map<number, number>();
  let totalPageRefs = 0;

  for (let idx = 0; idx < rawTokens.length; idx++) {
    const token = rawTokens[idx].trim();
    if (!token) continue; // Ignore trailing/extra commas and whitespace

    if (/[^0-9\-\s]/.test(token)) {
      errors.push(
        `Invalid syntax near "${token}" — use commas between outputs and hyphens for ranges (e.g. 1, 2-5, 8).`
      );
      continue;
    }

    if (token.includes('-')) {
      const rangeMatch = token.match(/^(\d+)\s*-\s*(\d+)$/);
      if (!rangeMatch) {
        errors.push(`Incomplete or invalid range "${token}".`);
        continue;
      }

      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);

      if (
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        start < 1 ||
        end < 1 ||
        start > totalPages ||
        end > totalPages
      ) {
        errors.push(`Range "${token}" exceeds this ${totalPages}-page PDF.`);
        continue;
      }

      if (start === end) {
        errors.push(
          `Single-page range "${token}" looks like a typo — enter "${start}" instead, or fix the end page.`
        );
        continue;
      }

      if (start > end) {
        errors.push(`Range "${token}" is reversed — did you mean "${end}-${start}"?`);
        continue;
      }

      const pages: number[] = [];
      for (let p = start; p <= end; p++) {
        pages.push(p);
        seenCounts.set(p, (seenCounts.get(p) || 0) + 1);
      }
      totalPageRefs += pages.length;
      groups.push({
        id: `tok-${idx}`,
        pages,
        rawToken: token,
        isRange: true,
      });
    } else {
      const singleMatch = token.match(/^(\d+)$/);
      if (!singleMatch) {
        errors.push(
          `Invalid syntax near "${token}" — use commas between outputs and hyphens for ranges (e.g. 1, 2-5, 8).`
        );
        continue;
      }

      const pageNum = Number(singleMatch[1]);
      if (!Number.isFinite(pageNum) || pageNum < 1 || pageNum > totalPages) {
        errors.push(`Page ${pageNum} is out of bounds (this PDF has ${totalPages} pages).`);
        continue;
      }

      seenCounts.set(pageNum, (seenCounts.get(pageNum) || 0) + 1);
      totalPageRefs += 1;
      groups.push({
        id: `tok-${idx}`,
        pages: [pageNum],
        rawToken: token,
        isRange: false,
      });
    }
  }

  const repeatedPages: number[] = [];
  for (const [pageNum, count] of seenCounts.entries()) {
    if (count > 1) {
      repeatedPages.push(pageNum);
    }
  }
  if (repeatedPages.length > 0) {
    repeatedPages.sort((a, b) => a - b);
    const compact = formatCompactPageList(repeatedPages);
    if (repeatedPages.length === 1) {
      warnings.push(
        `Page ${compact} appears in more than one output and will be exported multiple times.`
      );
    } else {
      warnings.push(
        `Pages ${compact} appear in more than one output and will be exported multiple times.`
      );
    }
  }

  return {
    groups,
    errors,
    warnings,
    totalPageRefs,
    uniquePageCount: seenCounts.size,
  };
}

/**
 * Strips .pdf extension and configured filler words on word/separator boundaries.
 * Falls back to the sanitized whole original base filename if cleanup leaves nothing.
 */
export function cleanSourceBaseName(
  sourceFileName: string,
  fillerWords: string[]
): string {
  const withoutExt = (sourceFileName || '').trim().replace(/\.pdf$/i, '').trim();
  const fallbackOriginal = sanitizeSplitFileBaseName(withoutExt, 80) || 'Document';
  if (!withoutExt) return fallbackOriginal;

  // Strip browser duplicate download counters like "(1)" or "(12)" while preserving 4-digit years like "(2026)"
  let cleaned = withoutExt.replace(/\s*\(\d{1,2}\)(?=\s*$|[\s_-])/g, '');

  const normalizedFillers = Array.from(
    new Set(
      (fillerWords || [])
        .map((w) => w.trim().toLowerCase())
        .filter((w) => w.length > 0)
    )
  ).sort((a, b) => b.length - a.length);

  if (normalizedFillers.length > 0) {
    const pattern = normalizedFillers
      .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('|');
    const fillerRe = new RegExp(
      `(^|[\\s_\\-.()\\[\\]])(?:${pattern})(?=$|[\\s_\\-.()\\[\\]])`,
      'gi'
    );

    let prev = '';
    let guard = 0;
    while (cleaned !== prev && guard < 12) {
      prev = cleaned;
      cleaned = cleaned.replace(fillerRe, '$1');
      guard += 1;
    }
  }

  // Remove empty brackets/parens left behind after removing counters/filler words (e.g. "Report (Final)")
  cleaned = cleaned.replace(/\(\s*[\s_\-.]*\s*\)|\[\s*[\s_\-.]*\s*\]/g, ' ');

  // Collapse repeated separators and stray spaces
  cleaned = cleaned
    .replace(/([_\-.])(?:\s*\1)+/g, '$1')
    .replace(/\s*[-_]\s*[-_]\s*/g, ' - ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s_\-.]+|[\s_\-.]+$/g, '')
    .trim();

  const sanitized = sanitizeSplitFileBaseName(cleaned, 80);
  return sanitized.length > 0 ? sanitized : fallbackOriginal;
}

function isJunkSnippetLine(rawText: string): boolean {
  const text = rawText.trim().replace(/\s+/g, ' ');
  if (!text) return true;
  const alphaCount = text.replace(/[^A-Za-z]/g, '').length;
  if (alphaCount < 2) return true;
  if (PAGE_STAMP_RE.test(text)) return true;
  if (FRACTION_PAGE_RE.test(text)) return true;
  if (NUMERIC_DATE_RE.test(text)) return true;
  if (MONTH_DATE_RE.test(text)) return true;
  return false;
}

function extractMeaningfulSnippetFromVisualLines(
  lines: Array<{ text: string; y: number; fontSizePt: number }>,
  pageHeight: number
): string | null {
  if (lines.length === 0) return null;

  const nonJunk = lines.filter((line) => !isJunkSnippetLine(line.text));
  if (nonJunk.length === 0) return null;

  // Skip tiny running headers/footers near extreme top/bottom edges if body text exists
  const bodyLines = nonJunk.filter((line) => {
    const nearExtremeEdge =
      pageHeight > 0 && (line.y < pageHeight * 0.06 || line.y > pageHeight * 0.93);
    const isTiny = line.fontSizePt > 0 && line.fontSizePt <= 9.5;
    return !(nearExtremeEdge && isTiny);
  });
  const candidateLines = bodyLines.length > 0 ? bodyLines : nonJunk;

  const collectedWords: string[] = [];
  let charBudgetLen = 0;

  for (let i = 0; i < candidateLines.length; i++) {
    const rawWords = candidateLines[i].text.trim().split(/\s+/);
    let addedFromLine = 0;

    for (let j = 0; j < rawWords.length; j++) {
      const cleanedWord = rawWords[j]
        .replace(/^[^A-Za-z0-9#&/%+.-]+|[^A-Za-z0-9#&/%+.-]+$/g, '')
        .replace(/^[-.:,;!?]+|[-.:,;!?]+$/g, '');
      if (!cleanedWord) continue;
      // Skip standalone pure punctuation or isolated stray symbols
      if (!/[A-Za-z0-9]/.test(cleanedWord)) continue;

      const nextLen =
        collectedWords.length === 0
          ? cleanedWord.length
          : charBudgetLen + 1 + cleanedWord.length;

      if (collectedWords.length >= 3 && nextLen > 55) {
        break;
      }

      collectedWords.push(cleanedWord);
      charBudgetLen = nextLen;
      addedFromLine += 1;

      if (collectedWords.length >= 6 || charBudgetLen >= 52) {
        break;
      }
    }

    // If the opening heading line already yielded 3+ meaningful words, stop cleanly at line end
    if (collectedWords.length >= 3 && addedFromLine > 0) {
      break;
    }
    if (collectedWords.length >= 6 || charBudgetLen >= 52) {
      break;
    }
  }

  if (collectedWords.length === 0) return null;
  const joined = collectedWords.join(' ');
  const alphaCount = joined.replace(/[^A-Za-z]/g, '').length;
  if (alphaCount < 2) return null;

  const sanitized = sanitizeSplitFileBaseName(joined, 55);
  return sanitized.length > 0 ? sanitized : null;
}

/**
 * Extracts a concise 3-to-6 word opening title snippet from a page using visual
 * top-to-bottom, left-to-right ordering from the Universal Page Data Hub, falling
 * back to OCR blocks for scanned pages without native text.
 */
export function extractFirstPageTitleSnippet(params: {
  tabId?: string | null;
  revision?: number;
  pageNumber: number;
  ocrBlocks?: OcrResultBlock[];
}): string | null {
  const { tabId, revision, pageNumber, ocrBlocks } = params;

  // 1. Try Universal Page Data Hub native text items (sorted visually top->bottom, left->right)
  if (tabId && typeof revision === 'number') {
    const pageData = getPageUniversalData(tabId, revision, pageNumber);
    if (pageData && pageData.textItems.length > 0) {
      const items = pageData.textItems
        .filter((it) => it.str && it.str.trim().length > 0)
        .sort((a, b) => a.y - b.y || a.x - b.x);

      interface RawLineGroup {
        y: number;
        maxFont: number;
        items: typeof items;
      }

      const groups: RawLineGroup[] = [];
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const fontSize = Math.max(4, it.fontSizePt || it.height || 10);
        let targetGroup: RawLineGroup | null = null;
        for (let g = groups.length - 1; g >= 0; g--) {
          const grp = groups[g];
          const tol = Math.max(4, Math.min(grp.maxFont, fontSize) * 0.55);
          if (Math.abs(it.y - grp.y) <= tol) {
            targetGroup = grp;
            break;
          }
          if (it.y - grp.y > 40) break;
        }
        if (targetGroup) {
          targetGroup.items.push(it);
          if (fontSize > targetGroup.maxFont) targetGroup.maxFont = fontSize;
        } else {
          groups.push({ y: it.y, maxFont: fontSize, items: [it] });
        }
      }

      const visualLines = groups
        .sort((a, b) => a.y - b.y)
        .map((grp) => {
          grp.items.sort((a, b) => a.x - b.x);
          let text = '';
          let prevRight = -Infinity;
          for (let k = 0; k < grp.items.length; k++) {
            const it = grp.items[k];
            const piece = it.str;
            if (text.length > 0) {
              const gap = it.x - prevRight;
              const spaceThreshold = Math.max(1.5, (it.fontSizePt || grp.maxFont) * 0.16);
              if (
                gap > spaceThreshold &&
                !text.endsWith(' ') &&
                !piece.startsWith(' ')
              ) {
                text += ' ';
              }
            }
            text += piece;
            prevRight = Math.max(prevRight, it.x + Math.max(0, it.width));
          }
          return {
            text: text.replace(/\s+/g, ' ').trim(),
            y: grp.y,
            fontSizePt: grp.maxFont,
          };
        });

      const nativeSnippet = extractMeaningfulSnippetFromVisualLines(
        visualLines,
        pageData.height
      );
      if (nativeSnippet) {
        return nativeSnippet;
      }
    }
  }

  // 2. Fallback: OCR blocks for scanned sheets without native text
  if (ocrBlocks && ocrBlocks.length > 0) {
    const pageOcr = ocrBlocks
      .filter((b) => b.pageNumber === pageNumber && b.text && b.text.trim().length > 0)
      .sort((a, b) => a.y - b.y || a.x - b.x);

    if (pageOcr.length > 0) {
      let maxExtentY = 1;
      for (let i = 0; i < pageOcr.length; i++) {
        const bottom = pageOcr[i].y + Math.max(0, pageOcr[i].height);
        if (bottom > maxExtentY) maxExtentY = bottom;
      }

      interface OcrLineGroup {
        y: number;
        maxH: number;
        blocks: OcrResultBlock[];
      }

      const ocrGroups: OcrLineGroup[] = [];
      for (let i = 0; i < pageOcr.length; i++) {
        const blk = pageOcr[i];
        const h = Math.max(maxExtentY * 0.01, blk.height || 0);
        let target: OcrLineGroup | null = null;
        for (let g = ocrGroups.length - 1; g >= 0; g--) {
          const grp = ocrGroups[g];
          const tol = Math.max(maxExtentY * 0.012, Math.min(grp.maxH, h) * 0.6);
          if (Math.abs(blk.y - grp.y) <= tol) {
            target = grp;
            break;
          }
          if (blk.y - grp.y > maxExtentY * 0.1) break;
        }
        if (target) {
          target.blocks.push(blk);
          if (h > target.maxH) target.maxH = h;
        } else {
          ocrGroups.push({ y: blk.y, maxH: h, blocks: [blk] });
        }
      }

      const ocrLines = ocrGroups
        .sort((a, b) => a.y - b.y)
        .map((grp) => {
          grp.blocks.sort((a, b) => a.x - b.x);
          const text = grp.blocks
            .map((b) => b.text.trim())
            .filter(Boolean)
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim();
          // Convert relative height roughly to point-like scale so edge check works cleanly
          const estFontPt = maxExtentY <= 1.5 ? grp.maxH * 792 : grp.maxH;
          return {
            text,
            y: grp.y,
            fontSizePt: estFontPt,
          };
        });

      return extractMeaningfulSnippetFromVisualLines(ocrLines, maxExtentY);
    }
  }

  return null;
}

function lookupSheetMeta(
  sheetMetaByPage:
    | Map<number, BlueprintSheetMeta>
    | Record<number, BlueprintSheetMeta>
    | null
    | undefined,
  pageNumber: number
): BlueprintSheetMeta | undefined {
  if (!sheetMetaByPage) return undefined;
  if (sheetMetaByPage instanceof Map) {
    return sheetMetaByPage.get(pageNumber);
  }
  return sheetMetaByPage[pageNumber];
}

export interface BuildSplitExportEntriesParams {
  groups?: SplitPageGroup[];
  pages?: number[];
  outputMode?: SplitOutputMode;
  totalPages: number;
  namingMode: SplitNamingMode;
  isBlueprintMode?: boolean;
  sourceFileName?: string;
  fillerWords?: string[];
  customBaseNameOverride?: string;
  includePageNumbersInSmartName?: boolean;
  sheetMetaByPage?:
    | Map<number, BlueprintSheetMeta>
    | Record<number, BlueprintSheetMeta>
    | null;
  tabId?: string | null;
  revision?: number;
  ocrBlocks?: OcrResultBlock[];
  customNamesByKey?: Record<string, string>;
}

export function buildSplitExportEntries(
  params: BuildSplitExportEntriesParams
): SplitExportEntry[] {
  const {
    groups: rawGroups,
    pages: legacyPages,
    outputMode = 'per-page',
    totalPages,
    namingMode,
    isBlueprintMode = false,
    sourceFileName = 'Document.pdf',
    fillerWords = DEFAULT_SPLIT_FILLER_WORDS,
    customBaseNameOverride,
    includePageNumbersInSmartName = false,
    sheetMetaByPage,
    tabId,
    revision,
    ocrBlocks,
    customNamesByKey,
  } = params;

  const groups: SplitPageGroup[] =
    rawGroups && rawGroups.length > 0
      ? rawGroups
      : (legacyPages || []).map((p, idx) => ({
          id: `p-${p}-${idx}`,
          pages: [p],
          rawToken: String(p),
          isRange: false,
        }));

  if (groups.length === 0) return [];

  const padWidth = Math.max(3, String(Math.max(1, totalPages)).length);
  const sanitizedOverride =
    typeof customBaseNameOverride === 'string'
      ? sanitizeSplitFileBaseName(customBaseNameOverride.replace(/\.pdf$/i, ''), 80)
      : '';
  const cleanedBase =
    sanitizedOverride.length > 0
      ? sanitizedOverride
      : cleanSourceBaseName(sourceFileName, fillerWords);

  interface DraftEntry {
    entryKey: string;
    pageNumber: number;
    pages: number[];
    pageTag: string;
    pageLabel: string;
    candidateBase: string;
    isCustomEdited: boolean;
    needsReview: boolean;
    reviewReason: SplitReviewReason;
    canResolveCollisionWithPageTag: boolean;
  }

  const drafts: DraftEntry[] = [];
  const baseCounts = new Map<string, number>();

  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];
    if (!group.pages || group.pages.length === 0) continue;

    const entryKey = group.id;
    const pages = group.pages;
    const firstPage = pages[0];
    const lastPage = pages[pages.length - 1];
    const pageTag = formatPageTag(pages);
    const pageLabel = formatPageLabel(pages);
    const paddedPage = String(firstPage).padStart(padWidth, '0');

    const rawCustom = customNamesByKey?.[entryKey];
    const strippedCustom =
      typeof rawCustom === 'string' ? rawCustom.replace(/\.pdf$/i, '') : '';
    const sanitizedCustom = sanitizeSplitFileBaseName(strippedCustom, 140);

    let candidateBase = '';
    let isCustomEdited = false;
    let needsReview = false;
    let reviewReason: SplitReviewReason = null;
    let canResolveCollisionWithPageTag = false;

    if (sanitizedCustom.length > 0) {
      candidateBase = sanitizedCustom;
      isCustomEdited = true;
    } else if (namingMode === 'smart') {
      const snippet = extractFirstPageTitleSnippet({
        tabId,
        revision,
        pageNumber: firstPage,
        ocrBlocks,
      });

      if (snippet) {
        candidateBase = includePageNumbersInSmartName
          ? sanitizeSplitFileBaseName(`${cleanedBase} - ${snippet} - ${pageTag}`, 140)
          : sanitizeSplitFileBaseName(`${cleanedBase} - ${snippet}`, 140);
        canResolveCollisionWithPageTag = !includePageNumbersInSmartName;
      } else {
        candidateBase = sanitizeSplitFileBaseName(`${cleanedBase} - ${pageTag}`, 140);
        needsReview = true;
        reviewReason = 'untitled';
      }
    } else if (isBlueprintMode && outputMode === 'per-group') {
      if (pages.length === 1) {
        const meta = lookupSheetMeta(sheetMetaByPage, firstPage);
        const cleanSheetNum = sanitizeSplitFileBaseName(meta?.sheetNumber ?? '', 40);
        const cleanDescription = sanitizeSplitFileBaseName(
          meta?.description ??
            (meta as { sheetTitle?: string | null } | undefined)?.sheetTitle ??
            '',
          85
        );

        let baseWithSheet = '';
        if (cleanSheetNum && cleanDescription) {
          baseWithSheet = `${cleanedBase} ${cleanSheetNum} - ${cleanDescription}`;
        } else if (cleanSheetNum) {
          baseWithSheet = `${cleanedBase} ${cleanSheetNum}`;
        } else if (cleanDescription) {
          baseWithSheet = `${cleanedBase} ${cleanDescription}`;
        }

        if (baseWithSheet) {
          candidateBase = includePageNumbersInSmartName
            ? sanitizeSplitFileBaseName(`${baseWithSheet} - ${pageTag}`, 140)
            : sanitizeSplitFileBaseName(baseWithSheet, 140);
          canResolveCollisionWithPageTag = !includePageNumbersInSmartName;
        } else {
          candidateBase = sanitizeSplitFileBaseName(`${cleanedBase} - ${pageTag}`, 140);
          needsReview = true;
          reviewReason = 'untitled';
        }
      } else {
        const firstMeta = lookupSheetMeta(sheetMetaByPage, firstPage);
        const lastMeta = lookupSheetMeta(sheetMetaByPage, lastPage);
        const firstSheet = sanitizeSplitFileBaseName(firstMeta?.sheetNumber ?? '', 40);
        const lastSheet = sanitizeSplitFileBaseName(lastMeta?.sheetNumber ?? '', 40);

        if (firstSheet && lastSheet) {
          const baseRange = `${cleanedBase} ${firstSheet} - ${lastSheet}`;
          candidateBase = includePageNumbersInSmartName
            ? sanitizeSplitFileBaseName(`${baseRange} - ${pageTag}`, 140)
            : sanitizeSplitFileBaseName(baseRange, 140);
          canResolveCollisionWithPageTag = !includePageNumbersInSmartName;
        } else {
          candidateBase = sanitizeSplitFileBaseName(`${cleanedBase} - ${pageTag}`, 140);
          if (!firstSheet && !lastSheet) {
            needsReview = true;
            reviewReason = 'untitled';
          }
        }
      }
    } else {
      // Blueprint Mode per-page (or page-order / sheet-number fallback)
      const meta = lookupSheetMeta(sheetMetaByPage, firstPage);
      const rawSheetNum = meta?.sheetNumber ?? '';
      const rawDescription =
        meta?.description ??
        (meta as { sheetTitle?: string | null } | undefined)?.sheetTitle ??
        '';
      const cleanSheetNum = sanitizeSplitFileBaseName(rawSheetNum, 40);
      const cleanDescription = sanitizeSplitFileBaseName(rawDescription, 90);

      let sheetPart = '';
      if (cleanSheetNum && cleanDescription) {
        sheetPart = `${cleanSheetNum} - ${cleanDescription}`;
      } else if (cleanSheetNum) {
        sheetPart = cleanSheetNum;
      } else if (cleanDescription) {
        sheetPart = cleanDescription;
      }

      if (sheetPart) {
        candidateBase =
          namingMode === 'page-order'
            ? sanitizeSplitFileBaseName(`${paddedPage} - ${sheetPart}`, 140)
            : sanitizeSplitFileBaseName(sheetPart, 140);
      }

      if (!candidateBase) {
        candidateBase =
          pages.length > 1
            ? sanitizeSplitFileBaseName(`${cleanedBase} - ${pageTag}`, 140)
            : `Page ${paddedPage}`;
        needsReview = true;
        reviewReason = 'untitled';
      }
    }

    if (!candidateBase) {
      candidateBase = `${cleanedBase} - ${pageTag}`;
      needsReview = true;
      reviewReason = 'untitled';
    }

    const lowerKey = candidateBase.toLowerCase();
    baseCounts.set(lowerKey, (baseCounts.get(lowerKey) || 0) + 1);

    drafts.push({
      entryKey,
      pageNumber: firstPage,
      pages,
      pageTag,
      pageLabel,
      candidateBase,
      isCustomEdited,
      needsReview,
      reviewReason,
      canResolveCollisionWithPageTag,
    });
  }

  // Pass 2: Smart collision resolution (append pageTag first when smart/group headings collide, then (2), (3)...)
  const usedLower = new Set<string>();
  const results: SplitExportEntry[] = [];

  for (let i = 0; i < drafts.length; i++) {
    const draft = drafts[i];
    let resolvedBase = draft.candidateBase;
    let needsReview = draft.needsReview;
    let reviewReason = draft.reviewReason;

    if (
      (baseCounts.get(draft.candidateBase.toLowerCase()) || 0) > 1 &&
      draft.canResolveCollisionWithPageTag
    ) {
      resolvedBase = sanitizeSplitFileBaseName(
        `${draft.candidateBase} - ${draft.pageTag}`,
        140
      );
    }

    if (usedLower.has(resolvedBase.toLowerCase())) {
      let suffix = 2;
      while (usedLower.has(`${resolvedBase} (${suffix})`.toLowerCase())) {
        suffix += 1;
      }
      resolvedBase = `${resolvedBase} (${suffix})`;
      needsReview = true;
      reviewReason = 'duplicate';
    }
    usedLower.add(resolvedBase.toLowerCase());

    results.push({
      entryKey: draft.entryKey,
      pageNumber: draft.pageNumber,
      pages: draft.pages,
      pageLabel: draft.pageLabel,
      baseName: resolvedBase,
      fileName: `${resolvedBase}.pdf`,
      isCustomEdited: draft.isCustomEdited,
      needsReview,
      reviewReason,
    });
  }

  return results;
}

export interface BuildSmartExtractFilenameParams {
  pages: number[];
  totalPages: number;
  isBlueprintMode?: boolean;
  sourceFileName?: string;
  fillerWords?: string[];
  sheetMetaByPage?:
    | Map<number, BlueprintSheetMeta>
    | Record<number, BlueprintSheetMeta>
    | null;
  tabId?: string | null;
  revision?: number;
  ocrBlocks?: OcrResultBlock[];
}

/**
 * Generates a smart filename for single-file Extract Pages exports by wrapping
 * `buildSplitExportEntries` with a single `SplitPageGroup` (`outputMode: 'per-group'`).
 */
export function buildSmartExtractFilename(
  params: BuildSmartExtractFilenameParams
): string {
  const {
    pages,
    totalPages,
    isBlueprintMode = false,
    sourceFileName = 'Document.pdf',
    fillerWords = loadSavedSplitFillerWords(),
    sheetMetaByPage,
    tabId,
    revision,
    ocrBlocks,
  } = params;

  const normalizedPages = Array.from(
    new Set(
      pages
        .filter((p) => typeof p === 'number' && Number.isFinite(p) && p >= 1)
        .map((p) => Math.floor(p))
    )
  ).sort((a, b) => a - b);

  const pageTag = formatPageTag(normalizedPages);
  const cleanedBase = cleanSourceBaseName(sourceFileName, fillerWords);

  if (normalizedPages.length === 0) {
    return `${cleanedBase} - ${pageTag}.pdf`;
  }

  const group: SplitPageGroup = {
    id: `extract-${normalizedPages.join('-')}`,
    pages: normalizedPages,
    rawToken: formatCompactPageList(normalizedPages),
    isRange: normalizedPages.length > 1,
  };

  const entries = buildSplitExportEntries({
    groups: [group],
    outputMode: 'per-group',
    totalPages: Math.max(1, totalPages),
    namingMode: isBlueprintMode ? 'page-order' : 'smart',
    isBlueprintMode,
    sourceFileName,
    fillerWords,
    sheetMetaByPage,
    tabId,
    revision,
    ocrBlocks,
  });

  return entries[0]?.fileName || `${cleanedBase} - ${pageTag}.pdf`;
}

// ---------------------------------------------------------------------------
// Zero-Dependency Store-Mode (Uncompressed + CRC32) ZIP Fallback Builder
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function getDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);
  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

function buildStoreZipBlob(files: Array<{ fileName: string; bytes: Uint8Array }>): Blob {
  const encoder = new TextEncoder();
  const now = new Date();
  const { dosTime, dosDate } = getDosDateTime(now);

  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const nameBytes = encoder.encode(file.fileName);
    const data = file.bytes;
    const crc = computeCrc32(data);
    const size = data.byteLength;

    // Local File Header (30 bytes + filename)
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const ldv = new DataView(localHeader.buffer);
    ldv.setUint32(0, 0x04034b50, true); // signature
    ldv.setUint16(4, 20, true); // version needed (2.0)
    ldv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    ldv.setUint16(8, 0, true); // compression method: 0 = store
    ldv.setUint16(10, dosTime, true);
    ldv.setUint16(12, dosDate, true);
    ldv.setUint32(14, crc, true);
    ldv.setUint32(18, size, true);
    ldv.setUint32(22, size, true);
    ldv.setUint16(26, nameBytes.length, true);
    ldv.setUint16(28, 0, true); // extra length
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, data);

    // Central Directory Header (46 bytes + filename)
    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(centralHeader.buffer);
    cdv.setUint32(0, 0x02014b50, true); // signature
    cdv.setUint16(4, 20, true); // version made by
    cdv.setUint16(6, 20, true); // version needed
    cdv.setUint16(8, 0x0800, true); // UTF-8 filename flag
    cdv.setUint16(10, 0, true); // method: store
    cdv.setUint16(12, dosTime, true);
    cdv.setUint16(14, dosDate, true);
    cdv.setUint32(16, crc, true);
    cdv.setUint32(20, size, true);
    cdv.setUint32(24, size, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint16(30, 0, true); // extra length
    cdv.setUint16(32, 0, true); // comment length
    cdv.setUint16(34, 0, true); // disk number
    cdv.setUint16(36, 0, true); // internal attrs
    cdv.setUint32(38, 0, true); // external attrs
    cdv.setUint32(42, offset, true); // local header offset
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.byteLength + size;
  }

  let centralSize = 0;
  for (let i = 0; i < centralParts.length; i++) {
    centralSize += centralParts[i].byteLength;
  }

  // End of Central Directory Record (22 bytes)
  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(4, 0, true);
  edv.setUint16(6, 0, true);
  edv.setUint16(8, files.length, true);
  edv.setUint16(10, files.length, true);
  edv.setUint32(12, centralSize, true);
  edv.setUint32(16, offset, true);
  edv.setUint16(20, 0, true);

  const blobParts: BlobPart[] = [...localParts, ...centralParts, eocd].map((chunk) =>
    chunk.buffer instanceof ArrayBuffer
      ? (chunk as Uint8Array<ArrayBuffer>)
      : new Uint8Array(chunk)
  );

  return new Blob(blobParts, {
    type: 'application/zip',
  });
}

function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function deriveParentDirectory(filePath?: string | null): string | undefined {
  if (!filePath) return undefined;
  const trimmed = filePath.trim();
  if (!trimmed) return undefined;
  const lastSlash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  if (lastSlash <= 0) return undefined;
  return trimmed.slice(0, lastSlash);
}

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, 0);
  });
}

// ---------------------------------------------------------------------------
// Single/Multi-Page PDF Builder & Destination Folder / ZIP Writer
// ---------------------------------------------------------------------------

export interface ExportIndividualPdfsParams {
  workingPdfBytes: Uint8Array;
  originalRawPdfBytes?: Uint8Array | null;
  sourceFilePath?: string | null;
  sourceFileName: string;
  entries: SplitExportEntry[];
  includeMarkups: boolean;
  annotations: PdfAnnotation[];
  ocrBlocks: OcrResultBlock[];
  ocrPageMeta?: Record<number, OcrPageState>;
  detectedLinesByPage?: Record<number, VectorLineSnapTarget[]>;
  pageDimensions: Record<number, PageDimension>;
  distanceScale: DistanceScale;
  measureSettings: MeasureSettings;
  signal?: AbortSignal;
  onProgress?: (progress: SplitExportProgress) => void;
}

export async function exportIndividualPdfs(
  params: ExportIndividualPdfsParams
): Promise<SplitExportResult> {
  const {
    workingPdfBytes,
    originalRawPdfBytes,
    sourceFilePath,
    sourceFileName,
    entries,
    includeMarkups,
    annotations,
    ocrBlocks,
    ocrPageMeta,
    detectedLinesByPage,
    pageDimensions,
    distanceScale,
    measureSettings,
    signal,
    onProgress,
  } = params;

  if (entries.length === 0) {
    return { cancelled: false, exportedCount: 0, mode: 'none' };
  }

  const win = typeof window !== 'undefined' ? (window as WindowWithSplitExport) : null;
  const tauriBridge = win?.__HEZPDF_TAURI__;

  // Pre-index page annotations and OCR blocks for O(1) lookup across large blueprint sets
  const annotationsByPage = new Map<number, PdfAnnotation[]>();
  for (let i = 0; i < annotations.length; i++) {
    const ann = annotations[i];
    let list = annotationsByPage.get(ann.pageNumber);
    if (!list) {
      list = [];
      annotationsByPage.set(ann.pageNumber, list);
    }
    list.push(ann);
  }

  const ocrBlocksByPage = new Map<number, OcrResultBlock[]>();
  for (let i = 0; i < ocrBlocks.length; i++) {
    const blk = ocrBlocks[i];
    let list = ocrBlocksByPage.get(blk.pageNumber);
    if (!list) {
      list = [];
      ocrBlocksByPage.set(blk.pageNumber, list);
    }
    list.push(blk);
  }

  const runLoopWithWriter = async (
    writeFile: (fileName: string, bytes: Uint8Array) => Promise<void>
  ): Promise<{ cancelled: boolean; exportedCount: number }> => {
    // Load working PDF once for fast page copying; fall back to extractPdfPages if encrypted/malformed
    let workingDoc: PDFDocument | null = null;
    try {
      const candidate = await PDFDocument.load(workingPdfBytes, {
        ignoreEncryption: false,
        throwOnInvalidObject: false,
        updateMetadata: false,
      });
      if (!candidate.isEncrypted && candidate.getPageCount() > 0) {
        workingDoc = candidate;
      }
    } catch {
      workingDoc = null;
    }

    // Load originalRawPdfBytes once when available & distinct, verifying identical page count
    let rawDoc: PDFDocument | null = null;
    let rawPageCountMatches = false;
    if (originalRawPdfBytes && originalRawPdfBytes !== workingPdfBytes) {
      try {
        const candidateRaw = await PDFDocument.load(originalRawPdfBytes, {
          ignoreEncryption: false,
          throwOnInvalidObject: false,
          updateMetadata: false,
        });
        if (!candidateRaw.isEncrypted && candidateRaw.getPageCount() > 0) {
          if (workingDoc) {
            rawPageCountMatches = candidateRaw.getPageCount() === workingDoc.getPageCount();
          } else {
            rawPageCountMatches = true;
          }
          if (rawPageCountMatches) {
            rawDoc = candidateRaw;
          }
        }
      } catch {
        rawDoc = null;
        rawPageCountMatches = false;
      }
    }

    const extractPagesFromDoc = async (
      doc: PDFDocument | null,
      fallbackBytes: Uint8Array,
      pages: number[]
    ): Promise<Uint8Array> => {
      const allValid =
        doc !== null &&
        pages.length > 0 &&
        pages.every((p) => p >= 1 && p <= doc.getPageCount());
      if (doc && allValid) {
        const outDoc = await PDFDocument.create({ updateMetadata: false });
        const copiedPages = await outDoc.copyPages(
          doc,
          pages.map((p) => p - 1)
        );
        for (let i = 0; i < copiedPages.length; i++) {
          outDoc.addPage(copiedPages[i]);
        }
        return outDoc.save({ useObjectStreams: false, updateFieldAppearances: false });
      }
      return extractPdfPages(fallbackBytes, pages);
    };

    let exportedCount = 0;

    for (let idx = 0; idx < entries.length; idx++) {
      if (signal?.aborted) {
        return { cancelled: true, exportedCount };
      }

      const entry = entries[idx];
      const entryPages =
        entry.pages && entry.pages.length > 0 ? entry.pages : [entry.pageNumber];

      onProgress?.({
        current: idx + 1,
        total: entries.length,
        fileName: entry.fileName,
        pageNumber: entryPages[0],
      });

      const canUseRaw = Boolean(
        rawDoc &&
          rawPageCountMatches &&
          entryPages.every((p) => p >= 1 && p <= rawDoc.getPageCount())
      );

      let outBytes: Uint8Array;

      if (!includeMarkups) {
        // Export clean, unmarked pages from originalRawPdfBytes when page count matches, else workingPdfBytes
        if (canUseRaw) {
          outBytes = await extractPagesFromDoc(
            rawDoc,
            originalRawPdfBytes || workingPdfBytes,
            entryPages
          );
        } else {
          outBytes = await extractPagesFromDoc(workingDoc, workingPdfBytes, entryPages);
        }
      } else {
        const groupWorkingBytes = await extractPagesFromDoc(
          workingDoc,
          workingPdfBytes,
          entryPages
        );

        const remappedAnnots: PdfAnnotation[] = [];
        const remappedOcrBlocks: OcrResultBlock[] = [];
        const remappedOcrMeta: Record<number, OcrPageState> = {};
        const remappedDetectedLines: Record<number, VectorLineSnapTarget[]> = {};
        const remappedDims: Record<number, PageDimension> = {};
        const seenAnnotIds = new Set<string>();
        const seenOcrIds = new Set<string>();
        let hasOcrMeta = false;
        let hasDetectedLines = false;

        entryPages.forEach((origP, pageIdx) => {
          const newPage = pageIdx + 1;

          const pageAnnots = annotationsByPage.get(origP);
          if (pageAnnots && pageAnnots.length > 0) {
            for (let aIdx = 0; aIdx < pageAnnots.length; aIdx++) {
              const ann = pageAnnots[aIdx];
              const nextId = seenAnnotIds.has(ann.id) ? `${ann.id}__p${newPage}` : ann.id;
              seenAnnotIds.add(nextId);
              remappedAnnots.push({
                ...ann,
                id: nextId,
                pageNumber: newPage,
              });
            }
          }

          const pageOcr = ocrBlocksByPage.get(origP);
          if (pageOcr && pageOcr.length > 0) {
            for (let bIdx = 0; bIdx < pageOcr.length; bIdx++) {
              const blk = pageOcr[bIdx];
              const nextId = seenOcrIds.has(blk.id) ? `${blk.id}__p${newPage}` : blk.id;
              seenOcrIds.add(nextId);
              remappedOcrBlocks.push({
                ...blk,
                id: nextId,
                pageNumber: newPage,
              });
            }
          }

          const pageOcrState = ocrPageMeta?.[origP];
          if (pageOcrState) {
            remappedOcrMeta[newPage] = { ...pageOcrState };
            hasOcrMeta = true;
          }

          const pageLines = detectedLinesByPage?.[origP];
          if (pageLines && pageLines.length > 0) {
            remappedDetectedLines[newPage] = pageLines;
            hasDetectedLines = true;
          }

          const dim = pageDimensions[origP];
          if (dim) {
            remappedDims[newPage] = { ...dim };
          }
        });

        const hasGroupMetadata =
          remappedAnnots.length > 0 ||
          remappedOcrBlocks.length > 0 ||
          hasOcrMeta ||
          hasDetectedLines;

        if (!hasGroupMetadata) {
          outBytes = groupWorkingBytes;
        } else {
          const groupRawBytes = canUseRaw
            ? await extractPagesFromDoc(
                rawDoc,
                originalRawPdfBytes || workingPdfBytes,
                entryPages
              )
            : groupWorkingBytes;

          outBytes = await exportPdfWithHezProject({
            originalRawPdfBytes: groupRawBytes,
            workingPdfBytes: groupWorkingBytes,
            fileName: entry.fileName,
            annotations: remappedAnnots,
            ocrBlocks: remappedOcrBlocks,
            ocrPageMeta: hasOcrMeta ? remappedOcrMeta : undefined,
            detectedLinesByPage: hasDetectedLines ? remappedDetectedLines : undefined,
            userModifications: {
              currentPage: 1,
              scale: 1,
              fitMode: 'fit-page',
              zoomMode: 'fit-page',
              scrollLeft: 0,
              scrollTop: 0,
              pageDimensions: remappedDims,
              distanceScale: { ...distanceScale },
              measureSettings: { ...measureSettings },
              modifiedAt: Date.now(),
            },
          });
        }
      }

      if (signal?.aborted) {
        return { cancelled: true, exportedCount };
      }

      await writeFile(entry.fileName, outBytes);
      exportedCount += 1;

      // Yield occasionally so the progress bar and Cancel button stay responsive across 100+ outputs
      await yieldToMainThread();
    }

    return { cancelled: false, exportedCount };
  };

  // 1. Tauri-ready native folder picker & writer adapter
  if (typeof tauriBridge?.pickAndWriteSplitPdfs === 'function') {
    const defaultDir = deriveParentDirectory(sourceFilePath);
    const tauriRes = await tauriBridge.pickAndWriteSplitPdfs({
      defaultDir,
      totalFiles: entries.length,
      generateFiles: runLoopWithWriter,
    });
    return {
      cancelled: Boolean(tauriRes.cancelled),
      exportedCount: tauriRes.exportedCount ?? 0,
      mode: 'tauri',
      folderName: tauriRes.folderName,
    };
  }

  // 2. Chrome / Brave / Edge File System Access API (direct folder write, NO subfolder created)
  let dirHandle: BrowserDirectoryHandle | null = null;
  let fellBackToZipFromIframe = false;
  if (typeof win?.showDirectoryPicker === 'function') {
    try {
      dirHandle = await win.showDirectoryPicker({ mode: 'readwrite' });
    } catch (err: unknown) {
      const errName =
        err && typeof err === 'object' && 'name' in err
          ? String((err as { name?: unknown }).name)
          : '';
      const errMsg =
        err instanceof Error
          ? err.message
          : err && typeof err === 'object' && 'message' in err
          ? String((err as { message?: unknown }).message)
          : '';
      if (errName === 'AbortError') {
        return { cancelled: true, exportedCount: 0, mode: 'directory' };
      }
      if (
        errName === 'SecurityError' ||
        errName === 'NotAllowedError' ||
        /cross[- ]?origin\s+sub\s*frames?/i.test(errMsg)
      ) {
        dirHandle = null;
        fellBackToZipFromIframe = true;
      } else {
        throw err;
      }
    }
  }

  if (dirHandle) {
    const activeDirHandle = dirHandle;
    const loopRes = await runLoopWithWriter(async (fileName, bytes) => {
      const fileHandle = await activeDirHandle.getFileHandle(fileName, { create: true });
      const writable = await fileHandle.createWritable();
      try {
        await writable.write(bytes);
      } finally {
        await writable.close();
      }
    });

    return {
      cancelled: loopRes.cancelled,
      exportedCount: loopRes.exportedCount,
      mode: 'directory',
      folderName: activeDirHandle.name,
    };
  }

  // 3. Firefox / Safari / cross-origin iframe fallback: pure-TS store-mode ZIP download
  const zipFallbackReason: 'iframe-blocked' | 'unsupported-browser' =
    fellBackToZipFromIframe || isLikelyCrossOriginIframe()
      ? 'iframe-blocked'
      : 'unsupported-browser';

  const collectedFiles: Array<{ fileName: string; bytes: Uint8Array }> = [];
  const loopRes = await runLoopWithWriter(async (fileName, bytes) => {
    collectedFiles.push({ fileName, bytes });
  });

  if (loopRes.cancelled || collectedFiles.length === 0) {
    return {
      cancelled: true,
      exportedCount: 0,
      mode: 'zip',
      usedZipFallback: true,
      zipFallbackReason,
    };
  }

  const rawBase = sourceFileName.replace(/\.pdf$/i, '') || 'Document';
  const cleanZipBase = sanitizeSplitFileBaseName(rawBase, 80) || 'Document';
  const zipFileName = `${cleanZipBase}_split_pdfs.zip`;
  const zipBlob = buildStoreZipBlob(collectedFiles);
  triggerBlobDownload(zipBlob, zipFileName);

  return {
    cancelled: false,
    exportedCount: collectedFiles.length,
    mode: 'zip',
    zipFileName,
    usedZipFallback: true,
    zipFallbackReason,
  };
}
