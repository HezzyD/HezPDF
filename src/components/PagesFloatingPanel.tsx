import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { Eye, EyeOff, GripHorizontal, GripVertical, Pin, PinOff, X } from 'lucide-react';
import {
  DistanceScale,
  ImportedPageGroup,
  MeasureSettings,
  PageDimension,
  PdfAnnotation,
} from '../types/pdf';
import { formatPageGroupRanges } from '../utils/pageGroups';
import {
  computePageAnnotationsSignature,
  drawAnnotationsOnThumbnailCanvas,
} from '../utils/thumbnailAnnotations';
import { OverlayPortal } from '../utils/uiStacking';

export interface CachedGroupThumbnail {
  dataUrl: string;
  width: number;
  height: number;
}

interface PagesFloatingPanelProps {
  open: boolean;
  pdfDoc: PDFDocumentProxy | null;
  isPdfDocReady: boolean;
  pdfDocRevision: number;
  pageTransformRevision: number;
  activeDocTabId: string | null;
  groups: ImportedPageGroup[];
  currentPage: number;
  pageDimensions: Record<number, PageDimension>;
  annotations: PdfAnnotation[];
  measureSettings: MeasureSettings;
  distanceScale: DistanceScale;
  isBusy: boolean;
  position: { x: number; y: number };
  isDetached: boolean;
  isPinned: boolean;
  isCollapsed: boolean;
  thumbnailCache: Map<string, CachedGroupThumbnail>;
  onDragMove: (x: number, y: number) => void;
  onDockBack: () => void;
  onTogglePin: () => void;
  onToggleCollapse: () => void;
  onClose: () => void;
  onJumpToPage: (pageNumber: number) => void;
  onReorderGroups: (fromIdx: number, toIdx: number) => void;
}

function buildThumbnailCacheKey(params: {
  tabId: string | null;
  group: ImportedPageGroup;
  firstPage: number;
  pageTransformRevision: number;
  dim?: PageDimension;
  annotSig: string;
}): string {
  const { tabId, group, firstPage, pageTransformRevision, dim, annotSig } = params;
  const pageKeyId = group.pageIds?.[0] ?? `p${firstPage}`;
  const rot = dim?.rotation ?? 0;
  const w = Math.round(dim?.width ?? 0);
  const h = Math.round(dim?.height ?? 0);
  return `${tabId || 'doc'}:${pageKeyId}:${pageTransformRevision}:${rot}:${w}x${h}:${annotSig}`;
}

export const PagesFloatingPanel: React.FC<PagesFloatingPanelProps> = ({
  open,
  pdfDoc,
  isPdfDocReady,
  pdfDocRevision,
  pageTransformRevision,
  activeDocTabId,
  groups,
  currentPage,
  pageDimensions,
  annotations,
  measureSettings,
  distanceScale,
  isBusy,
  position,
  isDetached,
  isPinned,
  isCollapsed,
  thumbnailCache,
  onDragMove,
  onDockBack,
  onTogglePin,
  onToggleCollapse,
  onClose,
  onJumpToPage,
  onReorderGroups,
}) => {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const headerDragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const [thumbRenderTick, setThumbRenderTick] = useState(0);

  // Pointer-based drag-and-drop state for reordering group cards
  const [dragState, setDragState] = useState<{
    fromIdx: number;
    groupId: string;
    pointerX: number;
    pointerY: number;
    dropGapIdx: number;
  } | null>(null);

  const pendingPressRef = useRef<{
    pointerId: number;
    fromIdx: number;
    groupId: string;
    firstPage: number | null;
    startX: number;
    startY: number;
    didDrag: boolean;
  } | null>(null);

  const dragStateRef = useRef(dragState);
  dragStateRef.current = dragState;
  const groupsRef = useRef(groups);
  groupsRef.current = groups;
  const onJumpToPageRef = useRef(onJumpToPage);
  onJumpToPageRef.current = onJumpToPage;
  const onReorderGroupsRef = useRef(onReorderGroups);
  onReorderGroupsRef.current = onReorderGroups;

  const lastThumbByBaseKeyRef = useRef<Record<string, CachedGroupThumbnail>>({});

  const annotationsByPage = useMemo(() => {
    const map = new Map<number, PdfAnnotation[]>();
    for (const a of annotations) {
      const list = map.get(a.pageNumber);
      if (list) list.push(a);
      else map.set(a.pageNumber, [a]);
    }
    return map;
  }, [annotations]);

  const cardMetaList = useMemo(
    () =>
      groups.map((group) => {
        const firstPage = group.pageNumbers.length > 0 ? group.pageNumbers[0] : null;
        const dim = firstPage !== null ? pageDimensions[firstPage] : undefined;
        const pageAnnots = firstPage !== null ? annotationsByPage.get(firstPage) || [] : [];
        const annotSig =
          firstPage !== null
            ? computePageAnnotationsSignature(pageAnnots, measureSettings, distanceScale)
            : 'none';
        const pageKeyId = group.pageIds?.[0] ?? (firstPage !== null ? `p${firstPage}` : 'none');
        const baseFallbackKey = `${activeDocTabId || 'doc'}:${group.id}:${pageKeyId}:${dim?.rotation ?? 0}`;
        const cacheKey =
          firstPage !== null
            ? buildThumbnailCacheKey({
                tabId: activeDocTabId,
                group,
                firstPage,
                pageTransformRevision,
                dim,
                annotSig,
              })
            : null;
        return {
          group,
          firstPage,
          dim,
          pageAnnots,
          baseFallbackKey,
          cacheKey,
        };
      }),
    [
      groups,
      pageDimensions,
      annotationsByPage,
      measureSettings,
      distanceScale,
      activeDocTabId,
      pageTransformRevision,
    ]
  );

  // Clamp undocked panel position inside viewport bounds when window resizes
  useEffect(() => {
    if (!open || !isDetached) return;
    const clampToViewport = () => {
      const width = panelRef.current?.offsetWidth || 312;
      const clampedX = Math.max(8, Math.min(Math.max(8, window.innerWidth - width - 8), position.x));
      const clampedY = Math.max(8, Math.min(Math.max(8, window.innerHeight - 52), position.y));
      if (clampedX !== position.x || clampedY !== position.y) {
        onDragMove(clampedX, clampedY);
      }
    };
    window.addEventListener('resize', clampToViewport);
    return () => window.removeEventListener('resize', clampToViewport);
  }, [open, isDetached, position.x, position.y, onDragMove]);

  // Render and cache lightweight top-25% thumbnails (PDF page + live annotations)
  useEffect(() => {
    if (!open || isCollapsed || !pdfDoc || !isPdfDocReady) return;

    const missing = cardMetaList.filter(
      (item): item is typeof item & { firstPage: number; cacheKey: string } =>
        item.firstPage !== null &&
        item.cacheKey !== null &&
        !thumbnailCache.has(item.cacheKey)
    );
    if (missing.length === 0) return;

    let cancelled = false;
    let activeTask: RenderTask | null = null;

    const run = async () => {
      for (const item of missing) {
        if (cancelled) break;
        if (thumbnailCache.has(item.cacheKey)) continue;
        if (item.firstPage < 1 || item.firstPage > pdfDoc.numPages) continue;

        try {
          const page = await pdfDoc.getPage(item.firstPage);
          if (cancelled) break;

          const baseVp = page.getViewport({ scale: 1 });
          const targetWidth = 264;
          const thumbScale = Math.max(
            0.2,
            Math.min(0.85, targetWidth / Math.max(1, baseVp.width))
          );
          const vp = page.getViewport({ scale: thumbScale });

          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(vp.width));
          canvas.height = Math.max(1, Math.round(vp.height));
          const ctx = canvas.getContext('2d');
          if (!ctx) continue;

          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, canvas.width, canvas.height);

          const task = page.render({ canvas, canvasContext: ctx, viewport: vp });
          activeTask = task;
          await task.promise;
          activeTask = null;

          if (cancelled) break;

          if (item.pageAnnots.length > 0) {
            await drawAnnotationsOnThumbnailCanvas({
              ctx,
              pageAnnotations: item.pageAnnots,
              canvasWidth: canvas.width,
              canvasHeight: canvas.height,
              baseWidthPt: baseVp.width,
              baseHeightPt: baseVp.height,
              measureSettings,
              distanceScale,
            });
          }

          if (cancelled) break;

          const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
          if (thumbnailCache.size >= 140) {
            const oldestKey = thumbnailCache.keys().next().value;
            if (oldestKey) thumbnailCache.delete(oldestKey);
          }
          const entry: CachedGroupThumbnail = {
            dataUrl,
            width: canvas.width,
            height: canvas.height,
          };
          thumbnailCache.set(item.cacheKey, entry);
          lastThumbByBaseKeyRef.current[item.baseFallbackKey] = entry;
          setThumbRenderTick((n) => n + 1);
        } catch (err) {
          activeTask = null;
          if (!cancelled) {
            const name = (err as Error)?.name;
            if (name !== 'RenderingCancelledException') {
              // Ignore transient cancellations during rapid doc swaps
            }
          }
        }
      }
    };

    void run();

    return () => {
      cancelled = true;
      if (activeTask) {
        try {
          activeTask.cancel();
        } catch {
          // ignore
        }
      }
    };
  }, [
    open,
    isCollapsed,
    pdfDoc,
    isPdfDocReady,
    pdfDocRevision,
    cardMetaList,
    thumbnailCache,
    measureSettings,
    distanceScale,
  ]);

  // Clear drag state if panel closes or collapses
  useEffect(() => {
    if (!open || isCollapsed) {
      pendingPressRef.current = null;
      setDragState(null);
    }
  }, [open, isCollapsed]);

  // Global pointer tracking for click-to-jump vs drag-to-reorder
  const [isTrackingPointer, setIsTrackingPointer] = useState(false);

  useEffect(() => {
    if (!isTrackingPointer) return;

    let rafId = 0;

    const computeDropGap = (clientY: number): number => {
      const list = groupsRef.current;
      for (let i = 0; i < list.length; i++) {
        const el = cardRefs.current[list[i].id];
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        const midY = rect.top + rect.height / 2;
        if (clientY < midY) {
          return i;
        }
      }
      return list.length;
    };

    const tickAutoScroll = () => {
      const ds = dragStateRef.current;
      const container = listScrollRef.current;
      if (ds && container) {
        const cRect = container.getBoundingClientRect();
        const edgeZone = 34;
        let delta = 0;
        if (ds.pointerY < cRect.top + edgeZone) {
          delta = -Math.max(3, Math.round(((cRect.top + edgeZone - ds.pointerY) / edgeZone) * 9));
        } else if (ds.pointerY > cRect.bottom - edgeZone) {
          delta = Math.max(3, Math.round(((ds.pointerY - (cRect.bottom - edgeZone)) / edgeZone) * 9));
        }
        if (delta !== 0) {
          container.scrollTop += delta;
          const nextGap = computeDropGap(ds.pointerY);
          setDragState((prev) => (prev ? { ...prev, dropGapIdx: nextGap } : null));
        }
      }
      rafId = window.requestAnimationFrame(tickAutoScroll);
    };

    rafId = window.requestAnimationFrame(tickAutoScroll);

    const handlePointerMove = (e: PointerEvent) => {
      const press = pendingPressRef.current;
      if (!press || e.pointerId !== press.pointerId) return;

      if (!press.didDrag) {
        if (groupsRef.current.length <= 1 || isBusy) {
          return;
        }
        const dist = Math.hypot(e.clientX - press.startX, e.clientY - press.startY);
        if (dist < 5) return;
        press.didDrag = true;
      }

      const nextGap = computeDropGap(e.clientY);
      setDragState({
        fromIdx: press.fromIdx,
        groupId: press.groupId,
        pointerX: e.clientX,
        pointerY: e.clientY,
        dropGapIdx: nextGap,
      });
    };

    const handlePointerUp = (e: PointerEvent) => {
      const press = pendingPressRef.current;
      if (!press || e.pointerId !== press.pointerId) return;

      const ds = dragStateRef.current;
      pendingPressRef.current = null;
      setDragState(null);
      setIsTrackingPointer(false);

      if (!press.didDrag) {
        if (press.firstPage !== null && press.firstPage >= 1) {
          onJumpToPageRef.current(press.firstPage);
        }
        return;
      }

      if (ds) {
        const targetIdx = ds.dropGapIdx > ds.fromIdx ? ds.dropGapIdx - 1 : ds.dropGapIdx;
        if (targetIdx !== ds.fromIdx) {
          onReorderGroupsRef.current(ds.fromIdx, targetIdx);
        }
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && pendingPressRef.current?.didDrag) {
        e.preventDefault();
        e.stopImmediatePropagation();
        pendingPressRef.current = null;
        setDragState(null);
        setIsTrackingPointer(false);
      }
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      window.removeEventListener('keydown', handleKeyDown, { capture: true });
    };
  }, [isTrackingPointer, isBusy]);

  const handleHeaderPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const rect = panelRef.current?.getBoundingClientRect();
    headerDragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: rect ? rect.left : position.x,
      origY: rect ? rect.top : position.y,
    };
  };

  const handleHeaderPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!headerDragRef.current) return;
    const width = panelRef.current?.offsetWidth || 308;
    const dx = e.clientX - headerDragRef.current.startX;
    const dy = e.clientY - headerDragRef.current.startY;
    const nextX = Math.max(
      8,
      Math.min(Math.max(8, window.innerWidth - width - 8), headerDragRef.current.origX + dx)
    );
    const nextY = Math.max(
      8,
      Math.min(Math.max(8, window.innerHeight - 48), headerDragRef.current.origY + dy)
    );
    onDragMove(nextX, nextY);
  };

  const handleHeaderPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (headerDragRef.current) {
      headerDragRef.current = null;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
  };

  const draggedGroup = dragState ? groups[dragState.fromIdx] : null;
  const activeDropGap =
    dragState &&
    dragState.dropGapIdx !== dragState.fromIdx &&
    dragState.dropGapIdx !== dragState.fromIdx + 1
      ? dragState.dropGapIdx
      : null;

  // Keep thumbRenderTick referenced so React re-reads cached entries cleanly
  void thumbRenderTick;

  return (
    <OverlayPortal id="pages-floating-panel" open={open}>
      {({ zIndex, bringToFront }) => (
        <div
          ref={panelRef}
          data-pages-floating-panel="true"
          data-overlay-floating="true"
          onPointerDownCapture={bringToFront}
          style={{ top: position.y, left: position.x, zIndex }}
          className="fixed w-[312px] max-w-[calc(100vw-16px)] select-none pointer-events-auto"
        >
          {/* Top Bar: Left = grab handle + "Pages"; Right (right to left) = Close (X), Dock (when undocked), Pin, Eye */}
          <div
            onPointerDown={handleHeaderPointerDown}
            onPointerMove={handleHeaderPointerMove}
            onPointerUp={handleHeaderPointerUp}
            onPointerCancel={handleHeaderPointerUp}
            title="Drag to move Pages panel"
            className={`flex items-center justify-between px-2.5 py-1.5 bg-slate-100 border border-slate-300 shadow-md cursor-grab active:cursor-grabbing ${
              isCollapsed ? 'rounded-lg' : 'rounded-t-lg'
            }`}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <GripHorizontal className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span className="text-xs font-semibold text-slate-800 tracking-tight truncate">
                Pages
              </span>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={onToggleCollapse}
                title={isCollapsed ? 'Expand Pages panel' : 'Collapse Pages panel to top bar'}
                aria-label={isCollapsed ? 'Expand Pages panel' : 'Collapse Pages panel'}
                aria-pressed={isCollapsed}
                className={`p-1 rounded border transition-colors ${
                  isCollapsed
                    ? 'bg-blue-600 text-white border-blue-600 hover:bg-blue-700'
                    : 'bg-white text-slate-600 border-slate-300 hover:text-blue-700 hover:border-blue-300 hover:bg-blue-50'
                }`}
              >
                {isCollapsed ? (
                  <EyeOff className="w-3.5 h-3.5" />
                ) : (
                  <Eye className="w-3.5 h-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={onTogglePin}
                title={
                  isPinned
                    ? 'Pinned — stays open when clicking outside'
                    : 'Unpinned — closes when clicking outside'
                }
                aria-label={isPinned ? 'Unpin Pages panel' : 'Pin Pages panel'}
                aria-pressed={isPinned}
                className={`p-1 rounded border transition-colors ${
                  isPinned
                    ? 'bg-blue-600 text-white border-blue-600 hover:bg-blue-700'
                    : 'bg-white text-slate-500 border-slate-300 hover:text-slate-900 hover:bg-slate-50'
                }`}
              >
                {isPinned ? <Pin className="w-3.5 h-3.5" /> : <PinOff className="w-3.5 h-3.5" />}
              </button>
              {isDetached && (
                <button
                  type="button"
                  onClick={onDockBack}
                  title="Dock back to Pages ribbon button"
                  className="px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:text-slate-900 bg-white border border-slate-300 rounded hover:bg-slate-50"
                >
                  Dock
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                title="Close Pages panel"
                aria-label="Close Pages panel"
                className="p-1 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-200/80 transition-colors"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Panel Body (hidden when collapsed via Eye button) */}
          {!isCollapsed && (
            <div className="bg-white border-x border-b border-slate-300 rounded-b-lg shadow-2xl overflow-hidden">
              <div
                ref={listScrollRef}
                className="max-h-[min(440px,calc(100vh-140px))] overflow-y-auto p-2 space-y-1.5"
              >
                {cardMetaList.length === 0 ? (
                  <div className="py-6 text-center text-xs text-slate-400">
                    No document pages loaded.
                  </div>
                ) : (
                  cardMetaList.map(({ group, firstPage, dim, baseFallbackKey, cacheKey }, idx) => {
                    const exactThumb = cacheKey ? thumbnailCache.get(cacheKey) : undefined;
                    if (exactThumb) {
                      lastThumbByBaseKeyRef.current[baseFallbackKey] = exactThumb;
                    }
                    const thumb = exactThumb ?? lastThumbByBaseKeyRef.current[baseFallbackKey];
                    const hasPages = group.pageNumbers.length > 0 && firstPage !== null;
                    const containsCurrentPage = group.pageNumbers.includes(currentPage);
                    const isDragged = dragState?.groupId === group.id;

                    const rangeText = !hasPages
                      ? 'No pages left'
                      : group.pageNumbers.length === 1
                      ? `Page ${group.pageNumbers[0]}`
                      : `Pages ${formatPageGroupRanges(group.pageNumbers)}`;

                    const countText =
                      group.pageCount === 1 ? '1 page' : `${group.pageCount} pages`;

                    const showIndicatorBefore = activeDropGap === idx;
                    const showIndicatorAfter =
                      idx === cardMetaList.length - 1 && activeDropGap === cardMetaList.length;

                    const aspectRatioStr = thumb
                      ? `${thumb.width} / ${Math.max(1, thumb.height * 0.25)}`
                      : dim
                      ? `${dim.width} / ${Math.max(1, dim.height * 0.25)}`
                      : '34 / 11';

                    return (
                      <React.Fragment key={group.id}>
                        {showIndicatorBefore && (
                          <div
                            aria-hidden="true"
                            className="relative flex items-center py-0.5 pointer-events-none"
                          >
                            <div className="w-2 h-2 rounded-full bg-blue-600 shrink-0" />
                            <div className="flex-1 h-0.5 bg-blue-600" />
                            <div className="w-2 h-2 rounded-full bg-blue-600 shrink-0" />
                          </div>
                        )}

                        <div
                          ref={(el) => {
                            cardRefs.current[group.id] = el;
                          }}
                          data-pages-group-card={group.id}
                          onPointerDown={(e) => {
                            if (e.button !== 0) return;
                            e.preventDefault();
                            pendingPressRef.current = {
                              pointerId: e.pointerId,
                              fromIdx: idx,
                              groupId: group.id,
                              firstPage,
                              startX: e.clientX,
                              startY: e.clientY,
                              didDrag: false,
                            };
                            setIsTrackingPointer(true);
                          }}
                          title={
                            hasPages
                              ? groups.length > 1
                                ? `Click to jump to Page ${firstPage} · Drag to reorder group`
                                : `Click to jump to Page ${firstPage}`
                              : 'No pages left in this group'
                          }
                          className={`group rounded-md border p-2 transition-colors ${
                            groups.length > 1 && !isBusy
                              ? 'cursor-pointer active:cursor-grabbing'
                              : hasPages
                              ? 'cursor-pointer'
                              : 'cursor-default opacity-65'
                          } ${
                            isDragged
                              ? 'border-blue-400 bg-blue-50/40 opacity-45 ring-1 ring-blue-300'
                              : containsCurrentPage
                              ? 'border-blue-400 bg-blue-50/50 hover:bg-blue-50/80'
                              : 'border-slate-200 bg-slate-50/60 hover:border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          {/* Header metadata row */}
                          <div className="flex items-start justify-between gap-2 mb-1.5">
                            <div className="flex items-center gap-1.5 min-w-0">
                              {groups.length > 1 && (
                                <GripVertical className="w-3.5 h-3.5 text-slate-400 group-hover:text-slate-600 shrink-0" />
                              )}
                              <span className="text-xs font-semibold text-slate-800 truncate">
                                {group.fileName}
                              </span>
                            </div>
                            <div className="text-[10px] text-slate-500 text-right tabular-nums whitespace-nowrap shrink-0 leading-tight">
                              <div className="font-medium text-slate-700">{rangeText}</div>
                              <div className="text-slate-400">{countText}</div>
                            </div>
                          </div>

                          {/* Top ~25% Thumbnail Crop */}
                          {hasPages ? (
                            <div
                              style={{ aspectRatio: aspectRatioStr }}
                              className="w-full max-h-24 overflow-hidden rounded border border-slate-200 bg-white relative"
                            >
                              {thumb ? (
                                <img
                                  src={thumb.dataUrl}
                                  alt={`${group.fileName} page ${firstPage} preview`}
                                  draggable={false}
                                  className="w-full h-auto block pointer-events-none select-none"
                                />
                              ) : (
                                <div className="w-full h-full bg-slate-100 animate-pulse" />
                              )}
                            </div>
                          ) : (
                            <div className="w-full py-2 rounded border border-dashed border-slate-200 bg-white text-center text-[11px] text-slate-400">
                              No pages left
                            </div>
                          )}
                        </div>

                        {showIndicatorAfter && (
                          <div
                            aria-hidden="true"
                            className="relative flex items-center py-0.5 pointer-events-none"
                          >
                            <div className="w-2 h-2 rounded-full bg-blue-600 shrink-0" />
                            <div className="flex-1 h-0.5 bg-blue-600" />
                            <div className="w-2 h-2 rounded-full bg-blue-600 shrink-0" />
                          </div>
                        )}
                      </React.Fragment>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {/* Floating drag ghost indicator while dragging a group card */}
          {dragState && draggedGroup && (
            <div
              style={{
                left: dragState.pointerX + 12,
                top: dragState.pointerY + 10,
                zIndex: zIndex + 5,
              }}
              className="fixed pointer-events-none px-2.5 py-1.5 rounded-md bg-slate-900/90 text-white shadow-xl text-[11px] font-medium flex items-center gap-2 max-w-[240px]"
            >
              <GripVertical className="w-3 h-3 text-slate-300 shrink-0" />
              <span className="truncate">{draggedGroup.fileName}</span>
              <span className="text-slate-300 tabular-nums shrink-0">
                ({draggedGroup.pageCount}p)
              </span>
            </div>
          )}
        </div>
      )}
    </OverlayPortal>
  );
};
