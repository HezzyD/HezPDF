import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RenderTask } from 'pdfjs-dist';
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  GripHorizontal,
  Loader2,
  Maximize2,
  MoveHorizontal,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { PageDimension } from '../types/pdf';
import { getDesktopBridge } from '../utils/desktopBridge';
import { pageRenderCache } from '../utils/pageRenderCache';
import { ensurePdfJsDoc, isDesktopPdfiumActiveForDoc } from '../utils/pdfJsLazyLoader';
import { getViewportAndRibbonBounds, loadUiSnapSettings } from '../utils/uiSnapRegistry';
import { OverlayPortal } from '../utils/uiStacking';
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

type ResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export interface LinkPreviewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface PreviewViewState {
  zoom: number;
  normCenterX: number;
  normCenterY: number;
}

interface HiResRegionMeta {
  pageKey: string;
  scale: number;
  normX: number;
  normY: number;
  normW: number;
  normH: number;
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
  viewportRef: React.RefObject<HTMLDivElement | null>;
  onChangePage: (pageNumber: number) => void;
  onJumpToPage: (pageNumber: number, targetYNorm?: number) => void;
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
  const vpRect = getPdfViewportRect(viewportRef);
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const maxW = Math.max(MIN_MODAL_WIDTH, vw - 16);
  const maxH = Math.max(MIN_MODAL_HEIGHT, vh - vpRect.top);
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

function clampViewToHost(
  view: PreviewViewState,
  pageW: number,
  pageH: number,
  hostW: number,
  hostH: number
): PreviewViewState {
  const zoom = clamp(view.zoom, MIN_ZOOM, MAX_ZOOM);
  const renderedW = Math.max(1, pageW * zoom);
  const renderedH = Math.max(1, pageH * zoom);

  let normCenterX = 0.5;
  if (renderedW > hostW - 24) {
    const minVisX = Math.min(48, renderedW, hostW);
    const minNormX = (minVisX - hostW * 0.5) / renderedW;
    const maxNormX = (hostW * 0.5 + renderedW - minVisX) / renderedW;
    normCenterX = clamp(view.normCenterX, minNormX, maxNormX);
  }

  let normCenterY = 0.5;
  if (renderedH > hostH - 24) {
    const minVisY = Math.min(48, renderedH, hostH);
    const minNormY = (minVisY - hostH * 0.5) / renderedH;
    const maxNormY = (hostH * 0.5 + renderedH - minVisY) / renderedH;
    normCenterY = clamp(view.normCenterY, minNormY, maxNormY);
  }

  return { zoom, normCenterX, normCenterY };
}

function computeFramedView(params: {
  pageW: number;
  pageH: number;
  hostW: number;
  hostH: number;
  mode: 'fit-width' | 'fit-page';
  targetYNorm?: number;
}): PreviewViewState {
  const { pageW, pageH, hostW, hostH, mode, targetYNorm } = params;
  const safeW = Math.max(1, pageW);
  const safeH = Math.max(1, pageH);
  const padX = 24;
  const padY = 24;
  const fitWidthZoom = clamp(Math.max(80, hostW - padX) / safeW, MIN_ZOOM, MAX_ZOOM);
  const fitPageZoom = clamp(
    Math.min(Math.max(80, hostW - padX) / safeW, Math.max(80, hostH - padY) / safeH),
    MIN_ZOOM,
    MAX_ZOOM
  );
  const zoom = mode === 'fit-page' ? fitPageZoom : fitWidthZoom;
  const renderedH = Math.max(1, safeH * zoom);

  let normCenterY = 0.5;
  if (renderedH > hostH - 24) {
    const minTopNormY = (hostH * 0.5 - 12) / renderedH;
    const maxBottomNormY = 1 - (hostH * 0.5 - 12) / renderedH;
    const hasTargetY =
      typeof targetYNorm === 'number' &&
      Number.isFinite(targetYNorm) &&
      targetYNorm >= 0 &&
      targetYNorm <= 1;
    if (hasTargetY) {
      // Position targetYNorm ~20px below the top of the preview viewport, clamped to page bounds
      const desiredCenterY = targetYNorm + (hostH * 0.5 - 20) / renderedH;
      normCenterY = clamp(desiredCenterY, minTopNormY, maxBottomNormY);
    } else {
      normCenterY = minTopNormY;
    }
  }

  return {
    zoom,
    normCenterX: 0.5,
    normCenterY,
  };
}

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
    viewportRef,
    onChangePage,
    onJumpToPage,
    onClose,
  }) => {
    const effectiveDocKey = docKey || tabId || 'default';
    const safeNumPages = Math.max(1, numPages || 1);
    const safePage = clamp(Math.round(targetPage || 1), 1, safeNumPages);

    const panelRef = useRef<HTMLDivElement | null>(null);
    const hostRef = useRef<HTMLDivElement | null>(null);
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
    const isTopmostRef = useRef<boolean>(true);
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;

    const [bounds, setBounds] = useState<LinkPreviewBounds>(() =>
      loadPersistedBounds(viewportRef)
    );
    const boundsRef = useRef<LinkPreviewBounds>(bounds);
    boundsRef.current = bounds;

    // Re-load and clamp persisted bounds whenever the modal opens
    const prevOpenRef = useRef<boolean>(false);
    useLayoutEffect(() => {
      if (open && !prevOpenRef.current) {
        const next = loadPersistedBounds(viewportRef);
        boundsRef.current = next;
        setBounds(next);
      }
      prevOpenRef.current = open;
    }, [open, viewportRef]);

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

    // Escape closes only when this floating panel is topmost
    useEffect(() => {
      if (!open) return;
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape' && isTopmostRef.current) {
          e.preventDefault();
          e.stopPropagation();
          onCloseRef.current();
        }
      };
      document.addEventListener('keydown', handleKeyDown, true);
      return () => {
        document.removeEventListener('keydown', handleKeyDown, true);
      };
    }, [open]);

    const [dragPreviewPos, setDragPreviewPos] = useState<{ x: number; y: number } | null>(null);
    const latestDragPosRef = useRef<{ x: number; y: number } | null>(null);
    const [resizePreview, setResizePreview] = useState<LinkPreviewBounds | null>(null);
    const [isResizing, setIsResizing] = useState(false);

    const activeBounds: LinkPreviewBounds =
      resizePreview ??
      (dragPreviewPos ? { ...bounds, x: dragPreviewPos.x, y: dragPreviewPos.y } : bounds);

    const [hostSize, setHostSize] = useState<{ w: number; h: number }>(() => ({
      w: Math.max(120, activeBounds.width - 2),
      h: Math.max(120, activeBounds.height - HEADER_HEIGHT_PX - 2),
    }));
    const hostSizeRef = useRef(hostSize);
    hostSizeRef.current = hostSize;

    const knownDim = pageDimensions[safePage] ?? pageDimensions[1] ?? { width: 612, height: 792 };
    const [resolvedPageDim, setResolvedPageDim] = useState<{ width: number; height: number }>({
      width: Math.max(1, knownDim.width),
      height: Math.max(1, knownDim.height),
    });
    useEffect(() => {
      setResolvedPageDim({
        width: Math.max(1, knownDim.width),
        height: Math.max(1, knownDim.height),
      });
    }, [knownDim.width, knownDim.height, safePage, effectiveDocKey, docRevision]);

    const resolvedPageDimRef = useRef(resolvedPageDim);
    resolvedPageDimRef.current = resolvedPageDim;

    const [viewState, setViewState] = useState<PreviewViewState>(() =>
      computeFramedView({
        pageW: Math.max(1, knownDim.width),
        pageH: Math.max(1, knownDim.height),
        hostW: Math.max(120, activeBounds.width - 2),
        hostH: Math.max(120, activeBounds.height - HEADER_HEIGHT_PX - 2),
        mode: 'fit-width',
        targetYNorm,
      })
    );
    const viewStateRef = useRef<PreviewViewState>(viewState);
    viewStateRef.current = viewState;

    const [isLoadingPage, setIsLoadingPage] = useState<boolean>(false);
    const [isPanning, setIsPanning] = useState<boolean>(false);
    const [hiResRegion, setHiResRegion] = useState<HiResRegionMeta | null>(null);
    const hiResRegionRef = useRef<HiResRegionMeta | null>(null);

    // Observe canvas host size
    useEffect(() => {
      if (!open) return;
      const el = hostRef.current;
      if (!el) return;
      const measure = () => {
        const r = el.getBoundingClientRect();
        const nextW = Math.max(1, Math.round(r.width));
        const nextH = Math.max(1, Math.round(r.height));
        if (nextW !== hostSizeRef.current.w || nextH !== hostSizeRef.current.h) {
          hostSizeRef.current = { w: nextW, h: nextH };
          setHostSize({ w: nextW, h: nextH });
        }
      };
      measure();
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }, [open]);

    // Reframe when opening, switching target page, or receiving a new targetYNorm
    useLayoutEffect(() => {
      if (!open) return;
      const dim = pageDimensions[safePage] ?? pageDimensions[1] ?? { width: 612, height: 792 };
      const curHostW = Math.max(120, hostRef.current?.clientWidth || boundsRef.current.width - 2);
      const curHostH = Math.max(
        120,
        hostRef.current?.clientHeight || boundsRef.current.height - HEADER_HEIGHT_PX - 2
      );
      const framed = computeFramedView({
        pageW: Math.max(1, dim.width),
        pageH: Math.max(1, dim.height),
        hostW: curHostW,
        hostH: curHostH,
        mode: 'fit-width',
        targetYNorm,
      });
      viewStateRef.current = framed;
      setViewState(framed);
      hiResRegionRef.current = null;
      setHiResRegion(null);
      hiResBackingCanvasRef.current = null;
    }, [open, safePage, targetYNorm, effectiveDocKey, docRevision, pageDimensions]);

    // UI panel edge snapping (persistAnchor: false — we persist under LINK_PREVIEW_BOUNDS_STORAGE_KEY)
    const {
      touchingEdges,
      flatCorners,
      beginDrag,
      applyDrag,
      endDrag,
      commitCurrentAnchor,
    } = useUiPanelSnap({
      id: MODAL_ID,
      enabled: open,
      panelRef,
      isModalWithBackdrop: false,
      persistAnchor: false,
      defaultSize: {
        width: activeBounds.width,
        height: activeBounds.height,
      },
      position: { x: activeBounds.x, y: activeBounds.y },
      onPositionChange: (pos, source) => {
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
      endDrag(committedPos ?? undefined);
      if (committedPos) {
        const cur = boundsRef.current;
        const next = clampBoundsToViewport(
          { ...cur, x: committedPos.x, y: committedPos.y },
          viewportRef
        );
        boundsRef.current = next;
        setBounds(next);
        savePersistedBounds(next);
      }
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    };

    // 8-way edge & corner resize tracking with viewport/ribbon edge snap + localStorage commit
    const resizeDragRef = useRef<{
      dir: ResizeDir;
      pointerId: number;
      startX: number;
      startY: number;
      orig: LinkPreviewBounds;
      origHostW: number;
      origHostH: number;
      origPageScreenX: number;
      origPageScreenY: number;
      renderedPageW: number;
      renderedPageH: number;
      zoom: number;
    } | null>(null);
    const latestResizeRef = useRef<LinkPreviewBounds | null>(null);

    useEffect(() => {
      if (!isResizing) return;

      const applyLockedScreenCenterForBounds = (
        d: NonNullable<typeof resizeDragRef.current>,
        nextBounds: LinkPreviewBounds
      ) => {
        const nextHostW = Math.max(1, d.origHostW + (nextBounds.width - d.orig.width));
        const nextHostH = Math.max(1, d.origHostH + (nextBounds.height - d.orig.height));
        const renderedW = Math.max(1, d.renderedPageW);
        const renderedH = Math.max(1, d.renderedPageH);

        const rawNormX = (nextBounds.x + nextHostW * 0.5 - d.origPageScreenX) / renderedW;
        const rawNormY =
          (nextBounds.y + HEADER_HEIGHT_PX + nextHostH * 0.5 - d.origPageScreenY) / renderedH;

        const nextView = clampViewToHost(
          {
            zoom: d.zoom,
            normCenterX: rawNormX,
            normCenterY: rawNormY,
          },
          renderedW / Math.max(0.001, d.zoom),
          renderedH / Math.max(0.001, d.zoom),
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

        if (d.dir.includes('e')) {
          right = clamp(d.orig.x + d.orig.width + dx, left + MIN_MODAL_WIDTH, vw);
          if (snapRadius > 0) {
            if (Math.abs(right - vpRect.right) <= snapRadius) right = vpRect.right;
            else if (Math.abs(right - vw) <= snapRadius) right = vw;
          }
        } else if (d.dir.includes('w')) {
          left = clamp(d.orig.x + dx, 0, right - MIN_MODAL_WIDTH);
          if (snapRadius > 0) {
            if (Math.abs(left - vpRect.left) <= snapRadius) left = vpRect.left;
            else if (Math.abs(left) <= snapRadius) left = 0;
          }
        }

        if (d.dir.includes('s')) {
          bottom = clamp(d.orig.y + d.orig.height + dy, top + MIN_MODAL_HEIGHT, vh);
          if (snapRadius > 0) {
            if (Math.abs(bottom - vpRect.bottom) <= snapRadius) bottom = vpRect.bottom;
            else if (Math.abs(bottom - vh) <= snapRadius) bottom = vh;
          }
        } else if (d.dir.includes('n')) {
          top = clamp(d.orig.y + dy, 0, bottom - MIN_MODAL_HEIGHT);
          if (snapRadius > 0) {
            if (Math.abs(top - vpRect.top) <= snapRadius) top = vpRect.top;
            else if (Math.abs(top - ribbonBottom) <= snapRadius) top = ribbonBottom;
            else if (Math.abs(top) <= snapRadius) top = 0;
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
        applyLockedScreenCenterForBounds(d, next);
      };

      const handleResizeEnd = (e: PointerEvent) => {
        const d = resizeDragRef.current;
        if (!d || e.pointerId !== d.pointerId) return;
        resizeDragRef.current = null;
        const committed = latestResizeRef.current;
        latestResizeRef.current = null;
        setResizePreview(null);
        setIsResizing(false);
        if (committed) {
          const clamped = clampBoundsToViewport(committed, viewportRef);
          applyLockedScreenCenterForBounds(d, clamped);
          boundsRef.current = clamped;
          setBounds(clamped);
          savePersistedBounds(clamped);
          commitCurrentAnchor({
            x: clamped.x,
            y: clamped.y,
            width: clamped.width,
            height: clamped.height,
          });
        }
      };

      window.addEventListener('pointermove', handleResizeMove);
      window.addEventListener('pointerup', handleResizeEnd);
      window.addEventListener('pointercancel', handleResizeEnd);
      return () => {
        window.removeEventListener('pointermove', handleResizeMove);
        window.removeEventListener('pointerup', handleResizeEnd);
        window.removeEventListener('pointercancel', handleResizeEnd);
      };
    }, [isResizing, viewportRef, commitCurrentAnchor]);

    const startResize = (dir: ResizeDir) => (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const orig = { ...activeBounds };
      const curView = viewStateRef.current;
      const origHostW = Math.max(1, hostSizeRef.current.w);
      const origHostH = Math.max(1, hostSizeRef.current.h);
      const renderedPageW = Math.max(1, resolvedPageDimRef.current.width * curView.zoom);
      const renderedPageH = Math.max(1, resolvedPageDimRef.current.height * curView.zoom);
      const origPageScreenX = orig.x + origHostW * 0.5 - curView.normCenterX * renderedPageW;
      const origPageScreenY =
        orig.y + HEADER_HEIGHT_PX + origHostH * 0.5 - curView.normCenterY * renderedPageH;

      resizeDragRef.current = {
        dir,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        orig,
        origHostW,
        origHostH,
        origPageScreenX,
        origPageScreenY,
        renderedPageW,
        renderedPageH,
        zoom: curView.zoom,
      };
      latestResizeRef.current = orig;
      setIsResizing(true);
    };

    // Paint base backing canvas onto display canvas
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

    // Paint clipped hi-res overlay canvas from backing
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

    useEffect(() => {
      if (hiResRegion) {
        paintHiResCanvasFromBacking();
      }
    }, [hiResRegion, paintHiResCanvasFromBacking]);

    // Render base page via PDFium (keeping PDF.js dormant on desktop), falling back to PDF.js only if unavailable
    useEffect(() => {
      if (!open) return;

      const reqId = ++requestIdRef.current;
      const pageKey = `${effectiveDocKey}:${docRevision}:${safePage}`;
      const isCancelled = () => requestIdRef.current !== reqId;

      if (activePdfRenderTaskRef.current) {
        try {
          activePdfRenderTaskRef.current.cancel();
        } catch {
          // ignore
        }
        activePdfRenderTaskRef.current = null;
      }

      const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
      const dim = pageDimensions[safePage] ?? pageDimensions[1] ?? { width: 612, height: 792 };
      const pageW = Math.max(1, dim.width);
      const pageH = Math.max(1, dim.height);
      const curHostW = Math.max(160, hostSizeRef.current.w);
      const fitWidthZoom = clamp((curHostW - 24) / pageW, MIN_ZOOM, MAX_ZOOM);
      let targetBackingScale = clamp(Math.max(fitWidthZoom, 1.0) * dpr, 0.5, 4.0);
      const maxEdge = Math.max(pageW, pageH) * targetBackingScale;
      if (maxEdge > 2400) {
        targetBackingScale *= 2400 / maxEdge;
      }

      // 1. Instant paint from shared L1 cache if an entry is already available
      const cachedEntry = pageRenderCache.getL1EntryAtLeastScale(
        effectiveDocKey,
        docRevision,
        safePage,
        targetBackingScale * 0.85,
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
          setIsLoadingPage(false);
          return;
        }
      }

      const run = async () => {
        setIsLoadingPage(true);
        const widthPx = Math.max(1, Math.round(pageW * targetBackingScale));
        const heightPx = Math.max(1, Math.round(pageH * targetBackingScale));

        // 2. Desktop PDFium fast path (never wakes PDF.js or hydrates pdfBytes)
        if (
          (isDesktopPdfiumActiveForDoc(effectiveDocKey) ||
            pageRenderCache.isPdfiumDocRegistered(effectiveDocKey, docRevision)) &&
          pageRenderCache.isPdfiumAvailable() &&
          Boolean(getDesktopBridge()?.renderPageRgba)
        ) {
          try {
            let activeRev = pageRenderCache.getPdfiumDocRevision(effectiveDocKey, docRevision);
            const registered =
              pageRenderCache.isPdfiumDocRegistered(effectiveDocKey, activeRev) ||
              (await pageRenderCache.waitForPdfiumDocRegistered(effectiveDocKey, activeRev));
            if (registered && !isCancelled()) {
              activeRev = pageRenderCache.getPdfiumDocRevision(effectiveDocKey, docRevision);
              const bmp = await pageRenderCache.renderPageToImageBitmapViaPdfium({
                docKey: effectiveDocKey,
                revision: activeRev,
                pageIndex: safePage - 1,
                widthPx,
                heightPx,
                tier: 'fg',
              });
              pageRenderCache.recordPdfiumRender();
              try {
                if (isCancelled()) return;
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
              } finally {
                try {
                  bmp.close();
                } catch {
                  // ignore
                }
              }
              if (!isCancelled()) setIsLoadingPage(false);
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
          if (!doc || isCancelled() || safePage < 1 || safePage > doc.numPages) {
            if (!isCancelled()) setIsLoadingPage(false);
            return;
          }
          const page = await doc.getPage(safePage);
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
            setResolvedPageDim({ width: actualW, height: actualH });
          }

          backingCanvasRef.current = offscreen;
          renderedBackingScaleRef.current = targetBackingScale;
          renderedPageKeyRef.current = pageKey;
          paintDisplayCanvasFromBacking();
        } finally {
          if (!isCancelled()) setIsLoadingPage(false);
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
    }, [open, effectiveDocKey, tabId, docRevision, safePage, pageDimensions, paintDisplayCanvasFromBacking]);

    // Clipped hi-res region tile when zoomed in past the base bitmap
    useEffect(() => {
      if (!open || isResizing || isPanning) return;
      const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
      const neededScale = viewState.zoom * dpr;
      const pageKey = `${effectiveDocKey}:${docRevision}:${safePage}`;

      if (
        renderedPageKeyRef.current !== pageKey ||
        neededScale <= renderedBackingScaleRef.current * 1.18
      ) {
        if (hiResRegionRef.current) {
          hiResRegionRef.current = null;
          setHiResRegion(null);
          hiResBackingCanvasRef.current = null;
        }
        return;
      }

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

        const pageW = Math.max(1, resolvedPageDimRef.current.width);
        const pageH = Math.max(1, resolvedPageDimRef.current.height);
        const curHostW = Math.max(1, hostSizeRef.current.w);
        const curHostH = Math.max(1, hostSizeRef.current.h);
        const curView = viewStateRef.current;

        const renderedW = Math.max(1, pageW * curView.zoom);
        const renderedH = Math.max(1, pageH * curView.zoom);
        const pageLeft = curHostW * 0.5 - curView.normCenterX * renderedW;
        const pageTop = curHostH * 0.5 - curView.normCenterY * renderedH;

        const overscanCss = Math.min(
          100,
          Math.max(40, Math.round(Math.max(curHostW, curHostH) * 0.12))
        );
        const nX0 = clamp((-pageLeft - overscanCss) / renderedW, 0, 1);
        const nY0 = clamp((-pageTop - overscanCss) / renderedH, 0, 1);
        const nX1 = clamp((curHostW - pageLeft + overscanCss) / renderedW, 0, 1);
        const nY1 = clamp((curHostH - pageTop + overscanCss) / renderedH, 0, 1);
        if (nX1 - nX0 < 0.0005 || nY1 - nY0 < 0.0005) return;

        let targetScale = curView.zoom * dpr;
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
            (isDesktopPdfiumActiveForDoc(effectiveDocKey) ||
              pageRenderCache.isPdfiumDocRegistered(effectiveDocKey, docRevision)) &&
            pageRenderCache.isPdfiumAvailable() &&
            Boolean(getDesktopBridge()?.renderPageRgba)
          ) {
            try {
              let activeRev = pageRenderCache.getPdfiumDocRevision(effectiveDocKey, docRevision);
              const registered =
                pageRenderCache.isPdfiumDocRegistered(effectiveDocKey, activeRev) ||
                (await pageRenderCache.waitForPdfiumDocRegistered(effectiveDocKey, activeRev));
              if (registered && !isCancelled()) {
                activeRev = pageRenderCache.getPdfiumDocRevision(effectiveDocKey, docRevision);
                const bmp = await pageRenderCache.renderPageToImageBitmapViaPdfium({
                  docKey: effectiveDocKey,
                  revision: activeRev,
                  pageIndex: safePage - 1,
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
            if (!doc || isCancelled() || safePage < 1 || safePage > doc.numPages) return;
            const page = await doc.getPage(safePage);
            if (isCancelled()) return;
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
            await task.promise;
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
      isResizing,
      isPanning,
      viewState.zoom,
      viewState.normCenterX,
      viewState.normCenterY,
      hostSize.w,
      hostSize.h,
      effectiveDocKey,
      tabId,
      docRevision,
      safePage,
      paintHiResCanvasFromBacking,
    ]);

    // Cursor-anchored wheel zoom on the preview host
    useEffect(() => {
      if (!open) return;
      const host = hostRef.current;
      if (!host) return;
      const handleWheel = (e: WheelEvent) => {
        e.preventDefault();
        e.stopPropagation();
        const cur = viewStateRef.current;
        const nextZoom = computeWheelZoomScale(cur.zoom, e.deltaY, MIN_ZOOM, MAX_ZOOM);
        if (Math.abs(nextZoom - cur.zoom) < 0.0005) return;

        const r = host.getBoundingClientRect();
        const cursorOffsetX = e.clientX - (r.left + r.width * 0.5);
        const cursorOffsetY = e.clientY - (r.top + r.height * 0.5);
        const anchored = computeCursorAnchoredNormalizedView({
          curZoom: cur.zoom,
          nextZoom,
          curNormCenterX: cur.normCenterX,
          curNormCenterY: cur.normCenterY,
          pageWidth: resolvedPageDimRef.current.width,
          pageHeight: resolvedPageDimRef.current.height,
          cursorOffsetX,
          cursorOffsetY,
        });
        const clamped = clampViewToHost(
          anchored,
          resolvedPageDimRef.current.width,
          resolvedPageDimRef.current.height,
          hostSizeRef.current.w,
          hostSizeRef.current.h
        );
        viewStateRef.current = clamped;
        setViewState(clamped);
      };
      host.addEventListener('wheel', handleWheel, { passive: false });
      return () => host.removeEventListener('wheel', handleWheel);
    }, [open]);

    // Drag-pan inside preview viewport
    const panDragRef = useRef<{
      pointerId: number;
      startX: number;
      startY: number;
      origNormX: number;
      origNormY: number;
      renderedW: number;
      renderedH: number;
    } | null>(null);

    const handleHostPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      const cur = viewStateRef.current;
      panDragRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        origNormX: cur.normCenterX,
        origNormY: cur.normCenterY,
        renderedW: Math.max(1, resolvedPageDimRef.current.width * cur.zoom),
        renderedH: Math.max(1, resolvedPageDimRef.current.height * cur.zoom),
      };
      setIsPanning(true);
    };

    const handleHostPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      const p = panDragRef.current;
      if (!p || e.pointerId !== p.pointerId) return;
      const dx = e.clientX - p.startX;
      const dy = e.clientY - p.startY;
      const next = clampViewToHost(
        {
          zoom: viewStateRef.current.zoom,
          normCenterX: p.origNormX - dx / p.renderedW,
          normCenterY: p.origNormY - dy / p.renderedH,
        },
        resolvedPageDimRef.current.width,
        resolvedPageDimRef.current.height,
        hostSizeRef.current.w,
        hostSizeRef.current.h
      );
      viewStateRef.current = next;
      setViewState(next);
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

    const applyFitMode = useCallback(
      (mode: 'fit-width' | 'fit-page') => {
        const framed = computeFramedView({
          pageW: resolvedPageDimRef.current.width,
          pageH: resolvedPageDimRef.current.height,
          hostW: Math.max(120, hostSizeRef.current.w),
          hostH: Math.max(120, hostSizeRef.current.h),
          mode,
          targetYNorm: mode === 'fit-width' ? targetYNorm : undefined,
        });
        viewStateRef.current = framed;
        setViewState(framed);
      },
      [targetYNorm]
    );

    const applyZoomStep = useCallback((factor: number) => {
      const cur = viewStateRef.current;
      const nextZoom = clamp(Number((cur.zoom * factor).toFixed(3)), MIN_ZOOM, MAX_ZOOM);
      const clamped = clampViewToHost(
        { ...cur, zoom: nextZoom },
        resolvedPageDimRef.current.width,
        resolvedPageDimRef.current.height,
        hostSizeRef.current.w,
        hostSizeRef.current.h
      );
      viewStateRef.current = clamped;
      setViewState(clamped);
    }, []);

    const renderedPageW = resolvedPageDim.width * viewState.zoom;
    const renderedPageH = resolvedPageDim.height * viewState.zoom;
    const pageLeftPx = hostSize.w * 0.5 - viewState.normCenterX * renderedPageW;
    const pageTopPx = hostSize.h * 0.5 - viewState.normCenterY * renderedPageH;
    const zoomPercent = Math.round(viewState.zoom * 100);
    const currentPageKey = `${effectiveDocKey}:${docRevision}:${safePage}`;
    const showHiResOverlay = Boolean(hiResRegion && hiResRegion.pageKey === currentPageKey);
    const isCompactHeader = activeBounds.width < 390;

    const headerTitle = useMemo(() => {
      return sheetLabel ? `Page ${safePage} · ${sheetLabel}` : `Page ${safePage}`;
    }, [safePage, sheetLabel]);

    return (
      <OverlayPortal id={MODAL_ID} open={open}>
        {({ zIndex, bringToFront, isTopmost }) => {
          isTopmostRef.current = isTopmost;
          return (
            <div
              ref={panelRef}
              data-link-preview-modal="true"
              data-overlay-floating="true"
              onPointerDownCapture={bringToFront}
              style={{
                top: activeBounds.y,
                left: activeBounds.x,
                width: activeBounds.width,
                height: activeBounds.height,
                zIndex,
              }}
              className="fixed flex flex-col select-none pointer-events-auto"
            >
              {/* Header Bar (36px) */}
              <div
                onPointerDown={handleHeaderPointerDown}
                onPointerMove={handleHeaderPointerMove}
                onPointerUp={handleHeaderPointerUp}
                onPointerCancel={handleHeaderPointerUp}
                title="Drag to move link preview window"
                style={{
                  ...(flatCorners.tl ? { borderTopLeftRadius: 0 } : {}),
                  ...(flatCorners.tr ? { borderTopRightRadius: 0 } : {}),
                }}
                className="shrink-0 h-9 flex items-center justify-between gap-1.5 px-2 bg-slate-100 border border-slate-300 rounded-t-lg shadow-md cursor-grab active:cursor-grabbing"
              >
                {/* Left: Drag Handle + Prev/Next Page + Page Label */}
                <div className="flex items-center gap-1 min-w-0">
                  <GripHorizontal className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <div className="flex items-center bg-white border border-slate-300 rounded overflow-hidden shrink-0">
                    <button
                      type="button"
                      disabled={safePage <= 1}
                      onClick={() => onChangePage(Math.max(1, safePage - 1))}
                      title="Previous page in preview"
                      aria-label="Previous page in preview"
                      className="p-0.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={safePage >= safeNumPages}
                      onClick={() => onChangePage(Math.min(safeNumPages, safePage + 1))}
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
                    Page {safePage}
                  </span>
                  {sheetLabel && (
                    <span className="text-[10px] font-medium text-slate-600 bg-slate-200/80 px-1 py-px rounded truncate max-w-[72px] shrink-0">
                      {sheetLabel}
                    </span>
                  )}
                  {isLoadingPage && (
                    <Loader2 className="w-3 h-3 text-blue-600 animate-spin shrink-0" />
                  )}
                </div>

                {/* Right: Zoom/Fit + Jump Here + Close */}
                <div className="flex items-center gap-1 shrink-0">
                  {!isCompactHeader && (
                    <div className="flex items-center bg-white border border-slate-300 rounded overflow-hidden">
                      <button
                        type="button"
                        onClick={() => applyZoomStep(1 / 1.2)}
                        title="Zoom out"
                        aria-label="Zoom out preview"
                        className="p-1 text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                      >
                        <ZoomOut className="w-3 h-3" />
                      </button>
                      <span className="px-1 text-[10px] font-medium text-slate-700 tabular-nums border-x border-slate-200">
                        {zoomPercent}%
                      </span>
                      <button
                        type="button"
                        onClick={() => applyZoomStep(1.2)}
                        title="Zoom in"
                        aria-label="Zoom in preview"
                        className="p-1 text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                      >
                        <ZoomIn className="w-3 h-3" />
                      </button>
                    </div>
                  )}

                  <div className="flex items-center bg-white border border-slate-300 rounded overflow-hidden">
                    <button
                      type="button"
                      onClick={() => applyFitMode('fit-width')}
                      title="Fit width"
                      aria-label="Fit preview width"
                      className="p-1 text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                    >
                      <MoveHorizontal className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => applyFitMode('fit-page')}
                      title="Fit page"
                      aria-label="Fit whole page in preview"
                      className="p-1 border-l border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                    >
                      <Maximize2 className="w-3 h-3" />
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => onJumpToPage(safePage, targetYNorm)}
                    title={`Jump main view to page ${safePage}`}
                    className="h-6 px-2 rounded bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-semibold inline-flex items-center gap-1 shadow-sm transition-colors"
                  >
                    <ArrowUpRight className="w-3 h-3 shrink-0" />
                    {!isCompactHeader && <span>Jump here</span>}
                  </button>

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

              {/* Read-Only Preview Viewport */}
              <div
                ref={hostRef}
                onPointerDown={handleHostPointerDown}
                onPointerMove={handleHostPointerMove}
                onPointerUp={handleHostPointerUp}
                onPointerCancel={handleHostPointerUp}
                style={{
                  ...(flatCorners.bl ? { borderBottomLeftRadius: 0 } : {}),
                  ...(flatCorners.br ? { borderBottomRightRadius: 0 } : {}),
                }}
                className={`relative flex-1 overflow-hidden bg-slate-200/90 border-x border-b border-slate-300 rounded-b-lg shadow-xl ${
                  isPanning ? 'cursor-grabbing' : 'cursor-grab'
                }`}
              >
                <div
                  style={{
                    left: pageLeftPx,
                    top: pageTopPx,
                    width: renderedPageW,
                    height: renderedPageH,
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
                </div>

                {/* Subtle Page Count Badge */}
                <div className="pointer-events-none absolute bottom-2 left-2 px-1.5 py-0.5 rounded bg-slate-900/65 text-white text-[10px] font-medium tabular-nums">
                  {safePage} / {safeNumPages}
                </div>
              </div>

              {/* 8-Direction Resize Handles */}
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

              {/* Persistent muted accent seam line along any touching edge */}
              {touchingEdges.top && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute top-0 left-0 right-0 h-[1.5px] bg-blue-500/60 z-30"
                />
              )}
              {touchingEdges.bottom && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute bottom-0 left-0 right-0 h-[1.5px] bg-blue-500/60 z-30"
                />
              )}
              {touchingEdges.left && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute top-0 bottom-0 left-0 w-[1.5px] bg-blue-500/60 z-30"
                />
              )}
              {touchingEdges.right && (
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
