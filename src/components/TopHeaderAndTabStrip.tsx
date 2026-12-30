import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  FileText,
  FolderOpen,
  Loader2,
  Lock,
  Plus,
  Printer,
  RotateCcw,
  Save,
  SquarePlus,
  X,
} from 'lucide-react';
import {
  ClosedTabHistoryEntry,
  DeskewJobState,
  DocumentViewMode,
  GeneralAppSettings,
  PdfAnnotation,
  PdfDocumentTab,
  UndoHistoryEntry,
} from '../types/pdf';
import { getDesktopBridge } from '../utils/desktopBridge';
import { isDesktopPdfiumActiveForDoc } from '../utils/pdfJsLazyLoader';
import { type PendingCloseAction, hasBlueprintPageDimensions } from '../utils/appHelpers';
import { OVERLAY_TIER_Z, OverlayPortal, TOOLBAR_TIER_Z } from '../utils/uiStacking';
import { formatFriendlyParentFolder } from '../utils/pathDisplay';
import {
  type TabViewportMetrics,
  getTabHoverPreviewVersion,
  getTabPreviewEntry,
  isTabPagePreviewUnavailable,
  isViewportRedundantWithTopSlice,
  subscribeTabHoverPreviews,
} from '../utils/tabHoverPreviews';
import { useDraggableModalWindow } from '../hooks/useDraggableModalWindow';
import { ModalResizeHandles } from '../hooks/useModalResize';
import { UiSnapTouchSeams } from './UiSnapSeamOverlay';
import { UndoRedoControls } from './UndoRedoControls';

interface ActiveTabModeTipPillProps {
  modeLabel: string;
  hoveredTabCenterX: number;
  cardLeft: number;
  cardWidth: number;
}

const ActiveTabModeTipPill: React.FC<ActiveTabModeTipPillProps> = ({
  modeLabel,
  hoveredTabCenterX,
  cardLeft,
  cardWidth,
}) => {
  const pillRef = useRef<HTMLDivElement | null>(null);
  const [pillWidth, setPillWidth] = useState<number>(216);

  useLayoutEffect(() => {
    const el = pillRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0) {
      setPillWidth((prev) => (Math.abs(prev - rect.width) > 0.5 ? rect.width : prev));
    }
  }, [modeLabel, hoveredTabCenterX, cardLeft, cardWidth]);

  const cardRight = cardLeft + cardWidth;
  const minPillLeft = Math.min(cardLeft + 10, cardLeft + Math.max(0, (cardWidth - pillWidth) / 2));
  const maxPillLeft = Math.max(minPillLeft, cardRight - pillWidth - 10);
  const idealPillLeft = hoveredTabCenterX - pillWidth / 2;
  const pillLeft = Math.max(minPillLeft, Math.min(idealPillLeft, maxPillLeft));
  const pillOffsetInCard = pillLeft - cardLeft;
  const arrowLeft = Math.max(12, Math.min(hoveredTabCenterX - pillLeft, pillWidth - 12));

  return (
    <div
      ref={pillRef}
      style={{ marginLeft: `${Math.round(pillOffsetInCard)}px` }}
      className="relative z-10 -mb-px overflow-visible pointer-events-none inline-flex items-center rounded-t-lg rounded-b-none border border-slate-300 bg-white px-2.5 py-0.5 text-[10.5px] italic leading-tight whitespace-nowrap text-slate-500"
    >
      <span
        aria-hidden="true"
        style={{ left: `${Math.round(arrowLeft)}px` }}
        className="pointer-events-none absolute -top-[4px] h-[7px] w-[7px] -translate-x-1/2 rotate-45 border-t border-l bg-white border-slate-300"
      />
      <span className="relative z-10">Click tab to change mode ({modeLabel})</span>
    </div>
  );
};

export interface TopHeaderAndTabStripProps {
  docTabs: PdfDocumentTab[];
  activeDocTabId: string | null;
  viewMode: DocumentViewMode;
  dirtyTabIds: Record<string, boolean>;
  openElsewherePaths: Set<string>;
  generalSettings: GeneralAppSettings;
  isBusy: boolean;
  saveUiState?: {
    phase: 'idle' | 'saving' | 'saved';
    fileName: string;
    showPill: boolean;
  };
  isRenderingExactPrint: boolean;
  deskewJobsByTab: Record<string, DeskewJobState>;
  pdfDoc: PDFDocumentProxy | null;
  pdfBytes: Uint8Array | null;
  hasActiveDoc?: boolean;
  annotations: PdfAnnotation[];
  undoStackForControls: UndoHistoryEntry[];
  redoStackForControls: UndoHistoryEntry[];
  handleUndoSteps: (steps: number) => void;
  handleRedoSteps: (steps: number) => void;
  handleSavePdf: () => void | Promise<unknown>;
  handleSaveAsPdf: () => void | Promise<unknown>;
  handlePrintPdf: () => void | Promise<unknown>;
  handleExportPdf: () => void | Promise<unknown>;
  handleOpenNewBlankWindow: () => void | Promise<unknown>;
  handleCreateEmptyTab: () => void;
  handleSwitchDocTab: (tabId: string) => void;
  handleCloseDocTab: (tabId: string) => void;
  handleCloseAllTabs: () => void;
  handleCloseOtherTabs: (keepTabId: string) => void;
  handleCloseTabsToRight: (anchorTabId: string) => void;
  handleSelectTabViewMode: (nextMode: DocumentViewMode) => void;
  activeIsReadOnly?: boolean;
  activeIsDuplicateReadOnlyClone?: boolean;
  editableSiblingTabIdForActive?: string | null;
  handleToggleActiveTabReadOnly?: () => void;
  handleSwitchToEditableSiblingTab?: () => void;
  handleDuplicateTabReadOnly?: (sourceTabId: string) => void;
  quickAccessRef?: React.RefObject<HTMLDivElement | null>;
  handleTabPointerDown: (e: React.PointerEvent<HTMLDivElement>, tabId: string) => void;
  tabStripContainerRef: React.MutableRefObject<HTMLDivElement | null>;
  tabElementRefs: React.MutableRefObject<Record<string, HTMLDivElement | null>>;
  suppressNextTabClickRef: React.MutableRefObject<boolean>;
  suppressNextTabContextMenuRef: React.MutableRefObject<boolean>;
  tabDragVisual: {
    tabId: string;
    offsetX: number;
    isDetaching?: boolean;
  } | null;
  tabModeMenu: {
    tabId: string;
    left: number;
    top: number;
  } | null;
  setTabModeMenu: React.Dispatch<
    React.SetStateAction<{
      tabId: string;
      left: number;
      top: number;
    } | null>
  >;
  tabContextMenu: {
    tabId: string | null;
    filePath: string | null;
    left: number;
    top: number;
  } | null;
  setTabContextMenu: React.Dispatch<
    React.SetStateAction<{
      tabId: string | null;
      filePath: string | null;
      left: number;
      top: number;
    } | null>
  >;
  reopenableClosedTabs: ClosedTabHistoryEntry[];
  handleReopenClosedTab: (entry?: ClosedTabHistoryEntry) => void | Promise<unknown>;
  closedWindowCount: number;
  openFileInputRef: React.MutableRefObject<HTMLInputElement | null>;
  insertFileInputRef: React.MutableRefObject<HTMLInputElement | null>;
  pendingInsertPlacement: 'start' | 'after-current' | 'end';
  handleOpenFiles: (
    fileList: File[] | FileList,
    sourceKind?: 'drag-drop' | 'import'
  ) => void | Promise<unknown>;
  handleInsertFilesAtPlacement: (
    fileList: File[] | FileList,
    placement: 'start' | 'after-current' | 'after-page' | 'end',
    explicitAfterPage?: number
  ) => void | Promise<unknown>;
  closeConfirmModalOpen: boolean;
  pendingCloseAction: PendingCloseAction | null;
  closeConfirmSaving: boolean;
  handleConfirmCloseCancel: () => void;
  handleConfirmCloseDontSave: () => void;
  handleConfirmCloseSaveAll: () => void | Promise<unknown>;
  tabDetachPreview: {
    tabId: string;
    fileName: string;
    x: number;
    y: number;
  } | null;
  activeCurrentPage?: number;
  getTabPreviewRevision?: (tabId: string) => number;
  getActiveViewportMetrics?: () => TabViewportMetrics | null;
  getPreviewAspectRatio?: () => number;
  onRequestTabHoverPreview?: (tabId: string) => void;
}

export function TopHeaderAndTabStrip(props: TopHeaderAndTabStripProps) {
  const {
    docTabs,
    activeDocTabId,
    viewMode,
    dirtyTabIds,
    openElsewherePaths,
    generalSettings,
    isBusy,
    saveUiState,
    isRenderingExactPrint,
    deskewJobsByTab,
    pdfDoc,
    pdfBytes,
    hasActiveDoc,
    annotations,
    undoStackForControls,
    redoStackForControls,
    handleUndoSteps,
    handleRedoSteps,
    handleSavePdf,
    handleSaveAsPdf,
    handlePrintPdf,
    handleExportPdf,
    handleOpenNewBlankWindow,
    handleCreateEmptyTab,
    handleSwitchDocTab,
    handleCloseDocTab,
    handleCloseAllTabs,
    handleCloseOtherTabs,
    handleCloseTabsToRight,
    handleSelectTabViewMode,
    activeIsReadOnly = false,
    activeIsDuplicateReadOnlyClone = false,
    editableSiblingTabIdForActive = null,
    handleToggleActiveTabReadOnly,
    handleSwitchToEditableSiblingTab,
    handleDuplicateTabReadOnly,
    quickAccessRef,
    handleTabPointerDown,
    tabStripContainerRef,
    tabElementRefs,
    suppressNextTabClickRef,
    suppressNextTabContextMenuRef,
    tabDragVisual,
    tabModeMenu,
    setTabModeMenu,
    tabContextMenu,
    setTabContextMenu,
    reopenableClosedTabs,
    handleReopenClosedTab,
    closedWindowCount,
    openFileInputRef,
    insertFileInputRef,
    pendingInsertPlacement,
    handleOpenFiles,
    handleInsertFilesAtPlacement,
    closeConfirmModalOpen,
    pendingCloseAction,
    closeConfirmSaving,
    handleConfirmCloseCancel,
    handleConfirmCloseDontSave,
    handleConfirmCloseSaveAll,
    tabDetachPreview,
    activeCurrentPage,
    getTabPreviewRevision,
    getActiveViewportMetrics,
    getPreviewAspectRatio,
    onRequestTabHoverPreview,
  } = props;

  const tabModeMenuRef = useRef<HTMLDivElement | null>(null);
  const tabContextMenuRef = useRef<HTMLDivElement | null>(null);
  const [tabStripWidth, setTabStripWidth] = useState<number>(0);
  const tabTextMeasureCtxRef = useRef<CanvasRenderingContext2D | null>(null);

  // Tab Hover Preview popover state (250ms quiet-mouse hover intent)
  const TAB_HOVER_INTENT_DELAY_MS = 250;
  const [hoveredTabPreview, setHoveredTabPreview] = useState<{
    tabId: string;
    anchorLeft: number;
    anchorWidth: number;
    anchorBottom: number;
  } | null>(null);
  const hoveredTabPreviewRef = useRef(hoveredTabPreview);
  hoveredTabPreviewRef.current = hoveredTabPreview;
  const hoverIntentTimerRef = useRef<number | null>(null);
  const hoverIntentTabIdRef = useRef<string | null>(null);
  const [previewStoreTick, setPreviewStoreTick] = useState<number>(() =>
    getTabHoverPreviewVersion()
  );

  const clearTabHoverPreview = React.useCallback(() => {
    if (hoverIntentTimerRef.current !== null) {
      window.clearTimeout(hoverIntentTimerRef.current);
      hoverIntentTimerRef.current = null;
    }
    hoverIntentTabIdRef.current = null;
    setHoveredTabPreview(null);
  }, []);

  const scheduleTabHoverIntent = React.useCallback(
    (tabId: string, el: HTMLElement) => {
      if (tabDragVisual || tabModeMenu || tabContextMenu) {
        clearTabHoverPreview();
        return;
      }
      // If popover is already open for this tab, keep it open without resetting
      if (hoveredTabPreviewRef.current?.tabId === tabId) {
        return;
      }
      // Moving to a different tab hides any previous tab's open popover immediately
      if (hoveredTabPreviewRef.current && hoveredTabPreviewRef.current.tabId !== tabId) {
        setHoveredTabPreview(null);
      }
      if (hoverIntentTimerRef.current !== null) {
        window.clearTimeout(hoverIntentTimerRef.current);
        hoverIntentTimerRef.current = null;
      }
      hoverIntentTabIdRef.current = tabId;
      hoverIntentTimerRef.current = window.setTimeout(() => {
        hoverIntentTimerRef.current = null;
        if (hoverIntentTabIdRef.current !== tabId) return;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        setHoveredTabPreview({
          tabId,
          anchorLeft: rect.left,
          anchorWidth: rect.width,
          anchorBottom: rect.bottom,
        });
        setPreviewStoreTick(getTabHoverPreviewVersion());
        onRequestTabHoverPreview?.(tabId);
      }, TAB_HOVER_INTENT_DELAY_MS);
    },
    [clearTabHoverPreview, onRequestTabHoverPreview, tabContextMenu, tabDragVisual, tabModeMenu]
  );

  // Immediately dismiss hover preview when dragging, opening menus, or closing the hovered tab
  useEffect(() => {
    if (tabDragVisual || tabModeMenu || tabContextMenu) {
      clearTabHoverPreview();
    }
  }, [clearTabHoverPreview, tabContextMenu, tabDragVisual, tabModeMenu]);

  useEffect(() => {
    if (!hoveredTabPreview) return;
    if (!docTabs.some((t) => t.id === hoveredTabPreview.tabId)) {
      clearTabHoverPreview();
    }
  }, [clearTabHoverPreview, docTabs, hoveredTabPreview]);

  useEffect(() => {
    return () => {
      if (hoverIntentTimerRef.current !== null) {
        window.clearTimeout(hoverIntentTimerRef.current);
      }
    };
  }, []);

  // Subscribe to async preview renders only while a tab hover popover is visible
  useEffect(() => {
    if (!hoveredTabPreview) return;
    setPreviewStoreTick(getTabHoverPreviewVersion());
    return subscribeTabHoverPreviews(() => {
      setPreviewStoreTick(getTabHoverPreviewVersion());
    });
  }, [hoveredTabPreview]);

  const {
    panelRef: closeConfirmPanelRef,
    touchingEdges: closeConfirmTouchingEdges,
    handleHeaderPointerDown: handleCloseConfirmHeaderPointerDown,
    handleResizePointerDown: handleCloseConfirmResizePointerDown,
    resetSize: resetCloseConfirmSize,
    panelPositionStyle: closeConfirmPositionStyle,
  } = useDraggableModalWindow({
    id: 'unsaved-close-confirm-modal',
    open: closeConfirmModalOpen,
    defaultSize: { width: 448, height: 240 },
    minWidth: 320,
    minHeight: 180,
    persistAnchor: false,
  });

  // Close active-tab view mode switcher dropdown on outside click or Escape
  useEffect(() => {
    if (!tabModeMenu) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (tabModeMenuRef.current?.contains(target)) return;
      if (target.closest('[data-active-tab-mode-trigger="true"]')) return;
      setTabModeMenu(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setTabModeMenu(null);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [tabModeMenu, setTabModeMenu]);

  // Close desktop tab right-click context menu on outside click or Escape
  useEffect(() => {
    if (!tabContextMenu) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (tabContextMenuRef.current?.contains(target)) return;
      setTabContextMenu(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setTabContextMenu(null);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [tabContextMenu, setTabContextMenu]);

  // Measure available width of the top tab strip container via ResizeObserver
  useEffect(() => {
    const el = tabStripContainerRef.current;
    if (!el) return;
    const updateWidth = () => {
      const nextWidth = Math.floor(el.getBoundingClientRect().width);
      setTabStripWidth((prev) => (prev === nextWidth ? prev : nextWidth));
    };
    updateWidth();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateWidth);
      return () => window.removeEventListener('resize', updateWidth);
    }
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const nextWidth = Math.floor(entry.contentRect.width);
        setTabStripWidth((prev) => (prev === nextWidth ? prev : nextWidth));
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [tabStripContainerRef]);

  const isTabBacked = (t: PdfDocumentTab | undefined): boolean =>
    Boolean(t && (t.pdfBytes || (t.filePath && t.filePath.trim().length > 0 && (t.numPages ?? 0) > 0)));
  const effectiveHasActiveDoc = Boolean(hasActiveDoc || pdfBytes);

  const hasAnyOpenPdf = useMemo(
    () => docTabs.some((t) => isTabBacked(t)),
    [docTabs]
  );

  const showNewTabButton =
    docTabs.length > 0 && !(generalSettings.openPdfsInNewWindow && hasAnyOpenPdf);

  const computedTabWidthsById = useMemo(() => {
    const widthsById: Record<string, number> = {};
    const count = docTabs.length;
    if (count === 0) return widthsById;

    const TAB_GAP_PX = 4; // gap-1
    const TAB_MAX_PX = 240;
    const TAB_FLOOR_PX = 30;
    const TAB_FILENAME_MIN_PX = 72;
    const NEW_WINDOW_BTN_RESERVE_PX = 30; // 26px button + 4px gap
    const NEW_TAB_BTN_RESERVE_PX = showNewTabButton ? 30 : 0; // 26px button + 4px gap
    const MIN_DRAG_BUFFER_PX = 40; // Guaranteed right-edge window-drag floor even with many tabs
    const rawTargetDragBufferPx =
      count <= 2
        ? 152
        : count === 3
        ? 116
        : count === 4
        ? 84
        : count === 5
        ? 60
        : MIN_DRAG_BUFFER_PX;
    // Cap generous buffer on narrow half-screen windows so 1-2 tabs remain readable while still leaving open grab space
    const reservedDragBufferPx =
      tabStripWidth > 0
        ? Math.min(
            rawTargetDragBufferPx,
            Math.max(MIN_DRAG_BUFFER_PX, Math.round(tabStripWidth * 0.28))
          )
        : rawTargetDragBufferPx;
    const totalGapsPx = Math.max(0, count - 1) * TAB_GAP_PX;
    const availableWidth =
      tabStripWidth > 0
        ? Math.max(
            0,
            tabStripWidth -
              NEW_WINDOW_BTN_RESERVE_PX -
              NEW_TAB_BTN_RESERVE_PX -
              reservedDragBufferPx -
              totalGapsPx
          )
        : count * TAB_MAX_PX;

    if (!generalSettings.tabWidthByFilename) {
      const equalWidth =
        tabStripWidth > 0
          ? Math.min(TAB_MAX_PX, Math.max(TAB_FLOOR_PX, availableWidth / count))
          : TAB_MAX_PX;
      const roundedWidth = Math.floor(equalWidth * 10) / 10;
      for (const tab of docTabs) {
        widthsById[tab.id] = roundedWidth;
      }
      return widthsById;
    }

    if (!tabTextMeasureCtxRef.current && typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      tabTextMeasureCtxRef.current = canvas.getContext('2d');
    }
    const measureCtx = tabTextMeasureCtxRef.current;
    if (measureCtx) {
      measureCtx.font =
        '600 12px ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    }

    const naturalWidths = docTabs.map((tab) => {
      const isActive = tab.id === activeDocTabId;
      const tabViewMode: DocumentViewMode = isActive
        ? viewMode
        : tab.viewMode ||
          (hasBlueprintPageDimensions(tab.pageDimensions) ? 'blueprint' : 'default');
      const isBlueprintTab = tabViewMode === 'blueprint';
      const isFormTab = tabViewMode === 'form';
      const isReadOnlyTab = isActive ? activeIsReadOnly : Boolean(tab.isReadOnly);
      const isDirty = !isReadOnlyTab && Boolean(dirtyTabIds[tab.id]);
      const isOpenElsewhere = Boolean(
        tab.filePath && openElsewherePaths.has(tab.filePath.trim().toLowerCase())
      );
      const textPx = measureCtx
        ? measureCtx.measureText(tab.fileName).width
        : tab.fileName.length * 7.2;
      const overheadPx =
        16 +
        20 +
        22 +
        (isDirty ? 10 : 0) +
        (isReadOnlyTab ? 58 : 0) +
        (isActive && isBlueprintTab ? 28 : isActive && isFormTab ? 40 : 0) +
        (isOpenElsewhere ? 78 : 0) +
        8;
      return Math.min(TAB_MAX_PX, Math.max(TAB_FILENAME_MIN_PX, Math.ceil(textPx + overheadPx)));
    });

    const totalNatural = naturalWidths.reduce((sum, w) => sum + w, 0);
    let finalWidths = [...naturalWidths];

    if (tabStripWidth > 0 && totalNatural > availableWidth) {
      if (availableWidth <= count * TAB_FLOOR_PX) {
        finalWidths = naturalWidths.map(() => TAB_FLOOR_PX);
      } else {
        const locked = new Set<number>();
        let remainingAvail = availableWidth;
        let guard = count + 1;
        while (guard-- > 0) {
          let unlockedSum = 0;
          for (let i = 0; i < count; i++) {
            if (!locked.has(i)) unlockedSum += naturalWidths[i];
          }
          if (unlockedSum <= 0) break;
          const scale = remainingAvail / unlockedSum;
          let newlyLocked = false;
          for (let i = 0; i < count; i++) {
            if (!locked.has(i) && naturalWidths[i] * scale < TAB_FLOOR_PX) {
              locked.add(i);
              finalWidths[i] = TAB_FLOOR_PX;
              remainingAvail -= TAB_FLOOR_PX;
              newlyLocked = true;
            }
          }
          if (!newlyLocked) {
            for (let i = 0; i < count; i++) {
              if (!locked.has(i)) {
                finalWidths[i] = Math.floor(naturalWidths[i] * scale * 10) / 10;
              }
            }
            break;
          }
        }
      }
    }

    docTabs.forEach((tab, idx) => {
      widthsById[tab.id] = finalWidths[idx];
    });
    return widthsById;
  }, [
    docTabs,
    activeDocTabId,
    viewMode,
    activeIsReadOnly,
    dirtyTabIds,
    openElsewherePaths,
    generalSettings.tabWidthByFilename,
    showNewTabButton,
    tabStripWidth,
  ]);

  const openTabContextMenuAt = (
    e: React.MouseEvent,
    tabId: string | null,
    filePath: string | null
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setTabModeMenu(null);
    const menuWidth = 232;
    const prevRows = Math.min(reopenableClosedTabs.length, 6);
    const menuHeight =
      (tabId ? 304 : 200) +
      (tabId && filePath ? 36 : 0) +
      (prevRows > 0 ? 32 + prevRows * 28 : 48);
    const left = Math.max(8, Math.min(e.clientX, window.innerWidth - menuWidth - 8));
    const top = Math.max(8, Math.min(e.clientY, window.innerHeight - menuHeight - 8));
    setTabContextMenu({
      tabId,
      filePath,
      left,
      top,
    });
  };

  const isFormMode = viewMode === 'form';

  return (
    <>
      {/* 1. TOP BAR WITH QUICK ACCESS TOOLBAR & MULTI-PDF TAB STRIP */}
      <header
        data-hezpdf-titlebar="true"
        onContextMenu={(e) => {
          if (suppressNextTabContextMenuRef.current) {
            e.preventDefault();
            e.stopPropagation();
            suppressNextTabContextMenuRef.current = false;
            return;
          }
          const target = e.target as HTMLElement | null;
          if (target?.closest('button, input, [role="tab"]')) return;
          openTabContextMenuAt(e, null, null);
        }}
        style={{ zIndex: TOOLBAR_TIER_Z.HEADER }}
        className="relative h-[32px] px-2 bg-slate-900 text-white flex items-stretch justify-between gap-1.5 shrink-0 after:content-[''] after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-px after:bg-slate-800 after:z-0"
      >
        {/* Far-Left Compact Quick Access Toolbar (Save through Print) */}
        <div ref={quickAccessRef} className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            data-search-target="topbar-save"
            disabled={
              isBusy ||
              Boolean(activeDocTabId && deskewJobsByTab[activeDocTabId]) ||
              !effectiveHasActiveDoc ||
              !activeDocTabId
            }
            onClick={() => void handleSavePdf()}
            title={
              activeIsReadOnly
                ? 'Read-Only tab — use Save As to save a copy'
                : saveUiState?.phase === 'saving'
                ? 'Saving…'
                : saveUiState?.phase === 'saved'
                ? 'Saved'
                : 'Save (Ctrl+S)'
            }
            aria-label="Save"
            className={`flex items-center justify-center w-[26px] h-[26px] p-0.5 rounded transition-colors disabled:opacity-40 disabled:hover:bg-transparent shrink-0 ${
              activeIsReadOnly
                ? 'text-slate-500 hover:bg-slate-800/60 hover:text-slate-300'
                : isFormMode
                ? 'text-indigo-200 hover:bg-indigo-600/35 hover:text-indigo-100'
                : 'text-slate-200 hover:bg-slate-800 hover:text-white'
            }`}
          >
            {saveUiState?.phase === 'saving' ? (
              <Loader2 className="w-[18px] h-[18px] animate-spin" />
            ) : saveUiState?.phase === 'saved' ? (
              <Check className="w-[18px] h-[18px] text-emerald-400" />
            ) : (
              <Save className="w-[18px] h-[18px]" />
            )}
          </button>
          <button
            type="button"
            data-search-target="topbar-save-as"
            disabled={
              isBusy ||
              Boolean(activeDocTabId && deskewJobsByTab[activeDocTabId]) ||
              !effectiveHasActiveDoc ||
              !activeDocTabId
            }
            onClick={() => void handleSaveAsPdf()}
            title="Save As (Ctrl+Shift+S)"
            aria-label="Save As"
            className={`flex items-center justify-center w-[26px] h-[26px] p-0.5 rounded transition-colors disabled:opacity-40 disabled:hover:bg-transparent shrink-0 ${
              isFormMode
                ? 'text-indigo-200 hover:bg-indigo-600/35 hover:text-indigo-100'
                : 'text-slate-200 hover:bg-slate-800 hover:text-white'
            }`}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="w-[18px] h-[18px]"
              aria-hidden="true"
            >
              <path d="M19 10V7.5L16.5 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5.5" />
              <path d="M7 5v5h7V5" />
              <path d="M7 15h4" />
              <path d="M14.5 21.5l1.2-3.6 5.1-5.1a1.4 1.4 0 0 1 2 2l-5.1 5.1-3.2 1.6z" />
            </svg>
          </button>
          <UndoRedoControls
            undoStack={undoStackForControls}
            redoStack={redoStackForControls}
            currentAnnotations={annotations}
            disabled={
              activeIsReadOnly ||
              isBusy ||
              Boolean(activeDocTabId && deskewJobsByTab[activeDocTabId])
            }
            onUndoSteps={handleUndoSteps}
            onRedoSteps={handleRedoSteps}
          />
          <button
            type="button"
            data-search-target="topbar-print"
            disabled={
              isBusy ||
              isRenderingExactPrint ||
              Boolean(activeDocTabId && deskewJobsByTab[activeDocTabId]) ||
              (!pdfDoc && !isDesktopPdfiumActiveForDoc(activeDocTabId)) ||
              !effectiveHasActiveDoc ||
              !activeDocTabId
            }
            onClick={() => void handlePrintPdf()}
            title="Print (Ctrl+P)"
            aria-label="Print"
            className="flex items-center justify-center w-[26px] h-[26px] p-0.5 rounded text-slate-200 hover:bg-slate-800 hover:text-white transition-colors disabled:opacity-40 disabled:hover:bg-transparent shrink-0"
          >
            <Printer className="w-[18px] h-[18px]" />
          </button>
          <div className="h-5 w-px bg-slate-700/80 mx-0.5 shrink-0" aria-hidden="true" />
        </div>

        {/* Middle + Right Tab Strip with Coverable Far-Right HezPDF Branding */}
        <div
          ref={tabStripContainerRef}
          data-tauri-drag-region=""
          onContextMenu={(e) => {
            if (suppressNextTabContextMenuRef.current) {
              e.preventDefault();
              e.stopPropagation();
              suppressNextTabContextMenuRef.current = false;
              return;
            }
            openTabContextMenuAt(e, null, null);
          }}
          className="relative flex items-stretch min-w-0 flex-1 h-full overflow-hidden"
        >
          <div
            aria-hidden="true"
            className="absolute right-1.5 inset-y-0 flex items-center pointer-events-none select-none z-0"
          >
            <span className="text-sm font-bold tracking-tight text-slate-300/90 whitespace-nowrap">
              HezPDF
            </span>
          </div>

          <div
            role="tablist"
            aria-label="Open PDF Documents"
            data-tauri-drag-region=""
            className="relative z-10 flex items-stretch gap-1 min-w-0 flex-1 overflow-x-auto h-full"
          >
            <button
              type="button"
              onClick={() => void handleOpenNewBlankWindow()}
              title="New Blank Window"
              aria-label="New Blank Window"
              className="group h-full pt-[3px] flex items-end w-[26px] shrink-0 cursor-pointer"
            >
              <span className="flex items-center justify-center w-full h-[26px] mb-[3px] p-0.5 bg-slate-900/90 text-slate-300 group-hover:text-white group-hover:bg-slate-800 rounded transition-colors">
                <SquarePlus className="w-[17px] h-[17px]" />
              </span>
            </button>

            {docTabs.map((tab) => {
              const isActive = tab.id === activeDocTabId;
              const tabViewMode: DocumentViewMode = isActive
                ? viewMode
                : tab.viewMode ||
                  (hasBlueprintPageDimensions(tab.pageDimensions) ? 'blueprint' : 'default');
              const isBlueprintTab = tabViewMode === 'blueprint';
              const isFormTab = tabViewMode === 'form';
              const isReadOnlyTab = isActive ? activeIsReadOnly : Boolean(tab.isReadOnly);
              const isDirty = !isReadOnlyTab && Boolean(dirtyTabIds[tab.id]);
              const isOpenElsewhere = Boolean(
                tab.filePath && openElsewherePaths.has(tab.filePath.trim().toLowerCase())
              );
              const openElsewhereTooltip =
                'This PDF is also open in another HezPDF window. Saving here may overwrite changes made there.';
              const tabWidthPx = computedTabWidthsById[tab.id] ?? 240;
              const isMicroTab = tabWidthPx < 44;
              const isCompactTab = tabWidthPx >= 44 && tabWidthPx < 64;
              const showFullElsewhereBadge = isOpenElsewhere && tabWidthPx >= 175;
              const showFullReadOnlyBadge = isReadOnlyTab && tabWidthPx >= 140;
              const isDraggingThis = tabDragVisual?.tabId === tab.id;
              const isDetachingThis = isDraggingThis && Boolean(tabDragVisual?.isDetaching);
              const dragOffsetX = isDraggingThis ? tabDragVisual.offsetX : 0;

              return (
                <div
                  key={tab.id}
                  ref={(el) => {
                    if (el) {
                      tabElementRefs.current[tab.id] = el;
                    } else {
                      delete tabElementRefs.current[tab.id];
                    }
                  }}
                  role="tab"
                  aria-selected={isActive}
                  data-active-tab-mode-trigger={isActive ? 'true' : undefined}
                  data-search-target={isActive ? 'topbar-active-tab' : undefined}
                  style={{
                    width: `${tabWidthPx}px`,
                    transform: isDraggingThis ? `translateX(${dragOffsetX}px)` : undefined,
                  }}
                  onMouseEnter={(e) => scheduleTabHoverIntent(tab.id, e.currentTarget)}
                  onMouseMove={(e) => scheduleTabHoverIntent(tab.id, e.currentTarget)}
                  onMouseLeave={clearTabHoverPreview}
                  onPointerDown={(e) => {
                    clearTabHoverPreview();
                    handleTabPointerDown(e, tab.id);
                  }}
                  onMouseDown={(e) => {
                    clearTabHoverPreview();
                    if (e.button === 1) {
                      e.preventDefault();
                    }
                  }}
                  onAuxClick={(e) => {
                    if (e.button === 1) {
                      e.preventDefault();
                      e.stopPropagation();
                      clearTabHoverPreview();
                      setTabModeMenu(null);
                      setTabContextMenu(null);
                      handleCloseDocTab(tab.id);
                    }
                  }}
                  onContextMenu={(e) => {
                    clearTabHoverPreview();
                    if (suppressNextTabContextMenuRef.current) {
                      e.preventDefault();
                      e.stopPropagation();
                      suppressNextTabContextMenuRef.current = false;
                      return;
                    }
                    openTabContextMenuAt(e, tab.id, tab.filePath ?? null);
                  }}
                  onClick={(e) => {
                    clearTabHoverPreview();
                    if (suppressNextTabClickRef.current) {
                      suppressNextTabClickRef.current = false;
                      return;
                    }
                    setTabContextMenu(null);
                    if (isActive) {
                      const rect = e.currentTarget.getBoundingClientRect();
                      const menuWidth = 256;
                      const left = Math.max(
                        8,
                        Math.min(rect.left, window.innerWidth - menuWidth - 8)
                      );
                      const top = rect.bottom + 4;
                      setTabModeMenu((prev) =>
                        prev && prev.tabId === tab.id ? null : { tabId: tab.id, left, top }
                      );
                    } else {
                      setTabModeMenu(null);
                      handleSwitchDocTab(tab.id);
                    }
                  }}
                  className={`relative group h-full pt-[3px] flex items-end select-none shrink-0 ${
                    isDraggingThis
                      ? isDetachingThis
                        ? 'z-30 cursor-grabbing opacity-45'
                        : 'z-30 cursor-grabbing will-change-transform'
                      : 'cursor-pointer'
                  }`}
                >
                  <div
                    className={`relative flex items-center w-full h-full ${
                      isMicroTab
                        ? 'justify-center px-0.5'
                        : isCompactTab
                        ? 'gap-1 px-1'
                        : 'gap-1.5 pl-2 pr-1.5'
                    } text-xs rounded-t-md ${
                      isDraggingThis
                        ? 'shadow-md ring-1 ring-slate-400/50'
                        : 'transition-colors'
                    } ${
                      isActive
                        ? isBlueprintTab
                          ? isOpenElsewhere
                            ? 'bg-sky-100 text-slate-900 font-semibold border-x border-sky-300 border-t-2 border-t-red-500'
                            : 'bg-sky-100 text-slate-900 font-semibold border-t border-x border-sky-300'
                          : isFormTab
                          ? isOpenElsewhere
                            ? 'bg-indigo-100 text-slate-900 font-semibold border-x border-indigo-300 border-t-2 border-t-red-500'
                            : 'bg-indigo-100 text-slate-900 font-semibold border-t border-x border-indigo-300'
                          : isOpenElsewhere
                          ? 'bg-slate-50 text-slate-900 font-semibold border-x border-slate-300/40 border-t-2 border-t-red-500'
                          : 'bg-slate-50 text-slate-900 font-semibold border-t border-x border-slate-300/40'
                        : isOpenElsewhere
                        ? 'bg-slate-800 text-slate-300 group-hover:bg-slate-700 group-hover:text-white border-x border-slate-700/80 border-t-2 border-t-red-500 border-b border-b-slate-800'
                        : 'bg-slate-800 text-slate-300 group-hover:bg-slate-700 group-hover:text-white border-t border-x border-slate-700/80 border-b border-b-slate-800'
                    }`}
                  >
                  {isMicroTab ? (
                    <>
                      {isOpenElsewhere && (
                        <span
                          title={openElsewhereTooltip}
                          aria-label="Open elsewhere"
                          className="pointer-events-none absolute top-0.5 left-0.5 flex items-center justify-center"
                        >
                          <AlertTriangle
                            className={`w-2.5 h-2.5 ${isActive ? 'text-red-600' : 'text-red-400'}`}
                          />
                        </span>
                      )}
                      {isDirty && (
                        <span
                          title="Unsaved changes"
                          aria-label="Unsaved changes"
                          className={`pointer-events-none absolute top-1 right-1 w-1.5 h-1.5 rounded-full ${
                            isActive ? 'bg-amber-500' : 'bg-amber-400'
                          }`}
                        />
                      )}
                      {isActive ? (
                        <button
                          type="button"
                          data-tab-close-btn="true"
                          aria-label={`Close ${tab.fileName}`}
                          onPointerDown={(e) => e.stopPropagation()}
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            setTabModeMenu(null);
                            setTabContextMenu(null);
                            handleCloseDocTab(tab.id);
                          }}
                          className={`flex items-center justify-center p-0.5 rounded transition-colors shrink-0 ${
                            isBlueprintTab
                              ? 'text-slate-500 hover:text-slate-900 hover:bg-sky-200/80'
                              : isFormTab
                              ? 'text-slate-500 hover:text-slate-900 hover:bg-indigo-200/80'
                              : 'text-slate-400 hover:text-slate-800 hover:bg-slate-200/80'
                          }`}
                        >
                          <X className="w-3 h-3" />
                        </button>
                      ) : tab.isLoading ? (
                        <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin text-blue-400" />
                      ) : (
                        <FileText className="w-3.5 h-3.5 shrink-0 text-slate-400 group-hover:text-slate-200" />
                      )}
                    </>
                  ) : (
                    <>
                      {!isCompactTab &&
                        (tab.isLoading ? (
                          <Loader2
                            className={`w-3.5 h-3.5 shrink-0 animate-spin ${
                              isActive ? 'text-blue-600' : 'text-blue-400'
                            }`}
                          />
                        ) : (
                          <FileText
                            className={`w-3.5 h-3.5 shrink-0 ${
                              isActive
                                ? isBlueprintTab
                                  ? 'text-sky-700'
                                  : isFormTab
                                  ? 'text-indigo-700'
                                  : 'text-blue-600'
                                : 'text-slate-400 group-hover:text-slate-300'
                            }`}
                          />
                        ))}
                      {isDirty && (
                        <span
                          title="Unsaved changes"
                          aria-label="Unsaved changes"
                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                            isActive ? 'bg-amber-500' : 'bg-amber-400'
                          }`}
                        />
                      )}
                      <span className="truncate flex-1 min-w-0 text-left">{tab.fileName}</span>
                      {showFullElsewhereBadge ? (
                        <span
                          title={openElsewhereTooltip}
                          aria-label="Open elsewhere"
                          className={`inline-flex items-center gap-0.5 px-1 py-0 rounded text-[9px] font-semibold leading-[14px] whitespace-nowrap shrink-0 border ${
                            isActive
                              ? 'bg-red-50 text-red-700 border-red-300'
                              : 'bg-red-950/75 text-red-300 border-red-500/50'
                          }`}
                        >
                          <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                          <span>Open elsewhere</span>
                        </span>
                      ) : isOpenElsewhere ? (
                        <span
                          title={openElsewhereTooltip}
                          aria-label="Open elsewhere"
                          className="inline-flex items-center justify-center shrink-0"
                        >
                          <AlertTriangle
                            className={`w-3 h-3 shrink-0 ${
                              isActive ? 'text-red-600' : 'text-red-400'
                            }`}
                          />
                        </span>
                      ) : null}
                      {showFullReadOnlyBadge ? (
                        <span
                          title="Read-Only tab — ribbon hidden; hover top-left for Hand / Text / Annot tools"
                          aria-label="Read-Only"
                          className={`inline-flex items-center gap-0.5 px-1 py-0 rounded text-[9px] font-semibold leading-[14px] whitespace-nowrap shrink-0 border ${
                            isActive
                              ? 'bg-slate-200/80 text-slate-700 border-slate-300'
                              : 'bg-slate-700/80 text-slate-300 border-slate-600'
                          }`}
                        >
                          <Lock className="w-2.5 h-2.5 shrink-0" />
                          <span>Read-Only</span>
                        </span>
                      ) : isReadOnlyTab && !isCompactTab ? (
                        <span
                          title="Read-Only tab"
                          aria-label="Read-Only"
                          className="inline-flex items-center justify-center shrink-0"
                        >
                          <Lock
                            className={`w-3 h-3 shrink-0 ${
                              isActive ? 'text-slate-500' : 'text-slate-400'
                            }`}
                          />
                        </span>
                      ) : null}
                      {isActive && isBlueprintTab && !isCompactTab && (
                        <span
                          title="Blueprint Mode active"
                          className="px-1 py-0 rounded bg-sky-200/90 text-sky-800 text-[9px] font-bold tracking-wide leading-[14px] shrink-0"
                        >
                          BP
                        </span>
                      )}
                      {isActive && isFormTab && !isCompactTab && (
                        <span
                          title="Form Mode active"
                          className="px-1 py-0 rounded bg-indigo-200/90 text-indigo-800 text-[9px] font-bold tracking-wide leading-[14px] shrink-0"
                        >
                          FORM
                        </span>
                      )}
                      <button
                        type="button"
                        data-tab-close-btn="true"
                        aria-label={`Close ${tab.fileName}`}
                        onPointerDown={(e) => e.stopPropagation()}
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          setTabModeMenu(null);
                          setTabContextMenu(null);
                          handleCloseDocTab(tab.id);
                        }}
                        className={`p-0.5 rounded transition-colors shrink-0 ${
                          isActive
                            ? isBlueprintTab
                              ? 'text-slate-500 hover:text-slate-900 hover:bg-sky-200/80'
                              : isFormTab
                              ? 'text-slate-500 hover:text-slate-900 hover:bg-indigo-200/80'
                              : 'text-slate-400 hover:text-slate-800 hover:bg-slate-200/80'
                            : 'text-slate-400 hover:text-white hover:bg-slate-600'
                        }`}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </>
                  )}
                  </div>
                </div>
              );
            })}

            <OverlayPortal id="active-tab-mode-menu" open={Boolean(tabModeMenu)}>
              {({ zIndex }) =>
                tabModeMenu ? (
                    <div
                      ref={tabModeMenuRef}
                      role="menu"
                      aria-label="Document View Mode"
                      style={{
                        position: 'fixed',
                        left: tabModeMenu.left,
                        top: tabModeMenu.top,
                        zIndex,
                      }}
                      className="w-64 bg-white border border-slate-200 rounded-lg shadow-xl py-1 text-left select-none"
                    >
                      <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                        Tab View Mode
                      </div>
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={viewMode === 'default'}
                        onClick={() => handleSelectTabViewMode('default')}
                        className={`w-full flex items-start gap-2 px-2.5 py-1.5 text-left transition-colors ${
                          viewMode === 'default'
                            ? 'bg-slate-100 text-slate-900'
                            : 'text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <span className="w-3.5 h-3.5 mt-0.5 flex items-center justify-center shrink-0 text-blue-600">
                          {viewMode === 'default' && <Check className="w-3.5 h-3.5" />}
                        </span>
                        <span className="min-w-0">
                          <span className="block text-xs font-semibold text-slate-900">
                            Default Mode
                          </span>
                          <span className="block text-[11px] text-slate-500 leading-snug">
                            Standard documents, forms &amp; scans
                          </span>
                        </span>
                      </button>
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={viewMode === 'blueprint'}
                        onClick={() => handleSelectTabViewMode('blueprint')}
                        className={`w-full flex items-start gap-2 px-2.5 py-1.5 text-left transition-colors ${
                          viewMode === 'blueprint'
                            ? 'bg-sky-50 text-slate-900'
                            : 'text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <span className="w-3.5 h-3.5 mt-0.5 flex items-center justify-center shrink-0 text-sky-700">
                          {viewMode === 'blueprint' && <Check className="w-3.5 h-3.5" />}
                        </span>
                        <span className="min-w-0">
                          <span className="block text-xs font-semibold text-slate-900">
                            Blueprint Mode
                          </span>
                          <span className="block text-[11px] text-slate-500 leading-snug">
                            Large-format CAD drawings &amp; takeoff layout
                          </span>
                        </span>
                      </button>
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={viewMode === 'form'}
                        disabled={activeIsReadOnly}
                        onClick={() => {
                          if (activeIsReadOnly) return;
                          handleSelectTabViewMode('form');
                        }}
                        className={`w-full flex items-start gap-2 px-2.5 py-1.5 text-left transition-colors ${
                          activeIsReadOnly
                            ? 'opacity-45 cursor-not-allowed text-slate-400'
                            : viewMode === 'form'
                            ? 'bg-indigo-50 text-slate-900'
                            : 'text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <span className="w-3.5 h-3.5 mt-0.5 flex items-center justify-center shrink-0 text-indigo-700">
                          {viewMode === 'form' && <Check className="w-3.5 h-3.5" />}
                        </span>
                        <span className="min-w-0">
                          <span className="block text-xs font-semibold text-slate-900">
                            Form Mode
                          </span>
                          <span className="block text-[11px] text-slate-500 leading-snug">
                            {activeIsReadOnly
                              ? 'Unavailable while Read-Only is enabled'
                              : 'Create, move & configure interactive form fields'}
                          </span>
                        </span>
                      </button>

                      <div className="my-1 border-t border-slate-100" />
                      <div className="px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                        Editing Lock
                      </div>

                      {activeIsDuplicateReadOnlyClone && editableSiblingTabIdForActive ? (
                        <div className="px-2.5 py-1.5 space-y-1.5">
                          <div className="flex items-start gap-2 text-slate-700">
                            <span className="w-3.5 h-3.5 mt-0.5 flex items-center justify-center shrink-0 text-slate-500">
                              <Lock className="w-3.5 h-3.5" />
                            </span>
                            <span className="min-w-0">
                              <span className="block text-xs font-semibold text-slate-900">
                                Read-Only (Locked)
                              </span>
                              <span className="block text-[11px] text-slate-500 leading-snug">
                                Already open for editing in another tab so both cannot overwrite the same file.
                              </span>
                            </span>
                          </div>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setTabModeMenu(null);
                              handleSwitchToEditableSiblingTab?.();
                            }}
                            className="w-full px-2 py-1.5 rounded text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 transition-colors text-center"
                          >
                            Switch to editable tab
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          role="menuitemcheckbox"
                          aria-checked={activeIsReadOnly}
                          onClick={() => {
                            setTabModeMenu(null);
                            handleToggleActiveTabReadOnly?.();
                          }}
                          className={`w-full flex items-start gap-2 px-2.5 py-1.5 text-left transition-colors ${
                            activeIsReadOnly
                              ? 'bg-slate-100 text-slate-900'
                              : 'text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <span className="w-3.5 h-3.5 mt-0.5 flex items-center justify-center shrink-0 text-slate-700">
                            {activeIsReadOnly ? (
                              <Check className="w-3.5 h-3.5 text-blue-600" />
                            ) : (
                              <Lock className="w-3.5 h-3.5 text-slate-400" />
                            )}
                          </span>
                          <span className="min-w-0">
                            <span className="block text-xs font-semibold text-slate-900">
                              Read-Only
                            </span>
                            <span className="block text-[11px] text-slate-500 leading-snug">
                              Locks edits and hides the ribbon (hover top-left for tools)
                            </span>
                          </span>
                        </button>
                      )}
                    </div>
                  ) : null
              }
            </OverlayPortal>

            <OverlayPortal id="tab-desktop-context-menu" open={Boolean(tabContextMenu)}>
              {({ zIndex }) =>
                tabContextMenu ? (() => {
                  const desktopReveal = getDesktopBridge()?.revealInExplorer;
                  const targetTabId = tabContextMenu.tabId;
                  const targetTab = targetTabId
                    ? docTabs.find((t) => t.id === targetTabId)
                    : undefined;
                  const canDuplicateReadOnly = Boolean(
                    targetTab && isTabBacked(targetTab) && !targetTab.isLoading
                  );
                  const revealPath = targetTabId ? tabContextMenu.filePath : null;
                  const canCloseAll = !(docTabs.length <= 1 && !isTabBacked(docTabs[0]));
                  const canCloseOthers = Boolean(targetTabId) && docTabs.length > 1;
                  const anchorIdx = targetTabId
                    ? docTabs.findIndex((t) => t.id === targetTabId)
                    : -1;
                  const hasTabsToRight =
                    Boolean(targetTabId) && anchorIdx !== -1 && anchorIdx < docTabs.length - 1;
                  const canReopenClosed = reopenableClosedTabs.length > 0;
                  return (
                    <div
                      ref={tabContextMenuRef}
                      role="menu"
                      aria-label="Tab Actions"
                      style={{
                        position: 'fixed',
                        left: tabContextMenu.left,
                        top: tabContextMenu.top,
                        zIndex,
                      }}
                      className="w-56 bg-white border border-slate-200 rounded-lg shadow-xl py-1 text-left select-none"
                    >
                      {targetTabId && handleDuplicateTabReadOnly && (
                        <>
                          <button
                            type="button"
                            role="menuitem"
                            disabled={!canDuplicateReadOnly}
                            onClick={() => {
                              if (!canDuplicateReadOnly) return;
                              setTabContextMenu(null);
                              setTabModeMenu(null);
                              handleDuplicateTabReadOnly(targetTabId);
                            }}
                            className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-slate-700"
                          >
                            <Copy className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                            <span>Duplicate tab (Read-Only)</span>
                          </button>
                          <div className="my-1 border-t border-slate-100" />
                        </>
                      )}
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setTabContextMenu(null);
                          void handleOpenNewBlankWindow();
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors"
                      >
                        <SquarePlus className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        <span>New Blank Window</span>
                      </button>
                      <div className="my-1 border-t border-slate-100" />
                      <button
                        type="button"
                        role="menuitem"
                        disabled={!canReopenClosed}
                        onClick={() => {
                          if (!canReopenClosed) return;
                          const latest = reopenableClosedTabs[0];
                          setTabContextMenu(null);
                          setTabModeMenu(null);
                          void handleReopenClosedTab(latest);
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-slate-700"
                      >
                        <RotateCcw className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        <span>Reopen Closed Tab</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={closedWindowCount <= 0}
                        onClick={() => {
                          if (closedWindowCount <= 0) return;
                          setTabContextMenu(null);
                          setTabModeMenu(null);
                          void getDesktopBridge()?.restoreLastClosedWindow?.();
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-slate-700"
                      >
                        <RotateCcw className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        <span>Restore Closed Window</span>
                      </button>
                      <div className="mt-0.5 mb-1">
                        <div className="px-2.5 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                          Previous Tabs
                        </div>
                        {reopenableClosedTabs.length === 0 ? (
                          <div className="px-2.5 py-1 text-[11px] text-slate-400 italic">
                            No closed tabs
                          </div>
                        ) : (
                          <div className="max-h-[180px] overflow-y-auto px-1 space-y-0.5">
                            {reopenableClosedTabs.map((entry) => (
                              <button
                                key={entry.key}
                                type="button"
                                role="menuitem"
                                title={
                                  entry.filePath
                                    ? `${entry.fileName}\n${entry.filePath}`
                                    : entry.fileName
                                }
                                onClick={() => {
                                  setTabContextMenu(null);
                                  setTabModeMenu(null);
                                  void handleReopenClosedTab(entry);
                                }}
                                className="w-full flex items-center gap-2 px-1.5 py-1 rounded text-left text-xs text-slate-700 hover:bg-slate-100 hover:text-slate-950 transition-colors"
                              >
                                <FileText className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                <span className="truncate">{entry.fileName}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="my-1 border-t border-slate-100" />
                      <button
                        type="button"
                        role="menuitem"
                        disabled={!canCloseAll}
                        onClick={() => {
                          if (!canCloseAll) return;
                          setTabContextMenu(null);
                          setTabModeMenu(null);
                          handleCloseAllTabs();
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-slate-700"
                      >
                        <X className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        <span>Close all tabs</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={!canCloseOthers}
                        onClick={() => {
                          if (!canCloseOthers || !targetTabId) return;
                          setTabContextMenu(null);
                          setTabModeMenu(null);
                          handleCloseOtherTabs(targetTabId);
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-slate-700"
                      >
                        <X className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        <span>Close other tabs</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={!hasTabsToRight}
                        onClick={() => {
                          if (!hasTabsToRight || !targetTabId) return;
                          setTabContextMenu(null);
                          setTabModeMenu(null);
                          handleCloseTabsToRight(targetTabId);
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-slate-700"
                      >
                        <X className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        <span>Close tabs to the right</span>
                      </button>
                      {desktopReveal && revealPath && (
                        <>
                          <div className="my-1 border-t border-slate-100" />
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setTabContextMenu(null);
                              void desktopReveal(revealPath);
                            }}
                            className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors"
                          >
                            <FolderOpen className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                            <span>Reveal in Folder</span>
                          </button>
                        </>
                      )}
                    </div>
                  );
                })() : null
              }
            </OverlayPortal>

            {showNewTabButton && (
              <button
                type="button"
                onClick={handleCreateEmptyTab}
                title="New Tab"
                aria-label="New Tab"
                className="group h-full pt-[3px] flex items-end w-[26px] shrink-0 cursor-pointer"
              >
                <span className="flex items-center justify-center w-full h-[26px] mb-[3px] p-0.5 bg-slate-900 text-slate-300 group-hover:text-white group-hover:bg-slate-800 rounded transition-colors">
                  <Plus className="w-4 h-4" />
                </span>
              </button>
            )}

            {/* Open dark drag-space filler to the right of the last tab / + button */}
            <div
              data-tauri-drag-region=""
              data-hezpdf-empty-tabstrip="true"
              aria-hidden="true"
              className="flex-1 min-w-0 -ml-1 h-full"
            />
          </div>

          {/* Guaranteed minimum right-edge drag buffer so the window stays grabbable even with many tabs */}
          <div
            data-tauri-drag-region=""
            data-hezpdf-empty-tabstrip="true"
            aria-hidden="true"
            className="relative z-10 w-[40px] shrink-0 h-full"
          />
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <input
            ref={openFileInputRef}
            type="file"
            multiple
            accept="application/pdf,.pdf,.hez"
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                void handleOpenFiles(e.target.files, 'import');
              }
              e.target.value = '';
            }}
          />
          <input
            ref={insertFileInputRef}
            type="file"
            multiple
            accept="application/pdf,.pdf"
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                void handleInsertFilesAtPlacement(e.target.files, pendingInsertPlacement);
              }
              e.target.value = '';
            }}
          />
          {generalSettings.showExportButton && (
            <button
              type="button"
              disabled={
                isBusy ||
                Boolean(activeDocTabId && deskewJobsByTab[activeDocTabId]) ||
                !effectiveHasActiveDoc ||
                !activeDocTabId
              }
              onClick={() => void handleExportPdf()}
              title="Export PDF"
              className="flex items-center gap-1 px-2.5 py-1 text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white rounded transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Download className="w-4 h-4" />
              <span>Export PDF</span>
            </button>
          )}
        </div>
      </header>

      <OverlayPortal id="unsaved-close-confirm-modal" open={closeConfirmModalOpen}>
        {({ zIndex, bringToFront }) => {
          const pendingDirtySet = new Set(pendingCloseAction?.dirtyTabIds ?? []);
          const unsavedTabs = docTabs.filter(
            (t) => pendingDirtySet.has(t.id) && isTabBacked(t)
          );
          const isTabClosePrompt = pendingCloseAction?.kind === 'tabs';
          return (
            <div
              ref={closeConfirmPanelRef}
              role="dialog"
              aria-modal="false"
              aria-labelledby="unsaved-close-modal-title"
              data-overlay-floating="true"
              onPointerDownCapture={bringToFront}
              style={{ ...closeConfirmPositionStyle, zIndex }}
              className="fixed pointer-events-auto bg-white border border-slate-200/90 rounded-xl shadow-2xl ring-1 ring-slate-900/15 overflow-hidden flex flex-col"
            >
              <div
                onPointerDown={handleCloseConfirmHeaderPointerDown}
                className="shrink-0 flex items-center justify-between px-4 py-3 border-b border-slate-200 bg-slate-50/80 cursor-grab active:cursor-grabbing select-none"
              >
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
                  <h2
                    id="unsaved-close-modal-title"
                    className="text-sm font-semibold text-slate-900"
                  >
                    Unsaved Changes
                  </h2>
                </div>
                <button
                  type="button"
                  disabled={closeConfirmSaving}
                  onClick={handleConfirmCloseCancel}
                  aria-label="Cancel"
                  className="p-1 text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 rounded transition-colors disabled:opacity-40"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

                <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3.5 space-y-3">
                  <p className="text-xs text-slate-700 leading-relaxed">
                    {isTabClosePrompt
                      ? unsavedTabs.length === 1
                        ? `"${unsavedTabs[0]?.fileName || 'This document'}" has unsaved changes. Do you want to save before closing this tab?`
                        : `${unsavedTabs.length} tabs have unsaved changes. Do you want to save before closing them?`
                      : unsavedTabs.length === 1
                      ? '1 open document has unsaved changes. Do you want to save before closing this window?'
                      : `${unsavedTabs.length} open documents have unsaved changes. Do you want to save before closing this window?`}
                  </p>
                  {unsavedTabs.length > 0 && (
                    <ul className="max-h-40 overflow-y-auto rounded-md border border-slate-200 bg-slate-50/70 divide-y divide-slate-200/70">
                      {unsavedTabs.map((tab) => (
                        <li
                          key={tab.id}
                          className="flex items-center gap-2 px-2.5 py-1.5 text-xs text-slate-800"
                          title={tab.filePath ? `${tab.fileName}\n${tab.filePath}` : tab.fileName}
                        >
                          <FileText className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span className="truncate font-medium">{tab.fileName}</span>
                          {!tab.filePath && (
                            <span className="ml-auto text-[10px] text-slate-400 shrink-0">
                              Save As
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="shrink-0 flex items-center justify-end gap-2 px-4 py-3 border-t border-slate-200 bg-slate-50/60">
                  <button
                    type="button"
                    disabled={closeConfirmSaving}
                    onClick={handleConfirmCloseCancel}
                    className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={closeConfirmSaving}
                    onClick={handleConfirmCloseDontSave}
                    className="px-3 py-1.5 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-md shadow-xs transition-colors disabled:opacity-50"
                  >
                    Don&apos;t Save
                  </button>
                  <button
                    type="button"
                    disabled={closeConfirmSaving}
                    onClick={() => void handleConfirmCloseSaveAll()}
                    className="px-3.5 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md shadow-xs transition-colors disabled:opacity-50"
                  >
                    {closeConfirmSaving ? 'Saving...' : 'Save'}
                  </button>
                </div>
                <UiSnapTouchSeams touchingEdges={closeConfirmTouchingEdges} />
                <ModalResizeHandles
                  onResizePointerDown={handleCloseConfirmResizePointerDown}
                  onDoubleClickReset={resetCloseConfirmSize}
                  label="Resize Unsaved Changes dialog"
                />
            </div>
          );
        }}
      </OverlayPortal>

      {/* Frosted Viewport Cue below the tab strip while detaching a tab */}
      <OverlayPortal id="tab-detach-viewport-cue" open={Boolean(tabDragVisual?.isDetaching)}>
        {() => (
          <div
            style={{ zIndex: OVERLAY_TIER_Z.TOAST + 100 }}
            className="fixed inset-x-0 top-[32px] bottom-0 bg-white/75 backdrop-blur-[2px] flex items-center justify-center pointer-events-none select-none"
          >
            <div className="px-5 py-3.5 rounded-xl bg-white/95 border border-slate-200/90 shadow-lg ring-1 ring-slate-900/5 text-center space-y-1">
              <div className="text-sm font-semibold text-slate-800">
                Release anywhere to open in a new window
              </div>
              <div className="text-xs text-slate-500">
                Drag back to tab bar to cancel
              </div>
            </div>
          </div>
        )}
      </OverlayPortal>

      {/* Drop-to-Detach Mini HezPDF Window Preview Pill (web/browser fallback only) */}
      <OverlayPortal
        id="tab-detach-preview-pill"
        open={Boolean(tabDetachPreview) && !getDesktopBridge()?.showTabDetachGhost}
      >
        {() => {
          if (!tabDetachPreview || getDesktopBridge()?.showTabDetachGhost) return null;
          const cardWidth = 240;
          const cardHeight = 84;
          const left = Math.max(
            8,
            Math.min(tabDetachPreview.x + 14, window.innerWidth - cardWidth - 8)
          );
          const top = Math.max(
            8,
            Math.min(tabDetachPreview.y + 14, window.innerHeight - cardHeight - 8)
          );
          return (
            <div
              style={{
                left: `${left}px`,
                top: `${top}px`,
                zIndex: OVERLAY_TIER_Z.TOAST + 120,
              }}
              className="fixed w-[240px] rounded-lg overflow-hidden border border-slate-700/60 bg-white shadow-2xl pointer-events-none select-none"
            >
              {/* Miniature dark slate HezPDF titlebar */}
              <div className="h-6 px-2 bg-slate-900 flex items-center justify-between gap-2">
                <div className="mt-1 h-5 max-w-[162px] px-2 rounded-t bg-slate-50 text-slate-900 flex items-center gap-1 min-w-0">
                  <FileText className="w-2.5 h-2.5 text-blue-600 shrink-0" />
                  <span className="text-[10px] font-semibold truncate">
                    {tabDetachPreview.fileName}
                  </span>
                </div>
                <div className="flex items-center gap-1 shrink-0" aria-hidden="true">
                  <span className="w-1.5 h-1.5 rounded-full bg-slate-500/80" />
                  <span className="w-1.5 h-1.5 rounded-full bg-slate-500/80" />
                  <span className="w-1.5 h-1.5 rounded-full bg-slate-400/90" />
                </div>
              </div>
              {/* Crisp light preview body */}
              <div className="px-2.5 py-2 bg-white space-y-1">
                <div className="text-[11px] font-semibold text-slate-800 truncate">
                  {tabDetachPreview.fileName}
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-blue-600 truncate">
                    Release to open in new window
                  </span>
                  <span className="text-[9px] text-slate-400 shrink-0">Esc to cancel</span>
                </div>
              </div>
            </div>
          );
        }}
      </OverlayPortal>

      {/* Tab Hover Preview Popover (non-blocking, 250ms quiet-mouse hover intent) */}
      <OverlayPortal
        id="tab-hover-preview-popover"
        open={Boolean(hoveredTabPreview) && !tabDragVisual && !tabModeMenu && !tabContextMenu}
      >
        {() => {
          if (!hoveredTabPreview) return null;
          // Consume tick so popover refreshes immediately when async preview renders complete
          void previewStoreTick;

          const tab = docTabs.find((t) => t.id === hoveredTabPreview.tabId);
          if (!tab) return null;

          const isActive = tab.id === activeDocTabId;
          const tabViewMode = isActive ? viewMode : tab.viewMode || 'default';
          const isBlueprintTab = tabViewMode === 'blueprint';
          const isFormTab = tabViewMode === 'form';
          const isReadOnlyTab = isActive ? activeIsReadOnly : Boolean(tab.isReadOnly);
          const isDirty = !isReadOnlyTab && Boolean(dirtyTabIds[tab.id]);
          const isOpenElsewhere = Boolean(
            tab.filePath && openElsewherePaths.has(tab.filePath.trim().toLowerCase())
          );
          const modeLabel = isBlueprintTab
            ? 'Blueprint Mode'
            : isFormTab
            ? 'Form Mode'
            : 'Default Mode';

          const isDocTab = Boolean(
            tab.pdfBytes ||
              tab.filePath ||
              (tab.numPages ?? 0) > 0 ||
              (isActive && hasActiveDoc)
          );
          const tabCurrentPage = Math.max(
            1,
            isActive ? activeCurrentPage ?? tab.currentPage ?? 1 : tab.currentPage || 1
          );
          const tabRev = getTabPreviewRevision ? getTabPreviewRevision(tab.id) : 1;
          const cached = isDocTab ? getTabPreviewEntry(tab.id, tabRev) : null;
          const liveActiveMetrics =
            isActive && isDocTab ? getActiveViewportMetrics?.() ?? null : null;
          const previewAspect = getPreviewAspectRatio ? getPreviewAspectRatio() : 1.5;

          const folderInfo = formatFriendlyParentFolder(tab.filePath);

          type PreviewCardSpec = {
            key: string;
            label: string;
            image: { url: string; width: number; height: number } | null;
          };

          const previewCards: PreviewCardSpec[] = [];

          if (isDocTab && !tab.isLoading) {
            const omitPage1OnActive =
              isActive &&
              tabCurrentPage === 1 &&
              isViewportRedundantWithTopSlice(liveActiveMetrics);

            // Card 1: Page 1 top slice
            if (!omitPage1OnActive) {
              const page1Img = cached?.page1Top ?? null;
              const page1Unavailable = isTabPagePreviewUnavailable(tab.id, tabRev, 'page1Top', 1);
              if (page1Img || !page1Unavailable) {
                previewCards.push({
                  key: 'page1',
                  label: 'Page 1',
                  image: page1Img,
                });
              }
            }

            // Card 2: Current page top slice (skipped when currentPage === 1)
            if (tabCurrentPage > 1) {
              const curImg =
                cached?.currentPageTop && cached.currentPageTop.pageNumber === tabCurrentPage
                  ? cached.currentPageTop
                  : null;
              const curUnavailable = isTabPagePreviewUnavailable(
                tab.id,
                tabRev,
                'currentPageTop',
                tabCurrentPage
              );
              if (curImg || !curUnavailable) {
                previewCards.push({
                  key: `page-${tabCurrentPage}`,
                  label: `Page ${tabCurrentPage}`,
                  image: curImg,
                });
              }
            }

            // Card 3: Viewport snapshot (never on active tab; skipped when redundant with top slice)
            if (
              !isActive &&
              cached?.viewportSnapshot &&
              !isViewportRedundantWithTopSlice(cached.viewportSnapshot.metrics)
            ) {
              previewCards.push({
                key: 'last-view',
                label: 'Last view',
                image: cached.viewportSnapshot,
              });
            }
          }

          const cardCount = previewCards.length;
          const popoverWidth = 264;
          const popoverTop = isActive
            ? hoveredTabPreview.anchorBottom + 4
            : hoveredTabPreview.anchorBottom + 6;
          const hoveredTabCenterX =
            hoveredTabPreview.anchorLeft + hoveredTabPreview.anchorWidth / 2;
          const idealLeft = hoveredTabCenterX - popoverWidth / 2;
          const left = Math.max(
            8,
            Math.min(idealLeft, window.innerWidth - popoverWidth - 8)
          );

          const hasStatusMetaRow = isReadOnlyTab || isDirty;
          const estimatedHeaderHeight =
            (isActive ? 20 : 0) + // docked pill height
            22 + // padding + outer gaps
            44 + // filename + folder
            (hasStatusMetaRow ? 22 : 0) +
            (isOpenElsewhere ? 48 : 0);
          const availablePreviewTotalH = Math.max(
            96,
            window.innerHeight -
              popoverTop -
              12 -
              estimatedHeaderHeight -
              Math.max(0, cardCount - 1) * 6
          );
          const maxCardHeight =
            cardCount > 0 ? Math.max(72, Math.floor(availablePreviewTotalH / cardCount)) : 160;

          return (
            <div
              role="tooltip"
              style={{
                left: `${Math.round(left)}px`,
                top: `${Math.round(popoverTop)}px`,
                width: `${popoverWidth}px`,
                zIndex: OVERLAY_TIER_Z.TOAST + 90,
              }}
              className="fixed flex flex-col items-start overflow-visible pointer-events-none select-none"
            >
              {/* Docked active-tab pill sharing a single 1px border seam with the card */}
              {isActive && (
                <ActiveTabModeTipPill
                  modeLabel={modeLabel}
                  hoveredTabCenterX={hoveredTabCenterX}
                  cardLeft={left}
                  cardWidth={popoverWidth}
                />
              )}

              {/* Clean rounded main preview card (no pointer arrow) */}
              <div className="relative z-0 w-full rounded-xl border border-slate-300 bg-white shadow-xl ring-1 ring-slate-900/6 p-2.5 space-y-1.5 overflow-hidden">
                {/* Header: Bold filename + compact friendly parent folder */}
                <div className="space-y-0.5 min-w-0">
                  <div className="text-[12.5px] font-semibold text-slate-900 leading-snug break-words line-clamp-2">
                    {tab.fileName}
                  </div>
                  <div className="flex items-center gap-1 text-[11px] text-slate-500 min-w-0">
                    {folderInfo.crumbs.length > 0 ? (
                      <>
                        <FolderOpen className="w-3 h-3 text-slate-400 shrink-0" />
                        <span className="truncate">
                          {folderInfo.crumbs.map((crumb, idx) => (
                            <React.Fragment key={`${crumb}-${idx}`}>
                              {idx > 0 && <span className="mx-1 text-slate-300">&rsaquo;</span>}
                              <span>{crumb}</span>
                            </React.Fragment>
                          ))}
                        </span>
                      </>
                    ) : (
                      <span className="italic text-slate-400 truncate">{folderInfo.label}</span>
                    )}
                  </div>
                </div>

                {/* Non-mode warning / status badges */}
                {hasStatusMetaRow && (
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-600">
                    {isReadOnlyTab && (
                      <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200/80 text-[10px] font-medium text-amber-800">
                        <Lock className="w-2.5 h-2.5 shrink-0" />
                        Read-Only
                      </span>
                    )}

                    {isDirty && (
                      <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-amber-700">
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />
                        Unsaved
                      </span>
                    )}
                  </div>
                )}

                {isOpenElsewhere && (
                  <div className="flex items-start gap-1.5 px-2 py-1.5 rounded-md bg-red-50 border border-red-200/80 text-[10.5px] text-red-700 leading-snug">
                    <AlertTriangle className="w-3.5 h-3.5 text-red-500 shrink-0 mt-0.5" />
                    <span>
                      This PDF is also open in another HezPDF window. Saving here may overwrite
                      changes made there.
                    </span>
                  </div>
                )}

                {/* Vertical Preview Stack (0 to 3 cards, auto-collapsed when empty) */}
                {cardCount > 0 && (
                  <div className="pt-0.5 flex flex-col gap-1.5">
                    {previewCards.map((card) => (
                      <div
                        key={card.key}
                        className="relative w-full rounded-md border border-slate-200/90 bg-slate-100 overflow-hidden shadow-2xs flex items-center justify-center"
                        style={{
                          aspectRatio: card.image
                            ? `${card.image.width} / ${card.image.height}`
                            : `${previewAspect.toFixed(3)}`,
                          maxHeight: `${maxCardHeight}px`,
                        }}
                      >
                        <span className="absolute top-1 left-1 z-10 pointer-events-none px-1.5 py-0.5 rounded-full text-[10px] font-medium leading-none tabular-nums bg-slate-900/75 text-white backdrop-blur-[2px] shadow-xs">
                          {card.label}
                        </span>
                        {card.image ? (
                          <img
                            data-pdf-paper="true"
                            src={card.image.url}
                            alt={`${tab.fileName} — ${card.label}`}
                            draggable={false}
                            className="w-full h-full object-contain bg-white block"
                          />
                        ) : (
                          <div className="w-full h-full bg-gradient-to-br from-slate-100 via-slate-50 to-slate-100 animate-pulse flex flex-col justify-center gap-1.5 px-3 py-2">
                            <div className="h-1.5 w-3/4 rounded bg-slate-200/90" />
                            <div className="h-1.5 w-1/2 rounded bg-slate-200/70" />
                            <div className="h-1.5 w-2/3 rounded bg-slate-200/60" />
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          );
        }}
      </OverlayPortal>
    </>
  );
}
