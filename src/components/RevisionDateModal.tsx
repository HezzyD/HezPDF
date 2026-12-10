import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import {
  ChevronDown,
  FileText,
  GripHorizontal,
  Link,
  Loader2,
  Maximize2,
  Minimize2,
  Minus,
  MoveHorizontal,
  Pin,
  PinOff,
  RotateCcw,
  Scan,
  Settings,
  Unlink,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  InspectZoomSettings,
  OcrResultBlock,
  PageDimension,
  RevDateModalBounds,
  RevDateModalState,
  RevDateRememberedView,
} from '../types/pdf';
import {
  getCachedBlueprintSheetMeta,
  subscribeBlueprintSheetMeta,
} from '../utils/blueprintSheetIndex';
import { getOcrGeometryEngine } from '../utils/ocrEngine';
import {
  buildPageUniversalData,
  fetchPageUniversalDataViaDesktop,
  getPageUniversalData,
  type PageUniversalData,
  type UniversalTextItem,
} from '../utils/pageDataHub';
import {
  computeInspectZoomScale,
  pageRenderCache,
  resolveInspectBackingScale,
} from '../utils/pageRenderCache';
import { ensurePdfJsDoc } from '../utils/pdfJsLazyLoader';
import {
  REV_DATE_SEARCH_KEYWORDS,
  computeFallbackFramingCenter,
  computeMatchFramingCenter,
  resolveTitleBlockSearchRegion,
  type RevDateKeyword,
  type RevDateKeywordMatch,
  type RevDateSearchRegion,
} from '../utils/revisionDateSearch';
import {
  getViewportAndRibbonBounds,
  loadUiSnapSettings,
} from '../utils/uiSnapRegistry';
import { OverlayPortal } from '../utils/uiStacking';
import {
  computeCursorAnchoredNormalizedView,
  computeWheelZoomScale,
} from '../utils/viewportZoomMath';
import { useUiPanelSnap } from '../hooks/useUiPanelSnap';

const MODAL_ID = 'rev-date-modal';
const HEADER_HEIGHT_PX = 36;
const MIN_MODAL_WIDTH = 240;
const MIN_MODAL_HEIGHT = 220;
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 32.0;
const SHOW_HIGHLIGHT_STORAGE_KEY = 'hezpdf.revDateShowHighlight.v1';

type ResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
type ModalZoomMode = 'custom' | 'actual' | 'fit-page' | 'fit-width' | 'fit-visible';

interface HiResRegionMeta {
  pageKey: string;
  scale: number;
  normX: number;
  normY: number;
  normW: number;
  normH: number;
}

export interface RevisionDateModalProps {
  state: RevDateModalState;
  onUpdateState: (updater: (prev: RevDateModalState) => RevDateModalState) => void;
  activeDocTabId: string | null;
  pdfDoc: PDFDocumentProxy | null;
  pdfDocRevision: number;
  isDesktopPdfiumActive: boolean;
  pageDimensions: Record<number, PageDimension>;
  ocrBlocksByPage: Record<number, OcrResultBlock[]>;
  mainZoomScale: number;
  inspectZoomSettings: InspectZoomSettings;
  onUpdateInspectZoomSettings?: (patch: Partial<InspectZoomSettings>) => void;
  viewportRef: React.RefObject<HTMLDivElement | null>;
  tabStripContainerRef: React.RefObject<HTMLDivElement | null>;
  onLoadingPageChange: (pageNum: number | null) => void;
  onMergePageOcrBlocks: (tabId: string, pageNumber: number, newBlocks: OcrResultBlock[]) => void;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function getPdfViewportRect(viewportRef: React.RefObject<HTMLDivElement | null>): {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
} {
  const el = viewportRef.current;
  if (el) {
    const r = el.getBoundingClientRect();
    if (r.width > 50 && r.height > 50) {
      return {
        left: Math.round(r.left),
        top: Math.round(r.top),
        right: Math.round(r.right),
        bottom: Math.round(r.bottom),
        width: Math.round(r.width),
        height: Math.round(r.height),
      };
    }
  }
  const { vw, vh, ribbonBottom } = getViewportAndRibbonBounds();
  return {
    left: 0,
    top: ribbonBottom,
    right: vw,
    bottom: vh,
    width: vw,
    height: Math.max(200, vh - ribbonBottom),
  };
}

function getTabStripBottom(tabStripContainerRef: React.RefObject<HTMLDivElement | null>): number {
  const el = tabStripContainerRef.current;
  if (el) {
    const r = el.getBoundingClientRect();
    if (r.height > 0 && r.bottom > 0 && r.bottom < window.innerHeight * 0.5) {
      return Math.round(r.bottom);
    }
  }
  return 36;
}

interface OcrWordBoxLike {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  angleDeg?: number;
}

type OcrBlockWithOptionalWords = OcrResultBlock & {
  words?: readonly OcrWordBoxLike[];
};

interface KeywordSpanHit {
  keyword: RevDateKeyword;
  priorityIndex: number;
  wordBoundary: boolean;
  matchStart: number;
  matchEnd: number;
  matchedText: string;
}

const WORD_BOUNDARY_SPAN_PATTERNS: Record<RevDateKeyword, RegExp> = {
  revision: /\brevisions?\b|\brevision[a-z]*/gi,
  rev: /\brev\.?(?=\b|\s|$|[:#\-/\d])|\brevs\b/gi,
  issue: /\bissues?\b|\bissued\b|\bissue[a-z]*/gi,
  issuance: /\bissuance[a-z]*/gi,
  date: /\bdates?\b|\bdated\b|\bdate(?=[:.#\-/\s]|$)/gi,
};

function findKeywordSpanHits(rawText: string): KeywordSpanHit[] {
  if (!rawText || !rawText.trim()) return [];
  const lower = rawText.toLowerCase();
  const hits: KeywordSpanHit[] = [];

  for (let i = 0; i < REV_DATE_SEARCH_KEYWORDS.length; i++) {
    const kw = REV_DATE_SEARCH_KEYWORDS[i];
    const re = new RegExp(WORD_BOUNDARY_SPAN_PATTERNS[kw].source, 'gi');
    let matchedBoundary = false;
    let m: RegExpExecArray | null;
    while ((m = re.exec(rawText)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex += 1;
        continue;
      }
      matchedBoundary = true;
      hits.push({
        keyword: kw,
        priorityIndex: i,
        wordBoundary: true,
        matchStart: m.index,
        matchEnd: m.index + m[0].length,
        matchedText: m[0],
      });
    }

    if (matchedBoundary) continue;

    // Substring fallback (still avoiding false positives for "rev" inside words like "prevent"/"preview")
    let searchPos = 0;
    while (searchPos < lower.length) {
      const idx = lower.indexOf(kw, searchPos);
      if (idx === -1) break;
      searchPos = idx + kw.length;
      if (kw === 'rev' && idx > 0 && /[a-z]/i.test(rawText[idx - 1])) {
        continue;
      }
      hits.push({
        keyword: kw,
        priorityIndex: i,
        wordBoundary: false,
        matchStart: idx,
        matchEnd: idx + kw.length,
        matchedText: rawText.slice(idx, idx + kw.length),
      });
    }
  }

  return hits;
}

function isSubBoxInSearchColumnAndAboveSheetBox(
  box: { x: number; y: number; width: number; height: number },
  region: RevDateSearchRegion
): boolean {
  const bLeft = box.x;
  const bRight = box.x + Math.max(0.001, box.width);
  const bTop = box.y;
  const bBottom = box.y + Math.max(0.001, box.height);
  const cx = (bLeft + bRight) * 0.5;
  const cy = (bTop + bBottom) * 0.5;

  const horizOverlap =
    Math.min(bRight, region.sheetBoxRight) - Math.max(bLeft, region.sheetBoxLeft);
  const minWidth = Math.max(0.0005, bRight - bLeft);
  const insideX =
    (cx >= region.sheetBoxLeft - 0.005 && cx <= region.sheetBoxRight + 0.005) ||
    horizOverlap / minWidth >= 0.35;
  if (!insideX) return false;

  if (cy >= region.sheetBoxTop || bTop >= region.sheetBoxTop) return false;
  if (bBottom > region.sheetBoxTop + 0.006) return false;

  const sb = region.sheetNumberBoxNorm;
  if (sb) {
    const ox = Math.min(bRight, sb.right) - Math.max(bLeft, sb.left);
    const oy = Math.min(bBottom, sb.bottom) - Math.max(bTop, sb.top);
    if (ox > 0 && oy > 0) return false;
  }

  return true;
}

function sliceBoxProportionallyToCharSpan(
  box: { x: number; y: number; width: number; height: number },
  textLength: number,
  matchStart: number,
  matchEnd: number,
  isHorizontalAxis: boolean,
  isBottomToTop: boolean
): { x: number; y: number; width: number; height: number } {
  const safeLen = Math.max(1, textLength);
  const startFrac = clamp(matchStart / safeLen, 0, 1);
  const endFrac = clamp(matchEnd / safeLen, startFrac, 1);
  const spanFrac = Math.max(0.01, endFrac - startFrac);

  if (isHorizontalAxis) {
    const x = clamp(box.x + startFrac * box.width, 0, 1);
    const width = Math.min(1 - x, Math.max(0.003, spanFrac * box.width));
    return {
      x,
      y: clamp(box.y, 0, 1),
      width,
      height: Math.min(1 - clamp(box.y, 0, 1), Math.max(0.003, box.height)),
    };
  }

  if (isBottomToTop) {
    const subTop = clamp(box.y + (1 - endFrac) * box.height, 0, 1);
    const subBottom = clamp(box.y + (1 - startFrac) * box.height, subTop, 1);
    const height = Math.min(1 - subTop, Math.max(0.003, subBottom - subTop));
    return {
      x: clamp(box.x, 0, 1),
      y: subTop,
      width: Math.min(1 - clamp(box.x, 0, 1), Math.max(0.003, box.width)),
      height,
    };
  }

  const subTop = clamp(box.y + startFrac * box.height, 0, 1);
  const subBottom = clamp(box.y + endFrac * box.height, subTop, 1);
  const height = Math.min(1 - subTop, Math.max(0.003, subBottom - subTop));
  return {
    x: clamp(box.x, 0, 1),
    y: subTop,
    width: Math.min(1 - clamp(box.x, 0, 1), Math.max(0.003, box.width)),
    height,
  };
}

function compareRevDateWordMatches(a: RevDateKeywordMatch, b: RevDateKeywordMatch): number {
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
  // 4. Prefer the lowest match in the upper region (closest to revision schedule header just above sheetNumberBox)
  const aCenterY = a.y + a.height * 0.5;
  const bCenterY = b.y + b.height * 0.5;
  if (Math.abs(bCenterY - aCenterY) > 0.004) {
    return bCenterY - aCenterY;
  }
  return a.x - b.x;
}

function searchRevisionKeywordsInOcrBlocksWordLevel(
  pageBlocks: readonly OcrResultBlock[],
  region: RevDateSearchRegion,
  pageW: number,
  pageH: number
): RevDateKeywordMatch | null {
  if (!pageBlocks || pageBlocks.length === 0) return null;
  const safeW = Math.max(1, pageW);
  const safeH = Math.max(1, pageH);
  const candidates: RevDateKeywordMatch[] = [];

  for (let i = 0; i < pageBlocks.length; i++) {
    const block = pageBlocks[i] as OcrBlockWithOptionalWords;
    const blockAngleDeg =
      typeof block.angleDeg === 'number' && Number.isFinite(block.angleDeg) ? block.angleDeg : 0;

    // 1. Inspect word-level boxes first when present on the OCR block
    if (Array.isArray(block.words) && block.words.length > 0) {
      for (let wIdx = 0; wIdx < block.words.length; wIdx++) {
        const word = block.words[wIdx];
        if (!word || !word.text) continue;
        const hits = findKeywordSpanHits(word.text);
        if (hits.length === 0) continue;

        const wAngleDeg =
          typeof word.angleDeg === 'number' && Number.isFinite(word.angleDeg)
            ? word.angleDeg
            : blockAngleDeg;
        const wPt = word.width * safeW;
        const hPt = word.height * safeH;
        const isRotatedVertical = Math.abs(Math.abs(wAngleDeg) - 90) <= 45;
        const isHorizontalAxis = isRotatedVertical ? false : wPt >= hPt;
        const isBottomToTop = !isHorizontalAxis && wAngleDeg < 0;

        for (let hIdx = 0; hIdx < hits.length; hIdx++) {
          const hit = hits[hIdx];
          const needsSlice =
            hit.matchStart > 0 || hit.matchEnd < word.text.length;
          const subBox = needsSlice
            ? sliceBoxProportionallyToCharSpan(
                { x: word.x, y: word.y, width: word.width, height: word.height },
                word.text.length,
                hit.matchStart,
                hit.matchEnd,
                isHorizontalAxis,
                isBottomToTop
              )
            : { x: word.x, y: word.y, width: word.width, height: word.height };

          if (!isSubBoxInSearchColumnAndAboveSheetBox(subBox, region)) continue;
          const isHorizontal = isRotatedVertical
            ? false
            : subBox.width * safeW >= subBox.height * safeH;

          candidates.push({
            keyword: hit.keyword,
            priorityIndex: hit.priorityIndex,
            matchedText: hit.matchedText,
            source: 'ocr',
            x: subBox.x,
            y: subBox.y,
            width: subBox.width,
            height: subBox.height,
            isHorizontal,
            wordBoundary: hit.wordBoundary,
          });
        }
      }
      continue;
    }

    // 2. Fallback when block.words is missing/empty: slice the block's box proportionally along its primary axis
    if (!block.text) continue;
    const hits = findKeywordSpanHits(block.text);
    if (hits.length === 0) continue;

    const wPt = block.width * safeW;
    const hPt = block.height * safeH;
    const isRotatedVertical = Math.abs(Math.abs(blockAngleDeg) - 90) <= 45;
    const isHorizontalAxis = isRotatedVertical ? false : wPt >= hPt;
    const isBottomToTop = !isHorizontalAxis && blockAngleDeg < 0;

    for (let hIdx = 0; hIdx < hits.length; hIdx++) {
      const hit = hits[hIdx];
      const subBox = sliceBoxProportionallyToCharSpan(
        { x: block.x, y: block.y, width: block.width, height: block.height },
        block.text.length,
        hit.matchStart,
        hit.matchEnd,
        isHorizontalAxis,
        isBottomToTop
      );
      if (!isSubBoxInSearchColumnAndAboveSheetBox(subBox, region)) continue;
      const isHorizontal = isRotatedVertical
        ? false
        : subBox.width * safeW >= subBox.height * safeH;

      candidates.push({
        keyword: hit.keyword,
        priorityIndex: hit.priorityIndex,
        matchedText: hit.matchedText,
        source: 'ocr',
        x: subBox.x,
        y: subBox.y,
        width: subBox.width,
        height: subBox.height,
        isHorizontal,
        wordBoundary: hit.wordBoundary,
      });
    }
  }

  // 3. Handle split adjacent horizontal OCR fragments (e.g. "RE" + "VISION"), strictly bounded to the matched fragment subset
  const inRegionBlocks = pageBlocks.filter((b) =>
    isSubBoxInSearchColumnAndAboveSheetBox(
      { x: b.x, y: b.y, width: b.width, height: b.height },
      region
    )
  );
  const hLines: Array<{ items: OcrResultBlock[]; avgCy: number; avgH: number }> = [];
  for (let i = 0; i < inRegionBlocks.length; i++) {
    const b = inRegionBlocks[i];
    if (b.height * safeH > b.width * safeW * 1.6) continue;
    const cy = b.y + b.height * 0.5;
    let found: (typeof hLines)[number] | null = null;
    for (let j = 0; j < hLines.length; j++) {
      const line = hLines[j];
      if (Math.abs(cy - line.avgCy) <= Math.max(line.avgH, b.height) * 0.65) {
        found = line;
        break;
      }
    }
    if (found) {
      found.items.push(b);
      const n = found.items.length;
      found.avgCy = found.items.reduce((s, it) => s + it.y + it.height * 0.5, 0) / n;
      found.avgH = found.items.reduce((s, it) => s + it.height, 0) / n;
    } else {
      hLines.push({ items: [b], avgCy: cy, avgH: b.height });
    }
  }

  for (let i = 0; i < hLines.length; i++) {
    const line = hLines[i];
    if (line.items.length < 2) continue;
    line.items.sort((a, b) => a.x - b.x);
    let compact = '';
    const spans: Array<{ item: OcrResultBlock; start: number; end: number }> = [];
    for (let k = 0; k < line.items.length; k++) {
      const part = line.items[k].text.trim();
      if (!part) continue;
      const start = compact.length;
      compact += part;
      spans.push({ item: line.items[k], start, end: compact.length });
    }
    const hits = findKeywordSpanHits(compact);
    for (let hIdx = 0; hIdx < hits.length; hIdx++) {
      const hit = hits[hIdx];
      const overlapping = spans.filter((s) => s.end > hit.matchStart && s.start < hit.matchEnd);
      if (overlapping.length < 2) continue;
      const x0 = Math.min(...overlapping.map((s) => s.item.x));
      const y0 = Math.min(...overlapping.map((s) => s.item.y));
      const x1 = Math.max(...overlapping.map((s) => s.item.x + s.item.width));
      const y1 = Math.max(...overlapping.map((s) => s.item.y + s.item.height));
      const subBox = {
        x: x0,
        y: y0,
        width: Math.max(0.003, x1 - x0),
        height: Math.max(0.003, y1 - y0),
      };
      if (!isSubBoxInSearchColumnAndAboveSheetBox(subBox, region)) continue;
      candidates.push({
        keyword: hit.keyword,
        priorityIndex: hit.priorityIndex,
        matchedText: hit.matchedText,
        source: 'ocr',
        x: subBox.x,
        y: subBox.y,
        width: subBox.width,
        height: subBox.height,
        isHorizontal: subBox.width * safeW >= subBox.height * safeH,
        wordBoundary: hit.wordBoundary,
      });
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort(compareRevDateWordMatches);
  return candidates[0];
}

function universalItemToOrientedNormBox(
  it: UniversalTextItem,
  pageW: number,
  pageH: number
): {
  x: number;
  y: number;
  width: number;
  height: number;
  isHorizontalAxis: boolean;
  isBottomToTop: boolean;
} {
  const safeW = Math.max(1, pageW);
  const safeH = Math.max(1, pageH);
  const h = Math.max(6, it.fontSizePt || 10);
  const itemW = it.rawWidth > 0 ? it.rawWidth : Math.max(h * 0.6, it.width || 0);
  const angleDeg = Number.isFinite(it.angleDeg) ? it.angleDeg : 0;
  const isVertical = Math.abs(Math.abs(angleDeg) - 90) <= 45;

  if (isVertical) {
    const isBottomToTop = angleDeg < 0;
    const xPt = isBottomToTop ? it.x - h : it.x;
    const yPt = isBottomToTop ? it.y - itemW : it.y;
    const xNorm = clamp(xPt / safeW, 0, 1);
    const yNorm = clamp(yPt / safeH, 0, 1);
    const wNorm = Math.min(1 - xNorm, Math.max(0.004, (h * 1.2) / safeW));
    const hNorm = Math.min(1 - yNorm, Math.max(0.006, itemW / safeH));
    return {
      x: xNorm,
      y: yNorm,
      width: wNorm,
      height: hNorm,
      isHorizontalAxis: false,
      isBottomToTop,
    };
  }

  const xNorm = clamp(it.x / safeW, 0, 1);
  const yNorm = clamp((it.y - h) / safeH, 0, 1);
  const wNorm = Math.min(1 - xNorm, Math.max(0.005, itemW / safeW));
  const hNorm = Math.min(1 - yNorm, Math.max(0.004, (h * 1.2) / safeH));
  const isHorizontalAxis = wNorm * safeW >= hNorm * safeH;
  return {
    x: xNorm,
    y: yNorm,
    width: wNorm,
    height: hNorm,
    isHorizontalAxis,
    isBottomToTop: false,
  };
}

function searchRevisionKeywordsInUniversalTextWordLevel(
  textItems: readonly UniversalTextItem[],
  region: RevDateSearchRegion,
  pageW: number,
  pageH: number
): RevDateKeywordMatch | null {
  if (!textItems || textItems.length === 0) return null;
  const safeW = Math.max(1, pageW);
  const safeH = Math.max(1, pageH);

  interface ProjectedUniversalItem {
    item: UniversalTextItem;
    box: ReturnType<typeof universalItemToOrientedNormBox>;
  }

  const candidates: RevDateKeywordMatch[] = [];
  const inRegionProjected: ProjectedUniversalItem[] = [];

  for (let i = 0; i < textItems.length; i++) {
    const item = textItems[i];
    if (!item.str || !item.str.trim()) continue;
    const box = universalItemToOrientedNormBox(item, safeW, safeH);

    // Track items already inside the region for split-glyph joining below
    if (isSubBoxInSearchColumnAndAboveSheetBox(box, region)) {
      inRegionProjected.push({ item, box });
    }

    // Slice item's bounding box proportionally by [matchStart, matchEnd] / str.length
    const hits = findKeywordSpanHits(item.str);
    for (let hIdx = 0; hIdx < hits.length; hIdx++) {
      const hit = hits[hIdx];
      const subBox = sliceBoxProportionallyToCharSpan(
        box,
        item.str.length,
        hit.matchStart,
        hit.matchEnd,
        box.isHorizontalAxis,
        box.isBottomToTop
      );
      if (!isSubBoxInSearchColumnAndAboveSheetBox(subBox, region)) continue;
      const isHorizontal = box.isHorizontalAxis
        ? subBox.width * safeW >= subBox.height * safeH
        : false;

      candidates.push({
        keyword: hit.keyword,
        priorityIndex: hit.priorityIndex,
        matchedText: hit.matchedText,
        source: 'native',
        x: subBox.x,
        y: subBox.y,
        width: subBox.width,
        height: subBox.height,
        isHorizontal,
        wordBoundary: hit.wordBoundary,
      });
    }
  }

  // Helper to join split-glyph runs on the same line/column and bound ONLY the matched word slice
  const collectSplitRunMatches = (
    orderedItems: ProjectedUniversalItem[],
    isHorizontalRun: boolean
  ) => {
    if (orderedItems.length < 2) return;
    let joined = '';
    const slices: Array<{ proj: ProjectedUniversalItem; start: number; end: number }> = [];
    for (let k = 0; k < orderedItems.length; k++) {
      const part = orderedItems[k].item.str;
      if (!part) continue;
      const start = joined.length;
      joined += part;
      slices.push({ proj: orderedItems[k], start, end: joined.length });
    }
    const hits = findKeywordSpanHits(joined);
    for (let hIdx = 0; hIdx < hits.length; hIdx++) {
      const hit = hits[hIdx];
      const overlapping = slices.filter((s) => s.end > hit.matchStart && s.start < hit.matchEnd);
      if (overlapping.length < 2) continue;

      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (let o = 0; o < overlapping.length; o++) {
        const sl = overlapping[o];
        const localStart = Math.max(0, hit.matchStart - sl.start);
        const localEnd = Math.min(sl.proj.item.str.length, hit.matchEnd - sl.start);
        const trimmed = sliceBoxProportionallyToCharSpan(
          sl.proj.box,
          sl.proj.item.str.length,
          localStart,
          localEnd,
          sl.proj.box.isHorizontalAxis,
          sl.proj.box.isBottomToTop
        );
        x0 = Math.min(x0, trimmed.x);
        y0 = Math.min(y0, trimmed.y);
        x1 = Math.max(x1, trimmed.x + trimmed.width);
        y1 = Math.max(y1, trimmed.y + trimmed.height);
      }
      if (!Number.isFinite(x0) || !Number.isFinite(y0)) continue;
      const subBox = {
        x: clamp(x0, 0, 1),
        y: clamp(y0, 0, 1),
        width: Math.max(0.003, x1 - x0),
        height: Math.max(0.003, y1 - y0),
      };
      if (!isSubBoxInSearchColumnAndAboveSheetBox(subBox, region)) continue;
      candidates.push({
        keyword: hit.keyword,
        priorityIndex: hit.priorityIndex,
        matchedText: hit.matchedText,
        source: 'native',
        x: subBox.x,
        y: subBox.y,
        width: subBox.width,
        height: subBox.height,
        isHorizontal: isHorizontalRun
          ? subBox.width * safeW >= subBox.height * safeH
          : false,
        wordBoundary: hit.wordBoundary,
      });
    }
  };

  // Horizontal split-glyph lines
  const horiz = inRegionProjected.filter((p) => p.box.isHorizontalAxis);
  const hLines: Array<{ items: ProjectedUniversalItem[]; avgCy: number; avgH: number }> = [];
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
    const sorted = [...hLines[i].items].sort((a, b) => a.box.x - b.box.x);
    collectSplitRunMatches(sorted, true);
  }

  // Vertical split-glyph columns (trimmed strictly to the matched word slice, never the full column)
  const vert = inRegionProjected.filter((p) => !p.box.isHorizontalAxis);
  const vCols: Array<{ items: ProjectedUniversalItem[]; avgCx: number; avgW: number }> = [];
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
    const descending = [...vCols[i].items].sort((a, b) => b.box.y - a.box.y);
    const ascending = [...vCols[i].items].sort((a, b) => a.box.y - b.box.y);
    collectSplitRunMatches(descending, false);
    collectSplitRunMatches(ascending, false);
  }

  if (candidates.length === 0) return null;
  candidates.sort(compareRevDateWordMatches);
  return candidates[0];
}

async function runFastRevDateBackgroundSearchWordLevel(params: {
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

  if (cachedOcrBlocks.length > 0) {
    const ocrHit = searchRevisionKeywordsInOcrBlocksWordLevel(
      cachedOcrBlocks,
      region,
      pageW,
      pageH
    );
    if (ocrHit) {
      matches.push(ocrHit);
    }
  }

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
    const nativeHit = searchRevisionKeywordsInUniversalTextWordLevel(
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
  matches.sort(compareRevDateWordMatches);
  return matches[0];
}

export const RevisionDateModal: React.FC<RevisionDateModalProps> = React.memo(({
  state,
  onUpdateState,
  activeDocTabId,
  pdfDoc,
  pdfDocRevision,
  isDesktopPdfiumActive,
  pageDimensions,
  ocrBlocksByPage,
  mainZoomScale,
  inspectZoomSettings,
  onUpdateInspectZoomSettings,
  viewportRef,
  tabStripContainerRef,
  onLoadingPageChange,
  onMergePageOcrBlocks,
}) => {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const hiResCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const settingsMenuRef = useRef<HTMLDivElement | null>(null);
  const zoomWrapRef = useRef<HTMLDivElement | null>(null);
  const zoomMenuRef = useRef<HTMLDivElement | null>(null);
  const canvasCursorRef = useRef<{ clientX: number; clientY: number; inside: boolean }>({
    clientX: 0,
    clientY: 0,
    inside: false,
  });
  const activeZInspectRef = useRef<{
    prevView: RevDateRememberedView;
    downEventTimeStamp: number;
    startedAt: number;
  } | null>(null);
  const lockedZInspectReturnRef = useRef<RevDateRememberedView | null>(null);

  const [showHighlightMatch, setShowHighlightMatch] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem(SHOW_HIGHLIGHT_STORAGE_KEY);
      return saved === null ? true : saved !== 'false';
    } catch {
      return true;
    }
  });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);
  const [zoomMenuPos, setZoomMenuPos] = useState<{ top: number; left: number }>({
    top: 44,
    left: 200,
  });
  const [customZoomDraft, setCustomZoomDraft] = useState('100');
  const [modalZoomMode, setModalZoomMode] = useState<ModalZoomMode>('custom');

  const toggleShowHighlightMatch = useCallback(() => {
    setShowHighlightMatch((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SHOW_HIGHLIGHT_STORAGE_KEY, String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (!state.open || state.isMinimized) {
      setSettingsOpen(false);
      setZoomMenuOpen(false);
    }
  }, [state.open, state.isMinimized]);

  useEffect(() => {
    if (!settingsOpen) return;
    const handleOutsideMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && settingsMenuRef.current?.contains(target)) return;
      setSettingsOpen(false);
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setSettingsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideMouseDown, true);
    document.addEventListener('keydown', handleEscape, true);
    return () => {
      document.removeEventListener('mousedown', handleOutsideMouseDown, true);
      document.removeEventListener('keydown', handleEscape, true);
    };
  }, [settingsOpen]);

  useEffect(() => {
    if (!zoomMenuOpen) return;
    const handleOutsideMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        (zoomMenuRef.current?.contains(target) || zoomWrapRef.current?.contains(target))
      ) {
        return;
      }
      setZoomMenuOpen(false);
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setZoomMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideMouseDown, true);
    document.addEventListener('keydown', handleEscape, true);
    return () => {
      document.removeEventListener('mousedown', handleOutsideMouseDown, true);
      document.removeEventListener('keydown', handleEscape, true);
    };
  }, [zoomMenuOpen]);

  const targetPage = state.targetPage ?? 1;
  const cacheTabId = activeDocTabId || 'default';

  const blueprintInspectScale = useMemo(
    () => computeInspectZoomScale(inspectZoomSettings.blueprint12ptPx),
    [inspectZoomSettings.blueprint12ptPx]
  );

  // Subscribe to blueprint sheet metadata so title updates as sheet index resolves
  const [sheetMetaTick, setSheetMetaTick] = useState(0);
  useEffect(() => {
    if (!state.open) return;
    return subscribeBlueprintSheetMeta(cacheTabId, pdfDocRevision, () =>
      setSheetMetaTick((t) => t + 1)
    );
  }, [state.open, cacheTabId, pdfDocRevision]);

  const sheetMeta = useMemo(() => {
    void sheetMetaTick;
    return getCachedBlueprintSheetMeta(cacheTabId, pdfDocRevision)?.get(targetPage) ?? null;
  }, [cacheTabId, pdfDocRevision, targetPage, sheetMetaTick]);

  // Page dimensions for targetPage
  const [resolvedPageDim, setResolvedPageDim] = useState<{ width: number; height: number }>(() => {
    const dim = pageDimensions[targetPage] || pageDimensions[1];
    return {
      width: Math.max(1, dim?.width || 2592),
      height: Math.max(1, dim?.height || 1728),
    };
  });

  useEffect(() => {
    const dim = pageDimensions[targetPage] || pageDimensions[1];
    if (dim && dim.width > 0 && dim.height > 0) {
      setResolvedPageDim({ width: dim.width, height: dim.height });
    }
  }, [pageDimensions, targetPage]);

  // Keep stable ref for parent state updater so no local effect/callback depends on it
  const onUpdateStateRef = useRef(onUpdateState);
  onUpdateStateRef.current = onUpdateState;

  // Keep latest viewport/zoom/data props in a ref for async pipeline and event handlers
  const pendingRememberedViewRef = useRef<RevDateRememberedView | null>(null);
  const latestPropsRef = useRef({
    pdfDoc,
    pdfDocRevision,
    isDesktopPdfiumActive,
    pageDimensions,
    ocrBlocksByPage,
    mainZoomScale,
    blueprintInspectScale,
    inspectZoomSettings,
    rememberedView: state.rememberedView,
    onLoadingPageChange,
    onMergePageOcrBlocks,
  });
  latestPropsRef.current = {
    pdfDoc,
    pdfDocRevision,
    isDesktopPdfiumActive,
    pageDimensions,
    ocrBlocksByPage,
    mainZoomScale,
    blueprintInspectScale,
    inspectZoomSettings,
    rememberedView: pendingRememberedViewRef.current ?? state.rememberedView,
    onLoadingPageChange,
    onMergePageOcrBlocks,
  };

  // Compute initial zoom rule when no rememberedView exists (reads refs so identity is always stable)
  const computeInitialZoom = useCallback(
    (pageW: number): number => {
      const vpRect = getPdfViewportRect(viewportRef);
      const fitWidthZoom = Math.max(
        0.05,
        Math.min(32.0, Math.max(240, vpRect.width - 20) / Math.max(1, pageW))
      );
      const { mainZoomScale: curMainZoom, blueprintInspectScale: curInspect } =
        latestPropsRef.current;
      if (curMainZoom <= fitWidthZoom + 0.001) {
        return clamp(curInspect, MIN_ZOOM, MAX_ZOOM);
      }
      return clamp(curMainZoom, MIN_ZOOM, MAX_ZOOM);
    },
    [viewportRef]
  );

  // Compute default bounds snapped flush to the RIGHT edge & full height of the PDF viewport
  const computeDefaultBounds = useCallback(
    (pageW: number, pageH: number, zoomForCol: number, pageNumForBounds: number): RevDateModalBounds => {
      const vpRect = getPdfViewportRect(viewportRef);
      const region = resolveTitleBlockSearchRegion(
        cacheTabId,
        latestPropsRef.current.pdfDocRevision,
        pageNumForBounds,
        pageW,
        pageH
      );
      // Width equal to the calculated sheet-number preview column width at modal display scale (+ padding),
      // clamped sensibly so it never exceeds ~55% of the PDF viewport width.
      const maxModalW = Math.max(MIN_MODAL_WIDTH, Math.floor(vpRect.width * 0.55));
      const desiredColPx = Math.round(region.columnWidthPt * zoomForCol + 28);
      const width = clamp(desiredColPx, Math.min(280, maxModalW), maxModalW);
      const height = Math.max(MIN_MODAL_HEIGHT, vpRect.height);
      const x = Math.max(vpRect.left, Math.round(vpRect.right - width));
      const y = Math.round(vpRect.top);
      return { x, y, width, height };
    },
    [viewportRef, cacheTabId]
  );

  // Ensure default bounds exist once on first open for this tab
  useLayoutEffect(() => {
    if (!state.open || state.bounds) return;
    const initZoom =
      latestPropsRef.current.rememberedView?.zoom ?? computeInitialZoom(resolvedPageDim.width);
    const defBounds = computeDefaultBounds(
      resolvedPageDim.width,
      resolvedPageDim.height,
      initZoom,
      targetPage
    );
    onUpdateStateRef.current((prev) => (prev.bounds ? prev : { ...prev, bounds: defBounds }));
  }, [
    state.open,
    state.bounds,
    resolvedPageDim.width,
    resolvedPageDim.height,
    targetPage,
    computeInitialZoom,
    computeDefaultBounds,
  ]);

  // Track window size for maximize & resize clamping
  const [winSize, setWinSize] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1280,
    h: typeof window !== 'undefined' ? window.innerHeight : 800,
    tabStripBottom: 36,
  }));

  useEffect(() => {
    if (!state.open) return;
    const updateWin = () => {
      setWinSize({
        w: window.innerWidth,
        h: window.innerHeight,
        tabStripBottom: getTabStripBottom(tabStripContainerRef),
      });
    };
    updateWin();
    window.addEventListener('resize', updateWin);
    return () => window.removeEventListener('resize', updateWin);
  }, [state.open, tabStripContainerRef]);

  // Keep modal locked to nearest PDF viewport edge (and full height if full-height snapped) on window resize
  const prevVpRectRef = useRef<ReturnType<typeof getPdfViewportRect> | null>(null);
  useEffect(() => {
    if (!state.open) {
      prevVpRectRef.current = null;
      return;
    }
    prevVpRectRef.current = getPdfViewportRect(viewportRef);
    const onResize = () => {
      const nextVp = getPdfViewportRect(viewportRef);
      const prevVp = prevVpRectRef.current ?? nextVp;
      prevVpRectRef.current = nextVp;

      onUpdateStateRef.current((prev) => {
        if (!prev.bounds || prev.isMaximized) return prev;
        const b = prev.bounds;
        const wasSnappedRight = Math.abs(b.x + b.width - prevVp.right) <= 4;
        const wasSnappedLeft = Math.abs(b.x - prevVp.left) <= 4;
        const wasSnappedTop = Math.abs(b.y - prevVp.top) <= 4;
        const wasSnappedBottom = Math.abs(b.y + b.height - prevVp.bottom) <= 4;

        const maxW = Math.max(MIN_MODAL_WIDTH, window.innerWidth - 16);
        const maxH = Math.max(MIN_MODAL_HEIGHT, window.innerHeight - nextVp.top);
        const nextW = Math.min(b.width, maxW);
        let nextH = Math.min(b.height, maxH);
        let nextX = b.x;
        let nextY = b.y;

        if (wasSnappedRight) {
          nextX = Math.max(0, nextVp.right - nextW);
        } else if (wasSnappedLeft) {
          nextX = nextVp.left;
        } else {
          nextX = clamp(b.x, 0, Math.max(0, window.innerWidth - nextW));
        }

        if (wasSnappedTop && wasSnappedBottom) {
          nextY = nextVp.top;
          nextH = Math.max(MIN_MODAL_HEIGHT, nextVp.height);
        } else if (wasSnappedTop) {
          nextY = nextVp.top;
        } else if (wasSnappedBottom) {
          nextY = Math.max(0, nextVp.bottom - nextH);
        } else {
          nextY = clamp(b.y, 0, Math.max(0, window.innerHeight - HEADER_HEIGHT_PX));
        }

        if (
          nextX === b.x &&
          nextY === b.y &&
          nextW === b.width &&
          nextH === b.height
        ) {
          return prev;
        }
        return {
          ...prev,
          bounds: {
            x: Math.round(nextX),
            y: Math.round(nextY),
            width: Math.round(nextW),
            height: Math.round(nextH),
          },
        };
      });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [state.open, viewportRef]);

  // Local resize & header-drag previews so window dragging/resizing never re-renders App.tsx mid-drag
  const [resizePreview, setResizePreview] = useState<RevDateModalBounds | null>(null);
  const [dragPreviewPos, setDragPreviewPos] = useState<{ x: number; y: number } | null>(null);
  const latestDragPosRef = useRef<{ x: number; y: number } | null>(null);
  const [isResizing, setIsResizing] = useState(false);
  const resizeDragRef = useRef<{
    dir: ResizeDir;
    pointerId: number;
    startX: number;
    startY: number;
    orig: RevDateModalBounds;
    origHostW: number;
    origHostH: number;
    origPageScreenX: number;
    origPageScreenY: number;
    renderedPageW: number;
    renderedPageH: number;
    zoom: number;
  } | null>(null);
  const latestResizeRef = useRef<RevDateModalBounds | null>(null);
  const persistRememberedViewRef = useRef<(nextView: RevDateRememberedView) => void>(() => {});

  const fallbackBounds = useMemo(() => {
    const initZoom =
      latestPropsRef.current.rememberedView?.zoom ?? computeInitialZoom(resolvedPageDim.width);
    return computeDefaultBounds(
      resolvedPageDim.width,
      resolvedPageDim.height,
      initZoom,
      targetPage
    );
  }, [
    resolvedPageDim.width,
    resolvedPageDim.height,
    targetPage,
    computeInitialZoom,
    computeDefaultBounds,
  ]);
  const fallbackBoundsRef = useRef(fallbackBounds);
  fallbackBoundsRef.current = fallbackBounds;

  const savedBounds = state.bounds ?? fallbackBounds;
  const activeBounds: RevDateModalBounds = state.isMaximized
    ? {
        x: 0,
        y: winSize.tabStripBottom,
        width: winSize.w,
        height: Math.max(MIN_MODAL_HEIGHT, winSize.h - winSize.tabStripBottom),
      }
    : resizePreview ??
      (dragPreviewPos ? { ...savedBounds, x: dragPreviewPos.x, y: dragPreviewPos.y } : savedBounds);

  const {
    touchingEdges,
    flatCorners,
    beginDrag,
    applyDrag,
    endDrag,
    commitCurrentAnchor,
  } = useUiPanelSnap({
    id: MODAL_ID,
    enabled: state.open && !state.isMaximized,
    panelRef,
    isModalWithBackdrop: false,
    persistAnchor: false,
    defaultSize: {
      width: activeBounds.width,
      height: state.isMinimized ? HEADER_HEIGHT_PX : activeBounds.height,
    },
    position: !state.isMaximized ? { x: activeBounds.x, y: activeBounds.y } : null,
    onPositionChange: (pos, source) => {
      if (state.isMaximized) return;
      if (source === 'open' || source === 'drag') return;
      onUpdateStateRef.current((prev) => {
        const cur = prev.bounds ?? fallbackBoundsRef.current;
        if (cur.x === pos.x && cur.y === pos.y) return prev;
        return {
          ...prev,
          bounds: { ...cur, x: pos.x, y: pos.y },
        };
      });
    },
  });

  // Header drag tracking (local preview during move, single commit on pointerup)
  const headerDragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const handleHeaderPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (state.isMaximized) return;
    if ((e.target as HTMLElement).closest('button, [data-rev-date-settings-popover="true"]')) return;
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const rect = panelRef.current?.getBoundingClientRect();
    const origX = rect ? rect.left : activeBounds.x;
    const origY = rect ? rect.top : activeBounds.y;
    headerDragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX,
      origY,
    };
    latestDragPosRef.current = { x: origX, y: origY };
    beginDrag(origX, origY);
  };

  const handleHeaderPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!headerDragRef.current) return;
    const dx = e.clientX - headerDragRef.current.startX;
    const dy = e.clientY - headerDragRef.current.startY;
    const snapped = applyDrag(
      headerDragRef.current.origX + dx,
      headerDragRef.current.origY + dy,
      e.ctrlKey
    );
    latestDragPosRef.current = snapped;
    setDragPreviewPos(snapped);
  };

  const handleHeaderPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!headerDragRef.current) return;
    headerDragRef.current = null;
    const committedPos = latestDragPosRef.current;
    latestDragPosRef.current = null;
    setDragPreviewPos(null);
    endDrag(committedPos ?? undefined);
    if (committedPos) {
      onUpdateStateRef.current((prev) => {
        const cur = prev.bounds ?? fallbackBoundsRef.current;
        if (cur.x === committedPos.x && cur.y === committedPos.y) return prev;
        return {
          ...prev,
          bounds: { ...cur, x: committedPos.x, y: committedPos.y },
        };
      });
    }
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  // Edge & corner resize tracking with viewport edge snapping AND locked PDF screen coordinates
  useEffect(() => {
    if (!isResizing) return;

    const applyLockedScreenCenterForBounds = (
      d: NonNullable<typeof resizeDragRef.current>,
      nextBounds: RevDateModalBounds
    ) => {
      const nextHostW = Math.max(1, d.origHostW + (nextBounds.width - d.orig.width));
      const nextHostH = Math.max(1, d.origHostH + (nextBounds.height - d.orig.height));
      const renderedW = Math.max(1, d.renderedPageW);
      const renderedH = Math.max(1, d.renderedPageH);

      const rawNormX = (nextBounds.x + nextHostW * 0.5 - d.origPageScreenX) / renderedW;
      const rawNormY =
        (nextBounds.y + HEADER_HEIGHT_PX + nextHostH * 0.5 - d.origPageScreenY) / renderedH;

      // Clamp gently so at least 48px of the PDF page always remains inside the modal host
      const minVisX = Math.min(48, renderedW, nextHostW);
      const minVisY = Math.min(48, renderedH, nextHostH);
      const minNormX = (minVisX - nextHostW * 0.5) / renderedW;
      const maxNormX = (nextHostW * 0.5 + renderedW - minVisX) / renderedW;
      const minNormY = (minVisY - nextHostH * 0.5) / renderedH;
      const maxNormY = (nextHostH * 0.5 + renderedH - minVisY) / renderedH;

      const nextView: RevDateRememberedView = {
        zoom: d.zoom,
        normCenterX: clamp(rawNormX, minNormX, maxNormX),
        normCenterY: clamp(rawNormY, minNormY, maxNormY),
      };

      hostSizeRef.current = { w: nextHostW, h: nextHostH };
      setHostSize({ w: nextHostW, h: nextHostH });
      viewStateRef.current = nextView;
      setViewState(nextView);
      return nextView;
    };

    const handleResizeMove = (e: PointerEvent) => {
      const d = resizeDragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;

      const dx = e.clientX - d.startX;
      const dy = e.clientY - d.startY;
      const vpRect = getPdfViewportRect(viewportRef);
      const { vw, vh, ribbonBottom } = getViewportAndRibbonBounds();
      const snapSettings = loadUiSnapSettings();
      const snapRadius = snapSettings.uiSnapEnabled && !e.ctrlKey ? snapSettings.uiSnapRadiusPx : 0;

      let left = d.orig.x;
      let top = d.orig.y;
      let right = d.orig.x + d.orig.width;
      let bottom = d.orig.y + d.orig.height;

      if (d.dir.includes('e')) {
        right = clamp(d.orig.x + d.orig.width + dx, left + MIN_MODAL_WIDTH, vw);
        if (snapRadius > 0) {
          if (Math.abs(right - vpRect.right) <= snapRadius) right = vpRect.right;
          else if (Math.abs(right - vw) <= snapRadius) right = vw;
        }
      } else if (d.dir.includes('w')) {
        left = clamp(d.orig.x + dx, 0, right - MIN_MODAL_WIDTH);
        if (snapRadius > 0) {
          if (Math.abs(left - vpRect.left) <= snapRadius) left = vpRect.left;
          else if (Math.abs(left) <= snapRadius) left = 0;
        }
      }

      if (d.dir.includes('s')) {
        bottom = clamp(d.orig.y + d.orig.height + dy, top + MIN_MODAL_HEIGHT, vh);
        if (snapRadius > 0) {
          if (Math.abs(bottom - vpRect.bottom) <= snapRadius) bottom = vpRect.bottom;
          else if (Math.abs(bottom - vh) <= snapRadius) bottom = vh;
        }
      } else if (d.dir.includes('n')) {
        top = clamp(d.orig.y + dy, 0, bottom - MIN_MODAL_HEIGHT);
        if (snapRadius > 0) {
          if (Math.abs(top - vpRect.top) <= snapRadius) top = vpRect.top;
          else if (Math.abs(top - ribbonBottom) <= snapRadius) top = ribbonBottom;
          else if (Math.abs(top) <= snapRadius) top = 0;
        }
      }

      const next: RevDateModalBounds = {
        x: Math.round(left),
        y: Math.round(top),
        width: Math.max(MIN_MODAL_WIDTH, Math.round(right - left)),
        height: Math.max(MIN_MODAL_HEIGHT, Math.round(bottom - top)),
      };
      latestResizeRef.current = next;
      setResizePreview(next);
      applyLockedScreenCenterForBounds(d, next);
    };

    const handleResizeEnd = (e: PointerEvent) => {
      const d = resizeDragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;
      resizeDragRef.current = null;
      const committed = latestResizeRef.current;
      latestResizeRef.current = null;
      setResizePreview(null);
      setIsResizing(false);
      if (committed) {
        const finalView = applyLockedScreenCenterForBounds(d, committed);
        if (latestPropsRef.current.rememberedView) {
          persistRememberedViewRef.current(finalView);
        }
        onUpdateStateRef.current((prev) => ({ ...prev, bounds: committed }));
        commitCurrentAnchor({
          x: committed.x,
          y: committed.y,
          width: committed.width,
          height: state.isMinimized ? HEADER_HEIGHT_PX : committed.height,
        });
      }
    };

    window.addEventListener('pointermove', handleResizeMove);
    window.addEventListener('pointerup', handleResizeEnd);
    window.addEventListener('pointercancel', handleResizeEnd);
    return () => {
      window.removeEventListener('pointermove', handleResizeMove);
      window.removeEventListener('pointerup', handleResizeEnd);
      window.removeEventListener('pointercancel', handleResizeEnd);
    };
  }, [isResizing, viewportRef, commitCurrentAnchor, state.isMinimized]);

  const startResize = (dir: ResizeDir) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (state.isMaximized || state.isMinimized) return;
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    stopPanAnimation();
    const orig = { ...activeBounds };
    const curView = viewStateRef.current;
    const origHostW = Math.max(1, hostSizeRef.current.w);
    const origHostH = Math.max(1, hostSizeRef.current.h);
    const renderedPageW = Math.max(1, resolvedPageDim.width * curView.zoom);
    const renderedPageH = Math.max(1, resolvedPageDim.height * curView.zoom);
    const origPageScreenX = orig.x + (origHostW * 0.5 - curView.normCenterX * renderedPageW);
    const origPageScreenY =
      orig.y + HEADER_HEIGHT_PX + (origHostH * 0.5 - curView.normCenterY * renderedPageH);

    resizeDragRef.current = {
      dir,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      orig,
      origHostW,
      origHostH,
      origPageScreenX,
      origPageScreenY,
      renderedPageW,
      renderedPageH,
      zoom: curView.zoom,
    };
    latestResizeRef.current = orig;
    setIsResizing(true);
  };

  // =========================================================================
  // Independent Modal Viewport State (Zoom, Pan, Smooth Animation, Render)
  // =========================================================================
  const [viewState, setViewState] = useState<RevDateRememberedView>(() => ({
    zoom: state.rememberedView?.zoom ?? computeInitialZoom(resolvedPageDim.width),
    normCenterX: state.rememberedView?.normCenterX ?? 0.92,
    normCenterY: state.rememberedView?.normCenterY ?? 0.65,
  }));
  const viewStateRef = useRef<RevDateRememberedView>(viewState);
  viewStateRef.current = viewState;

  const [hostSize, setHostSize] = useState<{ w: number; h: number }>({
    w: Math.max(120, activeBounds.width),
    h: Math.max(120, activeBounds.height - HEADER_HEIGHT_PX),
  });
  const hostSizeRef = useRef(hostSize);
  hostSizeRef.current = hostSize;

  useEffect(() => {
    const el = canvasHostRef.current;
    if (!el || state.isMinimized || !state.open) return;
    const updateSize = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        setHostSize({ w: r.width, h: r.height });
      }
    };
    updateSize();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(updateSize);
      ro.observe(el);
      return () => ro.disconnect();
    }
  }, [state.open, state.isMinimized, state.isMaximized, activeBounds.width, activeBounds.height]);

  const [isPageRendered, setIsPageRendered] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [isScanningTitleBlock, setIsScanningTitleBlock] = useState(false);
  const [activeHighlightMatch, setActiveHighlightMatch] = useState<RevDateKeywordMatch | null>(
    null
  );
  const [pendingOcrJump, setPendingOcrJump] = useState<{
    match: RevDateKeywordMatch;
    targetCenter: { normCenterX: number; normCenterY: number };
  } | null>(null);

  // Monotonically incrementing request ID, lastLoadedKey guard & cancellation handles
  const requestIdRef = useRef(0);
  const lastLoadedKeyRef = useRef<string | null>(null);
  const activeAbortRef = useRef<AbortController | null>(null);
  const activePdfRenderTaskRef = useRef<RenderTask | null>(null);
  const hiResReqIdRef = useRef(0);
  const activeHiResPdfTaskRef = useRef<RenderTask | null>(null);
  const userInteractedForRequestRef = useRef(false);
  const panAnimRafRef = useRef<number | null>(null);
  const wheelPersistTimerRef = useRef<number | null>(null);
  const renderedBackingScaleRef = useRef<number>(0);
  const renderedPageKeyRef = useRef<string>('');
  const storedCacheKeysRef = useRef<Set<string>>(new Set());
  const backingCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const hiResBackingCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [hiResRegion, setHiResRegion] = useState<HiResRegionMeta | null>(null);
  const hiResRegionRef = useRef<HiResRegionMeta | null>(null);
  hiResRegionRef.current = hiResRegion;

  const stopPanAnimation = useCallback(() => {
    if (panAnimRafRef.current !== null) {
      window.cancelAnimationFrame(panAnimRafRef.current);
      panAnimRafRef.current = null;
    }
  }, []);

  const clearWheelPersistTimer = useCallback(() => {
    if (wheelPersistTimerRef.current !== null) {
      window.clearTimeout(wheelPersistTimerRef.current);
      wheelPersistTimerRef.current = null;
    }
  }, []);

  // Stable callback (reads onUpdateStateRef) — never causes downstream effect re-runs
  const persistRememberedView = useCallback((nextView: RevDateRememberedView) => {
    clearWheelPersistTimer();
    const rounded: RevDateRememberedView = {
      zoom: Math.round(nextView.zoom * 10000) / 10000,
      normCenterX: Math.round(nextView.normCenterX * 100000) / 100000,
      normCenterY: Math.round(nextView.normCenterY * 100000) / 100000,
    };
    pendingRememberedViewRef.current = null;
    latestPropsRef.current.rememberedView = rounded;
    onUpdateStateRef.current((prev) => {
      const cur = prev.rememberedView;
      if (
        cur &&
        cur.zoom === rounded.zoom &&
        cur.normCenterX === rounded.normCenterX &&
        cur.normCenterY === rounded.normCenterY
      ) {
        return prev;
      }
      return {
        ...prev,
        rememberedView: rounded,
      };
    });
  }, [clearWheelPersistTimer]);
  persistRememberedViewRef.current = persistRememberedView;

  const scheduleDebouncedPersistView = useCallback(
    (nextView: RevDateRememberedView, delayMs = 240) => {
      clearWheelPersistTimer();
      const rounded: RevDateRememberedView = {
        zoom: Math.round(nextView.zoom * 10000) / 10000,
        normCenterX: Math.round(nextView.normCenterX * 100000) / 100000,
        normCenterY: Math.round(nextView.normCenterY * 100000) / 100000,
      };
      // Keep ref immediately up to date in case user switches pages before timer settles
      pendingRememberedViewRef.current = rounded;
      latestPropsRef.current.rememberedView = rounded;
      wheelPersistTimerRef.current = window.setTimeout(() => {
        wheelPersistTimerRef.current = null;
        persistRememberedView(viewStateRef.current);
      }, delayMs);
    },
    [clearWheelPersistTimer, persistRememberedView]
  );

  const smoothPanTo = useCallback(
    (target: { normCenterX: number; normCenterY: number }, saveToMemory = false) => {
      stopPanAnimation();
      const startX = viewStateRef.current.normCenterX;
      const startY = viewStateRef.current.normCenterY;
      const endX = clamp(target.normCenterX, 0, 1);
      const endY = clamp(target.normCenterY, 0, 1);
      const durationMs = 260;
      const startTime = performance.now();

      const step = (now: number) => {
        const t = Math.min(1, (now - startTime) / durationMs);
        // Cubic ease-out
        const eased = 1 - Math.pow(1 - t, 3);
        const curX = startX + (endX - startX) * eased;
        const curY = startY + (endY - startY) * eased;
        setViewState((prev) => ({
          ...prev,
          normCenterX: curX,
          normCenterY: curY,
        }));
        if (t < 1) {
          panAnimRafRef.current = window.requestAnimationFrame(step);
        } else {
          panAnimRafRef.current = null;
          if (saveToMemory) {
            persistRememberedView({
              zoom: viewStateRef.current.zoom,
              normCenterX: endX,
              normCenterY: endY,
            });
          }
        }
      };

      panAnimRafRef.current = window.requestAnimationFrame(step);
    },
    [stopPanAnimation, persistRememberedView]
  );

  // Paint backing canvas onto visible display canvas whenever backing canvas or visibility updates
  const paintDisplayCanvasFromBacking = useCallback(() => {
    const src = backingCanvasRef.current;
    const dst = displayCanvasRef.current;
    if (!src || !dst || src.width <= 0 || src.height <= 0) return;
    if (dst.width !== src.width || dst.height !== src.height) {
      dst.width = src.width;
      dst.height = src.height;
    }
    const ctx = dst.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, dst.width, dst.height);
    ctx.drawImage(src, 0, 0);
  }, []);

  const paintHiResCanvasFromBacking = useCallback(() => {
    const src = hiResBackingCanvasRef.current;
    const dst = hiResCanvasRef.current;
    if (!src || !dst || src.width <= 0 || src.height <= 0) return;
    if (dst.width !== src.width || dst.height !== src.height) {
      dst.width = src.width;
      dst.height = src.height;
    }
    const ctx = dst.getContext('2d', { alpha: false });
    if (!ctx) return;
    ctx.clearRect(0, 0, dst.width, dst.height);
    ctx.drawImage(src, 0, 0);
  }, []);

  // Re-paint when restoring from minimized state or when hi-res overlay mounts
  useEffect(() => {
    if (state.open && !state.isMinimized && isPageRendered) {
      paintDisplayCanvasFromBacking();
    }
  }, [state.open, state.isMinimized, isPageRendered, paintDisplayCanvasFromBacking]);

  useLayoutEffect(() => {
    if (state.open && !state.isMinimized && isPageRendered && hiResRegion) {
      paintHiResCanvasFromBacking();
    }
  }, [state.open, state.isMinimized, isPageRendered, hiResRegion, paintHiResCanvasFromBacking]);

  // Helper: compute backing scale targets matching PdfPageCanvas L1 units
  const computeBackingScaleTargets = useCallback(
    (pageW: number, pageH: number, desiredCssScale: number) => {
      const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
      const inspectCssScale = latestPropsRef.current.blueprintInspectScale;
      const effectiveCssScale = Math.max(desiredCssScale, inspectCssScale);

      const rawBackingScale = effectiveCssScale * dpr;
      const maxDim = Math.max(1, pageW, pageH);
      const resolvedMaxDimPx = pageRenderCache.resolveSinglePassMaxDimPx(
        pageW,
        pageH,
        rawBackingScale,
        4096
      );
      let cappedAtMaxDim = maxDim * rawBackingScale > resolvedMaxDimPx;
      let targetBackingScale = cappedAtMaxDim ? resolvedMaxDimPx / maxDim : rawBackingScale;
      if (
        Math.round(pageW * targetBackingScale) * Math.round(pageH * targetBackingScale) >
        16_777_216
      ) {
        cappedAtMaxDim = maxDim * rawBackingScale > 4096;
        targetBackingScale = cappedAtMaxDim ? 4096 / maxDim : rawBackingScale;
      }

      const inspectBackingScale =
        resolveInspectBackingScale(inspectCssScale, pageW, pageH, dpr) * dpr;
      const minAcceptableBackingScale = Math.min(targetBackingScale, inspectBackingScale);

      return {
        effectiveCssScale,
        targetBackingScale,
        inspectBackingScale,
        minAcceptableBackingScale,
        cappedAtMaxDim,
      };
    },
    []
  );

  // Synchronous L1 cache hit probe & paint (zero re-render, NEVER writes back to cache)
  const tryPaintFromSharedL1CacheSync = useCallback(
    (
      tabId: string,
      revision: number,
      pageNum: number,
      pageW: number,
      pageH: number,
      desiredCssScale: number
    ): boolean => {
      const { minAcceptableBackingScale } = computeBackingScaleTargets(
        pageW,
        pageH,
        desiredCssScale
      );
      const cachedL1 = pageRenderCache.getL1EntryAtLeastScale(
        tabId,
        revision,
        pageNum,
        minAcceptableBackingScale,
        0.05
      );
      if (!cachedL1 || cachedL1.width <= 0 || cachedL1.height <= 0) {
        return false;
      }
      const backing = backingCanvasRef.current ?? document.createElement('canvas');
      backing.width = cachedL1.width;
      backing.height = cachedL1.height;
      const bCtx = backing.getContext('2d', { alpha: false });
      if (!bCtx) return false;
      bCtx.fillStyle = '#FFFFFF';
      bCtx.fillRect(0, 0, backing.width, backing.height);
      bCtx.drawImage(cachedL1.bitmap, 0, 0);
      backingCanvasRef.current = backing;
      renderedBackingScaleRef.current = cachedL1.scale;
      renderedPageKeyRef.current = `${tabId}:${revision}:${pageNum}`;
      paintDisplayCanvasFromBacking();
      return true;
    },
    [computeBackingScaleTargets, paintDisplayCanvasFromBacking]
  );

  // Core helper: obtain or render `pageNum` at >= targetScale, reading/writing shared `pageRenderCache`
  const renderPageIntoBackingCanvas = useCallback(
    async (params: {
      reqId: number;
      tabId: string;
      revision: number;
      pageNum: number;
      pageW: number;
      pageH: number;
      desiredCssScale: number;
      signal: AbortSignal;
      skipCacheLookup?: boolean;
    }): Promise<boolean> => {
      const {
        reqId,
        tabId,
        revision,
        pageNum,
        pageW,
        pageH,
        desiredCssScale,
        signal,
        skipCacheLookup = false,
      } = params;
      const isCancelled = () => requestIdRef.current !== reqId || signal.aborted;

      const {
        effectiveCssScale,
        targetBackingScale,
        inspectBackingScale,
        cappedAtMaxDim,
      } = computeBackingScaleTargets(pageW, pageH, desiredCssScale);

      // 1. Check shared pageRenderCache first: zero re-render and ZERO write-back when retrieved from cache!
      if (!skipCacheLookup) {
        if (tryPaintFromSharedL1CacheSync(tabId, revision, pageNum, pageW, pageH, desiredCssScale)) {
          return !isCancelled();
        }
      }

      if (isCancelled()) return false;

      // 2. Render fresh via PDFium (desktop) or PDF.js, then store newly rendered bitmap ONCE into pageRenderCache
      const widthPx = Math.max(1, Math.round(pageW * targetBackingScale));
      const heightPx = Math.max(1, Math.round(pageH * targetBackingScale));
      const storeDedupeKey = `${tabId}:${revision}:${pageNum}:${Math.round(targetBackingScale * 1000)}`;

      const canStoreNewlyRendered = (): boolean => {
        if (isCancelled()) return false;
        if (targetBackingScale < inspectBackingScale * 0.94) return false;
        if (storedCacheKeysRef.current.has(storeDedupeKey)) return false;
        // Do not overwrite an existing equal-or-higher-res L1 bitmap
        const existingAtOrAbove = pageRenderCache.getL1EntryAtLeastScale(
          tabId,
          revision,
          pageNum,
          targetBackingScale,
          0.02
        );
        return !existingAtOrAbove;
      };

      // Try desktop PDFium fast renderer first if active
      if (latestPropsRef.current.isDesktopPdfiumActive && pageRenderCache.isPdfiumAvailable()) {
        try {
          const activeRev = pageRenderCache.getPdfiumDocRevision(tabId, revision);
          const registered =
            pageRenderCache.isPdfiumDocRegistered(tabId, activeRev) ||
            (await pageRenderCache.waitForPdfiumDocRegistered(tabId, activeRev));
          if (registered && !isCancelled()) {
            const bmp = await pageRenderCache.renderPageToImageBitmapViaPdfium({
              docKey: tabId,
              revision: activeRev,
              pageIndex: pageNum - 1,
              widthPx,
              heightPx,
              tier: 'fg',
            });
            if (isCancelled()) {
              try {
                bmp.close();
              } catch {
                // ignore
              }
              return false;
            }
            const backing = backingCanvasRef.current ?? document.createElement('canvas');
            backing.width = bmp.width;
            backing.height = bmp.height;
            const bCtx = backing.getContext('2d', { alpha: false });
            if (bCtx) {
              bCtx.fillStyle = '#FFFFFF';
              bCtx.fillRect(0, 0, backing.width, backing.height);
              bCtx.drawImage(bmp, 0, 0);
              backingCanvasRef.current = backing;
              renderedBackingScaleRef.current = targetBackingScale;
              renderedPageKeyRef.current = `${tabId}:${revision}:${pageNum}`;
              paintDisplayCanvasFromBacking();
            }

            // Store the newly rendered ImageBitmap ONCE into pageRenderCache if >= Inspect Zoom
            if (canStoreNewlyRendered()) {
              storedCacheKeysRef.current.add(storeDedupeKey);
              pageRenderCache.putL1Bitmap(
                tabId,
                revision,
                pageNum,
                bmp,
                targetBackingScale,
                undefined,
                { cappedAtMaxDim, targetActiveScale: effectiveCssScale }
              );
            } else {
              try {
                bmp.close();
              } catch {
                // ignore
              }
            }
            return true;
          }
        } catch {
          if (isCancelled()) return false;
          // Fall through cleanly to PDF.js render
        }
      }

      // PDF.js render path
      const doc =
        latestPropsRef.current.pdfDoc ?? (await ensurePdfJsDoc(tabId, 'rev-date-modal-render'));
      if (!doc || isCancelled()) return false;
      if (pageNum < 1 || pageNum > doc.numPages) return false;

      const page = await doc.getPage(pageNum);
      if (isCancelled()) return false;

      const baseVp = page.getViewport({ scale: 1 });
      const actualW = Math.max(1, baseVp.width);
      const actualH = Math.max(1, baseVp.height);
      const vp = page.getViewport({ scale: targetBackingScale });
      const offscreen = document.createElement('canvas');
      offscreen.width = Math.max(1, Math.round(vp.width));
      offscreen.height = Math.max(1, Math.round(vp.height));
      const ctx = offscreen.getContext('2d', { alpha: false });
      if (!ctx) return false;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, offscreen.width, offscreen.height);

      const renderTask = page.render({ canvasContext: ctx, canvas: offscreen, viewport: vp });
      activePdfRenderTaskRef.current = renderTask;
      try {
        await renderTask.promise;
      } catch (err) {
        if (isCancelled()) return false;
        throw err;
      } finally {
        if (activePdfRenderTaskRef.current === renderTask) {
          activePdfRenderTaskRef.current = null;
        }
      }

      if (isCancelled()) return false;

      if (Math.abs(actualW - pageW) > 1.5 || Math.abs(actualH - pageH) > 1.5) {
        setResolvedPageDim({ width: actualW, height: actualH });
      }

      backingCanvasRef.current = offscreen;
      renderedBackingScaleRef.current = targetBackingScale;
      renderedPageKeyRef.current = `${tabId}:${revision}:${pageNum}`;
      paintDisplayCanvasFromBacking();

      // Store newly rendered bitmap ONCE into shared pageRenderCache
      if (canStoreNewlyRendered()) {
        storedCacheKeysRef.current.add(storeDedupeKey);
        void pageRenderCache.putL1FromCanvas(
          tabId,
          revision,
          pageNum,
          offscreen,
          targetBackingScale,
          undefined,
          { cappedAtMaxDim, targetActiveScale: effectiveCssScale }
        );
      }
      return true;
    },
    [computeBackingScaleTargets, tryPaintFromSharedL1CacheSync, paintDisplayCanvasFromBacking]
  );

  // High-zoom crisp visible-viewport region renderer (supports up to 3200% sharpness with zero flash).
  // Renders ONLY the visible modal rect (+ overscan) into a fresh offscreen buffer and swaps atomically.
  const renderCrispViewportRegion = useCallback(
    async (params: {
      reqId: number;
      hiResId: number;
      tabId: string;
      revision: number;
      pageNum: number;
      pageW: number;
      pageH: number;
      zoom: number;
      normCenterX: number;
      normCenterY: number;
      hostW: number;
      hostH: number;
      signal: AbortSignal;
    }): Promise<void> => {
      const {
        reqId,
        hiResId,
        tabId,
        revision,
        pageNum,
        pageW,
        pageH,
        zoom,
        normCenterX,
        normCenterY,
        hostW,
        hostH,
        signal,
      } = params;
      const isCancelled = () =>
        requestIdRef.current !== reqId || hiResReqIdRef.current !== hiResId || signal.aborted;

      const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
      const renderedW = Math.max(1, pageW * zoom);
      const renderedH = Math.max(1, pageH * zoom);
      const pageLeft = hostW * 0.5 - normCenterX * renderedW;
      const pageTop = hostH * 0.5 - normCenterY * renderedH;

      const overscanCss = Math.min(120, Math.max(48, Math.round(Math.max(hostW, hostH) * 0.14)));
      const nX0 = clamp((-pageLeft - overscanCss) / renderedW, 0, 1);
      const nY0 = clamp((-pageTop - overscanCss) / renderedH, 0, 1);
      const nX1 = clamp((hostW - pageLeft + overscanCss) / renderedW, 0, 1);
      const nY1 = clamp((hostH - pageTop + overscanCss) / renderedH, 0, 1);
      if (nX1 - nX0 < 0.0005 || nY1 - nY0 < 0.0005) return;

      let targetScale = zoom * dpr;
      const estClipW = (nX1 - nX0) * pageW * targetScale;
      const estClipH = (nY1 - nY0) * pageH * targetScale;
      const maxEdge = Math.max(1, estClipW, estClipH);
      if (maxEdge > 4096) {
        targetScale *= 4096 / maxEdge;
      }
      const estArea = ((nX1 - nX0) * pageW * targetScale) * ((nY1 - nY0) * pageH * targetScale);
      if (estArea > 16_777_216) {
        targetScale *= Math.sqrt(16_777_216 / estArea);
      }

      const fullW = Math.max(1, Math.round(pageW * targetScale));
      const fullH = Math.max(1, Math.round(pageH * targetScale));
      const clipX = Math.max(0, Math.floor(nX0 * fullW));
      const clipY = Math.max(0, Math.floor(nY0 * fullH));
      const clipRight = Math.min(fullW, Math.ceil(nX1 * fullW));
      const clipBottom = Math.min(fullH, Math.ceil(nY1 * fullH));
      const clipW = Math.max(1, clipRight - clipX);
      const clipH = Math.max(1, clipBottom - clipY);
      const pageKey = `${tabId}:${revision}:${pageNum}`;

      const commitHiResCanvas = (offscreen: HTMLCanvasElement) => {
        if (isCancelled()) return;
        hiResBackingCanvasRef.current = offscreen;
        const nextMeta: HiResRegionMeta = {
          pageKey,
          scale: targetScale,
          normX: clipX / fullW,
          normY: clipY / fullH,
          normW: clipW / fullW,
          normH: clipH / fullH,
        };
        hiResRegionRef.current = nextMeta;
        setHiResRegion(nextMeta);
        paintHiResCanvasFromBacking();
      };

      // 1. Desktop PDFium clipped region fast path
      if (latestPropsRef.current.isDesktopPdfiumActive && pageRenderCache.isPdfiumAvailable()) {
        try {
          const activeRev = pageRenderCache.getPdfiumDocRevision(tabId, revision);
          const registered =
            pageRenderCache.isPdfiumDocRegistered(tabId, activeRev) ||
            (await pageRenderCache.waitForPdfiumDocRegistered(tabId, activeRev));
          if (registered && !isCancelled()) {
            const bmp = await pageRenderCache.renderPageToImageBitmapViaPdfium({
              docKey: tabId,
              revision: activeRev,
              pageIndex: pageNum - 1,
              widthPx: fullW,
              heightPx: fullH,
              clipX,
              clipY,
              clipW,
              clipH,
              tier: 'fg',
            });
            if (isCancelled()) {
              try {
                bmp.close();
              } catch {
                // ignore
              }
              return;
            }
            const offscreen = document.createElement('canvas');
            offscreen.width = bmp.width;
            offscreen.height = bmp.height;
            const ctx = offscreen.getContext('2d', { alpha: false });
            if (ctx) {
              ctx.fillStyle = '#FFFFFF';
              ctx.fillRect(0, 0, offscreen.width, offscreen.height);
              ctx.drawImage(bmp, 0, 0);
              commitHiResCanvas(offscreen);
            }
            try {
              bmp.close();
            } catch {
              // ignore
            }
            return;
          }
        } catch {
          if (isCancelled()) return;
          // Fall through to PDF.js clipped viewport transform
        }
      }

      // 2. PDF.js clipped offscreen viewport transform path
      try {
        const doc =
          latestPropsRef.current.pdfDoc ?? (await ensurePdfJsDoc(tabId, 'rev-date-hires-region'));
        if (!doc || isCancelled()) return;
        if (pageNum < 1 || pageNum > doc.numPages) return;
        const page = await doc.getPage(pageNum);
        if (isCancelled()) return;

        try {
          activeHiResPdfTaskRef.current?.cancel();
        } catch {
          // ignore
        }

        const vp = page.getViewport({ scale: targetScale });
        const offscreen = document.createElement('canvas');
        offscreen.width = clipW;
        offscreen.height = clipH;
        const ctx = offscreen.getContext('2d', { alpha: false });
        if (!ctx) return;
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, offscreen.width, offscreen.height);

        const renderTask = page.render({
          canvasContext: ctx,
          canvas: offscreen,
          viewport: vp,
          transform: [1, 0, 0, 1, -clipX, -clipY],
        });
        activeHiResPdfTaskRef.current = renderTask;
        try {
          await renderTask.promise;
        } catch {
          return;
        } finally {
          if (activeHiResPdfTaskRef.current === renderTask) {
            activeHiResPdfTaskRef.current = null;
          }
        }
        commitHiResCanvas(offscreen);
      } catch {
        // Non-fatal: base full-page canvas remains visible underneath
      }
    },
    [paintHiResCanvasFromBacking]
  );

  // =========================================================================
  // Progressive 4-Step Loading Pipeline — Runs ONLY when (open, activeDocTabId, targetPage) changes
  // =========================================================================
  useEffect(() => {
    if (!state.open || state.targetPage === null || !activeDocTabId) {
      lastLoadedKeyRef.current = null;
      requestIdRef.current += 1;
      activeAbortRef.current?.abort();
      activeAbortRef.current = null;
      try {
        activePdfRenderTaskRef.current?.cancel();
      } catch {
        // ignore
      }
      activePdfRenderTaskRef.current = null;
      stopPanAnimation();
      clearWheelPersistTimer();
      setIsScanningTitleBlock(false);
      setPendingOcrJump(null);
      latestPropsRef.current.onLoadingPageChange(null);
      return;
    }

    const loadKey = `${activeDocTabId}:${state.targetPage}`;
    if (lastLoadedKeyRef.current === loadKey) {
      // Already loaded/loading this exact (tabId, targetPage) — never re-run on unrelated re-renders
      return;
    }
    lastLoadedKeyRef.current = loadKey;

    const myReqId = ++requestIdRef.current;
    activeAbortRef.current?.abort();
    const abortCtrl = new AbortController();
    activeAbortRef.current = abortCtrl;
    try {
      activePdfRenderTaskRef.current?.cancel();
    } catch {
      // ignore
    }
    activePdfRenderTaskRef.current = null;
    stopPanAnimation();
    clearWheelPersistTimer();
    userInteractedForRequestRef.current = false;

    const pageNum = state.targetPage;
    const tabId = activeDocTabId;
    const revisionAtStart = latestPropsRef.current.pdfDocRevision;
    const isCancelled = () => requestIdRef.current !== myReqId || abortCtrl.signal.aborted;

    const knownDimAtStart =
      latestPropsRef.current.pageDimensions[pageNum] ||
      latestPropsRef.current.pageDimensions[1];
    const initialPageW = Math.max(1, knownDimAtStart?.width || 2592);
    const initialPageH = Math.max(1, knownDimAtStart?.height || 1728);
    const rememberedAtStart = latestPropsRef.current.rememberedView;
    const initialTargetZoom =
      rememberedAtStart?.zoom ?? computeInitialZoom(initialPageW);

    // Step 1 (0ms Instant Shell): check for immediate L1 cache hit BEFORE showing any loading spinner
    hiResReqIdRef.current += 1;
    try {
      activeHiResPdfTaskRef.current?.cancel();
    } catch {
      // ignore
    }
    activeHiResPdfTaskRef.current = null;
    hiResBackingCanvasRef.current = null;
    hiResRegionRef.current = null;
    setHiResRegion(null);
    setRenderError(null);
    setPendingOcrJump(null);
    setActiveHighlightMatch(null);
    setIsScanningTitleBlock(false);

    const immediateCacheHit = tryPaintFromSharedL1CacheSync(
      tabId,
      revisionAtStart,
      pageNum,
      initialPageW,
      initialPageH,
      initialTargetZoom
    );

    if (immediateCacheHit) {
      setIsPageRendered(true);
      latestPropsRef.current.onLoadingPageChange(null);
    } else {
      setIsPageRendered(false);
      latestPropsRef.current.onLoadingPageChange(pageNum);
    }

    const runPipeline = async () => {
      try {
        let pageW = initialPageW;
        let pageH = initialPageH;

        if (!knownDimAtStart && latestPropsRef.current.pdfDoc) {
          try {
            const p = await latestPropsRef.current.pdfDoc.getPage(pageNum);
            if (isCancelled()) return;
            const vp1 = p.getViewport({ scale: 1 });
            if (vp1.width > 0 && vp1.height > 0) {
              pageW = vp1.width;
              pageH = vp1.height;
              setResolvedPageDim({ width: pageW, height: pageH });
            }
          } catch {
            // keep fallback dimensions
          }
        }

        const remembered = rememberedAtStart;
        const targetZoom = remembered?.zoom ?? computeInitialZoom(pageW);
        const region = resolveTitleBlockSearchRegion(
          tabId,
          revisionAtStart,
          pageNum,
          pageW,
          pageH
        );
        const vpW = Math.max(120, hostSizeRef.current.w);
        const vpH = Math.max(120, hostSizeRef.current.h);

        // Step 2 (~5-15ms Fast Search, ONLY when no remembered pan/zoom exists yet)
        let fastMatch: RevDateKeywordMatch | null = null;
        const pageOcrAtStart = latestPropsRef.current.ocrBlocksByPage[pageNum] || [];

        if (!remembered) {
          fastMatch = await runFastRevDateBackgroundSearchWordLevel({
            tabId,
            revision: revisionAtStart,
            pageNumber: pageNum,
            pageW,
            pageH,
            region,
            cachedOcrBlocks: pageOcrAtStart,
            pdfDoc: latestPropsRef.current.pdfDoc,
            isCancelled,
          });
          if (isCancelled()) return;
        }

        // Compute initial framing
        let initialCenter: { normCenterX: number; normCenterY: number };
        if (remembered) {
          initialCenter = {
            normCenterX: remembered.normCenterX,
            normCenterY: remembered.normCenterY,
          };
        } else if (fastMatch) {
          initialCenter = computeMatchFramingCenter({
            match: fastMatch,
            region,
            viewportW: vpW,
            viewportH: vpH,
            pageH,
            zoom: targetZoom,
          });
          setActiveHighlightMatch(fastMatch);
        } else {
          initialCenter = computeFallbackFramingCenter({
            region,
            viewportH: vpH,
            pageH,
            zoom: targetZoom,
          });
        }

        if (!userInteractedForRequestRef.current) {
          const nextInitView: RevDateRememberedView = {
            zoom: targetZoom,
            normCenterX: initialCenter.normCenterX,
            normCenterY: initialCenter.normCenterY,
          };
          viewStateRef.current = nextInitView;
          setViewState(nextInitView);
        }

        // Step 3: Render Page (skip if immediate L1 cache hit already painted!) & Clear Button Spinner
        if (!immediateCacheHit) {
          const ok = await renderPageIntoBackingCanvas({
            reqId: myReqId,
            tabId,
            revision: revisionAtStart,
            pageNum,
            pageW,
            pageH,
            desiredCssScale: targetZoom,
            signal: abortCtrl.signal,
          });

          if (isCancelled()) return;

          if (ok) {
            setIsPageRendered(true);
          } else {
            setRenderError('Unable to render page preview.');
          }
          latestPropsRef.current.onLoadingPageChange(null);
        } else {
          // Ensure display canvas has the backing bitmap painted after React renders
          paintDisplayCanvasFromBacking();
        }

        // Step 4: Cropped Accurate OCR (ONLY if no remembered view, no fast-search match, AND page has no cached ocrBlocks)
        if (!remembered && !fastMatch && pageOcrAtStart.length === 0) {
          setIsScanningTitleBlock(true);
          try {
            const doc =
              latestPropsRef.current.pdfDoc ??
              (await ensurePdfJsDoc(tabId, 'rev-date-cropped-ocr'));
            if (!doc || isCancelled()) return;
            const pageProxy = await doc.getPage(pageNum);
            if (isCancelled()) return;

            const rectPt = {
              left: region.sheetBoxLeft * pageW,
              top: 0,
              right: region.sheetBoxRight * pageW,
              bottom: region.sheetBoxTop * pageH,
            };

            const ocrBlocks = await getOcrGeometryEngine().recognizePdfRegion({
              page: pageProxy,
              pageNumber: pageNum,
              rectPt,
              signal: abortCtrl.signal,
            });

            if (isCancelled()) return;

            if (ocrBlocks.length > 0) {
              latestPropsRef.current.onMergePageOcrBlocks(tabId, pageNum, ocrBlocks);

              const ocrMatch = searchRevisionKeywordsInOcrBlocksWordLevel(
                ocrBlocks,
                region,
                pageW,
                pageH
              );
              if (ocrMatch && !isCancelled()) {
                const curZoom = viewStateRef.current.zoom;
                const targetCenter = computeMatchFramingCenter({
                  match: ocrMatch,
                  region,
                  viewportW: Math.max(120, hostSizeRef.current.w),
                  viewportH: Math.max(120, hostSizeRef.current.h),
                  pageH,
                  zoom: curZoom,
                });
                setActiveHighlightMatch(ocrMatch);

                if (!userInteractedForRequestRef.current) {
                  // Smoothly pan to frame the match since user hasn't manually moved the view yet
                  smoothPanTo(targetCenter, false);
                } else {
                  // User already started panning/zooming — do NOT yank their view; show non-intrusive pill
                  setPendingOcrJump({
                    match: ocrMatch,
                    targetCenter,
                  });
                }
              }
            }
          } catch (err) {
            if (!isCancelled() && (err as { name?: string })?.name !== 'AbortError') {
              console.warn('[RevisionDateModal] Cropped title-block OCR failed:', err);
            }
          } finally {
            if (!isCancelled()) {
              setIsScanningTitleBlock(false);
            }
          }
        }
      } catch (err) {
        if (!isCancelled()) {
          console.warn('[RevisionDateModal] Failed to load page:', err);
          setRenderError('Failed to load page preview.');
          latestPropsRef.current.onLoadingPageChange(null);
        }
      }
    };

    void runPipeline();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.open, activeDocTabId, state.targetPage]);

  // Clean up timers, abort controllers, animations & card spinner ONLY on unmount
  useEffect(() => {
    return () => {
      requestIdRef.current += 1;
      lastLoadedKeyRef.current = null;
      activeAbortRef.current?.abort();
      activeAbortRef.current = null;
      try {
        activePdfRenderTaskRef.current?.cancel();
      } catch {
        // ignore
      }
      activePdfRenderTaskRef.current = null;
      hiResReqIdRef.current += 1;
      try {
        activeHiResPdfTaskRef.current?.cancel();
      } catch {
        // ignore
      }
      activeHiResPdfTaskRef.current = null;
      stopPanAnimation();
      if (wheelPersistTimerRef.current !== null) {
        window.clearTimeout(wheelPersistTimerRef.current);
        wheelPersistTimerRef.current = null;
        persistRememberedView(viewStateRef.current);
      }
      latestPropsRef.current.onLoadingPageChange(null);
    };
  }, [stopPanAnimation, persistRememberedView]);

  // Debounced sharp re-render across ALL zoom levels (up to 3200%) & panning at high zoom.
  // Full-page base stays visible underneath for zero-flash transitions; crisp clipped region swaps atomically.
  useEffect(() => {
    if (
      !state.open ||
      state.isMinimized ||
      !isPageRendered ||
      !activeDocTabId ||
      state.targetPage === null
    ) {
      return;
    }
    const rev = latestPropsRef.current.pdfDocRevision;
    const pageKey = `${activeDocTabId}:${rev}:${state.targetPage}`;
    const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
    const neededBacking = viewState.zoom * dpr;
    const maxDim = Math.max(1, resolvedPageDim.width, resolvedPageDim.height);
    const singlePassCapPx = pageRenderCache.resolveSinglePassMaxDimPx(
      resolvedPageDim.width,
      resolvedPageDim.height,
      neededBacking,
      4096
    );
    const areaCapScale = Math.sqrt(
      16_777_216 / Math.max(1, resolvedPageDim.width * resolvedPageDim.height)
    );
    const singlePassMaxScale = Math.min(singlePassCapPx / maxDim, areaCapScale);

    // Case A: Full-page single-pass render can satisfy this zoom cleanly
    if (neededBacking <= singlePassMaxScale * 1.04) {
      const baseIsSharp =
        renderedPageKeyRef.current === pageKey &&
        renderedBackingScaleRef.current >= neededBacking * 0.88;
      if (baseIsSharp) {
        if (hiResRegionRef.current !== null) {
          hiResReqIdRef.current += 1;
          hiResBackingCanvasRef.current = null;
          hiResRegionRef.current = null;
          setHiResRegion(null);
        }
        return;
      }

      const reqIdAtSchedule = requestIdRef.current;
      const pageNum = state.targetPage;
      const timer = window.setTimeout(() => {
        if (requestIdRef.current !== reqIdAtSchedule || !activeAbortRef.current) return;
        void renderPageIntoBackingCanvas({
          reqId: reqIdAtSchedule,
          tabId: activeDocTabId,
          revision: rev,
          pageNum,
          pageW: resolvedPageDim.width,
          pageH: resolvedPageDim.height,
          desiredCssScale: viewState.zoom,
          signal: activeAbortRef.current.signal,
        }).then((ok) => {
          if (ok && requestIdRef.current === reqIdAtSchedule && hiResRegionRef.current !== null) {
            hiResBackingCanvasRef.current = null;
            hiResRegionRef.current = null;
            setHiResRegion(null);
          }
        });
      }, 180);
      return () => window.clearTimeout(timer);
    }

    // Case B: High zoom (> single-pass full-page cap, e.g. 200%-3200% on large blueprints):
    // Render crisp visible-viewport region at full zoom * dpr and re-render when panning outside covered rect
    const curHiRes = hiResRegionRef.current;
    const renderedW = Math.max(1, resolvedPageDim.width * viewState.zoom);
    const renderedH = Math.max(1, resolvedPageDim.height * viewState.zoom);
    const vpW = Math.max(1, hostSize.w);
    const vpH = Math.max(1, hostSize.h);
    const pageLeft = vpW * 0.5 - viewState.normCenterX * renderedW;
    const pageTop = vpH * 0.5 - viewState.normCenterY * renderedH;
    const visNX0 = clamp(-pageLeft / renderedW, 0, 1);
    const visNY0 = clamp(-pageTop / renderedH, 0, 1);
    const visNX1 = clamp((vpW - pageLeft) / renderedW, 0, 1);
    const visNY1 = clamp((vpH - pageTop) / renderedH, 0, 1);

    const eps = 0.001;
    const hiResCoversVisible =
      curHiRes !== null &&
      curHiRes.pageKey === pageKey &&
      curHiRes.scale >= neededBacking * 0.88 &&
      curHiRes.scale <= neededBacking * 1.65 &&
      curHiRes.normX <= visNX0 + eps &&
      curHiRes.normY <= visNY0 + eps &&
      curHiRes.normX + curHiRes.normW >= visNX1 - eps &&
      curHiRes.normY + curHiRes.normH >= visNY1 - eps;

    if (hiResCoversVisible) {
      return;
    }

    const reqIdAtSchedule = requestIdRef.current;
    const pageNum = state.targetPage;
    const timer = window.setTimeout(() => {
      if (requestIdRef.current !== reqIdAtSchedule || !activeAbortRef.current) return;
      const myHiResId = ++hiResReqIdRef.current;
      const liveView = viewStateRef.current;
      void renderCrispViewportRegion({
        reqId: reqIdAtSchedule,
        hiResId: myHiResId,
        tabId: activeDocTabId,
        revision: rev,
        pageNum,
        pageW: resolvedPageDim.width,
        pageH: resolvedPageDim.height,
        zoom: liveView.zoom,
        normCenterX: liveView.normCenterX,
        normCenterY: liveView.normCenterY,
        hostW: Math.max(1, hostSizeRef.current.w),
        hostH: Math.max(1, hostSizeRef.current.h),
        signal: activeAbortRef.current.signal,
      });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [
    state.open,
    state.isMinimized,
    state.targetPage,
    isPageRendered,
    activeDocTabId,
    viewState.zoom,
    viewState.normCenterX,
    viewState.normCenterY,
    hostSize.w,
    hostSize.h,
    resolvedPageDim.width,
    resolvedPageDim.height,
    renderPageIntoBackingCanvas,
    renderCrispViewportRegion,
  ]);

  // =========================================================================
  // Independent Drag-to-Pan & Wheel/Button Zoom Handlers (100% Local During Interaction)
  // =========================================================================
  const panDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origCenterX: number;
    origCenterY: number;
    didMove: boolean;
  } | null>(null);
  const [isPanning, setIsPanning] = useState(false);

  const handleCanvasPointerEnter = (e: React.PointerEvent<HTMLDivElement>) => {
    canvasCursorRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      inside: true,
    };
  };

  const handleCanvasPointerLeave = (e: React.PointerEvent<HTMLDivElement>) => {
    canvasCursorRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      inside: false,
    };
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    canvasCursorRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      inside: true,
    };
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    e.stopPropagation();
    stopPanAnimation();
    clearWheelPersistTimer();
    e.currentTarget.setPointerCapture(e.pointerId);
    panDragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origCenterX: viewStateRef.current.normCenterX,
      origCenterY: viewStateRef.current.normCenterY,
      didMove: false,
    };
    setIsPanning(true);
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    canvasCursorRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      inside: true,
    };
    const drag = panDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.didMove && Math.hypot(dx, dy) >= 2) {
      drag.didMove = true;
      userInteractedForRequestRef.current = true;
      activeZInspectRef.current = null;
      lockedZInspectReturnRef.current = null;
    }
    const renderedW = Math.max(1, resolvedPageDim.width * viewStateRef.current.zoom);
    const renderedH = Math.max(1, resolvedPageDim.height * viewStateRef.current.zoom);
    const nextX = clamp(drag.origCenterX - dx / renderedW, 0, 1);
    const nextY = clamp(drag.origCenterY - dy / renderedH, 0, 1);
    const nextView: RevDateRememberedView = {
      ...viewStateRef.current,
      normCenterX: nextX,
      normCenterY: nextY,
    };
    viewStateRef.current = nextView;
    setViewState(nextView);
  };

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = panDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    panDragRef.current = null;
    setIsPanning(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (drag.didMove) {
      // Commit remembered pan/zoom to parent ONCE on pointerup
      persistRememberedView(viewStateRef.current);
    }
  };

  // Native non-passive wheel listener matching main PDF viewport controls:
  // Ctrl/Cmd + wheel = cursor-anchored zoom; plain wheel = vertical/horizontal pan (Shift+wheel = horizontal pan).
  // Updates ONLY local state during wheel ticks; persists to parent ONCE on debounced settle!
  useEffect(() => {
    const host = canvasHostRef.current;
    if (!host || !state.open || state.isMinimized) return;

    const handleWheel = (e: WheelEvent) => {
      canvasCursorRef.current = {
        clientX: e.clientX,
        clientY: e.clientY,
        inside: true,
      };
      e.preventDefault();
      e.stopPropagation();
      stopPanAnimation();
      userInteractedForRequestRef.current = true;
      activeZInspectRef.current = null;
      lockedZInspectReturnRef.current = null;

      const cur = viewStateRef.current;

      if (e.ctrlKey || e.metaKey) {
        const nextZoom = computeWheelZoomScale(cur.zoom, e.deltaY, MIN_ZOOM, MAX_ZOOM);
        if (Math.abs(nextZoom - cur.zoom) < 0.0005) return;

        const rect = host.getBoundingClientRect();
        const cursorOffX = e.clientX - (rect.left + rect.width * 0.5);
        const cursorOffY = e.clientY - (rect.top + rect.height * 0.5);

        const nextView = computeCursorAnchoredNormalizedView({
          curZoom: cur.zoom,
          nextZoom,
          curNormCenterX: cur.normCenterX,
          curNormCenterY: cur.normCenterY,
          pageWidth: resolvedPageDim.width,
          pageHeight: resolvedPageDim.height,
          cursorOffsetX: cursorOffX,
          cursorOffsetY: cursorOffY,
        });
        setModalZoomMode('custom');
        viewStateRef.current = nextView;
        setViewState(nextView);
        scheduleDebouncedPersistView(nextView, 240);
        return;
      }

      // Smooth pan/scroll when Ctrl/Meta is not held
      const unitScale = e.deltaMode === 1 ? 28 : e.deltaMode === 2 ? Math.max(200, hostSizeRef.current.h) : 1;
      const rawDx = e.deltaX * unitScale;
      const rawDy = e.deltaY * unitScale;
      const panDx = e.shiftKey && e.deltaX === 0 ? rawDy : rawDx;
      const panDy = e.shiftKey && e.deltaX === 0 ? 0 : rawDy;

      const renderedW = Math.max(1, resolvedPageDim.width * cur.zoom);
      const renderedH = Math.max(1, resolvedPageDim.height * cur.zoom);
      const nextCenterX = clamp(cur.normCenterX + panDx / renderedW, 0, 1);
      const nextCenterY = clamp(cur.normCenterY + panDy / renderedH, 0, 1);

      if (
        Math.abs(nextCenterX - cur.normCenterX) < 0.00001 &&
        Math.abs(nextCenterY - cur.normCenterY) < 0.00001
      ) {
        return;
      }

      const nextView: RevDateRememberedView = {
        zoom: cur.zoom,
        normCenterX: nextCenterX,
        normCenterY: nextCenterY,
      };
      viewStateRef.current = nextView;
      setViewState(nextView);
      scheduleDebouncedPersistView(nextView, 240);
    };

    host.addEventListener('wheel', handleWheel, { passive: false });
    return () => host.removeEventListener('wheel', handleWheel);
  }, [
    state.open,
    state.isMinimized,
    resolvedPageDim.width,
    resolvedPageDim.height,
    stopPanAnimation,
    scheduleDebouncedPersistView,
  ]);

  const applyButtonZoom = useCallback(
    (nextZoomRaw: number, mode: ModalZoomMode = 'custom') => {
      stopPanAnimation();
      userInteractedForRequestRef.current = true;
      activeZInspectRef.current = null;
      lockedZInspectReturnRef.current = null;
      const nextZoom = clamp(nextZoomRaw, MIN_ZOOM, MAX_ZOOM);
      const nextView: RevDateRememberedView = {
        ...viewStateRef.current,
        zoom: nextZoom,
      };
      setModalZoomMode(mode);
      viewStateRef.current = nextView;
      setViewState(nextView);
      scheduleDebouncedPersistView(nextView, 180);
    },
    [stopPanAnimation, scheduleDebouncedPersistView]
  );

  const applyModalZoomAction = useCallback(
    (action: 'actual' | 'fit-page' | 'fit-width' | 'fit-visible') => {
      stopPanAnimation();
      userInteractedForRequestRef.current = true;
      activeZInspectRef.current = null;
      lockedZInspectReturnRef.current = null;

      const hostW = Math.max(60, hostSizeRef.current.w);
      const hostH = Math.max(60, hostSizeRef.current.h);
      const pageW = Math.max(1, resolvedPageDim.width);
      const pageH = Math.max(1, resolvedPageDim.height);
      const pad = 16;
      const cur = viewStateRef.current;

      let nextZoom = cur.zoom;
      let nextCenterX = cur.normCenterX;
      let nextCenterY = cur.normCenterY;

      if (action === 'actual') {
        nextZoom = 1.0;
      } else if (action === 'fit-page') {
        nextZoom = clamp(Math.min((hostW - pad) / pageW, (hostH - pad) / pageH), MIN_ZOOM, MAX_ZOOM);
        nextCenterX = 0.5;
        nextCenterY = 0.5;
      } else if (action === 'fit-width') {
        nextZoom = clamp((hostW - pad) / pageW, MIN_ZOOM, MAX_ZOOM);
        nextCenterX = 0.5;
        nextCenterY = clamp(cur.normCenterY, 0, 1);
      } else if (action === 'fit-visible') {
        const region = resolveTitleBlockSearchRegion(
          cacheTabId,
          latestPropsRef.current.pdfDocRevision,
          targetPage,
          pageW,
          pageH
        );
        const colW = Math.max(24, region.columnWidthPt);
        nextZoom = clamp((hostW - pad) / colW, MIN_ZOOM, MAX_ZOOM);
        nextCenterX = clamp((region.sheetBoxLeft + region.sheetBoxRight) * 0.5, 0, 1);
        nextCenterY = clamp(cur.normCenterY, 0, 1);
      }

      const nextView: RevDateRememberedView = {
        zoom: Number(nextZoom.toFixed(4)),
        normCenterX: nextCenterX,
        normCenterY: nextCenterY,
      };
      setModalZoomMode(action);
      viewStateRef.current = nextView;
      setViewState(nextView);
      scheduleDebouncedPersistView(nextView, 180);
    },
    [
      cacheTabId,
      targetPage,
      resolvedPageDim.width,
      resolvedPageDim.height,
      stopPanAnimation,
      scheduleDebouncedPersistView,
    ]
  );

  const handleToggleMaximize = useCallback(() => {
    stopPanAnimation();
    const nextMaximized = !state.isMaximized;
    const origBounds = activeBounds;
    const targetBounds: RevDateModalBounds = nextMaximized
      ? {
          x: 0,
          y: winSize.tabStripBottom,
          width: winSize.w,
          height: Math.max(MIN_MODAL_HEIGHT, winSize.h - winSize.tabStripBottom),
        }
      : savedBounds;

    if (!state.isMinimized) {
      const curView = viewStateRef.current;
      const origHostW = Math.max(1, hostSizeRef.current.w);
      const origHostH = Math.max(1, hostSizeRef.current.h);
      const nextHostW = Math.max(1, origHostW + (targetBounds.width - origBounds.width));
      const nextHostH = Math.max(1, origHostH + (targetBounds.height - origBounds.height));

      const renderedW = Math.max(1, resolvedPageDim.width * curView.zoom);
      const renderedH = Math.max(1, resolvedPageDim.height * curView.zoom);
      const origPageScreenX = origBounds.x + (origHostW * 0.5 - curView.normCenterX * renderedW);
      const origPageScreenY =
        origBounds.y + HEADER_HEIGHT_PX + (origHostH * 0.5 - curView.normCenterY * renderedH);

      const rawNormX = (targetBounds.x + nextHostW * 0.5 - origPageScreenX) / renderedW;
      const rawNormY =
        (targetBounds.y + HEADER_HEIGHT_PX + nextHostH * 0.5 - origPageScreenY) / renderedH;

      const minVisX = Math.min(48, renderedW, nextHostW);
      const minVisY = Math.min(48, renderedH, nextHostH);
      const minNormX = (minVisX - nextHostW * 0.5) / renderedW;
      const maxNormX = (nextHostW * 0.5 + renderedW - minVisX) / renderedW;
      const minNormY = (minVisY - nextHostH * 0.5) / renderedH;
      const maxNormY = (nextHostH * 0.5 + renderedH - minVisY) / renderedH;

      const nextView: RevDateRememberedView = {
        zoom: curView.zoom,
        normCenterX: clamp(rawNormX, minNormX, maxNormX),
        normCenterY: clamp(rawNormY, minNormY, maxNormY),
      };
      hostSizeRef.current = { w: nextHostW, h: nextHostH };
      setHostSize({ w: nextHostW, h: nextHostH });
      viewStateRef.current = nextView;
      setViewState(nextView);
      if (latestPropsRef.current.rememberedView) {
        scheduleDebouncedPersistView(nextView, 180);
      }
    }

    onUpdateStateRef.current((prev) => ({
      ...prev,
      isMaximized: !prev.isMaximized,
      isMinimized: false,
    }));
  }, [
    state.isMaximized,
    state.isMinimized,
    activeBounds,
    savedBounds,
    winSize.w,
    winSize.h,
    winSize.tabStripBottom,
    resolvedPageDim.width,
    resolvedPageDim.height,
    stopPanAnimation,
    scheduleDebouncedPersistView,
  ]);

  // Clear Z inspect return & hover state when switching document/page or closing/minimizing
  useEffect(() => {
    activeZInspectRef.current = null;
    lockedZInspectReturnRef.current = null;
    if (!state.open || state.isMinimized) {
      canvasCursorRef.current.inside = false;
    }
  }, [state.open, state.isMinimized, activeDocTabId, targetPage]);

  // Spring-Loaded `Z` Inspect Zoom (Tap <250ms to lock/toggle; Hold >=250ms to peek & restore exact view)
  // Mirrors useViewportZoomAndPan.ts and anchors at live cursor coordinates over canvasHostRef (or center if off-canvas).
  useEffect(() => {
    if (!state.open || state.isMinimized) return;

    const TAP_THRESHOLD_MS = 250;

    const isEditableElement = (el: Element | null): boolean => {
      if (!el) return false;
      const htmlEl = el as HTMLElement;
      if (htmlEl.isContentEditable || Boolean(htmlEl.closest('[contenteditable="true"]'))) {
        return true;
      }
      const tag = el.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    };

    const releaseZInspect = (forceRestore: boolean, upEventTimeStamp?: number) => {
      const saved = activeZInspectRef.current;
      if (!saved) return;
      const hasNativeTimestamps =
        typeof upEventTimeStamp === 'number' &&
        Number.isFinite(upEventTimeStamp) &&
        upEventTimeStamp > 0 &&
        typeof saved.downEventTimeStamp === 'number' &&
        Number.isFinite(saved.downEventTimeStamp) &&
        saved.downEventTimeStamp > 0 &&
        upEventTimeStamp >= saved.downEventTimeStamp;
      const heldMs = hasNativeTimestamps
        ? upEventTimeStamp - saved.downEventTimeStamp
        : performance.now() - saved.startedAt;
      activeZInspectRef.current = null;

      if (forceRestore || heldMs >= TAP_THRESHOLD_MS) {
        // Hold-to-peek release (or blur/visibilitychange): restore saved view cleanly
        lockedZInspectReturnRef.current = null;
        clearWheelPersistTimer();
        viewStateRef.current = saved.prevView;
        setViewState(saved.prevView);
      } else {
        // Quick tap (<250ms): stay locked at Inspect Zoom and persist view
        scheduleDebouncedPersistView(viewStateRef.current, 180);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat) return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== 'z') return;

      const activeEl = document.activeElement;
      const targetEl = e.target instanceof Element ? e.target : null;
      if (isEditableElement(activeEl) || isEditableElement(targetEl)) return;

      const panel = panelRef.current;
      if (!panel) return;
      const isCanvasHovered = canvasCursorRef.current.inside;
      const isPanelHovered = panel.matches(':hover');
      const isFocusedInside = activeEl !== null && panel.contains(activeEl);
      if (!isCanvasHovered && !isPanelHovered && !isFocusedInside) return;

      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      stopPanAnimation();
      clearWheelPersistTimer();
      userInteractedForRequestRef.current = true;

      const targetInspectZoom = clamp(blueprintInspectScale, MIN_ZOOM, MAX_ZOOM);

      // If already locked in a toggled Z Inspect state, tapping Z again restores the saved view
      if (
        lockedZInspectReturnRef.current !== null &&
        Math.abs(viewStateRef.current.zoom - targetInspectZoom) <= 0.01
      ) {
        const restoreView = lockedZInspectReturnRef.current;
        lockedZInspectReturnRef.current = null;
        activeZInspectRef.current = null;
        viewStateRef.current = restoreView;
        setViewState(restoreView);
        scheduleDebouncedPersistView(restoreView, 180);
        return;
      }

      // Compute cursor offset relative to canvasHostRef center (fallback to 0, 0 when off-canvas)
      let cursorOffsetX = 0;
      let cursorOffsetY = 0;
      const host = canvasHostRef.current;
      const cursor = canvasCursorRef.current;
      if (host && cursor.inside) {
        const hostRect = host.getBoundingClientRect();
        if (
          hostRect.width > 0 &&
          hostRect.height > 0 &&
          cursor.clientX >= hostRect.left &&
          cursor.clientX <= hostRect.right &&
          cursor.clientY >= hostRect.top &&
          cursor.clientY <= hostRect.bottom
        ) {
          cursorOffsetX = cursor.clientX - (hostRect.left + hostRect.width * 0.5);
          cursorOffsetY = cursor.clientY - (hostRect.top + hostRect.height * 0.5);
        }
      }

      const prevView: RevDateRememberedView = { ...viewStateRef.current };
      activeZInspectRef.current = {
        prevView,
        downEventTimeStamp: e.timeStamp,
        startedAt: performance.now(),
      };
      lockedZInspectReturnRef.current = prevView;

      const nextView = computeCursorAnchoredNormalizedView({
        curZoom: prevView.zoom,
        nextZoom: targetInspectZoom,
        curNormCenterX: prevView.normCenterX,
        curNormCenterY: prevView.normCenterY,
        pageWidth: resolvedPageDim.width,
        pageHeight: resolvedPageDim.height,
        cursorOffsetX,
        cursorOffsetY,
      });
      viewStateRef.current = nextView;
      setViewState(nextView);
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (
        (e.key.toLowerCase() === 'z' || e.code === 'KeyZ') &&
        activeZInspectRef.current !== null
      ) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        releaseZInspect(false, e.timeStamp);
      }
    };

    const onWindowBlur = () => {
      if (activeZInspectRef.current !== null) {
        releaseZInspect(true);
      }
    };

    const onVisibilityChange = () => {
      if (activeZInspectRef.current !== null) {
        releaseZInspect(true);
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      if (activeZInspectRef.current !== null) {
        releaseZInspect(true);
      }
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [
    state.open,
    state.isMinimized,
    blueprintInspectScale,
    resolvedPageDim.width,
    resolvedPageDim.height,
    stopPanAnimation,
    clearWheelPersistTimer,
    scheduleDebouncedPersistView,
  ]);

  const handleResetView = useCallback(() => {
    clearWheelPersistTimer();
    stopPanAnimation();
    activeZInspectRef.current = null;
    lockedZInspectReturnRef.current = null;
    pendingRememberedViewRef.current = null;
    latestPropsRef.current.rememberedView = null;
    userInteractedForRequestRef.current = false;
    setPendingOcrJump(null);
    onUpdateStateRef.current((prev) =>
      prev.rememberedView === null ? prev : { ...prev, rememberedView: null }
    );

    const region = resolveTitleBlockSearchRegion(
      cacheTabId,
      latestPropsRef.current.pdfDocRevision,
      targetPage,
      resolvedPageDim.width,
      resolvedPageDim.height
    );
    const initZ = computeInitialZoom(resolvedPageDim.width);
    const vpW = Math.max(120, hostSizeRef.current.w);
    const vpH = Math.max(120, hostSizeRef.current.h);

    const targetCenter = activeHighlightMatch
      ? computeMatchFramingCenter({
          match: activeHighlightMatch,
          region,
          viewportW: vpW,
          viewportH: vpH,
          pageH: resolvedPageDim.height,
          zoom: initZ,
        })
      : computeFallbackFramingCenter({
          region,
          viewportH: vpH,
          pageH: resolvedPageDim.height,
          zoom: initZ,
        });

    const resetView: RevDateRememberedView = {
      zoom: initZ,
      normCenterX: targetCenter.normCenterX,
      normCenterY: targetCenter.normCenterY,
    };
    viewStateRef.current = resetView;
    setViewState(resetView);

    // If no match was cached yet (e.g. page originally opened with a rememberedView), run fast search so Reset frames any match
    if (!activeHighlightMatch) {
      const resetReqId = requestIdRef.current;
      const revisionAtReset = latestPropsRef.current.pdfDocRevision;
      const pageOcr = latestPropsRef.current.ocrBlocksByPage[targetPage] || [];
      void runFastRevDateBackgroundSearchWordLevel({
        tabId: cacheTabId,
        revision: revisionAtReset,
        pageNumber: targetPage,
        pageW: resolvedPageDim.width,
        pageH: resolvedPageDim.height,
        region,
        cachedOcrBlocks: pageOcr,
        pdfDoc: latestPropsRef.current.pdfDoc,
        isCancelled: () => requestIdRef.current !== resetReqId,
      }).then((foundMatch) => {
        if (!foundMatch || requestIdRef.current !== resetReqId) return;
        setActiveHighlightMatch(foundMatch);
        if (userInteractedForRequestRef.current) return;
        const matchCenter = computeMatchFramingCenter({
          match: foundMatch,
          region,
          viewportW: Math.max(120, hostSizeRef.current.w),
          viewportH: Math.max(120, hostSizeRef.current.h),
          pageH: resolvedPageDim.height,
          zoom: viewStateRef.current.zoom,
        });
        const framedView: RevDateRememberedView = {
          zoom: viewStateRef.current.zoom,
          normCenterX: matchCenter.normCenterX,
          normCenterY: matchCenter.normCenterY,
        };
        viewStateRef.current = framedView;
        setViewState(framedView);
      });
    }
  }, [
    cacheTabId,
    targetPage,
    resolvedPageDim.width,
    resolvedPageDim.height,
    activeHighlightMatch,
    clearWheelPersistTimer,
    stopPanAnimation,
    computeInitialZoom,
  ]);

  // Rendered page geometry inside the modal canvas host
  const renderedPageW = resolvedPageDim.width * viewState.zoom;
  const renderedPageH = resolvedPageDim.height * viewState.zoom;
  const pageLeftPx = hostSize.w * 0.5 - viewState.normCenterX * renderedPageW;
  const pageTopPx = hostSize.h * 0.5 - viewState.normCenterY * renderedPageH;

  const zoomPercent = Math.round(viewState.zoom * 100);
  const titleLabel = sheetMeta?.sheetNumber
    ? `Rev. Date — ${sheetMeta.sheetNumber}`
    : `Rev. Date — Page ${targetPage}`;

  return (
    <OverlayPortal id={MODAL_ID} open={state.open}>
      {({ zIndex, bringToFront }) => (
        <div
          ref={panelRef}
          data-rev-date-modal="true"
          data-overlay-floating="true"
          onPointerDownCapture={bringToFront}
          style={{
            top: activeBounds.y,
            left: activeBounds.x,
            width: activeBounds.width,
            ...(state.isMinimized ? {} : { height: activeBounds.height }),
            zIndex,
          }}
          className="fixed flex flex-col select-none pointer-events-auto"
        >
          {/* Header Bar */}
          <div
            onPointerDown={handleHeaderPointerDown}
            onPointerMove={handleHeaderPointerMove}
            onPointerUp={handleHeaderPointerUp}
            onPointerCancel={handleHeaderPointerUp}
            title={state.isMaximized ? 'Revision Date Viewer (Maximized)' : 'Drag to move Revision Date modal'}
            style={
              state.isMaximized
                ? { borderRadius: 0 }
                : {
                    ...(flatCorners.tl ? { borderTopLeftRadius: 0 } : {}),
                    ...(flatCorners.tr ? { borderTopRightRadius: 0 } : {}),
                    ...(state.isMinimized && flatCorners.bl ? { borderBottomLeftRadius: 0 } : {}),
                    ...(state.isMinimized && flatCorners.br ? { borderBottomRightRadius: 0 } : {}),
                  }
            }
            className={`shrink-0 h-9 flex items-center justify-between gap-1.5 px-2.5 bg-slate-100 border border-slate-300 shadow-md ${
              state.isMaximized ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'
            } ${state.isMinimized ? 'rounded-lg' : 'rounded-t-lg'}`}
          >
            {/* Left: Grab Handle + Title + Page Badge + OCR Status */}
            <div className="flex items-center gap-1.5 min-w-0">
              <GripHorizontal className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span className="text-xs font-semibold text-slate-800 tracking-tight truncate">
                {titleLabel}
              </span>
              {sheetMeta?.sheetNumber && (
                <span className="text-[10px] font-medium text-slate-600 bg-slate-200/80 px-1 py-px rounded tabular-nums shrink-0">
                  p.{targetPage}
                </span>
              )}
              {isScanningTitleBlock && (
                <span className="inline-flex items-center gap-1 text-[10px] font-medium text-sky-700 bg-sky-100/90 border border-sky-200 px-1.5 py-0.5 rounded shrink-0">
                  <Loader2 className="w-2.5 h-2.5 animate-spin shrink-0" />
                  <span className="truncate">Scanning title block...</span>
                </span>
              )}
            </div>

            {/* Right: Zoom Controls + Reset + Settings + Window Controls (Pin, Minimize, Maximize, Close) */}
            <div className="flex items-center gap-1 shrink-0">
              {!state.isMinimized && (
                <>
                  <div
                    ref={zoomWrapRef}
                    className="flex items-center bg-white border border-slate-300 rounded overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => applyButtonZoom(viewStateRef.current.zoom / 1.2)}
                      title="Zoom out"
                      aria-label="Zoom out Revision Date viewport"
                      className="p-1 text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                    >
                      <ZoomOut className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        if (!zoomMenuOpen) {
                          const anchor = zoomWrapRef.current || e.currentTarget;
                          const r = anchor.getBoundingClientRect();
                          const menuWidth = 224;
                          const left = clamp(
                            Math.round(r.right - menuWidth),
                            8,
                            Math.max(8, window.innerWidth - menuWidth - 8)
                          );
                          const spaceBelow = window.innerHeight - r.bottom - 8;
                          const top =
                            spaceBelow >= 220 || r.top < 420
                              ? Math.min(Math.round(r.bottom + 4), Math.max(8, window.innerHeight - 200))
                              : Math.max(8, Math.round(r.top - 420 - 4));
                          setZoomMenuPos({ top, left });
                          setCustomZoomDraft(String(zoomPercent));
                          setSettingsOpen(false);
                        }
                        setZoomMenuOpen((v) => !v);
                      }}
                      onDoubleClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setZoomMenuOpen(false);
                        applyModalZoomAction('fit-width');
                      }}
                      title="Zoom & Fit Options (Double-click for Fit Width)"
                      aria-label="Zoom & Fit Options"
                      aria-expanded={zoomMenuOpen}
                      aria-haspopup="menu"
                      className={`flex items-center gap-0.5 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums border-x border-slate-200 transition-colors ${
                        zoomMenuOpen
                          ? 'bg-blue-50 text-blue-700'
                          : 'text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <span className="font-mono tabular-nums">{zoomPercent}%</span>
                      <ChevronDown className="w-2.5 h-2.5 text-slate-400" />
                    </button>
                    <button
                      type="button"
                      onClick={() => applyButtonZoom(viewStateRef.current.zoom * 1.2)}
                      title="Zoom in"
                      aria-label="Zoom in Revision Date viewport"
                      className="p-1 text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                    >
                      <ZoomIn className="w-3 h-3" />
                    </button>
                  </div>

                  {/* Portaled Zoom & Fit Options Menu (matching RibbonToolbar.tsx) */}
                  <OverlayPortal id="rev-date-zoom-menu" open={zoomMenuOpen}>
                    {({ zIndex: menuZIndex, bringToFront: bringMenuToFront }) => {
                      const defPx = Math.max(
                        12,
                        Math.min(48, Math.round(inspectZoomSettings.default12ptPx || 24))
                      );
                      const bpPx = Math.max(
                        12,
                        Math.min(48, Math.round(inspectZoomSettings.blueprint12ptPx || 24))
                      );
                      const isLinked = Boolean(inspectZoomSettings.linked);

                      const commitRowPx = (mode: 'default' | 'blueprint', rawPx: number) => {
                        if (!onUpdateInspectZoomSettings || !Number.isFinite(rawPx)) return;
                        const clamped = Math.max(12, Math.min(48, Math.round(rawPx)));
                        if (isLinked) {
                          onUpdateInspectZoomSettings({
                            default12ptPx: clamped,
                            blueprint12ptPx: clamped,
                          });
                        } else if (mode === 'default') {
                          onUpdateInspectZoomSettings({ default12ptPx: clamped });
                        } else {
                          onUpdateInspectZoomSettings({ blueprint12ptPx: clamped });
                        }
                      };

                      const handleToggleInspectLink = () => {
                        if (!onUpdateInspectZoomSettings) return;
                        if (isLinked) {
                          onUpdateInspectZoomSettings({ linked: false });
                        } else {
                          onUpdateInspectZoomSettings({
                            linked: true,
                            default12ptPx: bpPx,
                            blueprint12ptPx: bpPx,
                          });
                        }
                      };

                      return (
                        <div
                          ref={zoomMenuRef}
                          data-rev-date-modal="true"
                          onPointerDownCapture={bringMenuToFront}
                          onPointerDown={(e) => e.stopPropagation()}
                          style={{ top: zoomMenuPos.top, left: zoomMenuPos.left, zIndex: menuZIndex }}
                          className="fixed w-56 max-h-[calc(100vh-16px)] overflow-y-auto bg-white border border-slate-200 rounded-md shadow-xl py-1 text-left text-xs text-slate-700 select-none pointer-events-auto"
                        >
                          <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                            Page Fit
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              applyModalZoomAction('actual');
                              setZoomMenuOpen(false);
                            }}
                            className={`w-full px-2.5 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 ${
                              modalZoomMode === 'actual'
                                ? 'bg-blue-50/70 text-blue-700 font-semibold'
                                : ''
                            }`}
                          >
                            <Maximize2 className="w-3.5 h-3.5 shrink-0" />
                            <span>Actual Size</span>
                            <span className="ml-auto font-mono text-[10px] text-slate-400">
                              100%
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              applyModalZoomAction('fit-page');
                              setZoomMenuOpen(false);
                            }}
                            className={`w-full px-2.5 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 ${
                              modalZoomMode === 'fit-page'
                                ? 'bg-blue-50/70 text-blue-700 font-semibold'
                                : ''
                            }`}
                          >
                            <FileText className="w-3.5 h-3.5 shrink-0" />
                            <span>Fit Page</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              applyModalZoomAction('fit-width');
                              setZoomMenuOpen(false);
                            }}
                            className={`w-full px-2.5 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 ${
                              modalZoomMode === 'fit-width'
                                ? 'bg-blue-50/70 text-blue-700 font-semibold'
                                : ''
                            }`}
                          >
                            <MoveHorizontal className="w-3.5 h-3.5 shrink-0" />
                            <span>Fit Width</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              applyModalZoomAction('fit-visible');
                              setZoomMenuOpen(false);
                            }}
                            className={`w-full px-2.5 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 ${
                              modalZoomMode === 'fit-visible'
                                ? 'bg-blue-50/70 text-blue-700 font-semibold'
                                : ''
                            }`}
                          >
                            <Scan className="w-3.5 h-3.5 shrink-0" />
                            <span>Fit Visible</span>
                          </button>

                          <div className="my-1 border-t border-slate-100" />
                          <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                            Presets (up to 3200%)
                          </div>
                          <div className="grid grid-cols-2 gap-1 px-2 pb-1">
                            {[50, 75, 100, 125, 150, 200, 400, 800, 1600, 3200].map((pct) => (
                              <button
                                key={pct}
                                type="button"
                                onClick={() => {
                                  applyButtonZoom(pct / 100, pct === 100 ? 'actual' : 'custom');
                                  setZoomMenuOpen(false);
                                }}
                                className={`px-2 py-1 rounded text-[11px] font-mono tabular-nums text-left hover:bg-blue-50 hover:text-blue-700 ${
                                  zoomPercent === pct
                                    ? 'bg-blue-50 text-blue-700 font-semibold'
                                    : 'text-slate-700'
                                }`}
                              >
                                {pct}%
                              </button>
                            ))}
                          </div>

                          <div className="my-1 border-t border-slate-100" />
                          <div className="px-2 pt-0.5 pb-1">
                            <div className="flex items-center justify-between">
                              <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                                Inspect Zoom
                              </span>
                              <span className="text-[10px] font-medium text-slate-400">
                                12pt size
                              </span>
                            </div>
                            <div className="text-[9.5px] font-medium text-slate-400 mb-1">
                              Tap Z: lock · Hold Z: peek
                            </div>
                            <div className="flex items-center gap-0.5">
                              <div className="flex flex-col justify-center gap-1 flex-1 min-w-0">
                                {/* Row 1: Default */}
                                <div className="flex items-center justify-between gap-1 h-[22px]">
                                  <span className="text-[10px] w-11 truncate text-slate-500 font-medium">
                                    Default
                                  </span>
                                  <div className="flex items-center border border-slate-300 rounded bg-white overflow-hidden h-[20px]">
                                    <button
                                      type="button"
                                      disabled={!onUpdateInspectZoomSettings || defPx <= 12}
                                      onClick={() => commitRowPx('default', defPx - 1)}
                                      title="Decrease Default Inspect 12pt size"
                                      className="w-4 h-full flex items-center justify-center text-[11px] font-bold text-slate-600 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed"
                                    >
                                      -
                                    </button>
                                    <input
                                      type="number"
                                      min={12}
                                      max={48}
                                      step={1}
                                      disabled={!onUpdateInspectZoomSettings}
                                      aria-label="Default Inspect 12pt pixel size"
                                      value={defPx}
                                      onMouseDown={(e) => e.stopPropagation()}
                                      onChange={(e) => {
                                        const v = parseInt(e.target.value, 10);
                                        if (Number.isFinite(v)) {
                                          commitRowPx('default', v);
                                        }
                                      }}
                                      className="w-7 h-full text-center text-[11px] font-mono tabular-nums text-slate-900 bg-transparent border-x border-slate-200 focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                                    />
                                    <button
                                      type="button"
                                      disabled={!onUpdateInspectZoomSettings || defPx >= 48}
                                      onClick={() => commitRowPx('default', defPx + 1)}
                                      title="Increase Default Inspect 12pt size"
                                      className="w-4 h-full flex items-center justify-center text-[11px] font-bold text-slate-600 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed"
                                    >
                                      +
                                    </button>
                                  </div>
                                  <span className="w-9 text-right text-[10px] font-mono tabular-nums text-slate-500">
                                    {Math.round((defPx / 12) * 100)}%
                                  </span>
                                </div>

                                {/* Row 2: Blueprint (clicking row/label applies Blueprint Inspect Zoom to modal) */}
                                <div
                                  role="button"
                                  tabIndex={0}
                                  title={`Apply Blueprint Inspect Zoom (${Math.round(blueprintInspectScale * 100)}%)`}
                                  onClick={() => {
                                    applyButtonZoom(blueprintInspectScale, 'custom');
                                    setZoomMenuOpen(false);
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                      e.preventDefault();
                                      applyButtonZoom(blueprintInspectScale, 'custom');
                                      setZoomMenuOpen(false);
                                    }
                                  }}
                                  className="flex items-center justify-between gap-1 h-[22px] rounded px-0.5 -mx-0.5 hover:bg-blue-50 cursor-pointer transition-colors"
                                >
                                  <span className="text-[10px] w-11 truncate text-blue-700 font-semibold">
                                    Blueprint
                                  </span>
                                  <div
                                    onClick={(e) => e.stopPropagation()}
                                    className="flex items-center border border-slate-300 rounded bg-white overflow-hidden h-[20px]"
                                  >
                                    <button
                                      type="button"
                                      disabled={!onUpdateInspectZoomSettings || bpPx <= 12}
                                      onClick={() => commitRowPx('blueprint', bpPx - 1)}
                                      title="Decrease Blueprint Inspect 12pt size"
                                      className="w-4 h-full flex items-center justify-center text-[11px] font-bold text-slate-600 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed"
                                    >
                                      -
                                    </button>
                                    <input
                                      type="number"
                                      min={12}
                                      max={48}
                                      step={1}
                                      disabled={!onUpdateInspectZoomSettings}
                                      aria-label="Blueprint Inspect 12pt pixel size"
                                      value={bpPx}
                                      onMouseDown={(e) => e.stopPropagation()}
                                      onChange={(e) => {
                                        const v = parseInt(e.target.value, 10);
                                        if (Number.isFinite(v)) {
                                          commitRowPx('blueprint', v);
                                        }
                                      }}
                                      className="w-7 h-full text-center text-[11px] font-mono tabular-nums text-slate-900 bg-transparent border-x border-slate-200 focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                                    />
                                    <button
                                      type="button"
                                      disabled={!onUpdateInspectZoomSettings || bpPx >= 48}
                                      onClick={() => commitRowPx('blueprint', bpPx + 1)}
                                      title="Increase Blueprint Inspect 12pt size"
                                      className="w-4 h-full flex items-center justify-center text-[11px] font-bold text-slate-600 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed"
                                    >
                                      +
                                    </button>
                                  </div>
                                  <span className="w-9 text-right text-[10px] font-mono tabular-nums text-blue-700 font-semibold">
                                    {Math.round((bpPx / 12) * 100)}%
                                  </span>
                                </div>
                              </div>

                              {/* Vertical SVG Bracket & Circular Link/Unlink Button */}
                              <div className="relative flex items-center justify-center w-[24px] h-[52px] shrink-0">
                                <svg
                                  width="24"
                                  height="52"
                                  viewBox="0 0 24 52"
                                  fill="none"
                                  className="absolute inset-0 pointer-events-none"
                                >
                                  {isLinked ? (
                                    <path
                                      d="M 1 12 L 12 12 L 12 40 L 1 40"
                                      stroke="#2563EB"
                                      strokeWidth="1.6"
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                    />
                                  ) : (
                                    <>
                                      <path
                                        d="M 1 12 L 12 12 L 12 17"
                                        stroke="#94A3B8"
                                        strokeWidth="1.4"
                                        strokeDasharray="2.5 2"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                      />
                                      <path
                                        d="M 12 35 L 12 40 L 1 40"
                                        stroke="#94A3B8"
                                        strokeWidth="1.4"
                                        strokeDasharray="2.5 2"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                      />
                                    </>
                                  )}
                                </svg>
                                <button
                                  type="button"
                                  disabled={!onUpdateInspectZoomSettings}
                                  onClick={handleToggleInspectLink}
                                  title={
                                    isLinked
                                      ? 'Default & Blueprint Inspect Zoom linked (click to unlink)'
                                      : 'Default & Blueprint Inspect Zoom unlinked (click to link)'
                                  }
                                  aria-pressed={isLinked}
                                  className={`relative z-10 w-[20px] h-[20px] rounded-full flex items-center justify-center border transition-colors shadow-sm disabled:opacity-40 ${
                                    isLinked
                                      ? 'bg-blue-50 border-blue-500 text-blue-700 hover:bg-blue-100'
                                      : 'bg-white border-slate-300 text-slate-400 hover:text-slate-700 hover:bg-slate-50'
                                  }`}
                                >
                                  {isLinked ? (
                                    <Link className="w-3 h-3" />
                                  ) : (
                                    <Unlink className="w-3 h-3" />
                                  )}
                                </button>
                              </div>
                            </div>
                          </div>

                          <div className="my-1 border-t border-slate-100" />
                          <div className="px-2 pt-0.5 pb-1">
                            <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400 mb-1">
                              Custom %
                            </div>
                            <form
                              onSubmit={(e) => {
                                e.preventDefault();
                                const cleaned = customZoomDraft.trim().replace(/%$/, '');
                                const parsed = parseFloat(cleaned);
                                if (!Number.isFinite(parsed) || parsed <= 0) return;
                                const clampedPct = Math.max(5, Math.min(3200, parsed));
                                applyButtonZoom(
                                  clampedPct / 100,
                                  Math.round(clampedPct) === 100 ? 'actual' : 'custom'
                                );
                                setZoomMenuOpen(false);
                              }}
                              className="flex items-center gap-1"
                            >
                              <div className="relative flex-1 min-w-0">
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  aria-label="Custom zoom percentage"
                                  value={customZoomDraft}
                                  onChange={(e) => setCustomZoomDraft(e.target.value)}
                                  onFocus={(e) => e.currentTarget.select()}
                                  onMouseDown={(e) => e.stopPropagation()}
                                  placeholder="135"
                                  className="w-full pl-2 pr-5 py-1 text-[11px] font-mono tabular-nums bg-white border border-slate-300 rounded text-slate-900 focus:outline-none focus:border-blue-500"
                                />
                                <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-[10px] font-mono text-slate-400">
                                  %
                                </span>
                              </div>
                              <button
                                type="submit"
                                className="px-2 py-1 text-[11px] font-medium bg-blue-600 text-white rounded hover:bg-blue-700 transition-colors shrink-0"
                              >
                                Apply
                              </button>
                            </form>
                          </div>
                        </div>
                      );
                    }}
                  </OverlayPortal>

                  {/* Reset View to initial zoom & search match */}
                  <button
                    type="button"
                    onClick={handleResetView}
                    title="Reset view to initial zoom and Revision Date search match"
                    aria-label="Reset Revision Date view"
                    className="inline-flex items-center gap-1 px-1.5 py-1 rounded bg-white hover:bg-slate-50 text-[10px] font-medium text-slate-600 hover:text-slate-900 border border-slate-300 transition-colors"
                  >
                    <RotateCcw className="w-3 h-3 shrink-0" />
                    <span>Reset</span>
                  </button>
                </>
              )}

              {/* Settings Gear & Popover */}
              <div ref={settingsMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setZoomMenuOpen(false);
                    setSettingsOpen((prev) => !prev);
                  }}
                  title="Revision Date viewer settings"
                  aria-label="Revision Date viewer settings"
                  aria-expanded={settingsOpen}
                  aria-haspopup="dialog"
                  className={`p-1 rounded border transition-colors ${
                    settingsOpen
                      ? 'bg-slate-200 text-slate-900 border-slate-400'
                      : 'bg-white text-slate-500 border-slate-300 hover:text-slate-900 hover:bg-slate-50'
                  }`}
                >
                  <Settings className="w-3.5 h-3.5" />
                </button>

                {settingsOpen && (
                  <div
                    data-rev-date-settings-popover="true"
                    role="dialog"
                    aria-label="Revision Date viewer settings"
                    onPointerDown={(e) => e.stopPropagation()}
                    className="absolute right-0 top-full mt-1.5 w-56 rounded-lg bg-white border border-slate-300 shadow-xl p-2.5 z-50 text-slate-700 cursor-default"
                  >
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-2">
                      Viewer Settings
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={showHighlightMatch}
                      onClick={toggleShowHighlightMatch}
                      className="w-full flex items-center justify-between gap-2.5 py-1 px-1 rounded hover:bg-slate-50 transition-colors text-left"
                    >
                      <span className="text-xs font-medium text-slate-700">
                        Highlight search match
                      </span>
                      <span
                        className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
                          showHighlightMatch ? 'bg-blue-600' : 'bg-slate-300'
                        }`}
                      >
                        <span
                          className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-xs transition-transform ${
                            showHighlightMatch ? 'translate-x-3.5' : 'translate-x-0.5'
                          }`}
                        />
                      </span>
                    </button>
                  </div>
                )}
              </div>

              {/* Pin / Unpin */}
              <button
                type="button"
                onClick={() => onUpdateState((prev) => ({ ...prev, isPinned: !prev.isPinned }))}
                title={
                  state.isPinned
                    ? 'Pinned — stays open across viewport & ribbon clicks'
                    : 'Unpinned — closes when clicking main PDF viewport or ribbon'
                }
                aria-label={state.isPinned ? 'Unpin Revision Date modal' : 'Pin Revision Date modal'}
                aria-pressed={state.isPinned}
                className={`p-1 rounded border transition-colors ${
                  state.isPinned
                    ? 'bg-blue-600 text-white border-blue-600 hover:bg-blue-700'
                    : 'bg-white text-slate-500 border-slate-300 hover:text-slate-900 hover:bg-slate-50'
                }`}
              >
                {state.isPinned ? <Pin className="w-3.5 h-3.5" /> : <PinOff className="w-3.5 h-3.5" />}
              </button>

              {/* Minimize (placed next to Maximize & Close) */}
              <button
                type="button"
                onClick={() =>
                  onUpdateState((prev) => ({
                    ...prev,
                    isMinimized: !prev.isMinimized,
                    ...(prev.isMaximized && !prev.isMinimized ? { isMaximized: false } : {}),
                  }))
                }
                title={state.isMinimized ? 'Restore Revision Date modal' : 'Minimize to title bar'}
                aria-label={
                  state.isMinimized ? 'Restore Revision Date modal' : 'Minimize Revision Date modal'
                }
                aria-pressed={state.isMinimized}
                className={`p-1 rounded transition-colors ${
                  state.isMinimized
                    ? 'bg-slate-200/90 text-slate-900 hover:bg-slate-300/80'
                    : 'text-slate-500 hover:text-slate-900 hover:bg-slate-200/80'
                }`}
              >
                <Minus className="w-3.5 h-3.5" />
              </button>

              {/* Maximize / Restore (preserves exact PDF screen position) */}
              <button
                type="button"
                onClick={handleToggleMaximize}
                title={
                  state.isMaximized
                    ? 'Restore previous size and position'
                    : 'Maximize below top tab bar'
                }
                aria-label={
                  state.isMaximized
                    ? 'Restore Revision Date modal size'
                    : 'Maximize Revision Date modal'
                }
                aria-pressed={state.isMaximized}
                className={`p-1 rounded transition-colors ${
                  state.isMaximized
                    ? 'bg-slate-200/90 text-slate-900 hover:bg-slate-300/80'
                    : 'text-slate-500 hover:text-slate-900 hover:bg-slate-200/80'
                }`}
              >
                {state.isMaximized ? (
                  <Minimize2 className="w-3.5 h-3.5" />
                ) : (
                  <Maximize2 className="w-3.5 h-3.5" />
                )}
              </button>

              {/* Close */}
              <button
                type="button"
                onClick={() =>
                  onUpdateState((prev) => ({
                    ...prev,
                    open: false,
                    isMinimized: false,
                  }))
                }
                title="Close Revision Date modal"
                aria-label="Close Revision Date modal"
                className="p-1 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-200/80 transition-colors"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Modal Viewport Body */}
          {!state.isMinimized && (
            <div
              ref={canvasHostRef}
              onPointerEnter={handleCanvasPointerEnter}
              onPointerLeave={handleCanvasPointerLeave}
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={handleCanvasPointerUp}
              onPointerCancel={handleCanvasPointerUp}
              style={
                state.isMaximized
                  ? { borderRadius: 0 }
                  : {
                      ...(flatCorners.bl ? { borderBottomLeftRadius: 0 } : {}),
                      ...(flatCorners.br ? { borderBottomRightRadius: 0 } : {}),
                    }
              }
              className={`relative flex-1 min-h-0 overflow-hidden bg-slate-200/90 border-x border-b border-slate-300 shadow-2xl rounded-b-lg ${
                isPanning ? 'cursor-grabbing' : 'cursor-grab'
              }`}
            >
              {/* Rendered PDF Page Canvas Layer */}
              <div
                style={{
                  position: 'absolute',
                  left: pageLeftPx,
                  top: pageTopPx,
                  width: renderedPageW,
                  height: renderedPageH,
                }}
                className="bg-white shadow-md pointer-events-none"
              >
                <canvas
                  ref={displayCanvasRef}
                  style={{
                    width: '100%',
                    height: '100%',
                    display: isPageRendered ? 'block' : 'none',
                  }}
                />
                {/* High-zoom crisp visible-viewport region overlay (zero-flash atomic swap) */}
                {isPageRendered && hiResRegion && (
                  <canvas
                    ref={hiResCanvasRef}
                    style={{
                      position: 'absolute',
                      left: `${hiResRegion.normX * 100}%`,
                      top: `${hiResRegion.normY * 100}%`,
                      width: `${hiResRegion.normW * 100}%`,
                      height: `${hiResRegion.normH * 100}%`,
                      display: 'block',
                      pointerEvents: 'none',
                    }}
                  />
                )}
                {/* Subtle match indicator overlay inside the modal only (never touches main viewport) */}
                {isPageRendered && showHighlightMatch && activeHighlightMatch && (
                  <div
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      left: `${activeHighlightMatch.x * 100}%`,
                      top: `${activeHighlightMatch.y * 100}%`,
                      width: `${Math.max(0.01, activeHighlightMatch.width) * 100}%`,
                      height: `${Math.max(0.008, activeHighlightMatch.height) * 100}%`,
                    }}
                    className="rounded-xs bg-amber-300/25 ring-2 ring-amber-500/80 pointer-events-none"
                  />
                )}
              </div>

              {/* Loading Placeholder while initial render is in flight */}
              {!isPageRendered && !renderError && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-100/85 text-slate-600 pointer-events-none">
                  <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
                  <span className="text-xs font-medium">Rendering Page {targetPage}...</span>
                </div>
              )}

              {/* Error Fallback */}
              {renderError && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-100/95 text-slate-600 p-4 text-center">
                  <span className="text-xs font-medium text-rose-700">{renderError}</span>
                </div>
              )}

              {/* Non-intrusive OCR Jump Pill when OCR finds a match AFTER user manually panned/zoomed */}
              {pendingOcrJump && (
                <div className="absolute top-2.5 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1 pointer-events-auto">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      const jumpTarget = pendingOcrJump.targetCenter;
                      setPendingOcrJump(null);
                      smoothPanTo(jumpTarget, true);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-900/90 hover:bg-blue-700 text-white text-[11px] font-medium shadow-lg border border-white/15 backdrop-blur-xs transition-colors whitespace-nowrap"
                  >
                    <span>
                      Found &ldquo;{pendingOcrJump.match.keyword}&rdquo; — Jump there?
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setPendingOcrJump(null);
                    }}
                    title="Dismiss"
                    aria-label="Dismiss jump prompt"
                    className="p-1 rounded-full bg-slate-900/80 hover:bg-slate-800 text-slate-200 hover:text-white shadow-md transition-colors"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              )}

            </div>
          )}

          {/* 8-Direction Resize Handles (when not minimized & not maximized) */}
          {!state.isMinimized && !state.isMaximized && (
            <>
              <div
                aria-hidden="true"
                onPointerDown={startResize('n')}
                title="Drag to resize height"
                className="absolute left-3 right-3 -top-1 h-2 cursor-ns-resize z-20"
              />
              <div
                aria-hidden="true"
                onPointerDown={startResize('s')}
                title="Drag to resize height"
                className="absolute left-3 right-3 -bottom-1 h-2 cursor-ns-resize z-20"
              />
              <div
                aria-hidden="true"
                onPointerDown={startResize('w')}
                title="Drag to resize width"
                className="absolute top-3 bottom-3 -left-1 w-2 cursor-ew-resize z-20"
              />
              <div
                aria-hidden="true"
                onPointerDown={startResize('e')}
                title="Drag to resize width"
                className="absolute top-3 bottom-3 -right-1 w-2 cursor-ew-resize z-20"
              />
              <div
                aria-hidden="true"
                onPointerDown={startResize('nw')}
                title="Drag to resize"
                className="absolute -left-1 -top-1 w-3.5 h-3.5 cursor-nwse-resize z-30"
              />
              <div
                aria-hidden="true"
                onPointerDown={startResize('ne')}
                title="Drag to resize"
                className="absolute -right-1 -top-1 w-3.5 h-3.5 cursor-nesw-resize z-30"
              />
              <div
                aria-hidden="true"
                onPointerDown={startResize('sw')}
                title="Drag to resize"
                className="absolute -left-1 -bottom-1 w-3.5 h-3.5 cursor-nesw-resize z-30"
              />
              <div
                aria-hidden="true"
                onPointerDown={startResize('se')}
                title="Drag to resize"
                className="group/resize absolute right-0 bottom-0 w-4 h-4 cursor-nwse-resize z-30 flex items-end justify-end p-0.5 rounded-br-lg"
              >
                <svg
                  viewBox="0 0 10 10"
                  className="w-2.5 h-2.5 text-slate-400/80 group-hover/resize:text-blue-500 transition-colors pointer-events-none"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.25"
                  strokeLinecap="round"
                >
                  <path d="M9 4.5L4.5 9M9 7.5L7.5 9" />
                </svg>
              </div>
            </>
          )}

          {/* Persistent muted accent seam line along any touching edge */}
          {!state.isMaximized && touchingEdges.top && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-0 left-0 right-0 h-[1.5px] bg-blue-500/60 z-30"
            />
          )}
          {!state.isMaximized && touchingEdges.bottom && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute bottom-0 left-0 right-0 h-[1.5px] bg-blue-500/60 z-30"
            />
          )}
          {!state.isMaximized && touchingEdges.left && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-0 bottom-0 left-0 w-[1.5px] bg-blue-500/60 z-30"
            />
          )}
          {!state.isMaximized && touchingEdges.right && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-0 bottom-0 right-0 w-[1.5px] bg-blue-500/60 z-30"
            />
          )}
        </div>
      )}
    </OverlayPortal>
  );
});
RevisionDateModal.displayName = 'RevisionDateModal';
