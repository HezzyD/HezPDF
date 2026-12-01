import type {
  ColumnExtractedRow,
  ColumnSelectionBox,
  ColumnSelectionState,
  ColumnSelectRectPt,
  OcrResultBlock,
} from '../types/pdf';
import type { UniversalTextItem } from './pageDataHub';

export interface ColumnTextAtom {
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

export interface AlignedColumnCell {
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

export interface AlignedColumnGrid {
  columns: ColumnSelectionBox[];
  bands: AlignedColumnRowBand[];
  medianPitchPt: number;
  rowCount: number;
  numericCount: number;
  sum: number;
  formattedSum: string;
  isNumericColumnById: Record<string, boolean>;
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
  confidence: number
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
    });
  }

  return out;
}

/**
 * Normalizes both native PDF.js UniversalTextItem entries and page OCR blocks into
 * top-left PDF-point atoms suitable for rectangular hit-testing, row grouping, and
 * X-gutter multi-column auto-splitting.
 */
export function collectColumnTextAtoms(
  textItems: UniversalTextItem[] | null | undefined,
  ocrBlocks: OcrResultBlock[] | null | undefined,
  pageWidthPt: number,
  pageHeightPt: number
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
        1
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
        conf
      );
      for (let s = 0; s < subAtoms.length; s++) {
        atoms.push(subAtoms[s]);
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

    for (let i = 0; i < rowAtoms.length; i++) {
      const cur = rowAtoms[i];
      if (cur.source === 'native') hasNative = true;
      else hasOcr = true;
      if (cur.confidence < minConf) minConf = cur.confidence;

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
        a.confidence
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

  // 5. Compute live numeric Count & Sum across active cells
  let numericCount = 0;
  let sum = 0;
  for (let b = 0; b < finalBands.length; b++) {
    const band = finalBands[b];
    for (let c = 0; c < columns.length; c++) {
      const cell = band.cellsByColId[columns[c].id];
      if (cell && cell.numericValue !== null) {
        numericCount++;
        sum += cell.numericValue;
      }
    }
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
          return `<td style="border:1px solid #cbd5e1;padding:3px 8px;text-align:${align};white-space:nowrap;">${escapeHtml(
            text
          )}</td>`;
        })
        .join('');
      return `<tr>${tds}</tr>`;
    })
    .join('');

  return `<table style="border-collapse:collapse;font-family:Calibri,Arial,sans-serif;font-size:11pt;color:#0f172a;"><tbody>${rowsHtml}</tbody></table>`;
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

  // Fallback for restricted clipboard contexts
  try {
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
    return { ok, rowCount, colCount };
  } catch {
    return { ok: false, rowCount, colCount };
  }
}
