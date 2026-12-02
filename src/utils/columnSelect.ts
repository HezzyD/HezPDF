import type {
  ColumnExtractedRow,
  ColumnSelectionBox,
  ColumnSelectionState,
  ColumnSelectRectPt,
  OcrResultBlock,
  PdfAnnotation,
} from '../types/pdf';
import type { UniversalTextItem } from './pageDataHub';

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
  /** True when this atom was split after explicit whitespace in a wider native span */
  precededBySpace?: boolean;
}

export interface AlignedColumnCell extends ColumnTextStyleMeta {
  colId: string;
  rowId: string | null;
  rawText: string;
  displayText: string;
  yPt: number;
  heightPt: number;
  source: 'native' | 'ocr' | 'mixed' | 'blank';
  minConfidence: number;
  isUserLocked: boolean;
  isSuspect: boolean;
  suspectReason?: string;
  numericValue: number | null;
  isMissingSlot: boolean;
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
 * Trims leading/trailing whitespace from a text span (proportionally shrinking xMin/xMax)
 * and splits any internal runs of 2+ consecutive spaces (`/\s{2,}/`) into sub-tokens
 * with character-index proportional horizontal bounds.
 */
function subTokenizeTextSpan(
  rawStr: string,
  rawLeft: number,
  totalWidth: number,
  top: number,
  bottom: number,
  source: 'native' | 'ocr',
  confidence: number,
  style?: ColumnTextStyleMeta
): ColumnTextAtom[] {
  const len = rawStr.length;
  if (len === 0) return [];

  // Trim leading & trailing whitespace and proportionally shrink horizontal bounds
  const leadMatch = /^\s*/.exec(rawStr);
  const trailMatch = /\s*$/.exec(rawStr);
  const trimStart = leadMatch ? leadMatch[0].length : 0;
  const trimEnd = len - (trailMatch ? trailMatch[0].length : 0);
  if (trimEnd <= trimStart) return [];

  const safeTotalW = Math.max(0.5, totalWidth);
  const trimmedStr = rawStr.slice(trimStart, trimEnd);
  const height = Math.max(1, bottom - top);
  const midY = (top + bottom) / 2;

  // Split internal runs of 2+ consecutive whitespace characters into separate sub-tokens
  const splitRegex = /\s{2,}/g;
  const subParts: Array<{ text: string; startInRaw: number; endInRaw: number }> = [];
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = splitRegex.exec(trimmedStr)) !== null) {
    const partText = trimmedStr.slice(cursor, match.index);
    if (partText.length > 0) {
      subParts.push({
        text: partText,
        startInRaw: trimStart + cursor,
        endInRaw: trimStart + match.index,
      });
    }
    cursor = match.index + match[0].length;
  }

  if (cursor < trimmedStr.length) {
    const tailText = trimmedStr.slice(cursor);
    if (tailText.length > 0) {
      subParts.push({
        text: tailText,
        startInRaw: trimStart + cursor,
        endInRaw: trimEnd,
      });
    }
  }

  const out: ColumnTextAtom[] = [];
  for (let i = 0; i < subParts.length; i++) {
    const part = subParts[i];
    const tLeft = rawLeft + (part.startInRaw / len) * safeTotalW;
    const tRight = rawLeft + (part.endInRaw / len) * safeTotalW;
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
      text: part.text,
      source,
      confidence,
      precededBySpace: part.startInRaw > 0 && /\s/.test(rawStr[part.startInRaw - 1]),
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
        }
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
        }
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
      const shouldWrap = isTextbox && !annot.style.autoGrowRight;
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
          annotStyleMeta
        );
        for (let s = 0; s < subAtoms.length; s++) {
          atoms.push(subAtoms[s]);
        }
      }
    }
  }

  return atoms;
}

export function filterAtomsIntersectingRect(
  atoms: ColumnTextAtom[],
  rectPt: ColumnSelectRectPt
): ColumnTextAtom[] {
  const rLeft = Math.min(rectPt.left, rectPt.right);
  const rRight = Math.max(rectPt.left, rectPt.right);
  const rTop = Math.min(rectPt.top, rectPt.bottom);
  const rBottom = Math.max(rectPt.top, rectPt.bottom);

  const hit: ColumnTextAtom[] = [];
  for (let i = 0; i < atoms.length; i++) {
    const a = atoms[i];
    if (a.right < rLeft || a.left > rRight || a.bottom < rTop || a.top > rBottom) {
      continue;
    }
    const overlapX = Math.max(0, Math.min(a.right, rRight) - Math.max(a.left, rLeft));
    const overlapY = Math.max(0, Math.min(a.bottom, rBottom) - Math.max(a.top, rTop));
    const xRatio = overlapX / Math.max(0.5, a.width);
    const yRatio = overlapY / Math.max(0.5, a.height);
    const centerInsideX = a.midX >= rLeft && a.midX <= rRight;
    const centerInsideY = a.midY >= rTop && a.midY <= rBottom;

    if ((centerInsideX || xRatio >= 0.35) && (centerInsideY || yRatio >= 0.35)) {
      hit.push(a);
    }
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

    for (let i = 0; i < rowAtoms.length; i++) {
      const cur = rowAtoms[i];
      if (cur.source === 'native') hasNative = true;
      else hasOcr = true;
      if (cur.confidence < minConf) minConf = cur.confidence;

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
          cur.precededBySpace || gap > Math.max(0.85, avgCharWidth * 0.22);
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

    return {
      id: `${boxIdPrefix}-r${idx}`,
      yPt,
      topPt: bucket.topPt,
      bottomPt: bucket.bottomPt,
      heightPt: Math.max(4, bucket.bottomPt - bucket.topPt),
      rawText: joined.trim(),
      source,
      minConfidence: minConf,
      ...(dominantFamily ? { fontFamily: dominantFamily } : {}),
      ...(dominantFontSizePt !== undefined ? { fontSizePt: dominantFontSizePt } : {}),
      ...(isBold ? { isBold: true } : {}),
      ...(isItalic ? { isItalic: true } : {}),
      ...(dominantColor ? { color: dominantColor } : {}),
    };
  });
}

export function extractColumnBoxFromRect(
  allAtoms: ColumnTextAtom[],
  rectPt: ColumnSelectRectPt,
  options?: { boxId?: string; splitGroupId?: string }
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
  const hitAtoms = filterAtomsIntersectingRect(allAtoms, normalizedRect);
  const rows = extractRowsFromAtoms(hitAtoms, id);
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

/**
 * Auto-cleans OCR/PDF numbers for Excel:
 * 1) Removes stray spaces around decimal periods between digits (e.g. `12 . 50` -> `12.50`)
 *    without touching numbered lists like `1. Item`.
 * 2) Inside numeric-looking tokens: fixes OCR confusions (`O`/`o` -> `0`, `l`/`I` -> `1` when
 *    adjacent to digits/decimals), strips leading currency symbols (`$`, `€`, `£`), strips
 *    thousands commas, and converts accounting parentheses `(123.45)` -> `-123.45`.
 */
export function cleanNumericCellText(rawText: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) return '';

  // Step 1: Delete stray spaces around decimal periods between digits (safe for "1. Item")
  const decimalFixed = trimmed.replace(/(\d)\s*\.\s*(?=\d)/g, '$1.');

  // Check whether the entire cell is a numeric-looking token (contains >=1 real digit
  // and only numeric / currency / accounting / OCR-confusable characters).
  const hasRealDigit = /\d/.test(decimalFixed);
  const onlyNumericLikeChars = /^[\s$€£()+\-−–.,0-9OolI]+$/.test(decimalFixed);

  if (!hasRealDigit || !onlyNumericLikeChars) {
    return decimalFixed;
  }

  // Fix OCR confusions (O/o -> 0, l/I -> 1) when adjacent to digits, decimals, or commas
  // Iteratively propagate so patterns like `1,2OO.OO` or `l,250.OO` clean completely.
  let token = decimalFixed.replace(/[−–]/g, '-');
  let prev = '';
  let guard = 0;
  while (token !== prev && guard < 12) {
    prev = token;
    guard++;
    // Fix stray spaces around decimal period between digits/OCR-digits
    token = token.replace(/([\dOolI])\s*\.\s*(?=[\dOolI])/g, '$1.');
    // O/o adjacent to digit, decimal point, or comma
    token = token.replace(/([0-9.,])[Oo]/g, '$10');
    token = token.replace(/[Oo]([0-9.,])/g, '0$1');
    // l/I adjacent to digit, decimal point, or comma
    token = token.replace(/([0-9.,])[lI]/g, '$11');
    token = token.replace(/[lI]([0-9.,])/g, '1$1');
  }

  // Handle accounting parentheses: e.g. `(1,234.50)`, `$(1,234.50)`, `($ 1,234.50)`
  let isNegative = false;
  let core = token.trim();
  const acctMatch = /^\s*([$€£])?\s*\(\s*([$€£])?\s*([^()]+?)\s*\)\s*$/.exec(core);
  if (acctMatch) {
    isNegative = true;
    core = acctMatch[3].trim();
  }

  // Strip leading signs and leading currency symbols (`$`, `€`, `£`)
  let leadGuard = 0;
  while (leadGuard < 6) {
    leadGuard++;
    const before = core;
    core = core.replace(/^\s*[$€£]+\s*/, '');
    if (core.startsWith('-')) {
      isNegative = !isNegative;
      core = core.slice(1).trim();
    } else if (core.startsWith('+')) {
      core = core.slice(1).trim();
    }
    if (core === before) break;
  }

  // Remove stray spaces between digits/commas/periods inside the numeric token
  const compact = core.replace(/\s+/g, '');

  // Strip thousands commas (e.g. `1,234,567.89` -> `1234567.89`)
  const noCommas = compact.replace(/,/g, '');

  // Only commit the numeric normalization if the result is a valid clean number
  if (/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(noCommas)) {
    const normalizedDigits = noCommas.startsWith('.') ? `0${noCommas}` : noCommas;
    return isNegative ? `-${normalizedDigits}` : normalizedDigits;
  }

  return decimalFixed;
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

/**
 * Aligns one or more ColumnSelectionBoxes into a Y-band grid with optional synthetic
 * blank-row insertion (`gap >= 1.8 * medianPitchPt`), number cleaning, user-locked
 * manual edits, suspect detection, and live Count & Sum aggregation.
 */
export function buildAlignedColumnGrid(
  selection: Pick<
    ColumnSelectionState,
    'columns' | 'cleanNumbers' | 'keepBlankRows' | 'manualEdits' | 'dismissedBlankKeys'
  >
): AlignedColumnGrid {
  const { columns, cleanNumbers, keepBlankRows, manualEdits, dismissedBlankKeys } =
    selection;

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
        : cleanNumbers
        ? cleanNumericCellText(row.rawText)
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
    entries: Map<string, ColumnExtractedRow>;
  }

  const allEntries: Array<{ colId: string; row: ColumnExtractedRow }> = [];
  for (let c = 0; c < columns.length; c++) {
    const col = columns[c];
    for (let r = 0; r < col.rows.length; r++) {
      allEntries.push({ colId: col.id, row: col.rows[r] });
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
      const entries = new Map<string, ColumnExtractedRow>();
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
          : cleanNumbers
          ? cleanNumericCellText(row.rawText)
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

        cellsByColId[col.id] = {
          colId: col.id,
          rowId: row.id,
          rawText: row.rawText,
          displayText,
          yPt: row.yPt,
          heightPt: row.heightPt,
          source: row.source,
          minConfidence: row.minConfidence,
          isUserLocked,
          isSuspect: Boolean(suspectReason),
          suspectReason,
          numericValue,
          isMissingSlot: false,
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

  // 4. Insert synthetic blank rows where vertical gap >= 1.8 * medianPitchPt when keepBlankRows is ON
  const finalBands: AlignedColumnRowBand[] = [];
  const blankThresholdPt = 1.8 * medianPitchPt;

  for (let i = 0; i < realBands.length; i++) {
    const cur = realBands[i];
    if (i > 0 && keepBlankRows) {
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
  };
}

function sanitizeTsvCell(value: string): string {
  return value.replace(/[\t\r\n]+/g, ' ').trim();
}

export function buildPlainExcelTsv(grid: AlignedColumnGrid): string {
  const { columns, bands } = grid;
  if (columns.length === 0 || bands.length === 0) return '';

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

export function buildRichHtmlTable(grid: AlignedColumnGrid): string {
  const { columns, bands } = grid;
  if (columns.length === 0 || bands.length === 0) return '';

  const rowsHtml = bands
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
