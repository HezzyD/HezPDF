import type {
  ColumnExtractedRow,
  ColumnSelectionBox,
  ColumnSelectionState,
  ColumnSelectRectPt,
  OcrResultBlock,
  PdfAnnotation,
} from '../types/pdf';
import type { UniversalTextItem } from './pageDataHub';
import {
  evaluateLineBoundary,
  joinNormalizedOcrLines,
  type NormalizedLineJoinInput,
} from './ocrTextLayout';

export type AreaSelectLineHandling = 'wrap' | 'no-blanks' | 'blanks';
export type ColumnOrderMode = 'left-to-right' | 'drawn' | 'preview';

export interface ColumnCleanRules {
  dropSpillover: boolean;
  stripTrailingUnits: boolean;
  stripCurrencyAndCommas: boolean;
  convertAccountingParens: boolean;
  fixDecimalSpaces: boolean;
  fixOcrDigits: boolean;
}

export interface ColumnCopyOptions {
  lineHandling: AreaSelectLineHandling;
  columnOrderMode: ColumnOrderMode;
  wholeWords: boolean;
  cleanEnabled: boolean;
  cleanRules: ColumnCleanRules;
}

export const DEFAULT_COLUMN_CLEAN_RULES: ColumnCleanRules = {
  dropSpillover: true,
  stripTrailingUnits: true,
  stripCurrencyAndCommas: true,
  convertAccountingParens: true,
  fixDecimalSpaces: true,
  fixOcrDigits: true,
};

export const DEFAULT_COLUMN_COPY_OPTIONS: ColumnCopyOptions = {
  lineHandling: 'no-blanks',
  columnOrderMode: 'left-to-right',
  wholeWords: false,
  cleanEnabled: true,
  cleanRules: { ...DEFAULT_COLUMN_CLEAN_RULES },
};

const COLUMN_COPY_OPTIONS_STORAGE_KEY = 'hezpdf.areaSelectCopyOptions.v1';

let cachedColumnCopyOptions: ColumnCopyOptions | null = null;

function sanitizeColumnCopyOptions(raw: Partial<ColumnCopyOptions> | null | undefined): ColumnCopyOptions {
  const lineHandling: AreaSelectLineHandling =
    raw?.lineHandling === 'wrap' || raw?.lineHandling === 'blanks' || raw?.lineHandling === 'no-blanks'
      ? raw.lineHandling
      : DEFAULT_COLUMN_COPY_OPTIONS.lineHandling;
  const columnOrderMode: ColumnOrderMode =
    raw?.columnOrderMode === 'left-to-right' ||
    raw?.columnOrderMode === 'drawn' ||
    raw?.columnOrderMode === 'preview'
      ? raw.columnOrderMode
      : DEFAULT_COLUMN_COPY_OPTIONS.columnOrderMode;
  const wholeWords =
    typeof raw?.wholeWords === 'boolean'
      ? raw.wholeWords
      : DEFAULT_COLUMN_COPY_OPTIONS.wholeWords;
  const cleanEnabled =
    typeof raw?.cleanEnabled === 'boolean'
      ? raw.cleanEnabled
      : DEFAULT_COLUMN_COPY_OPTIONS.cleanEnabled;
  const r = raw?.cleanRules;
  const cleanRules: ColumnCleanRules = {
    dropSpillover:
      typeof r?.dropSpillover === 'boolean'
        ? r.dropSpillover
        : DEFAULT_COLUMN_CLEAN_RULES.dropSpillover,
    stripTrailingUnits:
      typeof r?.stripTrailingUnits === 'boolean'
        ? r.stripTrailingUnits
        : DEFAULT_COLUMN_CLEAN_RULES.stripTrailingUnits,
    stripCurrencyAndCommas:
      typeof r?.stripCurrencyAndCommas === 'boolean'
        ? r.stripCurrencyAndCommas
        : DEFAULT_COLUMN_CLEAN_RULES.stripCurrencyAndCommas,
    convertAccountingParens:
      typeof r?.convertAccountingParens === 'boolean'
        ? r.convertAccountingParens
        : DEFAULT_COLUMN_CLEAN_RULES.convertAccountingParens,
    fixDecimalSpaces:
      typeof r?.fixDecimalSpaces === 'boolean'
        ? r.fixDecimalSpaces
        : DEFAULT_COLUMN_CLEAN_RULES.fixDecimalSpaces,
    fixOcrDigits:
      typeof r?.fixOcrDigits === 'boolean'
        ? r.fixOcrDigits
        : DEFAULT_COLUMN_CLEAN_RULES.fixOcrDigits,
  };
  return { lineHandling, columnOrderMode, wholeWords, cleanEnabled, cleanRules };
}

export function getColumnCopyOptions(): ColumnCopyOptions {
  if (cachedColumnCopyOptions) {
    return {
      lineHandling: cachedColumnCopyOptions.lineHandling,
      columnOrderMode: cachedColumnCopyOptions.columnOrderMode,
      wholeWords: cachedColumnCopyOptions.wholeWords,
      cleanEnabled: cachedColumnCopyOptions.cleanEnabled,
      cleanRules: { ...cachedColumnCopyOptions.cleanRules },
    };
  }
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const stored = window.localStorage.getItem(COLUMN_COPY_OPTIONS_STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored) as Partial<ColumnCopyOptions>;
        cachedColumnCopyOptions = sanitizeColumnCopyOptions(parsed);
        return {
          lineHandling: cachedColumnCopyOptions.lineHandling,
          columnOrderMode: cachedColumnCopyOptions.columnOrderMode,
          wholeWords: cachedColumnCopyOptions.wholeWords,
          cleanEnabled: cachedColumnCopyOptions.cleanEnabled,
          cleanRules: { ...cachedColumnCopyOptions.cleanRules },
        };
      }
    }
  } catch {
    // Ignore storage read failure
  }
  cachedColumnCopyOptions = sanitizeColumnCopyOptions(DEFAULT_COLUMN_COPY_OPTIONS);
  return {
    lineHandling: cachedColumnCopyOptions.lineHandling,
    columnOrderMode: cachedColumnCopyOptions.columnOrderMode,
    wholeWords: cachedColumnCopyOptions.wholeWords,
    cleanEnabled: cachedColumnCopyOptions.cleanEnabled,
    cleanRules: { ...cachedColumnCopyOptions.cleanRules },
  };
}

export function saveColumnCopyOptions(next: ColumnCopyOptions): ColumnCopyOptions {
  const sanitized = sanitizeColumnCopyOptions(next);
  cachedColumnCopyOptions = sanitized;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(COLUMN_COPY_OPTIONS_STORAGE_KEY, JSON.stringify(sanitized));
    }
  } catch {
    // Ignore storage write failure
  }
  return {
    lineHandling: sanitized.lineHandling,
    columnOrderMode: sanitized.columnOrderMode,
    wholeWords: sanitized.wholeWords,
    cleanEnabled: sanitized.cleanEnabled,
    cleanRules: { ...sanitized.cleanRules },
  };
}

export function orderColumnsForCopy(
  columns: ColumnSelectionBox[],
  mode: ColumnOrderMode,
  previewLeftByColId?: Record<string, number>
): ColumnSelectionBox[] {
  if (columns.length < 2 || mode === 'drawn') {
    return columns;
  }
  const indexed = columns.map((col, idx) => ({ col, idx }));
  if (mode === 'left-to-right') {
    indexed.sort(
      (a, b) =>
        a.col.rectPt.left - b.col.rectPt.left ||
        a.col.rectPt.top - b.col.rectPt.top ||
        a.idx - b.idx
    );
    return indexed.map((item) => item.col);
  }
  // mode === 'preview'
  indexed.sort((a, b) => {
    const aX = previewLeftByColId?.[a.col.id] ?? a.col.rectPt.left;
    const bX = previewLeftByColId?.[b.col.id] ?? b.col.rectPt.left;
    if (Math.abs(aX - bX) > 0.5) return aX - bX;
    return a.col.rectPt.left - b.col.rectPt.left || a.idx - b.idx;
  });
  return indexed.map((item) => item.col);
}

export interface ColumnVerticalGridLine {
  x: number;
  top: number;
  bottom: number;
}

export interface ColumnCapturedAtom {
  text: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
  origLeft?: number;
  origRight?: number;
  isSpillover?: boolean;
  precededBySpace?: boolean;
  followedBySpace?: boolean;
  source: 'native' | 'ocr';
  confidence: number;
}

export interface ColumnExtractedRowWithAtoms extends ColumnExtractedRow {
  capturedAtoms?: ColumnCapturedAtom[];
  leftPt?: number;
  rightPt?: number;
  /** Row-level verdict from the Border-Gated Spillover Scorer */
  isSpilloverRow?: boolean;
  spilloverReason?: string;
}

export interface ColumnTextStyleMeta {
  fontFamily?: string;
  fontSizePt?: number;
  isBold?: boolean;
  isItalic?: boolean;
  color?: string;
}

export interface ColumnTextAtom extends ColumnTextStyleMeta {
  left: number;
  top: number;
  right: number;
  bottom: number;
  midX: number;
  midY: number;
  width: number;
  height: number;
  text: string;
  source: 'native' | 'ocr';
  confidence: number; // 0..1
  /** True when this word atom was preceded by explicit whitespace in its source span */
  precededBySpace?: boolean;
  /** True when this word atom was followed by explicit whitespace in its source span */
  followedBySpace?: boolean;
  /** Source PDF/OCR/annotation span provenance identifier */
  spanId?: string;
  /** Original unsplit span left/right bounds in PDF points */
  spanLeft?: number;
  spanRight?: number;
  /** Original unclipped word-level start/end X in PDF points */
  origLeft?: number;
  origRight?: number;
  /** True when this word crosses the left box edge or a left-edge vertical gridline */
  isSpillover?: boolean;
  /** Exact clipped bounding rect in PDF points */
  clippedRect?: ColumnSelectRectPt;
}

export interface AlignedColumnCell extends ColumnTextStyleMeta {
  colId: string;
  rowId: string | null;
  rawText: string;
  displayText: string;
  yPt: number;
  heightPt: number;
  leftPt?: number;
  rightPt?: number;
  source: 'native' | 'ocr' | 'mixed' | 'blank';
  minConfidence: number;
  isUserLocked: boolean;
  isSuspect: boolean;
  suspectReason?: string;
  numericValue: number | null;
  isMissingSlot: boolean;
  /** Exact clipped bounding rect(s) of atoms that survived active extraction + Clean rules */
  capturedRects?: ColumnSelectRectPt[];
}

export interface AlignedColumnRowBand {
  key: string;
  yPt: number;
  heightPt: number;
  isSyntheticBlank: boolean;
  cellsByColId: Record<string, AlignedColumnCell>;
}

export interface ColumnStats {
  rowCount: number;
  numericCount: number;
  sum: number;
  formattedSum: string;
}

export interface AlignedColumnGrid {
  columns: ColumnSelectionBox[];
  bands: AlignedColumnRowBand[];
  medianPitchPt: number;
  rowCount: number;
  numericCount: number;
  sum: number;
  formattedSum: string;
  isNumericColumnById: Record<string, boolean>;
  columnStatsById: Record<string, ColumnStats>;
  /** All surviving clipped atom bounding rects across the selection for live canvas highlighting */
  capturedHighlightRects: ColumnSelectRectPt[];
  /** Effective line handling mode used when building this grid */
  lineHandling: AreaSelectLineHandling;
  /** Effective Clean state used when building this grid */
  cleanEnabled: boolean;
  cleanRules: ColumnCleanRules;
}

function normalizeConfidence(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 1;
  if (raw > 1) return Math.max(0, Math.min(1, raw / 100));
  return Math.max(0, Math.min(1, raw));
}

function computeRectOverlapArea(
  a: { left: number; top: number; right: number; bottom: number },
  b: { left: number; top: number; right: number; bottom: number }
): number {
  const ox = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const oy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return ox * oy;
}

/**
 * Splits a raw text span on whitespace into individual word-level atoms with
 * character-index proportional `[left, right]` X bounds while preserving baseline Y,
 * fontHeight, typography metadata, whitespace adjacency flags, and source span provenance.
 */
function subTokenizeTextSpan(
  rawStr: string,
  rawLeft: number,
  totalWidth: number,
  top: number,
  bottom: number,
  source: 'native' | 'ocr',
  confidence: number,
  style?: ColumnTextStyleMeta,
  spanId?: string
): ColumnTextAtom[] {
  const len = rawStr.length;
  if (len === 0) return [];

  const safeTotalW = Math.max(0.5, totalWidth);
  const spanRight = rawLeft + safeTotalW;
  const height = Math.max(1, bottom - top);
  const midY = (top + bottom) / 2;

  const wordRegex = /\S+/g;
  const out: ColumnTextAtom[] = [];
  let match: RegExpExecArray | null;

  while ((match = wordRegex.exec(rawStr)) !== null) {
    const wordText = match[0];
    const startInRaw = match.index;
    const endInRaw = startInRaw + wordText.length;

    const tLeft = rawLeft + (startInRaw / len) * safeTotalW;
    const tRight = rawLeft + (endInRaw / len) * safeTotalW;
    const w = Math.max(0.5, tRight - tLeft);

    out.push({
      left: tLeft,
      top,
      right: tLeft + w,
      bottom,
      midX: tLeft + w / 2,
      midY,
      width: w,
      height,
      text: wordText,
      source,
      confidence,
      precededBySpace: startInRaw > 0 && /\s/.test(rawStr[startInRaw - 1]),
      followedBySpace: endInRaw < len && /\s/.test(rawStr[endInRaw]),
      ...(spanId ? { spanId } : {}),
      spanLeft: rawLeft,
      spanRight,
      origLeft: tLeft,
      origRight: tLeft + w,
      ...(style?.fontFamily ? { fontFamily: style.fontFamily } : {}),
      ...(typeof style?.fontSizePt === 'number' && Number.isFinite(style.fontSizePt)
        ? { fontSizePt: style.fontSizePt }
        : {}),
      ...(style?.isBold ? { isBold: true } : {}),
      ...(style?.isItalic ? { isItalic: true } : {}),
      ...(style?.color ? { color: style.color } : {}),
    });
  }

  return out;
}

function normalizeAnnotHexColor(raw: string | undefined): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const s = raw.trim();
  if (!s || s === 'transparent') return undefined;
  const hex6 = /^#([0-9a-f]{6})$/i.exec(s);
  if (hex6) {
    const n = parseInt(hex6[1], 16);
    const r = (n >> 16) & 0xff;
    const g = (n >> 8) & 0xff;
    const b = n & 0xff;
    if (r <= 12 && g <= 12 && b <= 12) return undefined;
    return `#${hex6[1].toUpperCase()}`;
  }
  const hex3 = /^#([0-9a-f]{3})$/i.exec(s);
  if (hex3) {
    const expanded =
      hex3[1][0] + hex3[1][0] + hex3[1][1] + hex3[1][1] + hex3[1][2] + hex3[1][2];
    return normalizeAnnotHexColor(`#${expanded}`);
  }
  return undefined;
}

/**
 * Normalizes native PDF.js UniversalTextItem entries, page OCR blocks, and optionally
 * typewriter/textbox annotations into top-left PDF-point atoms suitable for rectangular
 * hit-testing, row grouping, and X-gutter multi-column auto-splitting.
 */
export function collectColumnTextAtoms(
  textItems: UniversalTextItem[] | null | undefined,
  ocrBlocks: OcrResultBlock[] | null | undefined,
  pageWidthPt: number,
  pageHeightPt: number,
  textAnnotations?: PdfAnnotation[] | null
): ColumnTextAtom[] {
  const atoms: ColumnTextAtom[] = [];
  const safePageW = Math.max(1, pageWidthPt);
  const safePageH = Math.max(1, pageHeightPt);

  if (textItems && textItems.length > 0) {
    for (let i = 0; i < textItems.length; i++) {
      const item = textItems[i];
      if (!item || !item.str) continue;
      if (!item.str.trim()) continue;

      const fontHeight = Math.max(4, Number.isFinite(item.height) ? item.height : 10);
      const rawLeft = Number.isFinite(item.x) ? item.x : 0;
      const rawTop = (Number.isFinite(item.y) ? item.y : 0) - fontHeight * 0.85;
      const totalWidth =
        item.rawWidth > 0
          ? item.rawWidth
          : Math.max(2, item.str.length * fontHeight * 0.52);
      const bottom = rawTop + fontHeight * 1.05;

      const subAtoms = subTokenizeTextSpan(
        item.str,
        rawLeft,
        totalWidth,
        rawTop,
        bottom,
        'native',
        1,
        {
          fontFamily: item.fontFamily,
          fontSizePt:
            Number.isFinite(item.fontSizePt) && item.fontSizePt > 0
              ? item.fontSizePt
              : fontHeight,
          isBold: Boolean(item.isBold),
          isItalic: Boolean(item.isItalic),
          color: item.color,
        },
        `native:${i}`
      );
      for (let s = 0; s < subAtoms.length; s++) {
        atoms.push(subAtoms[s]);
      }
    }
  }

  const nativeCount = atoms.length;

  if (ocrBlocks && ocrBlocks.length > 0) {
    for (let i = 0; i < ocrBlocks.length; i++) {
      const b = ocrBlocks[i];
      if (!b || !b.text || !b.text.trim()) continue;
      const left = b.x * safePageW;
      const top = b.y * safePageH;
      const width = Math.max(2, b.width * safePageW);
      const height = Math.max(4, b.height * safePageH);
      const right = left + width;
      const bottom = top + height;
      const conf = normalizeConfidence(b.confidence);

      // Avoid double-extracting if native PDF text already covers this exact OCR block
      if (nativeCount > 0) {
        const blockArea = Math.max(1, width * height);
        let coveredArea = 0;
        for (let j = 0; j < nativeCount; j++) {
          const na = atoms[j];
          if (na.bottom < top || na.top > bottom || na.right < left || na.left > right) {
            continue;
          }
          coveredArea += computeRectOverlapArea({ left, top, right, bottom }, na);
        }
        if (coveredArea / blockArea >= 0.45) {
          continue;
        }
      }

      const subAtoms = subTokenizeTextSpan(
        b.text,
        left,
        width,
        top,
        bottom,
        'ocr',
        conf,
        {
          fontSizePt: Math.max(6, Math.round(height * 0.85 * 10) / 10),
        },
        `ocr:${i}`
      );
      for (let s = 0; s < subAtoms.length; s++) {
        atoms.push(subAtoms[s]);
      }
    }
  }

  if (textAnnotations && textAnnotations.length > 0) {
    for (let i = 0; i < textAnnotations.length; i++) {
      const annot = textAnnotations[i];
      if (!annot || (annot.type !== 'typewriter' && annot.type !== 'textbox')) continue;

      const rawText =
        annot.runs && annot.runs.length > 0
          ? annot.runs.map((r) => r.text).join('')
          : annot.text || '';
      if (!rawText.trim()) continue;

      const boxLeft = annot.x * safePageW;
      const boxTop = annot.y * safePageH;
      const boxWidth = Math.max(4, annot.width * safePageW);
      const boxHeight = Math.max(4, annot.height * safePageH);

      const isTextbox = annot.type === 'textbox';
      const hasBorder =
        Boolean(annot.style.strokeColor && annot.style.strokeColor !== 'transparent') &&
        (annot.style.borderOpacity ?? 1) > 0 &&
        (annot.style.strokeWidth ?? 0) > 0;
      const borderPt = isTextbox && hasBorder ? Math.max(0, annot.style.strokeWidth ?? 0) : 0;
      const insetX = isTextbox ? borderPt + 4 : 2;
      const insetY = isTextbox ? borderPt + 4 : 0;

      const contentLeft = boxLeft + insetX;
      const contentTop = boxTop + insetY;
      const contentWidth = Math.max(4, boxWidth - insetX * 2);
      const contentHeight = Math.max(4, boxHeight - insetY * 2);

      let fontSizePt = Math.max(4, annot.style.fontSize || 12);
      const lineHeightMult = annot.style.lineHeight ?? (isTextbox ? 1.2 : 1.0);
      const spaceBefore = Math.max(0, annot.style.spaceBefore ?? 0);
      const spaceAfter = Math.max(0, annot.style.spaceAfter ?? 0);
      const align = annot.style.textAlign || annot.textAlign || 'left';
      const vAlign = isTextbox ? annot.style.verticalAlign || 'top' : 'top';
      const estCharW = Math.max(2.5, fontSizePt * 0.54);

      const rawLines = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
      const visualLines: string[] = [];
      const shouldWrap = isTextbox;
      const maxCharsPerLine = shouldWrap
        ? Math.max(1, Math.floor(contentWidth / estCharW))
        : Infinity;

      for (let l = 0; l < rawLines.length; l++) {
        const line = rawLines[l];
        if (!shouldWrap || line.length <= maxCharsPerLine) {
          visualLines.push(line);
        } else {
          // Wrap paragraph into approximate visual lines matching box width
          let remaining = line;
          while (remaining.length > maxCharsPerLine) {
            let cut = remaining.lastIndexOf(' ', maxCharsPerLine);
            if (cut <= 0) cut = maxCharsPerLine;
            visualLines.push(remaining.slice(0, cut));
            remaining = remaining.slice(cut).replace(/^ /, '');
          }
          visualLines.push(remaining);
        }
      }

      let lineStepPt = Math.max(fontSizePt * 0.9, fontSizePt * lineHeightMult);
      let totalLinesH = visualLines.length * (lineStepPt + spaceBefore + spaceAfter);

      // Fit shrink-to-fit typewriter lines proportionally inside the annotation height
      if (!isTextbox && annot.typewriterShrinkToFit && totalLinesH > contentHeight && totalLinesH > 0) {
        const shrinkRatio = Math.max(0.3, contentHeight / totalLinesH);
        fontSizePt *= shrinkRatio;
        lineStepPt *= shrinkRatio;
        totalLinesH = contentHeight;
      }

      let cursorY = contentTop;
      if (isTextbox && vAlign === 'middle') {
        cursorY = contentTop + Math.max(0, (contentHeight - totalLinesH) / 2);
      } else if (isTextbox && vAlign === 'bottom') {
        cursorY = contentTop + Math.max(0, contentHeight - totalLinesH);
      }

      const firstRunStyle = annot.runs?.find((r) => r.text && r.text.trim().length > 0)?.style;
      const effectiveFontWeight = firstRunStyle?.fontWeight ?? annot.style.fontWeight;
      const effectiveFontStyle = firstRunStyle?.fontStyle ?? annot.style.fontStyle;
      const annotStyleMeta: ColumnTextStyleMeta = {
        fontFamily: firstRunStyle?.fontFamily || annot.style.fontFamily || undefined,
        fontSizePt: firstRunStyle?.fontSize ?? fontSizePt,
        isBold: effectiveFontWeight === 'bold',
        isItalic: effectiveFontStyle === 'italic',
        color: normalizeAnnotHexColor(firstRunStyle?.textColor || annot.style.textColor),
      };

      const lineCharW = Math.max(2.5, fontSizePt * 0.54);
      for (let l = 0; l < visualLines.length; l++) {
        const lineStr = visualLines[l];
        const lineTop = cursorY + spaceBefore;
        const lineBottom = lineTop + fontSizePt * 1.05;
        cursorY += lineStepPt + spaceBefore + spaceAfter;

        if (!lineStr.trim()) continue;

        const estLineW = Math.min(
          contentWidth,
          Math.max(fontSizePt * 0.5, lineStr.length * lineCharW)
        );
        let lineLeft = contentLeft;
        if (align === 'center') {
          lineLeft = contentLeft + Math.max(0, (contentWidth - estLineW) / 2);
        } else if (align === 'right') {
          lineLeft = contentLeft + Math.max(0, contentWidth - estLineW);
        }

        const subAtoms = subTokenizeTextSpan(
          lineStr,
          lineLeft,
          estLineW,
          lineTop,
          lineBottom,
          'native',
          1,
          annotStyleMeta,
          `annot:${i}:${l}`
        );
        for (let s = 0; s < subAtoms.length; s++) {
          atoms.push(subAtoms[s]);
        }
      }
    }
  }

  return atoms;
}

/**
 * Clips text atoms at character-level granularity against `[rectPt.left, rectPt.right]`
 * for every atom whose vertical range overlaps `[rectPt.top, rectPt.bottom]` (vertical
 * center inside box OR >= 40% vertical overlap). Preserves original baseline Y and font
 * height, stores exact clipped bounding rects, and flags left-edge geometric spillover.
 */
function isWholeWordDelimiter(ch: string | undefined): boolean {
  if (!ch) return true;
  return /\s/.test(ch) || ch === '|' || ch === '\t';
}

function getAtomFontHeight(a: ColumnTextAtom): number {
  return Math.max(
    4,
    typeof a.fontSizePt === 'number' && Number.isFinite(a.fontSizePt) && a.fontSizePt > 0
      ? a.fontSizePt
      : a.height
  );
}

function atomsShareBaseline(a: ColumnTextAtom, b: ColumnTextAtom): boolean {
  const minH = Math.min(a.height, b.height);
  const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  const distY = Math.abs(a.midY - b.midY);
  return overlapY >= minH * 0.32 || distY <= Math.max(2.2, minH * 0.46);
}

function hasVerticalGridlineBetween(
  x1: number,
  x2: number,
  yTop: number,
  yBottom: number,
  verticalLines?: ColumnVerticalGridLine[],
  minHeightPt = 24
): boolean {
  if (!verticalLines || verticalLines.length === 0) return false;
  const lo = Math.min(x1, x2);
  const hi = Math.max(x1, x2);
  if (hi - lo < 0.5) return false;
  const midY = (yTop + yBottom) / 2;
  for (let i = 0; i < verticalLines.length; i++) {
    const vl = verticalLines[i];
    if (vl.bottom - vl.top < minHeightPt) continue;
    if (vl.x > lo + 0.5 && vl.x < hi - 0.5 && vl.top <= midY + 2 && vl.bottom >= midY - 2) {
      return true;
    }
  }
  return false;
}

/**
 * Ensures any legacy multi-word atoms passed directly to filtering/extraction are
 * split on whitespace into word-level atoms before box clipping and spillover evaluation.
 */
function ensureWordLevelAtoms(atoms: ColumnTextAtom[]): ColumnTextAtom[] {
  let needsSplit = false;
  for (let i = 0; i < atoms.length; i++) {
    if (/\s/.test(atoms[i].text)) {
      needsSplit = true;
      break;
    }
  }
  if (!needsSplit) return atoms;

  const out: ColumnTextAtom[] = [];
  for (let i = 0; i < atoms.length; i++) {
    const a = atoms[i];
    if (!/\s/.test(a.text)) {
      out.push(a);
      continue;
    }
    const parts = subTokenizeTextSpan(
      a.text,
      a.left,
      a.width,
      a.top,
      a.bottom,
      a.source,
      a.confidence,
      {
        fontFamily: a.fontFamily,
        fontSizePt: a.fontSizePt,
        isBold: a.isBold,
        isItalic: a.isItalic,
        color: a.color,
      },
      a.spanId
    );
    for (let p = 0; p < parts.length; p++) {
      if (p === 0 && a.precededBySpace) {
        parts[p].precededBySpace = true;
      }
      if (p === parts.length - 1 && a.followedBySpace) {
        parts[p].followedBySpace = true;
      }
      out.push(parts[p]);
    }
  }
  return out;
}

export function filterAtomsIntersectingRect(
  rawAtoms: ColumnTextAtom[],
  rectPt: ColumnSelectRectPt,
  options?: { wholeWords?: boolean; verticalLines?: ColumnVerticalGridLine[] }
): ColumnTextAtom[] {
  const atoms = ensureWordLevelAtoms(rawAtoms);
  const rLeft = Math.min(rectPt.left, rectPt.right);
  const rRight = Math.max(rectPt.left, rectPt.right);
  const rTop = Math.min(rectPt.top, rectPt.bottom);
  const rBottom = Math.max(rectPt.top, rectPt.bottom);
  const wholeWords = Boolean(options?.wholeWords);
  const verticalLines = options?.verticalLines;

  // Pre-collect vertically overlapping page atoms so we can detect split-glyph touching chains
  // and expand wholeWords cleanly without crossing gutters or vertical gridlines.
  const verticalCandidates: Array<{ idx: number; atom: ColumnTextAtom }> = [];
  for (let i = 0; i < atoms.length; i++) {
    const a = atoms[i];
    if (!a.text || a.text.length === 0) continue;
    if (a.bottom <= rTop - 2 || a.top >= rBottom + 2) continue;
    verticalCandidates.push({ idx: i, atom: a });
  }
  verticalCandidates.sort((a, b) => a.atom.left - b.atom.left);

  // Helper: compute effective unbroken token left edge by walking immediately touching
  // non-whitespace sibling spans leftward (handles PDF kerning/TJ splits of one unbroken word/URL).
  // Never walks across whitespace, hard delimiters, vertical gridlines, or gaps > 0.25 * fontH.
  const resolveUnbrokenTokenOrigLeft = (atomIdx: number, atom: ColumnTextAtom): number => {
    let effLeft = atom.origLeft ?? atom.left;
    if (atom.precededBySpace || !atom.text || isWholeWordDelimiter(atom.text[0])) {
      return effLeft;
    }
    const fontH = getAtomFontHeight(atom);
    const maxTouchGap = 0.25 * fontH;
    const peers: Array<{ idx: number; atom: ColumnTextAtom }> = [];
    for (let p = 0; p < verticalCandidates.length; p++) {
      const cand = verticalCandidates[p];
      if (cand.idx === atomIdx || atomsShareBaseline(atom, cand.atom)) {
        peers.push(cand);
      }
    }
    const pos = peers.findIndex((p) => p.idx === atomIdx);
    if (pos <= 0) return effLeft;

    let cur = atom;
    for (let p = pos - 1; p >= 0; p--) {
      const prev = peers[p].atom;
      if (prev.followedBySpace) break;
      const prevOrigR = prev.origRight ?? prev.right;
      const curOrigL = cur.origLeft ?? cur.left;
      const gap = curOrigL - prevOrigR;
      if (gap > maxTouchGap || gap < -fontH * 0.6) break;
      if (
        hasVerticalGridlineBetween(
          prevOrigR - 0.5,
          curOrigL + 0.5,
          cur.top,
          cur.bottom,
          verticalLines
        )
      ) {
        break;
      }
      if (
        !prev.text ||
        prev.text.length === 0 ||
        /\s/.test(prev.text) ||
        isWholeWordDelimiter(prev.text[prev.text.length - 1])
      ) {
        break;
      }
      effLeft = Math.min(effLeft, prev.origLeft ?? prev.left);
      if (prev.precededBySpace) break;
      cur = prev;
    }
    return effLeft;
  };

  interface CapturedSliceEntry {
    idx: number;
    atom: ColumnTextAtom;
    start: number;
    end: number;
    isSpillover: boolean;
    effectiveOrigLeft: number;
  }

  const capturedByIdx = new Map<number, CapturedSliceEntry>();

  for (let i = 0; i < atoms.length; i++) {
    const a = atoms[i];
    if (a.right <= rLeft || a.left >= rRight || a.bottom <= rTop || a.top >= rBottom) {
      continue;
    }

    const overlapY = Math.max(0, Math.min(a.bottom, rBottom) - Math.max(a.top, rTop));
    const yRatio = overlapY / Math.max(0.5, a.height);
    const centerInsideY = a.midY >= rTop && a.midY <= rBottom;
    if (!centerInsideY && yRatio < 0.4) {
      continue;
    }

    const str = a.text;
    const len = str.length;
    if (len === 0) continue;

    const origLeft = a.origLeft ?? a.left;
    const origRight = a.origRight ?? a.right;
    const fontH = getAtomFontHeight(a);

    // Fast path: word atom sits completely inside [rLeft, rRight]
    if (a.left >= rLeft - 0.5 && a.right <= rRight + 0.5) {
      const leadWs = /^\s*/.exec(str)?.[0].length ?? 0;
      const trailWs = /\s*$/.exec(str)?.[0].length ?? 0;
      const finalStart = leadWs;
      const finalEnd = len - 1 - trailWs;
      if (finalEnd < finalStart) continue;
      const effOrigLeft = resolveUnbrokenTokenOrigLeft(i, a);
      const hardCross =
        Boolean(a.isSpillover) ||
        (effOrigLeft < rLeft - Math.max(14, 1.8 * fontH) && origRight > rLeft);
      capturedByIdx.set(i, {
        idx: i,
        atom: a,
        start: finalStart,
        end: finalEnd,
        isSpillover: hardCross,
        effectiveOrigLeft: effOrigLeft,
      });
      continue;
    }

    // Character-level clipping along X by interpolated character X-centers inside [rLeft, rRight]
    const spanW = Math.max(0.5, a.right - a.left);
    let startIdx = -1;
    let endIdx = -1;
    for (let k = 0; k < len; k++) {
      const charMidX = a.left + ((k + 0.5) / len) * spanW;
      if (charMidX >= rLeft && charMidX <= rRight) {
        if (startIdx === -1) startIdx = k;
        endIdx = k;
      }
    }

    if (startIdx === -1 || endIdx < startIdx) {
      continue;
    }

    const rawSlice = str.slice(startIdx, endIdx + 1);
    const leadWs = /^\s*/.exec(rawSlice)?.[0].length ?? 0;
    const trailWs = /\s*$/.exec(rawSlice)?.[0].length ?? 0;
    let finalStart = startIdx + leadWs;
    let finalEnd = endIdx - trailWs;
    if (finalEnd < finalStart) {
      continue;
    }

    // Compute and store pre-expansion spillover metadata BEFORE whole-word expansion so
    // annotateRowSpilloverVerdicts still knows the token's true unclipped left edge.
    const effOrigLeft = resolveUnbrokenTokenOrigLeft(i, a);
    const isHardLeftEdgeCross =
      Boolean(a.isSpillover) ||
      (effOrigLeft < rLeft - Math.max(14, 1.8 * fontH) && origRight > rLeft);

    // When wholeWords is enabled, ALWAYS expand any partially captured token to its full
    // whitespace-delimited bounds (stopping at whitespace, "|", "\t", or a real vertical
    // column divider >= 24pt tall). Spillover rows are still dropped cleanly at the row level.
    if (wholeWords) {
      while (finalStart > 0 && !isWholeWordDelimiter(str[finalStart - 1])) {
        const prevCharCenterX = a.left + ((finalStart - 0.5) / len) * spanW;
        const curCharCenterX = a.left + ((finalStart + 0.5) / len) * spanW;
        if (hasVerticalGridlineBetween(prevCharCenterX, curCharCenterX, a.top, a.bottom, verticalLines, 24)) {
          break;
        }
        finalStart--;
      }
      while (finalEnd + 1 < len && !isWholeWordDelimiter(str[finalEnd + 1])) {
        const curCharCenterX = a.left + ((finalEnd + 0.5) / len) * spanW;
        const nextCharCenterX = a.left + ((finalEnd + 1.5) / len) * spanW;
        if (hasVerticalGridlineBetween(curCharCenterX, nextCharCenterX, a.top, a.bottom, verticalLines, 24)) {
          break;
        }
        finalEnd++;
      }
    }

    capturedByIdx.set(i, {
      idx: i,
      atom: a,
      start: finalStart,
      end: finalEnd,
      isSpillover: isHardLeftEdgeCross,
      effectiveOrigLeft: effOrigLeft,
    });
  }

  // Whole Words pass across immediately touching spans on the same baseline (gap <= 0.32 * fontHeight),
  // handling slight PDF kerning around hyphens/slashes/mixed alphanumeric characters inside model numbers,
  // stopping immediately at whitespace, hard delimiters ("|", "\t"), or real vertical column dividers >= 24pt tall.
  if (wholeWords && capturedByIdx.size > 0) {
    const mergeSlice = (
      idx: number,
      atom: ColumnTextAtom,
      start: number,
      end: number,
      inheritedSpillover = false,
      inheritedOrigLeft?: number
    ) => {
      if (end < start) return;
      const existing = capturedByIdx.get(idx);
      const atomOrigLeft = atom.origLeft ?? atom.left;
      const nextOrigLeft =
        inheritedOrigLeft !== undefined ? Math.min(inheritedOrigLeft, atomOrigLeft) : atomOrigLeft;
      if (existing) {
        existing.start = Math.min(existing.start, start);
        existing.end = Math.max(existing.end, end);
        existing.effectiveOrigLeft = Math.min(existing.effectiveOrigLeft, nextOrigLeft);
        if (inheritedSpillover) existing.isSpillover = true;
      } else {
        capturedByIdx.set(idx, {
          idx,
          atom,
          start,
          end,
          isSpillover: inheritedSpillover,
          effectiveOrigLeft: nextOrigLeft,
        });
      }
    };

    const seedEntries = Array.from(capturedByIdx.values());
    for (let s = 0; s < seedEntries.length; s++) {
      const seed = seedEntries[s];
      const seedAtom = seed.atom;
      const seedStr = seedAtom.text;
      const seedFontH = getAtomFontHeight(seedAtom);
      const maxTouchGap = 0.32 * seedFontH;

      const baselinePeers: Array<{ idx: number; atom: ColumnTextAtom }> = [];
      for (let p = 0; p < verticalCandidates.length; p++) {
        const cand = verticalCandidates[p];
        if (cand.idx === seed.idx || atomsShareBaseline(seedAtom, cand.atom)) {
          baselinePeers.push(cand);
        }
      }
      const seedPos = baselinePeers.findIndex((p) => p.idx === seed.idx);
      if (seedPos < 0) continue;

      // Walk leftward if the captured slice touches the start of its word with a non-delimiter char
      if (
        seed.start === 0 &&
        !isWholeWordDelimiter(seedStr[0]) &&
        !seedAtom.precededBySpace
      ) {
        let curAtom = seedAtom;
        for (let p = seedPos - 1; p >= 0; p--) {
          const prev = baselinePeers[p];
          if (prev.atom.followedBySpace) break;
          const gap = curAtom.left - prev.atom.right;
          if (gap > maxTouchGap || gap < -seedFontH * 0.6) break;
          if (
            hasVerticalGridlineBetween(
              prev.atom.right - 0.5,
              curAtom.left + 0.5,
              curAtom.top,
              curAtom.bottom,
              verticalLines
            )
          ) {
            break;
          }
          const prevStr = prev.atom.text;
          const prevLen = prevStr.length;
          if (prevLen === 0 || isWholeWordDelimiter(prevStr[prevLen - 1])) break;

          let wordStart = prevLen - 1;
          while (wordStart > 0 && !isWholeWordDelimiter(prevStr[wordStart - 1])) {
            wordStart--;
          }
          mergeSlice(
            prev.idx,
            prev.atom,
            wordStart,
            prevLen - 1,
            seed.isSpillover,
            seed.effectiveOrigLeft
          );
          if (wordStart > 0 || prev.atom.precededBySpace) break;
          curAtom = prev.atom;
        }
      }

      // Walk rightward if the captured slice touches the end of its word with a non-delimiter char
      if (
        seed.end === seedStr.length - 1 &&
        !isWholeWordDelimiter(seedStr[seed.end]) &&
        !seedAtom.followedBySpace
      ) {
        let curAtom = seedAtom;
        for (let p = seedPos + 1; p < baselinePeers.length; p++) {
          const next = baselinePeers[p];
          if (next.atom.precededBySpace) break;
          const gap = next.atom.left - curAtom.right;
          if (gap > maxTouchGap || gap < -seedFontH * 0.6) break;
          if (
            hasVerticalGridlineBetween(
              curAtom.right - 0.5,
              next.atom.left + 0.5,
              curAtom.top,
              curAtom.bottom,
              verticalLines,
              24
            )
          ) {
            break;
          }
          const nextStr = next.atom.text;
          const nextLen = nextStr.length;
          if (nextLen === 0 || isWholeWordDelimiter(nextStr[0])) break;

          let wordEnd = 0;
          while (wordEnd + 1 < nextLen && !isWholeWordDelimiter(nextStr[wordEnd + 1])) {
            wordEnd++;
          }
          mergeSlice(
            next.idx,
            next.atom,
            0,
            wordEnd,
            seed.isSpillover,
            seed.effectiveOrigLeft
          );
          if (wordEnd < nextLen - 1 || next.atom.followedBySpace) break;
          curAtom = next.atom;
        }
      }
    }
  }

  const hit: ColumnTextAtom[] = [];
  for (const entry of capturedByIdx.values()) {
    const a = entry.atom;
    const str = a.text;
    const len = str.length;
    const spanW = Math.max(0.5, a.right - a.left);
    const origLeft = Math.min(entry.effectiveOrigLeft, a.origLeft ?? a.left);
    const origRight = a.origRight ?? a.right;

    const clippedText = str.slice(entry.start, entry.end + 1);
    if (!clippedText.trim()) continue;
    const clippedLeft = a.left + (entry.start / len) * spanW;
    const clippedRight = a.left + ((entry.end + 1) / len) * spanW;
    const clippedWidth = Math.max(0.5, clippedRight - clippedLeft);

    hit.push({
      ...a,
      left: clippedLeft,
      right: clippedRight,
      midX: (clippedLeft + clippedRight) / 2,
      width: clippedWidth,
      text: clippedText,
      origLeft,
      origRight,
      isSpillover: entry.isSpillover,
      precededBySpace:
        entry.start > 0 ? /\s/.test(str[entry.start - 1]) : a.precededBySpace,
      followedBySpace:
        entry.end + 1 < len ? /\s/.test(str[entry.end + 1]) : a.followedBySpace,
      clippedRect: {
        left: clippedLeft,
        top: a.top,
        right: clippedRight,
        bottom: a.bottom,
      },
    });
  }

  return hit;
}

function computeMedian(values: number[], fallback: number): number {
  if (values.length === 0) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

interface AtomRowBucket {
  atoms: ColumnTextAtom[];
  topPt: number;
  bottomPt: number;
  sumMidY: number;
  sumHeight: number;
}

function groupAtomsIntoRowBuckets(atoms: ColumnTextAtom[]): AtomRowBucket[] {
  if (atoms.length === 0) return [];

  const sortedByY = [...atoms].sort((a, b) => a.midY - b.midY || a.left - b.left);
  const buckets: AtomRowBucket[] = [];

  for (let i = 0; i < sortedByY.length; i++) {
    const atom = sortedByY[i];
    let bestBucket: AtomRowBucket | null = null;
    let bestDist = Infinity;

    for (let b = buckets.length - 1; b >= 0; b--) {
      const bucket = buckets[b];
      const avgMidY = bucket.sumMidY / bucket.atoms.length;
      const avgH = bucket.sumHeight / bucket.atoms.length;
      const minH = Math.min(atom.height, avgH);

      // Quick exit once buckets are far above
      if (atom.midY - avgMidY > Math.max(24, avgH * 2.5)) {
        break;
      }

      const overlapY = Math.min(atom.bottom, bucket.bottomPt) - Math.max(atom.top, bucket.topPt);
      const distY = Math.abs(atom.midY - avgMidY);
      const overlaps =
        overlapY >= minH * 0.32 || distY <= Math.max(2.2, minH * 0.46);

      if (overlaps && distY < bestDist) {
        bestDist = distY;
        bestBucket = bucket;
      }
    }

    if (bestBucket) {
      bestBucket.atoms.push(atom);
      bestBucket.topPt = Math.min(bestBucket.topPt, atom.top);
      bestBucket.bottomPt = Math.max(bestBucket.bottomPt, atom.bottom);
      bestBucket.sumMidY += atom.midY;
      bestBucket.sumHeight += atom.height;
    } else {
      buckets.push({
        atoms: [atom],
        topPt: atom.top,
        bottomPt: atom.bottom,
        sumMidY: atom.midY,
        sumHeight: atom.height,
      });
    }
  }

  buckets.sort(
    (a, b) => a.sumMidY / a.atoms.length - b.sumMidY / b.atoms.length
  );
  for (let i = 0; i < buckets.length; i++) {
    buckets[i].atoms.sort((a, b) => a.left - b.left);
  }
  return buckets;
}

/**
 * Groups captured atoms into visual rows by overlapping Y-bands, sorts rows top-to-bottom
 * and atoms left-to-right within each row, and joins tokens cleanly.
 */
export function extractRowsFromAtoms(
  atoms: ColumnTextAtom[],
  boxIdPrefix: string
): ColumnExtractedRow[] {
  const buckets = groupAtomsIntoRowBuckets(atoms);
  if (buckets.length === 0) return [];

  return buckets.map((bucket, idx) => {
    const rowAtoms = bucket.atoms;
    const avgHeight = bucket.sumHeight / rowAtoms.length;
    const avgCharWidth = Math.max(2.5, avgHeight * 0.44);

    let joined = '';
    let hasNative = false;
    let hasOcr = false;
    let minConf = 1;

    // Aggregate dominant text style across row atoms weighted by non-whitespace character count
    let totalStyleWeight = 0;
    let boldWeight = 0;
    let italicWeight = 0;
    let weightedFontSizeSum = 0;
    let fontSizeWeightSum = 0;
    const familyWeights = new Map<string, number>();
    const colorWeights = new Map<string, number>();
    let defaultColorWeight = 0;

    let rowMinLeft = Infinity;
    let rowMaxRight = -Infinity;
    const capturedAtoms: ColumnCapturedAtom[] = [];

    for (let i = 0; i < rowAtoms.length; i++) {
      const cur = rowAtoms[i];
      if (cur.source === 'native') hasNative = true;
      else hasOcr = true;
      if (cur.confidence < minConf) minConf = cur.confidence;

      const cr = cur.clippedRect ?? {
        left: cur.left,
        top: cur.top,
        right: cur.right,
        bottom: cur.bottom,
      };
      if (cr.left < rowMinLeft) rowMinLeft = cr.left;
      if (cr.right > rowMaxRight) rowMaxRight = cr.right;
      capturedAtoms.push({
        text: cur.text,
        left: cr.left,
        top: cr.top,
        right: cr.right,
        bottom: cr.bottom,
        origLeft: cur.origLeft ?? cur.left,
        origRight: cur.origRight ?? cur.right,
        ...(cur.isSpillover ? { isSpillover: true } : {}),
        ...(cur.precededBySpace ? { precededBySpace: true } : {}),
        ...(cur.followedBySpace ? { followedBySpace: true } : {}),
        source: cur.source,
        confidence: cur.confidence,
      });

      const w = Math.max(1, cur.text.replace(/\s+/g, '').length);
      totalStyleWeight += w;
      if (cur.isBold) boldWeight += w;
      if (cur.isItalic) italicWeight += w;
      if (typeof cur.fontSizePt === 'number' && Number.isFinite(cur.fontSizePt) && cur.fontSizePt > 0) {
        weightedFontSizeSum += cur.fontSizePt * w;
        fontSizeWeightSum += w;
      }
      if (cur.fontFamily) {
        familyWeights.set(cur.fontFamily, (familyWeights.get(cur.fontFamily) || 0) + w);
      }
      if (cur.color) {
        colorWeights.set(cur.color, (colorWeights.get(cur.color) || 0) + w);
      } else {
        defaultColorWeight += w;
      }

      if (i === 0) {
        joined = cur.text;
      } else {
        const prev = rowAtoms[i - 1];
        const gap = cur.left - prev.right;
        const needsSpace =
          cur.precededBySpace ||
          prev.followedBySpace ||
          gap > Math.max(1.2, avgCharWidth * 0.36);
        joined += needsSpace ? ` ${cur.text}` : cur.text;
      }
    }

    let dominantFamily: string | undefined;
    let bestFamilyW = 0;
    for (const [fam, fw] of familyWeights.entries()) {
      if (fw > bestFamilyW) {
        bestFamilyW = fw;
        dominantFamily = fam;
      }
    }

    let dominantColor: string | undefined;
    let bestColorW = defaultColorWeight;
    for (const [col, cw] of colorWeights.entries()) {
      if (cw > bestColorW) {
        bestColorW = cw;
        dominantColor = col;
      }
    }

    const dominantFontSizePt =
      fontSizeWeightSum > 0
        ? Math.round((weightedFontSizeSum / fontSizeWeightSum) * 10) / 10
        : undefined;
    const isBold = totalStyleWeight > 0 && boldWeight >= totalStyleWeight * 0.5;
    const isItalic = totalStyleWeight > 0 && italicWeight >= totalStyleWeight * 0.5;

    const yPt = bucket.sumMidY / rowAtoms.length;
    const source: 'native' | 'ocr' | 'mixed' =
      hasNative && hasOcr ? 'mixed' : hasOcr ? 'ocr' : 'native';

    const extractedRow: ColumnExtractedRowWithAtoms = {
      id: `${boxIdPrefix}-r${idx}`,
      yPt,
      topPt: bucket.topPt,
      bottomPt: bucket.bottomPt,
      heightPt: Math.max(4, bucket.bottomPt - bucket.topPt),
      rawText: joined.trim(),
      source,
      minConfidence: minConf,
      capturedAtoms,
      ...(Number.isFinite(rowMinLeft) ? { leftPt: rowMinLeft } : {}),
      ...(Number.isFinite(rowMaxRight) ? { rightPt: rowMaxRight } : {}),
      ...(dominantFamily ? { fontFamily: dominantFamily } : {}),
      ...(dominantFontSizePt !== undefined ? { fontSizePt: dominantFontSizePt } : {}),
      ...(isBold ? { isBold: true } : {}),
      ...(isItalic ? { isItalic: true } : {}),
      ...(dominantColor ? { color: dominantColor } : {}),
    };
    return extractedRow;
  });
}

function getRowFontHeightPt(row: ColumnExtractedRowWithAtoms): number {
  return Math.max(
    4,
    typeof row.fontSizePt === 'number' && Number.isFinite(row.fontSizePt) && row.fontSizePt > 0
      ? row.fontSizePt
      : row.heightPt
  );
}

function rowSharesBaselineWithAtom(
  row: ColumnExtractedRowWithAtoms,
  atom: ColumnTextAtom
): boolean {
  const minH = Math.min(row.heightPt, atom.height);
  const overlapY = Math.min(row.bottomPt, atom.bottom) - Math.max(row.topPt, atom.top);
  const distY = Math.abs(row.yPt - atom.midY);
  return overlapY >= minH * 0.32 || distY <= Math.max(2.2, minH * 0.46);
}

/**
 * Returns the set of `rowIdx` values that belong to any tight horizontal cluster of
 * at least `minClusterSize` rows whose X coordinates span <= `maxSpreadPt`.
 */
function findTightClusterRowIndices(
  entries: Array<{ rowIdx: number; value: number }>,
  maxSpreadPt = 3.5,
  minClusterSize = 2
): Set<number> {
  const aligned = new Set<number>();
  if (entries.length < minClusterSize) return aligned;
  const sorted = [...entries].sort((a, b) => a.value - b.value);
  let left = 0;
  for (let right = 0; right < sorted.length; right++) {
    while (sorted[right].value - sorted[left].value > maxSpreadPt) {
      left++;
    }
    if (right - left + 1 >= minClusterSize) {
      for (let k = left; k <= right; k++) {
        aligned.add(sorted[k].rowIdx);
      }
    }
  }
  return aligned;
}

/**
 * Border-Gated Spillover Scorer with Column-Boundary Alignment Guard, Heavyweight Tri-Anchor
 * X-Edge Lock, and Light Clues. Evaluates spillover consistently per row inside `rectPt`:
 * - Rows that fail the strict Border-Crossing Gate ((a) single-token left-edge crossing,
 *   (b1) single-token vertical gridline crossing, (c) multi-word pre-box continuity) are ALWAYS kept.
 * - Column-Boundary Alignment Guard protects adjacent table columns whose prevWord right edges
 *   or firstAtom left edges cluster tightly (>= 2 rows within 3.5pt).
 * - Requires at least 1 clean non-border-crossing row in the column before rejecting anything.
 * - Hard spillover ((a) or (b1)) is rejected immediately when >= 1 clean row exists.
 * - Multi-word pre-box continuity ((c), including ragged multi-word flow across a vertical gridline)
 *   requires >= 4 clean rows and uses Tri-Anchor X-Edge Lock + Light Clues (font size, font style,
 *   content type, orphan Y-baseline, and vertical gridline crossing).
 */
function annotateRowSpilloverVerdicts(
  rows: ColumnExtractedRowWithAtoms[],
  allWordAtoms: ColumnTextAtom[],
  rectPt: ColumnSelectRectPt,
  verticalLines?: ColumnVerticalGridLine[]
): void {
  if (rows.length === 0) return;

  const boxLeft = rectPt.left;
  const boxRight = rectPt.right;
  const boxWidth = Math.max(1, boxRight - boxLeft);

  // Pre-filter page atoms vertically overlapping the selection box for fast same-baseline lookups
  const pageBandAtoms: ColumnTextAtom[] = [];
  for (let i = 0; i < allWordAtoms.length; i++) {
    const a = allWordAtoms[i];
    if (!a.text || a.text.length === 0) continue;
    if (a.bottom <= rectPt.top - 4 || a.top >= rectPt.bottom + 4) continue;
    pageBandAtoms.push(a);
  }
  pageBandAtoms.sort((a, b) => (a.origLeft ?? a.left) - (b.origLeft ?? b.left));

  interface RowGateInfo {
    row: ColumnExtractedRowWithAtoms;
    fontH: number;
    signalA: boolean;
    signalB1: boolean;
    signalB1GridlineX: number | null;
    signalC: boolean;
    crossedVerticalGridline: boolean;
    isHardSpillover: boolean;
    isBorderCrossing: boolean;
    phraseLeftBoundPt: number;
    firstOrigLeft: number;
    lastOrigRight: number;
    prevWordRight: number | null;
  }

  const gateInfos: RowGateInfo[] = new Array(rows.length);

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    const fontH = getRowFontHeightPt(row);
    const atoms = row.capturedAtoms ?? [];
    const firstAtom = atoms[0];
    const lastAtom = atoms.length > 0 ? atoms[atoms.length - 1] : undefined;
    const firstOrigLeft = firstAtom ? firstAtom.origLeft ?? firstAtom.left : row.leftPt ?? boxLeft;
    const firstOrigRight = firstAtom ? firstAtom.origRight ?? firstAtom.right : row.rightPt ?? boxLeft;
    const lastOrigRight = lastAtom
      ? lastAtom.origRight ?? lastAtom.right
      : row.rightPt ?? firstOrigRight;

    // Collect all page word atoms sharing this row's Y-baseline
    const sameLinePageAtoms: ColumnTextAtom[] = [];
    for (let p = 0; p < pageBandAtoms.length; p++) {
      const pa = pageBandAtoms[p];
      if (rowSharesBaselineWithAtom(row, pa)) {
        sameLinePageAtoms.push(pa);
      }
    }

    // Signal (a): Hard single-token left-edge crossing evaluated on the row's leading atom.
    // Requires the leading token to originate meaningfully left of boxLeft (>= max(14pt, 1.8*fontH))
    // so slightly clipping 1-2 characters off a normal column word does not nuke the row.
    const rowRightExtent = Math.max(firstOrigRight, lastOrigRight, row.rightPt ?? firstOrigRight);
    const signalA =
      Boolean(firstAtom) &&
      firstOrigLeft < boxLeft - Math.max(14, 1.8 * fontH) &&
      rowRightExtent > boxLeft;

    // Signal (b1): Hard single-token vertical gridline crossing strictly near the box's left edge.
    // Require a meaningful column-divider vertical span >= max(24pt, 2.2 * fontH) and keep maxLineX
    // tight near boxLeft (never reaching deep inside the column).
    let signalB1 = false;
    let signalB1GridlineX: number | null = null;
    const minDividerH = Math.max(24, fontH * 2.2);
    const minLineX = boxLeft - Math.max(10, 1.2 * fontH);
    const maxLineX = Math.min(boxRight - 2, boxLeft + Math.min(8, boxWidth * 0.12));
    if (verticalLines && verticalLines.length > 0 && atoms.length > 0) {
      for (let v = 0; v < verticalLines.length; v++) {
        const vl = verticalLines[v];
        if (vl.bottom - vl.top < minDividerH) continue;
        if (vl.x < minLineX || vl.x > maxLineX) continue;
        if (vl.top > row.yPt + 2 || vl.bottom < row.yPt - 2) continue;

        for (let k = 0; k < atoms.length; k++) {
          const ca = atoms[k];
          const oL = ca.origLeft ?? ca.left;
          const oR = ca.origRight ?? ca.right;
          if (oL < vl.x - 1.5 && oR > vl.x + 1.5 && oR > boxLeft) {
            signalB1 = true;
            signalB1GridlineX = vl.x;
            break;
          }
        }
        if (signalB1) break;
      }
    }

    // Find pre-box word atom on the same Y-baseline immediately to the left of firstAtom
    let prevWord: ColumnTextAtom | null = null;
    for (let p = sameLinePageAtoms.length - 1; p >= 0; p--) {
      const pa = sameLinePageAtoms[p];
      const paL = pa.origLeft ?? pa.left;
      const paR = pa.origRight ?? pa.right;
      // Skip atoms that are the same as or to the right of firstAtom
      if (paL >= firstOrigLeft - 0.5) continue;
      if (paL >= boxLeft - 0.5) continue;
      if (paR <= firstOrigLeft + 1.5) {
        prevWord = pa;
        break;
      }
    }

    const prevWordLeft = prevWord !== null ? (prevWord.origLeft ?? prevWord.left) : null;
    const prevWordRight = prevWord !== null ? (prevWord.origRight ?? prevWord.right) : null;

    // Check whether a real vertical column divider (>= minDividerH) lies between prevWord.right and firstOrigLeft
    let hasSeparatingGridline = false;
    if (
      prevWordLeft !== null &&
      prevWordRight !== null &&
      verticalLines &&
      verticalLines.length > 0
    ) {
      for (let v = 0; v < verticalLines.length; v++) {
        const vl = verticalLines[v];
        if (vl.bottom - vl.top < minDividerH) continue;
        if (vl.top > row.yPt + 2 || vl.bottom < row.yPt - 2) continue;
        if (
          vl.x >= prevWordRight - 1.5 &&
          vl.x <= firstOrigLeft + 1.5 &&
          vl.x > prevWordLeft + 0.5 &&
          vl.x < firstOrigRight - 0.5
        ) {
          hasSeparatingGridline = true;
          break;
        }
      }
    }

    // Tighten pre-box continuity gap thresholds:
    // - Across a vertical gridline: <= 0.75 * fontH (normal single-space prose only)
    // - Without a vertical gridline: <= 1.1 * fontH
    const preBoxGap = prevWordRight !== null ? firstOrigLeft - prevWordRight : Infinity;
    const maxPreBoxGap = hasSeparatingGridline ? 0.75 * fontH : 1.1 * fontH;
    const hasPreBoxWordFlow =
      prevWord !== null && preBoxGap >= -fontH * 0.5 && preBoxGap <= maxPreBoxGap;

    // Trace the full continuous leftward phrase flowing into this row (for Orphan Y-baseline check)
    let phraseLeftBoundPt = firstOrigLeft;
    if (hasPreBoxWordFlow && prevWord) {
      const maxPhraseGap = 1.1 * fontH;
      let curL = prevWord.origLeft ?? prevWord.left;
      phraseLeftBoundPt = Math.min(phraseLeftBoundPt, curL);
      for (let p = sameLinePageAtoms.length - 1; p >= 0; p--) {
        const pa = sameLinePageAtoms[p];
        const paL = pa.origLeft ?? pa.left;
        const paR = pa.origRight ?? pa.right;
        if (paL >= curL - 0.5) continue;
        const gap = curL - paR;
        if (gap >= -fontH * 0.5 && gap <= maxPhraseGap) {
          curL = paL;
          phraseLeftBoundPt = Math.min(phraseLeftBoundPt, curL);
        } else if (gap > maxPhraseGap) {
          break;
        }
      }
    }

    // Soft border-crossing candidate: multi-word pre-box continuity (including across a gridline)
    const signalC = hasPreBoxWordFlow;
    const crossedVerticalGridline = hasPreBoxWordFlow && hasSeparatingGridline;
    const isHardSpillover = signalA || signalB1;
    const isBorderCrossing = isHardSpillover || signalC;

    gateInfos[r] = {
      row,
      fontH,
      signalA,
      signalB1,
      signalB1GridlineX,
      signalC,
      crossedVerticalGridline,
      isHardSpillover,
      isBorderCrossing,
      phraseLeftBoundPt,
      firstOrigLeft,
      lastOrigRight,
      prevWordRight,
    };
  }

  // Column-Boundary Alignment Guard:
  // Across all non-hard-spillover rows that have a prevWord to the left of boxLeft, check if
  // prevWord.right clusters tightly (>= 2 rows within 3.5pt, e.g. right-aligned Qty column) OR
  // firstOrigLeft clusters tightly (>= 2 rows within 3.5pt, e.g. left-aligned Description column).
  // Rows belonging to an aligned column boundary are table column dividers, NOT multi-word spillover.
  const prevRightEntries: Array<{ rowIdx: number; value: number }> = [];
  const firstLeftEntries: Array<{ rowIdx: number; value: number }> = [];
  for (let r = 0; r < gateInfos.length; r++) {
    const info = gateInfos[r];
    if (info.isHardSpillover || info.prevWordRight === null) continue;
    prevRightEntries.push({ rowIdx: r, value: info.prevWordRight });
    firstLeftEntries.push({ rowIdx: r, value: info.firstOrigLeft });
  }

  const alignedPrevRightRows = findTightClusterRowIndices(prevRightEntries, 3.5, 2);
  const alignedFirstLeftRows = findTightClusterRowIndices(firstLeftEntries, 3.5, 2);

  for (let r = 0; r < gateInfos.length; r++) {
    const info = gateInfos[r];
    if (info.isHardSpillover || !info.signalC) continue;
    if (alignedPrevRightRows.has(r) || alignedFirstLeftRows.has(r)) {
      info.signalC = false;
      info.crossedVerticalGridline = false;
      info.isBorderCrossing = false;
    }
  }

  // Hard-Reject Protection via Tri-Anchor X-Edge Lock:
  // Use unclipped token bounds (firstOrigLeft, lastOrigRight, center) so a clipped spillover URL
  // at boxLeft cannot masquerade as a left-aligned column row, while true aligned column rows
  // (e.g. right-aligned prices "16.049063", "80.378958" or left-aligned model codes "630X246")
  // matching the locked column anchor within 4pt are protected from Signal (a) / Signal (b1).
  if (gateInfos.length >= 2) {
    const nonCrossingPool = gateInfos.filter((g) => !g.isBorderCrossing);
    const lockPool = nonCrossingPool.length >= 3 ? nonCrossingPool : gateInfos;

    const getOrigAnchorVal = (
      info: RowGateInfo,
      kind: 'left' | 'right' | 'center'
    ): number => {
      if (kind === 'left') return info.firstOrigLeft;
      if (kind === 'right') return info.lastOrigRight;
      return (info.firstOrigLeft + info.lastOrigRight) / 2;
    };

    const evalProtectionAnchor = (kind: 'left' | 'right' | 'center') => {
      const poolVals = lockPool.map((g) => getOrigAnchorVal(g, kind));
      const median = computeMedian(poolVals, 0);
      const poolDevs = poolVals.map((v) => Math.abs(v - median));
      const medianDev = computeMedian(poolDevs, Infinity);
      let poolWithin4 = 0;
      for (let i = 0; i < poolDevs.length; i++) {
        if (poolDevs[i] <= 4) poolWithin4++;
      }
      let allWithin4 = 0;
      for (let i = 0; i < gateInfos.length; i++) {
        if (Math.abs(getOrigAnchorVal(gateInfos[i], kind) - median) <= 4) {
          allWithin4++;
        }
      }
      return {
        kind,
        median,
        medianDev,
        poolWithin4Count: poolWithin4,
        poolWithin4Ratio: poolWithin4 / poolVals.length,
        allWithin4Count: allWithin4,
        allWithin4Ratio: allWithin4 / gateInfos.length,
      };
    };

    const protectionCandidates = (['left', 'right', 'center'] as const)
      .map(evalProtectionAnchor)
      .filter((a) => a.poolWithin4Count >= 2 && a.poolWithin4Ratio >= 0.6 && a.allWithin4Ratio >= 0.6);

    if (protectionCandidates.length > 0) {
      protectionCandidates.sort((a, b) => {
        if (Math.abs(b.allWithin4Ratio - a.allWithin4Ratio) > 0.05) {
          return b.allWithin4Ratio - a.allWithin4Ratio;
        }
        return a.medianDev - b.medianDev || b.poolWithin4Ratio - a.poolWithin4Ratio;
      });
      const guardAnchor = protectionCandidates[0];
      for (let r = 0; r < gateInfos.length; r++) {
        const info = gateInfos[r];
        if (!info.isHardSpillover) continue;
        const rowVal = getOrigAnchorVal(info, guardAnchor.kind);
        if (Math.abs(rowVal - guardAnchor.median) <= 4) {
          info.signalA = false;
          info.signalB1 = false;
          info.signalB1GridlineX = null;
          info.isHardSpillover = false;
          info.isBorderCrossing = info.signalC;
        }
      }
    }
  }

  const cleanInfos = gateInfos.filter((g) => !g.isBorderCrossing);

  // Guard: require at least 1 clean non-border-crossing row before rejecting anything
  if (cleanInfos.length === 0) {
    for (let r = 0; r < rows.length; r++) {
      rows[r].isSpilloverRow = false;
      rows[r].spilloverReason = undefined;
    }
    return;
  }

  // Precompute consensus stats from clean rows (only used when cleanInfos.length >= 4)
  const canRunConsensus = cleanInfos.length >= 4;

  // Heavyweight Clue: Tri-Anchor X-Edge Lock (left, right, center)
  let lockActive = false;
  let lockAnchor: 'left' | 'right' | 'center' = 'left';
  let lockMedian = 0;
  let lockVeryTight = false;

  // Light Clues consensus baselines
  let cleanMedianFontH = 10;
  let boldConsensus: boolean | null = null;
  let italicConsensus: boolean | null = null;
  let familyConsensus: string | null = null;
  let cleanIsNumericConsensus = false;
  let cleanHasPeerBaselineConsensus = false;

  const hasIndependentPeerAtomOnLine = (
    info: RowGateInfo,
    excludeLeftPhrase: boolean
  ): boolean => {
    const margin = Math.max(8, 1.5 * info.fontH);
    const leftCutoff = excludeLeftPhrase
      ? info.phraseLeftBoundPt - margin
      : boxLeft - margin;
    const rightCutoff = boxRight + margin;
    for (let p = 0; p < pageBandAtoms.length; p++) {
      const pa = pageBandAtoms[p];
      if (!rowSharesBaselineWithAtom(info.row, pa)) continue;
      const paL = pa.origLeft ?? pa.left;
      const paR = pa.origRight ?? pa.right;
      if (paR < leftCutoff || paL > rightCutoff) {
        return true;
      }
    }
    return false;
  };

  if (canRunConsensus) {
    const n = cleanInfos.length;

    // 1. Tri-Anchor X-Edge Lock
    const lefts: number[] = [];
    const rights: number[] = [];
    const centers: number[] = [];
    for (let i = 0; i < n; i++) {
      const r = cleanInfos[i].row;
      const l = r.leftPt ?? boxLeft;
      const ri = r.rightPt ?? boxRight;
      lefts.push(l);
      rights.push(ri);
      centers.push((l + ri) / 2);
    }

    const evalAnchor = (kind: 'left' | 'right' | 'center', vals: number[]) => {
      const median = computeMedian(vals, 0);
      const devs = vals.map((v) => Math.abs(v - median));
      const medianDev = computeMedian(devs, Infinity);
      let within6 = 0;
      for (let i = 0; i < devs.length; i++) {
        if (devs[i] <= 6) within6++;
      }
      const within6Ratio = within6 / vals.length;
      return { kind, median, medianDev, within6Ratio };
    };

    const anchorCandidates = [
      evalAnchor('left', lefts),
      evalAnchor('right', rights),
      evalAnchor('center', centers),
    ].filter((a) => a.within6Ratio >= 0.7);

    if (anchorCandidates.length > 0) {
      anchorCandidates.sort(
        (a, b) => a.medianDev - b.medianDev || b.within6Ratio - a.within6Ratio
      );
      const winner = anchorCandidates[0];
      lockActive = true;
      lockAnchor = winner.kind;
      lockMedian = winner.median;
      lockVeryTight = winner.medianDev <= 3.5;
    }

    // 2. Font size median
    cleanMedianFontH = computeMedian(
      cleanInfos.map((g) => g.fontH),
      10
    );

    // 3. Font style consensus (>= 75% of clean rows)
    let boldCount = 0;
    let italicCount = 0;
    const familyCounts = new Map<string, number>();
    let numericCount = 0;
    let peerCount = 0;

    for (let i = 0; i < n; i++) {
      const ci = cleanInfos[i];
      if (ci.row.isBold) boldCount++;
      if (ci.row.isItalic) italicCount++;
      if (ci.row.fontFamily) {
        const fam = ci.row.fontFamily.trim().toLowerCase();
        if (fam) familyCounts.set(fam, (familyCounts.get(fam) || 0) + 1);
      }
      if (isTokenNumericOrCurrency(ci.row.rawText)) numericCount++;
      if (hasIndependentPeerAtomOnLine(ci, false)) peerCount++;
    }

    if (boldCount / n >= 0.75) boldConsensus = true;
    else if ((n - boldCount) / n >= 0.75) boldConsensus = false;

    if (italicCount / n >= 0.75) italicConsensus = true;
    else if ((n - italicCount) / n >= 0.75) italicConsensus = false;

    for (const [fam, cnt] of familyCounts.entries()) {
      if (cnt / n >= 0.75) {
        familyConsensus = fam;
        break;
      }
    }

    cleanIsNumericConsensus = numericCount / n >= 0.75;
    cleanHasPeerBaselineConsensus = peerCount / n >= 0.7;
  }

  // Apply per-row verdict cleanly
  const droppedSummary: Array<{ text: string; reason: string }> = [];

  for (let r = 0; r < gateInfos.length; r++) {
    const info = gateInfos[r];
    if (!info.isBorderCrossing) {
      info.row.isSpilloverRow = false;
      info.row.spilloverReason = undefined;
      continue;
    }

    if (info.isHardSpillover) {
      const reason =
        info.signalB1 && info.signalB1GridlineX !== null
          ? `hard-gridline-token@x=${(Math.round(info.signalB1GridlineX * 10) / 10).toFixed(1)}`
          : info.signalB1
          ? 'hard-gridline-token'
          : 'hard-single-token';
      info.row.isSpilloverRow = true;
      info.row.spilloverReason = reason;
      droppedSummary.push({ text: info.row.rawText, reason });
      continue;
    }

    // Signal (c) only (multi-word pre-box continuity, optionally crossing a vertical gridline)
    if (!canRunConsensus) {
      info.row.isSpilloverRow = false;
      info.row.spilloverReason = undefined;
      continue;
    }

    // Evaluate Heavyweight X-Edge Lock deviation
    let xEdgeDeviated = false;
    if (lockActive) {
      const l = info.row.leftPt ?? boxLeft;
      const ri = info.row.rightPt ?? boxRight;
      const rowAnchorVal =
        lockAnchor === 'left' ? l : lockAnchor === 'right' ? ri : (l + ri) / 2;
      xEdgeDeviated = Math.abs(rowAnchorVal - lockMedian) > 7;
    }

    // Evaluate Light Clues (4 content/style/layout clues + 1 vertical-gridline crossing clue)
    let lightClues = 0;

    // Clue 1: Font size mismatch (>= 15% or >= 1.5pt)
    const fontDiff = Math.abs(info.fontH - cleanMedianFontH);
    if (fontDiff >= 1.5 || fontDiff / Math.max(1, cleanMedianFontH) >= 0.15) {
      lightClues++;
    }

    // Clue 2: Font style mismatch (bold / italic / fontFamily vs >= 75% consensus)
    const rowFam = info.row.fontFamily ? info.row.fontFamily.trim().toLowerCase() : '';
    const styleMismatch =
      (boldConsensus !== null && Boolean(info.row.isBold) !== boldConsensus) ||
      (italicConsensus !== null && Boolean(info.row.isItalic) !== italicConsensus) ||
      (familyConsensus !== null && rowFam.length > 0 && rowFam !== familyConsensus);
    if (styleMismatch) {
      lightClues++;
    }

    // Clue 3: Content-type mismatch (>= 75% numeric column vs non-numeric prose/URL)
    if (cleanIsNumericConsensus && !isTokenNumericOrCurrency(info.row.rawText)) {
      lightClues++;
    }

    // Clue 4: Orphan Y-baseline
    if (cleanHasPeerBaselineConsensus && !hasIndependentPeerAtomOnLine(info, true)) {
      lightClues++;
    }

    // Clue 5: Ragged multi-word prose crossed a vertical table gridline
    if (info.crossedVerticalGridline) {
      lightClues++;
    }

    const rejectByTightLock = xEdgeDeviated && lockVeryTight;
    const rejectByLockPlusClue = xEdgeDeviated && lightClues >= 1;
    const rejectByLightClues = lightClues >= 2;

    if (rejectByTightLock || rejectByLockPlusClue || rejectByLightClues) {
      const reason =
        xEdgeDeviated && info.crossedVerticalGridline
          ? 'x-edge-lock+gridline'
          : rejectByTightLock
          ? 'x-edge-lock'
          : rejectByLockPlusClue
          ? 'x-edge-lock+clue'
          : 'consensus-2-clues';
      info.row.isSpilloverRow = true;
      info.row.spilloverReason = reason;
      droppedSummary.push({ text: info.row.rawText, reason });
    } else {
      info.row.isSpilloverRow = false;
      info.row.spilloverReason = undefined;
    }
  }

  if (droppedSummary.length > 0) {
    console.debug('[ColumnSelect] Spillover rows dropped:', {
      box: {
        left: Math.round(boxLeft * 10) / 10,
        top: Math.round(rectPt.top * 10) / 10,
        right: Math.round(boxRight * 10) / 10,
        bottom: Math.round(rectPt.bottom * 10) / 10,
      },
      cleanRowCount: cleanInfos.length,
      dropped: droppedSummary,
    });
  }
}

export function extractColumnBoxFromRect(
  allAtoms: ColumnTextAtom[],
  rectPt: ColumnSelectRectPt,
  options?: {
    boxId?: string;
    splitGroupId?: string;
    wholeWords?: boolean;
    verticalLines?: ColumnVerticalGridLine[];
  }
): ColumnSelectionBox {
  const normalizedRect: ColumnSelectRectPt = {
    left: Math.min(rectPt.left, rectPt.right),
    top: Math.min(rectPt.top, rectPt.bottom),
    right: Math.max(rectPt.left, rectPt.right),
    bottom: Math.max(rectPt.top, rectPt.bottom),
  };
  const id =
    options?.boxId ||
    `col-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const useWholeWords =
    typeof options?.wholeWords === 'boolean'
      ? options.wholeWords
      : getColumnCopyOptions().wholeWords;
  const wordAtoms = ensureWordLevelAtoms(allAtoms);
  const hitAtoms = filterAtomsIntersectingRect(wordAtoms, normalizedRect, {
    wholeWords: useWholeWords,
    verticalLines: options?.verticalLines,
  });
  const rows = extractRowsFromAtoms(hitAtoms, id) as ColumnExtractedRowWithAtoms[];
  annotateRowSpilloverVerdicts(rows, wordAtoms, normalizedRect, options?.verticalLines);
  return {
    id,
    rectPt: normalizedRect,
    rows,
    ...(options?.splitGroupId ? { splitGroupId: options.splitGroupId } : {}),
  };
}

/**
 * Returns true if at least `minFraction` (e.g. 75%) of `values` fall inside a tight
 * horizontal cluster of width <= `maxSpreadPt` (2.5pt), OR if the IQR is <= `maxSpreadPt`.
 */
function hasAlignedCluster(
  values: number[],
  maxSpreadPt = 2.5,
  minFraction = 0.75
): boolean {
  if (values.length < 2) return false;
  const sorted = [...values].sort((a, b) => a - b);
  const required = Math.ceil(sorted.length * minFraction);

  let left = 0;
  for (let right = 0; right < sorted.length; right++) {
    while (sorted[right] - sorted[left] > maxSpreadPt) {
      left++;
    }
    if (right - left + 1 >= required) {
      return true;
    }
  }
  return false;
}

function isTokenNumericOrCurrency(text: string): boolean {
  const cleaned = cleanNumericCellText(text).replace(/%$/, '').trim();
  if (!cleaned) return false;
  return parseNumericValue(cleaned) !== null || parseNumericValue(text) !== null;
}

/**
 * Multi-Column Auto-Split (Two-Tier Gutter Detection):
 * 1) Normalizes tokens by trimming leading/trailing spaces and sub-tokenizing internal runs
 *    of 2+ spaces (`/\s{2,}/`) with character-index proportional xMin/xMax bounds.
 * 2) Projects tokens onto the X-axis to find clean vertical whitespace gutters.
 * 3) Tier 1 (Wide Unconditional Gutter): splits on any clean gutter > max(8pt, 1.5 * medianCharWidth).
 * 4) Tier 2 (Tight Aligned-Column Gutter): for 2+ non-empty rows, also splits on any clean gutter
 *    > max(4.5pt, 0.9 * medianCharWidth) when flanking tokens show vertical alignment across >=75%
 *    of rows (left-justified right column, right-justified left column, center-aligned column,
 *    or numeric <-> non-numeric type transition).
 */
export function detectMultiColumnSplits(
  allAtoms: ColumnTextAtom[],
  rectPt: ColumnSelectRectPt,
  pageWidthPt: number
): ColumnSelectRectPt[] {
  const normRect: ColumnSelectRectPt = {
    left: Math.min(rectPt.left, rectPt.right),
    top: Math.min(rectPt.top, rectPt.bottom),
    right: Math.max(rectPt.left, rectPt.right),
    bottom: Math.max(rectPt.top, rectPt.bottom),
  };

  const rawHits = filterAtomsIntersectingRect(allAtoms, normRect);
  if (rawHits.length < 2) {
    return [normRect];
  }

  // Defensive normalization & 2+ space sub-tokenization before X-axis projection
  const tokens: ColumnTextAtom[] = [];
  for (let i = 0; i < rawHits.length; i++) {
    const a = rawHits[i];
    if (!a.text || !a.text.trim()) continue;
    const needsSubSplit = /^\s|\s$|\s{2,}/.test(a.text);
    if (needsSubSplit) {
      const parts = subTokenizeTextSpan(
        a.text,
        a.left,
        a.width,
        a.top,
        a.bottom,
        a.source,
        a.confidence,
        {
          fontFamily: a.fontFamily,
          fontSizePt: a.fontSizePt,
          isBold: a.isBold,
          isItalic: a.isItalic,
          color: a.color,
        }
      );
      for (let p = 0; p < parts.length; p++) {
        tokens.push(parts[p]);
      }
    } else {
      tokens.push(a);
    }
  }

  if (tokens.length < 2) {
    return [normRect];
  }

  const charWidths: number[] = [];
  const heights: number[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    heights.push(t.height);
    const len = Math.max(1, t.text.length);
    const cw = t.width / len;
    if (Number.isFinite(cw) && cw >= 1.2 && cw <= 30) {
      charWidths.push(cw);
    }
  }
  const medianFontSize = Math.max(5, computeMedian(heights, 10) / 1.05);
  const fallbackCharWidth = medianFontSize * 0.52;
  const medianCharWidth = Math.max(
    2.5,
    Math.min(20, computeMedian(charWidths, fallbackCharWidth))
  );

  const tier1MinGutterPt = Math.max(8, 1.5 * medianCharWidth);
  const tier2MinGutterPt = Math.max(4.5, 0.9 * medianCharWidth);

  // Project normalized tokens onto X-axis to find all clean vertical whitespace gutters
  const intervals = tokens
    .map((t) => ({ left: t.left, right: t.right }))
    .sort((a, b) => a.left - b.left || a.right - b.right);

  const covered: Array<{ left: number; right: number }> = [];
  for (let i = 0; i < intervals.length; i++) {
    const cur = intervals[i];
    if (covered.length === 0 || cur.left > covered[covered.length - 1].right) {
      covered.push({ left: cur.left, right: cur.right });
    } else {
      covered[covered.length - 1].right = Math.max(
        covered[covered.length - 1].right,
        cur.right
      );
    }
  }

  if (covered.length < 2) {
    return [normRect];
  }

  // Group tokens into visual rows for Tier 2 vertical alignment & type-transition checks
  const rowBuckets = groupAtomsIntoRowBuckets(tokens);
  const nonEmptyRowCount = rowBuckets.length;

  const isAlignedTightGutter = (gutterLeft: number, gutterRight: number): boolean => {
    if (nonEmptyRowCount < 2) return false;
    const gutterMid = (gutterLeft + gutterRight) / 2;

    const leftFlankTokens: ColumnTextAtom[] = [];
    const rightFlankTokens: ColumnTextAtom[] = [];

    for (let r = 0; r < rowBuckets.length; r++) {
      const rowAtoms = rowBuckets[r].atoms;
      let leftBest: ColumnTextAtom | null = null;
      let rightBest: ColumnTextAtom | null = null;

      for (let k = 0; k < rowAtoms.length; k++) {
        const tok = rowAtoms[k];
        if (tok.right <= gutterMid) {
          leftBest = tok;
        } else if (tok.left >= gutterMid) {
          rightBest = tok;
          break;
        }
      }

      if (leftBest) leftFlankTokens.push(leftBest);
      if (rightBest) rightFlankTokens.push(rightBest);
    }

    // 1. Left-justified right column (xMin of first token to right of gutter clusters within <= 2.5pt)
    if (rightFlankTokens.length >= 2) {
      const rightXMins = rightFlankTokens.map((t) => t.left);
      if (hasAlignedCluster(rightXMins, 2.5, 0.75)) {
        return true;
      }
    }

    // 2. Right-justified left column (xMax of last token to left of gutter clusters within <= 2.5pt)
    if (leftFlankTokens.length >= 2) {
      const leftXMaxs = leftFlankTokens.map((t) => t.right);
      if (hasAlignedCluster(leftXMaxs, 2.5, 0.75)) {
        return true;
      }
    }

    // 3. Center-aligned column (midpoints on either side cluster within <= 2.5pt)
    if (leftFlankTokens.length >= 2) {
      const leftMids = leftFlankTokens.map((t) => (t.left + t.right) / 2);
      if (hasAlignedCluster(leftMids, 2.5, 0.75)) {
        return true;
      }
    }
    if (rightFlankTokens.length >= 2) {
      const rightMids = rightFlankTokens.map((t) => (t.left + t.right) / 2);
      if (hasAlignedCluster(rightMids, 2.5, 0.75)) {
        return true;
      }
    }

    // 4. Type transition: one side >= 75% numeric/currency and the other side predominantly non-numeric text
    if (leftFlankTokens.length >= 2 && rightFlankTokens.length >= 2) {
      let leftNumCount = 0;
      for (let i = 0; i < leftFlankTokens.length; i++) {
        if (isTokenNumericOrCurrency(leftFlankTokens[i].text)) leftNumCount++;
      }
      let rightNumCount = 0;
      for (let i = 0; i < rightFlankTokens.length; i++) {
        if (isTokenNumericOrCurrency(rightFlankTokens[i].text)) rightNumCount++;
      }
      const leftNumRatio = leftNumCount / leftFlankTokens.length;
      const rightNumRatio = rightNumCount / rightFlankTokens.length;

      if (
        (leftNumRatio >= 0.75 && rightNumRatio <= 0.25) ||
        (rightNumRatio >= 0.75 && leftNumRatio <= 0.25)
      ) {
        return true;
      }
    }

    return false;
  };

  // Group covered segments into column clusters using Tier 1 + Tier 2 gutter rules
  const clusters: Array<{ left: number; right: number }> = [];
  for (let i = 0; i < covered.length; i++) {
    const seg = covered[i];
    if (clusters.length === 0) {
      clusters.push({ ...seg });
    } else {
      const prev = clusters[clusters.length - 1];
      const gap = seg.left - prev.right;
      const shouldSplit =
        gap > tier1MinGutterPt ||
        (gap > tier2MinGutterPt && isAlignedTightGutter(prev.right, seg.left));

      if (shouldSplit) {
        clusters.push({ ...seg });
      } else {
        prev.right = Math.max(prev.right, seg.right);
      }
    }
  }

  if (clusters.length < 2) {
    return [normRect];
  }

  const maxW = Math.max(1, pageWidthPt);

  return clusters.map((cluster, idx) => {
    const prevCluster = idx > 0 ? clusters[idx - 1] : null;
    const nextCluster = idx < clusters.length - 1 ? clusters[idx + 1] : null;

    const leftGap = prevCluster ? cluster.left - prevCluster.right : 12;
    const rightGap = nextCluster ? nextCluster.left - cluster.right : 12;
    const padLeft = Math.min(3.5, Math.max(0.5, leftGap * 0.35));
    const padRight = Math.min(3.5, Math.max(0.5, rightGap * 0.35));

    const minAllowedLeft = prevCluster
      ? (prevCluster.right + cluster.left) / 2 + 0.5
      : 0;
    const maxAllowedRight = nextCluster
      ? (cluster.right + nextCluster.left) / 2 - 0.5
      : maxW;

    const left = Math.max(minAllowedLeft, Math.max(0, cluster.left - padLeft));
    const right = Math.min(maxAllowedRight, Math.min(maxW, cluster.right + padRight));

    return {
      left,
      top: normRect.top,
      right: Math.max(left + 4, right),
      bottom: normRect.bottom,
    };
  });
}

const SPACE_SEPARATED_UNIT_RE =
  /^(?:sq\.?\s*ft\.?|sq\.?\s*in\.?|sq\.?\s*yd\.?s?|sq\.?\s*m\.?|cu\.?\s*ft\.?|cu\.?\s*yd\.?s?|cu\.?\s*m\.?|lin\.?\s*ft\.?|\/?(?:ea|each|ft|lf|sf|sy|cy|in|mm|cm|m|km|yd|yds|mi|lb|lbs|oz|kg|g|mg|ton|tons|pc|pcs|pkt|pkg|box|boxes|case|cases|set|sets|pair|pairs|roll|rolls|bag|bags|gal|gals|qt|pt|l|ml|hr|hrs|min|mins|sec|secs|day|days|wk|wks|mo|mos|yr|yrs|psi|cfm|gpm|btu|kw|kwh|hp|amp|amps|v|w)\.?|["'″′°]+(?:[CF])?)$/i;

/**
 * Strips trailing measurement/quantity units attached to numeric values
 * (e.g. "1.6ea" -> "1.6", "500ft" -> "500", "25 lbs" -> "25", "100lf" -> "100",
 * "12\"" -> "12") while leaving alphanumeric codes/words starting with letters
 * (like "A101" or "Model 5B") and multi-word addresses/dimensions untouched.
 */
export function stripTrailingUnitsFromNumber(rawText: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) return '';

  // Never touch strings that start with a letter (e.g. "A101", "Model 5B")
  if (/^[A-Za-z]/.test(trimmed)) {
    return trimmed;
  }

  // Handle accounting parentheses with a trailing unit inside or outside, e.g. "(25 lbs)" or "(1.6ea)"
  const parenMatch = /^\s*([$€£])?\s*\(\s*([$€£])?\s*([^()]+?)\s*\)\s*$/.exec(trimmed);
  if (parenMatch) {
    const innerStripped = stripTrailingUnitsFromNumber(parenMatch[3]);
    if (innerStripped !== parenMatch[3].trim()) {
      const leadCurr = parenMatch[1] || '';
      const innerCurr = parenMatch[2] || '';
      return `${leadCurr}(${innerCurr}${innerStripped})`;
    }
    return trimmed;
  }

  // Match leading optional currency/sign + numeric core + trailing unit suffix (no digits allowed in unit)
  const m =
    /^(\s*[$€£+\-−–]*\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\s*[$€£+\-−–]*\s*\.\d+)(\s*)(.+)$/.exec(
      trimmed
    );
  if (!m) return trimmed;

  const numCore = m[1].trim();
  const sepSpace = m[2];
  const suffix = m[3].trim();
  if (!suffix || /\d/.test(suffix)) {
    // Reject suffixes containing digits (e.g. "12x24", "10/12/2026", "12-3456")
    return trimmed;
  }

  if (sepSpace.length === 0) {
    // Directly attached unit letters or quote/prime/degree symbols (e.g. "1.6ea", "500ft", "100lf", "12\"", "45/ea")
    if (
      /^(?:\/?[A-Za-z]{1,6}\.?|["'″′°]+(?:[CF])?)$/.test(suffix) ||
      SPACE_SEPARATED_UNIT_RE.test(suffix)
    ) {
      return numCore;
    }
    return trimmed;
  }

  // Space-separated unit must match a recognized unit token/symbol (so "100 Main St" is left intact)
  if (SPACE_SEPARATED_UNIT_RE.test(suffix)) {
    return numCore;
  }
  return trimmed;
}

/**
 * Applies the selected Clean checklist rules to a single extracted cell string.
 */
export function cleanCellTextWithRules(
  rawText: string,
  rules: ColumnCleanRules = DEFAULT_COLUMN_CLEAN_RULES
): string {
  const trimmed = rawText.trim();
  if (!trimmed) return '';

  // Step 1: Fix stray spaces around decimal periods between digits (safe for "1. Item")
  let working = rules.fixDecimalSpaces
    ? trimmed.replace(/(\d)\s*\.\s*(?=\d)/g, '$1.')
    : trimmed;

  // Step 2: Strip trailing units from numbers (e.g. "1.6ea" -> "1.6", "25 lbs" -> "25", "12\"" -> "12")
  if (rules.stripTrailingUnits) {
    working = stripTrailingUnitsFromNumber(working);
  }

  // Check whether the remaining cell is a numeric-looking token
  const hasRealDigit = /\d/.test(working);
  const onlyNumericLikeChars = /^[\s$€£()+\-−–.,0-9OolI]+$/.test(working);

  if (!hasRealDigit || !onlyNumericLikeChars) {
    return working;
  }

  let token = working.replace(/[−–]/g, '-');

  // Step 3: Fix OCR digit confusions (O/o -> 0, l/I -> 1 adjacent to digits/decimals/commas)
  if (rules.fixOcrDigits) {
    let prev = '';
    let guard = 0;
    while (token !== prev && guard < 12) {
      prev = token;
      guard++;
      if (rules.fixDecimalSpaces) {
        token = token.replace(/([\dOolI])\s*\.\s*(?=[\dOolI])/g, '$1.');
      }
      token = token.replace(/([0-9.,])[Oo]/g, '$10');
      token = token.replace(/[Oo]([0-9.,])/g, '0$1');
      token = token.replace(/([0-9.,])[lI]/g, '$11');
      token = token.replace(/[lI]([0-9.,])/g, '1$1');
    }
  }

  // Reject if non-digit OCR letters remain after optional fixOcrDigits
  if (/[OolI]/.test(token)) {
    return working;
  }

  let isNegative = false;
  let core = token.trim();
  let hadAccountingParens = false;
  let preservedCurrency = '';

  const acctMatch = /^\s*([$€£])?\s*\(\s*([$€£])?\s*([^()]+?)\s*\)\s*$/.exec(core);
  if (acctMatch) {
    hadAccountingParens = true;
    preservedCurrency = acctMatch[1] || acctMatch[2] || '';
    if (rules.convertAccountingParens) {
      isNegative = true;
      core = acctMatch[3].trim();
    } else {
      core = acctMatch[3].trim();
    }
  }

  // Extract leading signs and currency symbols
  let leadGuard = 0;
  let leadingSign = '';
  while (leadGuard < 6) {
    leadGuard++;
    const before = core;
    const currMatch = /^\s*([$€£]+)\s*/.exec(core);
    if (currMatch) {
      if (!preservedCurrency) preservedCurrency = currMatch[1];
      core = core.slice(currMatch[0].length);
    }
    if (core.startsWith('-')) {
      isNegative = !isNegative;
      leadingSign = isNegative ? '-' : '';
      core = core.slice(1).trim();
    } else if (core.startsWith('+')) {
      core = core.slice(1).trim();
    }
    if (core === before) break;
  }

  const compact = core.replace(/\s+/g, '');
  const noCommas = compact.replace(/,/g, '');

  if (/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(noCommas)) {
    const normalizedDigits = rules.stripCurrencyAndCommas
      ? noCommas.startsWith('.')
        ? `0${noCommas}`
        : noCommas
      : compact.startsWith('.')
      ? `0${compact}`
      : compact;

    const currOut = rules.stripCurrencyAndCommas ? '' : preservedCurrency;
    if (hadAccountingParens && !rules.convertAccountingParens) {
      return `${currOut}(${leadingSign}${normalizedDigits})`;
    }
    return isNegative ? `-${currOut}${normalizedDigits}` : `${currOut}${normalizedDigits}`;
  }

  return working;
}

/**
 * Auto-cleans OCR/PDF numbers for Excel using all default Clean rules.
 */
export function cleanNumericCellText(rawText: string): string {
  return cleanCellTextWithRules(rawText, DEFAULT_COLUMN_CLEAN_RULES);
}

/**
 * Parses a numeric value from a cell's displayed text for live Count & Sum readouts.
 * Strictly requires valid numeric formatting (so uncleaned broken strings like `12 . 50`
 * in Raw mode won't silently parse until cleaned or edited).
 */
export function parseNumericValue(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  let candidate = trimmed.replace(/[−–]/g, '-');
  let isNeg = false;

  const acct = /^\s*([$€£])?\s*\(\s*([$€£])?\s*([^()]+?)\s*\)\s*$/.exec(candidate);
  if (acct) {
    isNeg = true;
    candidate = acct[3].trim();
  }

  candidate = candidate.replace(/^\s*([$€£])\s*/, '');
  if (candidate.startsWith('-')) {
    isNeg = !isNeg;
    candidate = candidate.slice(1).trim();
  } else if (candidate.startsWith('+')) {
    candidate = candidate.slice(1).trim();
  }
  candidate = candidate.replace(/^\s*([$€£])\s*/, '');

  // Must not have internal spaces (e.g. "12 . 50" stays non-numeric in Raw mode)
  if (/\s/.test(candidate)) return null;

  // Validate comma placement or plain digits
  const isPlain = /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(candidate);
  const isCommaGrouped = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(candidate);
  if (!isPlain && !isCommaGrouped) return null;

  const num = Number(candidate.replace(/,/g, ''));
  if (!Number.isFinite(num)) return null;
  return isNeg ? -num : num;
}

export function formatNumericSum(sum: number): string {
  // Trim IEEE-754 floating point artifacts (e.g. 0.1 + 0.2)
  const rounded = Math.round(sum * 1_000_000) / 1_000_000;
  const hasDecimals = Math.abs(rounded - Math.round(rounded)) > 1e-6;
  return rounded.toLocaleString(undefined, {
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: 4,
  });
}

function detectSuspectReason(
  row: ColumnExtractedRow,
  displayText: string,
  isNumericColumn: boolean,
  numericValue: number | null
): string | undefined {
  const trimmed = displayText.trim();
  if (!trimmed) return undefined;

  if (row.source !== 'native' && row.minConfidence < 0.78) {
    return `Low OCR confidence (${Math.round(row.minConfidence * 100)}%)`;
  }

  if (isNumericColumn && numericValue === null) {
    const hasDigit = /\d/.test(trimmed);
    const hasLetter = /[A-Za-z]/.test(trimmed);
    if (hasDigit && hasLetter) {
      return 'Letters mixed into numeric column';
    }
    if (hasDigit) {
      return 'Unusual number formatting in numeric column';
    }
  }

  return undefined;
}

function joinCapturedAtomsText(atoms: ColumnCapturedAtom[], avgHeightPt: number): string {
  if (atoms.length === 0) return '';
  const avgCharWidth = Math.max(2.5, avgHeightPt * 0.44);
  let out = atoms[0].text;
  for (let i = 1; i < atoms.length; i++) {
    const prev = atoms[i - 1];
    const cur = atoms[i];
    const gap = cur.left - prev.right;
    const needsSpace = cur.precededBySpace || gap > Math.max(0.85, avgCharWidth * 0.22);
    out += needsSpace ? ` ${cur.text}` : cur.text;
  }
  return out.trim();
}

/**
 * Aligns one or more ColumnSelectionBoxes into a Y-band grid with optional synthetic
 * blank-row insertion (`gap >= 1.8 * medianPitchPt`), granular Clean checklist rules
 * (including geometric spillover dropping and trailing unit stripping), user-locked
 * manual edits, suspect detection, live Count & Sum aggregation, and surviving
 * clipped highlight rectangles for live visual feedback.
 */
export function buildAlignedColumnGrid(
  selection: Pick<
    ColumnSelectionState,
    'columns' | 'cleanNumbers' | 'keepBlankRows' | 'manualEdits' | 'dismissedBlankKeys'
  > & { mode?: 'single' | 'multi' },
  options?: Partial<ColumnCopyOptions> & { previewLeftByColId?: Record<string, number> }
): AlignedColumnGrid {
  const persisted = getColumnCopyOptions();
  const isSingleArea =
    selection.columns.length === 1 && selection.mode !== 'multi';
  const cleanEnabled =
    typeof options?.cleanEnabled === 'boolean'
      ? options.cleanEnabled
      : selection.cleanNumbers;
  const cleanRules: ColumnCleanRules = options?.cleanRules
    ? { ...DEFAULT_COLUMN_CLEAN_RULES, ...options.cleanRules }
    : persisted.cleanRules;
  const lineHandling: AreaSelectLineHandling = isSingleArea
    ? options?.lineHandling ??
      (selection.keepBlankRows ? 'blanks' : persisted.lineHandling === 'wrap' ? 'wrap' : 'no-blanks')
    : selection.keepBlankRows
    ? 'blanks'
    : 'no-blanks';
  const effectiveKeepBlankRows = isSingleArea
    ? lineHandling === 'blanks'
    : selection.keepBlankRows;
  const columnOrderMode: ColumnOrderMode =
    options?.columnOrderMode ?? persisted.columnOrderMode;

  const { columns: unsortedColumns, manualEdits, dismissedBlankKeys } = selection;
  const rawColumns = orderColumnsForCopy(
    unsortedColumns,
    columnOrderMode,
    options?.previewLeftByColId
  );

  // 0. Apply Border-Gated row-level spillover filtering per column when Clean + dropSpillover are ON,
  // ONLY if the column has at least one clean non-spillover row starting inside the box
  // (so intentionally selecting the middle of a single prose paragraph is never wiped out).
  const shouldDropSpillover = cleanEnabled && cleanRules.dropSpillover;
  const columns: ColumnSelectionBox[] = rawColumns.map((col) => {
    if (!shouldDropSpillover || col.rows.length === 0) return col;

    const hasRowLevelVerdicts = col.rows.some(
      (r) => typeof (r as ColumnExtractedRowWithAtoms).isSpilloverRow === 'boolean'
    );

    if (hasRowLevelVerdicts) {
      let cleanRowCount = 0;
      let hasAnySpilloverRow = false;
      for (let r = 0; r < col.rows.length; r++) {
        const row = col.rows[r] as ColumnExtractedRowWithAtoms;
        if (row.isSpilloverRow) hasAnySpilloverRow = true;
        else cleanRowCount++;
      }
      if (!hasAnySpilloverRow || cleanRowCount === 0) {
        return col;
      }

      const filteredRows: ColumnExtractedRowWithAtoms[] = [];
      for (let r = 0; r < col.rows.length; r++) {
        const row = col.rows[r] as ColumnExtractedRowWithAtoms;
        const isUserLocked = Object.prototype.hasOwnProperty.call(manualEdits, row.id);
        if (row.isSpilloverRow && !isUserLocked) {
          continue;
        }
        filteredRows.push(row);
      }

      return {
        ...col,
        rows: filteredRows,
      };
    }

    // Legacy fallback for rows without explicit row-level spillover verdicts
    let nonSpilloverRowCount = 0;
    let hasAnySpillover = false;
    for (let r = 0; r < col.rows.length; r++) {
      const row = col.rows[r] as ColumnExtractedRowWithAtoms;
      const atoms = row.capturedAtoms;
      if (!atoms || atoms.length === 0) {
        nonSpilloverRowCount++;
        continue;
      }
      let rowHasNormal = false;
      for (let a = 0; a < atoms.length; a++) {
        if (atoms[a].isSpillover) hasAnySpillover = true;
        else rowHasNormal = true;
      }
      if (rowHasNormal) nonSpilloverRowCount++;
    }

    if (!hasAnySpillover || nonSpilloverRowCount === 0) {
      return col;
    }

    const filteredRows: ColumnExtractedRowWithAtoms[] = [];
    for (let r = 0; r < col.rows.length; r++) {
      const row = col.rows[r] as ColumnExtractedRowWithAtoms;
      const isUserLocked = Object.prototype.hasOwnProperty.call(manualEdits, row.id);
      const atoms = row.capturedAtoms;
      if (!atoms || atoms.length === 0 || isUserLocked) {
        filteredRows.push(row);
        continue;
      }
      const surviving = atoms.filter((a) => !a.isSpillover);
      if (surviving.length === 0) {
        continue;
      }
      if (surviving.length === atoms.length) {
        filteredRows.push(row);
      } else {
        let minL = Infinity;
        let maxR = -Infinity;
        for (let k = 0; k < surviving.length; k++) {
          if (surviving[k].left < minL) minL = surviving[k].left;
          if (surviving[k].right > maxR) maxR = surviving[k].right;
        }
        filteredRows.push({
          ...row,
          rawText: joinCapturedAtomsText(surviving, row.heightPt),
          capturedAtoms: surviving,
          ...(Number.isFinite(minL) ? { leftPt: minL } : {}),
          ...(Number.isFinite(maxR) ? { rightPt: maxR } : {}),
        });
      }
    }

    return {
      ...col,
      rows: filteredRows,
    };
  });

  // 1. Compute median vertical row pitch across all active columns
  const pitches: number[] = [];
  const heights: number[] = [];
  for (let c = 0; c < columns.length; c++) {
    const rows = columns[c].rows;
    for (let r = 0; r < rows.length; r++) {
      heights.push(rows[r].heightPt);
      if (r > 0) {
        const dy = rows[r].yPt - rows[r - 1].yPt;
        if (dy > 1.5) pitches.push(dy);
      }
    }
  }
  const medianRowHeight = Math.max(6, computeMedian(heights, 10));
  const medianPitchPt = Math.max(
    medianRowHeight * 0.9,
    computeMedian(pitches, medianRowHeight * 1.35)
  );

  // 2. Determine which columns are predominantly numeric
  const isNumericColumnById: Record<string, boolean> = {};
  for (let c = 0; c < columns.length; c++) {
    const col = columns[c];
    let nonEmpty = 0;
    let numericHits = 0;
    for (let r = 0; r < col.rows.length; r++) {
      const row = col.rows[r];
      const hasManual = Object.prototype.hasOwnProperty.call(manualEdits, row.id);
      const txt = hasManual
        ? manualEdits[row.id]
        : cleanEnabled
        ? cleanCellTextWithRules(row.rawText, cleanRules)
        : row.rawText;
      if (txt.trim().length > 0) {
        nonEmpty++;
        if (parseNumericValue(txt) !== null) {
          numericHits++;
        }
      }
    }
    isNumericColumnById[col.id] =
      numericHits >= 2 && nonEmpty > 0 && numericHits / nonEmpty >= 0.5;
  }

  // 3. Align rows across all columns into shared Y-bands
  interface RawBand {
    key: string;
    sumY: number;
    count: number;
    maxH: number;
    entries: Map<string, ColumnExtractedRowWithAtoms>;
  }

  const allEntries: Array<{ colId: string; row: ColumnExtractedRowWithAtoms }> = [];
  for (let c = 0; c < columns.length; c++) {
    const col = columns[c];
    for (let r = 0; r < col.rows.length; r++) {
      allEntries.push({ colId: col.id, row: col.rows[r] as ColumnExtractedRowWithAtoms });
    }
  }
  allEntries.sort((a, b) => a.row.yPt - b.row.yPt);

  const rawBands: RawBand[] = [];
  const bandTolerancePt = Math.max(
    4,
    Math.min(medianRowHeight * 0.72, medianPitchPt * 0.45)
  );

  for (let i = 0; i < allEntries.length; i++) {
    const { colId, row } = allEntries[i];
    let targetBand: RawBand | null = null;
    let bestDist = Infinity;

    for (let b = rawBands.length - 1; b >= 0; b--) {
      const band = rawBands[b];
      const bandY = band.sumY / band.count;
      const dist = Math.abs(row.yPt - bandY);
      if (row.yPt - bandY > bandTolerancePt * 2.5) break;
      if (!band.entries.has(colId) && dist <= bandTolerancePt && dist < bestDist) {
        bestDist = dist;
        targetBand = band;
      }
    }

    if (targetBand) {
      targetBand.entries.set(colId, row);
      targetBand.sumY += row.yPt;
      targetBand.count += 1;
      targetBand.maxH = Math.max(targetBand.maxH, row.heightPt);
    } else {
      const entries = new Map<string, ColumnExtractedRowWithAtoms>();
      entries.set(colId, row);
      rawBands.push({
        key: row.id,
        sumY: row.yPt,
        count: 1,
        maxH: row.heightPt,
        entries,
      });
    }
  }

  rawBands.sort((a, b) => a.sumY / a.count - b.sumY / b.count);

  const capturedHighlightRects: ColumnSelectRectPt[] = [];

  // Assign deterministic keys to real bands so blank gap keys remain stable across toggles
  const realBands: AlignedColumnRowBand[] = rawBands.map((rb) => {
    const yPt = rb.sumY / rb.count;
    const heightPt = rb.maxH;
    const memberKey = columns
      .map((col) => rb.entries.get(col.id)?.id || '_')
      .join('|');
    const cellsByColId: Record<string, AlignedColumnCell> = {};

    for (let c = 0; c < columns.length; c++) {
      const col = columns[c];
      const row = rb.entries.get(col.id);
      if (row) {
        const isUserLocked = Object.prototype.hasOwnProperty.call(manualEdits, row.id);
        const displayText = isUserLocked
          ? manualEdits[row.id]
          : cleanEnabled
          ? cleanCellTextWithRules(row.rawText, cleanRules)
          : row.rawText;
        const numericValue = parseNumericValue(displayText);
        const suspectReason = isUserLocked
          ? undefined
          : detectSuspectReason(
              row,
              displayText,
              Boolean(isNumericColumnById[col.id]),
              numericValue
            );

        let cellRects: ColumnSelectRectPt[] | undefined;
        if (displayText.trim().length > 0) {
          if (row.capturedAtoms && row.capturedAtoms.length > 0) {
            cellRects = row.capturedAtoms.map((ca) => ({
              left: ca.left,
              top: ca.top,
              right: ca.right,
              bottom: ca.bottom,
            }));
          } else {
            cellRects = [
              {
                left: row.leftPt ?? col.rectPt.left,
                top: row.topPt,
                right: row.rightPt ?? col.rectPt.right,
                bottom: row.bottomPt,
              },
            ];
          }
          for (let h = 0; h < cellRects.length; h++) {
            capturedHighlightRects.push(cellRects[h]);
          }
        }

        cellsByColId[col.id] = {
          colId: col.id,
          rowId: row.id,
          rawText: row.rawText,
          displayText,
          yPt: row.yPt,
          heightPt: row.heightPt,
          ...(row.leftPt !== undefined ? { leftPt: row.leftPt } : {}),
          ...(row.rightPt !== undefined ? { rightPt: row.rightPt } : {}),
          source: row.source,
          minConfidence: row.minConfidence,
          isUserLocked,
          isSuspect: Boolean(suspectReason),
          suspectReason,
          numericValue,
          isMissingSlot: false,
          ...(cellRects ? { capturedRects: cellRects } : {}),
          ...(row.fontFamily ? { fontFamily: row.fontFamily } : {}),
          ...(row.fontSizePt !== undefined ? { fontSizePt: row.fontSizePt } : {}),
          ...(row.isBold ? { isBold: true } : {}),
          ...(row.isItalic ? { isItalic: true } : {}),
          ...(row.color ? { color: row.color } : {}),
        };
      } else {
        const missingKey = `missing:${col.id}:${memberKey}`;
        const isUserLocked = Object.prototype.hasOwnProperty.call(
          manualEdits,
          missingKey
        );
        const displayText = isUserLocked ? manualEdits[missingKey] : '';
        const numericValue = displayText ? parseNumericValue(displayText) : null;
        cellsByColId[col.id] = {
          colId: col.id,
          rowId: missingKey,
          rawText: '',
          displayText,
          yPt,
          heightPt,
          source: 'blank',
          minConfidence: 1,
          isUserLocked,
          isSuspect: false,
          numericValue,
          isMissingSlot: !isUserLocked,
        };
      }
    }

    return {
      key: memberKey,
      yPt,
      heightPt,
      isSyntheticBlank: false,
      cellsByColId,
    };
  });

  // 4. Insert synthetic blank rows where vertical gap >= 1.8 * medianPitchPt when Blanks mode is ON
  const finalBands: AlignedColumnRowBand[] = [];
  const blankThresholdPt = 1.8 * medianPitchPt;

  for (let i = 0; i < realBands.length; i++) {
    const cur = realBands[i];
    if (i > 0 && effectiveKeepBlankRows) {
      const prev = realBands[i - 1];
      const gap = cur.yPt - prev.yPt;
      if (gap >= blankThresholdPt) {
        const blankCount = Math.min(
          20,
          Math.max(1, Math.round(gap / medianPitchPt) - 1)
        );
        for (let k = 1; k <= blankCount; k++) {
          const blankKey = `blank:${prev.key}=>${cur.key}:${k}`;
          if (dismissedBlankKeys[blankKey]) continue;
          const interpY = prev.yPt + (gap * k) / (blankCount + 1);
          const cellsByColId: Record<string, AlignedColumnCell> = {};
          for (let c = 0; c < columns.length; c++) {
            const col = columns[c];
            cellsByColId[col.id] = {
              colId: col.id,
              rowId: null,
              rawText: '',
              displayText: '',
              yPt: interpY,
              heightPt: medianRowHeight,
              source: 'blank',
              minConfidence: 1,
              isUserLocked: false,
              isSuspect: false,
              numericValue: null,
              isMissingSlot: true,
            };
          }
          finalBands.push({
            key: blankKey,
            yPt: interpY,
            heightPt: medianRowHeight,
            isSyntheticBlank: true,
            cellsByColId,
          });
        }
      }
    }
    finalBands.push(cur);
  }

  // 5. Compute live numeric Count & Sum overall and per-column
  let numericCount = 0;
  let sum = 0;
  const columnStatsById: Record<string, ColumnStats> = {};
  for (let c = 0; c < columns.length; c++) {
    columnStatsById[columns[c].id] = {
      rowCount: 0,
      numericCount: 0,
      sum: 0,
      formattedSum: '0',
    };
  }

  for (let b = 0; b < finalBands.length; b++) {
    const band = finalBands[b];
    for (let c = 0; c < columns.length; c++) {
      const colId = columns[c].id;
      const cell = band.cellsByColId[colId];
      if (!cell) continue;
      const colStat = columnStatsById[colId];
      if (!band.isSyntheticBlank && (!cell.isMissingSlot || cell.displayText.trim().length > 0)) {
        colStat.rowCount++;
      }
      if (cell.numericValue !== null) {
        numericCount++;
        sum += cell.numericValue;
        colStat.numericCount++;
        colStat.sum += cell.numericValue;
      }
    }
  }

  for (let c = 0; c < columns.length; c++) {
    const colStat = columnStatsById[columns[c].id];
    colStat.formattedSum = formatNumericSum(colStat.sum);
  }

  return {
    columns,
    bands: finalBands,
    medianPitchPt,
    rowCount: finalBands.length,
    numericCount,
    sum,
    formattedSum: formatNumericSum(sum),
    isNumericColumnById,
    columnStatsById,
    capturedHighlightRects,
    lineHandling,
    cleanEnabled,
    cleanRules,
  };
}

function sanitizeTsvCell(value: string): string {
  return value.replace(/[\t\r\n]+/g, ' ').trim();
}

function buildSingleColumnLineInputs(
  grid: AlignedColumnGrid,
  colId: string
): Array<{ input: NormalizedLineJoinInput; cell: AlignedColumnCell }> {
  const out: Array<{ input: NormalizedLineJoinInput; cell: AlignedColumnCell }> = [];
  for (let i = 0; i < grid.bands.length; i++) {
    const band = grid.bands[i];
    if (band.isSyntheticBlank) continue;
    const cell = band.cellsByColId[colId];
    const txt = sanitizeTsvCell(cell?.displayText || '');
    if (!txt || !cell) continue;
    out.push({
      cell,
      input: {
        text: txt,
        pageNumber: 1,
        avgY: cell.yPt,
        avgH: cell.heightPt,
        leftX: cell.leftPt,
        endX: cell.rightPt,
      },
    });
  }
  return out;
}

export function buildPlainExcelTsv(grid: AlignedColumnGrid): string {
  const { columns, bands } = grid;
  if (columns.length === 0 || bands.length === 0) return '';

  if (columns.length === 1) {
    const colId = columns[0].id;
    if (grid.lineHandling === 'wrap') {
      const entries = buildSingleColumnLineInputs(grid, colId);
      if (entries.length === 0) return '';
      return joinNormalizedOcrLines(entries.map((e) => e.input));
    }
    if (grid.lineHandling === 'no-blanks') {
      return bands
        .filter((band) => !band.isSyntheticBlank)
        .map((band) => sanitizeTsvCell(band.cellsByColId[colId]?.displayText || ''))
        .filter((line) => line.length > 0)
        .join('\r\n');
    }
    return bands
      .map((band) => sanitizeTsvCell(band.cellsByColId[colId]?.displayText || ''))
      .join('\r\n');
  }

  return bands
    .map((band) =>
      columns
        .map((col) => sanitizeTsvCell(band.cellsByColId[col.id]?.displayText || ''))
        .join('\t')
    )
    .join('\r\n');
}

export function buildSingleColumnPlainText(
  grid: AlignedColumnGrid,
  colId: string
): string {
  const { bands } = grid;
  if (bands.length === 0) return '';
  if (grid.columns.length === 1 && grid.lineHandling === 'wrap') {
    const entries = buildSingleColumnLineInputs(grid, colId);
    if (entries.length === 0) return '';
    return joinNormalizedOcrLines(entries.map((e) => e.input));
  }
  if (grid.columns.length === 1 && grid.lineHandling === 'no-blanks') {
    return bands
      .filter((band) => !band.isSyntheticBlank)
      .map((band) => sanitizeTsvCell(band.cellsByColId[colId]?.displayText || ''))
      .filter((line) => line.length > 0)
      .join('\r\n');
  }
  return bands
    .map((band) => sanitizeTsvCell(band.cellsByColId[colId]?.displayText || ''))
    .join('\r\n');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sanitizeCssFontFamily(raw: string): string {
  // Strip any characters that could break an inline CSS style attribute
  return raw.replace(/[;"<>\\]/g, '').trim();
}

function renderStyledInlineSpan(text: string, cell: AlignedColumnCell): string {
  const styles: string[] = [];
  if (cell.fontFamily) {
    const safeFam = sanitizeCssFontFamily(cell.fontFamily);
    if (safeFam) styles.push(`font-family:${safeFam}`);
  }
  if (
    typeof cell.fontSizePt === 'number' &&
    Number.isFinite(cell.fontSizePt) &&
    cell.fontSizePt > 0
  ) {
    const clampedPt = Math.max(6, Math.min(48, Math.round(cell.fontSizePt * 10) / 10));
    styles.push(`font-size:${clampedPt}pt`);
  }
  if (cell.isBold) styles.push('font-weight:700');
  if (cell.isItalic) styles.push('font-style:italic');
  if (cell.color && /^#[0-9a-f]{6}$/i.test(cell.color)) {
    styles.push(`color:${cell.color}`);
  }
  let inner = escapeHtml(text);
  if (inner) {
    if (cell.isItalic) inner = `<i>${inner}</i>`;
    if (cell.isBold) inner = `<b>${inner}</b>`;
  }
  return styles.length > 0 ? `<span style="${styles.join(';')};">${inner}</span>` : inner;
}

export function buildRichHtmlTable(grid: AlignedColumnGrid): string {
  const { columns, bands } = grid;
  if (columns.length === 0 || bands.length === 0) return '';

  // Single-column Wrap mode: emit clean unwrapped rich paragraphs using the same line-boundary rules
  if (columns.length === 1 && grid.lineHandling === 'wrap') {
    const colId = columns[0].id;
    const entries = buildSingleColumnLineInputs(grid, colId);
    if (entries.length === 0) return '';

    // Compute median line step and local margins so evaluateLineBoundary matches joinNormalizedOcrLines
    const stepSamples: number[] = [];
    const lefts: number[] = [];
    const rights: number[] = [];
    for (let i = 0; i < entries.length; i++) {
      const cur = entries[i].input;
      if (typeof cur.leftX === 'number') lefts.push(cur.leftX);
      if (typeof cur.endX === 'number') rights.push(cur.endX);
      if (i + 1 < entries.length) {
        const next = entries[i + 1].input;
        const step = (next.avgY ?? 0) - (cur.avgY ?? 0);
        const refH = Math.max(cur.avgH ?? 10, next.avgH ?? 10, 1);
        if (step >= refH * 0.5 && step <= refH * 2.35) {
          stepSamples.push(step);
        }
      }
    }
    stepSamples.sort((a, b) => a - b);
    lefts.sort((a, b) => a - b);
    rights.sort((a, b) => a - b);
    const medianStep =
      stepSamples.length > 0 ? stepSamples[Math.floor(stepSamples.length * 0.4)] : undefined;
    const colLeftX = lefts.length > 0 ? lefts[Math.floor(lefts.length * 0.2)] : undefined;
    const colRightX =
      rights.length > 0
        ? rights[Math.min(rights.length - 1, Math.floor(rights.length * 0.85))]
        : undefined;

    const paragraphs: string[] = [];
    let currentHtml = '';
    for (let i = 0; i < entries.length; i++) {
      const cur = entries[i];
      let curText = cur.input.text;
      let nextJoinMode: ReturnType<typeof evaluateLineBoundary>['mode'] | null = null;
      if (i + 1 < entries.length) {
        const next = entries[i + 1];
        nextJoinMode = evaluateLineBoundary(
          { ...cur.input, medianStep, colLeftX, colRightX },
          next.input
        ).mode;
        if (nextJoinMode === 'soft-hyphen-strip') {
          curText = curText.replace(/[-\u2010]$/, '');
        }
      }

      currentHtml += renderStyledInlineSpan(curText, cur.cell);

      if (nextJoinMode === 'newline') {
        paragraphs.push(currentHtml);
        currentHtml = '';
      } else if (nextJoinMode === 'space') {
        currentHtml += ' ';
      }
    }
    if (currentHtml) paragraphs.push(currentHtml);

    return `<!DOCTYPE html><html><body><!--StartFragment--><div>${paragraphs.join('<br>')}</div><!--EndFragment--></body></html>`;
  }

  const effectiveBands =
    columns.length === 1 && grid.lineHandling === 'no-blanks'
      ? bands.filter(
          (band) =>
            !band.isSyntheticBlank &&
            sanitizeTsvCell(band.cellsByColId[columns[0].id]?.displayText || '').length > 0
        )
      : bands;

  if (effectiveBands.length === 0) return '';

  const rowsHtml = effectiveBands
    .map((band) => {
      const tds = columns
        .map((col) => {
          const cell = band.cellsByColId[col.id];
          const text = sanitizeTsvCell(cell?.displayText || '');
          const isNum = cell?.numericValue !== null && cell?.numericValue !== undefined;
          const align = isNum ? 'right' : 'left';
          const styles: string[] = [
            'border:1px solid #cbd5e1',
            'padding:3px 8px',
            `text-align:${align}`,
            'white-space:nowrap',
          ];
          if (cell?.fontFamily) {
            const safeFam = sanitizeCssFontFamily(cell.fontFamily);
            if (safeFam) styles.push(`font-family:${safeFam}`);
          }
          if (
            typeof cell?.fontSizePt === 'number' &&
            Number.isFinite(cell.fontSizePt) &&
            cell.fontSizePt > 0
          ) {
            const clampedPt = Math.max(6, Math.min(48, Math.round(cell.fontSizePt * 10) / 10));
            styles.push(`font-size:${clampedPt}pt`);
          }
          if (cell?.isBold) {
            styles.push('font-weight:700');
          }
          if (cell?.isItalic) {
            styles.push('font-style:italic');
          }
          if (cell?.color && /^#[0-9a-f]{6}$/i.test(cell.color)) {
            styles.push(`color:${cell.color}`);
          }
          let innerHtml = escapeHtml(text);
          if (innerHtml) {
            if (cell?.isItalic) innerHtml = `<i>${innerHtml}</i>`;
            if (cell?.isBold) innerHtml = `<b>${innerHtml}</b>`;
          }
          return `<td style="${styles.join(';')};">${innerHtml}</td>`;
        })
        .join('');
      return `<tr>${tds}</tr>`;
    })
    .join('');

  return `<table style="border-collapse:collapse;font-family:Calibri,Arial,sans-serif;font-size:11pt;color:#0f172a;"><tbody>${rowsHtml}</tbody></table>`;
}

function getSelectedRangeSpanText(range: Range, span: HTMLElement): string | null {
  const childLen = span.childNodes.length;
  if (childLen === 0) return null;
  try {
    if (range.comparePoint(span, 0) > 0) return null;
    if (range.comparePoint(span, childLen) < 0) return null;

    const subRange = document.createRange();
    subRange.selectNodeContents(span);
    if (range.comparePoint(span, 0) < 0) {
      subRange.setStart(range.startContainer, range.startOffset);
    }
    if (range.comparePoint(span, childLen) > 0) {
      subRange.setEnd(range.endContainer, range.endOffset);
    }
    const txt = subRange.toString();
    return txt.length > 0 ? txt : null;
  } catch {
    return null;
  }
}

/**
 * Builds rich styled HTML (`<b>`, `<i>`, `font-family`, `font-size`, `color`) from
 * a standard `.pdf-text-layer` DOM Selection matched against `pageDataHub` UniversalTextItems.
 */
export function buildStyledSelectionHtml(
  selection: Selection | null,
  getPageItems: (pageNumber: number) => UniversalTextItem[] | undefined
): string | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;

  interface StyledRun {
    text: string;
    fontFamily?: string;
    fontSizePt?: number;
    isBold?: boolean;
    isItalic?: boolean;
    color?: string;
  }

  const lines: Array<{ key: string; runs: StyledRun[]; sawSpaceSep: boolean }> = [];
  let activeLine: { key: string; runs: StyledRun[]; sawSpaceSep: boolean } | null = null;
  let touched = false;

  for (let rIdx = 0; rIdx < selection.rangeCount; rIdx++) {
    const range = selection.getRangeAt(rIdx);
    const root = range.commonAncestorContainer;
    const rootEl = root.nodeType === Node.ELEMENT_NODE ? (root as Element) : root.parentElement;
    if (!rootEl) continue;

    const closestLayer = rootEl.closest('.pdf-text-layer');
    const layers = closestLayer
      ? [closestLayer]
      : Array.from(rootEl.querySelectorAll('.pdf-text-layer'));
    if (layers.length === 0) continue;

    for (const layer of layers) {
      const spans = layer.querySelectorAll('span');
      for (let i = 0; i < spans.length; i++) {
        const span = spans[i] as HTMLElement;
        const isSpaceSep =
          span.getAttribute('data-ocr-separator') === 'space' ||
          span.getAttribute('data-text-separator') === 'space';
        const isAnySep =
          isSpaceSep ||
          span.hasAttribute('data-ocr-separator') ||
          span.hasAttribute('data-text-separator');

        if (isAnySep) {
          if (isSpaceSep && activeLine && activeLine.runs.length > 0) {
            try {
              if (range.intersectsNode(span)) {
                activeLine.sawSpaceSep = true;
              }
            } catch {
              // ignore range intersection edge error
            }
          }
          continue;
        }

        if (!span.hasAttribute('data-text-span')) continue;
        const piece = getSelectedRangeSpanText(range, span);
        if (!piece) continue;

        touched = true;
        const pageAttr =
          span.getAttribute('data-page-number') ||
          layer.closest('[data-page-number]')?.getAttribute('data-page-number') ||
          '1';
        const pageNumber = Number.parseInt(pageAttr, 10) || 1;
        const lineIdxAttr = span.getAttribute('data-line-idx');
        const spanKind = span.getAttribute('data-text-span') || 't';
        const lineKey =
          lineIdxAttr !== null && lineIdxAttr !== ''
            ? `${pageNumber}:idx:${lineIdxAttr}:${spanKind}`
            : `${pageNumber}:span:${i}`;

        if (!activeLine || activeLine.key !== lineKey) {
          activeLine = { key: lineKey, runs: [], sawSpaceSep: false };
          lines.push(activeLine);
        }

        const itemIdxAttr = span.getAttribute('data-item-idx');
        const itemIdx = itemIdxAttr !== null ? Number.parseInt(itemIdxAttr, 10) : NaN;
        const pageItems = getPageItems(pageNumber);
        const hubItem =
          Number.isFinite(itemIdx) && pageItems && itemIdx >= 0 && itemIdx < pageItems.length
            ? pageItems[itemIdx]
            : undefined;

        const styleMeta: Omit<StyledRun, 'text'> = hubItem
          ? {
              fontFamily: hubItem.fontFamily,
              fontSizePt:
                Number.isFinite(hubItem.fontSizePt) && hubItem.fontSizePt > 0
                  ? Math.round(hubItem.fontSizePt * 10) / 10
                  : undefined,
              isBold: Boolean(hubItem.isBold),
              isItalic: Boolean(hubItem.isItalic),
              color: hubItem.color,
            }
          : {};

        let textToAppend = piece;
        if (activeLine.runs.length > 0 && activeLine.sawSpaceSep) {
          const prevText = activeLine.runs[activeLine.runs.length - 1].text;
          const needsSpace =
            !/\s$/.test(prevText) &&
            !/^\s/.test(piece) &&
            !/\S[-\u2010]$/.test(prevText) &&
            !/^[,.;:!?%)\]}’”]/.test(piece);
          if (needsSpace) {
            textToAppend = ` ${piece}`;
          }
        }
        activeLine.sawSpaceSep = false;

        const prevRun = activeLine.runs[activeLine.runs.length - 1];
        if (
          prevRun &&
          prevRun.fontFamily === styleMeta.fontFamily &&
          prevRun.fontSizePt === styleMeta.fontSizePt &&
          Boolean(prevRun.isBold) === Boolean(styleMeta.isBold) &&
          Boolean(prevRun.isItalic) === Boolean(styleMeta.isItalic) &&
          prevRun.color === styleMeta.color
        ) {
          prevRun.text += textToAppend;
        } else {
          activeLine.runs.push({ text: textToAppend, ...styleMeta });
        }
      }
    }
  }

  if (!touched || lines.length === 0) return null;

  const renderedLines = lines
    .filter((ln) => ln.runs.some((r) => r.text.trim().length > 0))
    .map((ln) =>
      ln.runs
        .map((run) => {
          const styles: string[] = [];
          if (run.fontFamily) {
            const safeFam = sanitizeCssFontFamily(run.fontFamily);
            if (safeFam) styles.push(`font-family:${safeFam}`);
          }
          if (typeof run.fontSizePt === 'number' && Number.isFinite(run.fontSizePt)) {
            const clampedPt = Math.max(6, Math.min(48, run.fontSizePt));
            styles.push(`font-size:${clampedPt}pt`);
          }
          if (run.isBold) styles.push('font-weight:700');
          if (run.isItalic) styles.push('font-style:italic');
          if (run.color && /^#[0-9a-f]{6}$/i.test(run.color)) {
            styles.push(`color:${run.color}`);
          }

          let inner = escapeHtml(run.text);
          if (run.isItalic) inner = `<i>${inner}</i>`;
          if (run.isBold) inner = `<b>${inner}</b>`;
          return styles.length > 0
            ? `<span style="${styles.join(';')};">${inner}</span>`
            : inner;
        })
        .join('')
    );

  if (renderedLines.length === 0) return null;
  return `<!DOCTYPE html><html><body><!--StartFragment--><div>${renderedLines.join('<br>')}</div><!--EndFragment--></body></html>`;
}

export async function copyColumnSelectionToClipboard(
  grid: AlignedColumnGrid,
  format: 'plain' | 'rich',
  singleColId?: string
): Promise<{ ok: boolean; rowCount: number; colCount: number }> {
  const plainText = singleColId
    ? buildSingleColumnPlainText(grid, singleColId)
    : buildPlainExcelTsv(grid);

  const rowCount = grid.bands.length;
  const colCount = singleColId ? 1 : grid.columns.length;

  try {
    if (
      format === 'rich' &&
      !singleColId &&
      typeof ClipboardItem !== 'undefined' &&
      navigator.clipboard?.write
    ) {
      const html = buildRichHtmlTable(grid);
      const item = new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([plainText], { type: 'text/plain' }),
      });
      await navigator.clipboard.write([item]);
      return { ok: true, rowCount, colCount };
    }

    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(plainText);
      return { ok: true, rowCount, colCount };
    }
  } catch {
    // Fall through to execCommand fallback
  }

  // Fallback for restricted clipboard contexts (preserving focus/caret if user is typing in a sidecar input)
  try {
    const prevActive = document.activeElement as HTMLElement | null;
    const prevSelStart =
      prevActive instanceof HTMLInputElement ? prevActive.selectionStart : null;
    const prevSelEnd =
      prevActive instanceof HTMLInputElement ? prevActive.selectionEnd : null;

    const ta = document.createElement('textarea');
    ta.value = plainText;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);

    if (prevActive && typeof prevActive.focus === 'function') {
      prevActive.focus();
      if (
        prevActive instanceof HTMLInputElement &&
        prevSelStart !== null &&
        prevSelEnd !== null
      ) {
        try {
          prevActive.setSelectionRange(prevSelStart, prevSelEnd);
        } catch {
          // ignore
        }
      }
    }
    return { ok, rowCount, colCount };
  } catch {
    return { ok: false, rowCount, colCount };
  }
}
