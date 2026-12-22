import {
  concatTransformationMatrix,
  degrees,
  drawObject,
  PDFDocument,
  PDFName,
  PDFNumber,
  popGraphicsState,
  pushGraphicsState,
} from 'pdf-lib';
import type { PDFPageProxy } from 'pdfjs-dist';
import type {
  OcrResultBlock,
  OcrSpeedMode,
  PdfAnnotation,
  ScanColorMode,
  SkewEstimateResult,
  SkewLineCandidate,
} from '../types/pdf';

export interface OcrTierConfig {
  mode: OcrSpeedMode;
  label: string;
  shortLabel: string;
  targetDpi: number;
  maxDimPx: number;
  detMaxSide: number;
  detThresh: number;
  minBoxScore: number;
  maxRecW: number;
  recWidthScale: number;
  recBatchSize: number;
  recQuantStep: number;
  batchWidthSlackRatio: number;
  minBoxWidthPx?: number;
  minBoxHeightPx?: number;
  fastSpacingAnalysis: boolean;
}

export const OCR_SPEED_TIERS: Record<OcrSpeedMode, OcrTierConfig> = {
  fast: {
    mode: 'fast',
    label: 'Fast',
    shortLabel: 'Fast',
    targetDpi: 120,
    maxDimPx: 1360,
    detMaxSide: 640,
    detThresh: 0.27,
    minBoxScore: 0.45,
    maxRecW: 640,
    recWidthScale: 0.58,
    recBatchSize: 10,
    recQuantStep: 32,
    batchWidthSlackRatio: 0.35,
    minBoxWidthPx: 8,
    minBoxHeightPx: 6,
    fastSpacingAnalysis: true,
  },
  accurate: {
    mode: 'accurate',
    label: 'Accurate',
    shortLabel: 'Accurate',
    targetDpi: 240,
    maxDimPx: 2800,
    detMaxSide: 1280,
    detThresh: 0.24,
    minBoxScore: 0.40,
    maxRecW: 3200,
    recWidthScale: 1.0,
    recBatchSize: 4,
    recQuantStep: 8,
    batchWidthSlackRatio: 0.28,
    fastSpacingAnalysis: false,
  },
};

export function getOcrTierConfig(mode: OcrSpeedMode | string | undefined): OcrTierConfig {
  if (mode === 'fast') return OCR_SPEED_TIERS.fast;
  return OCR_SPEED_TIERS.accurate;
}

export const SKEW_DEADBAND_DEG = 0.08;
export const SKEW_MILD_MAX_DEG = 1.2;
export const SKEW_MAX_RANGE_DEG = 20;

export function classifySkewAngle(angleDeg: number): 'none' | 'mild' | 'significant' {
  const abs = Math.abs(angleDeg);
  if (abs < SKEW_DEADBAND_DEG) return 'none';
  if (abs <= SKEW_MILD_MAX_DEG) return 'mild';
  return 'significant';
}

export function buildSkewNotice(skew: SkewEstimateResult): string {
  if (skew.classification === 'mild') {
    return 'Minor skew straightened (may not be noticeable)';
  }
  const absDeg = Math.abs(skew.angleDeg).toFixed(1);
  const srcLabel =
    skew.source === 'text-geometry' ? 'text box geometry' : 'detected lines';
  return `Straightened ${absDeg}° skew (via ${srcLabel})`;
}

export const SCAN_PAGE_LOW_TEXT_MAX_CHARS = 80;
export const SCAN_DOC_AVG_MAX_CHARS = 100;

export interface PdfScanAssessment {
  numPages: number;
  totalChars: number;
  avgCharsPerPage: number;
  lowTextPageCount: number;
  isScannedOrLowText: boolean;
}

export function classifyExtractedTextPagesAsScan(
  charCountsPerPage: number[]
): PdfScanAssessment {
  const numPages = charCountsPerPage.length;
  if (numPages === 0) {
    return {
      numPages: 0,
      totalChars: 0,
      avgCharsPerPage: 0,
      lowTextPageCount: 0,
      isScannedOrLowText: false,
    };
  }
  const totalChars = charCountsPerPage.reduce((sum, n) => sum + Math.max(0, n), 0);
  const avgCharsPerPage = totalChars / numPages;
  const lowTextPageCount = charCountsPerPage.filter(
    (n) => n < SCAN_PAGE_LOW_TEXT_MAX_CHARS
  ).length;
  const isScannedOrLowText =
    avgCharsPerPage < SCAN_DOC_AVG_MAX_CHARS &&
    lowTextPageCount >= Math.ceil(numPages * 0.5);
  return {
    numPages,
    totalChars,
    avgCharsPerPage,
    lowTextPageCount,
    isScannedOrLowText,
  };
}

interface WeightedAngleSample {
  angleDeg: number;
  weight: number;
  confidence: number;
}

function computeWeightedAngleConsensus(
  samples: WeightedAngleSample[],
  inlierTolDeg = 1.0
): {
  angleDeg: number;
  rawAngleDeg: number;
  medianAngleDeg: number;
  confidence: number;
  inlierWeightRatio: number;
  usedCount: number;
} | null {
  if (samples.length === 0) return null;

  const sorted = [...samples].sort((a, b) => a.angleDeg - b.angleDeg);
  const totalWeight = sorted.reduce((s, x) => s + x.weight, 0);
  if (totalWeight <= 0) return null;

  const rawWeightedSum = sorted.reduce((s, x) => s + x.angleDeg * x.weight, 0);
  const rawAngleDeg = Number(
    Math.max(-SKEW_MAX_RANGE_DEG, Math.min(SKEW_MAX_RANGE_DEG, rawWeightedSum / totalWeight)).toFixed(4)
  );

  let accum = 0;
  let medianAngle = sorted[0].angleDeg;
  for (const s of sorted) {
    accum += s.weight;
    if (accum >= totalWeight * 0.5) {
      medianAngle = s.angleDeg;
      break;
    }
  }
  const medianAngleDeg = Number(
    Math.max(-SKEW_MAX_RANGE_DEG, Math.min(SKEW_MAX_RANGE_DEG, medianAngle)).toFixed(4)
  );

  const inliers = sorted.filter((s) => Math.abs(s.angleDeg - medianAngle) <= inlierTolDeg);
  const inlierWeight = inliers.reduce((s, x) => s + x.weight, 0);
  if (inliers.length === 0 || inlierWeight <= 0) return null;

  const weightedAngleSum = inliers.reduce((s, x) => s + x.angleDeg * x.weight, 0);
  const weightedConfSum = inliers.reduce((s, x) => s + x.confidence * x.weight, 0);
  const meanAngle = Math.max(
    -SKEW_MAX_RANGE_DEG,
    Math.min(SKEW_MAX_RANGE_DEG, weightedAngleSum / inlierWeight)
  );

  return {
    angleDeg: Number(meanAngle.toFixed(4)),
    rawAngleDeg,
    medianAngleDeg,
    confidence: Number(Math.max(0, Math.min(1, weightedConfSum / inlierWeight)).toFixed(4)),
    inlierWeightRatio: inlierWeight / totalWeight,
    usedCount: inliers.length,
  };
}

/**
 * Estimates page skew primarily from detected line candidates (length & confidence weighted).
 * Returns `isSparseLines: true` when lines are missing, too short, or inconsistent so callers
 * can fall back to fast DBNet text-box geometry.
 */
export function estimateSkewFromLines(lines: SkewLineCandidate[]): SkewEstimateResult {
  const valid = lines.filter(
    (l) =>
      Number.isFinite(l.angleDeg) &&
      Math.abs(l.angleDeg) <= SKEW_MAX_RANGE_DEG &&
      Number.isFinite(l.lengthPt) &&
      l.lengthPt >= 26 &&
      Number.isFinite(l.confidence) &&
      l.confidence >= 0.45
  );

  if (valid.length === 0) {
    return {
      angleDeg: 0,
      absAngleDeg: 0,
      rawDetectedAngleDeg: null,
      medianLineAngleDeg: null,
      confidence: 0,
      source: 'none',
      classification: 'none',
      isSparseLines: true,
      lineCountUsed: 0,
      ocrBlockCountUsed: 0,
    };
  }

  const weightedSamples: WeightedAngleSample[] = valid.map((l) => ({
    angleDeg: l.angleDeg,
    confidence: Math.max(0, Math.min(1, l.confidence)),
    weight:
      l.lengthPt *
      Math.max(0.25, Math.min(1, l.confidence)) *
      (l.orientation === 'h' ? 1.15 : 0.9),
  }));

  const totalWeightedLen = valid.reduce((s, l) => s + l.lengthPt * l.confidence, 0);
  const consensus = computeWeightedAngleConsensus(weightedSamples, 0.9);

  if (!consensus || consensus.inlierWeightRatio < 0.55) {
    return {
      angleDeg: 0,
      absAngleDeg: 0,
      rawDetectedAngleDeg: consensus?.rawAngleDeg ?? null,
      medianLineAngleDeg: consensus?.medianAngleDeg ?? null,
      confidence: 0,
      source: 'none',
      classification: 'none',
      isSparseLines: true,
      lineCountUsed: valid.length,
      ocrBlockCountUsed: 0,
    };
  }

  // Only treat line evidence as self-sufficient (skipping DBNet text fallback)
  // when there are multiple consistent lines with substantial total span.
  const hasStrongMultiLineConsensus =
    (consensus.usedCount >= 3 &&
      totalWeightedLen >= 180 &&
      consensus.inlierWeightRatio >= 0.6 &&
      consensus.confidence >= 0.6) ||
    (consensus.usedCount >= 2 &&
      totalWeightedLen >= 260 &&
      consensus.inlierWeightRatio >= 0.7 &&
      consensus.confidence >= 0.7);

  return {
    angleDeg: consensus.angleDeg,
    absAngleDeg: Number(Math.abs(consensus.angleDeg).toFixed(4)),
    rawDetectedAngleDeg: consensus.rawAngleDeg,
    medianLineAngleDeg: consensus.medianAngleDeg,
    confidence: consensus.confidence,
    source: 'lines',
    classification: classifySkewAngle(consensus.angleDeg),
    isSparseLines: !hasStrongMultiLineConsensus,
    lineCountUsed: consensus.usedCount,
    ocrBlockCountUsed: 0,
  };
}

interface NormalizedBoxGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
  confidence: number;
  angleDeg?: number;
  elongation?: number;
  textLen?: number;
}

function estimateSkewFromBoxGeometry(
  boxes: NormalizedBoxGeometry[],
  pageWidthPt: number,
  pageHeightPt: number,
  source: 'text-geometry'
): SkewEstimateResult {
  const wideSamples: WeightedAngleSample[] = [];
  const blockCenters: Array<{
    cxPt: number;
    cyPt: number;
    wPt: number;
    hPt: number;
    conf: number;
  }> = [];

  for (const b of boxes) {
    const wPt = Math.max(1, b.width * pageWidthPt);
    const hPt = Math.max(1, b.height * pageHeightPt);
    const conf = typeof b.confidence === 'number' && Number.isFinite(b.confidence) ? b.confidence : 0.6;
    if (conf < 0.3) continue;
    if (typeof b.textLen === 'number' && b.textLen <= 0) continue;

    blockCenters.push({
      cxPt: (b.x + b.width * 0.5) * pageWidthPt,
      cyPt: (b.y + b.height * 0.5) * pageHeightPt,
      wPt,
      hPt,
      conf,
    });

    const aspectRatio = wPt / Math.max(1, hPt);
    const minWidePt = Math.max(36, hPt * 2.6);
    const hasSufficientSpan =
      typeof b.textLen === 'number'
        ? b.textLen >= 6 && aspectRatio >= 2.2
        : aspectRatio >= 2.5 && (typeof b.elongation !== 'number' || b.elongation >= 4.0);
    if (
      typeof b.angleDeg === 'number' &&
      Number.isFinite(b.angleDeg) &&
      Math.abs(b.angleDeg) <= SKEW_MAX_RANGE_DEG &&
      wPt >= minWidePt &&
      hasSufficientSpan
    ) {
      const lengthFactor =
        typeof b.textLen === 'number'
          ? Math.min(5.0, Math.pow(Math.max(1, b.textLen) / 8, 0.85))
          : Math.min(6.0, Math.pow(wPt / 48, 0.85));
      const aspectFactor = Math.min(3.5, Math.sqrt(Math.max(1, aspectRatio) / 3));
      const spanBoost = Math.max(0.5, lengthFactor * aspectFactor);
      const widthScore = Math.pow(wPt / 48, 1.45) * 48;
      wideSamples.push({
        angleDeg: b.angleDeg,
        confidence: conf,
        weight: widthScore * Math.max(0.25, conf) * spanBoost,
      });
    }
  }

  // Fallback pairwise neighbor slopes if text boxes are mostly narrow words
  if (wideSamples.length < 2 && blockCenters.length >= 2) {
    const maxSlopeRad = (SKEW_MAX_RANGE_DEG * Math.PI) / 180;
    for (let i = 0; i < blockCenters.length; i++) {
      const a = blockCenters[i];
      for (let j = i + 1; j < blockCenters.length; j++) {
        const b = blockCenters[j];
        const dx = b.cxPt - a.cxPt;
        const dy = b.cyPt - a.cyPt;
        const absDx = Math.abs(dx);
        if (absDx < 45) continue;
        if (Math.abs(a.hPt - b.hPt) > Math.max(a.hPt, b.hPt) * 0.45) continue;
        const rad = Math.atan2(dx >= 0 ? dy : -dy, absDx);
        if (Math.abs(rad) > maxSlopeRad) continue;
        wideSamples.push({
          angleDeg: (rad * 180) / Math.PI,
          confidence: Math.min(a.conf, b.conf),
          weight: Math.min(260, absDx) * Math.max(0.25, Math.min(a.conf, b.conf)) * 0.35,
        });
      }
    }
  }

  // Fallback for sparse pages with short text boxes that fell below preferred wide-box thresholds
  if (wideSamples.length === 0) {
    for (const b of boxes) {
      const wPt = Math.max(1, b.width * pageWidthPt);
      const hPt = Math.max(1, b.height * pageHeightPt);
      const conf = typeof b.confidence === 'number' && Number.isFinite(b.confidence) ? b.confidence : 0.6;
      if (typeof b.textLen === 'number' && b.textLen <= 0) continue;
      const aspectRatio = wPt / Math.max(1, hPt);
      const elong = b.elongation ?? aspectRatio;
      if (
        conf >= 0.35 &&
        wPt >= 16 &&
        (aspectRatio >= 1.45 || elong >= 1.45) &&
        typeof b.angleDeg === 'number' &&
        Number.isFinite(b.angleDeg) &&
        Math.abs(b.angleDeg) <= SKEW_MAX_RANGE_DEG
      ) {
        const widthScore = Math.pow(wPt / 32, 1.35) * 32;
        const aspectBoost = Math.min(2.5, Math.sqrt(Math.max(1, aspectRatio) / 2));
        wideSamples.push({
          angleDeg: b.angleDeg,
          confidence: conf,
          weight: widthScore * Math.max(0.25, conf) * aspectBoost,
        });
      }
    }
  }

  const consensus = computeWeightedAngleConsensus(wideSamples, 1.25);
  if (!consensus || consensus.usedCount === 0) {
    return {
      angleDeg: 0,
      absAngleDeg: 0,
      rawDetectedAngleDeg: null,
      medianLineAngleDeg: null,
      confidence: 0,
      source: 'none',
      classification: 'none',
      isSparseLines: true,
      lineCountUsed: 0,
      ocrBlockCountUsed: 0,
    };
  }

  return {
    angleDeg: consensus.angleDeg,
    absAngleDeg: Number(Math.abs(consensus.angleDeg).toFixed(4)),
    rawDetectedAngleDeg: consensus.rawAngleDeg,
    medianLineAngleDeg: consensus.medianAngleDeg,
    confidence: consensus.confidence,
    source,
    classification: classifySkewAngle(consensus.angleDeg),
    isSparseLines: true,
    lineCountUsed: 0,
    ocrBlockCountUsed: consensus.usedCount,
  };
}

/**
 * Fast DBNet text-box geometry skew estimation (zero CRNN recognition passes).
 */
export function estimateSkewFromDetectedBoxes(
  boxes: Array<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    score: number;
    angleDeg: number;
    elongation?: number;
  }>,
  imgWidthPx: number,
  imgHeightPx: number,
  pageWidthPt = 612,
  pageHeightPt = 792
): SkewEstimateResult {
  const safeW = Math.max(1, imgWidthPx);
  const safeH = Math.max(1, imgHeightPx);
  const normalized: NormalizedBoxGeometry[] = boxes.map((b) => ({
    x: b.x0 / safeW,
    y: b.y0 / safeH,
    width: Math.max(0, b.x1 - b.x0) / safeW,
    height: Math.max(0, b.y1 - b.y0) / safeH,
    confidence: b.score,
    angleDeg: b.angleDeg,
    elongation: b.elongation,
  }));
  return estimateSkewFromBoxGeometry(normalized, pageWidthPt, pageHeightPt, 'text-geometry');
}

/**
 * Estimates page skew from OCR text blocks (wide component PCA angles + pairwise baseline slopes).
 */
export function estimateSkewFromOcrBlocks(
  blocks: OcrResultBlock[],
  pageWidthPt = 612,
  pageHeightPt = 792
): SkewEstimateResult {
  const normalized: NormalizedBoxGeometry[] = blocks.map((b) => ({
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    confidence: typeof b.confidence === 'number' && Number.isFinite(b.confidence) ? b.confidence : 0.6,
    angleDeg: b.angleDeg,
    textLen: (b.text || '').trim().length,
  }));
  return estimateSkewFromBoxGeometry(normalized, pageWidthPt, pageHeightPt, 'text-geometry');
}

/**
 * Rotates a normalized (0..1) point around the page center (0.5, 0.5) in screen coords
 * matching HTML5 canvas `ctx.translate(W/2, H/2); ctx.rotate(deg * PI / 180)`.
 */
export function rotateNormalizedPoint(
  xNorm: number,
  yNorm: number,
  pageWidthPt: number,
  pageHeightPt: number,
  correctionDeg: number
): { x: number; y: number } {
  const rad = (correctionDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const w = Math.max(1, pageWidthPt);
  const h = Math.max(1, pageHeightPt);
  const dx = xNorm * w - w * 0.5;
  const dy = yNorm * h - h * 0.5;
  const rx = dx * cos - dy * sin + w * 0.5;
  const ry = dx * sin + dy * cos + h * 0.5;
  return {
    x: Number((rx / w).toFixed(6)),
    y: Number((ry / h).toFixed(6)),
  };
}

/**
 * Transforms user annotations on `pageNumber` around the page center by `correctionDeg`
 * so overlays track straightened scan ink.
 */
export function transformAnnotationsForArbitraryRotation(
  annotations: PdfAnnotation[],
  pageNumber: number,
  pageWidthPt: number,
  pageHeightPt: number,
  correctionDeg: number
): PdfAnnotation[] {
  if (Math.abs(correctionDeg) < 0.01) return annotations;
  return annotations.map((annot) => {
    if (annot.pageNumber !== pageNumber) return annot;

    if (
      (annot.type === 'line' || annot.type === 'arrow' || annot.type === 'distance') &&
      typeof annot.x2 === 'number' &&
      typeof annot.y2 === 'number'
    ) {
      const p1 = rotateNormalizedPoint(annot.x, annot.y, pageWidthPt, pageHeightPt, correctionDeg);
      const p2 = rotateNormalizedPoint(
        annot.x2,
        annot.y2,
        pageWidthPt,
        pageHeightPt,
        correctionDeg
      );
      return {
        ...annot,
        x: p1.x,
        y: p1.y,
        x2: p2.x,
        y2: p2.y,
        width: Math.abs(p2.x - p1.x),
        height: Math.abs(p2.y - p1.y),
      };
    }

    if (annot.type === 'ink' && annot.inkPaths) {
      const nextPaths = annot.inkPaths.map((path) =>
        path.map((pt) =>
          rotateNormalizedPoint(pt.x, pt.y, pageWidthPt, pageHeightPt, correctionDeg)
        )
      );
      let minX = 1;
      let minY = 1;
      let maxX = 0;
      let maxY = 0;
      nextPaths.forEach((p) =>
        p.forEach((pt) => {
          if (pt.x < minX) minX = pt.x;
          if (pt.y < minY) minY = pt.y;
          if (pt.x > maxX) maxX = pt.x;
          if (pt.y > maxY) maxY = pt.y;
        })
      );
      return {
        ...annot,
        inkPaths: nextPaths,
        x: minX,
        y: minY,
        width: Math.max(0.004, maxX - minX),
        height: Math.max(0.004, maxY - minY),
      };
    }

    const cx = annot.x + annot.width * 0.5;
    const cy = annot.y + annot.height * 0.5;
    const rotatedCenter = rotateNormalizedPoint(cx, cy, pageWidthPt, pageHeightPt, correctionDeg);
    const nextAnnot: PdfAnnotation = {
      ...annot,
      x: Number((rotatedCenter.x - annot.width * 0.5).toFixed(6)),
      y: Number((rotatedCenter.y - annot.height * 0.5).toFixed(6)),
    };

    if (typeof annot.pointerX === 'number' && typeof annot.pointerY === 'number') {
      const rp = rotateNormalizedPoint(
        annot.pointerX,
        annot.pointerY,
        pageWidthPt,
        pageHeightPt,
        correctionDeg
      );
      nextAnnot.pointerX = rp.x;
      nextAnnot.pointerY = rp.y;
    }

    if (annot.rects) {
      nextAnnot.rects = annot.rects.map((r) => {
        const rc = rotateNormalizedPoint(
          r.x + r.width * 0.5,
          r.y + r.height * 0.5,
          pageWidthPt,
          pageHeightPt,
          correctionDeg
        );
        return {
          ...r,
          x: Number((rc.x - r.width * 0.5).toFixed(6)),
          y: Number((rc.y - r.height * 0.5).toFixed(6)),
        };
      });
    }

    return nextAnnot;
  });
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const denom = edge1 - edge0;
  if (denom === 0) return x < edge0 ? 0 : 1;
  const t = Math.max(0, Math.min(1, (x - edge0) / denom));
  return t * t * (3 - 2 * t);
}

function histogramPercentile(hist: Int32Array, total: number, pct: number): number {
  if (total <= 0) return 255;
  const target = Math.max(1, Math.min(total, Math.ceil(total * pct)));
  let accum = 0;
  for (let i = 0; i < 256; i++) {
    accum += hist[i];
    if (accum >= target) return i;
  }
  return 255;
}

/**
 * Applies color-safe, anti-aliasing-preserving scan cleanup directly on a rendered page canvas.
 * Uses smooth curves (zero hard binary thresholds) so glyph edges, colored ink, stamps,
 * and embedded photos remain crisp and faithful.
 */
export function applyScanColorCorrection(
  canvas: HTMLCanvasElement,
  mode: ScanColorMode
): { applied: boolean; reason?: string } {
  if (mode === 'none') {
    return { applied: false };
  }
  const width = canvas.width;
  const height = canvas.height;
  if (width <= 0 || height <= 0) {
    return { applied: false, reason: 'empty-canvas' };
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { applied: false, reason: 'no-context' };
  }

  const imgData = ctx.getImageData(0, 0, width, height);
  const data = imgData.data;

  // Sample inner 86% of the page so deskew corner fills do not distort paper estimation.
  const useInnerMargin = width >= 48 && height >= 48;
  const startX = useInnerMargin ? Math.floor(width * 0.07) : 0;
  const endX = useInnerMargin ? Math.ceil(width * 0.93) : width;
  const startY = useInnerMargin ? Math.floor(height * 0.07) : 0;
  const endY = useInnerMargin ? Math.ceil(height * 0.93) : height;
  const sampleW = Math.max(1, endX - startX);
  const sampleH = Math.max(1, endY - startY);
  const stride = Math.max(1, Math.floor(Math.sqrt((sampleW * sampleH) / 25000)));

  // 16x16x16 quantized RGB histogram to locate the dominant flat paper background cluster.
  const binCounts = new Int32Array(4096);
  const binSumR = new Float64Array(4096);
  const binSumG = new Float64Array(4096);
  const binSumB = new Float64Array(4096);
  const lumaHist = new Int32Array(256);
  const neutralDarkLumaHist = new Int32Array(256);

  let totalSamples = 0;
  let darkPixels = 0;
  let tintedDarkPixels = 0;
  let neutralDarkPixels = 0;

  for (let y = startY; y < endY; y += stride) {
    const rowOff = y * width;
    for (let x = startX; x < endX; x += stride) {
      const idx = (rowOff + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const gray = 0.299 * r + 0.587 * g + 0.114 * b;
      const lBin = gray < 0 ? 0 : gray > 255 ? 255 : Math.round(gray);
      lumaHist[lBin]++;

      const maxC = r >= g ? (r >= b ? r : b) : g >= b ? g : b;
      const minC = r <= g ? (r <= b ? r : b) : g <= b ? g : b;
      const chroma = maxC - minC;
      if (gray < 140) {
        darkPixels++;
        const sat = chroma / Math.max(maxC, 72);
        if (chroma < 28 && sat < 0.3) {
          neutralDarkLumaHist[lBin]++;
          neutralDarkPixels++;
          if (chroma >= 10) {
            tintedDarkPixels++;
          }
        }
      }

      const bIdx = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      binCounts[bIdx]++;
      binSumR[bIdx] += r;
      binSumG[bIdx] += g;
      binSumB[bIdx] += b;
      totalSamples++;
    }
  }

  if (totalSamples === 0) {
    return { applied: false, reason: 'no-samples' };
  }

  // Locate dominant bright/paper color bin (luma >= 115), falling back to global peak bin.
  let peakBin = -1;
  let peakCount = -1;
  let fallbackPeakBin = 0;
  let fallbackPeakCount = -1;
  for (let i = 0; i < 4096; i++) {
    const c = binCounts[i];
    if (c <= 0) continue;
    if (c > fallbackPeakCount) {
      fallbackPeakCount = c;
      fallbackPeakBin = i;
    }
    const avgR = binSumR[i] / c;
    const avgG = binSumG[i] / c;
    const avgB = binSumB[i] / c;
    const avgLuma = 0.299 * avgR + 0.587 * avgG + 0.114 * avgB;
    if (avgLuma >= 115 && c > peakCount) {
      peakCount = c;
      peakBin = i;
    }
  }
  if (peakBin < 0) {
    peakBin = fallbackPeakBin;
  }

  const peakN = Math.max(1, binCounts[peakBin]);
  const peakR = binSumR[peakBin] / peakN;
  const peakG = binSumG[peakBin] / peakN;
  const peakB = binSumB[peakBin] / peakN;

  // Measure how much of the page clusters around that flat paper color (RGB distance <= 42)
  // and compute the 90th-percentile brightest channels inside that paper cluster.
  const CLUSTER_RADIUS_SQ = 42 * 42;
  const clusterHistR = new Int32Array(256);
  const clusterHistG = new Int32Array(256);
  const clusterHistB = new Int32Array(256);
  let clusterCount = 0;

  for (let y = startY; y < endY; y += stride) {
    const rowOff = y * width;
    for (let x = startX; x < endX; x += stride) {
      const idx = (rowOff + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const dr = r - peakR;
      const dg = g - peakG;
      const db = b - peakB;
      if (dr * dr + dg * dg + db * db <= CLUSTER_RADIUS_SQ) {
        clusterHistR[r]++;
        clusterHistG[g]++;
        clusterHistB[b]++;
        clusterCount++;
      }
    }
  }

  const clusterRatio = clusterCount / totalSamples;
  const bgR = clusterCount > 0 ? histogramPercentile(clusterHistR, clusterCount, 0.9) : Math.round(peakR);
  const bgG = clusterCount > 0 ? histogramPercentile(clusterHistG, clusterCount, 0.9) : Math.round(peakG);
  const bgB = clusterCount > 0 ? histogramPercentile(clusterHistB, clusterCount, 0.9) : Math.round(peakB);
  const bgMax = Math.max(bgR, bgG, bgB);
  const bgMin = Math.min(bgR, bgG, bgB);
  const bgChroma = bgMax - bgMin;
  const bgSat = bgMax > 0 ? bgChroma / bgMax : 0;
  const bgLuma = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;

  if (mode === 'grayscale') {
    const p90Luma = histogramPercentile(lumaHist, totalSamples, 0.9);
    const p02Luma = histogramPercentile(lumaHist, totalSamples, 0.02);
    const wp = Math.max(175, Math.min(255, Math.max(bgLuma, p90Luma)));
    const bp = Math.min(20, Math.max(0, p02Luma - 6));
    const invSpan = 1 / Math.max(1, wp - bp);

    for (let i = 0; i < data.length; i += 4) {
      const gray = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      const t = Math.max(0, Math.min(1, (gray - bp) * invSpan));
      // Strictly monotonic smooth S-curve: deepens text & brightens paper without hard edges.
      const curved = t - 0.04 * Math.sin(2 * Math.PI * t);
      const out = curved <= 0 ? 0 : curved >= 1 ? 255 : Math.round(curved * 255);
      data[i] = out;
      data[i + 1] = out;
      data[i + 2] = out;
    }

    ctx.putImageData(imgData, 0, 0);
    return { applied: true };
  }

  // Photo Guard (for 'auto-clean'): require >= 60% of sampled pixels to cluster around flat paper.
  if (mode === 'auto-clean' && (clusterRatio < 0.6 || bgLuma < 135)) {
    return { applied: false, reason: 'photo-skipped' };
  }

  const isStronglyColoredPaper = bgSat > 0.16 || bgChroma > 36;
  const hasMildBackgroundCast =
    !isStronglyColoredPaper && bgLuma >= 165 && (bgMin < 246 || bgChroma >= 6);
  const hasTintedDarkText = darkPixels >= 20 && tintedDarkPixels / darkPixels >= 0.15;
  const darkCoreP02 =
    neutralDarkPixels >= 20
      ? histogramPercentile(neutralDarkLumaHist, neutralDarkPixels, 0.02)
      : 0;
  const hasWashedOutDarkText = neutralDarkPixels >= 20 && darkCoreP02 >= 32;

  if (
    mode === 'auto-clean' &&
    !hasMildBackgroundCast &&
    !hasTintedDarkText &&
    !hasWashedOutDarkText
  ) {
    return { applied: false, reason: 'already-clean' };
  }

  const applyWhiteBalance =
    mode === 'whiten-background'
      ? bgMax >= 80 && (bgMin < 252 || bgChroma >= 4)
      : hasMildBackgroundCast;
  const minWpFloor = mode === 'whiten-background' ? 110 : 165;
  const wpR = Math.max(minWpFloor, Math.min(255, bgR));
  const wpG = Math.max(minWpFloor, Math.min(255, bgG));
  const wpB = Math.max(minWpFloor, Math.min(255, bgB));
  const gainR = applyWhiteBalance ? 255 / wpR : 1;
  const gainG = applyWhiteBalance ? 255 / wpG : 1;
  const gainB = applyWhiteBalance ? 255 / wpB : 1;
  const isWhitenMode = mode === 'whiten-background';
  const applyDarkToe = neutralDarkPixels >= 20;
  const darkToeBp = Math.max(35, Math.min(55, darkCoreP02 + 12));
  const invToeSpan = 1 / Math.max(1, 195 - darkToeBp);

  for (let i = 0; i < data.length; i += 4) {
    const r0 = data[i];
    const g0 = data[i + 1];
    const b0 = data[i + 2];

    let r1 = applyWhiteBalance ? Math.min(255, r0 * gainR) : r0;
    let g1 = applyWhiteBalance ? Math.min(255, g0 * gainG) : g0;
    let b1 = applyWhiteBalance ? Math.min(255, b0 * gainB) : b0;

    // For 'whiten-background', smoothly melt minor uneven paper shading near the dominant paper
    // color toward #FFFFFF while preserving colored ink, stamps, and embedded photos.
    if (isWhitenMode && applyWhiteBalance) {
      const dr = r0 - bgR;
      const dg = g0 - bgG;
      const db = b0 - bgB;
      const distBg = Math.sqrt(dr * dr + dg * dg + db * db);
      if (distBg < 44) {
        const luma1 = 0.299 * r1 + 0.587 * g1 + 0.114 * b1;
        if (luma1 > 215) {
          const lift = (1 - smoothstep(14, 44, distBg)) * smoothstep(215, 248, luma1) * 0.85;
          if (lift > 0.001) {
            r1 += (255 - r1) * lift;
            g1 += (255 - g1) * lift;
            b1 += (255 - b1) * lift;
          }
        }
      }
    }

    // Smooth Text Neutralization & Adaptive Dark Toe (matched to Rust True-Black pass):
    // Pull neutral dark scanned text cleanly toward exact R == G == B and #000000 while
    // keeping colored ink, dark navy/maroon logos, stamps, and embedded photo shadows intact.
    const gray = 0.299 * r1 + 0.587 * g1 + 0.114 * b1;
    if (gray < 195) {
      const maxC = r1 >= g1 ? (r1 >= b1 ? r1 : b1) : g1 >= b1 ? g1 : b1;
      const minC = r1 <= g1 ? (r1 <= b1 ? r1 : b1) : g1 <= b1 ? g1 : b1;
      const chroma = maxC - minC;
      const sat = chroma / Math.max(maxC, 72);
      const darkW = 1 - smoothstep(95, 195, gray);
      const satW = 1 - smoothstep(0.14, 0.3, sat);
      const chromaW = 1 - smoothstep(10, 28, chroma);
      const wNeutral = darkW * satW * chromaW;
      if (wNeutral > 0.001) {
        const targetGray = applyDarkToe
          ? gray <= darkToeBp
            ? 0
            : (gray - darkToeBp) * invToeSpan * 195
          : gray;
        r1 += (targetGray - r1) * wNeutral;
        g1 += (targetGray - g1) * wNeutral;
        b1 += (targetGray - b1) * wNeutral;
      }
    }

    data[i] = r1 <= 0 ? 0 : r1 >= 255 ? 255 : Math.round(r1);
    data[i + 1] = g1 <= 0 ? 0 : g1 >= 255 ? 255 : Math.round(g1);
    data[i + 2] = b1 <= 0 ? 0 : b1 >= 255 ? 255 : Math.round(b1);
  }

  ctx.putImageData(imgData, 0, 0);
  return { applied: true };
}

/**
 * Straightens (deskews) and/or color-cleans a single 1-indexed PDF page by rendering cleanly
 * at high DPI, rotating around page center by `correctionDeg = -skewDeg` onto crisp white paper,
 * optionally applying smooth color-safe cleanup before encoding (zero double-compression),
 * and replacing that PDF page with an upright embedded raster page of identical point dimensions.
 */
export async function straightenPdfPage(
  pdfBytes: Uint8Array,
  page: PDFPageProxy,
  skewDeg: number,
  options?: {
    targetDpi?: number;
    nativeDpi?: number;
    maxDimPx?: number;
    pageNumber?: number;
    existingPdfDoc?: PDFDocument;
    skipPdfSave?: boolean;
    returnCanvas?: boolean;
    jpegQuality?: number;
    colorMode?: ScanColorMode;
    preserveMonochrome1Bit?: boolean;
  }
): Promise<{
  nextPdfBytes: Uint8Array;
  pdfDoc?: PDFDocument;
  correctionDeg: number;
  pageWidthPt: number;
  pageHeightPt: number;
  renderMs: number;
  canvasMs: number;
  pdfSaveMs: number;
  colorCleaned: boolean;
  colorCleanReason?: string;
  canvas?: HTMLCanvasElement;
}> {
  const preserveMonochrome1Bit = Boolean(options?.preserveMonochrome1Bit);
  const baseVp = page.getViewport({ scale: 1 });
  // 1-bit scans never need color cleanup; skip rasterization completely below the skew deadband.
  if (preserveMonochrome1Bit && Math.abs(skewDeg) < SKEW_DEADBAND_DEG) {
    return {
      nextPdfBytes: pdfBytes,
      pdfDoc: options?.existingPdfDoc,
      correctionDeg: 0,
      pageWidthPt: baseVp.width,
      pageHeightPt: baseVp.height,
      renderMs: 0,
      canvasMs: 0,
      pdfSaveMs: 0,
      colorCleaned: false,
      colorCleanReason: 'monochrome-1bit-skipped',
    };
  }

  const tRenderStart = performance.now();
  const effectiveTargetDpi =
    options?.targetDpi ??
    (preserveMonochrome1Bit
      ? Math.max(
          300,
          Math.min(400, Math.round(options?.nativeDpi && options.nativeDpi > 0 ? options.nativeDpi : 300))
        )
      : options?.nativeDpi && options.nativeDpi > 0
      ? Math.max(150, Math.min(300, Math.round(options.nativeDpi)))
      : 240);
  const maxDimPx = options?.maxDimPx ?? 4200;
  const MAX_TOTAL_PIXELS = 16_000_000;
  const rawScale = effectiveTargetDpi / 72;
  const maxPageDim = Math.max(baseVp.width, baseVp.height, 1);
  const pageAreaPt = Math.max(1, baseVp.width * baseVp.height);
  const scaleByDim = maxDimPx / maxPageDim;
  const scaleByPixels = Math.sqrt(MAX_TOTAL_PIXELS / pageAreaPt);
  const safeScale = Math.min(rawScale, scaleByDim, scaleByPixels);

  const vp = page.getViewport({ scale: safeScale });
  const width = Math.max(16, Math.round(vp.width));
  const height = Math.max(16, Math.round(vp.height));

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = width;
  srcCanvas.height = height;
  const srcCtx = srcCanvas.getContext('2d', { alpha: false });
  if (!srcCtx) {
    throw new Error('Could not create source canvas for scan straightening.');
  }
  srcCtx.fillStyle = '#FFFFFF';
  srcCtx.fillRect(0, 0, width, height);

  await page.render({ canvas: srcCanvas, canvasContext: srcCtx, viewport: vp }).promise;
  const renderMs = Math.round(performance.now() - tRenderStart);

  const tCanvasStart = performance.now();
  const isZeroSkew = Math.abs(skewDeg) < 0.0001;
  const correctionDeg = isZeroSkew ? 0 : Number((-skewDeg).toFixed(4));
  let dstCanvas: HTMLCanvasElement;

  if (isZeroSkew) {
    // Reuse source canvas directly when page is already straight (avoids redundant resampling).
    dstCanvas = srcCanvas;
  } else {
    dstCanvas = document.createElement('canvas');
    dstCanvas.width = width;
    dstCanvas.height = height;
    const dstCtx = dstCanvas.getContext('2d', { alpha: false });
    if (!dstCtx) {
      srcCanvas.width = 0;
      srcCanvas.height = 0;
      throw new Error('Could not create destination canvas for scan straightening.');
    }
    dstCtx.fillStyle = '#FFFFFF';
    dstCtx.fillRect(0, 0, width, height);
    dstCtx.imageSmoothingEnabled = true;
    dstCtx.imageSmoothingQuality = 'high';
    dstCtx.save();
    dstCtx.translate(width * 0.5, height * 0.5);
    dstCtx.rotate((correctionDeg * Math.PI) / 180);
    dstCtx.drawImage(srcCanvas, -width * 0.5, -height * 0.5, width, height);
    dstCtx.restore();
    srcCanvas.width = 0;
    srcCanvas.height = 0;
  }

  let colorCleaned = false;
  let colorCleanReason: string | undefined;
  const colorMode = preserveMonochrome1Bit ? 'none' : options?.colorMode ?? 'none';
  if (colorMode !== 'none') {
    const colorRes = applyScanColorCorrection(dstCanvas, colorMode);
    colorCleaned = colorRes.applied;
    colorCleanReason = colorRes.reason;
  }

  // If page is already straight and color correction made no changes, skip re-encoding/replacing.
  if (isZeroSkew && !colorCleaned) {
    const canvasMs = Math.round(performance.now() - tCanvasStart);
    if (!options?.returnCanvas) {
      dstCanvas.width = 0;
      dstCanvas.height = 0;
    }
    return {
      nextPdfBytes: pdfBytes,
      pdfDoc: options?.existingPdfDoc,
      correctionDeg: 0,
      pageWidthPt: baseVp.width,
      pageHeightPt: baseVp.height,
      renderMs,
      canvasMs,
      pdfSaveMs: 0,
      colorCleaned: false,
      colorCleanReason,
      ...(options?.returnCanvas ? { canvas: dstCanvas } : {}),
    };
  }

  if (preserveMonochrome1Bit) {
    const dstReadCtx = dstCanvas.getContext('2d', { alpha: false });
    if (!dstReadCtx) {
      if (!options?.returnCanvas) {
        dstCanvas.width = 0;
        dstCanvas.height = 0;
      }
      throw new Error('Could not read rotated 1-bit scan canvas.');
    }
    const { data: rgba } = dstReadCtx.getImageData(0, 0, width, height);
    const bytesPerRow = Math.ceil(width / 8);
    const packedBits = new Uint8Array(bytesPerRow * height);
    // Slightly stroke-preserving luma threshold so thin 6-8pt strokes and table lines stay crisp.
    const MONO_1BIT_LUMA_THRESHOLD = 160;
    for (let y = 0; y < height; y++) {
      const rowByteOffset = y * bytesPerRow;
      const rowPixelOffset = y * width;
      for (let x = 0; x < width; x++) {
        const idx = (rowPixelOffset + x) * 4;
        const luma = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
        if (luma >= MONO_1BIT_LUMA_THRESHOLD) {
          packedBits[rowByteOffset + (x >> 3)] |= 0x80 >> (x & 7);
        }
      }
    }
    const canvasMs = Math.round(performance.now() - tCanvasStart);

    const tPdfStart = performance.now();
    const pdfDoc =
      options?.existingPdfDoc ??
      (await PDFDocument.load(pdfBytes, {
        ignoreEncryption: false,
        throwOnInvalidObject: false,
        updateMetadata: false,
      }));
    const resolvedPageNumber = options?.pageNumber ?? page.pageNumber;
    const targetIndex = Math.max(0, Math.min(pdfDoc.getPageCount() - 1, resolvedPageNumber - 1));
    const monoStream = pdfDoc.context.flateStream(packedBits, {
      Type: PDFName.of('XObject'),
      Subtype: PDFName.of('Image'),
      Width: PDFNumber.of(width),
      Height: PDFNumber.of(height),
      ColorSpace: PDFName.of('DeviceGray'),
      BitsPerComponent: PDFNumber.of(1),
    });
    const imageRef = pdfDoc.context.register(monoStream);
    const imName = PDFName.of('Im0');
    const inserted = pdfDoc.insertPage(targetIndex, [baseVp.width, baseVp.height]);
    inserted.setRotation(degrees(0));
    inserted.node.setXObject(imName, imageRef);
    inserted.pushOperators(
      pushGraphicsState(),
      concatTransformationMatrix(baseVp.width, 0, 0, baseVp.height, 0, 0),
      drawObject(imName),
      popGraphicsState()
    );
    pdfDoc.removePage(targetIndex + 1);

    const nextPdfBytes = options?.skipPdfSave
      ? new Uint8Array(0)
      : await pdfDoc.save({ useObjectStreams: false, updateFieldAppearances: false });
    const pdfSaveMs = Math.round(performance.now() - tPdfStart);

    if (!options?.returnCanvas) {
      dstCanvas.width = 0;
      dstCanvas.height = 0;
    }

    return {
      nextPdfBytes,
      pdfDoc,
      correctionDeg,
      pageWidthPt: baseVp.width,
      pageHeightPt: baseVp.height,
      renderMs,
      canvasMs,
      pdfSaveMs,
      colorCleaned: false,
      colorCleanReason,
      ...(options?.returnCanvas ? { canvas: dstCanvas } : {}),
    };
  }

  const jpegQuality = Math.max(0.85, Math.min(0.98, options?.jpegQuality ?? 0.94));
  let encodedKind: 'jpeg' | 'png' = 'jpeg';
  let imageBlob = await new Promise<Blob | null>((resolve) => {
    dstCanvas.toBlob((b) => resolve(b), 'image/jpeg', jpegQuality);
  });
  if (!imageBlob) {
    encodedKind = 'png';
    imageBlob = await new Promise<Blob | null>((resolve) => {
      dstCanvas.toBlob((b) => resolve(b), 'image/png');
    });
  }
  if (!imageBlob) {
    if (!options?.returnCanvas) {
      dstCanvas.width = 0;
      dstCanvas.height = 0;
    }
    throw new Error('Failed to encode straightened page image.');
  }
  const encodedBytes = new Uint8Array(await imageBlob.arrayBuffer());
  const canvasMs = Math.round(performance.now() - tCanvasStart);

  const tPdfStart = performance.now();
  const pdfDoc =
    options?.existingPdfDoc ??
    (await PDFDocument.load(pdfBytes, {
      ignoreEncryption: false,
      throwOnInvalidObject: false,
      updateMetadata: false,
    }));
  const resolvedPageNumber = options?.pageNumber ?? page.pageNumber;
  const targetIndex = Math.max(0, Math.min(pdfDoc.getPageCount() - 1, resolvedPageNumber - 1));
  const embedded =
    encodedKind === 'jpeg'
      ? await pdfDoc.embedJpg(encodedBytes)
      : await pdfDoc.embedPng(encodedBytes);

  const inserted = pdfDoc.insertPage(targetIndex, [baseVp.width, baseVp.height]);
  inserted.setRotation(degrees(0));
  inserted.drawImage(embedded, {
    x: 0,
    y: 0,
    width: baseVp.width,
    height: baseVp.height,
  });
  pdfDoc.removePage(targetIndex + 1);

  const nextPdfBytes = options?.skipPdfSave
    ? new Uint8Array(0)
    : await pdfDoc.save({ useObjectStreams: false, updateFieldAppearances: false });
  const pdfSaveMs = Math.round(performance.now() - tPdfStart);

  if (!options?.returnCanvas) {
    dstCanvas.width = 0;
    dstCanvas.height = 0;
  }

  return {
    nextPdfBytes,
    pdfDoc,
    correctionDeg,
    pageWidthPt: baseVp.width,
    pageHeightPt: baseVp.height,
    renderMs,
    canvasMs,
    pdfSaveMs,
    colorCleaned,
    colorCleanReason,
    ...(options?.returnCanvas ? { canvas: dstCanvas } : {}),
  };
}

/**
 * Restores one or more 1-indexed pages in `currentPdfBytes` back to the exact pages
 * from `originalPdfBytes` without disturbing any other pages.
 */
export async function restorePdfPagesFromSnapshot(
  currentPdfBytes: Uint8Array,
  originalPdfBytes: Uint8Array,
  pageNumbers: number[]
): Promise<Uint8Array> {
  const uniquePages = Array.from(new Set(pageNumbers)).sort((a, b) => a - b);
  if (uniquePages.length === 0) return currentPdfBytes;

  const curDoc = await PDFDocument.load(currentPdfBytes, {
    ignoreEncryption: false,
    throwOnInvalidObject: false,
    updateMetadata: false,
  });
  const origDoc = await PDFDocument.load(originalPdfBytes, {
    ignoreEncryption: false,
    throwOnInvalidObject: false,
    updateMetadata: false,
  });

  const curCount = curDoc.getPageCount();
  const origCount = origDoc.getPageCount();
  const validTargets = uniquePages.filter((p) => p >= 1 && p <= curCount && p <= origCount);
  if (validTargets.length === 0) return currentPdfBytes;

  const copiedPages = await curDoc.copyPages(
    origDoc,
    validTargets.map((p) => p - 1)
  );
  validTargets.forEach((p, idx) => {
    const targetIndex = p - 1;
    curDoc.insertPage(targetIndex, copiedPages[idx]);
    curDoc.removePage(targetIndex + 1);
  });

  return curDoc.save({ useObjectStreams: false, updateFieldAppearances: false });
}

/**
 * Restores a single 1-indexed page in `currentPdfBytes` back to the exact page
 * from `originalPdfBytes` without disturbing any other pages.
 */
export async function restorePdfPageFromSnapshot(
  currentPdfBytes: Uint8Array,
  originalPdfBytes: Uint8Array,
  pageNumber: number
): Promise<Uint8Array> {
  return restorePdfPagesFromSnapshot(currentPdfBytes, originalPdfBytes, [pageNumber]);
}

export const ORIENTATION_DET_MAX_SIDE = 480;
export const ORIENTATION_SAMPLE_LIMIT = 8;
export const ORIENTATION_CROP_MAX_W = 480;

export interface OrientationEvalCandidate {
  deltaDeg: 0 | 90 | 180 | 270;
  score: number;
  avgConf: number;
  sampleCount: number;
  attemptedCount: number;
  cleanWordCount: number;
  totalWords: number;
  totalLongWords: number;
  totalAlphaLetters: number;
  totalAlphaNum: number;
}

/**
 * Maps detected boxes `[x0, y0, x1, y1]` from a base image `(width, height)` into its
 * 180-degree rotated sibling so `0<->180` and `90<->270` compare identical ink regions
 * without running a redundant second DBNet pass.
 */
export function rotateBoxes180<T extends { x0: number; y0: number; x1: number; y1: number }>(
  boxes: T[],
  imgWidth: number,
  imgHeight: number
): T[] {
  return boxes.map((b) => {
    const nx0 = Math.max(0, Math.min(imgWidth - 1, imgWidth - b.x1));
    const ny0 = Math.max(0, Math.min(imgHeight - 1, imgHeight - b.y1));
    const nx1 = Math.max(nx0 + 1, Math.min(imgWidth, imgWidth - b.x0));
    const ny1 = Math.max(ny0 + 1, Math.min(imgHeight, imgHeight - b.y0));
    return {
      ...b,
      x0: nx0,
      y0: ny0,
      x1: nx1,
      y1: ny1,
    };
  });
}

/**
 * Decides whether evaluating 0 deg alone already provides unambiguous upright
 * readability & confidence so redundant 180 deg (or full-circle) passes can be skipped.
 */
export function shouldSkipRemainingOrientationChecks(params: {
  candidates: Array<0 | 90 | 180 | 270>;
  firstResult: {
    deltaDeg: 0 | 90 | 180 | 270;
    score: number;
    avgConf: number;
    sampleCount: number;
    attemptedCount: number;
    cleanWordCount: number;
  };
}): boolean {
  const { candidates, firstResult } = params;
  if (firstResult.deltaDeg !== 0 || candidates.length <= 1) return false;
  if (firstResult.attemptedCount < 2) return false;

  const isHorizPairOnly =
    candidates.length === 2 && candidates.includes(0) && candidates.includes(180);

  if (isHorizPairOnly) {
    if (firstResult.attemptedCount === 2) {
      return (
        firstResult.sampleCount === 2 &&
        firstResult.cleanWordCount >= 2 &&
        firstResult.avgConf >= 0.82 &&
        firstResult.score >= 76
      );
    }
    return (
      firstResult.sampleCount >= Math.min(3, firstResult.attemptedCount) &&
      firstResult.cleanWordCount >= 2 &&
      firstResult.avgConf >= 0.80 &&
      firstResult.score >= 72
    );
  }

  // Mixed / full-circle [0, 90, 180, 270]: require overwhelming multi-line prose consensus
  // before skipping orthogonal (90° / 270°) checks so a small upright logo cannot short-circuit detection
  return (
    firstResult.attemptedCount >= 4 &&
    firstResult.sampleCount >= 4 &&
    firstResult.cleanWordCount >= 4 &&
    firstResult.avgConf >= 0.86 &&
    firstResult.score >= 82
  );
}

export function hasSufficientTextSignalForRotation(
  candidate: OrientationEvalCandidate,
  layoutHint?: 'vertical' | 'horizontal' | 'mixed'
): boolean {
  if (candidate.sampleCount <= 0) return false;
  // Clear word signal (even on modest scan confidence)
  if (candidate.totalWords >= 1 && candidate.totalAlphaLetters >= 2 && candidate.avgConf >= 0.42) {
    return true;
  }
  // Readable multi-letter uppercase labels/codes without vowel words
  if (candidate.totalAlphaLetters >= 4 && candidate.avgConf >= 0.46) {
    return true;
  }
  // For sideways candidates (90 or 270), trust modest alphanumeric evidence when layout is vertical or sparse/mixed
  if (
    (candidate.deltaDeg === 90 || candidate.deltaDeg === 270) &&
    candidate.avgConf >= 0.44 &&
    (layoutHint === 'vertical'
      ? candidate.totalAlphaLetters >= 2 || candidate.totalAlphaNum >= 3
      : candidate.totalAlphaLetters >= 3 || (candidate.totalAlphaNum >= 4 && candidate.sampleCount >= 2))
  ) {
    return true;
  }
  // Allow structured numeric-only forms/serial stamps when multiple boxes decode cleanly
  return (
    candidate.totalAlphaNum >= 5 &&
    candidate.sampleCount >= 2 &&
    candidate.avgConf >= 0.6 &&
    candidate.score >= 34
  );
}

/**
 * Selects the recommended clockwise rotation (`0 | 90 | 180 | 270`) from evaluated
 * orientation candidates, guarding against rotating on 1-char symbols / empty noise
 * while ensuring vertical `90 vs 270` and readable rotated candidates do not fall back to `0 deg`.
 */
export function selectRecommendedOrientation(
  evaluated: OrientationEvalCandidate[],
  options?: { layoutHint?: 'vertical' | 'horizontal' | 'mixed' }
): {
  recommendedDeltaDeg: 0 | 90 | 180 | 270;
  confidence: number;
  reason: string;
} {
  if (evaluated.length === 0) {
    return {
      recommendedDeltaDeg: 0,
      confidence: 0,
      reason: 'Could not determine orientation; keeping upright.',
    };
  }

  const ranked = [...evaluated].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.cleanWordCount !== a.cleanWordCount) return b.cleanWordCount - a.cleanWordCount;
    if (b.totalWords !== a.totalWords) return b.totalWords - a.totalWords;
    if (b.totalAlphaLetters !== a.totalAlphaLetters) {
      return b.totalAlphaLetters - a.totalAlphaLetters;
    }
    return b.avgConf - a.avgConf;
  });

  const top = ranked[0];
  const zeroEntry = evaluated.find((c) => c.deltaDeg === 0);
  const layoutHint = options?.layoutHint;

  let recommendedDeltaDeg: 0 | 90 | 180 | 270 = top.deltaDeg;

  if (top.deltaDeg !== 0) {
    const isStrongSidewaysBodyText =
      (top.deltaDeg === 90 || top.deltaDeg === 270) &&
      top.cleanWordCount >= 2 &&
      top.score > (zeroEntry?.score ?? 0) + 4;
    const hasSignal = hasSufficientTextSignalForRotation(top, layoutHint);
    const rotatedClearlyBeatsZero =
      Boolean(zeroEntry) &&
      top.score - (zeroEntry?.score ?? 0) >= 3.0 &&
      (top.totalAlphaLetters >= 2 || top.totalAlphaNum >= 3) &&
      top.avgConf >= 0.42;

    if (isStrongSidewaysBodyText) {
      recommendedDeltaDeg = top.deltaDeg;
    } else if (!hasSignal && !rotatedClearlyBeatsZero) {
      recommendedDeltaDeg = 0;
    } else if (
      zeroEntry &&
      top.score - zeroEntry.score < 2.0 &&
      zeroEntry.sampleCount >= 2 &&
      zeroEntry.cleanWordCount >= top.cleanWordCount &&
      zeroEntry.totalWords >= top.totalWords &&
      (zeroEntry.totalWords >= 1 || zeroEntry.totalAlphaLetters >= top.totalAlphaLetters)
    ) {
      recommendedDeltaDeg = 0;
    }
  }

  const chosen = evaluated.find((c) => c.deltaDeg === recommendedDeltaDeg) ?? top;
  const reason =
    recommendedDeltaDeg === 0
      ? top.deltaDeg !== 0 && !hasSufficientTextSignalForRotation(top, layoutHint)
        ? 'Insufficient readable text signal to justify rotation; keeping upright.'
        : 'Text orientation appears upright.'
      : `Best readability score at +${recommendedDeltaDeg}° clockwise.`;

  return {
    recommendedDeltaDeg,
    confidence: chosen?.avgConf ?? 0,
    reason,
  };
}


