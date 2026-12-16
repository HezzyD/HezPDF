import * as ort from 'onnxruntime-web/wasm';
import type {
  OcrModelAssetStatus,
  OcrResultBlock,
  OcrSpeedMode,
  PageOrientationEstimate,
  SkewEstimateResult,
  SkewLineCandidate,
  VectorLineSnapTarget,
} from '../types/pdf';
import {
  configureOcrModels,
  getOcrModelConfig,
  loadCachedDictionaryWithMeta,
  loadCachedModelBytesWithMeta,
  type OcrModelSourceConfig,
} from '../utils/ocrModelConfig';
import { detectRasterLinesWithSkew } from '../utils/rasterLineDetector';
import {
  estimateSkewFromDetectedBoxes,
  getOcrTierConfig,
  ORIENTATION_CROP_MAX_W,
  ORIENTATION_DET_MAX_SIDE,
  ORIENTATION_SAMPLE_LIMIT,
  type OrientationEvalCandidate,
  rotateBoxes180,
  selectRecommendedOrientation,
  shouldSkipRemainingOrientationChecks,
} from '../utils/scanDeskew';

type WorkerRequest =
  | {
      id: string;
      type: 'setOrigin';
      origin: string;
    }
  | {
      id: string;
      type: 'configure';
      config: Partial<OcrModelSourceConfig>;
    }
  | {
      id: string;
      type: 'cancelJob';
      jobId: string;
    }
  | {
      id: string;
      type: 'detectLines';
      jobId?: string;
      pageNumber: number;
      width: number;
      height: number;
      pageWidthPt: number;
      pageHeightPt: number;
      rgbaBuffer: ArrayBuffer;
    }
  | {
      id: string;
      type: 'detectTextSkew';
      jobId?: string;
      pageNumber: number;
      width: number;
      height: number;
      pageWidthPt: number;
      pageHeightPt: number;
      rgbaBuffer: ArrayBuffer;
    }
  | {
      id: string;
      type: 'detectOrientation';
      jobId?: string;
      pageNumber: number;
      width: number;
      height: number;
      rgbaBuffer: ArrayBuffer;
    }
  | {
      id: string;
      type: 'recognizePage';
      docKey?: string;
      jobId: string;
      pageNumber: number;
      width: number;
      height: number;
      pageWidthPt: number;
      pageHeightPt: number;
      speedMode: OcrSpeedMode;
      spaceGapMultiplier?: number;
      rgbaBuffer: ArrayBuffer;
    }
  | {
      id: string;
      type: 'redecodePage';
      docKey: string;
      pageNumber: number;
      spaceGapMultiplier: number;
    }
  | {
      id: string;
      type: 'warmup';
    };

export interface WorkerOcrDiagnostics {
  detMaxSide: number;
  detWidthPx: number;
  detHeightPx: number;
  detProbMapWidth: number;
  detProbMapHeight: number;
  rawBoxCount: number;
  recognizedBlockCount: number;
  skippedNoiseBoxesCount?: number;
  cappedBoxesCount?: number;
  recTargetH: number;
  recMaxW: number;
  recWidthScale?: number;
  recBatchSize?: number;
  recBatchCount?: number;
  recMinTensorW: number | null;
  recMaxTensorW: number | null;
  recAvgTensorW: number | null;
  recMinCropPx: string | null;
  recMaxCropPx: string | null;
  modelLoadMs: number;
  modelAssetReadMs?: number;
  modelSessionCreateMs?: number;
  sessionCacheHit?: boolean;
  detMs: number;
  recMs: number;
  workerTotalMs: number;
  backendProvider: string;
  wasmUrl: string;
  wasmNumThreads: number;
  wasmSimd: boolean;
  wasmProxy: boolean;
  assetVersion: string;
  dictLength: number;
  recVocabSize: number | null;
  hasTrailingSpaceToken: boolean | null;
  spaceTokenIndex: number | null;
  blocksWithSpacesCount: number;
  spaceGapMultiplier: number;
  spaceBaseRatioThreshold: number;
  spaceEffectiveRatioThreshold: number;
  spaceEstimatedCharWidthPx: number | null;
  spaceAvgGlyphHeightPx: number | null;
  spaceOverSplitMergedCount: number;
  modelAssets: OcrModelAssetStatus[];
}

interface WorkerResponse {
  id: string;
  ok: boolean;
  error?: string;
  cancelled?: boolean;
  blocks?: OcrResultBlock[];
  lines?: VectorLineSnapTarget[];
  skewCandidates?: SkewLineCandidate[];
  skewEstimate?: SkewEstimateResult;
  orientationEstimate?: PageOrientationEstimate;
  rawBoxCount?: number;
  detMs?: number;
  diagnostics?: WorkerOcrDiagnostics;
}

const cancelledJobIds = new Set<string>();

let detSessionPromise: Promise<ort.InferenceSession> | null = null;
let recSessionPromise: Promise<ort.InferenceSession> | null = null;
let dictPromise: Promise<string[]> | null = null;
let ortEnvConfigured = false;
let resolvedWasmUrl = '';
const loadedAssetMeta: Partial<Record<'det' | 'rec' | 'dict', OcrModelAssetStatus>> = {};

let appOrigin: string | null = null;

function ensureOrtEnv(): void {
  if (ortEnvConfigured) return;
  const cfg = getOcrModelConfig();
  const wasmBase = (cfg.wasmBaseUrl || '/ort/').replace(/\/?$/, '/');
  const baseHref =
    typeof self !== 'undefined' && self.location?.origin && self.location.origin !== 'null'
      ? self.location.href
      : appOrigin
      ? `${appOrigin.replace(/\/$/, '')}/`
      : undefined;
  const wasmUrl = baseHref
    ? new URL(`${wasmBase}ort-wasm-simd-threaded.wasm`, baseHref).href
    : `${wasmBase}ort-wasm-simd-threaded.wasm`;

  resolvedWasmUrl = wasmUrl;
  // Pass only { wasm } so onnxruntime-web/wasm uses its bundled Emscripten JS glue
  // and never performs a dynamic ESM import() on /public/ort/*.mjs.
  ort.env.wasm.wasmPaths = { wasm: wasmUrl };
  // Safe single-threaded WASM inside iframe previews without COOP/COEP headers
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.simd = true;
  ort.env.wasm.proxy = false;
  ortEnvConfigured = true;
}

let detSessionReady = false;
let recSessionReady = false;
let dictReady = false;
let lastDetAssetReadMs = 0;
let lastDetSessionCreateMs = 0;
let lastRecAssetReadMs = 0;
let lastRecSessionCreateMs = 0;
let lastDictReadMs = 0;

async function getDetSession(): Promise<ort.InferenceSession> {
  if (!detSessionPromise) {
    ensureOrtEnv();
    detSessionPromise = (async () => {
      const tReadStart = performance.now();
      const { bytes, status } = await loadCachedModelBytesWithMeta('det');
      lastDetAssetReadMs = Math.round(performance.now() - tReadStart);
      loadedAssetMeta.det = status;
      const tCreateStart = performance.now();
      const session = await ort.InferenceSession.create(bytes, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
      });
      lastDetSessionCreateMs = Math.round(performance.now() - tCreateStart);
      detSessionReady = true;
      return session;
    })().catch((err) => {
      detSessionPromise = null;
      detSessionReady = false;
      throw err;
    });
  }
  return detSessionPromise;
}

async function getRecSession(): Promise<ort.InferenceSession> {
  if (!recSessionPromise) {
    ensureOrtEnv();
    recSessionPromise = (async () => {
      const tReadStart = performance.now();
      const { bytes, status } = await loadCachedModelBytesWithMeta('rec');
      lastRecAssetReadMs = Math.round(performance.now() - tReadStart);
      loadedAssetMeta.rec = status;
      const tCreateStart = performance.now();
      const session = await ort.InferenceSession.create(bytes, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
      });
      lastRecSessionCreateMs = Math.round(performance.now() - tCreateStart);
      recSessionReady = true;
      return session;
    })().catch((err) => {
      recSessionPromise = null;
      recSessionReady = false;
      throw err;
    });
  }
  return recSessionPromise;
}

async function getDictionary(): Promise<string[]> {
  if (!dictPromise) {
    dictPromise = (async () => {
      const tReadStart = performance.now();
      const { dict, status } = await loadCachedDictionaryWithMeta();
      lastDictReadMs = Math.round(performance.now() - tReadStart);
      loadedAssetMeta.dict = status;
      dictReady = true;
      return dict;
    })().catch((err) => {
      dictPromise = null;
      dictReady = false;
      throw err;
    });
  }
  return dictPromise;
}

function isJobCancelled(jobId?: string): boolean {
  return Boolean(jobId && cancelledJobIds.has(jobId));
}

// (Raster line & skew detector imported from ../utils/rasterLineDetector)

// =========================================================================
// 2. PP-OCRv4 ONNX DETECTION + RECOGNITION PIPELINE
// =========================================================================
function resizeRgbaBilinear(
  src: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): Uint8ClampedArray {
  if (srcW === dstW && srcH === dstH) return src;
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;

  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(srcH - 1, (y + 0.5) * scaleY - 0.5);
    const y0 = Math.max(0, Math.floor(sy));
    const y1 = Math.min(srcH - 1, y0 + 1);
    const fy = Math.max(0, sy - y0);

    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(srcW - 1, (x + 0.5) * scaleX - 0.5);
      const x0 = Math.max(0, Math.floor(sx));
      const x1 = Math.min(srcW - 1, x0 + 1);
      const fx = Math.max(0, sx - x0);

      const i00 = (y0 * srcW + x0) * 4;
      const i10 = (y0 * srcW + x1) * 4;
      const i01 = (y1 * srcW + x0) * 4;
      const i11 = (y1 * srcW + x1) * 4;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const dstIdx = (y * dstW + x) * 4;
      out[dstIdx] = Math.round(src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11);
      out[dstIdx + 1] = Math.round(
        src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11
      );
      out[dstIdx + 2] = Math.round(
        src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11
      );
      out[dstIdx + 3] = 255;
    }
  }
  return out;
}

interface DetectedTextBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  score: number;
  angleDeg: number;
  elongation: number;
}

function extractDetBoxes(
  probMap: Float32Array,
  mapW: number,
  mapH: number,
  srcW: number,
  srcH: number,
  options?: { thresh?: number; minBoxScore?: number }
): DetectedTextBox[] {
  const thresh = options?.thresh ?? 0.25;
  const minBoxScore = options?.minBoxScore ?? 0.42;
  const total = mapW * mapH;
  const visited = new Uint8Array(total);
  const queueX = new Int32Array(total);
  const queueY = new Int32Array(total);
  const boxes: DetectedTextBox[] = [];
  const scaleX = srcW / mapW;
  const scaleY = srcH / mapH;

  for (let y = 0; y < mapH; y++) {
    for (let x = 0; x < mapW; x++) {
      const idx = y * mapW + x;
      if (visited[idx] || probMap[idx] < thresh) continue;

      let head = 0;
      let tail = 0;
      queueX[tail] = x;
      queueY[tail] = y;
      tail++;
      visited[idx] = 1;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let scoreSum = 0;
      let area = 0;
      let sumX = 0;
      let sumY = 0;
      let sumXX = 0;
      let sumXY = 0;
      let sumYY = 0;

      while (head < tail) {
        const cx = queueX[head];
        const cy = queueY[head];
        head++;

        const cIdx = cy * mapW + cx;
        scoreSum += probMap[cIdx];
        area++;

        const sx = cx * scaleX;
        const sy = cy * scaleY;
        sumX += sx;
        sumY += sy;
        sumXX += sx * sx;
        sumXY += sx * sy;
        sumYY += sy * sy;

        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        // 4-connected neighbors
        if (cx > 0) {
          const n = cIdx - 1;
          if (!visited[n] && probMap[n] >= thresh) {
            visited[n] = 1;
            queueX[tail] = cx - 1;
            queueY[tail] = cy;
            tail++;
          }
        }
        if (cx + 1 < mapW) {
          const n = cIdx + 1;
          if (!visited[n] && probMap[n] >= thresh) {
            visited[n] = 1;
            queueX[tail] = cx + 1;
            queueY[tail] = cy;
            tail++;
          }
        }
        if (cy > 0) {
          const n = cIdx - mapW;
          if (!visited[n] && probMap[n] >= thresh) {
            visited[n] = 1;
            queueX[tail] = cx;
            queueY[tail] = cy - 1;
            tail++;
          }
        }
        if (cy + 1 < mapH) {
          const n = cIdx + mapW;
          if (!visited[n] && probMap[n] >= thresh) {
            visited[n] = 1;
            queueX[tail] = cx;
            queueY[tail] = cy + 1;
            tail++;
          }
        }
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (bw < 3 || bh < 3 || area < 6) continue;
      const avgScore = scoreSum / area;
      if (avgScore < minBoxScore) continue;

      const mx = sumX / area;
      const my = sumY / area;
      const varX = sumXX / area - mx * mx;
      const varY = sumYY / area - my * my;
      const covXY = sumXY / area - mx * my;
      const trace = varX + varY;
      const disc = Math.sqrt(Math.max(0, (varX - varY) * (varX - varY) + 4 * covXY * covXY));
      const eig1 = (trace + disc) * 0.5;
      const eig2 = Math.max(1e-6, (trace - disc) * 0.5);
      const elongation = Number((eig1 / eig2).toFixed(2));
      const rawAngleDeg = (0.5 * Math.atan2(2 * covXY, varX - varY) * 180) / Math.PI;
      const angleDeg = Number.isFinite(rawAngleDeg) ? Number(rawAngleDeg.toFixed(4)) : 0;

      // DBNet unclip expansion: d = (area * unclipRatio) / perimeter
      const unclipRatio = 1.55;
      const perim = 2 * (bw + bh);
      const contourArea = Math.max(area, bw * bh * 0.65);
      const expand = (contourArea * unclipRatio) / Math.max(1, perim);
      const expX = Math.max(1.5, Math.min(bh * 0.85, expand * 0.65));
      const expY = Math.max(1.0, Math.min(bh * 0.45, expand * 0.45));

      const x0 = Math.max(0, Math.floor((minX - expX) * scaleX));
      const y0 = Math.max(0, Math.floor((minY - expY) * scaleY));
      const x1 = Math.min(srcW, Math.ceil((maxX + 1 + expX) * scaleX));
      const y1 = Math.min(srcH, Math.ceil((maxY + 1 + expY) * scaleY));

      if (x1 - x0 >= 6 && y1 - y0 >= 5) {
        boxes.push({ x0, y0, x1, y1, score: avgScore, angleDeg, elongation });
      }
    }
  }

  return boxes;
}

function assignReadingOrder(boxes: DetectedTextBox[]): Array<DetectedTextBox & { lineIndex: number }> {
  if (boxes.length === 0) return [];
  const sorted = [...boxes].sort(
    (a, b) => (a.y0 + a.y1) * 0.5 - (b.y0 + b.y1) * 0.5 || a.x0 - b.x0
  );
  const lines: Array<{ items: DetectedTextBox[]; avgCy: number; avgH: number }> = [];

  for (const box of sorted) {
    const cy = (box.y0 + box.y1) * 0.5;
    const bh = box.y1 - box.y0;
    let bestLine: (typeof lines)[number] | null = null;
    let bestDist = Infinity;

    for (const line of lines) {
      let nearest = line.items[0];
      let nearestDx = Infinity;
      for (const item of line.items) {
        const dx =
          box.x0 > item.x1 ? box.x0 - item.x1 : item.x0 > box.x1 ? item.x0 - box.x1 : 0;
        if (dx < nearestDx) {
          nearestDx = dx;
          nearest = item;
        }
      }
      const refCy = (nearest.y0 + nearest.y1) * 0.5;
      const refH = nearest.y1 - nearest.y0;
      const yOv = Math.min(box.y1, nearest.y1) - Math.max(box.y0, nearest.y0);
      const minH = Math.max(1, Math.min(bh, refH));
      const distNearest = Math.abs(cy - refCy);
      const distLine = Math.abs(cy - line.avgCy);
      if (
        (distNearest <= Math.max(bh, refH) * 0.52 || yOv / minH >= 0.45) &&
        distLine <= Math.max(bh, line.avgH) * 0.78 &&
        distNearest < bestDist
      ) {
        bestDist = distNearest;
        bestLine = line;
      }
    }

    if (bestLine) {
      bestLine.items.push(box);
      const n = bestLine.items.length;
      bestLine.avgCy =
        bestLine.items.reduce((s, b) => s + (b.y0 + b.y1) * 0.5, 0) / n;
      bestLine.avgH = bestLine.items.reduce((s, b) => s + (b.y1 - b.y0), 0) / n;
    } else {
      lines.push({ items: [box], avgCy: cy, avgH: bh });
    }
  }

  lines.sort((la, lb) => la.avgCy - lb.avgCy);

  const ordered: Array<DetectedTextBox & { lineIndex: number }> = [];
  lines.forEach((line, lineIdx) => {
    line.items.sort((a, b) => a.x0 - b.x0 || a.x1 - b.x1);
    line.items.forEach((b) => ordered.push({ ...b, lineIndex: lineIdx }));
  });
  return ordered;
}

const NO_SPACE_BEFORE_RE = /^[,.;:!?%)\]}\-–—/’”°]$/;
const NO_SPACE_AFTER_RE = /^[(\[{\-–—/‘“$£€¥#@]$/;
const BASE_SPACE_GAP_RATIO = 0.45;
const COMMON_2_LETTER_LOWER_WORDS = new Set([
  'am',
  'an',
  'as',
  'at',
  'be',
  'by',
  'do',
  'ex',
  'go',
  'he',
  'hi',
  'if',
  'in',
  'is',
  'it',
  'me',
  'my',
  'no',
  'of',
  'oh',
  'ok',
  'on',
  'or',
  'ox',
  'pm',
  're',
  'so',
  'to',
  'up',
  'us',
  'vs',
  'we',
]);

function clampSpaceGapMultiplier(raw?: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0.75;
  return Math.max(0.5, Math.min(1.8, Number(raw.toFixed(2))));
}

function analyzeCropSpacing(
  cropRgba: Uint8ClampedArray,
  scaledW: number,
  recH: number,
  fastMode = false
): { colDark: Uint8Array; colMidDark: Uint8Array; glyphH: number; inkSpanPx: number } {
  const lum = new Float32Array(scaledW * recH);
  let minLum = 255;
  let maxLum = 0;
  const borderLums: number[] = [];
  const yStep = fastMode ? 2 : 1;

  for (let y = 0; y < recH; y += yStep) {
    for (let x = 0; x < scaledW; x++) {
      const o = (y * scaledW + x) * 4;
      const l = 0.299 * cropRgba[o] + 0.587 * cropRgba[o + 1] + 0.114 * cropRgba[o + 2];
      lum[y * scaledW + x] = l;
      if (l < minLum) minLum = l;
      if (l > maxLum) maxLum = l;
      if (y === 0 || y >= recH - yStep) borderLums.push(l);
    }
  }

  borderLums.sort((a, b) => a - b);
  const bgLum = borderLums.length > 0 ? borderLums[Math.floor(borderLums.length * 0.65)] : maxLum;
  const contrast = Math.max(0, bgLum - minLum);
  if (contrast < 16) {
    return {
      colDark: new Uint8Array(scaledW),
      colMidDark: new Uint8Array(scaledW),
      glyphH: recH * 0.65,
      inkSpanPx: 0,
    };
  }

  const rowThresh = Math.max(10, contrast * 0.26);
  const rowCounts = new Int32Array(recH);
  let gy0 = recH;
  let gy1 = -1;
  const minRowDarkCols = Math.max(2, Math.floor(scaledW * 0.005));

  for (let y = 0; y < recH; y += yStep) {
    let darkCount = 0;
    for (let x = 0; x < scaledW; x++) {
      if (bgLum - lum[y * scaledW + x] >= rowThresh) darkCount++;
    }
    rowCounts[y] = darkCount;
    if (darkCount >= minRowDarkCols) {
      if (y < gy0) gy0 = y;
      if (y > gy1) gy1 = y;
    }
  }

  if (gy1 < gy0) {
    gy0 = Math.floor(recH * 0.15);
    gy1 = Math.ceil(recH * 0.85);
  }
  const glyphH = Math.max(10, gy1 - gy0 + 1);

  let maxRowCount = 1;
  for (let y = gy0; y <= gy1; y += yStep) {
    if (rowCounts[y] > maxRowCount) maxRowCount = rowCounts[y];
  }

  let coreY0 = gy1;
  let coreY1 = gy0;
  for (let y = gy0; y <= gy1; y += yStep) {
    if (rowCounts[y] >= maxRowCount * 0.35) {
      if (y < coreY0) coreY0 = y;
      if (y > coreY1) coreY1 = y;
    }
  }
  if (coreY1 <= coreY0) {
    coreY0 = gy0 + Math.floor(glyphH * 0.25);
    coreY1 = gy1 - Math.floor(glyphH * 0.2);
  }

  const colThresh = Math.max(12, contrast * 0.25);
  const colDark = new Uint8Array(scaledW);
  const colMidDark = new Uint8Array(scaledW);
  let firstDarkCol = scaledW;
  let lastDarkCol = -1;

  for (let x = 0; x < scaledW; x++) {
    let fullDark = false;
    let midDark = false;
    for (let y = gy0; y <= gy1; y += yStep) {
      const d = bgLum - lum[y * scaledW + x];
      if (d >= colThresh) {
        fullDark = true;
        if (y >= coreY0 && y <= coreY1) {
          midDark = true;
          break;
        }
      }
    }
    if (fullDark) {
      colDark[x] = 1;
      if (x < firstDarkCol) firstDarkCol = x;
      if (x > lastDarkCol) lastDarkCol = x;
    }
    if (midDark) colMidDark[x] = 1;
  }

  const inkSpanPx = lastDarkCol >= firstDarkCol ? lastDarkCol - firstDarkCol + 1 : 0;
  return { colDark, colMidDark, glyphH, inkSpanPx };
}

function longestZeroRun(arr: Uint8Array, x0: number, x1: number): number {
  let cur = 0;
  let best = 0;
  for (let x = x0; x < x1; x++) {
    if (arr[x] === 0) {
      cur++;
      if (cur > best) best = cur;
    } else {
      cur = 0;
    }
  }
  return best;
}

const COMMON_NON_WORD_SUFFIX_FRAGMENTS = new Set([
  'iness',
  'tion',
  'tions',
  'sion',
  'sions',
  'ment',
  'ments',
  'ance',
  'ances',
  'ence',
  'ences',
  'ious',
  'eous',
  'tial',
  'cial',
  'ing',
  'ings',
  'ably',
  'ibly',
  'edly',
]);

interface ExtractedCharTransition {
  ch: string;
  sawNativeSpaceBefore: boolean;
  gapRatioRef: number;
  spProbBefore: number;
  stepDiffBefore: number;
  punctBlocked: boolean;
  isNumericDotOrCommaPair: boolean;
  isQuotePair: boolean;
  isDigitPair: boolean;
  isShortCodeDigitPair: boolean;
}

interface ExtractedCropDecode {
  confidence: number;
  glyphH: number;
  estCharWidthPx: number;
  refScalePx: number;
  transitions: ExtractedCharTransition[];
}

function extractCropSpacingCandidates(
  logits: Float32Array,
  steps: number,
  vocabSize: number,
  dict: string[],
  resizedCrop?: Uint8ClampedArray,
  scaledW?: number,
  recH?: number,
  recW?: number,
  fastSpacingAnalysis = false
): ExtractedCropDecode {
  const hasTrailingSpaceToken = vocabSize === dict.length + 2;
  const spaceTokenIdx = dict.length + 1;

  // PP-OCRv4 ONNX recognition outputs normalized softmax probabilities in [0, 1],
  // whereas some variants emit raw logits. Detect on row 0 to avoid double-softmaxing.
  let row0Sum = 0;
  let row0Min = Infinity;
  if (steps > 0) {
    for (let c = 0; c < vocabSize; c++) {
      const v = logits[c];
      row0Sum += v;
      if (v < row0Min) row0Min = v;
    }
  }
  const isAlreadySoftmax = steps > 0 && row0Min >= -1e-4 && Math.abs(row0Sum - 1) < 0.05;

  const getTokenProb = (base: number, idx: number, bestLogit: number): number => {
    if (isAlreadySoftmax) {
      return Math.max(0, Math.min(1, logits[base + idx]));
    }
    let expSum = 0;
    for (let c = 0; c < vocabSize; c++) {
      expSum += Math.exp(Math.max(-30, logits[base + c] - bestLogit));
    }
    return Math.exp(Math.max(-30, logits[base + idx] - bestLogit)) / Math.max(1, expSum);
  };

  interface EmittedToken {
    ch: string;
    step: number;
    endStep: number;
    maxSpaceProbAfter: number;
    isNativeSpace: boolean;
  }

  const emitted: EmittedToken[] = [];
  let lastIdx = -1;
  let probSum = 0;
  let charCount = 0;
  let nonSpaceCount = 0;

  for (let t = 0; t < steps; t++) {
    const base = t * vocabSize;
    let bestIdx = 0;
    let bestLogit = -Infinity;
    for (let c = 0; c < vocabSize; c++) {
      const v = logits[base + c];
      if (v > bestLogit) {
        bestLogit = v;
        bestIdx = c;
      }
    }

    const spaceProbAtT = hasTrailingSpaceToken ? getTokenProb(base, spaceTokenIdx, bestLogit) : 0;

    if (bestIdx !== 0 && bestIdx !== lastIdx) {
      let ch = '';
      if (bestIdx >= 1 && bestIdx <= dict.length) {
        ch = dict[bestIdx - 1];
      } else if (hasTrailingSpaceToken && bestIdx === spaceTokenIdx) {
        ch = ' ';
      }

      if (ch) {
        const prob = isAlreadySoftmax
          ? Math.max(0, Math.min(1, bestLogit))
          : getTokenProb(base, bestIdx, bestLogit);
        probSum += prob;
        charCount++;
        if (ch !== ' ') nonSpaceCount++;
        emitted.push({
          ch,
          step: t,
          endStep: t,
          maxSpaceProbAfter: 0,
          isNativeSpace: ch === ' ',
        });
      }
    } else if (bestIdx !== 0 && bestIdx === lastIdx && emitted.length > 0) {
      emitted[emitted.length - 1].endStep = t;
    }

    if (emitted.length > 0 && bestIdx !== spaceTokenIdx) {
      const lastEmitted = emitted[emitted.length - 1];
      if (!lastEmitted.isNativeSpace && spaceProbAtT > lastEmitted.maxSpaceProbAfter) {
        lastEmitted.maxSpaceProbAfter = spaceProbAtT;
      }
    }

    lastIdx = bestIdx;
  }

  const spInfo =
    resizedCrop && scaledW && recH && recW
      ? analyzeCropSpacing(resizedCrop, scaledW, recH, fastSpacingAnalysis)
      : null;
  const glyphH = spInfo?.glyphH ?? (recH ? recH * 0.72 : 34);
  const estCharWidthPx =
    spInfo && nonSpaceCount >= 3 && spInfo.inkSpanPx > 0
      ? Math.max(glyphH * 0.28, Math.min(glyphH * 0.88, spInfo.inkSpanPx / nonSpaceCount))
      : glyphH * 0.48;
  const refScalePx = 0.55 * glyphH + 0.45 * estCharWidthPx;
  const stridePx = recW ? recW / Math.max(1, steps) : 8;

  const transitions: ExtractedCharTransition[] = [];
  let prevNonSpace: EmittedToken | null = null;
  let prevPrevChar = '';
  let sawNativeSpaceSincePrev = false;

  for (const tok of emitted) {
    if (tok.isNativeSpace) {
      sawNativeSpaceSincePrev = true;
      continue;
    }

    let gapRatioRef = 0;
    let spProbBefore = 0;
    let stepDiffBefore = 0;
    let punctBlocked = false;
    let isNumericDotOrCommaPair = false;
    let isQuotePair = false;
    let isDigitPair = false;
    let isShortCodeDigitPair = false;

    if (prevNonSpace) {
      spProbBefore = prevNonSpace.maxSpaceProbAfter;
      stepDiffBefore = tok.step - prevNonSpace.endStep;
      if (spInfo && scaledW) {
        const wx0 = Math.max(0, Math.floor(prevNonSpace.endStep * stridePx));
        const wx1 = Math.min(scaledW, Math.ceil((tok.step + 1) * stridePx));
        const fullGapPx = longestZeroRun(spInfo.colDark, wx0, wx1);
        const midGapPx = longestZeroRun(spInfo.colMidDark, wx0, wx1);
        const hasOverhangShape =
          /[LTVWYFPr17]/.test(prevNonSpace.ch) || /[JTAVWY17]/.test(tok.ch);
        const useFullOnly =
          hasOverhangShape ||
          /^[.,_'"‘’“”`]$/.test(prevNonSpace.ch) ||
          /^[.,_'"‘’“”`]$/.test(tok.ch) ||
          fullGapPx < glyphH * 0.27;
        const effectiveGapPx = useFullOnly
          ? fullGapPx
          : Math.max(fullGapPx, Math.min(midGapPx, Math.round(fullGapPx * 1.1)));
        gapRatioRef = effectiveGapPx / Math.max(10, refScalePx);
      } else {
        gapRatioRef = sawNativeSpaceSincePrev ? BASE_SPACE_GAP_RATIO * 1.25 : 0;
      }

      const punctBlocksBefore = NO_SPACE_BEFORE_RE.test(tok.ch);
      const punctBlocksAfter = NO_SPACE_AFTER_RE.test(prevNonSpace.ch);
      isNumericDotOrCommaPair =
        /[.,:/-]/.test(prevNonSpace.ch) && /\d/.test(prevPrevChar) && /\d/.test(tok.ch);
      const isQuoteInternal =
        (tok.ch === "'" || tok.ch === '"') && /[A-Za-z0-9]/.test(prevNonSpace.ch);
      const isAfterOpeningQuote =
        (prevNonSpace.ch === "'" || prevNonSpace.ch === '"') &&
        /[A-Za-z0-9]/.test(tok.ch) &&
        (!prevPrevChar || NO_SPACE_AFTER_RE.test(prevPrevChar) || prevPrevChar === ' ');
      isQuotePair = isQuoteInternal || isAfterOpeningQuote;
      isDigitPair = /\d/.test(prevNonSpace.ch) && /\d/.test(tok.ch);
      isShortCodeDigitPair =
        /[A-Z]/.test(prevNonSpace.ch) &&
        (!prevPrevChar || !/[A-Za-z0-9]/.test(prevPrevChar)) &&
        /\d/.test(tok.ch);
      punctBlocked = punctBlocksBefore || punctBlocksAfter;
      prevPrevChar = prevNonSpace.ch;
    }

    transitions.push({
      ch: tok.ch,
      sawNativeSpaceBefore: prevNonSpace ? sawNativeSpaceSincePrev : false,
      gapRatioRef,
      spProbBefore,
      stepDiffBefore,
      punctBlocked,
      isNumericDotOrCommaPair,
      isQuotePair,
      isDigitPair,
      isShortCodeDigitPair,
    });

    prevNonSpace = tok;
    sawNativeSpaceSincePrev = false;
  }

  return {
    confidence: charCount > 0 ? Math.max(0, Math.min(1, probSum / charCount)) : 0,
    glyphH,
    estCharWidthPx,
    refScalePx,
    transitions,
  };
}

function isLikelyOverSplitFragment(
  leftWord: string,
  rightWord: string,
  boundaryGapRatio: number,
  effectiveRatioThreshold: number
): boolean {
  // Short numeric fragments split across side-bearings (e.g., "1 0", "2 0%", "4 7%")
  const leftNumMatch = leftWord.match(/^([($£€¥#]?)(\d{1,3})$/);
  const rightNumMatch = rightWord.match(/^(\d{1,2})([%°.,)\]]?)$/);
  if (leftNumMatch && rightNumMatch && boundaryGapRatio < effectiveRatioThreshold * 1.55) {
    return true;
  }

  const leftMatch = leftWord.match(/^[^A-Za-z0-9]*([A-Za-z]+)$/);
  const rightMatch = rightWord.match(/^([A-Za-z]+)[^A-Za-z0-9]*$/);
  if (!leftMatch || !rightMatch) return false;
  const leftAlpha = leftMatch[1];
  const rightAlpha = rightMatch[1];

  const isVowellessLower = /^[a-z]{2,}$/.test(rightAlpha) && !/[aeiouy]/.test(rightAlpha);
  const isKnownSuffixFragment = COMMON_NON_WORD_SUFFIX_FRAGMENTS.has(rightAlpha);

  // Never merge across a clear, generous word space (allow slightly more slack for impossible fragments like "L td")
  const maxMergeRatio =
    isVowellessLower || isKnownSuffixFragment
      ? effectiveRatioThreshold * 1.55
      : effectiveRatioThreshold * 1.25;
  if (boundaryGapRatio >= maxMergeRatio) return false;

  // Stray trailing 1-letter lowercase fragment (e.g., "repor t", "repor t.", "busines s") excluding "a" / "i"
  if (rightAlpha.length === 1 && /^[b-hj-z]$/.test(rightAlpha)) {
    return true;
  }
  // Stray uppercase 1-letter trailing fragment only when left token is all-caps (e.g., "INC L")
  if (
    rightAlpha.length === 1 &&
    /^[B-HJ-Z]$/.test(rightAlpha) &&
    leftAlpha.length >= 2 &&
    /^[A-Z]+$/.test(leftAlpha)
  ) {
    return true;
  }

  // Stray trailing 2-letter lowercase non-word fragment (e.g., "L td", "L td,", "offic e")
  if (
    rightAlpha.length === 2 &&
    /^[a-z]{2}$/.test(rightAlpha) &&
    !COMMON_2_LETTER_LOWER_WORDS.has(rightAlpha)
  ) {
    return true;
  }

  // Stray leading 1-letter split fragment followed by lowercase suffix (e.g., "w ord", "L td")
  if (
    leftAlpha.length === 1 &&
    /^[B-HJ-Zb-z]$/.test(leftAlpha) &&
    /^[a-z]{2,}$/.test(rightAlpha) &&
    !COMMON_2_LETTER_LOWER_WORDS.has(rightAlpha)
  ) {
    return true;
  }

  // Clear non-word suffix or vowelless fragment split from preceding stem (e.g., "Bus iness", "informa tion")
  if ((isKnownSuffixFragment || isVowellessLower) && leftAlpha.length >= 2) {
    return true;
  }

  return false;
}

function evaluateDecodedSpacing(
  extracted: ExtractedCropDecode,
  spaceGapMultiplier: number
): { text: string; confidence: number; overSplitMergedCount: number } {
  const mult = clampSpaceGapMultiplier(spaceGapMultiplier);
  const effectiveThreshold = BASE_SPACE_GAP_RATIO * mult;
  const { transitions, confidence } = extracted;

  if (transitions.length === 0) {
    return { text: '', confidence, overSplitMergedCount: 0 };
  }

  // Step 1: initial per-transition space decision
  const spaceBefore: boolean[] = new Array(transitions.length).fill(false);
  for (let i = 1; i < transitions.length; i++) {
    const tr = transitions[i];
    const blocked =
      tr.punctBlocked ||
      (tr.isNumericDotOrCommaPair && tr.gapRatioRef < effectiveThreshold * 1.35 && tr.spProbBefore < 0.12) ||
      (tr.isQuotePair && tr.gapRatioRef < effectiveThreshold * 1.05);

    if (blocked) {
      spaceBefore[i] = false;
      continue;
    }

    if (tr.isDigitPair) {
      if (
        tr.gapRatioRef >= effectiveThreshold * 1.48 ||
        (tr.sawNativeSpaceBefore && tr.gapRatioRef >= effectiveThreshold * 1.22) ||
        (tr.gapRatioRef >= effectiveThreshold * 1.18 && tr.spProbBefore >= 0.18 && tr.stepDiffBefore >= 2)
      ) {
        spaceBefore[i] = true;
      }
      continue;
    }

    if (tr.isShortCodeDigitPair) {
      if (
        tr.gapRatioRef >= effectiveThreshold * 1.32 ||
        (tr.sawNativeSpaceBefore && tr.gapRatioRef >= effectiveThreshold * 1.05)
      ) {
        spaceBefore[i] = true;
      }
      continue;
    }

    if (tr.sawNativeSpaceBefore) {
      // Reject obvious native CTC space misfires when visual gap is tiny intra-letter spacing
      spaceBefore[i] = tr.gapRatioRef >= Math.max(effectiveThreshold * 0.48, 0.16);
      continue;
    }

    const probAssistThresh = Math.max(effectiveThreshold * 0.74, BASE_SPACE_GAP_RATIO * 0.52);
    const strongProbThresh = Math.max(effectiveThreshold * 0.62, BASE_SPACE_GAP_RATIO * 0.42);
    if (
      tr.gapRatioRef >= effectiveThreshold ||
      (tr.gapRatioRef >= probAssistThresh && tr.spProbBefore >= 0.06) ||
      (tr.gapRatioRef >= strongProbThresh && tr.spProbBefore >= 0.14 && tr.stepDiffBefore >= 2)
    ) {
      spaceBefore[i] = true;
    }
  }

  // Step 2: light fragment cleanup for stray over-splits without wide gaps
  let overSplitMergedCount = 0;
  interface TokenSpan {
    text: string;
    startIdx: number;
    spaceBeforeStart: boolean;
    gapRatioBefore: number;
  }

  const tokens: TokenSpan[] = [];
  let curText = transitions[0].ch;
  let curStartIdx = 0;
  let curSpaceBefore = false;
  let curGapRatioBefore = 0;

  for (let i = 1; i < transitions.length; i++) {
    if (spaceBefore[i]) {
      tokens.push({
        text: curText,
        startIdx: curStartIdx,
        spaceBeforeStart: curSpaceBefore,
        gapRatioBefore: curGapRatioBefore,
      });
      curText = transitions[i].ch;
      curStartIdx = i;
      curSpaceBefore = true;
      curGapRatioBefore = transitions[i].gapRatioRef;
    } else {
      curText += transitions[i].ch;
    }
  }
  tokens.push({
    text: curText,
    startIdx: curStartIdx,
    spaceBeforeStart: curSpaceBefore,
    gapRatioBefore: curGapRatioBefore,
  });

  const mergedTokens: TokenSpan[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const curTok = tokens[i];
    if (mergedTokens.length > 0 && curTok.spaceBeforeStart) {
      const prevTok = mergedTokens[mergedTokens.length - 1];
      if (
        isLikelyOverSplitFragment(
          prevTok.text,
          curTok.text,
          curTok.gapRatioBefore,
          effectiveThreshold
        )
      ) {
        prevTok.text += curTok.text;
        overSplitMergedCount++;
        continue;
      }
    }
    mergedTokens.push({ ...curTok });
  }

  const text = mergedTokens.map((t) => t.text).join(' ').trim();
  return {
    text,
    confidence,
    overSplitMergedCount,
  };
}

interface CachedPageCropEntry {
  boxIdx: number;
  x: number;
  y: number;
  width: number;
  height: number;
  boxScore: number;
  angleDeg: number;
  lineIndex: number;
  extracted: ExtractedCropDecode;
}

interface CachedPageDecodeData {
  pageNumber: number;
  baseDiagnostics: Omit<
    WorkerOcrDiagnostics,
    | 'blocksWithSpacesCount'
    | 'recognizedBlockCount'
    | 'spaceGapMultiplier'
    | 'spaceBaseRatioThreshold'
    | 'spaceEffectiveRatioThreshold'
    | 'spaceEstimatedCharWidthPx'
    | 'spaceAvgGlyphHeightPx'
    | 'spaceOverSplitMergedCount'
  >;
  spaceEstimatedCharWidthPx: number | null;
  spaceAvgGlyphHeightPx: number | null;
  crops: CachedPageCropEntry[];
}

const cachedPageDecodes = new Map<string, CachedPageDecodeData>();

function cachePageDecode(key: string, data: CachedPageDecodeData): void {
  if (cachedPageDecodes.has(key)) {
    cachedPageDecodes.delete(key);
  }
  cachedPageDecodes.set(key, data);
  while (cachedPageDecodes.size > 8) {
    const oldestKey = cachedPageDecodes.keys().next().value;
    if (oldestKey !== undefined) cachedPageDecodes.delete(oldestKey);
    else break;
  }
}

function buildBlocksFromCachedDecode(
  data: CachedPageDecodeData,
  spaceGapMultiplier: number
): { blocks: OcrResultBlock[]; diagnostics: WorkerOcrDiagnostics } {
  const mult = clampSpaceGapMultiplier(spaceGapMultiplier);
  const blocks: OcrResultBlock[] = [];
  let blocksWithSpacesCount = 0;
  let spaceOverSplitMergedCount = 0;

  for (const c of data.crops) {
    const evaluated = evaluateDecodedSpacing(c.extracted, mult);
    spaceOverSplitMergedCount += evaluated.overSplitMergedCount;
    if (!evaluated.text) continue;
    if (evaluated.text.includes(' ')) {
      blocksWithSpacesCount++;
    }
    blocks.push({
      id: `ocr-${data.pageNumber}-${c.boxIdx}-${Math.random().toString(36).slice(2, 6)}`,
      pageNumber: data.pageNumber,
      text: evaluated.text,
      x: c.x,
      y: c.y,
      width: c.width,
      height: c.height,
      confidence: Number((evaluated.confidence || c.boxScore).toFixed(3)),
      angleDeg: c.angleDeg,
      source: 'onnx-browser',
      lineIndex: c.lineIndex,
    });
  }

  return {
    blocks,
    diagnostics: {
      ...data.baseDiagnostics,
      recognizedBlockCount: blocks.length,
      blocksWithSpacesCount,
      spaceGapMultiplier: mult,
      spaceBaseRatioThreshold: BASE_SPACE_GAP_RATIO,
      spaceEffectiveRatioThreshold: Number((BASE_SPACE_GAP_RATIO * mult).toFixed(3)),
      spaceEstimatedCharWidthPx: data.spaceEstimatedCharWidthPx,
      spaceAvgGlyphHeightPx: data.spaceAvgGlyphHeightPx,
      spaceOverSplitMergedCount,
    },
  };
}

async function runDbNetOnRgba(
  detSession: ort.InferenceSession,
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  maxSide: number,
  boxOptions?: { thresh?: number; minBoxScore?: number }
): Promise<{
  detW: number;
  detH: number;
  outW: number;
  outH: number;
  boxes: DetectedTextBox[];
}> {
  const longest = Math.max(width, height);
  const ratio = longest > maxSide ? maxSide / longest : 1;
  const detW = Math.max(32, Math.round((width * ratio) / 32) * 32);
  const detH = Math.max(32, Math.round((height * ratio) / 32) * 32);
  const detRgba = resizeRgbaBilinear(rgba, width, height, detW, detH);

  const planeSize = detW * detH;
  const detInputData = new Float32Array(3 * planeSize);
  const meanB = 0.406;
  const meanG = 0.456;
  const meanR = 0.485;
  const stdB = 0.225;
  const stdG = 0.224;
  const stdR = 0.229;

  for (let i = 0; i < planeSize; i++) {
    const o = i * 4;
    const r = detRgba[o] / 255;
    const g = detRgba[o + 1] / 255;
    const b = detRgba[o + 2] / 255;
    detInputData[i] = (b - meanB) / stdB;
    detInputData[planeSize + i] = (g - meanG) / stdG;
    detInputData[2 * planeSize + i] = (r - meanR) / stdR;
  }

  const detInputName = detSession.inputNames[0];
  const detOutputName = detSession.outputNames[0];
  const detTensor = new ort.Tensor('float32', detInputData, [1, 3, detH, detW]);
  const detResult = await detSession.run({ [detInputName]: detTensor });
  const probTensor = detResult[detOutputName];
  const probData = probTensor.data as Float32Array;
  const outH = probTensor.dims[2] ?? detH;
  const outW = probTensor.dims[3] ?? detW;

  const boxes = extractDetBoxes(probData, outW, outH, width, height, boxOptions);
  return { detW, detH, outW, outH, boxes };
}

function rotateRgbaOrtho(
  src: Uint8ClampedArray,
  w: number,
  h: number,
  deltaDeg: 0 | 90 | 180 | 270
): { rgba: Uint8ClampedArray; width: number; height: number } {
  if (deltaDeg === 0) return { rgba: src, width: w, height: h };
  const dstW = deltaDeg === 90 || deltaDeg === 270 ? h : w;
  const dstH = deltaDeg === 90 || deltaDeg === 270 ? w : h;
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let nx = x;
      let ny = y;
      if (deltaDeg === 90) {
        nx = h - 1 - y;
        ny = x;
      } else if (deltaDeg === 180) {
        nx = w - 1 - x;
        ny = h - 1 - y;
      } else if (deltaDeg === 270) {
        nx = y;
        ny = w - 1 - x;
      }
      const sOff = (y * w + x) * 4;
      const dOff = (ny * dstW + nx) * 4;
      out[dOff] = src[sOff];
      out[dOff + 1] = src[sOff + 1];
      out[dOff + 2] = src[sOff + 2];
      out[dOff + 3] = src[sOff + 3];
    }
  }
  return { rgba: out, width: dstW, height: dstH };
}

async function recognizePageOnnx(params: {
  docKey?: string;
  jobId: string;
  pageNumber: number;
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  speedMode: OcrSpeedMode;
  spaceGapMultiplier?: number;
}): Promise<{ blocks: OcrResultBlock[]; cancelled: boolean; diagnostics?: WorkerOcrDiagnostics }> {
  const { docKey, jobId, pageNumber, rgba, width, height, speedMode, spaceGapMultiplier } = params;
  const effectiveMultiplier = clampSpaceGapMultiplier(spaceGapMultiplier);
  if (isJobCancelled(jobId)) return { blocks: [], cancelled: true };

  const tier = getOcrTierConfig(speedMode);
  const tWorkerStart = performance.now();
  const sessionCacheHit = detSessionReady && recSessionReady && dictReady;
  const tModelStart = performance.now();
  const [detSession, recSession, dict] = await Promise.all([
    getDetSession(),
    getRecSession(),
    getDictionary(),
  ]);
  const modelLoadMs = Math.round(performance.now() - tModelStart);
  const modelAssetReadMs = sessionCacheHit
    ? 0
    : Math.max(lastDetAssetReadMs, lastRecAssetReadMs, lastDictReadMs);
  const modelSessionCreateMs = sessionCacheHit
    ? 0
    : Math.max(0, modelLoadMs - modelAssetReadMs);
  if (isJobCancelled(jobId)) return { blocks: [], cancelled: true };

  const tDetStart = performance.now();
  const { detW, detH, outW, outH, boxes: rawBoxes } = await runDbNetOnRgba(
    detSession,
    rgba,
    width,
    height,
    tier.detMaxSide,
    { thresh: tier.detThresh, minBoxScore: tier.minBoxScore }
  );
  if (isJobCancelled(jobId)) return { blocks: [], cancelled: true };

  const orderedBoxes = assignReadingOrder(rawBoxes);
  const detMs = Math.round(performance.now() - tDetStart);

  const cfg = getOcrModelConfig();
  const buildModelAssetsSnapshot = (): OcrModelAssetStatus[] =>
    (['det', 'rec', 'dict'] as const).map((assetKey) => {
      const urls =
        assetKey === 'det' ? cfg.detUrls : assetKey === 'rec' ? cfg.recUrls : cfg.dictUrls;
      return (
        loadedAssetMeta[assetKey] || {
          asset: assetKey,
          urls: [...urls],
          source: 'unknown',
          cachedInIndexedDb: false,
          byteLength: null,
          updatedAt: null,
        }
      );
    });

  const targetRecH = 48;
  const maxRecW = tier.maxRecW;

  if (orderedBoxes.length === 0) {
    return {
      blocks: [],
      cancelled: false,
      diagnostics: {
        detMaxSide: tier.detMaxSide,
        detWidthPx: detW,
        detHeightPx: detH,
        detProbMapWidth: outW,
        detProbMapHeight: outH,
        rawBoxCount: 0,
        recognizedBlockCount: 0,
        skippedNoiseBoxesCount: 0,
        cappedBoxesCount: 0,
        recTargetH: targetRecH,
        recMaxW: maxRecW,
        recWidthScale: tier.recWidthScale,
        recBatchSize: tier.recBatchSize,
        recBatchCount: 0,
        recMinTensorW: null,
        recMaxTensorW: null,
        recAvgTensorW: null,
        recMinCropPx: null,
        recMaxCropPx: null,
        modelLoadMs,
        modelAssetReadMs,
        modelSessionCreateMs,
        sessionCacheHit,
        detMs,
        recMs: 0,
        workerTotalMs: Math.round(performance.now() - tWorkerStart),
        backendProvider: 'wasm',
        wasmUrl: resolvedWasmUrl,
        wasmNumThreads: Number(ort.env.wasm.numThreads ?? 1),
        wasmSimd: Boolean(ort.env.wasm.simd ?? true),
        wasmProxy: Boolean(ort.env.wasm.proxy ?? false),
        assetVersion: cfg.assetVersion,
        dictLength: dict.length,
        recVocabSize: null,
        hasTrailingSpaceToken: null,
        spaceTokenIndex: null,
        blocksWithSpacesCount: 0,
        spaceGapMultiplier: effectiveMultiplier,
        spaceBaseRatioThreshold: BASE_SPACE_GAP_RATIO,
        spaceEffectiveRatioThreshold: Number((BASE_SPACE_GAP_RATIO * effectiveMultiplier).toFixed(3)),
        spaceEstimatedCharWidthPx: null,
        spaceAvgGlyphHeightPx: null,
        spaceOverSplitMergedCount: 0,
        modelAssets: buildModelAssetsSnapshot(),
      },
    };
  }

  const tRecStart = performance.now();
  const recInputName = recSession.inputNames[0];
  const recOutputName = recSession.outputNames[0];

  interface CandidateCropPlan {
    idx: number;
    box: (typeof orderedBoxes)[number];
    bw: number;
    bh: number;
    scaledW: number;
    recW: number;
    contentScore: number;
  }

  let skippedNoiseBoxesCount = 0;
  let cappedBoxesCount = 0;
  const candidatePlans: CandidateCropPlan[] = [];

  for (let idx = 0; idx < orderedBoxes.length; idx++) {
    const box = orderedBoxes[idx];
    const bw = box.x1 - box.x0;
    const bh = box.y1 - box.y0;
    if (bw <= 0 || bh <= 0) continue;

    if (
      (tier.minBoxWidthPx && bw < tier.minBoxWidthPx) ||
      (tier.minBoxHeightPx && bh < tier.minBoxHeightPx)
    ) {
      skippedNoiseBoxesCount++;
      continue;
    }

    const scaledW = Math.max(
      24,
      Math.min(maxRecW, Math.round((bw * targetRecH * tier.recWidthScale) / bh))
    );
    const recW = Math.ceil(scaledW / tier.recQuantStep) * tier.recQuantStep;
    const contentScore = bw * Math.min(2.2, Math.max(0.7, bh / 14)) * box.score;
    candidatePlans.push({ idx, box, bw, bh, scaledW, recW, contentScore });
  }

  const selectedPlans = candidatePlans;

  interface PreparedCrop {
    idx: number;
    box: (typeof orderedBoxes)[number];
    bw: number;
    bh: number;
    scaledW: number;
    recW: number;
    resizedCrop: Uint8ClampedArray;
  }

  const prepared: PreparedCrop[] = [];
  let recMinTensorW = Infinity;
  let recMaxTensorW = 0;
  let recTensorWSum = 0;
  let recTensorCount = 0;
  let minCropArea = Infinity;
  let maxCropArea = 0;
  let recMinCropPx: string | null = null;
  let recMaxCropPx: string | null = null;

  for (const plan of selectedPlans) {
    const { idx, box, bw, bh, scaledW, recW } = plan;
    const cropArea = bw * bh;
    if (cropArea < minCropArea) {
      minCropArea = cropArea;
      recMinCropPx = `${bw}×${bh}`;
    }
    if (cropArea > maxCropArea) {
      maxCropArea = cropArea;
      recMaxCropPx = `${bw}×${bh}`;
    }

    const cropRgba = new Uint8ClampedArray(bw * bh * 4);
    for (let cy = 0; cy < bh; cy++) {
      const srcStart = ((box.y0 + cy) * width + box.x0) * 4;
      const dstStart = cy * bw * 4;
      cropRgba.set(rgba.subarray(srcStart, srcStart + bw * 4), dstStart);
    }

    recMinTensorW = Math.min(recMinTensorW, recW);
    recMaxTensorW = Math.max(recMaxTensorW, recW);
    recTensorWSum += recW;
    recTensorCount++;

    const resizedCrop = resizeRgbaBilinear(cropRgba, bw, bh, scaledW, targetRecH);
    prepared.push({ idx, box, bw, bh, scaledW, recW, resizedCrop });
  }

  // Group into width-similar batches sorted by recW so batching speeds up inference without excessive padding
  const byWidth = [...prepared].sort((a, b) => a.recW - b.recW || a.idx - b.idx);
  const batches: PreparedCrop[][] = [];
  let curBatch: PreparedCrop[] = [];
  for (const item of byWidth) {
    if (curBatch.length === 0) {
      curBatch.push(item);
      continue;
    }
    const minBatchW = curBatch[0].recW;
    const widthDeltaOk =
      item.recW - minBatchW <= Math.max(64, Math.round(minBatchW * tier.batchWidthSlackRatio));
    if (curBatch.length < tier.recBatchSize && widthDeltaOk) {
      curBatch.push(item);
    } else {
      batches.push(curBatch);
      curBatch = [item];
    }
  }
  if (curBatch.length > 0) batches.push(curBatch);

  const fillCropTensorSlice = (
    dst: Float32Array,
    planeOffset: number,
    batchW: number,
    item: PreparedCrop
  ) => {
    const plane = targetRecH * batchW;
    const { resizedCrop, scaledW } = item;
    for (let y = 0; y < targetRecH; y++) {
      const rowDst = planeOffset + y * batchW;
      const rowSrc = y * scaledW * 4;
      for (let x = 0; x < scaledW; x++) {
        const sIdx = rowSrc + x * 4;
        const r = (resizedCrop[sIdx] / 255 - 0.5) / 0.5;
        const g = (resizedCrop[sIdx + 1] / 255 - 0.5) / 0.5;
        const b = (resizedCrop[sIdx + 2] / 255 - 0.5) / 0.5;
        dst[rowDst + x] = b;
        dst[plane + rowDst + x] = g;
        dst[2 * plane + rowDst + x] = r;
      }
      // Remaining x in [scaledW..batchW) stays 0 (Float32Array zero-initialized neutral padding)
    }
  };

  let recVocabSize: number | null = null;
  let blocksWithSpacesCount = 0;
  let estCharWidthSum = 0;
  let glyphHSum = 0;
  let spaceOverSplitMergedCount = 0;
  let recBatchCount = 0;

  const decodedByIdx = new Map<
    number,
    { entry: CachedPageCropEntry; block: OcrResultBlock | null }
  >();

  const processRecognizedSlice = (
    item: PreparedCrop,
    logitsSlice: Float32Array,
    steps: number,
    vocabSize: number,
    effectiveTensorW: number
  ) => {
    const { idx, box, bw, bh, scaledW, resizedCrop } = item;
    const extracted = extractCropSpacingCandidates(
      logitsSlice,
      steps,
      vocabSize,
      dict,
      resizedCrop,
      scaledW,
      targetRecH,
      effectiveTensorW,
      tier.fastSpacingAnalysis
    );
    estCharWidthSum += extracted.estCharWidthPx;
    glyphHSum += extracted.glyphH;

    const decoded = evaluateDecodedSpacing(extracted, effectiveMultiplier);
    spaceOverSplitMergedCount += decoded.overSplitMergedCount;

    const normX = Math.max(0, Math.min(1, box.x0 / width));
    const normY = Math.max(0, Math.min(1, box.y0 / height));
    const normW = Math.max(0.002, Math.min(1 - box.x0 / width, bw / width));
    const normH = Math.max(0.004, Math.min(1 - box.y0 / height, bh / height));

    const entry: CachedPageCropEntry = {
      boxIdx: idx,
      x: normX,
      y: normY,
      width: normW,
      height: normH,
      boxScore: box.score,
      angleDeg: box.angleDeg,
      lineIndex: box.lineIndex,
      extracted,
    };

    const block: OcrResultBlock | null = decoded.text
      ? {
          id: `ocr-${pageNumber}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
          pageNumber,
          text: decoded.text,
          x: normX,
          y: normY,
          width: normW,
          height: normH,
          confidence: Number((decoded.confidence || box.score).toFixed(3)),
          angleDeg: box.angleDeg,
          source: 'onnx-browser',
          lineIndex: box.lineIndex,
        }
      : null;

    if (block && block.text.includes(' ')) {
      blocksWithSpacesCount++;
    }
    decodedByIdx.set(idx, { entry, block });
  };

  for (const batch of batches) {
    if (isJobCancelled(jobId)) return { blocks: [], cancelled: true };
    const bSize = batch.length;
    const batchW = batch[bSize - 1].recW;
    const singlePlane = 3 * targetRecH * batchW;

    let batchSucceeded = false;
    if (bSize > 1) {
      try {
        const batchData = new Float32Array(bSize * singlePlane);
        for (let bIdx = 0; bIdx < bSize; bIdx++) {
          fillCropTensorSlice(batchData, bIdx * singlePlane, batchW, batch[bIdx]);
        }
        const recTensor = new ort.Tensor('float32', batchData, [bSize, 3, targetRecH, batchW]);
        const recOut = await recSession.run({ [recInputName]: recTensor });
        const outTensor = recOut[recOutputName];
        const dims = outTensor.dims;
        const outB = dims[0] ?? 0;
        const steps = dims[1] ?? 0;
        const vocabSize = dims[2] ?? 0;
        if (outB === bSize && steps > 0 && vocabSize > 0) {
          recVocabSize = vocabSize;
          recBatchCount++;
          const rawOut = outTensor.data as Float32Array;
          const itemStride = steps * vocabSize;
          for (let bIdx = 0; bIdx < bSize; bIdx++) {
            const slice = rawOut.subarray(bIdx * itemStride, (bIdx + 1) * itemStride);
            processRecognizedSlice(batch[bIdx], slice, steps, vocabSize, batchW);
          }
          batchSucceeded = true;
        }
      } catch {
        batchSucceeded = false;
      }
    }

    if (!batchSucceeded) {
      for (const item of batch) {
        if (isJobCancelled(jobId)) return { blocks: [], cancelled: true };
        const recData = new Float32Array(3 * targetRecH * item.recW);
        fillCropTensorSlice(recData, 0, item.recW, item);
        const recTensor = new ort.Tensor('float32', recData, [1, 3, targetRecH, item.recW]);
        const recOut = await recSession.run({ [recInputName]: recTensor });
        const outTensor = recOut[recOutputName];
        const dims = outTensor.dims;
        const steps = dims[1] ?? 0;
        const vocabSize = dims[2] ?? 0;
        if (steps <= 0 || vocabSize <= 0) continue;
        recVocabSize = vocabSize;
        recBatchCount++;
        processRecognizedSlice(item, outTensor.data as Float32Array, steps, vocabSize, item.recW);
      }
    }
  }

  // Reassemble in canonical reading order
  const blocks: OcrResultBlock[] = [];
  const cachedCrops: CachedPageCropEntry[] = [];
  for (const item of prepared) {
    const res = decodedByIdx.get(item.idx);
    if (!res) continue;
    cachedCrops.push(res.entry);
    if (res.block) blocks.push(res.block);
  }

  const recMs = Math.round(performance.now() - tRecStart);
  const workerTotalMs = Math.round(performance.now() - tWorkerStart);
  const hasTrailingSpaceToken =
    recVocabSize !== null ? recVocabSize === dict.length + 2 : null;
  const spaceTokenIndex = hasTrailingSpaceToken ? dict.length + 1 : null;
  const spaceEstimatedCharWidthPx =
    recTensorCount > 0 ? Number((estCharWidthSum / recTensorCount).toFixed(1)) : null;
  const spaceAvgGlyphHeightPx =
    recTensorCount > 0 ? Number((glyphHSum / recTensorCount).toFixed(1)) : null;

  const baseDiagnostics = {
    detMaxSide: tier.detMaxSide,
    detWidthPx: detW,
    detHeightPx: detH,
    detProbMapWidth: outW,
    detProbMapHeight: outH,
    rawBoxCount: orderedBoxes.length,
    skippedNoiseBoxesCount,
    cappedBoxesCount,
    recTargetH: targetRecH,
    recMaxW: maxRecW,
    recWidthScale: tier.recWidthScale,
    recBatchSize: tier.recBatchSize,
    recBatchCount,
    recMinTensorW: recTensorCount > 0 ? recMinTensorW : null,
    recMaxTensorW: recTensorCount > 0 ? recMaxTensorW : null,
    recAvgTensorW: recTensorCount > 0 ? Math.round(recTensorWSum / recTensorCount) : null,
    recMinCropPx,
    recMaxCropPx,
    modelLoadMs,
    modelAssetReadMs,
    modelSessionCreateMs,
    sessionCacheHit,
    detMs,
    recMs,
    workerTotalMs,
    backendProvider: 'wasm',
    wasmUrl: resolvedWasmUrl,
    wasmNumThreads: Number(ort.env.wasm.numThreads ?? 1),
    wasmSimd: Boolean(ort.env.wasm.simd ?? true),
    wasmProxy: Boolean(ort.env.wasm.proxy ?? false),
    assetVersion: cfg.assetVersion,
    dictLength: dict.length,
    recVocabSize,
    hasTrailingSpaceToken,
    spaceTokenIndex,
    modelAssets: buildModelAssetsSnapshot(),
  };

  if (docKey) {
    cachePageDecode(`${docKey}:p${pageNumber}`, {
      pageNumber,
      baseDiagnostics,
      spaceEstimatedCharWidthPx,
      spaceAvgGlyphHeightPx,
      crops: cachedCrops,
    });
  }

  return {
    blocks,
    cancelled: false,
    diagnostics: {
      ...baseDiagnostics,
      recognizedBlockCount: blocks.length,
      blocksWithSpacesCount,
      spaceGapMultiplier: effectiveMultiplier,
      spaceBaseRatioThreshold: BASE_SPACE_GAP_RATIO,
      spaceEffectiveRatioThreshold: Number(
        (BASE_SPACE_GAP_RATIO * effectiveMultiplier).toFixed(3)
      ),
      spaceEstimatedCharWidthPx,
      spaceAvgGlyphHeightPx,
      spaceOverSplitMergedCount,
    },
  };
}

/**
 * Fast text-geometry skew estimation using DBNet bounding-box moments + neighbor baseline slopes
 * without running CRNN text recognition across crops.
 */
async function detectTextSkewOnnx(params: {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  pageWidthPt: number;
  pageHeightPt: number;
}): Promise<{ skewEstimate: SkewEstimateResult; rawBoxCount: number; detMs: number }> {
  const { rgba, width, height, pageWidthPt, pageHeightPt } = params;
  const detSession = await getDetSession();
  const tDetStart = performance.now();
  const { boxes } = await runDbNetOnRgba(detSession, rgba, width, height, 640, {
    thresh: 0.24,
    minBoxScore: 0.38,
  });
  const detMs = Math.round(performance.now() - tDetStart);
  const skewEstimate = estimateSkewFromDetectedBoxes(
    boxes,
    width,
    height,
    pageWidthPt,
    pageHeightPt
  );
  return {
    skewEstimate,
    rawBoxCount: boxes.length,
    detMs,
  };
}

async function detectPageOrientationOnnx(params: {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
}): Promise<PageOrientationEstimate> {
  const { rgba, width, height } = params;
  const [detSession, recSession, dict] = await Promise.all([
    getDetSession(),
    getRecSession(),
    getDictionary(),
  ]);

  const { boxes: boxes0 } = await runDbNetOnRgba(
    detSession,
    rgba,
    width,
    height,
    ORIENTATION_DET_MAX_SIDE,
    {
      thresh: 0.3,
      minBoxScore: 0.42,
    }
  );

  let horizWeight = 0;
  let vertWeight = 0;
  let horizCount = 0;
  let vertCount = 0;
  for (const b of boxes0) {
    const bw = b.x1 - b.x0;
    const bh = b.y1 - b.y0;
    const area = Math.min(bw * bh, 8000);
    if (bw > bh * 1.25) {
      horizWeight += area;
      horizCount++;
    } else if (bh > bw * 1.25) {
      vertWeight += area;
      vertCount++;
    }
  }

  const layoutHint: 'vertical' | 'horizontal' | 'mixed' =
    vertWeight > horizWeight * 1.35 && vertCount >= Math.max(2, Math.floor(horizCount * 0.5))
      ? 'vertical'
      : horizWeight > vertWeight * 1.35 && horizCount >= Math.max(2, Math.floor(vertCount * 0.5))
      ? 'horizontal'
      : 'mixed';

  const keepOrthogonalCandidates =
    layoutHint === 'horizontal' && (height > width * 1.15 || vertCount >= 3);

  const candidates: Array<0 | 90 | 180 | 270> =
    boxes0.length < 4
      ? [0, 90, 180, 270]
      : layoutHint === 'vertical'
      ? [90, 270]
      : layoutHint === 'horizontal' && !keepOrthogonalCandidates
      ? [0, 180]
      : [0, 90, 180, 270];

  const recInputName = recSession.inputNames[0];
  const recOutputName = recSession.outputNames[0];
  const targetRecH = 48;

  let boxes90: DetectedTextBox[] | null = null;
  let lastEval0: OrientationEvalCandidate | null = null;
  let lastEval90: OrientationEvalCandidate | null = null;
  const samplesByAngle: Partial<
    Record<
      0 | 90 | 180 | 270,
      Array<{
        x0: number;
        y0: number;
        bw: number;
        bh: number;
        cropSrcW: number;
        scaledW: number;
        text: string;
        conf: number;
      }>
    >
  > = {};
  const isCleanHorizSample = (b: DetectedTextBox, strictHeight: boolean) => {
    const bw = b.x1 - b.x0;
    const bh = b.y1 - b.y0;
    return strictHeight ? bw > bh * 1.4 && bh >= 8 && bw >= 18 : bw > bh * 1.4 && bh >= 6 && bw >= 12;
  };

  const evalOrientation = async (deltaDeg: 0 | 90 | 180 | 270): Promise<OrientationEvalCandidate> => {
    const rot = rotateRgbaOrtho(rgba, width, height, deltaDeg);
    let boxes: DetectedTextBox[];
    const canReuseFrom0 =
      deltaDeg === 180 &&
      boxes0.filter((b) => isCleanHorizSample(b, true)).length >= 3 &&
      Boolean(lastEval0 && (lastEval0.cleanWordCount >= 1 || lastEval0.totalWords >= 2));
    const canReuseFrom90 =
      deltaDeg === 270 &&
      boxes90 !== null &&
      boxes90.filter((b) => isCleanHorizSample(b, true)).length >= 3 &&
      Boolean(lastEval90 && (lastEval90.cleanWordCount >= 1 || lastEval90.totalWords >= 2));

    if (deltaDeg === 0) {
      boxes = boxes0;
    } else if (canReuseFrom0) {
      boxes = rotateBoxes180(boxes0, rot.width, rot.height);
    } else if (canReuseFrom90 && boxes90) {
      boxes = rotateBoxes180(boxes90, rot.width, rot.height);
    } else {
      const detRes = await runDbNetOnRgba(
        detSession,
        rot.rgba,
        rot.width,
        rot.height,
        ORIENTATION_DET_MAX_SIDE,
        {
          thresh: 0.3,
          minBoxScore: 0.42,
        }
      );
      boxes = detRes.boxes;
      if (deltaDeg === 90) {
        boxes90 = boxes;
      }
    }

    const strictBoxes = boxes.filter((b) => isCleanHorizSample(b, true));
    const baseEligibleBoxes =
      strictBoxes.length >= 2 ? strictBoxes : boxes.filter((b) => isCleanHorizSample(b, false));

    const maxReasonableLineH = Math.max(48, Math.round(rot.height * 0.045));
    const sortedHeights = baseEligibleBoxes
      .map((b) => Math.max(1, b.y1 - b.y0))
      .sort((a, b) => a - b);
    const typicalLineH =
      sortedHeights.length === 0
        ? 16
        : sortedHeights.length < 4
        ? sortedHeights[Math.floor(sortedHeights.length / 2)]
        : sortedHeights[Math.min(sortedHeights.length - 1, Math.floor(sortedHeights.length * 0.35))];
    const mergedLineCutoff = Math.max(typicalLineH * 1.55, typicalLineH + 8);

    const singleLineBoxes = baseEligibleBoxes.filter((b) => b.y1 - b.y0 <= mergedLineCutoff);
    const heightFilteredBoxes = singleLineBoxes.length >= 3 ? singleLineBoxes : baseEligibleBoxes;
    const wideSingleLineBoxes = heightFilteredBoxes.filter((b) => {
      const bw = b.x1 - b.x0;
      const bh = b.y1 - b.y0;
      return bw / Math.max(1, bh) >= 1.65;
    });
    const eligibleBoxes =
      wideSingleLineBoxes.length >= 3 ? wideSingleLineBoxes : heightFilteredBoxes;
    const heightFitDenom = Math.max(8, typicalLineH * 0.6);
    const sampleBoxes = eligibleBoxes
      .sort((a, b) => {
        const aw = a.x1 - a.x0;
        const ah = a.y1 - a.y0;
        const bw = b.x1 - b.x0;
        const bh = b.y1 - b.y0;
        const aAspect = aw / Math.max(1, ah);
        const bAspect = bw / Math.max(1, bh);
        const aLinePenalty = aAspect > 26 ? 0.65 : 1;
        const bLinePenalty = bAspect > 26 ? 0.65 : 1;
        const aTallPenalty = ah > maxReasonableLineH ? 0.35 : 1;
        const bTallPenalty = bh > maxReasonableLineH ? 0.35 : 1;
        const aHeightFit = 1 / (1 + Math.abs(ah - typicalLineH) / heightFitDenom);
        const bHeightFit = 1 / (1 + Math.abs(bh - typicalLineH) / heightFitDenom);
        const aRank =
          Math.min(aw, 420) *
          aHeightFit *
          Math.min(4.0, aAspect) *
          aLinePenalty *
          aTallPenalty *
          Math.max(0.5, a.score);
        const bRank =
          Math.min(bw, 420) *
          bHeightFit *
          Math.min(4.0, bAspect) *
          bLinePenalty *
          bTallPenalty *
          Math.max(0.5, b.score);
        return bRank - aRank;
      })
      .slice(0, ORIENTATION_SAMPLE_LIMIT);

    if (sampleBoxes.length === 0) {
      samplesByAngle[deltaDeg] = [];
      return {
        deltaDeg,
        score: 0,
        avgConf: 0,
        sampleCount: 0,
        attemptedCount: 0,
        cleanWordCount: 0,
        totalWords: 0,
        totalLongWords: 0,
        totalAlphaLetters: 0,
        totalAlphaNum: 0,
      };
    }

    const prepSamples = sampleBoxes.map((box) => {
      const bw = box.x1 - box.x0;
      const bh = box.y1 - box.y0;
      const naturalScaledW = Math.round((bw * targetRecH * 0.9) / Math.max(1, bh));
      let cropX0 = box.x0;
      let cropSrcW = bw;
      let scaledW = Math.max(24, naturalScaledW);

      if (naturalScaledW > ORIENTATION_CROP_MAX_W) {
        cropSrcW = Math.max(
          Math.min(bw, bh * 2),
          Math.min(bw, Math.floor((ORIENTATION_CROP_MAX_W * bh) / (targetRecH * 0.9)))
        );
        const maxShift = Math.max(0, bw - cropSrcW);
        let bestX0 = box.x0;
        if (maxShift > 4) {
          let bestInkScore = -1;
          const midYStart = box.y0 + Math.floor(bh * 0.2);
          const midYEnd = Math.min(rot.height, box.y0 + Math.max(1, Math.ceil(bh * 0.8)));
          for (const frac of [0.05, 0.35, 0.65]) {
            const candX0 = Math.min(
              Math.max(0, rot.width - cropSrcW),
              box.x0 + Math.round(maxShift * frac)
            );
            let inkHits = 0;
            const xStep = Math.max(2, Math.floor(cropSrcW / 24));
            const yStep = Math.max(1, Math.floor((midYEnd - midYStart) / 4));
            for (let sy = midYStart; sy < midYEnd; sy += yStep) {
              const rowOff = sy * rot.width;
              for (let sx = candX0; sx < candX0 + cropSrcW; sx += xStep) {
                const o = (rowOff + sx) * 4;
                if (rot.rgba[o] + rot.rgba[o + 1] + rot.rgba[o + 2] < 600) {
                  inkHits++;
                }
              }
            }
            if (inkHits > bestInkScore) {
              bestInkScore = inkHits;
              bestX0 = candX0;
            }
          }
        }
        cropX0 = bestX0;
        scaledW = ORIENTATION_CROP_MAX_W;
      }

      const cropRgba = new Uint8ClampedArray(cropSrcW * bh * 4);
      for (let cy = 0; cy < bh; cy++) {
        const sStart = ((box.y0 + cy) * rot.width + cropX0) * 4;
        cropRgba.set(rot.rgba.subarray(sStart, sStart + cropSrcW * 4), cy * cropSrcW * 4);
      }
      const recW = Math.ceil(scaledW / 32) * 32;
      const resized = resizeRgbaBilinear(cropRgba, cropSrcW, bh, scaledW, targetRecH);
      return { x0: box.x0, y0: box.y0, bw, bh, cropSrcW, scaledW, recW, resized };
    });

    const maxBatchW = Math.max(...prepSamples.map((s) => s.recW));
    const singlePlane = 3 * targetRecH * maxBatchW;
    const bSize = prepSamples.length;
    const batchData = new Float32Array(bSize * singlePlane);
    for (let bIdx = 0; bIdx < bSize; bIdx++) {
      const s = prepSamples[bIdx];
      const baseOff = bIdx * singlePlane;
      const plane = targetRecH * maxBatchW;
      for (let y = 0; y < targetRecH; y++) {
        for (let x = 0; x < s.scaledW; x++) {
          const dIdx = baseOff + y * maxBatchW + x;
          const sIdx = (y * s.scaledW + x) * 4;
          batchData[dIdx] = (s.resized[sIdx + 2] / 255 - 0.5) / 0.5;
          batchData[plane + dIdx] = (s.resized[sIdx + 1] / 255 - 0.5) / 0.5;
          batchData[2 * plane + dIdx] = (s.resized[sIdx] / 255 - 0.5) / 0.5;
        }
      }
    }

    let rawConfSum = 0;
    let weightedConfSum = 0;
    let charQualitySum = 0;
    let validSamples = 0;
    let cleanWordCount = 0;
    let totalWords = 0;
    let totalLongWords = 0;
    let totalAlphaLetters = 0;
    let totalAlphaNum = 0;

    const sampleLogs: Array<{
      x0: number;
      y0: number;
      bw: number;
      bh: number;
      cropSrcW: number;
      scaledW: number;
      text: string;
      conf: number;
    }> = [];
    samplesByAngle[deltaDeg] = sampleLogs;

    const scoreDecoded = (
      logits: Float32Array,
      steps: number,
      vocabSize: number,
      sampleIndex: number
    ) => {
      const extracted = extractCropSpacingCandidates(logits, steps, vocabSize, dict);
      const text = extracted.transitions.map((t) => t.ch).join('').trim();
      const sampleMeta = prepSamples[sampleIndex];
      if (sampleMeta) {
        sampleLogs.push({
          x0: sampleMeta.x0,
          y0: sampleMeta.y0,
          bw: sampleMeta.bw,
          bh: sampleMeta.bh,
          cropSrcW: sampleMeta.cropSrcW,
          scaledW: sampleMeta.scaledW,
          text,
          conf: Number(extracted.confidence.toFixed(3)),
        });
      }
      if (!text) return;
      const alphaNum = (text.match(/[A-Za-z0-9]/g) || []).length;
      const letters = (text.match(/[A-Za-z]/g) || []).length;
      const vowels = (text.match(/[AEIOUaeiou]/g) || []).length;
      const weirdPunct = (text.match(/[^\w\s.,:;!?'"()\-/$%&]/g) || []).length;
      const words2 = (text.match(/[A-Za-z]{2,}/g) || []).filter((w) =>
        /[AEIOUaeiouy]/i.test(w)
      ).length;
      const words3 = (text.match(/[A-Za-z]{3,}/g) || []).filter((w) =>
        /[AEIOUaeiouy]/i.test(w)
      ).length;
      const alphaRatio = alphaNum / text.length;
      const letterRatio = letters / text.length;
      const weirdPenalty = weirdPunct / text.length;
      let vowelBonus = 0.1;
      if (letters >= 3) {
        const vFrac = vowels / letters;
        vowelBonus =
          vFrac >= 0.15 && vFrac <= 0.68
            ? 1.0
            : vFrac > 0
            ? Math.min(0.65, vFrac / 0.18)
            : 0;
      } else if (letters >= 1 && vowels >= 1) {
        vowelBonus = 0.45;
      }
      const wordRichness = Math.min(1, words3 * 0.5 + words2 * 0.25);
      const isTinyNonWord = text.length < 2 || (letters < 2 && text.length < 4);
      const lengthFactor = isTinyNonWord ? 0.25 : Math.min(1, text.length / 5);
      const boxQual = Math.max(
        -0.5,
        (wordRichness * 0.45 +
          letterRatio * 0.25 +
          vowelBonus * 0.2 +
          alphaRatio * 0.1 -
          weirdPenalty * 1.1) *
          lengthFactor
      );
      const adjConf =
        Math.max(0, extracted.confidence - weirdPenalty * 0.5) * (0.35 + 0.65 * lengthFactor);

      rawConfSum += extracted.confidence;
      weightedConfSum += adjConf;
      charQualitySum += boxQual;
      validSamples++;
      totalAlphaLetters += letters;
      totalAlphaNum += alphaNum;
      totalWords += words2;
      totalLongWords += words3;

      if (
        text.length >= 3 &&
        words2 >= 1 &&
        alphaRatio >= 0.65 &&
        weirdPenalty <= 0.1 &&
        extracted.confidence >= 0.78
      ) {
        cleanWordCount++;
      }
    };

    try {
      const recTensor = new ort.Tensor('float32', batchData, [bSize, 3, targetRecH, maxBatchW]);
      const recOut = await recSession.run({ [recInputName]: recTensor });
      const outTensor = recOut[recOutputName];
      const steps = outTensor.dims[1] ?? 0;
      const vocabSize = outTensor.dims[2] ?? 0;
      if (steps > 0 && vocabSize > 0) {
        const rawOut = outTensor.data as Float32Array;
        const itemStride = steps * vocabSize;
        for (let bIdx = 0; bIdx < bSize; bIdx++) {
          scoreDecoded(
            rawOut.subarray(bIdx * itemStride, (bIdx + 1) * itemStride),
            steps,
            vocabSize,
            bIdx
          );
        }
      }
    } catch {
      sampleLogs.length = 0;
      for (let bIdx = 0; bIdx < prepSamples.length; bIdx++) {
        const s = prepSamples[bIdx];
        const plane = targetRecH * s.recW;
        const recData = new Float32Array(3 * plane);
        for (let y = 0; y < targetRecH; y++) {
          for (let x = 0; x < s.scaledW; x++) {
            const dIdx = y * s.recW + x;
            const sIdx = (y * s.scaledW + x) * 4;
            recData[dIdx] = (s.resized[sIdx + 2] / 255 - 0.5) / 0.5;
            recData[plane + dIdx] = (s.resized[sIdx + 1] / 255 - 0.5) / 0.5;
            recData[2 * plane + dIdx] = (s.resized[sIdx] / 255 - 0.5) / 0.5;
          }
        }
        const recTensor = new ort.Tensor('float32', recData, [1, 3, targetRecH, s.recW]);
        const recOut = await recSession.run({ [recInputName]: recTensor });
        const outTensor = recOut[recOutputName];
        const steps = outTensor.dims[1] ?? 0;
        const vocabSize = outTensor.dims[2] ?? 0;
        if (steps > 0 && vocabSize > 0) {
          scoreDecoded(outTensor.data as Float32Array, steps, vocabSize, bIdx);
        }
      }
    }

    if (validSamples === 0) {
      return {
        deltaDeg,
        score: 0,
        avgConf: 0,
        sampleCount: 0,
        attemptedCount: sampleBoxes.length,
        cleanWordCount: 0,
        totalWords: 0,
        totalLongWords: 0,
        totalAlphaLetters: 0,
        totalAlphaNum: 0,
      };
    }

    // Require at least 2 boxes in the evidence denominator so a 1-box false hit cannot outscore multi-box prose
    const evidenceDenom = Math.max(2, sampleBoxes.length);
    const avgConfAll = weightedConfSum / evidenceDenom;
    const avgQualAll = Math.max(0, charQualitySum) / evidenceDenom;
    const wordSignalBonus = Math.min(
      18,
      totalLongWords * 4 + totalWords * 2 + Math.min(8, totalAlphaLetters * 0.35)
    );
    const coverageBonus =
      Math.min(1, validSamples / Math.max(2, Math.min(ORIENTATION_SAMPLE_LIMIT, sampleBoxes.length))) *
      4;
    const score = Number(
      (avgConfAll * 52 + avgQualAll * 26 + wordSignalBonus + coverageBonus).toFixed(2)
    );
    return {
      deltaDeg,
      score,
      avgConf: Number((rawConfSum / validSamples).toFixed(3)),
      sampleCount: validSamples,
      attemptedCount: sampleBoxes.length,
      cleanWordCount,
      totalWords,
      totalLongWords,
      totalAlphaLetters,
      totalAlphaNum,
    };
  };

  const evaluatedResults: OrientationEvalCandidate[] = [];

  for (let idx = 0; idx < candidates.length; idx++) {
    const deg = candidates[idx];
    const evalRes = await evalOrientation(deg);
    if (deg === 0) lastEval0 = evalRes;
    if (deg === 90) lastEval90 = evalRes;
    evaluatedResults.push(evalRes);
    if (
      idx === 0 &&
      shouldSkipRemainingOrientationChecks({
        candidates,
        firstResult: evalRes,
      })
    ) {
      break;
    }
  }

  // Bidirectional fallback: if only [90, 270] ran without solid text signal, verify [0, 180];
  // if only [0, 180] ran without solid text signal, verify [90, 270] so sideways pages with wide lines never miss rotation
  const hasStrongCandidateSignal = (r: OrientationEvalCandidate) =>
    r.sampleCount >= 1 &&
    (r.cleanWordCount >= 1 ||
      (r.totalWords >= 1 && r.avgConf >= 0.48) ||
      (r.totalAlphaLetters >= 3 && r.avgConf >= 0.52));

  if (
    candidates.length === 2 &&
    !candidates.includes(0) &&
    !evaluatedResults.some(hasStrongCandidateSignal)
  ) {
    const res0 = await evalOrientation(0);
    lastEval0 = res0;
    evaluatedResults.push(res0);
    if (!shouldSkipRemainingOrientationChecks({ candidates: [0, 180], firstResult: res0 })) {
      evaluatedResults.push(await evalOrientation(180));
    }
  } else if (
    candidates.length === 2 &&
    candidates.includes(0) &&
    !evaluatedResults.some(hasStrongCandidateSignal)
  ) {
    const res90 = await evalOrientation(90);
    lastEval90 = res90;
    evaluatedResults.push(res90);
    evaluatedResults.push(await evalOrientation(270));
  }

  const selection = selectRecommendedOrientation(evaluatedResults, { layoutHint });
  const checkedOrientations = [...evaluatedResults]
    .sort((a, b) => b.score - a.score)
    .map((c) => ({
      deltaDeg: c.deltaDeg,
      score: c.score,
      avgConf: c.avgConf,
      sampleCount: c.sampleCount,
    }));

  console.info(
    '[OrientDebug][Worker]',
    JSON.stringify({
      raster: { width, height },
      boxes0Count: boxes0.length,
      horizCount,
      vertCount,
      horizWeight: Math.round(horizWeight),
      vertWeight: Math.round(vertWeight),
      layoutHint,
      candidates,
      evaluated: evaluatedResults,
      samplesByAngle,
      selection,
    })
  );

  return {
    recommendedDeltaDeg: selection.recommendedDeltaDeg,
    confidence: selection.confidence,
    reason: selection.reason,
    checkedOrientations,
  };
}

self.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const msg = e.data;
  try {
    if (msg.type === 'setOrigin') {
      appOrigin = msg.origin || null;
      return;
    }

    if (msg.type === 'configure') {
      configureOcrModels(msg.config);
      ortEnvConfigured = false;
      detSessionPromise = null;
      recSessionPromise = null;
      dictPromise = null;
      detSessionReady = false;
      recSessionReady = false;
      dictReady = false;
      delete loadedAssetMeta.det;
      delete loadedAssetMeta.rec;
      delete loadedAssetMeta.dict;
      const res: WorkerResponse = { id: msg.id, ok: true };
      self.postMessage(res);
      return;
    }

    if (msg.type === 'warmup') {
      await Promise.all([getDetSession(), getRecSession(), getDictionary()]);
      const res: WorkerResponse = { id: msg.id, ok: true };
      self.postMessage(res);
      return;
    }

    if (msg.type === 'cancelJob') {
      cancelledJobIds.add(msg.jobId);
      const res: WorkerResponse = { id: msg.id, ok: true };
      self.postMessage(res);
      return;
    }

    if (msg.type === 'detectLines') {
      if (isJobCancelled(msg.jobId)) {
        const res: WorkerResponse = { id: msg.id, ok: true, cancelled: true, lines: [] };
        self.postMessage(res);
        return;
      }
      const rgba = new Uint8ClampedArray(msg.rgbaBuffer);
      const out = detectRasterLinesWithSkew(
        rgba,
        msg.width,
        msg.height,
        msg.pageWidthPt,
        msg.pageHeightPt
      );
      const res: WorkerResponse = {
        id: msg.id,
        ok: true,
        lines: out.lines,
        skewCandidates: out.skewCandidates,
        skewEstimate: out.skewEstimate,
      };
      self.postMessage(res);
      return;
    }

    if (msg.type === 'detectTextSkew') {
      if (isJobCancelled(msg.jobId)) {
        const res: WorkerResponse = { id: msg.id, ok: true, cancelled: true };
        self.postMessage(res);
        return;
      }
      const rgba = new Uint8ClampedArray(msg.rgbaBuffer);
      const out = await detectTextSkewOnnx({
        rgba,
        width: msg.width,
        height: msg.height,
        pageWidthPt: msg.pageWidthPt,
        pageHeightPt: msg.pageHeightPt,
      });
      const res: WorkerResponse = {
        id: msg.id,
        ok: true,
        skewEstimate: out.skewEstimate,
        rawBoxCount: out.rawBoxCount,
        detMs: out.detMs,
      };
      self.postMessage(res);
      return;
    }

    if (msg.type === 'detectOrientation') {
      const rgba = new Uint8ClampedArray(msg.rgbaBuffer);
      const orientationEstimate = await detectPageOrientationOnnx({
        rgba,
        width: msg.width,
        height: msg.height,
      });
      const res: WorkerResponse = {
        id: msg.id,
        ok: true,
        orientationEstimate,
      };
      self.postMessage(res);
      return;
    }

    if (msg.type === 'recognizePage') {
      const rgba = new Uint8ClampedArray(msg.rgbaBuffer);
      const out = await recognizePageOnnx({
        docKey: msg.docKey,
        jobId: msg.jobId,
        pageNumber: msg.pageNumber,
        rgba,
        width: msg.width,
        height: msg.height,
        speedMode: msg.speedMode,
        spaceGapMultiplier: msg.spaceGapMultiplier,
      });
      const res: WorkerResponse = {
        id: msg.id,
        ok: true,
        cancelled: out.cancelled,
        blocks: out.blocks,
        diagnostics: out.diagnostics,
      };
      self.postMessage(res);
      return;
    }

    if (msg.type === 'redecodePage') {
      const cached = cachedPageDecodes.get(`${msg.docKey}:p${msg.pageNumber}`);
      if (!cached) {
        const res: WorkerResponse = {
          id: msg.id,
          ok: true,
          cancelled: false,
        };
        self.postMessage(res);
        return;
      }
      const out = buildBlocksFromCachedDecode(cached, msg.spaceGapMultiplier);
      const res: WorkerResponse = {
        id: msg.id,
        ok: true,
        cancelled: false,
        blocks: out.blocks,
        diagnostics: out.diagnostics,
      };
      self.postMessage(res);
      return;
    }
  } catch (err) {
    const res: WorkerResponse = {
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(res);
  }
};
