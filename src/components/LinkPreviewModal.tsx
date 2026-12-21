import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { RenderTask } from 'pdfjs-dist';
import {
  ArrowLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  GripHorizontal,
  Loader2,
  Maximize2,
  Minimize2,
  Minus,
  MoveHorizontal,
  Pin,
  PinOff,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { DocumentViewMode, InspectZoomSettings, PageDimension } from '../types/pdf';
import {
  type BlueprintSheetMeta,
  getCachedBlueprintSheetMeta,
  subscribeBlueprintSheetMeta,
} from '../utils/blueprintSheetIndex';
import { type DesktopPageLink, getDesktopBridge } from '../utils/desktopBridge';
import { formatUriHoverLabel, isGotoPageLink, isUriPageLink } from '../utils/pdfLinkUtils';
import { fetchPageLinksViaDesktop } from '../utils/pageDataHub';
import { detectBlankPageViaPdfium } from '../utils/blankPageDetect';
import {
  computeInspectZoomScale,
  pageRenderCache,
  resolveInspectBackingScale,
} from '../utils/pageRenderCache';
import { ensurePdfJsDoc, isDesktopPdfiumActiveForDoc } from '../utils/pdfJsLazyLoader';
import {
  clearUiSnapActiveDragSeams,
  computeActiveSeamsForRect,
  getRegisteredUiSnapTargets,
  getViewportAndRibbonBounds,
  loadUiSnapSettings,
  registerUiSnapTarget,
  setUiSnapActiveDragSeams,
} from '../utils/uiSnapRegistry';
import { OVERLAY_TIER_Z, OverlayPortal } from '../utils/uiStacking';
import {
  computeCursorAnchoredNormalizedView,
  computeWheelZoomScale,
} from '../utils/viewportZoomMath';
import { useUiPanelSnap } from '../hooks/useUiPanelSnap';

const MODAL_ID = 'link-preview-modal';
export const LINK_PREVIEW_BOUNDS_STORAGE_KEY = 'hezpdf.linkPreviewBounds.v1';
const HEADER_HEIGHT_PX = 36;
const MIN_MODAL_WIDTH = 240;
const MIN_MODAL_HEIGHT = 220;
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 32.0;
const PAGE_GAP_PX = 16;
const STACK_PAD_TOP = 12;
const STACK_PAD_BOTTOM = 12;
const MAX_PREVIEW_BACK_STACK = 30;
const ZOOM_PRESETS = [50, 75, 100, 125, 150, 200, 400, 800, 1600, 3200];

type ResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
type PreviewZoomMode = 'custom' | 'actual' | 'fit-page' | 'fit-width';

export interface LinkPreviewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface PreviewViewState {
  zoom: number;
  /** Horizontal offset from stack center in unscaled PDF points (0 = centered). */
  centerPtX: number;
  /** Vertical scroll offset from top of continuous stack in CSS px. */
  scrollTop: number;
}

interface PreviewBackEntry {
  page: number;
  yNorm?: number;
  zoom: number;
  centerPtX: number;
}

interface HiResRegionMeta {
  pageKey: string;
  scale: number;
  normX: number;
  normY: number;
  normW: number;
  normH: number;
}

interface StackMetrics {
  numPages: number;
  pageWidths: Float64Array;
  pageHeights: Float64Array;
  prefixTopUnscaled: Float64Array;
  totalUnscaledH: number;
}

export interface LinkPreviewModalProps {
  open: boolean;
  tabId: string;
  docKey: string;
  docRevision: number;
  numPages: number;
  pageDimensions: Record<number, PageDimension>;
  targetPage: number;
  targetYNorm?: number;
  sheetLabel?: string | null;
  launchNonce?: number;
  viewMode: DocumentViewMode;
  inspectZoomSettings: InspectZoomSettings;
  viewportRef: React.RefObject<HTMLDivElement | null>;
  tabStripContainerRef?: React.RefObject<HTMLDivElement | null>;
  onChangePage: (pageNumber: number) => void;
  onJumpToPage: (pageNumber: number, targetYNorm?: number) => void;
  onOpenExternalUri?: (uri: string) => void;
  onClose: () => void;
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

function getTabStripBottom(tabStripContainerRef?: React.RefObject<HTMLDivElement | null>): number {
  const el = tabStripContainerRef?.current;
  if (el) {
    const r = el.getBoundingClientRect();
    if (r.height > 0 && r.bottom > 0 && r.bottom < window.innerHeight * 0.5) {
      return Math.round(r.bottom);
    }
  }
  return 32;
}

function computeDefaultBounds(
  viewportRef: React.RefObject<HTMLDivElement | null>
): LinkPreviewBounds {
  const vpRect = getPdfViewportRect(viewportRef);
  const maxModalW = Math.max(MIN_MODAL_WIDTH, Math.min(560, Math.floor(vpRect.width * 0.48)));
  const width = clamp(maxModalW, MIN_MODAL_WIDTH, Math.max(MIN_MODAL_WIDTH, vpRect.width - 16));
  const height = Math.max(MIN_MODAL_HEIGHT, vpRect.height);
  const x = Math.max(vpRect.left, Math.round(vpRect.right - width));
  const y = Math.round(vpRect.top);
  return { x, y, width, height };
}

function clampBoundsToViewport(
  bounds: LinkPreviewBounds,
  viewportRef: React.RefObject<HTMLDivElement | null>
): LinkPreviewBounds {
  void viewportRef;
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const maxW = Math.max(MIN_MODAL_WIDTH, vw);
  const maxH = Math.max(MIN_MODAL_HEIGHT, vh);
  const width = clamp(Math.round(bounds.width), MIN_MODAL_WIDTH, maxW);
  const height = clamp(Math.round(bounds.height), MIN_MODAL_HEIGHT, maxH);
  const x = clamp(Math.round(bounds.x), 0, Math.max(0, vw - width));
  const y = clamp(Math.round(bounds.y), 0, Math.max(0, vh - HEADER_HEIGHT_PX));
  return { x, y, width, height };
}

function loadPersistedBounds(
  viewportRef: React.RefObject<HTMLDivElement | null>
): LinkPreviewBounds {
  try {
    const raw = localStorage.getItem(LINK_PREVIEW_BOUNDS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LinkPreviewBounds> | null;
      if (
        parsed &&
        typeof parsed.x === 'number' &&
        Number.isFinite(parsed.x) &&
        typeof parsed.y === 'number' &&
        Number.isFinite(parsed.y) &&
        typeof parsed.width === 'number' &&
        Number.isFinite(parsed.width) &&
        typeof parsed.height === 'number' &&
        Number.isFinite(parsed.height)
      ) {
        return clampBoundsToViewport(
          {
            x: parsed.x,
            y: parsed.y,
            width: parsed.width,
            height: parsed.height,
          },
          viewportRef
        );
      }
    }
  } catch {
    // ignore corrupted or unavailable localStorage
  }
  return computeDefaultBounds(viewportRef);
}

function savePersistedBounds(bounds: LinkPreviewBounds): void {
  try {
    localStorage.setItem(
      LINK_PREVIEW_BOUNDS_STORAGE_KEY,
      JSON.stringify({
        x: Math.round(bounds.x),
        y: Math.round(bounds.y),
        width: Math.round(bounds.width),
        height: Math.round(bounds.height),
      })
    );
  } catch {
    // ignore storage quota / privacy errors
  }
}

function buildStackMetrics(
  numPages: number,
  pageDimensions: Record<number, PageDimension>,
  resolvedDims: Record<number, { width: number; height: number }>
): StackMetrics {
  const safeN = Math.max(1, numPages);
  const fallback = pageDimensions[1] ?? { width: 612, height: 792 };
  const pageWidths = new Float64Array(safeN);
  const pageHeights = new Float64Array(safeN);
  const prefixTopUnscaled = new Float64Array(safeN);

  let runningTop = 0;
  for (let i = 0; i < safeN; i++) {
    const pNum = i + 1;
    const d = resolvedDims[pNum] ?? pageDimensions[pNum] ?? fallback;
    const w = Math.max(1, Number.isFinite(d.width) && d.width > 0 ? d.width : fallback.width || 612);
    const h = Math.max(1, Number.isFinite(d.height) && d.height > 0 ? d.height : fallback.height || 792);
    pageWidths[i] = w;
    pageHeights[i] = h;
    prefixTopUnscaled[i] = runningTop;
    runningTop += h;
  }

  return {
    numPages: safeN,
    pageWidths,
    pageHeights,
    prefixTopUnscaled,
    totalUnscaledH: runningTop,
  };
}

function getPageTopCss(metrics: StackMetrics, pageNum: number, zoom: number): number {
  const idx = clamp(pageNum - 1, 0, metrics.numPages - 1);
  return STACK_PAD_TOP + metrics.prefixTopUnscaled[idx] * zoom + idx * PAGE_GAP_PX;
}

function getPageBottomCss(metrics: StackMetrics, pageNum: number, zoom: number): number {
  const idx = clamp(pageNum - 1, 0, metrics.numPages - 1);
  return getPageTopCss(metrics, pageNum, zoom) + metrics.pageHeights[idx] * zoom;
}

function getTotalStackHeightCss(metrics: StackMetrics, zoom: number): number {
  return (
    STACK_PAD_TOP +
    metrics.totalUnscaledH * zoom +
    Math.max(0, metrics.numPages - 1) * PAGE_GAP_PX +
    STACK_PAD_BOTTOM
  );
}

function findPageAtStackY(metrics: StackMetrics, stackY: number, zoom: number): number {
  const n = metrics.numPages;
  if (n <= 1) return 1;
  if (stackY <= getPageBottomCss(metrics, 1, zoom)) return 1;
  if (stackY >= getPageTopCss(metrics, n, zoom)) return n;

  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const midBottom = getPageBottomCss(metrics, mid + 1, zoom);
    if (stackY <= midBottom) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  const page = lo + 1;
  if (page > 1) {
    const topCur = getPageTopCss(metrics, page, zoom);
    if (stackY < topCur) {
      const prevBottom = getPageBottomCss(metrics, page - 1, zoom);
      return stackY - prevBottom < topCur - stackY ? page - 1 : page;
    }
  }
  return page;
}

function getVisiblePageRange(
  metrics: StackMetrics,
  scrollTop: number,
  hostH: number,
  zoom: number,
  overscanPx = 80
): { startPage: number; endPage: number } {
  const topY = scrollTop - overscanPx;
  const bottomY = scrollTop + hostH + overscanPx;
  const startPage = findPageAtStackY(metrics, topY, zoom);
  const endPage = findPageAtStackY(metrics, bottomY, zoom);
  return {
    startPage: clamp(Math.min(startPage, endPage), 1, metrics.numPages),
    endPage: clamp(Math.max(startPage, endPage), 1, metrics.numPages),
  };
}

function getMaxWidthInRange(
  metrics: StackMetrics,
  scrollTop: number,
  hostH: number,
  zoom: number
): number {
  const { startPage, endPage } = getVisiblePageRange(metrics, scrollTop, hostH, zoom, 0);
  let maxW = 1;
  for (let p = startPage; p <= endPage; p++) {
    const w = metrics.pageWidths[p - 1];
    if (w > maxW) maxW = w;
  }
  return maxW;
}

function clampStackView(
  view: PreviewViewState,
  metrics: StackMetrics,
  hostW: number,
  hostH: number
): PreviewViewState {
  const zoom = clamp(Number.isFinite(view.zoom) ? view.zoom : 1, MIN_ZOOM, MAX_ZOOM);
  const totalH = getTotalStackHeightCss(metrics, zoom);

  const scrollTop =
    totalH <= hostH
      ? (totalH - hostH) * 0.5
      : clamp(Number.isFinite(view.scrollTop) ? view.scrollTop : 0, 0, totalH - hostH);

  const maxVisW = getMaxWidthInRange(metrics, scrollTop, hostH, zoom);
  const renderedMaxW = maxVisW * zoom;
  let centerPtX = 0;
  if (renderedMaxW > hostW - 24) {
    const maxOffsetPx = Math.max(0, (renderedMaxW - (hostW - 24)) * 0.5);
    const maxCenterPtX = maxOffsetPx / zoom;
    centerPtX = clamp(Number.isFinite(view.centerPtX) ? view.centerPtX : 0, -maxCenterPtX, maxCenterPtX);
  }

  return { zoom, centerPtX, scrollTop };
}

function computeFramedStackView(params: {
  metrics: StackMetrics;
  pageNum: number;
  hostW: number;
  hostH: number;
  mode: 'fit-width' | 'fit-page';
  targetYNorm?: number;
  overrideZoom?: number;
  overrideCenterPtX?: number;
}): PreviewViewState {
  const { metrics, pageNum, hostW, hostH, mode, targetYNorm, overrideZoom, overrideCenterPtX } =
    params;
  const safeP = clamp(Math.round(pageNum || 1), 1, metrics.numPages);
  const pageW = metrics.pageWidths[safeP - 1];
  const pageH = metrics.pageHeights[safeP - 1];
  const padX = 24;
  const padY = 24;

  const fitWidthZoom = clamp(Math.max(80, hostW - padX) / pageW, MIN_ZOOM, MAX_ZOOM);
  const fitPageZoom = clamp(
    Math.min(Math.max(80, hostW - padX) / pageW, Math.max(80, hostH - padY) / pageH),
    MIN_ZOOM,
    MAX_ZOOM
  );
  const zoom =
    typeof overrideZoom === 'number' && Number.isFinite(overrideZoom)
      ? clamp(overrideZoom, MIN_ZOOM, MAX_ZOOM)
      : mode === 'fit-page'
        ? fitPageZoom
        : fitWidthZoom;

  const pageTop = getPageTopCss(metrics, safeP, zoom);
  const renderedH = pageH * zoom;
  const hasTargetY =
    typeof targetYNorm === 'number' &&
    Number.isFinite(targetYNorm) &&
    targetYNorm >= 0 &&
    targetYNorm <= 1;

  let rawScrollTop: number;
  if (hasTargetY) {
    // Place targetYNorm ~20px below the top of the preview viewport
    rawScrollTop = pageTop + targetYNorm! * renderedH - 20;
  } else if (mode === 'fit-page') {
    rawScrollTop = pageTop + (renderedH - hostH) * 0.5;
  } else {
    rawScrollTop = pageTop - STACK_PAD_TOP;
  }

  return clampStackView(
    {
      zoom,
      centerPtX: overrideCenterPtX ?? 0,
      scrollTop: rawScrollTop,
    },
    metrics,
    hostW,
    hostH
  );
}

interface LinkPreviewPageItemProps {
  open: boolean;
  isMinimized: boolean;
  docKey: string;
  tabId: string;
  docRevision: number;
  pageNum: number;
  pageW: number;
  pageH: number;
  pageLeftPx: number;
  pageTopPx: number;
  renderedW: number;
  renderedH: number;
  zoom: number;
  hostW: number;
  hostH: number;
  isPanning: boolean;
  isResizing: boolean;
  activeInspectCssScale: number;
  isBlueprintMode: boolean;
  sheetMetaMap: Map<number, BlueprintSheetMeta> | null;
  storedCacheKeysRef: React.MutableRefObject<Set<string>>;
  onLoadingChange: (pageNum: number, loading: boolean) => void;
  onResolvedDim: (pageNum: number, width: number, height: number) => void;
  onNavigateNestedLink: (link: DesktopPageLink) => void;
  onClearHoverTrigger: number;
}

const LinkPreviewPageItem: React.FC<LinkPreviewPageItemProps> = React.memo(
  ({
    open,
    isMinimized,
    docKey,
    tabId,
    docRevision,
    pageNum,
    pageW,
    pageH,
    pageLeftPx,
    pageTopPx,
    renderedW,
    renderedH,
    zoom,
    hostW,
    hostH,
    isPanning,
    isResizing,
    activeInspectCssScale,
    isBlueprintMode,
    sheetMetaMap,
    storedCacheKeysRef,
    onLoadingChange,
    onResolvedDim,
    onNavigateNestedLink,
    onClearHoverTrigger,
  }) => {
    const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const hiResCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const backingCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const hiResBackingCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const renderedBackingScaleRef = useRef<number>(0);
    const renderedPageKeyRef = useRef<string>('');
    const requestIdRef = useRef<number>(0);
    const hiResReqIdRef = useRef<number>(0);
    const hiResAbortRef = useRef<AbortController | null>(null);
    const activePdfRenderTaskRef = useRef<RenderTask | null>(null);
    const activeHiResPdfTaskRef = useRef<RenderTask | null>(null);
    const [hiResRegion, setHiResRegion] = useState<HiResRegionMeta | null>(null);
    const hiResRegionRef = useRef<HiResRegionMeta | null>(null);

    const [pageLinks, setPageLinks] = useState<DesktopPageLink[]>([]);
    const [hoveredPdfLinkPill, setHoveredPdfLinkPill] = useState<{
      idx: number;
      targetPage?: number;
      label: string;
      anchorX: number;
      anchorTop: number;
      anchorBottom: number;
    } | null>(null);

    const pendingLinkGestureRef = useRef<{
      pointerId: number;
      startX: number;
      startY: number;
      exceededDragThreshold: boolean;
      link: DesktopPageLink;
      cleanup: () => void;
    } | null>(null);

    const onNavigateNestedLinkRef = useRef(onNavigateNestedLink);
    onNavigateNestedLinkRef.current = onNavigateNestedLink;
    const onLoadingChangeRef = useRef(onLoadingChange);
    onLoadingChangeRef.current = onLoadingChange;
    const onResolvedDimRef = useRef(onResolvedDim);
    onResolvedDimRef.current = onResolvedDim;

    const paintDisplayCanvasFromBacking = useCallback(() => {
      const display = displayCanvasRef.current;
      const backing = backingCanvasRef.current;
      if (!display || !backing || backing.width <= 0 || backing.height <= 0) return;
      if (display.width !== backing.width || display.height !== backing.height) {
        display.width = backing.width;
        display.height = backing.height;
      }
      const ctx = display.getContext('2d', { alpha: false });
      if (!ctx) return;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, display.width, display.height);
      ctx.drawImage(backing, 0, 0);
    }, []);

    const paintHiResCanvasFromBacking = useCallback(() => {
      const display = hiResCanvasRef.current;
      const backing = hiResBackingCanvasRef.current;
      if (!display || !backing || backing.width <= 0 || backing.height <= 0) return;
      if (display.width !== backing.width || display.height !== backing.height) {
        display.width = backing.width;
        display.height = backing.height;
      }
      const ctx = display.getContext('2d', { alpha: false });
      if (!ctx) return;
      ctx.drawImage(backing, 0, 0);
    }, []);

    useLayoutEffect(() => {
      if (open && !isMinimized && hiResRegion) {
        paintHiResCanvasFromBacking();
      }
    }, [open, isMinimized, hiResRegion, paintHiResCanvasFromBacking]);

    useEffect(() => {
      if (open && !isMinimized) {
        paintDisplayCanvasFromBacking();
      }
    }, [open, isMinimized, paintDisplayCanvasFromBacking]);

    const computeBackingTargets = useCallback(
      (w: number, h: number, desiredZoom: number) => {
        const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
        const minBaseCss = clamp(Math.max(160, hostW - 24) / Math.max(1, w), 0.5, 4.0);
        const effectiveCssScale = Math.max(desiredZoom, minBaseCss, 1.0);
        const rawBackingScale = effectiveCssScale * dpr;
        const maxDim = Math.max(1, w, h);
        const resolvedMaxDimPx = pageRenderCache.resolveSinglePassMaxDimPx(
          w,
          h,
          rawBackingScale,
          4096
        );
        let cappedAtMaxDim = maxDim * rawBackingScale > resolvedMaxDimPx;
        let targetBackingScale = cappedAtMaxDim ? resolvedMaxDimPx / maxDim : rawBackingScale;
        if (Math.round(w * targetBackingScale) * Math.round(h * targetBackingScale) > 16_777_216) {
          cappedAtMaxDim = maxDim * rawBackingScale > 4096;
          targetBackingScale = cappedAtMaxDim ? 4096 / maxDim : rawBackingScale;
        }
        const inspectBackingScale =
          resolveInspectBackingScale(activeInspectCssScale, w, h, dpr) * dpr;
        const singlePassCapPx = pageRenderCache.resolveSinglePassMaxDimPx(
          w,
          h,
          desiredZoom * dpr,
          4096
        );
        const areaCapScale = Math.sqrt(16_777_216 / Math.max(1, w * h));
        const singlePassMaxScale = Math.min(singlePassCapPx / maxDim, areaCapScale);

        return {
          effectiveCssScale,
          targetBackingScale,
          inspectBackingScale,
          singlePassMaxScale,
          cappedAtMaxDim,
          neededBacking: desiredZoom * dpr,
        };
      },
      [hostW, activeInspectCssScale]
    );

    // Base page render: L1 read-first, PDFium 'fg' with L1 write-back at/above inspect scale, PDF.js fallback only if PDFium unavailable
    useEffect(() => {
      if (!open || isMinimized) return;

      const pageKey = `${docKey}:${docRevision}:${pageNum}`;
      const {
        effectiveCssScale,
        targetBackingScale,
        inspectBackingScale,
        singlePassMaxScale,
        cappedAtMaxDim,
        neededBacking,
      } = computeBackingTargets(pageW, pageH, zoom);

      const alreadySharpEnough =
        renderedPageKeyRef.current === pageKey &&
        renderedBackingScaleRef.current >= Math.min(neededBacking, singlePassMaxScale) * 0.88 &&
        (renderedBackingScaleRef.current >= targetBackingScale * 0.88 ||
          neededBacking > singlePassMaxScale * 1.04);
      if (alreadySharpEnough) {
        return;
      }

      const reqId = ++requestIdRef.current;
      const isCancelled = () => requestIdRef.current !== reqId;

      if (activePdfRenderTaskRef.current) {
        try {
          activePdfRenderTaskRef.current.cancel();
        } catch {
          // ignore
        }
        activePdfRenderTaskRef.current = null;
      }

      // 1. Check shared L1 cache synchronously first (never write back when retrieved from cache)
      const minAcceptableScale = Math.min(targetBackingScale * 0.85, inspectBackingScale);
      const cachedEntry = pageRenderCache.getL1EntryAtLeastScale(
        docKey,
        docRevision,
        pageNum,
        minAcceptableScale,
        0.05
      );
      if (cachedEntry?.bitmap) {
        const bmp = cachedEntry.bitmap;
        const backing = backingCanvasRef.current ?? document.createElement('canvas');
        backing.width = bmp.width;
        backing.height = bmp.height;
        const bCtx = backing.getContext('2d', { alpha: false });
        if (bCtx) {
          bCtx.fillStyle = '#FFFFFF';
          bCtx.fillRect(0, 0, backing.width, backing.height);
          bCtx.drawImage(bmp, 0, 0);
          backingCanvasRef.current = backing;
          renderedBackingScaleRef.current = cachedEntry.scale;
          renderedPageKeyRef.current = pageKey;
          paintDisplayCanvasFromBacking();
          onLoadingChangeRef.current(pageNum, false);
          if (neededBacking <= cachedEntry.scale * 1.18) {
            return;
          }
        }
      }

      const run = async () => {
        onLoadingChangeRef.current(pageNum, true);
        const widthPx = Math.max(1, Math.round(pageW * targetBackingScale));
        const heightPx = Math.max(1, Math.round(pageH * targetBackingScale));
        const storeDedupeKey = `${docKey}:${docRevision}:${pageNum}:${Math.round(targetBackingScale * 1000)}`;

        const canStoreNewlyRendered = (): boolean => {
          if (isCancelled()) return false;
          if (targetBackingScale < inspectBackingScale * 0.94) return false;
          if (storedCacheKeysRef.current.has(storeDedupeKey)) return false;
          const existingAtOrAbove = pageRenderCache.getL1EntryAtLeastScale(
            docKey,
            docRevision,
            pageNum,
            targetBackingScale,
            0.02
          );
          return !existingAtOrAbove;
        };

        // 2. Desktop PDFium fast path (never wakes PDF.js or hydrates pdfBytes)
        if (
          (isDesktopPdfiumActiveForDoc(docKey) ||
            pageRenderCache.isPdfiumDocRegistered(docKey, docRevision)) &&
          pageRenderCache.isPdfiumAvailable() &&
          Boolean(getDesktopBridge()?.renderPageRgba)
        ) {
          try {
            let activeRev = pageRenderCache.getPdfiumDocRevision(docKey, docRevision);
            const registered =
              pageRenderCache.isPdfiumDocRegistered(docKey, activeRev) ||
              (await pageRenderCache.waitForPdfiumDocRegistered(docKey, activeRev));
            if (registered && !isCancelled()) {
              activeRev = pageRenderCache.getPdfiumDocRevision(docKey, docRevision);
              const bmp = await pageRenderCache.renderPageToImageBitmapViaPdfium({
                docKey,
                revision: activeRev,
                pageIndex: pageNum - 1,
                widthPx,
                heightPx,
                tier: 'fg',
              });
              pageRenderCache.recordPdfiumRender();
              if (isCancelled()) {
                try {
                  bmp.close();
                } catch {
                  // ignore
                }
                return;
              }
              const backing = backingCanvasRef.current ?? document.createElement('canvas');
              const isWhiteSentinel =
                bmp.width <= 1 && bmp.height <= 1 && (widthPx > 2 || heightPx > 2);
              backing.width = isWhiteSentinel ? widthPx : bmp.width;
              backing.height = isWhiteSentinel ? heightPx : bmp.height;
              const bCtx = backing.getContext('2d', { alpha: false });
              if (bCtx) {
                bCtx.fillStyle = '#FFFFFF';
                bCtx.fillRect(0, 0, backing.width, backing.height);
                if (!isWhiteSentinel) {
                  bCtx.drawImage(bmp, 0, 0);
                }
                backingCanvasRef.current = backing;
                renderedBackingScaleRef.current = targetBackingScale;
                renderedPageKeyRef.current = pageKey;
                paintDisplayCanvasFromBacking();
              }

              if (!isWhiteSentinel && canStoreNewlyRendered()) {
                storedCacheKeysRef.current.add(storeDedupeKey);
                pageRenderCache.putL1Bitmap(
                  docKey,
                  docRevision,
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
              if (!isCancelled()) onLoadingChangeRef.current(pageNum, false);
              return;
            }
          } catch {
            if (isCancelled()) return;
            // Fall through to PDF.js fallback only if PDFium fails/unavailable
          }
        }

        // 3. PDF.js fallback (browser mode or PDFium unavailable)
        try {
          const doc = await ensurePdfJsDoc(tabId, 'link-preview-modal-render');
          if (!doc || isCancelled() || pageNum < 1 || pageNum > doc.numPages) {
            if (!isCancelled()) onLoadingChangeRef.current(pageNum, false);
            return;
          }
          const page = await doc.getPage(pageNum);
          if (isCancelled()) return;

          const baseVp = page.getViewport({ scale: 1 });
          const actualW = Math.max(1, baseVp.width);
          const actualH = Math.max(1, baseVp.height);
          const vp = page.getViewport({ scale: targetBackingScale });
          const offscreen = document.createElement('canvas');
          offscreen.width = Math.max(1, Math.round(vp.width));
          offscreen.height = Math.max(1, Math.round(vp.height));
          const ctx = offscreen.getContext('2d', { alpha: false });
          if (!ctx) return;
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, offscreen.width, offscreen.height);

          const renderTask = page.render({ canvasContext: ctx, canvas: offscreen, viewport: vp });
          activePdfRenderTaskRef.current = renderTask;
          try {
            await renderTask.promise;
          } catch {
            if (isCancelled()) return;
          } finally {
            if (activePdfRenderTaskRef.current === renderTask) {
              activePdfRenderTaskRef.current = null;
            }
          }
          if (isCancelled()) return;

          if (Math.abs(actualW - pageW) > 1.5 || Math.abs(actualH - pageH) > 1.5) {
            onResolvedDimRef.current(pageNum, actualW, actualH);
          }

          backingCanvasRef.current = offscreen;
          renderedBackingScaleRef.current = targetBackingScale;
          renderedPageKeyRef.current = pageKey;
          paintDisplayCanvasFromBacking();

          if (canStoreNewlyRendered()) {
            storedCacheKeysRef.current.add(storeDedupeKey);
            void pageRenderCache.putL1FromCanvas(
              docKey,
              docRevision,
              pageNum,
              offscreen,
              targetBackingScale,
              undefined,
              { cappedAtMaxDim, targetActiveScale: effectiveCssScale }
            );
          }
        } finally {
          if (!isCancelled()) onLoadingChangeRef.current(pageNum, false);
        }
      };

      void run();

      return () => {
        if (activePdfRenderTaskRef.current) {
          try {
            activePdfRenderTaskRef.current.cancel();
          } catch {
            // ignore
          }
          activePdfRenderTaskRef.current = null;
        }
      };
    }, [
      open,
      isMinimized,
      docKey,
      tabId,
      docRevision,
      pageNum,
      pageW,
      pageH,
      zoom,
      computeBackingTargets,
      paintDisplayCanvasFromBacking,
      storedCacheKeysRef,
    ]);

    // Clipped hi-res region tile when zoomed in past the base bitmap (with hiResCoversVisible skip check)
    useEffect(() => {
      if (!open || isMinimized || isResizing || isPanning) return;
      const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
      const neededScale = zoom * dpr;
      const pageKey = `${docKey}:${docRevision}:${pageNum}`;

      if (
        renderedPageKeyRef.current !== pageKey ||
        neededScale <= renderedBackingScaleRef.current * 1.18
      ) {
        if (hiResRegionRef.current) {
          hiResReqIdRef.current += 1;
          hiResRegionRef.current = null;
          setHiResRegion(null);
          hiResBackingCanvasRef.current = null;
        }
        return;
      }

      const curRenderedW = Math.max(1, renderedW);
      const curRenderedH = Math.max(1, renderedH);
      const visNX0 = clamp(-pageLeftPx / curRenderedW, 0, 1);
      const visNY0 = clamp(-pageTopPx / curRenderedH, 0, 1);
      const visNX1 = clamp((hostW - pageLeftPx) / curRenderedW, 0, 1);
      const visNY1 = clamp((hostH - pageTopPx) / curRenderedH, 0, 1);
      if (visNX1 - visNX0 < 0.0005 || visNY1 - visNY0 < 0.0005) {
        return;
      }

      const curHiRes = hiResRegionRef.current;
      const eps = 0.001;
      const hiResCoversVisible =
        curHiRes !== null &&
        curHiRes.pageKey === pageKey &&
        curHiRes.scale >= neededScale * 0.88 &&
        curHiRes.scale <= neededScale * 1.65 &&
        curHiRes.normX <= visNX0 + eps &&
        curHiRes.normY <= visNY0 + eps &&
        curHiRes.normX + curHiRes.normW >= visNX1 - eps &&
        curHiRes.normY + curHiRes.normH >= visNY1 - eps;

      if (hiResCoversVisible) {
        return;
      }

      const liveParams = {
        pageLeftPx,
        pageTopPx,
        renderedW: curRenderedW,
        renderedH: curRenderedH,
        hostW,
        hostH,
        zoom,
      };

      const timer = window.setTimeout(() => {
        if (hiResAbortRef.current) {
          hiResAbortRef.current.abort();
        }
        const ac = new AbortController();
        hiResAbortRef.current = ac;
        const reqId = requestIdRef.current;
        const hiResId = ++hiResReqIdRef.current;

        const isCancelled = () =>
          requestIdRef.current !== reqId || hiResReqIdRef.current !== hiResId || ac.signal.aborted;

        const overscanCss = Math.min(
          120,
          Math.max(48, Math.round(Math.max(liveParams.hostW, liveParams.hostH) * 0.14))
        );
        const nX0 = clamp((-liveParams.pageLeftPx - overscanCss) / liveParams.renderedW, 0, 1);
        const nY0 = clamp((-liveParams.pageTopPx - overscanCss) / liveParams.renderedH, 0, 1);
        const nX1 = clamp(
          (liveParams.hostW - liveParams.pageLeftPx + overscanCss) / liveParams.renderedW,
          0,
          1
        );
        const nY1 = clamp(
          (liveParams.hostH - liveParams.pageTopPx + overscanCss) / liveParams.renderedH,
          0,
          1
        );
        if (nX1 - nX0 < 0.0005 || nY1 - nY0 < 0.0005) return;

        let targetScale = liveParams.zoom * dpr;
        const estClipW = (nX1 - nX0) * pageW * targetScale;
        const estClipH = (nY1 - nY0) * pageH * targetScale;
        const maxEdge = Math.max(1, estClipW, estClipH);
        if (maxEdge > 4096) {
          targetScale *= 4096 / maxEdge;
        }
        const estArea =
          (nX1 - nX0) * pageW * targetScale * ((nY1 - nY0) * pageH * targetScale);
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

        const runHiRes = async () => {
          if (
            (isDesktopPdfiumActiveForDoc(docKey) ||
              pageRenderCache.isPdfiumDocRegistered(docKey, docRevision)) &&
            pageRenderCache.isPdfiumAvailable() &&
            Boolean(getDesktopBridge()?.renderPageRgba)
          ) {
            try {
              let activeRev = pageRenderCache.getPdfiumDocRevision(docKey, docRevision);
              const registered =
                pageRenderCache.isPdfiumDocRegistered(docKey, activeRev) ||
                (await pageRenderCache.waitForPdfiumDocRegistered(docKey, activeRev));
              if (registered && !isCancelled()) {
                activeRev = pageRenderCache.getPdfiumDocRevision(docKey, docRevision);
                const bmp = await pageRenderCache.renderPageToImageBitmapViaPdfium({
                  docKey,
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
                pageRenderCache.recordPdfiumRender();
                try {
                  if (isCancelled()) return;
                  const offscreen = document.createElement('canvas');
                  offscreen.width = clipW;
                  offscreen.height = clipH;
                  const ctx = offscreen.getContext('2d', { alpha: false });
                  if (ctx) {
                    ctx.fillStyle = '#FFFFFF';
                    ctx.fillRect(0, 0, offscreen.width, offscreen.height);
                    const isWhiteSentinel =
                      bmp.width <= 1 && bmp.height <= 1 && (clipW > 2 || clipH > 2);
                    if (!isWhiteSentinel) {
                      const isFullPageBitmap =
                        bmp.width >= fullW - 2 &&
                        bmp.height >= fullH - 2 &&
                        (clipW < fullW - 2 || clipH < fullH - 2);
                      if (isFullPageBitmap) {
                        const sx = Math.max(0, Math.min(bmp.width - 1, clipX));
                        const sy = Math.max(0, Math.min(bmp.height - 1, clipY));
                        const sw = Math.max(1, Math.min(bmp.width - sx, clipW));
                        const sh = Math.max(1, Math.min(bmp.height - sy, clipH));
                        ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, sw, sh);
                      } else {
                        ctx.drawImage(bmp, 0, 0, bmp.width, bmp.height, 0, 0, clipW, clipH);
                      }
                    }
                    commitHiResCanvas(offscreen);
                  }
                } finally {
                  try {
                    bmp.close();
                  } catch {
                    // ignore
                  }
                }
                return;
              }
            } catch {
              if (isCancelled()) return;
            }
          }

          // PDF.js clipped fallback when PDFium is unavailable
          try {
            const doc = await ensurePdfJsDoc(tabId, 'link-preview-modal-hires');
            if (!doc || isCancelled() || pageNum < 1 || pageNum > doc.numPages) return;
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
            ctx.fillRect(0, 0, clipW, clipH);
            const task = page.render({
              canvasContext: ctx,
              canvas: offscreen,
              viewport: vp,
              transform: [1, 0, 0, 1, -clipX, -clipY],
            });
            activeHiResPdfTaskRef.current = task;
            try {
              await task.promise;
            } finally {
              if (activeHiResPdfTaskRef.current === task) {
                activeHiResPdfTaskRef.current = null;
              }
            }
            commitHiResCanvas(offscreen);
          } catch {
            // ignore cancelled/failed hi-res tile
          }
        };

        void runHiRes();
      }, 140);

      return () => {
        window.clearTimeout(timer);
        if (hiResAbortRef.current) {
          hiResAbortRef.current.abort();
          hiResAbortRef.current = null;
        }
      };
    }, [
      open,
      isMinimized,
      isResizing,
      isPanning,
      zoom,
      pageLeftPx,
      pageTopPx,
      renderedW,
      renderedH,
      hostW,
      hostH,
      docKey,
      tabId,
      docRevision,
      pageNum,
      pageW,
      pageH,
      paintHiResCanvasFromBacking,
    ]);

    // Lazily fetch internal PDF /Link annotations via pageDataHub (never wakes PDF.js)
    useEffect(() => {
      if (!open || isMinimized) return;
      setPageLinks([]);
      const desktop = getDesktopBridge();
      if (
        !desktop ||
        typeof desktop.extractPageLinks !== 'function' ||
        !pageRenderCache.isPdfiumAvailable()
      ) {
        return;
      }
      let cancelled = false;
      void (async () => {
        const registered = await pageRenderCache.waitForPdfiumDocRegistered(docKey, docRevision);
        if (cancelled || !registered) return;
        const links = await fetchPageLinksViaDesktop(docKey, docRevision, pageNum);
        if (cancelled) return;
        setPageLinks(links ?? []);
      })();
      return () => {
        cancelled = true;
      };
    }, [open, isMinimized, docKey, docRevision, pageNum]);

    useEffect(() => {
      setHoveredPdfLinkPill(null);
    }, [pageLinks, docKey, docRevision, pageNum, onClearHoverTrigger, isMinimized]);

    useEffect(() => {
      if (!hoveredPdfLinkPill) return;
      const clearPill = () => setHoveredPdfLinkPill(null);
      window.addEventListener('resize', clearPill);
      return () => window.removeEventListener('resize', clearPill);
    }, [hoveredPdfLinkPill]);

    useEffect(() => {
      return () => {
        requestIdRef.current += 1;
        hiResReqIdRef.current += 1;
        hiResAbortRef.current?.abort();
        hiResAbortRef.current = null;
        if (pendingLinkGestureRef.current) {
          pendingLinkGestureRef.current.cleanup();
          pendingLinkGestureRef.current = null;
        }
        try {
          activePdfRenderTaskRef.current?.cancel();
        } catch {
          // ignore
        }
        try {
          activeHiResPdfTaskRef.current?.cancel();
        } catch {
          // ignore
        }
        onLoadingChangeRef.current(pageNum, false);
      };
    }, [pageNum]);

    const handlePdfLinkPointerDown = useCallback(
      (e: React.PointerEvent<HTMLDivElement>, link: DesktopPageLink) => {
        setHoveredPdfLinkPill(null);
        if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) {
          return;
        }
        // Allow pointerDown to bubble up to hostRef so dragging across a link pans smoothly.
        if (pendingLinkGestureRef.current) {
          pendingLinkGestureRef.current.cleanup();
          pendingLinkGestureRef.current = null;
        }

        const pointerId = e.pointerId;
        const startX = e.clientX;
        const startY = e.clientY;

        const onWindowPointerMove = (moveEv: PointerEvent) => {
          const pending = pendingLinkGestureRef.current;
          if (!pending || moveEv.pointerId !== pending.pointerId) return;
          if (Math.hypot(moveEv.clientX - pending.startX, moveEv.clientY - pending.startY) >= 5) {
            pending.exceededDragThreshold = true;
          }
        };

        const finish = () => {
          window.removeEventListener('pointermove', onWindowPointerMove, true);
          window.removeEventListener('pointerup', onWindowPointerUp, true);
          window.removeEventListener('pointercancel', onWindowPointerCancel, true);
        };

        const onWindowPointerUp = (upEv: PointerEvent) => {
          const pending = pendingLinkGestureRef.current;
          if (!pending || upEv.pointerId !== pending.pointerId) return;
          finish();
          pendingLinkGestureRef.current = null;
          if (upEv.button !== 0 || upEv.ctrlKey || upEv.metaKey || upEv.shiftKey || upEv.altKey) {
            return;
          }
          const dist = Math.hypot(upEv.clientX - pending.startX, upEv.clientY - pending.startY);
          if (!pending.exceededDragThreshold && dist < 5) {
            onNavigateNestedLinkRef.current(pending.link);
          }
        };

        const onWindowPointerCancel = (cancelEv: PointerEvent) => {
          const pending = pendingLinkGestureRef.current;
          if (!pending || cancelEv.pointerId !== pending.pointerId) return;
          finish();
          pendingLinkGestureRef.current = null;
        };

        pendingLinkGestureRef.current = {
          pointerId,
          startX,
          startY,
          exceededDragThreshold: false,
          link,
          cleanup: finish,
        };

        window.addEventListener('pointermove', onWindowPointerMove, true);
        window.addEventListener('pointerup', onWindowPointerUp, true);
        window.addEventListener('pointercancel', onWindowPointerCancel, true);
      },
      []
    );

    const currentPageKey = `${docKey}:${docRevision}:${pageNum}`;
    const showHiResOverlay = Boolean(hiResRegion && hiResRegion.pageKey === currentPageKey);

    return (
      <div
        data-pdf-paper="true"
        style={{
          left: pageLeftPx,
          top: pageTopPx,
          width: renderedW,
          height: renderedH,
        }}
        className="absolute bg-white shadow-md"
      >
        <canvas
          ref={displayCanvasRef}
          className="block w-full h-full pointer-events-none"
        />
        {showHiResOverlay && hiResRegion && (
          <canvas
            ref={hiResCanvasRef}
            style={{
              left: `${hiResRegion.normX * 100}%`,
              top: `${hiResRegion.normY * 100}%`,
              width: `${hiResRegion.normW * 100}%`,
              height: `${hiResRegion.normH * 100}%`,
            }}
            className="absolute pointer-events-none"
          />
        )}

        {pageLinks.length > 0 && (
          <div className="absolute inset-0 pointer-events-none" style={{ zIndex: 12 }}>
            {pageLinks.map((link, idx) => {
              const pxW = link.width * renderedW;
              const pxH = link.height * renderedH;
              const isWideOrTextLink = pxW / Math.max(1, pxH) >= 1.8 || pxH <= 32;
              const baselineOffsetPx = Math.min(5, Math.max(1, Math.round(pxH * 0.16)));
              const isHovered = hoveredPdfLinkPill?.idx === idx;
              const showRestCue = !isBlueprintMode;

              const cueStyle: React.CSSProperties = isWideOrTextLink
                ? isHovered
                  ? {
                      backgroundColor: 'rgba(37, 99, 235, 0.12)',
                      borderRadius: '2px',
                    }
                  : {}
                : isHovered
                  ? {
                      border: '2.5px solid rgba(37, 99, 235, 0.90)',
                      backgroundColor: 'rgba(37, 99, 235, 0.10)',
                      borderRadius: '3px',
                    }
                  : showRestCue
                    ? {
                        border: '1.5px solid rgba(37, 99, 235, 0.60)',
                        borderRadius: '3px',
                      }
                    : {
                        borderRadius: '3px',
                      };

              const isExternalUri = isUriPageLink(link);
              const gotoTargetPage = isGotoPageLink(link) ? link.targetPage : undefined;
              const linkKey = isExternalUri
                ? `${pageNum}-preview-uri-${idx}`
                : `${pageNum}-preview-link-${idx}-${gotoTargetPage ?? 0}`;
              const linkAriaLabel = isExternalUri
                ? formatUriHoverLabel(link.uri)
                : `Preview Page ${gotoTargetPage ?? 1}`;

              return (
                <div
                  key={linkKey}
                  role="link"
                  aria-label={linkAriaLabel}
                  data-preview-link-target-page={gotoTargetPage}
                  onPointerEnter={(e) => {
                    if (isPanning) return;
                    const rect = e.currentTarget.getBoundingClientRect();
                    let label: string;
                    if (isExternalUri) {
                      label = formatUriHoverLabel(link.uri);
                    } else if (gotoTargetPage !== undefined) {
                      const destSheet =
                        (sheetMetaMap ?? getCachedBlueprintSheetMeta(docKey, docRevision))?.get(
                          gotoTargetPage
                        )?.sheetNumber ?? null;
                      label = destSheet
                        ? `${destSheet} (Page ${gotoTargetPage})`
                        : `Page ${gotoTargetPage}`;
                    } else {
                      return;
                    }
                    setHoveredPdfLinkPill({
                      idx,
                      targetPage: gotoTargetPage,
                      label,
                      anchorX: rect.left + rect.width / 2,
                      anchorTop: rect.top,
                      anchorBottom: rect.bottom,
                    });
                  }}
                  onPointerLeave={() => {
                    setHoveredPdfLinkPill((prev) => (prev?.idx === idx ? null : prev));
                  }}
                  onPointerDown={(e) => handlePdfLinkPointerDown(e, link)}
                  className="absolute box-border transition-colors duration-100 pointer-events-auto cursor-pointer"
                  style={{
                    left: `${link.x * 100}%`,
                    top: `${link.y * 100}%`,
                    width: `${link.width * 100}%`,
                    height: `${link.height * 100}%`,
                    ...cueStyle,
                  }}
                >
                  {isWideOrTextLink && (isHovered || showRestCue) && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute left-0 right-0"
                      style={{
                        bottom: `${baselineOffsetPx}px`,
                        borderBottom: isHovered
                          ? '2.5px solid rgba(37, 99, 235, 0.95)'
                          : '1.5px solid rgba(37, 99, 235, 0.88)',
                      }}
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}

        {hoveredPdfLinkPill &&
          !isPanning &&
          !isMinimized &&
          typeof document !== 'undefined' &&
          createPortal(
            (() => {
              const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
              const estHalfW = Math.min(
                140,
                Math.max(36, hoveredPdfLinkPill.label.length * 3.8 + 12)
              );
              const clampedCenterX = Math.max(
                estHalfW + 8,
                Math.min(vw - estHalfW - 8, Math.round(hoveredPdfLinkPill.anchorX))
              );
              const placeBelow = hoveredPdfLinkPill.anchorTop < 38;
              const topPx = placeBelow
                ? Math.round(hoveredPdfLinkPill.anchorBottom + 6)
                : Math.round(hoveredPdfLinkPill.anchorTop - 26);

              return (
                <div
                  style={{
                    left: clampedCenterX,
                    top: topPx,
                    transform: 'translateX(-50%)',
                    zIndex: OVERLAY_TIER_Z.TOAST,
                  }}
                  className="fixed pointer-events-none select-none px-2 py-0.5 rounded bg-slate-900/95 text-white text-[11px] font-medium shadow-md border border-slate-700/80 whitespace-nowrap leading-tight"
                >
                  {hoveredPdfLinkPill.label}
                </div>
              );
            })(),
            document.body
          )}
      </div>
    );
  }
);
LinkPreviewPageItem.displayName = 'LinkPreviewPageItem';

export const LinkPreviewModal: React.FC<LinkPreviewModalProps> = React.memo(
  ({
    open,
    tabId,
    docKey,
    docRevision,
    numPages,
    pageDimensions,
    targetPage,
    targetYNorm,
    sheetLabel,
    launchNonce,
    viewMode,
    inspectZoomSettings,
    viewportRef,
    tabStripContainerRef,
    onChangePage,
    onJumpToPage,
    onOpenExternalUri,
    onClose,
  }) => {
    const effectiveDocKey = docKey || tabId || 'default';
    const safeNumPages = Math.max(1, numPages || 1);
    const safeTargetPage = clamp(Math.round(targetPage || 1), 1, safeNumPages);
    const isBlueprintMode = viewMode === 'blueprint';
    const activeInspect12ptPx = isBlueprintMode
      ? inspectZoomSettings.blueprint12ptPx
      : inspectZoomSettings.default12ptPx;
    const activeInspectCssScale = useMemo(
      () => computeInspectZoomScale(activeInspect12ptPx),
      [activeInspect12ptPx]
    );

    const panelRef = useRef<HTMLDivElement | null>(null);
    const hostRef = useRef<HTMLDivElement | null>(null);
    const zoomWrapRef = useRef<HTMLDivElement | null>(null);
    const zoomMenuRef = useRef<HTMLDivElement | null>(null);
    const isTopmostRef = useRef<boolean>(true);
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;
    const onChangePageRef = useRef(onChangePage);
    onChangePageRef.current = onChangePage;

    const canvasCursorRef = useRef<{ clientX: number; clientY: number; inside: boolean }>({
      clientX: 0,
      clientY: 0,
      inside: false,
    });
    const activeZInspectRef = useRef<{
      prevView: PreviewViewState;
      downEventTimeStamp: number;
      startedAt: number;
    } | null>(null);
    const lockedZInspectReturnRef = useRef<PreviewViewState | null>(null);
    const storedCacheKeysRef = useRef<Set<string>>(new Set());

    // Independent window chrome state (never shared with RevisionDateModal)
    const [isPinned, setIsPinned] = useState<boolean>(false);
    const [isMinimized, setIsMinimized] = useState<boolean>(false);
    const [isMaximized, setIsMaximized] = useState<boolean>(false);
    const [zoomMenuOpen, setZoomMenuOpen] = useState<boolean>(false);
    const zoomMenuOpenRef = useRef<boolean>(false);
    zoomMenuOpenRef.current = zoomMenuOpen;
    const [zoomMenuPos, setZoomMenuPos] = useState<{ top: number; left: number }>({
      top: 44,
      left: 200,
    });
    const [customZoomDraft, setCustomZoomDraft] = useState<string>('100');
    const [previewZoomMode, setPreviewZoomMode] = useState<PreviewZoomMode>('fit-width');

    const [bounds, setBounds] = useState<LinkPreviewBounds>(() =>
      loadPersistedBounds(viewportRef)
    );
    const boundsRef = useRef<LinkPreviewBounds>(bounds);
    boundsRef.current = bounds;

    const [winSize, setWinSize] = useState(() => ({
      w: typeof window !== 'undefined' ? window.innerWidth : 1280,
      h: typeof window !== 'undefined' ? window.innerHeight : 800,
      tabStripBottom: 32,
    }));

    useEffect(() => {
      if (!open) return;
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
    }, [open, tabStripContainerRef]);

    // Reset transient UI state on close or document switch
    const prevOpenRef = useRef<boolean>(false);
    useLayoutEffect(() => {
      if (open && !prevOpenRef.current) {
        const next = loadPersistedBounds(viewportRef);
        boundsRef.current = next;
        setBounds(next);
        setIsMinimized(false);
        setZoomMenuOpen(false);
      } else if (!open && prevOpenRef.current) {
        setPreviewBackStack([]);
        setZoomMenuOpen(false);
        setIsMinimized(false);
        activeZInspectRef.current = null;
        lockedZInspectReturnRef.current = null;
      }
      prevOpenRef.current = open;
    }, [open, viewportRef]);

    // Unpinned modal auto-closes when clicking inside main PDF viewport or ribbon
    useEffect(() => {
      if (!open || isPinned) return;
      const onMouseDown = (e: MouseEvent) => {
        const target = e.target as HTMLElement | null;
        if (!target) return;
        if (
          target.closest('[data-link-preview-modal="true"]') ||
          target.closest('[data-link-preview-zoom-menu="true"]') ||
          target.closest('[data-link-context-menu="true"]')
        ) {
          return;
        }
        const clickedMainViewport = Boolean(
          viewportRef.current && viewportRef.current.contains(target)
        );
        const clickedRibbon = Boolean(target.closest('[data-ui-snap-ribbon]'));
        if (clickedMainViewport || clickedRibbon) {
          onCloseRef.current();
        }
      };
      window.addEventListener('mousedown', onMouseDown);
      return () => window.removeEventListener('mousedown', onMouseDown);
    }, [open, isPinned, viewportRef]);

    // Close zoom dropdown when minimized or closed
    useEffect(() => {
      if (!open || isMinimized) {
        setZoomMenuOpen(false);
      }
    }, [open, isMinimized]);

    // Close zoom dropdown on outside mousedown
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
      document.addEventListener('mousedown', handleOutsideMouseDown, true);
      return () => document.removeEventListener('mousedown', handleOutsideMouseDown, true);
    }, [zoomMenuOpen]);

    // Escape closes zoom dropdown first, then closes modal on second Escape (when topmost)
    useEffect(() => {
      if (!open) return;
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key !== 'Escape') return;
        if (zoomMenuOpenRef.current) {
          e.preventDefault();
          e.stopPropagation();
          setZoomMenuOpen(false);
          return;
        }
        if (isTopmostRef.current) {
          e.preventDefault();
          e.stopPropagation();
          onCloseRef.current();
        }
      };
      document.addEventListener('keydown', handleKeyDown, true);
      return () => document.removeEventListener('keydown', handleKeyDown, true);
    }, [open]);

    // Clamp & maintain edge snaps on window resize while open
    const prevVpRectRef = useRef<ReturnType<typeof getPdfViewportRect> | null>(null);
    useEffect(() => {
      if (!open) {
        prevVpRectRef.current = null;
        return;
      }
      prevVpRectRef.current = getPdfViewportRect(viewportRef);
      const onResize = () => {
        const nextVp = getPdfViewportRect(viewportRef);
        const prevVp = prevVpRectRef.current ?? nextVp;
        prevVpRectRef.current = nextVp;

        setBounds((prev) => {
          const wasSnappedRight = Math.abs(prev.x + prev.width - prevVp.right) <= 4;
          const wasSnappedLeft = Math.abs(prev.x - prevVp.left) <= 4;
          const wasSnappedTop = Math.abs(prev.y - prevVp.top) <= 4;
          const wasSnappedBottom = Math.abs(prev.y + prev.height - prevVp.bottom) <= 4;

          const maxW = Math.max(MIN_MODAL_WIDTH, window.innerWidth - 16);
          const maxH = Math.max(MIN_MODAL_HEIGHT, window.innerHeight - nextVp.top);
          const nextW = Math.min(prev.width, maxW);
          let nextH = Math.min(prev.height, maxH);
          let nextX = prev.x;
          let nextY = prev.y;

          if (wasSnappedRight) {
            nextX = Math.max(0, nextVp.right - nextW);
          } else if (wasSnappedLeft) {
            nextX = nextVp.left;
          } else {
            nextX = clamp(prev.x, 0, Math.max(0, window.innerWidth - nextW));
          }

          if (wasSnappedTop && wasSnappedBottom) {
            nextY = nextVp.top;
            nextH = Math.max(MIN_MODAL_HEIGHT, nextVp.height);
          } else if (wasSnappedTop) {
            nextY = nextVp.top;
          } else if (wasSnappedBottom) {
            nextY = Math.max(0, nextVp.bottom - nextH);
          } else {
            nextY = clamp(prev.y, 0, Math.max(0, window.innerHeight - HEADER_HEIGHT_PX));
          }

          const clamped = clampBoundsToViewport(
            { x: nextX, y: nextY, width: nextW, height: nextH },
            viewportRef
          );
          if (
            clamped.x === prev.x &&
            clamped.y === prev.y &&
            clamped.width === prev.width &&
            clamped.height === prev.height
          ) {
            return prev;
          }
          boundsRef.current = clamped;
          return clamped;
        });
      };
      window.addEventListener('resize', onResize);
      return () => window.removeEventListener('resize', onResize);
    }, [open, viewportRef]);

    const [dragPreviewPos, setDragPreviewPos] = useState<{ x: number; y: number } | null>(null);
    const latestDragPosRef = useRef<{ x: number; y: number } | null>(null);
    const [resizePreview, setResizePreview] = useState<LinkPreviewBounds | null>(null);
    const [isResizing, setIsResizing] = useState(false);

    const savedBounds = bounds;
    const activeBounds: LinkPreviewBounds = isMaximized
      ? {
          x: 0,
          y: winSize.tabStripBottom,
          width: winSize.w,
          height: Math.max(MIN_MODAL_HEIGHT, winSize.h - winSize.tabStripBottom),
        }
      : resizePreview ??
        (dragPreviewPos ? { ...savedBounds, x: dragPreviewPos.x, y: dragPreviewPos.y } : savedBounds);

    const [hostSize, setHostSize] = useState<{ w: number; h: number }>(() => ({
      w: Math.max(120, activeBounds.width - 2),
      h: Math.max(120, activeBounds.height - HEADER_HEIGHT_PX - 2),
    }));
    const hostSizeRef = useRef(hostSize);
    hostSizeRef.current = hostSize;

    // Track per-page resolved dimensions (from PDF.js fallback if missing from pageDimensions)
    const resolvedDimsRef = useRef<Record<number, { width: number; height: number }>>({});
    const [resolvedDimsTick, setResolvedDimsTick] = useState(0);
    useEffect(() => {
      resolvedDimsRef.current = {};
      setResolvedDimsTick((t) => t + 1);
    }, [effectiveDocKey, docRevision]);

    const handleResolvedDim = useCallback((pNum: number, width: number, height: number) => {
      const prev = resolvedDimsRef.current[pNum];
      if (prev && Math.abs(prev.width - width) < 0.5 && Math.abs(prev.height - height) < 0.5) {
        return;
      }
      resolvedDimsRef.current[pNum] = { width, height };
      setResolvedDimsTick((t) => t + 1);
    }, []);

    const stackMetrics = useMemo(() => {
      void resolvedDimsTick;
      return buildStackMetrics(safeNumPages, pageDimensions, resolvedDimsRef.current);
    }, [safeNumPages, pageDimensions, resolvedDimsTick]);
    const stackMetricsRef = useRef(stackMetrics);
    stackMetricsRef.current = stackMetrics;

    const [viewState, setViewState] = useState<PreviewViewState>(() =>
      computeFramedStackView({
        metrics: stackMetrics,
        pageNum: safeTargetPage,
        hostW: Math.max(120, activeBounds.width - 2),
        hostH: Math.max(120, activeBounds.height - HEADER_HEIGHT_PX - 2),
        mode: 'fit-width',
        targetYNorm,
      })
    );
    const viewStateRef = useRef<PreviewViewState>(viewState);
    viewStateRef.current = viewState;

    const [currentPage, setCurrentPage] = useState<number>(safeTargetPage);
    const currentPageRef = useRef<number>(safeTargetPage);
    currentPageRef.current = currentPage;
    const pendingSelfReportedPageRef = useRef<number | null>(null);

    const [previewBackStack, setPreviewBackStack] = useState<PreviewBackEntry[]>([]);
    const [loadingPages, setLoadingPages] = useState<Set<number>>(() => new Set());
    const [isPanning, setIsPanning] = useState<boolean>(false);
    const [clearHoverTrigger, setClearHoverTrigger] = useState<number>(0);

    // Non-destructive blank-page notice in Link Preview (Default mode, desktop PDFium only)
    const [blankPageNotice, setBlankPageNotice] = useState<{
      tabId: string;
      revision: number;
      pageNumber: number;
      nextPageNumber: number;
    } | null>(null);
    const blankPageCheckTokenRef = useRef<number>(0);
    const blankPageCheckTimerRef = useRef<number | null>(null);
    const dismissedBlankPageKeyRef = useRef<string | null>(null);
    const blankPageNoticeRef = useRef(blankPageNotice);
    blankPageNoticeRef.current = blankPageNotice;
    const openRef = useRef<boolean>(open);
    openRef.current = open;
    const isBlueprintModeRef = useRef<boolean>(isBlueprintMode);
    isBlueprintModeRef.current = isBlueprintMode;
    const tabIdRef = useRef<string>(tabId);
    tabIdRef.current = tabId;
    const docRevisionRef = useRef<number>(docRevision);
    docRevisionRef.current = docRevision;

    const dismissBlankPageNotice = useCallback(() => {
      blankPageCheckTokenRef.current += 1;
      if (blankPageCheckTimerRef.current !== null) {
        window.clearTimeout(blankPageCheckTimerRef.current);
        blankPageCheckTimerRef.current = null;
      }
      setBlankPageNotice(null);
    }, []);

    const handleUserDismissBlankPageNotice = useCallback(() => {
      const notice = blankPageNoticeRef.current;
      const key = notice
        ? `${notice.tabId}:${notice.revision}:${notice.pageNumber}`
        : `${tabIdRef.current}:${docRevisionRef.current}:${currentPageRef.current}`;
      dismissedBlankPageKeyRef.current = key;
      dismissBlankPageNotice();
    }, [dismissBlankPageNotice]);

    useEffect(() => {
      return () => {
        blankPageCheckTokenRef.current += 1;
        if (blankPageCheckTimerRef.current !== null) {
          window.clearTimeout(blankPageCheckTimerRef.current);
          blankPageCheckTimerRef.current = null;
        }
      };
    }, []);

    const schedulePreviewBlankPageCheck = useCallback(
      (targetPageNum: number, delayMs = 250) => {
        blankPageCheckTokenRef.current += 1;
        if (blankPageCheckTimerRef.current !== null) {
          window.clearTimeout(blankPageCheckTimerRef.current);
          blankPageCheckTimerRef.current = null;
        }
        if (!openRef.current || isBlueprintModeRef.current) {
          setBlankPageNotice(null);
          return;
        }
        const m = stackMetricsRef.current;
        if (targetPageNum < 1 || targetPageNum >= m.numPages) {
          setBlankPageNotice(null);
          return;
        }
        const activeTabId = tabIdRef.current;
        if (!activeTabId) {
          setBlankPageNotice(null);
          return;
        }
        const activeRev = docRevisionRef.current;
        const pageKey = `${activeTabId}:${activeRev}:${targetPageNum}`;
        if (dismissedBlankPageKeyRef.current === pageKey) {
          setBlankPageNotice(null);
          return;
        }
        const curNotice = blankPageNoticeRef.current;
        if (
          curNotice &&
          (curNotice.tabId !== activeTabId ||
            curNotice.revision !== activeRev ||
            curNotice.pageNumber !== targetPageNum)
        ) {
          setBlankPageNotice(null);
        }
        const desktop = getDesktopBridge();
        if (!desktop?.renderPageRgba || !pageRenderCache.isPdfiumAvailable()) return;

        const token = ++blankPageCheckTokenRef.current;
        const isStale = () =>
          blankPageCheckTokenRef.current !== token ||
          !openRef.current ||
          isBlueprintModeRef.current ||
          tabIdRef.current !== activeTabId ||
          docRevisionRef.current !== activeRev ||
          currentPageRef.current !== targetPageNum ||
          dismissedBlankPageKeyRef.current === pageKey;

        blankPageCheckTimerRef.current = window.setTimeout(() => {
          blankPageCheckTimerRef.current = null;
          if (isStale()) return;

          void (async () => {
            const curMetrics = stackMetricsRef.current;
            const dim =
              targetPageNum >= 1 && targetPageNum <= curMetrics.numPages
                ? {
                    width: curMetrics.pageWidths[targetPageNum - 1],
                    height: curMetrics.pageHeights[targetPageNum - 1],
                  }
                : null;
            const fallbackDim =
              curMetrics.numPages >= 1
                ? { width: curMetrics.pageWidths[0], height: curMetrics.pageHeights[0] }
                : null;

            const isBlank = await detectBlankPageViaPdfium({
              tabId: activeTabId,
              revision: activeRev,
              pageNumber: targetPageNum,
              pageDimensions: dim,
              fallbackDimensions: fallbackDim,
              isStale,
            });
            if (isStale()) return;
            if (!isBlank) {
              setBlankPageNotice(null);
              return;
            }

            setBlankPageNotice({
              tabId: activeTabId,
              revision: activeRev,
              pageNumber: targetPageNum,
              nextPageNumber: targetPageNum + 1,
            });
          })();
        }, delayMs);
      },
      []
    );

    const handleLoadingChange = useCallback((pageNum: number, loading: boolean) => {
      setLoadingPages((prev) => {
        const has = prev.has(pageNum);
        if (has === loading) return prev;
        const next = new Set(prev);
        if (loading) next.add(pageNum);
        else next.delete(pageNum);
        return next;
      });
    }, []);

    // Subscribe to blueprint sheet metadata for header label + nested link hover pills
    const [sheetMetaTick, setSheetMetaTick] = useState(0);
    useEffect(() => {
      if (!open) return;
      return subscribeBlueprintSheetMeta(effectiveDocKey, docRevision, () =>
        setSheetMetaTick((t) => t + 1)
      );
    }, [open, effectiveDocKey, docRevision]);

    const sheetMetaMap = useMemo(() => {
      void sheetMetaTick;
      return getCachedBlueprintSheetMeta(effectiveDocKey, docRevision);
    }, [effectiveDocKey, docRevision, sheetMetaTick]);

    // Observe canvas host size
    useEffect(() => {
      if (!open || isMinimized) return;
      const el = hostRef.current;
      if (!el) return;
      const measure = () => {
        const r = el.getBoundingClientRect();
        const nextW = Math.max(1, Math.round(r.width));
        const nextH = Math.max(1, Math.round(r.height));
        if (nextW !== hostSizeRef.current.w || nextH !== hostSizeRef.current.h) {
          hostSizeRef.current = { w: nextW, h: nextH };
          setHostSize({ w: nextW, h: nextH });
          const clamped = clampStackView(viewStateRef.current, stackMetricsRef.current, nextW, nextH);
          viewStateRef.current = clamped;
          setViewState(clamped);
        }
      };
      measure();
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }, [open, isMinimized, isMaximized, activeBounds.width, activeBounds.height]);

    // Clear preview back stack & Z state when switching document/revision
    const prevDocIdRef = useRef<string>(`${effectiveDocKey}:${docRevision}`);
    useEffect(() => {
      const nextDocId = `${effectiveDocKey}:${docRevision}`;
      if (prevDocIdRef.current !== nextDocId) {
        prevDocIdRef.current = nextDocId;
        setPreviewBackStack([]);
        activeZInspectRef.current = null;
        lockedZInspectReturnRef.current = null;
      }
    }, [effectiveDocKey, docRevision]);

    // Frame target when opening or receiving an external link-preview launch/target change
    const lastLaunchKeyRef = useRef<string>('');
    useLayoutEffect(() => {
      if (!open) {
        lastLaunchKeyRef.current = '';
        dismissBlankPageNotice();
        return;
      }
      // Consume self-reported page updates caused by continuous scrolling/internal navigation
      if (
        pendingSelfReportedPageRef.current !== null &&
        safeTargetPage === pendingSelfReportedPageRef.current &&
        targetYNorm === undefined
      ) {
        pendingSelfReportedPageRef.current = null;
        return;
      }
      pendingSelfReportedPageRef.current = null;

      const launchKey = `${effectiveDocKey}:${docRevision}:${safeTargetPage}:${targetYNorm ?? ''}:${launchNonce ?? 0}`;
      if (lastLaunchKeyRef.current === launchKey) return;
      lastLaunchKeyRef.current = launchKey;

      const curHostW = Math.max(120, hostRef.current?.clientWidth || activeBounds.width - 2);
      const curHostH = Math.max(
        120,
        hostRef.current?.clientHeight || activeBounds.height - HEADER_HEIGHT_PX - 2
      );
      const framed = computeFramedStackView({
        metrics: stackMetricsRef.current,
        pageNum: safeTargetPage,
        hostW: curHostW,
        hostH: curHostH,
        mode: 'fit-width',
        targetYNorm,
      });
      viewStateRef.current = framed;
      setViewState(framed);
      setPreviewZoomMode('fit-width');
      currentPageRef.current = safeTargetPage;
      setCurrentPage(safeTargetPage);
      setIsMinimized(false);
      activeZInspectRef.current = null;
      lockedZInspectReturnRef.current = null;
      schedulePreviewBlankPageCheck(safeTargetPage, 140);
    }, [
      open,
      safeTargetPage,
      targetYNorm,
      launchNonce,
      effectiveDocKey,
      docRevision,
      activeBounds.width,
      activeBounds.height,
      dismissBlankPageNotice,
      schedulePreviewBlankPageCheck,
    ]);

    useEffect(() => {
      const currentKey = `${tabId}:${docRevision}:${currentPage}`;
      if (dismissedBlankPageKeyRef.current && dismissedBlankPageKeyRef.current !== currentKey) {
        dismissedBlankPageKeyRef.current = null;
      }
      if (!open || isBlueprintMode) {
        dismissedBlankPageKeyRef.current = null;
        dismissBlankPageNotice();
        return;
      }
      if (
        blankPageNotice &&
        (tabId !== blankPageNotice.tabId ||
          docRevision !== blankPageNotice.revision ||
          currentPage !== blankPageNotice.pageNumber)
      ) {
        setBlankPageNotice(null);
      }
      schedulePreviewBlankPageCheck(currentPage, 250);
    }, [
      open,
      isBlueprintMode,
      tabId,
      docRevision,
      currentPage,
      dismissBlankPageNotice,
      schedulePreviewBlankPageCheck,
    ]);

    // Sync currentPage from viewport center as user scrolls/pans/zooms continuously
    const syncCurrentPageFromView = useCallback(
      (view: PreviewViewState, hH: number) => {
        const m = stackMetricsRef.current;
        const centerStackY = view.scrollTop + hH * 0.5;
        const nextPage = clamp(findPageAtStackY(m, centerStackY, view.zoom), 1, m.numPages);
        if (nextPage !== currentPageRef.current) {
          currentPageRef.current = nextPage;
          setCurrentPage(nextPage);
          pendingSelfReportedPageRef.current = nextPage;
          onChangePageRef.current(nextPage);
        }
        if (openRef.current && !isBlueprintModeRef.current) {
          schedulePreviewBlankPageCheck(nextPage, 250);
        }
      },
      [schedulePreviewBlankPageCheck]
    );

    // Keep view clamped when stackMetrics changes (e.g., page dimensions resolved)
    useEffect(() => {
      if (!open) return;
      const clamped = clampStackView(
        viewStateRef.current,
        stackMetrics,
        hostSizeRef.current.w,
        hostSizeRef.current.h
      );
      if (
        clamped.zoom !== viewStateRef.current.zoom ||
        Math.abs(clamped.centerPtX - viewStateRef.current.centerPtX) > 0.01 ||
        Math.abs(clamped.scrollTop - viewStateRef.current.scrollTop) > 0.1
      ) {
        viewStateRef.current = clamped;
        setViewState(clamped);
      }
    }, [open, stackMetrics]);

    // UI panel edge snapping (persistAnchor: false — persisted independently in LINK_PREVIEW_BOUNDS_STORAGE_KEY)
    const {
      touchingEdges,
      flatCorners,
      beginDrag,
      applyDrag,
      endDrag,
      commitCurrentAnchor,
    } = useUiPanelSnap({
      id: MODAL_ID,
      enabled: open && !isMaximized,
      panelRef,
      isModalWithBackdrop: false,
      persistAnchor: false,
      defaultSize: {
        width: activeBounds.width,
        height: isMinimized ? HEADER_HEIGHT_PX : activeBounds.height,
      },
      position: !isMaximized ? { x: activeBounds.x, y: activeBounds.y } : null,
      onPositionChange: (pos, source) => {
        if (isMaximized) return;
        if (source === 'open' || source === 'drag') return;
        setBounds((prev) => {
          if (prev.x === pos.x && prev.y === pos.y) return prev;
          const next = clampBoundsToViewport({ ...prev, x: pos.x, y: pos.y }, viewportRef);
          boundsRef.current = next;
          return next;
        });
      },
    });

    // Header drag (local preview during drag, single commit + localStorage persist on pointerup)
    const headerDragRef = useRef<{
      startX: number;
      startY: number;
      origX: number;
      origY: number;
    } | null>(null);

    const handleHeaderPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (isMaximized) return;
      if ((e.target as HTMLElement).closest('button')) return;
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
      if (committedPos) {
        const cur = boundsRef.current;
        const next = clampBoundsToViewport(
          { ...cur, x: committedPos.x, y: committedPos.y },
          viewportRef
        );
        boundsRef.current = next;
        setBounds(next);
        savePersistedBounds(next);
        endDrag({ x: next.x, y: next.y });
      } else {
        endDrag();
      }
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    };

    // 8-way edge & corner resize tracking with viewport/ribbon edge snap + locked PDF screen coords
    const resizeDragRef = useRef<{
      dir: ResizeDir;
      pointerId: number;
      startX: number;
      startY: number;
      orig: LinkPreviewBounds;
      origHostW: number;
      origHostH: number;
      origStackCenterScreenX: number;
      origStackTopScreenY: number;
      zoom: number;
    } | null>(null);
    const latestResizeRef = useRef<LinkPreviewBounds | null>(null);

    useEffect(() => {
      if (!isResizing) return;

      const applyLockedScreenCoordsForBounds = (
        d: NonNullable<typeof resizeDragRef.current>,
        nextBounds: LinkPreviewBounds
      ) => {
        const nextHostW = Math.max(1, d.origHostW + (nextBounds.width - d.orig.width));
        const nextHostH = Math.max(1, d.origHostH + (nextBounds.height - d.orig.height));
        const rawCenterPtX =
          (nextBounds.x + nextHostW * 0.5 - d.origStackCenterScreenX) / Math.max(0.001, d.zoom);
        const rawScrollTop = nextBounds.y + HEADER_HEIGHT_PX - d.origStackTopScreenY;

        const nextView = clampStackView(
          {
            zoom: d.zoom,
            centerPtX: rawCenterPtX,
            scrollTop: rawScrollTop,
          },
          stackMetricsRef.current,
          nextHostW,
          nextHostH
        );
        hostSizeRef.current = { w: nextHostW, h: nextHostH };
        setHostSize({ w: nextHostW, h: nextHostH });
        viewStateRef.current = nextView;
        setViewState(nextView);
      };

      const handleResizeMove = (e: PointerEvent) => {
        const d = resizeDragRef.current;
        if (!d || e.pointerId !== d.pointerId) return;

        const dx = e.clientX - d.startX;
        const dy = e.clientY - d.startY;
        const vpRect = getPdfViewportRect(viewportRef);
        const { vw, vh, ribbonBottom } = getViewportAndRibbonBounds();
        const snapSettings = loadUiSnapSettings();
        const snapRadius =
          snapSettings.uiSnapEnabled && !e.ctrlKey ? snapSettings.uiSnapRadiusPx : 0;

        let left = d.orig.x;
        let top = d.orig.y;
        let right = d.orig.x + d.orig.width;
        let bottom = d.orig.y + d.orig.height;

        const peers = snapRadius > 0 ? getRegisteredUiSnapTargets() : [];
        const pickClosestSnap = (
          rawVal: number,
          minAllowed: number,
          maxAllowed: number,
          candidates: number[]
        ): number => {
          let best = rawVal;
          let bestDist = snapRadius + 1;
          for (let i = 0; i < candidates.length; i++) {
            const c = candidates[i];
            if (c < minAllowed || c > maxAllowed) continue;
            const dist = Math.abs(rawVal - c);
            if (dist <= snapRadius && dist < bestDist) {
              bestDist = dist;
              best = c;
            }
          }
          return best;
        };

        if (d.dir.includes('e')) {
          right = clamp(d.orig.x + d.orig.width + dx, left + MIN_MODAL_WIDTH, vw);
          if (snapRadius > 0) {
            const xCandidates: number[] = [vpRect.right, vw];
            for (let i = 0; i < peers.length; i++) {
              const peer = peers[i];
              if (peer.id === MODAL_ID) continue;
              const pTop = peer.rect.y;
              const pBottom = peer.rect.y + peer.rect.height;
              const overlapStart = Math.max(top, pTop);
              const overlapEnd = Math.min(bottom, pBottom);
              if (overlapEnd >= overlapStart - 16) {
                xCandidates.push(peer.rect.x);
              }
              if (Math.max(0, overlapStart - overlapEnd) <= 24) {
                xCandidates.push(peer.rect.x + peer.rect.width);
              }
            }
            right = pickClosestSnap(right, left + MIN_MODAL_WIDTH, vw, xCandidates);
          }
        } else if (d.dir.includes('w')) {
          left = clamp(d.orig.x + dx, 0, right - MIN_MODAL_WIDTH);
          if (snapRadius > 0) {
            const xCandidates: number[] = [vpRect.left, 0];
            for (let i = 0; i < peers.length; i++) {
              const peer = peers[i];
              if (peer.id === MODAL_ID) continue;
              const pTop = peer.rect.y;
              const pBottom = peer.rect.y + peer.rect.height;
              const overlapStart = Math.max(top, pTop);
              const overlapEnd = Math.min(bottom, pBottom);
              if (overlapEnd >= overlapStart - 16) {
                xCandidates.push(peer.rect.x + peer.rect.width);
              }
              if (Math.max(0, overlapStart - overlapEnd) <= 24) {
                xCandidates.push(peer.rect.x);
              }
            }
            left = pickClosestSnap(left, 0, right - MIN_MODAL_WIDTH, xCandidates);
          }
        }

        if (d.dir.includes('s')) {
          bottom = clamp(d.orig.y + d.orig.height + dy, top + MIN_MODAL_HEIGHT, vh);
          if (snapRadius > 0) {
            const yCandidates: number[] = [vpRect.bottom, vh];
            for (let i = 0; i < peers.length; i++) {
              const peer = peers[i];
              if (peer.id === MODAL_ID) continue;
              const pLeft = peer.rect.x;
              const pRight = peer.rect.x + peer.rect.width;
              const overlapStart = Math.max(left, pLeft);
              const overlapEnd = Math.min(right, pRight);
              if (overlapEnd >= overlapStart - 16) {
                yCandidates.push(peer.rect.y);
              }
              if (Math.max(0, overlapStart - overlapEnd) <= 24) {
                yCandidates.push(peer.rect.y + peer.rect.height);
              }
            }
            bottom = pickClosestSnap(bottom, top + MIN_MODAL_HEIGHT, vh, yCandidates);
          }
        } else if (d.dir.includes('n')) {
          top = clamp(d.orig.y + dy, 0, bottom - MIN_MODAL_HEIGHT);
          if (snapRadius > 0) {
            const yCandidates: number[] = [vpRect.top, ribbonBottom, 0];
            for (let i = 0; i < peers.length; i++) {
              const peer = peers[i];
              if (peer.id === MODAL_ID) continue;
              const pLeft = peer.rect.x;
              const pRight = peer.rect.x + peer.rect.width;
              const overlapStart = Math.max(left, pLeft);
              const overlapEnd = Math.min(right, pRight);
              if (overlapEnd >= overlapStart - 16) {
                yCandidates.push(peer.rect.y + peer.rect.height);
              }
              if (Math.max(0, overlapStart - overlapEnd) <= 24) {
                yCandidates.push(peer.rect.y);
              }
            }
            top = pickClosestSnap(top, 0, bottom - MIN_MODAL_HEIGHT, yCandidates);
          }
        }

        const next: LinkPreviewBounds = {
          x: Math.round(left),
          y: Math.round(top),
          width: Math.max(MIN_MODAL_WIDTH, Math.round(right - left)),
          height: Math.max(MIN_MODAL_HEIGHT, Math.round(bottom - top)),
        };
        latestResizeRef.current = next;
        setResizePreview(next);
        registerUiSnapTarget({
          id: MODAL_ID,
          isModalWithBackdrop: false,
          rect: next,
        });
        setUiSnapActiveDragSeams(
          MODAL_ID,
          snapRadius > 0 ? computeActiveSeamsForRect(MODAL_ID, next, false) : []
        );
        applyLockedScreenCoordsForBounds(d, next);
      };

      const handleResizeEnd = (e: PointerEvent) => {
        const d = resizeDragRef.current;
        if (!d || e.pointerId !== d.pointerId) return;
        resizeDragRef.current = null;
        const committed = latestResizeRef.current;
        latestResizeRef.current = null;
        setResizePreview(null);
        setIsResizing(false);
        clearUiSnapActiveDragSeams(MODAL_ID);
        if (committed) {
          const clamped = clampBoundsToViewport(committed, viewportRef);
          applyLockedScreenCoordsForBounds(d, clamped);
          boundsRef.current = clamped;
          setBounds(clamped);
          savePersistedBounds(clamped);
          commitCurrentAnchor({
            x: clamped.x,
            y: clamped.y,
            width: clamped.width,
            height: isMinimized ? HEADER_HEIGHT_PX : clamped.height,
          });
        }
      };

      window.addEventListener('pointermove', handleResizeMove);
      window.addEventListener('pointerup', handleResizeEnd);
      window.addEventListener('pointercancel', handleResizeEnd);
      return () => {
        clearUiSnapActiveDragSeams(MODAL_ID);
        window.removeEventListener('pointermove', handleResizeMove);
        window.removeEventListener('pointerup', handleResizeEnd);
        window.removeEventListener('pointercancel', handleResizeEnd);
      };
    }, [isResizing, isMinimized, viewportRef, commitCurrentAnchor]);

    const startResize = (dir: ResizeDir) => (e: React.PointerEvent<HTMLDivElement>) => {
      if (isMaximized || isMinimized) return;
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const orig = { ...activeBounds };
      const curView = viewStateRef.current;
      const origHostW = Math.max(1, hostSizeRef.current.w);
      const origHostH = Math.max(1, hostSizeRef.current.h);
      const origStackCenterScreenX = orig.x + origHostW * 0.5 - curView.centerPtX * curView.zoom;
      const origStackTopScreenY = orig.y + HEADER_HEIGHT_PX - curView.scrollTop;

      resizeDragRef.current = {
        dir,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        orig,
        origHostW,
        origHostH,
        origStackCenterScreenX,
        origStackTopScreenY,
        zoom: curView.zoom,
      };
      latestResizeRef.current = orig;
      setIsResizing(true);
    };

    // Cursor-anchored stack zoom helper (uses computeWheelZoomScale & computeCursorAnchoredNormalizedView)
    const zoomAnchoredAtHostPoint = useCallback(
      (cur: PreviewViewState, nextZoomRaw: number, hostCursorX: number, hostCursorY: number): PreviewViewState => {
        const nextZoom = clamp(nextZoomRaw, MIN_ZOOM, MAX_ZOOM);
        if (Math.abs(nextZoom - cur.zoom) < 0.0005) return cur;

        const m = stackMetricsRef.current;
        const hW = Math.max(1, hostSizeRef.current.w);
        const hH = Math.max(1, hostSizeRef.current.h);

        const anchorPage = findPageAtStackY(m, cur.scrollTop + hostCursorY, cur.zoom);
        const pageW = m.pageWidths[anchorPage - 1];
        const pageH = m.pageHeights[anchorPage - 1];
        const anchorTopCur = getPageTopCss(m, anchorPage, cur.zoom);
        const anchorTopNext = getPageTopCss(m, anchorPage, nextZoom);

        const cursorOffsetX = hostCursorX - hW * 0.5;
        const cursorOffsetY = hostCursorY - hH * 0.5;

        const rawCurNormX = 0.5 + cur.centerPtX / pageW;
        const rawCurNormY = (cur.scrollTop + hH * 0.5 - anchorTopCur) / Math.max(1, cur.zoom * pageH);

        let nextCenterPtX: number;
        let nextScrollTop: number;

        // Use computeCursorAnchoredNormalizedView directly when viewport center is inside anchorPage
        if (
          rawCurNormX >= 0 &&
          rawCurNormX <= 1 &&
          rawCurNormY >= 0 &&
          rawCurNormY <= 1
        ) {
          const anchored = computeCursorAnchoredNormalizedView({
            curZoom: cur.zoom,
            nextZoom,
            curNormCenterX: rawCurNormX,
            curNormCenterY: rawCurNormY,
            pageWidth: pageW,
            pageHeight: pageH,
            cursorOffsetX,
            cursorOffsetY,
          });
          // Check whether clamping inside [0,1] occurred across a multi-page boundary; if unclamped point is exact, use it, otherwise preserve stack-continuous point
          const unclampedNextNormX =
            rawCurNormX + cursorOffsetX / Math.max(1, pageW * cur.zoom) - cursorOffsetX / Math.max(1, pageW * nextZoom);
          const unclampedNextNormY =
            rawCurNormY + cursorOffsetY / Math.max(1, pageH * cur.zoom) - cursorOffsetY / Math.max(1, pageH * nextZoom);

          const useNormX =
            unclampedNextNormX >= 0 && unclampedNextNormX <= 1
              ? anchored.normCenterX
              : unclampedNextNormX;
          const useNormY =
            unclampedNextNormY >= 0 && unclampedNextNormY <= 1
              ? anchored.normCenterY
              : unclampedNextNormY;

          nextCenterPtX = (useNormX - 0.5) * pageW;
          nextScrollTop = anchorTopNext + useNormY * pageH * nextZoom - hH * 0.5;
        } else {
          const localPtX = cur.centerPtX + cursorOffsetX / cur.zoom;
          const localPtY = (cur.scrollTop + hostCursorY - anchorTopCur) / cur.zoom;
          nextCenterPtX = localPtX - cursorOffsetX / nextZoom;
          nextScrollTop = anchorTopNext + localPtY * nextZoom - hostCursorY;
        }

        return clampStackView(
          { zoom: nextZoom, centerPtX: nextCenterPtX, scrollTop: nextScrollTop },
          m,
          hW,
          hH
        );
      },
      []
    );

    // Native non-passive wheel listener matching main PDF viewport & RevisionDateModal:
    // Ctrl/Cmd + wheel = cursor-anchored zoom; plain wheel = vertical/horizontal pan (Shift+wheel = horizontal pan).
    useEffect(() => {
      if (!open || isMinimized) return;
      const host = hostRef.current;
      if (!host) return;

      const handleWheel = (e: WheelEvent) => {
        canvasCursorRef.current = {
          clientX: e.clientX,
          clientY: e.clientY,
          inside: true,
        };
        e.preventDefault();
        e.stopPropagation();
        activeZInspectRef.current = null;
        lockedZInspectReturnRef.current = null;
        setClearHoverTrigger((c) => c + 1);

        const cur = viewStateRef.current;

        if (e.ctrlKey || e.metaKey) {
          const nextZoom = computeWheelZoomScale(cur.zoom, e.deltaY, MIN_ZOOM, MAX_ZOOM);
          if (Math.abs(nextZoom - cur.zoom) < 0.0005) return;

          const r = host.getBoundingClientRect();
          const hostCursorX = e.clientX - r.left;
          const hostCursorY = e.clientY - r.top;
          const next = zoomAnchoredAtHostPoint(cur, nextZoom, hostCursorX, hostCursorY);
          setPreviewZoomMode('custom');
          viewStateRef.current = next;
          setViewState(next);
          syncCurrentPageFromView(next, hostSizeRef.current.h);
          return;
        }

        const unitScale =
          e.deltaMode === 1
            ? 28
            : e.deltaMode === 2
              ? Math.max(200, hostSizeRef.current.h)
              : 1;
        const rawDx = e.deltaX * unitScale;
        const rawDy = e.deltaY * unitScale;
        const panDx = e.shiftKey && e.deltaX === 0 ? rawDy : rawDx;
        const panDy = e.shiftKey && e.deltaX === 0 ? 0 : rawDy;

        const next = clampStackView(
          {
            zoom: cur.zoom,
            centerPtX: cur.centerPtX + panDx / Math.max(0.001, cur.zoom),
            scrollTop: cur.scrollTop + panDy,
          },
          stackMetricsRef.current,
          hostSizeRef.current.w,
          hostSizeRef.current.h
        );
        if (
          Math.abs(next.centerPtX - cur.centerPtX) < 0.001 &&
          Math.abs(next.scrollTop - cur.scrollTop) < 0.1
        ) {
          return;
        }
        viewStateRef.current = next;
        setViewState(next);
        syncCurrentPageFromView(next, hostSizeRef.current.h);
      };

      host.addEventListener('wheel', handleWheel, { passive: false });
      return () => host.removeEventListener('wheel', handleWheel);
    }, [open, isMinimized, zoomAnchoredAtHostPoint, syncCurrentPageFromView]);

    // Spring-Loaded `z` Inspect Zoom (Tap <250ms to lock/toggle; Hold >=250ms to peek & restore exact view)
    useEffect(() => {
      if (!open || isMinimized) return;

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
          lockedZInspectReturnRef.current = null;
          viewStateRef.current = saved.prevView;
          setViewState(saved.prevView);
          syncCurrentPageFromView(saved.prevView, hostSizeRef.current.h);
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

        const targetInspectZoom = clamp(activeInspectCssScale, MIN_ZOOM, MAX_ZOOM);

        // If already locked at Inspect Zoom, tapping Z again restores the saved view
        if (
          lockedZInspectReturnRef.current !== null &&
          Math.abs(viewStateRef.current.zoom - targetInspectZoom) <= 0.01
        ) {
          const restoreView = lockedZInspectReturnRef.current;
          lockedZInspectReturnRef.current = null;
          activeZInspectRef.current = null;
          viewStateRef.current = restoreView;
          setViewState(restoreView);
          syncCurrentPageFromView(restoreView, hostSizeRef.current.h);
          return;
        }

        let hostCursorX = hostSizeRef.current.w * 0.5;
        let hostCursorY = hostSizeRef.current.h * 0.5;
        const host = hostRef.current;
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
            hostCursorX = cursor.clientX - hostRect.left;
            hostCursorY = cursor.clientY - hostRect.top;
          }
        }

        const prevView: PreviewViewState = { ...viewStateRef.current };
        activeZInspectRef.current = {
          prevView,
          downEventTimeStamp: e.timeStamp,
          startedAt: performance.now(),
        };
        lockedZInspectReturnRef.current = prevView;

        const nextView = zoomAnchoredAtHostPoint(
          prevView,
          targetInspectZoom,
          hostCursorX,
          hostCursorY
        );
        viewStateRef.current = nextView;
        setViewState(nextView);
        syncCurrentPageFromView(nextView, hostSizeRef.current.h);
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
    }, [open, isMinimized, activeInspectCssScale, zoomAnchoredAtHostPoint, syncCurrentPageFromView]);

    // Drag-pan inside preview viewport
    const panDragRef = useRef<{
      pointerId: number;
      startX: number;
      startY: number;
      origCenterPtX: number;
      origScrollTop: number;
      didMove: boolean;
    } | null>(null);

    const handleHostPointerEnter = (e: React.PointerEvent<HTMLDivElement>) => {
      canvasCursorRef.current = { clientX: e.clientX, clientY: e.clientY, inside: true };
    };

    const handleHostPointerLeave = (e: React.PointerEvent<HTMLDivElement>) => {
      canvasCursorRef.current = { clientX: e.clientX, clientY: e.clientY, inside: false };
    };

    const handleHostPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      canvasCursorRef.current = { clientX: e.clientX, clientY: e.clientY, inside: true };
      if (e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      const cur = viewStateRef.current;
      panDragRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        origCenterPtX: cur.centerPtX,
        origScrollTop: cur.scrollTop,
        didMove: false,
      };
      setIsPanning(true);
    };

    const handleHostPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      canvasCursorRef.current = { clientX: e.clientX, clientY: e.clientY, inside: true };
      const p = panDragRef.current;
      if (!p || e.pointerId !== p.pointerId) return;
      const dx = e.clientX - p.startX;
      const dy = e.clientY - p.startY;
      if (!p.didMove && Math.hypot(dx, dy) >= 2) {
        p.didMove = true;
        activeZInspectRef.current = null;
        lockedZInspectReturnRef.current = null;
      }
      const curZoom = Math.max(0.001, viewStateRef.current.zoom);
      const next = clampStackView(
        {
          zoom: viewStateRef.current.zoom,
          centerPtX: p.origCenterPtX - dx / curZoom,
          scrollTop: p.origScrollTop - dy,
        },
        stackMetricsRef.current,
        hostSizeRef.current.w,
        hostSizeRef.current.h
      );
      viewStateRef.current = next;
      setViewState(next);
      syncCurrentPageFromView(next, hostSizeRef.current.h);
    };

    const handleHostPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
      const p = panDragRef.current;
      if (!p || e.pointerId !== p.pointerId) return;
      panDragRef.current = null;
      setIsPanning(false);
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    };

    // Navigate to a specific page inside the stack (used by Prev/Next & nested /Link clicks)
    const navigateToPageInPreview = useCallback(
      (destPageRaw: number, destYNorm?: number, overrideZoom?: number, overrideCenterPtX?: number) => {
        const m = stackMetricsRef.current;
        const destPage = clamp(Math.round(destPageRaw || 1), 1, m.numPages);
        dismissBlankPageNotice();
        activeZInspectRef.current = null;
        lockedZInspectReturnRef.current = null;
        setClearHoverTrigger((c) => c + 1);

        const nextView = computeFramedStackView({
          metrics: m,
          pageNum: destPage,
          hostW: Math.max(120, hostSizeRef.current.w),
          hostH: Math.max(120, hostSizeRef.current.h),
          mode: 'fit-width',
          targetYNorm: destYNorm,
          overrideZoom: overrideZoom ?? viewStateRef.current.zoom,
          overrideCenterPtX: overrideCenterPtX ?? 0,
        });
        viewStateRef.current = nextView;
        setViewState(nextView);
        currentPageRef.current = destPage;
        setCurrentPage(destPage);
        pendingSelfReportedPageRef.current = destPage;
        onChangePageRef.current(destPage);
      },
      [dismissBlankPageNotice]
    );

    const handleNavigateNestedLink = useCallback(
      (link: DesktopPageLink) => {
        if (isUriPageLink(link)) {
          onOpenExternalUri?.(link.uri);
          return;
        }
        if (!isGotoPageLink(link)) return;
        const destPageRaw = link.targetPage;
        const destYNorm = link.targetYNorm;
        const m = stackMetricsRef.current;
        const curPage = clamp(currentPageRef.current, 1, m.numPages);
        const curView = viewStateRef.current;
        const curPageTop = getPageTopCss(m, curPage, curView.zoom);
        const curPageH = Math.max(1, m.pageHeights[curPage - 1] * curView.zoom);
        const departureYNorm = clamp((curView.scrollTop + 20 - curPageTop) / curPageH, 0, 1);

        setPreviewBackStack((prev) => {
          const next = [
            ...prev,
            {
              page: curPage,
              yNorm: departureYNorm,
              zoom: curView.zoom,
              centerPtX: curView.centerPtX,
            },
          ];
          return next.length > MAX_PREVIEW_BACK_STACK
            ? next.slice(next.length - MAX_PREVIEW_BACK_STACK)
            : next;
        });
        const destPage = clamp(Math.round(destPageRaw || 1), 1, m.numPages);
        navigateToPageInPreview(destPage, destYNorm);
        schedulePreviewBlankPageCheck(destPage, 140);
      },
      [navigateToPageInPreview, onOpenExternalUri, schedulePreviewBlankPageCheck]
    );

    const handlePreviewBack = useCallback(() => {
      setPreviewBackStack((prev) => {
        if (prev.length === 0) return prev;
        const top = prev[prev.length - 1];
        navigateToPageInPreview(top.page, top.yNorm, top.zoom, top.centerPtX);
        return prev.slice(0, -1);
      });
    }, [navigateToPageInPreview]);

    const applyButtonZoom = useCallback(
      (nextZoomRaw: number, mode: PreviewZoomMode = 'custom') => {
        activeZInspectRef.current = null;
        lockedZInspectReturnRef.current = null;
        const hW = Math.max(1, hostSizeRef.current.w);
        const hH = Math.max(1, hostSizeRef.current.h);
        const next = zoomAnchoredAtHostPoint(
          viewStateRef.current,
          nextZoomRaw,
          hW * 0.5,
          hH * 0.5
        );
        setPreviewZoomMode(mode);
        viewStateRef.current = next;
        setViewState(next);
        syncCurrentPageFromView(next, hH);
      },
      [zoomAnchoredAtHostPoint, syncCurrentPageFromView]
    );

    const applyFitMode = useCallback(
      (mode: 'fit-width' | 'fit-page' | 'actual') => {
        activeZInspectRef.current = null;
        lockedZInspectReturnRef.current = null;
        if (mode === 'actual') {
          applyButtonZoom(1.0, 'actual');
          return;
        }
        const m = stackMetricsRef.current;
        const curPage = clamp(currentPageRef.current, 1, m.numPages);
        const curView = viewStateRef.current;
        const curPageTop = getPageTopCss(m, curPage, curView.zoom);
        const curPageH = Math.max(1, m.pageHeights[curPage - 1] * curView.zoom);
        const curTopYNorm =
          mode === 'fit-width'
            ? clamp((curView.scrollTop + 20 - curPageTop) / curPageH, 0, 1)
            : undefined;
        const framed = computeFramedStackView({
          metrics: m,
          pageNum: curPage,
          hostW: Math.max(120, hostSizeRef.current.w),
          hostH: Math.max(120, hostSizeRef.current.h),
          mode,
          targetYNorm: curTopYNorm && curTopYNorm > 0.02 ? curTopYNorm : undefined,
        });
        setPreviewZoomMode(mode);
        viewStateRef.current = framed;
        setViewState(framed);
        syncCurrentPageFromView(framed, hostSizeRef.current.h);
      },
      [applyButtonZoom, syncCurrentPageFromView]
    );

    const handleToggleMaximize = useCallback(() => {
      const nextMaximized = !isMaximized;
      const origBounds = activeBounds;
      const targetBounds: LinkPreviewBounds = nextMaximized
        ? {
            x: 0,
            y: winSize.tabStripBottom,
            width: winSize.w,
            height: Math.max(MIN_MODAL_HEIGHT, winSize.h - winSize.tabStripBottom),
          }
        : savedBounds;

      if (!isMinimized) {
        const curView = viewStateRef.current;
        const origHostW = Math.max(1, hostSizeRef.current.w);
        const origHostH = Math.max(1, hostSizeRef.current.h);
        const nextHostW = Math.max(1, origHostW + (targetBounds.width - origBounds.width));
        const nextHostH = Math.max(1, origHostH + (targetBounds.height - origBounds.height));

        const origStackCenterScreenX =
          origBounds.x + origHostW * 0.5 - curView.centerPtX * curView.zoom;
        const origStackTopScreenY = origBounds.y + HEADER_HEIGHT_PX - curView.scrollTop;

        const rawCenterPtX =
          (targetBounds.x + nextHostW * 0.5 - origStackCenterScreenX) /
          Math.max(0.001, curView.zoom);
        const rawScrollTop = targetBounds.y + HEADER_HEIGHT_PX - origStackTopScreenY;

        const nextView = clampStackView(
          {
            zoom: curView.zoom,
            centerPtX: rawCenterPtX,
            scrollTop: rawScrollTop,
          },
          stackMetricsRef.current,
          nextHostW,
          nextHostH
        );
        hostSizeRef.current = { w: nextHostW, h: nextHostH };
        setHostSize({ w: nextHostW, h: nextHostH });
        viewStateRef.current = nextView;
        setViewState(nextView);
      }

      setIsMaximized(nextMaximized);
      setIsMinimized(false);
    }, [isMaximized, isMinimized, activeBounds, savedBounds, winSize]);

    const visibleRange = useMemo(
      () =>
        getVisiblePageRange(
          stackMetrics,
          viewState.scrollTop,
          hostSize.h,
          viewState.zoom,
          80
        ),
      [stackMetrics, viewState.scrollTop, hostSize.h, viewState.zoom]
    );

    const visiblePages = useMemo(() => {
      const list: number[] = [];
      for (let p = visibleRange.startPage; p <= visibleRange.endPage; p++) {
        list.push(p);
      }
      return list;
    }, [visibleRange.startPage, visibleRange.endPage]);

    const zoomPercent = Math.round(viewState.zoom * 100);
    const activeSheetLabel =
      sheetMetaMap?.get(currentPage)?.sheetNumber ??
      (currentPage === safeTargetPage ? sheetLabel ?? null : null);
    const isLoadingAnyVisible = loadingPages.size > 0;
    const isCompactHeader = activeBounds.width < 460;
    const hideZoomSteppers = activeBounds.width < 360;
    const hideZoomGroup = activeBounds.width < 290;

    const headerTitle = useMemo(() => {
      return activeSheetLabel ? `Page ${currentPage} · ${activeSheetLabel}` : `Page ${currentPage}`;
    }, [currentPage, activeSheetLabel]);

    const currentTopYNorm = useMemo(() => {
      const pageTop = getPageTopCss(stackMetrics, currentPage, viewState.zoom);
      const pageH = Math.max(1, stackMetrics.pageHeights[currentPage - 1] * viewState.zoom);
      const yNorm = clamp((viewState.scrollTop + 20 - pageTop) / pageH, 0, 1);
      return yNorm <= 0.01 ? undefined : yNorm;
    }, [stackMetrics, currentPage, viewState.zoom, viewState.scrollTop]);

    return (
      <OverlayPortal id={MODAL_ID} open={open}>
        {({ zIndex, bringToFront, isTopmost }) => {
          isTopmostRef.current = isTopmost;
          return (
            <div
              ref={panelRef}
              tabIndex={-1}
              data-link-preview-modal="true"
              data-overlay-floating="true"
              onPointerDownCapture={bringToFront}
              style={{
                top: activeBounds.y,
                left: activeBounds.x,
                width: activeBounds.width,
                ...(isMinimized ? {} : { height: activeBounds.height }),
                zIndex,
              }}
              className="fixed flex flex-col select-none pointer-events-auto focus:outline-none"
            >
              {/* Header Bar (36px) */}
              <div
                onPointerDown={handleHeaderPointerDown}
                onPointerMove={handleHeaderPointerMove}
                onPointerUp={handleHeaderPointerUp}
                onPointerCancel={handleHeaderPointerUp}
                title={isMaximized ? 'Link Preview (Maximized)' : 'Drag to move link preview window'}
                style={
                  isMaximized
                    ? { borderRadius: 0 }
                    : {
                        ...(flatCorners.tl ? { borderTopLeftRadius: 0 } : {}),
                        ...(flatCorners.tr ? { borderTopRightRadius: 0 } : {}),
                        ...(isMinimized && flatCorners.bl ? { borderBottomLeftRadius: 0 } : {}),
                        ...(isMinimized && flatCorners.br ? { borderBottomRightRadius: 0 } : {}),
                      }
                }
                className={`shrink-0 h-9 flex items-center justify-between gap-1.5 px-2 bg-slate-100 border border-slate-300 shadow-md ${
                  isMaximized ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'
                } ${isMinimized ? 'rounded-lg' : 'rounded-t-lg'}`}
              >
                {/* Left: Drag Handle + Preview Back + Prev/Next Page + Page Label */}
                <div className="flex items-center gap-1 min-w-0">
                  <GripHorizontal className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  {previewBackStack.length > 0 && (
                    <button
                      type="button"
                      onClick={handlePreviewBack}
                      title="Back to previous previewed link"
                      aria-label="Back in link preview"
                      className="p-0.5 bg-white border border-slate-300 rounded text-slate-700 hover:text-blue-700 hover:bg-blue-50 transition-colors shrink-0"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <div className="flex items-center bg-white border border-slate-300 rounded overflow-hidden shrink-0">
                    <button
                      type="button"
                      disabled={currentPage <= 1}
                      onClick={() => navigateToPageInPreview(Math.max(1, currentPage - 1))}
                      title="Previous page in preview"
                      aria-label="Previous page in preview"
                      className="p-0.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={currentPage >= safeNumPages}
                      onClick={() =>
                        navigateToPageInPreview(Math.min(safeNumPages, currentPage + 1))
                      }
                      title="Next page in preview"
                      aria-label="Next page in preview"
                      className="p-0.5 border-l border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <span
                    className="text-xs font-semibold text-slate-800 tracking-tight truncate ml-0.5"
                    title={headerTitle}
                  >
                    Page {currentPage}
                  </span>
                  {activeSheetLabel && (
                    <span className="text-[10px] font-medium text-slate-600 bg-slate-200/80 px-1 py-px rounded truncate max-w-[68px] shrink-0">
                      {activeSheetLabel}
                    </span>
                  )}
                  {isLoadingAnyVisible && (
                    <Loader2 className="w-3 h-3 text-blue-600 animate-spin shrink-0" />
                  )}
                </div>

                {/* Right: Zoom Dropdown + Jump Here + Pin + Minimize + Maximize + Close */}
                <div className="flex items-center gap-1 shrink-0">
                  {!isMinimized && !hideZoomGroup && (
                    <>
                      <div
                        ref={zoomWrapRef}
                        className="flex items-center bg-white border border-slate-300 rounded overflow-hidden"
                      >
                        {!hideZoomSteppers && (
                          <button
                            type="button"
                            onClick={() => applyButtonZoom(viewStateRef.current.zoom / 1.2)}
                            title="Zoom out"
                            aria-label="Zoom out preview"
                            className="p-1 text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                          >
                            <ZoomOut className="w-3 h-3" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            if (!zoomMenuOpen) {
                              const anchor = zoomWrapRef.current || e.currentTarget;
                              const r = anchor.getBoundingClientRect();
                              const menuWidth = 208;
                              const left = clamp(
                                Math.round(r.right - menuWidth),
                                8,
                                Math.max(8, window.innerWidth - menuWidth - 8)
                              );
                              const spaceBelow = window.innerHeight - r.bottom - 8;
                              const top =
                                spaceBelow >= 220 || r.top < 360
                                  ? Math.min(
                                      Math.round(r.bottom + 4),
                                      Math.max(8, window.innerHeight - 200)
                                    )
                                  : Math.max(8, Math.round(r.top - 360 - 4));
                              setZoomMenuPos({ top, left });
                              setCustomZoomDraft(String(zoomPercent));
                            }
                            setZoomMenuOpen((v) => !v);
                          }}
                          onDoubleClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setZoomMenuOpen(false);
                            applyFitMode('fit-width');
                          }}
                          title="Zoom & Fit Options (Double-click for Fit Width)"
                          aria-label="Preview Zoom & Fit Options"
                          aria-expanded={zoomMenuOpen}
                          aria-haspopup="menu"
                          className={`flex items-center gap-0.5 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                            hideZoomSteppers ? '' : 'border-x border-slate-200'
                          } transition-colors ${
                            zoomMenuOpen
                              ? 'bg-blue-50 text-blue-700'
                              : 'text-slate-700 hover:bg-slate-100'
                          }`}
                        >
                          <span className="font-mono tabular-nums">{zoomPercent}%</span>
                          <ChevronDown className="w-2.5 h-2.5 text-slate-400" />
                        </button>
                        {!hideZoomSteppers && (
                          <button
                            type="button"
                            onClick={() => applyButtonZoom(viewStateRef.current.zoom * 1.2)}
                            title="Zoom in"
                            aria-label="Zoom in preview"
                            className="p-1 text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                          >
                            <ZoomIn className="w-3 h-3" />
                          </button>
                        )}
                      </div>

                      <OverlayPortal id="link-preview-zoom-menu" open={zoomMenuOpen}>
                        {({ zIndex: menuZIndex, bringToFront: bringMenuToFront }) => (
                          <div
                            ref={zoomMenuRef}
                            data-link-preview-zoom-menu="true"
                            onPointerDownCapture={bringMenuToFront}
                            onPointerDown={(e) => e.stopPropagation()}
                            style={{
                              top: zoomMenuPos.top,
                              left: zoomMenuPos.left,
                              zIndex: menuZIndex,
                            }}
                            className="fixed w-52 max-h-[calc(100vh-16px)] overflow-y-auto bg-white border border-slate-200 rounded-md shadow-xl py-1 text-left text-xs text-slate-700 select-none pointer-events-auto"
                          >
                            <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                              Page Fit
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                applyFitMode('actual');
                                setZoomMenuOpen(false);
                              }}
                              className={`w-full px-2.5 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 ${
                                previewZoomMode === 'actual'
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
                                applyFitMode('fit-page');
                                setZoomMenuOpen(false);
                              }}
                              className={`w-full px-2.5 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 ${
                                previewZoomMode === 'fit-page'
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
                                applyFitMode('fit-width');
                                setZoomMenuOpen(false);
                              }}
                              className={`w-full px-2.5 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 ${
                                previewZoomMode === 'fit-width'
                                  ? 'bg-blue-50/70 text-blue-700 font-semibold'
                                  : ''
                              }`}
                            >
                              <MoveHorizontal className="w-3.5 h-3.5 shrink-0" />
                              <span>Fit Width</span>
                            </button>

                            <div className="my-1 border-t border-slate-100" />
                            <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                              Presets (up to 3200%)
                            </div>
                            <div className="grid grid-cols-2 gap-1 px-2 pb-1">
                              {ZOOM_PRESETS.map((pct) => (
                                <button
                                  key={pct}
                                  type="button"
                                  onClick={() => {
                                    applyButtonZoom(
                                      pct / 100,
                                      pct === 100 ? 'actual' : 'custom'
                                    );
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
                                    aria-label="Custom preview zoom percentage"
                                    value={customZoomDraft}
                                    onChange={(e) => setCustomZoomDraft(e.target.value)}
                                    onFocus={(e) => e.currentTarget.select()}
                                    onMouseDown={(e) => e.stopPropagation()}
                                    placeholder="100"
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
                        )}
                      </OverlayPortal>
                    </>
                  )}

                  {!isMinimized && (
                    <button
                      type="button"
                      onClick={() => onJumpToPage(currentPage, currentTopYNorm)}
                      title={`Jump main view to Page ${currentPage}`}
                      className="h-6 px-2 rounded bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-semibold inline-flex items-center gap-1 shadow-sm transition-colors"
                    >
                      <ArrowUpRight className="w-3 h-3 shrink-0" />
                      {!isCompactHeader && <span>Jump here</span>}
                    </button>
                  )}

                  {/* Pin / Unpin */}
                  <button
                    type="button"
                    onClick={() => setIsPinned((v) => !v)}
                    title={
                      isPinned
                        ? 'Pinned — stays open across viewport & ribbon clicks'
                        : 'Unpinned — closes when clicking main PDF viewport or ribbon'
                    }
                    aria-label={isPinned ? 'Unpin Link Preview modal' : 'Pin Link Preview modal'}
                    aria-pressed={isPinned}
                    className={`p-1 rounded border transition-colors ${
                      isPinned
                        ? 'bg-blue-600 text-white border-blue-600 hover:bg-blue-700'
                        : 'bg-white text-slate-500 border-slate-300 hover:text-slate-900 hover:bg-slate-50'
                    }`}
                  >
                    {isPinned ? (
                      <Pin className="w-3.5 h-3.5" />
                    ) : (
                      <PinOff className="w-3.5 h-3.5" />
                    )}
                  </button>

                  {/* Minimize / Restore */}
                  <button
                    type="button"
                    onClick={() => {
                      setIsMinimized((prev) => {
                        const nextMin = !prev;
                        if (nextMin && isMaximized) {
                          setIsMaximized(false);
                        }
                        return nextMin;
                      });
                    }}
                    title={isMinimized ? 'Restore Link Preview modal' : 'Minimize to title bar'}
                    aria-label={
                      isMinimized ? 'Restore Link Preview modal' : 'Minimize Link Preview modal'
                    }
                    aria-pressed={isMinimized}
                    className={`p-1 rounded transition-colors ${
                      isMinimized
                        ? 'bg-slate-200/90 text-slate-900 hover:bg-slate-300/80'
                        : 'text-slate-500 hover:text-slate-900 hover:bg-slate-200/80'
                    }`}
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>

                  {/* Maximize / Restore */}
                  <button
                    type="button"
                    onClick={handleToggleMaximize}
                    title={
                      isMaximized
                        ? 'Restore previous size and position'
                        : 'Maximize below top tab bar'
                    }
                    aria-label={
                      isMaximized ? 'Restore Link Preview modal size' : 'Maximize Link Preview modal'
                    }
                    aria-pressed={isMaximized}
                    className={`p-1 rounded transition-colors ${
                      isMaximized
                        ? 'bg-slate-200/90 text-slate-900 hover:bg-slate-300/80'
                        : 'text-slate-500 hover:text-slate-900 hover:bg-slate-200/80'
                    }`}
                  >
                    {isMaximized ? (
                      <Minimize2 className="w-3.5 h-3.5" />
                    ) : (
                      <Maximize2 className="w-3.5 h-3.5" />
                    )}
                  </button>

                  {/* Close */}
                  <button
                    type="button"
                    onClick={onClose}
                    title="Close link preview (Esc)"
                    aria-label="Close link preview"
                    className="p-1 rounded text-slate-500 hover:text-slate-900 hover:bg-slate-200/80 transition-colors"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Virtualized Continuous Multi-Page Viewport Body */}
              {!isMinimized && (
                <div
                  ref={hostRef}
                  onPointerEnter={handleHostPointerEnter}
                  onPointerLeave={handleHostPointerLeave}
                  onPointerDown={handleHostPointerDown}
                  onPointerMove={handleHostPointerMove}
                  onPointerUp={handleHostPointerUp}
                  onPointerCancel={handleHostPointerUp}
                  style={
                    isMaximized
                      ? { borderRadius: 0 }
                      : {
                          ...(flatCorners.bl ? { borderBottomLeftRadius: 0 } : {}),
                          ...(flatCorners.br ? { borderBottomRightRadius: 0 } : {}),
                        }
                  }
                  className={`relative flex-1 min-h-0 overflow-hidden bg-slate-200/90 border-x border-b border-slate-300 rounded-b-lg shadow-xl ${
                    isPanning ? 'cursor-grabbing' : 'cursor-grab'
                  }`}
                >
                  {visiblePages.map((pNum) => {
                    const pW = stackMetrics.pageWidths[pNum - 1];
                    const pH = stackMetrics.pageHeights[pNum - 1];
                    const renderedW = Math.max(1, pW * viewState.zoom);
                    const renderedH = Math.max(1, pH * viewState.zoom);
                    const pageLeftPx =
                      hostSize.w * 0.5 - viewState.centerPtX * viewState.zoom - renderedW * 0.5;
                    const pageTopPx =
                      getPageTopCss(stackMetrics, pNum, viewState.zoom) - viewState.scrollTop;

                    return (
                      <LinkPreviewPageItem
                        key={`${effectiveDocKey}:${docRevision}:${pNum}`}
                        open={open}
                        isMinimized={isMinimized}
                        docKey={effectiveDocKey}
                        tabId={tabId}
                        docRevision={docRevision}
                        pageNum={pNum}
                        pageW={pW}
                        pageH={pH}
                        pageLeftPx={pageLeftPx}
                        pageTopPx={pageTopPx}
                        renderedW={renderedW}
                        renderedH={renderedH}
                        zoom={viewState.zoom}
                        hostW={hostSize.w}
                        hostH={hostSize.h}
                        isPanning={isPanning}
                        isResizing={isResizing}
                        activeInspectCssScale={activeInspectCssScale}
                        isBlueprintMode={isBlueprintMode}
                        sheetMetaMap={sheetMetaMap}
                        storedCacheKeysRef={storedCacheKeysRef}
                        onLoadingChange={handleLoadingChange}
                        onResolvedDim={handleResolvedDim}
                        onNavigateNestedLink={handleNavigateNestedLink}
                        onClearHoverTrigger={clearHoverTrigger}
                      />
                    );
                  })}

                  {/* Subtle Page Count Badge */}
                  <div className="pointer-events-none absolute bottom-2 left-2 px-1.5 py-0.5 rounded bg-slate-900/65 text-white text-[10px] font-medium tabular-nums">
                    {currentPage} / {safeNumPages}
                  </div>

                  {/* Non-destructive Blank-Page Notice Pill */}
                  {blankPageNotice &&
                    !isBlueprintMode &&
                    tabId === blankPageNotice.tabId &&
                    docRevision === blankPageNotice.revision &&
                    currentPage === blankPageNotice.pageNumber && (
                      <div className="pointer-events-none absolute top-2.5 left-0 right-0 z-30 flex justify-center px-2">
                        <div
                          role="status"
                          aria-live="polite"
                          onPointerDown={(e) => e.stopPropagation()}
                          onMouseDown={(e) => e.stopPropagation()}
                          className="pointer-events-auto inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-full bg-slate-900/92 text-white text-xs shadow-lg border border-slate-700/80 select-none max-w-full"
                        >
                          <span className="text-slate-200 font-medium whitespace-nowrap">
                            Blank page ·
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              const nextPage = blankPageNotice.nextPageNumber;
                              dismissBlankPageNotice();
                              navigateToPageInPreview(nextPage);
                            }}
                            className="px-2 py-0.5 rounded-full bg-blue-600 hover:bg-blue-500 text-white font-semibold transition-colors cursor-pointer whitespace-nowrap"
                          >
                            {hostSize.w < 320
                              ? `Next (p${blankPageNotice.nextPageNumber}) →`
                              : `Next (Page ${blankPageNotice.nextPageNumber}) →`}
                          </button>
                          <button
                            type="button"
                            onClick={handleUserDismissBlankPageNotice}
                            title="Dismiss blank page notice"
                            aria-label="Dismiss blank page notice"
                            className="p-0.5 rounded-full text-slate-300 hover:text-white hover:bg-slate-700/80 transition-colors cursor-pointer shrink-0"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    )}
                </div>
              )}

              {/* 8-Direction Resize Handles (hidden when minimized or maximized) */}
              {!isMinimized && !isMaximized && (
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
              {!isMaximized && touchingEdges.top && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute top-0 left-0 right-0 h-[1.5px] bg-blue-500/60 z-30"
                />
              )}
              {!isMaximized && touchingEdges.bottom && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute bottom-0 left-0 right-0 h-[1.5px] bg-blue-500/60 z-30"
                />
              )}
              {!isMaximized && touchingEdges.left && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute top-0 bottom-0 left-0 w-[1.5px] bg-blue-500/60 z-30"
                />
              )}
              {!isMaximized && touchingEdges.right && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute top-0 bottom-0 right-0 w-[1.5px] bg-blue-500/60 z-30"
                />
              )}
            </div>
          );
        }}
      </OverlayPortal>
    );
  }
);

LinkPreviewModal.displayName = 'LinkPreviewModal';
