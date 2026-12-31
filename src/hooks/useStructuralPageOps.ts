import React, { useCallback, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { PDFDocument } from 'pdf-lib';
import {
  parseDetachedTabStateJson,
  stripInsertRestoreMetaFromTabStateJson,
  type DetachedSourceRestoreInfo,
  type DeskewJobState,
  type DeskewRunDiagnostics,
  type DistanceScale,
  type DocumentViewMode,
  type ExportDiagnosticReport,
  type ExportSanitizationSummary,
  type FitMode,
  type ImportedPageGroup,
  type MeasureSettings,
  type OcrPageState,
  type OcrResultBlock,
  type OcrRunDiagnostics,
  type PageDimension,
  type PageQueue,
  type PageTriageInfo,
  type PdfAnnotation,
  type PdfDocumentTab,
  type PrintHistoryEntry,
  type RevDateModalState,
  type SearchMatch,
  type StructuralCacheOp,
  type StructuralUndoPayload,
  type UndoHistoryEntry,
  type VectorLineSnapTarget,
  type ViewHistoryEntry,
  type ZoomMode,
} from '../types/pdf';
import { getOcrGeometryEngine } from '../utils/ocrEngine';
import { exportPdfWithHezProject, loadPdfOrHezProject } from '../utils/hezProject';
import { PdfPasswordCancelledError } from '../utils/pdfSanitizer';
import { invalidateDocSnapTargets } from '../utils/snapTargetQueue';
import { pageRenderCache } from '../utils/pageRenderCache';
import { releaseLazyPdfJsDocForTab } from '../utils/pdfJsLazyLoader';
import { deleteUndoBlobs, makeUndoBlobKey } from '../utils/undoBlobStore';
import { extractTabStateForStorage } from '../utils/workspacePersistence';
import {
  deletePdfPages,
  extractPdfPages,
  flattenAnnotationsToPdf,
  insertBlankPdfPage,
  mergeExternalPdf,
  mergeExternalPdfsAtPosition,
  parsePageRange,
  reorderPdfPages,
  resizePdfPage,
} from '../utils/pdfOperations';
import {
  collapseAutoSplitGroups,
  normalizeImportedPageGroups,
  remapPageGroupsOnExtract,
  remapPageGroupsOnReorder,
  remapRecordOnPageMap,
  sanitizeContiguousStacks,
  shiftPageGroupsOnDelete,
  shiftPageGroupsOnInsert,
  shiftRecordOnDelete,
  shiftRecordOnInsert,
  splitPageGroupToSinglePages,
} from '../utils/pageGroups';
import {
  remapPageQueuesOnExtract,
  remapPageQueuesOnReorder,
  shiftPageQueuesOnDelete,
  shiftPageQueuesOnInsert,
} from '../utils/pageQueues';
import {
  clearBlueprintSheetMetaCache,
  getCachedBlueprintSheetMeta,
} from '../utils/blueprintSheetIndex';
import {
  type SplitExportEntry,
  type SplitExportProgress,
  type SplitExportResult,
  buildSmartExtractFilename,
  exportIndividualPdfs,
} from '../utils/splitPdfExport';
import { clearPageDataHubRevision } from '../utils/pageDataHub';
import {
  type DesktopOpenedFile,
  type NativeDialogOverlayState,
  dirnameFromPath,
  getDesktopBridge,
} from '../utils/desktopBridge';
import {
  type BrowserFileSystemFileHandle,
  type WindowWithFileSavePicker,
  cloneAnnotationDeep,
  collectStructuralBlobKeys,
  inspectPdfPageCountAndDimensionsFromBytes,
  savePersistedSessionMeta,
  savePersistedTabBinary,
  savePersistedTabState,
} from '../utils/appHelpers';

export interface LinkPreviewModalState {
  tabId: string;
  targetPage: number;
  targetYNorm?: number;
  sheetLabel?: string | null;
  launchNonce?: number;
}

/**
 * Maps a 1-indexed page number across a sorted ascending list of deleted 1-indexed pages.
 * Returns `null` if `pageNum` itself was deleted; otherwise returns `pageNum - count(d < pageNum)`.
 */
export function remapPageNumberOnDelete(
  pageNum: number,
  deletedSorted: number[]
): number | null {
  let deletedBefore = 0;
  for (let i = 0; i < deletedSorted.length; i++) {
    const d = deletedSorted[i];
    if (i > 0 && d === deletedSorted[i - 1]) continue;
    if (d === pageNum) return null;
    if (d < pageNum) {
      deletedBefore += 1;
    } else {
      break;
    }
  }
  return pageNum - deletedBefore;
}

function areViewHistoryEntriesNearlyEqual(
  a: ViewHistoryEntry,
  b: ViewHistoryEntry
): boolean {
  if (a.pageNumber !== b.pageNumber) return false;
  const scaleDeltaRatio =
    Math.abs(a.scale - b.scale) / Math.max(0.1, Math.min(a.scale, b.scale));
  return (
    scaleDeltaRatio < 0.05 &&
    Math.abs(a.centerXNorm - b.centerXNorm) < 0.02 &&
    Math.abs(a.centerYNorm - b.centerYNorm) < 0.02
  );
}

export function remapViewHistoryBucketOnDelete(
  bucket: { entries: ViewHistoryEntry[]; index: number },
  deletedSorted: number[]
): { entries: ViewHistoryEntry[]; index: number } {
  const { entries, index } = bucket;
  if (entries.length === 0 || deletedSorted.length === 0) {
    return bucket;
  }
  const origIndex = Math.max(0, Math.min(entries.length - 1, index));
  const nextEntries: ViewHistoryEntry[] = [];
  let nextIndex = -1;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const mappedPage = remapPageNumberOnDelete(entry.pageNumber, deletedSorted);
    if (mappedPage === null) {
      // Dropped entry; if i === origIndex, nextIndex remains on the nearest surviving prior entry.
      continue;
    }
    const remapped: ViewHistoryEntry =
      mappedPage === entry.pageNumber ? entry : { ...entry, pageNumber: mappedPage };
    const prevKept = nextEntries.length > 0 ? nextEntries[nextEntries.length - 1] : null;
    if (prevKept && areViewHistoryEntriesNearlyEqual(prevKept, remapped)) {
      if (i <= origIndex) {
        nextIndex = nextEntries.length - 1;
      }
      continue;
    }
    nextEntries.push(remapped);
    if (i <= origIndex) {
      nextIndex = nextEntries.length - 1;
    }
  }

  if (nextEntries.length === 0) {
    return { entries: [], index: -1 };
  }
  if (nextIndex < 0) {
    nextIndex = 0;
  } else if (nextIndex >= nextEntries.length) {
    nextIndex = nextEntries.length - 1;
  }
  return { entries: nextEntries, index: nextIndex };
}

export interface UseStructuralPageOpsParams {
  activeDocTabId: string | null;
  activeDocTabIdRef: React.MutableRefObject<string | null>;
  docTabsRef: React.MutableRefObject<PdfDocumentTab[]>;
  setDocTabs: React.Dispatch<React.SetStateAction<PdfDocumentTab[]>>;
  pdfBytes: Uint8Array | null;
  setPdfBytes: React.Dispatch<React.SetStateAction<Uint8Array | null>>;
  pdfBytesRef: React.MutableRefObject<Uint8Array | null>;
  pdfDocForBytesRef: React.MutableRefObject<Uint8Array | null>;
  setPdfDoc: React.Dispatch<React.SetStateAction<PDFDocumentProxy | null>>;
  pdfDocRevision: number;
  setPdfDocRevision: React.Dispatch<React.SetStateAction<number>>;
  originalRawPdfBytes: Uint8Array | null;
  setOriginalRawPdfBytes: React.Dispatch<React.SetStateAction<Uint8Array | null>>;
  originalRawPdfBytesRef: React.MutableRefObject<Uint8Array | null>;
  fileName: string;
  numPages: number;
  setNumPages: React.Dispatch<React.SetStateAction<number>>;
  currentPage: number;
  setCurrentPage: React.Dispatch<React.SetStateAction<number>>;
  currentPageRef: React.MutableRefObject<number>;
  scale: number;
  fitMode: FitMode;
  zoomMode: ZoomMode;
  viewMode: DocumentViewMode;
  viewModeUserOverridden: boolean;
  previousViewMode?: 'default' | 'blueprint';
  distanceScale: DistanceScale;
  measureSettings: MeasureSettings;
  printHistory: PrintHistoryEntry[];
  annotations: PdfAnnotation[];
  setAnnotations: React.Dispatch<React.SetStateAction<PdfAnnotation[]>>;
  annotationsRef: React.MutableRefObject<PdfAnnotation[]>;
  setSelectedAnnotationIds: React.Dispatch<React.SetStateAction<string[]>>;
  undoStackRef: React.MutableRefObject<UndoHistoryEntry[]>;
  redoStackRef: React.MutableRefObject<UndoHistoryEntry[]>;
  setUndoStack: React.Dispatch<React.SetStateAction<UndoHistoryEntry[]>>;
  setRedoStack: React.Dispatch<React.SetStateAction<UndoHistoryEntry[]>>;
  ocrBlocks: OcrResultBlock[];
  setOcrBlocks: React.Dispatch<React.SetStateAction<OcrResultBlock[]>>;
  ocrBlocksRef: React.MutableRefObject<OcrResultBlock[]>;
  ocrPageMeta: Record<number, OcrPageState>;
  setOcrPageMeta: React.Dispatch<React.SetStateAction<Record<number, OcrPageState>>>;
  ocrPageMetaRef: React.MutableRefObject<Record<number, OcrPageState>>;
  detectedLinesByPage: Record<number, VectorLineSnapTarget[]>;
  setDetectedLinesByPage: React.Dispatch<
    React.SetStateAction<Record<number, VectorLineSnapTarget[]>>
  >;
  detectedLinesByPageRef: React.MutableRefObject<Record<number, VectorLineSnapTarget[]>>;
  pageDimensions: Record<number, PageDimension>;
  setPageDimensions: React.Dispatch<React.SetStateAction<Record<number, PageDimension>>>;
  pageDimensionsRef: React.MutableRefObject<Record<number, PageDimension>>;
  importedPageGroups: ImportedPageGroup[];
  setImportedPageGroups: React.Dispatch<React.SetStateAction<ImportedPageGroup[]>>;
  importedPageGroupsRef: React.MutableRefObject<ImportedPageGroup[]>;
  pagesAutoSplitByTabRef: React.MutableRefObject<Record<string, boolean>>;
  pageQueues: PageQueue[];
  setPageQueues: React.Dispatch<React.SetStateAction<PageQueue[]>>;
  pageQueuesRef: React.MutableRefObject<PageQueue[]>;
  activePageQueueId: string | null;
  setActivePageQueueId: React.Dispatch<React.SetStateAction<string | null>>;
  activePageQueueIdRef: React.MutableRefObject<string | null>;
  deskewJobsByTab: Record<string, DeskewJobState>;
  setPageTriageByPage: React.Dispatch<React.SetStateAction<Record<number, PageTriageInfo>>>;
  setSearchMatches: React.Dispatch<React.SetStateAction<SearchMatch[]>>;
  setDeskewDiagnosticsByTab: React.Dispatch<
    React.SetStateAction<Record<string, Record<number, DeskewRunDiagnostics>>>
  >;
  setOcrDiagnosticsByTab: React.Dispatch<
    React.SetStateAction<Record<string, Record<number, OcrRunDiagnostics>>>
  >;
  setPrevOcrDiagnosticsByTab: React.Dispatch<
    React.SetStateAction<Record<string, Record<number, OcrRunDiagnostics>>>
  >;
  pageTransformHistoryByTabRef: React.MutableRefObject<
    Record<
      string,
      Record<
        number,
        { coarseDeg: number; manualDeg: number; isDeskewed: boolean; isColorCleaned: boolean }
      >
    >
  >;
  setPageTransformRevision: React.Dispatch<React.SetStateAction<number>>;
  setIsBusy: React.Dispatch<React.SetStateAction<boolean>>;
  setPageModalMode: React.Dispatch<
    React.SetStateAction<'insert' | 'delete' | 'extract' | null>
  >;
  setInsertionModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setSnapSettingsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setVirtualWindow: React.Dispatch<React.SetStateAction<{ start: number; end: number }>>;
  setFloatingWindowResetNonce: React.Dispatch<React.SetStateAction<number>>;
  setExportSanitizationNotice: React.Dispatch<
    React.SetStateAction<ExportSanitizationSummary | null>
  >;
  setExportDiagnostic: React.Dispatch<React.SetStateAction<ExportDiagnosticReport | null>>;
  savedFileHandleByTabRef: React.MutableRefObject<Record<string, BrowserFileSystemFileHandle>>;
  tabScrollMapRef: React.MutableRefObject<Record<string, { left: number; top: number }>>;
  showToast: (msg: string, action?: { label: string; onClick: () => void } | null) => void;
  cancelOcrJobForTab: (tabId: string | null) => void;
  awaitTabSanitizationIfPending: (
    tabId: string | null,
    actionLabel: string
  ) => Promise<Uint8Array | null>;
  pushStructuralUndoPoint: (params: {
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
  }) => Promise<StructuralUndoPayload | null>;
  rollbackStructuralUndoPoint: (tabId: string | null, blobKey: string | null) => void;
  requestPdfPassword: (targetFileName: string) => (isRetry: boolean) => Promise<string | null>;
  rotatePagesInternal: (
    targetPagesRaw: number[],
    delta: number,
    toastLabel?: string
  ) => Promise<boolean>;
  buildActiveTabSnapshot: (tabsList: PdfDocumentTab[]) => PdfDocumentTab[];
  hydrateTabToWorkspace: (tab: PdfDocumentTab) => void;
  markTabClean: (
    tabId: string,
    snapshot?: {
      pdfBytes: Uint8Array | null;
      annotations: PdfAnnotation[];
      ocrBlocks: OcrResultBlock[];
      pageQueues: PageQueue[];
    }
  ) => void;
  triggerDownload: (bytes: Uint8Array, outName: string) => void;
  buildExportDiagnosticReport: (
    operation: 'export-pdf' | 'extract-export',
    err: unknown,
    baseStepLogs: string[],
    ctx: {
      fileName: string;
      pageCount: number;
      pdfByteLength: number;
      annotations: PdfAnnotation[];
    }
  ) => ExportDiagnosticReport;
  setNativeDialogOverlay?: React.Dispatch<React.SetStateAction<NativeDialogOverlayState>>;
  ensureTabBytesSyncedFromRust?: (tabId: string | null) => Promise<Uint8Array | null>;
  markTabRustDocAhead?: (tabId: string) => void;
  bgSanitizePromisesRef?: React.MutableRefObject<Record<string, Promise<Uint8Array | null>>>;
  viewHistoryByTabRef: React.MutableRefObject<
    Record<string, { entries: ViewHistoryEntry[]; index: number }>
  >;
  setTabViewHistory: (tabId: string, entries: ViewHistoryEntry[], index: number) => void;
  linkPreviewStateRef: React.MutableRefObject<LinkPreviewModalState | null>;
  setLinkPreviewState: React.Dispatch<React.SetStateAction<LinkPreviewModalState | null>>;
  setRevDateModalStateForTab: (
    tabId: string | null | undefined,
    valueOrUpdater: React.SetStateAction<RevDateModalState>
  ) => void;
  setRevDateLoadingPage: React.Dispatch<React.SetStateAction<number | null>>;
  isReadOnlyRef?: React.MutableRefObject<boolean>;
}

export function useStructuralPageOps(params: UseStructuralPageOpsParams) {
  const [pageOpActivityStatus, setPageOpActivityStatus] = useState<string | null>(null);
  const {
    isReadOnlyRef,
    activeDocTabId,
    activeDocTabIdRef,
    docTabsRef,
    setDocTabs,
    pdfBytes,
    setPdfBytes,
    pdfBytesRef,
    pdfDocForBytesRef,
    setPdfDoc,
    pdfDocRevision,
    setPdfDocRevision,
    originalRawPdfBytes,
    setOriginalRawPdfBytes,
    originalRawPdfBytesRef,
    fileName,
    numPages,
    setNumPages,
    currentPage,
    setCurrentPage,
    currentPageRef,
    scale,
    fitMode,
    zoomMode,
    viewMode,
    viewModeUserOverridden,
    previousViewMode,
    distanceScale,
    measureSettings,
    printHistory,
    annotations,
    setAnnotations,
    annotationsRef,
    setSelectedAnnotationIds,
    undoStackRef,
    redoStackRef,
    setUndoStack,
    setRedoStack,
    ocrBlocks,
    setOcrBlocks,
    ocrBlocksRef,
    ocrPageMeta,
    setOcrPageMeta,
    ocrPageMetaRef,
    detectedLinesByPage,
    setDetectedLinesByPage,
    detectedLinesByPageRef,
    pageDimensions,
    setPageDimensions,
    pageDimensionsRef,
    importedPageGroups,
    setImportedPageGroups,
    importedPageGroupsRef,
    pagesAutoSplitByTabRef,
    pageQueues,
    setPageQueues,
    pageQueuesRef,
    activePageQueueId,
    setActivePageQueueId,
    activePageQueueIdRef,
    deskewJobsByTab,
    setPageTriageByPage,
    setSearchMatches,
    setDeskewDiagnosticsByTab,
    setOcrDiagnosticsByTab,
    setPrevOcrDiagnosticsByTab,
    pageTransformHistoryByTabRef,
    setPageTransformRevision,
    setIsBusy,
    setPageModalMode,
    setInsertionModalOpen,
    setSnapSettingsOpen,
    setVirtualWindow,
    setFloatingWindowResetNonce,
    setExportSanitizationNotice,
    setExportDiagnostic,
    savedFileHandleByTabRef,
    tabScrollMapRef,
    showToast,
    cancelOcrJobForTab,
    awaitTabSanitizationIfPending,
    pushStructuralUndoPoint,
    rollbackStructuralUndoPoint,
    requestPdfPassword,
    rotatePagesInternal,
    buildActiveTabSnapshot,
    hydrateTabToWorkspace,
    markTabClean,
    triggerDownload,
    buildExportDiagnosticReport,
    setNativeDialogOverlay,
    ensureTabBytesSyncedFromRust,
    markTabRustDocAhead,
    bgSanitizePromisesRef,
    viewHistoryByTabRef,
    setTabViewHistory,
    linkPreviewStateRef,
    setLinkPreviewState,
    setRevDateModalStateForTab,
    setRevDateLoadingPage,
  } = params;

  const shiftAuxiliaryMetadataOnInsert = (
    tabId: string | null,
    shiftFrom: number,
    delta: number
  ) => {
    setPageTriageByPage((prev) => shiftRecordOnInsert(prev, shiftFrom, delta));
    setSearchMatches([]);
    if (!tabId) return;

    setDeskewDiagnosticsByTab((prev) => {
      const cur = prev[tabId];
      if (!cur) return prev;
      return {
        ...prev,
        [tabId]: shiftRecordOnInsert(cur, shiftFrom, delta, (item, nextPage) => ({
          ...item,
          pageNumber: nextPage,
        })),
      };
    });
    setOcrDiagnosticsByTab((prev) => {
      const cur = prev[tabId];
      if (!cur) return prev;
      return {
        ...prev,
        [tabId]: shiftRecordOnInsert(cur, shiftFrom, delta, (item, nextPage) => ({
          ...item,
          pageNumber: nextPage,
        })),
      };
    });
    setPrevOcrDiagnosticsByTab((prev) => {
      const cur = prev[tabId];
      if (!cur) return prev;
      return {
        ...prev,
        [tabId]: shiftRecordOnInsert(cur, shiftFrom, delta, (item, nextPage) => ({
          ...item,
          pageNumber: nextPage,
        })),
      };
    });
    const tabHist = pageTransformHistoryByTabRef.current[tabId];
    if (tabHist) {
      pageTransformHistoryByTabRef.current[tabId] = shiftRecordOnInsert(
        tabHist,
        shiftFrom,
        delta
      );
      setPageTransformRevision((n) => n + 1);
    }
  };

  const shiftAuxiliaryMetadataOnDelete = (
    tabId: string | null,
    deletedPages: number[]
  ) => {
    setPageTriageByPage((prev) => shiftRecordOnDelete(prev, deletedPages));
    setSearchMatches([]);
    if (!tabId) return;

    setDeskewDiagnosticsByTab((prev) => {
      const cur = prev[tabId];
      if (!cur) return prev;
      return {
        ...prev,
        [tabId]: shiftRecordOnDelete(cur, deletedPages, (item, nextPage) => ({
          ...item,
          pageNumber: nextPage,
        })),
      };
    });
    setOcrDiagnosticsByTab((prev) => {
      const cur = prev[tabId];
      if (!cur) return prev;
      return {
        ...prev,
        [tabId]: shiftRecordOnDelete(cur, deletedPages, (item, nextPage) => ({
          ...item,
          pageNumber: nextPage,
        })),
      };
    });
    setPrevOcrDiagnosticsByTab((prev) => {
      const cur = prev[tabId];
      if (!cur) return prev;
      return {
        ...prev,
        [tabId]: shiftRecordOnDelete(cur, deletedPages, (item, nextPage) => ({
          ...item,
          pageNumber: nextPage,
        })),
      };
    });
    const tabHist = pageTransformHistoryByTabRef.current[tabId];
    if (tabHist) {
      pageTransformHistoryByTabRef.current[tabId] = shiftRecordOnDelete(
        tabHist,
        deletedPages
      );
      setPageTransformRevision((n) => n + 1);
    }
  };

  const remapNavigationAndModalsOnDelete = (
    tabId: string | null,
    deletedPages: number[]
  ): { linkPreviewClosed: boolean } => {
    if (!tabId || deletedPages.length === 0) {
      return { linkPreviewClosed: false };
    }
    const deletedSorted = Array.from(new Set(deletedPages)).sort((a, b) => a - b);

    // 1. View History (ref + mirrored active-tab React state via setTabViewHistory)
    const bucket = viewHistoryByTabRef.current[tabId];
    if (bucket && bucket.entries.length > 0) {
      const remappedBucket = remapViewHistoryBucketOnDelete(bucket, deletedSorted);
      setTabViewHistory(tabId, remappedBucket.entries, remappedBucket.index);
    }

    // 2. Link Preview floating modal
    let linkPreviewClosed = false;
    const curPreview = linkPreviewStateRef.current;
    if (curPreview && curPreview.tabId === tabId) {
      const mappedTarget = remapPageNumberOnDelete(curPreview.targetPage, deletedSorted);
      if (mappedTarget === null) {
        linkPreviewClosed = true;
        setLinkPreviewState((prev) => (prev && prev.tabId === tabId ? null : prev));
      } else if (mappedTarget !== curPreview.targetPage) {
        setLinkPreviewState((prev) =>
          prev && prev.tabId === tabId ? { ...prev, targetPage: mappedTarget } : prev
        );
      }
    }

    // 3. Revision Date floating modal
    setRevDateModalStateForTab(tabId, (prev) => {
      if (prev.targetPage === null) return prev;
      const mappedTarget = remapPageNumberOnDelete(prev.targetPage, deletedSorted);
      if (mappedTarget === null) {
        return {
          ...prev,
          open: false,
          targetPage: null,
          isMinimized: false,
        };
      }
      if (mappedTarget === prev.targetPage) return prev;
      return {
        ...prev,
        targetPage: mappedTarget,
      };
    });
    if (activeDocTabIdRef.current === tabId) {
      setRevDateLoadingPage((prev) =>
        prev === null ? null : remapPageNumberOnDelete(prev, deletedSorted)
      );
    }

    return { linkPreviewClosed };
  };

  const remapAuxiliaryMetadataOnReorder = (
    tabId: string | null,
    pageMap: Map<number, number>
  ) => {
    setPageTriageByPage((prev) => remapRecordOnPageMap(prev, pageMap));
    setSearchMatches([]);
    if (!tabId) return;

    setDeskewDiagnosticsByTab((prev) => {
      const cur = prev[tabId];
      if (!cur) return prev;
      return {
        ...prev,
        [tabId]: remapRecordOnPageMap(cur, pageMap, (item, nextPage) => ({
          ...item,
          pageNumber: nextPage,
        })),
      };
    });
    setOcrDiagnosticsByTab((prev) => {
      const cur = prev[tabId];
      if (!cur) return prev;
      return {
        ...prev,
        [tabId]: remapRecordOnPageMap(cur, pageMap, (item, nextPage) => ({
          ...item,
          pageNumber: nextPage,
        })),
      };
    });
    setPrevOcrDiagnosticsByTab((prev) => {
      const cur = prev[tabId];
      if (!cur) return prev;
      return {
        ...prev,
        [tabId]: remapRecordOnPageMap(cur, pageMap, (item, nextPage) => ({
          ...item,
          pageNumber: nextPage,
        })),
      };
    });
    const tabHist = pageTransformHistoryByTabRef.current[tabId];
    if (tabHist) {
      pageTransformHistoryByTabRef.current[tabId] = remapRecordOnPageMap(tabHist, pageMap);
      setPageTransformRevision((n) => n + 1);
    }
  };

  const extractPagesForActiveTab = async (
    targets: number[],
    fallbackBytes: Uint8Array | null,
    actionLabel = 'extracting pages'
  ): Promise<{ extractedBytes: Uint8Array; syncedFreshBytes: Uint8Array | null } | null> => {
    const desktop = getDesktopBridge();
    const hasPendingSanitize = Boolean(
      activeDocTabId && bgSanitizePromisesRef?.current[activeDocTabId]
    );
    if (
      activeDocTabId &&
      !hasPendingSanitize &&
      pageRenderCache.isPdfiumAvailable() &&
      desktop?.structuralExtractDoc
    ) {
      try {
        const extracted = await desktop.structuralExtractDoc({
          docKey: activeDocTabId,
          pageNumbers: targets,
        });
        if (extracted && extracted.byteLength > 0) {
          return { extractedBytes: extracted, syncedFreshBytes: fallbackBytes };
        }
      } catch (rustErr) {
        console.warn('[HezPDF] structuralExtractDoc failed, falling back to bytes path:', rustErr);
      }
    }
    const bytes =
      fallbackBytes ??
      (await awaitTabSanitizationIfPending(activeDocTabId, actionLabel)) ??
      (ensureTabBytesSyncedFromRust ? await ensureTabBytesSyncedFromRust(activeDocTabId) : null);
    if (!bytes) return null;
    const extractedBytes = await extractPdfPages(bytes, targets);
    return { extractedBytes, syncedFreshBytes: bytes };
  };

  const resolveIncomingEntryPageDimensions = async (
    loaded: Awaited<ReturnType<typeof loadPdfOrHezProject>>
  ): Promise<Record<number, PageDimension> | null> => {
    const extDims = loaded.userModifications?.pageDimensions;
    if (extDims && Object.keys(extDims).length > 0) {
      return extDims;
    }
    if (loaded.workingPdfBytes && loaded.workingPdfBytes.byteLength <= 10 * 1024 * 1024) {
      try {
        const inspected = await inspectPdfPageCountAndDimensionsFromBytes(loaded.workingPdfBytes, {
          populateAllDimensions: true,
        });
        if (Object.keys(inspected.pageDimensions).length > 0) {
          return inspected.pageDimensions;
        }
      } catch {
        // Non-fatal: missing dimensions hydrate lazily on page render
      }
    }
    return null;
  };

  // Page operations (Insert Blank / Resize Page / Merge / Insert Placement / Delete / Extract)
  const handleInsertBlank = async (
    position: 'before' | 'after',
    options?: { widthPt?: number; heightPt?: number }
  ): Promise<number | null> => {
    if (isReadOnlyRef?.current) return null;
    if (!pdfBytes && !(activeDocTabId && numPages > 0)) return null;
    if (activeDocTabId && deskewJobsByTab[activeDocTabId]) {
      showToast('Wait for active scan deskew to finish before inserting pages.');
      return null;
    }
    cancelOcrJobForTab(activeDocTabId);
    if (activeDocTabId) getOcrGeometryEngine().clearDocCache(activeDocTabId);
    setIsBusy(true);
    setPageOpActivityStatus('Inserting blank page...');
    let pushedUndo: StructuralUndoPayload | null = null;
    try {
      // Yield one animation frame so spinner paints immediately before mutating
      await new Promise<void>((r) => requestAnimationFrame(() => r()));

      const prevTotal = Math.max(1, numPages);
      const dim = pageDimensions[currentPage] || { width: 612, height: 792 };
      const insertWidth =
        options?.widthPt && Number.isFinite(options.widthPt) && options.widthPt > 0
          ? options.widthPt
          : dim.width;
      const insertHeight =
        options?.heightPt && Number.isFinite(options.heightPt) && options.heightPt > 0
          ? options.heightPt
          : dim.height;
      const shiftFrom = position === 'before' ? currentPage : currentPage + 1;

      // Fast Rust-resident in-place blank page insert (zero 101 MB IPC, zero OPFS writes)
      const desktop = getDesktopBridge();
      const hasPendingSanitize = Boolean(
        activeDocTabId && bgSanitizePromisesRef?.current[activeDocTabId]
      );
      if (
        activeDocTabId &&
        !hasPendingSanitize &&
        pageRenderCache.isPdfiumAvailable() &&
        desktop?.structuralInsertBlankDoc
      ) {
        const undoBlobKey = makeUndoBlobKey(activeDocTabId);
        const expectedNextRev = pageRenderCache.getTabRevision(activeDocTabId) + 1;
        let rustRes: { byteLen: number; totalPages: number; insertedPageCount: number } | null =
          null;
        try {
          rustRes = await desktop.structuralInsertBlankDoc({
            docKey: activeDocTabId,
            nextRevision: expectedNextRev,
            undoSnapshotKey: undoBlobKey,
            insertAtPage: shiftFrom,
            widthPt: insertWidth,
            heightPt: insertHeight,
          });
        } catch (rustErr) {
          console.warn(
            '[HezPDF] structuralInsertBlankDoc failed, falling back to bytes path:',
            rustErr
          );
        }
        if (rustRes) {
          const nextTotal =
            typeof rustRes.totalPages === 'number' && rustRes.totalPages > 0
              ? rustRes.totalPages
              : prevTotal + 1;
          pushedUndo = await pushStructuralUndoPoint({
            tabId: activeDocTabId,
            label: 'Insert Blank Page',
            rustSnapshotKey: undoBlobKey,
            cacheOp: { kind: 'insert', insertAtPage: shiftFrom, insertedCount: 1 },
            preAnnotations: annotationsRef.current,
            prePageQueues: pageQueuesRef.current,
            preActiveQueueId: activePageQueueIdRef.current,
            focusPage: shiftFrom,
            prePageDimensions: pageDimensionsRef.current,
            preImportedPageGroups: importedPageGroupsRef.current,
            preOcrBlocks: ocrBlocksRef.current,
            preOcrPageMeta: ocrPageMetaRef.current,
            preDetectedLinesByPage: detectedLinesByPageRef.current,
          });

          setAnnotations((prev) =>
            prev.map((a) =>
              a.pageNumber >= shiftFrom ? { ...a, pageNumber: a.pageNumber + 1 } : a
            )
          );
          setOcrBlocks((prev) =>
            prev.map((b) =>
              b.pageNumber >= shiftFrom ? { ...b, pageNumber: b.pageNumber + 1 } : b
            )
          );
          setOcrPageMeta((prev) =>
            shiftRecordOnInsert(prev, shiftFrom, 1, (m, nextNum) => ({ ...m, pageNumber: nextNum }))
          );
          setDetectedLinesByPage((prev) => shiftRecordOnInsert(prev, shiftFrom, 1));
          const nextDims: Record<number, PageDimension> = {
            ...shiftRecordOnInsert(pageDimensionsRef.current, shiftFrom, 1, (d, nextNum) => ({
              ...d,
              pageNumber: nextNum,
            })),
            [shiftFrom]: {
              pageNumber: shiftFrom,
              width: insertWidth,
              height: insertHeight,
              rotation: 0,
            },
          };
          pageDimensionsRef.current = nextDims;
          setPageDimensions(nextDims);
          setImportedPageGroups((prev) =>
            shiftPageGroupsOnInsert(
              prev,
              shiftFrom,
              [{ fileName: 'Blank Page', pageCount: 1, insertedAt: Date.now() }],
              fileName || 'Document.pdf',
              prevTotal
            )
          );
          setPageQueues((prev) => shiftPageQueuesOnInsert(prev, shiftFrom, 1));
          shiftAuxiliaryMetadataOnInsert(activeDocTabId, shiftFrom, 1);

          releaseLazyPdfJsDocForTab(activeDocTabId, { destroyInCache: true });
          await pageRenderCache.applyStructuralCacheTransform(
            activeDocTabId,
            { kind: 'insert', insertAtPage: shiftFrom, insertedCount: 1 },
            'forward'
          );
          const nextRev = pageRenderCache.getTabRevision(activeDocTabId);
          pageRenderCache.markPdfiumDocRegisteredExternally(activeDocTabId, nextRev);
          markTabRustDocAhead?.(activeDocTabId);
          clearBlueprintSheetMetaCache(activeDocTabId);
          clearPageDataHubRevision(activeDocTabId, nextRev);
          invalidateDocSnapTargets(activeDocTabId);
          setPdfDoc(null);
          setPdfDocRevision(nextRev);
          setNumPages(nextTotal);
          setDocTabs((prevTabs) =>
            prevTabs.map((t) =>
              t.id === activeDocTabId
                ? {
                    ...t,
                    pdfDoc: null,
                    pdfDocRevision: nextRev,
                    numPages: nextTotal,
                    pageDimensions: nextDims,
                  }
                : t
            )
          );
          setPageModalMode(null);
          showToast(`Inserted blank page ${position} Page ${currentPage}`);
          return shiftFrom;
        }
      }

      const freshBytes =
        (await awaitTabSanitizationIfPending(activeDocTabId, 'inserting pages')) ??
        (ensureTabBytesSyncedFromRust ? await ensureTabBytesSyncedFromRust(activeDocTabId) : null);
      if (!freshBytes) return null;
      if (activeDocTabId) {
        pushedUndo = await pushStructuralUndoPoint({
          tabId: activeDocTabId,
          label: 'Insert Blank Page',
          preBytes: freshBytes,
          cacheOp: { kind: 'insert', insertAtPage: shiftFrom, insertedCount: 1 },
          preAnnotations: annotationsRef.current,
          prePageQueues: pageQueuesRef.current,
          preActiveQueueId: activePageQueueIdRef.current,
          focusPage: shiftFrom,
          prePageDimensions: pageDimensionsRef.current,
          preImportedPageGroups: importedPageGroupsRef.current,
          preOcrBlocks: ocrBlocksRef.current,
          preOcrPageMeta: ocrPageMetaRef.current,
          preDetectedLinesByPage: detectedLinesByPageRef.current,
        });
      }
      const next = await insertBlankPdfPage(
        freshBytes,
        currentPage,
        position,
        insertWidth,
        insertHeight
      );
      let nextOriginal = next;
      const curOrigBytes = originalRawPdfBytesRef.current;
      if (curOrigBytes && curOrigBytes !== freshBytes) {
        try {
          nextOriginal = await insertBlankPdfPage(
            curOrigBytes,
            currentPage,
            position,
            insertWidth,
            insertHeight
          );
        } catch {
          nextOriginal = curOrigBytes;
        }
      }

      setAnnotations((prev) =>
        prev.map((a) =>
          a.pageNumber >= shiftFrom ? { ...a, pageNumber: a.pageNumber + 1 } : a
        )
      );
      setOcrBlocks((prev) =>
        prev.map((b) =>
          b.pageNumber >= shiftFrom ? { ...b, pageNumber: b.pageNumber + 1 } : b
        )
      );
      setOcrPageMeta((prev) =>
        shiftRecordOnInsert(prev, shiftFrom, 1, (m, nextNum) => ({ ...m, pageNumber: nextNum }))
      );
      setDetectedLinesByPage((prev) => shiftRecordOnInsert(prev, shiftFrom, 1));
      setPageDimensions((prev) => {
        const nextDims: Record<number, PageDimension> = {
          ...shiftRecordOnInsert(prev, shiftFrom, 1, (d, nextNum) => ({
            ...d,
            pageNumber: nextNum,
          })),
          [shiftFrom]: {
            pageNumber: shiftFrom,
            width: insertWidth,
            height: insertHeight,
            rotation: 0,
          },
        };
        pageDimensionsRef.current = nextDims;
        return nextDims;
      });
      setImportedPageGroups((prev) =>
        shiftPageGroupsOnInsert(
          prev,
          shiftFrom,
          [{ fileName: 'Blank Page', pageCount: 1, insertedAt: Date.now() }],
          fileName || 'Document.pdf',
          prevTotal
        )
      );
      setPageQueues((prev) => shiftPageQueuesOnInsert(prev, shiftFrom, 1));
      shiftAuxiliaryMetadataOnInsert(activeDocTabId, shiftFrom, 1);

      if (activeDocTabId) {
        await pageRenderCache.applyStructuralCacheTransform(
          activeDocTabId,
          { kind: 'insert', insertAtPage: shiftFrom, insertedCount: 1 },
          'forward'
        );
        const nextRev = pageRenderCache.getTabRevision(activeDocTabId);
        clearBlueprintSheetMetaCache(activeDocTabId);
        clearPageDataHubRevision(activeDocTabId, nextRev);
        invalidateDocSnapTargets(activeDocTabId);
        if (pageRenderCache.isPdfiumAvailable()) {
          releaseLazyPdfJsDocForTab(activeDocTabId, { destroyInCache: true });
          await pageRenderCache.registerPdfiumDocument({
            docKey: activeDocTabId,
            revision: nextRev,
            filePath: null,
            bytes: next,
            useDiskPath: false,
          });
          pdfDocForBytesRef.current = next;
          setPdfDoc(null);
          setPdfDocRevision(nextRev);
          setNumPages(prevTotal + 1);
        }
      }
      setOriginalRawPdfBytes(nextOriginal);
      setPdfBytes(next);
      if (activeDocTabId) {
        void savePersistedTabBinary(activeDocTabId, nextOriginal, next);
      }
      setPageModalMode(null);
      showToast(`Inserted blank page ${position} Page ${currentPage}`);
      return shiftFrom;
    } catch (err) {
      rollbackStructuralUndoPoint(activeDocTabId, pushedUndo?.blobKey ?? null);
      console.error('Insert blank page failed:', err);
      showToast('Could not insert blank page.');
      return null;
    } finally {
      setPageOpActivityStatus(null);
      setIsBusy(false);
    }
  };

  const handleResizePage = async (
    targetPageNumber: number,
    widthPt: number,
    heightPt: number
  ): Promise<boolean> => {
    if (isReadOnlyRef?.current) return false;
    if (!pdfBytes && !(activeDocTabId && numPages > 0)) return false;
    if (
      !Number.isFinite(widthPt) ||
      !Number.isFinite(heightPt) ||
      widthPt <= 0 ||
      heightPt <= 0
    ) {
      return false;
    }
    const clampedPage = Math.max(1, Math.min(Math.max(1, numPages), Math.floor(targetPageNumber)));
    const existingDim = pageDimensionsRef.current[clampedPage];
    if (
      existingDim &&
      Math.abs(existingDim.width - widthPt) < 0.5 &&
      Math.abs(existingDim.height - heightPt) < 0.5
    ) {
      return true;
    }
    if (activeDocTabId && deskewJobsByTab[activeDocTabId]) {
      showToast('Wait for active scan deskew to finish before resizing pages.');
      return false;
    }
    cancelOcrJobForTab(activeDocTabId);
    if (activeDocTabId) getOcrGeometryEngine().clearDocCache(activeDocTabId);
    setIsBusy(true);
    let pushedUndo: StructuralUndoPayload | null = null;
    try {
      const freshBytes = await awaitTabSanitizationIfPending(activeDocTabId, 'resizing page');
      if (!freshBytes) return false;
      if (activeDocTabId) {
        pushedUndo = await pushStructuralUndoPoint({
          tabId: activeDocTabId,
          label: 'Resize Page',
          preBytes: freshBytes,
          cacheOp: { kind: 'rotate', pages: [clampedPage] },
          preAnnotations: annotationsRef.current,
          prePageQueues: pageQueuesRef.current,
          preActiveQueueId: activePageQueueIdRef.current,
          focusPage: clampedPage,
          prePageDimensions: pageDimensionsRef.current,
          preImportedPageGroups: importedPageGroupsRef.current,
          preOcrBlocks: ocrBlocksRef.current,
          preOcrPageMeta: ocrPageMetaRef.current,
          preDetectedLinesByPage: detectedLinesByPageRef.current,
        });
      }

      const existingRot = (((existingDim?.rotation ?? 0) % 360) + 360) % 360;
      const swapsAxes = existingRot === 90 || existingRot === 270;
      const rawWidthPt = swapsAxes ? heightPt : widthPt;
      const rawHeightPt = swapsAxes ? widthPt : heightPt;

      const next = await resizePdfPage(freshBytes, clampedPage - 1, rawWidthPt, rawHeightPt);
      let nextOriginal = next;
      const curOrigBytes = originalRawPdfBytesRef.current;
      if (curOrigBytes) {
        try {
          nextOriginal = await resizePdfPage(curOrigBytes, clampedPage - 1, rawWidthPt, rawHeightPt);
        } catch {
          nextOriginal = curOrigBytes;
        }
      }

      const updatedDims: Record<number, PageDimension> = {
        ...pageDimensionsRef.current,
        [clampedPage]: {
          pageNumber: clampedPage,
          width: widthPt,
          height: heightPt,
          rotation: existingRot,
        },
      };
      pageDimensionsRef.current = updatedDims;
      setPageDimensions(updatedDims);
      setOcrBlocks((prev) => prev.filter((b) => b.pageNumber !== clampedPage));
      setOcrPageMeta((prev) => {
        if (!(clampedPage in prev)) return prev;
        const copy = { ...prev };
        delete copy[clampedPage];
        return copy;
      });
      setDetectedLinesByPage((prev) => {
        if (!(clampedPage in prev)) return prev;
        const copy = { ...prev };
        delete copy[clampedPage];
        return copy;
      });
      setSearchMatches([]);

      let reloadedDoc: PDFDocumentProxy | null = null;
      let nextRev: number | null = null;
      if (activeDocTabId) {
        const skipEagerPdfJs = pageRenderCache.isPdfiumAvailable();
        if (skipEagerPdfJs) {
          releaseLazyPdfJsDocForTab(activeDocTabId, { destroyInCache: true });
        } else {
          reloadedDoc = await pageRenderCache.getOrLoadTabPdfDoc(activeDocTabId, next);
        }
        await pageRenderCache.applyStructuralCacheTransform(
          activeDocTabId,
          { kind: 'rotate', pages: [clampedPage] },
          'forward'
        );
        nextRev = pageRenderCache.getTabRevision(activeDocTabId);
        clearBlueprintSheetMetaCache(activeDocTabId);
        clearPageDataHubRevision(activeDocTabId, nextRev);
        invalidateDocSnapTargets(activeDocTabId);
        if (skipEagerPdfJs) {
          await pageRenderCache.registerPdfiumDocument({
            docKey: activeDocTabId,
            revision: nextRev,
            filePath: null,
            bytes: next,
            useDiskPath: false,
          });
        }
      }

      if (nextRev !== null) {
        pdfDocForBytesRef.current = next;
        pdfBytesRef.current = next;
        setPdfDoc(reloadedDoc);
        setPdfDocRevision(nextRev);
      }
      setOriginalRawPdfBytes(nextOriginal);
      setPdfBytes(next);
      if (activeDocTabId) {
        setDocTabs((prevTabs) =>
          prevTabs.map((t) => {
            if (t.id !== activeDocTabId) return t;
            const nextOcrMeta = { ...t.ocrPageMeta };
            const nextDetectedLines = { ...t.detectedLinesByPage };
            delete nextOcrMeta[clampedPage];
            delete nextDetectedLines[clampedPage];
            return {
              ...t,
              pdfBytes: next,
              originalRawPdfBytes: nextOriginal,
              ...(reloadedDoc ? { pdfDoc: reloadedDoc } : {}),
              ...(nextRev !== null ? { pdfDocRevision: nextRev } : {}),
              pageDimensions: { ...t.pageDimensions, ...updatedDims },
              ocrBlocks: t.ocrBlocks.filter((b) => b.pageNumber !== clampedPage),
              ocrPageMeta: nextOcrMeta,
              detectedLinesByPage: nextDetectedLines,
              searchMatches: [],
            };
          })
        );
        void savePersistedTabBinary(activeDocTabId, nextOriginal, next);
      }
      return true;
    } catch (err) {
      rollbackStructuralUndoPoint(activeDocTabId, pushedUndo?.blobKey ?? null);
      console.error('Resize page failed:', err);
      showToast('Could not resize page.');
      return false;
    } finally {
      setIsBusy(false);
    }
  };

  const handleMergeExternalPdf = async (file: File, position: 'before' | 'after') => {
    if (isReadOnlyRef?.current) return;
    if (!pdfBytes && !(activeDocTabId && numPages > 0)) return;
    if (activeDocTabId && deskewJobsByTab[activeDocTabId]) {
      showToast('Wait for active scan deskew to finish before inserting pages.');
      return;
    }
    cancelOcrJobForTab(activeDocTabId);
    if (activeDocTabId) getOcrGeometryEngine().clearDocCache(activeDocTabId);
    setIsBusy(true);
    setPageOpActivityStatus('Inserting pages...');
    let pushedUndo: StructuralUndoPayload | null = null;
    try {
      // Yield one animation frame so spinner paints immediately before parsing/mutating
      await new Promise<void>((r) => requestAnimationFrame(() => r()));

      const prevTotal = Math.max(1, numPages);
      const rawExtBytes = new Uint8Array(await file.arrayBuffer());
      const loaded = await loadPdfOrHezProject(rawExtBytes, {
        onPasswordPrompt: requestPdfPassword(file.name),
      });
      const shiftFrom = position === 'before' ? currentPage : currentPage + 1;
      const incomingDims = await resolveIncomingEntryPageDimensions(loaded);

      // Fast Rust-resident in-place PDF insertion (zero 101 MB IPC, zero OPFS writes)
      const desktop = getDesktopBridge();
      const hasPendingSanitize = Boolean(
        activeDocTabId && bgSanitizePromisesRef?.current[activeDocTabId]
      );
      if (
        activeDocTabId &&
        !hasPendingSanitize &&
        pageRenderCache.isPdfiumAvailable() &&
        desktop?.structuralInsertDoc
      ) {
        const undoBlobKey = makeUndoBlobKey(activeDocTabId);
        const expectedNextRev = pageRenderCache.getTabRevision(activeDocTabId) + 1;
        let rustRes: { byteLen: number; totalPages: number; insertedPageCount: number } | null =
          null;
        try {
          rustRes = await desktop.structuralInsertDoc({
            docKey: activeDocTabId,
            nextRevision: expectedNextRev,
            undoSnapshotKey: undoBlobKey,
            insertAtPage: shiftFrom,
            pdfBuffers: [loaded.workingPdfBytes],
          });
        } catch (rustErr) {
          console.warn('[HezPDF] structuralInsertDoc failed, falling back to bytes path:', rustErr);
        }
        if (rustRes) {
          const insertedCount =
            typeof rustRes.insertedPageCount === 'number' && rustRes.insertedPageCount > 0
              ? rustRes.insertedPageCount
              : loaded.pageCount;
          const nextTotal =
            typeof rustRes.totalPages === 'number' && rustRes.totalPages > 0
              ? rustRes.totalPages
              : prevTotal + insertedCount;

          pushedUndo = await pushStructuralUndoPoint({
            tabId: activeDocTabId,
            label: insertedCount === 1 ? 'Insert Page' : 'Insert Pages',
            rustSnapshotKey: undoBlobKey,
            cacheOp: { kind: 'insert', insertAtPage: shiftFrom, insertedCount },
            preAnnotations: annotationsRef.current,
            prePageQueues: pageQueuesRef.current,
            preActiveQueueId: activePageQueueIdRef.current,
            focusPage: shiftFrom,
            prePageDimensions: pageDimensionsRef.current,
            preImportedPageGroups: importedPageGroupsRef.current,
            preOcrBlocks: ocrBlocksRef.current,
            preOcrPageMeta: ocrPageMetaRef.current,
            preDetectedLinesByPage: detectedLinesByPageRef.current,
          });

          const shiftedIngested = loaded.annotations.map((a) => ({
            ...cloneAnnotationDeep(a),
            id: `annot-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            pageNumber: a.pageNumber + shiftFrom - 1,
          }));
          const shiftedIngestedOcr = loaded.ocrBlocks.map((b) => ({
            ...b,
            id: `ocr-${b.pageNumber + shiftFrom - 1}-${Math.random().toString(36).slice(2, 7)}`,
            pageNumber: b.pageNumber + shiftFrom - 1,
          }));
          setAnnotations((prev) => [
            ...prev.map((a) =>
              a.pageNumber >= shiftFrom ? { ...a, pageNumber: a.pageNumber + insertedCount } : a
            ),
            ...shiftedIngested,
          ]);
          setOcrBlocks((prev) => [
            ...prev.map((b) =>
              b.pageNumber >= shiftFrom ? { ...b, pageNumber: b.pageNumber + insertedCount } : b
            ),
            ...shiftedIngestedOcr,
          ]);
          setOcrPageMeta((prev) => {
            const shifted = shiftRecordOnInsert(prev, shiftFrom, insertedCount, (m, nextNum) => ({
              ...m,
              pageNumber: nextNum,
            }));
            if (loaded.ocrPageMeta) {
              Object.values(loaded.ocrPageMeta).forEach((m) => {
                const nextNum = m.pageNumber + shiftFrom - 1;
                shifted[nextNum] = { ...m, pageNumber: nextNum };
              });
            }
            return shifted;
          });
          setDetectedLinesByPage((prev) => {
            const shifted = shiftRecordOnInsert(prev, shiftFrom, insertedCount);
            if (loaded.detectedLinesByPage) {
              Object.entries(loaded.detectedLinesByPage).forEach(([k, lines]) => {
                const p = Number(k);
                shifted[p + shiftFrom - 1] = lines;
              });
            }
            return shifted;
          });
          const nextDims: Record<number, PageDimension> = shiftRecordOnInsert(
            pageDimensionsRef.current,
            shiftFrom,
            insertedCount,
            (d, nextNum) => ({
              ...d,
              pageNumber: nextNum,
            })
          );
          if (incomingDims) {
            Object.values(incomingDims).forEach((d) => {
              const nextNum = d.pageNumber + shiftFrom - 1;
              nextDims[nextNum] = { ...d, pageNumber: nextNum };
            });
          }
          pageDimensionsRef.current = nextDims;
          setPageDimensions(nextDims);

          const isStartOrEndMerge = shiftFrom === 1 || shiftFrom === prevTotal + 1;
          setImportedPageGroups((prev) => {
            let basePrev = prev;
            if (activeDocTabId && pagesAutoSplitByTabRef.current[activeDocTabId]) {
              if (isStartOrEndMerge) {
                basePrev = collapseAutoSplitGroups(prev, fileName || 'Document.pdf');
              }
              pagesAutoSplitByTabRef.current[activeDocTabId] = false;
            }
            return shiftPageGroupsOnInsert(
              basePrev,
              shiftFrom,
              [{ fileName: file.name, pageCount: insertedCount, insertedAt: Date.now() }],
              fileName || 'Document.pdf',
              prevTotal
            );
          });
          setPageQueues((prev) => shiftPageQueuesOnInsert(prev, shiftFrom, insertedCount));
          shiftAuxiliaryMetadataOnInsert(activeDocTabId, shiftFrom, insertedCount);

          releaseLazyPdfJsDocForTab(activeDocTabId, { destroyInCache: true });
          await pageRenderCache.applyStructuralCacheTransform(
            activeDocTabId,
            { kind: 'insert', insertAtPage: shiftFrom, insertedCount },
            'forward'
          );
          const nextRev = pageRenderCache.getTabRevision(activeDocTabId);
          pageRenderCache.markPdfiumDocRegisteredExternally(activeDocTabId, nextRev);
          markTabRustDocAhead?.(activeDocTabId);
          clearBlueprintSheetMetaCache(activeDocTabId);
          clearPageDataHubRevision(activeDocTabId, nextRev);
          invalidateDocSnapTargets(activeDocTabId);
          setPdfDoc(null);
          setPdfDocRevision(nextRev);
          setNumPages(nextTotal);
          setDocTabs((prevTabs) =>
            prevTabs.map((t) =>
              t.id === activeDocTabId
                ? {
                    ...t,
                    pdfDoc: null,
                    pdfDocRevision: nextRev,
                    numPages: nextTotal,
                    pageDimensions: nextDims,
                  }
                : t
            )
          );
          setPageModalMode(null);
          const repairNote =
            loaded.sanitization?.tierUsed === 3
              ? ' (visually flattened for compatibility)'
              : loaded.sanitization?.tierUsed === 2
              ? ' (unlocked & repaired)'
              : '';
          showToast(`Inserted ${insertedCount} page(s) from ${file.name}${repairNote}`);
          return;
        }
      }

      const freshBytes =
        (await awaitTabSanitizationIfPending(activeDocTabId, 'merging PDF')) ??
        (ensureTabBytesSyncedFromRust ? await ensureTabBytesSyncedFromRust(activeDocTabId) : null);
      if (!freshBytes) return;
      if (activeDocTabId) {
        pushedUndo = await pushStructuralUndoPoint({
          tabId: activeDocTabId,
          label: loaded.pageCount === 1 ? 'Insert Page' : 'Insert Pages',
          preBytes: freshBytes,
          cacheOp: { kind: 'insert', insertAtPage: shiftFrom, insertedCount: loaded.pageCount },
          preAnnotations: annotationsRef.current,
          prePageQueues: pageQueuesRef.current,
          preActiveQueueId: activePageQueueIdRef.current,
          focusPage: shiftFrom,
          prePageDimensions: pageDimensionsRef.current,
          preImportedPageGroups: importedPageGroupsRef.current,
          preOcrBlocks: ocrBlocksRef.current,
          preOcrPageMeta: ocrPageMetaRef.current,
          preDetectedLinesByPage: detectedLinesByPageRef.current,
        });
      }
      const { bytes, insertedCount } = await mergeExternalPdf(
        freshBytes,
        loaded.workingPdfBytes,
        currentPage,
        position
      );
      if (pushedUndo && pushedUndo.cacheOp.kind === 'insert') {
        pushedUndo.cacheOp.insertedCount = insertedCount;
      }

      let nextOriginal = bytes;
      const curOrigBytes = originalRawPdfBytesRef.current;
      if (
        curOrigBytes &&
        (curOrigBytes !== freshBytes || loaded.originalRawPdfBytes !== loaded.workingPdfBytes)
      ) {
        try {
          const origMerged = await mergeExternalPdfsAtPosition(
            curOrigBytes,
            [loaded.originalRawPdfBytes],
            shiftFrom
          );
          nextOriginal = origMerged.bytes;
        } catch {
          nextOriginal = curOrigBytes;
        }
      }

      const shiftedIngested = loaded.annotations.map((a) => ({
        ...cloneAnnotationDeep(a),
        id: `annot-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        pageNumber: a.pageNumber + shiftFrom - 1,
      }));
      const shiftedIngestedOcr = loaded.ocrBlocks.map((b) => ({
        ...b,
        id: `ocr-${b.pageNumber + shiftFrom - 1}-${Math.random().toString(36).slice(2, 7)}`,
        pageNumber: b.pageNumber + shiftFrom - 1,
      }));
      setAnnotations((prev) => [
        ...prev.map((a) =>
          a.pageNumber >= shiftFrom ? { ...a, pageNumber: a.pageNumber + insertedCount } : a
        ),
        ...shiftedIngested,
      ]);
      setOcrBlocks((prev) => [
        ...prev.map((b) =>
          b.pageNumber >= shiftFrom ? { ...b, pageNumber: b.pageNumber + insertedCount } : b
        ),
        ...shiftedIngestedOcr,
      ]);
      setOcrPageMeta((prev) => {
        const shifted = shiftRecordOnInsert(prev, shiftFrom, insertedCount, (m, nextNum) => ({
          ...m,
          pageNumber: nextNum,
        }));
        if (loaded.ocrPageMeta) {
          Object.values(loaded.ocrPageMeta).forEach((m) => {
            const nextNum = m.pageNumber + shiftFrom - 1;
            shifted[nextNum] = { ...m, pageNumber: nextNum };
          });
        }
        return shifted;
      });
      setDetectedLinesByPage((prev) => {
        const shifted = shiftRecordOnInsert(prev, shiftFrom, insertedCount);
        if (loaded.detectedLinesByPage) {
          Object.entries(loaded.detectedLinesByPage).forEach(([k, lines]) => {
            const p = Number(k);
            shifted[p + shiftFrom - 1] = lines;
          });
        }
        return shifted;
      });
      setPageDimensions((prev) => {
        const shifted = shiftRecordOnInsert(prev, shiftFrom, insertedCount, (d, nextNum) => ({
          ...d,
          pageNumber: nextNum,
        }));
        if (incomingDims) {
          Object.values(incomingDims).forEach((d) => {
            const nextNum = d.pageNumber + shiftFrom - 1;
            shifted[nextNum] = { ...d, pageNumber: nextNum };
          });
        }
        pageDimensionsRef.current = shifted;
        return shifted;
      });
      const isStartOrEndMerge = shiftFrom === 1 || shiftFrom === prevTotal + 1;
      setImportedPageGroups((prev) => {
        let basePrev = prev;
        if (activeDocTabId && pagesAutoSplitByTabRef.current[activeDocTabId]) {
          if (isStartOrEndMerge) {
            basePrev = collapseAutoSplitGroups(prev, fileName || 'Document.pdf');
          }
          pagesAutoSplitByTabRef.current[activeDocTabId] = false;
        }
        return shiftPageGroupsOnInsert(
          basePrev,
          shiftFrom,
          [{ fileName: file.name, pageCount: insertedCount, insertedAt: Date.now() }],
          fileName || 'Document.pdf',
          prevTotal
        );
      });
      setPageQueues((prev) => shiftPageQueuesOnInsert(prev, shiftFrom, insertedCount));
      shiftAuxiliaryMetadataOnInsert(activeDocTabId, shiftFrom, insertedCount);

      if (activeDocTabId) {
        await pageRenderCache.applyStructuralCacheTransform(
          activeDocTabId,
          { kind: 'insert', insertAtPage: shiftFrom, insertedCount },
          'forward'
        );
        const nextRev = pageRenderCache.getTabRevision(activeDocTabId);
        clearBlueprintSheetMetaCache(activeDocTabId);
        clearPageDataHubRevision(activeDocTabId, nextRev);
        invalidateDocSnapTargets(activeDocTabId);
        if (pageRenderCache.isPdfiumAvailable()) {
          releaseLazyPdfJsDocForTab(activeDocTabId, { destroyInCache: true });
          await pageRenderCache.registerPdfiumDocument({
            docKey: activeDocTabId,
            revision: nextRev,
            filePath: null,
            bytes,
            useDiskPath: false,
          });
          pdfDocForBytesRef.current = bytes;
          setPdfDoc(null);
          setPdfDocRevision(nextRev);
          setNumPages(prevTotal + insertedCount);
        }
      }
      setOriginalRawPdfBytes(nextOriginal);
      setPdfBytes(bytes);
      if (activeDocTabId) {
        void savePersistedTabBinary(activeDocTabId, nextOriginal, bytes);
      }
      setPageModalMode(null);
      const repairNote =
        loaded.sanitization?.tierUsed === 3
          ? ' (visually flattened for compatibility)'
          : loaded.sanitization?.tierUsed === 2
          ? ' (unlocked & repaired)'
          : '';
      showToast(`Inserted ${insertedCount} page(s) from ${file.name}${repairNote}`);
    } catch (err) {
      rollbackStructuralUndoPoint(activeDocTabId, pushedUndo?.blobKey ?? null);
      if (err instanceof PdfPasswordCancelledError) {
        showToast(`Merge cancelled — password required for ${file.name}.`);
      } else {
        showToast('Could not merge selected PDF file.');
      }
    } finally {
      setPageOpActivityStatus(null);
      setIsBusy(false);
    }
  };

  const handleInsertSourcesAtPlacement = async (
    sources: Array<{ name: string; bytes: Uint8Array }>,
    placement: 'start' | 'after-current' | 'after-page' | 'end',
    explicitAfterPage?: number,
    options?: {
      detachedSourceRestore?: DetachedSourceRestoreInfo | null;
    }
  ) => {
    if (isReadOnlyRef?.current) return;
    if (!pdfBytes && !(activeDocTabId && numPages > 0)) return;
    if (activeDocTabId && deskewJobsByTab[activeDocTabId]) {
      showToast('Wait for active scan deskew to finish before inserting pages.');
      return;
    }
    const validSources = sources.filter((s) => {
      const lower = (s.name || '').toLowerCase();
      return lower.endsWith('.pdf') || lower.endsWith('.hez');
    });
    if (validSources.length === 0) {
      showToast('Please drop or select valid PDF file(s) to insert.');
      return;
    }

    cancelOcrJobForTab(activeDocTabId);
    if (activeDocTabId) getOcrGeometryEngine().clearDocCache(activeDocTabId);
    setIsBusy(true);
    setPageOpActivityStatus('Inserting pages...');
    let pushedUndo: StructuralUndoPayload | null = null;
    try {
      // Yield one animation frame so spinner paints immediately before parsing/mutating
      await new Promise<void>((r) => requestAnimationFrame(() => r()));

      const prevTotal = Math.max(1, numPages);
      const resolvedAfterPage =
        placement === 'after-page'
          ? Math.max(1, Math.min(prevTotal, explicitAfterPage ?? currentPage))
          : Math.max(1, Math.min(prevTotal, currentPage));
      const insertAtPage =
        placement === 'start'
          ? 1
          : placement === 'after-current' || placement === 'after-page'
          ? Math.min(prevTotal + 1, resolvedAfterPage + 1)
          : prevTotal + 1;

      const loadedEntries: Array<{
        fileName: string;
        loaded: Awaited<ReturnType<typeof loadPdfOrHezProject>>;
        incomingDims: Record<number, PageDimension> | null;
      }> = [];
      let anyRepaired = false;

      for (const source of validSources) {
        let loaded;
        try {
          loaded = await loadPdfOrHezProject(source.bytes, {
            onPasswordPrompt: requestPdfPassword(source.name),
          });
        } catch (fileErr) {
          if (fileErr instanceof PdfPasswordCancelledError) {
            continue;
          }
          throw fileErr;
        }
        if (loaded.sanitization?.wasRepairedOrUnlocked) {
          anyRepaired = true;
        }
        const incomingDims = await resolveIncomingEntryPageDimensions(loaded);
        loadedEntries.push({ fileName: source.name, loaded, incomingDims });
      }

      if (loadedEntries.length === 0) {
        showToast('Insertion cancelled — password required for encrypted PDF.');
        return;
      }

      const expectedInserted = loadedEntries.reduce((sum, entry) => sum + entry.loaded.pageCount, 0);
      const placementLabel =
        placement === 'start'
          ? 'at start (Page 1)'
          : placement === 'after-page'
          ? resolvedAfterPage < prevTotal
            ? `between Page ${resolvedAfterPage} & ${resolvedAfterPage + 1}`
            : `after Page ${resolvedAfterPage}`
          : placement === 'after-current'
          ? `after Page ${resolvedAfterPage}`
          : 'at end';

      // Fast Rust-resident in-place PDF insertion (zero 101 MB IPC, zero OPFS writes)
      const desktop = getDesktopBridge();
      const hasPendingSanitize = Boolean(
        activeDocTabId && bgSanitizePromisesRef?.current[activeDocTabId]
      );
      if (
        activeDocTabId &&
        !hasPendingSanitize &&
        pageRenderCache.isPdfiumAvailable() &&
        desktop?.structuralInsertDoc
      ) {
        const pdfBuffers = loadedEntries.map((entry) => entry.loaded.workingPdfBytes);
        const undoBlobKey = makeUndoBlobKey(activeDocTabId);
        const expectedNextRev = pageRenderCache.getTabRevision(activeDocTabId) + 1;
        let rustRes: { byteLen: number; totalPages: number; insertedPageCount: number } | null =
          null;
        try {
          rustRes = await desktop.structuralInsertDoc({
            docKey: activeDocTabId,
            nextRevision: expectedNextRev,
            undoSnapshotKey: undoBlobKey,
            insertAtPage,
            pdfBuffers,
          });
        } catch (rustErr) {
          console.warn('[HezPDF] structuralInsertDoc failed, falling back to bytes path:', rustErr);
        }
        if (rustRes) {
          const totalInserted =
            typeof rustRes.insertedPageCount === 'number' && rustRes.insertedPageCount > 0
              ? rustRes.insertedPageCount
              : expectedInserted;
          const nextTotal =
            typeof rustRes.totalPages === 'number' && rustRes.totalPages > 0
              ? rustRes.totalPages
              : prevTotal + totalInserted;

          pushedUndo = await pushStructuralUndoPoint({
            tabId: activeDocTabId,
            label: totalInserted === 1 ? 'Insert Page' : 'Insert Pages',
            rustSnapshotKey: undoBlobKey,
            cacheOp: { kind: 'insert', insertAtPage, insertedCount: totalInserted },
            preAnnotations: annotationsRef.current,
            prePageQueues: pageQueuesRef.current,
            preActiveQueueId: activePageQueueIdRef.current,
            focusPage: insertAtPage,
            prePageDimensions: pageDimensionsRef.current,
            preImportedPageGroups: importedPageGroupsRef.current,
            preOcrBlocks: ocrBlocksRef.current,
            preOcrPageMeta: ocrPageMetaRef.current,
            preDetectedLinesByPage: detectedLinesByPageRef.current,
            detachedSourceRestore: options?.detachedSourceRestore ?? null,
          });

          const accumulatedIngested: PdfAnnotation[] = [];
          const accumulatedOcr: OcrResultBlock[] = [];
          const accumulatedMeta: Record<number, OcrPageState> = {};
          const accumulatedLines: Record<number, VectorLineSnapTarget[]> = {};
          const accumulatedDims: Record<number, PageDimension> = {};
          const newGroupBatches: Array<{
            fileName: string;
            pageCount: number;
            insertedAt: number;
          }> = [];

          let runningCursor = insertAtPage;
          const batchBaseTs = Date.now();

          loadedEntries.forEach((entry, idx) => {
            const count = entry.loaded.pageCount;
            const pageOffset = runningCursor - 1;

            entry.loaded.annotations.forEach((a) => {
              accumulatedIngested.push({
                ...cloneAnnotationDeep(a),
                id: `annot-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                pageNumber: a.pageNumber + pageOffset,
              });
            });
            entry.loaded.ocrBlocks.forEach((b) => {
              accumulatedOcr.push({
                ...b,
                id: `ocr-${b.pageNumber + pageOffset}-${Math.random().toString(36).slice(2, 7)}`,
                pageNumber: b.pageNumber + pageOffset,
              });
            });
            if (entry.loaded.ocrPageMeta) {
              Object.values(entry.loaded.ocrPageMeta).forEach((m) => {
                const p = m.pageNumber + pageOffset;
                accumulatedMeta[p] = { ...m, pageNumber: p };
              });
            }
            if (entry.loaded.detectedLinesByPage) {
              Object.entries(entry.loaded.detectedLinesByPage).forEach(([k, lines]) => {
                accumulatedLines[Number(k) + pageOffset] = lines;
              });
            }
            if (entry.incomingDims) {
              Object.values(entry.incomingDims).forEach((d) => {
                const p = d.pageNumber + pageOffset;
                accumulatedDims[p] = { ...d, pageNumber: p };
              });
            }

            newGroupBatches.push({
              fileName: entry.fileName,
              pageCount: count,
              insertedAt: batchBaseTs + idx,
            });
            runningCursor += count;
          });

          setAnnotations((prev) => [
            ...prev.map((a) =>
              a.pageNumber >= insertAtPage ? { ...a, pageNumber: a.pageNumber + totalInserted } : a
            ),
            ...accumulatedIngested,
          ]);
          setOcrBlocks((prev) => [
            ...prev.map((b) =>
              b.pageNumber >= insertAtPage ? { ...b, pageNumber: b.pageNumber + totalInserted } : b
            ),
            ...accumulatedOcr,
          ]);
          setOcrPageMeta((prev) => ({
            ...shiftRecordOnInsert(prev, insertAtPage, totalInserted, (m, nextNum) => ({
              ...m,
              pageNumber: nextNum,
            })),
            ...accumulatedMeta,
          }));
          setDetectedLinesByPage((prev) => ({
            ...shiftRecordOnInsert(prev, insertAtPage, totalInserted),
            ...accumulatedLines,
          }));
          const nextDims: Record<number, PageDimension> = {
            ...shiftRecordOnInsert(pageDimensionsRef.current, insertAtPage, totalInserted, (d, nextNum) => ({
              ...d,
              pageNumber: nextNum,
            })),
            ...accumulatedDims,
          };
          pageDimensionsRef.current = nextDims;
          setPageDimensions(nextDims);

          const isStartOrEndInsert = insertAtPage === 1 || insertAtPage === prevTotal + 1;
          setImportedPageGroups((prev) => {
            let basePrev = prev;
            if (activeDocTabId && pagesAutoSplitByTabRef.current[activeDocTabId]) {
              if (isStartOrEndInsert) {
                basePrev = collapseAutoSplitGroups(prev, fileName || 'Document.pdf');
              }
              pagesAutoSplitByTabRef.current[activeDocTabId] = false;
            }
            return shiftPageGroupsOnInsert(
              basePrev,
              insertAtPage,
              newGroupBatches,
              fileName || 'Document.pdf',
              prevTotal
            );
          });
          setPageQueues((prev) => shiftPageQueuesOnInsert(prev, insertAtPage, totalInserted));
          shiftAuxiliaryMetadataOnInsert(activeDocTabId, insertAtPage, totalInserted);

          releaseLazyPdfJsDocForTab(activeDocTabId, { destroyInCache: true });
          await pageRenderCache.applyStructuralCacheTransform(
            activeDocTabId,
            { kind: 'insert', insertAtPage, insertedCount: totalInserted },
            'forward'
          );
          const nextRev = pageRenderCache.getTabRevision(activeDocTabId);
          pageRenderCache.markPdfiumDocRegisteredExternally(activeDocTabId, nextRev);
          markTabRustDocAhead?.(activeDocTabId);
          clearBlueprintSheetMetaCache(activeDocTabId);
          clearPageDataHubRevision(activeDocTabId, nextRev);
          invalidateDocSnapTargets(activeDocTabId);
          setPdfDoc(null);
          setPdfDocRevision(nextRev);
          setNumPages(nextTotal);
          setDocTabs((prevTabs) =>
            prevTabs.map((t) =>
              t.id === activeDocTabId
                ? {
                    ...t,
                    pdfDoc: null,
                    pdfDocRevision: nextRev,
                    numPages: nextTotal,
                    pageDimensions: nextDims,
                  }
                : t
            )
          );
          setInsertionModalOpen(false);
          showToast(
            `Inserted ${totalInserted} page(s) ${placementLabel} from ${loadedEntries.length} PDF file(s)${
              anyRepaired ? ' (unlocked/repaired)' : ''
            }.`
          );
          return;
        }
      }

      const freshBytes =
        (await awaitTabSanitizationIfPending(activeDocTabId, 'inserting pages')) ??
        (ensureTabBytesSyncedFromRust ? await ensureTabBytesSyncedFromRust(activeDocTabId) : null);
      if (!freshBytes) return;
      if (activeDocTabId) {
        pushedUndo = await pushStructuralUndoPoint({
          tabId: activeDocTabId,
          label: expectedInserted === 1 ? 'Insert Page' : 'Insert Pages',
          preBytes: freshBytes,
          cacheOp: { kind: 'insert', insertAtPage, insertedCount: expectedInserted },
          preAnnotations: annotationsRef.current,
          prePageQueues: pageQueuesRef.current,
          preActiveQueueId: activePageQueueIdRef.current,
          focusPage: insertAtPage,
          prePageDimensions: pageDimensionsRef.current,
          preImportedPageGroups: importedPageGroupsRef.current,
          preOcrBlocks: ocrBlocksRef.current,
          preOcrPageMeta: ocrPageMetaRef.current,
          preDetectedLinesByPage: detectedLinesByPageRef.current,
          detachedSourceRestore: options?.detachedSourceRestore ?? null,
        });
      }

      const mergeResult = await mergeExternalPdfsAtPosition(
        freshBytes,
        loadedEntries.map((entry) => entry.loaded.workingPdfBytes),
        insertAtPage
      );
      if (pushedUndo && pushedUndo.cacheOp.kind === 'insert') {
        pushedUndo.cacheOp.insertedCount = mergeResult.totalInserted;
      }

      let nextOriginal = mergeResult.bytes;
      const curOrigBytes = originalRawPdfBytesRef.current;
      const anyIncomingRawDiffers = loadedEntries.some(
        (entry) => entry.loaded.originalRawPdfBytes !== entry.loaded.workingPdfBytes
      );
      if (curOrigBytes && (curOrigBytes !== freshBytes || anyIncomingRawDiffers)) {
        try {
          const origMerge = await mergeExternalPdfsAtPosition(
            curOrigBytes,
            loadedEntries.map((entry) => entry.loaded.originalRawPdfBytes),
            insertAtPage
          );
          nextOriginal = origMerge.bytes;
        } catch {
          nextOriginal = curOrigBytes;
        }
      }

      const totalInserted = mergeResult.totalInserted;
      const accumulatedIngested: PdfAnnotation[] = [];
      const accumulatedOcr: OcrResultBlock[] = [];
      const accumulatedMeta: Record<number, OcrPageState> = {};
      const accumulatedLines: Record<number, VectorLineSnapTarget[]> = {};
      const accumulatedDims: Record<number, PageDimension> = {};
      const newGroupBatches: Array<{
        fileName: string;
        pageCount: number;
        insertedAt: number;
      }> = [];

      let runningCursor = insertAtPage;
      const batchBaseTs = Date.now();

      loadedEntries.forEach((entry, idx) => {
        const count = mergeResult.insertedCounts[idx] ?? entry.loaded.pageCount;
        const pageOffset = runningCursor - 1;

        entry.loaded.annotations.forEach((a) => {
          accumulatedIngested.push({
            ...cloneAnnotationDeep(a),
            id: `annot-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            pageNumber: a.pageNumber + pageOffset,
          });
        });
        entry.loaded.ocrBlocks.forEach((b) => {
          accumulatedOcr.push({
            ...b,
            id: `ocr-${b.pageNumber + pageOffset}-${Math.random().toString(36).slice(2, 7)}`,
            pageNumber: b.pageNumber + pageOffset,
          });
        });
        if (entry.loaded.ocrPageMeta) {
          Object.values(entry.loaded.ocrPageMeta).forEach((m) => {
            const p = m.pageNumber + pageOffset;
            accumulatedMeta[p] = { ...m, pageNumber: p };
          });
        }
        if (entry.loaded.detectedLinesByPage) {
          Object.entries(entry.loaded.detectedLinesByPage).forEach(([k, lines]) => {
            accumulatedLines[Number(k) + pageOffset] = lines;
          });
        }
        if (entry.incomingDims) {
          Object.values(entry.incomingDims).forEach((d) => {
            const p = d.pageNumber + pageOffset;
            accumulatedDims[p] = { ...d, pageNumber: p };
          });
        }

        newGroupBatches.push({
          fileName: entry.fileName,
          pageCount: count,
          insertedAt: batchBaseTs + idx,
        });
        runningCursor += count;
      });

      setAnnotations((prev) => [
        ...prev.map((a) =>
          a.pageNumber >= insertAtPage ? { ...a, pageNumber: a.pageNumber + totalInserted } : a
        ),
        ...accumulatedIngested,
      ]);
      setOcrBlocks((prev) => [
        ...prev.map((b) =>
          b.pageNumber >= insertAtPage ? { ...b, pageNumber: b.pageNumber + totalInserted } : b
        ),
        ...accumulatedOcr,
      ]);
      setOcrPageMeta((prev) => ({
        ...shiftRecordOnInsert(prev, insertAtPage, totalInserted, (m, nextNum) => ({
          ...m,
          pageNumber: nextNum,
        })),
        ...accumulatedMeta,
      }));
      setDetectedLinesByPage((prev) => ({
        ...shiftRecordOnInsert(prev, insertAtPage, totalInserted),
        ...accumulatedLines,
      }));
      setPageDimensions((prev) => {
        const nextDims: Record<number, PageDimension> = {
          ...shiftRecordOnInsert(prev, insertAtPage, totalInserted, (d, nextNum) => ({
            ...d,
            pageNumber: nextNum,
          })),
          ...accumulatedDims,
        };
        pageDimensionsRef.current = nextDims;
        return nextDims;
      });
      const isStartOrEndInsert = insertAtPage === 1 || insertAtPage === prevTotal + 1;
      setImportedPageGroups((prev) => {
        let basePrev = prev;
        if (activeDocTabId && pagesAutoSplitByTabRef.current[activeDocTabId]) {
          if (isStartOrEndInsert) {
            basePrev = collapseAutoSplitGroups(prev, fileName || 'Document.pdf');
          }
          pagesAutoSplitByTabRef.current[activeDocTabId] = false;
        }
        return shiftPageGroupsOnInsert(
          basePrev,
          insertAtPage,
          newGroupBatches,
          fileName || 'Document.pdf',
          prevTotal
        );
      });
      setPageQueues((prev) => shiftPageQueuesOnInsert(prev, insertAtPage, totalInserted));
      shiftAuxiliaryMetadataOnInsert(activeDocTabId, insertAtPage, totalInserted);

      if (activeDocTabId) {
        await pageRenderCache.applyStructuralCacheTransform(
          activeDocTabId,
          { kind: 'insert', insertAtPage, insertedCount: totalInserted },
          'forward'
        );
        const nextRev = pageRenderCache.getTabRevision(activeDocTabId);
        clearBlueprintSheetMetaCache(activeDocTabId);
        clearPageDataHubRevision(activeDocTabId, nextRev);
        invalidateDocSnapTargets(activeDocTabId);
        if (pageRenderCache.isPdfiumAvailable()) {
          releaseLazyPdfJsDocForTab(activeDocTabId, { destroyInCache: true });
          await pageRenderCache.registerPdfiumDocument({
            docKey: activeDocTabId,
            revision: nextRev,
            filePath: null,
            bytes: mergeResult.bytes,
            useDiskPath: false,
          });
          pdfDocForBytesRef.current = mergeResult.bytes;
          setPdfDoc(null);
          setPdfDocRevision(nextRev);
          setNumPages(prevTotal + totalInserted);
        }
      }
      setOriginalRawPdfBytes(nextOriginal);
      setPdfBytes(mergeResult.bytes);
      if (activeDocTabId) {
        void savePersistedTabBinary(activeDocTabId, nextOriginal, mergeResult.bytes);
      }
      setInsertionModalOpen(false);

      showToast(
        `Inserted ${totalInserted} page(s) ${placementLabel} from ${loadedEntries.length} PDF file(s)${
          anyRepaired ? ' (unlocked/repaired)' : ''
        }.`
      );
    } catch (err) {
      rollbackStructuralUndoPoint(activeDocTabId, pushedUndo?.blobKey ?? null);
      console.error('Insertion mode merge failed:', err);
      showToast('Could not insert selected PDF file(s).');
    } finally {
      setPageOpActivityStatus(null);
      setIsBusy(false);
    }
  };

  const handleInsertFilesAtPlacement = async (
    fileList: File[] | FileList,
    placement: 'start' | 'after-current' | 'after-page' | 'end',
    explicitAfterPage?: number
  ) => {
    const validFiles = Array.from(fileList).filter((f) => {
      const lower = f.name.toLowerCase();
      return lower.endsWith('.pdf') || lower.endsWith('.hez') || f.type === 'application/pdf';
    });
    if (validFiles.length === 0) {
      showToast('Please drop or select valid PDF file(s) to insert.');
      return;
    }
    const sources: Array<{ name: string; bytes: Uint8Array }> = [];
    for (const file of validFiles) {
      sources.push({
        name: file.name,
        bytes: new Uint8Array(await file.arrayBuffer()),
      });
    }
    await handleInsertSourcesAtPlacement(sources, placement, explicitAfterPage);
  };

  const handleInsertDesktopFilesAtPlacement = async (
    files: DesktopOpenedFile[],
    placement: 'start' | 'after-current' | 'after-page' | 'end',
    explicitAfterPage?: number
  ) => {
    const desktop = getDesktopBridge();
    const candidates = files.filter((f) => {
      const lower = (f.name || f.path || '').toLowerCase();
      return lower.endsWith('.pdf') || lower.endsWith('.hez');
    });
    const validSources: Array<{ name: string; bytes: Uint8Array }> = [];
    let detachedSourceRestore: DetachedSourceRestoreInfo | null = null;
    for (const f of candidates) {
      const name = f.name || f.path.split(/[\\/]/).pop() || 'Document.pdf';
      const { cleanedTabStateJson, insertRestoreMeta } = stripInsertRestoreMetaFromTabStateJson(
        f.tabStateJson
      );
      let bytes = f.bytes && f.bytes.byteLength > 0 ? f.bytes : undefined;
      if (!bytes && desktop?.readFileFromPath) {
        const readCandidatePath =
          f.transferPath?.trim() || insertRestoreMeta?.transferPath?.trim() || f.path?.trim() || '';
        if (readCandidatePath) {
          try {
            const loaded = await desktop.readFileFromPath(readCandidatePath);
            if (loaded?.bytes && loaded.bytes.byteLength > 0) {
              bytes = loaded.bytes;
            }
          } catch (err) {
            console.error('Failed to read desktop file for insertion:', readCandidatePath, err);
          }
        }
      }
      if (bytes && bytes.byteLength > 0) {
        if (!detachedSourceRestore && insertRestoreMeta) {
          detachedSourceRestore = {
            sourceWindowLabel: insertRestoreMeta.sourceWindowLabel,
            sourceBounds: insertRestoreMeta.sourceBounds,
            originalTabIndex: insertRestoreMeta.originalTabIndex,
            wasLastTabInWindow: insertRestoreMeta.wasLastTabInWindow,
            fileName: name,
            filePath: f.path?.trim() || null,
            transferPath: insertRestoreMeta.transferPath ?? f.transferPath ?? null,
            tabStateJson: cleanedTabStateJson,
          };
        }
        const parsedTabState = parseDetachedTabStateJson(cleanedTabStateJson);
        if (parsedTabState) {
          const parsedAnnotations = Array.isArray(parsedTabState.annotations)
            ? parsedTabState.annotations
            : [];
          const parsedOcrBlocks = Array.isArray(parsedTabState.ocrBlocks)
            ? parsedTabState.ocrBlocks
            : [];
          const parsedOcrPageMeta = parsedTabState.ocrPageMeta || {};
          const parsedDetectedLines = parsedTabState.detectedLinesByPage || {};
          const parsedPageDimensions = parsedTabState.pageDimensions || {};
          const hasPreservableTabState =
            parsedAnnotations.length > 0 ||
            parsedOcrBlocks.length > 0 ||
            Object.keys(parsedOcrPageMeta).length > 0 ||
            Object.keys(parsedDetectedLines).length > 0 ||
            Object.keys(parsedPageDimensions).length > 0;

          if (hasPreservableTabState) {
            try {
              bytes = await exportPdfWithHezProject({
                originalRawPdfBytes: bytes,
                workingPdfBytes: bytes,
                fileName: name,
                annotations: parsedAnnotations,
                ocrBlocks: parsedOcrBlocks,
                ocrPageMeta: parsedOcrPageMeta,
                detectedLinesByPage: parsedDetectedLines,
                importedPageGroups: parsedTabState.importedPageGroups,
                pageQueues: parsedTabState.pageQueues,
                activePageQueueId: parsedTabState.activePageQueueId ?? null,
                printHistory: parsedTabState.printHistory,
                printMarginSettings: parsedTabState.printMarginSettings,
                userModifications: {
                  currentPage: parsedTabState.currentPage || 1,
                  scale: parsedTabState.scale || 1.15,
                  fitMode: parsedTabState.fitMode || 'fit-width',
                  zoomMode: parsedTabState.zoomMode || 'fit-width',
                  scrollLeft: parsedTabState.scrollLeft || 0,
                  scrollTop: parsedTabState.scrollTop || 0,
                  pageDimensions: parsedPageDimensions,
                  distanceScale: parsedTabState.distanceScale ?? { ...distanceScale },
                  measureSettings: parsedTabState.measureSettings ?? { ...measureSettings },
                  importedPageGroups: parsedTabState.importedPageGroups,
                  pageQueues: parsedTabState.pageQueues,
                  activePageQueueId: parsedTabState.activePageQueueId ?? null,
                  printHistory: parsedTabState.printHistory,
                  printMarginSettings: parsedTabState.printMarginSettings,
                  viewMode: parsedTabState.viewMode,
                  viewModeUserOverridden: parsedTabState.viewModeUserOverridden,
                  previousViewMode: parsedTabState.previousViewMode,
                  modifiedAt: Date.now(),
                },
              });
            } catch (bakeErr) {
              console.warn(
                `Failed to bake tabStateJson via exportPdfWithHezProject for "${name}", falling back to flattenAnnotationsToPdf:`,
                bakeErr
              );
              if (parsedAnnotations.length > 0) {
                try {
                  bytes = await flattenAnnotationsToPdf(bytes, parsedAnnotations);
                } catch (flatErr) {
                  console.warn(
                    `Failed to flatten annotations for inserted file "${name}":`,
                    flatErr
                  );
                }
              }
            }
          }
        }
        validSources.push({ name, bytes });
      }
    }
    if (validSources.length === 0) {
      return;
    }
    await handleInsertSourcesAtPlacement(validSources, placement, explicitAfterPage, {
      detachedSourceRestore,
    });
  };

  const handleDeletePages = async (rangeStr: string) => {
    if (isReadOnlyRef?.current) return;
    if (!pdfBytes && !(activeDocTabId && numPages > 0)) return;
    if (activeDocTabId && deskewJobsByTab[activeDocTabId]) {
      showToast('Wait for active scan deskew to finish before deleting pages.');
      return;
    }
    const targets = parsePageRange(rangeStr, numPages);
    if (targets.length === 0) {
      showToast('Enter a valid page number or range.');
      return;
    }
    if (targets.length >= numPages) {
      showToast('Cannot delete all pages from the document.');
      return;
    }
    cancelOcrJobForTab(activeDocTabId);
    if (activeDocTabId) getOcrGeometryEngine().clearDocCache(activeDocTabId);
    const sortedTargets = Array.from(new Set(targets)).sort((a, b) => a - b);
    setIsBusy(true);
    setPageOpActivityStatus(
      sortedTargets.length === 1
        ? 'Deleting page...'
        : `Deleting ${sortedTargets.length} pages...`
    );
    let pushedUndo: StructuralUndoPayload | null = null;
    try {
      // Yield one animation frame so button spinner and BackgroundActivityPill paint before mutating
      await new Promise<void>((r) => requestAnimationFrame(() => r()));

      const prevTotal = Math.max(1, numPages);
      // Fast Rust-resident in-place page deletion (zero 101 MB IPC, zero OPFS writes)
      const desktop = getDesktopBridge();
      const hasPendingSanitize = Boolean(
        activeDocTabId && bgSanitizePromisesRef?.current[activeDocTabId]
      );
      if (
        activeDocTabId &&
        !hasPendingSanitize &&
        pageRenderCache.isPdfiumAvailable() &&
        desktop?.structuralDeleteDoc
      ) {
        const undoBlobKey = makeUndoBlobKey(activeDocTabId);
        const expectedNextRev = pageRenderCache.getTabRevision(activeDocTabId) + 1;
        let rustSucceeded = false;
        try {
          await desktop.structuralDeleteDoc({
            docKey: activeDocTabId,
            nextRevision: expectedNextRev,
            undoSnapshotKey: undoBlobKey,
            pageNumbers: sortedTargets,
          });
          rustSucceeded = true;
        } catch (rustErr) {
          console.warn('[HezPDF] structuralDeleteDoc failed, falling back to bytes path:', rustErr);
        }
        if (rustSucceeded) {
          const nextTotal = Math.max(1, prevTotal - sortedTargets.length);
          pushedUndo = await pushStructuralUndoPoint({
            tabId: activeDocTabId,
            label: sortedTargets.length === 1 ? 'Delete Page' : 'Delete Pages',
            rustSnapshotKey: undoBlobKey,
            cacheOp: { kind: 'delete', deletedPages: sortedTargets },
            preAnnotations: annotationsRef.current,
            prePageQueues: pageQueuesRef.current,
            preActiveQueueId: activePageQueueIdRef.current,
            focusPage: sortedTargets[0] ?? currentPageRef.current,
            prePageDimensions: pageDimensionsRef.current,
            preImportedPageGroups: importedPageGroupsRef.current,
            preOcrBlocks: ocrBlocksRef.current,
            preOcrPageMeta: ocrPageMetaRef.current,
            preDetectedLinesByPage: detectedLinesByPageRef.current,
          });

          const targetSet = new Set(sortedTargets);
          setAnnotations((prev) =>
            prev
              .filter((a) => !targetSet.has(a.pageNumber))
              .map((a) => {
                const deletedBefore = sortedTargets.filter((t) => t < a.pageNumber).length;
                return deletedBefore > 0 ? { ...a, pageNumber: a.pageNumber - deletedBefore } : a;
              })
          );
          setOcrBlocks((prev) =>
            prev
              .filter((b) => !targetSet.has(b.pageNumber))
              .map((b) => {
                const deletedBefore = sortedTargets.filter((t) => t < b.pageNumber).length;
                return deletedBefore > 0 ? { ...b, pageNumber: b.pageNumber - deletedBefore } : b;
              })
          );
          setOcrPageMeta((prev) =>
            shiftRecordOnDelete(prev, sortedTargets, (m, nextNum) => ({ ...m, pageNumber: nextNum }))
          );
          setDetectedLinesByPage((prev) => shiftRecordOnDelete(prev, sortedTargets));
          setSelectedAnnotationIds([]);
          const nextDims = shiftRecordOnDelete(
            pageDimensionsRef.current,
            sortedTargets,
            (d, nextNum) => ({ ...d, pageNumber: nextNum })
          );
          pageDimensionsRef.current = nextDims;
          setPageDimensions(nextDims);
          setImportedPageGroups((prev) =>
            shiftPageGroupsOnDelete(prev, sortedTargets, fileName || 'Document.pdf', prevTotal)
          );
          setPageQueues((prev) => shiftPageQueuesOnDelete(prev, sortedTargets));
          shiftAuxiliaryMetadataOnDelete(activeDocTabId, sortedTargets);
          const { linkPreviewClosed } = remapNavigationAndModalsOnDelete(
            activeDocTabId,
            sortedTargets
          );

          releaseLazyPdfJsDocForTab(activeDocTabId, { destroyInCache: true });
          await pageRenderCache.applyStructuralCacheTransform(
            activeDocTabId,
            { kind: 'delete', deletedPages: sortedTargets },
            'forward'
          );
          const nextRev = pageRenderCache.getTabRevision(activeDocTabId);
          pageRenderCache.markPdfiumDocRegisteredExternally(activeDocTabId, nextRev);
          markTabRustDocAhead?.(activeDocTabId);
          clearBlueprintSheetMetaCache(activeDocTabId);
          clearPageDataHubRevision(activeDocTabId, nextRev);
          invalidateDocSnapTargets(activeDocTabId);
          setPdfDoc(null);
          setPdfDocRevision(nextRev);
          setNumPages(nextTotal);
          const clampedCurrent = Math.max(1, Math.min(nextTotal, currentPageRef.current));
          if (clampedCurrent !== currentPageRef.current) {
            setCurrentPage(clampedCurrent);
          }
          setDocTabs((prevTabs) =>
            prevTabs.map((t) =>
              t.id === activeDocTabId
                ? {
                    ...t,
                    pdfDoc: null,
                    pdfDocRevision: nextRev,
                    numPages: nextTotal,
                    pageDimensions: nextDims,
                  }
                : t
            )
          );
          setPageModalMode(null);
          showToast(
            linkPreviewClosed
              ? `Deleted ${sortedTargets.length} page(s). Preview closed — page was deleted.`
              : `Deleted ${sortedTargets.length} page(s).`
          );
          return;
        }
      }

      const freshBytes =
        (await awaitTabSanitizationIfPending(activeDocTabId, 'deleting pages')) ??
        (ensureTabBytesSyncedFromRust ? await ensureTabBytesSyncedFromRust(activeDocTabId) : null);
      if (!freshBytes) return;
      if (activeDocTabId) {
        pushedUndo = await pushStructuralUndoPoint({
          tabId: activeDocTabId,
          label: sortedTargets.length === 1 ? 'Delete Page' : 'Delete Pages',
          preBytes: freshBytes,
          cacheOp: { kind: 'delete', deletedPages: sortedTargets },
          preAnnotations: annotationsRef.current,
          prePageQueues: pageQueuesRef.current,
          preActiveQueueId: activePageQueueIdRef.current,
          focusPage: sortedTargets[0] ?? currentPageRef.current,
          prePageDimensions: pageDimensionsRef.current,
          preImportedPageGroups: importedPageGroupsRef.current,
          preOcrBlocks: ocrBlocksRef.current,
          preOcrPageMeta: ocrPageMetaRef.current,
          preDetectedLinesByPage: detectedLinesByPageRef.current,
        });
      }
      const next = await deletePdfPages(freshBytes, sortedTargets);
      let nextOriginal = next;
      const curOrigBytes = originalRawPdfBytesRef.current;
      if (curOrigBytes && curOrigBytes !== freshBytes) {
        try {
          nextOriginal = await deletePdfPages(curOrigBytes, sortedTargets);
        } catch {
          nextOriginal = curOrigBytes;
        }
      }

      const targetSet = new Set(sortedTargets);
      setAnnotations((prev) =>
        prev
          .filter((a) => !targetSet.has(a.pageNumber))
          .map((a) => {
            const deletedBefore = sortedTargets.filter((t) => t < a.pageNumber).length;
            return deletedBefore > 0 ? { ...a, pageNumber: a.pageNumber - deletedBefore } : a;
          })
      );
      setOcrBlocks((prev) =>
        prev
          .filter((b) => !targetSet.has(b.pageNumber))
          .map((b) => {
            const deletedBefore = sortedTargets.filter((t) => t < b.pageNumber).length;
            return deletedBefore > 0 ? { ...b, pageNumber: b.pageNumber - deletedBefore } : b;
          })
      );
      setOcrPageMeta((prev) =>
        shiftRecordOnDelete(prev, sortedTargets, (m, nextNum) => ({ ...m, pageNumber: nextNum }))
      );
      setDetectedLinesByPage((prev) => shiftRecordOnDelete(prev, sortedTargets));
      setSelectedAnnotationIds([]);
      setPageDimensions((prev) =>
        shiftRecordOnDelete(prev, sortedTargets, (d, nextNum) => ({ ...d, pageNumber: nextNum }))
      );
      setImportedPageGroups((prev) =>
        shiftPageGroupsOnDelete(prev, sortedTargets, fileName || 'Document.pdf', prevTotal)
      );
      setPageQueues((prev) => shiftPageQueuesOnDelete(prev, sortedTargets));
      shiftAuxiliaryMetadataOnDelete(activeDocTabId, sortedTargets);
      const { linkPreviewClosed: fallbackPreviewClosed } = remapNavigationAndModalsOnDelete(
        activeDocTabId,
        sortedTargets
      );

      if (activeDocTabId) {
        await pageRenderCache.applyStructuralCacheTransform(
          activeDocTabId,
          { kind: 'delete', deletedPages: sortedTargets },
          'forward'
        );
        const nextRev = pageRenderCache.getTabRevision(activeDocTabId);
        clearBlueprintSheetMetaCache(activeDocTabId);
        clearPageDataHubRevision(activeDocTabId, nextRev);
        invalidateDocSnapTargets(activeDocTabId);
        if (pageRenderCache.isPdfiumAvailable()) {
          releaseLazyPdfJsDocForTab(activeDocTabId, { destroyInCache: true });
          await pageRenderCache.registerPdfiumDocument({
            docKey: activeDocTabId,
            revision: nextRev,
            filePath: null,
            bytes: next,
            useDiskPath: false,
          });
          pdfDocForBytesRef.current = next;
          setPdfDoc(null);
          setPdfDocRevision(nextRev);
          setNumPages(Math.max(1, prevTotal - sortedTargets.length));
        }
      }
      setOriginalRawPdfBytes(nextOriginal);
      setPdfBytes(next);
      if (activeDocTabId) {
        void savePersistedTabBinary(activeDocTabId, nextOriginal, next);
      }
      setPageModalMode(null);
      showToast(
        fallbackPreviewClosed
          ? `Deleted ${sortedTargets.length} page(s). Preview closed — page was deleted.`
          : `Deleted ${sortedTargets.length} page(s).`
      );
    } catch (err) {
      rollbackStructuralUndoPoint(activeDocTabId, pushedUndo?.blobKey ?? null);
      showToast((err as Error).message || 'Delete failed.');
    } finally {
      setPageOpActivityStatus(null);
      setIsBusy(false);
    }
  };

  const handleRunExportIndividualPdfs = useCallback(
    async (exportParams: {
      entries: SplitExportEntry[];
      includeMarkups: boolean;
      signal: AbortSignal;
      onProgress: (progress: SplitExportProgress) => void;
    }): Promise<SplitExportResult> => {
      const activeTab = docTabsRef.current.find((t) => t.id === activeDocTabId);
      const desktop = getDesktopBridge();

      // Native desktop folder picker + batch file writer (progressive enhancement)
      if (desktop?.pickFolderDialog && desktop?.writeFilesToFolder) {
        setNativeDialogOverlay?.({ kind: 'folder', phase: 'picking' });
        let folderPath: string | null = null;
        try {
          folderPath = await desktop.pickFolderDialog({
            defaultDir: dirnameFromPath(activeTab?.filePath),
            title: 'Select Export Folder',
          });
        } finally {
          setNativeDialogOverlay?.(null);
        }
        if (!folderPath) {
          return { cancelled: true, exportedCount: 0, mode: 'tauri' };
        }

        const annotationsByPageMap = new Map<number, PdfAnnotation[]>();
        for (const ann of annotations) {
          const list = annotationsByPageMap.get(ann.pageNumber);
          if (list) list.push(ann);
          else annotationsByPageMap.set(ann.pageNumber, [ann]);
        }
        const ocrBlocksByPageMap = new Map<number, OcrResultBlock[]>();
        for (const blk of ocrBlocks) {
          const list = ocrBlocksByPageMap.get(blk.pageNumber);
          if (list) list.push(blk);
          else ocrBlocksByPageMap.set(blk.pageNumber, [blk]);
        }

        const hasDivergedRawBytes = Boolean(
          originalRawPdfBytes && originalRawPdfBytes !== pdfBytes
        );
        const canUseRustBatchExport = Boolean(
          activeDocTabId &&
            !bgSanitizePromisesRef?.current[activeDocTabId] &&
            pageRenderCache.isPdfiumAvailable() &&
            desktop.structuralBatchExportToDir &&
            desktop.structuralExtractDoc &&
            !hasDivergedRawBytes
        );

        if (canUseRustBatchExport && activeDocTabId) {
          try {
            type PreparedSplitEntry = {
              entry: SplitExportEntry;
              entryPages: number[];
            };
            const cleanEntries: PreparedSplitEntry[] = [];
            const richEntries: PreparedSplitEntry[] = [];

            for (const entry of exportParams.entries) {
              const entryPages =
                entry.pages && entry.pages.length > 0 ? entry.pages : [entry.pageNumber];
              const hasRichData =
                exportParams.includeMarkups &&
                entryPages.some((p) => {
                  const pageAnnots = annotationsByPageMap.get(p);
                  if (pageAnnots && pageAnnots.length > 0) return true;
                  const pageOcr = ocrBlocksByPageMap.get(p);
                  if (pageOcr && pageOcr.length > 0) return true;
                  if (ocrPageMeta?.[p]) return true;
                  const pageLines = detectedLinesByPage?.[p];
                  if (pageLines && pageLines.length > 0) return true;
                  return false;
                });
              if (hasRichData) {
                richEntries.push({ entry, entryPages });
              } else {
                cleanEntries.push({ entry, entryPages });
              }
            }

            const totalEntries = exportParams.entries.length;
            let cleanCount = 0;
            let richCount = 0;

            if (exportParams.signal.aborted) {
              return { cancelled: true, exportedCount: 0, mode: 'tauri' };
            }

            // Step A: Clean entries directly in Rust (zero 101 MB IPC, zero JS pdf-lib)
            if (cleanEntries.length > 0) {
              exportParams.onProgress({
                current: 1,
                total: totalEntries,
                fileName: cleanEntries[0].entry.fileName,
                pageNumber: cleanEntries[0].entryPages[0],
              });

              const batchRes = await desktop.structuralBatchExportToDir!({
                docKey: activeDocTabId,
                outputDir: folderPath,
                entries: cleanEntries.map((item) => ({
                  fileName: item.entry.fileName,
                  pages: item.entryPages,
                })),
              });
              cleanCount =
                typeof batchRes?.exportedCount === 'number' &&
                Number.isFinite(batchRes.exportedCount)
                  ? batchRes.exportedCount
                  : cleanEntries.length;

              const lastClean = cleanEntries[cleanEntries.length - 1];
              exportParams.onProgress({
                current: Math.min(totalEntries, Math.max(1, cleanCount)),
                total: totalEntries,
                fileName: lastClean.entry.fileName,
                pageNumber: lastClean.entryPages[0],
              });

              if (exportParams.signal.aborted) {
                return { cancelled: true, exportedCount: cleanCount, mode: 'tauri' };
              }
            }

            // Step B: Rich entries via tiny Rust-extracted buffers + exportPdfWithHezProject, streamed to disk
            for (let idx = 0; idx < richEntries.length; idx++) {
              if (exportParams.signal.aborted) {
                return {
                  cancelled: true,
                  exportedCount: cleanCount + richCount,
                  mode: 'tauri',
                };
              }
              const { entry, entryPages } = richEntries[idx];
              exportParams.onProgress({
                current: Math.min(totalEntries, cleanCount + idx + 1),
                total: totalEntries,
                fileName: entry.fileName,
                pageNumber: entryPages[0],
              });

              const groupWorkingBytes = await desktop.structuralExtractDoc!({
                docKey: activeDocTabId,
                pageNumbers: entryPages,
              });

              if (exportParams.signal.aborted) {
                return {
                  cancelled: true,
                  exportedCount: cleanCount + richCount,
                  mode: 'tauri',
                };
              }

              const remappedAnnots: PdfAnnotation[] = [];
              const remappedOcrBlocks: OcrResultBlock[] = [];
              const remappedOcrMeta: Record<number, OcrPageState> = {};
              const remappedDetectedLines: Record<number, VectorLineSnapTarget[]> = {};
              const remappedDims: Record<number, PageDimension> = {};
              const seenAnnotIds = new Set<string>();
              const seenOcrIds = new Set<string>();
              let hasOcrMeta = false;
              let hasDetectedLines = false;

              entryPages.forEach((origP, pageIdx) => {
                const newPage = pageIdx + 1;
                const pageAnnots = annotationsByPageMap.get(origP);
                if (pageAnnots) {
                  for (const ann of pageAnnots) {
                    const nextId = seenAnnotIds.has(ann.id) ? `${ann.id}__p${newPage}` : ann.id;
                    seenAnnotIds.add(nextId);
                    remappedAnnots.push({ ...ann, id: nextId, pageNumber: newPage });
                  }
                }
                const pageOcr = ocrBlocksByPageMap.get(origP);
                if (pageOcr) {
                  for (const blk of pageOcr) {
                    const nextId = seenOcrIds.has(blk.id) ? `${blk.id}__p${newPage}` : blk.id;
                    seenOcrIds.add(nextId);
                    remappedOcrBlocks.push({ ...blk, id: nextId, pageNumber: newPage });
                  }
                }
                const pageOcrState = ocrPageMeta?.[origP];
                if (pageOcrState) {
                  remappedOcrMeta[newPage] = { ...pageOcrState };
                  hasOcrMeta = true;
                }
                const pageLines = detectedLinesByPage?.[origP];
                if (pageLines && pageLines.length > 0) {
                  remappedDetectedLines[newPage] = pageLines;
                  hasDetectedLines = true;
                }
                const dim = pageDimensions[origP];
                if (dim) {
                  remappedDims[newPage] = { ...dim };
                }
              });

              const outBytes = await exportPdfWithHezProject({
                originalRawPdfBytes: groupWorkingBytes,
                workingPdfBytes: groupWorkingBytes,
                fileName: entry.fileName,
                annotations: remappedAnnots,
                ocrBlocks: remappedOcrBlocks,
                ocrPageMeta: hasOcrMeta ? remappedOcrMeta : undefined,
                detectedLinesByPage: hasDetectedLines ? remappedDetectedLines : undefined,
                userModifications: {
                  currentPage: 1,
                  scale: 1,
                  fitMode: 'fit-page',
                  zoomMode: 'fit-page',
                  scrollLeft: 0,
                  scrollTop: 0,
                  pageDimensions: remappedDims,
                  distanceScale: { ...distanceScale },
                  measureSettings: { ...measureSettings },
                  modifiedAt: Date.now(),
                },
              });

              if (exportParams.signal.aborted) {
                return {
                  cancelled: true,
                  exportedCount: cleanCount + richCount,
                  mode: 'tauri',
                };
              }

              await desktop.writeFilesToFolder(folderPath, [
                { name: entry.fileName, bytes: outBytes },
              ]);
              richCount += 1;
              await new Promise<void>((r) => window.setTimeout(r, 0));
            }

            const totalExported = cleanCount + richCount;
            const folderLabel =
              folderPath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || folderPath;
            const pdfLabel = `${totalExported} PDF${totalExported === 1 ? '' : 's'}`;
            showToast(
              `Exported ${pdfLabel} to "${folderLabel}".`,
              desktop.revealInExplorer
                ? {
                    label: 'Open Folder',
                    onClick: () => {
                      void desktop.revealInExplorer?.(folderPath);
                    },
                  }
                : null
            );
            return {
              cancelled: false,
              exportedCount: totalExported,
              mode: 'tauri',
              folderName: folderLabel,
            };
          } catch (rustErr) {
            console.warn(
              '[HezPDF] Rust-resident batch export failed, falling back to JS export:',
              rustErr
            );
          }
        }

        const sanitizedBytes = await awaitTabSanitizationIfPending(
          activeDocTabId,
          'exporting individual PDFs'
        );
        const syncedBytes = ensureTabBytesSyncedFromRust
          ? await ensureTabBytesSyncedFromRust(activeDocTabId)
          : null;
        const freshBytes = syncedBytes ?? sanitizedBytes;
        if (!freshBytes) {
          return { cancelled: true, exportedCount: 0, mode: 'tauri' };
        }

        const workingDoc = await PDFDocument.load(freshBytes, { ignoreEncryption: true });
        let rawDoc: PDFDocument | null = null;
        if (originalRawPdfBytes && originalRawPdfBytes !== freshBytes) {
          try {
            rawDoc = await PDFDocument.load(originalRawPdfBytes, { ignoreEncryption: true });
          } catch {
            rawDoc = null;
          }
        }
        const rawPageCountMatches = Boolean(
          rawDoc && rawDoc.getPageCount() === workingDoc.getPageCount()
        );

        const extractPagesFromLoadedDoc = async (
          srcDoc: PDFDocument,
          fallbackBytes: Uint8Array,
          pages: number[]
        ): Promise<Uint8Array> => {
          const maxP = srcDoc.getPageCount();
          const validZeroIdx = pages.filter((p) => p >= 1 && p <= maxP).map((p) => p - 1);
          if (validZeroIdx.length === 0) {
            return extractPdfPages(fallbackBytes, pages);
          }
          const outDoc = await PDFDocument.create();
          const copied = await outDoc.copyPages(srcDoc, validZeroIdx);
          for (const p of copied) outDoc.addPage(p);
          return outDoc.save({ updateFieldAppearances: false });
        };

        const filesToWrite: Array<{ name: string; bytes: Uint8Array }> = [];
        for (let idx = 0; idx < exportParams.entries.length; idx++) {
          if (exportParams.signal.aborted) {
            return { cancelled: true, exportedCount: 0, mode: 'tauri' };
          }
          const entry = exportParams.entries[idx];
          const entryPages =
            entry.pages && entry.pages.length > 0 ? entry.pages : [entry.pageNumber];

          exportParams.onProgress({
            current: idx + 1,
            total: exportParams.entries.length,
            fileName: entry.fileName,
            pageNumber: entryPages[0],
          });

          const canUseRaw = Boolean(
            rawDoc &&
              rawPageCountMatches &&
              entryPages.every((p) => p >= 1 && p <= rawDoc.getPageCount())
          );

          let outBytes: Uint8Array;
          if (!exportParams.includeMarkups) {
            outBytes =
              canUseRaw && rawDoc
                ? await extractPagesFromLoadedDoc(
                    rawDoc,
                    originalRawPdfBytes || freshBytes,
                    entryPages
                  )
                : await extractPagesFromLoadedDoc(workingDoc, freshBytes, entryPages);
          } else {
            const groupWorkingBytes = await extractPagesFromLoadedDoc(
              workingDoc,
              freshBytes,
              entryPages
            );
            const remappedAnnots: PdfAnnotation[] = [];
            const remappedOcrBlocks: OcrResultBlock[] = [];
            const remappedOcrMeta: Record<number, OcrPageState> = {};
            const remappedDetectedLines: Record<number, VectorLineSnapTarget[]> = {};
            const remappedDims: Record<number, PageDimension> = {};
            const seenAnnotIds = new Set<string>();
            const seenOcrIds = new Set<string>();
            let hasOcrMeta = false;
            let hasDetectedLines = false;

            entryPages.forEach((origP, pageIdx) => {
              const newPage = pageIdx + 1;
              const pageAnnots = annotationsByPageMap.get(origP);
              if (pageAnnots) {
                for (const ann of pageAnnots) {
                  const nextId = seenAnnotIds.has(ann.id) ? `${ann.id}__p${newPage}` : ann.id;
                  seenAnnotIds.add(nextId);
                  remappedAnnots.push({ ...ann, id: nextId, pageNumber: newPage });
                }
              }
              const pageOcr = ocrBlocksByPageMap.get(origP);
              if (pageOcr) {
                for (const blk of pageOcr) {
                  const nextId = seenOcrIds.has(blk.id) ? `${blk.id}__p${newPage}` : blk.id;
                  seenOcrIds.add(nextId);
                  remappedOcrBlocks.push({ ...blk, id: nextId, pageNumber: newPage });
                }
              }
              const pageOcrState = ocrPageMeta?.[origP];
              if (pageOcrState) {
                remappedOcrMeta[newPage] = { ...pageOcrState };
                hasOcrMeta = true;
              }
              const pageLines = detectedLinesByPage?.[origP];
              if (pageLines && pageLines.length > 0) {
                remappedDetectedLines[newPage] = pageLines;
                hasDetectedLines = true;
              }
              const dim = pageDimensions[origP];
              if (dim) {
                remappedDims[newPage] = { ...dim };
              }
            });

            const hasGroupMetadata =
              remappedAnnots.length > 0 ||
              remappedOcrBlocks.length > 0 ||
              hasOcrMeta ||
              hasDetectedLines;

            if (!hasGroupMetadata) {
              outBytes = groupWorkingBytes;
            } else {
              const groupRawBytes =
                canUseRaw && rawDoc
                  ? await extractPagesFromLoadedDoc(
                      rawDoc,
                      originalRawPdfBytes || freshBytes,
                      entryPages
                    )
                  : groupWorkingBytes;
              outBytes = await exportPdfWithHezProject({
                originalRawPdfBytes: groupRawBytes,
                workingPdfBytes: groupWorkingBytes,
                fileName: entry.fileName,
                annotations: remappedAnnots,
                ocrBlocks: remappedOcrBlocks,
                ocrPageMeta: hasOcrMeta ? remappedOcrMeta : undefined,
                detectedLinesByPage: hasDetectedLines ? remappedDetectedLines : undefined,
                userModifications: {
                  currentPage: 1,
                  scale: 1,
                  fitMode: 'fit-page',
                  zoomMode: 'fit-page',
                  scrollLeft: 0,
                  scrollTop: 0,
                  pageDimensions: remappedDims,
                  distanceScale: { ...distanceScale },
                  measureSettings: { ...measureSettings },
                  modifiedAt: Date.now(),
                },
              });
            }
          }

          if (exportParams.signal.aborted) {
            return { cancelled: true, exportedCount: 0, mode: 'tauri' };
          }
          filesToWrite.push({ name: entry.fileName, bytes: outBytes });
          await new Promise<void>((r) => window.setTimeout(r, 0));
        }

        if (exportParams.signal.aborted) {
          return { cancelled: true, exportedCount: 0, mode: 'tauri' };
        }

        await desktop.writeFilesToFolder(folderPath, filesToWrite);
        const folderLabel =
          folderPath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || folderPath;
        const pdfLabel = `${filesToWrite.length} PDF${filesToWrite.length === 1 ? '' : 's'}`;
        showToast(
          `Exported ${pdfLabel} to "${folderLabel}".`,
          desktop.revealInExplorer
            ? {
                label: 'Open Folder',
                onClick: () => {
                  void desktop.revealInExplorer?.(folderPath);
                },
              }
            : null
        );
        return {
          cancelled: false,
          exportedCount: filesToWrite.length,
          mode: 'tauri',
          folderName: folderLabel,
        };
      }

      const sanitizedBytes = await awaitTabSanitizationIfPending(
        activeDocTabId,
        'exporting individual PDFs'
      );
      const syncedBytes = ensureTabBytesSyncedFromRust
        ? await ensureTabBytesSyncedFromRust(activeDocTabId)
        : null;
      const freshBytes = syncedBytes ?? sanitizedBytes;
      if (!freshBytes) {
        return { cancelled: true, exportedCount: 0, mode: 'none' };
      }

      const result = await exportIndividualPdfs({
        workingPdfBytes: freshBytes,
        originalRawPdfBytes,
        sourceFilePath: activeTab?.filePath ?? undefined,
        sourceFileName: fileName || 'Document.pdf',
        entries: exportParams.entries,
        includeMarkups: exportParams.includeMarkups,
        annotations,
        ocrBlocks,
        ocrPageMeta,
        detectedLinesByPage,
        pageDimensions,
        distanceScale,
        measureSettings,
        signal: exportParams.signal,
        onProgress: exportParams.onProgress,
      });

      if (result.cancelled) {
        if (result.exportedCount > 0) {
          showToast(
            `Export cancelled after ${result.exportedCount} PDF${
              result.exportedCount === 1 ? '' : 's'
            }.`
          );
        }
        return result;
      }

      if (result.exportedCount > 0) {
        const pdfLabel = `${result.exportedCount} PDF${result.exportedCount === 1 ? '' : 's'}`;
        if (result.mode === 'zip' && result.zipFileName) {
          const fallbackNote =
            result.usedZipFallback && result.zipFallbackReason === 'iframe-blocked'
              ? ' (ZIP fallback used inside embedded preview)'
              : '';
          showToast(`Exported ${pdfLabel} in "${result.zipFileName}"${fallbackNote}.`);
        } else {
          showToast(
            `Exported ${pdfLabel}${result.folderName ? ` to "${result.folderName}"` : ''}.`
          );
        }
      }

      return result;
    },
    [
      activeDocTabId,
      annotations,
      awaitTabSanitizationIfPending,
      bgSanitizePromisesRef,
      detectedLinesByPage,
      distanceScale,
      ensureTabBytesSyncedFromRust,
      fileName,
      measureSettings,
      ocrBlocks,
      ocrPageMeta,
      originalRawPdfBytes,
      pageDimensions,
      pdfBytes,
      setNativeDialogOverlay,
      showToast,
    ]
  );

  const handleExtractPages = async (
    rangeStr: string,
    destination: 'new-tab' | 'export' | 'overwrite'
  ) => {
    if (!pdfBytes && !(activeDocTabId && numPages > 0)) return;
    if (destination === 'overwrite' && activeDocTabId && deskewJobsByTab[activeDocTabId]) {
      showToast('Wait for active scan deskew to finish before overwriting the original file.');
      return;
    }

    const rawTargets = parsePageRange(rangeStr, numPages);
    const targets = Array.from(new Set(rawTargets)).sort((a, b) => a - b);
    if (targets.length === 0) {
      showToast('Enter a valid page number or range to extract.');
      return;
    }

    const desktop = getDesktopBridge();
    const activeTab = activeDocTabId
      ? docTabsRef.current.find((t) => t.id === activeDocTabId)
      : undefined;
    const browserSaveHandle = activeDocTabId
      ? savedFileHandleByTabRef.current[activeDocTabId]
      : undefined;

    if (destination === 'overwrite') {
      if (targets.length >= numPages) {
        showToast('Select a subset of pages to overwrite the original file.');
        return;
      }
      if (!(desktop?.saveFileInPlace && activeTab?.filePath) && !browserSaveHandle) {
        showToast('Cannot overwrite original file — no saved file path is linked to this tab.');
        return;
      }
    }

    const base = fileName.replace(/(_edited)?\.pdf$/i, '') || 'document';
    const suggestedName =
      destination === 'export'
        ? buildSmartExtractFilename({
            pages: targets,
            totalPages: numPages,
            isBlueprintMode: viewMode === 'blueprint',
            sourceFileName: fileName,
            sheetMetaByPage: getCachedBlueprintSheetMeta(
              activeDocTabId || 'default',
              pdfDocRevision
            ),
            tabId: activeDocTabId,
            revision: pdfDocRevision,
            ocrBlocks,
          })
        : destination === 'overwrite'
        ? activeTab?.fileName || fileName || 'Document.pdf'
        : `${base}_pages_${targets.join('-')}.pdf`;

    // For browser Save As, invoke showSaveFilePicker before async work so user activation stays valid
    let pickedExportHandle: BrowserFileSystemFileHandle | null = null;
    if (destination === 'export' && !desktop?.saveFileAsDialog) {
      const picker = (window as WindowWithFileSavePicker).showSaveFilePicker;
      if (typeof picker === 'function') {
        try {
          pickedExportHandle = await picker({
            suggestedName,
            types: [
              {
                description: 'PDF Document',
                accept: { 'application/pdf': ['.pdf'] },
              },
            ],
          });
        } catch (err) {
          const errName = err instanceof Error ? err.name : '';
          if (errName === 'AbortError') {
            return;
          }
          if (errName !== 'SecurityError' && errName !== 'NotAllowedError') {
            console.warn('Extract Save As picker failed, falling back to browser download:', err);
          }
          pickedExportHandle = null;
        }
      }
    }

    const outName = pickedExportHandle?.name || suggestedName;

    setIsBusy(true);
    setPageOpActivityStatus(
      targets.length === 1 ? 'Extracting page...' : `Extracting ${targets.length} pages...`
    );
    const stepLogs: string[] = [];

    const pageMap = new Map<number, number>();
    targets.forEach((oldPage, idx) => {
      pageMap.set(oldPage, idx + 1);
    });

    const remappedAnnotations: PdfAnnotation[] = annotations
      .filter((a) => pageMap.has(a.pageNumber))
      .map((a) => ({
        ...cloneAnnotationDeep(a),
        pageNumber: pageMap.get(a.pageNumber)!,
      }));

    const remappedOcrBlocks: OcrResultBlock[] = ocrBlocks
      .filter((b) => pageMap.has(b.pageNumber))
      .map((b) => ({
        ...b,
        pageNumber: pageMap.get(b.pageNumber)!,
      }));

    const remappedOcrPageMeta = remapRecordOnPageMap(ocrPageMeta, pageMap, (m, newPage) => ({
      ...m,
      pageNumber: newPage,
    }));
    const remappedDetectedLines = remapRecordOnPageMap(detectedLinesByPage, pageMap);
    const remappedPageDimensions = remapRecordOnPageMap(
      pageDimensions,
      pageMap,
      (dim, newPageNum) => ({ ...dim, pageNumber: newPageNum })
    );
    const remappedGroups = remapPageGroupsOnExtract(
      importedPageGroups,
      pageMap,
      outName,
      Math.max(1, numPages)
    );
    const remappedQueues = remapPageQueuesOnExtract(pageQueues, pageMap);
    const remappedActiveQueueId =
      activePageQueueId && remappedQueues.some((q) => q.id === activePageQueueId)
        ? activePageQueueId
        : remappedQueues[0]?.id ?? null;

    let pushedUndo: StructuralUndoPayload | null = null;

    try {
      // Yield one animation frame so button spinner and BackgroundActivityPill paint before extracting
      await new Promise<void>((r) => requestAnimationFrame(() => r()));

      if (destination === 'overwrite') {
        const freshBytes =
          (await awaitTabSanitizationIfPending(activeDocTabId, 'extracting pages')) ??
          (ensureTabBytesSyncedFromRust
            ? await ensureTabBytesSyncedFromRust(activeDocTabId)
            : null);
        if (!freshBytes) return;

        const targetSet = new Set(targets);
        const removedPages: number[] = [];
        for (let p = 1; p <= numPages; p++) {
          if (!targetSet.has(p)) removedPages.push(p);
        }

        cancelOcrJobForTab(activeDocTabId);
        if (activeDocTabId) getOcrGeometryEngine().clearDocCache(activeDocTabId);

        if (activeDocTabId) {
          pushedUndo = await pushStructuralUndoPoint({
            tabId: activeDocTabId,
            label:
              targets.length === 1
                ? 'Extract & Overwrite (1 Page)'
                : `Extract & Overwrite (${targets.length} Pages)`,
            preBytes: freshBytes,
            cacheOp: { kind: 'delete', deletedPages: removedPages },
            preAnnotations: annotationsRef.current,
            prePageQueues: pageQueuesRef.current,
            preActiveQueueId: activePageQueueIdRef.current,
            focusPage: targets[0] ?? currentPageRef.current,
            prePageDimensions: pageDimensionsRef.current,
            preImportedPageGroups: importedPageGroupsRef.current,
            preOcrBlocks: ocrBlocksRef.current,
            preOcrPageMeta: ocrPageMetaRef.current,
            preDetectedLinesByPage: detectedLinesByPageRef.current,
          });
        }

        stepLogs.push(
          `[${new Date().toISOString()}] Extracting pages [${targets.join(', ')}] to overwrite "${outName}"`
        );
        const overwriteExtract = await extractPagesForActiveTab(
          targets,
          freshBytes,
          'extracting pages'
        );
        if (!overwriteExtract) return;
        const extractedBaseBytes = overwriteExtract.extractedBytes;
        let nextOriginal = extractedBaseBytes;
        const curOrigBytes = originalRawPdfBytesRef.current;
        if (curOrigBytes && curOrigBytes !== freshBytes) {
          try {
            nextOriginal = await extractPdfPages(curOrigBytes, targets);
          } catch {
            nextOriginal = extractedBaseBytes;
          }
        }

        const overwriteSanitizationSummary: ExportSanitizationSummary = {
          operation: 'extract-export',
          fileName: outName,
          totalAffectedAnnotations: 0,
          allStrippedOutliers: [],
          allDiacriticFallbacks: [],
          totalStrippedControls: 0,
          totalTypographicNormalized: 0,
          entries: [],
          layoutWarnings: [],
        };

        const outBytes = await exportPdfWithHezProject({
          originalRawPdfBytes: nextOriginal,
          workingPdfBytes: extractedBaseBytes,
          fileName: outName,
          annotations: remappedAnnotations,
          ocrBlocks: remappedOcrBlocks,
          ocrPageMeta: remappedOcrPageMeta,
          detectedLinesByPage: remappedDetectedLines,
          importedPageGroups: remappedGroups,
          pageQueues: remappedQueues,
          activePageQueueId: remappedActiveQueueId,
          printHistory,
          userModifications: {
            currentPage: 1,
            scale,
            fitMode,
            zoomMode,
            scrollLeft: 0,
            scrollTop: 0,
            pageDimensions: remappedPageDimensions,
            distanceScale,
            measureSettings,
            importedPageGroups: remappedGroups,
            pageQueues: remappedQueues,
            activePageQueueId: remappedActiveQueueId,
            printHistory,
            viewMode,
            viewModeUserOverridden,
            previousViewMode,
            modifiedAt: Date.now(),
          },
          stepLogs,
          exportSanitizationOut: overwriteSanitizationSummary,
        });

        // Write directly over the original file on disk before committing in-memory tab state
        if (desktop?.saveFileInPlace && activeTab?.filePath) {
          await desktop.saveFileInPlace(activeTab.filePath, outBytes);
        } else if (browserSaveHandle) {
          const copy = new Uint8Array(outBytes.byteLength);
          copy.set(outBytes);
          const writable = await browserSaveHandle.createWritable();
          await writable.write(copy);
          await writable.close();
        }

        // Reload extracted bytes into the active tab and clear stale caches
        if (activeDocTabId) {
          const skipEagerPdfJs = pageRenderCache.isPdfiumAvailable();
          if (skipEagerPdfJs) {
            releaseLazyPdfJsDocForTab(activeDocTabId, { destroyInCache: true });
          }
          const reloadedDoc = skipEagerPdfJs
            ? null
            : await pageRenderCache.getOrLoadTabPdfDoc(
                activeDocTabId,
                extractedBaseBytes
              );
          await pageRenderCache.applyStructuralCacheTransform(
            activeDocTabId,
            { kind: 'delete', deletedPages: removedPages },
            'forward'
          );
          const nextRev = pageRenderCache.getTabRevision(activeDocTabId);
          if (skipEagerPdfJs) {
            await pageRenderCache.registerPdfiumDocument({
              docKey: activeDocTabId,
              revision: nextRev,
              filePath: null,
              bytes: extractedBaseBytes,
              useDiskPath: false,
            });
          }
          clearBlueprintSheetMetaCache(activeDocTabId);
          clearPageDataHubRevision(activeDocTabId, nextRev);
          invalidateDocSnapTargets(activeDocTabId);
          getOcrGeometryEngine().clearDocCache(activeDocTabId);

          const resolvedRemainingPages =
            reloadedDoc?.numPages ??
            Math.max(1, Object.keys(remappedPageDimensions).length);
          pdfDocForBytesRef.current = extractedBaseBytes;
          pdfBytesRef.current = extractedBaseBytes;
          originalRawPdfBytesRef.current = nextOriginal;
          setPdfDoc(reloadedDoc);
          setPdfDocRevision(nextRev);
          setNumPages(resolvedRemainingPages);
          setCurrentPage(1);
          setVirtualWindow({
            start: 1,
            end: Math.min(resolvedRemainingPages, 3),
          });
        }

        setAnnotations(remappedAnnotations);
        setSelectedAnnotationIds([]);
        setSearchMatches([]);
        setOcrBlocks(remappedOcrBlocks);
        setOcrPageMeta(remappedOcrPageMeta);
        setDetectedLinesByPage(remappedDetectedLines);
        setPageDimensions(remappedPageDimensions);
        setImportedPageGroups(remappedGroups);
        setPageQueues(remappedQueues);
        setActivePageQueueId(remappedActiveQueueId);
        shiftAuxiliaryMetadataOnDelete(activeDocTabId, removedPages);
        remapNavigationAndModalsOnDelete(activeDocTabId, removedPages);
        setOriginalRawPdfBytes(nextOriginal);
        setPdfBytes(extractedBaseBytes);

        if (activeDocTabId) {
          const now = Date.now();
          await savePersistedTabBinary(activeDocTabId, nextOriginal, extractedBaseBytes);
          setDocTabs((prevTabs) => {
            const nextTabs = prevTabs.map((t) => {
              if (t.id !== activeDocTabId) return t;
              const updated: PdfDocumentTab = {
                ...t,
                originalRawPdfBytes: nextOriginal,
                pdfBytes: extractedBaseBytes,
                annotations: remappedAnnotations,
                ocrBlocks: remappedOcrBlocks,
                ocrPageMeta: remappedOcrPageMeta,
                detectedLinesByPage: remappedDetectedLines,
                pageDimensions: remappedPageDimensions,
                importedPageGroups: remappedGroups,
                pageQueues: remappedQueues,
                activePageQueueId: remappedActiveQueueId,
                currentPage: 1,
                scrollLeft: 0,
                scrollTop: 0,
                updatedAt: now,
              };
              void savePersistedTabState(extractTabStateForStorage(updated));
              return updated;
            });
            docTabsRef.current = nextTabs;
            return nextTabs;
          });
          markTabClean(activeDocTabId, {
            pdfBytes: extractedBaseBytes,
            annotations: remappedAnnotations,
            ocrBlocks: remappedOcrBlocks,
            pageQueues: remappedQueues,
          });
        }

        setPageModalMode(null);
        if (
          overwriteSanitizationSummary.allStrippedOutliers.length > 0 ||
          overwriteSanitizationSummary.allDiacriticFallbacks.length > 0 ||
          overwriteSanitizationSummary.totalStrippedControls > 0
        ) {
          setExportSanitizationNotice(overwriteSanitizationSummary);
        }
        showToast(
          `Overwrote ${outName} with ${targets.length} extracted page(s). Press Ctrl+Z to undo.`
        );
        return;
      }

      stepLogs.push(
        `[${new Date().toISOString()}] Extracting pages [${targets.join(', ')}] from "${fileName}"`
      );
      const extractResult = await extractPagesForActiveTab(targets, null, 'extracting pages');
      if (!extractResult) return;
      const extractedBaseBytes = extractResult.extractedBytes;

      if (destination === 'new-tab') {
        const snapshottedTabs = buildActiveTabSnapshot(docTabsRef.current);
        const prevActive = snapshottedTabs.find((t) => t.id === activeDocTabIdRef.current);
        if (
          prevActive &&
          (prevActive.pdfBytes ||
            (prevActive.filePath && prevActive.filePath.trim().length > 0 && (prevActive.numPages ?? 0) > 0))
        ) {
          void savePersistedTabState(extractTabStateForStorage(prevActive));
        }

        const now = Date.now();
        const tabId = `doc-${now}-${Math.random().toString(36).slice(2, 8)}`;
        const newTab: PdfDocumentTab = {
          id: tabId,
          fileName: outName,
          originalRawPdfBytes: extractedBaseBytes,
          pdfBytes: extractedBaseBytes,
          annotations: remappedAnnotations,
          ocrBlocks: remappedOcrBlocks,
          ocrPageMeta: remappedOcrPageMeta,
          detectedLinesByPage: remappedDetectedLines,
          pageDimensions: remappedPageDimensions,
          importedPageGroups: remappedGroups,
          pageQueues: remappedQueues,
          activePageQueueId: remappedActiveQueueId,
          printHistory: [],
          currentPage: 1,
          scale,
          fitMode,
          zoomMode,
          scrollLeft: 0,
          scrollTop: 0,
          distanceScale: { ...distanceScale },
          measureSettings: { ...measureSettings },
          hasEmbeddedHez: false,
          activeTool: 'hand',
          lockedTool: null,
          activeTab: 'home',
          lastNonContextualTab: 'home',
          createdAt: now,
          updatedAt: now,
        };

        tabScrollMapRef.current[tabId] = { left: 0, top: 0 };
        await savePersistedTabBinary(tabId, extractedBaseBytes, extractedBaseBytes);
        await savePersistedTabState(extractTabStateForStorage(newTab));

        const nextTabs = [...snapshottedTabs, newTab];
        setDocTabs(nextTabs);
        await savePersistedSessionMeta(
          newTab.id,
          nextTabs
            .filter((t) =>
              Boolean(
                t.pdfBytes || (t.filePath && t.filePath.trim().length > 0 && (t.numPages ?? 0) > 0)
              )
            )
            .map((t) => t.id)
        );
        hydrateTabToWorkspace(newTab);
        setFloatingWindowResetNonce((n) => n + 1);
        setPageModalMode(null);
        showToast(
          `Extracted ${targets.length} page(s) to new tab with ${remappedAnnotations.length} preserved markup(s).`
        );
        return;
      }

      const extractSanitizationSummary: ExportSanitizationSummary = {
        operation: 'extract-export',
        fileName: outName,
        totalAffectedAnnotations: 0,
        allStrippedOutliers: [],
        allDiacriticFallbacks: [],
        totalStrippedControls: 0,
        totalTypographicNormalized: 0,
        entries: [],
        layoutWarnings: [],
      };
      stepLogs.push(
        `[${new Date().toISOString()}] Exporting extracted pages with ${remappedAnnotations.length} annotation(s)`
      );
      const outBytes = await exportPdfWithHezProject({
        originalRawPdfBytes: extractedBaseBytes,
        workingPdfBytes: extractedBaseBytes,
        fileName: outName,
        annotations: remappedAnnotations,
        ocrBlocks: remappedOcrBlocks,
        ocrPageMeta: remappedOcrPageMeta,
        detectedLinesByPage: remappedDetectedLines,
        importedPageGroups: remappedGroups,
        pageQueues: remappedQueues,
        activePageQueueId: remappedActiveQueueId,
        userModifications: {
          currentPage: 1,
          scale,
          fitMode,
          zoomMode,
          scrollLeft: 0,
          scrollTop: 0,
          pageDimensions: remappedPageDimensions,
          distanceScale,
          measureSettings,
          importedPageGroups: remappedGroups,
          pageQueues: remappedQueues,
          activePageQueueId: remappedActiveQueueId,
          modifiedAt: Date.now(),
        },
        stepLogs,
        exportSanitizationOut: extractSanitizationSummary,
      });

      let finalSavedName = outName;
      if (desktop?.saveFileAsDialog) {
        stepLogs.push(`[${new Date().toISOString()}] Opening native Save As dialog (${outName})`);
        setNativeDialogOverlay?.({ kind: 'save-as', phase: 'picking' });
        let savedResult: { path: string; name: string } | null = null;
        try {
          savedResult = await desktop.saveFileAsDialog({
            defaultName: outName,
            defaultDir: dirnameFromPath(activeTab?.filePath),
            bytes: outBytes,
          });
        } finally {
          setNativeDialogOverlay?.(null);
        }
        if (!savedResult) {
          return;
        }
        finalSavedName = savedResult.name || outName;
      } else if (pickedExportHandle) {
        stepLogs.push(
          `[${new Date().toISOString()}] Writing extracted PDF directly to picked file handle (${outName})`
        );
        const copy = new Uint8Array(outBytes.byteLength);
        copy.set(outBytes);
        const writable = await pickedExportHandle.createWritable();
        await writable.write(copy);
        await writable.close();
        finalSavedName = pickedExportHandle.name || outName;
      } else {
        triggerDownload(outBytes, outName);
      }

      setPageModalMode(null);
      if (
        extractSanitizationSummary.allStrippedOutliers.length > 0 ||
        extractSanitizationSummary.allDiacriticFallbacks.length > 0 ||
        extractSanitizationSummary.totalStrippedControls > 0
      ) {
        setExportSanitizationNotice(extractSanitizationSummary);
      }
      const extractWarnCount = extractSanitizationSummary.layoutWarnings?.length ?? 0;
      if (extractWarnCount > 0) {
        showToast(
          `Exported ${targets.length} page(s) as ${finalSavedName} — all text preserved (${extractWarnCount} box/page overflow notice${
            extractWarnCount === 1 ? '' : 's'
          }).`
        );
      } else {
        showToast(
          `Exported ${targets.length} page(s) as ${finalSavedName} with all markups preserved.`
        );
      }
    } catch (err) {
      if (pushedUndo) {
        rollbackStructuralUndoPoint(activeDocTabId, pushedUndo.blobKey);
      }
      console.error('Extract pages failed:', err);
      if (destination === 'export' || destination === 'overwrite') {
        setExportDiagnostic(
          buildExportDiagnosticReport('extract-export', err, stepLogs, {
            fileName: outName,
            pageCount: targets.length,
            pdfByteLength: (pdfBytesRef.current ?? pdfBytes)?.byteLength ?? 0,
            annotations: remappedAnnotations,
          })
        );
      }
      showToast(
        destination === 'overwrite'
          ? 'Failed to overwrite original file with extracted pages.'
          : 'Failed to extract selected pages.'
      );
    } finally {
      setPageOpActivityStatus(null);
      setIsBusy(false);
    }
  };

  // Page group inspection & bulk actions (exposed in Document & Snapping Settings -> Page Groups)
  const handleTogglePinPageGroup = (groupId: string) => {
    if (isReadOnlyRef?.current) return;
    setImportedPageGroups((prev) =>
      prev.map((g) => (g.id === groupId ? { ...g, isPinned: !g.isPinned } : g))
    );
  };

  const handleRotatePageGroup = async (groupId: string, deltaDeg: number) => {
    if (isReadOnlyRef?.current) return;
    const group = importedPageGroups.find((g) => g.id === groupId);
    if (!group || group.pageNumbers.length === 0) return;
    await rotatePagesInternal(
      group.pageNumbers,
      deltaDeg,
      `Rotated ${group.pageCount} page(s) in "${group.fileName}" by ${deltaDeg > 0 ? `+${deltaDeg}` : deltaDeg}°`
    );
  };

  const handleExtractPageGroup = async (groupId: string) => {
    const group = importedPageGroups.find((g) => g.id === groupId);
    if (!group || group.pageNumbers.length === 0) return;
    setSnapSettingsOpen(false);
    await handleExtractPages(group.pageNumbers.join(','), 'new-tab');
  };

  const handleDeletePageGroup = async (groupId: string) => {
    if (isReadOnlyRef?.current) return;
    const group = importedPageGroups.find((g) => g.id === groupId);
    if (!group || group.pageNumbers.length === 0) return;
    if (group.isPinned) {
      showToast(`"${group.fileName}" is pinned — unpin it first to delete.`);
      return;
    }
    if (numPages - group.pageCount < 1) {
      showToast('Cannot delete all pages from the document.');
      return;
    }
    await handleDeletePages(group.pageNumbers.join(','));
  };

  const applyReorderedGroupsPipeline = async (
    currentGroups: ImportedPageGroup[],
    reorderedGroups: ImportedPageGroup[],
    toastMessage: (nextGroups: ImportedPageGroup[]) => string
  ) => {
    if (isReadOnlyRef?.current) return;
    if (!pdfBytes && !(activeDocTabId && numPages > 0)) return;
    const prevTotal = Math.max(1, numPages);
    const newOrderOldPages: number[] = [];
    const seenPages = new Set<number>();
    for (const grp of reorderedGroups) {
      const sortedGrpPages = [...grp.pageNumbers].sort((a, b) => a - b);
      for (const p of sortedGrpPages) {
        if (p >= 1 && p <= prevTotal && !seenPages.has(p)) {
          seenPages.add(p);
          newOrderOldPages.push(p);
        }
      }
    }
    for (let p = 1; p <= prevTotal; p++) {
      if (!seenPages.has(p)) {
        seenPages.add(p);
        newOrderOldPages.push(p);
      }
    }

    const isIdentity = newOrderOldPages.every((oldP, idx) => oldP === idx + 1);
    if (isIdentity) {
      const sanitized = sanitizeContiguousStacks(reorderedGroups);
      setImportedPageGroups(sanitized);
      showToast(toastMessage(sanitized));
      return;
    }

    cancelOcrJobForTab(activeDocTabId);
    if (activeDocTabId) getOcrGeometryEngine().clearDocCache(activeDocTabId);
    setIsBusy(true);
    setPageOpActivityStatus('Reordering pages...');
    let pushedUndo: StructuralUndoPayload | null = null;
    try {
      // Yield one animation frame so activity spinner paints immediately before mutating
      await new Promise<void>((r) => requestAnimationFrame(() => r()));

      // Fast Rust-resident in-place page reorder (zero 101 MB IPC, zero OPFS writes)
      const desktop = getDesktopBridge();
      const hasPendingSanitize = Boolean(
        activeDocTabId && bgSanitizePromisesRef?.current[activeDocTabId]
      );
      if (
        activeDocTabId &&
        !hasPendingSanitize &&
        pageRenderCache.isPdfiumAvailable() &&
        desktop?.structuralReorderDoc
      ) {
        const undoBlobKey = makeUndoBlobKey(activeDocTabId);
        const expectedNextRev = pageRenderCache.getTabRevision(activeDocTabId) + 1;
        let rustSucceeded = false;
        try {
          await desktop.structuralReorderDoc({
            docKey: activeDocTabId,
            nextRevision: expectedNextRev,
            undoSnapshotKey: undoBlobKey,
            newOrder: newOrderOldPages,
          });
          rustSucceeded = true;
        } catch (rustErr) {
          console.warn('[HezPDF] structuralReorderDoc failed, falling back to bytes path:', rustErr);
        }
        if (rustSucceeded) {
          pushedUndo = await pushStructuralUndoPoint({
            tabId: activeDocTabId,
            label: 'Reorder Pages',
            rustSnapshotKey: undoBlobKey,
            cacheOp: { kind: 'reorder', newOrderFromOld: [...newOrderOldPages] },
            preAnnotations: annotationsRef.current,
            prePageQueues: pageQueuesRef.current,
            preActiveQueueId: activePageQueueIdRef.current,
            focusPage: currentPageRef.current,
            prePageDimensions: pageDimensionsRef.current,
            preImportedPageGroups: currentGroups,
            preOcrBlocks: ocrBlocksRef.current,
            preOcrPageMeta: ocrPageMetaRef.current,
            preDetectedLinesByPage: detectedLinesByPageRef.current,
          });

          const pageMap = new Map<number, number>();
          newOrderOldPages.forEach((oldPage, idx) => {
            pageMap.set(oldPage, idx + 1);
          });

          setAnnotations((prev) =>
            prev.map((a) => ({
              ...a,
              pageNumber: pageMap.get(a.pageNumber) ?? a.pageNumber,
            }))
          );
          setOcrBlocks((prev) =>
            prev.map((b) => ({
              ...b,
              pageNumber: pageMap.get(b.pageNumber) ?? b.pageNumber,
            }))
          );
          setOcrPageMeta((prev) =>
            remapRecordOnPageMap(prev, pageMap, (m, nextNum) => ({ ...m, pageNumber: nextNum }))
          );
          setDetectedLinesByPage((prev) => remapRecordOnPageMap(prev, pageMap));
          const nextDims = remapRecordOnPageMap(
            pageDimensionsRef.current,
            pageMap,
            (d, nextNum) => ({ ...d, pageNumber: nextNum })
          );
          pageDimensionsRef.current = nextDims;
          setPageDimensions(nextDims);

          const nextGroups = remapPageGroupsOnReorder(
            reorderedGroups,
            newOrderOldPages,
            fileName || 'Document.pdf',
            prevTotal
          );
          setImportedPageGroups(nextGroups);
          setPageQueues((prev) => remapPageQueuesOnReorder(prev, pageMap));
          remapAuxiliaryMetadataOnReorder(activeDocTabId, pageMap);
          setSelectedAnnotationIds([]);

          const nextCurrentPage = pageMap.get(currentPage) ?? 1;
          setCurrentPage(nextCurrentPage);

          releaseLazyPdfJsDocForTab(activeDocTabId, { destroyInCache: true });
          await pageRenderCache.applyStructuralCacheTransform(
            activeDocTabId,
            { kind: 'reorder', newOrderFromOld: newOrderOldPages },
            'forward'
          );
          const nextRev = pageRenderCache.getTabRevision(activeDocTabId);
          pageRenderCache.markPdfiumDocRegisteredExternally(activeDocTabId, nextRev);
          markTabRustDocAhead?.(activeDocTabId);
          clearBlueprintSheetMetaCache(activeDocTabId);
          clearPageDataHubRevision(activeDocTabId, nextRev);
          invalidateDocSnapTargets(activeDocTabId);
          setPdfDoc(null);
          setPdfDocRevision(nextRev);
          setDocTabs((prevTabs) =>
            prevTabs.map((t) =>
              t.id === activeDocTabId
                ? {
                    ...t,
                    pdfDoc: null,
                    pdfDocRevision: nextRev,
                    pageDimensions: nextDims,
                  }
                : t
            )
          );
          showToast(toastMessage(nextGroups));
          return;
        }
      }

      const freshBytes =
        (await awaitTabSanitizationIfPending(activeDocTabId, 'reordering pages')) ??
        (ensureTabBytesSyncedFromRust ? await ensureTabBytesSyncedFromRust(activeDocTabId) : null);
      if (!freshBytes) return;
      if (activeDocTabId) {
        pushedUndo = await pushStructuralUndoPoint({
          tabId: activeDocTabId,
          label: 'Reorder Pages',
          preBytes: freshBytes,
          cacheOp: { kind: 'reorder', newOrderFromOld: [...newOrderOldPages] },
          preAnnotations: annotationsRef.current,
          prePageQueues: pageQueuesRef.current,
          preActiveQueueId: activePageQueueIdRef.current,
          focusPage: currentPageRef.current,
          prePageDimensions: pageDimensionsRef.current,
          preImportedPageGroups: currentGroups,
          preOcrBlocks: ocrBlocksRef.current,
          preOcrPageMeta: ocrPageMetaRef.current,
          preDetectedLinesByPage: detectedLinesByPageRef.current,
        });
      }
      const nextBytes = await reorderPdfPages(freshBytes, newOrderOldPages);
      let nextOriginal = nextBytes;
      const curOrigBytes = originalRawPdfBytesRef.current;
      if (curOrigBytes && curOrigBytes !== freshBytes) {
        try {
          nextOriginal = await reorderPdfPages(curOrigBytes, newOrderOldPages);
        } catch {
          nextOriginal = curOrigBytes;
        }
      }

      const pageMap = new Map<number, number>();
      newOrderOldPages.forEach((oldPage, idx) => {
        pageMap.set(oldPage, idx + 1);
      });

      setAnnotations((prev) =>
        prev.map((a) => ({
          ...a,
          pageNumber: pageMap.get(a.pageNumber) ?? a.pageNumber,
        }))
      );
      setOcrBlocks((prev) =>
        prev.map((b) => ({
          ...b,
          pageNumber: pageMap.get(b.pageNumber) ?? b.pageNumber,
        }))
      );
      setOcrPageMeta((prev) =>
        remapRecordOnPageMap(prev, pageMap, (m, nextNum) => ({ ...m, pageNumber: nextNum }))
      );
      setDetectedLinesByPage((prev) => remapRecordOnPageMap(prev, pageMap));
      setPageDimensions((prev) =>
        remapRecordOnPageMap(prev, pageMap, (d, nextNum) => ({ ...d, pageNumber: nextNum }))
      );

      const nextGroups = remapPageGroupsOnReorder(
        reorderedGroups,
        newOrderOldPages,
        fileName || 'Document.pdf',
        prevTotal
      );
      setImportedPageGroups(nextGroups);
      setPageQueues((prev) => remapPageQueuesOnReorder(prev, pageMap));
      remapAuxiliaryMetadataOnReorder(activeDocTabId, pageMap);
      setSelectedAnnotationIds([]);

      const nextCurrentPage = pageMap.get(currentPage) ?? 1;
      setCurrentPage(nextCurrentPage);
      if (activeDocTabId) {
        await pageRenderCache.applyStructuralCacheTransform(
          activeDocTabId,
          { kind: 'reorder', newOrderFromOld: newOrderOldPages },
          'forward'
        );
        const nextRev = pageRenderCache.getTabRevision(activeDocTabId);
        clearBlueprintSheetMetaCache(activeDocTabId);
        clearPageDataHubRevision(activeDocTabId, nextRev);
        invalidateDocSnapTargets(activeDocTabId);
        if (pageRenderCache.isPdfiumAvailable()) {
          releaseLazyPdfJsDocForTab(activeDocTabId, { destroyInCache: true });
          await pageRenderCache.registerPdfiumDocument({
            docKey: activeDocTabId,
            revision: nextRev,
            filePath: null,
            bytes: nextBytes,
            useDiskPath: false,
          });
          pdfDocForBytesRef.current = nextBytes;
          setPdfDoc(null);
          setPdfDocRevision(nextRev);
        }
      }
      setOriginalRawPdfBytes(nextOriginal);
      setPdfBytes(nextBytes);
      if (activeDocTabId) {
        void savePersistedTabBinary(activeDocTabId, nextOriginal, nextBytes);
      }

      showToast(toastMessage(nextGroups));
    } catch (err) {
      rollbackStructuralUndoPoint(activeDocTabId, pushedUndo?.blobKey ?? null);
      console.error('Reorder page groups failed:', err);
      showToast('Could not reorder page groups.');
    } finally {
      setPageOpActivityStatus(null);
      setIsBusy(false);
    }
  };

  const handleReorderGroupBlock = async (
    fromStartIdx: number,
    count: number,
    insertBeforeGroupIdx: number
  ) => {
    if (!pdfBytes && !(activeDocTabId && numPages > 0)) return;
    if (activeDocTabId && deskewJobsByTab[activeDocTabId]) {
      showToast('Wait for active scan deskew to finish before reordering pages.');
      return;
    }
    const prevTotal = Math.max(1, numPages);
    const currentGroups = normalizeImportedPageGroups(
      importedPageGroups,
      prevTotal,
      fileName || 'Document.pdf'
    );
    const safeCount = Math.max(1, Math.floor(count));
    if (
      fromStartIdx < 0 ||
      fromStartIdx + safeCount > currentGroups.length ||
      insertBeforeGroupIdx < 0 ||
      insertBeforeGroupIdx > currentGroups.length
    ) {
      return;
    }
    if (
      insertBeforeGroupIdx >= fromStartIdx &&
      insertBeforeGroupIdx <= fromStartIdx + safeCount
    ) {
      return;
    }

    if (activeDocTabId) {
      pagesAutoSplitByTabRef.current[activeDocTabId] = false;
    }

    const reorderedGroups = [...currentGroups];
    const movedBlock = reorderedGroups.splice(fromStartIdx, safeCount);
    const adjustedInsertIdx =
      insertBeforeGroupIdx > fromStartIdx
        ? insertBeforeGroupIdx - safeCount
        : insertBeforeGroupIdx;
    reorderedGroups.splice(adjustedInsertIdx, 0, ...movedBlock);

    const movedLead = movedBlock[0];
    const movedTotalPages = movedBlock.reduce((sum, g) => sum + g.pageCount, 0);
    await applyReorderedGroupsPipeline(currentGroups, reorderedGroups, (nextGroups) => {
      const updatedLead = nextGroups.find((g) => g.id === movedLead.id);
      const movedStart = updatedLead?.startPage ?? 1;
      if (movedBlock.length > 1) {
        return `Moved stack (${movedBlock.length} items · ${movedTotalPages} page${
          movedTotalPages === 1 ? '' : 's'
        }) to Page ${movedStart}.`;
      }
      return `Moved "${movedLead.fileName}" (${movedLead.pageCount} page${
        movedLead.pageCount === 1 ? '' : 's'
      }) to Page ${movedStart}.`;
    });
  };

  const handleReorderPageGroups = async (fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx) return;
    const insertBeforeIdx = toIdx > fromIdx ? toIdx + 1 : toIdx;
    await handleReorderGroupBlock(fromIdx, 1, insertBeforeIdx);
  };

  const handleAutoSplitSingleGroup = useCallback(() => {
    const current = importedPageGroupsRef.current;
    if (current.length !== 1 || current[0].pageCount <= 1) return;
    const split = splitPageGroupToSinglePages(current[0]);
    if (activeDocTabIdRef.current) {
      pagesAutoSplitByTabRef.current[activeDocTabIdRef.current] = true;
    }
    setImportedPageGroups(split);
  }, []);

  const handleSplitPageGroup = useCallback((groupId: string) => {
    if (activeDocTabIdRef.current) {
      pagesAutoSplitByTabRef.current[activeDocTabIdRef.current] = false;
    }
    setImportedPageGroups((prev) =>
      sanitizeContiguousStacks(
        prev.flatMap((g) => (g.id === groupId && g.pageCount > 1 ? splitPageGroupToSinglePages(g) : [g]))
      )
    );
  }, []);

  const handleSplitAllPageGroups = useCallback(() => {
    if (activeDocTabIdRef.current) {
      pagesAutoSplitByTabRef.current[activeDocTabIdRef.current] = false;
    }
    setImportedPageGroups((prev) =>
      sanitizeContiguousStacks(
        prev.flatMap((g) => (g.pageCount > 1 ? splitPageGroupToSinglePages(g) : [g]))
      )
    );
  }, []);

  const handleLinkPageGroups = async (groupIds: string[]) => {
    if ((!pdfBytes && !(activeDocTabId && numPages > 0)) || groupIds.length < 2) return;
    if (activeDocTabId && deskewJobsByTab[activeDocTabId]) {
      showToast('Wait for active scan deskew to finish before stacking pages.');
      return;
    }
    const prevTotal = Math.max(1, numPages);
    const currentGroups = normalizeImportedPageGroups(
      importedPageGroupsRef.current,
      prevTotal,
      fileName || 'Document.pdf'
    );
    const idSet = new Set(groupIds);
    const selectedIndices: number[] = [];
    currentGroups.forEach((g, idx) => {
      if (idSet.has(g.id)) selectedIndices.push(idx);
    });
    if (selectedIndices.length < 2) return;

    if (activeDocTabId) {
      pagesAutoSplitByTabRef.current[activeDocTabId] = false;
    }

    const existingStackId = selectedIndices
      .map((idx) => currentGroups[idx].stackId)
      .find((sid): sid is string => Boolean(sid));
    const stackId =
      existingStackId || `stack-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    const minIdx = selectedIndices[0];
    const maxIdx = selectedIndices[selectedIndices.length - 1];
    const isContiguous = maxIdx - minIdx + 1 === selectedIndices.length;

    if (isContiguous) {
      const updated = sanitizeContiguousStacks(
        currentGroups.map((g) => (idSet.has(g.id) ? { ...g, stackId } : g))
      );
      setImportedPageGroups(updated);
      const totalPages = selectedIndices.reduce((sum, idx) => sum + currentGroups[idx].pageCount, 0);
      showToast(`Linked ${selectedIndices.length} items (${totalPages}p) into a stack.`);
      return;
    }

    // Non-contiguous multi-select: bring selected items together at the earliest selected slot
    const stackedBlock = selectedIndices.map((idx) => ({
      ...currentGroups[idx],
      stackId,
    }));
    const remaining: ImportedPageGroup[] = [];
    let insertAt = 0;
    currentGroups.forEach((g, idx) => {
      if (idSet.has(g.id)) return;
      if (idx < minIdx) insertAt += 1;
      remaining.push(g);
    });
    const reorderedGroups = [
      ...remaining.slice(0, insertAt),
      ...stackedBlock,
      ...remaining.slice(insertAt),
    ];
    const totalPages = stackedBlock.reduce((sum, g) => sum + g.pageCount, 0);
    await applyReorderedGroupsPipeline(currentGroups, reorderedGroups, () =>
      `Linked ${stackedBlock.length} items (${totalPages}p) into a stack.`
    );
  };

  const handleUnstackStack = useCallback((stackId: string) => {
    if (activeDocTabIdRef.current) {
      pagesAutoSplitByTabRef.current[activeDocTabIdRef.current] = false;
    }
    setImportedPageGroups((prev) =>
      sanitizeContiguousStacks(
        prev.map((g) => {
          if (g.stackId !== stackId) return g;
          const next = { ...g };
          delete next.stackId;
          return next;
        })
      )
    );
  }, []);

  const handleUnlinkGroupFromStack = useCallback((groupId: string) => {
    if (activeDocTabIdRef.current) {
      pagesAutoSplitByTabRef.current[activeDocTabIdRef.current] = false;
    }
    setImportedPageGroups((prev) =>
      sanitizeContiguousStacks(
        prev.map((g) => {
          if (g.id !== groupId) return g;
          const next = { ...g };
          delete next.stackId;
          return next;
        })
      )
    );
  }, []);

  // Flatten all annotations into PDF binary
  const handleFlattenDocument = async () => {
    if (isReadOnlyRef?.current) return;
    if ((!pdfBytes && !(activeDocTabId && numPages > 0)) || annotations.length === 0) return;
    setIsBusy(true);
    try {
      const freshBytes = await awaitTabSanitizationIfPending(activeDocTabId, 'flattening PDF');
      if (!freshBytes) return;
      const flattenSanitizationSummary: ExportSanitizationSummary = {
        operation: 'flatten-pdf',
        fileName: fileName || 'document.pdf',
        totalAffectedAnnotations: 0,
        allStrippedOutliers: [],
        allDiacriticFallbacks: [],
        totalStrippedControls: 0,
        totalTypographicNormalized: 0,
        entries: [],
        layoutWarnings: [],
      };
      const flattened = await flattenAnnotationsToPdf(
        freshBytes,
        annotations,
        measureSettings,
        undefined,
        flattenSanitizationSummary
      );
      if (activeDocTabId) {
        pageRenderCache.invalidateTab(activeDocTabId);
        const nextRev = pageRenderCache.getTabRevision(activeDocTabId);
        clearBlueprintSheetMetaCache(activeDocTabId);
        clearPageDataHubRevision(activeDocTabId, nextRev);
        invalidateDocSnapTargets(activeDocTabId);
        if (pageRenderCache.isPdfiumAvailable()) {
          releaseLazyPdfJsDocForTab(activeDocTabId, { destroyInCache: true });
          await pageRenderCache.registerPdfiumDocument({
            docKey: activeDocTabId,
            revision: nextRev,
            filePath: null,
            bytes: flattened,
            useDiskPath: false,
          });
          pdfDocForBytesRef.current = flattened;
          setPdfDoc(null);
          setPdfDocRevision(nextRev);
        }
      }
      setPdfBytes(flattened);
      if (activeDocTabId) {
        void savePersistedTabBinary(
          activeDocTabId,
          originalRawPdfBytesRef.current || flattened,
          flattened
        );
      }
      const flattenedUndoKeys = [
        ...collectStructuralBlobKeys(undoStackRef.current),
        ...collectStructuralBlobKeys(redoStackRef.current),
      ];
      if (flattenedUndoKeys.length > 0) {
        void deleteUndoBlobs(flattenedUndoKeys);
      }
      setAnnotations([]);
      setUndoStack([]);
      setRedoStack([]);
      setSelectedAnnotationIds([]);
      if (
        flattenSanitizationSummary.allStrippedOutliers.length > 0 ||
        flattenSanitizationSummary.allDiacriticFallbacks.length > 0 ||
        flattenSanitizationSummary.totalStrippedControls > 0
      ) {
        setExportSanitizationNotice(flattenSanitizationSummary);
      }
      const flattenWarnCount = flattenSanitizationSummary.layoutWarnings?.length ?? 0;
      if (flattenWarnCount > 0) {
        showToast(
          `Flattened all markups — all text preserved (${flattenWarnCount} box/page overflow notice${
            flattenWarnCount === 1 ? '' : 's'
          }).`
        );
      } else {
        showToast('All markups flattened permanently into PDF.');
      }
    } catch {
      showToast('Error flattening annotations.');
    } finally {
      setIsBusy(false);
    }
  };

  return {
    handleInsertBlank,
    handleResizePage,
    handleMergeExternalPdf,
    handleInsertSourcesAtPlacement,
    handleInsertFilesAtPlacement,
    handleInsertDesktopFilesAtPlacement,
    handleDeletePages,
    handleRunExportIndividualPdfs,
    handleExtractPages,
    handleTogglePinPageGroup,
    handleRotatePageGroup,
    handleExtractPageGroup,
    handleDeletePageGroup,
    handleReorderGroupBlock,
    handleReorderPageGroups,
    handleAutoSplitSingleGroup,
    handleSplitPageGroup,
    handleSplitAllPageGroups,
    handleLinkPageGroups,
    handleUnstackStack,
    handleUnlinkGroupFromStack,
    handleFlattenDocument,
    pageOpActivityStatus,
  };
}
