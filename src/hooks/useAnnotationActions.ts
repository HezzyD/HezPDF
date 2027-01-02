import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  AlignOperation,
  AnnotationStyle,
  AnnotationType,
  ClipboardPayload,
  DetachedSourceRestoreInfo,
  DocumentViewMode,
  FlatParagraphMetadataUndoPayload,
  FormFieldConfig,
  ImportedPageGroup,
  LayerDirection,
  OcrPageState,
  OcrResultBlock,
  PageDimension,
  PageQueue,
  PdfAnnotation,
  PdfDocumentTab,
  PendingCursorPaste,
  PersistedFlatJoinedParagraph,
  RibbonTab,
  RichTextRun,
  RichTextSelectionRange,
  SearchMatch,
  StructuralCacheOp,
  StructuralUndoPayload,
  StyleOverrideKey,
  TextCaseMode,
  TextListType,
  TextSelectCopyFormat,
  ToolCapLinkSettingsMap,
  ToolId,
  ToolPresetsMap,
  ToolSnapSettingsMap,
  ToolStyleMap,
  UndoHistoryEntry,
  VectorLineSnapTarget,
  isFlatParagraphMetadataUndoPayload,
  isStructuralUndoPayload,
} from '../types/pdf';
import { getOcrGeometryEngine } from '../utils/ocrEngine';
import {
  extractNormalizedTextLayerSelection,
  writeCleanClipboardPayload,
} from '../utils/ocrTextLayout';
import { expandCapPatchWithLink, getCapLinkSettingsForTool } from '../utils/lineCaps';
import { saveNudgeStepPt } from '../utils/settingsPersistence';
import { buildStyledSelectionHtml } from '../utils/columnSelect';
import { recomputeFormCalculations } from '../utils/formFieldFormatters';
import {
  computeDropdownAutoWidthPt,
  shouldRecomputeDropdownAutoWidthOnPatch,
  shouldRecomputeDropdownAutoWidthOnStyleKeys,
} from '../utils/formFieldLayout';
import {
  DEFAULT_STYLE,
  alignAnnotations,
  applyTextCase,
  doesAnnotationMatchPreset,
  filterStylePatchForType,
  formatAnnotationBehindLabel,
  formatToolOrTypeLabel,
  getPresetsForTool,
  isFormFieldType,
  isTextCapableToolOrType,
  toExcelSafeMappingName,
} from '../utils/styleCapabilities';
import {
  applyTextboxAutoGrow,
  applyTextboxChromeDeltaAfterStyleChange,
  isTextboxChromeOnlyStyleChange,
  shouldStyleChangeTriggerTextboxAutoGrow,
} from '../utils/textboxLayout';
import {
  applyTypewriterLayoutAfterStyleChange,
  applyTypewriterTextLayout,
  getTypewriterScaledOuterHeightPt,
  measureTypewriterNaturalOuterWidthPt,
  resolveTypewriterLocalSizePt,
} from '../utils/typewriterLayout';
import { invalidateDocSnapTargets } from '../utils/snapTargetQueue';
import { pageRenderCache } from '../utils/pageRenderCache';
import {
  deleteUndoBlob,
  deleteUndoBlobs,
  getUndoBlob,
  isRustUndoSnapshot,
  makeUndoBlobKey,
  markRustUndoSnapshot,
  putUndoBlob,
} from '../utils/undoBlobStore';
import { reorderAnnotations } from '../utils/pdfOperations';
import { normalizeImportedPageGroups } from '../utils/pageGroups';
import {
  applyStylePatchToRuns,
  applyTextCaseToRuns,
  extractRangeStyle,
  extractRangeStyleWithMeta,
  formatSanitizationToast,
  getAnnotationRuns,
  sanitizeTextForWinAnsiDetailed,
  splitStylePatchByScope,
  toggleListFormattingOnRuns,
} from '../utils/richText';
import { isCreationToolId } from '../components/RibbonToolbar';
import { sanitizePageQueues } from '../utils/pageQueues';
import { clearBlueprintSheetMetaCache } from '../utils/blueprintSheetIndex';
import { clearPageDataHubRevision, getPageUniversalData } from '../utils/pageDataHub';
import { clearFlatPageInspectionCache } from '../components/FlatPdfEditOverlay';
import { loadImageElement } from '../utils/signatureCleanup';
import {
  cloneAnnotationDeep,
  cloneImportedPageGroupsSnapshot,
  clonePageQueuesSnapshot,
  collectDetachedRestoreTransferPaths,
  collectStructuralBlobKeys,
  findAffectedAnnotationTarget,
  getGroupBoundsNorm,
  readFreshPageDimensionsFromDoc,
  inspectPdfPageCountAndDimensionsFromBytes,
  savePersistedTabBinary,
  shiftAndCloneAnnotation,
  toolKeyForAnnotation,
  trimUndoRedoStack,
} from '../utils/appHelpers';
import { type DesktopDropTabFilePayload, getDesktopBridge } from '../utils/desktopBridge';
import { releaseLazyPdfJsDocForTab } from '../utils/pdfJsLazyLoader';

export interface OverlappingMenuItem {
  id: string;
  type: AnnotationType;
  label: string;
}

export interface AnnotationContextMenuState {
  x: number;
  y: number;
  pageNumber: number;
  annotId: string;
  annotType: AnnotationType;
  typeLabel: string;
  overlappingStack?: OverlappingMenuItem[];
}

export interface AnnotationActionsDelegates {
  viewportRef: React.MutableRefObject<HTMLDivElement | null>;
  pageRefs: React.MutableRefObject<Record<number, HTMLDivElement | null>>;
  globalPanXRef: React.MutableRefObject<number>;
  setGlobalPanX: React.Dispatch<React.SetStateAction<number>>;
  clearLocalPanByPage?: () => void;
  setVirtualWindow: React.Dispatch<React.SetStateAction<{ start: number; end: number }>>;
  ocrBlocksRef: React.MutableRefObject<OcrResultBlock[]>;
  setOcrBlocks: React.Dispatch<React.SetStateAction<OcrResultBlock[]>>;
  ocrPageMetaRef: React.MutableRefObject<Record<number, OcrPageState>>;
  setOcrPageMeta: React.Dispatch<React.SetStateAction<Record<number, OcrPageState>>>;
  detectedLinesByPageRef: React.MutableRefObject<Record<number, VectorLineSnapTarget[]>>;
  setDetectedLinesByPage: React.Dispatch<
    React.SetStateAction<Record<number, VectorLineSnapTarget[]>>
  >;
  setSearchMatches: React.Dispatch<React.SetStateAction<SearchMatch[]>>;
  pageQueuesRef: React.MutableRefObject<PageQueue[]>;
  setPageQueues: React.Dispatch<React.SetStateAction<PageQueue[]>>;
  activePageQueueIdRef: React.MutableRefObject<string | null>;
  setActivePageQueueId: React.Dispatch<React.SetStateAction<string | null>>;
  presetScopeTool: ToolId | null;
  activePresetId: string | null;
  toolPresets?: ToolPresetsMap;
  getCreationPresetIdForTool?: (tool: ToolId) => string | null;
  onTypewriterPlaced?: () => void;
  onTypewriterAutoPostDrop?: () => void;
  onTypewriterTempStyleChange?: (patch: Partial<AnnotationStyle>) => void;
}

export interface UseAnnotationActionsParams {
  activeDocTabId: string | null;
  activeDocTabIdRef: React.MutableRefObject<string | null>;
  docTabsRef: React.MutableRefObject<PdfDocumentTab[]>;
  setDocTabs: React.Dispatch<React.SetStateAction<PdfDocumentTab[]>>;
  pdfDocRevision: number;
  pdfBytesRef: React.MutableRefObject<Uint8Array | null>;
  pdfDocForBytesRef: React.MutableRefObject<Uint8Array | null>;
  originalRawPdfBytesRef: React.MutableRefObject<Uint8Array | null>;
  setOriginalRawPdfBytes: React.Dispatch<React.SetStateAction<Uint8Array | null>>;
  setPdfDoc: React.Dispatch<React.SetStateAction<PDFDocumentProxy | null>>;
  setPdfDocRevision: React.Dispatch<React.SetStateAction<number>>;
  setNumPages: React.Dispatch<React.SetStateAction<number>>;
  numPagesRef: React.MutableRefObject<number>;
  setPdfBytes: React.Dispatch<React.SetStateAction<Uint8Array | null>>;
  currentPage: number;
  currentPageRef: React.MutableRefObject<number>;
  setCurrentPage: React.Dispatch<React.SetStateAction<number>>;
  fileNameRef: React.MutableRefObject<string>;
  viewModeRef: React.MutableRefObject<DocumentViewMode>;
  focusedFillFormFieldId?: string | null;
  getActiveCalculationOrder?: () => string[] | undefined;
  pageDimensions: Record<number, PageDimension>;
  pageDimensionsRef: React.MutableRefObject<Record<number, PageDimension>>;
  setPageDimensions: React.Dispatch<React.SetStateAction<Record<number, PageDimension>>>;
  importedPageGroupsRef: React.MutableRefObject<ImportedPageGroup[]>;
  setImportedPageGroups: React.Dispatch<React.SetStateAction<ImportedPageGroup[]>>;
  activeTool: ToolId;
  setActiveTool: React.Dispatch<React.SetStateAction<ToolId>>;
  lockedTool: ToolId | null;
  lockedToolRef: React.MutableRefObject<ToolId | null>;
  setLockedTool: React.Dispatch<React.SetStateAction<ToolId | null>>;
  setLastCreationTool: React.Dispatch<React.SetStateAction<ToolId | null>>;
  setActiveTab: React.Dispatch<React.SetStateAction<RibbonTab>>;
  getNonContextualFallbackTab: () => RibbonTab;
  dismissContextualTab: () => void;
  onAutoUnlockOtherMarkupsForTool?: (tool: ToolId | AnnotationType) => void;
  activeStyle: AnnotationStyle;
  setToolStyles: React.Dispatch<React.SetStateAction<ToolStyleMap>>;
  persistToolStylesForMode: (styles: ToolStyleMap, mode?: DocumentViewMode) => void;
  setToolPresets: React.Dispatch<React.SetStateAction<ToolPresetsMap>>;
  toolCapLinkSettings: ToolCapLinkSettingsMap;
  toolSnapSettings: ToolSnapSettingsMap;
  treatAlignAsIndividuals: boolean;
  textSelectCopyFormat: TextSelectCopyFormat;
  setNudgeStepPt: React.Dispatch<React.SetStateAction<number>>;
  setContextMenu: React.Dispatch<React.SetStateAction<AnnotationContextMenuState | null>>;
  setFormFieldPropsAnnotId: React.Dispatch<React.SetStateAction<string | null>>;
  savedTextPopulatedAnnotIdRef: React.MutableRefObject<string | null>;
  setSavedTextSelectionResetNonce: React.Dispatch<React.SetStateAction<number>>;
  typewriterFromSavedTextRef: React.MutableRefObject<boolean>;
  setPendingTypewriterText: React.Dispatch<React.SetStateAction<string | null>>;
  clipboardModalOpen: boolean;
  setClipboardModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  rotateModalOpen: boolean;
  pageModalMode: 'insert' | 'delete' | 'extract' | null;
  signatureStampsModalScope: 'signature' | 'stamp' | null;
  fixScanModalOpen: boolean;
  ocrOptionsModalOpen: boolean;
  snapSettingsOpen: boolean;
  closeConfirmModalOpen: boolean;
  adjustSnapModalOpen: boolean;
  presetModalOpen: boolean;
  capListModalTool: ToolId | null;
  savedTextModalOpen: boolean;
  showToast: (msg: string) => void;
  delegatesRef: React.MutableRefObject<AnnotationActionsDelegates | null>;
  ensureTabBytesSyncedFromRust?: (tabId: string | null) => Promise<Uint8Array | null>;
  markTabRustDocAhead?: (tabId: string) => void;
  isReadOnlyRef?: React.MutableRefObject<boolean>;
  onRestoreRichTextFocus?: () => void;
  onFlatParagraphsRestored?: (
    tabId: string,
    nextParagraphs: PersistedFlatJoinedParagraph[]
  ) => void;
}

export function useAnnotationActions(params: UseAnnotationActionsParams) {
  const {
    activeDocTabId,
    activeDocTabIdRef,
    docTabsRef,
    setDocTabs,
    pdfDocRevision,
    pdfBytesRef,
    pdfDocForBytesRef,
    originalRawPdfBytesRef,
    setOriginalRawPdfBytes,
    setPdfDoc,
    setPdfDocRevision,
    setNumPages,
    numPagesRef,
    setPdfBytes,
    currentPage,
    currentPageRef,
    setCurrentPage,
    fileNameRef,
    viewModeRef,
    focusedFillFormFieldId = null,
    getActiveCalculationOrder,
    pageDimensions,
    pageDimensionsRef,
    setPageDimensions,
    importedPageGroupsRef,
    setImportedPageGroups,
    activeTool,
    setActiveTool,
    lockedTool,
    lockedToolRef,
    setLockedTool,
    setLastCreationTool,
    setActiveTab,
    getNonContextualFallbackTab,
    dismissContextualTab,
    onAutoUnlockOtherMarkupsForTool,
    activeStyle,
    setToolStyles,
    persistToolStylesForMode,
    toolCapLinkSettings,
    toolSnapSettings,
    treatAlignAsIndividuals,
    textSelectCopyFormat,
    setNudgeStepPt,
    setContextMenu,
    setFormFieldPropsAnnotId,
    savedTextPopulatedAnnotIdRef,
    setSavedTextSelectionResetNonce,
    typewriterFromSavedTextRef,
    setPendingTypewriterText,
    clipboardModalOpen,
    setClipboardModalOpen,
    rotateModalOpen,
    pageModalMode,
    signatureStampsModalScope,
    fixScanModalOpen,
    ocrOptionsModalOpen,
    snapSettingsOpen,
    closeConfirmModalOpen,
    adjustSnapModalOpen,
    presetModalOpen,
    capListModalTool,
    savedTextModalOpen,
    showToast,
    delegatesRef,
    onRestoreRichTextFocus,
    onFlatParagraphsRestored,
    ensureTabBytesSyncedFromRust,
    markTabRustDocAhead,
    isReadOnlyRef,
  } = params;

  // Annotations & multi-selection + rich text inline selection
  const [annotations, setAnnotationsState] = useState<PdfAnnotation[]>([]);
  const [undoStack, setUndoStackState] = useState<UndoHistoryEntry[]>([]);
  const [redoStack, setRedoStackState] = useState<UndoHistoryEntry[]>([]);
  const [structuralUndoStatus, setStructuralUndoStatus] = useState<string | null>(null);
  const [selectedAnnotationIds, setSelectedAnnotationIdsState] = useState<string[]>([]);
  const [richTextSelection, setRichTextSelection] = useState<RichTextSelectionRange | null>(null);

  const annotationsRef = useRef<PdfAnnotation[]>(annotations);
  const undoStackRef = useRef<UndoHistoryEntry[]>(undoStack);
  const redoStackRef = useRef<UndoHistoryEntry[]>(redoStack);
  const isApplyingStructuralUndoRef = useRef<boolean>(false);
  const pendingUndoRedoQueueRef = useRef<Array<{ dir: 'undo' | 'redo'; steps: number }>>([]);
  const jumpToPageRef = useRef<
    (
      pageNum: number,
      options?: {
        skipHistory?: boolean;
        historyLabel?: string;
        totalPagesOverride?: number;
      }
    ) => void
  >(() => {});
  const selectedAnnotationIdsRef = useRef<string[]>(selectedAnnotationIds);

  const setAnnotations = useCallback(
    (updater: PdfAnnotation[] | ((prev: PdfAnnotation[]) => PdfAnnotation[])) => {
      const next = typeof updater === 'function' ? updater(annotationsRef.current) : updater;
      annotationsRef.current = next;
      setAnnotationsState(next);
    },
    []
  );

  const setUndoStack = useCallback(
    (updater: UndoHistoryEntry[] | ((prev: UndoHistoryEntry[]) => UndoHistoryEntry[])) => {
      const next = typeof updater === 'function' ? updater(undoStackRef.current) : updater;
      undoStackRef.current = next;
      setUndoStackState(next);
    },
    []
  );

  const setRedoStack = useCallback(
    (updater: UndoHistoryEntry[] | ((prev: UndoHistoryEntry[]) => UndoHistoryEntry[])) => {
      const next = typeof updater === 'function' ? updater(redoStackRef.current) : updater;
      redoStackRef.current = next;
      setRedoStackState(next);
    },
    []
  );

  const setSelectedAnnotationIds = useCallback(
    (updater: string[] | ((prev: string[]) => string[])) => {
      const next =
        typeof updater === 'function' ? updater(selectedAnnotationIdsRef.current) : updater;
      selectedAnnotationIdsRef.current = next;
      setSelectedAnnotationIdsState(next);
    },
    []
  );

  const recordHistory = useCallback(() => {
    const current = annotationsRef.current;
    const prevUndo = undoStackRef.current;
    const last = prevUndo[prevUndo.length - 1];
    if (last && Array.isArray(last) && JSON.stringify(last) === JSON.stringify(current)) {
      return;
    }
    const discardedRedoKeys = collectStructuralBlobKeys(redoStackRef.current);
    if (discardedRedoKeys.length > 0) {
      void deleteUndoBlobs(discardedRedoKeys);
    }
    const snapshot = current.map(cloneAnnotationDeep);
    const { nextStack, evictedBlobKeys } = trimUndoRedoStack([...prevUndo, snapshot], 'oldest');
    if (evictedBlobKeys.length > 0) {
      void deleteUndoBlobs(evictedBlobKeys);
    }
    undoStackRef.current = nextStack;
    redoStackRef.current = [];
    setUndoStackState(nextStack);
    setRedoStackState([]);
  }, []);

  const commitAnnotationsEdit = useCallback(
    (updater: PdfAnnotation[] | ((prev: PdfAnnotation[]) => PdfAnnotation[])) => {
      const current = annotationsRef.current;
      const next = typeof updater === 'function' ? updater(current) : updater;
      if (next === current || JSON.stringify(next) === JSON.stringify(current)) {
        return;
      }
      recordHistory();
      annotationsRef.current = next;
      setAnnotationsState(next);
    },
    [recordHistory]
  );

  const discardEmptyTypewriter = useCallback((deadId: string) => {
    const next = annotationsRef.current.filter((a) => a.id !== deadId);
    annotationsRef.current = next;
    setAnnotationsState(next);
    const prevUndo = undoStackRef.current;
    const last = prevUndo[prevUndo.length - 1];
    if (last && Array.isArray(last) && JSON.stringify(last) === JSON.stringify(next)) {
      const popped = prevUndo.slice(0, -1);
      undoStackRef.current = popped;
      setUndoStackState(popped);
    }
  }, []);

  const [clipboard, setClipboard] = useState<ClipboardPayload | null>(null);
  const [clipboardHistory, setClipboardHistory] = useState<ClipboardPayload[]>([]);
  const pushClipboardItem = useCallback((payload: ClipboardPayload) => {
    const withId: ClipboardPayload = {
      ...payload,
      id:
        payload.id ||
        `clip-${payload.timestamp || Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    };
    setClipboard(withId);
    setClipboardHistory((prev) => [withId, ...prev.filter((item) => item.id !== withId.id)].slice(0, 15));
  }, []);
  const [pendingCursorPaste, setPendingCursorPaste] = useState<PendingCursorPaste | null>(null);
  const internalClipTrackRef = useRef<{
    kind: 'annotation' | 'snapshot';
    sysText: string;
    wroteSysClipboard: boolean;
    windowBlurredSinceCopy: boolean;
  } | null>(null);
  const lastPasteKeyRef = useRef<{
    shift: boolean;
    ts: number;
    handled: boolean;
  }>({ shift: false, ts: 0, handled: false });

  const applyRestoredAnnotationsState = useCallback(
    (restored: PdfAnnotation[]) => {
      const cloned = restored.map(cloneAnnotationDeep);
      annotationsRef.current = cloned;
      setAnnotationsState(cloned);

      const restoredById = new Map(cloned.map((a) => [a.id, a]));
      const isFormMode = viewModeRef.current === 'form';
      const nextSelected = selectedAnnotationIdsRef.current.filter((id) => {
        const annot = restoredById.get(id);
        if (!annot) return false;
        return isFormMode || !isFormFieldType(annot.type);
      });
      selectedAnnotationIdsRef.current = nextSelected;
      setSelectedAnnotationIdsState(nextSelected);

      setRichTextSelection(null);
      setContextMenu(null);
      setFormFieldPropsAnnotId((prev) => (prev && !restoredById.has(prev) ? null : prev));

      if (
        savedTextPopulatedAnnotIdRef.current &&
        !restoredById.has(savedTextPopulatedAnnotIdRef.current)
      ) {
        savedTextPopulatedAnnotIdRef.current = null;
        setSavedTextSelectionResetNonce((n) => n + 1);
      }

      if (nextSelected.length === 1) {
        setActiveTab('format');
      } else if (nextSelected.length > 1) {
        setActiveTab('align');
      } else if (lockedToolRef.current === null) {
        dismissContextualTab();
      }
    },
    [
      dismissContextualTab,
      lockedToolRef,
      savedTextPopulatedAnnotIdRef,
      setActiveTab,
      setContextMenu,
      setFormFieldPropsAnnotId,
      setSavedTextSelectionResetNonce,
      viewModeRef,
    ]
  );

  const isPageVisibleInViewport = useCallback(
    (pageNum: number): boolean => {
      const delegates = delegatesRef.current;
      const vp = delegates?.viewportRef.current;
      const el = delegates?.pageRefs.current[pageNum];
      if (!vp || !el) return false;
      const vpRect = vp.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      const overlapTop = Math.max(vpRect.top, elRect.top);
      const overlapBottom = Math.min(vpRect.bottom, elRect.bottom);
      const visibleHeight = overlapBottom - overlapTop;
      const minThreshold = Math.min(40, Math.max(12, elRect.height * 0.15));
      return visibleHeight >= minThreshold;
    },
    [delegatesRef]
  );

  const scrollToAffectedTargetIfOffscreen = useCallback(
    (before: PdfAnnotation[], after: PdfAnnotation[]) => {
      const target = findAffectedAnnotationTarget(before, after, currentPageRef.current);
      if (!target) return;

      const delegates = delegatesRef.current;
      const vp = delegates?.viewportRef.current;
      if (!vp || !delegates) return;

      const resolvePageEl = (pageNum: number): HTMLElement | null =>
        (vp.querySelector(`[data-page-number="${pageNum}"]`) as HTMLElement | null) ||
        delegates.pageRefs.current[pageNum] ||
        null;

      const scrollPageBoundsIntoView = (pageEl: HTMLElement, smooth: boolean) => {
        const vpRect = vp.getBoundingClientRect();
        const pageRect = pageEl.getBoundingClientRect();
        if (pageRect.width <= 0 || pageRect.height <= 0) return;

        const centerXNorm = (target.bounds.minX + target.bounds.maxX) * 0.5;
        const centerYNorm = (target.bounds.minY + target.bounds.maxY) * 0.5;
        const targetClientX = pageRect.left + centerXNorm * pageRect.width;
        const targetClientY = pageRect.top + centerYNorm * pageRect.height;
        const vpCenterX = vpRect.left + vpRect.width * 0.5;
        const vpCenterY = vpRect.top + vpRect.height * 0.5;

        const targetMaxPan = Math.max(0, (pageRect.width - vp.clientWidth) / 2);
        if (targetMaxPan > 0.5) {
          const basePanX = Math.max(
            -targetMaxPan,
            Math.min(targetMaxPan, delegates.globalPanXRef.current)
          );
          const nextPanX = Math.max(
            -targetMaxPan,
            Math.min(targetMaxPan, basePanX + (targetClientX - vpCenterX))
          );
          if (Math.abs(nextPanX - delegates.globalPanXRef.current) > 1) {
            delegates.clearLocalPanByPage?.();
            delegates.globalPanXRef.current = nextPanX;
            delegates.setGlobalPanX(nextPanX);
            vp.scrollLeft = 0;
          }
        }

        const maxScrollTop = Math.max(0, vp.scrollHeight - vp.clientHeight);
        const desiredScrollTop = Math.max(
          0,
          Math.min(maxScrollTop, vp.scrollTop + (targetClientY - vpCenterY))
        );
        if (Math.abs(desiredScrollTop - vp.scrollTop) > 1) {
          vp.scrollTo({
            top: desiredScrollTop,
            behavior: smooth ? 'smooth' : 'auto',
          });
        }
      };

      const existingPageEl = resolvePageEl(target.pageNumber);
      if (existingPageEl) {
        const vpRect = vp.getBoundingClientRect();
        const pageRect = existingPageEl.getBoundingClientRect();
        if (pageRect.width > 0 && pageRect.height > 0) {
          const targetLeft = pageRect.left + target.bounds.minX * pageRect.width;
          const targetRight = pageRect.left + target.bounds.maxX * pageRect.width;
          const targetTop = pageRect.top + target.bounds.minY * pageRect.height;
          const targetBottom = pageRect.top + target.bounds.maxY * pageRect.height;

          const visW = Math.min(vpRect.right, targetRight) - Math.max(vpRect.left, targetLeft);
          const visH = Math.min(vpRect.bottom, targetBottom) - Math.max(vpRect.top, targetTop);
          const targetW = Math.max(1, targetRight - targetLeft);
          const targetH = Math.max(1, targetBottom - targetTop);

          const isHorizontallyVisible =
            (targetLeft >= vpRect.left - 4 && targetRight <= vpRect.right + 4) ||
            visW >= Math.min(targetW * 0.5, vpRect.width * 0.35);
          const isVerticallyVisible =
            (targetTop >= vpRect.top - 4 && targetBottom <= vpRect.bottom + 4) ||
            visH >= Math.min(targetH * 0.5, vpRect.height * 0.35);

          if (visW > 0 && visH > 0 && isHorizontallyVisible && isVerticallyVisible) {
            return; // Target is already visible in viewport — do NOT scroll
          }

          scrollPageBoundsIntoView(existingPageEl, true);
          return;
        }
      }

      // Target page is outside the currently mounted virtual window: jump to mount it, then smoothly center bounds
      const tabIdAtJump = activeDocTabIdRef.current;
      jumpToPageRef.current(target.pageNumber, { skipHistory: true });
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          if (activeDocTabIdRef.current !== tabIdAtJump) return;
          const mountedEl = resolvePageEl(target.pageNumber);
          if (mountedEl) {
            scrollPageBoundsIntoView(mountedEl, true);
          }
        });
      });
    },
    [activeDocTabIdRef, currentPageRef, delegatesRef]
  );

  const pushStructuralUndoPoint = useCallback(
    async (pushParams: {
      tabId: string;
      label: string;
      preBytes?: Uint8Array | null;
      rustSnapshotKey?: string | null;
      cacheOp: StructuralCacheOp;
      preAnnotations: PdfAnnotation[];
      prePageQueues: PageQueue[];
      preActiveQueueId: string | null;
      focusPage: number;
      prePageDimensions?: Record<number, PageDimension>;
      preImportedPageGroups?: ImportedPageGroup[];
      preOcrBlocks?: OcrResultBlock[];
      preOcrPageMeta?: Record<number, OcrPageState>;
      preDetectedLinesByPage?: Record<number, VectorLineSnapTarget[]>;
      detachedSourceRestore?: DetachedSourceRestoreInfo | null;
    }): Promise<StructuralUndoPayload | null> => {
      const {
        tabId,
        label,
        preBytes,
        rustSnapshotKey,
        cacheOp,
        preAnnotations,
        prePageQueues,
        preActiveQueueId,
        focusPage,
        prePageDimensions,
        preImportedPageGroups,
        preOcrBlocks,
        preOcrPageMeta,
        preDetectedLinesByPage,
        detachedSourceRestore,
      } = pushParams;
      if (!tabId) return null;

      let blobKey: string;
      if (rustSnapshotKey) {
        blobKey = rustSnapshotKey;
        markRustUndoSnapshot(blobKey);
      } else {
        if (!preBytes || preBytes.byteLength === 0) return null;
        blobKey = makeUndoBlobKey(tabId);
        let persistFailed = false;
        await putUndoBlob(blobKey, preBytes, () => {
          persistFailed = true;
        });
        if (persistFailed) {
          showToast('Could not save undo snapshot (storage quota exceeded).');
          return null;
        }
      }

      const cloneFlatJoinedParagraphs = (
        list?: PersistedFlatJoinedParagraph[]
      ): PersistedFlatJoinedParagraph[] =>
        Array.isArray(list)
          ? list.map((p) => ({
              ...p,
              unionBoundsNorm: { ...p.unionBoundsNorm },
            }))
          : [];
      const currentTabFlatJoinedParagraphs = cloneFlatJoinedParagraphs(
        docTabsRef.current.find((t) => t.id === tabId)?.flatJoinedParagraphs
      );

      const payload: StructuralUndoPayload = {
        kind: 'structural',
        label,
        blobKey,
        cacheOp,
        annotations: preAnnotations.map(cloneAnnotationDeep),
        pageQueues: clonePageQueuesSnapshot(prePageQueues),
        activePageQueueId: preActiveQueueId,
        focusPage: Math.max(1, Math.round(focusPage || 1)),
        pageDimensions: prePageDimensions ? { ...prePageDimensions } : undefined,
        importedPageGroups: preImportedPageGroups
          ? cloneImportedPageGroupsSnapshot(preImportedPageGroups)
          : undefined,
        ocrBlocks: preOcrBlocks ? [...preOcrBlocks] : undefined,
        ocrPageMeta: preOcrPageMeta ? { ...preOcrPageMeta } : undefined,
        detectedLinesByPage: preDetectedLinesByPage ? { ...preDetectedLinesByPage } : undefined,
        detachedSourceRestore: detachedSourceRestore ?? null,
        flatJoinedParagraphs: currentTabFlatJoinedParagraphs,
      };

      const cleanupTransferPaths = (paths: string[]) => {
        if (paths.length === 0) return;
        const desktop = getDesktopBridge();
        if (!desktop?.deleteTransferFile) return;
        for (const p of paths) {
          void desktop.deleteTransferFile(p);
        }
      };

      if (activeDocTabIdRef.current === tabId) {
        const discardedRedoKeys = collectStructuralBlobKeys(redoStackRef.current);
        if (discardedRedoKeys.length > 0) {
          void deleteUndoBlobs(discardedRedoKeys);
        }
        cleanupTransferPaths(collectDetachedRestoreTransferPaths(redoStackRef.current));
        const { nextStack, evictedBlobKeys, evictedTransferPaths } = trimUndoRedoStack(
          [...undoStackRef.current, payload],
          'oldest'
        );
        if (evictedBlobKeys.length > 0) {
          void deleteUndoBlobs(evictedBlobKeys);
        }
        cleanupTransferPaths(evictedTransferPaths);
        undoStackRef.current = nextStack;
        redoStackRef.current = [];
        setUndoStackState(nextStack);
        setRedoStackState([]);
      } else {
        setDocTabs((prevTabs) =>
          prevTabs.map((t) => {
            if (t.id !== tabId) return t;
            const discardedRedoKeys = collectStructuralBlobKeys(t.redoStack || []);
            if (discardedRedoKeys.length > 0) {
              void deleteUndoBlobs(discardedRedoKeys);
            }
            cleanupTransferPaths(collectDetachedRestoreTransferPaths(t.redoStack || []));
            const { nextStack, evictedBlobKeys, evictedTransferPaths } = trimUndoRedoStack(
              [...(t.undoStack || []), payload],
              'oldest'
            );
            if (evictedBlobKeys.length > 0) {
              void deleteUndoBlobs(evictedBlobKeys);
            }
            cleanupTransferPaths(evictedTransferPaths);
            return {
              ...t,
              undoStack: nextStack,
              redoStack: [],
            };
          })
        );
      }

      return payload;
    },
    [activeDocTabIdRef, setDocTabs, showToast]
  );

  const rollbackStructuralUndoPoint = useCallback(
    (tabId: string | null, blobKey: string | null) => {
      if (!tabId || !blobKey) return;
      if (activeDocTabIdRef.current === tabId) {
        const filtered = undoStackRef.current.filter(
          (entry) => !(isStructuralUndoPayload(entry) && entry.blobKey === blobKey)
        );
        undoStackRef.current = filtered;
        setUndoStackState(filtered);
      } else {
        setDocTabs((prevTabs) =>
          prevTabs.map((t) =>
            t.id === tabId
              ? {
                  ...t,
                  undoStack: (t.undoStack || []).filter(
                    (entry) => !(isStructuralUndoPayload(entry) && entry.blobKey === blobKey)
                  ),
                }
              : t
          )
        );
      }
      void deleteUndoBlob(blobKey);
    },
    [activeDocTabIdRef, setDocTabs]
  );

  const cloneFlatJoinedParagraphs = useCallback(
    (list?: PersistedFlatJoinedParagraph[] | null): PersistedFlatJoinedParagraph[] =>
      Array.isArray(list)
        ? list.map((p) => ({
            ...p,
            unionBoundsNorm: { ...p.unionBoundsNorm },
          }))
        : [],
    []
  );

  const pushFlatParagraphMetadataUndoPoint = useCallback(
    (label: string, prevParagraphs: PersistedFlatJoinedParagraph[]) => {
      const discardedRedoKeys = collectStructuralBlobKeys(redoStackRef.current);
      if (discardedRedoKeys.length > 0) {
        void deleteUndoBlobs(discardedRedoKeys);
      }
      const entry: FlatParagraphMetadataUndoPayload = {
        kind: 'flat-paragraphs',
        label,
        flatJoinedParagraphs: cloneFlatJoinedParagraphs(prevParagraphs),
      };
      const { nextStack, evictedBlobKeys } = trimUndoRedoStack(
        [...undoStackRef.current, entry],
        'oldest'
      );
      if (evictedBlobKeys.length > 0) {
        void deleteUndoBlobs(evictedBlobKeys);
      }
      undoStackRef.current = nextStack;
      redoStackRef.current = [];
      setUndoStackState(nextStack);
      setRedoStackState([]);
    },
    [cloneFlatJoinedParagraphs]
  );

  const applyFlatParagraphMetadataRestore = useCallback(
    (restoredParagraphs: PersistedFlatJoinedParagraph[]) => {
      const tabId = activeDocTabIdRef.current;
      if (!tabId) return;
      const cloned = cloneFlatJoinedParagraphs(restoredParagraphs);
      const applyToTabs = (prevTabs: PdfDocumentTab[]): PdfDocumentTab[] =>
        prevTabs.map((t) =>
          t.id === tabId
            ? {
                ...t,
                flatJoinedParagraphs: cloned.length > 0 ? cloned : undefined,
              }
            : t
        );
      docTabsRef.current = applyToTabs(docTabsRef.current);
      setDocTabs((prevTabs) => {
        const nextTabs = applyToTabs(prevTabs);
        docTabsRef.current = nextTabs;
        return nextTabs;
      });
      onFlatParagraphsRestored?.(tabId, cloned);
    },
    [activeDocTabIdRef, cloneFlatJoinedParagraphs, docTabsRef, onFlatParagraphsRestored, setDocTabs]
  );

  const applySingleRamStep = useCallback(
    (direction: 'undo' | 'redo', options?: { suppressAutoScroll?: boolean }): boolean => {
      if (direction === 'undo') {
        const prevUndo = undoStackRef.current;
        if (prevUndo.length === 0) return false;
        const entry = prevUndo[prevUndo.length - 1];
        if (isStructuralUndoPayload(entry)) return false;

        if (isFlatParagraphMetadataUndoPayload(entry)) {
          const tabId = activeDocTabIdRef.current;
          const currentParagraphs = tabId
            ? docTabsRef.current.find((t) => t.id === tabId)?.flatJoinedParagraphs ?? []
            : [];
          const oppositeEntry: FlatParagraphMetadataUndoPayload = {
            kind: 'flat-paragraphs',
            label: entry.label,
            flatJoinedParagraphs: cloneFlatJoinedParagraphs(currentParagraphs),
          };
          const nextUndo = prevUndo.slice(0, -1);
          const { nextStack: nextRedo, evictedBlobKeys } = trimUndoRedoStack(
            [oppositeEntry, ...redoStackRef.current],
            'newest'
          );
          if (evictedBlobKeys.length > 0) {
            void deleteUndoBlobs(evictedBlobKeys);
          }
          undoStackRef.current = nextUndo;
          redoStackRef.current = nextRedo;
          setUndoStackState(nextUndo);
          setRedoStackState(nextRedo);
          applyFlatParagraphMetadataRestore(entry.flatJoinedParagraphs);
          return true;
        }

        const prevAnnots = annotationsRef.current;
        const currentSnapshot = prevAnnots.map(cloneAnnotationDeep);
        const nextUndo = prevUndo.slice(0, -1);
        const { nextStack: nextRedo, evictedBlobKeys } = trimUndoRedoStack(
          [currentSnapshot, ...redoStackRef.current],
          'newest'
        );
        if (evictedBlobKeys.length > 0) {
          void deleteUndoBlobs(evictedBlobKeys);
        }

        undoStackRef.current = nextUndo;
        redoStackRef.current = nextRedo;
        setUndoStackState(nextUndo);
        setRedoStackState(nextRedo);

        applyRestoredAnnotationsState(entry);
        if (!options?.suppressAutoScroll) {
          scrollToAffectedTargetIfOffscreen(prevAnnots, entry);
        }
        return true;
      } else {
        const prevRedo = redoStackRef.current;
        if (prevRedo.length === 0) return false;
        const entry = prevRedo[0];
        if (isStructuralUndoPayload(entry)) return false;

        if (isFlatParagraphMetadataUndoPayload(entry)) {
          const tabId = activeDocTabIdRef.current;
          const currentParagraphs = tabId
            ? docTabsRef.current.find((t) => t.id === tabId)?.flatJoinedParagraphs ?? []
            : [];
          const oppositeEntry: FlatParagraphMetadataUndoPayload = {
            kind: 'flat-paragraphs',
            label: entry.label,
            flatJoinedParagraphs: cloneFlatJoinedParagraphs(currentParagraphs),
          };
          const nextRedo = prevRedo.slice(1);
          const { nextStack: nextUndo, evictedBlobKeys } = trimUndoRedoStack(
            [...undoStackRef.current, oppositeEntry],
            'oldest'
          );
          if (evictedBlobKeys.length > 0) {
            void deleteUndoBlobs(evictedBlobKeys);
          }
          undoStackRef.current = nextUndo;
          redoStackRef.current = nextRedo;
          setUndoStackState(nextUndo);
          setRedoStackState(nextRedo);
          applyFlatParagraphMetadataRestore(entry.flatJoinedParagraphs);
          return true;
        }

        const prevAnnots = annotationsRef.current;
        const currentSnapshot = prevAnnots.map(cloneAnnotationDeep);
        const nextRedo = prevRedo.slice(1);
        const { nextStack: nextUndo, evictedBlobKeys } = trimUndoRedoStack(
          [...undoStackRef.current, currentSnapshot],
          'oldest'
        );
        if (evictedBlobKeys.length > 0) {
          void deleteUndoBlobs(evictedBlobKeys);
        }

        undoStackRef.current = nextUndo;
        redoStackRef.current = nextRedo;
        setUndoStackState(nextUndo);
        setRedoStackState(nextRedo);

        applyRestoredAnnotationsState(entry);
        if (!options?.suppressAutoScroll) {
          scrollToAffectedTargetIfOffscreen(prevAnnots, entry);
        }
        return true;
      }
    },
    [
      activeDocTabIdRef,
      applyFlatParagraphMetadataRestore,
      applyRestoredAnnotationsState,
      cloneFlatJoinedParagraphs,
      docTabsRef,
      scrollToAffectedTargetIfOffscreen,
    ]
  );

  const applySingleStructuralStep = useCallback(
    async (direction: 'undo' | 'redo'): Promise<boolean> => {
      const delegates = delegatesRef.current;
      const tabId = activeDocTabIdRef.current;
      if (!tabId || !delegates) return false;

      const isUndo = direction === 'undo';
      const sourceStack = isUndo ? undoStackRef.current : redoStackRef.current;
      if (sourceStack.length === 0) return false;
      const entry = isUndo ? sourceStack[sourceStack.length - 1] : sourceStack[0];
      if (!isStructuralUndoPayload(entry)) return false;

      setStructuralUndoStatus(isUndo ? `Undoing ${entry.label}...` : `Redoing ${entry.label}...`);

      // Instant Rust-resident structural undo/redo path (zero 101 MB IPC / zero OPFS reads or writes)
      const desktop = getDesktopBridge();
      if (isRustUndoSnapshot(entry.blobKey) && desktop?.structuralRestoreSnapshot) {
        const oppositeBlobKey = makeUndoBlobKey(tabId);
        const expectedNextRev = pageRenderCache.getTabRevision(tabId) + 1;
        let restored = false;
        try {
          restored = await desktop.structuralRestoreSnapshot({
            docKey: tabId,
            nextRevision: expectedNextRev,
            restoreSnapshotKey: entry.blobKey,
            saveCurrentAsKey: oppositeBlobKey,
          });
        } catch (err) {
          console.warn('[HezPDF] structuralRestoreSnapshot failed:', err);
          restored = false;
        }
        if (!restored) {
          showToast(
            `Could not ${isUndo ? 'undo' : 'redo'} "${entry.label}" — snapshot is no longer available.`
          );
          return false;
        }
        if (activeDocTabIdRef.current !== tabId) {
          void desktop.structuralDeleteSnapshots?.([oppositeBlobKey]).catch(() => {});
          return false;
        }

        releaseLazyPdfJsDocForTab(tabId, { destroyInCache: true });
        await pageRenderCache.applyStructuralCacheTransform(
          tabId,
          entry.cacheOp,
          isUndo ? 'reverse' : 'forward',
          expectedNextRev
        );
        const nextRev = expectedNextRev;
        markRustUndoSnapshot(oppositeBlobKey);
        pageRenderCache.markPdfiumDocRegisteredExternally(tabId, nextRev);
        markTabRustDocAhead?.(tabId);

        clearPageDataHubRevision(tabId, nextRev);
        invalidateDocSnapTargets(tabId);
        clearFlatPageInspectionCache(tabId);
        if (
          entry.cacheOp.kind !== 'flat-edit' &&
          (entry.cacheOp.kind === 'delete' ||
            entry.cacheOp.kind === 'insert' ||
            entry.cacheOp.kind === 'reorder' ||
            entry.cacheOp.kind === 'rotate' ||
            viewModeRef.current === 'blueprint')
        ) {
          clearBlueprintSheetMetaCache(tabId);
        }
        getOcrGeometryEngine().clearDocCache(tabId);

        const cloneFlatJoinedParagraphs = (
          list?: PersistedFlatJoinedParagraph[]
        ): PersistedFlatJoinedParagraph[] =>
          Array.isArray(list)
            ? list.map((p) => ({
                ...p,
                unionBoundsNorm: { ...p.unionBoundsNorm },
              }))
            : [];
        const currentFlatJoinedParagraphs = cloneFlatJoinedParagraphs(
          docTabsRef.current.find((t) => t.id === tabId)?.flatJoinedParagraphs
        );

        const oppositePayload: StructuralUndoPayload = {
          kind: 'structural',
          label: entry.label,
          blobKey: oppositeBlobKey,
          cacheOp: entry.cacheOp,
          annotations: annotationsRef.current.map(cloneAnnotationDeep),
          pageQueues: clonePageQueuesSnapshot(delegates.pageQueuesRef.current),
          activePageQueueId: delegates.activePageQueueIdRef.current,
          focusPage: currentPageRef.current,
          pageDimensions: { ...pageDimensionsRef.current },
          importedPageGroups: cloneImportedPageGroupsSnapshot(importedPageGroupsRef.current),
          ocrBlocks: [...delegates.ocrBlocksRef.current],
          ocrPageMeta: { ...delegates.ocrPageMetaRef.current },
          detectedLinesByPage: { ...delegates.detectedLinesByPageRef.current },
          detachedSourceRestore: null,
          flatJoinedParagraphs: currentFlatJoinedParagraphs,
        };

        if (isUndo) {
          const nextUndo = undoStackRef.current.slice(0, -1);
          const { nextStack: nextRedo, evictedBlobKeys, evictedTransferPaths } = trimUndoRedoStack(
            [oppositePayload, ...redoStackRef.current],
            'newest'
          );
          if (evictedBlobKeys.length > 0) {
            void deleteUndoBlobs(evictedBlobKeys);
          }
          if (evictedTransferPaths.length > 0) {
            for (const p of evictedTransferPaths) {
              void desktop?.deleteTransferFile?.(p);
            }
          }
          undoStackRef.current = nextUndo;
          redoStackRef.current = nextRedo;
          setUndoStackState(nextUndo);
          setRedoStackState(nextRedo);
        } else {
          const nextRedo = redoStackRef.current.slice(1);
          const { nextStack: nextUndo, evictedBlobKeys, evictedTransferPaths } = trimUndoRedoStack(
            [...undoStackRef.current, oppositePayload],
            'oldest'
          );
          if (evictedBlobKeys.length > 0) {
            void deleteUndoBlobs(evictedBlobKeys);
          }
          if (evictedTransferPaths.length > 0) {
            for (const p of evictedTransferPaths) {
              void desktop?.deleteTransferFile?.(p);
            }
          }
          undoStackRef.current = nextUndo;
          redoStackRef.current = nextRedo;
          setUndoStackState(nextUndo);
          setRedoStackState(nextRedo);
        }

        let totalPages = Math.max(1, numPagesRef.current);
        if (entry.cacheOp.kind === 'delete') {
          totalPages = isUndo
            ? totalPages + entry.cacheOp.deletedPages.length
            : Math.max(1, totalPages - entry.cacheOp.deletedPages.length);
        } else if (entry.cacheOp.kind === 'insert') {
          totalPages = isUndo
            ? Math.max(1, totalPages - entry.cacheOp.insertedCount)
            : totalPages + entry.cacheOp.insertedCount;
        }
        const clampedFocusPage = Math.max(
          1,
          Math.min(totalPages, entry.focusPage || currentPageRef.current || 1)
        );
        const needsJump =
          currentPageRef.current > totalPages || !isPageVisibleInViewport(clampedFocusPage);

        numPagesRef.current = totalPages;
        setPdfDoc(null);
        setPdfDocRevision(nextRev);
        setNumPages(totalPages);

        applyRestoredAnnotationsState(entry.annotations);

        const restoredQueues = sanitizePageQueues(entry.pageQueues || []);
        delegates.setPageQueues(restoredQueues);
        const validActiveQueue =
          entry.activePageQueueId && restoredQueues.some((q) => q.id === entry.activePageQueueId)
            ? entry.activePageQueueId
            : restoredQueues[0]?.id ?? null;
        delegates.setActivePageQueueId(validActiveQueue);

        if (entry.pageDimensions) {
          pageDimensionsRef.current = { ...entry.pageDimensions };
          setPageDimensions({ ...entry.pageDimensions });
        }
        const nextGroups = entry.importedPageGroups
          ? normalizeImportedPageGroups(
              entry.importedPageGroups,
              totalPages,
              fileNameRef.current || 'Document.pdf'
            )
          : normalizeImportedPageGroups(
              importedPageGroupsRef.current,
              totalPages,
              fileNameRef.current || 'Document.pdf'
            );
        importedPageGroupsRef.current = nextGroups;
        setImportedPageGroups(nextGroups);
        if (entry.ocrBlocks) {
          delegates.setOcrBlocks([...entry.ocrBlocks]);
        }
        if (entry.ocrPageMeta) {
          delegates.setOcrPageMeta({ ...entry.ocrPageMeta });
        }
        if (entry.detectedLinesByPage) {
          delegates.setDetectedLinesByPage({ ...entry.detectedLinesByPage });
        }
        delegates.setSearchMatches([]);

        const restoredFlatJoinedParagraphs =
          entry.flatJoinedParagraphs !== undefined
            ? cloneFlatJoinedParagraphs(entry.flatJoinedParagraphs)
            : undefined;
        const applyRestoredTab = (prevTabs: PdfDocumentTab[]): PdfDocumentTab[] =>
          prevTabs.map((t) =>
            t.id === tabId
              ? {
                  ...t,
                  pdfDoc: null,
                  pdfDocRevision: nextRev,
                  numPages: totalPages,
                  annotations: entry.annotations,
                  ...(entry.pageDimensions ? { pageDimensions: { ...entry.pageDimensions } } : {}),
                  importedPageGroups: nextGroups,
                  pageQueues: restoredQueues,
                  activePageQueueId: validActiveQueue,
                  ...(entry.ocrBlocks ? { ocrBlocks: [...entry.ocrBlocks] } : {}),
                  ...(entry.ocrPageMeta ? { ocrPageMeta: { ...entry.ocrPageMeta } } : {}),
                  ...(entry.detectedLinesByPage
                    ? { detectedLinesByPage: { ...entry.detectedLinesByPage } }
                    : {}),
                  ...(restoredFlatJoinedParagraphs !== undefined
                    ? {
                        flatJoinedParagraphs:
                          restoredFlatJoinedParagraphs.length > 0
                            ? restoredFlatJoinedParagraphs
                            : undefined,
                      }
                    : {}),
                  searchMatches: [],
                }
              : t
          );
        docTabsRef.current = applyRestoredTab(docTabsRef.current);
        setDocTabs((prevTabs) => {
          const nextTabs = applyRestoredTab(prevTabs);
          docTabsRef.current = nextTabs;
          return nextTabs;
        });

        if (needsJump) {
          setCurrentPage(clampedFocusPage);
          delegates.setVirtualWindow({
            start: Math.max(1, clampedFocusPage - 2),
            end: Math.min(totalPages, clampedFocusPage + 2),
          });
          window.requestAnimationFrame(() => {
            if (activeDocTabIdRef.current === tabId) {
              jumpToPageRef.current(clampedFocusPage, {
                skipHistory: true,
                totalPagesOverride: totalPages,
              });
            }
          });
        } else {
          delegates.setVirtualWindow((prev) => ({
            start: Math.max(1, Math.min(prev.start, totalPages)),
            end: Math.max(1, Math.min(prev.end, totalPages)),
          }));
        }

        // Delete consumed Rust snapshot key
        void deleteUndoBlob(entry.blobKey);
        return true;
      }

      const currentBytes =
        (ensureTabBytesSyncedFromRust ? await ensureTabBytesSyncedFromRust(tabId) : null) ??
        pdfBytesRef.current;
      if (!currentBytes) return false;

      const targetBytes = await getUndoBlob(entry.blobKey);
      if (!targetBytes || targetBytes.byteLength === 0) {
        showToast(
          `Could not ${isUndo ? 'undo' : 'redo'} "${entry.label}" — snapshot is no longer available.`
        );
        return false;
      }
      if (activeDocTabIdRef.current !== tabId) return false;

      const oppositeBlobKey = makeUndoBlobKey(tabId);
      let persistFailed = false;
      await putUndoBlob(oppositeBlobKey, currentBytes, () => {
        persistFailed = true;
      });
      if (persistFailed) {
        showToast('Could not save undo snapshot (storage quota exceeded).');
        return false;
      }
      if (activeDocTabIdRef.current !== tabId) {
        void deleteUndoBlob(oppositeBlobKey);
        return false;
      }

      const skipEagerPdfJs = pageRenderCache.isPdfiumAvailable();
      let nextDoc: PDFDocumentProxy | null = null;
      if (skipEagerPdfJs) {
        releaseLazyPdfJsDocForTab(tabId, { destroyInCache: true });
      } else {
        try {
          nextDoc = await pageRenderCache.getOrLoadTabPdfDoc(tabId, targetBytes);
        } catch (err) {
          console.error('Failed to reload PDF during structural undo/redo:', err);
          void deleteUndoBlob(oppositeBlobKey);
          showToast(`Could not ${isUndo ? 'undo' : 'redo'} "${entry.label}".`);
          return false;
        }
      }

      if (activeDocTabIdRef.current !== tabId) {
        void deleteUndoBlob(oppositeBlobKey);
        return false;
      }

      // Apply reversible L1/L2/L3 page render cache transform (zero rebuild for untouched pages)
      const fallbackExpectedNextRev = pageRenderCache.getTabRevision(tabId) + 1;
      await pageRenderCache.applyStructuralCacheTransform(
        tabId,
        entry.cacheOp,
        isUndo ? 'reverse' : 'forward',
        fallbackExpectedNextRev
      );
      const nextRev = fallbackExpectedNextRev;
      if (skipEagerPdfJs) {
        await pageRenderCache.registerPdfiumDocument({
          docKey: tabId,
          revision: nextRev,
          filePath: null,
          bytes: targetBytes,
          useDiskPath: false,
        });
      }
      clearPageDataHubRevision(tabId, nextRev);
      invalidateDocSnapTargets(tabId);
      clearFlatPageInspectionCache(tabId);
      if (
        entry.cacheOp.kind !== 'flat-edit' &&
        (entry.cacheOp.kind === 'delete' ||
          entry.cacheOp.kind === 'insert' ||
          entry.cacheOp.kind === 'reorder' ||
          entry.cacheOp.kind === 'rotate' ||
          viewModeRef.current === 'blueprint')
      ) {
        clearBlueprintSheetMetaCache(tabId);
      }
      getOcrGeometryEngine().clearDocCache(tabId);

      // Capture and immediately clear detachedSourceRestore on undo so Redo (Ctrl+Y) never closes a restored window
      const detachedSourceRestoreMeta = isUndo ? entry.detachedSourceRestore ?? null : null;
      if (isUndo && entry.detachedSourceRestore) {
        entry.detachedSourceRestore = null;
      }

      const cloneFlatJoinedParagraphsFallback = (
        list?: PersistedFlatJoinedParagraph[]
      ): PersistedFlatJoinedParagraph[] =>
        Array.isArray(list)
          ? list.map((p) => ({
              ...p,
              unionBoundsNorm: { ...p.unionBoundsNorm },
            }))
          : [];
      const currentFlatJoinedParagraphsFallback = cloneFlatJoinedParagraphsFallback(
        docTabsRef.current.find((t) => t.id === tabId)?.flatJoinedParagraphs
      );

      const oppositePayload: StructuralUndoPayload = {
        kind: 'structural',
        label: entry.label,
        blobKey: oppositeBlobKey,
        cacheOp: entry.cacheOp,
        annotations: annotationsRef.current.map(cloneAnnotationDeep),
        pageQueues: clonePageQueuesSnapshot(delegates.pageQueuesRef.current),
        activePageQueueId: delegates.activePageQueueIdRef.current,
        focusPage: currentPageRef.current,
        pageDimensions: { ...pageDimensionsRef.current },
        importedPageGroups: cloneImportedPageGroupsSnapshot(importedPageGroupsRef.current),
        ocrBlocks: [...delegates.ocrBlocksRef.current],
        ocrPageMeta: { ...delegates.ocrPageMetaRef.current },
        detectedLinesByPage: { ...delegates.detectedLinesByPageRef.current },
        detachedSourceRestore: null,
        flatJoinedParagraphs: currentFlatJoinedParagraphsFallback,
      };

      if (isUndo) {
        const nextUndo = undoStackRef.current.slice(0, -1);
        const { nextStack: nextRedo, evictedBlobKeys, evictedTransferPaths } = trimUndoRedoStack(
          [oppositePayload, ...redoStackRef.current],
          'newest'
        );
        if (evictedBlobKeys.length > 0) {
          void deleteUndoBlobs(evictedBlobKeys);
        }
        if (evictedTransferPaths.length > 0) {
          const desktop = getDesktopBridge();
          for (const p of evictedTransferPaths) {
            void desktop?.deleteTransferFile?.(p);
          }
        }
        undoStackRef.current = nextUndo;
        redoStackRef.current = nextRedo;
        setUndoStackState(nextUndo);
        setRedoStackState(nextRedo);
      } else {
        const nextRedo = redoStackRef.current.slice(1);
        const { nextStack: nextUndo, evictedBlobKeys, evictedTransferPaths } = trimUndoRedoStack(
          [...undoStackRef.current, oppositePayload],
          'oldest'
        );
        if (evictedBlobKeys.length > 0) {
          void deleteUndoBlobs(evictedBlobKeys);
        }
        if (evictedTransferPaths.length > 0) {
          const desktop = getDesktopBridge();
          for (const p of evictedTransferPaths) {
            void desktop?.deleteTransferFile?.(p);
          }
        }
        undoStackRef.current = nextUndo;
        redoStackRef.current = nextRedo;
        setUndoStackState(nextUndo);
        setRedoStackState(nextRedo);
      }

      // Re-fetch authoritative page viewports for deskewed/rotated pages so Undo/Redo never stretches a page
      const freshRestoredDims =
        entry.cacheOp.kind === 'deskew' || entry.cacheOp.kind === 'rotate'
          ? await readFreshPageDimensionsFromDoc(nextDoc, entry.cacheOp.pages, targetBytes)
          : {};

      // Commit reloaded document and restored state atomically
      let totalPages = nextDoc?.numPages ?? Object.keys(entry.pageDimensions || {}).length;
      if (!totalPages || totalPages < 1) {
        const inspected = await inspectPdfPageCountAndDimensionsFromBytes(targetBytes);
        totalPages = Math.max(1, inspected.numPages);
      }
      const clampedFocusPage = Math.max(
        1,
        Math.min(totalPages, entry.focusPage || currentPageRef.current || 1)
      );
      const needsJump =
        currentPageRef.current > totalPages || !isPageVisibleInViewport(clampedFocusPage);

      pdfDocForBytesRef.current = targetBytes;
      pdfBytesRef.current = targetBytes;
      numPagesRef.current = totalPages;
      setPdfDoc(nextDoc);
      setPdfDocRevision(nextRev);
      setNumPages(totalPages);
      setPdfBytes(targetBytes);

      const shouldSyncOriginalRaw =
        (entry.cacheOp.kind === 'delete' ||
          entry.cacheOp.kind === 'insert' ||
          entry.cacheOp.kind === 'reorder') &&
        (!originalRawPdfBytesRef.current || originalRawPdfBytesRef.current === currentBytes);
      const nextOrigBytes = shouldSyncOriginalRaw
        ? targetBytes
        : originalRawPdfBytesRef.current || targetBytes;
      if (shouldSyncOriginalRaw) {
        setOriginalRawPdfBytes(targetBytes);
      }

      applyRestoredAnnotationsState(entry.annotations);

      const restoredQueues = sanitizePageQueues(entry.pageQueues || []);
      delegates.setPageQueues(restoredQueues);
      const validActiveQueue =
        entry.activePageQueueId && restoredQueues.some((q) => q.id === entry.activePageQueueId)
          ? entry.activePageQueueId
          : restoredQueues[0]?.id ?? null;
      delegates.setActivePageQueueId(validActiveQueue);

      if (entry.pageDimensions) {
        setPageDimensions({ ...entry.pageDimensions, ...freshRestoredDims });
      } else {
        setPageDimensions({ ...freshRestoredDims });
      }
      if (entry.importedPageGroups) {
        setImportedPageGroups(
          normalizeImportedPageGroups(
            entry.importedPageGroups,
            totalPages,
            fileNameRef.current || 'Document.pdf'
          )
        );
      } else {
        setImportedPageGroups((prev) =>
          normalizeImportedPageGroups(prev, totalPages, fileNameRef.current || 'Document.pdf')
        );
      }
      if (entry.ocrBlocks) {
        delegates.setOcrBlocks([...entry.ocrBlocks]);
      }
      if (entry.ocrPageMeta) {
        delegates.setOcrPageMeta({ ...entry.ocrPageMeta });
      }
      if (entry.detectedLinesByPage) {
        delegates.setDetectedLinesByPage({ ...entry.detectedLinesByPage });
      }
      if (entry.flatJoinedParagraphs !== undefined) {
        const restoredFallbackParas = cloneFlatJoinedParagraphsFallback(entry.flatJoinedParagraphs);
        const applyFallbackParas = (prevTabs: PdfDocumentTab[]): PdfDocumentTab[] =>
          prevTabs.map((t) =>
            t.id === tabId
              ? {
                  ...t,
                  flatJoinedParagraphs:
                    restoredFallbackParas.length > 0 ? restoredFallbackParas : undefined,
                }
              : t
          );
        docTabsRef.current = applyFallbackParas(docTabsRef.current);
        setDocTabs((prevTabs) => {
          const nextTabs = applyFallbackParas(prevTabs);
          docTabsRef.current = nextTabs;
          return nextTabs;
        });
      }
      delegates.setSearchMatches([]);

      if (needsJump) {
        setCurrentPage(clampedFocusPage);
        delegates.setVirtualWindow({
          start: Math.max(1, clampedFocusPage - 2),
          end: Math.min(totalPages, clampedFocusPage + 2),
        });
        window.requestAnimationFrame(() => {
          if (activeDocTabIdRef.current === tabId) {
            jumpToPageRef.current(clampedFocusPage, {
              skipHistory: true,
              totalPagesOverride: totalPages,
            });
          }
        });
      } else {
        delegates.setVirtualWindow((prev) => ({
          start: Math.max(1, Math.min(prev.start, totalPages)),
          end: Math.max(1, Math.min(prev.end, totalPages)),
        }));
      }

      void savePersistedTabBinary(tabId, nextOrigBytes, targetBytes);
      // Delete consumed disk snapshot once replaced so zero orphaned files accumulate
      void deleteUndoBlob(entry.blobKey);

      if (detachedSourceRestoreMeta) {
        const desktop = getDesktopBridge();
        const restoreFile: DesktopDropTabFilePayload = {
          name: detachedSourceRestoreMeta.fileName,
          path: detachedSourceRestoreMeta.filePath,
          transferPath: detachedSourceRestoreMeta.transferPath,
          tabStateJson: detachedSourceRestoreMeta.tabStateJson,
          insertAtTabIndex: detachedSourceRestoreMeta.originalTabIndex,
        };
        void (async () => {
          try {
            const restoredInWindow = await desktop?.restoreTabToWindow?.(
              detachedSourceRestoreMeta.sourceWindowLabel,
              restoreFile,
              detachedSourceRestoreMeta.originalTabIndex
            );
            if (!restoredInWindow) {
              await desktop?.restoreWindowAtBounds?.(detachedSourceRestoreMeta.sourceBounds, [
                restoreFile,
              ]);
            }
          } catch (restoreErr) {
            console.warn('Failed to restore detached source tab on undo:', restoreErr);
          }
        })();
      }
      return true;
    },
    [
      activeDocTabIdRef,
      applyRestoredAnnotationsState,
      currentPageRef,
      delegatesRef,
      docTabsRef,
      fileNameRef,
      importedPageGroupsRef,
      isPageVisibleInViewport,
      numPagesRef,
      originalRawPdfBytesRef,
      pageDimensionsRef,
      pdfBytesRef,
      pdfDocForBytesRef,
      setCurrentPage,
      setImportedPageGroups,
      setNumPages,
      setOriginalRawPdfBytes,
      setPageDimensions,
      setPdfBytes,
      setPdfDoc,
      setPdfDocRevision,
      setDocTabs,
      showToast,
      viewModeRef,
      ensureTabBytesSyncedFromRust,
      markTabRustDocAhead,
    ]
  );

  const runUndoRedoSteps = useCallback(
    (direction: 'undo' | 'redo', steps = 1) => {
      if (steps <= 0) return;

      // Fast synchronous RAM path (<1ms) for single lightweight markup undo/redo
      if (!isApplyingStructuralUndoRef.current && steps === 1) {
        const stack = direction === 'undo' ? undoStackRef.current : redoStackRef.current;
        if (stack.length === 0) return;
        const top = direction === 'undo' ? stack[stack.length - 1] : stack[0];
        if (!isStructuralUndoPayload(top)) {
          applySingleRamStep(direction);
          return;
        }
      }

      // Queue rapid presses cleanly while an async structural reload is in flight
      if (isApplyingStructuralUndoRef.current) {
        if (pendingUndoRedoQueueRef.current.length < 10) {
          pendingUndoRedoQueueRef.current.push({ dir: direction, steps });
        }
        return;
      }

      isApplyingStructuralUndoRef.current = true;
      void (async () => {
        try {
          const initialAnnots = annotationsRef.current;
          let appliedRamStep = false;
          let appliedStructuralStep = false;
          const queue: Array<{ dir: 'undo' | 'redo'; steps: number }> = [
            { dir: direction, steps },
          ];
          while (queue.length > 0) {
            const job = queue.shift()!;
            for (let i = 0; i < job.steps; i++) {
              const stack = job.dir === 'undo' ? undoStackRef.current : redoStackRef.current;
              if (stack.length === 0) break;
              const top = job.dir === 'undo' ? stack[stack.length - 1] : stack[0];
              if (!isStructuralUndoPayload(top)) {
                if (applySingleRamStep(job.dir, { suppressAutoScroll: true })) {
                  appliedRamStep = true;
                }
              } else {
                const ok = await applySingleStructuralStep(job.dir);
                if (!ok) break;
                appliedStructuralStep = true;
              }
            }
            if (pendingUndoRedoQueueRef.current.length > 0) {
              queue.push(...pendingUndoRedoQueueRef.current.splice(0));
            }
          }
          if (appliedRamStep && !appliedStructuralStep) {
            scrollToAffectedTargetIfOffscreen(initialAnnots, annotationsRef.current);
          }
        } finally {
          pendingUndoRedoQueueRef.current = [];
          setStructuralUndoStatus(null);
          isApplyingStructuralUndoRef.current = false;
        }
      })();
    },
    [applySingleRamStep, applySingleStructuralStep, scrollToAffectedTargetIfOffscreen]
  );

  const handleUndoSteps = useCallback(
    (steps = 1) => {
      if (isReadOnlyRef?.current) return;
      return runUndoRedoSteps('undo', steps);
    },
    [isReadOnlyRef, runUndoRedoSteps]
  );

  const handleRedoSteps = useCallback(
    (steps = 1) => {
      if (isReadOnlyRef?.current) return;
      return runUndoRedoSteps('redo', steps);
    },
    [isReadOnlyRef, runUndoRedoSteps]
  );

  const handleUndo = useCallback(() => handleUndoSteps(1), [handleUndoSteps]);
  const handleUndoRef = useRef(handleUndo);
  handleUndoRef.current = handleUndo;
  const handleRedo = useCallback(() => handleRedoSteps(1), [handleRedoSteps]);

  const undoStackForControls = useMemo<UndoHistoryEntry[]>(() => undoStack, [undoStack]);
  const redoStackForControls = useMemo<UndoHistoryEntry[]>(() => redoStack, [redoStack]);

  const selectedAnnotations = useMemo(
    () => annotations.filter((a) => selectedAnnotationIds.includes(a.id)),
    [annotations, selectedAnnotationIds]
  );

  const handleSelectAnnotations = useCallback(
    (ids: string[]) => {
      const filteredIds =
        viewModeRef.current === 'form'
          ? ids
          : ids.filter((id) => {
              const target = annotationsRef.current.find((a) => a.id === id);
              return !target || !isFormFieldType(target.type);
            });
      const prevCount = selectedAnnotationIds.length;
      if (
        savedTextPopulatedAnnotIdRef.current &&
        !filteredIds.includes(savedTextPopulatedAnnotIdRef.current)
      ) {
        savedTextPopulatedAnnotIdRef.current = null;
        setSavedTextSelectionResetNonce((n) => n + 1);
      }
      setSelectedAnnotationIds(filteredIds);
      if (filteredIds.length === 1) {
        setActiveTab('format');
      } else if (filteredIds.length > 1) {
        setActiveTab('align');
      } else if (prevCount > 0 && lockedTool === null && activeTool !== 'flat-edit') {
        dismissContextualTab();
      }
    },
    [
      activeTool,
      dismissContextualTab,
      lockedTool,
      savedTextPopulatedAnnotIdRef,
      selectedAnnotationIds.length,
      setActiveTab,
      setSavedTextSelectionResetNonce,
      setSelectedAnnotationIds,
      viewModeRef,
    ]
  );

  const handleAddAnnotation = useCallback(
    (annot: PdfAnnotation) => {
      if (isReadOnlyRef?.current) return;
      if (viewModeRef.current === 'form' && !isFormFieldType(annot.type)) {
        onAutoUnlockOtherMarkupsForTool?.(annot.type);
      }
      recordHistory();
      let annotToAdd = annot;
      if (annotToAdd.presetId === undefined) {
        const annotToolKey = toolKeyForAnnotation(annotToAdd);
        const creationPresetId = delegatesRef.current?.getCreationPresetIdForTool?.(annotToolKey) ?? null;
        if (creationPresetId) {
          const toolPresetList = getPresetsForTool(
            annotToolKey,
            delegatesRef.current?.toolPresets || {}
          );
          const creationPreset = toolPresetList.find((p) => p.id === creationPresetId);
          if (creationPreset && doesAnnotationMatchPreset(annotToAdd, creationPreset)) {
            annotToAdd = { ...annotToAdd, presetId: creationPreset.id };
          }
        }
      }
      setAnnotations((prev) => [...prev, annotToAdd]);
      if (annot.type === 'typewriter') {
        delegatesRef.current?.onTypewriterPlaced?.();
      }
      setActiveTab('format');
      if (isCreationToolId(activeTool)) {
        setLastCreationTool(activeTool);
        if (lockedTool !== activeTool) {
          if (activeTool === 'typewriter') {
            delegatesRef.current?.onTypewriterAutoPostDrop?.();
          }
          setActiveTool('hand');
        }
      }
    },
    [
      activeTool,
      isReadOnlyRef,
      lockedTool,
      onAutoUnlockOtherMarkupsForTool,
      recordHistory,
      setActiveTab,
      setActiveTool,
      setAnnotations,
      setLastCreationTool,
      viewModeRef,
    ]
  );

  const handleUpdateAnnotation = useCallback(
    (id: string, patch: Partial<PdfAnnotation>, options?: { skipHistory?: boolean }) => {
      if (isReadOnlyRef?.current) return;
      const updater = (prev: PdfAnnotation[]) => {
        const target = prev.find((a) => a.id === id);
        if (!target) return prev;

        let mergedPatch = patch;
        if (
          patch.fieldName !== undefined &&
          target.formField?.mappingNameAutoSync === true &&
          patch.formField?.mappingName === undefined
        ) {
          const nextFormField = {
            ...(patch.formField || target.formField),
            mappingName: toExcelSafeMappingName(patch.fieldName),
          };
          mergedPatch = {
            ...patch,
            formField: nextFormField,
          };
        }

        if (
          target.type === 'form-textfield' &&
          mergedPatch.text !== undefined &&
          mergedPatch.text !== target.text &&
          target.formField?.richTextValue &&
          !target.formField?.richTextDirty
        ) {
          mergedPatch = {
            ...mergedPatch,
            formField: {
              ...(mergedPatch.formField || target.formField),
              richTextDirty: true,
            },
          };
        }

        let updatedTarget: PdfAnnotation = { ...target, ...mergedPatch };
        if (shouldRecomputeDropdownAutoWidthOnPatch(target, mergedPatch)) {
          const pageW = pageDimensions[updatedTarget.pageNumber]?.width || 612;
          const { x: autoX, width: autoW } = computeDropdownAutoWidthPt(updatedTarget, pageW);
          updatedTarget = {
            ...updatedTarget,
            x: autoX,
            width: autoW,
          };
        }
        const targetFieldName = (updatedTarget.fieldName || '').trim();

        const shouldMirrorTextField =
          (updatedTarget.type === 'form-textfield' ||
            updatedTarget.type === 'form-dropdown' ||
            updatedTarget.type === 'form-listbox') &&
          (mergedPatch.text !== undefined ||
            'runs' in mergedPatch ||
            mergedPatch.formField?.selectedValues !== undefined) &&
          targetFieldName.length > 0;

        const shouldMirrorCheckbox =
          updatedTarget.type === 'form-checkbox' &&
          mergedPatch.formField?.checked !== undefined &&
          targetFieldName.length > 0;

        const shouldMirrorRadio =
          updatedTarget.type === 'form-radio' &&
          mergedPatch.formField?.checked !== undefined &&
          targetFieldName.length > 0;

        const shouldSyncRadioGroupFlags =
          updatedTarget.type === 'form-radio' &&
          (mergedPatch.formField?.noToggleToOff !== undefined ||
            mergedPatch.formField?.radiosInUnison !== undefined) &&
          targetFieldName.length > 0;

        const targetExportVal =
          (updatedTarget.formField?.exportValue || '').trim() ||
          (updatedTarget.type === 'form-radio' ? 'Option_1' : 'Yes');

        const mapped = prev.map((a) => {
          if (a.id === id) {
            return updatedTarget;
          }
          if (
            shouldMirrorTextField &&
            a.type === updatedTarget.type &&
            (a.fieldName || '').trim() === targetFieldName
          ) {
            const shouldMarkTwinRichTextDirty =
              a.type === 'form-textfield' &&
              ((mergedPatch.text !== undefined && mergedPatch.text !== a.text) ||
                'runs' in mergedPatch) &&
              Boolean(a.formField?.richTextValue) &&
              !a.formField?.richTextDirty;
            const clonedRuns =
              'runs' in mergedPatch
                ? mergedPatch.runs
                  ? mergedPatch.runs.map((r) =>
                      r.style ? { text: r.text, style: { ...r.style } } : { text: r.text }
                    )
                  : undefined
                : undefined;
            return {
              ...a,
              ...(mergedPatch.text !== undefined ? { text: mergedPatch.text } : {}),
              ...('runs' in mergedPatch && a.type === 'form-textfield' ? { runs: clonedRuns } : {}),
              ...(mergedPatch.formField?.selectedValues !== undefined || shouldMarkTwinRichTextDirty
                ? {
                    formField: {
                      ...(a.formField || {}),
                      ...(mergedPatch.formField?.selectedValues !== undefined
                        ? { selectedValues: mergedPatch.formField.selectedValues }
                        : {}),
                      ...(shouldMarkTwinRichTextDirty ? { richTextDirty: true } : {}),
                    },
                  }
                : {}),
            };
          }
          if (
            shouldMirrorCheckbox &&
            a.type === 'form-checkbox' &&
            (a.fieldName || '').trim() === targetFieldName &&
            ((a.formField?.exportValue || '').trim() || 'Yes') === targetExportVal
          ) {
            return {
              ...a,
              formField: {
                ...(a.formField || {}),
                checked: Boolean(mergedPatch.formField?.checked),
              },
            };
          }
          if (
            (shouldMirrorRadio || shouldSyncRadioGroupFlags) &&
            a.type === 'form-radio' &&
            (a.fieldName || '').trim() === targetFieldName
          ) {
            let nextFormField = a.formField || {};
            let changed = false;

            if (shouldSyncRadioGroupFlags) {
              const syncedNoToggle =
                mergedPatch.formField?.noToggleToOff !== undefined
                  ? mergedPatch.formField.noToggleToOff
                  : nextFormField.noToggleToOff;
              const syncedUnison =
                mergedPatch.formField?.radiosInUnison !== undefined
                  ? mergedPatch.formField.radiosInUnison
                  : nextFormField.radiosInUnison;
              if (
                syncedNoToggle !== nextFormField.noToggleToOff ||
                syncedUnison !== nextFormField.radiosInUnison
              ) {
                nextFormField = {
                  ...nextFormField,
                  ...(mergedPatch.formField?.noToggleToOff !== undefined
                    ? { noToggleToOff: syncedNoToggle }
                    : {}),
                  ...(mergedPatch.formField?.radiosInUnison !== undefined
                    ? { radiosInUnison: syncedUnison }
                    : {}),
                };
                changed = true;
              }
            }

            if (shouldMirrorRadio) {
              const peerExportVal = (a.formField?.exportValue || '').trim() || 'Option_1';
              const inUnison = Boolean(updatedTarget.formField?.radiosInUnison);
              const nextChecked = mergedPatch.formField?.checked
                ? inUnison
                  ? peerExportVal === targetExportVal
                  : false
                : inUnison && peerExportVal === targetExportVal
                ? false
                : Boolean(a.formField?.checked);
              if (Boolean(a.formField?.checked) !== nextChecked) {
                nextFormField = {
                  ...nextFormField,
                  checked: nextChecked,
                };
                changed = true;
              }
            }

            if (!changed) return a;
            return {
              ...a,
              formField: nextFormField,
            };
          }
          return a;
        });

        const shouldRecomputeCalculations =
          isFormFieldType(updatedTarget.type) &&
          (mergedPatch.text !== undefined ||
            mergedPatch.fieldName !== undefined ||
            mergedPatch.formField?.checked !== undefined ||
            mergedPatch.formField?.selectedValues !== undefined ||
            mergedPatch.formField?.defaultValue !== undefined ||
            mergedPatch.formField?.defaultChecked !== undefined ||
            (mergedPatch.formField !== undefined &&
              'calculationRule' in mergedPatch.formField));

        if (shouldRecomputeCalculations) {
          const calcUpdates = recomputeFormCalculations(mapped, getActiveCalculationOrder?.());
          if (calcUpdates.size > 0) {
            return mapped.map((a) => {
              const nextVal = calcUpdates.get(a.id);
              if (nextVal === undefined) return a;
              const markDirty =
                a.type === 'form-textfield' &&
                Boolean(a.formField?.richTextValue) &&
                !a.formField?.richTextDirty;
              return {
                ...a,
                text: nextVal,
                ...(markDirty
                  ? {
                      formField: {
                        ...(a.formField || {}),
                        richTextDirty: true,
                      },
                    }
                  : {}),
              };
            });
          }
        }

        return mapped;
      };
      if (options?.skipHistory) {
        setAnnotations(updater);
      } else {
        commitAnnotationsEdit(updater);
      }
    },
    [commitAnnotationsEdit, getActiveCalculationOrder, pageDimensions, setAnnotations, viewModeRef]
  );

  const handleBatchUpdateAnnotations = useCallback(
    (
      updates: Array<{ id: string; patch: Partial<PdfAnnotation> }>,
      options?: { skipHistory?: boolean }
    ) => {
      if (isReadOnlyRef?.current) return;
      const map = new Map(updates.map((u) => [u.id, u.patch]));
      const updater = (prev: PdfAnnotation[]) =>
        prev.map((a) => {
          const patch = map.get(a.id);
          return patch ? { ...a, ...patch } : a;
        });
      if (options?.skipHistory) {
        setAnnotations(updater);
      } else {
        commitAnnotationsEdit(updater);
      }
    },
    [commitAnnotationsEdit, isReadOnlyRef, setAnnotations]
  );

  const handleDeleteAnnotations = useCallback(
    (ids: string[]) => {
      if (isReadOnlyRef?.current) return;
      if (ids.length === 0) return;
      const isFormMode = viewModeRef.current === 'form';
      const deletableIds = isFormMode
        ? ids
        : ids.filter((id) => {
            const target = annotationsRef.current.find((a) => a.id === id);
            return target && !isFormFieldType(target.type);
          });
      if (deletableIds.length === 0) return;
      const idSet = new Set(deletableIds);
      if (savedTextPopulatedAnnotIdRef.current && idSet.has(savedTextPopulatedAnnotIdRef.current)) {
        savedTextPopulatedAnnotIdRef.current = null;
        setSavedTextSelectionResetNonce((n) => n + 1);
      }
      commitAnnotationsEdit((prev) => prev.filter((a) => !idSet.has(a.id)));
      const remainingSelected = selectedAnnotationIdsRef.current.filter((id) => !idSet.has(id));
      setSelectedAnnotationIds(remainingSelected);
      if (remainingSelected.length === 1) {
        setActiveTab('format');
      } else if (remainingSelected.length === 0 && lockedToolRef.current === null) {
        dismissContextualTab();
      }
    },
    [
      commitAnnotationsEdit,
      dismissContextualTab,
      lockedToolRef,
      savedTextPopulatedAnnotIdRef,
      setActiveTab,
      setSavedTextSelectionResetNonce,
      setSelectedAnnotationIds,
      viewModeRef,
    ]
  );

  // Stable memoized callbacks passed to PdfPageCanvas so React.memo hits 100%
  const handleCanvasManualTextEdit = useCallback(
    (id: string) => {
      if (savedTextPopulatedAnnotIdRef.current === id) {
        savedTextPopulatedAnnotIdRef.current = null;
        setSavedTextSelectionResetNonce((n) => n + 1);
      }
    },
    [savedTextPopulatedAnnotIdRef, setSavedTextSelectionResetNonce]
  );

  const handleCanvasDeleteAnnotation = useCallback(
    (id: string) => {
      handleDeleteAnnotations([id]);
      if (lockedToolRef.current === null && selectedAnnotationIdsRef.current.length <= 1) {
        dismissContextualTab();
      }
    },
    [dismissContextualTab, handleDeleteAnnotations, lockedToolRef]
  );

  const handleCanvasAnnotationContextMenu = useCallback(
    (e: React.MouseEvent, annot: PdfAnnotation, overlappingStack?: PdfAnnotation[]) => {
      const label =
        annot.type === 'image-stamp' && annot.imageDataUrl
          ? 'Snapshot / Image'
          : formatToolOrTypeLabel(annot.type);
      const rawStack =
        overlappingStack && overlappingStack.length > 0 ? overlappingStack : [annot];
      const stackItems: OverlappingMenuItem[] = rawStack.map((a) => ({
        id: a.id,
        type: a.type,
        label: formatAnnotationBehindLabel(a),
      }));
      const hasStackSection = stackItems.length >= 2;
      const menuW = hasStackSection ? 268 : 216;
      const menuH = 290 + (hasStackSection ? 36 + Math.min(stackItems.length, 6) * 28 : 0);
      setContextMenu({
        x: Math.max(8, Math.min(e.clientX, window.innerWidth - menuW)),
        y: Math.max(8, Math.min(e.clientY, window.innerHeight - menuH)),
        pageNumber: annot.pageNumber,
        annotId: annot.id,
        annotType: annot.type,
        typeLabel: label,
        overlappingStack: stackItems,
      });
    },
    [setContextMenu]
  );

  const handleCanvasSnapshotCaptured = useCallback(
    ({
      dataUrl,
      pdfWidth,
      pdfHeight,
    }: {
      dataUrl: string;
      pdfWidth: number;
      pdfHeight: number;
    }) => {
      internalClipTrackRef.current = {
        kind: 'snapshot',
        sysText: '\u200B',
        wroteSysClipboard: false,
        windowBlurredSinceCopy: false,
      };
      pushClipboardItem({
        kind: 'image',
        imageDataUrl: dataUrl,
        pdfWidth,
        pdfHeight,
        label: 'Snapshot PNG',
        timestamp: Date.now(),
      });
      setClipboardModalOpen(true);
      showToast('Snapshot captured at 1:1 scale.');
    },
    [pushClipboardItem, setClipboardModalOpen, showToast]
  );

  const handleCanvasTextCopied = useCallback(
    (txt: string) => {
      internalClipTrackRef.current = null;
      pushClipboardItem({
        kind: 'text',
        text: txt,
        label: 'Selected Text',
        timestamp: Date.now(),
      });
      showToast('Copied selected text to clipboard.');
    },
    [pushClipboardItem, showToast]
  );

  const handleUpdateStyle = useCallback(
    (
      patch: Partial<AnnotationStyle>,
      options?: {
        fromPreset?: boolean;
        presetId?: string | null;
        skipHistory?: boolean;
        skipPresetSync?: boolean;
      }
    ) => {
      const enrichTypewriterBorder = (
        baseStyle: AnnotationStyle,
        filtered: Partial<AnnotationStyle>
      ): Partial<AnnotationStyle> => {
        if (options?.fromPreset) return filtered;
        if (filtered.strokeWidth === undefined && filtered.lineStyle === undefined) {
          return filtered;
        }
        const nextPatch = { ...filtered };
        const currentBorderOp = nextPatch.borderOpacity ?? baseStyle.borderOpacity ?? 0;
        const currentStroke = nextPatch.strokeColor ?? baseStyle.strokeColor ?? 'transparent';
        if (currentBorderOp === 0) {
          nextPatch.borderOpacity = 1;
        }
        if (currentStroke === 'transparent') {
          nextPatch.strokeColor = baseStyle.textColor || '#0F172A';
        }
        return nextPatch;
      };

      const enrichFormToolStyleBorder = (
        _base: AnnotationStyle,
        filtered: Partial<AnnotationStyle>
      ): Partial<AnnotationStyle> => {
        if (filtered.strokeColor === 'transparent' && filtered.borderOpacity === undefined) {
          return {
            ...filtered,
            borderOpacity: 0,
          };
        }
        return filtered;
      };

      if (selectedAnnotationIds.length > 0) {
        const idSet = new Set(selectedAnnotationIds);
        const selectedItems = annotationsRef.current.filter((a) => idSet.has(a.id));

        const singleRichSel =
          !options?.fromPreset &&
          selectedAnnotationIds.length === 1 &&
          richTextSelection &&
          richTextSelection.annotId === selectedAnnotationIds[0] &&
          Math.abs(richTextSelection.end - richTextSelection.start) > 0
            ? richTextSelection
            : null;

        // Batch formatting with strict per-annotation capability filter & per-tool cap link settings:
        // Only apply property X to annotations where property X is valid.
        const applyStyleUpdate = options?.skipHistory ? setAnnotations : commitAnnotationsEdit;
        applyStyleUpdate((prev) =>
          prev.map((a) => {
            if (!idSet.has(a.id)) return a;
            const toolKey = toolKeyForAnnotation(a);
            const linkCfg = getCapLinkSettingsForTool(toolCapLinkSettings, toolKey);
            const effPatch = expandCapPatchWithLink(patch, linkCfg, options?.fromPreset);
            let validPatch = filterStylePatchForType(a.type, effPatch);
            if (a.type === 'typewriter') {
              validPatch = enrichTypewriterBorder(a.style, validPatch);
            }
            if (Object.keys(validPatch).length === 0) return a;

            const resolveUpdatedPresetId = (
              prevAnnot: PdfAnnotation,
              updatedStyle: AnnotationStyle,
              _appliedPatch: Partial<AnnotationStyle>
            ): string | undefined => {
              if (options?.fromPreset && options.presetId !== undefined) {
                return options.presetId || undefined;
              }
              if (!prevAnnot.presetId) return undefined;
              const presetList = getPresetsForTool(
                toolKey,
                delegatesRef.current?.toolPresets || {}
              );
              const matchedPreset = presetList.find((p) => p.id === prevAnnot.presetId);
              if (!matchedPreset) return undefined;

              return doesAnnotationMatchPreset(
                { type: prevAnnot.type, style: updatedStyle },
                matchedPreset
              )
                ? prevAnnot.presetId
                : undefined;
            };

            if (
              singleRichSel &&
              singleRichSel.annotId === a.id &&
              (a.type === 'typewriter' ||
                a.type === 'textbox' ||
                a.type === 'callout' ||
                (a.type === 'form-textfield' && Boolean(a.formField?.richText)))
            ) {
              const { inlinePatch, boxPatch } = splitStylePatchByScope(validPatch);
              let nextAnnot: PdfAnnotation = a;
              if (Object.keys(boxPatch).length > 0) {
                const nextBoxStyle = { ...nextAnnot.style, ...boxPatch };
                nextAnnot = {
                  ...nextAnnot,
                  style: nextBoxStyle,
                  presetId: resolveUpdatedPresetId(a, nextBoxStyle, boxPatch),
                };
                if (a.type === 'typewriter' && boxPatch.textAlign !== undefined) {
                  nextAnnot.textAlign = boxPatch.textAlign;
                }
              }
              if (Object.keys(inlinePatch).length > 0) {
                const updatedRuns = applyStylePatchToRuns(
                  getAnnotationRuns(nextAnnot),
                  nextAnnot.style,
                  singleRichSel.start,
                  singleRichSel.end,
                  inlinePatch
                );
                const hasStyledRuns = updatedRuns.runs.some((r) =>
                  Boolean(r.style && Object.keys(r.style).length > 0)
                );
                nextAnnot = {
                  ...nextAnnot,
                  text: updatedRuns.text,
                  runs: hasStyledRuns ? updatedRuns.runs : undefined,
                };
              }
              if (a.type === 'typewriter') {
                if (boxPatch.autoShrink === false) {
                  nextAnnot = { ...nextAnnot, typewriterShrinkToFit: false };
                } else if (boxPatch.autoShrink === true) {
                  const pDim = pageDimensions[nextAnnot.pageNumber];
                  if (pDim && pDim.width > 0 && pDim.height > 0) {
                    const { localWidthPt, localHeightPt } = resolveTypewriterLocalSizePt(
                      nextAnnot,
                      pDim.width,
                      pDim.height
                    );
                    const natural1W = measureTypewriterNaturalOuterWidthPt(nextAnnot);
                    const natural1H = getTypewriterScaledOuterHeightPt(nextAnnot, 1);
                    nextAnnot = {
                      ...nextAnnot,
                      typewriterShrinkToFit:
                        localWidthPt < natural1W - 0.5 || localHeightPt < natural1H - 0.5,
                    };
                  }
                }
                return applyTypewriterLayoutAfterStyleChange(
                  a,
                  nextAnnot,
                  pageDimensions[nextAnnot.pageNumber],
                  Object.keys(validPatch)
                );
              }
              const validKeys = Object.keys(validPatch);
              const chromeAdjusted = applyTextboxChromeDeltaAfterStyleChange(
                a,
                nextAnnot,
                pageDimensions[nextAnnot.pageNumber]
              );
              if (
                isTextboxChromeOnlyStyleChange(validKeys) ||
                !shouldStyleChangeTriggerTextboxAutoGrow(validKeys)
              ) {
                return chromeAdjusted;
              }
              return applyTextboxAutoGrow(
                chromeAdjusted,
                pageDimensions[chromeAdjusted.pageNumber],
                Boolean(toolSnapSettings.textbox?.circleSnapEnabled)
              );
            }

            const enrichFormFieldBorder = (
              baseAnnot: PdfAnnotation,
              filtered: Partial<AnnotationStyle>
            ): Partial<AnnotationStyle> => {
              if (!isFormFieldType(baseAnnot.type)) return filtered;
              if (filtered.strokeColor === 'transparent' && filtered.borderOpacity === undefined) {
                return {
                  ...filtered,
                  borderOpacity: 0,
                };
              }
              return filtered;
            };
            if (isFormFieldType(a.type)) {
              validPatch = enrichFormFieldBorder(a, validPatch);
            }
            const nextStyle = { ...a.style, ...validPatch };
            const { inlinePatch } = splitStylePatchByScope(validPatch);
            let nextRuns = a.runs;
            if (nextRuns && nextRuns.length > 0 && Object.keys(inlinePatch).length > 0) {
              const stripped = nextRuns.map((r) => {
                if (!r.style) return r;
                const copy = { ...r.style };
                (Object.keys(inlinePatch) as Array<keyof AnnotationStyle>).forEach((k) => {
                  delete copy[k];
                });
                return { ...r, style: copy };
              });
              nextRuns = applyStylePatchToRuns(stripped, nextStyle, 0, 0, {}).runs;
            }
            const hasStyledRuns = Boolean(
              nextRuns && nextRuns.some((r) => Boolean(r.style && Object.keys(r.style).length > 0))
            );
            let nextFormField = a.formField;
            if (isFormFieldType(a.type)) {
              const ffPatch: Partial<NonNullable<PdfAnnotation['formField']>> = {};
              if (validPatch.strokeWidth !== undefined) {
                ffPatch.borderWidth = validPatch.strokeWidth;
              }
              if (validPatch.formBorderStyle !== undefined) {
                ffPatch.borderStyle = validPatch.formBorderStyle;
              } else if (validPatch.lineStyle !== undefined) {
                ffPatch.borderStyle = validPatch.lineStyle === 'dashed' ? 'dashed' : 'solid';
              }
              if (Object.keys(ffPatch).length > 0) {
                nextFormField = { ...(a.formField || {}), ...ffPatch };
              }
            }
            const nextAnnot: PdfAnnotation = {
              ...a,
              style: nextStyle,
              presetId: resolveUpdatedPresetId(a, nextStyle, validPatch),
              ...(nextFormField !== a.formField ? { formField: nextFormField } : {}),
              runs: hasStyledRuns ? nextRuns : undefined,
            };
            if (a.type === 'typewriter' && validPatch.textAlign !== undefined) {
              nextAnnot.textAlign = validPatch.textAlign;
            }
            if (a.type === 'typewriter') {
              if (validPatch.autoShrink === false) {
                nextAnnot.typewriterShrinkToFit = false;
              } else if (validPatch.autoShrink === true) {
                const pDim = pageDimensions[nextAnnot.pageNumber];
                if (pDim && pDim.width > 0 && pDim.height > 0) {
                  const { localWidthPt, localHeightPt } = resolveTypewriterLocalSizePt(
                    nextAnnot,
                    pDim.width,
                    pDim.height
                  );
                  const natural1W = measureTypewriterNaturalOuterWidthPt(nextAnnot);
                  const natural1H = getTypewriterScaledOuterHeightPt(nextAnnot, 1);
                  nextAnnot.typewriterShrinkToFit =
                    localWidthPt < natural1W - 0.5 || localHeightPt < natural1H - 0.5;
                }
              }
              return applyTypewriterLayoutAfterStyleChange(
                a,
                nextAnnot,
                pageDimensions[nextAnnot.pageNumber],
                Object.keys(validPatch)
              );
            }
            if (
              a.type === 'form-dropdown' &&
              nextAnnot.formField?.autoWidth === true &&
              shouldRecomputeDropdownAutoWidthOnStyleKeys(Object.keys(validPatch))
            ) {
              const pageW = pageDimensions[nextAnnot.pageNumber]?.width || 612;
              const { x: autoX, width: autoW } = computeDropdownAutoWidthPt(nextAnnot, pageW);
              return {
                ...nextAnnot,
                x: autoX,
                width: autoW,
              };
            }
            const validKeys = Object.keys(validPatch);
            const chromeAdjusted = applyTextboxChromeDeltaAfterStyleChange(
              a,
              nextAnnot,
              pageDimensions[nextAnnot.pageNumber]
            );
            if (
              isTextboxChromeOnlyStyleChange(validKeys) ||
              !shouldStyleChangeTriggerTextboxAutoGrow(validKeys)
            ) {
              return chromeAdjusted;
            }
            return applyTextboxAutoGrow(
              chromeAdjusted,
              pageDimensions[chromeAdjusted.pageNumber],
              Boolean(toolSnapSettings.textbox?.circleSnapEnabled)
            );
          })
        );

        if (!singleRichSel) {
          const updatedKeys = new Set(selectedItems.map(toolKeyForAnnotation));
          setToolStyles((prev) => {
            const next = { ...prev };
            updatedKeys.forEach((key) => {
              const linkCfg = getCapLinkSettingsForTool(toolCapLinkSettings, key);
              const effPatch = expandCapPatchWithLink(patch, linkCfg, options?.fromPreset);
              let validPatch = filterStylePatchForType(key, effPatch);
              const base = next[key] || DEFAULT_STYLE;
              if (key === 'typewriter') {
                validPatch = enrichTypewriterBorder(base, validPatch);
              } else if (isFormFieldType(key)) {
                validPatch = enrichFormToolStyleBorder(base, validPatch);
              }
              if (Object.keys(validPatch).length === 0) return;
              next[key] = { ...base, ...validPatch };
            });
            if (!options?.skipPresetSync) {
              persistToolStylesForMode(next);
            }
            return next;
          });
          if (options?.skipPresetSync && updatedKeys.has('typewriter')) {
            const twTempPatch: Partial<AnnotationStyle> = {};
            if (patch.textColor !== undefined) twTempPatch.textColor = patch.textColor;
            if (patch.textHighlightColor !== undefined) {
              twTempPatch.textHighlightColor = patch.textHighlightColor;
            }
            if (Object.keys(twTempPatch).length > 0) {
              delegatesRef.current?.onTypewriterTempStyleChange?.(twTempPatch);
            }
          }
        }
        if (singleRichSel) {
          onRestoreRichTextFocus?.();
        }
      } else {
        const linkCfg = getCapLinkSettingsForTool(toolCapLinkSettings, activeTool);
        const effPatch = expandCapPatchWithLink(patch, linkCfg, options?.fromPreset);
        setToolStyles((prev) => {
          let validPatch = filterStylePatchForType(activeTool, effPatch);
          const base = prev[activeTool] || DEFAULT_STYLE;
          if (activeTool === 'typewriter') {
            validPatch = enrichTypewriterBorder(base, validPatch);
          } else if (isFormFieldType(activeTool)) {
            validPatch = enrichFormToolStyleBorder(base, validPatch);
          }
          if (Object.keys(validPatch).length === 0) return prev;
          const next = { ...prev, [activeTool]: { ...base, ...validPatch } };
          if (!options?.skipPresetSync) {
            persistToolStylesForMode(next);
          }
          return next;
        });
        if (options?.skipPresetSync && activeTool === 'typewriter') {
          const twTempPatch: Partial<AnnotationStyle> = {};
          if (patch.textColor !== undefined) twTempPatch.textColor = patch.textColor;
          if (patch.textHighlightColor !== undefined) {
            twTempPatch.textHighlightColor = patch.textHighlightColor;
          }
          if (Object.keys(twTempPatch).length > 0) {
            delegatesRef.current?.onTypewriterTempStyleChange?.(twTempPatch);
          }
        }
      }
    },
    [
      selectedAnnotationIds,
      activeTool,
      delegatesRef,
      toolCapLinkSettings,
      toolSnapSettings,
      richTextSelection,
      pageDimensions,
      commitAnnotationsEdit,
      setAnnotations,
      setToolStyles,
      persistToolStylesForMode,
      onRestoreRichTextFocus,
    ]
  );

  useEffect(() => {
    if (!richTextSelection) return;
    const matchesSelected =
      selectedAnnotationIds.length === 1 && selectedAnnotationIds[0] === richTextSelection.annotId;
    const matchesFocusedFill =
      selectedAnnotationIds.length === 0 &&
      focusedFillFormFieldId !== null &&
      focusedFillFormFieldId === richTextSelection.annotId;
    if (!matchesSelected && !matchesFocusedFill) {
      setRichTextSelection(null);
    }
  }, [selectedAnnotationIds, focusedFillFormFieldId, richTextSelection]);

  const richTextRangeMeta = useMemo<{
    style: AnnotationStyle;
    mixedKeys: Array<keyof AnnotationStyle>;
    resolvedRunStyles: AnnotationStyle[];
  } | null>(() => {
    if (!richTextSelection) return null;
    const validForSelected =
      selectedAnnotationIds.length === 1 && selectedAnnotationIds[0] === richTextSelection.annotId;
    const validForFocusedFill =
      selectedAnnotationIds.length === 0 &&
      focusedFillFormFieldId !== null &&
      focusedFillFormFieldId === richTextSelection.annotId;
    if (!validForSelected && !validForFocusedFill) return null;
    const annot = annotations.find((a) => a.id === richTextSelection.annotId);
    if (!annot || !isTextCapableToolOrType(annot.type)) return null;
    return extractRangeStyleWithMeta(
      getAnnotationRuns(annot),
      annot.style,
      richTextSelection.start,
      richTextSelection.end
    );
  }, [richTextSelection, selectedAnnotationIds, focusedFillFormFieldId, annotations]);

  const richTextRangeStyle = richTextRangeMeta?.style ?? null;
  const richTextMixedKeys = richTextRangeMeta?.mixedKeys ?? [];
  const richTextResolvedRunStyles = richTextRangeMeta?.resolvedRunStyles ?? null;

  const handleApplyFillFormFieldStyle = useCallback(
    (
      annotId: string,
      stylePatch: Partial<AnnotationStyle>,
      formFieldPatch?: Partial<FormFieldConfig>
    ) => {
      const target = annotationsRef.current.find((a) => a.id === annotId);
      if (!target) return;

      const hasSubRangeSel =
        target.type === 'form-textfield' &&
        Boolean(target.formField?.richText) &&
        Boolean(richTextSelection) &&
        richTextSelection!.annotId === annotId &&
        Math.abs(richTextSelection!.end - richTextSelection!.start) > 0 &&
        formFieldPatch?.shrinkToFit !== true;

      if (hasSubRangeSel && richTextSelection) {
        const { inlinePatch, boxPatch } = splitStylePatchByScope(stylePatch);
        const hasInline = Object.keys(inlinePatch).length > 0;
        const hasBox = Object.keys(boxPatch).length > 0;
        if (!hasInline && !hasBox) return;

        commitAnnotationsEdit((prev) => {
          const curTarget = prev.find((a) => a.id === annotId);
          if (!curTarget) return prev;
          let nextTarget: PdfAnnotation = curTarget;
          if (hasBox) {
            nextTarget = {
              ...nextTarget,
              style: { ...nextTarget.style, ...boxPatch },
              ...(boxPatch.textAlign !== undefined ? { textAlign: boxPatch.textAlign } : {}),
            };
          }
          let mirroredText: string | undefined;
          let mirroredRuns: RichTextRun[] | undefined;
          let didUpdateRuns = false;
          if (hasInline) {
            const updated = applyStylePatchToRuns(
              getAnnotationRuns(nextTarget),
              nextTarget.style,
              richTextSelection.start,
              richTextSelection.end,
              inlinePatch
            );
            const hasStyledRuns = updated.runs.some((r) =>
              Boolean(r.style && Object.keys(r.style).length > 0)
            );
            mirroredText = updated.text;
            mirroredRuns = hasStyledRuns ? updated.runs : undefined;
            didUpdateRuns = true;
            const markDirty =
              Boolean(nextTarget.formField?.richTextValue) && !nextTarget.formField?.richTextDirty;
            nextTarget = {
              ...nextTarget,
              text: mirroredText,
              runs: mirroredRuns,
              ...(markDirty
                ? { formField: { ...(nextTarget.formField || {}), richTextDirty: true } }
                : {}),
            };
          }
          const targetFieldName = (nextTarget.fieldName || '').trim();
          return prev.map((a) => {
            if (a.id === annotId) return nextTarget;
            if (
              didUpdateRuns &&
              targetFieldName.length > 0 &&
              a.type === 'form-textfield' &&
              (a.fieldName || '').trim() === targetFieldName
            ) {
              const markTwinDirty =
                Boolean(a.formField?.richTextValue) && !a.formField?.richTextDirty;
              return {
                ...a,
                text: mirroredText ?? a.text,
                runs: mirroredRuns
                  ? mirroredRuns.map((r) =>
                      r.style ? { text: r.text, style: { ...r.style } } : { text: r.text }
                    )
                  : undefined,
                ...(markTwinDirty
                  ? { formField: { ...(a.formField || {}), richTextDirty: true } }
                  : {}),
              };
            }
            return a;
          });
        });
        onRestoreRichTextFocus?.();
        return;
      }

      handleUpdateAnnotation(annotId, {
        style: { ...target.style, ...stylePatch },
        ...(stylePatch.textAlign !== undefined ? { textAlign: stylePatch.textAlign } : {}),
        ...(formFieldPatch
          ? { formField: { ...(target.formField || {}), ...formFieldPatch } }
          : {}),
      });
    },
    [richTextSelection, commitAnnotationsEdit, handleUpdateAnnotation, onRestoreRichTextFocus]
  );

  const handleRichTextShortcut = useCallback(
    (
      annotId: string,
      kind: 'bold' | 'italic' | 'underline',
      sel: { start: number; end: number }
    ) => {
      commitAnnotationsEdit((prev) => {
        const target = prev.find((a) => a.id === annotId);
        if (!target || !isTextCapableToolOrType(target.type)) return prev;

        const runs = getAnnotationRuns(target);
        const lo = Math.min(sel.start, sel.end);
        const hi = Math.max(sel.start, sel.end);
        const cur = extractRangeStyle(runs, target.style, lo, hi);
        const patch: Partial<AnnotationStyle> =
          kind === 'bold'
            ? { fontWeight: cur.fontWeight === 'bold' ? 'normal' : 'bold' }
            : kind === 'italic'
            ? { fontStyle: cur.fontStyle === 'italic' ? 'normal' : 'italic' }
            : { underline: !cur.underline };

        if (target.type === 'form-textfield') {
          let nextTarget: PdfAnnotation;
          let mirrorRuns = false;
          if (hi > lo) {
            const updated = applyStylePatchToRuns(runs, target.style, lo, hi, patch);
            const hasStyledRuns = updated.runs.some((r) =>
              Boolean(r.style && Object.keys(r.style).length > 0)
            );
            const markDirty =
              Boolean(target.formField?.richTextValue) && !target.formField?.richTextDirty;
            nextTarget = {
              ...target,
              text: updated.text,
              runs: hasStyledRuns ? updated.runs : undefined,
              ...(markDirty
                ? { formField: { ...(target.formField || {}), richTextDirty: true } }
                : {}),
            };
            mirrorRuns = true;
          } else {
            nextTarget = {
              ...target,
              style: { ...target.style, ...patch },
            };
          }
          const targetFieldName = (nextTarget.fieldName || '').trim();
          return prev.map((a) => {
            if (a.id === annotId) return nextTarget;
            if (
              mirrorRuns &&
              targetFieldName.length > 0 &&
              a.type === 'form-textfield' &&
              (a.fieldName || '').trim() === targetFieldName
            ) {
              const markTwinDirty =
                Boolean(a.formField?.richTextValue) && !a.formField?.richTextDirty;
              return {
                ...a,
                text: nextTarget.text,
                runs: nextTarget.runs
                  ? nextTarget.runs.map((r) =>
                      r.style ? { text: r.text, style: { ...r.style } } : { text: r.text }
                    )
                  : undefined,
                ...(markTwinDirty
                  ? { formField: { ...(a.formField || {}), richTextDirty: true } }
                  : {}),
              };
            }
            return a;
          });
        }

        return prev.map((a) => {
          if (a.id !== annotId || !isTextCapableToolOrType(a.type)) return a;
          if (hi > lo) {
            const updated = applyStylePatchToRuns(runs, a.style, lo, hi, patch);
            const hasStyledRuns = updated.runs.some((r) =>
              Boolean(r.style && Object.keys(r.style).length > 0)
            );
            const nextA = {
              ...a,
              text: updated.text,
              runs: hasStyledRuns ? updated.runs : undefined,
            };
            if (a.type === 'typewriter') {
              return applyTypewriterLayoutAfterStyleChange(
                a,
                nextA,
                pageDimensions[a.pageNumber],
                Object.keys(patch)
              );
            }
            return applyTextboxAutoGrow(
              nextA,
              pageDimensions[a.pageNumber],
              Boolean(toolSnapSettings.textbox?.circleSnapEnabled)
            );
          }
          const nextA = { ...a, style: { ...a.style, ...patch } };
          if (a.type === 'typewriter') {
            return applyTypewriterLayoutAfterStyleChange(
              a,
              nextA,
              pageDimensions[a.pageNumber],
              Object.keys(patch)
            );
          }
          return applyTextboxAutoGrow(
            nextA,
            pageDimensions[a.pageNumber],
            Boolean(toolSnapSettings.textbox?.circleSnapEnabled)
          );
        });
      });
    },
    [pageDimensions, toolSnapSettings, commitAnnotationsEdit]
  );

  const handleChangeTextCase = useCallback(
    (mode: TextCaseMode) => {
      if (selectedAnnotationIds.length === 0) return;
      const idSet = new Set(selectedAnnotationIds);
      commitAnnotationsEdit((prev) =>
        prev.map((a) => {
          if (!idSet.has(a.id) || !isTextCapableToolOrType(a.type) || !a.text) return a;
          const sel =
            selectedAnnotationIds.length === 1 && richTextSelection?.annotId === a.id
              ? richTextSelection
              : null;
          const updated = applyTextCaseToRuns(
            a,
            mode,
            applyTextCase,
            sel?.start,
            sel?.end
          );
          const nextA = {
            ...a,
            text: updated.text,
            runs: updated.runs,
          };
          if (a.type === 'typewriter') {
            return applyTypewriterTextLayout(a, nextA, pageDimensions[a.pageNumber]);
          }
          return applyTextboxAutoGrow(
            nextA,
            pageDimensions[a.pageNumber],
            Boolean(toolSnapSettings.textbox?.circleSnapEnabled)
          );
        })
      );
      if (
        selectedAnnotationIds.length === 1 &&
        richTextSelection &&
        richTextSelection.annotId === selectedAnnotationIds[0] &&
        Math.abs(richTextSelection.end - richTextSelection.start) > 0
      ) {
        onRestoreRichTextFocus?.();
      }
    },
    [
      selectedAnnotationIds,
      richTextSelection,
      pageDimensions,
      toolSnapSettings,
      commitAnnotationsEdit,
      onRestoreRichTextFocus,
    ]
  );

  const handleToggleTextList = useCallback(
    (listType: TextListType) => {
      const before = annotationsRef.current;
      handleUpdateStyle({ listType }, { skipHistory: true });
      if (selectedAnnotationIds.length > 0) {
        const idSet = new Set(selectedAnnotationIds);
        setAnnotations((prev) =>
          prev.map((a) => {
            if (!idSet.has(a.id) || !isTextCapableToolOrType(a.type)) return a;
            const updated = toggleListFormattingOnRuns(a, listType);
            const nextA = { ...a, text: updated.text, runs: updated.runs };
            if (a.type === 'typewriter') {
              return applyTypewriterTextLayout(a, nextA, pageDimensions[a.pageNumber]);
            }
            return applyTextboxAutoGrow(
              nextA,
              pageDimensions[a.pageNumber],
              Boolean(toolSnapSettings.textbox?.circleSnapEnabled)
            );
          })
        );
        if (JSON.stringify(before) !== JSON.stringify(annotationsRef.current)) {
          const prevUndo = undoStackRef.current;
          const last = prevUndo[prevUndo.length - 1];
          if (
            !last ||
            !Array.isArray(last) ||
            JSON.stringify(last) !== JSON.stringify(before)
          ) {
            const discardedRedoKeys = collectStructuralBlobKeys(redoStackRef.current);
            if (discardedRedoKeys.length > 0) {
              void deleteUndoBlobs(discardedRedoKeys);
            }
            const { nextStack, evictedBlobKeys } = trimUndoRedoStack(
              [...prevUndo, before.map(cloneAnnotationDeep)],
              'oldest'
            );
            if (evictedBlobKeys.length > 0) {
              void deleteUndoBlobs(evictedBlobKeys);
            }
            setUndoStack(nextStack);
            setRedoStack([]);
          }
        }
      }
    },
    [
      selectedAnnotationIds,
      handleUpdateStyle,
      pageDimensions,
      toolSnapSettings,
      setAnnotations,
      setUndoStack,
      setRedoStack,
    ]
  );

  const handleAdjustTextIndent = useCallback(
    (delta: 1 | -1) => {
      if (selectedAnnotationIds.length === 0) {
        const curLevel = activeStyle.textIndentLevel ?? 0;
        handleUpdateStyle({
          textIndentLevel: Math.max(0, Math.min(6, curLevel + delta)),
        });
        return;
      }
      const idSet = new Set(selectedAnnotationIds);
      commitAnnotationsEdit((prev) =>
        prev.map((a) => {
          if (!idSet.has(a.id) || !isTextCapableToolOrType(a.type)) return a;
          const curLevel = a.style.textIndentLevel ?? 0;
          const nextLevel = Math.max(0, Math.min(6, curLevel + delta));
          if (nextLevel === curLevel) return a;
          const nextA: PdfAnnotation = {
            ...a,
            style: { ...a.style, textIndentLevel: nextLevel },
          };
          if (a.type === 'typewriter') {
            return applyTypewriterTextLayout(a, nextA, pageDimensions[a.pageNumber]);
          }
          if (a.type === 'textbox' || a.type === 'callout') {
            return applyTextboxAutoGrow(
              nextA,
              pageDimensions[a.pageNumber],
              Boolean(toolSnapSettings.textbox?.circleSnapEnabled)
            );
          }
          return nextA;
        })
      );
    },
    [
      selectedAnnotationIds,
      activeStyle.textIndentLevel,
      handleUpdateStyle,
      commitAnnotationsEdit,
      pageDimensions,
      toolSnapSettings,
    ]
  );

  const handleAlignSelected = useCallback(
    (op: AlignOperation) => {
      if (selectedAnnotationIds.length === 0) return;
      commitAnnotationsEdit((prev) =>
        alignAnnotations(prev, selectedAnnotationIds, op, treatAlignAsIndividuals)
      );
    },
    [selectedAnnotationIds, treatAlignAsIndividuals, commitAnnotationsEdit]
  );

  const handleNudgeStepChange = useCallback(
    (pt: number) => {
      setNudgeStepPt(pt);
      saveNudgeStepPt(pt);
    },
    [setNudgeStepPt]
  );

  const handleReorderSelected = useCallback(
    (direction: LayerDirection) => {
      if (isReadOnlyRef?.current) return;
      if (selectedAnnotationIds.length === 0) return;
      commitAnnotationsEdit((prev) => reorderAnnotations(prev, selectedAnnotationIds, direction));
      setContextMenu(null);
    },
    [selectedAnnotationIds, commitAnnotationsEdit, isReadOnlyRef, setContextMenu]
  );

  const handleDuplicateSelected = () => {
    if (isReadOnlyRef?.current) return;
    if (selectedAnnotations.length === 0) return;
    const clones: PdfAnnotation[] = selectedAnnotations.map((orig, idx) => {
      const deep = cloneAnnotationDeep(orig);
      return {
        ...deep,
        id: `annot-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 5)}`,
        x: Math.min(0.85, deep.x + 0.025),
        y: Math.min(0.85, deep.y + 0.025),
        horizontalCenterLocked:
          deep.horizontalCenterLocked !== undefined ? false : undefined,
        x2: deep.x2 !== undefined ? Math.min(0.98, deep.x2 + 0.025) : undefined,
        y2: deep.y2 !== undefined ? Math.min(0.98, deep.y2 + 0.025) : undefined,
        pointerX: deep.pointerX !== undefined ? Math.min(0.98, deep.pointerX + 0.025) : undefined,
        pointerY: deep.pointerY !== undefined ? Math.min(0.98, deep.pointerY + 0.025) : undefined,
        createdAt: Date.now(),
      };
    });
    recordHistory();
    setAnnotations((prev) => [...prev, ...clones]);
    setSelectedAnnotationIds(clones.map((c) => c.id));
    pushClipboardItem({
      kind: 'annotation',
      annotation: clones[0],
      annotations: clones,
      label:
        clones.length > 1
          ? `${clones.length} Annotations`
          : `Annotation (${formatToolOrTypeLabel(clones[0].type)})`,
      timestamp: Date.now(),
    });
    showToast(`Duplicated ${clones.length} item(s) & copied to clipboard.`);
  };

  const armExternalPlainTextTypewriter = useCallback(
    (text: string) => {
      const san = sanitizeTextForWinAnsiDetailed(text, { preserveTabs: true });
      const notice = formatSanitizationToast(san);
      if (!san.text) {
        if (notice) showToast(notice);
        return;
      }
      setPendingCursorPaste(null);
      typewriterFromSavedTextRef.current = false;
      setSelectedAnnotationIds([]);
      setLockedTool(null);
      setPendingTypewriterText(san.text);
      setActiveTool('typewriter');
      setLastCreationTool('typewriter');
      onAutoUnlockOtherMarkupsForTool?.('typewriter');
      setActiveTab(getNonContextualFallbackTab());
      showToast(
        notice
          ? `${notice} — click anywhere on the PDF to place.`
          : 'Plain text ready — click anywhere on the PDF to place.'
      );
    },
    [
      getNonContextualFallbackTab,
      onAutoUnlockOtherMarkupsForTool,
      setActiveTab,
      setActiveTool,
      setLastCreationTool,
      setLockedTool,
      setPendingTypewriterText,
      setSelectedAnnotationIds,
      showToast,
      typewriterFromSavedTextRef,
    ]
  );

  const armExternalImageBlob = useCallback(
    (blob: Blob) => {
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = typeof reader.result === 'string' ? reader.result : null;
        if (!dataUrl) return;
        loadImageElement(dataUrl)
          .then((img) => {
            const dim = pageDimensions[currentPage] || { width: 612, height: 792 };
            const natW = Math.max(1, img.naturalWidth);
            const natH = Math.max(1, img.naturalHeight);
            let widthPt = natW * 0.75;
            let heightPt = natH * 0.75;
            const maxW = Math.max(100, dim.width * 0.75);
            const maxH = Math.max(100, dim.height * 0.75);
            const fitScale = Math.min(1, maxW / widthPt, maxH / heightPt);
            widthPt *= fitScale;
            heightPt *= fitScale;
            if (widthPt < 24 && heightPt < 24) {
              const upScale = 24 / Math.max(widthPt, heightPt);
              widthPt *= upScale;
              heightPt *= upScale;
            }
            setPendingTypewriterText(null);
            setSelectedAnnotationIds([]);
            setPendingCursorPaste({
              kind: 'external-image',
              imageDataUrl: dataUrl,
              widthPt,
              heightPt,
            });
            showToast('Image ready — click anywhere on a page to place.');
          })
          .catch(() => {
            showToast('Could not read pasted image.');
          });
      };
      reader.readAsDataURL(blob);
    },
    [currentPage, pageDimensions, setPendingTypewriterText, setSelectedAnnotationIds, showToast]
  );

  const performCopyOrCut = useCallback(
    (isCut: boolean): boolean => {
      if (isCut && isReadOnlyRef?.current) return false;
      const effectiveSelectedAnnotations =
        viewModeRef.current === 'form'
          ? selectedAnnotations
          : selectedAnnotations.filter((a) => !isFormFieldType(a.type));
      if (effectiveSelectedAnnotations.length === 0) {
        if (isCut) return false;
        const sel = window.getSelection();
        const normalizedText = extractNormalizedTextLayerSelection(sel);
        const winSel = normalizedText ?? sel?.toString() ?? '';
        if (winSel.trim().length > 0) {
          pushClipboardItem({
            kind: 'text',
            text: winSel,
            label: 'Selected Text',
            timestamp: Date.now(),
          });
          internalClipTrackRef.current = null;
          if (textSelectCopyFormat === 'rich') {
            const tabKey = activeDocTabId || 'default';
            const styledHtml = buildStyledSelectionHtml(
              sel,
              (pNum) => getPageUniversalData(tabKey, pdfDocRevision, pNum)?.textItems
            );
            if (
              styledHtml &&
              typeof navigator !== 'undefined' &&
              navigator.clipboard &&
              typeof navigator.clipboard.write === 'function' &&
              typeof ClipboardItem !== 'undefined'
            ) {
              void navigator.clipboard
                .write([
                  new ClipboardItem({
                    'text/plain': new Blob([winSel], { type: 'text/plain' }),
                    'text/html': new Blob([styledHtml], { type: 'text/html' }),
                  }),
                ])
                .catch(() => {
                  void writeCleanClipboardPayload(winSel);
                });
            } else {
              void writeCleanClipboardPayload(winSel);
            }
          } else if (
            typeof navigator !== 'undefined' &&
            navigator.clipboard &&
            typeof navigator.clipboard.writeText === 'function'
          ) {
            void navigator.clipboard.writeText(winSel).catch(() => {
              // Ignore clipboard errors
            });
          }
          showToast('Copied selected text to clipboard.');
          return true;
        }
        return false;
      }

      const clones = effectiveSelectedAnnotations.map(cloneAnnotationDeep);
      const sysText =
        clones
          .map((a) => (a.text || '').trim())
          .filter(Boolean)
          .join('\n') || '\u200B';
      const track = {
        kind: 'annotation' as const,
        sysText,
        wroteSysClipboard: false,
        windowBlurredSinceCopy: false,
      };
      internalClipTrackRef.current = track;
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(sysText).then(
          () => {
            if (internalClipTrackRef.current === track) {
              track.wroteSysClipboard = true;
            }
          },
          () => {}
        );
      }

      pushClipboardItem({
        kind: 'annotation',
        annotation: clones[0],
        annotations: clones,
        label:
          clones.length > 1
            ? `${clones.length} Annotations`
            : `Annotation (${formatToolOrTypeLabel(clones[0].type)})`,
        timestamp: Date.now(),
      });

      if (isCut) {
        const cutCount = clones.length;
        handleDeleteAnnotations(effectiveSelectedAnnotations.map((a) => a.id));
        if (lockedTool === null) dismissContextualTab();
        setContextMenu(null);
        showToast(`Cut ${cutCount} annotation${cutCount > 1 ? 's' : ''}.`);
      } else {
        showToast(`Copied ${clones.length} annotation${clones.length > 1 ? 's' : ''}.`);
      }
      return true;
    },
    [
      activeDocTabId,
      dismissContextualTab,
      pdfDocRevision,
      textSelectCopyFormat,
      selectedAnnotations,
      lockedTool,
      handleDeleteAnnotations,
      pushClipboardItem,
      viewModeRef,
      setContextMenu,
      showToast,
    ]
  );

  const resolveVisibleCenterPage = useCallback((): number => {
    const delegates = delegatesRef.current;
    let targetPage = currentPage;
    const vpEl = delegates?.viewportRef.current ?? null;
    if (vpEl && delegates) {
      const vpRect = vpEl.getBoundingClientRect();
      const vpCenterY = vpRect.top + vpRect.height / 2;
      let bestDist = Infinity;
      for (const [pStr, pgEl] of Object.entries(delegates.pageRefs.current)) {
        if (!pgEl) continue;
        const pr = pgEl.getBoundingClientRect();
        if (vpCenterY >= pr.top && vpCenterY <= pr.bottom) {
          targetPage = Number(pStr);
          bestDist = 0;
          break;
        }
        const d = vpCenterY < pr.top ? pr.top - vpCenterY : vpCenterY - pr.bottom;
        if (d < bestDist) {
          bestDist = d;
          targetPage = Number(pStr);
        }
      }
    }
    return targetPage;
  }, [currentPage, delegatesRef]);

  const smoothCenterGroupOnPage = useCallback(
    (
      targetPage: number,
      gCx: number,
      gCy: number,
      options?: { onlyIfOffscreen?: boolean }
    ) => {
      requestAnimationFrame(() => {
        const latestDelegates = delegatesRef.current;
        const vpNow = latestDelegates?.viewportRef.current;
        const pgNow = latestDelegates?.pageRefs.current[targetPage];
        if (!vpNow || !pgNow || !latestDelegates) return;
        const vpRect = vpNow.getBoundingClientRect();
        const pgRect = pgNow.getBoundingClientRect();
        const groupClientX = pgRect.left + gCx * pgRect.width;
        const groupClientY = pgRect.top + gCy * pgRect.height;
        if (options?.onlyIfOffscreen) {
          const margin = 24;
          const isVisible =
            groupClientX >= vpRect.left + margin &&
            groupClientX <= vpRect.right - margin &&
            groupClientY >= vpRect.top + margin &&
            groupClientY <= vpRect.bottom - margin;
          if (isVisible) return;
        }
        const targetMaxPan = Math.max(0, (pgRect.width - vpNow.clientWidth) / 2);
        const basePanX =
          targetMaxPan > 0
            ? Math.max(-targetMaxPan, Math.min(targetMaxPan, latestDelegates.globalPanXRef.current))
            : 0;
        const nextPanX = Math.max(
          -targetMaxPan,
          Math.min(
            targetMaxPan,
            basePanX + (groupClientX - (vpRect.left + vpRect.width / 2))
          )
        );
        latestDelegates.globalPanXRef.current = nextPanX;
        latestDelegates.setGlobalPanX(nextPanX);
        const scrollTop = vpNow.scrollTop + (groupClientY - (vpRect.top + vpRect.height / 2));
        vpNow.scrollTo({
          top: Math.max(0, scrollTop),
          behavior: 'smooth',
        });
      });
    },
    [delegatesRef]
  );

  const handleSelectClipboardHistoryItem = useCallback(
    (item: ClipboardPayload) => {
      setClipboard(item);
      if (item.kind === 'image') {
        internalClipTrackRef.current = {
          kind: 'snapshot',
          sysText: '\u200B',
          wroteSysClipboard: false,
          windowBlurredSinceCopy: false,
        };
      } else if (item.kind === 'annotation') {
        const items = item.annotations?.length
          ? item.annotations
          : item.annotation
          ? [item.annotation]
          : [];
        const sysText =
          items
            .map((a) => (a.text || '').trim())
            .filter(Boolean)
            .join('\n') || '\u200B';
        internalClipTrackRef.current = {
          kind: 'annotation',
          sysText,
          wroteSysClipboard: false,
          windowBlurredSinceCopy: false,
        };
      } else {
        internalClipTrackRef.current = null;
      }
    },
    []
  );

  const getAnnotationItemsFromPayload = (payload: ClipboardPayload): PdfAnnotation[] =>
    payload.annotations && payload.annotations.length > 0
      ? payload.annotations
      : payload.annotation
      ? [payload.annotation]
      : [];

  const pasteAtCursor = useCallback(
    (item?: ClipboardPayload): boolean => {
      if (isReadOnlyRef?.current) return false;
      setClipboardModalOpen(false);
      const activeClip = item !== undefined ? item : clipboard;
      if (!activeClip) return false;
      if (item !== undefined) {
        handleSelectClipboardHistoryItem(item);
      }

      if (activeClip.kind === 'text' && activeClip.text) {
        armExternalPlainTextTypewriter(activeClip.text);
        return true;
      }

      if (activeClip.kind === 'image' && activeClip.imageDataUrl) {
        const targetPage = resolveVisibleCenterPage();
        const dim =
          pageDimensionsRef.current[targetPage] ||
          pageDimensions[targetPage] ||
          pageDimensions[currentPage] || { width: 612, height: 792 };
        setPendingTypewriterText(null);
        setSelectedAnnotationIds([]);
        setPendingCursorPaste({
          kind: 'external-image',
          imageDataUrl: activeClip.imageDataUrl,
          widthPt: activeClip.pdfWidth || Math.round(dim.width * 0.25),
          heightPt: activeClip.pdfHeight || Math.round(dim.height * 0.16),
        });
        showToast('Snapshot ready — click anywhere on a page to place.');
        return true;
      }

      if (activeClip.kind === 'annotation') {
        const itemsToPaste = getAnnotationItemsFromPayload(activeClip);
        if (itemsToPaste.length === 0) return false;
        setPendingTypewriterText(null);
        setSelectedAnnotationIds([]);
        setPendingCursorPaste({
          kind: 'annotations',
          items: itemsToPaste.map(cloneAnnotationDeep),
          sourcePageNumber: itemsToPaste[0].pageNumber,
        });
        showToast(
          itemsToPaste.length === 1
            ? 'Click anywhere on a page to paste item.'
            : `Click anywhere on a page to paste ${itemsToPaste.length} items.`
        );
        return true;
      }

      return false;
    },
    [
      armExternalPlainTextTypewriter,
      clipboard,
      currentPage,
      handleSelectClipboardHistoryItem,
      pageDimensions,
      pageDimensionsRef,
      resolveVisibleCenterPage,
      setClipboardModalOpen,
      setPendingTypewriterText,
      setSelectedAnnotationIds,
      showToast,
    ]
  );

  const pasteInPlace = useCallback(
    (item?: ClipboardPayload, targetPageOverride?: number): boolean => {
      if (isReadOnlyRef?.current) return false;
      setClipboardModalOpen(false);
      const activeClip = item !== undefined ? item : clipboard;
      if (!activeClip || activeClip.kind !== 'annotation') return false;
      if (item !== undefined) {
        handleSelectClipboardHistoryItem(item);
      }

      const itemsToPaste = getAnnotationItemsFromPayload(activeClip);
      if (itemsToPaste.length === 0) return false;

      const targetPage = targetPageOverride ?? resolveVisibleCenterPage();
      const gb = getGroupBoundsNorm(itemsToPaste);
      const gCx = (gb.minX + gb.maxX) / 2;
      const gCy = (gb.minY + gb.maxY) / 2;
      const now = Date.now();
      const pasted = itemsToPaste.map((annot, idx) =>
        shiftAndCloneAnnotation(
          annot,
          targetPage,
          0,
          0,
          `annot-paste-${now}-${idx}-${Math.random().toString(36).slice(2, 5)}`,
          now
        )
      );
      setPendingCursorPaste(null);
      setPendingTypewriterText(null);
      recordHistory();
      setAnnotations((prev) => [...prev, ...pasted]);
      handleSelectAnnotations(pasted.map((p) => p.id));
      showToast(
        `Pasted ${pasted.length} item${pasted.length > 1 ? 's' : ''} in place on Page ${targetPage}.`
      );
      smoothCenterGroupOnPage(targetPage, gCx, gCy, { onlyIfOffscreen: true });
      return true;
    },
    [
      clipboard,
      handleSelectAnnotations,
      handleSelectClipboardHistoryItem,
      recordHistory,
      resolveVisibleCenterPage,
      setAnnotations,
      setClipboardModalOpen,
      setPendingTypewriterText,
      showToast,
      smoothCenterGroupOnPage,
    ]
  );

  const pasteInView = useCallback(
    (item?: ClipboardPayload, targetPageOverride?: number): boolean => {
      if (isReadOnlyRef?.current) return false;
      setClipboardModalOpen(false);
      const activeClip = item !== undefined ? item : clipboard;
      if (!activeClip || activeClip.kind !== 'annotation') return false;
      if (item !== undefined) {
        handleSelectClipboardHistoryItem(item);
      }

      const itemsToPaste = getAnnotationItemsFromPayload(activeClip);
      if (itemsToPaste.length === 0) return false;

      const delegates = delegatesRef.current;
      const vpEl = delegates?.viewportRef.current ?? null;
      const targetPage = targetPageOverride ?? resolveVisibleCenterPage();
      const gb = getGroupBoundsNorm(itemsToPaste);
      const gCy = (gb.minY + gb.maxY) / 2;

      let targetCy = gCy;
      const pgEl = delegates?.pageRefs.current[targetPage];
      if (vpEl && pgEl) {
        const vpRect = vpEl.getBoundingClientRect();
        const pgRect = pgEl.getBoundingClientRect();
        if (pgRect.height > 1) {
          const vpCenterY = vpRect.top + vpRect.height / 2;
          targetCy = Math.max(0.02, Math.min(0.98, (vpCenterY - pgRect.top) / pgRect.height));
        }
      }
      const dy = Math.max(-gb.minY, Math.min(1 - gb.maxY, targetCy - gCy));
      const now = Date.now();
      const pasted = itemsToPaste.map((annot, idx) =>
        shiftAndCloneAnnotation(
          annot,
          targetPage,
          0,
          dy,
          `annot-paste-${now}-${idx}-${Math.random().toString(36).slice(2, 5)}`,
          now
        )
      );
      setPendingCursorPaste(null);
      setPendingTypewriterText(null);
      recordHistory();
      setAnnotations((prev) => [...prev, ...pasted]);
      handleSelectAnnotations(pasted.map((p) => p.id));
      showToast(
        `Pasted ${pasted.length} item${pasted.length > 1 ? 's' : ''} in view on Page ${targetPage}.`
      );
      return true;
    },
    [
      clipboard,
      delegatesRef,
      handleSelectAnnotations,
      handleSelectClipboardHistoryItem,
      recordHistory,
      resolveVisibleCenterPage,
      setAnnotations,
      setClipboardModalOpen,
      setPendingTypewriterText,
      showToast,
    ]
  );

  const pasteAtPoint = useCallback(
    (targetPage: number, normX: number, normY: number, item?: ClipboardPayload): boolean => {
      if (isReadOnlyRef?.current) return false;
      const activeClip = item !== undefined ? item : clipboard;
      if (!activeClip) return false;
      if (item !== undefined) {
        handleSelectClipboardHistoryItem(item);
      }

      if (activeClip.kind === 'text' && activeClip.text) {
        armExternalPlainTextTypewriter(activeClip.text);
        return true;
      }

      if (activeClip.kind === 'image' && activeClip.imageDataUrl) {
        const dim = pageDimensionsRef.current[targetPage] || { width: 612, height: 792 };
        const widthPt = activeClip.pdfWidth || Math.round(dim.width * 0.25);
        const heightPt = activeClip.pdfHeight || Math.round(dim.height * 0.16);
        const wNorm = Math.min(0.95, widthPt / Math.max(1, dim.width));
        const hNorm = Math.min(0.95, heightPt / Math.max(1, dim.height));
        const xNorm = Math.max(0, Math.min(1 - wNorm, normX - wNorm / 2));
        const yNorm = Math.max(0, Math.min(1 - hNorm, normY - hNorm / 2));
        const id = `annot-paste-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        setPendingCursorPaste(null);
        setPendingTypewriterText(null);
        recordHistory();
        setAnnotations((prev) => [
          ...prev,
          {
            id,
            type: 'image-stamp',
            pageNumber: targetPage,
            x: xNorm,
            y: yNorm,
            width: wNorm,
            height: hNorm,
            imageDataUrl: activeClip.imageDataUrl,
            style: { ...activeStyle },
            createdAt: Date.now(),
          },
        ]);
        handleSelectAnnotations([id]);
        showToast(`Placed image on Page ${targetPage}.`);
        return true;
      }

      if (activeClip.kind === 'annotation') {
        const itemsToPaste = getAnnotationItemsFromPayload(activeClip);
        if (itemsToPaste.length === 0) return false;
        const gb = getGroupBoundsNorm(itemsToPaste);
        const gCx = (gb.minX + gb.maxX) / 2;
        const gCy = (gb.minY + gb.maxY) / 2;
        const dx = Math.max(-gb.minX, Math.min(1 - gb.maxX, normX - gCx));
        const dy = Math.max(-gb.minY, Math.min(1 - gb.maxY, normY - gCy));
        const now = Date.now();
        const pasted = itemsToPaste.map((annot, idx) =>
          shiftAndCloneAnnotation(
            annot,
            targetPage,
            dx,
            dy,
            `annot-paste-${now}-${idx}-${Math.random().toString(36).slice(2, 5)}`,
            now
          )
        );
        setPendingCursorPaste(null);
        setPendingTypewriterText(null);
        recordHistory();
        setAnnotations((prev) => [...prev, ...pasted]);
        handleSelectAnnotations(pasted.map((p) => p.id));
        showToast(
          `Pasted ${pasted.length} item${pasted.length > 1 ? 's' : ''} onto Page ${targetPage}.`
        );
        return true;
      }

      return false;
    },
    [
      activeStyle,
      armExternalPlainTextTypewriter,
      clipboard,
      handleSelectAnnotations,
      handleSelectClipboardHistoryItem,
      pageDimensionsRef,
      recordHistory,
      setAnnotations,
      setPendingTypewriterText,
      showToast,
    ]
  );

  const executeInternalClipboardPaste = useCallback(
    (_forceCursor: boolean, overridePayload?: ClipboardPayload | null): boolean => {
      if (isReadOnlyRef?.current) return false;
      const activeClip = overridePayload !== undefined ? overridePayload : clipboard;
      if (!activeClip) return false;

      if (activeClip.kind === 'text' && activeClip.text) {
        armExternalPlainTextTypewriter(activeClip.text);
        return true;
      }

      if (activeClip.kind === 'image' && activeClip.imageDataUrl) {
        const dim = pageDimensions[currentPage] || { width: 612, height: 792 };
        setPendingTypewriterText(null);
        setSelectedAnnotationIds([]);
        setPendingCursorPaste({
          kind: 'external-image',
          imageDataUrl: activeClip.imageDataUrl,
          widthPt: activeClip.pdfWidth || Math.round(dim.width * 0.25),
          heightPt: activeClip.pdfHeight || Math.round(dim.height * 0.16),
        });
        showToast('Snapshot ready — click anywhere on a page to place.');
        return true;
      }

      if (activeClip.kind === 'annotation') {
        const itemsToPaste = getAnnotationItemsFromPayload(activeClip);
        if (itemsToPaste.length === 0) return false;

        setPendingTypewriterText(null);
        setSelectedAnnotationIds([]);
        setPendingCursorPaste({
          kind: 'annotations',
          items: itemsToPaste.map(cloneAnnotationDeep),
          sourcePageNumber: itemsToPaste[0].pageNumber,
        });
        showToast(
          itemsToPaste.length === 1
            ? 'Click anywhere on a page to paste item.'
            : `Click anywhere on a page to paste ${itemsToPaste.length} items.`
        );
        return true;
      }

      return false;
    },
    [
      clipboard,
      currentPage,
      pageDimensions,
      armExternalPlainTextTypewriter,
      setPendingTypewriterText,
      setSelectedAnnotationIds,
      showToast,
    ]
  );

  const handlePlaceCursorPaste = useCallback(
    (targetPage: number, normX: number, normY: number) => {
      if (isReadOnlyRef?.current) return;
      if (!pendingCursorPaste) return;
      if (pendingCursorPaste.kind === 'external-image') {
        const dim = pageDimensionsRef.current[targetPage] || { width: 612, height: 792 };
        const wNorm = Math.min(0.95, pendingCursorPaste.widthPt / Math.max(1, dim.width));
        const hNorm = Math.min(0.95, pendingCursorPaste.heightPt / Math.max(1, dim.height));
        const xNorm = Math.max(0, Math.min(1 - wNorm, normX - wNorm / 2));
        const yNorm = Math.max(0, Math.min(1 - hNorm, normY - hNorm / 2));
        const id = `annot-paste-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        recordHistory();
        setAnnotations((prev) => [
          ...prev,
          {
            id,
            type: 'image-stamp',
            pageNumber: targetPage,
            x: xNorm,
            y: yNorm,
            width: wNorm,
            height: hNorm,
            imageDataUrl: pendingCursorPaste.imageDataUrl,
            style: { ...activeStyle },
            createdAt: Date.now(),
          },
        ]);
        handleSelectAnnotations([id]);
        setPendingCursorPaste(null);
        showToast(`Placed image on Page ${targetPage}.`);
        return;
      }

      const items = pendingCursorPaste.items;
      if (items.length === 0) {
        setPendingCursorPaste(null);
        return;
      }
      const gb = getGroupBoundsNorm(items);
      const gCx = (gb.minX + gb.maxX) / 2;
      const gCy = (gb.minY + gb.maxY) / 2;
      const dx = Math.max(-gb.minX, Math.min(1 - gb.maxX, normX - gCx));
      const dy = Math.max(-gb.minY, Math.min(1 - gb.maxY, normY - gCy));
      const now = Date.now();
      const pasted = items.map((item, idx) =>
        shiftAndCloneAnnotation(
          item,
          targetPage,
          dx,
          dy,
          `annot-paste-${now}-${idx}-${Math.random().toString(36).slice(2, 5)}`,
          now
        )
      );
      recordHistory();
      setAnnotations((prev) => [...prev, ...pasted]);
      handleSelectAnnotations(pasted.map((p) => p.id));
      setPendingCursorPaste(null);
      showToast(`Pasted ${pasted.length} item${pasted.length > 1 ? 's' : ''} onto Page ${targetPage}.`);
    },
    [
      pendingCursorPaste,
      activeStyle,
      handleSelectAnnotations,
      pageDimensionsRef,
      recordHistory,
      setAnnotations,
      showToast,
    ]
  );

  const handlePasteClipboard = () => {
    setClipboardModalOpen(false);
    executeInternalClipboardPaste(false);
  };

  const handlePasteClipboardHistoryItem = (item: ClipboardPayload) => {
    handleSelectClipboardHistoryItem(item);
    setClipboardModalOpen(false);
    executeInternalClipboardPaste(false, item);
  };

  const handleRemoveClipboardHistoryItem = (itemToRemove: ClipboardPayload) => {
    setClipboardHistory((prev) => {
      const next = prev.filter((item) =>
        itemToRemove.id ? item.id !== itemToRemove.id : item.timestamp !== itemToRemove.timestamp
      );
      if (
        clipboard &&
        (itemToRemove.id
          ? clipboard.id === itemToRemove.id
          : clipboard.timestamp === itemToRemove.timestamp)
      ) {
        setClipboard(next[0] ?? null);
      }
      return next;
    });
  };

  const handleClearClipboardHistory = () => {
    setClipboardHistory([]);
    setClipboard(null);
  };

  // Track window blur so stale system clipboard contents after switching apps are properly treated as external
  useEffect(() => {
    const onBlur = () => {
      if (internalClipTrackRef.current) {
        internalClipTrackRef.current.windowBlurredSinceCopy = true;
      }
    };
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, []);

  // Native Paste Listener (handles external images, external plain text -> typewriter preview, internal Ctrl+V)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const targetEl = e.target as HTMLElement | null;
      const tag = targetEl?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || targetEl?.isContentEditable) {
        lastPasteKeyRef.current.handled = true;
        return;
      }
      if (
        rotateModalOpen ||
        pageModalMode !== null ||
        signatureStampsModalScope !== null ||
        fixScanModalOpen ||
        ocrOptionsModalOpen ||
        snapSettingsOpen ||
        closeConfirmModalOpen ||
        adjustSnapModalOpen ||
        presetModalOpen ||
        capListModalTool !== null ||
        savedTextModalOpen
      ) {
        return;
      }

      lastPasteKeyRef.current.handled = true;

      if (clipboardModalOpen) {
        setClipboardModalOpen(false);
      }

      const items = Array.from(e.clipboardData?.items || []);
      const files = Array.from(e.clipboardData?.files || []);
      let imageBlob: Blob | null = null;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          imageBlob = item.getAsFile();
          if (imageBlob) break;
        }
      }
      if (!imageBlob) {
        for (const file of files) {
          if (file.type.startsWith('image/')) {
            imageBlob = file;
            break;
          }
        }
      }
      if (imageBlob) {
        e.preventDefault();
        armExternalImageBlob(imageBlob);
        return;
      }

      const plainText = e.clipboardData?.getData('text/plain') || '';
      const track = internalClipTrackRef.current;
      const hasInternalAnnot =
        clipboard?.kind === 'annotation' &&
        ((clipboard.annotations && clipboard.annotations.length > 0) || Boolean(clipboard.annotation));
      const hasInternalSnapshot = clipboard?.kind === 'image' && Boolean(clipboard.imageDataUrl);

      const normalizeClipboardNewlines = (s: string) =>
        s.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      const normalizedPlainText = normalizeClipboardNewlines(plainText);
      const normalizedTrackText = track ? normalizeClipboardNewlines(track.sysText) : '';
      const isExternalPlainText =
        plainText.length > 0 &&
        ((!hasInternalAnnot && !hasInternalSnapshot) ||
          !track ||
          (track.wroteSysClipboard && normalizedPlainText !== normalizedTrackText) ||
          (!track.wroteSysClipboard &&
            track.windowBlurredSinceCopy &&
            normalizedPlainText !== normalizedTrackText));

      if (isExternalPlainText) {
        e.preventDefault();
        armExternalPlainTextTypewriter(plainText);
        return;
      }

      if (executeInternalClipboardPaste(false)) {
        e.preventDefault();
      }
    };

    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [
    rotateModalOpen,
    pageModalMode,
    signatureStampsModalScope,
    clipboardModalOpen,
    setClipboardModalOpen,
    fixScanModalOpen,
    ocrOptionsModalOpen,
    snapSettingsOpen,
    closeConfirmModalOpen,
    adjustSnapModalOpen,
    presetModalOpen,
    capListModalTool,
    savedTextModalOpen,
    clipboard,
    armExternalImageBlob,
    armExternalPlainTextTypewriter,
    executeInternalClipboardPaste,
  ]);

  return {
    annotations,
    setAnnotations,
    annotationsRef,
    undoStack,
    setUndoStack,
    undoStackRef,
    redoStack,
    setRedoStack,
    redoStackRef,
    structuralUndoStatus,
    selectedAnnotationIds,
    setSelectedAnnotationIds,
    selectedAnnotationIdsRef,
    selectedAnnotations,
    richTextSelection,
    setRichTextSelection,
    richTextRangeStyle,
    richTextMixedKeys,
    richTextResolvedRunStyles,
    pendingUndoRedoQueueRef,
    jumpToPageRef,
    recordHistory,
    commitAnnotationsEdit,
    discardEmptyTypewriter,
    pushStructuralUndoPoint,
    rollbackStructuralUndoPoint,
    pushFlatParagraphMetadataUndoPoint,
    handleUndoSteps,
    handleRedoSteps,
    handleUndo,
    handleUndoRef,
    handleRedo,
    undoStackForControls,
    redoStackForControls,
    clipboard,
    setClipboard,
    clipboardHistory,
    setClipboardHistory,
    pushClipboardItem,
    pendingCursorPaste,
    setPendingCursorPaste,
    internalClipTrackRef,
    lastPasteKeyRef,
    handleSelectAnnotations,
    handleAddAnnotation,
    handleUpdateAnnotation,
    handleBatchUpdateAnnotations,
    handleDeleteAnnotations,
    handleCanvasManualTextEdit,
    handleCanvasDeleteAnnotation,
    handleCanvasAnnotationContextMenu,
    handleCanvasSnapshotCaptured,
    handleCanvasTextCopied,
    handleUpdateStyle,
    handleApplyFillFormFieldStyle,
    handleRichTextShortcut,
    handleChangeTextCase,
    handleToggleTextList,
    handleAdjustTextIndent,
    handleAlignSelected,
    handleNudgeStepChange,
    handleReorderSelected,
    handleDuplicateSelected,
    performCopyOrCut,
    executeInternalClipboardPaste,
    pasteAtCursor,
    pasteInPlace,
    pasteInView,
    pasteAtPoint,
    handlePlaceCursorPaste,
    handlePasteClipboard,
    handleSelectClipboardHistoryItem,
    handlePasteClipboardHistoryItem,
    handleRemoveClipboardHistoryItem,
    handleClearClipboardHistory,
  };
}
