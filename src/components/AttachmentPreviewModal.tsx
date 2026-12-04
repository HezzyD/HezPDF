import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  File as FileIcon,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  MoveHorizontal,
  Scan,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { getDesktopBridge } from '../utils/desktopBridge';
import { isCompressibleImageFileName } from '../utils/pdfCompression';
import { createPdfJsLoadingTask, ensurePdfJsWorkerConfigured } from '../utils/pdfJsConfig';
import { OverlayPortal } from '../utils/uiStacking';

export type PreviewSourceContext = 'step3' | 'step4' | 'final';
export type PreviewCompressionTier = 'original' | 'basic' | 'strong-color' | 'strong-gray';
export type PreviewZoomMode = 'custom' | 'fit-width' | 'fit-page' | 'fit-visible';

export interface PreviewCachedDocSlot {
  key: string;
  doc: PDFDocumentProxy;
  loadingTask?: PDFDocumentLoadingTask | null;
  byteLength: number;
}

export function destroyPreviewPdfDoc(slot: PreviewCachedDocSlot | null): void {
  if (!slot) return;
  try {
    const destroyableDoc = slot.doc as PDFDocumentProxy & { destroy?: () => Promise<void> };
    if (typeof destroyableDoc.destroy === 'function') {
      void destroyableDoc.destroy().catch(() => {});
    } else if (slot.loadingTask && typeof slot.loadingTask.destroy === 'function') {
      void slot.loadingTask.destroy().catch(() => {});
    }
  } catch {
    // ignore destroy error
  }
}

export interface PreviewTierInfo {
  bytes?: Uint8Array | null;
  fileName?: string;
  sizeBytes?: number | null;
  status: 'ready' | 'running' | 'idle' | 'error';
  revision?: string;
}

export interface PreviewAttachmentItem {
  id: string;
  name: string;
  isPdf: boolean;
  savedPath?: string | null;
  savedDir?: string | null;
  displayFolder?: string | null;
  originalSizeBytes: number;
  bytes?: Uint8Array | null;
  resolveBytes?: () => Promise<Uint8Array | null>;
  tiers?: Partial<Record<PreviewCompressionTier, PreviewTierInfo>>;
}

export interface AttachmentPreviewModalProps {
  isOpen: boolean;
  source: PreviewSourceContext;
  items: PreviewAttachmentItem[];
  initialItemId?: string | null;
  initialTier?: PreviewCompressionTier;
  tierTotals?: Partial<
    Record<
      PreviewCompressionTier,
      {
        totalBytes: number | null;
        status: 'ready' | 'running' | 'idle' | 'error';
      }
    >
  >;
  pageCacheBudgetMb: number;
  cachedDocRef: React.MutableRefObject<PreviewCachedDocSlot | null>;
  onRequestTierCompute?: (tier: PreviewCompressionTier) => void;
  onUseCompressionTier?: (tier: PreviewCompressionTier) => void;
  onClose: () => void;
}

const MB = 1024 * 1024;
const TEXT_PREVIEW_MAX_BYTES = 512 * 1024; // 512 KB cap for inline monospace preview
const ZOOM_PRESETS = [0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 3.0, 4.0, 6.0, 8.0];
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 8.0;
const MAX_CANVAS_SIDE_PX = 8192;
const MAX_CANVAS_AREA_PX = 24_000_000;
const DEFAULT_TITLEBAR_BOTTOM_PX = 36;

function measureTitlebarBottomPx(): number {
  if (typeof document === 'undefined') return DEFAULT_TITLEBAR_BOTTOM_PX;
  const titlebar = document.querySelector<HTMLElement>('[data-hezpdf-titlebar="true"]');
  if (!titlebar) return DEFAULT_TITLEBAR_BOTTOM_PX;
  const bottom = titlebar.getBoundingClientRect().bottom;
  return Number.isFinite(bottom) && bottom > 0 ? bottom : DEFAULT_TITLEBAR_BOTTOM_PX;
}

function formatPreviewMb(bytes?: number | null): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 5 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  const mb = bytes / MB;
  if (mb < 0.01) return '<0.01 MB';
  return `${mb.toFixed(2)} MB`;
}

function getFileExtensionLower(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot < 0 || dot === name.length - 1) return '';
  return name.slice(dot + 1).toLowerCase();
}

function isPlainTextFileName(name: string): boolean {
  const ext = getFileExtensionLower(name);
  return ext === 'txt' || ext === 'csv' || ext === 'json' || ext === 'md' || ext === 'log';
}

function getReadableFileTypeLabel(name: string): string {
  const ext = getFileExtensionLower(name);
  switch (ext) {
    case 'pdf':
      return 'PDF Document (.pdf)';
    case 'doc':
    case 'docx':
      return `Microsoft Word Document (.${ext})`;
    case 'xls':
    case 'xlsx':
      return `Excel Spreadsheet (.${ext})`;
    case 'ppt':
    case 'pptx':
      return `PowerPoint Presentation (.${ext})`;
    case 'zip':
    case 'rar':
    case '7z':
      return `Compressed Archive (.${ext})`;
    case 'dwg':
    case 'dxf':
      return `CAD Drawing (.${ext})`;
    case 'rvt':
      return 'Revit Project (.rvt)';
    case 'msg':
    case 'eml':
      return `Email Message (.${ext})`;
    case 'txt':
      return 'Plain Text Document (.txt)';
    case 'csv':
      return 'CSV Spreadsheet (.csv)';
    case 'json':
      return 'JSON Data File (.json)';
    case 'md':
      return 'Markdown Document (.md)';
    case 'log':
      return 'Log File (.log)';
    case 'jpg':
    case 'jpeg':
      return `JPEG Image (.${ext})`;
    case 'png':
      return 'PNG Image (.png)';
    case 'webp':
      return 'WebP Image (.webp)';
    case 'bmp':
      return 'Bitmap Image (.bmp)';
    default:
      return ext ? `${ext.toUpperCase()} File (.${ext})` : 'File';
  }
}

function getMimeTypeForImage(name: string): string {
  const ext = getFileExtensionLower(name);
  switch (ext) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'webp':
      return 'image/webp';
    case 'bmp':
      return 'image/bmp';
    default:
      return 'image/jpeg';
  }
}

function computeBytesFingerprint(bytes: Uint8Array): string {
  const len = bytes.byteLength;
  if (len === 0) return '0';
  const b0 = bytes[0];
  const bMid = bytes[Math.floor(len / 2)];
  const bEnd = bytes[len - 1];
  const bQ1 = bytes[Math.floor(len / 4)];
  const bQ3 = bytes[Math.floor((len * 3) / 4)];
  return `${len}:${b0}-${bQ1}-${bMid}-${bQ3}-${bEnd}`;
}

interface PreviewPdfPageProps {
  doc: PDFDocumentProxy;
  pageNumber: number;
  widthPx: number;
  heightPx: number;
  scale: number;
  scrollRoot: HTMLDivElement | null;
  registerPageEl: (pageNumber: number, el: HTMLDivElement | null) => void;
}

const PreviewPdfPage: React.FC<PreviewPdfPageProps> = React.memo(
  ({ doc, pageNumber, widthPx, heightPx, scale, scrollRoot, registerPageEl }) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const [isNearViewport, setIsNearViewport] = useState(pageNumber <= 2);
    const [isRendering, setIsRendering] = useState(false);

    const setRefs = useCallback(
      (el: HTMLDivElement | null) => {
        containerRef.current = el;
        registerPageEl(pageNumber, el);
      },
      [pageNumber, registerPageEl]
    );

    useEffect(() => {
      const el = containerRef.current;
      if (!el) return;
      if (typeof IntersectionObserver === 'undefined') {
        setIsNearViewport(true);
        return;
      }
      const observer = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (!entry) return;
          setIsNearViewport(entry.isIntersecting);
        },
        {
          root: scrollRoot,
          rootMargin: '500px 0px',
          threshold: 0,
        }
      );
      observer.observe(el);
      return () => observer.disconnect();
    }, [scrollRoot]);

    useEffect(() => {
      if (!isNearViewport) return;
      let cancelled = false;
      let renderTask: RenderTask | null = null;

      const renderPage = async () => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        setIsRendering(true);
        try {
          const page = await doc.getPage(pageNumber);
          if (cancelled) return;

          const baseDpr = Math.min(window.devicePixelRatio || 1, 2);
          const cssViewport = page.getViewport({ scale });
          let renderDpr = baseDpr;

          const rawPixelW = cssViewport.width * renderDpr;
          const rawPixelH = cssViewport.height * renderDpr;
          if (rawPixelW > MAX_CANVAS_SIDE_PX || rawPixelH > MAX_CANVAS_SIDE_PX) {
            renderDpr *= Math.min(MAX_CANVAS_SIDE_PX / rawPixelW, MAX_CANVAS_SIDE_PX / rawPixelH);
          }
          const area = cssViewport.width * renderDpr * (cssViewport.height * renderDpr);
          if (area > MAX_CANVAS_AREA_PX) {
            renderDpr *= Math.sqrt(MAX_CANVAS_AREA_PX / area);
          }
          renderDpr = Math.max(0.5, renderDpr);

          const renderViewport = page.getViewport({ scale: scale * renderDpr });
          const pixelW = Math.max(1, Math.floor(renderViewport.width));
          const pixelH = Math.max(1, Math.floor(renderViewport.height));

          if (canvas.width !== pixelW || canvas.height !== pixelH) {
            canvas.width = pixelW;
            canvas.height = pixelH;
          }
          canvas.style.width = '100%';
          canvas.style.height = '100%';

          const ctx = canvas.getContext('2d');
          if (!ctx || cancelled) return;
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, pixelW, pixelH);

          renderTask = page.render({
            canvasContext: ctx,
            viewport: renderViewport,
            canvas,
          });
          await renderTask.promise;
        } catch (err: any) {
          if (err?.name !== 'RenderingCancelledException' && !cancelled) {
            console.warn('[AttachmentPreviewModal] PDF page render failed:', err);
          }
        } finally {
          if (!cancelled) {
            setIsRendering(false);
          }
        }
      };

      void renderPage();

      return () => {
        cancelled = true;
        if (renderTask) {
          try {
            renderTask.cancel();
          } catch {
            // ignore cancel error
          }
        }
      };
    }, [doc, pageNumber, scale, isNearViewport]);

    return (
      <div
        ref={setRefs}
        data-preview-page={pageNumber}
        style={{ width: `${Math.max(1, Math.round(widthPx))}px`, height: `${Math.max(1, Math.round(heightPx))}px` }}
        className="relative bg-white shadow-md border border-slate-300/80 shrink-0 flex items-center justify-center overflow-hidden"
      >
        {isNearViewport ? (
          <canvas ref={canvasRef} className="block w-full h-full select-none" />
        ) : (
          <div className="text-xs text-slate-400 select-none">Page {pageNumber}</div>
        )}
        {isRendering && (
          <div className="absolute top-2 right-2 px-1.5 py-0.5 rounded bg-white/85 border border-slate-200 text-[10px] text-slate-500 flex items-center gap-1 shadow-sm pointer-events-none">
            <Loader2 className="w-3 h-3 animate-spin text-blue-600" />
            <span>p.{pageNumber}</span>
          </div>
        )}
      </div>
    );
  }
);

PreviewPdfPage.displayName = 'PreviewPdfPage';

export const AttachmentPreviewModal: React.FC<AttachmentPreviewModalProps> = ({
  isOpen,
  source,
  items,
  initialItemId,
  initialTier = 'original',
  tierTotals,
  pageCacheBudgetMb,
  cachedDocRef,
  onRequestTierCompute,
  onUseCompressionTier,
  onClose,
}) => {
  const desktop = getDesktopBridge();

  const [activeItemId, setActiveItemId] = useState<string>(() => {
    if (initialItemId && items.some((item) => item.id === initialItemId)) return initialItemId;
    return items[0]?.id ?? '';
  });
  const [activeTier, setActiveTier] = useState<PreviewCompressionTier>(initialTier);

  // Viewport & zoom state
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [scrollRootEl, setScrollRootEl] = useState<HTMLDivElement | null>(null);
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({
    width: 960,
    height: 680,
  });
  const [zoomMode, setZoomMode] = useState<PreviewZoomMode>('fit-width');
  const [customZoom, setCustomZoom] = useState<number>(1.0);
  const [showZoomDropdown, setShowZoomDropdown] = useState(false);
  const [customZoomInput, setCustomZoomInput] = useState('');
  const zoomBtnRef = useRef<HTMLButtonElement | null>(null);
  const zoomMenuRef = useRef<HTMLDivElement | null>(null);
  const [zoomMenuPos, setZoomMenuPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });

  // Page state (for PDFs)
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [pdfNumPages, setPdfNumPages] = useState(0);
  const [pageBaseSizes, setPageBaseSizes] = useState<Array<{ width: number; height: number }>>([]);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const pageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());

  // Image / text / loading state
  const [isLoadingContent, setIsLoadingContent] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [imageObjectUrl, setImageObjectUrl] = useState<string | null>(null);
  const [imageNaturalSize, setImageNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [textPreview, setTextPreview] = useState<{ content: string; truncated: boolean } | null>(null);
  const [resolvedByteSize, setResolvedByteSize] = useState<number | null>(null);

  // Dynamically align modal backdrop flush with bottom of the top tab bar
  const [backdropTopPx, setBackdropTopPx] = useState<number>(() => measureTitlebarBottomPx());

  useLayoutEffect(() => {
    if (!isOpen) return;
    const updateTop = () => {
      setBackdropTopPx(measureTitlebarBottomPx());
    };
    updateTop();
    const titlebar =
      typeof document !== 'undefined'
        ? document.querySelector<HTMLElement>('[data-hezpdf-titlebar="true"]')
        : null;
    let ro: ResizeObserver | null = null;
    if (titlebar && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(updateTop);
      ro.observe(titlebar);
    }
    window.addEventListener('resize', updateTop);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', updateTop);
    };
  }, [isOpen]);

  // Preserve scroll/page when switching compression tiers on the same item
  const pendingScrollRestoreRef = useRef<{
    itemId: string;
    scrollTop: number;
    scrollLeft: number;
    pageNumber: number;
  } | null>(null);
  const prevItemIdRef = useRef<string | null>(null);
  const activeUrlRef = useRef<string | null>(null);
  const imageElRef = useRef<HTMLImageElement | null>(null);

  // Mouse-centered Ctrl+Wheel zoom anchor & hand-pan refs (ported from App.tsx)
  const effectiveZoomRef = useRef<number>(1.0);
  const pendingZoomAnchorRef = useRef<{
    targetKind: 'pdf' | 'image' | 'fallback';
    pageNum: number;
    relX: number;
    relY: number;
    mouseXInVp: number;
    mouseYInVp: number;
    fallbackScrollLeft: number;
    fallbackScrollTop: number;
  } | null>(null);
  const panStateRef = useRef<{
    active: boolean;
    pointerId: number;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);
  const panPendingPosRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const panRafRef = useRef<number | null>(null);
  const [isPanning, setIsPanning] = useState(false);

  // Sync initial selection whenever preview opens
  useEffect(() => {
    if (!isOpen) return;
    const nextId =
      initialItemId && items.some((i) => i.id === initialItemId)
        ? initialItemId
        : items[0]?.id ?? '';
    setActiveItemId(nextId);
    setActiveTier(source === 'step4' ? initialTier : 'original');
    setZoomMode('fit-width');
    setCustomZoom(1.0);
    setCurrentPage(1);
    setPageInput('1');
    setShowZoomDropdown(false);
    pendingScrollRestoreRef.current = null;
    pendingZoomAnchorRef.current = null;
  }, [isOpen, initialItemId, initialTier, source]);

  // Keep activeItemId valid if items array updates
  useEffect(() => {
    if (!isOpen || items.length === 0) return;
    if (!items.some((item) => item.id === activeItemId)) {
      setActiveItemId(items[0].id);
    }
  }, [isOpen, items, activeItemId]);

  const activeItemIndex = useMemo(() => {
    const idx = items.findIndex((item) => item.id === activeItemId);
    return idx >= 0 ? idx : 0;
  }, [items, activeItemId]);

  const activeItem = items[activeItemIndex] ?? null;

  const effectiveTier: PreviewCompressionTier = source === 'step4' ? activeTier : 'original';

  // Determine renderer kind for active item
  const activeTierInfo = activeItem?.tiers?.[effectiveTier];
  const activeFileName = activeTierInfo?.fileName || activeItem?.name || '';
  const activeKind = useMemo<'pdf' | 'image' | 'text' | 'other'>(() => {
    if (!activeItem) return 'other';
    if (activeItem.isPdf || getFileExtensionLower(activeFileName) === 'pdf') return 'pdf';
    if (isCompressibleImageFileName(activeFileName)) return 'image';
    if (isPlainTextFileName(activeFileName)) return 'text';
    return 'other';
  }, [activeItem, activeFileName]);

  const destroyCachedDocNow = useCallback(() => {
    const slot = cachedDocRef.current;
    if (slot) {
      cachedDocRef.current = null;
      destroyPreviewPdfDoc(slot);
    }
  }, [cachedDocRef]);

  const revokeActiveBlobUrl = useCallback(() => {
    if (activeUrlRef.current) {
      try {
        URL.revokeObjectURL(activeUrlRef.current);
      } catch {
        // ignore revoke error
      }
      activeUrlRef.current = null;
    }
  }, []);

  // Budget-aware close cleanup
  const applyCloseCachePolicy = useCallback(() => {
    revokeActiveBlobUrl();
    setImageObjectUrl(null);
    setPdfDoc(null);
    setPageBaseSizes([]);
    setPdfNumPages(0);
    setTextPreview(null);

    const slot = cachedDocRef.current;
    if (!slot) return;
    const budgetBytes = Math.max(0, pageCacheBudgetMb) * MB;
    const canKeepWarm = pageCacheBudgetMb > 512 && slot.byteLength < budgetBytes * 0.1;
    if (!canKeepWarm) {
      destroyCachedDocNow();
    }
  }, [cachedDocRef, destroyCachedDocNow, pageCacheBudgetMb, revokeActiveBlobUrl]);

  const handleClose = useCallback(() => {
    setShowZoomDropdown(false);
    applyCloseCachePolicy();
    onClose();
  }, [applyCloseCachePolicy, onClose]);

  // Ensure blob URL and pan RAF are always cleaned up on unmount
  useEffect(() => {
    return () => {
      revokeActiveBlobUrl();
      if (panRafRef.current !== null) {
        window.cancelAnimationFrame(panRafRef.current);
        panRafRef.current = null;
      }
      panStateRef.current = null;
      panPendingPosRef.current = null;
    };
  }, [revokeActiveBlobUrl]);

  // Layered Escape key handler (capture phase so Email modal beneath never receives it)
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        if (showZoomDropdown) {
          setShowZoomDropdown(false);
        } else {
          handleClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, showZoomDropdown, handleClose]);

  // Track viewport size with ResizeObserver for Fit Width / Fit Page calculations
  const setScrollContainerRef = useCallback((el: HTMLDivElement | null) => {
    scrollContainerRef.current = el;
    setScrollRootEl(el);
  }, []);

  useEffect(() => {
    const el = scrollRootEl;
    if (!el || !isOpen) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewportSize({ width: rect.width, height: rect.height });
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [scrollRootEl, isOpen]);

  // Close zoom dropdown on outside click
  useEffect(() => {
    if (!showZoomDropdown) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        zoomBtnRef.current &&
        zoomBtnRef.current.contains(target)
      ) {
        return;
      }
      if (zoomMenuRef.current && zoomMenuRef.current.contains(target)) {
        return;
      }
      setShowZoomDropdown(false);
    };
    window.addEventListener('mousedown', onPointerDown, true);
    return () => window.removeEventListener('mousedown', onPointerDown, true);
  }, [showZoomDropdown]);

  const updateZoomDropdownPosition = useCallback(() => {
    const btn = zoomBtnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const menuWidth = 192;
    const left = Math.max(8, Math.min(window.innerWidth - menuWidth - 8, rect.left + rect.width / 2 - menuWidth / 2));
    setZoomMenuPos({ top: rect.bottom + 6, left });
  }, []);

  const toggleZoomDropdown = useCallback(() => {
    setShowZoomDropdown((prev) => {
      const next = !prev;
      if (next) {
        updateZoomDropdownPosition();
      }
      return next;
    });
  }, [updateZoomDropdownPosition]);

  // Compute effective display scale for PDF or Image
  const baseReferenceSize = useMemo(() => {
    if (activeKind === 'pdf') {
      const refPage = pageBaseSizes[currentPage - 1] ?? pageBaseSizes[0];
      return refPage ?? { width: 612, height: 792 };
    }
    if (activeKind === 'image' && imageNaturalSize) {
      return imageNaturalSize;
    }
    return { width: 800, height: 600 };
  }, [activeKind, pageBaseSizes, currentPage, imageNaturalSize]);

  const effectiveZoom = useMemo(() => {
    const availW = Math.max(160, viewportSize.width - 48);
    const availH = Math.max(160, viewportSize.height - 48);
    const bw = Math.max(1, baseReferenceSize.width);
    const bh = Math.max(1, baseReferenceSize.height);

    let computed = customZoom;
    if (zoomMode === 'fit-width') {
      computed = availW / bw;
    } else if (zoomMode === 'fit-page') {
      computed = Math.min(availW / bw, availH / bh);
    } else if (zoomMode === 'fit-visible') {
      computed = Math.max(160, viewportSize.width - 20) / bw;
    }
    return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, computed));
  }, [zoomMode, customZoom, viewportSize, baseReferenceSize]);

  effectiveZoomRef.current = effectiveZoom;

  const captureZoomAnchor = useCallback(
    (clientX: number, clientY: number, oldScale: number, nextScale: number) => {
      const vp = scrollContainerRef.current;
      if (!vp) return;
      const rect = vp.getBoundingClientRect();
      const mouseX = clientX - rect.left;
      const mouseY = clientY - rect.top;
      const pointX = (mouseX + vp.scrollLeft) / oldScale;
      const pointY = (mouseY + vp.scrollTop) / oldScale;
      const fallbackScrollLeft = pointX * nextScale - mouseX;
      const fallbackScrollTop = pointY * nextScale - mouseY;

      if (activeKind === 'pdf') {
        let targetPage = -1;
        let bestDist = Infinity;
        for (const [pageNum, el] of pageElsRef.current.entries()) {
          if (!el) continue;
          const r = el.getBoundingClientRect();
          if (clientY >= r.top && clientY <= r.bottom) {
            targetPage = pageNum;
            bestDist = 0;
            break;
          }
          const dist = clientY < r.top ? r.top - clientY : clientY - r.bottom;
          if (dist < bestDist) {
            bestDist = dist;
            targetPage = pageNum;
          }
        }

        const targetEl = targetPage > 0 ? pageElsRef.current.get(targetPage) ?? null : null;
        if (targetEl) {
          const pRect = targetEl.getBoundingClientRect();
          pendingZoomAnchorRef.current = {
            targetKind: 'pdf',
            pageNum: targetPage,
            relX: (clientX - pRect.left) / Math.max(1, pRect.width),
            relY: (clientY - pRect.top) / Math.max(1, pRect.height),
            mouseXInVp: mouseX,
            mouseYInVp: mouseY,
            fallbackScrollLeft,
            fallbackScrollTop,
          };
          return;
        }
      } else if (activeKind === 'image' && imageElRef.current) {
        const iRect = imageElRef.current.getBoundingClientRect();
        pendingZoomAnchorRef.current = {
          targetKind: 'image',
          pageNum: -1,
          relX: (clientX - iRect.left) / Math.max(1, iRect.width),
          relY: (clientY - iRect.top) / Math.max(1, iRect.height),
          mouseXInVp: mouseX,
          mouseYInVp: mouseY,
          fallbackScrollLeft,
          fallbackScrollTop,
        };
        return;
      }

      pendingZoomAnchorRef.current = {
        targetKind: 'fallback',
        pageNum: -1,
        relX: 0,
        relY: 0,
        mouseXInVp: mouseX,
        mouseYInVp: mouseY,
        fallbackScrollLeft,
        fallbackScrollTop,
      };
    },
    [activeKind]
  );

  const applyCustomZoomAnchoredToCenter = useCallback(
    (nextScaleRaw: number) => {
      const oldScale = effectiveZoomRef.current;
      const nextScale = Number(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextScaleRaw)).toFixed(3));
      if (Math.abs(nextScale - oldScale) >= 0.0005) {
        const vp = scrollContainerRef.current;
        if (vp) {
          const rect = vp.getBoundingClientRect();
          captureZoomAnchor(
            rect.left + vp.clientWidth / 2,
            rect.top + vp.clientHeight / 2,
            oldScale,
            nextScale
          );
        }
      }
      effectiveZoomRef.current = nextScale;
      setZoomMode('custom');
      setCustomZoom(nextScale);
    },
    [captureZoomAnchor]
  );

  const handleZoomStep = useCallback(
    (direction: 'in' | 'out') => {
      const current = effectiveZoomRef.current;
      const next =
        direction === 'in'
          ? Math.min(MAX_ZOOM, Math.round(current * 1.2 * 100) / 100)
          : Math.max(MIN_ZOOM, Math.round((current / 1.2) * 100) / 100);
      applyCustomZoomAnchoredToCenter(next);
    },
    [applyCustomZoomAnchoredToCenter]
  );

  // Mouse-centered Ctrl/Cmd + Wheel zoom inside viewport (ported from App.tsx)
  useEffect(() => {
    const vp = scrollRootEl;
    if (!vp || !isOpen) return;
    if (activeKind !== 'pdf' && activeKind !== 'image') return;

    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();

      const oldScale = effectiveZoomRef.current;
      const rawFactor = Math.exp(-e.deltaY * 0.0022);
      const factor = Math.max(0.75, Math.min(1.35, rawFactor));
      const nextScale = Number(
        Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, oldScale * factor)).toFixed(3)
      );
      if (Math.abs(nextScale - oldScale) < 0.0005) return;

      captureZoomAnchor(e.clientX, e.clientY, oldScale, nextScale);
      effectiveZoomRef.current = nextScale;
      setZoomMode('custom');
      setCustomZoom(nextScale);
    };

    vp.addEventListener('wheel', handleWheel, { passive: false });
    return () => vp.removeEventListener('wheel', handleWheel);
  }, [scrollRootEl, isOpen, activeKind, captureZoomAnchor]);

  // Synchronize scroll offset right after zoom layout commits (ported from App.tsx)
  useLayoutEffect(() => {
    const anchor = pendingZoomAnchorRef.current;
    const vp = scrollContainerRef.current;
    if (!anchor || !vp) return;
    pendingZoomAnchorRef.current = null;

    const targetEl =
      anchor.targetKind === 'pdf' && anchor.pageNum > 0
        ? pageElsRef.current.get(anchor.pageNum) ?? null
        : anchor.targetKind === 'image'
        ? imageElRef.current
        : null;

    if (targetEl) {
      const vpRect = vp.getBoundingClientRect();
      const tRect = targetEl.getBoundingClientRect();
      const currClientX = tRect.left + anchor.relX * tRect.width;
      const currClientY = tRect.top + anchor.relY * tRect.height;
      const targetClientX = vpRect.left + anchor.mouseXInVp;
      const targetClientY = vpRect.top + anchor.mouseYInVp;
      vp.scrollLeft = vp.scrollLeft + (currClientX - targetClientX);
      vp.scrollTop = vp.scrollTop + (currClientY - targetClientY);
    } else {
      vp.scrollLeft = anchor.fallbackScrollLeft;
      vp.scrollTop = anchor.fallbackScrollTop;
    }
  }, [effectiveZoom]);

  // Left-click drag-to-pan (hand panning ported from App.tsx)
  const stopViewportPan = useCallback(() => {
    const activePan = panStateRef.current;
    const vp = scrollContainerRef.current;
    if (activePan && vp) {
      try {
        if (vp.hasPointerCapture(activePan.pointerId)) {
          vp.releasePointerCapture(activePan.pointerId);
        }
      } catch {
        // ignore pointer capture errors
      }
    }
    panStateRef.current = null;
    panPendingPosRef.current = null;
    if (panRafRef.current !== null) {
      window.cancelAnimationFrame(panRafRef.current);
      panRafRef.current = null;
    }
    setIsPanning(false);
  }, []);

  const handleViewportPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (activeKind !== 'pdf' && activeKind !== 'image') return;
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, input, textarea, select, a')) return;

      const vp = scrollContainerRef.current;
      if (!vp) return;

      // Do not hijack drags starting on the native scrollbars
      const rect = vp.getBoundingClientRect();
      if (e.clientX - rect.left > vp.clientWidth || e.clientY - rect.top > vp.clientHeight) {
        return;
      }

      panStateRef.current = {
        active: true,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        scrollLeft: vp.scrollLeft,
        scrollTop: vp.scrollTop,
      };
      setIsPanning(true);
      try {
        vp.setPointerCapture(e.pointerId);
      } catch {
        // ignore pointer capture errors
      }
    },
    [activeKind]
  );

  const handleViewportPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const pan = panStateRef.current;
    if (!pan?.active) return;
    panPendingPosRef.current = { clientX: e.clientX, clientY: e.clientY };
    if (panRafRef.current !== null) return;
    panRafRef.current = window.requestAnimationFrame(() => {
      panRafRef.current = null;
      const activePan = panStateRef.current;
      const pending = panPendingPosRef.current;
      const vp = scrollContainerRef.current;
      if (!activePan?.active || !pending || !vp) return;
      vp.scrollLeft = activePan.scrollLeft - (pending.clientX - activePan.startX);
      vp.scrollTop = activePan.scrollTop - (pending.clientY - activePan.startY);
    });
  }, []);

  useEffect(() => {
    if (!isOpen) {
      stopViewportPan();
    }
  }, [isOpen, stopViewportPan]);

  // Register PDF page elements for scroll tracking and jumping
  const registerPageEl = useCallback((pageNumber: number, el: HTMLDivElement | null) => {
    if (el) {
      pageElsRef.current.set(pageNumber, el);
    } else {
      pageElsRef.current.delete(pageNumber);
    }
  }, []);

  const jumpToPage = useCallback(
    (targetPage: number) => {
      if (pdfNumPages <= 0) return;
      const clamped = Math.max(1, Math.min(pdfNumPages, Math.round(targetPage)));
      setCurrentPage(clamped);
      setPageInput(String(clamped));
      const pageEl = pageElsRef.current.get(clamped);
      const container = scrollContainerRef.current;
      if (pageEl && container) {
        const topOffset = pageEl.offsetTop - 16;
        container.scrollTo({ top: Math.max(0, topOffset), behavior: 'auto' });
      }
    },
    [pdfNumPages]
  );

  // Update active page indicator on scroll
  const handleScroll = useCallback(() => {
    if (activeKind !== 'pdf' || pdfNumPages <= 1) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    const midY = container.scrollTop + container.clientHeight * 0.35;
    let bestPage = currentPage;
    let bestDist = Infinity;
    for (let p = 1; p <= pdfNumPages; p++) {
      const el = pageElsRef.current.get(p);
      if (!el) continue;
      const top = el.offsetTop;
      const bottom = top + el.offsetHeight;
      if (midY >= top && midY <= bottom) {
        bestPage = p;
        bestDist = 0;
        break;
      }
      const center = top + el.offsetHeight / 2;
      const dist = Math.abs(center - midY);
      if (dist < bestDist) {
        bestDist = dist;
        bestPage = p;
      }
    }
    if (bestPage !== currentPage) {
      setCurrentPage(bestPage);
      setPageInput(String(bestPage));
    }
  }, [activeKind, pdfNumPages, currentPage]);

  // Handle switching attachment (resets scroll/page; destroys cached PDF if different)
  const handleSelectAttachment = useCallback(
    (nextId: string) => {
      if (nextId === activeItemId) return;
      pendingScrollRestoreRef.current = null;
      pendingZoomAnchorRef.current = null;
      stopViewportPan();
      setCurrentPage(1);
      setPageInput('1');
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = 0;
        scrollContainerRef.current.scrollLeft = 0;
      }
      setActiveItemId(nextId);
    },
    [activeItemId, stopViewportPan]
  );

  // Handle switching compression tier in Step 4 preview (preserves page, scroll, and zoom!)
  const handleSelectTier = useCallback(
    (nextTier: PreviewCompressionTier) => {
      if (nextTier === activeTier) return;
      const container = scrollContainerRef.current;
      if (container && activeItem) {
        pendingScrollRestoreRef.current = {
          itemId: activeItem.id,
          scrollTop: container.scrollTop,
          scrollLeft: container.scrollLeft,
          pageNumber: currentPage,
        };
      }
      const tierInfo = activeItem?.tiers?.[nextTier];
      if (tierInfo && tierInfo.status === 'idle') {
        onRequestTierCompute?.(nextTier);
      } else if (!tierInfo && tierTotals?.[nextTier]?.status === 'idle') {
        onRequestTierCompute?.(nextTier);
      }
      setActiveTier(nextTier);
    },
    [activeTier, activeItem, currentPage, onRequestTierCompute, tierTotals]
  );

  // Active bytes dependency for triggering reload when tier finishes computing
  const activeTierBytes = activeTierInfo?.bytes ?? null;
  const activeTierStatus = activeTierInfo?.status ?? 'ready';
  const activeDirectBytes = activeItem?.bytes ?? null;

  // Load content for active attachment + active tier
  useEffect(() => {
    if (!isOpen || !activeItem) return;

    let cancelled = false;
    const isSameItemSwitch = prevItemIdRef.current === activeItem.id;
    prevItemIdRef.current = activeItem.id;

    const loadContent = async () => {
      setLoadError(null);

      // If Step 4 tier is still running, show loading state while keeping zoom/page preserved
      if (source === 'step4' && effectiveTier !== 'original' && activeTierStatus === 'running') {
        setIsLoadingContent(true);
        return;
      }

      // If non-PDF/non-image/non-text file, destroy any cached PDF and show summary card immediately
      if (activeKind === 'other') {
        destroyCachedDocNow();
        revokeActiveBlobUrl();
        setPdfDoc(null);
        setPageBaseSizes([]);
        setPdfNumPages(0);
        setImageObjectUrl(null);
        setImageNaturalSize(null);
        setTextPreview(null);
        setResolvedByteSize(activeTierInfo?.sizeBytes ?? activeItem.originalSizeBytes);
        setIsLoadingContent(false);
        return;
      }

      setIsLoadingContent(true);

      // Resolve bytes for active item + tier
      let bytes: Uint8Array | null = null;
      if (source === 'step4') {
        bytes = activeTierBytes ?? activeDirectBytes ?? null;
        if (!bytes && effectiveTier === 'original' && activeItem.resolveBytes) {
          bytes = await activeItem.resolveBytes();
        } else if (!bytes && activeItem.resolveBytes) {
          bytes = await activeItem.resolveBytes();
        }
      } else {
        bytes = activeDirectBytes ?? activeTierBytes ?? null;
        if (!bytes && activeItem.resolveBytes) {
          bytes = await activeItem.resolveBytes();
        }
      }

      if (cancelled) return;

      if (!bytes || bytes.byteLength === 0) {
        if (activeKind === 'pdf') {
          setPdfDoc(null);
          setPageBaseSizes([]);
          setPdfNumPages(0);
        }
        setImageObjectUrl(null);
        setTextPreview(null);
        setIsLoadingContent(false);
        setLoadError('File preview data is not available for this attachment.');
        return;
      }

      setResolvedByteSize(bytes.byteLength);

      if (activeKind === 'pdf') {
        revokeActiveBlobUrl();
        setImageObjectUrl(null);
        setImageNaturalSize(null);
        setTextPreview(null);

        const cacheKey = `${activeItem.id}::${effectiveTier}::${computeBytesFingerprint(bytes)}`;

        try {
          let doc: PDFDocumentProxy;
          if (cachedDocRef.current && cachedDocRef.current.key === cacheKey) {
            doc = cachedDocRef.current.doc;
          } else {
            destroyCachedDocNow();
            await ensurePdfJsWorkerConfigured();
            // Always pass a fresh Uint8Array copy so PDF.js worker does not detach the source buffer
            const task = createPdfJsLoadingTask(new Uint8Array(bytes));
            doc = await task.promise;
            if (cancelled) {
              destroyPreviewPdfDoc({
                key: cacheKey,
                doc,
                loadingTask: task,
                byteLength: bytes.byteLength,
              });
              return;
            }
            cachedDocRef.current = {
              key: cacheKey,
              doc,
              loadingTask: task,
              byteLength: bytes.byteLength,
            };
          }

          const total = doc.numPages;
          const sizes: Array<{ width: number; height: number }> = [];
          const firstPage = await doc.getPage(1);
          if (cancelled) return;
          const firstVp = firstPage.getViewport({ scale: 1 });
          const defaultDim = { width: firstVp.width, height: firstVp.height };

          // Read exact dimensions for all pages up to 120; beyond that fall back to page 1 dim
          const exactLimit = Math.min(total, 120);
          sizes.push(defaultDim);
          for (let p = 2; p <= exactLimit; p++) {
            const pg = await doc.getPage(p);
            if (cancelled) return;
            const vp = pg.getViewport({ scale: 1 });
            sizes.push({ width: vp.width, height: vp.height });
          }
          for (let p = exactLimit + 1; p <= total; p++) {
            sizes.push(defaultDim);
          }

          if (cancelled) return;
          setPdfDoc(doc);
          setPdfNumPages(total);
          setPageBaseSizes(sizes);

          if (!isSameItemSwitch) {
            setCurrentPage(1);
            setPageInput('1');
          } else if (pendingScrollRestoreRef.current?.itemId === activeItem.id) {
            const targetP = Math.max(1, Math.min(total, pendingScrollRestoreRef.current.pageNumber));
            setCurrentPage(targetP);
            setPageInput(String(targetP));
          }
          setIsLoadingContent(false);
        } catch (err: any) {
          if (cancelled) return;
          setPdfDoc(null);
          setPdfNumPages(0);
          setPageBaseSizes([]);
          setIsLoadingContent(false);
          setLoadError(err?.message || 'Unable to render PDF preview.');
        }
        return;
      }

      if (activeKind === 'image') {
        destroyCachedDocNow();
        setPdfDoc(null);
        setPdfNumPages(0);
        setPageBaseSizes([]);
        setTextPreview(null);

        revokeActiveBlobUrl();
        const blob = new Blob([bytes.slice().buffer], {
          type: getMimeTypeForImage(activeFileName),
        });
        const nextUrl = URL.createObjectURL(blob);
        activeUrlRef.current = nextUrl;
        setImageObjectUrl(nextUrl);
        setIsLoadingContent(false);
        return;
      }

      if (activeKind === 'text') {
        destroyCachedDocNow();
        revokeActiveBlobUrl();
        setPdfDoc(null);
        setPdfNumPages(0);
        setPageBaseSizes([]);
        setImageObjectUrl(null);
        setImageNaturalSize(null);

        const truncated = bytes.byteLength > TEXT_PREVIEW_MAX_BYTES;
        const slice = truncated ? bytes.subarray(0, TEXT_PREVIEW_MAX_BYTES) : bytes;
        const decoded = new TextDecoder('utf-8', { fatal: false }).decode(slice);
        setTextPreview({ content: decoded, truncated });
        setIsLoadingContent(false);
      }
    };

    void loadContent();

    return () => {
      cancelled = true;
    };
  }, [
    isOpen,
    activeItem,
    activeKind,
    activeFileName,
    effectiveTier,
    activeTierBytes,
    activeTierStatus,
    activeDirectBytes,
    source,
    cachedDocRef,
    destroyCachedDocNow,
    revokeActiveBlobUrl,
  ]);

  // Restore scroll position after tier switch finishes rendering
  useLayoutEffect(() => {
    const pending = pendingScrollRestoreRef.current;
    if (!pending || !activeItem || pending.itemId !== activeItem.id) return;
    if (isLoadingContent) return;
    if (activeKind === 'pdf' && (!pdfDoc || pageBaseSizes.length === 0)) return;
    if (activeKind === 'image' && !imageObjectUrl) return;

    const container = scrollContainerRef.current;
    if (!container) return;

    const rafId = window.requestAnimationFrame(() => {
      container.scrollTop = pending.scrollTop;
      container.scrollLeft = pending.scrollLeft;
      pendingScrollRestoreRef.current = null;
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [isLoadingContent, activeItem, activeKind, pdfDoc, pageBaseSizes.length, imageObjectUrl]);

  if (!isOpen || !activeItem) return null;

  const canRevealInExplorer = Boolean(
    desktop?.revealInExplorer && (activeItem.savedPath || activeItem.savedDir)
  );
  const revealTargetPath = activeItem.savedPath || activeItem.savedDir || null;

  const compressionOptions: Array<{
    tier: PreviewCompressionTier;
    label: string;
    sizeBytes: number | null;
    status: 'ready' | 'running' | 'idle' | 'error';
  }> = [
    {
      tier: 'original',
      label: 'Original',
      sizeBytes:
        activeItem.tiers?.original?.sizeBytes ??
        tierTotals?.original?.totalBytes ??
        activeItem.originalSizeBytes,
      status: activeItem.tiers?.original?.status ?? tierTotals?.original?.status ?? 'ready',
    },
    {
      tier: 'basic',
      label: 'Basic',
      sizeBytes:
        activeItem.tiers?.basic?.sizeBytes ?? tierTotals?.basic?.totalBytes ?? null,
      status: activeItem.tiers?.basic?.status ?? tierTotals?.basic?.status ?? 'idle',
    },
    {
      tier: 'strong-color',
      label: 'Strong',
      sizeBytes:
        activeItem.tiers?.['strong-color']?.sizeBytes ??
        tierTotals?.['strong-color']?.totalBytes ??
        null,
      status:
        activeItem.tiers?.['strong-color']?.status ??
        tierTotals?.['strong-color']?.status ??
        'idle',
    },
    {
      tier: 'strong-gray',
      label: 'Strong Grayscale',
      sizeBytes:
        activeItem.tiers?.['strong-gray']?.sizeBytes ??
        tierTotals?.['strong-gray']?.totalBytes ??
        null,
      status:
        activeItem.tiers?.['strong-gray']?.status ??
        tierTotals?.['strong-gray']?.status ??
        'idle',
    },
  ];

  const handlePrevAttachment = () => {
    if (items.length < 2) return;
    const prevIdx = (activeItemIndex - 1 + items.length) % items.length;
    handleSelectAttachment(items[prevIdx].id);
  };

  const handleNextAttachment = () => {
    if (items.length < 2) return;
    const nextIdx = (activeItemIndex + 1) % items.length;
    handleSelectAttachment(items[nextIdx].id);
  };

  return (
    <OverlayPortal id="attachment-preview-modal" open={isOpen}>
      {({ zIndex, bringToFront }) => (
        <div
          style={{ top: `${backdropTopPx}px`, zIndex }}
          onMouseDown={bringToFront}
          onClick={handleClose}
          className="fixed inset-x-0 bottom-0 p-4 bg-slate-900/50 backdrop-blur-[1px] flex flex-col items-center justify-center"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full h-full bg-white rounded-xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden"
          >
            {/* Top Bar: Attachment Switcher (if 2+) + Active Filename + Page/Zoom Controls + Close */}
            <div className="px-3.5 py-2 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-3 shrink-0 min-h-[46px]">
              {/* Left: Attachment switcher or single filename */}
              <div className="flex items-center gap-1.5 min-w-0 flex-1">
                {items.length >= 2 ? (
                  <>
                    <button
                      type="button"
                      onClick={handlePrevAttachment}
                      title="Previous attachment"
                      className="p-1 rounded hover:bg-slate-200 text-slate-600 transition-colors shrink-0"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <div className="flex items-center gap-1 overflow-x-auto no-scrollbar min-w-0 py-0.5">
                      {items.map((item) => {
                        const isSelected = item.id === activeItem.id;
                        const pillSizeBytes =
                          source === 'step4'
                            ? item.tiers?.[effectiveTier]?.sizeBytes ?? item.originalSizeBytes
                            : null;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => handleSelectAttachment(item.id)}
                            title={item.name}
                            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium border transition-colors shrink-0 max-w-[230px] ${
                              isSelected
                                ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                            }`}
                          >
                            {item.isPdf ? (
                              <FileText className="w-3.5 h-3.5 shrink-0 opacity-85" />
                            ) : isCompressibleImageFileName(item.name) ? (
                              <ImageIcon className="w-3.5 h-3.5 shrink-0 opacity-85" />
                            ) : (
                              <FileIcon className="w-3.5 h-3.5 shrink-0 opacity-85" />
                            )}
                            <span className="truncate">{item.name}</span>
                            {source === 'step4' && pillSizeBytes != null && (
                              <span
                                className={`text-[10px] font-semibold tabular-nums shrink-0 ${
                                  isSelected ? 'text-blue-100' : 'text-slate-500'
                                }`}
                              >
                                ({formatPreviewMb(pillSizeBytes)})
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                    <button
                      type="button"
                      onClick={handleNextAttachment}
                      title="Next attachment"
                      className="p-1 rounded hover:bg-slate-200 text-slate-600 transition-colors shrink-0"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </>
                ) : (
                  <div className="flex items-center gap-2 min-w-0">
                    {activeKind === 'pdf' ? (
                      <FileText className="w-4 h-4 text-red-500 shrink-0" />
                    ) : activeKind === 'image' ? (
                      <ImageIcon className="w-4 h-4 text-emerald-600 shrink-0" />
                    ) : activeKind === 'text' ? (
                      <FileCode2 className="w-4 h-4 text-blue-600 shrink-0" />
                    ) : (
                      <FileIcon className="w-4 h-4 text-slate-500 shrink-0" />
                    )}
                    <span
                      className="text-sm font-semibold text-slate-800 truncate"
                      title={activeFileName}
                    >
                      {activeFileName}
                    </span>
                  </div>
                )}
              </div>

              {/* Center/Right: Page & Zoom controls matching RibbonToolbar */}
              <div className="flex items-center gap-2 shrink-0">
                {activeKind === 'pdf' && pdfNumPages > 0 && (
                  <div className="flex items-center gap-1 text-xs text-slate-600 border-r border-slate-200 pr-2">
                    <button
                      type="button"
                      disabled={currentPage <= 1}
                      onClick={() => jumpToPage(currentPage - 1)}
                      className="p-0.5 rounded hover:bg-slate-200 disabled:opacity-30 transition-colors"
                      title="Previous Page"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                    <div className="flex items-center gap-1">
                      <span>Page</span>
                      <input
                        type="text"
                        value={pageInput}
                        onChange={(e) => setPageInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            const p = parseInt(pageInput, 10);
                            if (!Number.isNaN(p) && p >= 1 && p <= pdfNumPages) {
                              jumpToPage(p);
                            } else {
                              setPageInput(String(currentPage));
                            }
                            (e.target as HTMLInputElement).blur();
                          }
                        }}
                        onBlur={() => {
                          const p = parseInt(pageInput, 10);
                          if (!Number.isNaN(p) && p >= 1 && p <= pdfNumPages) {
                            jumpToPage(p);
                          } else {
                            setPageInput(String(currentPage));
                          }
                        }}
                        className="w-9 px-1 py-0.5 text-center border border-slate-300 rounded text-xs focus:ring-1 focus:ring-blue-500 outline-none bg-white"
                      />
                      <span className="text-slate-400">/ {pdfNumPages}</span>
                    </div>
                    <button
                      type="button"
                      disabled={currentPage >= pdfNumPages}
                      onClick={() => jumpToPage(currentPage + 1)}
                      className="p-0.5 rounded hover:bg-slate-200 disabled:opacity-30 transition-colors"
                      title="Next Page"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {(activeKind === 'pdf' || activeKind === 'image') && (
                  <div className="flex items-center gap-0.5 border-r border-slate-200 pr-2">
                    <button
                      type="button"
                      onClick={() => handleZoomStep('out')}
                      className="p-1 rounded hover:bg-slate-200 text-slate-600 transition-colors"
                      title="Zoom Out"
                    >
                      <ZoomOut className="w-3.5 h-3.5" />
                    </button>
                    <button
                      ref={zoomBtnRef}
                      type="button"
                      onClick={toggleZoomDropdown}
                      onDoubleClick={() => {
                        setZoomMode('fit-width');
                        setShowZoomDropdown(false);
                      }}
                      className="flex items-center gap-0.5 text-xs font-medium text-slate-700 hover:bg-slate-200 px-1.5 py-0.5 rounded transition-colors min-w-[54px] justify-center tabular-nums"
                      title="Zoom Level (double-click for Fit Width)"
                    >
                      <span>{Math.round(effectiveZoom * 100)}%</span>
                      <ChevronDown className="w-2.5 h-2.5 text-slate-400" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleZoomStep('in')}
                      className="p-1 rounded hover:bg-slate-200 text-slate-600 transition-colors"
                      title="Zoom In"
                    >
                      <ZoomIn className="w-3.5 h-3.5" />
                    </button>

                    <OverlayPortal id="attachment-preview-zoom-menu" open={showZoomDropdown}>
                      {({ zIndex: menuZIndex, bringToFront: bringMenuToFront }) => (
                        <div
                          ref={zoomMenuRef}
                          style={{
                            position: 'fixed',
                            top: zoomMenuPos.top,
                            left: zoomMenuPos.left,
                            zIndex: menuZIndex,
                          }}
                          onMouseDown={bringMenuToFront}
                          className="w-48 bg-white rounded-lg shadow-xl border border-slate-200 py-1.5 text-xs text-slate-700"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              applyCustomZoomAnchoredToCenter(1.0);
                              setShowZoomDropdown(false);
                            }}
                            className={`w-full text-left px-3 py-1.5 hover:bg-slate-100 flex items-center justify-between ${
                              zoomMode === 'custom' && Math.round(effectiveZoom * 100) === 100
                                ? 'bg-blue-50 text-blue-700 font-medium'
                                : ''
                            }`}
                          >
                            <span>Actual Size</span>
                            <span className="text-[10px] text-slate-400">100%</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setZoomMode('fit-page');
                              setShowZoomDropdown(false);
                            }}
                            className={`w-full text-left px-3 py-1.5 hover:bg-slate-100 flex items-center gap-2 ${
                              zoomMode === 'fit-page' ? 'bg-blue-50 text-blue-700 font-medium' : ''
                            }`}
                          >
                            <Maximize2 className="w-3.5 h-3.5 text-slate-500" />
                            <span>Fit Page</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setZoomMode('fit-width');
                              setShowZoomDropdown(false);
                            }}
                            className={`w-full text-left px-3 py-1.5 hover:bg-slate-100 flex items-center gap-2 ${
                              zoomMode === 'fit-width' ? 'bg-blue-50 text-blue-700 font-medium' : ''
                            }`}
                          >
                            <MoveHorizontal className="w-3.5 h-3.5 text-slate-500" />
                            <span>Fit Width</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setZoomMode('fit-visible');
                              setShowZoomDropdown(false);
                            }}
                            className={`w-full text-left px-3 py-1.5 hover:bg-slate-100 flex items-center gap-2 ${
                              zoomMode === 'fit-visible'
                                ? 'bg-blue-50 text-blue-700 font-medium'
                                : ''
                            }`}
                          >
                            <Scan className="w-3.5 h-3.5 text-slate-500" />
                            <span>Fit Visible</span>
                          </button>
                          <div className="my-1 border-t border-slate-100" />
                          <div className="max-h-44 overflow-y-auto">
                            {ZOOM_PRESETS.map((preset) => (
                              <button
                                key={preset}
                                type="button"
                                onClick={() => {
                                  applyCustomZoomAnchoredToCenter(preset);
                                  setShowZoomDropdown(false);
                                }}
                                className={`w-full text-left px-3 py-1 hover:bg-slate-100 flex items-center justify-between ${
                                  zoomMode === 'custom' && Math.abs(effectiveZoom - preset) < 0.01
                                    ? 'bg-blue-50 text-blue-700 font-semibold'
                                    : ''
                                }`}
                              >
                                <span>{Math.round(preset * 100)}%</span>
                                {zoomMode === 'custom' &&
                                  Math.abs(effectiveZoom - preset) < 0.01 && (
                                    <span className="w-1.5 h-1.5 rounded-full bg-blue-600" />
                                  )}
                              </button>
                            ))}
                          </div>
                          <div className="mt-1 pt-1.5 px-2.5 border-t border-slate-100 flex items-center gap-1">
                            <input
                              type="number"
                              min={25}
                              max={800}
                              placeholder="Custom %"
                              value={customZoomInput}
                              onChange={(e) => setCustomZoomInput(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  const val = parseFloat(customZoomInput);
                                  if (!Number.isNaN(val) && val >= 25 && val <= 800) {
                                    applyCustomZoomAnchoredToCenter(val / 100);
                                    setCustomZoomInput('');
                                    setShowZoomDropdown(false);
                                  }
                                }
                              }}
                              className="w-full px-2 py-1 text-xs border border-slate-200 rounded focus:outline-none focus:ring-1 focus:ring-blue-500"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                const val = parseFloat(customZoomInput);
                                if (!Number.isNaN(val) && val >= 25 && val <= 800) {
                                  applyCustomZoomAnchoredToCenter(val / 100);
                                  setCustomZoomInput('');
                                  setShowZoomDropdown(false);
                                }
                              }}
                              className="px-2 py-1 bg-blue-600 text-white rounded text-[11px] font-medium hover:bg-blue-700"
                            >
                              Go
                            </button>
                          </div>
                        </div>
                      )}
                    </OverlayPortal>
                  </div>
                )}

                <button
                  type="button"
                  onClick={handleClose}
                  title="Close preview (Esc)"
                  className="p-1.5 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-200 transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Step 4 Compression Switcher Bar */}
            {source === 'step4' && (
              <div className="px-3.5 py-2 border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2 shrink-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mr-1">
                    Compare:
                  </span>
                  {compressionOptions.map((opt) => {
                    const isSelected = activeTier === opt.tier;
                    const isRunning = opt.status === 'running';
                    return (
                      <button
                        key={opt.tier}
                        type="button"
                        onClick={() => handleSelectTier(opt.tier)}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium border transition-colors ${
                          isSelected
                            ? 'bg-blue-50 border-blue-500 text-blue-800 shadow-xs'
                            : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <span>{opt.label}</span>
                        {isRunning ? (
                          <Loader2 className="w-3 h-3 animate-spin text-blue-600" />
                        ) : opt.sizeBytes != null ? (
                          <span
                            className={`text-[11px] tabular-nums ${
                              isSelected ? 'text-blue-700 font-semibold' : 'text-slate-500'
                            }`}
                          >
                            ({formatPreviewMb(opt.sizeBytes)})
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>

                {onUseCompressionTier && (
                  <button
                    type="button"
                    onClick={() => {
                      onUseCompressionTier(activeTier);
                      handleClose();
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-xs transition-colors"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Use this option</span>
                  </button>
                )}
              </div>
            )}

            {/* Main Preview Viewport */}
            <div className="relative flex-1 min-h-0 flex flex-col">
              {isLoadingContent && (
                <div className="absolute inset-0 z-10 flex items-center justify-center bg-slate-200/60 backdrop-blur-[1px]">
                  <div className="px-4 py-2.5 rounded-lg bg-white border border-slate-200 shadow-md flex items-center gap-2.5 text-sm text-slate-700">
                    <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
                    <span>
                      {source === 'step4' && activeTierStatus === 'running'
                        ? 'Compressing preview...'
                        : 'Loading preview...'}
                    </span>
                  </div>
                </div>
              )}

              <div
                ref={setScrollContainerRef}
                onScroll={handleScroll}
                onPointerDown={handleViewportPointerDown}
                onPointerMove={handleViewportPointerMove}
                onPointerUp={stopViewportPan}
                onPointerCancel={stopViewportPan}
                onLostPointerCapture={stopViewportPan}
                className={`flex-1 overflow-auto bg-slate-200/75 relative ${
                  activeKind === 'pdf' || activeKind === 'image'
                    ? isPanning
                      ? 'cursor-grabbing select-none'
                      : 'cursor-grab'
                    : ''
                }`}
              >
                {loadError && !isLoadingContent && (
                  <div className="h-full flex items-center justify-center p-6">
                    <div className="max-w-md bg-white border border-slate-200 rounded-xl p-6 text-center shadow-sm">
                      <FileIcon className="w-9 h-9 text-slate-400 mx-auto mb-2.5" />
                      <div className="text-sm font-semibold text-slate-800">{activeFileName}</div>
                      <p className="text-xs text-slate-500 mt-1.5">{loadError}</p>
                    </div>
                  </div>
                )}

                {/* PDF Renderer */}
                {activeKind === 'pdf' && !loadError && pdfDoc && pageBaseSizes.length > 0 && (
                  <div className="w-fit min-w-full mx-auto min-h-full py-5 px-6 flex flex-col items-center gap-4">
                    {pageBaseSizes.map((baseSize, idx) => (
                      <PreviewPdfPage
                        key={`${activeItem.id}-${effectiveTier}-${idx + 1}`}
                        doc={pdfDoc}
                        pageNumber={idx + 1}
                        widthPx={baseSize.width * effectiveZoom}
                        heightPx={baseSize.height * effectiveZoom}
                        scale={effectiveZoom}
                        scrollRoot={scrollRootEl}
                        registerPageEl={registerPageEl}
                      />
                    ))}
                  </div>
                )}

                {/* Image Renderer */}
                {activeKind === 'image' && !loadError && imageObjectUrl && (
                  <div className="w-fit min-w-full h-fit min-h-full mx-auto p-6 flex items-center justify-center">
                    <img
                      ref={imageElRef}
                      src={imageObjectUrl}
                      alt={activeFileName}
                      draggable={false}
                      onLoad={(e) => {
                        const img = e.currentTarget;
                        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                          setImageNaturalSize({
                            width: img.naturalWidth,
                            height: img.naturalHeight,
                          });
                        }
                      }}
                      style={
                        imageNaturalSize
                          ? {
                              width: `${Math.max(1, Math.round(imageNaturalSize.width * effectiveZoom))}px`,
                              height: `${Math.max(1, Math.round(imageNaturalSize.height * effectiveZoom))}px`,
                            }
                          : { maxWidth: '100%', maxHeight: '100%' }
                      }
                      className="block bg-white shadow-md border border-slate-300/80 object-contain shrink-0 select-none"
                    />
                  </div>
                )}

              {/* Plain Text / Data Renderer */}
              {activeKind === 'text' && !loadError && textPreview && (
                <div className="min-h-full p-5 flex justify-center">
                  <div className="w-full max-w-4xl bg-white rounded-xl border border-slate-200 shadow-sm flex flex-col overflow-hidden">
                    <div className="px-4 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs text-slate-600">
                      <span className="font-medium truncate">{activeFileName}</span>
                      <span className="tabular-nums text-slate-500 shrink-0">
                        {formatPreviewMb(resolvedByteSize ?? activeItem.originalSizeBytes)}
                      </span>
                    </div>
                    <pre className="p-4 text-xs font-mono text-slate-800 leading-relaxed whitespace-pre-wrap break-words overflow-x-auto flex-1">
                      {textPreview.content || '(Empty file)'}
                    </pre>
                    {textPreview.truncated && (
                      <div className="px-4 py-2 bg-amber-50 border-t border-amber-200 text-[11px] text-amber-800">
                        Showing first 512 KB of{' '}
                        {formatPreviewMb(resolvedByteSize ?? activeItem.originalSizeBytes)}.
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Other Files Summary Card */}
              {activeKind === 'other' && !loadError && (
                <div className="h-full flex items-center justify-center p-6">
                  <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 shadow-md p-6 flex flex-col items-center text-center gap-3">
                    <div className="w-12 h-12 rounded-xl bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-600">
                      {['xls', 'xlsx'].includes(getFileExtensionLower(activeFileName)) ? (
                        <FileSpreadsheet className="w-6 h-6 text-emerald-600" />
                      ) : (
                        <FileIcon className="w-6 h-6 text-slate-500" />
                      )}
                    </div>
                    <div className="min-w-0 w-full">
                      <div
                        className="text-sm font-semibold text-slate-900 break-words"
                        title={activeFileName}
                      >
                        {activeFileName}
                      </div>
                      <div className="text-xs text-slate-500 mt-1">
                        {getReadableFileTypeLabel(activeFileName)}
                      </div>
                    </div>
                    <div className="w-full rounded-lg bg-slate-50 border border-slate-200 px-3.5 py-2.5 text-left space-y-1.5 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500">Size</span>
                        <span className="font-semibold text-slate-800 tabular-nums">
                          {formatPreviewMb(resolvedByteSize ?? activeItem.originalSizeBytes)}
                        </span>
                      </div>
                      {(activeItem.displayFolder || activeItem.savedDir) && (
                        <div className="flex items-start justify-between gap-3">
                          <span className="text-slate-500 shrink-0">Folder</span>
                          <span className="text-slate-700 font-mono text-[11px] text-right break-all">
                            {activeItem.displayFolder || activeItem.savedDir}
                          </span>
                        </div>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-400">
                      Inline preview is available for PDFs, images, and plain text files.
                    </p>
                    {canRevealInExplorer && revealTargetPath && (
                      <button
                        type="button"
                        onClick={() => {
                          void desktop?.revealInExplorer?.(revealTargetPath);
                        }}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 transition-colors"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        <span>Reveal in Explorer</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
              </div>
            </div>
          </div>
        </div>
      )}
    </OverlayPortal>
  );
};
