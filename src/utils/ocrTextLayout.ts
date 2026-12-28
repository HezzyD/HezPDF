import type { OcrResultBlock } from '../types/pdf';

export interface SelectableTextSpan {
  key: string;
  str: string;
  leftPct: number;
  topPct: number;
  fontSizePt: number;
  scaleX: number;
  angleDeg: number;
  lineIdx?: number;
  blockIdx?: number;
  joinNextCleanly?: boolean;
  isLineBreak?: boolean;
  isSeparator?: boolean;
}

export interface VerticalBarrierLine {
  x: number;
  y1: number;
  y2: number;
}

export interface LayoutTextItemInput<T = unknown> {
  /** Top-left X in PDF points */
  x: number;
  /** Top-left Y in PDF points */
  y: number;
  /** Width in PDF points */
  width: number;
  /** Height in PDF points */
  height: number;
  text: string;
  angleDeg?: number;
  data: T;
}

export interface SegmentedLayoutLine<T = unknown> {
  blockId: number;
  items: LayoutTextItemInput<T>[];
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  avgCy: number;
  avgH: number;
  angleDeg: number;
}

export interface SegmentedLayoutBlock<T = unknown> {
  blockId: number;
  lines: SegmentedLayoutLine<T>[];
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  avgH: number;
  isRotated: boolean;
}

export interface SegmentAndOrderOptions {
  pageWidthPt: number;
  pageHeightPt: number;
  verticalLines?: VerticalBarrierLine[];
  /** Horizontal gap threshold as a multiple of median font height for soft column gutters (default 2.8) */
  gutterGapFactor?: number;
  /** Maximum center-to-center line spacing as a multiple of line height for clustering into a block (default 1.65) */
  maxBlockLineSpacingFactor?: number;
}

export interface SegmentAndOrderResult<T = unknown> {
  items: LayoutTextItemInput<T>[];
  lines: SegmentedLayoutLine<T>[];
  blocks: SegmentedLayoutBlock<T>[];
  itemBlockIds: number[];
  itemIsLineEnd: boolean[];
}

export interface NativeSpanBounds {
  key?: string;
  str: string;
  leftPct: number;
  topPct: number;
  fontSizePt: number;
  scaleX?: number;
}

export interface OcrTextLayoutStats {
  lineCount: number;
  medianLineStepPt: number | null;
  colLeftMarginPt: number | null;
  colRightMarginPt: number | null;
  paragraphBreakCount: number;
  lineWrapJoinCount: number;
  hyphenJoinCount: number;
  suppressedSentenceBreaksCount: number;
  breaksBySignal: {
    verticalGap: number;
    indentOrMarginShift: number;
    structuralTransition: number;
  };
}

export interface NormalizedOcrTextResult {
  ocrSpans: SelectableTextSpan[];
  suppressedNativeKeys: Set<string>;
  layoutStats?: OcrTextLayoutStats;
}

interface PtBox {
  block: OcrResultBlock;
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
  angleDeg: number;
}

interface LineBucket {
  items: PtBox[];
  sumCy: number;
  sumH: number;
  avgCy: number;
  avgH: number;
}

function isHeavilyOverlapping(a: PtBox, b: PtBox): boolean {
  const xOv = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
  const yOv = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  if (xOv <= 0 || yOv <= 0) return false;
  const minW = Math.max(1, Math.min(a.w, b.w));
  const minH = Math.max(1, Math.min(a.h, b.h));
  if (xOv / minW >= 0.6 && yOv / minH >= 0.55) return true;
  if (
    a.text.toLowerCase() === b.text.toLowerCase() &&
    xOv / minW >= 0.35 &&
    yOv / minH >= 0.35
  ) {
    return true;
  }
  return false;
}

interface InternalLayoutItem<T> {
  input: LayoutTextItemInput<T>;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
  angleDeg: number;
}

interface InternalRowBucket<T> {
  items: InternalLayoutItem<T>[];
  sumCy: number;
  sumH: number;
  avgCy: number;
  avgH: number;
  minY: number;
  maxY: number;
}

function normalizeVerticalBarriers(
  verticalLines: VerticalBarrierLine[] | undefined
): VerticalBarrierLine[] {
  if (!verticalLines || verticalLines.length === 0) return [];
  const out: VerticalBarrierLine[] = [];
  for (let i = 0; i < verticalLines.length; i++) {
    const vl = verticalLines[i];
    if (
      !vl ||
      !Number.isFinite(vl.x) ||
      !Number.isFinite(vl.y1) ||
      !Number.isFinite(vl.y2)
    ) {
      continue;
    }
    const y1 = Math.min(vl.y1, vl.y2);
    const y2 = Math.max(vl.y1, vl.y2);
    if (y2 - y1 < 6) continue;
    out.push({ x: vl.x, y1, y2 });
  }
  out.sort((a, b) => a.x - b.x || a.y1 - b.y1);
  return out;
}

function hasVerticalBarrierBetween(
  barriers: VerticalBarrierLine[],
  prevX1: number,
  nextX0: number,
  prevCx: number,
  nextCx: number,
  y0: number,
  y1: number
): boolean {
  if (barriers.length === 0) return false;
  const centerLo = Math.min(prevCx, nextCx);
  const centerHi = Math.max(prevCx, nextCx);
  if (centerHi - centerLo < 1) return false;

  const gapLo = Math.min(prevX1, nextX0) - 2.0;
  const gapHi = Math.max(prevX1, nextX0) + 2.0;
  const rowCy = (y0 + y1) * 0.5;
  const rowH = Math.max(1, y1 - y0);

  // Binary search first barrier with x >= gapLo
  let lo = 0;
  let hi = barriers.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (barriers[mid].x < gapLo) lo = mid + 1;
    else hi = mid;
  }

  for (let i = lo; i < barriers.length; i++) {
    const b = barriers[i];
    if (b.x > gapHi) break;
    if (b.x <= centerLo || b.x >= centerHi) continue;
    const spansCenter = b.y1 <= rowCy && b.y2 >= rowCy;
    if (spansCenter) return true;
    const yOv = Math.min(b.y2, y1) - Math.max(b.y1, y0);
    if (yOv >= rowH * 0.45) return true;
  }
  return false;
}

function hasVerticalBarrierSpanningBand(
  barriers: VerticalBarrierLine[],
  xA: number,
  xB: number,
  y0: number,
  y1: number,
  minCoverageRatio: number
): boolean {
  if (barriers.length === 0) return false;
  const minX = Math.min(xA, xB);
  const maxX = Math.max(xA, xB);
  if (maxX - minX < 1) return false;
  const bandH = Math.max(1, y1 - y0);

  let lo = 0;
  let hi = barriers.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (barriers[mid].x < minX) lo = mid + 1;
    else hi = mid;
  }

  for (let i = lo; i < barriers.length; i++) {
    const b = barriers[i];
    if (b.x > maxX) break;
    const yOv = Math.min(b.y2, y1) - Math.max(b.y1, y0);
    if (yOv >= bandH * minCoverageRatio) return true;
  }
  return false;
}

function isHorizontalAngle(angleDeg: number): boolean {
  const abs = Math.abs(angleDeg) % 360;
  return abs <= 25 || Math.abs(abs - 180) <= 25 || abs >= 335;
}

function buildSegmentedLine<T>(
  items: InternalLayoutItem<T>[],
  blockId: number
): SegmentedLayoutLine<T> {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let sumCy = 0;
  let sumH = 0;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.x0 < x0) x0 = it.x0;
    if (it.y0 < y0) y0 = it.y0;
    if (it.x1 > x1) x1 = it.x1;
    if (it.y1 > y1) y1 = it.y1;
    sumCy += it.cy;
    sumH += it.h;
  }
  return {
    blockId,
    items: items.map((it) => it.input),
    x0,
    y0,
    x1,
    y1,
    avgCy: sumCy / Math.max(1, items.length),
    avgH: sumH / Math.max(1, items.length),
    angleDeg: items[0]?.angleDeg ?? 0,
  };
}

function orderBlocksViaXyCut<T>(
  blocks: SegmentedLayoutBlock<T>[],
  barriers: VerticalBarrierLine[],
  depth = 0
): SegmentedLayoutBlock<T>[] {
  if (blocks.length <= 1) return blocks;
  if (depth >= 32) {
    return [...blocks].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const hs: number[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.x0 < minX) minX = b.x0;
    if (b.y0 < minY) minY = b.y0;
    if (b.x1 > maxX) maxX = b.x1;
    if (b.y1 > maxY) maxY = b.y1;
    hs.push(b.avgH);
  }
  hs.sort((a, b) => a - b);
  const medianH = Math.max(4, hs[Math.floor(hs.length * 0.5)] || 10);
  const subsetH = Math.max(1, maxY - minY);

  // Find valid horizontal cuts (top-to-bottom)
  const byY = [...blocks].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  interface CutCandidate {
    axis: 'h' | 'v';
    pos: number;
    gap: number;
    splitIdx: number;
    hasBarrier: boolean;
    score: number;
  }

  let bestHCut: CutCandidate | null = null;
  let runningMaxY = byY[0].y1;
  for (let i = 0; i < byY.length - 1; i++) {
    if (byY[i].y1 > runningMaxY) runningMaxY = byY[i].y1;
    const nextY0 = byY[i + 1].y0;
    const gap = nextY0 - runningMaxY;
    if (gap >= -1.0) {
      const score = gap;
      if (!bestHCut || score > bestHCut.score) {
        bestHCut = {
          axis: 'h',
          pos: (runningMaxY + nextY0) * 0.5,
          gap,
          splitIdx: i + 1,
          hasBarrier: false,
          score,
        };
      }
    }
  }

  // Find valid vertical cuts (left-to-right columns)
  const byX = [...blocks].sort((a, b) => a.x0 - b.x0 || a.y0 - b.y0);
  let bestVCut: CutCandidate | null = null;
  let runningMaxX = byX[0].x1;
  for (let i = 0; i < byX.length - 1; i++) {
    if (byX[i].x1 > runningMaxX) runningMaxX = byX[i].x1;
    const nextX0 = byX[i + 1].x0;
    const gap = nextX0 - runningMaxX;
    if (gap >= -1.0) {
      const cutHasBarrier = hasVerticalBarrierSpanningBand(
        barriers,
        runningMaxX - 2,
        nextX0 + 2,
        minY,
        maxY,
        0.45
      );
      const score = gap + (cutHasBarrier ? Math.max(36, medianH * 4) : 0);
      if (!bestVCut || score > bestVCut.score) {
        bestVCut = {
          axis: 'v',
          pos: (runningMaxX + nextX0) * 0.5,
          gap,
          splitIdx: i + 1,
          hasBarrier: cutHasBarrier,
          score,
        };
      }
    }
  }

  let chosen: CutCandidate | null = null;
  if (bestHCut && bestVCut) {
    // Prefer horizontal cut first if it separates major horizontal page bands (e.g. header/footer above/below columns)
    const isStrongHorizontalBandBreak =
      bestHCut.gap >= Math.max(medianH * 2.6, subsetH * 0.08) && !bestVCut.hasBarrier;
    // Prefer vertical cut when backed by a vertical gridline/table barrier or a clean column gutter
    const isStrongColumnBreak =
      bestVCut.hasBarrier || bestVCut.gap >= Math.max(medianH * 1.4, 8);

    if (isStrongHorizontalBandBreak && bestHCut.gap > bestVCut.gap * 1.35) {
      chosen = bestHCut;
    } else if (isStrongColumnBreak) {
      chosen = bestVCut;
    } else {
      chosen = bestHCut.gap >= bestVCut.gap ? bestHCut : bestVCut;
    }
  } else {
    chosen = bestHCut ?? bestVCut;
  }

  if (chosen) {
    if (chosen.axis === 'h') {
      const topPart = byY.slice(0, chosen.splitIdx);
      const bottomPart = byY.slice(chosen.splitIdx);
      return [
        ...orderBlocksViaXyCut(topPart, barriers, depth + 1),
        ...orderBlocksViaXyCut(bottomPart, barriers, depth + 1),
      ];
    } else {
      const leftPart = byX.slice(0, chosen.splitIdx);
      const rightPart = byX.slice(chosen.splitIdx);
      return [
        ...orderBlocksViaXyCut(leftPart, barriers, depth + 1),
        ...orderBlocksViaXyCut(rightPart, barriers, depth + 1),
      ];
    }
  }

  // Fallback when blocks form an interlocking L-shape with no full-span straight cut:
  // sort top-to-bottom in coarse visual bands, then left-to-right.
  const bandTol = Math.max(6, medianH * 1.1);
  return [...blocks].sort((a, b) => {
    const dy = a.y0 - b.y0;
    if (Math.abs(dy) > bandTol) return dy;
    return a.x0 - b.x0 || dy;
  });
}

/**
 * Shared layout-segmentation and reading-order pipeline for both OCR blocks and
 * embedded PDF text streams. Splits visual rows on hard vertical vector/grid
 * barriers and column-aligned whitespace gutters, clusters vertically adjacent
 * segments into logical paragraph/cell blocks, and sorts blocks via recursive
 * XY-cut reading order.
 */
export function segmentAndOrderPageTextItems<T>(
  items: LayoutTextItemInput<T>[],
  options: SegmentAndOrderOptions
): SegmentAndOrderResult<T> {
  if (items.length === 0) {
    return { items: [], lines: [], blocks: [], itemBlockIds: [], itemIsLineEnd: [] };
  }

  const safeW = Math.max(1, options.pageWidthPt);
  const gutterGapFactor = options.gutterGapFactor ?? 2.8;
  const maxBlockLineSpacingFactor = options.maxBlockLineSpacingFactor ?? 1.65;
  const barriers = normalizeVerticalBarriers(options.verticalLines);

  const horizItems: InternalLayoutItem<T>[] = [];
  const rotatedItems: InternalLayoutItem<T>[] = [];

  for (let i = 0; i < items.length; i++) {
    const inp = items[i];
    const x0 = Number.isFinite(inp.x) ? inp.x : 0;
    const y0 = Number.isFinite(inp.y) ? inp.y : 0;
    const w = Math.max(0.5, Number.isFinite(inp.width) ? inp.width : 1);
    const h = Math.max(2, Number.isFinite(inp.height) ? inp.height : 8);
    const angleDeg =
      typeof inp.angleDeg === 'number' && Number.isFinite(inp.angleDeg) ? inp.angleDeg : 0;
    const wrapped: InternalLayoutItem<T> = {
      input: inp,
      x0,
      y0,
      x1: x0 + w,
      y1: y0 + h,
      w,
      h,
      cx: x0 + w * 0.5,
      cy: y0 + h * 0.5,
      angleDeg,
    };
    if (isHorizontalAngle(angleDeg)) {
      horizItems.push(wrapped);
    } else {
      rotatedItems.push(wrapped);
    }
  }

  const allBlocks: SegmentedLayoutBlock<T>[] = [];

  if (horizItems.length > 0) {
    // Compute median font height across horizontal items
    const heights = horizItems.map((it) => it.h).sort((a, b) => a - b);
    const medianFontH = Math.max(4, heights[Math.floor(heights.length * 0.5)] || 10);

    // 1. Group horizontal items into visual rows
    horizItems.sort((a, b) => a.cy - b.cy || a.x0 - b.x0);
    const rowBuckets: InternalRowBucket<T>[] = [];

    for (let i = 0; i < horizItems.length; i++) {
      const box = horizItems[i];
      let bestBucket: InternalRowBucket<T> | null = null;
      let bestDist = Infinity;

      // Only scan recent rows near box.cy (since horizItems are sorted by cy)
      for (let bIdx = rowBuckets.length - 1; bIdx >= 0; bIdx--) {
        const bucket = rowBuckets[bIdx];
        const maxRefH = Math.max(box.h, bucket.avgH);
        if (box.cy - bucket.avgCy > maxRefH * 1.6) {
          break;
        }

        let nearest = bucket.items[0];
        let nearestDx = Infinity;
        for (let k = 0; k < bucket.items.length; k++) {
          const item = bucket.items[k];
          const dx =
            box.x0 > item.x1
              ? box.x0 - item.x1
              : item.x0 > box.x1
              ? item.x0 - box.x1
              : 0;
          if (dx < nearestDx) {
            nearestDx = dx;
            nearest = item;
          }
        }

        const refH = Math.max(box.h, nearest.h);
        const distNearest = Math.abs(box.cy - nearest.cy);
        const distLine = Math.abs(box.cy - bucket.avgCy);
        const yOv = Math.min(box.y1, nearest.y1) - Math.max(box.y0, nearest.y0);
        const minH = Math.max(1, Math.min(box.h, nearest.h));

        const sameBand =
          (distNearest <= refH * 0.52 || yOv / minH >= 0.45) &&
          distLine <= maxRefH * 0.78;

        if (sameBand && distNearest < bestDist) {
          bestDist = distNearest;
          bestBucket = bucket;
        }
      }

      if (bestBucket) {
        bestBucket.items.push(box);
        bestBucket.sumCy += box.cy;
        bestBucket.sumH += box.h;
        bestBucket.avgCy = bestBucket.sumCy / bestBucket.items.length;
        bestBucket.avgH = bestBucket.sumH / bestBucket.items.length;
        if (box.y0 < bestBucket.minY) bestBucket.minY = box.y0;
        if (box.y1 > bestBucket.maxY) bestBucket.maxY = box.y1;
      } else {
        rowBuckets.push({
          items: [box],
          sumCy: box.cy,
          sumH: box.h,
          avgCy: box.cy,
          avgH: box.h,
          minY: box.y0,
          maxY: box.y1,
        });
      }
    }

    rowBuckets.sort((a, b) => a.avgCy - b.avgCy);
    for (let r = 0; r < rowBuckets.length; r++) {
      rowBuckets[r].items.sort((a, b) => a.x0 - b.x0 || a.x1 - b.x1 || a.cy - b.cy);
    }

    // Helper: check if a gap [gapX0, gapX1] on row r aligns with a vertical whitespace channel in adjacent rows
    const checkColumnGutterAlignment = (
      rowIdx: number,
      gapX0: number,
      gapX1: number,
      rowAvgCy: number,
      rowAvgH: number
    ): { alignedChannelRows: number; clearSideRows: number } => {
      const gapW = gapX1 - gapX0;
      const inset = Math.min(gapW * 0.22, Math.max(1.5, medianFontH * 0.25));
      const chanX0 = gapX0 + inset;
      const chanX1 = gapX1 - inset;
      if (chanX1 - chanX0 < Math.max(2, medianFontH * 0.35)) {
        return { alignedChannelRows: 0, clearSideRows: 0 };
      }

      const maxRowSearchDy = Math.max(rowAvgH * 6.5, medianFontH * 8.5, 60);
      let alignedChannelRows = 0;
      let clearSideRows = 0;

      const scanDirection = (dir: -1 | 1) => {
        let checked = 0;
        for (
          let nr = rowIdx + dir;
          nr >= 0 && nr < rowBuckets.length && checked < 6;
          nr += dir
        ) {
          const other = rowBuckets[nr];
          if (Math.abs(other.avgCy - rowAvgCy) > maxRowSearchDy) break;
          checked++;

          let crossesChannel = false;
          let hasLeft = false;
          let hasRight = false;
          let hasNearbyLeft = false;
          let hasNearbyRight = false;
          const nearbyReach = Math.max(safeW * 0.25, medianFontH * 16);

          for (let k = 0; k < other.items.length; k++) {
            const it = other.items[k];
            if (it.x1 > chanX0 && it.x0 < chanX1) {
              crossesChannel = true;
              break;
            }
            if (it.x1 <= chanX0 + 1) {
              hasLeft = true;
              if (chanX0 - it.x1 <= nearbyReach) hasNearbyLeft = true;
            } else if (it.x0 >= chanX1 - 1) {
              hasRight = true;
              if (it.x0 - chanX1 <= nearbyReach) hasNearbyRight = true;
            }
          }

          if (!crossesChannel) {
            if (hasLeft && hasRight) {
              alignedChannelRows++;
            } else if (hasNearbyLeft || hasNearbyRight) {
              clearSideRows++;
            }
          }
        }
      };

      scanDirection(-1);
      scanDirection(1);
      return { alignedChannelRows, clearSideRows };
    };

    // 2. Split each visual row on hard vertical barriers and soft column gutters
    const segmentedLines: SegmentedLayoutLine<T>[] = [];
    for (let r = 0; r < rowBuckets.length; r++) {
      const row = rowBuckets[r];
      const rowItems = row.items;
      if (rowItems.length === 1) {
        segmentedLines.push(buildSegmentedLine(rowItems, -1));
        continue;
      }

      // Compute median intra-row gap to detect wide-tracked CAD headings (uniform letter/word spacing)
      const positiveGaps: number[] = [];
      for (let i = 0; i < rowItems.length - 1; i++) {
        const g = rowItems[i + 1].x0 - rowItems[i].x1;
        if (g > 0.5) positiveGaps.push(g);
      }
      positiveGaps.sort((a, b) => a - b);
      const medianRowGap =
        positiveGaps.length > 0
          ? positiveGaps[Math.floor(positiveGaps.length * 0.5)]
          : 0;
      const looksWideTrackedHeading =
        rowItems.length >= 4 &&
        positiveGaps.length >= 3 &&
        medianRowGap >= row.avgH * 0.85 &&
        row.avgH >= medianFontH * 1.05;

      const softGapThreshold =
        gutterGapFactor * Math.max(4, Math.max(medianFontH, row.avgH * 0.85));

      let currentSeg: InternalLayoutItem<T>[] = [rowItems[0]];
      for (let i = 1; i < rowItems.length; i++) {
        const prev = rowItems[i - 1];
        const cur = rowItems[i];
        const gapW = cur.x0 - prev.x1;
        const pairY0 = Math.min(prev.y0, cur.y0);
        const pairY1 = Math.max(prev.y1, cur.y1);

        // Hard barrier: vertical vector/grid line spanning this row's Y-range between prev and cur
        const hardBarrier = hasVerticalBarrierBetween(
          barriers,
          prev.x1,
          cur.x0,
          prev.cx,
          cur.cx,
          pairY0,
          pairY1
        );

        let softGutter = false;
        if (!hardBarrier && gapW > softGapThreshold) {
          const { alignedChannelRows, clearSideRows } = checkColumnGutterAlignment(
            r,
            prev.x1,
            cur.x0,
            row.avgCy,
            row.avgH
          );
          if (alignedChannelRows >= 1) {
            softGutter = true;
          } else if (looksWideTrackedHeading && gapW < medianRowGap * 1.75) {
            // Preserve wide-tracked CAD headings unless a multi-row column channel aligns
            softGutter = false;
          } else if (clearSideRows >= 2) {
            softGutter = true;
          } else if (
            gapW >= Math.max(row.avgH, medianFontH) * 6.5 &&
            (clearSideRows >= 1 || gapW >= safeW * 0.14)
          ) {
            softGutter = true;
          }
        }

        if (hardBarrier || softGutter) {
          segmentedLines.push(buildSegmentedLine(currentSeg, -1));
          currentSeg = [cur];
        } else {
          currentSeg.push(cur);
        }
      }
      segmentedLines.push(buildSegmentedLine(currentSeg, -1));
    }

    // 3. Cluster vertically adjacent line segments with compatible X-ranges into logical blocks
    segmentedLines.sort((a, b) => a.avgCy - b.avgCy || a.x0 - b.x0);
    const openBlocks: SegmentedLayoutBlock<T>[] = [];

    for (let i = 0; i < segmentedLines.length; i++) {
      const line = segmentedLines[i];
      const lineW = Math.max(1, line.x1 - line.x0);
      const lineCx = (line.x0 + line.x1) * 0.5;

      // Count how many recently active blocks on the immediately preceding band overlap this line horizontally.
      // If a full-width header/footer spans across 2+ side-by-side columns, start a fresh block instead of merging into one column.
      const candidates: Array<{ block: SegmentedLayoutBlock<T>; dy: number; dxLeft: number }> = [];
      let multiColumnOverlapCount = 0;

      for (let bIdx = openBlocks.length - 1; bIdx >= 0; bIdx--) {
        const blk = openBlocks[bIdx];
        const prevLine = blk.lines[blk.lines.length - 1];
        const refH = Math.max(prevLine.avgH, line.avgH, 4);
        const dyCenter = line.avgCy - prevLine.avgCy;

        // Ignore blocks far above or on the same row
        if (dyCenter <= refH * 0.35) continue;
        if (dyCenter > refH * maxBlockLineSpacingFactor) continue;

        const xOv = Math.min(blk.x1, line.x1) - Math.max(blk.x0, line.x0);
        if (xOv > 0) {
          multiColumnOverlapCount++;
        }

        // Font-size compatibility check
        const minH = Math.max(1, Math.min(prevLine.avgH, line.avgH));
        if (refH / minH > 1.65) continue;

        const blkW = Math.max(1, blk.x1 - blk.x0);
        const dxLeft = Math.abs(line.x0 - blk.x0);
        const minW = Math.min(blkW, lineW);
        const xCompatible =
          xOv > 0 &&
          (dxLeft <= Math.max(refH * 3.5, Math.max(blkW, lineW) * 0.35) ||
            xOv / minW >= 0.35);
        if (!xCompatible) continue;

        // Ensure no vertical barrier separates the block and the new line across their vertical band
        const blkCx = (blk.x0 + blk.x1) * 0.5;
        const bandY0 = Math.min(prevLine.y0, line.y0);
        const bandY1 = Math.max(prevLine.y1, line.y1);
        if (
          Math.abs(lineCx - blkCx) > 2 &&
          hasVerticalBarrierSpanningBand(
            barriers,
            Math.min(blkCx, lineCx),
            Math.max(blkCx, lineCx),
            bandY0,
            bandY1,
            0.5
          )
        ) {
          continue;
        }

        // Also guard against a line extending significantly across a vertical barrier that bounded the previous block
        const unionLeft = Math.min(blk.x0, line.x0);
        const unionRight = Math.max(blk.x1, line.x1);
        const prevRightEdgeCrossed =
          line.x1 > blk.x1 + refH * 1.2 &&
          hasVerticalBarrierSpanningBand(
            barriers,
            blk.x1 - 2,
            line.x1 - refH * 0.5,
            bandY0,
            bandY1,
            0.55
          );
        const prevLeftEdgeCrossed =
          line.x0 < blk.x0 - refH * 1.2 &&
          hasVerticalBarrierSpanningBand(
            barriers,
            line.x0 + refH * 0.5,
            blk.x0 + 2,
            bandY0,
            bandY1,
            0.55
          );
        if (prevRightEdgeCrossed || prevLeftEdgeCrossed || unionRight < unionLeft) {
          continue;
        }

        candidates.push({ block: blk, dy: dyCenter, dxLeft });
      }

      if (candidates.length > 0 && multiColumnOverlapCount <= 1) {
        candidates.sort((a, b) => a.dy - b.dy || a.dxLeft - b.dxLeft);
        const target = candidates[0].block;
        target.lines.push(line);
        if (line.x0 < target.x0) target.x0 = line.x0;
        if (line.y0 < target.y0) target.y0 = line.y0;
        if (line.x1 > target.x1) target.x1 = line.x1;
        if (line.y1 > target.y1) target.y1 = line.y1;
        target.avgH =
          (target.avgH * (target.lines.length - 1) + line.avgH) / target.lines.length;
      } else {
        openBlocks.push({
          blockId: -1,
          lines: [line],
          x0: line.x0,
          y0: line.y0,
          x1: line.x1,
          y1: line.y1,
          avgH: line.avgH,
          isRotated: false,
        });
      }
    }

    for (let i = 0; i < openBlocks.length; i++) {
      allBlocks.push(openBlocks[i]);
    }
  }

  // Group rotated/vertical items into coherent vertical blocks so title-block rotated labels stay intact
  if (rotatedItems.length > 0) {
    rotatedItems.sort((a, b) => a.cx - b.cx || a.y0 - b.y0);
    const rotGroups: InternalLayoutItem<T>[][] = [];
    for (let i = 0; i < rotatedItems.length; i++) {
      const it = rotatedItems[i];
      let matchedGroup: InternalLayoutItem<T>[] | null = null;
      for (let g = rotGroups.length - 1; g >= 0; g--) {
        const grp = rotGroups[g];
        const last = grp[grp.length - 1];
        const refSize = Math.max(4, Math.min(it.w, it.h), Math.min(last.w, last.h));
        if (Math.abs(it.cx - last.cx) <= refSize * 0.9) {
          const dyGap = Math.max(0, it.y0 - last.y1, last.y0 - it.y1);
          if (dyGap <= refSize * 3.0) {
            matchedGroup = grp;
            break;
          }
        }
      }
      if (matchedGroup) {
        matchedGroup.push(it);
      } else {
        rotGroups.push([it]);
      }
    }

    for (let g = 0; g < rotGroups.length; g++) {
      const grp = rotGroups[g];
      // For -90 deg (reading bottom-to-top, common in CAD title blocks), order bottom-to-top; for +90 deg, top-to-bottom
      const avgAngle = grp[0].angleDeg;
      if (avgAngle < 0) {
        grp.sort((a, b) => b.cy - a.cy || a.cx - b.cx);
      } else {
        grp.sort((a, b) => a.cy - b.cy || a.cx - b.cx);
      }
      const line = buildSegmentedLine(grp, -1);
      allBlocks.push({
        blockId: -1,
        lines: [line],
        x0: line.x0,
        y0: line.y0,
        x1: line.x1,
        y1: line.y1,
        avgH: line.avgH,
        isRotated: true,
      });
    }
  }

  // 4. Sort blocks in clean reading order via recursive XY-cut
  const orderedBlocks = orderBlocksViaXyCut(allBlocks, barriers);

  const orderedLines: SegmentedLayoutLine<T>[] = [];
  const orderedItems: LayoutTextItemInput<T>[] = [];
  const itemBlockIds: number[] = [];
  const itemIsLineEnd: boolean[] = [];

  for (let bIdx = 0; bIdx < orderedBlocks.length; bIdx++) {
    const blk = orderedBlocks[bIdx];
    blk.blockId = bIdx;
    for (let lIdx = 0; lIdx < blk.lines.length; lIdx++) {
      const ln = blk.lines[lIdx];
      ln.blockId = bIdx;
      orderedLines.push(ln);
      for (let itIdx = 0; itIdx < ln.items.length; itIdx++) {
        orderedItems.push(ln.items[itIdx]);
        itemBlockIds.push(bIdx);
        itemIsLineEnd.push(itIdx === ln.items.length - 1);
      }
    }
  }

  return {
    items: orderedItems,
    lines: orderedLines,
    blocks: orderedBlocks,
    itemBlockIds,
    itemIsLineEnd,
  };
}

/**
 * Normalizes OCR blocks for a page into column/block-aware visual lines, left-to-right
 * token order, with deduplicated and non-overlapping DOM bounds so browser
 * drag-selection and copy-paste produce natural reading-order text.
 */
export function buildNormalizedOcrTextLayout(params: {
  blocks: OcrResultBlock[];
  pageNumber: number;
  pageWidthPt: number;
  pageHeightPt: number;
  nativeTextSpans: NativeSpanBounds[];
  measureTextWidthPt: (text: string, fontSizePt: number) => number;
  verticalLines?: VerticalBarrierLine[];
}): NormalizedOcrTextResult {
  const {
    blocks,
    pageNumber,
    pageWidthPt,
    pageHeightPt,
    nativeTextSpans,
    measureTextWidthPt,
    verticalLines,
  } = params;

  const suppressedNativeKeys = new Set<string>();
  if (blocks.length === 0) {
    return { ocrSpans: [], suppressedNativeKeys };
  }

  const safeW = Math.max(1, pageWidthPt);
  const safeH = Math.max(1, pageHeightPt);
  const hasNative = nativeTextSpans.length > 0;

  const nativeBoxes = hasNative
    ? nativeTextSpans.map((sp) => {
        const spScaleX = typeof sp.scaleX === 'number' && Number.isFinite(sp.scaleX) ? sp.scaleX : 1;
        const measuredPt = measureTextWidthPt(sp.str, sp.fontSizePt);
        const wPt = Math.max(4, measuredPt * spScaleX);
        const x0Pct = sp.leftPct;
        const x1Pct = sp.leftPct + (wPt / safeW) * 100;
        const y0Pct = sp.topPct;
        const y1Pct = sp.topPct + Math.max(1, (sp.fontSizePt / safeH) * 100);
        return { sp, x0Pct, x1Pct, y0Pct, y1Pct, spScaleX };
      })
    : [];

  // 1. Filter empty & valid-native-overlapping blocks, convert to PDF points
  const rawBoxes: PtBox[] = [];
  for (const b of blocks) {
    const cleanText = b.text.replace(/\s+/g, ' ').trim();
    if (!cleanText) continue;

    if (hasNative) {
      const bx0 = b.x * 100;
      const bx1 = (b.x + b.width) * 100;
      const by0 = b.y * 100;
      const by1 = (b.y + b.height) * 100;

      const overlappingNative = nativeBoxes.filter((nb) => {
        const xOv = Math.max(0, Math.min(bx1, nb.x1Pct) - Math.max(bx0, nb.x0Pct));
        const yOv = Math.max(0, Math.min(by1, nb.y1Pct) - Math.max(by0, nb.y0Pct));
        if (xOv <= 0 || yOv <= 0) return false;
        const minH = Math.max(0.3, Math.min(by1 - by0, nb.y1Pct - nb.y0Pct));
        return yOv / minH >= 0.35;
      });

      if (overlappingNative.length > 0) {
        const nativeChars = overlappingNative.reduce(
          (sum, nb) => sum + nb.sp.str.replace(/\s+/g, '').length,
          0
        );
        const ocrChars = cleanText.replace(/\s+/g, '').length;
        const maxNativeScaleX = overlappingNative.reduce(
          (mx, nb) => Math.max(mx, nb.spScaleX),
          0
        );
        const nativeLooksComplete =
          nativeChars >= ocrChars * 0.65 && maxNativeScaleX <= 2.2;

        if (nativeLooksComplete) {
          continue;
        }
        // Embedded native text is truncated/garbled legacy OCR — prefer fresh OCR span
        for (const nb of overlappingNative) {
          if (nb.sp.key) {
            suppressedNativeKeys.add(nb.sp.key);
          }
        }
      }
    }

    const x0 = Math.max(0, Math.min(safeW - 2, b.x * safeW));
    const y0 = Math.max(0, Math.min(safeH - 2, b.y * safeH));
    const w = Math.max(2, Math.min(safeW - x0, b.width * safeW));
    const h = Math.max(4, Math.min(safeH - y0, b.height * safeH));
    const x1 = x0 + w;
    const y1 = y0 + h;
    rawBoxes.push({
      block: b,
      text: cleanText,
      x0,
      y0,
      x1,
      y1,
      w,
      h,
      cx: (x0 + x1) * 0.5,
      cy: (y0 + y1) * 0.5,
      angleDeg: typeof b.angleDeg === 'number' && Number.isFinite(b.angleDeg) ? b.angleDeg : 0,
    });
  }

  if (rawBoxes.length === 0) {
    return { ocrSpans: [], suppressedNativeKeys };
  }

  // 2. Deduplicate overlapping OCR detections (prefer longer text, then higher confidence, then wider box)
  const prioritySorted = [...rawBoxes].sort((a, b) => {
    const lenDiff = b.text.length - a.text.length;
    if (Math.abs(lenDiff) >= 3) return lenDiff;
    const confDiff = (b.block.confidence ?? 0) - (a.block.confidence ?? 0);
    if (Math.abs(confDiff) > 0.08) return confDiff;
    return b.w * b.h - a.w * a.h;
  });

  const deduped: PtBox[] = [];
  for (const cand of prioritySorted) {
    if (!deduped.some((k) => isHeavilyOverlapping(cand, k))) {
      deduped.push(cand);
    }
  }

  // 3. Segment rows on vertical barriers & column gutters, cluster into blocks, and sort via XY-cut reading order
  const segmented = segmentAndOrderPageTextItems<PtBox>(
    deduped.map((box) => ({
      x: box.x0,
      y: box.y0,
      width: box.w,
      height: box.h,
      text: box.text,
      angleDeg: box.angleDeg,
      data: box,
    })),
    {
      pageWidthPt: safeW,
      pageHeightPt: safeH,
      verticalLines,
    }
  );

  interface OrderedOcrLineBucket extends LineBucket {
    blockId: number;
  }

  const lineBuckets: OrderedOcrLineBucket[] = segmented.lines.map((ln) => {
    const items = ln.items.map((it) => it.data);
    return {
      blockId: ln.blockId,
      items,
      sumCy: ln.avgCy * items.length,
      sumH: ln.avgH * items.length,
      avgCy: ln.avgCy,
      avgH: ln.avgH,
    };
  });

  const lineMetrics: LineBoxMetric[] = [];
  const blockLineMetricsMap = new Map<number, { metrics: LineBoxMetric[]; globalToLocal: Map<number, number> }>();
  for (let idx = 0; idx < lineBuckets.length; idx++) {
    const bucket = lineBuckets[idx];
    const metric: LineBoxMetric = {
      avgY: bucket.avgCy,
      avgH: bucket.avgH,
      leftX: bucket.items[0].x0,
      endX: bucket.items[bucket.items.length - 1].x1,
    };
    lineMetrics.push(metric);
    let blkEntry = blockLineMetricsMap.get(bucket.blockId);
    if (!blkEntry) {
      blkEntry = { metrics: [], globalToLocal: new Map<number, number>() };
      blockLineMetricsMap.set(bucket.blockId, blkEntry);
    }
    blkEntry.globalToLocal.set(idx, blkEntry.metrics.length);
    blkEntry.metrics.push(metric);
  }

  const pageStepSamples: number[] = [];
  for (let k = 0; k < lineMetrics.length - 1; k++) {
    const step = lineMetrics[k + 1].avgY - lineMetrics[k].avgY;
    const refH = Math.max(lineMetrics[k].avgH, lineMetrics[k + 1].avgH, 1);
    if (step >= refH * 0.5 && step <= refH * 2.35) {
      pageStepSamples.push(step);
    }
  }
  pageStepSamples.sort((a, b) => a - b);
  const pageMedianStepPt =
    pageStepSamples.length > 0
      ? Number(pageStepSamples[Math.floor(pageStepSamples.length * 0.4)].toFixed(2))
      : null;

  const pageLefts = lineMetrics.map((m) => m.leftX).sort((a, b) => a - b);
  const pageRights = lineMetrics.map((m) => m.endX).sort((a, b) => a - b);
  const pageColLeftPt =
    pageLefts.length > 0 ? Number(pageLefts[Math.floor(pageLefts.length * 0.2)].toFixed(2)) : null;
  const pageColRightPt =
    pageRights.length > 0
      ? Number(pageRights[Math.min(pageRights.length - 1, Math.floor(pageRights.length * 0.85))].toFixed(2))
      : null;

  const layoutStats: OcrTextLayoutStats = {
    lineCount: lineBuckets.length,
    medianLineStepPt: pageMedianStepPt,
    colLeftMarginPt: pageColLeftPt,
    colRightMarginPt: pageColRightPt,
    paragraphBreakCount: 0,
    lineWrapJoinCount: 0,
    hyphenJoinCount: 0,
    suppressedSentenceBreaksCount: 0,
    breaksBySignal: {
      verticalGap: 0,
      indentOrMarginShift: 0,
      structuralTransition: 0,
    },
  };

  // 4. Emit strictly ordered, non-overlapping spans with natural spaces & line breaks
  const result: SelectableTextSpan[] = [];

  for (let lineIdx = 0; lineIdx < lineBuckets.length; lineIdx++) {
    const bucket = lineBuckets[lineIdx];
    const rawPrevBucket = lineIdx > 0 ? lineBuckets[lineIdx - 1] : null;
    const rawNextBucket = lineIdx + 1 < lineBuckets.length ? lineBuckets[lineIdx + 1] : null;
    const prevBucket =
      rawPrevBucket && rawPrevBucket.blockId === bucket.blockId ? rawPrevBucket : null;
    const nextBucketInBlock =
      rawNextBucket && rawNextBucket.blockId === bucket.blockId ? rawNextBucket : null;
    const nextBucket = rawNextBucket;

    const prevGap = prevBucket ? Math.max(0, bucket.avgCy - prevBucket.avgCy) : Infinity;
    const nextGap = nextBucketInBlock ? Math.max(0, nextBucketInBlock.avgCy - bucket.avgCy) : Infinity;
    const minVerticalStep = Math.min(prevGap, nextGap);
    const prevMidY = prevBucket ? (prevBucket.avgCy + bucket.avgCy) * 0.5 : -Infinity;
    const nextMidY = nextBucketInBlock ? (bucket.avgCy + nextBucketInBlock.avgCy) * 0.5 : Infinity;

    let prevEndPt = 0;
    let lastSpanRightPt = 0;
    let lastSpanTopPt = bucket.avgCy;
    let lineTextAccum = '';
    let lastEmittedSpan: SelectableTextSpan | null = null;
    let lastEmittedFontSizePt = 10;
    const lineSpans: SelectableTextSpan[] = [];

    for (let itemIdx = 0; itemIdx < bucket.items.length; itemIdx++) {
      const box = bucket.items[itemIdx];
      const nextBox = itemIdx + 1 < bucket.items.length ? bucket.items[itemIdx + 1] : null;

      const leftPt = itemIdx === 0 ? box.x0 : Math.max(box.x0, prevEndPt + 0.5);
      const remainingBoxW = box.x1 - leftPt;
      if (remainingBoxW < 2 && itemIdx > 0) {
        continue;
      }

      let fontSizePt = Math.max(4, box.h * 0.78);
      if (Number.isFinite(minVerticalStep) && minVerticalStep > 4) {
        fontSizePt = Math.max(4, Math.min(fontSizePt, minVerticalStep * 0.84));
      }

      let targetCy = box.cy;
      if (prevBucket && prevGap > 4) {
        targetCy = Math.max(targetCy, prevMidY + fontSizePt * 0.52);
      }
      if (nextBucketInBlock && nextGap > 4) {
        targetCy = Math.min(targetCy, nextMidY - fontSizePt * 0.52);
      }
      const topPt = Math.max(0, Math.min(safeH - fontSizePt, targetCy - fontSizePt * 0.5));

      let targetWPt = Math.max(2, remainingBoxW);
      if (nextBox) {
        const slotLimit =
          nextBox.x0 > leftPt + 2
            ? nextBox.x0 - leftPt - 0.5
            : Math.max(2, (leftPt + nextBox.x1) * 0.5 - leftPt);
        targetWPt = Math.max(2, Math.min(targetWPt, slotLimit));
      } else {
        targetWPt = Math.max(2, Math.min(targetWPt, safeW - leftPt));
      }

      const baseMeasured = measureTextWidthPt(box.text, fontSizePt);
      let scaleX = baseMeasured > 0.5 ? targetWPt / baseMeasured : 1;
      // Allow wide stretching (up to 12x) so wide-tracked lines never cut off before box end
      scaleX = Math.max(0.15, Math.min(12, scaleX));
      if (baseMeasured > 0.5 && baseMeasured * scaleX > targetWPt) {
        scaleX = Math.max(0.05, targetWPt / baseMeasured);
      }

      let renderStr = box.text;
      let emitSpaceSeparator = false;
      if (nextBox) {
        const endsWithAttachedHyphenOrOpen =
          /\S[-\u2010]$/.test(renderStr) || /[(\[{‘“/]$/.test(renderStr);
        const startsWithCloseOrPunct =
          /^[,.;:!?%)\]}’”]/.test(nextBox.text) || /^[-\u2010]\S/.test(nextBox.text);
        const needsSpace =
          !renderStr.endsWith(' ') &&
          !endsWithAttachedHyphenOrOpen &&
          !startsWithCloseOrPunct;
        if (needsSpace) {
          const withSpaceStr = `${renderStr} `;
          const withSpaceMeasured = measureTextWidthPt(withSpaceStr, fontSizePt);
          const maxSlotWithSpace = nextBox.x0 - leftPt - 0.25;
          if (
            withSpaceMeasured > 0.5 &&
            maxSlotWithSpace >= Math.max(3, fontSizePt * 0.35) &&
            targetWPt > 4
          ) {
            if (withSpaceMeasured * scaleX > maxSlotWithSpace) {
              scaleX = Math.max(0.05, Math.min(scaleX, maxSlotWithSpace / withSpaceMeasured));
            }
            renderStr = withSpaceStr;
          } else {
            emitSpaceSeparator = true;
          }
        }
      }

      const finalMeasured = measureTextWidthPt(renderStr, fontSizePt);
      const renderedW = Math.max(targetWPt, finalMeasured * scaleX);
      prevEndPt = leftPt + (finalMeasured > 0.5 ? finalMeasured * scaleX : targetWPt);
      lastSpanRightPt = Math.min(safeW, leftPt + renderedW);
      lastSpanTopPt = topPt;

      if (lineTextAccum.length === 0) {
        lineTextAccum = box.text;
      } else {
        const joinNoSpace =
          /\S[-\u2010]$/.test(lineTextAccum) ||
          /[(\[{‘“/]$/.test(lineTextAccum) ||
          /^[,.;:!?%)\]}’”]/.test(box.text) ||
          /^[-\u2010]\S/.test(box.text);
        lineTextAccum += (joinNoSpace ? '' : ' ') + box.text;
      }

      const spanObj: SelectableTextSpan = {
        key: `ocr-span-${pageNumber}-${box.block.id}-${lineIdx}-${itemIdx}`,
        str: renderStr,
        leftPct: (leftPt / safeW) * 100,
        topPct: (topPt / safeH) * 100,
        fontSizePt,
        scaleX,
        angleDeg: box.angleDeg,
        lineIdx,
        blockIdx: bucket.blockId,
      };
      lineSpans.push(spanObj);
      lastEmittedSpan = spanObj;
      lastEmittedFontSizePt = fontSizePt;

      if (emitSpaceSeparator) {
        lineSpans.push({
          key: `ocr-sp-${pageNumber}-${lineIdx}-${itemIdx}`,
          str: ' ',
          leftPct: Math.min(99.5, (lastSpanRightPt / safeW) * 100),
          topPct: Math.min(99.5, (lastSpanTopPt / safeH) * 100),
          fontSizePt: 1,
          scaleX: 1,
          angleDeg: 0,
          lineIdx,
          blockIdx: bucket.blockId,
          isSeparator: true,
        });
      }
    }

    // If a trailing item was skipped, clean up any orphan trailing space from the previous span
    while (lineSpans.length > 0 && lineSpans[lineSpans.length - 1].isSeparator) {
      lineSpans.pop();
    }
    if (lastEmittedSpan && lastEmittedSpan.str.endsWith(' ')) {
      lastEmittedSpan.str = lastEmittedSpan.str.slice(0, -1);
    }

    if (nextBucket && prevEndPt > 0 && lastEmittedSpan) {
      if (nextBucket.blockId !== bucket.blockId) {
        // Different segmented blocks / columns / table cells always get a hard line break
        layoutStats.paragraphBreakCount++;
        layoutStats.breaksBySignal.structuralTransition++;
        lineSpans.push({
          key: `ocr-eol-${pageNumber}-${lineIdx}`,
          str: '\n',
          leftPct: Math.min(99.5, (lastSpanRightPt / safeW) * 100),
          topPct: Math.min(99.5, (lastSpanTopPt / safeH) * 100),
          fontSizePt: 1,
          scaleX: 1,
          angleDeg: 0,
          lineIdx,
          blockIdx: bucket.blockId,
          isLineBreak: true,
          isSeparator: true,
        });
      } else {
        const nextLineText = nextBucket.items
          .map((it) => it.text.trim())
          .filter(Boolean)
          .join(' ');
        const curMetric = lineMetrics[lineIdx];
        const nextMetric = lineMetrics[lineIdx + 1];
        const blkMetricsEntry = blockLineMetricsMap.get(bucket.blockId);
        const localIdx = blkMetricsEntry?.globalToLocal.get(lineIdx) ?? -1;
        const localCtx =
          blkMetricsEntry && localIdx >= 0
            ? computeLocalLineContext(blkMetricsEntry.metrics, localIdx)
            : computeLocalLineContext(lineMetrics, lineIdx);
        const boundary = evaluateLineBoundary(
          {
            text: lineTextAccum,
            pageNumber,
            blockIdx: bucket.blockId,
            avgY: curMetric.avgY,
            avgH: curMetric.avgH,
            leftX: curMetric.leftX,
            endX: curMetric.endX,
            medianStep: localCtx.medianStep,
            colLeftX: localCtx.colLeftX,
            colRightX: localCtx.colRightX,
          },
          {
            text: nextLineText,
            pageNumber,
            blockIdx: nextBucket.blockId,
            avgY: nextMetric.avgY,
            avgH: nextMetric.avgH,
            leftX: nextMetric.leftX,
            endX: nextMetric.endX,
          }
        );

        if (boundary.mode === 'soft-hyphen-strip' && /[-\u2010]$/.test(lastEmittedSpan.str)) {
          const oldStr = lastEmittedSpan.str;
          const strippedStr = oldStr.slice(0, -1);
          if (strippedStr.length > 0) {
            const oldMeasured = measureTextWidthPt(oldStr, lastEmittedFontSizePt);
            const newMeasured = measureTextWidthPt(strippedStr, lastEmittedFontSizePt);
            if (oldMeasured > 0.5 && newMeasured > 0.5) {
              lastEmittedSpan.scaleX = Math.max(
                0.15,
                Math.min(12, (oldMeasured * lastEmittedSpan.scaleX) / newMeasured)
              );
            }
            lastEmittedSpan.str = strippedStr;
            lastEmittedSpan.joinNextCleanly = true;
            layoutStats.hyphenJoinCount++;
          }
        } else if (boundary.mode === 'attached-hyphen-join') {
          lastEmittedSpan.joinNextCleanly = true;
          layoutStats.hyphenJoinCount++;
        } else {
          const emitNewline = boundary.mode === 'newline';
          if (emitNewline) {
            layoutStats.paragraphBreakCount++;
            if (boundary.signal === 'vertical-gap') layoutStats.breaksBySignal.verticalGap++;
            else if (boundary.signal === 'indent-or-margin-shift')
              layoutStats.breaksBySignal.indentOrMarginShift++;
            else if (boundary.signal === 'structural-transition')
              layoutStats.breaksBySignal.structuralTransition++;
          } else {
            layoutStats.lineWrapJoinCount++;
            if (boundary.suppressedSentenceEnd) {
              layoutStats.suppressedSentenceBreaksCount++;
            }
          }
          lineSpans.push({
            key: `ocr-eol-${pageNumber}-${lineIdx}`,
            str: emitNewline ? '\n' : ' ',
            leftPct: Math.min(99.5, (lastSpanRightPt / safeW) * 100),
            topPct: Math.min(99.5, (lastSpanTopPt / safeH) * 100),
            fontSizePt: 1,
            scaleX: 1,
            angleDeg: 0,
            lineIdx,
            blockIdx: bucket.blockId,
            isLineBreak: emitNewline,
            isSeparator: true,
          });
        }
      }
    }

    for (const sp of lineSpans) {
      result.push(sp);
    }
  }

  return { ocrSpans: result, suppressedNativeKeys, layoutStats };
}

export function buildNormalizedOcrTextSpans(params: {
  blocks: OcrResultBlock[];
  pageNumber: number;
  pageWidthPt: number;
  pageHeightPt: number;
  nativeTextSpans: NativeSpanBounds[];
  measureTextWidthPt: (text: string, fontSizePt: number) => number;
  verticalLines?: VerticalBarrierLine[];
}): SelectableTextSpan[] {
  return buildNormalizedOcrTextLayout(params).ocrSpans;
}

export interface LineBoxMetric {
  avgY: number;
  avgH: number;
  leftX: number;
  endX: number;
}

export function computeLocalLineContext(
  lines: LineBoxMetric[],
  index: number
): { medianStep?: number; colLeftX?: number; colRightX?: number } {
  const cur = lines[index];
  const next = lines[index + 1];
  if (!cur || !next) return {};

  const lineH = Math.max(cur.avgH, next.avgH, 1);

  const localSteps: number[] = [];
  const pageSteps: number[] = [];
  const localStart = Math.max(0, index - 4);
  const localEnd = Math.min(lines.length - 2, index + 4);

  for (let k = 0; k < lines.length - 1; k++) {
    if (k === index) continue;
    const step = lines[k + 1].avgY - lines[k].avgY;
    const refH = Math.max(lines[k].avgH, lines[k + 1].avgH, 1);
    if (
      Math.abs(refH - lineH) <= lineH * 0.35 &&
      step >= lineH * 0.5 &&
      step <= lineH * 2.35
    ) {
      pageSteps.push(step);
      if (k >= localStart && k <= localEnd) {
        localSteps.push(step);
      }
    }
  }

  const chosenSteps = localSteps.length >= 2 ? localSteps : pageSteps;
  let medianStep: number | undefined;
  if (chosenSteps.length > 0) {
    chosenSteps.sort((a, b) => a - b);
    medianStep = chosenSteps[Math.floor(chosenSteps.length * 0.4)];
  }

  const unionMinX = Math.min(cur.leftX, next.leftX);
  const unionMaxX = Math.max(cur.endX, next.endX);
  const unionW = Math.max(1, unionMaxX - unionMinX);

  const leftXs: number[] = [];
  const endXs: number[] = [];
  const winStart = Math.max(0, index - 8);
  const winEnd = Math.min(lines.length - 1, index + 8);
  for (let k = winStart; k <= winEnd; k++) {
    const cand = lines[k];
    if (cand.avgH < lineH * 0.72 || cand.avgH > lineH * 1.38) continue;
    const ov = Math.min(unionMaxX, cand.endX) - Math.max(unionMinX, cand.leftX);
    const candW = Math.max(1, cand.endX - cand.leftX);
    const sharesMargin = Math.abs(cand.leftX - cur.leftX) <= lineH * 3;
    if (ov >= Math.min(unionW, candW) * 0.25 || sharesMargin) {
      leftXs.push(cand.leftX);
      endXs.push(cand.endX);
    }
  }

  let colLeftX: number | undefined;
  let colRightX: number | undefined;
  if (leftXs.length >= 2) {
    leftXs.sort((a, b) => a - b);
    endXs.sort((a, b) => a - b);
    colLeftX = leftXs[Math.floor(leftXs.length * 0.2)];
    colRightX = endXs[Math.min(endXs.length - 1, Math.floor(endXs.length * 0.85))];
  }

  return { medianStep, colLeftX, colRightX };
}

export interface NormalizedLineJoinInput {
  text: string;
  pageNumber?: number;
  blockIdx?: number;
  avgY?: number;
  avgH?: number;
  leftX?: number;
  endX?: number;
  medianStep?: number;
  colLeftX?: number;
  colRightX?: number;
  joinNextCleanly?: boolean;
}

export type LineJoinMode = 'soft-hyphen-strip' | 'attached-hyphen-join' | 'newline' | 'space';

export type ParagraphBreakSignal =
  | 'vertical-gap'
  | 'indent-or-margin-shift'
  | 'structural-transition'
  | 'fallback-no-layout';

export interface LineBoundaryResult {
  mode: LineJoinMode;
  signal?: ParagraphBreakSignal;
  suppressedSentenceEnd?: boolean;
}

const NEXT_LINE_STRUCTURAL_RE =
  /^(?:\d{1,3}[.)]\s|\(\d{1,3}\)\s|\[\d{1,3}\]\s|[A-Za-z][.)]\s|[•●○▪▫■□◆◇‣⁃\-–—*]\s|Article\s+\d+|Section\s+\d+|Chapter\s+\d+|Part\s+[IVX\d]+|\d+\.\d+\s)/i;

function isAllCapsHeading(lineText: string): boolean {
  return (
    lineText.length >= 3 &&
    lineText.length <= 72 &&
    !/[a-z]/.test(lineText) &&
    /[A-Z]{2,}/.test(lineText)
  );
}

export function evaluateLineBoundary(
  curLine: NormalizedLineJoinInput,
  nextLine: NormalizedLineJoinInput
): LineBoundaryResult {
  if (curLine.joinNextCleanly) {
    return { mode: 'attached-hyphen-join' };
  }
  if (
    curLine.blockIdx !== undefined &&
    nextLine.blockIdx !== undefined &&
    curLine.blockIdx !== nextLine.blockIdx
  ) {
    return { mode: 'newline', signal: 'structural-transition' };
  }

  const trimmedLine = curLine.text.trimEnd();
  const nextTrimmed = nextLine.text.trim();
  const nextFirstRaw = nextTrimmed.split(/\s+/)[0] ?? '';

  const samePage =
    curLine.pageNumber === undefined ||
    nextLine.pageNumber === undefined ||
    curLine.pageNumber === nextLine.pageNumber;

  const hasVerticalLayout =
    samePage &&
    typeof curLine.avgY === 'number' &&
    typeof nextLine.avgY === 'number' &&
    typeof curLine.avgH === 'number' &&
    typeof nextLine.avgH === 'number';

  let sameParagraphBand = true;
  if (hasVerticalLayout) {
    const lineGap = Math.max(0, nextLine.avgY! - curLine.avgY!);
    const lineHeightRef = Math.max(curLine.avgH!, nextLine.avgH!, 1);
    const stepCap =
      typeof curLine.medianStep === 'number' && curLine.medianStep > lineHeightRef * 0.45
        ? Math.max(lineHeightRef * 2.1, curLine.medianStep * 1.45)
        : lineHeightRef * 2.1;
    sameParagraphBand = lineGap <= stepCap;
  }

  const isSoftWordHyphenWrap =
    sameParagraphBand &&
    /(?:^|\s)[A-Za-z]{2,}[-\u2010]$/.test(trimmedLine) &&
    /^[a-z]/.test(nextFirstRaw);

  if (isSoftWordHyphenWrap) {
    return { mode: 'soft-hyphen-strip' };
  }

  const isAttachedHyphenJoin =
    sameParagraphBand &&
    /[A-Za-z0-9][-\u2010]$/.test(trimmedLine) &&
    !/[-\u2010]{2}$/.test(trimmedLine) &&
    /^[A-Za-z0-9]/.test(nextFirstRaw);

  if (isAttachedHyphenJoin) {
    return { mode: 'attached-hyphen-join' };
  }

  const endsWithSentencePunct = /[.?!]["'”’)\]]*$/.test(trimmedLine);
  const isStandaloneNumberDot = /^[(\[#]?\d+(?:[.,]\d+)*\.$/.test(trimmedLine);
  const endsWithDecimalOrNumberDot = /\d\.$/.test(trimmedLine);
  const nextContinuesSentenceOrNumber =
    /^[a-z,;:%°)\]]/.test(nextFirstRaw) ||
    (/^\d/.test(nextFirstRaw) && !/^\d+[.)](?:\s|$)/.test(nextTrimmed));

  const suppressFalseNumberBreak =
    sameParagraphBand &&
    ((isStandaloneNumberDot && nextFirstRaw.length > 0) ||
      (endsWithDecimalOrNumberDot && nextContinuesSentenceOrNumber));

  if (!endsWithSentencePunct || suppressFalseNumberBreak) {
    return { mode: 'space' };
  }

  if (!hasVerticalLayout) {
    // Plain text fallback without coordinates (or cross-page wrap without layout cues)
    if (!samePage) {
      const hasStructuralNext =
        NEXT_LINE_STRUCTURAL_RE.test(nextTrimmed) || isAllCapsHeading(nextTrimmed);
      return hasStructuralNext
        ? { mode: 'newline', signal: 'structural-transition' }
        : { mode: 'space', suppressedSentenceEnd: true };
    }
    return { mode: 'newline', signal: 'fallback-no-layout' };
  }

  const curY = curLine.avgY!;
  const nextY = nextLine.avgY!;
  const curH = curLine.avgH!;
  const nextH = nextLine.avgH!;
  const lineH = Math.max(curH, nextH, 1);
  const curStep = nextY - curY;

  // 1. Vertical gap increase vs page/surrounding median line spacing (or column wrap jump)
  let hasVerticalGap = false;
  if (curStep < -lineH * 0.6) {
    hasVerticalGap = true;
  } else if (typeof curLine.medianStep === 'number' && curLine.medianStep > lineH * 0.45) {
    hasVerticalGap =
      curStep >= curLine.medianStep * 1.24 &&
      curStep - curLine.medianStep >= Math.max(2.5, lineH * 0.2);
  } else {
    hasVerticalGap = curStep >= lineH * 1.65;
  }
  if (hasVerticalGap) {
    return { mode: 'newline', signal: 'vertical-gap' };
  }

  // 2. First-line horizontal indent / left-margin shift
  if (typeof curLine.leftX === 'number' && typeof nextLine.leftX === 'number') {
    const indentDelta = nextLine.leftX - curLine.leftX;
    const colLeft = curLine.colLeftX;
    const indentThresh = Math.max(7, lineH * 0.72);
    const hasPositiveIndent = indentDelta >= indentThresh;
    const hasIndentFromCol =
      typeof colLeft === 'number' &&
      curLine.leftX - colLeft < lineH * 0.45 &&
      nextLine.leftX - colLeft >= indentThresh;
    // Outdent only indicates a new block when nextLine shifts left past colLeft
    // (or when no column baseline exists); returning from an indented first line to colLeft
    // on a tight full-width line is normal paragraph wrapping.
    const hasOutdentPastCol =
      indentDelta <= -Math.max(8, lineH * 0.85) &&
      (typeof colLeft !== 'number' || nextLine.leftX < colLeft - lineH * 0.45);
    if (hasPositiveIndent || hasIndentFromCol || hasOutdentPastCol) {
      return { mode: 'newline', signal: 'indent-or-margin-shift' };
    }
  }

  // 3. Structural transition (heading, bracketed/numbered item, font-size change, short terminating line)
  const hasFontSizeShift = Math.abs(nextH - curH) >= Math.max(2.5, Math.min(curH, nextH) * 0.24);
  const curAllCaps = isAllCapsHeading(trimmedLine);
  const nextAllCaps = isAllCapsHeading(nextTrimmed);
  const hasStructuralItem =
    NEXT_LINE_STRUCTURAL_RE.test(nextTrimmed) ||
    (nextAllCaps && !curAllCaps) ||
    (curAllCaps && !nextAllCaps);

  let isShortTerminatingLine = false;
  if (
    typeof curLine.endX === 'number' &&
    typeof curLine.colRightX === 'number' &&
    typeof curLine.colLeftX === 'number'
  ) {
    const colLeft = Math.min(curLine.colLeftX, curLine.leftX ?? curLine.colLeftX);
    const colWidth = curLine.colRightX - colLeft;
    const curWidth = curLine.endX - (curLine.leftX ?? colLeft);
    const remainingRight = curLine.colRightX - curLine.endX;
    const estNextFirstWordW =
      typeof nextLine.endX === 'number' &&
      typeof nextLine.leftX === 'number' &&
      nextTrimmed.length > 0
        ? Math.max(1, nextLine.endX - nextLine.leftX) * (nextFirstRaw.length / nextTrimmed.length)
        : nextFirstRaw.length * lineH * 0.52;
    const curFillRatio = curWidth / Math.max(1, colWidth);

    if (
      colWidth >= lineH * 8 &&
      curFillRatio <= 0.8 &&
      remainingRight >= Math.max(estNextFirstWordW + lineH * 1.5, colWidth * 0.18)
    ) {
      isShortTerminatingLine = true;
    }
  }

  if (hasFontSizeShift || hasStructuralItem || isShortTerminatingLine) {
    return { mode: 'newline', signal: 'structural-transition' };
  }

  // Sentence-ending punctuation on a tightly spaced continuous paragraph line -> join with single space
  return { mode: 'space', suppressedSentenceEnd: true };
}

export function joinNormalizedOcrLines(lines: NormalizedLineJoinInput[]): string {
  const nonEmpty = lines
    .map((l) => ({
      ...l,
      text: l.text.replace(/[ \t]+/g, ' ').trim(),
    }))
    .filter((l) => l.text.length > 0);

  if (nonEmpty.length === 0) return '';

  const pageLinesMap = new Map<number, LineBoxMetric[]>();
  const metricIdxForLine = new Array<number>(nonEmpty.length).fill(-1);
  for (let i = 0; i < nonEmpty.length; i++) {
    const l = nonEmpty[i];
    if (
      typeof l.avgY === 'number' &&
      typeof l.avgH === 'number' &&
      typeof l.leftX === 'number' &&
      typeof l.endX === 'number'
    ) {
      const pNum = l.pageNumber ?? 1;
      const arr = pageLinesMap.get(pNum) ?? [];
      metricIdxForLine[i] = arr.length;
      arr.push({ avgY: l.avgY, avgH: l.avgH, leftX: l.leftX, endX: l.endX });
      pageLinesMap.set(pNum, arr);
    }
  }

  let out = nonEmpty[0].text;
  for (let i = 0; i < nonEmpty.length - 1; i++) {
    const cur = nonEmpty[i];
    const next = nonEmpty[i + 1];
    let curEnriched: NormalizedLineJoinInput = { ...cur };

    if (
      curEnriched.medianStep === undefined &&
      metricIdxForLine[i] >= 0 &&
      (cur.pageNumber ?? 1) === (next.pageNumber ?? 1)
    ) {
      const pMetrics = pageLinesMap.get(cur.pageNumber ?? 1);
      if (pMetrics) {
        const ctx = computeLocalLineContext(pMetrics, metricIdxForLine[i]);
        curEnriched = {
          ...curEnriched,
          medianStep: ctx.medianStep,
          colLeftX: curEnriched.colLeftX ?? ctx.colLeftX,
          colRightX: curEnriched.colRightX ?? ctx.colRightX,
        };
      }
    }

    const { mode } = evaluateLineBoundary(curEnriched, next);

    if (mode === 'soft-hyphen-strip') {
      out = out.replace(/[-\u2010]$/, '') + next.text;
    } else if (mode === 'attached-hyphen-join') {
      out += next.text;
    } else if (mode === 'newline') {
      out += `\n${next.text}`;
    } else {
      out += ` ${next.text}`;
    }
  }
  return out;
}

function getSelectedSpanSubstring(
  range: Range,
  span: HTMLElement
): { text: string; reachedSpanEnd: boolean } | null {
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
    const endCmp = range.comparePoint(span, childLen);
    if (endCmp > 0) {
      subRange.setEnd(range.endContainer, range.endOffset);
    }

    const text = subRange.toString();
    if (!text) return null;
    return { text, reachedSpanEnd: endCmp <= 0 };
  } catch {
    return null;
  }
}

/**
 * Extracts selected text from `.pdf-text-layer` DOM spans in reading order and runs
 * all lines through `joinNormalizedOcrLines` so browser `position: absolute` layout
 * never injects unintended PDF line-wrap breaks or double newlines.
 * Returns `null` when the selection does not belong to `.pdf-text-layer`.
 */
export function extractNormalizedTextLayerSelection(
  selection: Selection | null
): string | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return null;
  }

  const collectedLines: NormalizedLineJoinInput[] = [];
  let touchedTextLayer = false;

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

    interface LineAccum {
      key: string;
      pageNumber: number;
      blockIdx?: number;
      text: string;
      sawSpaceSep: boolean;
      joinNextCleanly: boolean;
      sumY: number;
      sumH: number;
      rectCount: number;
      minLeftX: number;
      maxEndX: number;
    }

    const lineAccums: LineAccum[] = [];
    let activeLine: LineAccum | null = null;
    const fullLineGeomMap = new Map<string, LineBoxMetric>();
    const pageLineListMap = new Map<number, Array<{ key: string; metric: LineBoxMetric }>>();

    for (const layer of layers) {
      const spans = layer.querySelectorAll('span');

      // First pass over all content spans in this layer so full-line left/right/vertical
      // bounds and page median line spacing stay accurate even on partial line selections.
      for (let i = 0; i < spans.length; i++) {
        const span = spans[i] as HTMLElement;
        if (!span.hasAttribute('data-text-span')) continue;
        const pageAttr =
          span.getAttribute('data-page-number') ||
          layer.closest('[data-page-number]')?.getAttribute('data-page-number') ||
          '1';
        const pageNumber = Number.parseInt(pageAttr, 10) || 1;
        const lineIdxAttr = span.getAttribute('data-line-idx');
        if (lineIdxAttr === null || lineIdxAttr === '') continue;

        const rect = span.getBoundingClientRect();
        if (rect.height <= 0 || rect.width <= 0) continue;

        const lKey = `${pageNumber}:idx:${lineIdxAttr}:${span.getAttribute('data-text-span') || 't'}`;
        const cy = rect.top + rect.height * 0.5;
        const existing = fullLineGeomMap.get(lKey);
        if (!existing) {
          const metric: LineBoxMetric = {
            avgY: cy,
            avgH: rect.height,
            leftX: rect.left,
            endX: rect.right,
          };
          fullLineGeomMap.set(lKey, metric);
          const arr = pageLineListMap.get(pageNumber) ?? [];
          arr.push({ key: lKey, metric });
          pageLineListMap.set(pageNumber, arr);
        } else {
          existing.leftX = Math.min(existing.leftX, rect.left);
          existing.endX = Math.max(existing.endX, rect.right);
          existing.avgY = (existing.avgY + cy) * 0.5;
          existing.avgH = Math.max(existing.avgH, rect.height);
        }
      }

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
          if (isSpaceSep && activeLine && activeLine.text.length > 0) {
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

        const piece = getSelectedSpanSubstring(range, span);
        if (!piece) continue;

        touchedTextLayer = true;

        const pageAttr =
          span.getAttribute('data-page-number') ||
          layer.closest('[data-page-number]')?.getAttribute('data-page-number') ||
          '1';
        const pageNumber = Number.parseInt(pageAttr, 10) || 1;
        const lineIdxAttr = span.getAttribute('data-line-idx');
        const blockIdxAttr = span.getAttribute('data-block-idx');
        const parsedBlockIdx =
          blockIdxAttr !== null && blockIdxAttr !== ''
            ? Number.parseInt(blockIdxAttr, 10)
            : undefined;
        const blockIdx =
          parsedBlockIdx !== undefined && Number.isFinite(parsedBlockIdx)
            ? parsedBlockIdx
            : undefined;

        const rect = span.getBoundingClientRect();
        const spanCy = rect.height > 0 ? rect.top + rect.height * 0.5 : 0;
        const spanH = rect.height > 0 ? rect.height : 12;

        let lineKey: string;
        if (lineIdxAttr !== null && lineIdxAttr !== '') {
          lineKey = `${pageNumber}:idx:${lineIdxAttr}:${span.getAttribute('data-text-span') || 't'}`;
        } else if (
          activeLine &&
          activeLine.pageNumber === pageNumber &&
          activeLine.blockIdx === blockIdx &&
          activeLine.rectCount > 0 &&
          Math.abs(spanCy - activeLine.sumY / activeLine.rectCount) <=
            Math.max(spanH, activeLine.sumH / activeLine.rectCount) * 0.55
        ) {
          lineKey = activeLine.key;
        } else {
          lineKey = `${pageNumber}:y:${Math.round(spanCy)}`;
        }

        if (!activeLine || activeLine.key !== lineKey) {
          activeLine = {
            key: lineKey,
            pageNumber,
            blockIdx,
            text: '',
            sawSpaceSep: false,
            joinNextCleanly: false,
            sumY: 0,
            sumH: 0,
            rectCount: 0,
            minLeftX: Infinity,
            maxEndX: -Infinity,
          };
          lineAccums.push(activeLine);
        }

        if (activeLine.text.length > 0) {
          const needsSpace =
            activeLine.sawSpaceSep &&
            !/\s$/.test(activeLine.text) &&
            !/^\s/.test(piece.text) &&
            !/\S[-\u2010]$/.test(activeLine.text) &&
            !/^[,.;:!?%)\]}’”]/.test(piece.text);
          if (needsSpace) {
            activeLine.text += ' ';
          }
        }
        activeLine.text += piece.text;
        activeLine.sawSpaceSep = false;
        activeLine.joinNextCleanly =
          piece.reachedSpanEnd && span.getAttribute('data-join-next') === 'clean';

        if (rect.height > 0) {
          activeLine.sumY += spanCy;
          activeLine.sumH += spanH;
          activeLine.rectCount += 1;
          activeLine.minLeftX = Math.min(activeLine.minLeftX, rect.left);
          activeLine.maxEndX = Math.max(activeLine.maxEndX, rect.right);
        }
      }
    }

    const fullContextByKey = new Map<
      string,
      { medianStep?: number; colLeftX?: number; colRightX?: number }
    >();
    for (const [, entries] of pageLineListMap) {
      entries.sort((a, b) => a.metric.avgY - b.metric.avgY);
      const metricsOnly = entries.map((e) => e.metric);
      for (let idx = 0; idx < entries.length; idx++) {
        fullContextByKey.set(entries[idx].key, computeLocalLineContext(metricsOnly, idx));
      }
    }

    for (const acc of lineAccums) {
      if (acc.text.trim().length === 0) continue;
      const fullGeom = fullLineGeomMap.get(acc.key);
      const fullCtx = fullContextByKey.get(acc.key);
      collectedLines.push({
        text: acc.text,
        pageNumber: acc.pageNumber,
        blockIdx: acc.blockIdx,
        avgY: fullGeom ? fullGeom.avgY : acc.rectCount > 0 ? acc.sumY / acc.rectCount : undefined,
        avgH: fullGeom ? fullGeom.avgH : acc.rectCount > 0 ? acc.sumH / acc.rectCount : undefined,
        leftX: fullGeom
          ? fullGeom.leftX
          : Number.isFinite(acc.minLeftX)
          ? acc.minLeftX
          : undefined,
        endX: fullGeom ? fullGeom.endX : acc.maxEndX > -Infinity ? acc.maxEndX : undefined,
        medianStep: fullCtx?.medianStep,
        colLeftX: fullCtx?.colLeftX,
        colRightX: fullCtx?.colRightX,
        joinNextCleanly: acc.joinNextCleanly,
      });
    }
  }

  if (!touchedTextLayer) return null;
  return joinNormalizedOcrLines(collectedLines);
}

function escapeClipboardHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Generates clean, unstyled `text/html` using `<br>` line breaks (no `<p>` margins,
 * no borders, and no positioned CSS) so Google Docs and LibreOffice paste cleanly
 * without span outlines or blank-line gaps.
 */
export function buildCleanClipboardHtml(plainText: string): string {
  const htmlBody = plainText
    .split(/\r?\n/)
    .map((line) => escapeClipboardHtml(line))
    .join('<br>');
  return `<!DOCTYPE html><html><body><!--StartFragment--><span>${htmlBody}</span><!--EndFragment--></body></html>`;
}

export async function writeCleanClipboardPayload(plainText: string): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.clipboard) return;
  const htmlText = buildCleanClipboardHtml(plainText);
  try {
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard.write) {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/plain': new Blob([plainText], { type: 'text/plain' }),
          'text/html': new Blob([htmlText], { type: 'text/html' }),
        }),
      ]);
      return;
    }
  } catch {
    // Fallback to plain text write below
  }
  try {
    await navigator.clipboard.writeText(plainText);
  } catch {
    // Ignore clipboard write failure in restricted contexts
  }
}
