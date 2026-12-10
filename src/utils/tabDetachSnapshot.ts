/**
 * Fast offscreen 2D <canvas> composer for native Win32 UpdateLayeredWindow tab-detach ghost previews.
 * Renders a crisp miniature HezPDF window (mini tab bar + stylized mini ribbon + shrunk live PDF page
 * or clean document placeholder) into a 296x208 RGBA buffer with 12px outer padding for soft shadow.
 */

const GHOST_WIDTH = 296;
const GHOST_HEIGHT = 208;
const OUTER_PAD = 12;
const CARD_X = OUTER_PAD;
const CARD_Y = OUTER_PAD;
const CARD_W = GHOST_WIDTH - OUTER_PAD * 2; // 272
const CARD_H = GHOST_HEIGHT - OUTER_PAD * 2; // 184
const CARD_RADIUS = 10;
const TAB_BAR_H = 26;
const RIBBON_H = 22;

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.arcTo(x + w, y, x + w, y + radius, radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.arcTo(x + w, y + h, x + w - radius, y + h, radius);
  ctx.lineTo(x + radius, y + h);
  ctx.arcTo(x, y + h, x, y + h - radius, radius);
  ctx.lineTo(x, y + radius);
  ctx.arcTo(x, y, x + radius, y, radius);
  ctx.closePath();
}

function traceTopRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h));
  ctx.beginPath();
  ctx.moveTo(x, y + h);
  ctx.lineTo(x, y + radius);
  ctx.arcTo(x, y, x + radius, y, radius);
  ctx.lineTo(x + w - radius, y);
  ctx.arcTo(x + w, y, x + w, y + radius, radius);
  ctx.lineTo(x + w, y + h);
  ctx.closePath();
}

function truncateTextToWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  if (maxWidth <= 0) return '';
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = '…';
  const ellipsisW = ctx.measureText(ellipsis).width;
  if (ellipsisW >= maxWidth) return ellipsis;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(text.slice(0, mid)).width + ellipsisW <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return `${text.slice(0, lo)}${ellipsis}`;
}

function drawPlaceholderSheet(
  ctx: CanvasRenderingContext2D,
  availX: number,
  availY: number,
  availW: number,
  availH: number,
  isBlueprintMode: boolean
): void {
  const aspect = isBlueprintMode ? 11 / 8.5 : 8.5 / 11;
  let sheetW = availW;
  let sheetH = sheetW / aspect;
  if (sheetH > availH) {
    sheetH = availH;
    sheetW = sheetH * aspect;
  }
  sheetW = Math.max(40, Math.round(sheetW));
  sheetH = Math.max(40, Math.round(sheetH));
  const sheetX = Math.round(availX + (availW - sheetW) / 2);
  const sheetY = Math.round(availY + (availH - sheetH) / 2);

  // Page sheet with subtle elevation
  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.16)';
  ctx.shadowBlur = 4;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 1.5;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(sheetX, sheetY, sheetW, sheetH);
  ctx.restore();

  // Crisp 1px page outline
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.16)';
  ctx.lineWidth = 1;
  ctx.strokeRect(sheetX + 0.5, sheetY + 0.5, sheetW - 1, sheetH - 1);

  const innerX = sheetX + 10;
  const innerW = Math.max(16, sheetW - 20);

  if (isBlueprintMode) {
    // Subtle schematic architectural frame + title block placeholder
    ctx.strokeStyle = 'rgba(14, 116, 144, 0.28)';
    ctx.lineWidth = 1;
    ctx.strokeRect(sheetX + 6.5, sheetY + 6.5, sheetW - 13, sheetH - 13);

    // Schematic drafting boxes
    ctx.strokeStyle = '#cbd5e1';
    ctx.strokeRect(sheetX + 14.5, sheetY + 14.5, Math.round(sheetW * 0.48), Math.round(sheetH * 0.42));
    ctx.strokeRect(
      sheetX + 14.5 + Math.round(sheetW * 0.53),
      sheetY + 14.5,
      Math.max(18, sheetW - 30 - Math.round(sheetW * 0.53)),
      Math.round(sheetH * 0.28)
    );

    // Subtle skeleton lines in lower-left & title block in lower-right
    ctx.fillStyle = '#e2e8f0';
    const lineYStart = sheetY + Math.round(sheetH * 0.65);
    for (let i = 0; i < 3; i++) {
      const ly = lineYStart + i * 7;
      if (ly + 3 >= sheetY + sheetH - 9) break;
      ctx.fillRect(sheetX + 14, ly, Math.round(sheetW * (i === 2 ? 0.32 : 0.44)), 3);
    }
    const tbW = Math.round(sheetW * 0.28);
    const tbH = Math.round(sheetH * 0.24);
    ctx.fillStyle = '#f0f9ff';
    ctx.fillRect(sheetX + sheetW - 7 - tbW, sheetY + sheetH - 7 - tbH, tbW, tbH);
    ctx.strokeStyle = '#93c5fd';
    ctx.strokeRect(
      sheetX + sheetW - 7 - tbW + 0.5,
      sheetY + sheetH - 7 - tbH + 0.5,
      tbW - 1,
      tbH - 1
    );
    return;
  }

  // Standard portrait PDF document skeleton lines
  let y = sheetY + 11;
  ctx.fillStyle = '#93c5fd';
  ctx.fillRect(innerX, y, Math.round(innerW * 0.34), 3);
  y += 7;
  ctx.fillStyle = '#cbd5e1';
  ctx.fillRect(innerX, y, Math.round(innerW * 0.72), 4.5);
  y += 10;

  const ratios = [0.95, 0.88, 0.92, 0.64, 0, 0.94, 0.86, 0.9, 0.78, 0.52];
  ctx.fillStyle = '#e2e8f0';
  for (let i = 0; i < ratios.length; i++) {
    if (y + 3.5 >= sheetY + sheetH - 9) break;
    const ratio = ratios[i];
    if (ratio === 0) {
      y += 5;
      continue;
    }
    ctx.fillRect(innerX, y, Math.round(innerW * ratio), 3);
    y += 7;
  }
}

function resolveViewportBackground(viewportEl?: HTMLElement | null): string {
  if (viewportEl && typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const bg = window.getComputedStyle(viewportEl).backgroundColor?.trim();
    if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') {
      return bg;
    }
  }
  return '#cbd5e1';
}

export function buildTabDetachGhostBitmap(opts: {
  fileName: string;
  isDirty?: boolean;
  isBlueprintMode?: boolean;
  viewportEl?: HTMLElement | null;
}): { width: number; height: number; rgba: Uint8Array } | null {
  if (typeof document === 'undefined') return null;

  const canvas = document.createElement('canvas');
  canvas.width = GHOST_WIDTH;
  canvas.height = GHOST_HEIGHT;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  const isDirty = Boolean(opts.isDirty);
  const isBlueprintMode = Boolean(opts.isBlueprintMode);
  const label = (opts.fileName || '').trim() || 'Document.pdf';

  // 1) Card + soft drop shadow inside 12px transparent outer padding
  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.35)';
  ctx.shadowBlur = 12;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 5;
  ctx.fillStyle = '#ffffff';
  traceRoundedRect(ctx, CARD_X, CARD_Y, CARD_W, CARD_H, CARD_RADIUS);
  ctx.fill();
  ctx.restore();

  // Clip all interior layers to the rounded card
  ctx.save();
  traceRoundedRect(ctx, CARD_X, CARD_Y, CARD_W, CARD_H, CARD_RADIUS);
  ctx.clip();

  // 2) Mini Tab Bar (~26px high)
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(CARD_X, CARD_Y, CARD_W, TAB_BAR_H);

  // Subtle right-side "HezPDF" branding
  ctx.save();
  ctx.font = '600 8.5px "Segoe UI", -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillStyle = 'rgba(148, 163, 184, 0.85)';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText('HezPDF', CARD_X + CARD_W - 9, CARD_Y + TAB_BAR_H / 2 + 0.5);
  ctx.restore();

  // Miniature active tab pill
  const tabX = CARD_X + 6;
  const tabY = CARD_Y + 5;
  const tabH = TAB_BAR_H - 5;
  const tabW = CARD_W - 58;
  ctx.fillStyle = isBlueprintMode ? '#e0f2fe' : '#ffffff';
  traceTopRoundedRect(ctx, tabX, tabY, tabW, tabH, 5);
  ctx.fill();

  let textStartX = tabX + 8;
  if (isDirty) {
    ctx.beginPath();
    ctx.arc(tabX + 10, tabY + tabH / 2 + 0.5, 2.6, 0, Math.PI * 2);
    ctx.fillStyle = '#f59e0b';
    ctx.fill();
    textStartX = tabX + 16.5;
  }

  ctx.save();
  ctx.font = '600 9.5px "Segoe UI", -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillStyle = '#0f172a';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const maxTextW = Math.max(24, tabX + tabW - 7 - textStartX);
  const truncatedLabel = truncateTextToWidth(ctx, label, maxTextW);
  ctx.fillText(truncatedLabel, textStartX, tabY + tabH / 2 + 0.5);
  ctx.restore();

  // 3) Mini Stylized Ribbon (~22px high)
  const ribbonY = CARD_Y + TAB_BAR_H;
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(CARD_X, ribbonY, CARD_W, RIBBON_H);

  // Crisp ribbon bottom border
  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(CARD_X, ribbonY + RIBBON_H - 1, CARD_W, 1);

  // Clean miniature schematic tool-group pills & dividers
  const pillY = ribbonY + 6;
  const pillH = 9;
  const groups: Array<Array<{ w: number; color: string }>> = [
    [
      { w: 22, color: isBlueprintMode ? '#bae6fd' : '#dbeafe' },
      { w: 14, color: '#e2e8f0' },
      { w: 14, color: '#e2e8f0' },
    ],
    [
      { w: 16, color: '#e2e8f0' },
      { w: 18, color: '#cbd5e1' },
      { w: 14, color: '#e2e8f0' },
    ],
    [
      { w: 20, color: '#e2e8f0' },
      { w: 16, color: '#e2e8f0' },
    ],
    [
      { w: 18, color: '#cbd5e1' },
      { w: 14, color: '#e2e8f0' },
    ],
  ];

  let gx = CARD_X + 8;
  for (let gIdx = 0; gIdx < groups.length; gIdx++) {
    const group = groups[gIdx];
    for (let pIdx = 0; pIdx < group.length; pIdx++) {
      const item = group[pIdx];
      if (gx + item.w > CARD_X + CARD_W - 8) break;
      ctx.fillStyle = item.color;
      traceRoundedRect(ctx, gx, pillY, item.w, pillH, 2.5);
      ctx.fill();
      if (gIdx === 0 && pIdx === 0) {
        ctx.fillStyle = isBlueprintMode ? '#0284c7' : '#3b82f6';
        traceRoundedRect(ctx, gx + 3, pillY + 2.5, 4, 4, 1);
        ctx.fill();
      }
      gx += item.w + 4;
    }
    if (gIdx < groups.length - 1 && gx + 5 < CARD_X + CARD_W - 8) {
      ctx.fillStyle = '#cbd5e1';
      ctx.fillRect(gx + 1, ribbonY + 5, 1, RIBBON_H - 11);
      gx += 7;
    }
  }

  // 4) Real Full-Width Viewport Capture (cropped naturally from the top, zero artificial margins)
  const miniViewportTop = ribbonY + RIBBON_H;
  const miniViewportH = CARD_H - TAB_BAR_H - RIBBON_H;
  const destViewportW = CARD_W;
  const viewportBg = resolveViewportBackground(opts.viewportEl);

  ctx.save();
  ctx.beginPath();
  ctx.rect(CARD_X, miniViewportTop, destViewportW, miniViewportH);
  ctx.clip();

  ctx.fillStyle = viewportBg;
  ctx.fillRect(CARD_X, miniViewportTop, destViewportW, miniViewportH);

  let drewLiveViewport = false;
  const viewportEl = opts.viewportEl;
  if (viewportEl) {
    const viewportRect = viewportEl.getBoundingClientRect();
    if (viewportRect.width > 0 && viewportRect.height > 0) {
      const scale = destViewportW / viewportRect.width;
      const canvases = viewportEl.querySelectorAll('canvas');

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'medium';

      for (let i = 0; i < canvases.length; i++) {
        const srcCanvas = canvases[i];
        if (srcCanvas.width <= 0 || srcCanvas.height <= 0) continue;

        const canvasRect = srcCanvas.getBoundingClientRect();
        if (canvasRect.width <= 0 || canvasRect.height <= 0) continue;

        const interLeft = Math.max(canvasRect.left, viewportRect.left);
        const interTop = Math.max(canvasRect.top, viewportRect.top);
        const interRight = Math.min(canvasRect.right, viewportRect.right);
        const interBottom = Math.min(canvasRect.bottom, viewportRect.bottom);
        const interWidth = interRight - interLeft;
        const interHeight = interBottom - interTop;
        if (interWidth <= 0 || interHeight <= 0) continue;

        const destX = CARD_X + (interLeft - viewportRect.left) * scale;
        const destY = miniViewportTop + (interTop - viewportRect.top) * scale;
        const destW = interWidth * scale;
        const destH = interHeight * scale;
        if (destY >= miniViewportTop + miniViewportH) continue;

        const pxPerCssX = srcCanvas.width / canvasRect.width;
        const pxPerCssY = srcCanvas.height / canvasRect.height;
        const sx = Math.max(0, (interLeft - canvasRect.left) * pxPerCssX);
        const sy = Math.max(0, (interTop - canvasRect.top) * pxPerCssY);
        const sw = Math.min(srcCanvas.width - sx, interWidth * pxPerCssX);
        const sh = Math.min(srcCanvas.height - sy, interHeight * pxPerCssY);
        if (sw <= 0 || sh <= 0) continue;

        try {
          if (!srcCanvas.classList.contains('absolute')) {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(destX, destY, destW, destH);
          }
          ctx.drawImage(srcCanvas, sx, sy, sw, sh, destX, destY, destW, destH);
          drewLiveViewport = true;
        } catch {
          // Skip unreadable/tainted canvas and keep checking remaining canvases
        }
      }
    }
  }

  if (!drewLiveViewport) {
    const vpPad = 8;
    drawPlaceholderSheet(
      ctx,
      CARD_X + vpPad,
      miniViewportTop + vpPad,
      destViewportW - vpPad * 2,
      miniViewportH - vpPad * 2,
      isBlueprintMode
    );
  }

  // End mini-viewport clip
  ctx.restore();

  // End rounded-card clip
  ctx.restore();

  // 5) Crisp 1px outer blue border around the rounded card
  ctx.save();
  ctx.strokeStyle = 'rgba(59, 130, 246, 0.75)';
  ctx.lineWidth = 1;
  traceRoundedRect(ctx, CARD_X + 0.5, CARD_Y + 0.5, CARD_W - 1, CARD_H - 1, CARD_RADIUS);
  ctx.stroke();
  ctx.restore();

  try {
    const imageData = ctx.getImageData(0, 0, GHOST_WIDTH, GHOST_HEIGHT);
    const { data } = imageData;
    return {
      width: GHOST_WIDTH,
      height: GHOST_HEIGHT,
      rgba: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    };
  } catch {
    return null;
  }
}
