import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  FolderOutput,
  GripHorizontal,
  Loader2,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import type { OcrResultBlock, PageQueue } from '../types/pdf';
import {
  type BlueprintSheetMeta,
  getCachedBlueprintSheetMeta,
  subscribeBlueprintSheetMeta,
} from '../utils/blueprintSheetIndex';
import { subscribePageDataHub } from '../utils/pageDataHub';
import {
  DEFAULT_SPLIT_FILLER_WORDS,
  type SplitExportEntry,
  type SplitExportProgress,
  type SplitExportResult,
  type SplitNamingMode,
  type SplitOutputMode,
  type SplitPageGroup,
  buildSplitExportEntries,
  cleanSourceBaseName,
  getSplitExportDeliveryMode,
  isLikelyCrossOriginIframe,
  parseSplitPageGroups,
} from '../utils/splitPdfExport';
import { OVERLAY_TIER_Z, OverlayPortal } from '../utils/uiStacking';
import { getDesktopBridge } from '../utils/desktopBridge';
import { getViewportAndRibbonBounds } from '../utils/uiSnapRegistry';
import { useUiPanelSnap } from '../hooks/useUiPanelSnap';

type ExportScopeMode = 'all' | 'queue' | 'custom';

export interface ExportIndividualPdfsModalProps {
  open: boolean;
  numPages: number;
  isBlueprintMode: boolean;
  sourceFileName: string;
  ocrBlocks: OcrResultBlock[];
  sheetMetaByPage?: Map<number, BlueprintSheetMeta> | null;
  sheetMetaTabId?: string | null;
  sheetMetaRevision?: number;
  pageQueues: PageQueue[];
  activePageQueueId: string | null;
  initialCustomRange?: string;
  onJumpToPage?: (pageNumber: number) => void;
  onClose: () => void;
  onExport: (params: {
    entries: SplitExportEntry[];
    includeMarkups: boolean;
    signal: AbortSignal;
    onProgress: (progress: SplitExportProgress) => void;
  }) => Promise<SplitExportResult>;
}

const DEFAULT_WIDGET_WIDTH = 560;
const MIN_WIDGET_WIDTH = 400;
const MIN_WIDGET_HEIGHT = 340;
const DEFAULT_MAX_AUTO_HEIGHT = 680;
const FILLER_WORDS_STORAGE_KEY = 'hezpdf_split_filler_words';

function loadSavedFillerWordsInput(): string {
  if (typeof window === 'undefined') {
    return DEFAULT_SPLIT_FILLER_WORDS.join(', ');
  }
  try {
    const saved = window.localStorage.getItem(FILLER_WORDS_STORAGE_KEY);
    if (typeof saved === 'string') {
      return saved;
    }
  } catch {
    // Ignore storage errors
  }
  return DEFAULT_SPLIT_FILLER_WORDS.join(', ');
}

function computeCenteredPosition(
  width: number,
  height: number
): { x: number; y: number } {
  const { vw, vh, ribbonBottom } = getViewportAndRibbonBounds();
  const topBound = ribbonBottom > 0 ? ribbonBottom : 36;
  const availH = Math.max(120, vh - topBound);
  const rawX = Math.round((vw - width) / 2);
  const rawY = Math.round(topBound + (availH - height) / 2);
  const maxX = Math.max(0, vw - width);
  const minY = Math.min(topBound, Math.max(0, vh - height));
  const maxY = Math.max(minY, vh - height);
  return {
    x: Math.round(Math.max(0, Math.min(maxX, rawX))),
    y: Math.round(Math.max(minY, Math.min(maxY, rawY))),
  };
}

export const ExportIndividualPdfsModal: React.FC<ExportIndividualPdfsModalProps> = ({
  open,
  numPages,
  isBlueprintMode,
  sourceFileName,
  ocrBlocks,
  sheetMetaByPage,
  sheetMetaTabId,
  sheetMetaRevision,
  pageQueues,
  activePageQueueId,
  initialCustomRange,
  onJumpToPage,
  onClose,
  onExport,
}) => {
  const queuesWithPages = useMemo(
    () => pageQueues.filter((q) => q.pages.length > 0),
    [pageQueues]
  );

  const [outputMode, setOutputMode] = useState<SplitOutputMode>(() => {
    const trimmed = initialCustomRange?.trim() || '';
    return trimmed.includes(',') && trimmed.includes('-') ? 'per-group' : 'per-page';
  });
  const [namingMode, setNamingMode] = useState<SplitNamingMode>(() =>
    isBlueprintMode ? 'page-order' : 'smart'
  );
  const [scopeMode, setScopeMode] = useState<ExportScopeMode>(() =>
    initialCustomRange && initialCustomRange.trim().length > 0 ? 'custom' : 'all'
  );
  const [selectedQueueId, setSelectedQueueId] = useState<string>(() => {
    if (activePageQueueId && queuesWithPages.some((q) => q.id === activePageQueueId)) {
      return activePageQueueId;
    }
    return queuesWithPages[0]?.id ?? '';
  });
  const [customRangeInput, setCustomRangeInput] = useState<string>(
    initialCustomRange?.trim() || ''
  );
  const [includePageNumbersInSmartName, setIncludePageNumbersInSmartName] =
    useState<boolean>(false);
  const [fillerWordsInput, setFillerWordsInput] = useState<string>(loadSavedFillerWordsInput);
  const [fillerEditorOpen, setFillerEditorOpen] = useState<boolean>(false);
  const [customBaseName, setCustomBaseName] = useState<string>('');
  const [editingBaseName, setEditingBaseName] = useState<boolean>(false);
  const [baseNameDraft, setBaseNameDraft] = useState<string>('');
  const baseNameInputRef = useRef<HTMLInputElement | null>(null);
  const [includeMarkups, setIncludeMarkups] = useState<boolean>(true);
  const [reviewExpanded, setReviewExpanded] = useState<boolean>(false);
  const [showIssuesOnly, setShowIssuesOnly] = useState<boolean>(false);
  const [customNamesByKey, setCustomNamesByKey] = useState<Record<string, string>>({});
  const [liveDataTick, setLiveDataTick] = useState<number>(0);

  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [progress, setProgress] = useState<SplitExportProgress | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const widgetRef = useRef<HTMLDivElement | null>(null);
  const wasOpenRef = useRef<boolean>(false);

  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1280,
    h: typeof window !== 'undefined' ? window.innerHeight : 800,
  }));
  const [size, setSize] = useState<{ width: number; height: number | null }>({
    width: DEFAULT_WIDGET_WIDTH,
    height: null,
  });
  const sizeRef = useRef(size);
  sizeRef.current = size;

  const [position, setPosition] = useState<{ x: number; y: number }>(() =>
    computeCenteredPosition(DEFAULT_WIDGET_WIDTH, 560)
  );
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [isResizing, setIsResizing] = useState<boolean>(false);

  const dragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const resizeRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startWidth: number;
    startHeight: number;
  } | null>(null);

  const {
    touchingEdges,
    flatCorners,
    beginDrag,
    applyDrag,
    endDrag,
    commitCurrentAnchor,
  } = useUiPanelSnap({
    id: 'export-individual-pdfs-modal',
    enabled: open,
    panelRef: widgetRef,
    isModalWithBackdrop: false,
    persistAnchor: false,
    defaultSize: {
      width: size.width,
      height: size.height ?? 560,
    },
    position,
    onPositionChange: (pos) => {
      setPosition(pos);
    },
  });

  // True viewport centering + mode defaults ONLY when open transitions false -> true
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;

    setErrorMsg(null);
    setShowIssuesOnly(false);
    setFillerEditorOpen(false);
    setEditingBaseName(false);
    setNamingMode(isBlueprintMode ? 'page-order' : 'smart');

    const trimmedRange = initialCustomRange?.trim() || '';
    if (trimmedRange.length > 0) {
      setCustomRangeInput(trimmedRange);
      setScopeMode('custom');
      setOutputMode(
        trimmedRange.includes(',') && trimmedRange.includes('-') ? 'per-group' : 'per-page'
      );
    } else {
      setOutputMode('per-page');
      setScopeMode('all');
    }

    const rafId = window.requestAnimationFrame(() => {
      const winW = window.innerWidth;
      const winH = window.innerHeight;
      setViewportSize({ w: winW, h: winH });
      const rect = widgetRef.current?.getBoundingClientRect();
      const w =
        rect?.width && rect.width > 0
          ? rect.width
          : Math.min(sizeRef.current.width, Math.max(320, winW - 24));
      const h =
        rect?.height && rect.height > 0
          ? rect.height
          : Math.min(DEFAULT_MAX_AUTO_HEIGHT, Math.max(340, winH - 32));
      const centered = computeCenteredPosition(w, h);
      setPosition(centered);
      commitCurrentAnchor({ x: centered.x, y: centered.y, width: w, height: h });
    });

    return () => window.cancelAnimationFrame(rafId);
  }, [open, isBlueprintMode, initialCustomRange, commitCurrentAnchor]);

  // Track viewport size on window resize (position anchor memory is managed by useUiPanelSnap)
  useEffect(() => {
    if (!open) return;
    const handleResize = () => {
      setViewportSize({ w: window.innerWidth, h: window.innerHeight });
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [open]);

  // Header drag listeners
  useEffect(() => {
    if (!isDragging) return;
    const handleMouseMove = (e: MouseEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const nextX = drag.origX + (e.clientX - drag.startX);
      const nextY = drag.origY + (e.clientY - drag.startY);
      const snapped = applyDrag(nextX, nextY, e.ctrlKey);
      setPosition(snapped);
    };
    const handleMouseUp = () => {
      dragRef.current = null;
      endDrag();
      setIsDragging(false);
    };
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDragging, applyDrag, endDrag]);

  // Bottom-right corner resize pointer listeners
  useEffect(() => {
    if (!isResizing) return;
    const handlePointerMove = (e: PointerEvent) => {
      const rs = resizeRef.current;
      if (!rs || e.pointerId !== rs.pointerId) return;
      const winW = window.innerWidth;
      const winH = window.innerHeight;
      const maxW = Math.max(MIN_WIDGET_WIDTH, winW - 24);
      const maxH = Math.max(MIN_WIDGET_HEIGHT, winH - 24);
      const nextW = Math.round(
        Math.max(MIN_WIDGET_WIDTH, Math.min(maxW, rs.startWidth + (e.clientX - rs.startX)))
      );
      const nextH = Math.round(
        Math.max(MIN_WIDGET_HEIGHT, Math.min(maxH, rs.startHeight + (e.clientY - rs.startY)))
      );
      setSize({ width: nextW, height: nextH });
    };
    const handlePointerUp = (e: PointerEvent) => {
      const rs = resizeRef.current;
      if (!rs || e.pointerId !== rs.pointerId) return;
      resizeRef.current = null;
      setIsResizing(false);
      commitCurrentAnchor();
    };
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [isResizing, commitCurrentAnchor]);

  const handleHeaderMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, select, textarea, a')) return;
    e.preventDefault();
    const rect = widgetRef.current?.getBoundingClientRect();
    const origX = rect ? rect.left : position.x;
    const origY = rect ? rect.top : position.y;
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX,
      origY,
    };
    beginDrag(origX, origY);
    setIsDragging(true);
  };

  const handleResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = widgetRef.current?.getBoundingClientRect();
    resizeRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startWidth: rect?.width ? Math.round(rect.width) : size.width,
      startHeight: rect?.height ? Math.round(rect.height) : 540,
    };
    setIsResizing(true);
  };

  const hasDesktopFolderExport = useMemo(() => {
    const desktop = getDesktopBridge();
    return Boolean(desktop?.pickFolderDialog && desktop?.writeFilesToFolder);
  }, []);
  const deliveryMode = useMemo(() => getSplitExportDeliveryMode(), []);
  const isEmbeddedFrame = useMemo(
    () => !hasDesktopFolderExport && deliveryMode !== 'tauri' && isLikelyCrossOriginIframe(),
    [deliveryMode, hasDesktopFolderExport]
  );
  const willUseZip = !hasDesktopFolderExport && (deliveryMode === 'zip' || isEmbeddedFrame);

  // Live-update sheet metadata & Universal Page Data Hub text snippets while widget is open
  useEffect(() => {
    if (!open || !sheetMetaTabId || typeof sheetMetaRevision !== 'number') return;
    const unsubMeta = subscribeBlueprintSheetMeta(sheetMetaTabId, sheetMetaRevision, () => {
      setLiveDataTick((t) => t + 1);
    });
    const unsubHub = subscribePageDataHub(sheetMetaTabId, sheetMetaRevision, () => {
      setLiveDataTick((t) => t + 1);
    });
    return () => {
      unsubMeta();
      unsubHub();
    };
  }, [open, sheetMetaTabId, sheetMetaRevision]);

  // Keep selectedQueueId valid if queues change
  useEffect(() => {
    if (queuesWithPages.length === 0) {
      setSelectedQueueId('');
      if (scopeMode === 'queue') {
        setScopeMode('all');
      }
      return;
    }
    if (!queuesWithPages.some((q) => q.id === selectedQueueId)) {
      const preferred =
        activePageQueueId && queuesWithPages.some((q) => q.id === activePageQueueId)
          ? activePageQueueId
          : queuesWithPages[0].id;
      setSelectedQueueId(preferred);
    }
  }, [queuesWithPages, selectedQueueId, activePageQueueId, scopeMode]);

  // Persist filler words whenever edited
  const handleFillerWordsChange = (nextValue: string) => {
    setFillerWordsInput(nextValue);
    try {
      window.localStorage.setItem(FILLER_WORDS_STORAGE_KEY, nextValue);
    } catch {
      // Ignore storage errors
    }
  };

  const handleResetFillerWords = () => {
    const def = DEFAULT_SPLIT_FILLER_WORDS.join(', ');
    handleFillerWordsChange(def);
  };

  const fillerWords = useMemo(
    () =>
      fillerWordsInput
        .split(',')
        .map((w) => w.trim())
        .filter((w) => w.length > 0),
    [fillerWordsInput]
  );

  const autoCleanedBase = useMemo(
    () => cleanSourceBaseName(sourceFileName, fillerWords),
    [sourceFileName, fillerWords]
  );

  // Reset custom base name override whenever the active source document changes
  useEffect(() => {
    setCustomBaseName('');
    setEditingBaseName(false);
  }, [sourceFileName]);

  const effectiveBaseNameOverride = customBaseName.trim() || undefined;
  const effectiveDisplayBaseName = effectiveBaseNameOverride || autoCleanedBase;

  // ESC only closes the floating widget when focus is inside it (and not while actively exporting)
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || isExporting) return;
      const activeEl = document.activeElement;
      if (activeEl && widgetRef.current?.contains(activeEl)) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, isExporting, onClose]);

  // Cleanup any in-flight abort controller on unmount
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  // Fresh Map snapshot whenever liveDataTick increments
  const liveSheetMetaMap = useMemo(() => {
    void liveDataTick;
    if (sheetMetaTabId && typeof sheetMetaRevision === 'number') {
      return new Map(getCachedBlueprintSheetMeta(sheetMetaTabId, sheetMetaRevision));
    }
    return sheetMetaByPage ? new Map(sheetMetaByPage) : null;
  }, [sheetMetaByPage, sheetMetaTabId, sheetMetaRevision, liveDataTick]);

  const effectiveScopeMode: ExportScopeMode = outputMode === 'per-group' ? 'custom' : scopeMode;

  const customParseResult = useMemo(
    () => parseSplitPageGroups(customRangeInput, numPages),
    [customRangeInput, numPages]
  );

  const hasHardValidationErrors =
    effectiveScopeMode === 'custom' && customParseResult.errors.length > 0;
  const activeValidationErrors =
    effectiveScopeMode === 'custom' ? customParseResult.errors : [];
  const activeValidationWarnings =
    effectiveScopeMode === 'custom' && outputMode === 'per-group'
      ? customParseResult.warnings
      : [];

  const selectedQueue = useMemo(
    () => queuesWithPages.find((q) => q.id === selectedQueueId) ?? queuesWithPages[0] ?? null,
    [queuesWithPages, selectedQueueId]
  );

  const outputGroups = useMemo<SplitPageGroup[]>(() => {
    if (numPages <= 0) return [];

    if (outputMode === 'per-group') {
      if (customParseResult.errors.length > 0) return [];
      return customParseResult.groups;
    }

    // per-page output mode
    if (effectiveScopeMode === 'all') {
      const all: SplitPageGroup[] = [];
      for (let p = 1; p <= numPages; p++) {
        all.push({ id: `p-${p}`, pages: [p], rawToken: String(p), isRange: false });
      }
      return all;
    }
    if (effectiveScopeMode === 'queue') {
      if (!selectedQueue) return [];
      const uniqueSorted = Array.from(
        new Set(selectedQueue.pages.filter((p) => p >= 1 && p <= numPages))
      ).sort((a, b) => a - b);
      return uniqueSorted.map((p) => ({
        id: `p-${p}`,
        pages: [p],
        rawToken: String(p),
        isRange: false,
      }));
    }

    // per-page + custom range
    if (customParseResult.errors.length > 0) return [];
    const seen = new Set<number>();
    const flattened: SplitPageGroup[] = [];
    for (let i = 0; i < customParseResult.groups.length; i++) {
      const grp = customParseResult.groups[i];
      for (let j = 0; j < grp.pages.length; j++) {
        const p = grp.pages[j];
        if (!seen.has(p)) {
          seen.add(p);
          flattened.push({
            id: `p-${p}`,
            pages: [p],
            rawToken: String(p),
            isRange: false,
          });
        }
      }
    }
    return flattened;
  }, [numPages, outputMode, effectiveScopeMode, selectedQueue, customParseResult]);

  const entries = useMemo(() => {
    void liveDataTick;
    return buildSplitExportEntries({
      groups: outputGroups,
      outputMode,
      totalPages: numPages,
      namingMode,
      isBlueprintMode,
      sourceFileName,
      fillerWords,
      customBaseNameOverride: effectiveBaseNameOverride,
      includePageNumbersInSmartName,
      sheetMetaByPage: liveSheetMetaMap,
      tabId: sheetMetaTabId,
      revision: sheetMetaRevision,
      ocrBlocks,
      customNamesByKey,
    });
  }, [
    liveDataTick,
    outputGroups,
    outputMode,
    numPages,
    namingMode,
    isBlueprintMode,
    sourceFileName,
    fillerWords,
    effectiveBaseNameOverride,
    includePageNumbersInSmartName,
    liveSheetMetaMap,
    sheetMetaTabId,
    sheetMetaRevision,
    ocrBlocks,
    customNamesByKey,
  ]);

  const badgeColWidthCh = useMemo(
    () => Math.max(3, ...entries.map((e) => e.pageLabel.length)) + 1.5,
    [entries]
  );

  const reviewCount = useMemo(
    () => entries.reduce((acc, item) => acc + (item.needsReview ? 1 : 0), 0),
    [entries]
  );

  // Auto-reset "Show issues only" filter when no review items remain
  useEffect(() => {
    if (reviewCount === 0 && showIssuesOnly) {
      setShowIssuesOnly(false);
    }
  }, [reviewCount, showIssuesOnly]);

  const displayedReviewEntries = useMemo(() => {
    if (!showIssuesOnly || reviewCount === 0) return entries;
    return entries.filter((e) => e.needsReview);
  }, [entries, showIssuesOnly, reviewCount]);

  // Sample group for live naming card previews
  const sampleGroup = useMemo<SplitPageGroup>(() => {
    if (outputGroups.length > 0) {
      if (outputMode === 'per-group') {
        const multi = outputGroups.find((g) => g.pages.length > 1);
        if (multi) return multi;
      }
      return outputGroups[0];
    }
    if (outputMode === 'per-group' && numPages >= 2) {
      const endP = Math.min(numPages, 5);
      const samplePages: number[] = [];
      for (let p = 1; p <= endP; p++) samplePages.push(p);
      return { id: 'sample-grp', pages: samplePages, rawToken: `1-${endP}`, isRange: true };
    }
    return { id: 'sample-p1', pages: [1], rawToken: '1', isRange: false };
  }, [outputGroups, outputMode, numPages]);

  const pageOrderExample = useMemo(() => {
    void liveDataTick;
    const sample = buildSplitExportEntries({
      groups: [sampleGroup],
      outputMode,
      totalPages: Math.max(1, numPages),
      namingMode: 'page-order',
      isBlueprintMode,
      sourceFileName,
      fillerWords,
      customBaseNameOverride: effectiveBaseNameOverride,
      includePageNumbersInSmartName,
      sheetMetaByPage: liveSheetMetaMap,
      tabId: sheetMetaTabId,
      revision: sheetMetaRevision,
      ocrBlocks,
    });
    return sample[0]?.fileName ?? '001 - Page 001.pdf';
  }, [
    liveDataTick,
    sampleGroup,
    outputMode,
    numPages,
    isBlueprintMode,
    sourceFileName,
    fillerWords,
    effectiveBaseNameOverride,
    includePageNumbersInSmartName,
    liveSheetMetaMap,
    sheetMetaTabId,
    sheetMetaRevision,
    ocrBlocks,
  ]);

  const sheetNumberExample = useMemo(() => {
    void liveDataTick;
    const sample = buildSplitExportEntries({
      groups: [sampleGroup],
      outputMode,
      totalPages: Math.max(1, numPages),
      namingMode: 'sheet-number',
      isBlueprintMode,
      sourceFileName,
      fillerWords,
      customBaseNameOverride: effectiveBaseNameOverride,
      includePageNumbersInSmartName,
      sheetMetaByPage: liveSheetMetaMap,
      tabId: sheetMetaTabId,
      revision: sheetMetaRevision,
      ocrBlocks,
    });
    return sample[0]?.fileName ?? 'Page 001.pdf';
  }, [
    liveDataTick,
    sampleGroup,
    outputMode,
    numPages,
    isBlueprintMode,
    sourceFileName,
    fillerWords,
    effectiveBaseNameOverride,
    includePageNumbersInSmartName,
    liveSheetMetaMap,
    sheetMetaTabId,
    sheetMetaRevision,
    ocrBlocks,
  ]);

  const smartNameExample = useMemo(() => {
    void liveDataTick;
    const sample = buildSplitExportEntries({
      groups: [sampleGroup],
      outputMode,
      totalPages: Math.max(1, numPages),
      namingMode: 'smart',
      isBlueprintMode,
      sourceFileName,
      fillerWords,
      customBaseNameOverride: effectiveBaseNameOverride,
      includePageNumbersInSmartName,
      sheetMetaByPage: liveSheetMetaMap,
      tabId: sheetMetaTabId,
      revision: sheetMetaRevision,
      ocrBlocks,
    });
    return sample[0]?.fileName ?? `${effectiveDisplayBaseName} - P1.pdf`;
  }, [
    liveDataTick,
    sampleGroup,
    outputMode,
    numPages,
    isBlueprintMode,
    sourceFileName,
    fillerWords,
    effectiveBaseNameOverride,
    includePageNumbersInSmartName,
    liveSheetMetaMap,
    sheetMetaTabId,
    sheetMetaRevision,
    ocrBlocks,
    effectiveDisplayBaseName,
  ]);

  const showSmartSubControls =
    namingMode === 'smart' || (isBlueprintMode && outputMode === 'per-group');

  const handleOutputModeChange = (nextMode: SplitOutputMode) => {
    setOutputMode(nextMode);
    if (nextMode === 'per-group') {
      setScopeMode('custom');
    }
  };

  const handleStartExport = async () => {
    if (entries.length === 0 || hasHardValidationErrors || isExporting) return;
    setErrorMsg(null);
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setIsExporting(true);
    setProgress(null);

    try {
      const result = await onExport({
        entries,
        includeMarkups,
        signal: controller.signal,
        onProgress: (prog) => setProgress(prog),
      });
      if (!result.cancelled && result.exportedCount > 0) {
        onClose();
      }
    } catch (err: unknown) {
      const msg =
        err instanceof Error && err.message ? err.message : 'Failed to export PDFs.';
      setErrorMsg(msg);
    } finally {
      abortControllerRef.current = null;
      setIsExporting(false);
      setProgress(null);
    }
  };

  const handleCancelActiveExport = () => {
    abortControllerRef.current?.abort();
  };

  const progressPct =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.current / progress.total) * 100))
      : 0;

  const exportDisabled = entries.length === 0 || hasHardValidationErrors || isExporting;
  const primaryButtonLabel = willUseZip
    ? `Export ZIP (${entries.length} PDF${entries.length === 1 ? '' : 's'})`
    : `Choose Folder & Export (${entries.length} PDF${entries.length === 1 ? '' : 's'})`;

  const effectiveWidth = Math.min(size.width, Math.max(320, viewportSize.w - 24));
  const maxAutoHeight = Math.min(DEFAULT_MAX_AUTO_HEIGHT, Math.max(MIN_WIDGET_HEIGHT, viewportSize.h - 32));
  const effectiveHeightStyle: React.CSSProperties =
    size.height !== null
      ? { height: `${Math.min(size.height, Math.max(MIN_WIDGET_HEIGHT, viewportSize.h - 24))}px` }
      : { maxHeight: `${maxAutoHeight}px` };

  const peekEntries = entries.slice(0, 3);
  const remainingPeekCount = Math.max(0, entries.length - peekEntries.length);

  return (
    <OverlayPortal id="export-individual-pdfs-modal" open={open}>
      {({ zIndex, bringToFront }) => (
        <div
          ref={widgetRef}
          role="dialog"
          aria-modal="false"
          aria-labelledby="hez-export-individual-title"
          tabIndex={-1}
          style={{
            left: `${position.x}px`,
            top: `${position.y}px`,
            width: `${effectiveWidth}px`,
            ...effectiveHeightStyle,
            ...(flatCorners.tl ? { borderTopLeftRadius: 0 } : {}),
            ...(flatCorners.tr ? { borderTopRightRadius: 0 } : {}),
            ...(flatCorners.br ? { borderBottomRightRadius: 0 } : {}),
            ...(flatCorners.bl ? { borderBottomLeftRadius: 0 } : {}),
            zIndex: Math.max(zIndex, OVERLAY_TIER_Z.BASE),
          }}
          onPointerDownCapture={bringToFront}
          className="fixed pointer-events-auto bg-white border border-slate-300 rounded-xl shadow-2xl ring-1 ring-slate-900/15 flex flex-col overflow-hidden outline-none"
        >
          {/* Draggable Header */}
          <div
            onMouseDown={handleHeaderMouseDown}
            className={`shrink-0 flex items-start justify-between gap-3 px-4 py-3 border-b border-slate-200 bg-slate-50/90 select-none ${
              isDragging ? 'cursor-grabbing' : 'cursor-grab'
            }`}
          >
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-2">
                <GripHorizontal className="w-4 h-4 text-slate-400 shrink-0" />
                <FolderOutput className="w-4 h-4 text-blue-600 shrink-0" />
                <h2
                  id="hez-export-individual-title"
                  className="text-sm font-semibold text-slate-900"
                >
                  Split &amp; Batch Export
                </h2>
              </div>
              <p className="text-[11px] text-slate-600 leading-snug">
                Export one PDF per page or group ranges into separate multi-page PDFs (e.g. 1, 2-5,
                8). Drag the header to reposition while inspecting pages in the background.
              </p>
            </div>
            <button
              type="button"
              disabled={isExporting}
              onClick={onClose}
              aria-label="Close Split & Batch Export widget"
              className="p-1 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 disabled:opacity-40 disabled:pointer-events-none transition-colors shrink-0 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Scrollable Body */}
          <div
            className={`flex-1 min-h-0 overflow-y-auto px-4 py-3.5 space-y-4 ${
              isExporting ? 'opacity-60 pointer-events-none select-none' : ''
            }`}
          >
            {/* Section 1: Output Mode & Pages to Export */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="text-xs font-semibold text-slate-800">
                  Output Mode &amp; Pages to Export
                </div>
                <div
                  role="tablist"
                  aria-label="Split output mode"
                  className="inline-flex p-0.5 rounded-lg bg-slate-100 border border-slate-200"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={outputMode === 'per-page'}
                    disabled={isExporting}
                    onClick={() => handleOutputModeChange('per-page')}
                    className={`px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors cursor-pointer ${
                      outputMode === 'per-page'
                        ? 'bg-white text-blue-700 shadow-2xs border border-slate-200/80'
                        : 'text-slate-600 hover:text-slate-900 border border-transparent'
                    }`}
                  >
                    One PDF per page
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={outputMode === 'per-group'}
                    disabled={isExporting}
                    onClick={() => handleOutputModeChange('per-group')}
                    className={`px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors cursor-pointer ${
                      outputMode === 'per-group'
                        ? 'bg-white text-blue-700 shadow-2xs border border-slate-200/80'
                        : 'text-slate-600 hover:text-slate-900 border border-transparent'
                    }`}
                  >
                    One PDF per group
                  </button>
                </div>
              </div>

              {outputMode === 'per-page' ? (
                <div className="space-y-1.5">
                  {/* 1. All pages */}
                  <label
                    className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg border cursor-pointer transition-colors ${
                      scopeMode === 'all'
                        ? 'border-blue-500 bg-blue-50/50'
                        : 'border-slate-200 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="split-export-scope"
                        checked={scopeMode === 'all'}
                        disabled={isExporting}
                        onChange={() => setScopeMode('all')}
                        className="text-blue-600 focus:ring-blue-500"
                      />
                      <span className="text-xs font-medium text-slate-900">All pages</span>
                    </div>
                    <span className="text-[11px] font-mono tabular-nums text-slate-500">
                      {numPages} {numPages === 1 ? 'page' : 'pages'}
                    </span>
                  </label>

                  {/* 2. Page Queue */}
                  <div
                    className={`px-3 py-2 rounded-lg border transition-colors ${
                      queuesWithPages.length === 0
                        ? 'border-slate-200 bg-slate-50/70 opacity-70'
                        : scopeMode === 'queue'
                        ? 'border-blue-500 bg-blue-50/50'
                        : 'border-slate-200 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <label
                        className={`flex items-center gap-2 ${
                          queuesWithPages.length === 0 ? 'cursor-not-allowed' : 'cursor-pointer'
                        }`}
                      >
                        <input
                          type="radio"
                          name="split-export-scope"
                          checked={scopeMode === 'queue'}
                          disabled={isExporting || queuesWithPages.length === 0}
                          onChange={() => setScopeMode('queue')}
                          className="text-blue-600 focus:ring-blue-500"
                        />
                        <span className="text-xs font-medium text-slate-900">Page Queue</span>
                      </label>

                      {queuesWithPages.length === 0 ? (
                        <span className="text-[11px] text-slate-400">No pages queued yet</span>
                      ) : queuesWithPages.length === 1 ? (
                        <span className="text-[11px] font-mono tabular-nums text-slate-600 truncate max-w-[260px]">
                          {queuesWithPages[0].name} ({queuesWithPages[0].pages.length}{' '}
                          {queuesWithPages[0].pages.length === 1 ? 'page' : 'pages'})
                        </span>
                      ) : (
                        <select
                          value={selectedQueue?.id ?? ''}
                          disabled={isExporting}
                          onChange={(e) => {
                            setSelectedQueueId(e.target.value);
                            setScopeMode('queue');
                          }}
                          aria-label="Select Page Queue to export"
                          className="max-w-[260px] px-2 py-1 text-[11px] font-medium bg-white border border-slate-300 rounded text-slate-800 focus:outline-none focus:border-blue-500"
                        >
                          {queuesWithPages.map((q) => (
                            <option key={q.id} value={q.id}>
                              {q.name} ({q.pages.length}{' '}
                              {q.pages.length === 1 ? 'page' : 'pages'})
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  </div>

                  {/* 3. Custom pages */}
                  <div
                    onClick={() => {
                      if (!isExporting && scopeMode !== 'custom') {
                        setScopeMode('custom');
                      }
                    }}
                    className={`px-3 py-2 rounded-lg border transition-colors cursor-pointer space-y-2 ${
                      scopeMode === 'custom'
                        ? hasHardValidationErrors
                          ? 'border-red-400 bg-red-50/30'
                          : 'border-blue-500 bg-blue-50/50'
                        : 'border-slate-200 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="radio"
                          name="split-export-scope"
                          checked={scopeMode === 'custom'}
                          disabled={isExporting}
                          onChange={() => setScopeMode('custom')}
                          className="text-blue-600 focus:ring-blue-500"
                        />
                        <span className="text-xs font-medium text-slate-900">Custom pages</span>
                      </label>
                      {scopeMode === 'custom' && (
                        <span
                          className={`text-[11px] font-mono tabular-nums ${
                            hasHardValidationErrors
                              ? 'text-red-600 font-semibold'
                              : outputGroups.length > 0
                              ? 'text-blue-700'
                              : 'text-slate-400'
                          }`}
                        >
                          {hasHardValidationErrors
                            ? 'Fix range error'
                            : `${outputGroups.length} ${
                                outputGroups.length === 1 ? 'page' : 'pages'
                              } matched`}
                        </span>
                      )}
                    </div>
                    <input
                      type="text"
                      value={customRangeInput}
                      disabled={isExporting}
                      onFocus={() => setScopeMode('custom')}
                      onChange={(e) => {
                        setCustomRangeInput(e.target.value);
                        if (scopeMode !== 'custom') setScopeMode('custom');
                      }}
                      placeholder="e.g. 1-5, 12, 48-55"
                      className={`w-full px-2.5 py-1.5 text-xs font-mono bg-white border rounded text-slate-900 placeholder:text-slate-400 focus:outline-none ${
                        scopeMode === 'custom' && hasHardValidationErrors
                          ? 'border-red-400 focus:border-red-500'
                          : 'border-slate-300 focus:border-blue-500'
                      }`}
                    />
                  </div>
                </div>
              ) : (
                <div
                  className={`px-3 py-2.5 rounded-lg border space-y-2 ${
                    hasHardValidationErrors
                      ? 'border-red-400 bg-red-50/30'
                      : 'border-blue-500 bg-blue-50/40'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900">
                      Page Groups (Custom pages)
                    </span>
                    <span
                      className={`text-[11px] font-mono tabular-nums ${
                        hasHardValidationErrors
                          ? 'text-red-600 font-semibold'
                          : outputGroups.length > 0
                          ? 'text-blue-700 font-medium'
                          : 'text-slate-400'
                      }`}
                    >
                      {hasHardValidationErrors
                        ? 'Fix range error'
                        : outputGroups.length > 0
                        ? `${outputGroups.length} ${
                            outputGroups.length === 1 ? 'PDF' : 'PDFs'
                          } · ${customParseResult.totalPageRefs} ${
                            customParseResult.totalPageRefs === 1 ? 'page' : 'pages'
                          }`
                        : `1–${numPages} available`}
                    </span>
                  </div>
                  <input
                    type="text"
                    value={customRangeInput}
                    disabled={isExporting}
                    onChange={(e) => setCustomRangeInput(e.target.value)}
                    placeholder="e.g. 1, 2-5, 8"
                    aria-label="Grouped page ranges to export"
                    className={`w-full px-2.5 py-1.5 text-xs font-mono bg-white border rounded text-slate-900 placeholder:text-slate-400 focus:outline-none ${
                      hasHardValidationErrors
                        ? 'border-red-400 focus:border-red-500'
                        : 'border-slate-300 focus:border-blue-500'
                    }`}
                  />
                  <p className="text-[11px] text-slate-600 leading-snug">
                    Commas = separate PDFs, hyphens = merged group (e.g.{' '}
                    <span className="font-mono text-slate-800">1, 2-5, 8</span> &rarr; 3 PDFs).
                  </p>
                </div>
              )}

              {/* Live Hard Validation Errors (blocks export) */}
              {activeValidationErrors.length > 0 && (
                <div
                  role="alert"
                  className="px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-[11px] text-red-700 space-y-1"
                >
                  {activeValidationErrors.map((errText, idx) => (
                    <div key={idx} className="flex items-start gap-1.5 leading-snug">
                      <AlertCircle className="w-3.5 h-3.5 text-red-600 shrink-0 mt-0.5" />
                      <span>{errText}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Live Overlap Warnings (non-blocking) */}
              {activeValidationWarnings.length > 0 && (
                <div className="px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-800 space-y-1">
                  {activeValidationWarnings.map((warnText, idx) => (
                    <div key={idx} className="flex items-start gap-1.5 leading-snug">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                      <span>{warnText}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Section 2: File Naming */}
            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-800">File Naming</div>

              {!isBlueprintMode ? (
                /* Default Mode: Smart Filename featured + optional Page Order fallback */
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={isExporting}
                    onClick={() => setNamingMode('smart')}
                    className={`text-left p-2.5 rounded-lg border transition-colors cursor-pointer space-y-1.5 ${
                      namingMode === 'smart'
                        ? 'border-blue-500 bg-blue-50/70 ring-1 ring-blue-500/30'
                        : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/70'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 ${
                          namingMode === 'smart' ? 'border-blue-600' : 'border-slate-400'
                        }`}
                      >
                        {namingMode === 'smart' && (
                          <span className="w-2 h-2 rounded-full bg-blue-600" />
                        )}
                      </span>
                      <Sparkles className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                      <span className="text-xs font-semibold text-slate-900">Smart Filename</span>
                    </div>
                    <p className="text-[11px] text-slate-500 leading-snug">
                      Cleans filler words from the source filename and adds the opening heading from
                      each output&apos;s first page.
                    </p>
                    <div
                      title={smartNameExample}
                      className="px-2 py-1 rounded bg-white border border-slate-200 text-[10px] font-mono text-slate-700 truncate"
                    >
                      {smartNameExample}
                    </div>
                  </button>

                  <button
                    type="button"
                    disabled={isExporting}
                    onClick={() => setNamingMode('page-order')}
                    className={`text-left p-2.5 rounded-lg border transition-colors cursor-pointer space-y-1.5 ${
                      namingMode !== 'smart'
                        ? 'border-blue-500 bg-blue-50/70 ring-1 ring-blue-500/30'
                        : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/70'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 ${
                          namingMode !== 'smart' ? 'border-blue-600' : 'border-slate-400'
                        }`}
                      >
                        {namingMode !== 'smart' && (
                          <span className="w-2 h-2 rounded-full bg-blue-600" />
                        )}
                      </span>
                      <span className="text-xs font-semibold text-slate-900">
                        Keep PDF page order
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 leading-snug">
                      Uses numbered page order so File Explorer preserves exact document order.
                    </p>
                    <div
                      title={pageOrderExample}
                      className="px-2 py-1 rounded bg-white border border-slate-200 text-[10px] font-mono text-slate-700 truncate"
                    >
                      {pageOrderExample}
                    </div>
                  </button>
                </div>
              ) : outputMode === 'per-group' ? (
                /* Blueprint Mode + Grouped output */
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={isExporting}
                    onClick={() => setNamingMode('page-order')}
                    className={`text-left p-2.5 rounded-lg border transition-colors cursor-pointer space-y-1.5 ${
                      namingMode !== 'smart'
                        ? 'border-blue-500 bg-blue-50/70 ring-1 ring-blue-500/30'
                        : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/70'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 ${
                          namingMode !== 'smart' ? 'border-blue-600' : 'border-slate-400'
                        }`}
                      >
                        {namingMode !== 'smart' && (
                          <span className="w-2 h-2 rounded-full bg-blue-600" />
                        )}
                      </span>
                      <span className="text-xs font-semibold text-slate-900">
                        Blueprint sheet range
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 leading-snug">
                      Combines the cleaned project name with the first and last sheet numbers in
                      each group.
                    </p>
                    <div
                      title={pageOrderExample}
                      className="px-2 py-1 rounded bg-white border border-slate-200 text-[10px] font-mono text-slate-700 truncate"
                    >
                      {pageOrderExample}
                    </div>
                  </button>

                  <button
                    type="button"
                    disabled={isExporting}
                    onClick={() => setNamingMode('smart')}
                    className={`text-left p-2.5 rounded-lg border transition-colors cursor-pointer space-y-1.5 ${
                      namingMode === 'smart'
                        ? 'border-blue-500 bg-blue-50/70 ring-1 ring-blue-500/30'
                        : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/70'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 ${
                          namingMode === 'smart' ? 'border-blue-600' : 'border-slate-400'
                        }`}
                      >
                        {namingMode === 'smart' && (
                          <span className="w-2 h-2 rounded-full bg-blue-600" />
                        )}
                      </span>
                      <Sparkles className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                      <span className="text-xs font-semibold text-slate-900">Smart Filename</span>
                    </div>
                    <p className="text-[11px] text-slate-500 leading-snug">
                      Uses the cleaned source name plus the opening heading text on each
                      group&apos;s first page.
                    </p>
                    <div
                      title={smartNameExample}
                      className="px-2 py-1 rounded bg-white border border-slate-200 text-[10px] font-mono text-slate-700 truncate"
                    >
                      {smartNameExample}
                    </div>
                  </button>
                </div>
              ) : (
                /* Blueprint Mode + Per-Page output: 3 options */
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={isExporting}
                    onClick={() => setNamingMode('page-order')}
                    className={`text-left p-2.5 rounded-lg border transition-colors cursor-pointer space-y-1.5 ${
                      namingMode === 'page-order'
                        ? 'border-blue-500 bg-blue-50/70 ring-1 ring-blue-500/30'
                        : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/70'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 ${
                          namingMode === 'page-order' ? 'border-blue-600' : 'border-slate-400'
                        }`}
                      >
                        {namingMode === 'page-order' && (
                          <span className="w-2 h-2 rounded-full bg-blue-600" />
                        )}
                      </span>
                      <span className="text-xs font-semibold text-slate-900">
                        Keep PDF page order
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 leading-snug">
                      Includes the page number first so File Explorer keeps your original order.
                    </p>
                    <div
                      title={pageOrderExample}
                      className="px-2 py-1 rounded bg-white border border-slate-200 text-[10px] font-mono text-slate-700 truncate"
                    >
                      {pageOrderExample}
                    </div>
                  </button>

                  <button
                    type="button"
                    disabled={isExporting}
                    onClick={() => setNamingMode('sheet-number')}
                    className={`text-left p-2.5 rounded-lg border transition-colors cursor-pointer space-y-1.5 ${
                      namingMode === 'sheet-number'
                        ? 'border-blue-500 bg-blue-50/70 ring-1 ring-blue-500/30'
                        : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/70'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 ${
                          namingMode === 'sheet-number' ? 'border-blue-600' : 'border-slate-400'
                        }`}
                      >
                        {namingMode === 'sheet-number' && (
                          <span className="w-2 h-2 rounded-full bg-blue-600" />
                        )}
                      </span>
                      <span className="text-xs font-semibold text-slate-900">
                        Group by trade / sheet number
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 leading-snug">
                      Starts with the sheet number so alphabetical sorting organizes drawings by
                      trade (A, E, M, P, S).
                    </p>
                    <div
                      title={sheetNumberExample}
                      className="px-2 py-1 rounded bg-white border border-slate-200 text-[10px] font-mono text-slate-700 truncate"
                    >
                      {sheetNumberExample}
                    </div>
                  </button>

                  <button
                    type="button"
                    disabled={isExporting}
                    onClick={() => setNamingMode('smart')}
                    className={`sm:col-span-2 text-left p-2.5 rounded-lg border transition-colors cursor-pointer space-y-1.5 ${
                      namingMode === 'smart'
                        ? 'border-blue-500 bg-blue-50/70 ring-1 ring-blue-500/30'
                        : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 ${
                            namingMode === 'smart' ? 'border-blue-600' : 'border-slate-400'
                          }`}
                        >
                          {namingMode === 'smart' && (
                            <span className="w-2 h-2 rounded-full bg-blue-600" />
                          )}
                        </span>
                        <Sparkles className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                        <span className="text-xs font-semibold text-slate-900">Smart Filename</span>
                      </div>
                      <span className="text-[10px] text-slate-500">
                        Cleaned filename + opening page text
                      </span>
                    </div>
                    <div
                      title={smartNameExample}
                      className="px-2 py-1 rounded bg-white border border-slate-200 text-[10px] font-mono text-slate-700 truncate"
                    >
                      {smartNameExample}
                    </div>
                  </button>
                </div>
              )}

              {/* Smart Filename / Blueprint Group Sub-Controls */}
              {showSmartSubControls && (
                <div className="p-2.5 rounded-lg border border-slate-200 bg-slate-50/70 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <label className="flex items-start gap-2 cursor-pointer select-none min-w-0">
                      <input
                        type="checkbox"
                        checked={includePageNumbersInSmartName}
                        disabled={isExporting}
                        onChange={(e) => setIncludePageNumbersInSmartName(e.target.checked)}
                        className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                      <div className="min-w-0">
                        <div className="text-[11px] font-semibold text-slate-800">
                          Include original page numbers (P2-5)
                        </div>
                        <p className="text-[10px] text-slate-500 leading-snug">
                          Always added automatically if a page has no text or two files share the
                          same name.
                        </p>
                      </div>
                    </label>
                    <button
                      type="button"
                      disabled={isExporting}
                      onClick={() => setFillerEditorOpen((prev) => !prev)}
                      className={`shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded border text-[10px] font-medium transition-colors cursor-pointer ${
                        fillerEditorOpen
                          ? 'bg-blue-50 text-blue-700 border-blue-300'
                          : 'bg-white text-slate-600 border-slate-200 hover:text-slate-900 hover:bg-slate-100'
                      }`}
                    >
                      <SlidersHorizontal className="w-3 h-3 shrink-0" />
                      <span>Edit filler words...</span>
                    </button>
                  </div>

                  {/* Compact Inline Base Name Editor */}
                  {!editingBaseName ? (
                    <div className="flex items-center gap-1.5 pt-1.5 border-t border-slate-200/80 text-[11px] min-w-0">
                      <span className="text-slate-500 shrink-0">Base name:</span>
                      <span
                        title={effectiveDisplayBaseName}
                        className="font-mono font-medium text-slate-800 truncate min-w-0"
                      >
                        {effectiveDisplayBaseName}
                      </span>
                      <button
                        type="button"
                        disabled={isExporting}
                        onClick={() => {
                          setBaseNameDraft(effectiveDisplayBaseName);
                          setEditingBaseName(true);
                          window.setTimeout(() => {
                            baseNameInputRef.current?.focus();
                            baseNameInputRef.current?.select();
                          }, 0);
                        }}
                        className="text-[10px] font-semibold text-blue-700 hover:text-blue-900 hover:underline shrink-0 cursor-pointer ml-0.5"
                      >
                        Edit
                      </button>
                      {customBaseName.trim().length > 0 && (
                        <button
                          type="button"
                          disabled={isExporting}
                          onClick={() => setCustomBaseName('')}
                          className="text-[10px] font-medium text-slate-500 hover:text-slate-800 hover:underline shrink-0 cursor-pointer"
                        >
                          Reset
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5 pt-1.5 border-t border-slate-200/80 text-[11px] min-w-0">
                      <span className="text-slate-500 shrink-0">Base name:</span>
                      <input
                        ref={baseNameInputRef}
                        type="text"
                        value={baseNameDraft}
                        disabled={isExporting}
                        onChange={(e) => setBaseNameDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            e.stopPropagation();
                            const trimmed = baseNameDraft.trim();
                            setCustomBaseName(trimmed === autoCleanedBase ? '' : trimmed);
                            setEditingBaseName(false);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            setEditingBaseName(false);
                          }
                        }}
                        placeholder={autoCleanedBase}
                        aria-label="Custom base filename override"
                        className="flex-1 min-w-0 px-2 py-0.5 text-[11px] font-mono bg-white border border-blue-400 rounded text-slate-900 focus:outline-none focus:border-blue-600"
                      />
                      <button
                        type="button"
                        disabled={isExporting}
                        onClick={() => {
                          const trimmed = baseNameDraft.trim();
                          setCustomBaseName(trimmed === autoCleanedBase ? '' : trimmed);
                          setEditingBaseName(false);
                        }}
                        className="px-2 py-0.5 rounded bg-blue-600 hover:bg-blue-700 text-white text-[10px] font-semibold shrink-0 cursor-pointer"
                      >
                        Done
                      </button>
                    </div>
                  )}

                  {fillerEditorOpen && (
                    <div className="pt-2 border-t border-slate-200/90 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] font-medium text-slate-600">
                          Words stripped from base name (comma-separated):
                        </span>
                        <button
                          type="button"
                          disabled={isExporting}
                          onClick={handleResetFillerWords}
                          className="inline-flex items-center gap-1 text-[10px] font-medium text-blue-700 hover:text-blue-900 hover:underline cursor-pointer"
                        >
                          <RotateCcw className="w-2.5 h-2.5" />
                          <span>Reset defaults</span>
                        </button>
                      </div>
                      <input
                        type="text"
                        value={fillerWordsInput}
                        disabled={isExporting}
                        onChange={(e) => handleFillerWordsChange(e.target.value)}
                        aria-label="Filler words to remove from base filename"
                        className="w-full px-2 py-1 text-[11px] font-mono bg-white border border-slate-300 rounded text-slate-800 focus:outline-none focus:border-blue-500"
                      />
                      <div className="text-[10px] text-slate-500 truncate">
                        Auto-cleaned base name:{' '}
                        <span className="font-mono font-semibold text-slate-700">
                          {autoCleanedBase}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Section 3: Markups */}
            <div className="p-3 rounded-lg border border-slate-200 bg-slate-50/70">
              <label className="flex items-start gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeMarkups}
                  disabled={isExporting}
                  onChange={(e) => setIncludeMarkups(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                <div className="min-w-0 space-y-0.5">
                  <div className="text-xs font-semibold text-slate-900">
                    Include annotations &amp; markups (Recommended)
                  </div>
                  <p className="text-[11px] text-slate-500 leading-snug">
                    Saves your highlights, text, stamps, and measurements so they remain editable in
                    HezPDF and appear flattened in other PDF viewers. Uncheck to export clean,
                    unmarked pages.
                  </p>
                </div>
              </label>
            </div>

            {/* Section 4: Review & Edit Filenames (Bottom-positioned with 3-row live peek) */}
            <div className="rounded-lg border border-slate-200 bg-slate-50/60 overflow-hidden">
              <button
                type="button"
                disabled={isExporting}
                onClick={() => setReviewExpanded((prev) => !prev)}
                className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left hover:bg-slate-100/80 transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  {reviewExpanded ? (
                    <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  )}
                  <span className="text-xs font-semibold text-slate-800 truncate">
                    Review &amp; edit filenames ({entries.length}{' '}
                    {entries.length === 1 ? 'file' : 'files'})
                  </span>
                </div>
                {reviewCount > 0 && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-100 border border-amber-300 text-[10px] font-medium text-amber-800 shrink-0 tabular-nums">
                    <AlertTriangle className="w-3 h-3 shrink-0" />
                    <span>{reviewCount} need review</span>
                  </span>
                )}
              </button>

              {!reviewExpanded ? (
                /* Compact 3-Row Live Peek when collapsed */
                <div className="border-t border-slate-200 bg-white">
                  {entries.length === 0 ? (
                    <div className="px-3 py-2.5 text-[11px] text-slate-400">
                      {hasHardValidationErrors
                        ? 'Fix the page range error above to preview output filenames.'
                        : 'Select pages or enter page groups above to preview output filenames.'}
                    </div>
                  ) : (
                    <>
                      <div className="divide-y divide-slate-100">
                        {peekEntries.map((entry) => (
                          <div
                            key={entry.entryKey}
                            className={`flex items-center gap-1.5 px-2 py-1.5 ${
                              entry.needsReview ? 'bg-amber-50/60' : ''
                            }`}
                          >
                            <button
                              type="button"
                              disabled={!onJumpToPage || isExporting}
                              onClick={() => onJumpToPage?.(entry.pageNumber)}
                              title={`Jump to Page ${entry.pageNumber} to verify`}
                              aria-label={`Jump to Page ${entry.pageNumber} to verify`}
                              style={{ width: `${badgeColWidthCh}ch` }}
                              className={`shrink-0 text-center px-1 py-0.5 rounded bg-slate-100 border border-slate-200 text-[10px] font-mono font-semibold text-slate-700 tabular-nums transition-colors ${
                                onJumpToPage && !isExporting
                                  ? 'hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 cursor-pointer'
                                  : ''
                              }`}
                            >
                              {entry.pageLabel}
                            </button>
                            <span
                              title={entry.fileName}
                              className="flex-1 min-w-0 text-[11px] font-mono text-slate-700 truncate"
                            >
                              {entry.fileName}
                            </span>
                            {entry.reviewReason === 'untitled' && (
                              <span
                                title="No heading or sheet title found; using fallback page name"
                                className="px-1.5 py-0.5 rounded bg-amber-100/90 border border-amber-200 text-[10px] font-medium text-amber-800 shrink-0"
                              >
                                Untitled
                              </span>
                            )}
                            {entry.reviewReason === 'duplicate' && (
                              <span
                                title="Duplicate filename resolved automatically with a numbered suffix"
                                className="px-1.5 py-0.5 rounded bg-orange-100/90 border border-orange-200 text-[10px] font-medium text-orange-800 shrink-0"
                              >
                                Duplicate
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                      {remainingPeekCount > 0 && (
                        <button
                          type="button"
                          disabled={isExporting}
                          onClick={() => setReviewExpanded(true)}
                          className="w-full px-3 py-1.5 border-t border-slate-100 bg-slate-50/60 hover:bg-blue-50/50 text-left text-[11px] font-medium text-slate-500 hover:text-blue-700 transition-colors cursor-pointer"
                        >
                          &hellip; and {remainingPeekCount} more &middot; Click to review or edit
                          all
                        </button>
                      )}
                    </>
                  )}
                </div>
              ) : (
                /* Full Editable Filename Table when expanded */
                <div className="border-t border-slate-200 bg-white">
                  {reviewCount > 0 && (
                    <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 bg-amber-50/40 border-b border-slate-200/80">
                      <button
                        type="button"
                        disabled={isExporting}
                        onClick={() => setShowIssuesOnly((prev) => !prev)}
                        aria-pressed={showIssuesOnly}
                        className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[10px] font-semibold transition-colors cursor-pointer ${
                          showIssuesOnly
                            ? 'bg-amber-500 text-white border-amber-600'
                            : 'bg-amber-50 text-amber-800 border-amber-300 hover:bg-amber-100'
                        }`}
                      >
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                        <span>Show issues only ({reviewCount})</span>
                      </button>
                      {showIssuesOnly && (
                        <button
                          type="button"
                          onClick={() => setShowIssuesOnly(false)}
                          className="text-[10px] font-medium text-amber-800 hover:underline cursor-pointer"
                        >
                          Show all ({entries.length})
                        </button>
                      )}
                    </div>
                  )}

                  {displayedReviewEntries.length === 0 ? (
                    <div className="px-3 py-4 text-center text-[11px] text-slate-500">
                      {entries.length === 0
                        ? 'Select at least one page above to preview filenames.'
                        : 'No filename issues found.'}
                    </div>
                  ) : (
                    <div className="max-h-[240px] overflow-y-auto divide-y divide-slate-100">
                      {displayedReviewEntries.map((entry) => {
                        const inputVal =
                          customNamesByKey[entry.entryKey] !== undefined
                            ? customNamesByKey[entry.entryKey]
                            : entry.baseName;
                        return (
                          <div
                            key={entry.entryKey}
                            className={`flex items-center gap-1.5 px-2 py-1.5 hover:bg-slate-50/70 ${
                              entry.needsReview ? 'bg-amber-50/40' : ''
                            }`}
                          >
                            <button
                              type="button"
                              disabled={!onJumpToPage || isExporting}
                              onClick={() => onJumpToPage?.(entry.pageNumber)}
                              title={`Jump to Page ${entry.pageNumber} to verify`}
                              aria-label={`Jump to Page ${entry.pageNumber} to verify`}
                              style={{ width: `${badgeColWidthCh}ch` }}
                              className={`shrink-0 text-center px-1 py-0.5 rounded bg-slate-100 border border-slate-200 text-[10px] font-mono font-semibold text-slate-700 tabular-nums transition-colors ${
                                onJumpToPage && !isExporting
                                  ? 'hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 cursor-pointer'
                                  : ''
                              }`}
                            >
                              {entry.pageLabel}
                            </button>
                            <div className="flex-1 min-w-0 flex items-center bg-white border border-slate-300 rounded focus-within:border-blue-500 overflow-hidden">
                              <input
                                type="text"
                                value={inputVal}
                                disabled={isExporting}
                                onChange={(e) => {
                                  const nextVal = e.target.value;
                                  setCustomNamesByKey((prev) => ({
                                    ...prev,
                                    [entry.entryKey]: nextVal,
                                  }));
                                }}
                                aria-label={`Filename for ${entry.pageLabel}`}
                                className="flex-1 min-w-0 px-2 py-1 text-[11px] font-mono text-slate-900 bg-transparent focus:outline-none"
                              />
                              <span className="px-1 py-1 bg-slate-100 border-l border-slate-200 text-[10px] font-mono text-slate-500 select-none shrink-0">
                                .pdf
                              </span>
                            </div>
                            {entry.reviewReason === 'untitled' && (
                              <span
                                title="No heading or sheet title found; using fallback page name"
                                className="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-[10px] font-medium text-amber-800 shrink-0"
                              >
                                Untitled
                              </span>
                            )}
                            {entry.reviewReason === 'duplicate' && (
                              <span
                                title="Duplicate filename resolved automatically with a numbered suffix"
                                className="px-1.5 py-0.5 rounded bg-orange-50 border border-orange-200 text-[10px] font-medium text-orange-800 shrink-0"
                              >
                                Duplicate
                              </span>
                            )}
                            {entry.isCustomEdited && (
                              <button
                                type="button"
                                disabled={isExporting}
                                onClick={() => {
                                  setCustomNamesByKey((prev) => {
                                    const next = { ...prev };
                                    delete next[entry.entryKey];
                                    return next;
                                  });
                                }}
                                title="Reset to automatic filename"
                                aria-label={`Reset filename for ${entry.pageLabel}`}
                                className="p-1 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors shrink-0 cursor-pointer"
                              >
                                <RotateCcw className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            {errorMsg && (
              <div className="px-3 py-2 rounded-md bg-red-50 border border-red-200 text-xs text-red-700">
                {errorMsg}
              </div>
            )}
          </div>

          {/* Footer / Live Progress */}
          <div className="shrink-0 relative px-4 py-3 border-t border-slate-200 bg-slate-50/80">
            {isExporting ? (
              <div className="space-y-2 pr-3">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0 text-slate-700">
                    <Loader2 className="w-3.5 h-3.5 text-blue-600 animate-spin shrink-0" />
                    <span className="truncate font-mono text-[11px]">
                      {progress
                        ? `Exporting ${progress.current} / ${progress.total}: ${progress.fileName}`
                        : willUseZip
                        ? 'Preparing ZIP export...'
                        : 'Waiting for destination folder...'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleCancelActiveExport}
                    className="px-3 py-1 text-xs font-medium text-red-700 bg-white border border-red-300 hover:bg-red-50 rounded-md shrink-0 cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
                <div className="w-full h-1.5 rounded-full bg-slate-200 overflow-hidden">
                  <div
                    className="h-full bg-blue-600 transition-all duration-150"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-1.5 pr-3">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:text-slate-900 hover:bg-slate-200/70 rounded-md cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={exportDisabled}
                    onClick={() => void handleStartExport()}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed rounded-md shadow-xs transition-colors cursor-pointer"
                  >
                    <FolderOutput className="w-3.5 h-3.5 shrink-0" />
                    <span>{primaryButtonLabel}</span>
                  </button>
                </div>
                {isEmbeddedFrame && (
                  <p className="text-[10px] text-slate-500 text-right leading-snug">
                    Direct folder export is available when opened in a standalone browser tab or
                    desktop app.
                  </p>
                )}
              </div>
            )}

            {/* Bottom-Right Corner Resize Handle */}
            <div
              onPointerDown={handleResizePointerDown}
              title="Drag to resize"
              aria-label="Resize Split & Batch Export widget"
              className="absolute right-0.5 bottom-0.5 w-4 h-4 cursor-nwse-resize flex items-end justify-end p-0.5 text-slate-400 hover:text-blue-600 transition-colors select-none"
            >
              <svg
                viewBox="0 0 12 12"
                className="w-2.5 h-2.5 pointer-events-none"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              >
                <line x1="10" y1="4" x2="4" y2="10" />
                <line x1="10" y1="8" x2="8" y2="10" />
              </svg>
            </div>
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
      )}
    </OverlayPortal>
  );
};
