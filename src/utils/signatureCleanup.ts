export interface RgbaColor {
  r: number;
  g: number;
  b: number;
}

export interface NormalizedCropBox {
  left: number;   // 0..1
  top: number;    // 0..1
  right: number;  // 0..1
  bottom: number; // 0..1
}

export interface SignatureImageCleanupResult {
  previewCanvas: HTMLCanvasElement;
  bgColor: RgbaColor;
  isDarkBackground: boolean;
  autoCrop: NormalizedCropBox;
}

/**
 * Loads an image element from a File or Data URL.
 */
export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load signature image.'));
    img.src = src;
  });
}

/**
 * Step A: Downscales large images to maxDim (~1200px) for fast interactive preview.
 */
export function createScaledCanvas(
  img: HTMLImageElement,
  maxDim = 1200
): HTMLCanvasElement {
  const natW = Math.max(1, img.naturalWidth || img.width);
  const natH = Math.max(1, img.naturalHeight || img.height);
  const scale = maxDim > 0 && Math.max(natW, natH) > maxDim ? maxDim / Math.max(natW, natH) : 1;
  const w = Math.max(1, Math.round(natW * scale));
  const h = Math.max(1, Math.round(natH * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (ctx) {
    ctx.drawImage(img, 0, 0, w, h);
  }
  return canvas;
}

/**
 * Step B: Dynamic modal background color detection.
 * Scans quantized RGB buckets across the image (weighted slightly toward perimeter pixels
 * so dense signatures still identify the paper color cleanly), then computes the exact
 * average RGB of the dominant modal bucket.
 */
export function detectModalBackgroundColor(imageData: ImageData): {
  bgColor: RgbaColor;
  isDarkBackground: boolean;
} {
  const { data, width, height } = imageData;
  const bucketCounts = new Map<
    number,
    { weight: number; rSum: number; gSum: number; bSum: number; pxCount: number }
  >();

  // Step through pixels (stride 1 for small, stride 2 for larger images)
  const totalPx = width * height;
  const stride = totalPx > 500_000 ? 2 : 1;
  const marginX = Math.max(2, Math.floor(width * 0.1));
  const marginY = Math.max(2, Math.floor(height * 0.1));

  for (let y = 0; y < height; y += stride) {
    const isBorderY = y < marginY || y >= height - marginY;
    for (let x = 0; x < width; x += stride) {
      const idx = (y * width + x) * 4;
      const a = data[idx + 3];
      if (a < 25) continue; // ignore already transparent pixels

      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      // Quantize to 5-bit per channel (32 levels) to find modal paper tone robustly
      const qr = r >> 3;
      const qg = g >> 3;
      const qb = b >> 3;
      const key = (qr << 10) | (qg << 5) | qb;

      const isBorder = isBorderY || x < marginX || x >= width - marginX;
      const w = isBorder ? 2 : 1;

      const existing = bucketCounts.get(key);
      if (existing) {
        existing.weight += w;
        existing.rSum += r;
        existing.gSum += g;
        existing.bSum += b;
        existing.pxCount += 1;
      } else {
        bucketCounts.set(key, {
          weight: w,
          rSum: r,
          gSum: g,
          bSum: b,
          pxCount: 1,
        });
      }
    }
  }

  let best: { weight: number; rSum: number; gSum: number; bSum: number; pxCount: number } | null =
    null;
  for (const entry of bucketCounts.values()) {
    if (!best || entry.weight > best.weight) {
      best = entry;
    }
  }

  if (!best || best.pxCount === 0) {
    return { bgColor: { r: 255, g: 255, b: 255 }, isDarkBackground: false };
  }

  const bgColor: RgbaColor = {
    r: Math.round(best.rSum / best.pxCount),
    g: Math.round(best.gSum / best.pxCount),
    b: Math.round(best.bSum / best.pxCount),
  };
  const luminance = 0.2126 * bgColor.r + 0.7152 * bgColor.g + 0.0722 * bgColor.b;
  return {
    bgColor,
    isDarkBackground: luminance < 115,
  };
}

/**
 * Computes D_inner and D_outer thresholds from a single 0..100 sensitivity slider.
 * Higher sensitivity aggressively wipes shadows/paper grain; lower sensitivity keeps faint ink.
 */
export function computeThresholdsFromSensitivity(sensitivity: number): {
  dInner: number;
  dOuter: number;
} {
  const s = Math.max(0, Math.min(100, sensitivity));
  const dInner = 8 + s * 1.15; // s=0 -> 8, s=50 -> 65.5, s=100 -> 123
  const band = 36 + s * 0.35;  // smooth feather width: 36..71
  return {
    dInner,
    dOuter: dInner + band,
  };
}

/**
 * Step C: Pixel-by-pixel Euclidean RGB distance + soft-edge linear alpha ramping.
 * Strictly preserves original R, G, B pixel channels untouched (zero flat monochrome recoloring).
 * Also computes a tight bounding box around non-transparent pixels.
 */
export function applySignatureBackgroundCleanup(params: {
  sourceCanvas: HTMLCanvasElement;
  sensitivity: number;
  invertedMode?: boolean;
  overrideBgColor?: RgbaColor;
}): SignatureImageCleanupResult {
  const { sourceCanvas, sensitivity, invertedMode = false, overrideBgColor } = params;
  const width = sourceCanvas.width;
  const height = sourceCanvas.height;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = width;
  outCanvas.height = height;
  const outCtx = outCanvas.getContext('2d', { willReadFrequently: true });
  const srcCtx = sourceCanvas.getContext('2d', { willReadFrequently: true });
  if (!outCtx || !srcCtx) {
    return {
      previewCanvas: outCanvas,
      bgColor: { r: 255, g: 255, b: 255 },
      isDarkBackground: false,
      autoCrop: { left: 0, top: 0, right: 1, bottom: 1 },
    };
  }

  const imgData = srcCtx.getImageData(0, 0, width, height);
  const { bgColor, isDarkBackground } = overrideBgColor
    ? {
        bgColor: overrideBgColor,
        isDarkBackground:
          0.2126 * overrideBgColor.r + 0.7152 * overrideBgColor.g + 0.0722 * overrideBgColor.b <
          115,
      }
    : detectModalBackgroundColor(imgData);

  const { dInner, dOuter } = computeThresholdsFromSensitivity(sensitivity);
  const span = Math.max(1, dOuter - dInner);
  const data = imgData.data;

  // For white ink on dark paper when user toggles invertedMode (or auto-detected dark paper):
  // If `invertedMode` is requested when C_bg happened to be light or user wants distance inverted:
  // Note: when paper is dark & ink is white, Euclidean distance from dark C_bg is already large for white ink,
  // unless user explicitly flips inverted distance logic or wants light-ink foreground boosted.
  // We compute standard Euclidean distance from C_bg, and if `invertedMode` flips an off-paper mask,
  // wait: if C_bg is dark, high distance = white ink! If user uploaded an image where C_bg was detected
  // as ink or wants inverted luminance foreground on dark paper, we evaluate against luminance if invertedMode differs from natural bg.
  const useLightInkBoost = invertedMode;

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x++) {
      const i = rowOffset + x * 4;
      const origA = data[i + 3];
      if (origA === 0) continue;

      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];

      let dist = Math.hypot(r - bgColor.r, g - bgColor.g, b - bgColor.b);
      if (useLightInkBoost && !isDarkBackground) {
        // User explicitly toggled inverted mode on a lighter-background image: invert distance ratio
        const maxDist = 441.67;
        dist = Math.max(0, maxDist - dist);
      }

      const ramp = Math.max(0, Math.min(255, Math.round((255 * (dist - dInner)) / span)));
      const finalAlpha = origA === 255 ? ramp : Math.round((ramp * origA) / 255);

      // Strictly preserve original R, G, B channels untouched; only modify alpha!
      data[i + 3] = finalAlpha;

      if (finalAlpha > 14) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  outCtx.putImageData(imgData, 0, 0);

  let autoCrop: NormalizedCropBox = { left: 0, top: 0, right: 1, bottom: 1 };
  if (maxX >= minX && maxY >= minY) {
    const padX = Math.max(2, Math.round(width * 0.01));
    const padY = Math.max(2, Math.round(height * 0.01));
    autoCrop = {
      left: Math.max(0, (minX - padX) / width),
      top: Math.max(0, (minY - padY) / height),
      right: Math.min(1, (maxX + 1 + padX) / width),
      bottom: Math.min(1, (maxY + 1 + padY) / height),
    };
  }

  return {
    previewCanvas: outCanvas,
    bgColor,
    isDarkBackground,
    autoCrop,
  };
}

/**
 * Crops a processed canvas using normalized 0..1 crop bounds and returns a transparent PNG Data URL.
 */
export function exportCroppedSignatureDataUrl(
  canvas: HTMLCanvasElement,
  crop: NormalizedCropBox
): string {
  const sx = Math.max(0, Math.min(canvas.width - 1, Math.floor(crop.left * canvas.width)));
  const sy = Math.max(0, Math.min(canvas.height - 1, Math.floor(crop.top * canvas.height)));
  const ex = Math.max(sx + 1, Math.min(canvas.width, Math.ceil(crop.right * canvas.width)));
  const ey = Math.max(sy + 1, Math.min(canvas.height, Math.ceil(crop.bottom * canvas.height)));
  const cw = Math.max(1, ex - sx);
  const ch = Math.max(1, ey - sy);

  const out = document.createElement('canvas');
  out.width = cw;
  out.height = ch;
  const ctx = out.getContext('2d');
  if (ctx) {
    ctx.drawImage(canvas, sx, sy, cw, ch, 0, 0, cw, ch);
  }
  return out.toDataURL('image/png');
}

/**
 * Renders a cleaned visible sub-region directly from the full-resolution image
 * up to native image resolution so zooming into large images stays sharp without lag.
 */
export function renderCleanedImageRegion(params: {
  fullImage: HTMLImageElement;
  normRect: NormalizedCropBox;
  targetWidthPx: number;
  targetHeightPx: number;
  sensitivity: number;
  invertedMode: boolean;
  overrideBgColor: RgbaColor;
}): HTMLCanvasElement {
  const {
    fullImage,
    normRect,
    targetWidthPx,
    targetHeightPx,
    sensitivity,
    invertedMode,
    overrideBgColor,
  } = params;
  const natW = Math.max(1, fullImage.naturalWidth || fullImage.width);
  const natH = Math.max(1, fullImage.naturalHeight || fullImage.height);

  const sx = Math.max(0, Math.min(natW - 1, normRect.left * natW));
  const sy = Math.max(0, Math.min(natH - 1, normRect.top * natH));
  const ex = Math.max(sx + 1, Math.min(natW, normRect.right * natW));
  const ey = Math.max(sy + 1, Math.min(natH, normRect.bottom * natH));
  const sw = Math.max(1, ex - sx);
  const sh = Math.max(1, ey - sy);

  const outW = Math.max(1, Math.min(Math.round(sw), Math.round(targetWidthPx)));
  const outH = Math.max(1, Math.min(Math.round(sh), Math.round(targetHeightPx)));

  const sliceCanvas = document.createElement('canvas');
  sliceCanvas.width = outW;
  sliceCanvas.height = outH;
  const ctx = sliceCanvas.getContext('2d', { willReadFrequently: true });
  if (ctx) {
    ctx.drawImage(fullImage, sx, sy, sw, sh, 0, 0, outW, outH);
  }

  return applySignatureBackgroundCleanup({
    sourceCanvas: sliceCanvas,
    sensitivity,
    invertedMode,
    overrideBgColor,
  }).previewCanvas;
}

/**
 * Trims transparent outer padding around drawn or typed signatures to tightly fit ink bounds.
 */
export function trimTransparentCanvas(
  source: HTMLCanvasElement,
  paddingPx = 6
): { dataUrl: string; width: number; height: number } {
  const { width, height } = source;
  const ctx = source.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return { dataUrl: source.toDataURL('image/png'), width, height };
  }
  const { data } = ctx.getImageData(0, 0, width, height);
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (data[rowOffset + x * 4 + 3] > 8) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return { dataUrl: source.toDataURL('image/png'), width, height };
  }

  const sx = Math.max(0, minX - paddingPx);
  const sy = Math.max(0, minY - paddingPx);
  const ex = Math.min(width, maxX + 1 + paddingPx);
  const ey = Math.min(height, maxY + 1 + paddingPx);
  const cw = Math.max(1, ex - sx);
  const ch = Math.max(1, ey - sy);

  const out = document.createElement('canvas');
  out.width = cw;
  out.height = ch;
  const octx = out.getContext('2d');
  if (octx) {
    octx.drawImage(source, sx, sy, cw, ch, 0, 0, cw, ch);
  }
  return { dataUrl: out.toDataURL('image/png'), width: cw, height: ch };
}
