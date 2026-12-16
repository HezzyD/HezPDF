import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Loader2, Pause, Play, X } from 'lucide-react';
import {
  BackgroundPageCacheProgress,
  BackgroundSanitizeProgress,
  BackgroundSnapIndexProgress,
  MemoryBreakdownSnapshot,
} from '../types/pdf';
import {
  getDesktopBridge,
  type DesktopHardwareInfo,
  type DesktopRenderEngineStatus,
} from '../utils/desktopBridge';
import { useUiPanelSnap } from '../hooks/useUiPanelSnap';

export interface BackgroundActivityPillProps {
  sanitizeProgress: BackgroundSanitizeProgress | null;
  cacheProgress: BackgroundPageCacheProgress | null;
  snapProgress: BackgroundSnapIndexProgress | null;
  saveActivity?: { active: boolean; fileName: string } | null;
  memoryBreakdown?: MemoryBreakdownSnapshot | null;
  onResetGpuCrashCap?: () => void;
  hasDocument: boolean;
  isCachePaused?: boolean;
  onToggleCachePaused?: () => void;
  manualOpen?: boolean;
  onDismissManual?: () => void;
  hardwareInfo?: DesktopHardwareInfo | null;
  renderEngineStatus?: DesktopRenderEngineStatus | null;
  ramBudgetMode?: 'auto' | 'manual';
  onPopoverOpenChange?: (open: boolean) => void;
}

const DRAG_THRESHOLD_PX = 5;
const VIEWPORT_MARGIN_PX = 8;
const AUTO_HIDE_DELAY_MS = 1500;
const TASK_SHOW_DELAY_MS = 500;

interface ActiveTaskRow {
  id: 'sanitize' | 'snap' | 'cache';
  label: string;
  metric: string;
  fraction: number;
}

function useDelayedBoolean(active: boolean, delayMs: number): boolean {
  const [visible, setVisible] = useState<boolean>(false);

  useEffect(() => {
    if (!active) {
      setVisible(false);
      return;
    }
    const timerId = window.setTimeout(() => {
      setVisible(true);
    }, delayMs);
    return () => window.clearTimeout(timerId);
  }, [active, delayMs]);

  return active && visible;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function formatMbNumber(bytes: number): number {
  return Math.max(0, Math.round(bytes / (1024 * 1024)));
}

function formatVramCompact(bytes: number): string {
  const safe = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  if (safe >= 1024 * 1024 * 1024) {
    return `${(safe / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  return `${formatMbNumber(safe)} MB`;
}

function formatElapsedSeconds(startedAt: number, endAt: number): string {
  const secs = Math.max(0, (endAt - startedAt) / 1000);
  return secs >= 10 ? `${Math.round(secs)}s` : `${secs.toFixed(1)}s`;
}

function clampPositionToViewport(
  x: number,
  y: number,
  width: number,
  height: number
): { x: number; y: number } {
  if (typeof window === 'undefined') return { x, y };
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const maxX = Math.max(VIEWPORT_MARGIN_PX, window.innerWidth - safeW - VIEWPORT_MARGIN_PX);
  const maxY = Math.max(VIEWPORT_MARGIN_PX, window.innerHeight - safeH - VIEWPORT_MARGIN_PX);
  return {
    x: Math.round(Math.max(VIEWPORT_MARGIN_PX, Math.min(maxX, x))),
    y: Math.round(Math.max(VIEWPORT_MARGIN_PX, Math.min(maxY, y))),
  };
}

export const BackgroundActivityPill: React.FC<BackgroundActivityPillProps> = React.memo(
  ({
    sanitizeProgress,
    cacheProgress,
    snapProgress,
    saveActivity = null,
    memoryBreakdown = null,
    onResetGpuCrashCap,
    hasDocument,
    isCachePaused = false,
    onToggleCachePaused,
    manualOpen = false,
    onDismissManual,
    hardwareInfo = null,
    renderEngineStatus = null,
    ramBudgetMode,
    onPopoverOpenChange,
  }) => {
    const [popoverOpen, setPopoverOpen] = useState(false);

    useEffect(() => {
      onPopoverOpenChange?.(popoverOpen);
      return () => {
        if (popoverOpen) {
          onPopoverOpenChange?.(false);
        }
      };
    }, [popoverOpen, onPopoverOpenChange]);
    const [nowMs, setNowMs] = useState<number>(() => Date.now());
    const [autoVisible, setAutoVisible] = useState<boolean>(hasDocument);
    const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
    const [isDragging, setIsDragging] = useState<boolean>(false);
    const [popoverPlacement, setPopoverPlacement] = useState<{
      vertical: 'above' | 'below';
      horizontal: 'right' | 'left';
    }>({ vertical: 'above', horizontal: 'right' });

    const rootRef = useRef<HTMLDivElement | null>(null);
    const suppressNextClickRef = useRef<boolean>(false);
    const prevManualOpenRef = useRef<boolean>(manualOpen);
    const prevHasDocumentRef = useRef<boolean>(hasDocument);
    const dragStateRef = useRef<{
      pointerId: number;
      startX: number;
      startY: number;
      origLeft: number;
      origTop: number;
      width: number;
      height: number;
      active: boolean;
    } | null>(null);

    const isSanitizing = sanitizeProgress?.status === 'running';
    const hasSanitizeError = sanitizeProgress?.status === 'error';
    const isCaching = Boolean(cacheProgress?.isRunning) && !isCachePaused;
    const isSnapping = Boolean(snapProgress?.isRunning);

    const showSanitizing = useDelayedBoolean(isSanitizing, TASK_SHOW_DELAY_MS);
    const showCaching = useDelayedBoolean(isCaching, TASK_SHOW_DELAY_MS);
    const showSnapping = useDelayedBoolean(isSnapping, TASK_SHOW_DELAY_MS);

    const activeTaskRows: ActiveTaskRow[] = [];
    if (showSanitizing && sanitizeProgress) {
      const fraction = clamp01(sanitizeProgress.fraction);
      activeTaskRows.push({
        id: 'sanitize',
        label: 'Preparing PDF',
        metric: `${Math.round(fraction * 100)}%`,
        fraction,
      });
    }
    if (showSnapping && snapProgress) {
      const fraction =
        snapProgress.total > 0 ? clamp01(snapProgress.completed / snapProgress.total) : 0;
      activeTaskRows.push({
        id: 'snap',
        label: 'Indexing snap lines',
        metric: `${snapProgress.completed}/${snapProgress.total}`,
        fraction,
      });
    }
    if (showCaching && cacheProgress) {
      if (cacheProgress.stage === 'l1-preload') {
        const fraction =
          cacheProgress.ramBudgetBytes > 0
            ? clamp01(cacheProgress.ramUsedBytes / cacheProgress.ramBudgetBytes)
            : cacheProgress.totalPages > 0
            ? clamp01(cacheProgress.l1ReadyPages / cacheProgress.totalPages)
            : 0;
        activeTaskRows.push({
          id: 'cache',
          label: 'Preloading hi-res',
          metric: `${cacheProgress.l1ReadyPages} ${
            cacheProgress.l1ReadyPages === 1 ? 'page' : 'pages'
          }`,
          fraction,
        });
      } else {
        const fraction =
          cacheProgress.totalPages > 0
            ? clamp01(cacheProgress.l2ReadyPages / cacheProgress.totalPages)
            : 0;
        activeTaskRows.push({
          id: 'cache',
          label: 'Caching pages',
          metric: `${cacheProgress.l2ReadyPages}/${cacheProgress.totalPages}`,
          fraction,
        });
      }
    }

    const isSaving = Boolean(saveActivity?.active);
    const activeTaskCount = activeTaskRows.length + (isSaving ? 1 : 0);
    const hasActiveWork = isSaving || showSanitizing || showCaching || showSnapping;
    const isVisible =
      hasDocument &&
      (hasActiveWork || hasSanitizeError || isCachePaused || manualOpen || autoVisible);
    const showManualDismiss = Boolean(manualOpen && !hasActiveWork);

    const {
      touchingEdges,
      flatCorners,
      beginDrag,
      applyDrag,
      endDrag,
    } = useUiPanelSnap({
      id: 'background-activity-pill',
      enabled: isVisible,
      panelRef: rootRef,
      isModalWithBackdrop: false,
      defaultSize: { width: hasActiveWork ? 256 : 168, height: 34 },
      position: dragPos,
      onPositionChange: (pos) => {
        setDragPos(pos);
      },
    });

    // Track document open/close transitions
    useEffect(() => {
      const wasOpen = prevHasDocumentRef.current;
      prevHasDocumentRef.current = hasDocument;
      if (!hasDocument) {
        setPopoverOpen(false);
        setAutoVisible(false);
      } else if (!wasOpen) {
        setAutoVisible(true);
      }
    }, [hasDocument]);

    // Immediately hide if user turned off manualOpen from Settings while idle
    useEffect(() => {
      const wasManual = prevManualOpenRef.current;
      prevManualOpenRef.current = manualOpen;
      if (wasManual && !manualOpen && !hasActiveWork && !hasSanitizeError && !isCachePaused) {
        setAutoVisible(false);
        setPopoverOpen(false);
      }
    }, [manualOpen, hasActiveWork, hasSanitizeError, isCachePaused]);

    // Auto-show when >500ms work starts or an error occurs; auto-hide 1500ms after all jobs become idle
    useEffect(() => {
      if (!hasDocument) return;
      if (hasActiveWork || hasSanitizeError || isCachePaused) {
        setAutoVisible(true);
        return;
      }
      if (popoverOpen || !autoVisible) return;
      const timerId = window.setTimeout(() => {
        setAutoVisible(false);
      }, AUTO_HIDE_DELAY_MS);
      return () => window.clearTimeout(timerId);
    }, [hasDocument, hasActiveWork, hasSanitizeError, isCachePaused, popoverOpen, autoVisible]);

    useEffect(() => {
      if (!popoverOpen || !isSanitizing) return;
      setNowMs(Date.now());
      const id = window.setInterval(() => setNowMs(Date.now()), 500);
      return () => window.clearInterval(id);
    }, [popoverOpen, isSanitizing]);

    useEffect(() => {
      if (!popoverOpen) return;
      const handlePointerDown = (e: PointerEvent) => {
        const target = e.target as Node | null;
        if (rootRef.current && target && !rootRef.current.contains(target)) {
          setPopoverOpen(false);
        }
      };
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          setPopoverOpen(false);
        }
      };
      document.addEventListener('pointerdown', handlePointerDown, true);
      window.addEventListener('keydown', handleKeyDown);
      return () => {
        document.removeEventListener('pointerdown', handlePointerDown, true);
        window.removeEventListener('keydown', handleKeyDown);
      };
    }, [popoverOpen]);

    // Clamp dragged position when pill width/mode changes while open
    const reclampDraggedPosition = useCallback(() => {
      setDragPos((prev) => {
        if (!prev || !rootRef.current) return prev;
        const rect = rootRef.current.getBoundingClientRect();
        const clamped = clampPositionToViewport(prev.x, prev.y, rect.width, rect.height);
        if (clamped.x === prev.x && clamped.y === prev.y) return prev;
        return clamped;
      });
    }, []);

    useLayoutEffect(() => {
      if (!isVisible || !dragPos) return;
      reclampDraggedPosition();
    }, [
      isVisible,
      hasActiveWork,
      activeTaskCount,
      showManualDismiss,
      dragPos !== null,
      reclampDraggedPosition,
    ]);

    // Compute smart popover alignment so it stays inside the viewport wherever the pill is dragged
    useLayoutEffect(() => {
      if (!popoverOpen || !rootRef.current || typeof window === 'undefined') return;
      const rect = rootRef.current.getBoundingClientRect();
      const vertical: 'above' | 'below' = rect.top < 340 ? 'below' : 'above';
      const horizontal: 'right' | 'left' = rect.right < 336 ? 'left' : 'right';
      setPopoverPlacement((prev) =>
        prev.vertical === vertical && prev.horizontal === horizontal
          ? prev
          : { vertical, horizontal }
      );
    }, [popoverOpen, dragPos, activeTaskCount]);

    // Pointer-event dragging with 5px threshold before entering drag mode
    const handlePillPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-pill-no-drag="true"]')) return;
      const rootEl = rootRef.current;
      if (!rootEl) return;

      const rect = rootEl.getBoundingClientRect();
      dragStateRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        origLeft: rect.left,
        origTop: rect.top,
        width: rect.width,
        height: rect.height,
        active: false,
      };
      suppressNextClickRef.current = false;

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const st = dragStateRef.current;
        if (!st || moveEvent.pointerId !== st.pointerId) return;
        const dx = moveEvent.clientX - st.startX;
        const dy = moveEvent.clientY - st.startY;
        if (!st.active) {
          if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
          st.active = true;
          suppressNextClickRef.current = true;
          setIsDragging(true);
          beginDrag(st.origLeft, st.origTop);
        }
        const snappedPos = applyDrag(
          st.origLeft + dx,
          st.origTop + dy,
          moveEvent.ctrlKey
        );
        setDragPos(snappedPos);
      };

      const finishDrag = (endEvent: PointerEvent) => {
        const st = dragStateRef.current;
        if (!st || endEvent.pointerId !== st.pointerId) return;
        const wasActive = st.active;
        dragStateRef.current = null;
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', finishDrag);
        window.removeEventListener('pointercancel', finishDrag);
        if (wasActive) {
          endDrag();
          setIsDragging(false);
          window.setTimeout(() => {
            suppressNextClickRef.current = false;
          }, 0);
        }
      };

      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', finishDrag);
      window.addEventListener('pointercancel', finishDrag);
    }, [beginDrag, applyDrag, endDrag]);

    const handleTogglePopover = useCallback(() => {
      if (suppressNextClickRef.current) {
        suppressNextClickRef.current = false;
        return;
      }
      setPopoverOpen((prev) => !prev);
    }, []);

    const handleDismissMonitor = useCallback(() => {
      setPopoverOpen(false);
      setAutoVisible(false);
      onDismissManual?.();
    }, [onDismissManual]);

    if (!isVisible) return null;

    // Section 1: PDF Preparation metrics
    const sanitizePct = sanitizeProgress
      ? sanitizeProgress.status === 'done'
        ? 100
        : Math.round(clamp01(sanitizeProgress.fraction) * 100)
      : 100;
    const sanitizeElapsedLabel = sanitizeProgress
      ? isSanitizing
        ? formatElapsedSeconds(sanitizeProgress.startedAt, nowMs)
        : sanitizeProgress.finishedAt
        ? `Ready · ${formatElapsedSeconds(sanitizeProgress.startedAt, sanitizeProgress.finishedAt)}`
        : hasSanitizeError
        ? 'Warning'
        : 'Ready'
      : 'Ready';

    // Section 2: Page Cache & Memory metrics (prefer live Total-Tab breakdown when available)
    const totalPages = cacheProgress?.totalPages ?? snapProgress?.total ?? 0;
    const l2Ready = cacheProgress?.l2ReadyPages ?? 0;
    const l3Spilled =
      memoryBreakdown?.buckets.l2SpilledCount ?? cacheProgress?.l3SpilledPages ?? 0;
    const warmTileCount = memoryBreakdown?.buckets.warmZoomTilesCount ?? 0;
    const warmTileSpilled = memoryBreakdown?.buckets.warmZoomTilesSpilledCount ?? 0;
    const snapSpilled = memoryBreakdown?.buckets.snapSpilledPages ?? 0;

    const totalRamUsedBytes =
      memoryBreakdown?.estimatedTotalRamBytes ?? cacheProgress?.ramUsedBytes ?? 0;
    const totalRamTargetBytes =
      memoryBreakdown?.targetTotalRamBytes ?? cacheProgress?.ramBudgetBytes ?? 0;
    const ramUsedMb = formatMbNumber(totalRamUsedBytes);
    const ramBudgetMb = formatMbNumber(totalRamTargetBytes);
    const ramBarPct =
      totalRamTargetBytes > 0
        ? Math.round(clamp01(totalRamUsedBytes / totalRamTargetBytes) * 100)
        : 0;
    const overBudgetWarning = Boolean(memoryBreakdown?.overBudgetWarning);

    const gpu = memoryBreakdown?.gpu ?? null;
    const gpuUsedMb = gpu ? formatMbNumber(gpu.usedBytes) : 0;
    const gpuCapMb = gpu ? formatMbNumber(gpu.capBytes) : 0;
    const gpuCrashCutActive = Boolean(gpu?.crashCutActive);
    const gpuCutPct =
      gpu && gpu.baseCapBytes > 0 && gpu.capBytes < gpu.baseCapBytes
        ? Math.round((1 - gpu.capBytes / gpu.baseCapBytes) * 100)
        : 0;

    const hasIncompleteL2Cache = Boolean(
      cacheProgress &&
        cacheProgress.totalPages > 0 &&
        cacheProgress.l2ReadyPages < cacheProgress.totalPages
    );
    const showPausedChip = Boolean(
      !hasActiveWork && !hasSanitizeError && isCachePaused && hasIncompleteL2Cache
    );

    // Section 3: Snap Target Indexing metrics
    const snapTotal = snapProgress?.total ?? 0;
    const snapCompleted = snapProgress?.completed ?? 0;
    const snapDone = snapTotal > 0 && snapCompleted >= snapTotal && !isSnapping;
    const snapBarPct =
      snapTotal > 0 ? Math.round(clamp01(snapCompleted / snapTotal) * 100) : 0;

    const popoverPositionClasses = `${
      popoverPlacement.vertical === 'below' ? 'top-full mt-2' : 'bottom-full mb-2'
    } ${popoverPlacement.horizontal === 'left' ? 'left-0' : 'right-0'}`;

    return (
      <div
        ref={rootRef}
        style={dragPos ? { left: dragPos.x, top: dragPos.y } : undefined}
        className={`${
          dragPos ? 'fixed' : 'relative'
        } pointer-events-auto ${isDragging ? 'select-none' : ''}`}
      >
        {popoverOpen && (
          <div
            role="dialog"
            aria-label="Background Activity Details"
            className={`absolute ${popoverPositionClasses} w-80 bg-white border border-slate-300 shadow-xl rounded-lg p-3 text-left`}
          >
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-200">
              <span className="text-xs font-semibold text-slate-900">Background Activity</span>
              <div className="flex items-center gap-1">
                {showManualDismiss && (
                  <button
                    type="button"
                    onClick={handleDismissMonitor}
                    aria-label="Hide Activity Monitor"
                    title="Hide Activity Monitor"
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
                  >
                    <span>Hide</span>
                    <X className="w-3 h-3" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setPopoverOpen(false)}
                  aria-label="Close background activity details"
                  title="Collapse details"
                  className="p-0.5 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="divide-y divide-slate-100">
              {/* 1. PDF Preparation */}
              <div className="py-2.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[11px] font-semibold text-slate-800 truncate">
                      PDF Preparation
                    </span>
                    {sanitizeProgress && (
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-[10px] font-mono font-medium text-slate-600 shrink-0">
                        Tier {sanitizeProgress.tier}
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] font-mono tabular-nums text-slate-600 shrink-0">
                    {isSanitizing ? `${sanitizePct}% · ${sanitizeElapsedLabel}` : sanitizeElapsedLabel}
                  </span>
                </div>
                <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className={`h-full transition-all duration-200 ${
                      hasSanitizeError
                        ? 'bg-amber-500'
                        : isSanitizing
                        ? 'bg-blue-600'
                        : 'bg-emerald-500'
                    }`}
                    style={{ width: `${sanitizePct}%` }}
                  />
                </div>
                <div className="text-[11px] text-slate-500 truncate">
                  {isSanitizing && sanitizeProgress
                    ? sanitizeProgress.stage || 'Normalizing PDF structure...'
                    : hasSanitizeError && sanitizeProgress?.errorMessage
                    ? sanitizeProgress.errorMessage
                    : sanitizeProgress?.stage || 'Document ready for editing and export'}
                </div>
              </div>

              {/* 2. Page Cache & Memory */}
              <div className="py-2.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[11px] font-semibold text-slate-800 truncate">
                      Tab RAM &amp; Cache
                    </span>
                    {ramBudgetMode === 'auto' && (
                      <span className="px-1 py-0.2 rounded bg-blue-50 border border-blue-200 text-[9px] font-medium text-blue-700 shrink-0">
                        Auto
                      </span>
                    )}
                    {onToggleCachePaused && (
                      <button
                        type="button"
                        onClick={onToggleCachePaused}
                        aria-pressed={isCachePaused}
                        title={
                          isCachePaused
                            ? 'Resume background page caching'
                            : 'Pause background page caching'
                        }
                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-medium transition-colors cursor-pointer shrink-0 ${
                          isCachePaused
                            ? 'bg-amber-50 text-amber-800 border-amber-300 hover:bg-amber-100'
                            : 'bg-white text-slate-600 border-slate-200 hover:text-slate-900 hover:border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        {isCachePaused ? (
                          <>
                            <Play className="w-2.5 h-2.5 fill-current" />
                            <span>Resume</span>
                          </>
                        ) : (
                          <>
                            <Pause className="w-2.5 h-2.5" />
                            <span>Pause</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>
                  <span
                    className={`text-[11px] font-mono tabular-nums shrink-0 ${
                      overBudgetWarning ? 'text-amber-700 font-semibold' : 'text-slate-600'
                    }`}
                  >
                    {ramBudgetMb > 0 ? `${ramUsedMb} MB / ${ramBudgetMb} MB` : `${ramUsedMb} MB`}
                  </span>
                </div>
                <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className={`h-full transition-all duration-200 ${
                      overBudgetWarning || ramBarPct >= 90
                        ? 'bg-amber-500'
                        : isCachePaused && hasIncompleteL2Cache
                        ? 'bg-amber-400'
                        : isCaching
                        ? 'bg-blue-600'
                        : 'bg-emerald-500'
                    }`}
                    style={{ width: `${ramBarPct}%` }}
                  />
                </div>
                <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 pt-0.5 text-[10px] text-slate-600 tabular-nums">
                  <div className="truncate">
                    <span className="text-slate-400">L2 Previews </span>
                    <span className="font-mono font-medium text-slate-700">
                      {l2Ready}/{totalPages}
                    </span>
                    {l3Spilled > 0 && (
                      <span className="text-slate-400"> ({l3Spilled} disk)</span>
                    )}
                  </div>
                  <div className="truncate text-right">
                    <span className="text-slate-400">Warm Tiles </span>
                    <span className="font-mono font-medium text-slate-700">{warmTileCount}</span>
                    {warmTileSpilled > 0 && (
                      <span className="text-slate-400"> ({warmTileSpilled} disk)</span>
                    )}
                  </div>
                </div>

                {/* Compact GPU Pool row */}
                {gpu && (
                  <div className="pt-1 mt-0.5 border-t border-slate-100 space-y-1">
                    <div className="flex items-center justify-between gap-2 text-[10px] tabular-nums">
                      <div className="flex items-center gap-1 min-w-0">
                        <span className="text-slate-500 font-medium">GPU Pool</span>
                        <span className="px-1 py-0.2 rounded bg-slate-100 text-[9px] text-slate-500">
                          {gpu.mode === 'tauri-auto' ? 'Tauri Auto' : 'Browser Cap'}
                        </span>
                      </div>
                      <span
                        className={`font-mono font-medium shrink-0 ${
                          gpuCrashCutActive ? 'text-amber-700' : 'text-slate-700'
                        }`}
                      >
                        {gpuUsedMb} MB / {gpuCapMb} MB
                      </span>
                    </div>
                    {hardwareInfo && (
                      <div className="flex items-center justify-between gap-2 text-[10px] text-slate-500 tabular-nums">
                        <span className="truncate" title={hardwareInfo.gpuName}>
                          {hardwareInfo.gpuName}
                        </span>
                        <span className="font-mono shrink-0">
                          {hardwareInfo.vramUsageBytes === 0 && hardwareInfo.vramBudgetBytes > 0
                            ? `VRAM Budget: ${formatVramCompact(hardwareInfo.vramBudgetBytes)}`
                            : `${formatMbNumber(hardwareInfo.vramUsageBytes)} / ${formatMbNumber(
                                hardwareInfo.vramBudgetBytes ||
                                  (hardwareInfo.isIntegratedGpu
                                    ? hardwareInfo.sharedSystemMemoryBytes
                                    : hardwareInfo.dedicatedVramBytes)
                              )} MB`}
                        </span>
                      </div>
                    )}
                    {renderEngineStatus && renderEngineStatus.pdfiumAvailable && (
                      <div className="flex items-center justify-between gap-2 text-[10px] text-slate-500 tabular-nums">
                        <span className="truncate text-emerald-700 font-medium">
                          C++ PDFium · {Math.max(1, renderEngineStatus.foregroundWorkers || 1)} FG +{' '}
                          {Math.max(0, renderEngineStatus.backgroundWorkers || 0)} BG
                        </span>
                        <span className="font-mono shrink-0 text-slate-600">
                          Cache {formatMbNumber(renderEngineStatus.rustCacheBytes)} MB ({renderEngineStatus.rustCacheEntries})
                        </span>
                      </div>
                    )}
                    {Boolean(getDesktopBridge()) &&
                      renderEngineStatus &&
                      !renderEngineStatus.pdfiumAvailable && (
                        <div
                          className="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-[10px] text-amber-800 truncate"
                          title={
                            renderEngineStatus.pdfiumError ||
                            'C++ PDFium engine not detected (pdfium.dll missing) — using browser PDF.js rendering.'
                          }
                        >
                          PDFium missing (pdfium.dll) · using PDF.js fallback
                        </div>
                      )}
                    {gpuCrashCutActive && (
                      <div className="flex items-center justify-between gap-1.5 px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-[10px] text-amber-800">
                        <span className="truncate">
                          Reduced -{gpuCutPct || 25}% after GPU reset
                        </span>
                        {onResetGpuCrashCap && (
                          <button
                            type="button"
                            onClick={onResetGpuCrashCap}
                            className="px-1.5 py-0.2 rounded bg-white border border-amber-300 text-amber-900 font-medium hover:bg-amber-100 transition-colors cursor-pointer shrink-0"
                          >
                            Reset
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* 3. Snap Target Indexing */}
              <div className="pt-2.5 pb-0.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-800">
                    Snap Target Indexing
                  </span>
                  <span className="text-[11px] font-mono tabular-nums text-slate-600 shrink-0">
                    {isSnapping
                      ? `${snapCompleted}/${snapTotal} pages`
                      : snapDone
                      ? `Ready · ${snapCompleted}/${snapTotal}`
                      : snapTotal > 0
                      ? `${snapCompleted}/${snapTotal} pages`
                      : 'Ready'}
                  </span>
                </div>
                <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className={`h-full transition-all duration-200 ${
                      isSnapping
                        ? 'bg-blue-600'
                        : snapDone
                        ? 'bg-emerald-500'
                        : 'bg-slate-300'
                    }`}
                    style={{ width: `${snapTotal > 0 ? snapBarPct : 100}%` }}
                  />
                </div>
                <div className="text-[11px] text-slate-500 truncate">
                  {isSnapping && snapProgress?.activePageNumber
                    ? `Indexing page ${snapProgress.activePageNumber}`
                    : snapDone
                    ? snapSpilled > 0
                      ? `Snap geometry ready (${snapSpilled} spilled to disk)`
                      : 'Snap geometry ready across indexed pages'
                    : snapSpilled > 0
                    ? `${snapSpilled} indexed sheets cached on disk`
                    : 'Indexes page geometry automatically on demand'}
                </div>
              </div>
            </div>
          </div>
        )}

        {hasActiveWork && (isSaving || activeTaskRows.length > 0) ? (
          <div
            onPointerDown={handlePillPointerDown}
            style={{
              ...(flatCorners.tl ? { borderTopLeftRadius: 0 } : {}),
              ...(flatCorners.tr ? { borderTopRightRadius: 0 } : {}),
              ...(flatCorners.br ? { borderBottomRightRadius: 0 } : {}),
              ...(flatCorners.bl ? { borderBottomLeftRadius: 0 } : {}),
            }}
            className={`relative w-64 flex items-stretch bg-white border border-slate-300 shadow-lg rounded-lg overflow-hidden hover:border-blue-400 transition-colors select-none touch-none ${
              isDragging ? 'ring-1 ring-blue-300 shadow-xl' : ''
            }`}
          >
            <button
              type="button"
              onClick={handleTogglePopover}
              aria-expanded={popoverOpen}
              aria-label="Toggle background activity details"
              title="Click to inspect details, or drag to reposition"
              className="flex-1 min-w-0 divide-y divide-slate-100 text-left cursor-grab active:cursor-grabbing"
            >
              {isSaving && (
                <div className="px-3 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-800 shrink-0">
                      <Loader2 className="w-3 h-3 animate-spin text-blue-600 shrink-0" />
                      <span>Saving…</span>
                    </span>
                    {saveActivity?.fileName && (
                      <span
                        className="text-[11px] text-slate-500 truncate"
                        title={saveActivity.fileName}
                      >
                        {saveActivity.fileName}
                      </span>
                    )}
                  </div>
                </div>
              )}
              {activeTaskRows.map((row) => (
                <div key={row.id} className="px-3 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-slate-800 truncate">
                      {row.label}
                    </span>
                    <span className="text-[11px] font-mono tabular-nums text-slate-600 shrink-0">
                      {row.metric}
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full rounded-full bg-slate-200 overflow-hidden">
                    <div
                      className="h-full bg-blue-600 transition-all duration-200"
                      style={{ width: `${Math.round(row.fraction * 100)}%` }}
                    />
                  </div>
                </div>
              ))}
            </button>
            <button
              type="button"
              data-pill-no-drag="true"
              onClick={(e) => {
                e.stopPropagation();
                setPopoverOpen((prev) => !prev);
              }}
              aria-expanded={popoverOpen}
              aria-label={
                popoverOpen
                  ? 'Collapse background activity details'
                  : 'Expand background activity details'
              }
              title={popoverOpen ? 'Collapse details' : 'Expand details'}
              className="w-9 self-stretch flex items-center justify-center border-l border-slate-200/80 text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
            >
              {popoverOpen ? (
                <ChevronDown className="w-4 h-4" />
              ) : (
                <ChevronUp className="w-4 h-4" />
              )}
            </button>
          </div>
        ) : (
          <div
            onPointerDown={handlePillPointerDown}
            style={{
              ...(flatCorners.tl ? { borderTopLeftRadius: 0 } : {}),
              ...(flatCorners.tr ? { borderTopRightRadius: 0 } : {}),
              ...(flatCorners.br ? { borderBottomRightRadius: 0 } : {}),
              ...(flatCorners.bl ? { borderBottomLeftRadius: 0 } : {}),
            }}
            className={`relative flex items-stretch bg-white border border-slate-300 shadow-md rounded-lg overflow-hidden hover:border-blue-400 transition-colors select-none touch-none ${
              isDragging ? 'ring-1 ring-blue-300 shadow-lg' : ''
            }`}
          >
            <button
              type="button"
              onClick={handleTogglePopover}
              aria-expanded={popoverOpen}
              aria-label="Toggle background activity details"
              title="Click to inspect details, or drag to reposition"
              className="flex items-center gap-2 px-2.5 py-1.5 text-left cursor-grab active:cursor-grabbing"
            >
              <span
                aria-hidden="true"
                className={`w-2 h-2 rounded-full shrink-0 ${
                  hasSanitizeError || overBudgetWarning || gpuCrashCutActive
                    ? 'bg-amber-500'
                    : showPausedChip
                    ? 'bg-amber-400'
                    : 'bg-emerald-500'
                }`}
              />
              <span className="text-[11px] font-medium text-slate-700 whitespace-nowrap font-mono tabular-nums">
                {hasSanitizeError
                  ? `Check Warning · ${ramUsedMb} MB`
                  : showPausedChip
                  ? `Paused · ${l2Ready}/${totalPages}`
                  : `Ready · ${ramUsedMb} MB`}
              </span>
            </button>
            <button
              type="button"
              data-pill-no-drag="true"
              onClick={(e) => {
                e.stopPropagation();
                setPopoverOpen((prev) => !prev);
              }}
              aria-expanded={popoverOpen}
              aria-label={
                popoverOpen
                  ? 'Collapse background activity details'
                  : 'Expand background activity details'
              }
              title={popoverOpen ? 'Collapse details' : 'Expand details'}
              className="w-9 self-stretch flex items-center justify-center border-l border-slate-200/80 text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
            >
              {popoverOpen ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronUp className="w-3.5 h-3.5" />
              )}
            </button>
            {showManualDismiss && (
              <button
                type="button"
                data-pill-no-drag="true"
                onClick={(e) => {
                  e.stopPropagation();
                  handleDismissMonitor();
                }}
                aria-label="Hide Activity Monitor"
                title="Hide Activity Monitor"
                className="px-2 self-stretch flex items-center justify-center border-l border-slate-200/80 text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        )}

        {/* Persistent muted accent seam line along any touching edge */}
        {touchingEdges.top && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-0 left-0 right-0 h-[1.5px] bg-blue-500/60 z-20"
          />
        )}
        {touchingEdges.bottom && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute bottom-0 left-0 right-0 h-[1.5px] bg-blue-500/60 z-20"
          />
        )}
        {touchingEdges.left && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-0 bottom-0 left-0 w-[1.5px] bg-blue-500/60 z-20"
          />
        )}
        {touchingEdges.right && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-0 bottom-0 right-0 w-[1.5px] bg-blue-500/60 z-20"
          />
        )}
      </div>
    );
  }
);

BackgroundActivityPill.displayName = 'BackgroundActivityPill';


