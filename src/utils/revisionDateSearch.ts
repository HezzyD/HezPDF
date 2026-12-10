import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { OcrResultBlock } from '../types/pdf';
import {
  getBlueprintSidebarCropFraction,
  getCachedBlueprintSheetNumberBox,
  type TitleBlockRegionBox,
} from './blueprintSheetIndex';
import {
  buildPageUniversalData,
  fetchPageUniversalDataViaDesktop,
  getPageUniversalData,
  type PageUniversalData,
  type UniversalTextItem,
} from './pageDataHub';
import { ensurePdfJsDoc } from './pdfJsLazyLoader';

/**
 * Strict priority order for locating the Revision / Issue Date block in blueprint title blocks.
 */
export const REV_DATE_SEARCH_KEYWORDS = [
  'revision',
  'rev',
  'issue',
  'issuance',
  'date',
] as const;

export type RevDateKeyword = (typeof REV_DATE_SEARCH_KEYWORDS)[number];

export interface RevDateSearchRegion {
  /** Normalized [0..1] left bound of the search column */
  sheetBoxLeft: number;
  /** Normalized [0..1] right bound of the search column */
  sheetBoxRight: number;
  /** Normalized [0..1] top of sheetNumberBox (search strictly ABOVE this up to y = 0) */
  sheetBoxTop: number;
  /** Normalized sheetNumberBox rect (if cached), excluded from matches */
  sheetNumberBoxNorm: {
    left: number;
    top: number;
    right: number;
    bottom: number;
  } | null;
  /** Width of the sheet-number preview / title-block column in PDF points */
  columnWidthPt: number;
  /** Raw cached sheetNumberBox if present */
  sheetNumberBox: TitleBlockRegionBox | null;
}

export interface RevDateKeywordMatch {
  keyword: RevDateKeyword;
  priorityIndex: number;
  matchedText: string;
  source: 'native' | 'ocr';
  /** Normalized [0..1] bounding box (top-left origin) */
  x: number;
  y: number;
  width: number;
  height: number;
  /** True when the matched text box is horizontal (widthPt >= heightPt) */
  isHorizontal: boolean;
  /** True if matched on a clean word boundary */
  wordBoundary: boolean;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

/**
 * Resolves the title-block search column `[sheetBoxLeft, sheetBoxRight]` and vertical ceiling
 * `sheetBoxTop` by piggybacking on `sheetNumberBox` when cached, or falling back to
 * `PagesFloatingPanel`'s bottom-right sheet-number preview column bounds.
 */
export function resolveTitleBlockSearchRegion(
  tabId: string,
  revision: number,
  pageNumber: number,
  pageW: number,
  pageH: number
): RevDateSearchRegion {
  const safeW = Math.max(1, pageW);
  const safeH = Math.max(1, pageH);

  const cropWFrac = getBlueprintSidebarCropFraction(tabId, revision, safeW, safeH);
  const fallbackCropWPt = Math.min(safeW, Math.max(1, safeW * cropWFrac));
  const fallbackCropHPt = Math.min(safeH, Math.max(1, fallbackCropWPt * 0.75));

  const { sheetNumberBox, sidebarLeftPt } = getCachedBlueprintSheetNumberBox(
    tabId,
    revision,
    pageNumber,
    safeW,
    safeH
  );

  if (sheetNumberBox && sheetNumberBox.wPt > 1 && sheetNumberBox.hPt > 1) {
    const sbLeftPt = Math.max(0, sheetNumberBox.xPt);
    const sbRightPt = Math.min(safeW, sheetNumberBox.xPt + sheetNumberBox.wPt);
    const sbTopPt = Math.max(0, sheetNumberBox.yPt);
    const sbBottomPt = Math.min(safeH, sheetNumberBox.yPt + sheetNumberBox.hPt);

    let colLeftPt: number;
    let colRightPt: number;

    // When sheetNumberBox resides in the standard right-edge title-block column,
    // use the full column width [min(sheetNumberBox.x, sidebarLeftPt), pageW] so
    // left-aligned "REVISION" / "REV" / "DATE" headers directly above sheetNumberBox are included.
    if (sbLeftPt >= sidebarLeftPt - 24) {
      colLeftPt = Math.max(0, Math.min(sbLeftPt, sidebarLeftPt));
      colRightPt = safeW;
    } else {
      const targetColW = Math.max(sheetNumberBox.wPt * 1.4, fallbackCropWPt);
      const centerPt = (sbLeftPt + sbRightPt) * 0.5;
      colLeftPt = Math.max(0, centerPt - targetColW * 0.5);
      colRightPt = Math.min(safeW, colLeftPt + targetColW);
      if (colRightPt - colLeftPt < targetColW) {
        colLeftPt = Math.max(0, colRightPt - targetColW);
      }
    }

    const sheetBoxLeft = clamp01(colLeftPt / safeW);
    const sheetBoxRight = clamp01(Math.max(colLeftPt + 4, colRightPt) / safeW);
    const sheetBoxTop = clamp01(sbTopPt / safeH);

    return {
      sheetBoxLeft,
      sheetBoxRight,
      sheetBoxTop: Math.max(0.05, sheetBoxTop),
      sheetNumberBoxNorm: {
        left: clamp01(sbLeftPt / safeW),
        top: clamp01(sbTopPt / safeH),
        right: clamp01(sbRightPt / safeW),
        bottom: clamp01(sbBottomPt / safeH),
      },
      columnWidthPt: Math.max(1, colRightPt - colLeftPt),
      sheetNumberBox,
    };
  }

  // Fallback: bottom-right sheet-number preview column bounds matching PagesFloatingPanel
  const sheetBoxLeft = clamp01((safeW - fallbackCropWPt) / safeW);
  const sheetBoxRight = 1;
  const sheetBoxTop = Math.max(0.05, clamp01((safeH - fallbackCropHPt) / safeH));

  return {
    sheetBoxLeft,
    sheetBoxRight,
    sheetBoxTop,
    sheetNumberBoxNorm: null,
    columnWidthPt: fallbackCropWPt,
    sheetNumberBox: null,
  };
}

interface KeywordHitSpec {
  keyword: RevDateKeyword;
  priorityIndex: number;
  wordBoundary: boolean;
}

const KEYWORD_WORD_BOUNDARY_RE: Record<RevDateKeyword, RegExp> = {
  revision: /\brevision/i,
  rev: /\brev(?:\b|\.|\d|s\b|[:#\-/])/i,
  issue: /\bissue/i,
  issuance: /\bissuance/i,
  date: /\bdate\b|\bdates\b|\bdated\b|\bdate[:.#\-/]/i,
};

function matchPriorityKeyword(rawText: string): KeywordHitSpec | null {
  const text = rawText.trim();
  if (!text) return null;
  const lower = text.toLowerCase();

  for (let i = 0; i < REV_DATE_SEARCH_KEYWORDS.length; i++) {
    const kw = REV_DATE_SEARCH_KEYWORDS[i];
    if (KEYWORD_WORD_BOUNDARY_RE[kw].test(text)) {
      return { keyword: kw, priorityIndex: i, wordBoundary: true };
    }
    // For "rev", avoid false positives inside unrelated words like "prevent" or "preview"
    if (kw === 'rev') {
      if (/\brev[.\s:#\-/\d]*/i.test(text) && !/[a-z]rev/i.test(text)) {
        return { keyword: kw, priorityIndex: i, wordBoundary: false };
      }
      continue;
    }
    if (lower.includes(kw)) {
      return { keyword: kw, priorityIndex: i, wordBoundary: false };
    }
  }
  return null;
}

function isBoxInsideSearchColumnAndAboveSheetBox(
  box: { x: number; y: number; width: number; height: number },
  region: RevDateSearchRegion
): boolean {
  const bLeft = box.x;
  const bRight = box.x + Math.max(0.001, box.width);
  const bTop = box.y;
  const bBottom = box.y + Math.max(0.001, box.height);
  const cx = (bLeft + bRight) * 0.5;
  const cy = (bTop + bBottom) * 0.5;

  // Must overlap horizontally with [sheetBoxLeft, sheetBoxRight]
  const horizOverlap = Math.min(bRight, region.sheetBoxRight) - Math.max(bLeft, region.sheetBoxLeft);
  const minWidth = Math.max(0.0005, bRight - bLeft);
  const insideX =
    (cx >= region.sheetBoxLeft - 0.005 && cx <= region.sheetBoxRight + 0.005) ||
    horizOverlap / minWidth >= 0.35;
  if (!insideX) return false;

  // Must be strictly ABOVE sheetBoxTop up to y = 0
  if (cy >= region.sheetBoxTop || bTop >= region.sheetBoxTop) return false;
  if (bBottom > region.sheetBoxTop + 0.006) return false;

  // Explicitly exclude sheetNumberBox itself
  const sb = region.sheetNumberBoxNorm;
  if (sb) {
    const ox = Math.min(bRight, sb.right) - Math.max(bLeft, sb.left);
    const oy = Math.min(bBottom, sb.bottom) - Math.max(bTop, sb.top);
    if (ox > 0 && oy > 0) {
      return false;
    }
  }

  return true;
}

function compareMatches(a: RevDateKeywordMatch, b: RevDateKeywordMatch): number {
  // 1. Strict keyword priority: revision > rev > issue > issuance > date
  if (a.priorityIndex !== b.priorityIndex) {
    return a.priorityIndex - b.priorityIndex;
  }
  // 2. Prefer clean word-boundary matches over loose substrings
  if (a.wordBoundary !== b.wordBoundary) {
    return a.wordBoundary ? -1 : 1;
  }
  // 3. Prefer native text over OCR when tied on exact same priority
  if (a.source !== b.source) {
    return a.source === 'native' ? -1 : 1;
  }
  // 4. Prefer topmost header match (smallest y) so the full table below is visible
  if (Math.abs(a.y - b.y) > 0.005) {
    return a.y - b.y;
  }
  return a.x - b.x;
}

/**
 * Searches cached `OcrResultBlock[]` on a page strictly within `[sheetBoxLeft, sheetBoxRight] x [0, sheetBoxTop)`.
 * Does not modify any Ctrl+F state.
 */
export function searchRevisionKeywordsInOcrBlocks(
  pageBlocks: readonly OcrResultBlock[],
  region: RevDateSearchRegion,
  pageW: number,
  pageH: number
): RevDateKeywordMatch | null {
  if (!pageBlocks || pageBlocks.length === 0) return null;
  const safeW = Math.max(1, pageW);
  const safeH = Math.max(1, pageH);

  const inRegion = pageBlocks.filter((b) =>
    isBoxInsideSearchColumnAndAboveSheetBox(
      { x: b.x, y: b.y, width: b.width, height: b.height },
      region
    )
  );
  if (inRegion.length === 0) return null;

  const candidates: RevDateKeywordMatch[] = [];

  for (let i = 0; i < inRegion.length; i++) {
    const b = inRegion[i];
    const hit = matchPriorityKeyword(b.text);
    if (!hit) continue;

    const wPt = b.width * safeW;
    const hPt = b.height * safeH;
    const angleDeg = typeof b.angleDeg === 'number' && Number.isFinite(b.angleDeg) ? b.angleDeg : 0;
    const isRotatedVertical = Math.abs(Math.abs(angleDeg) - 90) <= 45;
    const isHorizontal = isRotatedVertical ? false : wPt >= hPt;

    candidates.push({
      keyword: hit.keyword,
      priorityIndex: hit.priorityIndex,
      matchedText: b.text.trim(),
      source: 'ocr',
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      isHorizontal,
      wordBoundary: hit.wordBoundary,
    });
  }

  // Also check same-line joined OCR chunks (handles split words like "REV" + "." or "RE" + "VISION")
  const lines: Array<{ items: OcrResultBlock[]; avgCy: number; avgH: number }> = [];
  for (let i = 0; i < inRegion.length; i++) {
    const b = inRegion[i];
    const cy = b.y + b.height * 0.5;
    let matchedLine: (typeof lines)[number] | null = null;
    for (let j = 0; j < lines.length; j++) {
      const line = lines[j];
      const tol = Math.max(line.avgH, b.height) * 0.65;
      if (Math.abs(cy - line.avgCy) <= tol) {
        matchedLine = line;
        break;
      }
    }
    if (matchedLine) {
      matchedLine.items.push(b);
      const n = matchedLine.items.length;
      matchedLine.avgCy =
        matchedLine.items.reduce((s, it) => s + it.y + it.height * 0.5, 0) / n;
      matchedLine.avgH = matchedLine.items.reduce((s, it) => s + it.height, 0) / n;
    } else {
      lines.push({ items: [b], avgCy: cy, avgH: b.height });
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.items.length < 2) continue;
    line.items.sort((a, b) => a.x - b.x);
    const joinedText = line.items.map((it) => it.text.trim()).filter(Boolean).join(' ');
    const compactJoined = line.items.map((it) => it.text.trim()).filter(Boolean).join('');
    const hit = matchPriorityKeyword(joinedText) ?? matchPriorityKeyword(compactJoined);
    if (!hit) continue;

    const x0 = Math.min(...line.items.map((it) => it.x));
    const y0 = Math.min(...line.items.map((it) => it.y));
    const x1 = Math.max(...line.items.map((it) => it.x + it.width));
    const y1 = Math.max(...line.items.map((it) => it.y + it.height));
    const width = Math.max(0.002, x1 - x0);
    const height = Math.max(0.002, y1 - y0);

    candidates.push({
      keyword: hit.keyword,
      priorityIndex: hit.priorityIndex,
      matchedText: joinedText,
      source: 'ocr',
      x: x0,
      y: y0,
      width,
      height,
      isHorizontal: width * safeW >= height * safeH,
      wordBoundary: hit.wordBoundary,
    });
  }

  if (candidates.length === 0) return null;
  candidates.sort(compareMatches);
  return candidates[0];
}

function universalItemToNormBox(
  it: UniversalTextItem,
  pageW: number,
  pageH: number
): { x: number; y: number; width: number; height: number; isHorizontal: boolean } {
  const safeW = Math.max(1, pageW);
  const safeH = Math.max(1, pageH);
  const h = Math.max(6, it.fontSizePt || 10);
  const itemW = it.rawWidth > 0 ? it.rawWidth : Math.max(h * 0.6, it.width || 0);
  const angleDeg = Number.isFinite(it.angleDeg) ? it.angleDeg : 0;
  const isVertical = Math.abs(Math.abs(angleDeg) - 90) <= 45;

  if (isVertical) {
    const xPt = angleDeg < 0 ? it.x - h : it.x;
    const yPt = angleDeg < 0 ? it.y - itemW : it.y;
    const xNorm = clamp01(xPt / safeW);
    const yNorm = clamp01(yPt / safeH);
    const wNorm = Math.min(1 - xNorm, Math.max(0.004, (h * 1.2) / safeW));
    const hNorm = Math.min(1 - yNorm, Math.max(0.008, itemW / safeH));
    return {
      x: xNorm,
      y: yNorm,
      width: wNorm,
      height: hNorm,
      isHorizontal: false,
    };
  }

  const xNorm = clamp01(it.x / safeW);
  const yNorm = clamp01((it.y - h) / safeH);
  const wNorm = Math.min(1 - xNorm, Math.max(0.006, itemW / safeW));
  const hNorm = Math.min(1 - yNorm, Math.max(0.004, (h * 1.2) / safeH));
  return {
    x: xNorm,
    y: yNorm,
    width: wNorm,
    height: hNorm,
    isHorizontal: wNorm * safeW >= hNorm * safeH,
  };
}

/**
 * Searches embedded PDF.js / Universal Hub text items on a page strictly within
 * `[sheetBoxLeft, sheetBoxRight] x [0, sheetBoxTop)` without touching visible Ctrl+F state.
 */
export function searchRevisionKeywordsInUniversalText(
  textItems: readonly UniversalTextItem[],
  region: RevDateSearchRegion,
  pageW: number,
  pageH: number
): RevDateKeywordMatch | null {
  if (!textItems || textItems.length === 0) return null;
  const safeW = Math.max(1, pageW);
  const safeH = Math.max(1, pageH);

  interface ProjectedItem {
    item: UniversalTextItem;
    box: { x: number; y: number; width: number; height: number; isHorizontal: boolean };
  }

  const projected: ProjectedItem[] = [];
  for (let i = 0; i < textItems.length; i++) {
    const item = textItems[i];
    if (!item.str || !item.str.trim()) continue;
    const box = universalItemToNormBox(item, safeW, safeH);
    if (!isBoxInsideSearchColumnAndAboveSheetBox(box, region)) continue;
    projected.push({ item, box });
  }

  if (projected.length === 0) return null;

  const candidates: RevDateKeywordMatch[] = [];

  for (let i = 0; i < projected.length; i++) {
    const { item, box } = projected[i];
    const hit = matchPriorityKeyword(item.str);
    if (!hit) continue;
    candidates.push({
      keyword: hit.keyword,
      priorityIndex: hit.priorityIndex,
      matchedText: item.str.trim(),
      source: 'native',
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      isHorizontal: box.isHorizontal,
      wordBoundary: hit.wordBoundary,
    });
  }

  // Group horizontal spans sharing the same line so split PDF text runs (e.g. "RE" + "VISION") still match
  const horiz = projected.filter((p) => p.box.isHorizontal);
  const hLines: Array<{ items: ProjectedItem[]; avgCy: number; avgH: number }> = [];
  for (let i = 0; i < horiz.length; i++) {
    const p = horiz[i];
    const cy = p.box.y + p.box.height * 0.5;
    let foundLine: (typeof hLines)[number] | null = null;
    for (let j = 0; j < hLines.length; j++) {
      const l = hLines[j];
      if (Math.abs(cy - l.avgCy) <= Math.max(l.avgH, p.box.height) * 0.65) {
        foundLine = l;
        break;
      }
    }
    if (foundLine) {
      foundLine.items.push(p);
      const n = foundLine.items.length;
      foundLine.avgCy =
        foundLine.items.reduce((s, it) => s + it.box.y + it.box.height * 0.5, 0) / n;
      foundLine.avgH = foundLine.items.reduce((s, it) => s + it.box.height, 0) / n;
    } else {
      hLines.push({ items: [p], avgCy: cy, avgH: p.box.height });
    }
  }

  for (let i = 0; i < hLines.length; i++) {
    const line = hLines[i];
    if (line.items.length < 2) continue;
    line.items.sort((a, b) => a.box.x - b.box.x);
    const joinedSpaced = line.items.map((p) => p.item.str.trim()).filter(Boolean).join(' ');
    const joinedCompact = line.items.map((p) => p.item.str.trim()).filter(Boolean).join('');
    const hit = matchPriorityKeyword(joinedSpaced) ?? matchPriorityKeyword(joinedCompact);
    if (!hit) continue;

    const x0 = Math.min(...line.items.map((p) => p.box.x));
    const y0 = Math.min(...line.items.map((p) => p.box.y));
    const x1 = Math.max(...line.items.map((p) => p.box.x + p.box.width));
    const y1 = Math.max(...line.items.map((p) => p.box.y + p.box.height));
    const w = Math.max(0.004, x1 - x0);
    const h = Math.max(0.004, y1 - y0);

    candidates.push({
      keyword: hit.keyword,
      priorityIndex: hit.priorityIndex,
      matchedText: joinedSpaced,
      source: 'native',
      x: x0,
      y: y0,
      width: w,
      height: h,
      isHorizontal: w * safeW >= h * safeH,
      wordBoundary: hit.wordBoundary,
    });
  }

  // Group vertical spans sharing the same X column (for rotated 90/-90 revision headers)
  const vert = projected.filter((p) => !p.box.isHorizontal);
  const vCols: Array<{ items: ProjectedItem[]; avgCx: number; avgW: number }> = [];
  for (let i = 0; i < vert.length; i++) {
    const p = vert[i];
    const cx = p.box.x + p.box.width * 0.5;
    let foundCol: (typeof vCols)[number] | null = null;
    for (let j = 0; j < vCols.length; j++) {
      const c = vCols[j];
      if (Math.abs(cx - c.avgCx) <= Math.max(c.avgW, p.box.width) * 0.75) {
        foundCol = c;
        break;
      }
    }
    if (foundCol) {
      foundCol.items.push(p);
      const n = foundCol.items.length;
      foundCol.avgCx =
        foundCol.items.reduce((s, it) => s + it.box.x + it.box.width * 0.5, 0) / n;
      foundCol.avgW = foundCol.items.reduce((s, it) => s + it.box.width, 0) / n;
    } else {
      vCols.push({ items: [p], avgCx: cx, avgW: p.box.width });
    }
  }

  for (let i = 0; i < vCols.length; i++) {
    const col = vCols[i];
    if (col.items.length < 2) continue;
    // Check both bottom-to-top (-90 deg) and top-to-bottom (+90 deg) reading order
    const ascending = [...col.items].sort((a, b) => a.box.y - b.box.y);
    const descending = [...col.items].sort((a, b) => b.box.y - a.box.y);
    for (const ordered of [descending, ascending]) {
      const joinedSpaced = ordered.map((p) => p.item.str.trim()).filter(Boolean).join(' ');
      const joinedCompact = ordered.map((p) => p.item.str.trim()).filter(Boolean).join('');
      const hit = matchPriorityKeyword(joinedSpaced) ?? matchPriorityKeyword(joinedCompact);
      if (!hit) continue;

      const x0 = Math.min(...ordered.map((p) => p.box.x));
      const y0 = Math.min(...ordered.map((p) => p.box.y));
      const x1 = Math.max(...ordered.map((p) => p.box.x + p.box.width));
      const y1 = Math.max(...ordered.map((p) => p.box.y + p.box.height));
      candidates.push({
        keyword: hit.keyword,
        priorityIndex: hit.priorityIndex,
        matchedText: joinedSpaced,
        source: 'native',
        x: x0,
        y: y0,
        width: Math.max(0.004, x1 - x0),
        height: Math.max(0.004, y1 - y0),
        isHorizontal: false,
        wordBoundary: hit.wordBoundary,
      });
      break;
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort(compareMatches);
  return candidates[0];
}

/**
 * Runs a fast background search for revision keywords on `targetPage` across cached OCR blocks
 * and embedded PDF text items (calling `page.getTextContent()` via `buildPageUniversalData` if
 * not yet cached), without modifying any visible Ctrl+F state.
 */
export async function runFastRevDateBackgroundSearch(params: {
  tabId: string;
  revision: number;
  pageNumber: number;
  pageW: number;
  pageH: number;
  region: RevDateSearchRegion;
  cachedOcrBlocks: readonly OcrResultBlock[];
  pdfDoc: PDFDocumentProxy | null;
  isCancelled: () => boolean;
}): Promise<RevDateKeywordMatch | null> {
  const {
    tabId,
    revision,
    pageNumber,
    pageW,
    pageH,
    region,
    cachedOcrBlocks,
    pdfDoc,
    isCancelled,
  } = params;

  const matches: RevDateKeywordMatch[] = [];

  // 1. Check cached OCR blocks immediately (0ms)
  if (cachedOcrBlocks.length > 0) {
    const ocrHit = searchRevisionKeywordsInOcrBlocks(cachedOcrBlocks, region, pageW, pageH);
    if (ocrHit) {
      matches.push(ocrHit);
    }
  }

  // 2. Check cached Universal Page Data (0ms), or extract embedded text items on demand
  let pageData: PageUniversalData | null =
    getPageUniversalData(tabId, revision, pageNumber) ?? null;
  if (!pageData || pageData.isTitleBlockOnly) {
    if (isCancelled()) return null;
    try {
      const desktopData = await fetchPageUniversalDataViaDesktop(tabId, revision, pageNumber);
      if (desktopData && !desktopData.isTitleBlockOnly) {
        pageData = desktopData;
      }
    } catch {
      // Fall back to PDF.js getTextContent() below
    }
  }

  if ((!pageData || pageData.isTitleBlockOnly) && !isCancelled()) {
    try {
      const doc = pdfDoc ?? (await ensurePdfJsDoc(tabId, 'rev-date-fast-search'));
      if (doc && !isCancelled() && pageNumber >= 1 && pageNumber <= doc.numPages) {
        const page = await doc.getPage(pageNumber);
        if (!isCancelled()) {
          pageData = await buildPageUniversalData(page, pageNumber, tabId, revision);
        }
      }
    } catch {
      // Non-fatal: continue with any OCR match we may have
    }
  }

  if (isCancelled()) return null;

  if (pageData && pageData.textItems.length > 0) {
    const nativeHit = searchRevisionKeywordsInUniversalText(
      pageData.textItems,
      region,
      pageData.width || pageW,
      pageData.height || pageH
    );
    if (nativeHit) {
      matches.push(nativeHit);
    }
  }

  if (matches.length === 0) return null;
  matches.sort(compareMatches);
  return matches[0];
}

/**
 * Computes normalized `(normCenterX, normCenterY)` to frame a matched revision keyword:
 * - Horizontally centered on `[sheetBoxLeft, sheetBoxRight]`
 * - Vertically: if horizontal (`width >= height`), aligns near the top of the modal viewport
 *   so the header and revision rows below are visible; if vertical/rotated (`height > width`),
 *   centers vertically in the modal viewport.
 */
export function computeMatchFramingCenter(params: {
  match: RevDateKeywordMatch;
  region: RevDateSearchRegion;
  viewportW: number;
  viewportH: number;
  pageH: number;
  zoom: number;
}): { normCenterX: number; normCenterY: number } {
  const { match, region, viewportH, pageH, zoom } = params;
  const normCenterX = clamp01((region.sheetBoxLeft + region.sheetBoxRight) * 0.5);

  if (!match.isHorizontal) {
    return {
      normCenterX,
      normCenterY: clamp01(match.y + match.height * 0.5),
    };
  }

  const renderedH = Math.max(1, pageH * Math.max(0.05, zoom));
  const safeVpH = Math.max(80, viewportH);
  const topMarginPx = Math.min(56, Math.max(20, safeVpH * 0.1));
  const matchTopPx = match.y * renderedH;
  const desiredTopPx = Math.max(0, matchTopPx - topMarginPx);
  const desiredCenterYPx = desiredTopPx + safeVpH * 0.5;

  return {
    normCenterX,
    normCenterY: clamp01(desiredCenterYPx / renderedH),
  };
}

/**
 * Fallback framing when no remembered view or keyword match exists:
 * centers horizontally on `[sheetBoxLeft, sheetBoxRight]` and frames the area directly above `sheetBoxTop`.
 */
export function computeFallbackFramingCenter(params: {
  region: RevDateSearchRegion;
  viewportH: number;
  pageH: number;
  zoom: number;
}): { normCenterX: number; normCenterY: number } {
  const { region, viewportH, pageH, zoom } = params;
  const normCenterX = clamp01((region.sheetBoxLeft + region.sheetBoxRight) * 0.5);
  const renderedH = Math.max(1, pageH * Math.max(0.05, zoom));
  const safeVpH = Math.max(80, viewportH);
  // Position the modal viewport so its lower edge sits right at sheetBoxTop (showing the block directly above)
  const sheetTopPx = region.sheetBoxTop * renderedH;
  const desiredCenterYPx = Math.max(safeVpH * 0.5, sheetTopPx - safeVpH * 0.45);
  return {
    normCenterX,
    normCenterY: clamp01(desiredCenterYPx / renderedH),
  };
}
