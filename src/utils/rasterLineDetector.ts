import type {
  SkewEstimateResult,
  SkewLineCandidate,
  VectorLineSnapTarget,
} from '../types/pdf';
import { estimateSkewFromLines } from './scanDeskew';

export function detectRasterLinesWithSkew(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  pageWidthPt: number,
  pageHeightPt: number
): {
  lines: VectorLineSnapTarget[];
  skewCandidates: SkewLineCandidate[];
  skewEstimate: SkewEstimateResult;
} {
  if (imgW < 8 || imgH < 8 || pageWidthPt <= 0 || pageHeightPt <= 0) {
    return {
      lines: [],
      skewCandidates: [],
      skewEstimate: estimateSkewFromLines([]),
    };
  }

  const pxPerPtX = imgW / pageWidthPt;
  const pxPerPtY = imgH / pageHeightPt;

  // Build binary foreground mask (dark/medium-dark strokes against light paper)
  const totalPx = imgW * imgH;
  const lum = new Uint8Array(totalPx);
  let brightSum = 0;
  let brightCount = 0;
  const sampleStep = Math.max(1, Math.floor(totalPx / 8000));
  for (let i = 0; i < totalPx; i++) {
    const o = i * 4;
    const y = (rgba[o] * 77 + rgba[o + 1] * 150 + rgba[o + 2] * 29) >> 8;
    lum[i] = y;
    if (i % sampleStep === 0 && y > 180) {
      brightSum += y;
      brightCount += 1;
    }
  }
  const paperLum = brightCount > 10 ? brightSum / brightCount : 248;
  const darkThresh = Math.min(210, Math.max(115, Math.round(paperLum - 38)));

  const mask = new Uint8Array(totalPx);
  for (let i = 0; i < totalPx; i++) {
    mask[i] = lum[i] <= darkThresh ? 1 : 0;
  }

  const minLenH = Math.max(9, Math.round(7.5 * pxPerPtX));
  const minLenV = Math.max(9, Math.round(7.5 * pxPerPtY));
  const maxThickH = Math.max(3, Math.round(3.8 * pxPerPtY));
  const maxThickV = Math.max(3, Math.round(3.8 * pxPerPtX));
  const maxGapPx = 1;

  interface RawSeg {
    orientation: 'h' | 'v';
    posPt: number;
    startPt: number;
    endPt: number;
    thicknessPt: number;
  }

  const rawSegments: RawSeg[] = [];

  const medianOfSorted = (arr: number[]): number => {
    if (arr.length === 0) return 0;
    const sorted = [...arr].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
  };

  // Horizontal scan: find continuous dark runs, verify thin uniform cross-section (reject text glyphs/serifs)
  for (let y = 1; y < imgH - 1; y++) {
    const rowOff = y * imgW;
    let x = 0;
    while (x < imgW) {
      if (mask[rowOff + x] === 0) {
        x++;
        continue;
      }
      const startX = x;
      let gap = 0;
      let lastDarkX = x;
      let darkPxCount = 1;
      x++;
      while (x < imgW) {
        if (mask[rowOff + x] === 1) {
          lastDarkX = x;
          darkPxCount++;
          gap = 0;
        } else {
          gap++;
          if (gap > maxGapPx) break;
        }
        x++;
      }
      const runLen = lastDarkX - startX + 1;
      if (runLen >= minLenH && darkPxCount / runLen >= 0.88) {
        const samples = Math.min(24, Math.max(8, Math.floor(runLen / 4)));
        const inset = Math.min(Math.floor(runLen * 0.18), Math.max(2, maxThickH + 1));
        const useInset = lastDarkX - startX > inset * 2 + 2;
        const sampleStartX = useInset ? startX + inset : startX;
        const sampleEndX = useInset ? lastDarkX - inset : lastDarkX;
        const sampleSpanX = Math.max(0, sampleEndX - sampleStartX);
        const thinSamples: Array<{ span: number; center: number }> = [];
        let stemHits = 0;
        for (let s = 0; s < samples; s++) {
          const sx = Math.min(
            sampleEndX,
            sampleStartX + Math.round((s / Math.max(1, samples - 1)) * sampleSpanX)
          );
          let topY = y;
          let botY = y;
          while (topY > 0 && y - topY <= maxThickH + 2 && mask[(topY - 1) * imgW + sx] === 1) {
            topY--;
          }
          while (botY < imgH - 1 && botY - y <= maxThickH + 2 && mask[(botY + 1) * imgW + sx] === 1) {
            botY++;
          }
          const spanY = botY - topY + 1;
          if (spanY <= maxThickH) {
            thinSamples.push({ span: spanY, center: (topY + botY) * 0.5 });
          } else {
            stemHits++;
          }
        }
        if (
          stemHits <= Math.floor(samples * 0.25) &&
          thinSamples.length >= Math.max(4, Math.ceil(samples * 0.75))
        ) {
          const medSpan = medianOfSorted(thinSamples.map((t) => t.span));
          const medCenter = medianOfSorted(thinSamples.map((t) => t.center));
          const maxSpanDelta = Math.max(1.5, medSpan * 0.6);
          const maxCenterDelta = Math.max(1.2, 0.55 * pxPerPtY);
          let uniformCount = 0;
          let centerMadSum = 0;
          let thickSum = 0;
          let cyAccum = 0;
          for (const ts of thinSamples) {
            centerMadSum += Math.abs(ts.center - medCenter);
            if (
              Math.abs(ts.span - medSpan) <= maxSpanDelta &&
              Math.abs(ts.center - medCenter) <= maxCenterDelta
            ) {
              uniformCount++;
              thickSum += ts.span;
              cyAccum += ts.center;
            }
          }
          const centerMad = centerMadSum / thinSamples.length;
          if (
            uniformCount >= Math.ceil(thinSamples.length * 0.85) &&
            centerMad <= Math.max(0.85, 0.45 * pxPerPtY)
          ) {
            const avgThickPx = thickSum / uniformCount;
            const avgCyPx = cyAccum / uniformCount;
            rawSegments.push({
              orientation: 'h',
              posPt: (avgCyPx + 0.5) / pxPerPtY,
              startPt: startX / pxPerPtX,
              endPt: (lastDarkX + 1) / pxPerPtX,
              thicknessPt: Math.max(0.4, avgThickPx / pxPerPtY),
            });
          }
        }
      }
    }
  }

  // Vertical scan: find continuous dark runs, verify thin uniform cross-section
  for (let x = 1; x < imgW - 1; x++) {
    let y = 0;
    while (y < imgH) {
      if (mask[y * imgW + x] === 0) {
        y++;
        continue;
      }
      const startY = y;
      let gap = 0;
      let lastDarkY = y;
      let darkPxCount = 1;
      y++;
      while (y < imgH) {
        if (mask[y * imgW + x] === 1) {
          lastDarkY = y;
          darkPxCount++;
          gap = 0;
        } else {
          gap++;
          if (gap > maxGapPx) break;
        }
        y++;
      }
      const runLen = lastDarkY - startY + 1;
      if (runLen >= minLenV && darkPxCount / runLen >= 0.88) {
        const samples = Math.min(24, Math.max(8, Math.floor(runLen / 4)));
        const inset = Math.min(Math.floor(runLen * 0.18), Math.max(2, maxThickV + 1));
        const useInset = lastDarkY - startY > inset * 2 + 2;
        const sampleStartY = useInset ? startY + inset : startY;
        const sampleEndY = useInset ? lastDarkY - inset : lastDarkY;
        const sampleSpanY = Math.max(0, sampleEndY - sampleStartY);
        const thinSamples: Array<{ span: number; center: number }> = [];
        let stemHits = 0;
        for (let s = 0; s < samples; s++) {
          const sy = Math.min(
            sampleEndY,
            sampleStartY + Math.round((s / Math.max(1, samples - 1)) * sampleSpanY)
          );
          let leftX = x;
          let rightX = x;
          while (leftX > 0 && x - leftX <= maxThickV + 2 && mask[sy * imgW + (leftX - 1)] === 1) {
            leftX--;
          }
          while (
            rightX < imgW - 1 &&
            rightX - x <= maxThickV + 2 &&
            mask[sy * imgW + (rightX + 1)] === 1
          ) {
            rightX++;
          }
          const spanX = rightX - leftX + 1;
          if (spanX <= maxThickV) {
            thinSamples.push({ span: spanX, center: (leftX + rightX) * 0.5 });
          } else {
            stemHits++;
          }
        }
        if (
          stemHits <= Math.floor(samples * 0.25) &&
          thinSamples.length >= Math.max(4, Math.ceil(samples * 0.75))
        ) {
          const medSpan = medianOfSorted(thinSamples.map((t) => t.span));
          const medCenter = medianOfSorted(thinSamples.map((t) => t.center));
          const maxSpanDelta = Math.max(1.5, medSpan * 0.6);
          const maxCenterDelta = Math.max(1.2, 0.55 * pxPerPtX);
          let uniformCount = 0;
          let centerMadSum = 0;
          let thickSum = 0;
          let cxAccum = 0;
          for (const ts of thinSamples) {
            centerMadSum += Math.abs(ts.center - medCenter);
            if (
              Math.abs(ts.span - medSpan) <= maxSpanDelta &&
              Math.abs(ts.center - medCenter) <= maxCenterDelta
            ) {
              uniformCount++;
              thickSum += ts.span;
              cxAccum += ts.center;
            }
          }
          const centerMad = centerMadSum / thinSamples.length;
          if (
            uniformCount >= Math.ceil(thinSamples.length * 0.85) &&
            centerMad <= Math.max(0.85, 0.45 * pxPerPtX)
          ) {
            const avgThickPx = thickSum / uniformCount;
            const avgCxPx = cxAccum / uniformCount;
            rawSegments.push({
              orientation: 'v',
              posPt: (avgCxPx + 0.5) / pxPerPtX,
              startPt: startY / pxPerPtY,
              endPt: (lastDarkY + 1) / pxPerPtY,
              thicknessPt: Math.max(0.4, avgThickPx / pxPerPtX),
            });
          }
        }
      }
    }
  }

  // Checks within +/-2px around (px, py) whether a perpendicular dark run of at least minRunPx exists
  const hasPerpendicularStrokeAt = (
    px: number,
    py: number,
    perpAxis: 'h' | 'v',
    minRunPx: number
  ): boolean => {
    const offsets = [0, -1, 1, -2, 2];
    if (perpAxis === 'v') {
      for (const ox of offsets) {
        const cx = px + ox;
        if (cx < 0 || cx >= imgW) continue;
        for (const oy of offsets) {
          const seedY = py + oy;
          if (seedY < 0 || seedY >= imgH || mask[seedY * imgW + cx] === 0) continue;
          let topY = seedY;
          let darkPx = 1;
          let gap = 0;
          for (let y = seedY - 1; y >= 0 && seedY - y <= minRunPx + 4; y--) {
            if (mask[y * imgW + cx] === 1) {
              topY = y;
              darkPx++;
              gap = 0;
            } else {
              gap++;
              if (gap > maxGapPx) break;
            }
          }
          let botY = seedY;
          gap = 0;
          for (let y = seedY + 1; y < imgH && y - seedY <= minRunPx + 4; y++) {
            if (mask[y * imgW + cx] === 1) {
              botY = y;
              darkPx++;
              gap = 0;
            } else {
              gap++;
              if (gap > maxGapPx) break;
            }
          }
          const runLen = botY - topY + 1;
          if (runLen >= minRunPx && darkPx >= Math.ceil(runLen * 0.8)) {
            return true;
          }
        }
      }
      return false;
    }

    for (const oy of offsets) {
      const cy = py + oy;
      if (cy < 0 || cy >= imgH) continue;
      const rowOff = cy * imgW;
      for (const ox of offsets) {
        const seedX = px + ox;
        if (seedX < 0 || seedX >= imgW || mask[rowOff + seedX] === 0) continue;
        let leftX = seedX;
        let darkPx = 1;
        let gap = 0;
        for (let x = seedX - 1; x >= 0 && seedX - x <= minRunPx + 4; x--) {
          if (mask[rowOff + x] === 1) {
            leftX = x;
            darkPx++;
            gap = 0;
          } else {
            gap++;
            if (gap > maxGapPx) break;
          }
        }
        let rightX = seedX;
        gap = 0;
        for (let x = seedX + 1; x < imgW && x - seedX <= minRunPx + 4; x++) {
          if (mask[rowOff + x] === 1) {
            rightX = x;
            darkPx++;
            gap = 0;
          } else {
            gap++;
            if (gap > maxGapPx) break;
          }
        }
        const runLen = rightX - leftX + 1;
        if (runLen >= minRunPx && darkPx >= Math.ceil(runLen * 0.8)) {
          return true;
        }
      }
    }
    return false;
  };

  // Merge collinear/adjacent scanlines and suppress shorter overlapping sub-segments along the same span
  const mergeOrientation = (orient: 'h' | 'v'): VectorLineSnapTarget[] => {
    const items = rawSegments
      .filter((s) => s.orientation === orient)
      .sort((a, b) => a.posPt - b.posPt || a.startPt - b.startPt);

    interface LineCluster {
      posSum: number;
      weightSum: number;
      posPt: number;
      startPt: number;
      endPt: number;
      thicknessPt: number;
    }

    let clusters: LineCluster[] = [];
    const posTolPt = 2.0;
    const gapTolPt = 1.8;

    for (const seg of items) {
      const len = Math.max(1, seg.endPt - seg.startPt);
      let mergedInto: LineCluster | null = null;
      for (let i = clusters.length - 1; i >= 0; i--) {
        const c = clusters[i];
        if (Math.abs(seg.posPt - c.posPt) > posTolPt) {
          if (seg.posPt - c.posPt > posTolPt * 2) break;
          continue;
        }
        if (seg.startPt <= c.endPt + gapTolPt && seg.endPt >= c.startPt - gapTolPt) {
          mergedInto = c;
          break;
        }
      }

      if (mergedInto) {
        mergedInto.posSum += seg.posPt * len;
        mergedInto.weightSum += len;
        mergedInto.posPt = mergedInto.posSum / mergedInto.weightSum;
        mergedInto.startPt = Math.min(mergedInto.startPt, seg.startPt);
        mergedInto.endPt = Math.max(mergedInto.endPt, seg.endPt);
        mergedInto.thicknessPt = Math.max(mergedInto.thicknessPt, seg.thicknessPt);
      } else {
        clusters.push({
          posSum: seg.posPt * len,
          weightSum: len,
          posPt: seg.posPt,
          startPt: seg.startPt,
          endPt: seg.endPt,
          thicknessPt: seg.thicknessPt,
        });
      }
    }

    // Iterative fixed-point merge for chained collinear segments
    let mergedAny = true;
    while (mergedAny && clusters.length > 1) {
      mergedAny = false;
      clusters.sort((a, b) => a.posPt - b.posPt || a.startPt - b.startPt);
      const nextClusters: LineCluster[] = [];
      for (const c of clusters) {
        const match = nextClusters.find(
          (f) =>
            Math.abs(f.posPt - c.posPt) <= posTolPt &&
            c.startPt <= f.endPt + gapTolPt &&
            c.endPt >= f.startPt - gapTolPt
        );
        if (match) {
          match.posSum += c.posSum;
          match.weightSum += c.weightSum;
          match.posPt = match.posSum / match.weightSum;
          match.startPt = Math.min(match.startPt, c.startPt);
          match.endPt = Math.max(match.endPt, c.endPt);
          match.thicknessPt = Math.max(match.thicknessPt, c.thicknessPt);
          mergedAny = true;
        } else {
          nextClusters.push({ ...c });
        }
      }
      clusters = nextClusters;
    }

    // Suppress shorter overlapping sub-segments / parallel edge duplicates along the same span
    clusters.sort(
      (a, b) => b.endPt - b.startPt - (a.endPt - a.startPt) || b.weightSum - a.weightSum
    );
    const deduped: LineCluster[] = [];
    for (const c of clusters) {
      const cLen = Math.max(0, c.endPt - c.startPt);
      const parent = deduped.find((d) => {
        const posDiff = Math.abs(d.posPt - c.posPt);
        const subTolPt = Math.max(2.6, (d.thicknessPt + c.thicknessPt) * 0.9);
        if (posDiff > subTolPt) return false;
        const overlap = Math.min(d.endPt, c.endPt) - Math.max(d.startPt, c.startPt);
        if (cLen > 0 && overlap / cLen >= 0.55) return true;
        return (
          posDiff <= posTolPt &&
          c.startPt <= d.endPt + gapTolPt &&
          c.endPt >= d.startPt - gapTolPt
        );
      });
      if (parent) {
        if (Math.abs(parent.posPt - c.posPt) <= posTolPt) {
          parent.posSum += c.posSum;
          parent.weightSum += c.weightSum;
          parent.posPt = parent.posSum / parent.weightSum;
          parent.startPt = Math.min(parent.startPt, c.startPt);
          parent.endPt = Math.max(parent.endPt, c.endPt);
          parent.thicknessPt = Math.max(parent.thicknessPt, c.thicknessPt);
        }
      } else {
        deduped.push({ ...c });
      }
    }

    const minFinalLenPt = 7.5;
    const openLineLenPt = orient === 'h' ? 18 : 15;
    const perpAxis: 'h' | 'v' = orient === 'h' ? 'v' : 'h';
    const perpPxPerPt = orient === 'h' ? pxPerPtY : pxPerPtX;
    const cornerMinRunPx = Math.max(5, Math.round(4.5 * perpPxPerPt));

    return deduped
      .filter((c) => {
        const lenPt = c.endPt - c.startPt;
        if (lenPt < minFinalLenPt) return false;
        if (lenPt >= openLineLenPt) return true;
        if (orient === 'h') {
          const py = Math.max(0, Math.min(imgH - 1, Math.floor(c.posPt * pxPerPtY)));
          const pxStart = Math.max(0, Math.min(imgW - 1, Math.round(c.startPt * pxPerPtX)));
          const pxEnd = Math.max(0, Math.min(imgW - 1, Math.round(c.endPt * pxPerPtX) - 1));
          return (
            hasPerpendicularStrokeAt(pxStart, py, perpAxis, cornerMinRunPx) &&
            hasPerpendicularStrokeAt(pxEnd, py, perpAxis, cornerMinRunPx)
          );
        }
        const px = Math.max(0, Math.min(imgW - 1, Math.floor(c.posPt * pxPerPtX)));
        const pyStart = Math.max(0, Math.min(imgH - 1, Math.round(c.startPt * pxPerPtY)));
        const pyEnd = Math.max(0, Math.min(imgH - 1, Math.round(c.endPt * pxPerPtY) - 1));
        return (
          hasPerpendicularStrokeAt(px, pyStart, perpAxis, cornerMinRunPx) &&
          hasPerpendicularStrokeAt(px, pyEnd, perpAxis, cornerMinRunPx)
        );
      })
      .sort((a, b) => a.posPt - b.posPt || a.startPt - b.startPt)
      .map((c) => ({
        orientation: orient,
        posPt: Number(c.posPt.toFixed(2)),
        startPt: Number(c.startPt.toFixed(2)),
        endPt: Number(c.endPt.toFixed(2)),
        source: 'vector',
        origin: 'raster-line',
        thicknessPt: Number(c.thicknessPt.toFixed(2)),
      }));
  };

  const orthoLines = [...mergeOrientation('h'), ...mergeOrientation('v')];

  // Tilted / straight ruled line detection (up to ±20°) via CC-filtered Radon + full-res centerline OLS fit
  const detectTiltedLineCandidates = (): SkewLineCandidate[] => {
    const scaleF = Math.min(1, 900 / Math.max(imgW, imgH));
    const sw = Math.max(16, Math.round(imgW * scaleF));
    const sh = Math.max(16, Math.round(imgH * scaleF));
    const thinType = new Uint8Array(sw * sh); // bit 1: H-thin, bit 2: V-thin
    const maxThinSpanH = Math.max(3, Math.round(4.8 * pxPerPtY));
    const maxThinSpanV = Math.max(3, Math.round(4.8 * pxPerPtX));

    for (let sy = 1; sy < sh - 1; sy++) {
      const oy0 = Math.min(imgH - 1, Math.floor(sy / scaleF));
      const oy1 = Math.min(imgH - 1, Math.max(oy0, Math.floor((sy + 1) / scaleF) - 1));
      for (let sx = 1; sx < sw - 1; sx++) {
        const ox0 = Math.min(imgW - 1, Math.floor(sx / scaleF));
        const ox1 = Math.min(imgW - 1, Math.max(ox0, Math.floor((sx + 1) / scaleF) - 1));

        let hitOx = -1;
        let hitOy = -1;
        for (let oy = oy0; oy <= oy1 && hitOx < 0; oy++) {
          const rOff = oy * imgW;
          for (let ox = ox0; ox <= ox1; ox++) {
            if (mask[rOff + ox] === 1) {
              hitOx = ox;
              hitOy = oy;
              break;
            }
          }
        }
        if (hitOx < 0) continue;

        let vSpan = 1;
        let ty = hitOy - 1;
        while (ty >= 0 && vSpan <= maxThinSpanH + 2 && mask[ty * imgW + hitOx] === 1) {
          vSpan++;
          ty--;
        }
        let by = hitOy + 1;
        while (by < imgH && vSpan <= maxThinSpanH + 2 && mask[by * imgW + hitOx] === 1) {
          vSpan++;
          by++;
        }

        let hSpan = 1;
        let lx = hitOx - 1;
        while (lx >= 0 && hSpan <= maxThinSpanV + 2 && mask[hitOy * imgW + lx] === 1) {
          hSpan++;
          lx--;
        }
        let rx = hitOx + 1;
        while (rx < imgW && hSpan <= maxThinSpanV + 2 && mask[hitOy * imgW + rx] === 1) {
          hSpan++;
          rx++;
        }

        let flags = 0;
        if (vSpan <= maxThinSpanH) flags |= 1;
        if (hSpan <= maxThinSpanV) flags |= 2;
        if (flags !== 0) {
          thinType[sy * sw + sx] = flags;
        }
      }
    }

    // Keep only pixels belonging to 8-connected components with bounding diagonal >= 22pt
    // (eliminates isolated text glyphs and tiny speckles before Radon scoring).
    const visitedCC = new Uint8Array(sw * sh);
    const qArr = new Int32Array(sw * sh);
    const hPtsX: number[] = [];
    const hPtsY: number[] = [];
    const vPtsX: number[] = [];
    const vPtsY: number[] = [];
    const minCompDiagPt = 20;

    for (let sy = 1; sy < sh - 1; sy++) {
      for (let sx = 1; sx < sw - 1; sx++) {
        const startIdx = sy * sw + sx;
        if (thinType[startIdx] === 0 || visitedCC[startIdx]) continue;

        let head = 0;
        let tail = 0;
        qArr[tail++] = startIdx;
        visitedCC[startIdx] = 1;
        let minX = sx;
        let maxX = sx;
        let minY = sy;
        let maxY = sy;

        while (head < tail) {
          const cur = qArr[head++];
          const cx = cur % sw;
          const cy = (cur / sw) | 0;
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;

          for (let dy = -1; dy <= 1; dy++) {
            const ny = cy + dy;
            if (ny < 0 || ny >= sh) continue;
            const nRow = ny * sw;
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              const nx = cx + dx;
              if (nx < 0 || nx >= sw) continue;
              const nIdx = nRow + nx;
              if (thinType[nIdx] !== 0 && !visitedCC[nIdx]) {
                visitedCC[nIdx] = 1;
                qArr[tail++] = nIdx;
              }
            }
          }
        }

        const spanXPt = (maxX - minX + 1) / (scaleF * pxPerPtX);
        const spanYPt = (maxY - minY + 1) / (scaleF * pxPerPtY);
        if (Math.hypot(spanXPt, spanYPt) < minCompDiagPt) continue;

        for (let k = 0; k < tail; k++) {
          const pIdx = qArr[k];
          const px = pIdx % sw;
          const py = (pIdx / sw) | 0;
          const t = thinType[pIdx];
          if ((t & 1) !== 0) {
            hPtsX.push(px);
            hPtsY.push(py);
          }
          if ((t & 2) !== 0) {
            vPtsX.push(px);
            vPtsY.push(py);
          }
        }
      }
    }

    if (hPtsX.length < 24 && vPtsX.length < 24) return [];

    const hStride = Math.max(1, Math.floor(hPtsX.length / 24000));
    const vStride = Math.max(1, Math.floor(vPtsX.length / 24000));
    const sDiag = Math.ceil(Math.hypot(sw, sh)) + 4;
    const hBins = new Int32Array(sDiag * 2);
    const vBins = new Int32Array(sDiag * 2);
    const hTouchedIdx = new Int32Array(Math.ceil(hPtsX.length / hStride) + 1);
    const vTouchedIdx = new Int32Array(Math.ceil(vPtsX.length / vStride) + 1);
    const minLinePtsH = Math.max(16, Math.round(28 * pxPerPtX * scaleF));
    const minLinePtsV = Math.max(16, Math.round(28 * pxPerPtY * scaleF));

    const scoreAngle = (deg: number) => {
      const rad = (deg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      let hTouched = 0;
      let vTouched = 0;

      for (let i = 0; i < hPtsX.length; i += hStride) {
        const rhoH = Math.round(hPtsY[i] * cos - hPtsX[i] * sin) + sDiag;
        if (rhoH >= 0 && rhoH < hBins.length) {
          if (hBins[rhoH] === 0) hTouchedIdx[hTouched++] = rhoH;
          hBins[rhoH]++;
        }
      }
      for (let i = 0; i < vPtsX.length; i += vStride) {
        const rhoV = Math.round(vPtsX[i] * cos + vPtsY[i] * sin) + sDiag;
        if (rhoV >= 0 && rhoV < vBins.length) {
          if (vBins[rhoV] === 0) vTouchedIdx[vTouched++] = rhoV;
          vBins[rhoV]++;
        }
      }

      let totalScore = 0;
      for (let i = 0; i < hTouched; i++) {
        const b = hTouchedIdx[i];
        const cnt = hBins[b];
        hBins[b] = 0;
        if (cnt >= minLinePtsH) totalScore += cnt * cnt;
      }
      for (let i = 0; i < vTouched; i++) {
        const b = vTouchedIdx[i];
        const cnt = vBins[b];
        vBins[b] = 0;
        if (cnt >= minLinePtsV) totalScore += cnt * cnt;
      }
      return { deg, totalScore };
    };

    const coarseResults: Array<ReturnType<typeof scoreAngle>> = [];
    for (let deg = -20; deg <= 20.001; deg += 0.4) {
      coarseResults.push(scoreAngle(Number(deg.toFixed(1))));
    }
    coarseResults.sort((a, b) => b.totalScore - a.totalScore);
    if (coarseResults[0].totalScore <= 0) return [];

    const seedDegs: number[] = [];
    for (const r of coarseResults) {
      if (r.totalScore <= 0) break;
      if (seedDegs.every((sd) => Math.abs(sd - r.deg) >= 0.8)) {
        seedDegs.push(r.deg);
        if (seedDegs.length >= 3) break;
      }
    }

    let bestFine = coarseResults[0];
    const testedFine = new Set<number>();
    for (const seed of seedDegs) {
      for (let d = seed - 0.8; d <= seed + 0.801; d += 0.1) {
        const rd = Number(Math.max(-20, Math.min(20, d)).toFixed(1));
        if (testedFine.has(rd)) continue;
        testedFine.add(rd);
        const sc = scoreAngle(rd);
        if (sc.totalScore > bestFine.totalScore) bestFine = sc;
      }
    }

    if (!bestFine || bestFine.totalScore <= 0) return [];

    const peakRad = (bestFine.deg * Math.PI) / 180;
    const cosP = Math.cos(peakRad);
    const sinP = Math.sin(peakRad);

    const hMap = new Map<number, number[]>();
    for (let i = 0; i < hPtsX.length; i++) {
      const rhoH = Math.round((hPtsY[i] * cosP - hPtsX[i] * sinP) / 2);
      const arr = hMap.get(rhoH);
      if (arr) arr.push(i);
      else hMap.set(rhoH, [i]);
    }
    const vMap = new Map<number, number[]>();
    for (let i = 0; i < vPtsX.length; i++) {
      const rhoV = Math.round((vPtsX[i] * cosP + vPtsY[i] * sinP) / 2);
      const arr = vMap.get(rhoV);
      if (arr) arr.push(i);
      else vMap.set(rhoV, [i]);
    }

    interface ExtractedCandidate extends SkewLineCandidate {
      uStartPt: number;
      uEndPt: number;
      vMidPt: number;
    }

    const candidates: ExtractedCandidate[] = [];

    const fitRaySegments = (
      binMap: Map<number, number[]>,
      ptsX: number[],
      ptsY: number[],
      orient: 'h' | 'v'
    ) => {
      const pxPerPtU = orient === 'h' ? pxPerPtX : pxPerPtY;
      const pxPerPtV = orient === 'h' ? pxPerPtY : pxPerPtX;
      const maxUAxis = orient === 'h' ? imgW : imgH;
      const maxVAxis = orient === 'h' ? imgH : imgW;
      const maxThickV = Math.max(3, Math.round(4.5 * pxPerPtV));
      const minPts = Math.max(14, Math.round(26 * pxPerPtU * scaleF));
      const slopeInit = orient === 'h' ? Math.tan(peakRad) : -Math.tan(peakRad);
      const searchHalfPx = Math.max(6, Math.round(4.5 * pxPerPtV));

      for (const idxs of binMap.values()) {
        if (idxs.length < minPts) continue;
        const projPts = idxs.map((idx) => {
          const x = ptsX[idx];
          const y = ptsY[idx];
          const t = orient === 'h' ? x * cosP + y * sinP : y * cosP - x * sinP;
          return { x, y, t };
        });
        projPts.sort((a, b) => a.t - b.t);

        let segStart = 0;
        for (let i = 1; i <= projPts.length; i++) {
          const isBreak = i === projPts.length || projPts[i].t - projPts[i - 1].t > 4.0;
          if (!isBreak) continue;
          const seg = projPts.slice(segStart, i);
          segStart = i;
          const spanScaledPx = seg.length >= 2 ? seg[seg.length - 1].t - seg[0].t + 1 : 0;
          const approxLenPt = spanScaledPx / (Math.max(0.1, scaleF) * pxPerPtU);
          if (approxLenPt < 24 || seg.length < 10) continue;

          // Seed full-resolution centerline regression from segment midpoint
          let uMin = Infinity;
          let uMax = -Infinity;
          let uSum = 0;
          let vSum = 0;
          for (const p of seg) {
            const fu = (orient === 'h' ? p.x : p.y) / scaleF;
            const fv = (orient === 'h' ? p.y : p.x) / scaleF;
            if (fu < uMin) uMin = fu;
            if (fu > uMax) uMax = fu;
            uSum += fu;
            vSum += fv;
          }
          const uMid = uSum / seg.length;
          const vMid = vSum / seg.length;
          const uStart = Math.max(0, Math.round(uMin));
          const uEnd = Math.min(maxUAxis - 1, Math.round(uMax));
          const spanPx = uEnd - uStart + 1;
          const lengthPt = spanPx / pxPerPtU;
          if (lengthPt < 26 || spanPx < 18) continue;

          // Trace full-res centerline on binary mask within a +/-searchHalfPx corridor
          const samples: Array<{ u: number; v: number }> = [];
          let lastGoodV = vMid;
          let badGapCols = 0;
          let curMissing = 0;

          for (let u = uStart; u <= uEnd; u++) {
            const vPred = vMid + slopeInit * (u - uMid);
            const vLo = Math.max(0, Math.round(vPred) - searchHalfPx);
            const vHi = Math.min(maxVAxis - 1, Math.round(vPred) + searchHalfPx);

            let bestCenter = -1;
            let bestLen = 0;
            let bestDist = Infinity;
            let v = vLo;
            while (v <= vHi) {
              const isDark =
                orient === 'h' ? mask[v * imgW + u] === 1 : mask[u * imgW + v] === 1;
              if (!isDark) {
                v++;
                continue;
              }
              let r0 = v;
              let r1 = v;
              while (
                r0 > 0 &&
                v - r0 <= maxThickV + 2 &&
                (orient === 'h' ? mask[(r0 - 1) * imgW + u] === 1 : mask[u * imgW + (r0 - 1)] === 1)
              ) {
                r0--;
              }
              while (
                r1 < maxVAxis - 1 &&
                r1 - v <= maxThickV + 2 &&
                (orient === 'h' ? mask[(r1 + 1) * imgW + u] === 1 : mask[u * imgW + (r1 + 1)] === 1)
              ) {
                r1++;
              }
              const runLen = r1 - r0 + 1;
              const center = (r0 + r1) * 0.5;
              const dist =
                Math.abs(center - vPred) +
                (samples.length > 0 ? Math.abs(center - lastGoodV) * 0.35 : 0);
              if (dist < bestDist) {
                bestDist = dist;
                bestCenter = center;
                bestLen = runLen;
              }
              v = Math.max(v + 1, r1 + 1);
            }

            if (bestCenter >= 0 && bestLen <= maxThickV) {
              samples.push({ u, v: bestCenter });
              lastGoodV = bestCenter;
              if (curMissing > 5) badGapCols += curMissing;
              curMissing = 0;
            } else if (bestCenter >= 0 && bestLen > maxThickV) {
              curMissing = 0;
            } else {
              curMissing++;
            }
          }
          if (curMissing > 5) badGapCols += curMissing;

          if (samples.length / spanPx < 0.7) continue;
          if (badGapCols / spanPx > 0.16) continue;

          const fitOls = (pts: Array<{ u: number; v: number }>) => {
            let su = 0;
            let sv = 0;
            for (const p of pts) {
              su += p.u;
              sv += p.v;
            }
            const mu = su / pts.length;
            const mv = sv / pts.length;
            let sxx = 0;
            let sxy = 0;
            for (const p of pts) {
              const du = p.u - mu;
              sxx += du * du;
              sxy += du * (p.v - mv);
            }
            const a = sxx > 1e-6 ? sxy / sxx : 0;
            return { a, b: mv, mu };
          };

          const pass1 = fitOls(samples);
          const resids = samples.map((p) =>
            Math.abs(p.v - (pass1.a * (p.u - pass1.mu) + pass1.b))
          );
          const sortedRes = [...resids].sort((x, y) => x - y);
          const medRes = sortedRes[Math.floor(sortedRes.length * 0.5)] || 0;
          const inlierThresh = Math.max(1.6, medRes * 2.4);
          const inliers = samples.filter((_, idx) => resids[idx] <= inlierThresh);
          if (inliers.length < Math.max(16, spanPx * 0.65)) continue;

          const pass2 = fitOls(inliers);
          let sqErrSum = 0;
          for (const p of inliers) {
            const err = p.v - (pass2.a * (p.u - pass2.mu) + pass2.b);
            sqErrSum += err * err;
          }
          const rmsResidualPx = Math.sqrt(sqErrSum / inliers.length);
          if (rmsResidualPx > 1.25) continue;

          const segDeg =
            orient === 'h'
              ? (Math.atan(pass2.a) * 180) / Math.PI
              : (-Math.atan(pass2.a) * 180) / Math.PI;
          if (!Number.isFinite(segDeg) || Math.abs(segDeg) > 20) continue;

          const coverage = Math.min(1, samples.length / spanPx);
          const straightScore = Math.max(0, Math.min(1, 1 - rmsResidualPx / 2.5));
          const confidence = Math.max(
            0.5,
            Math.min(0.99, coverage * 0.6 + straightScore * 0.4)
          );

          const uStartPt = uStart / pxPerPtU;
          const uEndPt = uEnd / pxPerPtU;
          const vMidPt = pass2.b / pxPerPtV;

          const dupIdx = candidates.findIndex(
            (c) =>
              c.orientation === orient &&
              Math.abs(c.vMidPt - vMidPt) <= 2.5 &&
              Math.min(c.uEndPt, uEndPt) - Math.max(c.uStartPt, uStartPt) >=
                0.55 * Math.min(c.lengthPt, lengthPt)
          );
          const nextCand: ExtractedCandidate = {
            orientation: orient,
            angleDeg: Number(segDeg.toFixed(4)),
            lengthPt: Number(lengthPt.toFixed(1)),
            confidence: Number(confidence.toFixed(4)),
            source: 'raster-line',
            uStartPt,
            uEndPt,
            vMidPt,
          };
          if (dupIdx >= 0) {
            if (
              nextCand.lengthPt * nextCand.confidence >
              candidates[dupIdx].lengthPt * candidates[dupIdx].confidence
            ) {
              candidates[dupIdx] = nextCand;
            }
          } else {
            candidates.push(nextCand);
          }
        }
      }
    };

    fitRaySegments(hMap, hPtsX, hPtsY, 'h');
    fitRaySegments(vMap, vPtsX, vPtsY, 'v');
    return candidates.map(({ uStartPt: _u0, uEndPt: _u1, vMidPt: _v0, ...rest }) => rest);
  };

  const tiltedCandidates = detectTiltedLineCandidates();

  return {
    lines: orthoLines,
    skewCandidates: tiltedCandidates,
    skewEstimate: estimateSkewFromLines(tiltedCandidates),
  };
}
