import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import {
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronRight,
  FileOutput,
  FolderOutput,
  GripHorizontal,
  GripVertical,
  Link2,
  ListPlus,
  Loader2,
  Minus,
  Pin,
  PinOff,
  Printer,
  RotateCcw,
  RotateCw,
  Scissors,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import {
  DistanceScale,
  ImportedPageGroup,
  MeasureSettings,
  PageDimension,
  PageQueue,
  PdfAnnotation,
  PrintHistoryEntry,
  SearchMatch,
} from '../types/pdf';
import { formatPageGroupRanges } from '../utils/pageGroups';
import {
  computePageAnnotationsSignature,
  drawAnnotationsOnThumbnailCanvas,
} from '../utils/thumbnailAnnotations';
import { pageRenderCache } from '../utils/pageRenderCache';
import { ensurePdfJsDoc } from '../utils/pdfJsLazyLoader';
import {
  DISCIPLINE_TRADE_LABELS,
  extractDisciplinePrefix,
  getBlueprintSidebarCropFraction,
  getCachedBlueprintSheetMeta,
  getDisciplineTradeName,
  subscribeBlueprintSheetMeta,
} from '../utils/blueprintSheetIndex';

export { extractDisciplinePrefix };
import {
  getPageDataHubProgress,
  subscribePageDataHub,
} from '../utils/pageDataHub';
import {
  DEFAULT_PAGES_PANEL_HEIGHT,
  DEFAULT_PAGES_PANEL_WIDTH,
  MAX_PAGES_PANEL_HEIGHT,
  MAX_PAGES_PANEL_WIDTH,
  MIN_PAGES_PANEL_HEIGHT,
  MIN_PAGES_PANEL_WIDTH,
} from '../utils/settingsPersistence';
import { OVERLAY_TIER_Z, OverlayPortal } from '../utils/uiStacking';
import { useUiPanelSnap } from '../hooks/useUiPanelSnap';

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
  width?: number;
  height?: number;
  isDetached: boolean;
  isPinned: boolean;
  isCollapsed: boolean;
  thumbnailCache: Map<string, CachedGroupThumbnail>;
  onDragMove: (x: number, y: number) => void;
  onResize?: (next: { width: number; height: number; x?: number; y?: number }) => void;
  onDockBack: () => void;
  onTogglePin: () => void;
  onToggleCollapse: () => void;
  onClose: () => void;
  onJumpToPage: (pageNumber: number) => void;
  onReorderGroups: (fromIdx: number, toIdx: number) => void;
  onReorderGroupBlock?: (fromStartIdx: number, count: number, insertBeforeGroupIdx: number) => void;
  onAutoSplitSingleGroup?: () => void;
  onSplitGroup?: (groupId: string) => void;
  onSplitAllGroups?: () => void;
  onLinkGroupIds?: (groupIds: string[]) => void;
  onUnstackStack?: (stackId: string) => void;
  onUnlinkGroupFromStack?: (groupId: string) => void;
  isBlueprintMode?: boolean;
  numPages?: number;
  virtualWindow?: { start: number; end: number };
  searchMatches?: SearchMatch[];
  isSearchOpen?: boolean;
  pageQueueModeActive?: boolean;
  activePageQueue?: PageQueue | null;
  allPageQueues?: PageQueue[];
  pageQueues?: PageQueue[];
  activePageQueueId?: string | null;
  onToggleQueuePage?: (pageNumber: number, shiftKey: boolean) => void;
  onTogglePageInQueue?: (pageNumber: number, queueId?: string) => void;
  onToggleQueuePagesGroup?: (pageNumbers: number[]) => void;
  printHistory?: PrintHistoryEntry[];
  onRotatePage?: (pageNumber: number, deltaDeg: number) => void;
  onExtractPage?: (pageNumber: number) => void;
  onDeletePage?: (pageNumber: number) => void;
  onOpenExportIndividualPdfs?: () => void;
  onOpenRevDateModal?: (pageNumber: number) => void;
  revDateLoadingPage?: number | null;
  revDateActivePage?: number | null;
}

function formatPrintedBadgeTooltip(entry: PrintHistoryEntry): string {
  const dateTime = new Date(entry.printedAt).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  const regionSuffix = entry.settings?.scope === 'region' ? ' · Region' : '';
  return `Last printed ${dateTime} · ${entry.paperLabel} @ ${entry.effectiveScalePct}%${regionSuffix}`;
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

const DISCIPLINE_SORT_STORAGE_KEY = 'hezpdf_discipline_sort_mode';
type DisciplineSortMode = 'standard' | 'pdf';

interface DisciplineTradeEntry {
  firstPage: number;
  firstSheetNumber: string;
  count: number;
}

interface DisciplineButtonItem {
  prefix: string;
  tradeName: string;
  present: boolean;
  firstPage: number | null;
  firstSheetNumber: string | null;
  count: number;
  isActive: boolean;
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
  width,
  height,
  isDetached,
  isPinned,
  isCollapsed,
  thumbnailCache,
  onDragMove,
  onResize,
  onDockBack,
  onTogglePin,
  onToggleCollapse,
  onClose,
  onJumpToPage,
  onReorderGroups,
  onReorderGroupBlock,
  onAutoSplitSingleGroup,
  onSplitGroup,
  onSplitAllGroups,
  onLinkGroupIds,
  onUnstackStack,
  onUnlinkGroupFromStack,
  isBlueprintMode = false,
  numPages,
  virtualWindow,
  searchMatches = [],
  isSearchOpen = false,
  pageQueueModeActive = false,
  activePageQueue = null,
  allPageQueues = [],
  pageQueues,
  activePageQueueId = null,
  onToggleQueuePage,
  onTogglePageInQueue,
  onToggleQueuePagesGroup,
  printHistory = [],
  onRotatePage,
  onExtractPage,
  onDeletePage,
  onOpenExportIndividualPdfs,
  onOpenRevDateModal,
  revDateLoadingPage = null,
  revDateActivePage = null,
}) => {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const visualItemRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const blueprintCardRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const headerDragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const [thumbRenderTick, setThumbRenderTick] = useState(0);
  const [l2PreviewTick, setL2PreviewTick] = useState(0);
  const [sheetMetaTick, setSheetMetaTick] = useState(0);
  const [disciplineSortMode, setDisciplineSortMode] = useState<DisciplineSortMode>(() => {
    if (typeof window === 'undefined') return 'standard';
    try {
      const saved = window.localStorage.getItem(DISCIPLINE_SORT_STORAGE_KEY);
      return saved === 'pdf' ? 'pdf' : 'standard';
    } catch {
      return 'standard';
    }
  });
  const [visibleBlueprintPages, setVisibleBlueprintPages] = useState<number[]>([]);
  const [panelScrollIdleTick, setPanelScrollIdleTick] = useState(0);
  const visibleBlueprintPagesRef = useRef<number[]>(visibleBlueprintPages);
  visibleBlueprintPagesRef.current = visibleBlueprintPages;
  const currentPageRef = useRef<number>(currentPage);
  currentPageRef.current = currentPage;
  const virtualWindowRef = useRef<{ start: number; end: number } | undefined>(virtualWindow);
  virtualWindowRef.current = virtualWindow;
  const isPanelScrollingRef = useRef(false);
  const lastPanelActivityAtRef = useRef<number>(0);
  const activeStage2TaskRef = useRef<RenderTask | null>(null);
  const wasPanelVisibleRef = useRef(false);
  const prevAutoScrollTabRef = useRef<string | null>(activeDocTabId);
  const pendingTopAlignPageRef = useRef<number | null>(null);
  const pendingTopAlignClearTimerRef = useRef<number | null>(null);
  const l2UrlMapRef = useRef<Map<string, string>>(new Map());
  const cacheTabId = activeDocTabId || 'default';

  useEffect(() => {
    return () => {
      if (pendingTopAlignClearTimerRef.current !== null) {
        window.clearTimeout(pendingTopAlignClearTimerRef.current);
        pendingTopAlignClearTimerRef.current = null;
      }
    };
  }, []);

  // Panel resize state (edge & corner dragging)
  type ResizeDir = 'e' | 's' | 'se' | 'w' | 'sw' | 'n' | 'ne' | 'nw';
  const [viewportBounds, setViewportBounds] = useState<{ w: number; h: number }>(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1280,
    h: typeof window !== 'undefined' ? window.innerHeight : 800,
  }));
  const [isResizing, setIsResizing] = useState(false);
  const [resizePreview, setResizePreview] = useState<{
    width: number;
    height: number;
    x?: number;
    y?: number;
  } | null>(null);
  const resizeDragRef = useRef<{
    dir: ResizeDir;
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    origWidth: number;
    origHeight: number;
    savedHeight: number;
  } | null>(null);
  const latestResizeRef = useRef<{ width: number; height: number; x?: number; y?: number } | null>(null);
  const onResizeRef = useRef(onResize);
  onResizeRef.current = onResize;

  const [blueprintReorderMode, setBlueprintReorderMode] = useState(false);
  const showBlueprintSheetList = isBlueprintMode && !blueprintReorderMode;

  // Always default Blueprint Reorder mode to OFF on tab/mode/visibility changes
  useEffect(() => {
    setBlueprintReorderMode(false);
  }, [activeDocTabId, isBlueprintMode, open, isCollapsed]);

  const totalBlueprintPages = Math.max(0, numPages ?? pdfDoc?.numPages ?? 0);
  const blueprintPageNumbers = useMemo(
    () =>
      isBlueprintMode
        ? Array.from({ length: totalBlueprintPages }, (_, i) => i + 1)
        : [],
    [isBlueprintMode, totalBlueprintPages]
  );

  // Search match counts per page (active only while search is open with matches)
  const matchCountByPage = useMemo(() => {
    const map = new Map<number, number>();
    if (!isSearchOpen || !searchMatches || searchMatches.length === 0) return map;
    for (let i = 0; i < searchMatches.length; i++) {
      const p = searchMatches[i].pageNumber;
      map.set(p, (map.get(p) || 0) + 1);
    }
    return map;
  }, [isSearchOpen, searchMatches]);

  const [showMatchesOnly, setShowMatchesOnly] = useState(false);

  // Auto-reset "Matches only" filter whenever search closes or yields zero matches
  useEffect(() => {
    if (matchCountByPage.size === 0 && showMatchesOnly) {
      setShowMatchesOnly(false);
    }
  }, [matchCountByPage.size, showMatchesOnly]);

  const displayedBlueprintPageNumbers = useMemo(() => {
    if (!showMatchesOnly || matchCountByPage.size === 0) return blueprintPageNumbers;
    return blueprintPageNumbers.filter((p) => (matchCountByPage.get(p) || 0) > 0);
  }, [blueprintPageNumbers, showMatchesOnly, matchCountByPage]);

  const effectiveQueues = pageQueues ?? allPageQueues;
  const effectiveActiveQueue = useMemo(() => {
    if (activePageQueueId) {
      const byId = effectiveQueues.find((q) => q.id === activePageQueueId);
      if (byId) return byId;
    }
    return activePageQueue ?? effectiveQueues[0] ?? null;
  }, [effectiveQueues, activePageQueueId, activePageQueue]);

  const lastPrintedByPage = useMemo(() => {
    const map = new Map<number, PrintHistoryEntry>();
    if (!printHistory || printHistory.length === 0) return map;
    for (const entry of printHistory) {
      if (!entry || !Array.isArray(entry.pages)) continue;
      for (const p of entry.pages) {
        const existing = map.get(p);
        if (!existing || entry.printedAt > existing.printedAt) {
          map.set(p, entry);
        }
      }
    }
    return map;
  }, [printHistory]);

  const activeQueuePageSet = useMemo(
    () => new Set(effectiveActiveQueue?.pages || []),
    [effectiveActiveQueue]
  );

  const otherQueueCountByPage = useMemo(() => {
    const map = new Map<number, number>();
    if (!pageQueueModeActive || !effectiveQueues || effectiveQueues.length === 0) return map;
    for (const q of effectiveQueues) {
      if (effectiveActiveQueue && q.id === effectiveActiveQueue.id) continue;
      for (const p of q.pages) {
        map.set(p, (map.get(p) || 0) + 1);
      }
    }
    return map;
  }, [pageQueueModeActive, effectiveQueues, effectiveActiveQueue]);

  // Right-click context menu state for per-page actions (Blueprint & Default modes)
  const [contextMenu, setContextMenu] = useState<{
    pageNum: number;
    x: number;
    y: number;
  } | null>(null);

  useEffect(() => {
    if (!open || isCollapsed) {
      setContextMenu(null);
    }
  }, [open, isCollapsed, activeDocTabId]);

  useEffect(() => {
    if (!contextMenu) return;
    const handleOutsideMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-pages-context-menu="true"]')) return;
      setContextMenu(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setContextMenu(null);
      }
    };
    const scrollEl = listScrollRef.current;
    const handleScroll = () => setContextMenu(null);

    window.addEventListener('mousedown', handleOutsideMouseDown);
    window.addEventListener('keydown', handleKeyDown, true);
    scrollEl?.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      window.removeEventListener('mousedown', handleOutsideMouseDown);
      window.removeEventListener('keydown', handleKeyDown, true);
      scrollEl?.removeEventListener('scroll', handleScroll);
    };
  }, [contextMenu]);

  // Pointer-based drag-and-drop state for reordering group cards and stacks
  const [dragState, setDragState] = useState<{
    fromVisualIdx: number;
    fromStartGroupIdx: number;
    fromGroupCount: number;
    itemId: string;
    label: string;
    totalPages: number;
    pointerX: number;
    pointerY: number;
    dropGapIdx: number;
  } | null>(null);

  const pendingPressRef = useRef<{
    pointerId: number;
    fromVisualIdx: number;
    fromStartGroupIdx: number;
    fromGroupCount: number;
    itemId: string;
    label: string;
    totalPages: number;
    firstPage: number | null;
    startX: number;
    startY: number;
    didDrag: boolean;
  } | null>(null);

  // Expanded stacks (collapsed by default) & multi-select state in Default Mode
  const [expandedStackIds, setExpandedStackIds] = useState<Set<string>>(() => new Set());
  const [selectedVisualIds, setSelectedVisualIds] = useState<Set<string>>(() => new Set());
  const lastSelectedVisualIdxRef = useRef<number | null>(null);

  const dragStateRef = useRef(dragState);
  dragStateRef.current = dragState;
  const groupsRef = useRef(groups);
  groupsRef.current = groups;
  const onJumpToPageRef = useRef(onJumpToPage);
  onJumpToPageRef.current = onJumpToPage;
  const onReorderGroupsRef = useRef(onReorderGroups);
  onReorderGroupsRef.current = onReorderGroups;
  const onReorderGroupBlockRef = useRef(onReorderGroupBlock);
  onReorderGroupBlockRef.current = onReorderGroupBlock;
  const onAutoSplitSingleGroupRef = useRef(onAutoSplitSingleGroup);
  onAutoSplitSingleGroupRef.current = onAutoSplitSingleGroup;

  const lastThumbByBaseKeyRef = useRef<Record<string, CachedGroupThumbnail>>({});

  // Auto-split single multi-page group when Pages panel shows the draggable page-card list
  useEffect(() => {
    if (!open || isCollapsed || showBlueprintSheetList || isBusy) return;
    if (groups.length === 1 && groups[0].pageCount > 1) {
      onAutoSplitSingleGroupRef.current?.();
    }
  }, [open, isCollapsed, showBlueprintSheetList, isBusy, activeDocTabId, groups]);

  // Clear multi-select on tab/mode change or close
  useEffect(() => {
    setSelectedVisualIds(new Set());
    lastSelectedVisualIdxRef.current = null;
  }, [activeDocTabId, showBlueprintSheetList, open]);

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
      groups.map((group, groupIdx) => {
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
          groupIdx,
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

  const displayedCardMetaList = useMemo(() => {
    if (!showMatchesOnly || matchCountByPage.size === 0) return cardMetaList;
    return cardMetaList.filter((item) =>
      item.group.pageNumbers.some((p) => (matchCountByPage.get(p) || 0) > 0)
    );
  }, [cardMetaList, showMatchesOnly, matchCountByPage]);

  type CardMetaItem = (typeof cardMetaList)[number];
  type VisualDefaultItem =
    | {
        kind: 'group';
        id: string;
        startGroupIdx: number;
        groupCount: number;
        groupIds: string[];
        pageNumbers: number[];
        totalPages: number;
        firstPage: number | null;
        label: string;
        meta: CardMetaItem;
      }
    | {
        kind: 'stack';
        id: string;
        stackId: string;
        startGroupIdx: number;
        groupCount: number;
        groupIds: string[];
        pageNumbers: number[];
        totalPages: number;
        firstPage: number | null;
        label: string;
        items: CardMetaItem[];
      };

  const visualDefaultItems = useMemo<VisualDefaultItem[]>(() => {
    const out: VisualDefaultItem[] = [];
    let i = 0;
    while (i < displayedCardMetaList.length) {
      const curr = displayedCardMetaList[i];
      const sid = curr.group.stackId;
      if (sid && !showMatchesOnly) {
        let j = i + 1;
        while (j < displayedCardMetaList.length && displayedCardMetaList[j].group.stackId === sid) {
          j += 1;
        }
        const run = displayedCardMetaList.slice(i, j);
        if (run.length >= 2) {
          const allPages = run.flatMap((m) => m.group.pageNumbers);
          const totalPages = run.reduce((sum, m) => sum + m.group.pageCount, 0);
          out.push({
            kind: 'stack',
            id: `stack:${sid}`,
            stackId: sid,
            startGroupIdx: run[0].groupIdx,
            groupCount: run.length,
            groupIds: run.map((m) => m.group.id),
            pageNumbers: allPages,
            totalPages,
            firstPage: run[0].firstPage,
            label: `Stack (${run.length} items)`,
            items: run,
          });
          i = j;
          continue;
        }
      }
      out.push({
        kind: 'group',
        id: curr.group.id,
        startGroupIdx: curr.groupIdx,
        groupCount: 1,
        groupIds: [curr.group.id],
        pageNumbers: curr.group.pageNumbers,
        totalPages: curr.group.pageCount,
        firstPage: curr.firstPage,
        label: curr.group.fileName,
        meta: curr,
      });
      i += 1;
    }
    return out;
  }, [displayedCardMetaList, showMatchesOnly]);

  const visualDefaultItemsRef = useRef<VisualDefaultItem[]>(visualDefaultItems);
  visualDefaultItemsRef.current = visualDefaultItems;

  // Prune stale selected/expanded IDs when visual items change
  useEffect(() => {
    const validIds = new Set(visualDefaultItems.map((it) => it.id));
    setSelectedVisualIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (validIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
    const validStackIds = new Set(
      visualDefaultItems.filter((it) => it.kind === 'stack').map((it) => it.stackId)
    );
    setExpandedStackIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const sid of prev) {
        if (validStackIds.has(sid)) next.add(sid);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [visualDefaultItems]);

  // Clear multi-select on Escape
  useEffect(() => {
    if (!open || isCollapsed || selectedVisualIds.size === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !dragStateRef.current && !contextMenu) {
        setSelectedVisualIds(new Set());
        lastSelectedVisualIdxRef.current = null;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, isCollapsed, selectedVisualIds.size, contextMenu]);

  const hasMultiPageGroup = useMemo(
    () => !showBlueprintSheetList && groups.some((g) => g.pageCount > 1),
    [showBlueprintSheetList, groups]
  );

  const handleToggleStackExpand = (stackId: string) => {
    setExpandedStackIds((prev) => {
      const next = new Set(prev);
      if (next.has(stackId)) next.delete(stackId);
      else next.add(stackId);
      return next;
    });
  };

  const handleStackSelectedItems = () => {
    if (selectedVisualIds.size < 2 || !onLinkGroupIds) return;
    const groupIdsToLink: string[] = [];
    for (const item of visualDefaultItems) {
      if (selectedVisualIds.has(item.id)) {
        groupIdsToLink.push(...item.groupIds);
      }
    }
    if (groupIdsToLink.length < 2) return;
    setSelectedVisualIds(new Set());
    lastSelectedVisualIdxRef.current = null;
    onLinkGroupIds(groupIdsToLink);
  };

  // Track viewport bounds on window resize (undocked position anchor memory is managed by useUiPanelSnap)
  useEffect(() => {
    if (!open) return;
    const handleWindowResize = () => {
      setViewportBounds({
        w: window.innerWidth,
        h: window.innerHeight,
      });
    };
    window.addEventListener('resize', handleWindowResize);
    return () => window.removeEventListener('resize', handleWindowResize);
  }, [open]);

  // Render and cache lightweight top-25% thumbnails (PDF page + live annotations) in card/reorder list view
  useEffect(() => {
    if (!open || isCollapsed || showBlueprintSheetList || !isPdfDocReady) return;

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
      let lazyDoc: PDFDocumentProxy | null = pdfDoc;
      for (const item of missing) {
        if (cancelled) break;
        if (thumbnailCache.has(item.cacheKey)) continue;
        if (item.firstPage < 1 || (pdfDoc && item.firstPage > pdfDoc.numPages)) continue;

        try {
          const canvas = document.createElement('canvas');
          const ctx = canvas.getContext('2d');
          if (!ctx) continue;

          const dim = pageDimensions[item.firstPage] || pageDimensions[1];
          let baseW = dim?.width || 612;
          let baseH = dim?.height || 792;
          let renderedFromPreview = false;

          const previewBlob = await pageRenderCache.getPreviewBlob(
            cacheTabId,
            pdfDocRevision,
            item.firstPage
          );
          if (cancelled) break;

          if (previewBlob && typeof createImageBitmap === 'function') {
            try {
              const bmp = await createImageBitmap(previewBlob);
              if (cancelled) {
                bmp.close();
                break;
              }
              const targetWidth = 264;
              const scaleRatio = targetWidth / Math.max(1, bmp.width);
              canvas.width = Math.max(1, Math.round(bmp.width * scaleRatio));
              canvas.height = Math.max(1, Math.round(bmp.height * scaleRatio));
              ctx.fillStyle = '#FFFFFF';
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
              bmp.close();
              renderedFromPreview = true;
            } catch {
              renderedFromPreview = false;
            }
          }

          if (!renderedFromPreview && pageRenderCache.isPdfiumAvailable()) {
            try {
              let pdfiumRev = pageRenderCache.getPdfiumDocRevision(cacheTabId, pdfDocRevision);
              await pageRenderCache.waitForPdfiumDocRegistered(cacheTabId, pdfiumRev);
              if (cancelled) break;
              pdfiumRev = pageRenderCache.getPdfiumDocRevision(cacheTabId, pdfDocRevision);
              const targetWidth = 264;
              const thumbScale = Math.max(
                0.2,
                Math.min(0.85, targetWidth / Math.max(1, baseW))
              );
              const renderW = Math.max(1, Math.round(baseW * thumbScale));
              const renderH = Math.max(1, Math.round(baseH * thumbScale));
              const bmp = await pageRenderCache.renderPageToImageBitmapViaPdfium({
                docKey: cacheTabId,
                revision: pdfiumRev,
                pageIndex: Math.max(0, item.firstPage - 1),
                widthPx: renderW,
                heightPx: renderH,
                tier: 'l2',
              });
              if (cancelled) {
                bmp.close();
                break;
              }
              canvas.width = Math.max(1, bmp.width);
              canvas.height = Math.max(1, bmp.height);
              ctx.fillStyle = '#FFFFFF';
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
              bmp.close();
              renderedFromPreview = true;
            } catch {
              if (cancelled) break;
              continue;
            }
          }

          if (!renderedFromPreview) {
            if (pageRenderCache.isPdfiumAvailable()) {
              continue;
            }
            if (!lazyDoc) {
              lazyDoc = await ensurePdfJsDoc(activeDocTabId, 'pages-panel-thumbnail-fallback');
              if (cancelled) break;
            }
            if (!lazyDoc || item.firstPage > lazyDoc.numPages) continue;

            const page = await lazyDoc.getPage(item.firstPage);
            if (cancelled) break;

            const baseVp = page.getViewport({ scale: 1 });
            baseW = baseVp.width;
            baseH = baseVp.height;
            const targetWidth = 264;
            const thumbScale = Math.max(
              0.2,
              Math.min(0.85, targetWidth / Math.max(1, baseVp.width))
            );
            const vp = page.getViewport({ scale: thumbScale });

            canvas.width = Math.max(1, Math.round(vp.width));
            canvas.height = Math.max(1, Math.round(vp.height));

            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, canvas.width, canvas.height);

            const task = page.render({ canvas, canvasContext: ctx, viewport: vp });
            activeTask = task;
            await task.promise;
            activeTask = null;

            if (cancelled) break;
          }

          if (item.pageAnnots.length > 0) {
            await drawAnnotationsOnThumbnailCanvas({
              ctx,
              pageAnnotations: item.pageAnnots,
              canvasWidth: canvas.width,
              canvasHeight: canvas.height,
              baseWidthPt: baseW,
              baseHeightPt: baseH,
              measureSettings,
              distanceScale,
            });
          }

          if (cancelled) break;

          const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
          if (thumbnailCache.size >= 240) {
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
    showBlueprintSheetList,
    pdfDoc,
    isPdfDocReady,
    pdfDocRevision,
    cardMetaList,
    thumbnailCache,
    measureSettings,
    distanceScale,
  ]);

  // Center active page/group inside the Pages panel's own scrollable container on currentPage change (both modes)
  // Fires ONLY on currentPage / panel visibility / mode / tab changes — never fights manual panel scrolling
  useEffect(() => {
    const isVisible = open && !isCollapsed;
    if (!isVisible) {
      wasPanelVisibleRef.current = false;
      return;
    }

    const tabChanged = prevAutoScrollTabRef.current !== activeDocTabId;
    prevAutoScrollTabRef.current = activeDocTabId;
    const isInitialOpen = !wasPanelVisibleRef.current || tabChanged;
    wasPanelVisibleRef.current = true;

    const centerActiveItem = () => {
      const container = listScrollRef.current;
      if (!container) return;

      let targetEl: HTMLDivElement | null = null;
      if (showBlueprintSheetList) {
        targetEl = blueprintCardRefs.current[currentPage] ?? null;
      } else {
        const activeGroup = groupsRef.current.find((g) => g.pageNumbers.includes(currentPage));
        if (activeGroup) {
          targetEl = cardRefs.current[activeGroup.id] ?? null;
        }
      }
      if (!targetEl) return;

      const cRect = container.getBoundingClientRect();
      const tRect = targetEl.getBoundingClientRect();
      const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);

      if (showBlueprintSheetList && pendingTopAlignPageRef.current === currentPage) {
        pendingTopAlignPageRef.current = null;
        if (pendingTopAlignClearTimerRef.current !== null) {
          window.clearTimeout(pendingTopAlignClearTimerRef.current);
          pendingTopAlignClearTimerRef.current = null;
        }
        const topPadding = 8;
        const targetTopInScroll = container.scrollTop + (tRect.top - cRect.top) - topPadding;
        const nextScrollTop = Math.max(0, Math.min(maxScrollTop, targetTopInScroll));
        container.scrollTo({
          top: nextScrollTop,
          behavior: isInitialOpen ? 'auto' : 'smooth',
        });
        return;
      }

      const targetCenterInScroll =
        container.scrollTop + (tRect.top - cRect.top) + tRect.height / 2;
      const nextScrollTop = Math.max(
        0,
        Math.min(maxScrollTop, targetCenterInScroll - container.clientHeight / 2)
      );

      container.scrollTo({
        top: nextScrollTop,
        behavior: isInitialOpen ? 'auto' : 'smooth',
      });
    };

    if (isInitialOpen) {
      const rafId = window.requestAnimationFrame(centerActiveItem);
      return () => window.cancelAnimationFrame(rafId);
    }

    centerActiveItem();
  }, [currentPage, open, isCollapsed, showBlueprintSheetList, activeDocTabId]);

  // Blueprint Mode: revoke L2 preview object URLs cleanly by scope prefix (safe across tab/revision swaps)
  useEffect(() => {
    const map = l2UrlMapRef.current;
    const scopePrefix = `${cacheTabId}:${pdfDocRevision}:`;
    if (!open || !isBlueprintMode) {
      if (map.size > 0) {
        for (const url of map.values()) {
          URL.revokeObjectURL(url);
        }
        map.clear();
      }
      return;
    }
    return () => {
      for (const [key, url] of map.entries()) {
        if (key.startsWith(scopePrefix)) {
          URL.revokeObjectURL(url);
          map.delete(key);
        }
      }
    };
  }, [open, isBlueprintMode, cacheTabId, pdfDocRevision]);

  // Revoke any remaining L2 preview object URLs on unmount
  useEffect(() => {
    const map = l2UrlMapRef.current;
    return () => {
      for (const url of map.values()) {
        URL.revokeObjectURL(url);
      }
      map.clear();
    };
  }, []);

  // Blueprint Mode: track active scrolling inside the Pages panel with a 900ms scroll-idle debounce
  useEffect(() => {
    if (!open || isCollapsed || !isBlueprintMode) {
      isPanelScrollingRef.current = false;
      return;
    }

    const rootEl = listScrollRef.current;
    if (!rootEl) return;

    lastPanelActivityAtRef.current = performance.now();
    let idleTimerId: number | null = window.setTimeout(() => {
      idleTimerId = null;
      isPanelScrollingRef.current = false;
      setPanelScrollIdleTick((n) => n + 1);
    }, 900);

    const handlePanelScroll = () => {
      isPanelScrollingRef.current = true;
      lastPanelActivityAtRef.current = performance.now();
      if (activeStage2TaskRef.current) {
        try {
          activeStage2TaskRef.current.cancel();
        } catch {
          // ignore
        }
        activeStage2TaskRef.current = null;
      }
      if (idleTimerId !== null) {
        window.clearTimeout(idleTimerId);
      }
      idleTimerId = window.setTimeout(() => {
        idleTimerId = null;
        isPanelScrollingRef.current = false;
        setPanelScrollIdleTick((n) => n + 1);
      }, 900);
    };

    rootEl.addEventListener('scroll', handlePanelScroll, { passive: true });
    return () => {
      rootEl.removeEventListener('scroll', handlePanelScroll);
      if (idleTimerId !== null) {
        window.clearTimeout(idleTimerId);
      }
      isPanelScrollingRef.current = false;
    };
  }, [open, isCollapsed, isBlueprintMode, activeDocTabId, pdfDocRevision]);

  // Blueprint Mode: lightweight visibility observer scoped to the panel scroll container
  // Updates visibleBlueprintPages immediately via rAF for 0ms L2 WebP previews & sheet metadata priority
  useEffect(() => {
    if (!open || isCollapsed || !isBlueprintMode || displayedBlueprintPageNumbers.length === 0) {
      setVisibleBlueprintPages([]);
      return;
    }
    const rootEl = listScrollRef.current;
    if (!rootEl || typeof IntersectionObserver === 'undefined') {
      const curP = currentPageRef.current;
      const seedEnd = Math.min(totalBlueprintPages, Math.max(8, curP + 4));
      const seedStart = Math.max(1, seedEnd - 11);
      const fallbackPages: number[] = [];
      for (let p = seedStart; p <= seedEnd; p++) fallbackPages.push(p);
      setVisibleBlueprintPages(fallbackPages);
      return;
    }

    const visibleSet = new Set<number>();
    let visibleRafId: number | null = null;

    const flushVisible = () => {
      visibleRafId = null;
      const sorted = Array.from(visibleSet).sort((a, b) => a - b);
      setVisibleBlueprintPages((prev) => {
        if (prev.length === sorted.length && prev.every((v, idx) => v === sorted[idx])) {
          return prev;
        }
        return sorted;
      });
    };

    const observer = new IntersectionObserver(
      (entries) => {
        let visibleChanged = false;
        for (const entry of entries) {
          const raw = (entry.target as HTMLElement).dataset.bpPageNum;
          const pageNum = raw ? Number(raw) : NaN;
          if (!Number.isFinite(pageNum) || pageNum < 1) continue;
          if (entry.isIntersecting) {
            if (!visibleSet.has(pageNum)) {
              visibleSet.add(pageNum);
              visibleChanged = true;
            }
          } else if (visibleSet.has(pageNum)) {
            visibleSet.delete(pageNum);
            visibleChanged = true;
          }
        }
        if (visibleChanged && visibleRafId === null) {
          visibleRafId = window.requestAnimationFrame(flushVisible);
        }
      },
      {
        root: rootEl,
        rootMargin: '140px 0px',
        threshold: 0,
      }
    );

    for (const pageNum of displayedBlueprintPageNumbers) {
      const cardEl = blueprintCardRefs.current[pageNum];
      if (cardEl) {
        observer.observe(cardEl);
      }
    }

    return () => {
      if (visibleRafId !== null) {
        window.cancelAnimationFrame(visibleRafId);
      }
      observer.disconnect();
    };
  }, [open, isCollapsed, isBlueprintMode, displayedBlueprintPageNumbers, totalBlueprintPages]);

  // Blueprint Mode: subscribe directly to Blueprint Sheet Meta + Universal Page Data Hub progress
  // (populated rapidly in ~1-2s by ephemeral Worker 2, or 0ms on reopen from IndexedDB)
  useEffect(() => {
    if (!open || isCollapsed || !isBlueprintMode) return;
    setSheetMetaTick((n) => n + 1);
    const unsubMeta = subscribeBlueprintSheetMeta(cacheTabId, pdfDocRevision, () => {
      setSheetMetaTick((n) => n + 1);
    });
    const unsubHub = subscribePageDataHub(cacheTabId, pdfDocRevision, () => {
      setSheetMetaTick((n) => n + 1);
    });
    return () => {
      unsubMeta();
      unsubHub();
    };
  }, [open, isCollapsed, isBlueprintMode, cacheTabId, pdfDocRevision]);

  // Blueprint Mode Stage 1: hydrate L3 OPFS previews for visible cards & listen lightly to L2 cache progress
  useEffect(() => {
    if (!open || isCollapsed || !isBlueprintMode) return;
    let cancelled = false;

    const ensureL2UrlForPage = (pageNum: number, blob: Blob | null): boolean => {
      if (cancelled || !blob || blob.size === 0) return false;
      const l2Key = `${cacheTabId}:${pdfDocRevision}:${pageNum}`;
      if (l2UrlMapRef.current.has(l2Key)) return false;
      l2UrlMapRef.current.set(l2Key, URL.createObjectURL(blob));
      return true;
    };

    const unsubscribe = pageRenderCache.subscribeCacheProgress((prog) => {
      if (cancelled || prog.tabId !== cacheTabId) return;
      let addedAny = false;
      for (const pageNum of visibleBlueprintPagesRef.current) {
        const l2Key = `${cacheTabId}:${pdfDocRevision}:${pageNum}`;
        if (l2UrlMapRef.current.has(l2Key)) continue;
        const blob = pageRenderCache.getCachedPreviewBlobSync(cacheTabId, pdfDocRevision, pageNum);
        if (ensureL2UrlForPage(pageNum, blob)) {
          addedAny = true;
        }
      }
      if (addedAny) {
        setL2PreviewTick((n) => n + 1);
      }
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [open, isCollapsed, isBlueprintMode, cacheTabId, pdfDocRevision]);

  // Derived crop bucket signature so Stage 2 crisp thumbnails re-render only when the detected sidebar boundary tightens
  const activeSidebarCropSignature = useMemo(() => {
    void sheetMetaTick;
    if (!isBlueprintMode) return 'default';
    const d1 = pageDimensions[1];
    if (!d1 || d1.width <= 0 || d1.height <= 0) return 'fallback';
    const frac = getBlueprintSidebarCropFraction(cacheTabId, pdfDocRevision, d1.width, d1.height);
    return String(Math.round(frac * 1000));
  }, [isBlueprintMode, pageDimensions, cacheTabId, pdfDocRevision, sheetMetaTick]);

  // Blueprint Mode Stage 1: async L3 OPFS lookup for currently visible pages missing an L2 RAM blob
  useEffect(() => {
    if (!open || isCollapsed || !showBlueprintSheetList || visibleBlueprintPages.length === 0) return;
    let cancelled = false;

    const missingOpfsPages = visibleBlueprintPages.filter((pageNum) => {
      const l2Key = `${cacheTabId}:${pdfDocRevision}:${pageNum}`;
      if (l2UrlMapRef.current.has(l2Key)) return false;
      const d = pageDimensions[pageNum] || pageDimensions[1];
      const cropBucket =
        d && d.width > 0 && d.height > 0
          ? Math.round(
              getBlueprintSidebarCropFraction(cacheTabId, pdfDocRevision, d.width, d.height) * 1000
            )
          : 111;
      const bpCacheKey = `${activeDocTabId || 'doc'}:${pdfDocRevision}:bp-tb:${pageNum}:${pageTransformRevision}:c${cropBucket}`;
      if (thumbnailCache.has(bpCacheKey)) return false;
      const syncBlob = pageRenderCache.getCachedPreviewBlobSync(cacheTabId, pdfDocRevision, pageNum);
      if (syncBlob && syncBlob.size > 0) {
        l2UrlMapRef.current.set(l2Key, URL.createObjectURL(syncBlob));
        return false;
      }
      return true;
    });

    if (missingOpfsPages.length === 0) return;

    void (async () => {
      for (const pageNum of missingOpfsPages) {
        if (cancelled) break;
        const l2Key = `${cacheTabId}:${pdfDocRevision}:${pageNum}`;
        if (l2UrlMapRef.current.has(l2Key)) continue;
        const blob = await pageRenderCache.getPreviewBlob(cacheTabId, pdfDocRevision, pageNum);
        if (cancelled || !blob || blob.size === 0) continue;
        if (!l2UrlMapRef.current.has(l2Key)) {
          l2UrlMapRef.current.set(l2Key, URL.createObjectURL(blob));
          setL2PreviewTick((n) => n + 1);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    open,
    isCollapsed,
    showBlueprintSheetList,
    visibleBlueprintPages,
    cacheTabId,
    activeDocTabId,
    pdfDocRevision,
    pageTransformRevision,
    thumbnailCache,
  ]);

  // Blueprint Mode Stage 2: ultra-lazy crisp 200x150 PDF.js bottom-right 4" x 3" upgrade
  // ONLY runs after the Pages panel has been completely stationary for >= 900ms and yields to main-viewport renders
  useEffect(() => {
    if (!open || isCollapsed || !showBlueprintSheetList || !pdfDoc || !isPdfDocReady) return;
    if (visibleBlueprintPages.length === 0) return;
    if (isPanelScrollingRef.current) return;

    const elapsedSinceActivity = performance.now() - lastPanelActivityAtRef.current;
    if (elapsedSinceActivity < 880) return;

    const getBpCacheKey = (pageNum: number, exactW?: number, exactH?: number) => {
      const d = pageDimensions[pageNum] || pageDimensions[1];
      const w = exactW && exactW > 0 ? exactW : d?.width;
      const h = exactH && exactH > 0 ? exactH : d?.height;
      const cropBucket =
        w && w > 0 && h && h > 0
          ? Math.round(getBlueprintSidebarCropFraction(cacheTabId, pdfDocRevision, w, h) * 1000)
          : 111;
      return `${activeDocTabId || 'doc'}:${pdfDocRevision}:bp-tb:${pageNum}:${pageTransformRevision}:c${cropBucket}`;
    };

    // Prioritize current page first if visible, then visible rows top-to-bottom
    const orderedPages = [...visibleBlueprintPages].sort((a, b) => {
      if (a === currentPage) return -1;
      if (b === currentPage) return 1;
      return a - b;
    });

    const missingPages = orderedPages.filter(
      (pageNum) =>
        pageNum >= 1 && pageNum <= pdfDoc.numPages && !thumbnailCache.has(getBpCacheKey(pageNum))
    );
    if (missingPages.length === 0) return;

    let cancelled = false;
    const slotSignal = { cancelled: false };

    const run = async () => {
      for (const pageNum of missingPages) {
        if (cancelled || isPanelScrollingRef.current) break;
        if (thumbnailCache.has(getBpCacheKey(pageNum))) continue;
        if (pageNum < 1 || pageNum > pdfDoc.numPages) continue;

        const releaseSlot = await pageRenderCache.acquireForegroundRenderSlot(false, slotSignal);
        let canvas: HTMLCanvasElement | null = null;
        let pageRef: Awaited<ReturnType<PDFDocumentProxy['getPage']>> | null = null;
        try {
          if (cancelled || isPanelScrollingRef.current) break;

          const page = await pdfDoc.getPage(pageNum);
          pageRef = page;
          if (cancelled || isPanelScrollingRef.current) break;

          const baseVp = page.getViewport({ scale: 1 });
          const cacheKey = getBpCacheKey(pageNum, baseVp.width, baseVp.height);
          if (thumbnailCache.has(cacheKey)) continue;

          // Dynamic detected right-edge title-block crop (4:3 aspect ratio matching 100x75 thumbnail)
          const cropFrac = getBlueprintSidebarCropFraction(
            cacheTabId,
            pdfDocRevision,
            baseVp.width,
            baseVp.height
          );
          const cropW = Math.min(baseVp.width, Math.max(1, baseVp.width * cropFrac));
          const cropH = Math.min(baseVp.height, Math.max(1, cropW * 0.75));
          const cropX = Math.max(0, baseVp.width - cropW);
          const cropY = Math.max(0, baseVp.height - cropH);

          const targetWidth = 200;
          const thumbScale = targetWidth / Math.max(1, cropW);
          const canvasW = Math.max(1, Math.round(cropW * thumbScale));
          const canvasH = Math.max(1, Math.round(cropH * thumbScale));

          const vp = page.getViewport({
            scale: thumbScale,
            offsetX: -cropX * thumbScale,
            offsetY: -cropY * thumbScale,
          });

          canvas = document.createElement('canvas');
          canvas.width = canvasW;
          canvas.height = canvasH;
          const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
          if (!ctx) continue;

          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, canvasW, canvasH);

          const task = page.render({ canvas, canvasContext: ctx, viewport: vp });
          activeStage2TaskRef.current = task;
          await task.promise;
          if (activeStage2TaskRef.current === task) {
            activeStage2TaskRef.current = null;
          }

          if (cancelled || isPanelScrollingRef.current) break;

          const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
          if (thumbnailCache.size >= 240) {
            const oldestKey = thumbnailCache.keys().next().value;
            if (oldestKey) thumbnailCache.delete(oldestKey);
          }
          thumbnailCache.set(cacheKey, {
            dataUrl,
            width: canvasW,
            height: canvasH,
          });
          setThumbRenderTick((n) => n + 1);
        } catch (err) {
          activeStage2TaskRef.current = null;
          if (!cancelled) {
            const name = (err as Error)?.name;
            if (name !== 'RenderingCancelledException') {
              // Ignore transient cancellations during rapid doc swaps or panel scrolls
            }
          }
        } finally {
          if (canvas) {
            canvas.width = 0;
            canvas.height = 0;
          }
          if (pageRef) {
            const win = virtualWindowRef.current;
            const inMainViewport = win
              ? pageNum >= win.start && pageNum <= win.end
              : pageNum === currentPageRef.current;
            if (!inMainViewport) {
              try {
                pageRef.cleanup();
              } catch {
                // ignore
              }
            }
          }
          releaseSlot();
        }

        if (cancelled || isPanelScrollingRef.current) break;
        // Yield briefly between rows so main-thread input & scrolling remain 60 FPS
        await new Promise((resolve) => window.setTimeout(resolve, 30));
      }
    };

    void run();

    return () => {
      cancelled = true;
      slotSignal.cancelled = true;
      if (activeStage2TaskRef.current) {
        try {
          activeStage2TaskRef.current.cancel();
        } catch {
          // ignore
        }
        activeStage2TaskRef.current = null;
      }
    };
  }, [
    open,
    isCollapsed,
    showBlueprintSheetList,
    pdfDoc,
    isPdfDocReady,
    pdfDocRevision,
    pageTransformRevision,
    activeDocTabId,
    cacheTabId,
    visibleBlueprintPages,
    panelScrollIdleTick,
    activeSidebarCropSignature,
    pageDimensions,
    currentPage,
    thumbnailCache,
  ]);

  // Clear drag state if panel closes or collapses
  useEffect(() => {
    if (!open || isCollapsed) {
      pendingPressRef.current = null;
      setDragState(null);
    }
  }, [open, isCollapsed]);

  // Global pointer tracking for click-to-jump vs drag-to-reorder (supports single groups & collapsed/expanded stacks)
  const [isTrackingPointer, setIsTrackingPointer] = useState(false);

  useEffect(() => {
    if (!isTrackingPointer) return;

    let rafId = 0;

    const computeDropGap = (clientY: number): number => {
      const list = visualDefaultItemsRef.current;
      for (let i = 0; i < list.length; i++) {
        const el = visualItemRefs.current[list[i].id];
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
        if (visualDefaultItemsRef.current.length <= 1 || isBusy) {
          return;
        }
        const dist = Math.hypot(e.clientX - press.startX, e.clientY - press.startY);
        if (dist < 5) return;
        press.didDrag = true;
      }

      const nextGap = computeDropGap(e.clientY);
      setDragState({
        fromVisualIdx: press.fromVisualIdx,
        fromStartGroupIdx: press.fromStartGroupIdx,
        fromGroupCount: press.fromGroupCount,
        itemId: press.itemId,
        label: press.label,
        totalPages: press.totalPages,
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
        if (ds.dropGapIdx === ds.fromVisualIdx || ds.dropGapIdx === ds.fromVisualIdx + 1) {
          return;
        }
        const visualList = visualDefaultItemsRef.current;
        const insertBeforeGroupIdx =
          ds.dropGapIdx < visualList.length
            ? visualList[ds.dropGapIdx].startGroupIdx
            : groupsRef.current.length;
        if (onReorderGroupBlockRef.current) {
          onReorderGroupBlockRef.current(
            ds.fromStartGroupIdx,
            ds.fromGroupCount,
            insertBeforeGroupIdx
          );
        } else if (ds.fromGroupCount === 1) {
          const targetIdx =
            insertBeforeGroupIdx > ds.fromStartGroupIdx
              ? insertBeforeGroupIdx - 1
              : insertBeforeGroupIdx;
          if (targetIdx !== ds.fromStartGroupIdx) {
            onReorderGroupsRef.current(ds.fromStartGroupIdx, targetIdx);
          }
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

  // Edge & corner resize pointer tracking
  useEffect(() => {
    if (!isResizing) return;

    const handleResizeMove = (e: PointerEvent) => {
      const d = resizeDragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;

      const dx = e.clientX - d.startX;
      const dy = e.clientY - d.startY;
      const winW = window.innerWidth;
      const winH = window.innerHeight;

      let nextWidth = d.origWidth;
      let nextHeight = d.savedHeight;
      let nextX: number | undefined;
      let nextY: number | undefined;

      if (d.dir.includes('e')) {
        const maxRightW = Math.max(
          MIN_PAGES_PANEL_WIDTH,
          Math.min(MAX_PAGES_PANEL_WIDTH, winW - d.origX - 8)
        );
        nextWidth = Math.round(
          Math.max(MIN_PAGES_PANEL_WIDTH, Math.min(maxRightW, d.origWidth + dx))
        );
      } else if (d.dir.includes('w')) {
        const rightEdge = d.origX + d.origWidth;
        const maxLeftW = Math.max(
          MIN_PAGES_PANEL_WIDTH,
          Math.min(MAX_PAGES_PANEL_WIDTH, rightEdge - 8)
        );
        nextWidth = Math.round(
          Math.max(MIN_PAGES_PANEL_WIDTH, Math.min(maxLeftW, d.origWidth - dx))
        );
        nextX = Math.round(Math.max(8, rightEdge - nextWidth));
      }

      if (d.dir.includes('s')) {
        const maxBottomH = Math.max(
          MIN_PAGES_PANEL_HEIGHT,
          Math.min(MAX_PAGES_PANEL_HEIGHT, winH - d.origY - 8)
        );
        nextHeight = Math.round(
          Math.max(MIN_PAGES_PANEL_HEIGHT, Math.min(maxBottomH, d.origHeight + dy))
        );
      } else if (d.dir.includes('n')) {
        const bottomEdge = d.origY + d.origHeight;
        const maxTopH = Math.max(
          MIN_PAGES_PANEL_HEIGHT,
          Math.min(MAX_PAGES_PANEL_HEIGHT, bottomEdge)
        );
        nextHeight = Math.round(
          Math.max(MIN_PAGES_PANEL_HEIGHT, Math.min(maxTopH, d.origHeight - dy))
        );
        nextY = Math.round(Math.max(0, bottomEdge - nextHeight));
      }

      const next = {
        width: nextWidth,
        height: nextHeight,
        ...(nextX !== undefined ? { x: nextX } : {}),
        ...(nextY !== undefined ? { y: nextY } : {}),
      };
      latestResizeRef.current = next;
      setResizePreview(next);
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
        onResizeRef.current?.(committed);
        if (isDetached) {
          if (committed.x !== undefined || committed.y !== undefined) {
            onDragMove(committed.x ?? position.x, committed.y ?? position.y);
          }
          commitCurrentAnchor({
            x: committed.x ?? position.x,
            y: committed.y ?? position.y,
            width: committed.width,
            height: isCollapsed ? 38 : committed.height,
          });
        }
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
  }, [isResizing]);

  const savedWidth = width ?? DEFAULT_PAGES_PANEL_WIDTH;
  const savedHeight = height ?? DEFAULT_PAGES_PANEL_HEIGHT;
  const activeLeft = resizePreview?.x ?? position.x;
  const activeTop = resizePreview?.y ?? position.y;
  const maxAllowedW = Math.max(
    MIN_PAGES_PANEL_WIDTH,
    Math.min(MAX_PAGES_PANEL_WIDTH, viewportBounds.w - 16)
  );
  const maxAllowedH = Math.max(
    MIN_PAGES_PANEL_HEIGHT,
    Math.min(MAX_PAGES_PANEL_HEIGHT, viewportBounds.h - Math.max(0, activeTop) - 8)
  );
  const effectiveWidth = Math.round(
    Math.max(MIN_PAGES_PANEL_WIDTH, Math.min(maxAllowedW, resizePreview?.width ?? savedWidth))
  );
  const effectiveHeight = Math.round(
    Math.max(MIN_PAGES_PANEL_HEIGHT, Math.min(maxAllowedH, resizePreview?.height ?? savedHeight))
  );

  const startResize = (dir: ResizeDir) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    resizeDragRef.current = {
      dir,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: position.x,
      origY: position.y,
      origWidth: effectiveWidth,
      origHeight: isCollapsed ? savedHeight : effectiveHeight,
      savedHeight,
    };
    latestResizeRef.current = {
      width: effectiveWidth,
      height: savedHeight,
    };
    setIsResizing(true);
  };

  const {
    touchingEdges,
    flatCorners,
    beginDrag,
    applyDrag,
    endDrag,
    commitCurrentAnchor,
  } = useUiPanelSnap({
    id: 'pages-floating-panel',
    enabled: open && isDetached,
    panelRef,
    isModalWithBackdrop: false,
    defaultSize: {
      width: effectiveWidth,
      height: isCollapsed ? 38 : effectiveHeight,
    },
    position: isDetached ? { x: activeLeft, y: position.y } : null,
    onPositionChange: (pos) => {
      onDragMove(pos.x, pos.y);
    },
  });

  const handleResetPanelSize = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    onResize?.({
      width: DEFAULT_PAGES_PANEL_WIDTH,
      height: DEFAULT_PAGES_PANEL_HEIGHT,
    });
    if (isDetached) {
      commitCurrentAnchor({
        x: position.x,
        y: position.y,
        width: DEFAULT_PAGES_PANEL_WIDTH,
        height: isCollapsed ? 38 : DEFAULT_PAGES_PANEL_HEIGHT,
      });
    }
  };

  const handleHeaderPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const rect = panelRef.current?.getBoundingClientRect();
    const origX = rect ? rect.left : position.x;
    const origY = rect ? rect.top : position.y;
    headerDragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX,
      origY,
    };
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
    onDragMove(snapped.x, snapped.y);
  };

  const handleHeaderPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (headerDragRef.current) {
      headerDragRef.current = null;
      endDrag();
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
  };

  const activeDropGap =
    dragState &&
    dragState.dropGapIdx !== dragState.fromVisualIdx &&
    dragState.dropGapIdx !== dragState.fromVisualIdx + 1
      ? dragState.dropGapIdx
      : null;

  // Keep render ticks referenced so React re-reads cached entries cleanly
  void thumbRenderTick;
  void l2PreviewTick;
  void sheetMetaTick;

  const blueprintSheetMetaMap = useMemo(() => {
    void sheetMetaTick;
    if (!isBlueprintMode) return null;
    return getCachedBlueprintSheetMeta(cacheTabId, pdfDocRevision);
  }, [isBlueprintMode, cacheTabId, pdfDocRevision, sheetMetaTick]);

  const { tradeMap, activeTradePrefix } = useMemo(() => {
    void sheetMetaTick;
    const map = new Map<string, DisciplineTradeEntry>();
    if (!isBlueprintMode || !blueprintSheetMetaMap || blueprintSheetMetaMap.size === 0) {
      return { tradeMap: map, activeTradePrefix: null as string | null };
    }

    const sortedEntries = Array.from(blueprintSheetMetaMap.values()).sort(
      (a, b) => a.pageNumber - b.pageNumber
    );
    for (let i = 0; i < sortedEntries.length; i++) {
      const meta = sortedEntries[i];
      if (totalBlueprintPages > 0 && meta.pageNumber > totalBlueprintPages) continue;
      if (!meta.sheetNumber) continue;
      const prefix = extractDisciplinePrefix(meta.sheetNumber);
      if (!prefix) continue;
      const existing = map.get(prefix);
      if (!existing) {
        map.set(prefix, {
          firstPage: meta.pageNumber,
          firstSheetNumber: meta.sheetNumber,
          count: 1,
        });
      } else {
        existing.count += 1;
      }
    }

    const currentMeta = blueprintSheetMetaMap.get(currentPage);
    const activePrefix = extractDisciplinePrefix(currentMeta?.sheetNumber);
    return { tradeMap: map, activeTradePrefix: activePrefix };
  }, [isBlueprintMode, blueprintSheetMetaMap, sheetMetaTick, currentPage, totalBlueprintPages]);

  const disciplineButtons = useMemo<DisciplineButtonItem[]>(() => {
    if (!isBlueprintMode || tradeMap.size === 0) return [];

    const makeItem = (prefix: string): DisciplineButtonItem => {
      const info = tradeMap.get(prefix);
      const present = Boolean(info);
      return {
        prefix,
        tradeName: getDisciplineTradeName(prefix),
        present,
        firstPage: info ? info.firstPage : null,
        firstSheetNumber: info ? info.firstSheetNumber : null,
        count: info ? info.count : 0,
        isActive: present && activeTradePrefix === prefix,
      };
    };

    if (disciplineSortMode === 'pdf') {
      return Array.from(tradeMap.entries())
        .sort((a, b) => a[1].firstPage - b[1].firstPage)
        .map(([prefix]) => makeItem(prefix));
    }

    // Standard muscle-memory order: 9 core slots (T/G, C, D, A, S, M, E, P, K/FS) + dynamic overflow in PDF page order
    const slot1 = tradeMap.has('T') ? 'T' : tradeMap.has('G') ? 'G' : 'T';
    const slot9 = tradeMap.has('K') ? 'K' : tradeMap.has('FS') ? 'FS' : 'K';
    const coreSlots = [slot1, 'C', 'D', 'A', 'S', 'M', 'E', 'P', slot9];
    const coreSet = new Set<string>(coreSlots);

    const overflowPrefixes = Array.from(tradeMap.entries())
      .filter(([prefix]) => !coreSet.has(prefix))
      .sort((a, b) => a[1].firstPage - b[1].firstPage)
      .map(([prefix]) => prefix);

    return [...coreSlots, ...overflowPrefixes].map(makeItem);
  }, [isBlueprintMode, tradeMap, activeTradePrefix, disciplineSortMode]);

  const handleToggleDisciplineSortMode = () => {
    setDisciplineSortMode((prev) => {
      const next: DisciplineSortMode = prev === 'standard' ? 'pdf' : 'standard';
      try {
        window.localStorage.setItem(DISCIPLINE_SORT_STORAGE_KEY, next);
      } catch {
        // Ignore storage quota / private mode errors
      }
      return next;
    });
  };

  const scrollBlueprintCardNearTop = (pageNum: number) => {
    const container = listScrollRef.current;
    const targetEl = blueprintCardRefs.current[pageNum] ?? null;
    if (!container || !targetEl) return;

    const cRect = container.getBoundingClientRect();
    const tRect = targetEl.getBoundingClientRect();
    const topPadding = 8;
    const targetTopInScroll = container.scrollTop + (tRect.top - cRect.top) - topPadding;
    const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
    const nextScrollTop = Math.max(0, Math.min(maxScrollTop, targetTopInScroll));

    container.scrollTo({
      top: nextScrollTop,
      behavior: 'smooth',
    });
  };

  const handleDisciplineJump = (firstPage: number) => {
    if (pendingTopAlignClearTimerRef.current !== null) {
      window.clearTimeout(pendingTopAlignClearTimerRef.current);
      pendingTopAlignClearTimerRef.current = null;
    }
    pendingTopAlignPageRef.current = firstPage;
    pendingTopAlignClearTimerRef.current = window.setTimeout(() => {
      pendingTopAlignClearTimerRef.current = null;
      if (pendingTopAlignPageRef.current === firstPage) {
        pendingTopAlignPageRef.current = null;
      }
    }, 600);

    if (showMatchesOnly && !blueprintCardRefs.current[firstPage]) {
      setShowMatchesOnly(false);
      window.requestAnimationFrame(() => {
        scrollBlueprintCardNearTop(firstPage);
      });
    } else {
      scrollBlueprintCardNearTop(firstPage);
    }

    onJumpToPage(firstPage);
  };

  const hubIndexProgress = isBlueprintMode
    ? getPageDataHubProgress(cacheTabId, pdfDocRevision)
    : null;
  const showSheetIndexingBadge = Boolean(
    isBlueprintMode &&
      hubIndexProgress &&
      hubIndexProgress.isIndexing &&
      hubIndexProgress.totalPages > 0 &&
      (blueprintSheetMetaMap?.size ?? 0) < hubIndexProgress.totalPages
  );

  const getL2PreviewUrlSync = (pageNum: number): string | null => {
    const l2Key = `${cacheTabId}:${pdfDocRevision}:${pageNum}`;
    const existing = l2UrlMapRef.current.get(l2Key);
    if (existing) return existing;
    const blob = pageRenderCache.getCachedPreviewBlobSync(cacheTabId, pdfDocRevision, pageNum);
    if (!blob || blob.size === 0) return null;
    const url = URL.createObjectURL(blob);
    l2UrlMapRef.current.set(l2Key, url);
    return url;
  };

  return (
    <OverlayPortal id="pages-floating-panel" open={open}>
      {({ zIndex, bringToFront }) => (
        <div
          ref={panelRef}
          data-pages-floating-panel="true"
          data-overlay-floating="true"
          onPointerDownCapture={bringToFront}
          style={{
            top: activeTop,
            left: activeLeft,
            width: effectiveWidth,
            ...(isCollapsed ? {} : { height: effectiveHeight }),
            zIndex,
          }}
          className="fixed flex flex-col max-w-[calc(100vw-16px)] select-none pointer-events-auto"
        >
          {/* Top Bar: Left = grab handle + "Pages"; Right (right to left) = Close (X), Minimize (-), Dock (when undocked), Pin */}
          <div
            data-search-target="pages-panel-stack"
            onPointerDown={handleHeaderPointerDown}
            onPointerMove={handleHeaderPointerMove}
            onPointerUp={handleHeaderPointerUp}
            onPointerCancel={handleHeaderPointerUp}
            title="Drag to move Pages panel"
            style={
              isDetached
                ? {
                    ...(flatCorners.tl ? { borderTopLeftRadius: 0 } : {}),
                    ...(flatCorners.tr ? { borderTopRightRadius: 0 } : {}),
                    ...(isCollapsed && flatCorners.bl ? { borderBottomLeftRadius: 0 } : {}),
                    ...(isCollapsed && flatCorners.br ? { borderBottomRightRadius: 0 } : {}),
                  }
                : undefined
            }
            className={`shrink-0 flex items-center justify-between px-2.5 py-1.5 bg-slate-100 border border-slate-300 shadow-md cursor-grab active:cursor-grabbing ${
              isCollapsed ? 'rounded-lg' : 'rounded-t-lg'
            }`}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <GripHorizontal className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span className="text-xs font-semibold text-slate-800 tracking-tight truncate">
                Pages
              </span>
              {isBlueprintMode && totalBlueprintPages > 0 && (
                <span className="text-[10px] font-medium text-sky-700 bg-sky-100/90 border border-sky-200 px-1.5 py-0.5 rounded tabular-nums shrink-0">
                  {totalBlueprintPages} {totalBlueprintPages === 1 ? 'sheet' : 'sheets'}
                </span>
              )}
              {showSheetIndexingBadge && hubIndexProgress && (
                <span className="text-[10px] font-medium text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded tabular-nums shrink-0 truncate">
                  Indexing sheets {Math.min(hubIndexProgress.indexedCount, hubIndexProgress.totalPages)}/
                  {hubIndexProgress.totalPages}...
                </span>
              )}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {!showBlueprintSheetList && !isCollapsed && selectedVisualIds.size >= 2 && onLinkGroupIds && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={handleStackSelectedItems}
                  title={`Combine ${selectedVisualIds.size} selected items into one movable Stack`}
                  aria-label="Combine selected items into a Stack"
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-semibold rounded border bg-indigo-600 text-white border-indigo-600 hover:bg-indigo-700 disabled:opacity-40 disabled:pointer-events-none transition-colors"
                >
                  <Link2 className="w-3 h-3" />
                  <span>Stack ({selectedVisualIds.size})</span>
                </button>
              )}
              {!showBlueprintSheetList && !isCollapsed && hasMultiPageGroup && onSplitAllGroups && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={onSplitAllGroups}
                  title="Split all multi-page groups into individual page cards"
                  aria-label="Split all multi-page groups"
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-medium rounded border bg-white text-slate-700 border-slate-300 hover:text-blue-700 hover:border-blue-300 hover:bg-blue-50 disabled:opacity-40 disabled:pointer-events-none transition-colors"
                >
                  <Scissors className="w-3 h-3" />
                  <span>Split All</span>
                </button>
              )}
              {onOpenExportIndividualPdfs && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={onOpenExportIndividualPdfs}
                  title="Export each page as a separate PDF..."
                  aria-label="Export each page as a separate PDF"
                  className="p-1 rounded border bg-white text-slate-600 border-slate-300 hover:text-blue-700 hover:border-blue-300 hover:bg-blue-50 disabled:opacity-40 disabled:pointer-events-none transition-colors"
                >
                  <FolderOutput className="w-3.5 h-3.5" />
                </button>
              )}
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
                onClick={onToggleCollapse}
                title={isCollapsed ? 'Expand Pages panel' : 'Collapse Pages panel to top bar'}
                aria-label={isCollapsed ? 'Expand Pages panel' : 'Collapse Pages panel'}
                aria-pressed={isCollapsed}
                className={`p-1 rounded transition-colors ${
                  isCollapsed
                    ? 'bg-slate-200/90 text-slate-900 hover:bg-slate-300/80'
                    : 'text-slate-500 hover:text-slate-900 hover:bg-slate-200/80'
                }`}
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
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
            <div
              style={
                isDetached
                  ? {
                      ...(flatCorners.bl ? { borderBottomLeftRadius: 0 } : {}),
                      ...(flatCorners.br ? { borderBottomRightRadius: 0 } : {}),
                    }
                  : undefined
              }
              className="flex-1 min-h-0 flex flex-col bg-white border-x border-b border-slate-300 rounded-b-lg shadow-2xl overflow-hidden"
            >
              {/* Pinned Blueprint Discipline Quick-Jump Strip (Blueprint Sheet List only, once sheet numbers exist) */}
              {showBlueprintSheetList && disciplineButtons.length > 0 && (
                <div
                  data-blueprint-discipline-bar="true"
                  className="shrink-0 flex items-start justify-between gap-1.5 px-2 py-1.5 bg-slate-50/95 border-b border-slate-200"
                >
                  <div className="flex flex-wrap items-center gap-1 min-w-0 flex-1">
                    {disciplineButtons.map((btn) => {
                      const tooltip = !btn.present
                        ? `${btn.tradeName} — Not in this set`
                        : btn.isActive
                        ? `${btn.tradeName} — First sheet: ${btn.firstSheetNumber} (Page ${btn.firstPage})`
                        : `${btn.tradeName} — Jump to ${btn.firstSheetNumber} (Page ${btn.firstPage})`;
                      const stateClass = !btn.present
                        ? 'bg-transparent text-slate-300 border-dashed border-slate-200 cursor-not-allowed'
                        : btn.isActive
                        ? 'bg-blue-600 text-white border-blue-600 hover:bg-blue-700'
                        : 'bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100 hover:border-blue-300';

                      return (
                        <button
                          key={btn.prefix}
                          type="button"
                          disabled={!btn.present}
                          onClick={() => {
                            if (btn.present && btn.firstPage !== null) {
                              handleDisciplineJump(btn.firstPage);
                            }
                          }}
                          title={tooltip}
                          aria-label={tooltip}
                          aria-pressed={btn.isActive}
                          className={`min-w-[23px] h-[22px] px-1.5 inline-flex items-center justify-center text-[11px] font-semibold leading-none rounded border transition-colors ${stateClass}`}
                        >
                          {btn.prefix}
                        </button>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    onClick={handleToggleDisciplineSortMode}
                    aria-pressed={disciplineSortMode === 'pdf'}
                    title={
                      disciplineSortMode === 'standard'
                        ? 'Order: Standard trades (T C D A S M E P K) — Click to sort by PDF page order'
                        : 'Order: PDF page order — Click for standard trade order'
                    }
                    aria-label={
                      disciplineSortMode === 'standard'
                        ? 'Sort discipline buttons by PDF page order'
                        : 'Sort discipline buttons by standard trade order'
                    }
                    className={`shrink-0 w-[22px] h-[22px] inline-flex items-center justify-center rounded border transition-colors ${
                      disciplineSortMode === 'pdf'
                        ? 'bg-blue-100 text-blue-700 border-blue-300 hover:bg-blue-200/80'
                        : 'bg-white text-slate-500 border-slate-200 hover:text-slate-700 hover:bg-slate-100 hover:border-slate-300'
                    }`}
                  >
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </div>
              )}

              {/* Quick "Matches only" filter pill when search has matches */}
              {matchCountByPage.size > 0 && (
                <div className="shrink-0 flex items-center justify-between gap-2 px-2 py-1.5 bg-amber-50/50 border-b border-amber-200/80">
                  <button
                    type="button"
                    onClick={() => setShowMatchesOnly((prev) => !prev)}
                    aria-pressed={showMatchesOnly}
                    title={
                      showMatchesOnly
                        ? 'Showing matching pages only — click to show all pages'
                        : 'Filter list to show only pages with search matches'
                    }
                    className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px] transition-colors ${
                      showMatchesOnly
                        ? 'bg-amber-500 text-white border-amber-600 font-semibold shadow-xs'
                        : 'bg-amber-50 text-amber-800 border-amber-300 hover:bg-amber-100 font-medium'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        showMatchesOnly ? 'bg-white' : 'bg-amber-500'
                      }`}
                    />
                    <span>Matches only ({matchCountByPage.size})</span>
                  </button>
                  {showMatchesOnly && (
                    <button
                      type="button"
                      onClick={() => setShowMatchesOnly(false)}
                      className="text-[10px] font-medium text-amber-800/80 hover:text-amber-950 hover:underline underline-offset-2"
                    >
                      Show all
                    </button>
                  )}
                </div>
              )}

              {isBlueprintMode && blueprintReorderMode && (
                <div className="shrink-0 px-2.5 py-1.5 bg-sky-50/90 border-b border-sky-200/80 text-[11px] text-sky-900">
                  Drag pages to reorder sheets. Right-click any page to turn off Drag to Reorder.
                </div>
              )}

              <div
                ref={listScrollRef}
                className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1.5"
              >
                {showBlueprintSheetList ? (
                  displayedBlueprintPageNumbers.length === 0 ? (
                    <div className="py-6 text-center text-xs text-slate-400">
                      {showMatchesOnly ? 'No matching sheets.' : 'No document pages loaded.'}
                    </div>
                  ) : (
                    displayedBlueprintPageNumbers.map((pageNum) => {
                      const dim = pageDimensions[pageNum] || pageDimensions[1];
                      const hasDim = Boolean(dim && dim.width > 0 && dim.height > 0);
                      const pageW = Math.max(1, dim?.width || 2592);
                      const pageH = Math.max(1, dim?.height || 1728);
                      const cropWFrac = hasDim
                        ? getBlueprintSidebarCropFraction(cacheTabId, pdfDocRevision, pageW, pageH)
                        : Math.min(0.22, Math.max(0.06, 288 / pageW));
                      const cropWPt = Math.min(pageW, Math.max(1, pageW * cropWFrac));
                      const cropHPt = Math.min(pageH, Math.max(1, cropWPt * 0.75));
                      const cropHFrac = Math.min(1, cropHPt / pageH);
                      const cropBucket = Math.round(cropWFrac * 1000);
                      const bpCacheKey = `${activeDocTabId || 'doc'}:${pdfDocRevision}:bp-tb:${pageNum}:${pageTransformRevision}:c${cropBucket}`;
                      const thumb = thumbnailCache.get(bpCacheKey);
                      const l2Key = `${cacheTabId}:${pdfDocRevision}:${pageNum}`;
                      const l2Url =
                        l2UrlMapRef.current.get(l2Key) ??
                        (thumb ? null : getL2PreviewUrlSync(pageNum));
                      const isActivePage = pageNum === currentPage;
                      const hitCount = matchCountByPage.get(pageNum) || 0;
                      const sheetMeta = blueprintSheetMetaMap?.get(pageNum);
                      const sheetNumber = sheetMeta?.sheetNumber ?? null;
                      const description = sheetMeta?.description ?? null;
                      const baseTooltip = sheetNumber
                        ? description
                          ? `${sheetNumber} — ${description} (Page ${pageNum})`
                          : `${sheetNumber} (Page ${pageNum})`
                        : description
                        ? `Page ${pageNum} — ${description}`
                        : `Click to jump to Page ${pageNum}`;
                      const rowTooltip = `${baseTooltip} · Right-click for page actions`;

                      const rowStateClass =
                        hitCount > 0 && isActivePage
                          ? 'border-amber-400 ring-2 ring-orange-500 bg-amber-100/90'
                          : hitCount > 0
                          ? 'border-amber-400 bg-amber-50/95 hover:bg-amber-100/80'
                          : isActivePage
                          ? 'border-blue-500 ring-1 ring-blue-500/75 bg-sky-50/90'
                          : 'border-slate-200 bg-slate-50/60 hover:border-blue-300 hover:bg-sky-50/40';

                      const isQueuedInActive = pageQueueModeActive && activeQueuePageSet.has(pageNum);
                      const otherQueueCount = pageQueueModeActive
                        ? otherQueueCountByPage.get(pageNum) || 0
                        : 0;

                      const lastPrintedEntry = lastPrintedByPage.get(pageNum);

                      return (
                        <div
                          key={pageNum}
                          ref={(el) => {
                            blueprintCardRefs.current[pageNum] = el;
                          }}
                          data-bp-page-num={pageNum}
                          data-pages-blueprint-card={pageNum}
                          onClick={() => onJumpToPage(pageNum)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            const menuW = 228;
                            const extraQueueH =
                              effectiveQueues.length > 1
                                ? Math.min(180, 56 + (effectiveQueues.length - 1) * 28)
                                : 42;
                            const menuH = 256 + extraQueueH;
                            const clampedX = Math.max(
                              8,
                              Math.min(e.clientX, window.innerWidth - menuW - 8)
                            );
                            const clampedY = Math.max(
                              8,
                              Math.min(e.clientY, window.innerHeight - menuH - 8)
                            );
                            setContextMenu({ pageNum, x: clampedX, y: clampedY });
                          }}
                          title={rowTooltip}
                          className={`group flex items-center gap-2.5 p-1.5 rounded-lg border cursor-pointer transition-colors ${rowStateClass}`}
                        >
                          {/* Left: Compact 4:3 thumbnail (100x75) with 0ms L2 WebP bottom-right 4" x 3" crop */}
                          <div
                            data-pdf-paper="true"
                            className="w-[100px] h-[75px] shrink-0 overflow-hidden relative bg-white rounded border border-slate-200"
                          >
                            {l2Url && (
                              <img
                                src={l2Url}
                                alt={`Page ${pageNum} title block preview`}
                                draggable={false}
                                loading="lazy"
                                decoding="async"
                                style={{
                                  position: 'absolute',
                                  right: 0,
                                  bottom: 0,
                                  width: `${100 / cropWFrac}%`,
                                  height: `${100 / cropHFrac}%`,
                                  maxWidth: 'none',
                                  maxHeight: 'none',
                                }}
                                className="pointer-events-none select-none"
                              />
                            )}
                            {thumb ? (
                              <img
                                src={thumb.dataUrl}
                                alt={`Page ${pageNum} title block`}
                                draggable={false}
                                className="relative z-10 w-full h-full object-contain block pointer-events-none select-none bg-white"
                              />
                            ) : !l2Url ? (
                              <div className="w-full h-full bg-slate-100/80" />
                            ) : null}
                          </div>

                          {/* Right: Sheet Number + Page badge, Queue checkbox, Match count badge, & Description */}
                          <div className="min-w-0 flex-1 flex flex-col justify-start self-stretch py-0.5">
                            <div className="flex items-start justify-between gap-1.5 min-w-0">
                              <div className="flex items-center gap-1.5 min-w-0">
                                {sheetNumber ? (
                                  <>
                                    <span
                                      className={`text-xs font-bold tracking-tight truncate ${
                                        hitCount > 0
                                          ? 'text-amber-950'
                                          : isActivePage
                                          ? 'text-blue-700'
                                          : 'text-slate-800'
                                      }`}
                                    >
                                      {sheetNumber}
                                    </span>
                                    <span
                                      className={`text-[10px] font-medium tabular-nums px-1 py-px rounded shrink-0 ${
                                        hitCount > 0 && isActivePage
                                          ? 'bg-orange-500 text-white'
                                          : hitCount > 0
                                          ? 'bg-amber-200/90 text-amber-900'
                                          : isActivePage
                                          ? 'bg-blue-600 text-white'
                                          : 'bg-slate-200/80 text-slate-600'
                                      }`}
                                    >
                                      p.{pageNum}
                                    </span>
                                  </>
                                ) : (
                                  <span
                                    className={`text-xs font-semibold tabular-nums truncate ${
                                      hitCount > 0
                                        ? 'text-amber-950'
                                        : isActivePage
                                        ? 'text-blue-700'
                                        : 'text-slate-800'
                                    }`}
                                  >
                                    Page {pageNum}
                                  </span>
                                )}
                              </div>

                              <div className="flex items-center gap-1 shrink-0">
                                {lastPrintedEntry && (
                                  <span
                                    title={formatPrintedBadgeTooltip(lastPrintedEntry)}
                                    aria-label={formatPrintedBadgeTooltip(lastPrintedEntry)}
                                    className="inline-flex items-center justify-center text-slate-400 hover:text-slate-600 shrink-0"
                                  >
                                    <Printer className="w-3 h-3" />
                                  </span>
                                )}
                                {hitCount > 0 && (
                                  <span
                                    title={`${hitCount} ${hitCount === 1 ? 'match' : 'matches'} on Page ${pageNum}`}
                                    className="bg-amber-500 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full tabular-nums leading-none shrink-0"
                                  >
                                    {hitCount}
                                  </span>
                                )}
                                {pageQueueModeActive && (
                                  <button
                                    type="button"
                                    disabled={!activePageQueue}
                                    onMouseDown={(e) => e.stopPropagation()}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onToggleQueuePage?.(pageNum, e.shiftKey);
                                    }}
                                    title={
                                      !activePageQueue
                                        ? 'Create a Page Queue first'
                                        : isQueuedInActive
                                        ? `In "${activePageQueue.name}" — Click to remove (Shift+Click for range)`
                                        : `Add to "${activePageQueue.name}" (Shift+Click for range)${
                                            otherQueueCount > 0
                                              ? ` · Also in ${otherQueueCount} other queue${
                                                  otherQueueCount === 1 ? '' : 's'
                                                }`
                                              : ''
                                          }`
                                    }
                                    aria-label={
                                      isQueuedInActive
                                        ? `Remove Page ${pageNum} from queue`
                                        : `Add Page ${pageNum} to queue`
                                    }
                                    aria-pressed={isQueuedInActive}
                                    className={`w-5 h-5 rounded border flex items-center justify-center transition-colors shrink-0 disabled:opacity-40 disabled:cursor-not-allowed ${
                                      isQueuedInActive
                                        ? 'bg-emerald-500 border-emerald-600 text-white hover:bg-emerald-600 shadow-2xs'
                                        : 'bg-rose-50/90 border-rose-300 text-rose-500 hover:bg-rose-100 hover:border-rose-400'
                                    }`}
                                  >
                                    {isQueuedInActive ? (
                                      <Check className="w-3.5 h-3.5 stroke-[2.75]" />
                                    ) : otherQueueCount > 0 ? (
                                      <span className="w-1.5 h-1.5 rounded-full bg-slate-500" />
                                    ) : null}
                                  </button>
                                )}
                              </div>
                            </div>

                            {description && (
                              <p
                                title={description}
                                className="mt-1 line-clamp-2 text-[11px] text-slate-600 leading-snug break-words"
                              >
                                {description}
                              </p>
                            )}

                            {onOpenRevDateModal && (
                              <div className="mt-auto pt-1 flex items-center justify-end">
                                <button
                                  type="button"
                                  data-rev-date-trigger="true"
                                  onMouseDown={(e) => e.stopPropagation()}
                                  onPointerDown={(e) => e.stopPropagation()}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenRevDateModal(pageNum);
                                  }}
                                  title={`Inspect Revision Date on Page ${pageNum} without leaving current page`}
                                  aria-label={`Open Revision Date viewer for Page ${pageNum}`}
                                  aria-busy={revDateLoadingPage === pageNum}
                                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-semibold leading-none transition-colors ${
                                    revDateLoadingPage === pageNum
                                      ? 'bg-blue-50 text-blue-700 border-blue-300'
                                      : revDateActivePage === pageNum
                                      ? 'bg-blue-600 text-white border-blue-600 hover:bg-blue-700 shadow-2xs'
                                      : 'bg-white/95 text-slate-600 border-slate-300 hover:text-blue-700 hover:border-blue-300 hover:bg-blue-50/80'
                                  }`}
                                >
                                  {revDateLoadingPage === pageNum && (
                                    <Loader2 className="w-2.5 h-2.5 animate-spin shrink-0" />
                                  )}
                                  <span>Rev. Date</span>
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )
                ) : visualDefaultItems.length === 0 ? (
                  <div className="py-6 text-center text-xs text-slate-400">
                    {showMatchesOnly ? 'No matching page groups.' : 'No document pages loaded.'}
                  </div>
                ) : (
                  visualDefaultItems.map((visualItem, visualIdx) => {
                    const allowDrag = !showMatchesOnly && visualDefaultItems.length > 1 && !isBusy;
                    const isDragged = dragState?.itemId === visualItem.id;
                    const isSelected = selectedVisualIds.has(visualItem.id);
                    const showIndicatorBefore = !showMatchesOnly && activeDropGap === visualIdx;
                    const showIndicatorAfter =
                      !showMatchesOnly &&
                      visualIdx === visualDefaultItems.length - 1 &&
                      activeDropGap === visualDefaultItems.length;
                    const nextVisualItem =
                      visualIdx < visualDefaultItems.length - 1
                        ? visualDefaultItems[visualIdx + 1]
                        : null;

                    const handleItemPointerDown = (
                      e: React.PointerEvent<HTMLDivElement>,
                      jumpPage: number | null
                    ) => {
                      if (e.button !== 0) return;
                      if (
                        (e.target as HTMLElement).closest(
                          '[data-queue-toggle-btn="true"], [data-card-action-btn="true"]'
                        )
                      ) {
                        return;
                      }
                      if (!showMatchesOnly && (e.ctrlKey || e.metaKey || e.shiftKey)) {
                        e.preventDefault();
                        e.stopPropagation();
                        if (e.shiftKey) {
                          const anchor =
                            lastSelectedVisualIdxRef.current !== null
                              ? lastSelectedVisualIdxRef.current
                              : visualIdx;
                          const lo = Math.min(anchor, visualIdx);
                          const hi = Math.max(anchor, visualIdx);
                          setSelectedVisualIds((prev) => {
                            const next = new Set(prev);
                            for (let k = lo; k <= hi; k++) {
                              const target = visualDefaultItems[k];
                              if (target) next.add(target.id);
                            }
                            return next;
                          });
                        } else {
                          setSelectedVisualIds((prev) => {
                            const next = new Set(prev);
                            if (next.has(visualItem.id)) next.delete(visualItem.id);
                            else next.add(visualItem.id);
                            return next;
                          });
                          lastSelectedVisualIdxRef.current = visualIdx;
                        }
                        return;
                      }

                      e.preventDefault();
                      if (selectedVisualIds.size > 0) {
                        setSelectedVisualIds(new Set());
                      }
                      lastSelectedVisualIdxRef.current = visualIdx;

                      if (!allowDrag) {
                        if (jumpPage !== null && jumpPage >= 1) {
                          onJumpToPageRef.current(jumpPage);
                        }
                        return;
                      }
                      pendingPressRef.current = {
                        pointerId: e.pointerId,
                        fromVisualIdx: visualIdx,
                        fromStartGroupIdx: visualItem.startGroupIdx,
                        fromGroupCount: visualItem.groupCount,
                        itemId: visualItem.id,
                        label: visualItem.label,
                        totalPages: visualItem.totalPages,
                        firstPage: jumpPage,
                        startX: e.clientX,
                        startY: e.clientY,
                        didDrag: false,
                      };
                      setIsTrackingPointer(true);
                    };

                    const openPageContextMenu = (
                      e: React.MouseEvent<HTMLDivElement>,
                      targetPage: number | null
                    ) => {
                      if (targetPage === null || targetPage < 1) return;
                      e.preventDefault();
                      e.stopPropagation();
                      const menuW = 228;
                      const extraQueueH =
                        effectiveQueues.length > 1
                          ? Math.min(180, 56 + (effectiveQueues.length - 1) * 28)
                          : 42;
                      const menuH = 224 + extraQueueH;
                      const clampedX = Math.max(
                        8,
                        Math.min(e.clientX, window.innerWidth - menuW - 8)
                      );
                      const clampedY = Math.max(
                        8,
                        Math.min(e.clientY, window.innerHeight - menuH - 8)
                      );
                      setContextMenu({ pageNum: targetPage, x: clampedX, y: clampedY });
                    };

                    const renderSingleGroupCard = (
                      meta: CardMetaItem,
                      opts: {
                        inExpandedStack?: boolean;
                        topLevel?: boolean;
                      }
                    ) => {
                      const { group, firstPage, dim, baseFallbackKey, cacheKey } = meta;
                      const exactThumb = cacheKey ? thumbnailCache.get(cacheKey) : undefined;
                      if (exactThumb) {
                        lastThumbByBaseKeyRef.current[baseFallbackKey] = exactThumb;
                      }
                      const thumb = exactThumb ?? lastThumbByBaseKeyRef.current[baseFallbackKey];
                      const hasPages = group.pageNumbers.length > 0 && firstPage !== null;
                      const containsCurrentPage = group.pageNumbers.includes(currentPage);
                      const groupHitCount = group.pageNumbers.reduce(
                        (sum, p) => sum + (matchCountByPage.get(p) || 0),
                        0
                      );

                      const rangeText = !hasPages
                        ? 'No pages left'
                        : group.pageNumbers.length === 1
                        ? `Page ${group.pageNumbers[0]}`
                        : `Pages ${formatPageGroupRanges(group.pageNumbers)}`;

                      const countText =
                        group.pageCount === 1 ? '1 page' : `${group.pageCount} pages`;

                      const aspectRatioStr = thumb
                        ? `${thumb.width} / ${Math.max(1, thumb.height * 0.25)}`
                        : dim
                        ? `${dim.width} / ${Math.max(1, dim.height * 0.25)}`
                        : '34 / 11';

                      const cardStateClass =
                        opts.topLevel && isDragged
                          ? 'border-blue-400 bg-blue-50/40 opacity-45 ring-1 ring-blue-300'
                          : opts.topLevel && isSelected
                          ? 'border-indigo-500 ring-2 ring-indigo-500/80 bg-indigo-50/75'
                          : groupHitCount > 0 && containsCurrentPage
                          ? 'border-amber-400 ring-2 ring-orange-500 bg-amber-100/90'
                          : groupHitCount > 0
                          ? 'border-amber-400 bg-amber-50/95 hover:bg-amber-100/80'
                          : containsCurrentPage
                          ? 'border-blue-400 bg-blue-50/50 hover:bg-blue-50/80'
                          : opts.inExpandedStack
                          ? 'border-slate-200 bg-white hover:border-indigo-300 hover:bg-indigo-50/30'
                          : 'border-slate-200 bg-slate-50/60 hover:border-slate-300 hover:bg-slate-50';

                      const groupQueuedCount = pageQueueModeActive
                        ? group.pageNumbers.reduce(
                            (acc, p) => acc + (activeQueuePageSet.has(p) ? 1 : 0),
                            0
                          )
                        : 0;
                      const groupAllQueued =
                        hasPages && groupQueuedCount === group.pageNumbers.length;
                      const groupPartiallyQueued =
                        hasPages &&
                        groupQueuedCount > 0 &&
                        groupQueuedCount < group.pageNumbers.length;

                      let groupLastPrintedEntry: PrintHistoryEntry | undefined;
                      for (const p of group.pageNumbers) {
                        const candidate = lastPrintedByPage.get(p);
                        if (
                          candidate &&
                          (!groupLastPrintedEntry ||
                            candidate.printedAt > groupLastPrintedEntry.printedAt)
                        ) {
                          groupLastPrintedEntry = candidate;
                        }
                      }

                      return (
                        <div
                          key={group.id}
                          ref={(el) => {
                            cardRefs.current[group.id] = el;
                            if (opts.topLevel) {
                              visualItemRefs.current[visualItem.id] = el;
                            }
                          }}
                          data-pages-group-card={group.id}
                          onContextMenu={(e) => openPageContextMenu(e, firstPage)}
                          onPointerDown={(e) => {
                            if (opts.topLevel) {
                              handleItemPointerDown(e, firstPage);
                            } else {
                              if (e.button !== 0) return;
                              if (
                                (e.target as HTMLElement).closest(
                                  '[data-queue-toggle-btn="true"], [data-card-action-btn="true"]'
                                )
                              ) {
                                return;
                              }
                              e.stopPropagation();
                              if (firstPage !== null && firstPage >= 1) {
                                onJumpToPageRef.current(firstPage);
                              }
                            }
                          }}
                          title={
                            hasPages
                              ? opts.topLevel && allowDrag
                                ? `Click to jump to Page ${firstPage} · Drag to reorder · Ctrl/Shift+Click to multi-select · Right-click for page actions`
                                : `Click to jump to Page ${firstPage} · Right-click for page actions`
                              : 'No pages left in this group'
                          }
                          className={`group rounded-md border p-2 transition-colors ${
                            opts.topLevel && allowDrag
                              ? 'cursor-pointer active:cursor-grabbing'
                              : hasPages
                              ? 'cursor-pointer'
                              : 'cursor-default opacity-65'
                          } ${cardStateClass}`}
                        >
                          {/* Header metadata row */}
                          <div className="flex items-start justify-between gap-1.5 mb-1.5">
                            <div className="flex items-center gap-1.5 min-w-0">
                              {opts.topLevel && allowDrag && (
                                <GripVertical className="w-3.5 h-3.5 text-slate-400 group-hover:text-slate-600 shrink-0" />
                              )}
                              <span className="text-xs font-semibold text-slate-800 truncate">
                                {group.fileName}
                              </span>
                            </div>
                            <div className="flex items-start gap-1 shrink-0">
                              {group.pageCount > 1 && onSplitGroup && (
                                <button
                                  type="button"
                                  data-card-action-btn="true"
                                  disabled={isBusy}
                                  onPointerDown={(e) => e.stopPropagation()}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onSplitGroup(group.id);
                                  }}
                                  title="Split this group into individual page cards"
                                  aria-label={`Split ${group.fileName} into individual pages`}
                                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-slate-200 bg-white text-[10px] font-medium text-slate-600 hover:text-blue-700 hover:border-blue-300 hover:bg-blue-50 disabled:opacity-40 transition-colors shrink-0"
                                >
                                  <Scissors className="w-2.5 h-2.5" />
                                  <span>Split</span>
                                </button>
                              )}
                              {opts.inExpandedStack && onUnlinkGroupFromStack && (
                                <button
                                  type="button"
                                  data-card-action-btn="true"
                                  disabled={isBusy}
                                  onPointerDown={(e) => e.stopPropagation()}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onUnlinkGroupFromStack(group.id);
                                  }}
                                  title="Unlink item from this stack"
                                  aria-label={`Unlink ${group.fileName} from stack`}
                                  className="inline-flex items-center justify-center p-0.5 rounded border border-slate-200 bg-white text-slate-500 hover:text-indigo-700 hover:border-indigo-300 hover:bg-indigo-50 disabled:opacity-40 transition-colors shrink-0"
                                >
                                  <Unlink className="w-3 h-3" />
                                </button>
                              )}
                              {groupLastPrintedEntry && (
                                <span
                                  title={formatPrintedBadgeTooltip(groupLastPrintedEntry)}
                                  aria-label={formatPrintedBadgeTooltip(groupLastPrintedEntry)}
                                  className="inline-flex items-center justify-center mt-0.5 text-slate-400 hover:text-slate-600 shrink-0"
                                >
                                  <Printer className="w-3 h-3" />
                                </span>
                              )}
                              <div className="text-[10px] text-slate-500 text-right tabular-nums whitespace-nowrap leading-tight">
                                <div className="font-medium text-slate-700">{rangeText}</div>
                                <div className="text-slate-400">{countText}</div>
                              </div>
                              {groupHitCount > 0 && (
                                <span
                                  title={`${groupHitCount} ${
                                    groupHitCount === 1 ? 'match' : 'matches'
                                  } in this group`}
                                  className="bg-amber-500 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full tabular-nums leading-none shrink-0"
                                >
                                  {groupHitCount}
                                </span>
                              )}
                              {pageQueueModeActive && hasPages && (
                                <button
                                  type="button"
                                  data-queue-toggle-btn="true"
                                  disabled={!activePageQueue}
                                  onPointerDown={(e) => e.stopPropagation()}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onToggleQueuePagesGroup?.(group.pageNumbers);
                                  }}
                                  title={
                                    !activePageQueue
                                      ? 'Create a Page Queue first'
                                      : groupAllQueued
                                      ? `All ${group.pageNumbers.length} page(s) in "${activePageQueue.name}" — Click to remove group`
                                      : `Add all ${group.pageNumbers.length} page(s) in this group to "${activePageQueue.name}"`
                                  }
                                  aria-label={
                                    groupAllQueued
                                      ? `Remove ${group.fileName} pages from queue`
                                      : `Add ${group.fileName} pages to queue`
                                  }
                                  aria-pressed={groupAllQueued}
                                  className={`h-5 min-w-[20px] px-1 rounded border flex items-center justify-center text-[10px] font-bold tabular-nums transition-colors shrink-0 disabled:opacity-40 disabled:cursor-not-allowed ${
                                    groupAllQueued
                                      ? 'bg-emerald-500 border-emerald-600 text-white hover:bg-emerald-600'
                                      : groupPartiallyQueued
                                      ? 'bg-emerald-100 border-emerald-400 text-emerald-800 hover:bg-emerald-200'
                                      : 'bg-rose-50/90 border-rose-300 text-rose-500 hover:bg-rose-100 hover:border-rose-400'
                                  }`}
                                >
                                  {groupAllQueued ? (
                                    <Check className="w-3.5 h-3.5 stroke-[2.75]" />
                                  ) : groupPartiallyQueued ? (
                                    <span>
                                      {groupQueuedCount}/{group.pageNumbers.length}
                                    </span>
                                  ) : null}
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Top ~25% Thumbnail Crop */}
                          {hasPages ? (
                            <div
                              data-pdf-paper="true"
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
                      );
                    };

                    const renderGapLink = () => {
                      if (
                        showMatchesOnly ||
                        isBusy ||
                        dragState ||
                        !nextVisualItem ||
                        !onLinkGroupIds
                      ) {
                        return null;
                      }
                      return (
                        <div
                          className="group/gap relative h-3 -my-1 flex items-center justify-center z-10"
                          onPointerDown={(e) => e.stopPropagation()}
                        >
                          <div className="absolute inset-x-2 h-px bg-indigo-300/0 group-hover/gap:bg-indigo-300/80 transition-colors pointer-events-none" />
                          <button
                            type="button"
                            data-card-action-btn="true"
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedVisualIds(new Set());
                              onLinkGroupIds([...visualItem.groupIds, ...nextVisualItem.groupIds]);
                            }}
                            title="Link adjacent items into a movable Stack"
                            aria-label="Link adjacent items into a Stack"
                            className="relative opacity-0 group-hover/gap:opacity-100 focus:opacity-100 inline-flex items-center gap-0.5 px-1.5 h-[18px] rounded-full bg-white border border-indigo-300 text-indigo-600 hover:bg-indigo-600 hover:text-white hover:border-indigo-600 shadow-xs text-[10px] font-medium transition-all"
                          >
                            <Link2 className="w-2.5 h-2.5" />
                            <span>Link</span>
                          </button>
                        </div>
                      );
                    };

                    if (visualItem.kind === 'group') {
                      return (
                        <React.Fragment key={visualItem.id}>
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

                          {renderSingleGroupCard(visualItem.meta, { topLevel: true })}

                          {renderGapLink()}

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
                    }

                    // Stack visual item (collapsed by default with peeking bottom offset edges, or expanded inline)
                    const isExpanded = expandedStackIds.has(visualItem.stackId);
                    const topMeta = visualItem.items[0];
                    const topThumb = topMeta.cacheKey
                      ? thumbnailCache.get(topMeta.cacheKey) ??
                        lastThumbByBaseKeyRef.current[topMeta.baseFallbackKey]
                      : lastThumbByBaseKeyRef.current[topMeta.baseFallbackKey];
                    if (topMeta.cacheKey && thumbnailCache.has(topMeta.cacheKey)) {
                      lastThumbByBaseKeyRef.current[topMeta.baseFallbackKey] = thumbnailCache.get(
                        topMeta.cacheKey
                      )!;
                    }
                    const stackContainsCurrent = visualItem.pageNumbers.includes(currentPage);
                    const stackHitCount = visualItem.pageNumbers.reduce(
                      (sum, p) => sum + (matchCountByPage.get(p) || 0),
                      0
                    );
                    const stackRangeText =
                      visualItem.pageNumbers.length === 1
                        ? `Page ${visualItem.pageNumbers[0]}`
                        : `Pages ${formatPageGroupRanges(visualItem.pageNumbers)}`;
                    const stackQueuedCount = pageQueueModeActive
                      ? visualItem.pageNumbers.reduce(
                          (acc, p) => acc + (activeQueuePageSet.has(p) ? 1 : 0),
                          0
                        )
                      : 0;
                    const stackAllQueued =
                      visualItem.pageNumbers.length > 0 &&
                      stackQueuedCount === visualItem.pageNumbers.length;
                    const stackPartiallyQueued =
                      stackQueuedCount > 0 && stackQueuedCount < visualItem.pageNumbers.length;
                    const topAspectRatioStr = topThumb
                      ? `${topThumb.width} / ${Math.max(1, topThumb.height * 0.25)}`
                      : topMeta.dim
                      ? `${topMeta.dim.width} / ${Math.max(1, topMeta.dim.height * 0.25)}`
                      : '34 / 11';
                    const peekCount = Math.min(5, Math.max(0, visualItem.items.length - 1));

                    const collapsedStackClass = isDragged
                      ? 'border-blue-400 bg-blue-50/40 opacity-45 ring-1 ring-blue-300'
                      : isSelected
                      ? 'border-indigo-500 ring-2 ring-indigo-500/80 bg-indigo-50/75'
                      : stackHitCount > 0 && stackContainsCurrent
                      ? 'border-amber-400 ring-2 ring-orange-500 bg-amber-100/90'
                      : stackHitCount > 0
                      ? 'border-amber-400 bg-amber-50/95 hover:bg-amber-100/80'
                      : stackContainsCurrent
                      ? 'border-blue-400 bg-blue-50/60 hover:bg-blue-50/90'
                      : 'border-indigo-200/90 bg-white hover:border-indigo-300 hover:bg-indigo-50/25';

                    return (
                      <React.Fragment key={visualItem.id}>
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

                        {!isExpanded ? (
                          <div
                            ref={(el) => {
                              visualItemRefs.current[visualItem.id] = el;
                              for (const sub of visualItem.items) {
                                cardRefs.current[sub.group.id] = el;
                              }
                            }}
                            data-pages-stack-card={visualItem.stackId}
                            className="relative"
                          >
                            {/* Top visible card of collapsed stack */}
                            <div
                              onContextMenu={(e) => openPageContextMenu(e, visualItem.firstPage)}
                              onPointerDown={(e) => handleItemPointerDown(e, visualItem.firstPage)}
                              title={`Stack (${visualItem.items.length} items · ${visualItem.totalPages}p) · Click to jump to Page ${visualItem.firstPage ?? 1} · Drag to move entire stack · Ctrl/Shift+Click to select`}
                              className={`group relative z-10 rounded-md border p-2 transition-colors ${
                                allowDrag
                                  ? 'cursor-pointer active:cursor-grabbing'
                                  : 'cursor-pointer'
                              } ${collapsedStackClass}`}
                            >
                              <div className="flex items-start justify-between gap-1.5 mb-1.5">
                                <div className="flex items-center gap-1 min-w-0">
                                  {allowDrag && (
                                    <GripVertical className="w-3.5 h-3.5 text-slate-400 group-hover:text-slate-600 shrink-0" />
                                  )}
                                  <button
                                    type="button"
                                    data-card-action-btn="true"
                                    onPointerDown={(e) => e.stopPropagation()}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleToggleStackExpand(visualItem.stackId);
                                    }}
                                    title="Expand stack to view individual items"
                                    aria-label="Expand stack"
                                    aria-expanded={false}
                                    className="inline-flex items-center justify-center w-4 h-4 rounded hover:bg-indigo-100 text-indigo-600 shrink-0 transition-colors"
                                  >
                                    <ChevronRight className="w-3.5 h-3.5" />
                                  </button>
                                  <span className="text-xs font-semibold text-slate-800 truncate">
                                    {topMeta.group.fileName}
                                  </span>
                                </div>
                                <div className="flex items-center gap-1 shrink-0">
                                  <span className="inline-flex items-center px-1.5 py-0.5 rounded border border-indigo-200 bg-indigo-50 text-indigo-700 text-[10px] font-semibold tabular-nums whitespace-nowrap leading-none">
                                    {visualItem.items.length} items · {visualItem.totalPages}p
                                  </span>
                                  {stackHitCount > 0 && (
                                    <span className="bg-amber-500 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full tabular-nums leading-none shrink-0">
                                      {stackHitCount}
                                    </span>
                                  )}
                                  {pageQueueModeActive && visualItem.pageNumbers.length > 0 && (
                                    <button
                                      type="button"
                                      data-queue-toggle-btn="true"
                                      disabled={!activePageQueue}
                                      onPointerDown={(e) => e.stopPropagation()}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onToggleQueuePagesGroup?.(visualItem.pageNumbers);
                                      }}
                                      title={
                                        !activePageQueue
                                          ? 'Create a Page Queue first'
                                          : stackAllQueued
                                          ? `All ${visualItem.pageNumbers.length} page(s) in stack queued — Click to remove`
                                          : `Add all ${visualItem.pageNumbers.length} page(s) in stack to "${activePageQueue.name}"`
                                      }
                                      aria-pressed={stackAllQueued}
                                      className={`h-5 min-w-[20px] px-1 rounded border flex items-center justify-center text-[10px] font-bold tabular-nums transition-colors shrink-0 disabled:opacity-40 disabled:cursor-not-allowed ${
                                        stackAllQueued
                                          ? 'bg-emerald-500 border-emerald-600 text-white hover:bg-emerald-600'
                                          : stackPartiallyQueued
                                          ? 'bg-emerald-100 border-emerald-400 text-emerald-800 hover:bg-emerald-200'
                                          : 'bg-rose-50/90 border-rose-300 text-rose-500 hover:bg-rose-100 hover:border-rose-400'
                                      }`}
                                    >
                                      {stackAllQueued ? (
                                        <Check className="w-3.5 h-3.5 stroke-[2.75]" />
                                      ) : stackPartiallyQueued ? (
                                        <span>
                                          {stackQueuedCount}/{visualItem.pageNumbers.length}
                                        </span>
                                      ) : null}
                                    </button>
                                  )}
                                </div>
                              </div>

                              {/* Top ~25% Thumbnail Crop + page range footer strip */}
                              <div
                                data-pdf-paper="true"
                                style={{ aspectRatio: topAspectRatioStr }}
                                className="w-full max-h-24 overflow-hidden rounded border border-slate-200 bg-white relative"
                              >
                                {topThumb ? (
                                  <img
                                    src={topThumb.dataUrl}
                                    alt={`${topMeta.group.fileName} stack preview`}
                                    draggable={false}
                                    className="w-full h-auto block pointer-events-none select-none"
                                  />
                                ) : (
                                  <div className="w-full h-full bg-slate-100 animate-pulse" />
                                )}
                                <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-slate-900/75 text-white text-[9px] font-medium tabular-nums">
                                  {stackRangeText}
                                </span>
                              </div>
                            </div>

                            {/* Peeking bottom offset borders — 1 per additional item in stack, capped at 5 */}
                            {Array.from({ length: peekCount }, (_, k) => (
                              <div
                                key={k}
                                aria-hidden="true"
                                style={{
                                  marginLeft: (k + 1) * 4,
                                  marginRight: (k + 1) * 4,
                                }}
                                className={`h-[4px] rounded-b-md border-x border-b transition-colors ${
                                  isSelected
                                    ? 'border-indigo-400 bg-indigo-50/80'
                                    : stackContainsCurrent
                                    ? 'border-blue-300 bg-blue-50/70'
                                    : 'border-slate-300 bg-slate-50'
                                }`}
                              />
                            ))}
                          </div>
                        ) : (
                          /* Expanded Stack Container */
                          <div
                            ref={(el) => {
                              visualItemRefs.current[visualItem.id] = el;
                            }}
                            data-pages-stack-expanded={visualItem.stackId}
                            className={`rounded-lg border p-1.5 space-y-1.5 transition-colors ${
                              isDragged
                                ? 'border-blue-400 bg-blue-50/40 opacity-45 ring-1 ring-blue-300'
                                : isSelected
                                ? 'border-indigo-500 ring-2 ring-indigo-500/80 bg-indigo-50/70'
                                : 'border-indigo-200 bg-indigo-50/45'
                            }`}
                          >
                            {/* Expanded Stack Header (draggable to move entire stack) */}
                            <div
                              onPointerDown={(e) => handleItemPointerDown(e, visualItem.firstPage)}
                              title="Drag stack header to reorder entire stack · Click chevron to collapse"
                              className={`flex items-center justify-between gap-1.5 px-1 py-0.5 rounded ${
                                allowDrag
                                  ? 'cursor-grab active:cursor-grabbing hover:bg-indigo-100/60'
                                  : ''
                              }`}
                            >
                              <div className="flex items-center gap-1 min-w-0">
                                {allowDrag && (
                                  <GripVertical className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                                )}
                                <button
                                  type="button"
                                  data-card-action-btn="true"
                                  onPointerDown={(e) => e.stopPropagation()}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleToggleStackExpand(visualItem.stackId);
                                  }}
                                  title="Collapse stack"
                                  aria-label="Collapse stack"
                                  aria-expanded={true}
                                  className="inline-flex items-center justify-center w-4 h-4 rounded hover:bg-indigo-200/70 text-indigo-700 shrink-0 transition-colors"
                                >
                                  <ChevronDown className="w-3.5 h-3.5" />
                                </button>
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 text-[10px] font-semibold tabular-nums whitespace-nowrap">
                                  {visualItem.items.length} items · {visualItem.totalPages}p
                                </span>
                                <span className="text-[10px] text-indigo-700/80 tabular-nums truncate">
                                  {stackRangeText}
                                </span>
                              </div>
                              {onUnstackStack && (
                                <button
                                  type="button"
                                  data-card-action-btn="true"
                                  disabled={isBusy}
                                  onPointerDown={(e) => e.stopPropagation()}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setExpandedStackIds((prev) => {
                                      const next = new Set(prev);
                                      next.delete(visualItem.stackId);
                                      return next;
                                    });
                                    onUnstackStack(visualItem.stackId);
                                  }}
                                  title="Unstack all items back into independent cards"
                                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-indigo-200 bg-white text-[10px] font-medium text-indigo-700 hover:bg-indigo-600 hover:text-white hover:border-indigo-600 disabled:opacity-40 transition-colors shrink-0"
                                >
                                  <Unlink className="w-2.5 h-2.5" />
                                  <span>Unstack</span>
                                </button>
                              )}
                            </div>

                            {/* Contained stack items */}
                            <div className="space-y-1.5">
                              {visualItem.items.map((subMeta) =>
                                renderSingleGroupCard(subMeta, { inExpandedStack: true })
                              )}
                            </div>
                          </div>
                        )}

                        {renderGapLink()}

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

          {/* Page Right-Click Context Menu (Portaled above panel so never clipped) */}
          <OverlayPortal
            id="pages-panel-context-menu"
            open={Boolean(open && !isCollapsed && contextMenu)}
          >
            {({ zIndex: ctxZIndex }) => {
              if (!contextMenu) return null;
              const ctxPage = contextMenu.pageNum;
              const ctxMeta = isBlueprintMode ? blueprintSheetMetaMap?.get(ctxPage) : undefined;
              const ctxSheetNumber = ctxMeta?.sheetNumber ?? null;
              const ctxHeaderLabel = ctxSheetNumber
                ? `${ctxSheetNumber} (Page ${ctxPage})`
                : `Page ${ctxPage}`;
              const totalPagesCount = Math.max(
                totalBlueprintPages,
                numPages || 0,
                groups.reduce((sum, g) => sum + g.pageNumbers.length, 0)
              );
              const canDelete = totalPagesCount > 1 && !isBusy && Boolean(onDeletePage);
              const handleToggleQueueTarget = (queueId?: string) => {
                setContextMenu(null);
                if (onTogglePageInQueue) {
                  onTogglePageInQueue(ctxPage, queueId);
                } else {
                  onToggleQueuePage?.(ctxPage, false);
                }
              };
              const primaryQueue = effectiveActiveQueue ?? effectiveQueues[0] ?? null;
              const otherQueues = primaryQueue
                ? effectiveQueues.filter((q) => q.id !== primaryQueue.id)
                : [];
              const inPrimaryQueue = Boolean(primaryQueue?.pages.includes(ctxPage));

              return (
                <div
                  data-pages-floating-panel="true"
                  data-pages-context-menu="true"
                  style={{
                    left: contextMenu.x,
                    top: contextMenu.y,
                    zIndex: Math.max(ctxZIndex, OVERLAY_TIER_Z.BASE + 50),
                  }}
                  onContextMenu={(e) => e.preventDefault()}
                  className="fixed w-[228px] bg-white border border-slate-300 rounded-lg shadow-xl py-1 text-xs text-slate-700 select-none pointer-events-auto"
                >
                  <div className="px-3 py-1.5 text-[11px] font-semibold text-slate-500 border-b border-slate-100 truncate">
                    {ctxHeaderLabel}
                  </div>
                  <button
                    type="button"
                    disabled={isBusy || !onRotatePage}
                    onClick={() => {
                      setContextMenu(null);
                      onRotatePage?.(ctxPage, -90);
                    }}
                    className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-slate-100 hover:text-slate-950 disabled:opacity-40 disabled:pointer-events-none transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    <span>Rotate Left (-90°)</span>
                  </button>
                  <button
                    type="button"
                    disabled={isBusy || !onRotatePage}
                    onClick={() => {
                      setContextMenu(null);
                      onRotatePage?.(ctxPage, 90);
                    }}
                    className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-slate-100 hover:text-slate-950 disabled:opacity-40 disabled:pointer-events-none transition-colors"
                  >
                    <RotateCw className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    <span>Rotate Right (+90°)</span>
                  </button>
                  <button
                    type="button"
                    disabled={isBusy || !onExtractPage}
                    onClick={() => {
                      setContextMenu(null);
                      onExtractPage?.(ctxPage);
                    }}
                    className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-slate-100 hover:text-slate-950 disabled:opacity-40 disabled:pointer-events-none transition-colors"
                  >
                    <FileOutput className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    <span>Extract Page</span>
                  </button>
                  {onOpenExportIndividualPdfs && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        setContextMenu(null);
                        onOpenExportIndividualPdfs();
                      }}
                      className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-slate-100 hover:text-slate-950 disabled:opacity-40 disabled:pointer-events-none transition-colors"
                    >
                      <FolderOutput className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                      <span>Export Each Page as PDF...</span>
                    </button>
                  )}
                  {isBlueprintMode && totalPagesCount > 1 && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        setContextMenu(null);
                        setBlueprintReorderMode((prev) => !prev);
                      }}
                      className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-slate-100 hover:text-slate-950 disabled:opacity-40 disabled:pointer-events-none transition-colors"
                    >
                      <ArrowUpDown
                        className={`w-3.5 h-3.5 shrink-0 ${
                          blueprintReorderMode ? 'text-sky-600' : 'text-slate-500'
                        }`}
                      />
                      <span>
                        {blueprintReorderMode
                          ? 'Turn Off Drag to Reorder'
                          : 'Turn On Drag to Reorder'}
                      </span>
                    </button>
                  )}

                  {/* Page Queue Section */}
                  {(onTogglePageInQueue || onToggleQueuePage) && (
                    <>
                      <div className="my-1 border-t border-slate-200" />
                      {effectiveQueues.length === 0 ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleToggleQueueTarget(undefined)}
                          className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-slate-100 hover:text-slate-950 disabled:opacity-40 disabled:pointer-events-none transition-colors"
                        >
                          <ListPlus className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                          <span>Add to Page Queue</span>
                        </button>
                      ) : effectiveQueues.length === 1 && primaryQueue ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleToggleQueueTarget(primaryQueue.id)}
                          className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-slate-100 hover:text-slate-950 disabled:opacity-40 disabled:pointer-events-none transition-colors"
                        >
                          {inPrimaryQueue ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          ) : (
                            <ListPlus className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                          )}
                          <span className="truncate">
                            {inPrimaryQueue
                              ? `Remove from Page Queue ("${primaryQueue.name}")`
                              : `Add to Page Queue ("${primaryQueue.name}")`}
                          </span>
                        </button>
                      ) : primaryQueue ? (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleToggleQueueTarget(primaryQueue.id)}
                            className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-slate-100 hover:text-slate-950 disabled:opacity-40 disabled:pointer-events-none transition-colors"
                          >
                            {inPrimaryQueue ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                            ) : (
                              <ListPlus className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                            )}
                            <span className="truncate">
                              {inPrimaryQueue
                                ? `Remove from "${primaryQueue.name}"`
                                : `Add to "${primaryQueue.name}"`}
                            </span>
                          </button>
                          {otherQueues.length > 0 && (
                            <div className="pt-0.5">
                              <div className="px-3 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                                Other Queues
                              </div>
                              <div className="max-h-36 overflow-y-auto">
                                {otherQueues.map((q) => {
                                  const isInQ = q.pages.includes(ctxPage);
                                  return (
                                    <button
                                      key={q.id}
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => handleToggleQueueTarget(q.id)}
                                      className="w-full px-3 py-1 flex items-center justify-between gap-2 text-left hover:bg-slate-100 hover:text-slate-950 disabled:opacity-40 disabled:pointer-events-none transition-colors"
                                    >
                                      <span className="truncate">{q.name}</span>
                                      <span className="w-3.5 h-3.5 inline-flex items-center justify-center shrink-0">
                                        {isInQ ? (
                                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                                        ) : null}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </>
                      ) : null}
                    </>
                  )}

                  <div className="my-1 border-t border-slate-200" />
                  <button
                    type="button"
                    disabled={!canDelete}
                    onClick={() => {
                      setContextMenu(null);
                      onDeletePage?.(ctxPage);
                    }}
                    className={`w-full px-3 py-1.5 flex items-center gap-2 text-left transition-colors ${
                      canDelete
                        ? 'text-slate-700 hover:bg-red-50 hover:text-red-600'
                        : 'text-slate-400 opacity-50 cursor-not-allowed'
                    }`}
                  >
                    <Trash2 className="w-3.5 h-3.5 shrink-0" />
                    <span>Delete Page</span>
                  </button>
                </div>
              );
            }}
          </OverlayPortal>

          {/* Subtle invisible hit-zone resize handles */}
          <div
            aria-hidden="true"
            onPointerDown={startResize('e')}
            title="Drag to resize width"
            className={`absolute top-1.5 ${
              isCollapsed ? 'bottom-1.5' : 'bottom-3'
            } -right-1 w-2 cursor-ew-resize z-20`}
          />
          {isDetached && (
            <div
              aria-hidden="true"
              onPointerDown={startResize('w')}
              title="Drag to resize width"
              className={`absolute top-1.5 ${
                isCollapsed ? 'bottom-1.5' : 'bottom-3'
              } -left-1 w-2 cursor-ew-resize z-20`}
            />
          )}
          {!isCollapsed && (
            <>
              <div
                aria-hidden="true"
                onPointerDown={startResize('s')}
                title="Drag to resize height"
                className="absolute left-3 right-3 -bottom-1 h-2 cursor-ns-resize z-20"
              />
              {isDetached && (
                <>
                  <div
                    aria-hidden="true"
                    onPointerDown={startResize('n')}
                    title="Drag to resize height"
                    className="absolute left-3 right-3 -top-1 h-2 cursor-ns-resize z-20"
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
                </>
              )}
              <div
                aria-hidden="true"
                onPointerDown={startResize('se')}
                onDoubleClick={handleResetPanelSize}
                title="Drag to resize · Double-click to reset size"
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

          {/* Persistent muted accent seam line along any touching edge (undocked floating mode) */}
          {isDetached && touchingEdges.top && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-0 left-0 right-0 h-[1.5px] bg-blue-500/60 z-30"
            />
          )}
          {isDetached && touchingEdges.bottom && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute bottom-0 left-0 right-0 h-[1.5px] bg-blue-500/60 z-30"
            />
          )}
          {isDetached && touchingEdges.left && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-0 bottom-0 left-0 w-[1.5px] bg-blue-500/60 z-30"
            />
          )}
          {isDetached && touchingEdges.right && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-0 bottom-0 right-0 w-[1.5px] bg-blue-500/60 z-30"
            />
          )}

          {/* Floating drag ghost indicator while dragging a group card or stack */}
          {dragState && (
            <div
              style={{
                left: dragState.pointerX + 12,
                top: dragState.pointerY + 10,
                zIndex: zIndex + 5,
              }}
              className="fixed pointer-events-none px-2.5 py-1.5 rounded-md bg-slate-900/90 text-white shadow-xl text-[11px] font-medium flex items-center gap-2 max-w-[240px]"
            >
              <GripVertical className="w-3 h-3 text-slate-300 shrink-0" />
              <span className="truncate">{dragState.label}</span>
              <span className="text-slate-300 tabular-nums shrink-0">
                ({dragState.totalPages}p)
              </span>
            </div>
          )}
        </div>
      )}
    </OverlayPortal>
  );
};
