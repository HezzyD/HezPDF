import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  sanitizeUndoStackForHandoff,
  serializeDetachedTabState,
  type DetachedTabStatePayload,
  type DeskewJobState,
  type DistanceScale,
  type DocumentPrintMarginSettings,
  type DocumentViewMode,
  type ExportDiagnosticReport,
  type ExportSanitizationSummary,
  type FitMode,
  type GeneralAppSettings,
  type ImportedPageGroup,
  type MeasureSettings,
  type OcrPageState,
  type OcrResultBlock,
  type PageDimension,
  type PageQueue,
  type PdfAnnotation,
  type PdfDocumentTab,
  type PrintHistoryEntry,
  type RibbonTab,
  type ToolId,
  type UndoHistoryEntry,
  type VectorLineSnapTarget,
  type ZoomMode,
} from '../types/pdf';
import { resolveOutputPdfFilename } from '../utils/settingsPersistence';
import { buildIncrementalHezSavePayload, exportPdfWithHezProject } from '../utils/hezProject';
import { pageRenderCache } from '../utils/pageRenderCache';
import { clearPageDataHubRevision } from '../utils/pageDataHub';
import { clearBlueprintSheetMetaCache } from '../utils/blueprintSheetIndex';
import { extractTabStateForStorage } from '../utils/workspacePersistence';
import { PdfFlattenError, extractPdfPages } from '../utils/pdfOperations';
import { normalizeImportedPageGroups, remapRecordOnPageMap } from '../utils/pageGroups';
import {
  DEFAULT_DOCUMENT_PRINT_MARGIN_SETTINGS,
  sanitizeDocumentPrintMarginSettings,
} from '../utils/printMarginSettings';
import {
  type NativeDialogOverlayState,
  dirnameFromPath,
  getDesktopBridge,
  stageTransferBytesForWindowHandoff,
} from '../utils/desktopBridge';
import type {
  EmailExtractedSaveResult,
  EmailSaveActionResult,
  EmailScopeBytesResult,
} from '../components/EmailCompressModal';
import {
  type BrowserFileSystemFileHandle,
  type PendingCloseAction,
  type WindowWithFileSavePicker,
  cloneAnnotationDeep,
  savePersistedTabState,
} from '../utils/appHelpers';

export interface UseSaveExportAndEmailParams {
  activeDocTabId: string | null;
  activeDocTabIdRef: React.MutableRefObject<string | null>;
  docTabsRef: React.MutableRefObject<PdfDocumentTab[]>;
  setDocTabs: React.Dispatch<React.SetStateAction<PdfDocumentTab[]>>;
  pdfBytes: Uint8Array | null;
  pdfBytesRef: React.MutableRefObject<Uint8Array | null>;
  originalRawPdfBytesRef: React.MutableRefObject<Uint8Array | null>;
  fileName: string;
  fileNameRef: React.MutableRefObject<string>;
  setFileName: React.Dispatch<React.SetStateAction<string>>;
  numPages: number;
  numPagesRef: React.MutableRefObject<number>;
  currentPage: number;
  currentPageRef: React.MutableRefObject<number>;
  scale: number;
  scaleRef: React.MutableRefObject<number>;
  fitMode: FitMode;
  zoomMode: ZoomMode;
  distanceScale: DistanceScale;
  measureSettings: MeasureSettings;
  viewMode: DocumentViewMode;
  viewModeRef: React.MutableRefObject<DocumentViewMode>;
  viewModeUserOverridden: boolean;
  previousViewMode?: 'default' | 'blueprint';
  previousViewModeRef?: React.MutableRefObject<'default' | 'blueprint' | undefined>;
  annotations: PdfAnnotation[];
  annotationsRef: React.MutableRefObject<PdfAnnotation[]>;
  undoStackRef: React.MutableRefObject<UndoHistoryEntry[]>;
  redoStackRef: React.MutableRefObject<UndoHistoryEntry[]>;
  ocrBlocksRef: React.MutableRefObject<OcrResultBlock[]>;
  ocrPageMetaRef: React.MutableRefObject<Record<number, OcrPageState>>;
  detectedLinesByPageRef: React.MutableRefObject<Record<number, VectorLineSnapTarget[]>>;
  pageQueuesRef: React.MutableRefObject<PageQueue[]>;
  activePageQueueIdRef: React.MutableRefObject<string | null>;
  printHistoryRef: React.MutableRefObject<PrintHistoryEntry[]>;
  printMarginSettingsRef: React.MutableRefObject<DocumentPrintMarginSettings>;
  pageDimensionsRef: React.MutableRefObject<Record<number, PageDimension>>;
  importedPageGroupsRef: React.MutableRefObject<ImportedPageGroup[]>;
  isBusy: boolean;
  setIsBusy: React.Dispatch<React.SetStateAction<boolean>>;
  generalSettings: GeneralAppSettings;
  generalSettingsRef: React.MutableRefObject<GeneralAppSettings>;
  deskewJobsByTab: Record<string, DeskewJobState>;
  deskewJobsByTabRef: React.MutableRefObject<Record<string, DeskewJobState>>;
  dirtyTabIdsRef: React.MutableRefObject<Record<string, boolean>>;
  bgSanitizePromisesRef: React.MutableRefObject<Record<string, Promise<Uint8Array | null>>>;
  savedFileHandleByTabRef: React.MutableRefObject<Record<string, BrowserFileSystemFileHandle>>;
  detachTabToNewWindowRef: React.MutableRefObject<
    ((
      tabId: string,
      options?: {
        mode?: 'move' | 'copy';
        targetLabel?: string | null;
        dropPosition?: { x: number; y: number; physW: number; physH: number; scale: number } | null;
      }
    ) => Promise<void>) | null
  >;
  viewportRef: React.MutableRefObject<HTMLDivElement | null>;
  pendingScrollRestoreRef: React.MutableRefObject<{
    tabId: string;
    scrollLeft: number;
    scrollTop: number;
    prevPage?: number;
  } | null>;
  globalPanXRef: React.MutableRefObject<number>;
  tabScrollMapRef: React.MutableRefObject<Record<string, { left: number; top: number }>>;
  pendingCloseAction: PendingCloseAction | null;
  setPendingCloseAction: React.Dispatch<React.SetStateAction<PendingCloseAction | null>>;
  closeConfirmSaving: boolean;
  setCloseConfirmSaving: React.Dispatch<React.SetStateAction<boolean>>;
  setEmailModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setExportDiagnostic: React.Dispatch<React.SetStateAction<ExportDiagnosticReport | null>>;
  setExportSanitizationNotice: React.Dispatch<
    React.SetStateAction<ExportSanitizationSummary | null>
  >;
  buildActiveTabSnapshot: (tabs: PdfDocumentTab[]) => PdfDocumentTab[];
  executeCloseDocTab: (tabId: string) => void;
  executeCloseTabsToRight: (tabId: string) => void;
  executeCloseOtherTabs: (tabId: string) => void;
  executeCloseAllTabs: () => void;
  finalizeDesktopWindowClose: (hintIsLastWindow?: boolean) => Promise<void>;
  clearPersistedSessionForBlankStartup: () => Promise<void>;
  persistTabFilePath: (tabId: string, filePath: string | null) => void;
  markTabClean: (
    tabId: string,
    snapshot?: {
      pdfBytes: Uint8Array | null;
      annotations: PdfAnnotation[];
      ocrBlocks: OcrResultBlock[];
      pageQueues: PageQueue[];
      printMarginSettings?: DocumentPrintMarginSettings;
    }
  ) => void;
  awaitTabSanitizationIfPending: (
    tabId: string | null,
    actionLabel: string
  ) => Promise<Uint8Array | null>;
  ensureTabBytesSyncedFromRust?: (tabId: string | null) => Promise<Uint8Array | null>;
  markTabRustDocAhead?: (tabId: string) => void;
  rustDocAheadByTabRef?: React.MutableRefObject<Set<string>>;
  rustStructuralDirtySinceSaveRef?: React.MutableRefObject<Set<string>>;
  jsBytesBehindRustAfterDirectSaveRef?: React.MutableRefObject<Set<string>>;
  onDirectRustSaveCommitted?: (tabId: string) => void;
  isReadOnlyRef?: React.MutableRefObject<boolean>;
  activeToolRef?: React.MutableRefObject<ToolId>;
  lockedToolRef?: React.MutableRefObject<ToolId | null>;
  activeTabRef?: React.MutableRefObject<RibbonTab>;
  lastNonContextualTabRef?: React.MutableRefObject<RibbonTab>;
  setNativeDialogOverlay?: React.Dispatch<React.SetStateAction<NativeDialogOverlayState>>;
  showToast: (msg: string, action?: { label: string; onClick: () => void } | null) => void;
}

const DEFAULT_PRINT_MARGIN_SETTINGS_KEY = JSON.stringify(
  sanitizeDocumentPrintMarginSettings(DEFAULT_DOCUMENT_PRINT_MARGIN_SETTINGS)
);

function hashStringDeterministic(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${input.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

function computePageAnnotationHashes(
  annots: PdfAnnotation[],
  defaultMeasureSettings?: MeasureSettings
): Record<number, string> {
  const byPage = new Map<number, PdfAnnotation[]>();
  for (const annot of annots) {
    const p = annot.pageNumber;
    let list = byPage.get(p);
    if (!list) {
      list = [];
      byPage.set(p, list);
    }
    list.push(annot);
  }
  const measureSig = defaultMeasureSettings ? JSON.stringify(defaultMeasureSettings) : '';
  const result: Record<number, string> = {};
  byPage.forEach((list, pageNum) => {
    const usesDefaultMeasure = list.some((a) => a.type === 'distance' && !a.measureSettings);
    const serialized = usesDefaultMeasure
      ? `${JSON.stringify(list)}|m:${measureSig}`
      : JSON.stringify(list);
    result[pageNum] = hashStringDeterministic(serialized);
  });
  return result;
}

function computeDirtyPageNumbers(
  prevHashes: Record<number, string>,
  currentHashes: Record<number, string>
): number[] {
  const dirty = new Set<number>();
  for (const key of Object.keys(prevHashes)) {
    const pageNum = Number(key);
    if (prevHashes[pageNum] !== currentHashes[pageNum]) {
      dirty.add(pageNum);
    }
  }
  for (const key of Object.keys(currentHashes)) {
    const pageNum = Number(key);
    if (prevHashes[pageNum] !== currentHashes[pageNum]) {
      dirty.add(pageNum);
    }
  }
  return Array.from(dirty).sort((a, b) => a - b);
}

export function useSaveExportAndEmail({
  activeDocTabId,
  activeDocTabIdRef,
  docTabsRef,
  setDocTabs,
  pdfBytes,
  pdfBytesRef,
  originalRawPdfBytesRef,
  fileName,
  fileNameRef,
  setFileName,
  numPages,
  numPagesRef,
  currentPage,
  currentPageRef,
  scale,
  scaleRef,
  fitMode,
  zoomMode,
  distanceScale,
  measureSettings,
  viewMode,
  viewModeRef,
  viewModeUserOverridden,
  previousViewMode,
  previousViewModeRef,
  annotations,
  annotationsRef,
  undoStackRef,
  redoStackRef,
  ocrBlocksRef,
  ocrPageMetaRef,
  detectedLinesByPageRef,
  pageQueuesRef,
  activePageQueueIdRef,
  printHistoryRef,
  printMarginSettingsRef,
  pageDimensionsRef,
  importedPageGroupsRef,
  isBusy,
  setIsBusy,
  generalSettings,
  generalSettingsRef,
  deskewJobsByTab,
  deskewJobsByTabRef,
  dirtyTabIdsRef,
  bgSanitizePromisesRef,
  savedFileHandleByTabRef,
  detachTabToNewWindowRef,
  viewportRef,
  pendingScrollRestoreRef,
  globalPanXRef,
  tabScrollMapRef,
  pendingCloseAction,
  setPendingCloseAction,
  closeConfirmSaving,
  setCloseConfirmSaving,
  setEmailModalOpen,
  setExportDiagnostic,
  setExportSanitizationNotice,
  buildActiveTabSnapshot,
  executeCloseDocTab,
  executeCloseTabsToRight,
  executeCloseOtherTabs,
  executeCloseAllTabs,
  finalizeDesktopWindowClose,
  clearPersistedSessionForBlankStartup,
  persistTabFilePath,
  markTabClean,
  awaitTabSanitizationIfPending,
  ensureTabBytesSyncedFromRust,
  rustDocAheadByTabRef,
  rustStructuralDirtySinceSaveRef,
  jsBytesBehindRustAfterDirectSaveRef,
  onDirectRustSaveCommitted,
  isReadOnlyRef,
  activeToolRef,
  lockedToolRef,
  activeTabRef,
  lastNonContextualTabRef,
  setNativeDialogOverlay,
  showToast,
}: UseSaveExportAndEmailParams) {
  const canUseDirectRustSave = useCallback(
    (params: {
      tabId: string;
      tab: PdfDocumentTab | undefined;
      isActiveTab: boolean;
      isSaveAs?: boolean;
      options?: { flattenFormFields?: boolean };
    }): boolean => {
      const desktop = getDesktopBridge();
      if (!desktop?.saveDocSourceToPath) return false;
      const { tabId, tab, isActiveTab, isSaveAs, options } = params;
      if (!tab) return false;
      if (Object.prototype.hasOwnProperty.call(bgSanitizePromisesRef.current, tabId)) {
        return false;
      }
      const hasRustChange = Boolean(
        rustDocAheadByTabRef?.current.has(tabId) ||
          rustStructuralDirtySinceSaveRef?.current.has(tabId) ||
          (isSaveAs && jsBytesBehindRustAfterDirectSaveRef?.current.has(tabId))
      );
      if (!hasRustChange) return false;
      if (tab.hasEmbeddedHez) return false;
      if (options?.flattenFormFields !== undefined) return false;
      const liveAnnots = isActiveTab ? annotationsRef.current : tab.annotations || [];
      const liveOcr = isActiveTab ? ocrBlocksRef.current : tab.ocrBlocks || [];
      const liveQueues = isActiveTab ? pageQueuesRef.current : tab.pageQueues || [];
      const livePrintHistory = isActiveTab ? printHistoryRef.current : tab.printHistory || [];
      const liveImportedGroups = isActiveTab
        ? importedPageGroupsRef.current
        : tab.importedPageGroups || [];
      const livePrintMargins = isActiveTab
        ? printMarginSettingsRef.current
        : tab.printMarginSettings;
      const hasNonDefaultPrintMargins = Boolean(
        livePrintMargins &&
          JSON.stringify(sanitizeDocumentPrintMarginSettings(livePrintMargins)) !==
            DEFAULT_PRINT_MARGIN_SETTINGS_KEY
      );
      if (
        liveAnnots.length > 0 ||
        liveOcr.length > 0 ||
        liveQueues.length > 0 ||
        livePrintHistory.length > 0 ||
        liveImportedGroups.length > 1 ||
        hasNonDefaultPrintMargins
      ) {
        return false;
      }
      return true;
    },
    [
      bgSanitizePromisesRef,
      rustDocAheadByTabRef,
      rustStructuralDirtySinceSaveRef,
      jsBytesBehindRustAfterDirectSaveRef,
      annotationsRef,
      ocrBlocksRef,
      pageQueuesRef,
      printHistoryRef,
      importedPageGroupsRef,
      printMarginSettingsRef,
    ]
  );

  const releaseReadOnlySiblingHandlesForPath = useCallback(
    async (
      ownerTabId: string,
      targetPath: string
    ): Promise<Array<{ id: string; filePath: string }>> => {
      const desktop = getDesktopBridge();
      const normTarget = targetPath.trim().toLowerCase();
      if (!normTarget) return [];
      const siblings = docTabsRef.current
        .filter(
          (t) =>
            t.id !== ownerTabId &&
            Boolean(t.isReadOnly) &&
            Boolean(t.filePath) &&
            t.filePath!.trim().toLowerCase() === normTarget
        )
        .map((t) => ({ id: t.id, filePath: t.filePath!.trim() }));
      for (const sib of siblings) {
        pageRenderCache.unregisterPdfiumDocument(sib.id);
        if (desktop?.unregisterPdfDoc) {
          try {
            await desktop.unregisterPdfDoc(sib.id);
          } catch {
            // ignore unregister errors before write
          }
        }
      }
      return siblings;
    },
    [docTabsRef]
  );

  const reregisterReadOnlySiblingHandles = useCallback(
    async (
      siblings: Array<{ id: string; filePath: string }>,
      didWriteSucceed: boolean
    ) => {
      if (siblings.length === 0) return;
      const nextRevBySiblingId: Record<string, number> = {};
      for (const sib of siblings) {
        try {
          if (didWriteSucceed) {
            pageRenderCache.invalidateTab(sib.id);
          }
          const nextRev = pageRenderCache.getTabRevision(sib.id);
          if (didWriteSucceed) {
            clearPageDataHubRevision(sib.id, nextRev);
            clearBlueprintSheetMetaCache(sib.id);
          }
          await pageRenderCache.registerPdfiumDocument({
            docKey: sib.id,
            revision: nextRev,
            filePath: sib.filePath,
            useDiskPath: true,
          });
          if (didWriteSucceed) {
            nextRevBySiblingId[sib.id] = nextRev;
          }
        } catch (reErr) {
          console.warn(
            `[HezPDF] Failed to re-register Read-Only sibling tab ${sib.id} after save:`,
            reErr
          );
        }
      }
      const updatedIds = Object.keys(nextRevBySiblingId);
      if (updatedIds.length > 0) {
        setDocTabs((prevTabs) =>
          prevTabs.map((t) =>
            t.id in nextRevBySiblingId
              ? { ...t, pdfDocRevision: nextRevBySiblingId[t.id] }
              : t
          )
        );
      }
    },
    [setDocTabs]
  );

  const runWithReleasedReadOnlySiblings = useCallback(
    async <T,>(
      ownerTabId: string,
      targetPath: string,
      writeFn: () => Promise<T>
    ): Promise<T> => {
      const released = await releaseReadOnlySiblingHandlesForPath(ownerTabId, targetPath);
      let succeeded = false;
      try {
        const res = await writeFn();
        succeeded = true;
        return res;
      } finally {
        if (released.length > 0) {
          await reregisterReadOnlySiblingHandles(released, succeeded);
        }
      }
    },
    [releaseReadOnlySiblingHandlesForPath, reregisterReadOnlySiblingHandles]
  );
  const [saveUiState, setSaveUiState] = useState<{
    phase: 'idle' | 'saving' | 'saved';
    fileName: string;
    showPill: boolean;
  }>({
    phase: 'idle',
    fileName: '',
    showPill: false,
  });
  const savePillDelayTimerRef = useRef<number | null>(null);
  const saveSavedResetTimerRef = useRef<number | null>(null);

  const clearSaveUiTimers = useCallback(() => {
    if (savePillDelayTimerRef.current !== null) {
      window.clearTimeout(savePillDelayTimerRef.current);
      savePillDelayTimerRef.current = null;
    }
    if (saveSavedResetTimerRef.current !== null) {
      window.clearTimeout(saveSavedResetTimerRef.current);
      saveSavedResetTimerRef.current = null;
    }
  }, []);

  const beginSaveUi = useCallback(
    (targetFileName: string) => {
      clearSaveUiTimers();
      setSaveUiState({ phase: 'saving', fileName: targetFileName, showPill: false });
      savePillDelayTimerRef.current = window.setTimeout(() => {
        savePillDelayTimerRef.current = null;
        setSaveUiState((prev) => (prev.phase === 'saving' ? { ...prev, showPill: true } : prev));
      }, 250);
    },
    [clearSaveUiTimers]
  );

  const markSaveUiSaved = useCallback(
    (targetFileName: string, resetDelayMs = 1500) => {
      clearSaveUiTimers();
      setSaveUiState({ phase: 'saved', fileName: targetFileName, showPill: false });
      saveSavedResetTimerRef.current = window.setTimeout(() => {
        saveSavedResetTimerRef.current = null;
        setSaveUiState((prev) =>
          prev.phase === 'saved' ? { phase: 'idle', fileName: '', showPill: false } : prev
        );
      }, resetDelayMs);
    },
    [clearSaveUiTimers]
  );

  const resetSaveUi = useCallback(() => {
    clearSaveUiTimers();
    setSaveUiState({ phase: 'idle', fileName: '', showPill: false });
  }, [clearSaveUiTimers]);

  useEffect(() => {
    return () => {
      clearSaveUiTimers();
    };
  }, [clearSaveUiTimers]);

  // Per-tab baseline tracking for Rust incremental fast-save (dirty page detection + structural edit detection)
  const lastSavedPageAnnotHashesRef = useRef<Record<string, Record<number, string>>>({});
  const lastSavedPdfBytesRef = useRef<Record<string, Uint8Array | null>>({});

  const recordTabSaveSnapshot = useCallback(
    (
      tabId: string,
      savedPdfBytes: Uint8Array | null,
      savedAnnotations: PdfAnnotation[],
      savedMeasureSettings: MeasureSettings | undefined,
      isFlattened = true
    ) => {
      if (!isFlattened || !savedPdfBytes) {
        // After an interactive AcroForm save (flattenFormFields === false), require one full rewrite
        // before resuming incremental flattened saves so form fields are cleanly flattened.
        lastSavedPdfBytesRef.current[tabId] = null;
        delete lastSavedPageAnnotHashesRef.current[tabId];
        return;
      }
      lastSavedPdfBytesRef.current[tabId] = savedPdfBytes;
      lastSavedPageAnnotHashesRef.current[tabId] = computePageAnnotationHashes(
        savedAnnotations,
        savedMeasureSettings
      );
    },
    []
  );

  const activeTabIsLoading = Boolean(
    activeDocTabId && docTabsRef.current.find((t) => t.id === activeDocTabId)?.isLoading
  );

  useEffect(() => {
    const openIds = new Set(docTabsRef.current.map((t) => t.id));
    for (const id of Object.keys(lastSavedPdfBytesRef.current)) {
      if (!openIds.has(id)) {
        delete lastSavedPdfBytesRef.current[id];
        delete lastSavedPageAnnotHashesRef.current[id];
      }
    }
    if (!activeDocTabId || !pdfBytes || activeTabIsLoading) return;
    if (!(activeDocTabId in lastSavedPdfBytesRef.current) && !dirtyTabIdsRef.current[activeDocTabId]) {
      lastSavedPdfBytesRef.current[activeDocTabId] = pdfBytes;
      lastSavedPageAnnotHashesRef.current[activeDocTabId] = computePageAnnotationHashes(
        annotationsRef.current,
        measureSettings
      );
    }
  }, [activeDocTabId, pdfBytes, activeTabIsLoading, measureSettings]);

  // Download helper
  const triggerDownload = (bytes: Uint8Array, outName: string) => {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy.buffer], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = outName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const buildExportDiagnosticReport = useCallback(
    (
      operation: 'export-pdf' | 'extract-export',
      err: unknown,
      baseStepLogs: string[],
      ctx: {
        fileName: string;
        pageCount: number;
        pdfByteLength: number;
        annotations: PdfAnnotation[];
      }
    ): ExportDiagnosticReport => {
      const counts: Record<string, number> = {};
      for (const a of ctx.annotations) {
        counts[a.type] = (counts[a.type] || 0) + 1;
      }
      const isFlattenErr = err instanceof PdfFlattenError;
      const errObj = err instanceof Error ? err : new Error(String(err));
      const mergedLogs =
        isFlattenErr && err.stepLogs.length > 0 ? err.stepLogs : baseStepLogs;
      return {
        timestamp: Date.now(),
        operation,
        fileName: ctx.fileName,
        pageCount: ctx.pageCount,
        pdfByteLength: ctx.pdfByteLength,
        annotationCount: ctx.annotations.length,
        annotationTypeCounts: counts,
        errorName: errObj.name || 'Error',
        errorMessage: errObj.message || String(err),
        stack: errObj.stack,
        failingAnnotationId: isFlattenErr ? err.failingAnnotationId : undefined,
        failingAnnotationType: isFlattenErr ? err.failingAnnotationType : undefined,
        failingAnnotationPage: isFlattenErr ? err.failingAnnotationPage : undefined,
        failingTextSample: isFlattenErr ? err.failingTextSample : undefined,
        failingCharCodes: isFlattenErr ? err.failingCharCodes : undefined,
        stepLogs: mergedLogs,
      };
    },
    []
  );

  // Shared PDF builder with embedded .hez project state (used by Export PDF, Save, and Save As)
  const buildExportPdfBytes = async (
    outName: string,
    stepLogs: string[],
    overrideWorkingBytes?: Uint8Array,
    options?: { flattenFormFields?: boolean }
  ): Promise<{
    outBytes: Uint8Array;
    sanitizationSummary: ExportSanitizationSummary;
    flattenFormFields: boolean;
  }> => {
    const workingBytes = overrideWorkingBytes ?? pdfBytesRef.current ?? pdfBytes;
    if (!workingBytes) {
      throw new Error('No PDF document loaded.');
    }
    const vp = viewportRef.current;
    const activeScroll =
      vp && !pendingScrollRestoreRef.current
        ? { left: globalPanXRef.current, top: vp.scrollTop }
        : (activeDocTabId && tabScrollMapRef.current[activeDocTabId]) || { left: 0, top: 0 };

    const sanitizationSummary: ExportSanitizationSummary = {
      operation: 'export-pdf',
      fileName: outName,
      totalAffectedAnnotations: 0,
      allStrippedOutliers: [],
      allDiacriticFallbacks: [],
      totalStrippedControls: 0,
      totalTypographicNormalized: 0,
      entries: [],
      layoutWarnings: [],
    };
    const liveAnnotations = annotationsRef.current;
    const liveOcrBlocks = ocrBlocksRef.current;
    const liveOcrPageMeta = ocrPageMetaRef.current;
    const liveDetectedLines = detectedLinesByPageRef.current;
    const livePageQueues = pageQueuesRef.current;
    const liveActiveQueueId = activePageQueueIdRef.current;
    const livePrintHistory = printHistoryRef.current;
    const livePrintMarginSettings = printMarginSettingsRef.current;
    const livePageDimensions = pageDimensionsRef.current;
    const liveImportedPageGroups = importedPageGroupsRef.current;
    const liveNumPages = Math.max(1, numPagesRef.current || numPages);
    const liveCurrentPage = currentPageRef.current || currentPage;
    const liveFileName = fileNameRef.current || fileName;
    const liveViewMode = viewModeRef.current || viewMode;
    const flattenFormFields = options?.flattenFormFields ?? (liveViewMode !== 'form');

    stepLogs.push(
      `[${new Date().toISOString()}] Preparing output "${outName}" from "${liveFileName}" (${liveNumPages} pages, ${liveAnnotations.length} annotations, flattenFormFields=${flattenFormFields})`
    );
    const exportGroups = normalizeImportedPageGroups(
      liveImportedPageGroups,
      liveNumPages,
      liveFileName || 'document.pdf'
    );
    const activeTabForExport = activeDocTabIdRef.current
      ? docTabsRef.current.find((t) => t.id === activeDocTabIdRef.current)
      : undefined;
    const outBytes = await exportPdfWithHezProject({
      originalRawPdfBytes: originalRawPdfBytesRef.current || workingBytes,
      workingPdfBytes: workingBytes,
      fileName: liveFileName,
      annotations: liveAnnotations,
      ocrBlocks: liveOcrBlocks,
      ocrPageMeta: liveOcrPageMeta,
      detectedLinesByPage: liveDetectedLines,
      importedPageGroups: exportGroups,
      pageQueues: livePageQueues,
      activePageQueueId: liveActiveQueueId,
      printHistory: livePrintHistory,
      printMarginSettings: livePrintMarginSettings,
      pageTabOrders: activeTabForExport?.pageTabOrders,
      calculationOrder: activeTabForExport?.calculationOrder,
      hasCustomFormJs: activeTabForExport?.hasCustomFormJs,
      userModifications: {
        currentPage: liveCurrentPage,
        scale,
        fitMode,
        zoomMode,
        scrollLeft: activeScroll.left,
        scrollTop: activeScroll.top,
        pageDimensions: livePageDimensions,
        distanceScale,
        measureSettings,
        importedPageGroups: exportGroups,
        pageQueues: livePageQueues,
        activePageQueueId: liveActiveQueueId,
        printHistory: livePrintHistory,
        printMarginSettings: livePrintMarginSettings,
        viewMode: liveViewMode,
        viewModeUserOverridden,
        previousViewMode: previousViewModeRef?.current ?? previousViewMode,
        modifiedAt: Date.now(),
      },
      stepLogs,
      exportSanitizationOut: sanitizationSummary,
      flattenFormFields,
    });
    return { outBytes, sanitizationSummary, flattenFormFields };
  };

  // Build export PDF bytes for any specific tab snapshot (used by batch Save-on-Close)
  const buildExportPdfBytesForTab = async (
    tab: PdfDocumentTab,
    outName: string,
    stepLogs: string[],
    overrideWorkingBytes?: Uint8Array,
    options?: { flattenFormFields?: boolean }
  ): Promise<{
    outBytes: Uint8Array;
    sanitizationSummary: ExportSanitizationSummary;
    flattenFormFields: boolean;
  }> => {
    const workingBytes = overrideWorkingBytes ?? tab.pdfBytes;
    if (!workingBytes) {
      throw new Error('No PDF document loaded.');
    }
    const sanitizationSummary: ExportSanitizationSummary = {
      operation: 'export-pdf',
      fileName: outName,
      totalAffectedAnnotations: 0,
      allStrippedOutliers: [],
      allDiacriticFallbacks: [],
      totalStrippedControls: 0,
      totalTypographicNormalized: 0,
      entries: [],
      layoutWarnings: [],
    };
    const tabAnnotations = tab.annotations || [];
    const tabOcrBlocks = tab.ocrBlocks || [];
    const tabOcrPageMeta = tab.ocrPageMeta || {};
    const tabDetectedLines = tab.detectedLinesByPage || {};
    const tabPageQueues = tab.pageQueues || [];
    const tabActiveQueueId = tab.activePageQueueId ?? null;
    const tabPrintHistory = tab.printHistory || [];
    const tabPrintMarginSettings = tab.printMarginSettings;
    const tabPageDimensions = tab.pageDimensions || {};
    const tabImportedPageGroups = tab.importedPageGroups || [];
    const maxGroupPage = tabImportedPageGroups.reduce(
      (max, g) => Math.max(max, g.endPage || 0),
      0
    );
    const tabPageCount = Math.max(
      1,
      Object.keys(tabPageDimensions).length,
      maxGroupPage,
      tab.id === activeDocTabIdRef.current ? numPagesRef.current : 0
    );
    const tabFileName = tab.fileName || 'document.pdf';
    const flattenFormFields = options?.flattenFormFields ?? (tab.viewMode !== 'form');
    stepLogs.push(
      `[${new Date().toISOString()}] Preparing close-save output "${outName}" from "${tabFileName}" (${tabPageCount} pages, ${tabAnnotations.length} annotations, flattenFormFields=${flattenFormFields})`
    );
    const exportGroups = normalizeImportedPageGroups(
      tabImportedPageGroups,
      tabPageCount,
      tabFileName
    );
    const outBytes = await exportPdfWithHezProject({
      originalRawPdfBytes: tab.originalRawPdfBytes || workingBytes,
      workingPdfBytes: workingBytes,
      fileName: tabFileName,
      annotations: tabAnnotations,
      ocrBlocks: tabOcrBlocks,
      ocrPageMeta: tabOcrPageMeta,
      detectedLinesByPage: tabDetectedLines,
      importedPageGroups: exportGroups,
      pageQueues: tabPageQueues,
      activePageQueueId: tabActiveQueueId,
      printHistory: tabPrintHistory,
      printMarginSettings: tabPrintMarginSettings,
      pageTabOrders: tab.pageTabOrders,
      calculationOrder: tab.calculationOrder,
      hasCustomFormJs: tab.hasCustomFormJs,
      userModifications: {
        currentPage: tab.currentPage || 1,
        scale: tab.scale || 1.15,
        fitMode: tab.fitMode || 'fit-width',
        zoomMode: tab.zoomMode || 'fit-width',
        scrollLeft: tab.scrollLeft || 0,
        scrollTop: tab.scrollTop || 0,
        pageDimensions: tabPageDimensions,
        distanceScale: tab.distanceScale,
        measureSettings: tab.measureSettings,
        importedPageGroups: exportGroups,
        pageQueues: tabPageQueues,
        activePageQueueId: tabActiveQueueId,
        printHistory: tabPrintHistory,
        printMarginSettings: tabPrintMarginSettings,
        viewMode: tab.viewMode,
        viewModeUserOverridden: tab.viewModeUserOverridden,
        previousViewMode: tab.previousViewMode,
        modifiedAt: Date.now(),
      },
      stepLogs,
      exportSanitizationOut: sanitizationSummary,
      flattenFormFields,
    });
    return { outBytes, sanitizationSummary, flattenFormFields };
  };

  // Detach or transfer a dragged tab into a new or existing HezPDF desktop window with freeze-proof full state handoff (no PDF flattening)
  const handleDetachTabToNewWindow = async (
    tabId: string,
    options?: {
      mode?: 'move' | 'copy';
      targetLabel?: string | null;
      dropPosition?: { x: number; y: number; physW: number; physH: number; scale: number } | null;
    }
  ): Promise<void> => {
    const desktop = getDesktopBridge();
    if (!desktop) return;

    const mode = options?.mode ?? 'move';
    const targetLabel = options?.targetLabel?.trim() || null;
    const dropPosition = options?.dropPosition ?? null;

    const snapshotTabs = buildActiveTabSnapshot(docTabsRef.current);
    if (!targetLabel && mode === 'move' && snapshotTabs.length < 2) {
      await desktop.moveWindowToCursor?.();
      return;
    }
    const tab = snapshotTabs.find((t) => t.id === tabId);
    if (!tab) return;

    try {
      const isActiveTab = tab.id === activeDocTabIdRef.current;
      const isDirty = Boolean(dirtyTabIdsRef.current[tab.id]);
      const hasSavedPath = Boolean(tab.filePath && tab.filePath.trim());
      const pendingSanitize = bgSanitizePromisesRef.current[tab.id];
      const sanitizedBytes = pendingSanitize ? await pendingSanitize : null;
      const needsBytesForHandoff = isDirty || !hasSavedPath;
      const syncedBytes =
        needsBytesForHandoff && ensureTabBytesSyncedFromRust
          ? await ensureTabBytesSyncedFromRust(tab.id)
          : null;
      const workingBytes = syncedBytes ?? sanitizedBytes ?? tab.pdfBytes;
      if ((!workingBytes || workingBytes.byteLength === 0) && !hasSavedPath) {
        if (!targetLabel) {
          await desktop.openNewBlankWindow?.({ dropAtCursor: true });
          if (mode === 'move') {
            executeCloseDocTab(tab.id);
          }
        }
        return;
      }

      const outName = tab.fileName || 'Document.pdf';
      const pathToSend: string | null = hasSavedPath ? tab.filePath! : null;
      const bytesToSend: Uint8Array = workingBytes ?? new Uint8Array(0);
      const useBytes = Boolean(needsBytesForHandoff && bytesToSend.byteLength > 0);

      const vp = viewportRef.current;
      const resolvedScroll = isActiveTab
        ? vp && !pendingScrollRestoreRef.current
          ? { left: globalPanXRef.current, top: vp.scrollTop }
          : tabScrollMapRef.current[tab.id] || {
              left: tab.scrollLeft || 0,
              top: tab.scrollTop || 0,
            }
        : tabScrollMapRef.current[tab.id] || {
            left: tab.scrollLeft || 0,
            top: tab.scrollTop || 0,
          };

      const rawUndoStack = isActiveTab ? undoStackRef.current : tab.undoStack;
      const rawRedoStack = isActiveTab ? redoStackRef.current : tab.redoStack;

      const tabStatePayload: DetachedTabStatePayload = {
        isDirty,
        annotations: isActiveTab ? annotationsRef.current : tab.annotations || [],
        undoStack: sanitizeUndoStackForHandoff(rawUndoStack),
        redoStack: sanitizeUndoStackForHandoff(rawRedoStack),
        ocrBlocks: isActiveTab ? ocrBlocksRef.current : tab.ocrBlocks || [],
        ocrPageMeta: isActiveTab ? ocrPageMetaRef.current : tab.ocrPageMeta || {},
        detectedLinesByPage: isActiveTab
          ? detectedLinesByPageRef.current
          : tab.detectedLinesByPage || {},
        pageDimensions: isActiveTab ? pageDimensionsRef.current : tab.pageDimensions || {},
        importedPageGroups: isActiveTab
          ? importedPageGroupsRef.current
          : tab.importedPageGroups || [],
        pageQueues: isActiveTab ? pageQueuesRef.current : tab.pageQueues || [],
        activePageQueueId: isActiveTab
          ? activePageQueueIdRef.current
          : tab.activePageQueueId ?? null,
        printHistory: isActiveTab ? printHistoryRef.current : tab.printHistory || [],
        printMarginSettings: isActiveTab
          ? printMarginSettingsRef.current
          : tab.printMarginSettings,
        distanceScale: isActiveTab ? distanceScale : tab.distanceScale,
        measureSettings: isActiveTab ? measureSettings : tab.measureSettings,
        hasEmbeddedHez: Boolean(tab.hasEmbeddedHez),
        hasHezDistanceScale: Boolean(tab.hasHezDistanceScale),
        currentPage: isActiveTab
          ? currentPageRef.current || currentPage || tab.currentPage || 1
          : tab.currentPage || 1,
        scale: isActiveTab
          ? scaleRef.current || scale || tab.scale || 1.15
          : tab.scale || 1.15,
        fitMode: isActiveTab ? fitMode : tab.fitMode,
        zoomMode: isActiveTab ? zoomMode : tab.zoomMode,
        scrollLeft: Number.isFinite(resolvedScroll.left) ? resolvedScroll.left : 0,
        scrollTop: Number.isFinite(resolvedScroll.top) ? resolvedScroll.top : 0,
        viewMode: isActiveTab ? viewModeRef.current || viewMode : tab.viewMode,
        viewModeUserOverridden: isActiveTab
          ? Boolean(viewModeUserOverridden)
          : Boolean(tab.viewModeUserOverridden),
        previousViewMode: isActiveTab
          ? previousViewModeRef?.current ?? previousViewMode
          : tab.previousViewMode,
        isReadOnly: isActiveTab && isReadOnlyRef ? isReadOnlyRef.current : Boolean(tab.isReadOnly),
        isDuplicateReadOnlyClone: Boolean(tab.isDuplicateReadOnlyClone),
        activeTool: isActiveTab && activeToolRef ? activeToolRef.current : tab.activeTool,
        lockedTool: isActiveTab && lockedToolRef ? lockedToolRef.current : tab.lockedTool,
        activeTab: isActiveTab && activeTabRef ? activeTabRef.current : tab.activeTab,
        lastNonContextualTab:
          isActiveTab && lastNonContextualTabRef
            ? lastNonContextualTabRef.current
            : tab.lastNonContextualTab,
        ...(tab.flatJoinedParagraphs && tab.flatJoinedParagraphs.length > 0
          ? { flatJoinedParagraphs: tab.flatJoinedParagraphs }
          : {}),
      };

      if (targetLabel) {
        if (!desktop.dropTabIntoWindow) return;

        let stagedTransferPath: string | null = null;
        let retainTransferFile = false;

        if (mode === 'move') {
          const snapInfo = (await desktop.getWindowSnapshotInfo?.().catch(() => null)) ?? null;
          const originalTabIndex = docTabsRef.current.findIndex((t) => t.id === tab.id);
          const wasLastTabInWindow = docTabsRef.current.length <= 1;

          if (bytesToSend.byteLength > 0) {
            stagedTransferPath = await stageTransferBytesForWindowHandoff(outName, bytesToSend);
          }
          retainTransferFile = Boolean(stagedTransferPath);

          if (snapInfo) {
            tabStatePayload.__insertRestoreMeta = {
              sourceWindowLabel: snapInfo.label,
              sourceBounds: snapInfo.bounds,
              originalTabIndex: originalTabIndex >= 0 ? originalTabIndex : 0,
              wasLastTabInWindow,
              transferPath: stagedTransferPath,
            };
          }
        }

        const tabStateJsonForDrop = serializeDetachedTabState(tabStatePayload);

        const dropped = await desktop.dropTabIntoWindow(
          targetLabel,
          {
            name: outName,
            path: pathToSend,
            transferPath: stagedTransferPath,
            bytes: stagedTransferPath ? null : useBytes ? bytesToSend : null,
            isDirty,
            useBytes: Boolean(stagedTransferPath || useBytes),
            retainTransferFile,
            tabStateJson: tabStateJsonForDrop,
          },
          dropPosition
        );
        if (dropped) {
          if (mode === 'move') {
            if (docTabsRef.current.length <= 1) {
              desktop.setHasUnsavedChanges?.(false);
            }
            executeCloseDocTab(tab.id);
          }
        } else {
          if (stagedTransferPath) {
            void desktop.deleteTransferFile?.(stagedTransferPath);
          }
          showToast('Could not drop tab into target window.');
        }
        return;
      }

      const tabStateJson = serializeDetachedTabState(tabStatePayload);

      if (!desktop.openFilesInNewWindow) return;

      const opened = await desktop.openFilesInNewWindow(
        [
          {
            name: outName,
            bytes: bytesToSend,
            path: pathToSend,
            isDirty,
            useBytes,
            tabStateJson,
          },
        ],
        { dropAtCursor: true }
      );
      if (opened) {
        if (mode === 'move') {
          executeCloseDocTab(tab.id);
        }
      } else {
        showToast('Could not open tab in a new window.');
      }
    } catch (err) {
      console.error(`Failed to detach tab "${tab.fileName}" into a new window:`, err);
      showToast('Could not detach tab into a new window.');
    }
  };
  detachTabToNewWindowRef.current = handleDetachTabToNewWindow;

  // Save a single dirty tab during desktop window-close confirmation (returns false if cancelled or failed)
  const saveDirtyTabForClose = async (tab: PdfDocumentTab): Promise<boolean> => {
    const desktop = getDesktopBridge();
    const isActiveTab = activeDocTabIdRef.current === tab.id;
    const suggestedName = resolveOutputPdfFilename(
      generalSettingsRef.current.saveAsFilenameTemplate,
      tab.fileName,
      '{name}'
    );

    // Minimal-diff direct-write fast path for pure Rust flat-PDF / structural edits
    if (
      desktop?.saveDocSourceToPath &&
      canUseDirectRustSave({
        tabId: tab.id,
        tab,
        isActiveTab,
        isSaveAs: !tab.filePath,
      })
    ) {
      const directCleanSnapshot = {
        pdfBytes: isActiveTab ? pdfBytesRef.current : tab.pdfBytes,
        annotations: [],
        ocrBlocks: [],
        pageQueues: [],
      };
      try {
        if (tab.filePath) {
          const targetPath = tab.filePath.trim();
          await runWithReleasedReadOnlySiblings(tab.id, targetPath, () =>
            desktop.saveDocSourceToPath!(tab.id, targetPath)
          );
          const now = Date.now();
          setDocTabs((prevTabs) => {
            const nextTabs = prevTabs.map((t) =>
              t.id === tab.id ? { ...t, updatedAt: now } : t
            );
            docTabsRef.current = nextTabs;
            return nextTabs;
          });
          onDirectRustSaveCommitted?.(tab.id);
          markTabClean(tab.id, directCleanSnapshot);
          return true;
        }
        if (desktop.pickSavePathDialog) {
          setNativeDialogOverlay?.({ kind: 'save-as', phase: 'picking' });
          try {
            const picked = await desktop.pickSavePathDialog({
              defaultName: suggestedName,
              defaultDir: dirnameFromPath(tab.filePath),
            });
            if (!picked) {
              return false;
            }
            setNativeDialogOverlay?.({ kind: 'save-as', phase: 'writing' });
            await runWithReleasedReadOnlySiblings(tab.id, picked.filePath, () =>
              desktop.saveDocSourceToPath!(tab.id, picked.filePath)
            );
            const nextName = picked.fileName || suggestedName;
            const now = Date.now();
            if (activeDocTabIdRef.current === tab.id) {
              fileNameRef.current = nextName;
              setFileName(nextName);
            }
            persistTabFilePath(tab.id, picked.filePath);
            setDocTabs((prevTabs) => {
              const nextTabs = prevTabs.map((t) => {
                if (t.id !== tab.id) return t;
                const updated: PdfDocumentTab = {
                  ...t,
                  fileName: nextName,
                  filePath: picked.filePath,
                  updatedAt: now,
                };
                void savePersistedTabState(extractTabStateForStorage(updated));
                return updated;
              });
              docTabsRef.current = nextTabs;
              return nextTabs;
            });
            onDirectRustSaveCommitted?.(tab.id);
            markTabClean(tab.id, directCleanSnapshot);
            return true;
          } finally {
            setNativeDialogOverlay?.(null);
          }
        }
      } catch (err) {
        console.error(`Direct Rust save on close failed for "${tab.fileName}":`, err);
        showToast(`Failed to save ${tab.fileName || 'document.pdf'}.`);
        return false;
      }
    }

    const sanitizedBytes = await awaitTabSanitizationIfPending(tab.id, 'saving');
    const syncedBytes = ensureTabBytesSyncedFromRust
      ? await ensureTabBytesSyncedFromRust(tab.id)
      : null;
    const workingBytes = syncedBytes ?? sanitizedBytes ?? tab.pdfBytes;
    if (!workingBytes) return true;

    const stepLogs: string[] = [];
    const cleanSnapshot = {
      pdfBytes: workingBytes,
      annotations: tab.annotations || [],
      ocrBlocks: tab.ocrBlocks || [],
      pageQueues: tab.pageQueues || [],
    };

    try {
      // 1. Native desktop in-place overwrite when tab already has a known filePath
      if (desktop?.saveFileInPlace && tab.filePath) {
        const outName = tab.fileName || suggestedName;
        const { outBytes } = await buildExportPdfBytesForTab(tab, outName, stepLogs, workingBytes);
        await desktop.saveFileInPlace(tab.filePath, outBytes);
        markTabClean(tab.id, cleanSnapshot);
        return true;
      }

      // 2. Native desktop Save As dialog for untitled / pathless tabs
      if (desktop?.pickSavePathDialog && desktop?.saveFileInPlace) {
        setNativeDialogOverlay?.({ kind: 'save-as', phase: 'picking' });
        try {
          const pickPromise = desktop.pickSavePathDialog({
            defaultName: suggestedName,
            defaultDir: dirnameFromPath(tab.filePath),
          });
          const buildPromise = (async () => {
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            const built = await buildExportPdfBytesForTab(
              tab,
              suggestedName,
              stepLogs,
              workingBytes
            );
            return { ok: true as const, value: built };
          })().catch((error: unknown) => ({ ok: false as const, error }));

          const picked = await pickPromise;
          if (!picked) {
            // User cancelled Save As — abort closing and keep window open
            return false;
          }
          setNativeDialogOverlay?.({ kind: 'save-as', phase: 'writing' });
          const buildResult = await buildPromise;
          if (!buildResult.ok) {
            throw buildResult.error;
          }
          await desktop.saveFileInPlace(picked.filePath, buildResult.value.outBytes);
          const nextName = picked.fileName || suggestedName;
          const now = Date.now();
          if (activeDocTabIdRef.current === tab.id) {
            fileNameRef.current = nextName;
            setFileName(nextName);
          }
          persistTabFilePath(tab.id, picked.filePath);
          setDocTabs((prevTabs) => {
            const nextTabs = prevTabs.map((t) => {
              if (t.id !== tab.id) return t;
              const updated: PdfDocumentTab = {
                ...t,
                fileName: nextName,
                filePath: picked.filePath,
                updatedAt: now,
              };
              void savePersistedTabState(extractTabStateForStorage(updated));
              return updated;
            });
            docTabsRef.current = nextTabs;
            return nextTabs;
          });
          markTabClean(tab.id, cleanSnapshot);
          return true;
        } finally {
          setNativeDialogOverlay?.(null);
        }
      }

      if (desktop?.saveFileAsDialog) {
        const { outBytes } = await buildExportPdfBytesForTab(
          tab,
          suggestedName,
          stepLogs,
          workingBytes
        );
        setNativeDialogOverlay?.({ kind: 'save-as', phase: 'picking' });
        let savedResult: { path: string; name: string } | null = null;
        try {
          savedResult = await desktop.saveFileAsDialog({
            defaultName: suggestedName,
            defaultDir: dirnameFromPath(tab.filePath),
            bytes: outBytes,
          });
        } finally {
          setNativeDialogOverlay?.(null);
        }
        if (!savedResult) {
          // User cancelled Save As — abort closing and keep window open
          return false;
        }
        const nextName = savedResult.name || suggestedName;
        const now = Date.now();
        if (activeDocTabIdRef.current === tab.id) {
          fileNameRef.current = nextName;
          setFileName(nextName);
        }
        persistTabFilePath(tab.id, savedResult.path);
        setDocTabs((prevTabs) => {
          const nextTabs = prevTabs.map((t) => {
            if (t.id !== tab.id) return t;
            const updated: PdfDocumentTab = {
              ...t,
              fileName: nextName,
              filePath: savedResult.path,
              updatedAt: now,
            };
            void savePersistedTabState(extractTabStateForStorage(updated));
            return updated;
          });
          docTabsRef.current = nextTabs;
          return nextTabs;
        });
        markTabClean(tab.id, cleanSnapshot);
        return true;
      }

      // 3. Browser fallback (cached file handle, File System Access API picker, or download)
      const existingHandle = savedFileHandleByTabRef.current[tab.id];
      if (existingHandle) {
        const outName = existingHandle.name || suggestedName;
        const { outBytes } = await buildExportPdfBytesForTab(tab, outName, stepLogs, workingBytes);
        const copy = new Uint8Array(outBytes.byteLength);
        copy.set(outBytes);
        const writable = await existingHandle.createWritable();
        await writable.write(copy);
        await writable.close();
        markTabClean(tab.id, cleanSnapshot);
        return true;
      }

      const picker = (window as WindowWithFileSavePicker).showSaveFilePicker;
      let pickedHandle: BrowserFileSystemFileHandle | null = null;
      if (typeof picker === 'function') {
        try {
          pickedHandle = await picker({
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
            return false;
          }
          pickedHandle = null;
        }
      }
      const outName = pickedHandle?.name || suggestedName;
      const { outBytes } = await buildExportPdfBytesForTab(tab, outName, stepLogs, workingBytes);
      if (pickedHandle) {
        const copy = new Uint8Array(outBytes.byteLength);
        copy.set(outBytes);
        const writable = await pickedHandle.createWritable();
        await writable.write(copy);
        await writable.close();
        savedFileHandleByTabRef.current[tab.id] = pickedHandle;
      } else {
        triggerDownload(outBytes, outName);
      }
      markTabClean(tab.id, cleanSnapshot);
      return true;
    } catch (err) {
      console.error(`Failed to save tab "${tab.fileName}" during close:`, err);
      setExportDiagnostic(
        buildExportDiagnosticReport('export-pdf', err, stepLogs, {
          fileName: tab.fileName || 'document.pdf',
          pageCount: Math.max(1, Object.keys(tab.pageDimensions || {}).length),
          pdfByteLength: workingBytes.byteLength,
          annotations: tab.annotations || [],
        })
      );
      showToast(`Failed to save ${tab.fileName || 'document.pdf'} — close cancelled.`);
      return false;
    }
  };

  const executePendingCloseAction = async (action: PendingCloseAction) => {
    if (action.kind === 'window') {
      if (action.isLastWindow && !generalSettingsRef.current.restoreTabsOnStartup) {
        try {
          await clearPersistedSessionForBlankStartup();
        } catch (err) {
          console.error('Failed to clear persisted session before close:', err);
        }
      }
      await finalizeDesktopWindowClose(action.isLastWindow);
      return;
    }

    if (action.mode === 'single' && action.targetTabId) {
      executeCloseDocTab(action.targetTabId);
    } else if (action.mode === 'right' && action.targetTabId) {
      executeCloseTabsToRight(action.targetTabId);
    } else if (action.mode === 'other' && action.targetTabId) {
      executeCloseOtherTabs(action.targetTabId);
    } else if (action.mode === 'all') {
      executeCloseAllTabs();
    }
  };

  const handleConfirmCloseSaveAll = async () => {
    if (closeConfirmSaving || !pendingCloseAction) return;
    const action = pendingCloseAction;
    setCloseConfirmSaving(true);
    setIsBusy(true);
    try {
      const snapshotTabs = buildActiveTabSnapshot(docTabsRef.current);
      const dirtyIdSet = new Set(action.dirtyTabIds);
      const dirtyTabs = snapshotTabs.filter(
        (t) =>
          dirtyIdSet.has(t.id) &&
          Boolean(dirtyTabIdsRef.current[t.id]) &&
          Boolean(t.pdfBytes || (t.filePath && t.filePath.trim().length > 0 && (t.numPages ?? 0) > 0))
      );
      for (const tab of dirtyTabs) {
        if (deskewJobsByTab[tab.id]) {
          showToast(`Wait for scan straightening to finish on ${tab.fileName} before saving.`);
          setPendingCloseAction(null);
          return;
        }
        const ok = await saveDirtyTabForClose(tab);
        if (!ok) {
          setPendingCloseAction(null);
          return;
        }
      }
      setPendingCloseAction(null);
      await executePendingCloseAction(action);
    } finally {
      setIsBusy(false);
      setCloseConfirmSaving(false);
    }
  };

  const handleConfirmCloseDontSave = () => {
    if (closeConfirmSaving || !pendingCloseAction) return;
    const action = pendingCloseAction;
    setPendingCloseAction(null);
    void executePendingCloseAction(action);
  };

  const handleConfirmCloseCancel = () => {
    if (closeConfirmSaving) return;
    setPendingCloseAction(null);
  };

  const notifyExportSanitizationAndToast = (
    verb: 'Exported' | 'Saved',
    outName: string,
    sanitizationSummary: ExportSanitizationSummary,
    flattenFormFields = true,
    options?: { suppressRoutineToast?: boolean }
  ) => {
    if (
      sanitizationSummary.allStrippedOutliers.length > 0 ||
      sanitizationSummary.allDiacriticFallbacks.length > 0 ||
      sanitizationSummary.totalStrippedControls > 0
    ) {
      setExportSanitizationNotice(sanitizationSummary);
    }
    const layoutWarnCount = sanitizationSummary.layoutWarnings?.length ?? 0;
    const hasSanitizationWarnings =
      sanitizationSummary.totalAffectedAnnotations > 0 || layoutWarnCount > 0;
    if (!flattenFormFields) {
      showToast('Saved as fillable form (form fields kept interactive)');
    } else if (layoutWarnCount > 0) {
      showToast(
        `${verb} ${outName} — all text preserved, but ${layoutWarnCount} annotation${
          layoutWarnCount === 1 ? '' : 's'
        } exceeded box or page bounds.`
      );
    } else if (options?.suppressRoutineToast && !hasSanitizationWarnings) {
      return;
    } else {
      showToast(`${verb} ${outName} with embedded .hez project state`);
    }
  };

  // Export PDF with embedded .hez project state (raw PDF + editable annotations/layers)
  const handleExportPdf = async () => {
    if ((!pdfBytes && numPages <= 0) || !activeDocTabId || isBusy || Boolean(deskewJobsByTab[activeDocTabId])) return;
    setIsBusy(true);
    const stepLogs: string[] = [];
    try {
      const sanitizedBytes = await awaitTabSanitizationIfPending(activeDocTabId, 'exporting');
      const syncedBytes = ensureTabBytesSyncedFromRust
        ? await ensureTabBytesSyncedFromRust(activeDocTabId)
        : null;
      const freshBytes = syncedBytes ?? sanitizedBytes;
      if (!freshBytes) return;
      const outName = resolveOutputPdfFilename(
        generalSettings.exportFilenameTemplate,
        fileName,
        '{name}_edited'
      );
      const { outBytes, sanitizationSummary, flattenFormFields } = await buildExportPdfBytes(
        outName,
        stepLogs,
        freshBytes
      );
      stepLogs.push(`[${new Date().toISOString()}] Triggering browser download (${outName})`);
      triggerDownload(outBytes, outName);
      notifyExportSanitizationAndToast('Exported', outName, sanitizationSummary, flattenFormFields);
    } catch (err) {
      console.error(err);
      setExportDiagnostic(
        buildExportDiagnosticReport('export-pdf', err, stepLogs, {
          fileName: fileName || 'document.pdf',
          pageCount: numPages,
          pdfByteLength: (pdfBytesRef.current ?? pdfBytes)?.byteLength ?? 0,
          annotations,
        })
      );
      showToast('Failed to export PDF — opened diagnostic report.');
    } finally {
      setIsBusy(false);
    }
  };

  // Save As PDF (uses native desktop dialog when available, else File System Access API / download)
  const handleSaveAsPdf = async (options?: {
    flattenFormFields?: boolean;
  }): Promise<EmailSaveActionResult> => {
    if ((!pdfBytes && numPages <= 0) || !activeDocTabId || isBusy || Boolean(deskewJobsByTab[activeDocTabId])) {
      return { saved: false };
    }
    const suggestedName = resolveOutputPdfFilename(
      generalSettings.saveAsFilenameTemplate,
      fileName,
      '{name}'
    );
    const tabId = activeDocTabId;
    const desktop = getDesktopBridge();

    // Native desktop Save As path with parallel background PDF build
    if (desktop?.pickSavePathDialog && desktop?.saveFileInPlace) {
      setIsBusy(true);
      const stepLogs: string[] = [];
      const activeTab = docTabsRef.current.find((t) => t.id === tabId);
      const defaultDir = dirnameFromPath(activeTab?.filePath);
      const useDirectRustSave = Boolean(
        desktop.saveDocSourceToPath &&
          canUseDirectRustSave({ tabId, tab: activeTab, isActiveTab: true, isSaveAs: true, options })
      );
      setNativeDialogOverlay?.({ kind: 'save-as', phase: 'picking' });
      try {
        const pickStartMs = performance.now();
        stepLogs.push(
          `[${new Date().toISOString()}] Opening native Save As path picker (${suggestedName})`
        );
        const pickPromise = desktop.pickSavePathDialog({
          defaultName: suggestedName,
          defaultDir,
        });

        // Minimal-diff direct-write Save As fast path: skip JS byte copy & pdf-lib re-serialization
        if (useDirectRustSave && desktop.saveDocSourceToPath) {
          const picked = await pickPromise;
          const pickElapsedMs = Math.round(performance.now() - pickStartMs);
          stepLogs.push(
            `[${new Date().toISOString()}] Native Save As path picker resolved in ${pickElapsedMs}ms (${
              picked ? picked.filePath : 'cancelled'
            })`
          );
          if (!picked) {
            resetSaveUi();
            return { saved: false };
          }
          const nextName = picked.fileName || suggestedName;
          beginSaveUi(nextName);
          setNativeDialogOverlay?.({ kind: 'save-as', phase: 'writing' });
          stepLogs.push(
            `[${new Date().toISOString()}] Direct-writing Rust PDF source to Save As path (${picked.filePath})`
          );
          const bytesWritten = await runWithReleasedReadOnlySiblings(tabId, picked.filePath, () =>
            desktop.saveDocSourceToPath!(tabId, picked.filePath)
          );
          stepLogs.push(
            `[${new Date().toISOString()}] Direct-write Save As succeeded (${bytesWritten} bytes)`
          );
          const now = Date.now();
          if (activeDocTabIdRef.current === tabId) {
            fileNameRef.current = nextName;
            setFileName(nextName);
          }
          persistTabFilePath(tabId, picked.filePath);
          setDocTabs((prevTabs) => {
            const nextTabs = prevTabs.map((t) => {
              if (t.id !== tabId) return t;
              const updated: PdfDocumentTab = {
                ...t,
                fileName: nextName,
                filePath: picked.filePath,
                updatedAt: now,
              };
              void savePersistedTabState(extractTabStateForStorage(updated));
              return updated;
            });
            docTabsRef.current = nextTabs;
            return nextTabs;
          });
          onDirectRustSaveCommitted?.(tabId);
          markTabClean(tabId);
          markSaveUiSaved(nextName, 1500);
          showToast(`Saved ${nextName}`);
          return {
            saved: true,
            fileName: nextName,
            filePath: picked.filePath,
          };
        }

        const buildPromise = (async () => {
          await new Promise<void>((resolve) => setTimeout(resolve, 750));
          const sanitizedBytes = await awaitTabSanitizationIfPending(tabId, 'saving');
          const syncedBytes = ensureTabBytesSyncedFromRust
            ? await ensureTabBytesSyncedFromRust(tabId)
            : null;
          const freshBytes = syncedBytes ?? sanitizedBytes;
          if (!freshBytes) return { ok: true as const, value: null, freshBytes: null };
          const snapshotTabs = buildActiveTabSnapshot(docTabsRef.current);
          const tabSnapshot = snapshotTabs.find((t) => t.id === tabId);
          const built = tabSnapshot
            ? await buildExportPdfBytesForTab(
                tabSnapshot,
                suggestedName,
                stepLogs,
                freshBytes,
                options
              )
            : await buildExportPdfBytes(suggestedName, stepLogs, freshBytes, options);
          return { ok: true as const, value: built, freshBytes };
        })().catch((error: unknown) => ({ ok: false as const, error }));

        const picked = await pickPromise;
        const pickElapsedMs = Math.round(performance.now() - pickStartMs);
        stepLogs.push(
          `[${new Date().toISOString()}] Native Save As path picker resolved in ${pickElapsedMs}ms (${
            picked ? picked.filePath : 'cancelled'
          })`
        );
        if (!picked) {
          resetSaveUi();
          return { saved: false };
        }
        const nextName = picked.fileName || suggestedName;
        beginSaveUi(nextName);
        setNativeDialogOverlay?.({ kind: 'save-as', phase: 'writing' });
        const buildResult = await buildPromise;
        if (!buildResult.ok) {
          throw buildResult.error;
        }
        if (!buildResult.value) {
          resetSaveUi();
          return { saved: false };
        }
        const { outBytes, sanitizationSummary, flattenFormFields } = buildResult.value;
        stepLogs.push(
          `[${new Date().toISOString()}] Writing PDF to picked Save As path (${picked.filePath})`
        );
        await desktop.saveFileInPlace(picked.filePath, outBytes);

        const now = Date.now();
        if (activeDocTabIdRef.current === tabId) {
          fileNameRef.current = nextName;
          setFileName(nextName);
        }
        persistTabFilePath(tabId, picked.filePath);
        setDocTabs((prevTabs) => {
          const nextTabs = prevTabs.map((t) => {
            if (t.id !== tabId) return t;
            const updated: PdfDocumentTab = {
              ...t,
              fileName: nextName,
              filePath: picked.filePath,
              updatedAt: now,
            };
            void savePersistedTabState(extractTabStateForStorage(updated));
            return updated;
          });
          docTabsRef.current = nextTabs;
          return nextTabs;
        });
        recordTabSaveSnapshot(
          tabId,
          buildResult.freshBytes,
          annotationsRef.current,
          measureSettings,
          flattenFormFields
        );
        markTabClean(tabId);
        markSaveUiSaved(nextName, 1500);
        notifyExportSanitizationAndToast('Saved', nextName, sanitizationSummary, flattenFormFields);
        return {
          saved: true,
          fileName: nextName,
          filePath: picked.filePath,
          savedBytes: outBytes,
        };
      } catch (err) {
        console.error(err);
        resetSaveUi();
        setExportDiagnostic(
          buildExportDiagnosticReport('export-pdf', err, stepLogs, {
            fileName: fileName || 'document.pdf',
            pageCount: numPages,
            pdfByteLength: (pdfBytesRef.current ?? pdfBytes)?.byteLength ?? 0,
            annotations,
          })
        );
        showToast('Failed to save PDF — opened diagnostic report.');
        return { saved: false };
      } finally {
        setNativeDialogOverlay?.(null);
        setIsBusy(false);
      }
    }

    // Native desktop Save As fallback path (progressive enhancement)
    if (desktop?.saveFileAsDialog) {
      setIsBusy(true);
      beginSaveUi(suggestedName);
      const stepLogs: string[] = [];
      try {
        const sanitizedBytes = await awaitTabSanitizationIfPending(tabId, 'saving');
        const syncedBytes = ensureTabBytesSyncedFromRust
          ? await ensureTabBytesSyncedFromRust(tabId)
          : null;
        const freshBytes = syncedBytes ?? sanitizedBytes;
        if (!freshBytes) {
          resetSaveUi();
          return { saved: false };
        }
        const { outBytes, sanitizationSummary, flattenFormFields } = await buildExportPdfBytes(
          suggestedName,
          stepLogs,
          freshBytes,
          options
        );
        const activeTab = docTabsRef.current.find((t) => t.id === tabId);
        stepLogs.push(`[${new Date().toISOString()}] Opening native Save As dialog (${suggestedName})`);
        setNativeDialogOverlay?.({ kind: 'save-as', phase: 'picking' });
        let savedResult: { path: string; name: string } | null = null;
        try {
          savedResult = await desktop.saveFileAsDialog({
            defaultName: suggestedName,
            defaultDir: dirnameFromPath(activeTab?.filePath),
            bytes: outBytes,
          });
        } finally {
          setNativeDialogOverlay?.(null);
        }
        if (!savedResult) {
          resetSaveUi();
          return { saved: false };
        }
        const nextName = savedResult.name || suggestedName;
        const now = Date.now();
        if (activeDocTabIdRef.current === tabId) {
          fileNameRef.current = nextName;
          setFileName(nextName);
        }
        persistTabFilePath(tabId, savedResult.path);
        setDocTabs((prevTabs) => {
          const nextTabs = prevTabs.map((t) => {
            if (t.id !== tabId) return t;
            const updated: PdfDocumentTab = {
              ...t,
              fileName: nextName,
              filePath: savedResult.path,
              updatedAt: now,
            };
            void savePersistedTabState(extractTabStateForStorage(updated));
            return updated;
          });
          docTabsRef.current = nextTabs;
          return nextTabs;
        });
        recordTabSaveSnapshot(
          tabId,
          freshBytes,
          annotationsRef.current,
          measureSettings,
          flattenFormFields
        );
        markTabClean(tabId);
        markSaveUiSaved(nextName, 1500);
        notifyExportSanitizationAndToast('Saved', nextName, sanitizationSummary, flattenFormFields);
        return {
          saved: true,
          fileName: nextName,
          filePath: savedResult.path,
          savedBytes: outBytes,
        };
      } catch (err) {
        console.error(err);
        resetSaveUi();
        setExportDiagnostic(
          buildExportDiagnosticReport('export-pdf', err, stepLogs, {
            fileName: fileName || 'document.pdf',
            pageCount: numPages,
            pdfByteLength: (pdfBytesRef.current ?? pdfBytes)?.byteLength ?? 0,
            annotations,
          })
        );
        showToast('Failed to save PDF — opened diagnostic report.');
        return { saved: false };
      } finally {
        setNativeDialogOverlay?.(null);
        setIsBusy(false);
      }
    }

    let pickedHandle: BrowserFileSystemFileHandle | null = null;

    // PORTABILITY-AUDIT [Linux, macOS]: window.showSaveFilePicker is Chromium-specific and may be blocked inside iframes; AbortError cancels silently and SecurityError/NotAllowedError falls back to download.
    const picker = (window as WindowWithFileSavePicker).showSaveFilePicker;
    if (typeof picker === 'function') {
      try {
        pickedHandle = await picker({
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
          return { saved: false };
        }
        if (errName !== 'SecurityError' && errName !== 'NotAllowedError') {
          console.warn('Save file picker failed, falling back to browser download:', err);
        }
        pickedHandle = null;
      }
    }

    const outName = pickedHandle?.name || suggestedName;
    setIsBusy(true);
    beginSaveUi(outName);
    const stepLogs: string[] = [];
    try {
      const sanitizedBytes = await awaitTabSanitizationIfPending(tabId, 'saving');
      const syncedBytes = ensureTabBytesSyncedFromRust
        ? await ensureTabBytesSyncedFromRust(tabId)
        : null;
      const freshBytes = syncedBytes ?? sanitizedBytes;
      if (!freshBytes) {
        resetSaveUi();
        return { saved: false };
      }
      const { outBytes, sanitizationSummary, flattenFormFields } = await buildExportPdfBytes(
        outName,
        stepLogs,
        freshBytes,
        options
      );
      if (pickedHandle) {
        stepLogs.push(`[${new Date().toISOString()}] Writing directly to file handle (${outName})`);
        const copy = new Uint8Array(outBytes.byteLength);
        copy.set(outBytes);
        const writable = await pickedHandle.createWritable();
        await writable.write(copy);
        await writable.close();
        savedFileHandleByTabRef.current[tabId] = pickedHandle;
      } else {
        stepLogs.push(`[${new Date().toISOString()}] Triggering browser download (${outName})`);
        triggerDownload(outBytes, outName);
      }
      recordTabSaveSnapshot(
        tabId,
        freshBytes,
        annotationsRef.current,
        measureSettings,
        flattenFormFields
      );
      markTabClean(tabId);
      markSaveUiSaved(outName, 1500);
      notifyExportSanitizationAndToast('Saved', outName, sanitizationSummary, flattenFormFields);
      return {
        saved: true,
        fileName: outName,
        filePath: null,
        savedBytes: outBytes,
      };
    } catch (err) {
      console.error(err);
      resetSaveUi();
      setExportDiagnostic(
        buildExportDiagnosticReport('export-pdf', err, stepLogs, {
          fileName: fileName || 'document.pdf',
          pageCount: numPages,
          pdfByteLength: (pdfBytesRef.current ?? pdfBytes)?.byteLength ?? 0,
          annotations,
        })
      );
      showToast('Failed to save PDF — opened diagnostic report.');
      return { saved: false };
    } finally {
      setIsBusy(false);
    }
  };

  const handleOpenEmailModal = useCallback(async () => {
    if ((!pdfBytes && numPages <= 0) || !activeDocTabId || isBusy || Boolean(deskewJobsByTab[activeDocTabId])) return;
    if (Object.prototype.hasOwnProperty.call(bgSanitizePromisesRef.current, activeDocTabId)) {
      const freshBytes = await awaitTabSanitizationIfPending(activeDocTabId, 'emailing');
      if (!freshBytes) return;
    }
    setEmailModalOpen(true);
  }, [pdfBytes, numPages, activeDocTabId, isBusy, deskewJobsByTab]);

  // Join directory path and filename preserving OS separator style
  const joinDirAndFileName = (dir: string, name: string): string => {
    const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
    const cleanedDir = dir.replace(/[\\/]+$/, '');
    const cleanedName = name.replace(/^[\\/]+/, '');
    return cleanedDir ? `${cleanedDir}${sep}${cleanedName}` : cleanedName;
  };

  const ensurePdfExt = (raw: string): string => {
    const trimmed = raw.trim() || 'Document.pdf';
    return trimmed.toLowerCase().endsWith('.pdf') ? trimmed : `${trimmed}.pdf`;
  };

  // Build scope-specific working & export PDF bytes for any open tab (used by EmailCompressModal)
  const handleBuildEmailScopeBytes = useCallback(
    async (params: {
      tabId: string;
      pages: number[] | 'all';
      outFileName: string;
    }): Promise<EmailScopeBytesResult | null> => {
      const { tabId, pages, outFileName } = params;
      const isActive = tabId === activeDocTabIdRef.current;
      const tabObj = docTabsRef.current.find((t) => t.id === tabId);
      if (!isActive && !tabObj) return null;
      if (Boolean(deskewJobsByTabRef.current[tabId])) return null;

      const stepLogs: string[] = [];
      const safeOutName = ensurePdfExt(outFileName);

      try {
        const sanitized = await awaitTabSanitizationIfPending(tabId, 'preparing email attachment');
        const synced = ensureTabBytesSyncedFromRust
          ? await ensureTabBytesSyncedFromRust(tabId)
          : null;
        const freshBytes = synced ?? sanitized ?? tabObj?.pdfBytes ?? null;
        if (!freshBytes) return null;

        const tabAnnotations = isActive ? annotationsRef.current : tabObj?.annotations || [];
        const tabOcrBlocks = isActive ? ocrBlocksRef.current : tabObj?.ocrBlocks || [];
        const tabOcrPageMeta = isActive ? ocrPageMetaRef.current : tabObj?.ocrPageMeta || {};
        const tabDetectedLines = isActive
          ? detectedLinesByPageRef.current
          : tabObj?.detectedLinesByPage || {};
        const tabPageDimensions = isActive
          ? pageDimensionsRef.current
          : tabObj?.pageDimensions || {};
        const tabMeasureSettings = isActive
          ? measureSettings
          : tabObj?.measureSettings || measureSettings;
        const tabDistanceScale = isActive
          ? distanceScale
          : tabObj?.distanceScale || distanceScale;
        const tabScale = isActive ? scale : tabObj?.scale || 1.15;
        const tabFitMode = isActive ? fitMode : tabObj?.fitMode || 'fit-width';
        const tabZoomMode = isActive ? zoomMode : tabObj?.zoomMode || 'fit-width';

        if (pages === 'all') {
          const built = isActive
            ? await buildExportPdfBytes(safeOutName, stepLogs, freshBytes, {
                flattenFormFields: true,
              })
            : await buildExportPdfBytesForTab(tabObj!, safeOutName, stepLogs, freshBytes, {
                flattenFormFields: true,
              });
          return {
            workingBytes: freshBytes,
            exportBytes: built.outBytes,
            remappedAnnotations: tabAnnotations,
            defaultMeasureSettings: tabMeasureSettings,
          };
        }

        const cachedDoc = pageRenderCache.getCachedTabPdfDoc(tabId, freshBytes);
        const maxPages = isActive
          ? Math.max(1, numPagesRef.current || numPages)
          : Math.max(1, cachedDoc?.numPages ?? Object.keys(tabPageDimensions).length);
        const validPages = Array.from(
          new Set(
            pages
              .map((p) => Math.floor(p))
              .filter((p) => Number.isFinite(p) && p >= 1 && p <= maxPages)
          )
        );
        if (validPages.length === 0) return null;

        const extractedWorkingBytes = await extractPdfPages(freshBytes, validPages);
        const pageMap = new Map<number, number>();
        validPages.forEach((oldPage, idx) => {
          pageMap.set(oldPage, idx + 1);
        });
        const pageSet = new Set(validPages);

        const remappedAnnotations: PdfAnnotation[] = tabAnnotations
          .filter((a) => pageSet.has(a.pageNumber))
          .map((a) => ({
            ...cloneAnnotationDeep(a),
            pageNumber: pageMap.get(a.pageNumber) ?? 1,
          }));
        const remappedOcrBlocks: OcrResultBlock[] = tabOcrBlocks
          .filter((b) => pageSet.has(b.pageNumber))
          .map((b) => ({
            ...b,
            pageNumber: pageMap.get(b.pageNumber) ?? 1,
          }));
        const remappedOcrPageMeta = remapRecordOnPageMap(tabOcrPageMeta, pageMap, (m, newPage) => ({
          ...m,
          pageNumber: newPage,
        }));
        const remappedDetectedLines = remapRecordOnPageMap(tabDetectedLines, pageMap);
        const remappedPageDimensions = remapRecordOnPageMap(
          tabPageDimensions,
          pageMap,
          (dim, newPageNum) => ({ ...dim, pageNumber: newPageNum })
        );

        const outBytes = await exportPdfWithHezProject({
          originalRawPdfBytes: extractedWorkingBytes,
          workingPdfBytes: extractedWorkingBytes,
          fileName: safeOutName,
          annotations: remappedAnnotations,
          ocrBlocks: remappedOcrBlocks,
          ocrPageMeta: remappedOcrPageMeta,
          detectedLinesByPage: remappedDetectedLines,
          userModifications: {
            currentPage: 1,
            scale: tabScale,
            fitMode: tabFitMode,
            zoomMode: tabZoomMode,
            scrollLeft: 0,
            scrollTop: 0,
            pageDimensions: remappedPageDimensions,
            distanceScale: tabDistanceScale,
            measureSettings: tabMeasureSettings,
            modifiedAt: Date.now(),
          },
          stepLogs,
          flattenFormFields: true,
        });

        return {
          workingBytes: extractedWorkingBytes,
          exportBytes: outBytes,
          remappedAnnotations,
          defaultMeasureSettings: tabMeasureSettings,
        };
      } catch (err) {
        console.error('Failed to build email scope PDF bytes:', err);
        showToast('Failed to prepare PDF attachment.');
        return null;
      }
    },
    [scale, fitMode, zoomMode, distanceScale, measureSettings, numPages]
  );

  // Save / Rename / Save Copy / Save As for All Pages of any open tab (used by EmailCompressModal)
  const handleSaveEmailAllPages = useCallback(
    async (params: {
      tabId: string;
      mode: 'save-in-place' | 'save-as' | 'rename' | 'save-copy' | 'save-to-path';
      targetName: string;
      targetDir?: string;
      targetPath?: string;
    }): Promise<EmailSaveActionResult> => {
      const { tabId, mode, targetName, targetDir, targetPath } = params;
      const isActive = tabId === activeDocTabIdRef.current;
      const tabObj = docTabsRef.current.find((t) => t.id === tabId);
      if (!isActive && !tabObj) return { saved: false, error: 'Tab not found.' };
      if (Boolean(deskewJobsByTabRef.current[tabId])) {
        return { saved: false, error: 'Wait for deskew to finish before saving.' };
      }

      const desktop = getDesktopBridge();
      const safeName = ensurePdfExt(targetName || tabObj?.fileName || fileNameRef.current);
      const stepLogs: string[] = [];

      const updateTabIdentity = (
        nextName: string,
        nextPath: string | null | undefined,
        cleanSnapshot?: {
          pdfBytes: Uint8Array;
          annotations: PdfAnnotation[];
          ocrBlocks: OcrResultBlock[];
          pageQueues: PageQueue[];
        }
      ) => {
        const now = Date.now();
        if (activeDocTabIdRef.current === tabId) {
          fileNameRef.current = nextName;
          setFileName(nextName);
        }
        if (nextPath) {
          persistTabFilePath(tabId, nextPath);
        }
        setDocTabs((prevTabs) => {
          const nextTabs = prevTabs.map((t) => {
            if (t.id !== tabId) return t;
            const updated: PdfDocumentTab = {
              ...t,
              fileName: nextName,
              filePath: nextPath !== undefined ? nextPath : t.filePath,
              updatedAt: now,
            };
            void savePersistedTabState(extractTabStateForStorage(updated));
            return updated;
          });
          docTabsRef.current = nextTabs;
          return nextTabs;
        });
        if (cleanSnapshot) {
          markTabClean(tabId, cleanSnapshot);
        } else {
          markTabClean(tabId);
        }
      };

      // Browser picker helper (invoke before heavy async work only if needed; here called on demand)
      const saveViaBrowserPickerOrDownload = async (
        outBytes: Uint8Array,
        suggested: string,
        storeHandle: boolean
      ): Promise<{ saved: boolean; outName: string }> => {
        const picker = (window as WindowWithFileSavePicker).showSaveFilePicker;
        if (typeof picker === 'function') {
          try {
            const pickedHandle = await picker({
              suggestedName: suggested,
              types: [
                {
                  description: 'PDF Document',
                  accept: { 'application/pdf': ['.pdf'] },
                },
              ],
            });
            const copy = new Uint8Array(outBytes.byteLength);
            copy.set(outBytes);
            const writable = await pickedHandle.createWritable();
            await writable.write(copy);
            await writable.close();
            if (storeHandle) {
              savedFileHandleByTabRef.current[tabId] = pickedHandle;
            }
            return { saved: true, outName: pickedHandle.name || suggested };
          } catch (err) {
            const errName = err instanceof Error ? err.name : '';
            if (errName === 'AbortError') {
              return { saved: false, outName: suggested };
            }
          }
        }
        triggerDownload(outBytes, suggested);
        return { saved: true, outName: suggested };
      };

      setIsBusy(true);
      try {
        const sanitized = await awaitTabSanitizationIfPending(tabId, 'saving');
        const synced = ensureTabBytesSyncedFromRust
          ? await ensureTabBytesSyncedFromRust(tabId)
          : null;
        const freshBytes = synced ?? sanitized ?? tabObj?.pdfBytes ?? null;
        if (!freshBytes) return { saved: false, error: 'Document bytes unavailable.' };

        const cleanSnapshot = isActive
          ? undefined
          : {
              pdfBytes: freshBytes,
              annotations: tabObj?.annotations || [],
              ocrBlocks: tabObj?.ocrBlocks || [],
              pageQueues: tabObj?.pageQueues || [],
            };

        const buildForName = async (name: string) =>
          isActive
            ? buildExportPdfBytes(name, stepLogs, freshBytes!)
            : buildExportPdfBytesForTab(tabObj!, name, stepLogs, freshBytes!);

        // Mode 1: Rename existing file on disk + update open tab
        if (mode === 'rename') {
          const oldPath = tabObj?.filePath;
          if (!oldPath || !desktop?.renameFile) {
            return {
              saved: false,
              error:
                'Direct file rename is only available in the desktop app. Use Save a Copy or Pick Folder instead.',
            };
          }
          const destDir = targetDir || dirnameFromPath(oldPath) || '';
          const newPath = targetPath || joinDirAndFileName(destDir, safeName);
          if (newPath.toLowerCase() !== oldPath.toLowerCase()) {
            await desktop.renameFile(oldPath, newPath);
          }
          const { outBytes, sanitizationSummary } = await buildForName(safeName);
          if (desktop.saveFileInPlace) {
            await desktop.saveFileInPlace(newPath, outBytes);
          }
          updateTabIdentity(safeName, newPath, cleanSnapshot);
          recordTabSaveSnapshot(
            tabId,
            freshBytes,
            isActive ? annotationsRef.current : tabObj?.annotations || [],
            isActive ? measureSettings : tabObj?.measureSettings || measureSettings,
            true
          );
          notifyExportSanitizationAndToast('Saved', safeName, sanitizationSummary);
          return {
            saved: true,
            fileName: safeName,
            filePath: newPath,
            savedBytes: outBytes,
          };
        }

        // Mode 2: Save a Copy (writes new file WITHOUT changing open tab)
        if (mode === 'save-copy') {
          const { outBytes, sanitizationSummary } = await buildForName(safeName);
          const resolvedDir = targetDir || dirnameFromPath(tabObj?.filePath);
          const resolvedPath =
            targetPath || (resolvedDir ? joinDirAndFileName(resolvedDir, safeName) : undefined);

          if (desktop?.saveFileInPlace && resolvedPath) {
            await desktop.saveFileInPlace(resolvedPath, outBytes);
            notifyExportSanitizationAndToast('Saved', safeName, sanitizationSummary);
            return {
              saved: true,
              fileName: safeName,
              filePath: resolvedPath,
              savedBytes: outBytes,
            };
          }
          if (desktop?.saveFileAsDialog) {
            setNativeDialogOverlay?.({ kind: 'save-as', phase: 'picking' });
            let savedResult: { path: string; name: string } | null = null;
            try {
              savedResult = await desktop.saveFileAsDialog({
                defaultName: safeName,
                defaultDir: resolvedDir,
                bytes: outBytes,
              });
            } finally {
              setNativeDialogOverlay?.(null);
            }
            if (!savedResult) return { saved: false };
            const copyName = savedResult.name || safeName;
            notifyExportSanitizationAndToast('Saved', copyName, sanitizationSummary);
            return {
              saved: true,
              fileName: copyName,
              filePath: savedResult.path,
              savedBytes: outBytes,
            };
          }
          const browserRes = await saveViaBrowserPickerOrDownload(outBytes, safeName, false);
          if (!browserRes.saved) return { saved: false };
          notifyExportSanitizationAndToast('Saved', browserRes.outName, sanitizationSummary);
          return {
            saved: true,
            fileName: browserRes.outName,
            filePath: null,
            savedBytes: outBytes,
          };
        }

        // Mode 3: Save directly to a known path and switch open tab to it
        if (mode === 'save-to-path' && targetPath && desktop?.saveFileInPlace) {
          const { outBytes, sanitizationSummary } = await buildForName(safeName);
          await desktop.saveFileInPlace(targetPath, outBytes);
          updateTabIdentity(safeName, targetPath, cleanSnapshot);
          recordTabSaveSnapshot(
            tabId,
            freshBytes,
            isActive ? annotationsRef.current : tabObj?.annotations || [],
            isActive ? measureSettings : tabObj?.measureSettings || measureSettings,
            true
          );
          notifyExportSanitizationAndToast('Saved', safeName, sanitizationSummary);
          return {
            saved: true,
            fileName: safeName,
            filePath: targetPath,
            savedBytes: outBytes,
          };
        }

        // Mode 4: Save in-place to current tab's filePath or browser handle
        if (mode === 'save-in-place') {
          if (desktop?.saveFileInPlace && tabObj?.filePath) {
            const outName = tabObj.fileName || safeName;
            const { outBytes, sanitizationSummary } = await buildForName(outName);
            await desktop.saveFileInPlace(tabObj.filePath, outBytes);
            recordTabSaveSnapshot(
              tabId,
              freshBytes,
              isActive ? annotationsRef.current : tabObj?.annotations || [],
              isActive ? measureSettings : tabObj?.measureSettings || measureSettings,
              true
            );
            markTabClean(tabId, cleanSnapshot);
            notifyExportSanitizationAndToast('Saved', outName, sanitizationSummary);
            return {
              saved: true,
              fileName: outName,
              filePath: tabObj.filePath,
              savedBytes: outBytes,
            };
          }
          const existingHandle = savedFileHandleByTabRef.current[tabId];
          if (existingHandle) {
            const outName = existingHandle.name || safeName;
            const { outBytes, sanitizationSummary } = await buildForName(outName);
            const copy = new Uint8Array(outBytes.byteLength);
            copy.set(outBytes);
            try {
              const writable = await existingHandle.createWritable();
              await writable.write(copy);
              await writable.close();
            } catch (writeErr) {
              const errName = writeErr instanceof Error ? writeErr.name : '';
              if (errName === 'NotAllowedError' || errName === 'SecurityError') {
                delete savedFileHandleByTabRef.current[tabId];
                triggerDownload(outBytes, outName);
              } else {
                throw writeErr;
              }
            }
            recordTabSaveSnapshot(
              tabId,
              freshBytes,
              isActive ? annotationsRef.current : tabObj?.annotations || [],
              isActive ? measureSettings : tabObj?.measureSettings || measureSettings,
              true
            );
            markTabClean(tabId, cleanSnapshot);
            notifyExportSanitizationAndToast('Saved', outName, sanitizationSummary);
            return {
              saved: true,
              fileName: outName,
              filePath: null,
              savedBytes: outBytes,
            };
          }
        }

        // Mode 5: Save As (opens dialog, switches open HezPDF tab to new saved file path and name)
        const { outBytes, sanitizationSummary } = await buildForName(safeName);
        if (desktop?.saveFileAsDialog) {
          setNativeDialogOverlay?.({ kind: 'save-as', phase: 'picking' });
          let savedResult: { path: string; name: string } | null = null;
          try {
            savedResult = await desktop.saveFileAsDialog({
              defaultName: safeName,
              defaultDir: targetDir || dirnameFromPath(tabObj?.filePath),
              bytes: outBytes,
            });
          } finally {
            setNativeDialogOverlay?.(null);
          }
          if (!savedResult) return { saved: false };
          const nextName = savedResult.name || safeName;
          updateTabIdentity(nextName, savedResult.path, cleanSnapshot);
          recordTabSaveSnapshot(
            tabId,
            freshBytes,
            isActive ? annotationsRef.current : tabObj?.annotations || [],
            isActive ? measureSettings : tabObj?.measureSettings || measureSettings,
            true
          );
          notifyExportSanitizationAndToast('Saved', nextName, sanitizationSummary);
          return {
            saved: true,
            fileName: nextName,
            filePath: savedResult.path,
            savedBytes: outBytes,
          };
        }

        const browserRes = await saveViaBrowserPickerOrDownload(outBytes, safeName, true);
        if (!browserRes.saved) return { saved: false };
        updateTabIdentity(browserRes.outName, null, cleanSnapshot);
        recordTabSaveSnapshot(
          tabId,
          freshBytes,
          isActive ? annotationsRef.current : tabObj?.annotations || [],
          isActive ? measureSettings : tabObj?.measureSettings || measureSettings,
          true
        );
        notifyExportSanitizationAndToast('Saved', browserRes.outName, sanitizationSummary);
        return {
          saved: true,
          fileName: browserRes.outName,
          filePath: null,
          savedBytes: outBytes,
        };
      } catch (err) {
        console.error('Failed to save PDF from Email modal:', err);
        const message = err instanceof Error ? err.message : 'Failed to save PDF.';
        showToast(message);
        return { saved: false, error: message };
      } finally {
        setIsBusy(false);
      }
    },
    [persistTabFilePath]
  );

  // Extract selected pages (Current Page / Queue / Custom) from any open tab and save as new copy (leaves open tab unchanged)
  const handleSaveEmailExtractedPages = useCallback(
    async (params: {
      tabId: string;
      pages: number[];
      mode: 'save-as' | 'save-to-dir' | 'save-to-path';
      targetName: string;
      targetDir?: string;
      targetPath?: string;
    }): Promise<EmailExtractedSaveResult | null> => {
      const { tabId, pages, mode, targetName, targetDir, targetPath } = params;
      if (pages.length === 0) return null;
      const desktop = getDesktopBridge();
      const tabObj = docTabsRef.current.find((t) => t.id === tabId);
      const safeName = ensurePdfExt(targetName);

      setIsBusy(true);
      try {
        if (ensureTabBytesSyncedFromRust) {
          await ensureTabBytesSyncedFromRust(tabId);
        }
        const built = await handleBuildEmailScopeBytes({
          tabId,
          pages,
          outFileName: safeName,
        });
        if (!built) return null;

        const { workingBytes, exportBytes, remappedAnnotations } = built;
        const resolvedDir = targetDir || dirnameFromPath(tabObj?.filePath);

        if (mode === 'save-to-path' || mode === 'save-to-dir') {
          const destPath =
            targetPath || (resolvedDir ? joinDirAndFileName(resolvedDir, safeName) : undefined);
          if (desktop?.saveFileInPlace && destPath) {
            await desktop.saveFileInPlace(destPath, exportBytes);
            showToast(`Saved ${safeName}`);
            return {
              saved: true,
              fileName: safeName,
              filePath: destPath,
              extractedWorkingBytes: workingBytes,
              savedPdfBytes: exportBytes,
              remappedAnnotations,
              pages,
            };
          }
        }

        if (desktop?.saveFileAsDialog) {
          setNativeDialogOverlay?.({ kind: 'save-as', phase: 'picking' });
          let savedResult: { path: string; name: string } | null = null;
          try {
            savedResult = await desktop.saveFileAsDialog({
              defaultName: safeName,
              defaultDir: resolvedDir,
              bytes: exportBytes,
            });
          } finally {
            setNativeDialogOverlay?.(null);
          }
          if (!savedResult) return null;
          const finalName = savedResult.name || safeName;
          showToast(`Saved ${finalName}`);
          return {
            saved: true,
            fileName: finalName,
            filePath: savedResult.path || null,
            extractedWorkingBytes: workingBytes,
            savedPdfBytes: exportBytes,
            remappedAnnotations,
            pages,
          };
        }

        const picker = (window as WindowWithFileSavePicker).showSaveFilePicker;
        if (typeof picker === 'function') {
          try {
            const pickedHandle = await picker({
              suggestedName: safeName,
              types: [
                {
                  description: 'PDF Document',
                  accept: { 'application/pdf': ['.pdf'] },
                },
              ],
            });
            const copy = new Uint8Array(exportBytes.byteLength);
            copy.set(exportBytes);
            const writable = await pickedHandle.createWritable();
            await writable.write(copy);
            await writable.close();
            const finalName = pickedHandle.name || safeName;
            showToast(`Saved ${finalName}`);
            return {
              saved: true,
              fileName: finalName,
              filePath: null,
              extractedWorkingBytes: workingBytes,
              savedPdfBytes: exportBytes,
              remappedAnnotations,
              pages,
            };
          } catch (err) {
            const errName = err instanceof Error ? err.name : '';
            if (errName === 'AbortError') return null;
          }
        }

        triggerDownload(exportBytes, safeName);
        showToast(`Saved ${safeName}`);
        return {
          saved: true,
          fileName: safeName,
          filePath: null,
          extractedWorkingBytes: workingBytes,
          savedPdfBytes: exportBytes,
          remappedAnnotations,
          pages,
        };
      } catch (err) {
        console.error('Failed to save extracted pages for email:', err);
        showToast('Failed to save extracted pages.');
        return null;
      } finally {
        setIsBusy(false);
      }
    },
    [handleBuildEmailScopeBytes]
  );

  // Non-destructive Save As for compressed PDF copy (never overwrites master tab filePath or pdfBytes)
  const handleSaveCompressedCopy = useCallback(
    async (
      compressedBytes: Uint8Array,
      suggestedFileName: string,
      defaultDir?: string
    ): Promise<boolean> => {
      const desktop = getDesktopBridge();
      const activeTab = activeDocTabId
        ? docTabsRef.current.find((t) => t.id === activeDocTabId)
        : undefined;

      try {
        const skipRustSyncForCompressedCopy =
          Boolean(desktop?.compressPdfDocNative) && annotationsRef.current.length === 0;
        if (activeDocTabId && ensureTabBytesSyncedFromRust && !skipRustSyncForCompressedCopy) {
          await ensureTabBytesSyncedFromRust(activeDocTabId);
        }
        if (desktop?.saveFileAsDialog) {
          setNativeDialogOverlay?.({ kind: 'save-as', phase: 'picking' });
          let savedResult: { path: string; name: string } | null = null;
          try {
            savedResult = await desktop.saveFileAsDialog({
              defaultName: suggestedFileName,
              defaultDir: defaultDir || dirnameFromPath(activeTab?.filePath),
              bytes: compressedBytes,
            });
          } finally {
            setNativeDialogOverlay?.(null);
          }
          if (!savedResult) {
            return false;
          }
          showToast(`Saved compressed copy: ${savedResult.name || suggestedFileName}`);
          return true;
        }

        const picker = (window as WindowWithFileSavePicker).showSaveFilePicker;
        if (typeof picker === 'function') {
          try {
            const pickedHandle = await picker({
              suggestedName: suggestedFileName,
              types: [
                {
                  description: 'PDF Document',
                  accept: { 'application/pdf': ['.pdf'] },
                },
              ],
            });
            const copy = new Uint8Array(compressedBytes.byteLength);
            copy.set(compressedBytes);
            const writable = await pickedHandle.createWritable();
            await writable.write(copy);
            await writable.close();
            showToast(`Saved compressed copy: ${pickedHandle.name || suggestedFileName}`);
            return true;
          } catch (err) {
            const errName = err instanceof Error ? err.name : '';
            if (errName === 'AbortError') {
              return false;
            }
            if (errName !== 'SecurityError' && errName !== 'NotAllowedError') {
              console.warn('Save compressed copy picker failed, falling back to download:', err);
            }
          }
        }

        triggerDownload(compressedBytes, suggestedFileName);
        showToast(`Saved compressed copy: ${suggestedFileName}`);
        return true;
      } catch (err) {
        console.error('Failed to save compressed PDF copy:', err);
        showToast('Failed to save compressed PDF copy.');
        return false;
      }
    },
    [activeDocTabId]
  );

  // Save PDF (overwrites native filePath or cached browser handle silently, otherwise opens Save As)
  const handleSavePdf = async (options?: {
    flattenFormFields?: boolean;
  }): Promise<EmailSaveActionResult> => {
    if ((!pdfBytes && numPages <= 0) || !activeDocTabId || isBusy || Boolean(deskewJobsByTab[activeDocTabId])) {
      return { saved: false };
    }
    const tabId = activeDocTabId;
    const desktop = getDesktopBridge();
    const activeTab = docTabsRef.current.find((t) => t.id === tabId);
    if (isReadOnlyRef?.current || activeTab?.isReadOnly) {
      showToast('Read-Only tab — use Save As to save a copy');
      return { saved: false };
    }
    const isDirty = Boolean(dirtyTabIdsRef.current[tabId]);
    const hasExplicitFlattenOption = options?.flattenFormFields !== undefined;
    const hasDesktopInPlaceTarget = Boolean(desktop?.saveFileInPlace && activeTab?.filePath);
    const existingHandle = savedFileHandleByTabRef.current[tabId];

    // Short-circuit clean saves when the tab already has a known save target
    if (
      !isDirty &&
      !hasExplicitFlattenOption &&
      (hasDesktopInPlaceTarget || Boolean(existingHandle))
    ) {
      const resolvedName =
        activeTab?.fileName || existingHandle?.name || fileName || 'document.pdf';
      markSaveUiSaved(resolvedName, 1400);
      return {
        saved: true,
        fileName: resolvedName,
        filePath: activeTab?.filePath ?? null,
      };
    }

    // Native desktop in-place overwrite when the tab has a known filePath
    if (desktop?.saveFileInPlace && activeTab?.filePath) {
      const outName =
        activeTab.fileName ||
        resolveOutputPdfFilename(generalSettings.saveAsFilenameTemplate, fileName, '{name}');
      setIsBusy(true);
      beginSaveUi(outName);
      const stepLogs: string[] = [];
      let releasedReadOnlySiblings: Array<{ id: string; filePath: string }> = [];
      let inPlaceWriteSucceeded = false;

      try {
        const targetFilePath = activeTab.filePath.trim();

        // Minimal-diff direct-write fast path for pure Rust flat-PDF / structural edits:
        // skips JS IPC byte sync, pdf-lib re-serialization, and /HezProject injection.
        if (
          desktop.saveDocSourceToPath &&
          targetFilePath.length > 0 &&
          canUseDirectRustSave({ tabId, tab: activeTab, isActiveTab: true, options })
        ) {
          releasedReadOnlySiblings = await releaseReadOnlySiblingHandlesForPath(
            tabId,
            targetFilePath
          );
          stepLogs.push(
            `[${new Date().toISOString()}] Direct-writing Rust PDF source in-place (${targetFilePath})`
          );
          const bytesWritten = await desktop.saveDocSourceToPath(tabId, targetFilePath);
          inPlaceWriteSucceeded = true;
          stepLogs.push(
            `[${new Date().toISOString()}] Direct-write in-place save succeeded (${bytesWritten} bytes)`
          );
          const now = Date.now();
          setDocTabs((prevTabs) => {
            const nextTabs = prevTabs.map((t) =>
              t.id === tabId ? { ...t, updatedAt: now } : t
            );
            docTabsRef.current = nextTabs;
            return nextTabs;
          });
          onDirectRustSaveCommitted?.(tabId);
          markTabClean(tabId);
          markSaveUiSaved(outName, 1500);
          return {
            saved: true,
            fileName: outName,
            filePath: activeTab.filePath,
          };
        }

        const sanitizedBytes = await awaitTabSanitizationIfPending(tabId, 'saving');
        const syncedBytes = ensureTabBytesSyncedFromRust
          ? await ensureTabBytesSyncedFromRust(tabId)
          : null;
        const freshBytes = syncedBytes ?? sanitizedBytes;
        if (!freshBytes) {
          resetSaveUi();
          return { saved: false };
        }
        const liveAnnotations = annotationsRef.current;
        const liveViewMode = viewModeRef.current || viewMode;
        const resolvedFlattenFormFields = options?.flattenFormFields ?? (liveViewMode !== 'form');
        const hasLastSavedRecord = tabId in lastSavedPdfBytesRef.current;
        const lastSavedBytes = lastSavedPdfBytesRef.current[tabId];
        const hadRustStructuralEdit = Boolean(
          rustStructuralDirtySinceSaveRef?.current.has(tabId)
        );
        const hasNeverMutatedPdfBytesSinceOpen =
          !hasLastSavedRecord &&
          !hadRustStructuralEdit &&
          Boolean(originalRawPdfBytesRef.current) &&
          freshBytes === originalRawPdfBytesRef.current;
        const hasStructuralPdfChange =
          hadRustStructuralEdit ||
          (hasLastSavedRecord
            ? freshBytes !== lastSavedBytes
            : !hasNeverMutatedPdfBytesSinceOpen);

        // Release any Read-Only sibling PDFium handles for the same file path before writing
        // so Windows never encounters a file-lock error during in-place save.
        releasedReadOnlySiblings = await releaseReadOnlySiblingHandlesForPath(tabId, targetFilePath);

        // Fast Rust incremental save path for annotation/metadata edits (with automatic full JS fallback)
        if (
          desktop.incrementalSavePdf &&
          targetFilePath.length > 0 &&
          resolvedFlattenFormFields === true &&
          !hasStructuralPdfChange
        ) {
          const currentHashes = computePageAnnotationHashes(liveAnnotations, measureSettings);
          const prevHashes = lastSavedPageAnnotHashesRef.current[tabId] ?? {};
          const dirtyPageNumbers = computeDirtyPageNumbers(prevHashes, currentHashes);
          const liveNumPages = Math.max(1, numPagesRef.current || numPages);
          const liveFileName = fileNameRef.current || fileName;
          const liveCurrentPage = currentPageRef.current || currentPage;
          const vp = viewportRef.current;
          const activeScroll =
            vp && !pendingScrollRestoreRef.current
              ? { left: globalPanXRef.current, top: vp.scrollTop }
              : (activeDocTabId && tabScrollMapRef.current[activeDocTabId]) || { left: 0, top: 0 };
          const exportGroups = normalizeImportedPageGroups(
            importedPageGroupsRef.current,
            liveNumPages,
            liveFileName || 'document.pdf'
          );
          const incrementalSanitizationSummary: ExportSanitizationSummary = {
            operation: 'export-pdf',
            fileName: outName,
            totalAffectedAnnotations: 0,
            allStrippedOutliers: [],
            allDiacriticFallbacks: [],
            totalStrippedControls: 0,
            totalTypographicNormalized: 0,
            entries: [],
            layoutWarnings: [],
          };

          try {
            stepLogs.push(
              `[${new Date().toISOString()}] Attempting incremental desktop save (${targetFilePath}, ${dirtyPageNumbers.length} dirty page(s))`
            );
            const { donorPdfBytes, donorPageMap, hezProjectJson } =
              await buildIncrementalHezSavePayload({
                dirtyPageNumbers,
                pageDimensions: pageDimensionsRef.current,
                annotations: liveAnnotations,
                ocrBlocks: ocrBlocksRef.current,
                ocrPageMeta: ocrPageMetaRef.current,
                detectedLinesByPage: detectedLinesByPageRef.current,
                importedPageGroups: exportGroups,
                pageQueues: pageQueuesRef.current,
                activePageQueueId: activePageQueueIdRef.current,
                printHistory: printHistoryRef.current,
                printMarginSettings: printMarginSettingsRef.current,
                pageTabOrders: activeTab.pageTabOrders,
                calculationOrder: activeTab.calculationOrder,
                hasCustomFormJs: activeTab.hasCustomFormJs,
                userModifications: {
                  currentPage: liveCurrentPage,
                  scale,
                  fitMode,
                  zoomMode,
                  scrollLeft: activeScroll.left,
                  scrollTop: activeScroll.top,
                  pageDimensions: pageDimensionsRef.current,
                  distanceScale,
                  measureSettings,
                  importedPageGroups: exportGroups,
                  pageQueues: pageQueuesRef.current,
                  activePageQueueId: activePageQueueIdRef.current,
                  printHistory: printHistoryRef.current,
                  printMarginSettings: printMarginSettingsRef.current,
                  viewMode: liveViewMode,
                  viewModeUserOverridden,
                  previousViewMode: previousViewModeRef?.current ?? previousViewMode,
                  modifiedAt: Date.now(),
                },
                fileName: liveFileName,
                numPages: liveNumPages,
                stepLogs,
                exportSanitizationOut: incrementalSanitizationSummary,
              });

            const incRes = await desktop.incrementalSavePdf({
              filePath: targetFilePath,
              expectedPageCount: liveNumPages,
              dirtyPageNumbers,
              donorPageMap,
              donorPdfBytes,
              hezProjectJson,
              clearAcroForm: true,
            });

            if (incRes?.ok === true) {
              inPlaceWriteSucceeded = true;
              stepLogs.push(
                `[${new Date().toISOString()}] Incremental save succeeded (${incRes.bytesAppended ?? 0} bytes appended in ${incRes.elapsedMs ?? 0}ms)`
              );
              lastSavedPageAnnotHashesRef.current[tabId] = currentHashes;
              lastSavedPdfBytesRef.current[tabId] = freshBytes;
              markTabClean(tabId);
              markSaveUiSaved(outName, 1500);
              notifyExportSanitizationAndToast(
                'Saved',
                outName,
                incrementalSanitizationSummary,
                true,
                { suppressRoutineToast: true }
              );
              return {
                saved: true,
                fileName: outName,
                filePath: activeTab.filePath,
              };
            }

            stepLogs.push(
              `[${new Date().toISOString()}] Incremental save fallback (${incRes?.fallbackReason || 'unknown reason'}); falling back to full JS save`
            );
          } catch (incErr) {
            const errMsg = incErr instanceof Error ? incErr.message : String(incErr);
            stepLogs.push(
              `[${new Date().toISOString()}] Incremental save threw (${errMsg}); falling back to full JS save`
            );
          }
        }

        const { outBytes, sanitizationSummary, flattenFormFields } = await buildExportPdfBytes(
          outName,
          stepLogs,
          freshBytes,
          options
        );
        stepLogs.push(
          `[${new Date().toISOString()}] Saving in-place via desktop bridge (${activeTab.filePath})`
        );
        await desktop.saveFileInPlace(activeTab.filePath, outBytes);
        inPlaceWriteSucceeded = true;
        recordTabSaveSnapshot(
          tabId,
          freshBytes,
          annotationsRef.current,
          measureSettings,
          flattenFormFields
        );
        markTabClean(tabId);
        markSaveUiSaved(outName, 1500);
        notifyExportSanitizationAndToast('Saved', outName, sanitizationSummary, flattenFormFields, {
          suppressRoutineToast: true,
        });
        return {
          saved: true,
          fileName: outName,
          filePath: activeTab.filePath,
          savedBytes: outBytes,
        };
      } catch (err) {
        console.error(err);
        resetSaveUi();
        setExportDiagnostic(
          buildExportDiagnosticReport('export-pdf', err, stepLogs, {
            fileName: fileName || 'document.pdf',
            pageCount: numPages,
            pdfByteLength: (pdfBytesRef.current ?? pdfBytes)?.byteLength ?? 0,
            annotations,
          })
        );
        showToast('Failed to save PDF — opened diagnostic report.');
        return { saved: false };
      } finally {
        if (releasedReadOnlySiblings.length > 0) {
          await reregisterReadOnlySiblingHandles(releasedReadOnlySiblings, inPlaceWriteSucceeded);
        }
        setIsBusy(false);
      }
    }

    // On desktop without a filePath yet (e.g. extracted/untitled tab), route straight to Save As
    if (
      (desktop?.saveFileAsDialog || (desktop?.pickSavePathDialog && desktop?.saveFileInPlace)) &&
      !activeTab?.filePath
    ) {
      return handleSaveAsPdf(options);
    }

    if (!existingHandle) {
      return handleSaveAsPdf(options);
    }

    const outName =
      existingHandle.name ||
      resolveOutputPdfFilename(generalSettings.saveAsFilenameTemplate, fileName, '{name}');
    setIsBusy(true);
    beginSaveUi(outName);
    const stepLogs: string[] = [];
    try {
      const sanitizedBytes = await awaitTabSanitizationIfPending(tabId, 'saving');
      const syncedBytes = ensureTabBytesSyncedFromRust
        ? await ensureTabBytesSyncedFromRust(tabId)
        : null;
      const freshBytes = syncedBytes ?? sanitizedBytes;
      if (!freshBytes) {
        resetSaveUi();
        return { saved: false };
      }
      const { outBytes, sanitizationSummary, flattenFormFields } = await buildExportPdfBytes(
        outName,
        stepLogs,
        freshBytes,
        options
      );
      stepLogs.push(`[${new Date().toISOString()}] Overwriting cached file handle (${outName})`);
      const copy = new Uint8Array(outBytes.byteLength);
      copy.set(outBytes);
      try {
        const writable = await existingHandle.createWritable();
        await writable.write(copy);
        await writable.close();
      } catch (writeErr) {
        const errName = writeErr instanceof Error ? writeErr.name : '';
        if (errName === 'NotAllowedError' || errName === 'SecurityError') {
          delete savedFileHandleByTabRef.current[tabId];
          triggerDownload(outBytes, outName);
        } else {
          throw writeErr;
        }
      }
      recordTabSaveSnapshot(
        tabId,
        freshBytes,
        annotationsRef.current,
        measureSettings,
        flattenFormFields
      );
      markTabClean(tabId);
      markSaveUiSaved(outName, 1500);
      notifyExportSanitizationAndToast('Saved', outName, sanitizationSummary, flattenFormFields, {
        suppressRoutineToast: true,
      });
      return {
        saved: true,
        fileName: outName,
        filePath: null,
        savedBytes: outBytes,
      };
    } catch (err) {
      console.error(err);
      resetSaveUi();
      setExportDiagnostic(
        buildExportDiagnosticReport('export-pdf', err, stepLogs, {
          fileName: fileName || 'document.pdf',
          pageCount: numPages,
          pdfByteLength: (pdfBytesRef.current ?? pdfBytes)?.byteLength ?? 0,
          annotations,
        })
      );
      showToast('Failed to save PDF — opened diagnostic report.');
      return { saved: false };
    } finally {
      setIsBusy(false);
    }
  };

  // Explicit helper for "Save Form for Others" (always preserves interactive AcroForm fields)
  const handleSaveFormForOthers = async (): Promise<EmailSaveActionResult> => {
    if (activeDocTabId && ensureTabBytesSyncedFromRust) {
      await ensureTabBytesSyncedFromRust(activeDocTabId);
    }
    return handleSavePdf({ flattenFormFields: false });
  };

  // Save As for any open tab by ID (used for inline saving dirty open tabs in Email & Compress modal)
  const handleSaveTabAsById = async (tabId: string): Promise<EmailSaveActionResult> => {
    if (tabId === activeDocTabIdRef.current) {
      return handleSaveAsPdf();
    }
    const tab = docTabsRef.current.find((t) => t.id === tabId);
    if (!tab || isBusy || Boolean(deskewJobsByTab[tabId])) {
      return { saved: false };
    }

    const desktop = getDesktopBridge();
    const stepLogs: string[] = [];
    setIsBusy(true);
    try {
      const suggestedName = resolveOutputPdfFilename(
        generalSettingsRef.current.saveAsFilenameTemplate,
        tab.fileName,
        '{name}'
      );

      // Minimal-diff direct-write Save As fast path for pure Rust flat-PDF / structural edits
      if (
        desktop?.pickSavePathDialog &&
        desktop?.saveDocSourceToPath &&
        canUseDirectRustSave({ tabId: tab.id, tab, isActiveTab: false, isSaveAs: true })
      ) {
        setNativeDialogOverlay?.({ kind: 'save-as', phase: 'picking' });
        try {
          const picked = await desktop.pickSavePathDialog({
            defaultName: suggestedName,
            defaultDir: dirnameFromPath(tab.filePath),
          });
          if (!picked) {
            return { saved: false };
          }
          setNativeDialogOverlay?.({ kind: 'save-as', phase: 'writing' });
          await runWithReleasedReadOnlySiblings(tab.id, picked.filePath, () =>
            desktop.saveDocSourceToPath!(tab.id, picked.filePath)
          );
          const nextName = picked.fileName || suggestedName;
          const now = Date.now();
          persistTabFilePath(tab.id, picked.filePath);
          setDocTabs((prevTabs) => {
            const nextTabs = prevTabs.map((t) => {
              if (t.id !== tab.id) return t;
              const updated: PdfDocumentTab = {
                ...t,
                fileName: nextName,
                filePath: picked.filePath,
                updatedAt: now,
              };
              void savePersistedTabState(extractTabStateForStorage(updated));
              return updated;
            });
            docTabsRef.current = nextTabs;
            return nextTabs;
          });
          onDirectRustSaveCommitted?.(tab.id);
          markTabClean(tab.id, {
            pdfBytes: tab.pdfBytes,
            annotations: [],
            ocrBlocks: [],
            pageQueues: [],
          });
          showToast(`Saved ${nextName}`);
          return {
            saved: true,
            fileName: nextName,
            filePath: picked.filePath,
          };
        } finally {
          setNativeDialogOverlay?.(null);
        }
      }

      const sanitizedBytes = await awaitTabSanitizationIfPending(tab.id, 'saving');
      const syncedBytes = ensureTabBytesSyncedFromRust
        ? await ensureTabBytesSyncedFromRust(tab.id)
        : null;
      const workingBytes = syncedBytes ?? sanitizedBytes ?? tab.pdfBytes;
      if (!workingBytes) return { saved: false };

      const cleanSnapshot = {
        pdfBytes: workingBytes,
        annotations: tab.annotations || [],
        ocrBlocks: tab.ocrBlocks || [],
        pageQueues: tab.pageQueues || [],
      };

      if (desktop?.pickSavePathDialog && desktop?.saveFileInPlace) {
        setNativeDialogOverlay?.({ kind: 'save-as', phase: 'picking' });
        try {
          const pickStartMs = performance.now();
          const pickPromise = desktop.pickSavePathDialog({
            defaultName: suggestedName,
            defaultDir: dirnameFromPath(tab.filePath),
          });
          const buildPromise = (async () => {
            await new Promise<void>((resolve) => setTimeout(resolve, 750));
            const built = await buildExportPdfBytesForTab(
              tab,
              suggestedName,
              stepLogs,
              workingBytes
            );
            return { ok: true as const, value: built };
          })().catch((error: unknown) => ({ ok: false as const, error }));

          const picked = await pickPromise;
          const pickElapsedMs = Math.round(performance.now() - pickStartMs);
          stepLogs.push(
            `[${new Date().toISOString()}] Native Save As path picker resolved in ${pickElapsedMs}ms (${
              picked ? picked.filePath : 'cancelled'
            })`
          );
          if (!picked) {
            return { saved: false };
          }
          setNativeDialogOverlay?.({ kind: 'save-as', phase: 'writing' });
          const buildResult = await buildPromise;
          if (!buildResult.ok) {
            throw buildResult.error;
          }
          const { outBytes, sanitizationSummary, flattenFormFields } = buildResult.value;
          await desktop.saveFileInPlace(picked.filePath, outBytes);
          const nextName = picked.fileName || suggestedName;
          const now = Date.now();
          persistTabFilePath(tab.id, picked.filePath);
          setDocTabs((prevTabs) => {
            const nextTabs = prevTabs.map((t) => {
              if (t.id !== tab.id) return t;
              const updated: PdfDocumentTab = {
                ...t,
                fileName: nextName,
                filePath: picked.filePath,
                updatedAt: now,
              };
              void savePersistedTabState(extractTabStateForStorage(updated));
              return updated;
            });
            docTabsRef.current = nextTabs;
            return nextTabs;
          });
          markTabClean(tab.id, cleanSnapshot);
          notifyExportSanitizationAndToast('Saved', nextName, sanitizationSummary, flattenFormFields);
          return {
            saved: true,
            fileName: nextName,
            filePath: picked.filePath,
            savedBytes: outBytes,
          };
        } finally {
          setNativeDialogOverlay?.(null);
        }
      }

      if (desktop?.saveFileAsDialog) {
        const { outBytes, sanitizationSummary, flattenFormFields } =
          await buildExportPdfBytesForTab(tab, suggestedName, stepLogs, workingBytes);
        setNativeDialogOverlay?.({ kind: 'save-as', phase: 'picking' });
        let savedResult: { path: string; name: string } | null = null;
        try {
          savedResult = await desktop.saveFileAsDialog({
            defaultName: suggestedName,
            defaultDir: dirnameFromPath(tab.filePath),
            bytes: outBytes,
          });
        } finally {
          setNativeDialogOverlay?.(null);
        }
        if (!savedResult) {
          return { saved: false };
        }
        const nextName = savedResult.name || suggestedName;
        const now = Date.now();
        persistTabFilePath(tab.id, savedResult.path);
        setDocTabs((prevTabs) => {
          const nextTabs = prevTabs.map((t) => {
            if (t.id !== tab.id) return t;
            const updated: PdfDocumentTab = {
              ...t,
              fileName: nextName,
              filePath: savedResult.path,
              updatedAt: now,
            };
            void savePersistedTabState(extractTabStateForStorage(updated));
            return updated;
          });
          docTabsRef.current = nextTabs;
          return nextTabs;
        });
        markTabClean(tab.id, cleanSnapshot);
        notifyExportSanitizationAndToast('Saved', nextName, sanitizationSummary, flattenFormFields);
        return {
          saved: true,
          fileName: nextName,
          filePath: savedResult.path,
          savedBytes: outBytes,
        };
      }

      const picker = (window as WindowWithFileSavePicker).showSaveFilePicker;
      let pickedHandle: BrowserFileSystemFileHandle | null = null;
      if (typeof picker === 'function') {
        try {
          pickedHandle = await picker({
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
            return { saved: false };
          }
          pickedHandle = null;
        }
      }

      const outName = pickedHandle?.name || suggestedName;
      const { outBytes, sanitizationSummary, flattenFormFields } =
        await buildExportPdfBytesForTab(tab, outName, stepLogs, workingBytes);
      if (pickedHandle) {
        const copy = new Uint8Array(outBytes.byteLength);
        copy.set(outBytes);
        const writable = await pickedHandle.createWritable();
        await writable.write(copy);
        await writable.close();
        savedFileHandleByTabRef.current[tab.id] = pickedHandle;
      } else {
        triggerDownload(outBytes, outName);
      }

      const now = Date.now();
      setDocTabs((prevTabs) => {
        const nextTabs = prevTabs.map((t) => {
          if (t.id !== tab.id) return t;
          const updated: PdfDocumentTab = {
            ...t,
            fileName: outName,
            updatedAt: now,
          };
          void savePersistedTabState(extractTabStateForStorage(updated));
          return updated;
        });
        docTabsRef.current = nextTabs;
        return nextTabs;
      });
      markTabClean(tab.id, cleanSnapshot);
      notifyExportSanitizationAndToast('Saved', outName, sanitizationSummary, flattenFormFields);
      return {
        saved: true,
        fileName: outName,
        filePath: null,
        savedBytes: outBytes,
      };
    } catch (err) {
      console.error(`Failed to Save As tab "${tab.fileName}":`, err);
      setExportDiagnostic(
        buildExportDiagnosticReport('export-pdf', err, stepLogs, {
          fileName: tab.fileName || 'document.pdf',
          pageCount: Math.max(1, Object.keys(tab.pageDimensions || {}).length),
          pdfByteLength: tab.pdfBytes?.byteLength ?? 0,
          annotations: tab.annotations || [],
        })
      );
      showToast(`Failed to save ${tab.fileName || 'document.pdf'} — opened diagnostic report.`);
      return { saved: false };
    } finally {
      setIsBusy(false);
    }
  };

  // In-place Save for any open tab by ID (used for inline saving dirty open tabs in Email & Compress modal)
  const handleSaveTabInPlaceById = async (tabId: string): Promise<EmailSaveActionResult> => {
    if (tabId === activeDocTabIdRef.current) {
      return handleSavePdf();
    }
    const tab = docTabsRef.current.find((t) => t.id === tabId);
    if (!tab || isBusy || Boolean(deskewJobsByTab[tabId])) {
      return { saved: false };
    }

    const desktop = getDesktopBridge();
    const existingHandle = savedFileHandleByTabRef.current[tab.id];
    const canOverwriteDesktop = Boolean(desktop?.saveFileInPlace && tab.filePath);

    if (!canOverwriteDesktop && !existingHandle) {
      return handleSaveTabAsById(tabId);
    }

    const stepLogs: string[] = [];
    setIsBusy(true);
    try {
      // Minimal-diff direct-write in-place Save fast path for pure Rust flat-PDF / structural edits
      if (
        canOverwriteDesktop &&
        desktop?.saveDocSourceToPath &&
        tab.filePath &&
        canUseDirectRustSave({ tabId: tab.id, tab, isActiveTab: false })
      ) {
        const outName =
          tab.fileName ||
          resolveOutputPdfFilename(
            generalSettingsRef.current.saveAsFilenameTemplate,
            tab.fileName,
            '{name}'
          );
        const targetPath = tab.filePath.trim();
        await runWithReleasedReadOnlySiblings(tab.id, targetPath, () =>
          desktop.saveDocSourceToPath!(tab.id, targetPath)
        );
        const now = Date.now();
        setDocTabs((prevTabs) => {
          const nextTabs = prevTabs.map((t) =>
            t.id === tab.id ? { ...t, updatedAt: now } : t
          );
          docTabsRef.current = nextTabs;
          return nextTabs;
        });
        onDirectRustSaveCommitted?.(tab.id);
        markTabClean(tab.id, {
          pdfBytes: tab.pdfBytes,
          annotations: [],
          ocrBlocks: [],
          pageQueues: [],
        });
        showToast(`Saved ${outName}`);
        return {
          saved: true,
          fileName: outName,
          filePath: tab.filePath,
        };
      }

      const sanitizedBytes = await awaitTabSanitizationIfPending(tab.id, 'saving');
      const syncedBytes = ensureTabBytesSyncedFromRust
        ? await ensureTabBytesSyncedFromRust(tab.id)
        : null;
      const workingBytes = syncedBytes ?? sanitizedBytes ?? tab.pdfBytes;
      if (!workingBytes) return { saved: false };

      const cleanSnapshot = {
        pdfBytes: workingBytes,
        annotations: tab.annotations || [],
        ocrBlocks: tab.ocrBlocks || [],
        pageQueues: tab.pageQueues || [],
      };

      if (canOverwriteDesktop && desktop?.saveFileInPlace && tab.filePath) {
        const outName =
          tab.fileName ||
          resolveOutputPdfFilename(
            generalSettingsRef.current.saveAsFilenameTemplate,
            tab.fileName,
            '{name}'
          );
        const { outBytes, sanitizationSummary, flattenFormFields } =
          await buildExportPdfBytesForTab(tab, outName, stepLogs, workingBytes);
        await desktop.saveFileInPlace(tab.filePath, outBytes);
        markTabClean(tab.id, cleanSnapshot);
        notifyExportSanitizationAndToast('Saved', outName, sanitizationSummary, flattenFormFields);
        return {
          saved: true,
          fileName: outName,
          filePath: tab.filePath,
          savedBytes: outBytes,
        };
      }

      if (existingHandle) {
        const outName =
          existingHandle.name ||
          tab.fileName ||
          resolveOutputPdfFilename(
            generalSettingsRef.current.saveAsFilenameTemplate,
            tab.fileName,
            '{name}'
          );
        const { outBytes, sanitizationSummary, flattenFormFields } =
          await buildExportPdfBytesForTab(tab, outName, stepLogs, workingBytes);
        const copy = new Uint8Array(outBytes.byteLength);
        copy.set(outBytes);
        try {
          const writable = await existingHandle.createWritable();
          await writable.write(copy);
          await writable.close();
        } catch (writeErr) {
          const errName = writeErr instanceof Error ? writeErr.name : '';
          if (errName === 'NotAllowedError' || errName === 'SecurityError') {
            delete savedFileHandleByTabRef.current[tab.id];
            triggerDownload(outBytes, outName);
          } else {
            throw writeErr;
          }
        }
        markTabClean(tab.id, cleanSnapshot);
        notifyExportSanitizationAndToast('Saved', outName, sanitizationSummary, flattenFormFields);
        return {
          saved: true,
          fileName: outName,
          filePath: null,
          savedBytes: outBytes,
        };
      }

      return { saved: false };
    } catch (err) {
      console.error(`Failed to save tab "${tab.fileName}":`, err);
      setExportDiagnostic(
        buildExportDiagnosticReport('export-pdf', err, stepLogs, {
          fileName: tab.fileName || 'document.pdf',
          pageCount: Math.max(1, Object.keys(tab.pageDimensions || {}).length),
          pdfByteLength: tab.pdfBytes?.byteLength ?? 0,
          annotations: tab.annotations || [],
        })
      );
      showToast(`Failed to save ${tab.fileName || 'document.pdf'} — opened diagnostic report.`);
      return { saved: false };
    } finally {
      setIsBusy(false);
    }
  };

  return {
    saveUiState,
    triggerDownload,
    buildExportDiagnosticReport,
    buildExportPdfBytes,
    buildExportPdfBytesForTab,
    handleDetachTabToNewWindow,
    saveDirtyTabForClose,
    executePendingCloseAction,
    handleConfirmCloseSaveAll,
    handleConfirmCloseDontSave,
    handleConfirmCloseCancel,
    notifyExportSanitizationAndToast,
    handleExportPdf,
    handleSaveAsPdf,
    handleOpenEmailModal,
    handleBuildEmailScopeBytes,
    handleSaveEmailAllPages,
    handleSaveEmailExtractedPages,
    handleSaveCompressedCopy,
    handleSavePdf,
    handleSaveFormForOthers,
    handleSaveTabAsById,
    handleSaveTabInPlaceById,
  };
}
